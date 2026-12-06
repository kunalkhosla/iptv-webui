// Named lists + play queue against the real server and a fake panel (docs/LISTS.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const movies = Array.from({ length: 12 }, (_, i) => ({
  stream_id: 100 + i, name: `Fake Film ${String.fromCharCode(65 + i)} (2010)`, category_id: "10",
  container_extension: "mp4", year: "2010", stream_icon: "https://img.invalid/p.jpg",
}));
const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("lists + queue API", { timeout: 90_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? movies : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => panel.listen(0, r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "lists-"));
  // One film is rated G, the rest are unrated (a kid profile sees only the G one).
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify({
    "movie:100": { source: "tmdb", tmdb_id: 900, tmdb_title: "Fake Film A", us_cert: "G", checked_at: Date.now(), fetched_at: Date.now() },
  }));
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

  let mainCookie = "";
  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", cookie: mainCookie, ...opts.headers },
  });
  const j = async (p, opts) => { const r = await call(p, opts); return { status: r.status, body: await r.json().catch(() => null) }; };
  const body = (b) => JSON.stringify(b);
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try { ready = (await (await call("/api/home/movie")).json()).rails.length > 0; } catch {}
  }
  assert.ok(ready, "server did not index the fake panel");
  const me = (await j("/api/profiles", { method: "POST", body: body({ nick: "Me" }) })).body;
  const meSel = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: body({ id: me.id }) });
  mainCookie = meSel.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  // Create, clash, rename.
  const created = await j("/api/lists", { method: "POST", body: body({ name: "Movie night" }) });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal((await j("/api/lists", { method: "POST", body: body({ name: "movie night" }) })).status, 409);
  assert.equal((await j("/api/lists", { method: "POST", body: body({ name: "Watch Later" }) })).status, 409);
  const second = (await j("/api/lists", { method: "POST", body: body({ name: "Cricket", mode: "movie", id: 105 }) })).body;
  assert.equal(second.count, 1, "a list can start with a title");
  assert.equal((await j(`/api/lists/${id}`, { method: "PATCH", body: body({ name: "Cricket" }) })).status, 409);
  assert.equal((await j(`/api/lists/${id}`, { method: "PATCH", body: body({ name: "Friday night", home: true }) })).body.name, "Friday night");

  // Items: add, repeat, missing title, bad mode, order, remove.
  for (const n of [101, 102, 103]) assert.equal((await j(`/api/lists/${id}/items`, { method: "POST", body: body({ mode: "movie", id: n }) })).body.added, true);
  assert.equal((await j(`/api/lists/${id}/items`, { method: "POST", body: body({ mode: "movie", id: 101 }) })).body.added, false);
  assert.equal((await j(`/api/lists/${id}/items`, { method: "POST", body: body({ mode: "movie", id: 99999 }) })).status, 404);
  assert.equal((await j(`/api/lists/${id}/items`, { method: "POST", body: body({ mode: "live", id: 101 }) })).status, 400);
  let list = (await j(`/api/lists/${id}`)).body;
  assert.deepEqual(list.items.map((i) => i.id), [103, 102, 101]);
  assert.ok(list.items[0].name && list.items[0].mode === "movie");
  await j(`/api/lists/${id}/order`, { method: "PUT", body: body({ keys: ["movie:101", "movie:103"] }) });
  assert.deepEqual((await j(`/api/lists/${id}`)).body.items.map((i) => i.id), [101, 103, 102]);
  await j(`/api/lists/${id}/items/movie/103`, { method: "DELETE" });
  assert.deepEqual((await j(`/api/lists/${id}`)).body.items.map((i) => i.id), [101, 102]);
  const overview = (await j("/api/lists")).body;
  assert.deepEqual(overview.lists.map((l) => [l.name, l.count, l.home]), [["Friday night", 2, true], ["Cricket", 1, false]]);
  await j("/api/lists/order", { method: "PUT", body: body({ ids: [second.id, id] }) });
  assert.deepEqual((await j("/api/lists")).body.lists.map((l) => l.name), ["Cricket", "Friday night"]);
  assert.deepEqual((await j("/api/lists/for/movie/101")).body, { lists: [id], shared: false, queued: false });

  // A list marked for Home is a rail; the rail's See all works.
  const home = (await j("/api/home/movie")).body;
  const rail = home.rails.find((r) => r.category_id === `__rail-list-${id}`);
  assert.equal(rail.title, "Friday night");
  assert.deepEqual(rail.items.map((i) => i.id), [101, 102]);
  assert.deepEqual((await j(`/api/home/movie?rail=__rail-list-${id}`)).body.rails[0].items.map((i) => i.id), [101, 102]);
  assert.ok(!home.rails.some((r) => r.category_id === `__rail-list-${second.id}`), "lists stay off Home until asked");

  // Server-owned: not in bootstrap, not touched by the whole-state PUT.
  const boot = (await j("/api/bootstrap")).body;
  assert.equal(boot.userState.lists, undefined);
  assert.equal(boot.userState.queue, undefined);
  await j("/api/user-state", { method: "PUT", body: body({ myList: { movie: [110] } }) });
  assert.equal((await j(`/api/lists/${id}`)).body.items.length, 2);

  // Queue.
  assert.equal((await j("/api/queue", { method: "POST", body: body({ mode: "movie", id: 104 }) })).status, 201);
  assert.equal((await j("/api/queue", { method: "POST", body: body({ mode: "movie", id: 105 }) })).status, 201);
  assert.equal((await j("/api/queue", { method: "POST", body: body({ mode: "movie", id: 106, position: "next" }) })).status, 201);
  assert.equal((await j("/api/queue", { method: "POST", body: body({ mode: "movie", id: 4242 }) })).status, 404);
  assert.equal((await j("/api/queue", { method: "POST", body: body({ mode: "series", id: 1, season: 1 }) })).status, 400);
  let q = (await j("/api/queue")).body;
  assert.deepEqual(q.items.map((e) => e.id), [106, 104, 105]);
  assert.ok(q.items[0].tile.name);
  assert.equal((await j("/api/lists/for/movie/104")).body.queued, true);
  await j("/api/queue/order", { method: "PUT", body: body({ qids: [q.items[2].qid] }) });
  assert.deepEqual((await j("/api/queue")).body.items.map((e) => e.id), [105, 106, 104]);
  await j(`/api/queue/${q.items[0].qid}`, { method: "DELETE" });
  const adv = (await j("/api/queue/advance", { method: "POST" })).body;
  assert.equal(adv.entry.id, 105);
  assert.equal(adv.remaining, 1);
  assert.equal((await j("/api/queue/advance", { method: "POST" })).body.entry.id, 104);
  assert.equal((await j("/api/queue/advance", { method: "POST" })).body.entry, null);

  // Profiles: a kid profile, send, kid gate.
  const kid = (await j("/api/profiles", { method: "POST", body: body({ nick: "Kid", kidsBirthYear: new Date().getFullYear() - 8 }) })).body;
  const adult = (await j("/api/profiles", { method: "POST", body: body({ nick: "Other" }) })).body;
  const targets = (await j("/api/lists/send-targets")).body;
  assert.equal(targets.shared, true);
  assert.deepEqual(targets.profiles.map((p) => p.nick).sort(), ["Kid", "Other"], "everyone but the sender");
  assert.equal((await j("/api/lists/send", { method: "POST", body: body({ mode: "movie", id: 101, to: "household" }) })).body.added, true);
  assert.equal((await j("/api/lists/send", { method: "POST", body: body({ mode: "movie", id: 101, to: "household" }) })).body.added, false);
  const toKid = await j("/api/lists/send", { method: "POST", body: body({ mode: "movie", id: 101, to: kid.id }) });
  assert.equal(toKid.status, 422, "an unrated film is not sent to a kid");
  assert.equal(toKid.body.error, "not_suitable");
  const okKid = await j("/api/lists/send", { method: "POST", body: body({ mode: "movie", id: 100, to: kid.id }) });
  assert.equal(okKid.status, 200);
  const toAdult = await j("/api/lists/send", { method: "POST", body: body({ mode: "movie", id: 101, to: adult.id }) });
  assert.equal(toAdult.body.added, true);
  assert.equal((await j("/api/lists/send", { method: "POST", body: body({ mode: "movie", id: 101, to: "p404" }) })).status, 404);

  const picked = await call("/api/profile/select", { method: "POST", headers: { accept: "application/json" }, body: body({ id: kid.id }) });
  assert.equal(picked.status, 200);
  const cookie = picked.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const asKid = (p, opts = {}) => j(p, { ...opts, headers: { cookie } });
  const kidState = (await asKid("/api/bootstrap")).body.userState;
  assert.deepEqual(kidState.myList.movie, [100], "the sent G film is in the kid's Watch Later");
  assert.equal((await asKid("/api/lists")).body.lists.length, 0, "lists are per profile");
  const kidList = (await asKid("/api/lists", { method: "POST", body: body({ name: "Mine" }) })).body;
  assert.equal((await asKid(`/api/lists/${kidList.id}/items`, { method: "POST", body: body({ mode: "movie", id: 101 }) })).status, 404, "a kid cannot add an unrated film");
  assert.equal((await asKid(`/api/lists/${kidList.id}/items`, { method: "POST", body: body({ mode: "movie", id: 100 }) })).status, 200);
  assert.equal((await asKid("/api/queue", { method: "POST", body: body({ mode: "movie", id: 101 }) })).status, 404);
  const shared = (await asKid("/api/lists/shared")).body;
  assert.deepEqual(shared.items.map((i) => i.id), [], "the household list is gated per viewer");
  assert.equal((await j("/api/lists/shared")).body.items.length, 1);
  assert.equal((await asKid(`/api/lists/${id}`)).status, 404, "another profile's list is not visible");

  // Delete.
  assert.equal((await j(`/api/lists/${id}`, { method: "DELETE" })).status, 200);
  assert.equal((await j(`/api/lists/${id}`)).status, 404);
  assert.equal((await j("/api/lists")).body.lists.length, 1);
});
