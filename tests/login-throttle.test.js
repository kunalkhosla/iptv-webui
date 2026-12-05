const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createLoginThrottle, addressKey } = require("../lib/login-throttle");
const { createClientIp } = require("../lib/client-ip");

function rig() {
  let t = 1_000_000, checks = 0;
  const throttle = createLoginThrottle({ now: () => t });
  const go = (ip, password, username = "owner") => throttle.attempt({
    ip, username, password, passwordHash: "h", verify: () => { checks++; return password === "right"; },
  });
  return { go, tick: (ms) => { t += ms; }, checks: () => checks };
}

test("five wrong passwords start a wait; the check no longer runs", () => {
  const r = rig();
  for (let i = 0; i < 4; i++) assert.deepEqual(r.go("1.1.1.1", `w${i}`), { ok: false, waitMs: 0 });
  assert.equal(r.go("1.1.1.1", "w4").waitMs, 30_000);
  const before = r.checks();
  assert.equal(r.go("1.1.1.1", "right").ok, false);
  assert.equal(r.checks(), before);
  r.tick(30_001);
  assert.equal(r.go("1.1.1.1", "w5").waitMs, 120_000);
});

test("waits escalate to an hour and are forgotten after 12 quiet hours", () => {
  const r = rig();
  let last;
  for (let i = 0; i < 12; i++) { last = r.go("1.1.1.1", `w${i}`); r.tick(last.waitMs + 1); }
  assert.equal(last.waitMs, 3_600_000);
  r.tick(12 * 3_600_000);
  assert.equal(r.go("1.1.1.1", "again").waitMs, 0);
});

test("another address, and the right password there, are unaffected", () => {
  const r = rig();
  for (let i = 0; i < 6; i++) r.go("1.1.1.1", `w${i}`);
  assert.equal(r.go("2.2.2.2", "right").ok, true);
});

test("a login that worked from an address keeps working during its wait", () => {
  const r = rig();
  assert.equal(r.go("1.1.1.1", "right").ok, true);
  for (let i = 0; i < 6; i++) r.go("1.1.1.1", `w${i}`);
  assert.equal(r.go("1.1.1.1", "right").ok, true);
});

test("a stale password repeated does not add up", () => {
  const r = rig();
  for (let i = 0; i < 50; i++) assert.equal(r.go("1.1.1.1", "old").waitMs, 0);
});

test("a repeated wrong password is not hashed again", () => {
  const r = rig();
  for (let i = 0; i < 40; i++) r.go("1.1.1.1", "old");
  assert.equal(r.checks(), 1);
});

test("rotating /64s inside one /48 run out", () => {
  const r = rig();
  for (let i = 0; i < 500; i++) r.go(`2001:db8:1:${i.toString(16)}::1`, `w${i}`);
  assert.equal(r.checks(), 40);
});

test("success does not reset the per-address count over all names", () => {
  const r = rig();
  let waited = false;
  for (let i = 0; i < 25; i++) {
    r.go("1.1.1.1", "right", "friend");
    waited ||= r.go("1.1.1.1", `w${i}`, `name${i}`).waitMs > 0;
  }
  assert.equal(waited, true);
});

test("many addresses guessing: fresh ones get one try, the right password still works", () => {
  const r = rig();
  for (let i = 0; i < 31; i++) r.go(`10.0.${i}.1`, `w${i}`);
  assert.equal(r.go("3.3.3.3", "nope").waitMs, 30_000);
  assert.equal(r.go("4.4.4.4", "right").ok, true);
  r.tick(3_600_001);
  assert.equal(r.go("5.5.5.5", "nope").waitMs, 0);
});

test("IPv6 counts per /64", () => {
  assert.equal(addressKey("2001:db8:1:2::1"), addressKey("2001:0db8:0001:0002:ffff:ffff:ffff:ffff"));
  assert.notEqual(addressKey("2001:db8:1:2::1"), addressKey("2001:db8:1:3::1"));
});

const names = { traefik: "172.18.0.8", cloudflared: "172.18.0.2" };
const lookup = async (n) => [{ address: names[n] }];
const req = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers });

