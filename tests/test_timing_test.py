import asyncio

import pytest
from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from choir_sync.timing_test import LEAD_MS, create_app


def test_timing_page_and_shared_click_run() -> None:
    async def verify() -> None:
        now = 50_000.0
        async with TestClient(
            TestServer(create_app("test-code", lambda: now))
        ) as client:
            async with client.get("/") as page:
                assert page.status == 200
                assert "Próba synchronizacji" in await page.text()
            async with client.get("/assets/timing-test.mjs") as script:
                assert script.status == 200
                assert script.content_type in {
                    "text/javascript",
                    "application/javascript",
                }

            with pytest.raises(WSServerHandshakeError) as rejected:
                await client.ws_connect("/ws", origin="http://other.example")
            assert rejected.value.status == 403

            origin = str(client.make_url("/").origin())
            async with (
                client.ws_connect("/ws", origin=origin) as first,
                client.ws_connect("/ws", origin=origin) as second,
            ):
                await second.send_json({"type": "clock", "t0": 11})
                assert await second.receive_json(timeout=2) == {
                    "type": "clock",
                    "t0": 11,
                    "t1": now,
                    "t2": now,
                }
                await second.send_json({"type": "start", "code": "wrong", "count": 600})
                assert (await second.receive_json(timeout=2))["code"] == "invalid_code"
                start = {"type": "start", "code": "test-code", "count": 600}
                await first.send_json(start)
                run = await first.receive_json(timeout=2)
                assert run == {
                    "type": "run",
                    "revision": 1,
                    "start_ms": now + LEAD_MS,
                    "interval_ms": 1000,
                    "count": 600,
                }
                assert await second.receive_json(timeout=2) == run
                now += 20_000
                async with client.ws_connect("/ws", origin=origin) as late:
                    assert await late.receive_json(timeout=2) == run
                await first.send_json(start)
                assert (await first.receive_json(timeout=2))["code"] == "run_active"

                now = run["start_ms"] + run["count"] * run["interval_ms"]
                await first.send_json({**start, "count": 5})
                assert (await first.receive_json(timeout=2))["revision"] == 2
                assert (await second.receive_json(timeout=2))[
                    "start_ms"
                ] == now + LEAD_MS

    asyncio.run(verify())
