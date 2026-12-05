// The real client address behind our own proxies (docs/LOGIN_LIMIT.md).
// Forwarding headers are believed only when they come from a listed proxy.

"use strict";

const net = require("node:net");
const dns = require("node:dns").promises;

const REFRESH_MS = 30_000;

function normalize(raw) {
  let ip = String(raw || "").trim().toLowerCase();
  if (ip.startsWith("::ffff:") && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  return net.isIP(ip) ? ip : "";
}

// A comma-separated list of addresses, CIDRs and host names (a Docker service
// name, say). Names are re-resolved, since container addresses change.
function addressList(spec, lookup) {
  const fixed = new net.BlockList();
  const names = [];
  const resolved = new Map(); // name -> [address]
  const type = (ip) => (net.isIPv6(ip) ? "ipv6" : "ipv4");
  for (const item of String(spec || "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [addr, bits, extra] = item.split("/");
    if (!net.isIP(addr)) { names.push(item); continue; }
    try {
      if (bits === undefined) fixed.addAddress(addr, type(addr));
      else if (extra === undefined && /^\d+$/.test(bits) && Number(bits) > 0) fixed.addSubnet(addr, Number(bits), type(addr));
      else throw new Error("bad prefix");
    } catch { console.warn(`[client-ip] ignoring "${item}"`); }
  }
  return {
    has: (ip) => !!ip && (fixed.check(ip, type(ip)) || [...resolved.values()].some((l) => l.includes(ip))),
    hasNames: names.length > 0,
    async refresh() {
      await Promise.all(names.map(async (name) => {
        try {
          const found = await lookup(name, { all: true });
          resolved.set(name, found.map((a) => normalize(a.address)));
        } catch (e) {
          // Keep the last good addresses: a DNS blip must not drop a proxy.
          console.warn(`[client-ip] cannot resolve "${name}": ${e.code || e.message}`);
        }
      }));
    },
  };
}

// proxies: reverse proxies whose X-Forwarded-For is believed.
// tunnels: peers (a cloudflared) whose CF-Connecting-IP is believed.
function createClientIp({ proxies = "", tunnels = "", lookup = dns.lookup, refreshMs = REFRESH_MS } = {}) {
  const proxy = addressList(proxies, lookup);
  const tunnel = addressList(tunnels, lookup);
  const refresh = () => Promise.all([proxy.refresh(), tunnel.refresh()]);
  const ready = refresh();
  if (proxy.hasNames || tunnel.hasNames) setInterval(refresh, refreshMs).unref();

  function clientIp(req) {
    let current = normalize(req.socket?.remoteAddress) || "unknown";
    const chain = String(req.headers["x-forwarded-for"] || "").split(",");
    // Walk from the connection back through our own hops; stop at the first stranger.
    for (;;) {
      if (tunnel.has(current)) {
        const cf = normalize(req.headers["cf-connecting-ip"]);
        if (cf) return cf;
        if (!proxy.has(current)) return current;
      } else if (!proxy.has(current)) {
        return current;
      }
      const previous = normalize(chain.pop());
      if (!previous) return current;
      current = previous;
    }
  }
  clientIp.ready = ready;
  return clientIp;
}

module.exports = { createClientIp, normalize };
