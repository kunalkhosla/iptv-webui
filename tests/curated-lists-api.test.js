// Curated lists and "For you two" against the real server and a fake panel
// (docs/DISCOVER.md, docs/HOME_RAILS.md). No model, no TMDB, no provider media.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");


// [id, title, genre, cert, year, rating, votes]
const FILMS = [
  [200, "Parasite", "Thriller", "R", 2019, 8.5, 20000],
  [201, "Gladiator", "Action", "R", 2000, 8.2, 18000],
  [202, "Titanic", "Romance", "PG-13", 1997, 7.9, 25000],
  [203, "Oppenheimer", "Drama", "R", 2023, 8.1, 9000],
  [204, "Rocky", "Drama", "PG", 1976, 8.0, 7000],
  [205, "Casablanca", "Romance", "PG", 1942, 8.4, 6000],
  [210, "Quiet Harbor", "Drama", "PG", 2018, 7.4, 2500],
  [211, "Brick Lane Nights", "Comedy", "PG", 2019, 7.1, 2200],
  [212, "The Long Dark", "Thriller", "R", 2020, 7.3, 2100],
  [213, "Kitchen Table", "Drama", "PG", 2021, 7.0, 1900],
  [214, "Small Hours", "Comedy", "PG", 2022, 6.9, 1800],
  [215, "Cold Water", "Thriller", "PG-13", 2017, 7.2, 1700],
  [216, "Dubbed Epic (Hindi)", "Action", "PG-13", 2020, 8.9, 90000],
];
const movies = FILMS.map(([id, name, , , year]) => ({ stream_id: id, name: `${name} (${year})`, category_id: "10", container_extension: "mp4", year: String(year), stream_icon: `https://img.invalid/${id}.jpg` }));
const tmdb = Object.fromEntries(FILMS.map(([id, name, genre, cert, year, rating, votes], i) => [`movie:${id}`, {
  source: "tmdb", tmdb_id: 7000 + i, tmdb_title: name, year: String(year), genres: [genre], us_cert: cert,
  original_language: id === 216 ? "ko" : "en", runtime: 100 + i, rating, vote_count: votes,
  plot: `${name} is about people.`, cast: [], directors: [], keywords: [], recommendations: [], similar: [],
  checked_at: Date.now(), fetched_at: Date.now(),
}]));

const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("curated lists and For you two", { timeout: 120_000 }, async (t) => {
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
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "curated-"));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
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
  const partner = (await post("/api/profiles", { nick: "Partner" })).body;
  const kid = (await post("/api/profiles", { nick: "Kid", kidsBirthYear: new Date().getFullYear() - 9 })).body;
  await select(me.id);
  const names = (r) => r.body.items.map((x) => x.name.replace(/ \(\d{4}\)$/, ""));

  // The catalogue: Best Picture needs the winners the panel has (4+), top rated needs the vote floor.
  let idx = { body: null };
  for (let i = 0; i < 50 && !(idx.body?.lists || []).length; i++) { idx = await j("/api/curated-lists"); await new Promise((r) => setTimeout(r, 200)); }
  const bp = idx.body.lists.find((l) => l.id === "best-picture");
  assert.deepEqual([bp.modes, bp.counts.movie, bp.totals.movie], [["movie"], 6, 6]);
  assert.ok(idx.body.lists.some((l) => l.id === "top-rated"));
  assert.ok(!idx.body.lists.some((l) => l.id.startsWith("top-rated-")), "no language list without a second language");

  const list = await j("/api/curated-lists/best-picture?mode=movie");
  assert.deepEqual(names(list), ["Oppenheimer", "Parasite", "Gladiator", "Titanic", "Rocky", "Casablanca"]);
  assert.match(list.body.items[0].reason, /Best Picture, 2023/);
  const top = await j("/api/curated-lists/top-rated?mode=movie");
  assert.deepEqual(names(top).slice(0, 2), ["Parasite", "Casablanca"]);
  assert.ok(!names(top).includes("Small Hours"), "below the rating bar");
  assert.ok(!names(top).some((n) => /Dubbed Epic/.test(n)), "a Hindi dub of a Korean film is not a Hindi or Korean title");
  assert.ok(!(await j("/api/for-you-two?mode=movie")).body.items?.some((x) => x.id === 216));
  assert.equal((await j("/api/curated-lists/nope")).status, 404);

  // Watched is left out by default and comes back with the toggle.
  await post("/api/history/watched", { mode: "movie", id: 202, watched: true });
  const unseen = await j("/api/curated-lists/best-picture?mode=movie");
  assert.ok(!names(unseen).includes("Titanic"));
  assert.equal(unseen.body.hidden_watched, 1);
  const all = await j("/api/curated-lists/best-picture?mode=movie&include_watched=1");
  assert.equal(all.body.items.find((x) => x.name.startsWith("Titanic")).watched, true);
  assert.equal(all.body.total, 6);

  // A child sees only what the certificate allows.
  await select(kid.id);
  const kidList = await j("/api/curated-lists/best-picture?mode=movie");
  assert.deepEqual(names(kidList).sort(), ["Casablanca", "Rocky"]);
  assert.deepEqual((await j("/api/for-you-two?mode=movie")).body, { items: [], available: false, reason: "kid" });

  // For you two: the only other adult is the partner; titles either has seen are gone.
  await select(me.id);
  await select(partner.id);
  await post("/api/history/watched", { mode: "movie", id: 210, watched: true });
  await select(me.id);
  const two = (await j("/api/for-you-two?mode=movie")).body;
  assert.equal(two.available, true);
  assert.equal(two.partner.nick, "Partner");
  assert.equal(two.remembered, false);
  assert.ok(two.items.length >= 4);
  assert.ok(!two.items.some((x) => x.id === 210 || x.id === 202), "either's watched titles are out");
  assert.ok(two.items.every((x) => x.reason));

  // Choosing a partner in Ask makes it a standing Home rail, in Tonight's pick's place.
  assert.ok(!(await j("/api/home/movie")).body.rails.some((r) => r.category_id === "__rail-for-you-two") || two.on_home);
  await post("/api/ask", { turns: [], with: [me.id, partner.id] });
  const remembered = (await j("/api/for-you-two?mode=movie")).body;
  assert.equal(remembered.remembered, true);
  assert.equal(remembered.on_home, true);
  const homeRails = (await j("/api/home/movie")).body.rails;
  const rail = homeRails.find((r) => r.category_id === "__rail-for-you-two");
  assert.ok(rail, homeRails.map((r) => r.title).join(" | "));
  assert.equal(rail.title, "For you two, with Partner");
  assert.ok(rail.items.length >= 4);
  assert.ok(!homeRails.some((r) => r.title === "Tonight's pick"));
  // The child's Home never has it.
  await select(kid.id);
  assert.ok(!(await j("/api/home/movie")).body.rails.some((r) => r.category_id === "__rail-for-you-two"));
});
