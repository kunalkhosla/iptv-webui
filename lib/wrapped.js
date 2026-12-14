"use strict";
// Khouch Wrapped (docs/WRAPPED.md): a calendar-year recap per profile, plus a
// household aggregate. Pure: the server passes a profile's userState, a title
// resolver and the household time zone; nothing here touches the disk or the net.
//
// Data honesty: the play log (docs/HISTORY.md) keeps ONE entry per movie /
// episode (its latest start), with no duration. Watch time is therefore
//   - measured, from `userState.watchTime[year].t[k]` (seconds, accumulated from
//     progress ticks by recordTick, from the day that shipped on), else
//   - estimated: finished -> the title's runtime, an unfinished position -> that
//     position, otherwise half the runtime.
// The response says how much of the total was measured and since which day the
// play log reaches back.

const historyLib = require("./history");

const SERIES_RUNTIME_MIN = 42;
const MOVIE_RUNTIME_MIN = 100;
const MIN_SMALL_HOURS = 1;   // below: "not enough yet"
const MIN_FULL_HOURS = 5;    // below: a smaller recap
const WT_KEYS_CAP = 3000;
const TICK_MAX_GAP_MS = 120_000;
const TICK_MAX_STEP_S = 90;
const SAFE_SOLO = new Set(["G", "PG", "PG-13", "TV-Y", "TV-Y7", "TV-G", "TV-PG", "TV-14"]);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const round1 = (n) => Math.round(n * 10) / 10;
const hoursOf = (secs) => round1(secs / 3600);
const hourLabel = (h) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;

// ---- measured watch time (written by /api/progress and /api/play-event) ----

function emptyWatchTime() { return {}; }

function normalizeWatchTime(v) {
  const out = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [y, b] of Object.entries(v)) {
    if (!/^\d{4}$/.test(y) || !b || typeof b !== "object") continue;
    const t = {}, n = {};
    for (const [k, s] of Object.entries(b.t || {})) if (/^(movie|series):\d{1,17}$/.test(k) && Number.isFinite(s) && s > 0) t[k] = Math.round(s);
    for (const [k, c] of Object.entries(b.n || {})) if (/^(movie|series):\d{1,17}$/.test(k) && Number.isFinite(c) && c > 0) n[k] = Math.min(9999, Math.floor(c));
    out[y] = { t: capKeys(t), n: capKeys(n) };
  }
  return out;
}
function capKeys(o) {
  const e = Object.entries(o);
  if (e.length <= WT_KEYS_CAP) return o;
  e.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(e.slice(0, WT_KEYS_CAP));
}
function yearBucket(state, year) {
  const wt = (state.watchTime ||= {});
  return (wt[year] ||= { t: {}, n: {} });
}

// A play started (POST /api/play-event). Counts starts per title.
function recordPlay(state, { mode, id, now = Date.now(), year = new Date(now).getUTCFullYear() }) {
  if ((mode !== "movie" && mode !== "series") || !/^\d{1,17}$/.test(String(id))) return;
  const b = yearBucket(state, year);
  const k = `${mode}:${id}`;
  b.n[k] = (b.n[k] || 0) + 1;
  if (Object.keys(b.n).length > WT_KEYS_CAP + 200) b.n = capKeys(b.n);
}

// Ticks of the progress call (every few seconds while a player runs): the time
// between two ticks of the same title counts when the position moved forward
// about as fast as the clock (a seek or a long pause does not).
const lastTick = new Map(); // "<pid>|<k>" -> { pos, at }
function recordTick(state, pid, { mode, id, position, now = Date.now(), year = new Date(now).getUTCFullYear() }) {
  if ((mode !== "movie" && mode !== "series") || !/^\d{1,17}$/.test(String(id))) return 0;
  const key = `${pid}|${mode}:${id}`;
  const prev = lastTick.get(key);
  lastTick.set(key, { pos: position, at: now });
  if (lastTick.size > 400) for (const k of [...lastTick.keys()].slice(0, 200)) lastTick.delete(k);
  if (!prev) return 0;
  const dt = (now - prev.at) / 1000, dp = position - prev.pos;
  if (dt <= 0 || dt * 1000 > TICK_MAX_GAP_MS || dp <= 0 || dp > TICK_MAX_STEP_S) return 0;
  const add = Math.min(dp, dt + 1);
  const b = yearBucket(state, year);
  const k = `${mode}:${id}`;
  b.t[k] = (b.t[k] || 0) + add;
  if (Object.keys(b.t).length > WT_KEYS_CAP + 200) b.t = capKeys(b.t);
  return add;
}

