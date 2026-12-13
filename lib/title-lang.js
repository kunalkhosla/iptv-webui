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
      const m = re.exec(name);
      if (m && !wordInRealTitle(name, m[1].toLowerCase())) return false;
    }
    return true;
  };
}

module.exports = { makeTitleLangFilter };
