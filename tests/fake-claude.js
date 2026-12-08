// Stand-in for the `claude` binary: logs how it was started and what it was
// sent, and answers in the CLI's stream-json shape. Behaviour is picked by
// FAKE_* words in the prompt. Used through install() so the scrubbed
// environment needs no extra variables.
const fs = require("node:fs");
const path = require("node:path");

function install(dir) {
  const log = path.join(dir, "claude.log");
  const bin = path.join(dir, "claude");
  fs.writeFileSync(bin, `#!${process.execPath}\nrequire(${JSON.stringify(__filename)}).run(${JSON.stringify(log)});\n`, { mode: 0o755 });
  const entries = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  return { bin, entries, starts: () => entries().filter((e) => e.argv) };
}

function run(logFile) {
  const log = (o) => fs.appendFileSync(logFile, `${JSON.stringify(o)}\n`);
  const argv = process.argv.slice(2);
  const promptFile = argv[argv.indexOf("--system-prompt-file") + 1];
  log({ argv, env: process.env, cwd: process.cwd(), pid: process.pid, system: fs.readFileSync(promptFile, "utf8") });
  const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const result = (structured_output, extra = {}) => emit({ type: "result", subtype: "success", is_error: false, structured_output, result: "", ...extra });
  let started = false;
  let steps = 0;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const text = JSON.parse(line).message.content;
    log({ stdin: text });
    if (!started) emit({ type: "system", subtype: "init", tools: text.includes("FAKE_TOOLS") ? ["Bash"] : ["StructuredOutput"], mcp_servers: [] });
    started = true;
    if (text.includes("FAKE_401")) return result(undefined, { is_error: true, api_error_status: 401, result: "Failed to authenticate. API Error: 401" });
    if (text.includes("FAKE_429")) {
      emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 7200 } });
      return result(undefined, { is_error: true, api_error_status: 429, result: "You've hit your limit" });
    }
    if (text.includes("FAKE_REFUSE")) return result(undefined, { is_error: true, stop_reason: "refusal", result: "API Error: can't help with this" });
    if (text.includes("FAKE_BUSY")) return result(undefined, { is_error: true, api_error_status: 429, result: "API Error: Server is temporarily limiting requests (not your usage limit)" });
    if (text.includes("FAKE_HANG")) return setInterval(() => {}, 1000);
    if (text.includes("FAKE_FLOOD")) return process.stdout.write("x".repeat(3_000_000));
    if (text.includes("FAKE_SLOW")) return setTimeout(() => result({ a: "slow" }), 400);
    if (text.startsWith("Query:")) {
      return result({ genre: null, lang: null, year: null, decadeStart: null, name: "fake film", kidsSafe: false });
    }
    if (text.startsWith("Viewer says:")) {
      return result({ calls: [
        { tool: "search", input: { query: "fake film", kind: "movie" } },
        { tool: "__proto__", input: {} },
        { tool: "search", input: { query: "x", kind: "constructor" } },
      ], reply: "" });
    }
    if (text.startsWith("Tool results")) {
      const results = JSON.parse(text.slice(text.indexOf("\n") + 1));
      const ref = results[0]?.result?.results?.[0]?.ref;
      if (++steps === 1) return result({ calls: [{ tool: "play", input: { ref: ref || "movie:1:mp4", title: "Pick" } }], reply: "" });
      return result({ calls: [], reply: ref || results[0]?.result?.ok === true ? "Playing it." : "Nothing @ all." });
    }
    if (text.includes("Catalog pool:")) {
      const id = text.split("Catalog pool:")[1].match(/^([ms]\d+):/m)?.[1];
      return result({ picks: [{ id, because: "m1", reason: "Close to Old @ Favourite" }], shelves: [] });
    }
    result({ a: text });
  });
}

module.exports = { install, run };
