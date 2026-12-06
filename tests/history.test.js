const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const H = require("../lib/history");
const { selectContinueAndHistory } = require("../lib/continue-rails");

const fresh = () => ({
  recents: { movie: [], series: [], live: [], disk: [] }, watched: [], progress: {}, lastEpisode: {},
  playLog: [], hidden: [], watchedTomb: {}, seriesDone: {}, seenSnooze: { movie: {}, series: {} },
});

test("recently watched lists only the profile's own plays, never the household stamps", () => {
  const out = selectContinueAndHistory({
    mode: "movie", progressById: new Map(), recentIds: [1], ownTimes: new Map([[2, 50]]),
    lpForMode: { 1: 10, 2: 20, 3: 30, 4: 40 }, // 3 and 4 were played by someone else
  });
  assert.deepEqual(out.historyIds.sort(), [1, 2]);
});

test("logPlay keeps one entry per movie / episode, newest first, and keeps episode facts", () => {
  const st = fresh();
  H.logPlay(st, { mode: "series", id: "500", sid: 9, season: 2, episode: 3, now: 100 });
  H.logPlay(st, { mode: "movie", id: "7", now: 200 });
  H.logPlay(st, { mode: "series", id: "500", now: 300 }); // bare repeat
  assert.deepEqual(st.playLog.map((e) => e.k), ["series:500", "movie:7"]);
  assert.equal(st.playLog[0].sid, 9);
  assert.equal(st.playLog[0].s, 2);
  assert.equal(H.logPlay(st, { mode: "live", id: "1" }), null);
  assert.equal(H.logPlay(st, { mode: "movie", id: "x1" }), null);
});

test("buildHistory: movies and episodes grouped by series, newest first, with progress and marks", () => {
  const st = fresh();
  H.logPlay(st, { mode: "movie", id: "7", now: 1000 });
  H.logPlay(st, { mode: "series", id: "501", sid: 9, season: 1, episode: 1, now: 3000 });
  H.logPlay(st, { mode: "series", id: "502", sid: 9, season: 1, episode: 2, now: 4000 });
  st.progress["series:502"] = { p: 600, d: 2400, t: 4000 };
  st.watched = ["series:501"];
  st.progress["movie:8"] = { p: 100, d: 6000, t: 2000 };
  const rows = H.buildHistory(st);
  assert.deepEqual(rows.map((r) => `${r.mode}:${r.id}`), ["series:9", "movie:8", "movie:7"]);
  const s = rows[0];
  assert.equal(s.t, 4000);
  assert.deepEqual(s.episodes.map((e) => [e.id, e.episode, e.watched]), [[502, 2, false], [501, 1, true]]);
  assert.equal(s.episodes[0].progress.pct, 25);
  assert.equal(rows[1].progress.pct, 2);
});

test("buildHistory dates a pre-log recent from the household stamp but never adds titles from it", () => {
  const st = fresh();
  st.recents.movie = [5];
  const rows = H.buildHistory(st, { lastPlayed: { movie: { 5: 77, 6: 88 } } });
  assert.deepEqual(rows.map((r) => [r.id, r.t]), [[5, 77]]);
});

test("mark unwatched removes the markers, leaves a tombstone, and a stale PUT cannot bring it back", () => {
  const st = fresh();
  st.watched = ["series:501", "502", "movie:7"];
  H.markUnwatched(st, "series", ["501", "502"], 5);
  assert.deepEqual(st.watched, ["movie:7"]);
  assert.deepEqual(H.filterTombstoned(["series:501", "502", "503", "movie:7"], st.watchedTomb), ["503", "movie:7"]);
  H.clearTombstones(st, "series", "501"); // played again
  assert.deepEqual(H.filterTombstoned(["series:501", "502"], st.watchedTomb), ["series:501"]);
  H.markWatched(st, "series", ["502"]);
  assert.ok(st.watched.includes("series:502"));
  assert.equal("502" in st.watchedTomb, false);
});

test("removeTitle forgets plays, position, recents, pointer and marks", () => {
  const st = fresh();
  H.logPlay(st, { mode: "series", id: "501", sid: 9, season: 1, episode: 1, now: 3000 });
  st.recents.series = [9, 4];
  st.progress["series:501"] = { p: 100, d: 900, t: 1 };
  st.lastEpisode["9"] = { episode_id: "501", auto: true };
  st.watched = ["series:501"];
  st.seriesDone["9"] = 1;
  H.removeTitle(st, "series", 9, 10);
  assert.deepEqual(st.playLog, []);
  assert.deepEqual(st.recents.series, [4]);
  assert.equal(st.progress["series:501"], undefined);
  assert.equal(st.lastEpisode["9"].auto, false);
  assert.ok(st.lastEpisode["9"].cwRemovedAt);
  assert.deepEqual(st.watched, []);
  assert.equal(st.seriesDone["9"], undefined);
});

