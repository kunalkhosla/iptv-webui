const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sp = require("../lib/skip-points");

const ch = (list) => list.map(([s, e, t]) => ({ start_time: String(s), end_time: String(e), tags: { title: t } }));

test("normaliseChapters: sorts, drops junk, keeps titles", () => {
  const r = sp.normaliseChapters([{ start_time: "50", end_time: "60", tags: { title: "B" } }, { start_time: "x", end_time: "1" }, { start_time: "0", end_time: "50" }]);
  assert.deepEqual(r.map((c) => c.start), [0, 50]);
  assert.equal(r[1].title, "B");
  assert.deepEqual(sp.normaliseChapters(null), []);
});

test("episode chapters: intro, recap, credits, post-credits", () => {
  const c = sp.normaliseChapters(ch([[0, 40, "Recap"], [40, 130, "Opening Credits"], [130, 2600, "Chapter 3"], [2600, 2690, "End Credits"], [2690, 2760, "Post-Credits Scene"]]));
  const r = sp.fromChapters(c, 2760, { isEpisode: true });
  assert.deepEqual(r.intro, { start: 40, end: 130 });
  assert.deepEqual(r.recap, { start: 0, end: 40 });
  assert.equal(r.creditsStart, 2600);
  assert.equal(r.postCreditsStart, 2690);
  assert.equal(r.featureStart, null);
});

test("movie chapters: studio logos + opening credits lead to the feature", () => {
  const c = sp.normaliseChapters(ch([[0, 45, "Studio Logos"], [45, 150, "Opening Credits"], [150, 3000, "Chapter 1"], [3000, 6800, "Chapter 2"], [6800, 7200, "End Credits"]]));
  const r = sp.fromChapters(c, 7200, { isEpisode: false });
  assert.equal(r.featureStart, 150);
  assert.equal(r.creditsStart, 6800);
  assert.equal(r.intro, null);
});

test("movie chapters: explicit Main Title chapter wins; plain numbered chapters give nothing", () => {
  const a = sp.fromChapters(sp.normaliseChapters(ch([[0, 20, "Logos"], [20, 70, "Cold open"], [70, 300, "Main Title"], [300, 7000, "x"]])), 7000);
  assert.equal(a.featureStart, 70);
  const b = sp.fromChapters(sp.normaliseChapters(ch([[0, 600, "Chapter 1"], [600, 1200, "Chapter 2"]])), 7200);
  assert.deepEqual(b, { intro: null, recap: null, featureStart: null, creditsStart: null, postCreditsStart: null });
  assert.equal(sp.fromChapters([], 100).featureStart, null);
});

test("opening chapter that is huge or late is not a feature start", () => {
  const late = sp.fromChapters(sp.normaliseChapters(ch([[0, 3000, "Opening credits"], [3000, 7000, "x"]])), 7200);
  assert.equal(late.featureStart, null);
  // 'Opening credits' in the last half is not the end credits either
  const c = sp.fromChapters(sp.normaliseChapters(ch([[0, 3000, "x"], [4000, 4100, "Opening Credits"]])), 7200, { isEpisode: true });
  assert.equal(c.creditsStart, null);
});

test("learned intro: median window, per season, spread guard, bad spans refused", () => {
  const st = sp.createSkipStore({});
  assert.equal(st.addIntro("a", "series:1", 1, 60, 62), false);
  assert.equal(st.addIntro("a", "series:1", 1, -5, 40), false);
  assert.equal(st.introFor("a", "series:1", 1), null);
  st.addIntro("a", "series:1", 1, 100, 160);
  st.addIntro("a", "series:1", 1, 104, 164);
  st.addIntro("a", "series:1", 1, 96, 158);
  assert.deepEqual(st.introFor("a", "series:1", 1), { start: 85, end: 160, n: 3 });
  // another season of the same show falls back to the pooled marks
  assert.equal(st.introFor("a", "series:1", 2).n, 3);
  // another account sees nothing
  assert.equal(st.introFor("b", "series:1", 1), null);
  // a season with its own marks uses only those
  st.addIntro("a", "series:1", 2, 30, 80);
  assert.deepEqual(st.introFor("a", "series:1", 2), { start: 15, end: 80, n: 1 });
  st.clearIntro("a", "series:1");
  assert.equal(st.introFor("a", "series:1", 1), null);
});

test("learned intro: marks that disagree about the end give no window", () => {
  const st = sp.createSkipStore({});
  st.addIntro("a", "g", 1, 10, 60); st.addIntro("a", "g", 1, 10, 100); st.addIntro("a", "g", 1, 10, 140);
  assert.equal(st.introFor("a", "g", 1), null);
});

test("start points: set, read, clear, validate", () => {
  const st = sp.createSkipStore({});
  assert.equal(st.setStart("a", "movie:7", 3), false);
  assert.equal(st.setStart("a", "movie:7", "abc"), false);
  assert.equal(st.setStart("a", "movie:7", 142.34), true);
  assert.equal(st.startFor("a", "movie:7"), 142.3);
  assert.equal(st.startFor("b", "movie:7"), null);
  st.setStart("a", "movie:7", null);
  assert.equal(st.startFor("a", "movie:7"), null);
});

test("store persists to disk", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "skp-")), "x", "skip.json");
  const a = sp.createSkipStore({ file: f });
  a.setStart("a", "movie:9", 90); a.addIntro("a", "g", 1, 20, 70);
  a.saveNow();
  const b = sp.createSkipStore({ file: f });
  assert.equal(b.startFor("a", "movie:9"), 90);
  assert.equal(b.introFor("a", "g", 1).n, 1);
});

test("a cold open is not the intro; the Intro chapter after it is", () => {
  const c = sp.normaliseChapters(ch([[0, 30, "Cold Open"], [30, 75, "Intro"], [75, 530, "Part 1"], [530, 600, "End Credits"]]));
  const r = sp.fromChapters(c, 600, { isEpisode: true });
  assert.deepEqual(r.intro, { start: 30, end: 75 });
  assert.equal(r.creditsStart, 530);
});

test("film chapters: Epilogue is not a post-credits scene; Introduction is not an opening", () => {
  const e = sp.fromChapters(sp.normaliseChapters(ch([[0, 6000, "Part"], [6000, 6600, "Epilogue"], [6600, 7000, "End Credits"]])), 7000);
  assert.equal(e.postCreditsStart, null);
  assert.equal(e.creditsStart, 6600);
  const i = sp.fromChapters(sp.normaliseChapters(ch([[0, 600, "Introduction"], [600, 7000, "Rest"]])), 7000);
  assert.equal(i.featureStart, null);
});

test("marks need real numbers", () => {
  const st = sp.createSkipStore({});
  assert.equal(st.addIntro("a", "g", 1, null, 60), false);
  assert.equal(st.addIntro("a", "g", 1, "10", 60), false);
  assert.equal(st.setStart("a", "movie:1", NaN), false);
});
