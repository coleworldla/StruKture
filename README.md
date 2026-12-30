# StruKture

> **Use at your own risk.** StruKture is free software, shared as is, with no warranty of any kind. It is made for live shows, but you are responsible for testing it on your own rig and having a backup plan. I'm not liable for anything that happens during a show or because of it — a crash, a missed cue, wrong timecode, a light or video output doing something unexpected, lost work or anything else.

**Program the show to the music, then run it.** StruKture is a free Windows app for concerts, tours, DJ
sets and any other show that runs on music. It is for the production team — lighting and video
programmers, VJs, show designers, show callers, timecode and playback operators — and for the artists
and DJs on stage.

Add the songs of a set and StruKture analyses each one: tempo and beat grid, sections, drum hits,
energy. On that music you lay out sections, cues, notes and keyframe lanes, and drive lighting, video
and media servers from them: OSC, MIDI, Art-Net DMX and timecode, plus native bridges into LightAct,
Notch, disguise, Unreal Engine, Blender, Resolume Arena and TouchDesigner. On the night it is the show clock:
it sends or follows timecode, calls the cues, follows the DJ's decks, checks the rig and keeps a
backup computer in step.

Songs are analysed on your own computer, and stems and lyrics are made offline too.

> **Using the app?** The **[User Guide](docs/USER_GUIDE.md)** walks through every panel, workflow and
> shortcut. The same guide ships inside the app (+ PANEL › USER GUIDE), for the version you have
> installed.

