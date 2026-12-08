// Ask Khouch, Swipe to teach, "Worth it?" and the Surprise trailer reel
// (docs/DISCOVER.md). Loaded after extras.js: uses xDialog / xEl / xApi /
// xChip from there and state, el, toast, play, openMovie, openSeries,
// toggleMyList, fetchHomeRails, refreshView from app.js.
"use strict";

const DISC = {
  ask: { turns: [], data: null, shown: [], seq: 0 },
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

// ── Ask Khouch ──────────────────────────────────────────────────────────────
async function openAsk() {
  const body = xDialog("Ask Khouch", "x-ask");
  const A = DISC.ask;
  const log = xEl("div", "ask-turns");
  const status = xEl("div", "ask-status");
  status.setAttribute("aria-live", "polite");
  const results = xEl("div", "ask-results");
  const chips = xEl("div", "x-chips ask-chips");
  const form = xEl("form", "ask-form");
  const input = xEl("input", "ask-input");
  input.type = "text";
  input.maxLength = 200;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "What do you want to watch?");
  const go = xEl("button", "x-primary", "Ask");
  go.type = "submit";
  form.append(input);
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Speech) {
    const mic = discButton("Speak", "act-ghost ask-mic", () => {
      const rec = new Speech();
      rec.lang = navigator.language || "en-US";
      rec.onresult = (e) => { input.value = e.results[0][0].transcript; send(input.value); };
      rec.onerror = () => toast("Couldn't hear that", 2500);
      rec.onend = () => { mic.textContent = "Speak"; };
      mic.textContent = "Listening…";
      try { rec.start(); } catch { mic.textContent = "Speak"; }
    });
    form.append(mic);
  }
  form.append(go);
  const more = xEl("div", "ask-more");
  more.append(
    discButton("Teach my taste", "act-ghost", () => openTeach()),
    discButton("Surprise trailers", "act-ghost", () => { xClose(); openReel(); }),
  );
  body.append(form, log, status, chips, results, more);

  let examples = [];
  const render = () => {
    input.placeholder = A.turns.length ? "Refine it: more recent, in Hindi…" : "What are you in the mood for?";
    log.innerHTML = "";
    if (A.turns.length) {
      for (const t of A.turns) log.append(xEl("span", "ask-turn", t));
      log.append(discButton("Start over", "ask-reset", () => { A.turns = []; A.data = null; A.shown = []; A.seq++; render(); input.focus(); }));
    }
    const d = A.data;
    status.innerHTML = "";
    if (d) {
      if (d.pending) status.append(xEl("span", "ask-spin"), xEl("span", "", "Quick matches so far. Looking closer…"));
      else status.append(xEl("span", "", [d.source === "ai" ? "AI picks" : "Quick matches", d.understood].filter(Boolean).join(": ")));
      if (d.note) status.append(xEl("span", "ask-note", d.note));
    }
    chips.innerHTML = "";
    for (const s of d ? d.suggestions || [] : examples) chips.append(xChip(s, false, () => send(s)));
    results.innerHTML = "";
    for (const it of d?.results || []) {
      const card = discButton("", "ask-card", () => discOpen(it));
      card.dataset.key = `${it.mode}:${it.id}`;
      const info = xEl("div", "ask-info");
      info.append(xEl("div", "ask-name", it.name), xEl("div", "ask-meta", discMeta(it)), xEl("div", "ask-reason", it.reason));
      card.append(discArt(it, "ask-poster"), info);
      results.append(card);
    }
    if (d && !d.pending && !(d.results || []).length) results.append(xEl("p", "x-note", "Nothing in the library fits all of that. Try loosening it."));
  };

  async function send(text) {
    const t = String(text || "").trim();
    if (!t) return;
    input.focus(); // the chip that was pressed is about to be rebuilt
    const seq = ++A.seq;
    A.turns = [...A.turns, t].slice(-6);
    input.value = "";
    A.data = { pending: true, results: A.data?.results || [], suggestions: [] };
    render();
    const alive = () => seq === A.seq;
    try {
      let d = await xApi("POST", "/api/ask", { turns: A.turns, shown: A.shown });
      if (!alive()) return;
      A.data = d;
      render();
      const id = d.ask_id;
      for (let i = 0; d.pending && id && i < 45; i++) {
        await discSleep(1200);
        if (!alive() || !results.isConnected) break;
        const next = await xApi("GET", `/api/ask/${id}`);
        if (!next.pending) { d = next; break; }
      }
      if (!alive()) return;
      A.data = { ...d, pending: false };
      A.shown = [...A.shown, ...A.data.results.map((r) => `${r.mode}:${r.id}`)].slice(-120);
      render();
    } catch {
      if (!alive()) return;
      if (A.data?.pending) A.data = { ...A.data, pending: false, source: "local", note: "Couldn't reach the server for more." };
      render();
    }
  }
  form.onsubmit = (e) => { e.preventDefault(); send(input.value); };
  // Reopened while an answer was on its way: show what we had.
  if (A.data?.pending) A.data = { ...A.data, pending: false, source: "local" };
  render();
  input.focus();
  try {
    const home = await xApi("GET", "/api/ask");
    if (!home.available) {
      A.data = null;
      chips.innerHTML = "";
      status.textContent = "Ask Khouch isn't available for this account.";
      form.hidden = true;
      return;
    }
    examples = home.examples;
    if (!A.data) render();
  } catch {
    status.textContent = "Couldn't load. Try again in a moment.";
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
}

