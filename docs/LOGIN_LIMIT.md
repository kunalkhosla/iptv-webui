# Login limit

Wrong account passwords are slowed on every place that checks one: `/api/login`,
Basic Auth on any route, and setting or removing a profile PIN. Code:
`lib/login-throttle.js`, `lib/client-ip.js`.

- 5 different wrong passwords for one username from one address, or 20 over all
  usernames, start a wait: 30 s, 2 min, 10 min, 30 min, then 1 h per further
  try. Forgotten after 12 quiet hours. IPv6 counts per /64.
- More than 30 wrong passwords in an hour from anywhere: an address that has not
  signed in gets one wrong try before waiting. The right password is never held
  up by this.
- One IPv6 /48 gets 40 wrong passwords before the same waits.
- Repeating the same wrong password is not hashed or counted again.
- A login that already worked from an address keeps working there during a wait.
- Existing sessions and `/mcp` tokens are not password checks.
  `AUTOMATION_PASSWORD` is never held back.
- While waiting the answer is `429` with `Retry-After`.
- State is in memory; a restart clears it.
- Guessing spread over very many addresses is only slowed, not stopped. A long
  password is the defence against that.

## Client address

Forwarding headers are ignored unless they come from a listed proxy.

| Variable | Believed from these peers |
|---|---|
| `TRUSTED_PROXIES` | `X-Forwarded-For` |
| `TRUSTED_TUNNELS` | `CF-Connecting-IP` |

Each is a comma-separated list of addresses, CIDRs or host names, for example
`TRUSTED_PROXIES=traefik` and `TRUSTED_TUNNELS=cloudflared`. Behind a proxy
with neither set, everyone shares the proxy's address, so one person guessing
delays new sign-ins for all.
