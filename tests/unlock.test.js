const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const u = require("../lib/unlock");

const mk = () => { let t = 1_000_000; const r = u.createUnlockRequests({ now: () => t }); return { r, tick: (ms) => { t += ms; } }; };
const ask = (r, userId = "u1") => r.create({ userId, profileId: "p1", name: "Den TV" });

test("only the creator's secret claims a grant, once", () => {
  const { r } = mk();
  const q = ask(r);
  assert.equal(r.claim("u1", q.requestId, "nope"), null);
  assert.equal(r.claim("u2", q.requestId, q.pollSecret), null);
  assert.equal(r.claim("u1", q.requestId, q.pollSecret).grant, null);
  r.approve(r.open("u1", q.requestId), { pinOwner: "p1", v: "a" });
  assert.equal(r.open("u1", q.requestId), null, "no second approval");
  assert.deepEqual(r.list("u1"), []);
  assert.deepEqual(r.claim("u1", q.requestId, q.pollSecret).grant, { pinOwner: "p1", v: "a" });
  assert.equal(r.claim("u1", q.requestId, q.pollSecret), null);
});

test("requests expire, and an approval just before expiry still reaches the TV", () => {
  const { r, tick } = mk();
  const a = ask(r), b = ask(r);
  tick(u.TTL_MS - 1);
  r.approve(r.open("u1", b.requestId), { pinOwner: "p1", v: "a" });
  tick(1000);
  assert.equal(r.open("u1", a.requestId), null);
  assert.ok(r.claim("u1", b.requestId, b.pollSecret).grant);
});

test("codes do not repeat within the hold, and creation is capped", () => {
  const { r, tick } = mk();
  const codes = new Set();
  for (let i = 0; i < u.MAX_PER_WINDOW; i++) {
    const q = ask(r);
    codes.add(q.code);
    assert.match(q.code, /^[A-Z]{4}$/);
    r.cancel("u1", q.requestId, q.pollSecret);
  }
  assert.equal(codes.size, u.MAX_PER_WINDOW);
  assert.equal(ask(r), null);
  assert.ok(ask(r, "u2"));
  tick(11 * 60_000);
  for (let i = 0; i < u.MAX_LIVE; i++) assert.ok(ask(r));
  assert.equal(ask(r), null);
});

test("a name cannot quote another request's code or hide characters", () => {
  const { r } = mk();
  const tv = ask(r);
  const spaced = tv.code.toLowerCase().split("").join(" ");
  for (const name of [`Den TV ${tv.code}`, `Den ${spaced}`]) {
    const q = r.create({ userId: "u1", profileId: "p1", name });
    assert.equal(r.open("u1", q.requestId).name, "TV");
  }
  const q = r.create({ userId: "u1", profileId: "p1", name: "Den\u202e \u0422V" });
  assert.equal(r.open("u1", q.requestId).name, "Den V");
});

test("a fingerprint key approves only what it signed, and dies with its PIN", () => {
  const keys = u.createApprovalKeys({ state: {} });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
  assert.equal(keys.add({ userId: "u1", pinOwner: "p1", v: "a", publicKey: rsa }), null);
  assert.equal(keys.add({ userId: "u1", pinOwner: "p1", v: "a", publicKey: "junk" }), null);
  const id = keys.add({ userId: "u1", pinOwner: "p1", v: "a", publicKey: spki, name: "Phone" });
  const sig = crypto.sign("sha256", Buffer.from(u.approvalMessage("req1", "p1")), privateKey).toString("base64");
  const e = keys.get("u1", id);
  assert.equal(keys.get("u2", id), null);
  assert.equal(keys.get("u1", "__proto__"), null);
  assert.ok(keys.verify(e, "req1", "p1", sig));
  assert.ok(!keys.verify(e, "req2", "p1", sig));
  assert.ok(!keys.verify(e, "req1", "p2", sig));
  keys.removeForOwner("p1");
  assert.equal(keys.get("u1", id), null);
});

const pair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"), sign: (m) => crypto.sign("sha256", Buffer.from(m), privateKey).toString("base64") };
};

test("profile challenges: one use, bound to login, session, key and profile, expiring, capped", () => {
  let t = 1_000_000;
  const c = u.createProfileChallenges({ now: () => t });
  const who = { userId: "u1", keyId: "k1", profileId: "p1" };
  const make = () => c.create({ ...who, sessions: ["s1", "s1b"] }).challenge;
  const take = (ch, over = {}) => c.take(ch, { ...who, session: "s1", ...over });
  let ch = make();
  assert.equal(take(ch, { userId: "u2" }), false);
  assert.equal(take(ch, { session: "s2" }), false);
  assert.equal(take(ch), true, "another login or session does not use it up");
  assert.equal(take(ch), false, "single use");
  ch = make();
  assert.equal(take(ch, { profileId: "p2" }), false);
  assert.equal(take(ch), false);
  ch = make();
  assert.equal(take(ch, { keyId: "k2" }), false);
  assert.equal(take(make(), { session: "s1b" }), true);
  const first = make(), second = make();
  assert.equal(take(first), false, "a newer one replaces it");
  assert.equal(take(second), true);
  ch = make();
  t += u.CHALLENGE_TTL_MS;
  assert.equal(take(ch), false);
  t += u.CHALLENGE_WINDOW_MS;
  for (let i = 0; i < u.MAX_CHALLENGES; i++) assert.ok(make());
  assert.ok(c.create({ ...who, sessions: ["s1"] }).retryAfter > 0);
  assert.ok(c.create({ ...who, userId: "u2", sessions: ["s1"] }).challenge);
});

test("profile keys and TV keys never stand in for each other", () => {
  const keys = u.createApprovalKeys({ state: {} });
  const a = pair(), b = pair();
  const tv = keys.add({ userId: "u1", pinOwner: "p1", v: "a", publicKey: a.pub });
  const prof = keys.add({ userId: "u1", pinOwner: "p1", v: "a", publicKey: b.pub, profileId: "p3" });
  assert.equal(keys.get("u1", prof), null);
  assert.equal(keys.get("u1", tv, "profile"), null);
  assert.equal(keys.get("u2", prof, "profile"), null);
  const e = keys.get("u1", prof, "profile");
  assert.ok(keys.verifyProfile(e, "c", prof, b.sign(u.profileMessage("c", "p3", prof))));
  assert.equal(keys.verifyProfile(e, "d", prof, b.sign(u.profileMessage("c", "p3", prof))), false);
  assert.equal(keys.verifyProfile(e, "c", prof, a.sign(u.profileMessage("c", "p3", prof))), false);
  assert.equal(keys.verifyProfile(e, "c", prof, b.sign(u.approvalMessage("c", "p3"))), false);
  assert.deepEqual(keys.list("u1").map((k) => [k.use, k.profileId]), [["tv", "p1"], ["profile", "p3"]]);
  // The opened profile's own PIN changing drops it, like the authorising PIN.
  keys.removeForOwner("p3");
  assert.equal(keys.get("u1", prof, "profile"), null);
  assert.ok(keys.get("u1", tv));
});
