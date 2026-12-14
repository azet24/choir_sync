"""In-memory rehearsal membership, credentials, and WebSocket protocol."""

import asyncio
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from aiohttp import WSCloseCode, WSMsgType, web

from choir_sync.player_server import SONGS
from choir_sync.session_playback import (
    LEAD_MS,
    PLAYBACK_COMMANDS,
    PlaybackQueue,
    SessionError,
)
from choir_sync.timing_test import monotonic_ms

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 8
MAX_ROOMS = 32
MAX_MEMBERS = 64
LEADER_GRACE_MS = 15_000
MEMBER_GRACE_MS = 30_000
REPLACED_SOCKET = 4001


def _matches(value: Any, secret: str) -> bool:
    return isinstance(value, str) and secrets.compare_digest(
        value.encode(errors="surrogatepass"), secret.encode()
    )


@dataclass
class Member:
    id: str
    name: str
    socket: web.WebSocketResponse | None
    token: str = field(default_factory=lambda: secrets.token_urlsafe(24))
    ready: bool = False
    following: bool = True
    rtt_ms: float = 0
    uncertainty_ms: float | None = None
    reconnect_until_ms: float | None = None


@dataclass
class Room:
    code: str
    playback: PlaybackQueue
    leader_id: str | None
    leader_token: str = field(default_factory=lambda: secrets.token_urlsafe(24))
    members: dict[str, Member] = field(default_factory=dict)
    member_revision: int = 0

    def roster(self) -> dict[str, Any]:
        return {
            "type": "participants_update",
            "session_id": self.code,
            "revision": self.member_revision,
            "leader_id": self.leader_id,
            "leader_recovering_until_ms": (
                self.members[self.leader_id].reconnect_until_ms
                if self.leader_id
                else None
            ),
            "participants": [
                {
                    "id": member.id,
                    "name": member.name,
                    "ready": member.ready,
                    "following": member.following,
                    "uncertainty_ms": member.uncertainty_ms,
                    "connected": member.socket is not None,
                }
                for member in self.members.values()
            ],
        }

    def elect(self, leader: Member) -> None:
        self.leader_id = leader.id
        self.leader_token = secrets.token_urlsafe(24)
        leader.following = True
        self.member_revision += 1


async def _send(ws: web.WebSocketResponse, message: dict[str, Any]) -> None:
    try:
        await ws.send_json(message)
    except ConnectionError:
        # The socket handler removes disconnected members in its finally block.
        pass


async def _broadcast(room: Room, message: dict[str, Any]) -> None:
    await asyncio.gather(
        *(
            _send(member.socket, message)
            for member in tuple(room.members.values())
            if member.socket is not None
        )
    )


