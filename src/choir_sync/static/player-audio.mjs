import { channelLevels } from "./player-mixer.mjs";
import { makeTimeline, polyphony, readTimeline, scheduleWindow } from "./player-timeline.mjs";

const TIMBRES = {
  soft: [["triangle", 1, 1]],
  sine: [["sine", 1, 1]],
  organ: [["sine", 1, 0.63], ["sine", 2, 0.25], ["sine", 3, 0.12]],
  piano: [["triangle", 1, 0.72], ["sine", 2, 0.20], ["sine", 3, 0.08]],
};

export class PracticeAudio {
  context = null;
  song = null;
  mix = null;
  timer = null;
  timeline = null;
  position = 0;
  #local = null;
  #shared = new Map();
  #nodes = new Set();
  #futureNotes = new Map();
  #preset = "soft";
  #scheduledUntil = 0;

  setSong(song, mix) {
    this.pause();
    this.song = song;
    this.position = 0;
    this.mix = mix;
    this.#local?.master.disconnect();
    if (this.context) this.#local = this.#bank(song, mix);
  }

  async enable() {
    if (!this.context) {
      this.context = new AudioContext();
      if (this.song) this.#local = this.#bank(this.song, this.mix);
      this.context.addEventListener("statechange", () => {
        if (this.context.state !== "running") this.pause();
      });
    }
    await this.context.resume();
    return this.context.state === "running";
  }

  setMix(mix) {
    this.mix = mix;
    if (!this.context || !this.song) return;
    if (this.#local) this.#applyMix(this.#local, mix);
    const bank = this.#shared.get(this.song.id);
    if (bank) this.#applyMix(bank, mix);
  }

  setPreset(preset) {
    if (!Object.hasOwn(TIMBRES, preset) || preset === this.#preset) return;
    this.#preset = preset;
    if (!this.context) return;
    for (const [note, pending] of this.#futureNotes) {
      const now = this.context.currentTime;
      if (pending.when <= now) this.#futureNotes.delete(note);
      else pending.replace(now);
    }
  }

  #applyMix(bank, mix) {
    const now = this.context.currentTime;
    bank.master.gain.setTargetAtTime(mix.master, now, 0.012);
    for (const [id, value] of Object.entries(channelLevels(mix))) {
      bank.channels.get(id)?.gain.setTargetAtTime(value, now, 0.012);
    }
  }

  #bank(song, mix) {
    const master = this.context.createGain();
    master.gain.value = mix.master;
    master.connect(this.context.destination);
    const channels = new Map();
    for (const [id, value] of Object.entries(channelLevels(mix))) {
      const channel = this.context.createGain();
      channel.gain.value = value;
      channel.connect(master);
      channels.set(id, channel);
    }
    return { master, channels, noteLevel: 0.72 / Math.max(2, polyphony(song)) };
  }

