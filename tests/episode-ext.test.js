const test = require("node:test");
const assert = require("node:assert/strict");
const { episodeExtFromInfo } = require("../lib/episode-ext");

const info = { episodes: { 2: [{ id: "46620", container_extension: "mkv" }, { id: 46623, container_extension: "MKV" }], 1: [{ id: "9", container_extension: "mp4" }, { id: "10" }, { id: "11", container_extension: "../x" }] } };

test("episode ext comes from the panel container_extension", () => {
  assert.equal(episodeExtFromInfo(info, "46620"), "mkv");
  assert.equal(episodeExtFromInfo(info, 46623), "mkv");
  assert.equal(episodeExtFromInfo(info, "9"), "mp4");
});
test("missing, unsafe or unknown gives null", () => {
  assert.equal(episodeExtFromInfo(info, "10"), null);
  assert.equal(episodeExtFromInfo(info, "11"), null);
  assert.equal(episodeExtFromInfo(info, "1"), null);
  assert.equal(episodeExtFromInfo(null, "1"), null);
});
