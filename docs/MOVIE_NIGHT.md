# Movie night

Three films for whoever is watching. No AI call.

| Route | |
|---|---|
| `GET /api/movie-night/options` | `{profiles:[{id,nick,avatar,kid}], active, languages:[{code,label}], runtimes:[90,120,150]}` |
| `POST /api/movie-night` `{profile_ids, max_runtime?, language?, exclude?}` | `{picks:[tile + runtime,rating,genres,plot,backdrop], wrapped}`; `exclude` = ids already shown ("three others") |

- Certs: every chosen profile AND the asking profile must allow the film (unrated is hidden from kids).
  A kid among them also keeps the films to the categories / languages that kid browses.
- Excluded: anything any chosen profile watched, started or thumbed down.
- Ranking (lib/movie-night.js): each viewer's genre / language affinity and stored For You picks,
  least-keen viewer weighted as much as the average, plus TMDB rating. Different lead genres.
- Needs TMDB metadata, so it returns nothing off the owner account.
