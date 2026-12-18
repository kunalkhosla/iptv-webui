// Settings page: replaces the flat gear popup with a full page of grouped rows.
// Loaded after app.js. Rows that already have an implementation (the old popup items,
// `#settings-menu [data-action]`) just trigger it; playback preferences are new here.
"use strict";
(() => {
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  };
  const $e = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  let page = null;
  let lastFocus = null;

  const legacy = (action) => el.settingsMenu.querySelector(`[data-action="${action}"]`);
  const legacyVisible = (action) => { const b = legacy(action); return !!b && !b.hidden && !b.closest("[hidden]") && getComputedStyle(b).display !== "none"; };

  function toggleRow(label, hint, get, set) {
    const row = $e("button", "sp-row"); row.type = "button"; row.setAttribute("role", "switch");
    const txt = $e("span", "sp-text"); txt.append($e("span", "sp-label", label)); if (hint) txt.append($e("span", "sp-hint", hint));
    const sw = $e("span", "sp-switch"); sw.append($e("span", "sp-knob"));
    row.append(txt, sw);
    const paint = () => row.setAttribute("aria-checked", get() ? "true" : "false");
    paint();
    row.onclick = async () => { await set(!get()); paint(); };
    return row;
  }
  function choiceRow(label, hint, choices, get, set) {
    const row = $e("div", "sp-row sp-choice");
    const txt = $e("span", "sp-text"); txt.append($e("span", "sp-label", label)); if (hint) txt.append($e("span", "sp-hint", hint));
    const group = $e("div", "sp-seg"); group.setAttribute("role", "radiogroup"); group.setAttribute("aria-label", label);
    const paint = () => group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.v) === String(get())));
    for (const [v, name] of choices) {
      const b = $e("button", "sp-seg-btn", name); b.type = "button"; b.dataset.v = v; b.setAttribute("role", "radio");
      b.onclick = async () => { await set(v); paint(); };
      group.append(b);
    }
    paint();
    row.append(txt, group);
    return row;
  }
  function linkRow(label, hint, action, value) {
    const row = $e("button", "sp-row"); row.type = "button";
    const txt = $e("span", "sp-text"); txt.append($e("span", "sp-label", label)); if (hint) txt.append($e("span", "sp-hint", hint));
    row.append(txt);
    if (value) row.append($e("span", "sp-value", value));
    row.append($e("span", "sp-chev", "›"));
    row.onclick = () => {
      if (action === "cycle-epg-window") { legacy(action).click(); close(); openPage(); return; }
      close();
      legacy(action).click();
    };
    return row;
  }
  async function patchAutoplay(body) {
    const id = state.activeProfile && state.activeProfile.id;
    if (!id) return false;
    try {
      const r = await fetch(`/api/profiles/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ autoplay: body }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(r.status === 403 ? "Only a parent profile can change this." : "Couldn't save that.", 3500); return false; }
      state.activeProfile.autoplay = d.autoplay || { ...state.activeProfile.autoplay, ...body };
      return true;
    } catch { toast("Couldn't save that.", 3000); return false; }
  }

  function build() {
    const body = $e("div", "sp-body");
    const group = (title, ...rows) => {
      const rs = rows.filter(Boolean);
      if (!rs.length) return;
      const g = $e("section", "sp-group"); g.append($e("h2", "sp-title", title));
      const card = $e("div", "sp-card"); card.append(...rs); g.append(card); body.append(g);
    };
    const ap = () => KNf.autoplaySetting(state.activeProfile);
    const kid = !!(state.activeProfile && state.activeProfile.kidsBirthYear);
    group("Playback",
      !kid && toggleRow("Autoplay next episode", "Starts the next episode when the credits end", () => ap().next, async (v) => { await patchAutoplay({ next: v }); }),
      !kid && choiceRow("Still watching? after", "Episodes in a row with no input", [[0, "Never"], [1, "1"], [2, "2"], [3, "3"], [5, "5"]], () => ap().stopAfter, async (v) => { await patchAutoplay({ stopAfter: Number(v) }); }),
      toggleRow("Skip intros automatically", "Jumps over openings and recaps when the server knows where they end", () => LS.get("khouch_autoskip", "0") === "1", (v) => { LS.set("khouch_autoskip", v ? "1" : "0"); }),
      toggleRow("Trailer previews", "Muted previews on the hero and when hovering a poster", () => LS.get("khouch_previews", "1") !== "0", (v) => { LS.set("khouch_previews", v ? "1" : "0"); if (!v && typeof stopAllPreviews === "function") stopAllPreviews(); }),
    );
    group("Library",
      legacyVisible("filter") && linkRow("Region and language filter", "Which regions and languages show up", "filter"),
      legacyVisible("refine") && linkRow("Teach my taste", "Rate a few titles so For You learns faster", "refine"),
      legacyVisible("my-lists") && linkRow("My lists", "Named lists and the play queue", "my-lists"),
      legacyVisible("history") && linkRow("Watch history", "Remove, mark watched, hide titles, pause", "history"),
      legacyVisible("notify-list") && linkRow("Notify me", "Titles to tell you about when they land", "notify-list"),
      legacyVisible("refresh") && linkRow("Refresh from panel", document.getElementById("settings-refresh-hint")?.textContent || "", "refresh"),
    );
    group("Live TV",
      legacyVisible("cycle-epg-window") && linkRow("Guide forward window", "Cycles 3 / 6 / 12 hours", "cycle-epg-window", document.getElementById("settings-epg-window-label")?.textContent || ""),
      !kid && legacyVisible("toggle-remote") && toggleRow("Channel remote", "Up / down to change channel while watching", () => !!state.remoteEnabled, () => { toggleRemoteEnabled(); }),
      !kid && legacyVisible("match-alerts") && linkRow("Match alerts", "Teams and events to follow", "match-alerts"),
    );
    group("Profile",
      legacyVisible("switch-profile") && linkRow("Switch profile", "", "switch-profile", state.activeProfile?.nick || ""),
      !kid && legacyVisible("set-pin") && linkRow("Set a PIN", "Keep kids out of adult profiles", "set-pin"),
      legacyVisible("logout") && linkRow("Sign out", "", "logout"),
    );
    if (!kid) group("Server",
      legacyVisible("panel-config") && linkRow("Panel credentials", "", "panel-config"),
      legacyVisible("invite-friend") && linkRow("Invite a friend", "", "invite-friend"),
      legacyVisible("disk-config") && linkRow("Local media folder", "", "disk-config"),
      legacyVisible("disk-rescan") && linkRow("Rescan disk library", "", "disk-rescan"),
    );
    const attr = $e("p", "sp-attr", "This product uses the TMDB API but is not endorsed or certified by TMDB.");
    body.append(attr);
    return body;
  }

  function openPage() {
    // Run the popup's own refresh hooks so labels (expiry, window, remote) are current, then hide it.
    openSettingsMenu(); // refreshes labels and makes the legacy items measurable; built below, then hidden
    if (!page) {
      page = $e("div"); page.id = "settings-page"; page.setAttribute("role", "dialog"); page.setAttribute("aria-modal", "true"); page.setAttribute("aria-label", "Settings");
      document.body.append(page);
    }
    page.replaceChildren();
    const head = $e("header", "sp-head");
    const back = $e("button", "sp-back"); back.type = "button"; back.setAttribute("aria-label", "Close settings");
    back.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
    back.onclick = close;
    head.append(back, $e("h1", "sp-h1", "Settings"));
    page.append(head, build());
    closeSettingsMenu();
    page.hidden = false;
    lastFocus = document.activeElement;
    back.focus({ preventScroll: true });
  }
  function close() { if (page) page.hidden = true; if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true }); }
  el.settingsBtn.onclick = (e) => { e.stopPropagation(); if (page && !page.hidden) close(); else openPage(); };
  document.addEventListener("keydown", (e) => {
    if (!page || page.hidden) return;
    if (e.key === "Escape") { if (el.filterModal.hidden && el.refineModal.hidden && !document.querySelector(".x-modal")) { e.stopImmediatePropagation(); close(); } return; }
    // The page owns the keyboard: space / arrows / m / f must not reach the player or channel remote behind it.
    if (e.key !== "Tab" && !document.querySelector(".x-modal")) e.stopPropagation();
  }, true);
})();
