"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../lib/recordings");
const GB = R.GB;
const S = R.normalizeSettings({}, {});

test("settings: defaults, floor never below the minimum, env defaults", () => {
  assert.equal(S.floorGb, 15);
  assert.equal(S.maxMinutes, 240);
  assert.equal(S.autoDeleteDays, 0);
  assert.equal(R.normalizeSettings({ floorGb: 1 }, {}).floorGb, 15, "below the minimum falls back to the default");
  assert.equal(R.normalizeSettings({ floorGb: 8 }, {}).floorGb, 8);
  assert.equal(R.normalizeSettings({}, { floorGb: "20", maxMinutes: "90" }).floorGb, 20);
  assert.equal(R.normalizeSettings({ maxMinutes: "abc" }, { maxMinutes: "90" }).maxMinutes, 90);
  assert.equal(R.normalizeSettings({ autoDeleteDays: 30 }, {}).autoDeleteDays, 30);
});

test("canCreate: free-space floor, quota and active count", () => {
  assert.equal(R.canCreate({ freeBytes: 45 * GB, settings: S }).ok, true);
  assert.equal(R.canCreate({ freeBytes: 15.5 * GB, settings: S }).error, "disk_low");
  assert.equal(R.canCreate({ freeBytes: 45 * GB, usedBytes: 25 * GB, settings: S }).error, "quota");
  assert.equal(R.canCreate({ freeBytes: 45 * GB, settings: S, activeCount: R.MAX_ACTIVE }).error, "too_many");
});

test("stopReason: floor, size, quota, length, programme end", () => {
  const now = 1_000_000_000_000;
  const rec = { startedAt: now - 60e3, bytes: 1 * GB, stop_ts: Math.floor(now / 1000) + 3600 };
  assert.equal(R.stopReason(rec, { now, freeBytes: 40 * GB, settings: S }), null);
  assert.equal(R.stopReason(rec, { now, freeBytes: 14.9 * GB, settings: S }).reason, "disk");
  assert.equal(R.stopReason({ ...rec, bytes: 10 * GB }, { now, freeBytes: 40 * GB, settings: S }).reason, "size");
  assert.equal(R.stopReason(rec, { now, freeBytes: 40 * GB, usedBytes: 25 * GB, settings: S }).reason, "quota");
  const long = { startedAt: now - 241 * 60e3, bytes: 1, stop_ts: Math.floor(now / 1000) + 9999 };
  assert.equal(R.stopReason(long, { now, freeBytes: 40 * GB, settings: S }).reason, "length");
  const over = { startedAt: now - 3 * 3600e3, bytes: 1, stop_ts: Math.floor(now / 1000) - 600 };
  assert.equal(R.stopReason(over, { now, freeBytes: 40 * GB, settings: S }).reason, "end");
  assert.equal(R.stopReason({ ...rec, stop_ts: Math.floor(now / 1000) - 100 }, { now, freeBytes: 40 * GB, settings: S }), null, "inside the post pad");
});

test("decideSource: a viewer on the channel feeds it; nobody else never gets a second connection", () => {
  const now = 1_000_000_000_000;
  const base = { now, rec: { state: "waiting", createdAt: now }, settings: S, viewerOnChannel: false, otherViewer: false, graceOver: true, slotFree: true };
  assert.deepEqual(R.decideSource({ ...base, viewerOnChannel: true }), { source: "viewer", wait: null });
  // Viewer on the channel wins even while the grace is running and a download holds the slot.
  assert.equal(R.decideSource({ ...base, viewerOnChannel: true, graceOver: false, slotFree: false }).source, "viewer");
  assert.deepEqual(R.decideSource({ ...base, otherViewer: true }), { source: null, wait: "viewer" });
  assert.deepEqual(R.decideSource({ ...base, graceOver: false }), { source: null, wait: "grace" });
  assert.deepEqual(R.decideSource({ ...base, slotFree: false }), { source: null, wait: "queue" });
  assert.deepEqual(R.decideSource(base), { source: "server", wait: null });
  // A future scheduled recording does nothing yet.
  const sched = { ...base, rec: { state: "scheduled", start_ts: Math.floor(now / 1000) + 3600, createdAt: now } };
  assert.deepEqual(R.decideSource(sched), { source: null, wait: "start" });
  assert.equal(R.decideSource({ ...sched, now: now + 3600e3 - 30e3 }).source, "server", "starts a minute before");
});

test("missed: only by the programme's end", () => {
  const now = 1_000_000_000_000;
  assert.equal(R.missed({ stop_ts: Math.floor(now / 1000) - 600 }, now, S), true);
  assert.equal(R.missed({ stop_ts: Math.floor(now / 1000) - 60 }, now, S), false);
  assert.equal(R.missed({ stop_ts: Math.floor(now / 1000) - 600, startedAt: now - 1 }, now, S), false);
  assert.equal(R.missed({}, now, S), false);
});

