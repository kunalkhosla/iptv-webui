// Per-profile watch history (docs/HISTORY.md): the play log, "mark as watched",
// hidden ("Not interested") titles and the pause switch. Pure helpers over a
// profile's userState; server.js owns the HTTP wiring and the catalog lookups.
//
// Server-owned state (never taken from PUT /api/user-state):
//   playLog      [{k:"movie:ID"|"series:EPISODE_ID", sid?, s?, e?, t}] newest first, one per k
//   hidden       [{mode, id, tmdb?, name?, t}]  titles this profile does not want to see
//   watchedTomb  {"<watched entry>": ts}        entries removed on purpose, so a stale
//                                               client PUT cannot bring them back
//   seriesDone   {seriesId: ts}                 whole series marked watched
//   historyPaused bool                          stop recording new plays

"use strict";

const LOG_CAP = 2000;
const HIDDEN_CAP = 2000;
const TOMB_CAP = 5000;
const MODES = ["movie", "series"];

const ID_RE = /^\d{1,17}$/;
const isId = (v) => ID_RE.test(String(v));
const finite = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const smallInt = (v) => { const n = finite(v); return n != null && n >= 0 && n < 100000 ? Math.floor(n) : null; };

function normalizeLog(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const e of v) {
    if (!e || typeof e.k !== "string" || !/^(movie|series):\d{1,17}$/.test(e.k) || seen.has(e.k)) continue;
    const t = finite(e.t);
    if (t == null || t <= 0) continue;
    seen.add(e.k);
    const o = { k: e.k, t };
    if (isId(e.sid)) o.sid = Number(e.sid);
    const s = smallInt(e.s), ep = smallInt(e.e);
    if (s != null) o.s = s;
    if (ep != null) o.e = ep;
    out.push(o);
  }
  out.sort((a, b) => b.t - a.t);
  return out.slice(0, LOG_CAP);
}

