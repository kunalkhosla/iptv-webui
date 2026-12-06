# Record live

"Record this" on a live programme: from the guide, the channel page (also reached from a match alert), or the
live player. The result is a playable file in the Disk library (`<disk root>/Recordings/`), listed under Disk
and in "My recordings".

Owner account only (Disk is owner-only), an unlocked **adult** profile only. Kid profiles can't create, stop,
delete or list recordings; a PIN-locked profile has no profile id at all, so it is refused too. Adult-named
live channels can't be recorded. Playing a recording follows the normal Disk rules (a kid profile's index has
no unrated Disk files, and with a Parental PIN set the cert check blocks the play).

## The one-connection rule

The provider allows ONE stream for the household. A recording is one growing MPEG-TS spool file fed by one
source at a time, and **never opens a second provider connection**:

| Source | When | How |
|---|---|---|
| `viewer` | someone is watching that channel | the segments the player already pulls are copied: whole segments through `/api/proxy` (deduped by URL), or the transcoder's finished `seg_N.ts` files. No upstream request of its own |
| `server` | nobody is watching (no viewer for `DISK_DOWNLOAD_RESUME_GRACE_MS`, default 2 min, no catalog / EPG refresh in flight, no phone download) | the recorder's own `ffmpeg -c copy` under the synthetic owner `record:<id>`, the same slot and gate as Save to Disk |
| none (`waiting`) | a viewer is on another channel, the grace is running, or the slot is busy | nothing is opened |

- **Apps play live DIRECT from the panel** (`StreamUrls.direct`), so the server sees no viewer for them and they
  carry no session cookie on media requests (their stream owner is `ip:<ip>:<ua hash>`, never the cookie's
  `s:<cookie>`). "Record from now" in the app's live player therefore does a **hand-over** (below) instead of a
  `viewer` check by identity.
- A **viewer who starts that channel** while the server source runs: the play request preempts the recorder
  synchronously (its ffmpeg is killed before the viewer's first upstream request), then the recording attaches
  to the viewer's segments. Measured on the fake panel: the recorder's last request ~3 s before the viewer's first.
- A **viewer on another channel** takes the slot: the recording waits (`waiting_for: "viewer"`) and carries on
  into the same file once the connection is free again (after the grace).
- **The viewer switches channel or leaves** mid-recording: the viewer feed ends at once. It never continues from
  the new channel. The recording waits, then (nobody watching, grace over) the server source continues the SAME
  file from the live edge; the gap is not recoverable (`partial`). If someone is watching another channel it keeps
  waiting and ends at the programme end with what it has.
- A Save-to-Disk job holding the connection is preempted by a recording (the job resumes by Range afterwards);
  a phone download takes the slot from a recording (a person is waiting).
- A restart turns `recording` into `waiting`; the spool is appended to, never restarted.

## Viewer hand-over (apps on the direct panel stream)

`POST /api/recordings { mode: "now", handoff: true }` from a client the server cannot see watching (no stream entry
under its cookie owner) creates the recording **without any provider request** and answers
`handoff: { token, pending: true, expires_s }`. The recording stays shut (`waiting_for: "switch"`: no server
source, no ffmpeg) until the player attaches, for `RECORD_HANDOFF_MS` (default 30 s). The app then:

1. shows "Switching to recording…" and stops ExoPlayer (the panel connection closes), waits ~0.7 s;
2. opens the server's stream of the same channel (`proxy` URL, or `transcode` when it plays through the
   transcoder) with `&vt=<token>` on the manifest URL, cookie-less as always.

