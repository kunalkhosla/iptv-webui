"use strict";
// Browse by country and era (docs/DISCOVER.md "Collections by country and era"): shelves
// such as "90s Bollywood", "Korean thrillers", "Punjabi comedies", "British crime", built
// from the catalog's real clusters. Pure logic; lib/discover-routes.js supplies the catalog
// rows and each profile's gates. No model call: titles are deterministic templates.

const MIN_SHELF = 12;
const GRID_CAP = 200;

// Country / language group of a title. `lang` is TMDB original_language: a dub never counts.
// The "Bollywood" wording is Hindi only; the others are the language's plain demonym.
const GROUPS = {
  hi: { name: "Hindi", noun: "Hindi", cinema: "Bollywood", order: 1 },
  pa: { name: "Punjabi", noun: "Punjabi", order: 2 },
  ta: { name: "Tamil", noun: "Tamil", order: 3 },
  te: { name: "Telugu", noun: "Telugu", order: 4 },
  ml: { name: "Malayalam", noun: "Malayalam", order: 5 },
  kn: { name: "Kannada", noun: "Kannada", order: 6 },
  mr: { name: "Marathi", noun: "Marathi", order: 7 },
  bn: { name: "Bengali", noun: "Bengali", order: 8 },
  gu: { name: "Gujarati", noun: "Gujarati", order: 9 },
  ur: { name: "Urdu", noun: "Urdu", order: 10 },
  ko: { name: "Korean", noun: "Korean", order: 11 },
  ja: { name: "Japanese", noun: "Japanese", order: 12 },
  zh: { name: "Chinese", noun: "Chinese", order: 13 },
  cn: { name: "Cantonese", noun: "Cantonese", order: 14 },
  th: { name: "Thai", noun: "Thai", order: 15 },
  tr: { name: "Turkish", noun: "Turkish", order: 16 },
  fr: { name: "French", noun: "French", order: 17 },
  es: { name: "Spanish", noun: "Spanish", order: 18 },
  it: { name: "Italian", noun: "Italian", order: 19 },
  de: { name: "German", noun: "German", order: 20 },
  pt: { name: "Portuguese", noun: "Portuguese", order: 21 },
  ru: { name: "Russian", noun: "Russian", order: 22 },
  pl: { name: "Polish", noun: "Polish", order: 23 },
  sv: { name: "Swedish", noun: "Swedish", order: 24 },
  da: { name: "Danish", noun: "Danish", order: 25 },
  no: { name: "Norwegian", noun: "Norwegian", order: 26 },
  nl: { name: "Dutch", noun: "Dutch", order: 27 },
  ar: { name: "Arabic", noun: "Arabic", order: 28 },
  id: { name: "Indonesian", noun: "Indonesian", order: 29 },
  gb: { name: "British", noun: "British", order: 30 },
};

// Genre -> { slug, movie, series }: the phrase after the nationality. Plural nouns read as they
// are ("Korean thrillers"); a mass noun gets a kind word ("British crime", "Korean crime series").
const GENRES = {
  Action: { slug: "action", movie: "action", series: "action series" },
  "Action & Adventure": { slug: "action", movie: "action", series: "action series" },
  Adventure: { slug: "adventure", movie: "adventures", series: "adventure series" },
  Animation: { slug: "animation", movie: "animation", series: "animation" },
  Comedy: { slug: "comedy", movie: "comedies", series: "comedies" },
  Crime: { slug: "crime", movie: "crime", series: "crime series" },
  Documentary: { slug: "documentary", movie: "documentaries", series: "documentaries" },
  Drama: { slug: "drama", movie: "dramas", series: "dramas" },
  Family: { slug: "family", movie: "family films", series: "family series" },
  Fantasy: { slug: "fantasy", movie: "fantasy", series: "fantasy series" },
  "Sci-Fi & Fantasy": { slug: "fantasy", movie: "fantasy", series: "fantasy series" },
  History: { slug: "history", movie: "historical films", series: "historical series" },
  Horror: { slug: "horror", movie: "horror", series: "horror series" },
  Music: { slug: "music", movie: "musicals", series: "music series" },
  Mystery: { slug: "mystery", movie: "mysteries", series: "mysteries" },
  Romance: { slug: "romance", movie: "romance", series: "romance series" },
  "Science Fiction": { slug: "scifi", movie: "sci-fi", series: "sci-fi series" },
  Thriller: { slug: "thriller", movie: "thrillers", series: "thrillers" },
  War: { slug: "war", movie: "war films", series: "war series" },
  "War & Politics": { slug: "war", movie: "war films", series: "war series" },
  Western: { slug: "western", movie: "westerns", series: "westerns" },
  Reality: { slug: "reality", movie: "reality", series: "reality shows" },
};
const GENRE_BY_SLUG = {};
for (const [name, g] of Object.entries(GENRES)) GENRE_BY_SLUG[g.slug] ||= { name, ...g };

