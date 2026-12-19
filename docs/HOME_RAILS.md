# Home rails: order and budget

The server emits every rail it can; the apps' calm Home (`KNf.calmRails` on web,
`HomeMix.calm` on phone and TV) keeps Home to a handful. New discovery content must
fit the budget, not add to it.

## Server order (`GET /api/home/{movie|series}`)

1. Continue Watching, New episodes, Now on Khouch (Notify-me arrivals; camera copies never)
2. Recently watched
3. Weekly picks for you (`__rail-weekly-picks`), New for you (`__rail-new-for-you`, replaces Recently Added)
4. **For you two** (`__rail-for-you-two`), only when it applies; **replaces Tonight's pick**
5. Tonight's pick (not with For you two), For You
6. **Trending now** (`__rail-trending`, one rail; India / US toggle), Top 10 in your house, Streaming buzz, Recently Added (only without New for you), New trailers, Family, Surround
7. Watch Later, Favorites, user lists
8. Themed shelves, then Hidden gems and **one curated list** (`__rail-list-curated-<id>`, about one day in three) at the shelves' end
9. Smart rails
10. Panel category rails

## What the calm Home keeps

| Group | Rule |
|---|---|
| Always | Continue, New episodes, Now on Khouch, Recently watched, trailers, Watch Later, Favorites, Weekly picks |
| New for you | minus titles already in Weekly picks |
| For you two | always kept (it is server-gated: evening, or a partner chosen in Ask) |
| Tonight's pick | only without Weekly picks (the server already drops it for For you two) |
| For You | only when neither Weekly picks nor New for you has anything |
| Themed | at most 2: shelves and Hidden gems first, then **Trending now**, then Top 10 / Family / Surround / curated list (`__rail-list-` prefix) |
| Country and era shelves | never on Home (`__rail-geo-` is dropped); Movies / Series tabs only |
| Categories | at most 3 |

So a typical Home is: Continue, (New episodes), Weekly picks, New for you, (For you
two, evenings), up to 2 themed (a curated list takes a themed slot, never adds one),
up to 3 categories: about 8. Trending now takes a themed slot (the first of Top 10 / Family / Surround / list), never an extra one; on Home the movie and series trending rails are joined into one. The only rail added to the calm Home is For you two, and
only in the evening or for a household that picked a partner in Ask.

## Not on Home

| Feature | Where |
|---|---|
| Country and era shelves ("90s Bollywood", "Korean thrillers") | Movies / Series tabs: 4 rails per visit + "All collections by country and era" ([DISCOVER](DISCOVER.md#collections-by-country-and-era)) |
| Lists (Best Picture winners, top rated, per-language top rated) | Browse > Lists (`GET /api/curated-lists`) |
| For you two (any time) | Browse / Discover entry (`GET /api/for-you-two`) |
| Mood and time chips, "Because you watched" rails | not built: Ask's facets and refinement chips, and the reasons on Weekly picks / New for you, already cover them |

Clients need no change for the rails (`__rail-` ids, same tile shape). The Lists and
For you two entries are new client work: [DISCOVER](DISCOVER.md#lists-and-for-you-two).
