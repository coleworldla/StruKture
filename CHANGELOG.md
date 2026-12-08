# Changelog

What changed in each StruKture release, newest first. The app's own USER GUIDE panel
([docs/USER_GUIDE.md](docs/USER_GUIDE.md)) marks each feature with the version it arrived in, like [0.62.0].

## 0.62.1

Brighter waveforms, more colours, and a waveform coloured by the song's sections.

- **One colour setting for the song waveforms.** Settings › LOOK › Waveform colour scheme, which coloured WAVEFORM and
  DECK VIEWER, now also colours the timeline's waveform lane, the overview, SHOTZ's waveform and the KEYFRAMES music
  strip, all grey until now.
- **Brighter.** Those four draw in the scheme's colour at near full strength, and WAVEFORM's translucent peak is
  stronger.
- **Six new schemes:** Neon, Sunset, Ocean, Ultraviolet, Gold and Fire & Ice.
- **SECTIONS** paints each section in its own colour, as on the splash page, and redraws when a section is added,
  moved or recoloured. A song with no sections, and DECK VIEWER, keep Rekordbox Classic.

## 0.62.0

StruKture is open source.

- **Free software.** The app is under the AGPL-3.0-or-later; StruKture Link for Unreal Engine, Notch and disguise,
  the TouchDesigner kit and the shared Rust and C++ timecode core are under the MIT licence. ABOUT STRUKTURE has
  **SOURCE** and **THIRD-PARTY NOTICES**, and the WEB REMOTE and OSC viewer pages link the source.
- **USE AT YOUR OWN RISK.** The live-show notice shows once on each computer after start-up, stays in ABOUT, and
  ends every release's notes. `STRUKTURE_ACCEPT_NOTICE=1` skips it on scripted rigs.
- **A start-up splash.** A song's waveform with a playhead moves through each start-up step. It never slows the
  start; a step that takes 8 seconds says so and offers RELOAD, COPY LOG and QUIT, and a real error names the step.
- **No model weights in the build.** The trained PulseNet and SectionNet weights are not part of the source or the
  installer. PulseNet's BUNDLED choice says so (choose FILE for your own model), and a project saved with it opens
  with PulseNet OFF and a SHOW CHECK warning.
- **Training capture left the app.** The hidden TRAINING CAPTURE is gone; the AudioSlice plugin still receives its
  OSC.
- **For contributors:** [CONTRIBUTING.md](CONTRIBUTING.md), the developer MCP documented for building your own
  tools, pull-request checks on Windows, and issue templates.

StruKture was developed privately up to 0.61.5; this repository starts at 0.62.0.
