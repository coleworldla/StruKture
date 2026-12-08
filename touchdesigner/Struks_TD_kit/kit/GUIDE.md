# Struks setup guide: StruKture → TouchDesigner

**Struks** is a family of TouchDesigner nodes that connects **StruKture** (song analysis, KEYFRAMES lanes, ROUTING, cues) to TouchDesigner. Once it's installed, press TAB in any network and the nodes are in the **Struks** tab:

| Node | Group | In one line |
|---|---|---|
| **Link** | Connect | The connection to StruKture. One per project. Everything else reads from it. |
| **Lanes** | Signals | A scene's KEYFRAMES lanes as CHOP channels, with defaults. |
| **Live** | Signals | Live ROUTING values (OSC), smoothed and shaped. |
| **Audio** | Signals | The song's audio, playing in sync with StruKture. |
| **Musical Clock** | Timing | Beat and bar pulses, loop phase, seeds, holds and trails. |
| **Recorder** | Output | One Record button: render the IN→OUT range with the song's audio, then check the file. |

Built and tested in TouchDesigner 2025.33230 during POPtober 2026.

---

## 1. How it fits together

```mermaid
flowchart LR
    subgraph SK["StruKture (the app)"]
        KF["KEYFRAMES lanes"]
        RT["ROUTING routes"]
        CU["CUE SHEET<br/>(IN / OUT cues)"]
        AN["Song analysis<br/>+ audio file"]
    end

    subgraph TD["TouchDesigner"]
        LINK["<b>Link</b><br/>out1 lanes<br/>out2 live<br/>out3 clock"]
        LANES["<b>Lanes</b>"]
        LIVE["<b>Live</b>"]
        CLOCK["<b>Musical Clock</b>"]
        AUDIO["<b>Audio</b><br/>out1 audio<br/>out2 spectrum"]
        SCENE["Your scene<br/>(ctrl → geo → render → post)"]
        REC["<b>Recorder</b>"]
    end

    KF -- "MCP gateway<br/>(Sync)" --> LINK
    CU -- "MCP gateway" --> LINK
    AN -- "audioPath, BPM,<br/>beat grid" --> LINK
    RT -- "OSC :9000<br/>(+ /strukture/time)" --> LINK
    LINK --> LANES & LIVE & CLOCK & AUDIO
    LANES & LIVE & CLOCK & AUDIO --> SCENE
    SCENE -- "render TOP" --> REC
    REC -- "movie + self-check" --> OUT[("renders/*.mov")]
    REC -. "LOG line" .-> SK
```

- **Link** talks to StruKture in two ways:
  - **The MCP gateway** (request/response, off the main thread) for the song, its lanes, cues, beat grid and audio file. StruKture writes the gateway's address and token to `%APPDATA%/StruKture/mcp.json`, and Link finds it there.
  - **OSC** for live route values, plus StruKture's playhead time.
