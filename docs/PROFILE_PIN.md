# Parental PIN on adult profiles

Off until one adult profile (no kid birth year) of an account has a PIN. Then,
for that account:

- Every adult profile needs a PIN-verified unlock. One without its own PIN opens
  with any other adult's.
- A locked profile is treated like no profile: `401 {error:"profile required",
  locked:true}` (HTML requests go to `/profile/pick`). This covers stored
  profile cookies and Basic Auth.
- Adding, editing and deleting profiles, and `/api/{admin,invites,users,panel}`,
  need an unlocked adult.
- Kid profiles may only play what their filtered view offers (`/api/stream`,
  download prepare): rating-checked movies / series / disk; live minus
  adult-named channels.

## API

| Call | Notes |
|---|---|
| `GET /api/profiles` | each has `locked` (needs a PIN) and `hasPin` |
| `POST /api/profile/select {id, pin}` | 403 `pin_required` / `wrong_pin`, 429 `pin_wait` + `retryAfter` (403, never 401, so old apps don't loop) |
| `PUT /api/profiles/:id/pin {password, pin}` | `pin:null` removes. Always needs the typed account password (also forgot-PIN) |
| `POST /api/profile/lock` | on "switch profile" and app cold start |
| `GET /api/profile/status` | `{pinActive, locked, profileId}`; does not extend |
| `POST /api/profile/keepalive` | about once a minute while anything plays or casts |

The unlock is the `khouch_unlock` cookie (session cookie; server stores only its
hash, `data/profile-lock.json`). It lapses 30 minutes after the last playback
signal (`/api/stream`, progress, play event, keepalive; a pause heartbeat does not count). Clients
never interrupt playback on a lapse; they show the picker once nothing plays.
PINs are scrypt hashes on the profile record. Five wrong tries start a doubling
wait (1 min to 1 h), counted per account.

## Unattended players

`AUTOMATION_PASSWORD` (env, 24+ chars) is accepted instead of the account
password at `/api/login` and in Basic Auth. Those sessions skip the PIN but
reach only search, stream, the profile list and select. Use it for Home
Assistant. `/mcp` (bearer token) is not affected.

## Not covered

Signed media URLs (`/api/transcode`, `/api/proxy`, `/api/download`) stay valid
once issued.
