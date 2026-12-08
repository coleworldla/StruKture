# StruKture Trained Analysis

StruKture's trained analysis layer is offline-first. The app runtime remains
native and deterministic. The models are trained outside this repository, and
their weights are not part of it: a build without them runs with PulseNet OFF or
a model FILE you choose.

## Runtime Contract

- Feature schema: `strukture.analysis.features.v1`
- Default artifact: native JSON (`analysis_net.native.json`)
- Optional artifact: ONNX (`analysis_net.onnx`) when the app is built with
  `STRUKTURE_ENABLE_ONNX_RUNTIME=ON` and ONNX Runtime is available
- Runtime fallback: native `TempoDetector`, `KeyDetector`, Signal Note compiler,
  and mapper source registry
- Current native build loads `native_json` artifacts directly in C++ and reports
  active/fallback/incompatible status in analysis output
- ONNX model cards may include an optional `native_json` artifact fallback; the
  app will use that fallback if ONNX Runtime is not linked or inference rejects
  the artifact.

## Model Card

The C++ analyzer accepts a configured model card through the analysis option
`modelCardPath`, legacy `trainingModelPath`/`trainedModelPath`/
`analysisModelPath`, or the environment variable `STRUKTURE_ANALYSIS_MODEL_CARD`.
If a folder or artifact path is provided, the analyzer looks for a sibling
`model_card.json`.

Minimum fields:

```json
{
  "modelId": "strukture_analysis_net",
  "modelVersion": "0.1.0",
  "featureSchemaVersion": "strukture.analysis.features.v1",
  "artifactPath": "analysis_net.native.json",
  "artifactFormat": "native_json"
}
```

An ONNX-first card can keep a native JSON fallback for builds that do not bundle
ONNX Runtime:

```json
{
  "modelId": "strukture_analysis_net",
  "modelVersion": "0.3.0",
  "featureSchemaVersion": "strukture.analysis.features.v1",
  "artifactPath": "analysis_net.onnx",
  "artifactFormat": "onnx",
  "optionalArtifacts": [
    {
      "artifactPath": "analysis_net.native.json",
      "artifactFormat": "native_json"
    }
  ]
}
```

## Training Data

V1 data is local:

- synthetic tempo/key/cue fixtures
- imported song analysis snapshots
- manual Signal Note corrections
- generated note edits/deletions
- mapper route choices

No data leaves the machine unless the user explicitly exports it.

## Realtime Readiness

Training validates batch inference against chunked inference. The app now has
native realtime capture plumbing through `NativeRealtimeAudioAnalyzer` and a
Realtime tab, while the feature contract still avoids future-frame dependencies.

## Checks

The native model code is covered by its own tests, run with the rest through
`ctest`: `trained_analysis_model`, `pulsenet_native_model`,
`pulsenet_event_metrics`, `native_audio_analyzer` and
`native_realtime_audio_analyzer`. Tests that need the model weights skip when
they are absent.

- Realtime OSC fanout is testable without a UDP listener through
  `EngineRuntimeOsc::buildOutboundMessages`; `test_engine_runtime_osc` asserts
  the exact BPM, timecode, seconds and lane fanout addresses.
- Realtime loopback is diagnosed and guarded: the native bridge identifies
  BlackHole, Loopback, Soundflower, WASAPI loopback and Stereo Mix, and the UI
  blocks system-audio starts that would otherwise fall back to a hardware
  input. `audit_realtime_loopback --probe-start --out <file>.json --md-out
  <file>.md` writes a local loopback readiness report.
- Native offline analysis emits `analysis.lanes.vocals`, `lane_vocals` and
  generated vocal notes, so vocals can be checked before stems are imported.
- High-sourced Signal Note categories use percentile-adaptive thresholds (the
  lane's own 90th percentile, floored at a `0.05` activity gate, never above the
  fixed threshold), so hat-heavy material makes high/hihat notes while silence
  makes none. Notes that exist only because of the adaptation carry an
  `adaptive_threshold` quality flag.
