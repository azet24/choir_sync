import { OFFLINE_PLAY_MS, SessionClient } from "./session-client.mjs";
import { currentPlayback, projectedPlayback } from "./session-clock.mjs";
import { audioBridge } from "./rehearsal-clock.mjs";
import { measureEntry, RehearsalScheduler } from "./rehearsal-scheduler.mjs";
import { usableOutputTimestamp } from "./calibration.mjs";
import { mountInvitation } from "./session-invite.mjs";

const el = (id) => document.getElementById(id);
const errors = {
  disconnected: "Połączenie z próbą przerwane. Dołącz ponownie lub ćwicz samodzielnie.",
  left: "Opuszczono próbę.",
  invalid_name: "Wpisz poprawne imię (do 40 znaków).",
  unknown_session: "Nie znaleziono próby z tym kodem.",
  unknown_song: "Wybierz prawidłowy utwór.",
  invalid_value: "Nieprawidłowa wartość polecenia.",
  leader_required: "Tylko prowadzący może zmieniać ustawienia próby.",
  session_full: "Próba jest pełna.",
  session_limit: "Serwer osiągnął limit prób.",
  already_joined: "Najpierw opuść bieżącą próbę.",
  too_many_changes: "Poczekaj na zastosowanie poprzednich zmian.",
  reconnecting: "Połączenie przerwane. Trwa ponowne dołączanie do próby.",
  resume_expired: "Nie można przywrócić miejsca w próbie. Wpisz kod i dołącz ponownie.",
  membership_replaced: "To miejsce w próbie jest używane w innej karcie lub na innym urządzeniu.",
  leader_exists: "Próba ma już prowadzącego lub trwa jego ponowne łączenie.",
};

