// Pure logic of the Search AI picks, Swipe to teach, "Worth it?" and the reel (docs/DISCOVER.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const d = require("../lib/discover");

const parse = (...turns) => d.parseAsk(turns, 2026);

test("ask: the headline request is understood", () => {
  const s = parse("something tense like Fauda, under 2 hours, not too grim");
  assert.equal(s.like, "fauda");
  assert.equal(s.maxRuntime, 120);
  assert.equal(s.light, true);
  assert.ok(s.excludeGenres.includes("Horror"));
  assert.ok(s.softGenres.includes("Thriller"));
  assert.deepEqual(s.genres, []);
  assert.equal(s.kind, null);
});

test("ask: follow-ups keep what came before", () => {
  const s = parse("something like Fauda", "more recent", "in Hindi");
  assert.equal(s.like, "fauda");
  assert.equal(s.minYear, 2021);
  assert.equal(s.lang, "hi");
  assert.equal(parse("like Fauda", "more recent", "even more recent").minYear, 2024);
  const swapped = parse("a hindi comedy", "in english");
  assert.equal(swapped.lang, "en");
  assert.deepEqual(swapped.genres, ["Comedy"]);
});

test("ask: kinds, years, negated genres, others", () => {
  assert.equal(parse("a short crime series").kind, "series");
  assert.equal(parse("90s movies").minYear, 1990);
  assert.equal(parse("90s movies").maxYear, 1999);
  assert.equal(parse("thrillers before 2000").maxYear, 1999);
  const s = parse("a comedy but no romance");
  assert.deepEqual(s.genres, ["Comedy"]);
  assert.ok(s.excludeGenres.includes("Romance"));
  assert.equal(parse("a drama", "show me others").others, true);
  assert.equal(parse("a drama", "show me others", "in hindi").others, false);
  assert.equal(parse("something for the kids").kids, true);
  assert.equal(parse("under 90 minutes").maxRuntime, 90);
  assert.equal(parse("an hour and a half, under an hour and a half").maxRuntime, 90);
});

test("ask: everyday phrasing is not a title or a reversed limit", () => {
  for (const q of ["I would like a thriller", "I like thrillers", "I feel like watching a thriller", "like a good thriller"]) {
    const s = parse(q);
    assert.equal(s.like, null, q);
    assert.deepEqual(s.genres, ["Thriller"], q);
  }
  assert.equal(parse("movies like A Quiet Place").like, "a quiet place");
  assert.equal(parse("I like Fauda").like, "fauda");
  assert.equal(parse("show me a comedy series").kind, "series");
  assert.equal(parse("show me a comedy").kind, null);
  for (const q of ["constructor", "something like constructor", "under constructor hours", "__proto__ toString"]) assert.doesNotThrow(() => parse(q), q);
  assert.equal(parse("no more than 2 hours").maxRuntime, 120);
  assert.equal(parse("not longer than 90 minutes").maxRuntime, 90);
  assert.equal(parse("not older than 2015").minYear, 2015);
  assert.equal(parse("not older than 2015").maxYear, null);
});

test("ask: hard limits are hard", () => {
  const m = { mode: "movie", year: 2020, genres: ["Thriller"], lang: "en", runtime: 130, cert: "R" };
  assert.equal(d.fitsSpec(parse("under 2 hours"), m), false);
  assert.equal(d.fitsSpec(parse("under 2 hours"), { ...m, runtime: 100 }), true);
  assert.equal(d.fitsSpec(parse("under 2 hours"), { ...m, runtime: null }), false);
  assert.equal(d.fitsSpec(parse("in hindi"), m), false);
  assert.equal(d.fitsSpec(parse("for the kids"), m), false);
  assert.equal(d.fitsSpec(parse("no thrillers"), m), false);
  assert.equal(d.fitsSpec(parse("comedy"), m), false);
  assert.equal(d.fitsSpec(parse("comedy"), m, { relax: true }), true);
});

