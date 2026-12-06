"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("../lib/match-alerts");
const H = 3600e3;
const now = Date.UTC(2026, 11, 6, 18, 0);
const ch = (guideId, name, programmes) => ({ guideId, name, programmes });
const p = (title, startH, durH, desc = "") => ({ title, desc, start: now + startH * H, stop: now + (startH + durH) * H });

test("live and upcoming sport, grouped across channels, with a sport", () => {
  const ev = m.findSportEvents({ now, channels: [
    ch("a", "Star Sports 1", [p("Live: India v Australia - 2nd T20I", -1, 4), p("Liverpool v Arsenal", 3, 2, "Premier League")]),
    ch("b", "Sky Sports", [p("India v Australia T20I", -1, 4, "live")]),
    ch("c", "News 24", [p("Cooking show", 0, 1)]),
  ] });
  const ind = ev.find((e) => e.sport === "cricket");
  assert.equal(ind.live, true);
  assert.deepEqual(ind.guideIds.sort(), ["a", "b"]);
  const liv = ev.find((e) => e.sport === "football");
  assert.equal(liv.live, false);
  assert.equal(ev.length, 2);
});

test("replays, highlights, magazines and short packages are not live sport", () => {
  const ev = m.findSportEvents({ now, channels: [ch("a", "Sky Sports", [
    p("Highlights: Liverpool v Arsenal", -1, 2), p("Match of the Day", 0, 2), p("Cricket Show", 0, 1),
    p("Liverpool v Arsenal", 0, 0.5, "Premier League"), p("Football: Replay Arsenal v Spurs", 0, 2)] )] });
  assert.equal(ev.length, 0);
});

test("other sports: a sports channel's live pairing with no sport word", () => {
  const ev = m.findSportEvents({ now, channels: [ch("a", "ESPN Sports", [p("Live: Smith v Jones", 0, 2)]), ch("b", "General TV", [p("Live: Smith v Jones", 0, 2)])] });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].sport, "other");
  assert.deepEqual(ev[0].guideIds, ["a"]);
});

test("a keyword event without a pairing needs a live marker and 45 minutes", () => {
  const ev = m.findSportEvents({ now, channels: [ch("a", "Sports 1", [p("Live: Wimbledon Day 5", 0, 6), p("Wimbledon Day 6", 24, 6), p("Live: Wimbledon news", 0, 0.5)])] });
  assert.deepEqual(ev.map((e) => e.sport), ["tennis"]);
});

test("window: nothing that ended or starts beyond 48 hours", () => {
  const ev = m.findSportEvents({ now, channels: [ch("a", "Sports 1", [p("Live: India v Australia T20I", -6, 3), p("India v England T20I", 60, 4)])] });
  assert.equal(ev.length, 0);
});
