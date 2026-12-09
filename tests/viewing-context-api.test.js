// The viewing context on the real server at fixed dates: holiday shelf, hero,
// out-of-season titles, kid certificates and what the (fake) model is told
// (docs/VIEWING_CONTEXT.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

// [title, year, certificate, genres, keywords, language]
const FILMS = [
  ["Home Alone", 1990, "PG", ["Comedy", "Family"], ["christmas"]],
  ["Elf", 2003, "PG", ["Comedy", "Family"], ["christmas", "santa claus"]],
  ["Klaus", 2019, "PG", ["Animation", "Family"], ["christmas", "santa claus"]],
  ["Love Actually", 2003, "R", ["Comedy", "Romance"], ["christmas", "holiday"]],
  ["The Polar Express", 2004, "G", ["Animation", "Family"], ["christmas", "santa claus"]],
  ["The Santa Clause", 1994, "PG", ["Family", "Comedy"], ["christmas", "santa claus"]],
  ["Hocus Pocus", 1993, "PG", ["Comedy", "Family", "Fantasy"], ["halloween", "witch"]],
  ["Coraline", 2009, "PG", ["Animation", "Family"], ["ghost"]],
  ["Monster House", 2006, "PG", ["Animation", "Family"], ["halloween", "haunted house"]],
  ["Casper", 1995, "PG", ["Family", "Fantasy"], ["ghost"]],
  ["Beetlejuice", 1988, "PG", ["Fantasy", "Comedy"], ["ghost"]],
  ["Free Birds", 2013, "PG", ["Animation", "Family"], ["thanksgiving"]],
  ["Ratatouille", 2007, "G", ["Animation", "Family"], []],
  ["Dan in Real Life", 2007, "PG-13", ["Comedy", "Drama"], []],
  ["The Blind Side", 2009, "PG-13", ["Drama"], []],
  ["Sholay", 1975, "PG", ["Action", "Drama"], [], "hi"],
  ["Baghban", 2003, "PG", ["Drama", "Family"], [], "hi"],
  ["Mohabbatein", 2000, "PG", ["Romance", "Drama"], [], "hi"],
  ["Waqt", 2005, "PG", ["Drama", "Family"], [], "hi"],
  ["Lakshya", 2004, "PG", ["Drama", "War"], ["indian army"], "hi"],
  ["Swades", 2004, "PG", ["Drama"], [], "hi"],
  ["Chak De! India", 2007, "PG", ["Drama"], [], "hi"],
  ["Rang De Basanti", 2006, "PG-13", ["Drama", "History"], [], "hi"],
  ...Array.from({ length: 40 }, (_, i) => [`Plain Story ${String.fromCharCode(65 + (i % 26))}${i}`, 2015, i % 4 === 3 ? "R" : "G", ["Drama", "Comedy"], []]),
];
const movies = FILMS.map(([title, year], i) => ({
  stream_id: 100 + i, name: `${title} (${year})`, category_id: "10", container_extension: "mp4", year: String(year),
  stream_icon: "https://img.invalid/p.jpg", added: String(Math.floor(Date.now() / 1000) - 365 * 86400),
}));
const tmdb = Object.fromEntries(FILMS.map(([title, year, cert, genres, keywords, lang = "en"], i) => [`movie:${100 + i}`, {
  source: "tmdb", tmdb_id: 1000 + i, tmdb_title: title, year: String(year), us_cert: cert, genres, keywords,
  original_language: lang, rating: 7.4, vote_count: 900, backdrop_path: "/b.jpg", poster_path: "/p.jpg",
  directors: [], cast: [], checked_at: Date.now(), fetched_at: Date.now(),
}]));
const idOf = (title) => 100 + FILMS.findIndex((f) => f[0] === title);

