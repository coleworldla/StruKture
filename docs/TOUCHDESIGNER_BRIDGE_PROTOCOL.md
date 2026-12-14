# TOUCHDESIGNER BRIDGE protocol `strukture.timeline.1`

The contract between StruKture's TOUCHDESIGNER BRIDGE panel (the client) and the Strukture Timeline component in
TouchDesigner (the server, a Web Server DAT). Both halves implement exactly this file. The types are in
`frontend/src/engine/tdProtocol.ts`; the component validates the same shapes in `tl_core.py`
(`touchdesigner/Struks_TD_kit/kit/strukture_timeline/`); both are held to `tests/fixtures/timeline/scene_min.json`.
Every JSON key below is spelled the same in both.

## 1. Transport

- HTTP/1.1, JSON bodies (`Content-Type: application/json`), default port **47940**, base path `/strukture/v1/`.
  The component's Link page sets Server (on/off), Port, Network and PIN.
- The Web Server DAT listens on IPv4 only (measured, TouchDesigner 2025.33230): clients on this computer connect to
  `127.0.0.1`. `localhost` tries `::1` first and costs about 2 s on Windows; `::1` is not answered.
- Every request body (except `GET` and `DELETE`) carries `"protocol": "strukture.timeline.1"`; anything else is
  `PROTOCOL`.
- The component listens for this computer only until its PIN is set. Network **This Computer Only** (the default),
  or **All Adapters** with no PIN, listens on `127.0.0.1` alone, so another computer cannot connect at all, and a
  client there (a loopback address: `127.0.0.0/8`, `::1`, `::ffff:127.0.0.1`, or `localhost`) needs no PIN.
  **All Adapters** with a PIN set listens on every network adapter, and every client sends `X-Strukture-Pin: <pin>`
  on every request, StruKture on this computer included: the Web Server DAT hands a request's headers over in the
  same dict as the client address it measured, and a header named `clientAddress` replaces that address (measured,
  TouchDesigner 2025.33230), so on a network no client address proves a request comes from this computer. A PIN
  missing or wrong is refused with `PIN` ("PIN needed" / "wrong PIN").
- Five wrong PINs from one client within 60 s refuse it for 30 s, before its body is read: `PIN`, "too many wrong
  PINs: try again in <n> s".
