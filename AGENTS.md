# AGENTS.md — StruKture

Live-show control for production teams and artists: a JUCE desktop host (C++) rendering a React/TypeScript UI in a
WebView, a Rust core for SMPTE/lane/sync, and a private Python environment for stem separation (Demucs) and lyrics
(faster-whisper + a forced aligner). It ships as a Windows installer on GitHub Releases. A macOS (Apple Silicon)
build exists in CI (`.github/workflows/macos.yml`, run on a push to a `mac/<version>` branch) but is on hold.

This file is for coding agents working on StruKture. People start with [CONTRIBUTING.md](CONTRIBUTING.md); both
say the same things.

## Where things are

| Path | What |
|---|---|
| `frontend/` | The desktop UI (React + TS + Canvas). `frontend/src/engine/` holds realtime, perform, midi, stems, jobs. |
| `cpp/juce_app/` | The native host: bridge, start-up splash, audio analysis, transport, OSC, stems, timecode, MCP gateway. |
| `cpp/juce_app/CMakeLists.txt` | **The app version lives here** (`STRUKTURE_APP_VERSION`, `STRUKTURE_APP_BUILD_VERSION`). |
| `cpp/src/` | The shared timecode core (SmpteEngine, MTC, LTC, Art-Net, Pro DJ Link, StageLinQ) and the TouchDesigner CHOP. MIT. |
| `rust/` | Shared SMPTE / lane / sync core. MIT. |
| `scripts/` | `package-windows.ps1` (installer), `install_stem_engine.*`, `strukture_mcp.py` (the MCP helper), the LightAct and Notch helpers, bridge fakes, and their tests. |
| `unreal/` | StruKture Link, the Unreal Engine plugin, as the zip the build unpacks into `Helpers\unreal` (pinned by SHA-256 in `cpp/juce_app/CMakeLists.txt`). MIT. |
| `blender/` | StruKture Link, the Blender add-on (`strukture_link/`, zipped by the build into `Helpers\blender`), and its tests: `python -m pytest blender/tests`, and `python blender/tests/run_in_blender.py` for the ones inside an installed Blender. MIT. |
| `touchdesigner/`, `notch/`, `disguise/` | The TouchDesigner kit and StruKture Link for Notch and disguise. MIT. |
| `installer/windows/StruKture.iss` | Inno Setup script. |
| `schemas/` | The `.struk` JSON Schema, examples and the project contract test. |
| `docs/USER_GUIDE.md` | The user-facing guide, shipped in the app as the USER GUIDE panel; update it when behaviour changes. |
| `docs/THIRD_PARTY_NOTICES.md` | Every third-party component and its licence; `frontend/src/engine/guide.test.ts` holds it to the pins. |

## Build and check

```powershell
cd frontend; npm run typecheck; npm test; cd ..
```

CI runs the tests as `npx vitest run --retry 2`: a few tests time themselves and can miss their budget on a busy
machine.

```powershell
cmake -S cpp -B cpp\build-redesign -DCMAKE_BUILD_TYPE=Release -DBUILD_JUCE_APP=ON -DBUILD_TD_PLUGIN=OFF -DSTRUKTURE_ENABLE_TORCH_ANALYZER=OFF -DSTRUKTURE_ENABLE_ONNX_RUNTIME=OFF
cmake --build cpp\build-redesign --target StruKtureApp --config Release -j 8
```

The built app is `cpp\build-redesign\juce_app\StruKtureApp_artefacts\Release\StruKture.exe`.
It loads `frontend/dist`, so run the vite build before launching it after a UI change. The native tests need every
target built first: `cmake --build cpp\build-redesign --config Release -j 8`, then
`ctest --test-dir cpp\build-redesign -C Release --output-on-failure`.

`STRUKTURE_ACCEPT_NOTICE=1` skips the once-per-computer USE AT YOUR OWN RISK notice (scripted runs and CI), and
`STRUKTURE_SPLASH_PREVIEW=running|slow|failed` shows only the start-up splash, held in that state.

## The developer MCP

Use it to see what a change does in the running app instead of guessing:

- Settings › MCP › MCP server and DEVELOPER MCP on (or `STRUKTURE_MCP_DEV=1`), then connect as
  `docs/MCP_SETUP.md` shows: `dev_state`, `dev_log` and `dev_eval` read the app's state and LOG and run
  JavaScript in its page.
- `strukture_mcp.py --dev --repo <checkout>` adds `repo_status`, `repo_tests`, `repo_typecheck`,
  `repo_build_frontend`, `repo_read` and `repo_search`.
- Everything a model does is a LOG line; SHOW CHECK warns while the developer tools are on.
- New analyzers can come in over OSC through the plugin layer (`docs/PLUGINS.md`) without changing the app.

## Conventions

- Commit subjects: `type(area): what changed, in a sentence` — `feat`, `fix`, `docs`, `chore`, `refactor`.
- Prose in the UI, docs and release notes uses em dashes and `›` for menu paths
  (`Settings › MODELS`). Panel names are SHOUTED as they appear in the app.
- Colours follow the skin (Settings › LOOK › Skin): write each colour as it looks in DARK. In CSS write it as its
  skin token, `var(--k-<hex>)` (`#262a35` → `var(--k-262a35)`, 8 hex digits with alpha), and a text colour (`color:`) as
  `var(--t-<hex>)` — `theme/cssColours.test.ts` fails on a raw one or the wrong family. Inline React styles and canvas colours need nothing: the JSX runtime and the canvas hook map them (`src/theme/skin.ts`).
- PowerShell scripts are read by Windows PowerShell 5.1 without a BOM, so keep non-ASCII
  characters out of code and string literals — comments are fine.
- C++ string literals with non-ASCII characters use UTF-8 escapes (`\xE2\x80\x94` for an em dash) read with
  `juce::String::fromUTF8`.
- Write the test first and watch it fail; the user guide changes in the same commit as the behaviour it describes.
- **Licences:** the app is AGPL-3.0-or-later (`LICENSE`); `unreal/`, `blender/`, `touchdesigner/`, `notch/`, `disguise/`, `rust/`
  and `cpp/src/` are MIT, each with its own `LICENSE`. A change is licensed like the folder it is in. Keep JUCE,
  Essentia and Ableton Link code out of the MIT folders. **Essentia is AGPL-3.0**
  (`cpp/third_party/essentia`, the ESSENTIA panel): it is why the app is AGPL.

## Never commit

- `dist/`, build directories, audio, video or model weights (`*.pt`, `*.pth`, `*.onnx`, `*.safetensors`,
  `*.native.json`). The PulseNet and SectionNet weights are not part of this repository; the build runs without
  them (`STRUKTURE_BUNDLE_MODELS` is OFF).
- The one exception is a shipping artifact the build bundles and pins by SHA-256 —
  `unreal/StruKtureLink_0.2.0-docs_UE5.8.3_Win64.zip`, StruKture Link, unpacked into `Helpers\unreal\StruKtureLink`.
  CMake fails without it, so a clone must carry it. Changing it means changing its pin.
- Secrets, tokens, personal paths (`C:\Users\<you>\...`) or the names of real clients, artists and shows in tests,
  fixtures and docs: use made-up ones.
- `CLAUDE.local.md` and `*.local.test.ts` are a maintainer's own local files and are ignored.
