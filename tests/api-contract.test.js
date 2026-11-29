// Public API contract — locks the response shape of every endpoint
// that an external client depends on. If a change to server.js
// drops or renames a field that one of the published clients
// (web UI, Android phone/TV, Home Assistant card) reads, this fails
// in CI before the deploy can happen.
//
// To add a new client integration: document the endpoint + the fields
// it consumes here. To rename or remove a field: update the consumer
// FIRST, ship it, only then drop the test entry.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SERVER = fs.readFileSync(
  path.join(__dirname, "..", "server.js"),
  "utf8",
);

// Slice server.js into per-handler bodies so each contract check can
// look at exactly one route. Reused from kids-filter.test.js.
function handlerFor(routePattern) {
  const positions = [];
  const re = /app\.(get|post|put|delete)\("/g;
  let m;
  while ((m = re.exec(SERVER)) !== null) positions.push(m.index);
  positions.push(SERVER.length);
  for (let i = 0; i < positions.length - 1; i++) {
    const body = SERVER.slice(positions[i], positions[i + 1]);
    if (routePattern.test(body)) return body;
  }
  return null;
}

// Asserts that a route's res.json() payload mentions every required
// key. We can't statically evaluate the JS, so we look for the field
// names appearing as object-literal keys inside the handler. False
// negatives are fine (a field could be set via spread); false
// positives are caught by other tests.
function expectFields(label, handler, fields) {
  assert.ok(handler, `${label}: handler not found in server.js`);
  for (const field of fields) {
    // Match either `field:` (explicit key) or `field,` / `field}` /
    // `field )` (ES6 shorthand object literal). Quoted variants too.
    const re = new RegExp(
      `["']?\\b${field}\\b["']?\\s*(?::|[,}\\)])`,
    );
    assert.match(
      handler,
      re,
      `${label}: response must include field "${field}" — external clients read it`,
    );
  }
}

// --- /api/search/:mode — consumed by Home Assistant's REST sensor,
// and (as of the `poster` field) the Android TV app's SearchScreen.
//
// HA's secrets.yaml + packages/iptv.yaml expect `count` (used as
// sensor value) and `results` (json_attributes). Each result row
// needs at minimum id, name, icon, category_id, category_name.
// `poster` (movie/series only, null for live) is a synchronous
// tmdbCache lookup mirroring /api/search/all's projectTile — panel
// `icon` is frequently blank for VOD entries, and without a poster
// fallback the TV app's search grid showed blank thumbnails for any
// such result.
test("contract: /api/search/:mode returns { q, count, results }", () => {
  const h = handlerFor(/app\.get\("\/api\/search\/:mode/);
  expectFields("/api/search/:mode", h, ["q", "count", "results"]);
  // Each result row's fields — checked by literal property names
  // inside the handler's results.push(...) object.
  expectFields("/api/search/:mode result row", h, [
    "id", "name", "icon", "poster", "category_id", "category_name", "programme", "dubLang",
  ]);
});

// --- /api/search/all — consumed by the web's unified search and
// the Android phone's SearchScreen.
test("contract: /api/search/all returns { q, movie, series, live }", () => {
  const h = handlerFor(/app\.get\("\/api\/search\/all/);
  expectFields("/api/search/all", h, ["q", "movie", "series", "live"]);
  // Each item row fields.
  expectFields("/api/search/all item", h, [
    "id", "name", "icon", "poster", "year", "us_cert", "container", "programme", "dubLang",
  ]);
});

// --- People in search (docs/PERSON_SEARCH.md) — web, phone (search/all)
// and TV (search/people) render a People row of { name, profile } that opens
// the Person page; peopleFirst puts it above the title rows.
test("contract: search returns people + peopleFirst", () => {
  const all = handlerFor(/app\.get\("\/api\/search\/all/);
  expectFields("/api/search/all", all, ["people", "peopleFirst"]);
  const ppl = handlerFor(/app\.get\("\/api\/search\/people/);
  expectFields("/api/search/people", ppl, ["q", "people", "peopleFirst"]);
  assert.match(SERVER, /const peopleOut = \(people\) => people\.slice\(0, 10\)\.map\(\(\{ name, profile \}\) => \(\{ name, profile \}\)\)/, "people rows are { name, profile }");
});

// --- Title variants (docs/VARIANTS.md) — search tiles carry the group's
// variant fields (spread from lib/variants tileVariantFields; TV route by
// default, /api/search/all only with ?group=1) and the detail screens'
// "Watch in" picker reads GET /api/variants/:mode/:id (lib variantsPayload).
test("contract: search tiles carry variant fields; /api/variants shape", () => {
  for (const re of [/app\.get\("\/api\/search\/:mode/, /app\.get\("\/api\/search\/all/]) {
    const h = handlerFor(re);
    assert.match(h, /tileVariantFields\(resolved\)/, `${re}: tiles must spread tileVariantFields`);
  }
  assert.match(handlerFor(/app\.get\("\/api\/search\/all/), /req\.query\.group === "1"/, "/api/search/all grouping is opt-in");
  const { tileVariantFields, variantsPayload } = require("../lib/variants");
  const tile = tileVariantFields({ variants: [{ id: 1, lang: "hi", langName: "Hindi", langGuess: null, langGuessName: null, quality: "FHD", lowQuality: false, name: "X (Hindi)", isPrimary: true }] });
  for (const k of ["lang", "langName", "langGuess", "langGuessName", "quality", "variantCount", "variants"]) assert.ok(k in tile, k);
  // Ungrouped shapes stay free of variant fields: /api/search/all without
  // ?group=1 builds no index (projectTile alone), and /api/search/:mode with
  // no build yet spreads nothing.
  const all = handlerFor(/app\.get\("\/api\/search\/all/);
  assert.match(all, /const vEntry = groupTitles \? variantIndexFor\(mode, ix\) : null;/);
  assert.match(all, /if \(!vEntry\) return eligible\(s\) \? projectTile\(s\) : null;/);
  const proj = /const projectTile = \(s\) => \{[\s\S]*?\n    \};/.exec(all)[0];
  for (const k of ["variants", "variantCount", "langName", "langGuess"]) assert.doesNotMatch(proj, new RegExp(`\\b${k}:`), k);
  assert.match(handlerFor(/app\.get\("\/api\/search\/:mode/), /\.\.\.\(resolved \? tileVariantFields\(resolved\) : \{\}\)/);
  const h = handlerFor(/app\.get\("\/api\/variants\/:mode/);
  assert.ok(h, "/api/variants handler");
  assert.match(h, /variantsPayload\(/);
  assert.match(h, /isKidBlocked: makeKidsBlocker\(activeProfile\)/, "/api/variants must apply the kid gate");
  const s = { id: 7, name: "Solo (2020)", category_id: "1", tags: [] };
  const p = variantsPayload({ mode: "movie", s, index: null, opts: { tmdbOf: () => null, catNameOf: () => null, titleKeyOf: () => null } });
  for (const k of ["mode", "id", "tmdb_id", "originalLanguage", "primaryId", "variantCount", "variants"]) assert.ok(k in p, k);
});

// --- /api/stream/:mode/:id.:ext — consumed by HA, web, Android.
// HA reads `transcode` (live) or `proxy` (vod) to feed the Cast
// media_content_id. Without these the cast fails silently.
test("contract: /api/stream/:mode/:id.:ext returns { direct, proxy, transcode, download, url }", () => {
  const h = handlerFor(/app\.get\("\/api\/stream\/:mode/);
  expectFields("/api/stream/...", h, ["direct", "proxy", "transcode", "download", "url"]);
});
// Live: `liveChecked` (true = server liveness verdict is current; a client may
// skip its own pre-play manifest GET). Additive; absent for VOD.
test("contract: live /api/stream carries liveChecked", () => {
  const h = handlerFor(/app\.get\("\/api\/stream\/:mode/);
  expectFields("/api/stream/... (live)", h, ["liveChecked"]);
  assert.match(h, /liveChecked\s*=\s*liveVerdictTrusted\(/, "liveChecked must come from liveVerdictTrusted");
  assert.match(h, /\.\.\.\(liveChecked !== undefined \? \{ liveChecked \} : \{\}\)/, "liveChecked must be in the res.json payload (live only)");
});

// --- /api/home/:mode — consumed by web, Android phone, Android TV.
test("contract: /api/home/:mode returns { mode, rails, hero, chips }", () => {
  const h = handlerFor(/app\.get\("\/api\/home\/:mode/);
  expectFields("/api/home/:mode", h, ["mode", "rails", "hero", "chips", "ready"]);
});
// --- /api/collection/:lang/:mode — consumed by web, Android phone, TV
// (the dedicated single-language view, e.g. Hindi). Clients render its
// `rails` with the same rail/tile renderer as /api/home.
test("contract: /api/collection/:lang/:mode returns { lang, mode, rails }", () => {
  const h = handlerFor(/app\.get\("\/api\/collection\/:lang/);
  expectFields("/api/collection/:lang/:mode", h, ["lang", "mode", "rails", "ready"]);
  // Each rail row — clients read title/total/items (tiles).
  expectFields("/api/collection rail", h, ["title", "total", "items"]);
});
// --- /api/tracks/:mode/:id.:ext — consumed by web/phone/TV audio picker.
test("contract: /api/tracks/:mode/:id.:ext returns { audioTracks }", () => {
  const h = handlerFor(/app\.get\("\/api\/tracks\/:mode/);
  expectFields("/api/tracks/...", h, ["audioTracks"]);
});
test("contract: /api/home/:mode tile carries `container` for the MKV badge", () => {
  // Web/phone/TV tiles render a small "MKV" badge so the user knows
  // a title will go through the server transcoder before playback.
  // Drop this and the badge silently disappears.
  const src = require("fs").readFileSync(
    require("path").join(__dirname, "..", "server.js"), "utf8");
  if (!/container:\s*s\.container\s*\|\|\s*null/.test(src)) {
    throw new Error("home tileFor() no longer emits `container` — clients depend on it for the MKV badge");
  }
});

// --- /api/home/:mode disk tiles — consumed by web, Android phone, TV.
// A disk series-group tile (Save-to-Disk episodes grouped under one
// series) is not directly playable; clients must check `isSeriesGroup`
// and open the episode picker instead of calling /api/stream directly.
// Drop this field and every client silently tries (and fails) to play
// the synthetic group id.
test("contract: /api/home/:mode tile carries `isSeriesGroup` for disk series groups", () => {
  const src = require("fs").readFileSync(
    require("path").join(__dirname, "..", "server.js"), "utf8");
  if (!/isSeriesGroup:\s*s\.isSeriesGroup\s*\|\|\s*undefined/.test(src)) {
    throw new Error("home tileFor() no longer emits `isSeriesGroup` — clients can't tell a disk series group from a playable movie");
  }
});

// --- /api/disk/series/:id — episode list for a disk series-group tile.
// Consumed by web (openDiskSeriesGroup) and Android (DiskSeriesInfo).
test("contract: /api/disk/series/:id returns { id, name, seasons }", () => {
  const h = handlerFor(/app\.get\("\/api\/disk\/series\/:id/);
  expectFields("/api/disk/series/:id", h, ["id", "name", "seasons"]);
});

// --- /api/index/:mode — consumed by web, Android.
test("contract: /api/index/:mode returns { total, done, ready, streams }", () => {
  const h = handlerFor(/app\.get\("\/api\/index\/:mode/);
  expectFields("/api/index/:mode", h, ["total", "done", "ready", "streams"]);
});

// --- /api/bootstrap — consumed by every client at first load.
test("contract: /api/bootstrap returns profile + categories + userState + filterConfig", () => {
  const h = handlerFor(/app\.get\("\/api\/bootstrap/);
  expectFields("/api/bootstrap", h, [
    "categories", "profile", "userState", "filterConfig", "account",
  ]);
});

// --- /api/profiles, /api/profile/select — consumed by Android +
// web profile-picker.
test("contract: /api/profiles returns { profiles }", () => {
  const h = handlerFor(/app\.get\("\/api\/profiles/);
  expectFields("/api/profiles", h, ["profiles"]);
});

// --- /api/login — consumed by Android phone/TV login flow.
test("contract: POST /api/login returns { ok }", () => {
  const h = handlerFor(/app\.post\("\/api\/login/);
  expectFields("POST /api/login", h, ["ok"]);
});

// --- /api/epg/short/:streamId — consumed by web TV Guide + Android
// phone live tab.
test("contract: /api/epg/short/:streamId returns { stream_id, programs }", () => {
  const h = handlerFor(/app\.get\("\/api\/epg\/short/);
  expectFields("/api/epg/short", h, ["stream_id", "programs"]);
});

// --- /api/similar/:mode/:id — consumed by web detail modal, Android
// phone MoreLikeThisSection, Android TV detail screen. Uniform
// { ready, rails: [{kind, title, items}] } shape so every client
// just iterates rails[] without any local ordering / threshold logic.
test("contract: /api/similar/:mode/:id returns { ready, rails }", () => {
  const h = handlerFor(/app\.get\("\/api\/similar\/:mode/);
  expectFields("/api/similar/:mode/:id", h, ["ready", "rails"]);
  // Each rail carries kind / title / items — clients render exactly
  // these three. `kind` lets clients style collection vs. director
  // differently if they choose.
  expectFields("/api/similar rail", h, ["kind", "title", "items"]);
  // Each item is the standard tile shape (matches home/search/credits).
  expectFields("/api/similar tile", h, [
    "id", "name", "poster", "year", "us_cert", "tmdb_id", "container",
  ]);
});

// --- /api/:mode/streams — consumed by web (paginated grid) AND the
// Android app (bare List<Stream>). The bare-array default is load-bearing
// for Android: it deserializes the body straight to a list and would
// hard-fail on an object. Pagination is opt-in via ?limit only.
test("contract: /api/:mode/streams stays a bare array unless ?limit, else { items, total, hasMore }", () => {
  const h = handlerFor(/app\.get\("\/api\/:mode\(live\|movie\|series\|disk\)\/streams/);
  assert.ok(h, "/api/:mode/streams handler not found");
  // opt-in gate — pagination only when the caller passes ?limit
  if (!/hasPaging\s*=\s*req\.query\.limit\s*!==\s*undefined/.test(h)) {
    throw new Error("/streams pagination must be gated on ?limit (Android needs the bare-array default)");
  }
  // paginated branch shape
  expectFields("/api/:mode/streams paginated", h, ["items", "total", "hasMore"]);
  // bare-array default must remain (both index + panel-fallback paths).
  // Allows an optional .map(...) — e.g. the disk/VOD icon→TMDB-poster
  // fallback — since .map() on an array still returns a bare array,
  // which is the actual contract being pinned here (not the literal
  // absence of any transform).
  if (!/return res\.json\(deduped(?:\.map\([^)]*\))?\)/.test(h) ||
      !/res\.json\(mapped(?:\.map\([^)]*\))?\)/.test(h)) {
    throw new Error("/streams must still return a bare array when ?limit is absent");
  }
});

// --- /api/refine/candidates/:mode — consumed by the web Refine modal +
// Android Refine screen (the diverse calibration batch). Clients render
// its `items` with the standard tile fields.
test("contract: /api/refine/candidates/:mode returns { mode, items }", () => {
  const h = handlerFor(/app\.get\("\/api\/refine\/candidates/);
  expectFields("/api/refine/candidates/:mode", h, ["mode", "items"]);
  expectFields("/api/refine/candidates item", h, [
    "id", "name", "icon", "year", "poster", "us_cert", "tags", "container",
  ]);
});

// --- /api/refine/rebuild — consumed by the web/Android Refine
// "Save & refresh". Clients branch on `ok` to decide whether to
// refetch home immediately or fall back to the overnight message.
test("contract: POST /api/refine/rebuild returns { ok, built }", () => {
  const h = handlerFor(/app\.post\("\/api\/refine\/rebuild/);
  expectFields("POST /api/refine/rebuild", h, ["ok", "built"]);
});

// --- userState.feedback — the per-profile thumbs / Refine store, read
// by every client (rides /api/bootstrap + PUT /api/user-state). Guard
// the wiring: it must be in the canonical shape AND accepted by the PUT.
test("contract: userState carries a `feedback` store the PUT accepts", () => {
  const src = require("fs").readFileSync(
    require("path").join(__dirname, "..", "server.js"), "utf8");
  if (!/feedback:\s*\{\s*up:\s*emptyModeBuckets\(\)/.test(src)) {
    throw new Error("emptyUserState() no longer seeds `feedback` — clients read userState.feedback");
  }
  const put = handlerFor(/app\.put\("\/api\/user-state/);
  assert.ok(put, "PUT /api/user-state handler not found");
  if (!/b\.feedback\b/.test(put)) {
    throw new Error("PUT /api/user-state no longer accepts `feedback` — clients push thumbs through it");
  }
});

// --- userState.seenSnooze — the "seen it, not now" store (temporary,
// mode:id -> expiresAtMs; distinct from feedback.down, which is
// permanent and AI-negative-signal). Web-only today.
test("contract: userState carries a `seenSnooze` store the PUT accepts", () => {
  const src = require("fs").readFileSync(
    require("path").join(__dirname, "..", "server.js"), "utf8");
  if (!/seenSnooze:\s*emptyModeObjects\(\)/.test(src)) {
    throw new Error("emptyUserState() no longer seeds `seenSnooze` — clients read userState.seenSnooze");
  }
  const put = handlerFor(/app\.put\("\/api\/user-state/);
  assert.ok(put, "PUT /api/user-state handler not found");
  if (!/b\.seenSnooze\b/.test(put)) {
    throw new Error("PUT /api/user-state no longer accepts `seenSnooze` — the client pushes snoozes through it");
  }
});

// --- Netflix-style batch (docs/NETFLIX_FEATURES.md): trick-play, markers,
// trailer preview, collections, episodes. Phone / TV / web build on these.
test("contract: /api/trickplay/:mode/:id lists frames", () => {
  expectFields("trickplay", handlerFor(/app\.get\("\/api\/trickplay\/:mode\(movie\|series\|disk\)\/:id\(\\\\d\{1,17\}\)", \(/),
    ["interval", "width", "height", "complete", "count", "frames", "url"]);
});
test("contract: /api/markers/:mode/:id", () => {
  expectFields("markers", handlerFor(/app\.get\("\/api\/markers\//),
    ["introStart", "introEnd", "recapStart", "recapEnd", "creditsStart", "source", "analysed"]);
});
test("contract: /api/collections + /api/collections/:id", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
  const tile = /function collectionTile\([\s\S]*?\n\}/.exec(src);
  assert.ok(tile, "collectionTile not found");
  expectFields("collection tile", tile[0], ["id", "name", "poster", "backdrop", "count", "first_year", "last_year"]);
  expectFields("collection detail", handlerFor(/app\.get\("\/api\/collections\/:id/), ["overview", "items", "release_date", "poster"]);
  expectFields("home", handlerFor(/app\.get\("\/api\/home\//), ["collections", "trailer_key", "preview"]);
});
test("contract: /api/episodes/:mode/:id carries stills + per-episode progress", () => {
  expectFields("episodes", handlerFor(/app\.get\("\/api\/episodes\//),
    ["seasons", "episodes", "episode_num", "still", "duration_secs", "last_episode", "tmdb_id"]);
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
  const prog = /function episodeProgressFor\([\s\S]*?\n\}/.exec(src);
  assert.ok(prog);
  expectFields("episode progress", prog[0], ["progress", "watched", "position", "duration", "pct", "updated_at"]);
});
test("contract: /api/episodes richer episode + season info (additive)", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
  const h = handlerFor(/app\.get\("\/api\/episodes\//);
  for (const bit of ["episodeInfoLib.episodeExtras(te)", "...tm.season", "episodePlot("]) assert.ok(h.includes(bit), `episodes handler lost ${bit}`);
  const lib = require("fs").readFileSync(require("path").join(__dirname, "..", "lib", "episode-info.js"), "utf8");
  for (const f of ["runtime_mins", "rating", "still_large", "directors", "writers", "guest_stars", "overview", "poster", "air_date"]) {
    assert.match(lib, new RegExp(`out\\.${f}\\s*=`), `episode-info lost ${f} (clients read it)`);
  }
  expectFields("guest star", lib, ["name", "character", "profile"]);
});
test("contract: trailer preview route + detail trailer fields", () => {
  assert.ok(handlerFor(/app\.get\("\/api\/trailer\/:key\/preview\.mp4"/), "preview route missing");
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
  const f = /function trailerFieldsFor\([\s\S]*?\n\}/.exec(src);
  assert.ok(f);
  expectFields("trailer fields", f[0], ["trailer", "key", "url", "preview", "cached"]);
});
