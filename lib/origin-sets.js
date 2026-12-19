"use strict";
// English-language titles made in Britain: the one country TMDB's original_language cannot tell
// us (docs/DISCOVER.md "Collections by country and era"). TMDB's own discover list for
// origin country GB and language en, most voted first; kept for two weeks. Other groups are
// plain original languages and need nothing from here.

const fs = require("fs");

const TTL_MS = 14 * 86400e3;
const PAGES = 50; // 20 titles a page: the 1000 most voted per kind
const KIND = { movie: "movie", series: "tv" };

async function fetchBritish(fetchJson, mode, gap = () => new Promise((r) => setTimeout(r, 120))) {
  const ids = [];
  for (let page = 1; page <= PAGES; page++) {
    const body = await fetchJson(`/discover/${KIND[mode]}`, { with_origin_country: "GB", with_original_language: "en", sort_by: "vote_count.desc", include_adult: "false", page: String(page) });
    if (!body || !Array.isArray(body.results)) return ids.length >= 100 ? ids : null;
    for (const r of body.results) if (r && Number.isFinite(r.id)) ids.push(r.id);
    if (page >= (body.total_pages || 1)) break;
    await gap();
  }
  return ids;
}

function createOriginStore({ file, makeSaver = () => () => {}, fetchJson, onFresh = () => {}, now = Date.now, gap }) {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch {}
  const save = makeSaver(file, data, "origin-sets");
  const sets = new Map();
  const running = new Map();
  const failedAt = new Map();
  const load = (mode) => { const hit = data[`gb:${mode}`]; sets.set(mode, hit ? new Set(hit.ids) : null); return sets.get(mode); };

  function refresh(mode) {
    if (running.has(mode)) return running.get(mode);
    if (now() - (failedAt.get(mode) || 0) < 30 * 60e3) return Promise.resolve(null);
    const p = fetchBritish(fetchJson, mode, gap).then((ids) => {
      if (ids) { data[`gb:${mode}`] = { at: now(), ids }; save(); load(mode); onFresh(mode); } else failedAt.set(mode, now());
    }).catch(() => failedAt.set(mode, now())).finally(() => running.delete(mode));
    running.set(mode, p);
    return p;
  }
  return {
    // Whether tmdbId is a British-made English title; null until the list is known (it is fetched in the background).
    british(mode, tmdbId) {
      let set = sets.has(mode) ? sets.get(mode) : load(mode);
      const at = data[`gb:${mode}`]?.at || 0;
      if (!set || now() - at >= TTL_MS) refresh(mode);
      return set ? set.has(tmdbId) : false;
    },
    known: (mode) => !!data[`gb:${mode}`],
    refresh,
    raw: () => data,
  };
}

module.exports = { createOriginStore, fetchBritish, TTL_MS };
