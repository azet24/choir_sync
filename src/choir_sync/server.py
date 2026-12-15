"""Run the packaged player and WebSocket experiment on one local HTTP server."""

import io
import secrets
from pathlib import Path
from urllib.parse import urlencode

import qrcode
from aiohttp import web
from qrcode.image.pure import PyPNGImage

from choir_sync.network import ConnectionInfo
from choir_sync.player_server import SONG_COUNTS, STATIC, add_player_routes
from choir_sync.session_playback import LEAD_MS
from choir_sync.sessions import CODE_ALPHABET, CODE_LENGTH, add_session_routes
from choir_sync.timing_test import add_timing_routes


def _qr(url: str) -> qrcode.QRCode:
    code = qrcode.QRCode(box_size=8, border=4)
    code.add_data(url)
    return code


def create_app(
    connection: ConnectionInfo,
    operator_code: str,
    directory: Path | None = None,
    *,
    lead_ms: int = LEAD_MS,
) -> web.Application:
    """Serve locally packaged assets, scores, advertised URLs, and the timing socket."""
    app = web.Application()
    add_player_routes(app, directory)
    add_timing_routes(app, operator_code)
    add_session_routes(app, lead_ms=lead_ms)

    async def connect_page(_request: web.Request) -> web.FileResponse:
        return web.FileResponse(STATIC / "connect.html")

    async def info(_request: web.Request) -> web.Response:
        valid, skipped = app[SONG_COUNTS]
        return web.json_response(
            {
                "local_url": connection.local_url,
                "lan_urls": connection.lan_urls,
                "song_count": valid,
                "skipped": skipped,
            },
            headers={"Cache-Control": "no-store"},
        )

    async def join_qr(request: web.Request) -> web.Response:
        try:
            index = int(request.match_info["index"])
        except ValueError as error:
            raise web.HTTPNotFound() from error
        if not 0 <= index < len(connection.lan_urls):
            raise web.HTTPNotFound()
        url = connection.lan_urls[index]
        code = request.query.get("join")
        if code is not None:
            if len(code) != CODE_LENGTH or any(
                char not in CODE_ALPHABET for char in code
            ):
                raise web.HTTPBadRequest(text="Invalid rehearsal code")
            url = f"{url}?{urlencode({'join': code})}"
        output = io.BytesIO()
        _qr(url).make_image(image_factory=PyPNGImage).save(output)
        return web.Response(
            body=output.getvalue(),
            content_type="image/png",
            headers={"Cache-Control": "no-store"},
        )

    app.router.add_get("/connect", connect_page)
    app.router.add_get("/api/connection", info)
    app.router.add_get(r"/join-qr/{index:\d+}.png", join_qr)
    app.router.add_static("/assets", STATIC)
    return app


def run_server(
    host: str,
    port: int,
    connection: ConnectionInfo,
    directory: Path | None = None,
    *,
    lead_ms: int = LEAD_MS,
) -> None:
    """Start the server and display its usable local and Wi-Fi addresses."""
    operator_code = secrets.token_urlsafe(12)
    app = create_app(connection, operator_code, directory, lead_ms=lead_ms)

    def announce(_aiohttp_status: str) -> None:
        print(f"ChoirSync is running on port {port}.")
        if connection.local_url:
            print(f"Local: {connection.local_url}")
        for url in connection.lan_urls:
            label = "LAN (QR)" if url == connection.join_url else "LAN"
            print(f"{label}: {url}")
        if connection.join_url:
            print(
                "Open /connect in the browser to choose a LAN address and see its QR code."
            )
            # The browser PNG remains available when the terminal cannot render block characters.
            code = _qr(connection.join_url)
            try:
                code.print_ascii(tty=False, invert=True)
            except UnicodeEncodeError:
                print("The QR code is available in the browser at /connect.")
        else:
            print(
                "No LAN address for this listener. Use a Wi-Fi address or bind to 0.0.0.0."
            )
        valid, skipped = app[SONG_COUNTS]
        print(f"Songs: {valid} ready, {skipped} skipped.")
        print(f"Timing test organizer code (this server run only): {operator_code}")
        print("Press Ctrl+C to stop.", flush=True)

    web.run_app(app, host=host, port=port, print=announce)
