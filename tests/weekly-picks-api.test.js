// Weekly picks, shelves, New for you, Hidden gems against the real server, a
// fake panel, a fake model API and a fake Home Assistant (docs/WEEKLY_PICKS.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const A = ["Silver", "Crimson", "Quiet", "Broken", "Golden", "Hidden", "Distant", "Burning", "Frozen", "Lonely", "Electric", "Hollow"];
const B = ["Harbor", "Orchard", "Signal", "Monsoon", "Lantern", "Caravan", "Meridian", "Foxglove", "Summit", "Archive"];
const words = (i) => `${A[i % A.length]} ${B[Math.floor(i / A.length) % B.length]}`;
const nowS = Math.floor(Date.now() / 1000);

const MOVIES = 80, SERIES = 20;
// Movies 100+: the last 20 arrived two days ago, the rest a year ago. Every
// fourth is R rated, the rest G.
const movies = Array.from({ length: MOVIES }, (_, i) => ({
  stream_id: 100 + i, name: `${words(i)} (2015)`, category_id: "10", container_extension: "mp4", year: "2015",
  stream_icon: "https://img.invalid/p.jpg", added: String(i >= MOVIES - 20 ? nowS - 2 * 86400 : nowS - 365 * 86400),
}));
const series = Array.from({ length: SERIES }, (_, i) => ({
  series_id: 500 + i, name: `${words(90 + i)} (2018)`, category_id: "20", cover: "https://img.invalid/s.jpg",
}));
const cert = (i) => (i % 4 === 3 ? "R" : "G");
const entry = (i, name, extra) => ({
  source: "tmdb", tmdb_id: 1000 + i, tmdb_title: name.replace(/ \(\d{4}\)$/, ""), backdrop_path: "/b.jpg", poster_path: "/p.jpg",
  genres: ["Drama", "Comedy"], original_language: "en", rating: 7.6, vote_count: 900, year: "2015",
  directors: [], cast: [], keywords: [], checked_at: Date.now(), fetched_at: Date.now(), ...extra,
});
const tmdb = {};
movies.forEach((m, i) => { tmdb[`movie:${m.stream_id}`] = entry(i, m.name, { us_cert: cert(i) }); });
series.forEach((s, i) => { tmdb[`series:${s.series_id}`] = entry(200 + i, s.name, { us_cert: "TV-G" }); });

const listen = (srv) => new Promise((r) => srv.listen(0, () => r(srv.address().port)));
const freePort = async () => { const s = http.createServer(); const p = await listen(s); s.close(); return p; };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => r(b)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Today and one minute ago in the household time zone, so the slot just passed.
function slotJustNow() {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hourCycle: "h23", weekday: "short", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(Date.now() - 60e3))) o[p.type] = p.value;
  return { WEEKLY_PICKS_DAY: o.weekday, WEEKLY_PICKS_TIME: `${o.hour}:${o.minute}` };
}

