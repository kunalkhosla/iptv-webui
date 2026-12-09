"use strict";
// Doorstep / driveway cameras (docs/CAMERAS.md). Pure logic plus one HA client.
// Everything specific (entity ids, names) comes from env; nothing here names a
// real entity. The cameras never touch the IPTV provider.

const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const CAMERA_RE = /^camera\.[a-z0-9_]{1,80}$/;
const SENSOR_RE = /^binary_sensor\.[a-z0-9_]{1,80}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
// eslint-disable-next-line no-control-regex
const cleanText = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const clampInt = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
};

// CAMERA_ALLOWLIST="Front Entry=camera.x,Driveway=camera.y"
// CAMERA_TRIGGERS ="Front Entry=binary_sensor.a:Motion|binary_sensor.b:Door opened,Driveway=binary_sensor.c:Person"
// A trigger fires its camera when the sensor turns on. Anything that is not a
// valid camera / binary_sensor id is dropped, so no other entity is ever read.
function parseConfig(env = process.env) {
  const base = String(env.HA_URL || "").replace(/\/+$/, "");
  const token = String(env.HA_TOKEN || "");
  const cameras = [];
  for (const part of String(env.CAMERA_ALLOWLIST || "").split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const name = cleanText(part.slice(0, i), 40);
    const entity = part.slice(i + 1).trim();
    const id = slug(name);
    if (!name || !id || !CAMERA_RE.test(entity) || cameras.some((c) => c.id === id || c.entity === entity)) continue;
    cameras.push({ id, name, entity, triggers: [] });
  }
  for (const part of String(env.CAMERA_TRIGGERS || "").split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const cam = cameras.find((c) => c.id === slug(part.slice(0, i)));
    if (!cam) continue;
    for (const t of part.slice(i + 1).split("|")) {
      const [entity, ...label] = t.split(":");
      const e = String(entity || "").trim();
      if (SENSOR_RE.test(e) && !cam.triggers.some((x) => x.entity === e)) cam.triggers.push({ entity: e, label: cleanText(label.join(":"), 30) || "Motion" });
    }
  }
  // CAMERA_RTSP="Driveway=rtsp://user:pass@nvr:554/h264Preview_04_sub": the camera's own stream,
  // preferred over HA for video. Secret-bearing: never logged, never sent to a client.
  for (const part of String(env.CAMERA_RTSP || "").split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const cam = cameras.find((c) => c.id === slug(part.slice(0, i)));
    const url = part.slice(i + 1).trim();
    if (cam && /^rtsps?:\/\/[^\s]{4,500}$/.test(url)) cam.rtsp = url;
  }
  // CAMERA_RTSP_HD: the main stream (decoded on the iGPU via VAAPI), tried before the sub stream.
  for (const part of String(env.CAMERA_RTSP_HD || "").split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const cam = cameras.find((c) => c.id === slug(part.slice(0, i)));
    const url = part.slice(i + 1).trim();
    if (cam && /^rtsps?:\/\/[^\s]{4,500}$/.test(url)) cam.rtspHd = url;
  }
  return {
    enabled: !!(base && token && cameras.length),
    base,
    token,
    cameras,
    maxStreams: clampInt(env.CAMERA_MAX_STREAMS, 1, 8, 3),
    cooldownMs: clampInt(env.CAMERA_COOLDOWN_S, 5, 3600, 180) * 1000,
    holdMs: clampInt(env.CAMERA_HOLD_MS, 0, 10_000, 2000),
    stormMax: clampInt(env.CAMERA_STORM_N, 2, 100, 6),
    pollMs: clampInt(env.CAMERA_POLL_MS, 500, 10_000, 1500),
    defaultDurationS: clampInt(env.CAMERA_POPUP_S, 5, 60, 20),
    fps: clampInt(env.CAMERA_FPS, 1, 25, 10),
    width: clampInt(env.CAMERA_WIDTH, 160, 1920, 640),
    hdWidth: clampInt(env.CAMERA_HD_WIDTH, 320, 3840, 960),
    hdQuality: clampInt(env.CAMERA_HD_QUALITY, 2, 20, 6),
    vaapi: ((v) => (/^\/[A-Za-z0-9/_.-]{1,60}$/.test(v) ? v : ""))(String(env.CAMERA_VAAPI ?? "/dev/dri/renderD128").trim()),
    keepWarm: String(env.CAMERA_KEEP_WARM ?? "1") !== "0",
    tz: String(env.CAMERA_TZ || env.TZ || "UTC"),
  };
}

