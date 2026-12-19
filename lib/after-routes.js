// "What to watch after this" (docs/DISCOVER.md): when a film's end credits begin, up to three
// follow-ups from this account's catalog behind the profile's own gates. Nothing here opens
// the provider or starts a stream.
"use strict";

const d = require("./discover");

const MAX_PICKS = 3;
const NO_SPEC = { genres: [], softGenres: [], terms: [], light: false };
// Pure: choose the picks from candidate rows. `ctx` = { seed, collectionOf(row), directorsOf(row),
// castOf(row), taste(row) -> number }. Rows are already gated (watched, hidden, language, kids, CAM).
function choosePicks(rows, ctx) {
  const { seed } = ctx;
  const used = new Set([`${seed.mode}:${seed.tmdbId}`]);
  const titleKey = (r) => `${r.mode}:${d.normTitle(r.title)}:${r.year}`;
  const seenTitle = new Set([titleKey(seed)]);
  const take = (r) => { used.add(`${r.mode}:${r.tmdbId}`); seenTitle.add(titleKey(r)); };
  const free = (r) => !used.has(`${r.mode}:${r.tmdbId}`) && !seenTitle.has(titleKey(r));
  const picks = [];

  // (a) The next film in the franchise: the earliest unwatched later one in the same collection.
  const colId = ctx.collectionOf(seed);
  if (colId != null) {
    const later = rows
      .filter((r) => free(r) && ctx.collectionOf(r) === colId && (r.year || 0) >= (seed.year || 0))
      .sort((a, b) => (a.year || 0) - (b.year || 0) || a.id - b.id);
    if (later[0]) { take(later[0]); picks.push({ kind: "series", label: "Next in the series", row: later[0] }); }
  }

  // (b) Same director, else the lead actor: best-liked first.
  const best = (list) => list.sort((a, b) => ctx.taste(b) - ctx.taste(a))[0];
  const dirs = new Set(ctx.directorsOf(seed).map((x) => x.toLowerCase()));
  let person = null;
  if (dirs.size) {
    const hit = best(rows.filter((r) => free(r) && ctx.directorsOf(r).some((x) => dirs.has(x.toLowerCase()))));
    if (hit) person = { row: hit, label: `More from ${ctx.directorsOf(hit).find((x) => dirs.has(x.toLowerCase()))}` };
  }
  if (!person) {
    const lead = ctx.castOf(seed)[0];
    if (lead) {
      const hit = best(rows.filter((r) => free(r) && ctx.castOf(r).slice(0, 3).some((x) => x.toLowerCase() === lead.toLowerCase())));
      if (hit) person = { row: hit, label: `More with ${lead}` };
    }
  }
  if (person) { take(person.row); picks.push({ kind: "person", label: person.label, row: person.row }); }

  // (c) Same mood: a shared genre, best taste score (recommendations, keywords, language, picks).
  const sg = new Set(seed.genres);
  const mood = best(rows.filter((r) => free(r) && (!seed.lang || r.lang === seed.lang) && r.genres.some((g) => sg.has(g)) && (r.rating >= 6 || r.votes < 50)));
  if (mood) { take(mood); picks.push({ kind: "mood", label: "Same mood", row: mood }); }
  return picks.slice(0, MAX_PICKS);
}

