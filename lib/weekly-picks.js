"use strict";
// Weekly picks, themed shelves, "New for you" and "Hidden gems"
// (docs/WEEKLY_PICKS.md). Pure logic: storage, timers, catalog access and the
// model call live in server.js / lib/ai.js.

const DAY_MS = 86400e3;
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const PICKS_SHOWN = 8;
const PICKS_KEPT = 16;        // spares replace picks watched during the week
const SHELF_MIN = 6;
const SHELF_MAX_ITEMS = 20;
const SHELVES_MAX = 5;
const PUSH_WINDOW_MS = 5 * 3600e3;
const REFRESH_COOLDOWN_MS = 24 * 3600e3;
const REFRESH_PER_WEEK = 2;
const BACKOFF_MS = [3600e3, 4 * 3600e3, 12 * 3600e3, DAY_MS];
const MIN_SIGNAL = 3;

// WEEKLY_PICKS_DAY ("fri" / "Friday") + WEEKLY_PICKS_TIME ("17:00").
function parseSchedule(day, time) {
  const d = DAYS.indexOf(String(day || "").trim().slice(0, 3).toLowerCase());
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time || "").trim());
  const h = m ? Number(m[1]) : NaN, min = m ? Number(m[2]) : NaN;
  const ok = h >= 0 && h < 24 && min >= 0 && min < 60;
  return { dow: d >= 0 ? d : 5, hour: ok ? h : 17, minute: ok ? min : 0 };
}

// The latest scheduled slot at or before now, from wall-clock parts in the
// household time zone ({ y, m, d, hour, minute, dow }).
// -> { key: "YYYY-MM-DD", ageMs, nextKey }
function currentSlot(z, schedule) {
  const nowMin = z.hour * 60 + z.minute;
  const atMin = schedule.hour * 60 + schedule.minute;
  let back = (z.dow - schedule.dow + 7) % 7;
  if (back === 0 && nowMin < atMin) back = 7;
  const day = Date.UTC(z.y, z.m - 1, z.d) - back * DAY_MS;
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  return { key: iso(day), nextKey: iso(day + 7 * DAY_MS), ageMs: back * DAY_MS + (nowMin - atMin) * 60e3 };
}

const backoffMs = (fails) => BACKOFF_MS[Math.min(Math.max(fails, 1), BACKOFF_MS.length) - 1];

// May this profile ask for a new set now?
function refreshState(entry, slotKey, now = Date.now()) {
  const m = entry?.manual;
  if (!m) return { allowed: true, retryAt: null };
  if (now - (m.lastAt || 0) < REFRESH_COOLDOWN_MS) return { allowed: false, retryAt: m.lastAt + REFRESH_COOLDOWN_MS };
  if (m.slot === slotKey && (m.count || 0) >= REFRESH_PER_WEEK) return { allowed: false, retryAt: null };
  return { allowed: true, retryAt: null };
}

function noteRefresh(entry, slotKey, now = Date.now()) {
  const m = entry.manual?.slot === slotKey ? entry.manual : { slot: slotKey, count: 0 };
  entry.manual = { slot: slotKey, count: (m.count || 0) + 1, lastAt: now };
}

// ── Refs: movie and series ids overlap, so the model sees m<id> / s<id> ─────
const refOf = (mode, id) => `${mode === "series" ? "s" : "m"}${id}`;
const parseRef = (ref) => {
  const m = /^([ms])(\d{1,17})$/.exec(String(ref || ""));
  return m ? { mode: m[1] === "s" ? "series" : "movie", id: Number(m[2]) } : null;
};

const clean = (s, max) => String(s || "").replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).replace(/[\s.]+$/, "");