// Per-device settings, normalised. `on` defaults to true: a TV with no saved
// settings shows the popup for every camera.
function normSettings(raw, cameras) {
  const r = raw && typeof raw === "object" ? raw : {};
  const ids = cameras.map((c) => c.id);
  const sel = Array.isArray(r.cameras) ? r.cameras.map(String).filter((c) => ids.includes(c)) : ids;
  const hhmm = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : null);
  const qf = hhmm(r.quiet?.from), qt = hhmm(r.quiet?.to);
  return {
    on: r.on !== false,
    cameras: [...new Set(sel)],
    durationS: clampInt(r.durationS, 5, 60, 20),
    quiet: qf && qt && qf !== qt ? { from: qf, to: qt } : null,
  };
}

function minutesNow(now, tz) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now));
  } catch {
    parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now));
  }
  const g = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
  return g("hour") * 60 + g("minute");
}

function inQuietHours(quiet, now, tz) {
  if (!quiet) return false;
  const [fh, fm] = quiet.from.split(":").map(Number);
  const [th, tm] = quiet.to.split(":").map(Number);
  const f = fh * 60 + fm, t = th * 60 + tm, n = minutesNow(now, tz);
  return f < t ? n >= f && n < t : n >= f || n < t;
}

// Turns sensor states into camera events. A trigger counts once its sensor has
// stayed on for `holdMs` (or it blipped on twice within `repeatMs`), a camera
// fires at most once per cooldown, and a storm (more than `stormMax` counted
// triggers in `stormWindowMs`) pauses everything for `stormPauseMs` with one
// notice. observe() returns { events: [{camera,label}], notice: boolean }.
function createTriggerEngine({ cameras, cooldownMs, holdMs = 2000, repeatMs = 30_000, stormMax = 6, stormWindowMs = 600_000, stormPauseMs = 900_000, now = Date.now }) {
  const byEntity = new Map();
  for (const c of cameras) for (const t of c.triggers) byEntity.set(t.entity, { camera: c, label: t.label });
  const prev = new Map();
  const pend = new Map();      // entity -> { since, repeat, done }
  const lastShort = new Map(); // entity -> when a too-short blip ended
  const lastFire = new Map();
  let counted = [];
  let pausedUntil = 0;
  return {
    entities: () => [...byEntity.keys()],
    reset: () => { prev.clear(); pend.clear(); },
    paused: () => now() < pausedUntil,
    observe(states) {
      const events = [];
      let notice = false;
      for (const [entity, state] of states) {
        const hit = byEntity.get(entity);
        if (!hit) continue;
        const was = prev.get(entity);
        prev.set(entity, state);
        const t = now();
        if (state === "on" && was === "off") pend.set(entity, { since: t, repeat: t - (lastShort.get(entity) ?? -Infinity) <= repeatMs, done: false });
        const p = pend.get(entity);
        if (state !== "on") {
          if (p && !p.done && state === "off") lastShort.set(entity, t);
          pend.delete(entity);
          continue;
        }
        if (!p || p.done || !(p.repeat || t - p.since >= holdMs)) continue;
        p.done = true;
        if (t < pausedUntil) continue;
        counted = counted.filter((x) => t - x < stormWindowMs);
        counted.push(t);
        if (counted.length > stormMax) { pausedUntil = t + stormPauseMs; counted = []; notice = true; continue; }
        if (t - (lastFire.get(hit.camera.id) ?? -Infinity) < cooldownMs) continue;
        lastFire.set(hit.camera.id, t);
        events.push({ camera: hit.camera, label: hit.label });
      }
      return { events, notice };
    },
  };
}

// Per-device snooze of popups. kind "time" ends at `until`; kind "title" also
// ends as soon as the device is no longer playing the title it was set on.
function createSnoozes({ now = Date.now, initial = {} } = {}) {
  const m = new Map(Object.entries(initial));
  return {
    toJSON: () => Object.fromEntries(m),
    set(key, until, titleKey = null) {
      for (const [k, z] of m) if (now() >= z.until) m.delete(k);
      if (!m.has(key) && m.size >= 64) return false;
      m.set(key, { until, titleKey });
      return true;
    },
    clear(key) { m.delete(key); },
    // { until, kind } while snoozed; expired entries are dropped.
    active(key, playingKey = null) {
      const z = m.get(key);
      if (!z) return null;
      if (now() >= z.until || (z.titleKey && z.titleKey !== playingKey)) { m.delete(key); return null; }
      return { until: z.until, kind: z.titleKey ? "title" : "time" };
    },
  };
}

