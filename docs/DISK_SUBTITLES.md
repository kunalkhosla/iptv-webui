# Subtitles for Disk titles (and the shared subtitle pipeline)

Disk (Save-to-Disk / drive library) files rarely carry embedded text tracks, so
the apps offer the same OpenSubtitles list the panel titles get
(`lib/subtitles.js`, free account ~20 downloads/day).

## Routes

`GET /api/subtitles/disk/:id` -> `[{lang, label, url, cached}]` and
`GET /api/subtitles/disk/:id/:lang(en|hi).vtt` (`:id` up to 17 digits).

`:id` is one of:

- a movie file id;
- an episode file id: the series tile, season and episode come from the Disk
  index and the file name (`Show S05E01 - ...`), nothing else to send;
- a series-group tile id plus `?season=&episode=` (must exist in the group).

The TMDB id comes from the same match the tile uses (`ensureTmdbForItem`,
group tile forced to TV, so overrides apply). The VTT cache is keyed by TMDB id
(`tmdbmovie_<id>_<lang>.vtt`, `tmdbseries_<id>_s<S>e<E>_<lang>.vtt`), not the
sha1-derived Disk id, so a rescan or a second tenant never refetches.

`GET /api/stream/disk/:id.:ext` also returns `subtitles` (cache-only, no TMDB or
OpenSubtitles call) next to the probed `subtitleTracks`/`subtitleUrls`.

## Quota

Fetch is on demand only: the list call spends no OpenSubtitles quota; a download
happens when a viewer picks a language and the VTT is requested. Hits are cached
on disk, "none found" is cached 7 days (the language then drops out of the list),
failures back off, and the daily reserve is kept (see `lib/subtitles.js`). There
is no prefetch, so a whole series costs one download per episode actually
watched with subtitles on.

## Kids

Disk routes run `kidPlayAllowed` (the same PIN-profile check as playback), so a
kid profile cannot list or fetch subtitles for a title it could not play.

## Web

The Disk player's Audio/Subtitles menu lists server subtitles as "<language> -
online"; a 404 toasts "No subtitles found" and removes the entry.

## Choosing and cleaning the file (all titles, not just Disk)

- **Candidates**: the OpenSubtitles search (free) is cached per title + language
  (`<name>.cands.json`, 7 days). Ranking: hearing-impaired last (SDH only when
  nothing else), year match, a `DUBBED` release for a dubbed listing (the
  listing's audio language differs from the TMDB original language) and not for
  original audio, machine translation penalised, fps match when known, then
  download count.
- **Sanitizer** (`sanitizeVtt`, before anything is cached): sorts by start, drops
  ad/credit cues (OpenSubtitles/YIFY/"Subtitles by"/URLs/`-= ... =-`/"Credits")
  in the first/last 90 s, drops consecutive duplicates, merges cues that start
  together (max 4 lines), trims overlaps, caps absurd durations (8 s, or
  text length / 12), gives sub-0.4 s cues a readable minimum. It vetoes the file
  (next candidate, up to 3 downloads per request) when the last cue runs past
  the runtime (x1.15 + 90 s), ends before half of it, has under 5 cues with a
  known runtime, or most cues were garbage. Runtime is known for Disk files and
  panel movies.
- **Old cached files** are re-sanitized locally once (marker `<name>.san`), no
  network. `<name>.pick.json` records the chosen release and rejected ids.
- **Try another subtitle**: `POST /api/subtitles/:mode/:id/:lang/next` (same
  query as the list route) downloads the next-ranked candidate (one quota unit,
  never automatic), replaces the cached file only when it passes the sanitizer,
  remembers the previous pick as rejected. `{ok, remaining}`, `{ok:false,
  exhausted:true}` or `{ok:false, error}` (409). Clients then re-fetch the `.vtt`
  (served `no-store`).
