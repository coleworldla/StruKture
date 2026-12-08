# StruKtureCustomOps

Compiled TouchDesigner Custom Operators for StruKture protected runtime pieces.

Implementation standard: see [../../docs/TOUCHDESIGNER_CPP_NODES.md](../../docs/TOUCHDESIGNER_CPP_NODES.md) before adding or changing nodes.

This package intentionally starts with one operator:

- `StruKtureSyncCHOP`: receives StruKture sync channels or manual parameters and emits stable BPM, playback-rate, beat, bar, phrase, and one-cook pulse channels.

The broader roadmap still includes `StruKtureProjectorTOP`, `StruKtureEventDAT`, `StruKtureMapperCHOP`, and `StruKtureCurveCHOP`, but those should come after the Sync CHOP and TDFam wrapper are tested in TouchDesigner.

## References

- TDFam: https://github.com/dotsimulate/TDFam
- TouchDesigner CustomOperatorSamples: https://github.com/TouchDesigner/CustomOperatorSamples

## Build

Windows first target:

```powershell
cmake -S . -B build -G "Visual Studio 17 2022" -A x64 -DTD_CHOP_SDK_PATH="C:/Program Files/Derivative/TouchDesigner/Samples/CPlusPlus/CHOP"
cmake --build build --config Release --target StruKtureSyncCHOP
```

macOS local sanity build:

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DTD_CHOP_SDK_PATH="/Applications/TouchDesigner.app/Contents/Resources/tfs/Samples/CPlusPlus/CHOP"
cmake --build build --target StruKtureSyncCHOP
```

If your TouchDesigner install lives somewhere else, point `TD_CHOP_SDK_PATH` at its `Samples/CPlusPlus/CHOP` folder.

## Install

Copy the compiled `StruKtureSyncCHOP.dll` on Windows, or `StruKtureSyncCHOP.plugin` on macOS, into a TouchDesigner plugin search path.

Common options:

- A project-local `Plugins` folder beside the `.toe`.
- The TouchDesigner user plugins folder.
- A custom folder registered in TouchDesigner plugin preferences.

Then restart TouchDesigner or rescan plugins.

## StruKture Input Channels

`StruKtureSyncCHOP` can read these optional input CHOP channels:

- `sync_bpm_current`
- `sync_bpm_original`
- `sync_tempo_ratio`
- `sync_playback_rate`
- `sync_latency_ms`
- `time_seconds`
- `time_normalized`
- `beat_current`
- `beat_in_bar`
- `beat_is_downbeat`
- `bar_current`
- `phrase_current`

Missing channels fall back to parameters, so the operator is usable offline before OSC/WebSocket plumbing exists.

## Output Channels

- `sync_bpm_current`
- `sync_bpm_original`
- `sync_tempo_ratio`
- `sync_playback_rate`
- `sync_latency_ms`
- `sync_locked`
- `time_seconds`
- `time_normalized`
- `beat_current`
- `beat_in_bar`
- `beat_phase`
- `beat_pulse`
- `beat_is_downbeat`
- `bar_current`
- `bar_phase`
- `bar_pulse`
- `phrase_current`
- `phrase_phase`
- `phrase_pulse`

## Minimal Wiring

```text
OSC In CHOP or manual CHOP
  -> StruKtureSyncCHOP
  -> StruKture Mapper wrapper later
  -> projector / lighting / show-control network
```

## Concealment Note

This is not DRM. The goal is to move high-value sync and projector runtime logic out of editable Python DATs and loose CHOP networks into compiled operators while keeping a clean TouchDesigner UX through TDFam wrappers.