// Ms until the next local `hh` o'clock in `tz`.
function msUntilHour(hh, nowMs, tz) {
  const n = minutesNow(nowMs, tz);
  let d = hh * 60 - n;
  if (d <= 0) d += 1440;
  return d * 60_000;
}

// Short-lived, signed stream leases. A token is only good for the user, profile
// and camera it was opened for, and dies when closed, idle or expired.
function createStreamLeases({ secret, maxStreams, ttlMs = 90_000, idleMs = 15_000, now = Date.now }) {
  const key = crypto.createHash("sha256").update(`khouch-camera|${secret}`).digest();
  const leases = new Map(); // sid -> lease
  const sign = (sid, exp) => crypto.createHmac("sha256", key).update(`${sid}.${exp}`).digest("base64url").slice(0, 22);

  function reap() {
    const t = now();
    for (const [sid, l] of leases) if (t >= l.exp || t - l.seen > idleMs) leases.delete(sid);
  }
  const live = () => { reap(); return [...leases.values()]; };

  return {
    // -> { ok, token, ttlMs } | { ok:false, error: "busy" }
    open({ userId, profileId, deviceId, cameraId }) {
      reap();
      for (const [sid, l] of leases) if (l.userId === userId && l.deviceId === deviceId && l.cameraId === cameraId) leases.delete(sid);
      if (leases.size >= maxStreams) return { ok: false, error: "busy" };
      // One profile cannot hold every slot.
      if ([...leases.values()].filter((l) => l.userId === userId && l.profileId === profileId).length >= Math.max(1, maxStreams - 1)) return { ok: false, error: "busy" };
      const sid = crypto.randomBytes(12).toString("base64url");
      const exp = now() + ttlMs;
      leases.set(sid, { sid, userId, profileId, deviceId, cameraId, exp, seen: now() });
      return { ok: true, token: `${sid}.${exp}.${sign(sid, exp)}`, ttlMs };
    },
    // The live lease for this token and caller, else null.
    get(token, userId, profileId) {
      const m = /^([A-Za-z0-9_-]{16})\.(\d{10,14})\.([A-Za-z0-9_-]{22})$/.exec(String(token || ""));
      if (!m) return null;
      const [, sid, exp, mac] = m;
      const want = sign(sid, exp);
      if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
      reap();
      const l = leases.get(sid);
      if (!l || String(l.exp) !== exp || l.userId !== userId || l.profileId !== profileId) return null;
      l.seen = now();
      return l;
    },
    close(l) { leases.delete(l.sid); },
    watching: (cameraId) => live().some((l) => l.cameraId === cameraId),
    count: () => live().length,
  };
}

// Sliding-window limiter: `allow(key)` is false once `max` hits land within `windowMs`.
function createRateLimiter({ max, windowMs, now = Date.now }) {
  const hits = new Map();
  return {
    allow(key) {
      const t = now();
      const a = (hits.get(key) || []).filter((x) => t - x < windowMs);
      if (a.length >= max) { hits.set(key, a); return false; }
      a.push(t);
      hits.set(key, a);
      if (hits.size > 500) for (const [k, v] of hits) if (!v.length || t - v[v.length - 1] >= windowMs) hits.delete(k);
      return true;
    },
  };
}

// --- frames -------------------------------------------------------------

// Parses HA's multipart/x-mixed-replace MJPEG into whole JPEGs. Parts must
// carry Content-Length; anything else throws so the caller falls back to stills.
function createMjpegParser(onFrame, maxPart = 8 * 1024 * 1024) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) { if (buf.length > 4096) throw new Error("bad mjpeg"); return; }
      const head = buf.subarray(0, end).toString("latin1");
      const m = /content-length:\s*(\d{1,9})/i.exec(head);
      if (!m) {
        // Leading boundary-only noise: drop it and look again.
        if (/^\s*--/.test(head) && !/content-type/i.test(head)) { buf = buf.subarray(end + 4); continue; }
        throw new Error("mjpeg without length");
      }
      const len = Number(m[1]);
      if (len > maxPart) throw new Error("mjpeg part too large");
      if (buf.length < end + 4 + len) return;
      const jpg = buf.subarray(end + 4, end + 4 + len);
      buf = buf.subarray(end + 4 + len);
      if (jpg[0] === 0xff && jpg[1] === 0xd8) onFrame(Buffer.from(jpg));
    }
  };
}

