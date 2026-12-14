"""Exercise a running ChoirSync server with a leader and simulated singers."""

import argparse
import asyncio
import json
import math
import time
from collections.abc import Callable
from contextlib import AsyncExitStack, suppress
from typing import Any

from aiohttp import ClientSession, ClientWebSocketResponse, WSMsgType
from yarl import URL

Payload = dict[str, Any]


def now_ms() -> float:
    return time.perf_counter() * 1000


class Peer:
    def __init__(self, socket: ClientWebSocketResponse):
        self.socket = socket
        self.inbox: list[tuple[Payload, float]] = []
        self.updated = asyncio.Event()
        self.failure: str | None = None
        self.tokens: Payload = {}
        self.member: Payload = {}
        self.reader = asyncio.create_task(self.read())

    async def read(self) -> None:
        try:
            async for frame in self.socket:
                if frame.type != WSMsgType.TEXT:
                    continue
                message = frame.json()
                if message["type"] == "error":
                    self.failure = message["code"]
                self.inbox.append((message, now_ms()))
                self.updated.set()
        finally:
            self.failure = self.failure or "socket closed"
            self.updated.set()

    async def send(self, kind: str, **fields: Any) -> None:
        await self.socket.send_json({**self.tokens, **fields, "type": kind})

    async def wait(
        self,
        kind: str,
        match: Callable[[Payload], bool] = lambda _: True,
    ) -> tuple[Payload, float]:
        async with asyncio.timeout(10):
            while True:
                if self.failure:
                    raise RuntimeError(f"{kind}: {self.failure}")
                for index, (message, received) in enumerate(self.inbox):
                    if message["type"] == kind and match(message):
                        self.inbox.pop(index)
                        return message, received
                self.updated.clear()
                await self.updated.wait()

    async def close(self) -> None:
        await self.socket.close()
        self.reader.cancel()
        with suppress(asyncio.CancelledError):
            await self.reader

    async def credentials(self) -> Payload:
        self.member, _ = await self.wait("session_joined")
        self.tokens["participant_token"] = self.member["participant_token"]
        return self.member

    async def probe(self) -> tuple[float, float]:
        sent = now_ms()
        await self.send("clock_sync", t0=sent)
        reply, received = await self.wait(
            "clock_sync_response", lambda item: item["t0"] == sent
        )
        rtt = max(0, (received - sent) - (reply["t2"] - reply["t1"]))
        offset = ((reply["t1"] - sent) + (reply["t2"] - received)) / 2
        return rtt, offset


def summarize(series: list[float]) -> dict[str, float]:
    values = sorted(series)
    return {
        "p95": round(values[math.ceil(0.95 * len(values)) - 1], 3),
        "max": round(values[-1], 3),
    }


