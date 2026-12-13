// Title-language guard: false for a title that names a language the profile
// did not pick ("Kohrra (Tamil)", "Jalsha Bangla"). A language word that is
// part of the real title ("Bhooth Bangla", a Hindi film) is not a marker:
// `wordInRealTitle(name, word)` says the catalog's own (TMDB) title carries that very word.
"use strict";

function makeTitleLangFilter(onboardedKeys, { languageKeys, aliases = {}, wordInRealTitle = () => false }) {
  if (!onboardedKeys || onboardedKeys.size === 0) return () => true;
  const patterns = [];
  for (const lang of languageKeys) {
    if (onboardedKeys.has(lang)) continue;
    const words = [lang, ...(aliases[lang] || [])];
    patterns.push(new RegExp(`\\b(${words.join("|")})\\b`, "i"));
  }
  if (!patterns.length) return () => true;
  return (name) => {
    if (!name) return true;
    for (const re of patterns) {
      // Every hit counts: "Bhooth Bangla (Bangla)" has a title word and a dub marker.
      for (const m of name.matchAll(new RegExp(re.source, "gi"))) {
        const w = m[1].toLowerCase();
        const marker = name.slice(Math.max(0, m.index - 1), m.index + w.length + 1).toLowerCase() === `(${w})`;
        if (marker || !wordInRealTitle(name, w)) return false;
      }
    }
    return true;
  };
}

module.exports = { makeTitleLangFilter };