  prepareRehearsal(song, mix) {
    if (!this.#shared.has(song.id)) this.#shared.set(song.id, this.#bank(song, mix()));
  }

  retainRehearsalSongs(ids) {
    for (const [id, bank] of this.#shared) {
      if (ids.has(id)) continue;
      bank.master.disconnect();
      this.#shared.delete(id);
    }
  }

  scheduleRehearsalNote(song, event, when) {
    return this.#tone(event, when, this.#shared.get(song.id));
  }

  play(options, audioStart = null) {
    if (this.context?.state !== "running" || !this.song) return;
    this.pause();
    const { range } = options;
    const position = this.position >= range.start && this.position < range.end ? this.position : range.start;
    this.timeline = makeTimeline(this.song, { ...options, position }, 0);
    const startAt = Math.max(this.context.currentTime + 0.05, audioStart ?? 0);
    this.timeline.startAt = startAt;
    this.timeline.songStart += startAt;
    this.#scheduledUntil = startAt;
    this.#tick();
    this.timer = setInterval(() => this.#tick(), 25);
  }

  state() {
    return this.timeline
      ? readTimeline(this.timeline, this.context.currentTime)
      : { position: this.position, remaining: 0, ended: false };
  }

  pause() {
    if (!this.timeline) return;
    this.position = this.state().position;
    this.timeline = null;
    clearInterval(this.timer);
    this.timer = null;
    const now = this.context.currentTime;
    for (const note of this.#nodes) note.cut(now + 0.014);
    this.#nodes.clear();
  }

  #tick() {
    if (!this.timeline) return;
    if (this.state().ended) {
      this.pause();
      return;
    }
    const now = this.context.currentTime;
    const until = now + 0.22;
    scheduleWindow(this.timeline, Math.max(this.#scheduledUntil, now + 0.006), until, (event, when) => {
      const handle = this.#tone(event, when, this.#local, (note) => this.#nodes.delete(note));
      this.#nodes.add(handle);
    });
    this.#scheduledUntil = until;
  }

  #tone(event, when, bank, finished = () => {}) {
    if (event.voice === undefined) return this.#synthesize(event, when, bank, finished);
    let sound;
    let stopAt = when + event.duration;
    const note = {
      cut: (at) => {
        stopAt = Math.min(stopAt, at);
        if (stopAt <= when) this.#futureNotes.delete(note);
        sound.cut(at);
      },
    };
    const createSound = () => {
      const instance = this.#synthesize(event, when, bank, () => {
        if (sound !== instance) return;
        this.#futureNotes.delete(note);
        finished(note);
      });
      return instance;
    };
    sound = createSound();
    this.#futureNotes.set(note, {
      when,
      replace: (now) => {
        const previous = sound;
        sound = createSound();
        previous.cut(now);
        sound.cut(stopAt);
      },
    });
    return note;
  }

  #synthesize(event, when, bank, finished) {
    const click = event.voice === undefined;
    const end = when + event.duration;
    const gain = this.context.createGain();
    gain.gain.value = 0;
    gain.connect(click ? bank.master : bank.channels.get(event.voice));
    const peak = click ? 0.16 : bank.noteLevel;
    const attack = Math.min(0.012, event.duration * 0.25);
    const release = Math.min(0.032, event.duration * 0.35);
    const releaseAt = end - release;
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(peak, when + attack);
    const decay = !click && this.#preset === "piano";
    if (decay) {
      gain.gain.exponentialRampToValueAtTime(peak * 0.25, releaseAt);
    } else {
      gain.gain.setValueAtTime(peak, releaseAt);
    }
    gain.gain.linearRampToValueAtTime(0, end);
    const frequency = click ? (event.accent ? 1320 : 880) : 440 * 2 ** ((event.pitch - 69) / 12);
    const partials = click ? [["sine", 1, 1]] : TIMBRES[this.#preset];
    const oscillators = [];
    let stopAt = end;
    const note = {
      cut: (at) => {
        const now = this.context.currentTime;
        at = Math.max(now, at);
        if (at >= stopAt) return;
        const fade = Math.max(now, at - 0.008);
        const value = fade < when ? 0 : fade < when + attack ? peak * (fade - when) / attack
          : fade >= releaseAt ? peak * (decay ? 0.25 : 1) * (end - fade) / release
          : decay ? peak * 0.25 ** ((fade - when - attack) / (releaseAt - when - attack)) : peak;
        if (at > when) {
          gain.gain.cancelScheduledValues(fade);
          gain.gain.setValueAtTime(Math.max(0, value), fade);
          gain.gain.linearRampToValueAtTime(0, at);
        }
        for (const oscillator of oscillators) oscillator.stop(at);
        stopAt = at;
      },
    };
    let remaining = partials.length;
    for (const [wave, ratio, level] of partials) {
      const oscillator = this.context.createOscillator();
      const overtone = this.context.createGain();
      oscillator.type = wave;
      oscillator.frequency.value = frequency * ratio;
      overtone.gain.value = level;
      oscillator.connect(overtone).connect(gain);
      oscillators.push(oscillator);
      oscillator.onended = () => {
        oscillator.disconnect();
        overtone.disconnect();
        remaining -= 1;
        if (remaining === 0) {
          gain.disconnect();
          finished(note);
        }
      };
      oscillator.start(when);
      oscillator.stop(end);
    }
    return note;
  }
}
