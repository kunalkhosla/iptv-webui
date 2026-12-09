const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../lib/cameras");

const ENV = {
  HA_URL: "http://ha.invalid:8123/", HA_TOKEN: "t",
  CAMERA_ALLOWLIST: "Front Door=camera.cam_a, Yard=camera.cam_b,Bad=light.kitchen,Evil=camera.x/../y,Front Door=camera.cam_c",
  CAMERA_TRIGGERS: "Front Door=binary_sensor.m1:Motion|binary_sensor.d1:Door opened|switch.x:Nope,Yard=binary_sensor.p1:Person,Ghost=binary_sensor.g",
};

test("config: only valid camera and sensor ids survive, names become ids", () => {
  const cfg = c.parseConfig(ENV);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.base, "http://ha.invalid:8123");
  assert.deepEqual(cfg.cameras.map((x) => [x.id, x.entity]), [["front-door", "camera.cam_a"], ["yard", "camera.cam_b"]]);
  assert.deepEqual(cfg.cameras[0].triggers, [{ entity: "binary_sensor.m1", label: "Motion" }, { entity: "binary_sensor.d1", label: "Door opened" }]);
  assert.equal(c.parseConfig({ ...ENV, HA_TOKEN: "" }).enabled, false);
  assert.equal(c.parseConfig({ ...ENV, CAMERA_ALLOWLIST: "" }).enabled, false);
});

test("settings are normalised", () => {
  const cams = c.parseConfig(ENV).cameras;
  assert.deepEqual(c.normSettings(undefined, cams), { on: true, cameras: ["front-door", "yard"], durationS: 20, quiet: null });
  const s = c.normSettings({ on: false, cameras: ["yard", "nope", "yard"], durationS: 999, quiet: { from: "22:00", to: "07:00" } }, cams);
  assert.deepEqual(s, { on: false, cameras: ["yard"], durationS: 60, quiet: { from: "22:00", to: "07:00" } });
  assert.equal(c.normSettings({ quiet: { from: "25:00", to: "07:00" } }, cams).quiet, null);
  assert.equal(c.normSettings({ quiet: { from: "08:00", to: "08:00" } }, cams).quiet, null);
});

test("quiet hours wrap midnight", () => {
  const q = { from: "22:00", to: "07:00" };
  const at = (h, m) => Date.UTC(2026, 0, 5, h, m);
  assert.equal(c.inQuietHours(q, at(23, 0), "UTC"), true);
  assert.equal(c.inQuietHours(q, at(6, 59), "UTC"), true);
  assert.equal(c.inQuietHours(q, at(7, 0), "UTC"), false);
  assert.equal(c.inQuietHours(q, at(12, 0), "UTC"), false);
  assert.equal(c.inQuietHours({ from: "09:00", to: "17:00" }, at(12, 0), "UTC"), true);
  assert.equal(c.inQuietHours(null, at(12, 0), "UTC"), false);
});

test("triggers: hold, blips, cooldown, baselines and gaps", () => {
  let t = 1000;
  const cfg = c.parseConfig(ENV);
  const e = c.createTriggerEngine({ cameras: cfg.cameras, cooldownMs: 60_000, holdMs: 2000, stormMax: 99, now: () => t });
  const st = (o) => new Map(Object.entries(o));
  const ev = (o) => e.observe(st(o)).events;
  assert.deepEqual(ev({ "binary_sensor.m1": "on" }), [], "first reading is a baseline");
  ev({ "binary_sensor.m1": "off" });
  t += 1000;
  assert.deepEqual(ev({ "binary_sensor.m1": "on" }), [], "not yet held");
  t += 1000; assert.deepEqual(ev({ "binary_sensor.m1": "on" }), [], "1 s");
  t += 1100;
  assert.deepEqual(ev({ "binary_sensor.m1": "on" }).map((h) => [h.camera.id, h.label]), [["front-door", "Motion"]], "held 2 s");
  t += 1000; assert.deepEqual(ev({ "binary_sensor.m1": "on" }), [], "fires once per press");
  ev({ "binary_sensor.m1": "off" });
  t += 1000; ev({ "binary_sensor.m1": "on" }); t += 3000;
  assert.deepEqual(ev({ "binary_sensor.m1": "on" }), [], "cooldown");
  ev({ "binary_sensor.m1": "off", "binary_sensor.d1": "off" });
  t += 61_000;
  ev({ "binary_sensor.d1": "on" }); t += 500;
  ev({ "binary_sensor.d1": "off" });
  t += 5000;
  assert.equal(ev({ "binary_sensor.d1": "on" }).length, 1, "a second blip within 30 s counts at once");
  ev({ "binary_sensor.p1": "unavailable" });
  assert.deepEqual(ev({ "binary_sensor.p1": "on" }), [], "unavailable -> on is not an edge");
  t += 5000;
  assert.deepEqual(ev({ "binary_sensor.p1": "on" }), []);
  e.reset();
  ev({ "binary_sensor.p1": "off" });
  ev({ "binary_sensor.p1": "on" }); t += 2500;
  assert.equal(ev({ "binary_sensor.p1": "on" }).length, 1);
  assert.deepEqual(ev({ "binary_sensor.zzz": "on" }), []);
});

