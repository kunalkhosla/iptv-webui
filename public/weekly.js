// The "This week's picks" screen (docs/WEEKLY_PICKS.md). Loaded after
// extras.js: uses xDialog / xEl from there and openMovie, openSeries, toast,
// fetchHomeRails, refreshView from app.js.
"use strict";

let weeklyPoll = null;

async function openWeeklyPicks() {
  const body = xDialog("This week's picks", "x-night x-weekly");
  body.append(xEl("p", "x-note", "Loading…"));
  await weeklyLoad(body);
}

async function weeklyLoad(body) {
  clearTimeout(weeklyPoll);
  let d = null;
  try {
    const r = await fetch("/api/weekly-picks", { cache: "no-store" });
    if (r.ok) d = await r.json();
  } catch {}
  if (!body.isConnected) return;
  if (!d) { body.innerHTML = ""; body.append(xEl("p", "x-note", "Couldn't load your picks.")); return; }
  renderWeekly(body, d);
}

function renderWeekly(body, d) {
  body.innerHTML = "";
  const items = d.items || [];
  if (!items.length) {
    body.append(xEl("p", "x-note", d.generating ? "Choosing your picks…"
      : d.enough_history === false ? "Finish or like a few titles and your picks start here."
      : `Your picks arrive on ${d.day || "Friday"}.`));
  }
  for (const it of items) {
    const row = xEl("button", "wk-row");
    row.type = "button";
    const poster = xEl("div", "hist-poster wk-poster");
    const art = it.poster || it.icon;
    if (art) poster.style.backgroundImage = `url("${String(art).replace(/"/g, "%22")}")`;
    const info = xEl("div", "wk-info");
    info.append(xEl("div", "wk-title", it.name));
    info.append(xEl("div", "rem-status", [it.mode === "series" ? "Series" : "Movie", it.year, it.us_cert].filter(Boolean).join(" · ")));
    if (it.pickReason) info.append(xEl("div", "ps-reason", it.pickReason));
    row.append(poster, info);
    row.onclick = () => {
      xClose();
      if (it.mode === "series") openSeries(it);
      else openMovie(it, "movie");
    };
    body.append(row);
  }
  if (d.generating) {
    if (items.length) body.append(xEl("p", "x-note", "Choosing new picks…"));
    weeklyPoll = setTimeout(async () => {
      if (!body.isConnected) return;
      await weeklyLoad(body);
    }, 4000);
    return;
  }
  const row = xEl("div", "ps-actions");
  if (d.can_refresh) {
    const b = xEl("button", "x-primary", "Refresh now");
    b.type = "button";
    b.onclick = async () => {
      b.disabled = true;
      let r = null, j = null;
      try { r = await fetch("/api/weekly-picks/refresh", { method: "POST" }); j = await r.json(); } catch {}
      if (!r || !r.ok) {
        toast(r && r.status === 429 ? "Refreshed recently. Try again later." : "Couldn't refresh right now.", 3500);
        await weeklyLoad(body);
        return;
      }
      renderWeekly(body, j);
      // Home shows the new set on its next visit.
      state.homeAt.movie = 0; state.homeAt.series = 0;
    };
    row.append(b);
  } else if (d.retry_at) {
    row.append(xEl("span", "x-note", `Next refresh ${new Date(d.retry_at * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`));
  }
  body.append(row);
}
