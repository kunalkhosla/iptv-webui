// The AI side of Search, Swipe to teach, "Worth it?" and the Surprise trailer
// reel (docs/DISCOVER.md). Loaded after extras.js: uses xDialog / xEl / xApi /
// xChip from there and state, el, toast, play, openMovie, openSeries,
// toggleMyList, fetchHomeRails, refreshView from app.js.
"use strict";

const DISC = {
  teach: null,
  reel: null,
};
const discSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const discItem = (it) => ({ id: it.id, name: it.name, container: it.container || "mp4", year: it.year, icon: it.icon, poster: it.poster, us_cert: it.us_cert, tags: it.tags });
function discOpen(it) {
  xClose();
  if (it.mode === "series") openSeries(discItem(it));
  else openMovie(discItem(it), "movie");
}
const discMeta = (it) => [it.year, it.us_cert, it.runtime ? `${it.runtime} min` : null, it.mode === "series" ? "Series" : null].filter(Boolean).join(" · ");
function discArt(it, cls) {
  const box = xEl("div", cls);
  const src = it.poster || it.icon;
  if (src) {
    const img = new Image();
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.onerror = () => img.remove();
    img.src = src;
    box.append(img);
  }
  return box;
}
function discButton(label, cls, onClick) {
  const b = xEl("button", cls, label);
  b.type = "button";
  b.onclick = onClick;
  return b;
}

// ── Search: AI picks ────────────────────────────────────────────────────────
// One search box (app.js). Instant results never call the model; this adds the
// examples, "watching with" and, after a submit, the picks below them.
const SRCH = {
  opts: null, loading: null,
  with: new Set(), runtime: null, language: null, open: false,
  turns: [], shown: [], data: null, at: null, seq: 0,
};
const searchText = () => el.search.value.trim();

function searchOptions() {
  if (SRCH.opts) return Promise.resolve(SRCH.opts);
  SRCH.loading ||= xApi("GET", "/api/ask")
    .then((o) => (SRCH.opts = o))
    .catch(() => null)
    .finally(() => { SRCH.loading = null; });
  return SRCH.loading;
}

function searchClearThread() {
  SRCH.turns = [];
  SRCH.shown = [];
  SRCH.data = null;
  SRCH.at = null;
  SRCH.seq++;
}

// Show the tools and the AI section for what is in the box now.
async function searchPanels() {
  // Cleared by showSearchAll: a person or collection page takes no picks.
  el.searchAllView.classList.add("is-search");
  searchRender();
  if (!SRCH.opts && (await searchOptions())) searchRender();
}

function showSearchHome() {
  state.query = "";
  unifiedSeq++; // a result still on its way must not paint over this
  showSearchAll();
  el.searchAllTitle.textContent = "Search";
  el.searchAllResults.innerHTML = "";
  searchPanels();
}

