# More details while something plays

One control in the player (web: "Info" in the bar, phone: the info icon, TV: Options > More details) opens a panel
with what the title page shows. Playback keeps running. There is no server endpoint of its own: clients compose it
from `GET /api/poster/{mode}/{id}`, `GET /api/episodes/{series|disk}/{id}` and `GET /api/epg/short/{id}`.

| Playing | Sections |
|---|---|
| Movie / disk file | title, year, cert, runtime, rating, genres; synopsis (tagline, plot, "Directed by"); cast; audio and video; what's next |
| Episode | series title and meta; "This episode": season / episode number of N, name, air date, runtime, rating, synopsis, guest stars, directors and writers; "The series": synopsis, "Created by", cast; audio and video; what's next (the next episode, or "From your queue") |
| Live | channel, "On now" with the guide's description, "Coming up" |

- "Audio and video" is read from the player (resolution) and the audio track in use; "Sound" is the server's badge (5.1, Atmos).
- Web: a side panel over the video (`public/details.js`), Esc closes it before the player. Phone: a bottom sheet, BACK closes it first.
  TV: a panel on the right that never takes Compose focus: UP / DOWN scroll, BACK closes, play / pause keeps working.
- The block builder is `com.khouch.core.lists.PlayingDetails` (TV copy `com.khouch.tv.lists`), unit-tested.