- **No web page drives the link.** Before anything else (the PIN included) the component checks two headers a
  browser always sends. `Host`: without a PIN guarding the link (This Computer Only, or All Adapters with no PIN) it
  must name this computer — `localhost`, a loopback address or this machine's own name — else `FORBIDDEN` ("Host <h>
  is not this computer"): a page that rebinds its own name to 127.0.0.1 (DNS rebinding) still sends its name. With a
  PIN set on All Adapters any `Host` passes; the PIN is the lock. `Origin`: absent (not a browser page, as from
  StruKture's desktop app, which calls through its native side), StruKture's own page (`https://juce.backend`), or an
  `http(s)` origin on a loopback host (the dev page on this computer); any other (`null` included) is `FORBIDDEN`
  ("requests from web pages are refused"). The CORS headers go only to an allowed `Origin`:
  `Access-Control-Allow-Origin: <that origin>`, `Access-Control-Allow-Headers: Content-Type, X-Strukture-Pin`,
  `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS` and `Vary: Origin`; never `*`. `OPTIONS` on any endpoint
  answers the preflight with `204` and no body after the Host and Origin checks, without a PIN check; the real request
  that follows is checked.
- **Body size.** The Web Server DAT took every body whole in one request, from 64 KiB up to 256 MiB doubling each
  time (measured on TouchDesigner 2025.33230, `dev/http_check.py --measure`); no limit was found. TouchDesigner
  receives the body off its main thread (it kept drawing 59 fps through a 128 MiB upload), but the component parses
  and handles it on the main thread, so a large body holds a frame for as long as that takes. A client therefore
  keeps every request to at most **`TD_MAX_BODY` = 1 MiB** (half the measured limit, capped at 1 MiB) and sends a
  bigger scene as a chunked upload (section 2, scene).
- Errors: `{ "ok": false, "code": <code>, "message": <text> }`. The message is a sentence for the user; a fault
  inside the component is `INTERNAL` with its exception in one line, never a traceback (that goes to the textport).

| Code | HTTP | Meaning |
|---|---|---|
| `BAD_REQUEST` | 400 | The body or query is malformed, out of range or fails validation |
| `PROTOCOL` | 400 | `protocol` is missing or not `strukture.timeline.1` |
| `NOT_FOUND` | 404 | Unknown scene id, operator path or thumbnail |
| `PIN` | 403 | All Adapters with a PIN set: the PIN is missing or wrong, or too many wrong ones (section 1); listening for this computer only: not a loopback client |
| `FORBIDDEN` | 403 | A browser page: a `Host` that is not this computer (no PIN set), or an `Origin` that is not StruKture's (section 1) |
| `REFUSED` | 409 | A valid request the component will not do now (see below) |
| `BUSY` | 409 | The component is busy with another request; retry |
| `INTERNAL` | 500 | A fault inside the component |

`REFUSED` includes: a scene whose `rate` differs from the component's Show Rate (see section 4), a thumbnail grab or
a preview of any scene while show timecode runs (Clock Source LTC/MTC, Art-Net or CHOP Seconds and the clock
`FREEWHEEL`, or `LOCKED` without an established hold, or not read yet since Clock Source was set to it: a grab never
disturbs a running show) or while the internal show clock plays, and the cases named under scenecomp and thumb
below. `BUSY` is a thumbnail or a preview,
`id: null` included, asked for while a thumbnail is being made.

## 2. Endpoints

| Method and path | Request | Response |
|---|---|---|
| `GET /strukture/v1/status` | none | `TdStatus` |
| `GET /strukture/v1/inspect?op=<path>[&all=1]` | none | `TdInspect` |
| `POST /strukture/v1/scene` | `TdScenePayload`, or a chunk envelope | `{ "ok": true, "id", "channels", "keys", "sidecar"?, "warnings"? }`; a non-final chunk answers `{ "ok": true, "pending": true, "received", "parts" }` |
| `DELETE /strukture/v1/scene?id=<id>` | none | `{ "ok": true, "id", "sidecar"? }` |
| `POST /strukture/v1/verify` | `{ protocol, id, times }` | `{ "ok": true, "id", "values" }` |
| `POST /strukture/v1/times` | `{ protocol, scenes }` | `{ "ok": true, "updated", "unknown", "sidecar"? }` |
| `POST /strukture/v1/scenecomp` | `{ protocol, name, template? }` | `{ "ok": true, "path", "template", "warnings"? }` |
| `POST /strukture/v1/setlist` | `{ protocol, songs }` | `{ "ok": true }` |
| `POST /strukture/v1/thumb` | `{ protocol, id, at }` | `{ "ok": true, "pending": true }` |
| `GET /strukture/v1/thumb?id=<id>` | none | `{ "ok": true, "id", "at", "mime": "image/jpeg", "data" }`, or 404 |
| `POST /strukture/v1/preview` | `{ protocol, id, at?, play? }` | `{ "ok": true }` |
| `POST /strukture/v1/latency` | `{ protocol, latencyMs }` | `TdStatus` |
| `OPTIONS /strukture/v1/<endpoint>` | none | CORS preflight |

Any other method or path under the base is a 404 (`NOT_FOUND`).

### status

`TdStatus`: `protocol`, `component` (name and version), `td` (TouchDesigner version), `project`, `projectSaved`,
`name`, **`rate`** (the Show Rate: the rate scenes are baked and played at, frames per second; at 29.97 and 23.976
the frames timecode really runs, 30000/1001 and 24000/1001, so 29.97002997… and 23.976023…; section 4),
`showRate` (the Show Rate setting: `auto`, the incoming timecode's rate or else 30, or a rate's name such as `30` or
`2997`), `cookRate` (TouchDesigner's project cook rate), `clock` (`source` `timecode`, `artnet`, `internal`,
`project` or `chop`, `state` one of `LOCKED`, `FREEWHEEL`, `LOST`, `INTERNAL`, `held`, `tc`, `fps`, `seconds`,
`dropouts`, `glitches` (readings refused), `jumps` (jumps followed: a locate, a seek, the next song), `latencyMs`,
`playing` (the internal show clock plays), `droppedFrames` and `droppedLastMinute` (TouchDesigner frames missed
against the clock, since start and in the last minute)), `active` (`{ id, time }` or null), `preview` (`{ id, time,
playing }` while a preview runs, else null), `next` (`{ id, in }` or null), `scenes` (`TdSceneSummary[]`, each with
the **`rate`** the held scene was baked at and **`bindingsOutside`**, the operator paths its bindings drive outside its
scene COMP, sorted, each once: `[]` normally, filled when the song was given another scene COMP after its bake, until
StruKture re-points those lanes and bakes again; the display says so on the row), `overridden` (channels someone else
moved), `setlist` (`TdSetlistEntry[]`,
the set list the component holds, in set-list order: `{ id, name, order, startTc, sceneComp, assignedBy, assignedAt }`,
`sceneComp` null when the song has none, `assignedBy` `strukture` or `td`, `assignedAt` ISO 8601 UTC or null when the
song was never given one; empty until StruKture first posts `setlist`), `sceneOverlaps`, `gpu`, `output` (below) and
`status`, one sentence naming what to fix. An unsaved project plays bakes but says in `status` to save it, so bakes
survive a restart.

- **`sceneOverlaps`** — `{ song, comp, contains }[]`: each song whose scene COMP holds another song's (`contains`, the
  song ids inside it, in set-list order). Both keep cooking while either is needed, and neither is unloaded then; the
  display shows it on both rows. A `scene` or `scenecomp` reply whose scene COMP sits inside another song's, or holds
  one, carries `warnings` (sentences naming the songs).