test("client address: tunnel, direct LAN and spoofed headers", async () => {
  const ip = createClientIp({ proxies: "traefik", tunnels: "cloudflared", lookup });
  await ip.ready;
  const spoof = { "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "8.8.8.8" };
  // Internet: cloudflared -> traefik -> app.
  assert.equal(ip(req("::ffff:172.18.0.8", { "x-forwarded-for": "172.18.0.2", "cf-connecting-ip": "203.0.113.5" })), "203.0.113.5");
  // LAN through the proxy, which wrote the real address.
  assert.equal(ip(req("172.18.0.8", { "x-forwarded-for": "10.1.1.7", "cf-connecting-ip": "9.9.9.9" })), "10.1.1.7");
  // Straight to the app: no header is believed.
  assert.equal(ip(req("10.1.1.7", spoof)), "10.1.1.7");
  // A proxy that appends: the client's own entries stay on the left.
  assert.equal(ip(req("172.18.0.8", { "x-forwarded-for": "172.18.0.2, 10.1.1.7" })), "10.1.1.7");
  // cloudflared straight to the app.
  assert.equal(ip(req("172.18.0.2", { "cf-connecting-ip": "203.0.113.5" })), "203.0.113.5");
  const none = createClientIp({});
  assert.equal(none(req("10.1.1.7", spoof)), "10.1.1.7");
});

test("server: every account password check goes through the throttle", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const calls = server.match(/verifyPassword\([^)]*\)/g);
  // definition, tryPassword, profile PIN (its own back-off)
  assert.deepEqual(calls, [
    "verifyPassword(plain, stored)",
    "verifyPassword(password, user ? user.passwordHash : decoyHash)",
    "verifyPassword(pin, o.pin.hash)",
  ]);
});

test("server: login, Basic Auth and PIN set answer 429; sessions and others keep working", { timeout: 60_000 }, async (t) => {
  const { spawn } = require("node:child_process");
  const os = require("node:os");
  const net = require("node:net");
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "limit-"));
  const port = await new Promise((r) => {
    const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); });
  });
  const auto = "automation-password-long-enough";
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "right-pass",
      IPTV_HOST: "http://127.0.0.1:1", IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s", AUTOMATION_PASSWORD: auto,
      TRUSTED_PROXIES: "127.0.0.1", MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", ANTHROPIC_API_KEY: "",
    },
  });
  t.after(() => { srv.kill("SIGKILL"); fs.rmSync(data, { recursive: true, force: true }); });
  const call = (p, from, { auth, ...opts } = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    redirect: "manual", ...opts,
    headers: {
      accept: "application/json", "content-type": "application/json", "x-forwarded-for": from,
      ...(auth && { authorization: `Basic ${Buffer.from(`t:${auth}`).toString("base64")}` }), ...opts.headers,
    },
  });
  const login = (from, pass) => call("/api/login", from, { method: "POST", body: JSON.stringify({ user: "t", pass }) });
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { if ((await call("/healthz", "10.0.0.1")).ok) break; } catch {}
  }
  const ok = await login("10.0.0.2", "right-pass");
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get("set-cookie").split(";")[0];
  const foreign = await call("/api/login", "10.0.0.9", {
    method: "POST", body: JSON.stringify({ user: "t", pass: "x" }), headers: { "sec-fetch-site": "cross-site" },
  });
  assert.equal(foreign.status, 403);

  for (let i = 0; i < 4; i++) assert.equal((await login("10.0.0.1", `w${i}`)).status, 401);
  const limited = await login("10.0.0.1", "w4");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "30");
  assert.equal((await login("10.0.0.1", "right-pass")).status, 429);
  assert.equal((await call("/api/profiles", "10.0.0.1", { auth: "right-pass" })).status, 429);
  assert.equal((await call("/api/profiles", "10.0.0.1", { auth: auto })).status, 200);
  assert.equal((await call("/api/profiles", "10.0.0.1", { headers: { cookie } })).status, 200);
  assert.equal((await login("10.0.0.3", "right-pass")).status, 200);

  for (let i = 0; i < 5; i++) await call("/api/profiles", "10.0.0.4", { auth: `b${i}` });
  assert.equal((await login("10.0.0.4", "right-pass")).status, 429);

  const made = await (await call("/api/profiles", "10.0.0.2", { method: "POST", headers: { cookie }, body: JSON.stringify({ nick: "Adult" }) })).json();
  const id = made.profile?.id || made.id;
  assert.ok(id, JSON.stringify(made));
  const pin = await call(`/api/profiles/${id}/pin`, "10.0.0.1", {
    method: "PUT", headers: { cookie }, body: JSON.stringify({ password: "guess", pin: "1234" }),
  });
  assert.equal(pin.status, 429);
});
