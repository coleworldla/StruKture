# StruKture MCP — connect any model

StruKture runs a local **MCP server** so a model can read the show (songs, analysis, lyrics, cues, notes, keyframes, routes, transport) and edit it through the same engine the panels use. Several clients can be connected at once, on the same show; their edits appear in the panels and undo like your own.

This page gives the exact steps for every kind of client: Claude, Codex, the editor agents (Cursor, Windsurf, Cline, Roo Code), Gemini CLI, LM Studio, local models (Ollama, Open WebUI, your own Python agent) and plain scripts.

**Building your own tools or working on StruKture itself?** The developer tools (`dev_state`, `dev_log`, `dev_eval`) and the helper's `--dev --repo <checkout>` repository tools let a model drive the running app while you build — see [Build your own tools](../README.md#build-your-own-tools) and [CONTRIBUTING.md](../CONTRIBUTING.md#use-a-model-while-you-build).

---

## 1. How it fits together

```
your MCP client ──stdio──▶ Helpers\strukture_mcp.py ──TCP 127.0.0.1:47410──▶ StruKture (Settings › MCP)
```

- **The server lives in the app.** Settings › MCP › **MCP server** switches it on; it listens on `127.0.0.1` only (never on the network) and every request carries a per-session **token**.
- **The helper is the bridge.** `Helpers\strukture_mcp.py` in StruKture's folder (`%LOCALAPPDATA%\Programs\StruKture`, or `C:\Program Files\StruKture` when it was installed for all users; Settings › MCP shows the path) is a standard MCP server over stdio. Your client launches it; it forwards tool calls to the app.
- **Discovery.** When the server starts, the app writes `%APPDATA%\StruKture\mcp.json` and `%LOCALAPPDATA%\StruKture\mcp.json` (`{"port": …, "token": …}`). The helper reads them, so you never type the token for the clients below. Settings › MCP › **Discovery file** shows where it was written, or why not. On a Mac the file is `~/Library/StruKture/mcp.json`; it also carries `version`, `build` and, while the UNREAL BRIDGE listens, `bridgePort` (never the bridge token) [0.41.0].
- **No file? Use the environment.** Set `STRUKTURE_MCP_PORT` and `STRUKTURE_MCP_TOKEN` before launching the client (or pass `--port` / `--token` to the helper). Set them before launching **StruKture** and the app starts its server with that fixed port and token — handy for scripted rigs. `STRUKTURE_MCP_DEV=1` exposes the developer tools without touching Settings.
- **Python.** The helper needs Python 3.10–3.12 with the `mcp` package. The stem engine's own interpreter has it: `%LOCALAPPDATA%\StruKture\stem-engine\Scripts\python.exe` (that is the `command` Settings › MCP fills in). Any other Python works after `pip install "mcp<2"`.

**Tools:** `get_project`, `set_order`, `activate_song`, `get_song`, `set_tempo_map`, `estimate_bpm_range`, `detect_tempo_markers`, `get_lyrics` / `time_lyrics`, `timecode_out`, `get_timecode_health` (the TIMECODE OUT dots — IN SYNC and 100 % SPEED per output; read-only), `get_show_check` (the SHOW CHECK verdict and every finding with its fix target — read-only; `refresh` checks again now; machine: this computer's readings; backup: the BACKUP pair while BACKUP is on), `get_backup_status` (BACKUP STRUKTURE: which of the two computers is LIVE, the other computer, the STANDBY's copy and its readiness — read-only) [0.43.0], `get_cues` / `add_cue` / `delete_cue`, `get_decks` / `adopt_cues` (DECK SYNC: the decks, their tracks, cues and songs; the DJ's rekordbox cues into a song), `get_reaper_file` / `import_reaper` / `export_reaper` (the REAPER round trip: markers and regions in and out), `get_notes` / `add_note` / `delete_note`, `get_keyframes` / `set_keyframes`, `get_lanes_feed` / `get_moods` / `lane_values` (a song's lanes exactly as StruKture plays them, the mood stack, every lane at one moment) [0.41.0], `get_curve_lab` / `apply_curve` (CURVE LAB: its behaviours, easings, shapes, presets and blend layer, read-only; a behaviour baked or a shape stamped on named KEYFRAMES lanes over a span, or between given keys; `preview: true` writes nothing) [0.64.0], `get_transport` / `transport` (play · pause · stop · seek · loop), `set_tempo` (the TEMPO slider) / `set_mood` (a MOODS fader) [0.41.0], `get_routes` / `set_route` / `add_route` / `remove_route` / `duplicate_route` / `get_route_values` / `set_route_override` (a route's GATE, MIDI NOTE routes and LIVE OVERRIDE [0.42.0]), `get_analysis`, `rename_keyframe_track` / `delete_keyframe_track`, `save_move` / `update_move` / `delete_move` / `save_template`, `get_settings` / `set_setting` / `set_destination` / `set_transport_app`, `show`, `get_guide` (the user guide this app ships: a topic, a section or the contents), `notch_status` / `notch_inspect` / `notch_link_lanes` / `notch_prepare` / `notch_live` / `notch_bake` / `notch_render` / `notch_export_osc` (the NOTCH BRIDGE: a Notch project's properties, lanes linked to them, a working copy for live testing, native keyframes baked into a copy, a render with the song's audio), `unreal_status` / `unreal_inspect` / `unreal_link_lanes` / `unreal_live` / `unreal_bake` / `unreal_open` (the UNREAL BRIDGE: the bridge and the Unreal paired with it, its level's properties, lanes linked to them, TEST LIVE, a Level Sequence baked in Unreal, OPEN IN UNREAL) [0.41.0], `blender_status` / `blender_inspect` / `blender_link_lanes` / `blender_live` / `blender_bake` (the same for the BLENDER BRIDGE: the open scene's values, lanes linked to them, TEST LIVE, a bake into Blender keyframes) [0.72.0], `ndi_sources` / `ndi_connect` / `ndi_frame` (the NDI VIEWER: list the NDI sources, receive one on its proxy stream, get the latest frame as a JPEG image), `earshot_status` / `earshot_describe` / `earshot_match` / `earshot_find` / `earshot_timeline` / `earshot_sheet` / `earshot_measure` / `earshot_ab` / `earshot_result` (EARSHOT: a model hears songs, stems, sections and audio files through earshot, run inside `strukture_mcp.py` on the stem engine's Python — Settings › MCP › EARSHOT switches them on; read-only) [0.46.0], `log`, `app_status`. Developer tools (`dev_state`, `dev_log`, `dev_eval`) and, with `--dev --repo <checkout>`, `repo_status` / `repo_tests` / `repo_typecheck` / `repo_build_frontend` / `repo_read` / `repo_search`.

