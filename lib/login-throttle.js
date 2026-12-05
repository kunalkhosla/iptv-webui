// Slows down account password guessing (docs/LOGIN_LIMIT.md). In memory only.

"use strict";

const crypto = require("node:crypto");
const net = require("node:net");

const FREE_PER_USER = 5;      // wrong passwords for one name from one address
const FREE_PER_ADDRESS = 20;  // ...and from one address over all names
const FREE_PER_SITE = 40;     // ...and from one IPv6 /48 (65536 of the /64s)
const WAITS_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000];
const FORGET_MS = 12 * 60 * 60_000;
const GLOBAL_WINDOW_MS = 60 * 60_000;
const GLOBAL_LIMIT = 30;      // wrong passwords per window, all addresses
const MAX_KEYS = 5000;
const MAX_GOOD = 500;
const REMEMBER_WRONG = 10;

// One IPv6 customer holds a whole /64: count it as one address.
function addressKey(ip) {
  if (!net.isIPv6(ip)) return String(ip || "unknown");
  const [head, tail] = ip.split("%")[0].split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array(gap).fill("0"), ...right].slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

function createLoginThrottle({ now = Date.now, log = () => {} } = {}) {
  const secret = crypto.randomBytes(32);
  const fails = new Map();      // key -> { n, at, until, wrong: [digest] }
  const goodCreds = new Set();  // "address|digest": a login that has worked from there
  const goodAddresses = new Set();
  let recent = [];              // times of recent wrong passwords, all addresses

  const digest = (...parts) => crypto.createHmac("sha256", secret).update(JSON.stringify(parts)).digest("base64");
  const remember = (set, v) => {
    set.delete(v);
    set.add(v);
    if (set.size > MAX_GOOD) set.delete(set.values().next().value);
  };
  const entry = (key) => {
    const f = fails.get(key);
    if (f && now() - f.at >= FORGET_MS) { fails.delete(key); return null; }
    return f || null;
  };
  const underAttack = () => {
    recent = recent.filter((t) => now() - t < GLOBAL_WINDOW_MS);
    return recent.length > GLOBAL_LIMIT;
  };

  function note(key, free, wrong, seen) {
    let f = entry(key);
    if (!f) {
      if (fails.size >= MAX_KEYS) {
        // Drop the oldest record that is not currently waiting, else the oldest.
        let victim = fails.keys().next().value;
        for (const [k, v] of fails) if (v.until <= now()) { victim = k; break; }
        fails.delete(victim);
      }
      fails.set(key, (f = { n: 0, at: now(), until: 0, wrong: [] }));
    }
    f.at = now();
    if (seen) f.wrong = [...f.wrong, wrong].slice(-REMEMBER_WRONG);
    f.n += 1;
    if (f.n >= free) f.until = now() + WAITS_MS[Math.min(f.n - free, WAITS_MS.length - 1)];
  }

  // One password check. `verify` runs only if this address may try now, or if
  // exactly this login has already worked from it. Returns { ok, waitMs }.
  function attempt({ ip, username, password, passwordHash, verify }) {
    const address = addressKey(ip);
    const name = String(username || "").trim().toLowerCase().slice(0, 64);
    const userKey = `u|${address}|${name}`;
    const addressOnly = `a|${address}`;
    const site = address.endsWith("::/64") ? `s|${address.slice(0, -5).split(":").slice(0, 3).join(":")}` : null;
    const cred = `${address}|${digest(name, String(password), passwordHash || "")}`;
    const waitMs = () => Math.max(0, ...[userKey, addressOnly, goodAddresses.has(address) ? null : site].map((k) => ((k && entry(k)?.until) || 0) - now()));
    const wrong = digest(name, String(password), passwordHash || "");

    if (!goodCreds.has(cred)) {
      const wait = waitMs();
      if (wait) return { ok: false, waitMs: wait };
    }
    // The same wrong password again (a device with a stale one) learns nothing
    // new: answer without hashing or counting it.
    if (entry(userKey)?.wrong.includes(wrong)) return { ok: false, waitMs: waitMs() };
    if (verify()) {
      fails.delete(userKey);
      remember(goodCreds, cred);
      remember(goodAddresses, address);
      return { ok: true, waitMs: 0 };
    }
    // While many addresses are guessing, one that never signed in gets one try
    // per wait. Nobody with the right password is held up by this.
    const strict = underAttack() && !goodAddresses.has(address);
    recent.push(now());
    if (recent.length > GLOBAL_LIMIT * 10) recent = recent.slice(-GLOBAL_LIMIT * 2);
    note(userKey, strict ? 1 : FREE_PER_USER, wrong, true);
    note(addressOnly, strict ? 1 : FREE_PER_ADDRESS);
    if (site) note(site, FREE_PER_SITE);
    const wait = waitMs();
    log(`wrong password from ${address}${wait ? `, waiting ${Math.ceil(wait / 1000)}s` : ""}`);
    return { ok: false, waitMs: wait };
  }

  return { attempt };
}

module.exports = { createLoginThrottle, addressKey };
