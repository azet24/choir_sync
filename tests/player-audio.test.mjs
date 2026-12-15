import assert from "node:assert/strict";
import test from "node:test";

import { PracticeAudio } from "../src/choir_sync/static/player-audio.mjs";
import { makeMix } from "../src/choir_sync/static/player-mixer.mjs";

class AudioFixture {
  currentTime = 0;
  state = "running";
  oscillators = [];

  addEventListener() {}
  async resume() {}

  createGain() {
    return {
      connect: (destination) => destination,
      disconnect() {},
      gain: {
        setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {}, cancelScheduledValues() {},
      },
    };
  }

  createOscillator() {
    const oscillator = {
      frequency: {}, connect: (destination) => destination, disconnect() {},
      start(at) { this.started = at; }, stop(at) { this.stopped = at; },
    };
    this.oscillators.push(oscillator);
    return oscillator;
  }
}

test("switching timbre replaces only future voice notes and keeps existing cutoffs", async (context) => {
  context.mock.method(globalThis, "setInterval", () => null);
  globalThis.AudioContext = AudioFixture;
  context.after(() => { delete globalThis.AudioContext; });
  const song = {
    id: "song", time_signature: { numerator: 4, denominator: 4 },
    voices: [{ id: "alto", notes: [
      { pitch: 60, start_beat: 0, duration_beats: 2 },
      { pitch: 62, start_beat: 0.2, duration_beats: 1 },
    ] }],
  };
  const mix = makeMix(song.voices);
  const engine = new PracticeAudio();
  engine.setSong(song, mix);
  await engine.enable();
  engine.play({ range: { start: 0, end: 4 }, tempo: 120, countIn: 0, loop: false, metronome: false });
  engine.prepareRehearsal(song, () => mix);
  engine.scheduleRehearsalNote(song, { voice: "alto", pitch: 60, duration: 1 }, 0.4).cut(0.55);
  engine.scheduleRehearsalNote(song, { duration: 0.035 }, 0.5);
  const [sounding, queued, shared, click] = engine.context.oscillators;
  const queuedEnd = queued.stopped;
  engine.context.currentTime = 0.1;
  engine.setPreset("sine");
  const replacements = engine.context.oscillators.slice(4);
  assert.equal(sounding.stopped, 1.05);
  assert.equal(click.stopped, 0.535);
  assert.equal(queued.stopped, 0.1);
  assert.equal(shared.stopped, 0.1);
  assert.deepEqual(replacements.map((note) => [note.type, note.started, note.stopped]), [
    ["sine", queued.started, queuedEnd], ["sine", 0.4, 0.55],
  ]);
  assert.equal(replacements[0].frequency.value, queued.frequency.value);
});
