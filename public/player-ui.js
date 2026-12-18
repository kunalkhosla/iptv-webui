// Player chrome that sits on top of app.js's playback engine: the centre
// rewind / play / forward cluster, touch gestures (double-tap to seek),
// mute + volume, picture-in-picture, fullscreen state and the Media Session
// (lock-screen / media-key) integration. app.js owns playback, seeking,
// progress and skip points; this file only drives the controls and calls
// the same helpers (runPlayerKeyAction, seekToSecs, scrubDurationSecs).
// Loaded after app.js (shares its script-scope `el` / `state`).
(() => {
  const $ = (id) => document.getElementById(id);
  const player = el.player, video = el.video;
  const back10 = $("player-back10"), fwd10 = $("player-fwd10");
  const mute = $("player-mute"), vol = $("player-volume");
  const pip = $("player-pip"), fsBtn = $("player-fullscreen");

  const isLive = () => !!state.playing && state.playing.mode === "live" && !state.playing.catchup;
  const stop = (fn) => (e) => { e.stopPropagation(); fn(e); };

  // ── Centre cluster ────────────────────────────────────────────────────
  const seekBy = (delta) => runPlayerKeyAction({ kind: "seek", delta });
  back10.addEventListener("click", stop(() => seekBy(-10)));
  fwd10.addEventListener("click", stop(() => seekBy(10)));

  // The cluster and the seek bar make no sense on a live stream without a
  // rewind archive, nor while casting (the receiver owns the position).
  function syncMode() {
    player.classList.toggle("is-live", isLive());
    player.classList.toggle("is-casting", !!state.castSession);
    player.classList.toggle("is-playing", !video.paused);
  }
  for (const ev of ["loadstart", "play", "pause", "playing", "emptied"]) video.addEventListener(ev, syncMode);
  setInterval(() => { if (!player.hidden) syncMode(); }, 1000); // picks up cast start / end
  new MutationObserver(syncMode).observe(player, { attributes: true, attributeFilter: ["hidden", "data-mode"] });

  // ── Mute + volume ─────────────────────────────────────────────────────
  mute.addEventListener("click", stop(() => runPlayerKeyAction({ kind: "mute" })));
  vol.addEventListener("click", (e) => e.stopPropagation());
  // A focused range input would swallow the player's keyboard shortcuts.
  for (const ev of ["change", "pointerup"]) vol.addEventListener(ev, () => vol.blur());
  vol.addEventListener("input", () => { video.muted = false; video.volume = Number(vol.value); });
  function syncVolume() {
    player.classList.toggle("is-muted", video.muted || video.volume === 0);
    vol.value = video.muted ? 0 : video.volume;
    mute.setAttribute("aria-label", video.muted ? "Unmute" : "Mute");
  }
  video.addEventListener("volumechange", syncVolume);
  syncVolume();

  // ── Picture in picture ────────────────────────────────────────────────
  const pipOk = !!document.pictureInPictureEnabled && !video.disablePictureInPicture;
  pip.hidden = !pipOk;
  async function togglePip() {
    if (!pipOk) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (video.readyState > 0) await video.requestPictureInPicture();
    } catch { /* gesture or codec refused: nothing to do */ }
  }
  pip.addEventListener("click", stop(togglePip));
  document.addEventListener("khouch:pip", togglePip);
  video.addEventListener("enterpictureinpicture", () => player.classList.add("is-pip"));
  video.addEventListener("leavepictureinpicture", () => player.classList.remove("is-pip"));

  // ── Fullscreen state ──────────────────────────────────────────────────
  document.addEventListener("fullscreenchange", () => {
    const on = !!document.fullscreenElement;
    player.classList.toggle("is-fullscreen", on);
    fsBtn.setAttribute("aria-label", on ? "Exit fullscreen" : "Fullscreen");
  });
  // The existing button only enters; make it a toggle.
  fsBtn.onclick = () => runPlayerKeyAction({ kind: "fullscreen" });

  // ── Touch: tap toggles the controls, double-tap seeks ────────────────
  const flash = (side, text) => {
    const f = document.createElement("div");
    f.className = "tap-flash " + side;
    f.textContent = text;
    player.appendChild(f);
    setTimeout(() => f.remove(), 650);
  };
  let tapTimer = null, lastTapAt = 0, hiddenAtDown = false, lastTouchAt = 0;
  // Recorded on pointerdown: app.js's touchstart handler un-hides the controls before the click lands.
  video.addEventListener("pointerdown", () => { hiddenAtDown = player.classList.contains("controls-hidden"); }, true);
  video.addEventListener("click", (e) => {
    if (e.pointerType !== "touch" && e.pointerType !== "pen") {
      // Mouse keeps click = pause; the second click of a double-click is swallowed
      // (dblclick below restores play and goes fullscreen).
      if (e.detail >= 2) { e.stopImmediatePropagation(); e.stopPropagation(); }
      return;
    }
    lastTouchAt = performance.now();
    e.stopImmediatePropagation();
    e.stopPropagation();
    const now = performance.now();
    const hidden = hiddenAtDown;
    const rect = video.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    if (now - lastTapAt < 320 && !isLive() && !state.castSession) {
      clearTimeout(tapTimer);
      lastTapAt = 0;
      if (x < 0.4) { seekBy(-10); flash("left", "-10"); }
      else if (x > 0.6) { seekBy(10); flash("right", "+10"); }
      else runPlayerKeyAction({ kind: "playpause" });
      return;
    }
    lastTapAt = now;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      if (hidden) showControls();
      else if (!video.paused) player.classList.add("controls-hidden");
    }, hidden ? 0 : 320);
  }, true);
  // Mouse: double-click toggles fullscreen.
  video.addEventListener("dblclick", () => {
    if (performance.now() - lastTouchAt < 700) return; // touch double-tap already seeked
    if (video.paused) video.play();
    runPlayerKeyAction({ kind: "fullscreen" });
  });

  // ── Media Session ─────────────────────────────────────────────────────
  if ("mediaSession" in navigator) {
    const ms = navigator.mediaSession;
    const art = () => {
      const it = state.playing && state.playing.item;
      const src = it && (it.poster || it.cover || it.stream_icon || it.icon || it.logo);
      return src ? [{ src: String(src), sizes: "512x512" }] : [];
    };
    const meta = () => {
      const p = state.playing;
      if (!p) return;
      try { ms.metadata = new MediaMetadata({ title: p.label || (p.item && p.item.name) || "Khouch", artist: "Khouch", artwork: art() }); } catch {}
    };
    new MutationObserver(meta).observe($("player-title"), { childList: true, characterData: true, subtree: true });
    const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch {} };
    set("play", () => video.play().catch(() => {}));
    set("pause", () => video.pause());
    set("seekbackward", () => seekBy(-10));
    set("seekforward", () => seekBy(10));
    set("seekto", (d) => { if (Number.isFinite(d.seekTime)) seekToSecs(d.seekTime); });
    set("nexttrack", () => { const p = state.playing; if (p && typeof isEpisodePlay === "function" && isEpisodePlay(p) && p.nextEpisode) playNextEpisode(); });
    video.addEventListener("emptied", () => {
      if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
      if (player.hidden) { try { ms.metadata = null; ms.playbackState = "none"; } catch {} }
    });
    video.addEventListener("play", () => { ms.playbackState = "playing"; });
    video.addEventListener("pause", () => { ms.playbackState = "paused"; });
    let lastPos = 0;
    video.addEventListener("timeupdate", () => {
      const now = performance.now();
      if (now - lastPos < 1000) return;
      lastPos = now;
      const d = scrubDurationSecs();
      const p = state.playing;
      if (!p || !(d > 0) || isLive() || !ms.setPositionState) return;
      const pos = ((p.transcodeAnchorSecs) || 0) + video.currentTime;
      try { ms.setPositionState({ duration: d, position: Math.max(0, Math.min(d, pos)), playbackRate: video.playbackRate || 1 }); } catch {}
    });
  }

  // ── Scrub bar as an accessible slider ────────────────────────────────
  const track = $("player-scrub-track");
  track.addEventListener("keydown", (e) => {
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !isLive() && !state.castSession) {
      e.preventDefault(); e.stopPropagation();
      seekBy(e.key === "ArrowLeft" ? -10 : 10);
    }
  });
  video.addEventListener("timeupdate", () => {
    const d = scrubDurationSecs();
    if (!(d > 0)) return;
    const pos = ((state.playing && state.playing.transcodeAnchorSecs) || 0) + video.currentTime;
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", String(Math.round(d)));
    track.setAttribute("aria-valuenow", String(Math.round(pos)));
  });

  // ── Accessibility: toggle state, slider text and keys ────────────────
  for (const id of ["player-favorite", "player-mylist", "player-cc", "player-record", "player-details"]) {
    const b = $(id);
    if (!b) continue;
    const sync = () => b.setAttribute("aria-pressed", String(b.classList.contains("on")));
    sync();
    new MutationObserver(sync).observe(b, { attributes: true, attributeFilter: ["class"] });
  }
  const clock = (t) => { t = Math.max(0, Math.round(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60; return (h ? `${h} hours ` : "") + `${m} minutes ${s} seconds`; };
  video.addEventListener("timeupdate", () => {
    const now = track.getAttribute("aria-valuenow"), max = track.getAttribute("aria-valuemax");
    if (now != null && max != null) track.setAttribute("aria-valuetext", `${clock(Number(now))} of ${clock(Number(max))}`);
  });
  vol.addEventListener("input", () => vol.setAttribute("aria-valuetext", `${Math.round(Number(vol.value) * 100)} percent`));
  vol.setAttribute("aria-valuetext", "100 percent");
  track.addEventListener("keydown", (e) => {
    if (isLive() || state.castSession) return;
    const d = scrubDurationSecs();
    if (e.key === "Home") { e.preventDefault(); e.stopPropagation(); seekToSecs(0); }
    else if (e.key === "End" && d > 0) { e.preventDefault(); e.stopPropagation(); seekToSecs(d - 1); }
    else if (e.key === "PageUp" || e.key === "PageDown") { e.preventDefault(); e.stopPropagation(); seekBy(e.key === "PageUp" ? 60 : -60); }
  });
  syncMode();
})();
