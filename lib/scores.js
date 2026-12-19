// Critic scores per IMDb id (docs/SCORES.md): IMDb rating, Rotten Tomatoes %, Metacritic.
// Source: OMDb (omdbapi.com), needs OMDB_API_KEY; without a key every call is a no-op and
// clients fall back to the TMDB vote average they already have. Never blocks a request:
// reads are from memory, lookups are queued and run one at a time inside a daily quota.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const TTL_MS = 30 * 86_400_000;      // a found score
const MISS_TTL_MS = 7 * 86_400_000;  // OMDb has nothing for this id
const MAX_ENTRIES = 40_000;

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

// OMDb JSON -> { imdb, votes, rt, meta } (nulls = unknown) or null when the answer is not usable.
function parseOmdb(j) {
  if (!j || j.Response === "False") return null;
  const out = { imdb: null, votes: null, rt: null, meta: null };
  const r = num(j.imdbRating);
  if (r != null && r > 0 && r <= 10) out.imdb = Math.round(r * 10) / 10;
  const v = num(String(j.imdbVotes || "").replace(/,/g, ""));
  if (v != null) out.votes = Math.round(v);
  for (const x of Array.isArray(j.Ratings) ? j.Ratings : []) {
    if (!x || typeof x !== "object") continue;
    if (x.Source === "Rotten Tomatoes") { const p = num(x.Value); if (p != null && p >= 0 && p <= 100) out.rt = Math.round(p); }
    else if (x.Source === "Metacritic") { const m = num(x.Value); if (m != null && m >= 0 && m <= 100) out.meta = Math.round(m); }
  }
  if (out.meta == null) { const m = num(j.Metascore); if (m != null && m >= 0 && m <= 100) out.meta = Math.round(m); }
  return out;
}

function createScores({ apiKey = "", file = null, fetchImpl = globalThis.fetch, now = () => Date.now(), dailyLimit = 900, lazyReserve = 300, log = () => {}, gapMs = 1500 } = {}) {
  let db = { day: "", used: 0, items: {} };
  try { if (file) db = { ...db, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch { /* first run */ }
  if (!db.items || typeof db.items !== "object" || Array.isArray(db.items)) db.items = {};
  db.items = Object.assign(Object.create(null), db.items);
  const failedAt = new Map(); // transient errors: not retried for 10 minutes
  const queue = [];
  const queued = new Set();
  let running = false;
  let blockedDay = "";
  let saveTimer = null;
  let crawlSource = null;
  let crawlTimer = null;

  const enabled = () => !!apiKey;
  const dayKey = () => new Date(now()).toISOString().slice(0, 10);
  function roll() { const d = dayKey(); if (db.day !== d) { db.day = d; db.used = 0; blockedDay = ""; } }
  function save() {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(db));
        fs.renameSync(`${file}.tmp`, file);
      } catch (e) { log(`[scores] save failed: ${e.message}`); }
    }, 5000);
    saveTimer.unref?.();
  }
  function trim() {
    const keys = Object.keys(db.items);
    if (keys.length <= MAX_ENTRIES) return;
    keys.sort((a, b) => db.items[a].at - db.items[b].at);
    for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete db.items[k];
  }

  const fresh = (e) => !!e && now() - e.at < (e.none ? MISS_TTL_MS : TTL_MS);
  // The stored scores for an IMDb id, or null (nothing known, or OMDb has none). Memory only.
  function get(imdbId) {
    const e = /^tt\d{5,10}$/.test(imdbId || "") ? db.items[imdbId] : null;
    if (!e || e.none) return null;
    return { imdb: e.imdb, votes: e.votes, rt: e.rt, meta: e.meta };
  }
  const needs = (imdbId) => enabled() && /^tt\d{5,10}$/.test(imdbId || "") && !fresh(db.items[imdbId]) && !(failedAt.get(imdbId) > now() - 600_000);

  // Ask for a lookup (viewed titles go first). Returns true when queued.
  function want(imdbId, { front = true } = {}) {
    if (!needs(imdbId) || queued.has(imdbId)) return false;
    queued.add(imdbId);
    if (front) queue.unshift(imdbId); else queue.push(imdbId);
    if (queue.length > 400) queued.delete(queue.pop());
    pump().catch((e) => log(`[scores] pump: ${e.message}`));
    return true;
  }

  async function fetchOne(imdbId) {
    const url = `https://www.omdbapi.com/?apikey=${encodeURIComponent(apiKey)}&i=${encodeURIComponent(imdbId)}`;
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    if (r.status === 401) { blockedDay = dayKey(); return "limit"; }
    if (!r.ok) return "error";
    const j = await r.json();
    db.used++;
    if (j && j.Response === "False" && /limit|invalid api key/i.test(String(j.Error || ""))) { blockedDay = dayKey(); return "limit"; }
    const p = parseOmdb(j);
    db.items[imdbId] = p && (p.imdb != null || p.rt != null || p.meta != null) ? { ...p, at: now() } : { none: true, at: now() };
    return "ok";
  }

  async function pump() {
    if (running || !enabled()) return;
    running = true;
    try {
      while (queue.length) {
        roll();
        if (blockedDay === db.day || db.used >= dailyLimit) break;
        const id = queue.shift();
        if (!needs(id)) { queued.delete(id); continue; }
        let out = "error";
        try { out = await fetchOne(id); } catch (e) { log(`[scores] ${id}: ${e.message}`); }
        queued.delete(id);
        if (out === "ok") { trim(); save(); failedAt.delete(id); } else if (out === "error") failedAt.set(id, now());
        if (out === "limit") break;
        await new Promise((r) => { const t = setTimeout(r, gapMs); t.unref?.(); });
      }
    } finally { running = false; }
  }

  // Slow background crawl: `source()` yields IMDb ids best-first; one tick queues a few
  // that are missing while the day still has room beyond the lazy reserve.
  function startCrawl(source, { everyMs = 120_000, perTick = 1 } = {}) {
    crawlSource = source;
    if (!enabled() || crawlTimer) return;
    crawlTimer = setInterval(() => {
      roll();
      if (queue.length && !running) pump().catch((e) => log(`[scores] pump: ${e.message}`));
      if (queue.length || running || blockedDay === db.day || db.used >= dailyLimit - lazyReserve) return;
      let n = 0;
      try {
        for (const id of crawlSource()) {
          if (needs(id) && !queued.has(id)) { want(id, { front: false }); if (++n >= perTick) break; }
        }
      } catch (e) { log(`[scores] crawl: ${e.message}`); }
    }, everyMs);
    crawlTimer.unref?.();
  }
  function stats() { roll(); return { enabled: enabled(), stored: Object.keys(db.items).length, queued: queue.length, usedToday: db.used, dailyLimit }; }
  function stop() { if (crawlTimer) clearInterval(crawlTimer); crawlTimer = null; }

  return { enabled, get, want, needs, startCrawl, stats, stop, parseOmdb };
}

// What a client shows for a title: OMDb scores when stored, else the TMDB vote average as
// a fallback IMDb-style badge ("tmdb"). Null fields = no badge.
function badgeFor(stored, tmdbRating) {
  const t = num(tmdbRating);
  return {
    imdb: stored?.imdb ?? null,
    rt: stored?.rt ?? null,
    meta: stored?.meta ?? null,
    tmdb: t != null && t > 0 ? Math.round(t * 10) / 10 : null,
  };
}

module.exports = { createScores, parseOmdb, badgeFor, TTL_MS };
