import assert from "node:assert/strict";
import test from "node:test";

import { currentPlayback, nextLoopMeasure, projectedPlayback } from "../src/choir_sync/static/session-clock.mjs";

const playing = {
  revision: 1, status: "playing", position_beats: 0, position_at_server_ms: 1000,
  execute_at_server_ms: 1000, range_start_beat: 0, range_end_beat: 8,
  tempo_bpm: 120, loop: true,
};

test("a future command cannot become effective before its server timestamp", () => {
  const stopped = { ...playing, revision: 0, status: "stopped", execute_at_server_ms: 0 };
  const snapshot = { effective: stopped, pending: [playing] };
  assert.equal(currentPlayback(snapshot, 999), stopped);
  assert.equal(currentPlayback(snapshot, 1000), playing);
  assert.equal(projectedPlayback(playing, 5250).position, 0.5);
});

test("late loop entry requires enough lead and wraps through the loop", () => {
  assert.deepEqual(nextLoopMeasure(playing, 2350, 4, 300), { position: 4, at: 3000 });
  assert.deepEqual(nextLoopMeasure(playing, 2900, 4, 300), { position: 0, at: 5000 });
  assert.deepEqual(nextLoopMeasure({
    ...playing, position_beats: 1, range_start_beat: 1, range_end_beat: 2,
  }, 1000, 4, 225), { position: 1, at: 1500 });
});
