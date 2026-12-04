// Continue on another device (docs/REMOTE.md), web side: report what this tab
// plays, obey a "stop" from another device, and offer to continue a title this
// profile is watching elsewhere. Uses app.js globals (state, el, play, ...).
(function () {
  "use strict";

  const store = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
  };
  // Per page load: a duplicated tab copies sessionStorage and must not share an id.
  const deviceId = "web-" + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
  const deviceName = (() => {
    const ua = navigator.userAgent;
    const os = /iPad/.test(ua) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "computer";
    return `Web on ${os}`;
  })();

  let after = 0;
  let sentKey = "";
  let sentAt = 0;
  let polling = false;
  let stopping = false;

  function snapshot() {
    const p = state.playing;
    // A cast keeps the stream open with the local player hidden or empty.
    const cast = state.castSession;
    if (!p || (el.player.hidden && !cast)) return null;
    const media = cast && cast.getMediaSession && cast.getMediaSession();
    // A cast plays the file itself, so its time is already the file position.
    const anchor = (!cast && p.transcode && p.transcodeAnchorSecs) || 0;
    const cur = cast ? (media ? media.getEstimatedTime() : NaN) : el.video.currentTime;
    const dur = p.transcode || p.mode === "disk" ? p.fullDurationSecs : el.video.duration;
    return {
      mode: p.mode,
      id: String(p.item.id),
      ext: p.ext || p.item.container || "mp4",
      seriesId: p.item._series ? String(p.item._series.id) : null,
      title: p.label || p.item.name || "",
      positionMs: p.mode === "live" || !Number.isFinite(cur) ? 0 : Math.round((anchor + cur) * 1000),
      durationMs: p.mode !== "live" && Number.isFinite(dur) && dur > 0 ? Math.round(dur * 1000) : 0,
      paused: cast ? !!media && media.playerState === "PAUSED" : el.video.paused,
    };
  }

  const post = (path, body) => fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  });

  async function sync(playing, wait) {
    const r = await post("/api/remote/sync", { deviceId, kind: "web", name: deviceName, after, wait, playing });
    if (!r.ok) throw new Error(`sync ${r.status}`);
    for (const c of (await r.json()).commands) {
      if (c.seq <= after) continue;
      after = c.seq;
      if (c.type === "stop") await stopFor(c.message);
    }
  }

  // Another device takes over: report the exact spot, let go of the stream,
  // then say we've stopped.
  async function stopFor(message) {
    const snap = snapshot();
    if (!snap || stopping) return;
    stopping = true;
    try {
      el.video.pause();
      await sync({ ...snap, paused: true }, false);
      if (state.castSession) {
        // The local video is empty while casting: save the receiver's spot, so
        // closing the player can't overwrite it with 0.
        if (snap.mode !== "live" && snap.positionMs > 30_000) {
          await post(`/api/progress/${snap.mode}/${snap.id}`, { position: snap.positionMs / 1000, duration: snap.durationMs / 1000 || null });
        }
        clearProgressTracking();
        await state.castSession.endSession(true);
        state.castSession = null;
      }
      closePlayer();
      await stopServerStreams();
      sentKey = "";
      await sync(null, false);
      toast(message || "Stopped from another device", 8000);
    } finally { stopping = false; }
  }

  async function pollLoop() {
    if (polling) return;
    polling = true;
    try {
      while (snapshot()) {
        try { await sync(snapshot() || undefined, true); }
        catch { await new Promise((r) => setTimeout(r, 5000)); }
      }
    } finally { polling = false; }
  }

  function tick() {
    if (stopping) return;
    const snap = snapshot();
    const key = snap ? `${snap.mode}:${snap.id}:${snap.paused}` : "";
    if (key !== sentKey || (snap && Date.now() - sentAt > 5000)) {
      sentKey = key;
      sentAt = Date.now();
      sync(snap, false).catch(() => {});
    }
    if (snap) pollLoop();
  }

  // --- Continue here -------------------------------------------------------
  let box = null;
  const closePrompt = () => { box?.remove(); box = null; };

  async function checkHandoff() {
    if (box || snapshot() || document.visibilityState !== "visible" || !state.activeProfile) return;
    const r = await fetch(`/api/remote/handoff?deviceId=${deviceId}`, { cache: "no-store" });
    if (!r.ok) return;
    const h = (await r.json()).handoff;
    if (!h || box || snapshot()) return;
    // Once per session per title.
    const seen = `khouch.handoff.${state.activeProfile.id}.${h.mode}:${h.id}`;
    if (store.get(seen)) return;
    store.set(seen, "1");
    showPrompt(h);
  }

  function showPrompt(h) {
    box = document.createElement("div");
    box.id = "handoff-prompt";
    box.setAttribute("role", "dialog");
    const text = document.createElement("span");
    text.textContent = `${h.playing ? "Watching" : "Just watched"} on ${h.device}: ${h.title}. Continue here?`;
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "primary";
    yes.textContent = "Continue";
    yes.onclick = () => { closePrompt(); take(h).catch((e) => toast(e.message, 5000)); };
    const no = document.createElement("button");
    no.type = "button";
    no.textContent = "Dismiss";
    no.onclick = closePrompt;
    box.append(text, yes, no);
    document.body.appendChild(box);
  }

  const getJson = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error("Couldn't open that title");
    return r.json();
  };

  // Everything needed to start it here, fetched before the other device is stopped.
  async function prepare(h) {
    if (h.mode === "series" || (h.mode === "disk" && h.seriesId)) {
      if (!h.seriesId) throw new Error("Open the show to continue it");
      const seriesItem = await getJson(`/api/${h.mode}/item/${h.seriesId}`);
      const data = h.mode === "series" ? await getJson(`/api/series/info/${h.seriesId}`) : await getJson(`/api/disk/series/${h.seriesId}`);
      const seasons = h.mode === "series"
        ? Object.entries(data.episodes || {})
        : (data.seasons || []).map((s) => [String(s.season), s.episodes]);
      for (const [sn, eps] of seasons) {
        const ep = (eps || []).find((e) => String(e.id) === h.id);
        if (!ep) continue;
        return h.mode === "series" ? () => playEpisode(seriesItem, ep, sn, data) : () => playDiskEpisode(seriesItem, ep, sn, data);
      }
      throw new Error("Couldn't find that episode");
    }
    // A Disk episode file has no catalog entry of its own.
    const item = await getJson(`/api/${h.mode}/item/${h.id}`).catch((e) => {
      if (h.mode !== "disk") throw e;
      return { id: Number(h.id), name: h.title, container: h.ext };
    });
    return () => play(h.mode, item, item.name);
  }

  async function take(h) {
    const start = await prepare(h);
    const r = await post("/api/remote/handoff/take", { deviceId, fromDeviceId: h.deviceId, name: deviceName });
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      if (body.error === "busy") throw new Error(`${body.device || "Another device"} is playing something. Stop it there first.`);
      throw new Error(body.error === "stop_failed" ? `Couldn't stop ${h.device}. Stop it there first.` : "It's no longer playing there");
    }
    const at = await r.json();
    if (h.mode !== "live") {
      const secs = at.positionMs / 1000;
      const key = `${h.mode}:${h.id}`;
      if (secs > 30) state.progress[key] = { p: secs, d: null, t: Date.now() };
      else delete state.progress[key];
    }
    start();
  }

  setInterval(tick, 1000);
  const check = () => checkHandoff().catch(() => {});
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
  // First look once bootstrap has named the profile.
  let waited = 0;
  const boot = setInterval(() => {
    if (state.activeProfile || ++waited > 60) { clearInterval(boot); check(); }
  }, 500);
  addEventListener("pagehide", () => {
    if (snapshot()) post("/api/remote/bye", { deviceId }).catch(() => {});
  });
})();
