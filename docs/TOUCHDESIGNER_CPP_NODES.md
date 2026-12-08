# TouchDesigner C++ Nodes - StruKture Implementation Reference

This is the durable reference for building StruKture-native TouchDesigner C++
nodes. Use it before adding any new Custom OP, TDFam wrapper, or app-to-TD
runtime bridge.

## Direction

StruKture should use C++ Custom Operators for the internal runtime bridge
between the StruKture app and TouchDesigner. OSC remains useful for sending to
external systems, but it should not be the primary lane-conversion path between
our own app and our own TD engine.

The target architecture is:

```text
StruKture desktop app
  - owns project editing, audio analysis, native file access
  - publishes runtime snapshots over local C++ IPC
        |
        | local named pipe / Unix socket, no OSC
        v
TouchDesigner Custom OPs
  - detect the app and validate protocol/schema versions
  - convert project lanes/notes/curves into stable CHOP/DAT/TOP outputs
        |
        v
TDFam .tox wrappers
  - provide friendly TAB-menu operators and TD-native UX
        |
        v
TD_NLE / show network
  - consumes channels/tables as runtime truth
```

Core rule: UI owns authoring intent; native nodes own runtime truth.

## Existing Local Context

Read these before implementation:

| File | What matters |
|---|---|
| `project_td_nle_master.md` | DAT-table-first TD_NLE model, Engine COMP shell contract, notes/automation lanes, EssentiaTD C++ CHOP precedent. |
| `StruKture/docs/CPP_BRIDGE.md` | Existing native timecode bridge direction and `TimecodeRoutingCHOP` contract. |
| `StruKture/docs/OSC.md` | OSC is a JUCE-owned external transport, not the preferred internal StruKture-to-TD lane bus. |
| `StruKture/docs/UI_TD_CONTRACT.md` | The web-UI COMP's HTTP channel bridge and override rule. Useful compatibility edge, not the long-term core. |
| `StruKture/docs/NOTE_SEQUENCE.md` | Music-first note lane model: beats, lanes, velocity, phase. |
| `StruKture/cpp/StruKtureCustomOps/README.md` | Current Custom OP package and first `StruKtureSyncCHOP`. |
| `StruKture/touchdesigner/StruKture_TDFam/README.md` | TDFam owns public operator UX; C++ owns protected runtime logic. |

The first working pattern is `StruKtureSyncCHOP`:

- C++ CHOP Custom OP.
- Optional input CHOP.
- Parameter fallback when input channels are absent.
- Stable one-sample output channels.
- Info CHOP/DAT diagnostics.
- Optional Rust core through `strukture-ffi`.

Future nodes should follow this shape unless there is a concrete reason not to.

## TouchDesigner C++ OP Pattern

TouchDesigner Custom OPs are compiled plugins that behave like native TD
operators and appear in the OP Create menu. The same C++ plugin code can also be
loaded through a CPlusPlus CHOP/TOP/DAT/SOP during development.

Every CHOP node should:

1. Derive from `TD::CHOP_CPlusPlusBase`.
2. Export `FillCHOPPluginInfo`, `CreateCHOPInstance`, and
   `DestroyCHOPInstance`.
3. Set API version, `opType`, `opLabel`, author, help URL, and input counts in
   `FillCHOPPluginInfo`.
4. Implement `getGeneralInfo`, `getOutputInfo`, `getChannelName`, and
   `execute`.
5. Use `setupParameters` for all Custom Parameters.
6. Use `pulsePressed` only for explicit user pulses such as reset/reconnect.
7. Use Info CHOP/DAT for version, connection state, schema state, cook count,
   and last error.

Development load path:

```text
CPlusPlus CHOP -> Plugin Path -> built dll/plugin -> iterate quickly
```

Shipping load path:

```text
TouchDesigner plugin folder or project-local Plugins folder
  -> Custom OP appears in TAB menu
  -> TDFam wrapper exposes the public StruKture operator
```

Windows plugins are `.dll`; macOS plugins are `.plugin` bundles. Prefer a
project-local `Plugins` folder beside the `.toe` for StruKture deliverables so
the runtime travels with the project.

## Node Families

Build one operator at a time. Do not ship a broad family before the first node is
boringly stable in TD.

| Node | Family | Status | Runtime responsibility |
|---|---|---:|---|
| `StruKtureSyncCHOP` | CHOP | exists | BPM, playback rate, beat/bar/phrase phase, pulse channels. |
| `StruKtureLaneCHOP` | CHOP | next | Convert app project notes/lanes into TD-ready lane channels. |
| `StruKtureEventDAT` | DAT | later | Emit active event rows with string IDs, tags, targets, labels, colors. |
| `StruKtureCurveCHOP` | CHOP | later | Evaluate preset/Bezier curves and output sampled response channels. |
| `StruKtureMapperCHOP` | CHOP | later | Convert lanes/events into normalized mapper sources for TD parameters. |
| `StruKtureProjectorTOP` | TOP | later | Protected projector/runtime visual processing if TOP-side logic becomes valuable. |

