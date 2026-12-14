import asyncio

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from choir_sync.player_server import add_player_routes
from choir_sync.session_playback import LEAD_MS
from choir_sync.sessions import LEADER_GRACE_MS, add_session_routes


async def receive(ws, kind):
    for _ in range(12):
        response = await ws.receive_json(timeout=2)
        if response["type"] == kind:
            return response
    raise AssertionError(f"Expected a {kind} message")


async def enter(ws, create=None, code=None, name="Singer", resume=None):
    if resume:
        await ws.send_json({**resume, "type": "resume_session"})
    elif create:
        await ws.send_json({"type": "create_session", "name": name, "song_id": create})
    else:
        await ws.send_json({"type": "join_session", "name": name, "code": code})
    joined = await receive(ws, "session_joined")
    token = (
        await receive(ws, "leader_credentials")
        if create or resume and name == "Leader"
        else None
    )
    await receive(ws, "participants_update")
    state = await receive(ws, "playback_state")
    return joined, token, state


def test_leader_recovery_and_controlled_claim_after_timeout():
    async def verify() -> None:
        now = 100_000.0
        app = web.Application()
        add_player_routes(app)
        add_session_routes(app, clock=lambda: now)
        async with TestClient(TestServer(app)) as client:
            origin = str(client.make_url("/").origin())
            async with (
                client.ws_connect("/ws/rehearsal", origin=origin) as first,
                client.ws_connect("/ws/rehearsal", origin=origin) as follower,
            ):
                leader, leadership, _ = await enter(
                    first, create="first-light", name="Leader"
                )
                code = leader["session_id"]
                member, _, _ = await enter(follower, code=code)
                await receive(first, "participants_update")
                await first.send_json(
                    {
                        "type": "request_play",
                        "participant_token": leader["participant_token"],
                        "leader_token": leadership["leader_token"],
                    }
                )
                await receive(follower, "playback_state")
                now += LEAD_MS + 10
                await first.close()
                waiting = await receive(follower, "participants_update")
                assert waiting["leader_id"] == leader["participant_id"]
                assert waiting["leader_recovering_until_ms"] == now + LEADER_GRACE_MS
                assert not waiting["participants"][0]["connected"]
                await follower.send_json(
                    {
                        "type": "claim_leader",
                        "participant_token": member["participant_token"],
                    }
                )
                assert (await receive(follower, "error"))["code"] == "leader_exists"

                now += 1000
                async with client.ws_connect(
                    "/ws/rehearsal", origin=origin
                ) as restored:
                    again, new_role, state = await enter(
                        restored, resume=leader, name="Leader"
                    )
                    assert (
                        again["resumed"]
                        and again["participant_id"] == leader["participant_id"]
                    )
                    assert new_role["leader_token"] != leadership["leader_token"]
                    assert state["effective"]["status"] == "playing"
                    assert (await receive(follower, "participants_update"))[
                        "leader_recovering_until_ms"
                    ] is None
                await receive(follower, "participants_update")
                now += LEADER_GRACE_MS
                await follower.send_json(
                    {
                        "type": "claim_leader",
                        "participant_token": member["participant_token"],
                    }
                )
                stopped = await receive(follower, "playback_state")
                assert (
                    stopped["effective"]["status"] == "stopped"
                    and not stopped["pending"]
                )
                role = await receive(follower, "leader_credentials")
                assert role["leader_token"] != new_role["leader_token"]
                assert (await receive(follower, "participants_update"))[
                    "leader_id"
                ] == member["participant_id"]
                async with client.ws_connect("/ws/rehearsal", origin=origin) as expired:
                    await expired.send_json({**leader, "type": "resume_session"})
                    assert (await receive(expired, "error"))["code"] == "resume_expired"
                await follower.send_json({"type": "heartbeat"})
                assert (await receive(follower, "heartbeat"))["type"] == "heartbeat"

    asyncio.run(verify())


def test_a_replacement_socket_keeps_the_same_participant_and_follow_preference():
    async def verify() -> None:
        app = web.Application()
        add_player_routes(app)
        add_session_routes(app)
        async with TestClient(TestServer(app)) as client:
            origin = str(client.make_url("/").origin())
            async with (
                client.ws_connect("/ws/rehearsal", origin=origin) as leader,
                client.ws_connect("/ws/rehearsal", origin=origin) as original,
                client.ws_connect("/ws/rehearsal", origin=origin) as replacement,
            ):
                created, _, _ = await enter(leader, create="first-light")
                member, _, _ = await enter(original, code=created["session_id"])
                await receive(leader, "participants_update")
                await original.send_json(
                    {
                        "type": "set_follow",
                        "following": False,
                        "participant_token": member["participant_token"],
                    }
                )
                await receive(leader, "participants_update")
                await replacement.send_json({**member, "type": "resume_session"})
                restored = await receive(replacement, "session_joined")
                roster = await receive(replacement, "participants_update")
                assert restored["participant_id"] == member["participant_id"]
                assert len(roster["participants"]) == 2
                assert (
                    roster["participants"][1]["connected"]
                    and not roster["participants"][1]["following"]
                )
                while not original.closed:
                    await original.receive(timeout=2)
                assert original.close_code == 4001

    asyncio.run(verify())
