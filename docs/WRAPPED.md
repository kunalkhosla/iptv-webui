# Khouch Wrapped

A calendar-year recap per profile, plus a household recap. Everything is computed on the server from data
Khouch already keeps; the clients only draw it (TV and phone: story slides, web: a simple dialog under
Settings > Khouch Wrapped).

Code: `lib/wrapped.js` (pure), routes in `server.js` ("Khouch Wrapped" block above the watch-history routes),
tests `tests/wrapped.test.js` (crafted histories) and `tests/wrapped-api.test.js` (real server, fake panel).

## API

| Call | Notes |
|---|---|
| `GET /api/wrapped?year=YYYY` | The active profile's recap. `year` defaults to the recap window's year (Dec 1 to Jan 15: January shows the year that just ended). 400 for a year before 2020 or in the future. Cached 10 min per profile + year; clearing or removing history drops the cache |
| `GET /api/wrapped/family?year=YYYY` | Household aggregate for the profiles of the same login. 403 `adults_only` for a kid profile |

A PIN-locked profile has no active profile, so both routes answer 401 `profile required` like every other
profile route. No route takes a profile id.

## What the profile recap holds

`level`: `none` (under 1 hour: only `year`, `kid`, `hours`, `accuracy` are sent: the clients show "Not enough yet"),
`small` (1 to 5 hours: hours, counts, top 5, genres, languages, busiest month / weekday, one label) or `full`.

| Field | Source / rule |
|---|---|
| `hours`, `counts` | Sum of the year's plays (below); movies, series, episodes, distinct active days |
| `topTitles` (5) | By time; a series is one title with its episode count; `poster` is the tile poster |
| `genres`, `languages` | TMDB genres (a title's time is split evenly across them) and original language, as % of time |
| `busiest` | Month and weekday of most time, peak hour (hour is adults only) |
| `nightOwl` | Share of time between 22:00 and 05:00 + 24 hourly values (adults only). Time is spread forward from the start of each play, so a film that runs past midnight counts after it |
| `binge` | Biggest session: plays that start within (previous length + 40 min) of each other |
| `streak` | Longest run of local days with at least 5 minutes |
| `actor`, `director` | Most frequent in the watched titles' cached TMDB credits (top 4 cast / directors), 2 titles minimum, else absent |
| `rewatched` | Title with the most play starts (2 minimum). Starts, not completions: a resume counts as a start |
| `first`, `last` | First and last play of the year |
| `labels` (up to 3) | Deterministic rules, no model: top genre ("Crime thriller addict", "Animation regular", ...), "Night owl" (35% after 10 PM), "Early bird", "Weekend marathoner", "Binge pilot" (4+ in a sitting), "Never misses a day" (5+ day streak), "<Language> first" (40%+ non-English), "Series person" / "Movie purist", "Comfort rewatcher", "Thumbs-up giver" |
| `headline` | One templated sentence. No model call |
| `live` | Always `null`: live channel and sports viewing is not recorded |

## Accuracy: what is measured and what is estimated

The play log (docs/HISTORY.md) keeps one entry per movie / episode (its latest start) and no duration. Wrapped therefore uses:

1. **Measured seconds** (since this feature shipped): `userState.watchTime[year].t["movie:ID"|"series:EP"]`, accumulated by
   `POST /api/progress` ticks. Between two ticks of the same title, time counts only when the position moved forward about as
   fast as the clock (a seek, a pause or a gap over 2 minutes adds nothing). `watchTime[year].n[k]` counts `play-event` starts.
   Server-owned (not in bootstrap, never taken from `PUT /api/user-state`), capped at 3000 titles per year.
2. **Estimates** for everything else: finished (marked watched) = the title's TMDB runtime (movie 100 min / episode 42 min when
   unknown); an unfinished title = its saved position; unknown = half the runtime.

`accuracy` in the response: `measuredShare` (0..1 of the total) and `since` (first play-log date). Clients show "Counted from
plays logged since ..." while under half is measured. Plays before the play log existed have no date and are not counted.
The play log keeps a title's latest start, so a title replayed in January leaves the December recap (known limit). PIN-locked adult profiles are left out of the family recap unless the parent unlock is active. History paused records nothing (no log, no ticks).

## Privacy and kids

- A recap is the active profile's only. The family recap carries per-member nick + hours, combined top titles, titles two or more
  members watched ("watched together"), combined genres and busiest weekday / month: no member's own list. A title only one member
  watched appears only when it is not mature (R / NC-17 / TV-MA); mature solo titles never leave that profile.
- Kid profiles (`kidsBirthYear` set): plays of titles their cert gate would block are dropped before anything is counted, no hourly
  data (`nightOwl`, `busiest.hour` absent), labels from a G-safe set, no family recap (403).
- The phone's Share image names no title for a kid.

## Clients

- TV (`ui/wrapped/`): Home tile Dec 1 to Jan 15 by the device date (`WrappedBanner`, under the hero), Settings > Khouch Wrapped all year.
  Full-screen slides: hours, top title, top 5, genres, rhythm (day / hour chart), streak and binge, personality, family. LEFT / RIGHT
  or OK move, OK on the last slide and BACK leave.
- Phone (`ui/wrapped/`): same tile on Home, Settings > Khouch Wrapped; swipeable cards with progress segments (7 s each, tap the left
  third to go back, the rest to go forward), Share renders a 1080x1920 image (hours, label, a few numbers) to the system share sheet.
- Web: Settings > Khouch Wrapped (`public/wrapped.js`), a plain list.