**Contents** — [Install](#install-windows) · [What's inside](#whats-inside):
[projects](#projects-and-the-set-list), [analysis](#analysis-and-song-structure),
[lyrics and stems](#lyrics-and-stems), [authoring](#authoring), [running a show](#running-a-show),
[timecode and DJ sync](#timecode-transport-and-dj-sync), [outputs](#outputs-and-routing),
[bridges](#bridges-to-show-software), [imports](#imports) · [TouchDesigner](#touchdesigner) ·
[MCP and EARSHOT](#mcp-and-earshot) · [Build your own tools](#build-your-own-tools) ·
[Build from source](#build-from-source) · [Contributing](#contributing) ·
[Repository map](#repository-map) · [Licence](#licence)

## Install (Windows)

1. Download `StruKture-Setup-<version>.exe` from
   [Releases](https://github.com/coleworldla/StruKture/releases) and run it. It installs per user —
   no administrator rights — on Windows 10 or 11 (x64).
2. It adds the Microsoft Edge WebView2 runtime when the computer lacks it, and offers to fetch
   Python 3.12, which the stem engine needs.
3. To upgrade, run the newer installer over the old one. Projects and songs live in your StruKture
   home folder, not in the install folder, so they stay where they are.
4. For stems and lyrics, open Settings › MODELS & PROJECT › ⬇ INSTALL STEM ENGINE once. It needs
   Python 3.10–3.12 and downloads several GB — more on an NVIDIA card, where stems run on the GPU.

Installed for all users (the installer asks; that choice needs administrator rights), it also adds one
Windows Firewall rule so the NETWORK VIEWER and the UNREAL and BLENDER BRIDGEs can listen on the network; uninstalling
removes it. A per-user install gets no rule: allow StruKture when Windows asks.

**macOS:** the Apple Silicon version is on hold. Releases are Windows only since 0.40.0; the last
Mac disk image is the one attached to 0.39.0.

## What's inside

StruKture is one window of dockable panels. Seven factory workspaces lay them out — STUDIO, ANALYZE,
KEYFRAMES, CUES, REALTIME, PERFORM, DJ — and + PANEL adds any of its 40 panels anywhere. Dock, split,
float or maximise them, and save your own named layouts with the project.

| + PANEL group | Panels |
|---|---|
| SONG & ANALYSIS | TIMELINE · WAVEFORM · ANALYSIS · ESSENTIA · STEMS · LYRICS |
| SHOW PROGRAMMING | SIGNAL NOTES · KEYFRAMES · RESOLUME BROWSER · RESOLUME TIMELINE · CURVE LAB · GENERATOR · MOODS · MOVE LIBRARY · CUE SHEET · CUE LANES |
| LIVE & PERFORMANCE | PERFORM · CUE CALLER · SET TRACKER · DECK VIEWER · DECK HISTORY · REALTIME · LIVE ANALYSIS |
| CONNECTIONS & OUTPUT | ROUTING · MIDI · TIMECODE · DECK SYNC · OSC COMMANDS · LIGHTACT BRIDGE · NOTCH BRIDGE · UNREAL BRIDGE · BLENDER BRIDGE · DISGUISE BRIDGE · TOUCHDESIGNER BRIDGE · SHOTZ · STAGE DESIGN |
| MONITORING | SHOW CHECK · NDI VIEWER · LOG |
| HELP | USER GUIDE |

Settings has fourteen tabs: LOOK, AUDIO, OSC & NETWORK, TRANSPORT, TIMECODE, MIDI, MCP, UNREAL
BRIDGE, BLENDER BRIDGE, SHOTZ BRIDGE, BACKUP, WEB REMOTE, PLUGINS and MODELS & PROJECT. Every control has a hover card
that says what it does and its shortcut; F1 opens the searchable KEYBOARD SHORTCUTS list; the LOG
keeps every action, warning, job and model call; and Settings › LOOK › Skin switches the whole app
between DARK, MIDDAY and LIGHT.

### Projects and the set list

- **The start screen** — StruKture opens on it: a new project, open a `.struk`, a recent project, or
  IMPORT A PACKAGE… for a show someone sent you.
- **Projects** — a show is one `.struk` file in `Projects\<Name>\` under your StruKture home folder
  (`Documents\StruKture` unless you move it). File › Open Recent keeps the last twelve.
- **Saving and undo** — Ctrl+S saves; autosave writes two seconds after an edit and keeps the
  previous save as a `.bak`. Every song has its own undo and redo, 60 steps by default.
- **SET LIST** — + Add songs to set, + ADD FOLDER or drop a client's files (WAV, MP3, FLAC, AIFF,
  OGG, M4A): each is fingerprinted, restored or analysed in the background. Drag rows into order, or
  ⇅ ORDER FROM CSV.
- **FILLER slots** — + FILLER adds a set-list entry that is not a song, to punt with when the DJ plays
  a track you have no visuals for: its own routes on the live sources, KEYFRAMES loops that run on
  the live beat, a MOODS setting and a cue for each app in Settings › TRANSPORT. Click one, play it
  from a MIDI pad or PERFORM › FILLERS, or let DECK SYNC fall back to the DEFAULT filler.
- **The song library** — a song is known by its audio, and its work and analysis live in its folder
  under `Songs\`, so the same audio in any project brings them back. + FROM LIBRARY adds a known song.
- **Each song's ⋯ menu** — create stems, analyse, extract MIDI, generate cues, import from REAPER or
  Ableton Live, export for REAPER, set the TC offset, read timecode, relink audio, reveal the folder.
- **Fast open** — only the active song is decoded before the workspace shows; Settings › MODELS &
  PROJECT › Songs kept decoded keeps 2, 4, 8 (the default), 12 or every song ready.
- **Client files with timecode** — LTC on one channel is spotted on import: the music side plays,
  analyses and separates, and the TC offset is read from the LTC (29.97 DF included).
- **Packages** — File › Export Package… puts a whole show — project, songs, analysis and, if you
  like, stems — in one `.strukpkg`; Import Package… reuses songs a computer has and never overwrites.
- **TRANSFER WORK** — KEYFRAMES › TRANSFER WORK… moves a song's lanes, keys and eases onto a re-cut
  of the same track, at an offset measured from the audio.

### Analysis and song structure

- **Automatic analysis** — each song is analysed when added: tempo, beat and downbeat grid, named
  sections, KICK / SNARE / HAT hits, bass notes and 30 fps curves (LOW, BASS, MID, HIGH, ENERGY,
  VOCAL, BRIGHTNESS, DENSITY), kept with the song in the library.
- **TIMELINE and WAVEFORM** — every analysis lane, the BPM strip, cues and lyrics on one time axis,
  over a sample-accurate waveform. ◂ / ▸ nudge the beat grid, ALIGN KICK snaps it to the kick, and
  ON GRID says how many kicks sit on it.
- **Sections** — TIMELINE › ✎ SECTIONS renames, recolours, drags, splits and merges sections on the
  beat; RE-ANALYZE brings the analysed ones back.
- **BPM / BEAT GRID** — a tempo map for songs that change tempo: BPM markers, ÷2 / ×2 and AUTO
  DETECT CHANGES within In/Out, then APPLY GRID. Notes, keys and cues stay on the music.
- **ANALYSIS** — the spectrogram and curves; + BAND adds SUB…AIR or custom bands with their own
  threshold, whose level and hits become BAND· routes and ⚡ AUTO notes.
- **ESSENTIA** — Essentia's spectral, tonal (pitch, key, chroma), rhythm and EBU R128 loudness
  features, LIVE from the capture about 90 times a second, per song (ESS· route sources) and per DJ
  deck (DECK·KEY, DECK 2·MOMENTARY … route sources).

### Lyrics and stems

- **The stem engine** — Settings › MODELS & PROJECT › ⬇ INSTALL STEM ENGINE, once: a private,
  offline Python environment with Demucs, the faster-whisper lyrics models and a word aligner.
- **Stems** — SET LIST › ⋯ › Create stems writes DRUMS, BASS, VOCALS, OTHER and INSTRUMENTAL — about
  ten times faster on an NVIDIA GPU, back on the CPU if the GPU fails. ▶ LISTEN in STEMS solos one.
  INSTALL DEFORMER adds Meta's DeFormer (a separate download, non-commercial use), which opens OTHER into guitars,
  piano, keys, strings and more; the list beside CREATE STEMS chooses between the two.
- **GET LYRICS** — LYRICS › ● GET LYRICS transcribes only the isolated vocal stem, word by word,
  offline (large-v3 on an NVIDIA GPU, distilled large-v3 on a CPU), with hints for spelling.
- **On the voice** — every transcript runs through the aligner, so each word starts where it is
  sung. ♪ TIME TO VOICE re-times older lyrics; ✎ PASTE LYRICS › ALIGN TO AUDIO times words you know.
- **Words into the show** — click a word to seek, double-click to fix it, select words and → CUE,
  → NOTE, → KEYS, → RANGE or ↻ LOOP. Every sung word is also a LYRIC·WORD routing source, and the
  GENERATOR's LYRICS generator writes an envelope on every sung word into a lane.
- **Lyric visualizer** — CSV WORDS / CSV LINES write the words with song time, frames and timecode
  into `Songs\<song>\Lyric Visualizer\`. CSV WORDS adds `Lyric Visualizer.dfx` (open it in Notch
  Builder and press play), its scene script `StruKture Lyrics Scene.js` and the reader
  `StruKture Lyrics.js` for a scene of your own, plus `Lyric Visualizer.toe` and `strukture_lyrics.py`
  for [TouchDesigner](#touchdesigner) — each with a LIVE line shown only while it is sung.

### Authoring

- **SIGNAL NOTES** — lanes of notes with a start, length, velocity and one of 26 curves, snapped to
  the beat. ⚡ AUTO writes notes from the bands, ♪ MIDI → NOTES from the detected drums and bass, and
  → KEYFRAMES turns a lane into a keyframe lane.
- **KEYFRAMES** — named 0–1 lanes over the song's beats, each a KEY· route source. Key, draw, nudge
  and box-transform; Linear, Smooth, Stepped, eases, BEND, EASE PAD and SPLINE; SNAP TO keys,
  sections, cues or hits; time in beats, bar.beat, seconds or timecode. BAKE FROM writes an analysis
  lane (KICK, ENERGY, a band …) into a lane as keys.
- **Ranges and moves** — copy, paste, repeat or move a range across lanes; REPEAT, LOOP, FREEZE,
  STUTTER or CHASE a phrase; Loop I → O; FILTER thins dense keys — each one undo step.
- **NOTCH PARAMETERS…** — KEYFRAMES › NOTCH PARAMETERS… reads a Notch block (`.dfxdll`) and CREATE
  LANES for the exposed parameters you tick, each with the parameter's exact name, range and stored
  value.
- **Parameters and GROUPS** — vec2 / vec3 / vec4 and colour parameters, and nested, coloured lane
  groups with SEL, SHOW ONLY, LOCK and MUTE, copied to other songs in one go.
- **CURVE LAB** — how a lane or note moves: behaviours (Envelope Follow, Beat Pulse, Section Ramp …),
  easings, a draggable bezier, event shapes and blend layers. Drag a shape onto a lane or into the
  GENERATOR.
- **GENERATOR** — 54 generators in seven groups (tempo-locked waves, envelopes, rhythm, song, audio,
  math, lanes) write keys over the song, the loop, a section or a range, with modifiers such as swing
  and REPLACE, ADD, MULTIPLY, MAX or MIN blends.
- **MOODS** — states such as calm or chaotic from per-lane gain, offset and invert; a MIDI-learnable
  fader blends every lane toward one, and moods stack.
- **MOVE LIBRARY** — 155 built-in presets (96 phrases, plus [manimgx](https://github.com/academa-labs/manimgx)'s
  30 eases, 14 timing curves and 15 animations as ease keys) and your own saved moves, placed at the
  playhead or on every section of a family; SNAPSHOTS (20 per song, COMPARE, RESTORE); TEMPLATES that carry a song's
  lane layout, routes and LightAct bindings across the set. Keep a collection in the PROJECT (it
  travels with the show and its package) or on THIS COMPUTER, and move moves and templates between
  shows with library JSON import / export.
- **MIDI** — the detected kick, snare, hat and bass as a roll with a channel per stream; SET LIST ›
  ⋯ › Extract MIDI writes them, with the tempo map, as a `.mid`.
- **PREVIEW EXPORT** — bake a lane as the LightAct export would and see its key count against the
  limits first.

### Running a show

- **PERFORM** — a stage view: the song, clock and SMPTE, the section now and next, bars to go,
  phrase and beat lights, and a section queue to jump through.
- **BLACKOUT and PANIC** — BLACKOUT holds every OSC, MIDI and DMX output at zero until released;
  PANIC pauses, zeroes every route, silences MIDI and releases every override.
- **CUE SHEET** — cues by department with notes, time and SMPTE; M drops one at the playhead.
  Filter, search, export CSV, or GENERATE cues from the analysis.
- **CUE LANES** — the same cues as one lane a cue type: tap a type's key as the song plays to drop them
  in time, drag them along, stretch one to give it a length, and add types of your own (CO2, BUMP 1).
- **TO GRANDMA3** — CUE SHEET writes the show's cues as a grandMA3 plugin that builds one sequence a
  cue type. It has not been run on a console yet, so try it in a copy of your show first.
- **CUE CALLER** — calls the song's cues like a stage manager: STANDBY bars ahead with a beat
  countdown, then GO in the department's colour.
- **SET TRACKER** — the set list against the show clock: incoming timecode, the song playing and its
  time left, a countdown to the next.
- **SHOW CHECK** — a top-bar chip and a panel that say OK, NEEDS ATTENTION or NOT READY across songs,
  playback, timecode, routing, outputs, decks and machine health, each finding with a fix button.
- **REALTIME and LIVE ANALYSIS** — analyse what the computer plays (no loopback driver) or any input,
  with or without a song: eleven live lanes, onset, drums, beat, bar and phrase, and the song's bands
  on live sound. Settings › OSC & NETWORK › Publish all realtime lanes sends all eleven as
  `/strukture/realtime/<lane>` without a route.
- **BACKUP STRUKTURE** — Settings › BACKUP pairs a MAIN and a BACKUP computer: the backup mirrors the
  show with its outputs silent, takes over at the same position when the LIVE one goes quiet for
  about three seconds, and hands back with RECLAIM.
- **WEB REMOTE** — a PIN-paired phone page with the clock, section countdown, cues, set list, decks
  and show status, view-only unless you allow CONTROL. PHONE ALERTS push problems through ntfy.
- **NDI VIEWER** — a small monitor of one NDI source, such as the media server's output (needs NDI
  Tools or the NDI Runtime).
- **MIDI controllers** — right-click a learnable control (a notes lane, VEL, TEMPO, a MOODS fader, a
  CURVE LAB handle) and move a pad or knob.

### Timecode, transport and DJ sync

- **The show clock** — each song gets a TC offset (SET LIST › ⋯ › Set TC offset), so the transport,
  cues, SET TRACKER and all timecode in and out read house time.
- **TIMECODE** — eight engines that generate timecode or read MTC, LTC from an audio input, Art-Net,
  Pro DJ Link or StageLinQ (those two BETA). FOLLOW on an input picks the song whose TC range covers
  the incoming time and keeps the playhead on it.
- **TIMECODE OUT** — Settings › TIMECODE makes StruKture the clock: LTC on any audio output, MTC to
  any MIDI port and Art-Net timecode, started when the music is heard, with a lead, HOLD or SILENT on
  stop, and IN SYNC and 100 % SPEED dots. TIMECODE › SETUP GUIDE… (or Settings › TIMECODE ›
  STEP-BY-STEP SETUP) walks through sending the clock to LightAct or any app that chases timecode.
- **On this computer** — MTC through a port named StruKture MTC (loopMIDI on Windows) and LTC through
  Strukture TC Out (a renamed VB-CABLE), never through the speakers.
- **Settings › TRANSPORT** — TouchDesigner, Resolume Arena, Notch, disguise, LightAct, Unreal Engine,
  Unreal Editor and QLab (or + ADD APP) follow play, pause, stop, seeks, tempo and the song over OSC.
  PER-SONG gives each song its own LightAct timeline or Notch layer; TC CHASE mutes a chasing app.
- **DECK SYNC** — StruKture joins the Pro DJ Link network (CDJ-3000, NXS2, XDJ, DJM, rekordbox LINK)
  and the set list plays whatever song the chosen deck plays, at its pitch — CDJ-3000 playheads to the
  millisecond, jumps and loops included. A rekordbox XML links the songs, and a track that isn't in
  the set list starts the DEFAULT filler.
- **DECK VIEWER** — every deck live: waveform and beat grid, BPM, pitch, key, album art and rekordbox
  phrases, with ADOPT CUES into the song it plays.
- **DECK· sources** — each deck's low, mid, high, level, hits, beat and bar drive routes with no
  audio cable, read ahead to cover a projector's delay.
- **DECK HISTORY** — every track the DJ played for 12 s or more, searchable, with CSV export; ⤓ SAVE
  copies one off the player's USB over the network (not yet run against real CDJs).
- **MIX and ABLETON LINK** — MIX follows Serato, Traktor or turntables by ear from the booth output;
  ABLETON LINK follows or leads a session's tempo and bar. So far MIX is measured on prepared mixes
  and Link between two peers on one computer — [the rig checklist](docs/DECK_SYNC_RIG_TEST.md).

### Outputs and routing

- **ROUTING** — any source — analysis curves and hits, REALTIME, KEY·, NOTE·, BAND·, LYRIC·WORD,
  DECK·, ESS·, plugin lanes, PHASE·BEAT / PHASE·BAR — to OSC, MIDI CC, MIDI NOTE or Art-Net DMX, for
  one song or every song.
- **On each route** — FLOAT or INT, RESPONSE (ease, dead zone, INVERT, MIN / MAX), a GATE on beats,
  bars, phrases, sections or hits, ⧉ DUPLICATE for a row of fixtures, and LIVE OVERRIDE by hand.
- **Right-click to route** — right-click any live value (a REALTIME lane, a KEYFRAMES lane, an
  ESSENTIA meter, a deck) to make a route from it.
- **OSC destinations** — Settings › OSC & NETWORK: named hosts and ports, each with its own RATE
  (1–120 Hz) and an optional TIME bundle (`/strukture/time`) carrying the song time of every value,
  plus a mirror of every outgoing message to a second host.
- **Art-Net DMX** — real ArtDmx frames on universes 1–64, counted like a console; nothing is sent
  until a DMX route exists.
- **OSC COMMANDS** — every OSC address StruKture sends (per app, copyable) and receives (LISTEN on
  UDP 9010). It LINKs lanes to a LightAct project's OSC IN list by name and lists Arena's addresses.
- **NETWORK VIEWER** — a browser page any device on the show network opens to see every route,
  transport command and live lane StruKture sends.
- **PLUGINS** — another program's OSC signals arrive as `ext:` lanes for REALTIME and ROUTING:
  AudioSlice's per-stem hits and levels, SHOTZ's camera cuts ([docs/PLUGINS.md](docs/PLUGINS.md)). With AudioSlice on, SIGNAL NOTES ›
  ● AS CAPTURE records a play-through and ⚡ AS → NOTES turns every AudioSlice lane into a note lane.

### Bridges to show software

Lanes you make in StruKture become another program's own animation — live while StruKture plays, or
baked into that program's native keys so the show runs without StruKture. Each bridge is a panel under
+ PANEL, except SHOTZ BRIDGE, which is a Settings tab beside the SHOTZ panel.

| Bridge | What it does |
|---|---|
| **LIGHTACT BRIDGE** | Writes KEYFRAMES lanes into a copy of a LightAct 4.16 project as native curves on any layer control — song by song or EXPORT ALL — so LightAct plays them without StruKture. CREATE TIMELINES makes one timeline per song with its sections and Start TC; ⇣ LANES FROM LIGHTACT brings LightAct's own keys back as lanes. BINDINGS tie a lane to any layer control (CHOICE rows for Mapping, Blend mode and Notch choices, + LANE FROM A CONTROL… to make the lane), and a binding row's ⇣ KEYS FROM LIGHTACT refills that one lane from LightAct's curve, in one undo step. |
| **NOTCH BRIDGE** | Reads a Notch `.dfx` and CREATE LANES for its node properties; TEST LIVE plays your lanes in Notch Builder over a local link; BAKE writes native keys into a `_BAKED.dfx` copy; RENDER makes a video with the song's audio. CREATE NOTCH PROJECT makes a Notch project with a receiver for every OSC message of the show. |
| **DISGUISE BRIDGE** | Connects over Designer's web API: LIVE drives layer fields from your lanes over OSC (an `osc:strukture.<lane>` expression on each field), FOLLOW keeps Designer's transport on StruKture's, BAKE writes Designer's own keyframes on a copy of the track. With Designer on this computer, the StruKture Link plugin installs inside it on connect (for another computer, copy the plugin folder across). |
| **UNREAL BRIDGE** | Unreal Engine 5.8 on this or another computer pairs by token: TEST LIVE moves actors with your lanes and MOODS, CREATE LANES reads the level, BAKE writes a Level Sequence. The StruKture Link plugin ships with StruKture (Settings › UNREAL BRIDGE › 📁 REVEAL TEST KIT). |
| **BLENDER BRIDGE** | Blender 5.2 or newer, on this or another computer: right-click a value to give it a lane, TEST LIVE moves the scene with the show, BAKE writes a few editable keyframes with the song in the sequencer. The StruKture Link add-on ships with StruKture (Settings › BLENDER BRIDGE › 📁 REVEAL ADD-ON). |
| **RESOLUME BROWSER / TIMELINE** | Browse Arena's clips, effects and parameters over its webserver, turn any parameter into a KEYFRAMES lane, arrange clips and composition effects against the song, and LIVE plays it all on StruKture's clock. |
| **SHOTZ BRIDGE** | SHOTZ (multicam previz) follows StruKture's heard playhead, songs and set list over a paired link (TCP 47970). With Settings › PLUGINS › SHOTZ lanes on, its camera cuts come back as SHOTZ· routing sources. In the SHOTZ panel a model that hears the song proposes camera cuts; you review them, and nothing reaches SHOTZ until you press SEND TO SHOTZ. |
| **TOUCHDESIGNER BRIDGE** | Bakes each song's lanes as one scene of the Strukture Timeline component in your TouchDesigner project — TouchDesigner's own keys on the parameters they drive. TouchDesigner then plays the show from timecode, without StruKture. |
| **STAGE DESIGN** | Programs the lights of EZY Stage Design (lighting previz on this computer) from KEYFRAMES: a lane for each fixture group's colour, level, look, speed and more, which Stage Design plays on its own rig while it follows the playhead. PLAY BAKE sends the DMX it baked for each song over Art-Net, without Stage Design. |
| **TouchDesigner** | The Struks node family, a lyric visualizer per song, and OSC — see [TouchDesigner](#touchdesigner). |

Wire protocols for the other side: [UNREAL BRIDGE](docs/UNREAL_BRIDGE_PROTOCOL.md), [BLENDER BRIDGE](docs/BLENDER_BRIDGE_PROTOCOL.md),
[SHOTZ BRIDGE](docs/SHOTZ_BRIDGE_PROTOCOL.md), [BACKUP](docs/BACKUP_PROTOCOL.md). The LightAct
export's internals: [docs/LIGHTACT_EXPORT.md](docs/LIGHTACT_EXPORT.md).

### Imports

- **Ableton Live, one song** — SET LIST › ⋯ › Import from Ableton Live…, or drop a `.als` on the
  row: the set's tempo map, section clips, locators as cues and TC offset, its MIDI notes as SIGNAL
  NOTES and its automation as KEYFRAMES lanes, in one undo step.
- **Ableton Live, a whole set** — SET LIST › ⇣ FROM ABLETON LIVE… renders every song from the set's
  own audio, no bouncing in Live, and imports each. FIND IN SET finds timecode files cut elsewhere
  in the set by ear.
- **REAPER** — Import from REAPER… or CUE SHEET › FROM REAPER turns a `.rpp`, marker CSV or `.mid`
  into cues and sections; Export for REAPER writes a REAPER project back with markers and regions.
- **rekordbox** — ADOPT CUES (CUE SHEET or DECK VIEWER) takes the DJ's hot cues and memory points,
  names and colours included, from a live deck or a rekordbox XML.
- **Running orders** — ⇅ ORDER FROM CSV reorders the set from a client's list of titles; titles it
  cannot match go to the LOG.

## TouchDesigner

StruKture reaches TouchDesigner three ways: **Struks**, a family of TouchDesigner nodes that read
StruKture's songs, lanes, routes, clock and audio; a ready **lyric visualizer** project for every
song; and plain OSC, transport and Art-Net. The Struks kit is in this repository, under
[touchdesigner/](touchdesigner/), not in the installer — the app writes the lyric visualizer files
itself.

### Struks — StruKture's nodes in the TAB menu

Built and tested in TouchDesigner 2025.33230. Full setup, with diagrams:
[GUIDE.md](touchdesigner/Struks_TD_kit/kit/GUIDE.md).

| Node (TAB › Struks) | Group | What it gives you |
|---|---|---|
| **Link** | Connect | The connection, one per project. Pulse **Sync** to pull the song, its KEYFRAMES lanes, IN/OUT cues, beat grid and audio file over StruKture's MCP gateway. **out1** every lane at the song time, evaluated exactly as StruKture does; **out2** live ROUTING values over OSC; **out3** a musical clock — from TD's timeline looping IN → OUT, StruKture's playing transport, or the Recorder. Grid Check warns when the beat grid sits off the kick. |
| **Lanes** | Signals | A scene's lanes as CHOP channels, chosen by name prefix, with a `defaults` table for missing lanes, stable names and optional lag. |
| **Live** | Signals | Live route values, conditioned per channel: wrap-safe phase smoothing, kick shaping with a soft knee, one-euro smoothing for the rest. |
| **Audio** | Signals | The song's own audio file playing in TouchDesigner, locked to Link's song time: out1 audio, out2 spectrum, an optional Monitor. |
| **Musical Clock** | Timing | Beat and bar pulses, a seamless N-bar loop phase, per-bar and per-phrase seeds, hold-until-downbeat values and a trail for staggered, travelling waves. |
| **Recorder** | Output | One Record button renders IN → OUT with the song's audio — offline and frame-perfect, baked from live routes, or realtime — then checks the movie (frames, A/V length, silence, freezes) and reports PASS or FAIL to StruKture's LOG. |

Also in the kit: `kit_demo.tox`, a small example scene driven by Lanes and Musical Clock (not in the
TAB menu), and `strukture_lyrics.py` (below). The TAB-menu family is built with TDFam (Apache-2.0);
credits are in the [kit's README](touchdesigner/Struks_TD_kit/kit/README.md).

**Install, once per project:**

1. Copy [touchdesigner/Struks_TD_kit/kit](touchdesigner/Struks_TD_kit/kit/) next to your `.toe`,
   named `kit`.
2. Drag `kit/tdfam/struks_fam.tox` into the project. The **Struks** tab appears in the TAB menu, and
   it reinstalls itself whenever the project opens.
3. In StruKture, switch on Settings › MCP › MCP server — Link finds StruKture through its discovery
   file — and in Settings › OSC & NETWORK switch on the TouchDesigner destination with TIME on and
   RATE at 60 Hz.
4. TAB › Struks › **Link**, pulse **Sync**, then add Lanes, Live, Musical Clock, Audio or Recorder
   where you need them. They all find Link as `op.StruKture`.

### Lyric Visualizer

- **`Lyric Visualizer.toe`** — LYRICS › CSV WORDS (or the MCP tool `export_lyrics`) writes a ready
  project into `Songs\<song>\Lyric Visualizer\`. Open it and press play: the song plays with its
  lyrics at 1920×1080 — the sung line with a karaoke reveal, the word sounding now, the next line,
  and in yellow the LIVE line, shown only while it is sung. StruKture writes it only into a folder
  that has no `.toe`, so your changes stay yours. Source:
  [touchdesigner/examples/lyric_visualizer](touchdesigner/examples/lyric_visualizer/).
- **`strukture_lyrics.py`** — written beside the CSV, and kept in `kit/strukture_lyrics/`: the
  callbacks for a Script DAT or Script CHOP that give any TouchDesigner project the line, word, line
  so far, next line, live line and progress at the playhead, following StruKture through Link's out3
  or TD's own timeline. It is wired by hand for now.

### OSC, transport and the rest

- **Routes** — Settings › OSC & NETWORK has a TouchDesigner destination (this computer, port 9000);
  any ROUTING route can send to it, and its TIME bundles tell TD the song time of every value.
- **Transport** — Settings › TRANSPORT › TouchDesigner (the Generic preset) sends play, pause, stop,
  seeks, tempo, the song name and, optionally, the streamed position as `/strukture/transport/*`.
- **Art-Net DMX** — DMX routes reach a DMX In CHOP at its defaults: StruKture's U1 is net 0, subnet 0,
  universe 0.
- **And more** — TouchDesigner can join StruKture's Ableton Link session, show in NDI VIEWER and send
  OSC back to OSC COMMANDS › INCOMING. Over MCP, `get_song`, `get_route_values` and `set_grid_offset`
  give a model the exact timing it needs to build a TD scene.

### C++ operators — experimental and planned

None of these is in the app build or the installer.

| Piece | Where | State |
|---|---|---|
| **StruKtureTimecode CHOP** | [cpp/src](cpp/src/), built from `cpp/` with `BUILD_TD_PLUGIN` (on by default) when the TouchDesigner SDK is installed | Experimental: eight engines. Generator and External CHOP work, and Art-Net listens for ArtTimeCode on UDP 6454 itself. MTC, LTC, Pro DJ Link and StageLinQ do not read their protocols: they only pass on a time fed to the CHOP's input. |
| **StruKtureSyncCHOP** | [cpp/StruKtureCustomOps](cpp/StruKtureCustomOps/), its own CMake project | Experimental: turns sync channels or parameters into BPM, playback rate, beat / bar / phrase phases and one-cook pulses. Copy the built `.dll` into a TouchDesigner plugin folder. |
| **StruKture Sync**, the StruKture TDFam family | [touchdesigner/StruKture_TDFam](touchdesigner/StruKture_TDFam/) | Planned: manifests and a `.tox` recipe wrapping StruKtureSyncCHOP, no `.tox` yet. Projector, Mapper, Event Router, Visualizer and Config wrappers would follow. |
| **StruKtureLaneCHOP, EventDAT, CurveCHOP, MapperCHOP, ProjectorTOP** and a named-pipe feed from the app | [docs/TOUCHDESIGNER_CPP_NODES.md](docs/TOUCHDESIGNER_CPP_NODES.md) | Planned: designed, not written. |
| **Struks Lyrics** as a TAB-menu node | the kit | Planned: today it is the `strukture_lyrics.py` module above. |

## MCP and EARSHOT

StruKture runs a local MCP server, so a model — Claude, Codex, Cursor, Gemini CLI, LM Studio or any
MCP client — can read the open show and build it through the same engine the panels use. Its edits
land in the panels and undo like yours, and several models can work on one show at once.

- **Switch it on** — Settings › MCP › MCP server: off until you switch it on, port 47410, answering
  only this computer. The tab has ready-to-paste client configs with COPY buttons; the installed
  `Helpers\strukture_mcp.py` is the stdio server, and it finds the app through a discovery file with
  a per-session token.
- **124 tools** — 121 for show work and three for developers: songs and fillers, analysis, lyrics, cues, notes,
  keyframes and groups, routes, transport, generators, moves, snapshots and templates, the NOTCH,
  UNREAL and DISGUISE bridges, ESSENTIA, DECK SYNC, TIMECODE OUT, the REAPER and Ableton imports,
  NDI VIEWER and SHOW CHECK.
- **You see everything** — each call is a LOG line and shows on the top-bar MCP chip; RECENT CALLS
  keeps 20, and Follow the model (on by default) opens the panel a model writes to. SHOW CHECK and
  BACKUP are read-only to models, and a STANDBY computer refuses their writes.
- **The guide** — models read this version's user guide with `get_guide`.
- **EARSHOT** — Settings › MCP › EARSHOT › ⬇ INSTALL EARSHOT adds listening models to the stem
  engine once (over a gigabyte). With Let models hear on, a model hears songs, stems, sections and
  files — describes them, finds moments, measures and compares them — offline, on the CPU. WAV, AIFF,
  FLAC, OGG and MP3 are heard as they are; m4a, aac and the audio of a video need ffmpeg on PATH
  (`winget install Gyan.FFmpeg`).
- **For StruKture's developers** — Settings › MCP › DEVELOPER MCP adds `dev_state`, `dev_log` and
  `dev_eval`; the helper started with `--dev --repo <checkout>` adds repository tests, type check,
  build, read and search. See [Build your own tools](#build-your-own-tools).

Every client's setup, step by step: **[docs/MCP_SETUP.md](docs/MCP_SETUP.md)**.

## Build your own tools

StruKture is built to be extended, and a model can help you do it.

- **Drive the running app while you build.** Switch on Settings › MCP › MCP server and DEVELOPER MCP (or start
  StruKture with `STRUKTURE_MCP_DEV=1`). A model connected as [docs/MCP_SETUP.md](docs/MCP_SETUP.md) describes
  then gets `dev_state` (the app's live state), `dev_log` (the LOG) and `dev_eval` (run JavaScript in the page),
  next to the show tools. SHOW CHECK warns while the developer tools are on: switch them off for a show.
- **Work on the code with it.** Start the helper with `--dev --repo <your checkout>`
  (`claude mcp add strukture-dev -- "<python>" "<helper>" --dev --repo "C:\path\to\StruKture"`) and the model
  also gets `repo_status`, `repo_tests`, `repo_typecheck`, `repo_build_frontend`, `repo_read` and `repo_search`.
- **Add an analyzer without touching the app.** Any program that sends OSC can feed StruKture lanes — the plugin
  layer in [docs/PLUGINS.md](docs/PLUGINS.md) says how a plugin announces itself and its lanes.
- **Build on the bridges.** StruKture Link for Unreal Engine, Notch and disguise, the TouchDesigner kit and the
  shared timecode core are MIT (see [Licence](#licence)), so you can ship your own versions inside your own shows.

The server is off until you switch it on, listens on this computer only, and every client needs the per-session
token. [SECURITY.md](SECURITY.md) has the details.

## Build from source

You need, on Windows:

- Git, with `core.autocrlf=false` for this clone: CMake checks the files the app bundles against
  pinned SHA-256 hashes, and line-ending conversion changes the text ones.
- CMake 3.22+, the Visual Studio C++ tools (C++17), Rust with cargo, and Node.js 20.19+ or 22.12+.
- The WebView2 SDK where JUCE looks for it:
  `nuget install Microsoft.Web.WebView2 -Version 1.0.1901.177 -OutputDirectory %LOCALAPPDATA%\PackageManagement\NuGet\Packages`
- Inno Setup 6 to build the installer, and Python 3.10–3.12 for the stem engine and the MCP helper.

The first configure fetches JUCE 8.0.4, Ableton Link 4.1, and Essentia with libsamplerate 0.2.2, all at
pinned versions.

```powershell
cd frontend; npm ci; npm run build; cd ..
cmake -S cpp -B cpp\build-redesign -DCMAKE_BUILD_TYPE=Release -DBUILD_JUCE_APP=ON -DBUILD_TD_PLUGIN=OFF -DSTRUKTURE_ENABLE_TORCH_ANALYZER=OFF -DSTRUKTURE_ENABLE_ONNX_RUNTIME=OFF
cmake --build cpp\build-redesign --target StruKtureApp --config Release -j 8
```

The app is `cpp\build-redesign\juce_app\StruKtureApp_artefacts\Release\StruKture.exe`. The native
build bundles `frontend/dist`, so run `npm run build` before it after any UI change; `npm run dev`
serves the UI on its own while you work on it.

The trained PulseNet and SectionNet weights are not in this repository, and neither the build nor the official
installer needs them: PulseNet's BUNDLED choice says there is no bundled model and FILE loads your own, and the
SectionNet diagnostic reports itself missing. `STRUKTURE_BUNDLE_MODELS` (OFF) exists for builds that have them.

### Tests

```powershell
cd frontend; npm run typecheck; npx vitest run --retry 2; cd ..         # the UI and its engine (vitest), as CI runs it
cmake --build cpp\build-redesign --config Release -j 8               # every target, the tests included
ctest --test-dir cpp\build-redesign -C Release --output-on-failure   # the native tests
python -m pytest scripts\tests                                       # MCP helper, worker, EARSHOT, bridge fakes
cargo test --manifest-path rust\Cargo.toml                           # the SMPTE, lane and sync core
```

The StruKtureApp target alone does not build the native tests, hence the full build before ctest. A few vitest
tests time themselves, and on a busy machine one can miss its budget: `--retry 2` runs a failed test again.
The MCP helper's stdio round trips need the `mcp` package. The LightAct and Notch helpers
(`scripts/lightact/tests`, `scripts/notch/tests`), the Struks kit (`touchdesigner/Struks_TD_kit/tests`)
and the TouchDesigner lyric visualizer (`touchdesigner/examples/lyric_visualizer/test_lyrics_toe.py`)
carry their own Python tests.

### Package

`powershell -ExecutionPolicy Bypass -File scripts\package-windows.ps1` builds both UI bundles, the app and the
Inno Setup installer into `dist\installer\StruKture-Setup-<version>.exe`. The version lives in
`cpp/juce_app/CMakeLists.txt` (`STRUKTURE_APP_VERSION`, `STRUKTURE_APP_BUILD_VERSION`). Official releases are
cut by the maintainer and listed in [CHANGELOG.md](CHANGELOG.md).

## Contributing

Pull requests are welcome — [CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the checks a pull request must
pass and the project's conventions, and [docs/FORKING_WORKFLOW.md](docs/FORKING_WORKFLOW.md) walks through fork →
branch → pull request. Report a security problem privately, as [SECURITY.md](SECURITY.md) says, and see
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for how we treat each other. A fork is yours to keep: the licence below
lets you run, change and share it, as long as you share your changes the same way.

## Repository map

| Path | What it holds |
|---|---|
| [frontend/](frontend/) | The desktop UI (React + TypeScript + Canvas) and its engine — analysis, songs, routing, timecode, the MCP tools — plus the WEB REMOTE phone page. Builds to `frontend/dist`, which the app bundles. |
| [cpp/juce_app/](cpp/juce_app/) | The native host (JUCE): the WebView2 bridge, the start-up splash, playback and capture, realtime analysis, Essentia, stems, OSC, Art-Net, timecode in and out, the DJ protocols, BACKUP, WEB REMOTE and the bridge services. The app version is set here. |
| [cpp/src/](cpp/src/) | The SMPTE engine the host shares, and the experimental TouchDesigner Timecode CHOP. |
| [cpp/StruKtureCustomOps/](cpp/StruKtureCustomOps/) | StruKtureSyncCHOP, an experimental TouchDesigner Custom CHOP. |
| [cpp/third_party/essentia/](cpp/third_party/essentia/) | How Essentia is fetched and built into the app. |
| [cpp/macos_tc_device/](cpp/macos_tc_device/) | The Mac's own Strukture TC Out audio device, for the Mac build on hold. |
| [rust/](rust/) | The shared SMPTE, lane and sync core and its FFI. |
| [scripts/](scripts/) | The MCP helper, the stem-engine and EARSHOT installers, the helper worker, the LightAct and Notch helpers, bridge simulators, packaging and release scripts, and their tests. |
| [installer/windows/](installer/windows/) | The Inno Setup script — `StruKture.iss` builds the app installer. |
| [touchdesigner/](touchdesigner/) | The Struks kit, the lyric visualizer project and the StruKture TDFam blueprint. |
| [notch/](notch/) | StruKture Link, StruKture Lyrics and StruKture OSC for Notch's Javascript node, and the lyric visualizer kit. |
| [disguise/](disguise/) | StruKture Link, the plugin inside disguise Designer. |
| [unreal/](unreal/) | StruKture Link for Unreal Engine 5.8, as the zip the build unpacks (pinned by SHA-256). |
| [blender/](blender/) | StruKture Link for Blender 5.2 and newer, with its tests; the build zips it into `Helpers\blender`. |
| [docs/](docs/) | The user guide, MCP setup, the plugin layer, the BACKUP, UNREAL BRIDGE, BLENDER BRIDGE and SHOTZ BRIDGE protocols, the LightAct and Notch notes, and the third-party notices. |
| [schemas/](schemas/) | The `.struk` JSON Schema, examples and contract tests. |
| [.github/](.github/) | The pull-request checks, the weekly fork watch, the issue and pull-request templates, and the two Mac builds — idle while the Mac version is on hold. |

## Licence

StruKture is free software. The app is under the **GNU Affero General Public License, version 3 or (at your
option) any later version** (`AGPL-3.0-or-later`, the full text in [LICENSE](LICENSE)). The plugins and the code
they share are under the **MIT licence**, each folder with its own `LICENSE`:

| Folder | Licence | What it is |
|---|---|---|
| everything not listed below | AGPL-3.0-or-later | The app: `frontend/`, `cpp/juce_app/`, the scripts, the installer and the docs. |
| `unreal/` | MIT | StruKture Link for Unreal Engine (the `LICENSE` is inside the zip too). |
| `blender/` | MIT | StruKture Link for Blender. |
| `touchdesigner/` | MIT | The CHOP family, the Struks kit and the examples. |
| `notch/` | MIT | StruKture Link, StruKture Lyrics and StruKture OSC for Notch, and the lyric visualizer example. |
| `disguise/` | MIT | StruKture Link for disguise Designer. |
| `rust/` | MIT | The SMPTE, lane and sync core the TouchDesigner CHOP links. |
| `cpp/src/` | MIT | The shared timecode core and the TouchDesigner Timecode CHOP built from it. |

**Why the app is AGPL.** It is built with **Essentia** (AGPL-3.0), takes **JUCE** under its AGPLv3 option and
links **Ableton Link** (GPL-2.0-or-later), so the app as a whole can only be shared under the AGPL — and anyone
who gets StruKture, or uses its WEB REMOTE or OSC viewer pages over a network, is owed its source. ABOUT STRUKTURE
and those pages link it. Building with `-DSTRUKTURE_ENABLE_ESSENTIA=OFF` leaves Essentia out
([cpp/third_party/essentia/README.md](cpp/third_party/essentia/README.md)).

**Why the plugins are MIT.** They run inside other companies' software — Unreal Engine, TouchDesigner, Notch,
disguise Designer — and inside shows people sell. MIT lets you build them into those projects without opening
them, and none of them carries JUCE, Essentia or Link code.

Third-party components keep their own licences: the Struks kit's TAB-menu family uses TDFam (Apache-2.0,
`touchdesigner/Struks_TD_kit/kit/tdfam/LICENSE` and `NOTICE`), the LightAct adapter in
`scripts/lightact/lightact_adapter` is MIT, and INSTALL EARSHOT installs earshot (MIT). The complete list, with
every notice, is [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md) — in the app, Help › About StruKture ›
THIRD-PARTY NOTICES.

A contribution is licensed like the folder it changes ([CONTRIBUTING.md](CONTRIBUTING.md)).
