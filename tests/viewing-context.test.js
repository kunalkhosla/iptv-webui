// The shared viewing context: dates, seasons, holidays, title matching
// (docs/VIEWING_CONTEXT.md). Fixed dates only.
const test = require("node:test");
const assert = require("node:assert/strict");
const v = require("../lib/viewing-context");
const { HOLIDAYS } = require("../lib/holidays");

const all = v.createConfig({ HOME_TZ: "UTC", HOLIDAY_SETS: "global,us,in", HOME_COUNTRY: "us" });
const on = (day, config = all) => v.contextAt(config, new Date(`${day}T19:00:00Z`));
const ids = (ctx) => ctx.active.map((x) => x.id);

test("defaults are neutral", () => {
  const c = v.createConfig({}, "UTC");
  assert.deepEqual([...new Set(c.holidays.map((h) => h.set))], ["global"]);
  const text = v.describe(on("2026-12-15", c));
  assert.equal(text, "Today is Tuesday 15 December 2026, evening. Season: winter (northern hemisphere). Coming up: Christmas in 10 days; New Year in 17 days.");
  assert.equal(v.createConfig({ HOME_TZ: "Not/AZone" }, "UTC").tz, "UTC");
});

test("season follows the hemisphere; time of day and date follow the time zone", () => {
  const south = v.createConfig({ HOME_COUNTRY: "AU", HOME_TZ: "Australia/Sydney" });
  const ctx = v.contextAt(south, new Date("2026-12-15T19:00:00Z"));
  assert.deepEqual([ctx.date, ctx.season, ctx.partOfDay, ctx.country], ["2026-12-16", "summer", "morning", "Australia"]);
});

test("lunar festival dates, 2026-2028", () => {
  const date = (id, y) => {
    const t = HOLIDAYS.find((h) => h.id === id).date(y);
    return t === null ? null : new Date(t).toISOString().slice(5, 10);
  };
  const want = {
    lohri: ["01-13", "01-14", "01-14"], holi: ["03-04", "03-22", "03-11"], baisakhi: ["04-14", "04-14", "04-13"],
    "raksha-bandhan": ["08-28", "08-17", "08-05"], navratri: ["10-11", "09-30", "09-19"], dussehra: ["10-20", "10-09", "09-27"],
    diwali: ["11-08", "10-29", "10-17"], gurpurab: ["11-24", "11-14", "11-02"], easter: ["04-05", "03-28", "04-16"],
    thanksgiving: ["11-26", "11-25", "11-23"], "mothers-day": ["05-10", "05-09", "05-14"], "fathers-day": ["06-21", "06-20", "06-18"],
  };
  for (const [id, days] of Object.entries(want)) assert.deepEqual([2026, 2027, 2028].map((y) => date(id, y)), days, id);
  assert.equal(date("diwali", 2031), null, "outside the table the festival is absent, not guessed");
});

test("what is active on the days that matter", () => {
  assert.deepEqual(ids(on("2026-10-20")), ["dussehra", "halloween"]);
  assert.deepEqual(ids(on("2026-11-25")), ["thanksgiving", "christmas"]);
  assert.deepEqual(ids(on("2026-12-15")), ["christmas"]);
  assert.deepEqual(ids(on("2026-12-26")), ["christmas"]);
  assert.deepEqual(ids(on("2027-01-05")), [], "no Christmas in January");
  assert.deepEqual(ids(on("2027-03-18")), ["holi"]);
  assert.deepEqual(ids(on("2026-08-15")), ["in-independence"]);
  assert.deepEqual(ids(on("2026-12-29")), ["new-year"]);
  assert.ok(on("2026-12-24").active[0].strength > on("2026-12-01").active[0].strength, "ramps up");
  assert.match(v.describe(on("2026-10-20")), /Happening now: Dussehra\. Coming up: Halloween in 11 days; Diwali in 19 days\. Just passed: Navratri \(yesterday\)\./);
  assert.match(v.describe(on("2027-01-05"), { time: false }), /^Today is Tuesday 5 January 2027\. .*Country: United States\./);
});

const entry = (title, year, extra = {}) => ({ source: "tmdb", tmdb_id: title.length + year, tmdb_title: title, year: String(year), genres: [], keywords: [], rating: 7, vote_count: 500, original_language: "en", ...extra });
const xmas = entry("Snowed In", 2019, { genres: ["Family", "Comedy"], keywords: ["christmas", "holiday"] });
const santa = entry("Santa Claus Returns", 2001, { genres: ["Family"] });
const heist = entry("Tower Job", 2013, { genres: ["Action", "Thriller"], keywords: ["christmas"] });
const homeAlone = entry("Home Alone", 1990, { genres: ["Comedy", "Family"] });
const siblings = entry("Two Of Us", 2016, { genres: ["Drama"], keywords: ["brother sister relationship"], original_language: "hi" });

