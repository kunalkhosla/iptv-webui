# Weekly picks, themed shelves, New for you, Hidden gems

Four per-profile Home features. Nothing here is computed while someone waits:
the model's work is done in the background and persisted, and browsing reads the
last good result.

| Rail (`category_id`) | What | Model |
|---|---|---|
| Weekly picks for you (`__rail-weekly-picks`) | 8 titles, each with a one-line reason | yes |
| themed shelves (`__rail-shelf-<mode>-<n>`) | e.g. "90s Bollywood comedies"; hidden under 6 titles | yes (same call) |
| New for you (`__rail-new-for-you`) | arrivals of the last 30 days that fit the profile, with a reason; replaces "Recently Added" when it shows (4+ titles) | no |
| Hidden gems (`__rail-hidden-gems`) | highly rated, opened by nobody on the account, new set weekly | no |

Owner account only, adult and child profiles (the TMDB cache is keyed by the
owner catalog's ids).

They are in `/api/home/movie` and `/api/home/series`, movie and series parts
apart; the apps' mixed Home merges them. `?rail=` ("See all") works as usual.

## Schedule and quota

- A week's set is due at `WEEKLY_PICKS_DAY` / `WEEKLY_PICKS_TIME` (default
  Friday 17:00, in `DISK_DOWNLOAD_WINDOW_TZ`). A profile without a set for the
  current week is generated on the next tick (every 10 min), so a server that
  was down catches up.
- Calls go through `lib/ai.js` ([AI_BACKEND](AI_BACKEND.md)): the batch model,
  in the background slot. While the backend is paused (usage limit, bad token)
  nothing is attempted.
- One model call per profile per week (`ai.buildWeeklySet`: picks and shelves
  together, about 320 candidate lines), one call at a time.
- A profile needs 3 liked or finished titles; below that no call is made.
- A call with no usable result backs that profile off 1 h, 4 h, 12 h, then
  24 h, and everybody for 1 h; the previous set stays.
- Manual refresh (adult profiles): once per 24 h and twice a week. A refresh
  that produced nothing does not count.

## What a profile can be offered

Every id the model returns must be in the pool it was shown (`m<id>` movie,
`s<id>` series). A reason is kept only when the model cites a title from the
profile's own liked / finished list; otherwise the server writes the line.

The pool, and again every render, applies: the profile's language and category
filter, the kid certificate allow-list (unrated titles never), "Not interested",
thumbs and favourites, anything already played, camera copies, adult
categories, and (pool, New for you, Hidden gems) the hero's filter for episode
and upload rips (`lib/hero-pick.js`). A pick watched or hidden during the week
drops out and a spare moves up (16 are kept).

- New for you leaves out followed series (they are in "New episodes") and
  arrived Notify-me titles ("Now on Khouch"). Series have no "added" date in
  the panel, so `data/series-first-seen.json` records when each id appeared
  (the first pass and bulk imports do not count). The newest 4000 arrivals are
  looked at, cached 10 minutes.
- Hidden gems: TMDB rating 7.2+, vote floors by language (English 300, Hindi
  40, Punjabi 10, others 100) and at most 6000 votes, no TV movies.

A locked (PIN) profile is no profile, so it gets none of this.

## Push

Right after the scheduled time (5 h window), the same Home Assistant path and
owner-only rule as programme reminders (`HA_NOTIFY_PROFILES`, else
`HA_NOTIFY_SERVICE`): adult profiles of the owner account, at most one push per
phone per week (a mapped profile wins over the fallback). Tapping it opens the
first pick (`/open/...`), with buttons for the first three. Needs
`LINK_BASE_URL` for the links.

## API

- `GET /api/weekly-picks` -> `{ available, items: [{ mode, id, name, year,
  poster, icon, us_cert, pickReason }], day, generated_at, generating,
  enough_history, can_refresh, retry_at }`
- `POST /api/weekly-picks/refresh` -> 202 (same body, `generating: true`);
  403 kid profile, 409 `not_enough_history`, 429 `cooldown`, 503
  `ai_unavailable`.

Storage: `data/weekly-picks.json`.