test("storm: more than N triggers in 10 minutes pauses popups for 15 with one notice", () => {
  let t = 1000;
  const cfg = c.parseConfig(ENV);
  const e = c.createTriggerEngine({ cameras: cfg.cameras, cooldownMs: 1000, holdMs: 0, stormMax: 3, now: () => t });
  const press = () => { e.observe(new Map([["binary_sensor.m1", "off"]])); t += 10; return e.observe(new Map([["binary_sensor.m1", "on"]])); };
  const out = [];
  for (let i = 0; i < 6; i++) { out.push(press()); t += 5000; }
  assert.deepEqual(out.map((o) => o.events.length), [1, 1, 1, 0, 0, 0]);
  assert.deepEqual(out.map((o) => o.notice), [false, false, false, true, false, false], "one notice");
  assert.equal(e.paused(), true);
  t += 15 * 60_000;
  assert.equal(e.paused(), false);
  assert.equal(press().events.length, 1, "popups are back");
});

test("snoozes: time, until the title stops, resume", () => {
  let t = 1000;
  const z = c.createSnoozes({ now: () => t });
  z.set("a", t + 1000);
  z.set("b", t + 10_000, "movie:5");
  assert.equal(z.active("a").kind, "time");
  assert.equal(z.active("b", "movie:5").kind, "title");
  t += 1500;
  assert.equal(z.active("a"), null, "expired");
  assert.equal(z.active("b", null), null, "stopped playing");
  assert.equal(z.active("b", "movie:5"), null, "and gone for good");
  z.set("c", t + 5000, "movie:5");
  assert.equal(z.active("c", "movie:6"), null, "another title");
  assert.deepEqual(Object.keys(c.createSnoozes({ initial: z.toJSON() }).toJSON()), Object.keys(z.toJSON()));
  assert.equal(c.msUntilHour(7, Date.UTC(2026, 0, 5, 23, 30), "UTC"), 7.5 * 3600e3);
  assert.equal(c.msUntilHour(7, Date.UTC(2026, 0, 5, 3, 0), "UTC"), 4 * 3600e3);
});

