import asyncio
from ipaddress import ip_address

import pytest
from aiohttp.test_utils import TestClient, TestServer

from choir_sync.cli import main
from choir_sync.network import ConnectionInfo, connection_info
from choir_sync.server import create_app


def test_advertised_urls_follow_bind_address_and_override():
    interfaces = [
        ip_address(address)
        for address in (
            "127.0.0.1",
            "192.168.10.8",
            "10.20.30.40",
            "192.168.10.8",
            "fe80::1",
            "fd00::10",
        )
    ]
    assert connection_info(
        "0.0.0.0", 8090, interfaces, "192.168.10.8"
    ) == ConnectionInfo(
        "http://127.0.0.1:8090/",
        ("http://192.168.10.8:8090/", "http://10.20.30.40:8090/"),
    )
    assert connection_info("::", 8090, interfaces) == ConnectionInfo(
        "http://[::1]:8090/", ("http://[fd00::10]:8090/",)
    )
    assert connection_info("127.0.0.1", 8090, interfaces).join_url is None
    assert connection_info("192.168.10.8", 8090, interfaces).lan_urls == (
        "http://192.168.10.8:8090/",
    )
    with pytest.raises(ValueError, match="reachable"):
        connection_info("127.0.0.1", 8090, interfaces, "192.168.10.8")


def test_cli_default_and_player_alias_start_the_integrated_server(monkeypatch):
    invocations = []
    monkeypatch.setattr(
        "choir_sync.server.run_server",
        lambda *args, **kwargs: invocations.append((*args, kwargs)),
    )
    monkeypatch.setattr(
        "choir_sync.network.interface_addresses", lambda: [ip_address("192.168.10.8")]
    )
    assert main([]) == 0
    assert main(["player", "--host", "127.0.0.1", "--port", "8100"]) == 0
    assert invocations[0][:2] == ("0.0.0.0", 8080)
    assert invocations[0][2].join_url == "http://192.168.10.8:8080/"
    assert invocations[1][:2] == ("127.0.0.1", 8100)
    assert invocations[1][2].join_url is None


def test_integrated_server_serves_routes_qr_and_websocket_from_one_origin():
    async def verify() -> None:
        lan = ("http://192.168.10.8:8080/", "http://10.20.30.40:8080/")
        info = ConnectionInfo("http://127.0.0.1:8080/", lan)
        async with TestClient(TestServer(create_app(info, "code"))) as client:
            for path in (
                "/",
                "/connect",
                "/timing-test",
                "/assets/connect.mjs",
                "/api/songs/first-light",
            ):
                async with client.get(path) as response:
                    assert response.status == 200
            async with client.get("/api/connection") as response:
                assert await response.json() == {
                    "local_url": info.local_url,
                    "lan_urls": list(lan),
                    "song_count": 1,
                    "skipped": 0,
                }
            images = []
            for index in range(len(lan)):
                async with client.get(f"/join-qr/{index}.png") as response:
                    assert response.status == 200
                    assert response.content_type == "image/png"
                    image = await response.read()
                    assert image.startswith(b"\x89PNG\r\n\x1a\n")
                    images.append(image)
            assert images[0] != images[1]
            async with client.get(
                "/join-qr/1.png", params={"join": "ABCD2345"}
            ) as response:
                assert response.status == 200
                assert await response.read() != images[1]
            async with client.get(
                "/join-qr/1.png", params={"join": "ABCD2345&bad=1"}
            ) as response:
                assert response.status == 400
            async with client.get("/join-qr/2.png") as response:
                assert response.status == 404
            async with client.ws_connect(
                "/ws", origin=str(client.make_url("/").origin())
            ) as ws:
                await ws.send_json({"type": "start", "code": "\ud800", "count": 20})
                assert (await ws.receive_json(timeout=2))["code"] == "invalid_code"
                await ws.send_json({"type": "clock", "t0": 123})
                reply = await ws.receive_json(timeout=2)
                assert (reply["type"], reply["t0"]) == ("clock", 123)
                assert reply["t2"] >= reply["t1"]

    asyncio.run(verify())
