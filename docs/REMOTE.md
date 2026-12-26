# Phone as remote, and continue on another device

Server: `lib/remote.js` (registry, in memory) plus the `/api/remote/*` routes in
`server.js`. Clients: `public/remote.js` (web, continue-here only), the TV app
(receives) and the phone app (sends, remotes, continue-here).

## Devices

A device checks in with `POST /api/remote/sync`
`{ deviceId, kind: tv|phone|web, name, after, wait, away, playing }`.

- `playing`: `{ mode, id, ext, seriesId, title, positionMs, durationMs, paused, canNext }`,
  `null` = nothing, absent = unchanged. The profile comes from the cookie.
- `wait: true` long-polls for commands (held 25 s, under Cloudflare's timeout).
- `after`: last command `seq` handled. Undelivered commands expire after 20 s.
- `away: true`: a TV in the background that still has a player up. It is not
  offered as a target but can be stopped.
- A TV checks in while on screen (and while it still has a player), a phone / web
  tab while it plays. `POST /api/remote/bye` removes a device at once.

Everything is scoped to the signed-in Khouch login.

## One provider connection

A device "holds" the connection while it last reported a non-Disk title (until it
reports nothing, or 90 s of silence), or while a title sent to it is on its way
(25 s). Stopping a device means: it took the `stop` command AND then reported
nothing playing. If that doesn't happen in 12 s the command is dropped and the
request fails (`stop_failed`); nothing new is started.

## Endpoints

| Endpoint | |
|---|---|
| `GET /api/remote/devices` | TVs on screen now, with what they play |
| `POST /api/remote/play` | `{ deviceId, mode, id, ext, seriesId, startMs?, fromStart, replace }`. 409 `busy` unless `replace`; stops other holders first. Without `startMs` the sender profile's saved position is used |
| `POST /api/remote/command` | `pause`, `resume`, `seek` (`positionMs`), `skip` (`deltaMs`), `next`, `stop` |
| `GET /api/remote/handoff?deviceId=` | this profile's title playing elsewhere, or stopped within 10 min |
| `POST /api/remote/handoff/take` | `{ deviceId, fromDeviceId, name }`. Stops the source, returns the exact position. 409 if a third device is playing or the source didn't stop |

## Kid profiles

A kid can send, drive or be offered only movies / series its cert filter allows
(same strict gate as title links: no cert = blocked; an episode must belong to the
series). No Live, no Disk. It may always pause or stop. On the device list a
blocked title carries no id or name.

## Parental PIN

A send never unlocks a profile (docs/PROFILE_PIN.md). Sending from a profile that
needs the PIN works only to a TV already unlocked on that same profile (403
`pin_on_tv` otherwise). A TV on the PIN picker is not listed. Switching a TV to a
kid profile drops its unlock, so afterwards it returns to the PIN picker.

## On the TV

A sent title plays under the sender's profile. The TV's own profile is remembered
before the switch and restored when the player closes (also after an app restart),
with input blocked until it is.

Clients show the continue-here offer once per app session per title.

## Home Assistant media card (optional)

`lib/ha-now-playing.js` pushes what a TV plays to Home Assistant, so a media
card or a `universal` media player can show poster, title, position and
paused / playing. Off unless `HA_URL`, `HA_TOKEN` and `HA_NOW_PLAYING` are set:

    HA_NOW_PLAYING="<device name or id>=<entity slug>,..."

Each mapped device becomes `media_player.<slug>` (`POST /api/states/...`):
`playing` / `paused` with `media_title`, `media_artist` (`S2:E5 · Series`, or the
channel for Live), season / episode / channel, `media_duration`, `media_position`
+ `media_position_updated_at`, and `entity_picture` (public TMDB poster, omitted
when unknown); `idle` with no attributes otherwise. Metadata comes from caches
only, never a provider call.

- Pushed when the title, paused state or poster changes, on a seek (position off
  by more than 5 s), and every 60 s while playing (so it returns after an HA
  restart). Cleared on stop, bye, a silent device, and at server start.
- Fire and forget (3 s timeout). HA being down never affects playback; one log
  line per outage, retried every 30 s.
- A device is matched by `deviceId` or by name (case-insensitive).
