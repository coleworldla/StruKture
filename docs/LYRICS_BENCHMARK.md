# Local lyric benchmark

`scripts/benchmark_lyrics.py` runs the production lyric worker on local vocal stems, forces the energy and speech-detection passes, and compares the current merge with the previous global word-count merge policy. It uses installed models only. Source audio, models, library records, and projects remain read-only.

Create a local manifest in `tmp/lyrics-benchmark/manifest.json`:

```json
{
  "options": {"language": "en", "beamSize": 5},
  "tracks": [
    {
      "id": "song-one",
      "path": "C:/local/stems/song-one/vocals.wav",
      "references": [
        {"start": 12.0, "end": 18.0, "text": "Words checked by listening", "verified": true}
      ]
    }
  ]
}
```

`references` is optional. Add `verified: true` only after a person has checked the actual sung words against the audio. Unverified references are ignored when scoring. Paths may be absolute or relative to the manifest. Reference times are seconds on the original stem; words are assigned to half-open excerpt ranges by their timestamp midpoint. Verified excerpts must not overlap. Scores ignore case and punctuation, preserve apostrophes inside words, and split hyphenated words.

Run with the managed environment and a local CTranslate2 model directory:

```powershell
& "$env:LOCALAPPDATA\StruKture\stem-engine\Scripts\python.exe" scripts\benchmark_lyrics.py --manifest tmp\lyrics-benchmark\manifest.json --model-path "$env:LOCALAPPDATA\StruKture\stem-engine\models\faster-whisper-large-v3" --device cuda --output tmp\lyrics-benchmark\output
```

On the GPU the worker lets the model listen several times and puts every word to the vote [0.66.0]. Add a second installed model to the vote with `--second-model-path`, as the app does by itself when there is one:

```powershell
& "$env:LOCALAPPDATA\StruKture\stem-engine\Scripts\python.exe" scripts\benchmark_lyrics.py --manifest tmp\lyrics-benchmark\manifest.json --model-path "$env:LOCALAPPDATA\StruKture\stem-engine\models\faster-whisper-large-v3" --second-model-path "$env:LOCALAPPDATA\StruKture\stem-engine\models\faster-whisper-large-v2" --device cuda --output tmp\lyrics-benchmark\output
```

The report scores each listener on its own (`energy`, `vad`, `pieces1` … `large-v2 pieces3`) next to `currentMerge`, the vote.

An explicit `--output` subdirectory inside this checkout's ignored `tmp/` or `dist/` is required. CPU is the default device; use `--device cuda` for the GPU. On the CPU each track runs both passes, except when the worker detects no vocals or cannot decode the energy view. Optional hints produce the worker's additional hinted pass.

The report includes word counts, differing spans between passes, and the changes caused by merging. Word counts and agreement **do not measure accuracy**. Word error rate appears only when verified references are present; lower is better, and insertions can make it exceed 100%. The old-policy comparison uses current filtering and normalization in both variants to isolate the merge change.

Raw model responses are cached using the source and model hashes, decoded input, device, engine version, and decoding options. Rerun after changing merge logic with the same arguments plus `--cache-only` to prohibit inference. Replay still decodes the local audio and verifies source/model hashes, so the managed dependencies and original files must remain available. Changed decoding options correctly require new raw passes.

`output/report.json` contains the latest report. `output/runs/<run>/` preserves each run's reports, normalized variants, restored raw passes, and ordinary helper-job artifacts. `output/cache/` holds reusable model responses. These local artifacts may contain recognized lyrics and absolute local paths; keep them out of source control. No benchmark output is automatically promoted into the app.