The manifest request (`/api/proxy`, `/api/transcode/live/<id>/index.m3u8`) carrying a valid token for that channel
(HMAC of the recording id; checked after admission) binds the recording to that player: the stream entry the
request just created is the viewer, the tee copies its segments, and from then on the normal viewer rules apply
(leave / switch channel: the feed ends, the recording waits, the server source continues after the grace). The
player stays on the server's stream until the user leaves; a retry or re-resolve keeps `vt` and never reopens the
panel URL. Not attached in time: the new recording fails with "the player did not switch to the recording stream"
(an existing recording just carries on by its own rules). A zap on the TV drops the token (new channel = direct again).
**While any recording is active (running, waiting, or scheduled)**, `GET /api/stream/live/<id>.m3u8` never hands out the panel URL: `direct` (and
`transcode`) become the server's own stream (`/api/proxy?...&vt=<token of that channel's recording>`), so the server
always sees the viewer and the recorder yields to it, or copies it. A play request of a recorded channel also stops
the recorder's own ffmpeg and shuts its server source until the player attaches (same window). With recordings only
on other channels `direct` is the proxy URL without a token (the recording waits for that viewer).
(A viewer on the panel URL would be invisible when a scheduled recording starts, so scheduled recordings gate plays too.)
Not covered: a player already on the direct panel stream on a device that did not start the recording (the server
cannot see it).

`handoff: true` while the caller IS visibly watching (the web client) is the plain `now`; `now` without `handoff`
from a client the server cannot see watching is `409 not_watching`. The same `handoff` flag on an existing
recording of that channel returns its token (`pending: false` when it is already attached).

## Safety

- **Free-space floor**: creation is refused below floor + 1 GB; a running recording stops (and keeps what it
  has) the moment free space would fall under the floor. Default 15 GB (`RECORD_MIN_FREE_GB`, settable 5-500 GB).
  Checked before every write (statfs at most every 2 s).
- Per recording: max length (`RECORD_MAX_MINUTES`, default 240) and max size (`RECORD_MAX_GB`, default 10).
  Total of all recordings: `RECORD_QUOTA_GB` (default 25). At most 4 recordings active at once.
- Remux to MP4 (else MKV) after the stream copy needs room for a second copy above the floor; otherwise the
  `.ts` is kept as it is (it plays through the transcoder).
- Auto-delete after N days (`RECORD_AUTO_DELETE_DAYS`, default 0 = keep). Failed entries vanish after 2 days.
- The spool is `Recordings/.rec-<id>.ts.part` (dot file: not indexed until finished).
- Programme pad: starts 1 min early, stops 4 min late (`RECORD_PRE_PAD_MIN`, `RECORD_POST_PAD_MIN`, tests).
- `RECORD_LIVE=0` turns the feature off.

## API (owner account, adult profile)

| Route | |
|---|---|
| `GET /api/recordings` | `{ available, settings, free_gb, used_gb, recordings: [rec] }` (newest first) |
| `POST /api/recordings` | `{ stream_id, mode: "now"\|"programme", title?, start_ts?, stop_ts? }` (seconds). `now`: the caller must be watching that channel (`409 not_watching`) or ask for a hand-over (`handoff: true`, above); `programme`: needs times, future = scheduled, already started = from now. Errors: `404 unknown channel`, `403 not_allowed`, `409 disk_low\|quota\|too_many`, `400` |
| `POST /api/recordings/:id/stop` | stop and keep what was recorded |
| `DELETE /api/recordings/:id` | stop if running, delete the file and the entry |
| `PUT /api/recordings/settings` | `{ floorGb?, maxMinutes?, maxGb?, quotaGb?, autoDeleteDays? }` |

rec: `{ id, title, channel, stream_id, icon, state, source, note, waiting_for, start_ts, stop_ts, created_at,
started_at, finished_at, bytes, duration_sec, pct, playable, disk_id }`.
`state`: `scheduled`, `waiting`, `recording`, `finishing`, `done`, `failed`. `waiting_for`: `start`, `viewer`,
`grace`, `queue`, `retry`. `source` (while recording): `viewer` or `server`. `disk_id` is the Disk-library id to
play with `GET /api/stream/disk/<id>.mp4` once `playable`.

## Code

Pure decisions (`lib/recordings.js`, tested in `tests/recordings.test.js`); storage, tee hooks, ffmpeg fetch in
`server.js` ("Record live"); state in `data/recordings.json`. `record:` is a background owner prefix
(`lib/disk-download-schedule.js`): it is excluded from `/api/streams` `active`, never counts as a viewer, and
yields like a download.

## Not verified on the real provider

- The app hand-over was tested on the fake panel only (request accounting by source: direct player, server proxy,
  recorder ffmpeg; never more than one source open at a time). A real provider may keep the closed direct
  connection counted for a moment after the app closes it; the app waits ~0.7 s before the server's first request,
  the server adds no delay of its own.
- A viewer already playing DIRECT on another device when a recording is created there (programme / scheduled, or
  another device's Record) is invisible to the recorder's server source (it only sees the server's stream entries and
  the 2-minute activity grace), so it can open the recorder's connection next to that player. Only plays that start
  while a recording is active are routed through the server.


Tested only against a fake panel (`/tmp` fake: HLS live, `max_connections=1` accounting by request source).
Unverified live: that the real provider's HLS segments are MPEG-TS (non-TS segments end a viewer recording with
a note), ffmpeg's behaviour on its real live URL (`-c copy` of the channel's codecs, reconnects), and how the
provider treats the manifest probe requests ffmpeg makes at start.
- Raw `.ts` live channels (a non-m3u8 container) get the transcoder as `direct` while a recording is active; the app's hand-over on such a channel was not exercised (the fake panel only has HLS).