test("model text is one clean line", () => {
  assert.equal(d.sanitizeLine("**Great** [film](http://x.test) see https://x.test\nnow ‮ 🎬"), "Great film see now");
  assert.ok(d.sanitizeLine("word ".repeat(100), 40).length <= 40);
  assert.equal(d.sanitizeLine(null), "");
  assert.equal(d.normTitle("The Harbor Case (2021) [4K]"), "harbor case");
});

test("quota: daily cap and per-key gap", () => {
  let t = 0;
  const q = d.createQuota({ daily: 3, minGapMs: 100, now: () => t });
  assert.equal(q.take("a"), true);
  assert.equal(q.take("a"), false);
  assert.equal(q.take("b"), true);
  t = 200;
  assert.equal(q.take("a"), true);
  t = 400;
  assert.equal(q.take("b"), false, "daily cap");
  t = 86_400_001;
  assert.equal(q.take("b"), true);
});

test("teach: spread across genres, and answers can be undone", () => {
  const cands = [];
  for (let i = 0; i < 60; i++) cands.push({ mode: i % 3 ? "movie" : "series", id: i, votes: i < 40 ? 9000 : 100, genres: [i < 40 ? "Action" : ["Comedy", "Drama", "Horror", "Romance"][i % 4]], lang: "en", year: 2000 + (i % 20) });
  const picked = d.chooseTeach(cands, { n: 12, rng: () => 0.5 });
  assert.equal(picked.length, 12);
  assert.ok(new Set(picked.map((c) => c.genres[0])).size >= 4);
  assert.equal(new Set(picked.map((c) => c.id)).size, 12);

  const st = { feedback: { up: { movie: [5] }, down: { movie: [] } }, seenSnooze: { movie: {} } };
  const before = d.applyAnswer(st, "movie", 7, "yes", 1000);
  assert.deepEqual(st.feedback.up.movie, [5, 7]);
  d.applyAnswer(st, "movie", 7, "no", 1000);
  assert.deepEqual(st.feedback.up.movie, [5]);
  assert.deepEqual(st.feedback.down.movie, [7]);
  d.applyAnswer(st, "movie", 7, "seen", 1000);
  assert.ok(st.seenSnooze.movie["7"] > 1000);
  d.restoreAnswer(st, "movie", 7, before);
  assert.deepEqual(st.feedback.up.movie, [5]);
  assert.deepEqual(st.feedback.down.movie, []);
  assert.equal(st.seenSnooze.movie["7"], undefined);

  // watch: yes + Watch Later, once; undo removes it unless it was already there.
  const st2 = { feedback: { up: { movie: [] }, down: { movie: [9] } }, seenSnooze: { movie: {} }, myList: { movie: [3] } };
  const b1 = d.applyAnswer(st2, "movie", 9, "watch", 1000);
  assert.deepEqual(st2.myList.movie, [9, 3]);
  assert.deepEqual(st2.feedback.up.movie, [9]);
  assert.deepEqual(st2.feedback.down.movie, []);
  const b2 = d.applyAnswer(st2, "movie", 9, "watch", 1000);
  assert.deepEqual(st2.myList.movie, [9, 3], "not added twice");
  d.restoreAnswer(st2, "movie", 9, b2);
  assert.deepEqual(st2.myList.movie, [9, 3], "was already in the list");
  d.restoreAnswer(st2, "movie", 9, b1);
  const bs = d.applyAnswer(st2, "movie", 11, "skip", 1000);
  assert.ok(st2.teachSkip.movie["11"] > 1000);
  assert.deepEqual(st2.feedback.up.movie, [], "skip has no taste effect");
  d.restoreAnswer(st2, "movie", 11, bs);
  assert.equal(st2.teachSkip.movie["11"], undefined);
  assert.deepEqual(st2.myList.movie, [3]);
  assert.deepEqual(st2.feedback.down.movie, [9]);
});

