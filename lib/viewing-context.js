"use strict";
// The viewing context every recommendation shares (docs/VIEWING_CONTEXT.md):
// local date and time of day, season, holidays near and just past, and the
// country (fixed server config only). Pure logic.

const { HOLIDAYS, DAY_MS } = require("./holidays");
const { normTitle } = require("./discover");

// Bump when the prompts or the table change enough that stored AI picks should
// be made again.
const CONTEXT_VERSION = 1;

const MATCH_SCORE = 6;       // what a title needs to count for a holiday
const LISTED_SCORE = 20;     // a title the table names
const LOOK_AHEAD_DAYS = 30;  // named in the plain text, whether or not content shows yet
const JUST_PASSED_DAYS = 3;
const CLOSE_DAYS = 3;        // two holidays this near each other may both have a shelf
const SOUTHERN = new Set(["AR", "AU", "BO", "BR", "BW", "CL", "NA", "NZ", "PE", "PY", "UY", "ZA", "ZW"]);
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const cleanEnv = (v, max = 60) => String(v || "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, max);

function countryName(code) {
  if (!code) return "";
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) || code; } catch { return code; }
}

function createConfig(env = {}, fallbackTz = "UTC") {
  let tz = cleanEnv(env.HOME_TZ) || fallbackTz;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = fallbackTz; }
  const country = cleanEnv(env.HOME_COUNTRY, 2).toUpperCase();
  const known = new Set(HOLIDAYS.map((h) => h.set));
  const asked = cleanEnv(env.HOLIDAY_SETS, 200).toLowerCase().split(/[\s,]+/).filter(Boolean);
  const sets = asked.length ? asked.filter((s) => known.has(s)) : ["global"];
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric",
  });
  return {
    tz, fmt, country,
    south: SOUTHERN.has(country),
    holidays: HOLIDAYS.filter((h) => sets.includes(h.set)),
  };
}

const partOfDay = (h) => (h >= 5 && h < 12 ? "morning" : h >= 12 && h < 17 ? "afternoon" : h >= 17 && h < 22 ? "evening" : "late night");

function seasonOf(month, south) {
  const north = ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"][month - 1];
  if (!south) return north;
  return { winter: "summer", summer: "winter", spring: "autumn", autumn: "spring" }[north];
}

// Every holiday occurrence around `today` (a UTC day number in ms).
function occurrences(holidays, today) {
  const year = new Date(today).getUTCFullYear();
  const out = [];
  for (const h of holidays) {
    for (const y of [year - 1, year, year + 1]) {
      const start = h.date(y);
      if (start === null) continue;
      const last = start + ((h.days || 1) - 1) * DAY_MS;
      const daysUntil = Math.round((start - today) / DAY_MS);
      const daysSince = Math.round((today - last) / DAY_MS);
      if (daysUntil > Math.max(h.lead, LOOK_AHEAD_DAYS) || daysSince > Math.max(h.tail || 0, JUST_PASSED_DAYS)) continue;
      const away = Math.max(0, daysUntil);
      const active = daysUntil <= h.lead && daysSince <= (h.tail || 0);
      out.push({
        id: h.id, name: h.name, shelf: h.shelf, start, daysUntil, daysSince, days: h.days || 1,
        active,
        // 0..1, growing as the day nears.
        strength: active ? Math.round((1 - away / (h.lead + 1)) * 100) / 100 : 0,
      });
    }
  }
  return out;
}

// -> { date, weekday, hour, partOfDay, season, active, upcoming, passed, ... }
function contextAt(config, now = new Date()) {
  const o = {};
  for (const p of config.fmt.formatToParts(now)) o[p.type] = p.value;
  const y = +o.year, m = +o.month, d = +o.day, hour = +o.hour % 24;
  const today = Date.UTC(y, m - 1, d);
  const occ = occurrences(config.holidays, today);
  const bySoonest = (a, b) => Math.max(0, a.daysUntil) - Math.max(0, b.daysUntil) || a.start - b.start;
  return {
    date: new Date(today).toISOString().slice(0, 10),
    y, m, d, hour,
    weekday: WEEKDAYS[new Date(today).getUTCDay()],
    partOfDay: partOfDay(hour),
    season: seasonOf(m, config.south),
    hemisphere: config.south ? "southern" : "northern",
    country: countryName(config.country),
    // Content shows for these, nearest first.
    active: occ.filter((x) => x.active).sort(bySoonest),
    upcoming: occ.filter((x) => x.daysUntil > 0 && x.daysUntil <= LOOK_AHEAD_DAYS).sort(bySoonest),
    passed: occ.filter((x) => x.daysSince > 0 && x.daysSince <= JUST_PASSED_DAYS).sort((a, b) => a.daysSince - b.daysSince),
  };
}

