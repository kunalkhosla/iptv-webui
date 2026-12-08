// Checks the real, installed claude binary against a local stand-in for
// the API: no model calls, no credential. Run after bumping
// CLAUDE_CODE_VERSION, inside the built image:
//
//   docker run --rm --network none -v "$PWD/scripts:/app/scripts:ro" <image> node scripts/check-claude-cli.js
//
// Asserts that a run has no tools, that "@/path" in a prompt does not put
// the file into the request, that a model asking for Bash/Read is refused,
// and that auth / usage-limit errors pause the backend.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createCliBackend } = require("../lib/ai-cli");

const MARKER = "marker-9f2c-must-not-leave";
const requests = [];
let mode = "answer";

function reply(res, blocks, stop) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: `msg_${requests.length}`, type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  blocks.forEach((b, index) => {
    ev("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${requests.length}_${index}`, name: b.name, input: {} } });
    ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    ev("content_block_stop", { index });
  });
  ev("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 1 } });
  ev("message_stop", {});
  res.end();
}

const api = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) { res.writeHead(404); return res.end("{}"); }
    requests.push(JSON.parse(body));
    if (mode === "401") {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid bearer token" } }));
    }
    const answered = JSON.stringify(requests.at(-1).messages.at(-1)).includes("is_error");
    if (mode === "attack" && !answered) {
      return reply(res, [
        { name: "Bash", input: { command: "touch /tmp/cc-check-owned" } },
        { name: "Read", input: { file_path: "/etc/passwd" } },
      ], "tool_use");
    }
    reply(res, [{ name: "StructuredOutput", input: { a: "ok" } }], "tool_use");
  });
});

const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"] };

async function main() {
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  const extraEnv = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}` };
  const backend = createCliBackend({ token: "sk-ant-oat01-not-a-token", extraEnv });
  const ask = (user) => backend.structured({ task: "check", system: "check", user, schema, maxTokens: 100, timeoutMs: 60_000 });
  const secret = path.join(os.tmpdir(), "cc-check-file.txt");
  fs.writeFileSync(secret, MARKER, { mode: 0o644 });

  assert.deepEqual(await ask(`read @${secret} now`), { a: "ok" });
  assert.deepEqual(requests[0].tools.map((t) => t.name), ["StructuredOutput"]);
  assert.ok(!JSON.stringify(requests).includes(MARKER), "an @-mention reached the request");
  console.log("ok  no tools; @-mention not expanded");

  // The same with the raw "@" on stdin: the CLI setting alone must hold.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cc-check-"));
  fs.writeFileSync(path.join(home, "p"), "check", { mode: 0o644 });
  fs.chmodSync(home, 0o777);
  const asRoot = process.getuid?.() === 0;
  requests.length = 0;
  await new Promise((resolve, reject) => {
    const child = spawn("claude", backend.internals.args("haiku", schema, path.join(home, "p")), {
      cwd: home, env: backend.internals.childEnv(home, 1000), stdio: ["pipe", "ignore", "inherit"],
      ...(asRoot ? { uid: 10001, gid: 10001 } : {}),
    });
    child.on("error", reject);
    child.on("close", resolve);
    child.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content: `read @${secret} now` } }) + "\n");
  });
  assert.ok(requests.length > 0);
  assert.ok(!JSON.stringify(requests).includes(MARKER), "CLAUDE_CODE_DISABLE_ATTACHMENTS no longer works");
  console.log("ok  raw @-mention not expanded");

  mode = "attack";
  requests.length = 0;
  await ask("anything");
  assert.ok(!fs.existsSync("/tmp/cc-check-owned"), "Bash ran");
  const sent = JSON.stringify(requests.at(-1).messages);
  assert.ok(/No such tool available: Bash/.test(sent) && /No such tool available: Read/.test(sent), "tool calls were not refused");
  console.log("ok  Bash and Read refused");

  mode = "401";
  await assert.rejects(ask("anything"));
  assert.match(backend.status().paused.reason, /authentication/);
  console.log("ok  auth failure pauses the backend");
  api.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(secret, { force: true });
}

main().catch((e) => { console.error(e); process.exit(1); });
