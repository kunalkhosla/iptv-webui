"use strict";
// Trending now (docs/DISCOVER.md "Trending"): what people are watching in India and the
// US right now, from TMDB's own popularity lists, mapped onto the titles the catalog has.
// Pure logic plus one small cache; the routes in lib/discover-routes.js supply the catalog
// rows and each profile's gates. Nothing here touches the IPTV provider.

const fs = require("fs");

const REGIONS = [
  { id: "IN", name: "India" },
  { id: "US", name: "US" },
];
const TTL_MS = 8 * 3600e3;
const PAGES = 6; // 20 titles a page
const KEEP = 160; // per region and kind
const MIN_RAIL = 6;
const RAIL_SIZE = 20;

// TMDB original languages that mark a title as Indian when the trending feed has no country.
const INDIAN_LANGS = new Set(["hi", "ta", "te", "ml", "kn", "pa", "bn", "mr", "gu", "ur", "as", "or"]);

const KIND = { movie: "movie", series: "tv" };
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// The TMDB calls behind one region and kind: [{ path, params, weight, keep }]. `keep` filters
// the result rows (the global trending feed has no country, so a region keeps its own languages).
function sources(region, mode, now = Date.now()) {
  const kind = KIND[mode];
  const recent = isoDay(now - (mode === "movie" ? 400 : 900) * 86400e3);
  const dateKey = mode === "movie" ? "primary_release_date.gte" : "first_air_date.gte";
  const base = { sort_by: "popularity.desc", include_adult: "false", [dateKey]: recent };
  if (region === "IN") {
    return [
      { path: `/discover/${kind}`, params: { ...base, with_origin_country: "IN" }, weight: 1 },
      { path: `/trending/${kind}/week`, params: {}, weight: 0.8, keep: (r) => INDIAN_LANGS.has(r.original_language) },
    ];
  }
  return [
    { path: `/trending/${kind}/week`, params: {}, weight: 1, keep: (r) => r.original_language === "en" },
    { path: `/discover/${kind}`, params: { ...base, with_origin_country: "US", with_original_language: "en" }, weight: 0.8 },
  ];
}

// Reciprocal-rank blend of the lists: a title high in two of them beats one high in one.
function blend(lists) {
  const score = new Map();
  for (const { weight, ids } of lists) {
    ids.forEach((id, i) => score.set(id, (score.get(id) || 0) + weight / (10 + i)));
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, KEEP);
}

// One region and kind from TMDB: tmdbIds, best first. `fetchJson(path, params)` -> body | null.
async function fetchRegion(fetchJson, region, mode, { now = Date.now(), gap = () => new Promise((r) => setTimeout(r, 120)) } = {}) {
  const lists = [];
  for (const src of sources(region, mode, now)) {
    const ids = [];
    for (let page = 1; page <= PAGES; page++) {
      const body = await fetchJson(src.path, { ...src.params, page: String(page) });
      if (!body || !Array.isArray(body.results)) break;
      for (const r of body.results) if (r && Number.isFinite(r.id) && (!src.keep || src.keep(r))) ids.push(r.id);
      if (page >= (body.total_pages || 1)) break;
      await gap();
    }
    lists.push({ weight: src.weight, ids });
  }
  if (!lists.some((l) => l.ids.length)) return null;
  return blend(lists);
}

// The cache on disk: { "movie:IN": { at, ids } }. `save` is the debounced writer.
function createStore({ file, makeSaver = () => () => {}, fetchJson, onFresh = () => {}, now = Date.now, gap }) {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch {}
  const save = makeSaver(file, data, "trending-cache");
  const running = new Map();
  const failedAt = new Map();
  const key = (mode, region) => `${mode}:${region}`;

  function refresh(mode, region) {
    const k = key(mode, region);
    if (running.has(k)) return running.get(k);
    if (now() - (failedAt.get(k) || 0) < 10 * 60e3) return Promise.resolve(null);
    const p = fetchRegion(fetchJson, region, mode, { now: now(), gap }).then((ids) => {
      if (ids) {
        data[k] = { at: now(), ids };
        save();
        onFresh(mode, region);
      } else failedAt.set(k, now());
      return ids;
    }).catch(() => { failedAt.set(k, now()); return null; }).finally(() => running.delete(k));
    running.set(k, p);
    return p;
  }

  return {
    // The ids now, however old; a stale or missing list is refreshed in the background.
    get(mode, region) {
      const hit = data[key(mode, region)];
      if (!hit || now() - hit.at >= TTL_MS) refresh(mode, region);
      return hit ? hit.ids : null;
    },
    at: (mode, region) => data[key(mode, region)]?.at || 0,
    refresh,
    raw: () => data,
  };
}

// Catalog rows for a region's ids, in trending order. rows: lookup(mode, tmdbId) -> row | null.
// Never the same title twice (two panel entries of one TMDB title are one row already).
function matchRows(ids, mode, lookup) {
  const out = [];
  const seen = new Set();
  for (const tmdbId of ids || []) {
    const row = lookup(mode, tmdbId);
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}

const isRegion = (r) => REGIONS.some((x) => x.id === r);

// The region to show: a stored choice, else India for a household that watches Indian
// languages (its picks), else the US.
function defaultRegion(languages) {
  return (languages || []).some((l) => INDIAN_LANGS.has(l)) ? "IN" : "US";
}

module.exports = { REGIONS, TTL_MS, MIN_RAIL, RAIL_SIZE, INDIAN_LANGS, sources, blend, fetchRegion, createStore, matchRows, isRegion, defaultRegion };
