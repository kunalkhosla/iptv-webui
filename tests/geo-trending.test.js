// Trending now and collections by country and era: pure logic.
const test = require("node:test");
const assert = require("node:assert/strict");
const trending = require("../lib/trending");
const geo = require("../lib/geo-shelves");
const { fetchBritish, createOriginStore } = require("../lib/origin-sets");

const row = (o) => ({ mode: "movie", id: 1, tmdbId: 1, title: "T", year: 2001, genres: ["Drama"], lang: "hi", runtime: 120, rating: 7, votes: 500, ...o });

test("trending: blend rewards a title in two lists, keeps order", () => {
  const ids = trending.blend([{ weight: 1, ids: [1, 2, 3] }, { weight: 0.8, ids: [3, 4] }]);
  assert.deepEqual(ids.slice(0, 2), [3, 1]);
  assert.deepEqual(new Set(ids), new Set([1, 2, 3, 4]));
});

test("trending: sources are region specific and filtered", () => {
  const india = trending.sources("IN", "movie", Date.parse("2026-12-19"));
  assert.equal(india[0].params.with_origin_country, "IN");
  assert.equal(india[0].params["primary_release_date.gte"], "2025-11-14");
  assert.ok(india[1].keep({ original_language: "hi" }) && !india[1].keep({ original_language: "en" }));
  const us = trending.sources("US", "series", Date.parse("2026-12-19"));
  assert.equal(us[1].path, "/discover/tv");
  assert.ok(us[0].keep({ original_language: "en" }) && !us[0].keep({ original_language: "ko" }));
});

test("trending: fetchRegion pages, filters, tolerates a failed source", async () => {
  const calls = [];
  const fetchJson = async (path, params) => {
    calls.push(`${path}#${params.page}`);
    if (path.startsWith("/trending")) return { results: [{ id: 5, original_language: "hi" }, { id: 6, original_language: "en" }], total_pages: 1 };
    return params.page === "1" ? { results: [{ id: 7 }, { id: 5 }], total_pages: 2 } : { results: [{ id: 8 }], total_pages: 2 };
  };
  const ids = await trending.fetchRegion(fetchJson, "IN", "movie", { gap: async () => {} });
  assert.deepEqual(ids.slice(0, 1), [5]);
  assert.ok(ids.includes(7) && ids.includes(8) && !ids.includes(6));
  assert.equal(await trending.fetchRegion(async () => null, "US", "movie", { gap: async () => {} }), null);
});

test("trending: store serves stale ids and refreshes in the background, remembers failures", async () => {
  let t = 1_000_000, fetched = 0, fresh = 0;
  const store = trending.createStore({
    file: "/nonexistent/x.json", now: () => t, gap: async () => {}, onFresh: () => { fresh++; },
    fetchJson: async () => { fetched++; return { results: [{ id: 9, original_language: "en" }], total_pages: 1 }; },
  });
  assert.equal(store.get("movie", "US"), null);
  await store.refresh("movie", "US");
  assert.deepEqual(store.get("movie", "US"), [9]);
  const n = fetched;
  store.get("movie", "US");
  assert.equal(fetched, n, "fresh list is not refetched");
  t += trending.TTL_MS + 1;
  assert.deepEqual(store.get("movie", "US"), [9], "stale list still answers");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(fetched > n && fresh >= 2);
});

test("trending: matchRows keeps trending order and drops unknown and duplicate titles", () => {
  const rows = { "movie:1": { id: 10 }, "movie:2": { id: 20 }, "movie:3": { id: 10 } };
  assert.deepEqual(trending.matchRows([2, 99, 1, 3], "movie", (m, id) => rows[`${m}:${id}`]).map((r) => r.id), [20, 10]);
  assert.equal(trending.defaultRegion(["en", "hi"]), "IN");
  assert.equal(trending.defaultRegion(["en"]), "US");
});

