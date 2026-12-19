// Browse extras on the Movies and Series pages (docs/DISCOVER.md): the Trending now India | US
// toggle, Lists, For you two and the "Collections by country and era" index. Loaded after
// weekly.js; uses xDialog / xEl / xClose from extras.js and openMovie, openSeries, toast,
// selectCategory, renderRails, state from app.js.
"use strict";

// Grid titles for shelves opened from the index (they are not among the visit's rails).
const kbTitles = {};
const kbAvail = { lists: {}, two: {} };

async function kbGet(url) {
  try {
    const r = await fetch(url, { cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// ── Entry row on the Movies / Series page ───────────────────────────────────
function kbEntryStrip(mode) {
  const bar = xEl("div", "guide-quick browse-quick browse-entries");
  bar.setAttribute("aria-label", "Browse");
  const chip = (label, onClick) => {
    const b = xEl("button", "guide-quick-chip", label);
    b.type = "button";
    b.onclick = onClick;
    bar.appendChild(b);
  };
  chip("Collections by country and era", () => kbOpenCollections(mode));
  const lists = xEl("button", "guide-quick-chip", "Lists");
  lists.type = "button";
  lists.hidden = true;
  lists.onclick = () => kbOpenLists(mode);
  const two = xEl("button", "guide-quick-chip", "For you two");
  two.type = "button";
  two.hidden = true;
  two.onclick = () => kbOpenForYouTwo(mode);
  bar.append(lists, two);
  (async () => {
    if (!(mode in kbAvail.lists)) {
      const d = await kbGet("/api/curated-lists");
      kbAvail.lists[mode] = !!(d && d.available && (d.lists || []).some((l) => (l.modes || []).includes(mode)));
    }
    if (!(mode in kbAvail.two)) {
      const d = await kbGet(`/api/for-you-two?mode=${mode}`);
      kbAvail.two[mode] = !!(d && d.available);
    }
    lists.hidden = !kbAvail.lists[mode];
    two.hidden = !kbAvail.two[mode];
  })();
  return bar;
}

// ── Trending now: India | US ────────────────────────────────────────────────
function kbTrendControl(mode, rail) {
  const seg = xEl("span", "rail-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Trending in");
  for (const r of rail.regions || []) {
    const b = xEl("button", "rail-seg-btn", r.name);
    b.type = "button";
    b.setAttribute("aria-pressed", String(r.id === rail.region));
    b.onclick = async (e) => {
      e.stopPropagation();
      if (r.id === rail.region) return;
      let saved = false;
      try { saved = (await fetch("/api/trending/region", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ region: r.id }) })).ok; } catch {}
      if (!saved) { toast("Couldn't switch just now.", 3000); return; }
      const d = await kbGet(`/api/trending?mode=${mode}&region=${r.id}`);
      if (!d || !d.available || !(d.items || []).length) { toast("Nothing trending there right now.", 3000); return; }
      const rails = state.home[mode]?.rails || [];
      const at = rails.findIndex((x) => x.category_id === "__rail-trending");
      if (at >= 0) rails[at] = { ...rails[at], region: d.region, items: d.items.slice(0, 20), total: d.items.length };
      renderRails();
    };
    seg.appendChild(b);
  }
  return seg;
}

// ── Screens (dialogs, like This week's picks) ───────────────────────────────
function kbRow(it, { reason = true } = {}) {
  const row = xEl("button", "wk-row");
  row.type = "button";
  const poster = xEl("div", "hist-poster wk-poster");
  const art = it.poster || it.icon;
  if (art) poster.style.backgroundImage = `url("${String(art).replace(/"/g, "%22")}")`;
  const info = xEl("div", "wk-info");
  info.append(xEl("div", "wk-title", it.name));
  info.append(xEl("div", "rem-status", [it.mode === "series" ? "Series" : "Movie", it.year, it.us_cert, it.watched ? "Watched" : ""].filter(Boolean).join(" · ")));
  if (reason && it.reason) info.append(xEl("div", "ps-reason", it.reason));
  row.append(poster, info);
  row.onclick = () => {
    xClose();
    if (it.mode === "series") openSeries(it);
    else openMovie(it, "movie");
  };
  return row;
}
function kbModeChips(modes, current, onPick) {
  const bar = xEl("div", "guide-quick");
  for (const m of modes) {
    const b = xEl("button", "guide-quick-chip" + (m === current ? " on" : ""), m === "series" ? "Series" : "Movies");
    b.type = "button";
    b.setAttribute("aria-pressed", String(m === current));
    b.onclick = () => onPick(m);
    bar.appendChild(b);
  }
  return bar;
}

async function kbOpenLists(mode, openId) {
  const body = xDialog("Lists", "x-night x-weekly");
  body.append(xEl("p", "x-note", "Loading…"));
  const d = await kbGet("/api/curated-lists");
  if (!body.isConnected) return;
  if (!d || !d.available || !(d.lists || []).length) { body.innerHTML = ""; body.append(xEl("p", "x-note", "No lists yet.")); return; }
  if (openId && d.lists.some((l) => l.id === openId)) return kbShowList(body, d, openId, mode, true);
  body.innerHTML = "";
  for (const l of d.lists) {
    const m = l.modes.includes(mode) ? mode : l.modes[0];
    const row = xEl("button", "wk-row");
    row.type = "button";
    const info = xEl("div", "wk-info");
    info.append(xEl("div", "wk-title", l.title));
    info.append(xEl("div", "rem-status", `${l.counts[m] ?? l.totals[m]} to watch`));
    info.append(xEl("div", "ps-reason", l.blurb));
    row.append(info);
    row.onclick = () => kbShowList(body, d, l.id, m, true);
    body.append(row);
  }
}
async function kbShowList(body, index, id, mode, hide) {
  const l = index.lists.find((x) => x.id === id);
  const m = l.modes.includes(mode) ? mode : l.modes[0];
  body.innerHTML = "";
  body.append(xEl("p", "x-note", "Loading…"));
  const d = await kbGet(`/api/curated-lists/${encodeURIComponent(id)}?mode=${m}${hide ? "" : "&include_watched=1"}`);
  if (!body.isConnected) return;
  body.innerHTML = "";
  const back = xEl("button", "x-mini", "‹ Lists");
  back.type = "button";
  back.onclick = () => kbOpenLists(m);
  const head = xEl("div", "ps-actions kb-head");
  head.append(back, xEl("strong", "wk-title", l.title));
  body.append(head);
  if (l.modes.length > 1) body.append(kbModeChips(l.modes, m, (x) => kbShowList(body, index, id, x, hide)));
  const tg = xEl("button", "guide-quick-chip" + (hide ? " on" : ""), "Hide watched");
  tg.type = "button";
  tg.setAttribute("aria-pressed", String(hide));
  tg.onclick = () => kbShowList(body, index, id, m, !hide);
  const bar = xEl("div", "guide-quick");
  bar.append(tg);
  if (d && hide && d.hidden_watched) bar.append(xEl("span", "x-note", `${d.hidden_watched} watched hidden`));
  body.append(bar);
  if (!d || !d.items.length) { body.append(xEl("p", "x-note", "Nothing to show.")); return; }
  for (const it of d.items) body.append(kbRow(it));
}

async function kbOpenForYouTwo(mode) {
  const body = xDialog("For you two", "x-night x-weekly");
  body.append(xEl("p", "x-note", "Loading…"));
  await kbShowTwo(body, mode);
}
async function kbShowTwo(body, mode) {
  const d = await kbGet(`/api/for-you-two?mode=${mode}`);
  if (!body.isConnected) return;
  body.innerHTML = "";
  if (!d || !d.available) { body.append(xEl("p", "x-note", "For you two is not available for this profile.")); return; }
  body.append(xEl("p", "x-note", `Picked for you and ${d.partner.nick}.`));
  body.append(kbModeChips(["movie", "series"], mode, (m) => { body.innerHTML = ""; kbShowTwo(body, m); }));
  if (!d.items.length) { body.append(xEl("p", "x-note", "Nothing to suggest yet.")); return; }
  for (const it of d.items) body.append(kbRow(it));
}

async function kbOpenCollections(mode) {
  const body = xDialog("Collections by country and era", "x-night x-weekly");
  body.append(xEl("p", "x-note", "Loading…"));
  const d = await kbGet(`/api/shelves/index?mode=${mode}`);
  if (!body.isConnected) return;
  body.innerHTML = "";
  if (!d || !d.available || !d.groups.length) { body.append(xEl("p", "x-note", "No collections yet.")); return; }
  for (const g of d.groups) {
    body.append(xEl("h3", "kb-group", g.name));
    for (const s of g.shelves) {
      const row = xEl("button", "wk-row");
      row.type = "button";
      const info = xEl("div", "wk-info");
      info.append(xEl("div", "wk-title", s.title));
      info.append(xEl("div", "rem-status", `${s.count} titles`));
      row.append(info);
      row.onclick = () => { xClose(); kbTitles[s.rail] = s.title; selectCategory(s.rail); };
      body.append(row);
    }
  }
}
