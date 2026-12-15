import { PracticeAudio } from "./player-audio.mjs";
import { emphasize, makeMix, validPreset } from "./player-mixer.mjs";
import { measureLength, measureRange } from "./player-timeline.mjs";
import { mountRehearsal } from "./rehearsal-panel.mjs";
import { projectedPlayback } from "./session-clock.mjs";
import { mountCalibration } from "./calibration.mjs";

const el = (id) => document.getElementById(id);
const engine = new PracticeAudio();
const calibration = mountCalibration();
const motion = { range: null, tempo: 84, loop: false, metronome: false };
const voiceRows = new Map();
const scores = new Map();
const scoreRequests = new Map();
const presetKey = "choirsync.practice.preset";
let preset = null;
try {
  const saved = sessionStorage.getItem(presetKey);
  if (validPreset(saved)) preset = saved;
} catch {
  // Keep the selected sound in memory when tab storage is unavailable.
}
let song;
let mix;
let seeking = false;
let loading = false;
let loadRevision = 0;
let libraryWarning = "";
let audioError = "";
let observedAudio = null;

navigator.mediaDevices?.addEventListener("devicechange", () => calibration.invalidate());

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function addOption(select, value, label) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function settingKey(id) {
  return `choirsync.practice.mix.${id}`;
}

function readMix(score) {
  try {
    return makeMix(score.voices, JSON.parse(localStorage.getItem(settingKey(score.id))));
  } catch {
    return makeMix(score.voices);
  }
}

function applyMix() {
  engine.setMix(mix);
  try {
    localStorage.setItem(settingKey(song.id), JSON.stringify(mix));
  } catch {
    // Keep the active mix usable when local storage is unavailable or full.
  }
}

function checkbox(labelText, onChange) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.addEventListener("change", () => onChange(input.checked));
  label.append(input, labelText);
  return { label, input };
}

function voiceControls() {
  el("voices").replaceChildren();
  el("emphasis").replaceChildren();
  addOption(el("emphasis"), "custom", "Własny miks");
  addOption(el("emphasis"), "all", "Wszystkie po równo");
  voiceRows.clear();

  for (const voice of song.voices) {
    const row = document.createElement("div");
    row.className = "voice";
    const heading = document.createElement("div");
    heading.className = "progress";
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = "100";
    input.id = `volume-${voice.id}`;
    label.htmlFor = input.id;
    label.textContent = voice.name;
    const volumeText = document.createElement("output");
    volumeText.htmlFor.add(input.id);
    input.addEventListener("input", () => {
      mix.voices[voice.id].level = input.valueAsNumber / 100;
      volumeText.textContent = `${input.value}%`;
      el("emphasis").value = "custom";
      applyMix();
    });
    const mute = checkbox("Wycisz", (checked) => {
      mix.voices[voice.id].mute = checked;
      el("emphasis").value = "custom";
      applyMix();
    });
    const solo = checkbox("Solo", (checked) => {
      mix.voices[voice.id].solo = checked;
      el("emphasis").value = "custom";
      applyMix();
    });
    mute.input.setAttribute("aria-label", `Wycisz: ${voice.name}`);
    solo.input.setAttribute("aria-label", `Solo: ${voice.name}`);
    heading.append(label, volumeText);
    const controls = document.createElement("div");
    controls.className = "voice-row";
    const toggles = document.createElement("div");
    toggles.className = "options";
    toggles.append(mute.label, solo.label);
    controls.append(input, toggles);
    row.append(heading, controls);
    el("voices").append(row);
    voiceRows.set(voice.id, { input, volumeText, mute: mute.input, solo: solo.input });
    addOption(el("emphasis"), `voice:${voice.id}`, voice.name);
  }
}

function showMix() {
  el("master").value = String(Math.round(mix.master * 100));
  el("master-value").textContent = `${el("master").value}%`;
  el("preset").value = preset;
  for (const [id, row] of voiceRows) {
    const settings = mix.voices[id];
    row.input.value = String(Math.round(settings.level * 100));
    row.volumeText.textContent = `${row.input.value}%`;
    row.mute.checked = settings.mute;
    row.solo.checked = settings.solo;
  }
}

function totalMeasures() {
  return Math.ceil(song.duration_beats / measureLength(song.time_signature));
}

