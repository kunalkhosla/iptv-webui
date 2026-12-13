// Is a Search query a description ("courtroom drama", "feel good comedy",
// "movies like Inception") or a title / a name? Descriptions also get the AI
// picks automatically (docs/DISCOVER.md) and lose the fuzzy word-prefix title
// matches that make "courtroom" find "Courage Under Fire". Pure: the catalog
// comes in through `titles` (a TitleIndex), people through `personNamed`.
"use strict";

const { GENRE_ALIASES, KNOWN_GENRES } = require("./query-facets");
const { looksLikeRequest } = require("./discover");

const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[’']/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
const dropArticle = (n) => n.replace(/^(?:the|a|an) /, "");

// Genre words and phrases (single genre words only count with other words).
const GENRES = new Set([
  ...KNOWN_GENRES.map((g) => g.toLowerCase()),
  ...Object.keys(GENRE_ALIASES).filter((k) => !["love", "kid", "kids", "children", "doc", "docs", "fights", "concert"].includes(k)).map(norm),
  "sci fi", "science fiction", "comedies", "dramas", "dramedy", "sitcom", "sitcoms", "thrillers", "rom coms",
]);
// Themes: strong enough to stand alone as a one-word request ("heist").
const THEMES = new Set([
  "courtroom", "legal", "lawyer", "lawyers", "heist", "heists", "zombie", "zombies", "vampire", "vampires",
  "werewolf", "werewolves", "ghost", "ghosts", "haunted", "alien", "aliens", "apocalyptic", "dystopian",
  "dystopia", "superhero", "superheroes", "espionage", "prison", "revenge", "survival", "biopic", "biopics",
  "noir", "mafia", "gangster", "gangsters", "whodunit", "whodunnit", "tearjerker", "heartwarming", "feelgood",
  "uplifting", "mindbending", "wholesome", "underdog", "cyberpunk", "kaiju", "slasher", "mockumentary",
  "lighthearted", "binge", "bingeworthy",
]);
const THEME_PHRASES = [
  "feel good", "post apocalyptic", "serial killer", "time travel", "coming of age", "true story", "true crime",
  "based on a true story", "based on", "slow burn", "mind bending", "twist ending", "plot twist", "road trip",
  "small town", "high school", "courtroom drama", "legal drama", "prison break", "space opera", "found footage",
  "martial arts", "dark comedy", "black comedy", "love story", "buddy cop", "cat and mouse", "heart warming",
  "edge of your seat", "mind blowing", "feel good movies", "world war", "natural disaster", "teen drama",
  "medical drama", "political thriller", "psychological thriller", "legal thriller", "crime drama", "family drama",
];
// Mood words only add up with a genre / theme or a noun ("dark movie").
const MOODS = new Set([
  "funny", "scary", "dark", "light", "emotional", "romantic", "sad", "intense", "quirky", "clever", "suspenseful",
  "violent", "sweet", "gritty", "cozy", "cosy", "creepy", "spooky", "epic", "relaxing", "chilling", "tense", "gripping",
  "hilarious", "inspiring", "inspirational", "thought provoking", "clean",
]);
const NOUNS = new Set(["movie", "movies", "film", "films", "show", "shows", "series", "something", "anything", "stuff", "ones"]);
// One-word theme plurals and the like.
const THEME_SINGLE = THEMES;

const STOP = new Set(["with", "and", "of", "the", "a", "an", "in", "by", "starring", "from", "about"]);
const hasPhrase = (t, phrases) => phrases.some((p) => (` ${t} `).includes(` ${p} `));

/** What kind of describing words the text holds, ignoring the catalog. */
function describing(q) {
  const t = norm(q);
  const words = t.split(" ").filter(Boolean);
  if (!words.length) return { t, words, candidate: false };
  if (words.length === 1) return { t, words, candidate: THEME_SINGLE.has(words[0]) };
  const strong = words.some((w) => GENRES.has(w) || THEMES.has(w)) || hasPhrase(t, THEME_PHRASES) || hasPhrase(t, [...GENRES].filter((g) => g.includes(" ")));
  const mood = words.some((w) => MOODS.has(w)) && words.some((w) => NOUNS.has(w));
  return { t, words, candidate: looksLikeRequest(q) || strong || mood };
}

/**
 * Catalog titles by normalized name: exact, prefix and whole-word phrase
 * lookups. `names()` lists raw names; rebuilt when `version()` changes.
 */
function titleIndex(names, version) {
  let built = null;
  let at = "";
  const build = () => {
    const v = String(version());
    if (built && v === at) return built;
    const set = new Set();
    for (const n of names()) {
      const x = dropArticle(norm(n));
      if (x) set.add(x);
    }
    at = v;
    built = { set, list: [...set].map((x) => ` ${x} `) };
    return built;
  };
  return {
    exact: (n) => build().set.has(dropArticle(n)),
    // Whole words, the last one still being typed ("action jack" is on its way to "Action Jackson").
    // A title word that begins with `n` and goes on ("zombie" on its way to "Zombieland").
    longer: (n) => {
      const p = ` ${dropArticle(n)}`;
      for (const x of build().list) {
        for (let i = x.indexOf(p); i >= 0; i = x.indexOf(p, i + 1)) if (x[i + p.length] !== " ") return true;
      }
      return false;
    },
    // Every query word is a whole word of one title, any order ("bangla bhooth").
    allWords: (n) => {
      const ws = dropArticle(n).split(" ").filter(Boolean);
      if (ws.length < 2) return false;
      for (const x of build().list) if (ws.every((w) => x.includes(` ${w} `))) return true;
      return false;
    },
    phrase: (n) => { const p = ` ${dropArticle(n)}`; for (const x of build().list) if (x.includes(p)) return true; return false; },
  };
}

/**
 * `{ descriptive, why }`. A title in the catalog (the whole query, as whole
 * words) or a person's name wins: those searches stay as they were.
 */
function classify(q, { titles, personNamed } = {}) {
  const d = describing(q);
  const text = String(q || "");
  if (!d.candidate || text.length > 160 || d.words.length > 14) return { descriptive: false, why: "no description words" };
  if (titles) {
    if (titles.exact(d.t)) return { descriptive: false, why: "exact title" };
    if (d.words.length > 1 ? titles.phrase(d.t) || titles.allWords(d.t) : titles.longer(d.t)) return { descriptive: false, why: "title match" };
  }
  if (personNamed) {
    // Also the words left once the describing ones are gone ("tom hanks comedy").
    const rest = d.words.filter((w) => !GENRES.has(w) && !THEMES.has(w) && !MOODS.has(w) && !NOUNS.has(w) && !STOP.has(w));
    if (personNamed(text) || (rest.length && rest.length < d.words.length && personNamed(rest.join(" ")))) return { descriptive: false, why: "person" };
  }
  return { descriptive: true, why: "description" };
}

module.exports = { classify, describing, titleIndex, norm };
