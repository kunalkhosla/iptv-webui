# Title overrides and same-named titles

## Listing that carries the wrong show's header
A panel listing can hold one show's files under another's name, art and plot.
Pin it in `data/tmdb-overrides.json` (read at startup; keyed by listing id, so
it survives index rebuilds and cache refreshes):

```json
{ "series:100": 2316, "series:200": { "tmdb_id": 90762, "name": "The Office" } }
```

- A number pins the TMDB title; `name` also replaces the display name; `null`
  pins "no match".
- Pinned listings take name (if given), year, plot, rating, poster, art, logo,
  cast, trailer and episode names / stills from the TMDB title. Episodes, ids
  and per-profile progress stay with the listing.
- At runtime (owner): `POST /api/admin/tmdb-override {mode,id,tmdbId,name?}`,
  `DELETE` the same. Clearing restores the panel's header fields at the next
  catalog rebuild.

## Same-named titles
Movies or series that share a display name but differ in TMDB title or year are
sent as `Name (US, 2005)` (series) or `Name (1995)` (movies). Only responses are
relabelled (`lib/title-labels.js`, a JSON replacer matching id and name); index
names, search and variant grouping are unchanged. Their title page gets the
label as text instead of logo art. Owner catalog only. TMDB `origin_country`
missing from older cache entries is fetched in the background.
