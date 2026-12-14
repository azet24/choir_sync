"""Validate and load beat-based JSON scores for local practice."""

import json
import re
from pathlib import Path
from typing import Any

BUNDLED_SONGS = Path(__file__).with_name("songs")
MAX_FILE_BYTES = 2_000_000
_ID = re.compile(r"[a-z][a-z0-9_-]{0,63}")


class SongError(ValueError):
    """The score is malformed or outside the supported limits."""


def _object(value: Any, label: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise SongError(f"{label} must be an object")
    return value


def _list(value: Any, label: str, minimum: int, maximum: int) -> list[Any]:
    if not isinstance(value, list) or not minimum <= len(value) <= maximum:
        raise SongError(f"{label} must be a list with {minimum} to {maximum} entries")
    return value


def _text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 160:
        raise SongError(f"{label} must contain 1 to 160 characters")
    return value.strip()


def _id(value: Any, label: str) -> str:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise SongError(f"{label} must be a lowercase identifier")
    return value


def _number(value: Any, label: str, low: float, high: float) -> float:
    if type(value) not in (int, float) or not low <= value <= high:
        raise SongError(f"{label} must be a number from {low:g} to {high:g}")
    return value


def _integer(value: Any, label: str, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise SongError(f"{label} must be an integer from {low} to {high}")
    return value


def _distinct(key: str, seen: set[str], label: str) -> None:
    if key in seen:
        raise SongError(f"duplicate {label} {key!r}")
    seen.add(key)


def validate_song(data: Any) -> dict[str, Any]:
    """Return a canonical score with validated metadata, sections, and sorted notes."""
    song = _object(data, "song")
    duration = _number(song.get("duration_beats"), "duration_beats", 0.125, 10_000)
    signature = _object(song.get("time_signature"), "time_signature")
    numerator = _integer(signature.get("numerator"), "numerator", 1, 32)
    denominator = _integer(signature.get("denominator"), "denominator", 1, 32)
    if denominator & (denominator - 1):
        raise SongError("denominator must be a power of two")

    sections = []
    section_ids: set[str] = set()
    for raw in _list(song.get("sections", []), "sections", 0, 256):
        section = _object(raw, "section")
        key = _id(section.get("id"), "section.id")
        _distinct(key, section_ids, "section id")
        start = _number(section.get("start_beat"), f"{key}.start_beat", 0, duration)
        end = _number(section.get("end_beat"), f"{key}.end_beat", start, duration)
        if end - start < 0.125:
            raise SongError(f"section {key!r} must span at least an eighth of a beat")
        sections.append(
            {
                "id": key,
                "name": _text(section.get("name"), "section.name"),
                "start_beat": start,
                "end_beat": end,
            }
        )

    voices = []
    voice_ids: set[str] = set()
    total_notes = 0
    for raw in _list(song.get("voices"), "voices", 1, 24):
        voice = _object(raw, "voice")
        key = _id(voice.get("id"), "voice.id")
        _distinct(key, voice_ids, "voice id")
        notes = []
        for raw_note in _list(voice.get("notes"), f"{key}.notes", 0, 12_000):
            note = _object(raw_note, "note")
            start = _number(note.get("start_beat"), f"{key}.note start", 0, duration)
            length = _number(
                note.get("duration_beats"), f"{key}.note duration", 0.01, duration
            )
            if start + length > duration + 1e-8:
                raise SongError(f"a note in {key!r} extends beyond the song")
            notes.append(
                {
                    "pitch": _integer(note.get("pitch"), f"{key}.pitch", 0, 127),
                    "start_beat": start,
                    "duration_beats": length,
                }
            )
        total_notes += len(notes)
        if total_notes > 12_000:
            raise SongError("a song may contain up to 12000 notes")
        notes.sort(key=lambda note: note["start_beat"])
        voices.append(
            {"id": key, "name": _text(voice.get("name"), "voice.name"), "notes": notes}
        )

    result = {
        "id": _id(song.get("id"), "song.id"),
        "title": _text(song.get("title"), "song.title"),
        "version": _text(song.get("version"), "song.version"),
        "time_signature": {"numerator": numerator, "denominator": denominator},
        "default_tempo_bpm": _number(song.get("default_tempo_bpm"), "tempo", 40, 180),
        "duration_beats": duration,
        "sections": sections,
        "voices": voices,
    }
    for key in ("author", "key"):
        if key in song:
            result[key] = _text(song[key], key)
    if "draft" in song:
        if type(song["draft"]) is not bool:
            raise SongError("draft must be true or false")
        result["draft"] = song["draft"]
    return result


def load_library(
    directory: Path | None = None,
) -> tuple[dict[str, dict[str, Any]], list[str]]:
    """Load bundled and user scores, reporting invalid or duplicate files separately."""
    songs: dict[str, dict[str, Any]] = {}
    errors = []
    roots = [BUNDLED_SONGS] if directory is None else [BUNDLED_SONGS, directory]
    for root in roots:
        for path in sorted(root.glob("*.json")):
            try:
                with path.open("rb") as file:
                    payload = file.read(MAX_FILE_BYTES + 1)
                if len(payload) > MAX_FILE_BYTES:
                    raise SongError("file exceeds 2 MB")
                song = validate_song(json.loads(payload.decode("utf-8-sig")))
                if song["id"] in songs:
                    raise SongError(f"duplicate song id {song['id']!r}")
            except (OSError, ValueError, RecursionError) as error:
                errors.append(f"{path.name}: {error}")
            else:
                songs[song["id"]] = song
    return songs, errors