test("teach: the deck follows the household's languages, fame judged within a language", () => {
  const cands = [];
  for (let i = 0; i < 400; i++) cands.push({ mode: "movie", id: i, votes: 20000 - i * 30, genres: [["Drama", "Action", "Comedy"][i % 3]], lang: "en", year: 1990 + (i % 30) });
  // Hindi vote counts are far lower than Hollywood's.
  for (let i = 0; i < 120; i++) cands.push({ mode: "movie", id: 1000 + i, votes: 900 - i * 5, genres: [["Drama", "Romance", "Comedy"][i % 3]], lang: "hi", year: 1990 + (i % 30) });
  for (let i = 0; i < 20; i++) cands.push({ mode: "movie", id: 2000 + i, votes: 300 - i, genres: ["Drama"], lang: "pa", year: 2010 + (i % 10) });
  const signals = new Map([["l:hi", 33], ["l:en", 60], ["l:pa", 2]]);
  const deck = d.chooseTeach(cands, { n: 60, signals, langs: ["en", "hi", "pa", "ur"], rng: () => 0.5 });
  assert.equal(deck.length, 60);
  const share = (l) => deck.filter((c) => c.lang === l).length / deck.length;
  assert.ok(share("hi") >= 0.28, `hindi share ${share("hi")}`);
  assert.ok(share("pa") >= 0.1, `punjabi share ${share("pa")}`);
  assert.ok(share("en") >= 0.3);
  assert.equal(new Set(deck.map((c) => c.id)).size, 60);
  // Fame within the language: the best-known Hindi titles come first, not random ones.
  assert.ok(deck.filter((c) => c.lang === "hi").every((c) => c.votes > 500));

  const only = d.chooseTeach(cands, { n: 30, lang: "hi", rng: () => 0.5 });
  assert.equal(only.length, 30);
  assert.ok(only.every((c) => c.lang === "hi"));
  assert.equal(d.chooseTeach(cands, { n: 30, lang: "pa", rng: () => 0.5 }).length, 20, "few titles: all of them, no padding");
  assert.equal(d.chooseTeach(cands, { n: 5, lang: "xx" }).length, 0);
});

test("fresh feedback outranks old: newest first, once each", () => {
  const old = Array.from({ length: 112 }, (_, i) => i);
  const fresh = Array.from({ length: 20 }, (_, i) => 5000 + i);
  const list = [...old, ...fresh, 3];
  const top = d.newestFirst(list, 21);
  assert.equal(top[0], 3);
  assert.deepEqual(top.slice(1), fresh.slice().reverse());
  assert.equal(d.newestFirst(list).length, 132);
});

test("worth it: shaping, and what a kid profile gets", () => {
  assert.equal(d.shapeVerdict({ why: "" }), null);
  const v = d.shapeVerdict({ why: "A good one.", violence: "extreme", language: "mild", sex: "none", themes: "war" });
  assert.equal(v.violence, "unknown");
  const adult = d.verdictView(v, { whyYou: "Because." });
  assert.equal(adult.why, "A good one.");
  assert.equal(adult.why_you, "Because.");
  const kid = d.verdictView(v, { kid: true, whyYou: "Because." });
  assert.equal(kid.why, null);
  assert.equal(kid.why_you, null);
  assert.equal(kid.heads_up.themes, "war");
  const clean = d.shapeVerdict({ why: "Sweet.", violence: "none", language: "none", sex: "none", themes: "" });
  assert.equal(d.verdictView(clean, { kid: true }), null, "nothing to tell a parent");
  const unknown = d.shapeVerdict({ why: "Hm.", violence: "unknown", language: "unknown", sex: "unknown", themes: "" });
  assert.equal(d.verdictView(unknown, {}).heads_up, null);
});

test("reel: no duplicates, no more than asked, neighbours differ", () => {
  const cands = [];
  for (let i = 0; i < 30; i++) cands.push({ key: `k${i % 25}`, score: 5, genres: [i % 2 ? "Comedy" : "Drama"] });
  const out = d.chooseReel(cands, { n: 8, rng: () => 0.5 });
  assert.equal(out.length, 8);
  assert.equal(new Set(out.map((c) => c.key)).size, 8);
  for (let i = 1; i < out.length; i++) assert.notEqual(out[i].genres[0], out[i - 1].genres[0]);
});

