# Match alerts

A profile follows teams or keywords. The cached owner guide is scanned (no panel
traffic) for live airings; about 10 minutes before the start one Home Assistant
push goes out per match, linking to `/open/live/<channel>`.

## API

| Route | |
|---|---|
| `GET /api/match-alerts` | `{ available, follows: [{id,label}], suggestions: [label], upcoming: [{key,title,start_ts,stop_ts,live,stream_id,channel,icon,channel_count,follow}] }` |
| `POST /api/match-alerts/follows` `{label}` | At most 15 per profile. Returns the same payload |
| `DELETE /api/match-alerts/follows/:id` | Same payload |
| `GET /api/open/live/:id` | `{type:"live",id,name,icon,now,next}` for the channel page; kid profiles only get channels they browse |

Follows live in `userState.matchFollows` (server-owned). `available` is false off the owner account.

## Matching (lib/match-alerts.js)

- A trailing or leading sport word narrows a follow ("India cricket", "Arsenal soccer", "Giants football"). "Football" means American football; association football is "soccer" (see SPORTS_HUB.md).
- Team follows need an "A v B" pairing (US sports also "at" / "@") with the team as a side, at least 75 minutes long.
- Keyword follows (Formula 1, Wimbledon) need a live marker.
- Replays, highlights, previews, magazine / retro shows and old years are skipped.
- The same match across channels and spellings is one event. A listing hours away from the one most
  channels agree on (a mis-shifted guide, a same-day repeat) is ignored. Times come from the guide
  index after its offset calibration.
- Limit: a re-airing with no marker in its title, of a match never pushed, looks like a live one.

## Push

Same rule as programme reminders (`HA_URL`, `HA_TOKEN`, `HA_NOTIFY_PROFILES` / `HA_NOTIFY_SERVICE`;
owner household only). The link needs `LINK_BASE_URL` or `MCP_PUBLIC_URL`. Sent matches are kept in
`data/match-alerts.json` (one per match per service). The push fires from 10 minutes before to 5
after the start. `MATCH_TICK_MS` (default 60000) is for tests.

Channel choice: never a known-dead copy unless every copy is, then viewing health, the profile's
languages, English-language prefixes, FHD over HD over 4K, and a guide that agrees on the start.

Opening the link never plays; only the Watch button does. Kid profiles are offered only channels they browse.
