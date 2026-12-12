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
  const liv = ev.find((e) => e.sport === "soccer");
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

// ── Soccer / Football (American) split: real-shaped titles and channels (sanitized).
const one = (chan, title, desc = "", dur = 2.5) => {
  const ev = m.findSportEvents({ now, channels: [ch("a", chan, [p(title, -0.5, dur, desc)])] });
  return ev.length ? ev[0].sport : null;
};

test("soccer: league names, 'soccer', and a bare Football on UK / SA channels", () => {
  assert.equal(one("Sky Sports Premier League HD", "Liverpool v Arsenal", "Premier League"), "soccer");
  assert.equal(one("SUPERSPORTS LALIGA (FHD)", "LaLiga 26/27: Betis v Racing"), "soccer");
  assert.equal(one("CRIC || STAR SPORTS 3", "Live: Manchester City vs. Chelsea-Premier League Soccer"), "soccer");
  assert.equal(one("UK || SKY SPORTS MIX", "Live: Football: Leeds v Burnley"), "soccer");
  assert.equal(one("beIN SPORTS 1", "Live Football: Galatasaray v Besiktas"), "soccer");
  assert.equal(one("US| ESPN+", "MLS: Inter Miami v LAFC"), "soccer");
  assert.equal(one("US| FOX SPORTS 1", "Live Football: Arsenal v Spurs", "Premier League"), "soccer");
});

test("football: NFL, NCAA, CFL and a bare Football on US / Canadian channels", () => {
  assert.equal(one("TSN 1", "NFL Football", "Live"), "football");
  assert.equal(one("UK || SKY SPORTS ACTION", "Live: NFL: Giants at Cowboys"), "football");
  assert.equal(one("US| ESPN", "College Football: Ohio State at Michigan", "NCAA football"), "football");
  assert.equal(one("TSN 1", "Live: Football Night in America"), "football");
  assert.equal(one("US| NBC SPORTS", "Live: Sunday Night Football: Chiefs at Bills"), "football");
  assert.equal(one("US| ESPN", "Live Football: Giants at Cowboys"), "football");
  assert.equal(one("CA| TSN 2", "Live: CFL Football: Argonauts v Lions"), "football");
  assert.equal(one("CA| SPORTSNET", "Live: Super Bowl LXI"), "football");
  assert.equal(one("Fox Sports", "Live: American Football: Rams at 49ers"), "football");
  // "American football" is not soccer even when a soccer word is near.
  assert.equal([...m.sportsIn("american football nfl", "")].join(), "football");
});

test("football codes that are neither", () => {
  assert.equal(one("Fox Sports", "Live: AFL: Collingwood v Carlton"), "other");
  assert.equal(one("Sports 1", "Live: Gaelic Football: Dublin v Kerry"), "other");
});

test("basketball, baseball, tennis, racing, boxing / UFC", () => {
  assert.equal(one("TSN 1", "Live: NBA Basketball"), "basketball");
  assert.equal(one("US| ESPN 2", "Live: NCAA Basketball: Duke at UNC"), "basketball");
  assert.equal(one("CA| SPORTSNET", "Live: MLB Baseball: Blue Jays at Yankees"), "baseball");
  assert.equal(one("Sky Sports Tennis", "Live: Australian Open Day 3"), "tennis");
  assert.equal(one("Sky Sports F1", "Live: Abu Dhabi Grand Prix: Race", "Formula 1"), "racing");
  assert.equal(one("DAZN 1", "Live: Boxing: Usyk v Fury"), "combat");
  assert.equal(one("US| ESPN", "Live: UFC 300: Main Card"), "combat");
  // US Open golf is not tennis.
  assert.equal(one("Sky Sports Golf", "Live: US Open Golf: Round 3"), "golf");
});

test("a documentary about a fight on a non-sports channel is not a live fight", () => {
  assert.equal(one("Sky Documentaries FHD", "Bruno v Tyson", "The story of the boxing rivalry between Frank Bruno and Mike Tyson."), null);
});

test("Indian Premier League and Premier League Darts are not soccer", () => {
  assert.equal(one("Star Sports 1", "Live: Indian Premier League: MI v CSK"), "cricket");
  assert.equal(one("Sky Sports Darts", "Live: Premier League Darts: Night 4", "Darts", 3), "other");
});

test("sport order and groups: fixed list, Soccer before Football, Tennis after Baseball", () => {
  assert.deepEqual(m.SPORT_GROUPS.map(([k]) => k).slice(0, 6), ["cricket", "soccer", "football", "basketball", "baseball", "tennis"]);
  assert.equal(m.SPORT_GROUPS.find(([k]) => k === "soccer")[1], "Soccer");
  assert.equal(m.SPORT_GROUPS.find(([k]) => k === "football")[1], "Football");
});

test("follows saved when football meant soccer are migrated; American football follows keep their word", () => {
  assert.deepEqual(m.migrateFollowSports(["Arsenal football", { id: "x", label: "Football Premier" }, "NFL american football", "India cricket"]).map((f) => f.label || f),
    ["Arsenal soccer", "soccer Premier", "NFL football", "India cricket"]);
  const f = m.parseFollow("Liverpool soccer");
  assert.equal(f.sport, "soccer");
  assert.equal(m.parseFollow("Giants football").sport, "football");
  assert.equal(m.parseFollow("NFL american football").sport, "football");
});