function searchRender() {
  const o = SRCH.opts;
  const usable = !!o?.available;
  el.searchAsk.hidden = !usable;
  if (state.view !== "search-all" || !el.searchAllView.classList.contains("is-search")) return;
  const q = searchText();
  const d = SRCH.at === q ? SRCH.data : null;
  el.searchTools.hidden = !usable;
  el.searchAi.hidden = !usable;
  // A typed follow-up ("in Hindi") is not a title: only the picks make sense.
  el.searchAllResults.hidden = !!d && d.turns?.length > 1 && d.turns[d.turns.length - 1] === q;
  if (!usable) return;
  searchToolsRender(o, q);
  const box = el.searchAi;
  box.innerHTML = "";
  if (d && !d.skipped) {
    const head = xEl("div", "ask-head");
    head.append(xEl("h3", "search-all-section-title", d.source === "ai" || d.idle ? "AI picks" : "Quick matches"));
    if (d.understood) head.append(xEl("span", "ask-note", d.understood));
    box.append(head);
    if (d.turns?.length > 1) {
      const log = xEl("div", "ask-turns");
      for (const t of d.turns) log.append(xEl("span", "ask-turn", t));
      log.append(discButton("Start over", "ask-reset", () => { searchClearThread(); searchRender(); el.search.focus(); }));
      box.append(log);
    }
    const status = xEl("div", "ask-status");
    status.setAttribute("aria-live", "polite");
    if (d.pending) status.append(xEl("span", "ask-spin"), xEl("span", "", d.idle ? "Finding picks…" : d.results.length ? "Quick matches so far. Looking closer…" : "Looking…"));
    if (d.note) status.append(xEl("span", "ask-note", d.note));
    box.append(status);
    const chips = xEl("div", "x-chips ask-chips");
    for (const s of d.suggestions || []) chips.append(xChip(s, false, () => searchAsk(q, [...SRCH.turns, s])));
    box.append(chips);
    const results = xEl("div", "ask-results");
    for (const it of d.results) {
      const card = discButton("", "ask-card", () => discOpen(it));
      card.dataset.key = `${it.mode}:${it.id}`;
      const info = xEl("div", "ask-info");
      info.append(xEl("div", "ask-name", it.name), xEl("div", "ask-meta", discMeta(it)), xEl("div", "ask-reason", it.reason));
      card.append(discArt(it, "ask-poster"), info);
      results.append(card);
    }
    box.append(results);
    if (!d.pending && !d.results.length) box.append(xEl("p", "x-note", "Nothing in the library fits all of that. Try loosening it."));
  } else if (!q) {
    box.append(xEl("h3", "x-label", "Try asking"));
    const chips = xEl("div", "x-chips ask-chips");
    for (const s of o.examples) {
      chips.append(xChip(s, false, () => {
        el.search.value = s;
        syncSearchClearVisibility();
        searchSubmit(true);
      }));
    }
    const more = xEl("div", "ask-more");
    more.append(
      discButton("Teach my taste", "act-ghost", () => openTeach()),
      discButton("Surprise trailers", "act-ghost", () => openReel()),
    );
    box.append(chips, more);
  }
}

// "Watching with": one optional line that opens into the choices.
function searchToolsRender(o, q) {
  const tools = el.searchTools;
  tools.innerHTML = "";
  const names = o.profiles.filter((p) => SRCH.with.has(p.id)).map((p) => p.nick);
  const summary = [
    names.length ? names.join(" + ") : null,
    SRCH.runtime ? `under ${SRCH.runtime} min` : null,
    o.languages.find((l) => l.code === SRCH.language)?.label,
  ].filter(Boolean).join(" · ");
  const bar = xEl("div", "x-chips");
  if (q) bar.append(discButton("Ask", "x-primary ask-inline", () => searchSubmit(true)));
  const toggle = xChip(summary ? `Watching with: ${summary}` : "Watching with…", !!summary, () => { SRCH.open = !SRCH.open; searchRender(); });
  toggle.id = "search-with";
  toggle.setAttribute("aria-expanded", String(SRCH.open));
  bar.append(toggle);
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Speech) {
    const mic = xChip("Speak", false, () => {
      const rec = new Speech();
      rec.lang = navigator.language || "en-US";
      rec.onresult = (e) => {
        el.search.value = e.results[0][0].transcript;
        syncSearchClearVisibility();
        searchSubmit(false);
      };
      rec.onerror = () => toast("Couldn't hear that", 2500);
      rec.onend = () => { mic.textContent = "Speak"; };
      mic.textContent = "Listening…";
      try { rec.start(); } catch { mic.textContent = "Speak"; }
    });
    bar.append(mic);
  }
  if (!q && SRCH.with.size) bar.append(discButton("Suggest something", "x-primary", () => { SRCH.open = false; searchSubmit(true); }));
  tools.append(bar);
  if (!SRCH.open) return;
  const changed = () => { searchClearThread(); searchRender(); };
  const row = (label, chips) => {
    const wrap = xEl("div", "x-chips");
    wrap.append(...chips);
    tools.append(xEl("h3", "x-label", label), wrap);
  };
  row("Who's watching", o.profiles.map((p) => xChip(p.nick, SRCH.with.has(p.id), () => {
    if (!SRCH.with.delete(p.id)) SRCH.with.add(p.id);
    changed();
  })));
  row("Length", [null, ...o.runtimes].map((m) => xChip(m ? `Under ${m} min` : "Any", SRCH.runtime === m, () => { SRCH.runtime = m; changed(); })));
  row("Language", [{ code: null, label: "Any" }, ...o.languages].map((l) => xChip(l.label, SRCH.language === l.code, () => { SRCH.language = l.code; changed(); })));
}

