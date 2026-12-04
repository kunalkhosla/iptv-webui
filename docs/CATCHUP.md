# Rewind live TV (catch-up)

Offered only on live channels whose index item has `tv_archive > 0`
(`tv_archive_duration` = days kept; 1 when absent). Other channels show no
rewind control anywhere.

**Real-provider behaviour is unverified**: built and tested against a fake panel
that emulates the timeshift URL. In particular the time zone the real panel
reads the start in (assumed `server_info.timezone`) and whether it answers with
MPEG-TS have not been observed.

## Server (`lib/catchup.js`)

- `GET /api/catchup/:id?start=<epoch s>[&a=surround]` (session auth)
  - `404 no_archive`, `400 bad start`
  - `{ live: true }` when `start` is within 20 s of now
  - `{ live: false, url, start, end, now, days }`: `url` is a signed
    `/api/transcode/live/:id/index.m3u8?s=&cs=<start>&cm=<minutes>&q=high`.
    `start` is clamped into the archive window; one request covers at most 240
    minutes and never past now.
- `GET /api/catchup/:id/programmes`: `{ days, now, programmes[] }`, guide
  entries from the window start up to the one on air. Past entries of archive
  channels are retained across guide rebuilds (the feeds only carry about 2 h of
  history, so a new install fills up over days).
- Panel URL: `/timeshift/<u>/<p>/<minutes>/YYYY-MM-DD:HH-MM/<id>.ts`, start in
  the panel's zone. The seconds are dropped by ffmpeg (`-ss` after `-i`; before
  it, the mpegts demuxer reopens the connection).

## One provider connection

The transcode is keyed `live-<id>-<quality>-cs<start>` and goes through the same
admission as live: a new position drains the previous ffmpeg first, another
viewer displaces it (410), previews and Save-to-Disk yield. `/api/stream` (any
play) first stops the caller's or that channel's archive transcode and waits for
it to exit, so going live never overlaps it. Clients must release their own live
player before requesting the manifest.

## Failure and end of stretch

- No data (error page, placeholder, refused): two retries (2 s, 4 s), then the
  manifest answers `502 catchup_unavailable`; clients go back to live.
- A stretch that ends gets `#EXT-X-ENDLIST`; there is no in-place respawn. The
  client asks for the next stretch from where it ended, or rejoins live when
  that is within 90 s of now.
- Paused past the idle grace, the stretch is reaped; the client re-requests from
  its position once.
- Playlists grow from 0: players must start at position 0, not the live default.

Position being watched = `start` + player position.

## Playback speed

0.75x / 1x / 1.25x / 1.5x, client-side (pitch preserved) for movies, series,
Disk, and catch-up; not at the live edge and hidden while casting. Resets per
title, carries across episodes of a series. Positions stay media time, so
progress, Up Next, markers, subtitles and trickplay are unaffected.
