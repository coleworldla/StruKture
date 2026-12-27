# StruKture Beta v2 — JUCE Desktop App

The JUCE app is StruKture’s primary macOS and Windows runtime. It hosts the React UI from [frontend/](../frontend/) (built into `frontend/dist`, bundled as `UI/index.html` beside the app) in a native `WebBrowserComponent`, owns filesystem/audio/network access, and shares SMPTE/lane logic with the Rust and C++ cores.

TouchDesigner remains a downstream Custom OP/OSC target. It is not required to build or run the desktop app.

```text
frontend/dist (React UI)
                 │ promise-based native calls
                 ▼
        JUCE WebBrowserComponent
                 │
    ┌────────────┼───────────────┬──────────────┐
    ▼            ▼               ▼              ▼
 project I/O   audio/models     OSC          timecode
                                routing      MTC / Art-Net
```

## Build

Prerequisites:

- CMake 3.22+
- C++17 toolchain: Xcode/Apple Clang on macOS, Visual Studio Build Tools on Windows
- Git and network access for the first pinned JUCE `FetchContent` configure
- Rust/Cargo for the default shared core

Native JSON models are the Beta v2 runtime contract. ONNX Runtime and LibTorch are optional compile-gated experiments and should remain off for normal release builds.

```bash
cmake -S cpp -B cpp/build-beta-v2 \
  -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_JUCE_APP=ON \
  -DBUILD_TD_PLUGIN=OFF \
  -DSTRUKTURE_ENABLE_TORCH_ANALYZER=OFF \
  -DSTRUKTURE_ENABLE_ONNX_RUNTIME=OFF

cmake --build cpp/build-beta-v2 --target StruKtureApp --config Release -j 8
ctest --test-dir cpp/build-beta-v2 -C Release --output-on-failure
```

### Web MIDI inside WebView2 (Windows)

MIDI learn and the MIDI output route use Web MIDI in the bundled UI. WebView2 has no
permission prompt of its own and JUCE's `WebBrowserComponent` never answers
`ICoreWebView2::PermissionRequested`, so `navigator.requestMIDIAccess()` would be denied
silently. `cpp/juce_app/cmake/PatchJuceWebView2Midi.cmake` runs as the JUCE
`FetchContent` `PATCH_COMMAND` and inserts a handler that allows MIDI for the app's own
`juce://` origin. It is idempotent; on a build tree populated before the patch existed run
it once by hand:

```bash
cmake -P cpp/juce_app/cmake/PatchJuceWebView2Midi.cmake cpp/build-redesign/_deps/juce-src
```

### Windows installer