Every snippet below is also in **Settings › MCP** with a COPY button and the real paths of your machine filled in. `<python>` and `<helper>` stand for the two paths shown there.

## Reuse and response tools [0.27.0]

The running app supplies the tool list and argument schemas. Refresh your client's tools after upgrading. The bundled Python helper forwards discovery, calls and error results; these tools need no separate client registration.

| Tools | What they do |
|---|---|
| `get_generators` | List generator IDs and source requirements; pass `generator` for its current parameter definitions and choices. |
| `run_generator` | Preview a generator on an active, analysed song's lane, then apply the returned plan. |
| `get_moves` / `place_move` | Discover saved moves, then preview and place one. |
| `get_snapshots` / `take_snapshot` / `restore_snapshot` | List a song's snapshots, capture a named lane/parameter/song snapshot, or preview and restore one. |
| `get_templates` / `apply_template` | Discover templates, then preview one for selected songs or the whole set. |
| `get_routes` / `set_route` | Read and edit route settings, including a frozen live RESPONSE and a GATE [0.42.0]. |

Use `libraryScope: "project"` or `"device"` for saved library discovery and placement. `get_moves` and `place_move` also accept `"builtin"` for MOVE LIBRARY’s 155 factory presets; discovery includes each preset’s category, description and source lane IDs. From 0.58.0 they include manimgx’s eases, timing curves and animation presets (categories `Eases`, `Timing curves`, `Animations`), each listed with its `source` — the manimgx function or animation it plays (`ease_out_bounce`, `Flash`) and `within`, how closely, as a share of the lane (0: exactly) — and `get_moves` takes `category` and `query` as MOVE LIBRARY’s CATEGORY and search box do (`query` matches a manimgx name in any spelling: `easeOutBounce`, `ease_out_bounce`). Use `placement.targetTrackId` for a single-lane move, or `placement.trackMap` to map source lane IDs to existing destination lane IDs. Unmapped source lanes use the usual name/parameter matching; invalid or duplicate explicit destinations are refused before any keys change.

Pass the chosen entry's ID as `moveId`, `snapshotId` or `templateId`. `songId` is an exact song ID and defaults to the active song where supported. Template destinations use `songIds` or `allSongs: true`. Save moves and templates through MOVE LIBRARY; their discovery tools return the IDs automation uses. Always read the tool's schema for its placement and scope choices.

### Preview, inspect, apply

`run_generator`, `place_move`, `restore_snapshot` and `apply_template` prepare a preview by default. They return a **planId**, a bounded summary of the changes, estimated export cost and any skipped or unresolved items, and do not write keys during preparation. `run_generator`'s preview also shows what it would write [0.31.0]: `keys`, the generated `[beat, value, mode?]` keys (up to 2,000; `null` above that, with `keysOmitted` saying how many), and `curve`, the lane before and after sampled at `previewPoints` even beats over the range (default 128, at most 1,024; `columns` names them `beat`, `before`, `after`) — judge a setting without applying it. The other previews do not return key arrays. `take_snapshot` is a bounded capture action and saves the snapshot immediately.

1. Discover a generator or saved entry and the destination song/lane IDs.
2. Call the write tool with its settings. For example, `run_generator` takes `generator`, `track`, `params`, `rangeMode` (`"section"`, `"loop"` or `"range"`), or explicit `from` and `to` beats, and `blend` (`"replace"`, `"add"` or `"multiply"`). The generator's defaults fill omitted parameters; MCP preparation does not change the GENERATOR panel's settings.
3. Inspect the returned cost and diagnostics. Known estimates above the export limits require explicit acknowledgement.
4. Call **the same tool** with only `{"planId":"<returned token>"}`. Add `"allowOverLimit":true` only after reviewing an over-limit estimate. To change settings, make a new preview; do not combine an old token with new settings.

A token expires after five minutes. The app retains at most ten pending plans and bounds each plan to 8 MiB, so a new preview may replace the oldest. A change to the project, affected song, keys, generator inputs or relevant export settings makes its preview stale; prepare again. A successful apply consumes the token and records one undo step, one LOG line of the show's own (beside the call's `mcp` line) and a detached recipe with the materialized keys. A no-op creates no edit. Validation or stale-plan failures leave the work unchanged. A cost acknowledgement permits writing keys; it does not bypass the actual export's limits or perform an export.

### Frozen route responses

`get_routes` returns each route's `response`, or `null` when unset. A `set_route` call validates all supplied fields before applying them together. This example shapes a live route; replace the ID with one from `get_routes`:

