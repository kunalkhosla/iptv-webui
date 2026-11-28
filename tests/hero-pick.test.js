const test = require("node:test");
const assert = require("node:assert/strict");
const { looksLikeRelease, confidentMatch, heroEligible, logoTier, rankByLogo } = require("../lib/hero-pick");

test("episode / release / upload names are not hero material", () => {
  for (const n of [
    "Indian Idol 12.S12E01", "AEW.Dynamite.2020.09.09", "Show S01 E05", "Kumkum Bhagya Ep 1234", "Anupamaa Episode 845",
    "Dil Da Bazar (Full Drama) - Iftikhar Thakur, Nasir Chinyoti & Zafri Khan - Best Pakistani Comedy",
    "BURGER FAMILY (Full Drama) - Naseem Vicky, Tariq Teddy - Comedy Stage Drama - Tip Top Stage Dramas",
    "WWE Raw 2024-03-11", "Dhola Chadi Naa (2021 Full) - Iftikhar Thakur, Zafri Khan, Khushboo, Amanat Chan, Tariq Teddy",
    "SOHNI MANMOHNI - 2017 IFTIKHAR TAKHUR, ZAFRI KHAN & SAIMA KHAN - FULL BRAND NEW DRAMA", "Taylor Swift | The Eras Tour (2023)", "No.Mans.Land.2024", "", "   ",
  ]) assert.equal(looksLikeRelease(n), true, n);
});
test("ordinary titles pass the name check", () => {
  for (const n of [
    "Jolly LLB (2013)", "Gremlins: Secrets of the Mogwai", "Star Wars Episode 4 A New Hope (1977)", "S.W.A.T.",
    "Mr. & Mrs. Smith (2005)", "10x10 (2018)", "Rebel Moon - Part: Chalice of Blood - 2024", "1917 (2019)",
    "Mano Aur Mani Ki Love Story (2024)", "Hostellers (2026) (Punjabi)",
    "Harry Potter and the Deathly Hallows - Part 2 - 2011", "Mission: Impossible - Dead Reckoning - Part One (2023)",
    "Spider-Man: Across the Spider-Verse - 2023 - Animation", "Jurassic World - Fallen Kingdom - 2018 - Hindi Dubbed",
    "Oppenheimer (2023) (Full HD)", "Pathaan (FULL HD)", "LSD - Love, Scandal and Doctors", "Hunter - Tootega Nahi, Todega (Hindi)", "JSK - Janaki V vs State of Kerala (2025) (Hindi, Kannada)",
    "L.A. Confidential (1997)", "E.T. the Extra-Terrestrial", "Se7en (1995)",
  ]) assert.equal(looksLikeRelease(n), false, n);
});

