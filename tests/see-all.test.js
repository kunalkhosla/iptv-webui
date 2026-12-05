// "See all" (/api/home/:mode?rail=<category_id>) boots the real server against
// a fake panel: the full list must start with exactly the rail's tiles.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const movies = Array.from({ length: 30 }, (_, i) => ({
  stream_id: 100 + i, name: `Fake Film ${String.fromCharCode(65 + (i % 26))}${i} (2010)`, category_id: "10",
  container_extension: "mp4", year: "2010", stream_icon: "https://img.invalid/p.jpg",
}));

const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("See all returns the whole rail, rail tiles first, same order", { timeout: 60_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? movies : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => panel.listen(0, r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "seeall-"));
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panel.address().port}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", ANTHROPIC_API_KEY: "",
    },
  });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); fs.rmSync(data, { recursive: true, force: true }); });

  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", ...opts.headers },
  });
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try { ready = (await (await call("/api/home/movie")).json()).rails.length > 0; } catch {}
  }
  assert.ok(ready, "server did not index the fake panel");

  const ids = movies.map((m) => m.stream_id);
  const put = await call("/api/user-state", {
    method: "PUT",
    body: JSON.stringify({ recents: { movie: ids.slice(0, 20) }, myList: { movie: ids }, favorites: { movie: ids.slice(5) } }),
  });
  assert.equal(put.status, 200);
  for (const id of ids.slice(0, 15)) {
    await call(`/api/progress/movie/${id}`, { method: "POST", body: JSON.stringify({ position: 300, duration: 6000 }) });
  }

  const home = await (await call("/api/home/movie")).json();
  for (const title of ["Continue Watching", "Recently Watched", "Watch Later", "Favorites"]) {
    assert.ok(home.rails.some((r) => r.title === title), title);
  }
  for (const rail of home.rails) {
    assert.equal(rail._all, undefined);
    const full = (await (await call(`/api/home/movie?rail=${encodeURIComponent(rail.category_id)}`)).json()).rails;
    if (!/^__/.test(rail.category_id)) { assert.equal(full[0].items.length, rail.items.length); continue; }
    assert.equal(full.length, 1, rail.title);
    assert.deepEqual(full[0].items.slice(0, rail.items.length).map((i) => i.id), rail.items.map((i) => i.id), rail.title);
    assert.ok(full[0].items.every((i) => i.poster), `${rail.title} posters`);
  }
  const count = async (id) => (await (await call(`/api/home/movie?rail=${id}`)).json()).rails[0].items.length;
  assert.equal(await count("__rail-continue-watching"), 15);
  assert.equal(await count("__recents"), 5);
  assert.equal(await count("__mylist"), 30);
  assert.equal(await count("__favs"), 25);
  assert.deepEqual((await (await call("/api/home/movie?rail=__nope")).json()).rails, []);

  // A kid profile with the same (uncertified) titles saved gets none of them.
  const kid = await (await call("/api/profiles", { method: "POST", body: JSON.stringify({ nick: "Kid", kidsBirthYear: new Date().getFullYear() - 8 }) })).json();
  const picked = await call("/api/profile/select", { method: "POST", body: JSON.stringify({ id: kid.id }) });
  assert.equal(picked.status, 200);
  const cookie = picked.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  await call("/api/user-state", { method: "PUT", headers: { cookie }, body: JSON.stringify({ myList: { movie: ids } }) });
  const kidList = await (await call("/api/home/movie?rail=__mylist", { headers: { cookie } })).json();
  assert.deepEqual(kidList.rails, []);
});
