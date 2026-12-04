const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("../lib/match-alerts");

const H = 3600e3, MIN = 60e3;
const NOW = Date.parse("2026-12-04T12:00:00Z");
const prog = (title, startH, durH = 3.5, desc = "") => ({ title, desc, start: NOW + startH * H, stop: NOW + (startH + durH) * H });
const hit = (follow, p, channel = "Star Sports 1") => m.matchProgramme(m.parseFollow(follow), p, channel);

test("follows are cleaned, deduped and capped", () => {
  const f = m.normalizeFollows(["Liverpool", " liverpool ", "x", "<b>India  cricket</b>", null]);
  assert.deepEqual(f.map((x) => x.id), ["liverpool", "b-india-cricket-b"]);
  assert.equal(m.normalizeFollows(Array.from({ length: 30 }, (_, i) => `team ${i}`)).length, m.MAX_FOLLOWS);
  assert.deepEqual(m.parseFollow("India cricket"), { term: "india", keywords: ["india"], sport: "cricket", not: null });
});

test("a team follow matches a live pairing and rejects replays, highlights and magazines", () => {
  assert.ok(hit("India cricket", prog("Live: India v Australia, 2nd T20I", 5)));
  assert.ok(hit("India cricket", prog("IND vs AUS", 5), "Willow Cricket HD"));
  assert.ok(hit("Liverpool", prog("Premier League: Man Utd v Liverpool", 5, 2)));
  assert.ok(hit("Man City", prog("Live EPL: Manchester City vs. Arsenal", 5, 2)));
  for (const t of ["India v Australia Highlights", "Replay: India v Australia T20", "India v Australia HLs",
    "Classic Match: India v Australia 2011 Final", "India v Australia: Preview Show", "India v Australia 1983"]) {
    assert.equal(hit("India cricket", prog(t, 5)), null, t);
  }
  assert.equal(hit("India cricket", prog("India v Australia T20", 5, 1)), null, "a one hour package");
  assert.equal(hit("India cricket", prog("India v Australia T20", 5, 3.5, "Repeat of last night's game.")), null);
});

test("the sport is respected and 'India' is not 'Indian'", () => {
  assert.equal(hit("India cricket", prog("Hockey: India v Australia", 5, 2)), null);
  assert.equal(hit("India cricket", prog("India v Belgium", 5, 2), "Sports Channel"), null, "no cricket evidence, not a cricket pairing");
  assert.equal(hit("India cricket", prog("Indian Idol", 5, 2)), null);
  assert.equal(hit("India cricket", prog("India Today Live", 5, 2)), null);
  assert.equal(hit("Liverpool", prog("Liverpool TV: The Big Interview", 5, 2)), null);
  assert.equal(hit("Liverpool", prog("Arsenal v Chelsea", 5, 2, "Liverpool watch on.")), null);
});

test("keyword follows need a live marker", () => {
  assert.ok(hit("Formula 1", prog("Live: F1 Abu Dhabi Grand Prix", 5, 2)));
  assert.equal(hit("Formula 1", prog("F1 Abu Dhabi Grand Prix", 5, 2)), null);
  assert.ok(hit("Wimbledon", prog("Wimbledon LIVE", 5, 5)));
});

const channels = (list) => list.map(([guideId, programmes]) => ({ guideId, name: guideId, programmes }));

test("one event across many channels; a mis-shifted guide and a repeat lose to the majority", () => {
  const events = m.findEvents({
    follows: m.normalizeFollows(["India cricket", "Australia cricket"]),
    now: NOW,
    channels: channels([
      ["a", [prog("Live: India v Australia T20", 5)]],
      ["b", [prog("India vs Australia - 2nd T20I", 5)]],
      ["c", [prog("Cricket: IND v AUS", 4.5, 4)]],
      ["shifted", [prog("India v Australia T20", -0.5)]],
      ["rerun", [prog("India v Australia T20", 14)]],
    ]),
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].start, NOW + 5 * H);
  assert.deepEqual([...events[0].guideIds].sort(), ["a", "b", "c"]);
  assert.equal(events[0].followIds.length, 2);
});

