const test = require("node:test");
const assert = require("node:assert/strict");
const top = require("../lib/top10");

const NOW = Date.parse("2026-12-04T12:00:00Z");
const D = 86400e3;
const state = (o) => ({ recents: { movie: [], series: [] }, watched: [], progress: {}, lastEpisode: {}, ...o });
const canon = (id) => (id === 99 ? null : id === 11 ? 1 : id);

test("tally ranks by viewers then recency, last 30 days only, copies as one", () => {
  const rows = top.tally({
    mode: "movie", canon, now: NOW,
    lastPlayed: { 2: NOW - D, 3: NOW - 40 * D },
    profiles: [
      { id: "a", state: state({ progress: { "movie:1": { t: NOW - 5 * D }, "movie:99": { t: NOW } } }) },
      { id: "b", state: state({ progress: { "movie:11": { t: NOW - 6 * D } }, recents: { movie: [2, 3] } }) },
      { id: "c", state: state({ progress: { "movie:4": { t: NOW - 31 * D } } }) },
    ],
  });
  assert.deepEqual(rows.map((r) => [r.id, r.viewers]), [[1, 2], [2, 1]]);
});

test("series count through the series pointer", () => {
  const rows = top.tally({
    mode: "series", canon, now: NOW,
    profiles: [{ id: "a", state: state({ lastEpisode: { 7: { episode_id: 700 } }, progress: { "series:700": { t: NOW - D } } }) }],
  });
  assert.deepEqual(rows.map((r) => r.id), [7]);
});

test("hidden under five titles, ten at most, numbered", () => {
  const items = Array.from({ length: 14 }, (_, i) => ({ id: i }));
  assert.equal(top.ranked(items.slice(0, 4)), null);
  assert.deepEqual(top.ranked(items.slice(0, 5)).map((x) => x.rank), [1, 2, 3, 4, 5]);
  assert.equal(top.ranked(items).length, 10);
});
