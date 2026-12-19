// Trending now and country / era shelves against the real server and a fake panel
// (docs/DISCOVER.md). TMDB lists come from files in the data dir; no model, no network, no provider media.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");



// [id, title, genre, cert, year, lang, rating, votes]
const FILMS = [];
for (let i = 0; i < 14; i++) FILMS.push([300 + i, `Pyaar Nagar ${i}`, "Romance", "PG", 1991 + (i % 9), "hi", 6.5 + (i % 5) / 4, 900 + i * 50]);
for (let i = 0; i < 13; i++) FILMS.push([400 + i, `Seoul Night ${i}`, "Thriller", "R", 2015, "ko", 7 + (i % 4) / 5, 800 + i * 40]);
for (let i = 0; i < 13; i++) FILMS.push([500 + i, `Thames Case ${i}`, "Crime", "R", 2012, "en", 6.8 + (i % 4) / 5, 2000 + i * 100]);
FILMS.push([600, "Tiny Hindi Drama", "Drama", "PG", 1995, "hi", 7, 900]);
const movies = FILMS.map(([id, name, , , year]) => ({ stream_id: id, name: `${name} (${year})`, category_id: "10", container_extension: "mp4", year: String(year), stream_icon: `https://img.invalid/${id}.jpg` }));
const tid = (id) => 9000 + id;
const tmdb = Object.fromEntries(FILMS.map(([id, name, genre, cert, year, lang, rating, votes]) => [`movie:${id}`, {
  source: "tmdb", tmdb_id: tid(id), tmdb_title: name, year: String(year), genres: [genre], us_cert: cert,
  original_language: lang, runtime: 110, rating, vote_count: votes,
  plot: `${name} is about people.`, cast: [], directors: [], keywords: [], recommendations: [], similar: [],
  checked_at: Date.now(), fetched_at: Date.now(),
}]));