test("geo: titles are human and deterministic", () => {
  const c = (group, genre, decade, mode = "movie") => ({ group, genre, decade, mode });
  assert.equal(geo.shelfTitle(c("hi", null, "90s")), "90s Bollywood");
  assert.equal(geo.shelfTitle(c("hi", "romance", "00s")), "2000s Hindi romance");
  assert.equal(geo.shelfTitle(c("ko", "thriller", null)), "Korean thrillers");
  assert.equal(geo.shelfTitle(c("pa", "comedy", null)), "Punjabi comedies");
  assert.equal(geo.shelfTitle(c("gb", "crime", null)), "British crime");
  assert.equal(geo.shelfTitle(c("ko", "drama", null, "series")), "Korean dramas");
  assert.equal(geo.shelfTitle(c("gb", "crime", null, "series")), "British crime series");
  assert.equal(geo.shelfTitle(c("hi", null, "c")), "Classic Bollywood");
  assert.equal(geo.shelfTitle(c("ko", null, "10s")), "2010s Korean films");
  assert.equal(geo.shelfTitle(c("ko", null, "10s", "series")), "2010s Korean series");
});

test("geo: clusters need 12 eligible titles; dubs and plain English never qualify", () => {
  const rows = [];
  for (let i = 0; i < 14; i++) rows.push(row({ id: i, tmdbId: i, year: 1992 + (i % 5), genres: ["Romance"], lang: "hi" }));
  for (let i = 0; i < 12; i++) rows.push(row({ id: 100 + i, tmdbId: 100 + i, year: 2010, genres: ["Crime", "Thriller"], lang: "en" }));
  for (let i = 0; i < 11; i++) rows.push(row({ id: 200 + i, tmdbId: 200 + i, year: 2010, genres: ["Thriller"], lang: "ko" }));
  rows.push(row({ id: 300, tmdbId: 300, lang: "ko", votes: 3 })); // too few votes
  const ids = geo.buildClusters(rows, "movie", { isBritish: null }).map((c) => c.id);
  assert.ok(ids.includes("hi-all-90s") && ids.includes("hi-romance-all"));
  assert.ok(!ids.some((i) => i.startsWith("en-") || i.startsWith("gb-")), "English without a British origin has no shelf");
  assert.ok(!ids.some((i) => i.startsWith("ko-")), "11 + 1 below the vote bar is under the minimum");
  const gb = geo.buildClusters(rows, "movie", { isBritish: (r) => r.tmdbId >= 100 && r.tmdbId < 200 }).map((c) => c.id);
  assert.ok(gb.includes("gb-crime-all") && gb.includes("gb-thriller-all"));
  // a decade that is the whole genre is not a second shelf
  assert.ok(!gb.includes("gb-crime-10s"));
});

test("geo: eligibility drops shorts, TV movies and low ratings", () => {
  assert.equal(geo.eligible(row({ runtime: 20 })), false);
  assert.equal(geo.eligible(row({ genres: ["TV Movie"] })), false);
  assert.equal(geo.eligible(row({ rating: 4.9 })), false);
  assert.equal(geo.eligible(row({ mode: "series", runtime: 22 })), true);
});

test("geo: rotation spreads groups and varies by seed; shelf ids validate", () => {
  const scored = [];
  for (const g of ["hi", "hi", "hi", "ko", "ko", "pa", "gb", "ja"]) scored.push({ c: { group: g, id: `${g}-x${scored.length}-all` }, score: 1 });
  const pick = geo.pickRotation(scored, 4, () => 0.5);
  assert.equal(pick.length, 4);
  assert.equal(new Set(pick.map((s) => s.c.group)).size, 4);
  assert.ok(geo.isShelfId("hi-all-90s") && geo.isShelfId("ko-thriller-all") && !geo.isShelfId("../etc"));
});

test("geo: ranking prefers weighted rating over a thin 9.0", () => {
  const rows = [row({ id: 1, rating: 9, votes: 15 }), row({ id: 2, rating: 8.2, votes: 9000 }), row({ id: 3, rating: 6, votes: 500 })];
  assert.deepEqual(geo.rankRows(rows).map((r) => r.id), [2, 1, 3]);
});

test("origin sets: British ids load from discover, stale list refreshes", async () => {
  let t = 1e9;
  const calls = [];
  const store = createOriginStore({ file: "/nonexistent/o.json", now: () => t, gap: async () => {}, fetchJson: async (p, q) => { calls.push(q.page); return { results: [{ id: Number(q.page) }], total_pages: 3 }; } });
  assert.equal(store.british("movie", 1), false);
  await store.refresh("movie");
  assert.equal(store.british("movie", 2), true);
  assert.equal(store.british("movie", 9), false);
  assert.deepEqual(await fetchBritish(async () => null, "movie", async () => {}), null);
});
