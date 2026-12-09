// Ambient slideshow list (docs/AMBIENT.md): pure selection plus the real endpoint
// against a fake panel. No TMDB, no provider media.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pickAmbient } = require("../lib/ambient");

const tile = (id, extra = {}) => ({ id, name: `T${id}`, ...extra });
const art = (mode, t) => (t.noart ? null : { name: t.name, year: "2020", rating: 7.1, us_cert: t.cert || "G", backdrop: `b${t.id}`, poster: `p${t.id}`, logo: t.id === 4 ? "L4" : undefined });
const homes = [
  { mode: "movie", payload: { hero: [tile(1)], rails: [
    { title: "Continue Watching", items: [tile(2), tile(3, { noart: true })] },
    { title: "Weekly picks for you", category_id: "__rail-weekly-picks", items: [tile(4, { pickReason: "Because" })] },
    { title: "Action", category_id: "12", items: [tile(5), tile(2)] },
    { title: "Top 10 in your house", category_id: "__rail-top10", items: [tile(6)] },
  ] } },
  { mode: "series", payload: { hero: [], rails: [{ title: "For You", items: [tile(7), tile(8, { isSeriesGroup: true })] }] } },
];
const ids = (r) => r.map((x) => `${x.mode[0]}${x.id}`).sort();

test("source picks rails; no art, group tiles and duplicates drop", () => {
  assert.deepEqual(ids(pickAmbient({ homes, source: "continue", art })), ["m2"]);
  assert.deepEqual(ids(pickAmbient({ homes, source: "recommended", art })), ["m1", "m2", "m4", "s7"]);
  assert.deepEqual(ids(pickAmbient({ homes, source: "everything", art })), ["m1", "m2", "m4", "m5", "m6", "s7"]);
  assert.deepEqual(ids(pickAmbient({ homes, source: "bogus", art })), ["m1", "m2", "m4", "s7"]);
});

test("blocked titles never appear, items carry sized art, list is capped and interleaved", () => {
  const r = pickAmbient({ homes, source: "everything", art, blocked: (m, t) => t.id === 4 });
  assert.ok(!ids(r).includes("m4"));
  const one = pickAmbient({ homes, source: "recommended", art }).find((x) => x.id === 4);
  assert.equal(one.reason, "Because");
  assert.equal(one.backdrop, "b4");
  assert.equal(one.logo, "L4");
  assert.equal(pickAmbient({ homes, source: "recommended", art }).find((x) => x.id === 1).logo, null);
  assert.equal(pickAmbient({ homes, source: "everything", art, max: 2 }).length, 2);
  const mix = pickAmbient({ homes, source: "everything", art, rand: () => 0.99 });
  assert.notEqual(mix[0].mode, mix[1].mode);
});

const FILMS = [[100, "Harbor Watch", "R"], [101, "Paper Lanterns", "G"], [102, "Night Ferry", "PG-13"], [103, "Little Rockets", "G"], [104, "Bare Title", "G"]];
const freePort = () => new Promise((resolve) => { const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test("GET /api/ambient: sized art, kid gating, bad source falls back", { timeout: 120_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? FILMS.map(([id, name]) => ({ stream_id: id, name: `${name} (2022)`, category_id: "10", container_extension: "mp4", year: "2022" })) : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => panel.listen(0, r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "ambient-"));
  const tmdb = Object.fromEntries(FILMS.map(([id, name, cert], i) => [`movie:${id}`, {
    source: "tmdb", tmdb_id: 9000 + i, tmdb_title: name, year: "2022", us_cert: cert, rating: 7.26, vote_count: 900, genres: ["Drama"],
    backdrop_path: id === 104 ? null : `/bd${id}.jpg`, poster_path: `/po${id}.jpg`, tagline: `Tag ${id}`,
    plot: "x", cast: [], directors: [], keywords: [], recommendations: [], similar: [], checked_at: Date.now(), fetched_at: Date.now(),
  }]));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panel.address().port}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "", YTDLP_BIN: "/nonexistent" },
  });
  let log = "";
  srv.stdout.on("data", (c) => { log += c; });
  srv.stderr.on("data", (c) => { log += c; });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); fs.rmSync(data, { recursive: true, force: true }); });
  let cookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, { ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie, ...opts.headers } });
  const j = async (p, opts) => { const r = await call(p, opts); return { status: r.status, body: await r.json().catch(() => null) }; };
  let ready = false;
  for (let i = 0; i < 300 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try { ready = (await (await call("/api/home/movie")).json()).rails.length > 0; } catch {}
  }
  assert.ok(ready, "server did not index the fake panel\n" + log.slice(-1500));
  const select = async (id) => {
    const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id }) });
    cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  };
  const me = (await j("/api/profiles", { method: "POST", body: JSON.stringify({ nick: "Me" }) })).body;
  const kid = (await j("/api/profiles", { method: "POST", body: JSON.stringify({ nick: "Kid", kidsBirthYear: new Date().getFullYear() - 8 }) })).body;
  await select(me.id);
  const all = (await j("/api/ambient?source=everything")).body;
  assert.equal(all.source, "everything");
  assert.ok(all.items.length >= 3, JSON.stringify(all));
  const lantern = all.items.find((x) => x.id === 101);
  assert.equal(lantern.backdrop, "https://image.tmdb.org/t/p/w1280/bd101.jpg");
  assert.equal(lantern.poster, "https://image.tmdb.org/t/p/w342/po101.jpg");
  assert.equal(lantern.rating, 7.3);
  assert.equal(lantern.name, "Paper Lanterns");
  assert.equal((await j("/api/ambient?source=nope")).body.source, "recommended");
  await select(kid.id);
  const k = (await j("/api/ambient?source=everything")).body.items;
  assert.ok(k.length >= 1);
  assert.ok(k.every((x) => x.us_cert === "G" || x.us_cert === "PG"), JSON.stringify(k));
  assert.ok(!k.some((x) => x.id === 100 || x.id === 102), "R / PG-13 stay out of an 8-year-old's slideshow");
});
