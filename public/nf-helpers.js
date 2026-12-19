// Pure helpers for the web's Netflix-style extras (scrub thumbnails, skip
// intro / credits, "Still watching?", generated title cards). No DOM here,
// so tests/web-netflix.test.js can require() this file. Mirrors the phone
// (iptv-android-companion-private core/playback/Trickplay.kt, SkipMarkers.kt,
// core/util/TitleCard.kt) so every client behaves the same.
// Server contract: docs/NETFLIX_FEATURES.md.
(function (root) {
  "use strict";

  // ---- 1. Trick-play thumbnails ------------------------------------------
  const TRICKPLAY_REFRESH_MS = 30_000;
  const MAX_GAP_INTERVALS = 3;

  // The frame to show at `pos` seconds: the largest frame <= pos, else the
  // next one. null when there are none, or both are more than 3 x interval
  // away (a part nothing encoded: a far-off frame would mislead).
  function frameFor(frames, pos, interval) {
    if (!Array.isArray(frames) || !frames.length || !Number.isFinite(pos)) return null;
    let lo = 0, hi = frames.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (frames[mid] <= pos) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const gap = Math.max(Number(interval) || 10, 1) * MAX_GAP_INTERVALS;
    if (best >= 0 && pos - frames[best] <= gap) return frames[best];
    const after = frames[best + 1];
    if (after == null) return null;
    return after - pos <= gap ? after : null;
  }

  // Server-relative frame URL from the template ("/api/trickplay/m/id/{t}.jpg").
  function frameUrl(info, t) {
    if (!info || typeof info.url !== "string" || !Number.isFinite(t)) return null;
    return info.url.split("{t}").join(encodeURIComponent(String(t)));
  }

  // Left edge (px) of a preview `previewW` wide centred on `fraction` of the
  // bar, kept inside [0, containerW - previewW].
  function previewLeft(fraction, barLeft, barWidth, previewW, containerW) {
    const f = Math.min(1, Math.max(0, Number(fraction) || 0));
    const center = barLeft + f * barWidth;
    const maxLeft = Math.max(0, containerW - previewW);
    return Math.min(maxLeft, Math.max(0, center - previewW / 2));
  }

  function trickplaySupported(mode) { return mode === "movie" || mode === "series" || mode === "disk"; }

  // ---- 2. Skip intro / credits ------------------------------------------
  const CREDITS_COUNTDOWN_SEC = 10;
  const MARKERS_REFETCH_AFTER_MS = 120_000;
  const MIN_SPAN_SEC = 5;

  function markersSupported(mode) { return mode === "series" || mode === "disk"; }

  function num(v) { return typeof v === "number" && Number.isFinite(v) ? v : null; }

  function span(start, end, pos) {
    start = num(start); end = num(end);
    if (start == null || end == null) return null;
    if (end - start < MIN_SPAN_SEC || start < 0) return null;
    // Hide 1 s before the end: a click there would be a no-op seek.
    return pos >= start && pos < end - 1 ? end : null;
  }

  function inCredits(m, pos, duration) {
    const c = num(m && m.creditsStart);
    if (c == null || c <= 0) return false;
    if (duration > 0 && c >= duration) return false;
    return pos >= c;
  }

  // The skip action at `pos`, or null: { kind: "recap"|"intro", target, label }
  // or { kind: "credits", target: null, label } (credits only with a next
  // episode; the action plays it).
  function skipAction(m, pos, duration, hasNext) {
    if (!m || !Number.isFinite(pos) || pos < 0) return null;
    let t = span(m.recapStart, m.recapEnd, pos);
    if (t != null) return { kind: "recap", target: t, label: "Skip recap" };
    t = span(m.introStart, m.introEnd, pos);
    if (t != null) return { kind: "intro", target: t, label: "Skip intro" };
    if (hasNext && inCredits(m, pos, duration)) return { kind: "credits", target: null, label: "Next episode" };
    return null;
  }

  // ---- 2c. Films: end credits and the "What to watch next" card (docs/DISCOVER.md) ----
  // The credits start the marker / chapter says, else the last 4 % of the film (2-6 min);
  // titles under 10 min get none. A known post-credits scene means no card (it would cover it).
  function filmCreditsStart(m, duration) {
    if (!m || num(m.postCreditsStart) != null) return null;
    const c = num(m.creditsStart);
    if (c != null && c > 0 && !(duration > 0 && c >= duration)) return c;
    if (!(duration >= 600)) return null;
    return duration - Math.min(360, Math.max(120, duration * 0.04));
  }
  function inFilmCredits(m, pos, duration) {
    const c = filmCreditsStart(m, duration);
    return c != null && Number.isFinite(pos) && pos >= c && !(duration > 0 && pos >= duration);
  }

  // ---- 2d. Critic score badges (docs/SCORES.md) ----
  // `scores` = { imdb, rt, meta, tmdb } from /api/poster. IMDb / Rotten Tomatoes / Metacritic when known;
  // the TMDB average stands in for IMDb until OMDb has the title (or without a key).
  function scoreBadges(scores) {
    const s = scores || {};
    const out = [];
    if (num(s.imdb) != null) out.push({ key: "imdb", label: "IMDb", value: Number(s.imdb).toFixed(1), title: "IMDb rating" });
    else if (num(s.tmdb) != null) out.push({ key: "tmdb", label: "TMDB", value: Number(s.tmdb).toFixed(1), title: "TMDB rating" });
    if (num(s.rt) != null) out.push({ key: "rt", label: "RT", value: `${Math.round(s.rt)}%`, title: "Rotten Tomatoes" });
    if (num(s.meta) != null) out.push({ key: "meta", label: "Metacritic", value: String(Math.round(s.meta)), title: "Metacritic score" });
    return out;
  }

  function countdownLeft(playedMs) {
    const elapsed = Math.floor(Math.max(0, playedMs || 0) / 1000);
    return Math.max(0, CREDITS_COUNTDOWN_SEC - elapsed);
  }

  // All-null markers whose head was not analysed yet: re-fetch once later.
  function markersWorthRefetch(m) {
    return !!m && num(m.introStart) == null && num(m.creditsStart) == null && !(m.analysed && m.analysed.head === true);
  }

  // ---- 8. "Still watching?" ----------------------------------------------
  // After LIMIT consecutive auto-played episodes with no user input, the next
  // one opens paused behind a prompt. One instance per page. onPlayerStart
  // takes the profile's limit (autoplay stopAfter; 0 = never ask).
  function createStillWatching(limit) {
    const LIMIT = limit || 3;
    let autoPlays = 0;
    let pending = false;
    return {
      LIMIT,
      noteAutoAdvance() { autoPlays++; pending = true; },
      // A player start: true when it must open behind the prompt. A start
      // not caused by an auto-advance (a manual pick) resets the run.
      onPlayerStart(limitNow) {
        const lim = Number.isFinite(limitNow) ? limitNow : LIMIT;
        const auto = pending;
        pending = false;
        if (!auto) autoPlays = 0;
        return auto && lim > 0 && autoPlays >= lim;
      },
      cancelPendingAutoStart() { pending = false; },
      onUserInteraction() { autoPlays = 0; },
      count() { return autoPlays; },
      reset() { autoPlays = 0; pending = false; },
    };
  }

  // ---- 8b. Autoplay setting (per profile, bootstrap profile.autoplay) ----
  // Missing / malformed = today's behaviour (autoplay on, ask after 3).
  function autoplaySetting(profile) {
    const a = profile && profile.autoplay;
    return {
      next: !(a && a.next === false),
      stopAfter: a && Number.isFinite(a.stopAfter) && a.stopAfter >= 0 ? a.stopAfter : 3,
    };
  }

  // ---- 7. Generated title cards ------------------------------------------
  // Gradient pairs (top-left, bottom-right). Muted, dark enough for white text.
  const TITLE_CARD_PALETTE = [
    ["#3A1C71", "#0D1124"], ["#1D4E5F", "#0B1A24"], ["#6B2D2D", "#1A0E12"], ["#2B4C2F", "#0E1A10"],
    ["#4A3B6B", "#14102A"], ["#5C4421", "#1C140A"], ["#22416B", "#0A1428"], ["#5A2350", "#1A0B19"],
  ];

  function isDigit(c) { return c >= "0" && c <= "9"; }
  function isUpper(c) { return c >= "A" && c <= "Z"; }
  function isYear(w) {
    return w.length === 4 && [...w].every(isDigit) && (w.startsWith("19") || w.startsWith("20"));
  }
  function prefixEnd(s) {
    // Upper-case tags only ("EN", "4K", "HIN"): "Up - The Movie" keeps its title.
    let i = 0;
    while (i < s.length && i < 5 && (isDigit(s[i]) || isUpper(s[i]))) i++;
    if (i < 2 || i > 4 || i >= s.length) return 0;
    const rest = s.slice(i);
    if (rest.startsWith(": ")) return i + 2;
    if (rest.startsWith(":")) return i + 1;
    if (rest.startsWith(" - ") || rest.startsWith(" | ")) return i + 3;
    return 0;
  }

  // The title as a person would write it: trailing "(...)" / "[...]" groups
  // and a trailing year removed, plus a leading upper-case tag ("EN: ").
  function displayTitle(raw) {
    const orig = String(raw == null ? "" : raw).trim();
    let s = orig;
    const p = prefixEnd(s);
    if (p > 0) s = s.slice(p).trim();
    let changed = true;
    while (changed && s.length) {
      changed = false;
      const last = s[s.length - 1];
      if (last === ")" || last === "]") {
        const open = s.lastIndexOf(last === ")" ? "(" : "[");
        if (open > 0) { s = s.slice(0, open).trim(); changed = true; }
      } else {
        const sp = s.lastIndexOf(" ");
        if (sp > 0 && isYear(s.slice(sp + 1))) { s = s.slice(0, sp).trim(); changed = true; }
      }
      while (s.length && "-|:".includes(s[s.length - 1])) { s = s.slice(0, -1).trim(); changed = true; }
    }
    return s || orig;
  }

  // Java String.hashCode, so web and Android pick the same colours.
  function javaHash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
    return h;
  }
  function paletteIndex(title) {
    const n = TITLE_CARD_PALETTE.length;
    return ((javaHash(displayTitle(title).toLowerCase()) % n) + n) % n;
  }
  function titleCardColors(title) { return TITLE_CARD_PALETTE[paletteIndex(title)]; }

  // ---- 3. Trailer previews -----------------------------------------------
  const PREVIEW_FAIL_RETRY_MS = 2 * 60 * 1000;
  // A preview is worth starting: not on a metered / Data Saver connection.
  function previewAllowed(nav) {
    const c = nav && nav.connection;
    if (!c) return true;
    if (c.saveData) return false;
    if (typeof c.effectiveType === "string" && /^(slow-2g|2g)$/.test(c.effectiveType)) return false;
    return true;
  }
  function previewUrlFor(key) {
    return typeof key === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(key) ? `/api/trailer/${key}/preview.mp4` : null;
  }

  // ---- Player keyboard shortcuts -----------------------------------------
  // Right / Left = +/- 10 s (same step as the TV and phone players), Up /
  // Down = volume +/- 10 %, m = mute, f = fullscreen. Space is handled by its
  // own play/pause shortcut. null = not a player key here (typing in a field,
  // a modifier held, the player minimised or hidden, a menu open, or casting).
  // Live has no seek; Up / Down there belong to the channel remote when it is
  // on (the caller handles that first).
  const SEEK_STEP_SEC = 10;
  const VOLUME_STEP = 0.1;
  function playerKeyAction(key, ctx) {
    const c = ctx || {};
    if (!c.playerOpen || c.mini || c.inField || c.modifier || c.menuOpen) return null;
    switch (key) {
      case "ArrowRight": return c.live || c.casting ? null : { kind: "seek", delta: SEEK_STEP_SEC };
      case "ArrowLeft": return c.live || c.casting ? null : { kind: "seek", delta: -SEEK_STEP_SEC };
      case "ArrowUp": return c.casting ? null : { kind: "volume", delta: VOLUME_STEP };
      case "ArrowDown": return c.casting ? null : { kind: "volume", delta: -VOLUME_STEP };
      case "m": case "M": return c.casting ? null : { kind: "mute" };
      case "f": case "F": return { kind: "fullscreen" };
      case "k": case "K": return { kind: "playpause" };
      case "j": case "J": return c.live || c.casting ? null : { kind: "seek", delta: -SEEK_STEP_SEC };
      case "l": case "L": return c.live || c.casting ? null : { kind: "seek", delta: SEEK_STEP_SEC };
      case "c": case "C": return { kind: "cc" };
      case "p": case "P": return { kind: "pip" };
      case ",": return c.casting || c.live ? null : { kind: "step", dir: -1 };
      case ".": return c.casting || c.live ? null : { kind: "step", dir: 1 };
      default:
        if (/^[0-9]$/.test(key) && !c.live && !c.casting) return { kind: "seekpct", pct: Number(key) / 10 };
        return null;
    }
  }
  // Target of a key seek, from the pending target when keys repeat (so 3
  // quick presses add 30 s even while the first seek is still landing),
  // clamped to [0, duration - 1].
  function keySeekTarget(pos, delta, duration, pending) {
    const base = Number.isFinite(pending) ? pending : pos;
    let t = (Number.isFinite(base) ? base : 0) + delta;
    if (Number.isFinite(duration) && duration > 0) t = Math.min(t, Math.max(0, duration - 1));
    return Math.max(0, t);
  }

  // ---- Calm Home (phone/TV parity: HomeMix.calm) ---------------------------
  // New for you drops titles already in Weekly picks; Tonight's pick goes when Weekly picks
  // exists; For You is only the fallback when neither has anything; at most CALM_EXPLORE_CAP
  // themed / curated rails (shelves first, then Top 10 / mood / surround, then panel
  // categories as the last filler). Everything else (Continue, New episodes, Now on Khouch,
  // Recently watched, trailers, Watch Later, Favorites, Weekly picks) always stays.
  const CALM_EXPLORE_CAP = 2;
  const CALM_CATEGORY_CAP = 3;
  function calmRails(rails) {
    const list = Array.isArray(rails) ? rails : [];
    const id = (r) => String(r && r.category_id || "");
    const weekly = list.find((r) => id(r) === "__rail-weekly-picks");
    const hasWeekly = !!(weekly && (weekly.items || []).length);
    const weeklyIds = new Set(hasWeekly ? weekly.items.map((s) => s.id) : []);
    const nfyIdx = list.findIndex((r) => id(r) === "__rail-new-for-you");
    let hasNfy = false;
    const out = [];
    list.forEach((r, i) => {
      if (id(r) === "__rail-new-for-you") {
        const items = (r.items || []).filter((s) => !weeklyIds.has(s.id));
        if (!items.length) return;
        hasNfy = true;
        out.push({ ...r, items, total: items.length });
        return;
      }
      out.push(r);
    });
    const themedRank = (r) => {
      const c = id(r);
      if (c.startsWith("__rail-shelf-") || c === "__rail-hidden-gems") return 1;
      if (c === "__rail-trending" || c === "__rail-top10" || c === "__rail-family" || c === "__rail-surround" || c.startsWith("__rail-list-")) return 2;
      return 0;
    };
    const isCategory = (r) => /^\d+$/.test(id(r));
    const keepThemed = new Set(out.filter((r) => themedRank(r)).sort((a, b) => themedRank(a) - themedRank(b) || out.indexOf(a) - out.indexOf(b)).slice(0, CALM_EXPLORE_CAP));
    const keepCats = new Set(out.filter(isCategory).slice(0, CALM_CATEGORY_CAP));
    return out.filter((r) => {
      if (r.title === "Tonight's pick") return !hasWeekly;
      if (r.title === "For You") return !hasWeekly && !hasNfy;
      if (themedRank(r)) return keepThemed.has(r);
      if (isCategory(r)) return keepCats.has(r);
      return true;
    });
  }

  // ---- Series "next up" (port of core SeriesEpisodes.nextUp) -----------------
  // The primary button plays the MOST RECENTLY WATCHED episode, never "the first unfinished":
  // candidates are the server continue pointer (`last` = {season, episode_id, when, done}) and every
  // episode with a saved position (stamped by its `t`); the newest wins, an unstamped pointer
  // counts as newest. 90%+ played, or a pointer marked done, moves to the next episode across
  // seasons (after the last: back to the first). progressOf(id) -> {p, d, t} | undefined.
  const WATCHED_FRACTION = 0.9;
  const RESUME_MIN_SECONDS = 5;
  function orderedEpisodes(episodesByS) {
    const keys = Object.keys(episodesByS || {}).filter((k) => Number.isFinite(parseInt(k, 10)));
    keys.sort((a, b) => { const x = parseInt(a, 10), y = parseInt(b, 10); return (x === 0) - (y === 0) || x - y; });
    const out = [];
    for (const k of keys) {
      const list = (episodesByS[k] || []).map((e, i) => ({ e, i })).filter((x) => /^\d+$/.test(String(x.e && x.e.id).trim()));
      list.sort((a, b) => ((Number.isFinite(parseInt(a.e.episode_num, 10)) ? parseInt(a.e.episode_num, 10) : 1e9) - (Number.isFinite(parseInt(b.e.episode_num, 10)) ? parseInt(b.e.episode_num, 10) : 1e9)) || a.i - b.i);
      for (const { e, i } of list) out.push({ season: parseInt(k, 10), sn: k, num: Number.isFinite(parseInt(e.episode_num, 10)) ? parseInt(e.episode_num, 10) : i + 1, ep: e, id: String(e.id) });
    }
    return out;
  }
  function seriesNextUp(episodesByS, last, progressOf, durationOf) {
    const eps = orderedEpisodes(episodesByS);
    if (!eps.length) return null;
    const dur = durationOf || (() => null);
    const frac = (p, d0) => { if (!p || !(p.p > RESUME_MIN_SECONDS)) return null; const d = p.d > 0 ? p.d : (d0 > 0 ? d0 : 0); return d ? Math.min(1, p.p / d) : null; };
    const done = (p, d0) => (frac(p, d0) || 0) >= WATCHED_FRACTION;
    const hasResume = (p, d0) => !!p && p.p > RESUME_MIN_SECONDS && !done(p, d0);
    const result = (x, history) => { const p = progressOf(x.id); const r = hasResume(p, dur(x)); return { ...x, resume: r, pos: r ? p.p : null, history }; };
    const ptrId = last && last.episode_id != null ? String(last.episode_id) : null;
    const pointerAt = ptrId == null ? -1 : eps.findIndex((x) => x.id === ptrId);
    let at = pointerAt;
    let atT = -1;
    if (pointerAt >= 0) {
      const when = Number(last.when);
      atT = Number.isFinite(when) && when > 0 ? Math.max(when, (progressOf(eps[pointerAt].id) || {}).t || 0) : Number.MAX_SAFE_INTEGER;
    }
    eps.forEach((x, i) => {
      if (i === pointerAt) return;
      const p = progressOf(x.id);
      if (p && p.p > RESUME_MIN_SECONDS && (p.t || 0) > atT) { at = i; atT = p.t || 0; }
    });
    if (at < 0) return result(eps[0], false);
    const cur = eps[at];
    if (done(progressOf(cur.id), dur(cur)) || (at === pointerAt && !!(last && last.done))) {
      return result(eps[at + 1] || eps[0], true);
    }
    return result(cur, true);
  }

  // ---- Richer episode rows (/api/episodes, docs/NETFLIX_FEATURES.md #6) ---
  // "52m" (or "1h 5m"), from runtime_mins, else duration_secs.
  function episodeRuntime(ep) {
    let m = ep && Number.isFinite(ep.runtime_mins) && ep.runtime_mins > 0 ? Math.round(ep.runtime_mins) : null;
    if (m == null && ep && Number.isFinite(ep.duration_secs) && ep.duration_secs > 0) m = Math.round(ep.duration_secs / 60);
    if (!m) return "";
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
  }
  // Expanded-row credit lines; empty strings when unknown.
  function episodeCredits(ep) {
    const names = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.trim()).slice(0, 3) : []);
    const guests = (Array.isArray(ep && ep.guest_stars) ? ep.guest_stars : [])
      .filter((g) => g && typeof g.name === "string" && g.name.trim()).slice(0, 3)
      .map((g) => (g.character ? `${g.name} (${g.character})` : g.name));
    const dir = names(ep && ep.directors), wr = names(ep && ep.writers);
    const crew = [dir.length ? `Directed by ${dir.join(", ")}` : "", wr.length ? `Written by ${wr.join(", ")}` : ""].filter(Boolean).join(" · ");
    return { guests: guests.join(", "), crew };
  }

  const api = {
    TRICKPLAY_REFRESH_MS, frameFor, frameUrl, previewLeft, trickplaySupported,
    CREDITS_COUNTDOWN_SEC, MARKERS_REFETCH_AFTER_MS, markersSupported, skipAction, inCredits,
    countdownLeft, markersWorthRefetch, filmCreditsStart, inFilmCredits, scoreBadges,
    createStillWatching,
    autoplaySetting,
    TITLE_CARD_PALETTE, displayTitle, paletteIndex, titleCardColors, javaHash,
    PREVIEW_FAIL_RETRY_MS, previewAllowed, previewUrlFor,
    SEEK_STEP_SEC, VOLUME_STEP, playerKeyAction, keySeekTarget,
    episodeRuntime, episodeCredits, calmRails, CALM_EXPLORE_CAP, seriesNextUp, orderedEpisodes,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KNf = api;
})(typeof window !== "undefined" ? window : globalThis);
