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
| `CAMERA_RTSP` | `Name=rtsp://user:pass@nvr:554/h264Preview_04_sub,...`. The camera's / NVR's own sub stream, used for video instead of HA (about 0.5 s behind live). Holds credentials: only in the server `.env`, never logged, never sent to a client. It is an ffmpeg argument, so it shows in `docker top` inside the host. URL-encode special characters in the password |
| `CAMERA_RTSP_HD` | Same shape as `CAMERA_RTSP`, the camera's main stream. Decoded and scaled on the iGPU (VAAPI, ~0.1 core instead of ~1), tried before the sub stream; the sub stream is the automatic fallback. Needs `/dev/dri` in the container |
| `CAMERA_HD_WIDTH` / `CAMERA_HD_QUALITY` | 960 / 6. Width of the main-stream frames and their JPEG quality (2 best to 20 smallest; ~80 KB a frame at 960 / 6) |
| `CAMERA_VAAPI` | `/dev/dri/renderD128`. The render node for the main stream; `0` turns the main stream off |
| `CAMERA_KEEP_WARM` | 1. An RTSP camera's ffmpeg stays up with nobody watching (the NVR takes ~3.5 s to start a stream, so the popup's first frame would be that late). `0` starts it per viewer |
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

0. The camera's own RTSP stream: the main stream (`CAMERA_RTSP_HD`, VAAPI) first, then the sub stream. The sub stream (`CAMERA_RTSP`; one ffmpeg, tcp, low delay, thinned and scaled like HLS). No HA, no segments: real time. HA is then only the trigger.
1. HA's HLS stream (websocket `camera/stream`, then one ffmpeg that decodes, thins
   to `CAMERA_FPS` and scales to `CAMERA_WIDTH`). Real video, about 10 fps, but HA cuts it into ~8 s segments so it runs about one segment behind live (ffmpeg is paced with `-re`; without it the frames arrive in an 8 s burst then freeze).
2. HA's MJPEG proxy (`camera_proxy_stream`), thinned to 2 a second.
3. Stills (`camera_proxy`), 1 a second.

Everything after RTSP is the fallback when the source before it gives no frames. Point `CAMERA_ALLOWLIST` at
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

`POST /api/cameras/test { camera, deviceId }` (owner only) sends the popup for a camera to one TV that is on screen, through the same rules as a sensor trigger (settings, snooze, quiet hours). Frames older than 6 s are never served.
