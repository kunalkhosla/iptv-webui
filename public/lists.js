// Named lists, send-to, and the play queue (docs/LISTS.md). Loaded after
// extras.js and app.js; uses their globals (state, xDialog, openMovie, play …).
"use strict";

const LISTS = { overview: null, queueCount: 0, advancing: false };

async function lApi(method, url, body) {
  const r = await fetch(url, {
    method, cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; e.body = data; throw e; }
  return data;
}

async function refreshListsOverview() {
  try {
    LISTS.overview = await lApi("GET", "/api/lists");
    LISTS.queueCount = LISTS.overview.queue.count;
  } catch {}
  paintQueueButton();
  return LISTS.overview;
}
function paintQueueButton() {
  const b = document.getElementById("player-queue");
  if (!b) return;
  b.hidden = !(state.playing && LISTS.queueCount > 0);
  b.dataset.count = LISTS.queueCount > 0 ? String(LISTS.queueCount) : "";
  b.title = LISTS.queueCount > 0 ? `Play queue (${LISTS.queueCount})` : "Play queue";
}

// ── Opening and playing a title ─────────────────────────────────────────────
function openListTitle(t) {
  xClose();
  if (t.mode === "series") openSeries(t);
  else if (t.mode === "disk" && t.isSeriesGroup) openDiskSeriesGroup(t);
  else openMovie(t, t.mode);
}
function waitFor(cond, ms = 10000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (cond()) return resolve(true);
      if (Date.now() - t0 > ms) return resolve(false);
      setTimeout(tick, 150);
    };
    tick();
  });
}
// Plays a queue entry the way its title page's Play button would.
async function playQueueEntry(e) {
  const t = e.tile;
  if (e.mode === "movie" || (e.mode === "disk" && !t.isSeriesGroup)) {
    if (!el.seriesPanel.hidden) { try { closeDetail(); } catch {} }
    play(e.mode, { id: t.id, name: t.name, container: t.container || "mp4" }, t.name);
    return;
  }
  if (e.mode === "disk") {
    await openDiskSeriesGroup(t);
    await waitFor(() => state.openDiskSeriesData);
    const data = state.openDiskSeriesData;
    const hit = data && findEpisode(data, e.season, e.episode);
    const pick = hit || (data && pickResumeOrFirstEpisode(state.openDiskSeries, data, "disk"));
    if (pick) playDiskEpisode(t, hit ? hit.ep : pick.ep, hit ? hit.sn : pick.sn);
    return;
  }
  await openSeries(t);
  const data = state.openSeriesData;
  if (!data) { toast("Couldn't load that series.", 4000); return; }
  const hit = findEpisode(data, e.season, e.episode);
  const pick = hit || pickResumeOrFirstEpisode(t, data);
  if (pick) playEpisode(t, pick.ep, pick.sn, data);
}
function findEpisode(data, season, episode) {
  if (season == null || episode == null) return null;
  const list = (data.episodes || {})[String(season)] || [];
  const ep = list.find((x) => Number(x.episode_num) === Number(episode));
  return ep ? { ep, sn: String(season) } : null;
}
function entryLabel(e) {
  const base = e.tile.name;
  return e.season != null ? `${base} · S${e.season}E${e.episode}` : base;
}

// A title ended: the queue goes first (before the next episode). Sync answer from the
// cached count; the advance itself is a call that may find nothing playable.
function queueOnEnded(fallback) {
  if (LISTS.queueCount <= 0 || LISTS.advancing) return false;
  LISTS.advancing = true;
  (async () => {
    try {
      const r = await lApi("POST", "/api/queue/advance");
      LISTS.queueCount = r.remaining;
      paintQueueButton();
      if (r.entry) { toast(`Up next from your queue: ${entryLabel(r.entry)}`, 3500); await playQueueEntry(r.entry); }
      else if (fallback) fallback();
    } catch { LISTS.queueCount = 0; paintQueueButton(); if (fallback) fallback(); }
    finally { LISTS.advancing = false; }
  })();
  return true;
}

