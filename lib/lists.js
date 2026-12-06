"use strict";
// Named watchlists + play queue (docs/LISTS.md). Pure logic: storage, tiles and
// kid gating live in server.js.
//
//   list  = { id, name, home, at, items: [{ mode, id, at }] }   (newest first)
//   queue = [{ qid, mode, id, season?, episode?, at }]           (play order)
//
// A queue entry is a movie / disk title, a series (continue where the profile
// left off) or one episode (season + episode numbers, both set).

const MAX_LISTS = 30;
const MAX_ITEMS = 500;
const MAX_QUEUE = 100;
const NAME_MAX = 40;
const MODES = ["movie", "series", "disk"];
const RESERVED = new Set(["watch later", "favorites", "favourites", "shared", "household"]);

const cleanName = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const validMode = (m) => MODES.includes(m);
const validId = (v) => Number.isInteger(Number(v)) && Number(v) > 0 && Number(v) < 1e17;
const key = (e) => `${e.mode}:${e.id}`;

function newId(taken, rand = () => Math.random().toString(36).slice(2, 8)) {
  let id;
  do { id = rand(); } while (!id || id.length < 3 || taken.has(id) || id === "shared" || id === "order" || id === "for");
  return id;
}

function normalizeItems(v) {
  const out = [], seen = new Set();
  for (const e of Array.isArray(v) ? v : []) {
    if (!e || !validMode(e.mode) || !validId(e.id)) continue;
    const it = { mode: e.mode, id: Number(e.id), at: Number(e.at) || 0 };
    if (seen.has(key(it))) continue;
    seen.add(key(it));
    out.push(it);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

function normalizeLists(v) {
  const out = [], ids = new Set(), names = [];
  for (const l of Array.isArray(v) ? v : []) {
    if (!l || typeof l !== "object") continue;
    const name = cleanName(l.name);
    const id = /^[a-z0-9]{3,12}$/.test(String(l.id)) ? String(l.id) : null;
    if (!name || !id || ids.has(id) || names.some((n) => sameName(n, name))) continue;
    ids.add(id); names.push(name);
    out.push({ id, name, home: !!l.home, at: Number(l.at) || 0, items: normalizeItems(l.items) });
    if (out.length >= MAX_LISTS) break;
  }
  return out;
}

// -> { lists, list } | { error }
function createList(lists, name, now = Date.now(), rand) {
  const n = cleanName(name);
  if (!n) return { error: "name required" };
  if (RESERVED.has(n.toLowerCase())) return { error: "name taken" };
  if (lists.some((l) => sameName(l.name, n))) return { error: "name taken" };
  if (lists.length >= MAX_LISTS) return { error: "too many lists" };
  const list = { id: newId(new Set(lists.map((l) => l.id)), rand), name: n, home: false, at: now, items: [] };
  return { lists: [...lists, list], list };
}

// patch = { name?, home? } -> { lists, list } | { error }
function updateList(lists, id, patch) {
  const at = lists.findIndex((l) => l.id === id);
  if (at < 0) return { error: "not found" };
  const next = { ...lists[at] };
  if (patch.name !== undefined) {
    const n = cleanName(patch.name);
    if (!n) return { error: "name required" };
    if (RESERVED.has(n.toLowerCase()) || lists.some((l, i) => i !== at && sameName(l.name, n))) return { error: "name taken" };
    next.name = n;
  }
  if (patch.home !== undefined) next.home = !!patch.home;
  const out = lists.slice();
  out[at] = next;
  return { lists: out, list: next };
}

const deleteList = (lists, id) => lists.filter((l) => l.id !== id);

// ids = the new order; lists not named keep their relative order after the named ones.
function reorderLists(lists, ids) {
  const byId = new Map(lists.map((l) => [l.id, l]));
  const named = [...new Set(Array.isArray(ids) ? ids : [])].filter((i) => byId.has(i)).map((i) => byId.get(i));
  const named2 = new Set(named.map((l) => l.id));
  return [...named, ...lists.filter((l) => !named2.has(l.id))];
}

// -> { items, added } | { error }. New titles go first.
function addItem(items, mode, id, now = Date.now()) {
  if (!validMode(mode) || !validId(id)) return { error: "bad item" };
  const it = { mode, id: Number(id), at: now };
  if (items.some((x) => key(x) === key(it))) return { items, added: false };
  if (items.length >= MAX_ITEMS) return { error: "list full" };
  return { items: [it, ...items], added: true };
}

const removeItem = (items, mode, id) => items.filter((x) => !(x.mode === mode && x.id === Number(id)));

// keys = ["movie:1", ...] in the new order; unnamed items stay after them.
function reorderItems(items, keys) {
  const byKey = new Map(items.map((x) => [key(x), x]));
  const named = [...new Set(Array.isArray(keys) ? keys : [])].filter((k) => byKey.has(k)).map((k) => byKey.get(k));
  const named2 = new Set(named.map(key));
  return [...named, ...items.filter((x) => !named2.has(key(x)))];
}

function validEntry(b) {
  const e = b || {};
  if (!validMode(e.mode) || !validId(e.id)) return { error: "bad item" };
  const out = { mode: e.mode, id: Number(e.id) };
  const hasS = e.season != null, hasE = e.episode != null;
  if (hasS !== hasE) return { error: "season and episode go together" };
  if (hasS) {
    if (e.mode === "movie") return { error: "bad item" };
    const s = Number(e.season), n = Number(e.episode);
    if (!Number.isInteger(s) || !Number.isInteger(n) || s < 0 || n < 0 || s > 999 || n > 9999) return { error: "bad episode" };
    out.season = s; out.episode = n;
  }
  return out;
}

function normalizeQueue(v) {
  const out = [], qids = new Set();
  for (const e of Array.isArray(v) ? v : []) {
    const ok = validEntry(e);
    if (ok.error || !/^[a-z0-9]{3,12}$/.test(String(e.qid)) || qids.has(e.qid)) continue;
    qids.add(e.qid);
    out.push({ qid: e.qid, ...ok, at: Number(e.at) || 0 });
    if (out.length >= MAX_QUEUE) break;
  }
  return out;
}

// position "next" = front, "end" = back. The same title/episode already queued moves.
// -> { queue, entry } | { error }
function enqueue(queue, v, position = "end", now = Date.now(), rand) {
  const ok = validEntry(v);
  if (ok.error) return ok;
  const same = (q) => q.mode === ok.mode && q.id === ok.id && (q.season ?? null) === (ok.season ?? null) && (q.episode ?? null) === (ok.episode ?? null);
  const rest = queue.filter((q) => !same(q));
  if (rest.length >= MAX_QUEUE) return { error: "queue full" };
  const entry = { qid: newId(new Set(queue.map((q) => q.qid)), rand), ...ok, at: now };
  return { queue: position === "next" ? [entry, ...rest] : [...rest, entry], entry };
}

const dequeue = (queue, qid) => queue.filter((q) => q.qid !== qid);

function reorderQueue(queue, qids) {
  const byId = new Map(queue.map((q) => [q.qid, q]));
  const named = [...new Set(Array.isArray(qids) ? qids : [])].filter((i) => byId.has(i)).map((i) => byId.get(i));
  const named2 = new Set(named.map((q) => q.qid));
  return [...named, ...queue.filter((q) => !named2.has(q.qid))];
}

// The first entry `ok(entry)` accepts. Entries before it are dropped (no longer
// watchable for this profile); the accepted one is taken off. { queue, entry|null }
function advance(queue, ok) {
  for (let i = 0; i < queue.length; i++) {
    if (ok(queue[i])) return { queue: queue.slice(i + 1), entry: queue[i] };
  }
  return { queue: [], entry: null };
}

// Household shared list: { items } per account.
const normalizeShared = (v) => ({ items: normalizeItems(v?.items) });

module.exports = {
  MAX_LISTS, MAX_ITEMS, MAX_QUEUE, NAME_MAX, MODES, key,
  normalizeLists, createList, updateList, deleteList, reorderLists,
  addItem, removeItem, reorderItems, normalizeItems,
  validEntry, normalizeQueue, enqueue, dequeue, reorderQueue, advance, normalizeShared,
};
