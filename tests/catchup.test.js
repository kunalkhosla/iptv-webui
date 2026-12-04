const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../lib/catchup");

test("archiveDays", () => {
  assert.equal(c.archiveDays({ tv_archive: 0, tv_archive_duration: 7 }), 0);
  assert.equal(c.archiveDays({ tv_archive: 1, tv_archive_duration: 7 }), 7);
  assert.equal(c.archiveDays({ tv_archive: 1 }), 1);
  assert.equal(c.archiveDays(null), 0);
});

const at = Date.UTC(2026, 0, 15, 12, 30) / 1000;

test("panel start uses the panel's zone, including DST", () => {
  assert.equal(c.panelStartString(at, { timezone: "UTC" }), "2026-01-15:12-30");
  assert.equal(c.panelStartString(at, { timezone: "Europe/London" }), "2026-01-15:12-30");
  assert.equal(c.panelStartString(Date.UTC(2026, 6, 15, 12, 30) / 1000, { timezone: "Europe/London" }), "2026-07-15:13-30");
  assert.equal(c.panelStartString(at, { timezone: "Asia/Kolkata" }), "2026-01-15:18-00");
  assert.equal(c.panelStartString(at, { timezone: "America/New_York" }), "2026-01-15:07-30");
});

test("panel offset falls back to time_now, then UTC", () => {
  const info = { timezone: "Not/AZone", time_now: "2026-01-15 18:00:03", timestamp_now: at };
  assert.equal(c.panelOffsetSecs(info, at), 19800);
  assert.equal(c.panelOffsetSecs({}, at), 0);
  assert.equal(c.panelOffsetSecs(undefined, at), 0);
});

test("planCatchup", () => {
  const now = at;
  assert.deepEqual(c.planCatchup({ start: now - 5, now, days: 7 }), { live: true });
  assert.deepEqual(c.planCatchup({ start: now + 500, now, days: 7 }), { live: true });
  assert.deepEqual(c.planCatchup({ start: now - 600, now, days: 7 }), { live: false, start: now - 600, minutes: 10 });
  assert.equal(c.planCatchup({ start: 1, now, days: 1 }).start, now - 86400 + 60);
  assert.equal(c.planCatchup({ start: now - 86400, now, days: 7 }).minutes, c.MAX_WINDOW_MIN);
  assert.equal(c.planCatchup({ start: now - 600, now, days: 0 }), null);
  assert.equal(c.planCatchup({ start: "x", now, days: 7 }), null);
});

test("timeshiftUrl is minute-aligned with the remainder as skip", () => {
  const r = c.timeshiftUrl({ host: "http://h", user: "u", pass: "p", streamId: 9, start: at + 42, minutes: 15, serverInfo: { timezone: "UTC" } });
  assert.deepEqual(r, { url: "http://h/timeshift/u/p/15/2026-01-15:12-30/9.ts", skipSecs: 42 });
});

test("mergeArchiveHistory keeps only older programmes inside the window", () => {
  const now = at * 1000, h = 3600_000;
  const p = (a, b) => ({ start: now + a * h, stop: now + b * h });
  const next = new Map([["a", [p(-2, -1), p(-1, 1)]], ["b", [p(-1, 1)]]]);
  const prev = new Map([["a", [p(-30, -29), p(-5, -4), p(-3, -2), p(-2, -1)]], ["b", [p(-5, -4)]]]);
  c.mergeArchiveHistory(next, prev, new Map([["a", 1]]), now);
  assert.deepEqual(next.get("a"), [p(-5, -4), p(-3, -2), p(-2, -1), p(-1, 1)]);
  assert.equal(next.get("b").length, 1);
});

test("both catch-up routes apply the parental play gate", () => {
  const server = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "server.js"), "utf8");
  const routes = server.split('app.get("/api/catchup/').slice(1);
  assert.equal(routes.length, 2);
  for (const r of routes) assert.match(r.slice(0, 700), /kidPlayAllowed\(req, "live", req\.params\.id\)/);
});
