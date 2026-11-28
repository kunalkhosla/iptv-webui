# Title-logo art: server contract

Netflix-style title treatment: the film's own transparent-PNG logo, shown
instead of the plain-text title on hero/detail screens.

- Source: TMDB `images.logos`, fetched with the normal detail call
  (`append_to_response=...,images` + `include_image_language=en,null`), so no
  extra request per title. When that finds none and the title's original
  language is not English, `logo` is left unset so the lazy fill asks again
  with `en,<original>,null`.
- Selection (`lib/title-logos.js` `pickLogo`): PNG only, width >= 150; English
  first, then the original language, then language-null; then highest
  `vote_average`, then width. A non-English title resolved to none is stamped
  `logo_orig: true`; older `logo: null` entries without it (from the en,null-only
  lookup) count as unresolved and are looked up again on demand.
- Stored on the TMDB cache entry as `logo` (just the file_path string, e.g.
  `"/abc123.png"`; `null` = checked, none available; key absent = not yet looked up).
- Backfill: `backfillLogos` fetches `/{movie|tv}/{id}/images` for library titles
  whose entry has no `logo` key, 300 ms apart, max 300 titles per run, 8 min after
  is no longer scheduled: logos are filled on demand when a title is opened (waits <=1 s so the first view shows it). Owner can trigger `POST /api/admin/backfill-logos`.

## API (additive; clients ignore unknown fields)

- `GET /api/poster/:mode/:id` -> `logo`: `"https://image.tmdb.org/t/p/w500<file_path>"` or `null`.
- `GET /api/home/:mode` -> each `hero[]` item gets `logo` (same URL or `null`).
  Rail tiles do not carry it. Hero items that carry a logo come first.

Logos are often white or black lettering with transparency; clients should show
them on a scrim/dark area and fall back to the text title when `logo` is null.

## Lazy fill

`/api/poster` also fills a missing `logo` on demand, fire-and-forget (the
response never waits; the logo appears on the next poster fetch). Gate: one
TMDB call per 300 ms globally, one in flight per tmdb_id, 5 min cooldown per id
after a failure. A burst of poster hits therefore resolves a few titles per
second; the rest wait for the cron backfill. Persistence is coalesced (one
cache save per 45 s), never per fill. `disk:` entries are treated as movies
unless stamped `tmdb_kind: "series"`.

## Hero warm-up

`/api/home/:mode` (movie / series / disk, owner catalog only) queues a logo
lookup for up to 24 hero candidates whose `logo` was never resolved
(`warmHeroLogos`: one at a time through the same lazy gate, max 48 queued), so
the next home load carries them. When none of the 8 shown heroes has a logo yet
it waits <= 1 s for the first one's (skipped while that title's lookup is in
flight or cooling down after a failure, and for `x-khouch-internal` calls).

## Hero selection

VOD heroes (`lib/hero-pick.js`) only take titles with a confident TMDB match (a
backdrop plus >= 60% of the stream title's words, ignoring language / dub tags,
in one TMDB name, or a compact fuzzy match; installment numbers must agree; not
the plausibility guard's lenient zero-overlap pass) and a sane name: no `SxxEyy` / `Ep 12` / `Episode 123`,
dotted or dated release names (`AEW.Dynamite.2020.09.09`), `(... Full ...)` /
stage-drama / `|` upload names, or long names with a comma cast list after " - ". Each
category is scanned up to 30 items for its 5. Titles TMDB has no logo for
(`logo: null`) rank after the rest; the daily shuffle, kid-cert and adult rules
are unchanged. When nothing confident survives those filters (no TMDB data yet,
a kid profile's certs) the hero falls back to sane-named titles (5 per category).
Member accounts get the name check only (tmdbCache is the owner catalog's). The
cold wait is skipped for 5 min after any logo-fetch failure or while one has
been in flight over 1 s. Clients' mixed Home heroes come from these lists.