// Enter (force = false) or Ask / a spoken-for choice (force = true).
async function searchSubmit(force) {
  clearTimeout(searchTimer);
  clearTimeout(SRCH.idleTimer);
  const q = searchText();
  if (!q && !(force && SRCH.with.size)) {
    showSearchHome();
    return;
  }
  if (state.playing && el.player.dataset.mode === "theater") setPlayerMode("mini");
  let found = null;
  if (q) {
    state.query = q;
    showSearchAll();
    found = await renderUnifiedSearch(q);
    updateUrl({ push: false });
    // Superseded or failed: without the counts, do not guess that it is dry.
    if (searchText() !== q || (!force && !found)) return;
    // The pause already brought the picks for these words.
    if (!force && SRCH.at === q && SRCH.data?.idle) return;
  }
  if (!(await searchOptions())?.available) return;
  const turns = !q ? [] : SRCH.turns[SRCH.turns.length - 1] === q ? SRCH.turns : [...SRCH.turns, q];
  await searchAsk(q, turns, force ? null : { auto: true, hits: found?.hits ?? 0, people: found?.people ?? 0 });
}

// A pause in typing (>= 800 ms): the server answers only when the words describe
// what to watch (lib/search-intent.js). The title results are already on screen;
// the picks join them above when they land, and any failure leaves things as they are.
const IDLE_ASK_MS = 800;
const SRCH_CACHE = new Map(); // normalized query + watching -> final answer, or "skip"
function searchIdleCancel() {
  clearTimeout(SRCH.idleTimer);
  if (SRCH.idleSeq === SRCH.seq) {
    SRCH.idleSeq = null; SRCH.seq++; SRCH.data = null; SRCH.at = null; SRCH.turns = SRCH.turns.slice(0, -1); searchRender(); }
}
function searchIdleSchedule(q) {
  clearTimeout(SRCH.idleTimer);
  if (q.length < 3 || q.length > 160) return;
  SRCH.idleTimer = setTimeout(() => searchIdleAsk(q), IDLE_ASK_MS);
}
async function searchIdleAsk(q) {
  if (searchText() !== q || SRCH.at === q || state.view !== "search-all") return;
  if (!(await searchOptions())?.available || searchText() !== q) return;
  const key = [q.toLowerCase().replace(/\s+/g, " "), [...SRCH.with].sort().join(","), SRCH.runtime, SRCH.language].join("|");
  const hit = SRCH_CACHE.get(key);
  if (hit === "skip") return;
  if (hit) {
    SRCH.at = q;
    SRCH.data = hit;
    SRCH.turns = hit.turns;
    searchRender();
    return;
  }
  await searchAsk(q, [q], { auto: true, idle: true }, key);
}