`scripts/package-windows.ps1` builds the UI (`frontend/dist`), the Release app, layers the
UI bundle over the build output and compiles `installer/windows/StruKture.iss` with Inno
Setup 6 (`winget install JRSoftware.InnoSetup`) into `dist/installer/StruKture-Setup-<version>.exe`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\package-windows.ps1
```

The version comes from `STRUKTURE_APP_VERSION` in `cpp/juce_app/CMakeLists.txt` (override with
`-Version`). The installer is per user, downloads the WebView2 Evergreen bootstrapper when the
runtime is missing, offers Python 3.12 as an optional component, and removes the app's
WebView2 user-data folder on uninstall. Publish the `.exe` as a GitHub release asset.

Packaging needs Node.js with the `frontend/` dependencies installed, CMake, the Windows C++
build tools used by the configured build directory, and Inno Setup 6. Run `npm test` and
`npm run build` in `frontend/` before packaging: the package script invokes Vite directly,
so it does not run the TypeScript check included in `npm run build`.

For an existing build directory, explicitly configure both `STRUKTURE_APP_VERSION` and
`STRUKTURE_APP_BUILD_VERSION` when advancing a release. CMake retains cached values even
after their defaults change in `cpp/juce_app/CMakeLists.txt`; the package script overrides
the app version but does not override the build number. Normal desktop releases keep
`STRUKTURE_ENABLE_TORCH_ANALYZER` and `STRUKTURE_ENABLE_ONNX_RUNTIME` off.

`-SkipBuild` packages the existing Release executable and copies the current `frontend/dist`
over its UI folder. Use it only after separately building the intended native version and
frontend bundle. Check the configure/copy output as well as the installer result: a missing
`frontend/dist/index.html` makes the copy helper retain the existing UI instead of failing.
The native executable is `cpp/build-redesign/juce_app/StruKtureApp_artefacts/Release/StruKture Redesign.exe`;
the installer includes its adjacent `UI`, `Helpers` and `Models` folders.

### Stem engine (real separation)

Real stems come from Demucs (`htdemucs`) running in a private Python environment the app
manages (`%LOCALAPPDATA%\StruKture\stem-engine` on Windows, `~/Library/Application
Support/StruKture/stem-engine` on macOS). `Helpers/install_stem_engine.ps1|.sh` creates the
venv and installs PyTorch, Demucs, torchcodec and numpy — on Windows with an NVIDIA GPU the newest
CUDA PyTorch its card and driver support (`nvidia-smi`), kept only when
`Helpers/strukture_stems_probe.py --gpu-test` separates on the card, else the CPU PyTorch
(GPU STEMS, 0.52.2; `-Device cpu` forces the CPU one). `StemEngine` (cpp/juce_app/src)
runs it and the check (`strukture_stems_probe.py`: imports, then
`{"stems": true, "device": "cuda" | "mps" | "cpu", "gpu", "cuda", "note"}`) on a background thread and exposes
`stemEngineStatus / stemEngineCheck / stemEngineInstall / stemEngineCancel`. The UI passes
`{ backend: "demucs", model: "htdemucs", allowModelDownload: true, pythonPath, device }` to
`startStemSeparation` (`device` = the check's, or `cpu` from Settings › MODELS › Stems run on); the host
passes it as Demucs `-d`, runs a failed GPU separation again on the CPU and records `device` / `gpuFailure` in
the result and the track manifest; results land in the per-song asset folder and are served back through
`native-stem/<jobId>/<stem>` while the job is alive, or re-read from disk later.

**DeFormer** (0.67.0) is an optional second backend in the same environment. `stemEngineInstallDeformer` runs
`Helpers/install_deformer.ps1|.sh`, a wrapper around `strukture_deformer.py --install --home <stem-engine>/deformer`: the
pinned source and the two models from Meta's pages, each model checked by SHA-256, and `deformer.json` written last.
`stemEngineStatus` reads that file and reports `deformerState` (`missing | installing | ready | error`) and
`deformerMessage`. The UI passes `{ backend: "deformer", model: "deformer-m" | "deformer-s", pythonPath, device }`;
the host adds the folder and the script and checks the model against `deformer.json`. It runs on `cuda` only, with no CPU
fallback (a CPU takes hours for one song). `gpu-run.json` stands in DeFormer's folder while the GPU works: one that is older
than the computer's last start means that a run took the computer down, and the script refuses the GPU (exit 8) until
DeFormer is installed again. The script works through a window piece by piece (`in_small_pieces`; Meta's code needs
over 24 GB in one step) and caps PyTorch at 90 % of the graphics memory that is free: past the card's own memory Windows
goes on in the computer's, and the GPU hangs. Too little is exit 9, with a message. The result has `drums`, `bass`,
`vocals`, `other` and one stem (`e_guitar`, `piano`, …) for each part of OTHER that is more than a trace (`FAINT_DB` under
the song's loudest second); `other` is the sum of all nine, and the instrumental is made from the four alone.

`install_stem_engine` also adds the **lyrics engine**: `faster-whisper` plus local models under
`<stem-engine>/models/<name>` (`faster-whisper-base` and `-small` everywhere; `-large-v3` plus the pip
CUDA 12 runtime `nvidia-cublas-cu12` / `nvidia-cudnn-cu12` when an NVIDIA GPU is present, the distilled
`-distil-large-v3` (English, ~6x faster on a CPU) otherwise), each with a tree-hash sidecar
(`<name>.sha256`) computed by `strukture_helper_worker.py`'s `tree_sha256`. `StemEngine::probeLyrics`
runs `Helpers/strukture_lyrics_probe.py` after the Demucs check and reports `lyricsVersion`, `lyricsCuda`
(device count) and `lyricsModels` (`[{name, path, sha256}]`) in `stemEngineStatus`; the LYRICS panel picks
a model (large-v3 only with CUDA, then distil-large-v3, small, base) and calls
`startTimedTranscript(vocalsPath, { pythonPath, modelPath, modelSha256, device, hotwords, segmentation,
noSpeechThreshold, minRegionSec, twoPass, … })`. The job refuses downloads, verifies the source stem and
the model by hash, lowers its own process priority and caps CPU threads at half the cores, and adds the
pip CUDA DLL folders to the worker's DLL search path on Windows. Its record writes go through a temp file +
`os.replace`; on Windows that rename fails with "Access is denied" whenever another process has the target
open (the host polling `status.json`, an antivirus scan), so `write_json_atomic` retries with backoff and
finally writes in place, and heartbeat status writes are best effort (`write_status`) — a heartbeat that
cannot land no longer fails the job.

Transcription of a vocal stem (`segmentation: "energy"`, the default): the worker decodes the stem to
16 kHz, finds the sung regions with an RMS gate (50 ms windows, threshold `max(-45 dBFS, peak - 32 dB)`,
padded 0.35 s, merged across gaps < 1.2 s, regions < 1.2 s dropped, regions > 28 s split at their quietest
point) — Silero speech VAD treats most singing as non-speech and kept a third of a sung verse in testing,
while lone short clips make whisper hallucinate. The regions are concatenated, transcribed with word
timestamps and the guards `condition_on_previous_text=False`, `hallucination_silence_threshold=2`,
`repetition_penalty=1.1`, `no_speech_threshold=0.95`, and mapped back onto the song timeline. A second
pass with faster-whisper's own VAD runs always on CUDA and on the CPU only when the first pass came back
thin (< 0.6 kept words per active second); heavily processed vocals decode better in the VAD's tight
chunks, sustained singing better in the energy regions, and the union of both (the pass with more kept
words is primary, the other adds non-overlapping segments) is kept. A user hint (`hotwords`) never enters
those passes; it runs as a third pass whose segments are only added where the hint-free passes heard
nothing, because prompts made whisper echo titles at 0–5 % confidence. `judge_segment` drops whisper's
fillers ("Thank you for watching", subtitle credits, "The end"), digit runs, caption-style sound
descriptions in capitals, bracketed text, decoding loops (one token ≥ 70 % of ≥ 8), prompt echoes, mean
word confidence < 0.3, and short unsure lines inside windows whisper called silent; the frontend's
`judgeSegment` applies the same rules to older transcripts. The artifact `artifacts/timed-transcript.json`
(`strukture.timed_transcript.v1`) carries rows with `startSec` / `endSec` / `text` / `confidence` plus
`avgLogprob` / `noSpeechProb` / `compressionRatio`, and `segmentation`, `passes`, `vocal`
(`{durationSec, activeSec, keptSec, regions, peakDb}`, also the "no vocals detected" short-circuit that
skips the model when the stem holds < 1 s of voice) and `hint`.

On CUDA the worker listens more often and votes instead of merging two passes [0.66.0]: the energy and VAD
passes (with `repetition_penalty=1.0`), then the sung regions cut into pieces of up to 28, 20 and 14 s and
decoded eight at a time (`BatchedInferencePipeline`, no timestamps, temperature 0). With `secondModelPath` /
`secondModelSha256` (`pickSecondLyricsModel`) another large model does the same without the VAD pass (its energy
pass keeps `repetition_penalty=1.1`); one whose files are gone or changed, or that knows English only in a song
in another language, is left out and named in `skippedPasses`.
`vote_words` lays every listener's words on one timeline and keeps a word that a third of them heard (three
of nine, two of five), spelled as most of them did; words only some of them heard go in by time. Word times come
from large-v2 when it listened (large-v3 starts words about 0.2 s early).
`voted_segments` cuts the words into lines and marks them `agreed`, which both judges and the loop rules leave
alone: a run of repeats that several listeners heard is sung. A line under 0.2 on average is dropped. With fewer
than four listeners there is no vote: the energy and VAD passes are merged and judged as on the CPU. A hinted
reading may change the vote only where it heard a word of the hint. The language is the one with the highest chance
summed over up to eight half minutes (three on the CPU). Only the first pass has to succeed; one that fails (out of memory) is
listed in `skippedPasses`. The CPU keeps the one or two passes described above.

Pasted lyrics are aligned in the frontend
(`engine/lyricsAlign.ts`: Needleman–Wunsch over normalised tokens with fuzzy matches; unmatched words are
interpolated and flagged `x: 1`), keeping the engine's lines in `Lyrics.raw` for re-alignment. The text
match only decides *windows*: `alignSpans` gives every pasted line the time range of its engine twins
(padded 1.5 s; runs of lines without twins share the gap between their anchored neighbours) and the
frontend sends those spans to the worker in `mode: "align"` (`startTimedTranscript(vocalsPath, {mode:
'align', modelPath: <wav2vec2-asr-base-960h dir>, modelSha256, spans: [{text, start, end}]})`). The worker
verifies the aligner by tree hash, decodes the stem to 16 kHz, brings each span to -20 dBFS RMS and runs
wav2vec2 CTC forced alignment (`torchaudio.functional.forced_align` on the fairseq base-960h checkpoint,
`model.pth` + `labels.txt`, rows 1–3 of the 32-way output dropped to torchaudio's 29 labels) and writes
`artifacts/aligned-words.json` (`strukture.aligned_words.v1`: `words[{text, startSec, endSec, confidence,
span}]`). `applyAlignedWords` then takes the aligner's time when its confidence is >= 0.2, the engine
twin's time otherwise, and leaves a word dashed only when neither knows. Calibration on a synthesized
spoken track with exact word onsets: whisper's own word times land 79 % within 200 ms (median 130 ms,
~250 ms early); the aligner lands 100 % within 200 ms (median 50 ms). On sung stems the speech aligner is
confident on roughly two thirds of the words of a clean vocal and a third of a heavily processed one,
hence the hybrid. The installers fetch the aligner (360 MB) after the whisper models; MMS_FA was measured
(a little better on speech, less sure on singing, 3x slower) and not adopted.

From 0.66.0 the frontend sends one span over the whole song (`WHOLE_SONG`; a text over 3900 characters is cut
at its longest rest) with `hold`: per word the second the transcript heard it at, or -1 (`heardTimes`: a pasted
word needs a matching neighbour, and a run of one word must be as long as the engine heard it). The worker's
`held_path` is a CTC path of its own: a word start costs 4 per second beyond 0.3 s from its held time and gains
up to 2.5 on an attack of the voice (`voice_attacks`), so a text that misses sung repeats, or has more of them
than the transcript, no longer drags the lines after it along. Its words come back `held` and are taken as they
are; without `hold`, or when the words do not fit the audio, torchaudio's `forced_align` places them in the whole
span. The path also pays for time between two letters of one word (`STRETCH_COST`): without that a word's last
letter could be found a line later. `sung_emissions` lets the model read only the stretches with a voice in them,
1.5 s around each: in the middle of a long silence it loses the letters. `ctc_emissions` reads long stretches in
overlapping pieces: edge to edge, each 30 s piece came out one frame short and words drifted 20 ms early at every
join. A word's end is held while the voice goes on, for 3 s at most, measured against the singing within 10 s
(`loud_near`). A song over 20 minutes is cut into passages at its longest rests, since the path over all of it
would not fit in memory.

WebView2 permissions: JUCE never answers `PermissionRequested`, and WebView2 has no prompt UI, so
`cmake/PatchJuceWebView2Midi.cmake` (FetchContent `PATCH_COMMAND`) inserts a handler that allows MIDI
and the microphone for the app's own `juce://` origin. The microphone grant is what lets
`getUserMedia` resolve, which unlocks `enumerateDevices()` labels and audio-output ids for Settings ›
AUDIO › Output device (`AudioContext.setSinkId`). A build tree patched by the older MIDI-only script
is upgraded in place by running the script again by hand:
`cmake -P cpp/juce_app/cmake/PatchJuceWebView2Midi.cmake cpp/build-redesign/_deps/juce-src` [0.17.22].