test("trailer feed: buckets in turn, no duplicates, empty buckets fall through", () => {
  const mk = (b, n, g) => Array.from({ length: n }, (_, i) => ({ key: `${b}${i}`, uid: `${b}:${i}`, score: 5, genres: [g(i)] }));
  const cycle = (i) => ["Drama", "Comedy", "Action"][i % 3];
  const out = d.chooseFeed({ fresh: mk("f", 6, cycle), picks: mk("p", 8, cycle), native: mk("n", 6, cycle) }, { n: 12, rng: () => 0.5 });
  assert.equal(out.length, 12);
  assert.equal(new Set(out.map((c) => c.key)).size, 12);
  for (const b of ["fresh", "picks", "native"]) assert.ok(out.some((c) => c.bucket === b), b);
  assert.deepEqual(out.slice(0, 3).map((c) => c.bucket), ["fresh", "picks", "native"]);
  for (let i = 1; i < out.length; i++) assert.notEqual(out[i].genres[0], out[i - 1].genres[0]);
  // Same title offered by two buckets (or two trailers of one title) appears once.
  const dup = d.chooseFeed({ fresh: [{ key: "a", uid: "movie:1", score: 3, genres: ["X"] }], picks: [{ key: "a", uid: "movie:1", score: 3, genres: ["X"] }, { key: "b", uid: "movie:1", score: 3, genres: ["X"] }], native: [] }, { n: 5, rng: () => 0.5 });
  assert.equal(dup.length, 1);
  // Nothing in a bucket: the others fill the page; nothing at all: an empty page.
  const onlyPicks = d.chooseFeed({ fresh: [], picks: mk("p", 4, cycle), native: [] }, { n: 3, rng: () => 0.5 });
  assert.equal(onlyPicks.length, 3);
  assert.deepEqual(d.chooseFeed({ fresh: [], picks: [], native: [] }, { n: 5 }), []);
  // A lone genre is still offered back to back.
  assert.equal(d.chooseFeed({ fresh: [], picks: mk("p", 3, () => "Drama"), native: [] }, { n: 3 }).length, 3);
});

test("a submitted search is a request only when it reads like one", () => {
  for (const q of ["funny hindi movie", "something like Fauda", "movies like Sholay", "what should we watch?", "under 2 hours", "movie night with the kids", "korean drama"]) {
    assert.ok(d.looksLikeRequest(q), q);
  }
  for (const q of ["tom hanks", "shah rukh khan", "the lord of the rings", "american horror story", "comedy central", "dune part two", "thriller"]) {
    assert.ok(!d.looksLikeRequest(q), q);
  }
});

test("every follow-up chip refines; a new title or request does not", () => {
  for (const spec of [d.parseAsk(["a drama"]), d.parseAsk(["recent hindi light series"])]) {
    for (const s of d.followUps(spec)) assert.ok(d.isRefinement(s), s);
  }
  for (const q of ["hindi", "from the 90s", "a bit lighter", "with the kids", "make it shorter", "not too grim"]) assert.ok(d.isRefinement(q), q);
  for (const q of ["something like Fauda", "tom hanks", "her", "No Country for Old Men", "Only Murders in the Building", "Under the Skin", "After Life", "Before Sunrise", "Not Without My Daughter"]) {
    assert.ok(!d.isRefinement(q), q);
  }
});

test("who the words say is watching", () => {
  const people = [{ id: "a", nick: "Me" }, { id: "k", nick: "Vir", kid: true }, { id: "n", nick: "Anya", kid: true }];
  assert.deepEqual(d.watchersIn("movie night with the kids", people).ids, ["k", "n"]);
  for (const q of ["a movie with Vir and Anya", "movie night with Vir, Anya", "a film for Vir & Anya"]) {
    assert.deepEqual(d.watchersIn(q, people).ids, ["k", "n"], q);
  }
  assert.deepEqual(d.watchersIn("a movie for Vir", people), { ids: ["k"], rest: "a movie" });
  assert.deepEqual(d.watchersIn("something for the family", people).ids, []);
  assert.deepEqual(d.watchersIn("something fun with Vir", people), { ids: ["k"], rest: "something fun" });
  assert.deepEqual(d.watchersIn("a film for everyone", people).ids, ["a", "k", "n"]);
  assert.deepEqual(d.watchersIn("dances with wolves", people).ids, []);
});