async function searchAsk(at, turns, auto, cacheKey) {
  const seq = ++SRCH.seq;
  const alive = () => seq === SRCH.seq;
  SRCH.at = at;
  SRCH.idleSeq = auto?.idle ? seq : null;
  // Until the server says whether this is a question at all, show nothing new.
  SRCH.data = auto ? null : { pending: true, turns, results: SRCH.data?.results || [], suggestions: [] };
  searchRender();
  try {
    let d = await xApi("POST", "/api/ask", {
      turns: turns.slice(-6), shown: SRCH.shown, with: [...SRCH.with], max_runtime: SRCH.runtime, language: SRCH.language, ...auto,
    });
    if (!alive()) return;
    if (auto?.idle && d.skipped) SRCH.idleSeq = null;
    if (cacheKey && d.skipped && !d.retry) SRCH_CACHE.set(cacheKey, "skip");
    // An idle ask shows no quick matches: the spinner row, then the picks.
    if (auto?.idle && !d.skipped) d = d.pending ? { ...d, idle: true, results: [], note: null } : { ...d, idle: true };
    if (d.skipped && d.retry) SRCH.at = null;
    SRCH.data = d;
    if (!d.skipped) SRCH.turns = d.turns;
    searchRender();
    if (!auto && !d.skipped) el.searchAi.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const id = d.ask_id;
    for (let i = 0; d.pending && id && i < 45; i++) {
      await discSleep(1200);
      if (!alive()) return;
      const next = await xApi("GET", `/api/ask/${id}`);
      if (!next.pending) { d = next; break; }
    }
    if (!alive()) return;
    if (auto?.idle) {
      SRCH.idleSeq = null;
      // The model did not answer: plain results, silently.
      if (d.source !== "ai" || !d.results.length) { SRCH.data = null; SRCH.at = null; SRCH.turns = SRCH.turns.slice(0, -1); searchRender(); return; }
      d = { ...d, idle: true };
      if (cacheKey) { SRCH_CACHE.set(cacheKey, { ...d, pending: false }); if (SRCH_CACHE.size > 30) SRCH_CACHE.delete(SRCH_CACHE.keys().next().value); }
    }
    SRCH.data = { ...d, pending: false };
    SRCH.shown = [...SRCH.shown, ...d.results.map((r) => `${r.mode}:${r.id}`)].slice(-120);
    searchRender();
  } catch {
    if (!alive()) return;
    if (auto?.idle) { SRCH.idleSeq = null; SRCH.data = null; SRCH.at = null; searchRender(); return; }
    if (SRCH.data?.pending) SRCH.data = { ...SRCH.data, pending: false, source: "local", note: "Couldn't reach the server for more." };
    else if (!SRCH.data) toast("Couldn't ask just now.", 3000);
    searchRender();
  }
}

// ── Swipe to teach ──────────────────────────────────────────────────────────
// The local copies of the stores must follow, or the next whole-state save
// would put the old ones back.
function teachSync(mode, id, now) {
  for (const dir of ["up", "down"]) {
    const set = state.feedback[dir][mode];
    set.delete(id);
    if (now[dir]) set.add(id);
  }
  if (now.seen) state.seenSnooze[mode][id] = now.seen;
  else delete state.seenSnooze[mode][id];
  if (now.list !== undefined) {
    if (now.list) state.myList[mode].add(id); else state.myList[mode].delete(id);
    try { localStorage.setItem(`myList:${mode}`, JSON.stringify([...state.myList[mode]])); } catch {}
  }
}

async function openTeach() {
  const body = xDialog("Teach my taste", "x-teach");
  const T = DISC.teach = { items: [], i: 0, answered: 0, taught: 0, sinceRebuild: 0, language: "mixed", languages: [], note: "", shown: [], undo: [], chain: Promise.resolve(), body, busy: true, empty: false };
  xOnClose(() => teachDone(T));
  body.append(xEl("p", "x-note", "Loading…"));
  await teachLoad(T);
}

async function teachLoad(T) {
  T.busy = true;
  try {
    const lang = T.language === "mixed" ? "" : `&language=${encodeURIComponent(T.language)}`;
    const d = await xApi("GET", `/api/teach?exclude=${T.shown.slice(-300).join(",")}${lang}`);
    T.languages = d.languages || T.languages;
    T.note = d.note || "";
    T.items = d.items;
    T.i = 0;
    T.empty = !d.items.length;
    T.shown.push(...d.items.map((i) => `${i.mode}:${i.id}`));
  } catch {
    T.items = [];
    T.i = 0;
    T.empty = true;
  }
  T.busy = false;
  if (DISC.teach === T) teachRender(T);
}

function teachRender(T) {
  const { body } = T;
  // Rebuilt after every answer: keep the keyboard where it was.
  const held = body.contains(document.activeElement) ? document.activeElement.textContent : null;
  teachDraw(T);
  if (held != null) {
    const buttons = [...body.querySelectorAll("button:not(:disabled)")];
    (buttons.find((b) => b.textContent === held) || buttons[0])?.focus();
  }
}

