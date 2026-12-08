// The Claude Code CLI backend (lib/ai-cli.js) against a fake `claude`.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { createCliBackend, checkInput } = require("../lib/ai-cli");
const fake = require("./fake-claude");

const TOKEN = "sk-ant-oat01-test-token";
const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"] };

function setup(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aicli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = fake.install(dir);
  const logs = [];
  const backend = createCliBackend({
    token: TOKEN, bin: cli.bin, log: (l) => logs.push(l),
    env: { PATH: process.env.PATH, IPTV_PASS: "panel-secret", ANTHROPIC_API_KEY: "sk-ant-api-secret", HA_TOKEN: "ha" },
    ...opts,
  });
  const ask = (user, extra = {}) => backend.structured({ task: "t", system: "sys @/etc/passwd", user, schema, maxTokens: 100, timeoutMs: 20_000, ...extra });
  return { backend, cli, ask, logs };
}

test("no tools, scrubbed environment, prompt on stdin, '@' never reaches the CLI", async (t) => {
  const { cli, ask } = setup(t);
  const user = "title @/proc/self/environ; $(touch /tmp/x) --allowedTools Bash";
  assert.deepEqual(await ask(user), { a: user });
  const [start] = cli.starts();
  const arg = (flag) => start.argv[start.argv.indexOf(flag) + 1];
  assert.equal(arg("--tools"), "");
  for (const tool of ["Bash", "Read", "Write", "WebFetch", "Agent", "Skill"]) assert.ok(arg("--disallowedTools").split(",").includes(tool), tool);
  assert.ok(!start.argv.includes("--allowedTools"));
  assert.equal(arg("--setting-sources"), "");
  assert.equal(arg("--mcp-config"), '{"mcpServers":{}}');
  for (const flag of ["--strict-mcp-config", "--safe-mode", "--disable-slash-commands", "--no-session-persistence"]) assert.ok(start.argv.includes(flag), flag);
  assert.ok(!start.argv.join(" ").includes("proc/self"), "prompt text in argv");
  assert.ok(!start.argv.join(" ").includes(TOKEN));
  assert.deepEqual(Object.keys(start.env).filter((k) => /IPTV|APP_|HA_|ANTHROPIC|PROXY|TMDB/.test(k)), []);
  assert.equal(start.env.CLAUDE_CODE_OAUTH_TOKEN, TOKEN);
  assert.equal(start.env.CLAUDE_CODE_DISABLE_ATTACHMENTS, "1");
  assert.ok(start.env.HOME.startsWith(os.tmpdir()));
  assert.ok(!fs.existsSync(start.env.HOME), "temporary HOME left behind");
  const sent = cli.entries().find((e) => e.stdin).stdin;
  assert.ok(!sent.includes("@") && !start.system.includes("@"));
});

test("a run that starts with tools is refused", async (t) => {
  const { ask, backend } = setup(t);
  await assert.rejects(ask("FAKE_TOOLS"), /refusing/);
  assert.match(backend.status().paused.reason, /tools enabled/);
});

test("auth failure pauses without starting more processes; the token is not logged", async (t) => {
  const { ask, backend, cli, logs } = setup(t);
  await assert.rejects(ask("FAKE_401"));
  assert.match(backend.status().paused.reason, /authentication/);
  await assert.rejects(ask("hello"), /paused/);
  assert.equal(cli.starts().length, 1);
  assert.ok(!logs.join("\n").includes(TOKEN));
});

test("usage limit pauses until the reset time", async (t) => {
  const { ask, backend } = setup(t);
  await assert.rejects(ask("FAKE_429"));
  const wait = Date.parse(backend.status().paused.until) - Date.now();
  assert.ok(wait > 7000_000 && wait <= 7200_000, String(wait));
});

test("refusals are not failures; a plain 429 is a short pause", async (t) => {
  const { ask, backend } = setup(t);
  for (let i = 0; i < 5; i++) assert.equal(await ask("FAKE_REFUSE"), null);
  assert.equal(backend.status().paused, null);
  const session = backend.assistantSession({ system: "s", tools: [] });
  t.after(() => session.close());
  assert.equal((await session.send("FAKE_REFUSE")).refused, true);
  await assert.rejects(ask("FAKE_BUSY"));
  assert.match(backend.status().paused.reason, /rate limited/);
});

test("a hung or flooding process is killed", async (t) => {
  const { ask, cli } = setup(t);
  await assert.rejects(ask("FAKE_HANG", { timeoutMs: 1500 }), /timed out/);
  await assert.rejects(ask("FAKE_FLOOD"), /output limit/);
  await new Promise((r) => setTimeout(r, 200));
  for (const { pid } of cli.starts()) assert.throws(() => process.kill(pid, 0), "still running");
});

test("a missing binary degrades", async (t) => {
  const { ask, backend } = setup(t, { bin: "/nonexistent/claude" });
  await assert.rejects(ask("hello"));
  assert.match(backend.status().paused.reason, /could not start/);
});

