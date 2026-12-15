const PRESETS = new Set(["soft", "organ", "piano", "sine"]);

export function validPreset(preset) {
  return PRESETS.has(preset);
}

function level(value, fallback) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

export function makeMix(voices, saved = {}) {
  return {
    master: level(saved?.master, 0.65),
    preset: validPreset(saved?.preset) ? saved.preset : "soft",
    voices: Object.fromEntries(voices.map(({ id }) => {
      const settings = saved?.voices?.[id];
      return [id, {
        level: level(settings?.level, 1),
        mute: settings?.mute === true,
        solo: settings?.solo === true,
      }];
    })),
  };
}

export function channelLevels(mix) {
  const entries = Object.entries(mix.voices);
  const solo = entries.some(([, voice]) => voice.solo);
  return Object.fromEntries(entries.map(([id, voice]) => [
    id, !voice.mute && (!solo || voice.solo) ? voice.level : 0,
  ]));
}

export function emphasize(mix, selected) {
  for (const [id, voice] of Object.entries(mix.voices)) {
    voice.level = !selected || id === selected ? 1 : 0.15;
    voice.mute = false;
    voice.solo = false;
  }
}
