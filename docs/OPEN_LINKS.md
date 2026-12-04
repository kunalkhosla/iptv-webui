# Title links

`<origin>/open/<movie|series|disk|live>/<id>` opens a title or channel page. Never plays by itself (live: see MATCH_ALERTS.md).

| Piece | Behaviour |
|---|---|
| `GET /open/:type/:id` | SPA shell. Signed out: `/login?next=`; no profile: `/profile/pick?next=` (only `/open/` paths are honoured) |
| `GET /api/open/:type/:id` | The item for the active profile; unknown and kid-blocked are the same 404; 503 while the index loads |
| `GET /open/unlock/:id` | Approve a TV unlock (PROFILE_PIN.md); not a title |
| `GET /.well-known/assetlinks.json` | Public. Built from `ANDROID_APP_LINKS`; 404 when unset |
| MCP | Movie / series / disk results carry `link` when `LINK_BASE_URL` (or `MCP_PUBLIC_URL`) is set |
| Phone app | `autoVerify` intent filter for `/open/` on its link host; needs assetlinks to match its signing certificate |

The kid check is strict: an uncertified title that Home shows via the kid-category soft "G" is still
refused by a link.

The phone app signs with the repo's `keystore/debug.keystore`, so the fingerprint is the same for every
build: `keytool -list -v -keystore keystore/debug.keystore -storepass android`.
