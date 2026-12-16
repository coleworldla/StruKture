# Changelog

What changed in each StruKture release, newest first. The app's own USER GUIDE panel
([docs/USER_GUIDE.md](docs/USER_GUIDE.md)) marks each feature with the version it arrived in, like [0.62.0].

## 0.63.2

Stems for songs with long names, or with a character Windows' code page does not have.

- **Create stems failed after separating a song whose library folder has a long name** (a video title, often): the
  temporary file StruKture writes beside each stem to match the song's sample rate passed Windows' 260-character
  path limit, and the job ended with *could not create temporary normalized stem*. That file now adds 9 characters
  to the stem's name instead of 47.
- **Create stems failed at once for a title with a character outside Windows' code page**, a full-width colon `：`
  for one: Demucs prints the folder it writes into, and Python wrote it in cp1252 and stopped with a
  *UnicodeEncodeError*. Demucs and MDXNet now run in Python's UTF-8 mode.
- GET LYRICS makes the stems first, so those songs got no lyrics either. Run **Create stems** or **GET LYRICS** again
  after updating; nothing has to be renamed.

## 0.63.1

TouchDesigner says when it waits for timecode StruKture does not send.

- **TIMECODE OUT is kept with each project, and a new project starts with it off**, so a Strukture Timeline reading
  Art-Net sat LOST while SHOW CHECK read OK. Now:
  - **SHOW CHECK** has `td-no-timecode`, a problem: the component is not LOCKED and StruKture sends nothing of the
    kind it reads — no Art-Net timecode for an Art-Net Clock Source, no timecode at all for LTC or MTC.
  - **TOUCHDESIGNER BRIDGE**'s title bar shows **NO ART-NET TC SENT** or **NO TIMECODE SENT** beside the clock.
  - **TURN ON ART-NET TC OUT** (in both) switches Art-Net timecode out on, to TouchDesigner's IP address (a
    broadcast address already set for the show network stays), with the show clock's Generator when none runs. With
    ART-NET OUT already on, only the show clock starts. For LTC or MTC, **OPEN TIMECODE** opens Settings › TIMECODE.
  - Nothing is said while another device is the show's clock: StruKture chases one, or the component was seen
    locked to timecode StruKture was not sending.
  - `td-not-locked` on an Art-Net clock now says where StruKture's Art-Net goes, not to check a Timecode OP.

## 0.63.0

Strukture Timeline: your KEYFRAMES lanes baked into TouchDesigner, one scene per set-list song, played from show
timecode.

- **TOUCHDESIGNER BRIDGE** (CONNECTIONS & OUTPUT) connects to **Strukture Timeline**, a new TouchDesigner component
  (`strukture_timeline.tox`, in `Helpers\touchdesigner` and the TouchDesigner kit, MIT). Each set-list song gets a
  scene COMP and a Start TC. **BAKE** / **BAKE ALL** writes the song's lanes as TouchDesigner's own keys, checked
  before sending and read back after. TouchDesigner then plays the show from LTC, MTC or Art-Net timecode, or from
  its own internal show clock, without StruKture running. It locks to the show rate frame for frame at 23.976, 24,
  25, 29.97 (drop and non-drop) and 30 fps.
- **Scenes:**
  - **+ ADD SCENE** gives one song a scene.
  - **ADD SCENES FOR ALL SONGS** gives every song without one a scene.
  - **ADD SCENES FROM FOLDER** opens a folder browser and matches each `.tox` to a song by name.
  - A `.tox` or COMP can be dropped onto a song.
  - **GENERATE SCENE** builds a ready **2D** or **3D** scene, or one from your own template.
  - Changing a song's scene takes its lanes along.
- **The show display in TouchDesigner:**
  - It shows the live and next scene, the timecode and its lock, the set list with thumbnails, and every driven
    parameter, grouped like your KEYFRAMES groups.
  - **CURVES** draws StruKture's curve over what TouchDesigner plays.
  - Every setting is on its SETTINGS page, and the display can fill a screen as the Perform window.
- **GPU:**
  - **Control Cook** cooks only the scene on screen.
  - **Unload GPU** frees a scene's memory a set number of frames after it leaves the screen, either spread over
    frames within a budget or all at once. Coming back first cancels it.
  - A GPU strip shows the card's load, VRAM, temperature and dropped frames, with each scene's memory.
  - StruKture's panel shows the card in its title bar, and SHOW CHECK warns when it runs hot.
- **One output size for the project:** resolution, aspect and fit, which the 2D and 3D scenes follow.
- **MEASURE LATENCY** measures how far TouchDesigner trails the sound, and **SET** makes up for it.
- **Lane names:** lanes made for TouchDesigner read `scene › Parameter`, and **SHORTEN LANE NAMES** tidies older
  ones.
- **SHOW CHECK** gains TouchDesigner items: scene COMPs inside one another, lanes driving operators outside their
  scene, a hot card, and the show rate.
- **For models:** `touchdesigner_*` MCP tools do all of the above, and the user guide covers it.
- **Never minimise TouchDesigner during a show:** with its *Stop Playing when Minimized* preference on, the output
  freezes.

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