function normalizeHidden(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const e of v) {
    if (!e || !MODES.includes(e.mode) || !isId(e.id)) continue;
    const key = `${e.mode}:${e.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const o = { mode: e.mode, id: Number(e.id), t: finite(e.t) || 0 };
    if (isId(e.tmdb)) o.tmdb = Number(e.tmdb);
    if (typeof e.name === "string") o.name = e.name.slice(0, 200);
    out.push(o);
  }
  out.sort((a, b) => b.t - a.t);
  return out.slice(0, HIDDEN_CAP);
}

function normalizeTomb(v) {
  const out = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  const rows = Object.entries(v).filter(([k, t]) => typeof k === "string" && k.length < 40 && Number.isFinite(t));
  rows.sort((a, b) => b[1] - a[1]);
  for (const [k, t] of rows.slice(0, TOMB_CAP)) out[k] = t;
  return out;
}

function normalizeSeriesDone(v) {
  const out = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, t] of Object.entries(v)) if (isId(k) && Number.isFinite(t)) out[k] = t;
  return out;
}

// ---- play log ----

// Newest first, one entry per movie / episode. `sid` (series id), `season` and
// `episode` describe an episode; clients may omit them (the server then falls
// back to the series pointer, see resolveEpisode in server.js).
function logPlay(state, { mode, id, sid = null, season = null, episode = null, now = Date.now() }) {
  if (!MODES.includes(mode) || !isId(id)) return null;
  const k = `${mode}:${id}`;
  const e = { k, t: now };
  if (mode === "series") {
    if (isId(sid)) e.sid = Number(sid);
    const s = smallInt(season), ep = smallInt(episode);
    if (s != null) e.s = s;
    if (ep != null) e.e = ep;
  }
  const prev = (state.playLog || []).find((x) => x.k === k);
  // A later bare play-event must not lose the episode facts an earlier one had.
  if (prev) for (const f of ["sid", "s", "e"]) if (e[f] === undefined && prev[f] !== undefined) e[f] = prev[f];
  state.playLog = [e, ...(state.playLog || []).filter((x) => x.k !== k)].slice(0, LOG_CAP);
  return e;
}

// ---- watched markers ----
// userState.watched holds "mode:id" keys (apps) and bare episode ids (web).

function watchedKeys(mode, id) {
  const k = `${mode}:${id}`;
  return mode === "series" ? [k, String(id)] : [k];
}
function isMarkedWatched(watchedSet, mode, id) {
  return watchedKeys(mode, id).some((k) => watchedSet.has(k));
}
function markWatched(state, mode, ids, now = Date.now()) {
  const have = new Set((state.watched || []).map(String));
  state.watchedTomb ||= {};
  const add = [];
  for (const id of ids) {
    for (const w of watchedKeys(mode, id)) {
      delete state.watchedTomb[w];
      // both spellings: the apps read "series:ID", the web client the bare id
      if (!have.has(w)) { add.push(w); have.add(w); }
    }
  }
  if (add.length) state.watched = (state.watched || []).concat(add);
  return add.length;
}
function markUnwatched(state, mode, ids, now = Date.now()) {
  state.watchedTomb ||= {};
  const drop = new Set();
  for (const id of ids) for (const w of watchedKeys(mode, id)) { drop.add(w); state.watchedTomb[w] = now; }
  state.watched = (state.watched || []).filter((w) => !drop.has(String(w)));
  state.watchedTomb = normalizeTomb(state.watchedTomb);
}
// An incoming `watched` array from a stale client: drop what was removed on purpose.
function filterTombstoned(list, tomb) {
  if (!tomb || !Object.keys(tomb).length) return list;
  return list.filter((w) => !(String(w) in tomb));
}
// A play (or a finished episode) means the title is live again.
function clearTombstones(state, mode, id) {
  if (!state.watchedTomb) return;
  for (const w of watchedKeys(mode, id)) delete state.watchedTomb[w];
  delete state.watchedTomb[`r:${mode}:${id}`];
}
function clearRecentTomb(state, mode, id) {
  if (state.watchedTomb) delete state.watchedTomb[`r:${mode}:${id}`];
}
// A stale client's recents must not bring back titles removed from history.
function filterRecentsTombstoned(list, mode, tomb) {
  if (!tomb) return list;
  return list.filter((id) => !(`r:${mode}:${id}` in tomb));
}

// ---- hidden titles ----

function hiddenFilter(list, tmdbOf) {
  const ids = new Set();
  const tmdb = new Set();
  for (const h of list || []) { ids.add(`${h.mode}:${h.id}`); if (h.tmdb) tmdb.add(`${h.mode}:${h.tmdb}`); }
  if (!ids.size) return () => false;
  return (mode, id) => {
    if (ids.has(`${mode}:${id}`)) return true;
    if (!tmdb.size) return false;
    const t = tmdbOf ? tmdbOf(mode, id) : null;
    return !!t && tmdb.has(`${mode}:${t}`);
  };
}
function setHidden(state, { mode, id, tmdb = null, name = null, hidden, now = Date.now() }) {
  const rest = (state.hidden || []).filter((h) => !(h.mode === mode && h.id === Number(id)));
  if (hidden) rest.unshift({ mode, id: Number(id), t: now, ...(isId(tmdb) ? { tmdb: Number(tmdb) } : {}), ...(name ? { name: String(name).slice(0, 200) } : {}) });
  state.hidden = normalizeHidden(rest);
}

// ---- reading the history ----

const MIN_POSITION_S = 30;
const hasPosition = (p) => !!p && Number.isFinite(p.p) && p.p >= MIN_POSITION_S && !(p.d > 0 && p.p >= 0.95 * p.d);
const progressView = (p) => (hasPosition(p) ? { p: Math.round(p.p), d: p.d > 0 ? Math.round(p.d) : null, pct: p.d > 0 ? Math.min(99, Math.round((p.p / p.d) * 100)) : null } : null);

// Episode id -> series id from the series pointers (one episode per series).
function episodeToSeries(state) {
  const m = new Map();
  for (const [sid, le] of Object.entries(state.lastEpisode || {})) if (le?.episode_id != null) m.set(String(le.episode_id), Number(sid));
  return m;
}

// The profile's own watched titles, newest first, as ids + facts (the server
// resolves names and artwork). `lastPlayed` is the household stamp store, used
// only for the date of an entry that predates the per-profile log.
function buildHistory(state, { lastPlayed = {} } = {}) {
  const watchedSet = new Set((state.watched || []).map(String));
  const log = state.playLog || [];
  const progress = state.progress || {};
  const lpMovie = lastPlayed.movie || {};
  const lpSeries = lastPlayed.series || {};

  const movieIds = new Set();
  for (const e of log) if (e.k.startsWith("movie:")) movieIds.add(e.k.slice(6));
  for (const id of state.recents?.movie || []) movieIds.add(String(id));
  for (const k of Object.keys(progress)) if (k.startsWith("movie:")) movieIds.add(k.slice(6));
  for (const w of watchedSet) if (w.startsWith("movie:")) movieIds.add(w.slice(6));
  const logT = new Map(log.map((e) => [e.k, e.t]));
  const movies = [];
  for (const id of movieIds) {
    if (!isId(id)) continue;
    const p = progress[`movie:${id}`];
    const t = logT.get(`movie:${id}`) || (Number(p?.t) || 0) || Number(lpMovie[id]) || 0;
    movies.push({ mode: "movie", id: Number(id), t, progress: progressView(p), watched: watchedSet.has(`movie:${id}`) });
  }

  const epToSid = episodeToSeries(state);
  const bySeries = new Map(); // sid -> { episodes: Map<epId, row>, t }
  const seriesRow = (sid) => { let r = bySeries.get(sid); if (!r) bySeries.set(sid, (r = { eps: new Map(), t: 0 })); return r; };
  const epRow = (r, epId) => { let e = r.eps.get(epId); if (!e) r.eps.set(epId, (e = { id: Number(epId), season: null, episode: null, t: 0 })); return e; };
  for (const e of log) {
    if (!e.k.startsWith("series:")) continue;
    const epId = e.k.slice(7);
    const sid = e.sid ?? epToSid.get(epId);
    if (sid == null) continue;
    const r = seriesRow(sid), row = epRow(r, epId);
    row.t = Math.max(row.t, e.t);
    if (e.s != null) row.season = e.s;
    if (e.e != null) row.episode = e.e;
    r.t = Math.max(r.t, e.t);
  }
  // Series the profile played before the log existed: recents names them, the
  // pointer names the last episode.
  for (const id of state.recents?.series || []) {
    if (!isId(id)) continue;
    const sid = Number(id);
    const r = seriesRow(sid);
    const le = state.lastEpisode?.[String(sid)];
    if (!r.eps.size && le?.episode_id != null) {
      const row = epRow(r, String(le.episode_id));
      row.season = smallInt(le.season); row.episode = smallInt(le.episode_num);
      row.t = Number(le.playedAt || le.when) || Number(lpSeries[le.episode_id]) || Number(progress[`series:${le.episode_id}`]?.t) || 0;
    }
    r.t = Math.max(r.t, Number(le?.playedAt) || 0, Number(le?.when) || 0);
  }
  const series = [];
  for (const [sid, r] of bySeries) {
    const episodes = [...r.eps.values()].map((e) => ({
      ...e,
      watched: isMarkedWatched(watchedSet, "series", e.id),
      progress: progressView(progress[`series:${e.id}`]),
    })).sort((a, b) => b.t - a.t);
    const t = r.t || episodes[0]?.t || 0;
    const done = !!state.seriesDone?.[String(sid)];
    series.push({ mode: "series", id: sid, t, watched: done, episodes, progress: episodes.find((e) => e.progress)?.progress || null });
  }
  const all = [...movies, ...series].sort((a, b) => b.t - a.t);
  return all;
}

// Titles the profile has finished or mostly watched (>= 70% in), newest first:
// the seeds for "Because you watched". Ids are movie ids / series ids.
function recentCompleted(state, mode, limit = 3) {
  const watchedSet = new Set((state.watched || []).map(String));
  const progress = state.progress || {};
  const log = state.playLog || [];
  const epToSid = episodeToSeries(state);
  const mostly = (p) => !!p && p.d > 0 && p.p >= 0.7 * p.d;
  const out = [];
  const seen = new Set();
  const add = (id) => { if (!seen.has(id)) { seen.add(id); out.push(id); } };
  if (mode === "movie") {
    // Logged plays need a positive signal (finishing marks the movie watched, see /api/progress).
    const own = log.filter((e) => e.k.startsWith("movie:")).map((e) => Number(e.k.slice(6)));
    for (const id of own) if (watchedSet.has(`movie:${id}`) || mostly(progress[`movie:${id}`])) add(id);
    const ownSet = new Set(own);
    // Before the log existed there is no signal: no position left means finished.
    for (const id of state.recents?.movie || []) {
      const p = progress[`movie:${id}`];
      if (!ownSet.has(Number(id)) && (watchedSet.has(`movie:${id}`) || !p || !hasPosition(p) || mostly(p))) add(Number(id));
    }
  } else if (mode === "series") {
    const eps = new Map(); // sid -> episode ids
    for (const e of log) {
      if (!e.k.startsWith("series:")) continue;
      const ep = e.k.slice(7), sid = e.sid ?? epToSid.get(ep);
      if (sid == null) continue;
      if (!eps.has(sid)) eps.set(sid, []);
      eps.get(sid).push(ep);
    }
    const ok = (sid) => state.seriesDone?.[String(sid)] || state.lastEpisode?.[String(sid)]?.auto === true
      || (eps.get(sid) || []).some((ep) => isMarkedWatched(watchedSet, "series", ep) || mostly(progress[`series:${ep}`]));
    for (const sid of eps.keys()) if (ok(sid)) add(sid);
    for (const id of state.recents?.series || []) if (!eps.has(Number(id))) add(Number(id)); // before the log
  }
  return out.slice(0, limit);
}

// ---- removing history ----

// Everything this profile holds about one title. Returns the episode ids it knew.
function removeTitle(state, mode, id, now = Date.now(), extraEpIds = []) {
  const sid = Number(id);
  const epIds = new Set(extraEpIds.map(String));
  state.watchedTomb ||= {};
  state.watchedTomb[`r:${mode}:${sid}`] = now;
  if (mode === "series") {
    for (const e of state.playLog || []) if (e.k.startsWith("series:") && e.sid === sid) epIds.add(e.k.slice(7));
    const le = state.lastEpisode?.[String(sid)];
    if (le?.episode_id != null) epIds.add(String(le.episode_id));
    state.playLog = (state.playLog || []).filter((e) => !(e.k.startsWith("series:") && (e.sid === sid || epIds.has(e.k.slice(7)))));
    for (const ep of epIds) delete state.progress?.[`series:${ep}`];
    if (state.seriesDone) delete state.seriesDone[String(sid)];
    if (le && typeof le === "object") { le.auto = false; le.cwRemovedAt = now; }
    markUnwatched(state, "series", epIds, now);
  } else {
    state.playLog = (state.playLog || []).filter((e) => e.k !== `movie:${sid}`);
    delete state.progress?.[`movie:${sid}`];
    markUnwatched(state, "movie", [sid], now);
  }
  if (state.recents?.[mode]) state.recents[mode] = state.recents[mode].filter((x) => Number(x) !== sid);
  for (const b of Object.values(state.watchTime || {})) for (const m of [b.t, b.n]) if (m) {
    delete m[`movie:${sid}`];
    for (const ep of epIds) delete m[`series:${ep}`];
  }
  return [...epIds];
}

function clearAll(state, now = Date.now()) {
  const watched = (state.watched || []).map(String);
  const oldRecents = MODES.map((m) => [m, [...(state.recents?.[m] || [])]]);
  state.playLog = [];
  state.watchTime = {};
  state.seriesDone = {};
  for (const m of MODES) if (state.recents?.[m]) state.recents[m] = [];
  for (const k of Object.keys(state.progress || {})) if (/^(movie|series):/.test(k)) delete state.progress[k];
  for (const le of Object.values(state.lastEpisode || {})) if (le && typeof le === "object") { le.auto = false; le.cwRemovedAt = now; }
  state.watchedTomb ||= {};
  const gone = watched.filter((w) => /^(movie|series):/.test(w) || /^\d+$/.test(w));
  for (const w of gone) state.watchedTomb[w] = now;
  for (const [m, ids] of oldRecents) for (const id of ids) state.watchedTomb[`r:${m}:${id}`] = now;
  state.watched = watched.filter((w) => !gone.includes(w));
  state.watchedTomb = normalizeTomb(state.watchedTomb);
}

module.exports = {
  LOG_CAP, MODES, isId,
  normalizeLog, normalizeHidden, normalizeTomb, normalizeSeriesDone,
  logPlay, watchedKeys, isMarkedWatched, markWatched, markUnwatched, filterTombstoned, filterRecentsTombstoned, clearRecentTomb, clearTombstones,
  hiddenFilter, setHidden, buildHistory, recentCompleted, hasPosition, removeTitle, clearAll, episodeToSeries,
};
