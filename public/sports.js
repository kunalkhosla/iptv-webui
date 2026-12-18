// Sports hub and Record live (docs/SPORTS_HUB.md, docs/RECORD_LIVE.md).
// Loaded after extras.js and uses its dialog helpers and app.js globals.
"use strict";

// ── Sports hub ──────────────────────────────────────────────────────────────
let _sports = null;
let _sportsAt = 0;
let _sportsBusy = false;
let _sportsErr = false;
async function refreshSports(force) {
  if (_sportsBusy || (!force && Date.now() - _sportsAt < 60_000)) return;
  _sportsBusy = true;
  try { _sports = await xApi("GET", "/api/sports"); _sportsAt = Date.now(); _sportsErr = false; }
  catch { if (!_sports) _sportsErr = true; }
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
// ── Live > Channels | Sports ────────────────────────────────────────────────
// Home and the guide carry no sports rails. The hub is one list at a time under chips:
// Now, My teams, the six main sports that have events (ordered by live count), More.
// Same rules as the phone and TV apps (SportsHubLogic).
const SPORT_ORDER = ["soccer", "cricket", "football", "basketball", "baseball", "tennis"];
const SPORT_MORE = ["rugby", "racing", "golf", "hockey", "combat", "other"];
const SPORT_NAME = { soccer: "Soccer", cricket: "Cricket", football: "Football", basketball: "Basketball", baseball: "Baseball", tennis: "Tennis", rugby: "Rugby", racing: "Racing", golf: "Golf", hockey: "Hockey", combat: "Boxing / UFC", other: "Other" };
function paintSportsStrips() {
  const seg = document.getElementById("live-seg");
  if (seg) { const ok = !(state.activeProfile && state.activeProfile.kidsBirthYear) && !(_sports && !_sports.available); seg.hidden = !ok; if (!ok && _hubShown()) setLiveSeg("channels"); }
  if (_hubShown()) paintSportsHub(); if (typeof paintHomeSportsChip === "function") paintHomeSportsChip(); }
function renderSportsStrips() { paintSportsStrips(); refreshSports(false); }

let _hubChip = (() => { try { return localStorage.getItem("khouch_sports_chip") || "now"; } catch { return "now"; } })();
let _hubOpen = new Set(); // expanded "Later" / "Show all" blocks
const _hubShown = () => { const g = document.getElementById("guide"); return !!g && !g.hidden && g.classList.contains("sports-mode"); };

function hubModel() {
  const sp = _sports || { sections: [], favourites: [] };
  const byKey = new Map();
  const sports = new Map(); // sport -> items
  for (const sec of sp.sections) {
    for (const m of [...sec.live, ...sec.soon, ...sec.upcoming]) {
      if (byKey.has(m.key)) continue;
      byKey.set(m.key, m);
      if (!sports.has(m.sport)) sports.set(m.sport, []);
      sports.get(m.sport).push(m);
    }
  }
  const all = [...byKey.values()].sort((x, y) => (y.live - x.live) || (x.start_ts - y.start_ts));
  const live = (xs) => xs.filter((m) => m.live).length;
  const main = SPORT_ORDER.filter((k) => sports.has(k)).sort((x, y) => live(sports.get(y)) - live(sports.get(x)) || SPORT_ORDER.indexOf(x) - SPORT_ORDER.indexOf(y));
  const more = all.filter((m) => !SPORT_ORDER.includes(m.sport));
  const fav = sp.favourites || [];
  const nowTs = Date.now() / 1000;
  const now = all.filter((m) => m.live || m.start_ts - nowTs <= 3 * 3600);
  return { all, sports, main, more, fav, now, live };
}
function hubRow(m, showSport) {
  const r = xEl("button", "hub-row" + (m.live ? " is-live" : ""));
  r.type = "button";
  const when = xEl("span", "hub-when");
  if (m.live) when.append(xEl("span", "hub-live", "LIVE"));
  else { const mins = Math.round((m.start_ts - Date.now() / 1000) / 60); when.textContent = mins > 0 && mins < 90 ? `in ${mins} min` : xWhen(m.start_ts); }
  const colon = m.title.indexOf(":");
  const league = colon > 0 && !/\d/.test(m.title.slice(0, colon)) ? m.title.slice(0, colon) : "";
  const name = colon > 0 && league ? m.title.slice(colon + 1).trim() : m.title;
  const sportName = SPORT_NAME[m.sport] || "";
  const tag = [showSport && sportName.toLowerCase() !== league.toLowerCase() ? sportName : "", league, m.channel_count > 1 ? `${m.channel} +${m.channel_count - 1}` : m.channel].filter(Boolean).join(" \u00b7 ");
  r.append(when, xEl("span", "hub-name", name), xEl("span", "hub-tag", tag));
  r.onclick = async () => { if ((await openLiveById(m.stream_id, m)) !== true) toast("That channel isn't available right now.", 4000); };
  return r;
}
function hubBlock(host, id, title, items, { showSport, collapsed, cap = 8 }) {
  if (!items.length) return;
  const head = xEl("h3", "hub-head", title);
  if (collapsed) {
    const b = xEl("button", "hub-fold", `${title} ${items.length}`);
    b.type = "button"; b.setAttribute("aria-expanded", String(_hubOpen.has(id)));
    b.onclick = () => { _hubOpen.has(id) ? _hubOpen.delete(id) : _hubOpen.add(id); paintSportsHub(); };
    host.append(b);
    if (!_hubOpen.has(id)) return;
  } else host.append(head);
  const open = _hubOpen.has(id + ":all");
  const list = xEl("div", "hub-list");
  for (const m of (open ? items : items.slice(0, cap))) list.append(hubRow(m, showSport));
  host.append(list);
  if (items.length > cap) {
    const more = xEl("button", "x-link hub-more", open ? "Show fewer" : `Show all ${items.length}`);
    more.type = "button";
    more.onclick = () => { open ? _hubOpen.delete(id + ":all") : _hubOpen.add(id + ":all"); paintSportsHub(); };
    host.append(more);
  }
}
function paintSportsHub() {
  const host = document.getElementById("sports-hub");
  if (!host) return;
  host.replaceChildren();
  if (_sports && !_sports.available) { host.append(xEl("div", "x-note", "Sports needs the live guide, which this account doesn't have.")); return; }
  if (!_sports && _sportsErr) {
    host.append(xEl("div", "x-note", "Couldn't load sports."));
    const retry = xEl("button", "x-link", "Try again"); retry.type = "button"; retry.onclick = () => { _sportsErr = false; paintSportsHub(); refreshSports(true); };
    host.append(retry); return;
  }
  if (!_sports) { host.append(xEl("div", "x-note", "Loading\u2026")); return; }
  const M = hubModel();
  const chips = [["now", "Now", M.live(M.all)]];
  if (M.fav.length) chips.push(["fav", "My teams", M.live(M.fav)]);
  for (const k of M.main) chips.push([k, SPORT_NAME[k], M.live(M.sports.get(k))]);
  if (M.more.length) chips.push(["more", "More", M.live(M.more)]);
  if (!chips.some((c) => c[0] === _hubChip)) _hubChip = "now";
  const bar = xEl("div", "hub-chips"); bar.setAttribute("role", "tablist");
  for (const [k, label, n] of chips) {
    const c = xEl("button", "hub-chip" + (k === _hubChip ? " on" : "")); c.type = "button"; c.setAttribute("role", "tab"); c.setAttribute("aria-selected", String(k === _hubChip));
    if (n) c.append(xEl("span", "hub-dot"));
    c.append(label); if (n) c.append(xEl("span", "hub-n", String(n)));
    c.onclick = () => { _hubChip = k; try { localStorage.setItem("khouch_sports_chip", k); } catch {} paintSportsHub(); };
    bar.append(c);
  }
  host.append(bar);
  const body = xEl("div", "hub-body"); host.append(body);
  const nowTs = Date.now() / 1000;
  const dayOf = (m) => Math.round((new Date(m.start_ts * 1000).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  if (_hubChip === "now") {
    const favNow = M.fav.filter((m) => m.live || m.start_ts - nowTs <= 3 * 3600).slice(0, 4);
    const favKeys = new Set(favNow.map((m) => m.key));
    const rest = M.now.filter((m) => !favKeys.has(m.key));
    hubBlock(body, "h-fav", "Your teams", favNow, { showSport: true });
    hubBlock(body, "h-live", "Live now", rest.filter((m) => m.live), { showSport: true });
    hubBlock(body, "h-soon", "Starting soon", rest.filter((m) => !m.live), { showSport: true });
    hubBlock(body, "h-later", "Later", M.all.filter((m) => !m.live && m.start_ts - nowTs > 3 * 3600), { showSport: true, collapsed: true });
    if (!M.all.length) body.append(xEl("div", "x-note", "No live sport in the guide right now."));
  } else {
    const items = _hubChip === "fav" ? M.fav : _hubChip === "more" ? M.more : (M.sports.get(_hubChip) || []);
    const mixed = _hubChip === "fav" || _hubChip === "more";
    const rank = (xs) => xs.slice().sort((x, y) => (y.live - x.live) || (x.start_ts - y.start_ts));
    const sorted = rank(items);
    hubBlock(body, `${_hubChip}-live`, "Live now", sorted.filter((m) => m.live), { showSport: mixed });
    hubBlock(body, `${_hubChip}-today`, "Today", sorted.filter((m) => !m.live && dayOf(m) <= 0), { showSport: mixed });
    hubBlock(body, `${_hubChip}-tom`, "Tomorrow", sorted.filter((m) => !m.live && dayOf(m) === 1), { showSport: mixed });
    hubBlock(body, `${_hubChip}-later`, "Later", sorted.filter((m) => !m.live && dayOf(m) > 1), { showSport: mixed, collapsed: true });
  }
  const follow = xEl("button", "x-link", "Follow teams (match alerts)"); follow.type = "button"; follow.onclick = () => openMatchAlerts();
  host.append(follow);
}
function setLiveSeg(which) {
  const g = document.getElementById("guide");
  if (!g) return;
  g.classList.toggle("sports-mode", which === "sports");
  document.querySelectorAll("#live-seg button").forEach((b) => { b.classList.toggle("on", b.dataset.seg === which); b.setAttribute("aria-selected", String(b.dataset.seg === which)); });
  if (which === "sports") { paintSportsHub(); refreshSports(true); }
}
function ensureLiveSeg() {
  const g = document.getElementById("guide");
  if (!g || document.getElementById("live-seg")) return;
  const tb = g.querySelector(".guide-toolbar");
  const h2 = tb.querySelector("h2");
  const seg = xEl("div", "live-seg"); seg.id = "live-seg"; seg.setAttribute("role", "tablist");
  for (const [k, label] of [["channels", "Channels"], ["sports", "Sports"]]) {
    const b = xEl("button", "live-seg-btn" + (k === "channels" ? " on" : ""), label); b.type = "button"; b.dataset.seg = k; b.setAttribute("role", "tab");
    b.onclick = () => setLiveSeg(k);
    seg.append(b);
  }
  h2.replaceWith(seg, h2);
  const old = document.getElementById("guide-sports-btn"); if (old) old.remove();
  const hub = xEl("div", "sports-hub"); hub.id = "sports-hub";
  g.insertBefore(hub, g.querySelector(".guide-tabs"));
}
function openSportsHub() {
  if (state.mode !== "live") setMode("live");
  ensureLiveSeg();
  setLiveSeg("sports");
}
ensureLiveSeg();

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
document.getElementById("guide-recordings-btn")?.addEventListener("click", () => openRecordings());
// The guide / Home may have painted before this file ran.
if (state.mode === "live" && !document.getElementById("guide")?.hidden) renderSportsStrips();
refreshRecordings(false);
