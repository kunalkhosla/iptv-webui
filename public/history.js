// Watch history, "Not interested" and Play something (docs/HISTORY.md).
// Loaded after extras.js: uses xDialog / xEl / xApi from there and state,
// toast, play, openMovie, openSeries, fetchHomeRails, refreshView from app.js.
"use strict";

const HIST = { data: null, tab: "history", open: new Set() };

function histWhen(ms) {
  if (!ms) return "Date unknown";
  const d = new Date(ms);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

// Pull the profile's state back from the server after a change, and redraw Home.
async function histRefreshLocal() {
  try {
    const r = await fetch("/api/bootstrap?lite=0", { cache: "no-store" });
    const u = (await r.json()).userState;
    if (u) {
      for (const m of MODES) {
        if (Array.isArray(u.recents?.[m])) {
          state.recents[m] = u.recents[m].map(Number);
          localStorage.setItem(`recents:${m}`, JSON.stringify(state.recents[m]));
        }
      }
      state.watched = new Set((u.watched || []).map(String));
      localStorage.setItem("watched", JSON.stringify([...state.watched]));
      state.lastEpisode = u.lastEpisode || {};
      localStorage.setItem("lastEpisode", JSON.stringify(state.lastEpisode));
      state.progress = u.progress || {};
    }
  } catch {}
  state.homeAt.movie = 0; state.homeAt.series = 0;
  if (state.view === "home" && (state.mode === "movie" || state.mode === "series")) {
    try { await fetchHomeRails(state.mode); refreshView(); } catch {}
  }
}

async function histCall(method, url, body) {
  try { const r = await xApi(method, url, body); return r; }
  catch (e) { toast(`Couldn't do that: ${e.message}`, 3500); return null; }
}

async function openHistory() {
  const body = xDialog("Watch history", "x-night x-history");
  body.append(xEl("p", "x-note", "Loading…"));
  const d = await histCall("GET", "/api/history");
  if (!d) { xClose(); return; }
  HIST.data = d;
  renderHistory(body);
}

function renderHistory(body) {
  const d = HIST.data;
  body.innerHTML = "";
  const bar = xEl("div", "hist-bar");
  const tabs = xEl("div", "x-chips");
  tabs.append(
    xChip("Watched", HIST.tab === "history", () => { HIST.tab = "history"; renderHistory(body); }),
    xChip(`Not interested${d.hidden.length ? ` (${d.hidden.length})` : ""}`, HIST.tab === "hidden", () => { HIST.tab = "hidden"; renderHistory(body); }),
  );
  bar.append(tabs);
  const pause = xChip(d.paused ? "History paused" : "Pause history", d.paused, async () => {
    const r = await histCall("PUT", "/api/history/pause", { paused: !d.paused });
    if (r) { d.paused = r.paused; renderHistory(body); }
  });
  pause.title = "While paused, what you watch is not added to history, Continue Watching or recommendations";
  bar.append(pause);
  body.append(bar);
  if (HIST.tab === "hidden") return renderHidden(body, d);
  if (!d.items.length) { body.append(xEl("p", "x-note", d.paused ? "History is paused. Nothing new is being recorded." : "Nothing watched yet.")); return; }
  for (const it of d.items) body.append(histRow(body, it));
  const clear = xEl("button", "x-primary hist-clear", "Clear all history");
  clear.type = "button";
  clear.onclick = async () => {
    if (clear.dataset.sure !== "1") { clear.dataset.sure = "1"; clear.textContent = "Tap again to clear everything you watched"; return; }
    clear.disabled = true;
    if (await histCall("DELETE", "/api/history")) {
      for (const m of MODES) { state.recents[m] = m === "live" ? state.recents[m] : []; localStorage.setItem(`recents:${m}`, JSON.stringify(state.recents[m])); }
      d.items = [];
      renderHistory(body);
      await histRefreshLocal();
    } else clear.disabled = false;
  };
  body.append(clear);
}

function histBtn(label, onClick) {
  const b = xEl("button", "rem-delete", label);
  b.type = "button";
  b.onclick = async () => { b.disabled = true; try { await onClick(); } finally { b.disabled = false; } };
  return b;
}

function histRow(body, it) {
  const wrap = xEl("div", "hist-item");
  const row = xEl("div", "rem-row hist-row");
  const poster = xEl("div", "hist-poster");
  if (it.poster) poster.style.backgroundImage = `url("${it.poster}")`;
  const main = xEl("div", "rem-main");
  const title = xEl("button", "hist-title", it.name);
  title.type = "button";
  title.onclick = () => { xClose(); (it.mode === "series" ? openSeries : openMovie)(it); };
  const sub = [];
  if (it.mode === "series") {
    const e = it.episodes[0];
    if (e) sub.push(e.season != null && e.episode != null ? `S${e.season} E${e.episode}` : "Episode");
    if (it.episodes.length > 1) sub.push(`${it.episodes.length} episodes`);
    if (it.watched) sub.push("Watched");
  } else if (it.watched) sub.push("Watched");
  else if (it.progress) sub.push(it.progress.pct != null ? `${it.progress.pct}% in` : "In progress");
  sub.push(histWhen(it.t));
  main.append(title, xEl("div", "rem-status", sub.join(" · ")));
  row.append(poster, main);
  const marked = it.mode === "series" ? it.watched : it.watched;
  row.append(
    histBtn(marked ? "Mark unwatched" : "Mark watched", async () => {
      const r = await histCall("POST", "/api/history/watched", { mode: it.mode, id: it.id, watched: !marked });
      if (!r) return;
      await histRefreshLocal(); const d = await histCall("GET", "/api/history"); if (d) { HIST.data = d; renderHistory(body); }
    }),
    histBtn("Remove", async () => {
      if (!(await histCall("DELETE", `/api/history/${it.mode}/${it.id}`))) return;
      HIST.data.items = HIST.data.items.filter((x) => x !== it);
      renderHistory(body);
      histRefreshLocal();
    }),
    histBtn("Not interested", async () => {
      if (!(await histCall("POST", "/api/history/hide", { mode: it.mode, id: it.id, hidden: true }))) return;
      const d = await histCall("GET", "/api/history"); if (d) { HIST.data = d; renderHistory(body); }
      histRefreshLocal();
      toast("Hidden from your rails and For You. Undo under Not interested.", 3500);
    }),
  );
  wrap.append(row);
  if (it.mode === "series" && it.episodes.length) {
    const key = `series:${it.id}`;
    const eps = xEl("div", "hist-eps");
    eps.hidden = !HIST.open.has(key);
    for (const e of it.episodes) {
      const r = xEl("div", "hist-ep");
      const label = (e.season != null && e.episode != null ? `S${e.season} E${e.episode}` : "Episode") + ` · ${histWhen(e.t)}` + (e.watched ? " · Watched" : e.progress?.pct != null ? ` · ${e.progress.pct}% in` : "");
      r.append(xEl("span", "hist-ep-label", label), histBtn(e.watched ? "Mark unwatched" : "Mark watched", async () => {
        const res = await histCall("POST", "/api/history/watched", { mode: "series", id: it.id, episodeId: e.id, season: e.season, watched: !e.watched });
        if (!res) return;
        await histRefreshLocal(); const d = await histCall("GET", "/api/history"); if (d) { HIST.data = d; renderHistory(body); }
      }));
      eps.append(r);
    }
    const toggle = xEl("button", "hist-more", HIST.open.has(key) ? "Hide episodes" : "Episodes");
    toggle.type = "button";
    toggle.onclick = () => { if (HIST.open.has(key)) HIST.open.delete(key); else HIST.open.add(key); renderHistory(body); };
    wrap.append(toggle, eps);
  }
  return wrap;
}

function renderHidden(body, d) {
  if (!d.hidden.length) { body.append(xEl("p", "x-note", "Nothing hidden. Pick Not interested on a title to keep it off your rails and For You.")); return; }
  for (const h of d.hidden) {
    const row = xEl("div", "rem-row hist-row");
    const poster = xEl("div", "hist-poster");
    if (h.poster) poster.style.backgroundImage = `url("${h.poster}")`;
    const main = xEl("div", "rem-main");
    main.append(xEl("div", "rem-title", h.name), xEl("div", "rem-status", `${h.mode === "series" ? "Series" : "Movie"} · hidden ${histWhen(h.t)}`));
    row.append(poster, main, histBtn("Undo", async () => {
      if (!(await histCall("POST", "/api/history/hide", { mode: h.mode, id: h.id, hidden: false }))) return;
      d.hidden = d.hidden.filter((x) => x !== h);
      renderHistory(body);
      histRefreshLocal();
    }));
    body.append(row);
  }
}

// ── ⋮ menu on a title page: mark watched, Not interested ────────────────────
function histPosterMenuActions(dd, mode, item) {
  if (mode !== "movie" && mode !== "series") return;
  const add = (label, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = async () => { closePosterMenu(); await fn(); };
    dd.appendChild(b);
  };
  const mark = (watched, extra, msg) => async () => {
    const r = await histCall("POST", "/api/history/watched", { mode, id: item.id, watched, ...extra });
    if (!r) return;
    toast(msg, 2500);
    await histRefreshLocal();
    if (mode === "series" && typeof openSeries === "function") openSeries(item);
    else if (mode === "movie") openMovie(item, "movie");
  };
  if (mode === "movie") {
    add("Mark as watched", mark(true, {}, "Marked as watched"));
    add("Mark as unwatched", mark(false, {}, "Marked as unwatched"));
  } else {
    const sn = el.seriesSeasonSelect && Number(el.seriesSeasonSelect.value);
    if (Number.isFinite(sn) && el.seriesSeasonSelect.value !== "") {
      add(`Mark season ${sn} watched`, mark(true, { season: sn }, `Season ${sn} marked as watched`));
      add(`Mark season ${sn} unwatched`, mark(false, { season: sn }, `Season ${sn} marked as unwatched`));
    }
    add("Mark series watched", mark(true, {}, "Series marked as watched"));
    add("Mark series unwatched", mark(false, {}, "Series marked as unwatched"));
  }
  add("Not interested", async () => {
    if (!(await histCall("POST", "/api/history/hide", { mode, id: item.id, hidden: true }))) return;
    toast("Hidden from your rails and For You. Undo in Watch history.", 3500);
    closeMovie?.();
    histRefreshLocal();
  });
}

// ── Play something ──────────────────────────────────────────────────────────
// Offers one title; only the Play button starts anything (a movie), a series
// opens its page.
const PLAYSOME = { shown: [] };
async function openPlaySomething(mode, short) {
  PLAYSOME.shown = [];
  await playSomethingNext(mode, short, xDialog("Play something", "x-night x-playsome"));
}
async function playSomethingNext(mode, short, body) {
  body.innerHTML = "";
  body.append(xEl("p", "x-note", "Finding something…"));
  const q = `mode=${mode}${short ? "&short=1" : ""}&exclude=${PLAYSOME.shown.join(",")}`;
  const d = await histCall("GET", `/api/play-something?${q}`);
  body.innerHTML = "";
  if (!d || !d.item) {
    body.append(xEl("p", "x-note", PLAYSOME.shown.length ? "That's everything I can suggest right now." : "Nothing to suggest right now."));
    return;
  }
  const it = d.item;
  PLAYSOME.shown.push(it.id);
  const card = xEl("div", "ps-card");
  const poster = xEl("div", "hist-poster ps-poster");
  const art = it.poster || it.icon;
  if (art) poster.style.backgroundImage = `url("${art}")`;
  const info = xEl("div", "ps-info");
  info.append(xEl("div", "rem-title ps-title", it.name));
  const meta = [it.year, it.us_cert, it.runtime ? `${it.runtime} min` : null, it.rating ? `★ ${Number(it.rating).toFixed(1)}` : null].filter(Boolean).join(" · ");
  if (meta) info.append(xEl("div", "rem-status", meta));
  info.append(xEl("div", "ps-reason", d.reason));
  if (it.plot) info.append(xEl("p", "ps-plot", it.plot));
  card.append(poster, info);
  body.append(card);
  const row = xEl("div", "ps-actions");
  const go = xEl("button", "x-primary", mode === "movie" ? "Play" : "Open");
  go.type = "button";
  go.onclick = () => {
    xClose();
    if (mode === "movie") play("movie", { id: it.id, name: it.name, container: it.container || "mp4" }, it.name);
    else openSeries(it);
  };
  const more = xEl("button", "act-ghost", "Another");
  more.type = "button";
  more.onclick = () => playSomethingNext(mode, short, body);
  const det = xEl("button", "act-ghost", "Details");
  det.type = "button";
  det.onclick = () => { xClose(); (mode === "movie" ? openMovie(it, "movie") : openSeries(it)); };
  row.append(go, more, det);
  if (mode === "movie") {
    const sh = xChip("Under 100 min", !!short, () => { short = !short; PLAYSOME.shown = []; playSomethingNext(mode, short, body); });
    row.append(sh);
  }
  body.append(row);
}
