import { currentPlayback, nextLoopMeasure, projectedPlayback } from "./session-clock.mjs";
import { makeTimeline, measureLength, scheduleWindow } from "./player-timeline.mjs";

const GUARD_SECONDS = 0.018;
const HORIZON_SECONDS = 0.22;
const ENTRY_LEAD_MS = 140;

export function measureEntry(state, song, earliest, lead = ENTRY_LEAD_MS) {
  if (!state || state.status !== "playing" || state.position_at_server_ms >= earliest) return null;
  const length = measureLength(song.time_signature);
  if (state.loop) return nextLoopMeasure(state, earliest, length, lead);
  const candidateTime = earliest + lead;
  const projected = projectedPlayback(state, candidateTime);
  const position = Math.ceil((projected.position - 1e-8) / length) * length;
  const at = position < state.range_end_beat - 1e-8
    ? candidateTime + Math.max(0, position - projected.position) * 60_000 / state.tempo_bpm
    : state.position_at_server_ms + (state.range_end_beat - state.position_beats) * 60_000 / state.tempo_bpm;
  return { position: Math.min(position, state.range_end_beat), at };
}

function timelineFor(state, song, entry) {
  const range = { start: state.range_start_beat, end: state.range_end_beat };
  const timeline = makeTimeline(song, {
    range, position: entry?.position ?? state.position_beats, tempo: state.tempo_bpm,
    loop: state.loop, metronome: state.metronome, countIn: 0,
  }, (entry?.at ?? state.position_at_server_ms) / 1000);
  const start = state.count_in_start_server_ms;
  const pulse = state.count_in_pulse_ms;
  if (!entry && Number.isFinite(start) && pulse > 0) {
    timeline.startAt = start / 1000;
    const count = Math.round((state.position_at_server_ms - start) / pulse);
    timeline.countEvents = Array.from({ length: count }, (_, index) => ({
      time: index * pulse / 1000, duration: Math.min(0.035, pulse / 1000), accent: index === 0,
    }));
  }
  return timeline;
}

export class RehearsalScheduler {
  revision = -1;
  cursor = null;
  entryAt = null;
  lateEvents = 0;
  realignments = 0;
  #needsEntry = true;
  #entry = null;
  #notes = [];
  #plans = new Map();
  #snapshot = null;
  #limit = Infinity;

  constructor(scoreFor, scheduleNote) {
    this.scoreFor = scoreFor;
    this.scheduleNote = scheduleNote;
  }

  reset(audioNow = 0, resetDiagnostics = false) {
    for (const note of this.#notes) note.handle.cut(audioNow + 0.008);
    this.#notes = [];
    this.#plans.clear();
    this.#snapshot = null;
    this.#limit = Infinity;
    this.revision = -1;
    this.cursor = null;
    this.entryAt = null;
    this.#entry = null;
    this.#needsEntry = true;
    if (resetDiagnostics) {
      this.lateEvents = 0;
      this.realignments = 0;
    }
  }

  #cut(serverAt, bridge) {
    const audioAt = Math.max(bridge.audioNow + 0.008, bridge.toAudio(serverAt));
    for (const note of this.#notes) {
      if (note.serverEnd <= serverAt && note.audioEnd <= audioAt) continue;
      note.handle.cut(audioAt);
      note.serverEnd = Math.min(note.serverEnd, serverAt);
      note.audioEnd = Math.min(note.audioEnd, audioAt);
    }
  }

  #setEntry(entry, revision) {
    this.#entry = entry ? { ...entry, revision } : null;
    this.entryAt = entry?.at ?? null;
    this.#plans.delete(revision);
  }

  realign(entry, revision, bridge) {
    this.#cut(entry.at, bridge);
    this.#setEntry(entry, revision);
    this.cursor = entry.at;
    this.#needsEntry = false;
    this.realignments += 1;
  }

  update(snapshot, bridge, limit = Infinity) {
    const safe = bridge.toServer(bridge.audioNow + GUARD_SECONDS);
    const until = Math.min(bridge.toServer(bridge.audioNow + HORIZON_SECONDS), limit);
    this.#notes = this.#notes.filter((note) => note.audioEnd > bridge.audioNow);
    if (limit < this.#limit) this.#cut(limit, bridge);
    this.#limit = limit;
    if (safe >= limit) return;
    if (snapshot.revision > this.revision) {
      const hadState = this.#snapshot !== null;
      const changes = [snapshot.effective, ...snapshot.pending].filter((state) => state.revision > this.revision);
      const firstChange = Math.min(...changes.map((state) => state.execute_at_server_ms));
      if (hadState && firstChange < (this.cursor ?? safe)) {
        this.#cut(firstChange, bridge);
        this.cursor = Math.max(firstChange, safe);
        if (firstChange < safe) {
          this.#needsEntry = true;
          this.lateEvents += 1;
        }
      }
      this.#snapshot = snapshot;
      this.revision = snapshot.revision;
      const active = new Set([snapshot.effective, ...snapshot.pending].map(({ revision }) => revision));
      for (const revision of this.#plans.keys()) if (!active.has(revision)) this.#plans.delete(revision);
    }
    const states = [this.#snapshot.effective, ...this.#snapshot.pending];
    const stateNow = currentPlayback(this.#snapshot, safe);
    if (!this.#needsEntry && this.cursor !== null && safe - this.cursor > 35 && projectedPlayback(stateNow, safe).status === "playing") {
      this.#cut(safe, bridge);
      this.#needsEntry = true;
      this.lateEvents += 1;
    }

    if (this.#needsEntry) {
      const song = this.scoreFor(stateNow);
      if (projectedPlayback(stateNow, safe).status === "playing" && !song) return;
      this.#setEntry(song ? measureEntry(stateNow, song, safe) : null, stateNow.revision);
      this.#needsEntry = false;
    }

    const from = Math.max(safe, this.cursor ?? safe);
    if (until <= from) return;
    for (let index = 0; index < states.length; index += 1) {
      const state = states[index];
      const boundary = Math.min(states[index + 1]?.execute_at_server_ms ?? Infinity, limit);
      const entry = this.#entry?.revision === state.revision ? this.#entry : null;
      const start = Math.max(from, state.execute_at_server_ms, entry?.at ?? -Infinity);
      const end = Math.min(until, boundary);
      if (state.status !== "playing" || start >= end) continue;
      const song = this.scoreFor(state);
      if (!song) {
        this.cursor = start;
        return;
      }
      if (!this.#plans.has(state.revision)) this.#plans.set(state.revision, timelineFor(state, song, entry));
      scheduleWindow(this.#plans.get(state.revision), start / 1000, end / 1000, (event, at) => {
        const onset = at * 1000;
        const serverEnd = Math.min(boundary, (at + event.duration) * 1000);
        const when = bridge.toAudio(onset);
        const audioEnd = bridge.toAudio(serverEnd);
        if (audioEnd - when < 0.001) return;
        const handle = this.scheduleNote(song, { ...event, duration: audioEnd - when }, when);
        this.#notes.push({ serverEnd, audioEnd, handle });
      });
    }
    this.cursor = until;
  }
}
