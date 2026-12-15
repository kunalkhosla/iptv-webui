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

The For You signal puts the newest 25 thumbs-ups first (tagged "liked recently") and the 40 newest dislikes, so fresh answers outweigh years of history.
