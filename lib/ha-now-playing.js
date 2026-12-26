// Pushes what a Khouch device is playing to Home Assistant as a media_player
// state (POST /api/states/media_player.<slug>), so a dashboard card or a
// `universal` media player can show poster, title and position.
// Off unless HA_URL, HA_TOKEN and HA_NOW_PLAYING are set:
//   HA_NOW_PLAYING="<device name or id>=<entity slug>,..."
// Fire and forget: HA being down never touches playback, and logs one line
// per outage. No I/O besides the HTTP push.

const SLUG_RE = /^[a-z0-9_]{1,64}$/;

// "Living Room TV=living_room_now,abc12345=den_now" -> [{ key, slug }]
function parseMap(str) {
  const out = [];
  for (const part of String(str || "").split(",")) {
    const i = part.lastIndexOf("=");
    if (i < 1) continue;
    const key = part.slice(0, i).trim().toLowerCase();
    const slug = part.slice(i + 1).trim().toLowerCase().replace(/^media_player\./, "");
    if (key && SLUG_RE.test(slug) && !out.some((m) => m.slug === slug)) out.push({ key, slug });
  }
  return out;
}

const matches = (m, dev) => m.key === String(dev.deviceId || "").toLowerCase() || m.key === String(dev.name || "").toLowerCase();

// describe(playing) -> { title, artist?, series?, season?, episode?, channel?, picture? }
function createHaNowPlaying({
  base, token, map, describe = (p) => ({ title: p.title }), fetchImpl = fetch, now = Date.now,
  heartbeatMs = 60_000, seekToleranceMs = 5_000, retryMs = 30_000, timeoutMs = 3_000, log = console,
}) {
  const url = String(base || "").replace(/\/+$/, "");
  const maps = typeof map === "string" ? parseMap(map) : map || [];
  const enabled = !!(url && token && maps.length);
  const ents = new Map(); // slug -> { sig, anchorPos, anchorAt, pushedAt, retryAt, busy, want, down }
  const ent = (slug) => {
    let e = ents.get(slug);
    if (!e) ents.set(slug, (e = { sig: null, anchorPos: 0, anchorAt: 0, pushedAt: 0, retryAt: 0, busy: false, want: null, down: false }));
    return e;
  };

  async function send(slug, state, attributes) {
    const e = ent(slug);
    e.want = { state, attributes };
    if (e.busy) return;
    e.busy = true;
    try {
      while (e.want) {
        const w = e.want;
        e.want = null;
        try {
          const r = await fetchImpl(`${url}/api/states/media_player.${slug}`, {
            method: "POST",
            signal: AbortSignal.timeout(timeoutMs),
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ state: w.state, attributes: w.attributes }),
          });
          r.body?.cancel().catch(() => {});
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          if (e.down) log.log?.(`[ha-now-playing] ${slug} reachable again`);
          e.down = false;
        } catch (err) {
          // Retry on the next tick, but not hammering a dead HA.
          e.sig = null;
          e.retryAt = now() + retryMs;
          if (!e.down) log.warn?.(`[ha-now-playing] push ${slug} failed: ${err.message}`);
          e.down = true;
        }
      }
    } finally { e.busy = false; }
  }

  const stateOf = (p) => (p.paused ? "paused" : "playing");

  function payload(p, d) {
    const a = { friendly_name: "Khouch now playing" };
    if (d.title) a.media_title = d.title;
    if (d.artist) a.media_artist = d.artist;
    if (d.series) a.media_series_title = d.series;
    if (d.season != null) a.media_season = String(d.season);
    if (d.episode != null) a.media_episode = String(d.episode);
    if (d.channel) a.media_channel = d.channel;
    if (d.picture) a.entity_picture = d.picture;
    if (p.mode !== "live" && p.durationMs > 0) {
      a.media_duration = Math.round(p.durationMs / 1000);
      a.media_position = Math.round(p.reportedMs / 1000);
      a.media_position_updated_at = new Date(p.reportedAt).toISOString();
    }
    return a;
  }

  // The device's state now: `playing` = the registry view's playing (null =
  // nothing / silent / gone).
  function apply(slug, playing) {
    const e = ent(slug);
    const t = now();
    if (e.down && t < e.retryAt) return;
    if (!playing) {
      if (e.sig === "idle") return;
      e.sig = "idle";
      e.pushedAt = t;
      return void send(slug, "idle", {});
    }
    const d = describe(playing) || {};
    const sig = [playing.mode, playing.id, d.title, d.artist, d.picture, playing.paused, playing.durationMs].join("|");
    // Position as last reported by the device (not the registry's capped
    // extrapolation); HA moves it forward itself from media_position_updated_at.
    playing = { ...playing, reportedMs: playing.reportedMs ?? playing.positionMs, reportedAt: playing.reportedAt ?? t };
    let seek = false;
    if (sig === e.sig && playing.mode !== "live" && playing.reportedAt !== e.anchorAt) {
      const expect = e.anchorPos + (playing.paused ? 0 : playing.reportedAt - e.anchorAt);
      seek = Math.abs(playing.reportedMs - expect) > seekToleranceMs;
    }
    if (sig === e.sig && !seek && t - e.pushedAt < heartbeatMs) return;
    if (!seek && sig === e.sig) { e.pushedAt = t; return void send(slug, stateOf(playing), payload(playing, d)); }
    e.sig = sig;
    e.anchorPos = playing.reportedMs;
    e.anchorAt = playing.reportedAt;
    e.pushedAt = t;
    send(slug, stateOf(playing), payload(playing, d));
  }

  // devices: [{ deviceId, name, playing }] (registry views, every login).
  function tick(devices) {
    if (!enabled) return;
    for (const m of maps) {
      try {
        const hits = devices.filter((dev) => matches(m, dev));
        const hit = hits.find((dev) => dev.playing) || hits[0];
        apply(m.slug, hit?.playing || null);
      } catch (err) { log.warn?.(`[ha-now-playing] ${err.message}`); }
    }
  }

  // One device checked in (or said bye): react at once, don't wait for the tick.
  const observe = (dev) => { if (dev) tick([dev]); };

  // After a restart of this server HA may still hold a stale "playing".
  function reset() {
    if (!enabled) return;
    for (const m of maps) { const e = ent(m.slug); e.sig = "idle"; send(m.slug, "idle", {}); }
  }

  return { enabled, maps, tick, observe, reset };
}

module.exports = { createHaNowPlaying, parseMap };
