const test = require("node:test");
const assert = require("node:assert/strict");
const ts = require("../lib/taste-stats");

const en = (genres) => ({ lang: "en", genres });
const hi = (genres) => ({ lang: "hi", genres });
// A viewer shaped like a real one: mostly English crime / thriller, a fifth Hindi drama, horror thumbed down.
const likes = [...Array.from({ length: 40 }, () => en(["Crime", "Thriller", "Drama"])), ...Array.from({ length: 10 }, () => hi(["Drama", "Romance"])), ...Array.from({ length: 5 }, () => en(["Horror"]))];
const downs = [en(["Horror"]), en(["Horror", "Thriller"]), en(["Horror"]), en(["Family", "Animation"]), en(["Family"])];

test("avoided genres: only one thumbed down repeatedly and rarely up", () => {
  const st = ts.buildStats({ likes, downs });
  const avoided = ts.avoidedGenres(st);
  assert.ok(avoided.has("Horror"));
  assert.ok(!avoided.has("Thriller"), "one thumbs-down among many thumbs-up is not an avoidance");
  assert.ok(!avoided.has("Family"), "two thumbs-down are not enough");
  assert.equal(ts.avoidedGenres(ts.buildStats({ likes, downs: downs.slice(0, 2) })).size, 0, "fewer than three thumbs-down: no verdict");
});

test("fit: language and genre shares lead, an avoided genre sinks, quality only nudges", () => {
  const st = ts.buildStats({ likes, downs });
  const crime = ts.fitScore(st, { lang: "en", genres: ["Crime", "Thriller"], rating: 7, votes: 1000 });
  const hindi = ts.fitScore(st, { lang: "hi", genres: ["Drama", "Romance"], rating: 7, votes: 1000 });
  const korean = ts.fitScore(st, { lang: "ko", genres: ["Musical"], rating: 7, votes: 1000 });
  const horror = ts.fitScore(st, { lang: "en", genres: ["Horror"], rating: 7, votes: 1000 });
  assert.ok(crime > hindi && hindi > korean);
  assert.ok(horror < crime - 0.8, "horror is dropped below crime although both are English and liked");
  assert.equal(ts.fitScore(ts.buildStats({}), { lang: "en", genres: ["Drama"] }), 0, "no taste, no fit");
});

test("pool seats follow the language mix: Hindi keeps its share although English ranks higher", () => {
  const st = ts.buildStats({ likes, downs: [] });
  const rows = [
    ...Array.from({ length: 120 }, (_, i) => ({ lang: "en", id: `e${i}` })),
    ...Array.from({ length: 40 }, (_, i) => ({ lang: "hi", id: `h${i}` })),
  ];
  const out = ts.pickByLanguage(rows, st, 80);
  assert.equal(out.length, 80);
  assert.ok(out.filter((r) => r.lang === "hi").length >= Math.floor(80 * (10 / 55) * 0.8), "Hindi holds a fifth of the taste");
  // Order is the caller's best-first order.
  assert.deepEqual(out.map((r) => r.id), rows.filter((r) => out.includes(r)).map((r) => r.id));
  // Nothing to reserve with no taste: plain top of the list.
  assert.deepEqual(ts.pickByLanguage(rows, ts.buildStats({}), 3).map((r) => r.id), ["e0", "e1", "e2"]);
});

test("recent first, then an even spread of the older ones; duplicates once", () => {
  const list = Array.from({ length: 100 }, (_, i) => i + 1); // oldest first
  list.push(50); // liked again later: counts as new
  const out = ts.recentThenSpread(list, 20, 10);
  assert.equal(out.length, 30);
  assert.deepEqual(out.slice(0, 3), [50, 100, 99]);
  assert.equal(new Set(out).size, 30);
  const older = out.slice(20);
  assert.ok(older.some((x) => x < 15) && older.some((x) => x > 55), "the spread reaches the oldest and the middle");
  assert.deepEqual(ts.recentThenSpread([1, 2, 3], 20, 10), [3, 2, 1]);
  assert.deepEqual(ts.recentThenSpread([], 20, 10), []);
});

test("the model sees the whole picture in one line", () => {
  const line = ts.describe(ts.buildStats({ likes, downs }), 55);
  assert.match(line, /English \d+%, Hindi \d+%/);
  assert.match(line, /Crime/);
  assert.match(line, /Keeps thumbing down: Horror/);
  assert.equal(ts.describe(ts.buildStats({}), 0), "");
});
