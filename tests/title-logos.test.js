const test = require("node:test");
const assert = require("node:assert/strict");
const { createLazyGate, pickLogo, logoUrl, logoBackfillCandidates, applyLogo } = require("../lib/title-logos");

const L = (file_path, iso_639_1, vote_average, width) => ({ file_path, iso_639_1, vote_average, width, height: 100 });

test("english beats null-language beats others", () => {
  const imgs = { logos: [L("/de.png", "de", 9, 900), L("/nul.png", null, 8, 800), L("/en.png", "en", 1, 400)] };
  assert.equal(pickLogo(imgs), "/en.png");
  assert.equal(pickLogo({ logos: [L("/de.png", "de", 9, 900), L("/nul.png", null, 1, 400)] }), "/nul.png");
  assert.equal(pickLogo({ logos: [L("/de.png", "de", 9, 900)] }), null);
});
test("within language: vote_average then width; narrow and non-png skipped", () => {
  const logos = [L("/a.png", "en", 5, 300), L("/b.png", "en", 5.5, 200), L("/c.png", "en", 5.5, 500),
    L("/tiny.png", "en", 10, 100), L("/x.svg", "en", 10, 900)];
  assert.equal(pickLogo({ logos }), "/c.png");
  assert.equal(pickLogo(logos), "/c.png");
});
test("empty / junk input", () => {
  for (const v of [null, undefined, {}, { logos: [] }, { logos: [null, {}] }, []]) assert.equal(pickLogo(v), null);
});
test("logoUrl", () => {
  assert.equal(logoUrl("/abc.png"), "https://image.tmdb.org/t/p/w500/abc.png");
  for (const v of [null, "", "abc.png", "/../x.png", "/a.svg", 5]) assert.equal(logoUrl(v), null);
});
test("backfill candidates: unresolved only, dedup by tmdb id, cap", () => {
  const entries = [
    ["movie:1", { source: "tmdb", tmdb_id: 10 }],
    ["movie:2", { source: "tmdb", tmdb_id: 10 }],
    ["movie:3", { source: "tmdb", tmdb_id: 11, logo: null }],
    ["movie:4", { source: "tmdb", tmdb_id: 12, logo: "/x.png" }],
    ["series:5", { source: "tmdb", tmdb_id: 10 }],
    ["live:6", { source: "tmdb", tmdb_id: 13 }],
    ["movie:7", { source: "none" }],
    ["movie:8", null],
  ];
  const c = logoBackfillCandidates({ entries });
  assert.deepEqual(c.map((x) => `${x.kind}:${x.tmdbId}:${x.keys.join("+")}`), ["movie:10:movie:1+movie:2", "series:10:series:5"]);
  assert.equal(logoBackfillCandidates({ entries, max: 1 }).length, 1);
});
test("applyLogo stores only the path string (null when none)", () => {
  const e = {};
  applyLogo(e, { images: { logos: [L("/en.png", "en", 1, 300)] } });
  assert.equal(e.logo, "/en.png");
  applyLogo(e, { images: { logos: [] } });
  assert.equal(e.logo, null);
  assert.ok(!("logos" in e));
});

test("kind comes from tmdb_kind, not the key prefix (movie key holding a TV id)", () => {
  const entries = [
    ["movie:1", { source: "tmdb", tmdb_id: 7, tmdb_kind: "series" }],
    ["movie:2", { source: "tmdb", tmdb_id: 8 }],
  ];
  const c = logoBackfillCandidates({ entries });
  assert.deepEqual(c.map((x) => `${x.kind}:${x.tmdbId}`).sort(), ["movie:8", "series:7"]);
  const { backfillCandidates } = require("../lib/new-trailers");
  const t = backfillCandidates({ entries });
  assert.deepEqual(t.map((x) => `${x.kind}:${x.tmdbId}`).sort(), ["movie:8", "series:7"]);
});
test("candidates sorted by popularity", () => {
  const entries = [["movie:1", { source: "tmdb", tmdb_id: 1, popularity: 5 }], ["movie:2", { source: "tmdb", tmdb_id: 2, popularity: 50 }]];
  assert.deepEqual(logoBackfillCandidates({ entries }).map((x) => x.tmdbId), [2, 1]);
});

test("lazy gate: global gap, one in flight per id, failure cooldown", () => {
  const g = createLazyGate({ gapMs: 300, cooldownMs: 1000 });
  assert.ok(g.tryStart("a", 1000));
  assert.ok(!g.tryStart("b", 1100), "global gap");
  assert.ok(!g.tryStart("a", 2000), "in flight");
  g.done("a");
  assert.ok(g.tryStart("a", 2000));
  g.fail("a", 2000);
  assert.ok(!g.tryStart("a", 2500), "cooldown");
  assert.ok(g.tryStart("a", 3001), "cooldown over");
});

test("original language sits between en and null; foreign others still excluded", () => {
  const { logoImageLangs } = require("../lib/title-logos");
  const logos = [L("/zh.png", "zh", 5, 600), L("/nul.png", null, 9, 900), L("/fr.png", "fr", 9, 900)];
  assert.equal(pickLogo({ logos }, "zh"), "/zh.png");
  assert.equal(pickLogo({ logos: [...logos, L("/en.png", "en", 1, 300)] }, "zh"), "/en.png");
  assert.equal(pickLogo({ logos }), "/nul.png");
  assert.equal(pickLogo({ logos: [L("/fr.png", "fr", 9, 900)] }, "zh"), null);
  assert.equal(pickLogo({ logos }, "en"), "/nul.png");
  const e = { original_language: "zh" };
  applyLogo(e, { images: { logos } });
  assert.equal(e.logo, "/zh.png");
  assert.equal(logoImageLangs("zh"), "en,zh,null");
  for (const v of ["en", null, undefined, "zho", "Z1"]) assert.equal(logoImageLangs(v), "en,null");
});

test("lazy gate: blocked() reports inflight / cooldown, not the global gap", () => {
  const g = createLazyGate({ gapMs: 300, cooldownMs: 1000 });
  assert.equal(g.blocked("a", 0), null);
  assert.equal(g.tryStart("a", 0), true);
  assert.equal(g.blocked("a", 10), "inflight");
  assert.equal(g.blocked("b", 10), null);
  g.fail("a", 20);
  assert.equal(g.blocked("a", 500), "cooldown");
  assert.equal(g.blocked("a", 1500), null);
});

test("logoUnchecked: unresolved, or an old en,null-only none for a non-English title", () => {
  const { logoUnchecked } = require("../lib/title-logos");
  assert.equal(logoUnchecked({}), true);
  assert.equal(logoUnchecked({ logo: "/a.png" }), false);
  assert.equal(logoUnchecked({ logo: null, original_language: "en" }), false);
  assert.equal(logoUnchecked({ logo: null }), false);
  assert.equal(logoUnchecked({ logo: null, original_language: "hi" }), true);
  const e = { logo: null, original_language: "hi" };
  applyLogo(e, { images: { logos: [] } });
  assert.equal(e.logo_orig, true);
  assert.equal(logoUnchecked(e), false);
  const c = logoBackfillCandidates({ entries: [["movie:1", { source: "tmdb", tmdb_id: 5, logo: null, original_language: "ta" }]] });
  assert.equal(c.length, 1);
  assert.equal(c[0].origLang, "ta");
});
