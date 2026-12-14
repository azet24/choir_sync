import asyncio

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from choir_sync.player_server import add_player_routes
from choir_sync.session_playback import LEAD_MS, PlaybackQueue, SessionError
from choir_sync.sessions import add_session_routes
from choir_sync.song_library import load_library


def test_scheduled_states_preserve_authoritative_position_and_order():
    songs, _ = load_library()
    queue = PlaybackQueue(songs["first-light"], 10_000)
    queue.stage({"type": "request_seek", "position_beats": 3.5}, songs, 10_000)
    queue.stage({"type": "request_resume"}, songs, 10_000)
    pending = queue.snapshot(10_000)["pending"]
    assert [state["execute_at_server_ms"] for state in pending] == [11_000, 11_001]
    assert pending[0]["status"] == "paused"
    assert pending[1]["position_beats"] == 3.5

    queue.stage({"type": "request_tempo_change", "tempo_bpm": 120}, songs, 12_001)
    state = queue.snapshot(13_001)["effective"]
    assert state["tempo_bpm"] == 120
    assert state["position_beats"] == pytest.approx(6.3)
    assert state["song_version"] == songs["first-light"]["version"]

    with pytest.raises(SessionError, match="invalid_value"):
        queue.stage(
            {
                "type": "request_range_change",
                "range_start_beat": 9,
                "range_end_beat": 4,
            },
            songs,
            14_000,
        )
    queue.stage(
        {"type": "request_range_change", "range_start_beat": 4, "range_end_beat": 8},
        songs,
        14_000,
    )
    queue.stage({"type": "request_loop_change", "loop": True}, songs, 14_000)
    queue.advance(15_001)
    assert queue.current.projected(17_500) == ("playing", 5.0)
    queue.halt(18_000)
    assert queue.current.status == "stopped"
    assert not queue.pending


def test_countdown_keeps_a_future_position_anchor():
    songs, _ = load_library()
    queue = PlaybackQueue(songs["first-light"], 10_000)
    queue.stage(
        {"type": "request_countdown_change", "countdown_measures": 1}, songs, 10_000
    )
    queue.stage({"type": "request_play"}, songs, 10_000)
    start = queue.pending[-1]
    assert start.execute_at_server_ms == 11_001
    assert start.position_at_server_ms > start.execute_at_server_ms + 4 * 60_000 / 84
    assert start.projected(start.position_at_server_ms - 1) == ("playing", 0)
    assert start.projected(start.position_at_server_ms + 1000)[1] == pytest.approx(1.4)


def test_sessions_isolate_rooms_and_rotate_leader_credentials():
    async def verify() -> None:
        now = 50_000.0
        app = web.Application()
        add_player_routes(app)
        add_session_routes(app, clock=lambda: now)
        async with TestClient(TestServer(app)) as client:
            origin = str(client.make_url("/").origin())

            async def receive(ws, kind):
                for _ in range(8):
                    message = await ws.receive_json(timeout=2)
                    if message["type"] == kind:
                        return message
                pytest.fail(f"No {kind} message")

            async with (
                client.ws_connect("/ws/rehearsal", origin=origin) as first,
                client.ws_connect("/ws/rehearsal", origin=origin) as second,
                client.ws_connect("/ws/rehearsal", origin=origin) as independent,
            ):

                async def enter(ws, command):
                    await ws.send_json(command)
                    welcome = await receive(ws, "session_joined")
                    if command["type"] == "create_session":
                        welcome.update(await receive(ws, "leader_credentials"))
                    await receive(ws, "participants_update")
                    playback = await receive(ws, "playback_state")
                    return welcome, playback

                leader, start_state = await enter(
                    first,
                    {
                        "type": "create_session",
                        "name": "Leader",
                        "song_id": "first-light",
                    },
                )
                code = leader["session_id"]
                other, _ = await enter(
                    independent,
                    {
                        "type": "create_session",
                        "name": "Other",
                        "song_id": "first-light",
                    },
                )
                assert other["session_id"] != code
                assert len(code) == 8
                singer, initial = await enter(
                    second,
                    {
                        "type": "join_session",
                        "name": "<b>Singer</b>",
                        "code": code.lower(),
                    },
                )
                assert initial == start_state
                roster = await receive(first, "participants_update")
                assert roster["participants"][1]["name"] == "<b>Singer</b>"
                assert all(
                    "token" not in participant for participant in roster["participants"]
                )

                member_token = {"participant_token": singer["participant_token"]}
                leader_tokens = {
                    key: leader[key] for key in ("participant_token", "leader_token")
                }
                await second.send_json(
                    {"type": "participant_ready", "ready": True, **member_token}
                )
                assert (await receive(first, "participants_update"))["participants"][1][
                    "ready"
                ]
                await second.send_json(
                    {"type": "set_follow", "following": False, **member_token}
                )
                assert not (await receive(first, "participants_update"))[
                    "participants"
                ][1]["following"]
                await second.send_json(
                    {
                        "type": "clock_metrics",
                        "rtt_ms": 800,
                        "uncertainty_ms": 400,
                        **member_token,
                    }
                )
                assert (await receive(first, "participants_update"))["participants"][1][
                    "uncertainty_ms"
                ] == 400
                await second.send_json(
                    {
                        "type": "request_play",
                        **member_token,
                        "leader_token": leader["leader_token"],
                    }
                )
                assert (await receive(second, "error"))["code"] == "leader_required"
                await first.send_json({"type": "request_play", **leader_tokens})
                state = await receive(first, "playback_state")
                assert state == await receive(second, "playback_state")
                assert state["effective"]["status"] == "stopped"
                assert state["pending"][0]["execute_at_server_ms"] == now + LEAD_MS
                await independent.send_json({"type": "clock_sync", "t0": 123})
                assert (await independent.receive_json(timeout=2))[
                    "type"
                ] == "clock_sync_response"

                await first.send_json(
                    {
                        "type": "transfer_leader",
                        "participant_id": singer["participant_id"],
                        **leader_tokens,
                    }
                )
                new_token = (await receive(second, "leader_credentials"))[
                    "leader_token"
                ]
                roster = await receive(first, "participants_update")
                assert roster["leader_id"] == singer["participant_id"]
                assert roster["participants"][1]["following"]
                assert new_token != leader["leader_token"]
                await first.send_json({"type": "request_stop", **leader_tokens})
                assert (await receive(first, "error"))["code"] == "leader_required"
                now += LEAD_MS + 10
                await second.send_json(
                    {"type": "request_pause", **member_token, "leader_token": new_token}
                )
                pending_pause = await receive(first, "playback_state")
                assert pending_pause["effective"]["status"] == "playing"
                assert pending_pause["pending"][0]["execute_at_server_ms"] == now + 1950
                await second.send_json({"type": "leave_session", **member_token})
                assert (await receive(second, "session_left"))["session_id"] == code
                assert (await receive(first, "leader_credentials"))[
                    "leader_token"
                ] != leader["leader_token"]
                halted = await receive(first, "playback_state")
                assert halted["effective"]["status"] == "stopped"
                assert not halted["pending"]

    asyncio.run(verify())
