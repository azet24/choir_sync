"""Authoritative song transport for one rehearsal session."""

from collections import deque
from dataclasses import asdict, dataclass, replace
from typing import Any

LEAD_MS = 1000
COUNT_IN_HEADROOM_MS = 150
MAX_PENDING = 32


class SessionError(ValueError):
    """An invalid or unauthorized rehearsal command."""


@dataclass(frozen=True)
class Playback:
    """A revision with a scheduled effective time and a musical position anchor."""

    revision: int
    song_id: str
    song_version: str
    status: str
    tempo_bpm: float
    position_beats: float
    execute_at_server_ms: float
    position_at_server_ms: float
    range_start_beat: float
    range_end_beat: float
    loop: bool = False
    countdown_measures: int = 0
    metronome: bool = False
    count_in_start_server_ms: float | None = None
    count_in_pulse_ms: float | None = None

    @classmethod
    def for_song(cls, song: dict[str, Any], execution: float) -> "Playback":
        return cls(
            0,
            song["id"],
            song["version"],
            "stopped",
            song["default_tempo_bpm"],
            0,
            execution,
            execution,
            0,
            song["duration_beats"],
        )

    def projected(self, at_ms: float) -> tuple[str, float]:
        if self.status != "playing" or at_ms <= self.position_at_server_ms:
            return self.status, self.position_beats
        beat = (
            self.position_beats
            + (at_ms - self.position_at_server_ms) * self.tempo_bpm / 60_000
        )
        if beat < self.range_end_beat:
            return "playing", beat
        if self.loop:
            span = self.range_end_beat - self.range_start_beat
            return "playing", self.range_start_beat + (
                beat - self.range_start_beat
            ) % span
        return "stopped", self.range_end_beat


PLAYBACK_COMMANDS = frozenset(
    {
        "request_song_change",
        "request_play",
        "request_resume",
        "request_pause",
        "request_stop",
        "request_restart",
        "request_seek",
        "request_tempo_change",
        "request_range_change",
        "request_loop_change",
        "request_countdown_change",
        "request_metronome_change",
    }
)


def _bounded(value: Any, minimum: float, maximum: float) -> float:
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise SessionError("invalid_value")
    return value


class PlaybackQueue:
    """Keep the effective revision and a bounded queue of future changes."""

    def __init__(self, song: dict[str, Any], now: float):
        self.current = Playback.for_song(song, now)
        self.pending: deque[Playback] = deque()
        self.revision = 0

    def advance(self, now: float) -> None:
        while self.pending and self.pending[0].execute_at_server_ms <= now:
            self.current = self.pending.popleft()

    def snapshot(self, now: float) -> dict[str, Any]:
        self.advance(now)
        return {
            "revision": self.revision,
            "effective": asdict(self.current),
            "pending": [asdict(state) for state in self.pending],
        }

    def halt(self, now: float) -> None:
        """Cancel pending changes and stop when the leader departs."""
        self.advance(now)
        self.pending.clear()
        self.revision += 1
        self.current = replace(
            self.current,
            revision=self.revision,
            status="stopped",
            position_beats=self.current.range_start_beat,
            execute_at_server_ms=now,
            position_at_server_ms=now,
            count_in_start_server_ms=None,
            count_in_pulse_ms=None,
        )

    def stage(
        self,
        command: dict[str, Any],
        songs: dict[str, Any],
        now: float,
        lead_ms: float = LEAD_MS,
    ) -> None:
        self.advance(now)
        if len(self.pending) >= MAX_PENDING:
            raise SessionError("too_many_changes")
        base = self.pending[-1] if self.pending else self.current
        execution = max(now + lead_ms, base.execute_at_server_ms + 1)
        kind = command["type"]
        status, position = base.projected(execution)
        anchor = execution
        count_start = count_pulse = None
        # A non-transport edit during the count-in retains its remaining duration.
        if status == "playing" and base.position_at_server_ms > execution:
            anchor = base.position_at_server_ms
            count_start = base.count_in_start_server_ms
            count_pulse = base.count_in_pulse_ms
        update: dict[str, Any] = {}

        match kind:
            case "request_song_change":
                song_id = command.get("song_id")
                if not isinstance(song_id, str) or song_id not in songs:
                    raise SessionError("unknown_song")
                base = Playback.for_song(songs[song_id], execution)
                status, position, anchor = "stopped", 0, execution
                count_start = count_pulse = None
            case "request_play" | "request_resume" | "request_restart":
                restart = (
                    kind == "request_restart"
                    or status == "stopped"
                    or position >= base.range_end_beat
                )
                position = base.range_start_beat if restart else position
                status = "playing"
                anchor = execution
                count_start = count_pulse = None
                if (
                    restart
                    or kind == "request_play"
                    and position == base.range_start_beat
                ):
                    meter = songs[base.song_id]["time_signature"]
                    pulses = base.countdown_measures * meter["numerator"]
                    if pulses:
                        count_start = execution + COUNT_IN_HEADROOM_MS
                        count_pulse = 60_000 / base.tempo_bpm * 4 / meter["denominator"]
                        anchor = count_start + pulses * count_pulse
            case "request_pause":
                status, anchor = "paused", execution
                count_start = count_pulse = None
            case "request_stop":
                status, position, anchor = "stopped", base.range_start_beat, execution
                count_start = count_pulse = None
            case "request_seek":
                position = _bounded(
                    command.get("position_beats"),
                    base.range_start_beat,
                    base.range_end_beat,
                )
                anchor = execution
                count_start = count_pulse = None
                if status == "stopped" and position != base.range_start_beat:
                    status = "paused"
                if position == base.range_end_beat and status == "playing":
                    if base.loop:
                        position = base.range_start_beat
                    else:
                        status = "paused"
            case "request_tempo_change":
                update["tempo_bpm"] = _bounded(command.get("tempo_bpm"), 40, 180)
            case "request_range_change":
                duration = songs[base.song_id]["duration_beats"]
                start = _bounded(command.get("range_start_beat"), 0, duration)
                end = _bounded(command.get("range_end_beat"), start, duration)
                if end - start < 0.125 - 1e-8:
                    raise SessionError("invalid_value")
                update.update(range_start_beat=start, range_end_beat=end)
                position, anchor = start, execution
                count_start = count_pulse = None
            case "request_countdown_change":
                value = command.get("countdown_measures")
                if type(value) is not int or not 0 <= value <= 2:
                    raise SessionError("invalid_value")
                update["countdown_measures"] = value
            case "request_loop_change" | "request_metronome_change":
                field = "loop" if kind == "request_loop_change" else "metronome"
                if type(command.get(field)) is not bool:
                    raise SessionError("invalid_value")
                update[field] = command[field]

        self.revision += 1
        self.pending.append(
            replace(
                base,
                revision=self.revision,
                status=status,
                position_beats=position,
                execute_at_server_ms=execution,
                position_at_server_ms=anchor,
                count_in_start_server_ms=count_start,
                count_in_pulse_ms=count_pulse,
                **update,
            )
        )