async function openTeach() {
  const body = xDialog("Teach my taste", "x-teach");
  const T = DISC.teach = { items: [], i: 0, answered: 0, shown: [], undo: [], chain: Promise.resolve(), body, busy: true, empty: false };
  xOnClose(() => teachDone(T));
  body.append(xEl("p", "x-note", "Loading…"));
  await teachLoad(T);
}

async function teachLoad(T) {
  T.busy = true;
  try {
    const d = await xApi("GET", `/api/teach?exclude=${T.shown.slice(-300).join(",")}`);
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
  if (!it) {
    body.append(xEl("p", "x-note", T.empty ? "Nothing more to ask about right now." : "That's the set."));
    if (!T.empty) body.append(discButton("More titles", "act-ghost", () => { if (!T.busy) teachLoad(T); }));
    return;
  }
  const card = xEl("div", "teach-card");
  const info = xEl("div", "teach-info");
  info.append(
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
    discButton("No", "act-ghost teach-no", () => teachAnswer(T, "no")),
    discButton("Seen it", "act-ghost", () => teachAnswer(T, "seen")),
    discButton("Don't know it", "act-ghost", () => teachAnswer(T, null)),
    discButton("Yes", "x-primary teach-yes", () => teachAnswer(T, "yes")),
  );
  body.append(card, row);
}

function teachAnswer(T, answer) {
  const it = T.items[T.i];
  if (!it) return;
  const step = { item: it, i: T.i, items: T.items, before: null, answered: !!answer };
  T.undo.push(step);
  T.i++;
  if (answer) {
    T.answered++;
    T.chain = T.chain.then(async () => {
      try {
        const r = await xApi("POST", "/api/teach/answer", { mode: it.mode, id: it.id, answer });
        step.before = r.before;
        teachSync(it.mode, it.id, r.now);
      } catch {
        step.answered = false;
        T.answered--;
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
      teachSync(step.item.mode, step.item.id, r.now);
    } catch { toast("Couldn't undo that", 2500); }
    if (DISC.teach === T) teachRender(T);
  });
  teachRender(T);
}

async function teachDone(T) {
  if (DISC.teach === T) DISC.teach = null;
  await T.chain;
  if (!T.answered) return;
  refreshView();
  // A re-rank is two model calls: not worth it for one or two answers.
  if (T.answered < 3) { toast("Saved. For You catches up overnight"); return; }
  try {
    const r = await fetch("/api/refine/rebuild", { method: "POST" });
    const d = await r.json().catch(() => ({}));
    if (d.ok && d.built) {
      state.home.movie = null; state.home.series = null;
      if (state.view === "home" && (state.mode === "movie" || state.mode === "series")) { await fetchHomeRails(state.mode); refreshView(); }
      toast("Recommendations updated");
      return;
    }
  } catch {}
  toast("Saved. For You catches up overnight");
}

document.addEventListener("keydown", (e) => {
  const T = DISC.teach;
  if (!T || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  const k = e.key.toLowerCase();
  const act = k === "arrowright" || k === "y" ? "yes" : k === "arrowleft" || k === "n" ? "no" : k === "arrowup" || k === "s" ? "seen" : k === "arrowdown" ? "skip" : null;
  if (act) { e.preventDefault(); teachAnswer(T, act === "skip" ? null : act); }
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

{
  const askBtn = document.getElementById("ask-btn");
  if (askBtn) askBtn.onclick = () => openAsk();
}
