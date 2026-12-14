const test = require("node:test");
const assert = require("node:assert/strict");
const mv = require("../lib/multiview");
const sp = require("../lib/stream-preview");
const dds = require("../lib/disk-download-schedule");

const ACCT = "a1";
const now = 1_000_000;
const e = (o = {}) => ({ mode: "live", id: "1", accountKey: ACCT, since: now - 1000, lastSeen: now - 1000, displaced: false, killers: new Set(), ...o });
const TV = "ip:10.0.0.5:aaaaaaaa";
const PH = "ip:10.0.0.9:bbbbbbbb";

test("pane header: only 2 is a second pane", () => {
  assert.equal(mv.paneOf("2"), 2);
  assert.equal(mv.paneOf(["2"]), 2);
  for (const v of [undefined, "", "1", "3", "x", "-2", "20"]) assert.equal(mv.paneOf(v), 1, String(v));
});

test("owner keys: pane 2 is its own owner of the same device", () => {
  assert.equal(mv.ownerWithPane(TV, 1), TV);
  assert.equal(mv.ownerWithPane(TV, 2), `${TV}#p2`);
  assert.equal(mv.baseOf(`${TV}#p2`), TV);
  assert.ok(mv.sameDevice(TV, `${TV}#p2`));
  assert.ok(!mv.sameDevice(TV, PH));
  assert.ok(mv.isPaneOwner(`${TV}#p2`) && !mv.isPaneOwner(TV));
});

test("victim: the other pane of the same device is never displaced while someone else holds a slot", () => {
  // phone is the oldest; the TV's pane 1 is older than the phone? make pane 1 the oldest of all.
  const s = new Map([[TV, e({ since: 1 })], [PH, e({ since: 5 })]]);
  assert.equal(mv.pickVictim(s, { requester: `${TV}#p2`, accountKey: ACCT }), PH);
});

test("victim: with only its own pane left the oldest overall is used (cap 1 safety)", () => {
  const s = new Map([[TV, e({ since: 1 })]]);
  assert.equal(mv.pickVictim(s, { requester: `${TV}#p2`, accountKey: ACCT }), TV);
});

test("victim: a third stream displaces the oldest, previews and displaced entries never", () => {
  const s = new Map([
    [TV, e({ since: 10 })], [`${TV}#p2`, e({ since: 20 })],
    ["preview:x", e({ since: 1, preview: true })], ["ip:9.9.9.9:cc", e({ since: 2, displaced: true })],
  ]);
  assert.equal(mv.pickVictim(s, { requester: PH, accountKey: ACCT }), TV);
});

test("victim: a background transfer goes before a viewer, other accounts untouched", () => {
  const s = new Map([
    [TV, e({ since: 1 })], ["record:7", e({ since: 50 })], ["ip:1.1.1.1:dd", e({ since: 2, accountKey: "other" })],
  ]);
  assert.equal(mv.pickVictim(s, { requester: PH, accountKey: ACCT, isBackground: dds.isBackgroundOwner }), "record:7");
});

test("victim: nothing eligible -> null", () => {
  assert.equal(mv.pickVictim(new Map(), { requester: TV, accountKey: ACCT }), null);
});

const chk = (streams, o = {}) => mv.checkSecondPane(streams, { accountKey: ACCT, cap: 2, callerOwner: "s:cookie", callerIp: "10.0.0.5", now, freshMs: 30_000, isBackground: dds.isBackgroundOwner, ...o });

test("second pane: free house is fine; the TV's own first pane (by ip) is not a holder", () => {
  assert.equal(chk(new Map()).ok, true);
  assert.equal(chk(new Map([[TV, e()]])).ok, true);
});

test("second pane: cap 1 refuses with cap_one", () => {
  const r = chk(new Map(), { cap: 1 });
  assert.deepEqual([r.ok, r.reason], [false, "cap_one"]);
});

test("second pane: another device watching leaves no room -> full, with the holder", () => {
  const r = chk(new Map([[TV, e()], [PH, e({ id: "7" })]]));
  assert.equal(r.ok, false);
  assert.equal(r.reason, "full");
  assert.deepEqual(r.holders.map((h) => [h.owner, h.id]), [[PH, "7"]]);
});

