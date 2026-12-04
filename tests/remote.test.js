const test = require("node:test");
const assert = require("node:assert/strict");
const { createRegistry, parseTitleRef, ONLINE_MS, COMMAND_TTL_MS, JUST_STOPPED_MS } = require("../lib/remote");

function setup() {
  let t = 1_000_000;
  const reg = createRegistry({ now: () => t });
  const tick = (ms) => { t += ms; };
  const tv = (playing, extra = {}) => reg.checkIn("u1", "p1", { deviceId: "tv-aaaaaaaa", kind: "tv", name: "Den TV", playing, ...extra });
  const phone = (playing, profile = "p1") => reg.checkIn("u1", profile, { deviceId: "ph-bbbbbbbb", kind: "phone", name: "Pixel", playing });
  return { reg, tick, tv, phone };
}
const film = (over = {}) => ({ mode: "movie", id: "5", title: "Film", positionMs: 60_000, durationMs: 6_000_000, ...over });

test("title refs are validated", () => {
  assert.equal(parseTitleRef({ mode: "x", id: 1 }), null);
  assert.equal(parseTitleRef({ mode: "movie", id: "../1" }), null);
  assert.deepEqual(parseTitleRef({ mode: "series", id: 7, seriesId: 3, ext: "MKV" }), { mode: "series", id: "7", ext: "mkv", seriesId: "3" });
  assert.equal(parseTitleRef({ mode: "live", id: 7 }).ext, "m3u8");
});

test("TVs list: only this login's online TVs, position moves while playing", () => {
  const { reg, tick, tv, phone } = setup();
  tv(film());
  phone(null);
  tick(5_000);
  const [d, ...rest] = reg.tvs("u1");
  assert.equal(rest.length, 0);
  assert.equal(d.playing.positionMs, 65_000);
  assert.deepEqual(reg.tvs("u2"), []);
  tick(ONLINE_MS);
  assert.deepEqual(reg.tvs("u1"), []);
});

test("commands: long poll wakes on send, ack drops, stale ones expire", async () => {
  const { reg, tick, tv } = setup();
  const d = tv(null);
  const waiting = reg.waitCommands(d, 5_000);
  const seq = reg.send(d, { type: "play", mode: "movie", id: "5" });
  const got = await waiting;
  assert.equal(got.length, 1);
  assert.equal(got[0].sentAt, undefined);
  tv(null, { after: seq });
  assert.deepEqual(await reg.waitCommands(d, 0), []);
  reg.send(d, { type: "pause" });
  tick(COMMAND_TTL_MS + 1);
  assert.deepEqual(await reg.waitCommands(d, 0), []);
});

test("a report does not cut a held poll short", async () => {
  const { reg, tv } = setup();
  const d = tv(null);
  let woke = false;
  const waiting = reg.waitCommands(d, 5_000).then((c) => { woke = true; return c; });
  await reg.waitCommands(d, 0);
  await new Promise((r) => setImmediate(r));
  assert.equal(woke, false);
  reg.send(d, { type: "pause" });
  assert.equal((await waiting).length, 1);
});

test("a client that goes away does not swallow the command", async () => {
  const { reg, tv } = setup();
  const d = tv(null);
  let gone;
  const waiting = reg.waitCommands(d, 5_000, (fn) => { gone = fn; });
  gone();
  assert.deepEqual(await waiting, []);
  reg.send(d, { type: "pause" });
  assert.equal((await reg.waitCommands(d, 0)).length, 1);
});

test("waitStopped needs the command taken and nothing playing; else the command is dropped", async () => {
  const { reg, tv } = setup();
  const d = tv(film());
  let seq = reg.send(d, { type: "stop" });
  const p = reg.waitStopped(d, seq, 5_000);
  tv(null, { after: seq });
  assert.equal(await p, true);
  tv(film());
  seq = reg.send(d, { type: "stop" });
  assert.equal(await reg.waitStopped(d, seq, 20), false);
  assert.deepEqual(await reg.waitCommands(d, 0), []);
});

