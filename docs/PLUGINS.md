# Plugins — external analyzers over OSC

StruKture analyses audio itself: the native analysis of a file, the REALTIME
capture with its lanes, onset detector and PulseNet gate, LIVE ANALYSIS bands.
A **plugin** adds another program's analysis next to that, arriving over OSC.
The first one is **AudioSlice** (VJLab's realtime stem analyzer).

**Build your own.** A plugin is any program that sends OSC, in any language: nothing in StruKture changes. Write
it against [The rule](#the-rule) and [Writing a plugin](#writing-a-plugin) below, and use the developer MCP to
watch its lanes arrive in the running app — see [Build your own tools](../README.md#build-your-own-tools).

## The rule

StruKture stays complete without any plugin.

- Nothing of an analyzer's program is bundled, launched, linked or read. No model
  weights, no executable, no SDK. What is shared is a UDP port and a list of
  OSC addresses. The same address list may also arrive over the SHOTZ BRIDGE
  (TCP 47970, its feeder's status lines), delivered into the same inbound
  batch [0.51.0]; a plugin needs no code for it.
- A plugin that is off, or whose program is closed, reads 0 on every lane. The
  native analysis, REALTIME, PulseNet, ROUTING and every other source carry on
  exactly as before.
- Plugin settings are device-local (`persist/prefs`), never part of a `.struk`.
  A show file opens on a rig without the plugin's program installed.
- Plugin lanes are additional sources (`ext:<plugin>.<lane>`). They never
  replace a native lane or change how one is computed.

## Your own programs

Settings › PLUGINS › **YOUR PROGRAMS** opens any program of yours [0.65.3]. The list is a folder: every shortcut
(`.lnk`) in `Documents\StruKture\Plugins` is a row with an **OPEN** button, named like its file. No code, no settings,
nothing in a `.struk`.

This is separate from the analyzers and from the rule above. StruKture opens the shortcut as a double-click would
(`openProgram` in WebBridge: only a `.lnk`, only from a folder named `Plugins`) and knows nothing else about the
program. A tool that wants the running show asks for it through the MCP gateway or listens to StruKture's OSC, as any
other program does; see [Build your own tools](../README.md#build-your-own-tools).

The code is `engine/ownPrograms.ts`.

## Architecture

```
external program ──UDP──▶ OscRouter receiver (JUCE, message thread)
SHOTZ ──TCP 47970──▶ ShotzBridgeServer ──▶ OscRouter::deliverInbound   [0.51.0]
                              │  InboundOscBatch.h: one strukture_osc event per tick
                              ▼  { t, dropped, msgs: [{ src, address, args, t }] }
                       engine/oscIn.ts      opens / closes receivers, page-clock stamps, rate
                              ▼
                       engine/analyzers.ts  plugin registry · lane values · hit / pulse decay
                              ▼
        ROUTING (`ext:` sources)  ·  REALTIME plugin block  ·  Settings › PLUGINS
```

- **Native** (`cpp/juce_app/src/InboundOscBatch.h`): an analyzer can send a few
  thousand messages a second. Each would otherwise cost a JSON round trip into
  the WebView, so the receiver's messages are coalesced and flushed at 60 Hz,
  with a 4096-message cap that reports drops. Every message carries the host's
  high-resolution stamp so the page can keep the spacing of hits inside a batch.
  `test_inbound_osc_batch` covers the flush contract (CTest `inbound_osc_batch`).
- **`httpRequest`** (WebBridge): a generic `{ method, url, body, headers }` HTTP
  call for local control APIs, the counterpart of `httpGetText`. `http(s)` only.
- **`engine/oscIn.ts`**: `openOscReceiver(port, label)`, `onOscIn(cb)`,
  `ingestOscEvent(payload)` (batched and single-message shapes), `oscInRate()`,
  `injectOscIn()` for tests and the dev page.
- **`engine/analyzers.ts`**: `registerAnalyzer(plugin)`; lanes are `level`
  (latest value, stale after 2 s), `hit` (a strength that decays over 350 ms)
  or `pulse` (a 150 ms tick). `analyzerVal('ext:…')`, `analyzerSources()`,
  `analyzersLive()`, `analyzerSlug()`.
- **ROUTING**: `ext:` keys resolve through `analyzerVal`; the sources appear in
  a group named `<plugin> plugin` only while the plugin is on; default OSC
  addresses are `/strukture/<destination>/<slug>_<lane>` (AudioSlice:
  `as_kick_onset`). A plugin delivering lanes counts as "streaming" so routes
  run with an empty set list — unless it sets `drivesStreaming: false`
  [0.52.0].
- **REALTIME**: each enabled plugin adds a block under the native lanes: a
  status line and a meter per lane.

## Writing a plugin

Implement `AnalyzerPlugin` (`engine/analyzers.ts`) and call `registerAnalyzer`
from a module the app imports at boot (`app/App.tsx`, next to the AudioSlice
boot). A plugin declares `id`, `slug`, `name`, `enabled()`, `lanes()` (key,
name, colour, kind, OSC address, optional aliases), an optional `readValue`
(default: the first numeric argument, booleans as 0/1, a bare bang as 1) and
`status()`. Set `capture: false` on a plugin whose lanes report another
program's state rather than what the song sounds like (SHOTZ): ● AS CAPTURE
never records its messages, so they never replace AudioSlice's capture, and its
`readValue` runs once per message. Left out, a plugin's lanes are captured, as
AudioSlice's are. Keep a plugin's OSC addresses its own: lane capture finds a
message's plugin by its address, and the first registered plugin with that
address wins. Open the receiver you need with `openOscReceiver` and close it
when the plugin is switched off. Keep the plugin's settings in `persist/prefs`.

`drivesStreaming` [0.52.0]: while any enabled plugin's lanes are fresh,
ROUTING keeps sending every route even with the transport paused
(`analyzersLive` → `routingStreaming`). That is right for lanes that follow the
music (AudioSlice, left out = true). A plugin that reports another program's
state at a steady refresh sets it to `false`, so its refresh never streams
every route of a paused show: the SHOTZ plugin follows Settings › PLUGINS ›
SHOTZ › Keep routes running while paused, off by default. Each plugin keeps its
own last-message time, so one plugin's traffic never makes another live.
`readValue` also gets the message's page time as a third argument (the analyzer
feed passes it; lane capture does not), for a plugin whose state between
messages must lapse.

## AudioSlice

`engine/plugins/audioslice.ts` · settings in `engine/plugins/audiosliceSettings.ts`
· **Settings › PLUGINS › AUDIOSLICE**.

AudioSlice runs its own neural stem analyzer on the machine's audio and sends
OSC every 11.6 ms. StruKture asks it for a fixed set of *modulators* aimed at a
UDP port StruKture opens (9722 by default), either through AudioSlice's
localhost HTTP API (**CONFIGURE AUDIOSLICE**) or by hand in AudioSlice's
Outputs tab (the **Manual setup** text lists every row).

### Lanes and addresses

Stem and stream indices are the ones AudioSlice's API documents
(`GET /api/v1/schema`): stems 0 vocals · 1 bass · 2 other · 3 drums · 4 kick ·
5 snare · 6 hihat · 7 perc · 8 tom · 9 audio (mix) · 10 beat · 12 is_music ·
14 model downbeat; streams 1 energy · 2 pan · 3 onset · 4 spread · 5 pitch.

| Lane (`ext:audioslice.…`) | Kind | Address | Modulator |
|---|---|---|---|
| `audio.energy`, `drums.energy`, `kick.energy`, `snare.energy`, `hihat.energy`, `tom.energy`, `perc.energy`, `bass.energy`, `vocals.energy`, `other.energy` | level | `/audioslice/<stem>/energy` | energy, range 0–1, no smoothing |
| `kick.onset`, `snare.onset`, `hihat.onset`, `tom.onset`, `perc.onset`, `audio.onset` | hit | `/audioslice/<stem>/onset` | onset, FLOAT strength, AudioSlice's tuned threshold |
| `vocals.pitch`, `bass.pitch` | level | `/audioslice/<stem>/pitch` | pitch, threshold 0.15, 30 ms smoothing |
| `beat` | pulse | `/audioslice/beat` (also the group's `/audioslice/tempo/beat`) | beat, switch ON, INT 1 |
| `downbeat` | pulse | `/audioslice/downbeat` | model downbeat, switch ON, INT 1 |
| `is_music` | level | `/audioslice/is_music` | is music, energy |
| *Stereo lanes* `vocals.pan/spread`, `other.pan/spread`, `snare.pan/spread`, `hihat.pan/spread` | level | `/audioslice/<stem>/<pan|spread>` | pan / spread (AudioSlice carries them on stems 0–8; bass has neither) |

The output group also sends the tracker's BPM on `/audioslice/bpm`
(`tempoPayload %BPMVAL%`); it feeds the status line, not a lane.

### CONFIGURE

`planAudioSlice(outputs, listenPort, lanes)` is a pure diff against
`GET /api/v1/outputs`:

1. Find the group named **StruKture**, else any loopback group on the listen
   port; otherwise create one (`POST /outputs`: 127.0.0.1, the listen port,
   11 ms, beat + tempo paths).
2. For each lane, match a modulator by `path`: create the missing ones
   (`POST /outputs/{id}/modulators`), repair drifted identity fields
   (`PATCH …/modulators/{mid}`: stem, stream, switch mode, INT / FLOAT,
   enabled, range 0–1). Thresholds and smoothing the user tuned in AudioSlice
   are left alone; so is every modulator StruKture did not ask for, and every
   other output group.
3. Writes are serialised and spaced by 120 ms because each one briefly parks
   AudioSlice's output thread (their own MCP client does the same). CONFIGURE
   is a setup action, not a mid-show one.

Applying the plan twice yields "nothing to do" (tested).

### Status

`GET /api/v1/state` every 2.5 s while the plugin is on: hearing audio, input
level, BPM and beat, clock source, model keeping up, and the packets sent to
the StruKture group. The status line reads LISTENING → WAITING (not reachable)
→ CONNECTED (reachable, N/M lanes set up, no OSC yet) → LIVE (messages
arriving, rate, BPM), with "hears no audio" and "falling behind" appended when
AudioSlice reports them.

### What is deliberately not done

- No use of AudioSlice's model file. Its outputs are consumed over its public
  OSC / HTTP surfaces only.
- No automatic reconfiguration: CONFIGURE is a button.
- No model trained on AudioSlice's signals, and its output is never recorded
  as labels.

## AudioSlice → Signal Notes (lane capture)

Play the song in StruKture with the AudioSlice plugin live, record what
AudioSlice hears, and turn every lane into editable notes. SIGNAL NOTES has two
chips for it (`engine/laneCapture.ts`, `engine/lanesToNotes.ts`):

1. **● AS CAPTURE** arms the recorder. While the transport plays, every message
   from an enabled plugin that records (`capture` not `false`) is stamped with
   the song position that was being *heard* when it arrived (`heardPosAt`, so
   the output latency is already inside the time) and kept per song: hits and
   beats as they come, level lanes thinned to one sample per 40 ms. The chip
   reads `■ REC n` while events arrive, `● ARMED · n` between plays. Arm again
   to add to a capture; the capture is saved in the song's folder (item 3).
2. **⚡ AS → NOTES** converts the active song's capture:
   - hit lanes → one note per hit (hits closer than 60 ms, or an eighth of a
     beat when that is longer, merge into the strongest), 0.5 beat or the gap
     to the next hit when that is shorter (1/16-beat steps, never under 1/8 —
     sixteenth-note hi-hats keep every hit), curve `hit`, velocity = the hit
     strength;
   - level lanes (stem loudness, pitch) → one note per stretch above 0.2 (0.05
     for pitch) that lasts ≥ 150 ms, closing when the level drops below 0.12;
     duration = the stretch in beats (½-beat steps), velocity = the peak, the
     envelope baked into the note's curve (`kf`, up to 12 points) so CURVE LAB
     shows AudioSlice's actual shape; a stretch longer than 16 beats is cut at
     its deepest dips (the lowest sample in the second half of each 16-beat
     window) so a bass line that never drops out becomes phrase-sized notes;
   - pan and spread lanes never (stereo position is not an intensity; the
     `skipStreams` option opts them back in), beat / downbeat pulses off by
     default, `is_music` and `bpm` never; a lane left out this time also loses
     the notes an earlier conversion made from it;
   - each plugin lane gets its own note lane, `AS·KICK HIT`, `AS·BASS`,
     `AS·VOCALS PITCH`…, created on demand; notes the converter made earlier on
     those lanes are replaced, hand-placed notes stay; no note overlaps another
     on its lane (`snLegal`); Ctrl-Z undoes the whole conversion.
   - **Alignment, per lane.** The capture stamps carry the output latency
     already (hits land on the grid), but AudioSlice's detectors differ: on a
     real track its kick onset ran ~100 ms behind while snare, hi-hat and mix
     onsets were on time. So each hit lane's delay is measured on its own
     against the song's analysis (median of hit − nearest analysed onset over
     pairs within 150 ms, at least 8 pairs): kick hits against KICK, snare
     against SNARE, hihat against HAT; only those lanes are shifted, every
     other lane (toms, percussion, the mix, all levels) keeps the time it was
     heard at. The LOG says `delays measured against the analysis: kick +100 ms
     (35 pairs) · snare −6 ms (120 pairs) · other lanes as heard`, or which
     lane came closest when none reached 8 pairs.

3. **The capture file.** Stopping the capture (and every 15 s while it
   records) writes `<song folder>/AudioSlice/capture.json` — schema
   `strukture.audioslice.capture.v1`: the lanes and `[seconds, lane key, value]`
   rows, about 25 bytes per event — and clearing the capture removes it. The
   file comes back into memory when the song is active (and before ⚡ AS →
   NOTES), so a restart or an update no longer loses the take. A song the
   library does not know yet (no fingerprint, no folder) keeps its capture in
   memory only; the LOG says so.

Capture at ×1.00; the LOG warns when the transport runs at another rate.
Verified on the dev page with a synthetic 120 BPM song and a simulated
AudioSlice feed: 1,511 events over 22 s → 71 notes on 5 lanes, offset measured
on 30 kick pairs. Verified in the installed 0.17.29 against AudioSlice 0.8.14
on a real track (BICEP — Apricots, 85.7 BPM, stereo lanes on): 10,528 events
over 0:00–0:53 → 638 notes on 24 lanes; the snare, tom, hi-hat and mix hit
notes sat on the song's eighth-note grid to within ±10 ms (medians −6 / +3 /
+11 / −8 ms), so `heardPosAt` already carries the output latency. That run
and the full-song pass after it (46,623 events → 2,071 notes, 987 skipped)
showed what 0.17.31 changed: dense hits were skipped for lack of room (now
shortened to fit), pan / spread made one long note each (now left out), the
bass was one 64-beat note (now cut at its dips), and the one shared offset —
`offset 100 ms measured on 35 kick pairs` — would have moved the on-time snare,
hi-hat and mix notes 100 ms early (now per lane).

## Rows, one lane alone, and 2,000 notes

A capture of a full song makes 2,000 notes on 30 lanes. SIGNAL NOTES handles
that (0.17.31, `engine/drawNotes.ts`):

- **Rows.** `layoutRows` gives every lane a row of `base × weight` px: rows
  fill the panel while they fit, never drop under 26 px, and the user can make
  them taller (ROWS − / + sets `E.snRowPx`, dragging a lane's lower edge sets
  that lane's `SnLane.h` weight, saved with the project). Rows taller than the
  panel scroll (`E.snScrollY`: the wheel over the notes once they overflow —
  Ctrl / Alt-wheel zooms then — the wheel over the lane names, and a draggable
  scrollbar at the right edge; the position is clamped to the real range).
  the FOLLOW chip (the device pref `prefs.snFollow`, on by default and remembered since
  0.24.0) gates `notesFollow`, the paging that keeps
  the playhead in view while playing zoomed in — at ×38 the view spans a beat
  or two and paged every second, so it can be switched off. `⤢` on a lane (`E.snSolo`) shows it
  alone at full height; `⤡` or Esc brings the others back. The lane column in
  the DOM mirrors the canvas rows exactly (`snRow`, `snLaneAtY`). Right-click
  a lane name for the lane menu (`LaneMenu` in `shell/NoteOverlays.tsx`):
  solo, move, row height, MIDI learn / unbind, clear this song's notes, delete
  the lane. `engine/lanes.ts` renumbers every song's notes and the `lane:<i>`
  MIDI bindings (lanes are project-wide, notes per song) and undoes as one step
  that restores the other songs' notes as well.
- **Drawing.** Only rows on screen and beats in view are drawn; a note under
  18 px is one rectangle; a curve gets 4–16 points depending on its width;
  grips and labels appear only when the row is tall enough. The sounding-note
  set is one playhead → beat conversion per tick and a beat comparison per
  note. The converter keeps per-lane note lists so placing 2,000 notes stays
  linear per lane.
- **The project file.** A 2,000-note `.struk` is 0.36 MB compact; it was 0.9 MB
  pretty-printed, and reading it through a native-function result took over
  two minutes and timed out (JUCE escapes every completion payload with
  `String::replace`, a full copy per escaped character — a JSON file is mostly
  quotes). `NativeFileStore.readText` now fetches anything over 64 KB through
  the host's file route (`registerDataFile`, which accepts `.struk`, `.jsonl`,
  `.txt` and `.csv` besides the caches — and, from 0.40.0, a REAPER `.rpp`,
  `.mid` or `.midi`, read as bytes) and the project is written compact.
  Writes were never the problem: 900 KB crosses the bridge in ~70 ms.

## Verifying without AudioSlice

In `vite dev` (browser), `window.__strukture.oscIn.injectOscIn([...])` feeds
messages through the same path as the host, so the REALTIME block, ROUTING
values and Settings status can be exercised:

```js
__strukture.audioslice.setAudioSlice({ on: true });
__strukture.oscIn.injectOscIn([{ address: '/audioslice/kick/onset', args: [0.9] }, { address: '/audioslice/bass/energy', args: [0.6] }]);
```

Native: `cpp/build-redesign/juce_app/Release/test_inbound_osc_batch.exe`, and
any OSC sender (`tests/osc_smoke_listener.py` shows the shape) aimed at the
listen port with the addresses above.

## SHOTZ

`engine/plugins/shotz.ts` · settings in `engine/plugins/shotzSettings.ts` ·
**Settings › PLUGINS › SHOTZ** [0.52.0].

SHOTZ is a multicam concert previz and show-control app. Its **StruKture Status
Out** node sends SHOTZ's status protocol 1: its program camera, every cut, a
standby before a cue, the next camera, armed, held and the song it is on. The
plugin turns them into `ext:shotz.*` lanes, so ROUTING can react to camera cuts:
a drum-reactive look while the drum camera is live, dimmed LED content behind a
close-up, a flash on every cut. The spec is SHOTZ's
`docs/build/wave10-strukture-plugin.md`. Off by default; it only receives — it
never moves the playhead, the song, the set list or a setting, writes no file
and sends nothing to SHOTZ — and it sets `capture: false` and
`drivesStreaming` from its "Keep routes running while paused" (off).

### Two paths, one plugin

- **UDP**, 9120 by default: a StruKture Status Out in SHOTZ aimed at this
  computer. Plain OSC 1.0 messages, every number as `i` or `f`.
- **The SHOTZ BRIDGE** (TCP 47970, 0.51.0): the feeding SHOTZ's status lines
  enter the same inbound batch (`OscRouter::deliverInbound`, src
  `shotz-bridge`). Nothing else is needed in this tab.

The analyzer feed matches by address, so the plugin has no path-specific code
and filters nothing by `src`; only its status line says which path feeds it.
StruKture de-duplicates nothing. **SHOTZ sends to each computer by exactly one
path.** The plugin drops a `cut` whose `cutSeq` is not newer than the last it
took for that session, so a copy of one sender's cut is dropped; but two
senders (two Status Out nodes, say one by UDP and one over the bridge) have two
sessions, each with its own `cutSeq`, and every cut then counts twice. The
status line says so, and SHOTZ's preflight warns.

### Messages and lanes

The exact type tags SHOTZ sends are in
`frontend/src/engine/__fixtures__/shotz-status.golden.json` (below).

| Address | Arguments | Lane (`ext:shotz.…`) | Kind |
|---|---|---|---|
| `/shotz/status/hello` | `"SHOTZ"`, version, protocol `1`, session | — (status line) | — |
| `/shotz/status/state` | protocol `1`, mode (`rehearsal`, `chase`, `step`, `manual`), armed, held, halted, songGuard | — (status line) | — |
| `/shotz/status/armed` | 1 = ARMED (real cuts), 0 = SAFE or rehearsal | `armed` | level |
| `/shotz/status/held` | 1 = auto-cut held | `held` | level |
| `/shotz/status/song` | title, StruKture song id (`''` unlinked), position | `same` (same song) | level |
| `/shotz/status/program` | camera (0 = none), SHOTZ's camera lanes | `program` = camera ÷ lanes | level |
| `/shotz/status/preview` | camera, camera lanes | `preview` | level |
| `/shotz/status/cam/<n>` | 1 while CAM n is on program | `cam<n>` (CAM n) | level |
| `/shotz/status/pvw/<n>` | 1 while CAM n is on preview | `pvw<n>` (with Preview lanes) | level |
| `/shotz/status/cut` | camera, `cutSeq`, cue (`''` a punch), song seconds, session | `cut` | hit |
| `/shotz/status/standby` | camera, cue, seconds to the cut (−1 unknown) | `standby` | pulse |
| `/shotz/status/next` | next camera (0 = none), cue, seconds (−1 unknown) | `next` (0 → 1 over the ramp) | level |

Levels come on change and with every refresh (SHOTZ's Refresh, 2 a second by
default), so they read 0 within 2 s of SHOTZ stopping. `cut` comes once per
program change, by default delayed by SHOTZ's output latency so it lands with
the picture; `next` 10 times a second only in the last 4 s before a cue.

**Settings** (this device, `prefs.shotz`): **SHOTZ lanes** (the switch),
**Listen port** (applied on Enter), **Camera lanes up to CAM** (1–64; SHOTZ's
own "Camera lanes up to CAM" must cover the highest camera number: a camera
above it sends `program` at the top and no `cam/<n>`), **Preview lanes**,
**Same song only** (on), **Live cuts only** (off), **Ramp before a cut** (4 s,
0.5–30; a ramp over 4 s climbs in steps at SHOTZ's Refresh rate), **Keep routes
running while paused** (off).

### The gate and the cut rule

- **Same song only:** `program`, `cam<n>`, `cut` and `next` read 0 while SHOTZ
  is on another song, or on none (`song ['', '', 0]`). `same` is 1 when SHOTZ's
  id is the active song's (alternate ids included, matched whole); an id of no
  song in this show, or no id, falls back to the title
  (`songAddressToken`, the `_TC_` suffix dropped). Before SHOTZ names a song
  the gate is open.
- **Live cuts only:** the same lanes read 0 until SHOTZ sends `armed 1`. SAFE
  and rehearsal send the *planned* cut with `armed 0`: the lanes still read
  (cuts drive looks in rehearsal too) unless this is on.
- Each state lapses 2 s after the message that set it, so a SHOTZ that stopped
  leaves no stale "armed" or song behind.
- **Cuts:** one hit per newer `cutSeq` per session (the last 8 sessions kept);
  a restarted SHOTZ is a new session and starts again at 1. SHOTZ can send
  `cutSeq` N + 1 before N (a "with the picture" cut waits up to 1 s): N is then
  dropped, and the next refresh corrects the levels.

### The status line

`OFF` · `LISTENING on UDP 9120 · in SHOTZ add StruKture Status Out (this
computer, port 9120)` · the live line, e.g. `SHOTZ CHASE · ARMED · CAM 3 ·
“Song” · next CAM 5 in 1.5 s · via UDP 9120` (green when ARMED and not held;
`REHEARSAL (planned)`, `CHASE · SAFE (planned)` and `CHASE · ARMED · HELD` in
amber; `via SHOTZ BRIDGE` or the receiving port's label for another source).
Amber warnings: protocol above 1, status by both paths, two senders, SHOTZ's
song id not in this show, SHOTZ with no song, no song active here, SHOTZ on
another song. Red: the listen port cannot be used, or could not be opened.
"Two senders" needs three alternations of the session heard in a `hello` or a
`cut` (A → B → A → B) within 12 s: a restart (A → B) and a feed the SHOTZ BRIDGE
hands back to a SHOTZ that returned (A → B → A) are never flagged — the bridge
delivers only the feeder's lines, so no cut counts twice.

**The port is the plugin's own.** `shotzPortProblem` refuses every port the
UNREAL BRIDGE's table refuses (1024–65535, MCP, NETWORK VIEWER, WEB REMOTE,
NOTCH BRIDGE, BACKUP, the SHOTZ BRIDGE, nDisplay, Art-Net, DECK SYNC,
StageLinQ, AudioSlice's API), SHOTZ's own ports on a shared computer (7420–7430,
31004, 9110), the ports the rest of StruKture is set to (UNREAL BRIDGE, OSC
INCOMING, MCP, NETWORK VIEWER, a moved BACKUP pair), AudioSlice's listen port
and any receiver open under another label — in both directions. A refused port
is never opened, shared or closed: `openOscReceiver` shares a port already
open and `closeOscReceiver` closes it for everyone. When another part moves
onto the plugin's open port, the plugin leaves it open only for a part that
shares the receiver (OSC INCOMING, AudioSlice, another label) and closes it for
a TCP port or BACKUP's own socket; and if its port is closed under it, it opens
it again within a second.

### What you need in SHOTZ

A StruKture Status Out aimed at this computer's port (Graph › Add rig ›
"StruKture: timecode + song check"), or the SHOTZ BRIDGE with SHOTZ feeding it.

### BACKUP

Switch the plugin on in both computers, with the same settings: device settings
are not copied. SHOTZ sends to both (one Status Out per computer); a STANDBY
receives too, so a new LIVE computer already has SHOTZ's state, while BACKUP's
output gate holds what its ROUTING sends. Every UDP datagram StruKture receives
is a BACKUP witness (SHOTZ's D49; `OscRouter.cpp`, `WebBridgeBackup.cpp`,
`BackupLiveness.cpp`). **With BACKUP, run SHOTZ on a third PC: UDP to both
computers is then safe, and SHOTZ even counts as an independent witness. Once
SHOTZ can feed both computers over the SHOTZ BRIDGE, that avoids the problem
(TCP is never a witness). If SHOTZ must run on one StruKture computer and send
UDP to the other, BACKUP will not take over by itself after StruKture alone
crashes there while SHOTZ keeps sending: be ready to press TAKE OVER ANYWAY, or
disable that Status Out.**

**Known limit, both paths:** the inbound batch reaches the page only while
StruKture's web view is shown. During a page load or reload a cut is lost; the
levels come back with the next refresh.

### Verifying

Two files are copied from the SHOTZ source tree byte for byte, on 2026-11-02:

| Copy | SHOTZ source | sha256 |
|---|---|---|
| `frontend/src/engine/__fixtures__/shotz-status.golden.json` (198 messages, recorded from SHOTZ's real `out.strukture`) | `docs/build/wave10-strukture-plugin-golden.json` | `1ad1cbe4cac88855f94d62f15a7168b81d3ec8b308c7299b5e16ef3a55fe2b0a` |
| `scripts/shotz-test-sender.mjs` (Node 18+, no dependencies) | `tools/strukture/shotz-test-sender.mjs` | `7a59e75119588eddf99e65cc669ddfd28a0ca8c6f64fe8312a769c926bb2f71b` |

`shotz.test.ts` replays the golden file twice — as UDP (every `f` through
float32) and as the SHOTZ BRIDGE delivers it — and both give the same lanes.

- **UDP:** `node scripts\shotz-test-sender.mjs --port 9120 --song-id <the active
  song's id>`: a cut every 2 bars cycling 8 cameras, a standby a beat before
  each, `next` counting down, and every 30 s rehearsal → SAFE → ARMED → ARMED
  and held. Without `--song-id` its id is not in the show: "Same song only"
  holds the camera lanes at 0 and the line says so. Ctrl+C: every level lane is
  0 within 2 s.
- **The SHOTZ BRIDGE:** switch on Settings › SHOTZ BRIDGE, then
  `python scripts\shotz_bridge_fake.py --seconds 30 --feed --check` (the same
  fake ships in `Helpers\shotz`): state chase, armed, a cut every 2 s over CAM
  1–4, no song (`no song named`), `via SHOTZ BRIDGE`.
- **The dev page** (`vite dev`):

```js
__strukture.shotz.setShotz({ on: true });
__strukture.oscIn.injectOscIn([{ address: '/shotz/status/cut', args: [3, 1, '1', 2, 1] }]);
```
