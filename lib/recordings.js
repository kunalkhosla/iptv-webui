"use strict";
// Record live (docs/RECORD_LIVE.md): pure decisions. Storage, the tee hooks and
// the ffmpeg fetch live in server.js. Nothing here opens a provider connection.
//
// A recording is one growing MPEG-TS spool file fed by ONE source at a time:
//   "viewer": the bytes a viewer's player already pulls through the server for
//             that channel (proxy segments, or the transcoder's segments) are
//             copied to disk. No provider connection of its own.
//   "server": the recorder's own ffmpeg, only while nobody is watching (the
//             same gate as Save to Disk), yielding the moment a viewer plays.
// When neither is possible the recording waits; it never opens a second
// provider connection.

const MIN = 60e3;
const GB = 1024 ** 3;

const PRE_PAD_MS = 60e3;          // start a minute before a scheduled programme
const POST_PAD_MS = 4 * MIN;      // overruns
const MIN_FLOOR_GB = 5;           // the configurable floor cannot go below this
const DEFAULT_FLOOR_GB = 15;
const DEFAULT_MAX_MINUTES = 240;
const DEFAULT_MAX_GB = 10;        // one recording
const DEFAULT_QUOTA_GB = 25;      // all recordings together
const MIN_KEEP_BYTES = 100 * 1024;
const MAX_ACTIVE = 4;             // recordings that are scheduled / waiting / recording at once
const ACTIVE = new Set(["scheduled", "waiting", "recording"]);

const num = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : d;
};

// env: { floorGb, maxMinutes, maxGb, quotaGb, autoDeleteDays } defaults (strings or numbers).
function normalizeSettings(raw, env = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    floorGb: num(r.floorGb, MIN_FLOOR_GB, 500, num(env.floorGb, MIN_FLOOR_GB, 500, DEFAULT_FLOOR_GB)),
    maxMinutes: Math.round(num(r.maxMinutes, 5, 720, num(env.maxMinutes, 5, 720, DEFAULT_MAX_MINUTES))),
    maxGb: num(r.maxGb, 0.5, 100, num(env.maxGb, 0.5, 100, DEFAULT_MAX_GB)),
    quotaGb: num(r.quotaGb, 1, 2000, num(env.quotaGb, 1, 2000, DEFAULT_QUOTA_GB)),
    autoDeleteDays: Math.round(num(r.autoDeleteDays, 0, 3650, num(env.autoDeleteDays, 0, 3650, 0))), // 0 = keep
    // Minutes around a scheduled programme (env only).
    prePadMin: num(env.prePadMin, 0, 30, PRE_PAD_MS / MIN),
    postPadMin: num(env.postPadMin, 0, 30, POST_PAD_MS / MIN),
  };
}

const isActive = (rec) => ACTIVE.has(rec.state);

// When a recording stops by itself: the programme's end + pad, or (no
// programme) the max length from when it started. The max length always applies.
function stopAtMs(rec, settings) {
  const cap = (rec.startedAt || rec.createdAt || 0) + settings.maxMinutes * MIN;
  const prog = rec.stop_ts ? rec.stop_ts * 1000 + settings.postPadMin * MIN : Infinity;
  return Math.min(cap, prog);
}
const startAtMs = (rec, settings) => (rec.start_ts ? rec.start_ts * 1000 - settings.prePadMin * MIN : rec.createdAt);

// Why this recording must stop right now, or null.
// ctx: { now, freeBytes, usedBytes (all recordings), settings }
function stopReason(rec, ctx) {
  const { now, freeBytes, usedBytes = 0, settings } = ctx;
  if (freeBytes != null && freeBytes < settings.floorGb * GB) {
    return { reason: "disk", note: `stopped: only ${(freeBytes / GB).toFixed(1)} GB free (floor ${settings.floorGb} GB)` };
  }
  if ((rec.bytes || 0) >= settings.maxGb * GB) return { reason: "size", note: `stopped: reached ${settings.maxGb} GB` };
  if (usedBytes >= settings.quotaGb * GB) return { reason: "quota", note: `stopped: recordings use ${(usedBytes / GB).toFixed(1)} of ${settings.quotaGb} GB` };
  if (rec.startedAt && now - rec.startedAt >= settings.maxMinutes * MIN) return { reason: "length", note: `stopped: ${settings.maxMinutes} min limit` };
  if (rec.startedAt && now >= stopAtMs(rec, settings)) return { reason: "end", note: null };
  return null;
}

// May a new recording be created? -> { ok, error? }
function canCreate({ freeBytes, usedBytes = 0, settings, activeCount = 0 }) {
  if (activeCount >= MAX_ACTIVE) return { ok: false, error: "too_many", message: `At most ${MAX_ACTIVE} recordings at once` };
  if (freeBytes != null && freeBytes < (settings.floorGb + 1) * GB) {
    return { ok: false, error: "disk_low", message: `Not enough disk space (${(freeBytes / GB).toFixed(1)} GB free, floor ${settings.floorGb} GB)` };
  }
  if (usedBytes >= settings.quotaGb * GB) {
    return { ok: false, error: "quota", message: `Recordings already use ${(usedBytes / GB).toFixed(1)} GB (limit ${settings.quotaGb} GB)` };
  }
  return { ok: true };
}

