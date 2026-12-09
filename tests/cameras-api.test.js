// Cameras against the real server, a fake panel and a fake Home Assistant (docs/CAMERAS.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const listen = (srv) => new Promise((r) => srv.listen(0, () => r(srv.address().port)));
const freePort = async () => { const s = http.createServer(); const p = await listen(s); s.close(); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jpeg = (n, fill) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);

test("cameras: popup, live view, allowlist, kids, limits", { timeout: 90_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(!a ? { user_info: { auth: 1, status: "Active" }, server_info: {} } : []));
  });
  const sensors = { "binary_sensor.fd_motion": "off", "binary_sensor.fd_door": "off", "binary_sensor.yard_person": "off" };
  const haHits = [];
  let streamsOpen = 0;
  const ha = http.createServer((req, res) => {
    haHits.push({ url: req.url, auth: req.headers.authorization });
    if (req.headers.authorization !== "Bearer ha-secret") { res.statusCode = 401; return res.end(); }
    const m = /^\/api\/states\/(.+)$/.exec(req.url);
    if (m) {
      if (!(m[1] in sensors)) { res.statusCode = 404; return res.end("{}"); }
      return res.end(JSON.stringify({ entity_id: m[1], state: sensors[m[1]] }));
    }
    if (req.url === "/api/camera_proxy/camera.front_door") { res.setHeader("content-type", "image/jpeg"); return res.end(jpeg(300, 7)); }
    if (req.url === "/api/camera_proxy_stream/camera.driveway") {
      streamsOpen++;
      res.writeHead(200, { "content-type": "multipart/x-mixed-replace; boundary=--frameboundary" });
      let i = 0;
      const iv = setInterval(() => {
        const j = jpeg(400, (++i % 200) + 1);
        res.write(`--frameboundary\r\nContent-Type: image/jpeg\r\nContent-Length: ${j.length}\r\n\r\n`);
        res.write(j); res.write("\r\n");
      }, 50);
      res.on("close", () => { clearInterval(iv); streamsOpen--; });
      return;
    }
    res.statusCode = 502; res.end("no");
  });
  const [panelPort, haPort] = [await listen(panel), await listen(ha)];
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cam-"));
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: process.env.TEST_LOG ? "inherit" : "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panelPort}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "", ANTHROPIC_API_KEY: "",
      HA_URL: `http://127.0.0.1:${haPort}`, HA_TOKEN: "ha-secret",
      CAMERA_ALLOWLIST: "Front Door=camera.front_door,Driveway=camera.driveway",
      CAMERA_TRIGGERS: "Front Door=binary_sensor.fd_motion:Motion|binary_sensor.fd_door:Door opened,Driveway=binary_sensor.yard_person:Person",
      CAMERA_POLL_MS: "300", CAMERA_HOLD_MS: "500", CAMERA_STORM_N: "5", CAMERA_COOLDOWN_S: "3", CAMERA_MAX_STREAMS: "3", TZ: "UTC",
    },
  });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); ha.close(); fs.rmSync(data, { recursive: true, force: true }); });

  let cookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie, ...opts.headers },
  });
  const j = async (p, opts) => { const r = await call(p, opts); return { status: r.status, body: await r.json().catch(() => null), headers: r.headers }; };
  const post = (p, b, method = "POST") => j(p, { method, body: JSON.stringify(b) });
  const until = async (what, fn, n = 100) => {
    for (let i = 0; i < n; i++) { const v = await fn().catch(() => null); if (v) return v; await sleep(100); }
    assert.fail(`timed out: ${what}`);
  };
  await until("server", async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).ok, 100);
  const select = async (id) => {
    cookie = "";
    const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id }) });
    cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  };
  const kid = (await post("/api/profiles", { nick: "Kid", kidsBirthYear: 2017 })).body.id;
  const dad = (await post("/api/profiles", { nick: "Dad" })).body.id;

  // Signed out: nothing.
  const anon = await fetch(`http://127.0.0.1:${port}/api/cameras`);
  assert.equal(anon.status, 401);

  await select(dad);
  const TV = "tv-aaaaaaaa";
  const tvSync = (extra = {}) => post("/api/remote/sync", { deviceId: TV, kind: "tv", name: "Den TV", playing: null, ...extra });
  let list = await j(`/api/cameras?deviceId=${TV}`);
  assert.deepEqual(list.body.cameras, [{ id: "front-door", name: "Front Door" }, { id: "driveway", name: "Driveway" }]);
  assert.equal(JSON.stringify(list.body).includes("camera."), false, "entity ids never leave the server");
  assert.deepEqual(list.body.settings, { on: true, cameras: ["front-door", "driveway"], durationS: 20, quiet: null });

  // Popup: the sensor turns on while a TV is on screen -> a camera command.
  await tvSync();
  await sleep(1200); // baseline reading while the TV is on screen
  sensors["binary_sensor.fd_motion"] = "on";
  let cmd = null;
  await until("popup command", async () => {
    const r = await tvSync({ wait: false });
    cmd = r.body.commands.find((c) => c.type === "camera");
    return cmd;
  }, 60);
  assert.deepEqual([cmd.camera, cmd.name, cmd.label, cmd.durationMs], ["front-door", "Front Door", "Motion", 20000]);
  assert.equal(JSON.stringify(cmd).includes("camera."), false);
  // Cooldown: the same camera does not fire again, another one does.
  sensors["binary_sensor.fd_motion"] = "off"; await sleep(500);
  sensors["binary_sensor.fd_door"] = "on"; await sleep(1500);
  assert.equal((await tvSync({ after: cmd.seq })).body.commands.filter((c) => c.type === "camera").length, 0, "cooldown");
  sensors["binary_sensor.yard_person"] = "on";
  const drv = await until("driveway popup", async () => (await tvSync({ after: cmd.seq })).body.commands.find((c) => c.camera === "driveway"), 30);
  const poll = async (after) => (await tvSync({ after })).body.commands;
  const pulse = async (e, ms = 1200) => { sensors[e] = "off"; await sleep(700); sensors[e] = "on"; await sleep(ms); };

  // A blip shorter than the hold does not count.
  sensors["binary_sensor.fd_door"] = "off"; sensors["binary_sensor.fd_motion"] = "off"; await sleep(3500);
  sensors["binary_sensor.fd_motion"] = "on"; await sleep(150); sensors["binary_sensor.fd_motion"] = "off"; await sleep(1500);
  assert.equal((await poll(drv.seq)).filter((c) => c.type === "camera").length, 0, "short blip");

  // Snooze: 2 hours silences the TV, resume brings it back; "until the movie ends" needs a movie.
  assert.equal((await post("/api/cameras/snooze", { deviceId: TV, mode: "title" }, "PUT")).status, 409);
  assert.equal((await post("/api/cameras/snooze", { deviceId: TV, mode: "x" }, "PUT")).status, 400);
  let z = await post("/api/cameras/snooze", { deviceId: TV, mode: "2h" }, "PUT");
  assert.equal(z.body.snooze.kind, "time");
  assert.ok(Math.abs(z.body.snooze.remainingMs - 7200e3) < 5000);
  assert.equal((await j(`/api/cameras?deviceId=${TV}`)).body.snooze.kind, "time");
  assert.ok((await poll(0)).some((c) => c.type === "camera_state"), "the TV is told to refresh");
  await pulse("binary_sensor.yard_person", 2000);
  assert.equal((await poll(drv.seq)).filter((c) => c.type === "camera").length, 0, "snoozed");
  z = await post("/api/cameras/snooze", { deviceId: TV, mode: "resume" }, "PUT");
  assert.equal(z.body.snooze, null);
  await sleep(3500);
  await pulse("binary_sensor.fd_motion", 1500);
  const again = await until("popup after resume", async () => (await poll(drv.seq)).find((c) => c.type === "camera"), 20);
  assert.equal(again.camera, "front-door");
  // Until this movie ends: ends when the TV stops playing it.
  await tvSync({ playing: { mode: "movie", id: "501", title: "Film", positionMs: 0, durationMs: 6_000_000, paused: false } });
  z = await post("/api/cameras/snooze", { deviceId: TV, mode: "title" }, "PUT");
  assert.equal(z.body.snooze.kind, "title");
  assert.equal(z.body.playing.title, "Film");
  assert.ok(z.body.snooze.remainingMs > 6_000_000 && z.body.snooze.remainingMs < 6_700_000);
  await tvSync({ playing: null });
  assert.equal((await j(`/api/cameras?deviceId=${TV}`)).body.snooze, null, "stopped playing: snooze over");
  z = await post("/api/cameras/snooze", { deviceId: TV, mode: "tonight" }, "PUT");
  assert.equal(z.body.snooze.kind, "time");
  await post("/api/cameras/snooze", { deviceId: TV, mode: "resume" }, "PUT");

  // Owner test endpoint: sends the popup to a TV that is on screen, nothing else.
  assert.equal((await post("/api/cameras/test", { camera: "nope", deviceId: TV })).status, 404);
  assert.equal((await post("/api/cameras/test", { camera: "driveway", deviceId: "not-a-tv" })).status, 409);
  const tst = await post("/api/cameras/test", { camera: "driveway", deviceId: TV });
  assert.deepEqual(tst.body, { sent: true });
  const tcmd = await until("test popup", async () => (await poll(again.seq)).find((c) => c.type === "camera" && c.label === "Test"), 20);
  assert.equal(tcmd.camera, "driveway");

  // Storm: too many triggers in a short time pause popups, with one notice.
  await sleep(3500);
  await pulse("binary_sensor.fd_door", 1200); await sleep(300);
  await pulse("binary_sensor.yard_person", 1200);
  const notice = await until("storm notice", async () => (await poll(again.seq)).find((c) => c.type === "camera_notice"), 20);
  assert.equal(notice.message, "Lots of activity, popups paused");
  await sleep(3500);
  await pulse("binary_sensor.fd_motion", 1500);
  assert.equal((await poll(notice.seq)).filter((c) => c.type === "camera" || c.type === "camera_notice").length, 0, "paused");

  // Settings per device: off = silence; a camera not selected = silence.
  assert.equal((await post("/api/cameras/settings", { deviceId: "bad" }, "PUT")).status, 400);
  const put = await post("/api/cameras/settings", { deviceId: TV, settings: { on: true, cameras: ["driveway", "nope"], durationS: 9999, quiet: { from: "00:00", to: "23:59" } } }, "PUT");
  assert.deepEqual(put.body.settings, { on: true, cameras: ["driveway"], durationS: 60, quiet: { from: "00:00", to: "23:59" } });
  assert.deepEqual((await j(`/api/cameras?deviceId=${TV}`)).body.settings, put.body.settings);

  // Live view: open, frames, rate / allowlist / token binding.
  assert.equal((await post("/api/cameras/open", { camera: "light.kitchen", deviceId: TV })).status, 404);
  assert.equal((await post("/api/cameras/open", { camera: "camera.driveway", deviceId: TV })).status, 404, "entity ids are not camera ids");
  assert.equal((await post("/api/cameras/open", { camera: "driveway", deviceId: "x" })).status, 400);
  const o1 = await post("/api/cameras/open", { camera: "driveway", deviceId: TV });
  assert.equal(o1.status, 200);
  assert.ok(!JSON.stringify(o1.body).includes("ha-secret"));
  const frame = async (token, since = 0) => call(`/api/cameras/frame/${encodeURIComponent(token)}?since=${since}`);
  const f1 = await frame(o1.body.token);
  assert.equal(f1.status, 200);
  assert.equal(f1.headers.get("content-type"), "image/jpeg");
  const b1 = Buffer.from(await f1.arrayBuffer());
  assert.deepEqual([b1[0], b1[1]], [0xff, 0xd8]);
  const f2 = await frame(o1.body.token, Number(f1.headers.get("x-frame-seq")));
  assert.ok(Number(f2.headers.get("x-frame-seq")) > Number(f1.headers.get("x-frame-seq")));
  await f2.arrayBuffer();
  assert.equal((await frame("garbage")).status, 410);
  assert.equal((await frame(o1.body.token.slice(0, -3) + "AAA")).status, 410);

  // Front door has no MJPEG on this fake (502): stills are served instead.
  const o2 = await post("/api/cameras/open", { camera: "front-door", deviceId: TV });
  assert.equal((await frame(o2.body.token)).status, 200);
  // Cap of 2 concurrent streams.
  assert.equal((await post("/api/cameras/open", { camera: "driveway", deviceId: "tv-bbbbbbbb" })).status, 503);

  // A kid profile may use exactly these cameras, but cannot ride another profile's token.
  await select(kid);
  assert.equal((await j("/api/cameras")).body.cameras.length, 2);
  assert.equal((await frame(o1.body.token)).status, 410, "token is bound to the profile it was opened for");
  assert.equal((await post("/api/cameras/close/" + encodeURIComponent(o1.body.token), {})).status, 200);
  await select(dad);
  assert.equal((await frame(o1.body.token)).status, 200, "a foreign close did nothing");

  // Close: the upstream stream stops, the token is dead.
  await post("/api/cameras/close/" + encodeURIComponent(o1.body.token), {});
  assert.equal((await frame(o1.body.token)).status, 410);
  await until("upstream stopped", async () => streamsOpen === 0, 200);

  // HA only ever saw allowlisted entities, always with the token.
  // (The HLS attempt dials HA's websocket, which authenticates with a message, not a header; this fake has none.)
  for (const h of haHits.filter((x) => x.url !== "/api/websocket")) {
    assert.equal(h.auth, "Bearer ha-secret");
    assert.match(h.url, /^\/api\/(states\/binary_sensor\.(fd_motion|fd_door|yard_person)|camera_proxy(_stream)?\/camera\.(front_door|driveway))$/);
  }
});
