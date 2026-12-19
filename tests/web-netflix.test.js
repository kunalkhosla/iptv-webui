"use strict";
// Web client Netflix-style extras: pure helpers (public/nf-helpers.js) plus
// source-level wiring checks on public/app.js / index.html.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const NF = require("../public/nf-helpers.js");

const APP = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const HTML = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
const SERVER = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

test("frameFor: largest frame <= position, else the next one, gaps hidden", () => {
  const frames = [0, 12, 24, 36];
  assert.equal(NF.frameFor(frames, 0, 10), 0);
  assert.equal(NF.frameFor(frames, 13, 10), 12);
  assert.equal(NF.frameFor(frames, 36, 10), 36);
  assert.equal(NF.frameFor(frames, 60, 10), 36); // 24 s after the last frame, within 3 x 10
  assert.equal(NF.frameFor(frames, 67, 10), null); // past the gap
  assert.equal(NF.frameFor([100, 110], 80, 10), 100); // before the first frame, close
  assert.equal(NF.frameFor([100, 110], 50, 10), null);
  assert.equal(NF.frameFor([0, 10, 500], 300, 10), null); // hole nothing encoded
  assert.equal(NF.frameFor([], 10, 10), null);
  assert.equal(NF.frameFor(null, 10, 10), null);
  assert.equal(NF.frameFor([0, 10], NaN, 10), null);
});

test("frameUrl fills the {t} template", () => {
  assert.equal(NF.frameUrl({ url: "/api/trickplay/disk/abc/{t}.jpg" }, 24), "/api/trickplay/disk/abc/24.jpg");
  assert.equal(NF.frameUrl({}, 24), null);
});

test("previewLeft keeps the preview inside the container", () => {
  assert.equal(NF.previewLeft(0, 10, 500, 100, 520), 0);
  assert.equal(NF.previewLeft(1, 10, 500, 100, 520), 420);
  assert.equal(NF.previewLeft(0.5, 10, 500, 100, 520), 210);
});

test("skipAction: intro / recap spans, credits only with a next episode", () => {
  const m = { introStart: 30, introEnd: 61, recapStart: null, recapEnd: null, creditsStart: 2500 };
  assert.equal(NF.skipAction(m, 10, 2600, true), null);
  assert.deepEqual(NF.skipAction(m, 31, 2600, true), { kind: "intro", target: 61, label: "Skip intro" });
  assert.equal(NF.skipAction(m, 60.5, 2600, true), null); // last second: no-op seek
  assert.deepEqual(NF.skipAction(m, 2501, 2600, true), { kind: "credits", target: null, label: "Next episode" });
  assert.equal(NF.skipAction(m, 2501, 2600, false), null);
  assert.equal(NF.skipAction({ ...m, creditsStart: 2700 }, 2650, 2600, true), null); // past the known end
  assert.equal(NF.skipAction({ introStart: 10, introEnd: 12 }, 11, 100, false), null); // < 5 s span
  assert.equal(NF.skipAction(null, 11, 100, false), null);
  assert.equal(NF.skipAction({ introStart: null, introEnd: null, creditsStart: null }, 11, 100, true), null);
  const recap = NF.skipAction({ recapStart: 0, recapEnd: 40, introStart: 30, introEnd: 70 }, 35, 1000, false);
  assert.equal(recap.kind, "recap");
});

test("credits countdown and marker re-fetch rule", () => {
  assert.equal(NF.countdownLeft(0), 10);
  assert.equal(NF.countdownLeft(3500), 7);
  assert.equal(NF.countdownLeft(20000), 0);
  assert.equal(NF.markersWorthRefetch({ introStart: null, creditsStart: null, analysed: { head: false } }), true);
  assert.equal(NF.markersWorthRefetch({ introStart: null, creditsStart: null, analysed: { head: true } }), false);
  assert.equal(NF.markersWorthRefetch({ introStart: 3, creditsStart: null, analysed: { head: false } }), false);
  assert.equal(NF.markersSupported("movie"), false);
  assert.equal(NF.markersSupported("disk"), true);
});

test("Still watching: prompt on the 3rd consecutive auto-play, input resets", () => {
  const sw = NF.createStillWatching(3);
  assert.equal(sw.onPlayerStart(), false); // manual
  for (let i = 1; i <= 2; i++) { sw.noteAutoAdvance(); assert.equal(sw.onPlayerStart(), false); }
  sw.noteAutoAdvance();
  assert.equal(sw.onPlayerStart(), true);
  sw.onUserInteraction();
  sw.noteAutoAdvance();
  assert.equal(sw.onPlayerStart(), false);
  sw.noteAutoAdvance(); sw.onPlayerStart(); sw.noteAutoAdvance();
  sw.cancelPendingAutoStart();
  assert.equal(sw.onPlayerStart(), false); // cast took it; and this manual start resets
  assert.equal(sw.count(), 0);
});

