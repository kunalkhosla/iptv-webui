# Two-match view (TV)

The Android TV app can play two live channels at once, side by side or big + small (cricket and a
football match, two games of one round). Both panes are ordinary live streams for the same IPTV
account; the TV uses the server's existing proxy / transcode routes. The provider has to allow two
concurrent streams (`MAX_CONCURRENT_STREAMS=2`).

## Second pane = its own slot

The admission map (`streams` in server.js) keeps one entry per owner, and a second stream from the
same owner replaces the first ("same-owner switch"). A TV's two players share one owner key (same IP,
same player user agent), so the second pane sends `X-Khouch-Pane: 2` on EVERY request it makes
(`/api/stream`, the manifest, every segment). `ownerKeyOf` appends `#p2` to the owner key for it
(lib/multiview.js), which gives the pane its own entry. Pane 1 sends nothing and is the plain owner.

- Pane 1 plays through `proxy` (so the server sees its slot), falling back to `transcode` (`q=med`).
- Pane 2 always plays `transcode` at `q=low` (480p): the saver variant on the box and in the TV's decoder.

## Never displaced by the other pane

When the cap is reached, `admitStream` asks `multiview.pickVictim`, which:

- never picks a tile preview or an already displaced entry;
- never picks the requester's own other pane while anyone else holds a slot;
- picks a background transfer (Save to Disk, a recording) before a person;
- then the oldest entry.

So pane 2 starting never kills pane 1, whatever their ages. Previews and Save-to-Disk jobs are admitted
only while nobody is watching (any viewer entry, either pane, blocks them), so neither takes the
second slot while multi-view is on.

## Asking before the second stream (`GET /api/stream/live/:id.m3u8`)

A request with `X-Khouch-Pane: 2` is checked first (`multiview.checkSecondPane`): every other viewer
whose stream was fetched in the last 30 s takes one of the cap, and both panes are the TV's own. If it
does not fit:

```json
409 { "error": "busy", "reason": "full", "cap": 2,
      "holders": [ { "name": "Living Room", "title": "India v Pakistan" }, { "name": "Another device", "title": null } ] }
```

- `reason: "full"`: every stream is taken. `holders` lists who (device names come from the phone-remote
  registry; a title is shown only if the profile may see it, like the remote's device list). The TV shows
  "Both streams are in use" and the holders; **Take one over** repeats the request with `?replace=1`,
  which skips the check; the normal "newest wins" rule then displaces the oldest OTHER device (it gets
  its usual `410 Another device started watching`).
- `reason: "cap_one"`: `MAX_CONCURRENT_STREAMS` is 1; multi-view cannot work. No take-over.
- `dev=<remote deviceId>` leaves the TV's own registry entry out of `holders`.

A third stream from another device while both panes run follows the existing rule: the newest wins and
the oldest non-multi-view-sibling entry is displaced; that pane's next request answers `410` and the TV
shows "Another device started watching. OK to take it back." on that pane only; the other pane keeps
playing.

## Kid profiles

Both streams go through `GET /api/stream/live/:id`, which already refuses a channel the profile may not
play (`403 not_allowed`). The TV picker only lists channels from the profile's own catalog, and a refused
pane shows "This channel isn't available on this profile."

## Taking a pane back

`replace=1` on a live `/api/stream` request also clears THIS device's own "displaced" tag for that pane
(`multiview.clearOwnDisplaced`, matched by the device's IP and the pane header): a displaced owner is
otherwise refused until the idle reaper clears the tag (~60 s). The next media request then admits as
usual and the cap rule displaces whoever is oldest among the OTHER devices.

## Leaving

BACK, Home, a phone-remote stop or a lifecycle stop ends both panes; the TV also posts
`/api/transcode/stop {mode:"live", id}` for both channels (the second pane with `release:true`): the transcodes stop at once and
`release` drops this device's admission entries for the channel (`multiview.releaseOwn`), so neither pane
holds a slot until the idle grace. A pane that just stops fetching (a crashed TV) is dropped by the
device's next admission once it has been idle for `LIVE_IDLE_GRACE_MS` (`dropStaleSiblings`; a paused pane stays safe until then), so a stale pane never makes a real viewer give
way to the device's own new pane.

`GET /api/streams` entries carry `pane` (1 or 2).

Tests: `tests/multiview.test.js`.