const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("trending and country / era shelves", { timeout: 120_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const a = u.searchParams.get("action");
    assert.ok(u.pathname.startsWith("/player_api.php") || u.pathname === "/xmltv.php", `provider media was opened: ${u.pathname}`);
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? movies : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => panel.listen(0, r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "geo-"));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  const now = Date.now();
  fs.writeFileSync(path.join(data, "trending-cache.json"), JSON.stringify({
    "movie:IN": { at: now, ids: [tid(300), 424242, tid(301), tid(302), tid(303), tid(304), tid(305), tid(306), tid(307), tid(400)] },
    "movie:US": { at: now, ids: [500, 501, 502, 503, 504, 505, 506].map(tid) },
  }));
  fs.writeFileSync(path.join(data, "origin-sets.json"), JSON.stringify({ "gb:movie": { at: now, ids: FILMS.filter((f) => f[0] >= 500 && f[0] < 600).map((f) => tid(f[0])) } }));
  const port = await freePort();
  let log = "";
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panel.address().port}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "", YTDLP_BIN: "/nonexistent",
    },
  });
  srv.stdout.on("data", (c) => { log += c; });
  srv.stderr.on("data", (c) => { log += c; });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); fs.rmSync(data, { recursive: true, force: true }); });

  let cookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie, ...opts.headers },
  });
  const j = async (p, opts) => { const r = await call(p, opts); return { status: r.status, body: await r.json().catch(() => null) }; };
  const post = (p, b) => j(p, { method: "POST", body: JSON.stringify(b) });
  let ready = false;
  for (let i = 0; i < 300 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try { ready = (await (await call("/api/home/movie")).json()).rails.length > 0; } catch {}
  }
  assert.ok(ready, `server did not index the fake panel\n${log.slice(-2000)}`);
  const select = async (id) => {
    const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id }) });
    cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  };
  const me = (await post("/api/profiles", { nick: "Me" })).body;
  const kid = (await post("/api/profiles", { nick: "Kid", kidsBirthYear: new Date().getFullYear() - 9 })).body;
  await select(me.id);

  // Trending: catalog matches only, in the list's order, with the region remembered.
  let tr = { body: null };
  for (let i = 0; i < 50 && !tr.body?.items?.length; i++) { tr = await j("/api/trending?mode=movie&region=IN"); await new Promise((r) => setTimeout(r, 200)); }
  assert.equal(tr.body.region, "IN");
  assert.deepEqual(tr.body.regions.map((r) => r.id), ["IN", "US"]);
  assert.equal(tr.body.listed, 10);
  assert.equal(tr.body.matched, 9, "the id the catalog lacks is dropped");
  assert.equal(tr.body.items[0].name, "Pyaar Nagar 0 (1991)");
  assert.match(tr.body.items[0].reason, /^#1 in India/);
  const us = await j("/api/trending?mode=movie&region=US");
  assert.equal(us.body.items.length, 7);
  assert.equal((await j("/api/trending?mode=series&region=US")).body.items.length, 0);
  const all = await j("/api/trending?mode=all&region=IN");
  assert.equal(all.body.items.length, 9);

  // Home: one rail, India for a household without language picks that is not Indian -> remembered choice wins.
  assert.equal((await post("/api/trending/region", { region: "XX" })).status, 400);
  assert.equal((await post("/api/trending/region", { region: "US" })).status, 200);
  let home = await j("/api/home/movie");
  for (let i = 0; i < 50 && !home.body.rails.some((r) => r.category_id === "__rail-trending"); i++) { await new Promise((r) => setTimeout(r, 200)); home = await j("/api/home/movie"); }
  const rail = home.body.rails.find((r) => r.category_id === "__rail-trending");
  assert.equal(rail.title, "Trending now");
  assert.equal(rail.region, "US");
  assert.equal(rail.items.length, 7);
  assert.equal((await j("/api/trending?mode=movie")).body.region, "US");
  assert.equal(home.body.rails.filter((r) => r.category_id === "__rail-trending").length, 1);

  // Watched titles drop out of trending and the full list answers See all.
  await post("/api/trending/region", { region: "IN" });
  await post("/api/history/watched", { mode: "movie", id: 300, watched: true });
  const after = await j("/api/trending?mode=movie&region=IN");
  assert.ok(!after.body.items.some((x) => x.id === 300));
  const seeAll = await j("/api/home/movie?rail=__rail-trending");
  assert.equal(seeAll.body.rails[0].items.length, after.body.items.length);

  // Shelves: the clusters the catalog really has, named by template.
  const idx = await j("/api/shelves/index?mode=movie");
  const flat = idx.body.groups.flatMap((g) => g.shelves);
  const byId = Object.fromEntries(flat.map((s) => [s.id, s]));
  assert.equal(byId["ko-thriller-all"].title, "Korean thrillers");
  assert.equal(byId["gb-crime-all"].title, "British crime");
  assert.equal(byId["hi-all-90s"].title, "90s Bollywood");
  assert.equal(byId["hi-romance-all"].title, "Hindi romance");
  assert.ok(flat.every((s) => s.count >= 12), "every shelf has 12+ titles");
  assert.ok(!flat.some((s) => /Tiny/.test(s.title)));
  assert.deepEqual(idx.body.groups.map((g) => g.id).sort(), ["gb", "hi", "ko"]);
  const grid = await j("/api/shelves/ko-thriller-all?mode=movie");
  assert.equal(grid.body.title, "Korean thrillers");
  assert.equal(grid.body.items.length, 13);
  assert.equal(grid.body.items[0].mode, "movie");
  assert.equal((await j("/api/shelves/ko-western-all?mode=movie")).status, 404);
  assert.equal((await j("/api/shelves/nope")).status, 404);
  // The 90s shelf lost the watched title; its count is the unwatched ones.
  assert.equal(grid.body.hidden_watched, 0);

  // Movies tab gets a few shelves as rails with See all, Home's apps drop them; See all returns the full grid.
  // Home rails come from the catalog snapshot, which can still be building on a loaded machine.
  // Fetched after the watched title above: an earlier payload may still count it in a shelf.
  let geoHome = await j("/api/home/movie");
  for (let i = 0; i < 50 && !geoHome.body.rails.some((r) => r.category_id.startsWith("__rail-geo-")); i++) { await new Promise((r) => setTimeout(r, 200)); geoHome = await j("/api/home/movie"); }
  const geoRails = geoHome.body.rails.filter((r) => r.category_id.startsWith("__rail-geo-"));
  assert.ok(geoRails.length >= 3 && geoRails.every((r) => r.total >= 12 && r.items.length <= 20));
  const one = await j(`/api/home/movie?rail=${geoRails[0].category_id}`);
  assert.equal(one.body.rails[0].items.length, geoRails[0].total);

  // A child: certificates keep every R-rated shelf away; PG Hindi romance stays.
  await select(kid.id);
  const kidIdx = await j("/api/shelves/index?mode=movie");
  const kidIds = kidIdx.body.groups.flatMap((g) => g.shelves.map((s) => s.id));
  assert.ok(!kidIds.includes("ko-thriller-all") && !kidIds.includes("gb-crime-all"));
  assert.ok(kidIds.includes("hi-romance-all"));
  assert.equal((await j("/api/shelves/ko-thriller-all?mode=movie")).status, 404);
  const kidTrend = await j("/api/trending?mode=movie&region=US");
  assert.equal(kidTrend.body.items.length, 0);
  await select(me.id);
  assert.equal((await j("/api/trending?mode=movie&region=US")).body.items.length, 7);
});