const listen = (srv) => new Promise((r) => srv.listen(0, () => r(srv.address().port)));
const freePort = async () => { const s = http.createServer(); const p = await listen(s); s.close(); return p; };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => r(b)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function at(t, now, run) {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? movies : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  const prompts = [];
  const model = http.createServer(async (req, res) => {
    const user = String(JSON.parse(await readBody(req) || "{}").messages?.[0]?.content || "");
    res.setHeader("content-type", "application/json");
    prompts.push(user);
    if (!user.includes("Catalog pool:")) { res.statusCode = 400; return res.end("{}"); }
    const [head, pool] = user.split("Catalog pool:");
    const ids = [...pool.matchAll(/^(m\d+):/gm)].map((m) => m[1]);
    const liked = head.match(/^([ms]\d+):/m)?.[1] || "";
    // The marked holiday titles first, so staleness can be seen later.
    const marked = [...pool.matchAll(/^(m\d+):.*\{for /gm)].map((m) => m[1]).slice(0, 2);
    const picks = [...new Set([...marked, `m${idOf("Elf")}`, ...ids])].slice(0, 14);
    const out = {
      picks: picks.map((id) => ({ id, because: liked, reason: marked.includes(id) ? "Just right before Christmas" : "Close to what you liked" })),
      shelves: [{ title: "Christmas cheer", ids: ids.slice(20, 30) }, { title: "Quiet stories", ids: ids.slice(30, 40) }],
    };
    res.end(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify(out) }] }));
  });
  const [panelPort, modelPort] = [await listen(panel), await listen(model)];
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "viewing-"));
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: process.env.TEST_LOG ? "inherit" : "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panelPort}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "",
      AI_BACKEND: "api", ANTHROPIC_API_KEY: "fake-key", ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}`,
      WEEKLY_TICK_MS: "500", HOME_TZ: "UTC", HOLIDAY_SETS: "global,us,in", VIEWING_NOW: now,
    },
  });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); model.close(); fs.rmSync(data, { recursive: true, force: true }); });

  let cookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie, ...opts.headers },
  });
  const j = async (p, opts) => (await call(p, opts)).json();
  const post = (p, b, method = "POST") => j(p, { method, body: JSON.stringify(b) });
  const until = async (what, fn) => {
    for (let i = 0; i < 150; i++) {
      const v = await fn().catch(() => null);
      if (v) return v;
      await sleep(200);
    }
    assert.fail(`timed out: ${what}`);
  };
  await until("index", async () => (await j("/api/home/movie")).rails.length > 0);
  const profile = async (nick, extra = {}) => {
    const { id } = await post("/api/profiles", { nick, ...extra });
    cookie = "";
    const r = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ id }) });
    cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return id;
  };
  const home = async () => {
    const h = await j("/api/home/movie");
    const shelves = h.rails.filter((r) => r.category_id.startsWith("__rail-shelf-movie-holiday"));
    if (process.env.TEST_LOG_SHELVES) console.log(now.slice(0, 10), shelves.map((s) => `${s.title} (${s.blurb}): ${s.items.map((i) => i.name).join(", ")}`).join(" || ") || "no holiday shelf", "| hero:", h.hero.slice(0, 5).map((x) => x.name).join(", "));
    return { ...h, shelves };
  };
  await run({ home, profile, post, j, until, prompts });
}

const names = (rail) => rail.items.map((i) => i.name.replace(/ \(\d{4}\)$/, ""));

for (const [now, title, expect] of [
  ["2026-10-20T19:00:00Z", "Halloween picks", "Hocus Pocus"],
  ["2026-11-25T19:00:00Z", "Thanksgiving weekend", "Free Birds"],
  ["2027-03-18T19:00:00Z", "Holi colours", "Sholay"],
  ["2026-08-15T19:00:00Z", "For 15 August", "Swades"],
]) {
  test(`${now.slice(0, 10)}: one shelf, ${title}`, { timeout: 90_000 }, (t) => at(t, now, async ({ home, profile }) => {
    await profile("Me");
    const h = await home();
    assert.deepEqual(h.shelves.map((s) => s.title), [title]);
    assert.ok(names(h.shelves[0]).includes(expect), `${names(h.shelves[0])}`);
    assert.ok(!names(h.shelves[0]).includes("Elf"));
  }));
}

test("2026-12-15: Christmas shelf, hero and weekly prompt; a child sees only their certificates", { timeout: 90_000 }, (t) => at(t, "2026-12-15T19:00:00Z", async ({ home, profile, post, j, until, prompts }) => {
  await profile("Me");
  await post("/api/user-state", { favorites: { movie: [140, 141, 142] } }, "PUT");
  await until("picks", async () => (await j("/api/weekly-picks")).items.length === 8);
  const weekly = prompts.find((p) => p.includes("Catalog pool:"));
  assert.match(weekly, /^Calendar: Today is Tuesday 15 December 2026\. Season: winter .*Christmas in 10 days/);
  assert.match(weekly, /\{for Christmas\}/);
  const h = await home();
  assert.deepEqual(h.shelves.map((s) => [s.title, s.blurb]), [["Christmas movies", "Christmas is in 10 days"]]);
  assert.ok(["Home Alone", "Elf", "Klaus"].every((n) => names(h.shelves[0]).includes(n)));
  assert.ok(h.hero.slice(0, 5).some((x) => /Home Alone|Elf|Klaus|Love Actually|Polar|Santa/.test(x.name)), h.hero.map((x) => x.name).join());
  const all = (await j(`/api/home/movie?rail=${h.shelves[0].category_id}`)).rails[0];
  assert.deepEqual(all.items.slice(0, h.shelves[0].items.length).map((i) => i.id), h.shelves[0].items.map((i) => i.id));
  const ask = async (q) => (await post("/api/ask", { turns: [q] })).results.map((x) => x.name);
  const open = await ask("something for tonight");
  assert.match(open[0], /Home Alone|Elf|Klaus|Love Actually|Polar|Santa/, open.join());
  const asked = await ask("something from 2015");
  assert.ok(asked.every((n) => n.startsWith("Plain Story")), asked.join());
  await until("ask prompt", async () => prompts.some((p) => p.includes("What they said:")));
  assert.match(prompts.find((p) => p.includes("What they said:")), /Calendar: Today is Tuesday 15 December 2026, evening\./);
  // The model's holiday-named shelf stays while the day is near.
  assert.ok(h.rails.some((r) => r.title === "Christmas cheer"));

  await profile("Kid", { kidsBirthYear: new Date().getFullYear() - 7 });
  const kid = await home();
  assert.ok(kid.shelves[0].items.every((i) => ["G", "PG"].includes(i.us_cert)), kid.shelves[0].items.map((i) => i.us_cert).join());
  assert.ok(!names(kid.shelves[0]).includes("Love Actually"));
}));

test("2027-01-05: nothing Christmas is recommended", { timeout: 90_000 }, (t) => at(t, "2027-01-05T19:00:00Z", async ({ home, profile, post, j, until }) => {
  await profile("Me");
  await post("/api/user-state", { favorites: { movie: [140, 141, 142] } }, "PUT");
  const wk = await until("picks", async () => { const b = await j("/api/weekly-picks"); return b.items.length === 8 && b; });
  const christmas = /Elf|Klaus|Love Actually|Polar Express|Santa|Home Alone/;
  assert.ok(!wk.items.some((i) => christmas.test(i.name)), wk.items.map((i) => i.name).join());
  const tonight = (await post("/api/ask", { turns: ["something for tonight"] })).results;
  assert.ok(tonight.length && !tonight.some((i) => christmas.test(i.name)), tonight.map((i) => i.name).join());
  const h = await home();
  assert.deepEqual(h.shelves, []);
  assert.ok(!h.hero.some((x) => christmas.test(x.name)), h.hero.map((x) => x.name).join());
  assert.ok(!h.rails.some((r) => r.title === "Christmas cheer"), "a holiday-named shelf is not shown out of season");
  for (const r of h.rails.filter((x) => /^(For You|Hidden gems|Weekly picks|Family movie night|Feel-good|Date night)/.test(x.title))) {
    assert.ok(!r.items.some((i) => christmas.test(i.name)), r.title);
  }
}));
