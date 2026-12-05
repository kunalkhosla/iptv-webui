// Unlock a TV's PIN screen from a phone (docs/PROFILE_PIN.md): short-lived
// unlock requests (memory only) and fingerprint-gated approval keys (public
// halves only, kept with the PIN lock state). No HTTP here.
"use strict";

const crypto = require("node:crypto");

const TTL_MS = 2 * 60_000;          // a request is open this long
const CLAIM_MS = 20_000;            // an approved one waits at least this long for its TV
const CODE_HOLD_MS = 10 * 60_000;   // a code is not handed out again this soon
const MAX_LIVE = 8;                 // open requests per login
const MAX_PER_WINDOW = 40;          // new requests per login per CODE_HOLD_MS
const MAX_KEYS = 20;                // fingerprint keys per login
const CODE_LETTERS = "ACDEFHJKLMNPRTUVWXY"; // letters: never mistaken for the PIN
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const CHALLENGE_TTL_MS = 60_000;      // open a profile: sign within this
const MAX_CHALLENGES = 30;            // per login per CHALLENGE_WINDOW_MS
const CHALLENGE_WINDOW_MS = 10 * 60_000;

const digest = (v) => crypto.createHash("sha256").update(String(v)).digest();
const random = (n) => crypto.randomBytes(n).toString("base64url");
// Names are shown to the person approving: plain printable ASCII only (no
// bidi overrides or look-alike letters).
const cleanName = (v, fallback) => String(v ?? "").replace(/[^ -~]+/g, " ").replace(/ +/g, " ").trim().slice(0, 30).trim() || fallback;
// A name must not carry a code: a second device could otherwise show the TV's
// code in its own prompt's title.
const quotesCode = (name, codes) => {
  const flat = name.toUpperCase().replace(/[^A-Z]/g, "");
  return codes.some((c) => flat.includes(c));
};

// What a fingerprint key signs to approve one request.
const approvalMessage = (requestId, profileId) => `khouch-unlock-v1\n${requestId}\n${profileId}`;
// What a profile key signs to open its profile on the phone that holds it.
const profileMessage = (challenge, profileId, keyId) => `khouch-profile-v1\n${challenge}\n${profileId}\n${keyId}`;

