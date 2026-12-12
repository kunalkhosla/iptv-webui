// Sports hub and Record live (docs/SPORTS_HUB.md, docs/RECORD_LIVE.md).
// Loaded after extras.js and uses its dialog helpers and app.js globals.
"use strict";

// ── Sports hub ──────────────────────────────────────────────────────────────
let _sports = null;
let _sportsAt = 0;
let _sportsBusy = false;
async function refreshSports(force) {
  if (_sportsBusy || (!force && Date.now() - _sportsAt < 60_000)) return;
  _sportsBusy = true;
  try { _sports = await xApi("GET", "/api/sports"); _sportsAt = Date.now(); }
  catch {}
  finally { _sportsBusy = false; }
  paintSportsStrips();
}
function sportsTile(m, { onOpen } = {}) {
  const t = xEl("button", "match-tile");
  t.type = "button";
  t.append(
    xEl("span", "match-when" + (m.live ? " live" : ""), m.live ? "Live now" : xWhen(m.start_ts)),
    xEl("span", "match-title", m.title),
    xEl("span", "match-channel", m.channel_count > 1 ? `${m.channel} +${m.channel_count - 1}` : m.channel),
  );
  t.onclick = async () => {
    if (onOpen) onOpen();
    if ((await openLiveById(m.stream_id, m)) !== true) toast("That channel isn't available right now.", 4000);
  };
  return t;
}
function sportsRail(id, title, items, extraHeader) {
  const box = xEl("section", "rail sports-rail");
  box.id = id;
  const header = xEl("div", "rail-header");
  header.appendChild(xEl("h3", "rail-title", title));
  if (extraHeader) header.appendChild(extraHeader);
  const track = xEl("div", "match-track");
  for (const m of items) track.appendChild(sportsTile(m));
  box.append(header, track);
  return box;
}
function sportsHubButton() {
  const b = xEl("button", "x-link", "Sports hub");
  b.type = "button";
  b.onclick = () => openSportsHub();
  return b;
}
// "Live now: <sport>" rails (Cricket, Soccer, Football, ...) above the TV Guide and at the top of Home.
function paintSportsStrips() {
  document.querySelectorAll(".sports-rail.auto").forEach((n) => n.remove());
  const rails = _sports?.rails || [];
  if (!rails.length) return;
  const hosts = [];
  const guide = document.getElementById("guide");
  if (guide && !guide.hidden) hosts.push([guide, guide.querySelector(".guide-scroll"), "guide"]);
  const railsEl = document.getElementById("rails");
  if (railsEl && !railsEl.hidden && state.mode !== "live" && state.view === "home") hosts.push([railsEl, railsEl.children[1] || null, "home"]);
  for (const [host, before, where] of hosts) {
    rails.forEach((r, i) => {
      const box = sportsRail(`sports-${where}-${r.sport}`, r.title, r.items, i === 0 ? sportsHubButton() : null);
      box.classList.add("auto");
      host.insertBefore(box, before);
    });
  }
}
function renderSportsStrips() {
  paintSportsStrips();
  refreshSports(false);
}
async function openSportsHub() {
  const body = xDialog("Sports hub", "x-sports");
  body.appendChild(xEl("div", "x-note", "Loading…"));
  try { _sports = await xApi("GET", "/api/sports"); _sportsAt = Date.now(); }
  catch { body.innerHTML = ""; body.appendChild(xEl("div", "x-note", "Couldn't load the sports hub.")); return; }
  body.innerHTML = "";
  if (!_sports.available) { body.appendChild(xEl("div", "x-note", "The sports hub needs the live guide, which this account doesn't have.")); return; }
  const section = (title, items) => {
    if (!items.length) return;
    body.appendChild(xEl("h3", "x-label", title));
    const grid = xEl("div", "x-sports-grid");
    for (const m of items) grid.appendChild(sportsTile(m));
    body.appendChild(grid);
  };
  if (_sports.favourites.length) section("Your teams", _sports.favourites);
  for (const s of _sports.sections) {
    body.appendChild(xEl("h2", "x-sport-name", s.label));
    section("Live now", s.live);
    section("Starting soon", s.soon);
    section("Later", s.upcoming);
  }
  if (!_sports.sections.length && !_sports.favourites.length) body.appendChild(xEl("div", "x-note", "No live sport in the guide right now."));
  const follow = xEl("button", "x-link", "Follow teams (match alerts)");
  follow.type = "button";
  follow.onclick = () => openMatchAlerts();
  body.appendChild(follow);
}

