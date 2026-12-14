const STORAGE_KEY = "choirsync.headphone.profiles";

export function validCorrection(value) {
  return Number.isInteger(value) && value >= -300 && value <= 300 && value % 5 === 0;
}

export function decodeProfiles(value) {
  if (!Array.isArray(value)) return new Map();
  return new Map(value.filter((entry) => Array.isArray(entry) && typeof entry[0] === "string" &&
    entry[0].trim() === entry[0] && entry[0].length > 0 && entry[0].length <= 40 && validCorrection(entry[1])));
}

export function savedProfiles() {
  try {
    return decodeProfiles(JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return new Map();
  }
}

export function usableOutputTimestamp(context, observed, audioNow) {
  const timestamp = context.getOutputTimestamp?.();
  if (!timestamp || !Number.isFinite(timestamp.contextTime) || !Number.isFinite(timestamp.performanceTime)) return null;
  if (timestamp.contextTime <= 0 || timestamp.performanceTime <= 0 ||
      timestamp.performanceTime > observed + 20 || observed - timestamp.performanceTime > 500) return null;
  const projectedContextTime = timestamp.contextTime + (observed - timestamp.performanceTime) / 1000;
  if (projectedContextTime > audioNow + 0.02 || audioNow - projectedContextTime > 0.6) return null;
  return timestamp;
}

export function mountCalibration() {
  const el = (id) => document.getElementById(id);
  const choices = el("calibration-profiles");
  const name = el("calibration-name");
  const offset = el("calibration-offset");
  const status = el("calibration-status");
  const profiles = savedProfiles();
  let active = null;

  function showProfiles(selected = "") {
    choices.replaceChildren(new Option("Nowe ustawienie", ""));
    for (const label of profiles.keys()) choices.add(new Option(label, label));
    choices.value = selected;
  }

  function reset(message) {
    active = null;
    status.textContent = message;
  }

  showProfiles();
  choices.addEventListener("change", () => {
    name.value = choices.value;
    offset.value = String(profiles.get(choices.value) ?? 0);
    status.textContent = choices.value ? "Potwierdź, że używasz tych słuchawek." : "Ustaw korektę dla nowych słuchawek.";
  });
  el("calibration-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const label = name.value.trim();
    if (!label || !validCorrection(offset.valueAsNumber)) return;
    active = { label, ms: offset.valueAsNumber };
    profiles.set(label, active.ms);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...profiles]));
    } catch {
      // The correction remains usable in this tab.
    }
    showProfiles(label);
    status.textContent = `Wybrano korektę ${active.ms} ms dla „${active.label}”. Czas słuchawek niezweryfikowany.`;
  });
  el("calibration-skip").addEventListener("click", () => reset("Pominięto kalibrację. Czas słuchawek niezweryfikowany."));
  return {
    correction: () => active?.ms ?? 0,
    invalidate() {
      if (active) reset("Sprawdź słuchawki i ponownie potwierdź korektę lub pomiń kalibrację.");
    },
  };
}
