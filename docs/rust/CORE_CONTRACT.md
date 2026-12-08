# StruKture Rust Core Contract

Rust owns host-agnostic runtime logic only. TouchDesigner Custom OPs, JUCE
WebView hosting, file dialogs, OSC sockets, and native UI integration remain in
C++.

## Stable Host Contracts

- TouchDesigner CHOP channel names remain stable:
  `sync_*`, `time_*`, `beat_*`, `bar_*`, and `phrase_*`.
- HTML/JUCE JSON bridge names remain stable:
  `project_json`, `mappings_json`, `animation_lanes_json`, `animations_json`,
  `timecode_engines_json`, and OSC destination JSON.
- C++ owns all host memory. Rust writes into caller-provided POD buffers and
  never returns heap allocations to C++.

## Rust-Owned Subset

- SMPTE rate conversion and timecode formatting.
- Sync runtime math: BPM, tempo ratio, playback rate, latency-adjusted time,
  beat/bar/phrase phase, and one-frame pulse flags.
- Parameter lane evaluation from animation lane JSON snapshots.

## FFI Surface

- `strukture_context_create`
- `strukture_context_destroy`
- `strukture_context_reset`
- `strukture_update_sync_frame`
- `strukture_format_timecode`
- `strukture_eval_parameter_lanes`
- `strukture_last_error`

The ABI is intentionally C-shaped and versioned by additive extension only.