test("a followed soccer team still matches; typed football takes either; soccer only soccer", () => {
  const soccer = m.parseFollow("Liverpool soccer");
  const r = m.matchProgramme(soccer, p("Liverpool v Arsenal", -0.5, 2.5, "Premier League"), "Sky Sports");
  assert.ok(r);
  // A typed "football" is ambiguous and takes either code.
  assert.ok(m.matchProgramme(m.parseFollow("Liverpool football"), p("Liverpool v Arsenal", -0.5, 2.5, "Premier League"), "Sky Sports"));
  assert.equal(m.matchProgramme(m.parseFollow("Liverpool soccer"), p("Liverpool v Arsenal", -0.5, 2.5, "NFL"), "Sports"), null);
});

test("review fixes: bare Football on any channel, Boxing Day, channel prefixes, migration qualifiers", () => {
  // A bare "Football" on a channel with no sports word in its name still lists.
  assert.equal(one("BBC One", "Live: Football: England v Wales"), "soccer");
  assert.equal(one("TSN 1", "Live Football: Argonauts at Lions"), "football");
  assert.equal(one("US| Big Ten Network", "Live: Football: Ohio State at Michigan"), "football");
  assert.equal(one("MEX| Fox Sports", "Live Football: Chivas v America"), "soccer");
  assert.equal(one("CBS Sports Golazo Network", "Live Football: Chelsea v Arsenal"), "soccer");
  // Boxing Day is a date, not a sport.
  assert.equal(one("Star Sports 1", "Live: Boxing Day Test: Australia v India"), "cricket");
  assert.equal(one("UK| ITV", "Live: Boxing Day Special"), null);
  assert.equal(one("Sky Sports Arena", "Live: The Masters Snooker: Final"), "other");
  // UFC channel with no sport word in the title.
  assert.equal(one("UFC Fight Pass", "Live: Main Card: Smith v Jones"), "combat");
  // Migration leaves other codes alone and is idempotent.
  const mig = (l) => m.migrateFollowSports(l).map((f) => f.label || f);
  assert.deepEqual(mig(["Canadian football", "NFL football", "Gaelic football Dublin", "Arsenal football"]),
    ["Canadian football", "NFL football", "Gaelic football Dublin", "Arsenal soccer"]);
  assert.deepEqual(mig(mig(["Arsenal football"])), ["Arsenal soccer"]);
});

test("review round 2: follows with a typed football, single-sport channels, prefixes", () => {
  // "Arsenal football" (typed after the split) still finds a soccer airing; "Arsenal soccer" too.
  const prog = p("Arsenal v Chelsea", -0.5, 2.5, "Live football");
  assert.ok(m.findEvents({ now, follows: [{ id: "a", label: "Arsenal football" }], channels: [ch("a", "UK| Sky Sports Main Event", [prog])] }).length);
  assert.ok(m.findEvents({ now, follows: [{ id: "a", label: "Arsenal soccer" }], channels: [ch("a", "UK| Sky Sports Main Event", [prog])] }).length);
  assert.ok(m.findEvents({ now, follows: [{ id: "a", label: "Liverpool soccer" }], channels: [ch("a", "NBC Sports", [p("Liverpool v Man City", -0.5, 2.5, "Live football")])] }).length);
  // Channels named for one sport.
  assert.equal(one("NBA TV", "Lakers v Celtics", "Live"), "basketball");
  assert.equal(one("Tennis Channel", "Live: Djokovic v Alcaraz"), "tennis");
  assert.equal(one("MLB Network", "Live: Yankees v Red Sox"), "baseball");
  assert.equal(one("Boxing HD", "Live: Canelo v Crawford"), "combat");
  // Network names that look like a country prefix, and unprefixed Fox Sports.
  assert.equal(one("NFL | RedZone", "Live Football: Giants at Cowboys"), "football");
  assert.equal(one("FOX Sports 1", "Live Football: Ohio State at Michigan"), "football");
  // Another code named beside "football" is not soccer.
  assert.equal(one("Sports 1", "Live Rugby League Football: Wigan v Leeds"), "rugby");
  assert.equal(one("Sports 1", "Live: Grand Slam of Darts: Final"), "other");
});

test("review round 3: one match on US and UK channels is Soccer; bare 'football' follow and Night Football follows survive migration", () => {
  const prog = (chan, id) => ch(id, chan, [p("LIVE Football: Arsenal v Chelsea", -0.5, 2.5)]);
  const ev = m.findSportEvents({ now, channels: [prog("US| ESPN+ 1", "a"), prog("UK| Sky Sports Main Event", "b"), prog("UK| TNT Sports 1", "c")] });
  assert.deepEqual(ev.map((e) => e.sport), ["soccer"]);
  const mig = (l) => m.migrateFollowSports(l).map((f) => f.label || f);
  assert.deepEqual(mig(["Football", "Sunday Night Football"]), ["Football", "Sunday Night Football"]);
});

test("cluster sport: a named sport beats the other fallback; two bare US votes do not beat a soccer listing", () => {
  const mk = (chan, id, title) => ch(id, chan, [p(title, -0.5, 2.5)]);
  let ev = m.findSportEvents({ now, channels: [mk("UK| Sports 1", "a", "LIVE: Arsenal v Chelsea"), mk("UK| Sports 2", "b", "LIVE: Arsenal v Chelsea"), mk("UK| Sky Sports", "c", "LIVE Premier League: Arsenal v Chelsea")] });
  assert.deepEqual(ev.map((e) => e.sport), ["soccer"]);
  ev = m.findSportEvents({ now, channels: [mk("US| ESPN+ 1", "a", "LIVE Football: Arsenal v Chelsea"), mk("US| ESPN+ 2", "b", "LIVE Football: Arsenal v Chelsea"), mk("UK| Sky Sports", "c", "LIVE Football: Arsenal v Chelsea")] });
  assert.deepEqual(ev.map((e) => e.sport), ["soccer"]);
});
