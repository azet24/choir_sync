export function currentPlayback(snapshot, now) {
  if (!snapshot) return null;
  let state = snapshot.effective;
  for (const pending of snapshot.pending) {
    if (pending.execute_at_server_ms > now) break;
    state = pending;
  }
  return state;
}

export function projectedPlayback(state, now) {
  if (state.status !== "playing" || now <= state.position_at_server_ms) {
    return { status: state.status, position: state.position_beats };
  }
  const position = state.position_beats + (now - state.position_at_server_ms) * state.tempo_bpm / 60_000;
  if (position < state.range_end_beat) return { status: "playing", position };
  if (!state.loop) return { status: "stopped", position: state.range_end_beat };
  const span = state.range_end_beat - state.range_start_beat;
  return { status: "playing", position: state.range_start_beat + (position - state.range_start_beat) % span };
}

export function nextLoopMeasure(state, now, measureBeats, leadMs) {
  const earliest = now + leadMs;
  const { position } = projectedPlayback(state, earliest);
  const candidate = Math.ceil((position - 1e-8) / measureBeats) * measureBeats;
  const start = state.range_start_beat;
  const end = state.range_end_beat;
  const firstMeasure = Math.max(start, Math.ceil((start - 1e-8) / measureBeats) * measureBeats);
  if (candidate < end - 1e-8) {
    return { position: candidate, at: earliest + Math.max(0, candidate - position) * 60_000 / state.tempo_bpm };
  }
  const boundary = firstMeasure < end - 1e-8 ? firstMeasure : start;
  return { position: boundary, at: earliest + (end - position + boundary - start) * 60_000 / state.tempo_bpm };
}