test("displayTitle cleans panel names like the Android TitleCard", () => {
  assert.equal(NF.displayTitle("EN: Peter Pan (1953)"), "Peter Pan");
  assert.equal(NF.displayTitle("Bajirao Mastani (2015)(4k)(Hindi)"), "Bajirao Mastani");
  assert.equal(NF.displayTitle("4K - Dune Part Two 2024"), "Dune Part Two");
  assert.equal(NF.displayTitle("Up - The Movie"), "Up - The Movie");
  assert.equal(NF.displayTitle("1917"), "1917");
  assert.equal(NF.displayTitle("(2019)"), "(2019)");
  assert.equal(NF.displayTitle(""), "");
  assert.equal(NF.displayTitle(null), "");
});

test("title-card palette: stable, in range, Java hashCode compatible", () => {
  // Java: "hello".hashCode() == 99162322
  assert.equal(NF.javaHash("hello"), 99162322);
  for (const t of ["Peter Pan", "PE", "Zz", "", "Harry Potter (2001)"]) {
    const i = NF.paletteIndex(t);
    assert.ok(i >= 0 && i < NF.TITLE_CARD_PALETTE.length);
    assert.equal(NF.paletteIndex(t), i);
  }
  assert.equal(NF.paletteIndex("EN: Peter Pan (1953)"), NF.paletteIndex("Peter Pan"));
});

test("preview policy + URL", () => {
  assert.equal(NF.previewAllowed({}), true);
  assert.equal(NF.previewAllowed({ connection: { saveData: true } }), false);
  assert.equal(NF.previewAllowed({ connection: { effectiveType: "2g" } }), false);
  assert.equal(NF.previewAllowed({ connection: { effectiveType: "4g" } }), true);
  assert.equal(NF.previewUrlFor("Way9Dexny3w"), "/api/trailer/Way9Dexny3w/preview.mp4");
  assert.equal(NF.previewUrlFor("../etc"), null);
  assert.equal(NF.previewUrlFor(null), null);
});

test("web wiring: helpers loaded before app.js and cache-busted", () => {
  assert.ok(HTML.indexOf('src="/nf-helpers.js"') > 0);
  assert.ok(HTML.indexOf('src="/nf-helpers.js"') < HTML.indexOf('src="/app.js"'));
  assert.match(SERVER, /nf-helpers\\\.js/);
  for (const id of ["player-trickplay", "player-skip", "player-still", "player-upnext-credits", "series-part-of"]) {
    assert.match(HTML, new RegExp(`id="${id}"`));
  }
});