- **`gpu`** — Control Cook and Unload GPU: `{ controlCook, unload, method, budgetMs, prerollSec, delayFrames, scenes,
  card }`. `method` is `progressive` (at most `budgetMs` milliseconds of releasing a frame) or `immediate`;
  `delayFrames` the frames a scene COMP waits off screen before its TOPs and POPs are released. `scenes` lists every
  scene COMP the component manages, the songs' in set-list order first: `{ comp, state, mem_mb }`, `state` one of
  `live`, `preroll`, `tail` (cooking), `unloading` (off screen, still cooking and keeping its memory while its delay
  runs or it is being released), `unloaded` (released, its cooking off), `loaded` (off screen, keeping its memory:
  Control Cook off), `mem_mb` its GPU memory in MB (measured at most twice a second), or null when it could not be
  read. TouchDesigner releases a COMP's TOPs and POPs (all but locked ones) the moment its cooking goes off, so with
  Control Cook on a scene COMP leaving the screen is `unloaded` at once when Unload GPU is off. The live scene, the
  next one in its pre-roll and a previewed or thumbnailed scene are never unloaded, a scene that comes back first
  cancels its unload (its memory still there), and locked operators keep their data. `card` is `{ name, source, loadPct, vramUsedGb, vramTotalGb, tempC, powerW }` (`source` `nvml`, NVIDIA's
  library, or `td`, TouchDesigner's own Perform figures, where load and power are null), or null with GPU Strip off.
- **`output`** — `{ w, h, aspect, fit }`: the show's output frame in pixels, its aspect (`w / h` as a number, 6
  decimals) and `fit` (`fit`, `fill`, `stretch` or `native`), how a scene's picture of another shape goes into it. The
  component's Resolution (1280 × 720, 1920 × 1080, 2560 × 1440, 3840 × 2160, 1080 × 1920 or custom), Aspect (from the
  resolution, 16:9, 4:3, 1:1, 21:9, 9:16 or custom) and Fit set it; `w` × `h` is the largest frame of that aspect
  inside the resolution. In TouchDesigner a TOP follows it with `op.Strukture.par.Resw` and `op.Strukture.par.Resh`
  (`Aspect` and `Fit` beside them; `Strukture` is the component's Global OP Shortcut).

The clock sources: `timecode` (LTC In, MIDI In for MTC, or Timecode CHOP, through Timecode OP), `artnet`
(ArtTimeCode on UDP Art-Net Port, 6454 by default; the port is open only while it is the source; the rate comes
from the packet's Type unless Frame Rate is set), `chop` (a CHOP channel of absolute show seconds), `internal` and
`project`. The first three are read the same way (below). The clock state is `INTERNAL` while the Clock Source is
Internal: the internal show clock runs through the whole set list, gaps included, from PLAY, GO FROM SCENE or a
Position; it is stopped when the project opens and never starts by itself. With Clock Source TouchDesigner Timeline
(`source` `project`, state `INTERNAL`) the seconds of TouchDesigner's own timeline are show seconds, resolved through
the scenes' Start TC exactly like timecode, with no freewheel and no hold. On timecode it is `LOCKED` while the
source gives a reading. Between readings
(timecode arrives 24 to 30 times a second, TouchDesigner draws 60) the time runs on with the wall clock, never more
than one timecode frame past the last reading. A reading with impossible fields (a frame at or past the rate, a
second or minute over 59, an hour over 23) is refused. A reading more than 2 frames from where the timecode should
be is followed only once 3 readings in a row continue each other, or one has stood for 3 frames (a locate while
stopped): a real jump lands within about four drawn frames, while a garbled reading (an LTC decoder fed a short audio
buffer reads a flipped bit for a frame) is refused; the time runs on meanwhile. Both kinds of refusal count in
`glitches`; a jump followed counts in `jumps` instead, never as a glitch, even when the sender sent one more frame of
the old place after a seek (a candidate set aside counts as a glitch only once 6 frames pass with no reading going on
from it). With no time to compare against (never locked, or `LOST`) the first reading is taken at once. Latency
(`latencyMs`, the Latency (ms) parameter) is added to the time while the reading runs: the timecode a decoder reads
is older than the sound heard with it. A reading unchanged for more than two timecode frames is **held**: the time is that reading
exactly, still `LOCKED`, no dropout, and `status` reads `Timecode held at <hh:mm:ss:ff>` (StruKture's TIMECODE OUT
keeps sending the frame a stopped transport stands on). Once the reading has stood still for at least 3 Ticks and
0.2 s the hold is **established** and `clock.held` is true; `held` is false in every other case. (One Tick after
TouchDesigner held a frame up, a source read a frame late can look held while the show runs: that is not an
established hold.) The Clock page's **Stalled TC** set to Lost (freewheel)
makes such a reading a loss instead, for a source that freezes its last value when its signal goes. With no reading
(no Timecode OP, or it carries no timecode) or a lost one the clock is `FREEWHEEL`, counting on at rate 1 from the
last good time for Freewheel seconds, then `LOST`; each loss after a lock adds one to `dropouts` (Art-Net: no
ArtTimeCode packet for 0.3 s). Timecode OP takes a CHOP: LTC In, MIDI In (MTC) or Timecode CHOP. None of them reports
a valid or lost signal, so the reading is all the component goes by. A timecode another operator carries (a Video
Device In TOP, say) reaches it through a Timecode CHOP in OP Reference mode. LTC through an Audio Device In CHOP needs
a buffer of 0.05 s or more (at 0.02 s the decoder reads garbled frames); the buffer delays the reading by about its
length, which Latency makes up.

### latency

`{ protocol, latencyMs }` sets the Latency (ms) parameter, 0 to 500 (`BAD_REQUEST` outside, or not a number), and
answers with `TdStatus` (its `clock.latencyMs` the new value). StruKture's MEASURE sends the latency it measured
between its playhead and TouchDesigner's timecode reading; the display shows it in the clock header.

### inspect

`op` is an absolute operator path of plain names (`/project1/scenes/night_signal`); anything else (a relative
path, a pattern) is `BAD_REQUEST`, and a path with no operator is `NOT_FOUND`. For a COMP the reply lists its
custom parameters; with `all=1`, or for a non-COMP operator, every numeric, toggle and menu parameter. Each `TdPar`
carries `name`, `label`, `style`, `page`, `min`, `max`, `normMin`, `normMax`, `clampMin`, `clampMax`,
`menuNames`/`menuLabels` (menus only), `mode`, `kind`, `drivable`, `reason`. A parameter that cannot be driven
(text, pulse, a Menu without entries such as a TOP's `chanmask`, ...) has `kind: null`, `drivable: false` and a
`reason`; one that is not in `constant` mode is `drivable: false` and the `reason` names the mode (`expression`,
`export`, `bind`); a read-only one is `drivable: false` ("it is read-only"). `children` lists child COMPs (`path`,
`name`, `type`), by name.

### scene

A bake: a `TdScenePayload` (`protocol`, `scene`, `channels`). The component validates the whole payload, builds the
scene off to the side and swaps it in whole; a failed or half-arrived upload leaves the old scene playing. A scene
whose `rate` differs from the component's is `REFUSED`.

`scene` is a `TdSceneRecord`: `id`, `name`, `order`, `startTc`, `startSec`, `fps` (the set list's timecode rate
label), **`rate`** (frames per second the bake was audited at, finite and greater than 0), `length` (seconds or
null), `sceneComp`, `target`, `bakeVersion`, `bakedAt`, `baker`, `worstError`, `thumbAt`. StruKture sends as `length`
the song's length on the set list: to its end or the next set-list song's Start TC, whichever comes first — whether
that next song has a scene or not — so a scene never owns the next song's time (null when the song's length is not
known). StruKture sends as `startSec` the start of the frame its TIMECODE OUT sends at the song's first sample:
⌊`off` × R + 1e-6⌋ / R, where R is the real frame rate (24000/1001 at 23.976, 30000/1001 at both 29.97s, else the
rate) and `off` the Start TC as TIMECODE OUT places it (label seconds `h·3600 + m·60 + s + f / fps`, `fps` 23.976 or
29.97 at those rates, times 1.001 at 23.976 and 29.97 NDF). At every rate but 29.97 DF that is the Start TC label's
own frame count over R; drop-frame labels drift from label seconds (up to two frames within each ten minutes, a tenth
of a frame an hour), so there TIMECODE OUT can start the song a frame or two either side of its label, and `startSec`
follows what it sends. A label TIMECODE OUT sends at show second τ is frame ⌊τ × R + 1e-6⌋, so the label read as its
frame count over R (drop-frame counted), less `startSec`, is the scene time to the frame. A scene with
`channels: []` is a scene of no lanes: it only switches its scene COMP on. StruKture bakes the lanes as the song
keeps them; MOODS are a live layer in StruKture and never part of a bake.

A channel is a `TdChannelPayload`: `id` (`c<n>`, unique in the scene), `op`, `par`, `kind` (`float`, `int`,
`toggle`, `menu`), `lane`, `keys`, and for `menu` a non-empty `menu` list of names (not allowed on other kinds).

Two optional fields go beside `scene` and `channels` with every bake that has channels (a scene of no lanes carries
neither); a component that does not read them ignores them:

- **`layout`** — the song's KEYFRAMES group tree and lanes as StruKture's KEYFRAMES panel shows them:
  `{ groups: { id, name, color, parent, order, collapsed }[], lanes: { channel, laneId, name, color, group, order }[] }`.
  `lanes` lists only the scene's channels (`channel` its `c<n>`, `laneId` StruKture's lane id, `name` the lane's
  display name, the same as the channel's `lane`); `groups` lists every group on the path to one of them, nested to
  any depth by `parent` (null at the top), `group` a lane's group (null at the top). `order` is the row's place in
  KEYFRAMES' list top to bottom over the whole tree — a group's header, then what is in it — so siblings sort by it
  (there are gaps where unbound lanes and other groups sit). `color` is `#rrggbb` as it looks in StruKture's DARK skin,
  or null. A rename, regroup or recolour does not make the scene STALE; it reaches TouchDesigner with the next bake.
- **`reference`** — each channel's value in the parameter's own units at every frame, from what StruKture plays:
  `{ rate, start, step?, channels }`. `channels` maps `c<n>` to base64 of little-endian float32s: the value at frames
  `start`, `start + step`, … (`start` 0, `step` absent meaning 1) up to the scene's closing frame,
  floor(`rate` × the time of its closing key), where frame k is k / `rate` s — the frame grid StruKture audits a bake
  on. A float is the lane mapped onto lo..hi and clamped as the parameter clamps; a toggle, integer or menu is the
  value (menu index) TouchDesigner gets. Past the song's last frame the value holds, as the closing key does. When
  every frame of every channel would pass 8 MiB of base64 in one scene, StruKture sends every 2nd frame instead (every
  4th, … until it fits) and says so in `step`.

A key is `[t, v, fn, inSlope?, outSlope?]`: `t` seconds from the scene start (finite, strictly increasing within a
channel), `v` the value, `fn` the function of the segment that **starts** at the key: `constant`, `linear` or
`cubic`. A `cubic` key's `inSlope` is the slope at the start of its segment (at this key) and `outSlope` is the
slope at the end of its segment (at the next key), both in value units per second; the component converts them to
TouchDesigner's per-frame slopes. A `cubic` key must carry both slopes (finite numbers); other keys must not carry
any. All numbers are finite.

**Chunked upload.** When one body is too big for the Web Server DAT, the client sends the JSON text of the
`TdScenePayload` in slices: `{ protocol, upload: { id, part, parts }, text }`, parts 0-based, in any order. The
component answers each non-final part with `pending: true`, `received` (parts held so far) and `parts`, and handles
the scene when the last part arrives. `upload.id` is a non-empty string of at most 200 characters, `part` and
`parts` are whole numbers (not booleans) with `parts` at most 4096, and `text` is a string; anything else, a `part`
outside `0..parts-1`, `parts` changing within an upload, or joined text that is not JSON is `BAD_REQUEST`. An upload
idle for more than 60 s is dropped, and at most 8 are held at once (a ninth drops the one idle longest); nothing of
a dropped upload ever reached the playing scene.

### verify

`times` (at most 20000 finite numbers, seconds from the scene start) are sampled by TouchDesigner on its own
channels exactly as it plays them. `values` is keyed by channel id, one value per time, in order.

### times

Set-list order, Start TCs and lengths only, without re-baking keys: `scenes` rows `{ id, order, startTc, startSec,
fps, length }`, `length` as in a bake (to the song's end or the next set-list Start TC). `updated` lists the ids
changed, `unknown` the ids the component does not hold.

### scenecomp

Makes a new scene COMP under the Scenes root from a template. `template` is `'2d'` or `'3d'` (the component's own
scene templates, `scene_templates`: a Scene CTRL page, Fx1 ... Fx10 floats 0–1 that FX lanes drive, and an Out TOP
`out1` at the output resolution, following `op.Strukture`), `'custom'` (a copy of the Template COMP when one is set,
not keeping the template's global OP shortcut, else the Template .tox loaded), `true` (the default: the component's
Default Template, one of those three) or `false` (an empty Base COMP); anything else is `BAD_REQUEST`. `name` is made a
legal operator name (an `n` in front of one that starts with a digit), with `_2`, `_3` ... when that name is taken,
and the COMP is placed below the root's lowest child. Returns its `path`, the `template` it was made from (`2d`,
`3d`, `custom` or `empty`) and, when it lands inside another song's scene COMP or holds one, `warnings`. `REFUSED`
when Scenes Root is not a COMP, Custom is asked for with neither Template COMP nor .tox set, the Template COMP holds
the Scenes Root, the Template .tox is not there, the component holds no scene templates (built before them), or a
template fails to build (nothing of it is left). The component's display makes the same COMPs (+ NEW and GENERATE
SCENE, which also gives the new COMP to a song).

### thumb

`POST` answers at once with `pending: true`. The component previews the scene at `at`, not playing, and two frames
later saves the scene COMP's first Out TOP (else Output TOP), fitted to 320x180, as a JPEG at
`strukture_timeline/thumbs/<safe id>.jpg` beside the project; it records `thumbAt` (row and sidecar) and puts the
preview that was on (or none) back exactly as it was. Measured: the still is
there 30 to 90 ms after the `POST`. While it is being made, another `POST` and a preview are `BUSY` and `GET` of that
scene answers 404 ("still being made"); a grab that failed answers 404 with the reason, and `status` says it, until
the next grab. `REFUSED`, whatever the scene, while show timecode runs (Clock Source LTC/MTC, Art-Net or CHOP
Seconds and the clock `FREEWHEEL`, or `LOCKED` without an established hold, or not read yet since Clock Source was set
to it) or the internal show clock plays, so a grab never disturbs a running show; also when the project was never
saved (thumbnails are kept beside it) or the
scene has no picture (no Out TOP, no Output TOP). A grab is taken while the hold is established (StruKture stopped
under HOLD), while timecode is lost or absent, or on a stopped internal clock: the show clock keeps reading its
source meanwhile (the output follows the preview for those frames), its state, held flag, time and `dropouts`
untouched.

`GET` returns the saved still as base64 in JSON (the native HTTP request returns text bodies) or 404.
`TdSceneSummary.thumb` is true while a saved still is there; removing the scene deletes it.

### preview

`id` previews that scene on its own time, at `at` seconds (default 0), running when `play` is true (default false).
A preview is not a clock source: the show clock keeps reading its source unseen, `clock` reports it as before, and
`preview` says what is previewed; the previewed scene drives while it lasts. `id: null` ends it and the show clock
drives again. `REFUSED` while show timecode runs (Clock Source LTC/MTC, Art-Net or CHOP Seconds and the clock
`FREEWHEEL`, or `LOCKED` without an established hold, or not read yet since Clock Source was set to it) or the
internal show clock plays, whatever the scene; `id: null` is never refused, but is `BUSY` while a thumbnail is being
made. A preview is taken while the hold is established, while timecode is lost or absent, or on a stopped internal
clock. One started while timecode is held, lost or absent ends by itself once the timecode reading moves (StruKture
plays): from held, when the reading leaves the held frame; from lost or absent, when a reading has appeared and then
moves (one that appears and stands still does not end it). `status` then reads `The preview ended: show timecode is
running.` for ten seconds, so pressing play in StruKture never leaves TouchDesigner on a preview. (Should that happen
during a thumbnail, the thumbnail finishes first.)

### setlist: what the component keeps

The component validates the whole body (`BAD_REQUEST`: `songs` not a list or over 1000 songs, a song id empty or
twice, `name` or `startTc` not text, `order` or `startSec` not a number, `length` neither a number nor null,
`sceneComp` neither null nor an absolute operator path) and keeps the songs in set-list order in the project (its
`setlist` DAT) and in a sidecar, `strukture_timeline/_setlist_<component id>.json` beside the saved project. Its
display lists every song: baked, NOT BAKED (a scene COMP, no bake yet) or NO SCENE. A scene COMP given in
TouchDesigner — a COMP or a .tox dropped on a song's row, PICK, + NEW, or ADD SCENES FROM FOLDER (each .tox of a
folder matched to a song by name, reviewed, then loaded) — is `assignedBy` `td`, stamped `assignedAt`, and a baked
scene follows it at once. It stands while StruKture keeps sending the `sceneComp` it sent before; once StruKture sends
that same COMP it adopted it (`assignedBy` `strukture`, the stamp kept), and when StruKture sends another COMP it
changed its own mind since, which wins (`strukture`, stamped now). A song StruKture sends for the first time with no
COMP has `assignedAt` null. A COMP given in TouchDesigner to a song the next `setlist` lacks (another StruKture
project open) is kept aside, not listed, and stands again when a `setlist` with that song comes back. While the show
plays, giving a baked song another scene COMP from the display, a drop, and REPLACE / KEEP BOTH take a second one
within 2 s. A scene COMP replaced under the same path (REPLACE, a delete and undo) is another operator: the component
tells by its id and drives the new one at once. A folder for ADD SCENES FROM FOLDER is picked in a folder dialog
(never while the show plays: it pauses TouchDesigner), dropped from Explorer, or typed.

