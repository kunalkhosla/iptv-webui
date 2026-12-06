# Named lists, send-to, and the play queue

Besides Watch Later and Favorites, each profile can keep named lists ("Movie night", "Kids weekend", "Cricket"),
send titles to another profile or to a household list, and queue titles to play one after another.
Pure logic is `lib/lists.js`; storage and gating are in `server.js`. Web UI: `public/lists.js`.

## State

| What | Where | Notes |
|---|---|---|
| A profile's lists | `userState.lists`: `[{id,name,home,at,items:[{mode,id,at}]}]` | up to 30 lists x 500 titles, newest first; names unique per profile, case-insensitive; "Watch Later", "Favorites" and "Shared" are taken |
| The play queue | `userState.queue`: `[{qid,mode,id,season?,episode?,at}]` | up to 100; the same title or episode queued twice moves instead of duplicating |
| The household list | `data/shared-lists.json`, one per login (`{ "<userId>": {items} }`) | every profile of the login sees and edits it |

`lists` and `queue` are server-owned: they are not in `/api/bootstrap` and `PUT /api/user-state` never touches them.
Modes are `movie`, `series`, `disk` (not live). A queue entry is a movie / disk file, a series (the continue /
next episode, as the title page's Play button picks it) or one episode (`season` + `episode`).

## API

All need a selected profile (`401 {error:"profile required"}` otherwise). Tiles are the usual `vodTile` shape plus `mode`.

| Call | Notes |
|---|---|
| `GET /api/lists` | `{lists:[{id,name,home,count}], shared:{id,name,count}, queue:{count}}`; counts are what this profile may see |
| `GET /api/lists/{id}` , `/api/lists/shared` | `{id,name,home,shared,total,items:[tile+added_at]}` |
| `GET /api/lists/for/{mode}/{id}` | `{lists:[ids], shared, queued}`: where a title already is |
| `POST /api/lists {name, mode?, id?}` | 201 `{id,name,home,count}`; with `mode`+`id` the list starts with that title. 409 `name taken`, 400 `too many lists` |
| `PATCH /api/lists/{id} {name?, home?}` | rename and / or show on Home. 409 `name taken` |
| `DELETE /api/lists/{id}` | |
| `PUT /api/lists/order {ids}` | order of the lists |
| `POST /api/lists/{id\|shared}/items {mode,id}` | `{ok,added}`. 404 when the title is gone or this profile may not see it, 409 `list full` |
| `DELETE /api/lists/{id\|shared}/items/{mode}/{itemId}` | |
| `PUT /api/lists/{id\|shared}/order {keys:["movie:1",…]}` | order of the titles; unnamed ones follow |
| `GET /api/lists/send-targets` | `{shared:true, profiles:[{id,nick,avatar,kid,locked}]}`: the other profiles of this login, PIN-locked ones left out unless this request holds a parent unlock |
| `POST /api/lists/send {mode,id,to}` | `to` = `"household"` (the shared list) or a profile id (that profile's Watch Later, newest first). 422 `not_suitable` when that profile's kid certs refuse the title, 403 `locked_profile` for a PIN-locked adult without a parent unlock, 404 unknown profile |
| `GET /api/queue` | `{total, items:[{qid,mode,id,season,episode,tile}]}` |
| `POST /api/queue {mode,id,season?,episode?,position:"next"\|"end"}` | 201 `{ok,qid,total}`; 409 `queue full` |
| `PUT /api/queue/order {qids}` | |
| `POST /api/queue/advance` | takes the first entry this profile may still see off the queue: `{entry|null, remaining}`. Entries it may not see are dropped on the way |
| `DELETE /api/queue/{qid}` , `DELETE /api/queue` | one / all |

## Gating

- Everything is gated when read, for the asking profile: a title a kid profile may not see (`makeKidsBlocker`) is
  absent from lists, counts, the queue and `advance`, and cannot be added.
- Sending checks the TARGET profile's certs, not only the sender's. Sending needs the target to be on the same
  login. A PIN-locked adult target needs `req.parentUnlocked` (a kid profile cannot send to a locked adult).
- Sent titles are protected from a stale client's whole-list `PUT /api/user-state` the same way MCP adds are
  (`notePendingListAdd`).

## Home

A list with `home:true` is a rail on the profile's Home for each mode that has titles of it: title = the list
name, `category_id` = `__rail-list-<id>`, so "See all" is the ordinary `/api/home/{mode}?rail=` path.

## Play queue behaviour

When a title ends (movie, episode, disk file) the clients call `POST /api/queue/advance` and play the entry, ahead
of the next episode and of autoplay settings. Nothing queued: the usual next-episode rules. Live never advances.
The player shows the queue (web: "Queue n" button, phone: top-row "Queue n", TV: Options > Play queue).

## Clients

| Client | Add to list / queue / send | Lists + queue screens | Queue in player |
|---|---|---|---|
| Web | title page "Lists…", right-click or long-press on a tile | Settings > My lists… | player bar "Queue n" |
| Phone / tablet | title More sheet "Lists and queue", long-press on a tile | Settings > My lists | top-row "Queue n" |
| TV | title page "Lists", hold OK on a tile | Library > My Lists | Options > Play queue |
