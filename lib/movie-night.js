"use strict";
// Movie night picker (docs/MOVIE_NIGHT.md): pure ranking. server.js gathers the
// candidates (already gated: certs, watched, runtime, language) and each
// viewer's taste signal; no AI call here.

// likes: [{ genres, lang, weight }] for one profile -> { genre(g), lang(l) } in -1..1.
function tasteOf(likes) {
  const g = new Map(), l = new Map();
  let gMax = 0, lMax = 0;
  for (const x of likes) {
    for (const name of x.genres || []) {
      const v = (g.get(name) || 0) + x.weight;
      g.set(name, v); gMax = Math.max(gMax, Math.abs(v));
    }
    if (x.lang) {
      const v = (l.get(x.lang) || 0) + x.weight;
      l.set(x.lang, v); lMax = Math.max(lMax, Math.abs(v));
    }
  }
  return {
    genre: (name) => (gMax ? (g.get(name) || 0) / gMax : 0),
    lang: (code) => (lMax ? (l.get(code) || 0) / lMax : 0),
  };
}

// How much one viewer would like a candidate.
function affinity(c, v) {
  const gs = c.genres || [];
  const genre = gs.length ? gs.reduce((a, g) => a + v.taste.genre(g), 0) / gs.length : 0;
  return 0.8 * genre + 0.3 * v.taste.lang(c.lang) + (v.picks.has(String(c.id)) ? 0.6 : 0);
}

// Suits everyone: the least keen viewer counts as much as the average.
function groupScore(c, viewers) {
  const a = viewers.map((v) => affinity(c, v));
  const mean = a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const min = a.length ? Math.min(...a) : 0;
  const rating = ((c.rating || 6) - 6) / 3;
  const known = Math.min(1, Math.log10((c.votes || 0) + 1) / 4);
  return 0.5 * min + 0.5 * mean + 0.7 * rating + 0.4 * known;
}

// candidates: [{ id, genres, lang, rating, votes }]; viewers: [{ taste, picks: Set<string> }].
// exclude: ids already shown. Three at a time, different lead genres when
// possible. wrapped = everything had been shown, so it started over.
function pickThree({ candidates, viewers, exclude = new Set(), rng = Math.random, n = 3 }) {
  let pool = candidates.filter((c) => !exclude.has(String(c.id)));
  let wrapped = false;
  if (pool.length < n && exclude.size) { pool = candidates; wrapped = true; }
  const ranked = pool.map((c) => ({ c, s: groupScore(c, viewers) + rng() * 0.35 })).sort((a, b) => b.s - a.s);
  const out = [];
  const genres = new Set();
  for (const { c } of ranked) {
    const lead = (c.genres || [])[0] || "";
    if (lead && genres.has(lead)) continue;
    genres.add(lead);
    out.push(c);
    if (out.length === n) break;
  }
  for (const { c } of ranked) {
    if (out.length === n) break;
    if (!out.includes(c)) out.push(c);
  }
  return { picks: out, wrapped };
}

module.exports = { tasteOf, affinity, groupScore, pickThree };
