# Watch history, "Not interested", "Because you watched", "Play something"

Each profile has its own history. All calls act on the ACTIVE profile only: no route takes a profile
id, so a kid profile cannot read, clear or change another profile's history, and a PIN-locked adult
profile has no active profile until it is unlocked ([PROFILE_PIN](PROFILE_PIN.md)).

## State (lib/history.js, server-owned: never taken from `PUT /api/user-state`)

| Field | Meaning |
|---|---|
| `playLog` | `[{k:"movie:ID"\|"series:EPISODE_ID", sid?, s?, e?, t}]`, newest first, one per movie / episode, capped at 2000. Stamped by `POST /api/play-event`. Not sent in bootstrap |
| `hidden` | `[{mode, id, tmdb?, name?, t}]`: "Not interested" titles (a hidden title's other copies hide too, by TMDB id) |
| `watchedTomb` | `{entry: ts}`: `watched` entries removed on purpose; a stale client `PUT` cannot bring them back. A new play of the title clears it. Not sent in bootstrap |
| `seriesDone` | `{seriesId: ts}`: whole series marked watched. Not sent in bootstrap |
| `historyPaused` | bool, in bootstrap `userState` |

## Recently Watched is the profile's own

`/api/home/{movie,series}` "Recently Watched" and Continue Watching list only what this profile
played (progress, recents, its own `playLog`, watched marks). The household `lastPlayed` store
(every member's plays) only dates an entry; it never adds a title. "Top 10 in your house" is the
household view and stays separate.

## API

| Call | Notes |
|---|---|
| `GET /api/history` | `{paused, items:[tile + {mode, t, watched, progress:{p,d,pct}\|null, episodes?:[{id,season,episode,t,watched,progress}]}], hidden:[{mode,id,name,poster,t}]}`. Newest first; series group their episodes; kid profiles are cert-filtered. `t` is 0 for an entry with no date |
| `DELETE /api/history/:mode/:id` | Forget one movie / series: plays, position, Continue Watching, watched marks |
| `DELETE /api/history` | Clear all movie + series history |
| `PUT /api/history/pause {paused}` | While paused, `play-event`, `progress` and the `recents` / `watched` / `lastEpisode` parts of `PUT /api/user-state` are ignored for the profile |
| `POST /api/history/watched {mode, id, watched, episodeId?, season?}` | movie: mark; series: `episodeId` = one episode, `season` = a season, neither = the whole series. Marking moves the "up next" pointer past what is watched. Unwatching a whole series equals `DELETE`. 503 `info_unavailable` when a season / series needs episode ids the panel will not give |
| `POST /api/history/hide {mode, id, hidden}` | "Not interested": off every Home rail, the hero, For You picks and Play something. Search and detail pages still show it |
| `POST /api/play-event/:mode/:id {seriesId?, season?, episode?}` | Optional body names the episode's series (else the series pointer does) |
| `GET /api/play-something?mode=movie\|series&short=1&exclude=id,id` | `{item:{tile + plot, runtime, rating, backdrop}, reason}` or `{item:null}`. Never starts a stream |

Marked-watched titles, finished series and hidden titles are excluded from For You picks.

## Because you watched

Up to 3 rows on `/api/home/{movie,series}`: seeds are the profile's own finished or mostly watched
(>= 70%) titles, newest first (`recentCompleted`); results are TMDB recommendations plus similar
(as `/api/similar`), through the profile's language and kid gates. A row with fewer than 6 titles is
hidden.

## Play something

Order: For You picks, then recommendations from the profile's finished titles, then the best rated
(rating >= 7, 400+ votes). Skips anything started, watched, hidden, thumbed down or snoozed, and
anything the profile's gates (language, kid certs, camera copies) hide. One of the best 8 is picked at
random. `short=1` (movies only) keeps runtimes of 100 minutes or less. Clients show it as a
suggestion with Play / Another; nothing plays by itself.

## Clients

Web: `public/history.js` (Settings > Watch history, the title page's menu, the "Play something" chip
on Movies / Series). Phone / tablet / TV: see the companion repo.
