// Pure logic for named lists + the play queue (lib/lists.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../lib/lists");

const seq = () => { let n = 0; return () => `id${++n}x`; };

test("createList validates and dedupes names", () => {
  const rand = seq();
  let r = L.createList([], "  Movie   night ", 1, rand);
  assert.equal(r.list.name, "Movie night");
  assert.equal(r.list.home, false);
  assert.equal(L.createList(r.lists, "movie NIGHT", 2, rand).error, "name taken");
  assert.equal(L.createList(r.lists, "Watch Later", 2, rand).error, "name taken");
  assert.equal(L.createList(r.lists, "Favorites", 2, rand).error, "name taken");
  assert.equal(L.createList(r.lists, "   ", 2, rand).error, "name required");
  assert.equal(L.createList(r.lists, "x".repeat(100), 2, rand).list.name.length, L.NAME_MAX);
  let lists = [];
  for (let i = 0; i < L.MAX_LISTS; i++) lists = L.createList(lists, `L${i}`, 1, rand).lists;
  assert.equal(L.createList(lists, "one more", 1, rand).error, "too many lists");
});

test("updateList renames, toggles home, refuses clashes", () => {
  const rand = seq();
  let { lists } = L.createList([], "A", 1, rand);
  lists = L.createList(lists, "B", 1, rand).lists;
  const [a, b] = lists;
  assert.equal(L.updateList(lists, a.id, { name: "b" }).error, "name taken");
  assert.equal(L.updateList(lists, a.id, { name: "a" }).list.name, "a", "same list may change case");
  assert.equal(L.updateList(lists, "nope", { name: "z" }).error, "not found");
  const r = L.updateList(lists, b.id, { home: true, name: "Kids weekend" });
  assert.equal(r.list.home, true);
  assert.equal(r.lists[1].name, "Kids weekend");
  assert.equal(lists[1].name, "B", "input not mutated");
});

test("items: newest first, dedupe, remove, reorder keeps strays after", () => {
  let items = [];
  items = L.addItem(items, "movie", 1, 10).items;
  items = L.addItem(items, "series", 2, 11).items;
  assert.equal(L.addItem(items, "movie", 1, 12).added, false);
  items = L.addItem(items, "disk", 3, 13).items;
  assert.deepEqual(items.map(L.key), ["disk:3", "series:2", "movie:1"]);
  assert.equal(L.addItem(items, "live", 5).error, "bad item");
  assert.equal(L.addItem(items, "movie", "x").error, "bad item");
  assert.deepEqual(L.removeItem(items, "series", "2").map(L.key), ["disk:3", "movie:1"]);
  assert.deepEqual(L.reorderItems(items, ["movie:1", "nope:9", "disk:3"]).map(L.key), ["movie:1", "disk:3", "series:2"]);
  const full = Array.from({ length: L.MAX_ITEMS }, (_, i) => ({ mode: "movie", id: i + 1, at: 0 }));
  assert.equal(L.addItem(full, "movie", 99999).error, "list full");
});

test("reorderLists", () => {
  const lists = ["a1x", "b2x", "c3x"].map((id) => ({ id, name: id, items: [] }));
  assert.deepEqual(L.reorderLists(lists, ["c3x", "a1x", "zzz"]).map((l) => l.id), ["c3x", "a1x", "b2x"]);
});

test("normalizeLists drops junk, duplicate ids and names", () => {
  const out = L.normalizeLists([
    { id: "abc", name: "One", home: 1, items: [{ mode: "movie", id: 5, at: 3 }, { mode: "live", id: 6 }, { mode: "movie", id: 5 }] },
    { id: "abc", name: "Dup id" },
    { id: "def", name: "one" },
    { id: "!!", name: "Bad id" },
    { id: "ghi", name: "" },
    null,
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].home, true);
  assert.deepEqual(out[0].items, [{ mode: "movie", id: 5, at: 3 }]);
  assert.deepEqual(L.normalizeLists("x"), []);
});

test("validEntry", () => {
  assert.deepEqual(L.validEntry({ mode: "series", id: "7", season: 2, episode: 3 }), { mode: "series", id: 7, season: 2, episode: 3 });
  assert.deepEqual(L.validEntry({ mode: "movie", id: 7 }), { mode: "movie", id: 7 });
  assert.equal(L.validEntry({ mode: "movie", id: 7, season: 1, episode: 1 }).error, "bad item");
  assert.equal(L.validEntry({ mode: "series", id: 7, season: 1 }).error, "season and episode go together");
  assert.equal(L.validEntry({ mode: "series", id: 7, season: -1, episode: 1 }).error, "bad episode");
  assert.equal(L.validEntry({ mode: "live", id: 7 }).error, "bad item");
});

test("queue: next goes first, end goes last, repeats move, cap", () => {
  const rand = seq();
  let q = [];
  q = L.enqueue(q, { mode: "movie", id: 1 }, "end", 1, rand).queue;
  q = L.enqueue(q, { mode: "movie", id: 2 }, "end", 2, rand).queue;
  q = L.enqueue(q, { mode: "movie", id: 3 }, "next", 3, rand).queue;
  assert.deepEqual(q.map((e) => e.id), [3, 1, 2]);
  q = L.enqueue(q, { mode: "movie", id: 2 }, "next", 4, rand).queue;
  assert.deepEqual(q.map((e) => e.id), [2, 3, 1], "re-adding moves, never duplicates");
  q = L.enqueue(q, { mode: "series", id: 9, season: 1, episode: 2 }, "end", 5, rand).queue;
  q = L.enqueue(q, { mode: "series", id: 9, season: 1, episode: 3 }, "end", 6, rand).queue;
  assert.equal(q.length, 5, "two episodes of one series are separate entries");
  const first = q[0].qid;
  assert.deepEqual(L.dequeue(q, first).map((e) => e.id).slice(0, 2), [3, 1]);
  assert.deepEqual(L.reorderQueue(q, [q[4].qid]).map((e) => e.qid)[0], q[4].qid);
  let full = [];
  for (let i = 1; i <= L.MAX_QUEUE; i++) full = L.enqueue(full, { mode: "movie", id: i }, "end", 1, rand).queue;
  assert.equal(L.enqueue(full, { mode: "movie", id: 9999 }, "end", 1, rand).error, "queue full");
  assert.equal(L.enqueue(full, { mode: "movie", id: 5 }, "next", 1, rand).queue.length, L.MAX_QUEUE, "moving a queued title never overflows");
});

test("advance skips entries the profile may not see", () => {
  const q = [1, 2, 3, 4].map((id) => ({ qid: `q${id}x`, mode: "movie", id }));
  const r = L.advance(q, (e) => e.id >= 3);
  assert.equal(r.entry.id, 3);
  assert.deepEqual(r.queue.map((e) => e.id), [4]);
  assert.deepEqual(L.advance(q, () => false), { queue: [], entry: null });
  assert.deepEqual(L.advance([], () => true), { queue: [], entry: null });
});

test("normalizeQueue / normalizeShared", () => {
  const q = L.normalizeQueue([{ qid: "abc", mode: "movie", id: 1 }, { qid: "abc", mode: "movie", id: 2 }, { qid: "!", mode: "movie", id: 3 }, { qid: "def", mode: "x", id: 4 }]);
  assert.deepEqual(q.map((e) => e.id), [1]);
  assert.deepEqual(L.normalizeShared(null), { items: [] });
  assert.equal(L.normalizeShared({ items: [{ mode: "movie", id: 1 }, { mode: "bad", id: 2 }] }).items.length, 1);
});