// ── Small pieces ────────────────────────────────────────────────────────────
function lBtn(label, cls, onClick, aria) {
  const b = xEl("button", cls || "x-mini", label);
  b.type = "button";
  if (aria) b.setAttribute("aria-label", aria);
  b.onclick = onClick;
  return b;
}
function lThumb(tile) {
  const art = xEl("div", "list-art");
  art.appendChild(titleCardEl(tile.name));
  if (tile.poster || tile.icon) {
    const url = tile.poster || tile.icon;
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.onload = () => { art.style.backgroundImage = `url(${JSON.stringify(url)})`; art.innerHTML = ""; };
    img.src = url;
  }
  return art;
}
function lNewListForm(onCreate, placeholder) {
  const form = xEl("form", "x-form");
  const input = xEl("input");
  input.type = "text";
  input.maxLength = 40;
  input.placeholder = placeholder || "New list name";
  input.setAttribute("aria-label", "New list name");
  const add = xEl("button", "x-primary", "Create");
  add.type = "submit";
  form.append(input, add);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    add.disabled = true;
    try { await onCreate(name); }
    catch (e) { toast(e.status === 409 ? "You already have a list with that name." : "Couldn't create the list.", 4000); }
    add.disabled = false;
  };
  return form;
}

// ── Add to list / queue / send (title page and tile menu) ───────────────────
async function openListsFor(mode, tile) {
  const body = xDialog(`Lists · ${tile.name}`, "x-lists");
  body.appendChild(xEl("div", "x-note", "Loading…"));
  let ov, here, targets;
  try {
    [ov, here, targets] = await Promise.all([
      lApi("GET", "/api/lists"),
      lApi("GET", `/api/lists/for/${mode}/${tile.id}`),
      lApi("GET", "/api/lists/send-targets"),
    ]);
  } catch { body.innerHTML = ""; body.appendChild(xEl("div", "x-note", "Couldn't load your lists.")); return; }
  const paint = () => {
    body.innerHTML = "";
    const toggle = async (listId, on) => {
      try {
        if (on) await lApi("DELETE", `/api/lists/${listId}/items/${mode}/${tile.id}`);
        else await lApi("POST", `/api/lists/${listId}/items`, { mode, id: tile.id });
        if (listId === "shared") here.shared = !on;
        else here.lists = on ? here.lists.filter((x) => x !== listId) : [...here.lists, listId];
        paint();
        refreshListsOverview();
      } catch (e) { toast(e.status === 404 ? "That title isn't available on this profile." : "Couldn't update the list.", 4000); }
    };
    const chips = xEl("div", "x-chips");
    chips.appendChild(xChip("Household list", here.shared, () => toggle("shared", here.shared)));
    for (const l of ov.lists) chips.appendChild(xChip(l.name, here.lists.includes(l.id), () => toggle(l.id, here.lists.includes(l.id))));
    body.append(xEl("h3", "x-label", "Add to a list"), chips);
    body.appendChild(lNewListForm(async (name) => {
      await lApi("POST", "/api/lists", { name, mode, id: tile.id });
      ov = await lApi("GET", "/api/lists");
      here = await lApi("GET", `/api/lists/for/${mode}/${tile.id}`);
      paint();
      refreshListsOverview();
    }, "New list with this title"));

    const q = xEl("div", "x-chips");
    const queue = async (position) => {
      try {
        await lApi("POST", "/api/queue", { mode, id: tile.id, position });
        toast(position === "next" ? "Playing next." : "Added to the queue.", 2500);
        await refreshListsOverview();
        here.queued = true;
        paint();
      } catch (e) { toast(e.status === 409 ? "The queue is full." : "Couldn't add to the queue.", 4000); }
    };
    q.append(xChip("Play next", false, () => queue("next")), xChip(here.queued ? "In the queue" : "Add to queue", here.queued, () => queue("end")));
    body.append(xEl("h3", "x-label", "Play queue"), q);

    if (targets.profiles.length) {
      const s = xEl("div", "x-chips");
      for (const p of targets.profiles) {
        s.appendChild(xChip(p.nick, false, async () => {
          try {
            const r = await lApi("POST", "/api/lists/send", { mode, id: tile.id, to: p.id });
            toast(r.added ? `Sent to ${p.nick}'s Watch Later.` : `${p.nick} already has it.`, 3000);
          } catch (e) {
            toast(e.status === 422 ? `Not suitable for ${p.nick}.` : e.status === 403 ? `${p.nick}'s profile is locked.` : "Couldn't send it.", 4000);
          }
        }));
      }
      body.append(xEl("h3", "x-label", "Send to a profile's Watch Later"), s);
    }
  };
  paint();
}

