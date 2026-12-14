export const SAMPLE_LIMIT = 12;

export function clockSample(t0, t1, t2, t3) {
  if (![t0, t1, t2, t3].every(Number.isFinite) || t3 < t0 || t2 < t1) return null;
  const rtt = (t3 - t0) - (t2 - t1);
  if (rtt < 0 || rtt > 1000) return null;
  return { rtt, offset: ((t1 - t0) + (t2 - t3)) / 2 };
}

export function clockEstimate(samples) {
  if (samples.length < 5) return null;
  const best = [...samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
  return {
    rtt: best[0].rtt,
    offset: best.map((sample) => sample.offset).sort((a, b) => a - b)[1],
  };
}

export function audioTime(serverMs, offsetMs, correctionMs, anchor) {
  const localMs = serverMs - offsetMs - correctionMs;
  return anchor.contextTime + (localMs - anchor.performanceTime) / 1000;
}

export function firstPlayableIndex(run, offsetMs, correctionMs, anchor, earliestAudioTime) {
  const firstTime = audioTime(run.start_ms, offsetMs, correctionMs, anchor);
  return Math.max(0, Math.ceil((earliestAudioTime - firstTime) / (run.interval_ms / 1000)));
}