test("leases: bound to user + profile, expire, close, cap, idle, replace", () => {
  let t = 1_700_000_000_000;
  const L = c.createStreamLeases({ secret: "s", maxStreams: 3, ttlMs: 90_000, idleMs: 15_000, now: () => t });
  const o = (n, extra = {}) => L.open({ userId: "u", profileId: "p", deviceId: `dev-${n}-aaaaaa`, cameraId: "yard", ...extra });
  const a = o(1);
  assert.ok(a.ok);
  assert.equal(L.get(a.token, "u", "p")?.cameraId, "yard");
  assert.equal(L.get(a.token, "u", "other"), null, "another profile");
  assert.equal(L.get(a.token, "v", "p"), null, "another user");
  assert.equal(L.get(a.token.slice(0, -2) + "xx", "u", "p"), null, "forged mac");
  assert.equal(L.get("nonsense", "u", "p"), null);
  const forged = a.token.replace(/\.\d+\./, `.${t + 9e9}.`);
  assert.equal(L.get(forged, "u", "p"), null, "exp is signed");
  assert.ok(o(2).ok);
  assert.deepEqual(o(3), { ok: false, error: "busy" }, "one profile cannot hold every slot");
  assert.ok(o(4, { profileId: "q" }).ok);
  assert.deepEqual(o(5, { profileId: "r" }), { ok: false, error: "busy" }, "global cap");
  assert.ok(o(1).ok, "same device + camera replaces its own lease");
  assert.equal(L.get(a.token, "u", "p"), null);
  t += 20_000;
  assert.equal(L.count(), 0, "idle leases reaped");
  const b = o(1);
  t += 10_000; assert.ok(L.get(b.token, "u", "p"));
  t += 10_000; assert.ok(L.get(b.token, "u", "p"), "activity keeps it alive");
  L.close(L.get(b.token, "u", "p"));
  assert.equal(L.get(b.token, "u", "p"), null);
  const d = o(1);
  for (let i = 0; i < 10; i++) { t += 10_000; L.get(d.token, "u", "p"); }
  assert.equal(L.get(d.token, "u", "p"), null, "absolute expiry");
});

const jpeg = (n, fill = 1) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);

test("mjpeg parser: frames split across chunks, and refuses parts without a length", () => {
  const got = [];
  const parse = c.createMjpegParser((f) => got.push(f.length));
  const part = (j) => Buffer.concat([Buffer.from(`--frameboundary\r\nContent-Type: image/jpeg\r\nContent-Length: ${j.length}\r\n\r\n`), j, Buffer.from("\r\n")]);
  const all = Buffer.concat([part(jpeg(300)), part(jpeg(500))]);
  for (let i = 0; i < all.length; i += 37) parse(all.subarray(i, i + 37));
  assert.deepEqual(got, [304, 504]);
  assert.throws(() => c.createMjpegParser(() => {})(Buffer.from("--b\r\nContent-Type: image/jpeg\r\n\r\nxxxx")));
  assert.throws(() => c.createMjpegParser(() => {})(Buffer.from("--b\r\nContent-Length: 99999999\r\n\r\n")));
});

test("ha client: allowlisted paths only, bearer sent, redirects refused", async () => {
  const seen = [];
  const ha = c.createHaClient({ base: "http://ha:1", token: "SECRET", fetchImpl: async (url, o) => { seen.push([url, o.headers.Authorization, o.redirect]); return new Response(jpeg(200), { status: 200 }); } });
  await ha.snapshot({ entity: "camera.cam_a" });
  assert.deepEqual(seen[0], ["http://ha:1/api/camera_proxy/camera.cam_a", "Bearer SECRET", "error"]);
  await assert.rejects(ha.snapshot({ entity: "camera.a/../../x" }));
  await assert.rejects(ha.snapshot({ entity: "light.kitchen" }));
  await assert.rejects(ha.sensorState("binary_sensor.a?x=1"));
  await assert.rejects(ha.sensorState("lock.front_door"));
  assert.equal(seen.length, 1);
});

test("frame hub: mjpeg frames shared, thinned, falls back to stills, stops when unwatched", async () => {
  const cam = { id: "yard", entity: "camera.cam_b" };
  let watching = true, mjpegCalls = 0, snaps = 0, mjpegOk = true;
  const ha = {
    async mjpeg(_c, signal) {
      mjpegCalls++;
      if (!mjpegOk) throw new Error("no mjpeg (502)");
      const part = (j) => Buffer.concat([Buffer.from(`--b\r\nContent-Type: image/jpeg\r\nContent-Length: ${j.length}\r\n\r\n`), j, Buffer.from("\r\n")]);
      let i = 0;
      return new ReadableStream({
        async pull(ctl) {
          if (signal.aborted) return ctl.close();
          await new Promise((r) => setTimeout(r, 20));
          ctl.enqueue(new Uint8Array(part(jpeg(300, ++i % 250))));
        },
      });
    },
    async snapshot() { snaps++; return jpeg(400, 9); },
  };
  const hub = c.createFrameHub({ ha, watched: () => watching, scale: async (b) => b, minGapMs: 100, stillGapMs: 100, lingerMs: 1500 });
  const f1 = await hub.next(cam, 0);
  assert.ok(f1 && f1.jpg[0] === 0xff);
  const f2 = await hub.next(cam, f1.seq);
  assert.ok(f2.seq > f1.seq);
  assert.ok(await hub.next(cam, 99999, 100), "a client ahead of a restarted hub starts over");
  assert.equal(hub.active(), 1);
  watching = false;
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(hub.active(), 0, "stopped after the linger");
  const calls = mjpegCalls;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(mjpegCalls, calls, "no more upstream traffic");

  mjpegOk = false; watching = true;
  const f3 = await hub.next(cam, 0);
  assert.ok(f3 && snaps >= 1, "falls back to stills");
  hub.stopAll();
});

