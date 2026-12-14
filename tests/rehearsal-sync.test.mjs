import assert from "node:assert/strict";
import test from "node:test";

import { audioBridge, localTime, RehearsalClock, serverTime } from "../src/choir_sync/static/rehearsal-clock.mjs";
import { measureEntry, RehearsalScheduler } from "../src/choir_sync/static/rehearsal-scheduler.mjs";

const song = {
  id: "fixture", version: "1", time_signature: { numerator: 4, denominator: 4 },
  voices: [{ id: "part", notes: [{ pitch: 60, start_beat: 0, duration_beats: 4 }] }],
};
const stopped = {
  revision: 0, status: "stopped", position_beats: 0, position_at_server_ms: 0,
  execute_at_server_ms: 0, range_start_beat: 0, range_end_beat: 4, tempo_bpm: 120,
  metronome: true, loop: true,
};
const playing = { ...stopped, revision: 1, status: "playing", execute_at_server_ms: 2000, position_at_server_ms: 2000 };
const start = { revision: 1, effective: stopped, pending: [playing] };
const fixedBridge = (now) => ({ audioNow: now / 1000, toAudio: (time) => time / 1000, toServer: (time) => time * 1000 });

function feed(clock, local, serverAt, outbound, inbound) {
  clock.sample(local(serverAt), serverAt + outbound, serverAt + outbound + 0.3, local(serverAt + outbound + 0.3 + inbound));
}

test("the clock estimates drift, rejects spikes, and exposes a persistent phase jump for boundary recovery", () => {
  const clock = new RehearsalClock();
  const local = (server) => 250 + server * 1.00019;
  for (let index = 0; index < 35; index += 1) {
    feed(clock, local, index * 2000, 3 + index % 2, index === 22 ? 180 : 4);
  }
  const at = local(70_000);
  const model = clock.read(at);
  assert.ok(Math.abs(serverTime(model, at) - 70_000) < 2);
  assert.ok(Math.abs(model.drift + 0.00019) < 0.00008);
  assert.ok(Math.abs(localTime(model, serverTime(model, at)) - at) < 1e-8);
  assert.equal(clock.correction(), null);
  const shifted = (server) => local(server) + 60;
  for (const at of [70_000, 72_000, 74_000]) feed(clock, shifted, at, 3, 4);
  const target = clock.correction();
  assert.ok(target);
  assert.ok(Math.abs(serverTime(target, shifted(74_010)) - 74_010) < 2);
  assert.ok(Math.abs(serverTime(clock.read(shifted(74_010)), shifted(74_010)) - 74_010) > 40);
  clock.rebase(shifted(74_010));
  assert.equal(clock.correction(), null);
  assert.equal(clock.read(shifted(100_000)), null);
});

test("future pause cuts a sustained note at the revision boundary and stale snapshots do not restart it", () => {
  const notes = [];
  const scheduler = new RehearsalScheduler(() => song, (_song, event, onset) => {
    const note = { event, onset, cuts: [] };
    notes.push(note);
    return { cut: (when) => note.cuts.push(when) };
  });
  for (let now = 1700; now <= 2000; now += 25) scheduler.update(start, fixedBridge(now));
  const sustained = notes.find(({ event }) => event.pitch === 60);
  assert.equal(sustained.onset, 2);
  const paused = { ...playing, revision: 2, status: "paused", execute_at_server_ms: 2050, position_at_server_ms: 2050 };
  const change = { revision: 2, effective: playing, pending: [paused] };
  scheduler.update(change, fixedBridge(2005));
  assert.deepEqual(sustained.cuts, [2.05]);
  const count = notes.length;
  for (let now = 2025; now < 3000; now += 25) scheduler.update(start, fixedBridge(now));
  assert.equal(notes.length, count);
});

test("offline audio is clipped at the grace deadline, including an already scheduled sustain", () => {
  const notes = [];
  const scheduler = new RehearsalScheduler(() => song, (_song, event, onset) => {
    const note = { event, onset, cuts: [] };
    notes.push(note);
    return { cut: (when) => note.cuts.push(when) };
  });
  for (let now = 1700; now <= 2000; now += 25) scheduler.update(start, fixedBridge(now));
  for (let now = 2025; now < 3200; now += 25) scheduler.update(start, fixedBridge(now), 2550);
  assert.deepEqual(notes.find(({ event }) => event.pitch === 60).cuts, [2.55]);
  assert.ok(notes.every(({ onset }) => onset < 2.55));
});

test("a seek received after its deadline cancels the obsolete sound and waits for safe entry", () => {
  const notes = [];
  const scheduler = new RehearsalScheduler(() => song, (_song, event, onset) => {
    const note = { event, onset, cuts: [] };
    notes.push(note);
    return { cut: (when) => note.cuts.push(when) };
  });
  for (let now = 1700; now <= 2300; now += 25) scheduler.update(start, fixedBridge(now));
  const seek = { ...playing, revision: 2, position_beats: 1, execute_at_server_ms: 2200, position_at_server_ms: 2200 };
  const late = { revision: 2, effective: seek, pending: [] };
  for (let now = 2325; now < 3850; now += 25) scheduler.update(late, fixedBridge(now));
  assert.equal(scheduler.lateEvents, 1);
  assert.equal(scheduler.entryAt, 3700);
  const pitches = notes.filter(({ event }) => event.pitch === 60);
  assert.equal(pitches[0].cuts.length, 1);
  assert.ok(Math.abs(pitches[0].cuts[0] - 2.333) < 1e-8);
  assert.ok(Math.abs(pitches[1].onset - 3.7) < 1e-8);
});

