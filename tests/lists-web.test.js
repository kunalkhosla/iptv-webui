// Source-level wiring checks for the web lists / queue / details UI.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const html = read("index.html");
const app = read("app.js");
const lists = read("lists.js");
const details = read("details.js");

test("scripts load after app.js and the buttons they bind exist", () => {
  assert.ok(html.indexOf("/lists.js") > html.indexOf("/app.js"));
  assert.ok(html.indexOf("/details.js") > html.indexOf("/lists.js"));
  for (const id of ["series-lists-btn", "player-queue", "player-details"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /data-action="my-lists"/);
});

test("app.js hands tiles to the lists menu and lets the queue go before the next episode", () => {
  assert.match(app, /card\.dataset\.vmode = cardMode/);
  assert.match(app, /action === "my-lists"\) openMyLists\(\)/);
  const ended = app.slice(app.indexOf("continueCatchup(); return;"));
  assert.match(ended, /queueOnEnded\(afterEnd\)\) return;/);
  assert.ok(ended.indexOf("autoAdvanceToNext") < ended.indexOf("queueOnEnded(afterEnd)"), "the fallback is the old autoplay");
});

test("lists.js talks to the documented endpoints", () => {
  for (const url of ["/api/lists", "/api/lists/for/", "/api/lists/send-targets", "/api/lists/send", "/api/queue", "/api/queue/advance", "/api/queue/order"]) {
    assert.ok(lists.includes(url), url);
  }
  assert.match(lists, /function queueOnEnded/);
});

test("details panel closes on Escape before the player does", () => {
  assert.match(details, /key === "Escape" && DETAILS\.open/);
  assert.match(details, /,\s*true\);\s*\n\/\/ A new title/);
});
