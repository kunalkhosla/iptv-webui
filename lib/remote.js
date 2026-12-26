// Phone-as-remote and continue-on-another-device (docs/REMOTE.md).
// In-memory registry of the devices of each Khouch login: what each is
// playing, and a small command queue it long-polls. No I/O here.

const ONLINE_MS = 40_000;          // a device not heard from for this long is gone
const HOLD_MS = 25_000;            // long-poll hold (Cloudflare gives up at 100 s)
const COMMAND_TTL_MS = 20_000;     // an undelivered command never fires late
const JUST_STOPPED_MS = 10 * 60_000;
const FORGET_MS = 30 * 60_000;
const SILENT_HOLD_MS = 90_000;     // a silent device that was playing may still hold the stream
const PENDING_MS = 25_000;         // a sent title counts as held until the TV reports it
const MAX_DEVICES = 24;            // per login
const EXTRAPOLATE_MAX_MS = 15_000;

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MODE_RE = /^(live|movie|series|disk)$/;
const ID_RE = /^\d{1,17}$/;
const EXT_RE = /^[a-z0-9]{1,8}$/;
const KINDS = new Set(["tv", "phone", "web"]);

// eslint-disable-next-line no-control-regex
const cleanText = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const num = (v, max = 1e11) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.min(Math.floor(Number(v)), max) : 0);

// { mode, id, ext, seriesId } of a title, or null when malformed.
function parseTitleRef(b) {
  if (!b || typeof b !== "object") return null;
  const mode = String(b.mode || "");
  const id = String(b.id ?? "");
  if (!MODE_RE.test(mode) || !ID_RE.test(id)) return null;
  const ext = String(b.ext || (mode === "live" ? "m3u8" : "mp4")).toLowerCase();
  const seriesId = b.seriesId != null && ID_RE.test(String(b.seriesId)) && String(b.seriesId) !== "0" ? String(b.seriesId) : null;
  return { mode, id, ext: EXT_RE.test(ext) ? ext : "mp4", seriesId };
}

const titleKey = (t) => (t ? `${t.mode}:${t.id}` : "");

function positionAt(p, now) {
  let pos = p.positionMs;
  if (!p.paused) pos += Math.max(0, Math.min(now - p.at, EXTRAPOLATE_MAX_MS));
  return p.durationMs > 0 ? Math.min(pos, p.durationMs) : pos;
}

const finished = (mode, pos, dur) => mode !== "live" && dur > 0 && (pos >= dur - 30_000 || pos >= dur * 0.95);

