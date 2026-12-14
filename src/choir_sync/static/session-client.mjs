import { RehearsalClock, serverTime } from "./rehearsal-clock.mjs";

const STORAGE_KEY = "choirsync.rehearsal.membership";
const TIMEOUT_MS = 8500;
export const OFFLINE_PLAY_MS = 5000;

export function retryDelay(attempt) {
  return Math.min(8000, 500 * 2 ** attempt);
}

function readMembership() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (["session_id", "participant_id", "participant_token"].every((key) => typeof saved?.[key] === "string")) return saved;
  } catch {
    // Rehearsal still works when storage is disabled.
  }
  return null;
}

function storeMembership(member) {
  try {
    if (member) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(member));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Keep an in-memory credential for recovery during this visit.
  }
}

export class SessionClient extends EventTarget {
  member = readMembership();
  roster = null;
  playback = null;
  error = null;
  connected = false;
  offlineSince = null;
  connectionRevision = 0;
  clock = new RehearsalClock();

  #leader = null;
  #socket = null;
  #connection = null;
  #probes = new Set();
  #timer = null;
  #watchdog = null;
  #retry = null;
  #attempt = 0;
  #lastReceived = 0;
  #lastHeartbeat = -Infinity;
  #leaving = false;
  #followHint = true;

  constructor() {
    super();
    if (this.member) queueMicrotask(() => this.#restore());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.#checkConnection();
    });
  }

  get isLeader() {
    return Boolean(this.connected && this.member && this.roster?.leader_id === this.member.participant_id && this.#leader);
  }

  get participant() {
    return this.roster?.participants.find(({ id }) => id === this.member?.participant_id);
  }

  get following() {
    return Boolean(this.member && (this.participant?.following ?? this.#followHint));
  }

  serverNow() {
    const now = performance.now();
    const model = this.clock.read(now);
    return model ? serverTime(model, now) : null;
  }

  #changed() {
    this.dispatchEvent(new Event("change"));
  }

  async enter(message) {
    this.error = null;
    try {
      await this.#connect();
      this.send(message);
    } catch {
      this.error = "disconnected";
      this.#changed();
    }
  }

  leave() {
    this.#leaving = true;
    storeMembership(null);
    if (this.connected) this.send({ type: "leave_session" });
    else this.#forget("left");
  }

  send(message) {
    if (!this.connected || this.#socket?.readyState !== WebSocket.OPEN) return;
    if (!["clock_sync", "clock_metrics", "heartbeat"].includes(message.type) && this.error) {
      this.error = null;
      this.#changed();
    }
    const body = { ...message };
    if (this.member) body.participant_token = this.member.participant_token;
    if (this.isLeader && (message.type.startsWith("request_") || message.type === "transfer_leader")) {
      body.leader_token = this.#leader.leader_token;
    }
    this.#socket.send(JSON.stringify(body));
  }

  #connect() {
    if (this.#socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.#connection) return this.#connection;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${location.host}/ws/rehearsal`);
    this.#socket = socket;
    this.#lastReceived = performance.now();
    this.#watchdog = setInterval(() => this.#checkConnection(), 1000);
    this.#connection = new Promise((resolve, reject) => {
      socket.addEventListener("open", () => {
        if (this.#socket !== socket) return;
        this.#connection = null;
        this.#lastReceived = performance.now();
        if (this.member) {
          socket.send(JSON.stringify({ ...this.member, type: "resume_session" }));
        } else {
          this.connected = true;
          this.#startClock();
        }
        this.#changed();
        resolve();
      }, { once: true });
      socket.addEventListener("close", ({ code }) => {
        if (this.#socket === socket) this.#lost(code);
        reject(new Error("Rehearsal socket closed"));
      }, { once: true });
    });
    socket.addEventListener("message", ({ data }) => {
      if (this.#socket !== socket) return;
      this.#lastReceived = performance.now();
      this.#receive(JSON.parse(data));
    });
    return this.#connection;
  }

  async #restore() {
    this.#retry = null;
    if (!this.member || this.#leaving) return;
    try {
      await this.#connect();
    } catch {
      this.#scheduleRetry();
    }
  }

  #scheduleRetry() {
    if (this.#retry === null && this.member && !this.#leaving) {
      this.#retry = setTimeout(() => this.#restore(), retryDelay(this.#attempt++));
    }
  }

  #checkConnection() {
    if (this.#socket && performance.now() - this.#lastReceived > TIMEOUT_MS) {
      const socket = this.#socket;
      this.#lost();
      socket.close();
    }
  }

  #lost(code) {
    this.#socket = null;
    this.#connection = null;
    this.connected = false;
    clearInterval(this.#timer);
    clearInterval(this.#watchdog);
    this.#probes.clear();
    if (code === 4001 || this.#leaving) {
      this.#forget(code === 4001 ? "membership_replaced" : "left");
      return;
    }
    if (this.member) {
      this.offlineSince ??= performance.now();
      this.error = "reconnecting";
      this.#scheduleRetry();
    } else if (this.error !== "left") this.error = "disconnected";
    this.#changed();
  }

  #startClock() {
    this.clock = new RehearsalClock();
    this.#probes.clear();
    this.#lastHeartbeat = -Infinity;
    clearInterval(this.#timer);
    this.#probe();
    this.#timer = setInterval(() => this.#probe(), 180);
  }

  #probe() {
    const t0 = performance.now();
    for (const older of this.#probes) {
      if (t0 - older > 2000) this.#probes.delete(older);
    }
    if (t0 - this.#lastHeartbeat > 3500) {
      this.send({ type: "heartbeat" });
      this.#lastHeartbeat = t0;
    }
    this.#probes.add(t0);
    this.send({ type: "clock_sync", t0 });
  }

  #forget(reason) {
    const socket = this.#socket;
    this.#socket = null;
    this.#connection = null;
    this.connected = false;
    socket?.close();
    clearTimeout(this.#retry);
    clearInterval(this.#timer);
    clearInterval(this.#watchdog);
    this.#retry = null;
    this.#attempt = 0;
    this.#leaving = false;
    this.member = null;
    this.roster = null;
    this.playback = null;
    this.#leader = null;
    this.offlineSince = null;
    this.error = reason;
    storeMembership(null);
    this.#changed();
  }

  #receive(message) {
    if (message.type === "heartbeat") return;
    if (message.type === "clock_sync_response") {
      if (!this.#probes.delete(message.t0)) return;
      const now = performance.now();
      const previous = this.clock.read(now);
      this.clock.sample(message.t0, message.t1, message.t2, now);
      const model = this.clock.read(now);
      if (!previous && model) {
        clearInterval(this.#timer);
        this.#timer = setInterval(() => this.#probe(), 2000);
        this.#changed();
      }
      if (model && this.member) this.send({ type: "clock_metrics", rtt_ms: model.rtt, uncertainty_ms: model.uncertainty });
      return;
    }
    if (message.type === "error") {
      if (message.code === "resume_expired") return this.#forget(message.code);
      this.error = message.code;
    } else if (message.type === "session_joined") {
      const { session_id, participant_id, participant_token } = message;
      this.#followHint = message.resumed ? this.following : true;
      this.member = { session_id, participant_id, participant_token };
      this.roster = null;
      this.playback = null;
      this.#leader = null;
      this.offlineSince = null;
      this.connected = true;
      this.error = null;
      this.#attempt = 0;
      this.connectionRevision += 1;
      storeMembership(this.member);
      if (message.resumed) this.#startClock();
    } else if (message.session_id !== this.member?.session_id) {
      return;
    } else if (message.type === "session_left") {
      return this.#forget("left");
    } else if (message.type === "participants_update") {
      if (this.roster && this.roster.revision > message.revision) return;
      this.roster = message;
      if (message.leader_id !== this.member.participant_id && message.revision >= (this.#leader?.revision ?? 0)) {
        this.#leader = null;
      }
    } else if (message.type === "leader_credentials") {
      if (this.roster?.revision > message.revision && this.roster.leader_id !== this.member.participant_id) return;
      if (this.#leader?.revision > message.revision) return;
      this.#leader = message;
    } else if (message.type === "playback_state") {
      if (this.playback && this.playback.revision >= message.revision) return;
      this.playback = message;
    }
    this.#changed();
  }
}