test("matching: listed films, keywords with a fitting genre, never a passing mention", () => {
  const dec = on("2026-12-15");
  assert.equal(v.occasionFor(all, dec, xmas).id, "christmas");
  assert.equal(v.occasionFor(all, dec, homeAlone).id, "christmas");
  assert.equal(v.occasionFor(all, dec, heist), null);
  assert.equal(v.occasionFor(all, on("2026-08-25"), siblings).id, "raksha-bandhan");
  assert.equal(v.occasionFor(all, dec, { source: "no-match" }), null);
});

test("out of season: Christmas titles are held back in January, not in December", () => {
  assert.equal(v.offSeason(all, on("2027-01-05"), xmas), true);
  assert.equal(v.offSeason(all, on("2027-01-05"), santa), true);
  assert.equal(v.offSeason(all, on("2026-12-15"), santa), false);
  assert.equal(v.offSeason(all, on("2027-01-05"), heist), false);
  assert.equal(v.offSeason(all, on("2027-01-05"), homeAlone), true, "a listed Christmas film, even with no keywords");
  assert.equal(v.offSeason(all, on("2027-01-05"), entry("Die Hard", 1988, { genres: ["Action", "Thriller"] })), false);
  const nightmare = entry("The Nightmare Before Christmas", 1993, { genres: ["Animation", "Family"] });
  assert.equal(v.offSeason(all, on("2026-10-20"), nightmare), false, "also a Halloween film");
  assert.equal(v.offSeason(v.createConfig({ HOLIDAY_SETS: "us" }), on("2027-01-05"), santa), false, "no opinion on a set not chosen");
});

test("ordering is a nudge: a few places up, one seasonal in the head, off-season gone", () => {
  const plain = (n) => entry(`Plain ${n}`, 2010);
  const list = [plain(1), plain(2), plain(3), plain(4), plain(5), plain(6), plain(7), plain(8), plain(9), plain(10), plain(11), xmas];
  const order = (day, items, opts) => v.seasonOrder(all, on(day), items, (t) => t, opts).map((t) => t.tmdb_title);
  const dec = order("2026-12-15", list, { head: 3 });
  assert.equal(dec[0], "Plain 1", "taste still leads");
  assert.ok(dec.indexOf("Snowed In") >= 5 && dec.indexOf("Snowed In") < 11, `${dec}`);
  assert.deepEqual(order("2026-12-24", [homeAlone, santa, xmas, plain(1), plain(2)], { head: 3 }).slice(0, 3), ["Home Alone", "Plain 1", "Plain 2"]);
  assert.deepEqual(order("2027-01-05", [santa, plain(1), plain(2)]), ["Plain 1", "Plain 2"]);
});

test("one holiday shelf, two only when the days are close, and only if it can be filled", () => {
  const pick = (day, count = () => 10) => v.shelfOccasions(on(day), count, 4).map((o) => o.id);
  assert.deepEqual(pick("2026-10-20"), ["dussehra"]);
  assert.deepEqual(pick("2026-11-22"), ["gurpurab", "thanksgiving"]);
  assert.deepEqual(pick("2026-11-22", (o) => (o.id === "gurpurab" ? 2 : 10)), ["thanksgiving"]);
  assert.deepEqual(pick("2026-11-25"), ["thanksgiving"], "Christmas is a month off");
  assert.deepEqual(pick("2027-01-05"), []);
  assert.equal(v.blurb(on("2026-12-15").active[0]), "Christmas is in 10 days");
  assert.equal(v.blurb(on("2026-08-15").active[0]), "Independence Day (India) is here");
});

test("stored text that names a holiday goes stale", () => {
  assert.equal(v.staleMention("Cosy Christmas nights", on("2027-01-05"), all), true);
  assert.equal(v.staleMention("Cosy Christmas nights", on("2026-12-15"), all), false);
  assert.equal(v.staleMention("Slow-burn heists", on("2027-01-05"), all), false);
});

test("the calendar weighs in on a search only when the choice is left open", () => {
  const { parseAsk } = require("../lib/discover");
  const open = (q) => v.openRequest(all, parseAsk([q]), [q]);
  for (const q of ["something for tonight", "movie night", "what should we watch", "surprise me"]) assert.equal(open(q), true, q);
  for (const q of ["something funny", "a christmas movie", "like Home Alone", "something from 2019", "robot heist"]) assert.equal(open(q), false, q);
});
