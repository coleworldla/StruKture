# Contributing to StruKture

Thanks for helping. StruKture is a live-show app, so the bar is simple: a change must never surprise someone in
the middle of a show. Small, tested pull requests that say what they change and why are the easiest to take.

## Set up

On Windows you need Git, CMake 3.22+, the Visual Studio C++ tools (C++17), Rust with cargo, Node.js 20.19+ or
22.12+, and the WebView2 SDK — the [README](README.md#build-from-source) has the exact list. Clone with
`core.autocrlf=false`: the build checks the files it bundles against pinned SHA-256 hashes.

```powershell
git clone https://github.com/<you>/StruKture.git
cd StruKture
git config core.autocrlf false
cd frontend; npm ci; npm run build; cd ..
cmake -S cpp -B cpp\build-redesign -DCMAKE_BUILD_TYPE=Release -DBUILD_JUCE_APP=ON -DBUILD_TD_PLUGIN=OFF -DSTRUKTURE_ENABLE_TORCH_ANALYZER=OFF -DSTRUKTURE_ENABLE_ONNX_RUNTIME=OFF
cmake --build cpp\build-redesign --target StruKtureApp --config Release -j 8
```

The app is `cpp\build-redesign\juce_app\StruKtureApp_artefacts\Release\StruKture.exe`. It loads `frontend/dist`,
so run `npm run build` in `frontend/` before launching it after a UI change. `npm run dev` serves the UI alone
while you work on it.

On an Apple Silicon Mac, `scripts/build-macos.sh` builds the app and its disk image, and `scripts/build-macos.sh --check`
runs the interface's and the native tests with it.

[docs/FORKING_WORKFLOW.md](docs/FORKING_WORKFLOW.md) walks through fork → branch → pull request.

## The checks

A pull request runs these on Windows (`.github/workflows/checks.yml`), and they must pass:

```powershell
cd frontend; npm run typecheck; npx vitest run --retry 2; npm run build; cd ..
cmake --build cpp\build-redesign --target StruKtureApp --config Release -j 8
```

plus the native build's fast ctest targets and a launch smoke test that starts the app and screenshots the
start-up splash and the window. Run them yourself before you push. Locally `npm test` is the same as
`npx vitest run`; a few tests time themselves, so on a busy machine one can miss its budget — `--retry 2` runs a
failed test again, which is what CI does. For the native tests, build every target before `ctest`:

```powershell
cmake --build cpp\build-redesign --config Release -j 8
ctest --test-dir cpp\build-redesign -C Release --output-on-failure
```

The Python helpers have their own tests: `python -m pytest scripts\tests`.

## Use a model while you build

StruKture has a developer MCP, and it is the quickest way to see what your change does in the running app.

1. In the app, Settings › MCP: switch on the MCP server and DEVELOPER MCP (or start StruKture with
   `STRUKTURE_MCP_DEV=1`).
2. Connect your model as [docs/MCP_SETUP.md](docs/MCP_SETUP.md) shows. With the developer tools on it gets
   `dev_state` (the app's live state), `dev_log` (the LOG) and `dev_eval` (run JavaScript in the page).
3. For work on the code, start the helper with `--dev --repo <your checkout>`:
   `claude mcp add strukture-dev -- "<python>" "<helper>" --dev --repo "C:\path\to\StruKture"`. The model then
   also gets `repo_status`, `repo_tests`, `repo_typecheck`, `repo_build_frontend`, `repo_read` and
   `repo_search`.

Everything a model does shows in the LOG and on the top bar's MCP chip, and SHOW CHECK warns while the developer
tools are on — switch them off before a show. To add an analyzer without changing the app, use the plugin layer
in [docs/PLUGINS.md](docs/PLUGINS.md).

## Conventions

- **Commit subjects:** `type(area): what changed, in a sentence` — `feat`, `fix`, `docs`, `chore`, `refactor`.
- **Prose** in the UI, the docs and release notes uses em dashes and `›` for menu paths (`Settings › MODELS`).
  Panel names are SHOUTED as they appear in the app.
- **Colours follow the skin** (Settings › LOOK › Skin). Write each colour as it looks in DARK. In CSS write it as
  its skin token, `var(--k-<hex>)` (`#262a35` → `var(--k-262a35)`, 8 hex digits with alpha), and a text colour
  (`color:`) as `var(--t-<hex>)` — `theme/cssColours.test.ts` fails on a raw one or the wrong family. Inline React
  styles and canvas colours need nothing: the JSX runtime and the canvas hook map them (`src/theme/skin.ts`).
- **PowerShell scripts** are read by Windows PowerShell 5.1 without a BOM, so keep non-ASCII characters out of
  code and string literals — comments are fine.
- **The user guide** ([docs/USER_GUIDE.md](docs/USER_GUIDE.md)) follows what a user sees: when behaviour changes,
  change the guide in the same pull request. The app ships it as its USER GUIDE panel.
- **Never commit** `dist/`, build directories, audio, video or model weights. The one exception is a shipping
  artifact the build bundles and pins by SHA-256, such as StruKture Link's zip in `unreal/`: CMake fails without
  it, so a clone must carry it.

## What a pull request needs

- What it changes and why, in a few lines — and for a bug, how to reproduce it.
- How you tested it: the checks above, and what you did in the app.
- A screenshot or a short clip for a UI change.
- The user guide updated when a user would notice the change.
- Tests for new behaviour, written first where you can: a test you never saw fail proves nothing.
- No audio, model weights or `dist/` in the diff.

Every pull request asks the maintainer for a review (`.github/CODEOWNERS`). First-time contributors' checks start
once a maintainer approves the run.

## Licence of your contribution

A contribution is licensed like the folder it changes:

- **MIT** in `unreal/`, `touchdesigner/`, `notch/`, `disguise/`, `rust/` and `cpp/src/` — the plugins and the code
  they share, each with its own `LICENSE`.
- **AGPL-3.0-or-later** everywhere else — the app ([LICENSE](LICENSE)).

There is no separate contributor agreement: opening a pull request means you agree to license it that way, and
that you have the right to.

## No warranty

**Use at your own risk.** StruKture is free software, shared as is, with no warranty of any kind. It is made for live shows, but you are responsible for testing it on your own rig and having a backup plan. I'm not liable for anything that happens during a show or because of it — a crash, a missed cue, wrong timecode, a light or video output doing something unexpected, lost work or anything else.

Report security problems privately, as [SECURITY.md](SECURITY.md) says, not in a public issue. Be kind:
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
