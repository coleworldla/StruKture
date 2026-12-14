# Struks: StruKture for TouchDesigner

**Struks** is a TouchDesigner operator family that connects StruKture (the music brain: analysis, KEYFRAMES lanes, ROUTING, cues, MOVEs) to TouchDesigner. Press TAB and its nodes are in the **Struks** tab. They grew out of POPtober 2026, where every take rebuilt the same plumbing (spec: `docs/specs/2026-10-05-strukture-td-kit.md`).

| Node (TAB label) | `.tox` | What it gives you |
|---|---|---|
| **Link** (one per project) | `strukture_link/strukture_link.tox` | Sync from StruKture's MCP gateway (off the main thread); **out1** lanes at the current song time (StruKture's own evaluator); **out2** live routes (OSC); **out3** a musical clock anchored at IN; clock modes timeline / follow StruKture's transport / export; a grid check |
| **Lanes** (one per take) | `strukture_lanes/strukture_lanes.tox` | A take's lanes by prefix, with defaults for missing lanes; stable names; optional smoothing |
| **Live** | `strukture_live/strukture_live.tox` | Live routes conditioned per channel: wrap-safe phase smoothing, kick shaping with a soft-knee guard, one-euro smoothing for ~14 Hz OSC |
| **Musical Clock** | `musical_clock/musical_clock.tox` | Beat/bar pulses, a seamless N-bar loop phase, per-bar seeds, hold-until-downbeat, and a trail for travelling waves (`Trailchop` must be a CHOP: put a Null after Lanes; read the trail at a delay to stagger copies, as Day 7's totem does) |
| **Timeline** | `strukture_timeline/strukture_timeline.tox` | StruKture's baked scenes played from show timecode (LTC, MTC, Art-Net), the internal clock or TouchDesigner's timeline: one scene per set-list song, native keys on any parameter, hand overrides with a way back, a show display; StruKture's TOUCHDESIGNER BRIDGE bakes into it (see its [README](strukture_timeline/README.md)) |
| **Recorder** | `strukture_recorder/strukture_recorder.tox` | One Record button: **offline** (lanes, frame-perfect, warm-up, song audio), **baked** (records the live routes against StruKture's playhead, self-calibrates, then renders offline) or **realtime**; then a **self-check** of the file (frames, A/V length, silence, a static render, freezes for realtime, the opening hit) into `Lastcheck`, the `check` table and StruKture's LOG |
| **Audio** | `strukture_audio/strukture_audio.tox` | The song's audio file (StruKture's `audioPath`) inside TouchDesigner, locked to Link's song time: **out1** audio, **out2** spectrum, `Volume`, `Monitor` (play it out of TD; off by default) |
| *Lyrics* (a module, no `.tox` yet) | `strukture_lyrics/strukture_lyrics.py` | StruKture's lyrics CSV (LYRICS › CSV WORDS, which also writes this file beside the CSV) as text at Link's song time: the callbacks of a Script DAT (line, word, line so far, next line, progress) or a Script CHOP (the numbers as channels). Same rules as Notch's StruKture Lyrics.js |
| *kit demo* (not in the TAB menu) | `kit_demo/kit_demo.tox` | A tiny scene driven only by kit nodes (Lanes + Musical Clock): an example, and what the Recorder's first test rendered |

## Use
1. Copy the whole `kit/` folder into your project folder. The nodes file-sync their Python (`stk_core.py` and each node's module) by path relative to the project.
2. Drag `kit/tdfam/struks_fam.tox` into your project, once. The **Struks** tab appears in the TAB menu, and it reinstalls itself every time the project opens (`Installonstart`).
3. TAB → Struks → **Link** (Connect), then press **Sync**.
   - Link finds StruKture through `%APPDATA%/StruKture/mcp.json`, so StruKture must be running.
   - Set `Inpattern` / `Outpattern` to your IN/OUT cue names (default `*IN` / `*OUT`).
   - If another OSC In already owns StruKture's port, set `Livesource = External`.
   - One Link per project: placing a second Link leaves it without the `op.StruKture` shortcut.
4. In each scene, TAB → Struks → **Lanes** and set `Prefix` (e.g. `key_myscene_`), then fill its `defaults` table. Add **Live**, **Musical Clock**, **Audio** and **Recorder** as needed. All of them find Link as `op.StruKture`.

The step-by-step setup, with diagrams, is in **[GUIDE.md](GUIDE.md)**.

## The Struks family (TDFam)
The TAB-menu family is built with [TDFam](https://github.com/dotsimulate/TDFam) 1.0.1. Its color is StruKture's logo pink, `#FF4D8F` (RGB 1.0, 0.302, 0.561), sampled from the app icon. `kit/tdfam/` holds the vendor `TDFam_create.tox` with its `LICENSE` and `NOTICE`, plus the configured family `struks_fam.tox`.
- **Operators come from the `.tox` files.** `Opfolder` is `project.folder + '/kit'`. TDFam scans the kit folder and one level down, so every `kit/<name>/<name>.tox` is a candidate node.
- **`kit/manifest.json`** gives each node its label, group (Connect / Signals / Timing / Output), summary and search words. It also sets what survives a TDFam update: every custom parameter except status read-outs, plus data such as Lanes' `defaults` table and Link's synced song data. TDFam keeps the file in sync when you pulse `Ensuremanifests`.
- **`kit/tdfam/struks_config.json`** is the family config exported with `ExportConfig()`: the menu groups, and the `.tox` files that aren't nodes (`kit_demo`, `tdfam_create`, `struks_fam`). Change it in the family's tables, then export again.
- **`kit/tdfam/struks_callbacks.py`** is the family's `Callbackdat`. It snaps each placed node's `FamManifest` onto the grid, keeps one Link per project, and adds "Open Struks README" to the right-click menu.
- **A project's masters aren't the family's source.** POPtober's masters in `/poptober/kit` carry POPtober's setup (the rig's cue names and OSC; the Recorder renders `kit_demo`). Save Link and the Recorder with `op('struks/release').module.SavePortable(master)` (`kit/tdfam/release.py`): it resets those settings, so a node from the TAB menu works in any project. Save Lanes, Live and Musical Clock with `comp.save()`. `tests/test_struks_family.py` checks that the manifest, the config and the `.tox` files stay in step.
- **Local TDFam patch:** TDFam 1.0.1 crashes when it places a node whose manifest has a `StateRetain` block (`_validate_StateRetain` doesn't unwrap TD DependDicts before `json.dumps`, unlike its siblings). `struks_fam.tox` carries a one-line fix in `TDFamRegistry/OpManager`. File sync is also off on the two updater DATs that pointed at TDFam's development paths. Updating TDFam from its FAM UI button would drop the fix, unless upstream has fixed it by then.
- TDFam checks GitHub for a newer registry when it starts. It only downloads one if you click Update.

Built with TDFam, an open-source TouchDesigner operator-family framework created by [Lyell Hintz / dotsimulate](https://dotsimulate.com) and [Dan Molnar / function.str](https://www.functionstore.xyz/link-in-bio). TDFam is Apache-2.0 (`kit/tdfam/LICENSE`, `kit/tdfam/NOTICE`).

## Design rules (learned the hard way in POPtober)
- **Lane beats are seconds × BPM / 60.** Never use `get_song`'s rounded `beatDur` (findings #24).
- **Lanes evaluate exactly like StruKture** — the same mode grammar, checked against StruKture's own conformance file (`scripts/notch/eval3_conformance.json` in the StruKture repository).
- **The clock anchors bar 1 at IN by default**, because StruKture's beat grid and `phase:bar` can sit off the music (#19, #22). Put IN on the real downbeat. Link's `Gridcheck` tells you when it isn't.
- **Turn on the TouchDesigner destination's timestamp, at 60 Hz** (Settings › OSC & NETWORK). Every bundle then starts `/strukture/time t beat bar playing tick heard`. `t` is the song time the values describe; `heard` is the audible time, 48 ms behind (#16, #20). Link's `strukture` clock follows `heard`, Link's live output drops those six clock channels, and the Recorder's **baked** mode stamps every value with its own bundle's `t`, exactly (residual 0.0 ms on Day 6). Without timestamps, live values arrive at the send interval and run ahead of the reported playhead: smooth them, and let the baked mode calibrate on a `phase:*` route.
- **Gateway calls never block TouchDesigner's frame.** They run on a background thread that touches no TD object, and results are applied at the next frame start.

## Tests
The pure logic in `stk_core.py` is tested with `pytest tests/test_stk_core.py`, and the family files with `tests/test_struks_family.py`. Each component carries an `agents_md` with its contract, gotchas and what was verified.

## Recorder notes
- An offline render takes over TouchDesigner's timeline (non-realtime) while it runs. Baked and realtime modes play StruKture's transport, so don't run them while someone else is driving it.
- The song audio comes from `get_song`'s `audioPath` (through Link), for the Recorder and the Audio node alike. Older StruKture without `audioPath` falls back to the song folder.
- The self-check runs `kit/strukture_recorder/selfcheck.py` with TouchDesigner's own Python and ffmpeg (Popen: no thread + subprocess). Its first catch was a silent render: an Audio File In CHOP in 'specify' mode outputs silence unless `play` is on.
