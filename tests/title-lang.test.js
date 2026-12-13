"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeTitleLangFilter } = require("../lib/title-lang");
const si = require("../lib/search-intent");

const languageKeys = ["english", "hindi", "tamil", "bengali", "urdu"];
const aliases = { bengali: ["bangla"] };
// Panel names whose catalog (TMDB) title itself carries the language word.
const realTitle = new Map([["Bhooth Bangla (2026)", "bhooth bangla"], ["Bhooth Bangla (2026)(4K)", "bhooth bangla"], ["Bhooth Bangla (2026) (Hindi)", "bhooth bangla"],
  ["Bhooth Bangla (Bangla)", "bhooth bangla"], ["Krantijyoti Marathi Madhyam (2026) (Bangla)", "krantijyoti vidyalay tamil madhyam"]]);
const guard = (keys) => makeTitleLangFilter(new Set(keys), { languageKeys, aliases, wordInRealTitle: (n, w) => (realTitle.get(n) || "").split(" ").includes(w) });

test("a language word in the real title does not hide the title", () => {
  const g = guard(["english", "hindi", "urdu"]);
  for (const n of [...realTitle.keys()].slice(0, 3)) assert.ok(g(n), n);
  // Only that very word is exempt: the title carries tamil, the name says bangla.
  assert.ok(!g("Bhooth Bangla (Bangla)"));
  assert.ok(!g("Krantijyoti Marathi Madhyam (2026) (Bangla)"));
});

test("language markers still hide non-onboarded dubs and channels", () => {
  const g = guard(["english", "hindi"]);
  assert.ok(!g("Kohrra (Tamil)"));
  assert.ok(!g("BD: TV9Bangla Live Bangla"));
  assert.ok(!g("Jalsha Bangla Movies"));
  assert.ok(g("Kohrra (Hindi)"));
  assert.ok(g("Inception (2010)"));
});

test("onboarded language and empty onboarding pass everything", () => {
  assert.ok(guard(["bengali"])("Jalsha Bangla Movies"));
  assert.ok(guard([])("Kohrra (Tamil)"));
});

const CATALOG = ["Bhooth Bangla (2026)", "Bhoothnath", "The Dark Knight", "Avengers", "Welcome to the Jungle", "Courage Under Fire", "Sandra Bullock Story"];
const titles = si.titleIndex(() => CATALOG, () => "v");
const people = new Set(["akshay kumar", "sandra bullock"]);
const classify = (q) => si.classify(q, { titles, personNamed: (x) => people.has(x.toLowerCase()) }).descriptive;

test("title words in any order are a title, never a description", () => {
  assert.ok(!classify("bhooth bangla"));
  assert.ok(!classify("bangla bhooth"));
  assert.ok(!classify("jungle welcome to the"));
  assert.ok(!classify("dark knight"));
});

test("descriptions and people stay as before", () => {
  assert.ok(classify("courtroom drama"));
  assert.ok(classify("feel good comedy"));
  assert.ok(!classify("avengers"));
  assert.ok(!classify("sandra bullock"));
  assert.ok(!classify("the dark knight"));
});
