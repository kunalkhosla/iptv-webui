# Critic scores

IMDb rating, Rotten Tomatoes and Metacritic on title pages, plus "Sort by" them in Browse.
Server: `lib/scores.js`; clients: web `renderScoreBadges`, TV / phone `ScoreBadgeRow`.

## Data source

TMDB has no RT / Metacritic. [OMDb](https://www.omdbapi.com) returns `imdbRating`, `Ratings`
(Rotten Tomatoes, Metacritic) and `Metascore` for an `imdb_id` (already in the TMDB cache).
It needs a key: set **`OMDB_API_KEY`** in the server's `.env` (a free key gives 1,000 requests
a day; register at omdbapi.com/apikey.aspx). Without it everything below is a no-op and the
badge falls back to the TMDB vote average.

## Behaviour

- `GET /api/poster/:mode/:id` (the title page's payload) carries `scores: { imdb, rt, meta, tmdb }`
  (`imdb` 0-10 one decimal, `rt` / `meta` 0-100, null = unknown; `tmdb` = the TMDB average).
  It answers from memory only and never waits: a title with a stale or missing score queues a lookup
  and shows the new score on its next open (the response is HTTP-cached for 10 minutes).
- Clients show IMDb (else a "TMDB" badge while OMDb has nothing), RT %, Metacritic.
- Cache: `DATA_DIR/scores.json`, per `imdb_id`, 30 days for a found score, 7 days for "OMDb has
  nothing". One request at a time, 1.5 s apart, at most 900 a day (the rest of the 1,000 is slack);
  "Request limit reached" or an invalid key stops lookups until the next UTC day.
- Lookups come from (1) titles viewed, which go to the front, and (2) a slow background crawl
  (one title every 2 minutes, most TMDB votes first) that leaves the last 300 requests of the day
  to viewed titles. Nothing blocks a page load.
- Sorting: `GET /api/:mode/streams?sort=imdb|rt|meta&dir=desc` (the same paging as `rating`).
  `imdb` falls back to the TMDB average where OMDb has nothing; `rt` / `meta` sort unknown
  last when descending. The web Sort menu lists IMDb / Rotten Tomatoes / Metacritic for movies and series
  (not live).
- Not done: badges on tiles and detail cards, Android Browse sort menus (the server side is there).

## Tests

`tests/after-scores.test.js` (OMDb parsing, quota, no-key no-op, the sort), `tests/web-netflix.test.js`
(`KNf.scoreBadges`).
