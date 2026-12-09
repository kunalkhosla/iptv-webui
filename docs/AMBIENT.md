# Ambient mode (TV)

After a while with no key press, no playback and a browse screen up, the TV app shows
a slow full-screen slideshow of artwork from the library. This is the server's part:
one lightweight list of artwork per profile.

## API

`GET /api/ambient?source=recommended|continue|everything` ->
`{ source, items: [{ mode, id, name, year, rating, us_cert, tagline, reason, backdrop, poster, logo }] }`

- `recommended` (default): the profile's Home hero, Continue Watching, For You, Tonight's pick,
  Weekly picks, New for you, Hidden gems and themed shelves.
- `continue`: Continue Watching only.
- `everything`: every Home rail of the profile (movies and series), hero included.
- An unknown `source` is `recommended`. At most 36 items, movies and series interleaved, a new
  order on every refresh; a title appears once.
- `backdrop` is the TMDB w1280 image (the size the hero uses, so the TV often has it cached),
  `poster` is w342; either can be null, never both. `reason` is the weekly-pick line, if any. `logo` is the title-logo PNG (same URL the hero uses) when the cache already holds one, else null; nothing is fetched for it.
- Nothing is fetched from TMDB or the panel: art paths come from the TMDB cache already on
  disk, and a title without cached art is left out.

## Who sees what

The list is built from the profile's own `/api/home/movie` and `/api/home/series` (a loopback
call), so language, category, "Not interested" and variant rules are exactly Home's. A kid
profile additionally has to pass the cert allow-list on the cached TMDB certificate; a title
with no certificate never appears. Disk and live items are never listed.

Cached per profile and source for 10 minutes (in memory); the TV asks once when the show
starts. No setting on the server.
