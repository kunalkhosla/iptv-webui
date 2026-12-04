"use strict";
// Rewind live TV (Xtream catch-up / "timeshift"). Pure helpers, unit-tested.
// Contract: docs/CATCHUP.md.
//
// The panel serves an archived stretch of a channel at
//   /timeshift/<user>/<pass>/<minutes>/YYYY-MM-DD:HH-MM/<stream_id>.ts
// where the start is wall-clock time in the PANEL SERVER's time zone
// (server_info.timezone), not UTC and not the household's.

const MIN_BEHIND_SECS = 20;      // closer to now than this is just "live"
const MAX_WINDOW_MIN = 240;      // one request never asks for more than this
const EDGE_MARGIN_SECS = 60;     // stay this far inside the oldest archived minute

// Days of archive a live index item advertises (0 = no catch-up).
function archiveDays(item) {
  if (!item || !(Number(item.tv_archive) > 0)) return 0;
  const d = Math.floor(Number(item.tv_archive_duration) || 0);
  return d > 0 ? Math.min(d, 14) : 1;
}

function zoneOffsetSecs(timeZone, epochSec) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = {};
  for (const x of f.formatToParts(new Date(epochSec * 1000))) p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - Math.floor(epochSec);
}

// UTC offset of the panel clock at `epochSec`. Prefers the zone name (right
// across a DST change inside the archive window); else the difference between
// server_info.time_now and timestamp_now; else UTC.
function panelOffsetSecs(serverInfo, epochSec) {
  const tz = String(serverInfo?.timezone || "").trim();
  if (tz) {
    try { return zoneOffsetSecs(tz, epochSec); } catch {}
  }
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(String(serverInfo?.time_now || ""));
  const ts = Number(serverInfo?.timestamp_now);
  if (m && ts > 0) {
    const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
    const off = Math.round((wall - ts) / 900) * 900;
    if (Math.abs(off) <= 14 * 3600) return off;
  }
  return 0;
}

// "YYYY-MM-DD:HH-MM" in panel time.
function panelStartString(epochSec, serverInfo) {
  const d = new Date((epochSec + panelOffsetSecs(serverInfo, epochSec)) * 1000).toISOString();
  return `${d.slice(0, 10)}:${d.slice(11, 13)}-${d.slice(14, 16)}`;
}

// Where a requested wall-clock position lands. Returns { live: true } when it
// is at (or past) the live edge, else { start, minutes }: `start` clamped into
// the archive window, `minutes` the stretch to ask the panel for.
function planCatchup({ start, now, days }) {
  const nowSec = Math.floor(now);
  let s = Math.floor(Number(start));
  if (!days || !Number.isFinite(s) || s <= 0) return null;
  if (s > nowSec - MIN_BEHIND_SECS) return { live: true };
  s = Math.max(s, nowSec - days * 86400 + EDGE_MARGIN_SECS);
  const minuteStart = s - (s % 60);
  const minutes = Math.max(1, Math.min(MAX_WINDOW_MIN, Math.ceil((nowSec - minuteStart) / 60)));
  return { live: false, start: s, minutes };
}

// Panel URL for a planned stretch. The URL is minute-granular: `skipSecs` is
// what the player-side ffmpeg still has to drop to reach `start`.
function timeshiftUrl({ host, user, pass, streamId, start, minutes, serverInfo }) {
  const skipSecs = start % 60;
  return {
    url: `${host}/timeshift/${user}/${pass}/${minutes}/${panelStartString(start - skipSecs, serverInfo)}/${streamId}.ts`,
    skipSecs,
  };
}

// Keep past programmes of archive channels across guide rebuilds (the feeds
// only carry a couple of hours of history). Mutates `next`.
function mergeArchiveHistory(next, previous, daysById, now) {
  for (const [id, days] of daysById) {
    const fresh = next.get(id);
    const old = previous.get(id);
    if (!fresh?.length || !old?.length) continue;
    const firstStart = fresh[0].start;
    // History is only a list to pick from: bounded days, short descriptions
    // (it is held in memory and written out with the guide).
    const keep = old.filter((p) => p.stop <= firstStart && p.stop > now - Math.min(days, 7) * 86400_000)
      .map((p) => ((p.desc || "").length > 160 ? { ...p, desc: p.desc.slice(0, 160) } : p));
    if (keep.length) next.set(id, keep.concat(fresh));
  }
}

module.exports = {
  archiveDays, panelOffsetSecs, panelStartString, planCatchup, timeshiftUrl, mergeArchiveHistory,
  MIN_BEHIND_SECS, MAX_WINDOW_MIN,
};
