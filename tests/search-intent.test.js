"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const si = require("../lib/search-intent");

const CATALOG = ["The Dark Knight", "Avengers", "Dark", "Crash Course", "Court Kacheri", "Cobra Kai", "Courage Under Fire",
  "Captains Courageous", "The Courier", "Scary Movie", "American Horror Story", "Family Guy", "Heist Society", "Space Jam",
  "Inception", "Gladiator", "Love Actually", "Sandra Bullock Story Of Sandy", "What We Do in the Shadows", "Bullock"];
const titles = si.titleIndex(() => CATALOG, () => "v1");
const people = new Set(["sandra bullock", "tom hanks", "tom cruise action", "bullock"]);
const personNamed = (q) => people.has(q.toLowerCase());
const yes = (q) => si.classify(q, { titles, personNamed }).descriptive;

test("descriptions are descriptive", () => {
  for (const q of ["courtroom drama", "feel good comedy", "movies like Inception", "heist", "slow burn thriller", "dark comedy about a funeral",
    "scary movies", "zombie apocalypse", "something funny", "post apocalyptic survival", "coming of age", "korean drama", "legal thriller",
    "what should we watch?", "a movie about a lawyer"]) {
    assert.ok(yes(q), q);
  }
});

test("titles and names stay plain search", () => {
  for (const q of ["The Dark Knight", "dark", "avengers", "sandra bullock", "tom hanks", "tom cruise action", "scary movie", "american horror story",
    "family guy", "space jam", "what we do in the shadows", "inception", "love actually", "gladiator", "thriller", "comedy",
    "a", "", "crash course", "court kacheri", "cour"]) {
    assert.ok(!yes(q), q);
  }
});

test("a descriptor inside a title in the catalog is still a title", () => {
  assert.ok(!yes("Scary Movie"));
  assert.ok(yes("scary movie night"));
});

test("long text is never classified", () => {
  assert.ok(!yes("courtroom drama ".repeat(20)));
});

test("a name with a genre, and a title being typed, stay plain", () => {
  const t = si.titleIndex(() => ["Action Jackson", "Horror Story", "The Heist Night"], () => "v");
  const pn = (q) => ["tom hanks"].includes(q.toLowerCase());
  const c = (q) => si.classify(q, { titles: t, personNamed: pn }).descriptive;
  assert.ok(!c("tom hanks comedy"));
  assert.ok(!c("action jack"));
  assert.ok(!c("horror sto"));
  assert.ok(!c("the heist night"));
  assert.ok(c("comedy about a heist"));
  const z = si.titleIndex(() => ["Zombieland", "Heist Night"], () => "z");
  assert.ok(!si.classify("zombie", { titles: z }).descriptive);
  assert.ok(si.classify("heist", { titles: z }).descriptive);
});
