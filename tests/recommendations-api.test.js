// The recommendation pipeline against the real server, a fake panel and a fake
// model API: what For You is told about the viewer's taste, which titles it may
// pick from, what is dropped when the rail is shown, and what /api/similar offers.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const listen = (srv) => new Promise((r) => srv.listen(0, () => r(srv.address().port)));
const freePort = async () => { const s = http.createServer(); const p = await listen(s); s.close(); return p; };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => r(b)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const A = ["Silver", "Crimson", "Quiet", "Broken", "Golden", "Hidden", "Distant", "Burning", "Frozen", "Lonely"];
const B = ["Harbor", "Orchard", "Signal", "Monsoon", "Lantern", "Caravan", "Meridian", "Foxglove", "Summit", "Archive"];
const title = (i) => `${A[i % 10]} ${B[Math.floor(i / 10) % 10]}`;

// 100-159 English drama/thrillers, 200-219 Hindi dramas (a quarter as many votes),
// 300-309 English horror (the most voted), 400-405 obscure, 500-506 well rated.
const rows = [];
const add = (id, over) => rows.push({ id, name: `${title(id)} (2015)`, tmdb: 1000 + id, lang: "en", genres: ["Drama", "Thriller"], votes: 5000 - id, rating: 7.5, ...over });
for (let i = 100; i < 160; i++) add(i, {});
for (let i = 200; i < 220; i++) add(i, { lang: "hi", genres: ["Drama", "Romance"], votes: 1200, rating: 7.2 });
for (let i = 300; i < 310; i++) add(i, { genres: ["Horror"], votes: 9000 });
for (let i = 400; i < 406; i++) add(i, { votes: 12, rating: 4.1, genres: ["Drama"] });
for (let i = 500; i < 507; i++) add(i, { votes: 900, rating: 7.1, genres: ["Drama"] });

const movies = rows.map((r) => ({ stream_id: r.id, name: r.name, category_id: "10", container_extension: "mp4", year: "2015", stream_icon: "https://img.invalid/p.jpg", added: "1600000000" }));
const tmdb = {};
for (const r of rows) {
  tmdb[`movie:${r.id}`] = {
    source: "tmdb", tmdb_id: r.tmdb, tmdb_title: title(r.id), backdrop_path: "/b.jpg", poster_path: "/p.jpg", genres: r.genres,
    original_language: r.lang, rating: r.rating, vote_count: r.votes, year: "2015", us_cert: "PG-13", directors: [], cast: [], keywords: [],
    recommendations: [], similar: [], checked_at: Date.now(), fetched_at: Date.now(),
  };
}
// Seed 100: recommendations (101-106, 101 twice), "similar": two of those again, six obscure ones, seven good ones.
tmdb["movie:100"].recommendations = [101, 102, 103, 104, 105, 106, 101].map((i) => 1000 + i);
tmdb["movie:100"].similar = [102, 103, 400, 401, 402, 403, 404, 405, 500, 501, 502, 503, 504, 505, 506].map((i) => 1000 + i);

