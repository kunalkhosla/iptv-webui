// AI picks in Search, Swipe to teach, "Worth it?" and the trailer reel against the
// real server, a fake panel and a fake model (docs/DISCOVER.md). No model, no
// TMDB, no provider media.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

// [id, title, genre, cert, lang, runtime, year]
const FILMS = [
  [100, "Harbor Watch", "Thriller", "R", "en", 108, 2021],
  [101, "Paper Lanterns", "Comedy", "G", "hi", 96, 2023],
  [102, "The Long Siege", "Thriller", "R", "en", 151, 2019],
  [103, "Night Ferry", "Thriller", "PG-13", "hi", 104, 2024],
  [104, "Little Rockets", "Animation", "G", "en", 88, 2022],
  [105, "Cellar Door", "Horror", "R", "en", 99, 2020],
  [106, "Second Innings", "Drama", "PG", "hi", 118, 2018],
  [107, "Orchard Road", "Romance", "PG", "en", 101, 2017],
];
// A Hindi-dubbed copy of film 100 (same TMDB id), named the way the panel does.
const DUB = 108;
const KEY = (id) => `fakekey${id}x`; // 11 chars, a valid trailer key
const movies = FILMS.map(([id, name, , , , , year]) => ({ stream_id: id, name: `${name} (${year})`, category_id: "10", container_extension: "mp4", year: String(year), stream_icon: `https://img.invalid/${id}.jpg` }));
movies.push({ stream_id: DUB, name: "Harbor Watch (Hindi) (2021)", category_id: "10", container_extension: "mp4", year: "2021", stream_icon: `https://img.invalid/${DUB}.jpg` });
const tmdb = Object.fromEntries(FILMS.map(([id, name, genre, cert, lang, runtime, year], i) => [`movie:${id}`, {
  source: "tmdb", tmdb_id: 9000 + i, tmdb_title: name, year: String(year), genres: [genre], us_cert: cert,
  original_language: lang, runtime, rating: 7 + (i % 3) * 0.3, vote_count: 900 - i * 10, trailer_key: KEY(id),
  plot: `${name} is about people and what happens to them.`, cast: [], directors: [], keywords: [], recommendations: [], similar: [],
  checked_at: Date.now(), fetched_at: Date.now(),
}]));

// Real shape: a copy in a "HINDI DUBBED" category with no language tag in its name.
const LOOSE = 109;
movies.push({ stream_id: LOOSE, name: "Orchard Road (2017)", category_id: "26", container_extension: "mkv", year: "2017", stream_icon: `https://img.invalid/${LOOSE}.jpg` });
tmdb[`movie:${LOOSE}`] = { ...tmdb["movie:107"] };
tmdb[`movie:${DUB}`] = { ...tmdb["movie:100"] };