test("rate limiter", () => {
  let t = 0;
  const r = c.createRateLimiter({ max: 2, windowMs: 1000, now: () => t });
  assert.deepEqual([r.allow("a"), r.allow("a"), r.allow("a"), r.allow("b")], [true, true, false, true]);
  t += 1001;
  assert.equal(r.allow("a"), true);
});

test("ha client: streamUrl asks HA's websocket for the HLS stream and never leaks the token", async () => {
  const sent = [];
  class FakeWS {
    constructor(url) { this.url = url; setTimeout(() => this.onmessage({ data: JSON.stringify({ type: "auth_required" }) }), 0); }
    send(s) {
      const m = JSON.parse(s); sent.push(m);
      if (m.type === "auth") setTimeout(() => this.onmessage({ data: JSON.stringify({ type: "auth_ok" }) }), 0);
      if (m.type === "camera/stream") setTimeout(() => this.onmessage({ data: JSON.stringify({ id: 1, type: "result", success: true, result: { url: "/api/hls/abc/master_playlist.m3u8" } }) }), 0);
    }
    close() { this.closed = true; }
  }
  const ha = c.createHaClient({ base: "http://ha:1", token: "SECRET", WebSocketImpl: FakeWS });
  const url = await ha.streamUrl({ entity: "camera.cam_a" });
  assert.equal(url, "http://ha:1/api/hls/abc/master_playlist.m3u8");
  assert.ok(!url.includes("SECRET"));
  assert.deepEqual(sent.map((m) => m.type), ["auth", "camera/stream"]);
  await assert.rejects(ha.streamUrl({ entity: "light.kitchen" }));
});

test("readStreamFrames: ffmpeg multipart output becomes whole frames, abort kills it", async () => {
  const { EventEmitter } = require("node:events");
  let killed = false, args;
  const spawnImpl = (_bin, a) => {
    args = a;
    const p = new EventEmitter();
    p.stdout = new EventEmitter();
    p.kill = () => { killed = true; setImmediate(() => p.emit("close")); };
    setImmediate(() => {
      const part = (j) => Buffer.concat([Buffer.from(`--khouchcam\r\nContent-type: image/jpeg\r\nContent-length: ${j.length}\r\n\r\n`), j, Buffer.from("\r\n")]);
      const all = Buffer.concat([part(jpeg(200, 1)), part(jpeg(300, 2))]);
      p.stdout.emit("data", all.subarray(0, 120)); // split mid-frame
      p.stdout.emit("data", all.subarray(120));
    });
    return p;
  };
  const got = [];
  const ctl = new AbortController();
  const done = c.readStreamFrames("http://ha/api/hls/x/master_playlist.m3u8", (j) => got.push(j.length), { signal: ctl.signal, spawnImpl, fps: 12, width: 480 });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(got.length, 2);
  assert.ok(args.join(" ").includes("fps=12") && args.join(" ").includes("min(480,iw)"));
  assert.ok(!args.join(" ").includes("Bearer"));
  assert.ok(args.indexOf("-re") >= 0 && args.indexOf("-re") < args.indexOf("-i"), "paced at native rate, before -i");
  ctl.abort();
  await done;
  assert.ok(killed);
});

