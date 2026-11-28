// Home hero eligibility + ranking. Pure: no I/O.
//
// The hero is the biggest placement on every client, so it only takes titles
// that look like real films/shows: a confident TMDB match (title overlap, not
// the guard's lenient zero-overlap pass) with a backdrop, and a name that is not
// an episode / release / upload string ("Indian Idol 12.S12E01",
// "AEW.Dynamite.2020.09.09", "Dil Da Bazar (Full Drama) - ...").

const { parseStreamName, similarCompact, LANG_NAME_TO_ISO } = require("./tmdb-match");
const { logoUnchecked } = require("./title-logos");

// "Episode" needs 2+ digits so "Star Wars Episode 4 ..." stays eligible.
const EPISODE_RE = /\bS\d{1,2}\s*E\d{1,3}\b|\bEp\.?\s*\d{1,4}\b|\bEpisode\s*\d{2,4}\b/i;
const DATE_RE = /\b(?:19|20)\d{2}[.\-_ ](?:0?[1-9]|1[0-2])[.\-_ ](?:0?[1-9]|[12]\d|3[01])\b/;
const UPLOAD_RE = /\([^)]*\bfull\b(?!\s*hd\b)[^)]*\)|\bfull\s+(?:drama|movie|episode|show|video)\b|\bstage\s+drama\b|\bofficial\s+(?:video|trailer|teaser)\b|\|/i;

// "AEW.Dynamite.2020.09.09" / "Show.Name.720p.WEB": a space-less name of 3+
// dot-separated parts, at least two of them words (so "S.W.A.T." passes).
function dottedRelease(name) {
  const n = name.trim();
  if (/\s/.test(n)) return false;
  const parts = n.split(".").filter(Boolean);
  return parts.length >= 3 && parts.filter((p) => p.length >= 2).length >= 2;
}

// Leading panel tag ("EN: ", "4K - ", "|EN| "), as the web's displayTitle strips it.
const PREFIX_RE = /^(?:\|[A-Z0-9]{2,4}(?:-[A-Z]{2,3})?\|\s*|[A-Z0-9]{2,4}(?::\s*| - | \| ))/;
const stripPrefix = (s) => String(s || "").replace(PREFIX_RE, "");

function looksLikeRelease(name) {
  const n = stripPrefix(name);
  if (!n.trim()) return true;
  if (EPISODE_RE.test(n) || DATE_RE.test(n) || UPLOAD_RE.test(n)) return true;
  if (dottedRelease(n)) return true;
  // "Title - Cast, Cast - Genre - Channel": long YouTube-style upload names (a
  // comma-separated cast list after a " - "; "Title - Part 2 - 2011" and
  // "LSD - Love, Scandal and Doctors" stay).
  if (n.length > 60 && n.split(" - ").slice(1).some((seg) => seg.includes(","))) return true;
  return false;
}

// Confident match: a TMDB entry with a backdrop whose title (or original /
// alternative title) shares a real token with the stream name.
function confidentMatch(name, t) {
  if (!t || t.source !== "tmdb" || !t.tmdb_id || !t.backdrop_path) return false;
  const names = [t.tmdb_title, t.title, t.name, t.original_title, t.original_name]
    .concat(Array.isArray(t.alternative_titles) ? t.alternative_titles : [])
    .filter((x) => typeof x === "string" && x.trim());
  if (!names.length) return false;
  // With and without a leading panel tag: "EN: Up" is "Up", but "RRR - Hindi" is RRR.
  // " - The Movie" / " - Hindi Movie" / ": Film" decorations (not "Bee Movie").
  const unmovie = (x) => x.replace(/\s*[-:]\s*(?:\p{L}+\s+)?(?:movie|film)\s*$/iu, "");
  const titles = [...new Set([unmovie(parseStreamName(stripPrefix(name)).title), unmovie(parseStreamName(name).title)])].filter(Boolean);
  return titles.some((title) => titleMatches(title, names));
}