CHOP first, DAT second. Most lane conversion is numeric and belongs in CHOPs.
Use DATs only when string metadata matters.

## Lane Conversion Contract

The StruKture project schema already defines:

- `music.bpm`
- `music.timeSignatureNum`
- `music.timeSignatureDen`
- `music.ppq`
- `music.lengthBeats`
- `notes[].id`
- `notes[].startBeat`
- `notes[].durationBeats`
- `notes[].lane`
- `notes[].velocity`
- optional `notes[].label`
- optional `notes[].color`
- optional `notes[].tag`

`StruKtureLaneCHOP` should consume a runtime snapshot from the app and output a
fixed, predictable channel set. Do not encode strings in CHOP channels.

Proposed CHOP output for `N` lanes:

```text
lane_count
active_note_count
transport_seconds
transport_beat
transport_bar
transport_phrase

lane0_active
lane0_gate
lane0_pulse
lane0_velocity
lane0_phase01
lane0_curve01
lane0_note_index
lane0_age_beats
lane0_remaining_beats

lane1_active
...
```

Definitions:

| Channel | Meaning |
|---|---|
| `laneN_active` | `1` while at least one note is active on the lane. |
| `laneN_gate` | Smoothed or raw gate, depending on mode. Starts as raw 0/1. |
| `laneN_pulse` | One-cook pulse when a new note starts on that lane. |
| `laneN_velocity` | Max or selected active note velocity, 0-1. |
| `laneN_phase01` | Progress through the selected active note, 0-1. |
| `laneN_curve01` | `phase01` after current curve evaluation. |
| `laneN_note_index` | Numeric index into the current Event DAT metadata table; `-1` if none. |
| `laneN_age_beats` | Beats since selected active note start. |
| `laneN_remaining_beats` | Beats until selected active note end. |

Selection rule for multiple active notes on one lane:

1. Prefer the most recent note whose `startBeat <= currentBeat`.
2. If ties exist, prefer highest `velocity`.
3. Expose total active count in Event DAT so advanced users can branch.

String metadata belongs in `StruKtureEventDAT`:

```text
index | id | lane | tag | label | color | startBeat | durationBeats | velocity | phase01 | active
```

The CHOP `laneN_note_index` points into this DAT.

## App Detection and IPC

The TD node must automatically detect whether the StruKture desktop runtime is
available. This should be a C++ local IPC handshake, not OSC.

Preferred transport:

| Platform | IPC endpoint |
|---|---|
| Windows | Named pipe, e.g. `\\.\pipe\StruKtureRuntime.v1` |
| macOS/Linux | Unix domain socket, e.g. `/tmp/strukture-runtime-v1.sock` |

Fallback transport:

- Manual parameters.
- Optional input CHOP.
- The HTTP web-UI bridge where legacy TD patches still depend on it.
- OSC only for external apps or explicit compatibility mode.

Handshake:

```json
{
  "protocol": "strukture.runtime",
  "protocolVersion": 1,
  "appVersion": "0.1.0",
  "schemaVersion": "strukture.project.v1",
  "projectId": "uuid-or-empty",
  "projectName": "set-name",
  "fps": 30,
  "maxLanes": 16
}
```

Runtime snapshot:

```json
{
  "seq": 1024,
  "timeSeconds": 12.5,
  "beat": 25.0,
  "bpm": 120,
  "playing": true,
  "notes": [
    {
      "index": 0,
      "id": "note_1",
      "lane": 2,
      "startBeat": 24,
      "durationBeats": 1,
      "velocity": 0.9,
      "tag": "default",
      "label": "Hit",
      "color": "#5b9bd5"
    }
  ],
  "curve": {
    "mode": "preset",
    "presetIndex": 5,
    "c0x": 0.25,
    "c0y": 0.08,
    "c1x": 0.75,
    "c1y": 0.92
  }
}
```

This JSON shape is fine for v1. If profiling shows JSON parse cost matters,
replace snapshots with a binary frame later without changing the TD output
contract.

Detection channels every runtime node should expose:

```text
strukture_app_present
strukture_app_connected
strukture_protocol_ok
strukture_schema_ok
strukture_last_seq
strukture_last_error
```

If `strukture_app_connected=0`, the node must continue cooking from parameter or
input fallback. No red node just because the app is absent.

## Threading Rules

Never block TouchDesigner cooking on IPC, file I/O, model parsing, or network
work.

Use this pattern:

```text
background IPC thread
  -> connects/reconnects to StruKture app
  -> reads snapshots
  -> validates protocol/schema
  -> writes latest immutable RuntimeSnapshot into an atomic/shared buffer

TD execute()
  -> copies latest RuntimeSnapshot quickly
  -> computes CHOP/DAT output
  -> never waits on IPC
```

Practical rules:

- No socket reads in `execute`.
- No per-cook heap churn for channel names or large vectors.
- Keep channel names stable across cooks.
- Use short locks only for snapshot swap if a lock-free pointer swap is not
  worth the complexity.
- Background threads never hold TD-provided input/output pointers.
- Store diagnostics in atomics or the latest snapshot, then expose them through
  Info CHOP/DAT.