// ── Record live ─────────────────────────────────────────────────────────────
let _recs = null;
let _recsAt = 0;
let _recsBusy = false;
async function refreshRecordings(force) {
  if (_recsBusy || (!force && Date.now() - _recsAt < 15_000)) return _recs;
  _recsBusy = true;
  try { _recs = await xApi("GET", "/api/recordings"); _recsAt = Date.now(); }
  catch {}
  finally { _recsBusy = false; }
  syncRecordButtons();
  return _recs;
}
const recAvailable = () => !!_recs?.available;
const REC_ERRORS = {
  not_watching: "Start watching the channel first.",
  disk_low: "Not enough disk space to record.",
  quota: "The recordings limit is reached. Delete some first.",
  too_many: "Too many recordings at once.",
  not_allowed: "Recording isn't available for this profile.",
};
async function recordLive(streamId, prog, mode) {
  try {
    const r = await fetch("/api/recordings", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stream_id: Number(streamId), mode, title: prog?.title || "", start_ts: prog?.start_ts || null, stop_ts: prog?.stop_ts || null }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { toast(d.message || REC_ERRORS[d.error] || "Couldn't start the recording.", 4500); return false; }
    _recs = d.recordings ? d : _recs; _recsAt = Date.now();
    toast(d.existing ? "Already recording that." : mode === "programme" && prog?.start_ts * 1000 > Date.now() ? `Scheduled: ${prog.title}` : "Recording started.", 3000);
    syncRecordButtons();
    return true;
  } catch { toast("Couldn't start the recording.", 4500); return false; }
}
// Record buttons on the channel page (now / next).
function addRecordControls(body, ch) {
  refreshRecordings(false).then(() => {
    if (!recAvailable() || !body.isConnected) return;
    const wrap = xEl("div", "x-rec-row");
    const mk = (label, p) => {
      const b = xEl("button", "x-link x-rec", label);
      b.type = "button";
      b.onclick = async () => { b.disabled = true; await recordLive(ch.id, p, "programme"); b.disabled = false; };
      wrap.appendChild(b);
    };
    if (ch.now && ch.now.stop_ts * 1000 > Date.now()) mk(`Record: ${ch.now.title}`, ch.now);
    if (ch.next) mk(`Record next: ${ch.next.title}`, ch.next);
    if (wrap.childElementCount) body.appendChild(wrap);
  });
}
// The guide's programme blocks.
function recordButton(streamId, p) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "gp-rec";
  b.hidden = !recAvailable();
  b.dataset.sid = String(streamId);
  b.title = "Record this";
  b.setAttribute("aria-label", `Record ${p.title || "this programme"}`);
  b.textContent = "●";
  b.onclick = async (e) => { e.stopPropagation(); b.disabled = true; await recordLive(streamId, p, "programme"); b.disabled = false; };
  return b;
}
// The live player's Record button.
const _recBtn = document.getElementById("player-record");
async function recordWatching() {
  const pl = state.playing;
  if (!pl || pl.mode !== "live") return;
  _recBtn.disabled = true;
  let prog = null;
  try {
    const epg = await xApi("GET", `/api/epg/short/${pl.item.id}`);
    const now = Date.now() / 1000;
    prog = (epg.programs || []).find((p) => p.start_ts <= now && p.stop_ts > now) || null;
  } catch {}
  await recordLive(pl.item.id, prog || { title: pl.item.name }, "now");
  _recBtn.disabled = false;
}
function syncRecordButtons() {
  const ok = recAvailable();
  document.querySelectorAll(".gp-rec").forEach((b) => { b.hidden = !ok; });
  if (_recBtn) {
    const live = !!state.playing && state.playing.mode === "live";
    _recBtn.hidden = !(ok && live);
    const active = ok && live && (_recs.recordings || []).some((r) => (r.state === "recording" || r.state === "waiting") && String(r.stream_id) === String(state.playing.item.id));
    _recBtn.classList.toggle("on", !!active);
  }
}
if (_recBtn) {
  _recBtn.addEventListener("click", recordWatching);
  setInterval(() => { if (state.playing?.mode === "live") refreshRecordings(false); else syncRecordButtons(); }, 5000);
}

