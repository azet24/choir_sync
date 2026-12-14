"""Serve the standalone player and its validated scores over local HTTP."""

from pathlib import Path

from aiohttp import web

from choir_sync.song_library import load_library

STATIC = Path(__file__).with_name("static")
SONG_COUNTS = web.AppKey("song_counts", tuple)
SONGS = web.AppKey("validated_songs", dict)


def create_app(directory: Path | None = None) -> web.Application:
    """Build the player routes from validated JSON scores."""
    app = web.Application()
    add_player_routes(app, directory)
    app.router.add_static("/assets", STATIC)
    return app


def add_player_routes(app: web.Application, directory: Path | None = None) -> None:
    """Register the player and catalog with the given HTTP application."""
    songs, errors = load_library(directory)
    for error in errors:
        print(f"Skipped song: {error}", flush=True)
    app[SONG_COUNTS] = (len(songs), len(errors))
    app[SONGS] = songs

    async def index(_request: web.Request) -> web.FileResponse:
        return web.FileResponse(STATIC / "player.html")

    async def library(_request: web.Request) -> web.Response:
        return web.json_response(
            {
                "songs": [
                    {
                        "id": song["id"],
                        "title": song["title"],
                        "draft": song.get("draft", False),
                    }
                    for song in songs.values()
                ],
                "skipped": len(errors),
            }
        )

    async def get_song(request: web.Request) -> web.Response:
        song = songs.get(request.match_info["song_id"])
        if song is None:
            raise web.HTTPNotFound()
        return web.json_response(song)

    app.router.add_get("/", index)
    app.router.add_get("/api/songs", library)
    app.router.add_get("/api/songs/{song_id}", get_song)