test("weekly picks, shelves, new for you, hidden gems", { timeout: 120_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_series_categories" ? [{ category_id: "20", category_name: "EN | Series" }]
      : a === "get_vod_streams" ? movies : a === "get_series" ? series : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });

  // The fake model: picks the first pool ids, adds ids that do not exist.
  const prompts = [];
  let modelDown = false;
  const model = http.createServer(async (req, res) => {
    const b = JSON.parse(await readBody(req) || "{}");
    const user = b.messages?.[0]?.content || "";
    res.setHeader("content-type", "application/json");
    if (!String(user).includes("Catalog pool:")) { res.statusCode = 400; return res.end("{}"); }
    if (modelDown) { res.statusCode = 429; return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "limit" } })); }
    prompts.push(user);
    const [head, pool] = user.split("Catalog pool:");
    const ids = [...pool.matchAll(/^([ms]\d+):/gm)].map((m) => m[1]);
    const liked = head.match(/^([ms]\d+):/m)?.[1] || "";
    const films = ids.filter((id) => id[0] === "m");
    const picks = ["m999999", ...films.slice(0, 12), ...ids.filter((id) => id[0] === "s").slice(0, 2)];
    const out = {
      picks: picks.map((id) => ({ id, because: liked, reason: `Close to what you liked (${id})` })),
      shelves: [
        { title: "Quiet harbour films", ids: [...films.slice(14, 24), "m888888"] },
        { title: "Too thin", ids: films.slice(24, 27) },
      ],
    };
    res.end(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify(out) }] }));
  });

  const pushes = [];
  const ha = http.createServer(async (req, res) => {
    pushes.push({ url: req.url, body: JSON.parse(await readBody(req) || "{}") });
    res.end("[]");
  });

  const [panelPort, modelPort, haPort] = [await listen(panel), await listen(model), await listen(ha)];
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-"));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: process.env.TEST_LOG ? "inherit" : "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panelPort}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "",
      AI_BACKEND: "api", ANTHROPIC_API_KEY: "fake-key", ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}`,
      HA_URL: `http://127.0.0.1:${haPort}`, HA_TOKEN: "mock", HA_NOTIFY_SERVICE: "mobile_app_mock", LINK_BASE_URL: "https://khouch.example",
      DISK_DOWNLOAD_WINDOW_TZ: "UTC", WEEKLY_TICK_MS: "1000", ...slotJustNow(),
    },
  });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); model.close(); ha.close(); fs.rmSync(data, { recursive: true, force: true }); });

  let cookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie, ...opts.headers },
  });
  const j = async (p, opts) => { const r = await call(p, opts); return { status: r.status, body: await r.json().catch(() => null) }; };
  const post = (p, b, method = "POST") => j(p, { method, body: JSON.stringify(b) });
  const until = async (what, fn) => {
    for (let i = 0; i < 150; i++) {
      const v = await fn().catch(() => null);
      if (v) return v;
      await sleep(200);
    }
    assert.fail(`timed out: ${what}`);
  };
  await until("index", async () => (await j("/api/home/movie")).body.rails.length > 0 && (await j("/api/home/series")).body.rails.length > 0);

  const makeProfile = async (nick, extra = {}) => (await post("/api/profiles", { nick, ...extra })).body.id;
  const select = async (id) => {
    cookie = "";
    const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id }) });
    cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  };

  const me = await makeProfile("Me");
  const other = await makeProfile("Other");
  await select(other);
  await post("/api/user-state", { recents: { movie: [110, 111] } }, "PUT");
  await select(me);
  // Nothing liked yet: no picks, no model call, no refresh.
  let wk = (await j("/api/weekly-picks")).body;
  assert.deepEqual([wk.items.length, wk.enough_history, wk.can_refresh], [0, false, false]);
  assert.equal((await post("/api/weekly-picks/refresh", {})).status, 409);
  assert.equal(prompts.length, 0);

  assert.equal((await post("/api/user-state", { favorites: { movie: [100, 101, 102] } }, "PUT")).status, 200);
  wk = await until("picks", async () => { const b = (await j("/api/weekly-picks")).body; return b.items.length === 8 && b; });
  const key = (p) => `${p.mode}:${p.id}`;
  assert.equal(new Set(wk.items.map(key)).size, 8);
  assert.ok(wk.items.every((p) => p.id !== 999999 && ![100, 101, 102].includes(p.id) && p.pickReason));
  // The model named one liked title for every pick: only the first two keep its line.
  assert.equal(wk.items.filter((p) => p.pickReason.startsWith("Close to what you liked")).length, 2);
  assert.equal(prompts.length, 1, "one call per profile");
  assert.match(prompts[0], /liked/);

  // Push: owner phone, adult, titles linked, once.
  await until("push", async () => pushes.length > 0);
  await sleep(2500);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].url, "/api/services/notify/mobile_app_mock");
  assert.match(pushes[0].body.data.url, /^https:\/\/khouch\.example\/open\/(movie|series)\/\d+$/);
  assert.equal(pushes[0].body.data.actions.length, 3);

  const home = (await j("/api/home/movie")).body;
  const rail = (h, id) => h.rails.find((r) => r.category_id === id);
  assert.ok(rail(home, "__rail-weekly-picks").items.every((i) => i.pickReason));
  const shelf = rail(home, "__rail-shelf-movie-1");
  assert.equal(shelf.title, "Quiet harbour films");
  assert.equal(shelf.items.length, 10);
  assert.ok(!home.rails.some((r) => r.title === "Too thin"));
  const fresh = rail(home, "__rail-new-for-you");
  assert.ok(fresh.items.length >= 4 && fresh.items.every((i) => i.id >= 100 + MOVIES - 20 && i.pickReason), JSON.stringify(fresh.items.slice(0, 2)));
  assert.ok(!home.rails.some((r) => r.title === "Recently Added"), "New for you replaces it");
  const gems = rail(home, "__rail-hidden-gems");
  assert.ok(gems.items.length >= 6);
  assert.ok(gems.items.every((i) => ![100, 101, 102, 110, 111].includes(i.id)), "nobody in the house has opened a gem");
  for (const r of [shelf, fresh, gems]) {
    const all = (await j(`/api/home/movie?rail=${r.category_id}`)).body.rails[0];
    assert.deepEqual(all.items.slice(0, r.items.length).map((i) => i.id), r.items.map((i) => i.id), r.title);
  }

  // Watching or hiding a pick drops it; a spare takes the seat.
  const films = wk.items.filter((p) => p.mode === "movie");
  await post("/api/history/watched", { mode: "movie", id: films[0].id, watched: true });
  await post("/api/history/hide", { mode: "movie", id: films[1].id, hidden: true });
  const after = (await j("/api/weekly-picks")).body.items;
  assert.equal(after.length, 8);
  assert.ok(!after.some((p) => p.mode === "movie" && (p.id === films[0].id || p.id === films[1].id)));

  // Manual refresh: once, then the cooldown. A failing model keeps the old set.
  modelDown = true;
  assert.equal((await post("/api/weekly-picks/refresh", {})).status, 202);
  wk = await until("refresh settles", async () => { const b = (await j("/api/weekly-picks")).body; return !b.generating && b; });
  assert.equal(wk.items.length, 8, "last good result kept");
  assert.equal(wk.retry_at, null, "a refresh that produced nothing does not count");
  assert.equal((await post("/api/weekly-picks/refresh", {})).status, 503, "backing off");
  modelDown = false;

  // Kid: certificate gate on everything, no refresh, no push.
  const kid = await makeProfile("Kid", { kidsBirthYear: new Date().getFullYear() - 8 });
  await select(kid);
  await post("/api/user-state", { favorites: { movie: [100, 101, 102] } }, "PUT");
  assert.equal((await post("/api/weekly-picks/refresh", {})).status, 403);
  const kidHome = (await j("/api/home/movie")).body;
  for (const r of kidHome.rails.filter((x) => /^__rail-(weekly|new-for-you|hidden-gems|shelf)/.test(x.category_id))) {
    assert.ok(r.items.every((i) => i.us_cert === "G"), r.title);
  }
  assert.ok(rail(kidHome, "__rail-new-for-you"));

  assert.equal(pushes.length, 1);
});