// ── My recordings ───────────────────────────────────────────────────────────
function recDuration(sec) {
  if ((sec || 0) < 60) return `${Math.round(sec || 0)} s`;
  const m = Math.floor(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
function recSize(bytes) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}
function recStatus(r) {
  switch (r.state) {
    case "scheduled": return `Scheduled ${xWhen(r.start_ts || r.created_at)}`;
    case "waiting": return ({ viewer: "Waiting: someone is watching another channel", grace: "Waiting for the connection", queue: "Waiting for the connection", retry: "Retrying", start: "Starting soon" })[r.waiting_for] || "Waiting";
    case "recording": return `Recording${r.pct != null ? ` ${r.pct}%` : ""} · ${recDuration(r.duration_sec)} · ${recSize(r.bytes)}${r.source === "viewer" ? " · from your player" : ""}`;
    case "finishing": return "Finishing…";
    case "done": return `${recDuration(r.duration_sec)} · ${recSize(r.bytes)}${r.note ? ` · ${r.note}` : ""}`;
    case "failed": return r.note || "Failed";
    default: return r.state;
  }
}
async function openRecordings() {
  const body = xDialog("My recordings", "x-recs");
  body.appendChild(xEl("div", "x-note", "Loading…"));
  await refreshRecordings(true);
  const paint = async () => {
    body.innerHTML = "";
    if (!recAvailable()) { body.appendChild(xEl("div", "x-note", "Recording isn't available for this profile.")); return; }
    const list = _recs.recordings || [];
    if (!list.length) body.appendChild(xEl("div", "x-note", "Nothing recorded yet. Use the ● on a guide programme, the channel page or the player."));
    for (const r of list) {
      const row = xEl("div", "x-rec-item");
      const info = xEl("div", "x-rec-info");
      info.append(xEl("div", "x-rec-title", r.title), xEl("div", "x-rec-meta", `${r.channel} · ${recStatus(r)}`));
      const actions = xEl("div", "x-rec-actions");
      const act = (label, fn, danger) => {
        const b = xEl("button", "x-link" + (danger ? " danger" : ""), label);
        b.type = "button";
        b.onclick = async () => { b.disabled = true; try { await fn(); } catch { toast("That didn't work.", 3000); } await refreshRecordings(true); paint(); };
        actions.appendChild(b);
      };
      if (r.playable) {
        act("Play", async () => { xClose(); play("disk", { id: r.disk_id, name: r.title, container: "mp4" }, r.title); });
      }
      if (r.state === "recording" || r.state === "waiting" || r.state === "scheduled") act("Stop", () => xApi("POST", `/api/recordings/${r.id}/stop`));
      act("Delete", async () => { if (confirm(`Delete "${r.title}"?`)) await xApi("DELETE", `/api/recordings/${r.id}`); }, true);
      row.append(info, actions);
      body.appendChild(row);
    }
    const s = _recs.settings;
    const foot = xEl("div", "x-note", `Disk: ${_recs.free_gb ?? "?"} GB free (recording stops at ${s.floorGb} GB). Max ${s.maxMinutes} min each. ${s.autoDeleteDays ? `Auto-delete after ${s.autoDeleteDays} days.` : "Kept until you delete them."}`);
    body.appendChild(foot);
    const form = xEl("div", "x-form");
    const days = xEl("input");
    days.type = "number"; days.min = "0"; days.max = "365"; days.value = String(s.autoDeleteDays);
    days.setAttribute("aria-label", "Auto-delete after days, 0 keeps everything");
    const mins = xEl("input");
    mins.type = "number"; mins.min = "5"; mins.max = "720"; mins.value = String(s.maxMinutes);
    mins.setAttribute("aria-label", "Longest recording in minutes");
    const save = xEl("button", "x-primary", "Save");
    save.type = "button";
    save.onclick = async () => {
      try { _recs = await xApi("PUT", "/api/recordings/settings", { autoDeleteDays: Number(days.value) || 0, maxMinutes: Number(mins.value) || 240 }); paint(); toast("Saved.", 1500); }
      catch { toast("Couldn't save.", 3000); }
    };
    form.append(xEl("label", "x-note", "Auto-delete (days, 0 = keep)"), days, xEl("label", "x-note", "Max minutes"), mins, save);
    body.appendChild(form);
  };
  await paint();
  // Live progress while the dialog is open.
  const timer = setInterval(async () => { if (!_xDialog || !body.isConnected) { clearInterval(timer); return; } await refreshRecordings(true); paint(); }, 5000);
}
document.getElementById("guide-sports-btn")?.addEventListener("click", () => openSportsHub());
document.getElementById("guide-recordings-btn")?.addEventListener("click", () => openRecordings());
// The guide / Home may have painted before this file ran.
if (state.mode === "live" && !document.getElementById("guide")?.hidden) renderSportsStrips();
refreshRecordings(false);
