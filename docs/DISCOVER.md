# Ask Khouch, Swipe to teach, "Worth it?", Surprise trailers

Four ways to find something to watch. Web: the Ask button in the header (teach
and trailers are inside it) and "Worth it?" on a title page. The TV and phone
apps have the same screens.

All four work on movies and series, for the owner account (they need the TMDB
cache, which is keyed by the owner panel's ids). Every title offered comes from
the catalog behind the profile's own gates (language picks, kid certificates,
Not interested); a PIN-locked profile is closed by the usual middleware.
Nothing here opens the provider or starts a stream: Play is always a tap.

Code: `lib/discover.js` (logic), `lib/discover-routes.js` (routes), `lib/ai.js`
(`askPicks`, `titleVerdict`).

## Ask Khouch

Plain language ("something tense like Fauda, under 2 hours, not too grim") and
follow-ups ("more recent", "in Hindi") that keep the context. The client sends
every turn (the last 6); the server holds no conversation.

| Route | |
|---|---|
| `GET /api/ask` | `{ available, ai, examples }` |
| `POST /api/ask` `{ turns, shown }` | `{ ask_id, pending, source: "local", results, understood, suggestions, note }` at once |
| `GET /api/ask/{ask_id}` | `{ pending: true }`, then the same shape with `source: "ai"` |

Results are tiles (`id, mode, name, poster, icon, year, us_cert, runtime,
genres, container, reason`). `shown` (`"movie:1"`) is only used by "Show me
others".

1. The words are parsed deterministically (the search facet vocabulary in
   `lib/query-facets.js`, plus length, "like X", "not too ...", moods, recency).
   Length, language, year, kind, excluded genres and "for the kids" are hard
   limits. An asked-for language overrides the profile's browse picks.
2. The catalog is ranked against that; the top matches are returned at once.
3. The best 90 go to the model, which picks and gives a one-line reason, and may
   name other titles. A pick must be an id it was given; a named title is used
   only if the catalog has it and it fits the hard limits. Reasons are stripped
   to plain text.

Without a model (none configured, account not the owner, quota, failure) the
quick matches are the answer.

## Swipe to teach

| Route | |
|---|---|
| `GET /api/teach?exclude=movie:1,...` | `{ items, rated }`: up to 24 well-known titles spread over genre, language, decade and kind, weighted to what has been answered least |
| `POST /api/teach/answer` `{ mode, id, answer: yes\|no\|seen }` | `{ ok, before, now }` |
| `POST /api/teach/answer` `{ mode, id, restore: before }` | undo |

Yes and No are the thumbs stores; Seen it is `seenSnooze` for a year. `now` is
what a client must copy into its own state, or its next whole-state save puts
the old values back. After 3 or more answers the client calls
`POST /api/refine/rebuild` (For You re-rank; one per profile per 5 minutes).

Keys: web arrows or Y / N / S, Z to undo; phone swipe; TV D-pad.

## Worth it?

`GET /api/worth/{movie\|series\|disk}/{id}?peek=1` never calls the model:
`none` (hide the button), `available`, or `ready`. Without `peek` it starts the
note and answers `pending`; poll until `ready` (or `none`, `error`, `limited`).

`ready`: `{ ai: true, why, why_you, heads_up: { violence, language, sex,
themes } }`. Levels: none, mild, moderate, strong, unknown. A kid profile gets
only `heads_up`, and nothing when there is nothing to note.

The title part is generated once and kept (`data/worth-cache.json`, by TMDB
id); `why_you` is per profile, refreshed after 30 days. The model sees only the
TMDB premise, genres, certificate and keywords, is told to give no spoilers,
and every client labels the note as AI and fallible.

## Surprise trailers

`GET /api/reel?exclude=...` returns up to 8 unseen, unrated titles for the
profile whose trailer is **already cached** ([TRAILERS](TRAILERS.md)), each with
`url: /api/trailer/{key}.mp4?cached=1`. With `cached=1` the trailer route never
starts a download. When few are cached the server queues some more (YouTube
via yt-dlp, never the provider); `preparing` says how many.

## Quota

| Env | Default | |
|---|---|---|
| `AI_ASK_DAILY` | 150 | Ask questions that reach the model, rolling 24 h |
| `AI_ASK_GAP_MS` | 2500 | per profile |
| `AI_VERDICT_DAILY` | 200 | "Worth it?" notes |
| `AI_VERDICT_GAP_MS` | 1000 | per profile |

The same question from a profile is cached for 6 hours. The CLI backend adds
hourly caps ([AI_BACKEND](AI_BACKEND.md)).