Song-folder caches: `registerDataFile(absolutePath)` registers an `analysis.json` or `spectro.bin` under
the same token route (`{ ok, url, name, size }`) so the UI reads it with `fetch()` + `res.json()` /
`arrayBuffer()`; `registerAudioFile` refuses them (it needs an audio reader), and a megabyte JSON string
through a bridge completion took seconds [0.17.15]. It accepts `.json .bin .struk .jsonl .txt .csv .rpp .mid .midi`
(the last three for the REAPER round trip, read with `fetch()` + `arrayBuffer()` [0.40.0]); any other file is
refused with `Not a data file`.

Project open and audio bytes: `registerAudioFile(absolutePath)` validates the file (exists, JUCE can
read it), registers it under a random token and returns `{ ok, url: "native-file/<token>/<name>",
durationSec, sampleRate, channels, size }`; the resource provider then serves the bytes for that URL
(`WebBridge::serveNativeAudio`, alongside `native-audio/<job>/…` and `native-stem/<job>/<stem>`). The
frontend's `decodePath` fetches that URL and decodes in the WebView (AIFF through `engine/aiff.ts`),
falling back to the old `startAudioAnalysis` job route on hosts without the call — that route ran a
full native analysis per song just to obtain the bytes, which is why a long set list used to take
minutes to open. `loadProject` now decodes only the active song before the workspace shows; every
other song with a fingerprint identity is listed with `loading: true` and decoded afterwards by
`loadRemainingAudio` (active song first, one at a time, cached analysis applied as each arrives, the
project never marked dirty), and `activateSong` on a song still loading brings it forward.