const inDays = (n) => (n === 1 ? "tomorrow" : `in ${n} days`);

// The short plain description the model gets. time: false for work that is
// stored and read later in the week.
function describe(ctx, { time = true } = {}) {
  const lines = [`Today is ${ctx.weekday} ${ctx.d} ${MONTHS[ctx.m - 1]} ${ctx.y}${time ? `, ${ctx.partOfDay}` : ""}.`];
  lines.push(`Season: ${ctx.season} (${ctx.hemisphere} hemisphere).`);
  if (ctx.country) lines.push(`Country: ${ctx.country}.`);
  const ongoing = ctx.active.filter((x) => x.daysUntil <= 0 && x.daysSince <= 0).map((x) => x.name);
  if (ongoing.length) lines.push(`Happening now: ${ongoing.join(", ")}.`);
  if (ctx.upcoming.length) lines.push(`Coming up: ${ctx.upcoming.slice(0, 4).map((x) => `${x.name} ${inDays(x.daysUntil)}`).join("; ")}.`);
  if (ctx.passed.length) lines.push(`Just passed: ${ctx.passed.slice(0, 2).map((x) => `${x.name} (${x.daysSince === 1 ? "yesterday" : `${x.daysSince} days ago`})`).join("; ")}.`);
  return lines.join(" ");
}

// Does this line name a holiday that is not near now? (Stored AI text goes stale.)
function staleMention(text, ctx, config) {
  const s = String(text || "");
  const live = config.holidays.filter((h) => ctx.active.some((x) => x.id === h.id));
  if (live.some((h) => h.mention.test(s))) return false;
  return config.holidays.some((h) => h.mention.test(s));
}

// ── Titles ──────────────────────────────────────────────────────────────────

const titleSets = new Map(); // holiday id -> Map(normalised title -> [years])
function listed(h, name, year) { // name: already normalised
  let map = titleSets.get(h.id);
  if (!map) {
    map = new Map();
    for (const [t, y] of h.match.titles || []) {
      const k = normTitle(t);
      map.set(k, [...(map.get(k) || []), y]);
    }
    titleSets.set(h.id, map);
  }
  const years = map.get(name);
  return !!years && !!year && years.some((y) => Math.abs(y - year) <= 1);
}

// t = a cached TMDB entry. -> score (>= MATCH_SCORE counts).
function scoreTitle(h, t, kws, name) {
  const m = h.match;
  if (listed(h, name, Number(t.year))) return LISTED_SCORE;
  const genres = t.genres || [];
  const lang = t.original_language;
  if (m.onlyLangs && !m.langs.includes(lang)) return 0;
  if (m.not && m.not.some((g) => genres.includes(g))) return 0;
  const fits = !!m.genres && m.genres.some((g) => genres.includes(g));
  let score = 0;
  if (m.titleRe && m.titleRe.test(t.tmdb_title || "")) score += 6;
  score += Math.min(8, 4 * (m.keywords || []).filter((k) => kws.has(k)).length);
  score += Math.min(4, 2 * (m.weak || []).filter((k) => kws.has(k)).length);
  if (m.base && m.base.langs.includes(lang) && m.base.genres.some((g) => genres.includes(g)) && (t.rating || 0) >= m.base.rating) score += 6;
  if (!score) return 0;
  if (fits) score += 2;
  if (m.langs && m.langs.includes(lang)) score += 2;
  return score;
}

// Plainly a Christmas / Halloween title: kept out of recommendations while
// that day is nowhere near. Stricter than matching, so a film with a passing
// scene is not hidden all year.
const LOCKS = {
  christmas: (t, kws) => /\b(christmas|xmas|santa claus|grinch)\b/i.test(t.tmdb_title || "")
    || (["christmas", "christmas eve", "santa claus", "holiday season", "christmas movie", "christmas tree", "christmas party", "holiday", "north pole"]
      .filter((k) => kws.has(k)).length >= 2 && [...kws].some((k) => /christmas|santa/.test(k))
      && ["Family", "Comedy", "Romance", "Animation", "TV Movie", "Fantasy"].some((g) => (t.genres || []).includes(g))),
  halloween: (t, kws) => /\bhalloween\b/i.test(t.tmdb_title || "")
    || ((kws.has("halloween") || kws.has("trick or treating")) && ["Horror", "Family", "Animation", "Comedy", "Fantasy"].some((g) => (t.genres || []).includes(g))),
};