test("file names: safe, dated, unique", () => {
  const rec = { title: "India v Australia: 2nd T20I", channel: "Star Sports 1", startedAt: Date.UTC(2026, 11, 6, 2, 30) };
  const base = R.baseName(rec, "America/New_York");
  assert.equal(base, "India v Australia 2nd T20I - Star Sports 1 - 2026-12-05 2130");
  assert.ok(!/[\/\\:*?"<>|]/.test(R.baseName({ ...rec, title: "a/b\\c:d*e?f\"g<h>i|j" })));
  assert.equal(R.baseName({ title: "..", startedAt: 0 }, "UTC").startsWith("Recording"), true);
  assert.equal(R.uniqueName("X", () => false), "X.ts");
  assert.equal(R.uniqueName("X", (n) => n === "X.ts" || n === "X (2).ts"), "X (3).ts");
});

test("segments: key ignores the query, seen set is bounded, TS sniffing", () => {
  assert.equal(R.segmentKey("http://h/hlsr/a/b/c/12/seg1.ts?token=x"), R.segmentKey("http://h/hlsr/a/b/c/12/seg1.ts?token=y"));
  assert.notEqual(R.segmentKey("http://h/seg1.ts"), R.segmentKey("http://h/seg2.ts"));
  const seen = R.createSeen(3);
  for (const k of ["a", "b", "c", "d"]) seen.add(k);
  assert.equal(seen.has("a"), false);
  assert.equal(seen.has("d"), true);
  const ts = Buffer.alloc(376); ts[0] = 0x47; ts[188] = 0x47;
  assert.equal(R.looksLikeTs(ts), true);
  assert.equal(R.looksLikeTs(Buffer.from("<html>not video</html>".padEnd(400))), false);
  assert.equal(R.looksLikeTs(Buffer.alloc(10)), false);
});

test("auto delete: 0 keeps everything; otherwise finished ones past the age", () => {
  const now = 10 * 86400e3;
  const recs = [{ id: 1, state: "done", finishedAt: 1 * 86400e3 }, { id: 2, state: "done", finishedAt: 9 * 86400e3 }, { id: 3, state: "recording", finishedAt: null }];
  assert.deepEqual(R.autoDeleteDue(recs, 0, now), []);
  assert.deepEqual(R.autoDeleteDue(recs, 5, now).map((r) => r.id), [1]);
});

test("project: progress and playable only once indexed", () => {
  const now = 1_000_000_000_000;
  const rec = { id: "a", title: "T", channel: "C", stream_id: 5, state: "recording", source: "viewer", start_ts: Math.floor(now / 1000) - 600, stop_ts: Math.floor(now / 1000) + 600, createdAt: now - 1000, bytes: 5, recordedMs: 61_000 };
  const p = R.project(rec, { now });
  assert.equal(p.pct, 50);
  assert.equal(p.source, "viewer");
  assert.equal(p.duration_sec, 61);
  assert.equal(p.playable, false);
  const done = R.project({ ...rec, state: "done" }, { diskId: 77, now });
  assert.equal(done.playable, true);
  assert.equal(done.disk_id, 77);
  assert.equal(done.source, null);
});

test("server wiring: recorder is a background owner, yields to viewers, tees the proxy, stays off the viewer count", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
  const sched = require("../lib/disk-download-schedule");
  assert.equal(sched.isBackgroundOwner("record:abc"), true);
  assert.equal(sched.isYieldingOwner("record:abc"), true);
  assert.equal(sched.isDiskDownloadOwner("record:abc"), false);
  // /api/streams: not a viewer
  assert.match(src, /background: diskDlSchedule\.isYieldingOwner\(owner\)/);
  // a play request and panel work preempt it like a download
  assert.match(src, /if \(!diskDlSchedule\.isYieldingOwner\(k\) \|\| v\.displaced\) continue;/);
  assert.match(src, /if \(!diskDlSchedule\.isYieldingOwner\(k\)\) continue;\n    present\+\+;/);
  // the proxy copies only whole, unranged 200 segments of the viewer's live channel
  assert.match(src, /recTees\.size && upstream\.status === 200 && !req\.headers\.range/);
  // the recorder's own fetch opens a connection only through the shared gate (viewers, grace, panel claim)
  assert.match(src, /const recFetchGate = /);
  assert.match(src, /slotFree: gate\.holder !== "background"/);
  // creation is gated: owner account, adult profile, disk configured
  assert.match(src, /!isKidProfile\(profileId\) && !!recRoot\(\)/);
  assert.match(src, /if \(!kidLiveOk\(gate, s\)\) return res\.status\(403\)/);
});

test("file names stay under 255 bytes for long non-Latin titles", () => {
  const rec = { title: "क".repeat(200), channel: "த".repeat(200), startedAt: 0 };
  assert.ok(Buffer.byteLength(R.baseName(rec, "UTC") + ".mp4") < 250);
});
