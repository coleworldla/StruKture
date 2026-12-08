# C++ Bridge — StruKture Timecode CHOP

Native TouchDesigner Custom CHOP that owns runtime timecode for the NLE. The HTML editor still edits engine configuration, but the **runtime truth** (the numbers that stream to your lighting/video/MIDI outputs) lives in this plugin.

For the broader Custom OP pattern, lane-conversion roadmap, and app auto-detection contract, read [TOUCHDESIGNER_CPP_NODES.md](TOUCHDESIGNER_CPP_NODES.md) first.

## Why this exists

- **TouchDesigner already has the wire I/O** — MIDI In/Out CHOP, OSC In/Out, Art-Net DAT/CHOP, Audio Device In (for LTC decode). Those don't need to be reinvented in C++.
- **What TD lacks**: SMPTE drop-frame math, multi-engine routing, and proprietary DJ protocols (Pro DJ Link, StageLinQ). The plugin fills exactly that gap.
- **Why C++ and not Python**: streaming protocol decoders need their own threads. Python inside TD cannot touch operators from worker threads. Native C++ threads + a lock-free snapshot buffer is the safe path.

## Architecture

```
HTML UI                   TD network                 Native plugin
─────────                 ──────────                 ─────────────
strukture-app.html  ──params──> engine config       ──>   TimecodeRoutingCHOP
    (editor)              (CHOP params or           ├─ 8 EngineState slots
                           Table DAT mirror)        ├─ SmpteEngine (drop-frame math)
                                                    ├─ ProDJLinkAdapter (v0.3)
                                                    └─ StageLinQAdapter (v0.3)
                                                         │
                                                         ▼
strukture-app.html  <──channels── tc{N}_seconds,
    (deck views,            tc{N}_frames,
     performance)           tc{N}_bpm,
                            tc{N}_effective_bpm,
                            tc{N}_bpm_multiplier,
                            tc{N}_beat_phase01,
                            tc{N}_bar_phase01,
                            tc{N}_beat_in_bar,
                            tc{N}_pitch_pct,
                            tc{N}_player,
                            tc{N}_on_air,
                            tc{N}_master,
                            tc{N}_reverse,
                            tc{N}_locked,
                            active_engine_count
```

The HTML UI's `ProjectModel.timecodeEngines[]` (the existing array) becomes the *configuration source of truth*. The plugin reads that via CHOP parameters, runs the actual clocks natively, and emits per-engine channels that the UI pulls back on the next frame.

## Source layout

```
StruKture/cpp/
├── CMakeLists.txt              # Build definitions (default build path)
├── src/
│   ├── SmpteEngine.h           # SMPTE 12M math — mirror port of the JS
│   ├── SmpteEngine.cpp
│   ├── SourceSnapshot.h        # host-agnostic per-source runtime snapshot
│   ├── EngineState.h           # per-engine Config + Runtime structs
│   ├── TimecodeRoutingCHOP.h   # Custom CHOP class
│   ├── TimecodeRoutingCHOP.cpp
│   ├── MtcAdapter.{h,cpp}      # v0.2 bridge-fed adapter shell
│   ├── LtcAdapter.{h,cpp}      # v0.2 bridge-fed adapter shell
│   ├── ArtnetAdapter.{h,cpp}   # v0.2 native UDP Art-Net timecode listener
│   ├── ProDJLinkAdapter.{h,cpp}  # v0.3 stub
│   └── StageLinQAdapter.{h,cpp}  # v0.3 stub
├── tests/
│   └── test_smpte.cpp          # 175 SMPTE parity assertions vs textbook values
└── build/                      # CMake / manual build output
    └── StruKtureTimecode.dylib
```

## Build

### macOS (verified working)

Dependencies: Xcode Command Line Tools (clang 14+), optionally CMake 3.16+.

**CMake path:**
```bash
cd StruKture/cpp/build
cmake .. -DCMAKE_BUILD_TYPE=Release
cmake --build . --target StruKtureTimecode
cmake --build . --target test_smpte && ./test_smpte
```

The CMake file auto-detects TouchDesigner at `/Applications/TouchDesigner.app`. Override with `-DTD_SDK_PATH=/path/to/TouchDesigner.app/Contents/Resources/tfs/Samples/CPlusPlus/CHOP` if you have a non-default install.

