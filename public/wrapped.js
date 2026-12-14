// Khouch Wrapped: a simple recap dialog (docs/WRAPPED.md).
// Loaded after extras.js: uses xDialog / xEl / xApi from there.
"use strict";

async function openWrapped(family) {
  const body = xDialog(family ? "Family Wrapped" : "Khouch Wrapped", "x-night x-wrapped");
  body.append(xEl("p", "x-note", "Loading…"));
  let d;
  try { d = await xApi("GET", family ? "/api/wrapped/family" : "/api/wrapped"); }
  catch (e) { xClose(); toast(`Couldn't load Wrapped: ${e.message}`, 3500); return; }
  body.innerHTML = "";
  body.append(xEl("div", "wr-year", String(d.year)));
  if (d.level === "none") {
    body.append(xEl("p", "x-note", "Not enough yet. Watch a little more and your recap will appear here."));
    return;
  }
  body.append(xEl("div", "wr-big", `${Math.round(d.hours)} hours`));
  if (d.headline) body.append(xEl("p", "wr-line", d.headline));
  if (d.counts) body.append(xEl("p", "wr-line", `${d.counts.movies} movies, ${d.counts.series} series, ${d.counts.episodes} episodes on ${d.counts.days} days.`));
  const list = (title, rows) => {
    if (!rows || !rows.length) return;
    body.append(xEl("h3", "wr-h", title));
    const ol = xEl("ol", "wr-list");
    for (const r of rows) {
      const li = xEl("li", "", "");
      if (r.poster) { const im = document.createElement("img"); im.src = r.poster; im.alt = ""; im.loading = "lazy"; li.append(im); }
      li.append(xEl("span", "", r.name + (r.hours != null ? ` (${r.hours} h)` : r.pct != null ? ` (${r.pct}%)` : "")));
      ol.append(li);
    }
    body.append(ol);
  };
  list(family ? "Most watched" : "Top titles", d.topTitles);
  list("Watched together", d.together);
  list("Genres", d.genres);
  if (d.busiest) {
    const b = d.busiest;
    body.append(xEl("p", "wr-line", `Busiest month: ${b.month.name}. Busiest day: ${b.weekday.name}.${b.hour ? ` Peak hour: ${b.hour.label}.` : ""}`));
  }
  if (d.streak) body.append(xEl("p", "wr-line", `Longest streak: ${d.streak.days} days in a row.`));
  if (d.binge) body.append(xEl("p", "wr-line", `Biggest sitting: ${d.binge.plays} plays, ${d.binge.hours} hours.`));
  if (d.actor) body.append(xEl("p", "wr-line", `Most watched actor: ${d.actor.name} (${d.actor.titles} titles).`));
  if (d.labels) for (const l of d.labels) body.append(xEl("p", "wr-label", `${l.title}. ${l.blurb}`));
  if (d.members) body.append(xEl("p", "wr-line", d.members.map((m) => `${m.nick} ${Math.round(m.hours)} h`).join("  /  ")));
  if (!family && !d.kid) {
    const b = xEl("button", "x-primary", "Family recap");
    b.onclick = () => openWrapped(true);
    body.append(b);
  }
  if (d.accuracy && !family) body.append(xEl("p", "x-note", `Hours are estimated from your play log${d.accuracy.since ? ` (logged since ${d.accuracy.since})` : ""}${d.accuracy.measuredShare > 0 ? `; ${Math.round(d.accuracy.measuredShare * 100)}% measured` : ""}.`));
}