```json
{
  "id": "<route id>",
  "response": {
    "version": 1,
    "enabled": true,
    "shape": { "kind": "ease", "mode": "smooth" },
    "min": 0.1,
    "max": 0.9,
    "invert": false,
    "deadband": 0.2
  }
}
```

Shapes accept a named or custom keyframe ease, or `{"kind":"curve","payload":…}` containing an easing, recipe, Bezier, points or frozen scalar preset. Analysis behaviours are excluded. MIN/MAX must satisfy `0 <= min <= max <= 1`; deadband is `0…0.99`. Processing is input clamp, dead zone, shape, inversion, then range. OSC typing and MIDI conversion follow it; blackout and panic force zero afterwards. `{"id":"<route id>","response":null}` removes the response. Disabled and unset responses keep the old live output unchanged. Route RESPONSE does not change LightAct baked curves or default realtime broadcasts.

### Adding and removing routes [0.29.0]

| Tools | What they do |
|---|---|
| `add_route` | Add a ROUTING route — the same row **+ ROUTE** makes. All arguments are optional: `source` (a key or listed name, as `set_route` takes; default `AN·ENERGY`), `target` (a destination name from Settings › OSC & NETWORK; default the first enabled one), `addr` (a typed OSC address; omitted = automatic), `scope` (`"song"` = the active song, the default; `"all"` = every song, as the row's ALL chip makes it), `on`, `argType` (`"f"` / `"i"`), `response`, `gate` [0.42.0]. `kind` is `"OSC"` (the default) or `"MIDI NOTE"` [0.42.0] — see [Beat gates and live override](#beat-gates-and-live-override-0420); MIDI CC and DMX routes are made in ROUTING. |
| `remove_route` | Remove a route by `id`, as the row's **✕** does. |

Both act like the panel: the row appears in (or leaves) ROUTING, is saved with the project, and the LOG line ends in `(mcp)`. Keyframe lanes are those of the active song, and a `"song"` route needs a song to be active. A target that no enabled destination is named like goes to the first enabled one, exactly as in ROUTING (amber there); the result carries a `note` that says so and lists the enabled names.

```json
{ "source": "kf:<track id>", "target": "TouchDesigner" }
```

`PHASE·BEAT` / `PHASE·BAR` (keys `phase:beat`, `phase:bar`) are sources too: where the playhead is in the beat and in the 4-beat bar, 0–1 on the song's BPM / BEAT GRID. A bar starts on a downbeat [0.31.0]: on a song without a grid, PHASE·BAR counts from the analysis' first downbeat (it counted from its first beat, a beat late on a song whose downbeats sit on beats 1, 5, 9 …).

### Beat gates and live override [0.42.0]

`set_route` and `add_route` take `gate` — the route's **GATE** in ROUTING: what opens it, how long it stays open (**LENGTH**, in beats or bars, so it follows the tempo) and how it is sent (**SEND**). It is validated as the GATE editor's **APPLY** does, and a GATE nothing would open on the route's source is refused with why (so is a new `source` under a route's own GATE that it would leave closed). `null` takes the route's own GATE off — an ON· source or a MIDI NOTE route then plays its own again. Every field of one `set_route` call is one undo step.

```json
{
  "id": "<route id>",
  "gate": {
    "version": 1,
    "enabled": true,
    "length": { "n": 0.5, "unit": "beat" },
    "repeat": { "every": { "n": 2, "unit": "beat" }, "offsetBeats": 1 },
    "send": "edges"
  }
}
```