function teachDraw(T) {
  const { body } = T;
  body.innerHTML = "";
  const it = T.items[T.i];
  const bar = xEl("div", "teach-bar");
  bar.append(
    xEl("span", "teach-count", it ? `${T.answered} answered · ${T.i + 1} of ${T.items.length}` : `${T.answered} answered`),
  );
  const undo = discButton("Undo", "act-ghost", () => teachUndo(T));
  undo.disabled = !T.undo.length;
  bar.append(undo, discButton("Done", "x-primary", () => xClose()));
  const meter = xEl("div", "teach-meter");
  const fill = xEl("i");
  fill.style.width = `${T.items.length ? Math.round((T.i / T.items.length) * 100) : 100}%`;
  meter.append(fill);
  body.append(bar, meter);
  if (T.languages.length > 1) {
    const chips = xEl("div", "teach-langs");
    for (const [code, name] of [["mixed", "Mixed"], ...T.languages.map((l) => [l.code, l.name])]) {
      const b = discButton(name, "act-ghost teach-chip" + (T.language === code ? " on" : ""), () => {
        if (T.busy || T.language === code) return;
        T.language = code;
        // Cards fetched but never answered may be asked again in another language.
        T.shown = T.undo.filter((st) => st.answered).map((st) => `${st.item.mode}:${st.item.id}`);
        teachLoad(T);
      });
      b.setAttribute("aria-pressed", T.language === code ? "true" : "false");
      chips.append(b);
    }
    body.append(chips);
  }
  if (T.note) body.append(xEl("p", "x-note", T.note));
  if (!it) {
    body.append(xEl("p", "x-note", T.empty ? "Nothing more to ask about right now." : "That's the set."));
    if (!T.empty) body.append(discButton("More titles", "act-ghost", () => { if (!T.busy) teachLoad(T); }));
    return;
  }
  const card = xEl("div", "teach-card");
  const info = xEl("div", "teach-info");
  info.append(
    xEl("div", "ask-meta", "Is this your kind of thing?"),
    xEl("div", "teach-name", it.name),
    xEl("div", "ask-meta", [discMeta(it), (it.genres || []).join(", ")].filter(Boolean).join(" · ")),
    xEl("p", "teach-plot", it.plot || ""),
  );
  card.append(discArt(it, "teach-poster"), info);
  // Drag the card left (no) or right (yes).
  let x0 = null;
  card.addEventListener("pointerdown", (e) => { x0 = e.clientX; card.setPointerCapture(e.pointerId); });
  card.addEventListener("pointermove", (e) => { if (x0 != null) card.style.transform = `translateX(${e.clientX - x0}px) rotate(${(e.clientX - x0) / 40}deg)`; });
  const release = (e) => {
    if (x0 == null) return;
    const dx = e.clientX - x0;
    x0 = null;
    card.style.transform = "";
    if (e.type === "pointerup" && Math.abs(dx) > 90) teachAnswer(T, dx > 0 ? "yes" : "no");
  };
  card.addEventListener("pointerup", release);
  card.addEventListener("pointercancel", release);
  const row = xEl("div", "teach-actions");
  row.append(
    discButton("Not for me", "act-ghost teach-no", () => teachAnswer(T, "no")),
    discButton("Seen it, no opinion", "act-ghost", () => teachAnswer(T, "seen")),
    discButton("Add to Watch Later", "act-ghost teach-watch", () => teachAnswer(T, "watch")),
    discButton("Never heard of it", "act-ghost", () => teachAnswer(T, "skip")),
    discButton("My kind of thing", "x-primary teach-yes", () => teachAnswer(T, "yes")),
  );
  body.append(card, row);
}

function teachAnswer(T, answer) {
  const it = T.items[T.i];
  if (!it) return;
  const step = { item: it, i: T.i, items: T.items, before: null, answered: !!answer, taught: !!answer && answer !== "skip" };
  T.undo.push(step);
  T.i++;
  if (answer) {
    T.answered++;
    if (step.taught) { T.taught++; T.sinceRebuild++; }
    T.chain = T.chain.then(async () => {
      try {
        const r = await xApi("POST", "/api/teach/answer", { mode: it.mode, id: it.id, answer });
        step.before = r.before;
        teachSync(it.mode, it.id, r.now);
        // Every 5th taught answer re-ranks while the screen is still open.
        if (step.taught && T.sinceRebuild >= 5) { T.sinceRebuild = 0; T.rebuilt = true; teachRebuild(); }
      } catch {
        step.answered = false;
        T.answered--;
        if (step.taught) { T.taught--; T.sinceRebuild--; }
        toast("Couldn't save that answer", 2500);
        if (DISC.teach === T) teachRender(T);
      }
    });
  }
  teachRender(T);
}

