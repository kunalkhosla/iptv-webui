const { test } = require("node:test");
const assert = require("node:assert");
const { ambiguousTitles, labelReplacer, overrideInfo, overrideItem } = require("../lib/title-labels");
const { normalizeOverrides, overrideNames } = require("../lib/tmdb-guard-view");

const tm = (id, year, cc) => ({ source: "tmdb", tmdb_id: id, year, origin_country: cc });
const entries = { 1: tm(2316, "2005", "US"), 2: tm(2996, "2001", "GB"), 3: tm(256480, "2024", "AU"), 4: tm(9, "2010", "US"), 5: tm(9, "2010", "US") };
const of = (s) => entries[s.id] || null;

test("same-named series get country and year; unique and same-title copies do not", () => {
  const items = [
    { id: 1, name: "The Office" }, { id: 2, name: "The  office" }, { id: 3, name: "The Office" },
    { id: 6, name: "The Office (Hindi)" }, { id: 4, name: "Twin" }, { id: 5, name: "Twin" },
  ];
  const r = ambiguousTitles("series", items, of);
  assert.deepStrictEqual(r.map((x) => x.label), ["The Office (US, 2005)", "The  office (UK, 2001)", "The Office (AU, 2024)"]);
});

test("movies are labelled by year; a year already in the name is not repeated; missing country is flagged", () => {
  assert.deepStrictEqual(ambiguousTitles("movie", [{ id: 90, name: "Heat", year: "1986" }, { id: 91, name: "Heat", year: "1995-12-15" }], () => null).map((x) => x.label), ["Heat (1986)", "Heat (1995)"]);
  assert.deepStrictEqual(ambiguousTitles("movie", [{ id: 90, name: "Blind (2023)" }, { id: 91, name: "Blind (2023)" }], (s) => tm(s.id, "2023")).map((x) => x.label), ["Blind (2023)", "Blind (2023)"]);
  assert.ok(ambiguousTitles("series", [{ id: 1, name: "X" }, { id: 2, name: "X" }], (s) => ({ source: "tmdb", tmdb_id: s.id, year: "2000" }))[0].needsCountry);
});

test("replacer renames only when id and text both match, without mutating", () => {
  const payload = { items: [{ id: 3, name: "The Office" }, { id: 7, name: "The Office" }, { series_id: 3, title: "The Office" }, { id: 3, name: "Other" }, { name: "The Office" }] };
  const out = JSON.parse(JSON.stringify(payload, labelReplacer((id, t) => (id === "3" && t === "The Office" ? "The Office (AU, 2024)" : null))));
  assert.deepStrictEqual(out.items.map((x) => x.name || x.title), ["The Office (AU, 2024)", "The Office", "The Office (AU, 2024)", "Other", "The Office"]);
  assert.strictEqual(payload.items[0].name, "The Office");
});

const entry = { tmdb_id: 256480, tmdb_title: "The Office", release_date: "2024-10-18", year: "2024", plot: "AU plot", rating: 5.6, poster_path: "/p.jpg", cast: [{ name: "Felicity Ward" }], genres: ["Comedy"], trailer_key: "k" };

test("override replaces listing info and keeps episodes", () => {
  const v = { info: { name: "The Office", plot: "US plot", cast: "Rainn Wilson", releaseDate: "2005-03-24", cover: "x" }, episodes: { 1: [{ id: "414458" }] } };
  const out = overrideInfo(v, entry, { imageBase: "https://i" });
  assert.deepStrictEqual([out.info.plot, out.info.cast, out.info.releaseDate, out.info.cover], ["AU plot", "Felicity Ward", "2024-10-18", "https://i/w500/p.jpg"]);
  assert.strictEqual(out.episodes, v.episodes);
  assert.strictEqual(v.info.plot, "US plot");
  assert.strictEqual(overrideInfo(v, null), v);
  const item = { id: 10491, name: "The Office", year: "2005-03-24", plot: "US plot", icon: "x", tmdb_id: 2316 };
  overrideItem(item, entry, { imageBase: "https://i" });
  assert.deepStrictEqual([item.id, item.year, item.plot, item.tmdb_id, item.rating], [10491, "2024-10-18", "AU plot", 256480, "5.6"]);
});

test("override file accepts ids and {tmdb_id, name}", () => {
  const raw = { "series:403": 2316, "series:2245": { tmdb_id: 90762, name: " The Office " }, "movie:1": null, junk: 4 };
  assert.deepStrictEqual(normalizeOverrides(raw), { "series:403": 2316, "series:2245": 90762, "movie:1": null });
  assert.deepStrictEqual(overrideNames(raw), { "series:2245": "The Office" });
});

test("an override can be cleared: the panel's own fields come back", () => {
  const { restoreItem } = require("../lib/title-labels");
  const item = { id: 1, name: "Panel", year: "2005", plot: "p", rating: "9", icon: "i" };
  overrideItem(item, entry, { name: "Pinned", imageBase: "https://i" });
  overrideItem(item, entry, { name: "Pinned", imageBase: "https://i" });
  restoreItem(item);
  assert.deepStrictEqual(item, { id: 1, name: "Panel", year: "2005", plot: "p", rating: "9", icon: "i", tmdb_id: 256480 });
});
