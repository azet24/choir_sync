import assert from "node:assert/strict";
import test from "node:test";

import { channelLevels, emphasize, makeMix } from "../src/choir_sync/static/player-mixer.mjs";
import { makeTimeline, measureRange, polyphony, readTimeline, scheduleWindow } from "../src/choir_sync/static/player-timeline.mjs";

const song = {
  duration_beats: 9.5,
  time_signature: { numerator: 6, denominator: 8 },
  voices: [
    { id: "upper", notes: [{ pitch: 62, start_beat: 1, duration_beats: 5 }] },
    { id: "lower", notes: [{ pitch: 57, start_beat: 3, duration_beats: 3 }] },
  ],
};

function timeline(options = {}) {
  return makeTimeline(song, {
    range: { start: 3, end: 6 }, position: 4, tempo: 120,
    loop: true, metronome: false, countIn: 0, ...options,
  }, 10);
}

test("measure ranges follow their time signature and clip the last measure", () => {
  assert.deepEqual(measureRange(song, 2, 4), { start: 3, end: 9.5 });
  assert.equal(measureRange(song, 3, 2), null);
  assert.equal(measureRange(song, 1, 5), null);
  assert.equal(measureRange({ ...song, duration_beats: 9.001 }, 4, 4), null);
  assert.equal(polyphony(song), 2);
});

test("seeking inside a sustain rearticulates and clips it at each loop boundary", () => {
  const plan = timeline();
  const notes = [];
  const record = (event, at) => notes.push([event.pitch, at, event.duration]);
  scheduleWindow(plan, 10, 11, record);
  scheduleWindow(plan, 11, 12.5, record);
  scheduleWindow(plan, 12.5, 13, record);
  assert.deepEqual(notes, [
    [62, 10, 1], [57, 10, 1], [62, 11, 1.5], [57, 11, 1.5], [62, 12.5, 1.5], [57, 12.5, 1.5],
  ]);
  assert.equal(readTimeline(plan, 12.75).position, 3.5);
});

test("count-in and metronome share the musical clock and non-looping tracks end", () => {
  const plan = timeline({ position: 3, countIn: 6, metronome: true, loop: false });
  const clicks = [];
  scheduleWindow(plan, 10, 13, (event, at) => { if (!event.voice) clicks.push(at); });
  assert.equal(clicks.length, 12);
  assert.equal(plan.songStart, 11.5);
  assert.equal(readTimeline(plan, 10.25).remaining, 5);
  assert.deepEqual(readTimeline(plan, 13), { position: 6, remaining: 0, ended: true });
});

test("mute, solo and emphasis are independent of voice count", () => {
  const mix = makeMix(song.voices, { master: 0.4, voices: { lower: { level: 0.3, solo: true } } });
  assert.equal(mix.master, 0.4);
  assert.deepEqual(channelLevels(mix), { upper: 0, lower: 0.3 });
  mix.voices.lower.mute = true;
  assert.deepEqual(channelLevels(mix), { upper: 0, lower: 0 });
  emphasize(mix, "upper");
  assert.deepEqual(channelLevels(mix), { upper: 1, lower: 0.15 });
  emphasize(mix, null);
  assert.deepEqual(channelLevels(mix), { upper: 1, lower: 1 });
});
