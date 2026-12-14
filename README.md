<p align="center">
  <img src="docs/banner.svg" alt="Khouch Potato" width="100%">
</p>

# Khouch Potato

A self-hosted, Netflix-style front end for an Xtream Codes IPTV panel: Live TV
with a guide, movies, series, per-person profiles and an optional local library.
This repo is the server and the web client. The Android TV and phone / tablet
apps live in
[`iptv-android-companion`](https://github.com/kunalkhosla/iptv-android-companion)
and talk to the same `/api/*`.

Khouch is only a user interface. You need your own legitimate panel
subscription; it bypasses no DRM or authentication.

> Every screenshot below uses a fake panel with invented titles, channels,
> people and generated artwork.

## Screenshots

### Web

![Home](docs/screenshots/web-home.png)

Muted trailer preview playing behind the hero:

![Hero preview](docs/screenshots/web-hero-preview.gif)

| Title page | TV Guide and upcoming matches |
|---|---|
| ![Title page](docs/screenshots/web-title.png) | ![TV Guide](docs/screenshots/web-guide.png) |

| Profile editor | Profile PIN | Phone width |
|---|---|---|
| ![Profile editor](docs/screenshots/web-profile-editor.png) | ![Profile PIN](docs/screenshots/web-profile-pin.png) | <img src="docs/screenshots/web-narrow.png" alt="Narrow layout" width="240"> |

### Android TV and phone

| TV home | TV focused-tile preview |
|---|---|
| ![TV home](docs/screenshots/tv-home.png) | ![TV tile preview](docs/screenshots/tv-tile-preview.gif) |

| Phone home | Phone title page, trailer playing |
|---|---|
| <img src="docs/screenshots/phone-home.png" alt="Phone home" width="260"> | <img src="docs/screenshots/phone-trailer.gif" alt="Phone trailer" width="260"> |

## Features

"Owner" means the first account on the server. TMDB artwork and metadata, and
the features marked "owner only", work only for the owner's panel account.

### Accounts, profiles, parental controls

| Feature | Notes |
|---|---|
| Multiple users | The owner issues single-use invite links. Each user brings their own panel login, sealed with AES-256-GCM on disk |
| Profiles | Per profile: lists, favourites, history, progress, language filter, autoplay. Synced across web, TV and phone |
| Kids profiles | Filtered by TMDB certificate for the birth year; unrated titles are hidden where it matters |
| Parental PIN | Optional 4-digit PIN on adult profiles, with back-off on wrong tries. [PROFILE_PIN](docs/PROFILE_PIN.md) |
| Unlock a TV from a phone | The TV shows a QR code and a 4-letter code; a signed-in phone approves with the PIN or a fingerprint (phone app) |
| Fingerprint profile unlock | Phone app. Any fingerprint enrolled on that phone works, so mind shared phones |

### Browsing and finding

| Feature | Notes |
|---|---|
| Home rails | Hero, Continue Watching (removable per title), Watch Later, collections, genre rails |
| Khouch Wrapped | Year-in-review per profile (hours, top titles, genres, night owl, streak, personality) and a family recap, story slides on TV and phone. [WRAPPED](docs/WRAPPED.md) |
| Watch history | Per-profile history page, mark watched / unwatched, Not interested, pause, Because you watched. [HISTORY](docs/HISTORY.md) |
| Top 10 in your house | The household's own viewing over 30 days; hidden under 5 titles. [TOP10](docs/TOP10.md) |
| New episodes | Owner only. Badge and rail for followed series, polled every 6 h. [doc](docs/NEW_EPISODES_AND_NOTIFY.md) |
| Notify me | For TMDB titles the catalog lacks; adult profiles; matching and push are for the owner account. Same doc |
| New trailers | Recently released library titles with a trailer |
| For You | AI taste picks and "Refine For You" thumbs. Needs a Claude subscription token or an API key ([AI backend](docs/AI_BACKEND.md)); rebuilt nightly |
| Search | One box for titles, guide programmes and people (typos tolerated), and for requests: AI picks with a reason and follow-ups, optionally for the profiles watching together. [DISCOVER](docs/DISCOVER.md), [PERSON_SEARCH](docs/PERSON_SEARCH.md) |
| Swipe to teach | Yes / No / Seen it on well-chosen posters; feeds For You |
| Worth it? | A short spoiler-free AI note per title, with what to know before watching with kids |
| Surprise trailers | Cached trailers back to back, picked for the profile |
| One tile per title | Language and quality copies are grouped, with a "Watch in" picker in the apps. [VARIANTS](docs/VARIANTS.md) |
| Weekly picks | Per profile: 8 picks with reasons each week, themed shelves, New for you, Hidden gems. Picks and shelves need the AI key. [WEEKLY_PICKS](docs/WEEKLY_PICKS.md) |
| Ambient mode | The TV app's idle slideshow of library artwork: one cached, profile-gated list per profile. [AMBIENT](docs/AMBIENT.md) |
| Seasonal recommendations | A holiday shelf as the day nears, and picks that know the date and season. [VIEWING_CONTEXT](docs/VIEWING_CONTEXT.md) |
| Title links | `/open/<movie, series, disk or live>/<id>` opens a page and never auto-plays. [OPEN_LINKS](docs/OPEN_LINKS.md) |
| Surround | 5.1 / 7.1 / Atmos badges, rail and filter, owner only and only where the audio is known. [SURROUND](docs/SURROUND.md) |

### Live TV

| Feature | Notes |
|---|---|
| TV Guide | Time grid with a now line and language / genre chips |
| Reminders | "Remind me" on a future programme: in-app banner, plus a Home Assistant push if configured (owner household only). Never opens a stream. [REMINDERS](docs/REMINDERS.md) |
| Cameras | A few Home Assistant cameras: a corner popup on TVs when a doorstep / driveway sensor fires, and a live view. Allowlisted by env, owner household only, never touches the IPTV provider. [CAMERAS](docs/CAMERAS.md) |
| Match alerts | Follow teams or events found in the guide; owner only. [MATCH_ALERTS](docs/MATCH_ALERTS.md) |
| Rewind / catch-up | Only channels the provider archives. **Tested against a fake panel only; behaviour on a real provider is unverified.** [CATCHUP](docs/CATCHUP.md) |
| Buffering rescue | Switches to a healthier copy of the same channel, with undo. [LIVE_RESCUE](docs/LIVE_RESCUE.md) |

### Playback

| Feature | Notes and limits |
|---|---|
| Direct, proxy or transcode | ffmpeg transcodes what a client cannot decode; VAAPI when a GPU is passed in |
| Speed | 0.75x to 1.5x for movies, series, local files and catch-up; not at the live edge or while casting |
| Subtitles | TV and phone apps: English and Hindi from OpenSubtitles for movies and series (needs its credentials and `TMDB_API_KEY`). Web: local-library and in-stream tracks only |
| Audio tracks | Menu for multi-audio files; defaults to the language the copy is named for, then the original, then profile preferences. [AUDIO_TRACKS](docs/AUDIO_TRACKS.md) |
| Skip intro / credits / film opening | Fingerprints (owner, series + Disk episodes, partial), Disk-file chapters, an intro window learned from your own marks, a start point you set on a film; nothing is detected for provider VOD |
| Scrub thumbnails | Owner only, and only for titles that were transcoded here or are in the local library. [contract](docs/NETFLIX_FEATURES.md) |
| Autoplay next | Per profile, with "Still watching?" after N episodes |
| Trailers and previews | Trailers are fetched with yt-dlp and played in-app. Web previews the hero and hovered tiles; the TV expands the focused tile (falling back to a short stream preview for the owner). [TRAILERS](docs/TRAILERS.md), [TILE_PREVIEWS](docs/TILE_PREVIEWS.md) |
| Pause keep-alive | A long pause keeps its session, up to 60 min. [doc](docs/PAUSE_KEEPALIVE.md) |
| Two-match view | TV only: two live channels at once (side by side or big + small), sound from the focused pane; needs `MAX_CONCURRENT_STREAMS=2`. [doc](docs/MULTIVIEW.md) |
| Chromecast | From the web and the phone app |

### Across devices and offline

| Feature | Notes |
|---|---|
| Play on TV | The phone app sends a title to a Khouch TV and controls it. [REMOTE](docs/REMOTE.md) |
| Continue elsewhere | Take over a title playing (or just stopped) on another device, at the same position |
| Phone downloads | The server prepares a 720p MP4; jobs wait while someone is watching and do not survive a server restart |
| Local library ("Disk") | Owner only; your own media folder |
| Save to Disk | Owner only: queues a stream copy into the library, only while nobody is watching. [SAVE_TO_DISK](docs/SAVE_TO_DISK.md) |
| MCP endpoint | Lets an assistant search, see what is on and resolve a playback URL |

### What differs by client

| | Web | TV | Phone / tablet |
|---|---|---|---|
| Remote / D-pad UI | | yes | |
| Focused-tile previews | hover | yes | |
| Chromecast sender | yes | | yes |
| Send to TV, remote control | | receives | sends |
| Offline downloads | | | yes |
| Fingerprint unlock | | | yes |
| Adaptive tablet layout | responsive | | yes |

## One provider connection

Most panels allow one stream per account. The server treats that as the rule:
a second viewer displaces the first, and background work (previews, Save to
Disk, downloads, polling) stays out of the way. Another IPTV app on the same
login will still compete with Khouch.

## Setup

```
cp .env.example .env      # fill in; clear IPTV_HOST_FALLBACK if unused
npm install
node --env-file=.env server.js      # http://localhost:3000
```

Node 20.6+, ffmpeg, and yt-dlp for trailers (`YTDLP_BIN` if it is not at
`/usr/local/bin/yt-dlp`). Or use the `Dockerfile` with `docker-compose.yml` (edit the
image name and the host rule; it assumes Traefik for TLS). The first index
build is slow on a large panel.

### Environment variables

| Variable | Purpose |
|---|---|
| `IPTV_HOST`, `IPTV_USER`, `IPTV_PASS` | Seed the owner's panel login on first boot |
| `IPTV_HOST_FALLBACK` | Backup panel hosts, comma-separated |
| `APP_USER`, `APP_PASS` | Seed the owner account on first boot |
| `PROXY_SECRET` | Signs cookies and media URLs, seals members' panel logins. Required with more than one user; keep it stable |
| `PORT`, `DATA_DIR` | Listen port (3000) and state directory |
| `TMDB_API_KEY` | Your own TMDB read-access token: artwork, certificates, people, trailers |
| `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`; `AI_MODEL`, `AI_ASSISTANT_MODEL` | AI features, via the Claude Code CLI on a subscription or the API ([AI backend](docs/AI_BACKEND.md)) |
| `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USER`, `OPENSUBTITLES_PASS` | Subtitles |
| `HA_URL`, `HA_TOKEN`, `HA_NOTIFY_SERVICE`, `HA_NOTIFY_PROFILES` | Home Assistant pushes (reminders, match alerts, Notify me) |
| `CAMERA_ALLOWLIST`, `CAMERA_TRIGGERS`, `CAMERA_COOLDOWN_S`, `CAMERA_POPUP_S`, `CAMERA_MAX_STREAMS`, `CAMERA_POLL_MS`, `CAMERA_TZ` | Cameras (docs/CAMERAS.md); off unless allowlist, `HA_URL` and `HA_TOKEN` are set |
| `WEEKLY_PICKS_DAY`, `WEEKLY_PICKS_TIME` | When the weekly picks are due (Friday 17:00) |
| `HOME_TZ`, `HOME_COUNTRY`, `HOLIDAY_SETS` | Viewing context for recommendations (neutral defaults, `global` holidays) |
| `LINK_BASE_URL`, `ANDROID_APP_LINKS` | Public origin for title and unlock links; Android App Links |
| `MCP_TOKENS`, `MCP_PUBLIC_URL` | `user[/profileId]=token` list for `POST /mcp` (Bearer only; tokens of 24+ characters) |
| `AUTOMATION_PASSWORD` | Limited login (24+ characters) for unattended players; skips the PIN |
| `TRUSTED_PROXIES`, `TRUSTED_TUNNELS` | Your reverse proxy, and your cloudflared if you use one, so the login limit sees real client addresses. [LOGIN_LIMIT](docs/LOGIN_LIMIT.md) |
| `DISK_MEDIA_DIR` | In-container path of the local library (mount read-write) |
| `DISK_DOWNLOAD_*` | Save to Disk window and resume grace |
| `EPG_SOURCES` | Extra XMLTV feeds; empty string disables them |
| `MAX_CONCURRENT_STREAMS`, `LIVE_IDLE_GRACE_MS`, `PAUSE_KEEPALIVE_MAX_MS` | Stream admission and idle handling |
| `MEDIA_SIDECAR`, `SURROUND_CRAWL`, `TILE_STREAM_PREVIEW` | Set to `0` to turn that background feature off |
| `TRAILER_CACHE_MAX_GB`, `TRICKPLAY_CACHE_MAX_MB`, `TRICKPLAY_DISK_MAX_MB` | Cache sizes |
| `PROBE_CHANNELS_ENABLED` | Channel probing; leave off unless your panel has spare connections |
| `BRAND_TAGLINE`, `BRAND_TOOLTIP` | Optional header branding |

`IPTV_*` and `APP_*` only seed first boot. Afterwards panel credentials are
edited in Settings and the owner password lives as a scrypt hash.

### Tests and deploy

`npm test` runs the unit and API-contract tests.

A push to `main` runs `.github/workflows/deploy.yml`: test, build and publish
the image to GHCR, then a deploy step over Tailscale and SSH that waits for
`/healthz` to report the new commit. The deploy step needs your own repository
secrets; without them, pull the image and restart the container yourself.

## Architecture

```
Web / TV / phone ──HTTPS──> reverse proxy ──> Express (server.js, lib/)
                                               ├── catalog, rails, search, EPG, TMDB
                                               ├── profiles and state (JSON under data/)
                                               ├── signed proxy and ffmpeg transcode
                                               └──> IPTV panel (one connection)
```

- Clients are thin: filtering tags, kid gating and admission live on the server.
- Cast receivers and TVs may play the panel URL directly.
- The web client is plain HTML/CSS/JS in `public/`. Fonts are self-hosted:
  Bebas Neue for display, Manrope for text.
- Panel API notes: [PANEL_API.md](PANEL_API.md). Feature contracts: [docs/](docs/).

## License

MIT, see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