### setlist: what StruKture sends, and what it does with `status.setlist`

StruKture POSTs `setlist` (`{ protocol, songs }`, `songs` rows `{ id, name, order, startTc, startSec, length,
sceneComp }`, `sceneComp` null when the song has none) on every connect, when TouchDesigner answers again, when another
`component` answers, and 300 ms after the set list changes (songs, their order, a Start TC, a scene COMP, the set
list's rate) — one request at a time, the whole set list each time, never the same one twice in a row. FILLER slots
are not sent; `order` counts the songs sent, from 0; `startSec` and `length` are what a bake sends for the song. It
reads only `ok`. `NOT_FOUND` means a component too old for it: StruKture says so once (GET COMPONENT) and sends no more
until the next connect. A STANDBY computer sends nothing. Nothing is sent before a project is open and loaded (StruKture
starting, its start screen, a project opening), and a set list of no songs is never sent (every song taken out, or only
FILLER slots): the component keeps the last set list it had.

From each `status` it takes the `setlist` entries with `assignedBy` `td`, by the component's merge rather than by any
clock (TouchDesigner's and StruKture's need not agree; `assignedAt` is shown, never compared): such an entry stands only
while StruKture sends what it sent before, so it is newer than StruKture's choice once the song's scene COMP in
StruKture is the one the last `setlist` this connection carried. Then it becomes the song's scene COMP (`sceneComp` null
clearing it) — one undo step with the song's lanes re-pointed (below), saved with the project, a LOG line, marked
"from TD", and sent back with the next `setlist`. A change made in StruKture and not sent yet is newer: the entry is
not taken, and the change wins when it goes. Nothing is taken before the first `setlist` of a connection (on connect
StruKture sends, then reads `status` again), nor on a STANDBY computer, during a bake, or before a project is open
and loaded; a computer that sent nothing this connection (a STANDBY one become LIVE) sends the set list from its next
poll. StruKture saves what it took as the song's `tdSeen` (`<assignedAt>|<sceneComp>`, kept out of undo): taken and
given back with Ctrl+Z — also before the send, or across a restart, while the component still holds it as `td` —
it is never taken again; StruKture posts one `setlist` with that entry's COMP (the component adopts it as
`strukture`) and then its own (which wins). Entries with `assignedBy` `strukture` are never taken.

