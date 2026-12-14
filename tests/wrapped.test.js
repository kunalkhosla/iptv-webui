// Khouch Wrapped aggregation on crafted histories (lib/wrapped.js, docs/WRAPPED.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("../lib/wrapped");

const TZ = "America/New_York";
const at = (iso) => Date.parse(iso); // EST in winter: UTC-5
const META = {
  "movie:1": { name: "Heat", genres: ["Crime", "Thriller"], lang: "en", runtime: 170, cast: ["Al Pacino", "Robert De Niro"], directors: ["Michael Mann"], cert: "R" },
  "movie:2": { name: "Casino", genres: ["Crime", "Drama"], lang: "en", runtime: 180, cast: ["Robert De Niro"], directors: ["Martin Scorsese"], cert: "R" },
  "movie:3": { name: "Sholay", genres: ["Action", "Drama"], lang: "hi", runtime: 200, cast: [], directors: [], cert: "PG" },
  "movie:4": { name: "Shrek", genres: ["Animation", "Family"], lang: "en", runtime: 90, cast: ["Mike Myers"], directors: [], cert: "PG" },
  "series:10": { name: "Mindhunter", genres: ["Crime", "Drama"], lang: "en", runtime: 60, cast: ["Jonathan Groff"], directors: [], cert: "TV-MA" },
  "series:11": { name: "Bluey", genres: ["Animation", "Family"], lang: "en", runtime: 8, cast: [], directors: [], cert: "TV-Y" },
};
const resolve = (m, id) => META[`${m}:${id}`] || null;
const state = (over = {}) => ({ recents: { movie: [], series: [] }, watched: [], progress: {}, lastEpisode: {}, playLog: [], feedback: { up: { movie: [], series: [] } }, watchTime: {}, ...over });
const opts = (extra = {}) => ({ year: 2026, tz: TZ, resolve, ...extra });
const ep = (id, sid, t, s = 1, e = 1) => ({ k: `series:${id}`, sid, s, e, t });
const mv = (id, t) => ({ k: `movie:${id}`, t });

test("totals: finished = runtime, unfinished = position, unknown = half; other years ignored", () => {
  const st = state({
    playLog: [mv(1, at("2026-03-01T01:00:00Z")), mv(2, at("2026-03-02T20:00:00Z")), mv(3, at("2026-03-03T20:00:00Z")), mv(4, at("2025-12-31T20:00:00Z"))],
    watched: ["movie:1"],
    progress: { "movie:2": { p: 3600, d: 10800, t: 1 } },
  });
  const a = W.analyze(st, opts());
  // Heat 170 min + Casino 60 min + Sholay half of 200 min = 330 min
  assert.equal(Math.round(a.total / 60), 330);
  assert.equal(a.list.length, 3);
  assert.equal(a.measuredSecs, 0);
});

test("measured ticks beat the estimate and are reported", () => {
  const st = state({ playLog: [mv(1, at("2026-03-01T20:00:00Z"))], watched: ["movie:1"], watchTime: { 2026: { t: { "movie:1": 5400 }, n: { "movie:1": 2 } } } });
  const v = W.profileView(W.analyze(st, opts()), {});
  assert.equal(v.hours, 1.5);
  assert.equal(v.accuracy.measuredShare, 1);
});

test("recordTick counts forward-moving time only", () => {
  const st = state();
  const now = Date.now();
  assert.equal(W.recordTick(st, "p", { mode: "movie", id: 1, position: 100, now, year: 2026 }), 0);
  assert.equal(Math.round(W.recordTick(st, "p", { mode: "movie", id: 1, position: 110, now: now + 10_000, year: 2026 })), 10);
  assert.equal(W.recordTick(st, "p", { mode: "movie", id: 1, position: 3000, now: now + 20_000, year: 2026 }), 0); // seek
  assert.equal(W.recordTick(st, "p", { mode: "movie", id: 1, position: 3010, now: now + 400_000, year: 2026 }), 0); // long gap
  assert.equal(Math.round(st.watchTime[2026].t["movie:1"]), 10);
  W.recordPlay(st, { mode: "movie", id: 1, year: 2026 });
  W.recordPlay(st, { mode: "movie", id: 1, year: 2026 });
  assert.equal(st.watchTime[2026].n["movie:1"], 2);
  assert.deepEqual(W.normalizeWatchTime({ 2026: { t: { "movie:1": 10.4, bad: 5 }, n: { "movie:1": 2 } }, x: 1 }), { 2026: { t: { "movie:1": 10 }, n: { "movie:1": 2 } } });
});

