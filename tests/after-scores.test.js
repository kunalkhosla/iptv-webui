// "What to watch after this" (/api/after) against the real server and a fake panel, plus the
// OMDb score store with a fake fetch (docs/DISCOVER.md, docs/SCORES.md). No model, no TMDB, no provider media.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createScores, parseOmdb, badgeFor } = require("../lib/scores");
const { choosePicks } = require("../lib/after-routes");

// [id, title, genre, cert, year, rating, votes, lang, collection, director, lead]
const FILMS = [
  [300, "Saga One", "Action", "PG-13", 2010, 7.5, 9000, "en", 55, "Dana Lee", "Ann Star"],
  [301, "Saga Two", "Action", "PG-13", 2012, 7.2, 8000, "en", 55, "Dana Lee", "Ann Star"],
  [302, "Saga Three", "Action", "PG-13", 2015, 7.0, 7000, "en", 55, "Dana Lee", "Ann Star"],
  [303, "Quiet Hours", "Drama", "PG", 2016, 7.9, 3000, "en", null, "Dana Lee", "Bo Quin"],
  [304, "Hindi Action", "Action", "PG-13", 2014, 8.5, 9000, "hi", null, "Raj Rao", "Dev Das"],
  [305, "Saga Four", "Action", "PG-13", 2018, 7.9, 9000, "en", 55, "Dana Lee", "Ann Star"],
  [306, "Other Action", "Action", "R", 2014, 7.8, 6000, "en", null, "Eve Fox", "Cal Day"],
  [307, "Kid Action", "Action", "PG", 2013, 7.0, 2000, "en", null, "Gus Hill", "Kim Lane"],
  [308, "Cartoon Fun", "Action", "PG", 2011, 7.3, 2500, "en", null, "Ivy Moss", "Lou Park"],
  [309, "Heist Night", "Action", "R", 2012, 8.0, 5000, "en", null, "Jon Vale", "Max Reed"],
];
const movies = FILMS.map(([id, name, , , year]) => ({ stream_id: id, name: id === 305 ? `${name} - CAM` : `${name} (${year})`, category_id: "10", container_extension: "mp4", year: String(year), stream_icon: `https://img.invalid/${id}.jpg` }));
const tmdb = Object.fromEntries(FILMS.map(([id, name, genre, cert, year, rating, votes, lang, col, dir, lead], i) => [`movie:${id}`, {
  source: "tmdb", tmdb_id: 8000 + i, tmdb_title: name, year: String(year), genres: [genre], us_cert: cert,
  original_language: lang, runtime: 100 + i, rating, vote_count: votes, imdb_id: `tt00${id}00`,
  plot: `${name} is about people.`, cast: [{ name: lead }], directors: [dir], keywords: [], recommendations: [], similar: [],
  collection: col ? { id: col, name: "The Saga" } : null,
  checked_at: Date.now(), fetched_at: Date.now(),
}]));

const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("choosePicks: series, person, mood without repeats", () => {
  const row = (id, year, genres, lang = "en") => ({ mode: "movie", id, tmdbId: id, title: `T${id}`, year, genres, lang, votes: 100, rating: 7 });
  const seed = row(1, 2010, ["Action"]);
  const meta = { 2: { col: 9, dir: ["A"] }, 3: { col: 9, dir: ["A"] }, 4: { col: null, dir: ["A"] }, 5: { col: null, dir: [] }, 6: { col: null, dir: [] } };
  meta[1] = { col: 9, dir: ["A"] };
  const rows = [row(2, 2012, ["Action"]), row(3, 2015, ["Action"]), row(4, 2016, ["Drama"]), row(5, 2011, ["Action"]), row(6, 2011, ["Action"], "hi")];
  const picks = choosePicks(rows, {
    seed, collectionOf: (r) => meta[r.id].col, directorsOf: (r) => meta[r.id].dir, castOf: () => [], taste: (r) => r.id,
  });
  assert.deepEqual(picks.map((p) => [p.kind, p.row.id]), [["series", 2], ["person", 4], ["mood", 5]]);
  assert.equal(picks[0].label, "Next in the series");
  assert.equal(picks[1].label, "More from A");
});

