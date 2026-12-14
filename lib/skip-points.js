// Skip points that do not come from audio fingerprints (pure + a tiny JSON store):
//  - container chapters (Disk-library files only: ffprobe -show_chapters of a
//    LOCAL file; provider VOD is never probed for this),
//  - an intro window learned from the viewer's own "intro starts / ends here"
//    marks, per series (+ season),
//  - a viewer-set "start point" per title (movies: where the feature begins).
// No I/O except the store's file. See docs/NETFLIX_FEATURES.md section 2b.
const fs = require("node:fs");
const path = require("node:path");

const OPENING_RE = /\b(opening( credits| sequence| titles?)?|intro(duction)?|title (sequence|cards?)|main titles?|studio( logos?)?|logos?|theme( song)?)\b/i;
const RECAP_RE = /\b(recap|previously( on)?)\b/i;
const END_CREDITS_RE = /\b(end(ing)? credits?|closing credits?|end titles?|credits?|outro)\b/i;
const POST_RE = /\b(post[- ]?credits?|after[- ]?credits?|mid[- ]?credits?|stinger)\b/i;
const FEATURE_RE = /^\s*(main (feature|title|film|movie)|feature( presentation)?|the (movie|film)|start( of (the )?(movie|film|feature))?|film|movie)\s*$/i;

const r1 = (n) => Math.round(n * 10) / 10;