test("top titles by time, series grouped, genres, languages", () => {
  const st = state({
    playLog: [mv(1, at("2026-05-01T20:00:00Z")), mv(3, at("2026-05-02T20:00:00Z")),
      ep(100, 10, at("2026-06-01T20:00:00Z"), 1, 1), ep(101, 10, at("2026-06-01T21:00:00Z"), 1, 2), ep(102, 10, at("2026-06-01T22:00:00Z"), 1, 3)],
    watched: ["movie:1", "movie:3", "100", "101", "102"],
  });
  const v = W.profileView(W.analyze(st, opts()), {});
  assert.equal(v.level, "full");
  assert.deepEqual(v.topTitles.map((t) => t.name), ["Sholay", "Mindhunter", "Heat"]);
  assert.equal(v.topTitles[1].episodes, 3);
  assert.equal(v.genres[0].name, "Drama");
  assert.equal(v.languages[0].code, "en");
  assert.equal(v.languages.find((l) => l.code === "hi").pct, 36);
  assert.equal(v.counts.movies, 2);
  assert.equal(v.counts.series, 1);
  assert.equal(v.counts.episodes, 3);
});

test("busiest month / weekday / hour, night owl, spill past midnight", () => {
  // 2026-01-03 is a Saturday. 23:00 EST = 04:00Z. Heat 170 min runs 23:00-01:50.
  const st = state({ playLog: [mv(1, at("2026-01-03T04:00:00Z"))], watched: ["movie:1"] });
  const a = W.analyze(st, opts());
  const v = W.profileView(a, {});
  assert.equal(v.level, "small"); // 2.8 h
  assert.equal(v.busiest.month.name, "January");
  assert.equal(v.busiest.weekday.name, "Saturday");
  assert.equal(Math.round(a.hourSecs[23] / 60), 60);
  assert.equal(Math.round(a.hourSecs[0] / 60), 60);
  assert.equal(Math.round(a.hourSecs[1] / 60), 50);
});

test("full recap: night owl, binge, streak, people, first / last, labels", () => {
  const log = [];
  const watched = [];
  // five nights in a row, Heat then Casino starting 22:30 EST (03:30Z next day)
  for (let d = 5; d <= 9; d++) { log.push(mv(1, at(`2026-02-0${d}T03:30:00Z`) + d)); }
  log.push(mv(2, at("2026-02-10T03:30:00Z")));
  // a binge of four Mindhunter episodes
  for (let i = 0; i < 4; i++) { log.push(ep(200 + i, 10, at("2026-04-04T17:00:00Z") + i * 3600_000, 1, i + 1)); watched.push(String(200 + i)); }
  watched.push("movie:1", "movie:2");
  const st = state({ playLog: log.sort((x, y) => y.t - x.t).filter((e, i, a) => a.findIndex((x) => x.k === e.k) === i), watched, feedback: { up: { movie: new Array(12).fill(1), series: [] } } });
  const v = W.profileView(W.analyze(st, opts()), { nick: "A" });
  assert.equal(v.level, "full");
  assert.ok(v.nightOwl.share >= 0.35, `night share ${v.nightOwl.share}`);
  assert.equal(v.binge.plays, 4);
  assert.equal(v.binge.title.name, "Mindhunter");
  assert.equal(v.actor.name, "Robert De Niro");
  assert.equal(v.actor.titles, 2);
  assert.equal(v.director, undefined);
  assert.equal(v.first.name, "Heat");
  assert.equal(v.last.name, "Mindhunter");
  assert.ok(v.labels.some((l) => l.id === "night-owl"));
  assert.ok(v.labels.some((l) => l.id === "binge"));
  assert.ok(v.labels.length <= 3);
  assert.equal(v.labels[0].title, "Crime thriller addict");
  assert.match(v.headline, /hours across/);
});

test("streak counts consecutive local days (not UTC days)", () => {
  // 20:00 EST on the 5th is 01:00Z on the 6th; each is a different UTC day but consecutive local days
  const log = [mv(1, at("2026-02-06T01:00:00Z")), mv(2, at("2026-02-07T01:00:00Z")), mv(3, at("2026-02-08T01:00:00Z")), mv(4, at("2026-02-10T01:00:00Z"))];
  const st = state({ playLog: log, watched: ["movie:1", "movie:2", "movie:3", "movie:4"] });
  const a = W.analyze(st, opts());
  // nothing runs past midnight: days Feb 5, 6, 7 then Feb 9
  assert.equal(a.streak.days, 3);
  assert.equal(a.streak.from, "2026-02-05");
});