**Manual path (no CMake):**
```bash
cd StruKture/cpp
TD_SDK="/Applications/TouchDesigner.app/Contents/Resources/tfs/Samples/CPlusPlus/CHOP"
c++ -std=c++17 -O2 -fPIC \
    -Wall -Wextra -Wno-unused-parameter -Wno-unused-private-field -Wno-invalid-offsetof \
    -I src -I "$TD_SDK" -dynamiclib \
    src/SmpteEngine.cpp src/TimecodeRoutingCHOP.cpp \
    src/ProDJLinkAdapter.cpp src/StageLinQAdapter.cpp \
    -o build/StruKtureTimecode.dylib
```

### Windows (untested; expected to work via CMake)

```bat
cd StruKture\cpp\build
cmake .. -DCMAKE_BUILD_TYPE=Release -DTD_SDK_PATH="C:/Program Files/Derivative/TouchDesigner/Samples/CPlusPlus/CHOP"
cmake --build . --config Release --target StruKtureTimecode
```

Output is `StruKtureTimecode.dll`.

### Run the SMPTE parity tests

```bash
# After either build path:
./build/test_smpte
# Expected tail: "175 passed, 0 failed"
```

Every assertion in the test suite verifies C++ output matches what [UI/strukture-app.html](../UI/strukture-app.html)'s `secToTC` produces for the same `(seconds, rate)` pair, including:

- **29.97 DF resync**: `secToTC(3600, 29.97DF) == "01:00:00;00"` (drop-frame compensates back to wall-clock at 1 hour).
- **29.97 NDF drift**: `secToTC(3600, 29.97) == "00:59:56:12"` (NDF drifts ~3.6 sec after 1 hour).
- **23.976 / 24 / 25 / 30** integer-rate landmarks.
- Round-trip `secToTC → tcToSec` within one frame for 15 sample times × 6 rates = 90 cases.
- Round-trip `framesToSec → secToFrames` (known to be off by one at exact frame boundaries due to IEEE 754 rounding — JS has the same behavior, so parity is preserved).

If any of these fail the C++ has drifted from the JS — fix both or neither.

## Install

### macOS

Copy `build/StruKtureTimecode.dylib` into any directory TD scans for plugins:

| Location | Scope |
|---|---|
| `~/Library/Application Support/Derivative/TouchDesigner099/Plugins/` | Per-user |
| `<project>.toe` directory + `Plugins/` | Per-project (recommended for this repo) |
| TD's built-in plugin folder | Per-install |

Recommended for this project: create `StruKture/project_files/Plugins/` and drop the dylib there so it travels with the `.toe` file.

### Windows