// ffprobe -show_chapters JSON `chapters` -> [{ start, end, title }]
function normaliseChapters(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const c of raw) {
    const s = Number(c?.start_time);
    const end = Number(c?.end_time);
    if (!Number.isFinite(s) || !Number.isFinite(end) || end < s) continue;
    out.push({ start: s, end, title: String(c?.tags?.title || "").slice(0, 120) });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

// Chapter list + duration -> { intro, recap, featureStart, creditsStart, postCreditsStart } (nulls = unknown).
// `isEpisode` decides how an "Opening credits" style chapter is read: an
// intro span to skip (episode) or the lead-in before the feature (movie).
function fromChapters(chapters, dur, { isEpisode = false } = {}) {
  const res = { intro: null, recap: null, featureStart: null, creditsStart: null, postCreditsStart: null };
  const ch = Array.isArray(chapters) ? chapters : [];
  if (!ch.length) return res;
  const total = dur > 0 ? dur : ch[ch.length - 1].end;
  const isPost = (c) => POST_RE.test(c.title);
  const isEnd = (c) => !isPost(c) && END_CREDITS_RE.test(c.title) && !OPENING_RE.test(c.title);
  const isOpen = (c) => !isPost(c) && !RECAP_RE.test(c.title) && OPENING_RE.test(c.title) && !isEnd(c);

  for (let i = 0; i < ch.length; i++) {
    const c = ch[i];
    if (RECAP_RE.test(c.title) && c.end - c.start >= 5 && c.start < total * 0.25 && !res.recap) res.recap = { start: r1(c.start), end: r1(c.end) };
  }
  // Credits: the first end-credits chapter in the last half; a post-credits one after it.
  for (let i = 0; i < ch.length; i++) {
    const c = ch[i];
    if (c.start >= total * 0.5 && isEnd(c) && res.creditsStart == null) res.creditsStart = r1(c.start);
    if (c.start >= total * 0.5 && isPost(c) && res.postCreditsStart == null) res.postCreditsStart = r1(c.start);
  }
  if (res.creditsStart != null && res.postCreditsStart != null && res.postCreditsStart <= res.creditsStart) res.postCreditsStart = null;
  // A credits chapter that runs to the very end with a later "scene" chapter after it is still plain credits;
  // only an explicitly named post-credits chapter is reported.

  // Leading run of opening-style chapters (within the first 12 min / 15% of the title).
  const lead = Math.min(720, total * 0.15);
  // Films: only logo / opening-credit style chapters (not "Introduction" / "Theme"), each <= 3 min, run <= 5 min.
  const filmOpen = (c) => isOpen(c) && /\b(opening|title|studio|logos?)\b/i.test(c.title) && c.end - c.start <= 180;
  let runEnd = null;
  for (const c of ch) {
    if (c.start > lead || !filmOpen(c) || c.end > 300) break;
    runEnd = c.end;
  }
  if (isEpisode) {
    // Episode: the opening-style chapter is the intro to skip.
    for (const c of ch) {
      if (c.start > lead) break;
      if (isOpen(c) && c.end - c.start >= 5 && c.end - c.start <= 300) { res.intro = { start: r1(c.start), end: r1(c.end) }; break; }
    }
  } else {
    // Movie: after the studio logos / opening credits comes the feature. An explicit
    // "Main title / Feature / Start" chapter wins; else the end of the leading run.
    const explicit = ch.find((c) => FEATURE_RE.test(c.title) && c.start >= 15 && c.start <= 900);
    if (explicit) res.featureStart = r1(explicit.start);
    else if (runEnd != null && runEnd >= 15 && runEnd <= 900 && runEnd < total * 0.2) res.featureStart = r1(runEnd);
  }
  return res;
}

function median(a) {
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const MAX_SAMPLES = 12;
const MAX_ENTRIES = 4000;

// Per-account store: intro samples per series group (+season) and start points per title.
function createSkipStore({ file, log = () => {}, now = () => Date.now() } = {}) {
  let db = { intro: {}, start: {} };
  try { if (file) db = { intro: {}, start: {}, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch { /* first run */ }
  let timer = null;
  function save() {
    if (!file || timer) return;
    timer = setTimeout(() => { timer = null; saveNow(); }, 800);
    timer.unref?.();
  }
  function saveNow() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(db));
      fs.renameSync(`${file}.tmp`, file);
    } catch (e) { log(`[skip-points] save failed: ${e.message}`); }
  }
  function trim(obj) {
    const keys = Object.keys(obj);
    if (keys.length <= MAX_ENTRIES) return;
    keys.sort((a, b) => (obj[a].t || 0) - (obj[b].t || 0));
    for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete obj[k];
  }

  const gkey = (acct, group) => `${acct}|${group}`;

  // One "the intro was here in this episode" mark. Returns false when it is not a plausible intro.
  function addIntro(acct, group, season, start, end) {
    if (typeof start !== "number" || typeof end !== "number") return false;
    if (!acct || !group || !Number.isFinite(start) || !Number.isFinite(end)) return false;
    if (start < 0 || end - start < 5 || end - start > 300 || end > 1800) return false;
    const k = gkey(acct, group);
    const e = db.intro[k] || { samples: [], t: 0 };
    e.samples.push({ season: season ?? null, s: r1(start), e: r1(end) });
    if (e.samples.length > MAX_SAMPLES) e.samples.splice(0, e.samples.length - MAX_SAMPLES);
    e.t = now();
    db.intro[k] = e;
    trim(db.intro);
    save();
    return true;
  }
  function clearIntro(acct, group) {
    if (db.intro[gkey(acct, group)]) { delete db.intro[gkey(acct, group)]; save(); return true; }
    return false;
  }

  // The window to offer in another episode of that series (this season's marks, else the series'), or null.
  function introFor(acct, group, season) {
    const e = db.intro[gkey(acct, group)];
    if (!e || !e.samples.length) return null;
    const own = season != null ? e.samples.filter((x) => x.season === season) : [];
    const use = own.length ? own : e.samples;
    const ends = use.map((x) => x.e);
    // Marks that disagree wildly about where the intro ends are not a pattern.
    if (use.length >= 3 && Math.max(...ends) - Math.min(...ends) > 45) return null;
    const start = Math.max(0, median(use.map((x) => x.s)) - 15);
    return { start: r1(start), end: r1(median(ends)), n: use.length };
  }

  function setStart(acct, key, sec) {
    if (!acct || !key) return false;
    const k = gkey(acct, key);
    if (sec == null) { if (db.start[k]) { delete db.start[k]; save(); } return true; }
    sec = Number(sec);
    if (!Number.isFinite(sec) || sec < 5 || sec > 4 * 3600) return false;
    db.start[k] = { sec: r1(sec), t: now() };
    trim(db.start);
    save();
    return true;
  }
  const startFor = (acct, key) => db.start[gkey(acct, key)]?.sec ?? null;

  return { addIntro, clearIntro, introFor, setStart, startFor, saveNow };
}

module.exports = { normaliseChapters, fromChapters, createSkipStore };