When a song's scene COMP changes — typed, picked, NEW SCENE COMP, over MCP, or taken from TouchDesigner — StruKture
re-points the song's lanes in the same undo step: every lane whose operator is the old scene COMP or inside it goes to
the same relative path under the new one. Before that it inspects those paths (and the old operators it has not read)
while TouchDesigner answers: a parameter the new operator lacks, cannot drive or (for a LINKed lane) has of another
kind — or an operator `NOT_FOUND` — keeps the lane on the old operator, named in the LOG and the panel; with
TouchDesigner away the lanes move unchecked. A LINKed lane's binding moves (its id kept); a lane bound by its short name
is renamed to the new scene COMP's name (`scene_a › Hue` → `scene_b › Hue`), a long-form name takes the new path, and
a name the user gave keeps it; a lane bound by an operator name under TARGET gets a stored binding at its new operator
when StruKture had read the old one. A `target` that is the old scene COMP or under it moves to the same relative path
under the new one in the same step, inspected like the bindings (`NOT_FOUND` keeps it, said); the lanes named under it
then follow it without a stored binding; a `target` outside the old COMP stays. The LOG says `SCENE — <song>: N lanes
now drive <new COMP>; TARGET now <path>` (and what is unchecked); `touchdesigner_scene` returns it as `repointed`.