function setRange(range, resume = true) {
  const wasPlaying = Boolean(engine.timeline);
  engine.pause();
  motion.range = range;
  engine.position = range.start;
  el("position").min = String(range.start);
  el("position").max = String(range.end);
  seeking = false;
  if (wasPlaying && resume) engine.play({ ...motion, countIn: 0 });
  render();
}

function rangeFromSelection() {
  const selection = el("section").value;
  el("custom-range").hidden = selection !== "custom";
  el("range-error").hidden = true;
  if (selection === "all") return { start: 0, end: song.duration_beats };
  if (selection !== "custom") {
    const section = song.sections.find((entry) => `section:${entry.id}` === selection);
    return { start: section.start_beat, end: section.end_beat };
  }
  const range = measureRange(song, el("first-measure").valueAsNumber, el("last-measure").valueAsNumber);
  if (!range) {
    el("range-error").hidden = false;
    el("range-error").textContent = `Wybierz zakres od 1 do ${totalMeasures()} o długości co najmniej ⅛ uderzenia. Zachowano ostatni prawidłowy zakres.`;
  }
  return range;
}

function updateRange() {
  const range = rangeFromSelection();
  if (!range) return;
  if (rehearsal.following) {
    rehearsal.send({ type: "request_range_change", range_start_beat: range.start, range_end_beat: range.end });
  } else setRange(range);
}

function fetchScore(id) {
  if (scores.has(id)) return Promise.resolve(scores.get(id));
  if (!scoreRequests.has(id)) {
    const request = fetch(`/api/songs/${encodeURIComponent(id)}`).then(async (response) => {
      if (!response.ok) throw new Error("score unavailable");
      const score = await response.json();
      scores.set(id, score);
      return score;
    }).finally(() => scoreRequests.delete(id));
    scoreRequests.set(id, request);
  }
  return scoreRequests.get(id);
}

async function loadSong(id, stillCurrent = () => true) {
  const revision = ++loadRevision;
  loading = true;
  engine.pause();
  el("transport").disabled = true;
  el("mixer").disabled = true;
  el("library-status").textContent = "Wczytywanie utworu…";
  try {
    const score = await fetchScore(id);
    if (revision !== loadRevision || !stillCurrent()) return;
    song = score;
    mix = readMix(song);
    preset ??= mix.preset;
    engine.setPreset(preset);
    engine.setSong(song, mix);
    el("tempo").value = String(song.default_tempo_bpm);
    motion.tempo = song.default_tempo_bpm;
    el("section").replaceChildren();
    addOption(el("section"), "all", "Cały utwór");
    for (const section of song.sections) addOption(el("section"), `section:${section.id}`, section.name);
    addOption(el("section"), "custom", "Własne takty");
    el("first-measure").max = String(totalMeasures());
    el("first-measure").value = "1";
    el("last-measure").max = String(totalMeasures());
    el("last-measure").value = String(totalMeasures());
    setRange(rangeFromSelection(), false);
    voiceControls();
    showMix();
    el("library-status").textContent = libraryWarning;
    return score;
  } catch {
    if (revision !== loadRevision) return;
    if (song) el("song").value = song.id;
    el("library-status").textContent = "Nie udało się wczytać utworu.";
  } finally {
    if (revision === loadRevision) {
      loading = false;
      el("transport").disabled = !song;
      el("mixer").disabled = !song;
      render();
    }
  }
}

async function loadLibrary() {
  try {
    const response = await fetch("/api/songs");
    if (!response.ok) throw new Error("library unavailable");
    const library = await response.json();
    if (library.songs.length === 0) {
      el("library-status").textContent = "Brak prawidłowych utworów.";
      return;
    }
    libraryWarning = library.skipped ? `Pominięte pliki utworów: ${library.skipped}.` : "";
    for (const item of library.songs) {
      addOption(el("song"), item.id, item.draft ? `${item.title} (wersja robocza)` : item.title);
    }
    el("song").disabled = false;
    if (rehearsal.following && rehearsal.displayState()) {
      el("song").value = rehearsal.displayState().song_id;
      el("library-status").textContent = libraryWarning;
    } else await loadSong(el("song").value);
  } catch {
    el("library-status").textContent = "Nie udało się wczytać biblioteki utworów.";
  }
}

