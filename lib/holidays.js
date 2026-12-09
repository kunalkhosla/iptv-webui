"use strict";
// Holiday and festival table for the viewing context (docs/VIEWING_CONTEXT.md).
// Sets are chosen with HOLIDAY_SETS. A date is fixed ([month, day]), a rule, or
// a hand-checked table for lunar festivals (2026-2028; outside it the festival
// is simply absent). lead: days before it that content starts showing; days:
// how long it lasts; tail: days it stays after.
//
// match: how a title qualifies. titles are well-known films (matched against
// the catalog by name and year); titleRe / keywords / weak are checked against
// TMDB data already cached. not: genres that rule a title out unless it is
// listed by name. langs: preferred original languages (only: required).

const DAY_MS = 86400e3;
const utc = (y, m, d) => Date.UTC(y, m - 1, d);
const fixed = (m, d) => (y) => utc(y, m, d);
// n-th weekday of a month (dow 0 = Sunday).
const nth = (m, dow, n) => (y) => utc(y, m, 1 + ((dow - new Date(utc(y, m, 1)).getUTCDay() + 7) % 7) + 7 * (n - 1));
const table = (byYear) => (y) => (byYear[y] ? utc(y, ...byYear[y]) : null);
// Western Easter Sunday (anonymous Gregorian algorithm).
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return utc(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}

const INDIAN = ["hi", "pa", "ta", "te", "ml", "kn", "mr", "bn", "gu", "ur"];
const WARM = ["Family", "Comedy", "Romance", "Animation"];