Lanes bound outside the song's scene COMP — by StruKture's own bindings, and `status.scenes[].bindingsOutside` while
connected (its length; a count is taken too) — mark the song's row, are named in the inspector and the bake's `notes`,
and are SHOW CHECK's `td-bindings-outside-scene` problem (song and lane names and the count, never the paths). A bake's
`notes` also name a lane whose name reads two ways (`geo1 › tx` with `geo1` both the scene COMP's name and an operator
under TARGET, which binds under TARGET as before the short names) and lanes named for another song's scene COMP that
bind to nothing.

A song's scene COMP that contains another song's (one path under the other; the same path is not) is taken all the
same — typed, picked, given over MCP or taken from TouchDesigner — with a warning: the panel row and the LOG say it, the
MCP result carries `warnings`, and SHOW CHECK's `td-scene-overlap` counts it as a problem from StruKture's own
assignments, whatever the component reports, since switching the outer COMP off can black out the scene inside.

ADD SCENES FOR ALL SONGS posts `scenecomp` once for every song without a scene COMP, one at a time. NEW SCENE COMP and
ADD SCENES FOR ALL SONGS send `template` as chosen (`TdSceneTemplate`): `'2d'` or `'3d'` (the component's 2D or 3D
scene template), `'custom'` (the user's own Scene Template; the panel's CUSTOM), `true` (the Default Template; the panel's
DEFAULT) or `false` (an empty COMP); a call over MCP without one sends none. Component 1.2.0 takes only `true` and
`false` and refuses a string with `BAD_REQUEST`: StruKture then posts again with `true` (its Template COMP) and says so
in the LOG, the panel and the MCP result. Component 1.1.0 ignores `template` and copies its Template COMP for every
choice, `false` too. While TouchDesigner plays the show, NEW SCENE COMP (like ADD SCENES) asks first: a second click in
the panel, `confirmLive` over MCP.