async function activate() {
  try {
    if (!await engine.enable()) throw new Error("audio not running");
    if (observedAudio !== engine.context) {
      observedAudio = engine.context;
      observedAudio.addEventListener("sinkchange", () => calibration.invalidate());
      observedAudio.addEventListener("statechange", () => {
        if (observedAudio.state !== "running") calibration.invalidate();
        render();
      });
    }
    audioError = "";
    return true;
  } catch {
    audioError = "Nie udało się włączyć dźwięku. Spróbuj ponownie.";
    return false;
  } finally {
    render();
  }
}

function begin(countIn) {
  engine.play({ ...motion, countIn });
  render();
}

async function play(restart = false) {
  if (!song || loading) return;
  const revision = loadRevision;
  if (!await activate() || revision !== loadRevision) return;
  const fromStart = restart || engine.position >= motion.range.end || engine.position === motion.range.start;
  if (restart) jumpTo(motion.range.start, false);
  const countIn = fromStart ? Number(el("count-in").value) * song.time_signature.numerator : 0;
  begin(countIn);
}

function jumpTo(position, resume = true) {
  const wasPlaying = Boolean(engine.timeline);
  engine.pause();
  engine.position = position;
  if (resume && wasPlaying && (position < motion.range.end || motion.loop)) begin(0);
  render();
}

function changeMotion(values) {
  const wasPlaying = Boolean(engine.timeline);
  engine.pause();
  Object.assign(motion, values);
  if (wasPlaying) begin(0);
  render();
}

function showSharedRange(range) {
  const section = song.sections.find(({ start_beat, end_beat }) => start_beat === range.start && end_beat === range.end);
  const wholeSong = range.start === 0 && range.end === song.duration_beats;
  const choice = wholeSong ? "all" : section ? `section:${section.id}` : "custom";
  el("section").value = choice;
  el("custom-range").hidden = choice !== "custom";
  el("range-error").hidden = true;
  if (choice === "custom") {
    const length = measureLength(song.time_signature);
    el("first-measure").value = String(Math.floor(range.start / length) + 1);
    el("last-measure").value = String(Math.ceil(range.end / length));
  }
}

async function applySession(state, { now, stillCurrent }) {
  if (song?.id !== state.song_id || song.version !== state.song_version) {
    const score = await loadSong(state.song_id, stillCurrent);
    if (!stillCurrent()) return;
    if (!score || score.version !== state.song_version) throw new Error("Unavailable score version");
  }
  if (!stillCurrent()) return;
  const serverNow = now();
  if (serverNow === null) return;
  const range = { start: state.range_start_beat, end: state.range_end_beat };
  setRange(range, false);
  showSharedRange(range);
  motion.tempo = state.tempo_bpm;
  motion.loop = state.loop;
  motion.metronome = state.metronome;
  el("song").value = state.song_id;
  el("tempo").value = String(motion.tempo);
  el("loop").checked = motion.loop;
  el("metronome").checked = motion.metronome;
  el("count-in").value = String(state.countdown_measures);

  engine.position = projectedPlayback(state, serverNow).position;
  render();
}

const rehearsal = mountRehearsal({
  selectedSong: () => song?.id,
  context: () => engine.context,
  apply: applySession,
  pause: () => engine.pause(),
  redraw: render,
  scoreFor(state) {
    const score = scores.get(state.song_id);
    return score?.version === state.song_version ? score : null;
  },
  preload: (state) => fetchScore(state.song_id).catch(() => {}),
  schedule(score, event, when) {
    engine.prepareRehearsal(score, () => readMix(score));
    return engine.scheduleRehearsalNote(score, event, when);
  },
  retain: (ids) => engine.retainRehearsalSongs(ids),
  correctionFor: calibration.correction,
});

