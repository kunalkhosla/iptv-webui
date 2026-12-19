"use strict";
// What a profile's explicit taste looks like in numbers (For You, docs/DISCOVER.md):
// language and genre shares over ALL its thumbs-up, a skew away from what it
// thumbed down, and a fit score the candidate pool is ranked by. Pure logic; the
// server turns state + TMDB data into the item lists.

const bump = (map, k, w) => { if (k) map.set(k, (map.get(k) || 0) + w); };

// likes / downs / played: [{ lang, genres }]. A thumbs-up weighs 1, something
// finished 0.5 (a watch is a weaker statement than a thumb).
function buildStats({ likes = [], downs = [], played = [] } = {}) {
  const lang = new Map(), genre = new Map(), downGenre = new Map(), downLang = new Map();
  let total = 0;
  const add = (it, w) => {
    total += w;
    bump(lang, it.lang, w);
    for (const g of it.genres || []) bump(genre, g, w);
  };
  for (const it of likes) add(it, 1);
  for (const it of played) add(it, 0.5);
  for (const it of downs) {
    bump(downLang, it.lang, 1);
    for (const g of it.genres || []) bump(downGenre, g, 1);
  }
  return { total, lang, genre, downs: downs.length, downGenre, downLang };
}

// A genre the viewer keeps thumbing down and rarely up: at least 3 thumbs-down,
// a third of all of them, and a bigger share of the downs than of the likes.
function avoidedGenres(st) {
  const out = new Set();
  if (st.downs < 3) return out;
  for (const [g, n] of st.downGenre) {
    const downShare = n / st.downs;
    const likeShare = (st.genre.get(g) || 0) / (st.total || 1);
    if (n >= 3 && downShare >= 0.33 && downShare > likeShare * 1.5) out.add(g);
  }
  return out;
}

const share = (map, k, total) => (map.get(k) || 0) / (total || 1);

// How well a title (t = { lang, genres, rating, votes }) fits: language share,
// the two best genre shares, a nudge for quality, and a drop for an avoided
// genre. Higher is better; not a probability.
function fitScore(st, t, avoided = avoidedGenres(st)) {
  if (!st.total) return 0;
  const shares = (t.genres || []).map((g) => share(st.genre, g, st.total)).sort((a, b) => b - a);
  let score = share(st.lang, t.lang, st.total) * 3 + shares.slice(0, 2).reduce((n, x) => n + x, 0);
  score += (t.rating || 0) / 20 + Math.log10(1 + (t.votes || 0)) / 12;
  if ((t.genres || []).some((g) => avoided.has(g))) score -= 1;
  return score;
}

// Pick up to `cap` rows ({ lang, fit, ... }) so each language the viewer really
// watches gets seats in proportion to its share (a language holding >= 8% of the
// taste is guaranteed ~80% of its share), then the best remaining by fit. Rows
// must arrive best-fit first; returns them in that order.
function pickByLanguage(rows, st, cap, minShare = 0.08) {
  const chosen = new Set();
  const total = st.total || 0;
  if (total) {
    for (const [l, n] of st.lang) {
      const s = n / total;
      if (s < minShare) continue;
      const seats = Math.floor(cap * s * 0.8);
      let got = 0;
      for (const r of rows) {
        if (got >= seats) break;
        if (r.lang === l) { chosen.add(r); got++; }
      }
    }
  }
  for (const r of rows) {
    if (chosen.size >= cap) break;
    chosen.add(r);
  }
  return rows.filter((r) => chosen.has(r));
}

const LANG_NAMES = {
  en: "English", hi: "Hindi", pa: "Punjabi", ta: "Tamil", te: "Telugu", ml: "Malayalam", kn: "Kannada", mr: "Marathi",
  bn: "Bengali", gu: "Gujarati", ur: "Urdu", ar: "Arabic", he: "Hebrew", ko: "Korean", ja: "Japanese", zh: "Chinese",
  es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese", ru: "Russian", tr: "Turkish",
};

// One compact line for the model: the whole picture of the taste, because the
// history list it sees is capped.
function describe(st, nLikes) {
  if (!st.total) return "";
  const top = (map, n, min) => [...map.entries()].filter(([, v]) => v / st.total >= min).sort((a, b) => b[1] - a[1]).slice(0, n);
  const langs = top(st.lang, 4, 0.04).map(([l, v]) => `${LANG_NAMES[l] || l} ${Math.round((v / st.total) * 100)}%`);
  const genres = top(st.genre, 6, 0.1).map(([g, v]) => `${g} ${Math.round((v / st.total) * 100)}%`);
  const avoid = [...avoidedGenres(st)];
  const parts = [`Overall taste, from ${nLikes} thumbs-up and finished titles: languages ${langs.join(", ") || "n/a"}; genres ${genres.join(", ") || "n/a"}.`];
  if (avoid.length) parts.push(`Keeps thumbing down: ${avoid.join(", ")}.`);
  return parts.join(" ");
}

// Newest `recent` of an oldest-first list, then up to `spread` more taken evenly
// from the rest, so a long history still shows its range. Lists are ids.
function recentThenSpread(list, recent = 20, spread = 10) {
  const seen = new Set();
  const newest = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const k = String(list[i]);
    if (seen.has(k)) continue;
    seen.add(k);
    newest.push(list[i]);
  }
  const head = newest.slice(0, recent);
  const rest = newest.slice(recent);
  if (!rest.length || spread <= 0) return head;
  const step = rest.length / Math.min(spread, rest.length);
  const picked = [];
  for (let i = 0; i < Math.min(spread, rest.length); i++) picked.push(rest[Math.floor(i * step)]);
  return [...head, ...picked];
}

module.exports = { buildStats, avoidedGenres, fitScore, pickByLanguage, describe, recentThenSpread, LANG_NAMES };
