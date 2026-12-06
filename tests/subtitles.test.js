const test = require("node:test");
const assert = require("node:assert/strict");
const { srtToVtt, cacheName, pickBest } = require("../lib/subtitles");

test("srtToVtt converts header, commas and strips BOM/CRLF", () => {
  const out = srtToVtt("﻿1\r\n00:00:01,000 --> 00:00:02,500\r\nHello, world\r\n\r\n2\r\n0:00:03,5 --> 0:00:04,25\r\nBye\r\n");
  assert.ok(out.startsWith("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHello, world\n"));
  assert.match(out, /\n00:00:03\.500 --> 00:00:04\.250\nBye\n$/);
  assert.ok(!out.includes("\r"));
});
test("srtToVtt leaves dialogue commas alone", () => {
  assert.match(srtToVtt("1\n00:00:01,000 --> 00:00:02,000\nWell, 10:30:15,5 ok\n"), /Well, 10:30:15,5 ok/);
});
test("cacheName accepts valid input", () => {
  assert.equal(cacheName("movie", "123", "en"), "movie_123_en.vtt");
  assert.equal(cacheName("series", "9", "hi", "2", "05"), "series_9_s2e5_hi.vtt");
});
test("cacheName keys Disk titles by TMDB id", () => {
  assert.equal(cacheName("tmdbmovie", "7777", "en"), "tmdbmovie_7777_en.vtt");
  assert.equal(cacheName("tmdbseries", "5555", "en", "5", "1"), "tmdbseries_5555_s5e1_en.vtt");
  assert.equal(cacheName("tmdbseries", "5555", "en"), null);
  assert.equal(cacheName("disk", "5", "en"), null);
});
test("cacheName rejects traversal / bad input", () => {
  for (const [m, id, l, s, e] of [
    ["movie", "../etc/passwd", "en"], ["movie", "1/2", "en"], ["movie", "1", "../en"], ["movie", "1", "fr"],
    ["movie", "", "en"], ["disk", "1", "en"], ["series", "1", "en"], ["series", "1", "en", "1/..", "2"],
    ["movie", "1", "__proto__"], ["movie", "1", "constructor"],
  ]) assert.equal(cacheName(m, id, l, s, e), null, [m, id, l].join());
});
test("pickBest prefers year, non-HI, then downloads; exact language", () => {
  const r = (language, hi, dl, year, fid) => ({ attributes: { language, hearing_impaired: hi, download_count: dl, feature_details: { year }, files: [{ file_id: fid }] } });
  assert.equal(pickBest([r("en", true, 999, 1999, 1), r("en", false, 5, 1999, 2), r("en", false, 50, 2005, 3), r("hi", false, 9, 1999, 4)], { lang: "en", year: 1999 }), 2);
  assert.equal(pickBest([r("en", false, 1, 1999, 1)], { lang: "hi", year: 1999 }), null);
  assert.equal(pickBest([r("en", true, 9, 1999, 1)], { lang: "en", year: 1999 }), 1);
});

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { decodeSubtitle, createSubtitleService } = require("../lib/subtitles");

test("srtToVtt strips {\\an8} tags, normalizes arrows, drops X1: coords, timing-only comma fix", () => {
  const out = srtToVtt("1\n00:00:01,000-->00:00:02,000 X1:100 X2:200 Y1:10 Y2:20\n{\\an8}Top, 12:00:00,500 text\n");
  assert.match(out, /\n00:00:01\.000 --> 00:00:02\.000\n/);
  assert.ok(!out.includes("X1:") && !out.includes("{\\an8}"));
  assert.match(out, /Top, 12:00:00,500 text/);
});
test("decodeSubtitle handles UTF-16 BOMs, cp1252 fallback, rejects NULs", () => {
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi नमस्ते", "utf16le")]);
  assert.equal(decodeSubtitle(le), "hi नमस्ते");
  const be = Buffer.from(le.subarray(2)); be.swap16();
  assert.equal(decodeSubtitle(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), "hi नमस्ते");
  assert.equal(decodeSubtitle(Buffer.from([0x63, 0x61, 0x66, 0xe9])), "café");
  assert.throws(() => decodeSubtitle(Buffer.from("a\0b")));
});

