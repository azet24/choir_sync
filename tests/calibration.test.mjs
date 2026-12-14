import assert from "node:assert/strict";
import test from "node:test";

import { decodeProfiles, usableOutputTimestamp, validCorrection } from "../src/choir_sync/static/calibration.mjs";
import { audioBridge } from "../src/choir_sync/static/rehearsal-clock.mjs";
import { OFFLINE_PLAY_MS, retryDelay } from "../src/choir_sync/static/session-client.mjs";

test("headphone profiles preserve signed residuals and enforce five millisecond steps", () => {
  assert.equal(validCorrection(-300), true);
  assert.equal(validCorrection(4), false);
  assert.equal(validCorrection(305), false);
  assert.equal(validCorrection("25"), false);
  const profiles = decodeProfiles([["Wired", -15], ["Bluetooth", 125], [" ", 0], ["Invalid", 14], null]);
  assert.deepEqual([...profiles], [["Wired", -15], ["Bluetooth", 125]]);
});

test("output timing uses a recent browser timestamp with signed manual compensation", () => {
  const timestamp = { contextTime: 9.91, performanceTime: 995 };
  const device = { getOutputTimestamp: () => timestamp };
  assert.equal(usableOutputTimestamp(device, 1000, 10), timestamp);
  assert.equal(usableOutputTimestamp(device, 1600, 10), null);
  assert.equal(usableOutputTimestamp({}, 1000, 10), null);
  const clock = { at: 1000, offset: 2000, drift: 0 };
  const base = audioBridge(device, clock, 1000, 10, { timestamp });
  const compensated = audioBridge(device, clock, 1000, 10, { timestamp, correction: 125 });
  assert.ok(Math.abs(base.toAudio(3300) - compensated.toAudio(3300) - 0.125) < 1e-8);
  assert.equal(compensated.toServer(compensated.toAudio(3300)), 3300);
});

test("retry delays grow to a cap and offline audio has a bounded grace period", () => {
  assert.deepEqual(Array.from({ length: 7 }, (_, index) => retryDelay(index)), [500, 1000, 2000, 4000, 8000, 8000, 8000]);
  assert.equal(OFFLINE_PLAY_MS, 5000);
});