test("holders: a silent player and a title on its way both count", () => {
  const { reg, tick, tv, phone } = setup();
  const d = tv(film());
  phone(null);
  tick(ONLINE_MS + 1);
  assert.deepEqual(reg.holders("u1"), [d], "silent but maybe still streaming");
  tick(60_000);
  assert.deepEqual(reg.holders("u1"), []);
  tv(null);
  reg.send(d, { type: "play", mode: "movie", id: "5" });
  assert.deepEqual(reg.holders("u1"), [d], "pending start");
  tv(film());
  tv(null);
  assert.deepEqual(reg.holders("u1"), []);
});

test("a TV in the background is not offered; bye is remembered past the next check-in", () => {
  const { reg, tv, phone } = setup();
  tv(film(), { away: true });
  assert.deepEqual(reg.tvs("u1"), []);
  reg.bye("u1", "tv-aaaaaaaa");
  phone(null);
  assert.equal(reg.handoffFor("u1", "p1", "ph-bbbbbbbb").positionMs, 60_000);
});

test("handoff: playing elsewhere, then just stopped, then forgotten", () => {
  const { reg, tick, tv, phone } = setup();
  phone(null);
  tv(film());
  tick(4_000);
  let h = reg.handoffFor("u1", "p1", "ph-bbbbbbbb");
  assert.equal(h.device, "Den TV");
  assert.equal(h.playing, true);
  assert.equal(h.positionMs, 64_000);
  assert.equal(reg.handoffFor("u1", "p2", "ph-bbbbbbbb"), null, "another profile");
  assert.equal(reg.handoffFor("u1", "p1", "tv-aaaaaaaa"), null, "not to itself");
  tv(film({ positionMs: 90_000, paused: true }));
  tv(null);
  tick(60_000);
  h = reg.handoffFor("u1", "p1", "ph-bbbbbbbb");
  assert.equal(h.playing, false);
  assert.equal(h.positionMs, 90_000);
  tick(JUST_STOPPED_MS);
  assert.equal(reg.handoffFor("u1", "p1", "ph-bbbbbbbb"), null);
});

test("handoff: a silent device counts as stopped; finished and newer-here are skipped", () => {
  const { reg, tick, tv, phone } = setup();
  tv(film());
  tick(ONLINE_MS + 1);
  assert.equal(reg.handoffFor("u1", "p1", "ph-bbbbbbbb").playing, false);
  tv(film({ positionMs: 5_900_000 }));
  assert.equal(reg.handoffFor("u1", "p1", "ph-bbbbbbbb"), null, "finished");
  tv(film());
  tv(null);
  tick(1_000);
  phone(film({ positionMs: 70_000 }));
  assert.equal(reg.handoffFor("u1", "p1", "ph-bbbbbbbb"), null, "playing here");
  phone(null);
  assert.equal(reg.handoffFor("u1", "p1", "ph-bbbbbbbb"), null, "this device had it later");
});

test("bye takes a TV off the list and records where it was", () => {
  const { reg, tv } = setup();
  tv(film());
  reg.bye("u1", "tv-aaaaaaaa");
  assert.deepEqual(reg.tvs("u1"), []);
  assert.equal(reg.handoffFor("u1", "p1", "ph-bbbbbbbb").positionMs, 60_000);
});

test("device count per login is capped and names are cleaned", () => {
  const { reg } = setup();
  for (let i = 0; i < 40; i++) reg.checkIn("u1", "p1", { deviceId: `dev-${String(i).padStart(8, "0")}`, kind: "tv", name: "a\n".repeat(80) });
  assert.ok(reg.list("u1").length <= 24);
  assert.ok(reg.list("u1").every((d) => d.name.length <= 40 && !d.name.includes("\n")));
  assert.equal(reg.checkIn("u1", "p1", { deviceId: "short" }), null);
});
