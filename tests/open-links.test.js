const test = require("node:test");
const assert = require("node:assert/strict");
const { titleLink, assetLinks } = require("../lib/open-links");

const FP = Array(32).fill("ab").join(":");

test("titleLink builds /open/<type>/<id> for title pages only", () => {
  assert.equal(titleLink("https://k.example/", "movie", 12), "https://k.example/open/movie/12");
  assert.equal(titleLink("https://k.example", "series", "7"), "https://k.example/open/series/7");
  assert.equal(titleLink("https://k.example", "disk", 4503599627370495), "https://k.example/open/disk/4503599627370495");
  assert.equal(titleLink("https://k.example", "live", 1), "https://k.example/open/live/1");
  assert.equal(titleLink("", "movie", 1), "");
  assert.equal(titleLink("https://k.example", "movie", "1/../x"), "");
});

test("assetLinks parses packages and fingerprints, dropping junk", () => {
  const a = assetLinks(`com.khouch.phone.debug=${FP}, bad, com.x=nothex, com.y.z=${FP}|${FP}`);
  assert.deepEqual(a.map((s) => s.target.package_name), ["com.khouch.phone.debug", "com.y.z"]);
  assert.equal(a[0].target.sha256_cert_fingerprints[0], FP.toUpperCase());
  assert.deepEqual(a[0].relation, ["delegate_permission/common.handle_all_urls"]);
  assert.deepEqual(assetLinks(undefined), []);
});