const SCALE_ABOVE = 160 * 1024;

// One ffmpeg per big frame; the frame goes in on stdin and comes out on stdout,
// so nothing sensitive is ever on its command line.
function scaleJpeg(buf, { ffmpeg = "ffmpeg", width = 960, timeoutMs = 8000 } = {}) {
  if (buf.length <= SCALE_ABOVE) return Promise.resolve(buf);
  return new Promise((resolve) => {
    const p = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", "-threads", "1", "-i", "pipe:0", "-vf", `scale=${width}:-2`, "-q:v", "5", "-frames:v", "1", "-f", "mjpeg", "pipe:1"], { stdio: ["pipe", "pipe", "ignore"] });
    const out = [];
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d) => out.push(d));
    p.on("error", () => { clearTimeout(timer); resolve(buf); });
    p.on("close", () => {
      clearTimeout(timer);
      const r = Buffer.concat(out);
      resolve(r.length > 1000 && r[0] === 0xff ? r : buf);
    });
    p.stdin.on("error", () => {});
    p.stdin.end(buf);
  });
}

// Reads a stream URL with one ffmpeg that decodes, thins to `fps` and scales to
// `width` (never up), writing multipart JPEGs on stdout; every whole frame goes
// to onFrame. Resolves when ffmpeg ends or `signal` aborts; kills it if no
// frame arrives for `stallMs`. The URL is on the command line (a short-lived
// HLS token), the HA token never is.
function readStreamFrames(url, onFrame, { signal, ffmpeg = "ffmpeg", fps = 10, width = 640, stallMs = 15_000, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "2", "-protocol_whitelist", "http,https,tcp,tls,crypto", "-rw_timeout", "10000000", "-live_start_index", "-1",
      // -re: HA's HLS segments are ~8 s and ffmpeg's demuxer fetches each whole, so without pacing
      // it decodes 8 s of video in a fraction of a second and then goes quiet until the next
      // segment: the hub's latest-frame-only delivery shows a burst and then a 7 s freeze.
      // Reading at native rate spreads the frames out (smooth, about one segment behind live).
      "-re", "-i", url, "-an", "-vf", `fps=${fps},scale='min(${width},iw)':-2`, "-q:v", "7", "-f", "mpjpeg", "-boundary_tag", "khouchcam", "pipe:1"];
    const p = spawnImpl(ffmpeg, args, { stdio: ["ignore", "pipe", "ignore"] });
    const parse = createMjpegParser(onFrame);
    let timer;
    let done = false;
    const kill = () => { try { p.kill("SIGKILL"); } catch { /* gone */ } };
    const arm = () => { clearTimeout(timer); timer = setTimeout(kill, stallMs); };
    const finish = () => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener("abort", kill); resolve(); };
    arm();
    signal?.addEventListener("abort", kill, { once: true });
    if (signal?.aborted) kill();
    p.stdout.on("data", (d) => {
      try { parse(d); arm(); } catch { kill(); }
    });
    p.stdout.on("error", () => {});
    p.on("error", () => { kill(); finish(); });
    p.on("close", finish);
  });
}