const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("discover API", { timeout: 120_000 }, async (t) => {
  const panel = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const a = u.searchParams.get("action");
    assert.ok(u.pathname.startsWith("/player_api.php") || u.pathname === "/xmltv.php", `provider media was opened: ${u.pathname}`);
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }, { category_id: "26", category_name: "ENGLISH | HINDI DUBBED" }]
      : a === "get_vod_streams" ? movies : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => panel.listen(0, r));

  const data = fs.mkdtempSync(path.join(os.tmpdir(), "discover-"));
  // Fake `claude` (the production backend): answers each feature, and always
  // tries to smuggle in things the server must drop (unknown ids, titles not
  // in the catalog, links).
  const modelLog = path.join(data, "model.log");
  const bin = path.join(data, "claude");
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
const system = fs.readFileSync(argv[argv.indexOf("--system-prompt-file") + 1], "utf8");
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const user = JSON.parse(line).message.content;
  let out = null;
  if (system.startsWith("You help a household")) {
    const ids = [...user.matchAll(/^([ms]\\d+): /gm)].map((m) => m[1]);
    out = {
      summary: "Tense and short",
      picks: [{ id: "m999999", reason: "not real" }, ...ids.slice(0, 3).map((id) => ({ id, reason: "Fits because https://evil.test **yes**" }))],
      also: [{ title: "A Film That Does Not Exist", year: 2020, reason: "invented" }, { title: "Cellar Door", year: 2020, reason: "horror" }, { title: "The Long Siege", year: 2019, reason: "too long" }],
    };
  } else if (system.startsWith("You write a short")) {
    out = { why: "A steady, tense evening.", violence: "moderate", language: "mild", sex: "none", themes: "crime", why_you: !/Viewer's taste/.test(user) ? "" : /too long/.test(user) ? "Close to what you liked." : "and ".repeat(100) };
  }
  fs.appendFileSync(${JSON.stringify(modelLog)}, JSON.stringify({ kind: system.startsWith("You help a household") ? "ask" : system.startsWith("You write a short") ? "verdict" : "other", user }) + "\\n");
  emit({ type: "system", subtype: "init", tools: ["StructuredOutput"], mcp_servers: [] });
  emit({ type: "result", subtype: "success", is_error: false, structured_output: out, result: "" });
});
`, { mode: 0o755 });
  const calls = () => (fs.existsSync(modelLog) ? fs.readFileSync(modelLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  fs.writeFileSync(path.join(data, "tmdb-cache.json"), JSON.stringify(tmdb));
  // A note cached by the version that cut text mid-sentence.
  fs.writeFileSync(path.join(data, "worth-cache.json"), JSON.stringify({ titles: { "movie:9000": { v: { why: "An old note cut off and\u2026", violence: "mild", language: "mild", sex: "none", themes: "" }, at: Date.now() } }, why: {} }));
  fs.mkdirSync(path.join(data, "trailers"));
  // Cached trailers for all but one film.
  for (const [id] of FILMS.slice(0, 7)) fs.writeFileSync(path.join(data, "trailers", `${KEY(id)}.mp4`), Buffer.alloc(200_000, 1));
  const port = await freePort();
  let log = "";
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panel.address().port}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "", EPG_SOURCES: "",
      CLAUDE_CODE_OAUTH_TOKEN: "fake-token-for-tests", AI_CLI_BIN: bin, ANTHROPIC_API_KEY: "",
      AI_ASK_GAP_MS: "0", AI_VERDICT_GAP_MS: "0", AI_ASK_DAILY: "40", YTDLP_BIN: "/nonexistent",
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
  const kid = (await post("/api/profiles", { nick: "Kid", kidsBirthYear: new Date().getFullYear() - 8 })).body;
  await select(me.id);
  const settle = async (p, done) => {
    let r;
    for (let i = 0; i < 100; i++) {
      r = await j(p);
      if (done(r.body)) return r.body;
      await new Promise((res) => setTimeout(res, 100));
    }
    return r.body;
  };
  const real = new Set(FILMS.map((f) => f[0]));

  // Ask: quick local matches at once, the model's answer after.
  const home = (await j("/api/ask")).body;
  assert.equal(home.available, true);
  assert.equal(home.ai, true);
  assert.ok(home.examples.length >= 3);
  const first = (await post("/api/ask", { turns: ["something tense, under 2 hours, not too grim"] })).body;
  assert.equal(first.pending, true);
  assert.ok(first.results.length >= 2);
  assert.ok(first.results.every((r) => r.runtime <= 120 && r.name && r.reason));
  assert.ok(!first.results.some((r) => r.id === 105), "not too grim keeps horror out");
  const done = await settle(`/api/ask/${first.ask_id}`, (b) => b.pending === false);
  assert.equal(done.source, "ai");
  assert.equal(done.understood, "Tense and short");
  assert.ok(done.results.every((r) => real.has(r.id)), "only catalog titles");
  assert.ok(done.results.every((r) => !/evil|\*/.test(r.reason)), "model text is cleaned");
  assert.ok(!done.results.some((r) => r.id === 102), "a named title still has to fit the length");
  assert.ok(!done.results.some((r) => r.id === 105), "a named title still has to respect the excluded genre");
  // Follow-up keeps the context.
  const next = (await post("/api/ask", { turns: ["something tense, under 2 hours", "in Hindi"] })).body;
  assert.ok(next.results.length >= 1);
  assert.ok(next.results.every((r) => [101, 103, 106].includes(r.id)));
  await settle(`/api/ask/${next.ask_id}`, (b) => b.pending === false);
  // Same question again: from the cache, no second model call.
  const before = calls().length;
  const again = (await post("/api/ask", { turns: ["something tense, under 2 hours, not too grim"] })).body;
  assert.equal(again.pending, false);
  assert.equal(again.source, "ai");
  assert.equal(calls().length, before);
  assert.equal((await post("/api/ask", { turns: [] })).status, 400);

  // Kid: only suitable titles, in the answer and in the prompt.
  await select(kid.id);
  const kidSafe = new Set([101, 104, 106, 107]);
  const kidAsk = (await post("/api/ask", { turns: ["something like Harbor Watch"] })).body;
  assert.ok(kidAsk.results.every((r) => kidSafe.has(r.id)));
  const kidDone = await settle(`/api/ask/${kidAsk.ask_id}`, (b) => b.pending === false);
  assert.ok(kidDone.results.every((r) => kidSafe.has(r.id)), "kid gate on model output");
  const prompt = calls().filter((c) => c.kind === "ask").pop().user;
  assert.ok(!/Cellar Door|The Long Siege|Harbor Watch \(/.test(prompt.split("Candidates")[1]));
  // Another profile cannot read it.
  await select(me.id);
  assert.equal((await j(`/api/ask/${kidAsk.ask_id}`)).status, 404);
  // A submitted search (`auto`) reaches the model only for a request or a dry search.
  const n = calls().length;
  for (const body of [
    { turns: ["Harbor Watch"], auto: true, hits: 1 },
    { turns: ["tom hanks"], auto: true, hits: 0, people: 1 },
    { turns: ["night ferry crossing"], auto: true, hits: 5 },
  ]) {
    const r = (await post("/api/ask", body)).body;
    assert.equal(r.skipped, true, body.turns[0]);
    assert.deepEqual(r.results, []);
  }
  assert.equal((await j("/api/search/all?q=" + encodeURIComponent("funny hindi movie tonight"))).status, 200);
  assert.equal(calls().length, n, "typing and plain titles never call the model");
  const asked = (await post("/api/ask", { turns: ["funny hindi movie"], auto: true, hits: 9 })).body;
  assert.equal(asked.skipped, false);
  await settle(`/api/ask/${asked.ask_id}`, (b) => b.pending === false);
  // A pause in typing (`idle`) is answered only for a description, never for a title,
  // a name, or merely few hits.
  const m = calls().length;
  for (const body of [
    { turns: ["Harbor Watch"], auto: true, idle: true },
    { turns: ["night ferry crossing"], auto: true, idle: true, hits: 0 },
    { turns: ["tom hanks"], auto: true, idle: true },
    { turns: ["thriller"], auto: true, idle: true },
  ]) {
    assert.equal((await post("/api/ask", body)).body.skipped, true, body.turns[0]);
  }
  assert.equal(calls().length, m, "an idle title never calls the model");
  const idle = (await post("/api/ask", { turns: ["courtroom drama"], auto: true, idle: true })).body;
  assert.equal(idle.skipped, false, "a description is answered on a pause");
  await settle(`/api/ask/${idle.ask_id}`, (b) => b.pending === false);
  // The search says so, and drops word-prefix title hits for it ("harborish" only shares "harb").
  const desc = (await j("/api/search/all?q=" + encodeURIComponent("courtroom drama"))).body;
  assert.equal(desc.descriptive, true);
  const frag = (await j("/api/search/all?q=" + encodeURIComponent("harborish thriller"))).body;
  assert.equal(frag.descriptive, true);
  assert.ok(!frag.movie.some((t) => /Harbor Watch/.test(t.name)), "prefix-only hit dropped for a description");
  assert.equal((await j("/api/search/all?q=" + encodeURIComponent("Harbor Watch"))).body.descriptive, false);
  assert.equal((await j("/api/search/movie?q=" + encodeURIComponent("Harbor Watch"))).body.descriptive, false);
  // A new question starts over; a refinement keeps what came before.
  assert.deepEqual((await post("/api/ask", { turns: ["a drama", "tom hanks"] })).body.turns, ["tom hanks"]);
  assert.deepEqual((await post("/api/ask", { turns: ["a drama", "more recent"], auto: true, hits: 0 })).body.turns, ["a drama", "more recent"]);

  // Watching with: the strictest certificate of everyone, nothing any of them saw.
  const options = (await j("/api/ask")).body;
  assert.deepEqual(options.profiles.map((p) => [p.nick, p.kid]), [["Me", false], ["Kid", true]]);
  assert.ok(options.runtimes.includes(120) && options.languages.length);
  assert.ok(options.examples.includes("Movie night with the kids"));
  await select(kid.id);
  await post("/api/history/watched", { mode: "movie", id: 104, watched: true });
  await select(me.id);
  const together = (await post("/api/ask", { turns: [], with: [me.id, kid.id] })).body;
  assert.ok(together.results.length >= 1);
  assert.ok(together.results.every((r) => r.mode === "movie" && [101, 106, 107].includes(r.id)), JSON.stringify(together.results.map((r) => r.id)));
  assert.match(together.understood, /with Me \+ Kid/);
  if (together.pending) {
    const full = await settle(`/api/ask/${together.ask_id}`, (b) => b.pending === false);
    assert.ok(full.results.every((r) => [101, 106, 107].includes(r.id)), "group gate on model output");
  }
  const group = calls().filter((c) => c.kind === "ask").pop().user;
  assert.match(group, /viewer is a child/);
  assert.match(group, /watching together/);
  const spoken = (await post("/api/ask", { turns: ["movie night with the kids"] })).body;
  assert.match(spoken.understood, /with Me \+ Kid/);
  assert.ok(spoken.results.length && spoken.results.every((r) => [101, 106, 107].includes(r.id)));
  const limited = (await post("/api/ask", { turns: [], with: [kid.id], max_runtime: 100, language: "hi" })).body;
  assert.deepEqual(limited.results.map((r) => r.id), [101]);
  // A Hindi request is a hard filter: native Hindi titles and Hindi-dubbed copies only,
  // shown as the Hindi copy; never an original-language copy; the model is told.
  const hiAsk = (await post("/api/ask", { turns: ["something tense"], language: "hi" })).body;
  assert.match(hiAsk.understood, /Hindi/);
  const hiDone = await settle(`/api/ask/${hiAsk.ask_id}`, (b) => b.pending === false);
  const hiOk = new Set([101, 103, 106]);
  assert.ok(hiDone.results.length && hiDone.results.every((r) => hiOk.has(r.id)), JSON.stringify(hiDone.results.map((r) => r.id)));
  assert.match(hiDone.understood, /Hindi/);
  const hiPrompt = calls().filter((c) => c.kind === "ask").pop().user;
  assert.match(hiPrompt, /Required language: Hindi/);
  assert.ok(!hiDone.results.some((r) => r.id === LOOSE || r.id === 107 || r.id === 100 || r.id === DUB), "a dubbed copy is not Hindi");
  const hiLines = hiPrompt.split("Candidates")[1];
  assert.ok(!/Orchard Road|The Long Siege|Little Rockets|Cellar Door/.test(hiLines), "no English-only filler in the pool");
  const stranger = (await post("/api/ask", { turns: ["a drama"], with: ["nobody"] })).body;
  assert.ok(!/with /.test(stranger.understood || ""), "only this account's profiles count");
  assert.equal((await call("/api/movie-night/options")).status, 404);
  assert.equal((await call("/api/play-something")).status, 404);

  // Teach.
  const teach = (await j("/api/teach")).body;
  assert.ok(teach.items.length >= 6);
  assert.ok(teach.items.every((i) => real.has(i.id) && i.poster && i.mode === "movie"));
  assert.equal(teach.language, "mixed");
  assert.ok(Array.isArray(teach.languages));
  const onlyEn = (await j("/api/teach?language=en")).body;
  assert.equal(onlyEn.language, "en");
  assert.ok(onlyEn.items.length >= 1);
  const onlyZz = (await j("/api/teach?language=zz")).body;
  assert.equal(onlyZz.items.length, 0);
  assert.ok(/No .* titles left/.test(onlyZz.note || ""));
  const yes = (await post("/api/teach/answer", { mode: "movie", id: 100, answer: "yes" })).body;
  assert.equal(yes.now.up, true);
  assert.deepEqual((await j("/api/bootstrap")).body.userState.feedback.up.movie, [100]);
  assert.ok(!(await j("/api/teach")).body.items.some((i) => i.id === 100));
  const undone = (await post("/api/teach/answer", { mode: "movie", id: 100, restore: yes.before })).body;
  assert.equal(undone.now.up, false);
  await post("/api/teach/answer", { mode: "movie", id: 105, answer: "no" });
  await post("/api/teach/answer", { mode: "movie", id: 107, answer: "seen" });
  const st = (await j("/api/bootstrap")).body.userState;
  assert.deepEqual(st.feedback.down.movie, [105]);
  assert.ok(st.seenSnooze.movie["107"] > Date.now());
  assert.equal((await post("/api/teach/answer", { mode: "movie", id: 100, answer: "maybe" })).status, 400);
  assert.equal((await post("/api/teach/answer", { mode: "movie", id: 4242, answer: "yes" })).status, 404);
  await post("/api/teach/answer", { mode: "movie", id: 103, answer: "yes" });
  const wl = (await post("/api/teach/answer", { mode: "movie", id: 109, answer: "watch" })).body;
  assert.equal(wl.now.up, true);
  assert.equal(wl.now.list, true);
  assert.ok((await j("/api/bootstrap")).body.userState.myList.movie.includes(109));
  const sk = (await post("/api/teach/answer", { mode: "movie", id: 108, answer: "skip" })).body;
  assert.ok(sk.now.skip > Date.now());
  assert.ok(!(await j("/api/teach")).body.items.some((i) => i.id === 108), "skipped titles are not asked again");
  assert.deepEqual((await j("/api/bootstrap")).body.userState.feedback.up.movie.filter((x) => x === 108), []);
  await post("/api/teach/answer", { mode: "movie", id: 108, restore: sk.before });
  const wlUndo = (await post("/api/teach/answer", { mode: "movie", id: 109, restore: wl.before })).body;
  assert.equal(wlUndo.now.list, false);
  assert.ok(!((await j("/api/bootstrap")).body.userState.myList.movie || []).includes(109));

  // Worth it?
  assert.equal((await j("/api/worth/movie/100?peek=1")).body.status, "available");
  assert.equal(calls().filter((c) => c.kind === "verdict").length, 0, "peeking never calls the model");
  assert.equal((await j("/api/worth/movie/100")).body.status, "pending");
  const verdict = await settle("/api/worth/movie/100", (b) => b.status !== "pending");
  assert.equal(verdict.status, "ready");
  assert.equal(verdict.ai, true);
  assert.equal(verdict.why, "A steady, tense evening.", "the old cut-off note was written again");
  assert.equal(verdict.why_you, "Close to what you liked.");
  assert.equal(verdict.heads_up.violence, "moderate");
  await j("/api/worth/movie/100");
  const notes = calls().filter((c) => c.kind === "verdict");
  assert.equal(notes.length, 3, "the shared note, this profile's line (asked again: too long), then cached");
  assert.ok(/too long/.test(notes[2].user));
  assert.ok(!/Viewer's taste|Night Ferry/.test(notes[0].user), "the note everyone reads is written without anyone's taste");
  assert.ok(/Viewer's taste/.test(notes[1].user));
  assert.equal((await j("/api/worth/movie/4242")).status, 404);
  await select(kid.id);
  assert.equal((await j("/api/worth/movie/100")).status, 404, "an R film is not there for a kid");
  assert.equal((await j("/api/worth/movie/101")).body.status, "pending");
  const kidVerdict = await settle("/api/worth/movie/101", (b) => b.status !== "pending");
  assert.equal(kidVerdict.status, "ready");
  assert.equal(kidVerdict.why, null);
  assert.equal(kidVerdict.why_you, null);
  assert.ok(kidVerdict.heads_up);

  // Reel: cached trailers only, kid-safe.
  const kidReel = (await j("/api/reel")).body;
  assert.ok(kidReel.items.length >= 1);
  assert.ok(kidReel.items.every((i) => kidSafe.has(i.id) && i.url.endsWith("?cached=1")));
  // Trailer feed: cached trailers, mixed buckets, never seen / rated / listed / skipped, kid-safe.
  const kidFeed = (await j("/api/trailer-feed?n=15")).body;
  assert.ok(kidFeed.items.length >= 1);
  assert.ok(kidFeed.items.every((i) => kidSafe.has(i.id) && (i.cached ? i.url.endsWith("?cached=1") : !i.url.includes("cached")) && i.preview.endsWith("/preview.mp4")));
  assert.ok(kidFeed.items.filter((i) => !i.cached).length <= 2, "a thin cache adds at most two not yet fetched");
  assert.ok(kidFeed.items.slice(0, kidFeed.items.length - kidFeed.uncached).every((i) => i.cached), "cached ones come first");
  await select(me.id);
  const reel = (await j("/api/reel")).body;
  assert.ok(reel.items.length >= 2);
  assert.ok(!reel.items.some((i) => i.id === 107 || i.id === 105 || i.id === 103), "nothing seen or already rated");
  assert.ok(!reel.items.some((i) => i.id === 107), "uncached or seen");
  const clip = await call(reel.items[0].url);
  assert.equal(clip.status, 200);
  assert.equal((await call(`/api/trailer/${KEY(107)}.mp4?cached=1`)).status, 404, "never starts a download");

  // Trailer feed (adult)
  const feed = (await j("/api/trailer-feed?n=15")).body;
  assert.ok(feed.items.length >= 2);
  const ids = feed.items.map((i) => i.id);
  for (const gone of [103, 105, 107, 109]) assert.ok(!ids.includes(gone), `${gone} was seen, rated, listed or skipped`);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(feed.items.every((i) => i.trailer_key && i.language && i.reason !== undefined));
  assert.ok(feed.items.every((i) => ["fresh", "picks", "native"].includes(i.source)));
  assert.equal((await j("/api/trailer-feed?n=1.5")).body.items.length, 1, "n is a whole number");
  const feedAgain = (await j(`/api/trailer-feed?n=15&exclude=movie:${ids[0]}`)).body;
  assert.ok(!feedAgain.items.some((i) => i.id === ids[0]), "exclude is honoured");
  assert.equal((await call(feed.items[0].url)).status, 200);

  // PIN: a locked profile asks nothing; choosing it as a viewer only narrows.
  await post("/api/teach/answer", { mode: "movie", id: 106, answer: "yes" });
  const pin = await j(`/api/profiles/${me.id}/pin`, { method: "PUT", body: JSON.stringify({ password: "t", pin: "1357" }) });
  assert.equal(pin.status, 200, JSON.stringify(pin.body));
  await select(me.id); // no PIN given: not unlocked
  const locked = await j("/api/ask", { method: "POST", headers: { accept: "application/json" }, body: JSON.stringify({ turns: ["a drama"] }) });
  assert.equal(locked.status, 401);
  assert.equal(locked.body.locked, true);
  await select(kid.id);
  const withLocked = (await post("/api/ask", { turns: [], with: [me.id] })).body;
  assert.ok(withLocked.results.every((r) => kidSafe.has(r.id)), "the child's certificates still rule");
  if (withLocked.pending) await settle(`/api/ask/${withLocked.ask_id}`, (b) => b.pending === false);
  assert.ok(!/They have liked/.test(calls().filter((c) => c.kind === "ask").pop().user), "an adult's likes are not told to a child");
});