function mockSvc(handler, clock = { t: 1_700_000_000_000 }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "subs-"));
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET", headers: opts.headers });
    return handler(String(url), opts);
  };
  const svc = createSubtitleService({ dataDir, env: { OPENSUBTITLES_API_KEY: "k", OPENSUBTITLES_USER: "u", OPENSUBTITLES_PASS: "p" }, fetchImpl, now: () => clock.t });
  return { svc, calls, dataDir, clock };
}
const J = (o, status = 200, h = {}) => ({ ok: status < 300, status, headers: { get: (k) => h[k.toLowerCase()] ?? null }, json: async () => o, arrayBuffer: async () => Buffer.from(JSON.stringify(o)) });
const searchHit = J({ data: [{ attributes: { language: "en", files: [{ file_id: 7 }], feature_details: { year: 1999 } } }] });
const SRT = "1\n00:00:01,000 --> 00:00:02,000\nHi\n";
const happy = (u, o) => {
  if (u.endsWith("/login")) return J({ token: "t", base_url: "api.opensubtitles.com" });
  if (u.includes("/subtitles?")) return searchHit;
  if (u.endsWith("/download")) return J({ link: "http://f/x.srt", remaining: 15 });
  return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from(SRT) };
};
const req = { mode: "movie", id: "1", lang: "en", tmdbId: 603, year: 1999 };

test("search does not login; login happens only for download; result cached", async () => {
  const { svc, calls } = mockSvc(happy);
  const f = await svc.getVtt(req);
  assert.ok(fs.readFileSync(f, "utf8").startsWith("WEBVTT"));
  assert.ok(calls[0].url.includes("/subtitles?") && !calls[0].headers.Authorization);
  assert.ok(calls[1].url.endsWith("/login"));
  const n = calls.length;
  await svc.getVtt(req);
  assert.equal(calls.length, n);
});
test("login failure backs off globally for ~10 min", async () => {
  const { svc, calls, clock } = mockSvc((u) => (u.endsWith("/login") ? J({}, 401) : happy(u)));
  assert.equal(await svc.getVtt(req), null);
  const n = calls.length;
  assert.equal(await svc.getVtt({ ...req, id: "2" }), null);
  assert.equal(calls.filter((c) => c.url.endsWith("/login")).length, 1);
  assert.equal(calls.length, n); // no search, no login during backoff
  clock.t += 11 * 60 * 1000;
  await svc.getVtt({ ...req, id: "3" });
  assert.equal(calls.filter((c) => c.url.endsWith("/login")).length, 2);
});
test("per-name failure is cached 15 min; 429 is a short rate limit, not a quota lockout", async () => {
  let mode = "bad";
  const { svc, calls, clock, dataDir } = mockSvc((u) => (u.endsWith("/download") ? (mode === "bad" ? J({}, 500) : J({}, 429, { "retry-after": "3" })) : happy(u)));
  assert.equal(await svc.getVtt(req), null);
  const n = calls.length;
  assert.equal(await svc.getVtt(req), null);
  assert.equal(calls.length, n);
  clock.t += 16 * 60 * 1000;
  mode = "429";
  assert.equal(await svc.getVtt(req), null);
  const m = calls.length;
  assert.equal(await svc.getVtt({ ...req, id: "9" }), null); // rate limited
  assert.equal(calls.length, m);
  assert.ok(!fs.existsSync(path.join(dataDir, "subtitles", "_state.json")) || !JSON.parse(fs.readFileSync(path.join(dataDir, "subtitles", "_state.json"), "utf8")).exhaustedUntil);
  clock.t += 5000;
  mode = "ok";
  const f = await mockSvc(happy).svc.getVtt(req); assert.ok(f);
});
test("406 or remaining<=3 locks out downloads until next UTC day", async () => {
  const { svc, calls, clock } = mockSvc((u) => (u.endsWith("/download") ? J({ link: "http://f/x", remaining: 3 }) : happy(u)));
  assert.ok(await svc.getVtt(req));
  const n = calls.length;
  assert.equal(await svc.getVtt({ ...req, id: "2" }), null);
  assert.equal(calls.length, n);
  clock.t += 25 * 3600 * 1000;
  assert.ok(await svc.getVtt({ ...req, id: "2" }) !== undefined);
  assert.ok(calls.length > n);
});
test("oversize and cue-less downloads are not cached", async () => {
  const big = mockSvc((u) => (u.startsWith("http://f/") ? { ok: true, status: 200, headers: { get: (k) => (k === "content-length" ? "3000000" : null) }, arrayBuffer: async () => Buffer.alloc(10) } : happy(u)));
  assert.equal(await big.svc.getVtt(req), null);
  const junk = mockSvc((u) => (u.startsWith("http://f/") ? { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from("<html>nope</html>") } : happy(u)));
  assert.equal(await junk.svc.getVtt(req), null);
  assert.ok(!fs.existsSync(path.join(junk.dataDir, "subtitles", "movie_1_en.vtt")));
});
test("queue depth over 3 throws busy", async () => {
  let release; const gate = new Promise((r) => (release = r));
  const { svc } = mockSvc(async (u, o) => { if (u.includes("/subtitles?")) await gate; return happy(u, o); });
  const ps = [1, 2, 3].map((i) => svc.getVtt({ ...req, id: String(i) }));
  await assert.rejects(svc.getVtt({ ...req, id: "4" }), (e) => e.busy === true);
  release(); await Promise.all(ps);
});

