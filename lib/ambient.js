// Ambient mode (TV): a short, shuffled list of artwork refs for a profile.
// Built from the profile's own /api/home payloads (so language, category and
// kid gating are exactly what Home shows); nothing here touches the panel or
// TMDB, only the artwork paths already cached.

const SOURCES = ["recommended", "continue", "everything"];
const MAX_ITEMS = 36;

const RECOMMENDED_TITLES = new Set([
  "continue watching", "for you", "tonight's pick", "weekly picks for you", "new for you", "hidden gems",
]);

const norm = (s) => String(s || "").toLowerCase();

function railWanted(rail, source) {
  if (source === "everything") return true;
  const title = norm(rail.title);
  if (source === "continue") return title === "continue watching";
  return RECOMMENDED_TITLES.has(title) || String(rail.category_id || "").startsWith("__rail-shelf-");
}

function shuffle(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// homes: [{ mode, payload }] where payload is a /api/home/<mode> body.
// art(mode, tile) -> { name, year, rating, us_cert, backdrop, poster, tagline, logo } | null
// blocked(mode, tile, art) -> true when this profile must not see it.
function pickAmbient({ homes, source, art, blocked = () => false, rand = Math.random, max = MAX_ITEMS }) {
  const src = SOURCES.includes(source) ? source : "recommended";
  const byMode = [];
  for (const { mode, payload } of homes) {
    if (mode !== "movie" && mode !== "series") continue;
    const seen = new Set();
    const out = [];
    const take = (tile) => {
      if (!tile || tile.id == null || tile.isSeriesGroup) return;
      const key = String(tile.id);
      if (seen.has(key)) return;
      const a = art(mode, tile);
      if (!a || (!a.backdrop && !a.poster)) return;
      if (blocked(mode, tile, a)) return;
      seen.add(key);
      out.push({
        mode, id: tile.id, name: a.name, year: a.year || null, rating: a.rating || null,
        us_cert: a.us_cert || null, tagline: a.tagline || null, reason: tile.pickReason || null,
        backdrop: a.backdrop || null, poster: a.poster || null, logo: a.logo || null,
      });
    };
    if (src !== "continue") for (const h of payload?.hero || []) take(h);
    for (const rail of payload?.rails || []) {
      if (rail.category_id === "__rail-top10" && src !== "everything") continue;
      if (railWanted(rail, src)) for (const t of rail.items || []) take(t);
    }
    byMode.push(shuffle(out, rand));
  }
  // Interleave movies and series so neither floods the slideshow.
  const merged = [];
  for (let i = 0; merged.length < max; i++) {
    let any = false;
    for (const list of byMode) {
      if (i < list.length) { merged.push(list[i]); any = true; if (merged.length >= max) break; }
    }
    if (!any) break;
  }
  return merged;
}

module.exports = { SOURCES, MAX_ITEMS, pickAmbient };
