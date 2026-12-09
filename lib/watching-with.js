"use strict";
// "Watching with" (docs/DISCOVER.md): pure ranking for several viewers. The
// caller gates the candidates (certs, watched) and gathers each viewer's taste.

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

module.exports = { tasteOf, affinity, groupScore };