test("web wiring: endpoints and no initials tiles", () => {
  assert.match(APP, /\/api\/trickplay\/\$\{p\.mode\}/);
  assert.match(APP, /\/api\/markers\/\$\{p\.mode\}/);
  assert.match(APP, /\/api\/episodes\/\$\{mode\}/);
  assert.match(APP, /\/api\/collections\/\$\{encodeURIComponent\(id\)\}/);
  assert.match(APP, /serverHome\.collections/);
  assert.doesNotMatch(APP, /function initials\(/);
  assert.doesNotMatch(APP, /logo-initials/);
  // A re-play of the same title must not reset / trigger "Still watching?".
  assert.match(APP, /sameTitle \? false : _stillWatching\.onPlayerStart\(/);
  // Auto-advance paths count toward the prompt.
  assert.match(APP, /_stillWatching\.noteAutoAdvance\(\);\n  playNextEpisode\(\);/);
});

// ---- Player keyboard shortcuts (owner report: Right arrow did not seek) ----
test("playerKeyAction: arrows seek 10 s, Up/Down volume, m/f, never while typing", () => {
  const ctx = { playerOpen: true };
  assert.deepEqual(NF.playerKeyAction("ArrowRight", ctx), { kind: "seek", delta: 10 });
  assert.deepEqual(NF.playerKeyAction("ArrowLeft", ctx), { kind: "seek", delta: -10 });
  assert.deepEqual(NF.playerKeyAction("ArrowUp", ctx), { kind: "volume", delta: 0.1 });
  assert.deepEqual(NF.playerKeyAction("ArrowDown", ctx), { kind: "volume", delta: -0.1 });
  assert.deepEqual(NF.playerKeyAction("m", ctx), { kind: "mute" });
  assert.deepEqual(NF.playerKeyAction("F", ctx), { kind: "fullscreen" });
  assert.equal(NF.playerKeyAction(" ", ctx), null); // space has its own handler
  assert.deepEqual(NF.playerKeyAction("k", ctx), { kind: "playpause" });
  assert.deepEqual(NF.playerKeyAction("j", ctx), { kind: "seek", delta: -10 });
  assert.deepEqual(NF.playerKeyAction("L", ctx), { kind: "seek", delta: 10 });
  assert.deepEqual(NF.playerKeyAction("c", ctx), { kind: "cc" });
  assert.deepEqual(NF.playerKeyAction("p", ctx), { kind: "pip" });
  assert.deepEqual(NF.playerKeyAction(",", ctx), { kind: "step", dir: -1 });
  assert.deepEqual(NF.playerKeyAction(".", ctx), { kind: "step", dir: 1 });
  assert.deepEqual(NF.playerKeyAction("5", ctx), { kind: "seekpct", pct: 0.5 });
  assert.equal(NF.playerKeyAction("5", { ...ctx, live: true }), null);
  assert.equal(NF.playerKeyAction("j", { ...ctx, casting: true }), null);
  for (const off of [{ inField: true }, { modifier: true }, { mini: true }, { menuOpen: true }, { playerOpen: false }]) {
    assert.equal(NF.playerKeyAction("ArrowRight", { ...ctx, ...off }), null, JSON.stringify(off));
  }
  assert.equal(NF.playerKeyAction("ArrowRight", { ...ctx, live: true }), null);
  assert.deepEqual(NF.playerKeyAction("ArrowUp", { ...ctx, live: true }), { kind: "volume", delta: 0.1 });
  assert.equal(NF.playerKeyAction("ArrowLeft", { ...ctx, casting: true }), null);
});
test("keySeekTarget: builds on the pending target, clamps to the title", () => {
  assert.equal(NF.keySeekTarget(100, 10, 3000, NaN), 110);
  assert.equal(NF.keySeekTarget(100, 10, 3000, 130), 140);
  assert.equal(NF.keySeekTarget(5, -10, 3000, NaN), 0);
  assert.equal(NF.keySeekTarget(2995, 10, 3000, NaN), 2999);
  assert.equal(NF.keySeekTarget(50, 10, 0, NaN), 60); // unknown duration: no upper clamp
});
test("web wiring: player keys reach the player whatever has focus; hero yields", () => {
  assert.match(APP, /KNf\.playerKeyAction\(e\.key, playerKeyContext\(e, inField\)\)/);
  assert.match(APP, /el\.hero\.addEventListener\("keydown"[\s\S]{0,200}if \(playerOpenFull\(\)\) return;/);
});

// ---- Richer episode rows ----
test("episodeRuntime + episodeCredits", () => {
  assert.equal(NF.episodeRuntime({ runtime_mins: 52 }), "52m");
  assert.equal(NF.episodeRuntime({ runtime_mins: 65 }), "1h 5m");
  assert.equal(NF.episodeRuntime({ duration_secs: 2673 }), "45m");
  assert.equal(NF.episodeRuntime({}), "");
  assert.deepEqual(NF.episodeCredits({
    guest_stars: [{ name: "A", character: "Cop" }, { name: "B" }, { name: "C" }, { name: "D" }],
    directors: ["X"], writers: ["Y", "Z"],
  }), { guests: "A (Cop), B, C", crew: "Directed by X · Written by Y, Z" });
  assert.deepEqual(NF.episodeCredits({}), { guests: "", crew: "" });
});
test("web wiring: season overview + episode expander", () => {
  assert.match(HTML, /id="series-season-overview"/);
  assert.match(APP, /applyEpisodeInfo\(node, ep\)/);
  assert.match(APP, /map\.seasonInfo\.set\(/);
});

test("calmRails: dedupes New for you, drops Tonight's pick and For You, caps themed rails", () => {
  const r = (category_id, title, ids) => ({ category_id, title, items: ids.map((id) => ({ id })) });
  const rails = [
    r("__rail-new-episodes", "New episodes", [1]),
    r("__rail-weekly-picks", "Weekly picks for you", [1, 2, 3]),
    r("__rail-new-for-you", "New for you", [2, 4]),
    r(null, "Tonight's pick", [9]),
    r(null, "For You", [8]),
    r("__rail-top10", "Top 10", [5]),
    r("__rail-shelf-a", "Shelf A", [6]),
    r("__rail-shelf-b", "Shelf B", [7]),
    r("__rail-surround", "Surround", [10]),
    r("10", "EN | Movies", [11]), r("11", "b", [12]), r("12", "c", [13]), r("13", "d", [14]),
  ];
  const out = NF.calmRails(rails);
  const titles = out.map((x) => x.title);
  assert.deepEqual(out.find((x) => x.title === "New for you").items.map((s) => s.id), [4]);
  assert.ok(!titles.includes("Tonight's pick") && !titles.includes("For You"));
  assert.deepEqual(titles.filter((t) => /Shelf|Top 10|Surround/.test(t)), ["Top 10", "Shelf A", "Shelf B"].filter((t) => ["Shelf A", "Shelf B"].includes(t)));
  assert.equal(out.filter((x) => /^\d+$/.test(x.category_id || "")).length, 3);
  // No Weekly picks, no New for you: Tonight's pick and For You stay.
  const bare = NF.calmRails([r(null, "Tonight's pick", [1]), r(null, "For You", [2])]);
  assert.equal(bare.length, 2);
  // New for you fully covered by Weekly picks disappears and does not suppress For You.
  const cov = NF.calmRails([r("__rail-weekly-picks", "W", [1]), r("__rail-new-for-you", "N", [1]), r(null, "For You", [2])]);
  assert.deepEqual(cov.map((x) => x.title), ["W"]);
});

test("calmRails: Trending now takes the first themed slot after shelves, country shelves are not themed", () => {
  const r = (category_id, title, ids) => ({ category_id, title, items: ids.map((id) => ({ id })) });
  const out = NF.calmRails([
    r("__rail-trending", "Trending now", [1]), r("__rail-top10", "Top 10", [2]), r("__rail-shelf-a", "Shelf A", [3]),
    r("__rail-geo-ko-thriller-all", "Korean thrillers", [4]), r("__rail-surround", "Surround", [5]),
  ]);
  assert.deepEqual(out.map((x) => x.title), ["Trending now", "Shelf A", "Korean thrillers"]);
});

test("seriesNextUp: newest watched wins, finished moves on across seasons, no history starts at the first", () => {
  const ep = (id, n) => ({ id: String(id), episode_num: n });
  const eps = { 1: [ep(11, 1), ep(12, 2)], 2: [ep(21, 1), ep(22, 2)] };
  const prog = (m) => (id) => m[id];
  // no history
  let r = NF.seriesNextUp(eps, undefined, prog({}));
  assert.deepEqual([r.id, r.resume, r.history], ["11", false, false]);
  // pointer at 21 with a saved position: resume it
  r = NF.seriesNextUp(eps, { season: 2, episode_id: 21, when: 1000 }, prog({ 21: { p: 300, d: 1000, t: 1000 } }));
  assert.deepEqual([r.id, r.resume, r.pos], ["21", true, 300]);
  // pointer episode 90%+ done: next one in order, across the season boundary
  r = NF.seriesNextUp(eps, { season: 1, episode_id: 12, when: 1000 }, prog({ 12: { p: 950, d: 1000, t: 1000 } }));
  assert.deepEqual([r.id, r.season, r.num, r.resume], ["21", 2, 1, false]);
  // a more recently stamped position elsewhere beats an older pointer
  r = NF.seriesNextUp(eps, { season: 1, episode_id: 11, when: 500 }, prog({ 22: { p: 100, d: 1000, t: 900 } }));
  assert.equal(r.id, "22");
  // pointer marked done after the last episode wraps to the first
  r = NF.seriesNextUp(eps, { season: 2, episode_id: 22, done: true, when: 1 }, prog({}));
  assert.equal(r.id, "11");
  // an unstamped pointer counts as newest
  r = NF.seriesNextUp(eps, { season: 1, episode_id: 11 }, prog({ 22: { p: 100, d: 1000, t: 9e12 } }));
  assert.equal(r.id, "11");
});

test("film credits and score badges (web)", () => {
  // marker wins; a known post-credits scene means no card; no marker = last 4 % clamped to 2-6 min.
  assert.equal(NF.filmCreditsStart({ creditsStart: 6900 }, 7200), 6900);
  assert.equal(NF.filmCreditsStart({ creditsStart: 6900, postCreditsStart: 7100 }, 7200), null);
  assert.equal(NF.filmCreditsStart({}, 7200), 7200 - 288);
  assert.equal(NF.filmCreditsStart({}, 3000), 3000 - 120);
  assert.equal(NF.filmCreditsStart({}, 20000), 20000 - 360);
  assert.equal(NF.filmCreditsStart({}, 500), null, "short titles get no guess");
  assert.equal(NF.filmCreditsStart(null, 7200), null);
  assert.equal(NF.inFilmCredits({}, 6912, 7200), true);
  assert.equal(NF.inFilmCredits({}, 6911, 7200), false);
  assert.equal(NF.inFilmCredits({}, 7200, 7200), false);
  assert.deepEqual(NF.scoreBadges({ imdb: 8.14, rt: 93, meta: 77, tmdb: 7.9 }).map((b) => `${b.label} ${b.value}`), ["IMDb 8.1", "RT 93%", "Metacritic 77"]);
  assert.deepEqual(NF.scoreBadges({ imdb: null, rt: null, meta: null, tmdb: 7.26 }).map((b) => `${b.label} ${b.value}`), ["TMDB 7.3"]);
  assert.deepEqual(NF.scoreBadges(null), []);
});
