# Search, Swipe to teach, "Worth it?", Surprise trailers

One Search on web, phone / tablet and TV finds titles and people, and answers
requests with AI picks. Teach and trailers are on the empty search; "Worth it?"
is on a title page.

The AI picks, teach, "Worth it?" and trailers work on movies and series, for the owner account (they need the TMDB
cache, which is keyed by the owner panel's ids). Every title offered comes from
the catalog behind the profile's own gates (language picks, kid certificates,
Not interested); a PIN-locked profile is closed by the usual middleware.
Nothing here opens the provider or starts a stream: Play is always a tap.

Code: `lib/discover.js` (logic), `lib/discover-routes.js` (routes), `lib/ai.js`
(`askPicks`, `titleVerdict`).

## Search and its AI picks

- Typing shows the instant results (titles, people, channels). No model call:
  `/api/search/*` never asks one.
- Submitting (Enter, the keyboard's Search, voice) sends `auto: true` with how
  much was found. The server answers `skipped` for a title or a name. It answers
  with picks when the words read like a request ("funny hindi movie",
  "something like Fauda", a question), or two or more words found fewer than 3
  things and no person.
- **A description asks by itself.** Words that describe what to watch ("courtroom
  drama", "feel good comedy", "movies like Inception", "heist") and are not a title
  in the catalog or a person's name are answered after a pause in typing
  (>= 800 ms, no Enter): the client sends `auto: true, idle: true`, the server
  answers only a description (`lib/search-intent.js`) and skips everything else,
  so a title or name never costs a model call. No quick matches are shown for it:
  the title results are already on screen and a "Finding picks…" row stands in
  until the AI picks land. Typing on cancels the request, the same words with the
  same "watching with" are answered from a client cache, and a failure (no model,
  quota, error) leaves the plain results with nothing said.
- The same classifier drops the fuzzy matches from a description's title results
  (`descriptive: true` on `/api/search/all` and `/api/search/{movie|series}`):
  only whole-word title hits and the named person's titles stay, so "courtroom"
  no longer finds "Courage Under Fire" through a shared prefix. Titles and names
  are untouched. A title in the catalog (exact, or the whole phrase as whole
  words) or a name the person search recognises always wins over the words.
- **Ask** (and an example, or "Suggest something") always asks.
- The AI picks lead the page and the title matches (Movies, Series, Not on Khouch
  yet) follow, each pick with a reason. Follow-ups ("more
  recent", "in Hindi", or the chips) keep the context; any other new text starts
  over. The client sends every turn (the last 6); the server holds no
  conversation.
- The empty search shows example requests.

| Route | |
|---|---|
| `GET /api/ask` | `{ available, ai, examples, profiles, active, languages, runtimes }` |
| `POST /api/ask` `{ turns, shown, with?, max_runtime?, language?, auto?, idle?, hits?, people? }` | `{ skipped, turns, ask_id, pending, source: "local", results, understood, suggestions, note }` at once |
| `GET /api/ask/{ask_id}` | `{ pending: true }`, then the same shape with `source: "ai"` |

Results are tiles (`id, mode, name, poster, icon, year, us_cert, runtime,
genres, container, reason`). `shown` (`"movie:1"`) is only used by "Show me
others". `turns` in the answer is what was kept.

1. The words are parsed deterministically (the search facet vocabulary in
   `lib/query-facets.js`, plus length, "like X", "not too ...", moods, recency).
   Length, language, year, kind, excluded genres and "for the kids" are hard
   limits. An asked-for language overrides the profile's browse picks and is a hard
   filter on the title's ORIGINAL language (TMDB `original_language`, the name tag
   only without TMDB data): Hindi means natively Hindi. Dubs never qualify, however
   they are tagged or categorised; a Western film with a Hindi dub is English. The
   copy shown is the native one. The model is told the language, the header keeps
   it, and when fewer than 6 titles match `note` says "Only N Hindi titles match." instead of padding.
2. The catalog is ranked against that; the top matches are returned at once.
3. The best 90 go to the model, which picks and gives a one-line reason, and may
   name other titles. A pick must be an id it was given; a named title is used
   only if the catalog has it and it fits the hard limits. Reasons are stripped
   to plain text.

Without a model (none configured, quota, failure) the quick matches are the
answer. Off the owner account `available` is false and Search is titles only.

## Watching with

Optional: which profiles are watching, a maximum length, a language. "Movie
night with the kids", "... with everyone" or "... with <profile name>" chooses
people by words. With people chosen:

- Certificates: every chosen profile AND the asking profile must allow the title
  (unrated is hidden from kids). A child among them also keeps it to what that
  child browses.
- Excluded: anything a chosen profile watched, started or thumbed down.
- Ranking (`lib/watching-with.js`): each viewer's genre / language affinity and
  stored For You picks, the least keen viewer weighted as much as the average.
- An empty question means a film for those people.
- Only this account's profiles count. A PIN-locked profile cannot ask
  ([PROFILE_PIN](PROFILE_PIN.md)); choosing one as a viewer only narrows and
  re-orders. Another adult's likes are never given to the model when a child is
  asking or the account has a PIN.

Code: `lib/search-intent.js` (description or title), `lib/discover.js` (when it is a request, refinements, names),
`lib/discover-routes.js`, `public/discover.js`.

## Swipe to teach

| Route | |
|---|---|
| `GET /api/teach?exclude=movie:1,...&language=hi` | `{ items, rated, languages: [{code,name}], language, note? }`: up to 24 well-known titles. Mixed (default): language share = half the profile's own history mix, half an even split over its onboarded languages (so a profile with Hindi in the mix and 4 languages gets ~30% Hindi), spread over genre, decade and kind; fame is judged within the language (Hindi vote counts are compared with Hindi). Language = TMDB original language (dubs never count). `language=<iso>`: that language only, `note` says so when few are left. `languages` are the chips |
| `POST /api/teach/answer` `{ mode, id, answer: yes\|no\|seen\|watch }` | `{ ok, before, now }` |
| `POST /api/teach/answer` `{ mode, id, restore: before }` | undo |

| Answer | Label (all clients) |
|---|---|
| `yes` | My kind of thing |
| `no` | Not for me |
| `seen` | Seen it, no opinion |
| `watch` | Add to Watch Later (not seen it, wants to: counts as yes and adds to the profile's Watch Later = `myList`, newest first, once; undo takes it out again unless it was already there) |
| `skip` | Never heard of it (remembered for a year in `userState.teachSkip`, id -> expiry, so the deck never asks again; no taste effect; undo clears it; server-owned, clients never send it) |

Each card carries the line "Is this your kind of thing?". Yes and No are the thumbs stores; Seen it is `seenSnooze` for a year. `now` is
what a client must copy into its own state (feedback, seenSnooze and, for `watch`, Watch Later; `now.list`), or its next whole-state save puts
the old values back. After 3 or more answers the client calls
`POST /api/refine/rebuild` (For You re-rank; one per profile per 2 minutes).

Keys: web arrows or Y / N / S / W, Z to undo; phone swipe; TV D-pad.

## Worth it?

`GET /api/worth/{movie\|series\|disk}/{id}?peek=1` never calls the model:
`none` (hide the button), `available`, or `ready`. Without `peek` it starts the
note and answers `pending`; poll until `ready` (or `none`, `error`, `limited`).

`ready`: `{ ai: true, why, why_you, heads_up: { violence, language, sex,
themes } }`. Levels: none, mild, moderate, strong, unknown. A kid profile gets
only `heads_up`, and nothing when there is nothing to note.

The title part is generated once and kept (`data/worth-cache.json`, by TMDB
id); `why_you` is per profile, refreshed after 30 days. Text is never cut
mid-sentence: whole sentences up to a ceiling well above what the prompt asks
for, and one retry for a shorter answer if even the first sentence is over it.
Cached notes carry `ver` (`WORTH_VERSION` in `lib/discover.js`); older ones are
written again on their next view. The model sees only the
TMDB premise, genres, certificate and keywords, is told to give no spoilers,
and every client labels the note as AI and fallible.

## Surprise trailers

`GET /api/reel?exclude=...` returns up to 8 unseen, unrated titles for the
profile whose trailer is **already cached** ([TRAILERS](TRAILERS.md)), each with
`url: /api/trailer/{key}.mp4?cached=1`. With `cached=1` the trailer route never
starts a download. When few are cached the server queues some more (YouTube
via yt-dlp, never the provider); `preparing` says how many.

## Trailer feed (phone)

`GET /api/trailer-feed?n=8&exclude=movie:1,series:2` (n 1-15, exclude up to 300 keys) returns one
page for the full-screen vertical trailer feed on the phone: `{ items, preparing, uncached }`.
Titles come from three buckets taken in turn (`chooseFeed` in `lib/discover.js`): **new** (released
in the last 120 days for movies / 90 for series, newest weigh more), **picks** (taste score: liked
genres, `tasteProfiles` picks, rating, occasion) and **native** (the profile's own browse
languages other than English). Never a title the profile has seen, rated, hidden, put on Watch
Later or skipped (Teach `skip`); kid profiles only get what their certificates allow
(`profileView().view` + `trailerAllowKey`). Neighbours differ in first genre; one trailer or title
once per page.

Each item is a normal Discover tile plus `title`, `plot`, `backdrop`, `trailer_key`, `url`
(`/api/trailer/{key}.mp4?cached=1`, full trailer with audio), `preview` (`/api/trailer/{key}/preview.mp4`,
the ~30 s clip; append `?audio=1` for sound; the phone uses it on cellular), `cached`, `language`
(name), `release_date`, `source` (`fresh` / `picks` / `native`) and `reason` ("New", "Picked for you"
or genres). Cached trailers fill the page; when fewer than `n` are cached, up to 2 not yet fetched
ones follow (`cached: false`, `url` without `cached=1`: the request waits for the download) and all
wanted ones are queued for the background prefetch (YouTube only, never the provider).

The phone answers with the Teach API: heart / right-swipe = `watch`, "Not for me" = `no`; skipping
sends nothing (the client keeps a session `exclude` list).

## Quota

| Env | Default | |
|---|---|---|
| `AI_ASK_DAILY` | 150 | Ask questions that reach the model, rolling 24 h |
| `AI_ASK_GAP_MS` | 2500 | per profile |
| `AI_VERDICT_DAILY` | 200 | "Worth it?" notes |
| `AI_VERDICT_GAP_MS` | 1000 | per profile |

The same question from a profile is cached for 6 hours. The CLI backend adds
hourly caps ([AI_BACKEND](AI_BACKEND.md)).

### Immediate effect

| What | When |
|---|---|
| Answers, Watch Later, skips, taste stores | at once (server state, copied by the client from `now`) |
| For You re-rank (`POST /api/refine/rebuild?teach=1`, 20 s guard instead of 2 min; the model call, about a minute) | when Teach closes, and on every 5th taught answer while it is open; clients then reload the Home rails |
| Weekly picks / New for you remake (same background model slot, adult owner-account profiles with 3+ likes; not counted against the manual refresh allowance; at most once per 6 h) | queued by the same rebuild call (`weekly: queued`); arrives when the model returns, the Friday schedule is unchanged |
| AI picks in Search, "Worth it?" personal lines | cached ones from before the last answer are no longer used |

The For You signal puts the newest 25 thumbs-ups first (tagged "liked recently"), then an even spread of 15 older ones
("liked"), then finished plays (tagged "watched"; a film dropped in its first quarter is not history, only excluded), and
the 40 newest dislikes, so fresh answers outweigh years of history without hiding its range.

### How For You is made (`lib/taste-stats.js`)

- **Taste line.** Language and genre shares over every thumbs-up (two copies of a title count once) plus finished plays at
  half weight, and any genre thumbed down at least 3 times (a third of the downs, and a bigger share of the downs than of
  the likes). The model is given it as one "Overall taste" line, because its history list is capped.
- **Pool (150 titles).** 55% what fits that taste best (language share x3 + the two best genre shares + a nudge for
  quality, minus 1 for an avoided genre; every language holding 8% or more of the taste gets about 80% of its share of
  those seats), 15% the most voted, the rest random from the next 1500. Without a taste: 40% most voted + random. Another
  copy (4K, alternate) of anything already judged, played or queued is excluded, not just the copy that was rated.
- **Reasons.** A reason that names the pick itself, or a language other than the pick's own, is dropped (the tile then
  carries the rail caption).
- **At render.** Picks made at the last rebuild are dropped when since played, finished, thumbed (either way), queued in
  Watch Later, favourited, snoozed ("Seen it") or hidden, under any copy of the title. "Because you watched" rows skip a
  seed that was thumbed down and titles already played or judged.
- **Weekly picks / themed shelves.** The signal is the newest 20 thumbs-ups plus 10 spread over the older ones (the list is
  stored oldest first). A shelf named for a genre ("war thrillers", "crime sagas") keeps only titles of that genre
  (`shelfGenres`); fewer than 6 left and the shelf is dropped.

### `/api/similar`

Rails in order: collection, More Like This (TMDB recommendations), More by the director, You might also like (TMDB similar).
A title shows in the first rail that has it. Each title is the copy this profile would see on Home (native first, camera
copies last), never whichever the catalog lists first. Titles the profile hid or thumbed down are left out. "You might also
like" keeps only titles with 150+ votes, rated 5.8+, sharing a genre with the title (TMDB's similar list is keyword
matching and otherwise offers obscure films).

## Lists and For you two

Server only needs the owner account (TMDB cache) and an adult or child profile with
a profile selected. Kid profiles get lists through their certificate filter and
never get For you two. No model call, no provider call: both are deterministic over
the catalog snapshot and cost nothing. Code: `lib/curated-lists.js` (rules),
`lib/discover-routes.js` (routes, Home hooks), `lib/best-picture-winners.json`
(Oscar Best Picture winners by title and film year, matched to the catalog by title
and a year within one).

### Lists

| Route | |
|---|---|
| `GET /api/curated-lists` | `{ available, lists: [{ id, title, blurb, modes, counts: {movie, series}, totals }] }`. `counts` = not yet watched, `totals` = incl. watched. A list with fewer than 4 titles in a mode is not offered in it. 401 without a profile |
| `GET /api/curated-lists/{id}?mode=movie\|series&include_watched=1` | `{ id, title, blurb, mode, modes, include_watched, total, hidden_watched, items }`. Items are the usual tiles plus `reason` ("Best Picture, 2019", "#3 top rated") and `watched: true` when included. 404 for an unknown id |

| List id | What |
|---|---|
| `best-picture` | Movies. Oscar winners the catalog has, newest first |
| `top-rated` | Movies and series. TMDB rating 7.6+ (7.2+ outside English) with a vote floor per original language (English 1500, Hindi 300, Punjabi 40, others 400), ranked by Bayesian weighted rating, top 120, native title language |
| `top-rated-<iso>` | Same, one non-English original language, for each language the household onboarded (e.g. `top-rated-hi`) |

Watched titles are left out by default (`hidden_watched` says how many); the toggle is
`include_watched=1`. Every title also passes the profile's language, category, Not
interested and kid-certificate gates; dubs never count as a language.

### Home rail

One list as a Home rail about one day in three (stable for the day, a different list
each time): `category_id: "__rail-list-curated-<id>"`, title e.g. "Best Picture
winners you can watch", up to 20 unwatched titles, only with 6+. Clients treat it as
a themed rail (the `__rail-list-` prefix is already in the calm-Home cap).

### For you two

| Route | |
|---|---|
| `GET /api/for-you-two?mode=movie\|series` | `{ available, reason?, partner: {id, nick}, remembered, on_home, items }`. `reason` when unavailable: `kid`, `pin_lock`, `no_partner`, `not_owner`, `no_profile`. Items: up to 20 tiles with `reason` ("Drama, one you both lean to") |

- Partner: the adult this profile chose in Ask's "watching with" in the last 90 days
  (the server remembers it: `userState.watchWith`), else the only other adult in the
  household. Two or more other adults and no choice: no rail.
- Never offered to a child, to a child as partner, or when the account has a PIN lock
  (another adult's taste is not shown; same rule as Ask).
- Ranking: the Ask blend (`lib/watching-with.js groupScore`: least keen viewer and the
  average, plus rating and fame). Excluded: anything either has watched, started,
  thumbed down or hidden. Both profiles' own language and certificate gates must pass,
  so the title is native in a language both onboarded. Reasons name a shared genre,
  never a title the other person liked. At most 5 per first genre.
- On Home (`__rail-for-you-two`, title "For you two, with <nick>"): only when `on_home`
  (evening 17:00 to 05:00, or the partner was chosen before) and 4+ titles; it takes
  Tonight's pick's place. `/api/for-you-two` itself ignores the time window, for a
  Browse entry.

### Reasons on Weekly picks and New for you

Each reason already names a title the profile liked or finished ("Like Jolly LLB 3,
which you liked", "From the director of ..."); there is no separate "Because you
watched" rail. New: New for you now rotates the named title across the rail
(least-named first), and Weekly picks keep a model reason for at most two picks per
loved title (the grounded line replaces the rest).

### Contract notes for clients

| Surface | Source | Model calls | Cache |
|---|---|---|---|
| Lists index, list | `/api/curated-lists` | none | rankings per catalog snapshot (10 min); `no-store` |
| Home list rail | `/api/home/*` | none | 1 min per profile / mode / day (state-keyed) |
| For you two entry, Home rail | `/api/for-you-two`, `/api/home/*` | none | Home: 1 min per profile / mode / day part (state-keyed) |

Camera copies (CAM / TS / HDCAM) are hidden from New for you and Now on Khouch (Notify-me
also keeps waiting for a real copy instead of landing on one).

"See all" on the two day-gated Home rails (`?rail=__rail-list-curated-*`, `__rail-for-you-two`) answers only while the rail is on Home; clients should open the Lists / For you two entries (above) for a full view.

## Trending now

TMDB's own popularity lists for India and the US, mapped onto the titles the catalog has. Owner account
only; no model call and no provider call. Code: `lib/trending.js`, `lib/discover-routes.js`.

| Route | |
|---|---|
| `GET /api/trending?mode=movie\|series\|all&region=IN\|US` | `{ available, mode, region, regions: [{id,name}], total, listed, matched, items }`. `region` defaults to the profile's remembered choice, else India for a household that picked an Indian language, else the US. `all` weaves movies and series (a movie first). `listed` = ids TMDB gave, `matched` = of those the catalog has (before this profile's gates). Items are the usual tiles with `reason` "#3 in India" (shown only on the full list) |
| `POST /api/trending/region` `{ region }` | `{ ok, region }`: remembered per profile on the server (`data/trend-prefs.json`), so every device agrees |

| Region | Sources (TMDB), blended by reciprocal rank |
|---|---|
| IN | `discover` with origin country IN, most popular, released in the last 400 days (movies) / 900 (series); `trending/week` kept to Indian original languages |
| US | `trending/week` kept to English originals; `discover` with origin country US and English, same date window |

- Cached 8 hours in `data/trending-cache.json` (6 pages of 20 per source). A stale list still answers while a fresh one
  is fetched; a failed fetch is retried after 10 minutes. Warmed 2.5 minutes after boot.
- A title is offered only when the catalog has it (TMDB id match), the profile's language and certificate gates pass,
  the copy is native (a dub never counts) and not a camera copy (CAM / TS), and it is not watched, started, hidden,
  thumbed down or marked "never heard of".
- Home: one rail, `__rail-trending`, title "Trending now", 20 tiles, with `region` and `regions` on the rail. With
  fewer than 6 matches in the chosen region the other region is shown instead; with fewer than 6 in both, no rail.
  The phone and TV apps join the movie and series rails into one (movie, series, movie ...) and put an India | US toggle
  on it; the Movies and Series tabs show the rail for their own kind. The toggle calls `POST /api/trending/region`, then
  `GET /api/trending?mode=all`. See all (`?rail=__rail-trending`) is the full list, up to 40.

## Collections by country and era

Shelves such as "90s Bollywood", "Korean thrillers", "Punjabi comedies", "2000s Hindi romance", "British crime", built from
the catalog's real clusters. Owner account only; deterministic, no model call. Code: `lib/geo-shelves.js`,
`lib/origin-sets.js`, `lib/discover-routes.js`.

| Route | |
|---|---|
| `GET /api/shelves/index?mode=movie\|series` | `{ available, mode, total, groups: [{ id, name, shelves: [{ id, title, count, group, rail }] }] }`: every shelf this profile can be offered, grouped by country / language (best group first, up to 30 shelves each, best first) |
| `GET /api/shelves/{id}?mode=` | `{ id, title, mode, total, hidden_watched, items }`: the full grid (up to 200, best first, unwatched only). 404 for a shelf the profile has no 12 titles for |
| `GET /api/home/{movie\|series}` | up to 4 shelves per visit as rails `__rail-geo-<id>` (20 tiles, `total` = full grid, `geo: true`); `?rail=__rail-geo-<id>` is the full grid |

- Cluster = group x genre and/or decade. Group = the title's original language (TMDB `original_language`; a dub never
  counts) except English, which is only "British" when TMDB lists Britain as its origin (`data/origin-sets.json`, the
  1000 most voted GB-origin English titles per kind, refreshed every 14 days); other English titles have no shelf.
  Decades: Classic (before 1980), 80s, 90s, 2000s, 2010s, 2020s.
- A title qualifies with a rating of 5.5+, a vote floor by language (English 150, Hindi 60, Punjabi 10, others 60 or
  less), a year, and for movies 40+ minutes and not "TV Movie". A shelf needs 12 unwatched titles this profile may see
  (language, certificate and Not-interested gates, native copy, no camera copy); a decade that is almost the whole genre
  (within 15%) is not its own shelf.
- Titles: `[decade] [Hindi|Korean|...] [genre phrase]`, or "90s Bollywood" / "2010s Korean films" / "Korean series" with no
  genre. Plural genres stay as they are ("Korean thrillers", "Punjabi comedies"), mass nouns get a kind word on series
  ("British crime series").
- Order: 0.5 taste (the profile's lean to the language and genre) + 0.35 quality (mean rating of the shelf's best 12)
  + 0.15 size. A visit shows 4 of the best 28, seeded like the rest of the visit (a new set after about 8 minutes idle),
  no two from one group while others remain. Titles inside a shelf: weighted rating, fame, the profile's lean.
- The apps' calm Home never shows `__rail-geo-` rails; the Movies and Series tabs show them, each header opens the grid
  (See all), and "All collections by country and era" opens the index.
## What to watch next

When a film's end credits begin the player offers up to three follow-ups
(`GET /api/after/movie/:id`, `lib/after-routes.js`, no model call, owner catalog only).

| Pick | `kind` | `label` | Rule |
|---|---|---|---|
| 1 | `series` | `Next in the series` | The earliest unwatched later film of the same TMDB collection (release year >= this film's). Absent for a film outside a collection. |
| 2 | `person` | `More from <director>` (else `More with <lead actor>`) | An unwatched catalog film sharing a director with this one; with none, one sharing its lead actor (top 3 billed). Best by taste score. |
| 3 | `mood` | `Same mood` | An unwatched film in this film's own language sharing a genre (rating >= 6), best by the same score `Ask` uses (`discover.scoreFor`: recommendations, keywords, shared genres, language) plus a boost for titles the profile liked or picked. |

- Gates are the profile's: watched / started, hidden, thumbed down and Teach-skipped titles
  are dropped, CAM / low-quality copies never qualify, the copy offered must be the title's own
  language (a dub never counts, `native()`), and a kid profile is only ever offered family
  certificates (G, PG, TV-Y*, TV-G, TV-PG). No title appears twice.
- Response: `{ ready, picks: [{ kind, label, item: <tile> }] }`; `item.reason` repeats the label.
  `ready: false` = the catalog snapshot is still building (ask again shortly). Up to 3 picks,
  `Cache-Control: no-store` (the answer is per profile). Series, Disk and live get `picks: []`.
- Clients (web `public/app.js`, TV `AfterWatching.kt`, phone `AfterWatching.kt`): fetched
  2 minutes before the credits start (marker, chapter, else the film guess: last 4 %, 2-6 min),
  shown where the film's "Back to Khouch" credits button would be, i.e. exactly when
  `SkipLogic.action` is `EXIT`. A film with a known post-credits scene never gets the card (its
  action is "Skip credits"; the card would cover the scene). TV: the remote lands on the first
  pick, LEFT / RIGHT move over the picks and "Back to Khouch", OK opens (the title page,
  replacing the player), BACK dismisses the card and brings the old button back. Phone and web:
  tap a pick (title page), "Not now" / BACK / Esc dismisses. An opened pick counts the film as finished.