// A shelf named for a genre ("Prestige war thrillers") holds titles of that genre: the
// model pads a themed shelf with whatever is left in the pool (a Pixar film in a war shelf).
// Words in the name -> the TMDB genres (movie and TV spellings) any of which qualifies.
const SHELF_WORDS = [
  [/\b(crime|heists?|capers?|gangsters?|mafia|noir|cops?|heist)\b/, ["Crime"]],
  [/\b(detectives?|procedurals?|whodunits?|murders?|mysteries|mystery|investigations?)\b/, ["Mystery", "Crime"]],
  [/\b(thrillers?|suspense|nail-?biters?)\b/, ["Thriller"]],
  [/\b(wars?|military|battles?|soldiers?)\b/, ["War", "War & Politics"]],
  [/\b(politic\w*|spy|spies|espionage)\b/, ["War & Politics", "Thriller"]],
  [/\b(horror|scary|haunted|chilling)\b/, ["Horror"]],
  [/\b(comed(y|ies)|funny|sitcoms?|laughs?)\b/, ["Comedy"]],
  [/\b(romance|romantic|romcoms?|love)\b/, ["Romance"]],
  [/\b(sci-?fi|science fiction|space|futur\w*|dystopi\w*)\b/, ["Science Fiction", "Sci-Fi & Fantasy"]],
  [/\b(fantasy|magic\w*)\b/, ["Fantasy", "Sci-Fi & Fantasy"]],
  [/\b(animation|animated|anime|cartoons?)\b/, ["Animation"]],
  [/\b(documentar\w*|true stor\w*|real life)\b/, ["Documentary", "History"]],
  [/\b(family|kids)\b/, ["Family", "Kids"]],
  [/\b(westerns?)\b/, ["Western"]],
  [/\b(histor\w*|biograph\w*|biopics?|period)\b/, ["History"]],
  [/\b(action|adventure)\b/, ["Action", "Adventure", "Action & Adventure"]],
];
function shelfGenres(title) {
  const t = String(title || "").toLowerCase();
  const out = new Set();
  for (const [re, genres] of SHELF_WORDS) if (re.test(t)) genres.forEach((g) => out.add(g));
  return out;
}
// No genre in the name, or no genres known for the title (older candidate lists): nothing to check.
const fitsShelf = (wanted, genres) => !wanted.size || !Array.isArray(genres) || genres.some((g) => wanted.has(g));

// Model output against what it was shown. candidates: Map ref -> info,
// signal: Map ref -> { name, liked }. Unknown ids are dropped.
// -> { picks: [{mode, id, reason}], shelves: [{title, mode, ids}] }
function validateSet(raw, candidates, signal) {
  const picks = [];
  const seen = new Set();
  const anchorUses = new Map();
  for (const p of Array.isArray(raw?.picks) ? raw.picks : []) {
    const ref = String(p?.id || "");
    if (!candidates.has(ref) || seen.has(ref) || picks.length >= PICKS_KEPT) continue;
    seen.add(ref);
    const because = signal.get(String(p?.because || ""));
    // A reason is only trusted when it cites something the viewer really
    // liked / finished; otherwise the caller's own grounded line is used.
    let reason = because ? clean(p?.reason, 90) || `Because you ${because.liked ? "liked" : "finished"} ${because.name}` : "";
    // One loved title is not the reason for every pick: past two uses the grounded line stands in.
    if (because) {
      const n = (anchorUses.get(because.name) || 0) + 1;
      anchorUses.set(because.name, n);
      if (n > 2 && candidates.get(ref).fallbackReason) reason = "";
    }
    picks.push({ ...parseRef(ref), reason: reason || candidates.get(ref).fallbackReason || "" });
  }
  const shown = new Set(picks.slice(0, PICKS_SHOWN).map((p) => refOf(p.mode, p.id)));
  const used = new Set(shown);
  const titles = new Set();
  const shelves = [];
  for (const s of Array.isArray(raw?.shelves) ? raw.shelves : []) {
    const title = clean(s?.title, 40);
    if (!title || titles.has(title.toLowerCase()) || shelves.length >= SHELVES_MAX) continue;
    const wanted = shelfGenres(title);
    const refs = [...new Set((Array.isArray(s?.ids) ? s.ids : []).map(String))].filter((r) => candidates.has(r) && !used.has(r)
      && fitsShelf(wanted, candidates.get(r)?.genres));
    // One shelf, one kind: the majority wins.
    const series = refs.filter((r) => r[0] === "s");
    const kept = (series.length * 2 > refs.length ? series : refs.filter((r) => r[0] === "m")).slice(0, SHELF_MAX_ITEMS);
    if (kept.length < SHELF_MIN) continue;
    titles.add(title.toLowerCase());
    kept.forEach((r) => used.add(r));
    shelves.push({ title, mode: parseRef(kept[0]).mode, ids: kept.map((r) => parseRef(r).id) });
  }
  return { picks, shelves };
}

