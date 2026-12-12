// Pure selection for the home "Continue Watching" and "Recently Watched"
// rails. "Continue" means unfinished: a saved position (progress p > 5; the
// server deletes progress at >= 95%), or - series only - an "up next"
// lastEpisode pointer (auto:true, written by advanceToNextEpisode).
// Everything else the profile has played (recents / lastPlayed / watched)
// goes to the history rail, newest first.

const MIN_POSITION_S = 30; // matches /api/progress (below this it deletes progress)
const AUTO_POINTER_TTL_MS = 45 * 24 * 3600 * 1000;

// Direct-play clients may post d=0, so the server never deletes progress at the
// end; treat p >= 95% of a known duration as finished here too.
const isFinishedPos = (p) => !!p && p.d > 0 && p.p >= 0.95 * p.d;
const hasPosition = (p) => !!p && Number.isFinite(p.p) && p.p >= MIN_POSITION_S && !isFinishedPos(p);

// A finished episode with no successor must not leave an up-next pointer behind.
function clearAutoPointer(le) {
  if (le && le.auto) le.auto = false;
  return le;
}

// The episode the pointer names was finished and there is no episode after it
// we could advance to (series over, or the series info is not cached): clients
// read `done` as "move on", never as "play this one again as new". `when` is
// bumped so a stale client snapshot of the old pointer loses the PUT merge.
function markPointerFinished(le, now = Date.now()) {
  if (!le || typeof le !== "object") return le;
  if (le.done) return le; // already finished: a straggling progress tick must not re-stamp it
  le.auto = false;
  le.done = true;
  le.when = now;
  return le;
}

// The profile started playing episode `epId` of a series: the pointer follows,
// whichever client wrote (or did not write) it. `meta` = {season, episode_num,
// title, container} when known. Replaying the pointer's own episode keeps an
// up-next flag; anything else clears it. `done` always clears.
function pointAtEpisode(lastEpisode, seriesId, epId, meta = {}, now = Date.now()) {
  const sid = String(seriesId);
  const cur = lastEpisode[sid] && typeof lastEpisode[sid] === "object" ? lastEpisode[sid] : null;
  const same = !!cur && String(cur.episode_id) === String(epId);
  const { done, ...rest } = same ? cur : (cur ? { cwRemovedAt: cur.cwRemovedAt, playedAt: cur.playedAt, series_name: cur.series_name } : {});
  const next = { ...rest, episode_id: String(epId), auto: same ? cur.auto === true : false, when: now };
  for (const k of ["season", "episode_num", "title", "container"]) {
    if (meta[k] != null) next[k] = meta[k]; else if (!same) delete next[k];
  }
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  lastEpisode[sid] = next;
  return next;
}

const autoPointerLive = (le, now = Date.now()) =>
  le?.auto === true && !(le.when && now - le.when > AUTO_POINTER_TTL_MS);

// progressById: Map<id, {p,d,t}>; recentIds: id[] (newest first);
// lpForMode: {id: ts} (household stamps: dates only, never membership);
// ownTimes: Map<id, ts> from the profile's own play log; watchedIds: id[];
// lastEpisode: {seriesId: {auto,when,...}}
// Returns { continueIds, historyIds } (ids ordered newest first). Only what
// THIS profile played is listed: the household lastPlayed store holds every
// member's plays, so it must not add titles.
function selectContinueAndHistory({ mode, progressById, recentIds = [], lpForMode = {},
  ownTimes = new Map(), watchedIds = [], lastEpisode = {} }) {
  const ts = (id) => {
    const p = progressById.get(id);
    if (p?.t) return p.t;
    if (ownTimes.get(id)) return ownTimes.get(id);
    const lp = lpForMode[String(id)];
    if (lp) return lp;
    const le = mode === "series" ? lastEpisode[String(id)] : null;
    return le?.when || 0;
  };
  const isContinue = (id) => {
    const now = Date.now();
    if (hasPosition(progressById.get(id))) return true;
    return mode === "series" && autoPointerLive(lastEpisode[String(id)], now);
  };
  const all = new Set([...progressById.keys(), ...recentIds, ...ownTimes.keys(), ...watchedIds]);
  // Stable newest-first: recents order breaks ties (earlier index = newer).
  const rank = new Map(recentIds.map((id, i) => [id, i]));
  const sorted = [...all].sort((a, b) => (ts(b) - ts(a)) || ((rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9)));
  const continueIds = [], historyIds = [];
  for (const id of sorted) (isContinue(id) ? continueIds : historyIds).push(id);
  return { continueIds, historyIds };
}

module.exports = { selectContinueAndHistory, hasPosition, clearAutoPointer, markPointerFinished, pointAtEpisode, autoPointerLive, MIN_POSITION_S };
