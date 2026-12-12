"use strict";
// Match alerts (docs/MATCH_ALERTS.md): pure logic. A profile follows teams or
// keywords; the cached guide is scanned for live airings, the same match on
// many channels is one event. Storage, channel choice and pushes live in
// server.js. Nothing here (or there) opens a stream.

const MIN = 60e3;
const HOUR = 3600e3;
const MAX_FOLLOWS = 15;
const MIN_MATCH_MS = 75 * MIN;      // shorter "matches" are highlight packages
const MAX_EVENT_MS = 10 * HOUR;
const CLUSTER_MS = 90 * MIN;        // channels start the same match within this
const SHIFTED_MS = 12 * HOUR;       // a smaller cluster this close is a mis-timed / repeat listing
const ALERT_LEAD_MS = 10 * MIN;
const ALERT_LATE_MS = 5 * MIN;
const SAME_MATCH_MS = 14 * HOUR;    // one push per match (back-to-back days still alert)
const REPEAT_MS = 4 * 24 * HOUR;    // later days of a Test / unmarked re-airings of a pushed match
const SENT_KEEP_MS = 7 * 24 * HOUR;

const SUGGESTIONS = [
  "India cricket", "Liverpool", "Arsenal", "Manchester United", "Manchester City",
  "Real Madrid", "Barcelona", "Formula 1", "Wimbledon", "IPL", "New York Giants", "New York Knicks",
];

const norm = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
const words = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const hasPhrase = (hay, needle) => needle !== "" && ` ${hay} `.includes(` ${needle} `);

// Team spellings: alias -> canonical (applied to whole sides and follow terms).
const ALIASES = {
  "man utd": "manchester united", "man united": "manchester united", "manchester utd": "manchester united",
  "man city": "manchester city", spurs: "tottenham", "tottenham hotspur": "tottenham",
  "wolverhampton wanderers": "wolves", "newcastle united": "newcastle", "west ham united": "west ham",
  barca: "barcelona", "fc barcelona": "barcelona",
  "brighton hove albion": "brighton", "brighton and hove albion": "brighton", "nottingham forest": "nottm forest",
  "afc bournemouth": "bournemouth", "leeds united": "leeds", "leicester city": "leicester",
  ind: "india", aus: "australia", eng: "england", pak: "pakistan", nz: "new zealand",
  sa: "south africa", wi: "west indies", sl: "sri lanka", ban: "bangladesh", afg: "afghanistan",
};
// Keyword follows with other spellings.
const KEYWORD_ALIASES = {
  "formula 1": ["formula 1", "formula one", "f1", "grand prix"],
  f1: ["formula 1", "formula one", "f1", "grand prix"],
  ipl: ["ipl", "indian premier league"],
  "new york giants": ["new york giants", "ny giants"],
  "new york knicks": ["new york knicks", "ny knicks", "knicks"],
};
// Same words, something else entirely.
const KEYWORD_NOT = {
  "formula 1": /\b(moto ?gp|moto ?[23e]|motorcycl\w*|speedway|darts|snooker|greyhounds?|horse|equestrian)\b/,
  f1: /\b(moto ?gp|moto ?[23e]|motorcycl\w*|speedway|darts|snooker|greyhounds?|horse|equestrian)\b/,
  wimbledon: /\b(afc wimbledon|football|soccer|league (one|two)|efl)\b/,
};

