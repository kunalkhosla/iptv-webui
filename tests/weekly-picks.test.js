const test = require("node:test");
const assert = require("node:assert/strict");
const w = require("../lib/weekly-picks");

test("schedule parsing defaults to Friday 17:00", () => {
  assert.deepEqual(w.parseSchedule(undefined, undefined), { dow: 5, hour: 17, minute: 0 });
  assert.deepEqual(w.parseSchedule("Saturday", "9:30"), { dow: 6, hour: 9, minute: 30 });
  assert.deepEqual(w.parseSchedule("nope", "99:99"), { dow: 5, hour: 17, minute: 0 });
});

test("current slot is the last scheduled moment", () => {
  const s = w.parseSchedule("fri", "17:00");
  // Friday 2026-12-04.
  assert.deepEqual(w.currentSlot({ y: 2026, m: 12, d: 4, hour: 17, minute: 0, dow: 5 }, s), { key: "2026-12-04", nextKey: "2026-12-11", ageMs: 0 });
  assert.equal(w.currentSlot({ y: 2026, m: 12, d: 4, hour: 16, minute: 59, dow: 5 }, s).key, "2026-11-27");
  const tue = w.currentSlot({ y: 2026, m: 12, d: 8, hour: 9, minute: 0, dow: 2 }, s);
  assert.equal(tue.key, "2026-12-04");
  assert.ok(tue.ageMs > w.PUSH_WINDOW_MS);
});

test("manual refresh: 24 h cooldown, two a week", () => {
  const e = {};
  const t0 = 1e12;
  assert.equal(w.refreshState(e, "a", t0).allowed, true);
  w.noteRefresh(e, "a", t0);
  assert.deepEqual(w.refreshState(e, "a", t0 + 3600e3), { allowed: false, retryAt: t0 + 86400e3 });
  assert.equal(w.refreshState(e, "a", t0 + 86400e3).allowed, true);
  w.noteRefresh(e, "a", t0 + 86400e3);
  assert.equal(w.refreshState(e, "a", t0 + 3 * 86400e3).allowed, false);
  assert.equal(w.refreshState(e, "b", t0 + 3 * 86400e3).allowed, true);
  assert.equal(w.backoffMs(1), 3600e3);
  assert.equal(w.backoffMs(99), 86400e3);
});

test("model output: unknown ids dropped, reasons need a real source, small shelves hidden", () => {
  const cands = new Map();
  for (let i = 1; i <= 40; i++) cands.set(`m${i}`, { fallbackReason: "Well rated drama" });
  for (let i = 1; i <= 8; i++) cands.set(`s${i}`, { fallbackReason: "Well rated comedy" });
  const signal = new Map([["m100", { name: "Old Favourite", liked: true }]]);
  const ids = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `m${a + i}`);
  const out = w.validateSet({
    picks: [
      { id: "m1", because: "m100", reason: "Same warmth as Old Favourite." },
      { id: "m2", because: "m999", reason: "Because you watched something imaginary" },
      { id: "m1", because: "m100", reason: "dup" },
      { id: "m777", because: "m100", reason: "not in the catalog" },
      { id: "s1", because: "m100", reason: "" },
    ],
    shelves: [
      { title: "Good", ids: [...ids(10, 17), "m555", "m10", "m1"] },
      { title: "Too small", ids: [...ids(20, 24), "m888", "m889"] },
      { title: "Mixed", ids: ["m30", "s2", "s3", "s4", "s5", "s6", "s7"] },
      { title: "good", ids: ids(30, 39) },
    ],
  }, cands, signal);
  assert.deepEqual(out.picks, [
    { mode: "movie", id: 1, reason: "Same warmth as Old Favourite" },
    { mode: "movie", id: 2, reason: "Well rated drama" },
    { mode: "series", id: 1, reason: "Because you liked Old Favourite" },
  ]);
  assert.deepEqual(out.shelves.map((s) => [s.title, s.mode, s.ids.length]), [["Good", "movie", 8], ["Mixed", "series", 6]]);
  assert.deepEqual(w.validateSet(null, cands, signal), { picks: [], shelves: [] });
});

test("affinity cites the viewer's own titles", () => {
  const taste = w.tasteOf([{ name: "Heat", liked: false, lang: "en", genres: ["Crime", "Thriller"], directors: ["Michael Mann"], cast: [{ name: "Al Pacino" }] }]);
  assert.equal(w.affinity(taste, { lang: "en", genres: [], directors: ["Michael Mann"] }).reason, "From the director of Heat");
  assert.equal(w.affinity(taste, { lang: "fr", genres: [], cast: ["Al Pacino"] }).reason, "Al Pacino again, as in Heat");
  assert.equal(w.affinity(taste, { lang: "en", genres: ["Crime", "Thriller"] }).reason, "Like Heat, which you finished");
  assert.equal(w.affinity(taste, { lang: "ko", genres: ["Romance"] }).reason, null);
  assert.equal(w.affinity(w.tasteOf([]), { lang: "en", genres: ["Crime"] }).reason, null);
});

