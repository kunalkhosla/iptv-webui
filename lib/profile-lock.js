// Parental PIN on adult profiles (docs/PROFILE_PIN.md): unlock sessions and
// wrong-attempt back-off. PIN hashing and the HTTP wiring live in server.js.

"use strict";

const crypto = require("node:crypto");

const IDLE_MS = 30 * 60_000;      // an unlock lapses after this long with nothing playing
const FREE_TRIES = 5;             // wrong attempts before the first wait
const BASE_WAIT_MS = 60_000;
const MAX_WAIT_MS = 60 * 60_000;
const FORGET_FAILS_MS = 24 * 60 * 60_000;
const MAX_SESSIONS = 200;

const validPin = (v) => typeof v === "string" && /^\d{4}$/.test(v);
const digest = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

// state: { sessions: { <sha256(token)>: {userId, profileId, pinOwner, v, last} },
//          fails: { <key>: {n, at, until} } }
// save() is called whenever something worth keeping across a restart changed.
function createProfileLock({ state = {}, save = () => {}, now = Date.now, idleMs = IDLE_MS } = {}) {
  const sessions = state.sessions || (state.sessions = {});
  const fails = state.fails || (state.fails = {});

  function prune() {
    const t = now();
    for (const [k, s] of Object.entries(sessions)) if (t - s.last >= idleMs) delete sessions[k];
    const keys = Object.keys(sessions);
    if (keys.length > MAX_SESSIONS) {
      keys.sort((a, b) => sessions[a].last - sessions[b].last);
      for (const k of keys.slice(0, keys.length - MAX_SESSIONS)) delete sessions[k];
    }
  }

  return {
    state,
    persist: save,
    issue({ userId, profileId, pinOwner, v }) {
      prune();
      const token = crypto.randomBytes(24).toString("base64url");
      sessions[digest(token)] = { userId, profileId, pinOwner, v, last: now() };
      save();
      return token;
    },
    // The live session for a token, or null. Never extends it.
    read(token) {
      if (!token) return null;
      const s = sessions[digest(token)];
      if (!s) return null;
      if (now() - s.last >= idleMs) { delete sessions[digest(token)]; save(); return null; }
      return s;
    },
    // Something is playing: push the idle deadline out. An expired one stays expired.
    touch(token) {
      const s = this.read(token);
      if (!s) return false;
      const persist = now() - s.last > 60_000;
      s.last = now();
      if (persist) save();
      return true;
    },
    revoke(token) {
      if (!token || !sessions[digest(token)]) return;
      delete sessions[digest(token)];
      save();
    },
    // Milliseconds the caller must still wait before another attempt (0 = go).
    waitMs(key) {
      const f = fails[key];
      return f ? Math.max(0, (f.until || 0) - now()) : 0;
    },
    fail(key) {
      const t = now();
      let f = fails[key];
      if (!f || t - f.at >= FORGET_FAILS_MS) f = fails[key] = { n: 0, at: t, until: 0 };
      f.n += 1;
      f.at = t;
      f.until = f.n >= FREE_TRIES ? t + Math.min(MAX_WAIT_MS, BASE_WAIT_MS * 2 ** (f.n - FREE_TRIES)) : 0;
      save();
      return this.waitMs(key);
    },
    succeed(key) {
      if (!fails[key]) return;
      delete fails[key];
      save();
    },
  };
}

module.exports = { createProfileLock, validPin, IDLE_MS, FREE_TRIES };