test("frame hub: prefers the HLS stream, falls back when it yields nothing, warm keeps it up", async () => {
  const cam = { id: "yard", entity: "camera.cam_b" };
  let hlsFrames = true, urls = 0, snaps = 0, watching = false;
  const ha = {
    async streamUrl() { urls++; return "http://ha/api/hls/x/master_playlist.m3u8"; },
    async mjpeg() { throw new Error("no mjpeg (500)"); },
    async snapshot() { snaps++; return jpeg(400, 9); },
  };
  const readStream = async (_u, onFrame, { signal }) => {
    if (!hlsFrames) return;
    let i = 0;
    while (!signal.aborted) { onFrame(jpeg(500, ++i % 250)); await new Promise((r) => setTimeout(r, 10)); }
  };
  const hub = c.createFrameHub({ ha, watched: () => watching, readStream, scale: async (b) => b, stillGapMs: 100, lingerMs: 200 });
  hub.warm(cam, 1500);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(hub.active(), 1, "warm hub survives without a viewer");
  assert.equal(hub.mode(cam.id), "hls");
  const f = await hub.next(cam, 0);
  assert.ok(f && f.jpg.length === 504, "hls frames are published as they come");
  assert.equal(snaps, 0);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(hub.active(), 0, "gone after warm window plus linger");

  hlsFrames = false; watching = true;
  const g = await hub.next(cam, 0);
  assert.ok(g && snaps >= 1, "falls back to stills when hls gives no frames");
  hub.stopAll();
});

test("CAMERA_RTSP: parsed per camera, bad schemes dropped, never in the public shape", () => {
  const cfg = c.parseConfig({ ...ENV, CAMERA_RTSP: `${ENV.CAMERA_ALLOWLIST.split("=")[0]}=rtsp://u:p%40ss@10.0.0.2:554/x_sub,Nope=rtsp://a/b,${ENV.CAMERA_ALLOWLIST.split("=")[0]}2=http://evil/x` });
  const first = cfg.cameras[0];
  assert.equal(first.rtsp, "rtsp://u:p%40ss@10.0.0.2:554/x_sub");
  assert.equal(cfg.cameras.filter((x) => x.rtsp).length, 1);
  const bad = c.parseConfig({ ...ENV, CAMERA_RTSP: `${first.name}=http://x/y,${first.name}=file:///etc/passwd` });
  assert.equal(bad.cameras[0].rtsp, undefined);
});

test("readRtspFrames: tcp, low-delay, no pacing, frames delivered, abort kills", async () => {
  const { EventEmitter } = require("node:events");
  let killed = false, args;
  const spawnImpl = (_b, a) => {
    args = a;
    const p = new EventEmitter();
    p.stdout = new EventEmitter();
    p.kill = () => { killed = true; setImmediate(() => p.emit("close")); };
    setImmediate(() => {
      const j = jpeg(200, 1);
      p.stdout.emit("data", Buffer.concat([Buffer.from(`--khouchcam\r\nContent-type: image/jpeg\r\nContent-length: ${j.length}\r\n\r\n`), j, Buffer.from("\r\n")]));
    });
    return p;
  };
  const got = [];
  const ctl = new AbortController();
  const done = c.readRtspFrames("rtsp://u:p@h/x", (j) => got.push(j.length), { signal: ctl.signal, spawnImpl, fps: 8, width: 320 });
  await new Promise((r) => setTimeout(r, 30));
  const a = args.join(" ");
  assert.equal(got.length, 1);
  assert.ok(a.includes("-rtsp_transport tcp") && a.includes("allowed_media_types video") && a.includes("fps=8") && !args.includes("-re"));
  ctl.abort();
  await done;
  assert.ok(killed);
});

