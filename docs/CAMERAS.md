# Cameras: popup and live view

A few Home Assistant cameras (a front door, a driveway) for the owner household:
a small popup on TVs that are on screen when a sensor fires, and a Cameras screen
with live view. Server: `lib/cameras.js` and the `/api/cameras/*` routes in
`server.js`. The cameras never touch the IPTV provider, so the one-stream rule
is unaffected and playback is never paused or interrupted.

## Config (env; nothing is hard-coded)

Needs `HA_URL` and `HA_TOKEN` (the same pair reminders use; read-only use here).

| Env | |
|---|---|
| `CAMERA_ALLOWLIST` | `Name=camera.entity,Name2=camera.entity2`. The only cameras anything can reach. The name is what the apps show; its slug (`front-door`) is the id on the wire. Entity ids never leave the server |
| `CAMERA_TRIGGERS` | `Name=binary_sensor.a:Label|binary_sensor.b:Label,Name2=...`. A camera pops up when one of its sensors turns on |
| `CAMERA_COOLDOWN_S` | 180. One popup per camera per cooldown, however much a sensor flaps |
| `CAMERA_HOLD_MS` | 2000. A sensor must stay on this long to count (a second short blip within 30 s counts at once) |
| `CAMERA_STORM_N` | 6. More counted triggers than this in 10 minutes pauses all popups for 15 minutes, with one notice on the TVs |
| `CAMERA_POPUP_S` | 20. Default popup length (a device can choose 5 to 60) |
| `CAMERA_MAX_STREAMS` | 3. Concurrent live views, all devices |
| `CAMERA_FPS` | 10. Live view frame rate (1 to 25) |
| `CAMERA_WIDTH` | 640. Live view width in px; never scaled up (1920 max) |
| `CAMERA_POLL_MS` | 1500. Sensor poll; only runs while a TV that wants popups is on screen |
| `CAMERA_TZ` | Time zone for quiet hours (default `TZ`) |

Anything that is not `camera.*` (allowlist) or `binary_sensor.*` (triggers) is
dropped at startup, and request paths to HA are built only from those ids.

## Popup

While a TV is on screen (it is checking in, see REMOTE.md), not away and not on
the PIN pad, the server polls the trigger sensors. An off to on edge sends the
TV a `{ type: "camera", camera, name, label, durationMs }` command on its
existing command channel. No sensor reading while no TV is eligible: the first
reading afterwards is a baseline, so an already-on sensor never pops up.
Settings are per device (`GET/PUT /api/cameras/settings`): on / off, which
cameras, duration, optional quiet hours. Every profile, kids included, gets it.

## Snooze

`PUT /api/cameras/snooze { deviceId, mode }`, mode `2h`, `title` (until the title the TV is playing now stops or ends; 409 when it plays nothing), `tonight` (until 07:00 in `CAMERA_TZ`) or `resume`. Held per TV in `data/camera-snooze.json`, so it survives restarts. `GET /api/cameras?deviceId=` returns `snooze` (`kind`, `remainingMs`) and what the device plays. The TV is sent `camera_state` to re-read it, and `camera_notice` for the storm notice. While every eligible TV is snoozed nothing is polled. Prefer person / vehicle sensors over generic motion in `CAMERA_TRIGGERS` where HA has them.

## Live view

`POST /api/cameras/open { camera, deviceId }` returns a signed token (HMAC over
a random id and an expiry, bound to the login and the profile that opened it,
90 s, 15 s idle, closed by `POST /api/cameras/close/:token`).
`GET /api/cameras/frame/:token?since=N` long-polls for the next JPEG
(`X-Frame-Seq`; 204 when none came, 410 when the token is gone). The client
keeps re-opening a view that outlives its token.

The server holds one source per camera while somebody watches it, and starts it
when a popup is sent so the first frame is there when the TV opens its view
(held 6 s without a viewer). Source order:

1. HA's HLS stream (websocket `camera/stream`, then one ffmpeg that decodes, thins
   to `CAMERA_FPS` and scales to `CAMERA_WIDTH`). Real video, about 10 fps.
2. HA's MJPEG proxy (`camera_proxy_stream`), thinned to 2 a second.
3. Stills (`camera_proxy`), 1 a second.

2 and 3 are the fallback when HLS gives no frames. Point `CAMERA_ALLOWLIST` at
the camera's low-resolution (`*_fluent`) stream: the popup is a quarter of the
screen, and a 4K main stream means ~1 frame a second from HA's proxy and a
~9 s start. A `*_clear` entity works but is slow to start. Fluent entities have
no working `camera_proxy` still in HA (HTTP 500), so only HLS serves them. The
source stops 3 s after the last viewer. The HA token stays in the server; the
HLS URL (a short-lived HA stream token) is on the ffmpeg command line only.

## Access

Owner login only (other accounts and the automation login get 404), the usual
session, profile and PIN rules apply (a locked profile has no API access), and
kid profiles may use exactly these cameras. Limits: 30 opens a minute per login,
30 frames a second per token, `CAMERA_MAX_STREAMS` concurrent (503 `busy`).
