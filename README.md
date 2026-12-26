<p align="center">
  <img src="docs/banner.svg" alt="Khouch Potato" width="100%">
</p>

# Khouch Potato

A self-hosted, Netflix-style front end for an Xtream Codes IPTV panel: Live TV
with a guide and a sports hub, movies, series, per-person profiles, AI-assisted
discovery and an optional local library. This repo is the server and the web
client. The Android TV and phone / tablet apps live in
[`iptv-android-companion`](https://github.com/kunalkhosla/iptv-android-companion)
and talk to the same `/api/*`.

Khouch is only a user interface. You need your own legitimate panel
subscription; it bypasses no DRM or authentication.

> Every screenshot below comes from a fake stack: invented titles, channels,
> matches and people, generated artwork, and a placeholder panel and server.
> The profile names (Alex, Sam, Kids) are made up.

## Screenshots

### Web, desktop

| | |
|---|---|
| ![Home](docs/screenshots/web-home.webp) | ![Trending now](docs/screenshots/web-trending.webp) |
| **Home.** A calm hero, the browse entries (Collections by country and era, Lists, For you two) and Continue Watching | **Trending now.** One rail with an India / US toggle, then Watch Later and Hidden gems |
| ![Title page](docs/screenshots/web-title.webp) | ![Series page](docs/screenshots/web-series.webp) |
| **Title page.** IMDb, Rotten Tomatoes and Metacritic badges, Trailer, Lists, and a spoiler-free "Worth it?" note with a heads-up for kids | **Series page.** Resume at the episode you watched last, with progress on the episode card |
| ![Player](docs/screenshots/web-player.webp) | ![Live, Sports](docs/screenshots/web-sports.webp) |
| **Player.** Top bar, centre cluster, scrub bar, picture-in-picture, speed and quality | **Live > Sports.** A hub built from the guide: sport chips, Live now, Starting soon, Later |
| ![Search with AI picks](docs/screenshots/web-search.webp) | ![Lists](docs/screenshots/web-lists.webp) |
| **Search.** A description gets AI picks with a reason each, refinement chips and "Watching with…" | **Browse > Lists.** Best Picture winners (when the catalog has them), Top rated of all time, Top rated per language |
| ![Collections by country and era](docs/screenshots/web-collections.webp) | ![Settings](docs/screenshots/web-settings.webp) |
| **Browse > Collections by country and era.** Clusters found in your own catalog | **Settings.** Playback, library (Teach my taste, My lists, Watch history, Notify me), live TV and profile |

### Web, phone width

| | | |
|---|---|---|
| <img src="docs/screenshots/web-m-home.webp" alt="Home at phone width" width="260"> | <img src="docs/screenshots/web-m-title.webp" alt="Series page at phone width" width="260"> | <img src="docs/screenshots/web-m-player.webp" alt="Player at phone width" width="260"> |
| Home | Series page | Player |

### Android phone and tablet

| | | |
|---|---|---|
| <img src="docs/screenshots/phone-home.webp" alt="Phone home" width="260"> | <img src="docs/screenshots/phone-trending.webp" alt="Phone trending" width="260"> | <img src="docs/screenshots/phone-title.webp" alt="Phone title page" width="260"> |
| **Home.** Poster and one-line title tiles, Live now | **Trending now** with India / US | **Title page.** Score badges, Play on TV, "Worth it?" |
| <img src="docs/screenshots/phone-player.webp" alt="Phone player" width="420"> | <img src="docs/screenshots/phone-sports.webp" alt="Phone sports hub" width="260"> | <img src="docs/screenshots/phone-search.webp" alt="Phone search with AI picks" width="260"> |
| **Player.** Landscape, with **Skip opening** at the start of a film | **Live > Sports** | **Search** with AI picks |
| <img src="docs/screenshots/phone-teach.webp" alt="Teach my taste" width="260"> | <img src="docs/screenshots/phone-trailers.webp" alt="Trailer feed" width="260"> | <img src="docs/screenshots/phone-browse.webp" alt="Browse entries" width="260"> |
| **Teach my taste.** My kind of thing, Not for me, Seen it, Add to Watch Later, Never heard of it | **Trailer feed.** Full-screen, one trailer per swipe | **Browse entries** on Movies |
| <img src="docs/screenshots/phone-lists.webp" alt="Lists" width="260"> | <img src="docs/screenshots/phone-collections.webp" alt="Collections by country and era" width="260"> | |
| **Lists** | **Collections by country and era** | |

### Android TV

| | |
|---|---|
| ![TV home](docs/screenshots/tv-home.webp) | ![TV trending](docs/screenshots/tv-trending.webp) |
| **Home.** Billboard hero, Live sports, Continue Watching | **Trending now.** The focused tile expands and previews |
| ![TV title page](docs/screenshots/tv-title.webp) | ![TV series page](docs/screenshots/tv-series.webp) |
| **Title page.** Trailer, critic badges, Worth it? | **Series page.** Seasons, episodes with progress, scores |
| ![TV player](docs/screenshots/tv-player-skip-intro.webp) | ![TV sports hub](docs/screenshots/tv-sports.webp) |
| **Player.** Skip intro, from an intro window learned from your own marks | **Sports hub.** Sport chips, Live now, Starting soon |
| ![TV browse](docs/screenshots/tv-browse.webp) | |
| **Series tab.** Browse by language, Collections by country and era, Lists, For you two | |

## Features

"Owner" means the first account on the server. TMDB artwork and metadata, and
the features marked "owner only", work only for the owner's panel account.

### Accounts, profiles, parental controls

| Feature | Notes |
|---|---|
| Multiple users | The owner issues single-use invite links. Each user brings their own panel login, sealed with AES-256-GCM on disk |
| Profiles | Per profile: lists, favourites, history, progress, language filter, autoplay. Synced across web, TV and phone |
| Kids profiles | Filtered by TMDB certificate for the birth year; unrated titles are hidden where it matters. Every discovery surface (pickers, Top 10, Trending, trailer feed, alerts, remote, handoff) respects it. Kid pages show certificates, not star ratings |
| Parental PIN | Optional 4-digit PIN on adult profiles, with back-off on wrong tries. [PROFILE_PIN](docs/PROFILE_PIN.md) |
| Unlock a TV from a phone | The TV shows a QR code and a 4-letter code; a signed-in phone approves with the PIN or a fingerprint (phone app) |
| Fingerprint profile unlock | Phone app. Any fingerprint enrolled on that phone works, so mind shared phones |

### Home and browsing

| Feature | Notes |
|---|---|
| Calm Home | A handful of rails: Continue Watching, new episodes, Weekly picks, New for you, up to two themed rails and up to three categories. The same rules on web, phone and TV. [HOME_RAILS](docs/HOME_RAILS.md) |
| Trending now | One rail with an **India / US** toggle on Home, Movies and Series (movies and series joined on Home). [DISCOVER](docs/DISCOVER.md) |
| Browse: Collections by country and era | Shelves found in your own catalog ("90s Bollywood", "Korean thrillers", "British crime"). Home never shows them; the Movies and Series tabs show four per visit plus an index of all of them |
| Browse: Lists | Best Picture winners, Top rated of all time and Top rated per language you watch; one list rotates onto Home about one day in three. [DISCOVER](docs/DISCOVER.md) |
| For you two | Picks for two profiles together: always in Browse, on Home in the evening or when a partner is chosen in Ask. No model call |
| Weekly picks | Per profile: 8 picks with reasons each week, themed shelves, New for you, Hidden gems. Picks and shelves need the AI key. [WEEKLY_PICKS](docs/WEEKLY_PICKS.md) |
| For You | AI taste picks, rebuilt nightly and re-ranked right after you teach it. Needs a Claude subscription token or an API key ([AI backend](docs/AI_BACKEND.md)) |
| Top 10 in your house | The household's own viewing over 30 days; hidden under 5 titles. [TOP10](docs/TOP10.md) |
| Watch history | Per-profile history page, mark watched / unwatched, Not interested, pause, Because you watched. [HISTORY](docs/HISTORY.md) |
| New episodes, Notify me | Owner only. Badge and rail for followed series, polled every 6 h; Notify me for TMDB titles the catalog lacks. [doc](docs/NEW_EPISODES_AND_NOTIFY.md) |
| One tile per title | Language and quality copies are grouped, with a "Watch in" picker in the apps. [VARIANTS](docs/VARIANTS.md) |
| Seasonal recommendations | A holiday shelf as the day nears, and picks that know the date and season. [VIEWING_CONTEXT](docs/VIEWING_CONTEXT.md) |
| Title links | `/open/<movie, series, disk or live>/<id>` opens a page and never auto-plays. [OPEN_LINKS](docs/OPEN_LINKS.md) |
| Surround | 5.1 / 7.1 / Atmos badges, rail and filter, owner only and only where the audio is known. [SURROUND](docs/SURROUND.md) |

### Search and discovery

These need the owner account.

| Feature | Notes |
|---|---|
| Search | One box for titles, guide programmes and people (typos tolerated). [PERSON_SEARCH](docs/PERSON_SEARCH.md) |
| Automatic AI picks | A description ("courtroom drama", "something like Fauda") is answered with AI picks, each with a reason, by itself after a pause in typing. A title or a name never costs a model call. Follow-ups ("more recent", "in Hindi") keep the context. Without a model the quick matches are the answer |
| Watching with… | Pick the profiles watching ("movie night with the kids"): every viewer's certificate must allow the title, anything one of them watched or thumbed down is dropped, and ranking weights the least keen viewer as much as the average |
| Native-language rules | An asked-for language is a hard filter on the title's **original** language: Hindi means natively Hindi. Dubs never qualify and the copy shown is the native one. [DISCOVER](docs/DISCOVER.md) |
| Teach my taste | A deck of well-known titles in your languages (a language chip narrows it): My kind of thing, Not for me, Seen it (no opinion), **Add to Watch Later**, Never heard of it (not asked again for a year). Feeds For You |
| Worth it? | A short spoiler-free AI note per title, with what to know before watching with kids. Labelled as AI and fallible |
| Critic scores | IMDb, Rotten Tomatoes and Metacritic badges on title pages, and sorting by them. Needs your own `OMDB_API_KEY` (optional; a free key is plenty); without it a TMDB badge shows the TMDB average. [SCORES](docs/SCORES.md) |
| What to watch next | When a film's end credits begin, up to three follow-ups: next in the series, more from the director (or lead), same mood |
| Trailer feed | Phone: a full-screen vertical feed of new releases, taste picks and native-language titles, never what you have seen or rated. Heart = Watch Later. The web and TV keep Surprise trailers. [TRAILERS](docs/TRAILERS.md) |
| Series: continue by last watched | The title page resumes the episode you played last, whichever device played it |

### Live TV

| Feature | Notes |
|---|---|
| TV Guide | Time grid with a now line and language / genre chips; **Live > Channels \| Sports** on web and phone, a Sports hub on TV |
| Sports hub | Built from the cached guide, no extra panel traffic: Now (live plus starting within 3 hours), then a chip per sport that has something on: **Soccer, Football (American), Basketball, Baseball, Tennis**, plus Cricket, Rugby, Racing, Golf, Hockey, Boxing / UFC and others. Nothing plays until you tap. [SPORTS_HUB](docs/SPORTS_HUB.md) |
| Match alerts | Follow teams or events found in the guide; owner only. [MATCH_ALERTS](docs/MATCH_ALERTS.md) |
| Reminders | "Remind me" on a future programme: in-app banner, plus a Home Assistant push if configured (owner household only). Never opens a stream. [REMINDERS](docs/REMINDERS.md) |
| Two-match view | TV only: two live channels at once (side by side or big + small), sound from the focused pane. Needs a provider that allows two streams (`MAX_CONCURRENT_STREAMS=2`). [MULTIVIEW](docs/MULTIVIEW.md) |
| Camera popup | A few Home Assistant cameras (owner household). A Home Assistant sensor (doorstep, driveway) pops a small live picture-in-picture corner window up over whatever the TV is showing, with video from your NVR's RTSP stream (or HA), snooze and quiet hours. Phones and TVs also have a Cameras screen. Allowlisted by env; never touches the IPTV provider. [CAMERAS](docs/CAMERAS.md) |
| Ambient mode | The TV app's idle slideshow of library artwork with title logo and tagline: one cached, profile-gated list per profile. [AMBIENT](docs/AMBIENT.md) |
| Rewind / catch-up | Only channels the provider archives. **Tested against a fake panel only; behaviour on a real provider is unverified.** [CATCHUP](docs/CATCHUP.md) |
| Buffering rescue | Switches to a healthier copy of the same channel, with undo. [LIVE_RESCUE](docs/LIVE_RESCUE.md) |

### Playback

| Feature | Notes and limits |
|---|---|
| Web player | Redesigned: top bar, centre rewind / play / forward cluster, buffering rings, scrub bar with preview thumbnails, keyboard shortcuts, touch gestures, picture-in-picture and Media Session. [WEB_CLIENT](docs/WEB_CLIENT.md) |
| Direct, proxy or transcode | ffmpeg transcodes what a client cannot decode; VAAPI when a GPU is passed in |
| Skip intro / Skip opening / start point | **Skip intro** on episodes from fingerprints (owner, partial), Disk-file chapters, or an intro window learned from your own marks; **Skip opening** on a film from a start point you set or a chapter; nothing is detected for provider VOD. [NETFLIX_FEATURES](docs/NETFLIX_FEATURES.md) |
| Next episode at the credits | A countdown card at the credits (marker, chapter, or a guess from the end of the file) with Watch credits and Play now. Autoplay next is per profile, with "Still watching?" after N episodes |
| Speed | Web 0.5x to 2x; TV and phone 0.75x to 1.5x. Movies, series, local files and catch-up; not at the live edge or while casting |
| Subtitles | TV and phone apps: English and Hindi from OpenSubtitles for movies and series (needs its credentials and `TMDB_API_KEY`). Web: local-library and in-stream tracks only |
| Audio tracks | Menu for multi-audio files; defaults to the language the copy is named for, then the original, then profile preferences. [AUDIO_TRACKS](docs/AUDIO_TRACKS.md) |
| Scrub thumbnails | Owner only, and only for titles that were transcoded here or are in the local library |
| Trailers and previews | Trailers are fetched with yt-dlp and played in-app. Web previews the hero and hovered tiles; the TV expands the focused tile. [TRAILERS](docs/TRAILERS.md), [TILE_PREVIEWS](docs/TILE_PREVIEWS.md) |
| Pause keep-alive | A long pause keeps its session, up to 60 min. [doc](docs/PAUSE_KEEPALIVE.md) |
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
| Sports hub | Live > Sports | yes | Live > Sports |
| Two-match view, ambient mode, camera popup | | yes | |
| Cameras screen | | yes | yes |
| Trailer feed (vertical) | | | yes |
| Surprise trailers | yes | yes | replaced by the feed |
| Chromecast sender | yes | | yes |
| Send to TV, remote control | | receives | sends |
| Offline downloads | | | yes |
| Fingerprint unlock | | | yes |
| Adaptive tablet layout | responsive | | yes |

## Stream limits

Most panels allow one stream per account, so the server's default is one: a
second viewer displaces the first, and background work (previews, Save to Disk,
downloads, polling) stays out of the way. If your provider allows two, set
`MAX_CONCURRENT_STREAMS=2`: a second viewer no longer kicks the first and the
TV's two-match view works. The cap is per panel login. Another IPTV app on the
same login still competes with Khouch.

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
| `TMDB_API_KEY` | Your own TMDB read-access token: artwork, certificates, people, trailers, trending |
| `OMDB_API_KEY` | Optional. IMDb / Rotten Tomatoes / Metacritic badges and sorting; without it title pages show the TMDB average. [SCORES](docs/SCORES.md) |
| `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`; `AI_MODEL`, `AI_ASSISTANT_MODEL` | AI features, via the Claude Code CLI on a subscription or the API ([AI backend](docs/AI_BACKEND.md)) |
| `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USER`, `OPENSUBTITLES_PASS` | Subtitles |
| `HA_URL`, `HA_TOKEN`, `HA_NOTIFY_SERVICE`, `HA_NOTIFY_PROFILES` | Home Assistant pushes (reminders, match alerts, Notify me) |
| `HA_NOW_PLAYING` | `"<device name or id>=<entity slug>,..."`: push what a TV plays to HA as `media_player.<slug>` ([REMOTE](docs/REMOTE.md)); off when unset |
| `CAMERA_ALLOWLIST`, `CAMERA_TRIGGERS`, `CAMERA_RTSP`, `CAMERA_RTSP_HD`, `CAMERA_COOLDOWN_S`, `CAMERA_POPUP_S`, `CAMERA_MAX_STREAMS`, `CAMERA_POLL_MS`, `CAMERA_TZ` | Cameras ([CAMERAS](docs/CAMERAS.md)); off unless allowlist, `HA_URL` and `HA_TOKEN` are set. `CAMERA_RTSP*` carry credentials: keep them in `.env` only |
| `WEEKLY_PICKS_DAY`, `WEEKLY_PICKS_TIME` | When the weekly picks are due (Friday 17:00) |
| `HOME_TZ`, `HOME_COUNTRY`, `HOLIDAY_SETS` | Viewing context for recommendations (neutral defaults, `global` holidays) |
| `LINK_BASE_URL`, `ANDROID_APP_LINKS` | Public origin for title and unlock links; Android App Links |
| `MCP_TOKENS`, `MCP_PUBLIC_URL` | `user[/profileId]=token` list for `POST /mcp` (Bearer only; tokens of 24+ characters) |
| `AUTOMATION_PASSWORD` | Limited login (24+ characters) for unattended players; skips the PIN |
| `TRUSTED_PROXIES`, `TRUSTED_TUNNELS` | Your reverse proxy, and your cloudflared if you use one, so the login limit sees real client addresses. [LOGIN_LIMIT](docs/LOGIN_LIMIT.md) |
| `DISK_MEDIA_DIR` | In-container path of the local library (mount read-write) |
| `DISK_DOWNLOAD_*` | Save to Disk window and resume grace |
| `EPG_SOURCES` | Extra XMLTV feeds; empty string disables them |
| `MAX_CONCURRENT_STREAMS`, `LIVE_IDLE_GRACE_MS`, `PAUSE_KEEPALIVE_MAX_MS` | Stream admission (default 1; match your provider's limit) and idle handling |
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
                                               └──> IPTV panel (your stream limit)
```

- Clients are thin: filtering tags, kid gating and admission live on the server.
- Cast receivers and TVs may play the panel URL directly.
- The web client is plain HTML/CSS/JS in `public/`. Fonts are self-hosted:
  Bebas Neue for display, Manrope for text.
- Panel API notes: [PANEL_API.md](PANEL_API.md). Feature contracts: [docs/](docs/).

## License

MIT, see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