// ── Taste ───────────────────────────────────────────────────────────────────
const bump = (map, k, w) => { if (k) map.set(k, (map.get(k) || 0) + w); };

// items: [{ name, liked, lang, genres, directors, cast }], newest first.
function tasteOf(items) {
  const lang = new Map(), genre = new Map();
  let total = 0;
  for (const it of items) {
    const w = it.liked ? 2 : 1;
    total += w;
    bump(lang, it.lang, w);
    for (const g of it.genres || []) bump(genre, g, w);
  }
  const facts = items.map((it) => ({ ...it, directors: names(it.directors, 2), cast: names(it.cast, 3) }));
  return { items: facts, total, lang, genre };
}

const nameOf = (p) => (typeof p === "string" ? p : p?.name) || "";
const names = (list, n) => (list || []).slice(0, n).map(nameOf).filter(Boolean);
const LANG_NAMES = {
  en: "English", hi: "Hindi", pa: "Punjabi", ta: "Tamil", te: "Telugu", ml: "Malayalam", kn: "Kannada", mr: "Marathi",
  bn: "Bengali", gu: "Gujarati", ur: "Urdu", ar: "Arabic", he: "Hebrew", ko: "Korean", ja: "Japanese", zh: "Chinese",
  cn: "Cantonese", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese", ru: "Russian",
  tr: "Turkish", da: "Danish", sv: "Swedish", no: "Norwegian", th: "Thai", id: "Indonesian", fa: "Persian",
};
const langName = (code) => LANG_NAMES[code] || "";

// How well a title fits a taste, with the one line that says why. t = { lang,
// genres, directors, cast }. -> { score, reason } (reason null = no real tie).
function affinity(taste, t) {
  if (!taste.total) return { score: 0, reason: null };
  const langShare = (taste.lang.get(t.lang) || 0) / taste.total;
  const genreShares = (t.genres || []).map((g) => [g, (taste.genre.get(g) || 0) / taste.total]).sort((a, b) => b[1] - a[1]);
  const genreScore = genreShares.slice(0, 2).reduce((n, g) => n + g[1], 0);
  let score = langShare * 3 + genreScore * 2;

  const dirs = new Set(names(t.directors, 2));
  const cast = new Set(names(t.cast, 3));
  // Every title the viewer liked or finished that this one follows from, best tie first,
  // so a caller can spread the anchors over a rail (anchorOf).
  const anchors = [];
  let byDirector = null, byCast = null, alike = null;
  for (const it of taste.items) {
    const did = it.liked ? "liked" : "finished";
    if (it.directors.some((n) => dirs.has(n))) { anchors.push({ rank: 0, name: it.name, text: `From the director of ${it.name}` }); byDirector ||= true; }
    const actor = it.cast.find((n) => cast.has(n));
    if (actor) { anchors.push({ rank: 1, name: it.name, text: `${actor} again, as in ${it.name}` }); byCast ||= true; }
    if (it.lang === t.lang && (it.genres || []).filter((g) => (t.genres || []).includes(g)).length >= 2) {
      anchors.push({ rank: 2, name: it.name, text: `Like ${it.name}, which you ${did}` }); alike ||= true;
    }
  }
  if (byDirector) score += 2;
  if (byCast) score += 1.5;
  if (alike) score += 1;
  anchors.sort((a, b) => a.rank - b.rank);
  anchors.length = Math.min(anchors.length, 6);
  let reason = anchors[0]?.text || null;
  const top = genreShares[0];
  if (!reason && langShare >= 0.2 && top && top[1] >= 0.2) {
    reason = `${langName(t.lang) ? `${langName(t.lang)} ` : ""}${top[0].toLowerCase()}, your kind of thing`;
  }
  return { score, reason: reason ? reason.slice(0, 90) : null, anchors };
}