// Title page button.
function titlePageTile() {
  if (state.openMovie) {
    const m = state.openMovie;
    return { mode: state.openMovieMode || "movie", tile: { id: m.id, name: m.name, icon: m.icon, poster: m.poster } };
  }
  if (state.openSeries) return { mode: "series", tile: { id: state.openSeries.id, name: state.openSeries.name, icon: state.openSeries.icon, poster: state.openSeries.poster } };
  if (state.openDiskSeries) return { mode: "disk", tile: { id: state.openDiskSeries.id, name: state.openDiskSeries.name, icon: state.openDiskSeries.icon } };
  return null;
}
document.getElementById("series-lists-btn")?.addEventListener("click", () => {
  const t = titlePageTile();
  if (t) openListsFor(t.mode, t.tile);
});

// ── Tile menu: right-click or long-press on any title tile ──────────────────
let _tileMenu = null;
function closeTileMenu() { if (_tileMenu) { _tileMenu.remove(); _tileMenu = null; } }
function openTileMenu(card, x, y) {
  closeTileMenu();
  const mode = card.dataset.vmode, item = card._item;
  if (!item || !mode || mode === "live") return;
  const menu = xEl("div", "tile-menu");
  menu.setAttribute("role", "menu");
  const act = (label, fn) => {
    const b = xEl("button", null, label);
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.onclick = () => { closeTileMenu(); fn(); };
    menu.appendChild(b);
  };
  const tile = { id: item.id, name: item.name, icon: item.icon, poster: item.poster };
  act("Add to list…", () => openListsFor(mode, tile));
  act("Play next", () => lApi("POST", "/api/queue", { mode, id: item.id, position: "next" }).then(() => { toast("Playing next.", 2500); refreshListsOverview(); }).catch(() => toast("Couldn't add to the queue.", 4000)));
  act("Add to queue", () => lApi("POST", "/api/queue", { mode, id: item.id, position: "end" }).then(() => { toast("Added to the queue.", 2500); refreshListsOverview(); }).catch(() => toast("Couldn't add to the queue.", 4000)));
  document.body.appendChild(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
  _tileMenu = menu;
  menu.querySelector("button")?.focus();
}
document.addEventListener("contextmenu", (e) => {
  const card = e.target.closest?.(".channel[data-vmode]");
  if (!card) return;
  e.preventDefault();
  openTileMenu(card, e.clientX, e.clientY);
});
document.addEventListener("click", (e) => { if (_tileMenu && !_tileMenu.contains(e.target)) closeTileMenu(); }, true);
document.addEventListener("keydown", (e) => { if (_tileMenu && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeTileMenu(); } }, true);
// Touch: a long press (~500 ms without moving) opens the same menu and swallows the tap.
(() => {
  let timer = null, sx = 0, sy = 0, fired = false;
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  document.addEventListener("touchstart", (e) => {
    const card = e.target.closest?.(".channel[data-vmode]");
    cancel(); fired = false;
    if (!card || e.touches.length !== 1) return;
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    timer = setTimeout(() => { timer = null; fired = true; openTileMenu(card, sx, sy); }, 500);
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    const t = e.touches[0];
    if (timer && (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10)) cancel();
  }, { passive: true });
  document.addEventListener("touchend", (e) => { cancel(); if (fired) { e.preventDefault(); fired = false; } });
  document.addEventListener("touchcancel", cancel);
})();

// ── My lists ────────────────────────────────────────────────────────────────
async function openMyLists() {
  const body = xDialog("My lists", "x-lists");
  await paintListsHome(body);
}
async function paintListsHome(body) {
  body.innerHTML = "";
  body.appendChild(xEl("div", "x-note", "Loading…"));
  let ov;
  try { ov = await refreshListsOverview(); if (!ov) throw new Error("none"); }
  catch { body.innerHTML = ""; body.appendChild(xEl("div", "x-note", "Couldn't load your lists.")); return; }
  body.innerHTML = "";
  const rows = xEl("div", "list-rows");
  const row = (label, sub, onClick) => {
    const b = xEl("button", "list-row");
    b.type = "button";
    b.append(xEl("span", "list-row-name", label), xEl("span", "list-row-sub", sub));
    b.onclick = onClick;
    rows.appendChild(b);
  };
  row("Play queue", `${ov.queue.count} up next`, () => paintQueue(body));
  row("Household list", `${ov.shared.count} shared`, () => paintList(body, "shared"));
  for (const l of ov.lists) row(l.name, `${l.count}${l.home ? " · on Home" : ""}`, () => paintList(body, l.id));
  body.appendChild(rows);
  if (!ov.lists.length) body.appendChild(xEl("div", "x-note", "No lists yet. Make one for a movie night, a kids weekend, a sport."));
  body.appendChild(lNewListForm(async (name) => {
    const made = await lApi("POST", "/api/lists", { name });
    paintList(body, made.id);
  }));
}

async function paintList(body, id) {
  body.innerHTML = "";
  body.appendChild(xEl("div", "x-note", "Loading…"));
  let list;
  try { list = await lApi("GET", `/api/lists/${id}`); }
  catch { await paintListsHome(body); return; }
  body.innerHTML = "";
  const head = xEl("div", "list-head");
  head.appendChild(lBtn("‹ Lists", "x-mini", () => paintListsHome(body)));
  head.appendChild(xEl("h3", "list-title", list.name));
  body.appendChild(head);
  if (!list.shared) {
    const bar = xEl("div", "x-chips list-bar");
    bar.appendChild(xChip(list.home ? "On Home: yes" : "On Home: no", list.home, async () => {
      try { await lApi("PATCH", `/api/lists/${id}`, { home: !list.home }); paintList(body, id); }
      catch { toast("Couldn't change that.", 4000); }
    }));
    bar.appendChild(xChip("Rename", false, async () => {
      const name = (prompt("List name", list.name) || "").trim();
      if (!name || name === list.name) return;
      try { await lApi("PATCH", `/api/lists/${id}`, { name }); paintList(body, id); }
      catch (e) { toast(e.status === 409 ? "You already have a list with that name." : "Couldn't rename it.", 4000); }
    }));
    bar.appendChild(xChip("Delete list", false, async () => {
      if (!confirm(`Delete "${list.name}"?`)) return;
      try { await lApi("DELETE", `/api/lists/${id}`); paintListsHome(body); }
      catch { toast("Couldn't delete it.", 4000); }
    }));
    body.appendChild(bar);
  }
  if (!list.items.length) body.appendChild(xEl("div", "x-note", "Nothing here yet. Add titles from a title page or with a long-press on a tile."));
  const keys = list.items.map((t) => `${t.mode}:${t.id}`);
  const move = async (i, d) => {
    const next = keys.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    try { await lApi("PUT", `/api/lists/${id}/order`, { keys: next }); paintList(body, id); }
    catch { toast("Couldn't reorder.", 4000); }
  };
  list.items.forEach((t, i) => {
    const r = xEl("div", "list-item");
    const open = xEl("button", "list-item-main");
    open.type = "button";
    open.append(lThumb(t), xEl("span", "list-item-name", t.name), xEl("span", "list-item-sub", [t.year, t.us_cert].filter(Boolean).join(" · ")));
    open.onclick = () => openListTitle(t);
    r.appendChild(open);
    const acts = xEl("span", "list-item-acts");
    const up = lBtn("▲", "x-mini", () => move(i, -1), `Move ${t.name} up`);
    const down = lBtn("▼", "x-mini", () => move(i, 1), `Move ${t.name} down`);
    up.disabled = i === 0;
    down.disabled = i === list.items.length - 1;
    acts.append(up, down, lBtn("✕", "x-mini", async () => {
      try { await lApi("DELETE", `/api/lists/${id}/items/${t.mode}/${t.id}`); paintList(body, id); }
      catch { toast("Couldn't remove it.", 4000); }
    }, `Remove ${t.name}`));
    r.appendChild(acts);
    body.appendChild(r);
  });
}

// ── The queue ───────────────────────────────────────────────────────────────
async function openQueue() {
  const body = xDialog("Play queue", "x-lists");
  await paintQueue(body, true);
}
async function paintQueue(body, standalone) {
  body.innerHTML = "";
  body.appendChild(xEl("div", "x-note", "Loading…"));
  let q;
  try { q = await lApi("GET", "/api/queue"); }
  catch { body.innerHTML = ""; body.appendChild(xEl("div", "x-note", "Couldn't load the queue.")); return; }
  LISTS.queueCount = q.total;
  paintQueueButton();
  body.innerHTML = "";
  const head = xEl("div", "list-head");
  if (!standalone) head.appendChild(lBtn("‹ Lists", "x-mini", () => paintListsHome(body)));
  head.appendChild(xEl("h3", "list-title", "Play queue"));
  body.appendChild(head);
  if (!q.items.length) {
    body.appendChild(xEl("div", "x-note", "The queue is empty. Use Play next or Add to queue on a title."));
    return;
  }
  const bar = xEl("div", "x-chips list-bar");
  bar.appendChild(xChip("Clear queue", false, async () => {
    try { await lApi("DELETE", "/api/queue"); paintQueue(body, standalone); } catch { toast("Couldn't clear it.", 4000); }
  }));
  body.appendChild(bar);
  const qids = q.items.map((e) => e.qid);
  const move = async (i, d) => {
    const next = qids.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    try { await lApi("PUT", "/api/queue/order", { qids: next }); paintQueue(body, standalone); }
    catch { toast("Couldn't reorder.", 4000); }
  };
  q.items.forEach((e, i) => {
    const r = xEl("div", "list-item");
    const open = xEl("button", "list-item-main");
    open.type = "button";
    open.append(lThumb(e.tile), xEl("span", "list-item-name", entryLabel(e)), xEl("span", "list-item-sub", i === 0 ? "Up next" : `#${i + 1}`));
    open.onclick = async () => {
      // Jump to it: it leaves the queue, the rest stay.
      try { await lApi("DELETE", `/api/queue/${e.qid}`); } catch {}
      xClose();
      LISTS.queueCount = Math.max(0, LISTS.queueCount - 1);
      playQueueEntry(e);
    };
    r.appendChild(open);
    const acts = xEl("span", "list-item-acts");
    const up = lBtn("▲", "x-mini", () => move(i, -1), `Move ${e.tile.name} up`);
    const down = lBtn("▼", "x-mini", () => move(i, 1), `Move ${e.tile.name} down`);
    up.disabled = i === 0;
    down.disabled = i === q.items.length - 1;
    acts.append(up, down, lBtn("✕", "x-mini", async () => {
      try { await lApi("DELETE", `/api/queue/${e.qid}`); paintQueue(body, standalone); }
      catch { toast("Couldn't remove it.", 4000); }
    }, `Remove ${e.tile.name} from the queue`));
    r.appendChild(acts);
    body.appendChild(r);
  });
}
document.getElementById("player-queue")?.addEventListener("click", (e) => { e.stopPropagation(); openQueue(); });
// The count can drift (another device edited the queue): refresh when a title starts.
el.video.addEventListener("loadedmetadata", () => {
  lApi("GET", "/api/queue").then((q) => { LISTS.queueCount = q.total; paintQueueButton(); }).catch(() => {});
});
el.video.addEventListener("loadstart", paintQueueButton);
paintQueueButton();
refreshListsOverview();
