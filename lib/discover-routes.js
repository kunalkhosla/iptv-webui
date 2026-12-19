// Routes for the AI picks in Search, Swipe to teach, "Worth it?" and the Surprise trailer
// reel (docs/DISCOVER.md). Everything served comes from this account's catalog
// behind the profile's own gates; model output only ever picks from, or is
// matched against, that. Nothing here opens the provider or starts a stream.
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const d = require("./discover");
const watchingWith = require("./watching-with");
const viewingLib = require("./viewing-context");
const curated = require("./curated-lists");
const trending = require("./trending");
const geo = require("./geo-shelves");
const { createOriginStore } = require("./origin-sets");

const SNAPSHOT_MS = 10 * 60_000;
const ASK_TTL_MS = 6 * 3600_000;
const JOB_TTL_MS = 10 * 60_000;
const FAIL_MS = 10 * 60_000;
const WHY_TTL_MS = 30 * 86_400_000;
const POOL = 90;
const MODES = ["movie", "series"];

module.exports = function registerDiscover(app, deps) {
  const {
    express, ai, indexes, currentAccount, isOwnerAccount, tmdbCache, tmdbVersion, getProfileState, findProfile,
    makeKidsBlocker, vodGateFor, vodCert, vodTile, makeVariantHider, startedIdsFor, effCert, cleanPanelTitle,
    suffixOf, LANG_TAG_TO_ISO, tasteProfiles, historyLib, trailerCache, trailerPrefetch, trailerAllowKey,
    scheduleUserStateSave, makeJsonSaver, DATA_DIR, TMDB_IMG_BASE, householdProfiles, watchOptions, watchViewer, pinLocked,
    viewing, viewingContext, searchIsDescriptive, notePendingListAdd, dropPendingListAdd, tmdbFresh,
  } = deps;
  const LANG_NAMES_OK = (l) => !!l && l !== "null" && !!d.LANG_NAMES[l];
  const envInt = (name, fallback) => {
    const n = parseInt(process.env[name] || "", 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const json = express.json({ limit: "16kb" });
  const isKid = (profile) => !!profile?.kidsBirthYear;
  const ready = () => MODES.every((m) => indexes[m]?.ready);
  const notReady = (res) => res.set("Retry-After", "5").status(503).json({ error: "index not ready" });
  const aiOn = () => isOwnerAccount(currentAccount()) && ai.aiEnabled();

  // ── Catalog snapshot ──────────────────────────────────────────────────────
  // One row per matched movie / series title. Owner catalog only: the TMDB
  // cache is keyed by the owner panel's ids. Built in chunks (this process
  // also serves video); the previous build keeps answering meanwhile.
  const EMPTY = { rows: [], byKey: new Map(), byNorm: new Map(), byTmdb: new Map() };
  let snap = null;
  let building = null;
  async function buildCatalog() {
    const version = tmdbVersion();
    const movie = indexes.movie.byId;
    const series = indexes.series.byId;
    const size = movie.size + series.size;
    const sources = MODES.map((mode) => ({ mode, ix: indexes[mode], list: [...indexes[mode].byId.values()] }));
    const rows = [];
    const byKey = new Map();
    const byNorm = new Map();
    const byTmdb = new Map();
    const seenTmdb = new Set();
    let n = 0;
    for (const { mode, ix, list } of sources) {
      for (const s of list) {
        if (++n % 1500 === 0) await new Promise((r) => setImmediate(r));
        if (s.isAlt) continue;
        const t = tmdbCache[`${mode}:${s.id}`];
        if (!t || t.source === "no-match" || !t.tmdb_id) continue;
        if (seenTmdb.has(`${mode}:${t.tmdb_id}`)) continue;
        seenTmdb.add(`${mode}:${t.tmdb_id}`);
        const title = t.tmdb_title || cleanPanelTitle(s.name || "") || s.name || "";
        // Language = the title's original language (TMDB), so a Western film with a
        // Hindi dub is English. The name tag is only a fallback without TMDB data.
        const lang = t.original_language || LANG_TAG_TO_ISO[suffixOf(s.name)] || null;
        const row = {
          mode, id: s.id, tmdbId: t.tmdb_id, title,
          year: Number(t.year || s.year) || null,
          genres: Array.isArray(t.genres) ? t.genres : [],
          lang,
          langs: lang ? [lang] : [],
          runtime: Number(t.runtime) || null,
          rating: Number(t.rating) || 0,
          votes: Number(t.vote_count) || 0,
          keywords: Array.isArray(t.keywords) ? t.keywords : [],
          plot: t.plot || "",
          trailerKey: t.trailer_key || null,
          haystack: [title, s.name, ...(t.cast || []).map((c) => c.name), ...(t.directors || [])].join(" | ").toLowerCase(),
        };
        rows.push(row);
        byKey.set(`${mode}:${s.id}`, row);
        byTmdb.set(`${mode}:${t.tmdb_id}`, row);
        for (const name of new Set([d.normTitle(title), d.normTitle(cleanPanelTitle(s.name || ""))])) {
          if (!name) continue;
          const named = byNorm.get(name);
          if (named) named.push(row); else byNorm.set(name, [row]);
        }
      }
    }
    snap = { rows, byKey, byNorm, byTmdb, movie, series, size, version, at: Date.now() };
    return snap;
  }
  async function catalog() {
    if (!isOwnerAccount(currentAccount())) return EMPTY;
    const same = snap && snap.movie === indexes.movie.byId && snap.series === indexes.series.byId && snap.size === indexes.movie.byId.size + indexes.series.byId.size;
    if (same && (snap.version === tmdbVersion() || Date.now() - snap.at < SNAPSHOT_MS)) return snap;
    building ||= buildCatalog().finally(() => { building = null; });
    if (!snap) return building;
    building.catch((e) => console.warn(`[discover] catalog build failed: ${e.message}`));
    return snap;
  }
  // Ready before the first person asks.
  setTimeout(() => { if (ready()) catalog().catch(() => {}); }, 90_000).unref?.();

  // What this profile may be shown. `view(row, isoSet)` is the stream to
  // offer for a row, or null.
  const streamLang = (s) => (s && (s.audioLang || LANG_TAG_TO_ISO[suffixOf(s.name)])) || null;
  // Only titles whose original language is `lang` qualify (dubs never do). The
  // copy shown is the native one: a copy in `lang`, else an untagged copy;
  // never a copy dubbed into another language.
  function copyIn(ix, g, row, raw, chosen, lang) {
    if (row.lang !== lang) return null;
    const canon = raw.isAlt ? ix.byId.get(raw.canonicalId) : raw;
    // Series are grouped per audio language, so every copy of the TMDB title counts.
    const copies = [chosen, canon, ...((canon && canon.variants) || []).map((v) => ix.byId.get(v.id)), ...(ix.byTmdb?.get(row.tmdbId) || [])]
      .filter((c) => c && g.passes(c) && !g.gate.isLowQuality(c));
    return copies.find((c) => streamLang(c) === lang) || copies.find((c) => !streamLang(c)) || copies.find((c) => streamLang(c) === "multi") || null;
  }

  function profileView(profileId, { lang = null } = {}) {
    const st = getProfileState(profileId);
    const profile = findProfile(profileId);
    const actx = currentAccount();
    const kidBlocked = makeKidsBlocker(profile);
    const gates = {};
    const hiddenTitle = historyLib.hiddenFilter(st.hidden, (m, id) => indexes[m]?.byId.get(id)?.tmdb_id || null);
    const watched = new Set((st.watched || []).map(String).map((k) => (k.startsWith("movie:") ? `movie:${canonicalId("movie", k.slice(6))}` : k)));
    const now = Date.now();
    const sets = {};
    for (const mode of MODES) {
      const seen = startedIdsFor(st, mode);
      if (mode === "series") for (const sid of Object.keys(st.seriesDone || {})) seen.add(sid);
      for (const [id, exp] of Object.entries(st.seenSnooze?.[mode] || {})) if (exp > now) seen.add(String(id));
      const titles = (ids) => new Set([...ids].map((id) => canonicalId(mode, id)));
      sets[mode] = {
        seen: titles(seen),
        up: titles(st.feedback?.up?.[mode] || []),
        down: titles(st.feedback?.down?.[mode] || []),
        mine: titles(st.myList?.[mode] || []),
        skip: titles(Object.entries(st.teachSkip?.[mode] || {}).filter(([, exp]) => exp > now).map(([id]) => id)),
      };
    }
    const gateFor = (mode) => (gates[mode] ||= (() => {
      const gate = vodGateFor(st, mode);
      const ix = indexes[mode];
      // An explicitly asked-for language beats the profile's browse picks.
      const passes = (s) => (lang || gate.passes(s)) && !kidBlocked({ us_cert: vodCert(actx, mode, s) });
      const hider = makeVariantHider(ix, passes, lang ? new Set([lang]) : gate.isoSet);
      return { gate, passes, hider };
    })());
    return {
      st, profile, actx, kidBlocked,
      seen: (row) => sets[row.mode].seen.has(String(row.id)) || (row.mode === "movie" && watched.has(`movie:${row.id}`)),
      liked: (row) => sets[row.mode].up.has(String(row.id)),
      rated: (row) => sets[row.mode].up.has(String(row.id)) || sets[row.mode].down.has(String(row.id)),
      rejected: (row) => sets[row.mode].down.has(String(row.id)) || hiddenTitle(row.mode, row.id),
      mine: (row) => sets[row.mode].mine.has(String(row.id)),
      skipped: (row) => sets[row.mode].skip.has(String(row.id)),
      view(row) {
        const ix = indexes[row.mode];
        const raw = ix.byId.get(row.id);
        if (!raw) return null;
        const g = gateFor(row.mode);
        let s = g.hider.resolve(raw);
        if (!s || !g.passes(s) || g.gate.isLowQuality(s)) return null;
        // An asked-for language is a hard filter on the copy offered: a native
        // title native to it, shown as its native copy. Dubs never qualify.
        if (lang) {
          s = copyIn(ix, g, row, raw, s, lang);
          if (!s) return null;
        }
        // The title's own certificate decides, whichever copy is offered.
        if (kidBlocked({ us_cert: vodCert(actx, row.mode, raw) })) return null;
        return s;
      },
    };
  }

  // A tile may be another language copy of its title: everything a client sends
  // back, and every stored id, is read as the title's own.
  const canonicalId = (mode, id) => {
    const s = indexes[mode]?.byId.get(Number(id));
    return String(s?.isAlt && s.canonicalId ? s.canonicalId : id);
  };
  const canonicalKeys = (list) => list.map((k) => {
    const [mode, id] = String(k).split(":");
    return MODES.includes(mode) && id ? `${mode}:${canonicalId(mode, id)}` : "";
  }).filter(Boolean);

  const certOf = (row) => effCert(tmdbCache[`${row.mode}:${row.id}`]) || indexes[row.mode].byId.get(row.id)?.us_cert || "";

  function tileFor(v, row, extra = {}) {
    const s = v.view(row);
    if (!s) return null;
    const t = tmdbCache[`${row.mode}:${row.id}`];
    const tile = vodTile(v.actx, row.mode, s);
    return {
      ...tile,
      poster: tile.poster || (t?.poster_path ? `${TMDB_IMG_BASE}/w342${t.poster_path}` : null),
      us_cert: certOf(row) || tile.us_cert,
      // A string everywhere, as the apps' models have it.
      year: tile.year || row.year ? String(tile.year || row.year) : null,
      genres: row.genres.slice(0, 3),
      runtime: row.mode === "movie" ? row.runtime : null,
      rating: row.rating || null,
      ...extra,
    };
  }

  // Several people watching: the asker's view, narrowed by everyone chosen.
  // Strictest certificate (and a child's own browse picks), nothing any of
  // them has watched or turned down.
  function groupView(askerId, ids, { lang = null } = {}) {
    const base = profileView(askerId, { lang });
    if (!ids.length) return { ...base, kid: isKid(base.profile) };
    const others = ids.map((id) => profileView(id));
    // Never told to a child, nor from behind a PIN: what another adult liked.
    const likers = [base, ...others.filter((x) => isKid(x.profile) || (!isKid(base.profile) && !pinLocked(x.profile)))];
    return {
      ...base,
      kid: isKid(base.profile) || others.some((x) => isKid(x.profile)),
      rejected: (row) => base.rejected(row) || others.some((x) => x.rejected(row) || x.seen(row)),
      seen: () => false,
      liked: (row) => likers.some((x) => x.liked(row)),
      view(row) {
        const s = base.view(row);
        if (!s) return null;
        const cert = { us_cert: vodCert(base.actx, row.mode, indexes[row.mode].byId.get(row.id)) };
        return others.every((x) => !x.kidBlocked(cert) && (!isKid(x.profile) || x.view(row))) ? s : null;
      },
    };
  }

  // ── AI picks in Search ────────────────────────────────────────────────────
  const askQuota = d.createQuota({ daily: envInt("AI_ASK_DAILY", 150), minGapMs: envInt("AI_ASK_GAP_MS", 2500) });
  // When a profile's taste last changed through Swipe to teach: older cached AI
  // picks and "Worth it?" personal lines for it are stale from then on.
  const tasteChangedAt = new Map();
  const askCache = new Map(); // key -> { picks, also, summary, at }
  const askJobs = new Map(); // id -> { profileId, at, pending, body }
  let askRunning = 0;

  function sweep() {
    const now = Date.now();
    for (const [k, j] of askJobs) if (now - j.at > JOB_TTL_MS) askJobs.delete(k);
    for (const [k, c] of askCache) if (now - c.at > ASK_TTL_MS) askCache.delete(k);
    while (askJobs.size > 200) askJobs.delete(askJobs.keys().next().value);
    while (askCache.size > 200) askCache.delete(askCache.keys().next().value);
  }

  // The "like X" title, if the catalog has it and the profile may see it.
  function seedFor(spec, cat, v) {
    if (!spec.like) return null;
    const want = d.normTitle(spec.like);
    let rows = cat.byNorm.get(want);
    if (!rows && want.length >= 4) {
      for (const [name, list] of cat.byNorm) if (name.startsWith(`${want} `)) { rows = list; break; }
    }
    const row = (rows || [])
      .filter((r) => !v.kidBlocked({ us_cert: certOf(r) }))
      .sort((a, b) => b.votes - a.votes)[0];
    if (!row) return null;
    const t = tmdbCache[`${row.mode}:${row.id}`];
    return { ...row, recs: new Set([...(t?.recommendations || []), ...(t?.similar || [])]), keywords: new Set(row.keywords) };
  }

  const fits = (spec, row, opts) => d.fitsSpec(spec, { ...row, lang: spec.lang && row.langs.includes(spec.lang) ? spec.lang : row.lang, cert: certOf(row) }, opts);

  async function rankFor(spec, profileId, shown, group, open) {
    const cat = await catalog();
    const v = groupView(profileId, group.map((p) => p.id), { lang: spec.lang });
    const seed = seedFor(spec, cat, v);
    const tp = tasteProfiles[profileId]?.picks || {};
    const picks = new Set(MODES.flatMap((m) => (tp[m] || []).map((id) => `${m}:${id}`)));
    const tastes = group.map((p) => watchViewer(p));
    // A viewer's stored picks are movie ids; a series must not match one.
    const blend = (row) => (tastes.length
      ? 3 * watchingWith.groupScore({ ...row, id: row.mode === "movie" ? row.id : `s${row.id}` }, tastes)
      : 0);
    const skip = new Set(spec.others ? shown : []);
    if (seed) skip.add(`${seed.mode}:${seed.id}`);
    const now = open ? viewingContext() : null;
    const rank = (relax) => {
      const out = [];
      for (const row of cat.rows) {
        if (skip.has(`${row.mode}:${row.id}`) || v.rejected(row) || !fits(spec, row, { relax })) continue;
        if (group.length && row.mode === "movie" && row.runtime > 0 && row.runtime < 60) continue;
        const scored = d.scoreFor(spec, row, seed, picks);
        let score = scored.score;
        if (spec.lang && row.lang === spec.lang) score += 2;
        if (v.seen(row)) score -= 6;
        score += blend(row);
        // An open question: lean to the season, and leave out what is past.
        let occ = null;
        if (now) {
          const t = tmdbCache[`${row.mode}:${row.id}`];
          if (viewingLib.offSeason(viewing, now, t)) continue;
          occ = viewingLib.occasionFor(viewing, now, t);
          if (occ) score += 1 + 4 * occ.strength;
        }
        out.push({ row, score, reasons: scored.reasons, occ });
      }
      return out.sort((a, b) => b.score - a.score);
    };
    let ranked = rank(false);
    if (ranked.length < 8 && spec.genres.length) {
      const have = new Set(ranked.map((r) => r.row));
      ranked = ranked.concat(rank(true).filter((r) => !have.has(r.row)));
    }
    // Only as many as are needed are gated (the variant gate is the dear part).
    const pool = [];
    const titles = new Set();
    for (const r of ranked) {
      if (pool.length >= POOL) break;
      const key = `${r.row.mode}:${d.normTitle(r.row.title)}:${r.row.year}`;
      if (titles.has(key) || !v.view(r.row)) continue;
      titles.add(key);
      pool.push(r);
    }
    return { cat, v, seed, pool, skip };
  }

  const localResults = (spec, ctx, n) => ctx.pool.slice(0, n)
    .map((r) => tileFor(ctx.v, r.row, { reason: r.occ ? `In time for ${r.occ.name}` : d.localReason(spec, r.row, ctx.seed, r.reasons) }))
    .filter(Boolean);

  // The model's answer, held to the catalog and to what was asked.
  function aiResults(spec, ctx, answer) {
    const byRef = new Map(ctx.pool.map((r) => [d.refOf(r.row), r.row]));
    const used = new Set();
    const out = [];
    const add = (row, reason) => {
      const key = `${row.mode}:${row.id}`;
      if (used.has(key) || ctx.skip.has(key) || ctx.v.rejected(row)) return;
      const tile = tileFor(ctx.v, row, { reason: d.sanitizeLine(reason, 120) });
      if (!tile) return;
      used.add(key);
      out.push(tile);
    };
    for (const p of answer.picks || []) {
      const row = byRef.get(String(p.id));
      if (row) add(row, p.reason);
    }
    // Titles it named from memory count only when the catalog has them.
    for (const a of answer.also || []) {
      const rows = (ctx.cat.byNorm.get(d.normTitle(a.title)) || [])
        .filter((r) => !a.year || !r.year || Math.abs(r.year - a.year) <= 1)
        .filter((r) => fits(spec, r, { relax: true }))
        .sort((x, y) => y.votes - x.votes);
      if (rows[0]) add(rows[0], a.reason);
    }
    return out.slice(0, 18);
  }

  async function examplesFor(profileId, hasKids) {
    const v = profileView(profileId);
    if (isKid(v.profile)) {
      return ["A funny animated movie", "An adventure under 2 hours", "A series about animals", "Something the whole family can watch"];
    }
    const cat = await catalog();
    let liked = null;
    for (const mode of ["series", "movie"]) {
      const ids = [...(v.st.feedback?.up?.[mode] || []).slice(-3).reverse(), ...(v.st.recents?.[mode] || []).slice(0, 3)];
      for (const id of ids) {
        const row = cat.byKey.get(`${mode}:${id}`);
        if (row && row.title.length <= 28) { liked = row.title; break; }
      }
      if (liked) break;
    }
    return [
      liked ? `Something like ${liked}, but not too grim` : "Something tense, under 2 hours, not too grim",
      "A feel-good Hindi movie for tonight",
      "A short crime series from the last few years",
      hasKids ? "Movie night with the kids" : "Something the whole family can watch",
    ];
  }

  app.get("/api/ask", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!ready()) return notReady(res);
      const available = isOwnerAccount(currentAccount());
      const options = watchOptions(req);
      res.json({
        ...options,
        available,
        ai: aiOn(),
        examples: available ? await examplesFor(req.profileId, options.profiles.some((p) => p.kid)) : [],
      });
    } catch (e) { next(e); }
  });

  app.post("/api/ask", json, async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!ready()) return notReady(res);
      const body = req.body || {};
      const own = householdProfiles(req);
      const wanted = new Set(Array.isArray(body.with) ? body.with.map(String) : []);
      const chosen = new Set(own.filter((p) => wanted.has(p.id)).map((p) => p.id));
      let turns = d.cleanTurns(body.turns);
      // Only "who is watching" and no words: a film for those people.
      if (!turns.length && chosen.size) turns = ["movie night"];
      if (!turns.length) return res.status(400).json({ error: "turns required" });
      const last = turns[turns.length - 1];
      // A title in the catalog is always a new search, however it starts.
      if (turns.length > 1 && (!d.isRefinement(last) || (await catalog()).byNorm.has(d.normTitle(last)))) turns = [last];

      // `auto`: a search the person submitted (`idle` false), or one they paused
      // on (`idle` true: only a description is answered, docs/DISCOVER.md).
      // Answered when the words describe what to watch, read like a request, or
      // (submitted only) the instant results (`hits`, `people`) came up nearly empty.
      const idle = body.idle === true;
      if (body.auto === true && turns.length === 1) {
        const cat = await catalog();
        const q = turns[0];
        const named = cat.byNorm.has(d.normTitle(q));
        const weak = !idle && /\s/.test(q.trim()) && !(Number(body.hits) >= 3) && !(Number(body.people) > 0);
        const answer = !named && !(idle && Number(body.turns?.length) > 1) && (searchIsDescriptive(q) || (!idle && (d.looksLikeRequest(q) || weak)));
        if (!answer) {
          return res.json({ skipped: true, turns, ask_id: null, pending: false, results: [], suggestions: [] });
        }
      }
      const skip = (retry) => res.json({ skipped: true, retry: !!retry, turns, ask_id: null, pending: false, results: [], suggestions: [] });

      const names = own.map((p) => ({ id: p.id, nick: p.nick, kid: !!p.kidsBirthYear }));
      let mentionsKids = false;
      const words = turns.map((t) => {
        const w = d.watchersIn(t, names);
        for (const id of w.ids) {
          chosen.add(id);
          if (names.find((p) => p.id === id).kid) mentionsKids = true;
        }
        return w.rest;
      });
      // "with the kids" also counts the person asking.
      if (chosen.size && !wanted.size && req.profileId) chosen.add(req.profileId);
      const group = own.filter((p) => chosen.has(p.id));
      // Remember which adult this profile watches with (Home's "For you two", docs/DISCOVER.md).
      if (wanted.size && req.profileId && !isKid(findProfile(req.profileId))) {
        const adults = group.filter((p) => p.id !== req.profileId && !isKid(p)).map((p) => p.id);
        if (adults.length) {
          const st = getProfileState(req.profileId);
          st.watchWith = { ids: adults.slice(0, 4), at: Date.now() };
          scheduleUserStateSave();
        }
      }
      const shown = (Array.isArray(body.shown) ? body.shown : []).filter((x) => /^(movie|series):\d{1,17}$/.test(x)).slice(-120);
      const shownTitles = canonicalKeys(shown);
      const spec = d.parseAsk(words);
      // The real children's certificates apply instead of the family-only list.
      if (mentionsKids) spec.kids = false;
      const maxRuntime = Number(body.max_runtime) > 0 ? Math.round(Number(body.max_runtime)) : null;
      const language = watchOptions(req).languages.some((l) => l.code === body.language) ? body.language : null;
      spec.maxRuntime ||= maxRuntime;
      spec.lang ||= language;
      const profileId = req.profileId;
      const now = viewingContext();
      const ctx = await rankFor(spec, profileId, shownTitles, group, viewingLib.openRequest(viewing, spec, turns));
      const watching = group.length ? `with ${group.map((p) => p.nick).join(" + ")}` : "";
      const langName = spec.lang ? (d.LANG_NAMES[spec.lang] || spec.lang) : "";
      const understood = (text) => [text && langName && !text.toLowerCase().includes(langName.toLowerCase()) ? `${text} · ${langName}` : text, watching].filter(Boolean).join(" · ");
      // Few titles in the asked-for language: say so rather than fill with others.
      const fewNote = (n) => (spec.lang && n < 6 ? (n ? `Only ${n} ${langName} title${n === 1 ? "" : "s"} match.` : `No ${langName} titles match.`) : null);
      const base = { skipped: false, turns, understood: understood(d.describeSpec(spec)), suggestions: d.followUps(spec) };
      const local = localResults(spec, ctx, 12);
      const answerLocal = (note) => res.json({ ...base, ask_id: null, pending: false, source: "local", note: note || fewNote(local.length), results: local });
      if (!aiOn() || !ctx.pool.length) return idle ? skip(true) : answerLocal();
      const key = crypto.createHash("sha1").update(JSON.stringify([profileId, ctx.v.profile?.kidsBirthYear || 0, turns, spec.others ? shown : [], group.map((p) => [p.id, p.kidsBirthYear || 0]), spec.maxRuntime, spec.lang, now.date, now.partOfDay, tasteChangedAt.get(profileId) || 0])).digest("hex");
      const finish = (answer) => {
        const picked = aiResults(spec, ctx, answer);
        if (!picked.length) return { ...base, source: "local", note: fewNote(local.length), results: local };
        return { ...base, understood: understood(d.sanitizeLine(answer.summary, 100) || d.describeSpec(spec)), source: "ai", note: fewNote(Math.max(picked.length, ctx.pool.length)), results: picked };
      };
      sweep();
      const hit = askCache.get(key);
      if (hit) return res.json({ ...finish(hit), ask_id: null, pending: false });
      if (askRunning >= 2 || !askQuota.take(profileId)) return idle ? skip(true) : answerLocal("Showing quick matches. Try again in a moment for a closer look.");
      const id = crypto.randomBytes(12).toString("hex");
      const job = { profileId, at: Date.now(), pending: true, body: null };
      askJobs.set(id, job);
      askRunning++;
      const liked = ctx.cat.rows.filter((r) => ctx.v.liked(r) && ctx.v.view(r)).slice(0, 12).map((r) => r.title);
      Promise.resolve()
        .then(() => ai.askPicks({
          turns,
          kid: ctx.v.kid,
          group: group.length > 1,
          liked,
          calendar: viewingLib.describe(now),
          language: langName || null,
          candidates: ctx.pool.map((r) => ({ id: d.refOf(r.row), line: d.candidateLine({ ...r.row, lang: spec.lang || r.row.lang, cert: certOf(r.row) }) })),
        }))
        .catch(() => null)
        .then((answer) => {
          if (answer) askCache.set(key, { ...answer, at: Date.now() });
          job.body = answer
            ? finish(answer)
            : { ...base, source: "local", note: fewNote(local.length) || "Couldn't think harder just now. These are quick matches.", results: local };
        })
        .catch((e) => {
          console.warn(`[discover] ask failed: ${e.message}`);
          job.body = { ...base, source: "local", note: null, results: local };
        })
        .finally(() => { job.pending = false; askRunning--; });
      res.json({ ...base, ask_id: id, pending: true, source: "local", note: null, results: local });
    } catch (e) { next(e); }
  });

  app.get("/api/ask/:id([a-f0-9]{24})", (req, res) => {
    res.set("Cache-Control", "no-store");
    const job = askJobs.get(req.params.id);
    if (!job || job.profileId !== req.profileId) return res.status(404).json({ error: "gone" });
    if (job.pending) return res.json({ pending: true });
    res.json({ ...job.body, ask_id: req.params.id, pending: false });
  });

  // ── Swipe to teach ────────────────────────────────────────────────────────
  app.get("/api/teach", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!ready()) return notReady(res);
      const cat = await catalog();
      // `language=<iso>` = that language only (native titles, no dubs); anything else = mixed.
      const asked = /^[a-z]{2,3}$/.test(String(req.query.language || "")) ? String(req.query.language) : null;
      const v = profileView(req.profileId, { lang: asked });
      const exclude = new Set(canonicalKeys(String(req.query.exclude || "").split(",").slice(0, 300)));
      const signals = new Map();
      let rated = 0;
      const cands = [];
      for (const row of cat.rows) {
        if (v.rated(row) || v.seen(row)) {
          if (v.rated(row)) rated++;
          for (const k of [`g:${row.genres[0] || "other"}`, `l:${row.lang}`]) signals.set(k, (signals.get(k) || 0) + 1);
          continue;
        }
        if (row.votes < 50 || exclude.has(`${row.mode}:${row.id}`) || v.rejected(row)) continue;
        if (asked && row.lang !== asked) continue;
        if (v.skipped(row)) continue;
        cands.push(row);
      }
      // The profile's own languages (onboarded picks, else its busiest by history).
      const picked = [...(vodGateFor(v.st, "movie").isoSet || [])];
      const hist = [...signals].filter(([k]) => k.startsWith("l:") && k !== "l:null").sort((a, b) => b[1] - a[1]).map(([k]) => k.slice(2));
      const langs = picked.length ? picked : hist.slice(0, 3);
      // Gate lazily, per language so a small one is not crowded out by the
      // best-known titles of a big one: up to 300 each, best known first.
      const byLang = new Map();
      for (const row of cands.sort((a, b) => b.votes - a.votes)) {
        const l = row.lang || "";
        const list = byLang.get(l) || (byLang.set(l, []), byLang.get(l));
        if (list.length < 300 && v.view(row)) list.push(row);
      }
      const visible = [...byLang.values()].flat();
      const items = [];
      for (const row of d.chooseTeach(visible, { signals, n: 24, langs, lang: asked })) {
        const tile = tileFor(v, row, { plot: d.sanitizeLine(row.plot, 220) });
        if (tile && (tile.poster || tile.icon)) items.push(tile);
      }
      // Chips: the profile's languages, busiest first, only ones with titles to ask about.
      const here = new Map();
      for (const row of visible) here.set(row.lang, (here.get(row.lang) || 0) + 1);
      const present = [...here].sort((x, y) => y[1] - x[1]).map(([l]) => l);
      // A profile with no languages picked and no history yet still gets chips for what the catalog has.
      const order = [...new Set([...langs, ...hist, ...(langs.length || hist.length ? [] : present)])].filter((l) => LANG_NAMES_OK(l) && present.includes(l));
      const languages = order.map((code) => ({ code, name: d.LANG_NAMES[code] || code }));
      const out = { items, rated, languages, language: asked || "mixed" };
      if (asked && items.length < 12) out.note = items.length
        ? `Only ${items.length} ${d.LANG_NAMES[asked] || asked} titles left to ask about.`
        : `No ${d.LANG_NAMES[asked] || asked} titles left to ask about.`;
      res.json(out);
    } catch (e) { next(e); }
  });

  // { mode, id, answer: yes|no|seen|watch } -> { ok, before }, or { mode, id,
  // restore: before } to undo it.
  app.post("/api/teach/answer", json, (req, res) => {
    const { mode, id, answer, restore } = req.body || {};
    if (!MODES.includes(mode) || !/^\d{1,17}$/.test(String(id))) return res.status(400).json({ error: "bad request" });
    if (restore === undefined && !d.TEACH_ANSWERS.has(answer)) return res.status(400).json({ error: "bad answer" });
    const profile = findProfile(req.profileId);
    const s = indexes[mode]?.byId.get(Number(id));
    if (!s || makeKidsBlocker(profile)({ us_cert: vodCert(currentAccount(), mode, s) })) return res.status(404).json({ error: "not_found" });
    const st = getProfileState(req.profileId);
    if (restore !== undefined) d.restoreAnswer(st, mode, id, restore);
    const before = restore === undefined ? d.applyAnswer(st, mode, id, answer) : null;
    // A tab that loaded before the add must not erase it on its next whole-list save.
    if (answer === "watch" && restore === undefined) notePendingListAdd(req.profileId, "myList", mode, Number(id));
    // Undoing a Watch Later add: the pending re-merge must not put it back on the next list save.
    if (restore !== undefined && restore?.list !== true) dropPendingListAdd(req.profileId, "myList", mode, Number(id));
    if (answer !== "skip") tasteChangedAt.set(req.profileId, Date.now());
    scheduleUserStateSave();
    const now = d.feedbackSnapshot(st, mode, id);
    res.json({ ok: true, before, now });
  });

  // ── Worth it? ─────────────────────────────────────────────────────────────
  const worthFile = path.join(DATA_DIR, "worth-cache.json");
  const worth = (() => {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(worthFile, "utf8")); } catch {}
    return { titles: raw?.titles || {}, why: raw?.why || {} };
  })();
  const saveWorth = makeJsonSaver(worthFile, worth, "worth-cache");
  const worthQuota = d.createQuota({ daily: envInt("AI_VERDICT_DAILY", 200), minGapMs: envInt("AI_VERDICT_GAP_MS", 1000) });
  const worthRunning = new Map(); // job key -> title key
  const worthFailed = new Map(); // job key -> at

  function trim(obj, max) {
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length - max; i++) delete obj[keys[i]];
  }

  // A note written by an older version of this code counts as not written.
  const current = (entry) => (entry?.ver === d.WORTH_VERSION ? entry : null);

  // Asks the model, and once more for a shorter note if `shape` cannot use the
  // answer. null when there is still nothing usable.
  async function askNote(facts, taste, shape) {
    for (const shorter of [false, true]) {
      const raw = await ai.titleVerdict({ facts, taste, shorter });
      if (!raw) return null;
      const out = shape(raw);
      if (out !== null) return out;
    }
    return null;
  }

  // Taste summary plus only the liked titles that resemble `facts`; never a
  // fixed list, or the model names the same one on every title.
  function tasteLine(profileId, facts) {
    const summary = tasteProfiles[profileId]?.summary || "";
    const st = getProfileState(profileId);
    const liked = [];
    for (const mode of MODES) {
      for (const id of (st.feedback?.up?.[mode] || []).slice(-40)) {
        const c = tmdbCache[`${mode}:${id}`];
        if (c?.tmdb_title) liked.push({ title: c.tmdb_title, mode: mode === "series" ? "series" : "film", genres: c.genres, language: c.original_language, keywords: c.keywords });
      }
    }
    const near = d.likedShortlist(liked, facts);
    if (!summary && !liked.length) return "";
    const closest = near.length
      ? `Liked titles close to this one (name one only if it truly helps, never several): ${near.join(", ")}.`
      : "No liked title is close to this one: name no title, speak in genres and tone.";
    return `${summary.slice(0, 300)} ${closest}`.trim();
  }

  app.get("/api/worth/:mode(movie|series|disk)/:id(\\d{1,17})", (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const { mode } = req.params;
      const none = () => res.json({ status: "none" });
      const actx = currentAccount();
      const s = indexes[mode]?.byId.get(Number(req.params.id));
      if (!s) return indexes[mode]?.ready ? res.status(404).json({ error: "not_found" }) : notReady(res);
      const profile = findProfile(req.profileId);
      if (makeKidsBlocker(profile)({ us_cert: vodCert(actx, mode, s) })) return res.status(404).json({ error: "not_found" });
      if (!isOwnerAccount(actx)) return none();
      const t = tmdbCache[`${mode}:${s.id}`];
      if (!t || t.source === "no-match" || !t.tmdb_id || !String(t.plot || "").trim()) return none();
      const kid = isKid(profile);
      const titleKey = `${t.tmdb_kind || (mode === "series" ? "tv" : "movie")}:${t.tmdb_id}`;
      const stored = current(worth.titles[titleKey]);
      const why = !kid ? current(worth.why[req.profileId]?.[titleKey]) : null;
      const whyFresh = why && Date.now() - why.at < WHY_TTL_MS && why.at > (tasteChangedAt.get(req.profileId) || 0);
      const ready = () => {
        const view = d.verdictView(stored.v, { kid, whyYou: whyFresh ? why.text : "" });
        return view ? res.json({ status: "ready", ai: true, ...view }) : none();
      };
      const taste = kid ? "" : tasteLine(req.profileId, { mode: mode === "series" ? "series" : "film", genres: t.genres, language: t.original_language, keywords: t.keywords });
      const needsWhy = !!taste && !whyFresh;
      if (req.query.peek === "1") {
        if (stored && !needsWhy) return ready();
        return res.json({ status: stored || ai.aiEnabled() ? "available" : "none" });
      }
      if (stored && (!needsWhy || !ai.aiEnabled())) return ready();
      if (!ai.aiEnabled()) return none();
      const jobKey = needsWhy ? `${titleKey}:${req.profileId}` : titleKey;
      if (worthRunning.has(jobKey)) return res.json({ status: "pending" });
      const failedAt = worthFailed.get(jobKey);
      if (failedAt && Date.now() - failedAt < FAIL_MS) return stored ? ready() : res.json({ status: "error" });
      if (worthRunning.size >= 2) return stored ? ready() : res.json({ status: "pending" });
      // Someone else is writing this title's shared note: wait for theirs.
      if (!stored && [...worthRunning.values()].includes(titleKey)) return res.json({ status: "pending" });
      const profileId = req.profileId;
      if (!worthQuota.take(stored ? `why:${profileId}` : profileId)) return stored ? ready() : res.json({ status: "limited" });
      worthRunning.set(jobKey, titleKey);
      const facts = {
        kind: mode === "series" ? "series" : "film",
        title: t.tmdb_title || cleanPanelTitle(s.name),
        year: t.year || s.year || null,
        genres: t.genres || [],
        certificate: effCert(t) || null,
        language: d.LANG_NAMES[t.original_language] || t.original_language || null,
        keywords: (t.keywords || []).slice(0, 15),
        premise: String(t.plot).slice(0, 700),
      };
      const failed = () => {
        if (worthFailed.size > 500) worthFailed.clear();
        worthFailed.set(jobKey, Date.now());
      };
      // The shared note is written without anyone's taste, because everyone
      // (kids included) reads it. "Why you" is a second, private call.
      (async () => {
        if (!current(worth.titles[titleKey])) {
          const v = await askNote(facts, "", d.shapeVerdict);
          if (!v) return failed();
          worth.titles[titleKey] = { v, at: Date.now(), ver: d.WORTH_VERSION };
          trim(worth.titles, 5000);
          saveWorth();
        }
        if (!needsWhy) return;
        if (!stored && !worthQuota.take(`why:${profileId}`)) return failed();
        const text = await askNote(facts, taste, d.shapeWhyYou);
        if (text === null) return failed();
        (worth.why[profileId] ||= {})[titleKey] = { text, at: Date.now(), ver: d.WORTH_VERSION };
        trim(worth.why[profileId], 300);
        saveWorth();
      })()
        .catch((e) => { failed(); console.warn(`[discover] verdict failed: ${e.message}`); })
        .finally(() => worthRunning.delete(jobKey));
      res.json({ status: "pending" });
    } catch (e) { next(e); }
  });

  // ── Surprise trailer reel ─────────────────────────────────────────────────
  app.get("/api/reel", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!ready()) return notReady(res);
      const cat = await catalog();
      const v = profileView(req.profileId);
      const exclude = new Set(canonicalKeys(String(req.query.exclude || "").split(",").slice(0, 200)));
      const tp = tasteProfiles[req.profileId]?.picks || {};
      const picks = new Set(MODES.flatMap((m) => (tp[m] || []).map((id) => `${m}:${id}`)));
      const likedGenres = new Map();
      for (const row of cat.rows) if (v.liked(row)) for (const g of row.genres) likedGenres.set(g, (likedGenres.get(g) || 0) + 1);
      const year = new Date().getFullYear();
      const now = viewingContext();
      const scored = [];
      for (const row of cat.rows) {
        if (!row.trailerKey || row.votes < 20) continue;
        if (exclude.has(`${row.mode}:${row.id}`) || v.seen(row) || v.rated(row) || v.rejected(row) || v.mine(row)) continue;
        let score = row.rating * 0.4 + Math.log10(row.votes + 1);
        if (picks.has(`${row.mode}:${row.id}`)) score += 5;
        score += Math.min(3, row.genres.reduce((n, g) => n + (likedGenres.get(g) || 0), 0) * 0.5);
        if (row.year >= year - 1) score += 1.5;
        const meta = tmdbCache[`${row.mode}:${row.id}`];
        if (viewingLib.offSeason(viewing, now, meta)) continue;
        score += 2 * (viewingLib.occasionFor(viewing, now, meta)?.strength || 0);
        scored.push({ row, score, genres: row.genres, key: row.trailerKey });
      }
      scored.sort((a, b) => b.score - a.score);
      const cached = [];
      const wanted = [];
      let looked = 0;
      let checked = 0;
      for (const c of scored) {
        // has() is a stat on the disk: bounded, like the rest.
        if (cached.length >= 60 || looked >= 600 || ++checked > 3000) break;
        const has = trailerCache.has(c.key);
        if (!has && wanted.length >= 12) continue;
        looked++;
        if (!v.view(c.row) || !trailerAllowKey(c.key, req)) continue;
        if (has) cached.push(c);
        else if (!trailerCache.isNegative(c.key)) wanted.push(c);
      }
      // Fetch a few more for next time (trailers only, never the provider).
      if (cached.length < 24 && wanted.length) trailerPrefetch.enqueue(wanted.map((c) => ({ key: c.key, trailerKey: c.key })));
      const items = [];
      for (const c of d.chooseReel(cached, { n: 8 })) {
        const t = tmdbCache[`${c.row.mode}:${c.row.id}`];
        const tile = tileFor(v, c.row, {
          title: c.row.title,
          plot: d.sanitizeLine(c.row.plot, 180),
          backdrop: t?.backdrop_path ? `${TMDB_IMG_BASE}/w1280${t.backdrop_path}` : null,
          trailer_key: c.key,
          url: `/api/trailer/${c.key}.mp4?cached=1`,
          reason: picks.has(`${c.row.mode}:${c.row.id}`) ? "Picked for you" : c.row.genres.slice(0, 2).join(" · "),
        });
        if (tile) items.push(tile);
      }
      res.json({ items, preparing: items.length ? 0 : wanted.length });
    } catch (e) { next(e); }
  });
  // ── Trailer feed (phone, full-screen vertical) ────────────────────────────
  // A page of trailers for the profile: new releases, taste picks and titles
  // in its own languages, taken in turn (d.chooseFeed). Never what it has seen,
  // rated, hidden, put on Watch Later or skipped; nothing a kid may not see.
  // Cached trailers first; a few not yet fetched may follow (cached:false) when
  // the cache is thin, and the rest are queued for the background prefetch.
  const FEED_MAX = 15;
  const FEED_UNCACHED_MAX = 2;
  const FRESH_DAYS = { movie: 120, series: 90 };
  app.get("/api/trailer-feed", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!ready()) return notReady(res);
      const cat = await catalog();
      const v = profileView(req.profileId);
      const want = Math.max(1, Math.min(FEED_MAX, Math.floor(Number(req.query.n)) || 8));
      const exclude = new Set(canonicalKeys(String(req.query.exclude || "").split(",").slice(0, 300)));
      const tp = tasteProfiles[req.profileId]?.picks || {};
      const picks = new Set(MODES.flatMap((m) => (tp[m] || []).map((id) => `${m}:${id}`)));
      const likedGenres = new Map();
      for (const row of cat.rows) if (v.liked(row)) for (const g of row.genres) likedGenres.set(g, (likedGenres.get(g) || 0) + 1);
      const native = new Set([...(vodGateFor(v.st, "movie").isoSet || [])].filter((l) => l && l !== "en"));
      const year = new Date().getFullYear();
      const now = viewingContext();
      const nowMs = Date.now();
      const all = [];
      for (const row of cat.rows) {
        if (!row.trailerKey || exclude.has(`${row.mode}:${row.id}`)) continue;
        if (v.seen(row) || v.rated(row) || v.rejected(row) || v.mine(row) || v.skipped(row)) continue;
        const meta = tmdbCache[`${row.mode}:${row.id}`];
        const rel = Date.parse(meta?.release_date || "");
        const age = Number.isFinite(rel) ? (nowMs - rel) / 86_400_000 : null;
        const fresh = age !== null && age >= 0 && age <= FRESH_DAYS[row.mode];
        if (!fresh && row.votes < 20) continue;
        if (viewingLib.offSeason(viewing, now, meta)) continue;
        let score = row.rating * 0.4 + Math.log10(row.votes + 1);
        if (picks.has(`${row.mode}:${row.id}`)) score += 5;
        score += Math.min(3, row.genres.reduce((n, g) => n + (likedGenres.get(g) || 0), 0) * 0.5);
        if (row.year >= year - 1) score += 1.5;
        score += 2 * (viewingLib.occasionFor(viewing, now, meta)?.strength || 0);
        all.push({ row, fresh, age, score, key: row.trailerKey, uid: `${row.mode}:${row.tmdbId}`, genres: row.genres });
      }
      // Gate lazily, best first: has() is a stat on the disk, view() a catalog lookup.
      const cached = [];
      const wanted = [];
      const bucketsOf = (c) => [c.fresh && "fresh", native.has(c.row.lang) && "native", "picks"].filter(Boolean);
      all.sort((a, b) => b.score - a.score);
      let looked = 0;
      let checked = 0;
      for (const c of all) {
        if (cached.length >= 120 || looked >= 900 || ++checked > 3000) break;
        const has = trailerCache.has(c.key);
        if (!has && (wanted.length >= 16 || trailerCache.isNegative(c.key))) continue;
        looked++;
        if (!v.view(c.row) || !trailerAllowKey(c.key, req)) continue;
        (has ? cached : wanted).push(c);
      }
      const split = (list) => {
        const out = { fresh: [], picks: [], native: [] };
        for (const c of list) {
          // Newest first inside "new": a day older counts for less.
          const cand = c.fresh ? { ...c, score: c.score + Math.max(0, 6 - c.age / 20) } : c;
          for (const b of bucketsOf(c)) out[b].push(cand);
        }
        return out;
      };
      let chosen = d.chooseFeed(split(cached), { n: want });
      let extra = 0;
      if (chosen.length < want && wanted.length) {
        const more = d.chooseFeed(split(wanted), { n: Math.min(FEED_UNCACHED_MAX, want - chosen.length) });
        extra = more.length;
        chosen = chosen.concat(more.map((c) => ({ ...c, uncached: true })));
      }
      if (wanted.length && cached.length < 24) trailerPrefetch.enqueue(wanted.map((c) => ({ key: c.key, trailerKey: c.key })));
      const items = [];
      for (const c of chosen) {
        const t = tmdbCache[`${c.row.mode}:${c.row.id}`];
        const lang = c.row.lang && d.LANG_NAMES[c.row.lang] ? d.LANG_NAMES[c.row.lang] : null;
        const tile = tileFor(v, c.row, {
          title: c.row.title,
          plot: d.sanitizeLine(c.row.plot, 180),
          backdrop: t?.backdrop_path ? `${TMDB_IMG_BASE}/w1280${t.backdrop_path}` : null,
          trailer_key: c.key,
          url: c.uncached ? `/api/trailer/${c.key}.mp4` : `/api/trailer/${c.key}.mp4?cached=1`,
          preview: `/api/trailer/${c.key}/preview.mp4`,
          cached: !c.uncached,
          language: lang,
          release_date: t?.release_date || null,
          source: c.bucket,
          reason: c.fresh ? "New" : picks.has(`${c.row.mode}:${c.row.id}`) ? "Picked for you" : c.row.genres.slice(0, 2).join(" · "),
        });
        if (tile) items.push(tile);
      }
      res.json({ items, preparing: items.length ? 0 : wanted.length, uncached: extra });
    } catch (e) { next(e); }
  });
  // ── Lists and "For you two" (docs/DISCOVER.md) ─────────────────────────────
  // A snapshot that is ready now, or null (and one is being built).
  function catalogNow() {
    if (!isOwnerAccount(currentAccount())) return null;
    const same = snap && snap.movie === indexes.movie.byId && snap.series === indexes.series.byId && snap.size === indexes.movie.byId.size + indexes.series.byId.size;
    if (!same || (snap.version !== tmdbVersion() && Date.now() - snap.at >= SNAPSHOT_MS)) catalog().catch(() => {});
    return snap && same ? snap : null;
  }
  const todayStr = () => viewingContext().date;
  const modeOf = (q) => (q === "series" ? "series" : "movie");
  const languagesOf = (req) => watchOptions(req).languages.map((l) => l.code);
  const rankCache = new Map(); // snapshot|list|mode -> [{ row, note }]
  function ranked(cat, def, mode) {
    const key = `${cat.at}|${def.id}|${mode}`;
    let hit = rankCache.get(key);
    if (!hit) {
      if (rankCache.size > 60) rankCache.clear();
      hit = curated.rowsFor(def, cat.rows, mode);
      rankCache.set(key, hit);
    }
    return hit;
  }
  // One list for one profile: what it may be offered, watched ones apart.
  function listFor(cat, def, mode, v) {
    const all = [];
    let hiddenWatched = 0;
    const seenTitles = new Set();
    for (const { row, note } of ranked(cat, def, mode)) {
      if (v.rejected(row)) continue;
      const key = `${row.mode}:${d.normTitle(row.title)}:${row.year}`;
      if (seenTitles.has(key) || !native(v, row)) continue;
      seenTitles.add(key);
      const watched = v.seen(row);
      if (watched) hiddenWatched++;
      all.push({ row, note, watched });
    }
    return { all, unwatched: all.filter((x) => !x.watched), hiddenWatched };
  }
  // The copy offered must be the title's own language (or untagged): a dub into another
  // language never counts (docs/DISCOVER.md).
  const native = (v, row) => {
    const s = v.view(row);
    if (!s) return null;
    const sl = streamLang(s);
    return !sl || sl === row.lang || sl === "multi" ? s : null;
  };
  const listTile = (v, x) => tileFor(v, x.row, { reason: x.note, watched: x.watched || undefined });

  app.get("/api/curated-lists", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!req.profileId) return res.status(401).json({ error: "profile required" });
      if (!ready()) return notReady(res);
      const available = isOwnerAccount(currentAccount());
      if (!available) return res.json({ available: false, lists: [] });
      const cat = await catalog();
      const v = profileView(req.profileId);
      const lists = [];
      for (const def of curated.definitions(languagesOf(req))) {
        const counts = {}, totals = {};
        for (const mode of def.modes) {
          const l = listFor(cat, def, mode, v);
          counts[mode] = l.unwatched.length;
          totals[mode] = l.all.length;
        }
        if (!Object.values(totals).some((n) => n >= 4)) continue;
        lists.push({ id: def.id, title: def.title, blurb: def.blurb, modes: def.modes.filter((m) => totals[m] >= 4), counts, totals });
      }
      res.json({ available: true, lists });
    } catch (e) { next(e); }
  });

  app.get("/api/curated-lists/:id([a-z-]{3,24})", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!req.profileId) return res.status(401).json({ error: "profile required" });
      if (!ready()) return notReady(res);
      const cat = await catalog();
      const def = curated.definitions(languagesOf(req)).find((x) => x.id === req.params.id);
      if (!def || !isOwnerAccount(currentAccount())) return res.status(404).json({ error: "no such list" });
      const mode = def.modes.includes(req.query.mode) ? req.query.mode : def.modes[0];
      const includeWatched = req.query.include_watched === "1";
      const v = profileView(req.profileId);
      const l = listFor(cat, def, mode, v);
      const items = (includeWatched ? l.all : l.unwatched).map((x) => listTile(v, x)).filter(Boolean);
      res.json({ id: def.id, title: def.title, blurb: def.blurb, mode, modes: def.modes, include_watched: includeWatched, total: items.length, hidden_watched: includeWatched ? 0 : l.hiddenWatched, items });
    } catch (e) { next(e); }
  });

  // "For you two": a standing rail for two adults, from the same blend Ask's
  // "watching with" uses. Never for a child, and never when the account has a PIN
  // lock (another adult's taste stays private); the partner is the adult this
  // profile last chose in Ask, else the only other adult.
  function forYouTwo(req, mode, cat) {
    const profile = findProfile(req.profileId);
    if (!profile) return { available: false, reason: "no_profile" };
    if (isKid(profile)) return { available: false, reason: "kid" };
    if (pinLocked(profile)) return { available: false, reason: "pin_lock" };
    const found = curated.partnerFor({
      asker: profile, adults: householdProfiles(req), remembered: getProfileState(profile.id).watchWith, accountLocked: false,
    });
    if (!found) return { available: false, reason: "no_partner" };
    const partner = found.partner;
    const vA = profileView(profile.id), vB = profileView(partner.id);
    const tA = watchViewer(profile), tB = watchViewer(partner);
    const scored = [];
    for (const row of cat.rows) {
      if (row.mode !== mode || row.votes < 100 || row.rating < 6.3) continue;
      if (mode === "movie" && row.runtime > 0 && row.runtime < 60) continue;
      if (vA.rejected(row) || vB.rejected(row) || vA.seen(row) || vB.seen(row)) continue;
      const ref = { ...row, id: mode === "movie" ? row.id : `s${row.id}` };
      scored.push({ row, score: watchingWith.groupScore(ref, [tA, tB]) });
    }
    scored.sort((a, b) => b.score - a.score);
    const items = [];
    const titles = new Set();
    const perGenre = new Map();
    let looked = 0;
    for (const x of scored) {
      if (items.length >= 20 || ++looked > 400) break;
      const g = x.row.genres[0] || "";
      const key = `${x.row.mode}:${d.normTitle(x.row.title)}:${x.row.year}`;
      if (titles.has(key) || (perGenre.get(g) || 0) >= 5) continue;
      // Both profiles' own language and certificate gates, native language only.
      if (!native(vA, x.row) || !native(vB, x.row)) continue;
      const tile = tileFor(vA, x.row, { reason: curated.pairReason(x.row, tA, tB) });
      if (!tile) continue;
      titles.add(key);
      perGenre.set(g, (perGenre.get(g) || 0) + 1);
      items.push(tile);
    }
    return {
      available: true, partner: { id: partner.id, nick: partner.nick }, remembered: found.remembered,
      on_home: curated.onHome(found, viewingContext().partOfDay), items,
    };
  }

  app.get("/api/for-you-two", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (!req.profileId) return res.status(401).json({ error: "profile required" });
      if (!ready()) return notReady(res);
      if (!isOwnerAccount(currentAccount())) return res.json({ available: false, reason: "not_owner", items: [] });
      const out = forYouTwo(req, modeOf(req.query.mode), await catalog());
      res.json({ items: [], ...out });
    } catch (e) { next(e); }
  });

  // ── Trending now, and collections by country and era (docs/DISCOVER.md) ──────
  const trendPrefsFile = path.join(DATA_DIR, "trend-prefs.json");
  const trendPrefs = (() => { try { return JSON.parse(fs.readFileSync(trendPrefsFile, "utf8")) || {}; } catch { return {}; } })();
  const saveTrendPrefs = makeJsonSaver(trendPrefsFile, trendPrefs, "trend-prefs");
  let freshVersion = 0; // bumps when TMDB lists land, so cached rails and shelves are remade
  const trendStore = tmdbFresh ? trending.createStore({ file: path.join(DATA_DIR, "trending-cache.json"), makeSaver: makeJsonSaver, fetchJson: tmdbFresh, onFresh: () => { freshVersion++; } }) : null;
  const originStore = tmdbFresh ? createOriginStore({ file: path.join(DATA_DIR, "origin-sets.json"), makeSaver: makeJsonSaver, fetchJson: tmdbFresh, onFresh: () => { freshVersion++; } }) : null;
  // Warm the lists a few minutes after boot, once the catalog is up.
  if (trendStore) {
    setTimeout(() => {
      if (!ready()) return;
      for (const m of MODES) { for (const r of trending.REGIONS) trendStore.get(m, r.id); originStore.british(m, 0); }
    }, 150_000).unref?.();
  }

  const isCamCopy = (s) => (s?.tags || []).includes("cam");
  // What this profile may be offered among catalog rows: native copy, not a camera copy.
  const offerable = (v, row) => { const s = native(v, row); return s && !isCamCopy(s) ? s : null; };
  const regionFor = (req) => {
    const pref = trendPrefs[req.profileId];
    return trending.isRegion(pref) ? pref : trending.defaultRegion(languagesOf(req));
  };
  const regionList = trending.REGIONS.map((r) => ({ id: r.id, name: r.name }));

  // One region and kind for one profile: titles the catalog has, never watched, hidden, rejected or a
  // camera copy, best first. `matched` counts the catalog matches before the profile's own gates.
  function trendingFor(req, mode, region, cat, v) {
    const ids = trendStore ? trendStore.get(mode, region) : null;
    const rows = trending.matchRows(ids, mode, (m, id) => cat.byTmdb.get(`${m}:${id}`));
    const items = [];
    const titles = new Set();
    for (const row of rows) {
      if (v.rejected(row) || v.seen(row) || v.skipped(row)) continue;
      const key = `${row.mode}:${d.normTitle(row.title)}:${row.year}`;
      if (titles.has(key) || !offerable(v, row)) continue;
      const tile = tileFor(v, row, { reason: `#${items.length + 1} in ${trending.REGIONS.find((r) => r.id === region).name}` });
      if (!tile) continue;
      titles.add(key);
      items.push(tile);
      if (items.length >= 40) break;
    }
    return { listed: ids ? ids.length : 0, matched: rows.length, items };
  }
  // Movies and series in one list, alternating (a series first when it leads).
  function weave(a, b) {
    const out = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i]) out.push(a[i]); if (b[i]) out.push(b[i]); }
    return out;
  }
  const kidOrNone = (req) => !req.profileId;

  app.get("/api/trending", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (kidOrNone(req)) return res.status(401).json({ error: "profile required" });
      if (!ready()) return notReady(res);
      if (!isOwnerAccount(currentAccount()) || !trendStore) return res.json({ available: false, regions: regionList, items: [] });
      const cat = await catalog();
      const v = profileView(req.profileId);
      const region = trending.isRegion(req.query.region) ? req.query.region : regionFor(req);
      const mode = req.query.mode === "series" ? "series" : req.query.mode === "all" ? "all" : "movie";
      const per = (m) => trendingFor(req, m, region, cat, v);
      let out;
      if (mode === "all") {
        const a = per("movie"), b = per("series");
        out = { listed: a.listed + b.listed, matched: a.matched + b.matched, items: weave(a.items, b.items) };
      } else out = per(mode);
      res.json({ available: true, mode, region, regions: regionList, total: out.items.length, listed: out.listed, matched: out.matched, items: out.items });
    } catch (e) { next(e); }
  });

  // Remember the choice (per profile, server side, so every device agrees) and answer with that region's list.
  app.post("/api/trending/region", json, async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (kidOrNone(req)) return res.status(401).json({ error: "profile required" });
      const region = String(req.body?.region || "");
      if (!trending.isRegion(region)) return res.status(400).json({ error: "unknown region" });
      trendPrefs[req.profileId] = region;
      saveTrendPrefs();
      res.json({ ok: true, region });
    } catch (e) { next(e); }
  });

  // ── Collections by country and era ───────────────────────────────────────────
  const clusterCache = new Map(); // snapshot|version|mode -> clusters
  function clustersFor(cat, mode) {
    const key = `${cat.at}|${freshVersion}|${mode}`;
    let hit = clusterCache.get(key);
    if (!hit) {
      if (clusterCache.size > 8) clusterCache.clear();
      const isBritish = originStore ? (row) => originStore.british(row.mode, row.tmdbId) : null;
      hit = geo.buildClusters(cat.rows, mode, { isBritish });
      clusterCache.set(key, hit);
    }
    return hit;
  }
  const shelfMemo = new Map();
  // Every shelf this profile can be offered (12 or more unwatched titles it may see), best first.
  function shelvesFor(req, mode, cat) {
    const v = profileView(req.profileId);
    const key = `${cat.at}|${freshVersion}|${req.profileId}|${mode}|${stateKey(req)}`;
    const hit = shelfMemo.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.value;
    const profile = findProfile(req.profileId);
    const wv = profile ? watchViewer(profile) : null;
    const seen = new Map();
    const check = (row) => {
      const k = row.id;
      let r = seen.get(k);
      if (r === undefined) {
        r = !v.rejected(row) && offerable(v, row) ? (v.seen(row) ? "watched" : "ok") : "no";
        seen.set(k, r);
      }
      return r;
    };
    const out = [];
    for (const c of clustersFor(cat, mode)) {
      const ok = [];
      let watched = 0;
      const titles = new Set();
      for (const row of c.rows) {
        const r = check(row);
        if (r === "no") continue;
        const t = `${d.normTitle(row.title)}:${row.year}`;
        if (titles.has(t)) continue;
        titles.add(t);
        if (r === "watched") watched++; else ok.push(row);
      }
      if (ok.length < geo.MIN_SHELF) continue;
      out.push({ c, rows: ok, hiddenWatched: watched, title: geo.shelfTitle(c), score: geo.shelfScore(c, ok, wv?.taste) });
    }
    out.sort((a, b) => b.score - a.score || b.rows.length - a.rows.length);
    if (shelfMemo.size > 60) shelfMemo.clear();
    shelfMemo.set(key, { at: Date.now(), value: { list: out, wv } });
    return { list: out, wv };
  }
  function shelfTiles(req, shelf, wv, v, n = geo.GRID_CAP) {
    const affinity = wv ? (row) => watchingWith.affinity(row, wv) : undefined;
    return geo.rankRows(shelf.rows, { affinity }).slice(0, n).map((row) => tileFor(v, row)).filter(Boolean);
  }
  const shelfInfo = (s) => ({ id: s.c.id, title: s.title, count: s.rows.length, group: s.c.group, rail: `__rail-geo-${s.c.id}` });

  app.get("/api/shelves/index", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (kidOrNone(req)) return res.status(401).json({ error: "profile required" });
      if (!ready()) return notReady(res);
      const mode = modeOf(req.query.mode);
      if (!isOwnerAccount(currentAccount())) return res.json({ available: false, mode, groups: [] });
      const { list } = shelvesFor(req, mode, await catalog());
      const by = new Map();
      for (const s of list) {
        if (!by.has(s.c.group)) by.set(s.c.group, []);
        if (by.get(s.c.group).length < 30) by.get(s.c.group).push(s);
      }
      const groups = [...by.entries()].map(([id, shelves]) => ({
        id, name: geo.GROUPS[id].name, best: shelves[0].score, shelves: shelves.map(shelfInfo),
      })).sort((a, b) => b.best - a.best).map(({ best, ...g }) => g);
      res.json({ available: true, mode, total: list.length, groups });
    } catch (e) { next(e); }
  });

  app.get("/api/shelves/:id([a-z0-9-]{6,24})", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      if (kidOrNone(req)) return res.status(401).json({ error: "profile required" });
      if (!ready()) return notReady(res);
      const mode = modeOf(req.query.mode);
      if (!geo.isShelfId(req.params.id) || !isOwnerAccount(currentAccount())) return res.status(404).json({ error: "no such shelf" });
      const { list, wv } = shelvesFor(req, mode, await catalog());
      const shelf = list.find((s) => s.c.id === req.params.id);
      if (!shelf) return res.status(404).json({ error: "no such shelf" });
      const items = shelfTiles(req, shelf, wv, profileView(req.profileId));
      res.json({ id: shelf.c.id, title: shelf.title, mode, total: items.length, hidden_watched: shelf.hiddenWatched, items });
    } catch (e) { next(e); }
  });

  // What /api/home/{movie|series} asks for (server.js). Sync, from the ready
  // snapshot, remembered for 10 minutes per profile / mode / day.
  const homeCache = new Map();
  const homeMemo = (key, make) => {
    const hit = homeCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    if (homeCache.size > 200) homeCache.clear();
    const value = make();
    homeCache.set(key, { at: Date.now(), value });
    return value;
  };
  // What the cached rails depend on besides the day: kid / PIN state, the chosen partner, history.
  const stateKey = (req) => {
    const p = findProfile(req.profileId);
    const st = getProfileState(req.profileId);
    return [p?.kidsBirthYear || 0, p ? pinLocked(p) : 0, st.watchWith?.at || 0, (st.watched || []).length, (st.hidden || []).length,
      (st.feedback?.down?.movie || []).length + (st.feedback?.down?.series || []).length, JSON.stringify(st.filter?.groups || null),
      Object.keys(st.progress || {}).length, Object.keys(st.seenSnooze?.movie || {}).length + Object.keys(st.seenSnooze?.series || {}).length,
      Object.keys(st.teachSkip?.movie || {}).length + Object.keys(st.teachSkip?.series || {}).length, householdProfiles(req).length].join("~");
  };
  if (deps.hooks) {
    deps.hooks.forYouTwoRail = (req, mode) => {
      const cat = catalogNow();
      if (!cat || !MODES.includes(mode) || !req.profileId) return null;
      const key = `two|${cat.at}|${req.profileId}|${mode}|${todayStr()}|${viewingContext().partOfDay}|${stateKey(req)}`;
      const out = homeMemo(key, () => forYouTwo(req, mode, cat));
      if (!out.available || !out.on_home || out.items.length < 4) return null;
      return { title: `For you two, with ${out.partner.nick}`, category_id: "__rail-for-you-two", total: out.items.length, items: [...out.items] };
    };
    deps.hooks.trendingRail = (req, mode) => {
      const cat = catalogNow();
      if (!cat || !trendStore || !MODES.includes(mode) || !req.profileId) return null;
      return homeMemo(`trend|${cat.at}|${freshVersion}|${req.profileId}|${mode}|${regionFor(req)}|${stateKey(req)}`, () => {
        const v = profileView(req.profileId);
        const pref = regionFor(req);
        for (const region of [pref, ...trending.REGIONS.map((r) => r.id).filter((r) => r !== pref)]) {
          const out = trendingFor(req, mode, region, cat, v);
          if (out.items.length >= trending.MIN_RAIL) {
            return { title: "Trending now", category_id: "__rail-trending", total: out.items.length, items: out.items.slice(0, trending.RAIL_SIZE), _all: out.items, region, regions: regionList };
          }
        }
        return null;
      });
    };
    // Movies and Series tabs: a few shelves a visit, seeded like the rest of the visit.
    deps.hooks.geoRails = (req, mode, seed, rng, wanted = null) => {
      const cat = catalogNow();
      if (!cat || !originStore || !MODES.includes(mode) || !req.profileId) return [];
      // See all of another rail needs no shelves.
      if (wanted && !wanted.startsWith("__rail-geo-")) return [];
      const { list, wv } = shelvesFor(req, mode, cat);
      // See all of a shelf opened earlier is that shelf, whatever the rotation is now.
      const one = wanted && list.find((s) => `__rail-geo-${s.c.id}` === wanted);
      const picked = one ? [one] : geo.pickRotation(list, 4, rng(`geo:${seed}:${req.profileId}:${mode}`));
      const v = profileView(req.profileId);
      return picked.map((s) => {
        const all = shelfTiles(req, s, wv, v);
        return { title: s.title, category_id: `__rail-geo-${s.c.id}`, total: all.length, items: all.slice(0, 20), _all: all, geo: true };
      }).filter((r) => r.items.length);
    };
    deps.hooks.curatedRail = (req, mode) => {
      const cat = catalogNow();
      if (!cat || !MODES.includes(mode) || !req.profileId) return null;
      const defs = curated.definitions(languagesOf(req)).filter((x) => x.modes.includes(mode));
      const def = curated.homeListOfDay(defs, req.profileId, todayStr());
      if (!def) return null;
      const rail = homeMemo(`list|${cat.at}|${req.profileId}|${mode}|${def.id}|${todayStr()}|${stateKey(req)}`, () => {
        const v = profileView(req.profileId);
        const items = listFor(cat, def, mode, v).unwatched.slice(0, 20).map((x) => listTile(v, x)).filter(Boolean);
        return items.length >= 6 ? { title: def.short, category_id: `__rail-list-curated-${def.id}`, total: items.length, items } : null;
      });
      return rail ? { ...rail, items: [...rail.items] } : null;
    };
  }
  require("./after-routes").register(app, deps, { profileView, catalogNow, native, tileFor, certOf });
};
