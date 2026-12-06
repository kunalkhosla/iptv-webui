"use strict";

// OpenSubtitles.com subtitle fetcher with a disk cache. Free accounts get
// ~20 downloads/day, so: every VTT is cached on disk, "none found" is
// negative-cached for 7 days, failures are cached briefly, the remaining quota
// is tracked (a reserve is kept), and all API traffic is serialized with a
// bounded queue. Nothing here retries in a loop.

const fs = require("node:fs");
const path = require("node:path");

const API = "https://api.opensubtitles.com/api/v1";
const LANGS = { en: "English", hi: "Hindi" };
const NEG_TTL_MS = 7 * 24 * 3600 * 1000;
const LOGIN_FAIL_MS = 10 * 60 * 1000;
const NAME_FAIL_MS = 15 * 60 * 1000;
const GARBAGE_FAIL_MS = 60 * 60 * 1000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PENDING = 3;
const QUOTA_RESERVE = 3;

function srtToVtt(srt) {
  let s = String(srt).replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const T = String.raw`(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})`;
  // Only timing lines are rewritten (commas in dialogue are untouched). Arrow
  // spacing is normalized, hours padded, SRT "X1:.. Y1:.." coordinates dropped.
  const timing = new RegExp(`^[ \\t]*${T}[ \\t]*-->[ \\t]*${T}[^\\n]*$`, "gm");
  s = s.replace(timing, (_m, h1, m1, s1, ms1, h2, m2, s2, ms2) =>
    `${h1.padStart(2, "0")}:${m1}:${s1}.${ms1.padEnd(3, "0")} --> ${h2.padStart(2, "0")}:${m2}:${s2}.${ms2.padEnd(3, "0")}`);
  // ASS-style override tags like {\an8} are not valid in WebVTT.
  s = s.replace(/\{\\[^}]*\}/g, "");
  return "WEBVTT\n\n" + s.trim() + "\n";
}

// <mode>_<id>_<lang>.vtt, or for series <mode>_<id>_s<S>e<E>_<lang>.vtt.
function cacheName(mode, id, lang, season, episode) {
  // tmdbmovie/tmdbseries: Disk titles, keyed by TMDB id (not the Disk file id).
  if (!["movie", "series", "tmdbmovie", "tmdbseries"].includes(mode)) return null;
  if (!/^\d{1,12}$/.test(String(id))) return null;
  if (!Object.prototype.hasOwnProperty.call(LANGS, lang)) return null;
  if (mode === "series" || mode === "tmdbseries") {
    if (!/^\d{1,4}$/.test(String(season)) || !/^\d{1,5}$/.test(String(episode))) return null;
    return `${mode}_${id}_s${Number(season)}e${Number(episode)}_${lang}.vtt`;
  }
  return `${mode}_${id}_${lang}.vtt`;
}

// ---- Ranking -------------------------------------------------------------
// Score: hearing-impaired off by default (SDH only when nothing else), year
// match, dub fit (a dubbed listing wants a DUBBED release, original audio does
// not), machine translation last, matching fps when known. Downloads break ties.
const DUB_RE = /dubb|\bdub\b/i;
function rankCandidates(results, { lang, year, dubbed, fps }) {
  const rows = (results || []).map((r) => r && r.attributes).filter((a) =>
    a && a.language === lang && Array.isArray(a.files) && a.files[0] && a.files[0].file_id);
  const y = Number(year) || 0;
  const score = (a) => {
    const ay = Number(a.feature_details && a.feature_details.year) || 0;
    const isDub = DUB_RE.test(String(a.release || ""));
    const afps = Number(a.fps) || 0;
    return (y && ay === y ? 4 : 0) + (a.hearing_impaired ? -10 : 0)
      + (a.ai_translated || a.machine_translated ? -3 : 0)
      + (isDub ? (dubbed ? 8 : -5) : 0)
      + (fps && afps && Math.abs(afps - fps) < 0.05 ? 2 : 0);
  };
  return rows.map((a) => ({ id: a.files[0].file_id, release: a.release || "", score: score(a), dl: a.download_count || 0 }))
    .sort((a, b) => b.score - a.score || b.dl - a.dl);
}
function pickBest(results, ctx) {
  const r = rankCandidates(results, ctx);
  return r.length ? r[0].id : null;
}