// Decade key -> label. Before 1980 is one "Classic" bucket.
const DECADES = { c: { label: "Classic", from: 0, to: 1979 }, "80s": { label: "80s", from: 1980, to: 1989 }, "90s": { label: "90s", from: 1990, to: 1999 },
  "00s": { label: "2000s", from: 2000, to: 2009 }, "10s": { label: "2010s", from: 2010, to: 2019 }, "20s": { label: "2020s", from: 2020, to: 2039 } };
const decadeOf = (year) => {
  if (!year || year < 1900) return null;
  for (const [k, d] of Object.entries(DECADES)) if (year >= d.from && year <= d.to) return k;
  return null;
};

// A title's quality bar for shelves: enough votes that the rating means something, by language.
const VOTE_MIN = { en: 150, hi: 60, ta: 40, te: 40, ml: 30, kn: 20, pa: 10, mr: 10, bn: 20, gu: 10, ur: 15 };
const voteMin = (lang) => VOTE_MIN[lang] || 60;
const MIN_RATING = 5.5;

// A row that may sit on a shelf at all, whoever is asking.
function eligible(row) {
  if (!row.year || row.rating < MIN_RATING || row.votes < voteMin(row.lang)) return false;
  if (row.mode === "movie" && ((row.runtime > 0 && row.runtime < 40) || row.genres.includes("TV Movie"))) return false;
  return true;
}

const bayes = (row, mean, m) => ((row.votes / (row.votes + m)) * row.rating) + ((m / (row.votes + m)) * mean);

// Group a title belongs to: its original language, except English which is British only when TMDB
// lists Britain as its origin (`isBritish(row)`), and any other English title is outside the shelves.
function groupOf(row, isBritish) {
  if (row.lang === "en") return isBritish && isBritish(row) ? "gb" : null;
  return GROUPS[row.lang] ? row.lang : null;
}

// Every cluster with enough eligible titles, for one kind. Ids are slugs: <group>-<genre|all>-<decade|all>.
function buildClusters(rows, mode, { isBritish = null, min = MIN_SHELF } = {}) {
  const by = new Map();
  const add = (id, group, genre, decade, row) => {
    let c = by.get(id);
    if (!c) by.set(id, c = { id, mode, group, genre, decade, rows: [] });
    c.rows.push(row);
  };
  for (const row of rows) {
    if (row.mode !== mode || !eligible(row)) continue;
    const group = groupOf(row, isBritish);
    if (!group) continue;
    const decade = decadeOf(row.year);
    const slugs = [...new Set((row.genres || []).map((g) => GENRES[g]?.slug).filter(Boolean))];
    if (decade) add(`${group}-all-${decade}`, group, null, decade, row);
    for (const g of slugs) {
      add(`${group}-${g}-all`, group, g, null, row);
      if (decade) add(`${group}-${g}-${decade}`, group, g, decade, row);
    }
  }
  const all = [...by.values()].filter((c) => c.rows.length >= min);
  // A decade that is nearly the whole genre adds nothing: keep the broader shelf.
  const size = new Map(all.map((c) => [c.id, c.rows.length]));
  return all.filter((c) => !(c.genre && c.decade && size.get(`${c.group}-${c.genre}-all`) <= c.rows.length * 1.15)
    && !(c.genre && c.decade && size.get(`${c.group}-all-${c.decade}`) <= c.rows.length * 1.15));
}