- Every other Struks node finds Link as **`op.StruKture`** (Link's global shortcut), so you never wire Link by hand.
- Song time is the backbone. Lanes, Musical Clock and Audio all evaluate at the song time Link reports, so the picture and the sound stay locked whether you are building, following StruKture or rendering.

---

## 2. Install (once per project)

### 2.1 Copy the folder
Put the Struks folder next to your `.toe` and name it **`kit`**. The nodes load their Python from `kit/...`, relative to the project folder.

```
MyProject/
├── MyProject.toe
└── kit/
    ├── stk_core.py              shared logic (lane evaluator, clock, bake, self-check)
    ├── manifest.json            TAB-menu metadata for each node
    ├── README.md  GUIDE.md
    ├── strukture_link/          strukture_link.tox      + link.py
    ├── strukture_lanes/         strukture_lanes.tox
    ├── strukture_live/          strukture_live.tox      + live.py
    ├── musical_clock/           musical_clock.tox       + clocktools.py
    ├── strukture_audio/         strukture_audio.tox
    ├── strukture_recorder/      strukture_recorder.tox  + recorder.py, selfcheck.py
    ├── kit_demo/                kit_demo.tox            (an example scene)
    └── tdfam/                   struks_fam.tox (the family), TDFam_create.tox, LICENSE, NOTICE, ...
```

### 2.2 Install the TAB-menu family
Drag **`kit/tdfam/struks_fam.tox`** into your project, anywhere (a `/project1/struks` COMP is a good home). It installs the **Struks** tab into the TAB menu. It reinstalls itself every time the project opens, so you only do this once.

```mermaid
flowchart LR
    A["Drag kit/tdfam/struks_fam.tox<br/>into the project"] --> B["The Struks tab appears<br/>in the TAB menu"]
    B --> C["TAB → Struks → Link<br/>(once per project)"]
    C --> D["Pulse Sync"]
    D --> E["TAB → Struks → Lanes / Live /<br/>Musical Clock / Audio in each scene"]
    E --> F["TAB → Struks → Recorder<br/>to render"]
```

### 2.3 Set up StruKture's side
In StruKture, open **Settings › OSC & NETWORK** and set the **TouchDesigner** destination to:

| Setting | Value | Why |
|---|---|---|
| Host / port | `127.0.0.1` / `9000` | Where Link's OSC In listens (`Oscport`). |
| On | ✓ | |
| **Timestamp** | ✓ | Every OSC bundle then starts with `/strukture/time t beat bar playing tick heard`. Link follows the audible time `heard`, and the Recorder's baked mode stamps values exactly. |
| **Rate** | 60 Hz | Smooth live values at 60 fps. |

StruKture must be running whenever Link syncs.

---

## 3. The nodes

### Link: the connection (one per project)
TAB → Struks → **Link**, then pulse **Sync**.

| Output | Contains |
|---|---|
| **out1** lanes | Every KEYFRAMES lane at the current song time, evaluated exactly like StruKture, named `<Prefix><lane>` (`key_` + `d07_cl_kick`). |
| **out2** live | Live ROUTING values from OSC, filtered by `Livefilter`. StruKture's six `/strukture/time` clock channels are kept out. |
| **out3** clock | `t_song beat bar phrase beat_phase bar_phase phrase_phase loop_phase downbeat section playing stream` |

| Parameter | What to set |
|---|---|
| **Sync** | Pulls the song, lanes, cues, IN/OUT range, beat grid and audio file. Pulse it again after editing lanes in StruKture. |
| Autosync / Follow Active Song | On: re-sync automatically when StruKture's active song changes. |
| **IN / OUT Cue Pattern** | The cue names that mark your loop, e.g. `*Chorus IN` / `*Chorus OUT`. Default `*IN` / `*OUT`. With no match, Link uses StruKture's transport loop. |
| **Clock Source** | See below. |
| Bar 1 Anchor | Where bar 1 starts: the IN cue (default), the nearest analysis downbeat, or beat 0. |
| Grid Check (beats) | Read-only. How far the song's low end rises from IN, in beats. Beyond ±0.25, StruKture's beat grid may sit off the music: move IN onto the kick. |
| Live Source | `osc`: Link's own OSC In on `Oscport`. `chop`: an existing CHOP (`Livechop`), when another OSC In already owns the port. |

**Clock sources:** where the song time comes from.

```mermaid
flowchart LR
    TL["<b>timeline</b><br/>TD's timeline loops IN → OUT<br/>(building, previewing)"]
    subgraph SKC["strukture: follow StruKture's transport"]
        ST["timestamped stream<br/>song time = heard (smoothed)"]
        PO["no bundles (paused or timestamps off)<br/>poll the transport every Pollrate s"]
        ST -- "bundles stop" --> PO
        PO -- "bundles arrive" --> ST
    end
    EX["<b>export</b><br/>song time = Exporttime<br/>(the Recorder sets it per frame)"]
    TL -- "Clock = strukture" --> SKC
    SKC -- "Clock = timeline" --> TL
    TL -- "Recorder: Record" --> EX
    EX -- "render done" --> TL
```

### Lanes: a scene's lanes
TAB → Struks → **Lanes**, usually inside your scene's `ctrl` COMP.

| Parameter | What to set |
|---|---|
| **Lane Prefix** | Which lanes this scene uses, e.g. `key_myscene_` (name your StruKture lanes `myscene_kick`, `myscene_glow`, …). |
| Strip Prefix from Names | On: the channels come out as `kick`, `glow`, … so your expressions never change. |
| **`defaults` table** (inside) | `name | value` rows: the value used when a lane is missing. It never errors. |
| Lag Up / Lag Down | Optional smoothing, seconds. |

Name your StruKture lanes with a per-scene prefix. That keeps several scenes, or several artists, apart on one song.

### Live: live routes, conditioned
For values that come over ROUTING live (energy, kick, `phase:bar`, …): TAB → Struks → **Live**.
- **Channels**: which live channels to take, e.g. `myscene_*`.
- **Phase Channels**: channels that are 0..1 phases (bar or beat). They are smoothed on the unit circle, so they never run backwards across the wrap.
- **Kick Channels**: shaped with attack, release and a soft knee (Gain, Knee), so loud hits don't all pin at 1.
- Everything else goes through a one-euro filter (Min Cutoff, Speed Response): smooth when still, quick on big moves.

### Musical Clock: musical time
TAB → Struks → **Musical Clock**.

| out1 channel | Use it for |
|---|---|
| `beat_pulse`, `bar_pulse` | 1 on each beat or downbeat, decaying with `Pulse Decay`. |
| `loop_phase` | 0 → 1 over `Loop Length (bars)`, seamless: camera moves and climbs that repeat exactly every loop. |
| `bar_seed`, `phrase_seed` | Integers that step per bar or phrase, to re-roll randomness on the grid. |
| `hold_<name>` | Each channel of `Hold Until Downbeat` sampled on the downbeat and held for the bar. |
| `downbeat`, `bar`, `bar_phase`, `beat`, `beat_phase` | Passed through from Link. |

**out2** is a trail of `Trail Channel` from `Trail Source`, `Trail Length` seconds long. `Trail Source` must be a CHOP, so put a Null CHOP after Lanes and point at that. Reading the trail at a delay plays the same signal later. Day 7's totem used this so each idol hits a little after the one below it.

### Audio: the song's sound, in sync
TAB → Struks → **Audio**.
- **out1**: the song's audio file (StruKture's `audioPath`), played at Link's song time, times `Volume`. Feed it to any audio CHOP: Analyze (RMS), Audio Filter, Envelope.
- **out2**: an Audio Spectrum of out1, for audio-reactive work.
- **Monitor**: play the audio out of TouchDesigner. It is off by default, because StruKture plays the song while Link follows it.
- **Audio File** (read-only): the file it's playing. Pulse Sync on Link after changing songs.

