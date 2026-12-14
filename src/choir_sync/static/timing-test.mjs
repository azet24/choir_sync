import { SAMPLE_LIMIT, audioTime, clockEstimate, clockSample, firstPlayableIndex } from "./click-clock.mjs";
import { savedProfiles, usableOutputTimestamp } from "./calibration.mjs";

const el = (id) => document.getElementById(id);
const offset = el("offset");
const audioButton = el("audio");
const startButton = el("start");
const errors = {
  invalid_code: "Nieprawidłowy kod organizatora.",
  invalid_count: "Wpisz liczbę całkowitą od 5 do 600.",
  run_active: "Poczekaj na zakończenie trwającej próby.",
  invalid_message: "Serwer odrzucił żądanie.",
};
const socketProtocol = location.protocol === "https:" ? "wss:" : "ws:";
const pending = new Set();
const nodes = new Set();
let socket;
let context;
let samples = [];
let estimate = null;
let socketSince = 0;
let run = null;
let nextIndex = null;
let scheduled = 0;
let skipped = 0;
let correction = 0;

try {
  offset.value = localStorage.getItem("choirsync.timing.offset") ?? "0";
} catch {
  // The test remains usable when the browser does not allow local storage.
}

function readCorrection() {
  return offset.validity.valid && offset.value !== "" ? Number(offset.value) : 0;
}

offset.addEventListener("change", () => {
  try {
    localStorage.setItem("choirsync.timing.offset", String(readCorrection()));
  } catch {
    // The correction remains in the field for this page visit.
  }
});

const profiles = savedProfiles();
if (profiles.size) {
  const select = el("offset-profile");
  for (const [label, ms] of profiles) select.add(new Option(`${label} · ${ms} ms`, label));
  el("saved-offsets").hidden = false;
  select.addEventListener("change", () => {
    if (!profiles.has(select.value)) return;
    offset.value = String(profiles.get(select.value));
    offset.dispatchEvent(new Event("change"));
  });
}

function updateStatus() {
  const connected = socket?.readyState === WebSocket.OPEN;
  startButton.disabled = !connected;
  el("rtt").textContent = estimate ? `${estimate.rtt.toFixed(1)} ms` : "—";
  el("counts").textContent = `${scheduled} / ${skipped}`;
  if (!connected) return "Brak połączenia. Ponawianie…";
  if (!estimate) return "Ustalanie czasu serwera…";
  if (context?.state !== "running") return "Zegar gotowy. Włącz dźwięk.";
  if (run && nextIndex !== null && nextIndex >= run.count) return "Zakończono planowanie kliknięć.";
  return run ? `Próba ${run.revision} · korekta ${correction} ms` : "Gotowe do próby.";
}

function refreshStatus() {
  const text = updateStatus();
  if (el("status").textContent !== text) el("status").textContent = text;
}

function cancelClicks() {
  for (const oscillator of nodes) oscillator.stop();
  nodes.clear();
}

function refreshAudioState() {
  if (context.state !== "running") cancelClicks();
  audioButton.textContent = context.state === "running" ? "Wycisz dźwięk" : "Włącz dźwięk";
  refreshStatus();
}

function connect() {
  socket = new WebSocket(`${socketProtocol}//${location.host}/ws`);
  socket.addEventListener("open", () => {
    socketSince = performance.now();
    requestClock();
    refreshStatus();
  });
  socket.addEventListener("close", () => {
    cancelClicks();
    pending.clear();
    samples = [];
    estimate = null;
    run = null;
    el("mapping").textContent = "—";
    refreshStatus();
    setTimeout(connect, 1500);
  });
  socket.addEventListener("message", ({ data }) => {
    const t3 = performance.now();
    const message = JSON.parse(data);
    switch (message.type) {
      case "clock": {
        if (!pending.delete(message.t0)) break;
        const sample = clockSample(message.t0, message.t1, message.t2, t3);
        if (!sample) break;
        samples.push(sample);
        if (samples.length > SAMPLE_LIMIT) samples.shift();
        estimate = clockEstimate(samples);
        break;
      }
      case "run":
        if (run && message.revision <= run.revision) break;
        cancelClicks();
        run = message;
        correction = readCorrection();
        nextIndex = null;
        scheduled = 0;
        skipped = 0;
        el("error").textContent = "";
        break;
      case "error":
        el("error").textContent = errors[message.code] ?? errors.invalid_message;
        break;
    }
    refreshStatus();
  });
}

function requestClock() {
  if (socket.readyState !== WebSocket.OPEN) return;
  const t0 = performance.now();
  for (const sent of pending) {
    if (t0 - sent > 2000) pending.delete(sent);
  }
  pending.add(t0);
  socket.send(JSON.stringify({ type: "clock", t0 }));
}

audioButton.addEventListener("click", async () => {
  try {
    const shouldSuspend = context?.state === "running";
    if (!context) {
      context = new AudioContext();
      context.addEventListener("statechange", refreshAudioState);
    }
    if (shouldSuspend) {
      cancelClicks();
      await context.suspend();
    } else {
      await context.resume();
    }
    refreshAudioState();
  } catch {
    el("error").textContent = "Nie udało się uruchomić dźwięku.";
  }
});

el("run-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (socket.readyState !== WebSocket.OPEN) return;
  el("error").textContent = "";
  socket.send(JSON.stringify({ type: "start", code: el("code").value, count: el("count").valueAsNumber }));
});

function scheduleClick(when, accented) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.frequency.value = accented ? 1250 : 850;
  oscillator.connect(gain).connect(context.destination);
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(0.12, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.001, when + 0.028);
  nodes.add(oscillator);
  oscillator.onended = () => {
    nodes.delete(oscillator);
    oscillator.disconnect();
    gain.disconnect();
  };
  oscillator.start(when);
  oscillator.stop(when + 0.031);
}

function schedule() {
  if (!run || !estimate || context?.state !== "running") return;
  const now = performance.now();
  const output = usableOutputTimestamp(context, now, context.currentTime);
  const hasOutputAnchor = Boolean(output);
  const anchor = hasOutputAnchor ? output : { contextTime: context.currentTime, performanceTime: now };
  el("mapping").textContent = hasOutputAnchor ? "Szacunek wyjścia" : "Zegar Web Audio";
  const earliest = context.currentTime + 0.015;
  const first = Math.min(run.count, firstPlayableIndex(run, estimate.offset, correction, anchor, earliest));
  if (nextIndex === null) nextIndex = first;
  if (first > nextIndex) {
    skipped += first - nextIndex;
    nextIndex = first;
  }
  const horizon = context.currentTime + 0.22;
  while (nextIndex < run.count) {
    const when = audioTime(run.start_ms + nextIndex * run.interval_ms, estimate.offset, correction, anchor);
    if (when > horizon) break;
    scheduleClick(when, nextIndex % 5 === 0);
    scheduled += 1;
    nextIndex += 1;
  }
  refreshStatus();
}

connect();
let lastProbe = -Infinity;
setInterval(() => {
  const now = performance.now();
  if (now - lastProbe < (now - socketSince < 1600 ? 180 : 2000)) return;
  lastProbe = now;
  requestClock();
}, 100);
setInterval(schedule, 25);
