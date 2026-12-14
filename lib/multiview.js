// Two-match view (TV): two live channels at once on one device (docs/MULTIVIEW.md).
//
// A device plays each pane as an ordinary live stream. The admission map keeps one
// entry per owner key, so the second pane needs its own key: the client sends
// `X-Khouch-Pane: 2` on every request of that pane and the owner key gets a "#p2"
// suffix. Pure helpers; server.js feeds them the admission map.

const PANE_SUFFIX_RE = /#p\d$/;

// Pane number from the request header (1 = no/unknown header).
function paneOf(headerValue) {
  const n = parseInt(Array.isArray(headerValue) ? headerValue[0] : headerValue, 10);
  return n === 2 ? 2 : 1;
}

function ownerWithPane(baseOwner, pane) {
  return pane === 2 ? `${baseOwner}#p2` : baseOwner;
}

function baseOf(owner) {
  return typeof owner === "string" ? owner.replace(PANE_SUFFIX_RE, "") : owner;
}

function isPaneOwner(owner) {
  return typeof owner === "string" && PANE_SUFFIX_RE.test(owner);
}

// The other pane of the same device never counts as someone to displace.
function sameDevice(a, b) {
  return baseOf(a) === baseOf(b);
}

// Who gives up a slot for `requester` when the cap is reached. Never a tile preview or an
// already displaced entry; never the requester's own other pane when anyone else holds a
// slot; a background transfer (download, recording) goes before a person; then the oldest.
// Returns the owner key, or null when nothing is eligible.
function pickVictim(streams, { requester, accountKey, isBackground = () => false }) {
  const pool = [];
  for (const [k, v] of streams) {
    if (v.accountKey !== accountKey || v.displaced || v.preview) continue;
    pool.push([k, v]);
  }
  const others = pool.filter(([k]) => !sameDevice(k, requester));
  const from = others.length ? others : pool;
  if (!from.length) return null;
  const bg = from.filter(([k]) => isBackground(k));
  const set = bg.length ? bg : from;
  let oldest = set[0];
  for (const e of set) if (e[1].since < oldest[1].since) oldest = e;
  return oldest[0];
}

// May this device open its second pane now? `callerOwner` / `callerIp` identify the
// asking device (its API calls carry a cookie, its players an "ip:" key, so the
// device's own entries match by either). Holders are other viewers whose stream was
// fetched within freshMs; a viewer counts, a preview or a background transfer does not
// (a viewer displaces them). Returns { ok } or { ok:false, reason: "cap_one"|"full", cap, holders }.
function checkSecondPane(streams, { accountKey, cap, callerOwner, callerIp, now, freshMs, isBackground = () => false }) {
  if (!(cap >= 2)) return { ok: false, reason: "cap_one", cap, holders: [] };
  const holders = [];
  for (const [k, v] of streams) {
    if (v.accountKey !== accountKey || v.displaced || v.preview || isBackground(k)) continue;
    if (now - v.lastSeen >= freshMs) continue;
    if (sameDevice(k, callerOwner)) continue;
    if (callerIp && k.startsWith(`ip:${callerIp}:`)) continue;
    holders.push({ owner: k, mode: v.mode, id: String(v.id), sinceMs: now - v.since });
  }
  // Both panes are ours; each other holder takes one of the cap.
  if (holders.length + 2 <= cap) return { ok: true, cap, holders };
  return { ok: false, reason: "full", cap, holders };
}

// The viewer chose to take a pane back: drop the "displaced" tag on this device's own entry for
// that pane (a displaced owner is refused until the tag is reaped, ~60 s). The next media request
// then admits normally and the usual cap rule displaces whoever is oldest. Entries are matched by
// the device's IP (its API calls carry a cookie, its players an "ip:" key). Returns how many.
function clearOwnDisplaced(streams, { callerIp, pane, accountKey }) {
  if (!callerIp) return 0;
  let n = 0;
  for (const [k, v] of [...streams]) {
    if (!v.displaced || v.accountKey !== accountKey || !k.startsWith(`ip:${callerIp}:`)) continue;
    if (paneOfOwner(k) !== pane) continue;
    streams.delete(k);
    n++;
  }
  return n;
}

// A pane that stopped fetching (the viewer left, the TV crashed) must not hold a slot against the
// device's own other pane: before an admission, drop the requester's sibling entries that have not
// been fetched for staleMs. Returns how many.
function dropStaleSiblings(streams, owner, now, staleMs) {
  let n = 0;
  for (const [k, v] of [...streams]) {
    if (k === owner || !sameDevice(k, owner) || now - v.lastSeen < staleMs) continue;
    for (const kill of v.killers || []) { try { kill("stale-sibling"); } catch {} }
    streams.delete(k);
    n++;
  }
  return n;
}

// The viewer left multi-view: drop this device's own entries for the channels it had open (both panes),
// so neither holds a slot until the idle reaper. Matched by the device's IP (see clearOwnDisplaced).
function releaseOwn(streams, { callerIp, mode, id, accountKey }) {
  if (!callerIp) return 0;
  let n = 0;
  for (const [k, v] of [...streams]) {
    if (v.accountKey !== accountKey || v.mode !== mode || String(v.id) !== String(id) || !k.startsWith(`ip:${callerIp}:`)) continue;
    for (const kill of v.killers || []) { try { kill("release"); } catch {} }
    streams.delete(k);
    n++;
  }
  return n;
}

function paneOfOwner(owner) {
  return isPaneOwner(owner) ? 2 : 1;
}

module.exports = { dropStaleSiblings, releaseOwn, clearOwnDisplaced, paneOfOwner, paneOf, ownerWithPane, baseOf, isPaneOwner, sameDevice, pickVictim, checkSecondPane };
