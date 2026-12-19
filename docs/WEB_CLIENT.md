# Web client (browser, desktop and phone width)

The web client is vanilla JS in `public/` (no build step). It follows the Android TV look at every width:
warm charcoal `#171513` / `#1e1b18` / `#27231f`, cream `#f2ebdf`, one ochre accent `#d9a04e`
(tokens in the `:root` block of `style.css`, same values as `KhouchTheme.kt`), Bebas Neue for display
text and Manrope for everything else, rounded 1.75-stroke icons. Components must use the CSS
variables, never hex values.

## Player (phase 1)

`index.html` (`#player`), `style.css` ("Player v2" block) and `player-ui.js`. `app.js` still owns
playback, seeking, progress, skip points and the Up Next card; `player-ui.js` only drives chrome.

| Area | Behaviour |
|---|---|
| Layout | Top bar (back, title, favorite, Watch Later, info, CC, audio/subtitles, speed, quality, cast), centre rewind-10 / play-pause / forward-10 cluster, bottom scrub bar with trickplay preview and times, then mute + volume, PiP, theater/mini, fullscreen. Theater mode covers the whole viewport. |
| Buffering | Two concentric rings (ochre, cream, counter-rotating) around the play button; the glyph dims while buffering. |
| Auto-hide | Controls fade after 3 s of playback, cursor hidden; any pointer move or key shows them. |
| Keys | space / k play-pause, left / right and j / l seek 10 s, up / down volume, m mute, f fullscreen, c subtitles, p picture-in-picture, `,` / `.` frame step when paused (speed down / up while playing), 0-9 jump to 0-90 %. Live: no seek keys. |
| Touch | Tap shows or hides controls (never pauses); double-tap left / right third seeks 10 s with a flash; double-tap centre toggles play. Mouse: click pauses, double-click toggles fullscreen. |
| Media Session | Title and artwork, play / pause / seek / next-episode handlers and position state for lock-screen and media keys. |
| Speed | 0.5, 0.75, 1, 1.25, 1.5, 2 (VOD, Disk, catch-up). |

Skip intro / recap, the credits "Up Next" countdown, Still watching, trickplay, audio and subtitle
menus and resume are unchanged server-driven features (see `NETFLIX_FEATURES.md`).

## Title page and posters

The title page is a calm hero (backdrop, quiet title, one cream main action, ghost buttons, rounded
corners). Below 980 px the page scrolls as one column; below 720 px the poster is dropped like on the
phone app. On touch devices poster tiles hide the hover quick actions and the reason line.

## Testing without a real provider

Run a fake panel (`tests` helpers or the `TILE_PREVIEWS.md` recipe) and drive the page with Playwright.
Headless Chromium has no H.264, so swap the `<video>` source for a local VP9 webm after the player opens.

## Phase 2: Live > Sports, Settings, calm rails

| Area | Behaviour |
|---|---|
| Live | The guide toolbar starts with a `Channels | Sports` segmented control. Home and the guide carry no sports rails. |
| Sports hub | `sports.js`, inline under Live > Sports (the old dialog is gone). Chips: Now (default; live plus starting within 3 h; Your teams first, then Live now, Starting soon, Later folded), My teams (when the profile follows something), the main sports that have events (Soccer, Cricket, Football, Basketball, Baseball, Tennis; ordered by live count) and More (Rugby, Racing, Golf, Hockey, Boxing / UFC, Other). Chips carry an ochre dot and live count. Rows are dense (LIVE badge or "in 25 min" / time, name, `sport . league . channel +N`), 8 per block then "Show all N". The chosen chip is remembered in `localStorage` `khouch_sports_chip`. Same rules as `SportsHubLogic` on the phone and TV. |
| Settings | `settings.js`: a full page from the gear (Escape closes). Playback (autoplay next, Still watching after N, Skip intros automatically, Trailer previews), Library (region filter, Teach my taste, lists, history, Notify me, refresh), Live TV (guide window, channel remote, match alerts), Profile, Server (owner only). Autoplay uses `PATCH /api/profiles/:id`; auto-skip and previews are per-browser (`khouch_autoskip`, `khouch_previews`). Rows that already had a popup implementation just trigger it. |
| Rails | Poster tiles show the poster and a one-line title only; the progress bar stays on Continue Watching. |
| Title page | Row 1: main action (Play / Resume + episode) and Trailer. Row 2: quiet Watch Later, Lists, thumbs, more. Worth it? card, cast and More from <person>, and Resume by last-watched episode are unchanged server-driven features. |
| Teach my taste | Opens the existing swipe deck (My kind of thing / Not for me / Seen it, no opinion / Add to Watch Later / Never heard of it, language chips, keys Y N S W Z). Settings and the gear menu now point at it instead of the old Refine dialog. |
| Accessibility | Toggle buttons expose `aria-pressed`; the seek bar and volume expose `aria-valuetext` and the seek bar handles Home / End / PageUp / PageDown. |