test("hidden gems: quality floors and a spread of languages", () => {
  assert.equal(w.isGem({ rating: 7.5, vote_count: 400, original_language: "en" }), true);
  assert.equal(w.isGem({ rating: 7.5, vote_count: 100, original_language: "en" }), false);
  assert.equal(w.isGem({ rating: 7.5, vote_count: 15, original_language: "pa" }), true);
  assert.equal(w.isGem({ rating: 8.5, vote_count: 20000, original_language: "en" }), false);
  assert.equal(w.isGem({ rating: 6.9, vote_count: 900, original_language: "en" }), false);
  assert.equal(w.isGem({ rating: 10, vote_count: 900, original_language: "en" }), false);
  const list = [];
  for (const lang of ["en", "hi", "pa", "ko"]) for (let i = 0; i < 20; i++) list.push({ lang, i });
  const rng = () => 0.3;
  const out = w.rotateGems(list, rng, 20);
  assert.equal(out.length, 20);
  assert.equal(new Set(out).size, 20);
  for (const lang of ["en", "hi", "pa", "ko"]) assert.ok(out.some((x) => x.lang === lang), lang);
  assert.equal(w.rotateGems(list, rng, 1000).length, 80);
  assert.equal(w.rotateGems([{ lang: "ko" }], rng).length, 1);
  assert.deepEqual(w.rotateGems([], rng), []);
});

test("series first seen: the first pass and bulk imports are not arrivals", () => {
  const store = { seeded: false, ids: {} };
  const base = Array.from({ length: 5000 }, (_, i) => String(i));
  assert.equal(w.noteFirstSeen(store, base, 10), true);
  assert.equal(store.ids["0"], 0);
  assert.equal(w.noteFirstSeen(store, base, 20), false);
  w.noteFirstSeen(store, [...base, "9001"], 30);
  assert.equal(store.ids["9001"], 30);
  w.noteFirstSeen(store, Array.from({ length: 900 }, (_, i) => `x${i}`), 40);
  assert.equal(store.ids.x5, 0);
});

test("push text links to titles", () => {
  const p = w.pushText([{ name: "A", link: "https://k.example/open/movie/1" }, { name: "B", link: "" }, { name: "C", link: "https://k.example/open/series/3" }, { name: "D" }], "Sam");
  assert.equal(p.title, "This week's picks for Sam");
  assert.equal(p.message, "A, B, C and 1 more");
  assert.equal(p.link, "https://k.example/open/movie/1");
  assert.deepEqual(p.actions.map((a) => a.uri), ["https://k.example/open/movie/1", "https://k.example/open/series/3"]);
});

test("the weekly call goes through the Claude Code CLI backend", async (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = require("./fake-claude").install(dir);
  Object.assign(process.env, { CLAUDE_CODE_OAUTH_TOKEN: "fake-token", AI_CLI_BIN: fake.bin });
  const ai = require("../lib/ai");
  assert.equal(ai.backendName(), "cli");
  const out = await ai.buildWeeklySet({
    signal: [{ id: "m1", line: "Old @ Favourite (1999) liked" }],
    candidates: [{ id: "m2", line: "New One (2020) Drama [en] 7.5" }],
  });
  assert.deepEqual(out, { picks: [{ id: "m2", because: "m1", reason: "Close to Old @ Favourite" }], shelves: [] });
  const [start] = fake.starts();
  assert.equal(start.argv[start.argv.indexOf("--model") + 1], "haiku", "the cheap model");
});

test("a shelf named for a genre keeps only titles of that genre", () => {
  const cands = new Map();
  const add = (ref, genres) => cands.set(ref, { fallbackReason: "x", genres });
  for (let i = 1; i <= 8; i++) add(`m${i}`, ["War", "Drama"]);
  for (let i = 9; i <= 14; i++) add(`m${i}`, ["Animation", "Family"]);
  for (let i = 15; i <= 22; i++) add(`m${i}`, ["Crime", "Thriller"]);
  for (let i = 23; i <= 30; i++) add(`m${i}`, undefined);
  const ids = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `m${a + i}`);
  const out = w.validateSet({
    picks: [],
    shelves: [
      { title: "Prestige war & political thrillers", ids: [...ids(1, 14), ...ids(15, 16)] },
      { title: "International crime sagas", ids: ids(9, 14) },
      { title: "Slow nights in", ids: [...ids(9, 14), ...ids(17, 18)] },
      { title: "Crime nights", ids: ids(23, 30) },
    ],
  }, cands, new Map());
  const byTitle = Object.fromEntries(out.shelves.map((s) => [s.title, s.ids]));
  assert.deepEqual(byTitle["Prestige war & political thrillers"], [1, 2, 3, 4, 5, 6, 7, 8, 15, 16], "animation and family titles are left out");
  assert.ok(!byTitle["International crime sagas"], "nothing of that genre left: no shelf");
  assert.equal(byTitle["Slow nights in"]?.length, 8, "a name without a genre word checks nothing");
  assert.equal(byTitle["Crime nights"]?.length, 8, "titles with no genres on record are not judged");
  assert.deepEqual([...w.shelfGenres("Prestige war & political thrillers")].sort(), ["Thriller", "War", "War & Politics"]);
});