// Most of the stream title's real words must appear in one TMDB name (a lone
// shared "2" or "love" is not a match), or a compact fuzzy match. Titles with
// no such words (all digits) only pass via the fuzzy match. Installment
// numbers must agree too ("Toy Story 4" is neither "Toy Story 3" nor "Toy Story").
function titleMatches(title, names) {
  // All-number titles ("2012", "300"): their digits are the words.
  const w = words(title);
  const st = [...new Set(w.length ? w : words(title, true))];
  const sn = nums(title);
  const need = Math.ceil(st.length * 0.6);
  return names.some((nm) => {
    const cn = new Set(nums(nm));
    if (!sn.every((n) => cn.has(n))) return false;
    if (similarCompact(title, [nm])) return true;
    if (!st.length) return false;
    const c = new Set(words(nm, !w.length));
    if (!w.length) return c.size === st.length && st.every((x) => c.has(x));
    return st.filter((w) => c.has(w)).length >= need;
  });
}

const STOP = new Set(["the", "a", "an", "of", "and", "de", "la", "el", "le", "les", "los", "las", "y", "e", "et",
  "in", "on", "to", "for", "du", "des", "del", "di", "da", "der", "die", "das",
  // stream decorations, not title words ("Jawan - Hindi Dubbed")
  "dubbed", "dub", "dual", "audio", "version", "season", "atmos", "dts", "dd", "ddp", "truehd", "hevc", "x264", "x265", "dolby", "hdr", "imax", "uncut", "extended", "remastered", "hd", "uhd", "4k",
  ...Object.keys(LANG_NAME_TO_ISO)]);
// Installment numbers (not release years, audio / 3D / season tags), roman
// numerals and number words folded to digits: "Toy Story 4" -> ["4"], "Rocky II" -> ["2"].
// Audio / video / season tags, never title words or installment numbers.
const AV_TAG_RE = /\b(?:dd\+?|ddp|aac|ac3)?\d\.\d(?:\.\d)?\b|\b\d{3,4}p\b|\bh\.?26[45]\b|\b\d{1,2}bit\b|\b(?:dts|hd)[-. ]?ma\b|\bma(?=[\s.]*\d\.\d)|\b3d\b|\bs\d{1,2}\b|\bseason\s*\d+\b/g;
const NUMWORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  ii: 2, iii: 3, iv: 4, vi: 6, vii: 7, viii: 8, ix: 9 };
const nums = (s) => String(s || "").toLowerCase()
  .replace(AV_TAG_RE, " ")
  .split(/[^a-z0-9]+/).map((w) => (NUMWORD[w] ? String(NUMWORD[w]) : w))
  .filter((w) => /^\d+$/.test(w) && !/^(?:19|20)\d{2}$/.test(w)).map((n) => String(Number(n)));
// Significant words (non-numeric unless asked), any script; trailing plural "s" folded.
function words(s, withNumbers = false) {
  return String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(AV_TAG_RE, " ").replace(/&/g, " and ")
    // Number words are numbers: checked by nums(), not counted as title words.
    .replace(/\p{L}+/gu, (w) => (NUMWORD[w] ? String(NUMWORD[w]) : w))
    .split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w) && (withNumbers || !/^\d+$/.test(w)) && (w.length > 1 || (withNumbers && /^\d$/.test(w))))
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
}

function heroEligible(s, t) {
  return !!s && !looksLikeRelease(s.name) && confidentMatch(s.name, t);
}

// heroEligible memoized per cache key (/api/home scans ~1-2k titles per call):
// reused while the TMDB entry object and the name are the same.
function createEligibilityMemo(max = 50_000) {
  const memo = new Map();
  return (key, s, t) => {
    const m = memo.get(key);
    if (m && m.t === t && m.name === s.name) return m.ok;
    const ok = heroEligible(s, t);
    if (memo.size >= max) memo.clear();
    memo.set(key, { t, name: s.name, ok });
    return ok;
  };
}

// 0 = has a logo or still to be looked up (can get one), 1 = checked, none.
const logoTier = (t) => (t && !t.logo && !logoUnchecked(t) ? 1 : 0);

// Stable partition: keeps the caller's (shuffled) order inside each tier.
function rankByLogo(items, tierOf) {
  return items.map((x, i) => [tierOf(x), i, x]).sort((a, b) => (a[0] - b[0]) || (a[1] - b[1])).map((r) => r[2]);
}

module.exports = { looksLikeRelease, confidentMatch, heroEligible, createEligibilityMemo, logoTier, rankByLogo };
