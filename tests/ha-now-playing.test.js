const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const { createHaNowPlaying, parseMap } = require("../lib/ha-now-playing");

function fakeHa(status = 200) {
  const posts = [];
  const srv = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      posts.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b || "{}") });
      res.statusCode = srv.status;
      res.end("{}");
    });
  });
  srv.status = status;
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ srv, posts, base: `http://127.0.0.1:${srv.address().port}` })));
}
const settle = () => new Promise((r) => setTimeout(r, 40));
const play = (o = {}) => ({ mode: "movie", id: "1", title: "T", positionMs: 10_000, durationMs: 600_000, paused: false, ...o });
const dev = (playing, o = {}) => ({ deviceId: "abcdefgh1", name: "Den TV", playing, ...o });

async function setup(opts = {}) {
  const ha = await fakeHa(opts.status);
  let t = 1_000_000;
  const logs = [];
  const m = createHaNowPlaying({
    base: ha.base, token: "tok", map: "den tv=den_now", now: () => t,
    describe: (p) => ({ title: p.title, picture: "https://img/x.jpg", artist: "S1:E2 \u00b7 Show" }),
    log: { warn: (s) => logs.push(s), log: (s) => logs.push(s) }, ...opts.cfg,
  });
  return { ha, m, logs, adv: (ms) => (t += ms), close: () => { ha.srv.close(); ha.srv.closeAllConnections(); } };
}

test("parseMap: names and ids, slug validated, entity prefix stripped", () => {
  assert.deepStrictEqual(parseMap("Den TV=den_now, abc12345 = media_player.x_y ,bad=Bad Slug,=z"), [
    { key: "den tv", slug: "den_now" }, { key: "abc12345", slug: "x_y" },
  ]);
  assert.strictEqual(createHaNowPlaying({ base: "", token: "t", map: "a=b" }).enabled, false);
});

test("push shape, then no repeat until the title changes", async () => {
  const s = await setup();
  s.m.tick([dev(play())]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 1);
  const p = s.ha.posts[0];
  assert.strictEqual(p.url, "/api/states/media_player.den_now");
  assert.strictEqual(p.auth, "Bearer tok");
  assert.strictEqual(p.body.state, "playing");
  assert.strictEqual(p.body.attributes.media_title, "T");
  assert.strictEqual(p.body.attributes.entity_picture, "https://img/x.jpg");
  assert.strictEqual(p.body.attributes.media_duration, 600);
  assert.strictEqual(p.body.attributes.media_position, 10);
  assert.ok(p.body.attributes.media_position_updated_at);
  s.adv(5_000);
  s.m.tick([dev(play({ positionMs: 15_000 }))]); // normal progress
  await settle();
  assert.strictEqual(s.ha.posts.length, 1);
  s.m.observe(dev(play({ positionMs: 20_000, paused: true })));
  await settle();
  assert.strictEqual(s.ha.posts.length, 2);
  assert.strictEqual(s.ha.posts[1].body.state, "paused");
  s.m.observe(dev(play({ id: "2", title: "U", positionMs: 0 })));
  await settle();
  assert.strictEqual(s.ha.posts[2].body.attributes.media_title, "U");
  s.close();
});

test("seek pushes, heartbeat pushes", async () => {
  const s = await setup();
  s.m.tick([dev(play())]);
  s.adv(10_000);
  s.m.tick([dev(play({ positionMs: 20_000 }))]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 1);
  s.adv(1_000);
  s.m.tick([dev(play({ positionMs: 300_000 }))]); // jumped
  await settle();
  assert.strictEqual(s.ha.posts.length, 2);
  assert.strictEqual(s.ha.posts[1].body.attributes.media_position, 300);
  s.adv(61_000);
  s.m.tick([dev(play({ positionMs: 361_000 }))]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 3);
  s.close();
});

test("live: no position, no seek detection", async () => {
  const s = await setup();
  s.m.tick([dev(play({ mode: "live", durationMs: 0, positionMs: 0 }))]);
  s.adv(1_000);
  s.m.tick([dev(play({ mode: "live", durationMs: 0, positionMs: 99_000 }))]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 1);
  assert.strictEqual(s.ha.posts[0].body.attributes.media_position, undefined);
  s.close();
});

test("clears on stop, on bye/stale (playing null) and when the device vanishes; once", async () => {
  const s = await setup();
  s.m.tick([dev(play())]);
  s.m.tick([dev(null)]);
  s.m.tick([dev(null)]);
  await settle();
  assert.deepStrictEqual(s.ha.posts.map((p) => p.body.state), ["playing", "idle"]);
  s.m.tick([dev(play())]);
  s.m.tick([]); // device pruned
  await settle();
  assert.deepStrictEqual(s.ha.posts.map((p) => p.body.state), ["playing", "idle", "playing", "idle"]);
  assert.deepStrictEqual(s.ha.posts[3].body.attributes, {});
  s.close();
});

test("reset clears a stale state at startup; unmapped devices are ignored", async () => {
  const s = await setup();
  s.m.reset();
  s.m.tick([{ deviceId: "zzzzzzzz9", name: "Other TV", playing: play() }]);
  s.m.observe({ deviceId: "zzzzzzzz9", name: "Other TV", playing: play() });
  await settle();
  assert.deepStrictEqual(s.ha.posts.map((p) => p.body.state), ["idle"]);
  s.m.tick([{ deviceId: "ABCDEFGH1", name: "x", playing: play() }]);
  s.close();
  assert.strictEqual(s.m.maps.length, 1);
});

test("match by device id works too", async () => {
  const s = await setup({ cfg: { map: "ABCDEFGH1=den_now" } });
  s.m.tick([dev(play(), { name: "renamed" })]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 1);
  s.close();
});

test("HA down or erroring: swallowed, one log line, retried after the backoff", async () => {
  const s = await setup({ status: 500 });
  s.m.tick([dev(play())]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 1);
  assert.strictEqual(s.logs.length, 1);
  s.adv(1_000);
  s.m.tick([dev(play())]); // inside backoff
  await settle();
  assert.strictEqual(s.ha.posts.length, 1);
  s.ha.srv.status = 200;
  s.adv(31_000);
  s.m.tick([dev(play())]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 2);
  assert.strictEqual(s.logs.length, 2); // "reachable again"
  s.close();
  // Nothing listening at all: no throw, no unhandled rejection.
  const dead = createHaNowPlaying({ base: "http://127.0.0.1:1", token: "t", map: "den tv=den_now", log: { warn() {}, log() {} } });
  dead.tick([dev(play())]);
  dead.reset();
  await settle();
});

test("sparse position reports are not mistaken for seeks", async () => {
  const s = await setup();
  const rep = (at, pos) => dev(play({ positionMs: pos + 15_000, reportedMs: pos, reportedAt: at })); // view caps extrapolation
  s.m.tick([dev(play({ positionMs: 10_000, reportedMs: 10_000, reportedAt: 1_000_000 }))]);
  for (let i = 1; i <= 8; i++) { s.adv(10_000); s.m.tick([rep(1_000_000, 10_000)]); }
  s.m.tick([dev(play({ positionMs: 100_000, reportedMs: 100_000, reportedAt: 1_090_000 }))]);
  await settle();
  assert.strictEqual(s.ha.posts.length, 2);
  assert.strictEqual(s.ha.posts[0].body.attributes.media_position_updated_at, new Date(1_000_000).toISOString());
  s.close();
});