test("For You: whole-history taste, no abandoned plays, language-fair pool, honest reasons, dropped once played; similar is clean", { timeout: 120_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? movies : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  const prompts = [];
  const weeklyPrompts = [];
  const model = http.createServer(async (req, res) => {
    const b = JSON.parse(await readBody(req) || "{}");
    const user = String(b.messages?.[0]?.content || "");
    res.setHeader("content-type", "application/json");
    if (user.includes("Catalog pool:")) {
      weeklyPrompts.push(user);
      const ids = [...user.split("Catalog pool:")[1].matchAll(/^(m\d+):/gm)].map((m) => m[1]);
      const out = { picks: ids.slice(0, 10).map((id) => ({ id, because: "", reason: "" })), shelves: [] };
      return res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify(out) }] }));
    }
    if (!user.includes("Candidate pool:")) { res.statusCode = 400; return res.end("{}"); }
    prompts.push(user);
    const pool = [...user.split("Candidate pool:")[1].matchAll(/^(\d+): (.+)$/gm)].map((m) => ({ id: Number(m[1]), line: m[2] }));
    const en = pool.filter((p) => /\[en\]/.test(p.line));
    const picks = [
      { id: en[0].id, reason: `Because you liked ${en[0].line.split(" (")[0]}`, when: "any" }, // names itself
      { id: en[1].id, reason: "Hindi crime classic you will love", when: "any" }, // wrong language
      ...pool.filter((p) => p.id !== en[0].id && p.id !== en[1].id).slice(0, 10).map((p) => ({ id: p.id, reason: "Like your recent Drama picks", when: "any" })),
    ];
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify({ summary: "Drama in English and Hindi", picks }) }] }));
  });
  const [panelPort, modelPort] = [await listen(panel), await listen(model)];
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "recs-"));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: process.env.TEST_LOG ? "inherit" : "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panelPort}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "", WEEKLY_TICK_MS: "3600000",
      AI_BACKEND: "api", ANTHROPIC_API_KEY: "fake-key", ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}`,
      DISK_DOWNLOAD_WINDOW_TZ: "UTC",
    },
  });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); model.close(); fs.rmSync(data, { recursive: true, force: true }); });

  let cookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie, ...opts.headers },
  });
  const j = async (p, opts) => { const r = await call(p, opts); return { status: r.status, body: await r.json().catch(() => null) }; };
  const post = (p, b, method = "POST") => j(p, { method, body: JSON.stringify(b) });
  const until = async (what, fn) => {
    for (let i = 0; i < 150; i++) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); }
    assert.fail(`timed out: ${what}`);
  };
  await until("index", async () => (await j("/api/home/movie")).body.rails.length > 0);
  const me = (await post("/api/profiles", { nick: "Me" })).body.id;
  const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id: me }) });
  cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  // 40 thumbs-up, oldest first: 30 English then 10 Hindi (the newest). Four horror thumbs-down.
  const ups = [...Array.from({ length: 30 }, (_, i) => 100 + i), ...Array.from({ length: 10 }, (_, i) => 200 + i)];
  const downs = [300, 301, 302, 303];
  assert.equal((await post("/api/user-state", { feedback: { up: { movie: ups }, down: { movie: downs } } }, "PUT")).status, 200);
  // Opened and dropped at 3%; and watched to 90%.
  await post("/api/progress/movie/140", { position: 180, duration: 6000 });
  await post("/api/progress/movie/141", { position: 5400, duration: 6000 });

  const built = await post("/api/refine/rebuild?teach=1", {});
  assert.equal(built.body?.ok, true, JSON.stringify(built.body));
  assert.equal(prompts.length >= 1, true);
  const prompt = prompts[0];
  const [head, poolText] = prompt.split("Candidate pool:");

  // The whole taste is on the page: language shares and the avoided genre.
  assert.match(head, /Overall taste/);
  assert.match(head, /Hindi 2\d%/, "a quarter of the thumbs-up are Hindi");
  assert.match(head, /Keeps thumbing down: Horror/);
  // Newest and a spread of older thumbs-up are shown as liked (the oldest 30 alone would hide every Hindi one).
  assert.match(head, new RegExp(`${title(209)} \\(2015\\).*\\(liked recently\\)`));
  assert.match(head, new RegExp(`${title(100)} \\(2015\\).*\\(liked\\)`), "the oldest like is still part of the picture");
  // A film dropped at 3% is no history; one watched to 90% is, labelled as a watch.
  assert.ok(!head.includes(`${title(140)} (2015)`));
  assert.match(head, new RegExp(`${title(141)} \\(2015\\).*\\(watched\\)`));

  // The pool: Hindi gets its share of seats although every English title has more votes; nothing already rated or opened.
  const pool = [...poolText.matchAll(/^(\d+): (.+)$/gm)].map((m) => ({ id: Number(m[1]), line: m[2] }));
  const hindi = pool.filter((p) => /\[hi\]/.test(p.line));
  assert.ok(hindi.length >= 5, `Hindi seats: ${hindi.length} of ${pool.length}`);
  assert.ok(pool.every((p) => !ups.includes(p.id) && !downs.includes(p.id) && p.id !== 140 && p.id !== 141), "judged and opened titles stay out");

  // The weekly picks it queues read the NEWEST thumbs-up first (the list is oldest first): a just-taught Hindi taste is in the call.
  const weekly = await until("weekly call", async () => weeklyPrompts[0]);
  const weeklyHead = weekly.split("Catalog pool:")[0];
  assert.ok(weeklyHead.includes(`${title(209)} (2015)`), "the newest like is in the weekly signal");
  assert.ok(weeklyHead.indexOf(`${title(209)} (2015)`) < weeklyHead.indexOf(`${title(129)} (2015)`), "newest before older");

  // Home: reasons that name the pick or a wrong language are dropped; the rest stay.
  const forYou = async () => (await j("/api/home/movie")).body.rails.find((x) => x.title === "For You" || x.title === "Tonight's pick");
  const rails = async () => (await j("/api/home/movie")).body.rails.filter((x) => x.title === "For You" || x.title === "Tonight's pick").flatMap((x) => x.items);
  const shown = await until("For You", async () => { const l = await rails(); return l.length >= 4 && l; });
  const byName = (list) => new Map(list.map((i) => [i.id, i]));
  const picked = byName(shown);
  const firstPick = shown[0];
  assert.ok(forYou);
  const selfNamed = shown.filter((i) => i.pickReason && new RegExp(`liked ${i.name.replace(/ \(\d{4}\)$/, "")}`).test(i.pickReason));
  assert.equal(selfNamed.length, 0, "a reason naming the pick itself is dropped: " + JSON.stringify(selfNamed));
  assert.ok(!shown.some((i) => /Hindi crime/.test(i.pickReason || "")), "a reason in the wrong language is dropped");
  assert.ok(shown.some((i) => i.pickReason === "Like your recent Drama picks"));

  // Played, thumbed, queued: gone from the rail at once, no rebuild needed.
  const [a, b, c] = shown.slice(0, 3).map((i) => i.id);
  await post("/api/progress/movie/" + a, { position: 100, duration: 6000 });
  await post("/api/user-state", { feedback: { up: { movie: ups }, down: { movie: [...downs, b] } }, myList: { movie: [c] } }, "PUT");
  const after = new Set((await rails()).map((i) => i.id));
  assert.ok(!after.has(a) && !after.has(b) && !after.has(c), `${a} played, ${b} thumbed down, ${c} queued`);
  assert.ok(picked.has(firstPick.id));

  // Similar: no title twice on the page, obscure "similar" titles left out, well-rated ones kept.
  const sim = (await j("/api/similar/movie/100")).body;
  const seen = new Set();
  for (const rail of sim.rails) for (const it of rail.items) { assert.ok(!seen.has(it.id), `${it.id} twice`); seen.add(it.id); }
  const more = sim.rails.find((x) => x.kind === "recommendations");
  assert.deepEqual(more.items.map((i) => i.id), [101, 102, 103, 104, 105, 106]);
  const also = sim.rails.find((x) => x.kind === "similar");
  assert.deepEqual(also.items.map((i) => i.id).sort(), [500, 501, 502, 503, 504, 505, 506]);
  assert.ok(!sim.rails.some((x) => x.items.some((i) => i.id >= 400 && i.id < 406)), "obscure, poorly rated titles are not suggested");
});
