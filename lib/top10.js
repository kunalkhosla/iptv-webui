"use strict";
// "Top 10 in your house" (docs/TOP10.md): pure tally of the household's own
// viewing over the last 30 days. Who watched comes from each profile's
// progress / recents / watched / lastEpisode; when comes from the profile's own
// timestamps, else the household's last-played time of the title.

const WINDOW_MS = 30 * 86400e3;
const MIN_TITLES = 5;
const SIZE = 10;

// profiles: [{ id, state }]; mode: "movie" | "series"; lastPlayed: {id: ms};
// canon(id) -> the title's canonical id, or null when it left the catalog.
// Returns [{ id, viewers, last }] best first (most people, then most recent).
function tally({ profiles, mode, lastPlayed = {}, canon, now = Date.now() }) {
  const since = now - WINDOW_MS;
  const out = new Map();
  for (const { id: pid, state } of profiles) {
    const seen = new Map(); // raw id -> this profile's own timestamp (0 = none)
    const note = (raw, t) => {
      const id = parseInt(raw, 10);
      if (!Number.isFinite(id)) return;
      seen.set(id, Math.max(seen.get(id) || 0, Number(t) || 0));
    };
    const prefix = `${mode}:`;
    for (const id of state.recents?.[mode] || []) note(id, 0);
    for (const w of state.watched || []) if (String(w).startsWith(prefix)) note(String(w).slice(prefix.length), 0);
    if (mode === "movie") {
      for (const [k, v] of Object.entries(state.progress || {})) if (k.startsWith(prefix)) note(k.slice(prefix.length), v?.t);
    } else {
      // Series progress is keyed by episode: the series pointer names the show.
      for (const [sid, le] of Object.entries(state.lastEpisode || {})) {
        note(sid, Math.max(Number(le?.when) || 0, Number(le?.playedAt) || 0, Number(state.progress?.[`series:${le?.episode_id}`]?.t) || 0));
      }
    }
    for (const [raw, own] of seen) {
      const at = own || Number(lastPlayed[raw] || lastPlayed[String(raw)]) || 0;
      if (!(at > since)) continue;
      const cid = canon(raw);
      if (cid == null) continue;
      const e = out.get(cid) || { id: cid, viewers: new Set(), last: 0 };
      e.viewers.add(pid);
      e.last = Math.max(e.last, at);
      out.set(cid, e);
    }
  }
  return [...out.values()]
    .map((e) => ({ id: e.id, viewers: e.viewers.size, last: e.last }))
    .sort((a, b) => b.viewers - a.viewers || b.last - a.last || String(a.id).localeCompare(String(b.id)));
}

// Number what survived the profile's gates; null under MIN_TITLES.
function ranked(items) {
  if (items.length < MIN_TITLES) return null;
  return items.slice(0, SIZE).map((x, i) => ({ ...x, rank: i + 1 }));
}

module.exports = { WINDOW_MS, MIN_TITLES, SIZE, tally, ranked };