function createRegistry({ now = Date.now } = {}) {
  const users = new Map(); // userId -> Map<deviceId, device>
  let lastSeq = 0;

  const devicesOf = (userId) => {
    let m = users.get(userId);
    if (!m) users.set(userId, (m = new Map()));
    return m;
  };
  const online = (d) => now() - d.seen < ONLINE_MS;

  // What the device is playing right now, as far as we hear it.
  const playingOf = (d) => (d.playing && online(d) ? d.playing : null);

  // May this device be using the provider connection? Only its own "nothing"
  // report (or a long silence) says it is not.
  const holding = (d) => !!d.playing && now() - d.seen < SILENT_HOLD_MS;
  const pendingOf = (d) => (d.pending && now() < d.pending.until ? d.pending : null);

  // The latest title it had: playing now, or stopped (a silent device
  // "stopped" when it was last heard from).
  function lastOf(d) {
    if (d.playing) {
      if (online(d)) return null;
      return { ...d.playing, positionMs: d.playing.positionMs, stoppedAt: d.seen };
    }
    return d.last;
  }

  function prune(m) {
    for (const [id, d] of m) if (now() - d.seen > FORGET_MS && !d.waiter) m.delete(id);
  }

  function setPlaying(d, raw, profileId) {
    const t = now();
    const ref = raw ? parseTitleRef(raw) : null;
    const prev = d.playing;
    if (prev && (!ref || titleKey(ref) !== titleKey(prev) || prev.profileId !== profileId)) {
      d.last = { ...prev, positionMs: positionAt(prev, t), stoppedAt: t };
    }
    if (!ref) { d.playing = null; return; }
    d.playing = {
      ...ref,
      title: cleanText(raw.title, 200),
      positionMs: num(raw.positionMs),
      durationMs: num(raw.durationMs),
      paused: !!raw.paused,
      canNext: !!raw.canNext,
      profileId,
      at: t,
    };
  }

  // One check-in. body: { deviceId, kind, name, after?, playing? }.
  // `playing` absent = unchanged, null = stopped.
  function checkIn(userId, profileId, body) {
    const id = String(body?.deviceId || "");
    if (!DEVICE_ID_RE.test(id)) return null;
    const m = devicesOf(userId);
    prune(m);
    let d = m.get(id);
    if (!d) {
      if (m.size >= MAX_DEVICES) {
        const oldest = [...m.values()].sort((a, b) => a.seen - b.seen)[0];
        m.delete(oldest.id);
      }
      m.set(id, (d = { id, queue: [], waiter: null, playing: null, last: null, pending: null, acked: 0, away: false, watchers: new Set() }));
    }
    d.seen = now();
    d.kind = KINDS.has(body.kind) ? body.kind : d.kind || "web";
    d.name = cleanText(body.name, 40) || d.name || (d.kind === "tv" ? "TV" : d.kind === "phone" ? "Phone" : "Web browser");
    d.profileId = profileId;
    const after = num(body.after, Number.MAX_SAFE_INTEGER);
    d.acked = after;
    // A TV in the background finishes what it plays but takes nothing new.
    d.away = !!body.away;
    d.queue = d.queue.filter((c) => c.seq > after && d.seen - c.sentAt < COMMAND_TTL_MS);
    if (body.playing !== undefined) setPlaying(d, body.playing, profileId);
    if (d.pending && d.playing && titleKey(d.playing) === d.pending.key) d.pending = null;
    for (const w of [...d.watchers]) w();
    return d;
  }

  const publicCommand = ({ sentAt, ...c }) => c;
  const pending = (d) => d.queue.filter((c) => now() - c.sentAt < COMMAND_TTL_MS).map(publicCommand);

  // Resolves with the queued commands: at once when there are some, else on
  // the next send or after the hold. `onAbort(fn)` registers a client-gone hook.
  function waitCommands(d, holdMs = HOLD_MS, onAbort = () => {}) {
    // A plain report never disturbs a held poll; a newer poll replaces it.
    if (holdMs <= 0) return Promise.resolve(pending(d));
    d.waiter?.();
    const have = pending(d);
    if (have.length) return Promise.resolve(have);
    return new Promise((resolve) => {
      let timer = null;
      const done = () => {
        if (d.waiter !== done) return;
        d.waiter = null;
        clearTimeout(timer);
        d.seen = Math.max(d.seen, now());
        resolve(pending(d));
      };
      d.waiter = done;
      timer = setTimeout(done, holdMs);
      onAbort(() => {
        if (d.waiter !== done) return;
        d.waiter = null;
        clearTimeout(timer);
        resolve([]);
      });
    });
  }

  function send(d, command) {
    lastSeq = Math.max(lastSeq + 1, now());
    // A new play or stop supersedes whatever was still waiting.
    if (command.type === "play" || command.type === "stop") d.queue = [];
    d.queue.push({ ...command, seq: lastSeq, sentAt: now() });
    if (command.type === "play") d.pending = { key: titleKey(command), title: command, until: now() + PENDING_MS };
    if (d.queue.length > 8) {
      // Popups never push out a pending play / stop.
      const i = d.queue.findIndex((c) => c.type !== "play" && c.type !== "stop");
      d.queue.splice(i < 0 ? 0 : i, 1);
    }
    d.waiter?.();
    return lastSeq;
  }

  // Resolves true once the device has taken command `seq` and reports nothing
  // playing (or has been silent for long). On timeout the command is dropped,
  // so it cannot fire after the caller has given up.
  // 12 s: a phone in picture-in-picture or a weak TV can take several to let go.
  function waitStopped(d, seq, timeoutMs = 12_000) {
    const done = () => !holding(d) ? d.acked >= seq || !online(d) : false;
    const settle = () => { d.pending = null; return true; };
    return new Promise((resolve) => {
      if (done()) return resolve(settle());
      const check = () => { if (done()) finish(true); };
      const finish = (v) => {
        clearTimeout(timer);
        d.watchers.delete(check);
        if (v) settle(); else d.queue = d.queue.filter((c) => c.seq !== seq);
        resolve(v);
      };
      const timer = setTimeout(() => finish(done()), timeoutMs);
      d.watchers.add(check);
    });
  }

  // Devices (other than `except`) that hold, or are about to take, the one
  // provider connection. Disk files are local and don't count.
  function holders(userId, except = []) {
    return list(userId).filter((d) => {
      if (except.includes(d)) return false;
      const p = pendingOf(d);
      if (p && p.title.mode !== "disk") return true;
      return holding(d) && d.playing.mode !== "disk";
    });
  }
  // What a holder has (or is about to start).
  const heldTitle = (d) => (holding(d) ? d.playing : pendingOf(d)?.title) || null;

  const get = (userId, deviceId) => users.get(userId)?.get(String(deviceId)) || null;
  const list = (userId) => [...(users.get(userId)?.values() || [])];

  function bye(userId, deviceId) {
    const d = get(userId, deviceId);
    if (!d) return;
    setPlaying(d, null, d.profileId);
    d.queue = [];
    d.pending = null;
    d.seen = now() - ONLINE_MS; // offline at once, still remembered
    d.waiter?.();
    for (const w of [...d.watchers]) w();
  }

  function view(d) {
    const p = playingOf(d);
    return {
      deviceId: d.id,
      name: d.name,
      kind: d.kind,
      profileId: d.profileId,
      playing: p ? {
        mode: p.mode, id: p.id, ext: p.ext, seriesId: p.seriesId, title: p.title,
        positionMs: positionAt(p, now()), durationMs: p.durationMs, paused: p.paused, canNext: p.canNext,
        profileId: p.profileId, reportedMs: p.positionMs, reportedAt: p.at,
      } : null,
    };
  }

  const tvs = (userId) => list(userId).filter((d) => d.kind === "tv" && online(d) && !d.away).map(view)
    .sort((a, b) => a.name.localeCompare(b.name));

  // TVs of every login that are on screen now (camera popups).
  const onScreenTvs = () => {
    const out = [];
    for (const [userId, m] of users) for (const d of m.values()) if (d.kind === "tv" && online(d) && !d.away) out.push({ userId, d });
    return out;
  };

  // Every TV of every login, in the shape of view() (what the Home Assistant push reads).
  const allTvViews = () => {
    const out = [];
    for (const m of users.values()) for (const d of m.values()) if (d.kind === "tv") out.push(view(d));
    return out;
  };

  // The title this profile is watching elsewhere (or stopped within 10 min).
  function handoffFor(userId, profileId, deviceId) {
    const t = now();
    const mine = get(userId, deviceId);
    const mineSeen = new Map(); // titleKey -> when this device last had it
    if (mine) {
      if (mine.playing) mineSeen.set(titleKey(mine.playing), mine.playing.at);
      if (mine.last) mineSeen.set(titleKey(mine.last), Math.max(mine.last.stoppedAt, mineSeen.get(titleKey(mine.last)) || 0));
    }
    // Already playing something here: nothing to offer.
    if (mine && playingOf(mine)) return null;
    let best = null;
    for (const d of list(userId)) {
      if (d.id === deviceId) continue;
      const live = playingOf(d);
      const p = live || lastOf(d);
      if (!p || p.profileId !== profileId) continue;
      const when = live ? p.at : p.stoppedAt;
      if (!live && t - when > JUST_STOPPED_MS) continue;
      const pos = live ? positionAt(p, t) : p.positionMs;
      if (finished(p.mode, pos, p.durationMs)) continue;
      if (!live && (mineSeen.get(titleKey(p)) || 0) >= when) continue;
      const cand = {
        deviceId: d.id, device: d.name, playing: !!live, when,
        mode: p.mode, id: p.id, ext: p.ext, seriesId: p.seriesId, title: p.title,
        positionMs: p.mode === "live" ? 0 : pos,
      };
      if (!best || (cand.playing && !best.playing) || (cand.playing === best.playing && cand.when > best.when)) best = cand;
    }
    if (!best) return null;
    const { when, ...out } = best;
    return out;
  }

  // Where a device's title is now (playing or just stopped).
  function titleOn(d) {
    const live = playingOf(d);
    if (live) return { ...live, positionMs: positionAt(live, now()) };
    const l = lastOf(d);
    return l && now() - l.stoppedAt <= JUST_STOPPED_MS ? l : null;
  }

  return { allTvViews, onScreenTvs, checkIn, waitCommands, send, waitStopped, get, list, bye, view, tvs, handoffFor, titleOn, playingOf, holding, holders, heldTitle };
}

module.exports = { createRegistry, parseTitleRef, ONLINE_MS, HOLD_MS, COMMAND_TTL_MS, JUST_STOPPED_MS };