// Rotate the anchors over a ranked list: each pick names the tie whose title has been
// named least so far (best tie wins a tie), so one liked title is not every reason.
// Mutates entries ({ reason, anchors }).
function spreadAnchors(entries) {
  const used = new Map();
  for (const e of entries) {
    const list = e.anchors || [];
    if (!list.length) continue;
    const pick = list.reduce((best, a) => ((used.get(a.name) || 0) < (used.get(best.name) || 0) ? a : best), list[0]);
    used.set(pick.name, (used.get(pick.name) || 0) + 1);
    e.reason = pick.text.slice(0, 90);
  }
  return entries;
}

// ── Hidden gems ─────────────────────────────────────────────────────────────
// Rated highly by enough people, but not a title everybody already knows.
const GEM_MIN_RATING = 7.2;
const GEM_MAX_VOTES = 6000;
const GEM_MIN_VOTES = { en: 300, hi: 40, pa: 10, ta: 40, te: 40, ml: 30, kn: 20 };
function isGem(t) {
  const votes = t?.vote_count || 0;
  return (t?.rating || 0) >= GEM_MIN_RATING && (t.rating || 0) <= 9.3 && votes >= (GEM_MIN_VOTES[t.original_language] ?? 100) && votes <= GEM_MAX_VOTES;
}

// This week's gems: seeded by the week, one language after another.
// list: [{ lang, ... }]; rng: seeded () => [0,1); favoured: languages to lead.
function rotateGems(list, rng, cap = 40, favoured = ["en", "hi", "pa"]) {
  const byLang = new Map();
  for (const it of list) {
    if (!byLang.has(it.lang)) byLang.set(it.lang, []);
    byLang.get(it.lang).push(it);
  }
  for (const arr of byLang.values()) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }
  const order = [
    ...favoured.filter((l) => byLang.has(l)),
    ...[...byLang.keys()].filter((l) => !favoured.includes(l)).sort((a, b) => byLang.get(b).length - byLang.get(a).length),
  ];
  const out = [];
  for (let round = 0; out.length < cap; round++) {
    let moved = false;
    for (const [i, l] of order.entries()) {
      // The favoured languages get a seat every round, the rest every third.
      if (!favoured.includes(l) && (round + i) % 3 !== 0) continue;
      const it = byLang.get(l)[favoured.includes(l) ? round : Math.floor(round / 3)];
      if (it && out.length < cap) { out.push(it); moved = true; }
    }
    if (!moved && round > 3 * list.length) break;
  }
  return out;
}

// ── First seen (series have no "added" date in the panel) ───────────────────
// store: { seeded, ids: { id: ms } }. The first pass dates everything 0.
function noteFirstSeen(store, ids, now = Date.now()) {
  let changed = false;
  const first = !store.seeded;
  const known = Object.keys(store.ids).length;
  const fresh = [];
  for (const id of ids) if (store.ids[id] === undefined) fresh.push(id);
  // A big jump is a re-numbered or newly added section, not a day's arrivals.
  const bulk = first || fresh.length > Math.max(200, known * 0.1);
  for (const id of fresh) { store.ids[id] = bulk ? 0 : now; changed = true; }
  if (first && fresh.length) store.seeded = true;
  return changed;
}

// Weekly-picks push: HA companion payload parts. picks: [{ name, link }].
function pushText(picks, nick) {
  const list = picks.slice(0, 3).map((p) => p.name).join(", ");
  const more = picks.length > 3 ? ` and ${picks.length - 3} more` : "";
  return {
    title: nick ? `This week's picks for ${nick}` : "This week's picks",
    message: `${list}${more}`.slice(0, 220),
    link: picks.find((p) => p.link)?.link || "",
    actions: picks.filter((p) => p.link).slice(0, 3).map((p) => ({ action: "URI", title: p.name.slice(0, 30), uri: p.link })),
  };
}

module.exports = {
  shelfGenres, fitsShelf,
  PICKS_SHOWN, PICKS_KEPT, SHELF_MIN, SHELVES_MAX, PUSH_WINDOW_MS, REFRESH_COOLDOWN_MS, REFRESH_PER_WEEK, MIN_SIGNAL,
  parseSchedule, currentSlot, backoffMs, refreshState, noteRefresh, refOf, parseRef, validateSet,
  tasteOf, affinity, spreadAnchors, langName, isGem, rotateGems, noteFirstSeen, pushText,
};