test("alert window and one push per match", () => {
  const ev = { key: "australia|india", start: NOW, matchup: ["india", "australia"] };
  assert.equal(m.inAlertWindow(ev, NOW - 11 * MIN), false);
  assert.equal(m.inAlertWindow(ev, NOW - 10 * MIN), true);
  assert.equal(m.inAlertWindow(ev, NOW + 6 * MIN), false);
  const sent = [{ service: "s", key: ev.key, start: NOW - 10 * H }];
  assert.equal(m.alreadySent(sent, "s", ev), true);
  assert.equal(m.alreadySent(sent, "other", ev), false);
  assert.equal(m.alreadySent(sent, "s", { ...ev, live: true, start: NOW + 40 * H }), false);
});

test("guide decorations and spellings: superscript flags, matchday suffixes, long club names are one match", () => {
  const sup = "ᴸᶦᵛᵉ";
  assert.equal(hit("Barcelona", prog(`LaLiga: Real Madrid v Barcelona ${sup}`, 5, 2)).key, "barcelona|real madrid");
  assert.ok(hit("Formula 1", prog(`F1 Abu Dhabi Grand Prix ${sup}`, 5, 2)));
  const ev = m.findEvents({ follows: m.normalizeFollows(["Liverpool"]), now: NOW, channels: channels([
    ["a", [prog("Liverpool v Brighton", 5, 2)]], ["b", [prog("Liverpool v Brighton & Hove Albion", 5, 2)]],
    ["c", [prog("Liverpool v Brighton Matchday 14", 5, 2)]], ["d", [prog(`Liverpool v Brighton ${sup}`, 5, 2)]],
  ]) });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].guideIds.length, 4);
  const gp = m.findEvents({ follows: m.normalizeFollows(["Formula 1"]), now: NOW, channels: channels([
    ["a", [prog("Live: F1 Abu Dhabi Grand Prix", 5, 2)]], ["b", [prog("Live: Formula One: Abu Dhabi GP", 5, 2)]],
  ]) });
  assert.equal(gp.length, 1);
});

test("US fixtures, look-alike events and retro airings", () => {
  assert.ok(hit("New York Giants", prog("NFL: New York Giants at Dallas Cowboys", 5, 3)));
  assert.equal(hit("Formula 1", prog("Live: MotoGP Grand Prix of Spain", 5, 2)), null);
  assert.equal(hit("Wimbledon", prog("Live: AFC Wimbledon v Bolton", 5, 2)), null);
  for (const t of ["PL Retro: Liverpool v Arsenal", "Match of the Day: Liverpool v Arsenal", "Arsenal v Liverpool - Full Match"]) {
    assert.equal(hit("Liverpool", prog(t, 5, 2)), null, t);
  }
});

test("later days of a Test and unmarked re-airings of a pushed match stay quiet", () => {
  const sent = [{ service: "s", key: "australia|india", name: "India v Australia", start: NOW - 24 * H }];
  const ev = { key: "australia|india", start: NOW, matchup: ["india", "australia"] };
  assert.equal(m.alreadySent(sent, "s", { ...ev, live: true, name: "India v Australia" }), false);
  assert.equal(m.alreadySent(sent, "s", { ...ev, live: true, name: "India v Australia, Day 2" }), true);
  assert.equal(m.alreadySent(sent, "s", { ...ev, live: false, name: "India v Australia" }), true);
});

test("the next game of a series and the next session of a weekend still alert", () => {
  const sent = [{ service: "s", key: "australia|india", name: "India v Australia, 2nd T20I", start: NOW - 48 * H },
    { service: "s", key: "kw:formula-1", name: "F1 Practice 3", start: NOW - 3 * H }];
  const t20 = { key: "australia|india", matchup: ["india", "australia"], live: false, start: NOW, name: "India v Australia, 3rd T20I" };
  assert.equal(m.alreadySent(sent, "s", t20), false);
  const f1 = { key: "kw:formula-1", matchup: null, live: true, start: NOW };
  assert.equal(m.alreadySent(sent, "s", { ...f1, name: "F1 Qualifying" }), false);
  assert.equal(m.alreadySent(sent, "s", { ...f1, name: "Formula 1: Practice 3" }), true);
});

test("day 5 of a Test stays quiet when only day 1 was pushed", () => {
  const sent = [{ service: "s", key: "australia|india", name: "India v Australia, 1st Test, Day 1", start: NOW - 96 * H }];
  const ev = { key: "australia|india", matchup: ["india", "australia"], live: true, start: NOW, name: "India v Australia, 1st Test, Day 5" };
  assert.equal(m.alreadySent(sent, "s", ev), true);
});
