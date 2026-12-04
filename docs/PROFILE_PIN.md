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

## Unlock from a phone

The TV's PIN pad also shows a QR code and a 4-letter code. A phone on the same
login approves it; only the TV that asked gets the unlock.

| Call | Who | Notes |
|---|---|---|
| `POST /api/unlock/request {profileId, name}` | TV | `{requestId, pollSecret, code, url, expiresIn}`. 2 min, memory only. `url` = `<LINK_BASE_URL or request origin>/open/unlock/<requestId>` |
| `POST /api/unlock/poll {requestId, pollSecret}` | TV | `pending`, or `approved` once, with the unlock and profile cookies. 410 `gone` |
| `POST /api/unlock/cancel {requestId, pollSecret}` | TV | |
| `GET /api/unlock/pending[?id=]` | phone | Open requests (id, code, TV name, profile). A kid profile gets none unless it names one |
| `POST /api/unlock/approve {requestId, pin}` or `{requestId, keyId, signature}` | phone / web | Never unlocks the caller. PIN: same checks and back-off as the pad. 403 `wrong_pin` / `unknown_key` / `key_not_for_profile` / `bad_signature`, 410 `gone` |
| `POST /api/unlock/devices {profileId, pin, publicKey, name}` | phone | Registers a fingerprint key (EC P-256, SPKI base64). `{keyId}` |
| `GET /api/unlock/devices`, `DELETE /api/unlock/devices/:keyId` | unlocked adult / that phone | |

- `pollSecret` is never in the QR code or the pending list, so seeing or scanning
  a request gives nothing.
- The code is not reused for 10 minutes, so another device cannot make a request
  that carries the code on the TV. The person approving compares the codes; the
  TV name is whatever the asking device said (printable ASCII, and it may not
  quote a code).
- Any signed-in device can use up the open-request limit and so hide the QR code;
  the PIN pad keeps working.
- The signature is SHA256withECDSA over `khouch-unlock-v1\n<requestId>\n<profileId>`.
  The private key stays in the phone's Android Keystore: biometric (strong) on
  every use, invalidated by a new fingerprint enrolment.
- Setting, changing or removing a PIN deletes the keys it authorised and voids
  approvals not yet collected.
- Any fingerprint registered on that phone can use the key, a child's included.
- `/open/unlock/<id>` is the web fallback (`public/unlock.html`, PIN only).

## Unattended players

`AUTOMATION_PASSWORD` (env, 24+ chars) is accepted instead of the account
password at `/api/login` and in Basic Auth. Those sessions skip the PIN but
reach only search, stream, the profile list and select. Use it for Home
Assistant. `/mcp` (bearer token) is not affected.

## Not covered

Signed media URLs (`/api/transcode`, `/api/proxy`, `/api/download`) stay valid
once issued.
