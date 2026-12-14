// Khouch Wrapped over HTTP on the real server with a fake panel (docs/WRAPPED.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

// [title, certificate, genres, runtime min, language]
const FILMS = [
  ["Heat", "R", ["Crime", "Thriller"], 170, "en"],
  ["Casino", "R", ["Crime", "Drama"], 180, "en"],
  ["Shrek", "PG", ["Animation", "Family"], 90, "en"],
  ["Sholay", "PG", ["Action", "Drama"], 200, "hi"],
  ["Up", "G", ["Animation", "Family"], 96, "en"],
];
const movies = FILMS.map(([title], i) => ({
  stream_id: 100 + i, name: `${title} (2000)`, category_id: "10", container_extension: "mp4", year: "2000",
  stream_icon: "https://img.invalid/p.jpg", added: String(Math.floor(Date.now() / 1000) - 365 * 86400),
}));
const tmdb = Object.fromEntries(FILMS.map(([title, cert, genres, runtime, lang], i) => [`movie:${100 + i}`, {
  source: "tmdb", tmdb_id: 1000 + i, tmdb_title: title, year: "2000", us_cert: cert, genres, runtime,
  original_language: lang, rating: 7.4, vote_count: 900, backdrop_path: "/b.jpg", poster_path: `/p${i}.jpg`,
  directors: ["Some Director"], cast: [{ name: "Some Actor" }], checked_at: Date.now(), fetched_at: Date.now(),
}]));
const listen = (srv) => new Promise((r) => srv.listen(0, () => r(srv.address().port)));
const freePort = async () => { const s = http.createServer(); const p = await listen(s); s.close(); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("wrapped: own recap, kid-safe recap, family aggregate, gates", { timeout: 90_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? movies : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  const panelPort = await listen(panel);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "wrapped-"));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: process.env.TEST_LOG ? "inherit" : "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panelPort}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "", HOME_TZ: "UTC",
    },
  });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); fs.rmSync(data, { recursive: true, force: true }); });
  let cookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts, headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie, ...opts.headers },
  });
  const j = async (p, opts) => (await call(p, opts)).json();
  const post = (p, b, method = "POST") => j(p, { method, body: JSON.stringify(b) });
  for (let i = 0; i < 150; i++) { if ((await j("/api/home/movie").catch(() => ({}))).rails?.length) break; await sleep(200); }
  const profile = async (nick, extra = {}) => {
    const { id } = await post("/api/profiles", { nick, ...extra });
    cookie = "";
    const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id }) });
    cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return id;
  };
  const watch = async (id, mins) => {
    await call(`/api/play-event/movie/${id}`, { method: "POST", body: "{}" });
    await call(`/api/progress/movie/${id}`, { method: "POST", body: JSON.stringify({ position: 10000, duration: 10000 }) });
  };

  // no profile -> 401
  cookie = "";
  assert.equal((await call("/api/wrapped", { headers: { authorization: "" } })).status, 401);

  await profile("Dad");
  for (const id of [100, 101, 102, 103]) await watch(id);
  const year = new Date().getUTCFullYear();
  const w = await j("/api/wrapped");
  assert.equal(w.year, year);
  assert.equal(w.level, "full");
  assert.equal(w.counts.titles, 4);
  assert.equal(w.hours, round(((170 + 180 + 90 + 200) / 60)));
  assert.equal(w.topTitles[0].name, "Sholay");
  assert.ok(w.topTitles[0].poster);
  assert.equal(w.kid, false);
  assert.ok(w.nightOwl);
  assert.ok(w.labels.length >= 1);
  assert.equal((await call("/api/wrapped?year=1999")).status, 400);
  const empty = await j(`/api/wrapped?year=${year - 1}`);
  assert.equal(empty.level, "none");

  // a kid never gets the adult titles, hour detail, or the family view
  await profile("Kid", { kidsBirthYear: year - 8 });
  await watch(102); await watch(104); await watch(100); await watch(103);
  const k = await j("/api/wrapped");
  assert.equal(k.kid, true);
  assert.ok(!JSON.stringify(k).includes("Heat"));
  assert.equal(k.nightOwl, undefined);
  assert.equal(k.busiest?.hour, undefined);
  assert.equal((await call("/api/wrapped/family")).status, 403);

  // the adult family view lists shared titles only for the mature ones
  const dad = (await j("/api/profiles")).profiles?.find((p) => p.nick === "Dad")?.id;
  cookie = "";
  const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id: dad }) });
  cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const f = await j("/api/wrapped/family");
  assert.deepEqual(f.members.map((m) => m.nick).sort(), ["Dad", "Kid"]);
  assert.ok(f.together.some((x) => x.name === "Shrek"));
  assert.ok(f.topTitles.length >= 1);
  assert.ok(f.members.every((m) => Object.keys(m).sort().join() === "hours,kid,nick"));

  // clearing history clears the cached recap
  await call("/api/history", { method: "DELETE" });
  assert.equal((await j("/api/wrapped")).level, "none");
});
const round = (n) => Math.round(n * 10) / 10;