// Direct camera stream (RTSP, e.g. the NVR's sub stream): real time, so no pacing and
// no segment delay. Same output contract as readStreamFrames. The URL carries the
// camera credentials: it is only ever an ffmpeg argument, never logged.
function readRtspFrames(url, onFrame, { signal, ffmpeg = "ffmpeg", fps = 10, width = 640, quality = 7, vaapi = "", stallMs = 10_000, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    // vaapi: decode and scale on the iGPU (the main stream costs ~1 core in software, ~0.1 here).
    const hw = vaapi ? ["-hwaccel", "vaapi", "-hwaccel_device", vaapi, "-hwaccel_output_format", "vaapi"] : [];
    const vf = vaapi ? `fps=${fps},scale_vaapi=w='min(${width},iw)':h=-2:format=nv12,hwdownload,format=nv12` : `fps=${fps},scale='min(${width},iw)':-2`;
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "2", "-rtsp_transport", "tcp", "-timeout", "10000000",
      // Video only: probing the NVR's audio track costs seconds. No nobuffer / low_delay: with
      // them the first frame took 6 to 8 s here instead of about 3.4 s (the NVR's own setup time).
      "-allowed_media_types", "video", ...hw,
      "-i", url, "-an", "-vf", vf, "-q:v", String(quality), "-f", "mpjpeg", "-boundary_tag", "khouchcam", "pipe:1"];
    const p = spawnImpl(ffmpeg, args, { stdio: ["ignore", "pipe", "ignore"] });
    const parse = createMjpegParser(onFrame);
    let timer, done = false;
    const kill = () => { try { p.kill("SIGKILL"); } catch { /* gone */ } };
    const arm = () => { clearTimeout(timer); timer = setTimeout(kill, stallMs); };
    const finish = () => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener("abort", kill); resolve(); };
    arm();
    signal?.addEventListener("abort", kill, { once: true });
    if (signal?.aborted) kill();
    p.stdout.on("data", (d) => { try { parse(d); arm(); } catch { kill(); } });
    p.stdout.on("error", () => {});
    p.on("error", () => { kill(); finish(); });
    p.on("close", finish);
  });
}

// HA camera client. Paths are built only from allowlisted entity ids; the base
// comes from env; redirects are refused; the token never leaves this process.
function createHaClient({ base, token, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket }) {
  const headers = { Authorization: `Bearer ${token}` };
  const call = (path, signal) => fetchImpl(`${base}${path}`, { headers, signal, redirect: "error" });
  return {
    async sensorState(entity, timeoutMs = 4000) {
      if (!SENSOR_RE.test(entity)) throw new Error("bad entity");
      const r = await call(`/api/states/${entity}`, AbortSignal.timeout(timeoutMs));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      return String(j?.state ?? "");
    },
    async snapshot(camera, timeoutMs = 12_000) {
      if (!CAMERA_RE.test(camera.entity)) throw new Error("bad entity");
      const r = await call(`/api/camera_proxy/${camera.entity}`, AbortSignal.timeout(timeoutMs));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length < 100 || b.length > 16 * 1024 * 1024 || b[0] !== 0xff || b[1] !== 0xd8) throw new Error("not a jpeg");
      return b;
    },
    // HA's own HLS stream (stream integration) for the camera, as an absolute URL.
    // The URL carries a short-lived HLS token, never the HA token.
    async streamUrl(camera, signal, timeoutMs = 10_000) {
      if (!CAMERA_RE.test(camera.entity)) throw new Error("bad entity");
      if (typeof WebSocketImpl !== "function") throw new Error("no websocket");
      const ws = new WebSocketImpl(`${base.replace(/^http/i, "ws")}/api/websocket`);
      try {
        const rel = await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error("stream timeout")), timeoutMs);
          signal?.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); }, { once: true });
          const fail = (e) => { clearTimeout(t); reject(e instanceof Error ? e : new Error("stream socket")); };
          ws.onerror = fail;
          ws.onclose = () => fail(new Error("stream socket closed"));
          ws.onmessage = (ev) => {
            let m;
            try { m = JSON.parse(String(ev.data)); } catch { return; }
            if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
            else if (m.type === "auth_ok") ws.send(JSON.stringify({ id: 1, type: "camera/stream", entity_id: camera.entity }));
            else if (m.type === "auth_invalid") fail(new Error("stream auth"));
            else if (m.type === "result" && m.id === 1) {
              clearTimeout(t);
              if (m.success && typeof m.result?.url === "string" && m.result.url.startsWith("/api/hls/")) resolve(m.result.url);
              else reject(new Error("no hls"));
            }
          };
        });
        return `${base}${rel}`;
      } finally { try { ws.close(); } catch { /* already closed */ } }
    },
    // Opens the MJPEG proxy; resolves { body, abort } or throws.
    async mjpeg(camera, signal) {
      if (!CAMERA_RE.test(camera.entity)) throw new Error("bad entity");
      const r = await call(`/api/camera_proxy_stream/${camera.entity}`, signal);
      if (!r.ok || !r.body || !/multipart\/x-mixed-replace/i.test(r.headers.get("content-type") || "")) throw new Error(`no mjpeg (${r.status})`);
      return r.body;
    },
  };
}