function createUnlockRequests({ now = Date.now } = {}) {
  const requests = new Map(); // id -> request
  const codes = new Map();    // userId -> [{ code, at }]

  function prune() {
    const t = now();
    for (const [id, r] of requests) if (t >= r.expires) requests.delete(id);
    for (const [userId, list] of codes) {
      const keep = list.filter((c) => t - c.at < CODE_HOLD_MS);
      if (keep.length) codes.set(userId, keep); else codes.delete(userId);
    }
  }
  const get = (userId, id) => {
    prune();
    const r = typeof id === "string" ? requests.get(id) : null;
    return r && r.userId === userId ? r : null;
  };
  // The request, only for the device that created it.
  const own = (userId, id, secret) => {
    const r = get(userId, id);
    return r && typeof secret === "string" && crypto.timingSafeEqual(digest(secret), r.secret) ? r : null;
  };

  return {
    // null = too many right now.
    create({ userId, profileId, name }) {
      prune();
      const used = codes.get(userId) || [];
      const live = [...requests.values()].filter((r) => r.userId === userId).length;
      if (live >= MAX_LIVE || used.length >= MAX_PER_WINDOW) return null;
      let code;
      do { code = Array.from({ length: 4 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join(""); }
      while (used.some((c) => c.code === code));
      codes.set(userId, [...used, { code, at: now() }]);
      const id = random(18), pollSecret = random(32);
      requests.set(id, { id, userId, profileId, name: quotesCode(cleanName(name, "TV"), used.map((c) => c.code)) ? "TV" : cleanName(name, "TV"), code, secret: digest(pollSecret), expires: now() + TTL_MS, grant: null });
      return { requestId: id, pollSecret, code, expiresIn: TTL_MS / 1000 };
    },
    // An open (not yet approved) request of this login.
    open(userId, id) {
      const r = get(userId, id);
      return r && !r.grant ? r : null;
    },
    list(userId) {
      prune();
      return [...requests.values()].filter((r) => r.userId === userId && !r.grant);
    },
    secondsLeft: (r) => Math.max(0, Math.ceil((r.expires - now()) / 1000)),
    // grant: { pinOwner, v } - the PIN that authorised it.
    approve(r, grant) {
      r.grant = { pinOwner: grant.pinOwner, v: grant.v };
      r.expires = Math.max(r.expires, now() + CLAIM_MS);
    },
    // For the creating device: null (gone), or { profileId, grant|null }.
    // A grant is handed out once.
    claim(userId, id, secret) {
      const r = own(userId, id, secret);
      if (!r) return null;
      if (r.grant) requests.delete(r.id);
      return { profileId: r.profileId, grant: r.grant };
    },
    cancel(userId, id, secret) {
      const r = own(userId, id, secret);
      if (r) requests.delete(r.id);
    },
  };
}

// One-use challenges for opening a profile with a fingerprint (memory only),
// each bound to the login, the key, the profile and the sessions given.
function createProfileChallenges({ now = Date.now } = {}) {
  const live = new Map();  // challenge -> { userId, keyId, profileId, sessions, expires }
  const asked = new Map(); // userId -> [time]
  function prune() {
    const t = now();
    for (const [c, e] of live) if (t >= e.expires) live.delete(c);
    for (const [userId, list] of asked) {
      const keep = list.filter((at) => t - at < CHALLENGE_WINDOW_MS);
      if (keep.length) asked.set(userId, keep); else asked.delete(userId);
    }
  }
  return {
    // { challenge, expiresIn }, or { retryAfter } when asked too often.
    create({ userId, keyId, profileId, sessions }) {
      prune();
      const list = asked.get(userId) || [];
      if (list.length >= MAX_CHALLENGES) return { retryAfter: Math.max(1, Math.ceil((list[0] + CHALLENGE_WINDOW_MS - now()) / 1000)) };
      asked.set(userId, [...list, now()]);
      // One open challenge per key.
      for (const [c, e] of live) if (e.keyId === keyId) live.delete(c);
      const challenge = random(32);
      live.set(challenge, { userId, keyId, profileId, sessions: sessions.map((s) => digest(s)), expires: now() + CHALLENGE_TTL_MS });
      return { challenge, expiresIn: CHALLENGE_TTL_MS / 1000 };
    },
    // True once, and only for exactly what it was made for. A try by the same
    // login and session uses it up whether or not the rest matches.
    take(challenge, { userId, keyId, profileId, session }) {
      prune();
      const e = typeof challenge === "string" ? live.get(challenge) : null;
      if (!e || e.userId !== userId || !e.sessions.some((s) => s.equals(digest(session)))) return false;
      live.delete(challenge);
      return e.keyId === keyId && e.profileId === profileId;
    },
  };
}

// state: the PIN lock's persisted object; keys live in state.keys.
function createApprovalKeys({ state, save = () => {}, now = Date.now }) {
  // A key either approves TV unlocks (use "tv", the default) or opens one
  // profile on its phone (use "profile" + profileId). Never both.
  const keys = state.keys || (state.keys = {}); // keyId -> {userId, pinOwner, v, publicKey, name, at, use?, profileId?}
  const useOf = (k) => k.use || "tv";

  function parsePublicKey(b64) {
    if (typeof b64 !== "string" || b64.length > 400) return null;
    try {
      const k = crypto.createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
      return k.asymmetricKeyType === "ec" && k.asymmetricKeyDetails?.namedCurve === "prime256v1" ? k : null;
    } catch { return null; }
  }
  function drop(match) {
    let n = 0;
    for (const [id, k] of Object.entries(keys)) if (match(k, id)) { delete keys[id]; n++; }
    if (n) save();
    return n;
  }

  return {
    // null when the public key is not a P-256 key. With profileId: a profile key.
    add({ userId, pinOwner, v, publicKey, name, profileId }) {
      const k = parsePublicKey(publicKey);
      if (!k) return null;
      const use = profileId ? "profile" : "tv";
      const mine = Object.entries(keys).filter(([, e]) => e.userId === userId && useOf(e) === use).sort((a, b) => a[1].at - b[1].at);
      for (const [id] of mine.slice(0, Math.max(0, mine.length - MAX_KEYS + 1))) delete keys[id];
      const keyId = random(18);
      keys[keyId] = { userId, pinOwner, v, publicKey, name: cleanName(name, "Phone"), at: now(), ...(profileId ? { use, profileId } : {}) };
      save();
      return keyId;
    },
    get(userId, keyId, use = "tv") {
      if (typeof keyId !== "string" || !Object.prototype.hasOwnProperty.call(keys, keyId)) return null;
      return keys[keyId].userId === userId && useOf(keys[keyId]) === use ? keys[keyId] : null;
    },
    verify(entry, requestId, profileId, signature) {
      return verifyMessage(entry, approvalMessage(requestId, profileId), signature);
    },
    verifyProfile(entry, challenge, keyId, signature) {
      return verifyMessage(entry, profileMessage(challenge, entry.profileId, keyId), signature);
    },
    list: (userId) => Object.entries(keys).filter(([, k]) => k.userId === userId)
      .map(([keyId, k]) => ({ keyId, name: k.name, use: useOf(k), profileId: k.profileId || k.pinOwner, createdAt: k.at })),
    remove: (userId, keyId) => drop((k, id) => id === keyId && k.userId === userId),
    // A set, changed or removed PIN takes its keys with it, and the keys
    // that open that profile.
    removeForOwner: (pinOwner) => drop((k) => k.pinOwner === pinOwner || k.profileId === pinOwner),
  };

  function verifyMessage(entry, message, signature) {
    const k = parsePublicKey(entry.publicKey);
    if (!k || typeof signature !== "string" || signature.length > 200) return false;
    try { return crypto.verify("sha256", Buffer.from(message), k, Buffer.from(signature, "base64")); }
    catch { return false; }
  }
}

module.exports = { createUnlockRequests, createApprovalKeys, createProfileChallenges, approvalMessage, profileMessage, CHALLENGE_TTL_MS, MAX_CHALLENGES, CHALLENGE_WINDOW_MS, ID_RE, TTL_MS, CLAIM_MS, MAX_LIVE, MAX_PER_WINDOW };