test("second pane: stale, displaced, preview and background entries are not holders", () => {
  const s = new Map([
    [PH, e({ lastSeen: now - 60_000 })], ["ip:2.2.2.2:aa", e({ displaced: true })],
    ["preview:z", e({ preview: true })], ["disk-download:1", e()], ["record:3", e()],
  ]);
  assert.equal(chk(s).ok, true);
});

test("second pane: cap 3 fits one other device", () => {
  assert.equal(chk(new Map([[PH, e()]]), { cap: 3 }).ok, true);
  assert.equal(chk(new Map([[PH, e()], ["ip:3.3.3.3:cc", e()]]), { cap: 3 }).ok, false);
});

test("previews and background jobs are blocked while either pane is watching", () => {
  const GRACE = 180_000;
  const dec = (streams) => sp.decideAdmission({
    streams, signals: new Map(), requester: "ip:10.0.0.9:p", accountKey: ACCT, now, idleGraceMs: GRACE,
    isBackgroundOwner: dds.isBackgroundOwner, isDiskDownloadOwner: dds.isDiskDownloadOwner,
  });
  assert.equal(dec(new Map([[TV, e()]])).ok, false);
  assert.equal(dec(new Map([[`${TV}#p2`, e()]])).ok, false);
  assert.equal(dds.slotHolder(new Map([[TV, e()], [`${TV}#p2`, e()]]), "disk-download:1", ACCT), "viewer");
});

test("take-back: only this device's own displaced entry for that pane is cleared", () => {
  const s = new Map([
    [TV, e({ displaced: true })], [`${TV}#p2`, e({ displaced: true })], [PH, e({ displaced: true })],
    ["ip:10.0.0.5:cccccccc", e({ displaced: false })], ["ip:10.0.0.5:dddddddd", e({ displaced: true, accountKey: "other" })],
  ]);
  assert.equal(mv.clearOwnDisplaced(s, { callerIp: "10.0.0.5", pane: 1, accountKey: ACCT }), 1);
  assert.ok(!s.has(TV) && s.has(`${TV}#p2`) && s.has(PH) && s.has("ip:10.0.0.5:cccccccc") && s.has("ip:10.0.0.5:dddddddd"));
  assert.equal(mv.clearOwnDisplaced(s, { callerIp: "10.0.0.5", pane: 2, accountKey: ACCT }), 1);
  assert.equal(mv.clearOwnDisplaced(s, { callerIp: "", pane: 1, accountKey: ACCT }), 0);
});

test("stale sibling: the device's own idle pane stops holding a slot; a live one and other devices stay", () => {
  const s = new Map([
    [`${TV}#p2`, e({ lastSeen: now - 60_000 })], [PH, e({ lastSeen: now - 60_000 })], ["ip:10.0.0.5:cccccccc", e({ lastSeen: now - 60_000 })],
  ]);
  assert.equal(mv.dropStaleSiblings(s, TV, now, 45_000), 1);
  assert.ok(!s.has(`${TV}#p2`) && s.has(PH) && s.has("ip:10.0.0.5:cccccccc"));
  const live = new Map([[`${TV}#p2`, e({ lastSeen: now - 5_000 })]]);
  assert.equal(mv.dropStaleSiblings(live, TV, now, 45_000), 0);
  assert.equal(mv.dropStaleSiblings(new Map([[TV, e({ lastSeen: 0 })]]), TV, now, 45_000), 0); // never the requester's own entry
});

test("release: only this device's entries for that channel", () => {
  const s = new Map([
    [TV, e({ id: "220" })], [`${TV}#p2`, e({ id: "224" })], [PH, e({ id: "224" })], ["ip:10.0.0.5:zz", e({ id: "224", accountKey: "other" })],
  ]);
  assert.equal(mv.releaseOwn(s, { callerIp: "10.0.0.5", mode: "live", id: 224, accountKey: ACCT }), 1);
  assert.ok(s.has(TV) && !s.has(`${TV}#p2`) && s.has(PH) && s.has("ip:10.0.0.5:zz"));
  assert.equal(mv.releaseOwn(s, { callerIp: "", mode: "live", id: 220, accountKey: ACCT }), 0);
});
