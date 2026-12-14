"""Serve the early two-phone click experiment over HTTP and WebSocket."""

import asyncio
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from aiohttp import WSCloseCode, WSMsgType, web

STATIC: Final = Path(__file__).with_name("static")
LEAD_MS: Final = 1500
INTERVAL_MS: Final = 1000


def monotonic_ms() -> float:
    """Return the server's monotonic reference time in milliseconds."""
    return time.monotonic() * 1000


@dataclass(frozen=True)
class ClickRun:
    """A finite train of clicks sharing one server-time anchor."""

    revision: int
    start_ms: float
    count: int

    @property
    def end_ms(self) -> float:
        """Leave one interval after the final click before accepting another run."""
        return self.start_ms + self.count * INTERVAL_MS

    def message(self) -> dict[str, str | int | float]:
        """Return the schedule used by both current and newly joined clients."""
        return {
            "type": "run",
            "revision": self.revision,
            "start_ms": self.start_ms,
            "interval_ms": INTERVAL_MS,
            "count": self.count,
        }


def create_app(
    operator_code: str, clock: Callable[[], float] = monotonic_ms
) -> web.Application:
    """Create the timing experiment with an injectable server clock."""
    app = web.Application()
    add_timing_routes(app, operator_code, clock=clock, page_path="/")
    app.router.add_static("/assets", STATIC)
    return app


def add_timing_routes(
    app: web.Application,
    operator_code: str,
    *,
    clock: Callable[[], float] = monotonic_ms,
    page_path: str = "/timing-test",
) -> None:
    """Attach the shared timing WebSocket and its experiment page."""
    peers: set[web.WebSocketResponse] = set()
    active: ClickRun | None = None
    code_bytes = operator_code.encode()

    async def index(_request: web.Request) -> web.FileResponse:
        return web.FileResponse(STATIC / "timing-test.html")

    async def socket(request: web.Request) -> web.WebSocketResponse:
        nonlocal active
        if request.headers.get("Origin") != f"{request.scheme}://{request.host}":
            raise web.HTTPForbidden()

        ws = web.WebSocketResponse(heartbeat=15, max_msg_size=1024)
        await ws.prepare(request)
        peers.add(ws)
        try:
            if active is not None and clock() < active.end_ms:
                await ws.send_json(active.message())
            async for message in ws:
                received_ms = clock()
                if message.type != WSMsgType.TEXT:
                    continue
                try:
                    payload = message.json()
                except ValueError:
                    await ws.send_json({"type": "error", "code": "invalid_message"})
                    continue
                if not isinstance(payload, dict):
                    await ws.send_json({"type": "error", "code": "invalid_message"})
                    continue

                match payload.get("type"):
                    case "clock":
                        t0 = payload.get("t0")
                        if type(t0) not in (int, float) or not 0 <= t0 <= 1e12:
                            continue
                        await ws.send_json(
                            {
                                "type": "clock",
                                "t0": t0,
                                "t1": received_ms,
                                "t2": clock(),
                            }
                        )
                    case "start":
                        code, count = payload.get("code"), payload.get("count")
                        if not isinstance(code, str) or not secrets.compare_digest(
                            code.encode(errors="surrogatepass"), code_bytes
                        ):
                            await ws.send_json(
                                {"type": "error", "code": "invalid_code"}
                            )
                        elif type(count) is not int or not 5 <= count <= 600:
                            await ws.send_json(
                                {"type": "error", "code": "invalid_count"}
                            )
                        elif active is not None and received_ms < active.end_ms:
                            await ws.send_json({"type": "error", "code": "run_active"})
                        else:
                            revision = 1 if active is None else active.revision + 1
                            active = ClickRun(revision, received_ms + LEAD_MS, count)
                            schedule = active.message()
                            for peer in tuple(peers):
                                try:
                                    await peer.send_json(schedule)
                                except ConnectionError:
                                    peers.discard(peer)
                    case _:
                        await ws.send_json({"type": "error", "code": "invalid_message"})
        finally:
            peers.discard(ws)
        return ws

    async def close_sockets(_app: web.Application) -> None:
        await asyncio.gather(
            *(ws.close(code=WSCloseCode.GOING_AWAY) for ws in tuple(peers))
        )

    app.router.add_get(page_path, index)
    app.router.add_get("/ws", socket)
    app.on_shutdown.append(close_sockets)


def run_server(host: str, port: int) -> None:
    """Run the experiment and display its temporary organizer code."""
    operator_code = secrets.token_urlsafe(12)
    print(f"Organizer code (this server run only): {operator_code}", flush=True)
    print("On phones, open the Windows host's Wi-Fi IPv4 address and port.", flush=True)
    web.run_app(create_app(operator_code), host=host, port=port)
