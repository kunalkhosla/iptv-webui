// Match alerts, movie night, live channel links (docs/MATCH_ALERTS.md,
// docs/MOVIE_NIGHT.md). Loaded after app.js and uses its globals.
"use strict";

// ── Shared dialog ───────────────────────────────────────────────────────────
let _xDialog = null;
let _xOnClose = null;
function xClose() {
  if (!_xDialog) return;
  _xDialog.remove();
  _xDialog = null;
  const done = _xOnClose;
  _xOnClose = null;
  if (done) done();
}
// Called once when the dialog now open goes away (closed or replaced).
function xOnClose(fn) { _xOnClose = fn; }
function xDialog(title, cls) {
  xClose();
  const back = document.createElement("div");
  back.className = "x-modal";
  const card = document.createElement("div");
  card.className = `x-card ${cls || ""}`;
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", title);
  const head = document.createElement("div");
  head.className = "x-head";
  const h = document.createElement("h2");
  h.textContent = title;
  const x = document.createElement("button");
  x.type = "button";
  x.className = "x-close";
  x.setAttribute("aria-label", "Close");
  x.textContent = "✕";
  x.onclick = xClose;
  head.append(h, x);
  const body = document.createElement("div");
  body.className = "x-body";
  card.append(head, body);
  back.appendChild(card);
  back.addEventListener("click", (e) => { if (e.target === back) xClose(); });
  document.body.appendChild(back);
  _xDialog = back;
  x.focus();
  return body;
}
// Before app.js's own handler, so Escape closes only this dialog.
document.addEventListener("keydown", (e) => {
  if (!_xDialog) return;
  if (e.key === "Escape") { e.preventDefault(); xClose(); }
  e.stopPropagation();
}, true);

