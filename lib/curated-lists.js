"use strict";
// Curated lists (docs/DISCOVER.md "Lists") and "For you two": pure logic. The routes in
// lib/discover-routes.js supply the catalog rows and the profile gates.

const crypto = require("crypto");
const BEST_PICTURE = require("./best-picture-winners.json");
const { normTitle } = require("./discover");

// Votes a title needs before its rating means anything, by original language
// (a Hindi film has far fewer votes than an English one).
const VOTE_FLOOR = { en: 1500, hi: 300, pa: 40, ta: 150, te: 150, ml: 100, kn: 60, mr: 40, bn: 80 };
const FLOOR_OTHER = 400;
const MIN_RATING = 7.6;
const MIN_RATING_OTHER = 7.2; // regional ratings run lower and thinner
const TOP_SIZE = 120;
const BAYES_M = 1000;
const LANG_NAMES = { en: "English", hi: "Hindi", pa: "Punjabi", ta: "Tamil", te: "Telugu", ml: "Malayalam", kn: "Kannada", mr: "Marathi", bn: "Bengali" };

const voteFloor = (lang) => VOTE_FLOOR[lang] || FLOOR_OTHER;

// Bayesian weighted rating, so a 9.0 from 40 votes does not beat an 8.4 from 90,000.
function weighted(row, mean) {
  const v = row.votes || 0;
  return (v / (v + BAYES_M)) * (row.rating || 0) + (BAYES_M / (v + BAYES_M)) * mean;
}

// Best Picture winners present in the catalog: title (exact, or a catalog title
// that begins with it, as "Birdman or (The Unexpected Virtue of Ignorance)") and
// a release year within one of the winner's. rows: catalog rows (movies only).
function bestPictureRows(rows) {
  const byNorm = new Map();
  for (const r of rows) {
    if (r.mode !== "movie") continue;
    const k = normTitle(r.title);
    if (!k) continue;
    (byNorm.get(k) || byNorm.set(k, []).get(k)).push(r);
  }
  const out = [];
  const taken = new Set();
  for (const w of BEST_PICTURE) {
    const want = normTitle(w.title);
    let cands = byNorm.get(want) || [];
    if (!cands.length && want.length >= 6) {
      for (const [k, list] of byNorm) if (k.startsWith(`${want} `)) cands = cands.concat(list);
    }
    const hit = cands
      .filter((r) => r.year && Math.abs(r.year - w.year) <= 1 && r.votes >= 200 && !taken.has(`${r.mode}:${r.id}`))
      .sort((a, b) => Math.abs(a.year - w.year) - Math.abs(b.year - w.year) || b.votes - a.votes)[0];
    if (!hit) continue;
    taken.add(`${hit.mode}:${hit.id}`);
    out.push({ row: hit, award: w.year });
  }
  // Newest winners first.
  return out.sort((a, b) => b.award - a.award);
}

// Highest rated of all time. mode: movie | series; lang: an original language, or
// null for everything.
function topRatedRows(rows, { mode, lang = null } = {}) {
  const pool = rows.filter((r) => r.mode === mode && (!lang || r.lang === lang) && r.rating >= (r.lang === "en" ? MIN_RATING : MIN_RATING_OTHER) && r.votes >= voteFloor(r.lang) && !(r.genres || []).includes("TV Movie"));
  if (!pool.length) return [];
  const mean = pool.reduce((n, r) => n + r.rating, 0) / pool.length;
  return pool
    .map((row) => ({ row, score: weighted(row, mean) }))
    .sort((a, b) => b.score - a.score || b.row.votes - a.row.votes)
    .slice(0, TOP_SIZE);
}

// The list catalogue. `modes` = what the list holds; a language list needs a language.
function definitions(languages) {
  const defs = [
    { id: "best-picture", title: "Best Picture winners", short: "Best Picture winners you can watch", blurb: "Every Oscar Best Picture winner Khouch has.", modes: ["movie"], kind: "award" },
    { id: "top-rated", title: "Top rated of all time", short: "Top rated of all time", blurb: "The highest rated films and series in your catalog.", modes: ["movie", "series"], kind: "rating", lang: null },
  ];
  for (const code of languages || []) {
    if (code === "en" || !LANG_NAMES[code]) continue;
    defs.push({ id: `top-rated-${code}`, title: `Top rated ${LANG_NAMES[code]}`, short: `Top rated ${LANG_NAMES[code]} titles`, blurb: `The highest rated native ${LANG_NAMES[code]} films and series in your catalog.`, modes: ["movie", "series"], kind: "rating", lang: code });
  }
  return defs;
}

function rowsFor(def, rows, mode) {
  if (!def.modes.includes(mode)) return [];
  if (def.kind === "award") return bestPictureRows(rows).map((x) => ({ row: x.row, note: `Best Picture, ${x.award}` }));
  return topRatedRows(rows, { mode, lang: def.lang }).map((x, i) => ({ row: x.row, note: `#${i + 1} top rated${def.lang ? ` ${LANG_NAMES[def.lang]}` : ""}` }));
}

// Which list (if any) a profile's Home shows today: about one day in three, a
// different list each time, stable for the day.
function homeListOfDay(defs, profileId, date) {
  if (!defs.length) return null;
  const h = crypto.createHash("sha1").update(`${profileId}|${date}`).digest();
  if (h[0] % 3 !== 0) return null;
  return defs[h[1] % defs.length];
}

// ── For you two ─────────────────────────────────────────────────────────────
const EVENING = new Set(["evening", "late night"]);
const REMEMBER_MS = 90 * 86400e3;

// Which other adult a profile is "watching with": the one it chose before in Ask
// (`watchWith`, recent), else the only other adult in the household. Never a child,
// never when the account has a PIN lock (another adult's likes stay private), and
// the asking profile must be an adult.
function partnerFor({ asker, adults, remembered, accountLocked, now = Date.now() }) {
  if (!asker || asker.kidsBirthYear || accountLocked) return null;
  const others = adults.filter((p) => p.id !== asker.id && !p.kidsBirthYear);
  if (!others.length) return null;
  const mem = remembered && now - (remembered.at || 0) < REMEMBER_MS
    ? others.find((p) => (remembered.ids || []).includes(p.id)) : null;
  if (mem) return { partner: mem, remembered: true };
  return others.length === 1 ? { partner: others[0], remembered: false } : null;
}

// Offered on Home in the evening, or whenever this profile has watched with that
// person before. The Browse entry is not limited by this.
const onHome = (found, partOfDay) => !!found && (found.remembered || EVENING.has(partOfDay));

// One line for a pair: a genre both lean to. Never names a title the other liked.
function pairReason(row, a, b) {
  const shared = (row.genres || [])
    .map((g) => [g, Math.min(a.taste.genre(g), b.taste.genre(g))])
    .filter((x) => x[1] > 0.2)
    .sort((x, y) => y[1] - x[1])[0];
  if (shared) return `${shared[0]}, one you both lean to`;
  return `A ${row.mode === "series" ? "series" : "film"} you would both like`;
}

module.exports = { bestPictureRows, topRatedRows, definitions, rowsFor, homeListOfDay, partnerFor, onHome, pairReason, voteFloor, REMEMBER_MS, LANG_NAMES };