## Phase 3: Home parity, continue episode, kids

| Area | Behaviour |
|---|---|
| Hero art | Order: the server's TMDB `backdrop` on the hero item, then the poster (blurred and enlarged so a portrait image fills the stage), then the panel icon; `posterFor()` can still upgrade. A cached trailer clip (`preview` on the hero item) starts after the hero delay without a poster lookup. |
| Calm Home | `KNf.calmRails` (same rules as the phone `HomeMix.calm`): New for you drops titles already in Weekly picks; Tonight's pick goes when Weekly picks exists; For You only when neither Weekly picks nor New for you has anything; at most 2 themed / curated rails (shelves first, then Top 10 / mood / surround), then at most 3 panel-category rails. Continue, New episodes, Now on Khouch, Recently watched, trailers, Watch Later and Favorites always stay. |
| Live now | `home-live.js`: a name-only channel chip rail from `/api/home/live` "On now", placed right after the head rails (Continue / New episodes / Now on Khouch), adult profiles only. A slim `Sports - N live` chip on the Home chip strip opens Live > Sports (no stacked sports rails on Home). |
| Continue episode | `KNf.seriesNextUp` is a port of the companion `SeriesEpisodes.nextUp`: the newest of the server continue pointer (`lastEpisode`) and every saved position wins; 90%+ played or a `done` pointer moves to the next episode across seasons (after the last: the first). The main button reads `Resume S2:E5` (saved position), `Continue S2:E6` (next after a finished one) or `Play S1:E1` (no history); the detail opens on that season, scrolls the row into view and marks it "Up next". |
| AI search | Descriptive queries show the AI picks block first; the empty "No results" line is hidden under it. |
| Kid profiles | `body.kid-profile`: certificate badges only (no star ratings, no Worth it?, no Ask, no match alerts / recordings buttons), Sports segment and Home Sports chip hidden, Settings hides the autoplay rows, PIN, match alerts, channel remote and the Server group. |
| Live guide | One pill style for the toolbar actions; the now line is ochre. |

## Browse: Trending now, collections, Lists, For you two

`browse-more.js` (docs/DISCOVER.md): on the Movies and Series pages a Browse row under the chip strip has "Collections by country and era", "Lists" and "For you two" (the last two only when the server has them for this profile; kids never get For you two). The screens are dialogs like This week's picks (poster rows, reason lines only here); Lists has a Hide watched toggle (default on). A collection opens that shelf's full grid (the usual See all view). The "Trending now" rail carries an India | US toggle in its header (`POST /api/trending/region`, remembered on the server). Country and era shelf rails (`__rail-geo-`) appear on the Movies / Series pages next to the other rails. See all on the For you two and list Home rails opens those dialogs.

## Remaining gaps (web vs Android)

- Person pages and "Not on Khouch yet" need real TMDB data; only the empty shells were exercised against the fake stack.
- The server-side "On now" rail was not produced by the fake EPG (the client rail was exercised with a stubbed response).
- Disk tab, multiview (TV only) and recordings were not restyled or deeply audited; recordings opens in the shared dialog style.
- Hero trailer clip decoding was not exercised (headless Chromium has no H.264).
- No real-device pass (touch, PiP, Media Session, iOS Safari).
