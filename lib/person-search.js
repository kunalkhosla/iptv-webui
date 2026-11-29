"use strict";
// Person search over the cached TMDB credits (docs/PERSON_SEARCH.md).
//
// Every matched title's tmdb-cache entry carries its top-billed cast
// ({name, profile_path}) and directors. buildPersonIndex folds those into one
// record per person (keyed by normalized name) with the catalog titles they
// appear in; matchPeople ranks people against a typed query with prefix and
// small-typo tolerance ("sandra bull", "bullock", "tom han", "sandra bulock").
// Pure: no TMDB calls, no server state.

// Lowercase, accents folded ("Penélope" -> "penelope"), non-alphanumerics to
// single spaces.
function normalizeName(s) {
  return String(s || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Incremental builder so the server can fold ~90k cache entries in chunks
// without blocking the event loop: add(entry) per title, then finish() (a
// generator: the caller steps it and yields between steps).
// Compact on purpose (one index per account stays resident): titles are
// stored once and people keep integer refs into that list.
function personIndexBuilder() {
  const byKey = new Map();
  const titles = []; // { mode, id, tmdbId }
  const norm = new Map(); // raw name -> normalized (cast names repeat a lot)
  const keyOf = (name) => {
    let k = norm.get(name);
    if (k === undefined) { k = normalizeName(name); norm.set(name, k); }
    return k;
  };
  const addPerson = (name, profilePath, ti) => {
    const key = keyOf(name);
    if (!key) return;
    let p = byKey.get(key);
    if (!p) {
      p = { name: String(name).trim(), key, tokens: key.split(" "), profile: null, refs: [] };
      byKey.set(key, p);
    }
    if (!p.profile && profilePath) p.profile = profilePath;
    // One title is added at a time, so a repeat (cast + director) is the last ref.
    if (p.refs[p.refs.length - 1] !== ti) p.refs.push(ti);
  };
  return {
    // entry: { mode, id, t } (t = a tmdb-cache entry)
    add({ mode, id, t }) {
      if (!t || t.source === "no-match") return;
      const ti = titles.length;
      titles.push({ mode, id, tmdbId: t.tmdb_id || null });
      if (Array.isArray(t.cast)) for (const c of t.cast) if (c && c.name) addPerson(c.name, c.profile_path || null, ti);
      if (Array.isArray(t.directors)) for (const d of t.directors) if (d) addPerson(d, null, ti);
    },
    *finish(step = 20000) {
      const people = [];
      const tokenIndex = new Map(); // name token -> person indexes
      for (const p of byKey.values()) {
        const i = people.length;
        people.push(p);
        for (let j = 0; j < p.tokens.length; j++) {
          const tok = p.tokens[j];
          if (p.tokens.indexOf(tok) !== j) continue; // "Shah Rukh Shah": once
          const arr = tokenIndex.get(tok);
          if (arr) arr.push(i); else tokenIndex.set(tok, [i]);
        }
        if (i % step === step - 1) yield;
      }
      byKey.clear();
      norm.clear();
      // Distinct name tokens by first letter: prefix and typo matches are
      // only looked for among tokens sharing the query token's first letter.
      const byFirst = new Map();
      for (const tok of tokenIndex.keys()) {
        const arr = byFirst.get(tok[0]);
        if (arr) arr.push(tok); else byFirst.set(tok[0], [tok]);
      }
      return { people, titles, tokenIndex, byFirst, cache: new Map() };
    },
  };
}

function buildPersonIndex(entries) {
  const b = personIndexBuilder();
  for (const e of entries) b.add(e);
  const it = b.finish();
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}

// The catalog titles of a person: [{ mode, id, tmdbId }].
const personTitles = (index, person) => person.refs.map((ti) => index.titles[ti]);

// People a viewer may see, in the shape clients render ({ name, profile_path }):
// those with at least one title `resolve(title)` accepts (the server checks the
// title still exists, is the same TMDB title, and passes the viewer's gates).
function visiblePeople(index, matches, resolve) {
  const out = [];
  for (const m of matches) {
    if (m.person.refs.some((ti) => resolve(index.titles[ti]))) out.push(m);
  }
  return out;
}

// Optimal string alignment distance, bailing out once it exceeds max.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const n = b.length;
  let prev2 = null;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[n];
}

const EXACT = 3, PREFIX = 2, TYPO = 1.5, TYPO_PREFIX = 1;

// How well one query token matches one name token (0 = no match).
// last: the query's final token (the one still being typed), which may be a
// short prefix; earlier tokens need 3+ letters to count as a prefix.
function tokenQuality(q, w, last) {
  if (q === w) return EXACT;
  if (w.startsWith(q) && (q.length >= 3 || (last && q.length >= 1))) return PREFIX;
  if (q.length >= 4) {
    const max = q.length >= 7 ? 2 : 1;
    if (editDistance(q, w, max) <= max) return TYPO;
    // A typo in a name still being typed ("bulo" for "bullock").
    if (last && q.length >= 5 && w.length > q.length && editDistance(q, w.slice(0, q.length), 1) <= 1) return TYPO_PREFIX;
  }
  return 0;
}

// Best one-to-one assignment of query tokens to a person's name tokens
// (both lists are tiny, so exhaustive). Returns { score, qual[], inOrder }
// or null when some query token matches nothing.
function scorePerson(qTokens, nameTokens) {
  const k = qTokens.length;
  const quals = qTokens.map((q, i) => nameTokens.map((w) => tokenQuality(q, w, i === k - 1)));
  let best = null;
  const used = new Array(nameTokens.length).fill(false);
  const pick = [];
  const walk = (i, sum) => {
    if (i === k) {
      let inOrder = true;
      for (let j = 1; j < pick.length; j++) if (pick[j] < pick[j - 1]) inOrder = false;
      const score = sum + (inOrder && k > 1 ? 0.5 : 0);
      if (!best || score > best.score) best = { score, qual: pick.map((w, qi) => quals[qi][w]), at: [...pick], inOrder };
      return;
    }
    for (let w = 0; w < nameTokens.length; w++) {
      if (used[w] || !quals[i][w]) continue;
      used[w] = true; pick.push(w);
      walk(i + 1, sum + quals[i][w]);
      used[w] = false; pick.pop();
    }
  };
  walk(0, 0);
  return best;
}

// Rank people against a query. Returns [{ person, score, strong, fullName }]
// best first (score, then number of catalog titles). `fullName` = every name
// word typed exactly. `strong` = good enough to fold the person's titles into
// the title results; only the best match can be strong:
//  - several words: each matched (no typing-typo), averaging at least a
//    prefix, the last word 3+ letters, and the person has 5+ titles (10+ when
//    a word is misspelt) — "sandra bull", "tom han", "sandra bulock"; not an
//    obscure namesake of a title ("Jack Ryan", 2 titles; "Harry Porter").
//  - one word: an exact name word of a person with 5+ titles and at least
//    twice the titles of every other match (near-miss spellings count a
//    third) — "bullock", "ranveer"; not "smith" / "tom" (several big names),
//    "devgan" (Ajay Devgn outweighs Anita Devgan) or "bull" (a fragment).
// Results are cached per index (a TV search asks four endpoints per query).
const MATCH_CACHE_MAX = 300;
function matchPeople(index, query, { limit = 10 } = {}) {
  if (!index || !index.people.length) return [];
  const nq = normalizeName(query);
  const ck = `${limit}|${nq}`;
  if (index.cache) {
    const hit = index.cache.get(ck);
    if (hit) { index.cache.delete(ck); index.cache.set(ck, hit); return hit; }
  }
  const out = matchPeopleUncached(index, nq, limit);
  if (index.cache) {
    index.cache.set(ck, out);
    if (index.cache.size > MATCH_CACHE_MAX) index.cache.delete(index.cache.keys().next().value);
  }
  return out;
}

function matchPeopleUncached(index, nq, limit) {
  const qTokens = nq.split(" ").filter(Boolean);
  if (!qTokens.length || qTokens.length > 4) return [];
  if (qTokens.join("").length < 3) return [];
  const k = qTokens.length;
  // Candidates via the most selective query token's matching name tokens.
  let candidates = null;
  for (let i = 0; i < k; i++) {
    const q = qTokens[i];
    const set = new Set();
    for (const w of index.byFirst.get(q[0]) || []) {
      if (!tokenQuality(q, w, i === k - 1)) continue;
      for (const pi of index.tokenIndex.get(w)) set.add(pi);
    }
    if (!set.size) return [];
    if (!candidates || set.size < candidates.size) candidates = set;
  }
  const out = [];
  for (const pi of candidates) {
    const person = index.people[pi];
    const m = scorePerson(qTokens, person.tokens);
    if (!m) continue;
    let score = m.score;
    const fullName = k === person.tokens.length && m.qual.every((q) => q === EXACT);
    if (k === 1) {
      // A lone word is a weak signal: an exact word, a 3+ letter prefix, or a
      // whole-word typo of a well-known person ("bulock" -> Sandra Bullock,
      // but "matrix" does not list Lori Mattix). Ranked by quality, then titles.
      if (m.qual[0] === TYPO_PREFIX) continue;
      if (m.qual[0] === TYPO && person.refs.length < 10) continue;
    } else if (fullName) {
      score += 1; // an exact full-name match ranks above any partial one
    }
    out.push({ person, score, qual: m.qual, strong: false, fullName });
  }
  out.sort((a, b) => (b.score - a.score) || (b.person.refs.length - a.person.refs.length) || a.person.key.localeCompare(b.person.key));
  const top = out[0];
  if (top) {
    const n = top.person.refs.length;
    if (k > 1) {
      const sum = top.qual.reduce((a, b) => a + b, 0);
      const typo = top.qual.some((q) => q < PREFIX);
      top.strong = sum >= k * PREFIX && qTokens[k - 1].length >= 3 && top.qual.every((q) => q >= TYPO)
        && n >= (typo ? 10 : 5);
    } else {
      const rival = out.slice(1).reduce((mx, o) => Math.max(mx, o.qual[0] === EXACT ? o.person.refs.length : o.person.refs.length / 3), 0);
      top.strong = top.qual[0] === EXACT && n >= 5 && n >= 2 * rival;
    }
  }
  return out.slice(0, limit).map(({ qual, ...rest }) => rest);
}

module.exports = { normalizeName, personIndexBuilder, buildPersonIndex, personTitles, visiblePeople, matchPeople, editDistance, tokenQuality };