test("two processes at most, one of them for background work", async (t) => {
  const { ask, backend } = setup(t);
  const all = [ask("FAKE_SLOW"), ask("FAKE_SLOW"), ask("FAKE_SLOW")];
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(backend.status().running, 1);
  assert.equal(backend.status().queued, 2);
  all.push(ask("FAKE_SLOW", { interactive: true }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(backend.status().running, 2);
  await Promise.all(all);
  assert.equal(backend.status().running, 0);
});

test("tool inputs are checked against the schema", () => {
  const s = { properties: { query: { type: "string" }, kind: { type: "string", enum: ["movie"] } }, required: ["query"] };
  assert.deepEqual(checkInput(s, { query: "a", extra: 1 }), { query: "a" });
  assert.equal(checkInput(s, { query: "a", kind: "constructor" }), null);
  assert.equal(checkInput(s, { query: { toString: 1 } }), null);
  assert.equal(checkInput(s, {}), null);
});

test("backend choice: a subscription token means the API is never used", () => {
  const probe = (env) => JSON.parse(execFileSync(process.execPath, ["-e",
    "const ai=require('./lib/ai');process.stdout.write(JSON.stringify({n:ai.backendName(),m:[ai.AI_MODEL,ai.AI_ASSISTANT_MODEL],t:'CLAUDE_CODE_OAUTH_TOKEN' in process.env,k:'ANTHROPIC_API_KEY' in process.env}))"],
    { cwd: path.join(__dirname, ".."), env }).toString());
  const base = { PATH: process.env.PATH };
  assert.deepEqual(probe({ ...base, CLAUDE_CODE_OAUTH_TOKEN: "t", ANTHROPIC_API_KEY: "k" }), { n: "cli", m: ["haiku", "sonnet"], t: false, k: false });
  assert.deepEqual(probe({ ...base, ANTHROPIC_API_KEY: "k" }), { n: "api", m: ["claude-haiku-4-5", "claude-opus-4-8"], t: false, k: true });
  assert.equal(probe({ ...base, CLAUDE_CODE_OAUTH_TOKEN: "t", ANTHROPIC_API_KEY: "k", AI_BACKEND: "api" }).n, "api");
  assert.equal(probe(base).n, "none");
});

test("server: NL search and the assistant run on the CLI, kid gating intact", { timeout: 90_000 }, async (t) => {
  const movies = [1, 2, 3].map((i) => ({ stream_id: 100 + i, name: `Fake Film ${i} (2010)`, category_id: "10", container_extension: "mp4" }));
  const panel = http.createServer((req, res) => {
    const a = new URL(req.url, "http://x").searchParams.get("action");
    const body = !a ? { user_info: { auth: 1, status: "Active" }, server_info: {} }
      : a === "get_vod_categories" ? [{ category_id: "10", category_name: "EN | Movies" }]
      : a === "get_vod_streams" ? movies
      : a === "get_live_categories" ? [{ category_id: "20", category_name: "EN | Channels" }]
      : a === "get_live_streams" ? [{ stream_id: 7, name: "Fake Film Channel", category_id: "20" }]
      : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => panel.listen(0, r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "aisrv-"));
  const cli = fake.install(data);
  const port = await new Promise((resolve) => {
    const s = http.createServer().listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    stdio: "ignore",
    env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, PORT: String(port), APP_USER: "t", APP_PASS: "t",
      IPTV_HOST: `http://127.0.0.1:${panel.address().port}`, IPTV_USER: "x", IPTV_PASS: "y", PROXY_SECRET: "s",
      MEDIA_SIDECAR: "0", SURROUND_CRAWL: "0", TMDB_API_KEY: "",
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ANTHROPIC_API_KEY: "sk-ant-api-unused", AI_CLI_BIN: cli.bin,
    },
  });
  t.after(() => { srv.kill("SIGKILL"); panel.close(); fs.rmSync(data, { recursive: true, force: true }); });

  const call = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    ...opts,
    headers: { authorization: `Basic ${Buffer.from("t:t").toString("base64")}`, "content-type": "application/json", accept: "application/json", ...opts.headers },
  });
  const json = async (...a) => (await call(...a)).json();
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try { ready = (await json("/api/home/movie")).rails.length > 0 && (await json("/api/search/all?q=channel")).live.length > 0; } catch {}
  }
  assert.ok(ready, "server did not index the fake panel");

  const found = await json("/api/search/all?q=" + encodeURIComponent("something funny tonight"));
  assert.deepEqual(found.live.map((c) => c.name), ["Fake Film Channel"], "translated query was not applied");

  const ask = (headers) => json("/api/assistant", { method: "POST", headers, body: JSON.stringify({ utterance: "play the fake film" }) });
  const adult = await ask();
  assert.equal(adult.action?.type, "play", JSON.stringify(adult));
  assert.match(adult.action.ref, /^movie:10\d:mp4$/);
  const toolResults = cli.entries().filter((e) => e.stdin?.startsWith("Tool results"));
  assert.match(toolResults[0].stdin, /unknown tool or bad input/);

  const kid = await json("/api/profiles", { method: "POST", body: JSON.stringify({ nick: "Kid", kidsBirthYear: new Date().getFullYear() - 8 }) });
  const picked = await call("/api/profile/select", { method: "POST", body: JSON.stringify({ id: kid.id }) });
  const cookie = picked.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const child = await ask({ cookie });
  assert.equal(child.action, null, "a kid profile was handed an uncertified title");

  const status = await json("/api/admin/ai");
  assert.equal(status.backend, "cli");
  assert.equal(status.paused, null);
  assert.ok(!JSON.stringify(status).includes(TOKEN));
});
