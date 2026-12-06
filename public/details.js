// "More details" panel while something plays (docs/PLAYING_DETAILS.md). One
// side panel over the player, playback keeps running. Built from the endpoints
// the title page already uses: /api/poster, /api/episodes, /api/epg/short.
// Loaded after lists.js; uses app.js globals (state, el, computeNextEpisode …).
"use strict";

const DETAILS = { open: false, panel: null, token: 0 };

function dEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
async function dGet(url) {
  try {
    const r = await fetch(url, { cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
function dClock(ts) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function dRuntime(mins) {
  if (!mins) return null;
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
}

// What is playing, as { kind: movie | episode | live, … } the panel can fetch for.
function detailsTarget() {
  const p = state.playing;
  if (!p) return null;
  if (p.mode === "live") return { kind: "live", id: p.item.id, name: p.item.name };
  if (isEpisodePlay(p) && p.item._series) {
    return { kind: "episode", mode: p.mode, seriesId: p.item._series.id, seriesName: p.item._series.name, episodeId: p.item.id, season: p.item._season };
  }
  return { kind: "movie", mode: p.mode, id: p.item.id, name: p.item.name };
}

async function loadDetails(t) {
  if (t.kind === "live") {
    const d = await dGet(`/api/epg/short/${encodeURIComponent(t.id)}?hours=6`);
    const now = Date.now() / 1000;
    const progs = (d && d.programs) || [];
    return { t, live: { now: progs.find((x) => x.start_ts <= now && x.stop_ts > now) || null, next: progs.filter((x) => x.start_ts > now).slice(0, 3) } };
  }
  if (t.kind === "movie") {
    return { t, show: await dGet(`/api/poster/${t.mode}/${t.id}`) };
  }
  const [show, eps] = await Promise.all([
    dGet(`/api/poster/${t.mode === "disk" ? "disk" : "series"}/${t.seriesId}`),
    dGet(`/api/episodes/${t.mode === "disk" ? "disk" : "series"}/${t.seriesId}`),
  ]);
  let season = null, ep = null;
  for (const s of (eps && eps.seasons) || []) {
    const hit = (s.episodes || []).find((e) => String(e.id) === String(t.episodeId));
    if (hit) { season = s; ep = hit; break; }
  }
  return { t, show, season, ep };
}

function section(title) {
  const s = dEl("section", "pd-sec");
  if (title) s.appendChild(dEl("h4", "pd-h", title));
  return s;
}
function people(list, withRole) {
  const row = dEl("div", "pd-people");
  for (const c of list) {
    const p = dEl("div", "pd-person");
    p.appendChild(dEl("span", "pd-pname", c.name));
    if (withRole && c.character) p.appendChild(dEl("span", "pd-prole", c.character));
    row.appendChild(p);
  }
  return row;
}
function techLines() {
  const p = state.playing, v = el.video, out = [];
  if (v && v.videoWidth) out.push(["Video", `${v.videoWidth}×${v.videoHeight}`]);
  const tracks = (p && p.audioTracks) || [];
  const cur = tracks.find((t) => t.index === (p.audioTrack || 0)) || tracks[0];
  if (cur && ![cur.label, cur.lang].every((v) => !v || /^unknown/i.test(v)) && (cur.label || cur.lang)) out.push(["Audio", audioTrackLabel(cur)]);
  if (p) out.push(["Playback", p.transcode ? "Converted by the server" : "Original stream"]);
  return out;
}

function renderDetails(model) {
  const box = DETAILS.panel.querySelector(".pd-body");
  box.innerHTML = "";
  const { t } = model;
  const show = model.show || {};
  if (t.kind === "live") {
    box.appendChild(dEl("h3", "pd-title", t.name));
    const now = model.live.now;
    const s = section("On now");
    if (now) {
      s.appendChild(dEl("div", "pd-line", `${now.title}  ${dClock(now.start_ts)} to ${dClock(now.stop_ts)}`));
      if (now.description) s.appendChild(dEl("p", "pd-plot", now.description));
    } else s.appendChild(dEl("div", "pd-dim", "No programme information for this channel."));
    box.appendChild(s);
    if (model.live.next.length) {
      const n = section("Coming up");
      for (const x of model.live.next) {
        n.appendChild(dEl("div", "pd-line", `${dClock(x.start_ts)}  ${x.title}`));
        if (x.description) n.appendChild(dEl("p", "pd-dim", x.description));
      }
      box.appendChild(n);
    }
    return;
  }
  const ep = model.ep;
  const title = t.kind === "episode" ? t.seriesName : (show.tmdb_title || t.name);
  box.appendChild(dEl("h3", "pd-title", title));
  const meta = [show.year, show.us_cert, dRuntime(t.kind === "episode" ? ep && ep.runtime_mins : show.runtime),
    show.rating ? `★ ${Number(show.rating).toFixed(1)}` : null].filter(Boolean).join("  ·  ");
  if (meta) box.appendChild(dEl("div", "pd-meta", meta));
  if ((show.genres || []).length) box.appendChild(dEl("div", "pd-dim", show.genres.slice(0, 4).join(", ")));

  if (t.kind === "episode") {
    const e = section("This episode");
    const count = model.season ? model.season.episodes.length : null;
    const num = ep && ep.episode_num != null ? ep.episode_num : null;
    e.appendChild(dEl("div", "pd-line", `Season ${t.season}${num != null ? `, episode ${num}${count ? ` of ${count}` : ""}` : ""}`));
    if (ep) {
      if (ep.title) e.appendChild(dEl("div", "pd-epname", ep.title));
      const em = [ep.air_date, dRuntime(ep.runtime_mins), ep.rating ? `★ ${ep.rating}` : null].filter(Boolean).join("  ·  ");
      if (em) e.appendChild(dEl("div", "pd-dim", em));
      if (ep.plot) e.appendChild(dEl("p", "pd-plot", ep.plot));
      if ((ep.guest_stars || []).length) { e.appendChild(dEl("h5", "pd-sub", "Guest stars")); e.appendChild(people(ep.guest_stars, true)); }
      const crew = [];
      for (const d of ep.directors || []) crew.push({ name: d.name || d, character: "Director" });
      for (const w of ep.writers || []) crew.push({ name: w.name || w, character: "Writer" });
      if (crew.length) { e.appendChild(dEl("h5", "pd-sub", "Crew")); e.appendChild(people(crew, true)); }
    }
    box.appendChild(e);
  }
  const syn = section(t.kind === "episode" ? "The series" : "Synopsis");
  if (show.tagline) syn.appendChild(dEl("div", "pd-tag", show.tagline));
  syn.appendChild(dEl(show.plot ? "p" : "div", show.plot ? "pd-plot" : "pd-dim", show.plot || "No synopsis available."));
  if ((show.directors || []).length) syn.appendChild(dEl("div", "pd-line", `${t.kind === "episode" ? "Created by" : "Directed by"} ${show.directors.join(", ")}`));
  box.appendChild(syn);
  if ((show.cast || []).length) {
    const c = section("Cast");
    c.appendChild(people(show.cast.slice(0, 12), true));
    box.appendChild(c);
  }

  const tech = techLines();
  if (tech.length || show.audio_badge) {
    const s = section("Audio and video");
    for (const [k, v] of tech) s.appendChild(dEl("div", "pd-line", `${k}: ${v}`));
    if (show.audio_badge) s.appendChild(dEl("div", "pd-line", `Sound: ${show.audio_badge}`));
    box.appendChild(s);
  }

  const next = detailsNext(t);
  if (next) {
    const s = section("What's next");
    s.appendChild(dEl("div", "pd-line", next));
    box.appendChild(s);
  }
}

// The next thing: the head of the queue, else the next episode of this series.
function detailsNext(t) {
  if (LISTS.queueCount > 0) return `From your queue (${LISTS.queueCount} waiting)`;
  if (t.kind === "episode") {
    const n = computeNextEpisode(state.playing);
    if (n) return `Season ${n.sn}, episode ${n.ep.episode_num}: ${n.ep.title || n.ep.info?.name || "Next episode"}`;
    return "That was the last episode.";
  }
  return null;
}

function ensurePanel() {
  if (DETAILS.panel) return DETAILS.panel;
  const p = dEl("aside", "pd-panel");
  p.id = "player-details-panel";
  p.setAttribute("role", "complementary");
  p.setAttribute("aria-label", "More details");
  p.hidden = true;
  const head = dEl("div", "pd-head");
  head.appendChild(dEl("span", "pd-head-title", "More details"));
  const x = dEl("button", "pd-close", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close details");
  x.onclick = (e) => { e.stopPropagation(); closeDetails(); };
  head.appendChild(x);
  p.append(head, dEl("div", "pd-body"));
  p.addEventListener("click", (e) => e.stopPropagation());
  el.player.appendChild(p);
  DETAILS.panel = p;
  return p;
}
async function refreshDetails() {
  if (!DETAILS.open) return;
  const t = detailsTarget();
  const panel = ensurePanel();
  const body = panel.querySelector(".pd-body");
  if (!t) { body.innerHTML = ""; body.appendChild(dEl("div", "pd-dim", "Nothing is playing.")); return; }
  const token = ++DETAILS.token;
  body.innerHTML = "";
  body.appendChild(dEl("div", "pd-dim", "Loading…"));
  const model = await loadDetails(t);
  if (token !== DETAILS.token || !DETAILS.open) return;
  renderDetails(model);
}
function openDetails() {
  DETAILS.open = true;
  ensurePanel().hidden = false;
  document.getElementById("player-details")?.classList.add("on");
  refreshDetails();
}
function closeDetails() {
  DETAILS.open = false;
  DETAILS.token++;
  if (DETAILS.panel) DETAILS.panel.hidden = true;
  document.getElementById("player-details")?.classList.remove("on");
}
document.getElementById("player-details")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (DETAILS.open) closeDetails(); else openDetails();
});
// Escape closes the panel first, before app.js closes the player.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && DETAILS.open) { e.preventDefault(); e.stopPropagation(); closeDetails(); }
}, true);
// A new title keeps the panel open on its details; closing the player closes the panel.
el.video.addEventListener("loadedmetadata", () => { if (DETAILS.open) refreshDetails(); });
new MutationObserver(() => { if (el.player.hidden) closeDetails(); }).observe(el.player, { attributes: true, attributeFilter: ["hidden"] });
