# Viewing context

One description of "now" that every recommendation shares: local date, weekday
and time of day, season, the holidays and festivals that are near or just past,
and the country. All of it is fixed server config: no device or IP location, no
per-profile location, no client permissions.

Code: `lib/viewing-context.js` (logic), `lib/holidays.js` (the table).

## Settings

Server environment only; nothing about a household belongs in the repo.

| Env | Default | |
|---|---|---|
| `HOME_TZ` | `DISK_DOWNLOAD_WINDOW_TZ` | the household time zone |
| `HOME_COUNTRY` | none | two-letter code, named to the model; southern-hemisphere countries flip the seasons |
| `HOLIDAY_SETS` | `global` | any of `global`, `us`, `in`, comma separated |
| `VIEWING_NOW` | the clock | testing only: an ISO time to pretend it is |

| Set | Holidays |
|---|---|
| `global` | New Year, Valentine's Day, Easter, Halloween, Christmas |
| `us` | Mother's Day, Father's Day, Independence Day, Thanksgiving |
| `in` | Lohri, Republic Day, Holi, Baisakhi, Raksha Bandhan, Independence Day, Navratri, Dussehra, Diwali, Gurpurab |

Lunar festival dates are a hand-checked table for 2026-2028; add years before
it runs out (a missing year means the festival is not shown, never guessed).

## Which titles are for a holiday

Only data already cached is used: films the table names (by title and year),
TMDB keywords with a fitting genre, a few title words. No TMDB or provider
request is made. Plainly Christmas or Halloween titles are also held back from
recommendations while that day is not near.

## Where it applies

Owner account (the TMDB cache is keyed by its ids). Certificates, language and
category picks, Not interested and thumbs-down apply as everywhere else.

| | |
|---|---|
| Holiday shelf (`__rail-shelf-<mode>-holiday-<n>`) | the nearest holiday with 4+ titles; a second only when its day is within 3 days. On series only when movies have none. Its id is a themed-shelf one, so the apps need no change |
| Hero | within the run-up, up to two well-rated titles for the nearest holiday lead |
| For You, Tonight's pick | matches move up a few places (more as the day nears); at most one in Tonight's pick |
| New for you, Hidden gems | the same nudge, and the reason says what it is in time for |
| Weekly picks | marked candidates and the calendar go to the model; at most two picks for a holiday |
| Search picks (docs/DISCOVER.md) | the model is given the calendar. An open question ("something for tonight") also leans the quick matches to the season; anything asked for is never overridden |
| Surprise trailers | the same nudge |
| For You, themed rails, Tonight, the assistant | the model is given the calendar |
| Browse, search, categories | untouched |

Stored AI picks are re-checked when shown: a title or shelf name for a holiday
that has passed is dropped. After `CONTEXT_VERSION` changes, the stored AI sets
are remade once (weekly sets on their next tick, the rest 8 minutes after
start), within the usual quota and back-off.