test("re-watched uses play starts", () => {
  const st = state({ playLog: [mv(1, at("2026-02-06T20:00:00Z")), mv(3, at("2026-02-07T20:00:00Z"))], watched: ["movie:1", "movie:3"], watchTime: { 2026: { t: {}, n: { "movie:3": 3 } } } });
  const v = W.profileView(W.analyze(st, opts()), {});
  assert.equal(v.rewatched.name, "Sholay");
  assert.equal(v.rewatched.times, 3);
});

test("not enough: under 1 hour gives level none and nothing else; 1-5 hours gives the small recap", () => {
  const none = W.profileView(W.analyze(state({ playLog: [ep(1, 11, at("2026-02-06T20:00:00Z"))], watched: ["1"] }), opts()), {});
  assert.equal(none.level, "none");
  assert.equal(none.topTitles, undefined);
  const small = W.profileView(W.analyze(state({ playLog: [mv(4, at("2026-02-06T20:00:00Z")), mv(3, at("2026-02-07T20:00:00Z"))], progress: { "movie:3": { p: 3600, d: 12000, t: 1 } }, watched: ["movie:4"] }), opts()), {});
  assert.equal(small.level, "small");
  assert.ok(small.topTitles.length);
  assert.equal(small.nightOwl, undefined);
  assert.equal(small.binge, undefined);
  assert.equal(W.profileView(W.analyze(state(), opts()), {}).level, "none");
});

test("kids: mature titles never counted, no hour detail", () => {
  const st = state({
    playLog: [mv(1, at("2026-03-01T01:00:00Z")), mv(4, at("2026-03-02T01:00:00Z")), mv(4, at("2026-03-02T01:00:00Z") + 1), ep(300, 11, at("2026-03-03T20:00:00Z"))].filter((e, i, a) => a.findIndex((x) => x.k === e.k) === i),
    watched: ["movie:1", "movie:4", "300"],
  });
  const blocked = (cert) => !["G", "PG", "TV-Y"].includes(cert);
  const v = W.profileView(W.analyze(st, opts({ kidBlocked: blocked })), { kid: true });
  assert.ok(!JSON.stringify(v).includes("Heat"));
  assert.equal(v.nightOwl, undefined);
  assert.equal(v.busiest.hour, undefined);
  assert.equal(v.kid, true);
  // the G-safe label set never offers the crime label
  assert.ok(v.labels.every((l) => !/Crime|After-dark/.test(l.title)));
});

test("family: shared titles, mature solo titles held back, members listed with hours only", () => {
  const A = W.analyze(state({ playLog: [mv(1, at("2026-02-06T20:00:00Z")), mv(4, at("2026-02-07T20:00:00Z")), mv(3, at("2026-02-09T20:00:00Z"))], watched: ["movie:1", "movie:4", "movie:3"] }), opts());
  const B = W.analyze(state({ playLog: [mv(4, at("2026-02-08T20:00:00Z")), mv(2, at("2026-02-08T22:00:00Z"))], watched: ["movie:4", "movie:2"] }), opts());
  const f = W.familyView([{ nick: "A", a: A }, { nick: "B", a: B }], { year: 2026 });
  const names = f.topTitles.map((t) => t.name);
  assert.ok(names.includes("Shrek") && names.includes("Sholay"));
  assert.ok(!names.includes("Heat") && !names.includes("Casino"), "solo R titles stay private");
  assert.deepEqual(f.together.map((t) => t.name), ["Shrek"]);
  assert.deepEqual(f.members.map((m) => Object.keys(m).sort()), [["hours", "kid", "nick"], ["hours", "kid", "nick"]]);
});

test("window: Dec 1 to Jan 15, January shows the year just ended", () => {
  assert.deepEqual(W.windowAt(at("2026-12-01T12:00:00Z"), TZ), { active: true, year: 2026, today: "2026-12-01" });
  assert.equal(W.windowAt(at("2027-01-15T12:00:00Z"), TZ).active, true);
  assert.equal(W.windowAt(at("2027-01-15T12:00:00Z"), TZ).year, 2026);
  assert.equal(W.windowAt(at("2027-01-16T12:00:00Z"), TZ).active, false);
  assert.equal(W.windowAt(at("2026-11-30T12:00:00Z"), TZ).active, false);
});
