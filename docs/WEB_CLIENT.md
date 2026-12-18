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
