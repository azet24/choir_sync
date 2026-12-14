import assert from "node:assert/strict";
import test from "node:test";

import { audioTime, clockEstimate, clockSample, firstPlayableIndex } from "../src/choir_sync/static/click-clock.mjs";

test("clock samples reject bad delays and prefer the median of the lowest RTTs", () => {
  assert.equal(clockSample(0, 40, 35, 10), null);
  assert.equal(clockSample(0, 40, 55, 10), null);
  assert.equal(clockEstimate([]), null);
  const samples = [
    clockSample(0, 1002, 1002, 4),
    clockSample(0, 1003, 1003, 6),
    clockSample(0, 1004, 1004, 8),
    clockSample(0, 1030, 1031, 33),
    clockSample(0, 1100, 1101, 121),
  ];
  assert.deepEqual(clockEstimate(samples), { rtt: 4, offset: 1000 });
});

test("positive correction advances playback and late join skips expired clicks", () => {
  const run = { start_ms: 10_000, interval_ms: 1000, count: 600 };
  const anchor = { performanceTime: 8000, contextTime: 2 };
  assert.equal(audioTime(run.start_ms, 1000, 0, anchor), 3);
  assert.equal(audioTime(run.start_ms, 1000, 150, anchor), 2.85);
  assert.equal(firstPlayableIndex(run, 1000, 150, anchor, 3.1), 1);
  assert.equal(firstPlayableIndex(run, 1000, -150, anchor, 3.1), 0);
});

test("two simulated clients maintain alignment for 600 clicks with refreshed clocks", () => {
  const startsAt = 50_000;
  let worst = 0;
  for (let index = 0; index < 600; index += 1) {
    const target = startsAt + index * 1000;
    const onsets = [
      { offset: 3000 + 0.035 * index, residual: 15, asymmetric: 1 },
      { offset: -2000 - 0.048 * index, residual: 190, asymmetric: 4 },
    ].map(({ offset, residual, asymmetric }) => {
      const received = target - 500;
      const samples = [2, 3, 4, 20, 40].map((delay) => {
        const t0 = received - offset - delay - asymmetric;
        return clockSample(t0, received, received + 1, received + 1 + delay - offset);
      });
      const estimate = clockEstimate(samples);
      const anchor = { performanceTime: target - offset - 350, contextTime: index + 10 };
      const scheduled = audioTime(target, estimate.offset, residual, anchor);
      return anchor.performanceTime + (scheduled - anchor.contextTime) * 1000 + offset + residual;
    });
    worst = Math.max(worst, Math.abs(onsets[0] - onsets[1]));
  }
  assert.ok(worst < 2, `worst simulated skew was ${worst} ms`);
});