test("late join, seek and tempo revisions schedule from their authoritative musical positions", () => {
  const notes = [];
  const scheduler = new RehearsalScheduler(() => song, (_song, event, onset) => {
    notes.push({ event, onset });
    return { cut() {} };
  });
  for (let now = 2300; now < 4000; now += 25) scheduler.update(start, fixedBridge(now));
  assert.equal(scheduler.entryAt, 4000);
  assert.equal(notes.find(({ event }) => event.pitch === 60).onset, 4);
  const seek = { ...playing, revision: 2, execute_at_server_ms: 5050, position_at_server_ms: 5050, position_beats: 2, tempo_bpm: 60 };
  const seeking = { revision: 2, effective: playing, pending: [seek] };
  for (let now = 4000; now < 5300; now += 25) scheduler.update(seeking, fixedBridge(now));
  const rearticulated = notes.find(({ onset, event }) => onset === 5.05 && event.pitch === 60);
  assert.equal(rearticulated.event.duration, 2);
  const entry = measureEntry(seek, song, 5500);
  scheduler.realign(entry, 2, fixedBridge(entry.at - 150));
  assert.equal(scheduler.realignments, 1);
  assert.equal(scheduler.entryAt, entry.at);
});

test("count-in clocks stay anchored when the tempo revision changes during the count", () => {
  const notes = [];
  const scheduler = new RehearsalScheduler(() => song, (_song, event, onset) => {
    notes.push({ event, onset });
    return { cut() {} };
  });
  const count = { ...playing, count_in_start_server_ms: 2150, count_in_pulse_ms: 500, position_at_server_ms: 4150 };
  const tempo = { ...count, revision: 2, tempo_bpm: 90, execute_at_server_ms: 2600 };
  const snapshot = { revision: 2, effective: stopped, pending: [count, tempo] };
  for (let now = 1775; now <= 4200; now += 25) scheduler.update(snapshot, fixedBridge(now));
  assert.deepEqual(notes.filter(({ event }) => event.voice === undefined).slice(0, 5).map(({ onset }) => onset), [2.15, 2.65, 3.15, 3.65, 4.15]);
  assert.equal(notes.find(({ event }) => event.pitch === 60).onset, 4.15);
});

test("ten minutes of clock and audio drift preserve logical event alignment", () => {
  function simulate({ localRate, localOffset, audioRate, delay, asymmetry, phase }) {
    const clock = new RehearsalClock();
    const onsets = new Map();
    const local = (time) => localOffset + time * localRate;
    const audio = (time) => 5 + time * audioRate / 1000;
    const scheduler = new RehearsalScheduler(() => song, (_song, event, when) => {
      if (event.voice === undefined) {
        const actual = (when - 5) * 1000 / audioRate;
        const pulse = Math.round((actual - 2000) / 500);
        if (pulse >= 0 && pulse < 1200) {
          assert.ok(!onsets.has(pulse), `duplicate pulse ${pulse}`);
          onsets.set(pulse, actual);
        }
      }
      return { cut() {} };
    });
    let probe = 0;
    for (let now = phase; now < 602_000; now += 25) {
      const injected = probe % 23 === 0 && probe > 0 ? 99 : 0;
      const outbound = delay + probe % 3;
      const inbound = delay + asymmetry + injected;
      if (now >= probe + outbound + inbound + 0.3) {
        feed(clock, local, probe, outbound, inbound);
        probe += probe < 900 ? 150 : 2000;
      }
      const model = clock.read(local(now));
      if (model) scheduler.update(start, audioBridge(null, model, local(now), audio(now)));
    }
    assert.equal(onsets.size, 1200);
    return onsets;
  }
  const results = [
    simulate({ localRate: 1.00012, localOffset: 900, audioRate: 0.99993, delay: 4, asymmetry: 3, phase: 0 }),
    simulate({ localRate: 0.99988, localOffset: 300, audioRate: 1.00008, delay: 8, asymmetry: -5, phase: 11 }),
    simulate({ localRate: 1.00005, localOffset: 1500, audioRate: 1.00013, delay: 12, asymmetry: 11, phase: 19 }),
  ];
  const errors = Array.from({ length: 1200 }, (_, pulse) => {
    const actual = results.map((onsets) => onsets.get(pulse));
    return Math.max(...actual) - Math.min(...actual);
  }).sort((a, b) => a - b);
  const p95 = errors[Math.ceil(0.95 * errors.length) - 1];
  const worst = errors.at(-1);
  assert.ok(worst < 20, `worst logical skew ${worst} ms`);
  console.log(`600 s, 3 simulated clients, 1200 clicks per client: p95 ${p95.toFixed(2)} ms, max ${worst.toFixed(2)} ms`);
});
