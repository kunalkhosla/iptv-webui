const test = require("node:test");
const assert = require("node:assert/strict");
const mn = require("../lib/movie-night");

const viewer = (likes, picks = []) => ({ taste: mn.tasteOf(likes), picks: new Set(picks) });
const film = (id, genre, rating = 7) => ({ id, genres: [genre], lang: "en", rating, votes: 1000 });

test("suits everyone: a film one viewer dislikes ranks below one both like a little", () => {
  const a = viewer([{ genres: ["Horror"], weight: 3 }, { genres: ["Comedy"], weight: 1 }]);
  const b = viewer([{ genres: ["Horror"], weight: -3 }, { genres: ["Comedy"], weight: 1 }]);
  assert.ok(mn.groupScore(film(1, "Comedy"), [a, b]) > mn.groupScore(film(2, "Horror"), [a, b]));
});

test("three picks with different lead genres, then three others, then it wraps", () => {
  const pool = [film(1, "Comedy", 9), film(2, "Comedy", 8.9), film(3, "Drama"), film(4, "Action"), film(5, "Comedy"), film(6, "Drama")];
  const first = mn.pickThree({ candidates: pool, viewers: [viewer([])], rng: () => 0 });
  assert.deepEqual(first.picks.map((c) => c.genres[0]).sort(), ["Action", "Comedy", "Drama"]);
  const shown = new Set(first.picks.map((c) => String(c.id)));
  const second = mn.pickThree({ candidates: pool, viewers: [viewer([])], exclude: shown, rng: () => 0 });
  assert.equal(second.wrapped, false);
  assert.ok(second.picks.every((c) => !shown.has(String(c.id))));
  const third = mn.pickThree({ candidates: pool, viewers: [viewer([])], exclude: new Set(pool.map((c) => String(c.id))) });
  assert.equal(third.wrapped, true);
  assert.equal(third.picks.length, 3);
});