// ---- time zone helpers ----

function zoner(tz) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short",
  });
  const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return (ms) => {
    const o = {};
    for (const p of fmt.formatToParts(new Date(ms))) o[p.type] = p.value;
    return { y: Number(o.year), m: Number(o.month) - 1, d: Number(o.day), h: Number(o.hour) % 24, mi: Number(o.minute) || 0, se: Number(o.second) || 0, wd: WD[o.weekday] ?? 0 };
  };
}
const dayKey = (p) => `${p.y}-${String(p.m + 1).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
const dayNum = (key) => Math.round(Date.parse(`${key}T00:00:00Z`) / 86400000);

let displayNames;
function langName(code) {
  if (!code) return null;
  try { displayNames ||= new Intl.DisplayNames(["en"], { type: "language" }); return displayNames.of(code) || code; } catch { return code; }
}

// ---- analysis ----

// opts: { year, tz, resolve(mode, id) -> {name, poster, genres[], lang, runtime, cast[], directors[], cert} | null,
//         lastPlayed, kidBlocked(cert) -> bool }
// Returns the internal analysis (title ids included) for one profile.
function analyze(state, opts) {
  const { year, tz, resolve, lastPlayed = {}, kidBlocked = null } = opts;
  const zone = opts.zone || zoner(tz);
  const wt = state.watchTime?.[year] || { t: {}, n: {} };
  const rows = historyLib.buildHistory(state, { lastPlayed });
  const epToSid = historyLib.episodeToSeries(state);
  const watchedSet = new Set((state.watched || []).map(String));

  const events = []; // { k, mode, tid (movie id or series id), t, secs, measured, runtimeSec }
  const consider = (k, mode, tid, ep, t, watched, progress) => {
    if (!(t > 0)) return;
    const p = zone(t);
    if (p.y !== year) return;
    const meta = resolve(mode, tid);
    if (!meta) return;
    if (kidBlocked && kidBlocked(meta.cert)) return;
    const runtimeSec = (meta.runtime > 0 ? meta.runtime : mode === "movie" ? MOVIE_RUNTIME_MIN : SERIES_RUNTIME_MIN) * 60;
    const m = Number(wt.t?.[k]) || 0;
    let secs, measured = false;
    if (m >= 30) { secs = m; measured = true; }
    else if (watched) secs = runtimeSec;
    else if (progress?.p > 0) secs = progress.p;
    else secs = runtimeSec * 0.5;
    events.push({ k, mode, tid, ep, t, secs: Math.min(secs, runtimeSec * 3, 12 * 3600), measured, runtimeSec });
  };
  for (const r of rows) {
    if (r.mode === "movie") consider(`movie:${r.id}`, "movie", r.id, null, r.t, r.watched, r.progress);
    else for (const e of r.episodes || []) consider(`series:${e.id}`, "series", r.id, e, e.t, e.watched, e.progress);
  }
  events.sort((a, b) => a.t - b.t);

  const hourSecs = new Array(24).fill(0), wdSecs = new Array(7).fill(0), monthSecs = new Array(12).fill(0);
  const daySecs = new Map();
  const titles = new Map(); // "mode:tid" -> { mode, id, secs, plays, eps:Set, first, last, genres.. }
  let total = 0, measuredSecs = 0, liveTunes = 0;
  for (const ev of events) {
    // Spread the time forward from the start, hour by hour.
    let left = ev.secs, at = ev.t;
    while (left > 0) {
      const p = zone(at);
      if (p.y === year) {
        const room = Math.max(1, 3600 - (p.mi * 60 + p.se));
        const slice = Math.min(left, room);
        hourSecs[p.h] += slice; wdSecs[p.wd] += slice; monthSecs[p.m] += slice;
        total += slice; if (ev.measured) measuredSecs += slice;
        const dk = dayKey(p);
        daySecs.set(dk, (daySecs.get(dk) || 0) + slice);
        left -= slice; at += slice * 1000;
      } else break;
    }
    const tk = `${ev.mode}:${ev.tid}`;
    let t = titles.get(tk);
    if (!t) titles.set(tk, (t = { mode: ev.mode, id: ev.tid, secs: 0, plays: 0, eps: new Set(), first: ev.t, last: ev.t }));
    t.secs += ev.secs; t.eps.add(ev.k);
    t.plays = ev.mode === "series" ? Math.max(t.plays, Number(wt.n?.[ev.k]) || 1) : Math.max(1, Number(wt.n?.[ev.k]) || 1);
    t.first = Math.min(t.first, ev.t); t.last = Math.max(t.last, ev.t);
  }

  // Titles with metadata.
  const list = [];
  for (const t of titles.values()) {
    const meta = resolve(t.mode, t.id);
    if (!meta) continue;
    list.push({ ...t, eps: t.eps.size, meta });
  }
  list.sort((a, b) => b.secs - a.secs);

  // Genres (time split evenly across a title's genres) and languages.
  const genreSecs = new Map(), langSecs = new Map();
  for (const t of list) {
    const gs = (t.meta.genres || []).filter(Boolean);
    for (const g of gs) genreSecs.set(g, (genreSecs.get(g) || 0) + t.secs / gs.length);
    if (t.meta.lang) langSecs.set(t.meta.lang, (langSecs.get(t.meta.lang) || 0) + t.secs);
  }

  // People: weighted by watch time, one point per title, two titles minimum.
  const people = (field) => {
    const m = new Map();
    for (const t of list) for (const n of new Set((t.meta[field] || []).slice(0, field === "cast" ? 4 : 3))) {
      const e = m.get(n) || { name: n, titles: 0, secs: 0 };
      e.titles++; e.secs += t.secs; m.set(n, e);
    }
    return [...m.values()].filter((e) => e.titles >= 2).sort((a, b) => b.titles - a.titles || b.secs - a.secs)[0] || null;
  };

  // Sessions: consecutive starts closer than the previous one's length + 40 min.
  const sessions = [];
  for (const ev of events) {
    const s = sessions[sessions.length - 1];
    if (s && ev.t - s.endGuess <= 40 * 60_000) { s.n++; s.secs += ev.secs; s.endGuess = ev.t + ev.secs * 1000; s.evs.push(ev); }
    else sessions.push({ n: 1, secs: ev.secs, start: ev.t, endGuess: ev.t + ev.secs * 1000, evs: [ev] });
  }
  sessions.sort((a, b) => b.secs - a.secs);

  // Streak: consecutive local days with at least five minutes.
  const days = [...daySecs.entries()].filter(([, s]) => s >= 300).map(([d]) => dayNum(d)).sort((a, b) => a - b);
  let best = { len: 0, from: 0, to: 0 }, cur = { len: 0, from: 0, to: 0 };
  for (const d of days) {
    cur = cur.len && d === cur.to + 1 ? { len: cur.len + 1, from: cur.from, to: d } : { len: 1, from: d, to: d };
    if (cur.len > best.len) best = { ...cur };
  }
  const dateOf = (n) => new Date(n * 86400000).toISOString().slice(0, 10);

  const firstEv = events[0] || null, lastEv = events[events.length - 1] || null;
  return {
    year, events, list, total, measuredSecs, hourSecs, wdSecs, monthSecs, daySecs,
    genreSecs, langSecs, sessions, liveTunes,
    actor: people("cast"), director: people("directors"),
    streak: best.len ? { days: best.len, from: dateOf(best.from), to: dateOf(best.to) } : null,
    activeDays: days.length,
    first: firstEv, last: lastEv,
    sinceLogged: (state.playLog || []).length ? Math.min(...state.playLog.map((e) => e.t)) : null,
    thumbsUp: ["movie", "series"].reduce((n, m) => n + ((state.feedback?.up?.[m] || []).length), 0),
    watchedMarks: watchedSet.size,
    epToSid,
    zone,
  };
}

const maxIdx = (arr) => arr.reduce((bi, v, i, a) => (v > a[bi] ? i : bi), 0);

function titleCard(t, extra = {}) {
  return {
    mode: t.mode, id: t.id, name: t.meta.name, poster: t.meta.poster || null,
    hours: hoursOf(t.secs), minutes: Math.round(t.secs / 60), plays: t.plays, episodes: t.mode === "series" ? t.eps : null,
    ...extra,
  };
}

// ---- labels ----

const GENRE_LABELS = [
  [/crime|thriller|mystery/i, "Crime thriller addict", "Whodunits and tense nights."],
  [/horror/i, "After-dark brave", "Horror is your comfort zone."],
  [/sci-?fi|science fiction/i, "Sci-fi explorer", "Other worlds, other timelines."],
  [/comedy/i, "Laugh-track loyalist", "You come for the laughs."],
  [/animation/i, "Animation regular", "Animated stories ruled the screen."],
  [/family/i, "Family-room regular", "Watching together is the habit."],
  [/documentary/i, "Curious mind", "Real stories, real places."],
  [/action|adventure/i, "Action first", "Fast, loud and big."],
  [/romance/i, "Hopeless romantic", "Love stories on repeat."],
  [/drama/i, "Drama devotee", "You stay for the story."],
  [/war|history/i, "History buff", "The past makes good television."],
  [/fantasy/i, "Fantasy fan", "Magic beats reality."],
];
const KID_SAFE_GENRE = /animation|family|comedy|adventure|fantasy|documentary|kids/i;

function labelsFor(a, v, kid) {
  const cands = []; // [score, id, title, blurb]
  const push = (score, id, title, blurb) => cands.push({ score, id, title, blurb });
  const top = v.genres[0];
  if (top) {
    for (const [re, title, blurb] of GENRE_LABELS) {
      if (kid && !KID_SAFE_GENRE.test(top.name)) continue;
      if (re.test(top.name)) { push(90 + top.pct / 10, `genre-${top.name.toLowerCase()}`, title, blurb); break; }
    }
  }
  if (!kid && v.nightOwl && v.nightOwl.share >= 0.35) push(80, "night-owl", "Night owl", `${Math.round(v.nightOwl.share * 100)}% of your time was after 10 PM.`);
  if (!kid && a.total > 0) {
    const early = a.hourSecs.slice(5, 11).reduce((x, y) => x + y, 0) / a.total;
    if (early >= 0.25) push(70, "early-bird", "Early bird", "Mornings are your screen time.");
  }
  const wkend = a.total > 0 ? (a.wdSecs[0] + a.wdSecs[6] + a.wdSecs[5] * 0.4) / a.total : 0;
  if (wkend >= 0.55 && a.total > 3600) push(75, "weekend", "Weekend marathoner", "Saturday and Sunday are yours.");
  const bing = a.sessions[0];
  if (bing && bing.n >= 4) push(85, "binge", "Binge pilot", `${bing.n} in a single sitting.`);
  if (a.streak && a.streak.days >= 5) push(65, "streak", "Never misses a day", `${a.streak.days} days in a row.`);
  const lt = v.languages[0];
  if (lt && lt.code !== "en" && lt.pct >= 40) push(78, "language", `${lt.name} first`, `${lt.pct}% of your time was in ${lt.name}.`);
  const sec = a.list.filter((t) => t.mode === "series").reduce((s, t) => s + t.secs, 0);
  if (a.total > 0 && sec / a.total >= 0.7) push(60, "series-person", "Series person", "You like a story with room to breathe.");
  if (a.total > 0 && sec / a.total <= 0.2 && a.list.length >= 3) push(60, "movie-purist", "Movie purist", "One sitting, one story.");
  if (v.rewatched && v.rewatched.times >= 2) push(62, "rewatch", "Comfort rewatcher", "Some titles are worth another go.");
  if (a.thumbsUp >= 10) push(55, "thumbs", "Thumbs-up giver", "You tell Khouch what you love.");
  cands.sort((x, y) => y.score - x.score);
  const out = [], seen = new Set();
  for (const c of cands) { if (seen.has(c.id)) continue; seen.add(c.id); out.push({ id: c.id, title: c.title, blurb: c.blurb }); if (out.length >= 3) break; }
  if (!out.length) out.push({ id: "viewer", title: "Steady viewer", blurb: "A bit of everything." });
  return out;
}

// ---- views ----

function profileView(a, { kid = false, nick = null, now = Date.now() } = {}) {
  const hours = a.total / 3600;
  const level = hours < MIN_SMALL_HOURS ? "none" : hours < MIN_FULL_HOURS ? "small" : "full";
  const base = {
    year: a.year, kid, nick, level,
    hours: hoursOf(a.total), minutes: Math.round(a.total / 60),
    accuracy: {
      measuredShare: a.total > 0 ? Math.round((a.measuredSecs / a.total) * 100) / 100 : 0,
      since: a.sinceLogged ? new Date(a.sinceLogged).toISOString().slice(0, 10) : null,
      note: "Watch time is estimated from the play log (runtime when finished, position when not) until measured ticks cover it.",
    },
  };
  if (level === "none") return base;

  const movies = a.list.filter((t) => t.mode === "movie"), series = a.list.filter((t) => t.mode === "series");
  const counts = {
    titles: a.list.length, movies: movies.length, series: series.length,
    episodes: series.reduce((n, t) => n + t.eps, 0), days: a.activeDays,
  };
  const topTitles = a.list.slice(0, 5).map((t) => titleCard(t));
  const genres = [...a.genreSecs.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5)
    .map(([name, s]) => ({ name, hours: hoursOf(s), pct: Math.round((s / a.total) * 100) }));
  const langTotal = [...a.langSecs.values()].reduce((x, y) => x + y, 0) || 1;
  const languages = [...a.langSecs.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4)
    .map(([code, s]) => ({ code, name: langName(code), pct: Math.round((s / langTotal) * 100) }));
  const mi = maxIdx(a.monthSecs), wi = maxIdx(a.wdSecs);
  const out = {
    ...base, counts, topTitles, genres, languages,
    busiest: {
      month: { index: mi, name: MONTHS[mi], hours: hoursOf(a.monthSecs[mi]) },
      weekday: { index: wi, name: WEEKDAYS[wi], hours: hoursOf(a.wdSecs[wi]) },
    },
  };
  if (level === "small") {
    out.labels = labelsFor(a, { ...out, nightOwl: null, rewatched: null }, kid).slice(0, 1);
    out.headline = headline(out);
    return out;
  }
  if (!kid) {
    const hi = maxIdx(a.hourSecs);
    const night = (a.hourSecs.slice(22).reduce((x, y) => x + y, 0) + a.hourSecs.slice(0, 5).reduce((x, y) => x + y, 0)) / (a.total || 1);
    out.busiest.hour = { hour: hi, label: hourLabel(hi), hours: hoursOf(a.hourSecs[hi]) };
    out.nightOwl = { share: round1(night * 100) / 100, hourly: a.hourSecs.map((s) => hoursOf(s)) };
  }
  const b = a.sessions[0];
  if (b && b.n >= 2) {
    const names = new Map();
    for (const ev of b.evs) names.set(`${ev.mode}:${ev.tid}`, (names.get(`${ev.mode}:${ev.tid}`) || 0) + 1);
    const [topKey] = [...names.entries()].sort((x, y) => y[1] - x[1])[0];
    const t = a.list.find((x) => `${x.mode}:${x.id}` === topKey);
    out.binge = { plays: b.n, hours: hoursOf(b.secs), date: a.zone(b.start) && dayKey(a.zone(b.start)), title: t ? { name: t.meta.name, poster: t.meta.poster || null } : null };
  }
  out.streak = a.streak;
  if (a.actor) out.actor = { name: a.actor.name, titles: a.actor.titles };
  if (a.director) out.director = { name: a.director.name, titles: a.director.titles };
  const rw = a.list.filter((t) => t.plays >= 2).sort((x, y) => y.plays - x.plays || y.secs - x.secs)[0];
  out.rewatched = rw ? { name: rw.meta.name, poster: rw.meta.poster || null, times: rw.plays, mode: rw.mode, id: rw.id } : null;
  const card = (ev) => {
    const t = a.list.find((x) => x.mode === ev.mode && x.id === ev.tid);
    return t ? { name: t.meta.name, poster: t.meta.poster || null, mode: t.mode, id: t.id, date: dayKey(a.zone(ev.t)) } : null;
  };
  out.first = a.first && card(a.first);
  out.last = a.last && card(a.last);
  out.live = null; // live viewing is not recorded
  out.labels = labelsFor(a, out, kid);
  out.headline = headline(out);
  return out;
}

function headline(v) {
  const g = v.genres[0];
  const top = v.topTitles[0];
  const n = v.counts.titles;
  return `${Math.round(v.hours)} hours across ${n} title${n === 1 ? "" : "s"}${g ? `, mostly ${g.name.toLowerCase()}` : ""}${top ? `, led by ${top.name}` : ""}.`;
}

// Household recap: sums over the adult-visible aggregate only. Per-profile titles
// are not listed unless two profiles watched them or they are not mature.
function familyView(entries, { year, now = Date.now() } = {}) {
  // entries: [{ nick, kid, a }]
  const tot = entries.reduce((s, e) => s + e.a.total, 0);
  const out = { year, members: entries.map((e) => ({ nick: e.nick, hours: hoursOf(e.a.total), kid: !!e.kid })), hours: hoursOf(tot) };
  if (tot / 3600 < MIN_SMALL_HOURS) return { ...out, level: "none" };
  const by = new Map(); // "mode:id" -> { meta, secs, who:Set }
  const genreSecs = new Map();
  const wd = new Array(7).fill(0), mo = new Array(12).fill(0);
  for (const e of entries) {
    for (let i = 0; i < 7; i++) wd[i] += e.a.wdSecs[i];
    for (let i = 0; i < 12; i++) mo[i] += e.a.monthSecs[i];
    for (const t of e.a.list) {
      const k = `${t.mode}:${t.id}`;
      const c = by.get(k) || { mode: t.mode, id: t.id, meta: t.meta, secs: 0, plays: 0, who: new Set() };
      c.secs += t.secs; c.plays += t.plays; c.who.add(e.id ?? e.nick); by.set(k, c);
      const gs = (t.meta.genres || []).filter(Boolean);
      for (const g of gs) genreSecs.set(g, (genreSecs.get(g) || 0) + t.secs / gs.length);
    }
  }
  const all = [...by.values()].sort((x, y) => y.secs - x.secs);
  const shown = all.filter((c) => c.who.size >= 2 || SAFE_SOLO.has(String(c.meta.cert || "").toUpperCase()));
  const card = (c) => ({ mode: c.mode, id: c.id, name: c.meta.name, poster: c.meta.poster || null, hours: hoursOf(c.secs), watchers: c.who.size });
  out.topTitles = shown.slice(0, 5).map(card);
  out.together = all.filter((c) => c.who.size >= 2).sort((x, y) => y.who.size - x.who.size || y.secs - x.secs).slice(0, 5).map(card);
  out.genres = [...genreSecs.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([name, s]) => ({ name, hours: hoursOf(s), pct: Math.round((s / tot) * 100) }));
  out.busiest = { weekday: { index: maxIdx(wd), name: WEEKDAYS[maxIdx(wd)] }, month: { index: maxIdx(mo), name: MONTHS[maxIdx(mo)] } };
  out.level = tot / 3600 < MIN_FULL_HOURS ? "small" : "full";
  return out;
}

// The recap window: Dec 1 - Jan 15. Early January shows the year that just ended.
function windowAt(nowMs, tz) {
  const p = zoner(tz)(nowMs);
  const active = p.m === 11 || (p.m === 0 && p.d <= 15);
  return { active, year: p.m === 0 ? p.y - 1 : p.y, today: dayKey(p) };
}

module.exports = {
  MIN_SMALL_HOURS, MIN_FULL_HOURS,
  normalizeWatchTime, emptyWatchTime, recordPlay, recordTick,
  zoner, analyze, profileView, familyView, windowAt,
};