test("frame hub: rtsp first (no HA stream lookup), falls back to HLS, log never carries the url", async () => {
  const cam = { id: "yard", entity: "camera.cam_b", rtsp: "rtsp://user:SECRET@10.0.0.2/x" };
  let urls = 0, rtspOk = true; const logs = [];
  const ha = { async streamUrl() { urls++; return "http://ha/api/hls/x/master_playlist.m3u8"; }, async mjpeg() { throw new Error("no"); }, async snapshot() { return jpeg(400, 9); } };
  const feed = (n) => async (_u, onFrame, { signal }) => { let i = 0; while (!signal.aborted) { onFrame(jpeg(n, ++i % 250)); await new Promise((r) => setTimeout(r, 10)); } };
  const readRtsp = async (u, onFrame, o) => { if (!rtspOk) throw new Error(`boom ${u}`); return feed(300)(u, onFrame, o); };
  const hub = c.createFrameHub({ ha, watched: () => true, readRtsp, readStream: feed(500), scale: async (b) => b, lingerMs: 200, log: (m) => logs.push(m) });
  const f = await hub.next(cam, 0);
  assert.equal(hub.mode(cam.id), "rtsp");
  assert.ok(f && f.jpg.length === 304 && urls === 0, "rtsp frames, HA never asked for a stream");
  hub.stopAll();
  rtspOk = false;
  const hub2 = c.createFrameHub({ ha, watched: () => true, readRtsp, readStream: feed(500), scale: async (b) => b, lingerMs: 200, log: (m) => logs.push(m) });
  const g = await hub2.next(cam, 0);
  assert.equal(hub2.mode(cam.id), "hls");
  assert.ok(g && urls >= 1);
  hub2.stopAll();
  assert.ok(!logs.join("\n").includes("SECRET") && !logs.join("\n").includes("boom"), "credentials never reach the log");
});

test("frame hub: keepWarm runs the source with no viewer and warm() never shortens it", async () => {
  const cam = { id: "yard", entity: "camera.cam_b", rtsp: "rtsp://u:p@h/x" };
  let frames = 0;
  const readRtsp = async (_u, onFrame, { signal }) => { while (!signal.aborted) { frames++; onFrame(jpeg(300, frames % 250)); await new Promise((r) => setTimeout(r, 10)); } };
  const hub = c.createFrameHub({ ha: {}, watched: () => false, readRtsp, scale: async (b) => b, lingerMs: 100 });
  hub.keepWarm(cam);
  hub.warm(cam, 50);
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(hub.active(), 1, "still up with no viewer");
  const f = await hub.next(cam, 0, 100);
  assert.ok(f && f.seq > 10, "frames already flowing: no start-up wait");
  hub.stopAll();
  assert.equal(c.parseConfig({ ...ENV }).keepWarm, true);
  assert.equal(c.parseConfig({ ...ENV, CAMERA_KEEP_WARM: "0" }).keepWarm, false);
});

test("frame hub: a stale frame is never served as live; kept-warm hub with rtsp down stays off HA", async () => {
  const cam = { id: "yard", entity: "camera.cam_b", rtsp: "rtsp://u:p@h/x" };
  let t = 1000, urls = 0, rtspCalls = 0, mode = "ok";
  const ha = { async streamUrl() { urls++; throw new Error("no"); }, async mjpeg() { throw new Error("no"); }, async snapshot() { urls++; throw new Error("no"); } };
  const readRtsp = async (_u, onFrame, { signal }) => { rtspCalls++; if (mode === "down") throw new Error("down"); onFrame(jpeg(300, 1)); await new Promise((r) => signal.addEventListener("abort", r, { once: true })); };
  const hub = c.createFrameHub({ ha, watched: () => false, readRtsp, scale: async (b) => b, now: () => t, maxAgeMs: 6000 });
  hub.keepWarm(cam);
  assert.ok(await hub.next(cam, 0, 500), "fresh frame served");
  t += 7000;
  assert.equal(await hub.next(cam, 0, 100), null, "7 s old frame is not served");
  hub.stopAll();
  mode = "down";
  const hub2 = c.createFrameHub({ ha, watched: () => false, readRtsp, scale: async (b) => b });
  hub2.keepWarm(cam);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(urls, 0, "HA never touched while rtsp is down and nobody watches");
  assert.ok(rtspCalls >= 2);
  hub2.stopAll();
});