test("search 401/403 triggers global backoff with no further upstream calls", async () => {
  const { svc, calls } = mockSvc((u) => (u.includes("/subtitles?") ? J({}, 403) : happy(u)));
  assert.equal(await svc.getVtt(req), null);
  const n = calls.length;
  assert.equal(await svc.getVtt({ ...req, id: "2" }), null);
  assert.equal(await svc.getVtt({ ...req, id: "3", lang: "hi" }), null);
  assert.equal(calls.length, n);
});

test("isCached is true only when the VTT file exists", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "subs-"));
  const svc = createSubtitleService({ dataDir, env: {} });
  const ctx = { mode: "movie", id: "42" };
  assert.equal(svc.isCached({ ...ctx, lang: "en" }), false);
  const dir = path.join(dataDir, "subtitles");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, cacheName("movie", "42", "en")), "WEBVTT\n");
  assert.equal(svc.isCached({ ...ctx, lang: "en" }), true);
  assert.equal(svc.isCached({ ...ctx, lang: "hi" }), false);
  assert.equal(svc.isCached({ mode: "movie", id: "../x", lang: "en" }), false);
});

// ---- Sanitizer + ranking (invented text, malformed-file shape) ----
const { parseVtt, sanitizeVtt, sanitizeCues, rankCandidates } = require("../lib/subtitles");
const ts = (s) => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${x.toFixed(3).padStart(6, "0")}`; };
function malformedVtt() {
  const cues = [];
  cues.push([1, 6, "-= Credits =-\nThe review portal for example creators"]);
  cues.push([6.5, 9, "Visit www.example-subs.com for more"]);
  let t = 20, n = 0;
  while (t < 2480) { cues.push([t, t + 2.5, `Line number ${n++}`]); t += 5.5; }
  // 8 out of order
  for (let i = 0; i < 8; i++) { const k = 30 + i * 40; const j = cues.findIndex((c) => c[2] === `Line number ${Math.round((k - 20) / 5.5)}`); if (j > 0) { const [c] = cues.splice(j, 1); cues.splice(Math.max(2, j - 3), 0, c); } }
  // 14 overlaps (start before previous end), 11 absurdly long
  for (let i = 0; i < 14; i++) cues.push([100 + i * 60, 100 + i * 60 + 3, `Overlapping ${i}`]);
  for (let i = 0; i < 11; i++) cues.push([300 + i * 90, 300 + i * 90 + 14, `Lingering ${i}`]);
  cues.push([2530, 2533, "Last line"]);
  return "WEBVTT\n\n" + cues.map((c, i) => `${i + 1}\n${ts(c[0])} --> ${ts(c[1])}\n${c[2]}`).join("\n\n") + "\n";
}
test("sanitizer removes ads, sorts, trims overlaps, caps durations", () => {
  const raw = malformedVtt();
  const r = sanitizeVtt(raw, { runtimeSecs: 2673 });
  const cues = parseVtt(r.vtt);
  assert.ok(r.ok, r.reason);
  assert.equal(r.stats.ads, 2);
  assert.ok(r.stats.reordered > 0);
  assert.ok(!cues.some((c) => /Credits|example-subs/.test(c.text)));
  for (let i = 1; i < cues.length; i++) {
    assert.ok(cues[i].start >= cues[i - 1].start, "sorted");
    assert.ok(cues.filter((c) => c.start <= cues[i].start && c.end > cues[i].start).length <= 3, "bounded stacking");
  }
  assert.ok(cues.every((c) => c.end - c.start <= 8.001), "capped");
  assert.equal(cues.at(-1).text, "Last line");
});
test("sanitizer drops consecutive duplicates and merges same-start cues", () => {
  const mk = (a, b, t) => ({ start: a, end: b, text: t });
  const cues = [1, 2, 3, 4, 5].map((i) => mk(i * 10, i * 10 + 2, `L${i}`));
  cues.splice(2, 0, mk(20.5, 22.5, "L2"), mk(40, 42, "Other voice"));
  const r = sanitizeCues(cues);
  assert.equal(r.stats.dups, 1);
  assert.equal(r.stats.merged, 1);
  assert.ok(r.cues.some((c) => c.text.includes("L4") && c.text.includes("Other voice")));
});
test("sanitizer vetoes a file for another cut or garbage", () => {
  const cues = Array.from({ length: 50 }, (_, i) => ({ start: i * 10, end: i * 10 + 2, text: `x${i}` }));
  assert.equal(sanitizeCues(cues, { runtimeSecs: 3000 }).ok, false);
  assert.equal(sanitizeCues(cues, { runtimeSecs: 500 }).ok, true);
  assert.equal(sanitizeCues(cues.slice(0, 3), { runtimeSecs: 600 }).ok, false);
  assert.equal(sanitizeCues(cues, { runtimeSecs: 320 }).ok, false);
});
test("rankCandidates: dub fit, HI last, then downloads", () => {
  const r = (id, release, dl, hi) => ({ attributes: { language: "en", release, download_count: dl, hearing_impaired: !!hi, files: [{ file_id: id }], feature_details: { year: 2015 } } });
  const list = [r(1, "Show.S05E01.1080p.WEB-DL-Sweet", 900), r(2, "Show.S05E01.DUBBED.1080p.NF.WEB-DL", 40), r(3, "Show.S05E01.HI", 5000, true), r(4, "Show.S05E01.720p", 100)];
  assert.deepEqual(rankCandidates(list, { lang: "en", year: 2015, dubbed: true }).map((x) => x.id), [2, 1, 4, 3]);
  assert.deepEqual(rankCandidates(list, { lang: "en", year: 2015, dubbed: false }).map((x) => x.id), [1, 4, 2, 3]);
});
test("service: sanitizer veto falls through; tryNext cycles; no real network", async () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subs-"));
  const mkSrt = (step, tag) => Array.from({ length: 10 }, (_, i) => { const t = (n) => `${String(Math.floor(n / 3600)).padStart(2, "0")}:${String(Math.floor(n / 60) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")},000`; return `${i + 1}\n${t(10 + i * step)} --> ${t(12 + i * step)}\n${tag} ${i}\n`; }).join("\n");
  const good = mkSrt(250, "Line"), bad = mkSrt(900, "Bad");
  const files = { 11: bad, 22: good, 33: good.replace(/Line/g, "Other") };
  let downloads = 0, searches = 0;
  const J = (o) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => o });
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    if (u.includes("/login")) return J({ token: "t" });
    if (u.includes("/subtitles?")) { searches++; return J({ data: [{ attributes: { language: "en", release: "A", download_count: 9, files: [{ file_id: 11 }] } }, { attributes: { language: "en", release: "B", download_count: 5, files: [{ file_id: 22 }] } }, { attributes: { language: "en", release: "C", download_count: 1, files: [{ file_id: 33 }] } }] }); }
    if (u.endsWith("/download")) { downloads++; const id = JSON.parse(opts.body).file_id; return J({ link: `https://dl.invalid/${id}`, remaining: 15 }); }
    if (u.startsWith("https://dl.invalid/")) { const id = u.split("/").pop(); return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from(files[id]) }; }
    throw new Error("unexpected url " + u);
  };
  const clock = { t: 1_700_000_000_000 };
  const svc = createSubtitleService({ dataDir: dir, env: { OPENSUBTITLES_API_KEY: "k", OPENSUBTITLES_USER: "u", OPENSUBTITLES_PASS: "p" }, fetchImpl, now: () => clock.t });
  const ctx = { mode: "tmdbseries", id: 5555, season: 5, episode: 1, lang: "en", tmdbId: 5555, year: 2015, hints: { runtimeSecs: 2700 } };
  const f = await svc.getVtt(ctx);
  assert.ok(f && fs.readFileSync(f, "utf8").includes("Line 0"));
  assert.equal(downloads, 2); assert.equal(searches, 1);
  const n = await svc.tryNext(ctx);
  assert.equal(n.ok, true);
  assert.ok(fs.readFileSync(f, "utf8").includes("Other"));
  assert.equal(searches, 1);
  const cd = await svc.tryNext(ctx);
  assert.equal(cd.ok, false); // 5 s cooldown against double taps
  clock.t += 10_000;
  const n2 = await svc.tryNext(ctx);
  assert.equal(n2.ok, false); assert.equal(n2.exhausted, true);
  assert.equal(downloads, 3);
});
test("service: old cached file is re-sanitized locally without any network", async () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subs-"));
  fs.mkdirSync(path.join(dir, "subtitles"));
  fs.writeFileSync(path.join(dir, "subtitles", "tmdbmovie_1_en.vtt"), malformedVtt());
  const svc = createSubtitleService({ dataDir: dir, env: {}, fetchImpl: async () => { throw new Error("network"); } });
  const f = await svc.getVtt({ mode: "tmdbmovie", id: 1, lang: "en", tmdbId: 1 });
  assert.ok(!/Credits/.test(fs.readFileSync(f, "utf8")));
});

test("sanitizer keeps real dialogue, drops only ad lines; parseVtt splits cues without blank lines", () => {
  const vtt = "WEBVTT\n\n1\n00:00:02.000 --> 00:00:04.000\nStay for the credits\n\n2\n00:00:05.000 --> 00:00:07.000\nSynced by someone\nHello there\n\n" +
    Array.from({ length: 8 }, (_, i) => `${i + 3}\n00:01:${String(10 + i * 5).padStart(2, "0")}.000 --> 00:01:${String(12 + i * 5).padStart(2, "0")}.000\nBody ${i}`).join("\n");
  const r = sanitizeVtt(vtt);
  const cues = parseVtt(r.vtt);
  assert.ok(cues.some((c) => c.text === "Stay for the credits"));
  assert.ok(cues.some((c) => c.text === "Hello there"));
  assert.ok(!/Synced by/.test(r.vtt));
  const glued = parseVtt("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nA\n2\n00:00:03.000 --> 00:00:04.000\nB\n");
  assert.deepEqual(glued.map((c) => c.text), ["A", "B"]);
});