// What an active recording should do this tick.
// i: { now, rec, settings, viewerOnChannel, otherViewer, graceOver, slotFree }
//   viewerOnChannel: someone is watching rec's channel (a player feeds the tee)
//   otherViewer: someone is watching something else (the provider connection is theirs)
//   graceOver: no viewer activity for the resume grace
//   slotFree: no other background holder (a Save-to-Disk job) has the connection
// -> { source: "viewer" | "server" | null, wait: null | "start" | "viewer" | "grace" | "queue" }
function decideSource(i) {
  const { now, rec } = i;
  if (rec.state === "scheduled" && now < startAtMs(rec, i.settings)) return { source: null, wait: "start" };
  if (i.viewerOnChannel) return { source: "viewer", wait: null };
  if (i.otherViewer) return { source: null, wait: "viewer" };
  if (!i.graceOver) return { source: null, wait: "grace" };
  if (!i.slotFree) return { source: null, wait: "queue" };
  return { source: "server", wait: null };
}

// A scheduled or waiting recording whose time ran out before it ever got a source.
function missed(rec, now, settings) {
  return !rec.startedAt && !!rec.stop_ts && now >= rec.stop_ts * 1000 + settings.postPadMin * MIN;
}

const safeName = (s) => String(s || "").replace(/[\u0000-\u001f/\\:*?"<>|]/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80);
const pad = (n) => String(n).padStart(2, "0");
// "India v Australia - Star Sports 1 - 2026-12-06 2130" (the household's clock via tz).
function baseName(rec, tz = "UTC") {
  const d = new Date(rec.startedAt || rec.createdAt || Date.now());
  let stamp;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d).map((x) => [x.type, x.value]));
    stamp = `${p.year}-${p.month}-${p.day} ${p.hour}${p.minute}`;
  } catch {
    stamp = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
  }
  const cut = (t, bytes) => { let o = ""; for (const ch of t) { if (Buffer.byteLength(o + ch) > bytes) break; o += ch; } return o.trim(); };
  // File names are limited to 255 bytes; non-Latin scripts take 3 per character.
  return [cut(safeName(rec.title), 110) || "Recording", cut(safeName(rec.channel), 50), stamp].filter(Boolean).join(" - ");
}

// First free "<base>.ts", "<base> (2).ts", ... given a predicate for taken names.
function uniqueName(base, taken, ext = "ts") {
  let name = `${base}.${ext}`;
  for (let n = 2; taken(name) && n < 500; n++) name = `${base} (${n}).${ext}`;
  return name;
}

// A segment's identity for de-duplication: the player may re-request one.
function segmentKey(url) {
  try { const u = new URL(url); return `${u.host}${u.pathname}`; } catch { return String(url).split("?")[0]; }
}

// Bounded "seen segments" set.
function createSeen(max = 600) {
  const set = new Set();
  return {
    has: (k) => set.has(k),
    add(k) { set.add(k); if (set.size > max) set.delete(set.values().next().value); },
    get size() { return set.size; },
  };
}

// A TS segment starts with the 0x47 sync byte (and again 188 bytes on).
function looksLikeTs(buf) {
  return buf.length >= 188 && buf[0] === 0x47 && (buf.length < 376 || buf[188] === 0x47);
}

// Recordings to delete for the auto-delete setting (0 = keep).
function autoDeleteDue(recs, days, now) {
  if (!days) return [];
  return recs.filter((r) => (r.state === "done" || r.state === "stopped") && r.finishedAt && now - r.finishedAt > days * 86400e3);
}

// The client view of one recording.
// diskId: the Disk-library id of the finished file (null until indexed).
function project(rec, { diskId = null, now = Date.now() } = {}) {
  const recordedSec = Math.round((rec.recordedMs || 0) / 1000);
  return {
    id: rec.id,
    title: rec.title,
    channel: rec.channel,
    stream_id: rec.stream_id,
    icon: rec.icon || null,
    state: rec.state,
    source: rec.state === "recording" ? rec.source || null : null,
    note: rec.note || null,
    waiting_for: rec.state === "waiting" || rec.state === "scheduled" ? rec.waitingFor || null : null,
    start_ts: rec.start_ts || null,
    stop_ts: rec.stop_ts || null,
    created_at: Math.floor((rec.createdAt || now) / 1000),
    started_at: rec.startedAt ? Math.floor(rec.startedAt / 1000) : null,
    finished_at: rec.finishedAt ? Math.floor(rec.finishedAt / 1000) : null,
    bytes: rec.bytes || 0,
    duration_sec: recordedSec,
    // Progress against the programme (0-100), null when there is no end time.
    pct: rec.stop_ts && rec.start_ts && rec.state === "recording"
      ? Math.max(0, Math.min(99, Math.round(((now - rec.start_ts * 1000) / ((rec.stop_ts - rec.start_ts) * 1000)) * 100))) : (rec.state === "done" ? 100 : null),
    playable: rec.state === "done" || rec.state === "stopped" ? diskId != null : false,
    disk_id: diskId,
  };
}

module.exports = {
  GB, MIN_FLOOR_GB, DEFAULT_FLOOR_GB, DEFAULT_MAX_MINUTES, MIN_KEEP_BYTES, MAX_ACTIVE,
  normalizeSettings, isActive, stopAtMs, startAtMs, stopReason, canCreate, decideSource, missed,
  baseName, uniqueName, segmentKey, createSeen, looksLikeTs, autoDeleteDue, project,
};
