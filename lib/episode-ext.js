"use strict";
// Container extension of one episode, from a panel get_series_info payload.
// The panel serves an episode only at its real extension (.mkv at .mp4 is a 404).
function episodeExtFromInfo(info, id) {
  const want = String(id);
  for (const eps of Object.values(info?.episodes || {})) {
    if (!Array.isArray(eps)) continue;
    for (const e of eps) {
      if (String(e?.id) !== want) continue;
      const x = String(e.container_extension || "").toLowerCase();
      return /^[a-z0-9]{1,5}$/.test(x) ? x : null;
    }
  }
  return null;
}
module.exports = { episodeExtFromInfo };