## Parameter Rules

Parameter names must be stable because TDFam manifests retain and remap them.

For each node, include:

| Parameter | Type | Purpose |
|---|---|---|
| `Useapp` | Toggle | Connect to StruKture desktop runtime when available. |
| `Useinput` | Toggle | Accept optional input CHOP fallback. |
| `Maxlanes` | Int | Fixed lane count for output channel allocation. |
| `Fallbackbpm` | Float | Used when app/input does not provide BPM. |
| `Lockmode` | Menu | `manual`, `input`, `app`, `hybrid`. |
| `Reconnectpulse` | Pulse | Drops IPC connection and retries. |
| `Resetpulse` | Pulse | Clears pulses and local sequence state. |

Menu internals should be lowercase ASCII strings. Labels can be friendly.

## TDFam Wrapper Rules

TDFam wrappers are the public UX. They should hide the raw plugin mess without
hiding diagnostics.

Each wrapper should include:

```text
in1_optional
  -> raw StruKture C++ Custom OP
  -> null_out

raw Custom OP
  -> info CHOP/DAT views
```

Wrapper requirements:

- Friendly parameter pages.
- Help button or doc link to this file and the node-specific recipe.
- `null_out` as the public output.
- Optional debug panel that shows app detection, protocol version, schema
  version, last sequence, and last error.
- No Python DAT as the source of runtime truth.

The wrapper can use TD Python for UI glue, but the runtime conversion must live
inside the C++ node.

## Build and Packaging

Windows first:

```powershell
cmake -S StruKture/cpp/StruKtureCustomOps -B StruKture/cpp/StruKtureCustomOps/build -G "Visual Studio 17 2022" -A x64 -DTD_CHOP_SDK_PATH="C:/Program Files/Derivative/TouchDesigner/Samples/CPlusPlus/CHOP"
cmake --build StruKture/cpp/StruKtureCustomOps/build --config Release --target StruKtureSyncCHOP
```

If Rust is unavailable during early C++ work:

```powershell
cmake -S StruKture/cpp/StruKtureCustomOps -B StruKture/cpp/StruKtureCustomOps/build -G "Visual Studio 17 2022" -A x64 -DSTRUKTURE_USE_RUST_CORE=OFF -DTD_CHOP_SDK_PATH="C:/Program Files/Derivative/TouchDesigner/Samples/CPlusPlus/CHOP"
```

Every new node should add:

- C++ source/header in `StruKture/cpp/StruKtureCustomOps/<NodeName>/`.
- Shared helpers in `include/` only when at least two nodes need them.
- CMake target.
- Unit tests for pure conversion logic outside TD.
- TDFam manifest.
- `.tox` recipe Markdown.
- Install notes and validation checklist.

## Verification Checklist

Before calling a C++ node ready:

- Builds on Windows Release.
- Builds with `STRUKTURE_USE_RUST_CORE=OFF` unless Rust is explicitly required.
- Pure C++ lane/time conversion tests pass.
- Plugin loads in a CPlusPlus CHOP during development.
- Custom OP appears in the TAB menu when installed.
- TDFam wrapper appears under the StruKture family.
- Node cooks when app is absent.
- Node detects app when app is launched after TD.
- Node reconnects when app restarts.
- Channel names do not change between connected/disconnected states.
- Missing or incompatible schema reports diagnostics, not a crash.
- Info CHOP/DAT includes package, operator, version, protocol, schema, state,
  and last error.
- No blocking IPC in `execute`.
- No console spam in performance mode.

## Migration from OSC/HTTP

Keep three lanes of compatibility distinct:

| Path | Keep? | Purpose |
|---|---:|---|
| C++ Custom OP IPC | yes | Primary StruKture app to TD internal runtime bridge. |
| Web-UI HTTP channels | yes, compatibility | Existing UI embed and older tox workflows. |
| OSC | yes, external | Resolume, Notch, Unreal, lighting consoles, external TD projects. |

Do not remove OSC. Just stop using it for our own lane conversion when both apps
can speak the native protocol.

Migration order:

1. Ship `StruKtureSyncCHOP` + TDFam wrapper.
2. Add app detection diagnostics to the wrapper.
3. Build `StruKtureLaneCHOP` from static JSON snapshots and unit tests.
4. Add local IPC reader thread to `StruKtureLaneCHOP`.
5. Add matching IPC publisher to the JUCE app.
6. Route TD_NLE lanes from `StruKtureLaneCHOP` outputs.
7. Keep OSC mapper available only for outbound external destinations.

## References

- TouchDesigner C++ plugin overview: https://docs.derivative.ca/Write_a_CPlusPlus_Plugin
- TouchDesigner CPlusPlus CHOP notes: https://docs.derivative.ca/Write_a_CPlusPlus_CHOP
- TouchDesigner Custom Operators and plugin folders: https://docs.derivative.ca/Custom_Operators
- TouchDesigner Custom Operator Samples: https://github.com/TouchDesigner/CustomOperatorSamples
