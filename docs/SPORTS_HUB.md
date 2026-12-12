# Sports hub

"Live now: Cricket / Soccer / Football / ..." rows on Live and Home, and a Sports hub screen
(live now, starting soon, later, and the profile's followed teams). Built from the cached guide
and the match-alert code: no extra panel traffic, nothing plays until the viewer taps.

## API

`GET /api/sports` ->

```json
{ "available": true, "canRecord": true,
  "sections": [{ "sport": "cricket", "label": "Cricket", "live": [item], "soon": [item], "upcoming": [item] }],
  "rails": [{ "sport": "cricket", "title": "Live now: Cricket", "items": [item] }],
  "favourites": [item] }
```

`item` is the match-alerts tile (`GET /api/match-alerts` `upcoming`) plus `sport`:
`{ key, title, start_ts, stop_ts, live, stream_id, channel, icon, channel_count, sport }`.

- `sections` follow a fixed list: Cricket, Soccer (association football), Football (American), Basketball,
  Baseball, Tennis, Rugby, Racing, Golf, Hockey, Boxing / UFC, Other sports (kabaddi, badminton, AFL and any
  sports-channel pairing); empty ones left out. They are ordered by live count, then that fixed order (`rails` too).
  `sport` keys: `cricket soccer football basketball baseball tennis rugby racing golf hockey combat other`.
  `live`: on air now,
  most widely carried first; `soon`: starts within 3 hours; `upcoming`: the next 48 hours. 12 per list.
- `rails`: one per section that has something live now, 10 tiles each. The Live tab shows them above the
  guide, Home above its rails; the Sports hub button sits on the first one.
- `favourites`: the profile's match-alert follows (same tiles as the "Upcoming matches" row).
- `available` is false off the owner account (the guide is the owner's) and with no profile.
- `canRecord`: whether this profile may record (see `docs/RECORD_LIVE.md`).

## What counts

`lib/match-alerts.js` `findSportEvents`: any guide programme that names a sport (or sits on a channel named
like a sports channel) and is a live-looking pairing "A v B" of at least 75 minutes, or carries a live marker
for at least 45 minutes. Replays, highlights, previews, magazine shows and old years are skipped, the same
rules as match alerts; the same match on several channels is one tile (`channel_count`). Cached with the
guide for 5 minutes.

The channel on a tile is the best copy: not a known-dead one, then viewing health, the profile's languages,
English-language prefixes and picture quality (the match-alert choice). Opening a tile shows the channel
page; only Watch plays.

## Kids

Kid profiles get the same endpoint, but only channels they browse (their language / category filter) and
never adult-named ones (`kidLiveOk`). `canRecord` is false for them.

## Clients

Web: `public/sports.js`. TV and phone/tablet: see the companion repo's CLAUDE.md ("Sports hub").

## Soccer vs Football

`lib/match-alerts.js` `sportsIn`: "football" alone is ambiguous (UK / SA / Indian guides mean soccer). League and
cue words decide first: Premier League, LaLiga, Serie A, UEFA, MLS, EFL, ISL ... -> `soccer`; NFL, NCAA / college football,
CFL, Super Bowl, "(Monday|Thursday|Sunday) Night Football", Football Night in America, RedZone, bowl games -> `football`.
A bare "Football" with neither falls back to the channel: US / Canadian sports networks (ESPN, FS1, CBS, NBC, TSN,
Sportsnet, `US|` / `CA|` prefixes) -> `football`, everything else (and any UK / SA / bein / DAZN / Sony channel) -> `soccer`.
AFL / Gaelic football are `other`. Boxing / racing named only in a programme's description on a non-sports channel
(documentaries) is not an event.

Follows are free text with an optional sport word ("Arsenal soccer", "Giants football"). Profile state carries
`matchFollowsV: 2`; profiles loaded without it have their saved "football" follows rewritten to "soccer" once
(`migrateFollowSports`), and "american football" to "football".