test("OMDb parsing and the score store", async () => {
  const j = { Response: "True", imdbRating: "8.1", imdbVotes: "1,234,567", Metascore: "77", Ratings: [{ Source: "Internet Movie Database", Value: "8.1/10" }, { Source: "Rotten Tomatoes", Value: "93%" }, { Source: "Metacritic", Value: "77/100" }] };
  assert.deepEqual(parseOmdb(j), { imdb: 8.1, votes: 1234567, rt: 93, meta: 77 });
  assert.deepEqual(parseOmdb({ Response: "True", imdbRating: "N/A", Ratings: [] }), { imdb: null, votes: null, rt: null, meta: null });
  assert.equal(parseOmdb({ Response: "False", Error: "Incorrect IMDb ID." }), null);
  assert.deepEqual(parseOmdb({ Response: "True", imdbRating: "7", Ratings: [null, 5, { Source: "Metacritic", Value: "61/100" }] }), { imdb: 7, votes: null, rt: null, meta: 61 });
  assert.equal(createScores({ apiKey: "k" }).get("__proto__"), null);
  assert.deepEqual(badgeFor(null, 7.26), { imdb: null, rt: null, meta: null, tmdb: 7.3 });
  assert.deepEqual(badgeFor({ imdb: 8, rt: 90, meta: 70 }, 7), { imdb: 8, rt: 90, meta: 70, tmdb: 7 });

  // No key: nothing is ever queued or fetched.
  let calls = 0;
  const off = createScores({ apiKey: "", fetchImpl: async () => { calls++; } });
  assert.equal(off.want("tt0000001"), false);
  assert.equal(off.enabled(), false);
  assert.equal(calls, 0);

  // With a key: lookups run in order, the answer is cached, a repeat does not refetch, the daily limit stops it.
  let t = Date.parse("2026-12-19T12:00:00Z");
  const urls = [];
  const on = createScores({
    apiKey: "k", now: () => t, gapMs: 1, dailyLimit: 3,
    fetchImpl: async (u) => { urls.push(u); return { ok: true, status: 200, json: async () => (u.includes("tt0000002") ? { Response: "False", Error: "Incorrect IMDb ID." } : j) }; },
  });
  assert.equal(on.want("tt0000001"), true);
  assert.equal(on.want("tt0000001"), false, "already queued");
  for (const id of ["tt0000002", "tt0000003", "tt0000004"]) on.want(id, { front: false });
  for (let i = 0; i < 100 && urls.length < 3; i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(urls.length, 3, "daily limit of 3");
  assert.deepEqual(on.get("tt0000001"), { imdb: 8.1, votes: 1234567, rt: 93, meta: 77 });
  assert.equal(on.get("tt0000002"), null, "a miss is remembered, not an error");
  assert.equal(on.needs("tt0000002"), false);
  assert.equal(on.want("tt0000001"), false, "fresh for 30 days");
  assert.equal(on.stats().usedToday, 3);
  t += 31 * 86_400_000;
  assert.equal(on.needs("tt0000001"), true, "expired after 30 days");
  assert.equal(on.stats().usedToday, 0, "the quota rolls over with the day");
});

test("/api/after picks and gates", { timeout: 120_000 }, async (t) => {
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
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "after-"));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  const port = await freePort();
  let log = "";
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panel.address().port}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "", YTDLP_BIN: "/nonexistent", OMDB_API_KEY: "",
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
  const after = async (id) => {
    for (let i = 0; i < 50; i++) {
      const r = await j(`/api/after/movie/${id}`);
      if (r.body?.ready !== false) return r;
      await new Promise((x) => setTimeout(x, 200));
    }
    throw new Error("catalog snapshot never ready");
  };
  const ids = (r) => r.body.picks.map((p) => p.item.id);

  assert.equal((await call("/api/after/movie/300")).headers.get("cache-control"), "no-store", "per-profile answers are never cached");
  const first = await after(300);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.picks.map((p) => p.kind), ["series", "person", "mood"]);
  assert.deepEqual(first.body.picks.map((p) => p.label), ["Next in the series", "More from Dana Lee", "Same mood"]);
  assert.equal(first.body.picks[0].item.id, 301);
  assert.ok(first.body.picks[1].item.id === 302 || first.body.picks[1].item.id === 303);
  assert.ok(!ids(first).includes(305), "a CAM copy is never offered");
  assert.ok(!ids(first).includes(304), "a Hindi film is not the same mood as an English one");
  assert.ok(!ids(first).includes(300));
  assert.equal(new Set(ids(first)).size, ids(first).length);
  assert.ok(first.body.picks.every((p) => p.item.reason === p.label));

  // Watched, hidden and "not for me" titles drop out; the next unwatched part of the series moves up.
  await post("/api/history/watched", { mode: "movie", id: 301, watched: true });
  const second = await after(300);
  assert.equal(second.body.picks[0].item.id, 302, "next unwatched part");
  assert.ok(!ids(second).includes(301));

  // A film outside any collection: the series slot is simply absent.
  const lone = await after(306);
  assert.ok(!lone.body.picks.some((p) => p.kind === "series"));
  assert.ok(lone.body.picks.every((p) => p.item.id !== 306));

  // Only films, only known ids.
  assert.equal((await j("/api/after/series/1")).body.picks.length, 0);
  assert.equal((await j("/api/after/movie/99999")).status, 404);
  assert.equal((await j("/api/after/live/1")).status, 400);

  // A child is only offered family certificates.
  await select(kid.id);
  const kids = await after(307);
  assert.ok(ids(kids).every((id) => [308, 307, 303].includes(id)), `kid picks: ${ids(kids)}`);
  assert.ok(!ids(kids).includes(309) && !ids(kids).includes(306));
  assert.ok(kids.body.picks.some((p) => p.item.id === 308), "the kid-safe same-mood film");

  // Score sort keys exist (no key: the TMDB average orders IMDb, others sort last).
  await select(me.id);
  const byImdb = await j("/api/movie/streams?sort=imdb&dir=desc&limit=3");
  const body = byImdb.body.items || byImdb.body;
  assert.ok(Array.isArray(body) && body.length > 0, JSON.stringify(byImdb.body).slice(0, 200));
  assert.equal(body[0].stream_id ?? body[0].id, 304, "highest TMDB average first");
});
