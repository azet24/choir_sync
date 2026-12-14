const EPSILON = 1e-8;

export function measureLength(signature) {
  return signature.numerator * 4 / signature.denominator;
}

export function measureRange(song, first, last) {
  const length = measureLength(song.time_signature);
  const total = Math.ceil(song.duration_beats / length);
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > total) {
    return null;
  }
  const start = (first - 1) * length;
  const end = Math.min(last * length, song.duration_beats);
  return end - start >= 0.125 - EPSILON ? { start, end } : null;
}

function timelinePass(song, start, end, secondsPerBeat, metronome) {
  const events = [];
  for (const voice of song.voices) {
    for (const note of voice.notes) {
      const onset = Math.max(start, note.start_beat);
      const boundary = Math.min(end, note.start_beat + note.duration_beats);
      if (boundary - onset <= EPSILON) continue;
      events.push({
        time: (onset - start) * secondsPerBeat,
        duration: (boundary - onset) * secondsPerBeat,
        voice: voice.id,
        pitch: note.pitch,
      });
    }
  }
  if (metronome) {
    const meter = song.time_signature;
    const pulse = 4 / meter.denominator;
    for (let index = Math.ceil(start / pulse); index * pulse < end; index += 1) {
      const beat = index * pulse;
      events.push({
        time: (beat - start) * secondsPerBeat,
        duration: Math.min(0.035, (end - beat) * secondsPerBeat),
        accent: index % meter.numerator === 0,
      });
    }
  }
  return events.sort((left, right) => left.time - right.time);
}

export function makeTimeline(song, { range, position, tempo, loop, metronome, countIn }, startAt) {
  const secondsPerBeat = 60 / tempo;
  const pulseSeconds = 4 / song.time_signature.denominator * secondsPerBeat;
  const songStart = startAt + countIn * pulseSeconds;
  const firstDuration = (range.end - position) * secondsPerBeat;
  const countEvents = Array.from({ length: countIn }, (_, index) => ({
    time: index * pulseSeconds,
    duration: Math.min(0.035, pulseSeconds),
    accent: index === 0,
  }));
  return {
    range, position, secondsPerBeat, loop, startAt, songStart, firstDuration,
    pulseSeconds, countIn, countEvents,
    loopDuration: (range.end - range.start) * secondsPerBeat,
    firstEvents: timelinePass(song, position, range.end, secondsPerBeat, metronome),
    loopEvents: loop ? timelinePass(song, range.start, range.end, secondsPerBeat, metronome) : [],
  };
}

function passEvents(events, anchor, from, until, schedule) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (anchor + events[middle].time < from) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < events.length && anchor + events[index].time < until; index += 1) {
    schedule(events[index], anchor + events[index].time);
  }
}

export function scheduleWindow(timeline, from, until, schedule) {
  passEvents(timeline.countEvents, timeline.startAt, from, until, schedule);
  passEvents(timeline.firstEvents, timeline.songStart, from, until, schedule);
  if (!timeline.loop || timeline.loopEvents.length === 0) return;
  const firstLoop = timeline.songStart + timeline.firstDuration;
  const firstIndex = Math.max(0, Math.floor((from - firstLoop) / timeline.loopDuration));
  for (let index = firstIndex; firstLoop + index * timeline.loopDuration < until; index += 1) {
    passEvents(timeline.loopEvents, firstLoop + index * timeline.loopDuration, from, until, schedule);
  }
}

export function readTimeline(timeline, now) {
  const elapsed = now - timeline.songStart;
  if (elapsed < 0) {
    return {
      position: timeline.position,
      remaining: Math.min(timeline.countIn, Math.ceil(-elapsed / timeline.pulseSeconds)),
      ended: false,
    };
  }
  if (elapsed < timeline.firstDuration) {
    return { position: timeline.position + elapsed / timeline.secondsPerBeat, remaining: 0, ended: false };
  }
  if (!timeline.loop) return { position: timeline.range.end, remaining: 0, ended: true };
  const loopElapsed = (elapsed - timeline.firstDuration) % timeline.loopDuration;
  return { position: timeline.range.start + loopElapsed / timeline.secondsPerBeat, remaining: 0, ended: false };
}

export function polyphony(song) {
  const boundaries = song.voices.flatMap(({ notes }) => notes.flatMap(({ start_beat, duration_beats }) => [
    { beat: start_beat, change: 1 }, { beat: start_beat + duration_beats, change: -1 },
  ]));
  boundaries.sort((left, right) => left.beat - right.beat || left.change - right.change);
  let current = 0;
  let peak = 1;
  for (const { change } of boundaries) {
    current += change;
    peak = Math.max(peak, current);
  }
  return peak;
}
