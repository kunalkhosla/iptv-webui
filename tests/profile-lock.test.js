const test = require("node:test");
const assert = require("node:assert");
const { createProfileLock, validPin } = require("../lib/profile-lock");

const mk = () => { let t = 1_000_000; const lock = createProfileLock({ now: () => t }); return { lock, tick: (ms) => { t += ms; } }; };
const who = { userId: "u1", profileId: "p1", pinOwner: "p1", v: "a" };

test("a PIN is exactly four digits", () => {
  assert.ok(validPin("0042"));
  for (const v of ["123", "12345", "12a4", 1234, null, ["1234"]]) assert.ok(!validPin(v));
});

test("an unlock lapses after 30 idle minutes and cannot be revived", () => {
  const { lock, tick } = mk();
  const t = lock.issue(who);
  tick(29 * 60_000);
  assert.equal(lock.read(t).profileId, "p1");
  tick(2 * 60_000);
  assert.equal(lock.read(t), null);
  assert.equal(lock.touch(t), false);
});

test("playing keeps it alive; revoke ends it; tokens are not stored in clear", () => {
  const { lock, tick } = mk();
  const t = lock.issue(who);
  for (let i = 0; i < 100; i++) { tick(60_000); assert.ok(lock.touch(t)); }
  assert.ok(!JSON.stringify(lock.state).includes(t));
  lock.revoke(t);
  assert.equal(lock.read(t), null);
});

test("wrong tries back off, doubling up to an hour", () => {
  const { lock, tick } = mk();
  const waits = [];
  for (let i = 0; i < 12; i++) { waits.push(lock.fail("k")); tick(waits[i]); }
  assert.deepEqual(waits.slice(0, 7), [0, 0, 0, 0, 60_000, 120_000, 240_000]);
  assert.equal(waits[11], 60 * 60_000);
  lock.succeed("k");
  assert.equal(lock.fail("k"), 0);
});
