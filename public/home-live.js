// Home extras that sit beside the server rails: the "Live now" channel rail (adult profiles
// only, name-only tiles, from /api/home/live "On now") and the slim Sports entry on the chip strip.
"use strict";
const HOME_LIVE = { items: null, at: 0, busy: false };
const isKidProfile = () => !!(state.activeProfile && state.activeProfile.kidsBirthYear);

async function refreshHomeLive() {
  if (HOME_LIVE.busy || isKidProfile() || !state.activeProfile) return;
  if (HOME_LIVE.items && Date.now() - HOME_LIVE.at < 60_000) return;
  HOME_LIVE.busy = true;
  try {
    const r = await fetch("/api/home/live", { headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error(String(r.status));
    const d = await r.json();
    const rail = (d.rails || []).find((x) => x.title === "On now");
    const sig = (xs) => (xs || []).map((s) => s.id).join(",");
    const before = sig(HOME_LIVE.items);
    HOME_LIVE.items = rail ? rail.items || [] : [];
    HOME_LIVE.at = Date.now();
    // Re-render once per change (ids compared, so no loop) while Movies Home is up.
    if (before !== sig(HOME_LIVE.items) && state.mode === "movie" && state.view === "home" && !el.player.hasAttribute("data-mode")) renderRails();
  } catch { if (HOME_LIVE.items === null) HOME_LIVE.items = []; }
  finally { HOME_LIVE.busy = false; }
}

function homeLiveRail() {
  refreshHomeLive();
  if (isKidProfile() || !HOME_LIVE.items || !HOME_LIVE.items.length) return null;
  const sec = document.createElement("section");
  sec.className = "rail live-now-rail";
  sec.dataset.rail = "__rail-live-now";
  const head = document.createElement("div");
  head.className = "rail-header";
  const h = document.createElement("h3");
  h.className = "rail-title";
  h.textContent = "Live now";
  head.append(h);
  const more = document.createElement("button");
  more.type = "button"; more.className = "rail-more"; more.textContent = "TV guide ›";
  more.onclick = () => setMode("live");
  head.append(more);
  const track = document.createElement("div");
  track.className = "rail-track live-now-track";
  for (const s of HOME_LIVE.items) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "live-chip";
    b.title = s.pickReason ? `${s.name} · ${s.pickReason}` : s.name;
    const dot = document.createElement("span"); dot.className = "live-chip-dot"; dot.setAttribute("aria-hidden", "true");
    const name = document.createElement("span"); name.className = "live-chip-name"; name.textContent = String(s.name || "").replace(/^[A-Za-z]{2,3}\s*[:|]\s*/, "");
    b.append(dot, name);
    b.onclick = async () => { if ((await openLiveById(s.id)) !== true) toast("That channel isn't available right now.", 4000); };
    track.append(b);
  }
  sec.append(head, track);
  return sec;
}

// "Sports" on the Home chip strip: a slim entry to Live > Sports (no stacked rails on Home).
function paintHomeSportsChip() {
  document.querySelectorAll(".browse-quick .home-sports-chip").forEach((n) => n.remove());
  const strip = document.querySelector("#rails .browse-quick");
  const ok = _sports && _sports.available && ((_sports.sections || []).length || (_sports.favourites || []).length);
  if (!strip || !ok || isKidProfile() || state.mode !== "movie") return;
  const liveN = (_sports.sections || []).reduce((n, s) => n + s.live.length, 0);
  const b = document.createElement("button");
  b.type = "button"; b.className = "guide-quick-chip home-sports-chip";
  b.textContent = liveN ? `Sports · ${liveN} live` : "Sports";
  b.onclick = () => openSportsHub();
  strip.append(b);
}
