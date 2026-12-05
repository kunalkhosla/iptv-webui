// Same-named titles ("The Office" US / UK / Australia) are told apart in what
// clients see: "The Office (US, 2005)". Index items keep their own name (search,
// matching and variant grouping read it); only responses carry the label.
// Also the listing side of a title override (data/tmdb-overrides.json), for
// panel listings whose own art / plot belong to a different show.
const normName = (n) => String(n || "").trim().replace(/\s+/g, " ").toLowerCase();
const yearOf = (v) => (/^(19|20)\d{2}/.exec(String(v || "")) || [null])[0];
const countryLabel = (c) => (c === "GB" ? "UK" : c || null);

// items: iterable of index items of one mode. tmdbOf(item) -> entry | null.
// Returns [{ id, raw, label, tmdbId, needsCountry }] for the ambiguous ones.
function ambiguousTitles(mode, items, tmdbOf) {
  const byName = new Map();
  for (const s of items) {
    const k = normName(s.name);
    if (!k) continue;
    let g = byName.get(k);
    if (!g) byName.set(k, (g = []));
    g.push(s);
  }
  const out = [];
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const rows = group.map((s) => {
      const t = tmdbOf(s);
      const m = t && t.source !== "no-match" && t.tmdb_id ? t : null;
      return { s, t: m, year: yearOf(m?.year) || yearOf(s.year) };
    });
    const ids = new Set(rows.map((r) => r.t?.tmdb_id).filter(Boolean));
    const years = new Set(rows.map((r) => r.year).filter(Boolean));
    if (ids.size < 2 && years.size < 2) continue;
    for (const { s, t, year } of rows) {
      const country = mode === "series" ? countryLabel(t?.origin_country) : null;
      const parts = [country, year && !s.name.includes(`(${year})`) ? year : null].filter(Boolean);
      out.push({
        id: s.id, raw: s.name,
        label: parts.length ? `${s.name} (${parts.join(", ")})` : s.name,
        tmdbId: t?.tmdb_id || null,
        needsCountry: mode === "series" && !!t && t.origin_country === undefined,
      });
    }
  }
  return out;
}

// JSON replacer: rename `name` / `title` of an object whose id AND current text
// both match an ambiguous title. Never mutates the payload.
function labelReplacer(lookup) {
  return function replacer(key, value) {
    if ((key !== "name" && key !== "title") || typeof value !== "string") return value;
    const id = this.id ?? this.series_id ?? this.stream_id;
    if (id === undefined || id === null) return value;
    return lookup(String(id), value) || value;
  };
}

// get_series_info / get_vod_info answer with the listing-level `info` replaced
// by the overriding TMDB entry's. Episodes are the listing's own files.
function overrideInfo(v, entry, { name, imageBase } = {}) {
  if (!v || !v.info || Array.isArray(v.info) || !entry) return v;
  const poster = entry.poster_path ? `${imageBase}/w500${entry.poster_path}` : "";
  const backdrop = entry.backdrop_path ? `${imageBase}/w1280${entry.backdrop_path}` : "";
  const date = entry.release_date || entry.year || "";
  const fields = {
    name: name || v.info.name,
    // The panel's rating belongs to whatever it thought the listing was.
    mpaa_rating: "", mpaa: "", age: "",
    plot: entry.plot || "", description: entry.plot || "",
    cover: poster, cover_big: poster, movie_image: poster,
    backdrop_path: backdrop ? [backdrop] : [],
    releaseDate: date, releasedate: date, release_date: date,
    rating: entry.rating != null ? String(entry.rating) : "", rating_5based: entry.rating != null ? entry.rating / 2 : 0,
    genre: (entry.genres || []).join(", "),
    cast: (entry.cast || []).map((c) => c.name).join(", "), actors: (entry.cast || []).map((c) => c.name).join(", "),
    director: (entry.directors || []).join(", "),
    youtube_trailer: entry.trailer_key || "",
    tmdb_id: entry.tmdb_id, tmdb: String(entry.tmdb_id),
  };
  const info = { ...v.info };
  // Only fields the panel sent, plus name / plot.
  for (const [k, val] of Object.entries(fields)) if (k in info || k === "name" || k === "plot") info[k] = val;
  return { ...v, info };
}

const LISTING_FIELDS = ["name", "year", "plot", "rating", "icon"];
function restoreItem(item) {
  if (!item?.panelListing) return;
  Object.assign(item, item.panelListing);
  delete item.panelListing;
}

// Same, for the index item (tiles, search, title page header). Mutates `item`.
function overrideItem(item, entry, { name, imageBase } = {}) {
  // The panel's own values, to restore when the override is cleared.
  if ((name || entry) && !item.panelListing) {
    item.panelListing = Object.fromEntries(LISTING_FIELDS.filter((k) => k in item).map((k) => [k, item[k]]));
  }
  if (name) item.name = name;
  if (!entry) return;
  item.tmdb_id = entry.tmdb_id;
  if (entry.release_date || entry.year) item.year = entry.release_date || entry.year;
  if ("plot" in item) item.plot = entry.plot || null;
  if (entry.rating != null) item.rating = String(entry.rating);
  if (entry.poster_path) item.icon = `${imageBase}/w500${entry.poster_path}`;
}

module.exports = { ambiguousTitles, labelReplacer, overrideInfo, overrideItem, restoreItem };