const facts = new WeakMap(); // config -> WeakMap(tmdb entry -> { scores, lock })
const NONE = { scores: new Map(), lock: null };

// What a title is, whatever the date: { scores: Map(holiday id -> score), lock }.
function factsOf(config, t) {
  if (!t || !t.tmdb_id || t.source === "no-match") return NONE;
  let memo = facts.get(config);
  if (!memo) facts.set(config, (memo = new WeakMap()));
  let hit = memo.get(t);
  if (hit) return hit;
  const kws = new Set((t.keywords || []).map((k) => String(k).toLowerCase()));
  const scores = new Map();
  let lock = null;
  const name = normTitle(t.tmdb_title);
  for (const h of config.holidays) {
    const score = scoreTitle(h, t, kws, name);
    if (score >= MATCH_SCORE) scores.set(h.id, score);
    // A listed Christmas film is one, whatever its keywords say. (The Halloween
    // list is mostly films people watch all year.)
    // (Not the action film that merely happens at Christmas.)
    if (LOCKS[h.id] && (LOCKS[h.id](t, kws) || (h.id === "christmas" && score >= LISTED_SCORE && (h.match.genres || []).some((g) => (t.genres || []).includes(g))))) lock = lock || h.id;
  }
  hit = scores.size || lock ? { scores, lock } : NONE;
  memo.set(t, hit);
  return hit;
}

// The nearest active holiday this title is for, or null.
function occasionFor(config, ctx, t) {
  const f = factsOf(config, t);
  return (f.scores.size && ctx.active.find((x) => f.scores.has(x.id))) || null;
}

// (Not while another holiday it is also for is near.)
function offSeason(config, ctx, t) {
  const { lock, scores } = factsOf(config, t);
  return !!lock && !ctx.active.some((x) => x.id === lock || scores.has(x.id));
}

// Does a search leave the choice to us ("something for tonight")? Only then may
// the calendar weigh in: no title, genre or years asked for, no holiday named.
const OPEN_WORDS = new Set(["what", "should", "could", "weekend", "evening", "night", "today", "surprise", "pick", "choose", "bored", "idea", "ideas", "whatever"]);
function openRequest(config, spec, turns) {
  return !spec.like && !spec.genres.length && !spec.minYear && !spec.maxYear
    && spec.terms.every((w) => OPEN_WORDS.has(w))
    && !config.holidays.some((h) => turns.some((t) => h.mention.test(t)));
}

// A gentle seasonal nudge to an already-ranked list: in-season titles move up
// a few places (more as the day nears), out-of-season ones are dropped.
// head / maxInHead: no more than that many seasonal titles among the first.
function seasonOrder(config, ctx, items, metaOf, { places = 6, head = 0, maxInHead = 1 } = {}) {
  const ranked = items.filter((x) => !offSeason(config, ctx, metaOf(x))).map((x, i) => {
    const occ = occasionFor(config, ctx, metaOf(x));
    return { x, occ, k: occ ? i - places * occ.strength - 0.5 : i };
  }).sort((a, b) => a.k - b.k);
  if (head) {
    let seasonal = 0;
    const first = [], rest = [];
    for (const r of ranked) {
      if (first.length < head && (!r.occ || seasonal < maxInHead)) { first.push(r); if (r.occ) seasonal++; }
      else rest.push(r);
    }
    return [...first, ...rest].map((r) => r.x);
  }
  return ranked.map((r) => r.x);
}

// Which holidays get a shelf: the nearest that can fill one, and a second only
// when its day is close to the first's. count(occ) -> how many titles.
function shelfOccasions(ctx, count, min) {
  const out = [];
  for (const occ of ctx.active) {
    if (out.length && (Math.abs(occ.start - out[0].start) > CLOSE_DAYS * DAY_MS || out[0].id === occ.id)) continue;
    if (count(occ) < min) continue;
    out.push(occ);
    if (out.length === 2) break;
  }
  return out;
}

// "Christmas is in 17 days"
function blurb(occ) {
  if (occ.daysUntil > 0) return `${occ.name} is ${inDays(occ.daysUntil)}`;
  return occ.daysSince <= 0 ? `${occ.name} is here` : null;
}

module.exports = {
  CONTEXT_VERSION, MATCH_SCORE, LISTED_SCORE, createConfig, contextAt, describe, staleMention, factsOf, occasionFor, offSeason,
  openRequest, seasonOrder, shelfOccasions, blurb, seasonOf, partOfDay,
};