function teachUndo(T) {
  const step = T.undo.pop();
  if (!step) return;
  T.items = step.items;
  T.i = step.i;
  T.chain = T.chain.then(async () => {
    if (!step.answered) return;
    try {
      const r = await xApi("POST", "/api/teach/answer", { mode: step.item.mode, id: step.item.id, restore: step.before });
      T.answered--;
      if (step.taught) { T.taught--; T.sinceRebuild = Math.max(0, T.sinceRebuild - 1); }
      teachSync(step.item.mode, step.item.id, r.now);
    } catch { toast("Couldn't undo that", 2500); }
    if (DISC.teach === T) teachRender(T);
  });
  teachRender(T);
}

// Re-rank For You now, then reload the Home rails (For You, New for you, Weekly
// picks) so the change shows without a restart. One at a time; the server
// allows one per 20 s.
let teachRebuilding = null;
async function teachRebuild() {
  if (teachRebuilding) return teachRebuilding;
  teachRebuilding = (async () => {
    try {
      const r = await fetch("/api/refine/rebuild?teach=1", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (d.ok && d.built) {
        state.home.movie = null; state.home.series = null;
        if (state.view === "home" && (state.mode === "movie" || state.mode === "series")) { await fetchHomeRails(state.mode); refreshView(); }
        return true;
      }
      // Inside the server's 20 s guard (a re-rank just ran): once more when it is over.
      if (r.status === 429 || r.status === 409) {
        await new Promise((res) => setTimeout(res, 21000));
        const r2 = await fetch("/api/refine/rebuild?teach=1", { method: "POST" });
        const d2 = await r2.json().catch(() => ({}));
        if (d2.ok && d2.built) {
          state.home.movie = null; state.home.series = null;
          if (state.view === "home" && (state.mode === "movie" || state.mode === "series")) { await fetchHomeRails(state.mode); refreshView(); }
          return true;
        }
      }
    } catch {}
    return false;
  })().finally(() => { teachRebuilding = null; });
  return teachRebuilding;
}

async function teachDone(T) {
  if (DISC.teach === T) DISC.teach = null;
  await T.chain;
  if (!T.answered) return;
  refreshView();
  if (!T.taught) return;
  toast("Updating your picks…", 60000);
  // A rebuild still running from the 5th answer may not have seen the last ones: finish it, then rank once more.
  if (teachRebuilding) { await teachRebuilding; }
  const ok = T.sinceRebuild > 0 || !T.rebuilt ? await teachRebuild() : true;
  toast(ok ? "Your picks are updated" : "Saved. For You catches up overnight", 3000);
}

document.addEventListener("keydown", (e) => {
  const T = DISC.teach;
  if (!T || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  const k = e.key.toLowerCase();
  const act = k === "arrowright" || k === "y" ? "yes" : k === "arrowleft" || k === "n" ? "no" : k === "arrowup" || k === "s" ? "seen" : k === "arrowdown" ? "skip" : k === "w" ? "watch" : null;
  if (act) { e.preventDefault(); teachAnswer(T, act); }
  else if (k === "z" || k === "backspace" || k === "u") { e.preventDefault(); teachUndo(T); }
}, true);

// ── "Worth it?" on a title page ─────────────────────────────────────────────
const WORTH_LEVEL = { none: "None", mild: "Mild", moderate: "Moderate", strong: "Strong", unknown: "Not sure" };
let _worthSeq = 0;
let _worthKey = null;
// A title page is opening: drop the previous title's note at once.
function discoverWorthReset() {
  _worthSeq++;
  _worthKey = null;
  const btn = document.getElementById("series-worth-btn");
  const box = document.getElementById("series-worth");
  if (btn) btn.hidden = true;
  if (box) { box.hidden = true; box.innerHTML = ""; }
}
function discoverWorth(mode, item) {
  const btn = document.getElementById("series-worth-btn");
  const box = document.getElementById("series-worth");
  // The details can be applied twice; a note already asked for stays.
  if (!btn || !box || _worthKey === `${mode}:${item.id}`) return;
  discoverWorthReset();
  _worthKey = `${mode}:${item.id}`;
  const seq = _worthSeq;
  if (!["movie", "series", "disk"].includes(mode)) return;
  const url = `/api/worth/${mode}/${item.id}`;
  const alive = () => seq === _worthSeq;
  const show = (d) => {
    box.innerHTML = "";
    box.hidden = false;
    box.append(xEl("div", "worth-label", "Worth it? An AI take, and it can be wrong"));
    if (d.why) box.append(xEl("p", "worth-why", d.why));
    if (d.why_you) box.append(xEl("p", "worth-you", d.why_you));
    const h = d.heads_up;
    if (h) {
      box.append(xEl("div", "worth-sub", "Before watching with kids"));
      const row = xEl("div", "worth-levels");
      for (const [label, key] of [["Violence", "violence"], ["Language", "language"], ["Sex", "sex"]]) {
        const cell = xEl("span", `worth-level ${h[key]}`);
        cell.append(xEl("b", "", label), document.createTextNode(` ${WORTH_LEVEL[h[key]] || "Not sure"}`));
        row.append(cell);
      }
      box.append(row);
      if (h.themes) box.append(xEl("p", "worth-themes", `Themes: ${h.themes}`));
    }
  };
  const say = (text, spin) => {
    box.innerHTML = "";
    box.hidden = false;
    const p = xEl("div", "worth-wait");
    if (spin) p.append(xEl("span", "ask-spin"));
    p.append(xEl("span", "", text));
    box.append(p);
  };
  btn.onclick = async () => {
    btn.disabled = true;
    say("Thinking it over…", true);
    try {
      for (let i = 0; i < 40 && alive(); i++) {
        const d = await xApi("GET", url);
        if (!alive()) return;
        if (d.status === "ready") { show(d); btn.hidden = true; return; }
        if (d.status === "none") { box.hidden = true; btn.hidden = true; return; }
        if (d.status === "limited") { say("That's enough verdicts for today."); break; }
        if (d.status === "error") { say("Couldn't get a verdict. Try again later."); break; }
        await discSleep(1500);
        if (i === 39) say("Still thinking. Try again in a moment.");
      }
    } catch { if (alive()) say("Couldn't get a verdict. Try again later."); }
    if (alive()) btn.disabled = false;
  };
  xApi("GET", `${url}?peek=1`).then((d) => {
    if (!alive()) return;
    if (d.status === "ready") show(d);
    else if (d.status === "available") { btn.disabled = false; btn.hidden = false; }
  }).catch(() => {});
}

// ── Surprise trailer reel ───────────────────────────────────────────────────
// Cached trailer clips only: nothing here opens a stream until Play is chosen.
async function openReel() {
  closeReel();
  const opener = document.activeElement;
  if (el.video && !el.video.paused) el.video.pause();
  const back = xEl("div", "reel");
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.setAttribute("aria-label", "Surprise trailers");
  const video = document.createElement("video");
  video.playsInline = true;
  video.autoplay = true;
  const info = xEl("div", "reel-info");
  const name = xEl("div", "reel-name");
  const meta = xEl("div", "reel-meta");
  info.append(name, meta);
  const row = xEl("div", "reel-actions");
  const playBtn = discButton("Play", "x-primary", () => {
    const it = R.items[R.i];
    if (!it) return;
    closeReel();
    if (it.mode === "series") openSeries(discItem(it));
    else play("movie", discItem(it), it.name);
  });
  const listBtn = discButton("Add to list", "act-ghost", () => {
    const it = R.items[R.i];
    if (!it) return;
    toggleMyList(it.mode, it.id);
    reelListLabel(R);
  });
  const skip = discButton("Skip", "act-ghost", () => reelStep(R));
  const exit = discButton("Exit", "act-ghost", closeReel);
  row.append(playBtn, listBtn, skip, exit);
  back.append(video, info, row);
  document.body.append(back);
  const R = DISC.reel = { back, video, name, meta, playBtn, listBtn, skip, opener, items: [], i: -1, seen: [], loading: false, failed: 0 };
  video.onended = () => reelStep(R);
  video.onplaying = () => { R.failed = 0; };
  // A clip that will not play is skipped; three in a row means none will.
  video.onerror = () => {
    if (!video.getAttribute("src")) return;
    if (++R.failed < 3) reelStep(R);
    else name.textContent = "Couldn't play trailers here.";
  };
  name.textContent = "Picking trailers for you…";
  skip.focus();
  await reelMore(R);
}

function reelListLabel(R) {
  const it = R.items[R.i];
  R.listBtn.textContent = it && state.myList[it.mode].has(it.id) ? "On your list" : "Add to list";
}

async function reelMore(R) {
  R.loading = true;
  let d = null;
  try { d = await xApi("GET", `/api/reel?exclude=${R.seen.slice(-200).join(",")}`); } catch {}
  R.loading = false;
  if (DISC.reel !== R) return;
  if (!d || !d.items.length) {
    R.items = [];
    R.i = -1;
    R.video.removeAttribute("src");
    R.video.load();
    R.name.textContent = !d ? "Couldn't load trailers." : d.preparing ? "Trailers are being fetched. Try again in a few minutes." : "No more trailers right now.";
    R.meta.textContent = "";
    R.playBtn.hidden = R.listBtn.hidden = R.skip.hidden = true;
    return;
  }
  R.items = d.items;
  R.i = -1;
  R.seen.push(...d.items.map((x) => `${x.mode}:${x.id}`));
  reelStep(R);
}

function reelStep(R) {
  if (DISC.reel !== R || R.loading) return;
  R.i++;
  const it = R.items[R.i];
  if (!it) { reelMore(R); return; }
  R.name.textContent = it.title || it.name;
  R.meta.textContent = [discMeta(it), it.reason, `${R.i + 1} of ${R.items.length}`].filter(Boolean).join(" · ");
  reelListLabel(R);
  R.video.src = it.url;
  // A browser may refuse sound without a fresh click: play muted then.
  R.video.play().catch((err) => {
    // Skipping aborts the previous play(): only a refusal means "no sound".
    if (err?.name !== "NotAllowedError") return;
    R.video.muted = true;
    R.video.controls = true;
    R.video.play().catch(() => {});
  });
}

function closeReel() {
  const R = DISC.reel;
  if (!R) return;
  DISC.reel = null;
  R.video.removeAttribute("src");
  R.video.load();
  R.back.remove();
  if (R.opener?.isConnected) R.opener.focus();
}

document.addEventListener("keydown", (e) => {
  const R = DISC.reel;
  if (!R) return;
  // Browser shortcuts stay the browser's, and nothing behind the reel hears keys.
  if (e.metaKey || e.ctrlKey || e.altKey) { e.stopPropagation(); return; }
  const k = e.key.toLowerCase();
  if (e.repeat && k !== "tab") { e.preventDefault(); e.stopPropagation(); return; }
  if (k === "tab") {
    const buttons = [...R.back.querySelectorAll("button:not([hidden])")];
    const at = buttons.indexOf(document.activeElement);
    e.preventDefault();
    buttons[(at + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
  }
  else if (k === "escape") { e.preventDefault(); closeReel(); }
  else if (k === "arrowright" || k === "n") { e.preventDefault(); reelStep(R); }
  else if (k === "p") { e.preventDefault(); R.playBtn.click(); }
  else if (k === "l") { e.preventDefault(); R.listBtn.click(); }
  else if (k === " " && e.target === document.body) { e.preventDefault(); R.video.paused ? R.video.play() : R.video.pause(); }
  e.stopPropagation();
}, true);

// Back leaves the reel.
window.addEventListener("popstate", closeReel);

// The page may have opened on a search before this file ran.
if (state.view === "search-all") searchPanels();