That opens the route on the 2 and the 4 for half a beat, and sends its value once as the GATE opens and a 0 as it closes. LENGTH runs from 1/16 beat to 64 bars (`"drawn"` = each SIGNAL NOTE's own length, for a NOTE· lane with no REPEAT); REPEAT every ¼ to 64 beats in quarter beats or 1 to 64 whole bars, `offsetBeats` (STARTING ON − 1) in quarter beats; `send` is `"stream"` (the value at every send while open, 0 while closed) or `"edges"`; `enabled: false` keeps the settings and plays the route as if it had none. What opens it: `on:beat` / `on:bar` / `on:phrase` / `on:section` (**ON·BEAT**, **ON·BAR**, **ON·PHRASE** — 8 bars from bar 1 — and **ON·SECTION**, on the song's BPM / BEAT GRID) on their own line; `kick`, `lyric:word`, `deck:<n>:hit` and `sn:<lane>` on each hit or note; the live pulses (`ess:onset`, `ess:beat`, `deckess:<n>:onset` / `beat`, `rt:onset`, a plugin's hit or pulse lane) each time they rise past 0.5; any other source only with a REPEAT. Closed is exactly 0. A GATE changes ROUTING's live OSC, MIDI and DMX only.

| Tools | What they do |
|---|---|
| `add_route` `kind: "MIDI NOTE"` | A route that plays one MIDI note per GATE opening — note-on with the value as velocity, note-off as it closes — to Settings › MIDI › Output device, never while it is None. `note` (0–127; default the next free one from 36) and `channel` (1–16; default 10) in place of `addr`. A source with no beats or hits of its own starts with a GATE every beat, ½ beat long, unless `gate` is given. |
| `set_route_override` | **LIVE OVERRIDE**, as double-clicking a route's live value in ROUTING: `{ "id": "<route id>", "value": 0.8 }` sends 0.8 instead of what the route computes (after its RESPONSE, GATE and INT) until `"value": null` releases it. Never saved and no undo step; setting and releasing each go out once at once, streaming or not, and releasing an EDGES or MIDI NOTE route sends its 0 or note-off, never an opening. BLACKOUT still sends 0 over it; PANIC, the route switched off or removed, its song leaving and opening a project release it. SHOW CHECK warns while one stands. |
| `get_routes` | Each route's `gate` (its own, or `null`), `gateLabel` (what opens it, how long, how it sends — an ON· source's or a MIDI NOTE route's own included), `gateImplicit` (the label is the source's own GATE), `override`, `kindChoice` (`OSC`, `MIDI CC`, `MIDI NOTE` or `DMX`, as the row's kind) and `midiNote` (`{note, channel}`). |
| `get_route_values` | Each route's `gate` — `open`, `why` it is closed, `label`, `carries` (`stream`, `edges`, `notes` or `level`), `implicit` and `nextOpenInSec`; `null` when ungated — and `override`. |

### Everything a model does shows [0.29.0]

- **Every call is a LOG line** under `mcp`: the tool, its arguments (all of them in the line's detail) and the time it took, or `refused: <why>` as a warning. A read a client polls (`get_transport`, `ndi_frame`) stays one line per client and tool, updated where it stands (×N) [0.41.0]; a client that sends `"client": "<its name>"` is named in it. The `log` tool's own line is its record.
- **The MCP chip** in the top bar shows the last call from a model's first one on; click it for the LOG filtered to `mcp`. Settings › MCP › RECENT CALLS keeps the newest 20.
- **FOLLOW THE MODEL** (on by default; the chip's FOLLOW or Settings › MCP) brings each write into view: its panel opened as a floating panel or brought forward, the lane or cue it made selected. Previews (`run_generator` and the other two-step tools without `planId`) write nothing and move nothing. A read never opens the LOG [0.41.0]: a model's first read of a session opens its panel when that panel is closed (`get_show_check` SHOW CHECK, `get_decks` DECK VIEWER, `notch_status` NOTCH BRIDGE, `unreal_status` UNREAL BRIDGE …), and after that polling it moves nothing; `get_guide` opens its section, at most once a minute per section; a read with `"quiet": true` among its arguments (a client polling for itself, such as StruKture Link) changes no view at all.
- **BACKUP** [0.43.0]: with BACKUP on, only the LIVE computer takes writes. On a STANDBY every write tool is refused with `this computer is STANDBY (BACKUP) — model writes go to the LIVE computer; get_backup_status says which one is LIVE` (a warning line under `mcp`); reads, `show` and `log` still work. A model can never TAKE OVER, RECLAIM, switch BACKUP on or off, pick its network or port, or read the pair token — `get_backup_status` gives only the token's last four characters and never an address. A model's first `get_backup_status` opens Settings › BACKUP with FOLLOW THE MODEL on. A write on the LIVE computer reaches the STANDBY's copy within a second or two.
- **`show`** points at anything: `{ "panel": "CUE SHEET" }`, `{ "lane": "<lane id>", "fromBeat": 32, "toBeat": 64 }`, `{ "cue": "Drop hit" }`, `{ "logFilter": "mcp" }`, `{ "settings": "transport" }`, `{ "unrealRow": "bake" }` [0.41.0], `{ "blenderRow": "bake" }` [0.72.0]. It changes the view only.

### EARSHOT — a model hears the music [0.46.0]

With **Settings › MCP › EARSHOT › Let models hear** on (and **INSTALL EARSHOT** done once), the app offers the `earshot_*` tools; off, only `earshot_status`, which says so. A call names what to hear — `song`, `stem`, `section`, `from` / `to` (song seconds) or an absolute `file` — and the app answers with a listen order the bundled `strukture_mcp.py` hears itself, in the stem engine's Python, with earshot's own tool functions ([earshot](https://github.com/Leonxlnx/earshot) 0.4.0, MIT): the models load on the first listen of a session (20 to 60 s) and stay loaded. So the client must start `strukture_mcp.py` with the stem engine's Python (the Settings › MCP snippets do); a raw-TCP client gets the order itself, not the listen. A listen longer than `wait` (default 45 s, at most 55 — under the 60 s Codex gives a tool call) answers `{"listening": true, "job": N}`; `earshot_result {"job": N}` collects it. Each listen that ends is a LOG line of its own (`EARSHOT heard …` / `EARSHOT could not hear …`), written through the `log` tool. EARSHOT is read-only and works on a STANDBY; nothing is uploaded, and earshot runs offline after the install.

### Lanes, analysis and settings [0.29.0]

| Tools | What they do |
|---|---|
| `rename_keyframe_track` | Rename a KEYFRAMES lane (and set its own OSC address) — one undo step. Routes keep reading it; the result counts them, and `set_route {id, source: "kf:<lane id>"}` renames an automatic address after it. |
| `delete_keyframe_track` | Delete a lane as the lane menu does — one undo step; routes reading it go MISSING and are counted. |
| `save_move` / `save_template` | SAVE MOVE (a beat range of lanes, chosen keys or a parameter) and SAVE TEMPLATE (the song's layout, its routes and bindings, keys with `includeKeys`) to the project or device library; the ids are what `place_move` / `apply_template` take. |
| `get_analysis` | The analysis curves at full resolution (30 values a second) or a lower rate, with the beats, downbeats and sections of the span; at most 20,000 values a call (with no `fps`, a span too long for the full rate comes at the highest rate that fits, and the result says which). Baking a curve into a lane (`run_generator`) is still the way to give TouchDesigner a lane. |
| `get_settings` | Settings › OSC & NETWORK and TRANSPORT as they stand. |
| `set_setting` | One OSC & NETWORK value: `sendIntervalMs`, `publishRealtimeLanes`, `mirrorOn`, `mirrorHost`, `mirrorPort`. |
| `set_destination` | Add (`name`, `host`, `port`), change or remove (`remove: true`) a destination. |
| `set_transport_app` | One transport app by id or name — `on`, `host`, `port`, `preset`, `streamPosition`, `perSong`, `tcChase`, `booleans`, `sendOver` (LightAct: `osc` or `api`), `syncLock` (STRUKTURE SYNC LOCK, with `api`), `addresses`; `create: true` adds one, `remove: true` removes it. |

Every settings change is a LOG line ending in `(mcp)` and shows in an open Settings at once; settings are saved with the project.

### Timing for TouchDesigner [0.31.0]

| Tools | What they do |
|---|---|
| `get_route_values` | What each ROUTING route of the active song carries right now: `input` (the source at the playhead), `value` (what it sends now — through RESPONSE, GATE, INT rounding, OVERRIDE and BLACKOUT, as the row's meter shows), `gate` and `override` [0.42.0], `sent` (the value it last sent), `sentMsAgo` and `sends` (how long ago, and how many sends since the app started; `null` = never), with `positionSec`, `playing` and `streaming` (routes stream only while ROUTING streams: the song playing, capture live, LIVE ANALYSIS, a plugin, ESSENTIA LISTEN or a DJ deck playing; GATE openings and closings and an OVERRIDE's set or release go out at once, streaming or not). `id` = one route; `all: true` = every route of the project. Confirms a route is live without reading it in TouchDesigner. |
| `update_move` | Change a saved MOVE in place instead of saving `… v2`: a new `name`, and / or its keys captured again with `save_move`'s arguments (a `range` with only `from` / `to` captures the lanes it was saved from). The id stays, so `place_move` calls and recipes keep working. One undo step and one LOG line; built-in presets cannot be changed. |
| `delete_move` | Delete a saved MOVE (`moveId`, `libraryScope`) as MOVE LIBRARY › DELETE does — one undo step; keys a placed move already wrote stay. |
| `set_destination` `timestamp` / `rateHz` | **TIME**: `timestamp: true` makes every send to that destination one OSC bundle that starts with `/strukture/time t beat bar playing tick heard` — `t` the song second its values are for (the transport position as the send leaves), `beat` the keyframe-lane beat, `bar` bar index + fraction, `playing` 1/0, `tick` the destination's counter, `heard` the song second the speakers play (`t − heard` = the output latency the values lead the sound by). **RATE**: `rateHz` 1–120 sends to it on a timer of its own (0 = the send interval). `get_settings` reports `rateHz`, `effectiveRateHz` and `timestamp` per destination. See [OSC.md](OSC.md) › Timing in the live stream. |
| `set_destination` `allLevel` | **ALL LEVEL**: the address level every-song (ALL) routes to a destination get where a song route has its song — `"all"` makes `/strukture/TD/all/an_bass` beside `/strukture/TD/strata/an_bass`, so a receiver that strips three levels reads both. `""` (the default) keeps two levels. Setting it moves the automatic addresses of the ALL routes to that destination (typed ones stay) and returns them as `movedRoutes`; `get_settings` reports each destination's `allLevel`. |
| `get_guide` | Read the user guide that ships with the app — the guide of the installed version: `topic` (a few words) gives the best sections as Markdown with their ids, more that matched and the panels they name; `section` (an id) gives one whole; nothing gives the contents. `maxChars` (default 12000, up to 40000) bounds the text. Every connecting model is told (server instructions) to read it before walking someone through a panel or workflow. With FOLLOW THE MODEL the USER GUIDE panel opens at the section; `show { guide: id }` opens it anywhere. |
| `notch_status` | The NOTCH BRIDGE as it stands: the Notch project and composition, which KEYFRAMES lanes drive which Notch properties (and lanes that name nothing), where PREPARE / BAKE / RENDER write, TEST LIVE (what the StruKture Link node in Notch last reported), a running job's progress and the last report of each step. |
| `notch_inspect` | Read a Notch project (`project`, a `.dfx` path — never written) and one `composition`: its nodes and one-number properties (saved value, the range a lane maps onto, keys, modifiers, the lane that drives it). `filter`, `maxProperties`. The project becomes the panel's. |
| `notch_link_lanes` | CREATE LANES: `properties: [{ node, property, group?, lo?, hi? }]` — a KEYFRAMES lane each, named `Node › Property [lo..hi]`, one linear key at beat 0 on the saved value. Skips a property a lane drives already. One undo step. |
| `notch_prepare` / `notch_bake` | Write `<project>_WORK.dfx` (for TEST LIVE) / `<project>_BAKED.dfx` (the lanes as native Notch keyframes, read back and checked at every frame; `fps`, `detachDrivers`, `precision` — `standard` or `fine`, BAKE's PRECISION [0.41.0]). An existing file needs `replace: true` — ask the user first. Return the report. |
| `notch_export_osc` | CREATE NOTCH PROJECT: a Notch project with a receiver (an OSC Modifier) for every OSC message of the show, in `Notch OSC` beside the saved project. Copies every OSC route that is on to Notch, gives every KEYFRAMES lane that has keys and no OSC route one of its own, and switches the Notch destination on. `lanes: false` leaves those lanes out, and the show keeps it as the panel's switch. A route switched off or taken out of ROUTING stays out. `preview: true` counts and changes nothing. A `.dfx` that is there is never written: the list beside it is, and the project follows it. |
| `notch_live` | TEST LIVE `on` / off: the live link on 127.0.0.1:47910 that the StruKture Link node in Notch Builder follows. |
| `notch_render` | RENDER the baked copy with NotchRenderNodeCLI (`fromSec`, `toSec`, `codec`, `width`, `height`, `audio`, `alpha`, `replace`): starts it and returns; `notch_status` shows the frame it is on and the report. |
| `unreal_status` [0.41.0] | The UNREAL BRIDGE as it stands: the bridge (on, where it listens, the port, the beacon; `retrying` while a start that failed — the adapter not up, the port held, listening failed — is tried again every 5 s), the Unreal that drives the panel (computer, level, versions, its clock sync — the best round trip and the drift of the offset over the last minute, the raw offset for diagnosis only — whether it is a test client), the ones watching, the last refusal and why, TEST LIVE (lanes applied, lanes whose actor is missing, FEED and APPLIED — or why an Unreal that follows applies none of the lanes, and whether it is a test client), the bindings for the active song, the moods that are up, a bake running and the last report. The bridge token only as its last four characters. |
| `unreal_inspect` [0.41.0] | What Unreal reports about its open level: actors as the Outliner labels them, their components and keyable number properties — value, the range a lane gets by default, whole numbers, mobility, the lane that drives it. `filter`, `maxProperties`; `refresh: true` asks Unreal again (at most every 30 s, never while the transport plays). |
| `unreal_link_lanes` [0.41.0] | CREATE LANES: `properties: [{ actor, property, component?, lo?, hi? }]` — a KEYFRAMES lane each, named `Actor › Property [lo..hi]`, one linear key at beat 0 on the current value. Skips a property a lane drives already. One undo step. |
| `unreal_live` [0.41.0] | TEST LIVE `on` / off for the Unreal that drives the panel. Refused while the bridge is off: the user switches it on in Settings › UNREAL BRIDGE. |
| `unreal_bake` [0.41.0] | BAKE: Unreal writes the active song's lanes it binds into a Level Sequence, checked at every frame, and the report comes back (up to 45 s; longer, `started: true` and `unreal_status` follows it). `assetName`, `fps`, `startAt` (`song` / `timecode`), `includeAudio`. An existing sequence needs `replace: true` — ask the user first: it replaces the revision the earlier refusal named (the panel asks REPLACE? too), else the one Unreal names when asked, never an unseen newer one. A model cannot switch the bridge on, change its network or port, or read its token. |
| `unreal_open` [0.41.0] | OPEN IN UNREAL: Unreal opens a Level Sequence in Sequencer — `assetPath`, by default the one the active song's last bake wrote — and the answer comes back (`open: true`, or Unreal's refusal). Refused while the transport plays with TEST LIVE on. FOLLOW THE MODEL opens UNREAL BRIDGE at its BAKE row. |
| `blender_status` [0.72.0] | The BLENDER BRIDGE as it stands: where it listens, the Blender that drives the panel (computer, `.blend` file, scene, versions, clock), TEST LIVE, what each lane of the active song drives, the moods that are up, a bake running and the last report. The bridge token only as its last four characters. |
| `blender_inspect` [0.72.0] | The objects of the open scene and the values that can take a lane, in their groups (Transform, Light, a material, a modifier …): the value now, its unit, the range a lane gets by default, the lane that drives it. `filter`, `maxProperties`; `refresh: true` asks Blender again (at most every 30 s, never while the transport plays). |
| `blender_link_lanes` [0.72.0] | NEW LANES: `properties: [{ object, property, group?, lo?, hi? }]` — a KEYFRAMES lane each, named `Object › Group › Property [lo..hi]`, one key at beat 0 on the current value. Skips a value a lane drives already. One undo step. |
| `blender_live` [0.72.0] | TEST LIVE `on` / off. Refused while the bridge is off: the user switches it on. |
| `blender_bake` [0.72.0] | BAKE: the active song's linked lanes as keyframes in the open scene, checked at every frame, with the report (up to 45 s; longer, `started: true` and `blender_status` follows it). `fps`, `startAt` (`song` / `timecode`), `includeAudio`. Keyframes that are there need `replace: true` — ask the user first. Nothing is saved, and one undo in Blender takes it back. |
| `set_mood` / `set_tempo` [0.41.0] | A MOODS fader (`mood`: its name or id, `weight` 0–1) and the TEMPO slider (`percent`, 50–150; 100 = the song's own speed), as the fader and the slider move them: no undo step, each call one LOG line. While the song plays, `set_tempo` (like the slider) also writes the transport's one `TEMPO 110 % @ 0:50.20` line — the new speed and where it took effect; the music goes on, so there is no stop or play line. FOLLOW THE MODEL opens MOODS for `set_mood`; TEMPO is in the transport bar, always on screen. DECK SYNC's pitch stays the DJ's — no tool moves it. |
| `get_lanes_feed` / `get_moods` / `lane_values` [0.41.0] | A song's lanes exactly as StruKture plays them (timing, every lane with its stored name and default mode, keys with every mode spelled in plain decimals, the groups, the mood stack for the reader to apply; with `baked: true` also the keys with the moods that are up baked in, what BAKE bakes — ask for that when you bake, not in a poll) with a version that answers `unchanged` when sent back — with no `song`, the song `get_transport` names (the engine's, or the one loading), never the set list's highlighted one; the mood stack in order and which lanes it reshapes; every lane at one moment, raw and as the moods shape it. Reads for programs on this computer — Unreal on another one gets the same through the UNREAL BRIDGE. |
| `get_transport` `lightact` [0.72.1] | How LightAct stands with the song while StruKture drives it over its API: `phase`, `offSec` (seconds ahead of what is heard, minus = behind), `fixes`, `timeline`, `words`; null otherwise |
| `lightact_send` / `lightact_options` [0.72.1] | SEND TO OPEN LIGHTACT (without `send: true` it only says what would happen) and *Hold the last value to the layer end* (`hold`, `songs`: `active` or `all`). The LIGHTACT BRIDGE's other tools are in the user guide |
| `show` `route` / `move` | A route id flashes its ROUTING row (with its live meter) and scrolls it into view; a move id opens MOVE LIBRARY on that move's collection with it selected. FOLLOW THE MODEL does the same after `add_route`, `set_route`, `set_route_override` [0.42.0], `duplicate_route`, `save_move`, `update_move`, `delete_move`, `save_template` and `take_snapshot`. `{ "unrealRow": "live" }` (or `connection`, `bindings`, `create`, `bake`) opens UNREAL BRIDGE at that row [0.41.0]. |
| **FOLLOW THE MODEL › LOG** | With FOLLOW THE MODEL on, the LOG comes into view when a model writes: a write while it is closed opens it small in the workspace's bottom-right corner, and a write brings a floating LOG forward before its own panel shows over it; a read never opens or raises it [0.41.0]. |
| `set_grid_offset` | Move the active song's BPM / BEAT GRID by `offsetBeats` (signed; −0.43 = every line 0.43 beat earlier, 1 = the bars a beat later). Beats, downbeats, PHASE·BEAT / BAR, the KEYFRAMES bars, BAR RAMPS, the GENERATOR and `/strukture/time` follow; keys and notes stay where they are in time. A song without a grid gets one. One undo step, a `tempo` LOG line, WAVEFORM in view. Returns the move in ms, `gridOffsetBeats` and the new `gridConfidence`. |
| `align_grid` | The grid line nearest the kick at `t` (within half a beat) onto the kick's attack — read from the decoded audio to about a millisecond (`fromAudio`; else the analysis' 30 fps frame). `bar: true` makes that kick beat 1 of a bar. |
| `gridConfidence` (in `get_song`, `get_analysis`) | How well the grid lines up with the kicks: `score` (share of kicks within 0.1 beat of a line), `consistency` (how alike their offsets are), `offsetBeats` / `offsetMs` (positive = kicks after the lines), `suggestedOffsetBeats` (the `set_grid_offset` that puts the lines on them; 0 = already on or no agreement), `downbeatShare`, `resolution` (`audio` / `frames`). `get_song` also has `gridOffsetBeats`, how far the grid was moved from the analysis. Check it before building on a grid. |
| `get_song` | Also `beatDur` and `bpmExact` **exact** (never rounded — 0.417 for a 144 BPM song drifted 0.17 beat by beat 211) and what the lanes run at — on a song with a BPM / BEAT GRID, its first range, not the detected tempo (`detectedBeatDur`) — and `audioPath`, the audio file the song was imported from (a song never stem-separated has no other copy). Keyframe lanes count beats from 0 s: a lane beat *b* is at *b* × `beatDur` seconds on a one-tempo grid; across `tempoMap` ranges each range runs at its own `bpm` from its `start`. |

---

## 2. Claude Desktop

1. Claude Desktop › Settings › Developer › **Edit Config** opens `claude_desktop_config.json`.
2. Paste (merge into an existing `mcpServers` block):
   ```json
   {
     "mcpServers": {
       "strukture": { "command": "<python>", "args": ["<helper>"] }
     }
   }
   ```
3. Restart Claude Desktop. The hammer icon lists the StruKture tools; ask "what's in the current StruKture set list?" to test.

## 3. Claude Code (CLI, desktop app, IDE extensions)

```bash
claude mcp add strukture -- "<python>" "<helper>"
```

The tools appear in every session (`/mcp` lists servers). For working on StruKture itself add the developer server: `claude mcp add strukture-dev -- "<python>" "<helper>" --dev --repo "C:\path\to\StruKture"` (your checkout).

## 4. Codex (CLI and IDE extension)

Either run once:

```bash
codex mcp add strukture -- "<python>" "<helper>"
```

or paste into `%USERPROFILE%\.codex\config.toml` (macOS / Linux: `~/.codex/config.toml`), shared by the CLI and the IDE extension:

```toml
[mcp_servers.strukture]
command = "<python>"
args = ["<helper>"]
```

Restart the Codex session; `codex mcp list` shows the server. `AGENTS.md` in the repository tells Codex how the project is built and released.

## 5. Cursor

Project scope: create `.cursor/mcp.json` in the project. User scope: `%USERPROFILE%\.cursor\mcp.json`. Same JSON as Claude Desktop:

```json
{ "mcpServers": { "strukture": { "command": "<python>", "args": ["<helper>"] } } }
```

Cursor Settings › MCP shows the server with a green dot once the helper answers; toggle it if it was added while Cursor was open.

## 6. Windsurf (Codeium)

Windsurf › Settings › Cascade › **MCP servers › Configure** opens `~/.codeium/windsurf/mcp_config.json`. Paste the same `mcpServers` JSON and press **Refresh**.

## 7. Cline and Roo Code (VS Code)

Open the extension's **MCP Servers** panel › **Configure MCP Servers** (it edits `cline_mcp_settings.json` / `mcp_settings.json`). Paste the same `mcpServers` JSON. Both extensions restart the server on save and list its tools; allow the tools you want auto-approved.

## 8. Gemini CLI

Add to `~/.gemini/settings.json` (Windows: `%USERPROFILE%\.gemini\settings.json`):

```json
{ "mcpServers": { "strukture": { "command": "<python>", "args": ["<helper>"], "timeout": 60000 } } }
```

`/mcp` inside Gemini CLI lists the tools.

## 9. LM Studio (local models)

LM Studio 0.3.17+ hosts MCP servers for its local models. Program › **Install** › **Edit mcp.json**, paste the same `mcpServers` JSON, save. In a chat, enable the `strukture` integration for the model. Models that support tool calling (Qwen, Llama 3.1+, Mistral, Gemma 3 …) will call StruKture's tools.

## 10. Ollama and other local models

Ollama has no MCP host of its own. Three ways that work today:

- **Open WebUI** — run `mcpo` (`pip install mcpo`) to expose the helper as an OpenAPI tool server: `mcpo --port 8000 -- "<python>" "<helper>"`, then add `http://localhost:8000` under Open WebUI › Settings › Tools. Every Ollama model with tool support can then use StruKture.
- **Your own Python agent** — the official `mcp` client library talks stdio to the helper:
  ```python
  from mcp import ClientSession, StdioServerParameters
  from mcp.client.stdio import stdio_client
  params = StdioServerParameters(command=r"<python>", args=[r"<helper>"])
  async with stdio_client(params) as (read, write):
      async with ClientSession(read, write) as session:
          await session.initialize()
          tools = await session.list_tools()
          result = await session.call_tool("get_transport", {})
  ```
  Feed `tools` to your model (Ollama's `/api/chat` accepts a `tools` list) and run the calls it emits.
- **Any framework with an MCP adapter** — LangChain (`langchain-mcp-adapters`), LlamaIndex, Semantic Kernel, PydanticAI and OpenAI Agents SDK all take a stdio server definition of the form `command` + `args`; use the two paths from Settings › MCP.

## 11. Scripts and agents without an MCP library (raw TCP)

The app itself speaks newline-delimited JSON. Read the port and token from `%APPDATA%\StruKture\mcp.json` (or the environment), connect to `127.0.0.1:<port>` and keep the connection [0.41.0]: send one line per request, each with its own `id`, and read one line per answer, matched by `id` (answers to parallel requests can come back in any order). Add `"client": "<your program's name>"` once and the LOG names you:

```json
{"id":"1","token":"<token>","client":"My show script","method":"tools/list","params":{}}
{"id":"2","token":"<token>","method":"tools/call","params":{"name":"get_transport","arguments":{}}}
{"id":"3","token":"<token>","method":"tools/call","params":{"name":"transport","arguments":{"action":"play"}}}
```

PowerShell example:

```powershell
$d = Get-Content "$env:APPDATA\StruKture\mcp.json" | ConvertFrom-Json
$c = New-Object Net.Sockets.TcpClient('127.0.0.1', $d.port); $s = $c.GetStream()
$w = New-Object IO.StreamWriter($s); $r = New-Object IO.StreamReader($s)
$w.WriteLine((@{ id = '1'; token = $d.token; method = 'tools/call'; params = @{ name = 'get_transport'; arguments = @{} } } | ConvertTo-Json -Compress -Depth 5)); $w.Flush()
$r.ReadLine()
```

Errors come back as `{"id":…, "error": {"code": 401, "message": "bad token …"}}`; a `tools/call` result carries `content` (text) and `isError`.

An error with `"id": null` answers no request of yours by id: StruKture refused the line before it reached the app, so nothing ran — `-32003` (32 connections are open already: close the ones you no longer use; the connection closes), `-32600` (a request line over 1 MB; the connection closes) or `-32700` (a line that is not one strict JSON object in valid UTF-8 nested at most 64 deep: a single quote, an overlong or invalid UTF-8 byte, a NUL or a raw control character in a string, a trailing comma or anything after the object is refused before it is parsed). With one request in flight it is that request's answer; never wait on for an id after it. Before it closes a connection, the gateway stops sending and reads what the client still sends (a refused 33rd connection for up to 10 s), so the error line can be read. Each refusal is in StruKture's LOG too — the first of a kind at once, the same kind again within a minute as a count when that minute ends — and so is a request that got no answer in 300 s.

---

## 12. Checking a setup

- **Settings › MCP › Status** must read RUNNING. **Discovery file** says where the token was written; a red line there explains a write failure.
- Run the helper's self-test in a terminal: `"<python>" "<helper>" --check` prints the tool list or the reason it cannot reach the app.
- In the client, look at the tools: StruKture's own when the helper reaches the app, `app_status` alone when it does not. Calling `app_status` then says what was tried (each discovery copy, the environment, the command line).
- The order does not matter: a client that connected while StruKture was closed is told within seconds of the app answering that the tools changed (`notifications/tools/list_changed`), and again when the app closes. A client that does not act on it shows them after a refresh of its tools or a reconnect.

## 13. Troubleshooting

| Symptom | Cause · fix |
|---|---|
| `bad token` / 401 | The client read a stale copy of the discovery file. Since 0.17.3 the helper tries every copy and skips stale ones; the app rewrites both copies while it runs. If it persists, switch Settings › MCP › MCP server off and on, or set `STRUKTURE_MCP_PORT` / `STRUKTURE_MCP_TOKEN` from the values in Settings › MCP. |
| `port … is already in use` | Another StruKture window (or another program) holds the port. The app walks up to nine ports; the discovery file names the one that answered. Change **Port** in Settings › MCP if you need a fixed one. |
| Discovery file NOT WRITTEN | The red text in Settings › MCP says why (access, sharing violation, read-back mismatch). The other copy usually still works; otherwise use the environment variables. |
| `the 'mcp' package is missing` | The Python launched by the client has no `mcp`. Use the stem-engine interpreter from Settings › MCP, or `pip install "mcp<2"`. |
| Only `app_status` is listed | StruKture is closed, or Settings › MCP › MCP server is off. Start it: the tools follow by themselves, or after a refresh of the client's tools. |
| Tools listed but calls hang | The app is busy (analysis, import). Calls wait up to 60 s; the ones that work on a whole song, project or set (`time_lyrics`, `essentia_analyze_song`, the Ableton Live Set tools, `lightact_export`, `lightact_send` and the bakes) up to 5 minutes. A client may give up sooner by a limit of its own: the work goes on, and the LOG shows its end. |
| `dev_eval` says developer tools are off | Settings › MCP › Developer tools, or `STRUKTURE_MCP_DEV=1` before starting the app. |