Same layout but `StruKtureTimecode.dll`, under `%USERPROFILE%\Documents\Derivative\Plugins\` or the project's `Plugins/` folder.

### Verify TD sees it

1. Restart TouchDesigner.
2. Tab → type "StruKture Timecode". It should appear under CHOP operators (category name comes from `opLabel` in `FillCHOPPluginInfo`).
3. Drop it into a network — the operator should instantiate without the red "plugin failed to load" banner.
4. Right-click → `View Plugin Info`. Entry points `FillCHOPPluginInfo`, `CreateCHOPInstance`, `DestroyCHOPInstance` should all resolve.

## Output channels

The CHOP emits `14 × 8 + 1 = 113` channels every cook. Channel names follow a stable convention so a CHOP Select can pick them by pattern.

| Channel | Range | Meaning |
|---|---|---|
| `tc0_seconds` … `tc7_seconds` | ≥ 0 | Current time in seconds, **offset-adjusted** |
| `tc0_frames` … `tc7_frames` | ≥ 0 | Current frame index at the engine's SMPTE rate |
| `tc0_bpm` … `tc7_bpm` | ≥ 0 | Source BPM before any multiplier |
| `tc0_effective_bpm` … `tc7_effective_bpm` | ≥ 0 | BPM after the engine multiplier is applied |
| `tc0_bpm_multiplier` … `tc7_bpm_multiplier` | 0.25..4 | Tempo multiplier used for beat phase and downstream forwarding |
| `tc0_beat_phase01` … `tc7_beat_phase01` | 0..1 | Position within current beat at the engine's generator BPM |
| `tc0_bar_phase01` … `tc7_bar_phase01` | 0..1 | Position within current 4-beat bar |
| `tc0_beat_in_bar` … `tc7_beat_in_bar` | 1..16 | Integer beat slot within the bar |
| `tc0_pitch_pct` … `tc7_pitch_pct` | typically -100..100 | Deck/source pitch percentage |
| `tc0_player` … `tc7_player` | 1..8 | Deck/player assignment |
| `tc0_on_air` … `tc7_on_air` | 0 / 1 | Mixer on-air state |
| `tc0_master` … `tc7_master` | 0 / 1 | Master tempo/deck state |
| `tc0_reverse` … `tc7_reverse` | 0 / 1 | Reverse-play state |
| `tc0_locked` … `tc7_locked` | 0 / 1 | 1 = source is reporting valid signal |
| `active_engine_count` | 0..8 | Number of engines with Enable = 1 |

**TC strings** (e.g. `01:23:45;12`) are exposed via the CHOP's Info DAT — right-click the node → `Info` to see a table with `engine / enabled / source / rate / seconds / timecode / bpm / effective_bpm / player / on_air / master` rows.

## Parameter reference

Each engine gets its own parameter page `Engine 1` … `Engine 8`. Per-engine parameters (replace `N` with 1..8):

| Parameter | Internal name | Type | Default | Purpose |
|---|---|---|---|---|
| Enable | `EngineNenable` | Toggle | 0 | Whether the engine runs and emits valid data |
| Source | `EngineNsource` | Menu | `generator` | Where runtime time comes from (see table below) |
| SMPTE Rate | `EngineNrate` | Menu | `30` | Frame-rate to use when computing frames/TC |
| Offset (sec) | `EngineNoffset` | Float | 0.0 | Added to the raw source time before output |
| Generator BPM | `EngineNbpm` | Float | 120.0 | Drives beat/bar phase outputs |
| BPM Multiplier | `EngineNbpmmult` | Float | 1.0 | Multiplies BPM before beat/bar phase + tempo forwarding |
| Player | `EngineNplayer` | Int | `N` | Deck/player assignment exposed in runtime channels |
| On Air | `EngineNonair` | Toggle | 0 | Fallback on-air state if no external snapshot is present |
| Master | `EngineNmaster` | Toggle | 1 on Engine 1 | Fallback master flag if no external snapshot is present |
| Reverse | `EngineNreverse` | Toggle | 0 | Fallback reverse-play flag if no external snapshot is present |
| Reset | `EngineNreset` | Pulse | — | Zeroes this engine's running clock |

### Source menu

| Menu item | Value | v0.1 behavior |
|---|---|---|
| Off | 0 | Engine outputs zeros, `locked=0` |
| Generator | 1 | ✅ Internal clock advanced by TD's frame delta |
| External CHOP | 2 | ✅ Reads time from optional input CHOP (`ext_seconds_N` channel) |
| MTC | 3 | ⏳ v0.2 — currently reports `locked=0` |
| LTC | 4 | ⏳ v0.2 |
| Art-Net | 5 | ⏳ v0.2 |
| Pro DJ Link | 6 | ⏳ v0.3 |
| StageLinQ | 7 | ⏳ v0.3 |

### SMPTE Rate menu

Exactly matches the JS `SMPTE_RATES` registry — values serialize across the UI ↔ plugin boundary without translation.

| Menu item | Rate | Drop-frame | True fps |
|---|---|---|---|
| 23.976 | Rate_23_976 | no | 24000/1001 ≈ 23.976023976 |
| 24 | Rate_24 | no | 24 |
| 25 | Rate_25 | no | 25 |
| 29.97 NDF | Rate_29_97 | no | 30000/1001 ≈ 29.9700299 |
| 29.97 DF | Rate_29_97DF | **yes** | 30000/1001 (wall-clock resync) |
| 30 | Rate_30 | no | 30 |

## Optional input CHOP

The plugin accepts zero or one input CHOP. When connected, it can ingest a richer per-engine snapshot using channels named:

- `ext_seconds_N`
- `ext_bpm_N`
- `ext_pitch_pct_N`
- `ext_beat_in_bar_N`
- `ext_on_air_N`
- `ext_master_N`
- `ext_reverse_N`
- `ext_locked_N`

where `N` is `0..7`.

**Example**: route an MTC decoder or DJ snapshot network into `ext_seconds_0`, `ext_bpm_0`, and `ext_locked_0`, connect it to this plugin, and set Engine 1's source to `External CHOP`, `MTC`, `Pro DJ Link`, or `StageLinQ`. Until every native adapter is complete, this gives the plugin a stable way to consume rich engine snapshots without changing the output contract again later.

For `Generator`, the plugin ignores the external snapshot and self-advances. For the other sources, the external snapshot currently acts as a bridge layer until the native protocol decoders are fully implemented.

## Usage recipes

### 1. Pure generator (no external clocks)

- Create the CHOP via Tab → "StruKture Timecode".
- On `Engine 1` page: `Enable = 1`, `Source = generator`, `Rate = 30`, `Offset = 0`, `BPM = 128`.
- Watch `tc0_seconds` tick up in real time. `tc0_beat_phase01` oscillates at 128 BPM.

### 2. MTC / LTC / DJ snapshot bridge (while native decoders mature)

- Feed `ext_seconds_0`, `ext_locked_0`, and optional tempo/state channels like
  `ext_bpm_0`, `ext_pitch_pct_0`, `ext_on_air_0`, `ext_master_0`.
- Set Engine 1 source to `MTC`, `LTC`, `Pro DJ Link`, or `StageLinQ`.
- The matching native adapter now owns the latest source snapshot, even if the
  actual decoder is still upstream in TD/JUCE for the moment.

### 3. Mirror the HTML UI's project engine config

Expected v0.2 workflow (needs a small TD-side Python helper to sync the model):

1. HTML UI writes `ProjectModel.timecodeEngines[]` as JSON to a CHOP channel.
2. A TD `Script CHOP` receives the JSON, decodes it, and calls `par.Engine1enable = ...`, `par.Engine1rate = ...`, etc., on the plugin.
3. Plugin runs the engines natively.
4. Plugin outputs are fed back to the HTML UI via the web-UI COMP's output block.

This preserves the "UI owns intent, bridge owns truth" split from the planning session.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Plugin doesn't appear in Tab menu | Not in a plugin search path | Copy to `~/Library/Application Support/Derivative/TouchDesigner099/Plugins/` or the project's `Plugins/` folder and restart TD |
| Red "plugin load failed" banner | ABI mismatch — built against a different TD version's headers | Rebuild against *your* TD install's headers (pass `-DTD_SDK_PATH=...` to CMake) |
| All channels 0 | No engines enabled | Turn on `Engine1enable` (or any engine's enable toggle) |
| Generator time doesn't advance | TD network isn't cooking the CHOP | Make sure something downstream is using the output, or set `Cook` to `Always` on the CHOP's Common page |
| External source shows `locked=0` | Input channel not named `ext_seconds_N` | Use a Rename CHOP to produce the exact channel name |
| TC string blank in Info DAT | Engine disabled or `Off` | Enable + pick a real source |

## Roadmap

### v0.2 — external clock protocols

- Native MTC decoder (background thread reading MIDI In via platform MIDI API, not TD's CHOP, for sub-frame jitter).
- Native LTC decoder (Audio Device In + Goertzel-based sync word detection).
- Art-Net timecode input (UDP listener on port 6454, OpCode `OpTimeCode`) is now started in the adapter layer; next pass is exposing source selection and diagnostics more richly in TD/UI.
- `MtcAdapter.{h,cpp}`, `LtcAdapter.{h,cpp}`, and `ArtnetAdapter.{h,cpp}` now exist as first-class source adapters instead of TODO names.

### v0.3 — DJ hardware protocols

- `ProDJLinkAdapter` full implementation. Adapting [prolink-go](https://github.com/EvanPurkhiser/prolink-go) (MIT) is the leanest port target; [crate-digger](https://github.com/Deep-Symmetry/crate-digger) (EPL, Java) provides the authoritative protocol spec.
- `StageLinQAdapter` full implementation. Reference: [go-stagelinq](https://github.com/icedream/go-stagelinq).
- Per-player snapshots exposed through new output channels: `tc{N}_deck_bpm`, `tc{N}_deck_onair`, etc.

### v0.4 — outputs

- Native MTC, LTC, Art-Net timecode **output** adapters — makes this plugin a drop-in replacement for SuperTimecodeConverter's routing matrix.
- Ableton Link participation (the `Link` library is header-only C++).

## References

- [TouchDesigner Custom Operator C++ API](https://docs.derivative.ca/Write_a_CPlusPlus_Plugin)
- TD bundled samples: `/Applications/TouchDesigner.app/Contents/Resources/tfs/Samples/CPlusPlus/CHOP/`
- [SMPTE 12M-1-2008](https://pub.smpte.org/pub/st12-1/st0012-1-2008.pdf) — drop-frame spec
- [SuperTimecodeConverter](https://github.com/fiverecords/SuperTimecodeConverter) — feature parity target
- JS side: `SMPTE_RATES` block in [UI/strukture-app.html](../UI/strukture-app.html) — must stay in lockstep with `SmpteEngine.cpp`