// One shared source per camera while somebody watches: MJPEG from HA, else
// stills, thinned to `minGapMs`, scaled, kept as the latest frame. Stops itself
// when `watched()` stays false for `lingerMs`.
function createFrameHub({ ha, watched, scale = scaleJpeg, readStream = readStreamFrames, readRtsp = readRtspFrames, hdWidth = 960, hdQuality = 6, vaapi = "", fps = 10, width = 640, minGapMs = 500, stillGapMs = 1000, lingerMs = 3000, maxAgeMs = 6000, now = Date.now, log = () => {} }) {
  const hubs = new Map(); // cameraId -> hub

  function start(camera, keepUntil = 0) {
    const h = { frame: null, frameAt: 0, seq: 0, waiters: new Set(), ctrl: new AbortController(), idleSince: null, keepUntil, warmUntil: 0, hdSkipUntil: 0, cyc: null, fallback: false, error: null, mode: null };
    hubs.set(camera.id, h);
    const publish = (jpg) => {
      h.frame = jpg; h.frameAt = now(); h.seq += 1; h.error = null;
      for (const w of [...h.waiters]) w();
    };
    let scaling = false, lastAt = 0;
    const offer = async (jpg) => {
      if (scaling || now() - lastAt < minGapMs) return;
      scaling = true; lastAt = now();
      try { publish(await scale(jpg)); } finally { scaling = false; }
    };
    let backoff = 0, rtspDown = 0;
    (async () => {
      while (!h.ctrl.signal.aborted) {
        let gotFrame = false;
        const cyc = new AbortController();
        h.cyc = cyc;
        const sig = AbortSignal.any([h.ctrl.signal, cyc.signal]);
        // The camera's own RTSP stream first (no HA, real time), then HA's HLS stream
        // (~8 s segments), then HA's MJPEG proxy and stills (about 1 a second on 4K).
        const sources = [];
        if (camera.rtspHd && vaapi && now() >= h.hdSkipUntil) sources.push({ mode: "rtsp-hd", url: async () => camera.rtspHd, read: (u, f, o) => readRtsp(u, f, { ...o, width: hdWidth, quality: hdQuality, vaapi }) });
        if (camera.rtsp) sources.push({ mode: "rtsp", url: async () => camera.rtsp, read: readRtsp });
        // Kept warm with nobody watching: only the camera's own stream, retried with a growing pause.
        // Never HA's stream, MJPEG or stills around the clock.
        const rtspOnly = sources.length > 0 && h.keepUntil === Infinity && !watched(camera.id) && now() >= h.warmUntil;
        h.fallback = !rtspOnly && !!(camera.rtsp || (camera.rtspHd && vaapi));
        if (!rtspOnly && ha.streamUrl) sources.push({ mode: "hls", url: (sig) => ha.streamUrl(camera, sig), read: readStream });
        let gotAny = false;
        for (const src of sources) {
          try {
            const url = await src.url(sig);
            h.mode = src.mode;
            const t0 = now();
            if (!sig.aborted) await src.read(url, (j) => { gotFrame = true; publish(j); }, { signal: sig, fps, width });
            // A stream that dies right after starting is retried with a growing pause, not twice a second.
            const ran = now() - t0;
            backoff = ran >= 10_000 ? 0 : ran < 5000 ? Math.min(15_000, (backoff || 500) * 2) : backoff;
          } catch (e) {
            if (h.ctrl.signal.aborted) break;
            if (!src.mode.startsWith("rtsp")) log(`${camera.id}: ${src.mode} ${e.message}`);
          }
          // The main stream gave nothing (no VAAPI, NVR refusing it): leave it alone for 5 minutes.
          if (src.mode === "rtsp-hd" && !gotFrame && !h.ctrl.signal.aborted) { h.hdSkipUntil = now() + 300_000; log(`${camera.id}: main stream unavailable, using the sub stream`); }
          if (h.ctrl.signal.aborted || gotFrame) { gotAny = gotFrame; break; }
        }
        if (h.ctrl.signal.aborted) break;
        if (gotAny) { await new Promise((r) => setTimeout(r, Math.max(500, backoff))); rtspDown = 0; continue; }
        if (rtspOnly) {
          if (rtspDown++ === 0) log(`${camera.id}: rtsp source down, retrying`);
          // Cut short as soon as somebody wants the picture (a viewer or a popup warm-up).
          for (let ms = Math.min(30_000, 1000 * 2 ** Math.min(rtspDown, 4)); ms > 0 && !h.ctrl.signal.aborted && !watched(camera.id) && now() >= h.warmUntil; ms -= 250) await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        try {
          const body = await ha.mjpeg(camera, sig);
          h.mode = "mjpeg";
          const parse = createMjpegParser((j) => { gotFrame = true; offer(j); });
          const rd = body.getReader();
          try {
            for (;;) {
              const stall = setTimeout(() => rd.cancel().catch(() => {}), 10_000);
              const { value, done } = await rd.read();
              clearTimeout(stall);
              if (done || sig.aborted) break;
              parse(Buffer.from(value));
            }
          } finally { rd.cancel().catch(() => {}); }
        } catch (e) {
          if (h.ctrl.signal.aborted) break;
          log(`${camera.id}: mjpeg ${e.message}`);
        }
        if (h.ctrl.signal.aborted) break;
        if (gotFrame) await new Promise((r) => setTimeout(r, 1000));
        if (!gotFrame) {
          // Stills: slow cameras still show their latest picture.
          h.mode = "still";
          try {
            for (let i = 0; i < 20 && !sig.aborted; i++) {
              const t0 = now();
              await offer(await ha.snapshot(camera));
              await new Promise((r) => setTimeout(r, Math.max(100, stillGapMs - (now() - t0))));
            }
          } catch (e) { h.error = e.message; log(`${camera.id}: still ${e.message}`); await new Promise((r) => setTimeout(r, 2000)); }
        }
      }
    })().catch(() => {});
    return h;
  }

  const sweep = setInterval(() => {
    for (const [id, h] of hubs) {
      // A kept-warm camera that fell back to HA for a viewer goes back to its own stream when nobody is left.
      if (h.keepUntil === Infinity && h.fallback && !h.mode?.startsWith("rtsp") && !watched(id) && now() >= h.warmUntil) {
        h.idleSince ??= now();
        if (now() - h.idleSince > lingerMs) { h.cyc?.abort(); h.idleSince = null; }
        continue;
      }
      if (watched(id) || now() < h.keepUntil) { h.idleSince = null; continue; }
      h.idleSince ??= now();
      if (now() - h.idleSince > lingerMs) { h.ctrl.abort(); for (const w of [...h.waiters]) w(); hubs.delete(id); }
    }
  }, 1000);
  sweep.unref?.();

  return {
    // Latest frame newer than `since`, waiting up to waitMs for one. null = none yet.
    async next(camera, since, waitMs = 4000) {
      let h = hubs.get(camera.id);
      if (!h) h = start(camera);
      h.idleSince = null;
      if (since > h.seq) since = 0; // the hub restarted since the client's last frame
      const fresh = () => h.frame && now() - h.frameAt < maxAgeMs;
      if (fresh() && h.seq > since) return { jpg: h.frame, seq: h.seq };
      await new Promise((resolve) => {
        const t = setTimeout(done, waitMs);
        function done() { clearTimeout(t); h.waiters.delete(done); resolve(); }
        h.waiters.add(done);
      });
      return fresh() && h.seq > since ? { jpg: h.frame, seq: h.seq } : null;
    },
    // Starts the source ahead of the first viewer (a popup is about to open one).
    warm(camera, ms = 6000) {
      let h = hubs.get(camera.id);
      if (!h) h = start(camera);
      h.keepUntil = Math.max(h.keepUntil, now() + ms);
      h.warmUntil = Math.max(h.warmUntil, now() + ms);
    },
    // Keeps the source running with no viewer (an RTSP connection takes ~3.5 s to come up, so the
    // popup's first frame would be that late otherwise).
    keepWarm(camera) {
      const h = hubs.get(camera.id) || start(camera, Infinity);
      h.keepUntil = Infinity;
    },
    mode: (id) => hubs.get(id)?.mode || null,
    error: (id) => hubs.get(id)?.error || null,
    active: () => hubs.size,
    stopAll() { clearInterval(sweep); for (const h of hubs.values()) h.ctrl.abort(); hubs.clear(); },
  };
}

module.exports = { parseConfig, normSettings, inQuietHours, createTriggerEngine, createSnoozes, msUntilHour, createStreamLeases, createMjpegParser, readStreamFrames, readRtspFrames, scaleJpeg, createHaClient, createFrameHub, createRateLimiter, DEVICE_RE, slug };