def add_session_routes(
    app: web.Application,
    *,
    clock: Callable[[], float] = monotonic_ms,
    lead_ms: int = LEAD_MS,
    leader_grace_ms: int = LEADER_GRACE_MS,
) -> None:
    """Attach the rehearsal socket after the validated catalog has loaded."""
    songs = app[SONGS]
    rooms: dict[str, Room] = {}
    sockets: set[web.WebSocketResponse] = set()

    async def publish_playback(room: Room) -> None:
        await _broadcast(
            room,
            {
                "type": "playback_state",
                "session_id": room.code,
                **room.playback.snapshot(clock()),
            },
        )

    async def send_leadership(room: Room, leader: Member) -> None:
        if leader.socket is None:
            return
        await _send(
            leader.socket,
            {
                "type": "leader_credentials",
                "session_id": room.code,
                "revision": room.member_revision,
                "leader_token": room.leader_token,
            },
        )

    async def leave(room: Room, member: Member) -> None:
        del room.members[member.id]
        room.member_revision += 1
        if not room.members:
            del rooms[room.code]
            return
        if room.leader_id == member.id:
            room.playback.halt(clock())
            room.leader_id = None
            successor = next(
                (person for person in room.members.values() if person.socket), None
            )
            if successor is not None:
                room.elect(successor)
                await send_leadership(room, successor)
            await publish_playback(room)
        await _broadcast(room, room.roster())

    async def expire(room: Room, now: float) -> None:
        expired = [
            person.id
            for person in room.members.values()
            if person.reconnect_until_ms is not None
            and person.reconnect_until_ms <= now
        ]
        if not expired:
            return
        for participant_id in expired:
            del room.members[participant_id]
        room.member_revision += 1
        if not room.members:
            del rooms[room.code]
            return
        if room.leader_id in expired:
            room.leader_id = None
            room.leader_token = secrets.token_urlsafe(24)
            room.playback.halt(now)
            await publish_playback(room)
        await _broadcast(room, room.roster())

    async def sweep(_app: web.Application):
        async def run() -> None:
            while True:
                await asyncio.sleep(0.25)
                for room in tuple(rooms.values()):
                    if rooms.get(room.code) is room:
                        await expire(room, clock())

        task = asyncio.create_task(run())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def welcome(
        room: Room, member: Member, ws: web.WebSocketResponse, resumed: bool = False
    ) -> None:
        await _send(
            ws,
            {
                "type": "session_joined",
                "session_id": room.code,
                "participant_id": member.id,
                "participant_token": member.token,
                "resumed": resumed,
            },
        )
        if room.leader_id == member.id:
            await send_leadership(room, member)
        await _broadcast(room, room.roster())
        await _send(
            ws,
            {
                "type": "playback_state",
                "session_id": room.code,
                **room.playback.snapshot(clock()),
            },
        )

    async def handle_socket(request: web.Request) -> web.WebSocketResponse:
        if request.headers.get("Origin") != f"{request.scheme}://{request.host}":
            raise web.HTTPForbidden()

        ws = web.WebSocketResponse(heartbeat=15, max_msg_size=4096)
        await ws.prepare(request)
        sockets.add(ws)
        room: Room | None = None
        member: Member | None = None
        allowance = 24.0
        last_message = clock()
        try:
            async for frame in ws:
                t1 = clock()
                allowance = min(24.0, allowance + (t1 - last_message) * 0.008)
                last_message = t1
                if allowance < 1:
                    await ws.close(
                        code=WSCloseCode.POLICY_VIOLATION, message=b"rate limit"
                    )
                    break
                allowance -= 1
                if frame.type != WSMsgType.TEXT:
                    continue
                try:
                    payload = frame.json()
                    if not isinstance(payload, dict) or not isinstance(
                        payload.get("type"), str
                    ):
                        raise SessionError("invalid_message")
                    kind = payload["type"]

                    if kind == "heartbeat":
                        await _send(ws, {"type": "heartbeat"})
                        continue

                    if kind == "clock_sync":
                        t0 = payload.get("t0")
                        if type(t0) not in (int, float) or not 0 <= t0 <= 1e12:
                            raise SessionError("invalid_value")
                        await _send(
                            ws,
                            {
                                "type": "clock_sync_response",
                                "t0": t0,
                                "t1": t1,
                                "t2": clock(),
                            },
                        )
                        continue

                    if kind == "resume_session":
                        if room is not None:
                            raise SessionError("already_joined")
                        code, participant_id = (
                            payload.get("session_id"),
                            payload.get("participant_id"),
                        )
                        candidate = rooms.get(code) if isinstance(code, str) else None
                        if candidate is None or not isinstance(participant_id, str):
                            raise SessionError("resume_expired")
                        await expire(candidate, t1)
                        person = candidate.members.get(participant_id)
                        if person is None or not _matches(
                            payload.get("participant_token"), person.token
                        ):
                            raise SessionError("resume_expired")
                        previous_socket = person.socket
                        room, member = candidate, person
                        member.socket = ws
                        member.reconnect_until_ms = None
                        member.ready = False
                        member.rtt_ms = 0
                        member.uncertainty_ms = None
                        room.member_revision += 1
                        if room.leader_id == member.id:
                            room.leader_token = secrets.token_urlsafe(24)
                        if previous_socket is not None:
                            asyncio.create_task(
                                previous_socket.close(
                                    code=REPLACED_SOCKET,
                                    message=b"membership restored",
                                    drain=False,
                                )
                            )
                        await welcome(room, member, ws, resumed=True)
                        continue

                    if kind in {"create_session", "join_session"}:
                        if room is not None:
                            raise SessionError("already_joined")
                        name = payload.get("name")
                        if (
                            not isinstance(name, str)
                            or not 1 <= len(name.strip()) <= 40
                            or not name.strip().isprintable()
                        ):
                            raise SessionError("invalid_name")
                        newcomer = Member(secrets.token_hex(12), name.strip(), ws)
                        if kind == "create_session":
                            if len(rooms) >= MAX_ROOMS:
                                raise SessionError("session_limit")
                            song_id = payload.get("song_id")
                            if not isinstance(song_id, str) or song_id not in songs:
                                raise SessionError("unknown_song")
                            while (
                                code := "".join(
                                    secrets.choice(CODE_ALPHABET)
                                    for _ in range(CODE_LENGTH)
                                )
                            ) in rooms:
                                pass
                            room = Room(
                                code, PlaybackQueue(songs[song_id], t1), newcomer.id
                            )
                            rooms[code] = room
                        else:
                            code = payload.get("code")
                            if (
                                not isinstance(code, str)
                                or code.strip().upper() not in rooms
                            ):
                                raise SessionError("unknown_session")
                            target_room = rooms[code.strip().upper()]
                            if len(target_room.members) >= MAX_MEMBERS:
                                raise SessionError("session_full")
                            room = target_room
                        member = newcomer
                        room.members[member.id] = member
                        room.member_revision += 1
                        await welcome(room, member, ws)
                        continue

                    if (
                        room is None
                        or member is None
                        or member.socket is not ws
                        or not _matches(payload.get("participant_token"), member.token)
                    ):
                        raise SessionError("not_joined")
                    if kind == "leave_session":
                        departed, departing_member = room, member
                        room, member = None, None
                        await leave(departed, departing_member)
                        await _send(
                            ws, {"type": "session_left", "session_id": departed.code}
                        )
                    elif kind == "clock_metrics":
                        rtt = payload.get("rtt_ms")
                        uncertainty = payload.get("uncertainty_ms")
                        if type(rtt) not in (int, float) or not 0 <= rtt <= 1000:
                            raise SessionError("invalid_value")
                        if (
                            type(uncertainty) not in (int, float)
                            or not 0 <= uncertainty <= 1000
                        ):
                            raise SessionError("invalid_value")
                        member.rtt_ms = rtt
                        if (
                            member.uncertainty_ms is None
                            or abs(member.uncertainty_ms - uncertainty) >= 4
                        ):
                            member.uncertainty_ms = uncertainty
                            room.member_revision += 1
                            await _broadcast(room, room.roster())
                    elif kind == "participant_ready":
                        ready = payload.get("ready")
                        if type(ready) is not bool:
                            raise SessionError("invalid_value")
                        if member.ready != ready:
                            member.ready = ready
                            room.member_revision += 1
                            await _broadcast(room, room.roster())
                    elif kind == "set_follow":
                        following = payload.get("following")
                        if (
                            type(following) is not bool
                            or not following
                            and room.leader_id == member.id
                        ):
                            raise SessionError("invalid_value")
                        if member.following != following:
                            member.following = following
                            room.member_revision += 1
                            await _broadcast(room, room.roster())
                    elif kind == "claim_leader":
                        await expire(room, t1)
                        if room.leader_id is not None:
                            raise SessionError("leader_exists")
                        room.elect(member)
                        await send_leadership(room, member)
                        await _broadcast(room, room.roster())
                    elif kind in PLAYBACK_COMMANDS or kind == "transfer_leader":
                        if room.leader_id != member.id or not _matches(
                            payload.get("leader_token"), room.leader_token
                        ):
                            raise SessionError("leader_required")
                        if kind == "transfer_leader":
                            target = payload.get("participant_id")
                            if (
                                not isinstance(target, str)
                                or target == member.id
                                or target not in room.members
                                or room.members[target].socket is None
                            ):
                                raise SessionError("invalid_value")
                            successor = room.members[target]
                            room.elect(successor)
                            await send_leadership(room, successor)
                            await _broadcast(room, room.roster())
                        else:
                            max_rtt = max(
                                (
                                    person.rtt_ms
                                    for person in room.members.values()
                                    if person.following and person.socket is not None
                                ),
                                default=0,
                            )
                            room.playback.stage(
                                payload, songs, t1, max(lead_ms, 350 + 2 * max_rtt)
                            )
                            await publish_playback(room)
                    else:
                        raise SessionError("invalid_message")
                except (ValueError, RecursionError) as error:
                    code = (
                        str(error)
                        if isinstance(error, SessionError)
                        else "invalid_message"
                    )
                    await _send(ws, {"type": "error", "code": code})
        finally:
            sockets.discard(ws)
            if room is not None and member is not None and member.socket is ws:
                member.socket = None
                member.ready = False
                member.rtt_ms = 0
                member.uncertainty_ms = None
                member.reconnect_until_ms = clock() + (
                    leader_grace_ms if room.leader_id == member.id else MEMBER_GRACE_MS
                )
                room.member_revision += 1
                await _broadcast(room, room.roster())
        return ws

    async def close_sockets(_app: web.Application) -> None:
        await asyncio.gather(
            *(ws.close(code=WSCloseCode.GOING_AWAY) for ws in tuple(sockets))
        )

    app.router.add_get("/ws/rehearsal", handle_socket)
    app.on_shutdown.append(close_sockets)
    app.cleanup_ctx.append(sweep)
