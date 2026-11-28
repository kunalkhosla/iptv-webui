// Title-logo art (Netflix-style title treatment). TMDB /movie|/tv images.logos
// -> one chosen file_path string stored on the TMDB cache entry as `logo`.
// Pure: no I/O.

const LOGO_BASE = "https://image.tmdb.org/t/p/w500";
const MIN_WIDTH = 150; // px; narrower logos are icons/crops, not title art

// images: TMDB `images` object ({logos:[...]}) or the logos array itself.
// English first, then the title's original language (`origLang`, ISO 639-1),
// then language-null (textless/universal), then nothing else.
// Within a language: highest vote_average, then width. PNG only (transparent).
function pickLogo(images, origLang) {
  const list = Array.isArray(images) ? images : (images && Array.isArray(images.logos) ? images.logos : []);
  const orig = typeof origLang === "string" && /^[a-z]{2}$/.test(origLang) && origLang !== "en" ? origLang : null;
  const rank = (l) => (l.iso_639_1 === "en" ? 0 : (orig && l.iso_639_1 === orig) ? 1
    : (l.iso_639_1 == null || l.iso_639_1 === "xx") ? 2 : 3);
  const ok = list.filter((l) => l && typeof l.file_path === "string" && /^\/[\w.-]+\.png$/i.test(l.file_path)
    && rank(l) < 3 && (Number(l.width) || 0) >= MIN_WIDTH);
  ok.sort((a, b) => (rank(a) - rank(b))
    || ((Number(b.vote_average) || 0) - (Number(a.vote_average) || 0))
    || ((Number(b.width) || 0) - (Number(a.width) || 0))
    || (a.file_path < b.file_path ? -1 : 1));
  return ok.length ? ok[0].file_path : null;
}

function logoUrl(filePath) {
  return typeof filePath === "string" && /^\/[\w.-]+\.png$/i.test(filePath) ? `${LOGO_BASE}${filePath}` : null;
}

// Cache entries that still need a logo lookup: matched TMDB entries whose
// `logo` was never resolved (key absent; null = checked, none available).
// entries: iterable of [cacheKey, entry] (library titles only -- caller
// passes index members). One candidate per (kind, tmdb_id), capped at `max`.
const { entryKind } = require("./new-trailers");

function logoBackfillCandidates({ entries, max = 300 }) {
  const byTmdb = new Map();
  for (const [key, e] of entries) {
    if (!e || e.source !== "tmdb" || !e.tmdb_id || !logoUnchecked(e)) continue;
    const kind = entryKind(key, e);
    if (!kind) continue;
    const k = `${kind}:${e.tmdb_id}`;
    const c = byTmdb.get(k) || { tmdbId: e.tmdb_id, kind, keys: [], popularity: 0, origLang: e.original_language || null };
    c.popularity = Math.max(c.popularity, Number(e.popularity) || 0);
    c.keys.push(key);
    byTmdb.set(k, c);
  }
  // Most popular first so the titles people see get logos earliest.
  const pop = (c) => c.popularity;
  return [...byTmdb.values()].sort((a, b) => pop(b) - pop(a)).slice(0, max);
}

const nonEn = (l) => typeof l === "string" && /^[a-z]{2}$/.test(l) && l !== "en";

// Still needs a lookup: `logo` never resolved, or resolved to none by the old
// en,null-only lookup for a non-English title (no `logo_orig` stamp), whose
// original-language logo was never asked for.
function logoUnchecked(e) {
  if (!e || typeof e !== "object") return false;
  return !("logo" in e) || (e.logo === null && !e.logo_orig && nonEn(e.original_language));
}

function applyLogo(e, detail) {
  e.logo = pickLogo(detail && detail.images, e.original_language);
  if (e.logo === null && nonEn(e.original_language)) e.logo_orig = true;
  return e;
}

// TMDB `include_image_language` for a logo lookup: en, the original language, null.
function logoImageLangs(origLang) {
  const o = typeof origLang === "string" && /^[a-z]{2}$/.test(origLang) && origLang !== "en" ? `${origLang},` : "";
  return `en,${o}null`;
}

// Gate for the on-demand (lazy) logo fill: at most one start per `gapMs`
// globally, one in flight per id, and a per-id cooldown after a failure.
function createLazyGate({ gapMs = 300, cooldownMs = 5 * 60_000 } = {}) {
  let last = -Infinity;
  const inflight = new Set();
  const retryAfter = new Map();
  return {
    tryStart(id, now = Date.now()) {
      if (now - last < gapMs || inflight.has(id) || (retryAfter.get(id) || 0) > now) return false;
      last = now; inflight.add(id); retryAfter.delete(id);
      return true;
    },
    // Why `id` cannot start apart from the global gap: "inflight", "cooldown" or null.
    blocked(id, now = Date.now()) {
      return inflight.has(id) ? "inflight" : (retryAfter.get(id) || 0) > now ? "cooldown" : null;
    },
    done(id) { inflight.delete(id); },
    fail(id, now = Date.now()) {
      inflight.delete(id);
      retryAfter.set(id, now + cooldownMs);
      if (retryAfter.size > 2000) for (const [k, t] of retryAfter) if (t <= now) retryAfter.delete(k);
    },
  };
}

module.exports = {
  createLazyGate, pickLogo, logoImageLangs, logoUnchecked, logoUrl, logoBackfillCandidates, applyLogo, LOGO_BASE, MIN_WIDTH };