const T = (o) => ({ source: "tmdb", tmdb_id: 1, backdrop_path: "/b.jpg", ...o });
test("confident match needs tmdb source, id, backdrop and a title overlap", () => {
  assert.equal(confidentMatch("Jolly LLB (2013)", T({ tmdb_title: "Jolly LLB" })), true);
  assert.equal(confidentMatch("Culpa Mia (2023)(4K)", T({ tmdb_title: "My Fault", original_title: "Culpa mía" })), true);
  assert.equal(confidentMatch("Spiderman (2002)", T({ tmdb_title: "Spider-Man" })), true);
  // wrong / lenient matches seen on prod
  assert.equal(confidentMatch("Mozart: Rise of a Genius", T({ tmdb_title: "Ambili" })), false);
  assert.equal(confidentMatch("Goblin", T({ tmdb_title: "Guardian: The Lonely and Great God" })), false);
  assert.equal(confidentMatch("Goblin", T({ tmdb_title: "Guardian: The Lonely and Great God", alternative_titles: ["Goblin"] })), true);
  assert.equal(confidentMatch("Jolly LLB", T({ tmdb_title: "Jolly LLB", backdrop_path: null })), false);
  assert.equal(confidentMatch("Jolly LLB", { source: "no-match" }), false);
  assert.equal(confidentMatch("Jolly LLB", undefined), false);
  // one shared number / common word is not enough
  assert.equal(confidentMatch("Jolly LLB 2", T({ tmdb_title: "Housefull 2" })), false);
  assert.equal(confidentMatch("Love Story", T({ tmdb_title: "Love Actually" })), false);
  assert.equal(confidentMatch("Kabir Singh", T({ tmdb_title: "Singh Is Kinng" })), false);
  assert.equal(confidentMatch("Jolly LLB 2 (2017)", T({ tmdb_title: "Jolly LLB 2" })), true);
  assert.equal(confidentMatch("Mission Impossible Dead Reckoning", T({ tmdb_title: "Mission: Impossible - Dead Reckoning Part One" })), true);
  assert.equal(confidentMatch("1917 (2019)", T({ tmdb_title: "1917" })), true);
  // installment numbers must agree; release years and dub tags don't count
  assert.equal(confidentMatch("Toy Story 4 (2019)", T({ tmdb_title: "Toy Story 3" })), false);
  assert.equal(confidentMatch("Iron Man 2", T({ tmdb_title: "Iron Man 3" })), false);
  assert.equal(confidentMatch("Toy Story 4 (2019)", T({ tmdb_title: "Toy Story 4" })), true);
  assert.equal(confidentMatch("Jawan - Hindi Dubbed", T({ tmdb_title: "Jawan" })), true);
  assert.equal(confidentMatch("Animal - 2023 - Hindi", T({ tmdb_title: "Animal" })), true);
  for (const [n, tt] of [["Jailer (2023) - 5.1", "Jailer"], ["Jailer 1080p DD5.1", "Jailer"], ["Avatar 3D", "Avatar"],
    ["Andor (2022) S02", "Andor"], ["The Boys Season 4", "The Boys"], ["Dune Part 2", "Dune: Part Two"], ["Rocky 2", "Rocky II"],
    ["EN: Up (2009)", "Up"], ["EN: Dune (2021)", "Dune"], ["|EN| Dune", "Dune"], ["4K - Heat (1995)", "Heat"]]) {
    assert.equal(confidentMatch(n, T({ tmdb_title: tt })), true, n);
  }
  assert.equal(looksLikeRelease("|EN| Dune"), false);
  for (const [n, tt] of [["RRR - Hindi", "RRR"], ["PK - Hindi", "PK"], ["2012 - Hindi", "2012"],
    ["300 - Hindi Dubbed", "300"], ["Dune 7.1.4 Atmos", "Dune"], ["F1 - The Movie", "F1"], ["Up - The Movie", "Up"]]) assert.equal(confidentMatch(n, T({ tmdb_title: tt })), true, n);
  assert.equal(confidentMatch("Toy Story 4", T({ tmdb_title: "Toy Story" })), false);
  assert.equal(confidentMatch("Iron Man 3", T({ tmdb_title: "Iron Man" })), false);
  assert.equal(confidentMatch("2012 - Hindi", T({ tmdb_title: "1917" })), false);
  for (const [n, tt] of [["300", "300: Rise of an Empire"], ["300 - Hindi Dubbed", "300: Rise of an Empire"],
    ["Scary Movie", "Scary Stories to Tell in the Dark"], ["Bee Movie", "Bee Season"]]) {
    assert.equal(confidentMatch(n, T({ tmdb_title: tt })), false, n);
  }
  for (const [n, tt] of [["Ocean's 11", "Ocean's Eleven"], ["Dune H.264", "Dune"], ["Dune DDP5.1", "Dune"], ["Dune DTS-HD MA 7.1", "Dune"],
    ["Dune UHD 10bit", "Dune"], ["Bee Movie", "Bee Movie"], ["Jawan - Hindi Movie", "Jawan"], ["Ma", "Ma"],
    ["Twelve Monkeys", "12 Monkeys"], ["Ocean's Thirteen", "Ocean's 13"], ["Rogue One", "Rogue One: A Star Wars Story"],
    ["Ma Rainey's Black Bottom", "Ma Rainey's Black Bottom"], ["Dune DTS-HD.MA.5.1", "Dune"], ["Dune DTS-MA", "Dune"], ["II", "II"]]) assert.equal(confidentMatch(n, T({ tmdb_title: tt })), true, n);
  assert.equal(confidentMatch("Rocky 3", T({ tmdb_title: "Rocky II" })), false);
  // non-Latin scripts: compared, not waved through
  assert.equal(confidentMatch("விக்ரம்", T({ tmdb_title: "Ambili" })), false);
  assert.equal(confidentMatch("விக்ரம்", T({ tmdb_title: "Vikram", original_title: "விக்ரம்" })), true);
  assert.equal(confidentMatch("Jolly LLB", T({ tmdb_title: "Jolly LLB", tmdb_id: null })), false);
});
test("heroEligible combines both", () => {
  assert.equal(heroEligible({ name: "Jolly LLB (2013)" }, T({ tmdb_title: "Jolly LLB" })), true);
  assert.equal(heroEligible({ name: "Jolly.LLB.2013.09.20" }, T({ tmdb_title: "Jolly LLB" })), false);
  assert.equal(heroEligible(null, T({ tmdb_title: "x" })), false);
});
test("logo tiers and stable rank", () => {
  assert.equal(logoTier(T({ logo: "/a.png" })), 0);
  assert.equal(logoTier(T({})), 0);
  assert.equal(logoTier(T({ logo: null })), 1);
  assert.equal(logoTier(undefined), 0);
  // old en,null-only "none" for a non-English title: can still get one
  assert.equal(logoTier(T({ logo: null, original_language: "hi" })), 0);
  assert.equal(logoTier(T({ logo: null, original_language: "hi", logo_orig: true })), 1);
  const items = ["a:none", "b:yes", "c:unk", "d:none", "e:yes"];
  const tier = (x) => (x.endsWith(":none") ? 1 : 0);
  assert.deepEqual(rankByLogo(items, tier), ["b:yes", "c:unk", "e:yes", "a:none", "d:none"]);
});
test("eligibility memo: reused for the same entry + name, recomputed when either changes", () => {
  const { createEligibilityMemo } = require("../lib/hero-pick");
  const f = createEligibilityMemo(2);
  const t1 = T({ tmdb_title: "Jolly LLB" });
  assert.equal(f("movie:1", { name: "Jolly LLB" }, t1), true);
  assert.equal(f("movie:1", { name: "Jolly LLB" }, t1), true);
  assert.equal(f("movie:1", { name: "Jolly.LLB.2013.09.20" }, t1), false);
  assert.equal(f("movie:1", { name: "Jolly LLB" }, T({ tmdb_title: "Ambili" })), false);
  assert.equal(f("movie:2", { name: "Jolly LLB" }, undefined), false);
  assert.equal(f("movie:3", { name: "Jolly LLB" }, t1), true); // past max: cleared, still correct
});