test("worth it: the note is never cut mid-sentence", () => {
  const one = "Not quite your lane: it's darker and more nihilistic than your taste, but the smart structure rewards you.";
  const two = `${one} ${"It also runs very long and keeps going ".repeat(8)}.`;
  assert.equal(d.shapeWhyYou({ why_you: one }), one);
  assert.equal(d.shapeWhyYou({ why_you: two }), one, "only whole sentences");
  assert.equal(d.shapeWhyYou({ why_you: "and ".repeat(100) }), null, "one endless sentence: ask again");
  assert.equal(d.shapeWhyYou({ why_you: "" }), "");
  // Longer than the prompt asks, still whole.
  const long = `${"word ".repeat(45)}end.`;
  assert.equal(d.shapeWhyYou({ why_you: long }), long);
  assert.equal(d.shapeVerdict({ why: "and ".repeat(100) }), null);
  assert.equal(d.shapeVerdict({ why: two }).why, one);
  // Abbreviations and initials are not sentence ends.
  assert.equal(d.wholeSentences("Good fun. Like Dr. Strange or J. K. Rowling at their best", 40), "Good fun.");
  assert.equal(d.wholeSentences('He says "run." Then it gets loud and stays loud', 20), 'He says "run."');
  assert.equal(d.wholeSentences("A film about the U.S. Army and more words", 25), "");
  assert.equal(d.wholeSentences("Good. Think Ocean's No. 1 crew and more", 30), "Good.");
  assert.equal(d.shapeVerdict({ why: "Fine.", themes: "war, ".repeat(80) }), null, "a warning is never trimmed");
});

// ── Worth it?: the personal line must not anchor on one liked title ─────────

const likedFix = [
  { title: "Paatal Lok", mode: "series", genres: ["Crime", "Drama", "Thriller"], language: "hi", keywords: ["police", "journalist"] },
  { title: "Black Friday", mode: "film", genres: ["Crime", "Drama"], language: "hi", keywords: ["bombing", "police"] },
  { title: "The Office", mode: "series", genres: ["Comedy"], language: "en", keywords: ["office"] },
  { title: "Inception", mode: "film", genres: ["Science Fiction", "Action"], language: "en", keywords: ["dream"] },
];

test("worth: shortlist is relevance-ranked, not the global top", () => {
  const sf = d.likedShortlist(likedFix, { mode: "film", genres: ["Science Fiction", "Action"], language: "en", keywords: ["dream"] });
  assert.equal(sf[0], "Inception");
  assert.ok(!sf.includes("Paatal Lok"));
  const sitcom = d.likedShortlist(likedFix, { mode: "series", genres: ["Comedy"], language: "en", keywords: [] });
  assert.deepEqual(sitcom, ["The Office"]);
  const crime = d.likedShortlist(likedFix, { mode: "film", genres: ["Crime", "Drama"], language: "hi", keywords: ["police"] });
  assert.equal(crime[0], "Black Friday");
  assert.ok(crime.includes("Paatal Lok"));
});

test("worth: nothing close means an empty shortlist, and it is capped", () => {
  assert.deepEqual(d.likedShortlist(likedFix, { mode: "film", genres: ["Animation", "Family"], language: "fr", keywords: [] }), []);
  assert.deepEqual(d.likedShortlist([], { genres: ["Crime"] }), []);
  const many = Array.from({ length: 12 }, (_, i) => ({ title: `T${i}`, mode: "film", genres: ["Crime"], language: "hi" }));
  assert.equal(d.likedShortlist(many, { mode: "film", genres: ["Crime"], language: "hi" }).length, 4);
});

test("worth: cache version bumped so old anchored notes regenerate", () => {
  assert.ok(d.WORTH_VERSION >= 3);
});

test("worth: a language match alone does not qualify a liked title", () => {
  const comedy = d.likedShortlist(likedFix, { mode: "series", genres: ["Comedy", "Family"], language: "hi", keywords: [] });
  assert.ok(!comedy.includes("Paatal Lok"));
});
