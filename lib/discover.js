// Discovery features (docs/DISCOVER.md): AI picks in Search, Swipe to teach,
// "Worth it?" and the Surprise trailer reel. Pure logic only; the routes are in
// lib/discover-routes.js and the model calls in lib/ai.js.
"use strict";

const { GENRE_ALIASES, KNOWN_GENRES, parseQuery } = require("./query-facets");

const FAMILY_CERTS = new Set(["G", "PG", "TV-Y", "TV-Y7", "TV-G", "TV-PG"]);
const MAX_TURNS = 6;
const MAX_TURN_CHARS = 200;

// ── Text ────────────────────────────────────────────────────────────────────

// Model text on one line: no links, markdown, emoji or newlines.
function plainLine(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/[*_`#<>|]+/g, "")
    .replace(/[\p{Extended_Pictographic}️]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

// For short labels: cut at a word, with an ellipsis.
function sanitizeLine(value, max = 160) {
  let s = plainLine(value);
  if (s.length > max) {
    s = s.slice(0, max - 1);
    const sp = s.lastIndexOf(" ");
    s = `${(sp > max * 0.6 ? s.slice(0, sp) : s).replace(/[,;:.\-\s]+$/, "")}…`;
  }
  return s;
}

// A full stop that does not end a sentence: "Dr.", "e.g.", an initial.
const NOT_AN_END = /(?:\b(?:mr|mrs|ms|dr|st|jr|sr|vs|prof|lt|sgt|col|gen|capt|mt|no|vol|pt|ep|inc|al|e\.g|i\.e)|(?<![\p{L}\p{N}'\u2019])\p{L})\.$/iu;

// Prose a viewer reads: as many whole sentences as fit in `max`, never a part
// of one. "" when even the first is too long.
function wholeSentences(value, max) {
  const s = plainLine(value);
  if (s.length <= max) return s;
  let end = 0;
  for (const m of s.matchAll(/[.!?\u2026]+["'\u201d\u2019)\]]*(?=\s+["'\u201c\u2018(]?[\p{Lu}\p{N}])/gu)) {
    const stop = m.index + m[0].length;
    if (stop > max) break;
    if (!NOT_AN_END.test(s.slice(0, m.index + 1))) end = stop;
  }
  return s.slice(0, end);
}

function normTitle(value) {
  return String(value || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(?:the|a|an) /, "");
}

function cleanTurns(turns) {
  if (!Array.isArray(turns)) return [];
  return turns
    .filter((t) => typeof t === "string")
    .map((t) => t.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TURN_CHARS))
    .filter(Boolean)
    .slice(-MAX_TURNS);
}

// ── Ask: what the words mean ────────────────────────────────────────────────

const MOODS = {
  tense: ["Thriller", "Crime", "Mystery"], gripping: ["Thriller", "Crime"], suspenseful: ["Thriller", "Mystery"],
  edgy: ["Thriller"], twisty: ["Mystery", "Thriller"],
  light: ["Comedy"], lighter: ["Comedy"], uplifting: ["Comedy", "Family"], cozy: ["Comedy", "Family"],
  feelgood: ["Comedy", "Family"], laugh: ["Comedy"], hilarious: ["Comedy"],
  romantic: ["Romance"], spooky: ["Horror"], epic: ["Adventure", "History"], spy: ["Thriller", "Action"],
  heist: ["Crime", "Thriller"], courtroom: ["Drama", "Crime"], sports: ["Drama"], inspiring: ["Drama", "History"],
};
const LANG_NAMES = {
  hi: "Hindi", en: "English", ta: "Tamil", te: "Telugu", kn: "Kannada", ml: "Malayalam", mr: "Marathi",
  gu: "Gujarati", pa: "Punjabi", bn: "Bengali", ur: "Urdu", ar: "Arabic", es: "Spanish", fr: "French",
  de: "German", it: "Italian", pt: "Portuguese", ja: "Japanese", ko: "Korean", zh: "Chinese",
  ru: "Russian", tr: "Turkish", he: "Hebrew",
};
const EXTRA_LANG_WORDS = { bollywood: "hi", hollywood: "en", hebrew: "he", israeli: "he", korean: "ko" };
const DARK_WORDS = new Set(["grim", "dark", "depressing", "heavy", "bleak", "disturbing", "intense", "sad", "violent", "violence", "gory", "gore", "bloody", "scary"]);
const FILLER = new Set(("something anything some any a an the and or but with for of to in on at is it i we me my us our want wanna would like " +
  "watch watching see seeing show shows movie movies film films series tv good great best nice really very too so not no more less than " +
  "tonight now please can you find give suggest recommend that this these those one ones not kind sort bit little under over about " +
  "hour hours hr hrs minute minutes min mins long short shorter new newer recent latest old older classic classics kids kid children family " +
  "else others other another instead also only just from after before since similar style mood feel feeling feels night together everyone everybody whole make even way").split(" "));
const NUM_WORDS = { an: 1, one: 1, two: 2, three: 3, a: 1 };

// Own keys only: the words are the viewer's ("constructor").
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
function genreOf(word) {
  return own(GENRE_ALIASES, word) || KNOWN_GENRES.find((g) => g.toLowerCase() === word) || null;
}

function minutesOf(num, unit) {
  const n = own(NUM_WORDS, num) ?? Number(num);
  if (!Number.isFinite(n) || n <= 0) return null;
  const mins = /^h/.test(unit) ? Math.round(n * 60) : Math.round(n);
  return mins >= 20 && mins <= 600 ? mins : null;
}

const emptySpec = () => ({
  like: null, lang: null, minYear: null, maxYear: null, maxRuntime: null, kind: null,
  genres: [], softGenres: [], excludeGenres: [], light: false, kids: false, others: false, terms: [],
});

// One more thing the viewer said, folded into what was understood so far.
function applyTurn(prev, text, nowYear = new Date().getFullYear()) {
  const spec = { ...prev, genres: [...prev.genres], softGenres: [...prev.softGenres], excludeGenres: [...prev.excludeGenres], terms: [...prev.terms], others: false };
  let t = ` ${String(text).toLowerCase().replace(/[’']/g, "").replace(/feel[\s-]good/g, "feelgood").replace(/k[\s-]?dramas?\b/g, "korean series").replace(/web[\s-]series/g, "series")} `;
  // A handler may return text to put back.
  const cut = (re, fn) => { t = t.replace(re, (...m) => { const keep = fn(m); return typeof keep === "string" ? ` ${keep} ` : " "; }); };

  // "like Fauda", up to the next clause.
  cut(/(?<!\b(?:would|id|feel|feels)\s+)\b(?:(?:something|anything|more)\s+like|similar to|in the style of|reminds? me of|like)\s+([^,.;!?]+?)(?=\s*(?:[,.;!?]|\bbut\b|\bunder\b|\bless than\b|\bshorter\b|\bwithout\b|\bwith\b|\bnot\b|\bin (?:hindi|english|tamil|telugu|punjabi|korean|hebrew|spanish|french)\b|\bfrom\b|\bafter\b|\bsince\b|\bbefore\b|$))/g, (m) => {
    const title = m[1].replace(/\b(?:please|tonight|again)\b/g, "").trim();
    if (!title || ["this", "that", "these", "those", "it"].includes(title)) return undefined;
    // "I like comedies", "like a good thriller": a description, not a title.
    const words = title.split(/\s+/);
    const head = ["a", "an"].includes(words[0]) ? words.slice(1) : words;
    if (/^(?:to|some|something|anything|watching|seeing|good|nice)$/.test(head[0] || "") || genreOf(head[0]) || own(MOODS, head[0])) return m[0];
    spec.like = title.slice(0, 60);
    spec.terms = [];
    return undefined;
  });

  cut(/\b(?:under|less than|shorter than|below|max(?:imum)?|at most|within|(?:no|not) (?:more|longer) than|not over)\s+(\d+(?:\.\d+)?|an|a|one|two|three)\s*(hours?|hrs?|h|minutes?|mins?|m)\b(\s+and\s+a\s+half)?/g, (m) => {
    const mins = minutesOf(m[1], m[2]);
    if (mins) spec.maxRuntime = mins + (m[3] ? 30 : 0);
  });
  cut(/\b(\d+(?:\.\d+)?|an|one|two|three)\s*(hours?|hrs?|h|minutes?|mins?)\s+(?:or less|or under|max|tops)\b/g, (m) => {
    const mins = minutesOf(m[1], m[2]);
    if (mins) spec.maxRuntime = mins;
  });
  cut(/\bshorter\b/g, () => { spec.maxRuntime = spec.maxRuntime ? Math.max(60, spec.maxRuntime - 20) : 100; });
  cut(/\bshort\b/g, () => { spec.maxRuntime = spec.maxRuntime || 100; });

  cut(/\b(?:no|not) (?:older than|before)\s+((?:19|20)\d{2})\b/g, (m) => { spec.minYear = Number(m[1]); spec.maxYear = null; });
  cut(/\b(?:no|not) (?:newer than|after)\s+((?:19|20)\d{2})\b/g, (m) => { spec.maxYear = Number(m[1]); spec.minYear = null; });
  cut(/\b(?:after|since|from after|newer than)\s+((?:19|20)\d{2})\b/g, (m) => { spec.minYear = Number(m[1]); spec.maxYear = null; });
  cut(/\b(?:before|older than|pre)\s+((?:19|20)\d{2})\b/g, (m) => { spec.maxYear = Number(m[1]) - 1; spec.minYear = null; });

  // "not too grim", "no horror", "without violence" — before genres are read.
  cut(/\b(?:no|not|without|nothing|less)\s+(?:(?:too|so|very|that|as|a|any|the)\s+)*([a-z-]+)/g, (m) => {
    const word = m[1];
    const g = genreOf(word);
    if (DARK_WORDS.has(word)) {
      spec.light = true;
      spec.excludeGenres.push("Horror");
      if (["violent", "violence", "gory", "gore", "bloody"].includes(word)) spec.excludeGenres.push("War");
    } else if (g) {
      spec.excludeGenres.push(g);
      spec.genres = spec.genres.filter((x) => x !== g);
    }
  });

  cut(/\b(?:more recent|recent|newer|latest|new|modern)\b/g, () => {
    const base = nowYear - 5;
    spec.minYear = spec.minYear && spec.minYear >= base ? nowYear - 2 : base;
    spec.maxYear = null;
  });
  cut(/\b(?:older|classics?|old school|retro)\b/g, () => { spec.maxYear = 2005; spec.minYear = null; });

  if (/\b(?:movies?|films?)\b/.test(t)) spec.kind = "movie";
  if (/\b(?:series|shows?|season|binge)\b/.test(t.replace(/\bshow me\b/g, " "))) spec.kind = "series";
  if (/\b(?:kids?|children|family)\b/.test(t)) spec.kids = true;
  if (/\b(?:something else|show me (?:others|more)|other ones|others|different ones|not these)\b/.test(t)) spec.others = true;

  const words = t.split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  const named = [];
  const rest = [];
  let decade = null;
  for (const w of words) {
    if (own(MOODS, w)) { spec.softGenres.push(...MOODS[w]); if (/^(?:light|lighter|uplifting|cozy|feelgood)$/.test(w)) spec.light = true; continue; }
    if (own(EXTRA_LANG_WORDS, w)) { spec.lang = EXTRA_LANG_WORDS[w]; continue; }
    const p = parseQuery(w);
    if (p.genre) { if (!/^(?:kids?|children|love|doc)$/.test(w)) named.push(p.genre); continue; }
    if (p.lang) { spec.lang = p.lang; continue; }
    if (p.year) { spec.minYear = Number(p.year); spec.maxYear = Number(p.year); continue; }
    if (p.decadeStart) { decade = p.decadeStart; continue; }
    rest.push(w);
  }
  if (decade) { spec.minYear = decade; spec.maxYear = decade + 9; }
  if (named.length) { spec.genres = [...new Set(named)]; spec.excludeGenres = spec.excludeGenres.filter((g) => !named.includes(g)); }
  const terms = rest.filter((w) => w.length > 2 && !FILLER.has(w) && !DARK_WORDS.has(w));
  if (terms.length) spec.terms = [...new Set([...spec.terms, ...terms])].slice(-6);
  spec.softGenres = [...new Set(spec.softGenres)];
  spec.excludeGenres = [...new Set(spec.excludeGenres)];
  return spec;
}

function parseAsk(turns, nowYear) {
  let spec = emptySpec();
  for (const t of cleanTurns(turns)) spec = applyTurn(spec, t, nowYear);
  return spec;
}

const hoursText = (m) => (m % 60 === 0 ? `${m / 60}h` : m > 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`);

// "Thriller · under 2h · like Fauda": what was understood.
function describeSpec(spec) {
  const parts = [];
  if (spec.genres.length) parts.push(spec.genres.slice(0, 2).join(" / "));
  if (spec.kind) parts.push(spec.kind === "movie" ? "Movies" : "Series");
  if (spec.lang) parts.push(LANG_NAMES[spec.lang] || spec.lang);
  if (spec.like) parts.push(`like ${spec.like.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase())}`);
  if (spec.maxRuntime) parts.push(`under ${hoursText(spec.maxRuntime)}`);
  if (spec.minYear && spec.maxYear) parts.push(spec.minYear === spec.maxYear ? `${spec.minYear}` : `${spec.minYear} to ${spec.maxYear}`);
  else if (spec.minYear) parts.push(`${spec.minYear} onwards`);
  else if (spec.maxYear) parts.push(`before ${spec.maxYear + 1}`);
  if (spec.light) parts.push("not too heavy");
  if (spec.kids) parts.push("family");
  return parts.join(" · ");
}

function followUps(spec) {
  const out = [];
  out.push(spec.minYear ? "Older classics" : "More recent");
  out.push(spec.lang === "hi" ? "In English" : "In Hindi");
  if (!spec.maxRuntime && spec.kind !== "series") out.push("Under 2 hours");
  if (!spec.light) out.push("Something lighter");
  out.push("Show me others");
  return out.slice(0, 4);
}

// Hard constraints. `m` = { mode, year, genres, lang, runtime, cert }.
function fitsSpec(spec, m, { relax = false } = {}) {
  if (spec.kind && m.mode !== spec.kind) return false;
  if (spec.lang && m.lang !== spec.lang) return false;
  if (spec.kids && !FAMILY_CERTS.has(m.cert || "")) return false;
  if (spec.excludeGenres.some((g) => m.genres.includes(g))) return false;
  if (spec.minYear && !(m.year >= spec.minYear)) return false;
  if (spec.maxYear && !(m.year > 0 && m.year <= spec.maxYear)) return false;
  if (spec.maxRuntime) {
    if (m.mode === "movie" && !(m.runtime > 0 && m.runtime <= spec.maxRuntime)) return false;
    if (m.mode === "series" && spec.kind !== "series") return false;
  }
  if (!relax && spec.genres.length && !spec.genres.some((g) => m.genres.includes(g))) return false;
  return true;
}

// How well `m` answers the spec. `seed` = the "like X" title's meta or null.
function scoreFor(spec, m, seed, picks) {
  let score = (m.rating || 0) * 0.5 + Math.log10((m.votes || 0) + 1) * 1.4;
  const reasons = {};
  if (seed) {
    if (seed.mode === m.mode && seed.recs?.has(m.tmdbId)) { score += 9; reasons.rec = true; }
    const shared = m.genres.filter((g) => seed.genres.includes(g));
    score += shared.length * 1.6;
    if (shared.length) reasons.shared = shared;
    if (seed.keywords?.size) {
      let k = 0;
      for (const w of m.keywords || []) if (seed.keywords.has(w)) k++;
      score += Math.min(k, 4) * 1.5;
    }
    if (m.mode === seed.mode) score += 1;
    if (seed.lang && m.lang === seed.lang) score += 1;
  }
  score += spec.genres.filter((g) => m.genres.includes(g)).length * 1.5;
  score += spec.softGenres.filter((g) => m.genres.includes(g)).length * 1.8;
  if (spec.light && m.genres.includes("Comedy")) score += 1;
  if (spec.terms.length && m.haystack) {
    const hits = spec.terms.filter((w) => m.haystack.includes(w)).length;
    if (hits) { score += hits * 6; reasons.term = true; }
  }
  if (picks?.has(`${m.mode}:${m.id}`)) { score += 1.5; reasons.pick = true; }
  return { score, reasons };
}

function localReason(spec, m, seed, reasons) {
  const kind = (reasons.shared || m.genres).slice(0, 2).join(" and ").toLowerCase();
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  if (reasons.rec && seed) return `People who liked ${seed.title} also pick this`;
  if (reasons.shared && seed) return `${cap(kind)}, like ${seed.title}`;
  const bits = [];
  if (kind) bits.push(cap(kind));
  if (m.mode === "movie" && m.runtime) bits.push(hoursText(m.runtime));
  if (m.rating >= 7) bits.push(`rated ${Number(m.rating).toFixed(1)}`);
  if (reasons.pick) bits.push("in your picks");
  return bits.join(", ") || "Matches what you asked";
}

// One line per candidate in the model's prompt.
function candidateLine(m) {
  return [
    m.mode === "movie" ? "film" : "series",
    `${m.title}${m.year ? ` (${m.year})` : ""}`,
    m.genres.slice(0, 3).join("/"),
    m.lang || "",
    m.mode === "movie" && m.runtime ? `${m.runtime}m` : "",
    m.rating ? `rated ${Number(m.rating).toFixed(1)}` : "",
    m.cert || "",
    sanitizeLine(m.plot || "", 110),
  ].filter(Boolean).join(" | ");
}
const refOf = (m) => `${m.mode === "movie" ? "m" : "s"}${m.id}`;

// ── Search: when the words are a request ────────────────────────────────────

// Reads like a request ("funny hindi movie", "something like Fauda", a
// question) rather than a title or a name. The caller rules out exact titles.
function looksLikeRequest(text) {
  const t = String(text || "").toLowerCase().replace(/[’']/g, "").trim();
  if (!/\s/.test(t)) return false;
  if (t.endsWith("?")) return true;
  if (/^(?:what|which|show me|find me|recommend|suggest|give me|i want|i wanna|i feel like|im |looking for|something|anything)\b/.test(t)) return true;
  if (/\b(?:similar to|(?:movies?|films?|shows?|series) like|not too|nothing too|movie night|(?:with|for) the (?:kids|family)|to watch)\b/.test(t)) return true;
  if (/\b(?:under|less than|shorter than)\s+(?:\d+(?:\.\d+)?|an?|one|two|three)\s*(?:hours?|hrs?|h|mins?|minutes?)\b/.test(t)) return true;
  const spec = applyTurn(emptySpec(), t);
  const traits = [spec.genres.length || spec.softGenres.length, spec.lang, spec.minYear || spec.maxYear].filter(Boolean).length;
  return traits >= 2 || (traits === 1 && /\b(?:movies?|films?|shows?)\b/.test(t));
}

// Changes the last question ("more recent", "in Hindi") rather than asking a
// new one. Every word must be a change: "Before Sunrise" is a title.
function isRefinement(text) {
  const t = String(text || "").toLowerCase().replace(/[’']/g, "").trim();
  const lang = t.match(/^(?:in )?([a-z]+)(?: (?:movies?|ones?|only|please))?$/)?.[1];
  if (lang && (own(EXTRA_LANG_WORDS, lang) || parseQuery(lang).lang)) return true;
  if (!/^(?:more|less|only|but|and|also|not|no|without|shorter|longer|older|newer|recent|lighter|darker|funnier|others|show me (?:others|more)|something (?:else|\w+er)|make it|same but|under|after|before|since|from|a (?:bit|little)|with the|for the)\b/.test(t)) return false;
  return applyTurn(emptySpec(), t).terms.length === 0;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Who the words say is watching: "with the kids", "for everyone", "with Vir
// and Anya". `rest` is the text without the names, so they are not searched for.
function watchersIn(text, profiles) {
  const nicks = profiles
    .map((p) => String(p.nick || "").trim())
    .filter((n) => n.length >= 2 && !/^(?:me|us)$/i.test(n))
    .sort((a, b) => b.length - a.length)
    .map(escapeRe);
  const one = `(?:(?:the |my |our |all the )?(?:kids|kid|children)|everyone|everybody|(?:the |my |our |the whole )family${nicks.length ? `|${nicks.join("|")}` : ""})(?![\\p{L}\\p{N}])`;
  const list = new RegExp(`\\b(with|for) (${one}(?:(?:\\s*,\\s*(?:and )?|\\s+and\\s+|\\s*&\\s*)${one})*)`, "giu");
  const ids = new Set();
  const rest = String(text || "").replace(list, (whole, lead, named) => {
    let names = false;
    for (const m of named.matchAll(new RegExp(one, "giu"))) {
      const word = m[0].toLowerCase();
      if (/(?:kids?|children)$/.test(word)) {
        for (const p of profiles) if (p.kid) ids.add(p.id);
      } else if (/^(?:everyone|everybody)$/.test(word) || word.endsWith("family")) {
        // "for the family" describes the film; "with the family" names who.
        if (!word.endsWith("family") || lead.toLowerCase() === "with") for (const p of profiles) ids.add(p.id);
      } else {
        for (const p of profiles) if (String(p.nick || "").trim().toLowerCase() === word) { ids.add(p.id); names = true; }
      }
    }
    // Names are dropped; "for the kids" still says what kind of film.
    return names ? " " : whole;
  });
  return { ids: [...ids], rest: rest.replace(/\s+/g, " ").trim() };
}

// ── Cooldowns ───────────────────────────────────────────────────────────────

// A rolling daily cap plus a minimum gap per key, so a stuck client cannot
// drain the subscription.
function createQuota({ daily, minGapMs = 0, now = () => Date.now() }) {
  const used = [];
  const last = new Map();
  return {
    take(key = "") {
      const t = now();
      while (used.length && t - used[0] >= 86_400_000) used.shift();
      if (used.length >= daily) return false;
      if (minGapMs && t - (last.get(key) ?? -Infinity) < minGapMs) return false;
      used.push(t);
      last.set(key, t);
      return true;
    },
    get used() { return used.length; },
  };
}

// ── Swipe to teach ──────────────────────────────────────────────────────────

// How many of the deck each language gets: half the profile's own history mix
// (`l:<iso>` signals), half an even split over its onboarded languages, so a
// language it picked always gets a real share even before it has watched much.
// `langs` = onboarded ISO codes (may be empty). Languages the profile neither
// picked nor has history in get nothing.
function teachShares(signals, langs, present) {
  const hist = new Map();
  let total = 0;
  for (const [k, v] of signals) if (k.startsWith("l:") && present.has(k.slice(2))) { hist.set(k.slice(2), v); total += v; }
  const picked = langs.filter((l) => present.has(l));
  const keys = new Set([...picked, ...(picked.length ? [] : hist.keys())]);
  if (!keys.size) return new Map([...present].map((l) => [l, 1 / present.size]));
  const out = new Map();
  for (const l of keys) {
    const h = total ? (hist.get(l) || 0) / total : 1 / keys.size;
    out.set(l, 0.5 * h + 0.5 / keys.size);
  }
  const sum = [...out.values()].reduce((a, b) => a + b, 0);
  for (const [l, v] of out) out.set(l, v / sum);
  return out;
}

// Titles worth asking about: ones the viewer has probably heard of, spread
// across language (see teachShares), genre, decade and kind, leaning to what
// is least known about them so far. Fame is judged within the language (a
// Hindi film is compared with other Hindi films, not with Hollywood vote
// counts). `signals` = Map("g:Comedy" | "l:hi" -> answers so far). A single
// `lang` asks for that language only.
function chooseTeach(cands, { signals = new Map(), n = 24, rng = Math.random, langs = [], lang = null } = {}) {
  const rows = lang ? cands.filter((c) => c.lang === lang) : cands;
  const maxVotes = new Map();
  for (const c of rows) maxVotes.set(c.lang, Math.max(maxVotes.get(c.lang) || 0, c.votes || 0));
  const byLang = new Map();
  for (const c of rows) {
    const g = c.genres[0] || "other";
    const decade = c.year ? Math.floor(c.year / 10) * 10 : 0;
    const known = Math.log10((c.votes || 0) + 10) / Math.log10((maxVotes.get(c.lang) || 0) + 10);
    const novelty = 1 / (1 + 0.25 * (signals.get(`g:${g}`) || 0));
    const p = { c, g, decade, base: known * known * novelty * (0.8 + 0.4 * rng()) };
    if (!byLang.has(c.lang)) byLang.set(c.lang, []);
    byLang.get(c.lang).push(p);
  }
  for (const [l, list] of byLang) byLang.set(l, list.sort((a, b) => b.base - a.base).slice(0, 250));
  const shares = lang ? new Map([[lang, 1]]) : teachShares(signals, langs, new Set(byLang.keys()));
  const count = new Map();
  const bump = (k) => count.set(k, (count.get(k) || 0) + 1);
  const got = new Map();
  const out = [];
  while (out.length < n) {
    // The language furthest behind its share that still has titles.
    let pick = null;
    let behind = -Infinity;
    for (const [l, share] of shares) {
      if (!byLang.get(l)?.length) continue;
      const d = share * (out.length + 1) - (got.get(l) || 0);
      if (d > behind) { behind = d; pick = l; }
    }
    if (pick === null) {
      // Every wanted language ran dry: top up from whatever is left.
      for (const [l, list] of byLang) if (list.length && !shares.has(l)) shares.set(l, 0.01);
      if (![...shares.keys()].some((l) => byLang.get(l)?.length)) break;
      continue;
    }
    const pool = byLang.get(pick);
    let best = 0;
    let bestScore = -1;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      const sc = p.base
        / (1 + (count.get(`g:${p.g}`) || 0))
        / (1 + 0.15 * (count.get(`d:${p.decade}`) || 0))
        / (1 + 0.1 * (count.get(`m:${p.c.mode}`) || 0));
      if (sc > bestScore) { bestScore = sc; best = i; }
    }
    const [p] = pool.splice(best, 1);
    bump(`g:${p.g}`); bump(`d:${p.decade}`); bump(`m:${p.c.mode}`);
    got.set(pick, (got.get(pick) || 0) + 1);
    out.push(p.c);
  }
  return out;
}

// Newest first, each id once: feedback lists are appended to, so the tail is
// the freshest taste. A new answer must outweigh years-old ones in the signal.
function newestFirst(list, cap = Infinity) {
  const seen = new Set();
  const out = [];
  for (let i = (list || []).length - 1; i >= 0 && out.length < cap; i--) {
    const k = String(list[i]);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(list[i]);
  }
  return out;
}

const TEACH_ANSWERS = new Set(["yes", "no", "seen", "watch", "skip"]);
const SEEN_DAYS = 365;

// What the stores held for one title, so an answer can be undone exactly.
function feedbackSnapshot(state, mode, id) {
  const has = (dir) => (state.feedback?.[dir]?.[mode] || []).some((x) => String(x) === String(id));
  const list = (state.myList?.[mode] || []).some((x) => String(x) === String(id));
  return { up: has("up"), down: has("down"), seen: state.seenSnooze?.[mode]?.[String(id)] || 0, list, skip: state.teachSkip?.[mode]?.[String(id)] || 0 };
}
function writeFeedback(state, mode, id, snap) {
  state.feedback ||= { up: {}, down: {} };
  for (const dir of ["up", "down"]) {
    state.feedback[dir] ||= {};
    const list = (state.feedback[dir][mode] || []).filter((x) => String(x) !== String(id));
    if (snap[dir]) list.push(Number(id));
    state.feedback[dir][mode] = list.slice(-5000);
  }
  state.seenSnooze ||= {};
  state.seenSnooze[mode] ||= {};
  if (snap.seen) state.seenSnooze[mode][String(id)] = snap.seen;
  else delete state.seenSnooze[mode][String(id)];
  // "Never heard of it": remembered so the deck does not ask again; no taste effect.
  if (snap.skip !== undefined) {
    state.teachSkip ||= {};
    state.teachSkip[mode] ||= {};
    if (snap.skip) state.teachSkip[mode][String(id)] = snap.skip;
    else delete state.teachSkip[mode][String(id)];
  }
  // Watch Later (myList). Only touched when the snapshot says so; never added twice.
  if (snap.list !== undefined) {
    state.myList ||= {};
    const cur = (state.myList[mode] ||= []);
    const at = cur.findIndex((x) => String(x) === String(id));
    if (snap.list && at < 0) cur.unshift(Number(id)); // newest first
    else if (!snap.list && at >= 0) cur.splice(at, 1);
  }
}
function applyAnswer(state, mode, id, answer, now = Date.now()) {
  const before = feedbackSnapshot(state, mode, id);
  const next = { ...before };
  if (answer === "yes") { next.up = true; next.down = false; }
  if (answer === "no") { next.down = true; next.up = false; }
  if (answer === "seen") next.seen = now + SEEN_DAYS * 86_400_000;
  if (answer === "skip") next.skip = now + SEEN_DAYS * 86_400_000;
  if (answer === "watch") { next.up = true; next.down = false; next.list = true; }
  writeFeedback(state, mode, id, next);
  return before;
}
function restoreAnswer(state, mode, id, before) {
  const seen = Number(before?.seen);
  writeFeedback(state, mode, id, { up: before?.up === true, down: before?.down === true, seen: Number.isFinite(seen) && seen > 0 ? seen : 0, list: before?.list === true, skip: Number.isFinite(Number(before?.skip)) && Number(before.skip) > 0 ? Number(before.skip) : 0 });
}

// ── Worth it? ───────────────────────────────────────────────────────────────

const LEVELS = ["none", "mild", "moderate", "strong", "unknown"];

// Stored with every cached note; bump it to have older ones written again.
// 2: notes are no longer cut mid-sentence.
// 3: the personal line compares only against a relevance-ranked shortlist of
//    liked titles (it used to name the same liked series on every title).
const WORTH_VERSION = 3;

// Well above what the prompt asks for (220 / 150 / 140 characters), so an
// answer that runs a bit long is shown whole.
const WHY_MAX = 360;
const WHY_YOU_MAX = 300;
const THEMES_MAX = 300;

// Model output -> what is stored per title; null when there is nothing usable
// (including text too long to show whole).
function shapeVerdict(raw) {
  if (!raw || typeof raw !== "object") return null;
  const level = (v) => (LEVELS.includes(v) ? v : "unknown");
  // A parent's warning is shown whole or asked for again, never trimmed.
  const themes = plainLine(raw.themes);
  if (themes.length > THEMES_MAX) return null;
  const out = {
    why: wholeSentences(raw.why, WHY_MAX),
    violence: level(raw.violence),
    language: level(raw.language),
    sex: level(raw.sex),
    themes,
  };
  return out.why ? out : null;
}

// The personal line: "" when the model had none, null when it is too long to
// show whole.
function shapeWhyYou(raw) {
  const text = wholeSentences(raw?.why_you, WHY_YOU_MAX);
  return !text && plainLine(raw?.why_you) ? null : text;
}

// What one profile sees. A kid profile gets only the note for parents, and
// only when there is something to note.
function verdictView(v, { kid, whyYou = "" } = {}) {
  const levels = [v.violence, v.language, v.sex];
  const notable = levels.some((l) => l !== "none" && l !== "unknown") || !!v.themes;
  const headsUp = levels.every((l) => l === "unknown") && !v.themes ? null
    : { violence: v.violence, language: v.language, sex: v.sex, themes: v.themes || null };
  if (kid) return notable ? { why: null, why_you: null, heads_up: headsUp } : null;
  return { why: v.why, why_you: whyYou || null, heads_up: headsUp };
}

// The few liked titles that genuinely resemble the opened one, best first.
// `liked` = [{ title, mode, genres, language, keywords }] oldest to newest;
// `facts` = { mode, genres, language (ISO), keywords }. Never the global top:
// a title with no real overlap is left out, and the result may be empty.
function likedShortlist(liked, facts, { max = 4, min = 2 } = {}) {
  const lower = (a) => new Set((a || []).map((x) => String(x).toLowerCase()));
  const fg = lower(facts?.genres), fk = lower(facts?.keywords);
  const scored = [];
  (liked || []).forEach((l, i) => {
    if (!l?.title) return;
    let score = 0, hit = false;
    for (const g of lower(l.genres)) if (fg.has(g)) { score += g === "drama" ? 0.25 : 1; if (g !== "drama") hit = true; }
    let kw = 0;
    for (const k of lower(l.keywords)) if (fk.has(k)) { kw += 1.5; hit = true; }
    score += Math.min(kw, 4.5);
    if (l.language && facts?.language && l.language === facts.language) score += l.language === "en" ? 0.5 : 2;
    if (l.mode && l.mode === facts?.mode) score += 0.5;
    // Language and mode only boost; a real genre or keyword hit is required.
    if (hit && score >= min) scored.push({ title: l.title, score, i });
  });
  const seen = new Set();
  return scored
    .sort((a, b) => b.score - a.score || b.i - a.i)
    .filter((x) => !seen.has(x.title) && seen.add(x.title))
    .slice(0, max)
    .map((x) => x.title);
}

// ── Surprise trailer reel ───────────────────────────────────────────────────

// A weighted shuffle of the best candidates, no two neighbours of one genre
// where it can be helped. `cands` = [{ score, genres, tmdbId, key }].
function chooseReel(cands, { n = 8, rng = Math.random } = {}) {
  const seenKey = new Set();
  const pool = [...cands]
    .sort((a, b) => b.score - a.score)
    .filter((c) => !seenKey.has(c.key) && seenKey.add(c.key))
    .slice(0, 60)
    .map((c) => ({ c, r: Math.pow(rng() || 1e-9, 1 / Math.max(0.1, c.score)) }))
    .sort((a, b) => b.r - a.r)
    .map((x) => x.c);
  const out = [];
  while (out.length < n && pool.length) {
    const prev = out[out.length - 1]?.genres?.[0];
    let i = pool.findIndex((c) => c.genres?.[0] !== prev);
    if (i < 0) i = 0;
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}

// The phone's trailer feed: one page, new releases, taste picks and native-language
// titles taken in turn. `buckets` = { fresh, picks, native }, each a list of
// { key (trailer), uid (title), score, genres }. A weighted shuffle inside each
// bucket (so a page differs per visit), never the same trailer or title twice,
// and the same first genre not twice in a row while another is on offer.
const FEED_PATTERN = ["fresh", "picks", "native", "picks", "fresh", "native"];
function chooseFeed(buckets, { n = 8, rng = Math.random, pattern = FEED_PATTERN } = {}) {
  const used = new Set();
  const shuffled = {};
  for (const [name, list] of Object.entries(buckets)) {
    shuffled[name] = [...(list || [])]
      .map((c) => ({ c, r: Math.pow(rng() || 1e-9, 1 / Math.max(0.1, c.score || 0.1)) }))
      .sort((a, b) => b.r - a.r)
      .map((x) => x.c);
  }
  const order = [...new Set(pattern)];
  const out = [];
  const take = (name, prev) => {
    const list = shuffled[name] || [];
    while (list.length && (used.has(list[0].key) || used.has(list[0].uid))) list.shift();
    if (!list.length) return null;
    let i = list.findIndex((c) => !used.has(c.key) && !used.has(c.uid) && (!prev || c.genres?.[0] !== prev));
    if (i < 0) i = list.findIndex((c) => !used.has(c.key) && !used.has(c.uid));
    if (i < 0) return null;
    const [c] = list.splice(i, 1);
    used.add(c.key); used.add(c.uid);
    return { ...c, bucket: name };
  };
  let turn = 0;
  while (out.length < n) {
    const prev = out[out.length - 1]?.genres?.[0];
    let got = null;
    // The bucket whose turn it is, else the next one that still has something.
    for (let k = 0; k < order.length && !got; k++) {
      const name = k === 0 ? pattern[turn % pattern.length] : order[(order.indexOf(pattern[turn % pattern.length]) + k) % order.length];
      got = take(name, prev);
    }
    if (!got) break;
    out.push(got);
    turn++;
  }
  return out;
}

module.exports = {
  FAMILY_CERTS, newestFirst, LANG_NAMES, MAX_TURNS, TEACH_ANSWERS, looksLikeRequest, isRefinement, watchersIn,
  sanitizeLine, normTitle, cleanTurns, parseAsk, describeSpec, followUps, fitsSpec, scoreFor, localReason,
  candidateLine, refOf, createQuota, chooseTeach, applyAnswer, restoreAnswer, feedbackSnapshot,
  shapeVerdict, shapeWhyYou, likedShortlist, wholeSentences, WORTH_VERSION, verdictView, chooseReel, chooseFeed, FEED_PATTERN,
};
