import { clockSample } from "./click-clock.mjs";

const MAX_SAMPLES = 32;
const STALE_MS = 12_000;
const MAX_DRIFT = 0.0005;
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
const median = (numbers) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];

function estimate(samples, localMs) {
  if (samples.length < 5) return null;
  const floor = Math.min(...samples.map(({ rtt }) => rtt));
  const narrow = samples.filter(({ rtt }) => rtt <= floor + Math.max(2, floor * 0.35));
  const lowDelay = narrow.length >= 3 ? narrow : [...samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
  lowDelay.sort((a, b) => a.at - b.at);
  const slopes = [];
  for (let first = 0; first < lowDelay.length; first += 1) {
    for (let second = first + 1; second < lowDelay.length; second += 1) {
      const gap = lowDelay[second].at - lowDelay[first].at;
      if (gap >= 12_000) slopes.push((lowDelay[second].offset - lowDelay[first].offset) / gap);
    }
  }
  const drift = slopes.length ? clamp(median(slopes), MAX_DRIFT) : 0;
  const offset = median(lowDelay.map((sample) => sample.offset + (localMs - sample.at) * drift));
  const spread = median(lowDelay.map((sample) => Math.abs(offset - sample.offset - (localMs - sample.at) * drift)));
  const rtt = median(samples.slice(-5).map((sample) => sample.rtt));
  const uncertainty = median(lowDelay.map((sample) => sample.rtt)) / 2 + spread;
  return { at: localMs, offset, drift, rtt, uncertainty };
}

export function serverTime(model, localMs) {
  return localMs + model.offset + (localMs - model.at) * model.drift;
}

export function localTime(model, serverMs) {
  return model.at + (serverMs - model.at - model.offset) / (1 + model.drift);
}

export function audioBridge(context, model, observedAt = performance.now(), audioNow = context.currentTime, timing = {}) {
  const audioAnchor = timing.timestamp?.contextTime ?? audioNow;
  const clientAnchor = timing.timestamp?.performanceTime ?? observedAt;
  const correction = timing.correction ?? 0;
  return {
    audioNow,
    toAudio: (serverMs) => audioAnchor + (localTime(model, serverMs) - clientAnchor - correction) / 1000,
    toServer: (audioTime) => serverTime(model, clientAnchor + (audioTime - audioAnchor) * 1000 + correction),
  };
}

export class RehearsalClock {
  #samples = [];
  #model = null;
  #target = null;
  #stepSamples = [];

  sample(t0, t1, t2, t3) {
    const sample = clockSample(t0, t1, t2, t3);
    if (!sample) return;
    const at = (t0 + t3) / 2;
    const previous = this.#model;
    const phaseError = previous ? sample.offset - (serverTime(previous, at) - at) : 0;
    const lowDelay = !previous || sample.rtt <= previous.rtt + Math.max(4, previous.rtt * 0.5);
    if (lowDelay && Math.abs(phaseError) > 30) {
      if (this.#stepSamples.some((candidate) => Math.abs(candidate.offset - sample.offset) > 12)) this.#stepSamples = [];
      this.#stepSamples.push({ ...sample, at });
      if (this.#stepSamples.length >= 3) {
        const cluster = this.#stepSamples.slice(-3);
        this.#target = { at: t3, offset: median(cluster.map((candidate) => candidate.offset)), drift: 0,
          rtt: median(cluster.map((candidate) => candidate.rtt)), uncertainty: sample.rtt / 2 };
        this.#stepSamples = cluster;
      }
    } else if (lowDelay) {
      this.#stepSamples = [];
      this.#target = null;
    }

    // Keep an isolated phase jump from moving the model already used for audio.
    if (previous && Math.abs(phaseError) > 30 && lowDelay) return;
    this.#samples.push({ ...sample, at });
    if (this.#samples.length > MAX_SAMPLES) this.#samples.shift();
    const next = estimate(this.#samples, t3);
    if (!next) return;
    if (previous) {
      const expectedOffset = serverTime(previous, t3) - t3;
      next.offset = expectedOffset + clamp(next.offset - expectedOffset, Math.max(0, t3 - previous.at) * 0.002);
    }
    this.#model = next;
  }

  read(now) {
    if (this.#target && now - this.#target.at > STALE_MS) this.#target = null;
    return this.#model && (now - this.#model.at <= STALE_MS || this.#target) ? this.#model : null;
  }

  correction() {
    return this.#target;
  }

  rebase(now) {
    if (!this.#target) return this.read(now);
    this.#model = this.#target;
    this.#samples = this.#stepSamples;
    this.#stepSamples = [];
    this.#target = null;
    return this.#model;
  }
}