const HOLIDAYS = [
  // ── global ──
  {
    id: "new-year", set: "global", name: "New Year", shelf: "New Year's picks", date: fixed(1, 1), lead: 5,
    mention: /\bnew year/i,
    match: {
      titles: [["New Year's Eve", 2011], ["When Harry Met Sally...", 1989], ["Happy New Year", 2014], ["Trading Places", 1983], ["The Holiday", 2006], ["200 Cigarettes", 1999]],
      keywords: ["new year's eve", "new year"], genres: WARM, not: ["Horror", "Crime", "War", "Thriller"],
    },
  },
  {
    id: "valentines", set: "global", name: "Valentine's Day", shelf: "For Valentine's", date: fixed(2, 14), lead: 10,
    mention: /\bvalentine/i,
    match: {
      titles: [["The Notebook", 2004], ["Pretty Woman", 1990], ["Notting Hill", 1999], ["10 Things I Hate About You", 1999], ["La La Land", 2016], ["Crazy, Stupid, Love.", 2011], ["About Time", 2013], ["Pride & Prejudice", 2005], ["Jab We Met", 2007], ["Dilwale Dulhania Le Jayenge", 1995], ["Kuch Kuch Hota Hai", 1998], ["Veer-Zaara", 2004]],
      keywords: ["valentine's day"], weak: ["romantic comedy", "love story", "falling in love", "romcom"],
      genres: ["Romance"], not: ["Horror", "War", "Crime", "Thriller"],
    },
  },
  {
    id: "easter", set: "global", name: "Easter", shelf: "Easter weekend", date: easter, lead: 7,
    mention: /\beaster\b/i,
    match: {
      titles: [["Hop", 2011], ["Rise of the Guardians", 2012], ["Peter Rabbit", 2018], ["Peter Rabbit 2: The Runaway", 2021], ["The Prince of Egypt", 1998], ["Chicken Run", 2000], ["The Secret Garden", 2020], ["Paddington", 2014], ["Paddington 2", 2017]],
      keywords: ["easter", "easter bunny"], genres: ["Family", "Animation"], not: ["Horror", "Thriller"],
    },
  },
  {
    id: "halloween", set: "global", name: "Halloween", shelf: "Halloween picks", date: fixed(10, 31), lead: 30,
    mention: /\bhalloween|spooky season/i,
    match: {
      titles: [["Hocus Pocus", 1993], ["Coraline", 2009], ["The Nightmare Before Christmas", 1993], ["Beetlejuice", 1988], ["Halloween", 1978], ["Monster House", 2006], ["Hotel Transylvania", 2012], ["Corpse Bride", 2005], ["ParaNorman", 2012], ["Casper", 1995], ["Monsters, Inc.", 2001], ["The Addams Family", 1991], ["Ghostbusters", 1984], ["It", 2017], ["The Conjuring", 2013], ["Get Out", 2017], ["Stree", 2018], ["Bhool Bhulaiyaa", 2007], ["Tumbbad", 2018]],
      titleRe: /\bhalloween\b/i, keywords: ["halloween", "trick or treating"], weak: ["haunted house", "witch", "ghost", "monster", "vampire", "zombie", "supernatural horror"],
      genres: ["Horror", "Family", "Animation", "Fantasy", "Comedy"], not: ["War", "Romance", "Documentary"],
    },
  },
  {
    id: "christmas", set: "global", name: "Christmas", shelf: "Christmas movies", date: fixed(12, 25), lead: 35, tail: 1,
    mention: /\bchristmas|\bxmas\b|festive season|holiday season/i,
    match: {
      titles: [["Home Alone", 1990], ["Home Alone 2: Lost in New York", 1992], ["Elf", 2003], ["The Polar Express", 2004], ["Love Actually", 2003], ["The Holiday", 2006], ["How the Grinch Stole Christmas", 2000], ["The Grinch", 2018], ["Die Hard", 1988], ["The Santa Clause", 1994], ["Klaus", 2019], ["Arthur Christmas", 2011], ["It's a Wonderful Life", 1946], ["Miracle on 34th Street", 1994], ["The Nightmare Before Christmas", 1993], ["A Christmas Carol", 2009], ["Jingle All the Way", 1996], ["National Lampoon's Christmas Vacation", 1989], ["Four Christmases", 2008], ["The Christmas Chronicles", 2018]],
      titleRe: /\b(christmas|xmas|santa claus|grinch)\b/i, keywords: ["christmas", "christmas eve", "santa claus", "holiday season", "christmas movie"],
      genres: WARM, not: ["Horror", "War", "Crime", "Thriller", "Documentary"],
    },
  },

  // ── us ──
  {
    id: "mothers-day", set: "us", name: "Mother's Day", shelf: "For Mother's Day", date: nth(5, 0, 2), lead: 7,
    mention: /\bmother'?s day/i,
    match: {
      titles: [["Mamma Mia!", 2008], ["Lady Bird", 2017], ["Freaky Friday", 2003], ["Stepmom", 1998], ["English Vinglish", 2012], ["Brave", 2012], ["Turning Red", 2022]],
      keywords: ["mother daughter relationship", "mother son relationship", "motherhood"],
      genres: ["Family", "Comedy", "Drama", "Animation"], not: ["Horror", "Thriller", "Crime", "War", "Action", "Science Fiction"],
    },
  },
  {
    id: "fathers-day", set: "us", name: "Father's Day", shelf: "For Father's Day", date: nth(6, 0, 3), lead: 7,
    mention: /\bfather'?s day/i,
    match: {
      titles: [["Finding Nemo", 2003], ["The Pursuit of Happyness", 2006], ["Big Fish", 2003], ["Dangal", 2016], ["Piku", 2015], ["Father of the Bride", 1991], ["Onward", 2020]],
      keywords: ["father son relationship", "father daughter relationship", "fatherhood"],
      genres: ["Family", "Comedy", "Drama", "Animation"], not: ["Horror", "Thriller", "Crime", "War", "Action", "Science Fiction"],
    },
  },
  {
    id: "us-independence", set: "us", name: "Independence Day (US)", shelf: "Fourth of July picks", date: fixed(7, 4), lead: 10,
    mention: /fourth of july|4th of july|independence day/i,
    match: {
      titles: [["Independence Day", 1996], ["Hamilton", 2020], ["National Treasure", 2004], ["The Sandlot", 1993], ["Jaws", 1975], ["Born on the Fourth of July", 1989], ["Captain America: The First Avenger", 2011], ["The Patriot", 2000], ["Apollo 13", 1995], ["Miracle", 2004], ["Top Gun", 1986], ["Top Gun: Maverick", 2022], ["Forrest Gump", 1994]],
      keywords: ["fourth of july", "american revolution"], genres: ["Drama", "History", "Comedy", "Family"], not: ["Horror"],
    },
  },
  {
    id: "thanksgiving", set: "us", name: "Thanksgiving", shelf: "Thanksgiving weekend", date: nth(11, 4, 4), lead: 14,
    mention: /\bthanksgiving/i,
    match: {
      titles: [["Planes, Trains and Automobiles", 1987], ["A Charlie Brown Thanksgiving", 1973], ["Free Birds", 2013], ["Addams Family Values", 1993], ["Dan in Real Life", 2007], ["The Blind Side", 2009], ["Home for the Holidays", 1995], ["Pieces of April", 2003], ["Fantastic Mr. Fox", 2009], ["Ratatouille", 2007], ["Knives Out", 2019], ["Little Miss Sunshine", 2006]],
      keywords: ["thanksgiving", "thanksgiving day", "thanksgiving dinner"], genres: ["Family", "Comedy", "Drama", "Animation"], not: ["Horror", "Thriller", "Crime"],
    },
  },

  // ── in ──
  {
    id: "lohri", set: "in", name: "Lohri", shelf: "Lohri celebrations", lead: 5,
    date: table({ 2026: [1, 13], 2027: [1, 14], 2028: [1, 14] }),
    mention: /\blohri\b/i,
    match: { keywords: ["lohri", "harvest festival"], base: { langs: ["pa"], genres: ["Comedy", "Family", "Romance", "Music"], rating: 6.2 }, langs: ["pa"] },
  },
  {
    id: "republic-day", set: "in", name: "Republic Day (India)", shelf: "Republic Day picks", date: fixed(1, 26), lead: 5,
    mention: /republic day/i,
    match: patriotic(),
  },
  {
    id: "holi", set: "in", name: "Holi", shelf: "Holi colours", lead: 10,
    date: table({ 2026: [3, 4], 2027: [3, 22], 2028: [3, 11] }),
    mention: /\bholi\b/i,
    match: {
      titles: [["Sholay", 1975], ["Yeh Jawaani Hai Deewani", 2013], ["Baghban", 2003], ["Mohabbatein", 2000], ["Silsila", 1981], ["Badrinath Ki Dulhania", 2017], ["Goliyon Ki Rasleela Ram-Leela", 2013], ["Jolly LLB 2", 2017], ["Raanjhanaa", 2013], ["Toilet: Ek Prem Katha", 2017], ["Damini", 1993], ["Waqt", 2005]],
      titleRe: /\bholi\b/i, keywords: ["holi", "festival of colors"], genres: WARM, langs: INDIAN,
    },
  },
  {
    id: "baisakhi", set: "in", name: "Baisakhi", shelf: "Baisakhi celebrations", lead: 6,
    date: table({ 2026: [4, 14], 2027: [4, 14], 2028: [4, 13] }),
    mention: /\bbaisakhi|vaisakhi/i,
    match: { keywords: ["baisakhi", "vaisakhi", "harvest festival"], base: { langs: ["pa"], genres: ["Comedy", "Family", "Romance", "Music"], rating: 6.2 }, langs: ["pa"] },
  },
  {
    id: "raksha-bandhan", set: "in", name: "Raksha Bandhan", shelf: "Siblings, for Raksha Bandhan", lead: 7,
    date: table({ 2026: [8, 28], 2027: [8, 17], 2028: [8, 5] }),
    mention: /raksha bandhan|\brakhi\b/i,
    match: {
      titles: [["Raksha Bandhan", 2022], ["Hum Saath-Saath Hain", 1999], ["Dil Dhadakne Do", 2015], ["Sarbjit", 2016], ["Josh", 2000], ["Fiza", 2000], ["Iqbal", 2005], ["Kapoor & Sons", 2016], ["Jigra", 2024], ["My Brother Nikhil", 2005], ["Frozen", 2013], ["Big Hero 6", 2014], ["Encanto", 2021]],
      titleRe: /raksha bandhan|\brakhi\b/i, keywords: ["brother sister relationship", "raksha bandhan"],
      genres: ["Family", "Comedy", "Drama", "Animation"], not: ["Horror", "Thriller", "Crime", "War"], langs: INDIAN,
    },
  },
  {
    id: "in-independence", set: "in", name: "Independence Day (India)", shelf: "For 15 August", date: fixed(8, 15), lead: 8,
    mention: /independence day/i,
    match: patriotic(),
  },
  {
    id: "navratri", set: "in", name: "Navratri", shelf: "Navratri nights", lead: 5, days: 9,
    date: table({ 2026: [10, 11], 2027: [9, 30], 2028: [9, 19] }),
    mention: /\bnavratri|durga puja/i,
    match: {
      titles: [["Kahaani", 2012], ["Devdas", 2002], ["Goliyon Ki Rasleela Ram-Leela", 2013], ["Loveyatri", 2018], ["Mitron", 2018], ["Kai Po Che!", 2013], ["Mahavatar Narsimha", 2025]],
      titleRe: /\bnavratri\b/i, keywords: ["navratri", "durga puja", "garba", "goddess durga", "hindu mythology"], genres: ["Drama", "Family", "Animation", "Music", "Fantasy"], langs: INDIAN,
    },
  },
  {
    id: "dussehra", set: "in", name: "Dussehra", shelf: "Good over evil, for Dussehra", lead: 5,
    date: table({ 2026: [10, 20], 2027: [10, 9], 2028: [9, 27] }),
    mention: /\bdussehra|dasara/i,
    match: {
      titles: [["Ramayana : The Legend of Prince Rama", 1993], ["Hanuman", 2005], ["Hanu-Man", 2024], ["Baahubali: The Beginning", 2015], ["Baahubali 2: The Conclusion", 2017], ["RRR", 2022], ["Mahavatar Narsimha", 2025], ["Swades", 2004], ["Tanhaji: The Unsung Warrior", 2020], ["OMG: Oh My God!", 2012]],
      titleRe: /\b(ramayana|dussehra)\b/i, keywords: ["ramayana", "hindu mythology"], genres: ["Animation", "Action", "Fantasy", "Family"], langs: INDIAN,
    },
  },
  {
    id: "diwali", set: "in", name: "Diwali", shelf: "Diwali family favourites", lead: 12, tail: 1,
    date: table({ 2026: [11, 8], 2027: [10, 29], 2028: [10, 17] }),
    mention: /\bdiwali|deepavali/i,
    match: {
      titles: [["Hum Aapke Hain Koun..!", 1994], ["Kabhi Khushi Kabhie Gham", 2001], ["Hum Saath-Saath Hain", 1999], ["Mohabbatein", 2000], ["Dilwale Dulhania Le Jayenge", 1995], ["Kuch Kuch Hota Hai", 1998], ["Swades", 2004], ["Prem Ratan Dhan Payo", 2015], ["Bajrangi Bhaijaan", 2015], ["Ramayana : The Legend of Prince Rama", 1993], ["Chachi 420", 1997], ["Golmaal Again", 2017], ["Bhool Bhulaiyaa", 2007], ["Vivah", 2006]],
      titleRe: /\b(diwali|deepavali)\b/i, keywords: ["diwali", "festival of lights"], genres: WARM, langs: INDIAN,
    },
  },
  {
    id: "gurpurab", set: "in", name: "Gurpurab", shelf: "For Gurpurab", lead: 5,
    date: table({ 2026: [11, 24], 2027: [11, 14], 2028: [11, 2] }),
    mention: /\bgurpurab|guru nanak/i,
    match: {
      titles: [["Chaar Sahibzaade", 2014], ["Chaar Sahibzaade: Rise of Banda Singh Bahadur", 2016], ["Nanak Shah Fakir", 2015], ["Mastaney", 2023], ["Ardaas", 2016], ["Ardaas Karaan", 2019], ["Ardaas Sarbat De Bhale Di", 2024], ["Rab Da Radio", 2017], ["Kesari", 2019]],
      titleRe: /\b(guru nanak|sahibzaade|ardaas)\b/i, keywords: ["sikh", "sikhism", "guru nanak"], genres: ["Drama", "History", "Animation", "Family"], langs: ["pa", "hi"], onlyLangs: true,
    },
  },
];

function patriotic() {
  return {
    titles: [["Lagaan: Once Upon a Time in India", 2001], ["Rang De Basanti", 2006], ["Swades", 2004], ["Border", 1997], ["Chak De! India", 2007], ["Shershaah", 2021], ["Uri: The Surgical Strike", 2019], ["Lakshya", 2004], ["The Legend of Bhagat Singh", 2002], ["Gandhi", 1982], ["Airlift", 2016], ["Raazi", 2018], ["Sam Bahadur", 2023], ["Sardar Udham", 2021], ["Kesari", 2019], ["Mission Mangal", 2019], ["RRR", 2022], ["Major", 2022]],
    keywords: ["indian independence movement", "indian army", "freedom fighter", "patriotism"],
    genres: ["Drama", "History", "War", "Action"], langs: ["hi", "pa", "ta", "te", "ml", "kn", "mr", "bn", "gu", "ur"], onlyLangs: true,
  };
}

module.exports = { HOLIDAYS, DAY_MS };
