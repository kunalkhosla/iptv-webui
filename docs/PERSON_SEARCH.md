# Person search

Typing a person's name finds the person and their titles, even partially or
slightly misspelt: "sandra bull", "Sandra Bullock", "bullock", "tom han",
"sandra bulock".

## Index

`lib/person-search.js` builds one record per person from the TMDB cache: every
matched title's cached top-billed cast (`cast[].name`, `profile_path`) and
`directors`. Names are normalized (lowercase, accents folded, punctuation to
spaces); the record keeps the person's catalog titles (`refs`) and first photo.
No TMDB call is made, so it works for every account and costs nothing per
query.

`personIndexFor(actx)` (server.js) keeps one index per account (movie, series,
disk). It is built in chunks off the request path (about 1.5 s of work for the
owner catalog, in 1000-title steps) and rebuilt when the catalog changes, or
at most every 10 min while the TMDB cache keeps changing. Until the first
build after a restart finishes, search runs without people. Titles are stored
once with their TMDB id; a person's title is used only while that stream id
still holds the same TMDB title. Match results are cached per index (300
queries), since the TV asks four endpoints per query.

## Matching (`matchPeople`)

Each query word is matched to a different word of the person's name:

| Word match | Example | Quality |
|---|---|---|
| exact | bullock / bullock | 3 |
| prefix (3+ letters, or any length for the last word) | bull / bullock | 2 |
| typo: edit distance 1 (4-6 letters) or 2 (7+) | bulock / bullock | 1.5 |
| typo in the last word while still typing it (5+ letters) | bullpc / bullock | 1 |

Prefix and typo matches only look at name words with the same first letter.
People rank by total quality (+0.5 when the words are in order, +1 for an
exact full name), then by number of catalog titles.

A lone word is a weaker signal: it needs 3+ letters, and a misspelt lone word
only finds people with 10+ titles ("matrix" does not list Lori Mattix).

### Strong match (the fold)

Only the best match can be strong:

- Several words: every word matched (no typing-typo), averaging at least a
  prefix, the last word has 3+ letters, and the person has 5+ catalog titles
  (10+ when a word is misspelt). "sandra bull", "tom han", "sandra bulock" are
  strong; "tom h" is not, nor an obscure namesake of a title ("jack ryan" with
  2 titles, "harry potter" -> Harry Porter).
- One word: an exact name word of a person with 5+ titles and at least twice
  the titles of every other match (near-miss spellings count a third).
  "bullock" (Sandra Bullock) and "ranveer" (Ranveer Singh) are strong; "smith"
  (Will vs Kevin), "tom", "devgan" (Ajay Devgn has far more titles than Anita
  Devgan) and "bull" are not.

When the best match is strong and the viewer can see at least one of the
person's titles, those titles fold into the title results:

- `/api/search/all` faceted path (several words, or facets): score 2.5, below
  exact (5), title prefix (4) and whole-word title (3) matches, above word
  prefixes (2), partial (1) and cast-only hits. Facets still apply ("sandra
  bullock 2009" -> The Proposal, The Blind Side).
- `/api/search/all` single-word path: rank 4, below whole-word title hits (5+).
- `/api/search/:mode` (TV): rank 2.5, between a contiguous title hit (3) and an
  all-words one (2); folded titles order by TMDB vote count.

So "bullet train" and "blind side" still return those titles first (no person
matches), while "sandra bull" returns Gravity, Bird Box, Ocean's Eight… instead
of Bullet / Sandler fragments.

## Responses

- `GET /api/search/all`: `people: [{name, profile}]` (up to 10; `profile` is
  a TMDB w185 URL or null) and `peopleFirst`: the fold happened, and either
  the query is the person's exact full name or no title result is named by
  the query too ("rocky" keeps Rocky first).
- `GET /api/search/people?q=` (TV): `{ q, people, peopleFirst }`. It has no
  title results to compare, so `peopleFirst` needs a strong match that is the
  exact full name or several words. Unlike `/api/search/all` it matches the
  raw query (no facet parsing), like `/api/search/:mode`.

Clients show a People row of portraits that opens the existing Person page
(`/api/person/credits?name=`, which lists acted and directed titles). The row comes first when `peopleFirst`, else
after Movies/Series (before Live).

## Gates

A person is listed only when the viewer can see at least one of their titles
(kid certs, title language for onboarded profiles). Folded titles go through
the normal search gates. `/api/person/credits` filters its catalog items by
the viewer's kid certs (its cached payload is shared across profiles).

## Also

Search titles match with a leading article dropped, so "blind side" is an
exact hit on "The Blind Side" (popularity then ranks it above a bare "Blind
Side").