function render() {
  const audioReady = engine.context?.state === "running";
  el("enable").disabled = audioReady;
  setText(el("enable"), engine.context && !audioReady ? "Przywróć dźwięk" : "Włącz dźwięk");
  const state = engine.state();
  const shared = rehearsal.displayState();
  const sharedNow = rehearsal.serverNow();
  const remaining = shared?.count_in_pulse_ms > 0 && sharedNow !== null && shared.status === "playing"
    ? Math.max(0, Math.ceil((shared.position_at_server_ms - Math.max(sharedNow, shared.count_in_start_server_ms)) / shared.count_in_pulse_ms - 1e-8))
    : state.remaining;
  const audioStatus = audioError || (remaining && audioReady
    ? `Odliczanie: ${remaining}`
    : audioReady ? "Dźwięk jest gotowy." : engine.context ? "Dźwięk wstrzymany. Włącz go ponownie." : "Dźwięk jest wyłączony.");
  setText(el("audio-status"), audioStatus);
  const follower = rehearsal.following && !rehearsal.isLeader;
  el("transport").disabled = loading || !song || follower;
  el("song").disabled = follower || el("song").options.length === 0;
  if (!song || !motion.range) return;
  const projected = shared && sharedNow !== null ? projectedPlayback(shared, sharedNow) : null;
  const position = seeking ? el("position").valueAsNumber : projected?.position ?? state.position;
  const length = measureLength(song.time_signature);
  const measure = Math.min(totalMeasures(), Math.floor(position / length) + 1);
  setText(el("measure"), `Takt ${measure} z ${totalMeasures()}`);
  el("position").setAttribute("aria-valuetext", `Takt ${measure}`);
  if (!seeking) el("position").value = String(position);
  const playing = projected ? projected.status === "playing" : Boolean(engine.timeline);
  const playLabel = playing ? "Wstrzymaj" : position > motion.range.start && position < motion.range.end ? "Wznów" : "Odtwórz";
  setText(el("play"), playLabel);
}

el("song").addEventListener("change", () => {
  const id = el("song").value;
  if (rehearsal.following) rehearsal.send({ type: "request_song_change", song_id: id });
  else loadSong(id);
});
el("enable").addEventListener("click", activate);
el("play").addEventListener("click", async () => {
  if (rehearsal.following) {
    const state = rehearsal.displayState();
    const now = rehearsal.serverNow();
    if (!state || now === null) return;
    const { status } = projectedPlayback(state, now);
    if (status !== "playing") await activate();
    const type = status === "playing" ? "request_pause" : status === "paused" ? "request_resume" : "request_play";
    rehearsal.send({ type });
  } else if (engine.timeline) {
    engine.pause();
    render();
  } else play();
});
el("stop").addEventListener("click", () => {
  if (rehearsal.following) rehearsal.send({ type: "request_stop" });
  else jumpTo(motion.range.start, false);
});
el("restart").addEventListener("click", async () => {
  if (rehearsal.following) {
    await activate();
    rehearsal.send({ type: "request_restart" });
  } else play(true);
});
el("position").addEventListener("input", () => { seeking = true; render(); });
el("position").addEventListener("change", () => {
  seeking = false;
  const position = el("position").valueAsNumber;
  if (rehearsal.following) rehearsal.send({ type: "request_seek", position_beats: position });
  else jumpTo(position);
});
el("position").addEventListener("blur", () => { seeking = false; render(); });
for (const id of ["section", "first-measure", "last-measure"]) el(id).addEventListener("change", updateRange);
el("tempo").addEventListener("change", ({ target }) => {
  if (!target.validity.valid || !Number.isFinite(target.valueAsNumber)) target.value = String(motion.tempo);
  else if (rehearsal.following) rehearsal.send({ type: "request_tempo_change", tempo_bpm: target.valueAsNumber });
  else changeMotion({ tempo: target.valueAsNumber });
});
for (const id of ["loop", "metronome"]) {
  el(id).addEventListener("change", ({ target }) => {
    if (rehearsal.following) rehearsal.send({ type: `request_${id}_change`, [id]: target.checked });
    else changeMotion({ [id]: target.checked });
  });
}
el("count-in").addEventListener("change", ({ target }) => {
  if (rehearsal.following) rehearsal.send({ type: "request_countdown_change", countdown_measures: Number(target.value) });
});
el("master").addEventListener("input", ({ target }) => {
  mix.master = target.valueAsNumber / 100;
  el("master-value").textContent = `${target.value}%`;
  applyMix();
});
el("preset").addEventListener("change", ({ target }) => {
  if (!validPreset(target.value)) return;
  preset = target.value;
  engine.setPreset(preset);
  try {
    sessionStorage.setItem(presetKey, preset);
  } catch {
    // The setting can still follow song changes in the current page.
  }
});
el("emphasis").addEventListener("change", ({ target }) => {
  if (target.value === "custom") return;
  emphasize(mix, target.value === "all" ? null : target.value.slice(6));
  applyMix();
  showMix();
});
el("reset-mix").addEventListener("click", () => {
  mix = makeMix(song.voices);
  el("emphasis").value = "custom";
  applyMix();
  showMix();
});

loadLibrary();
setInterval(render, 80);
