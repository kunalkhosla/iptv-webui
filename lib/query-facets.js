// Search facet vocabulary, shared by /api/search/all and the Search AI picks
// (lib/discover.js): genre and language words, and the token parser that
// splits "thriller hindi 2024 ajay devgan" into facets plus a name.
"use strict";

// Maps common synonyms / informal terms onto TMDB's canonical genre names.
// TMDB has no "Suspense" (filed under Thriller) and does not split Anime
// from Animation: without these, reasonable searches return title hits only.
const GENRE_ALIASES = {
  // Thriller
  "thrillers": "Thriller",
  "suspense": "Thriller",
  "psychological": "Thriller",
  // Sci-Fi
  "sci-fi": "Science Fiction",
  "scifi": "Science Fiction",
  "sci fi": "Science Fiction",
  "science-fiction": "Science Fiction",
  // Animation
  "anime": "Animation",
  "cartoon": "Animation",
  "cartoons": "Animation",
  "animated": "Animation",
  // Comedy
  "comedies": "Comedy",
  "funny": "Comedy",
  "rom-com": "Romance",
  "romcom": "Romance",
  "rom com": "Romance",
  // Horror
  "scary": "Horror",
  "horror movies": "Horror",
  // Family / Kids
  "kids": "Family",
  "kid": "Family",
  "children": "Family",
  "family-friendly": "Family",
  // Documentary
  "doc": "Documentary",
  "docs": "Documentary",
  "documentaries": "Documentary",
  "true story": "Documentary",
  // Crime / Mystery
  "true crime": "Crime",
  "detective": "Mystery",
  "whodunit": "Mystery",
  // Action / Adventure
  "actions": "Action",
  "fights": "Action",
  "adventures": "Adventure",
  // Romance
  "romances": "Romance",
  "love": "Romance",
  "love story": "Romance",
  // Music
  "musical": "Music",
  "musicals": "Music",
  "concert": "Music",
  // Misc
  "war movies": "War",
  "westerns": "Western",
  "historical": "History",
  "fantasy movies": "Fantasy",
};
const KNOWN_GENRES = [
  "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary",
  "Drama", "Family", "Fantasy", "History", "Horror", "Music", "Mystery",
  "Romance", "Science Fiction", "Thriller", "War", "Western",
];

const LANG_ALIASES = {
  hindi: "hi", english: "en", tamil: "ta", telugu: "te",
  kannada: "kn", malayalam: "ml", marathi: "mr", gujarati: "gu",
  punjabi: "pa", bengali: "bn", urdu: "ur", arabic: "ar",
  spanish: "es", french: "fr", german: "de", italian: "it",
  portuguese: "pt", japanese: "ja", korean: "ko", chinese: "zh",
  russian: "ru", turkish: "tr",
};

const parseQuery = (qq) => {
  const tokens = qq.split(/\s+/).filter(Boolean);
  let year = null, decadeStart = null, genre = null, lang = null;
  const nameTokens = [];
  for (const tok of tokens) {
    if (!year && /^(19|20)\d{2}$/.test(tok)) { year = tok; continue; }
    // decade tokens: "90s", "80s", "2010s". Normalize to a
    // 4-digit decade start.
    const dm = /^(?:(19|20)?(\d0))s$/.exec(tok);
    if (!decadeStart && dm) {
      const dd = parseInt(dm[2], 10);
      const century = dm[1] ? parseInt(dm[1] + "00", 10)
                            : (dd >= 30 ? 1900 : 2000);
      decadeStart = century + dd;
      continue;
    }
    const g = (Object.hasOwn(GENRE_ALIASES, tok) && GENRE_ALIASES[tok]) || KNOWN_GENRES.find(x => x.toLowerCase() === tok);
    if (!genre && g) { genre = g; continue; }
    if (!lang && Object.hasOwn(LANG_ALIASES, tok)) { lang = LANG_ALIASES[tok]; continue; }
    nameTokens.push(tok);
  }
  return { year, decadeStart, genre, lang, name: nameTokens.join(" ") };
};

module.exports = { GENRE_ALIASES, KNOWN_GENRES, LANG_ALIASES, parseQuery };