async def exercise(origin: URL, singers: int, duration: float) -> Payload:
    async with AsyncExitStack() as stack:
        client = await stack.enter_async_context(ClientSession())

        async def open_peer() -> Peer:
            ws = await client.ws_connect(
                origin.with_path("/ws/rehearsal"), origin=str(origin)
            )
            peer = Peer(ws)
            stack.push_async_callback(peer.close)
            return peer

        leader = await open_peer()
        await leader.send(
            "create_session", name="Load test leader", song_id="first-light"
        )
        room = await leader.credentials()
        authority, _ = await leader.wait("leader_credentials")
        leader.tokens["leader_token"] = authority["leader_token"]
        initial, _ = await leader.wait("playback_state")
        revision = initial["revision"]

        async def join(index: int) -> Peer:
            peer = await open_peer()
            await peer.send(
                "join_session",
                code=room["session_id"],
                name=f"Simulated singer {index}",
            )
            await peer.credentials()
            await peer.wait("playback_state")
            await peer.send("participant_ready", ready=True)
            return peer

        join_started = now_ms()
        participants = list(
            await asyncio.gather(*(join(i + 1) for i in range(singers)))
        )
        await leader.wait(
            "participants_update",
            lambda state: sum(p["ready"] for p in state["participants"]) == singers,
        )
        join_ms = now_ms() - join_started
        peers = [leader, *participants]
        rtts = []
        fanout = []
        margin = []

        async def command(kind: str, **fields: Any) -> None:
            nonlocal revision
            previous = revision
            await leader.send(kind, **fields)
            states = await asyncio.gather(
                *(
                    peer.wait(
                        "playback_state", lambda item: item["revision"] == previous + 1
                    )
                    for peer in peers
                )
            )
            reference = states[0][0]
            if any(state != reference for state, _ in states):
                raise RuntimeError(
                    "Participants received different transport snapshots"
                )
            received = [arrival for _, arrival in states]
            deadline = reference["pending"][-1]["execute_at_server_ms"]
            remaining = deadline - (max(received) + offset)
            if remaining <= 0:
                raise RuntimeError(
                    f"Revision {previous + 1} arrived after its deadline"
                )
            fanout.append(max(received) - min(received))
            margin.append(remaining)
            revision = reference["revision"]

        async def sample_clocks() -> float:
            samples = await asyncio.gather(*(peer.probe() for peer in peers))
            rtts.extend(rtt for rtt, _ in samples)
            return min(samples, key=lambda sample: sample[0])[1]

        offset = await sample_clocks()
        await command("request_range_change", range_start_beat=4, range_end_beat=12)
        await command("request_loop_change", loop=True)
        await command("request_play")
        began = time.monotonic()
        seeking = resumed = False
        while await wait_for_interval(began, duration):
            offset = await sample_clocks()
            elapsed = time.monotonic() - began
            if not seeking and elapsed >= duration / 3:
                await command("request_seek", position_beats=6.5)
                await command("request_tempo_change", tempo_bpm=105)
                seeking = True
            if not resumed and elapsed >= 2 * duration / 3:
                # Replace a singer's socket during playback, retaining the same membership.
                singer = participants[-1]
                participant_id = singer.member["participant_id"]
                credential = singer.tokens["participant_token"]
                await singer.close()
                replacement = await open_peer()
                await replacement.send(
                    "resume_session",
                    session_id=room["session_id"],
                    participant_id=participant_id,
                    participant_token=credential,
                )
                restored = await replacement.credentials()
                state, _ = await replacement.wait("playback_state")
                if (
                    not restored["resumed"]
                    or state["revision"] != revision
                    or state["effective"]["status"] != "playing"
                ):
                    raise RuntimeError(
                        "Singer did not restore the current playing revision"
                    )
                peers[-1] = replacement
                await replacement.send("participant_ready", ready=True)
                resumed = True
        await command("request_pause")
        await command("request_resume")
        await command("request_stop")
        return {
            "leader": 1,
            "simulated_singers": singers,
            "simultaneous_connections": len(peers),
            "seconds": duration,
            "ready_join_elapsed_ms": round(join_ms, 3),
            "verified_playback_revisions": len(fanout),
            "verified_singer_resumes": int(resumed),
            "clock_round_trips": len(rtts),
            "clock_rtt_ms": summarize(rtts),
            "revision_receipt_spread_ms": summarize(fanout),
            "minimum_lead_at_receipt_ms": round(min(margin), 3),
        }


async def wait_for_interval(began: float, duration: float) -> bool:
    remaining = began + duration - time.monotonic()
    if remaining <= 0:
        return False
    await asyncio.sleep(min(2, remaining))
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8080")
    parser.add_argument("--singers", type=int, default=30)
    parser.add_argument("--seconds", type=float, default=60)
    args = parser.parse_args()
    if not 1 <= args.singers <= 63 or not 6 <= args.seconds <= 3600:
        parser.error("use 1–63 singers and a duration of 6–3600 seconds")
    origin = URL(args.url).origin()
    print(
        json.dumps(asyncio.run(exercise(origin, args.singers, args.seconds)), indent=2)
    )


if __name__ == "__main__":
    main()
