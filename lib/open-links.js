// Shareable title links (docs/OPEN_LINKS.md): /open/<movie|series|disk>/<id>
// and the Android App Links statement file that lets the phone app claim them.
"use strict";

const LINKABLE = new Set(["movie", "series", "disk", "live"]);

// "" when there is no public base url or the item can't have a title page.
function titleLink(base, type, id) {
  const root = String(base || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(root) || !LINKABLE.has(type) || !/^\d{1,17}$/.test(String(id))) return "";
  return `${root}/open/${type}/${id}`;
}

// ANDROID_APP_LINKS="com.example.app=AA:BB:..(32 bytes),com.other=CC:..|DD:.."
// → assetlinks.json statements. Malformed entries are dropped.
function assetLinks(raw) {
  const out = [];
  for (const part of String(raw || "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const pkg = part.slice(0, eq).trim();
    const certs = part.slice(eq + 1).split("|").map((c) => c.trim().toUpperCase())
      .filter((c) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(c));
    if (!/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(pkg) || !certs.length) continue;
    out.push({
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: certs },
    });
  }
  return out;
}

module.exports = { titleLink, assetLinks };