test("frame hub: kept-warm, rtsp down: a viewer gets the HA fallback, and it is dropped again once nobody watches", async () => {
  const cam = { id: "yard", entity: "camera.cam_b", rtsp: "rtsp://u:p@h/x" };
  let watching = false, hls = 0, hlsAlive = false;
  const ha = { async streamUrl() { hls++; return "http://ha/api/hls/x/master_playlist.m3u8"; }, async mjpeg() { throw new Error("no"); }, async snapshot() { throw new Error("no"); } };
  const readRtsp = async () => { throw new Error("down"); };
  const readStream = async (_u, onFrame, { signal }) => { hlsAlive = true; while (!signal.aborted) { onFrame(jpeg(300, 1)); await new Promise((r) => setTimeout(r, 20)); } hlsAlive = false; };
  const hub = c.createFrameHub({ ha, watched: () => watching, readRtsp, readStream, scale: async (b) => b, lingerMs: 200 });
  hub.keepWarm(cam);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(hls, 0, "nobody watching: HA untouched");
  watching = true;
  const f = await hub.next(cam, 0, 4000);
  assert.ok(f, "viewer served within the retry nap, not after 30 s");
  assert.equal(hub.mode(cam.id), "hls");
  watching = false;
  await new Promise((r) => setTimeout(r, 2800));
  assert.equal(hlsAlive, false, "fallback stopped after the viewer left");
  hub.stopAll();
});

test("rtsp main stream: vaapi args, hub prefers it and falls back to the sub stream", async () => {
  const { EventEmitter } = require("node:events");
  let args;
  const spawnImpl = (_b, a) => { args = a; const p = new EventEmitter(); p.stdout = new EventEmitter(); p.kill = () => setImmediate(() => p.emit("close")); setImmediate(() => p.emit("close")); return p; };
  await c.readRtspFrames("rtsp://u:p@h/m", () => {}, { spawnImpl, vaapi: "/dev/dri/renderD128", width: 960, quality: 6, fps: 10 });
  const a = args.join(" ");
  assert.ok(a.includes("-hwaccel vaapi") && a.includes("scale_vaapi=w='min(960,iw)'") && a.includes("hwdownload") && a.includes("-q:v 6"));
  const cfg = c.parseConfig({ ...ENV, CAMERA_RTSP_HD: "Yard=rtsp://u:p@h/main,Front Door=http://x/y" });
  assert.equal(cfg.cameras.find((x) => x.id === "yard").rtspHd, "rtsp://u:p@h/main");
  assert.equal(cfg.cameras.find((x) => x.id === "front-door").rtspHd, undefined);
  const cam = { id: "yard", entity: "camera.cam_b", rtsp: "rtsp://u:p@h/sub", rtspHd: "rtsp://u:p@h/main" };
  let hdOk = true; const seen = [];
  const readRtsp = async (u, onFrame, o) => { seen.push(u.endsWith("main") ? `hd:${o.vaapi ? "hw" : "sw"}` : "sub"); if (u.endsWith("main") && !hdOk) throw new Error("x"); while (!o.signal.aborted) { onFrame(jpeg(300, 1)); await new Promise((r) => setTimeout(r, 10)); } };
  const mk = () => c.createFrameHub({ ha: {}, watched: () => true, readRtsp, vaapi: "/dev/dri/renderD128", scale: async (b) => b, lingerMs: 100 });
  let hub = mk();
  await hub.next(cam, 0, 1000);
  assert.equal(hub.mode(cam.id), "rtsp-hd");
  assert.equal(seen[0], "hd:hw");
  hub.stopAll();
  hdOk = false; seen.length = 0;
  hub = mk();
  await hub.next(cam, 0, 1000);
  assert.equal(hub.mode(cam.id), "rtsp");
  assert.deepEqual(seen, ["hd:hw", "sub"]);
  hub.stopAll();
  for (const v of ["0", "off", "false", "-x", "dev/dri"]) assert.equal(c.parseConfig({ ...ENV, CAMERA_VAAPI: v }).vaapi, "", v);
  assert.equal(c.parseConfig({ ...ENV, CAMERA_VAAPI: "/dev/dri/renderD129" }).vaapi, "/dev/dri/renderD129");
  hub = c.createFrameHub({ ha: {}, watched: () => true, readRtsp, vaapi: "", scale: async (b) => b });
  seen.length = 0; hdOk = true;
  await hub.next(cam, 0, 1000);
  assert.equal(hub.mode(cam.id), "rtsp", "no vaapi device configured: sub stream only");
  hub.stopAll();
});