test("clearAll empties movie + series history but keeps live recents", () => {
  const st = fresh();
  H.logPlay(st, { mode: "movie", id: "7" });
  st.recents.movie = [7]; st.recents.live = [3];
  st.progress["movie:7"] = { p: 100, d: 900, t: 1 };
  st.watched = ["movie:7", "series:5", "55", "other"];
  H.clearAll(st, 9);
  assert.deepEqual(st.recents, { movie: [], series: [], live: [3], disk: [] });
  assert.deepEqual(st.progress, {});
  assert.deepEqual(st.playLog, []);
  assert.deepEqual(st.watched, ["other"]);
});

test("hidden titles match by id or by TMDB id (another copy of the title)", () => {
  const st = fresh();
  H.setHidden(st, { mode: "movie", id: 7, tmdb: 900, name: "A", hidden: true, now: 1 });
  const f = H.hiddenFilter(st.hidden, (m, id) => ({ 8: 900, 9: 901 })[id] || null);
  assert.equal(f("movie", 7), true);
  assert.equal(f("movie", 8), true);
  assert.equal(f("movie", 9), false);
  assert.equal(f("series", 7), false);
  H.setHidden(st, { mode: "movie", id: 7, hidden: false });
  assert.deepEqual(st.hidden, []);
});

test("recentCompleted: finished or mostly watched only", () => {
  const st = fresh();
  H.logPlay(st, { mode: "movie", id: "1", now: 10 });
  H.logPlay(st, { mode: "movie", id: "2", now: 20 });
  H.logPlay(st, { mode: "movie", id: "3", now: 30 });
  st.watched = ["movie:1"]; // finished (the progress route marks it)
  st.progress["movie:2"] = { p: 600, d: 6000, t: 20 }; // 10%: abandoned
  st.progress["movie:3"] = { p: 5000, d: 6000, t: 30 }; // 83%
  assert.deepEqual(H.recentCompleted(st, "movie"), [3, 1]);
  H.logPlay(st, { mode: "series", id: "501", sid: 9, now: 40 });
  assert.deepEqual(H.recentCompleted(st, "series"), []);
  st.lastEpisode["9"] = { episode_id: "502", auto: true };
  assert.deepEqual(H.recentCompleted(st, "series"), [9]);
});

test("normalizers drop junk and cap", () => {
  assert.deepEqual(H.normalizeLog([{ k: "movie:1", t: 5 }, { k: "bad", t: 1 }, { k: "movie:1", t: 9 }, null]), [{ k: "movie:1", t: 5 }]);
  assert.deepEqual(H.normalizeHidden([{ mode: "live", id: 1 }, { mode: "movie", id: "2", name: "x" }]).map((h) => h.id), [2]);
});

const SERVER = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
test("history routes take no profile id: they only ever act on the active profile", () => {
  for (const m of SERVER.matchAll(/app\.(?:get|post|put|delete)\("(\/api\/(?:history|play-something)[^"]*)"/g)) {
    assert.ok(!/:profile|:pid/i.test(m[1]), m[1]);
  }
  const block = SERVER.slice(SERVER.indexOf("// ── Watch history"), SERVER.indexOf("// Saves playback position for a movie"));
  assert.ok(!/req\.(body|params|query)\??\.(profileId|profile)\b/.test(block), "profile id taken from the request");
  assert.ok((block.match(/getProfileState\(req\.profileId\)/g) || []).length >= 6);
});

test("a paused profile records nothing from play-event, progress or PUT", () => {
  assert.match(SERVER, /userState\.historyPaused && mode !== "live"\) return res\.json\(\{ ok: true, paused: true/);
  assert.match(SERVER, /if \(userState\.historyPaused\) return res\.json\(\{ ok: true, paused: true \}\)/);
  assert.match(SERVER, /const paused = userState\.historyPaused === true;/);
});

test("a barely started logged movie is not a Because-you-watched seed", () => {
  const st = fresh();
  H.logPlay(st, { mode: "movie", id: "4", now: 5 });
  assert.deepEqual(H.recentCompleted(st, "movie"), []);
});
test("clearAll leaves disk marks alone and the recents tombstone clears on a new play", () => {
  const st = fresh();
  st.watched = ["disk:5", "movie:1", "7"]; st.recents.series = [9];
  H.clearAll(st, 3);
  assert.deepEqual(st.watched, ["disk:5"]);
  assert.equal("disk:5" in st.watchedTomb, false);
  assert.deepEqual(H.filterRecentsTombstoned([9, 10], "series", st.watchedTomb), [10]);
  H.clearRecentTomb(st, "series", 9);
  assert.deepEqual(H.filterRecentsTombstoned([9], "series", st.watchedTomb), [9]);
});
