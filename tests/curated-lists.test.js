// Curated lists (Best Picture, top rated) and "For you two": pure logic.
const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../lib/curated-lists");
const weekly = require("../lib/weekly-picks");

const row = (id, title, year, extra = {}) => ({ mode: "movie", id, title, year, rating: 8, votes: 5000, lang: "en", genres: ["Drama"], ...extra });

test("Best Picture matches by title and year, never a namesake of another year", () => {
  const rows = [
    row(1, "Parasite", 2019), row(2, "Parasite", 1982, { votes: 900 }), row(3, "Birdman or (The Unexpected Virtue of Ignorance)", 2014),
    row(4, "The Godfather", 1972), row(5, "Hamlet", 1996), row(6, "Casablanca", 1942), row(7, "Anora", 2024, { votes: 100 }),
    row(8, "Wings", 1927, { mode: "series" }),
  ];
  const got = c.bestPictureRows(rows).map((x) => x.row.id);
  assert.deepEqual(got, [1, 3, 4, 6]);
  assert.equal(c.bestPictureRows(rows)[0].award, 2019);
});

test("top rated: weighted by votes, per-language floors, native language only", () => {
  const rows = [
    row(1, "A", 2000, { rating: 8.8, votes: 90000 }), row(2, "B", 2001, { rating: 9.4, votes: 60 }),
    row(3, "C", 2002, { rating: 8.0, votes: 400, lang: "hi" }), row(4, "D", 2003, { rating: 7.0, votes: 90000 }),
    row(5, "E", 2004, { rating: 8.4, votes: 2000, lang: "hi" }), row(6, "F", 2005, { mode: "series", rating: 9 }),
  ];
  assert.deepEqual(c.topRatedRows(rows, { mode: "movie" }).map((x) => x.row.id), [1, 5, 3], "a 9.4 from 60 votes does not count; each title meets its own language floor");
  assert.deepEqual(c.topRatedRows(rows, { mode: "movie", lang: "hi" }).map((x) => x.row.id), [5, 3]);
  assert.deepEqual(c.topRatedRows(rows, { mode: "series" }).map((x) => x.row.id), [6]);
});

test("definitions: a language list per onboarded non-English language", () => {
  const ids = c.definitions(["en", "hi", "pa", "xx"]).map((d) => d.id);
  assert.deepEqual(ids, ["best-picture", "top-rated", "top-rated-hi", "top-rated-pa"]);
});

test("Home shows a list about one day in three, stable within a day", () => {
  const defs = c.definitions(["hi"]);
  let shown = 0;
  for (let i = 0; i < 90; i++) {
    const day = `2026-12-${String(1 + (i % 28)).padStart(2, "0")}-${i}`;
    const a = c.homeListOfDay(defs, "p1", day);
    assert.equal(a?.id, c.homeListOfDay(defs, "p1", day)?.id);
    if (a) shown++;
  }
  assert.ok(shown > 15 && shown < 50, String(shown));
});

test("partner: another adult only, remembered one wins, none for a child or a PIN account", () => {
  const me = { id: "a" }, wife = { id: "b" }, dad = { id: "c" }, kid = { id: "k", kidsBirthYear: 2018 };
  const adults = [me, wife, kid];
  assert.equal(c.partnerFor({ asker: me, adults, remembered: null, accountLocked: false }).partner.id, "b");
  assert.equal(c.partnerFor({ asker: me, adults: [me, wife, dad], remembered: null, accountLocked: false }), null, "two candidates: not obvious");
  const mem = c.partnerFor({ asker: me, adults: [me, wife, dad], remembered: { ids: ["c"], at: Date.now() }, accountLocked: false });
  assert.deepEqual([mem.partner.id, mem.remembered], ["c", true]);
  assert.equal(c.partnerFor({ asker: me, adults: [me, wife, dad], remembered: { ids: ["c"], at: 1 }, accountLocked: false }), null, "old choice lapses");
  assert.equal(c.partnerFor({ asker: kid, adults, remembered: null, accountLocked: false }), null);
  assert.equal(c.partnerFor({ asker: me, adults, remembered: null, accountLocked: true }), null);
  assert.equal(c.partnerFor({ asker: me, adults: [me, kid], remembered: { ids: ["k"], at: Date.now() }, accountLocked: false }), null, "a child is never a partner");
});

test("Home: the evening, or a partner chosen before", () => {
  const found = { partner: {}, remembered: false };
  assert.equal(c.onHome(found, "evening"), true);
  assert.equal(c.onHome(found, "afternoon"), false);
  assert.equal(c.onHome({ ...found, remembered: true }, "morning"), true);
  assert.equal(c.onHome(null, "evening"), false);
});

test("pair reason names a shared genre, never a title", () => {
  const t = (g) => ({ genre: (x) => (g[x] || 0) });
  assert.match(c.pairReason(row(1, "X", 2020, { genres: ["Thriller", "Drama"] }), { taste: t({ Drama: 0.9, Thriller: 0.1 }) }, { taste: t({ Drama: 0.5 }) }), /^Drama, one you both lean to$/);
  assert.equal(c.pairReason(row(1, "X", 2020, { genres: ["Horror"] }), { taste: t({}) }, { taste: t({}) }), "A film you would both like");
});

test("New for you reasons rotate over the titles the viewer loved", () => {
  const taste = weekly.tasteOf([
    { name: "Jolly LLB 3", liked: true, lang: "hi", genres: ["Comedy", "Drama"], directors: [], cast: [] },
    { name: "Special 26", liked: true, lang: "hi", genres: ["Comedy", "Drama"], directors: [], cast: [] },
  ]);
  const entries = [1, 2, 3, 4].map(() => weekly.affinity(taste, { lang: "hi", genres: ["Comedy", "Drama"], directors: [], cast: [] }));
  assert.ok(entries.every((e) => e.reason && e.anchors.length === 2));
  weekly.spreadAnchors(entries);
  const named = entries.map((e) => (/Jolly/.test(e.reason) ? "J" : "S"));
  assert.equal(named.filter((x) => x === "J").length, 2);
  assert.notEqual(named[0], named[1]);
});

test("weekly picks: one loved title is the reason for at most two picks", () => {
  const cands = new Map([1, 2, 3, 4].map((n) => [`m${n}`, { fallbackReason: `grounded ${n}` }]));
  const signal = new Map([["m100", { name: "Jolly LLB 3", liked: true }]]);
  const raw = { picks: [1, 2, 3, 4].map((n) => ({ id: `m${n}`, because: "m100", reason: `Like Jolly LLB 3 #${n}` })), shelves: [] };
  const out = weekly.validateSet(raw, cands, signal).picks.map((p) => p.reason);
  assert.deepEqual(out, ["Like Jolly LLB 3 #1", "Like Jolly LLB 3 #2", "grounded 3", "grounded 4"]);
});