`status.output` (`TdOutput`, optional: `{ w, h, aspect?, fit? }`) is the show output's resolution: the panel's title bar
shows it (`1920×1080 · 16:9`, from `w`/`h`, or `aspect` as given when it is a string) and its thumbnail boxes take
`w / h` as their shape; without it they are 16:9. `touchdesigner_status` returns it as `output`.

StruKture reads the rest of what a newer component adds to `status`, and works without each: `gpu` (`TdGpu`) — the
title bar shows `card` as `GPU 52% · 6.2/23.9 GB · 62°C`, red at load ≥ 90 %, VRAM ≥ 90 % of `vramTotalGb` or
≥ 85 °C, where SHOW CHECK's `td-gpu-hot` warns (figures only, never the card's name); each set-list row shows its scene
COMP's `gpu.scenes` entry, matched by path (`LIVE 25 MB`, `UNLOADED`). `sceneOverlaps` (`TdSceneOverlap[]`, song ids)
joins StruKture's own overlaps, set-list songs only, in the panel rows and `td-scene-overlap` while connected; the
warnings an assignment gives stay StruKture's own. `clock.jumps` shows as `N JUMPS` beside the glitches. A `scene` or
`scenecomp` reply's `warnings` (strings) go to the LOG (`BAKE <song> — TouchDesigner: …`, `NEW SCENE <song> —
TouchDesigner: …`), the panel and the MCP result; a `scenecomp` reply's `template` is shown as what the COMP was made
from. `touchdesigner_status` returns `gpu`, `sceneOverlaps`, `output` and `clock.jumps` (null when absent).

Lane names are StruKture's alone (TouchDesigner sees them only as each channel's `lane`). CREATE LANES names a lane
`<scene COMP name> › <parameter label>` (`<scene COMP name> › <path under it> › <label>` inside the scene COMP; outside
it, by its path under TARGET) and stores the binding on it, so nothing depends on the name. A lane without a stored
binding binds by its name: the short form, its first part the song's scene COMP's own name, or the long form
`<operator> › <parameter> [lo..hi]`. SHORTEN LANE NAMES stores each name-bound lane's binding as it binds, then renames
it: a bake after sends the same channels (`op`, `par`, `kind`, keys); only `lane` differs.

## 3. Playback model

TouchDesigner samples each key curve at every frame of the scene's rate and blends linearly between frames (see
`touchdesigner/Struks_TD_kit/tests/fixtures/timeline/td_keys_golden.json`, the measured truth). After the last key
it holds the last segment's end value. The time index and the key times are float32. Consequences that bind clients:

- StruKture audits and verifies on that frame grid, not between frames.
- Key `times` sent for verification are float32-representable values, and StruKture evaluates its lane at those
  same times.
- Every channel ends with a closing key, so the held value after it is the one the bake meant.
- The frames are those of the scene's range: the component ends it 10 s after the scene's last key or its `length`,
  whichever is later, and TouchDesigner cuts it into ceil(rate × end) samples. A range that is not a whole number of
  frames spreads them over it, and the scene plays late, more and more towards its end (measured: 0.108 frame at
  104 s of a range of 12007.79 frames — a step a frame late, a fade 3e-4 off). StruKture closes every channel on the
  first whole second at least 1 s after the song, and the component makes the range end the smallest value at or
  after that end where rate × end is a whole number (a whole second at a whole-number rate; for 59.94 the first end
  whose 59.94 × end is whole in double precision), at a bake, in verify's copy and when a sidecar is loaded; scenes
  baked before are put right when the component starts.
- Each bake is read once into a table of every frame of the scene's range (the Animation COMP sampled on its own
  frame grid, so the table is what the Animation COMP plays, bit for bit), and playback picks the frame's row; an
  unchanged frame writes nothing. A bake is staged: the request validates it and starts building the new scene off to
  the side (at most about 12 ms of that frame), the rest — the keys in slices, the table read, the swap — runs a step
  per frame while the old scene plays, so a show running through a bake keeps its frame rate (TouchDesigner's own
  first read of a big Animation COMP, about 60 to 110 ms for 15,000 keys, is one step and cannot be split). A new bake
  of the live scene keeps its channels' hand changes (overrides), glides included.
- Frame-locked play: the scene time is put on the start of its frame at the Show Rate (a time a hair under a frame,
  floating error of the timecode's own frame, is that frame), so each timecode frame plays one whole scene frame
  however many times TouchDesigner cooks during it, and `clock.tc` is the frame being played.

## 4. Rate

The Show Rate (`TdStatus.rate`) and each scene's `rate` are part of the contract, because keys play on the frame
grid of that rate. The component refuses a scene whose `rate` differs from the Show Rate with `REFUSED`, naming it;
the client re-bakes at `TdStatus.rate`. The Show Rate is the Clock page setting (`showRate`): the incoming timecode's
rate once read (`auto`, else 30) or a set rate (23.976, 24, 25, 29.97, 30, 50, 60). It is independent of the rate
TouchDesigner cooks at (`cookRate`) or runs its timeline at: the component scales each scene's index to the timeline,
so a 30 fps scene plays exactly in a 60 fps project. The display shows `cookRate` beside it with MATCH (one cook a
show frame) and warns while they differ or frames drop. A scene held from before a Show Rate change keeps playing at
the rate it was baked at, with a warning to bake again. `scene.fps` is the timecode label and is unrelated to
`rate`.

At 29.97 (NDF and DF) and 23.976 the Show Rate is the frames timecode really runs a second, 30000/1001 and 24000/1001
(`TdStatus.rate` 29.97002997… and 23.976023…), the rate the timecode labels are decoded at (section 3): scene frame
N = ⌊(show time − `startSec`) × rate + 1e-4⌋ is then timecode frame N from the Start TC, at every rate. A scene
`rate` within 0.001 of 29.97 or 23.976 is the same rate (a bake that sent 29.97 is not refused), but one keyed at the
nominal 29.97 or 23.976 itself plays 0.1 % off the timecode, and `status` asks to bake it again.

## 5. Safety

- `safe_id(id)` makes a song id file-name safe for the sidecar files (`strukture_timeline/` beside the project);
  nothing from a request is used as a path without it.
- A sidecar is the bake's `TdScenePayload` plus `writtenAt` (UTC, to the microsecond), stamped by every bake and
  every `times` update; the project's scenes table keeps the same stamp. On start a sidecar written after the
  table's stamp is applied, so new Start TCs survive TouchDesigner closing before the project was saved.
- A sidecar that cannot be written or deleted (another program has it open) does not undo the bake or the removal:
  the reply carries `sidecar`, the sentence saying what went wrong (for `times`, one per scene id), and `status`
  says it too until it is put right.
- The scene id, channel ids and parameter paths are data, never code; the component never evaluates a request
  string. An `inspect` path must be an absolute path of plain names before it is looked up.
- The component never reaches off this computer; while it listens on the network every client needs the PIN
  (section 1).
