const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeName, buildPersonIndex, matchPeople, editDistance, tokenQuality, personTitles, visiblePeople } = require("../lib/person-search");

// n titles featuring `name` (ids offset so people never share titles by accident).
let nextId = 1;
function titles(name, n, extra = {}) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ mode: "movie", id: nextId++, t: { cast: [{ name, profile_path: "/p.jpg" }], ...extra } });
  return out;
}
const idx = buildPersonIndex([
  ...titles("Sandra Bullock", 50),
  ...titles("Maddison Bullock", 12),
  ...titles("Peter Bull", 4),
  ...titles("Tom Hanks", 120),
  ...titles("Tom Hanson", 4),
  ...titles("Tom Cruise", 100),
  ...titles("Will Smith", 80),
  ...titles("Kevin Smith", 45),
  ...titles("Ranveer Singh", 60),
  ...titles("Ranveer Brar", 10),
  ...titles("Ranvir Shorey", 70),
  ...titles("Anita Devgan", 40),
  ...titles("Ajay Devgn", 160),
  ...titles("Penélope Cruz", 30),
  ...titles("Lori Mattix", 3),
  ...titles("Jack Ryan", 2),
  ...titles("Harry Porter", 3),
  { mode: "series", id: 9001, t: { cast: [], directors: ["Christopher Nolan"] } },
  { mode: "movie", id: 9002, t: { source: "no-match", cast: [{ name: "Ghost Person" }] } },
]);
const top = (q) => matchPeople(idx, q)[0];
const names = (q) => matchPeople(idx, q).map((m) => m.person.name);

test("normalizeName folds case, accents and punctuation", () => {
  assert.equal(normalizeName("Penélope  Cruz"), "penelope cruz");
  assert.equal(normalizeName("Robert Downey Jr."), "robert downey jr");
});

test("editDistance counts transpositions and bails past max", () => {
  assert.equal(editDistance("bullock", "bulock", 1), 1);
  assert.equal(editDistance("hnaks", "hanks", 1), 1);
  assert.equal(editDistance("abc", "xyzw", 1), 2);
});

test("tokenQuality: exact > prefix > typo; short non-final prefixes don't count", () => {
  assert.equal(tokenQuality("bullock", "bullock", true), 3);
  assert.equal(tokenQuality("bull", "bullock", true), 2);
  assert.equal(tokenQuality("bulock", "bullock", true), 1.5);
  assert.equal(tokenQuality("sa", "sandra", false), 0);
  assert.equal(tokenQuality("h", "hanks", true), 2);
});

test("index: one record per person with their titles; directors count; no-match skipped", () => {
  const sb = idx.people.find((p) => p.name === "Sandra Bullock");
  assert.equal(sb.refs.length, 50);
  assert.ok(personTitles(idx, sb).every((t) => t.mode === "movie" && Number.isInteger(t.id)));
  assert.equal(sb.profile, "/p.jpg");
  assert.ok(idx.people.find((p) => p.name === "Christopher Nolan"));
  assert.ok(!idx.people.find((p) => p.name === "Ghost Person"));
});

test("partial, full and misspelt names find the person and are strong", () => {
  for (const q of ["Sandra bull", "sandra bullock", "SANDRA BULLOCK", "sandra bulock", "sandra bullok"]) {
    const m = top(q);
    assert.equal(m?.person.name, "Sandra Bullock", q);
    assert.equal(m.strong, true, q);
  }
  assert.equal(top("tom han").person.name, "Tom Hanks"); // most titles among the "tom han*" people
  assert.equal(top("tom han").strong, true);
  assert.equal(top("tom hanks").person.name, "Tom Hanks");
  assert.equal(top("hanks tom").person.name, "Tom Hanks"); // order-free
  assert.equal(top("penelope cruz").person.name, "Penélope Cruz");
  assert.equal(top("ajay devgan").person.name, "Ajay Devgn");
});

test("a short trailing fragment lists people but does not fold", () => {
  const m = top("tom h");
  assert.equal(m.person.name, "Tom Hanks");
  assert.equal(m.strong, false);
});

test("single word: a dominant exact name folds; shared or fragmentary words don't", () => {
  assert.equal(top("bullock").person.name, "Sandra Bullock");
  assert.equal(top("bullock").strong, true);
  assert.equal(top("ranveer").person.name, "Ranveer Singh"); // Ranvir (a near miss) weighs a third
  assert.equal(top("ranveer").strong, true);
  assert.equal(top("smith").strong, false); // Will vs Kevin
  assert.equal(top("tom").strong, false); // Hanks vs Cruise
  assert.equal(top("devgan").strong, false); // Anita Devgan, but Ajay Devgn has far more titles
  const bull = matchPeople(idx, "bull");
  assert.ok(bull.length && bull.every((m) => !m.strong)); // Peter Bull: too few titles
});

test("only the best match is ever strong", () => {
  for (const q of ["sandra bull", "bullock", "tom han"]) {
    assert.equal(matchPeople(idx, q).filter((m) => m.strong).length, 1, q);
  }
});

test("noise is not matched", () => {
  assert.deepEqual(names("blind side"), []);
  assert.deepEqual(names("bullet train"), []);
  assert.deepEqual(names("xy"), []); // too short
  assert.deepEqual(names("a b c d e"), []); // too many words
  assert.ok(!names("matrix").includes("Lori Mattix")); // lone misspelt word needs a well-known person
  assert.ok(names("bulock").includes("Sandra Bullock"));
  assert.deepEqual(matchPeople(null, "sandra"), []);
});

test("an obscure namesake of a title is listed but never strong", () => {
  assert.equal(top("jack ryan").person.name, "Jack Ryan");
  assert.equal(top("jack ryan").fullName, true);
  assert.equal(top("jack ryan").strong, false); // 2 titles
  assert.equal(top("harry potter").strong, false); // "Harry Porter": a misspelt word needs 10+ titles
});

test("repeat queries are served from the per-index cache", () => {
  assert.equal(matchPeople(idx, "sandra bull"), matchPeople(idx, "Sandra  Bull"));
});

test("visiblePeople keeps only people with a title the viewer may see", () => {
  // A kid-style gate: only Tom Hanks's first 3 titles are allowed.
  const hanks = idx.people.find((p) => p.name === "Tom Hanks");
  const allowed = new Set(personTitles(idx, hanks).slice(0, 3).map((t) => t.id));
  const matches = matchPeople(idx, "tom");
  const seen = visiblePeople(idx, matches, (t) => allowed.has(t.id));
  assert.deepEqual(seen.map((m) => m.person.name), ["Tom Hanks"]);
  assert.deepEqual(visiblePeople(idx, matches, () => false), []);
});

test("a title shared by cast and director counts once", () => {
  const i2 = buildPersonIndex([{ mode: "movie", id: 1, t: { tmdb_id: 7, cast: [{ name: "Clint Eastwood" }], directors: ["Clint Eastwood"] } }]);
  assert.equal(i2.people[0].refs.length, 1);
  assert.deepEqual(i2.titles[0], { mode: "movie", id: 1, tmdbId: 7 });
});
