const test = require("node:test");
const assert = require("node:assert/strict");
const ww = require("../lib/watching-with");

const viewer = (likes, picks = []) => ({ taste: ww.tasteOf(likes), picks: new Set(picks) });
const film = (id, genre, rating = 7) => ({ id, genres: [genre], lang: "en", rating, votes: 1000 });

test("suits everyone: a film one viewer dislikes ranks below one both like a little", () => {
  const a = viewer([{ genres: ["Horror"], weight: 3 }, { genres: ["Comedy"], weight: 1 }]);
  const b = viewer([{ genres: ["Horror"], weight: -3 }, { genres: ["Comedy"], weight: 1 }]);
  assert.ok(ww.groupScore(film(1, "Comedy"), [a, b]) > ww.groupScore(film(2, "Horror"), [a, b]));
});