// Sport keys: cricket, soccer (association football), football (American), basketball, baseball,
// tennis, rugby, racing, golf, hockey, combat (boxing / UFC / wrestling), kabaddi, badminton, other.
// A bare "football" is not in this table: it means soccer or American football by context (sportsIn).
const SPORTS = {
  cricket: /\b(cricket|boxing day test|t20i?|odi|test match|\d(?:st|nd|rd|th) (?:test|t20i?|odi)|ipl|indian premier league|big bash|the ashes|willow|psl|pakistan super league|sa20|ilt20|caribbean premier league)\b/,
  soccer: /\b(soccer|premier league|epl|la ?liga|serie [ab]|bundesliga|ligue [12]|champions league|europa league|conference league|fa cup|carabao|(?:efl|carabao|scottish) league cup|community shield|efl|mls|nwsl|copa (?:america|del rey|libertadores|sudamericana|italia|do brasil)|uefa|fifa|concacaf|uefa nations league|eredivisie|primeira liga|liga mx|saudi pro league|indian super league|isl|scottish premiership|spfl|coppa italia|dfb pokal|women'?s super league|fa wsl)\b/,
  football: /\b(nfl|american football|canadian football|ncaaf|ncaa football|college football|college football playoff|cfp|cfl|ufl|usfl|xfl|super bowl|pro bowl|redzone|gridiron|(?:monday|thursday|sunday|saturday) night football|(?:big ten|sec|acc|big 12|pac 12|high school) football|college gameday|football night in america|(?:rose|orange|sugar|cotton|fiesta|peach|gator|citrus) bowl|bowl game)\b/,
  hockey: /\b(hockey|nhl|pwhl|khl|iihf)\b/,
  tennis: /\b(tennis|wimbledon|atp|wta|us open|french open|australian open|roland garros|davis cup|laver cup|billie jean king cup|tennis grand slam)\b/,
  basketball: /\b(basketball|nba|wnba|euroleague|ncaab|march madness|fiba)\b/,
  baseball: /\b(baseball|mlb|npb|kbo)\b/,
  racing: /\b(formula (?:1|one|2|3|e)|f1|f2|grand prix|moto ?gp|nascar|indycar|wrc|motorsports?|supercars|le mans|dtm)\b/,
  combat: /\b(boxing(?! day)|ufc|mma|wwe|aew|wrestling|bellator|one championship|kickboxing)\b/,
  volleyball: /\b(volleyball)\b/,
  kabaddi: /\b(kabaddi)\b/,
  badminton: /\b(badminton)\b/,
  golf: /\b(golf|pga|lpga|liv golf|ryder cup|masters (?:golf|tournament)|augusta|the open championship)\b/,
  rugby: /\b(rugby)\b/,
  // Football codes that are neither soccer nor American football.
  other: /\b(afl|gaa|gaelic football|australian rules|aussie rules|australian football)\b/,
};
// The fixed order sports are listed in (after the live count), and the hub's section labels.
// kabaddi / badminton / other share the "other" section.
const SPORT_GROUPS = [["cricket", "Cricket"], ["soccer", "Soccer"], ["football", "Football"], ["basketball", "Basketball"],
  ["baseball", "Baseball"], ["tennis", "Tennis"], ["rugby", "Rugby"], ["racing", "Racing"], ["golf", "Golf"],
  ["hockey", "Hockey"], ["combat", "Boxing / UFC"], ["other", "Other sports"]];
const SPORT_WORDS = { cricket: "cricket", soccer: "soccer", football: "football", hockey: "hockey", tennis: "tennis",
  basketball: "basketball", baseball: "baseball", kabaddi: "kabaddi", badminton: "badminton", golf: "golf", rugby: "rugby" };
const CRICKET_NATIONS = new Set(["india", "australia", "england", "pakistan", "new zealand", "south africa", "west indies",
  "sri lanka", "bangladesh", "afghanistan", "ireland", "zimbabwe", "netherlands", "scotland", "nepal", "usa", "namibia", "oman", "uae"]);

// Not a live match.
const NOT_LIVE_RE = /\b(retro|match of the day|full match|rerun|replay|highlights?|hls|h\/l|classics?|rewind|reloaded|review|preview|build ?up|magazine|show|stories|story|documentary|encore|repeat|re ?run|best of|greatest|recap|weekly|round ?up|countdown|rewatch|delayed|deferred|as live|archive|flashback|memories|moments|analysis|talk|news|press conference|pre ?match|post ?match|inside|legends|season review|goals of)\b/;
const LIVE_RE = /(^|[^a-z])live([^a-z]|$)/;
// Guides decorate titles with superscript flags ("\u1d38\u1da6\u1d5b\u1d49", "\u1d3a\u1d49\u02b7").
const SUPER_RE = /[\u02b0-\u02ff\u1d00-\u1dbf\u2070-\u209f]+/g;
const US_SPORTS = ["football", "basketball", "baseball", "hockey"];

function followId(label) {
  return words(label).replace(/ /g, "-").slice(0, 48);
}
function cleanLabel(raw) {
  return String(raw ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
}
function normalizeFollows(list) {
  const out = [];
  const seen = new Set();
  for (const f of Array.isArray(list) ? list : []) {
    const label = cleanLabel(typeof f === "string" ? f : f?.label);
    const id = followId(label);
    if (!id || words(label).length < 2 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label });
    if (out.length >= MAX_FOLLOWS) break;
  }
  return out;
}

// One-time key migration for follows saved when "football" meant soccer: "Arsenal football" -> "Arsenal
// soccer", "NFL american football" -> "NFL football". Run once per profile (server.js matchFollowsV).
function migrateFollowSports(list) {
  // Only a plain "football" meaning soccer: "Canadian football", "NFL football", "Gaelic football" stay as they are.
  const fix = (l) => {
    const t = String(l ?? "");
    if (/\b(nfl|ncaa|cfl|american|canadian|gaelic|night|australian|aussie|flag|arena|college|fantasy|afl)\b/i.test(t)) return t.replace(/\bamerican football\b/gi, "football");
    if (/^\s*football\s*$/i.test(t)) return t;
    return t.replace(/\bfootball\b/gi, "soccer");
  };
  return (Array.isArray(list) ? list : []).map((f) => (typeof f === "string" ? fix(f) : { ...f, label: fix(f?.label) }));
}

// "India cricket" -> { terms: ["india"], sport: "cricket" }.
function parseFollow(label) {
  let w = words(label).replace(/\bamerican football\b/, "football");
  let sport = null;
  const parts = w.split(" ");
  const i = parts.findIndex((p) => SPORT_WORDS[p]);
  if (i >= 0 && parts.length > 1) {
    sport = SPORT_WORDS[parts[i]];
    parts.splice(i, 1);
    w = parts.join(" ");
  }
  const canon = ALIASES[w] || w;
  return { term: canon, keywords: KEYWORD_ALIASES[canon] || [canon], sport, not: KEYWORD_NOT[canon] || null };
}

function canonTeam(raw) {
  let t = words(raw)
    .replace(/\b(\d+(?:st|nd|rd|th)|t20i?|odi|test|day \d+|match ?day|round \d+|week \d+|gw ?\d+|md ?\d+|match \d+|game \d+|final|semi ?final|quarter ?final|series|trophy|cup|live|hd)\b.*$/, "")
    .replace(/\b(fc|afc|cf)\b/g, " ").replace(/\s+/g, " ").trim();
  return ALIASES[t] || t;
}

const VS_RE = /\s(?:v|vs|vs\.|versus)\s/i;
// The two sides of "Premier League: Liverpool v Arsenal - Matchday 4", or null.
function matchupOf(text, us = false) {
  const segs = String(text || "").split(/\s*(?:[:|(),;\[\]]|\s[-–—]\s|[–—]|\.\s)\s*/);
  for (const seg of segs) {
    // US listings write "Giants at Cowboys".
    const parts = ` ${seg} `.split(us ? /\s(?:v|vs|vs\.|versus|at|@)\s/i : VS_RE);
    if (parts.length !== 2) continue;
    const a = canonTeam(parts[0].replace(/^\s*live\b/i, ""));
    const b = canonTeam(parts[1]);
    if (a && b && a !== b && a.split(" ").length <= 5 && b.split(" ").length <= 5) return [a, b];
  }
  return null;
}

// A side is the followed team: "india", "india women", "liverpool".
const sideIs = (side, term) => side === term || side === `${term} women` || side === `${term} men`;

// Channels whose bare "Football" is American (US / Canadian sports networks), and the ones whose is soccer.
const US_CHANNEL_RE = /\b(nfl|redzone|espn\d?|fs[12]|fox sports|cbs sports|nbc sports|nbcsn|nesn|btn|big ten network|sec network|acc network|pac 12|msg|bally|tsn\d?|sportsnet)\b/;
const SOCCER_CHANNEL_RE = /\b(sky|bt sport|tnt sports?|bein|dazn|eurosport|premier sports|supersports?|dstv|sony ten|star sports|ptv|laliga|mutv|lfctv|golazo|telemundo|univision|tudn|deportes|brasil|argentina|mexico|fox footy)\b/;
// Country prefix of "US| ESPN" / "MEX| Fox Sports": US and CA lean American, any other prefix leans soccer.
const COUNTRY_PREFIXES = new Set("us usa ca uk gb ie au nz in pk bd lk za mx br ar es pt fr de it nl tr ae sa ar lat latam eu mex bra arg esp ger ita fra por".split(" "));
const channelLeansUS = (name) => {
  const ch = norm(name);
  const pre = ch.match(/^\s*([a-z]{2,3})\s*(?:[|:\-]|\s{2})/);
  if (pre && COUNTRY_PREFIXES.has(pre[1])) return pre[1] === "us" || pre[1] === "usa" || pre[1] === "ca";
  return US_CHANNEL_RE.test(ch) && !SOCCER_CHANNEL_RE.test(ch);
};
// A follow's sport word against an airing's sports: a typed "football" also takes soccer (UK habit); "soccer" also
// takes a bare "football" that only a US channel made American (sportsIn sets .bare).
const hasFollowSport = (sports, want) => sports.has(want) || (want === "football" && sports.has("soccer")) || (want === "soccer" && sports.bare === true);
// The sports a text names. "Football" alone is soccer, except on a US / Canadian channel (American
// cues are in SPORTS.football); a league name settles it either way.
function sportsIn(text, channelName = "") {
  const out = new Set();
  for (const [k, re] of Object.entries(SPORTS)) if (re.test(text)) out.add(k);
  // "Indian Premier League" is cricket; "Premier League Darts" is not soccer.
  if (/\b(indian premier league|premier league (darts|snooker|poker|rugby|bowls))\b/.test(text)) out.delete("soccer");
  if (out.has("tennis") && out.has("golf") && !/\b(tennis|atp|wta)\b/.test(text)) out.delete("tennis");
  if (/\bfootball\b/.test(text) && !out.has("football") && !out.has("other") && !out.has("rugby") && !out.has("hockey")) {
    const ch = norm(channelName);
    if (out.has("soccer")) { /* a league names it */ }
    else if (channelLeansUS(channelName) && !SOCCER_CHANNEL_RE.test(ch)) { out.add("football"); out.bare = true; } // from the channel alone
    else out.add("soccer");
  }
  // An American cue beside "football" ("NFL football"): not soccer.
  if (out.has("football") && out.has("soccer") && !/\bsoccer\b/.test(text)) out.delete("soccer");
  return out;
}

// Does this programme air the followed team / keyword, live?
// p = { title, desc, start, stop }. Returns { matchup, key, name, live } or null.
function matchProgramme(parsed, p, channelName = "") {
  const flagged = String(p.title || "");
  const superLive = (flagged.match(SUPER_RE) || []).some((x) => x.startsWith("\u1d38"));
  const rawTitle = flagged.replace(SUPER_RE, " ").trim();
  const title = norm(rawTitle);
  if (!title || !(p.stop > p.start)) return null;
  const desc = norm(String(p.desc || "").slice(0, 200));
  if (NOT_LIVE_RE.test(title) || /^\s*\(?(replay|highlights|repeat|encore|classic)/.test(desc) || /\(r\)/.test(title)) return null;
  // A year in the title other than the airing's season is an old match.
  const year = new Date(p.start).getUTCFullYear();
  const years = title.match(/\b(19|20)\d{2}\b/g);
  if (years && !years.some((y) => Math.abs(Number(y) - year) <= 1)) return null;
  const dur = p.stop - p.start;
  if (dur > MAX_EVENT_MS) return null;
  const live = superLive || LIVE_RE.test(title) || /^\s*live\b/.test(desc);
  if (parsed.not && parsed.not.test(`${words(rawTitle)} ${words(desc)}`)) return null;
  const us = [...sportsIn(`${title} ${desc} ${norm(channelName)}`, channelName)].some((s) => US_SPORTS.includes(s));
  const matchup = matchupOf(rawTitle, us) || (live || sportsIn(title, channelName).size ? matchupOf(String(p.desc || "").split(/[.!?]\s/)[0].slice(0, 80), us) : null);

  const text = `${words(rawTitle)} ${words(desc)}`;
  let sports = sportsIn(`${title} ${desc}`, channelName);
  if (!sports.size) sports = sportsIn(norm(channelName), channelName);
  if (parsed.sport && sports.size && !hasFollowSport(sports, parsed.sport)) return null;

  const isTeam = !!matchup && parsed.keywords.some((k) => sideIs(matchup[0], k) || sideIs(matchup[1], k));
  if (isTeam) {
    if (dur < MIN_MATCH_MS) return null;
    // A sport was asked for and nothing names one: only a cricket-nation pairing counts.
    if (parsed.sport && !sports.size) {
      if (!(parsed.sport === "cricket" && matchup.every((s) => CRICKET_NATIONS.has(s.replace(/ (women|men|a)$/, ""))))) return null;
    }
  } else {
    // Keyword follow ("Wimbledon", "Formula 1", "IPL"): only airings marked live.
    if (!live || !parsed.keywords.some((k) => hasPhrase(text, k))) return null;
    // Some other pairing that only mentions the term in its description is not it.
    if (matchup && !parsed.keywords.some((k) => hasPhrase(words(rawTitle), k))) return null;
    if (parsed.sport && !hasFollowSport(sports, parsed.sport)) return null;
    if (dur < 45 * MIN) return null;
  }
  const name = displayName(rawTitle);
  const key = matchup ? [...matchup].sort().join("|") : words(name);
  if (!key) return null;
  return { matchup, key, name, live };
}

function displayName(title) {
  return String(title || "").replace(SUPER_RE, "")
    .replace(/^\s*(live)\b\s*[:\-–|]?\s*/i, "").replace(/\s*[\(\[]\s*live\s*[\)\]]\s*$/i, "")
    .replace(/\s*[-–|]\s*live\s*$/i, "").trim().slice(0, 120);
}

// A programme's searchable text, kept with the guide entry (the scan repeats).
const textMemo = new WeakMap();
function searchText(p) {
  let t = textMemo.get(p);
  if (t === undefined) {
    t = ` ${words(`${String(p.title || "").replace(SUPER_RE, " ")} ${String(p.desc || "").slice(0, 200)}`)} `;
    textMemo.set(p, t);
  }
  return t;
}
// "brighton" / "brighton albion": two guides naming one side differently.
const sameSide = (a, b) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
const samePair = (x, y) => (sameSide(x[0], y[0]) && sameSide(x[1], y[1])) || (sameSide(x[0], y[1]) && sameSide(x[1], y[0]));

// The sport most channels agree on; when a bare "Football" read as American on a US channel splits a match with
// the soccer listings elsewhere, soccer wins a tie.
function clusterSport(c) {
  const votes = new Map();
  for (const g of new Set(c.map((a) => a.guideId))) {
    const a = c.find((x) => x.guideId === g && x.sport);
    if (a) { const v = votes.get(a.sport) || { n: 0, bare: true }; v.n++; v.bare = v.bare && !!a.bare; votes.set(a.sport, v); }
  }
  let best = null;
  for (const [k, v] of votes) {
    const cur = best && votes.get(best);
    if (!cur || v.n > cur.n || (v.n === cur.n && k === "soccer" && votes.get("football")?.bare)) best = k;
  }
  return best;
}
// found: [{ guideId, start, stop, name, live, matchup, key, followId?, sport? }] -> events.
function groupEvents(found) {
  // One group per match; shorter team spellings first so longer ones fold into them.
  const groups = [];
  found.sort((a, b) => a.key.length - b.key.length || a.key.localeCompare(b.key));
  for (const a of found) {
    const g = groups.find((x) => x.key === a.key || (a.matchup && x.matchup && samePair(x.matchup, a.matchup)));
    if (g) g.arr.push(a); else groups.push({ key: a.key, matchup: a.matchup, arr: [a] });
  }
  const events = [];
  for (const { key, matchup, arr } of groups) {
    arr.sort((a, b) => a.start - b.start);
    const clusters = [];
    for (const a of arr) {
      const c = clusters[clusters.length - 1];
      if (c && a.start - c[0].start <= CLUSTER_MS) c.push(a); else clusters.push([a]);
    }
    // The listing most channels agree on (a live marker counts for more) is the
    // real one: a lone mis-shifted guide or a same-day repeat loses to it.
    // Keyword sessions (qualifying, then the race) are separate airings.
    const weight = (c) => new Set(c.map((a) => a.guideId)).size * 2 + (c.some((a) => a.live) ? 3 : 0);
    const ordered = [...clusters].sort((a, b) => weight(b) - weight(a) || a[0].start - b[0].start);
    const kept = [];
    for (const c of ordered) {
      if (matchup && kept.some((k) => Math.abs(k[0].start - c[0].start) < SHIFTED_MS)) continue;
      kept.push(c);
    }
    for (const c of kept) {
      const count = new Map();
      for (const a of c) count.set(a.start, (count.get(a.start) || 0) + 1);
      // Most common start; a tie goes to the later one (earlier ones include build-up).
      const start = [...count.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
      const best = c.find((a) => a.start === start && a.live) || c.find((a) => a.start === start);
      const starts = {};
      for (const a of c) if (!(a.guideId in starts)) starts[a.guideId] = a.start;
      events.push({
        key, name: best.name, matchup, start, live: c.some((a) => a.live),
        stop: Math.max(...c.filter((a) => a.start === start).map((a) => a.stop)),
        followIds: [...new Set(c.map((a) => a.followId).filter(Boolean))],
        sport: clusterSport(c) || best.sport || null,
        guideIds: Object.keys(starts), starts,
      });
    }
  }
  return events.sort((a, b) => a.start - b.start || a.key.localeCompare(b.key));
}

// channels: [{ guideId, name, programmes: [{title, desc, start, stop}] }].
// follows: [{ id, label }]. Events that start after now - 4 h and before
// now + horizon, soonest first:
// { key, name, start, stop, live, followIds: [], guideIds: [], starts: {guideId: start} }.
function findEvents({ follows, channels, now = Date.now(), horizonMs = 72 * HOUR }) {
  const parsed = follows.map((f) => ({ ...f, p: parseFollow(f.label) }));
  if (!parsed.length) return [];
  // Cheap prefilter before the per-programme work.
  const needles = [...new Set(parsed.flatMap((f) => f.p.keywords.flatMap((k) =>
    [k, ...Object.entries(ALIASES).filter(([, v]) => v === k).map(([a]) => a)])))].map((t) => ` ${t} `);
  const found = [];
  for (const ch of channels) {
    for (const p of ch.programmes || []) {
      if (p.stop <= now || p.start > now + horizonMs || p.start < now - 4 * HOUR) continue;
      const text = searchText(p);
      if (!needles.some((n) => text.includes(n))) continue;
      for (const f of parsed) {
        const m = matchProgramme(f.p, p, ch.name);
        if (!m) continue;
        // A keyword without a pairing ("Wimbledon", "Formula 1") is one thing however it is titled.
        found.push({ guideId: ch.guideId, start: p.start, stop: p.stop, name: m.name, live: m.live, matchup: m.matchup,
          key: m.matchup ? m.key : `kw:${f.id}`, followId: f.id });
      }
    }
  }
  return groupEvents(found);
}


// ── Sports hub (docs/SPORTS_HUB.md): every live-looking sports airing, no follow needed.
const SPORT_ANY_RE = new RegExp([...Object.values(SPORTS).map((r) => r.source), "\\bfootball\\b"].join("|"));
// Channels that carry sport when the title names none.
const SPORT_CHANNEL_RE = /\b(sports?|nba|nfl|nhl|mlb|golf|tennis|boxing|racing|ufc|fight|wwe|motorsport\w*|nascar|cricket|willow|espn|bein|dazn|eurosport|sony ten|star sports|fox sports|supersport|sky sports|ptv sports|nbc sports)\b/;
const SPORT_ORDER = [...SPORT_GROUPS.map(([k]) => k).filter((k) => k !== "other"), "kabaddi", "badminton", "other"];
const sportKeyOf = (set) => SPORT_ORDER.find((k) => set.has(k)) || [...set][0] || null;

// A programme as a live sports airing: { matchup, key, name, live, sport } or null.
function classifySports(p, channelName = "", channelSport = false) {
  const flagged = String(p.title || "");
  const superLive = (flagged.match(SUPER_RE) || []).some((x) => x.startsWith("ᴸ"));
  const rawTitle = flagged.replace(SUPER_RE, " ").trim();
  const title = norm(rawTitle);
  if (!title || !(p.stop > p.start)) return null;
  const desc = norm(String(p.desc || "").slice(0, 200));
  if (NOT_LIVE_RE.test(title) || /^\s*\(?(replay|highlights|repeat|encore|classic)/.test(desc) || /\(r\)/.test(title)) return null;
  const year = new Date(p.start).getUTCFullYear();
  const years = title.match(/\b(19|20)\d{2}\b/g);
  if (years && !years.some((y) => Math.abs(Number(y) - year) <= 1)) return null;
  const dur = p.stop - p.start;
  if (dur > MAX_EVENT_MS) return null;
  const live = superLive || LIVE_RE.test(title) || /^\s*live\b/.test(desc);
  let sports = sportsIn(`${title} ${desc}`, channelName);
  if (!sports.size) sports = sportsIn(norm(channelName), channelName);
  const us = [...sports].some((s) => US_SPORTS.includes(s));
  const matchup = matchupOf(rawTitle, us) || (live || sports.size ? matchupOf(String(p.desc || "").split(/[.!?]\s/)[0].slice(0, 80), us) : null);
  let sport = sportKeyOf(sports);
  // Boxing / racing named only in the description of a non-sports channel is a documentary, not a fight.
  if ((sport === "combat" || sport === "racing") && !channelSport && !sportsIn(title, channelName).has(sport)) return null;
  if (!sport) {
    // "A v B" or a live marker on a sports channel, no sport named: other sport.
    if (!channelSport || !live) return null;
    sport = "other";
  }
  if (matchup) { if (dur < MIN_MATCH_MS) return null; } else if (!live || dur < 45 * MIN) return null;
  const name = displayName(rawTitle);
  const key = matchup ? [...matchup].sort().join("|") : words(name);
  if (!key) return null;
  return { matchup, key, name, live, sport, bare: sports.bare === true };
}

// Same channels shape as findEvents. Events that start after now - 4 h and before now + horizon.
function findSportEvents({ channels, now = Date.now(), horizonMs = 48 * HOUR }) {
  const found = [];
  for (const ch of channels) {
    const chSport = SPORT_CHANNEL_RE.test(norm(ch.name));
    for (const p of ch.programmes || []) {
      if (p.stop <= now || p.start > now + horizonMs || p.start < now - 4 * HOUR) continue;
      const text = searchText(p);
      if (!chSport && !SPORT_ANY_RE.test(text)) continue;
      const m = classifySports(p, ch.name, chSport);
      if (!m) continue;
      found.push({ guideId: ch.guideId, start: p.start, stop: p.stop, name: m.name, live: m.live, matchup: m.matchup,
        key: m.matchup ? m.key : `kw:${m.key}`, sport: m.sport, bare: m.bare });
    }
  }
  return groupEvents(found);
}

const inAlertWindow = (ev, now = Date.now()) => now >= ev.start - ALERT_LEAD_MS && now <= ev.start + ALERT_LATE_MS;
// Already pushed to this service for this match?
// "Practice 3" / "Qualifying" / "Sprint" / the rest: separate sessions of one keyword follow.
const sessionOf = (name) => (words(name).match(/\b(practice(?: \d)?|fp ?\d|sprint(?: qualifying| shootout)?|qualifying|semi ?finals?|finals?)\b/) || [""])[0];
// Already pushed to this service for this match? sent: [{ service, key, name, start }].
function alreadySent(sent, service, ev) {
  return sent.some((s) => {
    if (s.service !== service || s.key !== ev.key) return false;
    const gap = Math.abs(s.start - ev.start);
    if (!ev.matchup) return gap < SAME_MATCH_MS && sessionOf(s.name) === sessionOf(ev.name);
    if (gap < SAME_MATCH_MS) return true;
    // "Day 3" of a Test already announced (only the pushed day is recorded: day 5 is 4 days on).
    if (/\bday [2-5]\b/i.test(ev.name || "") && gap < REPEAT_MS + SAME_MATCH_MS) return true;
    if (gap >= REPEAT_MS) return false;
    // The pushed listing airing again unmarked (the next game of a series is
    // titled differently or marked live).
    return !ev.live && words(s.name) === words(ev.name);
  });
}
const pruneSent = (sent, now = Date.now()) => sent.filter((s) => now - s.start < SENT_KEEP_MS);

module.exports = {
  MAX_FOLLOWS, SUGGESTIONS, ALERT_LEAD_MS, ALERT_LATE_MS,
  cleanLabel, followId, normalizeFollows, parseFollow, matchupOf, matchProgramme, displayName,
  SPORT_GROUPS, migrateFollowSports, sportsIn,
  findEvents, findSportEvents, classifySports, inAlertWindow, alreadySent, pruneSent,
};