// ---- Sanitizer -----------------------------------------------------------
function parseTs(t) {
  const m = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(t.trim());
  return m ? (Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, "0")) / 1000) : NaN;
}
function fmtTs(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, r = ms % 1000;
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}.${p(r, 3)}`;
}
function parseVtt(text) {
  const cues = [];
  for (const block of String(text).replace(/^﻿/, "").replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n");
    // A block may hold several cues when blank lines are missing: split at each timing line.
    const idx = lines.map((l, k) => (/^\s*[\d:.,]+\s*-->\s*[\d:.,]+/.test(l) ? k : -1)).filter((k) => k >= 0);
    idx.forEach((i, n) => {
      const [a, bRaw] = lines[i].split("-->");
      const start = parseTs(a), end = parseTs((bRaw || "").trim().split(/\s+/)[0] || "");
      let stop = n + 1 < idx.length ? idx[n + 1] : lines.length;
      // The line just before the next timing line is that cue's number.
      if (n + 1 < idx.length && stop - 1 > i && /^\d+$/.test(lines[stop - 1].trim())) stop--;
      const body = lines.slice(i + 1, stop).map((l) => l.trim()).filter(Boolean).join("\n");
      if (Number.isFinite(start) && Number.isFinite(end) && body) cues.push({ start, end, text: body });
    });
  }
  return cues;
}
const AD_RE = /opensubtitles|yify|\byts\b|subtitles?\s+by|subs?\s+by|synced?\s*(and|&)?\s*(corrected|by)|-=.*=-|https?:\/\/|www\.|\b[a-z0-9-]{3,}\.(com|org|net|io|tv)\b|addic7ed|subscene|downloaded from|advertise your|support us and|^\W*(translated|captioned|encoded|ripped) by\b|resync|(subtitle|sync|caption)\w*\s+credits/i;
const AD_WINDOW_S = 90;
const BANNER_RE = /-=.*=-/; // a whole credit banner cue (all its lines) goes
const MAX_STACK = 4; // lines per cue after merging

// Returns { cues, stats, ok, reason }. runtimeSecs (optional) vetoes files that
// are for a different cut (last cue far past, or far short of, the runtime).
function sanitizeCues(input, { runtimeSecs } = {}) {
  const stats = { in: input.length, ads: 0, dups: 0, reordered: 0, merged: 0, trimmed: 0, capped: 0, dropped: 0 };
  let cues = input.map((c) => ({ ...c, text: c.text.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n") })).filter((c) => c.text);
  for (let i = 1; i < cues.length; i++) if (cues[i].start < cues[i - 1].start) stats.reordered++;
  cues = cues.map((c, i) => ({ c, i })).sort((x, y) => x.c.start - y.c.start || x.i - y.i).map((x) => x.c);
  if (cues.length) {
    const first = cues[0].start, last = cues[cues.length - 1].start;
    const before = cues.length;
    // Line by line: only the ad lines go; a cue with real dialogue left stays.
    cues = cues.map((c) => {
      if (!(c.start - first < AD_WINDOW_S || last - c.start < AD_WINDOW_S)) return c;
      if (BANNER_RE.test(c.text)) return { ...c, text: "", ad: true };
      const lines = c.text.split("\n"), kept = lines.filter((l) => !AD_RE.test(l));
      return kept.length === lines.length ? c : { ...c, text: kept.join("\n"), ad: true };
    });
    stats.ads = cues.filter((c) => c.ad).length;
    cues = cues.filter((c) => c.text);
  }
  const out = [];
  for (const raw of cues) {
    const c = { ...raw };
    if (!Number.isFinite(c.start) || !Number.isFinite(c.end)) { stats.dropped++; continue; }
    if (!(c.end > c.start)) c.end = c.start + 1.2;
    const prev = out[out.length - 1];
    if (prev) {
      if (c.text === prev.text && c.start - prev.end <= 0.1) { prev.end = Math.max(prev.end, c.end); stats.dups++; continue; }
      if (c.start - prev.start < 0.25 && prev.text !== c.text) {
        const merged = prev.text + "\n" + c.text;
        if (merged.split("\n").length <= MAX_STACK) { prev.text = merged; prev.end = Math.max(prev.end, c.end); stats.merged++; continue; }
      }
      // Small overlaps are trimmed; a real nested overlap is kept (clients show the 2 newest).
      if (c.start < prev.end && prev.end - c.start < 1) { prev.end = Math.max(prev.start + 0.2, c.start - 0.01); stats.trimmed++; }
    }
    out.push(c);
  }
  for (const c of out) {
    const limit = Math.max(8, c.text.length / 12);
    if (c.end - c.start > limit) { c.end = c.start + limit; stats.capped++; }
  }
  for (let i = 0; i < out.length; i++) {
    const c = out[i], next = out[i + 1];
    if (c.end - c.start < 0.4) c.end = Math.min(c.start + 1.2, next ? Math.max(c.start + 0.4, next.start - 0.01) : Infinity);
  }
  stats.out = out.length;
  const lastEnd = out.length ? out[out.length - 1].end : 0;
  stats.lastEnd = Math.round(lastEnd);
  let ok = true, reason = null;
  if (out.length < 1 || (out.length < 5 && runtimeSecs > 300)) { ok = false; reason = "too few cues"; }
  else if (stats.in && stats.dropped > stats.in * 0.4) { ok = false; reason = "mostly garbage"; }
  else if (runtimeSecs > 300 && lastEnd > runtimeSecs * 1.15 + 90) { ok = false; reason = "runs past the runtime"; }
  else if (runtimeSecs > 300 && lastEnd < runtimeSecs * 0.35) { ok = false; reason = "ends far before the runtime"; }
  return { cues: out, stats, ok, reason };
}
function sanitizeVtt(vtt, opts) {
  const r = sanitizeCues(parseVtt(vtt), opts);
  const body = r.cues.map((c, i) => `${i + 1}\n${fmtTs(c.start)} --> ${fmtTs(c.end)}\n${c.text}`).join("\n\n");
  return { vtt: "WEBVTT\n\n" + body + "\n", stats: r.stats, ok: r.ok, reason: r.reason };
}

// Bytes -> text. Handles UTF-8 (with/without BOM) and UTF-16 BOMs; falls back
// to windows-1252 for invalid UTF-8. Throws if the result still contains NULs.
function decodeSubtitle(buf) {
  let text;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) text = new TextDecoder("utf-16le").decode(buf.subarray(2));
  else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) text = new TextDecoder("utf-16be").decode(buf.subarray(2));
  else {
    text = new TextDecoder("utf-8").decode(buf);
    if (text.includes("�")) text = new TextDecoder("windows-1252").decode(buf);
  }
  if (text.includes("\0")) throw new Error("subtitle decode produced NUL bytes");
  return text;
}

function createSubtitleService({ dataDir, env = process.env, fetchImpl = fetch, now = () => Date.now() }) {
  const dir = path.join(dataDir, "subtitles");
  const stateFile = path.join(dir, "_state.json");
  let token = null, tokenAt = 0, baseUrl = API;
  let chain = Promise.resolve();
  let pending = 0;
  let loginFailUntil = 0, rateLimitedUntil = 0;
  const failUntil = new Map();
  const nextCooldown = new Map();
  const nextInflight = new Set();
  let tmpSeq = 0;
  const NEXT_COOLDOWN_MS = 5000;
  const inflight = new Map();

  const enabled = () => !!(env.OPENSUBTITLES_API_KEY && env.OPENSUBTITLES_USER && env.OPENSUBTITLES_PASS);
  const ensureDir = () => fs.promises.mkdir(dir, { recursive: true });
  const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
  const writeState = (st) => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(stateFile + ".tmp", JSON.stringify(st)); fs.renameSync(stateFile + ".tmp", stateFile); } catch {} };
  const nextUtcMidnight = () => { const d = new Date(now()); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); };
  const quotaExhausted = () => { const st = readState(); return !!(st.exhaustedUntil && now() < st.exhaustedUntil); };

  const headers = (extra) => ({ "Api-Key": env.OPENSUBTITLES_API_KEY, "User-Agent": "Khouch v1", "Content-Type": "application/json", Accept: "application/json", ...extra });

  const rateLimit = (r) => {
    const ra = Number(r.headers && r.headers.get && r.headers.get("retry-after"));
    const secs = Math.min(60, Math.max(1, Number.isFinite(ra) && ra > 0 ? ra : 5));
    rateLimitedUntil = now() + secs * 1000;
  };

  async function login() {
    if (now() < loginFailUntil) throw new Error("opensubtitles login backoff");
    try {
      const r = await fetchImpl(`${API}/login`, { method: "POST", headers: headers(), body: JSON.stringify({ username: env.OPENSUBTITLES_USER, password: env.OPENSUBTITLES_PASS }), signal: AbortSignal.timeout(15000) });
      if (r.status === 429) { rateLimit(r); throw new Error("opensubtitles login HTTP 429"); }
      if (!r.ok) throw new Error(`opensubtitles login HTTP ${r.status}`);
      const j = await r.json();
      if (!j.token) throw new Error("opensubtitles login: no token");
      token = j.token; tokenAt = now();
      baseUrl = j.base_url ? `https://${String(j.base_url).replace(/^https?:\/\//, "")}/api/v1` : API;
    } catch (e) {
      if (!/429/.test(e.message)) loginFailUntil = now() + LOGIN_FAIL_MS;
      throw e;
    }
  }
  async function authed(fn) {
    if (!token || now() - tokenAt > 23 * 3600 * 1000) await login();
    let r = await fn();
    if (r.status === 401) { token = null; await login(); r = await fn(); } // single re-login, no loop
    return r;
  }
  const enqueue = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  // Search needs only the Api-Key (no login).
  async function search(tmdbId, lang, ctx) {
    const q = new URLSearchParams();
    if (ctx.mode === "series" || ctx.mode === "tmdbseries") {
      q.set("parent_tmdb_id", String(tmdbId)); q.set("type", "episode");
      q.set("season_number", String(ctx.season)); q.set("episode_number", String(ctx.episode));
    } else { q.set("tmdb_id", String(tmdbId)); q.set("type", "movie"); }
    q.set("languages", lang); q.set("order_by", "download_count"); q.set("order_direction", "desc");
    const r = await fetchImpl(`${API}/subtitles?${q}`, { headers: headers(), signal: AbortSignal.timeout(15000) });
    if (r.status === 429) { rateLimit(r); throw Object.assign(new Error("opensubtitles search HTTP 429"), { transient: true }); }
    if (r.status === 401 || r.status === 403) { loginFailUntil = now() + LOGIN_FAIL_MS; throw Object.assign(new Error(`opensubtitles search HTTP ${r.status} (api key/account)`), { transient: true }); }
    if (!r.ok) throw new Error(`opensubtitles search HTTP ${r.status}`);
    return (await r.json()).data || [];
  }

  async function download(fileId) {
    const r = await authed(() => fetchImpl(`${baseUrl}/download`, { method: "POST", headers: headers({ Authorization: `Bearer ${token}` }), body: JSON.stringify({ file_id: fileId, sub_format: "srt" }), signal: AbortSignal.timeout(15000) }));
    if (r.status === 429) { rateLimit(r); throw Object.assign(new Error("opensubtitles download HTTP 429"), { transient: true }); }
    if (r.status === 406) { writeState({ ...readState(), exhaustedUntil: nextUtcMidnight() }); throw Object.assign(new Error("opensubtitles download HTTP 406 (quota)"), { transient: true }); }
    if (!r.ok) throw new Error(`opensubtitles download HTTP ${r.status}`);
    const j = await r.json();
    if (typeof j.remaining === "number") {
      // Keep a small reserve: lock out the rest of the UTC day at <= QUOTA_RESERVE.
      writeState({ ...readState(), remaining: j.remaining, exhaustedUntil: j.remaining <= QUOTA_RESERVE ? nextUtcMidnight() : 0 });
    }
    if (!j.link) throw new Error("opensubtitles download: no link");
    const f = await fetchImpl(j.link, { signal: AbortSignal.timeout(20000) });
    if (!f.ok) throw new Error(`subtitle file HTTP ${f.status}`);
    const cl = Number(f.headers && f.headers.get && f.headers.get("content-length"));
    if (cl > MAX_BYTES) throw new Error("subtitle file too large");
    const buf = Buffer.from(await f.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error("subtitle file too large");
    return decodeSubtitle(buf);
  }

  // "hit" | "none" (fresh negative) | "miss"
  function status(name) {
    if (fs.existsSync(path.join(dir, name))) return "hit";
    try { if (now() - fs.statSync(path.join(dir, name + ".none")).mtimeMs < NEG_TTL_MS) return "none"; } catch {}
    return "miss";
  }
  const failed = (name) => (failUntil.get(name) || 0) > now();

  const readJson = (n) => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); } catch { return null; } };
  const writeJson = async (n, o) => { await ensureDir(); await fs.promises.writeFile(path.join(dir, n), JSON.stringify(o)); };
  const slim = (results) => (results || []).map((r) => r && r.attributes).filter((a) => a && Array.isArray(a.files) && a.files[0]).map((a) => ({ attributes: {
    language: a.language, files: [{ file_id: a.files[0].file_id }], release: a.release, hearing_impaired: a.hearing_impaired, fps: a.fps,
    download_count: a.download_count, ai_translated: a.ai_translated, machine_translated: a.machine_translated, feature_details: { year: a.feature_details && a.feature_details.year } } }));
  const MAX_TRIES = 3, CANDS_TTL_MS = 7 * 24 * 3600 * 1000;

  // Candidate list per title+language: searched once (free), then cached so "try
  // another" never re-searches.
  async function candidates(name, { mode, tmdbId, lang, season, episode }) {
    const c = readJson(name + ".cands.json");
    if (c && now() - c.at < CANDS_TTL_MS) return c.list;
    const list = slim(await search(tmdbId, lang, { mode, season, episode }));
    await writeJson(name + ".cands.json", { at: now(), list });
    return list;
  }

  // Downloads the best candidate that passes the sanitizer (up to maxTries
  // downloads, each a quota unit). Returns the file path, or null.
  async function fetchBest(name, args, exclude, maxTries, first, excludeTop) {
    const list = await candidates(name, args);
    await ensureDir();
    if (!list.some((r) => r.attributes.language === args.lang) && first) { await fs.promises.writeFile(path.join(dir, name + ".none"), ""); return null; }
    const hints = args.hints || {};
    let ranked = rankCandidates(list, { lang: args.lang, year: args.year, dubbed: hints.dubbed, fps: hints.fps });
    // No pick recorded (file cached before this existed): the top-ranked release is most likely what is showing.
    if (excludeTop && ranked.length) exclude = new Set([...exclude, ranked[0].id]);
    ranked = ranked.filter((c) => !exclude.has(c.id));
    const rejected = [...exclude];
    const prevPick = readJson(name + ".pick.json");
    let tries = 0;
    for (const c of ranked) {
      if (tries >= maxTries || (tries > 0 && quotaExhausted())) break;
      tries++;
      let san;
      try {
        san = sanitizeVtt(srtToVtt(await download(c.id)), { runtimeSecs: hints.runtimeSecs });
      } catch (e) {
        // A failure after the download was counted (bad file) is not retried for this id; 429/406/5xx stay retryable.
        if (e && !e.transient && /subtitle (file|decode)|no link|too large|NUL/.test(e.message)) san = { ok: false, reason: e.message };
        else throw e;
      }
      if (!san.ok) { rejected.push(c.id); await writeJson(name + ".pick.json", { ...(prevPick || {}), rejected }); console.warn(`subtitles ${name}: candidate ${c.id} rejected (${san.reason})`); continue; }
      const tmp = path.join(dir, name + "." + (++tmpSeq) + ".tmp");
      await fs.promises.writeFile(tmp, san.vtt);
      await fs.promises.rename(tmp, path.join(dir, name));
      await writeJson(name + ".pick.json", { id: c.id, release: c.release, rejected, stats: san.stats });
      await fs.promises.writeFile(path.join(dir, name + ".san"), "");
      return path.resolve(dir, name);
    }
    // Everything vetoed is not "no subtitles": back off for an hour instead of hiding the language.
    if (first) failUntil.set(name, now() + GARBAGE_FAIL_MS);
    return null;
  }

  // Old cached files (fetched before the sanitizer existed): clean locally, once.
  function ensureSanitized(name, hints) {
    const f = path.join(dir, name);
    if (fs.existsSync(f + ".san")) return;
    try {
      const san = sanitizeVtt(fs.readFileSync(f, "utf8"), { runtimeSecs: hints && hints.runtimeSecs });
      if (san.stats.out >= 1) { const t = f + "." + (++tmpSeq) + ".tmp"; fs.writeFileSync(t, san.vtt); fs.renameSync(t, f); }
      fs.writeFileSync(f + ".san", JSON.stringify(san.stats));
    } catch {}
  }

  // Returns the cached file path, or null (none / quota / backoff / disabled /
  // error). Throws {busy:true, retryAfter} when the queue is full.
  async function getVtt({ mode, id, lang, season, episode, tmdbId, year, hints }) {
    const name = cacheName(mode, id, lang, season, episode);
    if (!name || !tmdbId) return null;
    const st = status(name);
    if (st === "hit") { ensureSanitized(name, hints); return path.resolve(dir, name); }
    if (st === "none" || !enabled() || quotaExhausted() || failed(name) || now() < rateLimitedUntil || now() < loginFailUntil) return null;
    if (inflight.has(name)) return inflight.get(name);
    if (pending >= MAX_PENDING) throw Object.assign(new Error("subtitle queue full"), { busy: true, retryAfter: 10 });
    pending++;
    const p = enqueue(async () => {
      if (status(name) === "hit") return path.resolve(dir, name);
      if (quotaExhausted() || failed(name) || now() < rateLimitedUntil || now() < loginFailUntil) return null;
      try {
        return await fetchBest(name, { mode, tmdbId, lang, season, episode, year, hints }, new Set((readJson(name + ".pick.json") || {}).rejected || []), MAX_TRIES, true);
      } catch (e) {
        console.warn(`subtitles ${name}: ${e.message}`);
        if (!e.transient && !failed(name) && !/login backoff|login HTTP/.test(e.message)) failUntil.set(name, now() + NAME_FAIL_MS);
        return null;
      }
    }).finally(() => { pending--; inflight.delete(name); });
    inflight.set(name, p);
    return p;
  }

  // "Try another subtitle": the next-ranked candidate (one download, never
  // automatic). The previous pick is remembered as rejected; the cached file is
  // replaced only when a better-passing one arrives.
  // -> { ok, remaining } | { ok:false, exhausted } | { ok:false, error }
  async function tryNext({ mode, id, lang, season, episode, tmdbId, year, hints }) {
    const name = cacheName(mode, id, lang, season, episode);
    if (!name || !tmdbId) return { ok: false, error: "bad request" };
    if (!enabled()) return { ok: false, error: "subtitles disabled" };
    if (quotaExhausted()) return { ok: false, error: "daily subtitle allowance used up" };
    if (now() < rateLimitedUntil || now() < loginFailUntil) return { ok: false, error: "subtitle service busy" };
    if (pending >= MAX_PENDING) throw Object.assign(new Error("subtitle queue full"), { busy: true, retryAfter: 10 });
    if (status(name) !== "hit") return { ok: false, error: "no subtitle loaded yet" };
    if (nextInflight.has(name) || now() < (nextCooldown.get(name) || 0)) return { ok: false, error: "already fetching another subtitle" };
    nextInflight.add(name);
    pending++;
    try {
      return await enqueue(async () => {
        if (quotaExhausted()) return { ok: false, error: "daily subtitle allowance used up" };
        try {
          const pick = readJson(name + ".pick.json");
          const exclude = new Set([...(pick && pick.rejected || []), ...(pick && pick.id ? [pick.id] : [])]);
          const file = await fetchBest(name, { mode, tmdbId, lang, season, episode, year, hints }, exclude, 1, false, !pick);
          return file ? { ok: true, remaining: readState().remaining ?? null } : { ok: false, exhausted: true };
        } catch (e) {
          console.warn(`subtitles ${name} next: ${e.message}`);
          return { ok: false, error: e.transient ? "subtitle service busy" : "couldn't fetch another subtitle" };
        }
      });
    } finally { pending--; nextInflight.delete(name); nextCooldown.set(name, now() + NEXT_COOLDOWN_MS); if (nextCooldown.size > 200) nextCooldown.clear(); }
  }

  function listLangs({ mode, id, season, episode }) {
    return Object.keys(LANGS).filter((lang) => {
      const name = cacheName(mode, id, lang, season, episode);
      return name && status(name) !== "none";
    });
  }

  // True when the VTT is already on disk (no network, no quota use).
  function isCached({ mode, id, lang, season, episode }) {
    const name = cacheName(mode, id, lang, season, episode);
    return !!name && status(name) === "hit";
  }

  return { getVtt, tryNext, listLangs, isCached, enabled, LANGS, remaining: () => readState().remaining ?? null };
}

module.exports = { srtToVtt, cacheName, pickBest, rankCandidates, parseVtt, sanitizeCues, sanitizeVtt, decodeSubtitle, createSubtitleService, LANGS };
