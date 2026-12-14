import asyncio
import json

import pytest
from aiohttp.test_utils import TestClient, TestServer

from choir_sync.player_server import create_app
from choir_sync.song_library import SongError, load_library, validate_song


def small_score() -> dict:
    return {
        "id": "duet",
        "title": "Duet",
        "version": "1",
        "time_signature": {"numerator": 6, "denominator": 8},
        "default_tempo_bpm": 84,
        "duration_beats": 3,
        "sections": [{"id": "half", "name": "Half", "start_beat": 0, "end_beat": 1.5}],
        "voices": [
            {
                "id": "first",
                "name": "First",
                "notes": [
                    {"pitch": 65, "start_beat": 1.5, "duration_beats": 1.5},
                    {"pitch": 64, "start_beat": 0.25, "duration_beats": 1},
                ],
            },
            {"id": "second", "name": "Second", "notes": []},
        ],
    }


def test_song_validation_handles_duets_and_fractional_positions():
    song = validate_song(small_score())
    assert len(song["voices"]) == 2
    assert [note["start_beat"] for note in song["voices"][0]["notes"]] == [0.25, 1.5]
    assert song["time_signature"] == {"numerator": 6, "denominator": 8}


@pytest.mark.parametrize(
    "pitch,start,length", [(True, 0, 1), (64, 2.5, 1), (64, 0, float("nan"))]
)
def test_song_validation_rejects_bad_notes(pitch, start, length):
    song = small_score()
    song["voices"][0]["notes"] = [
        {"pitch": pitch, "start_beat": start, "duration_beats": length}
    ]
    with pytest.raises(SongError):
        validate_song(song)


def test_player_serves_only_validated_scores(tmp_path):
    (tmp_path / "duet.json").write_text(json.dumps(small_score()), encoding="utf-8")
    (tmp_path / "broken.json").write_text("{", encoding="utf-8")
    songs, errors = load_library(tmp_path)
    assert set(songs) == {"first-light", "duet"}
    assert len(errors) == 1

    async def verify():
        async with TestClient(TestServer(create_app(tmp_path))) as client:
            async with client.get("/") as page:
                assert page.status == 200
                assert "Próba indywidualna" in await page.text()
            async with client.get("/api/songs") as response:
                library = await response.json()
                assert library["skipped"] == 1
                assert {song["id"] for song in library["songs"]} == set(songs)
            async with client.get("/api/songs/duet") as response:
                assert await response.json() == songs["duet"]
            async with client.get("/api/songs/broken") as response:
                assert response.status == 404

    asyncio.run(verify())