MCP (Settings › MCP): `McpGateway` (`src/McpGateway.{h,cpp}`) is a local TCP server (127.0.0.1, default
port 47410) speaking newline-delimited JSON `{id, token, method, params}` → `{id, result | error}`; `ping`
is answered natively, everything else is forwarded to the WebView as a `strukture_mcp` event and answered
through `mcpRespond(id, result, error)`. Bridge functions `mcpStart(port?)`, `mcpStop()`, `mcpStatus()`
(adds `scriptPath`, `pythonPath`, `discoveryPath`); starting writes the discovery file
`<userApplicationData>/StruKture/mcp.json` (`{port, token, app, version, build}`, plus `bridgePort` only while the
UNREAL BRIDGE listens — never the bridge token [0.41.0]) that `Helpers/strukture_mcp.py` reads. A connection is
kept alive [0.41.0]: any number of requests on one socket, each answered as soon as it is ready and matched by its
`id` (answers to parallel requests may come back out of order), `ping` answered natively with `keepAlive: true`; a
`"client": "<name>"` field (the first one a connection sends) names it in the LOG and in `mcpStatus().clientList`.
Reads are raw `recv` only after readiness, a line is decoded from its bytes (never per chunk), and a line is parsed
only when it is one strict JSON object (RFC 8259) in valid UTF-8 nested at most 64 deep (`net::jsonShapeOk`, which
fails closed: a single-quoted string, an overlong UTF-8 form such as C1 9B — JUCE's decoder reads it as `[` — a
surrogate, a NUL or a raw control character in a string, a trailing comma or anything after the object is refused
before JUCE's parser, which recurses with no limit, ever sees it), and a slow reader's big reply waits in its own
queue instead of blocking the others. What the gateway refuses or gives up on (the 33rd connection, a line over 1 MB,
a line that is not such JSON, a wrong token, an id already waiting, no answer in 300 s) is an event in
`mcpStatus().events` that the page writes to the LOG at once (`onEvent`): the first of a kind at once, the same kind
again within a minute counted, and the count is a line when that minute ends; an error that answers no request has
`"id": null` — the line never reached the interface, nothing ran — and where the gateway closes after one it
half-closes and reads what the client still sends first (a refused 33rd connection for up to 10 s), so no reset takes
the line with it. A socket is closed under its write lock, never while a
reply is being written to it. `strukture_mcp.py` keeps one connection open, probes it before reuse, after a write has
been sent never sends it again (it raises "it may have run"), and reports an id-null error as "refused before it ran".
That script is the MCP server proper for Codex (CLI and IDE extension), Claude Desktop and Claude Code
(stdio, `mcp<2`, installed by the stem-engine installer):
`tools/list` and `tools/call` are passed through to the app's tool registry (`frontend/src/engine/mcp.ts`:
get_project, activate_song, get_song, get_lyrics, get/add/delete_cue, get/add/delete_note,
get/set_keyframes, rename / delete_keyframe_track, get_analysis, get_transport, transport, set_tempo / set_mood (the TEMPO slider, a MOODS fader) [0.41.0], get_routes / set_route / add_route / remove_route, the reuse tools with save_move / save_template, get_settings / set_setting / set_destination / set_transport_app, show, ndi_sources / ndi_connect / ndi_frame, unreal_status / unreal_inspect / unreal_link_lanes / unreal_live / unreal_bake / unreal_open (the UNREAL BRIDGE panel's own store) [0.41.0], log; `dev_state`, `dev_log`, `dev_eval` when
Settings › MCP › developer tools is on) and `--dev` adds `repo_status`, `repo_tests`, `repo_typecheck`,
`repo_build_frontend`, `repo_read`, `repo_search` executed on the checkout given by `--repo` /
`STRUKTURE_REPO` (subprocesses run with stdin from the null device so the MCP pipes are never touched).
`engine/mcpStore.ts` holds the state the settings tab reads; a static import of `engine/mcp` from
`settings/settings.ts` created an init-order cycle that threw at load, so the tab's actions import the
engine module on demand. Project open decodes only the active song (`loadProject`, progress in
`useProject.progress/stage`), `activateSong` decodes a song on demand and `trimDecodedAudio` keeps at most
two decoded songs in memory — a set list of large tracks decoded in the background exhausted the WebView.

### Codex MCP setup

Switch on Settings › MCP › MCP server, then copy either **Codex config.toml** or **Codex CLI** from
that tab. The snippets use the detected Python and bundled helper paths. Codex CLI and its IDE
extension share `~/.codex/config.toml` (`%USERPROFILE%\.codex\config.toml` on Windows; under
`CODEX_HOME` if overridden). Restart the Codex session or IDE extension after adding the server.
The format and command follow the [official Codex MCP documentation](https://developers.openai.com/codex/mcp/).

For example, replacing the paths with the ones shown in Settings:

```toml
[mcp_servers.strukture]
command = "C:\\Users\\you\\AppData\\Local\\StruKture\\stem-engine\\Scripts\\python.exe"
args = ["C:\\Users\\you\\AppData\\Local\\Programs\\StruKture\\Helpers\\strukture_mcp.py"]
```

Or register the same server from a Windows terminal:

```powershell
codex mcp add strukture -- "C:\Users\you\AppData\Local\StruKture\stem-engine\Scripts\python.exe" "C:\Users\you\AppData\Local\Programs\StruKture\Helpers\strukture_mcp.py"
```

For development, the tab provides a `strukture-dev` entry using the same script. Replace the
checkout placeholder with your source tree, keeping TOML backslashes escaped and terminal paths
with spaces quoted:

```toml
[mcp_servers.strukture-dev]
command = "C:\\Users\\you\\AppData\\Local\\StruKture\\stem-engine\\Scripts\\python.exe"
args = ["C:\\Users\\you\\AppData\\Local\\Programs\\StruKture\\Helpers\\strukture_mcp.py", "--dev", "--repo", "C:\\path\\to\\STRUKTURE"]
```

```powershell
codex mcp add strukture-dev -- "C:\Users\you\AppData\Local\StruKture\stem-engine\Scripts\python.exe" "C:\Users\you\AppData\Local\Programs\StruKture\Helpers\strukture_mcp.py" --dev --repo "C:\path\to\STRUKTURE"
```

Use `codex mcp list` to check registration and `/mcp` inside Codex CLI to check the connection.
The `--dev` flag adds repository tools; the separate app developer toggle exposes `dev_state`,
`dev_log` and `dev_eval`. If the app is unavailable, the helper lists `app_status`; start StruKture,
enable MCP, then reconnect or restart the Codex session to refresh its tool catalog. The helper
reads the session token from StruKture's discovery file, so config snippets need no saved token.

Compatibility regression tests use a fake localhost gateway and the official Python MCP client.
To also exercise the real installed Codex client's initialize, tool listing and tool calls without
a model request, run from the repository root (Python needs `mcp<2` and `pytest`, Codex must be on PATH):

```powershell
$env:STRUKTURE_TEST_CODEX = '1'
$env:STRUKTURE_MCP_PYTHON = "$env:LOCALAPPDATA\StruKture\stem-engine\Scripts\python.exe"
python -m pytest scripts/tests/test_strukture_mcp.py -q -s
```

`STRUKTURE_MCP_PYTHON` selects the managed server interpreter; omit it to use the test runner's Python.
The Codex checks verify `codex mcp add` and use `codex app-server` with a temporary `CODEX_HOME`, list `get_project` and
`get_song` plus the six `repo_*` tools in developer mode, and check successful calls, application
errors and a repository read. Verified with Codex CLI 0.153.4 and Python MCP 1.29.1. The stdio
bridge preserves MCP `content` and `isError` for all clients; no Codex-specific handshake or
second entry point is needed. These checks do not launch the JUCE app or the IDE extension UI.

Release artifacts:

| Platform | Artifact |
|---|---|
| macOS | `cpp/build-beta-v2/juce_app/StruKtureApp_artefacts/Release/StruKture Beta v2.app` |
| Windows | `cpp\build-beta-v2\juce_app\StruKtureApp_artefacts\Release\StruKture Beta v2.exe` |

Platform metadata must stay numeric where Apple/Windows require it:

- short version: `0.2.0`
- build: `2`
- user-facing marketing version: `0.2.0-beta.2`
- bundle identifier: `com.strukture.betav2`

The macOS build re-signs the completed bundle ad hoc after copying UI
resources, and CTest verifies the sealed bundle with `codesign --verify
--deep --strict`. This makes local/test artifacts internally valid; it is not
a Developer ID signature or Apple notarization.

## Desktop UI (`frontend/`)

The desktop UI is being rebuilt to the handoff spec in [`frontend/`](../frontend/)
(TypeScript, React, Canvas 2D, Vite) — see [DESKTOP_APP_PLAN.md](DESKTOP_APP_PLAN.md).
Its build output is a relative-path bundle with an `index.html` entry that the
JUCE shell serves through the same resource-provider origin as the legacy UI.

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173 — shell in a normal browser with a mock bridge
npm test             # vitest
npm run build        # → frontend/dist (tsc --noEmit + vite build)
```

Bundling: `cpp/juce_app/cmake/CopyFrontendDist.cmake` runs as a POST_BUILD step
and copies `frontend/dist` into the bundled `UI/` directory, replacing what was
there, whenever `frontend/dist/index.html` exists (without it the build warns and
bundles no UI) (`-DSTRUKTURE_FRONTEND_DIST=` overrides the
location). Build the frontend first, then the app:

```bash
(cd frontend && npm run build)
cmake --build cpp/build-redesign --target StruKtureApp --config Release -j 8
```

To refresh a running dev build without relinking, run the copy step directly:

```bash
cmake -DSTRUKTURE_FRONTEND_DIST="$PWD/frontend/dist" \
      -DSTRUKTURE_UI_OUT="$PWD/cpp/build-redesign/juce_app/StruKtureApp_artefacts/Release/UI" \
      -P cpp/juce_app/cmake/CopyFrontendDist.cmake
```

The page must call `window.__STRUKTURE_DIAG__.ready()` once mounted (the React
entry does) or the native diagnostic overlay replaces it after 2.5 s.

## Bundled UI discovery

The runtime resolves product UI resources in this order:

1. The application’s bundled `Resources/UI/` directory on macOS, or the adjacent `UI/` directory on Windows/Linux.
2. An explicit developer override using both `STRUKTURE_ALLOW_HTML_OVERRIDE=1` and `STRUKTURE_HTML`.

Inside each location the entry file is `index.html` (the Vite bundle). JUCE serves the page through its resource-provider origin (`juce://juce.backend/...`), not `file://`.

For an unbundled developer shell or missing-bundle fallback:

```bash
STRUKTURE_ALLOW_HTML_OVERRIDE=1 STRUKTURE_HTML="$PWD/frontend/dist" \
  "cpp/build-beta-v2/juce_app/StruKtureApp_artefacts/Release/StruKture Beta v2.app/Contents/MacOS/StruKture Beta v2"
```

A healthy packaged app intentionally loads its sealed bundled UI first. For
ordinary UI iteration, run `npm run build` in `frontend/` and rebuild the app so the
UI is copied and re-signed, or use the override above.

## Native bridge

JavaScript calls native functions through:

```js
await window.__JUCE__.backend.invoke("functionName", [/* arguments */]);
```

The bridge is grouped by responsibility:

| Area | Native functions |
|---|---|
| Project/files | `saveProject`, `openProject`, `saveTextFile`, `saveBinaryFile` (base64 → bytes, e.g. `.mid` from Extract MIDI), `pickFile`, `pickFiles`, `pickFolder`, `pickSaveFile` (path only), `ensureProjectAssets`, `ensureSongAssetFolder`, `revealProjectAssets`, `revealPath` |
| File store (project folder system) | `fsReadText`, `fsWriteText` (atomic tmp + rename, optional rolling `.bak`), `fsWriteBinary` (base64 → bytes, e.g. `.mid` into `Songs<slug>Midi`), `fsList`, `fsStat`, `fsMkdir`, `fsRemove`, `fsSha256` (background thread), `fsSpecialPaths` — absolute paths only (`NativeFileStore.cpp`); `fsVolumes` (each path's drive: present, root, label, free and total bytes — on a background thread, ≤ 16 paths, so an unplugged or sleeping drive never holds up the message thread) and `machineLoad` (this computer's CPU now, over the last 10 s and the last minute, with the core count) for SHOW CHECK's machine health (`MachineHealth.cpp`) [0.40.0]; `setCurrentProject` / `getCurrentProject`, `appQuitAnswer(token, state, info)` (the window is closing: the host emits the command `app.quit` with a `token`, and the page answers `"working"` once, then `"clean"` or `"dirty"` with `{name, error?}` — `QuitHandshake.h`, `bridge/quit.ts`) [0.64.0], `setWindowTitle`, `setRecentProjects` (fills File › Open Recent, which emits `file.open_recent` with `path`) |
| Offline audio | `readAudioFileInfo`, `startAudioAnalysis`, `getAudioAnalysisStatus`, `cancelAudioAnalysis` |
| Local playback | `nativeAudioLoad`, `nativeAudioTransport`, `nativeAudioSnapshot` |
| Realtime audio | `listRealtimeAudioDevices`, `startRealtimeAudio`, `getRealtimeAudioSnapshot`, `stopRealtimeAudio` |
| Stems | `listStemModels`, `writeStemSourceFile`, native/external start/status/cancel functions |
| OSC | one-shot send/batch, receiver lifecycle, destination sync, and engine configure/update calls |
| Runtime transport | `nativeEngineConfigure`, `nativeEngineTransport`, `nativeEngineSnapshot`, `smpteFormat` |
| Timecode | configure/snapshot/seek/generator control, engine/show-lock updates, MTC devices, Pro DJ Link/StageLinQ scans, and backup import/export. `timecodeSnapshot` carries `ltcOutHealth` — what the native LTC OUT's audio callback rendered last: its clock state, its error against the Generator, its speed nudge, its re-anchors and the age of its last block, read from atomics only — which the TIMECODE panel's IN SYNC / 100 % SPEED dots read [0.40.0] |
| DECK SYNC | the Pro DJ Link decks, track details, waveforms, art and saves (`djLink…`); `djLinkTrackCues(player)` reads one player's rekordbox cues — hot cues A–H and memory points with names and colours where the player shares them, an older player's hot cues A–C and memory points — fetched after the track as a separate low-priority job in its own dbserver session that gives way the moment another deck's details wait, for ADOPT CUES [0.40.0]. A list a player leaves silent on three tracks in a row is no longer asked of it (`devices[].cueSkip`); another reply type is about that track only and is asked again for the next (the track's `cueRefused` in the snapshot, `refused` in `djLinkTrackCues`, so the LOG and get_decks say it); a slow answer never counts; a media change and a reloaded track ask every list again, and a reloaded track whose read failed is read again. `cues` is -1 whenever no list was read |
| Loopback HTTP integrations | `httpGetText` for product integrations such as a local Resolume Webserver, `httpRequest` (any verb, JSON body, headers) for control APIs such as AudioSlice's (docs/PLUGINS.md); training launch/review controls are not part of the app UI |
| UNREAL BRIDGE [0.41.0] | `unrealBridgeStart` / `Stop` / `Status` (a hello's `appliedErrMs` is judged on the stretch of the playhead line current when Unreal applied it — the last 3 s are kept — and is null for 0.5 s after a play, a seek or a song reached the host) / `SetLive` / `SetInfo` / `Transport` (the playhead push; `holdSec` holds a play's or a seek's target until it is heard, and a push read up to 2.5 s before it arrived is back-dated by all of it) / `SetLanes` / `SetMoods` (a new moods line whenever its version, keys version or song changes; `too-big` over 1 MiB as one line) / `OfferAudio` / `Request` (`bad-body` over 1 MiB as one line) / `Take` / `NewToken` / `SetToken` / `Interfaces` / `Clock` / `ClearLockouts`, served by `UnrealBridgeServer` (TCP 47930, beacon UDP 47939); the contract is Appendix C.2 of docs/UNREAL_BRIDGE_PROTOCOL.md |

The browser fallback remains available for UI development, but filesystem paths, native audio devices, and show-control network functions require the JUCE host.

The desktop shell also exposes native File, Edit, View, Transport, and Help menus. Menu selections dispatch into the same project and transport commands used by the WebView, so native and in-app controls share one state path.

## Project contract

`.struk` JSON is the durable source of truth. [schemas/project-contract.js](../schemas/project-contract.js) normalizes and round-trips cues, sync sources, and assets while preserving unknown future fields. The main serializer also includes timecode engines, notes, curves, mappings, stems, analysis, and setlist state.

Run the dependency-free contract checks after UI or schema changes:

```bash
python3 schemas/test_project_contract.py
node schemas/test_ui_project_roundtrip.js
```

## Project folder system (0.4.0)

The UI owns the layout; the host only provides the dialog-free `fs*` functions above.

```
Documents\StruKture\                       home (Settings › MODELS & PROJECT › StruKture home; device-local)
  Projects\<Name>\<Name>.struk             schema 3 project = set list + routes + settings + per-song snapshot
  Projects\<Name>\<Name>.struk.bak         previous save (rolling, one copy)
  Projects\<Name>\Exports\
  Songs\<slug>\song.json                   song library record: fingerprint, last audio path, notes, keyframes, cues, sections, stems meta
  Songs\<slug>\analysis.json               cached analysis (curves as base64 Float32, beats, events, sections, bass notes; ≈ 1–1.3 MB)
  Songs\<slug>\Source\<file name>         the original audio, copied when the song is added (song.json `audioCopy`: file + SHA-256)
  Songs\<slug>\Stems\<jobId>\*.wav         Create stems output (stem job `outputDir`, `trackDir` = the song folder)
```

- A project must exist before the workspace unlocks (start screen: create / open / recent), so Save writes in place and autosave (2 s debounce, `strukture.settings.autosave`) always has a target.
- Song ids are `song_<sha256[0:12]>` of the audio bytes. Opening a schema ≤ 2 file migrates ids whenever the audio can be hashed; the per-song work follows the new id. Adding a known file (or SET LIST › + FROM LIBRARY) restores its record and cached analysis instead of re-analysing; `Relink audio…` repairs a moved file (different bytes are accepted with a warning).
- Recent projects and the home folder live in `localStorage` (`strukture-prefs-v1`), never in the `.struk`.
- On the Vite dev page the same code runs against an IndexedDB store (`strukture-fs-v1`); tests use an in-memory store (`frontend/src/persist/fs*.ts`).

## Audio and models

- Desktop-picked local files play through JUCE's native audio device and transport; the WebView audio element is retained for browser blobs and stem previews. The native clock drives playhead, seek, end, and loop behavior.
- Offline analysis decodes supported audio through JUCE and returns waveform, tempo/key, lane, note, and section evidence.
- Realtime analysis captures either a selected native system-output endpoint or an explicit hardware/legacy input and reports its source, backend, endpoint identity, permission, latency, level, frame, model, and route state.
- PulseNet realtime snapshots keep `onset` and `drumsLikelihood` as raw continuous GRU scores, expose `onsetEvent`/`drumsEvent` as boolean decisions at the calibrated `0.45`/`0.55` operating points, and publish those thresholds in `eventThresholds`. Optional event OSC sources consume the booleans; graphs, envelopes, and default OSC channels remain continuous.
- Signal Test exercises the realtime lane/OSC UI without claiming a real input is present.
- Model loading is fail-closed. Promotion requires native parity, artifact identity, trusted-label provenance, held-out evidence, and the model-specific gate; a model path alone is not proof of readiness.
- The packaged app does not need Python, Torch, or a training daemon. Training, dataset capture, review, comparison, and promotion approval are standalone developer workflows under `tools/audio_training`.
- The product WebBridge rejects dataset-capture flags even when custom developer HTML is explicitly loaded. Native dataset capture remains available to the separate audit/capture executables used by developers.

On macOS 14.2 and later, StruKture captures system output directly through a Core Audio process tap. Select **System audio output**, authorize system-audio capture when macOS prompts, and restart the app if the permission state changes. On Windows, the same source uses native WASAPI render loopback for the selected output endpoint and does not require Stereo Mix. BlackHole, Loopback, Soundflower, Stereo Mix, and ordinary hardware inputs remain explicit legacy/input choices; they are never silent fallbacks. The UI must show `setup needed` or the backend error rather than substituting zero samples when a requested source cannot start.

## Timecode safety

New projects enable only the local generator. MTC, Art-Net timecode, and Art-Net trigger outputs are opt-in and off by default. The native manager owns protocol state, high-resolution MTC cadence, freewheel, mapped show time, and quit-guard reporting. UI polling mirrors native snapshots; it is not the protocol clock.

Pro DJ Link now has a passive JUCE worker for device announcements and CDJ status on UDP 50000/50002. StageLinQ has a JUCE discovery worker on UDP 51337 plus per-device TCP `BeatInfo` sessions. Both adapters derive the local track clock from the protocol beat/BPM fields, validate packet bounds and finite values, and feed the same four-engine lock/freewheel path as MTC and Art-Net. `hardwareVerified` remains false until a real status/BeatInfo packet is received; fixture tests alone never claim deck verification.

## Verification

Minimum release checks:

```bash
cmake --build cpp/build-beta-v2 --config Release -j 8
ctest --test-dir cpp/build-beta-v2 -C Release --output-on-failure
python3 schemas/test_project_contract.py
node schemas/test_ui_project_roundtrip.js
cargo test --manifest-path rust/Cargo.toml
python3 tools/audio_training/strukture_training/audit_training_ui_metric_truthfulness.py
python3 tools/audio_training/strukture_training/audit_training_safety_gates.py
```

In addition, launch the packaged app and verify Library, Studio, Analysis, Realtime, Perform, Settings, transport start/stop, and Signal Test. Confirm there is no Training tab or daemon/candidate control. A real loopback smoke is a separate environment gate. The prior packaged-build evidence is in [MACOS_BETA_V2_UI_SMOKE_2026-07-09.md](MACOS_BETA_V2_UI_SMOKE_2026-07-09.md); the developer-only boundary is checked by `DEVELOPER_TRAINING_UI_ISOLATION_2026-07-10.json`.

## Troubleshooting

| Symptom | Action |
|---|---|
| CMake cannot fetch JUCE | Confirm Git/network access or reuse the configured build cache. Keep `STRUKTURE_JUCE_TAG` pinned unless upgrading intentionally. |
| TouchDesigner SDK warning | Configure with `-DBUILD_TD_PLUGIN=OFF` for a desktop-only build. |
| Diagnostic page instead of UI | Verify bundled `Resources/UI/` or set `STRUKTURE_ALLOW_HTML_OVERRIDE=1` and `STRUKTURE_HTML` to `frontend/dist` (after `npm run build` in `frontend/`). |
| `window.__JUCE__` missing | The page is running in a normal browser or from the wrong origin; launch the JUCE app. |
| Native macOS system output is unavailable | Use macOS 14.2 or later, select **System audio output**, authorize system-audio capture, and restart after changing permission. A virtual loopback input is only needed on older macOS releases. |
| Native Windows system output is unavailable | Confirm a default render endpoint is enabled, refresh devices, and select **System audio output**. Stereo Mix is optional and is treated as a legacy input. |
| Hardware or legacy input is missing | Grant audio-input permission where required, connect or install the requested input, refresh devices, and select it explicitly. |
| Developer training daemon is unavailable | Run it from `tools/audio_training` for the task only and keep it on `127.0.0.1`; it is intentionally independent of the packaged app. |
| Model stays blocked | Read the gate report. Do not bypass missing parity, provenance, corpus, or trusted-label evidence. |