function register(app, deps, h) {
  const { tmdbCache, indexes, isOwnerAccount, currentAccount, tasteProfiles, findProfile } = deps;
  const { profileView, catalogNow, native, tileFor, certOf } = h;

  // Same shape as /api/similar: ids are panel ids of the film being watched (a language copy resolves to its title).
  app.get("/api/after/:mode/:id", (req, res, next) => {
    try {
      // Per-profile answer on a shared URL (the profile is a cookie): never cached.
      res.set("Cache-Control", "no-store");
      const { mode } = req.params;
      if (mode !== "movie" && mode !== "disk" && mode !== "series") return res.status(400).json({ error: "mode must be movie" });
      if (!req.profileId) return res.status(401).json({ error: "profile required" });
      // Films only, owner catalog only (the TMDB cache is keyed by the owner panel's ids).
      if (mode !== "movie" || !isOwnerAccount(currentAccount())) return res.json({ ready: true, picks: [] });
      const cat = catalogNow();
      if (!cat) return res.json({ ready: false, picks: [] });
      const raw = indexes.movie?.byId.get(parseInt(req.params.id, 10));
      if (!raw) return res.status(404).json({ error: "not found" });
      const seed = cat.byKey.get(`movie:${raw.isAlt && raw.canonicalId ? raw.canonicalId : raw.id}`)
        || cat.rows.find((r) => r.mode === "movie" && r.tmdbId === raw.tmdb_id);
      if (!seed) return res.json({ ready: true, picks: [] });

      const v = profileView(req.profileId);
      const kid = !!v.profile?.kidsBirthYear;
      const tp = tasteProfiles[req.profileId]?.picks || {};
      const picked = new Set((tp.movie || []).map((id) => `movie:${id}`));
      const seedT = tmdbCache[`movie:${seed.id}`] || {};
      const seedMeta = {
        mode: "movie", genres: seed.genres, lang: seed.lang, title: seed.title,
        keywords: new Set(seed.keywords), recs: new Set([...(seedT.recommendations || []), ...(seedT.similar || [])]),
      };
      const rows = [];
      for (const row of cat.rows) {
        if (row.mode !== "movie" || row.tmdbId === seed.tmdbId) continue;
        if (v.rejected(row) || v.seen(row) || v.skipped(row)) continue;
        // A kid profile is only ever offered family certificates.
        if (kid && !d.FAMILY_CERTS.has(certOf(row))) continue;
        rows.push(row);
      }
      // Gate lazily: the view check is the dear part, so only candidates that could be picked get it.
      const gated = new Map();
      const ok = (row) => {
        let g = gated.get(row);
        if (g === undefined) { g = !!native(v, row); gated.set(row, g); }
        return g;
      };
      const taste = (row) => d.scoreFor(NO_SPEC, row, seedMeta, picked).score
        + (v.liked(row) ? 3 : 0) + (row.lang === seed.lang ? 2 : 0);
      const collectionOf = (r) => tmdbCache[`movie:${r.id}`]?.collection?.id ?? null;
      const directorsOf = (r) => tmdbCache[`movie:${r.id}`]?.directors || [];
      const castOf = (r) => (tmdbCache[`movie:${r.id}`]?.cast || []).map((c) => c.name).filter(Boolean);
      // Candidates per slot, so a low-taste sequel is never crowded out by the mood crowd.
      const col = collectionOf(seed);
      const dirs = new Set(directorsOf(seed).map((x) => x.toLowerCase()));
      const lead = (castOf(seed)[0] || "").toLowerCase();
      const sg = new Set(seed.genres);
      const score = new Map();
      const tasteOf = (r) => { let t = score.get(r); if (t === undefined) { t = taste(r); score.set(r, t); } return t; };
      const gate = (list, n) => {
        const out = [];
        for (const r of list) { if (out.length >= n) break; if (ok(r)) out.push(r); }
        return out;
      };
      const top = (list) => list.sort((a, b) => tasteOf(b) - tasteOf(a));
      const pool = new Set([
        ...gate(top(rows.filter((r) => col != null && collectionOf(r) === col)), 30),
        ...gate(top(rows.filter((r) => directorsOf(r).some((x) => dirs.has(x.toLowerCase())))), 20),
        ...gate(top(rows.filter((r) => lead && castOf(r).slice(0, 3).some((x) => x.toLowerCase() === lead))), 20),
        ...gate(top(rows.filter((r) => (!seed.lang || r.lang === seed.lang) && (r.rating >= 6 || r.votes < 50) && r.genres.some((g) => sg.has(g)))), 40),
      ]);
      // Mood stays in the film's own language (choosePicks); the franchise and the person may cross it.
      const picks = choosePicks([...pool], {taste: tasteOf, seed, collectionOf, directorsOf, castOf });
      const items = picks
        .map((p) => ({ kind: p.kind, label: p.label, item: tileFor(v, p.row, { reason: p.label }) }))
        .filter((p) => p.item);
      res.json({ ready: true, picks: items });
    } catch (e) { next(e); }
  });
}

module.exports = { register, choosePicks, MAX_PICKS };