async function xApi(method, url, body) {
  const r = await fetch(url, {
    method, cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
function xChip(label, on, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "guide-quick-chip" + (on ? " on" : "");
  b.textContent = label;
  b.setAttribute("aria-pressed", on ? "true" : "false");
  b.onclick = onClick;
  return b;
}
function xEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function xWhen(startTs) {
  const d = new Date(startTs * 1000);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : d.toLocaleDateString([], { weekday: "short" });
  return `${day} ${time}`;
}

// ── Live channel page (/open/live/<id>, upcoming matches) ───────────────────
// Never starts by itself: only the Watch button plays.
function openChannelPage(ch) {
  const body = xDialog(ch.name, "x-channel");
  const line = (label, p) => {
    if (!p) return;
    const row = xEl("div", "x-prog");
    row.append(xEl("span", "x-prog-when", label || xWhen(p.start_ts)), xEl("span", "x-prog-title", p.title));
    body.appendChild(row);
  };
  line("Now", ch.now);
  line(null, ch.next);
  const watch = xEl("button", "x-primary", "Watch");
  watch.type = "button";
  watch.onclick = () => {
    xClose();
    const known = state.mode === "live" ? flatStreams().find((s) => s.id === ch.id) : null;
    play("live", known || { id: ch.id, name: ch.name, icon: ch.icon || null });
  };
  body.appendChild(watch);
  if (typeof addRecordControls === "function") addRecordControls(body, ch);
  watch.focus();
}
async function openLiveById(id) {
  try {
    openChannelPage(await xApi("GET", `/api/open/live/${id}`));
    return true;
  } catch (e) {
    return String(e.message).includes("404") ? null : false;
  }
}

// ── Match alerts ────────────────────────────────────────────────────────────
let _matches = null;
let _matchesAt = 0;
let _matchesBusy = false;
async function refreshMatches(force) {
  if (_matchesBusy || (!force && Date.now() - _matchesAt < 60_000)) return;
  _matchesBusy = true;
  try { _matches = await xApi("GET", "/api/match-alerts"); _matchesAt = Date.now(); }
  catch {}
  finally { _matchesBusy = false; }
  paintMatchStrip();
}
// The "Upcoming matches" rail above the TV Guide.
function renderMatchStrip() {
  paintMatchStrip();
  refreshMatches(false);
}
function paintMatchStrip() {
  const guide = document.getElementById("guide");
  if (!guide) return;
  let box = document.getElementById("match-strip");
  const list = _matches?.upcoming || [];
  if (!list.length) { box?.remove(); return; }
  if (!box) {
    box = xEl("section", "rail");
    box.id = "match-strip";
    guide.insertBefore(box, guide.querySelector(".guide-scroll"));
  }
  box.innerHTML = "";
  const header = xEl("div", "rail-header");
  header.appendChild(xEl("h3", "rail-title", "Upcoming matches"));
  const track = xEl("div", "match-track");
  for (const m of list) {
    const t = xEl("button", "match-tile");
    t.type = "button";
    t.append(
      xEl("span", "match-when" + (m.live ? " live" : ""), m.live ? "Live now" : xWhen(m.start_ts)),
      xEl("span", "match-title", m.title),
      xEl("span", "match-channel", m.channel),
    );
    t.onclick = async () => {
      if ((await openLiveById(m.stream_id)) !== true) toast("That channel isn't available right now.", 4000);
    };
    track.appendChild(t);
  }
  box.append(header, track);
}
async function openMatchAlerts() {
  const body = xDialog("Match alerts", "x-follow");
  body.appendChild(xEl("div", "x-note", "Loading…"));
  try { _matches = await xApi("GET", "/api/match-alerts"); _matchesAt = Date.now(); }
  catch { body.innerHTML = ""; body.appendChild(xEl("div", "x-note", "Couldn't load match alerts.")); return; }
  const paint = () => {
    body.innerHTML = "";
    if (!_matches.available) { body.appendChild(xEl("div", "x-note", "Match alerts need the live guide, which this account doesn't have.")); return; }
    const change = async (method, url, payload) => {
      try { _matches = await xApi(method, url, payload); _matchesAt = Date.now(); paint(); paintMatchStrip(); }
      catch { toast("Couldn't update match alerts.", 4000); }
    };
    const following = xEl("div", "x-chips");
    for (const f of _matches.follows) {
      const c = xChip(`${f.label}  ✕`, true, () => change("DELETE", `/api/match-alerts/follows/${encodeURIComponent(f.id)}`));
      c.setAttribute("aria-label", `Stop following ${f.label}`);
      following.appendChild(c);
    }
    if (!_matches.follows.length) following.appendChild(xEl("div", "x-note", "Not following anything yet."));
    const form = xEl("form", "x-form");
    const input = xEl("input");
    input.type = "text";
    input.maxLength = 40;
    input.placeholder = "Team or event";
    input.setAttribute("aria-label", "Team or event to follow");
    const add = xEl("button", "x-primary", "Follow");
    add.type = "submit";
    form.append(input, add);
    form.onsubmit = (e) => {
      e.preventDefault();
      if (input.value.trim().length >= 2) change("POST", "/api/match-alerts/follows", { label: input.value });
    };
    const sugg = xEl("div", "x-chips");
    for (const label of _matches.suggestions) sugg.appendChild(xChip(`+ ${label}`, false, () => change("POST", "/api/match-alerts/follows", { label })));
    body.append(xEl("h3", "x-label", "Following"), following, form, xEl("h3", "x-label", "Suggestions"), sugg);
  };
  paint();
}

// ── Movie night ─────────────────────────────────────────────────────────────
const _night = { profiles: new Set(), runtime: null, language: null, shown: [], opts: null };
async function openMovieNight() {
  const body = xDialog("Movie night", "x-night");
  body.appendChild(xEl("div", "x-note", "Loading…"));
  try { _night.opts = await xApi("GET", "/api/movie-night/options"); }
  catch { body.innerHTML = ""; body.appendChild(xEl("div", "x-note", "Couldn't load movie night.")); return; }
  _night.profiles = new Set(_night.opts.active ? [_night.opts.active] : []);
  _night.shown = [];
  body.innerHTML = "";
  const controls = xEl("div");
  const results = xEl("div", "night-picks");
  const go = xEl("button", "x-primary", "Pick three");
  go.type = "button";
  const clearPicks = () => { _night.shown = []; results.innerHTML = ""; go.textContent = "Pick three"; };
  const paint = () => {
    controls.innerHTML = "";
    const row = (label, chips) => {
      const wrap = xEl("div", "x-chips");
      wrap.append(...chips);
      controls.append(xEl("h3", "x-label", label), wrap);
    };
    row("Who's watching", _night.opts.profiles.map((p) => xChip(p.nick, _night.profiles.has(p.id), () => {
      if (_night.profiles.has(p.id)) _night.profiles.delete(p.id); else _night.profiles.add(p.id);
      clearPicks(); paint();
    })));
    row("Length", [null, ..._night.opts.runtimes].map((m) => xChip(m ? `Under ${m} min` : "Any", _night.runtime === m, () => {
      _night.runtime = m; clearPicks(); paint();
    })));
    row("Language", [{ code: null, label: "Any" }, ..._night.opts.languages].map((l) => xChip(l.label, _night.language === l.code, () => {
      _night.language = l.code; clearPicks(); paint();
    })));
    go.disabled = !_night.profiles.size;
  };
  go.onclick = async () => {
    go.disabled = true;
    try {
      const d = await xApi("POST", "/api/movie-night", {
        profile_ids: [..._night.profiles], max_runtime: _night.runtime, language: _night.language, exclude: _night.shown,
      });
      if (d.wrapped) _night.shown = [];
      _night.shown.push(...d.picks.map((p) => p.id));
      results.innerHTML = "";
      if (!d.picks.length) results.appendChild(xEl("div", "x-note", "Nothing fits. Try a longer runtime or any language."));
      for (const p of d.picks) results.appendChild(nightTile(p));
      go.textContent = d.picks.length ? "Three others" : "Pick three";
    } catch { toast("Couldn't pick films just now.", 4000); }
    go.disabled = !_night.profiles.size;
  };
  paint();
  body.append(controls, go, results);
}
function nightTile(p) {
  const t = xEl("button", "night-tile");
  t.type = "button";
  const art = xEl("div", "night-art");
  art.appendChild(titleCardEl(p.name));
  if (p.poster) {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.onload = () => { art.style.backgroundImage = `url("${p.poster}")`; art.innerHTML = ""; };
    img.src = p.poster;
  }
  const meta = [p.year, p.runtime ? `${p.runtime} min` : null, p.us_cert, p.rating ? `★ ${p.rating}` : null].filter(Boolean).join(" · ");
  t.append(art, xEl("div", "night-name", p.name), xEl("div", "night-meta", meta));
  t.onclick = () => {
    xClose();
    if (state.mode !== "movie") setMode("movie");
    openMovie(p, "movie");
  };
  return t;
}

document.getElementById("guide-matches-btn")?.addEventListener("click", () => openMatchAlerts());
// The guide may have painted before this file ran.
if (state.mode === "live" && !document.getElementById("guide")?.hidden) renderMatchStrip();
