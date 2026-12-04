# Top 10 in your house

Replaces "Popular in your house". The household's own viewing over the last 30 days
(lib/top10.js): most profiles first, then most recent.

- `/api/home/{movie,series}`: rail `{title:"Top 10 in your house", category_id:"__rail-top10", numbered:true}`
  whose tiles carry `rank`.
- `/api/home/movie` also has `house_top10`: movies + series in one list (tiles carry `mode`), for the
  apps' mixed Home tab.
- Gated per viewing profile (kid certs strictly, title language, no camera copies), then numbered.
  Hidden under 5 titles.