// Human title: "90s Bollywood", "Korean thrillers", "Punjabi comedies", "2000s Hindi romance",
// "British crime", "Korean dramas" (series). Deterministic.
function shelfTitle(c) {
  const g = GROUPS[c.group];
  const dec = c.decade ? DECADES[c.decade].label : null;
  const gen = c.genre ? GENRE_BY_SLUG[c.genre][c.mode === "series" ? "series" : "movie"] : null;
  if (!gen) {
    const base = c.mode === "series" ? `${g.noun} series` : (g.cinema || `${g.noun} films`);
    return `${dec} ${base}`;
  }
  return `${dec ? `${dec} ` : ""}${g.noun} ${gen}`;
}

// How well a shelf matches one viewer's taste, -1..1: genre and language leaning.
function tasteMatch(c, taste) {
  if (!taste) return 0;
  const parts = [taste.lang(c.group === "gb" ? "en" : c.group)];
  if (c.genre) parts.push(taste.genre(GENRE_BY_SLUG[c.genre].name));
  return parts.reduce((a, b) => a + b, 0) / parts.length;
}

// Rank titles inside a shelf: weighted rating (a 9.0 from 12 votes does not beat an 8.2 from 9000),
// a little for fame, and the viewer's own lean. rows are already gated.
function rankRows(rows, { affinity = () => 0 } = {}) {
  if (!rows.length) return [];
  const mean = rows.reduce((n, r) => n + r.rating, 0) / rows.length;
  return rows
    .map((row) => ({ row, s: bayes(row, mean, 300) + 0.4 * Math.log10(row.votes + 1) + 1.2 * affinity(row) }))
    .sort((a, b) => b.s - a.s || b.row.votes - a.row.votes)
    .map((x) => x.row)
    .slice(0, GRID_CAP);
}

// Shelf order for a viewer: taste first, then cluster quality (mean rating of its best titles),
// a little for size. rows = the gated rows of the cluster.
function shelfScore(c, rows, taste) {
  const top = [...rows].sort((a, b) => b.rating - a.rating).slice(0, 12);
  const quality = top.reduce((n, r) => n + r.rating, 0) / (top.length || 1);
  return 0.5 * tasteMatch(c, taste) + 0.35 * ((quality - 6.5) / 2) + 0.15 * Math.min(1, Math.log(rows.length / MIN_SHELF) / 3);
}

// A few shelves for one visit: the best by score with a seeded shuffle among the leaders,
// no group twice until every group has had one. `rng` -> 0..1.
function pickRotation(scored, n, rng) {
  const leaders = scored.slice(0, 28)
    .map((x, i) => ({ x, k: i + rng() * 14 }))
    .sort((a, b) => a.k - b.k).map((o) => o.x);
  const out = [];
  const used = new Set();
  for (const pass of [0, 1]) {
    for (const s of leaders) {
      if (out.length >= n) return out;
      if (out.includes(s) || (pass === 0 && used.has(s.c.group))) continue;
      used.add(s.c.group);
      out.push(s);
    }
  }
  return out;
}

const isShelfId = (id) => /^[a-z]{2}-[a-z]{3,12}-(all|c|80s|90s|00s|10s|20s)$/.test(String(id));

module.exports = { MIN_SHELF, GRID_CAP, GROUPS, GENRES, GENRE_BY_SLUG, DECADES, decadeOf, eligible, groupOf, buildClusters, shelfTitle, tasteMatch, rankRows, shelfScore, pickRotation, isShelfId, bayes };