It is the original audio file: stem levels or effects you apply in StruKture's playback aren't in it.

### Lyrics: the words, on time (a module for now)
StruKture's **LYRICS › CSV WORDS** writes `<song> words.csv` into the song folder's **Lyric Visualizer** (0.47.1; the song folder's Lyrics in 0.47.0), with `strukture_lyrics.py` beside it — the same file as `kit/strukture_lyrics/strukture_lyrics.py` — and `Lyric Visualizer.toe`, a ready project that runs it (open it and press play). It isn't a TAB-menu node yet (no `.tox`); wire it into your own project by hand:
- A **Text DAT** with File = `strukture_lyrics.py`, Sync to File on.
- A **Script DAT** and/or **Script CHOP** with that Text DAT as Callbacks DAT. Its **Lyrics** page (pulse **Setup Parameters** on the Script page if it isn't there): **Csv** (the words CSV), **Timeop** = Link's **out3** (its `t_song`; empty = TouchDesigner's timeline), **Clock** (the song second, an expression of Timeop — leave it: it's what makes TouchDesigner cook the readers every frame), **Offset**, **Preroll** and **Hold** (1 s: a line shows before its first word and stays after its last unless the next is due).
- The Script DAT is a name / value table: `op('script1')['line_text', 1]`, `['line_so_far', 1]` (a karaoke reveal), `['word_text', 1]`, `['next_text', 1]` and `['live_text', 1]` (the line only while it is sung: from its first word to the end of its last, without Preroll or Hold, 0.48.1). The Script CHOP has `line`, `word`, `word_progress`, `line_progress`, `sung` and `live` for scale, opacity or a pulse.

It reads the CSV again when the file changes. `tests/test_strukture_lyrics.py` holds it to the same expectations as Notch's StruKture Lyrics.js (`tests/fixtures/`).

### Recorder: render and check
TAB → Struks → **Recorder**, set **Source TOP** to your scene's output, and pulse **Record**.

```mermaid
flowchart TD
    R(["Record"]) --> M{Mode}
    M -- "offline<br/>(lanes)" --> O["Link Clock → export<br/>timeline steps one song frame per frame<br/>Warm-up frames before IN, writer off"]
    M -- "baked<br/>(live routes)" --> B1["StruKture plays IN−Preroll … OUT+Postroll<br/>every live value is stamped with its bundle's t"]
    B1 --> B2["resampled to song frames → Bake File"]
    B2 --> O
    M -- "realtime" --> RT["StruKture plays IN → OUT<br/>TD records as it goes (not frame-perfect)"]
    O --> W["movie + song audio<br/>(Output Folder / Filename)"]
    RT --> W
    W --> C["self-check: frames, A/V length,<br/>silence, static render, freezes, opening hit"]
    C --> L["Lastcheck + check table<br/>+ a line in StruKture's LOG"]
```

| Parameter | What to set |
|---|---|
| **Mode** | `offline` for lanes (frame-perfect), `baked` for live routes (frame-perfect, via a bake), `realtime` for a quick capture. |
| **Source TOP** | The TOP to record. |
| Width / Height / FPS | Output size and frame rate (e.g. 1080 × 1920 at 60). |
| Warm-up Frames | Frames cooked before IN with the writer off, so lags, trails and holds have settled by the first frame. |
| Output Folder / Filename | Relative to the project. Filename can use `{song} {id} {start} {end} {mode} {date}`. |
| Lastcheck | Read-only: PASS/FAIL and the measurements. |

---

## 4. A typical scene

```mermaid
flowchart LR
    subgraph ctrl["ctrl"]
        LN["Lanes<br/>Prefix key_myscene_"] --> NV["Null CHOP<br/>lane_vals"]
        NV --> MAP["knob mapping<br/>(Math / Lag / Script CHOP)"]
        MC["Musical Clock<br/>Trail Source = lane_vals"] --> MAP
        AU["Audio"] --> AZ["Analyze CHOP<br/>(RMS)"] --> MAP
        MAP --> CN["ctrl (Null CHOP)"]
    end
    CN --> GEO["geo<br/>(POPs)"] --> RND["render<br/>(Geometry COMP, camera, lights)"] --> POST["post<br/>(TOPs)"] --> OUTT["render_out<br/>(Null TOP)"]
    OUTT -. "Source TOP" .-> RC["Recorder"]
```

1. In StruKture, make your lanes (`myscene_kick`, `myscene_glow`, …) with GENERATOR or by hand, and give each a ROUTING route to TouchDesigner so the mapping is visible in the app.
2. Put **IN** and **OUT** cues on the loop you want, with IN on a real downbeat (Link's Grid Check helps), and pulse **Sync** on Link.
3. In `ctrl`, add **Lanes** (`Prefix key_myscene_`, fill `defaults`) and a **Musical Clock**, plus **Audio** if you want the sound itself.
4. Map the channels onto your scene. Read them through the `ctrl` Null, never straight from Link.
5. Animate only from these channels, `me.time.frame` or `me.time.seconds`, never `absTime`, so a render reproduces the preview exactly.
6. Add a **Recorder**, set Source TOP to `render_out` and pulse **Record**.

---

## 5. The timestamped stream

```mermaid
sequenceDiagram
    participant S as StruKture
    participant L as Link
    participant R as Recorder (baked)
    loop every bundle (60 Hz)
        S->>L: /strukture/time t beat bar playing tick heard + every live route
        Note over L: clock = heard (smoothed over 30 bundles)<br/>live out2 = the routes (the clock channels removed)
        L-->>R: values + the same bundle's t
        Note over R: each value stamped at t, the song time it describes
    end
```

- `t` is the song time a bundle's values describe. `heard` is what you hear, about 48 ms behind `t`.
- With the stream on, the clock follows what you hear, and baked renders need no timing correction. Day 7's timing check came out at 0.0 ms.
- Without timestamps, Link falls back to polling the transport. The baked mode then calibrates itself on a `phase:bar` or `phase:beat` route.

---

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| Link Status: "no StruKture gateway answered" | Start StruKture: Link finds it through `%APPDATA%/StruKture/mcp.json`. |
| Lanes are all defaults | Check the Lane Prefix (`key_` + your lane's name), and pulse Sync on Link after editing lanes. |
| Range Source says `loop` or `song` | Link found no cues matching IN/OUT Cue Pattern. Add the cues or fix the pattern, then Sync. |
| Grid Check beyond ±0.25 | StruKture's beat grid sits off the kicks. Move the IN cue onto the first real kick (look at ANALYSIS › LOW), then Sync. |
| No live values | The transport must be playing. Check the TouchDesigner destination (127.0.0.1:9000, on) and Live Channel Filter. If another OSC In owns port 9000, set Live Source = `chop` and point Live CHOP at it. |
| An OSC In warns "Strip Prefix Segments is longer…" | Harmless: `/strukture/time` has only two address levels. |
| Audio is silent | Audio File must show a file: pulse Sync on Link (it needs StruKture's `audioPath`). The node only plays while Link's `playing` is 1. |
| Recorder self-check FAIL `silent` | The song's audio file wasn't found (see Audio File) or was muted. |
| A second Link has no `op.StruKture` | By design: one Link per project. Delete the extra one, or point the other nodes' `Link` parameter at it. |

---

## 7. For maintainers

- **Source of truth:** the `.tox` files plus their Python (`*.py`, `stk_core.py`). The TAB menu places nodes from the `.tox` files, not from a project's masters.
- **Saving a master back to its `.tox`:**
  - Link and Recorder: `op('struks/release').module.SavePortable(master)`. It resets project-specific settings (cue names, OSC source, Source TOP) and clears synced song data.
  - The other nodes: `comp.save('kit/<name>/<name>.tox')`.
- **TAB-menu metadata:** `kit/manifest.json` (labels, groups, summaries, what survives an update) and `kit/tdfam/struks_config.json` (groups, and the `.tox` files that aren't nodes).
- **Tests:** `pytest tests/test_stk_core.py tests/test_struks_family.py` (the evaluator and core logic, and that the manifest, config and `.tox` files stay in step).
- **Credits:** the TAB-menu family is built with [TDFam](https://github.com/dotsimulate/TDFam), an open-source TouchDesigner operator-family framework by Lyell Hintz / dotsimulate and Dan Molnar / function.str (Apache-2.0: `kit/tdfam/LICENSE`, `NOTICE`).