export function mountRehearsal({ selectedSong, context, apply, pause, redraw, scoreFor, preload, schedule, retain, correctionFor }) {
  const client = new SessionClient();
  const showInvitation = mountInvitation();
  const scheduler = new RehearsalScheduler(scoreFor, schedule);
  let lastMember = null;
  let connectionRevision = 0;
  let wasFollowing = false;
  let lastApplied = null;
  let generation = 0;
  let running = false;
  let loadedSnapshot = null;
  let correctionBoundary = null;
  let lastDiagnostics = -Infinity;
  let appliedTiming = { useOutput: false, correction: 0 };
  let lastOutput = null;
  let appliedOutput = null;
  let wakeLock = null;
  let wakeWanted = false;

  function setWakeLock(wanted) {
    if (wakeWanted === wanted) return;
    wakeWanted = wanted;
    if (!wanted) {
      wakeLock?.release().catch(() => {});
      wakeLock = null;
    } else if (navigator.wakeLock) {
      navigator.wakeLock.request("screen").then((sentinel) => {
        if (wakeWanted && !wakeLock) wakeLock = sentinel;
        else return sentinel.release();
      }).catch(() => {});
    }
  }
  let resettingReady = false;

  function showRoster() {
    const roster = el("session-roster");
    const selector = el("transfer-target");
    const previousTarget = selector.value;
    roster.replaceChildren();
    selector.replaceChildren();
    for (const person of client.roster?.participants ?? []) {
      const leader = person.id === client.roster.leader_id;
      const item = document.createElement("li");
      const role = leader ? " · prowadzący" : person.following ? "" : " · ćwiczy samodzielnie";
      const timing = client.isLeader && Number.isFinite(person.uncertainty_ms) ? ` · zegar ±${person.uncertainty_ms.toFixed(0)} ms` : "";
      const status = !person.connected ? "rozłączony" : person.ready ? "gotowość zgłoszona" : "brak gotowości";
      item.textContent = `${person.name}${role} · ${status}${timing}`;
      roster.append(item);
      if (person.connected && person.id !== client.member.participant_id) selector.add(new Option(person.name, person.id));
    }
    if ([...selector.options].some(({ value }) => value === previousTarget)) selector.value = previousTarget;
    el("transfer-form").hidden = !client.isLeader || !selector.options.length;
    el("claim-leader").hidden = !client.connected || client.roster?.leader_id !== null;
  }

  function displayState() {
    if (!client.following) return null;
    const now = client.serverNow();
    return now === null ? client.playback?.effective ?? null : currentPlayback(client.playback, now);
  }

  function tick() {
    if (!client.member) {
      setWakeLock(false);
      return;
    }
    const observed = performance.now();
    const model = client.clock.read(observed);
    const audio = context();
    const localUntil = client.offlineSince === null ? -Infinity : client.offlineSince + OFFLINE_PLAY_MS;
    const withinGrace = !client.connected && observed < localUntil && running;
    const canPlay = Boolean(model && audio?.state === "running" && !document.hidden && (client.connected || withinGrace));
    setWakeLock(canPlay && client.connected);
    const readyControl = el("participant-ready");
    readyControl.disabled = !canPlay || !client.connected;
    if (!canPlay && client.connected && client.participant?.ready && !resettingReady) {
      resettingReady = true;
      client.send({ type: "participant_ready", ready: false });
    }
    if (canPlay || !client.participant?.ready) resettingReady = false;
    const snapshot = client.playback;
    const following = client.following;
    if (following && snapshot && snapshot !== loadedSnapshot) {
      loadedSnapshot = snapshot;
      const states = [snapshot.effective, ...snapshot.pending];
      for (const state of states) preload(state);
      retain(new Set(states.map(({ song_id }) => song_id)));
    }
    if (following && canPlay && snapshot) {
      const audioNow = audio.currentTime;
      const timestamp = usableOutputTimestamp(audio, observed, audioNow);
      if (timestamp) lastOutput = timestamp;
      const desired = {
        useOutput: Boolean(lastOutput && observed - lastOutput.performanceTime <= 500),
        correction: correctionFor(),
      };
      const outputJump = appliedOutput && desired.useOutput && Math.abs(
        (lastOutput.contextTime - appliedOutput.contextTime) * 1000 - (lastOutput.performanceTime - appliedOutput.performanceTime),
      ) > 18;
      if (appliedTiming.useOutput && desired.useOutput && !outputJump) appliedOutput = lastOutput;
      const bridgeFor = (network, timing, output) => audioBridge(audio, network, observed, audioNow, {
        timestamp: timing.useOutput ? output : null, correction: timing.correction,
      });
      let bridge = bridgeFor(model, appliedTiming, appliedOutput);
      const clockCorrection = client.connected ? client.clock.correction() : null;
      const outputChanged = outputJump || desired.useOutput !== appliedTiming.useOutput || desired.correction !== appliedTiming.correction;
      if (client.connected && (clockCorrection || outputChanged || !running)) {
        const target = bridgeFor(clockCorrection ?? model, desired, lastOutput);
        const targetNow = target.toServer(target.audioNow);
        const state = currentPlayback(snapshot, targetNow);
        const score = scoreFor(state);
        const active = projectedPlayback(state, targetNow).status === "playing" && state.position_at_server_ms < targetNow;
        if (!active || !running) {
          if (clockCorrection) client.clock.rebase(observed);
          appliedTiming = desired;
          appliedOutput = desired.useOutput ? lastOutput : null;
          if (running) scheduler.reset(audioNow);
          correctionBoundary = null;
          bridge = target;
        } else if (score) {
          const change = `${state.revision}:${desired.useOutput}:${desired.correction}`;
          if (correctionBoundary?.change !== change) {
            correctionBoundary = { ...measureEntry(state, score, targetNow, 270), change };
          }
          const entry = correctionBoundary;
          if (entry.position < state.range_end_beat && target.toAudio(entry.at) - target.audioNow < 0.18) {
            if (target.toAudio(entry.at) <= target.audioNow + 0.025) {
              correctionBoundary = null;
            } else {
              if (clockCorrection) client.clock.rebase(observed);
              appliedTiming = desired;
              appliedOutput = desired.useOutput ? lastOutput : null;
              scheduler.realign(entry, state.revision, target);
              correctionBoundary = null;
              bridge = target;
            }
          }
        }
      } else {
        correctionBoundary = null;
      }
      const limit = withinGrace ? bridge.toServer(audioNow + (localUntil - observed) / 1000) : Infinity;
      scheduler.update(snapshot, bridge, limit);
      running = true;
    } else if (running) {
      scheduler.reset(audio?.currentTime);
      correctionBoundary = null;
      lastOutput = null;
      appliedOutput = null;
      appliedTiming = { useOutput: false, correction: 0 };
      running = false;
    }

    if (observed - lastDiagnostics >= 250) {
      lastDiagnostics = observed;
      el("session-clock").textContent = !client.connected
        ? withinGrace ? "Odtwarzanie lokalne bez gwarancji synchronizacji (do 5 s)." : "Brak połączenia z próbą."
        : model
        ? `Sieć RTT ${model.rtt.toFixed(1)} ms · szacowana niepewność zegara ±${model.uncertainty.toFixed(1)} ms`
        : "Ustalanie czasu serwera…";
      const base = audio?.baseLatency > 0 ? ` · Przetwarzanie audio ok. ${(audio.baseLatency * 1000).toFixed(0)} ms` : "";
      const outputMs = audio?.outputLatency > 0 ? ` · Wyjście audio ok. ${(audio.outputLatency * 1000).toFixed(0)} ms` : "";
      const drift = model ? `Dryf zegara ${(model.drift * 1e6).toFixed(0)} ppm · ` : "";
      const correction = appliedTiming.correction ? ` · Korekta ${appliedTiming.correction} ms` : "";
      const timing = appliedTiming.useOutput ? " · Zegar wyjścia audio" : "";
      el("session-timing").textContent = `${drift}Spóźnienia ${scheduler.lateEvents} · Wyrównania ${scheduler.realignments}${base}${outputMs}${timing}${correction} · Czas słuchawek niezweryfikowany.`;
      const waiting = scheduler.entryAt !== null && scheduler.entryAt > (client.serverNow() ?? Infinity);
      el("session-entry").textContent = waiting ? "Oczekiwanie na wejście w następnym takcie…" : "";
      const until = client.roster?.leader_recovering_until_ms;
      const now = client.serverNow();
      el("leader-status").textContent = until !== null && until !== undefined
        ? now === null ? "Prowadzący ponownie się łączy." : `Prowadzący ponownie się łączy · ${Math.max(0, Math.ceil((until - now) / 1000))} s`
        : client.roster?.leader_id === null ? "Próba zatrzymana. Uczestnik może przejąć prowadzenie." : "";
    }
    const state = displayState();
    if (!state || !model) return;
    const key = state.revision;
    if (key === lastApplied) return;
    lastApplied = key;
    const revision = ++generation;
    const stillCurrent = () => revision === generation && client.following && displayState()?.revision === state.revision;
    Promise.resolve(apply(state, { now: () => client.serverNow(), stillCurrent })).catch(() => {
      if (stillCurrent()) el("session-status").textContent = "Nie udało się zastosować ustawień próby.";
    });
  }

  client.addEventListener("change", () => {
    const member = client.member?.participant_id ?? null;
    if (member !== lastMember || client.following !== wasFollowing || connectionRevision !== client.connectionRevision) {
      if (member !== lastMember || client.following !== wasFollowing || client.following) pause();
      lastApplied = null;
      scheduler.reset(context()?.currentTime, member !== lastMember);
      retain(new Set());
      loadedSnapshot = null;
      correctionBoundary = null;
      running = false;
      generation += 1;
      lastMember = member;
      connectionRevision = client.connectionRevision;
      wasFollowing = client.following;
    }
    el("session-form").hidden = Boolean(member);
    el("session-panel").hidden = !member;
    showInvitation(client.isLeader ? client.member.session_id : null);
    el("session-status").textContent = client.error ? errors[client.error] ?? "Serwer odrzucił polecenie." : "";
    if (member) {
      const role = client.isLeader ? "Prowadzisz próbę" : "Uczestniczysz w próbie";
      el("session-summary").textContent = `${role} · ${client.member.session_id}`;
      el("follow-leader").checked = client.following;
      el("follow-leader").disabled = !client.connected || client.isLeader || !client.participant;
      el("participant-ready").checked = client.participant?.ready ?? false;
      showRoster();
    }
    tick();
    redraw();
  });

  el("session-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = el("participant-name").value.trim();
    if (!name) {
      el("session-status").textContent = errors.invalid_name;
      return;
    }
    const create = event.submitter?.value === "create";
    const code = el("session-code").value.trim().toUpperCase();
    const id = selectedSong();
    if ((create && !id) || (!create && !code)) {
      el("session-status").textContent = create ? errors.unknown_song : "Wpisz kod próby.";
      return;
    }
    client.enter(create ? { type: "create_session", name, song_id: id } : { type: "join_session", name, code });
  });
  el("participant-ready").addEventListener("change", ({ target }) => client.send({ type: "participant_ready", ready: target.checked }));
  el("follow-leader").addEventListener("change", ({ target }) => client.send({ type: "set_follow", following: target.checked }));
  el("session-leave").addEventListener("click", () => client.leave());
  el("claim-leader").addEventListener("click", () => client.send({ type: "claim_leader" }));
  el("transfer-form").addEventListener("submit", (event) => {
    event.preventDefault();
    client.send({ type: "transfer_leader", participant_id: el("transfer-target").value });
  });
  document.addEventListener("visibilitychange", tick);
  setInterval(tick, 25);

  return {
    get following() { return client.following; },
    get isLeader() { return client.isLeader; },
    serverNow: () => client.serverNow(),
    displayState,
    send(message) { if (client.isLeader) client.send(message); },
  };
}
