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
