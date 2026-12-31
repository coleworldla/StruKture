# StruKture — Complete User Guide

StruKture connects music to a live show. Import your songs, inspect their beats and sections, separate stems, create timed lyrics, program notes and parameter curves, and send control values to your visual or lighting software. You can play a prepared set from StruKture, build a show that follows incoming timecode, or react to live audio.

**Start with Settings › MODELS & PROJECT › INSTALL STEM ENGINE.** Installing the StruKture app gives you the workspace, analysis and show programming tools. Downloading the stem and lyrics models is a separate setup step. Complete it before you expect isolated vocals, real stem playback or automatic lyrics.

This guide covers the desktop app through StruKture 0.72.2 — Windows 10/11 x64 and, from 0.34.1, Apple Silicon Macs — including **RESOLUME BROWSER**, **RESOLUME TIMELINE**, the **MIDI → NOTES** and **→ KEYFRAMES** workflows, the **NOTCH BRIDGE**, **ESSENTIA**, **SHOW CHECK** and its **machine health**, **ADOPT CUES**, the **REAPER round trip**, the **TIMECODE OUT** dots, the **UNREAL BRIDGE** [0.41.0] with **StruKture Link**, its plugin for Unreal Engine, inside StruKture [0.41.1], and **BEAT GATES** and **LIVE OVERRIDE** in ROUTING [0.42.0], and **BACKUP STRUKTURE** [0.43.0], a second computer that takes over the show. Version numbers in brackets identify the release that includes each feature. Use **Help › About StruKture › COPY VERSION** to check your installed version and build. Audio processing runs locally after the required models are available; initial setup needs internet access, and connected show applications use your chosen network or device connections.

## Find the workflow you need

| Your goal | Start here | Continue with |
|---|---|---|
| Get a new installation working | [Install and download the models](#1-install-and-download-the-models) | [First song walkthrough](#first-song-walkthrough) |
| Separate instruments or make lyrics | [Verify model readiness](#verify-that-stems-and-lyrics-are-ready) | [Stems and lyrics](#8-stems-and-lyrics) |
| Prepare a song for visuals or lighting | [Analysis and structure](#5-analysis-timeline-and-structure) | [Signal Notes](#6-signal-notes-and-the-curve-lab), [Keyframes](#7-keyframes-generator-and-moods), [outputs](#10-outputs-routing-osc-midi-transport-timecode) |
| Fire a cue on every bar, or play a MIDI note on every beat | [BEAT GATES](#beat-gates-0420) | [LIVE OVERRIDE](#live-override-0420), [routing](#10-outputs-routing-osc-midi-transport-timecode) |
| Run a show from the computer | [Set list](#3-set-list) | [Performance walkthrough](#performance-walkthrough) |
| Know whether the show is ready to run | [SHOW CHECK](#show-check--is-the-show-ready) — the **SHOW** chip in the top bar | [Show preparation checklist](#show-preparation-checklist) |
| Follow house timecode | [Client files and LTC](#11-client-files-with-timecode-0110--0113) | [Timecode walkthrough](#timecode-walkthrough) |
| Arrange clips and effects in Resolume Arena | [Resolume connection and arrangement](#resolume-arena-browser-and-timeline) | [Parameter fades](#transfer-a-parameter-and-author-the-first-fade), [LIVE playback](#arm-and-verify-native-playback) |
| Animate a Notch project from your lanes | [NOTCH BRIDGE](#notch-bridge--animate-a-notch-project-from-your-lanes-0340) | [Keyframes](#7-keyframes-generator-and-moods), [MOODS](#moods-reference) |
| Get every OSC message of the show into a Notch project, receivers ready to connect | [OSC → NOTCH](#osc--notch-a-notch-project-with-a-receiver-for-every-osc-message) | [Routing](#10-outputs-routing-osc-midi-transport-timecode), [NOTCH BRIDGE](#notch-bridge--animate-a-notch-project-from-your-lanes-0340) |
| Drive an Unreal Engine level from your lanes — Unreal on this or another computer | [Install StruKture Link in Unreal](#install-strukture-link-in-unreal), then the [UNREAL BRIDGE](#unreal-bridge--unreal-engine-follows-your-lanes-over-the-network-0410) | [Keyframes](#7-keyframes-generator-and-moods), [MOODS](#moods-reference), [SHOW CHECK](#show-check--is-the-show-ready) |
| Move a Blender scene with your lanes, live or as keyframes, to render it | [BLENDER BRIDGE](#blender-bridge--blender-follows-your-lanes-0720) | [Keyframes](#7-keyframes-generator-and-moods), [MOODS](#moods-reference) |
| Drive disguise Designer from your lanes — live, or baked as Designer keyframes | [DISGUISE BRIDGE](#disguise-bridge--disguise-designer-follows-your-lanes-and-takes-them-as-its-own-keys-0500) | [Keyframes](#7-keyframes-generator-and-moods), [TIMECODE OUT](#10-outputs-routing-osc-midi-transport-timecode), [SHOW CHECK](#show-check--is-the-show-ready) |
| Cut cameras in SHOTZ on the music — SHOTZ follows the playhead, on this or another computer | [SHOTZ BRIDGE](#shotz-bridge--shotz-follows-the-playhead-and-cuts-cameras-0510) | [BACKUP](#backup-strukture--a-second-computer-takes-over-0430), [SHOW CHECK](#show-check--is-the-show-ready) |
| Program the lights of EZY Stage Design from your lanes, or play their finished DMX from here | [STAGE DESIGN](#stage-design--program-lights-from-your-lanes-and-play-their-dmx-0680) | [Keyframes](#7-keyframes-generator-and-moods), [Art-Net DMX](#art-net-dmx-and-fixture-duplication) |
| Play baked scenes in TouchDesigner from show timecode — one scene per set-list song, keys TouchDesigner owns | [TOUCHDESIGNER BRIDGE](#touchdesigner-bridge--strukture-timeline) | [Keyframes](#7-keyframes-generator-and-moods), [TIMECODE OUT](#10-outputs-routing-osc-midi-transport-timecode), [SHOW CHECK](#show-check--is-the-show-ready) |
| Follow the DJ | [DECK SYNC](#deck-sync--follow-the-djs-cdjs-and-rekordbox-0320) for CDJs and rekordbox; [MIX](#deck-sync--mix--follow-serato-traktor-and-turntables-by-ear-0330) for Serato, Traktor and turntables | [DECK VIEWER](#deck-viewer--every-deck-live-0330), [Ableton Link](#ableton-link-0330), [routing and transport](#10-outputs-routing-osc-midi-transport-timecode) |
| Punt when the DJ plays a track you have no visuals for — a look that loops on the live beat | [FILLER slots](#filler-slots--punt-when-a-track-has-no-visuals-0580) | [DECK SYNC](#deck-sync--follow-the-djs-cdjs-and-rekordbox-0320), [PERFORM](#perform-reference), [routing](#10-outputs-routing-osc-midi-transport-timecode) |
| React to live audio | [Live audio walkthrough](#live-audio-walkthrough) | [AudioSlice](#audioslice-walkthrough), [SHOTZ plugin](#shotz-plugin--camera-cuts-drive-your-looks-0520), [routing](#10-outputs-routing-osc-midi-transport-timecode) |
| Drive the show from pitch, key, loudness, onsets and brightness | [ESSENTIA](#essentia--essentias-audio-features-0350) | [routing](#10-outputs-routing-osc-midi-transport-timecode), [Keyframes](#7-keyframes-generator-and-moods) |
| Read the screen in a bright room or in daylight | [Settings › LOOK › Skin](#look) — **MIDDAY** or **LIGHT** | [UI scale](#look) |
| Keep the DJ's tracklist, save a track to program later | [DECK HISTORY](#deck-history--every-track-the-dj-played-0370) | [DECK VIEWER](#deck-viewer--every-deck-live-0330), [set list](#3-set-list) |
| React to whatever the DJ plays — key, loudness, beat, onsets, bass / mids / highs | [ESSENTIA › decks](#essentia--essentias-audio-features-0350) and [DECK· sources](#audio-reactive-from-the-decks--deck-sources-0342) | [DECK SYNC](#deck-sync--follow-the-djs-cdjs-and-rekordbox-0320), [routing](#10-outputs-routing-osc-midi-transport-timecode) |
| Time a show with a lighting or pyro programmer in REAPER | [REAPER round trip](#reaper-round-trip--markers-and-regions-in-and-out) | [Cue Sheet walkthrough](#cue-sheet-walkthrough), [Correct the song's structure](#correct-the-songs-structure) |
| Bring a band's Ableton Live Set in — every song rendered from the set, or the MD's timecode files found in it by ear, with its tempo, sections, cues, TC offset, MIDI notes, automation | [Ableton Live Sets](#ableton-live-sets--a-songs-tempo-sections-cues-notes-and-automation-0530) | [Chasing live LTC from an audio input](#chasing-live-ltc-from-an-audio-input-0170) |
| Light the DJ's own hot cues and memory points | [Cues › ADOPT CUES](#9-cues) | [DECK VIEWER](#deck-viewer--every-deck-live-0330), [Follow the DJ](#follow-the-dj-with-deck-sync) |
| Call the cues to the crew — STANDBY bars ahead, then GO | [CUE CALLER](#cue-caller--standby-the-countdown-go-0450) | [Cues](#9-cues), [CUE SHEET](#9-cues) |
| See the show and press PLAY, STOP or BLACKOUT from a phone; get a push when the show needs you | [WEB REMOTE](#web-remote--a-phone-shows-and-runs-the-show-0440) | [PHONE ALERTS](#phone-alerts), [BACKUP](#backup-strukture--a-second-computer-takes-over-0430) |
| Move a show to another computer | [Packages](#moving-a-show-to-another-computer--packages-0220) | [Show preparation checklist](#show-preparation-checklist) |
| Keep the show going if this computer fails | [BACKUP STRUKTURE](#backup-strukture--a-second-computer-takes-over-0430) | [Set up the pair](#set-up-the-pair), [test the takeover](#before-the-show-test-the-takeover) |
| Find a control or resolve a problem | [Settings reference](#settings-reference) | [Keyboard shortcuts](#13-keyboard-shortcuts), [troubleshooting](#15-troubleshooting) |

### Contents

1. [Install and download the models](#1-install-and-download-the-models)
2. [The window and workspaces](#2-the-window)
3. [Set list and song import](#3-set-list)
4. [Song library and portable packages](#4-the-song-library)
5. [Analysis, timeline and structure](#5-analysis-timeline-and-structure)
6. [Signal Notes and Curve Lab](#6-signal-notes-and-the-curve-lab)
7. [Keyframes, Generator, Moods and Move Library](#7-keyframes-generator-and-moods)
8. [Stems and lyrics](#8-stems-and-lyrics)
9. [Cues](#9-cues)
10. [Routing, OSC, MIDI, transport, timecode and integrations](#10-outputs-routing-osc-midi-transport-timecode)
11. [Client files with timecode and live LTC](#11-client-files-with-timecode-0110--0113)
12. [Working with an AI assistant through MCP](#12-models-over-mcp-0100)
13. [Keyboard shortcuts](#13-keyboard-shortcuts)
14. [Tips and tricks](#14-tips-and-tricks)
15. [Troubleshooting](#15-troubleshooting)
16. [Songs with tempo changes](#songs-with-tempo-changes-0160)
17. [Resolume Arena browser and timeline](#resolume-arena-browser-and-timeline)
18. [BACKUP STRUKTURE — a second computer takes over](#backup-strukture--a-second-computer-takes-over-0430)
19. [WEB REMOTE — a phone shows and runs the show](#web-remote--a-phone-shows-and-runs-the-show-0440)
20. [Guided workflows](#guided-workflows)
21. [Settings reference](#settings-reference)
22. [Show preparation checklist](#show-preparation-checklist)
23. [Glossary](#glossary)
24. [Open-source notices](#open-source-notices)

## 1. Install and download the models

### Install the desktop app

1. Get the Windows installer from the [StruKture releases page](https://github.com/coleworldla/StruKture/releases). Use the `StruKture-Setup-<version>.exe` asset for the release you want.
2. Run the installer. If it offers **Download and install Python 3.12**, select that option when you want stems and lyrics and do not already have a supported Python installation. The managed stem engine currently needs **Python 3.10, 3.11 or 3.12**. A newer Python version by itself does not satisfy that requirement.
3. Let the installer install Microsoft Edge WebView2 if it is missing. WebView2 displays the desktop interface.
4. Launch StruKture. The first time it starts on a computer it shows **USE AT YOUR OWN RISK** — StruKture is free software with no warranty: test it on your own rig and have a backup plan. **I UNDERSTAND** closes it for good on that computer, and **Help › About StruKture** shows it again any time [0.62.0]. On the start screen, create a project, open an existing `.struk`, choose a recent project, or use **IMPORT A PACKAGE…** for a show someone has sent you.
5. Give a new project a useful show name. The normal home is `Documents\StruKture`; new projects get a folder under `Projects\`.

To upgrade, run the newer installer over the existing installation. Your project files and song library live separately from the app. Check the app version under **Help › About StruKture** after upgrading.

### Starting StruKture [0.62.0]

While StruKture starts, a small window shows a song's waveform with a playhead moving through the start-up steps — the audio, timecode and network services, WebView2, the interface, the show engine, the StruKture folder, then your projects — and it fades out as the start screen appears. It never slows the start: the main window opens behind it exactly as before. A step that takes 8 seconds says so (**Still starting WebView2 — 9 s**) and offers **RELOAD** (load the interface again), **COPY LOG** (the start-up log, for a bug report) and **QUIT**. A slow WebView2 is most often a StruKture that did not close properly and still holds its folder: end it, with its *msedgewebview2* processes, in Task Manager, then start StruKture again. A real error turns the playhead red and names the step and the reason. On a computer's first start the **USE AT YOUR OWN RISK** notice follows (step 4 above).

### Install on a Mac (Apple Silicon) [0.34.1]

1. Get `StruKture-<version>-macOS-arm64.dmg` from the same [releases page](https://github.com/coleworldla/StruKture/releases). It runs on Apple Silicon Macs (M1 and later) with macOS 14.2 Sonoma or newer.
2. Open the disk image and drag **StruKture** onto **Applications**.
3. The first time you open it, macOS says it cannot check StruKture for malicious software — the app is not notarized by Apple yet. Click **Done**, open **System Settings › Privacy & Security**, scroll to the line about StruKture and click **Open Anyway**, then confirm. (On macOS 14 you can instead right-click the app › **Open**.) From then on it opens like any other app.
4. Allow microphone access when StruKture asks, if you use live audio (REALTIME, LIVE ANALYSIS, DECK SYNC › MIX); capturing the computer's own sound asks for its own permission.
5. Stems and lyrics: **INSTALL STEM ENGINE** needs Python 3.10, 3.11 or 3.12 on the Mac first — from [python.org](https://www.python.org/downloads/) or `brew install python@3.12`.

Shortcuts use **⌘** where the guide says **Ctrl**. Notch and LightAct are Windows programs: on a Mac you can still PREPARE and BAKE a Notch project and export a LightAct project copy, then open them on the Windows machine — NOTCH BRIDGE's TEST LIVE and RENDER need Notch on the same computer.

### Download the models in Settings

**Do this before your first stem or lyrics job.** The app installer does not finish the stem and lyrics environment for you. Selecting the optional Python component in the installer supplies Python; you still need the following step inside StruKture.

1. Connect the computer to the internet and make room for several gigabytes of downloads and installed files. The larger lyrics model and its supporting libraries make the total substantially larger than the small stem-engine description alone suggests.
2. Open the **⚙ Settings** gear in the top bar.
3. Choose **MODELS & PROJECT**.
4. Scroll to **STEM ENGINE**. The **PulseNet model** selector above it is a separate feature; continue down to the installation controls.
5. Press **⬇ INSTALL STEM ENGINE**. If the environment is already ready, the same action is called **⬇ REINSTALL STEM ENGINE**; use it to repair the environment or add missing lyrics components and models.
6. Keep StruKture open and let setup finish. The progress row names the current phase and shows the latest installer output. Stages include creating the Python environment, installing PyTorch, installing Demucs, downloading its model, installing the lyrics engine, downloading transcription models and downloading the word-timing aligner. On an NVIDIA machine, setup installs PyTorch for the GPU and tests a separation on it [0.52.2] — see [Stems on an NVIDIA GPU](#stems-on-an-nvidia-gpu-0522) — and also attempts to install CUDA libraries for lyrics.
7. Wait through **CHECKING…** after the installation phase. The app verifies the stem environment and reads the available lyrics components.
8. Complete the readiness checks below before going offline or preparing a large set.

The installer creates an environment specifically for StruKture under `%LOCALAPPDATA%\StruKture\stem-engine`. You do not need to activate it in a terminal or install Demucs by hand. **Engine folder › REVEAL** opens that folder. This location is separate from **StruKture home**, which contains your projects and song library.

The progress percentage marks setup stages. A large model can take a long time within one stage, so a stationary percentage by itself does not establish that setup has failed. Read the phase and the output beneath it. **CANCEL** stops the operation and its downloads, then checks what is there: an engine that worked before stays READY. While a package is being exchanged it first waits for the new one, up to a minute or two for PyTorch, and the progress line says so [0.64.0]. Use **INSTALL STEM ENGINE** again when you are ready to continue.

### What the download installs

| Component | What it enables | Normal setup behavior |
|---|---|---|
| Demucs and `htdemucs` | Separate a song into DRUMS, BASS, VOCALS and OTHER audio files | Installed for every machine; the model is about 80 MB. PyTorch for CUDA (about 3 GB) when an NVIDIA GPU passes a test separation [0.52.2], otherwise the CPU PyTorch (about 200 MB). |
| DeFormer [0.67.0] | A second way to make stems: OTHER opens into guitars, piano, keys, strings, wind and more | Not part of this setup. **⬇ INSTALL DEFORMER** adds it afterwards, about 800 MB. See [DeFormer](#deformer--other-opens-into-its-instruments-0670). |
| faster-whisper `base` | Lightweight lyrics transcription fallback | Downloaded for every machine; roughly 150 MB. Singing can produce rough results. |
| faster-whisper `small` | Another faster transcription option | Downloaded for every machine; roughly 480 MB. |
| `distil-large-v3` | The preferred automatic transcription choice on a CPU-only machine when installed | Downloaded when setup does not detect an NVIDIA GPU; roughly 1.5 GB. This distilled model is for English. |
| `large-v3` | The preferred automatic transcription choice when CUDA is available | Downloaded when setup detects an NVIDIA GPU; roughly 3 GB. The lyrics worker can use the GPU. |
| wav2vec2 word-timing aligner | Time every lyric word — transcribed or pasted — to the vocal audio | Downloaded separately from the transcription models; roughly 360 MB. It is selected automatically and is not a choice in the Lyrics model dropdown. The supplied aligner is based on English speech. |
| NVIDIA CUDA libraries | GPU processing for the lyrics engine when supported | Attempted on NVIDIA machines; setup describes roughly 900 MB of libraries. |
| PulseNet | Optional model-based live audio lanes | The official builds carry no trained model: choose FILE for a model of your own. It uses the separate OFF / BUNDLED / FILE selector and does not install Demucs or lyrics models. |

These are approximate model sizes from the setup process, not the total installed footprint. Python packages, caches and separated song audio add more storage. No GPU is required for the basic app or for stem separation, which falls back to the CPU. A detected NVIDIA card, a GPU the stems run on and a usable lyrics GPU are separate facts: check the **Stem engine** row and the **Lyrics engine** row for **GPU** or **CPU**.

### Stems on an NVIDIA GPU [0.52.2]

On a computer with an NVIDIA graphics card, **INSTALL STEM ENGINE** installs PyTorch for the card instead of the CPU PyTorch, then separates eight seconds of noise on it. The GPU PyTorch is kept only when that test separation works; otherwise setup installs the CPU PyTorch and says why. Separating on the GPU is about ten times faster: a four-minute song separates in about five seconds on an RTX 5090 laptop, against about fifty on its 24-core processor. StruKture's own steps after the separation (waveforms, the instrumental, the manifests) take the same time either way.

- **Already installed?** Run **⬇ REINSTALL STEM ENGINE** once. It replaces the CPU PyTorch with the GPU one (about 3 GB to download) and leaves your lyrics models where they are.
- **Which build**: setup reads the card and its driver with `nvidia-smi` and picks the newest PyTorch build both support — CUDA 12.8 for a driver that supports CUDA 12.9 and an RTX 50 card, CUDA 13.0 or 13.2 for newer drivers, CUDA 12.6 for GTX 900 and 1000 series cards. A driver that is too old for any build keeps the stems on the CPU; update the NVIDIA driver and reinstall. The newest drivers name their CUDA version differently, and setup read them as having none: on such a computer run **REINSTALL STEM ENGINE** once more [0.64.0].
- **Still CPU?** Settings says why beside CPU: the driver is too old or did not answer, the card is too old, or the GPU PyTorch did not install or failed its test [0.64.0].
- **Where the stems run**: **Stem engine** reads **READY · demucs … torch … · GPU · <your card>** or **· CPU**, and the LOG says the same when the engine is ready and when each **Create stems** starts. A CPU line followed by a reason (for example *the GPU did not run: …*) means the PyTorch build has no kernels for this card.
- **Stems run on** appears below **Stem engine** when the engine has a GPU. **auto** uses it; **CPU** keeps the next separations off the graphics card — for a show computer whose GPU drives Notch, Unreal or TouchDesigner while you prepare songs. The choice is remembered on this computer.
- **If the GPU fails** during a separation (a driver update, another program holding the card's memory), StruKture separates that song again on the CPU straight away. The LOG warns *Demucs failed on the GPU, so the stems were separated on the CPU* with the reason, and the song's track manifest records `device` and `gpuFailure`.
- The stems from the GPU and the CPU differ by less than two separations on the CPU differ from each other (Demucs shifts each run at random), so stems you already made stay valid.

### DeFormer — OTHER opens into its instruments [0.67.0]

DeFormer is Meta's stem separation model. It gives the same DRUMS, BASS, VOCALS and OTHER as Demucs, and it also hears what is inside OTHER: electric guitar, acoustic guitar, piano, keys, strings, wind, pitched percussion, sitar and sound effects. Demucs stays the default, and nothing changes until you choose DeFormer.

1. Get **Stem engine** to **READY · … · GPU** first: DeFormer runs in it, and needs an NVIDIA GPU. Without one the **DeFormer** line says **NEEDS AN NVIDIA GPU**.
2. In **Settings › MODELS & PROJECT**, press **⬇ INSTALL DEFORMER**. It downloads about 800 MB, once, from Meta's pages on GitHub and Hugging Face, and checks each model before it is used. **✕ CANCEL** stops it; a model that finished downloading is kept for the next try. **⬇ REINSTALL DEFORMER** without internet leaves the one you have as it is.
3. When the **DeFormer** line says **READY**, choose **Stems made by › DeFormer · medium** or **DeFormer · small**, there or in the list beside **CREATE STEMS** in the STEMS panel: it is one choice in two places. Medium scores higher in Meta's own test; small is the lighter one. The choice belongs to this computer and applies from the next **Create stems**.
4. Press **CREATE STEMS** (or **↻ CREATE AGAIN**), then open **▸** on **OTHER** in the STEMS panel.

- **It runs on this computer.** After the download DeFormer works offline: no song, name or usage report is sent to Meta or anyone else. The download itself is an ordinary one from GitHub and Hugging Face.
- **NVIDIA GPU only.** On a CPU one song takes hours, so StruKture does not offer it. With **Stems run on › CPU**, Demucs makes the stems and the LOG says so. A DeFormer run that fails on the GPU stops with the reason; it is not started again on the CPU.
- **Close what uses the graphics card first**: Resolume, Notch, Unreal, TouchDesigner. DeFormer stays inside the graphics memory that is free when it starts; when that is too little it stops and says **the GPU ran out of memory**, with how much was free. Medium needs about 10 GB free, small about 7 GB.
- **It takes its time.** On a laptop RTX 5090, a song of 5:19 took 11 minutes with small, from **CREATE STEMS** to done: 9 to separate it and 2 to check and index the files. Expect 20 to 25 minutes with medium.
- **If the computer restarts during a DeFormer run**, DeFormer leaves the GPU alone from then on, so a second song cannot take the computer down again. **Create stems** then says that the computer restarted in the middle of the last run. Choose **Stems made by › Demucs**, or update the graphics driver and press **⬇ REINSTALL DEFORMER** to let it try again. DeFormer is far more work for the graphics card than Demucs: try it on one song well before a show.
- **The licence is Meta's**: DeFormer's code and models are for non-commercial use (CC BY-NC 4.0). They are not part of StruKture or its installer; you download them from Meta yourself.
- **To remove it**, choose Demucs again, close StruKture and delete the `deformer` folder inside the **Engine folder**. Stems it made stay with their songs.

### Verify that stems and lyrics are ready

Check each of these in **Settings › MODELS & PROJECT**:

1. **Stem engine** says **READY**, followed by its version and **GPU · <card>** or **CPU** [0.52.2]. That verifies the stem environment; it does not by itself prove that all lyrics downloads succeeded.
2. **Lyrics engine** shows a faster-whisper version, **CPU** or **GPU**, and installed model names. If it says **not installed**, **models: none**, or **REINSTALL STEM ENGINE**, complete setup again while connected to the internet.
3. **Lyrics model** is available and offers **auto** plus the installed transcription models. Leave it on **auto** for a first run. The aligner is separate and intentionally excluded from this list.
4. Import one song with **SET LIST › + Add songs to set**, run **⋯ › Create stems**, and confirm that **STEMS** reports actual separated stems and lets you audition an isolated instrument.
5. Open **LYRICS**, press **GET LYRICS**, and confirm that a transcript and timed words arrive. Listen to a few phrases to check the result.

This small trial proves more than an installation progress bar. The setup script can finish with warnings about individual model downloads. In particular, Demucs may retry its missing model on the first separation, while the lyrics worker requires installed local models and does not download them during transcription. Run the trial while the machine still has internet access.

**Before you take the show offline, finish model setup and test real separation and lyrics on this computer.** A copied project or imported show package does not install the machine's private Python environment or its models. Already exported stem audio can travel in a package when you include it, but creating new stems or lyrics on the receiving computer still requires the appropriate environment.

### Choose the lyrics model

Use **Settings › MODELS & PROJECT › Lyrics model**, or the model selector in **LYRICS**. The choice is remembered on this computer.

**auto** chooses from the transcription models that are actually installed. With a usable CUDA device it prefers `large-v3`; on CPU it skips the full `large-v3` and `medium` in the automatic ranking, preferring `distil-large-v3`, then `small`, then `base`. An explicit installed choice lets you run that model instead.

For an English song on CPU, begin with auto and check that it names `distil-large-v3`. For a non-English song, choose an installed multilingual transcription model such as `small`, `base` or `large-v3` as appropriate to the machine; the English distilled model is a poor fit. Singing, backing vocals, effects and long instrumental gaps still need review. Correct the words and timing before using lyrics as show cues.

Changing the selector affects the next transcription; it does not rewrite lyrics that already exist. Use the LYRICS rescan controls when you want another pass, and save useful work before replacing it.

### Understand the model status messages

| What you see | What it means | What to do |
|---|---|---|
| **not checked** or **installed · not verified** | The app has not finished a check in this session | Press **CHECK ENGINE**. |
| **CHECKING…** | The environment is being verified | Wait for the final status. |
| **NOT INSTALLED** | The required environment is absent or failed its check | Press **INSTALL STEM ENGINE** with supported Python available. |
| **INSTALLING …** | Setup is running | Read the phase and latest output; keep the app open. |
| **ERROR …** | Setup encountered a failure | Read the message and the output in Settings; resolve the named issue and run setup again. |
| **DeFormer** says **ERROR …** [0.67.0] | Its download was cut short, or a downloaded file is damaged | Restore internet access and press **⬇ INSTALL DEFORMER** again. Demucs works meanwhile. |
| **READY** but lyrics are missing | Demucs is ready, but lyrics dependencies or downloads are incomplete | Press **REINSTALL STEM ENGINE**, then inspect **Lyrics engine** again. |
| **desktop app only** | You are using a browser preview without the native engine | Run the installed Windows desktop app for real separation and native capture. |

**RE-CHECK ENGINE** verifies and rediscovers the environment; it does not download missing components. **REINSTALL STEM ENGINE** runs setup again. The installer reuses an existing Python environment and skips transcription models that already have the expected local files and hash sidecars. An environment that no longer works — setup was cut short, or the Python it was made with was uninstalled — is repaired in place, and the models in it stay [0.64.0]. If a job reports a model hash mismatch, keep that exact error for troubleshooting; a re-check alone does not repair corrupt files.

If setup says **Python 3.10–3.12 was not found**, install a supported version through the StruKture installer or your existing Python setup, make it available to the app, reopen StruKture if needed, and run **INSTALL STEM ENGINE** again. If the error names a failed package or model download, restore internet access and retry. Read the installation output in Settings as well as the **LOG** panel's stem-engine messages when requesting help.

### Repair an incomplete or corrupt lyrics download

If Lyrics engine lists no usable transcription model, restore internet access and run **REINSTALL STEM ENGINE**, then **RE-CHECK ENGINE**. Read the output for the named model that failed. A transcript job never downloads a missing lyrics model for you.

If a job reports a **hash mismatch** for a particular local lyrics model, the installer can skip it while its files and hash sidecar still exist. To force a fresh copy:

1. Note the exact model folder named by the error and open **Engine folder › REVEAL**.
2. Close StruKture. In the engine folder's `models` directory, move that one affected model folder and its matching `.sha256` sidecar into a backup folder outside `models`. For example, the pair for small is `faster-whisper-small` and `faster-whisper-small.sha256`.
3. Reopen StruKture with internet access and run **REINSTALL STEM ENGINE**. Setup can now download that model again and create a new hash sidecar.
4. Run **RE-CHECK ENGINE**, verify the model appears, then retry a short lyrics job.

This procedure is for a named transcription or aligner model under the managed environment's `models` folder. If the error names another location or dependency, use that error and the setup output when asking for help rather than moving the whole environment.

### PulseNet is a separate optional live model

The **PulseNet model** row in the same Settings tab controls how live analysis lanes are produced:

- **OFF** uses StruKture's DSP analysis lanes and is the default.
- **BUNDLED** loads the Seed 31 network bundled with the app for the LOW, MID, HIGH, ENERGY, BASS, VOCAL and OTHER lanes when native live capture starts. The official builds, from 0.62.0, carry no bundled model: there **BUNDLED** shows greyed out with *No bundled model in this build — choose FILE*, a project saved with BUNDLED keeps the choice and runs PulseNet OFF, and SHOW CHECK › PROJECT says so (**PulseNet BUNDLED — not in this build**).
- **FILE** uses a compatible native GRU model file that you choose.

To try the bundled model in a build that has one, choose **BUNDLED**, open **REALTIME**, start **CAPTURE**, and return to Settings to look for **LOADED**, its version, source and artifact hash. Before capture starts, the status can say **loads when a capture starts**. A selected file path alone does not mean the model loaded. After changing PulseNet settings, stop and restart REALTIME capture and verify the new status. A running LIVE ANALYSIS session restarts its capture automatically for these changes.

Keep **Model onset / drums** off for show use. That control is marked **EXPERIMENTAL**: the bundled model's onset and drum lanes did not pass acceptance, so the normal DSP detectors remain the default even while PulseNet drives the other lanes.

### Choose where your work lives

**Settings › MODELS & PROJECT › StruKture home** identifies the folder holding `Projects\` and `Songs\`. Use **CHOOSE** to select the home for this device and **REVEAL HOME FOLDER** to inspect it. Choosing another home points the app at that location; use a project package when you need to transfer a show and its assets.

The app normally **autosaves two seconds after an edit burst** once the project has a save location and keeps a rolling `.bak` of the previous project save. **Current project** reports its path and whether it has unsaved changes. **Ctrl+S** saves immediately, **Ctrl+Shift+S** saves as, **Ctrl+O** opens, and **Ctrl+N** returns to the new-project workflow. **File › Open Recent** lists recent projects. A `.bak` is a previous save, not a complete portable backup of the original audio and stem files. A save that fails (a full disk, a file another program holds) is tried again by itself, after 4 seconds and then at most a minute apart, until it goes through; the show stays marked unsaved meanwhile. Closing StruKture, Open, Open Recent and New write what is still unsaved first, and ask only when that is not possible (Autosave off, or the save fails) [0.64.0].

### First song walkthrough

1. Finish the model checks above, then close Settings.
2. Open **SET LIST › + Add songs to set** and choose a song from disk. Use the picker for a file you intend to reopen later; direct Explorer drops may need relinking. Drag a row to change the order: the pink line shows where the song lands — above a row over its upper half, under it over its lower half [0.64.2].
3. Wait for **ANALYZING…** to finish. The first song in an empty set becomes the active song.
4. Choose the **ANALYZE** workspace or open **TIMELINE**, **WAVEFORM** and **ANALYSIS** with **+ PANEL**.
5. Play with **Space**. Confirm that the music output is correct. If the file contains music on one side and LTC on the other, choose its music side with the song's **L / ST / R** chips before continuing.
6. Inspect the BPM, beats and sections. Fix the grid before you build tightly timed show programming; the detailed grid workflow is in the tempo chapter.
7. Choose the song's **⋯ › Create stems**, open **STEMS**, and audition the real VOCALS stem when separation is complete.
8. Open **LYRICS › GET LYRICS**. Review a few lines and seek by clicking a timed word.
9. Put one cue at a musical change with **M**, give it a useful name in **CUE SHEET**, and add your first note or parameter curve using the guided workflows later in this guide.
10. Press **Ctrl+S**. If the show will leave this computer, use **File › Export Package…** and decide whether to include the separated stems.

**A successful first session ends with audible playback, a checked grid, real separated audio, reviewed timed lyrics and a saved project.** You can then expand the set and add external control one connection at a time.

---

## 2. The window

**Menu bar** [0.17.45]: File (new, open, recent, save, preferences), **Edit** (Undo, Cut, Copy, Paste and Select All act on what is in front — keys in KEYFRAMES, notes in SIGNAL NOTES, the text field you are typing in, or text selected on the page; **Redo** brings back what Undo took, while nothing in the song has changed since [0.24.0]; **Keyboard Shortcuts…** lists every key) [0.23.1], **View** (every workspace tab, your saved layouts included, the active one ticked, then Set List and Settings), Transport (play / pause, stop, go to start) and **Help** (User Guide and Release Notes in your browser, Keyboard Shortcuts, Troubleshooting Log, **About StruKture** — the version and build number, with COPY VERSION for a bug report; the S in the top bar opens it too). From 0.62.0 About also says StruKture is free software under the AGPL-3.0, shows the live-show notice (use at your own risk: test on your own rig and have a backup plan), and has **SOURCE** (StruKture's source on GitHub) and **THIRD-PARTY NOTICES** (the [Open-source notices](#open-source-notices) below). The WEB REMOTE page and the OSC viewer page link the source too, and every release's notes end with the same notice.

**Top bar.** Song name · format · length · BPM · ANALYZED, the **SHOW** chip (SHOW · OK / NEEDS ATTENTION / NOT READY — [SHOW CHECK](#show-check--is-the-show-ready)'s verdict on the open show; click it for the SHOW CHECK panel) [0.39.0], then the **workspace tabs** (STUDIO, ANALYZE, REALTIME, PERFORM, KEYFRAMES and, from 0.59.0, CUES and DJ), **+ PANEL** (add any panel to the current workspace), **SET LIST** (the drawer with your songs and your [fillers](#filler-slots--punt-when-a-track-has-no-visuals-0580) [0.58.0]) and the **⚙ Settings** gear. **The bar fits any window** [0.59.10]: when it is short of room it shortens itself step by step — the MCP chip, then the SHOW chip (its dot keeps the verdict's colour), the song name, the BPM and status labels, then + PANEL, SET LIST and HELP down to their signs — and only then do the workspace tabs that still do not fit go into **» +N** at the end of the tabs: click it for them. The tab you are on always stays in the bar, and ⚙ is always on screen. In Settings, **⛶** in the header fills the window with the dialog and **⧉** brings the dialog size back (double-click the header does the same; remembered per device) [0.17.44].

The workspace tabs arrange the tools; they do not change which song you are editing. A song you select in SET LIST supplies the analysis, notes, keys, lyrics and cues shown by the panels; a filler you start there supplies its own loops and routes the same way.

| Workspace | What it opens | Good starting point |
|---|---|---|
| STUDIO | TIMELINE, SIGNAL NOTES, CURVE LAB | Understand a song and place timed effects. |
| ANALYZE | TIMELINE, ANALYSIS, STEMS, MIDI | Inspect frequency bands, separate audio and inspect detected notes. |
| KEYFRAMES | TIMELINE, KEYFRAMES, GENERATOR, MOODS | Program continuous parameter animation. |
| REALTIME | LIVE ANALYSIS, REALTIME, ROUTING, TIMECODE | Run live input analysis and connect its outputs. |
| PERFORM | PERFORM, SET TRACKER, TIMECODE | Watch the current section and the show running order. |
| CUES [0.59.0] | TIMELINE, CUE LANES, CUE SHEET, CUE CALLER | Lay a song's cues out by type, name them, and watch them called. |
| DJ [0.59.0] | DECK VIEWER, SET TRACKER, TIMECODE, CUE CALLER | A DJ set at a glance: every deck with its show clock, the set list against them, the timecode going out, the cues coming up. |

### Open the tool you need

1. Choose **+ PANEL** in the top bar.
2. Select a workflow section, or type the job you want to do. Search accepts actions as well as names: “transcribe words”, “piano roll”, “cue”, “Resolume” or “network video”. All search words need to match a panel's catalog text.
3. Click the panel, or use Down Arrow and Enter. **OPEN** identifies tools already present. Opening one already present brings it forward.
4. Resize or maximise the panel if its controls feel cramped. **HELP** or F1 opens the searchable shortcut reference; hovering a control shows its help card.

| Section | Panels |
|---|---|
| SONG & ANALYSIS | TIMELINE, WAVEFORM, ANALYSIS, STEMS, LYRICS, ESSENTIA [0.35.0] |
| SHOW PROGRAMMING | SIGNAL NOTES, KEYFRAMES, CURVE LAB, GENERATOR, MOODS, MOVE LIBRARY, CUE SHEET, CUE LANES [0.59.0]; RESOLUME BROWSER and RESOLUME TIMELINE [0.33.0] |
| LIVE & PERFORMANCE | PERFORM, SET TRACKER, DECK VIEWER [0.33.0], DECK HISTORY [0.37.0], REALTIME, LIVE ANALYSIS |
| CONNECTIONS & OUTPUT | ROUTING, MIDI, TIMECODE, DECK SYNC, OSC COMMANDS, LIGHTACT BRIDGE, NOTCH BRIDGE [0.34.0], UNREAL BRIDGE [0.41.0], BLENDER BRIDGE [0.72.0] |
| MONITORING | SHOW CHECK [0.39.0], NDI VIEWER, LOG |

### Make and keep a layout

1. Open the desired panels with **+ PANEL**. Newly opened panels may float over the workspace.
2. Drag a panel by its header. The highlighted drop area previews where it will land. Drop at a workspace edge for a full edge strip, or at a docked panel's left/right/top/bottom for a split. A centre drop on a docked panel swaps positions. Dropping onto a floating panel creates another float beside it; drop over unused workspace space to float a panel freely.
3. Drag the dividing line between docked panels to resize the split. For a floating panel, use its lower-right grip.
4. Use the header's dropdown to replace a panel in that position. Use **⛶** or double-click the header to maximise; repeat to restore. **✕** removes it from the layout and keeps its song data.
5. Dock the panels you want to retain, then right-click the workspace tab and choose **Save current layout to …**. Alternatively choose **Save as new layout…** and name your own workspace, such as LYRICS or VIDEO PROGRAMMING.
6. Switch away and back to verify that your saved layout opens as expected.

If you close every panel, choose **RESTORE LAYOUT** in the empty workspace. To recover a factory workspace you have overridden, right-click its tab and choose **Reset … to factory**. The saved arrangement is included when you save the project; device preferences such as UI scale remain local.

**Transport bar** (bottom): ▶ play/pause, **LOOP I – O** (set the loop in and out points, toggle the loop), the clock (`m:ss.ff`), the **SMPTE** readout (song time plus the song's TC offset, at the frame rate from Settings › TIMECODE), a mini waveform you can scrub, **TEMPO** (playback rate ×0.5–×1.5) and the current section name. **TIMELINE › ✎ SECTIONS** opens the structure editor (see §5); **BPM / BEAT GRID** opens [the tempo marker editor](#songs-with-tempo-changes-0160). While a [filler](#filler-slots--punt-when-a-track-has-no-visuals-0580) runs, the clock shows its place in its loop over the loop's length; ▶ and the loop points are refused and a scrub moves nothing, each with a LOG line, and BPM / BEAT GRID is unavailable — a filler's tempo is the BPM in its ⋯ and the live beat [0.58.0].

**LOG panel** (add it with + PANEL): every action, warning and job writes here, with a tag (set list, analysis, stems, lyrics, transport, mcp …). When something does not do what you expect, read the LOG first; the last 300 lines survive a restart. Help › Troubleshooting Log… opens it as a large panel.

---

## 3. Set list

Open **SET LIST** in the top bar. Start with one song so you can verify its playback, analysis, music channel, stems and lyrics before adding the rest of the show.

1. Choose **+ Add songs to set** and select one or more audio files from disk. This is the recommended desktop route because it remembers the full path to each file.
2. To import a delivery folder, choose **+ ADD FOLDER**. StruKture adds the supported audio files in that folder in name order.
3. Keep the drawer open while the **IMPORTING n / N** line works through the delivery. Each file is fingerprinted, decoded, restored from the song library if known, analysed if needed and cached. When the import is done, the song library makes its own copies of the files, in the background [0.68.0].
4. The first song added to an empty set becomes the active song. Subsequent imports work in the background without switching the workspace to each song.
5. Wait for **ANALYZING…** to clear, then click the song row to load it. The active row shows **LOADED**, and the waveform, section strip, analysis lanes and BPM appear in the workspace.
6. Press play and check that the music you hear is the intended channel. If the file has music on one side and LTC on the other, set the row's **L · ST · R** chips before making stems.

The desktop picker advertises WAV, MP3, FLAC, AIF/AIFF, OGG and M4A. The import filter also recognizes WAVE, AIFC, OGA, MP4 and AAC; a recognized extension still needs to decode successfully on the machine. If a file fails, the import continues with the other songs and reports the failures in **LOG**.

Audio with identical bytes is the same song to StruKture, even if its filename is different. A duplicate already in this set is skipped. Adding the same audio to another project restores the existing song-library work.

Drag a row by its grip to change performance order. **⇅ ORDER FROM CSV** accepts a running order as CSV or text, either one title per line or a supported title/name column. Dropping a CSV or TXT on the drawer does the same. A REAPER marker / region CSV is not a running order — dropped on a song, it goes into that song. Matching ignores common filename decoration; titles that do not match are reported in **LOG**, and songs not named by the file remain at the end in their existing order. Review the resulting order before the show.

The **✕** beside the importing line stops after the song currently being processed. Songs already added stay in the set; waiting songs are not imported.

### Desktop drag and drop

You can drop audio on the drawer. Explorer drops do not give StruKture the file's path, so the song plays the copy the song library makes of it as it is added [0.68.0]: it reopens with its audio, and stems can be made. If the copy could not be made (the LOG says why), the audio works in this session only — open the song's **⋯ › Relink audio…** and select that audio on disk. For a large delivery use **+ Add songs to set** or **+ ADD FOLDER**: a file with a path is copied faster, and the song remembers where it came from.

A REAPER project (.rpp), marker / region CSV or .mid dropped on a song's row goes into that song ([REAPER round trip](#reaper-round-trip--markers-and-regions-in-and-out)), and so does an Ableton Live Set (.als) — it opens IMPORT FROM ABLETON LIVE for that song ([Ableton Live Sets](#ableton-live-sets--a-songs-tempo-sections-cues-notes-and-automation-0530)) [0.53.0]; dropped between rows it goes nowhere, and the LOG says so.

### What each song-row action does

| Action | Result and prerequisite |
|---|---|
| **Create stems** | Separates the song's selected music channel through the managed Demucs engine. The song needs analysis, a linked disk file and the installed stem engine. See the stems workflow below. |
| **Analyze** | Loads an inactive song and analyses it if analysis is missing. An active, analysed song already has its analysis in every panel; this action does not force a new analysis pass. |
| **Extract MIDI** | Writes the detected tempo map, bass notes and KICK/SNARE/HAT hits to a `.mid`; requires analysis. This is detected musical data, so listen and inspect it before using it as an exact score. |
| **Generate cues** | Loads the song if needed and runs the automatic cue generator. It adds a VIDEO cue at the start, LIGHTING at sections, PYRO at the peak section and an AUDIO outro fade; hand-placed cues remain. Review every generated cue before enabling outputs. |
| **Import from REAPER…** | Brings a REAPER project's markers in as cues and its regions as sections — see [REAPER round trip](#reaper-round-trip--markers-and-regions-in-and-out). Not into the song that is playing. One undo step. |
| **Import from Ableton Live…** | Brings in the stretch of an Ableton Live Set the song was bounced from — its tempo, sections, cues, TC offset, MIDI notes and automation; a dialog shows each part first — see [Ableton Live Sets](#ableton-live-sets--a-songs-tempo-sections-cues-notes-and-automation-0530). Loads the song first; not into the song that is playing. One undo step, the TC offset in it. [0.53.0] |
| **Export for REAPER** | Writes the song's cues as REAPER markers and its sections as regions — a .rpp with the audio and tempo, a marker CSV and a .mid — into the song's Reaper folder. |
| **Set TC offset** | Opens the song's show-clock start time in `HH:MM:SS:FF`. This determines the song's SMPTE readouts and position when following incoming timecode. |
| **Read timecode (LTC)** | Looks for LTC in the first 20 seconds of the opposite channel, or either side while the song is set to ST. It sets the show-clock time at the file's first sample and reports rate mismatches in LOG. |
| **Reveal folder** | Opens this song's own library folder in File Explorer, including its stems, MIDI and lyrics artifacts. |
| **Relink audio…** | Selects a replacement path, loads the audio and analyses it again. A changed fingerprint is accepted with a warning while notes, keyframes and cues are kept, and the song's library folder follows it to its new identity — the same bytes keep their cached analysis; other bytes lose the caches made from the old audio. When the replacement has a different duration, its stems and AS capture belonged to the old cut and are detached (their files stay in the folder): check alignment and run **Create stems** again. Relinking onto audio already in the song library merges the two — this song's work wins, the library's fills what it lacks — and that folder's AS capture loads, so a new capture adds to it. A song's identity always names its audio: relinked onto a file another song of the set already plays, it gets an identity of its own for that audio, which it keeps after a save and reopen, in any set order. A library record of other audio under the file's identity (left by an older build) is never used or written over — this song's work goes in a folder of its own. ● AS CAPTURE pauses for the song while the relink runs. When a `song.json` the song library cannot read (locked by sync or a virus scan, online-only while the computer is offline, empty or damaged) may be the record of this song or of the new file — its folder is named like either, or its other files name their audio — the relink is refused and nothing changes: the LOG line and SHOW CHECK name the file, and **SHOW FOLDER** opens its folder. Make it readable (close the program holding it, make it available offline, or put its `song.json.bak` back as `song.json`), then relink. Every other song relinks as usual. |
| **Remove from set** | Removes the row once the song's work is written to the song library, where **+ FROM LIBRARY** brings it back. When it cannot be written (a `song.json` the library cannot read may be this song's), the song stays in the set and the LOG says why — its work is still in the show. A song without a fingerprint has no library record and is removed at once. |

### Music on one side, timecode on the other

For an ordinary stereo master, use **ST**. For a client file with music left and LTC right, use **L**. For music right and LTC left, use **R**. The selected music side plays as mono and drives the song analysis. StruKture checks stereo files for LTC when decoding them and can set the music side and TC offset automatically; always verify the selected side by listening.

Changing the music-channel chip runs a new analysis for that side while preserving your notes, keys, cues and section work. Stems made from the previous choice become **REDO · CHANNEL** in the song menu. Run **Create stems** again, or use **LYRICS › RE-SCAN**, which rebuilds stale stems before transcribing. Do this before relying on the vocals for a lyric show.

### FILLER slots — punt when a track has no visuals [0.58.0]

A **FILLER** is a set-list entry that is not a song: a look to punt with when the DJ plays a track you have nothing programmed for. It has no audio. Its look is its own ROUTING routes on the realtime sources, a few bars of KEYFRAMES loops that run on the beat, a MOODS setting, and a cue for each app in Settings › TRANSPORT — a LightAct FILLER timeline, a Resolume column. Make a few — **FILLER CHILL**, **FILLER PEAK** — and switch between them during the show.

**Make one**

1. **SET LIST › + FILLER** adds **FILLER 1** at the end of the set list: 4 bars at 120 BPM, three empty lanes. The first filler is the **DEFAULT** (★) — the one DECK SYNC falls back to. Drag its row like a song's to place it. There is no undo for it: **✕ REMOVE** in its ⋯ takes it out.
2. Click its row: it starts (the drawer closes). While it runs, ROUTING and KEYFRAMES are its own, as they are a song's while that song is loaded.
3. **ROUTING › + ROUTE** pins a route to the filler — its chip reads **FILLER** — and it sends only while that filler runs. Route the realtime sources: **RT·** (the capture), **BAND·** (LIVE ANALYSIS), **DECK·LOW / MID / HIGH / LEVEL / HIT / BEAT / BAR**, **ESS·** (ESSENTIA LISTEN), a plugin's lanes. Every-song (**ALL**) routes keep sending during a filler as they do during any song.
4. **KEYFRAMES** shows the filler's loop, one section called **LOOP**: key its lanes, fill them with the **GENERATOR**, **CURVE LAB** or the **MOVE LIBRARY**, and route them as **KEY·** sources. A generator that follows a song's audio has nothing to follow here — use the pattern ones. **PHASE·BEAT** and **PHASE·BAR** read the filler's beat.
5. **⋯** on its row: **NAME**, **LOOP** (1, 2, 4, 8 or 16 bars), **BPM** (the tempo its lanes are drawn at, and the one it runs at when there is no live beat) — change either while it runs and the transport bar's length follows — **DEFAULT**, **MOODS** — **TAKE** stores the MOODS faders as they are now; when the filler starts they move there, and when it ends they go back to where they were — **CUE** (below), **▶ START** / **↩ SONG**, **⧉ DUPLICATE** (its loops, notes, routes and moods under a copy — the copy's routes keep their addresses, so a receiving app drives the same parameters with the copy's loops; ↺ on a route's address gives it the copy's own), **✕ REMOVE** (with its own routes, cues and learned MIDI button; no confirmation) and **? GUIDE**, which opens this section in the USER GUIDE. Every control there has a hover card.

**The beat it follows.** While a filler runs, StruKture's transport is stopped and holds no audio. The filler's clock runs instead and plays its loops. The clock follows, first that has one:

- the deck DECK SYNC follows, while it plays — its BPM at its pitch and its rekordbox beat grid, so a 4-bar loop restarts with the track's phrases;
- **Ableton Link**, following a session with another app in it — its tempo and its bars;
- **ESSENTIA LISTEN**'s tempo and beat (no downbeat: the loop counts its bars from the beat it started on);
- the capture's own tempo;
- otherwise the filler's own BPM, free-running — also how you rehearse a loop with nothing playing.

A change of source keeps the loop going: the tempo and the beat move to the new source, and it goes back to bar 1 only when the new source says where bar 1 is. PERFORM's header shows the filler, its bar in the loop and what it follows (`bar 2/4 · DECK 2 · 126.0 BPM`). One LOG line says each change of source. While a filler runs, its place in the loop is the playhead: a key put or pasted at the playhead, or a move MOVE LIBRARY places at its **PLAYHEAD**, lands there, an OVERRIDE grabbed on a ROUTING row starts at the value the row shows, and the MCP's `get_route_values` and `lane_values` read the loop there.

**Punt.** A click on a filler in SET LIST, SET TRACKER or PERFORM's **FILLERS** starts it; a click on the one running does nothing. So does a learned MIDI button — right-click the row or the PERFORM button and press a pad (a note) or a button (a CC, taken as it rises through 64); right-click again or Esc cancels the learn, and shift-right-click unbinds (with nothing bound, it starts a learn). The MCP's `start_filler` and the WEB REMOTE's SET LIST tab (double tap) start one too. The switch is a cut: the next send carries the filler's routes and loops. Its loop is already on the beat, so nothing waits. Crossfades are the apps' own: Arena's column transition, LightAct's timeline fades. **↩ SONG** (PERFORM, the ⋯, a learnable MIDI button) goes back to the song that was playing before the filler. A punt while a song is still loading wins: the song is not made active over the filler.

**While a filler runs** — and, where it says so, after PANIC stopped it while it is still the set list's active entry:

- **PLAY** — Space, the transport's ▶, the Transport menu, the MCP — is refused with a LOG line, also after PANIC: a filler has no song to play. Pick a song in SET LIST to play it; after PANIC, a click on the filler starts it again.
- **The playhead does not move.** A press or a drag on KEYFRAMES' band, ruler or lanes, on SIGNAL NOTES or on the transport's mini waveform, a CUE QUEUE row in PERFORM, the MCP's seek — each is ignored with a LOG line, also after PANIC: a filler plays on the live beat and has no playhead to move. DECK SYNC, TC FOLLOW and BACKUP still move the transport.
- **Loop points** — I, O, L, the transport's ↻ LOOP, the MCP's loop — are refused with a LOG line, also after PANIC: a filler loops its own LOOP bars (its ⋯); loop points belong to songs. (SHOW CHECK's **LOOP OFF** still switches a song's loop off.)
- **Cues** — **M** (a cue at the playhead), CUE SHEET's **+ MARK**, **GENERATE** and **FROM REAPER**, a double-click on TIMELINE, the MCP's `add_cue` and `import_reaper` — are refused with a LOG line, also after PANIC: a filler has no cues, and CUE CALLER calls the songs' cues.
- **Page Up / Page Down** in KEYFRAMES, with Shift too, move only the view, as while playing.
- **F**, **Ctrl-V**, **PASTE**, KEYFRAMES' right-click *at the playhead* items and MOVE LIBRARY's **PLAYHEAD** act at the filler's place in its loop.
- **BPM / BEAT GRID** is unavailable, also after PANIC, and its hover says why: a filler's tempo is the BPM in its ⋯ and the live beat. The other ways in — **+ BPM**, a BPM strip, WAVEFORM's ◂ ▸, **ALIGN KICK** and **ON GRID**, the MCP's grid tools — are refused with that LOG line.
- **PANIC** stops it: its stop cue goes out and its MOODS faders go back, then every route goes to 0. The filler stays the set list's active entry, not running — PERFORM's header reads *filler · not running*. **DECK SYNC FOLLOW** then holds: it starts and brings back nothing until the followed deck plays another track, or you start a song or a filler.
- **TC FOLLOW**: a filler you start by hand holds it until the incoming timecode reaches another song, as DECK SYNC's hand hold does.
- **✕ REMOVE** in its ⋯ forgets its learned MIDI button too.

**KEYBOARD SHORTCUTS** (HELP or F1) lists these keys and gestures under **FILLERS**.

**DECK SYNC falls back to it.** With **DECK SYNC › FOLLOW** on and **FILLER** lit in its bar (FILLER FALLBACK, on by default), a track that is not in the set list starts the **DEFAULT** filler instead of pausing the show. A player that has not said what it plays yet, or is still sending the rekordbox track's details, gets up to a second and a half first, so a set-list track whose title is still on its way does not start the filler. A set-list track coming on air brings its song back, followed as always. A filler you start by hand holds FOLLOW until the deck plays another track: punt over a programmed song for a drop, and FOLLOW takes over again at the next track. A track that is not in the set list never swaps a running filler for the default. Leave the default by hand (↩ SONG, a click on a song) and FOLLOW does not start it again for that track — the next track that is not in the set list starts it again. PANIC holds FOLLOW too: after it stops a filler, nothing starts or comes back until the deck plays another track, or you start a song or a filler. Without a filler in the set list, FOLLOW pauses as before.

**The TRANSPORT cue.** Settings › TRANSPORT › an app's **▾ ADDRESSES** lists the fillers under **FILLER CUES**, and the filler's ⋯ › **CUE** has the same fields. The address goes out when the filler starts, with the app's own argument:

- type the address for that filler: an Arena column `/composition/columns/3/connect`, a LightAct timeline `/la/playctrl/timeline/7/play`. A field you typed in and emptied again sends nothing to that app — **↺** beside it brings the default back;
- left empty, an app with **PER-SONG** on gets its own `{song}` address with the filler's value or name. FILLER CHILL becomes `/la/playctrl/timeline/fillerchill/play`; name the timeline's addresses in LightAct that way and nothing needs typing. A Notch app with PER-SONG takes the layer typed for the filler, then its play;
- any other app gets nothing for a filler: a QLab GO or a TouchDesigner play would start a timeline the filler does not have.

A LightAct row set to **API** has no cue addresses: the filler plays the timeline of its own name, or the one picked for it under **▾ SONGS**, from the start and once through, and stops it when it ends.

When the filler ends, an address typed for it that ends in …/play sends the same address ending in …/stop — a LightAct timeline stops; with nothing typed, a PER-SONG app gets its own `{song}` stop with the filler's value or name. At a punt the song's own way out goes first and the filler's cue last, so the cue is the last thing its apps hear. An app an address is typed for in that filler is handed to it: at the punt it gets no pause or stop of the whole app from the song — a PER-SONG app's song-change stop included — as QLab's /stop or Resolume's tempo pause would undo the filler's cue; only a stop aimed at the song's own target (a `{song}` stop, or one typed for that song) still goes first. LightAct is never handed: its pause and stop name the song's timeline, so the song's timeline halts — timeline 1 with PER-SONG off — and the filler's plays after it. The apps not handed to it, an emptied field's among them, get the song's pause or stop as at any song change. **TC CHASE** mutes the PER-SONG defaults, not an address typed for a filler: that names the filler's own timeline. While a filler runs, the apps' tempo (Arena's tempo controller, a BPM address) follows the filler's beat.

**Timecode.** A filler has no TC offset. MTC and Art-Net timecode hold where the song before it stood, never 00:00:00:00, so an app chasing them does not locate to the top of the show. LTC from this page stops while a filler runs. TC FOLLOW never picks a filler, and a filler you start by hand holds TC FOLLOW until the incoming timecode reaches another song, as DECK SYNC's hand hold does.

**What it is not.** A filler is never matched to a deck's track, analysed, sent to the song library or packed with audio in a package: it lives in the show file (schema 11). Opening a show never starts one; the set list's first song loads instead. SET TRACKER shows fillers without a TC and leaves them out of NEXT and the count; a click on the running filler's row does nothing there, as in SET LIST. CUE CALLER calls the songs' cues: while a filler runs it says so and goes on with the next song. SHOW CHECK flags a filler that would change nothing (no route of its own, no keyed lane a route reads, no TRANSPORT cue, no moods) and a filler's routes gated on the song's beat grid, and says when FOLLOW has no filler to fall back to.

Not in this release: BEAT GATES on the song's grid (ON·BEAT, ON·BAR, REPEAT, MIDI NOTE gates) stay closed while a filler runs — gate on a deck (DECK· sources) instead. The NOTCH, UNREAL, BLENDER and DISGUISE BRIDGEs do not play a filler's loops — route them. Ableton Link LEAD shares nothing new while a filler runs: the session keeps its tempo.

---

## 4. The song library

Every fingerprinted audio file gets a folder beneath **StruKture home › Songs**. Its `song.json` records the work and source metadata; `analysis.json` stores the reusable analysis. The library identity comes from the audio bytes, not the display title. Renaming a file does not make it a new song when its bytes remain the same. A copy of a song folder (one made in Explorer as a backup) holds the same `song.json` — StruKture uses the folder whose path sorts first for everything the song writes, leaves the copy as it is, and names both once in the LOG.

A `song.json` that cannot be read — locked by a sync or a virus scan, an online-only file while the computer is offline, empty or damaged — holds back only the songs it may be the record of: one named like its folder, or one whose id or audio the folder's other files (`song.json.bak`, `analysis.json`) name. Until it reads, such a song gets no song folder (its analysis, AS capture and lyrics are kept for that session only), Relink audio… that would move its record is refused, and a song added meanwhile starts without its work — once the file reads, with that show still open, the two are merged and the record as it was is kept as `song.json.bak` (another show opened first keeps its own work for that song, as always). Every other song works as usual. The LOG names the file once, with the reason, and SHOW CHECK lists it under SONGS with **SHOW FOLDER**. Opening a show only ever rewrites the id inside a song's own `song.json` (an older show's song whose id named other audio); when that write cannot go through, the song keeps its old id for the session and the next open tries again.

Choose **SET LIST › + FROM LIBRARY** to list songs not already in this set. Click a song to restore its work and cached analysis. The list includes summaries of existing notes, cues and stems. If its original audio moved, the song plays the library's copy of it; only a song with no copy appears as **NO AUDIO** — use the row's **⋯ › Relink audio…**.

### The library keeps your audio [0.68.0]

Every song you add gets a copy of its original audio file in its own folder, `Songs\<song>\Source`, under the name the file had. The song goes on playing the file you picked. If that file is moved, renamed or deleted, or its drive is not there when the show opens, the song plays the copy instead of showing **NO AUDIO**, and the LOG says so; from then on the copy is the song's file. To go back to a file of your own, use **⋯ › Relink audio…**.

- **Songs you already had** get their copy the next time their show opens: one after another in the background. No copy is begun while the show plays, a filler runs, or timecode or DECK SYNC drives the show; one already under way is finished. A song whose file is already gone plays from the copy **Create stems** made of it, if its stems were ever made.
- **A relinked file** is copied too. The old copy stays beside it; a new file of the same name is kept as `<name> (2)`. StruKture never writes over a copy or deletes one.
- **Room on the drive.** A copy is as large as its file, about 50 MB for a four-minute WAV. With less than 1 GB left on the drive after it, the copy is not made and the LOG says so; the song is added all the same.
- **A new bounce saved over the old file** is not copied as that song's audio: the library keeps the audio the song was added with, and that older audio is what would play if your file went. The LOG warns about it when the show opens. Use **⋯ › Relink audio…** to take the new bounce into the song: its copy is made then.
- On a **STANDBY** computer (BACKUP) nothing is copied into song folders it already had.

Song-library work is reused across projects on this machine. When making a materially different edit for a new arrangement, verify whether you intend to reuse the same audio identity and shared work. A `.struk` project references its songs; moving the project file alone does not collect the audio and song folders. Use the package workflow when transferring a full show.

StruKture loads audio as needed and releases older decoded songs to control memory use. **Settings › MODELS & PROJECT › Songs kept decoded** offers **2**, **4**, **8**, **12** or **the whole set list**; the current default is **8**. Background preloading works forward in TC order after the active song, up to this budget. The next song can be prefetched for a switch, and the song folder has a music-channel audio cache for subsequent loads.

Use a larger budget when the show jumps frequently among songs and memory is available. Reduce it on a memory-constrained computer. The settings description estimates roughly 50 MB per four-minute song, before additional stereo or stem buffers; actual memory depends on length, sample rate, channels and loaded stems. A song not yet decoded shows **LOADING…** when selected. A missing source is **NO AUDIO**, which requires relinking rather than a larger memory budget.

### Moving a show to another computer — packages [0.22.0]

A project file (`.struk`) only POINTS at its songs: the audio is wherever you picked it, and its copy and the work on each song live in this computer's song library. Copying the project folder to another machine therefore brings nothing but ⚠ NO AUDIO. A **package** is the whole show in one file, `<Show>.strukpkg`:

- **File › Export Package…** lists the set list with sizes. It always carries the project, every song's original audio, and the song's work that cannot be made again (`song.json`, lyrics, captured performance data). **The analysis** (on by default, about 5 MB a song) saves the other computer the ANALYZING pass; **the stems** (off by default, 150–250 MB a song) travel only if you tick them — the line says how much they add and for how many songs. What travels is the separation each song USES NOW (the stem files the project points at), not every separation ever run on it: a song folder keeps the older ones, which on a real show is several times the size. A song whose stem files are no longer on the disk is named and travels without stems (separate it again to send them).

  On the other computer the stems land in the song's folder exactly as a separation there would have left them. [0.22.5: until then the dialog said “no song has stems” for every real show — it looked for stems one folder deep, and a separation puts them four folders deep; and **IMPORT A PACKAGE…** on the start screen opened its dialog BEHIND the start screen.] Caches that rebuild in seconds, MIDI exports and this computer's preferences stay home. A song whose audio is missing stops the export by name — relink it first. One package file holds up to 3.9 GB; over that the dialog says so (leave the stems out, or split the show).
- **File › Import Package…** (or **📦 IMPORT A PACKAGE…** on the start screen) shows what the package holds and where it will land on THIS computer before anything is copied: the project becomes `Projects\<Show>\<Show>.struk` in your StruKture folder, each song gets a folder in your song library with its audio under `Source\`. **A song this computer already has — the same audio, whatever its name — is used as it is: nothing of it is copied or replaced**, the project simply points at it. Nothing is ever overwritten: a project of the same name becomes `<Show> (2)`, a file that is already there is left alone and counted. Then the project opens, with no relinking.
  **An import shows every step it takes** [0.22.6] — choose the package file · read the package · look at this computer's song library · copy the files · write the project · point the songs at this computer · re-index the song library · open the project — each with a mark (waiting, running, done, failed), what it found and how long it took; the running step counts its seconds. The bar runs over the WHOLE import: the copy is its first nine tenths (“1.2 GB of 2.9 GB · 410 MB/s · bass.wav”), the rest is the project being written and opened. A step that fails is marked, says why, and the later steps stay untouched; if the host stops answering, that is said after 30 seconds instead of the dialog sitting there. When everything is on the disk but the project does not open, the message says so and where the project is — open it from the start screen. **COPY REPORT** puts the whole story on the clipboard (this app's version, the package, every step with its time, the error): paste it when you ask for help. The dialog's bottom line shows the version doing the import — **both computers should run the same StruKture; before 0.22.5 this dialog opened BEHIND the start screen, which looks exactly like “nothing happens”.** CLOSE stays available while a package is being read; only the copy itself holds the dialog, and it has CANCEL.
- What travels inside the project as it is: its OSC destinations, device names and LightAct export bindings. Check **Settings › OSC & NETWORK** and the audio devices on the other computer — they are that venue's, not this one's.
- Both directions run in the background with a progress bar and **CANCEL**. A cancelled or interrupted import can simply be run again: what already arrived is skipped.

---

## 5. Analysis, timeline and structure

The initial analysis provides a tempo estimate, beat and downbeat grid, named sections, KICK/SNARE/HAT events, bass-note estimates and continuous curves sampled at 30 frames per second. The main curves include LOW, BASS, MID, HIGH, ENERGY, VOCAL, BRIGHTNESS and DENSITY. These are useful musical control signals; review them against the song before programming a show around an exact event.

1. Open **ANALYZE** or add **TIMELINE**, **WAVEFORM** and **ANALYSIS** with **+ PANEL**.
2. Play several contrasting parts of the song: intro, first beat, vocal entry, build, drop and outro.
3. Check whether beat lines align with the transients and whether section names and boundaries describe the arrangement you intend to perform.
4. Correct the grid and tempo markers where needed; edit the section strip where automatic structure needs adjustment.
5. Tune custom frequency bands for the events you want to drive notes or outputs.

The initial analysis does not require the downloadable Demucs or lyrics models. Installing those adds true stem audio and word-timed lyrics. Real stem energy curves are derived when those files become available; drum hits and bass-note displays remain the analysis's detected event data.

### TIMELINE navigation

**FIT SONG** displays the whole song. **DETAIL** displays up to 16 seconds around the playhead. Use **ZOOM** or **Ctrl + wheel** to enlarge time; use **POSITION**, **Shift + wheel** or **Alt + drag** to pan. Ordinary scrolling moves vertically among the lanes.

**FOLLOW** keeps the playing position centered as it moves, subject to the song's edges. Zooming, DETAIL and fitting a lyric line keep your follow choice. Panning, positioning or dragging a section switches FOLLOW off so the inspected range remains stable; enable it again to return to the moving playhead.

Click or drag a lane to seek. Click a lane name to select its source for **CURVE LAB**; WAVEFORM and LYRICS have no analysis curve to shape. The arrow beside each name collapses its display without changing data or routes. Drag the divider beneath a name to resize the lane; double-click it or press Home while its divider is focused to restore the default height. Arrow Up/Down on the focused divider changes the height by 12 pixels. Lane heights are remembered on this computer.

The waveform reveals the decoded samples when zoomed in and uses the cached overview while decoded audio is unavailable. For a music/LTC delivery, the song's selected music channel is used for this inspection.

### WAVEFORM and grid alignment

The **WAVEFORM** panel provides a sample-accurate min/max view. Wheel zoom is centered on the point under the pointer. Drag the background while zoomed to pan; click to seek. At whole-song zoom, dragging scrubs the song. Dragging close to the playhead scrubs at any zoom. **FOLLOW PLAYHEAD** keeps the view moving with playback; wheel zoom or panning turns it off. The ZOOM slider also adjusts the view.

Use the grid controls after listening to a clear kick:

1. Seek near its attack and zoom enough to see the transient.
2. Choose **ALIGN KICK** to put the nearest grid line onto that attack. Hold **Shift** while choosing it to make the attack beat 1 of a bar.
3. Use **◂** or **▸** to move the entire grid earlier/later by **1/16 beat**. Hold **Shift** for a whole beat, useful when the beat is right but the bar count is displaced.
4. Read **GRID** to see the offset from the original analysis. **ON GRID n%** shows how many detected kicks align within 0.1 beat; its tooltip gives the offset evidence and proposed correction. Click it when it has a correction to apply.
5. Each alignment is one undo step. Verify the next section too; a single offset will not fix a song with changing tempo.

Grid edits change beat/downbeat positions, phase signals and the beat-based editors. Existing note and key positions are kept. **+ BPM**, a clicked BPM marker, or a double-click on the green BPM strip opens **BPM / BEAT GRID** for local tempo changes.

### Correct the song's structure

Sections label the arrangement and keep the whole song covered from its first sample to its end. Edit them before generating section-based cues or shapes.

1. Open **TIMELINE › SECTIONS** to display the floating editor, or use the section strip in TIMELINE/WAVEFORM.
2. Click a section tab or the editor's row number to seek to its start. Play across the boundary and decide where the new part actually begins.
3. Double-click a tab to rename it, press **F2** on a focused tab, or type in the editor's name field. Use names that will make sense during performance: INTRO, VERSE 1, BUILD, DROP, CHORUS 2 or your own arrangement names.
4. Drag a tab's inner edge to move a shared boundary. In the editor, type a start/end as seconds or `m:ss` for a precise position. The first start and last end are pinned to the song limits; neighboring sections adjust so the song remains continuously covered.
5. Drag the body of an interior tab to move that section without changing its duration. Its neighboring sections absorb the movement. First/last section bodies stay pinned; move their inner edges instead.
6. Enable **SNAP BEAT** to align dragged sections/edges to the beat grid. Hold **Alt** while dragging for free placement. The readout shows start, end and duration. Dragging stops FOLLOW so the view stays stable. **Esc** cancels an in-progress drag; **Ctrl+Z** undoes a completed edit.
7. To create another part, place the playhead inside a section and choose **+ SPLIT AT PLAYHEAD**, the row's split button **⊢**, or right-click the tab and choose **Split at playhead**. The new right-hand section is named from the original with “B” added; rename it for the arrangement.
8. Choose **Merge with next** or **⇣** to remove a boundary and extend the current section. **Remove section** or the row's **✕** gives the removed range to its previous neighbor, or its next neighbor when removing the first.
9. Choose a color from the tab's right-click menu, or click its swatch in the editor to cycle colors. All panels reading the structure use the edited result.

The minimum newly created section is two beats, with a floor of half a second. A split too close to an existing boundary is rejected and explained in LOG. Boundary moves are constrained so sections cannot cross. Editing sections changes labels/boundaries; it does not move the audio, cues, notes or keys.

To label the song entirely by hand, choose **CLEAR**. It replaces the structure with one **SONG** section covering the full duration; seek to each boundary and split it. **RE-ANALYZE** restores the section structure calculated from the analysis and drops manual section edits. Both operations can be undone with Ctrl+Z. This reanalysis rebuilds section labels/boundaries rather than rerunning the entire audio analysis. Regions imported from REAPER replace the sections in one undo step ([REAPER round trip](#reaper-round-trip--markers-and-regions-in-and-out)).

### Frequency bands in ANALYSIS

A band defines a frequency range and threshold. Its level and detected hits can become a **BAND·** routing source or feed **SIGNAL NOTES › AUTO**.

1. Open **+ BAND ▾** and choose SUB, BASS, LOW, KICK, LOW MID, MID, SNARE, VOCAL, HIGH MID, HAT, HIGH, AIR or CUSTOM.
2. Select the band. Rename it in the footer to describe what you are detecting.
3. Drag its left and right edges, or type **LO** and **HI**, to restrict the frequency range. Drag its center to move the range while keeping its proportions.
4. Drag the threshold line, or type **THR**, until the desired attacks cross the line. A threshold nearer 0 demands a stronger event; a more negative threshold catches quieter material too. The displayed range is −36 to 0 dB.
5. Adjust **SMOOTH** to soften the falling envelope. Recheck **HITS** and the plotted hit markers, because smoothing can change how many distinct threshold crossings are detected.
6. Play and seek through the song to check for false hits. Then generate notes or create routes from the tuned band.

You can double-click empty spectrum space to create a band there. **REMOVE BAND**, or right-clicking a band in the spectrum, removes the selected band immediately. Adding/removing a band is one undo step; Ctrl+Z restores it, including the source identity used by its routes. The last band cannot be removed. A route reading a removed band shows **MISSING** until the band is restored or the route is changed.

Bands belong to the project and are shared with **LIVE ANALYSIS**. Their spectrum builds in the background; **building spectrogram n%** is normal on the first use. The spectrogram is cached for subsequent loads. If **AUTO** is pressed before it is ready, note generation waits for completion.

### ESSENTIA — Essentia's audio features [0.35.0]

**SONG & ANALYSIS › ESSENTIA** measures the music with [Essentia](https://essentia.upf.edu), the audio analysis library of the Music Technology Group at Universitat Pompeu Fabra, the way [EssentiaTD](https://github.com/DarienBrito/EssentiaTD) measures it for TouchDesigner — inside StruKture, with nothing to install. Every feature it measures is also a **ROUTING** source, **ESS·**, so you can drive lights and visuals from it.

The meters come in four groups:

- **SPECTRAL** — **CENTROID** (how bright the sound is), **ROLLOFF** (where 85 % of the energy lies below), **FLUX** (how much the spectrum changes — it rises on every change), **HFC** (high-frequency content: hats, snares, attacks), **COMPLEXITY** (how many spectral peaks: thin sound low, a dense mix high) and **FLATNESS** (tonal 0 … noise 1).
- **TONAL** — **PITCH** and **PITCH CONF** (the main pitch and how sure it is), **NOTE** (its note), **KEY**, **MINOR** and **KEY STRENGTH** (the key, major or minor, and how clearly the music sits in it), **DISSONANCE** and **INHARMONICITY**; and the **CHROMA** cells — how much each of the twelve notes sounds now, the key's tonic outlined.
- **RHYTHM** — **ONSET** (a pulse on every onset), **ONSET STRENGTH**, **BEAT** (a pulse on every beat), **BEAT PHASE** (0 on the beat, rising to 1 before the next), **BPM** and **BEAT CONF**.
- **LOUDNESS** — **RMS**, **ZCR** (zero-crossing rate: noisy, bright sounds read high), **MOMENTARY** and **SHORT-TERM** (EBU R128 loudness over 400 ms and 3 s), **INTEGRATED** (gated loudness so far) and **RANGE** (how far the loudness moves).

**LIVE** — switch **LISTEN** on and Essentia analyses the **REALTIME** capture as it plays, about 90 frames a second on its own thread (LISTEN starts the capture if it is off; choose the input in REALTIME). The **SPECTRUM** shows the capture in 48 bands with Essentia's mel bands over it. The tempo and beat come from a beat tracker that listens to the onsets of the last eight seconds, so they settle a few seconds after the music starts; the key is the key of the last **WINDOW** seconds. LISTEN is saved with the project.

**SONG** — choose **ANALYZE SONG** and Essentia goes through the whole song file: the same frames LIVE measures, and what only the whole song can tell — its tempo and beats (Essentia's RhythmExtractor2013), its onsets, its key and its EBU R128 loudness and loudness range. It takes a few seconds a song and is saved as `essentia.json` in the song's library folder, so it is there the next time the song opens. The panel shows the tempo with its confidence, the key, the loudness, the beat and onset counts, and the curves across the song with the playhead — click them to move the playhead. A song whose music is on one side with timecode on the other ([chapter 3](#music-on-one-side-timecode-on-the-other)) is analysed from its music side only. Change a setting and choose **ANALYZE AGAIN** to measure the song with it.

**ANALYZE ALL** [0.35.1] (SONG) analyses every set-list song that has none yet, one after another, with the song it is on and **n / N**; **CANCEL** stops it. Once every song has its analysis it reads **ANALYZE ALL AGAIN** — use it after changing a setting. A song whose audio file is missing is skipped and named.

**On the DJ decks** [0.35.1]. With DECK SYNC on, every deck gives Essentia's features at that deck's own playhead and pitch — **DECK·KEY**, **DECK·ONSET**, **DECK·CENTROID**, **DECK 2·MOMENTARY**, **MIX·CHROMA A** … (ROUTING › deck essentia): all of them from ESSENTIA's analysis when the deck plays an analysed set-list song, and from what the player tells for any other track (**PLAYER FALLBACK** [0.35.5], below). **DECK·** is the deck DECK SYNC follows — FOLLOW's choice, held through a blend even with FOLLOW off — and **DECK 2·**, **MIX·** … one deck each, so both tracks of a blend can drive two layers. They read **AHEAD** like the waveform sources, and go quiet when the deck pauses or its fader closes — except KEY, MINOR, KEY STRENGTH, INTEGRATED, RANGE, BEAT PHASE, BPM and BEAT CONF, which belong to the track. The beat is there too [0.35.5]: **DECK·BEAT PULSE** (a pulse on every beat — the waveform's DECK·BEAT is the grid's phase), **DECK·BEAT PHASE** and **DECK·BPM** (the tempo at the deck's pitch).

**PLAYER FALLBACK** [0.35.5]. ESSENTIA's own analysis always comes first. On top of it, a deck whose track ESSENTIA has no audio of — not in the set list, or not analysed yet — still gives its Essentia sources from what the player tells, so you can map a DJ's whole set to other programs:

- **ONSET** — rekordbox's waveform hits (the kicks and hits the player's waveform shows); **ONSET STRENGTH** — how sharply the waveform rises.
- **BEAT PULSE**, **BEAT PHASE** — rekordbox's beat grid; **BPM** — the deck's tempo.
- **KEY**, **MINOR** — rekordbox's key (Camelot like 8A, classic like Am, or Open Key like 1m).
- **RMS**, **MOMENTARY** (400 ms), **SHORT-TERM** (3 s), **INTEGRATED** (the whole track), **RANGE** (how far the track's loudness moves) — the player waveform's level, against the track's own loud parts.
- **CENTROID** — the waveform's balance of bass, mids and highs, as a brightness: all bass reads dark, hats bright.

The rest — pitch, chroma, dissonance, flux … — needs the audio and reads 0 until the song is analysed. **PLAYER FALLBACK** at the end of the DECKS row switches it (on by default); off, those decks read 0 as before.

The **DECKS** row at the top of ESSENTIA says where each deck's values come from — green: ESSENTIA's analysis of the set-list song; blue: **from the player** — and **ESSENTIA / NO ESSENTIA** under each deck in DECK VIEWER says which decks have an analysis. The DECKS row is always there [0.35.2]: with DECK SYNC off it offers **SWITCH DECK SYNC ON**, with no decks yet it says it is waiting, and each deck appears as it comes online. The **DECKS** view (beside LIVE and SONG) shows each deck's sources as ROUTING reads them now — its key and tempo, BEAT PULSE, BEAT PHASE, ONSET, the loudness and CENTROID — with an **ESSENTIA** or **PLAYER** tag; a row the player cannot give is dimmed.

**ESS· in ROUTING.** While LISTEN hears the capture, ESS· routes follow it; with LISTEN off they follow the active song's analysis at the playhead, in time with the song and with no latency (a song not analysed yet reads 0). Each feature reaches its route as 0–1: the frequencies on a log scale (CENTROID 100 Hz – 8 kHz, ROLLOFF 200 Hz – 16 kHz, PITCH 50 Hz – 2 kHz), the loudness on −60 – 0 LUFS (RMS on −60 – 0 dBFS), BPM on 60 – 200, NOTE and KEY as C = 0 … B = 1. FLUX, HFC, COMPLEXITY and ONSET STRENGTH have no fixed scale: LIVE scales each to its own peak over the last seconds, a song to its own 99th percentile — the loudest moments read 1. Shape a route further with its **RESPONSE**.

**Settings** (saved with the project): **ONSET** chooses the onset detection function — **HFC** for percussive hits (the default), **COMPLEX** for any change of note or hit, **FLUX**, **MEL FLUX**, **RMS** — and **SENS** how readily it fires. **BPM** sets the tempo range the beat trackers look in. **KEY** chooses the key profile (**BGATE** by default; **EDMA** and **SHAATH** suit electronic music). **WINDOW** is the LIVE key's memory. **SMOOTH** eases the continuous ESS· routes (onsets, beats and the indexes stay sharp). LIVE takes a change at once; a song takes it on its next ANALYZE.

Essentia is free software under the GNU Affero General Public License 3.0. StruKture builds it in from source; the panel's footer names the version.

---

## 6. Signal Notes and the Curve Lab

**SIGNAL NOTES** is the note grid: lanes (Drums, Bass, Low, Mid, High, Vocals by default; + LANE adds more, drag the grip to reorder, click the name to rename) and notes with a start, a length, a velocity and a curve. Each lane is available as a **NOTE·<name>** source in ROUTING; the note's curve shapes the value while it sounds.

- Double-click empty space to add a note, double-click a note for its info card, drag the body to move, drag an edge to trim, right-click for the menu (duplicate, edit in Curve Lab, snap to grid, delete).
- **Magnet** [0.10.1]: snap to the beat grid. The picker beside it sets BAR · 1 · ½ · ¼ beat, **G** toggles, hold **Alt** while dragging to bypass, right-click › Snap to grid quantises existing notes.
- Shift-drag selects several notes, Ctrl-click adds one, Ctrl-A selects all, Delete removes the selection.
- Scroll = zoom, drag on empty space = pan, **4 BEATS** shows a close view around the playhead, and FIT resets. Notes on a lane never overlap; a moved note lands flush against its neighbour.
- **COPY NOTES / PASTE NOTES** copies the selected note or group to the playhead, retaining relative beat timing, lengths, lanes, velocity and shapes. Ctrl/Cmd-C and Ctrl/Cmd-V do the same while this panel is active. A paste that would overlap existing notes or extend outside the destination song is rejected; Ctrl-Z undoes a successful paste.
- Footer: name, lane, curve preset (26 of them: pluck, snap, ramp, pulse, hit, slow, bounce, hold, recipes like Punch or Bass Bloom, and the easing family), VEL slider, INFO, **COPY SHAPE / PASTE SHAPE** to transfer a note's curve and velocity onto another note.
- **VIEW ▾** independently shows or hides the beat grid, BPM markers and section markers. Click a BPM marker to edit it, or double-click blank space in the BPM strip to add a tempo change. Hiding the grid keeps snapping enabled if the magnet is on. **FOLLOW** is remembered on this computer [0.24.0]; picking a grid gives the keyboard back (Space plays, the arrows no longer change the grid).
- **⚡ AUTO** generates notes from the ANALYSIS bands (re-run after tuning; hand-made notes are kept).
- **♪ MIDI → NOTES** [0.33.1] turns the song's MIDI — what the MIDI panel shows and Extract MIDI writes: the kick, snare and hi-hat hits and the bass notes — into notes on **MIDI·KICK**, **MIDI·SNARE**, **MIDI·HAT** and **MIDI·BASS** lanes (made when missing; the MIDI panel's **→ SIGNAL NOTES** does the same). Every note is the same plain linear ramp: from 0 at note-on straight up to its MIDI velocity at note-off, on the .mid's beats and lengths (a drum hit holds for its length, 0.25 s at most); a bass note is named by its pitch. Notes that would overlap end just before the next one. Re-run replaces the notes it made before; your own notes stay. One undo step.
- **→ KEYFRAMES** [0.33.1] makes KEYFRAMES lanes that play what a notes lane sends — 0 between notes, each note's curve times its velocity while it lasts (a preset is traced into keys), a cut at each edge. It takes the lanes of the selected notes, or every lane with notes in this song when none is selected; right-click a lane name › **Send to KEYFRAMES** for one lane. The KEYFRAMES lane is named after the notes lane and remembers it: sending that lane again (the menu then says **Update KEYFRAMES lane**) replaces its keys instead of adding a lane. A KEYFRAMES lane you made yourself with the same name is never touched — the new one gets a number. One undo step.

### CURVE LAB reference

**CURVE LAB** edits how a lane or a note moves. Pick a lane on the left: **behaviours** Envelope Follow, Beat Pulse, Transient Pulse, Section Ramp, Marker Ramp, Step Sequence, Manual Envelope, an **easing** (the AHEasing set, a BEZIER you can drag, recipes), the **event shape** for pulses, and a **blend layer** (ADD / MULT / MAX with another lane). Pick NOTE to edit the selected note's curve as keyframes: double-click adds a point, drag moves it, right-click sets the segment interpolation. A note keeps its own curve, so with NOTE picked the behaviour and blend layer (which shape analysis lanes) are shown greyed and cannot be changed. **SAVE** stores a preset per note curve or per lane so you can reuse it on other songs. The ★ presets live on this computer, and a show you save carries the ones CURVE LAB shows; opening a show never replaces this computer's presets [0.23.1] — a preset the show brought that this computer does not have shows as **☆** (right-click it: **Keep on this computer** makes it a ★ here, or remove it from the show). A ★ preset saved from a CUSTOM lane draws and drags as its own points [0.23.1]. Every tile also **drags** [0.23.0] — onto a KEYFRAMES lane or segment, or onto the GENERATOR (see section 7); the ⠿ grips drag the shape editor's curve and the lane's behaviour. A model on the MCP bakes the same behaviours and stamps the same shapes with **apply_curve** [0.64.0] (section 12).

---

## 7. Keyframes, Generator and Moods

**KEYFRAMES** are named tracks of values 0–1 over beats. Each is available as **KEY·<name>** in ROUTING. Add tracks with **+ TRACK**, name them for reuse, then add and enable a route to send them. Setting the lane’s OSC address alone does not send output. Start with the [four-beat fade walkthrough](#make-a-four-beat-fade), then use this reference for deeper editing.

- **F** adds a key at the playhead on the selected track with its current value — exactly one key, on the curve: the segment it lands in keeps its shape (linear, stepped and flat ones exactly; on an eased or bent segment the two halves take the closest shapes there are, within about 1.5 % of the segment's rise for an ease or a bend, and up to about 7 % near the ends of a smooth S) [0.23.1]. For an exact split, right-click the segment › **insert a key on the curve**, which lays the ease again with a few keys. From another panel, F keys only a lane you picked in KEYFRAMES — never one a song load chose for you [0.23.1]. Double-click adds a key (onto a key already on that beat it sets that key's value; onto a cut it adds nothing) [0.23.1], drag moves, shift-drag marquee-selects, Ctrl-C / Ctrl-X / Ctrl-V copy, cut and paste keys at the playhead — a paste keeps exactly what was copied, cuts and 1/32 strobes included, and leaves out what would run past the song's end instead of piling it onto the last beat [0.23.1]; multi-track copies paste back onto their own tracks, and in another song onto the lanes of the same names (a lane with no namesake there is left out, and the LOG names it) [0.23.1] — Delete removes; with **SNAP** on, keys land on the GRID (see below) [0.24.0].
- Scroll = zoom, wheel with shift = pan. **4 BEATS** shows a close view around the playhead. The loop span is drawn so you can author against it.
- **VIEW ▾** shows or hides this editor's beat grid, BPM markers and section markers independently of SIGNAL NOTES. Click a BPM marker to edit it, or double-click blank space in its strip to add one; visibility does not change keyframe snapping. Bar numbers count through the whole song — they no longer start again at every tempo marker that has a Beat 1, and a marker a few milliseconds off its downbeat adds no phantom bar; SIGNAL NOTES numbers its bars by the song-wide beat count [0.23.1].
- **BAKE FROM** writes an analysis lane into the track. **CLEAR** and **DEL TRACK** do what they say; Ctrl-Z undoes.
- **Lane heights and EXPAND** [0.23.0]: drag a lane's lower edge in the list (the thin grip at the bottom of its row) to make it taller or shorter — the edge stays under the pointer and the other lanes give way; double-click the grip for the normal height. The height is saved with the project. **⤢** on a lane (or a double-click on its row) shows that lane alone at the full height of the panel — it becomes the selected lane, so F, paste and the footer act on what you see; **⤡**, the footer chip or **Esc** brings every lane back. A lane tall enough to edit comfortably shows a value scale (0, .25, .5, .75, 1) and, on the selected lane, how each segment moves and a **bend handle** on each one.
- **The right-click dialog** [0.23.0]: right-click anything in KEYFRAMES. On a **key** it acts on the selection when the key is in it (else on that key): the **interpolation** of the segment after it (Linear, Smooth, Stepped, Ease In, Ease Out — with several keys, the segments between them), its **BEND**, **BEAT** and **VALUE** to type (Enter applies), **INVERT**, **TOP / AVG / BOTTOM**, **0–1**, **REVERSE** (plays the span backwards, exactly — an ease-in becomes an ease-out, a step jumps at the other end), **SPREAD** (even spacing), **QUANTIZE** (onto the GRID division, SNAP on or off [0.24.0]), **THIN** (drops keys the curve does not need — it changes the lane by less than 0.004 anywhere, cuts and steps are kept), copy / cut / duplicate at the playhead / delete.

  A cut — keys on one beat, or a hair apart — always moves and stays as one. On the **curve between two keys**: its interpolation and bend, or **insert a key on the curve**. On a **lane** (its row in the list, or empty space on its row): add or paste a key there, select all its keys, every segment's interpolation, **HEIGHT** (− + NORMAL ⤢ EXPAND), **COLOUR**, invert / 0–1 / thin / quantize / reverse, **BAKE FROM** an analysis lane (replaces every key), **Generate into <section>…** (opens the GENERATOR on this lane with the range set to the section you clicked), rename, duplicate (no OSC address, so nothing is sent twice), move up / down (a vector parameter moves as one), clear, delete. On a **parameter's header**: key every component, LINK, open / collapse, ungroup, delete — and, for a colour parameter, its **COLOUR** [0.23.1]: SPACE (sRGB / LINEAR) and ALPHA (STRAIGHT / PREMULTIPLIED), the two things the LightAct export needs stated before it takes a colour (its channels go out in the order of its lanes).

  Time edits honour a parameter's **LINK**. Inline controls keep the dialog open so you see the change; actions close it; **Esc** closes it. A click that changes nothing leaves no undo step.
- **BEND** [0.23.0]: every segment can curve continuously from ease-in (−1) through a straight line (0) to ease-out (+1) — not just the five fixed shapes. Drag a segment's **bend handle** on an expanded lane (the middle of the curve follows the pointer; double-click it for a straight line), **Alt-drag** anywhere on a segment (drag up bulges the curve up, whichever way it runs), or use the BEND presets and slider in the dialog or the inspector. A bend plays, routes and **exports to LightAct exactly** — the export models it like the other eases and checks it against playback. **A show with bends needs 0.23.0 or later on every machine that plays or exports it** — a build before 0.23.0 plays (and exports) a bend as a straight line; it does at least say the project is newer than it. The MCP tools read and write each key's interpolation too (`[beat, value, mode]`), so a read–change–write round trip keeps every shape.
- **EASE PAD** [0.26.0]: the right-click KEY / SEGMENT dialog and the inspector's **PAD** button let you shape both ends of a segment independently. Move the dot: **S0** is the slope leaving its first key; **S1** is the slope arriving at its last. Both run from 0 to 3, and the curve preview updates while you drag. Nearby Linear, Smooth, Ease In, Ease Out and BEND shapes snap into place; **Alt** skips those magnets. Type either slope for a precise value; a mixed selection keeps each segment's other slope. A drag is one undo step. The shapes belong to the selected segments; LINK continues to link time edits, without copying values or shapes into sibling lanes. STEPPED segments and cuts keep their holds.
- **Tangent handles and SPLINE** [0.26.0]: select a key on an expanded lane to see the handles for the segments beside it. Drag one to change that end's slope without moving the key. Its partner follows where the two segments can share a tangent; **Alt** breaks the pair for this drag. Slopes stop at 0 and 3. Select a run of keys and choose **SPLINE** in the right-click dialog or inspector to fit a smooth, monotone curve through them, keeping every beat and value. Cuts, steps and gaps in the selection separate runs; peaks and valleys flatten their shared tangent. Each action is one undo step.
- **Keeping custom eases** [0.26.0]: custom shapes stay editable when copied, reversed, split or saved. When a cut would need a slope outside 0–3, StruKture redraws that piece within its edit tolerance instead. LightAct export supports the same shapes within its existing 0.0001 value-error promise. **Use 0.26.0 or later on every machine playing or exporting a show with custom eases.** Older builds warn that the project is newer and play an `ease:` segment as a straight line. Textures and bounce remain collections of keys for now — a single curve that turns back on itself needs a different export model.
- **Exact MCP writes** [0.26.0]: `get_keyframes` and `set_keyframes` carry custom shapes as `ease:<s0>,<s1>` with their full precision. The keys in one write own the span from the first beat through the last; old keys inside it are replaced, and keys outside it stay, even beside a cut. Send one key to change only that beat. The result reports the span, the number replaced and the number written. A read–write round trip takes no undo step; GENERATOR ADD and MULTIPLY keep their existing behavior.
- **Easier editing** [0.23.0]: a press that moves less than 3 px is a selection, not an edit (no undo step); **Shift** while dragging a key keeps it on one axis; **Alt** once a drag is under way turns snapping off; **Alt-click** deletes a key when you let go (an Alt-drag never deletes). Select two keys or more and a **box** appears around them: drag its left or right edge to stretch them in time, its top or bottom edge (one lane) to stretch their values; **Alt** stretches about the centre; it stops at a key that is not selected rather than reordering the lane. With KEYFRAMES in front, the **arrows** nudge the selection — ← → by the GRID division with SNAP [0.24.0] (1/16 beat with Alt or without SNAP, a bar with Shift; the selection moves as one block, its earliest key from grid line to grid line, and a key between the lines keeps its distance from them, so → then ← always comes back), ↑ ↓ by 0.01 (0.1 with Shift); a burst of presses is one undo step.

  **Ctrl-Z** while a drag, a box stretch, a bend or a DRAW stroke is under way takes that gesture back — and nothing more [0.23.1]; the other edit keys (1–5, the bends, paste, the arrows, Delete, F, M, Ctrl+Y, Esc, Ctrl+S) wait until you let go, and the LOG says so; the autosave waits too, so the file never holds a key the hand is still moving [0.24.0]. The BEND slider's thumb, held, counts as such a gesture. **Ctrl-A** selects every key of the selected lane (Ctrl-Shift-A: every lane on screen), **G** toggles SNAP (and its SNAP TO targets), and **Delete** never reaches the SIGNAL NOTES behind it. **✎ DRAW** (or **D**) turns a press on a lane into a pencil: drag across it and its curve follows — keys on every GRID line with SNAP [0.24.0], finer without, only as many as the drawing needs — every point you drew stays within 0.01 of the keys it leaves, so a slow arch is never flattened [0.23.1] — all linear, and selected afterwards so you can stretch them; the ruler still scrubs, a click draws nothing, D or Esc puts the pencil down.

  The **inspector** strip under the editor always shows the selection: one key's lane, its time and VALUE to type, its interpolation and bend; for several keys what they span, MOVE and VALUES [0.24.0].
- **The music under the lanes** [0.24.0]: VIEW ▾ › **Waveform**, **Hits — kick · snare · hat** and **Cues**, on by default. A strip under the section band shows the song's waveform, tempo-warped like the lanes, with KICK (orange), SNARE (yellow) and HAT (blue) ticks sized by how hard they hit, and the cues as flags in their department colours; faint KICK / SNARE and cue lines run down behind the lanes, so you key against what you hear. Switch any of them off in VIEW ▾ (both strip layers off gives the 28 px back to the lanes).
- **The footer** is the row of buttons along the bottom. In a narrow panel it wraps onto more lines, so every button shows [0.68.0]; in a very low one it scrolls.
- **GRID, SNAP and SNAP TO** [0.24.0]: the footer's **SNAP ¼ BEAT** chip switches snapping, and its **▾** picks the GRID — BAR, 1, ½, ¼, ⅛ or 1/16 BEAT, or the triplets ⅓, ⅙ and 1/12 (8th, 16th and 32nd-note triplets); both are remembered on this computer. The grid drawn follows the division once its lines are 5 px apart. **SNAP TO ▾** adds targets: KEYS (other lanes' keys), PLAYHEAD (while paused), SECTIONS (their start moved to the nearest downbeat), LOOP I / O and CUES (exactly where they are) and HITS (kick and snare). A dragged key, the box's time edges, a double-click and DRAW's ends go to whichever is nearer the pointer — the grid line, or a ticked target within 8 px — and a thin line names the target while it holds; a target that would stack a third key on a beat gives way to the grid. **G** switches SNAP and its targets together. The arrows, typed beats, F, paste, QUANTIZE and CURVE LAB drops use the grid alone, and F, paste, a parameter's KEY and duplicate never land more than a beat off (a BAR grid keys the nearest beat).
- **TIME ▾ and typed entry** [0.24.0]: pick how beats are shown and typed — **BEATS** (the stored beat, as MCP sees it; the default), **BAR.BEAT** (`33.2.500`: the bar, its beat, thousandths of a beat — bars counted song-wide as the ruler numbers them, in 4/4), **SECONDS** (`1:02.350`) or **TC** (the transport's timecode, the song's TC offset included). The time fields of the inspector and the right-click KEY dialog take an absolute time in that format, `+0.5` / `−2` beats, `33|2` (bar 33, beat 2 — in any format), `1:02.35` or `01:00:12:05`; VALUE takes `0.5`, `=0.5`, `+0.1`, `−0.1`, `*2`, `/2`, `i` (invert) and `50%`. A plain `33.2` is beat 33.2 in BEATS but bar 33 beat 2 in BAR.BEAT. **Enter** applies, **Esc** restores what was there, a click elsewhere applies an absolute entry but drops a relative one (and the LOG says so — a stray click never moves keys by a step), and **↑ ↓** step what you are typing (by the GRID, or 0.01). With several keys selected, **MOVE** moves them all (LINKed partners too) and **VALUES** sets, adds, scales or inverts them — each one undo step. Captions and log lines name beats in the TIME format; outside BEATS a log line also carries the exact beat in brackets.
- **Hover and readouts** [0.24.0]: hovering names what a press would act on — a key grows a ring and shows its time, value and interpolation; a cut says which of its two keys a drag moves; a segment thickens and says how it bends; an empty lane shows a ghost key where a double-click would write it. The cursor follows (grab, resize, pointer). A drag, a box stretch, a bend and a DRAW stroke show a live readout of where they are.
- **View** [0.24.0]: **Z** frames the selection (with nothing selected: the loop, else the section at the playhead, else the whole song). A **middle-button drag** pans the song and scrolls the rows, and the scroll bar at the bottom can be dragged when zoomed in (a click beside its thumb pages there when you let go; a double-click on the bar never adds or deletes a key). **Page Down / Page Up** go to the next / previous section — paused, the playhead goes there and the view follows; playing, or chasing timecode, only the view moves (a stray clicker press never seeks the show). **FOLLOW** (after FIT; off by default, remembered) keeps the playhead in view while playing zoomed in: it holds still while you drag, stretch, bend, draw or marquee, and when you move the view away from the playhead yourself it pauses (**FOLLOW ‖**) until the playhead is back in view or play starts again. Each song remembers its KEYFRAMES zoom and scroll across song switches (EXPAND starts fresh).
- **Mode keys and eases** [0.24.0]: **1–5** set the selected keys' segments to Linear, Smooth, Stepped, Ease In and Ease Out (one key of a cut sets the segment leaving the cut; cuts inside a selection are left alone and counted). **Ctrl+↑ / Ctrl+↓** bend them by 0.1 a press (Shift 0.25) — up bulges the curve up on screen, whichever way it runs; a run of presses is one undo step, and one that comes back where it began takes none. Right-click a segment › **Copy ease**, then **Paste ease** (in the key or segment dialog, or **Ctrl+Shift+V** / Ctrl+Alt+V) puts that exact shape, bend included, on the selected keys' segments. The inspector's interpolation glyphs, its BEND slider and the KEY dialog's INTERPOLATION and BEND rows act on the same segments as these keys.
- **Undo and redo** [0.24.0]: **Ctrl+Y**, Ctrl+Shift+Z or Edit › Redo bring back what Ctrl+Z took, in the song you are in (each song keeps its own redo). A redo is refused, and the LOG says why, when the song has changed since that undo — a lane renamed, an address or a label typed. After an undo or a redo the keys it touched come back selected (a key hidden by EXPAND or a folded parameter is shown again); the selected lane changes only when the step changed keys on it, so undoing a cue or a SIGNAL NOTES edit leaves the lane F keys where you picked it. A SIGNAL NOTES redo is refused when an undo in another song has moved or removed the lanes its notes sit on. The LOG names each step — `undo · drag 3 keys · Dimmer · 4 left` — and says `at bars 33–35` when those keys are off screen. Opening or starting a project clears the history, and a click that changes nothing (a note, a grip, a section handle, a menu pick that is already set, a BEND slider let go where it began) is not an undo step, so it never throws a redo away.
- **Ranges across lanes** [0.25.0]: a range is a stretch of the song across the lanes on screen — a section, the loop, a painted span. **Double-click a section in the band** to make it the range; with SNAP it sits on the section's bar lines (a small tick marks where the analysis starts the section, and G gives the section's own time). **Shift+double-click** grows the range to take in another section (`DROP → CHORUS 2`), **Shift-drag** on the band or the music strip paints one on the bar lines (hold **Alt** for the 1/1000 grid), and **Shift+PgUp / Shift+PgDn** make the previous / next section the range. Right-click the band, the music strip or empty lane space inside the range for the **RANGE** dialog: COPY, CUT, PASTE ONCE, PASTE — REPEAT TO FILL, CLEAR (LINE or HOLD), MOVE TO / COPY TO another section at the same place in it (or the playhead's bar), the TIME row of moves and **✦ Open in GENERATOR**.

  With a range on screen and KEYFRAMES in front, **Ctrl-C / Ctrl-X / Ctrl-V** copy it, cut it and paste into it, **Delete** clears it, **Z** frames it and **Esc** lets go of it. Each is one undo step and selects nothing, so the range stays — a range and selected keys never exist together, and clicking a key lets go of the range. What a range writes lands exactly: the lanes outside it play as before (an ease the range's edge cuts through is redrawn within 1e-4, or, where that is not possible, kept whole with the range's content starting on the ease's own key — the LOG says so), and a LINKed vector is always written whole. While the song plays or timecode is chasing, a click in the band no longer seeks (PgUp/PgDn move the view); a tempo edit lets go of the range.
- **Paste** [0.25.0]: **Ctrl-V** pastes a copied run whole — keys that were neighbours in their lane replace what lies under them, where 0.24 mixed them in; keys you picked apart with Ctrl-click still paste as separate runs. The KEY dialog's **Duplicate at the playhead** works the same way. A paste that lands on exactly what the lane already plays takes no undo step. MCP `set_keyframes` now replaces exactly the span you send; see below [0.26.0].
- **REPEAT, LOOP, FREEZE, STUTTER and CHASE** [0.25.0]: right-click selected keys (the KEY dialog) or the range. **REPEAT…** puts the phrase on every section of its family — CHORUS, CHORUS 2, CHORUS 7…, and a split `CHORUS B` stays part of its CHORUS — at the SAME PLACE in each or aligned to its END, once or looped; or once on every cue. Placements that do not fit are named. **LOOP…** repeats the phrase until the section ends, the song ends or N more copies — CYCLE, PING-PONG or CLIMB — cropping the last copy or keeping whole copies, on the bar across Beat-1 anchors with SNAP. **FREEZE** holds each lane on the value the phrase starts with, keeping the edge cuts. **STUTTER ×N** repeats the last ¼, ⅛ or 1/16 of the phrase 2–8 times. **CHASE…** delays one move across lanes, or across a parameter's components, a step at a time (FORWARD, REVERSE or CENTRE OUT); a LINKed parameter moves as one. Each shows a cyan ghost of what it will write and a summary, and APPLY is one undo step. They write ordinary keys you can edit — they do not follow later edits of the phrase, the sections or the tempo.
- **Loop I → O** [0.49.1]: set the loop with **I** and **O**, then right-click any key between them › **Loop I → O…**. LOOP opens with the stretch from I to O as the phrase, on that key's lane alone — a LINKed vec2 / vec3 / colour parameter loops whole, and whatever else is selected is left out. Pick CYCLE, PING-PONG or CLIMB and how far — to the end of the section, the song's end or N more copies — watch the ghost, and press LOOP: one undo step, the keys it wrote selected. With SNAP, I and O go to their bar lines first, as **RANGE › Select range: the loop** puts them (G for their own times), so a key between the bar line and the drawn I offers it too. The item shows only on a key between I and O; to loop every lane in view, use the RANGE dialog's loop range instead.
- **FILTER** [0.25.0; THIN aligned in 0.26.0]: select 3 or more keys on a lane, right-click › **Filter…**. **FIT CURVE** redraws them with as few keys as fit within the TOLERANCE (0.001–0.02, remembered on this computer), **THIN** drops the keys the curve does not need (the same short-ease checks as the THIN chip) and **DECIMATE** keeps at most N keys (a lane already under N is left alone). A live readout (`2,048 → 37 keys · max error 0.0042`) and a cyan ghost show the result before APPLY, one undo step.
- **Parameters** [0.19.0]: a lane can be a float on its own, or lanes can be grouped into a **vec2 / vec3 / vec4** — still separate curves, under one header. Tick lanes with the **+** on their rows *in the order you want the components*, then **GROUP AS VEC2 / VEC3 / VEC4**; nothing is guessed from two lanes being "X and Y", and the component labels are yours to type. Grouping changes nothing about a lane: its keys, name, OSC address, route and MOODS shaping stay. The header shows the value now for every component; **▸ / ▾** collapses the lanes into one overlaid, read-only row; **KEY** puts one key on every component at the playhead, each at its own value there and on its curve — a LINEAR or STEPPED segment plays exactly as it did [0.23.1] — and leaves every other key alone; **LINK** makes a key moved in time take its siblings at that beat along (their values stay) — dragging one key or a selection, the box, the arrows, REVERSE, SPREAD, QUANTIZE and the inspector's BEAT all follow one rule [0.23.1]: a component's cut comes along whole unless the component you move has its own key standing there, and no move — a drag, the arrows, BEAT, SPREAD — ever puts a third key on one beat; **✕** ungroups (the lanes stay).

  A component of a vector cannot be deleted alone — ungroup it, or **DEL PARAMETER**. A parameter lane with no key plays an explicit **constant** (its row shows the number and the curve is dashed); a plain lane with no key is 0, as before. When the rows no longer fit at a readable height they **scroll** — the wheel scrolls the rows and ctrl-wheel zooms, as in SIGNAL NOTES — and the list on the left always sits beside its curves.
- **Color strip** [0.65.0]: show a color as one strip of the color it plays and key it with a picker, stopped or live while the song plays. Click **color** on the parameter's header, or press **+ COLOR**. See [KEYFRAMES COLOR STRIP](#keyframes-color-strip--key-a-color-as-one-0650).
- **Groups** [0.49.0]: fold lanes into named, coloured groups — LIGHTING, VIDEO, one per app — nested as deep as you like, each with **SEL**, **⤢** SHOW ONLY, **L** LOCK and **M** MUTE on its header. See [KEYFRAMES GROUPS](#keyframes-groups--organise-lanes-by-department-or-app-0490).
- **NOTCH PARAMETERS…** [0.19.0]: choose the Notch block (`.dfxdll`) the show plays, pick its composition, tick the exposed parameters you want and **CREATE LANES** — each becomes a lane with the parameter's exact name. StruKture *reads* the block (it is never loaded or run) to learn what it exposes: names, channel counts, ranges and the value stored in the project, which is offered as the lane's constant for you to confirm. It does **not** invent an animation — the lanes are empty until you key, generate or bake them. A video input or an export with no usable range is listed with the reason it cannot be a curve. Each lane remembers exactly which property of which block revision it stands for (a green **N** on its row), so a block re-exported under the same file name is noticed instead of trusted. A four-channel parameter is a vec4 unless you say it is a colour.
- **Copy and repeat fixes** [0.26.0]: REPEAT TO FILL holds a copied lane's final value across a gap before the next copy, instead of briefly returning to the old value. The LOG measures any redrawn copy against its source rather than adding error estimates together.
- **TRANSFER WORK…** [0.22.9]: the audio team sends a re-cut of a song you have already keyed — eight bars off the front, a shorter outro, a new master. Open the new song, press **TRANSFER WORK…** and pick the song the work was made on: the lanes, their keys, every key's own ease, the parameter groups and their Notch identities land on the **same music**, not the same numbers. Where the two recordings line up is **measured, not assumed**: the analysis curves give a first answer, then two-second windows of the raw audio are matched against the old recording across the whole track. The line at the top says what was found — “the same master: the new song starts 15.527 s into the old one, and all 12 windows agree to the sample” — and the chips under it are those windows (green = the same audio, amber = close, red = matched nothing there).

  When the windows do **not** tell one story (a verse cut out of the middle, or the wrong pair of songs) it says so and names where, instead of transferring on a guess; you can type an offset yourself and it will be measured against the audio just the same. Before anything is written you see exactly what would travel, lane by lane: how many keys, how many lived in the part that was cut (the lane starts at 0 with the rest of the segment they were in, playing exactly as it did — one key, or a few when an ease has to be laid again [0.23.1; 0.22.9 squeezed the whole ease into what was left]; a cut on one beat stays a cut [0.23.1]), and how many fall past the end of the shorter song (kept, and counted).

  A lane of the same name already in the new song keeps its id — and with it its routes and its LightAct binding — and takes the new keys. **take its tempo map** brings the BPM ranges the keys were drawn against, with beat 1 moved by the cut in whole bars, so every key sits on the bar it was keyed on; **take its cues** brings the cues, leaving behind any that fall outside. One ⌘Z puts the song back.
- **PREVIEW EXPORT and EXPORT COST** [0.25.0]: right-click a lane (or a parameter) › **Preview export…** bakes it exactly as EXPORT would, in the background: the native keys per LightAct control, how close they play, steps and merged jumps, keys past the layer's end, and any refusal with its time and a JUMP to it — then this song's and the whole show's total against the 2,000,000 keys one EXPORT ALL can take (a lane driving two controls counts twice). Until LIGHTACT BRIDGE has read the project this session the numbers are an ESTIMATE, and say so. Lanes a saved LightAct preset binds show an **EXPORT COST** chip after their name — outlined `≈ 484k` while estimated (amber from 200,000, red past LightAct's 400,000 per lane), solid once previewed; click it to preview. VIEW ▾ **EXPORT COST** hides the chips. A lane bound to a CHOICE shows its named blocks on its row. Nothing bakes while the song plays or timecode is locked — it catches up on stop — and the chips keep their number while a MOODS fader moves. Loops, repeats and fast GENERATOR waves multiply native keys: check the chip before EXPORT ALL. The export itself is unchanged.
### KEYFRAMES COLOR STRIP — key a color as one [0.65.0]

A color is three lanes: red, green and blue. You can go on keying each of them by hand, exactly as before. The **color strip** is a second way: it shows the color those lanes play, along the song, and lets you pick colors instead of numbers. It writes the same keys on the same lanes, so everything that reads them — ROUTING, the bridges, the exports, MCP — gets the color either way, and you can switch between the two whenever you like.

**Turn it on**

- **A new color**: press **+ COLOR** in the footer. It makes red, green, blue and alpha lanes with the strip on.
- **A color you have**: click **color** on its header (it has a small rainbow along its foot), or right-click the header › **Color strip**. A **vec3** or **vec4** has it too: its first three lanes are read as red, green and blue. **STRIP** on the taller header turns it off again. It changes only the view: no key moves.

**Keys on the strip.** A **color key** is the red, green and blue key on one beat, drawn as a swatch of its color.

- Click a swatch to select it, drag it to move it in time, double-click the strip to add one at the color playing there, **Delete** to remove it. Shift-drag, Ctrl-C and Ctrl-V, the arrow keys and the right-click dialog work as they do on lanes.
- A **hollow marker** is a beat where only one or two of the three lanes have a key. Select it and press **KEY** in the picker to key the rest.
- A short line after a swatch means it **holds** until the next one instead of blending.
- When there are too many keys to draw apart, the swatches go; zoom in and they come back.
- Collapse the parameter (**▾**) and only the strip is left. **F** then keys the whole color at the playhead.

**The picker** opens over the lanes while a parameter with its strip on is selected. The square is saturation and brightness, the tall bar is the hue, and the second bar is alpha, when there is an alpha lane. Under **HEX** and **R G B A** you can type a color. What a drag does depends on the song, and the line under **REC** says which:

| The song | REC | A drag in the picker |
|---|---|---|
| Stopped | either | Changes the selected color key; with none selected, sets one at the playhead |
| Playing, or following timecode, or a FILLER running | off | Writes nothing |
| Playing, or following timecode, or a FILLER running | on | **Records**: the color is keyed at the playhead for as long as you hold |

**KEY** sets a color key at the playhead at the color already playing there, **BLEND / HOLD** switches how the selected one goes on to the next, **DELETE** removes it. A typed color is set even while the song plays. Press **Enter** to set it: if you click another key or move the stopped playhead first, what you typed is dropped rather than put in the wrong place. With several color keys selected, a typed **R**, **G** or **B** changes only that channel of each. Alpha keeps keys of its own: they are written only when you move its bar or type **A**.

**Record a color live**

1. Turn **● REC** on. It is always off when StruKture starts.
2. Play the song.
3. Hold the mouse button down in the picker and move it. The color is written at the playhead and takes the place of the keys it passes. **It goes out through live routes at once**, as any key does.
4. Let go. The take is tidied into fewer keys that play the same to within about 4 %, and the color blends on to the next key there was. If a loop was on, each time round records over the last, from the loop's IN to its OUT, and the color outside the loop stays as it was.

One drag, one typed color or one take is one undo step. **Ctrl+Z** while you still hold the button takes it all back. A strip in a **LOCKED** group cannot be changed. The strip shows the keys, not what MOODS do to them.

### KEYFRAMES GROUPS — organise lanes by department or app [0.49.0]

A big show has a lot of lanes. **Groups** fold them into folders you name — LIGHTING and VIDEO, or one per app (LightAct, Notch, Resolume, TouchDesigner, Unreal) — and a group can hold sub-groups, as deep as you like: LIGHTING › MOVERS › WASH. Groups only organise KEYFRAMES. A lane keeps its id, name, OSC address, keys, routes and every export (LightAct, Notch, Resolume, Unreal, TouchDesigner) whatever group it is in. MUTE is the one exception, below.

**Make a group and fill it**

1. Tick the lanes you want with the **+** on their rows (a lane of a vec2 / vec3 / colour parameter brings the whole parameter), then press **+ GROUP (n)** in the footer. The group appears where the first of them was and the cursor sits in its name — type LIGHTING and press Enter. Ticked lanes that already share a group become a sub-group of it.
2. With nothing ticked, **+ GROUP** makes an empty group (inside the group shown alone, when one is — see SHOW ONLY). An empty group sits after the lanes and groups beside it until you put a lane in it.
3. Put more lanes in by dragging a lane's coloured dot onto a group's header, or onto a lane already in that group. Or right-click the lane › **MOVE TO GROUP** › pick the group, **TOP LEVEL** to take it out, or **+ NEW GROUP** to make one around it. A parameter moves whole, from any of its lanes.
4. Drag a group's own dot onto another group's header to put it inside that group, or use its dialog's **MOVE INTO**. A group never goes inside itself or one of its own sub-groups.

**The header**

Each group has a slim header in the list and a strip across the lanes in its colour. The strip ticks where every key inside it is, so a folded group still shows where its work is. From left to right:

- **▾ / ▸** folds and opens the group (Alt-click: every group inside it too). Folding is view: it is saved with the song but takes no undo step.
- the **dot**: drag it to move the group; a click opens the group's dialog.
- the **name**: click and type. The number after it is how many lanes it holds, its sub-groups' included.
- **SEL** selects every key of every lane inside it — the group's folded sub-groups and parameters open first. A drag, the transform box, the arrows, BEND, COPY / CUT and REPEAT / LOOP / FREEZE / STUTTER / CHASE then work on the whole group at once.
- **⤢** shows the group alone at the top of KEYFRAMES (SHOW ONLY), like EXPAND does for a lane. A double-click on the header does the same; **⤡**, the footer's **⤡ … ALONE** chip or **Esc** brings every lane back. View only, never saved. While a group is shown alone, a KEYFRAMES range works on its lanes alone and **+ TRACK** adds the new lane into it.
- **L** — LOCK. Nothing can change the group's lanes: no key added, moved or deleted by a click, a drag, the box, DRAW, a range, a paste, GENERATOR, CURVE LAB, NOTES → KEYFRAMES, a placed move, a template, a restored snapshot, TRANSFER WORK or the MCP; their names and addresses are read-only, and a parameter in it keeps its label, LINK and components; no lane goes in or out. Each refusal is a LOG line naming the group. A LOCKED lane's keys are never selected, so a select-all or a box across it simply leaves them out. A sub-group of a LOCKED group is locked too (its **L** shows dotted). Routes and exports keep reading LOCKED lanes, and you can still rename, colour, fold and move the group itself. One undo step.
- **M** — MUTE. Every route (OSC, MIDI or DMX) that reads a lane of the group, or of a group inside it, sends nothing while MUTE is on. The receiver keeps the last value it got, and an OVERRIDE you hold on a route still applies. ROUTING marks those routes **MUTED** and the lanes are dimmed with their names struck through. This changes what goes out live; the exports, NOTCH BRIDGE, UNREAL BRIDGE and Resolume are not affected. One undo step, and the LOG counts the routes it silenced.

**The group's dialog** — right-click its header in the list or its strip on the lanes: select its keys, show only it, LOCK, MUTE, **FOLD / OPEN ALL / FOLD ALL**, its colour, **Rename…**, **New group inside it**, **Move up / Move down** among what sits beside it, **MOVE INTO** another group or the top level, **Copy groups to other songs…** and **Ungroup** (the group goes; its lanes, parameters and sub-groups stay where they are, in the group above). A LOCKED group must be unlocked before it is ungrouped. A lane's own **Move up / Move down** stays inside its group — MOVE TO GROUP takes it elsewhere.

**Every song, the same groups — COPY GROUPS TO…**

Groups belong to each song and save with it: in the project file, in the song library's song.json and in a project package. Undo and redo cover them like the lanes. To give the whole set the same layout, open a song that has its groups, right-click a group › **Copy groups to other songs…**, tick the songs (all of them are ticked to begin with) and press **Copy to n songs**. Each song gets the groups (a group it already has, by name and place, is reused) and its lanes are filed by name: a lane called "Wash dimmer" goes into the group "Wash dimmer" is in here. Lanes with no match stay where they are, each song keeps its own lane order, and LOCK and MUTE are not copied — what each song sends is its own. It is one undo step for every song, and the LOG says what each one got. **TRANSFER WORK…** brings each lane's group along with it (without that song's LOCK or MUTE). **GROUP AS VEC2 / VEC3 / VEC4** puts the new parameter's lanes in the group of its first component; when that changes a lane's MUTE, the LOG says so.

**Opening older shows** — a show saved before 0.49.0 opens with every lane at the top level, exactly as it was. A show with groups opened in an older StruKture shows its lanes ungrouped, sends a MUTEd group's lanes and edits a LOCKed group's; that build says the file is newer than it, and drops the groups on its next save.

**MCP** — **get_keyframe_groups** reads the tree (and **get_keyframes** gives each lane's group). **add_keyframe_group**, **set_keyframe_group** (name, colour, parent, move, locked, muted, collapsed), **move_lanes_to_group**, **ungroup_keyframe_group** and **copy_keyframe_groups** make the same changes the panel does: one undo step and a LOG line each, ending in "(mcp)". With FOLLOW THE MODEL on, KEYFRAMES opens at the group. A model's write to a lane in a LOCKED group is refused, with the group's name, and `show {group}` brings a group into view.

### LIGHTACT BRIDGE reference

**EXPORT TO LIGHTACT…** [0.19.0; LightAct 4.16.0, 4.16.5 since 0.31.0, 4.17.0 since 0.60.1, 4.18.0 since 0.69.2] turns the lanes into curves *inside* a LightAct project, so the show plays them without StruKture. The destination can be **any ordinary layer control LightAct already has** — a video layer's Render › Opacity, its Volume, a crop edge, a custom variable — as well as a Notch parameter; a Notch block is only needed when a lane stands for a Notch property. **CREATE LANES** lists the timeline's params under their track and layer with the value the show has saved, and makes a lane for each one you tick, already bound to it and sitting at that value until you key it (values are 0–1 of the control's range, so 0–1 = 0–100 %, and 40–240 on a BPM slider of that range [0.71.0]); a param you keyed in LightAct brings those keys: see [CREATE LANES](#create-lanes--lanes-from-lightacts-params-0592) [0.59.2].

Controls that cannot take curves yet — colours, integers, other ranges — stay in the list greyed, with the reason. Choose the **saved** `.la` (what LightAct has not saved is not in it — save there, then **↻ REFRESH**. While the LIGHTACT BRIDGE panel is open it notices LightAct saving — that file again, or a NEWER COPY of the same show beside it: the copy an export wrote, which LightAct then opens and saves, while the panel still reads the file the export came from — and says so above the timeline picker with one button, **↻ REFRESH** or **READ IT**; reading the show again logs any timeline you renamed in LightAct [0.25.2], plus the songs still bound to it and songs whose names now match it [0.26.0]), then **Group › Timeline** — picked by LightAct's own ids, because names repeat (up to 0.19.1 you also picked one Track › Layer; from 0.19.2 the whole timeline is the destination, see below).

Every lane then gets a destination: a control it drives (one lane may drive several; a control takes one lane) — or none, and then it is left out and named (**exclude** says that is on purpose). Lanes made from the block are bound by themselves when the project proves the match; a matching *name* is only ever a suggestion to accept. Each binding says what it proves. For an ordinary control: **WIRED** — the project's node graph shows what it drives, in LightAct's own words (“Opacity drives Opacity of Render Texture”) — or **CUSTOM** — a valid control, but nothing reads it, something else writes it, or the graph could not be read, so its effect is yours to check; neither blocks the export. For a lane made from a Notch property the row carries that evidence too: **VERIFIED** (the control is wired straight into that very property — same block file, composition and property id), **REMAPPED** (you sent it somewhere else — another Notch input, a video layer's Opacity — and the row says where) or **UNPROVEN** (where the control goes could not be shown).

From 0.19.2 none of these blocks the export: a Notch identity is evidence on the row, not a lock, and any lane goes to any control that can take a curve — the amber rows are in the report as what they are. What still blocks is what LightAct's file cannot take: a control that is gone, one that is not a float, one bound twice, a layer that does not start at 0 (one LightAct left within 0.1 ms of it counts as at 0 — see *Exported files and validation*).

#### Export a whole show

**The LIGHTACT BRIDGE panel — the whole show in one export** [0.20.0]: EXPORT TO LIGHTACT… (and + PANEL › LIGHTACT BRIDGE) opens a panel instead of the old dialog; dock it like any other. On the left is the whole set list, in its order (from 0.56.0 — before it the songs without lanes were left out, so a long set list seemed to stop short); a song with no lanes yet is greyed with **NO LANES** and EXPORT ALL never takes it, but you can still click it to see its timeline, and with the song open give it its first lane with + LANE FROM A CONTROL…. Each goes into the timeline that carries its name — `FATHOM_TC_01450000` finds `Fathom`, `BEND AND BREAK_…` finds `Bend and Break`: letters and digits only, the timecode tail dropped, and two candidates are no match — shown as `→ Fathom`, with a chip that says where the song stands: **n BINDINGS** (green: ready; amber: ready, with notes — hover), **BLOCKED** / **NO BINDINGS** / **NO TIMELINE** (red — hover for what is in the way). Click a song and the right-hand side is its bindings editor — everything described below — for THAT song: its lanes are read from the project, so it need not be the song that is open, and nothing about playback changes (the song that is open carries a green dot).

A song that was never opened in this session and has no saved tempo map has to be opened once first: its beat length is only known from its analysis. The tick says whether **EXPORT ALL · n SONGS** takes the song: one export for the show — every ready song into its own timeline, ONE backup and ONE new project, and if one song cannot be written nothing is. A timeline takes one song. **THIS SONG ONLY** exports just the one in view, as before. The result lists every song with its timeline, its controls and keys.

#### Send it to the LightAct that is open [0.70.0]

**SEND TO OPEN LIGHTACT**, beside EXPORT ALL, does the whole export and has LightAct open the result: every ticked song, with all its layers, in one go. It needs LightAct 4.18.0 on the same computer, with its API switched on (steps 1 to 3 of *LightAct's API*, in this guide's LightAct section). The row there can be on OSC, on API or on TC CHASE.

1. Bind the songs as for any export. The show's project has to be the one LightAct has open: the file this panel reads, or an export of it.
2. Stop the timelines in LightAct, and StruKture. LightAct's picture stops for a few seconds while it opens the new project.
3. Press **SEND TO OPEN LIGHTACT**. A line says what will happen, and the button turns into **SEND NOW** for 12 seconds. Press it again.
4. Four steps show how far it is: LightAct saves a copy, StruKture reads it, the songs go in, LightAct opens the new project. Change nothing in LightAct until it is done.

What you had not saved in LightAct is in the new project too. Your show file is not written: the new project is beside it, named like any export (`Show__curves_….la`), and it is the one LightAct has open from now on. The panel goes on with it, bindings included, so the next send starts from there. Each send leaves one new project and one backup beside the show, as EXPORT ALL does.

When it cannot start, hover the button for the reason. When something goes wrong on the way, a red line says what:

| It says | What to do |
|---|---|
| "Glass Harbor" plays in LightAct | Stop that timeline in LightAct, then send again. A project that starts its timelines by itself does so after every send. |
| LightAct has another project open | Open the show there, or read the project LightAct has open in this panel. |
| What LightAct has open does not fit. Night Signal: lane fade was bound to Opacity, which is not there any more | The control was renamed or deleted in LightAct since the lane was bound. Save in LightAct, read the project here and bind the lane again. Any other reason a song cannot be exported stands here too. Nothing was sent. |
| Something was changed in LightAct meanwhile | LightAct would have lost that change, so it kept its project. Send again: the change comes along. |
| StruKture plays | PLAY was pressed during the export. Stop, then send again. |
| LightAct did not open the new project | LightAct goes on with the one it had. The new project is ready: open it yourself, or press **OPEN COPY IN LIGHTACT**. |
| The connection to LightAct ended | LightAct closed. If the message says that the new project is ready, start LightAct on it with **OPEN COPY IN LIGHTACT**. If not, open the show in LightAct and send again. |

When a project changes by itself all the time (a control that follows a live input), StruKture cannot tell your change from that, and sends without that check. No send starts by itself or a second time, and a STANDBY computer sends nothing. **Try it with your own show before you need it at one.** It was tried with small projects, one with a Notch block, and LightAct took 4 to 7 seconds to open them; a big show takes longer. A project with TouchDesigner layers was not tried: an older LightAct, 4.16.5, once froze when it opened one this way.

#### Create timelines from the set list

**CREATE TIMELINES…** (in the LIGHTACT BRIDGE panel, under SONGS) makes LightAct's timelines from your set list: one timeline per song, the song's sections as the timeline's **sections** — LightAct's cues — each named by its label and starting at the section's start, in seconds from the song's start, with the song's colour. LightAct's sections run back to back, so each lasts until the next one starts, and the last until the timeline's end. A song whose first section starts later gets a **Start** section before it, so the pickup has one too. The song's TC offset becomes the first section's **Start TC** (LightAct › the section's synced start; `01:15:00:00` is written as 4500 s). The panel switches to a plan of the whole show, and nothing is written until you press **CREATE TIMELINES**:

- **Each song, the timeline it gets.** AUTO takes the timeline the song's bindings already go to, else the timeline that carries its name (`FATHOM_TC_01450000` finds `Fathom` and `Fathom` finds `FATHOM_TC_01450000` — the timecode tail never counts), else one with its name inside the other's — said on the song, pick it to confirm — else a new one. When two songs want one timeline, a pick or a binding wins over a name, and a whole name over part of one: `Fame` never takes `INFAME` from `Infame`. Pick another timeline, **NEW TIMELINE** or **SKIP** in the song's row. The chip says what happens: **CREATE**, **UPDATE**, **SKIP** or **BLOCKED** (the reason is beside it).
- **A new timeline** is named like its song with the `_TC_…` tail dropped (`STRATA_TC_01150000` → `STRATA`), is as long as the song, and goes into the group you pick under WHERE NEW TIMELINES GO — by default your Template's group (below), else the group most of your songs' timelines are already in. What it is made from is **NEW TIMELINES FROM**: a copy of your Template, or LightAct's blank timeline — three tracks, its OSC transport rows — with the song's sections in place of its default one. It stands on **Stop** when the project opens [0.72.2], a copy of your Template too, whatever the Template does: LightAct draws a timeline that is on Pause, so with every song on Pause all their pictures would be on at once. Play starts it from there, and so does timecode.
- **New timelines from your Template** [0.60.0]. Build one timeline in LightAct the way every song should start — its tracks, its layers (Audio, Content input, Notch, Video, a pixel-map strobe…) with their nodes, clips, variables, outputs and settings — and name it **Template**. NEW TIMELINES FROM picks it on its own (or pick any other timeline of the project); every new timeline is then a copy of it, made the way LightAct's own duplicate makes one: every layer, node and connection gets new ids of its own, so the copies and the Template never share anything, and the layer connections between its layers come along. Each copy gets the song's name, length, sections and Start TC; a layer that runs the Template's whole length runs the song's (its keys stretch with it), any other keeps its place and length — and the song's row says so when that runs past the song's end. The copy's OSC play controls are its own (`/la/playctrl/timeline/<its id>/play`), not the Template's. The Template itself is never changed and never becomes a song's timeline on AUTO, and only NEW timelines are made from it — a song's existing timeline is left as it is. A timeline whose layers are connected to another timeline's cannot be copied: it says so in the list and is not offered. Two timelines named Template: pick one.
- **A timeline that already carries the song is updated, never made twice.** Its length stays as it is (sections after its end are listed as **NOT WRITTEN**; on a longer timeline the last section runs to its end). Only StruKture's own sections are touched — it marks them in the section's Notes in LightAct: kept when they are already right (**= KEEP**), renamed, moved or resized in place when a song section changed (**⇄ CHANGE**, with what it was — the section keeps its id, its OSC address and its colour), added (**+ ADD**), or removed when no song section asks for them any more (**− REMOVE**). A timeline with only LightAct's untouched default **Section 1** is taken over (**⇄ TAKE OVER**) — untouched: if you locked it, changed a fade or a level, or typed a Start TC on it that is not the song's, it is yours, and the timeline is blocked.
- **Sections you made by hand are never changed.** Because LightAct's sections run back to back, the song's could not go in without moving yours — so a timeline with any section you made is **BLOCKED**, and its sections are listed. Delete them in LightAct (or give the song a NEW TIMELINE), save, and read the project again.
- Click a song for every one of its sections, in time order, start → end.
- **BLOCKED** also says: two songs on one timeline (a timeline takes one song), a new name a timeline of the project already has (pick that timeline instead), a song whose length is not known yet (open it once), a project with no timeline group.

The write is like every LIGHTACT BRIDGE export: a verified backup first, then a **new project** beside the original — the show file itself is never written — and if one song cannot be written, nothing is. The result lists each timeline, how exactly LightAct holds each section's start (within a few microseconds: LightAct keeps times as 32-bit numbers), the new project, the backup and the receipt, with **OPEN COPY IN LIGHTACT** and **READ IT** (the panel then works from the new project, so the next plan — and the bindings — start from what was written). The LOG gets one line for the export and one per timeline.

Not written: the song's audio — put it in the show folder and on the timeline's Audio layer in LightAct — nor, on a blank timeline, any layer: those come from your Template. A Start TC is written in whole seconds and frames at the project frame rate (only whole seconds were checked in LightAct); a TC offset outside a day (`25:00:00:00`) or with more frames than the rate has blocks that song, not the others. Timelines are written into projects saved by LightAct 4.16.5, 4.17.0 [0.60.1] or 4.18.0 [0.69.2], the builds they were measured in; for another build the plan shows and nothing is written. Open the new project in LightAct, check its timelines, sections and Start TCs, and save it there once.

#### Timecode and order from the set list [0.59.12]

Re-ordered the set list, or changed songs' TC offsets? **TIMECODE & ORDER…** (in the LIGHTACT BRIDGE panel, under SONGS, beside CREATE TIMELINES…) carries that into LightAct and changes **nothing else**: no timeline is made, renamed or deleted, no section is moved, and layers, tracks and keys stay as they are. The panel shows the whole plan, and nothing is written until you press **WRITE TIMECODE & ORDER**:

- **START TC** — each song's timeline (found as CREATE TIMELINES finds it: the timeline its bindings go to, else the one that carries its name; pick another in its row, or SKIP) gets the song's TC offset as its Start TC, shown as now → then. LightAct keeps a timeline's Start TC on its first section; another section with a Start TC of its own moves by the same amount, so it keeps its place. **MOVE TC** moves it, **SET TC** puts one on a timeline that had none, **KEEP** means it is already right. Sections you made yourself are fine here — only the Start TC moves.
- **BLOCKED** says why: the song has no timeline yet (CREATE TIMELINES makes it), its timeline has a Start TC only on a later section (put it on the first in LightAct), or its TC offset is not one LightAct can hold. A song with no TC offset is **SKIP**ped: its timeline's Start TC is left as it is.
- **ORDER** — the timelines of each group in set-list order, **LAST SONG ON TOP** (the default: follow the show as it builds up), **FIRST SONG ON TOP**, or **KEEP THE ORDER**. Each group shows its timelines as they are → as they will be, top to bottom. Timelines that are no song's stay below the songs', in the order they had. Only the order changes — every timeline stays as it is — and a group's NEXT / PREV go by it.

The write is like every LIGHTACT BRIDGE export: a verified backup first, then a **new project** beside the original — the show file itself is never written — and the helper checks that the copy holds exactly the plan: each Start TC, each group's order, and every other byte of every timeline as it was. Open the copy in LightAct (**OPEN COPY IN LIGHTACT**), check the order and a Start TC against the clock, and save it there once; **READ IT** makes the panel work from it. The LOG gets one line for the write, one per timeline (`Start TC 01:00:00 → 03:00:00`) and one per group (its timelines top to bottom).

#### Automatic binding

**AUTO-LINK** [0.20.0]: when a song's timeline has a Notch layer, a lane named exactly like ONE control that is wired straight into a Play Notch input is bound without asking (case does not count) — on top of the lanes made by NOTCH PARAMETERS…, which bind by their exact identity. The row still says what it proves, and any other same name (a clip's Opacity, say) stays a SUGGESTION. Bindings are saved with each song, per LightAct project.

#### Destination timelines and layers

**The destination is a timeline, not one layer** [0.19.2]: choose the saved project, then Group › Timeline. Every layer of every track of that timeline is listed under it — its length, how many controls can take a curve, which Notch composition it plays, how many bindings it has — and every one of them is a destination: the Notch layer on Track 3 and the video clip on Track 1 are written by the same export, into the same new project, with one backup. Each layer is checked on its own (its own length for the hold, its own node graph for the evidence); a layer that starts later on the timeline is listed greyed — its controls cannot take curves yet, nothing is shifted to fit — and if one layer of an export cannot be written, nothing is. The bindings of the project's other timelines are kept while you work on this one.

#### CREATE LANES — lanes from LightAct's params [0.59.2]

The way UNREAL BRIDGE and DISGUISE BRIDGE make lanes from their properties, for LightAct's own params. Choose the saved project and the song's timeline: **CREATE LANES** lists every layer of the timeline under its track — **T3 Pixel map chaser**, **T4 Pixel map strobe** — and each layer's params under it, with the value the show has saved.

1. Open the song (a lane is made in the song that is open — when the song you are looking at is another one, **OPEN <song>** is beside the button).
2. Find the params: click a layer to open or close it, or search — `t3`, `strobe`, `opacity`.
3. Tick the ones to animate and press **CREATE LANES (n)**.

Each becomes a KEYFRAMES lane named **Layer › Param** (`Pixel map strobe › Flash length`; `Layer › Group › Param` when the layer has two params of that name), already bound to that param, so EXPORT writes it back there. A param you keyed in LightAct (it shows **n KEYS**) brings LightAct's keys onto the song's beats; any other starts flat at its saved value, ready to key. A lane header too narrow for such a name shows its end, the param; hover it for the whole name [0.71.0]. All of them are one undo step — Ctrl+Z takes them back together — and one LOG line. A param a lane drives already shows that lane (a param takes one lane).

**Mappings and other choices** [0.59.3] — a layer's **Mapping**, its **Outputs**, a **Blend mode**, a Direction, a Per beat: a param that picks one of several shows what it is on now and **CHOICE · n** (hover it for the options, read from the project: the project's mapping objects, the modes LightAct names, the entries of a TouchDesigner menu). Ticked, it becomes a CHOICE lane with every option, its 0–1 cut into one band per option (two mappings: below 0.5 the first, from 0.5 the second), sitting on the option it uses now. Narrow the options, or reorder them, on its row in BINDINGS; the export switches LightAct between them at the lane's steps.

**Sliders with any range, whole numbers and switches** [0.71.0] — a BPM of 40 to 240, a Tilt of -88 to 88, a Width of 256 to 3840: the list shows the value LightAct has and its range beside it. The lane is always 0 to 1, and LightAct gets the real number: on a 40 to 240 slider a key at 0 is 40, 0.5 is 140 and 1 is 240. A whole number is rounded to the nearest one. A switch is a choice of **Off** and **On**, below 0.5 and from 0.5.

**Colours** [0.71.0] — a colour is one line in the list, with its swatch and **COLOR · R G B** (or **R G B A**). Ticked, it becomes a [color strip](#keyframes-color-strip--key-a-color-as-one-0650) and a lane of its own for each of the three or four values, all 0 to 1. Key the colour on the strip, or key one value on its own lane: they are the same keys. When you delete one of the lanes, the colour keeps the value it has saved in LightAct for it, and CREATE LANES can make that lane again. A param of two or more numbers (a position, a size) becomes a lane for each number in the same way.

This is what a **TouchDesigner component** (a `.tox` on a LightAct layer) needs: all its sliders, menus, switches and colours take a lane. **show n that can't take a curve** lists what is left, greyed, each with its reason: a text, a picture, a number LightAct gives no range, and the layer's own settings (Disabled, Start and others in its General and DMX groups), which LightAct does not play from a curve. With LightAct's **Scale proportionally** on, Scale Y follows Scale X whatever its lane says.

Until 0.59.2 this was **⇣ LANES FROM LIGHTACT** (only params already keyed in LightAct — none, in a show keyed from StruKture, so it stayed grey) and **+ LANE FROM A CONTROL…** (one param a click).

#### LIGHTACT BRIDGE over MCP [0.59.4]

A model drives the same panel — every call shows in the LOG, and with **FOLLOW THE MODEL** on the panel opens on it. Lanes are made and bound in the song that is open. The show file is never written: an export and a send make a new project beside it.

- **lightact_status**: the project it reads (and whether LightAct saved it again since), the song's timeline and the project's others, every binding with its verdict, what is in the way of an export, the songs EXPORT ALL takes, the last export, whether the last value is held to the layer end (`hold`), and how far a send is (`send`) [0.72.1].
- **lightact_inspect**: reads a saved project (`project`: its path) and lists the song's timeline as CREATE LANES does — each track › layer › param with its id, kind (a value with its range, a choice with its options, or a colour with its values [0.71.0]), saved value, LightAct's keys, its lane, or why it cannot take one. `timeline` picks another of the project's timelines; `filter` narrows (`t3`, `strobe`, `opacity`).
- **lightact_create_lanes**: CREATE LANES (`create: [{ layer, param }]`, a choice narrowed with `choices`), and BINDINGS (`links: [{ lane, layer, param }]`, `unlink: [lane]`). A layer is its name, `T3` or `Track 3`.
- **lightact_export**: THIS SONG ONLY (`what: "song"`), EXPORT ALL (`"all"`) or PACKAGE ONLY (`"package"`), with the report — keys, the largest error, the new project and its backup.
- **lightact_options** [0.72.1]: **Hold the last value to the layer end** (`hold: true` or `false`) for the open song, or for every ticked song with bindings (`songs: "all"`). It is the panel's own tick and is kept with the song. Without it a layer longer than its song stops the export.
- **lightact_send** [0.72.1]: [SEND TO OPEN LIGHTACT](#send-it-to-the-lightact-that-is-open-0700). Without `send` nothing goes to LightAct: it answers which project LightAct has open, the songs that go in, the ones that stay behind and why, and what is in the way. With `send: true` it sends once and answers when LightAct has the new project open; after four minutes it answers that it still runs, and `lightact_status` has the end. The rules are the button's: StruKture stopped, nothing playing in LightAct, and not on a STANDBY computer.

#### Keys from LightAct [0.57.0]

What you keyed in LightAct comes into StruKture as a lane you can edit, and goes back out with the next export. StruKture reads the saved project only — nothing is written to LightAct by reading.

- **CREATE LANES** (above) — a param LightAct plays a curve on shows **n KEYS**; the lane made from it starts with those keys instead of one flat value, and the LOG line says how many came in.
- **⇣ KEYS FROM LIGHTACT** — on a binding row whose control has such a curve: the lane takes LightAct's keys, and every key it had is replaced. One undo step — Ctrl+Z puts the lane's own keys back. The song has to be the one that is open (keys are written into the open song).

How the keys come in:

- **Where they sit.** A key's time in LightAct is a share of its layer; it lands on the song's beats through the song's tempo map — the same map the export bakes on. A layer longer than the song is cut at the song's end, with a key there holding the value the curve has at that moment (the LOG says how many keys were left out).
- **Linear and Stepped.** LightAct's Linear keys become linear segments, its Stepped keys stepped ones (the value holds until the next key, then jumps). LightAct's ramps are straight in *time* and a lane's are straight in *beats*, so where the tempo changes inside a ramp a key is added at that moment, on the ramp — the lane then plays the same straight line. A key mode LightAct's playing was never measured for is read as linear and counted in the LOG.
- **Nothing is smoothed.** A curve StruKture exported comes back as the short straight lines it was baked into (often hundreds of keys) — it plays the same, within the export's 0.0001; it is not the smooth lane it came from.
- **What it reads.** Float controls on a layer that starts at the timeline's 0 — the controls a lane can be bound to. A curve LightAct holds but does not play (its control is not switched to its curve) is not offered: LightAct plays the saved value there. A Mapping, a Blend mode or a colour is not read yet.
- **Saved again?** The keys are read from the file the panel read. If LightAct saved it since, the read is refused and the LOG says so — **↻ REFRESH**, then read the keys again.

#### Find and bind a control

**BINDINGS works like ROUTING** [0.19.2]: click the control on a row (or **→ pick a control…**, or **+ CONTROL** for a second one) and search the timeline — by layer, group, name, id or what the control drives (“clip opacity”, “notch block_a”, “track 1 volume”); the list is headed by layer and group (“Track 3 › Notch · Notch”) and each entry shows its id, the value the show has saved, what the node graph says it drives and the lane that holds it now. The chips **ALL · T1 · T2 · …** [0.19.3] narrow the list to one track of the timeline (hover a chip for the track's name and layers) — or type it: `t2 opacity`, `track 3 cut`. Enter takes the first, the arrows move, Esc closes; the controls that cannot take curves are found by searching, greyed, with the reason. A control takes one lane, so picking one that another lane holds moves it here. Binding a lane whose row is red replaces the red row. **find lane or control…** narrows the list, **+ LANE FROM A CONTROL…** makes a new lane from a control you search for.

#### Mapping choices

**A layer's Mapping — a CHOICE** [0.19.4]: some controls do not take a value, they point at an object; a layer's **Mapping** is the one that matters (which surface the layer lands on). It is in the picker like any control (“⇉ a choice of 5 · now USC_center”), and binding a lane to it makes a **⇉ CHOICE** row: under it you list what the lane switches between — it starts with the mapping the layer has now, **+ CHOICE** adds another, each one is a dropdown of the project's mappings (the objects some layer already uses as its mapping). The lane's 0…1 is cut into as many equal bands as there are choices, and the band the value is in says which mapping is on: with two choices, below 0.5 the first and from 0.5 the second; with three, thirds. So a lane keyed 0 / 1 flips between two mappings, a STEPPED lane from the GENERATOR shuffles them, a slow ramp walks through them. A mapping cannot be blended, so these are hard cuts: a STEPPED lane switches exactly at its steps, an eased one where it crosses a band edge. LightAct gets them as keys on the Mapping, written the way LightAct itself saves a Mapping you key by hand; if the layer's Mapping already had keys, the new project has the lane's instead, and the row says so. A Mapping and the same layer's Opacity can ride in one export.

#### Numbered choices and blend modes

**Blend mode — and any numbered choice** [0.20.2]: a layer's **Blend mode** (and its Clip mode, Play mode …) is a numbered list, not a value, and it is a CHOICE the same way: bind a lane to it, and on its row list ONLY the blends you want — the lane's 0…1 is shared out between those, in the order you list them, so two blends are below / from 0.5, three are thirds. The blends carry LightAct's own names [0.20.3] — Normal, Add, Subtract, Multiply, Difference, Lighten, Darken, Average, ColorBurn, ColorDodge, Exclusion, Glow, Overlay, HardLight, SoftLight, Screen, Phoenix, Negation, PremultipliedAlpha, HSV Hue, HSV Saturation — and a row saved in 0.20.2, when they were numbers, shows them too. A numbered choice whose names StruKture does not know (Clip mode, Play mode) is still shown by number (“Clip mode 2”): count down LightAct's own list from 0 to find one.

#### Integer Notch parameters and ranges

**A whole number your Notch block exposes** [0.20.5] — a shader's own blend mode, a look selector — binds the same way, with one step in LightAct first: LightAct gives such a parameter no range at all, and a key of it is a height over its range, so in LightAct give the variable a **Min** and a **Max** (0 and 3 for four modes), save, and ↻ REFRESH. It is then a CHOICE of its values, by number (they are your shader's, nothing names them); until then the picker's tooltip on it says exactly that. Reloading the block in LightAct makes the variable anew — and rangeless again. **From 0.22.2 you do not have to type the range at all**: StruKture reads it from the Notch BLOCK — the Range you gave the exposed parameter in Notch, 0–3 for a four-mode blend — offers the control as a CHOICE of those values straight away, and the export sets that Min and Max on the control in the new LightAct project (its row says so).

A range you typed in LightAct yourself is never replaced. The block's range is used only when it can be trusted: whole numbers, 2–64 entries, and both the value stored in the block and the control's value in LightAct inside it. A parameter whose exposed Range was left at Notch's default 0–1 while it holds 2 is NOT opened — hover it in the picker: set its Range in Notch and re-export the block (or type Min / Max in LightAct). LightAct stores such a choice as the key's height, and StruKture writes every switch as two keys a hair apart (the old blend pinned just before, the new one at the switch), so between switches the curve is flat and there is no in-between blend, whatever LightAct does between two keys.

#### Refresh changed controls

**Rows follow their controls** [0.19.2]: when LightAct re-creates a layer's controls — reloading or re-picking a Notch block does that: every control gets a new id, an old id may be handed to an unrelated control, and whatever was keyed on the old controls is gone — ↻ REFRESH re-points every binding at the control of the same name (or, for a Notch lane, at the control proven to feed its property) and says so in a green line; a binding that finds nothing is dropped and its lane shows **NOT EXPORTED** with the old control named. A lane with keys and no destination is no longer in the way either: it is left out, counted in the footer and listed in the result and the report — tick **exclude** to say that is on purpose. When something does block, the footer names it and a click scrolls to the lane.

#### Exported files and validation

**EXPORT TO LIGHTACT** first writes a byte-identical **backup** into `Curve Imports\Backups` beside the project, then a **new project** `…__curves_<job>.la` next to the original; your show file is never written, and nothing is ever overwritten. When you export again from a project an export made, the new name is built on the project's OWN name, not stacked on the last one [0.20.6] — `Show__curves_<job>.la` every time, never `Show__curves_…__curves_…__curves_….la`; stacked names grew until Windows could no longer write the backup (“Could not write … No such file or directory”, on the fourth export of a show). Which project an export came from is in its report. If the show's folder itself is too deep for Windows, the export says so, with the length, before anything is written.

The result lists the files, the key count and the largest difference between your curve and what LightAct will play, as written and after one Save there (target 0.0001 of full scale). **OPEN COPY IN LIGHTACT** is a separate step that closes nothing and plays nothing; "I played it" and "it looks right" are yours to tick — a written file proves neither. Nothing is trimmed or stretched: a lane that runs past the layer's end is exported up to the end — the keys after it are left out and the result line says how many [0.20.4; they used to block the export] —, a layer longer than the song needs **hold the last value to the layer end**, and a clip that starts later on the timeline is refused rather than shifted. A layer LightAct left a hair off the start — it happens when a layer is dragged or snapped back to 0, a few millionths of a second either way — counts as starting at 0 when it is within 0.1 ms: its curves go in and play that many microseconds early or late (a 167th of a frame at most), the layer itself is not moved, and the result names the layer and its offset. Before, such a layer was treated as a late clip and its lanes were left out of EXPORT ALL.

A **STEPPED** segment — what the GENERATOR's random and step shapes write — is exported from 0.19.3 (it was refused before): the old value is held, then a straight ramp arrives at the new value at the step's time. **steps become ramps of [1] ms** under QUALITY sets how long that ramp is; 1 ms is far shorter than a frame, a longer one makes a softer cut. A jump cannot come under the 0.0001 promise — for the instant of the jump the difference is the whole jump — so it goes out under its own, stated rule instead: outside the ramp the promise holds as ever, inside it the value is simply on its way from one to the other, and the result says how many steps there were and how close to the step's time the new value arrives (a few millionths of a second).

StruKture’s smooth curves, bends and custom eases are baked into linear LightAct keys. Their playback is checked against the original curve within the stated error target. **Two keys on one beat** — a cut drawn key-on-key, which pasting and the GENERATOR also leave behind — are the same kind of jump and, from 0.20.1, go out the same way (they used to stop the export: “two keys closer than a millionth of a beat make the value jump”): the ramp takes the last millisecond of what comes before and ends at the jump. **Jumps closer together than the ramp go out as ONE jump** [0.22.3] — three or four keys stacked on one beat, a cut a hair after a cut, a STEPPED value held for less than the ramp (they used to stop the export: “the jump at beat … comes 0.002 ms after the one before it”): one ramp runs from the value before the first to the value after the last and arrives at the last.

What lay between them lasted less than the ramp — a fraction of a frame — so nothing that could be seen is lost; the result line counts them. Jumps a full ramp apart stay separate jumps. **A second key on the very beat of a jump no longer stops the export** [0.22.4] (“the export model differs from playback by 1.00e+0”): the lane and its keys were right — the exporter's own cross-check was looking inside the jump, at a sliver a fraction of a microsecond long, where a jump is judged by its own rule. The export is now also tested against thousands of machine-made lanes of exactly the things editing leaves behind (keys stacked on a beat, keys a hair apart, strobes of cuts, keys past the layer's end), each compared with playback.

**Cuts drawn as two keys a hair apart, and any ramp of a few milliseconds** [0.20.4]: LightAct can only place a key's TIME on a grid of a few microseconds (10 µs on a three-minute layer), and the corner of a very steep ramp falls between two grid points — for those microseconds the value is off by more than the error target whatever keys are written, which used to stop the export (“the curve changes faster than LightAct's time grid can follow”). Such a stretch now goes out as drawn, with the same bound stated in time: the value is the lane's own, at most 4 ten-millionths of the layer early or late (0.07 ms on a three-minute layer — a 240th of a frame). It is used only where the value bound cannot be met; the result line counts the stretches, a gentle lane has none and bakes to the keys it always did.

**PACKAGE ONLY** checks everything and writes no project (import pending). It needs a Python on the machine (the stem engine's, or any 3.9+). **A project LightAct saved after a Notch block was reloaded reads again** [0.22.7] (it was refused whole: “LAId must be a nonnegative object ID, not a native sentinel”): LightAct re-creates a reloaded block's variables and leaves the getter nodes of the old ones in the layer's graph — they name no variable, are wired to nothing and carry LightAct's “no object” id. They do nothing in the show. The export reads past them, leaves them exactly as they are, and the panel says how many there are and in which layers; deleting them in LightAct tidies the graph.

**The bindings follow the show into the project the export just wrote** [0.22.8]: an export never writes the project it read — it writes a new file beside it (`Show__curves_<job>.la`), and saving under another name in LightAct makes one too. Bindings are kept per file, so pointing the panel at that new project used to start every song empty and the whole show had to be linked again. Now each song brings the bindings of the project it was working in — the file's own export lineage first, then the same folder, then the newest anywhere — and each row is re-pointed at the control of its name (or the Notch property it is proven to feed) in the project that was actually read, then judged like any other row: nothing is claimed, a control that is gone is still named on its lane.

A green line in BINDINGS says how many were carried and from which file; **START FRESH** drops them and binds that project from nothing. Lanes added since the last export are untouched by this — they bind as they always do, by identity or by AUTO-LINK. **Moods and colours** [0.23.1]: an export plays what StruKture plays, MOODS included — so when a mood fader is up the panel says so above the songs (**MOODS UP · baked into the export: Chaos 30 % — 2 lanes in 2 songs**, counting only what the export will take), each song's check carries the warning and the export's report records it; pull the fader to 0 to export the keys alone. A colour parameter is taken once you state its SPACE and ALPHA (right-click the parameter › COLOUR); the checks follow the lanes as you edit them, so a song turns ready without reading the project again.

**LightAct builds** [0.31.0]: the export writes projects saved by LightAct 4.16.0, 4.16.5, 4.17.0 or 4.18.0 — the file says which build saved it, and any other build is refused before anything is written, naming the builds it takes. A 4.16.5 Save keeps every exported key — measured on a whole show's export, opened and saved in LightAct 4.16.5.

**LightAct 4.17.0** [0.60.1] saves a project differently from 4.16 — new fields on timelines, sections and tracks, graph nodes of another kind, an asset kept by its file name only — but stores every control, curve and key exactly as 4.16 did (measured on a whole show saved by both). So the export, CREATE TIMELINES, NEW TIMELINES FROM and TIMECODE & ORDER all write into a 4.17 project, each record the way 4.17 itself writes it, and into a 4.16.5 project the way 4.16.5 does; NOTCH PARAMETERS and AUTO-LINK find a block through 4.17's asset records too. Until a 4.17 Save of an exported project has been checked, the export says so: open the copy in LightAct, check it plays, and save it once. A project saved by 4.17 may not open in 4.16.5 (its asset records crashed a 4.16.5 in testing) — if a machine of the show still runs 4.16.5, keep the show file in 4.16.5.

**LightAct 4.18.0** [0.69.2] stores all of this as 4.17.0 does, so the export, CREATE TIMELINES, NEW TIMELINES FROM and TIMECODE & ORDER write into a 4.18 project too. Checked in LightAct 4.18.0 on test projects: lanes on a layer's opacity, its mapping and a Notch block's parameters played as in StruKture, and a Save in 4.18.0 kept every key, section and Start TC. A 4.17.0 project StruKture wrote into opens and plays in 4.18.0 as well.

### GENERATOR reference

**GENERATOR** writes keys in one stroke into the selected track over a range (SONG, LOOP, the current SECTION, or CUSTOM beats), with REPLACE / ADD / MULTIPLY blending and a live preview. **RANGE** [0.25.0] writes into the KEYFRAMES range (the RANGE dialog's ✦ Open in GENERATOR picks the lane you right-clicked); with SNAP, SECTION and LOOP write on the bar, and SECTION is the section the playhead is in — after a jump from TIMELINE, PERFORM or KEYFRAMES' PgUp/PgDn, the section you jumped to. APPLY with nothing changed takes no second undo step, REPLACE leaves the lane outside the range as it was, and the footer shows the LightAct cost of a bound lane:

- **SHAPE**: sine, square, saw, triangle, pulse, random, bounce, step, tempo-locked at 1/4 – 64 beats per cycle with min / max / phase (width for pulse, steps and re-roll for random).
- **DRUMS**: an envelope per KICK / SNARE / HAT hit (attack, hold, release in beats, scaled by hit strength).
- **LYRICS**: the same envelope per sung word.
- **ANALYSIS**: sample a lane every N beats.
- **BEHAVIOR** [0.10.2]: bake a CURVE LAB behaviour of any lane exactly as the Curve Lab shows it (AS IN CURVE LAB) or with an override, with MIN / MAX and a DETAIL slider for the key count.

**The GENERATOR, expanded** [0.23.0] — 54 generators in a gallery, the five sources above among them (they work exactly as before):

- **WAVES** (tempo-locked: cycle in beats, MIN, MAX, PHASE): sine, triangle, saw, ramp down, square, pulse, step, random S&H, smooth random, random walk, bounce, exponential saw (a real curve — bends, not a staircase of keys), half sine, heartbeat, harmonic, and **CURVE** — any CURVE LAB shape repeated every cycle.
- **ENVELOPES** (once over the range): ramp, fade in, fade out, swell, ADSR, riser, drop, stutter.
- **RHYTHM**: euclidean (k pulses spread over n steps), a **16-step sequencer** you draw on, gate pattern (`x..x.x..`), strobe, accelerando, accents over the bar, swing pulses, polyrhythm, ratchet.
- **SONG**: section levels, section ramps, bar ramps, cue ramps (between CUE SHEET cues), downbeat pulses, song progress, tempo follow.
- **AUDIO**: drums, lyrics, analysis and behaviour (as before), band hits (the ANALYSIS bands), envelope follower, onset pulses, sample & hold.
- **MATH**: fractal noise, chaos, constant, line. **LANES**: copy lane (an echo / delay / mirror of another lane: time shift, invert, scale, offset), follow lane (another lane, smoothed).

The gallery opens with **RECENT** and **★ FAVOURITES** (right-click a tile), then category chips and a **search** (↑ ↓ to move, Enter picks, Esc clears); every tile is a small picture of what it makes, and one whose source is missing (no lyrics, no cues, no bands yet) is greyed with the reason. After a pick the gallery folds to one line (**change** reopens it) so the settings, **MODIFIERS** and the preview fit; the footer — blend, the key count, **✦ APPLY** — stays put. **MODIFIERS** shape whatever the generator made, always in this order: shift, reverse, swing, humanize, invert, depth fade, quantize, clamp, smooth, thin — each generator keeps its own. SWING (and SWING PULSES) swings on the song's own beat grid, tempo markers included [0.23.1]. The range adds **SELECTION** (the span of the keys selected in KEYFRAMES) and **VIEW** (the beats KEYFRAMES shows), the blend adds **MAX** and **MIN**. The preview is exactly what APPLY writes, drawn with the target lane's own interpolation, and every key a generator writes carries its interpolation explicitly and passes the same checks the LightAct export makes. Drop a CURVE LAB shape on the panel and it becomes the CURVE wave.

**Drag from CURVE LAB** [0.23.0]: any tile — an easing, a recipe, a BEZIER (with its handles as they are), CUSTOM, a ★ preset — drags; a click still picks it as before. **CURVE LAB…** in the KEYFRAMES footer opens it beside the editor. Over a lane, the lane shows what it would become (dashed) and a card says what will happen: dropped **on the curve between two keys**, a transition reshapes that segment — exactly, as an interpolation, when it is one (linear, In Cubic, Out Cubic, Section Rise), otherwise baked into keys that follow the shape within 0.002 — and an envelope (Punch, Breath …) rises from the segment and lands on its end; dropped **on empty lane space** (or with **Shift**), the shape is **stamped** over a bar at the snapped beat, from the lane's value there to the height you drop at — a transition (a rise or a fall, a ★ preset that rises) **ends on that height** and the lane carries on from there to its next key, or holds it after the last one [0.25.1: it used to jump back to the old value]; a hit or an envelope (hit, snap, Punch, Breath, a ★ note preset that starts at its peak) jumps to that height and comes back to the lane, which is unchanged outside that bar — the card says which (`carries on to beat 32`, `holds from there`); dropped **inside a selection**, every selected segment takes the transition.

The stamped keys are selected afterwards, ready to stretch with the box. The ⠿ grips drag the shape editor's current curve and the lane's behaviour (baked into the section under the drop). A drop is one ⌘Z; Esc cancels a drag. The right-click dialog has the common transitions as **SHAPES** too, for layouts without CURVE LAB.

### MOODS reference

**MOODS** are states (calm, chaotic, tense, glitchy, or your own) built from per-track gain / offset / invert. Pull a mood's fader and every track blends toward it; the keys stay as they are, the output changes. Moods stack in order, are MIDI-learnable (right-click the fader) and can be saved as device presets keyed by track name.

---

### MOVE LIBRARY — presets and saved work across the set

Open **+ PANEL › MOVE LIBRARY** for **MOVES**, **SNAPSHOTS** and **TEMPLATES**. MOVES opens on **BUILT-IN PRESETS**: 155 ready-to-use phrases across Fades, Envelopes, Pulses, Rhythms, Builds, Drops, Motion, Multi-lane looks and — from 0.58.0 — manimgx’s **Eases**, **Timing curves** and **Animations** ([below](#move-library--manimgx-eases-timing-curves-and-animations-0580)). Filter by category or search names and descriptions. Select a preset to read what it does, choose its destination lanes, then **PREVIEW**. A single-lane preset starts with the selected KEYFRAMES lane; multi-lane presets can match lane names automatically or use the destinations you choose. Missing lanes are reported in the preview. Placing a preset never creates lanes automatically.

The built-in collection stays available in every show. **KEEP IN PROJECT** or **KEEP ON THIS COMPUTER** makes a separate copy you can rename, delete or export. A **PROJECT** entry travels with the show and its package. **THIS COMPUTER** keeps a reusable copy on this device; opening another show leaves that collection alone. Switch to PROJECT or THIS COMPUTER to capture your own moves. Library JSON import/export transfers saved moves and templates without audio; a project package includes the project's collection and song snapshots, not the whole computer's collection. A failed device save reports the error and keeps the previous collection. Existing layouts still open the renamed panel; SONG LIBRARY in the set list remains the place for audio tracks.

Applying saved work writes ordinary editable keys and keeps a copy of the recipe with the song. Renaming, changing or deleting the library source later does not change those keys. Each applied action is one undo step; a whole-set template is one step reachable from any affected song. Undo and redo refuse if the work they would replace has changed since. Previewing changes nothing. **PREVIEW / COMPARE** and the apply controls stay in the panel footer while you browse; opening a preview brings its details into view. Export cost is an **estimate** of the resulting lanes, with unknown timing or targets called out; an estimate above the export limit needs explicit acknowledgement before committing. The actual LightAct export still checks its exact limits.

### MOVE LIBRARY › manimgx eases, timing curves and animations [0.58.0]

[manimgx](https://github.com/academa-labs/manimgx) is an open-source animation engine that speaks Manim’s language. The curves it times every animation with, and its animation presets, are built-in presets here, so a lane moves the way a Manim animation does without keying it by hand:

- **EASES** — the 30 standard eases: sine, quad, cubic, quart, quint, expo, circ, back, elastic and bounce, each in, out and in-out. Each is a one-bar move (4 beats) from the lane’s 0 up to its 1.
- **TIMING CURVES** — manimgx’s own 14, one bar each: Linear, Smooth (sigmoid) — manimgx’s default, steeper in the middle than the lane’s own Smooth — Smoothstep, Smootherstep, Rush into, Rush from, Slow into, Double smooth, There and back, There and back with pause, Running start, Wiggle swing, Lingering and Exponential decay.
- **ANIMATIONS** — 15 of manimgx’s animation presets as the lanes they move, at manimgx’s default run times, a second being two beats (120 BPM): Fade in, Fade out, Indicate, Blink, Wiggle, Flash, Circumscribe, Show passing flash, Draw border then fill, Write, Spiral in, Focus on, Broadcast, Apply wave and Rotating. Several have more than one lane — Flash’s **Head** and **Tail**, Wiggle’s **Swell** and **Rock**, Broadcast’s five **Ripples**, Apply wave’s five **Points** — matched to lanes of those names or to the destination lanes you choose. Each description says what the lane’s 0 and 1 stand for (Wiggle’s Rock: −3.6° and +3.6°; Focus on’s Dim: an opacity, 0 to 0.2).

A curve that swings past its ends — back, elastic, running start — is scaled so the whole swing fits the lane: Ease out back peaks at 1 and lands at 0.91, and its description says so. Wiggle swing rests at 0.5.

Search finds a preset by its manimgx name in any spelling — `easeOutBounce`, `ease_out_bounce` or `ease out bounce` — and Fade in also by the animations that move the same way (Create, GrowFromCenter, every Transform). The selected preset says what it plays and how closely, as a share of the lane: **exact** where the keys are the curve itself (the quad and cubic eases, Smoothstep, Linear, Lingering, Write, Blink, Rotating), **within 0.01%** for nearly every other curve — the bound the LightAct export keeps — and a little more where no key can be exact: a bounce lands, Wiggle’s Rock turns at the top of its quickest swing, and Circumscribe’s, Show passing flash’s, Spiral in’s and Apply wave’s windows open and close between the thousandths of a beat keys sit on, so those turns come up to half a thousandth of a beat early or late (0.013–0.063%); and a circle ease is vertical, steeper than any key can draw, for 1/32 beat — at its end for Ease in circ, at its start for Ease out circ and Slow into, either side of the middle for Ease in-out circ (up to 1.4% there, 0.01% elsewhere).

Placed, they are ordinary keys: stretch them with the box to any length, or turn a rise into a fall with the KEY dialog’s **INVERT** (it rounds values to 0.001) — Ease out bounce inverted drops onto the floor and bounces. Three are the same keys as a hand-made preset (Ease in cubic is Late rise, Ease out cubic Quick open, Linear Linear open), and Slow into is Ease out circ. **get_moves** lists them with `category` and `query` filters and each one’s manimgx source and accuracy. The curves are written again from manimgx’s formulas; its MIT licence is under [Open-source notices](#open-source-notices).

### MOVE LIBRARY › MOVES

A saved move captures a **RANGE**, **SELECTED KEYS** or a **PARAMETER**, including its lane names, component relationships, LINK setting and segment shapes. Its FRAME is the shared musical span; each lane keeps its own EXTENT inside or around that frame. Place it at the **PLAYHEAD**, a **SECTION**, or **EVERY FAMILY** occurrence. **ONCE / REPEAT** controls repetition; **SAME PLACE / END** chooses the section alignment.

Preview the proposed writes and any skipped lanes before applying. Names match only when they are unique; parameter/component identity provides another match. An ambiguous match is skipped and named so a repeated lane name cannot send the move to an arbitrary lane. Keys outside each written extent stay. During repetition, a lane that reaches the frame's end holds its final copied value until the next copy; a shorter lane leaves the destination's gap untouched. Moves keep cuts and full-precision custom eases, and refuse more than 200,000 generated keys.

You can also drag a saved MOVES tile onto an expanded KEYFRAMES lane. Releasing opens an **EXPORT COST** preview; **PLACE MOVE** commits it in one undo, while **CANCEL** or **Esc** abandons it. A single-lane move targets the hovered lane. A multi-lane move uses the destination lanes you chose for the selected move; other lanes match names and parameter components across the destination song.

### MOVE LIBRARY › SNAPSHOTS

Take a named snapshot of one lane, one parameter or all the song's lanes before experimenting. **COMPARE** shows a ghost plus the lanes that would be added, removed or changed. **RESTORE** applies that preview in one undo step. Changing the song or its work invalidates an old preview; compare again before restoring.

A lane or parameter restore leaves unrelated lanes alone. A whole-song snapshot restores its captured lane layout, including additions and removals shown by the comparison. A missing plain lane can be recreated. A lane-only snapshot of a missing or regrouped component is skipped; use a parameter snapshot to restore the complete group. Each song keeps **20 snapshots**. Taking another drops the oldest and names it in the result and LOG. Snapshots belong to their song and are saved with it.

### MOVE LIBRARY › TEMPLATES

A template carries a song's lane layout and parameter groups, SONG routes and semantic LightAct binding information. Keys are optional. Apply it to a selected destination song or the entire set: **layout only** is the default, and keyed destination lanes are preserved unless you explicitly choose overwrite. If any component of a parameter has keys, the parameter is protected as a whole. Optional keys keep their original beats; the preview reports keys past the destination song's end.

Existing destination identities and bindings survive matching; new lanes receive new identities. SONG routes are remapped to the destination, while ALL routes stay as they are. LightAct bindings are matched by control name or Notch identity. A binding that cannot be resolved remains visibly pending and unbound, so another show's native IDs cannot silently target an unrelated control. The preview names skipped lanes and unresolved bindings. Applying the same template again does not duplicate equivalent lanes, routes or bindings.

---

## 8. Stems and lyrics

### Make and audition real stems

Install the models first in **Settings › MODELS & PROJECT**. This is the main prerequisite for obtaining real separated audio and preparing vocal lyrics. A row marked **DONE** alone does not establish that a true separation was made: when no usable engine or linked disk path exists, Create stems can show analysis-derived strips instead.

1. Check that **Stem engine** says **READY**, and that the lyrics engine/models are installed if you also want lyrics.
2. Import or relink the song through the desktop file picker so StruKture knows its full disk path.
3. Load the song and let analysis finish.
4. Confirm its **L · ST · R** music-channel choice. Separation processes the selected music side for a music/LTC file.
5. Press **CREATE STEMS** in the STEMS panel's header [0.59.0] — or **SET LIST › song ⋯ › Create stems**, the same job. The button reads **CREATING… 42%** while the separation runs (the set-list action shows **RUNNING…**). The list beside the button chooses what separates the song [0.67.0]: Demucs, or [DeFormer](#deformer--other-opens-into-its-instruments-0670), which also opens OTHER into its instruments. **DEFORMER · INSTALL…** there opens Settings, where it is downloaded.
6. Open **LOG** to read progress messages, including the backend/model and output directory.
7. When finished, the log reports the separated stems ready, the song menu shows **DONE**, and the **STEMS** header reports the separated-stem count and model.
8. Open **STEMS** and press play. From 0.59.0 each stem is a row with its own waveform under **MASTER** (the full mix), drawn across the whole song on one scale, the playhead through all of them. It is shaded by the lows, mids and highs that stem holds, in your waveform colour scheme [0.68.0]; the stem's own colour is its name and the bands where it plays. Click or drag on any waveform to move the playhead. **S** solos a stem, and solos add up — S on DRUMS and on BASS plays the two together. **M** takes a stem out of the mix. The rows that are not heard dim, and the header confirms **playing: DRUMS + BASS · separated** (or **all but VOCALS**).
9. **■ FULL MIX** in the header switches every S and M off. INSTRUMENTAL is the song without its vocals: DRUMS, BASS and OTHER played together [0.67.1]. It is heard alone and has no M. What you solo or mute belongs to the loaded song: it ends when another song is loaded, and SHOW CHECK flags it while it is on — a show must not go out on a part of the mix.
10. Use **FOLDER** in the STEMS header or the song's **Reveal folder** action to inspect the saved WAV artifacts in File Explorer.

**▸** on a row opens its analysis strips under it — what the cards showed before 0.59.0: drum events and density, bass notes and envelope, vocal activity/energy/brightness, instrumental energy. Without separated files a row shows the stem's curve as the analysis estimates it (*derived from the analysis*), **S** is a filtered approximation of one stem at a time (the header says **preview: <stem> · filtered approximation**), and **M** and **→ CUES** wait for CREATE STEMS. That can help inspect a range, but it cannot supply the vocal WAV needed by the lyrics engine.

**The parts of OTHER [0.67.0].** For stems made by [DeFormer](#deformer--other-opens-into-its-instruments-0670), **▸** on OTHER also opens the instruments in it, each a row of its own: E-GUITAR, AC GUITAR, PIANO, KEYS, STRINGS, WIND, TUNED PERC (pitched percussion), SITAR and SFX. Only the ones the song has are listed: a part that is never more than a faint trace (35 dB under the song's loudest second) gets no row, and stays in OTHER. Their audio is read when you open OTHER, for the loaded song only, so the rows say *loading…* for a moment, also after a song change. **S** hears a part alone or with other stems, **M** takes it out and leaves the rest of OTHER playing, and **→ CUES** writes its IN and OUT. OTHER is all of its parts added up, so OTHER and one of its parts take each other's place when you press S. Lyrics and exports use the same DRUMS, BASS, VOCALS and OTHER as before. A show package with stems and a BACKUP copy carry the parts too, so such a song's stems can take up to three times the space.

**IN and OUT [0.59.0].** A separated stem's row shows where it plays: a band over each stretch, a line where it comes in and where it goes out. A pause shorter than two bars is a breath, not an OUT, and a stray hit under two beats is left out. **→ CUES** on the row writes those moments into CUE SHEET — *VOCALS IN*, *VOCALS OUT* — as GENERAL cues in the stem's colour, in one undo step; a stem that plays to the song's end gets no OUT. Doing it again replaces the cues it made; one you renamed, or gave a department or notes to, stays yours, and no new cue is laid on its moment.

Stems are stored under the song's **Stems** folder and their references survive reopening. Audio can be loaded again when the song becomes active. Repeated separations can leave earlier output folders on disk; the show points to the separation it currently uses. If you change the song's music channel, **REDO · CHANNEL** means the previous files need a fresh separation for this choice.

### Stem troubleshooting

| What you see | What to check |
|---|---|
| Filtered preview; no true vocals | Install the stem engine, link the file through **Relink audio…**, load/analyse the song, then run **Create stems** again. |
| Create stems produces no separated result | Read **LOG** for the worker error and path; verify READY and source availability. The panel may still display analysis-derived strips. |
| **REDO · CHANNEL** | The song's L/ST/R choice differs from the separation. Make stems again using the current music side. |
| Header says stems exist but S says filtered | The saved files were not successfully decoded/re-attached. Check that the stem paths still exist and read the individual file warnings in LOG. |
| **M** is greyed, or a row says *derived from the analysis* | The song has no separated stems, or that stem's file did not load: CREATE STEMS (or read LOG for the file warning). |
| OTHER has no parts to open [0.67.0] | These stems were made by Demucs. Install DeFormer, choose it in the list beside **↻ CREATE AGAIN**, then press that button. |
| A part of OTHER says *no audio, see LOG* [0.67.0] | Its file is missing or could not be read: see LOG, or make the stems again. Until then no part can be muted; S still works on the others. |
| Separation takes time | Leave the worker running and read its changing progress in LOG. Processing time depends on the audio, device and installed engine. No fixed time-per-song is promised. |

### Get lyrics and turn words into show events

**LYRICS** transcribes the isolated vocal stem and saves words with their start/end times. It is a preparation task, not a live microphone transcription panel. Automatic transcription and forced alignment run locally using the installed models.

### Your first transcript

1. Install the stem and lyrics engine/models in **Settings › MODELS & PROJECT**.
2. Load a linked song and let its analysis finish. Select the correct music side for a music/LTC file.
3. Open **+ PANEL › SONG & ANALYSIS › LYRICS**, or **TIMELINE › OPEN LYRICS**.
4. Leave the model picker on **auto** initially. The engine line shows the selected transcription model, CPU/GPU and whether an aligner is available.
5. Optionally type known spellings, artist names or words you know are sung into the hint field. A hint helps uncertain recognition; use PASTE LYRICS when you want an exact text instead.
6. Choose **GET LYRICS**. If real matching stems are missing, StruKture separates them first and then transcribes VOCALS. Matching existing stems are reused.
7. Watch the progress bar and phase message. Once complete, the panel shows word chips grouped into lines, a word/line count, language and model information. With the aligner installed, a second short phase — *timing every word to the vocal stem* — follows on its own [0.37.1].
8. Play the song. The current word highlights and scrolls into view. Listen through uncertain words and important cue points before programming them.

### Several listeners, one vote (NVIDIA GPU)

A transcription model hears a song a little differently every time: one reading misses a line another one catches, and each gets different words wrong. So with an NVIDIA GPU, **GET LYRICS** listens five times in different ways and keeps, word by word, what enough of the readings agree on [0.66.0]. A word only some of them heard shows as unsure, so the marked words are the ones to check first.

When a second large model is installed (`large-v2`, `large-v3`, `distil-large-v3` or `medium`), it listens four more times: two models mishear different words, so the vote is right more often. `large-v2` is the best partner for `large-v3`. The LOG names both models and says how many readings the lyrics were put together from. This takes longer than before, usually one to four minutes a song. If the card has no room for one of the readings, that one is left out and the LOG says so. `distil-large-v3` knows English only, so it does not listen to a song in another language.

The language is now found from the whole song. Before, it came from the first half minute, and an intro of held vowels or chopped samples could turn an English song into another language. If the words still come back in the wrong language, pick the right one in **language** beside the hint field and choose **RE-SCAN**. The choice stays with the song's lyrics [0.66.0]. Lyrics in scripts other than Latin (Russian, Greek, Arabic, Japanese) are transcribed and can be pasted too, but keep the transcript's own word times: the aligner only knows A to Z.

On the CPU, GET LYRICS works as it did, and only finds the language the new way, from three places in the song, which takes some seconds more. A sung word that every reading mishears stays wrong: use PASTE LYRICS when you have the words.

### Words that land on the voice

The transcription model hears *which* words are sung well, but its word times run early: a word after a breath starts the moment the word before it ended, up to two or three seconds before it is sung. So from 0.37.1 every transcript also goes through the aligner, which finds where each word really starts in the vocal stem — a line's first word on the singer's first breath of sound — and keeps the word lit while the voice holds it, dark through a breath. The meta line then reads **N/M timed by the aligner**.

Lyrics transcribed before 0.37.1 keep their old timing until you choose **♪ TIME TO VOICE** in LYRICS (TIMELINE's reader offers the same button, in pink, while a song's lyrics are untimed). It works on the lyrics as they stand — transcribed, pasted or corrected by hand — takes a few seconds and needs the vocal stem and the aligner. Run it again after correcting words. Each word is looked for near the time the transcript heard it at [0.66.0], so running it again gives the same times. A word stays lit for three seconds at most after its last letter: singing that goes on longer than that is usually something the text does not have.

**After a pause, to the millisecond** [0.48.2]. The aligner works in 20 ms steps and marks a word by its vowel, so a word sung after a pause could start up to half a second off — and a lyric line shows on its first word. Now, where the vocal stem rises out of a pause into singing near a word's start, the word starts at that rise, to the millisecond. A word the voice runs into without a pause keeps the aligner's start. The LOG says how many words started where the voice comes in. On the songs checked with earshot, those starts landed within 10–20 ms of the voice.

**Is it timed to the voice?** [0.48.2] SHOW CHECK lists every song whose lyrics were never timed to the voice, or had words changed after, with a **TIME TO VOICE** button for each. **CSV WORDS** says the same in the LOG before it writes. Lyrics transcribed before October 2026 (0.37.1) count as never timed until you run it.

**One song, several shows** [0.48.2]. A show file keeps its own copy of each song's lyrics. When a show opens, the newer of its copy and the song library's wins — newer by when they last changed; for lyrics from before 0.48.2, which carry no such time, the copy timed to the voice wins over one that isn't, else the show's, as before. So lyrics timed in one show (or by a model over MCP) are not put back to the old timing by another show saved before. Lyrics you FORGET in a show stay forgotten there. When a show takes the library's lyrics the LOG names the songs and the show shows unsaved: save it to keep them in it too.

The readers light a word when it is *heard*: they follow the audio coming out of the speakers, one output latency behind the playhead.

**auto** chooses the best installed suitable model. With CUDA available, full large-v3 ranks first. On a CPU-only setup, auto skips full large-v3 and medium; it prefers distil-large-v3 when installed, then small/base and other available models. You can explicitly choose an installed transcription model in either the panel or settings. The wav2vec2 aligner is an alignment model and is intentionally excluded from this transcription picker.

**CANCEL** cancels the currently running transcription or alignment job. During the preceding Demucs separation stage, no transcript job exists yet, so this cancel button has no effect on that separation. Wait for the phase to finish or consult LOG.

### Find and correct words

Click a word to select it and seek to its start. **Shift-click** extends the range; Ctrl-click also extends it. Hover shows its start, end and recognition confidence. Low confidence words are visually marked; dashed words indicate estimated timing.

Double-click a word to edit its spelling. Enter or leaving the field saves the correction; Escape abandons the field edit. Saving an empty word removes it. This editing changes the text; it does not move the word's timing. Paste and realign when you need the model to place corrected full lyrics against the audio.

Use the search box to find words. **Enter** goes to the next match, **Shift+Enter** the previous, wrapping when necessary. **[** and **]** seek previous/next word. **Shift+[** and **Shift+]** seek one second before the previous/next line so you can hear the entry. Clicking a line number selects its whole phrase and seeks one second before it; double-clicking that number sets the phrase as the loop.

### Paste the lyrics you know

1. Choose **PASTE LYRICS** and paste one line for each sung phrase, following the performed order and repeated lines.
2. The paste box ignores structural annotations such as `[Chorus]`, `(Bridge)`, `(Guitar solo)` and `(x2)`. Provide the actual repeated words where you want them timed in the arrangement. A sung line in brackets, such as a backing vocal or an echo, is a line like any other [0.66.0].
3. Choose **ALIGN TO AUDIO**. If no transcript exists, the app first attempts to create one. It matches your words to recognized words for timing, then uses the installed acoustic aligner against the vocal stem when available.
4. Read the alignment summary: how many words were timed by the aligner, matched to the transcript or remained unsure/estimated. Play difficult entries to check them.
5. Dashed timing is an estimate, not proof that the exact word was heard there. If transcription/aligner is unavailable, the app can still place pasted words approximately; install/repair the engine and retry before treating those timings as exact.
   The aligner looks at the whole song at once and starts from where the transcript heard each word [0.66.0], so a line the transcript missed, or a long run of one repeated word, no longer pushes the lines after it out of place.
6. Choose **PASTED** to edit the supplied text and realign. **REMOVE PASTED** restores the engine's words. **CLOSE** leaves the currently saved lyrics unchanged and discards unsubmitted paste-box edits.

**RE-SCAN** runs the selected transcription model again. It rebuilds stems when the music channel changed, and rematches previously pasted lyrics against the new transcript before attempting alignment again. Use it after adding spelling hints or trying another installed model.

### Turn a lyric selection into a show

Select a word, then Shift-click the last word in the phrase. The footer reports the selected span and exposes these actions:

| Control | Result |
|---|---|
| **PLAY** | Seeks to the first selected word and starts playback. |
| **LOOP** | Sets the selected words as the transport loop. |
| **→ CUE** | Creates a cue at the first word, named from the selected text. Choose general, lighting, video, audio, laser, pyro or stage in the department picker. |
| **→ NOTE** | Creates a signal note on the chosen lane spanning the phrase. Placement is quantized to quarter-beat units and the minimum note duration is half a beat; inspect the created note when exact syllable placement matters. |
| **→ KEYS** | Writes one envelope per word into the chosen keyframe track, using GENERATOR's attack/hold/release shaping and blend choice. Select an existing track or choose **+ new track**. |
| **→ RANGE** | Sets the GENERATOR's custom range around the phrase so you can apply another generated shape over it. |
| **CLEAR** | Releases the selection without deleting lyrics. |

Use **CSV WORDS** to export one row per word with seconds, duration, timecodes, confidence, estimated status and line text. **CSV LINES** exports one row per line with seconds/timecodes and text. Timecode uses the project's selected frame rate and that song's TC offset. On the desktop, a fingerprinted song writes into **Songs › <song> › Lyric Visualizer** [0.47.1] and opens that folder; otherwise a save dialog is used. Both files are made for lyric visualizers [0.47.0] — see the next section.

**FORGET** immediately removes the song's lyrics, timing and pasted text from the project with no undo. GET LYRICS can transcribe again. Do not use FORGET merely to clear a word selection.

### Lyric visualizer in Notch or TouchDesigner [0.47.0]

Every song keeps its lyric visualizer in a folder of its own, **Songs › <song> › Lyric Visualizer** [0.47.1]. **CSV WORDS** fills it:

| File | What it is |
|---|---|
| `<song> words.csv` | The lyrics, one row per word (the columns are below) |
| `Lyric Visualizer.toe` | A ready TouchDesigner project: open it, press play, and the song plays with its lyrics on screen |
| `Lyric Visualizer.dfx` | A ready Notch project: open it in Notch Builder, press play, and the song plays with its lyrics on screen [0.48.0] |
| **StruKture Lyrics Scene.js** | The Notch scene script that project runs: one Javascript node that builds the text, camera and lights and plays the lyrics on them |
| **StruKture Lyrics.js** | Notch's reader alone, for a scene of your own: it only writes into your Text nodes |
| **strukture_lyrics.py** | TouchDesigner's reader, which `Lyric Visualizer.toe` runs, and which you can use in a project of your own |

**CSV LINES** adds `<song> lines.csv`. A model can do the same with `export_lyrics`. Exporting again refreshes the CSVs and the scripts, but never adds a project to a folder that already has one: once you've changed and saved it, it's yours. TouchDesigner numbers its saves (`Lyric Visualizer.1.toe`, `.2` …, earlier ones in `Backup`); delete them all and press **CSV WORDS** for a fresh one [0.47.2]. Notch saves over the `.dfx` it opened; delete it and press **CSV WORDS** for a fresh one [0.48.0]. Get the timing right first — **♪ TIME TO VOICE**, then a listen through a few lines — because the visualizer shows the words exactly where the CSV puts them.

The files read as plain tables: numbers are bare, and text is in quotes only when it holds a comma, a quote or a space at its edge. Times are **song seconds**, the clock the StruKture Link node in Notch (NOTCH BRIDGE › TEST LIVE) and the Struks Link in TouchDesigner follow. Each row also carries frames at the project's frame rate and show timecode with the song's TC offset, for a timeline that chases timecode.

| `<song> words.csv` column | What it is |
|---|---|
| line, word_index, word | The line number (1 …), the word's place in its line, the word as sung |
| start_s, end_s, duration_s | When the word sounds, in song seconds |
| start_tc, end_tc | The same as show timecode (the song's TC offset added) |
| confidence, estimated | The transcriber's confidence 0–1; estimated is 1 when the word's timing was guessed |
| line_text | The whole line |
| number | The word's number through the whole song (1 …) — TouchDesigner's table row |
| start_frame, end_frame | Song seconds × the project's frame rate |
| words_in_line, line_start_s, line_end_s | The line's size and span |
| line_so_far | The line up to and including this word — a karaoke reveal |

`<song> lines.csv` has one row per line: line, start_s, end_s, start_tc, end_tc, text, duration_s, start_frame, end_frame, words, gap_after_s (the silence before the next line) and next_text (the next line, for a preview).

**The ready TouchDesigner project:** open `Lyric Visualizer.toe` and press play (space bar). When it opens it finds the words CSV beside it, and the song's audio file, music side and length in the song folder's `song.json`; the TextPort says which audio file it plays. The song plays from TouchDesigner's timeline (a song with timecode on one channel plays only its music side, on both speakers). `out1` shows, at 1920×1080, the line being sung (dim) with the words sung so far over it in pink, the word sounding now (large, popping as it starts) and the next line below — and, in yellow at the bottom, **live**: the line only while it is sung [0.48.1]. Inside, `lyrics` (a Script DAT) holds the lyrics at the playhead as a table, and `lyrics_chop` holds the progress values as channels for animating. To follow StruKture instead of TouchDesigner's timeline, set **Timeop** on both to the Struks Link's out3 and switch `audio_out` off.

**The ready Notch project** [0.48.0]: open `Lyric Visualizer.dfx` in Notch Builder and press play.

- The composition carries the song's name and is exactly the song's length.
- The song's audio is inside the project, on a Sound Loader called **Song Audio**, with its waveform on the timeline. A song with timecode on one channel brings only its music side (the copy StruKture keeps in the song folder's `cache`). Notch's audio is for previewing; at a show, play the music from StruKture and let Notch follow it with the StruKture Link node.
- The Nodegraph holds three titled boxes: **STRUKTURE** (the Javascript Node running StruKture Lyrics Scene.js, and Song Audio), **LYRIC SCENE** (renderer, camera, light) and **LYRIC TEXT** (LYRIC WORD, LYRIC LINE, LYRIC NEXT and LYRIC LIVE). The viewport looks through Lyrics Camera.
- **LYRIC LIVE** (yellow, under the others) shows a line only while it is sung: it appears the moment the line's first word starts and goes when its last word ends — for concerts and lyric videos. LYRIC LINE still shows each line a second early and holds it a second after. The script makes LYRIC LIVE when the project opens; save the project to keep it. A `Lyric Visualizer.dfx` from 0.48.0 carries the script from before it: delete it and press **CSV WORDS** for one with LYRIC LIVE [0.48.1].
- The project holds its own copies of the CSV, the script and the audio, so it plays on another computer too. On this one, export again and the script picks up the new CSV while Notch runs.
- A Text node draws Windows-1252 characters: accents, dashes and curly quotes show, and a character it can't draw (Chinese, Japanese, emoji) shows as `?`. That goes for both Notch scripts.

The project is written only when StruKture has the song's audio on disk; if it hasn't, the LOG says why and the rest is written as usual.

**The scene script in another Notch project:**

1. In Notch Builder, open the project, or start a new one.
2. Make the composition as long as the song. A new one is only 30 seconds, and the lyrics stop where it ends. Select the composition's root node, choose **Edit › Node/Composition Settings** and set **Composition Time** — it reads MM:SS:FF, so `04:23:00` is 4 minutes 23. The script's header says the length for this song, and if the composition is still too short the Log says exactly what to type [0.47.3].
3. Drag `<song> words.csv` and **StruKture Lyrics Scene.js** into the **Resources** panel.
4. In the Nodegraph, add a **Javascript Node** (Scripting › Javascript Node) and set its **Javascript File** to StruKture Lyrics Scene.js. It runs at once, even while Notch is paused: under the composition's root (found by its type, so it needn't be called Root) it makes Lyrics Renderer, Lyrics Camera, Lyrics Light and four centred Text nodes — **LYRIC WORD**, **LYRIC LINE**, **LYRIC NEXT** and **LYRIC LIVE** — spanning the whole composition, in a column right of the root in the Nodegraph. To box a group with a title, select its three nodes and press Shift+K — the column leaves room for it. **View › Log Window** shows what it made, and names any property this Notch doesn't have.
5. Set the root's **Current Camera** to **Lyrics Camera** to see the scene framed — Orbit View is the editor's own camera — and press play: the lyrics follow the timeline. Save the project. From then on the script only writes the text: move and style the Text nodes as you like. Lengthen the composition later and the scene's nodes follow it.

**In a Notch scene of your own:**

1. Drag `<song> words.csv` into **Resources**.
2. Drag **StruKture Lyrics.js** into **Resources** too, add a **Javascript Node** (Scripting › Javascript Node) to the composition and set its **Javascript File** to it. Its `LYRICS_CSV` is already that song's file name.
3. Add Text nodes named **LYRIC LINE**, **LYRIC WORD**, **LYRIC NEXT** and **LYRIC LIVE** — any of them; a missing one is skipped. **Attributes › Justification** 2 centres a Text node's text (0 left, 1 right).
4. Make the composition at least as long as the lyrics (**Edit › Node/Composition Settings › Composition Time**); the Log says so if it isn't.
5. Play. LYRIC LINE shows the line being sung, LYRIC WORD the word sounding now, LYRIC NEXT the line after it, and LYRIC LIVE the line only while it is sung — from its first word to the end of its last [0.48.1]. With the StruKture Link node in the same composition and TEST LIVE on, Notch follows StruKture, so the words land where they're sung.

The settings sit at the top of the script, in Notch's script editor: `LINE_MODE "sofar"` reveals the line word by word; `PREROLL` and `HOLD` (1 s each) show LYRIC LINE's line before its first word and keep it after its last (LYRIC LIVE never does) unless the next line is due; `OFFSET` matches the StruKture Link node's offset; `EXPOSED` takes the unique ids of three exposed float properties to drive with the word's progress 0–1, the line's progress 0–1 and 1 while a word sounds — scale or glow the text on the word. Export again and the script reads the new CSV within two seconds.

**In a TouchDesigner project of your own** (no kit needed):

1. Add a **Text DAT**, point its File parameter at **strukture_lyrics.py** and turn on Sync to File.
2. Add a **Script DAT** and/or a **Script CHOP** and set its Callbacks DAT to that Text DAT. It gets a **Lyrics** page (if it doesn't, pulse **Setup Parameters** on its Script page): **Csv** (the words CSV), **Timeop** (the Struks Link's out3, whose `t_song` follows StruKture — leave it empty to use TouchDesigner's own timeline), **Clock** (the song second the lyrics are read at — leave its expression alone: it's what makes TouchDesigner update the lyrics every frame; a Lyrics page from before 0.47.3 lacks it, so pulse **Setup Parameters** again) [0.47.3], **Offset**, **Preroll** and **Hold**.
3. The Script DAT is a name / value table — line, word, line_text, line_so_far, word_text, next_text, word_progress, line_progress, sung and live_text (the line only while it is sung, without Preroll or Hold) [0.48.1] — so a Text TOP shows `op('script1')['line_text', 1]`. The Script CHOP has the numbers as channels (line, word, word_progress, line_progress, sung, and live: 1 while a line is sung) for driving scale, opacity or a pulse.

It reads the CSV again when the file changes. The Notch script and the TouchDesigner module follow the same rules and are tested against the same expectations, so the two show the same line at the same moment.

### Read lyrics in TIMELINE

The reader shows the current line with its word highlighted and the next line below. In a vocal gap it can show **UPCOMING**. Click words to seek/select; Shift-click extends the same selection used by LYRICS. The previous/next arrows seek to neighboring line starts. **FIT LINE** frames the displayed phrase in the timeline with a little margin and reveals its lane. **OPEN LYRICS** opens the full editor, using the panel already in the workspace if present.

**TIME TO VOICE** appears in the reader while the song's lyrics still have the transcription's timing; see *Words that land on the voice* [0.37.1].

**LYRICS FOCUS** in the timeline toolbar shows WAVEFORM, LYRICS and VOCAL while you verify timing. Switch it off to return to all lanes; the lane-collapse preferences are retained.

### Lyrics troubleshooting

| Symptom | Recovery |
|---|---|
| No vocal stem / “create the real stems first” | Install models, relink the original disk file if necessary, load the song, and use GET LYRICS or Create stems. A filtered vocal preview is insufficient. |
| Engine not ready or lyrics engine/model missing | Open **Settings › MODELS & PROJECT**, check status and run the appropriate install/repair action. A READY stem engine alone can still lack a lyrics model. |
| Create stems (or GET LYRICS, which makes them first) ends with *could not create temporary normalized stem* or *UnicodeEncodeError: 'charmap' codec can't encode character* | Fixed in 0.63.2. Before it, a song whose library folder has a long name — a video title, often — put the stems past Windows' 260-character path limit, and a title with a character outside Windows' code page (a full-width colon `：`) stopped Demucs. Update, then run **Create stems** or **GET LYRICS** again; nothing has to be renamed. |
| Every transcription fails with *open() got an unexpected keyword argument 'metadata_errors'* | The stem engine was installed with PyAV 19, which the lyrics engine cannot read audio with. **REINSTALL STEM ENGINE** [0.52.2] puts PyAV 18 back and keeps your models; on an NVIDIA machine still on the CPU PyTorch it also brings the GPU one (about 3 GB). |
| No words found | Listen to the separated VOCALS first. An instrumental, badly isolated vocals or recognition failure can yield no trusted words. Paste the known lyrics and verify whether the aligner can place them. |
| Wrong spellings or proper names | Add a hint and RE-SCAN, correct individual word text, or paste the exact performed lyrics and align. |
| Repeated/wrong words or missing lines | Inspect the vocal stem and try PASTE LYRICS, another installed model or RE-SCAN. Check the dashed estimates rather than accepting every chip as an exact detection. |
| Words light early, before they are sung | The lyrics still have the transcription's timing. Choose **♪ TIME TO VOICE** (LYRICS or the TIMELINE reader) [0.37.1]. |
| Pasted words have approximate timing | Verify the aligner is installed. Read the timing summary and LOG, then align again. A failed acoustic alignment retains the text-matched timing instead of erasing the supplied text. |
| Old lyrics after changing L/ST/R | RE-SCAN to separate the current music channel and replace the recognition result. Existing lyrics remain until a new successful result is saved. |

---

## 9. Cues

**CUE SHEET** lists cues with a department (general, lighting, video, audio, laser, pyro, stage, camera — or a cue type of your own from [CUE LANES](#cue-lanes--cue-a-show-by-tapping-along-0590) [0.59.0]), a name, notes, the time and the SMPTE value. **+ MARK** or the **M** key drops a cue at the playhead; **Generate cues** (song ⋯ menu) seeds cues from sections and big hits. Click a row to open its card (edit name, department, notes, nudge time), click the flag on the waveform or timeline for the same card. Filter by department with the chips, and search cue names, notes and departments with the search field. The counter shows matching / total cues; CLEAR resets both filters. **CSV** exports all cues, or **CSV FILTERED** exports only the visible matches with their original cue numbers and song timecode offset. **PAPERWORK** [0.59.0] writes the whole show as one `.html` page — the set list (length, BPM, where each song starts, its cue count, the totals), every song's cue sheet, then one cue sheet a cue type across the show (every LIGHTING cue, every PYRO cue, song by song, each with its number in its song). Open it in a browser and print it, to paper or with *Save as PDF*: each sheet starts a page. A song that was never loaded in this session lists no cues, and fillers are left out. Each cue's progress bar counts in from the previous cue and reads DONE ✓ once passed, which is what PERFORM shows on stage.

**CAMERA — the live cameras [0.61.5].** CAMERA is a department of its own, apart from VIDEO: VIDEO is what the screens play, CAMERA is what the cameras do — a shot to take, a PTZ to move, the handheld to the pit. It is everywhere the other departments are: its chip here (magenta) and in CUE CALLER, so the camera director's computer can call only CAMERA cues; its lane in CUE LANES (key **8**); a choice on a cue's card; its own sheet in PAPERWORK; *SK CAMERA* in TO GRANDMA3; `/strukture/cue/camera` from CUE OUT. A REAPER marker named `CAM · …` or `CAMERA · …` comes in as a CAMERA cue.

**FOLLOW — the next cue stays in view [0.61.4].** With **FOLLOW** on (beside the search field; on unless you turn it off, kept on this computer), CUE SHEET scrolls by itself while the song plays and after any jump: the **NEXT** cue — the first after the playhead, tagged NEXT with its countdown — is the second row, the cue that just went above it, so you never scroll to find what comes next. It moves when the next cue changes, not all the time, and it follows the cues shown: with a department chip or a search on, the next of those. Scroll the list yourself (wheel, touch, the scrollbar) and FOLLOW waits — the button reads **PAUSED** — then picks up again 8 seconds after you stop; click it to pick up at once, or (when it reads FOLLOW) to turn it off. A click on a row still jumps there and opens its card. Near the song's end the list cannot scroll further, so NEXT sits lower down, still in view. For the call itself in big letters — STANDBY, the countdown, GO — keep [CUE CALLER](#cue-caller--standby-the-countdown-go-0450) beside it.

**ADOPT CUES** [0.40.0] brings the DJ's rekordbox cues into a song: hot cues A–H and memory points, with the names and colours the DJ gave them.

In CUE SHEET it takes them for the active song from a deck that has the song's track loaded (DECK SYNC on), else from the rekordbox XML imported in DECK SYNC. On a deck in DECK VIEWER, **ADOPT n CUES** takes that deck's cues into the song the deck plays — any song of the set. When it cannot adopt, the button is greyed and its hover says why.

Each becomes a GENERAL cue in rekordbox's colour, at its rekordbox time plus DECK SYNC › TRIM — the time FOLLOW plays it at. A loop becomes a cue at its start. Unnamed cues are called HOT CUE A (HOT LOOP A for a hot loop), MEMORY CUE or MEMORY LOOP; a named hot cue reads *A · Drop*. The card says REKORDBOX, and GENERATE leaves these cues alone. The colours from a deck are read from the player and may need checking against its screen; the rekordbox XML's are rekordbox's own.

Adopt again after the DJ changes them, or after a TRIM change. Each cue is updated in place, never added twice, and what you did stays: a cue you nudged keeps its offset, and a name, department or notes you gave it stay. A cue you renamed or gave a department or notes that rekordbox moved by more than half a second, or renamed, is **held** where you placed it — the LOG line counts it and CUE SHEET's note says where rekordbox has it now; move it yourself, or delete it and adopt again. A cue rekordbox no longer has goes, unless you gave it something. A player's older list carries only hot cues A–C and memory points, without names or colours: adopting from it changes only those, and never moves a cue by the few milliseconds its coarser times round to; a cue first adopted from it takes rekordbox's name the next time you adopt from the full list or the XML. Cues more than a quarter second past the song's end are left out. When adopted cues come before others, the show's cue numbers move — the LOG line says which (export the CSV again for the crew) — and a LightAct cue trigger taken from a moved cue is named, because it does not move with it.

It is one undo step in that song (Ctrl+Z while it is the active song). The song that is playing is refused — its cues do not change mid-song; adopt the next one while the DJ cues it up. A song the library is holding back because its song.json cannot be read is refused.

---

**Settings › AUDIO › PLAYBACK** [0.17.22]: **Output device** lists the machine's audio outputs (an interface output, HDMI, the system default) and routes StruKture's playback there; ↻ REFRESH DEVICES re-reads the list after plugging something in. **Output channels** says what plays: MUSIC (the song's music channel as set in the set list, the default), STEREO (the file's two channels as they are, so a timecode side goes out too), LEFT or RIGHT (that channel of the file on both outputs). Changing either while playing restarts playback in place. **TIMECODE OUTPUT** [0.17.23]: a second output on its own device carrying LTC, so the music can go to the room while a rig that chases LTC from an audio input (LightAct, Resolume, a console) gets the timecode from another output of the same machine. From 0.38.0 it is set up in **Settings › TIMECODE › LTC OUT** — and it no longer needs a file with a timecode side: LTC is generated from the show clock for every other song (see *StruKture is the clock*); the AUDIO tab keeps a status line and a shortcut there.

The LTC output has its own low-latency path to its device (from 0.17.25; the media-stream path of 0.17.23 lagged by 100 ms or more). The two outputs are aligned by their measured output latencies and held together by a drift check every second; the status line shows both latencies. The **Timecode lead** covers what is left: the chasing app's own decode and render delay. The timecode is aligned to the music *as heard*, which is one output latency (about 40 ms) after the SMPTE readout; a chasing app decodes each frame at its end and adds its input and render time, so its display reads two to three frames behind the readout while its output lands on the room. **What a chasing app reads** under the rows states these numbers for your devices; **LEAD = READOUT** (or **+ 1 FRAME**) sets the lead that makes the app's display match the readout, and its own output delay is added on top by ear [0.17.26].

With the timecode output cabled back into a capture input (or the house LTC on one), the status line also reads `LTC at the capture input reads N ms behind the playhead`, a direct check of the whole path. The status line under it says which side goes where for the active song. The timecode side is kept in the song folder as `cache/tc-<side>-16.wav` beside the music cache, so a switch to a cached song keeps the timecode running; a song without that cache yet decodes its original file once (a few seconds; the LOG says `timecode side … ready`) and caches it for next time [0.17.24].

### REAPER round trip — markers and regions in and out

From 0.40.0 a song's cues and sections travel to and from REAPER, so a lighting or pyro programmer can time the show there and StruKture plays it — and the other way round.

| From REAPER | → cues | → sections |
|---|---|---|
| a REAPER project (`.rpp`) | its markers | its regions |
| a marker / region CSV from REAPER's Region/Marker Manager | the rows numbered `M1`, `M2` … | the rows numbered `R1`, `R2` … |
| a `.mid` | its cue-point events | its marker events (a section from each to the next, or to the song's end) |

A region never becomes a cue. REAPER's `=START` and `=END` render markers are left out (the note says so).

**Bring a programmer's work in.** Use the song's **⋯ › Import from REAPER…** in SET LIST, **CUE SHEET › FROM REAPER**, or drop the file on the song's row. The `.rpp` is best: it knows where the song sits, through the item that plays the song's audio file (its position, start offset and rate) — moving that item in REAPER moves the song's cues, and markers and regions outside it (another song's, in a whole-show or DJ-mix project) are left out, which the LOG line says. Where another set-list song's item that starts later plays over the song's (a DJ mix, a crossfade, an acapella laid over it), the project is that song's for as long as that item plays: each marker, and each stretch of a region, goes to one song only, the one whose item started last, and both LOG lines say how many. A CSV comes from REAPER's Region/Marker Manager with the time format **Minutes:Seconds** or **Hours:Minutes:Seconds:Frames** — H:M:S:F is read against the song's TC offset at Settings › TIMECODE's frame rate, and a frame past that rate is refused. **Measures.Beats** (and samples) are refused: set the time format and export again. So is a list whose times could all be seconds or bar.beat (`17.1`, `33.3`): StruKture cannot tell which, so it places none of them. A CSV or a `.mid` is read as if the song starts at REAPER's 0:00 — check one cue (the note shows the first three). When the `.rpp` placed a cue through a song item that does not start at REAPER's 0:00, a CSV or `.mid` of that project finds that cue by REAPER's own time (also when REAPER renamed the marker) and never moves it (it cannot know where the item is): the cue and your nudge stay, and the LOG line says how many it would have moved — import the `.rpp` to move them. A `.rpp` places it wherever its song item is, at 0:00 too (the pre-roll taken out, or StruKture's own export), and from then on a CSV of that project moves it again. In a `.mid`, cue points become cues and markers become sections.

**What happens to your cues.** A cue from an earlier import is updated in place — its id, department and notes kept; its time and name come from REAPER, but a name you gave it stays, and a nudge you made in StruKture stays while REAPER has not moved that marker. A marker renumbered in REAPER that now names another moment comes in as a new cue (the note says so). A cue deleted in REAPER is removed, unless you named it or gave it a department or notes; your own cues are never removed, and a removal of three or more cues is a warning that names them. A cue you placed stays yours whatever round trips it makes: TO REAPER numbers it, FROM REAPER updates it by that number (its time and name, unless you renamed it since), and no import removes it or makes it a REAPER cue. A new cue is GENERAL unless its name starts with a department (`LX ·`, `VID ·`, `PYRO ·`, `CAM ·` …) or the marker has a department's colour — then it is that department; another colour stays the cue's own.

**Sections.** The regions replace the song's sections, in one undo step; a gap between regions becomes **GAP**, overlaps are cut. They need the song's analysis — in memory or in the song library — and a song is never loaded for an import: a song not analysed yet takes the cues and leaves the regions, and the LOG says why.

**Send yours out.** The song's **⋯ › Export for REAPER** or **CUE SHEET › TO REAPER** writes three files into the song's `Reaper` folder (with no library folder yet, it asks where to save) and shows the folder:

- `<song>.rpp` — a REAPER project with the song's audio at 0:00, its tempo (with a lead-in bar so REAPER's bars meet the song's downbeats from bar 2), the cues as markers and the sections as regions; a song set to L or R plays its music channel. A previous `.rpp` of StruKture's is kept as `.rpp.bak`; one REAPER saved there — the programmer's tracks, FX and edits — is never written over: it is kept as `<song> backup 1.rpp` (then `backup 2` …), and the LOG line names it.
- `<song> markers.csv` — for REAPER's Region/Marker Manager › Import. StruKture's own previous one is kept as `.csv.bak` (line ends, a byte-order mark and trailing spaces are no change, and the same list again keeps nothing); one that is not what StruKture's last export since it started wrote — re-exported from REAPER, edited by the crew, or an export from before StruKture was started, which it cannot tell from those — is never written over: it is kept as `<song> markers backup 1.csv` (then `backup 2` …), and the LOG line names it.
- `<song> markers.mid` — sections as markers, cues as cue points.

Each cue gets a marker number, so importing the file back updates the same cues (Ctrl+Z and Ctrl+Y keep the numbers); rekordbox cues are numbered from M9001. Marker colours are written in this computer's byte order, so REAPER on the other system (Windows / macOS) shows them swapped — StruKture reads a swapped department colour back as that department.

**Limits.** Departments and notes do not travel. Tempo is never imported — the LOG line compares REAPER's tempo with the song's grid. The song that is playing is refused (its cues and sections do not change mid-song). A file on a network share or a network drive (a mapped drive letter, a Mac's network volume) is refused while the show streams, and so is one whose drive does not answer within 1.5 s — copy it to this computer first. Importing from that folder again waits on the same check rather than starting another (a file in another folder is checked on its own — a folder can be a link to another drive); while StruKture's drive checks all wait on drives that do not answer, a file anywhere is refused saying so — import it when the show is stopped. LightAct per-song cue triggers copy a cue's time and name, so they do not follow a moved cue — the note names them. An import is one undo step in that song, which works while that song is the active one.

### grandMA3 — the cue lists as a plugin [0.59.0]

**CUE SHEET › TO GRANDMA3** writes the show's cues as a grandMA3 plugin: an `.xml` and a `.lua`, side by side. Run on the desk, it builds one sequence a cue type that has cues — **SK LIGHTING**, **SK PYRO**, a type of your own as **SK CO2** — with every cue of the show in it, song by song in time order, as an empty cue named with its cue name, its song and its timecode (`Chorus hit · Opener · 01:00:30:00`). The lighting programmer has the whole cue sheet on the desk, in order and under its names, to program into.

1. Load each song once in this session (a song that was never loaded lists no cues), then press **TO GRANDMA3** and pick where to save. The desktop app writes the two files together; keep them together.
2. Put both files in the desk's plugins folder (on onPC: `gma3_library\datapools\plugins` in the grandMA3 data folder; on a console, a USB stick's `grandMA3\gma3_library\datapools\plugins`), import the plugin into the Plugins pool, and run it once.
3. It looks for the first block of free sequence numbers from 901 on (then 1001, 1101 …), tells you which it will use, and builds nothing without a yes. It never writes over a sequence.
4. To have StruKture step the sequences while the song plays, give each one the MIDI note of its cue type: [CUE OUT › Cue MIDI notes](#cue-out--a-cue-sends-when-it-is-called-0590) [0.64.0].

**What it is, and is not.** It was made from the plugin examples grandMA3 onPC 2.5.1 ships (the plugin file, and the calls its own plugins use to store a sequence and its cues), so nothing in it is guessed — but **it has not been run on a console yet: try it in a copy of your show first**, and tell us what it did. It places no timecode events: each cue carries its timecode in its name, and the timecode show is still yours to record. A quote in a cue's name is left out (it would end the name in the desk's command). Fillers are left out.

### Ableton Live Sets — a song's tempo, sections, cues, notes and automation [0.53.0]

From 0.53.0 StruKture reads an Ableton Live Set (`.als`) — the playback set a band's music director runs the show from — and brings into a song what the set says about it. A song is one stretch of the set, from a locator to the next. From 0.54.0 StruKture makes those songs itself: **⇣ FROM ABLETON LIVE…** in SET LIST renders every song of the set from the set's own audio and imports each one — nothing has to be bounced in Live, and the set list can be empty. A song you already have (your own bounce, say) takes the set as it is. From 0.56.0 a song does not have to start at a locator: a show MD's timecode files — cut at the MD's own cues, a bar or two before the song's locator, now and then two songs in one file — are found in the set by ear (**FIND IN SET**) and take the set from where they are heard; see [Timecode files cut elsewhere](#timecode-files-cut-elsewhere-0560).

| Part | From the set | Into the song |
|---|---|---|
| **TEMPO** | the main track's tempo and its automation | the song's tempo map (BPM / BEAT GRID): a steady tempo as one range, a ramp as one step a beat, so every beat lands where Live plays it; Beat 1 on Live's bar lines. Notes and keys already in the song stay on the music. |
| **SECTIONS** | the named clips of one track — the set's arrangement, sections or structure MIDI track, or the one you pick; or [0.56.0] the sections of the set-list songs already brought in from this set | the song's sections. Clips of one name back to back are one section ("Chorus 3" six times over is one Chorus 3), deactivated clips are left out, and the stretches between clips become **GAP**. Sections from set-list songs keep their names and colours, laid on the set's timeline and cut to the song. |
| **CUES** | the other locators inside the song (an AUTOSTOP at the end of a song, say) | cues from Ableton Live. Importing again updates them; a name, department or notes you gave one stay yours. |
| **TC OFFSET** | where the song sits in the set | the song's TC offset: the timecode Live's LTC track plays at the set's 0:00 (01:00:00:00 unless you type another — kept on this computer) plus the locator's time, so the song follows Live's LTC. Unticked for a song that starts at a bar or where FIND IN SET heard it [0.56.0]: a timecode file keeps the TC its own LTC gave it. |
| **SIGNAL NOTES** | the notes of the MIDI tracks you tick (click, count-in, cue triggers, drum racks …) | SIGNAL NOTES lanes named `LIVE·<track>·<note>` — Live's note names, C3 = 60; a track with more than 12 notes in the song is one lane, `LIVE·<track>` — each note a linear ramp at its velocity. |
| **KEYFRAMES LANES** | the automation that changes in the song, on the tracks you tick (the mixer, devices, rack macros, plug-ins) | KEYFRAMES lanes named `LIVE·<track>·<device> <parameter>`, scaled from the parameter's range to 0–1 (an on / off parameter is 0 or 1, stepped), in a **LIVE SET** group with a sub-group for each Live track. |

**A whole set, no bouncing [0.54.0].** In SET LIST use **⇣ FROM ABLETON LIVE…** (under the songs — it is there with an empty set list too) and pick the `.als` in its Live project folder, or drop it on SET LIST off any song's row. IMPORT FROM ABLETON LIVE opens on the whole set:

- **THE SET'S SONGS** — every locator, in the set's order, with its time and tempo. A ticked locator starts a song that runs to the next ticked one; an unticked locator between them is a cue inside that song (an AUTOSTOP at the end of a song, say). Stops, line checks and clips areas start unticked. The last song ticked has no song after it, so it ends with its music [0.56.0]: at the bar after the last clip Live's main output plays there — an audio clip, or a MIDI clip's notes for its instrument, though neither instrument nor a one-marker clip is in the render — or, rendering one track alone, that track's last clip; never past the locator after it. A LINE CHECK twenty minutes on, or the set's end, no longer leaves it minutes of silence. Its row says so, with how much of the set it leaves out ("ends with its music, at the bar after its last clip — the 18:27.54 on to LINE CHECK left out"), and so does its LOG line. A stretch with nothing played in it keeps running to the next locator, and its render says why it has no audio. A song with a ticked song after it keeps its whole stretch, pauses and all — a stop or a line check between two ticked songs is a cue inside the first. Each song says whether it is already in SET LIST (a song whose name matches the locator — its **IMPORT…** opens it on its own, with every part to look at) or will be rendered from the set. A song in SET LIST is never rendered over, so one an earlier import rendered at another length — the last song of a set imported with 0.54.0, run on to the next locator — says so in yellow under its row and in the LOG: remove it from SET LIST and import again to render it anew.
- **AUDIO** — what the songs are rendered from: **MAIN MIX**, every audio track that plays into Live's main output — at its volume and its groups', at its pan, on only where its Track On (and its groups') is on, its warp markers and loops followed — or one audio track alone (a reference-mix track). Effects, instruments (MIDI tracks), sends and volume automation are not in it; tracks out to hardware (a click, the in-ears, the LTC) are not either.
- **the LTC reads … at the set's 0:00** and **EACH SONG TAKES** — as for one song.

**IMPORT N SONGS** renders each song not in SET LIST from the set's own audio files (the `Samples` folder next to the `.als` — a set moved away from its project folder is refused, saying which files it is missing) into the StruKture home's `Live Sets/<set>` folder, as a 24-bit WAV the length of the song, adds them to SET LIST (decoded, analysed and kept in the song library like any song), loads each song in turn and brings the set into it — every song its own undo step and its own LOG line — and puts the set list in the set's order. STOP stops after the song under way. One LOG line under `ableton` says how the whole set went. A rendered song plays at the set's levels; a mix that would pass full scale is brought down as a whole, and the LOG says by how much. The show must be stopped: the import loads each song in turn.

Opening another show, or a new one, stops an import that is still running: the songs that were done stay in the show they were for, and the LOG says the rest stopped [0.64.0].

**Bring a set into one song.** In SET LIST use the song's **⋯ › Import from Ableton Live…** and pick the `.als`, or drop the `.als` on the song's row. The song is loaded first if it is not the active one — the import needs its analysis. **IMPORT FROM ABLETON LIVE** opens and shows what each part would bring before anything changes:

- **THE SONG STARTS AT** — the locator that is the song's 0:00. StruKture picks the one whose name matches the song's: the same words (Glass Harbor ↔ GLASS HARBOR), else the locator whose words are all in the song's name, the most of them (6 - Mara Vell, Juno Hale - Paper Moons (Flip) ↔ PAPER MOONS x HALE, not PAPER MOONS). When two locators fit as well (two AUTOSTOPs), or none matches, you pick. The line beside it says how far the set runs to the next locator and how long the song is; a song much longer or shorter than that is a warning in the dialog and the LOG — check that the bounce starts at the locator. A song that ends with the set's music — the last song before a stop or a line check, bounced to its end — is no warning: from 0.56.0 anything from the end of the last clip Live's main output plays there (less a second) to the first locator after it (plus a second) fits. Or [0.56.0] **or bar** — a bar of the set, typed as Live shows it (`133.3.1`: bar, beat, sixteenth, the bars counted through the set's time signature changes as Live counts them) or as the set's time (`8:46.680`) — or **FIND IN SET**, which hears where the song is; see below.
- **TAKE** — the six parts, each with what it brings: SECTIONS with the track its clips come from, TC OFFSET with **the LTC reads … at the set's 0:00**, SIGNAL NOTES and KEYFRAMES LANES with the tracks that have something in the song.

**IMPORT** writes the ticked parts in one undo step, with one LOG line under `ableton`: Ctrl+Z puts back the tempo map, the sections, the cues, the notes, the lanes and the TC offset (an offset you type in the TC OFFSET field takes no step, so undoing another edit never takes it back). Importing the same set again updates what the last import made: the cues it made, the notes it made on the `LIVE·` lanes (notes you placed there stay) and the keys of the lanes it made (found by the envelope they came from, whatever you renamed them). When nothing changed, the LOG says so and no undo step is taken.

#### Timecode files cut elsewhere [0.56.0]

A show MD often sends the show as timecode files rather than one bounce per song: LTC on one channel, the music on the other, each roll starting on a round minute (`00_20 Night Signal.wav` reads 00:20:00:00 at its start), each file cut at the MD's own cue — a bar or two before the song's locator, so it opens with the tail of the song before, and now and then two songs in one file. Each file is still one unbroken stretch of the Live Set, just not one that starts at a locator. Add the files to SET LIST as usual and set each one's music channel (the **L** / **R** chip; its TC offset is read from its LTC), then bring the set in:

- **One song.** Its **⋯ › Import from Ableton Live…** opens IMPORT FROM ABLETON LIVE as before. For a timecode file — music on one channel — or a song whose length does not fit the locator its name matches, **FIND IN SET** runs by itself once the song is loaded; on any other song it is a click. It renders the set's own audio around the locator the song's name matches (from the locator before it to the song's length past it — the whole set when no locator's name matches, or when the match there is weak), matches the song's music channel against it, and puts the song's 0:00 where it is heard: to the millisecond, then on the set's beat when that is within 15 ms (an MD cuts on a beat). It says how sure it is — **FOUND at bar 133.3.1 (2.40 s before SLOW STATIC), 8:46.680 in the set — STRONG — match 0.61, 47 of 47 windows agree, next best place 0.39 · on the beat (0.1 ms)**:
  - **STRONG** — 70 % or more of the song's 8-second windows land on that place, each searched a second either side, and the song as a whole correlates 0.3 or more there.
  - **FAIR** — fewer windows agree, or the place is not far ahead of the next best one. Listen to the first bar before you trust it.
  - **WEAK** — nothing in the set matches it well. Is it from this set, and is its music channel the right one? Type the bar instead.
  The **next best place** is how close another stretch of the set comes: a song repeats itself, so eight bars further on can come close; the windows are what tell them apart. You can always type the bar yourself in **or bar**, or pick a locator again.
- **The locators inside the song are its cues**, as for any import — the song's own locator becomes a cue where the song really starts (SLOW STATIC at 0:02.40), and a file that holds two songs gets a cue where the second one starts.
- **TC OFFSET is unticked** for a start at a bar or where FIND IN SET heard it: the file keeps the TC its own LTC gave it. Tick it to take Live's (the LTC's start at the set's 0:00 plus the start's time).
- **SECTIONS** come from the set's section clips when it has any in the song; where it has none, from **the set-list songs from this set**: the songs already brought in from it (by IMPORT A LIVE SET, or an import of any kind) are laid on the set's timeline and their sections cut to this song, names and colours as they are. Where two cover the same moment, a song that starts at a locator — one of the set's own songs — wins over one cut elsewhere, and among those, the one that started last. The SECTIONS row says which songs gave how many.
- **IMPORT** writes it in one undo step and one LOG line, as ever; the line says where the song starts and how it was found. Where a song sits in the set is kept with it (in the song library and the show), so later imports can lay its sections on the set's timeline too — a copy of the set with locators added, or the set saved again under the same name, is the same set; Ctrl+Z puts back where the song sat with the rest.
- **STOP** stops listening at any step; the start stays as it was.

**All the files at once.** In SET LIST use **⇣ FROM ABLETON LIVE…** and pick the set. Under THE SET'S SONGS, **SET-LIST SONGS CUT ELSEWHERE** lists the songs in SET LIST that are not the set's own — the timecode files ticked, each with its music channel and TC offset (**IMPORT…** opens one on its own). **FIND & IMPORT N SONGS** loads each ticked song in turn, finds it in the set by ear and imports it from where it was heard, with the parts ticked under EACH SONG TAKES — TC OFFSET only when **also take Live's TC OFFSET** is ticked. Each song is its own undo step and LOG line, and one LOG line says how the lot went. A WEAK match is not imported — it may not be from this set at all: the LOG names it, and its **IMPORT…** lets you check it by ear or type the bar. STOP stops after the song under way. A locator whose set-list song is ticked here says **left to FIND & IMPORT below**, and IMPORT N SONGS leaves that song as it is (at the locator it would start a bar or two off); a timecode file not ticked here says **a timecode file: tick it below to FIND it**.

**What it hears.** The set's render is its audio tracks, as IMPORT A LIVE SET renders them: no instruments (MIDI tracks), no effects. A passage the band plays on a MIDI instrument alone does not match the MD's mix — those windows simply do not agree, and the rest place the song. The renders FIND IN SET listens to are written over and over to one file in the StruKture home (`Live Sets/<set>/_find/listen.wav`) and the set's timeline is kept for ten minutes, so the next song of a batch hears no stretch twice. It needs the `.als` picked from disk in its Live project folder (a dropped set carries no folder, so its audio cannot be found), the song loaded, and the desktop app. On a real show it placed all 15 of the MD's files on the set's beat, within 1.3 ms of where they were measured by hand, in about 40 seconds.

**Follow Live at the show.** Put Live's LTC on a track — a timecode audio file from bar 1 of the arrangement, sent out of its own output — and type the timecode the file starts at when you import (01:00:00:00 is the usual start). Each song's TC offset is then where it plays in Live's LTC; follow it as in [Chasing live LTC from an audio input](#chasing-live-ltc-from-an-audio-input-0170). [Ableton Link](#ableton-link-0330) shares Live's tempo and phase, but not which song is playing.

**Limits.** The import goes into the active song, once it is analysed, and never into the song that is playing. StruKture's tempo map takes 30–300 BPM and 512 ranges — a long ramp is laid as a step every 2, 4 … beats, and the LOG says so. StruKture's grid counts 4 beats a bar: a set in another time signature keeps its beats, and its bar lines only where they meet (the LOG says so). Curved automation (Live 11 and later) is drawn straight between its points. Clip envelopes, session clips and take lanes are not read, and a song takes nothing from another song's stretch. A set on a network drive is refused while the show streams.

**Over MCP.** `get_ableton_set` reads a set — its locators with their times, its tempo, its tracks — and what `import_ableton` would do for a song, without changing anything. `import_live_set` brings the whole set in, as IMPORT N SONGS does (`songs`, `audio`, `parts`, `tcStart`) [0.54.0]. `import_ableton` brings it into the active song (`parts`, `locator`, `tcStart`, `sectionsTrack`, `noteTracks`, `automationTracks`, `whilePlaying`). With FOLLOW THE MODEL on, an import shows its first KEYFRAMES lane, else its first cue. From 0.56.0 both `get_ableton_set` and `import_ableton` take a start that is not a locator — `startBeat` (quarter notes from the arrangement's start, as the locators list gives them) or `startSec` (seconds from the set's start) — or `find: true`, FIND IN SET by ear (the result, `found`, says where, how sure, and the bar; `import_ableton` listens only once the song could take the import, and refuses a WEAK match); `import_ableton` takes `sectionsFrom: "songs"` for the sections of the set-list songs from the set, and `import_live_set` takes `find` (set-list songs to find and import, as FIND & IMPORT does). Every find writes its own LOG line under `ableton`.

### CUE LANES — cue a show by tapping along [0.59.0]

**CUE LANES** (SHOW PROGRAMMING in the panel list) shows the active song's cues along the song, one lane a cue type, with the song's waveform on top and the playhead through every lane. They are CUE SHEET's cues — the same list, the same undo — laid out by type.

- **Drop cues with the keys.** Each lane has a key: **1 … 8** for VIDEO, LIGHTING, AUDIO, PYRO, LASER, STAGE, GENERAL and CAMERA (from 0.61.5 — last, so the others keep their keys), then **9, 0** for the first two types of your own. With CUE LANES in front (click in it once), press a lane's key while the song plays and a cue of that type lands where you *heard* the song at that moment — the same timing **M** uses. A click on a lane's name does the same. Each drop is one undo step.
- **Move and stretch.** Drag a cue along its lane to move it. Drag its right edge to give it a length: it becomes a block as long as it lasts (a strobe hit that holds, a camera shot); drag the edge back to nothing and it is a moment again. A drag is one undo step, and the LOG says what moved. A click on a cue moves the playhead to it and opens its card, as a CUE SHEET row does; a double-click on a lane adds a cue there.
- **Your own cue types.** **+ TYPE** adds one to the show — BUMP 1, CO2, FOLLOW SPOT, CONFETTI — with a name and a colour, after the eight departments: a lane here with the next key, a chip in CUE SHEET and CUE CALLER, a choice on a cue's card and in MOVE LIBRARY's cue filter. A show takes twelve; they are saved with the show. **✕** on a lane of your own takes the type away: its cues stay on a lane named by the type until you give them another on their card.
- **The waveform row.** Click or drag on it to move the playhead; the lines are the song's sections.

A cue's length is shown in CUE LANES only for now: CUE SHEET, the CSV and CUE CALLER treat every cue as its moment.

#### CUE OUT — a cue sends when it is called [0.59.0]

Until 0.59.0 cues sent nothing: CUE CALLER showed them and the LOG recorded them. With **CUE OUT** on — the chip in CUE LANES' header, or **Settings › OSC & NETWORK › CUE OUT › Cue out** — the moment CUE CALLER calls a cue **GO**, one OSC message goes to every destination of Settings › OSC & NETWORK that is switched on (a new project starts with CUE OUT off [0.65.2]):

```
/strukture/cue/<type>   <the cue's number in the song: int>   <its name: string>
```

A LIGHTING cue goes out on `/strukture/cue/lighting`, a type of your own on its id (`/strukture/cue/x-co2`). **Cue address** changes it: `{dept}` is the cue's type and `{n}` its number in the song, so `/desk/{dept}/go/{n}` sends `/desk/lighting/go/4`. An address that cannot be sent (no leading `/`, a space) falls back to the default.

It follows CUE CALLER exactly: only the playhead running into a cue while the song plays sends it — never a seek past it, never a paused song, never a cue you SKIPped — a loop back to a cue sends it on every pass, and it goes out whether the CUE CALLER or CUE LANES panel is open or not. A STANDBY computer (BACKUP) sends nothing. OSC COMMANDS › OUTGOING lists each one as it leaves.

**A MIDI note a cue type, for a lighting desk** [0.64.0]. **Cue MIDI notes**, under Cue address, is a switch of its own (off until you turn it on; the OSC message can be on or off): the same GO also plays one short MIDI note, and every cue TYPE has its note. A desk that holds one sequence a type — what [TO GRANDMA3](#grandma3--the-cue-lists-as-a-plugin-0590) builds — steps each one with its own note: every LIGHTING cue called plays the LIGHTING note, and the desk goes to that sequence's next cue.

1. **Settings › MIDI › Output device**: the port the desk listens on. The **Cue MIDI port** line says where the notes go, or why nowhere — with None chosen nothing is sent, and the LOG says so once.
2. **Cue MIDI channel** (1–16) and **First cue note** (0–127, 36 unless you change it): VIDEO plays the first note, LIGHTING the next one up, then AUDIO, PYRO, LASER, STAGE, GENERAL, CAMERA, and your own types after them.
3. **Cue type → note** lists what each type plays (`LIGHTING  note 37 (C#1) · channel 1`); COPY it and set the desk up from it: on the desk, one MIDI remote a note, its target that type's sequence, its action GO. Go by the numbers — note 60 is C3 here, and some desks call it C4.

A type that would fall past note 127 plays nothing, and the list says so. Your own types take their notes in the order they were made, so removing one moves those after it down a note: look at the list again. The note is on at full velocity and off a tenth of a second later, whatever happens in between (a stop, another song, PANIC). Two cues of one type on the same moment are two notes. The switch, the channel and the first note are saved with the show; the port is this computer's. BLACKOUT holds neither the notes nor the OSC message — a cue is called or it is not — and a STANDBY computer plays nothing. It has not been tried on a console yet: try it before the show.

### CUE CALLER — STANDBY, the countdown, GO [0.45.0]

**CUE CALLER** (LIVE & PERFORMANCE in the panel list) calls the active song's cues the way a stage manager calls them, so the booth sees what is coming without reading the CUE SHEET:

- **STANDBY** — a set number of bars before a cue, on the song's beat grid (a tempo map is counted), the cue goes to STANDBY in big letters with a countdown as a caller says it: **2 BARS 3 BEATS**, **3 BEATS**, **1 BEAT**.
- **GO** — the moment the playhead reaches the cue while the song plays, the panel fills with the cue's department colour and says **GO**, for two and a half seconds. Each GO is a LOG line under `cues`: `CUE CALLER — GO LIGHTING 4 · Wash @ 1:04.00`.
- **NEXT** — with nothing on STANDBY, the next cue and how far it is. **ALSO STANDING BY** and **COMING UP** list the rest.

A cue is called by its department and its number in the song, as CUE SHEET numbers it (**LIGHTING 4**, **PYRO 7**), then its name.

- **STANDBY 1 · 2 · 4 · 8 · 16 BARS** — the lead, 4 bars unless you choose another; saved with the show.
- **ALL** and the department chips — which departments this computer calls (kept on this computer, not in the show: the lighting operator's laptop can call LIGHTING only).
- **SKIP** — that cue is not called in this song (no STANDBY, no GO; a LOG line says so); **UNSKIP** brings it back. Skips last until another song is played.
- **COLUMNS** [0.59.0] — a column a department (and a cue type of your own) that has cues in the song, instead of the one big call: each column shows the cue it is on now — **GO**, **STANDBY** or **NEXT** — with its own countdown, then the next three. Lighting, video and pyro each read their own next cue at the same glance; a column fills with its colour on GO. Kept on this computer. SKIP is in the list view.

Only the playhead running into a cue calls it: a seek or a jump past a cue never does, and neither does a paused song. A cue the playhead stands on (a click on its row in CUE SHEET, a cue at 0:00) shows **NOW** and is called the moment PLAY runs from it; a loop back to a cue calls it on every pass; two cues on the same moment are both called. A cue right before the song's end or a loop's OUT is called too; one exactly on the OUT belongs to what comes after the loop, and is not [0.64.0]. A window in the background still calls every cue (and writes its LOG line), however rarely it is woken. The panel only calls: the cues themselves are edited in CUE SHEET and CUE LANES — and from 0.59.0 each GO can go out as an OSC message ([CUE OUT](#cue-out--a-cue-sends-when-it-is-called-0590)). A STANDBY computer (BACKUP) shows the calls too.

**What the LOG says.** Under `cues`: `CUE CALLER — GO LIGHTING 4 · Wash @ 1:04.00` for each GO, `CUE CALLER — SKIP PYRO 7 · Gerbs` and `UNSKIP` for each skip — so after the show the LOG is the record of what was called and when. A cue GENERATE made or one ADOPT CUES brought from rekordbox is called like any other; it is numbered where it falls in the song.

**How the countdown counts.** In beats on the song's BPM / BEAT GRID, four to a bar, from the playhead to the cue — not to the bar line — so a cue on the "and" of a beat counts down to that exact moment. A tempo map is followed: four bars of a slow passage take longer than four bars of a fast one. A song not analysed yet has no grid; then STANDBY starts as many seconds ahead as the bars would take at 120 BPM (4 bars = 8 s), and the countdown is in seconds. TEMPO and DECK SYNC's pitch change how long the bars take, never how many.

**Before the show: try the caller.** On the real show, once:

1. Open CUE CALLER beside the CUE SHEET, pick the lead the crew wants (**STANDBY 4 BARS** suits most), and play the song through: each cue goes to STANDBY at the lead, counts down, and turns GO in its department's colour on the beat it sits on.
2. Click a cue in CUE SHEET (the playhead parks on it): CUE CALLER shows it **NOW**; PLAY calls it GO at once.
3. Seek past two cues while playing: neither is called; the next one is.
4. Loop a section with a cue on its first beat: the cue is called on every pass.
5. On each operator's computer, light only that department's chip.
6. Minimise the window for a minute while the song plays: the LOG has every GO of that minute.

**CUE CALLER troubleshooting**

| What you see | Why · what to do |
|---|---|
| No cues | The song has none — add them in CUE SHEET (+ MARK, or **M**), GENERATE them from the song's ⋯ menu, or ADOPT CUES from rekordbox. |
| A cue never comes up | Its department chip is off on this computer (light **ALL**), or it was SKIPped — it reads SKIPPED in COMING UP; **UNSKIP** it. |
| A cue showed as passed and was never called | The playhead was moved past it (a seek or a click further on): only the playhead running into a cue calls it. Move back before it and play. |
| GO came late | The countdown is on the song's grid: check the BPM / BEAT GRID lines up with the music (SIGNAL NOTES or KEYFRAMES), and the cue's time in CUE SHEET. |
| The countdown is in seconds | The song has no beat grid yet — analyse it. |
| Two departments on one moment | Both are called: the first in the big box, the others in the GO bars under it. |

## 10. Outputs: routing, OSC, MIDI, transport, timecode

**ROUTING** connects sources to destinations. Sources include **AN·** analysis curves, **RT·** realtime lanes, **DECK·** the DJ decks' waveforms [0.34.2], **ESS·** Essentia's features ([ESSENTIA](#essentia--essentias-audio-features-0350)) [0.35.0] and each DJ deck's Essentia features — **DECK·KEY**, **DECK 2·MOMENTARY**, **DECK·BEAT PULSE** … [0.35.1, 0.35.5], **NOTE·** Signal Note lanes, **KEY·** keyframe tracks, **BAND·** frequency bands, AudioSlice plugin lanes, **LYRIC·WORD** and the transport phase [0.29.0]: **PHASE·BEAT** and **PHASE·BAR** rise from 0 to 1 across each beat and each 4-beat bar of the song's BPM / BEAT GRID, so a take can lock to the beat or the bar from a live route; a bar starts on a downbeat [0.31.0] (on a song without a grid it counted from the first beat — a beat late when the detected downbeats sit on beats 1, 5, 9 …). **ON·BEAT**, **ON·BAR**, **ON·PHRASE** and **ON·SECTION** [0.42.0] (group *song triggers*) open a [GATE](#beat-gates-0420) on each beat, bar, phrase and section start. **Moving the grid onto the kicks** [0.31.0] (WAVEFORM footer): **◂ / ▸** move the BPM / BEAT GRID a 16th of a beat (Shift: a beat), **GRID** says how far it sits from the analysis, **ALIGN KICK** puts the line nearest the playhead on the kick there, read from the audio (Shift: as beat 1 of a bar), and **ON GRID n%** — the share of kicks on a grid line — moves the grid by what it suggests when clicked.

Keys and notes stay where they are; everything on the grid follows; each move is one undo step. See [the BPM workflow](TEMPO_WORKFLOW.md#moving-the-grid-onto-the-kicks-0310). Destinations are OSC targets from **Settings › OSC & NETWORK** (host, port, on / off) with a send interval; every destination you add there is in the route's target list [0.17.39], and a target with no destination of its name goes to the first enabled destination. + ROUTE adds a row; the address defaults to `/strukture/<destination>/<source>` (the destination's own name, lower-case with underscores; the presets keep short forms such as TD, UE, d3, matched as whole words [0.17.41]), or `/strukture/<destination>/<song>/<source>` while the route is SONG [0.17.40] (the song's name token, `strata` for STRATA_TC_01150000; the SONG / ALL chip adds and removes it, an address you typed stays), and every field stays editable.

**TIME** and **RATE** [0.31.0] (Settings › OSC & NETWORK, the line under each destination) are for a receiver that needs to know when a value belongs: with **TIME** on, every send to that destination is one OSC bundle that starts with `/strukture/time` — `t` (the song second the values in it are for), `beat` (the keyframe-lane beat), `bar`, `playing`, a `tick` counter and `heard` (the song second the speakers play right now; `t − heard` is how far the sound trails the values, about 50 ms on a typical output). **RATE** sends to that destination 1–120 times a second on a timer of its own instead of the Send interval (empty = the Send interval). Both are off by default, and a destination without them sends exactly as before.

The first values after a play now leave at once. **ALL LEVEL** [0.31.0] (Settings › OSC & NETWORK, the line under each destination) gives the every-song (ALL) routes to that destination a level where a song route has its song — `all` makes `/strukture/TD/all/an_bass` beside `/strukture/TD/strata/an_bass`, so a receiver that strips three levels reads both; empty (the default) keeps two. Setting it moves the automatic addresses of those ALL routes (the LOG says how many; typed addresses stay). Under the address the row says where it goes, `→ <the other machine>:3000`, in amber when no enabled destination carries the target's name and the route falls back to the first enabled one. **✕** at the end of a row removes the route [0.17.46] (the LOG keeps what it was).

**Send errors** go to the LOG as a warning tagged osc, once per destination and error: `OSC to <the other machine>:7000 not sent — DatagramSocket.write failed`, or `host not resolvable` for a name that does not resolve. A new line is written only when that destination fails after it has sent fine since, 10 s or more after the time on its line. Failing again sooner adds ×2 to that line, and moves its time to then, while it is still the newest line in the LOG; once other lines have come after it, the quick repeat is left out. A host name still being looked up is not an error, and none of this raises the ERR pill.

Models can add and remove routes too (add_route / remove_route over MCP) [0.29.0]; their rows are ordinary routes and the LOG marks them (mcp). `set_route` and `add_route` take a `gate`, `add_route` makes MIDI NOTE routes, `set_route_override` sets and releases a LIVE OVERRIDE, and `get_route_values` reports each route's gate and override [0.42.0]. **A route's source** is the name at the left of its row: click it for the searchable list. When the route's address is automatic it is renamed after the source you pick; the line at the bottom of the list [0.19.1] switches that to **ADDRESS STAYS**, so the route keeps the address it has — the way to move a route onto a lane that replaces another while LightAct, Resolume or a patch already listens on the old address (↺ on the row lets the address follow again). **MISSING** [0.19.1], in amber on the source, means the keyframe lane, notes lane or band the route reads is gone — deleted, usually.

Such a route sends **nothing** until it has a source again: it used to go on sending 0, so deleting a lane pushed zeros into whatever it drove. Pick a source (the list opens on ADDRESS STAYS for a missing one) or undo the deletion, which brings the lane back under the same route. Deleting a routed lane says so in the LOG. **FLOAT / INT** [0.18.4]: the chip on every OSC route is the OSC type its value leaves as, and it is your choice, never a side effect of the number. **FLOAT** (the default, and what every route from an earlier project loads as) sends a float32 0.0–1.0 — an exact 0 or 1 included, so a keyframe cut to 0 or 1 lands on a float parameter in LightAct, Notch or Resolume (whole values used to leave as integers, which LightAct's float links ignore: a layer cut to 0 stayed at its last in-between value).

Click it for **INT** (amber) when the receiver wants an integer — a switch, an index of 0 / 1: the value is rounded, below 0.5 → 0, from 0.5 → 1, and sent as an int32. A route LINKed to a LightAct whole number sends that control's own numbers instead, and the chip says which [0.71.0]. (Not for Notch: it reads an int32 as 0.) MIDI and DMX routes have no chip. The choice is saved with the project. **MON** at the bottom shows the values leaving the app, each OSC value with its type (`f 0.50`, `i 1`) and each DMX value with its channel level (`0.50 = 128`). ROUTING lists the configured value routes. Transport commands, cue triggers and optional realtime broadcasts also send OSC; use OSC COMMANDS › OUTGOING to inspect every output path. **Routes are per song** [0.17.35]: a route pinned to a song (the **SONG** chip on the row) sends only while that song is active and hides while another plays; click the chip to make it **ALL** (every song).

Since 0.17.36 every route starts as SONG: + ROUTE pins the new route to the active song, and a route with no choice yet (a project from before 0.17.35, a new project's defaults, a route added with no song loaded) pins itself to the next song that becomes active — ALL is the one choice you make by hand, and it sticks. The footer counts the routes that belong to other songs. Routes belong to the project: a new one starts with the example routes, none of the show you had open before it [0.65.1].

### RESPONSE [0.27.0]

Click **RESPONSE** on a ROUTING row to shape that route's live output. Pick an ease, recipe or saved curve in **SHAPE**, or drag a scalar CURVE LAB shape into the editor. Custom eases offer **IN SLOPE / OUT SLOPE**. The chosen preset or points are copied into the route; later edits to CURVE LAB do not alter it. Analysis behaviours need to be baked into a keyframe lane first.

**DEAD ZONE** maps inputs from zero through the chosen threshold to zero and stretches the remaining input back over 0–1. The shape runs next, then **INVERT**, then **MIN / MAX** set the final normalized range. For example, a dead zone of 0.2 maps an input of 0.6 to 0.5 before the shape. MIN and MAX stay between 0 and 1; the dead zone goes up to 0.99. **APPLY** commits one undo step; **CANCEL** or **Esc** discards the draft. **ENABLED** off keeps the settings while bypassing them, and **REMOVE** removes the response.

The row shows **IN → OUT**. **OSC COMMANDS › SOURCE › OUTGOING** shows the final sent value and the response used for that packet, even after the route changes. Repeated addresses show the most recent packet's information; mirror copies keep the same provenance. OSC INT rounding and MIDI conversion happen after the response. Blackout and PANIC still force zero, even with a nonzero MIN or INVERT. RESPONSE affects live routes only in 0.27.0: LightAct's baked curves and the optional default realtime broadcasts stay unchanged. An unset or disabled response keeps the route's previous output exactly.

### BEAT GATES [0.42.0]

Click **GATE** on a ROUTING row to open and close that route on the beat. A GATE has three parts: what opens it, how long it stays open — **LENGTH**, in beats or bars, so 1 beat follows the tempo — and how it is sent — **SEND**. Open, the route sends its value; closed, exactly 0 (never RESPONSE's MIN, never an INVERT's MAX). **APPLY** is one undo step; **CANCEL** or **Esc** discards the draft; **REMOVE** takes the GATE off (**DEFAULT** puts back a source's own). **ENABLED** off keeps the settings and lets the route play as if it had no GATE of its own. The chip reads **GATE** with none, **GATE ●** with one of its own, **GATE ○** when it plays its source's own (an ON· source, a MIDI NOTE route), **GATE ◌** with ENABLED off and **GATE !** when nothing opens it; beside IN → OUT the row reads **● OPEN** or why it is closed — **○ next beat**, **○ next bar**, **○ stopped** …

**What opens it.** **ON·BEAT**, **ON·BAR**, **ON·PHRASE** and **ON·SECTION** (group *song triggers*) open it on every beat, every bar line, every 8-bar phrase from bar 1 and every section start, with a value of 1. **AN·KICK**, **LYRIC·WORD**, **DECK·HIT** and the **NOTE·** lanes open it on each kick, sung word, hit or note, with that hit's strength or that note's velocity — a kick can be held for a beat, and **AS DRAWN** plays each SIGNAL NOTE for its own length. A deck's ESSENTIA **ONSET** and **BEAT PULSE** (**DECK·ONSET**, **DECK 2·BEAT PULSE** …) open it on each onset and beat of the song the deck plays — ESSENTIA's lists, else the player's beat grid and the waveform's hits — on the deck's own clock, so the beat a PLAY starts on fires and a beat a jump skips never does [0.45.0]. The live pulses — **ESS·ONSET**, **ESS·BEAT**, **RT·onset** and a plugin's hit and pulse lanes — open it each time they rise past half, with the value they rose to; one opens it again only after it has fallen below a quarter. Any other source opens it every **REPEAT** — every N beats or bars, **STARTING ON** the beat you pick: every 2 beats starting on 2 is the 2 and the 4, every ½ beat is eighths, every ¼ beat sixteenths, STARTING ON 1½ is the and. REPEAT works on ON·BEAT, ON·BAR and ON·PHRASE too: it then opens on the REPEAT with a value of 1. LENGTH runs from 1/16 beat to 64 bars; one longer than its REPEAT (or the beat, bar or phrase it opens on) is cut to it, and the editor says so. A new opening always ends the one before, so a MIDI note is let go before the next starts.

**SEND.** **STREAM** sends the value at every send while open and 0 while closed, as routes always have. **EDGES** sends the value once as the gate opens and a 0 once as it closes, nothing between — for an Arena clip connect or a LightAct cue, which fire on every message; an opening whose value is 0 sends nothing, and no 0 after it. A new GATE starts on EDGES for a source that fires on its own — the ON· sources, AN·KICK, LYRIC·WORD, DECK·HIT, the NOTE· lanes, a deck's ONSET and BEAT PULSE and the live pulses — and on STREAM for any other source, a level such as AN·ENERGY. A DMX route is a level: open, its channel carries the value; closed, 0. Openings and closings leave the moment they happen — at the frame, about 17 ms, 50 ms while the window is hidden — not at the Send interval; a DMX level follows with the routes. To a destination with **TIME** on, the openings and closings of a frame go out as one `/strukture/time` bundle of their own, apart from the stream, and its `tick` counts that bundle.

**Counting.** Beats, bars and phrases are counted through the whole song the way the rulers count them — bar 1 is the first downbeat, a tempo marker never starts the count again, a bar is 4 beats (StruKture counts every song in 4/4) and a phrase is 8 bars from bar 1. A song without a BPM / BEAT GRID gates on the beats StruKture detected, the ones PHASE·BEAT follows; its bar 1 can sit up to a beat from the KEYFRAMES ruler's until the grid is set (**BEAT 1 HERE**, or a nudge in WAVEFORM). Gates run on the playhead StruKture renders, about 50 ms ahead of the speakers, as every route does.

**Stop, seek, loop.** While the song is stopped, paused, scrubbed or switching, every gate on the song's grid is closed, and the moment it closes its 0 or note-off goes out once — even when nothing else is sending. Gates on **RT·**, **ESS·**, plugin and LIVE ANALYSIS sources are on the song's grid too: with the song stopped they stay closed (the row reads **○ stopped**), even while the capture or LISTEN hears music. A **DECK·** route's GATE — the deck's waveform and its ESSENTIA values — follows that deck's own beat grid, with its AHEAD, and is closed while the deck is stopped, has no grid or is not heard for a second. A CDJ-3000's gates play and stop as its status or its position packets (every 30 ms) say, whichever changed last — its status can tell a PLAY, a PAUSE or a CUE up to 200 ms late, its packets tell a PAUSE within one; the DECK· values themselves follow its status, as they always have, but a gate's opening on a DECK· source — its waveform and, from 0.45.0, its ESSENTIA values (DECK n·RMS …) — carries the deck's value where the gate's clock has the deck, so the first beat of a PLAY its status has not told yet still goes out — and it tells StruKture each of its jumps: a hot cue, a loop's wrap, a beat jump, CUE, a needle search. So there a jump fires none of the beats it jumps over and fires the beat it lands on, and a quantized hot cue or a loop that wraps on a beat fires once: the beat it left or the one it landed on, never both. A CUE closes the gate and sends nothing while the deck stands; the PLAY after it fires the cue's beat as soon as the deck moves. A PAUSE closes the gate as soon as DECK SYNC hears it, and the PLAY after it fires the next beat — but DECK SYNC asks only every 150 ms with FOLLOW off, so there a beat less than about 150 ms after a PAUSE can still go out first (with FOLLOW on, less than about 50 ms). A jog or a slow drag back while paused fires the beats the deck then plays again. One packet is as fine as it gets: a jump pressed less than 30 ms after a beat fired can count that beat as the one it lands on, which then does not fire, and a jump counts a beat up to about one packet (30 ms) before where it lands as the one it lands on, measured from its packet — so a beat that close can go either way: within 10 ms it mostly fires, 20–30 ms before it seldom does. On any deck a PLAY from where it paused fires no beat twice. An older player (one without position packets) and a deck MIX hears tell no jumps: their gate still never fires a beat twice or one the deck jumped over, but it can lose the beat a jump lands on — an older player always, as it says the start of the beat it is in. An older player can also lose the first beat it plays through after a PAUSE or a jump (up to about one time in two), and its CUE back into the beat it was playing fires nothing again. With an older player the song's own clock is the steadier one for gates: turn DECK SYNC FOLLOW on and gate routes on the matched song's sources (ON·BEAT, ON·BAR …) instead of DECK·. A seek fires none of the beats it jumps over, but landing on one — a section start clicked in CUE SHEET or PERFORM — fires it; DECK SYNC's and TC FOLLOW's small corrections never drop or double a beat; a loop fires its first beat once at each wrap; the TEMPO slider never fires one again.

**MIDI NOTE.** Set a route's kind to **MIDI NOTE** (the kind select offers OSC, MIDI CC, MIDI NOTE and DMX; an OSC or DMX route's address becomes `MIDI NOTE 36 · ch 10`, a MIDI CC route's keeps its channel — `MIDI NOTE 36 · ch 1` from `MIDI CC 74 · ch 1` — so check the channel your instrument listens on) and every opening plays one note: note-on with the velocity from the value, note-off as it closes, and a note-off always before the same note starts again. A value of 0 plays nothing — a lane at 0 is silence, never a quiet hit on every REPEAT. The ON· sources, AN·KICK, LYRIC·WORD, DECK·HIT, the NOTE· lanes, a deck's ONSET and BEAT PULSE and the live pulses play at once; any other source needs a GATE with a REPEAT — the row says so (**GATE !**). Notes go only to Settings › MIDI › Output device; with **None** no note leaves (MIDI CC routes still go to the first port). The CC port follows the setting every time it sends [0.45.0]: the Output device while it is connected, else the first port, as the ROUTING row and SHOW CHECK say — before, a show opened from another computer, or a port picked that is not connected, could keep sending to the port it had before. An address that names no note 0–127 on channel 1–16 sends nothing, and the row says **MIDI NOTE — address not understood**. **⧉ DUPLICATE** gives the copies of a NOTE route the next notes up. A sounding note is let go on stop, pause, seek, song switch, BLACKOUT, PANIC, project open and New, when the MIDI output changes or the window reloads, and when its route is switched off, removed, changed or moved to another song.

**Limits.** GATE changes ROUTING's live OSC, MIDI and DMX only: LIGHTACT BRIDGE, NOTCH BRIDGE, UNREAL BRIDGE and RESOLUME TIMELINE LIVE play the lane ungated, and so does BLENDER BRIDGE — bake a rhythm into the lane with KEYFRAMES › GENERATOR › RHYTHM to take it there. The GATE is saved with the route, in song templates and by DUPLICATE. Projects save as schema 9 from 0.42.0: StruKture 0.41 opens one with its "newer than this build" warning, then sends gated routes ungated, ON· routes as a steady 0 and MIDI NOTE routes not at all. A gate follows the song's grid or a deck's — never Ableton Link or ESSENTIA LISTEN's own beat. MIDI IN cannot give a gate a length: a pad's note-off is not read. SHOW CHECK says when a gated route waits for a song to be analysed or a deck's beat grid, and machine health counts the openings a pause sent late or skipped — never one that would have sent nothing.

### LIVE OVERRIDE [0.42.0]

Double-click a route's live value (IN → OUT) in ROUTING — or press **Enter** on it — to **OVERRIDE** it: the route sends the OUT it showed, now, instead of its source, and the value is outlined amber with the label **OVERRIDE**. Type another value in the strip under the row (`0.5`, `50%`, `+0.1`, `*2`, `i` inverts) or drag along the meter; double-click again or **✕ RELEASE** to let the route follow its source again. Setting, changing and releasing it sends the route once at once, even when nothing else is sending; releasing an EDGES or MIDI NOTE route sends its 0 or note-off, and its gate waits for its next opening. On a MIDI NOTE route a typed value plays when you press Enter, a dragged one when you let go.

An OVERRIDE is never saved and is no undo step. It replaces what the route sends after RESPONSE, GATE and INT — an INT route sends 0 or 1, a MIDI NOTE route plays its note with the value as velocity (0 = note-off). BLACKOUT still sends 0 over it, and the OVERRIDE comes back when BLACKOUT is switched off. PANIC releases every OVERRIDE, and so do switching the route off, removing it, changing its kind, its song leaving (a SONG route) and opening a project or File › New. It works on a route whose source is MISSING too. Two DMX routes on one channel send the higher level, so an OVERRIDE of 0 cannot dark a channel another route lights — the strip says so. SHOW CHECK warns while one stands; over MCP, `set_route_override`.

### Make a route from a live value [0.42.0]

Right-click a live value that is a route source and pick **OSC**, **MIDI CC**, **MIDI NOTE** or **DMX** in the menu: a REALTIME lane, plugin lane or dot (the beat, bar and phrase dots offer ON·BEAT, ON·BAR and ON·PHRASE beside PHASE·BEAT and PHASE·BAR), a KEYFRAMES or SIGNAL NOTES lane (its own menu: **Make a route from this lane…**), an ESSENTIA meter, chroma cell or DECKS row, a DECK VIEWER deck, a LIVE ANALYSIS band — or a ROUTING row's own value, whose menu adds **OVERRIDE** / **RELEASE OVERRIDE**. Each item says where the route goes, and its hover card for which songs it plays. The menu lists the routes that already read the source (a click flashes one), and the new route flashes in ROUTING. A live source (DECK·, RT·, plugin lanes, ESSENTIA while LISTEN hears, LIVE ANALYSIS) and the ON· sources make an every-song (ALL) route, a lane of the song a route for that song; with no song loaded every route is ALL. A MIDI NOTE route from a source with no beats of its own starts with a GATE every beat, ½ beat long. Right-click keeps its meaning where it had one: MIDI learn on MOODS, TEMPO and a note's VEL; on ANALYSIS it deletes a band.

### OSC COMMANDS and other outputs

**OSC COMMANDS** [0.17.36; the RESOLUME panel of 0.17.35 merged into it] (+ PANEL › OSC COMMANDS): one copyable list of OSC addresses, the **SOURCE** dropdown picking whose. **OUTGOING · what this machine is sending right now** [0.17.42] is the live one: every message that leaves, with the value it carried and the OSC type it carried it as (`f 0.500` a float32, `i 1` an int32, `T` / `F` true / false, `s "text"` a string [0.18.4] — so an integer never leaves unnoticed; the network viewer page shows the same tags), where it went, count and age, COPY on each line, destination chips, ↻ REFRESH / AUTO 10 s to drop what has stopped — this shows what StruKture attempted to send, so it is the list to copy into LightAct or any media server.

Verify delivery and parameter movement at the receiver too. To read this machine's traffic on another StruKture, switch on **Settings › OSC & NETWORK › Mirror every outgoing message** pointed at that StruKture's INCOMING address and port: a copy of every outgoing packet goes there as well, whatever its real destination. **STRUKTURE · everything it sends** lists every ROUTING route (all songs) with its destination, every transport command of every app in Settings › TRANSPORT resolved per song where the app is PER-SONG (LightAct timelines, Notch layers), the LightAct cue triggers and the realtime lanes, each with what goes with it (float 0–1, int 1, float seconds …), the host and port, and dimmed when it is not sending right now.

Pick an app (**→ LightAct**, **→ Notch**, **→ TouchDesigner** …) to see only what StruKture sends to it, and set where it goes right there: the transport row's host and port and the destination the routes use (host, port, ON / OFF, **= TRANSPORT** copies the transport row's address onto it, **+ ADD DESTINATION** when the app has none), so the port matches what the app listens on without a trip to Settings. ALL / ROUTES / TRANSPORT / CUES / REALTIME chips, a filter and **SENDING NOW** narrow the list; click an address or **COPY** to copy it, **COPY ALL** takes the filtered list. **INCOMING · what LightAct or any sender sends to StruKture** [0.17.37] is the other direction: StruKture listens on a UDP port (PORT, default 9010, a device preference) and the bar shows this machine's address and port to type into the other program's OSC sender — LightAct: an OSC Sender device with that address and port, then a Send OSC node per variable.

Press LISTEN and every address that arrives lists with its last value, message count, age, the sender's IP and COPY; **↻ REFRESH** [0.17.39] drops every line not heard for 10 seconds and keeps what is still being sent, **AUTO 10 s** does that by itself, CLEAR forgets everything. The receiver reopens with the app while it is on. **FROM** [0.17.38] narrows the list to one sender: type the LightAct machine's IP (the first part of an address works as a prefix too) or click one of the sender chips that appear as devices are heard; the same address from two devices is two lines. **LightAct project · its OSC IN addresses** [0.21.0] links lanes to LightAct without typing an address. LightAct cannot be asked for its OSC list over the network, but it keeps the list in the project file, so StruKture reads the very addresses LightAct listens on — `/la/lv/Strata/Notch/bloomamt`, in LightAct's own spelling (`reveal_thresh` is `revealthresh` there) — instead of inventing its own and having you paste them across.

In LightAct: send the controls you want to its **OSC IN** window and **save**. Here: **READ PROJECT** (it starts from the project the LIGHTACT BRIDGE panel is on; **PROJECT…** picks another, **↻ REFRESH** reads it again after a save). Every address comes back with its timeline, layer and control and one of: **READY** — the song that carries the timeline's name has a lane for it: the lane named like the control (`bloom_amt` ↔ bloom_amt; with the layer in front where that is what you called it, `Notch_opacity` ↔ Notch › Opacity), or the lane you already bound to that control in LIGHTACT BRIDGE; **✓ ROUTED** — a route of that song already sends there; **NO LANE** / **NO SONG** / **GLOBAL** — nothing to link by name: **→ ROUTE** makes the route and you pick its source in ROUTING.

**LINK** on a line, or **LINK ALL**, makes the ROUTING routes: that lane → that address, for that song only, FLOAT (INT for a whole number or a switch), to the destination named like LightAct in Settings › OSC & NETWORK. Two lanes that fit one control are never chosen between. Name your lanes after the controls and a whole show links in one press. On a whole number the route carries the control's own numbers [0.71.0]: the lane stays 0 to 1 and LightAct gets 256 to 3840, and the chip in ROUTING says **INT 256 to 3840**; a menu sends the entry its lane is on. (A route you LINKed to a whole number before 0.71.0 still sends 0 or 1: remove it and LINK again.) Over OSC, LightAct rounds a slider to that slider's own step, often 0.1, so a slow fade moves in steps. Keyframes sent into the project are not rounded. **Resolume Arena webserver · its own addresses** turns the panel around: Arena's composition read over its webserver (Arena › Preferences › Webserver, port 8080). Enter the Arena machine (or leave it empty to use the Resolume destination from Settings › OSC & NETWORK), press **READ ARENA**, and every parameter Arena publishes is listed as the OSC address it answers on — `/composition/layers/1/video/opacity`, clip and column `connect`, effect parameters — with the layer and clip names, what to send (float range, int 0 / 1, choice index, trigger) and the current value. **→ ROUTE** adds a ROUTING route to it for the active song (pick the source in ROUTING); the ALL / COMPOSITION / LAYERS / CLIPS / COLUMNS / TRIGGERS chips narrow it and ✓ ROUTED marks addresses that already have a route.

### Network viewer

**Network viewer** [0.17.35] (Settings › OSC & NETWORK › NETWORK VIEWER): switch it on and any device on the network opens `http://<this machine>:47420/` in a browser to see what StruKture sends — every active route with its live value, destination host and port, the last transport command per app, the realtime lanes — each line with a COPY button, so the TouchDesigner / Notch / Resolume operator pastes the exact address into their patch. Settings lists the URLs to share (one per network interface) and the port is yours to change; **⌕ DETECT NETWORKS** [0.17.43] lists every adapter and address of this machine — wired, Wi-Fi, virtual — with its gateway, whether it is up and the viewer URL on it, the shareable ones first (virtual adapters such as Tailscale or Hyper-V are listed but unreachable from the LAN). The page works from any device with a browser on the same network. The installer adds the Windows Firewall rule when installing for all users; otherwise allow StruKture on private networks when Windows asks.

### Art-Net DMX and fixture duplication

**Art-Net DMX** (ROUTING rows of kind **DMX**, Settings › OSC & NETWORK › ART-NET DMX OUT): set a row's kind to DMX and its address reads `Art-Net U1 · Ch 1` — universe 1, channel 1 (↺ picks the next free channel; type any universe and channel 1–512). While the song plays, the route's 0–1 value goes out as 0–255 in an Art-Net ArtDmx packet. Universes count from 1 like a lighting console: **U1 is Art-Net net 0 · subnet 0 · universe 0**, which is what TouchDesigner's DMX In CHOP receives at its defaults; U2 is universe 1, and so on. The line under each DMX row has a universe picker and shows where it lands (`U1 ▾ → Art-Net 0:0:0 · 255.255.255.255`). **Universes** sets how many go out, 1–64: while the song has a DMX route, U1 … U<n> all go out whole — 512 channels each, the unrouted ones at 0 — at the send interval, at most 40 frames a second. With no DMX route nothing is sent, so a project that never routes DMX never puts zeros on someone else's rig. A route on a universe above the count is not sent; its row and the status line say so. Two routes on one channel send the higher level, and a new DMX route takes the next free channel on U1, then U2 and so on.

**⧉ Duplicate** (on every ROUTING row, above ✕): copies of a route — same source, target, kind, scope, RESPONSE and type — placed right after it. For a DMX route this is how one curve drives a row of fixtures. **COPIES** is how many; **EVERY** is the channel step, i.e. the fixture's footprint. So a dimmer at Ch 1, ×11 every 4 channels, patches the dimmers of eleven more 4-channel fixtures at Ch 5, 9 … 45, rolling into the next universe past Ch 512. The preview says where the copies land before you press DUPLICATE, and warns when one lands on a channel that is already routed or on a universe above **Universes**. MIDI copies take the next free CCs. OSC copies keep the address, ready for you to change their target or source.

Each duplicate is a LOG line. Over MCP, `duplicate_route` does the same, and `get_settings` / `set_setting` read and change Universes, the Art-Net host and port. **Art-Net host** defaults to `255.255.255.255`, which reaches every Art-Net node on this machine's network and this machine itself (TouchDesigner on the same computer); type a node's own IP to send to it alone, or `2.255.255.255` / `10.255.255.255` on a 2.x / 10.x Art-Net network. The **Art-Net DMX** status line says how many DMX routes the song has, which universes they fill and whether frames are going out; the LOG notes the first frame to each target. PANIC sends every DMX universe at 0, and BLACKOUT holds them at 0.

### MIDI reference

**MIDI** (ANALYZE workspace): inspect detected bass/drum notes, choose controller devices in Settings › MIDI, use **Extract MIDI** to write the analysis to a `.mid` in the song folder, and map per-stream export channels. Live MIDI CC output is configured in ROUTING. StruKture sends no MIDI clock (use MTC out for a clock) and does not play the extracted notes; ROUTING's MIDI NOTE routes play notes live from a GATE [0.42.0]. Right-click a note lane, a velocity slider or a mood fader for **MIDI learn** (shift-right-click unbinds): a pad adds a note at the playhead, a knob drives the value.

**Transport control** (Settings › TRANSPORT): other apps follow play, pause, stop, seek, tempo and song name over OSC. Switch an app on and pick a preset: Generic (`/strukture/transport/*`), Resolume Arena, disguise, QLab, **LightAct** [0.10.4] (`/la/playctrl/timeline/N/…` with a TIMELINE field), **Notch** [0.17.34] (`/notch/transport/play · pause · reset · time · layer` for an exported Standalone with OSC Enabled and Transport Enabled in Project › Settings › OSC; play and pause carry 1 (or the OSC true tag with the row's OSC BOOLEANS toggle), STOP is pause then reset, seeks are float seconds, and PER-SONG sends each song's layer index — see docs/NOTCH.md) or Custom; every address is editable. **STREAM POSITION** sends the time while playing. **PER-SONG** [0.11.0] gives each set-list song its own target (a LightAct timeline number, or `{song}` in any address), so the active song drives its own timeline.

### TIMECODE reference

**The tiles [0.59.0].** The TIMECODE panel (REALTIME and PERFORM workspaces) shows every timecode stream as a tile, each with its timecode running in big digits:

- **SHOW CLOCK** — the clock StruKture sends: the transport's SMPTE readout (the song position plus the song's TC offset) at the project frame rate. RUNNING while the song plays, STOPPED while it stands. If it ever reads **OFF** — an older project, or a Generator a model switched off — the outputs read *NO CLOCK* and send nothing: **SWITCH ON** brings it back, and so does switching an output on from its tile.
- **LTC OUT · MTC OUT · ART-NET OUT** — one tile an output: **ON** while it sends (ARMED = waiting for play, NO CLOCK = the show clock is off, ERROR = hover it for why), the timecode it carries, where it goes (the device, channel and level; the MIDI port; the address), the two dots (IN SYNC and 100 % SPEED) and its own switch. MTC switched on from its tile goes to the port it used last, or to StruKture MTC. The three switches belong to the project: a new one starts with all of them off, whatever the show open before it sent, and keeps the devices, ports and addresses you set [0.65.2].
- **LIGHTACT** [0.69.0] — only with a LightAct row on for this computer (Settings › TRANSPORT) and LightAct's API answering (on a row set to API it stays, and says NOT CONNECTED): where the song's timeline stands by LightAct's own clock, counted like SHOW CLOCK, and how far it is from it. A click opens Settings › TRANSPORT. With [STRUKTURE SYNC LOCK](#strukture-sync-lock-keep-lightact-in-step-with-the-song-0720) on, it says how the lock stands. Without it nothing is corrected; see [LightAct's API](#lightacts-api-see-and-play-each-songs-timeline-0690).
- **an input tile** for each clock StruKture reads. **+ ADD INPUT** offers LTC (audio in), MTC (MIDI device), Art-Net, Pro DJ Link and StageLinQ (the last two BETA), each once. The tile shows the incoming timecode, LOCKED / WAITING / STOPPED / NO SIGNAL, **FOLLOW**, the frame rate it is expected at, the LTC LEVEL meter on LTC, and **✕** to remove it — the input is switched off and stops being chased; its frame rate is kept for the next time. A new input never chases at once: FOLLOW starts off.

Click a tile and its settings open under the tiles — the same rows as Settings › TIMECODE, so a change in one place is the change in the other; click the tile again, or ✕, to close them. **ALL TIMECODE SETTINGS…** opens Settings › TIMECODE with the notes that explain each row, **SETUP GUIDE…** the step-by-step setup. The digits on an output's tile are what the wire carries — the music as heard, plus the Timecode lead — so they sit a frame or two off SHOW CLOCK, which is the playhead (behind by the output latency, ahead by the lead).
**Underneath** (Settings › TIMECODE): eight engine slots — **ENG 1–8**, as the LOG, SHOW CHECK and the input tiles name them — every one running in the native timecode engine (before 0.30.1 only ENG 1–4 did — ENG 5–8 showed a status but drove nothing). When more than one engine is a Generator, only the first one switched on sends the MTC / Art-Net timecode out, so a rig never gets two streams; a Generator runs at the project frame rate (Settings › TIMECODE › Frame rate, also under the SHOW CLOCK tile) [0.38.0]. ENG 1 is the local generator that runs with the transport (its MTC / Art-Net timecode out carries the song position **plus the active song's TC offset**, so it reads what the house clock reads and a hand scrub moves the apps that chase it [0.17.16]); the others can be MTC (a MIDI device), **LTC (audio in)** [0.17.0], Art-Net, Pro DJ Link or StageLinQ, each with a frame rate and its lock state. MTC stays off until an output device is chosen, Art-Net timecode until **Art-Net timecode out** is switched on (from 0.38.0; before, *Local generator* and an output host sent it — a project that did keeps sending). Each output's tile shows its state and the timecode going out; a click on it opens its settings [0.59.0]. **FOLLOW** [0.11.0] on an input's tile makes StruKture chase the incoming clock: the song whose TC offset range covers it is activated and kept in sync, and every app in Settings › TRANSPORT follows along. Each song's **TC offset** (⋯ › Set TC offset, `HH:MM:SS:FF`) is the show-clock value at the song's start; the transport shows SMPTE with it.

### NDI VIEWER reference

**NDI VIEWER** [0.18.1] (+ PANEL › NDI VIEWER): a small monitor of one NDI source on the network — the media server's output, a camera, NDI Tools' Test Patterns — so you can see what is going out without leaving StruKture. Pick a source in **SOURCE** (NDI's own discovery lists them as `MACHINE (Output)`; **↻ SCAN** looks again) and press **▶ CONNECT**: StruKture receives the source's NDI *preview* stream, the low-bandwidth proxy every NDI sender provides, scales each frame to the **SIZE** (320 · 480 · 640 · 960 px on the longest side) and shows it at the **RATE** cap (5 · 12 · 24 · 30 · 60 fps [0.18.2]; a cap at or above the source rate passes every frame, so 30 fps timecode and clips show as 30 distinct frames — the panel pulls each frame as it is encoded rather than sampling on a timer, and the line under the picture reads the source rate and the served rate side by side). The picture always fills the panel at its own aspect ratio [0.33.0] — resize or float the panel and it is fitted inside, letterboxed, never cropped or stretched; SIZE sets how sharp it is, not how big it shows.

**STREAM** picks what is received: PROXY, the sender's own small preview stream (about 640 px, cheap on the wire), or FULL, the full stream downscaled here (sharper, at the full stream's bandwidth); both arrive at the source frame rate. Switching STREAM never drops the picture [0.18.3]: the new stream comes up next to the running one and takes over on its first frame, and **■ DISCONNECT** keeps the receiver for a few seconds, hidden, so a quick **▶ CONNECT** to the same source is instant. That matters because some senders — LightAct measured 4 seconds and more — keep a receiver that has just disconnected waiting before they accept it again; when that happens the panel says so with a count ("waiting for the sender to accept the connection · 4 s") instead of suggesting the source is idle, and pressing CONNECT again only restarts the wait.

It is a review picture, not a full-resolution feed, so it costs little on a show machine. The line under the picture reads ● LIVE with the source's real size and frame rate, the proxy size and the frame count. The MCP server reads the same frames: `ndi_sources` lists the sources and the viewer state, `ndi_connect { source }` connects (with optional `maxWidth` and `fps`), and `ndi_frame` returns the latest proxy frame as a JPEG image (with `afterSeq` it waits for the next frame, so an assistant can step through 30 fps material frame by frame) — an assistant can look at what the media server shows and tell you whether the cue landed. NDI's runtime is not bundled: the panel loads it from NDI Tools (free, ndi.video/tools) or the NDI Runtime installer and says where it looked when it is missing.

Sources on another subnet need NDI Access Manager on this machine.

**SET TRACKER** [0.17.5] (PERFORM workspace, + PANEL › SET TRACKER): the set list against the show clock — the incoming timecode, the song that is playing with its progress bar and time left, the next song with a countdown to its TC, and every song's status (DONE · PLAYING · NEXT · QUEUED · NO TC · NO AUDIO). It reads the same TC ranges FOLLOW uses: a song's range starts at its TC offset and ends at its duration or at the next song's offset, whichever comes first, so a long file hands over on time and a song not yet decoded still maps. Click a row to make that song active by hand. The next song (by TC order while a clock runs, by set order otherwise) is pre-loaded while the current one plays, so a switch is instant [0.17.8].

Each song's folder also caches its ANALYSIS spectrogram (`spectro.bin`) after the first build, so the panel is back in a blink on later loads instead of a build that used to weigh on playback [0.17.9], and its music channel as a mono WAV (`cache/`) so a load takes well under a second [0.17.11]; from 0.17.15 the analysis and spectrogram caches really do load through the file route (before, every first read of a song crossed the host bridge as a string and cost about 3 s, which is what a switch to a song not yet in memory was waiting on). **Settings › MODELS & PROJECT › Songs kept decoded** (2 · 4 · 8 · 12 · the whole set list) says how many songs stay decoded in memory; the set list is pre-loaded in TC order after the active song up to that count, so a timecode jump to any of them is immediate.

The **LTC LEVEL** meter in the TIMECODE panel and the SET TRACKER header shows every capture input's level with a FAINT / LOW / OK / HOT verdict — aim for 20–50 % — and the incoming clock. That clock, the LTC line's value, the engine row and the SET TRACKER header all show the same show clock at the same instant [0.17.14]: the frame on the cable plus one, because an LTC word ends as the next frame begins, so it reads what the generator's display reads. **Settings › TIMECODE › Auto-play songs from incoming timecode** makes every switched-on input engine chase the incoming clock (the engine rows show AUTO); the row under it says which engine is chasing and whether it is locked. The FOLLOW chip on an engine row does the same for that engine alone. A master that pauses and keeps sending its frame is a stopped clock, like one that goes quiet: StruKture pauses on that frame, you can play or pick another song meanwhile, and it chases again when the clock rolls [0.64.0].

### Live audio and plugin reference

**REALTIME** and **LIVE ANALYSIS**: analyse what the machine hears instead of a file. CAPTURE arms the system output (or a hardware input chosen in Settings › AUDIO); the lanes, onset detector and drum classifier run live and stream through the same routes, with or without a song loaded. The realtime model, PulseNet, is optional [0.18.0], and the official builds carry no trained model of it (0.62.0 — FILE runs one of your own): **Settings › MODELS & PROJECT › PulseNet model** is OFF by default, which is the DSP lanes every release before 0.17.48 had. BUNDLED runs the Seed 31 single network (seven audio features → a causal front end → GRU → ten lanes) on the low / mid / high / energy / bass / vocal / other lanes; FILE runs a native GRU .json of your own. Loading is fail-closed; the rows show the version, where it came from and its SHA-256. The network's onset and drums lanes did not pass acceptance, so the DSP onset / drums detectors stay even with a model on; **Model onset / drums** (EXPERIMENTAL) opts into the model's scores and their .45 / .55 events for review. After changing PulseNet settings, stop and restart REALTIME capture to apply and verify them. A running LIVE ANALYSIS session restarts automatically. When its input goes away for a second — an interface unplugged, the capture stopped — LIVE ANALYSIS reads 0 and says **NO INPUT · the bands read 0** instead of holding the last sound, and goes on by itself once the input is back [0.64.0].

**AudioSlice → notes** [0.17.29] (SIGNAL NOTES): with the AudioSlice plugin on, press **● AS CAPTURE** and play the song. Everything AudioSlice hears — kick · snare · hihat · tom · perc hits, every stem's loudness, vocal and bass pitch — is recorded against the song time (the chip reads REC with the count). Stop, then press **⚡ AS → NOTES**: each lane becomes its own note lane (`AS·KICK HIT`, `AS·BASS`, `AS·VOCALS PITCH` …), one note per hit with the hit's strength as velocity, one note per stretch of level with the envelope baked into the curve. Edit, move, delete and route them like any other notes; run it again after a better take and it replaces only the notes it made. The small delay AudioSlice reports with is measured against the song's own kick analysis and removed automatically (the LOG says by how much).

Capture at ×1.00. [0.17.31] Dense hits (sixteenth-note hi-hats) are shortened to fit instead of dropped, a stem that never drops out (a bass line) becomes phrase-sized notes of at most 16 beats cut at its quietest moments, pan and spread lanes are left out (stereo position is not an intensity), and the delay is measured per lane (kick, snare and hi-hat hits each against the song's own analysis) because AudioSlice's kick detector can run about 100 ms behind its snare and mix detectors; lanes without a measurement stay where they were heard. The capture itself is saved in the song's folder under `AudioSlice` (`capture.json`) when you stop it, so it survives a restart or an update. **Rows** [0.17.31]: drag a lane's lower edge in the lane list to make that row taller or shorter; **ROWS − / +** beside the zoom changes every row, and once the rows no longer fit the panel they scroll (Alt-wheel over the notes, or wheel over the lane names). **⤢** on a lane shows only that lane at full height; ⤡ or Esc brings the others back.

Opening a project with thousands of notes used to take minutes (the file was read through a slow path); it now opens in seconds. **Lane menu** [0.17.32]: right-click a lane name for everything a lane can do: show it alone, move it up / down / to the top / to the bottom, taller / shorter / normal row, **MIDI learn** (a pad adds a note at the playhead, a knob drives the selected note's velocity; the same menu unbinds it), delete this song's notes on it, and **delete the lane** (in every song of the project; Ctrl-Z brings it back with its notes). Scrolling is simpler too: once the rows no longer fit, the mouse wheel over the notes scrolls them (Ctrl-wheel zooms; while the rows fit, the wheel zooms as before), and the bar at the right edge drags.

**FOLLOW** beside FIT decides what happens while you play zoomed in: on, the view pages ahead whenever the playhead leaves it; off, the view stays where you put it — switch it off to edit a passage while the song runs.

**Plugins › AudioSlice** [0.17.27] (Settings › PLUGINS): if you run VJLab's AudioSlice on the same machine, StruKture can take its per-stem signals in as extra live lanes — kick · snare · hihat · tom · perc · mix hits, every stem's loudness, vocal and bass pitch, beat, downbeat and is-music (plus pan / spread with **Stereo lanes**). Switch **AudioSlice lanes** on and press **⚙ CONFIGURE AUDIOSLICE**: StruKture opens a UDP port (9722 by default) and asks AudioSlice, through its own local HTTP API, for an output group named StruKture with one modulator per lane; the **Manual setup** text shows the same rows if you would rather enter them in AudioSlice › Outputs yourself. The lanes appear as a block in REALTIME and as ROUTING sources (group `audioslice plugin`, default addresses `/strukture/<destination>/as_<stem>_<stream>`); hits arrive as short pulses, beats as ticks, and the status line says whether AudioSlice is running, hearing audio and sending. This is a plugin in the plain sense: nothing of AudioSlice is bundled or launched, its settings stay on this device rather than in the .struk, and with it off or closed the lanes read 0 while everything else in StruKture carries on unchanged. CONFIGURE briefly interrupts AudioSlice's OSC, so do it at setup, not mid-show.

### PERFORM reference

**PERFORM**: the stage view for the current section, next section, beat/bar indicators and section queue. **PANIC** pauses playback, zeroes routes and sends MIDI all-notes-off. It also lets go of every sounding MIDI NOTE and releases every OVERRIDE [0.42.0]. When something still feeds ROUTING with the transport stopped — a DJ deck, the live input, ESSENTIA, a plugin — PANIC switches **BLACKOUT** on as well, so the zeros stay; the LOG says what still streams, and releasing BLACKOUT sends again [0.64.0]. **BLACKOUT** holds ordinary routed values at zero until released — pressed with the song stopped too: its zeros go out once, and releasing it gives the values at the playhead back [0.64.0]. Pressed while the song plays and released after it stopped, the outputs stay at zero until PLAY. With BACKUP on, BLACKOUT and PANIC are pressed on the LIVE computer: on a STANDBY they are disabled and their hover names the LIVE computer, whose BLACKOUT the STANDBY follows [0.43.0]. The normal transport stops at the end of a song; choose the next song manually, or use the configured timecode/DJ follow workflow. See the [performance walkthrough](#performance-walkthrough) for SET TRACKER and rehearsal.

**FILLERS** [0.58.0], shown once the set list has a filler: a button per filler — lit while it runs, ★ the DEFAULT — and **↩ SONG** (unavailable while no filler runs; its hover says so). A click punts; right-click learns a MIDI button for it (shift-right-click unbinds). While a filler runs, the header shows its bar in the loop and the beat it follows, and a CUE QUEUE row moves nothing — a filler has no playhead to move. PANIC stops a running filler too: the header then reads *filler · not running*, and DECK SYNC FOLLOW holds until the deck plays another track, or you start a song or a filler. See [FILLER slots](#filler-slots--punt-when-a-track-has-no-visuals-0580).

---

### RESOLUME BROWSER and RESOLUME TIMELINE [0.33.0]

**Released in 0.33.0.** Follow the [complete Resolume Arena walkthrough](#resolume-arena-browser-and-timeline) for connection, clip arrangement, parameter automation and LIVE control.

Open the two panels from **+ PANEL › SHOW PROGRAMMING**. They dock independently: put **RESOLUME BROWSER** beside **RESOLUME TIMELINE**, with the existing **KEYFRAMES** editor below. In Arena, enable **Preferences › Webserver**. Enter its host and port (8080 by default) in RESOLUME BROWSER and press **CONNECT**. StruKture reads the active deck's loaded clips, existing clip/layer/composition effects, parameter values and ranges. This is parameter discovery; Arena continues to render the visuals.

**Search** (the box under CLIPS / EFFECTS) narrows the clips and effects, and from two letters on also lists every matching **parameter** of the composition, headed **PARAMETERS** — each word must match, so `synth 006 blend` finds Synth 006's blend modes, `crossfader blend` the crossfader's and `dashboard link 5` a dashboard dial. Pick one and its clip, layer or effect is selected with it (and a placement of its clip on the timeline, so TRANSFER is ready); the composition's own controls are reached this way. The PARAMETERS list has a filter of its own for a long list. **The blend modes**: *video › mixer › Blend Mode* is how a clip or layer mixes with what is below it (a clip's *Layer Determined* follows its layer's); *transition › blend_mode*, marked **CROSSFADE ONLY**, acts only while Arena crossfades into that clip or layer — keying it shows nothing unless a transition runs. Some blend modes bring parameters of their own; keying the blend mode under LIVE is fine.

In RESOLUME TIMELINE, **+ LAYER** adds a layer — a lane of StruKture's own. Drag any clip from the browser onto any layer, and drag a block up or down into another layer; drag a layer's name (or use its ▲ ▼) to reorder the layers. Each clip still plays on its own Arena layer — Arena's layer order decides what is on top — and shows its real **LAYER** and **COLUMN** source coordinates beside its name; the layer's name says which Arena layers its clips play on. Two clips cannot overlap in one layer, and two clips of the same Arena layer cannot play at the same time (Arena plays one clip per layer). A clip on Arena's **Timeline** transport is positioned frame by frame; any other clip (**BPM Sync** and the rest — marked **TRIGGER**) is triggered when the playhead reaches its block and cleared after it, and plays in Arena's own transport. Drag a block to move it, drag an edge to trim, or enter START, END and SOURCE IN (Timeline clips). **SNAP** uses beats or frames; Alt temporarily gives free timing. Click or drag on the ruler (the pink head is the playhead) or on the SECTIONS strip to move the playhead — while playing too: playback carries on from where you let go. LOOP SOURCE repeats its media while the block lasts. Right-click or the inspector provides MUTE, DUPLICATE and DELETE. **DELETE LAYER** removes the selected local row, its placements and their bound lanes; it leaves Arena's layers, clips and effects intact. These edits support Undo/Redo.

Drag an existing **COMPOSITION FX** effect onto the composition row to make an enable window. While LIVE, StruKture enables that effect inside any of its windows and bypasses it outside; overlapping effects retain Arena's native stack order. The primary Transform has no bypass control and cannot have an enable window. Its editable parameters can still be transferred. Instead of windows, an effect's **BYPASS** can be a lane in KEYFRAMES (ON = bypassed): transfer it like any parameter. One or the other — windows own the BYPASS of an effect that has them, and a window cannot be added while that effect's BYPASS is a lane.

Select a clip placement, an effect, or a browser layer heading, then a parameter. **TRANSFER PARAMETER TO KEYFRAME** creates an ordinary bound parameter lane in the existing KEYFRAMES panel and selects it. Its current value becomes the lane's constant until you add keys. Transferring it again focuses the same binding. Clip parameters belong to each placement independently; layer and composition parameters span the song. A color creates RGBA lanes. Boolean and choice controls use steps. Set the parameter's phase source to **Static** in Arena before transfer; StruKture does not replace Arena's animation drivers — selecting a parameter asks Arena again, so a change made there counts without reconnecting. A parameter linked to a **dashboard** dial follows that dial: TRANSFER keys the dial (the browser says which — "the composition dashboard › Link 5"), and Arena moves everything linked to it. Clip transport controls belong to the timeline.

**Lane names** say the effect and its parameter — *Mirror Quad › Opacity*, *Synth 006 › opacity*, *Layer 3 › mixer › Blend Mode*, *Composition › master* — never the composition's name or Arena's *params* / *video* levels, also for a lane that keys a dashboard dial. **CONNECT (and a refresh) relinks** every lane of the song (and a song you switch to): a parameter linked to a dashboard dial since is keyed through that dial, and keyed directly again once the link is gone; an effect Arena gave a new id (deleted and added again) can be found when exactly one eligible same-name effect/parameter matches. Clip-effect matching stays on the placement's clip; song-wide effect matching requires a unique eligible non-clip match. The lanes keep their keys; lanes still carrying an older, longer name take the new one (a name you typed stays). Each relinked lane is one LOG line, and the whole relink one undo step.

**LIVE OFF** lets you arrange without sending playback commands — nothing reaches Arena, so no clip launches; playing a connected arrangement with LIVE off says so and makes LIVE pulse. Switch LIVE on to send clip positions and parameter automation with StruKture's song clock, including seeks, rate changes, loops and followed timecode. Gaps clear only the layers controlled by this timeline, including the clip already connected when you arm in a gap. Muted blocks still reserve their Arena layers; an all-muted layer stays clear. If you then trigger another clip on a controlled layer in Arena, StruKture disarms and leaves that manual clip playing. Arena shows a connect or a clear a frame after it answers it, so StruKture allows a moment for that before calling a clip manual; a layer Arena empties by itself (a clip set to Play Once & Clear runs out, or you clear it) is let go, not counted as a takeover — the next block on that layer starts as usual.

Turning LIVE off restores the parameter values captured when it was armed, while Arena remains connected. Disconnects, a deck switch, PANIC and song changes disarm playback, and so does a composition change that removes a clip, effect or control LIVE plays; one that only adds or removes other parameters (a keyed blend mode bringing its own) leaves LIVE on and the browser reads the composition again. A lane deleted in KEYFRAMES stops automating its parameter (Arena keeps the value) — LIVE still arms; TRANSFER makes a new lane. Edit freely while LIVE is on — move, trim, add or delete clips and FX windows, reorder layers, re-key a bound lane, undo: each edit goes to Arena as you make it and LIVE stays on. What the edit stops controlling is handed back to the value it had before LIVE (a deleted lane's parameter, an FX window's BYPASS once the effect has none); a block moved off the playhead clears, one moved onto it starts. Only an edit Arena cannot play (a clip that is gone, a parameter switched to an Arena animation) turns LIVE off, and says why. MOODS are read when LIVE turns on. A change in the sources or effects Arena offers (an NDI sender appearing) never turns LIVE off. If Arena does not take every value back at LIVE OFF, StruKture says so and finishes the job at the next LIVE OFF. The native scheduler continues while these panels are hidden. Missing or changed targets are reported rather than rebound by a similar name.

Rows, placements, source offsets, effect windows and bindings save with each song in the project and song library. Block times are stored in audio seconds, so editing the BPM grid does not move them. Reopening a project starts with LIVE off; connect and check its Arena deck before arming.

### DECK SYNC — follow the DJ's CDJs and rekordbox [0.32.0]

**DECK SYNC** (CONNECTIONS & OUTPUT › DECK SYNC) puts StruKture on the DJ's Pro DJ Link network — CDJ-3000s, NXS2s, XDJs, a DJM, rekordbox in LINK mode — and makes the set list follow the decks: when a deck plays a track, StruKture plays that track's song, on the deck's playhead and — with PITCH — at its speed. Everything that follows StruKture follows the decks too: ROUTING, LightAct timelines, Settings › TRANSPORT, and the TIMECODE generator's MTC / Art-Net (at each song's TC offset; they run at ×1.00 and step to catch up while PITCH is on).

1. Plug this computer into the players' network switch (or the mixer's LINK port) and switch **DECK SYNC** on. StruKture joins as a player of its own — players only send their status to devices that announce themselves — on a number nobody holds, and gives that number up the moment a real player wants it. **NETWORK** shows the settings: **JOIN** (off = listen only, StruKture sends nothing), **PLAYER №** (AUTO, or 1–6), **ADAPTER** (AUTO = the one on the players' subnet), **TRACK DETAILS**.
2. Every deck gets a row: PLAY / ON AIR / MASTER, the track (title and artist read from the player — the DJ's rekordbox analysis), the playhead, BPM and pitch, and how it is timed — **POSITION** (a CDJ-3000's own playhead, every 30 ms, to the millisecond), **GRID** (beats on rekordbox's beat grid) or **BEATS** (beat counter and BPM only, when no grid could be read). The right side says which set-list song the track is.
3. Choose which deck drives the show: **ON AIR** (the deck playing on air — it stays on that deck through a blend and moves on when that deck stops or its fader closes; needs a DJM on the network, otherwise the tempo master), **MASTER** (the tempo master) or **PLAYER** (always one player). **FOLLOW** makes the transport follow it; **PITCH** runs the song at the deck's speed — LTC from this page follows it smoothly; MTC, Art-Net timecode and the Mac's LTC run at ×1.00 and step to catch up (the TIMECODE panel's IN SYNC dot shows it, SHOW CHECK warns). With PITCH off the song plays at 100 % and DECK SYNC seeks it back onto the deck each time it drifts 40 ms — every output jumps then; **TRIM** shifts StruKture against the deck in milliseconds (some MP3s decode with a different start than on the player). The deck being followed is outlined green.
4. Matching a track to a song: a song you linked to that deck's track, the rekordbox title and artist, the song's own name, and — only when the player cannot tell the title and exactly one song has that length — the length. Two equally likely songs are never guessed. **LINK ▾** on a deck row tells StruKture which song the loaded track is; the link is saved with the song (and in the song library) and recognises the same track from the same USB next time.
5. **rekordbox**: in rekordbox, File › Export Collection in xml format, then **IMPORT REKORDBOX XML**. Every set-list song in the collection is linked — by the same audio file, the same file name and length, or the same title — with its rekordbox cues and beat grid. **USE REKORDBOX GRID** gives the active song rekordbox's BPM / BEAT GRID, so bars, phases and beat-synced lanes land on the beats the DJ sees (notes and keys keep their times; one undo). The cues keep their colours and loop ends from 0.40.0 — import the XML again for songs linked before.

**A deck switch is one jump** [0.59.9]. When FOLLOW moves to another deck — A to B, ON AIR to the deck the DJ just brought up, a test deck — the new deck's song comes in at that deck's playhead, run on to the moment it lands, so LTC, MTC, Art-Net and every app following StruKture go straight from the old deck's frame to the new deck's frame: never through the song's 00:00 first, and with no settling afterwards. A song whose audio is not in memory yet (one not played for a while) takes a few hundred ms to load; meanwhile the outputs run on with the deck before, then jump once — never a frame of the new song's hour at the old deck's position [0.59.10]. A poll whose answer came back late (over 60 ms — a busy computer, a stalled network) is never taken for drift: StruKture runs on and corrects on the next answer that came in time.

A TIMECODE engine set to Pro DJ Link uses the same connection, so it joins the network too unless JOIN is off. While DECK SYNC follows, the TIMECODE panel's FOLLOW stands down; a deck that goes quiet (a cable, a switch) or gives no playhead for its track never moves StruKture — it runs on until the deck is heard again. Pause StruKture by hand to hold it; press play to follow again. A track that is not in the set list pauses StruKture — or, with **FILLER** lit in the bar (FILLER FALLBACK) and a filler in the set list, starts the DEFAULT filler, whose loops then run on that deck's beat (a player still sending the track's details gets up to a second and a half first). PANIC while a filler runs stops it and holds FOLLOW until the deck plays another track, or you start a song or a filler; see [FILLER slots](#filler-slots--punt-when-a-track-has-no-visuals-0580) [0.58.0]. Pro DJ Link uses UDP 50000–50002 — if another DJ Link program runs on this computer, or a firewall blocks those ports, the panel says so.

### DECK VIEWER — every deck, live [0.33.0]

**DECK VIEWER** (LIVE & PERFORMANCE › DECK VIEWER) shows the decks DECK SYNC sees, the way the players show them: each deck's waveform scrolling past its playhead (the next seconds to the right, what has played dimmed), beat ticks and bar lines from rekordbox's grid, the whole track below with the played part dimmed, and the track, BPM, pitch, key, elapsed and remaining time, PLAY / ON AIR / MASTER and the set-list song it is. The deck DECK SYNC follows is outlined green. **ZOOM** shows 4, 8, 16 or 32 seconds around the playheads.

**Six deck slots, M / A / B and test decks** [0.59.6]:

- **Slots 1–6** are always there, one for each Pro DJ Link player number. A player that joins as 3 appears in slot 3, with nothing to set up. Click the name beside the number to give a slot a name — DJ A, Booth, Backup — kept with the project, player or not. When a player leaves the network, its slot keeps what it had, greyed: **LAST HEARD** the time, the track and where it stopped, until the player comes back or **CLEAR**.
- **A and B** each hold a deck. **AUTO** (the default) gives A the first deck that connects and B the next, and each then **holds** its deck — a player that drops off for a moment never moves the show to another deck. Press AUTO again to let go and take the first deck again, or press a number to pin A or B to that player whatever the decks do. The letters show on the decks they hold.
- **M** is what StruKture follows: **A**, **B**, **MASTER**, **ON AIR**, **MIX** (with LISTEN TO THE MIX on) or **INTERNAL** — no deck, the transport is yours. The deck it follows wears **M** and is outlined green; its show clock reads → TIMECODE OUT. (DECK SYNC's FOLLOW and its list are the same setting, with A and B among its choices.)
- **LOAD TRACK…** on an empty slot puts a set-list song on it as a **TEST DECK** — played there as that player, with **▶ / ❚❚**, **CUE** (back to its start), **⏏** (eject), click-to-seek on its overview, and its **ON AIR** and **MASTER** chips clickable. DECK SYNC reads it exactly as it reads a CDJ: FOLLOW, A / B, the deck's show clock, TIMECODE OUT, the DECK· routes — so the whole chain to LightAct, or any app following StruKture, can be tried with no player connected, and with DECK SYNC off. A player that joins on that number ejects the test deck [0.59.8] — the slot is the player's from then on, and the LOG says so. Test decks are not saved with the project.
- **CLEAR DECKS** [0.59.8] (the top bar) ejects every test deck and forgets every slot's last-heard track in one press — for when the real players are on the network. The players themselves are not touched; it is greyed while there is nothing to clear.

**How each deck's song was found** [0.59.10]. Beside a deck's ♪ song: **LINKED** (the track is linked to its song) and **BY TITLE** (the rekordbox title and artist the song is linked to) are sure, whichever deck plays the track. **BY NAME** (the track's title only looks like the song's own name) and **BY LENGTH** (the player could not tell the title, and only this song has that length) are guesses, in amber. A track that is not in the set list says so. Before the show, link the songs the guesses are about: **IMPORT REKORDBOX XML** in DECK SYNC links every song the DJ's collection holds, **LINK ▾** on a deck row links one. With DECK SYNC FOLLOW on, SHOW CHECK names every set-list song that is not linked.

**ARM — a song for a deck, one-shot** [0.59.10]. For a track StruKture still cannot tell (an unanalysed USB, a player that sends no track details, a title nothing like the song's name), arm the song on its deck:

- **ARM…** on a slot picks a set-list song. If the deck holds a track StruKture cannot tell, *that* track plays the song. Otherwise the *next* track the deck loads does — an empty slot can be armed before a player is even there. The slot shows **NEXT ▸ song** while it waits and **ARMED** once its track plays the song; FOLLOW, the show clock and TIMECODE OUT take it like any other match.
- **One-shot**: when the armed track leaves the deck (the DJ loads another, or ejects it), the arm is spent and the LOG says so. **✕ DISARM** in the menu empties a slot. Arms are saved with the project.
- **A sure match still wins**: if the track is clearly another set-list song — linked to it, its rekordbox title, a test deck's own song — that song plays, the slot reads **⚠ ARMED “song”**, and the LOG says which plays. **✓ ARMED** means the track is the armed song. A guess by name or length gives way to the arm.
- **ARM FROM SET LIST** (the top bar) arms the set list's next songs, one a deck, on the decks FOLLOW does not follow — in turn from the deck after the followed one, so with two decks the other deck gets the next song. Before the show, with nothing followed, every deck is armed from the set list's active song, lowest number first. It never arms a track that is playing.
- **AUTO ARM** does that by itself each time FOLLOW takes another song: the running order is the plan, and a DJ who plays something else on a linked track still gets that track's song.

A track that is always the same song should be LINKED, not armed: the link is kept with the song and works on any deck.

**The fader bar** [0.59.11]. Beside each player's deck, a bar shows that channel's fader on the mixer, read from the DJ network — no MIDI to set up. For now it shows the mixer's **ON AIR** flag for the channel: full while the channel is on air, empty when it is not (dimmer, without the fader's cap). The players only know on or off air; the fader's level itself comes from the mixer's own packets, which StruKture is learning to read: with the DJM on the network, `get_decks` with `packets: true` lists every packet the mixer sends and which bytes moved, so a model can find the bytes a channel fader moves. Once those are read, the bar follows the DJ's fade, green up to the fader with its cap.

**Each deck's show clock** [0.59.0]. A deck whose track is a set-list song shows, beside the song's name, where it is in the show's timecode: the deck's position in that song (DECK SYNC's TRIM added — the time FOLLOW plays it at) plus the song's TC offset, at the project frame rate. On the deck DECK SYNC follows it is green and reads **→ TIMECODE OUT**: that is the clock LTC, MTC and Art-Net send now (the TIMECODE panel shows each output). Every other deck shows the clock it *would* send — so you can read where the DJ's next track sits in the show before it is on air. A track that is not in the set list has no show clock, and a song with no TC offset counts from 00:00:00:00. The **DJ** workspace tab puts DECK VIEWER beside SET TRACKER, TIMECODE and CUE CALLER.

**The beat bar** [0.37.0] under each deck's name shows where the deck is in its bar and its phrase, read off the track's beat grid at the playhead — so it moves with the waveform, not with the network:

- **Four beat boxes** light in turn, the downbeat in pink, and **bar.beat** (`33.2`) counts from the track's first downbeat.
- **The phrase** — rekordbox's own phrase analysis, as the DJ's rekordbox made it: **Intro**, **Up**, **Down**, **Chorus**, **Verse**, **Bridge**, **Outro** (numbered as rekordbox numbers them), in its colour, with the bar of the phrase (`3/16`) and **→ CHORUS 1 IN 2.1** — the next phrase and how far off it is in bars.beats, lit amber in its last bar. **FILL** shows while a phrase's fill-in plays. The phrases are also on the waveform: a coloured strip and the phrase's name along the top of the scrolling view, and a strip under the whole-track overview.
- A track analysed without phrases counts **16-bar phrases** from its first downbeat instead (`PHRASE 3`, grey).

**Album art** [0.37.0] — the cover rekordbox keeps with the track — shows beside its title. **LAYOUT › LIST / GRID** [0.37.0] stacks the decks one under another or puts them side by side, two (or more) a row, to see four players at once; this computer remembers it. **⤓ SAVE** [0.37.0] copies the deck's track off the player — see [DECK HISTORY](#deck-history--every-track-the-dj-played-0370).

**ADOPT n CUES** [0.40.0] brings the deck's rekordbox cues into the set-list song it plays — see [Cues](#9-cues). n is what the player sent. A player that sends no cue list (TRACK DETAILS off, a file rekordbox has not analysed) greys the button and says why; the deck's title and waveform never wait for its cues. A read that failed or got no answer in time is never taken for "no cues": the button and the LOG say so, and loading the track again reads it again. A cue list a player does not answer on three tracks in a row is no longer asked of it — the LOG says so once and get_decks shows it; it is asked again after a media change, or for a track loaded again. A list the player answers with "none" for one track (a file rekordbox has not analysed) is asked again for the next; DECK VIEWER, the LOG and get_decks (`cueRefused`) say which lists it answered "none" to. StruKture asks for cues only while it holds a player number with TRACK DETAILS on: a track whose cues were due while it only listened, or after a player took its number, says so on the button, in the LOG and in get_decks, and its cues are asked once StruKture holds a number again. A track loaded again to ask again keeps the list its first read got when that new read cannot run, and ADOPT takes that list. Older players share only hot cues A–C and memory points, without names or colours; the rekordbox XML has them all. The colours a player sends may need checking against its screen. The decks MIX hears have no rekordbox cues, and the deck of the song that is playing cannot adopt into it.

The waveform is the player's own — a CDJ-3000's 3-band waveform, an NXS2's colour one, or the blue mono one of older players — read once per track. It is drawn the way every waveform in the app is [0.35.4] — each column one colour, your Settings › LOOK › Waveform colour scheme's low, mid and high (Rekordbox Classic's under SECTIONS) blended by how much of each it holds (in Rekordbox Classic a kick is blue, mids amber, hats white), a translucent peak around a solid core. An NXS2's colours and an older player's blue are read as lows, mids and highs too, so every deck looks alike [0.68.0]. The beat grid is drawn as faint lines, and the waveform is scaled to the track's own loud parts so it fills its lane; the overview below boxes the stretch the scrolling view shows. When a player sends none, a deck playing a set-list song shows StruKture's own analysis of that song instead; the line under the deck says which. For a set-list song that line also reads **ESSENTIA** when ESSENTIA has analysed it — the deck's Essentia sources follow that analysis — or **NO ESSENTIA** when not, and they give what the player tells instead ([PLAYER FALLBACK](#essentia--essentias-audio-features-0350)) [0.35.1, 0.35.5]. Switch DECK SYNC on first (the panel has a button for it). The decks MIX hears show here too, as **MIX** and **MIX 2**, drawn from StruKture's analysis.

### DECK HISTORY — every track the DJ played [0.37.0]

**DECK HISTORY** (LIVE & PERFORMANCE › DECK HISTORY) keeps every track the DJ plays: with DECK SYNC on, a track heard on air (or, with no mixer to say, playing) for **12 seconds** is added — once per time it is loaded — with the deck, the time, its title, artist, album, key, BPM, length, how long it played and its album art. It works with the panel closed, and the history stays on this computer from one session to the next (`<home>\Deck History\history.json`), newest first, grouped by day.

- **Search** — every word you type must appear in the title, artist, album, genre, key or deck. **★ KEPT ONLY** shows the tracks you kept.
- **★** on a track **keeps** it: CLEAR and AUTO CLEAR leave it.
- **⤓ SAVE** copies the track's audio file off the DJ's **USB stick or SD card** — over the network, from the player it was loaded from — into **`<home>\Saved Tracks`**, named *Artist - Title*, with a progress bar and **STOP**. A saved track is kept, and **+ SET LIST** adds it to the open project's set list, analysed like any song you add, to program and tweak later. Only save tracks the DJ is happy for you to have. A track played from rekordbox on a laptop, or from a CD, is not shared by a player and cannot be saved; the player it came from has to be on the network.
- **EXPORT** saves the tracks shown (search and KEPT ONLY apply) as a CSV file: date, time, deck, artist, title, album, key, BPM, length, how long it played, kept, the saved file.
- **CLEAR** asks first, then clears every track but the kept ones — or **ALL**, the kept ones too. Saved files stay on disk. **✕** takes one track out.
- **AUTO CLEAR** — **NEVER**, **DAILY**, **WEEKLY** (the default) or **MONTHLY** — drops what was last heard longer ago than that, every time a track is added and when you change it; kept tracks stay. It is set for this computer.

### Audio-reactive from the decks — DECK· sources [0.34.2]

ROUTING sends while a deck plays, with StruKture's own transport stopped too [0.35.1] — before, with FOLLOW off, the DECK· routes only sent while something else (the song playing, a capture, LIVE ANALYSIS) kept ROUTING streaming. The decks' Essentia sources — **DECK·KEY**, **DECK·MOMENTARY**, **DECK·ONSET**, **DECK·BEAT PULSE**, **DECK·CENTROID** … — are in [ESSENTIA](#essentia--essentias-audio-features-0350); they work for any track the DJ loads, from ESSENTIA's analysis of a set-list song or, for anything else, from the player (PLAYER FALLBACK) [0.35.5].

The waveforms DECK VIEWER draws are also sources in **ROUTING**, so lights and visuals can react to whatever the DJ plays — with no audio cable, and for tracks that are not in the set list. Each value is read at the deck's playhead, at its pitch:

- **DECK·LOW, DECK·MID, DECK·HIGH** — the waveform's bass, mids and highs (0–1); **DECK·LEVEL** — its height. Before 0.35.4 a CDJ-3000's three bands were read in the wrong order, so DECK·LOW followed the hi-hats and DECK·HIGH the bass; routes made on them now follow the band their name says.
- **DECK·HIT** — a pulse on every hit, where the bass (or, without bands, the waveform) jumps; it fades in a quarter of a second.
- **DECK·BEAT, DECK·BAR** — 0 → 1 through each beat and each bar of the track's grid (rekordbox's, from the player).

**DECK·** is the deck DECK SYNC follows — FOLLOW's choice of ON AIR, MASTER, PLAYER or MIX, even while FOLLOW itself is off — so it moves to the next track as the DJ mixes over. In a blend it stays with the track that was playing until that deck stops or its fader closes, then moves to the incoming one [0.34.3]. Every deck on the network also has its own: **DECK 2·LOW**, **MIX·HIT** and so on, listed while that deck is there. A paused deck sends 0, and so does a deck a DJM reports off air (its fader down); BEAT and BAR keep their place.

What the values come from is what DECK VIEWER shows for that deck: a CDJ-3000's 3-band waveform; an NXS2's colour waveform (red the bass, green the mids, blue the highs, as rekordbox paints it); an older player's mono waveform (its level, and its whiteness as the highs); or, for a set-list song the player sends no waveform for and for the decks MIX hears from Serato, Traktor or turntables, StruKture's own analysis of the song. It is the track as it was analysed, not the sound in the room — the DJ's EQ, filters and effects do not change it; for that, route **RT·** sources from the mix instead.

**AHEAD** (DECK VIEWER's bar) reads the waveforms that many milliseconds ahead of the playheads — set it to a projector's or LED processor's delay so the picture lands with the sound. The waveforms are fetched as the decks load tracks, whether DECK VIEWER is open or not.

### DECK SYNC › MIX — follow Serato, Traktor and turntables by ear [0.33.0]

For decks that do not speak Pro DJ Link — a DJ with Serato or Traktor on their own laptop, turntables, anything — StruKture listens to the mix itself. Nothing is installed on the DJ's gear.

1. Feed the mixer's **booth** or **record** out into an audio input of this computer. In DECK SYNC › MIX pick that input under **CAPTURE** (the same input the REALTIME panel captures) and, if the interface carries other things too (a timecode line, a microphone), the pair under **INPUTS**.
2. Switch **LISTEN TO THE MIX** on. StruKture compares the last seconds of the mix with every analysed song in the set list, at every speed a DJ plays (±10 %), and the song it hears becomes a deck — **MIX** — with its playhead, speed and a **MATCH** (1 = the song itself). During a blend the incoming song shows as **MIX 2**. A song that is not analysed cannot be heard; the panel lists those.
3. With no Pro DJ Link player on the network, FOLLOW's **ON AIR** and **MASTER** follow MIX by themselves; **MIX** in the follow menu follows it always.

How it behaves (measured on test mixes; a real rig is the next check): a song is found a few seconds after it takes over the mix — about 5–9 s — placed to a few milliseconds, at the DJ's speed. Two songs are never guessed between — a song that is not in the set list leaves MIX empty rather than naming the nearest one. Silence (the deck stopped) pauses StruKture where the song stood; a song that stops matching is held, then let go. Stretches of identical bars cannot be told apart by ear, so a hot cue into the same material can take a while to place.

**MIX TEST** checks a set list before any mixer is plugged in: it makes a two-minute DJ mix of three of the set list's own songs — pitched up and down, blended with the bass cut, a hot cue, a hard cut — runs it through exactly what MIX does live and says how fast each song was found, how close the position and speed were, and whether any song was mistaken for another.

### Ableton Link [0.33.0]

For a band's Live Set itself — its tempo map, sections, cues and timecode for each song — see [Ableton Live Sets](#ableton-live-sets--a-songs-tempo-sections-cues-notes-and-automation-0530) [0.53.0]; Link is the live tempo and phase.

DECK SYNC › ABLETON LINK puts StruKture in the Ableton Link session on the network — Serato DJ Pro, Traktor, Ableton Live, Resolume, TouchDesigner and every other app with Link on. Enable it, then choose:

- **FOLLOW** — StruKture only listens: the session's tempo, its bar beat by beat, and how many apps are in it (“2 Links”). It never changes the session's tempo or beat. With MIX on, every tempo move the DJ software shares — Serato and Traktor share the master deck's tempo — reaches StruKture the moment the DJ touches the pitch, instead of seconds later when the sound has changed enough to measure.
- **LEAD** — StruKture's playing song is the session's clock: its tempo (the BPM / BEAT GRID at the playhead × the playback rate) and its bars, so beat 1 of the session is a downbeat of the song. For VJ, lighting and visual apps that follow Link — not with a DJ's software in the session, which sets its own tempo.
- **START/STOP** — share play and stop with the apps that sync it: in LEAD, StruKture's play and pause start and stop them.

The status line shows the session: how many other apps are in it, its tempo and, in LEAD, the last thing StruKture changed.

### STAGE DESIGN — program lights from your lanes, and play their DMX [0.68.0]

**+ PANEL › STAGE DESIGN** joins StruKture and **EZY Stage Design**, a lighting previz app on this computer that holds the rig: its fixtures, their patch and the groups you made of them. You program the groups here in KEYFRAMES; Stage Design turns that into light and DMX. Either app can then run the show:

| | Who sends the DMX | What has to run |
|---|---|---|
| **LIVE** | EZY Stage Design, once **Send** is pressed there | both, linked |
| **PLAY BAKE** | StruKture | StruKture alone |

**Link them:** open your project in EZY Stage Design, and press **StruKture** above the timeline of its Show tab. Import the set list there once, so that it knows your songs. The strip on top of this panel then says which project is open, whether it follows this playhead and whether it sends DMX.

**LANES** — a row a fixture group, a button a lane. **+** makes the lane, empty, in the KEYFRAMES group STAGE DESIGN; a button in the head makes it for every group that has none. **◇** is a lane without a key, which changes nothing yet; **◆** has keys. Making lanes is one undo step.

| Lane | What it does |
|---|---|
| **Colour** | The group's colour: a COLOR with its strip and picker. A (alpha) is how much of it lies over the colour the look has. |
| **Level** | Brightness: 0 dark, 1 as bright as the group's light has it. |
| **Look** | Which of the group's looks plays, phasers and drawn movement paths included: 0.07 is look 7, 0 is none. |
| **Speed** | How fast that look runs, in whole doublings: 0.5 as made, 1 four times, 0 a quarter. |
| **Size**, **Spread** | How far its movements go, and how far the fixtures are apart in them: 0.5 as made, 1 twice, 0 none. |
| **Side**, **Out** | Turns the whole group: 0.5 where it points by itself, 0 and 1 are 90° either way. |
| **Zoom** | Beam width, from the narrowest to the widest the fixture has. |

**▸ PARAMETERS** under a group opens everything else its fixtures can do, as their files say it: Pan, Tilt, Gobo 1, Prism 1, Focus 1, Shutter 1 and so on. **+** makes the lane (`Heads › Gobo 1`), 0 to 1 over all the parameter can do; the hover help says what the two ends are, such as −270° and 270°. The parameter you pressed last shows the values that have a name, a gobo's or a strobe's: press one to key it at the playhead, stepped.

**From Stage Design to here and back.** You need not start from empty lanes. In EZY Stage Design, **Send parameters…** in the song's settings puts the ones you tick here as lanes with keys, with the values its song has them at now: straight lines, eases and steps where the light has them, and few keys. Draw on them here, and Stage Design plays what you drew. Where the fixtures of a group do different things, each has its own lane: `Heads #3 › Pan` is the third from the audience's left, and it lies over a lane of the whole group. **Key in StruKture** in its Control tab sets what you hold there by hand as keys at this playhead. While a parameter has a lane with keys, the lane decides, not the clips over there; delete the lane to give it back. A lane that has keys is left alone unless you choose to write it anew, and each lane written is one undo step.

Press a look under its group to key it at the playhead, stepped, on the Look lane. Before its first key a lane already says what that key says, as every KEYFRAMES lane does: to have a look or a colour begin later in the song, key **0 none** (or A at 0) at the start as well. The names do the work (`Heads › Level`), so a lane you copy, or make by hand under such a name, works as well; MOODS shape these lanes like any other. They need no address and no route.

**BAKE** — in EZY Stage Design, open the song's settings and press **Bake for StruKture…**. It writes the song's DMX, 40 frames a second, into `Documents\StruKture\Stage Design`, and this panel finds it by the song's audio. **PLAY BAKE** then sends it whenever that song plays, whether the panel is open or not:

- It goes out with ROUTING's [Art-Net DMX](#art-net-dmx-and-fixture-duplication): the same host, port and **Universes**, at most 40 frames a second. The panel warns when a bake reaches past Universes, with a button that raises it. Where a DMX route has the same channel, the higher level counts.
- BLACKOUT and PANIC take it to 0, and a STANDBY holds it.
- Lamps keep the last levels they were sent. When a baked song is followed by one without a bake or by a filler, or you switch PLAY BAKE off, what was lit stays lit until something else sends to it. BLACKOUT and PANIC take it down then too.
- **Lasers, flames, sparks, CO₂, confetti and truss motors are at 0 in every bake.** StruKture has no switch that arms them.
- A bake keeps what the song and its lanes were. Bake again after a change; the old one plays on until the new one is there whole.
- With PLAY BAKE on, the panel names the songs of the set list that have no bake.
- The switch belongs to this computer, not to the project, and is off until you press it. For a BACKUP pair, copy the folder `Stage Design` to the second computer and switch PLAY BAKE on there as well; a STANDBY lets you press it.

| What you see | What to do |
|---|---|
| *EZY Stage Design is not open here, or was never linked* | Open it, and press **StruKture** in its Show tab. |
| *another song is open there* | Open the same song in its Show tab, or let it follow the set list. |
| *EZY Stage Design sends DMX as well* | Stop Send there, or switch PLAY BAKE off: two senders on one universe make lights flicker. |
| *The bakes reach U…* | Press **SEND U1–U…**, or raise Settings › OSC & NETWORK › ART-NET DMX OUT › Universes. |
| *its DMX file is not the one it was made with* | Bake the song again. |

### NOTCH BRIDGE — animate a Notch project from your lanes [0.34.0]

**NOTCH BRIDGE** (CONNECTIONS & OUTPUT › NOTCH BRIDGE) puts StruKture's KEYFRAMES lanes into a Notch project. You test them live in Notch Builder against the music, then bake them into the project as native Notch keyframes and render the result with the song's audio. There is nothing to install and no command line — the bridge ships with StruKture. **The project you choose is never written**: every step writes a copy beside it, and a copy that exists is replaced only after you answer **REPLACE**.

Before you start: open the song (its lanes, tempo map and length are what the bridge uses). The bridge runs with the stem engine's Python (**Settings › MODELS & PROJECT › INSTALL STEM ENGINE**); RENDER also needs Notch's render node, NotchRenderNodeCLI, which comes with a Notch licence that renders headless.

1. **Choose the project.** **CHOOSE…** picks the `.dfx`, then choose its **COMPOSITION**. The panel lists the composition's nodes and their one-number properties: the saved value, the range a lane maps onto (the property's exposed range, else 0–1), keys it already has, and modifiers linked into it. **RE-READ** after you save the project in Notch.
2. **Link properties — CREATE LANES.** Tick the properties to animate (the search box narrows the list) and press **CREATE LANES**. Each becomes a KEYFRAMES lane named `Node › Property [lo..hi]` — `Node › Group › Property [lo..hi]` when the node has two properties of that name — with one key on the property's saved value. A ticked property shows its range to edit first: the exposed Min / Max when the project publishes one, else 0–1, else (a value outside 0–1) from 0 to a round number about twice the saved value, so the lane can push it both ways. **The name is the link**: rename a lane to point it at another property, or change the range in brackets to change what 0 and 1 mean (`[16..6]` runs backwards). A ◆ in the list shows the lane that drives a property; lanes whose names point at nothing are listed under the table. One undo takes all the new lanes back.
3. **SAVE NOTCH ASSET…** saves `StruKture Link.js`. In Notch Builder, drag it into the composition's Nodegraph (it becomes a Javascript node), name the node **StruKture Link** and save the project. You do this once per project: the node fetches its live code from StruKture, so it never needs updating. RE-READ, and the composition row shows the link node.
4. **PREPARE** writes `<project>_WORK.dfx`: as long as the song, opaque, with no keys on the linked properties (Notch plays its own keys over a live value) and the link node's script refreshed. Open that copy in Notch Builder.
5. **TEST LIVE**: switch it on — before or after you press play — and play the song. Notch follows StruKture — play, pause, seek, loops and the tempo slider — and plays the lanes; an edit in KEYFRAMES shows in Notch within half a second, and so does a MOODS fader. While StruKture is paused, Notch holds at its playhead (the strip says *paused with StruKture*), also in a project you have just opened and not played yet; StruKture's play starts it. Switch TEST LIVE off and Notch plays on its own again, without the lanes. Once you have used the bridge, StruKture keeps the link's port open whenever it runs, so Notch finds it the moment you switch TEST LIVE on. The status strip shows what the node reports: the composition, how many lanes it applies, its frame rate, how far its playhead is from StruKture's, and nodes it cannot find. The link listens on this computer only (127.0.0.1, port 47910), so Notch Builder runs on the same machine.
6. **BAKE** writes `<project>_BAKED.dfx`: every linked lane as native Notch keyframes — each StruKture segment exactly, bends and eases included, with the moods that are up as StruKture plays them — the composition as long as the song and opaque, and the StruKture Link node switched off so the keys play. BAKE reads the file back and checks every frame; the report lists each lane with its keys and its worst difference. A modifier linked into a baked property can override the keys: the report names it, and **UNLINK DRIVERS** unlinks it in the copy. Set **FPS** to the composition's frame rate. **PRECISION** says how closely the keys follow a fast move: **STANDARD**, as every bake before 0.41.0, or **FINE** for dense lanes such as kicks and strobes — up to about twice the keys; the report shows the worst difference either way.
7. **RENDER** renders the baked copy with NotchRenderNodeCLI to `<project>_BAKED.mp4` (or the file the **CODEC** makes): an opacity probe first, then the video at **SIZE** and FPS from **FROM** to **TO** (empty = the song's end), then the song's audio from FROM — only the music side of a song that carries timecode on the other — then stills checked for black or frozen frames. While it renders, the bar shows the percentage of the range's frames done, the frame it is on, the time so far and about how long is left; the panel's header shows the percentage too, so a long render can be watched with the panel scrolled away. **CANCEL** stops the render node and **OPEN FOLDER** shows the file. **RENDER NODE** picks a NotchRenderNodeCLI.exe other than the newest Notch install.

**Frame rate.** StruKture's lanes are continuous; Notch shows them at its frame rate. A step or a cut that falls between two frames shows on the next frame — BAKE places it there for the FPS you set, so render at that same rate.

Every step leaves a LOG line under `notch` and its report in the panel. A model does the same with the `notch_` tools ([chapter 12](#12-models-over-mcp-0100)).

**If TEST LIVE says port 47910 is in use:** another Notch bridge is running on this computer — the Notch kit's `strukture_notch.py serve`, or a second StruKture with TEST LIVE on. Stop it (close that StruKture, or end that Python process) and switch TEST LIVE on again; the StruKture Link node only knows that port.

**If the strip says “waiting for Notch”:** the `_WORK` copy must be open in Notch Builder on this computer, with the link node in the composition you test and named **StruKture Link**. Notch's log shows the node's own lines, which start with “StruKture Link:”. A node listed as *missing* has another name in Notch than in the lane — rename one of them, then RE-READ.

#### OSC → NOTCH: a Notch project with a receiver for every OSC message

You build your own scene in Notch and want StruKture's OSC in it. **CREATE NOTCH PROJECT** [0.64.1], at the top of the NOTCH BRIDGE panel, makes the Notch project with that part done: one receiver — an **OSC Modifier** node — for every OSC message of the whole show, named, with its address and range, on the port StruKture sends to. It is apart from the numbered steps above: it needs no stem engine and no song open, only a saved project.

1. Look at the line beside the button: how many messages there are, where they go and the port, how many routes will be copied, and how many KEYFRAMES lanes go too (**also send 12 lanes**). If it names an address instead of **this computer** and Notch runs beside StruKture, press **THIS COMPUTER** — the Notch destination of a new show points at another computer's address. Then press **CREATE NOTCH PROJECT**.
   - **Every OSC route that is on goes to Notch too.** A route aimed at another app gets a copy aimed at Notch, with the same source, song, RESPONSE and GATE. The copies are ordinary routes of their own in [ROUTING](#10-outputs-routing-osc-midi-transport-timecode): a RESPONSE you change later on the first route stays as it was on the copy, until you change it there too. Switch a copy **off** to leave its message out: the next export marks it as not sent and does not copy the route again. Take the copy out of ROUTING with its **✕**, and it stays out too: the line then says how many are **left out**. To bring one back, make a route for it to Notch in ROUTING.
   - **KEYFRAMES lanes without a route go to Notch too.** While **also send … lanes** is ticked — it is, until you switch it off — each lane that has keys and that no OSC route reads, in every song of the set list, gets a route of its own to Notch. You find them in ROUTING under their song: `KEY·<lane>`, FLOAT, with an address made from the song's and the lane's names. Switch one off, or take it out, and it stays out, as with a copy. A lane that has an OSC route already, on or off, gets no second one; a lane without keys is left until it has one. Switch **also send … lanes** off to send only what ROUTING has: the routes made before stay there until you take them out. The show keeps the switch.
   - **INT routes go to Notch as FLOAT.** A Notch receiver reads an INT as 0, whatever was sent. The copy of an INT route is a FLOAT route with the RESPONSE **INT 0 / 1**, which sends the same 0 or 1; one with a RESPONSE of its own keeps that, and its value is not rounded. An INT route that goes to Notch already is changed in the same way, and the report says how many were.
   - The **Notch** destination in Settings › OSC & NETWORK is switched on, or added at `127.0.0.1:9001`. When another destination is on, Notch goes below it in the list: routes without a destination of their own, and the REALTIME lanes, go to the first one that is on, and stay where they went.
   - A folder **Notch OSC** appears beside your project file, with `<show> OSC.dfx`, `StruKture OSC list.csv` and `StruKture OSC.js`. Keep the three together.
2. Open the `.dfx` in Notch Builder and stay in Notch until the meters are all there: its script makes the receivers — a small show's in a second or two, a few hundred in about a minute. Behind another window Notch stops its scripts, and this one goes on where it was when you come back to Notch. The receivers are laid out in the nodegraph in columns — the every-song messages first, then each song — and a **meter** for each 0–1 message: its name and a bar. **Save the project once.**
3. Press play in Notch and in StruKture. The bars move with the show; Notch's OSC works only while its composition plays, and this one loops every ten minutes.
4. Connect a receiver's output to whatever it should drive. When you no longer need the meters, switch off or delete the Null **STRUKTURE METERS**: they stay gone.

**After your routes change**, press the button again — it now says **UPDATE NOTCH PROJECT**. Your `.dfx` is never written again; only the list beside it is. Open in Notch, the project follows within a few seconds of Notch being the window in front; closed, it catches up when you open it. A new message gets a receiver, and so does a lane you add in KEYFRAMES. A message whose name, address or range changed is changed on the receiver it has, so what you connected stays connected. Rename a lane in KEYFRAMES, or change the range in its name, and its receiver follows in the same way; the address stays the one in ROUTING. One the show no longer sends — its route is off or gone, or its lane is deleted — is marked **(not sent)** and stays. A receiver you deleted stays deleted, and a name or a scale you changed in Notch stays yours. An OSC Modifier of your own at one of these addresses is taken for that message's receiver; those at other addresses are left alone. Save the project in Notch afterwards. The number at the end of the script node's name says which list it has applied: leave it there.

**In a Notch project of your own:** drag `StruKture OSC list.csv` into Resources, drag `StruKture OSC.js` into the Nodegraph, and in the project's OSC settings switch OSC on with the same Receiver Port. It makes the receivers without the meters. Or save your project into the Notch OSC folder: StruKture takes a `.dfx` it finds there as yours.

**If you move or rename the show's folder:** the Notch project still looks for the list in the old place. Press the button once, then delete the old list from the project's Resources, drag in the one from the new folder, and copy the `OSC_LIST_FILE` line at the top of the new folder's `StruKture OSC.js` over the one in Notch's script editor. Two shows saved in one folder share one Notch project: give each show a folder of its own.

**Ranges.** A receiver gives 0–1, as StruKture sends it. A KEYFRAMES lane with a range in its name, `Zoom [2..8]` or `Lens › Zoom [2..8]`, gives 2–8.

**What gets no receiver:** MIDI and DMX routes, songs that are not in the set list, and the transport commands (Settings › TRANSPORT › Notch), which Notch obeys itself. The REALTIME lanes get one each when Settings › OSC & NETWORK sends them to Notch. An address with letters outside plain English is left out and named in the report — Notch does not read it back as it was written.

**Notch on another computer:** set the Notch destination's host to that computer and copy the whole Notch OSC folder there. A project there cannot see the list change on this computer: after an update, copy the new list over, delete the old one from the project's Resources and drag the new one in.

**If the bars do not move:** Notch's composition must be playing; the Notch destination must be on, at the port in Notch's OSC settings; and only one program on a computer can listen on a port — close a second Notch, or give one of them another. Notch's Log shows the script's own lines, which start with “StruKture OSC:” — one says how many receivers were made once they all are.

### UNREAL BRIDGE — Unreal Engine follows your lanes over the network [0.41.0]

**UNREAL BRIDGE** (CONNECTIONS & OUTPUT › UNREAL BRIDGE) lets **StruKture Link**, the StruKture plugin for Unreal Engine 5, follow StruKture from the same computer or from another one on the show network. With **TEST LIVE** on, Unreal's actors move with the music and with every lane edit; **BAKE** writes the lanes into a Level Sequence, checked at every frame. The panel shows what Unreal reports: the computer and level it has open, what each lane drives, the lanes whose actor it cannot find, and its bake report with its notes. The moods that are up are part of what Unreal plays and bakes, as StruKture plays them. StruKture never saves your level: TEST LIVE never marks it as changed and nothing it moves is saved — switch it off and the actors go back; if the link drops, Unreal holds the last pose until the link is back or you press **Release control** in StruKture Link — and BAKE writes a new Level Sequence.

#### Install StruKture Link in Unreal

**StruKture Link** is the plugin that does Unreal's side of the bridge: while StruKture plays, it plays your KEYFRAMES lanes on the actors of the level open in the editor (TEST LIVE), and it bakes them into a Level Sequence as exact Sequencer keys (BAKE). StruKture carries it [0.41.1] — StruKture Link 0.2.0, with its prebuilt editor DLL, its source, its docs and its automated tests. A baked Level Sequence is a plain engine asset: games and renders play it without the plugin.

**What you need:**

- Unreal Engine **5.8.3** from the Epic Games Launcher — Windows 64-bit, the editor only.
- StruKture 0.41.0 or later, with **Settings › UNREAL BRIDGE**.
- Nothing else to switch on: the one plugin StruKture Link depends on, the engine's **Toolset Registry** (Experimental), Unreal switches on by itself, and the prebuilt DLL needs no C++ project.
- Optional: the engine's **Unreal MCP** plugin (Experimental, off by default), if Claude or another MCP client should drive StruKture Link — see **Over MCP** below.
- Only to rebuild it from source: Visual Studio 2022 or its Build Tools, with *Desktop development with C++* (MSVC v143 and a Windows 10/11 SDK).

**Where it is:** `Helpers\unreal\StruKtureLink` in StruKture's install folder — **Settings › UNREAL BRIDGE › 📁 REVEAL TEST KIT** opens `Helpers\unreal`. Beside it, `INSTALL.md` is the plugin's own install guide and `RELEASE_NOTES.md` says what changed since the StruKture Link before it; `StruKtureLink\README.md` has its settings, its tab's rows and its MCP tools. They are StruKture Link 0.2.0's corrected docs [0.41.3]. Where they and this guide differ, follow this guide — it was checked against StruKture Link 0.2.0's source and in Unreal 5.8.3 (the labels of StruKture Link's own tab against its source only). One difference is left: they say a typed address always works, but through a router or VPN StruKture lets the Unreal computer in only with **Allow routed computers** ticked. For Unreal on another computer, copy the `StruKtureLink` folder to that computer first.

**Install it in your project:**

1. Close Unreal.
2. Copy the `StruKtureLink` folder into your project's `Plugins` folder — create `Plugins` if it does not exist. You should end up with `<YourProject>\Plugins\StruKtureLink\StruKtureLink.uplugin`.
3. Open the project. On a stock 5.8.3 nothing builds and nothing asks: the prebuilt DLL loads. If Unreal says the StruKtureLink module is **missing or built with a different engine version** (**Missing … Modules**), your 5.8 build differs from 5.8.3: close Unreal and rebuild it (below). Unreal's own rebuild (**Yes**) needs Visual Studio and is not tested for a Blueprint-only project.
4. **Edit › Plugins**, search *StruKture Link*: it is listed under **Project › Animation**, with **Beta** and **Version 0.2.0**, already ticked — no restart needed.
5. Check that it loaded — three signs:
   - **Tools › StruKture Link** opens its tab (in the **Tools** menu's TOOLS section, not under Window).
   - The level editor toolbar has the **StruKture TEST LIVE** toggle: a link icon to the right of the Play controls, with no name beside it, lit while it is checked.
   - The Output Log shows `LogStruKtureLink: StruKture Link subsystem initialized.`

**For every project:** copy the folder to `C:\Program Files\Epic Games\UE_5.8\Engine\Plugins\Marketplace\StruKtureLink` instead (this needs admin rights; create `Marketplace` if it is missing). It starts off in each project: in **Edit › Plugins**, tick **StruKture Link** under **Built-In › Animation**, answer **Yes** to Unreal's beta question and press **Restart Now**. This way is untested. A project install is simpler to update and wins when both exist. And by Unreal's source (not seen on screen), an engine copy on another 5.8 build gets no rebuild offer: Unreal says *Engine modules cannot be compiled at runtime* and closes — use a project install then.

**Update it:** each StruKture carries the StruKture Link it was tested with. Close Unreal (its DLL is locked while the editor runs), replace the `StruKtureLink` folder in `Plugins` with the one in the newer StruKture's `Helpers\unreal`, and open the project. A token StruKture Link 0.1.0 kept in the project moves to `Bridge.ini` by itself (below). If you had rebuilt the plugin for your own 5.8 build, the folder brings the prebuilt DLL back: run the rebuild script again.

**Rebuild it** — only when Unreal says the module was built for a different engine version:

1. Close Unreal.
2. In PowerShell, run:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "<YourProject>\Plugins\StruKtureLink\Tools\build.ps1"
   ```

   It builds against a small scratch host project in `%LOCALAPPDATA%\StruKtureLink\BuildHost`, so your project can stay Blueprint-only, with the Visual Studio 2022 toolchain. If Unreal is not in `C:\Program Files\Epic Games\UE_5.8`, add `-EngineDir "<UE_5.8>\Engine"`. It writes `Binaries\Win64\UnrealEditor-StruKtureLink.dll`.

   Other plugins in the same `Plugins` folder are switched off in that host project, so one your project has disabled — one that needs a plugin you do not have, say — does not stop the build. A plugin whose `Build.cs` itself does not compile on 5.8 still does: move it out of `Plugins` while you build.
3. Open the project again.

In a C++ project Unreal builds the plugin with the project: build from Visual Studio or Rider, or accept Unreal's rebuild prompt.

**Connect it** with the [setup steps](#set-up-the-bridge-with-unreal-on-another-computer): on another computer you paste the bridge token once (step 4); on StruKture's own computer there is nothing to paste.

**StruKture Link's tab:** **Tools › StruKture Link** opens it, and its **UNREAL BRIDGE** section shows the link:

| Row | What it says |
|---|---|
| the dot and state | grey: not connected; yellow: looking, connecting, pairing or holding; green: paired — `primary` drives StruKture's panel, `watching` is read-only and names the Unreal that drives it when it knows it; red: refused |
| the banner | **StruKture link lost — holding**: the link dropped, and the level keeps its last pose while the plugin reconnects (after 2, 4 and 8 seconds, then every 10). A refusal shows StruKture's own message as it is — a wrong token stops retrying until the token changes. Otherwise it says why nothing is applied right now (TEST LIVE off in StruKture, Follow off, lanes out of step, no clock yet) or why nothing connects |
| **Source** | `UNREAL BRIDGE` while paired, else `MCP gateway` (StruKture's MCP server on this computer), else none |
| **Address**, **Connect**, **Take over**, **Disconnect** | where StruKture is — `auto`, or its `host:port`; **Take over** connects asking to drive StruKture's panel (the other Unreal becomes a watcher; it asks first); **Disconnect** leaves and puts back every value |
| **Token** | `••••` and its last four characters, where it came from and its tokenId; **Paste**, **Edit**, **Clear** |
| **StruKture computers heard** | every StruKture beacon — host, project, version, address, and whether it matches your token; **Pick** |
| **CLOCK** | the clock offset and round trip — under 5 ms wired; nothing is applied before the first sample |
| **LIVE**, **Follow**, **Release control** | StruKture's TEST LIVE and why it changed (operator, startup, bridge); the plugin's **Follow** (off holds the pose); **Release control** puts back every value and turns Follow off |
| **Applied** | the lanes applied of those held, StruKture lanes whose actor is not in this level, problems, the feed's health |
| **Lanes** | the lanes version Unreal holds against the one StruKture plays — out of step (after a song change) it holds until the new lanes arrive |
| **Song** | StruKture's song and playhead |
| **Working** / **Last BAKE** | the request being worked on, else the last BAKE: asset, revision, frames, self-check |

Below it, the tab's own **TEST LIVE**, **Create lanes** and **Bake** work over StruKture's MCP server on the same computer, for when the bridge is not paired; while it is paired, TEST LIVE, CREATE LANES and BAKE come from StruKture's UNREAL BRIDGE panel. StruKture Link's settings are in **Edit › Project Settings › Plugins › StruKture Link** (not in Editor Preferences): **Use Bridge**, **Connect automatically when StruKture is found**, **Bridge Host**, **Bridge Port** and **Follow** are the bridge's; the **Live** and **Bake** groups are for the plugin's own TEST LIVE and Bake only.

Good to know:

- **Sequencer:** while a Level Sequence is open in Sequencer, the plugin applies nothing, even if you turn **Follow** on, because Sequencer holds the actors at its animated values and would fight it: StruKture Link puts back every value it touched, Follow turns off until Sequencer closes, and the tab says so. Close Sequencer and it follows again. Until then StruKture's **RE-READ** is refused and the plugin's own TEST LIVE (**Apply values**) does not start. Unreal can reopen the assets that were open when it closed — by default it asks first — so this can also happen right after a restart.
- **Mobility:** an actor set to **Static** changes in the editor, but not in a game or a render; a **Stationary** one keeps its place there — its light's intensity and colour still animate, its attenuation radius and cone angles do not. Set them to **Movable**; RE-READ and the bake notes say which properties it concerns.
- **Saving:** TEST LIVE never marks the level as changed, and nothing it does is saved.
- **The token** is kept per user on this computer in `%LOCALAPPDATA%\StruKtureLink\Bridge.ini` — outside every project and shared by all of them, so a copied project never carries it — until you press **Clear**. It is never shown, logged or sent: the tab shows only its last 4 characters. The file holds it in plain text.
- **Over MCP:** the engine's **Unreal MCP** plugin runs the editor's MCP server, `unreal-mcp` at `http://127.0.0.1:8000/mcp`. In **Edit › Plugins** it is under **Built-In › Other**, Experimental and off: tick it, answer Unreal's question and restart. Start the server with the console command `ModelContextProtocol.StartServer` (or with its **Auto Start Server** setting — the name Unreal generates for it, not checked on screen); `ModelContextProtocol.GenerateClientConfig ClaudeCode` writes the project's `.mcp.json` for Claude Code. Claude or another MCP client then runs the whole flow with the plugin's toolset **`StruKtureLink.StruKtureLinkToolset`**. A tool that writes to StruKture or overwrites an asset tells the model to ask you first, and no tool takes or returns the bridge token.
- **Tests (optional):** in the editor, **Tools › Session Frontend › Automation**, filter `StruKtureLink` and run them all (147 tests). Headless, in PowerShell: `& "C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "<YourProject>.uproject" -ExecCmds="Automation RunTests StruKtureLink;Quit" -unattended -nullrhi -nosplash`. An unattended editor never pairs with StruKture's UNREAL BRIDGE on its own, so the tests never take StruKture's panel or apply anything to your show. With StruKture on the same computer and its **MCP server** on (Settings › MCP), the test editor does read it over the MCP gateway — its first look at the project, and the `StruKtureLink.Gateway.Live` test's `ping` and `get_project` — read-only, but the calls show in StruKture's LOG. Close StruKture, or switch its MCP server off, while the tests run during a show.
- **If Unreal crashes,** send the newest folder in `<YourProject>\Saved\Crashes\UECC-Windows-…`. A known issue: Unreal 5.8.3 can crash in its own D3D12 renderer while it computes virtual shadow maps — an access violation under `FVirtualShadowMapArray::BeginMarkPages` — also with TEST LIVE off; StruKture Link is not in the crash. What helps is in [If Unreal does not connect](#if-unreal-does-not-connect).

#### Set up the bridge with Unreal on another computer

Before you start: both computers on the same show network (a wired switch is best, with fixed addresses), StruKture Link installed in the Unreal project ([Install StruKture Link in Unreal](#install-strukture-link-in-unreal)), and the song open in StruKture.

1. **Pick the network.** **Settings › UNREAL BRIDGE › Network**: the show network's adapter — its address is the one the Unreal computer reaches. StruKture suggests a wired adapter with no gateway (a closed show network) the first time you open the tab; the LOG says which. A computer whose wired adapter has a gateway (the house router, as most do) has no such adapter: the tab then starts on **THIS COMPUTER ONLY** — nothing opens on any network — and you pick the adapter for Unreal on another computer. **ALL ADAPTERS** listens on every network of this computer, Wi-Fi and VPNs included — fine on a closed show network, not on a venue's public Wi-Fi. **THIS COMPUTER ONLY** is for Unreal on this computer. **Port** is 47930 unless another program has it; StruKture Link needs the same port. **Beacon** (on) says on UDP 47939 that StruKture is here — once a second, every 10 seconds while an Unreal drives the panel — so StruKture Link lists this computer by name; it never carries the token. It goes out on the chosen adapter's network; under **ALL ADAPTERS** only on the wired adapters with no gateway (never Wi-Fi, a VPN or an adapter with a router), and always to this computer itself — on any other network, type the address in StruKture Link.
2. **Switch it on.** **Unreal bridge** on. It stays off until you switch it on, and then it starts with StruKture. The LOG says `UNREAL BRIDGE on — listening on …`.
3. **Let it through the firewall.**
   - **Windows:** an install for all users already lets StruKture through. Otherwise, the first time the bridge listens, Windows Defender Firewall asks whether StruKture may communicate on these networks: tick **Private** — and **Public** too when the show network is listed as an unidentified, public network, as a switch with no internet often is — then **Allow access**. The LOG warns when the chosen adapter is on a Public network. Missed it? **Windows Security › Firewall & network protection › Allow an app through firewall › StruKture**. On the Unreal computer, allow **Unreal Editor** the same way — for UDP 47939 — or StruKture Link's **StruKture computers heard** stays empty (the beacon is incoming there); connecting to a typed address needs nothing there.
   - **Mac:** the Mac version of the UNREAL BRIDGE is on hold — for now the bridge runs in StruKture on Windows.
4. **Pair.** Copy the **Bridge token** (COPY in Settings › UNREAL BRIDGE, or **COPY TOKEN** in the panel; **👁 SHOW TOKEN** shows it for 10 seconds if you must type it). On the Unreal computer open **Tools › StruKture Link** and, in its **UNREAL BRIDGE** section, under **Token** press **Paste**, then Ctrl+V and Enter. Set **Address**: `auto` finds this computer by its beacon — on its own after 11 seconds of listening, with the token set (Unreal Editor let through Windows Firewall for UDP 47939 — step 3) — or type `host:47930` — this computer's address and port as **Reach it at** shows them — which needs no beacon (through a router or VPN, outside the show network, StruKture lets it in only with **Allow routed computers** ticked in Settings › UNREAL BRIDGE). Then press **Connect** — or **Pick** next to this computer under **StruKture computers heard** (the one that matches your token), which fills the address and connects. The dot turns green and the LOG says `UNREAL BRIDGE — … paired …`. You do this once per Unreal computer: StruKture keeps its token across launches, and StruKture Link keeps it in `%LOCALAPPDATA%\StruKtureLink\Bridge.ini` and connects by itself when the editor starts. **↻ NEW TOKEN** makes another and disconnects every Unreal until it gets the new one; **Set token** puts back a token StruKture Link already holds (after reinstalling StruKture). The token itself never crosses the network — StruKture Link proves it holds it — but **the show network carries the lanes, the playhead and the song's audio in clear text**, as it does OSC and Art-Net. Keep the show network to the show, and make a NEW TOKEN after a guest computer was on it.
5. **Check the clock.** The connection row shows **CLOCK** — how well the bridge maps the Unreal computer's clock onto this one's: **RTT**, the best round trip of the last 8 s (the mapping is within half of it), and **drift**, how far the mapping moved in the last minute (`drift measuring` for its first seconds). RTT should stay under 5 ms on a wired network; above 20 ms (red) — Wi-Fi, a busy network — the sync wobbles. A drift of a few ms a minute between two computers is normal: Unreal measures again every second. The raw offset between the two clocks says nothing about sync (Unreal's clock starts at 2²⁴ s), so the panel never shows it; `unreal_status` keeps it for diagnosis.
6. **TEST LIVE.** Switch it on and play. Unreal follows play, pause, seek, loops and the tempo slider; a KEYFRAMES or MOODS change shows in Unreal at once. The line under it shows what Unreal reports once a second: lanes applied, lanes it cannot find, its frame rate, **FEED** (how steadily the playhead reaches it) and **APPLIED** (how far what it drew was from what StruKture's speakers played — under one frame is in sync). After a play, a seek, a loop wrap or a song change APPLIED reads — for up to about 1.5 seconds: Unreal reports once a second, and a report that comes within half a second of the jump is not judged, so the first one that counts can come a second after that. That is not a fault. When Unreal follows but has applied none of the lanes for over 3 seconds, the line turns red and says why as far as StruKture can tell — no song open, the playing song's lanes not with it (over 4 MB), or StruKture Link holding its pose — and the LOG says so once; a test client is named *TEST CLIENT — moves nothing*. Switch it off and Unreal lets go and puts the actors back as they were. If StruKture closes or stops unexpectedly, Unreal holds its last pose instead of snapping back; **TEST LIVE AGAIN** in the panel resumes.
7. **BAKE** when it looks right — see below.

**On the same computer:** switch **Unreal bridge** on — any **Network** serves an Unreal on this computer, and **THIS COMPUTER ONLY** keeps every other computer out — then open Unreal. StruKture Link finds StruKture by itself through StruKture's `unreal-bridge.json`, which also gives it the token while the bridge is on, and pairs in a few milliseconds — there is nothing to paste. The LOG says `UNREAL BRIDGE — 127.0.0.1 paired and drives the panel: …`. That is **Address** `auto`; typing `127.0.0.1:47930` and **Connect** works too. A token pasted into StruKture Link earlier wins over the one StruKture gives it: if StruKture Link says *no StruKture with this bridge token answered*, press **Clear** under **Token**.

**More than one Unreal:** the first to pair (or the one set to drive) drives the panel: it alone reports its level and bakes. Up to eight more can pair with the same token and watch — an nDisplay node, a second editor — following the playhead and the lanes. A later Unreal set to take over takes the panel, and so does StruKture Link's **Take over** on one that watches (it asks first) — a StruKture Link that connects by itself never takes it; the one that drove watches from then on (the LOG says who took over from whom). With eight watching already, a takeover is refused: the Unreal it would push aside has no room to watch. For an nDisplay wall, let the primary node connect and pass the lanes on through nDisplay itself.

#### Check the Unreal computer before the plugin

StruKture's install folder carries the Unreal kit in `Helpers\unreal` (**📁 REVEAL TEST KIT** in Settings › UNREAL BRIDGE opens it): the **StruKtureLink** plugin folder and its **INSTALL.md** and **RELEASE_NOTES.md** [0.41.1] — see [Install StruKture Link in Unreal](#install-strukture-link-in-unreal) — and the test kit: **UNREAL_BRIDGE_PROTOCOL.md** (everything StruKture Link needs), **unreal_bridge_fake.py** (a pretend Unreal) and **eval3_conformance.json** (StruKture's own answers for the plugin's evaluator test). Copy the folder to the Unreal computer. With Python 3.8 or later there and the bridge on in StruKture, set the token once in the environment (`$env:STRUKTURE_BRIDGE_TOKEN = '<the token>'` in PowerShell — or let the script ask for it), then run `python unreal_bridge_fake.py --discover` and `python unreal_bridge_fake.py --primary --seconds 30 --check --audio`. Its second line says where the token came from: on a computer where StruKture itself runs, the script takes that StruKture's token only when it is aimed at this computer (`--host 127.0.0.1`, or no `--host` while this computer's bridge is on). It finds StruKture by its beacon, listening 11 seconds (or give `--host <address>`) — two StruKture computers with your token, or one heard at two network addresses, and it asks for `--host`; one heard on this computer it reaches at 127.0.0.1. On StruKture's own computer it needs no beacon: when this computer's bridge runs with your token it connects to 127.0.0.1 at once, as StruKture's discovery file says (while StruKture Link listens for the beacon there, Windows hands it to StruKture Link alone; paired with this computer's StruKture, StruKture Link stops listening). Then it pairs, syncs the clock, follows play, pause and seeks, reads the lanes and the moods, answers RE-READ and BAKE with a fake level, downloads the song's audio while StruKture is stopped, and ends with `CHECKS — all passed` or the one that failed. The panel shows it as a **TEST CLIENT**: its answers are never stamped and SHOW CHECK ignores what it reports — with TEST LIVE on, the TEST LIVE line names it and SHOW CHECK notes at once that it moves nothing. Windows asks once whether Python may receive on the network (allow it; it only needs that for the beacon).

#### CREATE LANES from Unreal's level

**RE-READ** asks Unreal for the actors of its open level and their keyable number properties: the current value, the range a lane maps onto (Unreal's slider range, else StruKture Link's suggestion, else 0–1, else around the current value), whole numbers, and **STATIC** on a Static actor's properties and **STATIONARY** on a Stationary actor's Location, Rotation and Scale — they change in the editor but not in a game or a render (set it to Movable); what else StruKture Link says about a property comes as its **NOTE**. Tick properties, adjust the ranges, and press **CREATE LANES**: each becomes a KEYFRAMES lane named `Actor › Property [lo..hi]` — `Actor › Component › Property [lo..hi]` when the actor has two properties of that name — with one key on the property's current value. **The name is the link**, as in NOTCH BRIDGE: rename a lane to point it at another actor, or change the range in brackets. One undo takes all the new lanes back. An actor whose Outliner label holds `›`, `>`, `::` or `/`, or blanks at its ends, cannot be named in a lane: rename it in Unreal. **BINDINGS** lists every lane Unreal binds: its target, its range and where the range comes from, **OK** / **NO ACTOR** / **PROBLEM** / **NO KEYS** / **NOT BOUND**, the value StruKture plays now and the value Unreal applied with its age. RE-READ, BAKE and OPEN IN UNREAL wait while TEST LIVE plays: they stall Unreal's editor for a moment. RE-READ also needs Sequencer closed: while a Level Sequence is open in Sequencer on the Unreal computer, StruKture Link refuses it rather than list Sequencer's animated values as the level's own — close Sequencer, then RE-READ.

#### BAKE a Level Sequence

Set **ASSET** (the sequence's name; StruKture Link saves it as `/Game/StruKture/<name>` and does not open it — the **Bake** settings in its Project Settings do not change that), **FPS** (**PROJECT** is TIMECODE's rate), **START** (**SONG** starts the sequence at 00:00:00:00; **TIMECODE** at the song's TC OFFSET, so it lines up with StruKture's TIMECODE OUT when Unreal chases it) and **INCLUDE AUDIO**, then press **BAKE**. Unreal needs a level open and must not be playing in the editor (PIE): it refuses a BAKE then, and a PIE started during a bake makes it wait. Unreal writes every lane it binds as keys — each StruKture segment exactly, the moods that are up included — and checks every frame. If a sequence of that name exists, the panel says what it holds (which song, from which project, when it was baked, and whether it was edited in Sequencer since) and asks **REPLACE** or **KEEP IT**; StruKture Link keeps the replaced one as `<name>_prev`. It replaces an older `<name>_prev` only when that is its own kept copy — any other asset of that name refuses the bake (*… rename or move it*). The question is about that song's sequence: open another song and it is dropped (the LOG says so) — BAKE again to be asked again. **CANCEL** stops a running bake; Unreal keeps nothing half-written, and BAKE is free again as soon as Unreal answers. The report lists each lane with its keys and its worst difference, the self-check, whether the moods went in, how far the result is from what StruKture plays (where a mood clamps inside a segment the baked keys are straight steps of a sixteenth of a beat, and the report says how far that is), and **Unreal's notes** — for example a light that must be set to Movable before it can animate. **OPEN IN UNREAL** opens the sequence in Sequencer — and while it is open there, StruKture Link applies nothing: it puts back every value it touched and turns Follow off until Sequencer closes (see **Sequencer** under [Install StruKture Link in Unreal](#install-strukture-link-in-unreal)). Close Sequencer and TEST LIVE moves the actors again. When you change the baked lanes or TIMECODE's frame rate afterwards, the BAKE row says *BAKE again*, and so does SHOW CHECK; a MOODS fader ridden live does not count. A song not opened since the show was opened is judged by its lanes alone until you open it (its tempo is read then).

**INCLUDE AUDIO** sends the song's audio file to the Unreal computer once (Unreal imports it as `/Game/StruKture/Audio/<Song>_Audio` — as `<Song>_<crc>_Audio` when that name already holds a different file's sound, so older bakes keep theirs; it imports WAV, AIFF, FLAC or MP3 — another format bakes without audio, and the report says so), and only while the show is stopped — never while the transport plays, ROUTING streams or a timecode output sends a running clock (a stopped frame held under HOLD does not count) — so it never competes with the show on the network. When Unreal asks during the show, the LOG says what is sending it (for example `Art-Net timecode out is sending`). A song that carries timecode on one side cannot include its audio (Unreal would play the timecode): bake without audio and import the music side in Unreal.

Every connection, pairing, refusal, bake and report is a LOG line under `unreal`. A model does the same with the `unreal_` tools ([chapter 12](#12-models-over-mcp-0100)).

#### If Unreal does not connect

| What you see | What to do |
|---|---|
| The dot stays amber, *waiting for Unreal* | Check the Unreal computer is on the same network and StruKture Link's **Address** is the address and port the panel shows. From that computer, `Test-NetConnection <address> -Port 47930` (PowerShell) must say it connects; if not, this computer's firewall blocks StruKture (step 3). |
| StruKture Link's **StruKture computers heard** is empty | StruKture Link listens for the beacon only with **Address** on `auto` and a token set — set both. Otherwise the beacon is off; or the bridge is on **ALL ADAPTERS** and the show network's adapter has a gateway or is Wi-Fi — the beacon goes only to wired adapters with no gateway, so pick that adapter under Network; or the Unreal computer's firewall blocks Unreal Editor's incoming UDP. While an Unreal drives the panel the beacon comes every 10 seconds: give the list that long. Or type the address instead. On StruKture's own computer, once paired, the list says *not listening while paired with this computer's StruKture* — that is as it should be. |
| *refused … wrong bridge token* in the LOG | Copy the token again from Settings › UNREAL BRIDGE and paste it in StruKture Link (**Token › Paste**, Ctrl+V, Enter) — after a wrong token it stops retrying until the token changes. After ↻ NEW TOKEN an Unreal on another computer needs the new one pasted; one on StruKture's own computer that reads the token from StruKture (**Token** says *from this computer's StruKture*) picks it up by itself. |
| StruKture Link says *no StruKture with this bridge token answered* | On StruKture's own computer, a token pasted into StruKture Link earlier wins over the one StruKture gives it: press **Clear** under **Token**. On another computer, paste the current token. |
| StruKture Link stays **Not connected** | Its banner says why: no bridge token (on another computer, paste it; on StruKture's own computer StruKture Link reads it from StruKture while the bridge is on — switch **Unreal bridge** on in StruKture); **Use Bridge** or **Connect automatically when StruKture is found** off in **Edit › Project Settings › Plugins › StruKture Link**; or you pressed **Disconnect**. **Connect** pairs, and switches **Use Bridge** back on. |
| *refused … not on … network* | The Unreal computer reaches StruKture through a router or VPN: connect it to the show network, or tick Allow routed computers. Taking the tick off again closes such an Unreal at once (*… Allow routed computers is off now — closed*). |
| *could not start — port 47930 …* | Another program — or a second StruKture with the bridge on — has the port. StruKture tries again every 5 seconds while the bridge is on (one LOG line counts the tries), so a StruKture that is still closing frees it; otherwise pick another port in Settings and in StruKture Link. |
| *the network adapter … is not up* | The adapter's address changed or its cable is out. Plug it in: StruKture tries again every 5 seconds while the bridge is on (one LOG line counts the tries), and **↻ REFRESH NETWORKS** in Settings › UNREAL BRIDGE tries at once. Fixed addresses avoid it. |
| Unreal paired, actors do not move | TEST LIVE must be on, and StruKture Link's **Follow** on in Unreal (**Release control** turns it off). A Level Sequence open in Sequencer stops it applying, even with Follow on — close Sequencer. Its banner says why nothing is applied right now. BINDINGS shows NO ACTOR for a lane whose actor is not in the level; the live line says when the editor stopped drawing, or when Unreal applies none of the lanes and why. |
| StruKture Link says **StruKture link lost — holding** | The link dropped: the level keeps its last pose while the plugin reconnects by itself (after 2, 4 and 8 seconds, then every 10). Check that StruKture runs with the bridge on and that the network between the two computers is up. |
| Actors move in the editor but not in a game or a render | An actor set to **Static** changes in the editor only, and a **Stationary** one keeps its place: set them to **Movable** (a Stationary light's intensity and colour do animate). |
| Unreal says the StruKtureLink module is missing or built with a different engine version | Your 5.8 build differs from the one StruKture Link was built for. Close Unreal and run the plugin's `Tools\build.ps1` — see [Install StruKture Link in Unreal](#install-strukture-link-in-unreal). |
| Unreal crashes in its renderer — an access violation under `FVirtualShadowMapArray::BeginMarkPages` | A known Unreal 5.8.3 crash in its own D3D12 renderer while it computes virtual shadow maps, also with TEST LIVE off; StruKture Link is not in the crash. Update the GPU driver. If it keeps happening, turn virtual shadow maps off: run `r.Shadow.Virtual.Enable 0` in Unreal's console, or in **Edit › Project Settings › Engine › Rendering › Direct Lighting** set **Shadow Map Method** to **Shadow Maps** (5.8 lists it under Direct Lighting, not Shadows). From StruKture Link 0.2.0 a paused show no longer keeps Unreal redrawing at full speed, which should also make the crash rarer. |
| Unreal crashes | Send the newest folder in `<YourProject>\Saved\Crashes\UECC-Windows-…`, with your StruKture version (**Help › About StruKture › COPY VERSION**). |
| APPLIED is a few frames off | Use a wired network; check RTT on the CLOCK cell. |

Plugin authors: the bridge's messages, pairing and clock sync are in `docs/UNREAL_BRIDGE_PROTOCOL.md` (also in `Helpers/unreal`).

### DISGUISE BRIDGE — disguise Designer follows your lanes and takes them as its own keys [0.50.0]

**DISGUISE BRIDGE** (CONNECTIONS & OUTPUT › DISGUISE BRIDGE) connects StruKture to disguise Designer, on this computer or on another one on the show network. **LIVE** plays your KEYFRAMES lanes on Designer's layer fields while StruKture plays, **FOLLOW** keeps Designer's transport with StruKture's, and **BAKE** writes the lanes into Designer as its own keyframes, on a copy of the song's track, so the show plays without StruKture. The **StruKture Link** plugin puts a StruKture window inside Designer. It was built and tested against Designer r32.4.22.

**What you need:**

- disguise Designer with your project open. Designer's web API is on by default (port 80). Designer Starter works too, with its own limits: a project saved in Starter can no longer be opened by a licensed Designer.
- The StruKture desktop app. Designer can be on the same computer or reachable on the show network.
- Nothing to install in Designer. StruKture loads a small helper into the open Designer when it connects (the Python module `strukture_link`). Designer forgets it when it restarts, and StruKture loads it again.

#### Run it — from your lanes to a baked Designer show

1. **In Designer**, open your project and get each song's track ready — see *Set up Designer first* below.
2. **In StruKture**, open the song, then **CONNECTIONS & OUTPUT › DISGUISE BRIDGE** and press **CONNECT** (`127.0.0.1` when Designer is on this computer).
3. Check **TRACK** shows the song's Designer track. Pick it when it was not found by name.
4. **LINK** your KEYFRAMES lanes to the layer fields — or name the lanes `Layer › field`, or let **CREATE LANES…** make them.
5. **Rehearse:** press **LIVE ON**, set **FOLLOW** to **API** and play the song in StruKture. Designer goes to the song's track, plays along, and the linked fields follow your lanes. Edit lanes as it plays; Designer follows the edits.
6. **Bake:** press **BAKE**. It takes a few seconds for long, dense lanes. The report says how many keys each field got and that Designer read them all back.
7. Press **LIVE OFF**. With **PLAY THE COPY** ticked, FOLLOW (API) now plays `<track> - StruKture`, which holds the baked keys — the show no longer needs StruKture's OSC.
8. **For the show**, set FOLLOW to **TIMECODE** and let Designer chase StruKture's TIMECODE OUT, or keep API. Save the project in Designer (**File › Save**, or its autosave).
9. **Optional:** **OPEN IN DESIGNER** puts the StruKture Link window inside Designer, with the song, the bindings and the LIVE / FOLLOW / BAKE buttons. With Designer on this computer, CONNECT has already installed the plugin (INSTALL ON CONNECT).

You do not need to restart Designer at any point: LIVE, FOLLOW and BAKE all act on the Designer that is open.

#### Set up Designer first

LIVE and BAKE drive layers that are already on the track; StruKture never adds tracks or layers. Before you connect, in Designer:

- **One track per song**, named like the song in StruKture — then StruKture finds it by itself. Any other name works too; pick it under TRACK.
- **The layer must run the whole song.** Designer plays a layer only between its start and end on the timeline: past the layer's end, its fields stop following LIVE and its baked keys are not played. Stretch the layer over the song's length.
- **The layer needs something to show.** A video layer with no video shows nothing, however its brightness moves. Give it a clip or a test pattern.
- **The track's BPM** is Designer's own (a new track starts at 60 BPM). Timing does not depend on it — see *The song's track and START AT* — but Designer's beats and bars match the music only when the track has the song's BPM. Set it before you BAKE; a BPM changed later needs a new BAKE.
- **Designer's web API** answers on port 80 unless your Designer was set up otherwise.

#### Connect

1. Open **DISGUISE BRIDGE**.
2. Type Designer's computer under **DESIGNER**: `127.0.0.1` for this computer, else its address on the show network. Leave the port at 80 unless your Designer was set up otherwise.
3. Press **CONNECT**. The strip shows Designer's version and licence, the open project and Designer's transport: its track, playing or stopped, and where. From now on StruKture checks in with Designer every 2 seconds (twice a second while the StruKture Link plugin is open), and it connects again by itself the next time StruKture starts. A STANDBY computer (BACKUP STRUKTURE) only reads Designer: LIVE, BAKE and the plugin's buttons are the LIVE computer's.

**REFRESH** reads Designer's tracks and the song's track again. Use it after you add a layer or a field in Designer. **DISCONNECT** stops talking to Designer.

#### The song's track and START AT

Each song plays on one Designer track. By default it is the track named like the song: letters and digits are compared, and a bake copy never counts. When no track has exactly the song's name, the one track whose name contains it (or is contained in it) is used. To use another track, pick it under **TRACK**.

**START AT** is the beat of the Designer track that the song's 0 s sits on (0 = the track's start). Keys and FOLLOW are placed from there, in the track's own BPM.

**The track's BPM and the song's.** The TRACK row shows the Designer track's BPM, and the StruKture Link plugin shows it too. That is Designer's own tempo for the track, not the song's.

- StruKture turns the song's seconds into the track's beats at that BPM. So keys, LIVE and FOLLOW land on time whatever the track's BPM is — a 128.6 BPM song plays correctly on a 60 BPM track.
- What the BPM changes is Designer's beat grid and bars. When the track's BPM is not the song's, the TRACK row and the plugin say so in yellow: *the song is 128.6 BPM …*. Give the track the song's BPM in Designer if you want its bars on the music, then BAKE again (the bake depends on the track's BPM, and the BAKE row says it is out of date).
- Changing a track's BPM in Designer moves everything on it that is placed in beats — check the layer ends afterwards.

A Designer track has one tempo. BAKE refuses a track whose tempo changes, and says so under TRACK.

#### Link lanes to fields

A lane drives one field of a layer on the song's track.

- **A number field** takes a **VALUE**: the lane's 0…1 runs from **LO** to **HI**.
  - The range starts at the field's own range, which Designer keeps in the layer's SockPuppet personality. Examples: brightness 0–1, speed −4–4, hue shift −360–360.
  - A field Designer gives no range for starts at 0–1. Type the range you want.
  - HI below LO runs the field backwards.
- **An enum field** (Blend mode) or **a resource field** (mapping, video, palette) takes a **CHOICE**: the lane's 0…1 is cut into equal bands, one per ticked option.
  - **OPTIONS** picks which options are in the choice, in Designer's order.
  - A STEPPED lane switches at its steps. A ramp walks through the options in order.

There are three ways to link a lane:

- **By its name.** A lane named `Layer › field [lo..hi]` binds by itself — the grammar NOTCH BRIDGE uses, for example `Screen › brightness [0..1]`. The range in the name is optional.
- **LINK…** on a lane row opens the track's layers and fields with a search. The fields its name suggests are marked. Click a field to link it. A LINK is saved with the song and wins over the lane's name.
- **CREATE LANES…** ticks fields and makes a KEYFRAMES lane for each, named `Layer › field [lo..hi]`, with one key at the field's value now. It is one undo step.

A row shows its problem in yellow when its layer or field is not on the track, or when the field's kind changed. Such a row is skipped by BAKE and LIVE.

#### LIVE — Designer plays your lanes while StruKture plays

**LIVE ON** does three things:

1. It sets up Designer's OSC device on **OSC PORT** (7401 in a new Designer project). It is added to Designer's devices and started when it is missing.
2. Each linked number field gets the expression `lo + span * osc:strukture.<lane>` on the song's track. That is how a Designer expression names the OSC address `/strukture/<lane>`: dots where the address has slashes.
3. A route per lane sends the lane there, through the ROUTING destination **Disguise Bridge**, which LIVE adds at Designer's computer and the OSC port.

The fields then follow your lanes as you play, and as you edit them — while Designer's playhead is inside the layer (see *Set up Designer first*).

**LIVE OFF** puts back the expressions that were on those fields before, and switches the routes off.

- A field no longer on the track is skipped, and the LOG says so.
- If Designer cannot be reached, StruKture keeps the old expressions and puts them back at the next LIVE OFF.

LIVE moves with the song in view. On a FILLER, or a song that cannot run LIVE (no Designer track, no number field linked), the fields play their own keys again and the button reads **LIVE WAITS**; its hover says why. The next song that can run it starts LIVE again by itself. LIVE OFF and DISCONNECT end the wait [0.64.0].

A CHOICE is baked, not live.

While LIVE is on, Designer's fields follow StruKture, not their own keys. Switch LIVE off before you save the project for a show that runs without StruKture.

#### FOLLOW — Designer's transport

- **API**: Designer's transport follows StruKture's through Designer's web API.
  - It goes to the song's track — its baked copy when there is one and **PLAY THE COPY** is ticked. While LIVE is on, it stays on the song's own track, the one LIVE drives.
  - It plays, stops and seeks, from START AT.
  - While both play, a Designer more than 80 ms off is put back. The time a call to Designer takes is measured and allowed for, so a Designer that is in step is left alone.
  - Good for rehearsal and programming.
- **TIMECODE**: the bridge leaves Designer's transport alone. Designer chases StruKture's **TIMECODE OUT** — set Designer's transport to chase the LTC or MTC StruKture sends. Use this at a show.
- **OFF**: Designer's transport is its own.

#### BAKE — your lanes as Designer's own keys

**BAKE INTO <track> - StruKture** copies the song's track and writes the linked lanes into the copy as Designer keyframes.

- Every BAKE replaces that copy. The song's own track is never written.
- When Designer is on the old copy as you BAKE again, StruKture moves it onto the new one, so what Designer plays and shows is the bake you just made. The LOG says so.
- The copy has every layer of the track. Only the linked fields get new keys; their expressions are cleared in the copy, so the keys play.

Before anything is written, every lane is checked against what StruKture plays — moods, tempo map and all:

- **Accuracy.** The keys stay within 0.01 % of the field's range of the lane.
- **Steps.** A STEPPED jump lands exactly on its time: Designer's *select* keys hold a value until the next key.
- **Straight stretches** are one *linear* key.
- **Smooth stretches** become Designer's own *cubic* keys where Designer's curve is that very curve. That is wherever both ends are an extreme or a plateau, as in a 0 → 1 → 0 pulse. Elsewhere they become linear keys close enough to stay inside the bound.
- **CHOICE lanes** become select keys at the band changes.
- **Key spacing.** Designer keys are kept at least 1/1024 beat apart. A move faster than that is followed as closely as the keys allow, and the report counts those moments.

A lane that cannot be baked (a key outside 0…1, keys out of order) stops the bake before anything is written.

After writing, every field is read back through Designer's own evaluator. The report says how many keys and Designer cubic keys each field got, how close they are, and which lanes were skipped and why.

**How long it takes.** Designer gives each call from StruKture about a second. The keys and the read-back go in parts, and a part Designer runs out of time on goes again in halves, so a dense lane — tens of thousands of keys — still bakes whole. Expect a few seconds; the progress bar shows where it is.

When the lanes, the links, the moods, the track or START AT change after a bake, the BAKE row says so and SHOW CHECK warns, for the song in view. A bake that stops half way says so; the copy is then only partly baked until the next BAKE.

**Saving:** Designer saves the project itself, with its autosave or **File › Save**. Designer's project history keeps its earlier saves.

#### The StruKture Link plugin in Designer

**PLUGIN › INSTALL ON CONNECT** [0.50.1] (on unless you untick it): with Designer on this computer, every CONNECT puts StruKture Link into Designer's `d3 Projects\common\plugins\StruKture Link` when it is missing, and brings it up to date when this StruKture has a newer one — after you update StruKture, the plugin follows at the next CONNECT. A file that is already the same is not written, and the LOG says when one was. Designer on another computer is left alone.

**PLUGIN › INSTALL STRUKTURE LINK** writes the plugin there at once. Every project then shows it in Designer's plugin launcher, and no project file is changed.

**PLUGIN › OPEN IN DESIGNER** opens it in a window of Designer's own, at once. It installs the plugin first (or brings it up to date) when Designer runs on this computer. Use it the first time: Designer's plugin launcher lists a newly installed plugin only after the project is opened again.

When Designer runs on another computer, the folder is written to `Documents\StruKture\disguise\StruKture Link` on this one. Copy it into `d3 Projects\common\plugins` on the Designer computer; OPEN IN DESIGNER then opens it there.

It shows:

- the song in StruKture and where it is;
- the song's Designer track, its BPM (and, in yellow, the song's when they differ) and its bindings;
- LIVE, FOLLOW (OFF / API / TC) and **BAKE**, with the bake's progress and its report.

Its buttons ask StruKture to act through Designer, and StruKture does it on its next check-in. Each request shows in StruKture's LOG as *StruKture Link (in Designer) asked: …*.

When StruKture is not connected, the plugin says so.

#### Over MCP

A model drives the same panel, and every call shows in the LOG:

- **disguise_status**: the whole bridge as it stands.
- **disguise_inspect**: the song's track, its layers and fields, their ranges and options.
- **disguise_link_lanes**: LINK, UNLINK, CREATE LANES, TRACK and START AT.
- **disguise_bake**: BAKE.
- **disguise_live**: LIVE on or off.
- **disguise_follow**: FOLLOW's mode.
- **disguise_plugin**: INSTALL STRUKTURE LINK; with `open: true`, OPEN IN DESIGNER.

With **FOLLOW THE MODEL** on, the panel opens on each call.

#### SHOW CHECK

SHOW CHECK warns about three things:

- LIVE or FOLLOW (API) is on but Designer does not answer.
- LIVE has been on five seconds and Designer's OSC device has received nothing.
- The song in view's lanes changed after its bake.

#### When something is off

| What you see | What to do |
|---|---|
| *Designer at 127.0.0.1 did not answer* | Open Designer with a project. Check the host and port; Designer's web API answers on port 80 by default. Another computer must let port 80 through its firewall. |
| *Designer took too long to answer* | Designer runs each StruKture call in about a second at most. BAKE goes in parts and halves a part Designer runs out of time on; a busy Designer (a project loading) answers once it is done. When a BAKE still stops, press BAKE again. |
| *… is only partly baked — BAKE again* | The copy holds part of the keys. BAKE again; until then FOLLOW plays the song's own track, not the half-written copy. |
| BAKE says the track changes tempo | Give the Designer track one BPM, or bake into another track. |
| LIVE is on and nothing moves | Check, in this order: Designer's playhead is inside the layer (a layer shorter than the song stops following at its end); the layer shows something (a video layer needs a clip); the ROUTING destination **Disguise Bridge** is on and points at Designer's computer; the OSC port matches Designer's OSC device; Designer plays the song's track. SHOW CHECK says when Designer hears nothing. |
| A field follows for a while, then stops | The layer ends before the song does. Stretch the layer in Designer over the whole song. |
| Designer shows 60 BPM, the song is 128.6 | That is the Designer track's own tempo. Timing is right either way; give the track the song's BPM in Designer for its bars to match, then BAKE again. |
| StruKture Link is not in Designer's plugin launcher | Press **OPEN IN DESIGNER**. Designer lists a newly installed plugin in its launcher only after the project is opened again. With INSTALL ON CONNECT unticked, or Designer on another computer, install it first (INSTALL STRUKTURE LINK). |
| A field's range is wrong | Type LO and HI on its row; Designer gives some fields no range. |
| The copy plays nothing new | Designer plays the track it is on: put it on `<track> - StruKture` (FOLLOW API with PLAY THE COPY does), or copy the keys you want back into your own track in Designer. After a re-bake StruKture moves a Designer that was on the old copy onto the new one by itself. |

### SHOTZ BRIDGE — SHOTZ follows the playhead and cuts cameras [0.51.0]

**SHOTZ BRIDGE** (Settings › SHOTZ BRIDGE) lets **SHOTZ**, the multicam previz and show-control app, follow the playhead StruKture plays — from this computer or from another one on the show network. SHOTZ gets the song (by its id and its audio), the position where the music is heard and its exact rate, every play, pause, seek, loop and song switch as it happens, the set list's songs and the BACKUP role. It sends back its program camera, its cuts and what comes next, for the SHOTZ plugin. Nothing SHOTZ sends moves StruKture: no playhead, song, set list, lane or setting. SHOTZ connects to StruKture, never the other way, and nothing listens until you switch the bridge on. StruKture never waits for SHOTZ either: with SHOTZ closed or gone, the show runs as before.

#### Switch it on

1. **Settings › SHOTZ BRIDGE › SHOTZ bridge** on. It stays off until you switch it on, and then it starts with StruKture. The first start makes the bridge's **token**. The LOG says `SHOTZ BRIDGE on — this computer only (127.0.0.1:47970)`.
2. **Network:** **THIS COMPUTER ONLY** (the default) serves a SHOTZ on this computer and keeps every other computer out. For SHOTZ on another computer pick the show network's adapter — StruKture marks a wired one with no gateway as *suggested* — and the bridge listens there and on this computer. **ALL ADAPTERS** also listens on Wi-Fi and VPNs: fine on a closed show network, not on a venue's public Wi-Fi. Changing it restarts the bridge, and SHOTZ reconnects by itself.
3. **Port** is TCP 47970 unless another program has it; type the same port in SHOTZ. 47979 is kept for the bridge too, so the other parts of StruKture refuse both. A port you move the bridge to is checked here only: if another part of StruKture is set to it later, whichever starts second fails with *port in use*, and its LOG line says so.
4. **Status** says `LISTENING`, where, how many SHOTZ are connected, and whether this computer serves the playhead or, held, its mirror. A start that fails — the port is taken, the adapter is not up — is tried again every 5 seconds while the bridge is on; **↻ REFRESH NETWORKS** tries at once.

**On the same computer** there is nothing else to do: SHOTZ finds the bridge, its port and its token by itself through StruKture's `shotz-bridge.json`, and pairs.

#### SHOTZ on another computer

Before you start: both computers on the same show network (a wired switch is best, with fixed addresses), and the bridge on with the show network's adapter picked (above).

1. **Let it through the firewall.** An install for all users already lets StruKture through Windows Defender Firewall. Otherwise, the first time the bridge listens on an adapter, Windows asks whether StruKture may communicate on these networks: tick **Private** — and **Public** too when the show network is listed as an unidentified, public network, as a switch with no internet often is — then **Allow access**. The LOG warns when the chosen adapter is on a Public network. Missed it? **Windows Security › Firewall & network protection › Allow an app through firewall › StruKture**.
2. **Copy the token.** **⧉ COPY TOKEN** copies it whole without showing it; **👁 SHOW TOKEN** shows it for 10 seconds if you must type it — keep it off screen shares and front-of-house monitors.
3. **In SHOTZ,** type this computer's address and port as **Reach it at** shows them (`<address>:47970`), paste the token and connect. The LOG says `SHOTZ BRIDGE — "<SHOTZ computer>" (<address>) paired · SHOTZ <version> · feeds the SHOTZ plugin`, and the **SHOTZ** row lists it.
4. **Allow routed computers** stays off unless SHOTZ reaches StruKture through a router or a VPN: off, StruKture accepts SHOTZ only from the chosen adapter's own subnet, and switching it off closes one already connected that way.

You do this once per SHOTZ computer: StruKture keeps its token across launches.

#### The token

The token is 20 letters and digits, like `7K3Q-9XWM-2PDA-H4TN-ZB8R`; Settings shows only its last 4 characters. It never crosses the network — SHOTZ proves it holds it — and it never appears in the LOG, in a status or over MCP. What does cross the network in clear text is the playhead and SHOTZ's status, as OSC and Art-Net do: keep the show network to the show.

- Press **↻ NEW TOKEN** twice — the second click within 4 seconds confirms — for a new token: every SHOTZ connected is let go and pairs again only with the new one. Do it after a guest computer was on the show network.
- **Set token** types a token in: every SHOTZ connected is let go and pairs again with it. A BACKUP pair uses it so both computers hold the same token (below).
- **⊘ CLEAR LOCKOUTS:** a computer that sends 5 wrong tokens in a minute is ignored for 60 seconds — on this computer, only the program that did it. Fix the token in SHOTZ, then clear it; ⧉ COPY TOKEN and 👁 SHOW TOKEN clear it too.

#### What Settings shows

Each SHOTZ connected has a **SHOTZ** row: its computer and address, its SHOTZ version, **FEEDER** or *watches*, **TEST CLIENT** for the test kit's pretend SHOTZ, whether it follows this computer, another StruKture or holds (and why), its **CLOCK RTT** (the best round trip — a few ms on a wired network) its status lines a second and its cuts.

**One SHOTZ feeds the SHOTZ plugin** — the feeder. Up to four SHOTZ can connect at once; the others watch: they follow the playhead and their status is ignored. The first SHOTZ that asks to feed gets it, and SHOTZ's **TAKE FEED** moves it to another. When the feeder drops, the oldest other SHOTZ that asked to feed takes over; if the one that dropped comes back within 20 seconds, it takes the feed back — a network blip never leaves the plugin following another SHOTZ. A TEST CLIENT never takes the feed from a real SHOTZ.

**Status in** counts the status lines and messages the feeder sent. They reach lanes only through a SHOTZ plugin in Settings › PLUGINS; with none on, the row says *no SHOTZ plugin is on: they reach no lane*. They arrive as the same OSC messages SHOTZ's UDP output sends — a plugin needs nothing else. The [SHOTZ plugin](#shotz-plugin--camera-cuts-drive-your-looks-0520) turns them into lanes [0.52.0].

#### With BACKUP

Every computer runs its own bridge: BACKUP copies none of these settings and does not take the bridge over. With [BACKUP STRUKTURE](#backup-strukture--a-second-computer-takes-over-0430) on:

1. Switch the SHOTZ bridge on on **both** computers, each on the show network's adapter.
2. Give them the **same token:** ⧉ COPY TOKEN on the MAIN, then **Set token** on the BACKUP — so SHOTZ keeps one token for the pair.
3. In SHOTZ, add both computers. SHOTZ connects to both and follows the LIVE one; the STANDBY sends only its mirror, which SHOTZ shows and never follows.

At a takeover SHOTZ holds the moment the LIVE computer stops serving the playhead, and locates onto the new LIVE computer once it is LIVE — one locate, never two computers at once. When the LIVE computer is simply lost (no word from it), SHOTZ holds rather than guess. A computer that went LIVE by being switched on, claiming no BACKUP term, is followed only when no LIVE computer claims one. SHOW CHECK reminds you, while BACKUP and the bridge are both on, to switch the bridge on on the other computer too.

#### What the LOG says

Every line is under `shotz` and starts `SHOTZ BRIDGE —`:

| LOG line | What it means |
|---|---|
| `SHOTZ BRIDGE on — …` / `SHOTZ BRIDGE off` | the bridge started (where it listens, its port) or stopped — and how many SHOTZ were told and let go |
| `"<computer>" (<address>) paired · …` | a SHOTZ paired, its version, and whether it feeds the SHOTZ plugin or watches |
| `… left (it said: …)`, `… left (closed)`, `… left (nothing heard for … s)` | a SHOTZ went: it said goodbye, its connection closed, or it went silent |
| `… feeds the SHOTZ plugin now` | the feed moved to that SHOTZ (it asked, took it, came back or was next) |
| `refused <address>: wrong token. Copy the token from Settings › SHOTZ BRIDGE into SHOTZ.` | SHOTZ holds another token — copy it again; after 5 tries in a minute it is ignored for 60 s |
| `refused <address>: StruKture accepts SHOTZ only from its show network …` | SHOTZ came through a router or VPN: connect it to the show network, or tick Allow routed computers |
| `could not listen on … — SHOTZ can still reach this computer at …` | the chosen adapter is down or has another address; StruKture tries again every 5 seconds |
| `… is on a Public network: Windows blocks StruKture there …` | allow StruKture on Public networks (step 1 above) |
| `this computer stands by: SHOTZ gets its mirror, not its transport` / `LIVE at epoch …: SHOTZ can follow this computer now` | the BACKUP role changed, and with it what this computer serves |
| `StruKture's interface stopped answering … while playing` | StruKture's window was busy or reloading: SHOTZ is told the playhead is stale until it answers again |

#### Check the network with the test kit

StruKture's install folder carries a pretend SHOTZ in `Helpers\shotz` (**📁 REVEAL TEST KIT** in Settings › SHOTZ BRIDGE opens it): `shotz_bridge_fake.py`, which needs Python 3.8 or later and nothing else, and `SHOTZ_BRIDGE_PROTOCOL.md`, what SHOTZ speaks. Copy the folder to the SHOTZ computer, then, with the bridge on and a song playing:

```powershell
python shotz_bridge_fake.py --host <address> --token <token> --seconds 20 --check
```

On StruKture's own computer, `python shotz_bridge_fake.py --seconds 20 --check` finds the address and the token by itself. It pairs as a **TEST CLIENT**, follows the playhead and prints each check — pairing, at least 15 playhead lines a second, no gap over 250 ms, the clock (best round trip 50 ms or less), the playhead running on as predicted, the delay — then exits 0 when they all pass, 1 when one fails, 2 when it was refused, 3 when it could not connect. Add `--feed` to send a pretend status (a cut every 2 seconds) for the SHOTZ plugin. With BACKUP, `--pair <main>:47970 <backup>:47970` follows the pair as SHOTZ does and prints each hold and locate — run it during a test takeover.

#### If SHOTZ does not connect

| What you see | What to do |
|---|---|
| SHOTZ cannot reach StruKture | Check **Status** says LISTENING on the show network's adapter (not THIS COMPUTER ONLY), and that SHOTZ has the address and port **Reach it at** shows. From the SHOTZ computer, `Test-NetConnection <address> -Port 47970` (PowerShell) must say it connects; if not, this computer's firewall blocks StruKture (step 1). |
| *refused … wrong token* in the LOG | Copy the token again and paste it in SHOTZ. Locked out after 5 tries? ⊘ CLEAR LOCKOUTS. |
| *refused … show network* | SHOTZ comes through a router or VPN: connect it to the show network, or tick Allow routed computers. |
| Status: NOT LISTENING · port 47970 is already in use | Another program — or a second StruKture with the bridge on — has the port. StruKture tries again every 5 seconds; or pick another port here and in SHOTZ. |
| SHOTZ paired but holds | SHOTZ says why in its row. With BACKUP: is a computer LIVE, and do both computers have the bridge on with the same token? |
| SHOTZ's cuts reach no lane | **Status in**: the status must come from the FEEDER, and a SHOTZ plugin must be on in Settings › PLUGINS. |

Plugin and client authors: the bridge's lines, pairing, the BACKUP rules and the test kit are in `docs/SHOTZ_BRIDGE_PROTOCOL.md` (also in `Helpers\shotz`).

### SHOTZ panel — cut cameras with a model that hears the music [0.61.0]

**+ PANEL › SHOTZ** is where a model — Claude, Codex, any client of StruKture's MCP — helps you cut cameras for SHOTZ. It hears the song (with **EARSHOT** on, Settings › MCP) and reads its sections, beats and lyrics; it reads SHOTZ's cameras, whose lenses tell it wide from tight; and it **proposes** cuts. You review them here, and nothing reaches SHOTZ until you press **SEND TO SHOTZ**.

**What it needs:** SHOTZ 0.1.29 or later running on this computer — the panel finds it by itself within a few seconds of it starting, and keeps SHOTZ's cuts current while it is open — with its **control link** on (SHOTZ's own `control-link.json` with `"enabled": true`, then restart SHOTZ — see SHOTZ's *Claude in SHOTZ* page), and the song imported into SHOTZ from StruKture (SHOTZ › File › Import from StruKture…). StruKture finds the link's port and token by itself, and the song by its own id and audio — a SHOTZ song of the same name that is not linked is never taken.

**The panel**, for the active song:

- **The song** — over time, and moved like the TIMELINE panel [0.61.1]: the **WAVEFORM** with the grid's beats and bars, **SECTIONS** and **LYRICS** as StruKture has them, **IN SHOTZ** (the cut list SHOTZ holds now: each camera from its cut to the next, its number, label and a colour per CAM), **PROPOSED** (the proposal, as dashed ghosts with their reasons) and **HEARD** (the moments the model named: the vocal coming in, the drop, the band dropping out). **Ctrl + wheel** zooms at the mouse, **Shift + wheel** (or a sideways swipe) and **Alt + drag** pan, a click or a drag scrubs the playhead; **FIT SONG**, **DETAIL** (16 seconds around the playhead), **FOLLOW** (the playhead stays in the middle while the song plays), **ZOOM** and **POSITION** do what they do in TIMELINE. SHOTZ follows StruKture's playhead over the SHOTZ BRIDGE, so you see the shot it plans. **LYRICS** are drawn as in TIMELINE: each line a card at its time and, zoomed in (**DETAIL**), every timed word under it. **No lane has a fixed size:** drag the bottom edge of a lane's name (WAVEFORM, SECTIONS, LYRICS …) up or down to make it shorter or taller, double-click the edge to put it back; with the edge focused, **↑ / ↓** step it and **Home** resets it. The heights are remembered. The panel fills its space: the song view takes what its lanes need, the list the rest.
- **Right-click a shot to change its camera** [0.61.3] — for tidying the cuts while you review the song. On **IN SHOTZ** the menu lists SHOTZ's cameras with their lenses (the current one ticked); pick one and the cut changes **in SHOTZ at once** — the same cut, at the same time, with its number, transition, call text and note; one undo step there, and SHOTZ's show is unsaved until you save it. The line under the song view and the LOG say what changed (*cut 12 at 1:23.45 → CAM 3 JVC A (was CAM 1 FOH A)*). Not while SHOTZ is **ARMED**: the menu shows the cameras greyed out. On a **PROPOSED** ghost the same menu changes the proposal only — SEND TO SHOTZ takes it. Only your click changes SHOTZ: a model has no tool for it.
- **PROPOSED** — every proposed cut: its time (click it to hear the cut land: the playhead goes two seconds before), its camera with its lens, its transition (cut, mix, dip, wipe over frames), how long it holds and the model's **reason**. Change the camera or the transition, untick a cut to leave it out, ✕ to take it out. A camera held under ¾ s or cut to itself is flagged above the list. **+ CUT AT PLAYHEAD** adds a cut of your own, on the camera after the one on program there.
- **ASK CLAUDE** copies a ready prompt for your model; **CLEAR** clears the proposal.
- **SEND TO SHOTZ · n** writes the cuts that are ticked into the song's cut list in SHOTZ, through its control link — **ADD** puts them beside SHOTZ's own cuts; **REPLACE n** first takes out the SHOTZ cuts in the stretch the proposal covers (its first cut to its last; fades stay). In SHOTZ it is one undo step (two with REPLACE), and SHOTZ's show is unsaved until you save it there. Refused while SHOTZ is **ARMED** — it takes no edits live.

**Asking the model:** with StruKture's MCP on, say *"cut cameras for this song in the SHOTZ panel"* (or press ASK CLAUDE and paste). It reads `shotz_status`, listens with the `earshot_*` tools, and sends `shotz_propose_cuts`: each cut with its camera, transition and reason, the moments it heard, and a line on the idea of the cut. Ask it to change something (*"tighter on the second verse"*): `shotz_proposal` shows it your own changes, and it proposes again or merges (`keep`). The LOG has a line for every proposal, clear and send. A proposal lasts the session; once sent, the cuts are SHOTZ's, in its show.

| What you see | What to do |
|---|---|
| *SHOTZ's link is not set up on this computer* / *switched off* | Switch SHOTZ's control link on (its `control-link.json`, `"enabled": true`) and restart SHOTZ, then **↻ REFRESH**. |
| *SHOTZ is not answering on port 47990* | Start SHOTZ (0.1.29 or later) with the link on. |
| *this song is not in the SHOTZ show* | Import it in SHOTZ (File › Import from StruKture…); *linked to other audio*: Re-sync it there. |
| *SHOTZ refused the link token* | Restart SHOTZ, then **↻ REFRESH**. |
| SEND says *SHOTZ took out n cuts but refused the new ones* | Undo once in SHOTZ to get them back, then try again. |

### TOUCHDESIGNER BRIDGE — Strukture Timeline

**TOUCHDESIGNER BRIDGE** [0.63.0] (CONNECTIONS & OUTPUT › TOUCHDESIGNER BRIDGE) bakes your KEYFRAMES lanes into TouchDesigner, where **Strukture Timeline**, a component in your TouchDesigner project, plays them from show timecode. Each set-list song becomes one **scene** in TouchDesigner: the song's look (a COMP of your own), its lanes as TouchDesigner's own keys on the parameters they drive, and its **Start TC**, the song's TC offset in the set list. A bake is checked before anything is sent and read back through TouchDesigner after, so a scene marked BAKED plays what the lanes make, frame for frame. TouchDesigner then plays the show without StruKture: the scene whose Start TC the timecode has reached drives, and the next one starts at its own Start TC. BAKE one song, or BAKE ALL the set list; TouchDesigner keeps the baked scenes in the project and beside it.

**What you need:**

- TouchDesigner (built and tested with 2025.33230) and a project for the show, saved — bakes are kept beside the saved project.
- The Strukture Timeline component, `strukture_timeline.tox`: StruKture carries it in `Helpers\touchdesigner` of its install folder (**GET COMPONENT** shows it). The one file works in any project, without the rest of the kit.
- The StruKture desktop app. TouchDesigner can be on this computer or on another one on the show network.
- For playing the show: the show timecode reaching TouchDesigner — LTC, MTC or Art-Net timecode, from StruKture's TIMECODE OUT or any timecode source.

#### Run it

1. **In TouchDesigner**, put the component in the project and save it — see *Put the component in TouchDesigner*.
2. **In StruKture**, open **CONNECTIONS & OUTPUT › TOUCHDESIGNER BRIDGE**, open **⚙ CONNECTION** and press **CONNECT** (`127.0.0.1` when TouchDesigner is on this computer). The title bar shows the TouchDesigner project, its rate and the timecode it reads.
3. **+ ADD SCENE** gives each song its scene COMP — **PICK…** one of yours, or **NEW SCENE COMP** — or **ADD SCENES FOR ALL SONGS** makes one for every song without one.
4. Check each song's **START TC**: it is the song's TC offset in the set list.
5. **LINK** the song's lanes to TouchDesigner parameters, or let **CREATE LANES…** make lanes for them.
6. Press **BAKE** for the song in view, or **BAKE ALL** for every song with a scene. Each row says **BAKED** when TouchDesigner holds what the lanes make.
7. Point the component's **Timecode OP** at the CHOP that reads the show timecode, switch on StruKture's **TIMECODE OUT** (or your own timecode source) and play the show. Save the TouchDesigner project.

#### Put the component in TouchDesigner

1. Press **GET COMPONENT** in **⚙ CONNECTION**. File Explorer opens on `strukture_timeline.tox` in `Helpers\touchdesigner`. With the Struks kit installed in TouchDesigner it is also **TAB › Struks › Timeline**.
2. Drag the `.tox` into your project, anywhere — once per project. For TouchDesigner on another computer, copy the file there first.
3. **Save the project.** An unsaved project plays the bakes, but nothing is kept beside it yet, and the component's **Status** says to save it.
4. On the component's **Link** page, **Server** is on and **Port** is 47940. **Network** is **This Computer Only** unless StruKture runs on another computer; then choose **All Adapters** and set a **PIN**.
5. **Open Display** (About page) opens the show display: the live and next scene, the timecode and its lock, the set list and every driven parameter. It can fill a screen as TouchDesigner's Perform window. **Never minimise TouchDesigner during a show:** with its preference *Stop Playing when Minimized* on, a minimised TouchDesigner stops cooking and the output freezes — play from Perform, or turn that preference off.

Other parameters you may want: **Between Scenes** (what parameters do when no scene owns the timecode: Hold Last Values, Let Go or Defaults), **Scenes Root** (where NEW SCENE COMP puts a new scene COMP), **Template COMP** (your own Scene Template, which a new scene COMP made from *custom* copies), **Output TOP** (the picture thumbnails are taken from, when a scene COMP has no Out TOP) and **Write Mode** (Write, or Export: TouchDesigner's own CHOP export, the cheapest, but exported parameters cannot be taken over by hand). The component's README, beside the `.tox`, lists them all.

#### Connect

1. Open **⚙ CONNECTION** in the panel's title bar.
2. **HOST**: `127.0.0.1` for TouchDesigner on this computer, else its address on the show network. **PORT**: the component's Port, 47940 unless you moved it. **PIN**: the component's PIN — needed as soon as the component listens on All Adapters with a PIN, from this computer too, because TouchDesigner cannot tell a request from this computer from any other then.
3. Press **CONNECT**. The pill shows the TouchDesigner project, then the component's version and rate, its graphics card when the component reads it (**GPU 52% · 6.2/23.9 GB · 62°C**: load, VRAM used of the card's, temperature — red at load 90 %, VRAM 90 % or 85 °C, and SHOW CHECK warns), the show output's resolution and shape when the component reports it (**1920×1080 · 16:9** — the panel's thumbnails take that shape, 16:9 until it says), the clock source (**LTC/MTC** or **ART-NET** with the rate it reads, **CHOP SECONDS**, **INTERNAL** or **PROJECT**), the timecode, and **LOCKED**, **FREEWHEEL**, **LOST** or **INTERNAL** — plus **HELD** while the timecode stands still, the dropouts and **GLITCHES** counted (timecode readings the component refused), **JUMPS** (jumps of the timecode it followed, the readings after them confirming: a cue, a skip), and **LATENCY** with its Latency (ms) while it reads timecode. From now on StruKture asks TouchDesigner how it is twice a second.

When TouchDesigner's **Show Rate** is not the set list's timecode rate, a line under the title bar says what to do — for example *TouchDesigner plays at 60 fps, the show is 30 — set SHOW RATE 30 in TouchDesigner, press MATCH, then BAKE ALL*: the component bakes and plays scenes at its Show Rate, one scene frame each timecode frame, so set it on its SETTINGS › CLOCK, press **MATCH** there (TouchDesigner then cooks one frame a show frame) and bake again.

**MEASURE LATENCY** (in ⚙ CONNECTION) measures how much later TouchDesigner's show time is than the sound StruKture plays. Play a song at ×1.00 with TouchDesigner following StruKture's timecode (LOCKED), press **MEASURE LATENCY**: for about 3 s StruKture reads TouchDesigner's show time against the song position its speakers play at that moment, and shows the median beyond the Latency TouchDesigner has — *TouchDesigner trails the sound by 150 ms beyond its 0 ms · 30 readings, spread 12 ms*. **SET** then makes TouchDesigner's Latency that much more (it takes 0 to 500 ms), so its scenes play with the sound. Measuring changes nothing; SET takes effect at once. It refuses, with the reason, while StruKture is stopped or not at ×1.00, while TouchDesigner is not LOCKED to show timecode (held, LOST, its own clock), when the readings spread over more than 40 ms, or when TouchDesigner is a second or more away (another timecode, or another Start TC). On a real rig LTC through an audio input measured about 150 ms and Art-Net about 20 ms. A STANDBY computer measures but does not SET.

**AUTO CONNECT** (ticked by a CONNECT that worked) connects by itself when StruKture starts, quietly until TouchDesigner answers. **DISCONNECT** stops talking to TouchDesigner; its scenes keep playing from timecode. HOST, PORT and PIN belong to this computer, not to the project.

**TOUCHDESIGNER PROJECT** (in ⚙ CONNECTION) opens the show's TouchDesigner project from StruKture. **CHOOSE…** picks its `.toe`; it is kept with the StruKture project, so each show opens its own. **OPEN IN TOUCHDESIGNER** starts TouchDesigner on this computer with it — the TouchDesigner that Windows opens a `.toe` with, else `C:\Program Files\Derivative\TouchDesigner\bin\TouchDesigner.exe`; StruKture says so when TouchDesigner is not installed. When the component already answers from that project, nothing starts and the row says it is open. After a start AUTO CONNECT is on, and StruKture keeps asking until the component answers; until then the panel says *Load strukture_timeline.tox (GET COMPONENT) into the project if it isn't there yet*. It works on a STANDBY computer too: it writes nothing to TouchDesigner. An older StruKture build than this guide's cannot start TouchDesigner and says so.

**With BACKUP:** only the LIVE computer writes to TouchDesigner. A STANDBY computer connects and shows what TouchDesigner holds; its BAKE, BAKE ALL, SEND TIMES, LINK and the other buttons that change the show are greyed out and say why.

#### Add scenes and set timecode

The left of the panel is the set list: each song with its thumbnail, its Start TC and its state — and, when the component reports it, its scene COMP's state on the graphics card (**LIVE 25 MB**, **PRE-ROLL**, **TAIL**, **UNLOADING**, **UNLOADED**, **LOADED**, with the memory it holds). Fillers have no scene. Above it, the **show strip** places every scene by its Start TC, the live one outlined, with the playhead where TouchDesigner is. Click a song to see it in the inspector on the right.

- **+ ADD SCENE** picks a song with no scene, then its scene COMP: **PICK…** browses TouchDesigner's operators (↑ for the parent, ▸ to open a COMP, a click to take it, **USE THIS** for a typed path), **NEW SCENE COMP** has TouchDesigner make one named after the song under the component's Scenes Root, from the template chosen beside it: **DEFAULT** (TouchDesigner's Default Template), **2D** or **3D** (the component's 2D or 3D scene template), **CUSTOM** (your own Scene Template, the component's Template COMP) or **EMPTY** (an empty COMP). A component that knows only DEFAULT and EMPTY (1.2.0) refuses 2D, 3D and CUSTOM: StruKture then asks it for DEFAULT and says so under SCENE COMP and in the LOG (GET COMPONENT for the new kinds); one older still (1.1.0) copies its Template COMP for every choice, EMPTY too. While TouchDesigner plays the show NEW SCENE COMP asks for a second click (**NEW SCENE COMP NOW**), as ADD SCENES does. When the component says what it made the COMP from, or noticed something while making it, the inspector shows it under SCENE COMP and the LOG has it.
- **ADD SCENES FOR ALL SONGS** does NEW SCENE COMP for every set-list song without a scene COMP, one song at a time, from the template chosen beside it (the same choice as NEW SCENE COMP's); songs with one are left as they are. Below the buttons it says what it made, skipped and what TouchDesigner refused (and why), and so does the LOG; when TouchDesigner stops answering it stops there. While TouchDesigner plays the show it asks for a second click (**ADD SCENES NOW**): making COMPs can drop a frame there.
- **Scene COMPs given in TouchDesigner.** StruKture sends the set list to the component on every CONNECT and whenever it changes (a song added or moved, a Start TC, a scene COMP), FILLER slots aside — only once a project is open and loaded. It never sends a set list of no songs: with no project open, while one opens, or with every song taken out, TouchDesigner keeps the last set list it had. When someone gives a song a scene COMP in TouchDesigner after StruKture's own choice for it reached TouchDesigner, StruKture takes it — no clock is compared, so the two computers' clocks need not agree: the song's SCENE COMP changes, its lanes move along (below), saved with the project, the LOG says *TouchDesigner gave Paper Moons the scene /project1/scenes/paper_moons*, and the song shows **from TD** in the set list and beside its SCENE COMP. Ctrl+Z in that song gives the one before back — that TouchDesigner assignment is never taken again, after a restart too: StruKture tells TouchDesigner it took it, then sends its own. Giving the song a scene COMP in StruKture makes it StruKture's again, and a change made in StruKture that has not reached TouchDesigner yet wins over one made there meanwhile. A STANDBY computer takes nothing — the LIVE one does. BAKE the song afterwards so its scene switches the new COMP on. A component too old for the set list says so under the title bar, with **GET COMPONENT**; everything else works with it.
- **SCENE COMP** is the song's look in TouchDesigner. TouchDesigner cooks it a little before its Start TC (**Pre-roll**) and for a while after its end (**Tail**), and it drives parameters only while its scene owns the timecode. Type a path or **PICK** another.
- **Another scene COMP moves the lanes along.** Giving a song another scene COMP — typed, PICKed, NEW SCENE COMP, or given in TouchDesigner — moves every lane bound to the old scene COMP, or to an operator inside it, to the same path under the new one, in the same undo step as the change. StruKture asks TouchDesigner first: a lane whose parameter the new COMP does not have stays on the old one, and the inspector and the LOG name it (*Glow still drives …/glow1 › amount — …/glow1 has no parameter amount*). With TouchDesigner away the lanes move unchecked (BAKE reads them). Names StruKture gave follow the new scene COMP's name (`scene_a › Hue` becomes `scene_b › Hue`); a name you gave a lane stays. A TARGET that is the old scene COMP or inside it moves along the same way (checked the same way; one outside it stays), and the lanes named under it follow. The LOG says *Paper Moons: 5 lanes now drive /project1/scenes/scene_b; TARGET now /project1/scenes/scene_b/orbit*, and BAKE the song afterwards.
- **Lanes outside the scene COMP.** TouchDesigner cooks and shows a song's scene COMP while it plays and can switch other COMPs off, so a lane bound to an operator outside it may not cook or be on screen. The set-list row says *N lanes outside the scene COMP*, the inspector names them, and SHOW CHECK counts it as a problem (`td-bindings-outside-scene`): move those operators inside the scene COMP and LINK the lanes to them.
- **One scene COMP inside another's.** TouchDesigner switches a scene COMP off while its song does not play, so a song's scene COMP that holds another song's (`/project1/show` holding `/project1/show/paper_moons`) can black that scene out while it plays. StruKture takes such a COMP all the same, but says so: the set list row reads *contains the scene of Paper Moons* (or *inside the scene of …*) in red, the inspector says it under SCENE COMP, the LOG warns and SHOW CHECK counts it as a problem (`td-scene-overlap`). Give each song a COMP of its own, side by side, then BAKE them. Songs that share one COMP are fine.
- **TARGET** is the COMP that the bare operator names in lane names are under — `geo1 › tx` means `<TARGET>/geo1`, unless `geo1` is the name of the song's scene COMP: then it is the scene COMP. How many parameters it has shows beside it.
- **START TC** is the song's TC offset, the same value as the set list's: `HH:MM:SS:FF` at the project's frame rate. Changing it here changes the set list. A malformed one is refused and the old value stays. A scene owns the timecode from its Start TC until the song's end or the next set-list song's Start TC, whichever comes first — exactly as the set list hands over, whether the next song has a scene or not. Each bake sends that length with the scene, so TouchDesigner never plays a scene on into the next song.
- **SEND TIMES** sends the set list's order, every Start TC and every length to the scenes TouchDesigner holds, without new keys — after you move a Start TC, change a song's length or reorder the set list.

Each song's state:

| State | What it means |
|---|---|
| **BAKED** | TouchDesigner holds the scene exactly as the lanes make it now: every linked lane baked, read back and verified. |
| **STALE** | TouchDesigner holds an older bake: the lanes, links or scene COMP changed since, the read-back did not match, the Start TC or the length moved (SEND TIMES alone fixes those) or TouchDesigner now runs at another rate. BAKE it again. A MOODS fader never makes a scene STALE: moods are not baked. |
| **INCOMPLETE** | TouchDesigner plays the scene without some of its linked lanes: the last bake left them out, and the inspector names each one and why — an operator or parameter TouchDesigner does not have, one in export or expression mode, or one of another kind now. Fix them in TouchDesigner or LINK them again, then BAKE. |
| **NOT BAKED** | Lanes are linked, but TouchDesigner holds no scene of the song yet. |
| **NO LANES** | No lane of the song is linked to a TouchDesigner parameter. BAKE still gives TouchDesigner a scene of no lanes: it switches the song's scene COMP on at its Start TC. |
| **NO SCENE** | The song has no scene COMP yet: + ADD SCENE. |
| **NOT IN SET LIST** | TouchDesigner holds a scene of a song this set list no longer has. **REMOVE** takes it out now; BAKE ALL removes it after naming it. |

#### Bind lanes

The **LANES → PARS** row shows each lane of the song: linked (and to what), not linked, or linked to something TouchDesigner does not have. Click a lane to open its link:

- **OPERATOR** (a path, or a name under TARGET — the list offers the target and its children) and **PARAMETER**, then **LINK**. **UNLINK** takes the link off.
- **A number parameter** takes the lane's 0…1 onto **RANGE** lo…hi, which starts at the parameter's slider range. Type another; hi below lo runs it backwards.
- **A toggle, an integer or a menu** steps: the lane's 0…1 is cut into one band per value, so a stepped lane switches at its steps and a ramp walks through the values in order.
- **A text, pulse or similar parameter** cannot be driven, and neither can one in expression, export or bind mode; the panel and TouchDesigner say so.

**CREATE LANES…** lists an operator's parameters — FROM picks the song's scene COMP or a COMP inside it, or the TARGET or a COMP inside it; tick the ones you want and **CREATE** makes one lane each, in one undo step, already LINKED. A lane is named short, by the scene COMP's name and the parameter's label: `scene_a › Hue`, or `scene_a › noise › Period` for an operator inside the scene COMP (its path under the scene COMP in the middle). An operator outside the scene COMP is named by its path under TARGET (`geo1 › tx`). A name another lane of the song has already gets the parameter's name after it (`scene_a › Hue (hue)`), and a parameter a lane drives already is left out. Two songs whose scene COMPs share a name keep their lanes apart: lanes belong to their song.

A lane also links **by its name**, without a LINK: the short name, read against the song's scene COMP, or the long form `<operator> › <parameter> [lo..hi]` — `geo1 › tx [-2..2]`, `/project1/scene/level1 › opacity` — the range optional, the operator a path or a name under TARGET. A name that reads two ways — geo1 › tx where `geo1` is both the scene COMP's name and an operator under TARGET — drives the TARGET's operator, as such a name did before the short names; the lane's hover says so and so does BAKE (LINK it to choose). Lanes named for another song's scene COMP (`night_signal › geo1 › tx`) that bind to nothing — copied from another song without their bindings — are named in the inspector and at BAKE: LINK them, or name them for this song's scene COMP.

**SHORTEN LANE NAMES** (in the song's inspector) gives lanes made before the short names theirs: each lane bound by its long name gets its binding stored as it binds now — operator, parameter, range, kind — then the short name. A bake after makes the same channels, keys and values under the new names (BAKE again so TouchDesigner shows them). It reads the song's operators from TouchDesigner first; a lane whose operator TouchDesigner does not have is left as it is, and the LOG says why. One undo step; the LOG lists every name it changed.

Links are saved with the project. Nothing changes in TouchDesigner until a bake.

#### Bake and Bake all

**BAKE** turns the song's linked lanes into TouchDesigner keys, in its scene:

1. StruKture makes the keys and checks them at every frame of TouchDesigner's rate before anything is sent: each must stay within 1/10 000 of its parameter's range of what the lane makes. A lane that cannot be baked that closely stops the bake and is named.
2. The scene goes to TouchDesigner whole — in parts when it is big. The old scene plays until the new one is complete.
3. TouchDesigner evaluates its own keys and StruKture reads them back. The row says **BAKED** only when they match; the inspector shows the keys, channels, the worst difference and the read-back.

A linked lane TouchDesigner cannot take — its operator or parameter is gone, the parameter is in export or expression mode, or it is another kind now — is left out: the rest of the scene is sent and read back, the bake says which lanes were left out and why, and the song is **INCOMPLETE** until they bake. A song with a scene and no linked lane bakes too: its scene only switches its COMP on. What TouchDesigner noticed about a scene it took (in its words, such as a scene COMP rendering at another size than the output) shows under BAKE as *TouchDesigner: …* and in the LOG; the scene plays all the same.

**MOODS are not baked.** A bake takes the lanes as the song keeps them; the MOODS faders are a live layer on top of what StruKture plays, so TouchDesigner plays the keys without them, and riding a fader never makes a scene STALE. When a mood that is up reshapes a linked lane, the inspector says so beside BAKE.

**While TouchDesigner plays the show** — show timecode runs (LOCKED and not HELD, or FREEWHEEL), or its internal show clock plays — BAKE and BAKE ALL ask for a second click (**BAKE NOW**, **BAKE ALL NOW**): taking a scene holds TouchDesigner's main thread for a moment, which can drop frames on the show output. Stopped under HOLD, a bake goes straight through.

A lane edited while a bake is on its way leaves the song STALE straight after — bake again.

**BAKE ALL** bakes every set-list song with a scene, in set-list order, then sends the Start TCs and lengths. Scenes of songs no longer in the set list are named first: **BAKE ALL AND REMOVE** removes them and bakes, **CANCEL** changes nothing. When TouchDesigner stops answering in the middle, BAKE ALL stops at that song and says what was done; nothing it did not verify is marked BAKED. When the times could not be sent at the end, it says so: SEND TIMES.

Every bake is also written beside the saved TouchDesigner project, in its `strukture_timeline` folder. A bake never saves the project itself; the component rebuilds a scene from that folder when the project opens with an older copy. When the file cannot be written, the scene still plays and the inspector says so.

#### Thumbnails

**SET THUMBNAIL…** takes a still of the song's scene in TouchDesigner: type **AT** (song seconds, 5 by default) and **GRAB**. TouchDesigner renders the scene at that moment and keeps the still beside its project; it shows in the set list, on the show strip, in the inspector and on TouchDesigner's display. The scene must be baked first.

**PREVIEW IN TD** plays the song's scene in TouchDesigner on its own time, apart from the show clock, so you see it in TouchDesigner's own output; the title bar says **PREVIEW** with the song while it runs — whichever song you look at in StruKture — and **STOP** (or **STOP PREVIEW** in the song's inspector) ends it, so the show clock drives the scenes again. Stopping when no preview runs changes nothing. A preview started while the timecode stands still ends by itself once it moves.

Neither runs while show timecode is running — they would disturb the show — and TouchDesigner makes one still at a time. The panel and the LOG say when TouchDesigner refused or was busy.

#### Playing from timecode

The component plays from its **Clock** page:

- **Clock Source**: **Timecode** for the show; **Internal** runs one scene (what a preview does); **TouchDesigner Timeline** reads TouchDesigner's own timeline seconds as show seconds.
- **Timecode OP**: the CHOP that reads the show timecode — an **LTC In** CHOP (LTC on an audio input), a **MIDI In** CHOP (MTC), a **DMX In** CHOP (Art-Net timecode) or a **Timecode** CHOP.
- **Frame Rate**: From Source, or set. Run the timecode at the set list's rate: when it differs, Status names both rates rather than let a scene land in the wrong place.
- **Stalled TC**: *Follow it (held)* suits StruKture's TIMECODE OUT, which keeps sending the frame a stopped transport stands on (the title bar says **HELD**). *Lost (freewheel)* suits a source that freezes its last value when its signal goes.
- **Freewheel (s)** and **After Freewheel**: when the timecode drops, the clock runs on (**FREEWHEEL**) for that long, then holds, stops or lets go (**LOST**).

To follow StruKture's own playhead, switch on its [TIMECODE OUT](#10-outputs-routing-osc-midi-transport-timecode) at the project's frame rate: Art-Net timecode reaches TouchDesigner over the network with no cable, MTC over a virtual MIDI port, LTC over an audio cable or a virtual audio device. TouchDesigner then follows the same clock as the lights.

TIMECODE OUT is kept with each project, and a new project starts with every output off. When the component waits for timecode StruKture does not send — not LOCKED, and nothing goes out of the kind it reads — the title bar says so beside the clock:

- **NO ART-NET TC SENT**, for an Art-Net Clock Source, with **TURN ON ART-NET TC OUT**: Art-Net timecode out goes on to TouchDesigner's IP address (127.0.0.1 on this computer; a broadcast address already set for the show network stays), on port 6454 when the address changes, and the show clock's Generator with it. With ART-NET OUT already on, only the show clock starts. TouchDesigner at a host name: type its IP address in Settings › TIMECODE — Art-Net timecode goes to an address.
- **NO TIMECODE SENT**, for LTC or MTC, with **OPEN TIMECODE**: switch LTC OUT or MTC OUT on there.

When another device is the show's clock, nothing is said: while StruKture chases another clock, and once the component has locked to timecode StruKture was not sending (the LOG says so) — when that device stops, it is not StruKture's to send. DISCONNECT, or another HOST, forgets it.

#### Taking over by hand

Moving a driven parameter by hand in TouchDesigner takes that channel over: it stops following the timeline and the display shows **← BY HAND**; the panel's title bar counts them (**↩ 2 BY HAND**). **Back to Timeline** on the component's Output page (or **← BACK TO TIMELINE** on the display) hands them back: numbers glide back over **Glide (s)**, toggles and menus snap. The next scene hands everything back too. In Export write mode a parameter cannot be taken over.

A key changed in TouchDesigner's Animation Editor marks the scene **EDITED**; the next bake from StruKture replaces it.

#### Moving a show to another computer

- **TouchDesigner:** copy the project **with** its `strukture_timeline` folder (each scene's file and the thumbnails). The component rebuilds from it any scene newer than what the project holds.
- **StruKture:** each song's scene COMP, target, links and thumbnail moment travel with the StruKture project. HOST, PORT and PIN stay with each computer: set them in ⚙ CONNECTION there.
- **The component** is in the project once dragged in — nothing to install on the other computer.

#### Over MCP

A model drives the same panel, and every call shows in the LOG:

- **touchdesigner_status**: the whole bridge as it stands — the connection, the clock (with its glitches and jumps), every song's state, and when the component reports them the graphics card and each scene COMP's GPU state, the output resolution and the scene COMPs it sees inside each other.
- **touchdesigner_open**: OPEN IN TOUCHDESIGNER — the TOUCHDESIGNER PROJECT, or the `.toe` it names (which becomes the project's).
- **touchdesigner_inspect**: an operator's parameters a lane can drive, and its child COMPs.
- **touchdesigner_scene**: a song's scene COMP (or NEW SCENE COMP, with its `template` — while TouchDesigner plays the show only once you agree, `confirmLive`), TARGET and Start TC. A new scene COMP moves the song's lanes along, and the answer says which moved and which stayed.
- **touchdesigner_add_scenes**: ADD SCENES FOR ALL SONGS — made, skipped and failed, each song named. While TouchDesigner plays the show it makes them only once you agree (`confirmLive`). `template` is what they are made from: `"2d"`, `"3d"`, `"custom"` (your own Scene Template), `true` (TouchDesigner's Default Template) or `false` (empty COMPs).
- **touchdesigner_bind**: LINK and UNLINK a lane, with its range.
- **touchdesigner_create_lanes**: CREATE LANES — short names, each lane LINKED.
- **touchdesigner_shorten_lanes**: SHORTEN LANE NAMES.
- **touchdesigner_bake**: BAKE, or BAKE ALL (it removes stale scenes only after telling you), with what TouchDesigner noticed as warnings and StruKture's own notes on the lanes (outside the scene COMP, a name that reads two ways, lanes named for another song's scene COMP). While TouchDesigner plays the show it bakes only once you agree (`confirmLive`).
- **touchdesigner_send_times**: SEND TIMES.
- **touchdesigner_thumbnail**: SET THUMBNAIL.
- **touchdesigner_preview**: PREVIEW IN TD, and its end (nothing happens when none runs).
- **touchdesigner_measure_latency**: MEASURE LATENCY, and SET with `set: true`.
- **touchdesigner_remove_scene**: REMOVE.

With **FOLLOW THE MODEL** on, the panel opens on each call.

#### SHOW CHECK

Once the bridge has been used in a session, or the project gives a song a scene, SHOW CHECK warns:

- `td-not-connected` — TouchDesigner does not answer, so nothing tells whether its scenes are the show's. It still plays what it holds.
- `td-bake-stale` — a song's scene is older than its lanes.
- `td-bake-incomplete` — the last bake of a song left linked lanes out, so its scene plays without them.
- `td-song-not-baked` — a song with a scene that TouchDesigner does not hold.
- `td-stray-scenes` — TouchDesigner holds scenes of songs no longer in the set list (a problem when one would play in a set-list song's time): REMOVE them, or BAKE ALL.
- `td-scene-missing` — TouchDesigner lacks a scene COMP or a linked parameter.
- `td-scene-overlap` — a song's scene COMP holds another song's scene COMP, so switching the outer one off can black out the scene inside it (a problem, read from the songs' scene COMPs in StruKture, so it shows with TouchDesigner away too, and from what TouchDesigner reports while it answers): give each song a COMP of its own.
- `td-bindings-outside-scene` — lanes drive operators outside their song's scene COMP, which TouchDesigner may not cook or show while the song plays (a problem, read from StruKture's own links, so it shows with TouchDesigner away too, and from what TouchDesigner counts while it answers): move those operators inside the scene COMP and LINK the lanes to them.
- `td-gpu-hot` — TouchDesigner's graphics card runs at its limit: load 90 % or more, VRAM 90 % or more of the card's, or 85 °C or more (as the title bar shows it in red). The show output can drop frames: let TouchDesigner unload scenes that do not play, lighten the heaviest scenes, or cool the computer.
- `td-no-timecode` — the component waits for timecode StruKture does not send: it reads Art-Net and Art-Net timecode out is off (or no Generator runs), or it reads LTC or MTC and every TIMECODE OUT is off. A new project starts with them off. **TURN ON ART-NET TC OUT** switches Art-Net on from SHOW CHECK; for LTC or MTC it opens Settings › TIMECODE. Quiet while another device is the show's clock, as the title bar is.
- `td-not-locked` — StruKture sends timecode, but TouchDesigner is not locked to it (FREEWHEEL, LOST, or on its own clock).
- `td-times-differ` — TouchDesigner starts or ends a scene at another time than the set list: SEND TIMES.
- `td-show-rate` — TouchDesigner's Show Rate is not the set list's timecode rate: set SHOW RATE in TouchDesigner, press MATCH, then BAKE ALL.

#### When something is off

| What you see | What to do |
|---|---|
| *TouchDesigner at 127.0.0.1:47940 did not answer … is the Strukture Timeline's Server on?* | Open the project with the component and switch on **Server** (Link page). Check HOST and PORT. For another computer: **Network** All Adapters with a PIN, and that computer's firewall letting TouchDesigner through. |
| *TouchDesigner listens on all adapters: enter its PIN* | Type the component's PIN in ⚙ CONNECTION — on this computer too. |
| The component cannot listen on 47940 | Another program has the port. Close it, or give the component another **Port** (Link page) and type it in PORT. |
| Status: *Timecode is 25 fps but the set list is 30 fps.* | Run the timecode at the set list's rate. StruKture's TIMECODE OUT sends at the project's. |
| Status: *Set Timecode OP (Clock page)…* | Point Timecode OP at the LTC In, MIDI In, DMX In or Timecode CHOP that reads the show timecode. |
| The title bar says **LOST** or **FREEWHEEL** while the show plays | TouchDesigner gets no timecode: check the CHOP, its input and StruKture's TIMECODE OUT. SHOW CHECK warns too. |
| *… start at the same Start TC; the newest bake drives* | Give each song its own TC offset in the set list, then SEND TIMES. |
| A parameter shows REFUSED, or Status says *… is not driven* | TouchDesigner cannot key it: a text or pulse parameter, or one in expression, export or bind mode. Free it in TouchDesigner, or link the lane to another parameter. |
| STALE straight after a bake | The lanes changed while it baked, or the read-back did not match. BAKE again. |
| INCOMPLETE after a bake | A linked lane names an operator or parameter TouchDesigner cannot take; the inspector says which and why. Fix it in TouchDesigner, or LINK the lane again, then BAKE. |
| BAKE says *show is running — click again* | TouchDesigner plays the show. Bake when it is stopped (or held), or click BAKE NOW if a dropped frame now is acceptable. |
| SET THUMBNAIL or PREVIEW IN TD is refused | Stop the show timecode first; TouchDesigner never disturbs a running show. |
| *TouchDesigner plays at 60 fps, the show is 30 …* | Set SHOW RATE to the set list's rate on the component's SETTINGS › CLOCK, press MATCH, then BAKE ALL. |
| MEASURE LATENCY: *the readings spread over … ms* | The timecode TouchDesigner reads is not steady: look at its GLITCHES and dropouts (an LTC audio buffer of 0.05 s or more), then measure again. |
| Scenes run a little behind or ahead of the sound | MEASURE LATENCY while the show plays, then SET. |
| Status: *… could not write its sidecar …* | The scene plays, but its file beside the project was not written: close whatever has it open, or save the project, and BAKE again. |
| Status asks to save the project | Save it in TouchDesigner, so the bakes are kept beside it and survive a restart. |
| OPEN IN TOUCHDESIGNER: *TouchDesigner is not installed on this computer* | Install TouchDesigner, or open the project in TouchDesigner yourself. |
| TouchDesigner opened, but the panel keeps saying *Load strukture_timeline.tox …* | The project has no Strukture Timeline component, or its Server is off: GET COMPONENT, drag the `.tox` in, switch Server on and save the project. |
| *This Strukture Timeline is too old to take the set list* | GET COMPONENT, load the new `strukture_timeline.tox` into the project in place of the old one, save, and CONNECT again. Until then scene COMPs set in TouchDesigner do not come back to StruKture. |
| A set-list row says *contains the scene of …* or *inside the scene of …* in red | That song's scene COMP holds another song's, or sits inside one. TouchDesigner switches a scene COMP off while its song does not play, which can black out the scene inside. Give each song a COMP of its own, side by side, then BAKE them. |
| A song's scene COMP changed by itself, marked **from TD** | Someone gave it that COMP in TouchDesigner after StruKture's own choice reached it; its lanes moved along. Keep it and BAKE the song, or Ctrl+Z in the song for the one before. |
| ADD SCENES FOR ALL SONGS: *Scenes Root is not a COMP* (or another refusal) | Set the component's **Scenes Root** to a COMP (and **Template COMP** to one outside it), then ADD SCENES FOR ALL SONGS again: songs that got one are skipped. |

### BLENDER BRIDGE — Blender follows your lanes [0.72.0]

**BLENDER BRIDGE** (CONNECTIONS & OUTPUT › BLENDER BRIDGE) links StruKture with **StruKture Link**, the StruKture add-on for Blender, on this computer or on another one. A lane drives a value in your scene: where an object is, a light's power, a camera's focal length, a material's colour. With **TEST LIVE** on, the scene moves with the music and with every change you make to a lane. **BAKE** writes the lanes into Blender as keyframes, puts the song in Blender's sequencer and sets the timeline to it, ready to render.

You can work from either side. The panel in StruKture and the **StruKture** tab in Blender have the same buttons, and each shows what the other one did. Keys are edited in one place, KEYFRAMES: change a lane, then bake again. StruKture and the add-on never save your `.blend` file.

The BLENDER BRIDGE and the [UNREAL BRIDGE](#unreal-bridge--unreal-engine-follows-your-lanes-over-the-network-0410) are separate connections. Both can run at once.

#### Install StruKture Link in Blender

You need Blender **5.2** or newer. Checked with 5.2.1 LTS and 5.3.0 on Windows.

1. In StruKture, open **Settings › BLENDER BRIDGE** and press **📁 REVEAL ADD-ON**. Explorer opens `Helpers\blender` with `StruKture_Link_Blender.zip`. For a Blender on another computer, copy the zip there.
2. In Blender, open **Edit › Preferences › Get Extensions**, press the small arrow at the top right and choose **Install from Disk…**. Pick the zip. Leave it zipped.
3. In the 3D view press **N** to open the sidebar, and click the **StruKture** tab.

To update it, install the newer zip the same way over the old one. Your links stay: they are saved in your `.blend` file.

#### Connect

**On this computer:** press **SWITCH ON** in the BLENDER BRIDGE panel, once. Blender connects by itself within a few seconds, and again whenever both programs run. There is no code to type. The switch stays on for this computer.

**From another computer:**

1. In StruKture, open **Settings › BLENDER BRIDGE**. Under **A BLENDER ON ANOTHER COMPUTER** choose the **Network** that computer is on.
2. Press **COPY** beside **Bridge token**.
3. In the other Blender, open the **StruKture** tab, open **Connection** and paste the token under **StruKture on another computer**. It finds this computer by itself. If it does not, type the **Address** and the port that **Reach it at** shows in StruKture.

You paste the token once: Blender keeps it in its preferences. When Windows calls the network **Public** on StruKture's computer, its firewall may keep Blender out; set the network to Private there.

When two Blenders are connected, one of them drives the panel. The other one follows the song and the lanes and says **Another Blender drives the panel**; **TAKE OVER** in its tab swaps them.

#### What the StruKture tab in Blender shows

| Part | What you see |
|---|---|
| The song | Its name, playing or paused, the show timecode, the time in the song as a bar, the BPM, and the bar and beat |
| **TEST LIVE**, **BAKE** | The two buttons, and what the last bake did |
| **Lanes** | Every lane of the song with its value as a bar: `0.50 → 1.5 m` is the lane at 0.50 and the value it gives in Blender. The dot is filled for a lane that drives something. Click a lane to see what it drives, or why it does not |
| **Moods** | Each mood and how far up it is. Moods that are up are part of what Blender plays and bakes |
| **Connection** | Which StruKture it is connected to, how well the clocks agree, the last things that happened, and the token for another computer |

#### Link a lane to a value

**From Blender:** right-click almost any value: a number, a slider, a color channel, a switch.

- **New StruKture lane…** makes a lane for it in StruKture's active song. You can change its name and its range: **At 0** is the value when the lane is at 0, **At 1** when it is at 1. The lane starts with one key where the value is now, so nothing jumps.
- **Link to a StruKture lane…** links it to a lane you already have. Search the list and pick one.
- **Unlink from StruKture** undoes that. The lane keeps its keys.

For a lane you already have, you can also pick it under **Lanes**, select an object, and press **LINK TO SELECTED**. A lane drives one value, and a value follows one lane. The range of a link you made is edited under **Lanes** (**At 0**, **At 1**).

**From StruKture:** **READ SCENE** under **NEW LANES** lists the objects of the open scene and their values. Tick the ones you want, change the range if you like, and press **NEW LANES**. Ctrl+Z takes them back.

A lane's name can be the link. `Lamp › Light › Power [0..1000]` drives the power of the object *Lamp*, from 0 to 1000 W. So a lane with that name works in every song, and in every file that has a *Lamp*. Links you make by right-click hold when you rename the object or the lane, and carry over to other songs with a lane of the same name.

Angles are in degrees, and lengths in the unit Blender shows. Whole numbers are rounded; a switch is on from 0.5 up. A lane without keys leaves its value alone until you draw the first one. **A value with a driver** cannot take a lane, because the driver sets it again at once; the panel says so.

#### TEST LIVE

Turn **TEST LIVE** on in either program and press play. The scene follows play, pause, seek, loops and the tempo slider, and shows every edit of a lane or a mood at once. Blender's own timeline stays where it is.

- **Off, every value goes back** to what it was before.
- **Saving in Blender is safe.** The file gets the scene's own values, not the ones being played.
- **If the connection drops**, the scene holds still for 10 seconds, then goes back. When StruKture is back in time, it plays on.
- While Blender renders, nothing is moved.
- It plays the scene in Blender's main window. Open another scene there, and the first one has its own values again.

The panel shows how many lanes Blender applies and how far it is from what the speakers play. Blender draws as fast as the scene lets it; a heavy scene shows fewer pictures, on time.

#### BAKE

1. Choose **FPS**: **PROJECT** is TIMECODE's rate. Use the rate your video will run at.
2. Choose **START**: **SONG** puts the start of the song on frame 1. **TIMECODE** puts it on the frame that TIMECODE OUT gives the song's TC OFFSET. Blender's timeline ends at frame 1,048,574, so at 30 fps a song that starts after about 9 h 42 min has to be baked from **SONG**; the bake says so.
3. Leave **INCLUDE AUDIO** on to have the song in Blender's sequencer, in time with the keyframes. The file goes into a `StruKture audio` folder beside your `.blend`.
4. Press **BAKE**.

You get a few keys you can edit in Blender, shaped like the ones in StruKture, not one key on every frame. Each lane is measured on every frame before anything in your scene changes; **worst error** in the report is the largest difference found. If a few keys cannot follow a lane exactly, that lane gets a key on every frame, and the report says so. The scene's frame rate and range are set to the song, and its playback is set to follow the audio.

**One Ctrl+Z in Blender takes the whole bake back.** If something in the scene stops the bake, nothing is changed. Saving the file is up to you.

**Keyframes that are there already** are not replaced without asking. If a linked value has keys you made or changed in Blender, or the scene holds the bake of another song, both programs show the question: **REPLACE** writes over the keys of the linked values, **KEEP** leaves everything as it is. Baking the same song again needs no question when nobody touched the keys.

When you change a lane after a bake, the panel says **the lanes changed since: BAKE again**, and SHOW CHECK tells you too.

One Blender scene holds one song. For another song, use another scene or another file.

#### If something does not work

| What you see | What to do |
|---|---|
| Blender says **NOT CONNECTED** | Press **SWITCH ON** in StruKture's BLENDER BRIDGE panel. The line under it in Blender says what it is waiting for |
| It says the token is wrong | Copy it again from **Settings › BLENDER BRIDGE**. On this computer clear the token under **Connection**: it is not needed |
| There is no **StruKture** tab | Press **N** in the 3D view. If it is still missing, look for StruKture Link in **Edit › Preferences › Add-ons** and tick it |
| A lane says **NOT FOUND** | The object is not in the open file, or has another name. Right-click the value in Blender and choose **Link to a StruKture lane…** |
| A lane says **PROBLEM** | Hover it: a driver sets the value, another lane drives it already, or the value is gone |
| **TEST LIVE** is on and nothing moves | Press play. Check that lanes say **OK** and have keys, and that Blender is not rendering |
| Right-click shows no StruKture entries | Blender cannot animate that value, or it belongs to a linked library file |
| The bake left out a lane | The report says why. The lane has no keys, the value's keyframes are linked from another file, or two objects share one action: in Blender, make the action a single user |
| **Not baked: Blender is rendering** | Bake again when the render is done |

**What it does not do:** there is no video from Blender into StruKture; render the file, or play the baked scene. The loudness of the song or a stem reaches Blender only through a lane.

**For your own tools:** the messages are described in `BLENDER_BRIDGE_PROTOCOL.md`, beside the zip in `Helpers\blender`.

## 11. Client files with timecode [0.11.0 – 0.11.3]

Clients often deliver a stereo file with the music on one channel and LTC timecode on the other. StruKture handles that end to end:

1. When a stereo song is first activated or imported, both channels are checked for LTC. If one side carries it, the other side becomes the song's music channel (unless you chose one) and the **TC offset is read from the timecode**. The LOG says what it found. You can also set L / R yourself and use ⋯ › **Read timecode (LTC)**.
2. Analysis, playback and stems use the music side only. If stems were made earlier from the stereo mix, the menu shows REDO · CHANNEL and GET LYRICS re-separates them first.
3. With PER-SONG LightAct targets and FOLLOW on an MTC / LTC / Art-Net engine, house timecode picks the song, keeps the playhead on it, and plays the right LightAct timeline. A song change stops the previous song's timeline and starts the new one; pause only ever goes to the timeline that is running [0.17.16]. A song you paused keeps its picture in LightAct until another song or a filler plays, and is stopped then, so it does not cover the new one [0.69.1]. Over OSC StruKture cannot see LightAct's other timelines: the ones that stand on Pause since the project opened stay drawn, so set their **On open** to **Stop** in LightAct, or drive the row [over the API](#lightacts-api-see-and-play-each-songs-timeline-0690), which stops them [0.72.2]. When LightAct chases timecode instead (a Timeline Group on ENG 1's Art-Net / MTC out or the house LTC), switch **TC CHASE** on its row: every transport message to it is muted, because a play, pause or cue that reaches a chasing timeline puts LightAct into Ignoring TC [0.17.17]. ▾ TIMELINE on a song in the PER-SONG list shows that timeline's action addresses (as in LightAct's Control by OSC window) and its **cue triggers**: a LightAct cue id (CueX.CueY.CueZ) and a song time, fired once as the playhead crosses it [0.17.18].

With PER-SONG on, the timeline segment is the song's name as an address token unless you type one (*Bend and Break* → `/la/playctrl/timeline/bendandbreak/play`; the `_TC_…` suffix is dropped) [0.17.20]. The addresses in that table are editable per song, as in LightAct's window: type over one you renamed in LightAct, clear it to stop sending that action, ↺ restores the one built from the timeline number [0.17.19]. The full LightAct recipe — receiver, Control by OSC, one timeline per song, and timecode chase for position — is in `docs/LIGHTACT.md`.

**LightAct transport address check** [0.26.0]: after reading a saved `.la`, LIGHTACT BRIDGE compares the enabled per-song PLAY / PAUSE / STOP addresses with the timeline's saved OSC bindings. Renaming a timeline may leave its old addresses in LightAct. A warning shows what StruKture sends and what LightAct listens on; edit the per-song addresses in Settings to match. The warning updates as you edit. No binding is re-aimed automatically, and TC CHASE destinations do not need transport messages.

### Chasing live LTC from an audio input [0.17.0]

House timecode on a cable (an Audio4c input, a spare interface channel, the LTC side of a client's return feed) drives the transport directly:

1. **Settings › AUDIO**: choose the interface as the input device and enough **Input channels** to include the LTC one. **Settings › TIMECODE › LTC input channel** is **auto** by default [0.17.10]: every input is decoded and the one that carries timecode wins (the LTC line says `input 2 (auto)` and shows each input's level); pick a number only to pin an input.
2. **TIMECODE panel**: **+ ADD INPUT › LTC (audio in)**, then switch **FOLLOW** on on its tile. If the capture is not running, StruKture arms it for you (the LOG says so); the REALTIME panel's CAPTURE button is the same capture, so lanes and LTC share one input stream.
3. When timecode plays, the LTC IN tile shows LOCKED and the incoming timecode, its line reads `ch 2 of 4 · Audio4c · 30 fps · 01:00:12:05 · level 62%`, and the song whose **TC offset** range covers the incoming time starts and stays on it. When the timecode stops, the tile shows STOPPED within about two frames, the transport pauses and the playhead is parked on the frozen value [0.17.1 – 0.17.2]; when it restarts, playback resumes from the new position. FOLLOW learns your rig's seek-to-audio latency after the first corrections and then holds the incoming frame (re-alignments show in the LOG with the error they fixed). Pausing the transport by hand while it chases holds the chase where you paused [0.17.3]; press play to chase again, or stop and restart the timecode.

**Set the engine's rate to the incoming timecode's rate.** Timecode strings are read at that rate on both sides — the cable and the song TC offsets — so `01:00:00:00` on the cable starts the song whose offset is `01:00:00:00`. The rate measured from the signal (23.976 · 24 · 25 · 29.97 · 29.97 DF · 30) shows in the LTC line; if it differs from the engine's setting the engine says so (`LTC measures 29.97 fps but the engine is set to 30`). Level and polarity do not matter as long as the feed is healthy — aim for 20–50 % on the LTC line's level readout; under 5 % it says LOW LEVEL and frames start to drop — but the LTC must be alone on its channel: it cannot be decoded from a channel that also carries music. NO CAPTURE means the capture is not running; NO SIGNAL means the capture runs but nothing decodes on that channel, so check the channel number and the Input channels count. A stop is the signal going flat (a run of exact digital zeros shorter than 300 ms — a capture underrun — does not count; a longer one is a muted or stopped digital source and reads as a stop about 0.4 s in [0.17.15]); a feed that keeps switching but cannot be read for 4 s reports `LTC present but unreadable` — raise its level. Frames are timed by the audio clock, so a capture driver that delivers audio in lumps cannot make the chase re-seek [0.17.12].

---

## 12. Models over MCP [0.10.0]

**Settings › MCP › MCP server** starts a local MCP server so Claude Desktop, Claude Code, Codex or any MCP client can read and build the show with you: get_project, activate_song, get_song (bpm, sections, drum counts, energy, and the song's saved BPM / BEAT GRID whether or not it is the active song [0.24.2]), get_lyrics, time_lyrics (TIME TO VOICE for a song's lyrics) [0.37.1], export_lyrics (the words and lines CSVs, the Notch / TouchDesigner readers and the ready visualizers — Lyric Visualizer.toe and Lyric Visualizer.dfx — into the song's Lyric Visualizer folder, as CSV WORDS / CSV LINES write them) [0.47.0, 0.47.1, 0.48.0], timecode_out (TIMECODE OUT: read it, switch LTC / MTC / Art-Net and their settings; ltcDevice "StruKture TC Out", mtcOutput "StruKture MTC") [0.38.0, 0.38.1], get_timecode_health (the TIMECODE panel's IN SYNC and 100 % SPEED dots, per output — a read) [0.40.0], get_show_check (SHOW CHECK's verdict and findings) [0.39.0], get_decks / adopt_cues (the decks DECK SYNC sees; the DJ's rekordbox cues into a song) [0.40.0], arm_deck (ARM a song on a deck slot, DISARM, ARM FROM SET LIST, AUTO ARM — get_decks reads each slot's arm) [0.59.10], get_decks packets (the mixer's packets on the DJ network and the bytes that moved — to find its fader levels) [0.59.11], get_reaper_file / import_reaper / export_reaper (the REAPER round trip) [0.40.0], get_ableton_set / import_ableton (an Ableton Live Set into the song bounced from it) [0.53.0], import_live_set (a whole Live Set, its songs rendered from its own audio) [0.54.0], cues (get / add / delete), notes (get / add / delete), keyframes (get / set), transport (play, pause, stop, seek, loop), set_tempo (the TEMPO slider) and set_mood (a MOODS fader) [0.41.0], routes (get_routes, set_route, add_route, remove_route; set_route and add_route take a route's GATE, add_route makes MIDI NOTE routes, set_route_override sets a LIVE OVERRIDE and get_route_values reports gate and override [0.42.0]), set_order, log. Models can add and remove routes (add_route / remove_route) [0.29.0]; their rows are ordinary routes and the LOG marks them (mcp). **set_keyframes** keeps every key one call sends — a cut, a 1/32 pattern — leaves out keys outside the song and counts them, and writing back exactly what get_keyframes returned changes nothing (no undo step) [0.23.1].

Several models can connect at once; their edits appear in the panels and undo like your own. The tab shows ready-to-paste configuration for each client with COPY buttons; the bundled `Helpers\strukture_mcp.py` is the server they launch, and it finds the running app through a discovery file with a per-session token (written to both `%APPDATA%` and `%LOCALAPPDATA%\StruKture\mcp.json` [0.17.3]; the **Discovery file** row says where, or why not). Step-by-step setups for Claude Desktop, Claude Code, Codex, Cursor, Windsurf, Cline / Roo, Gemini CLI, LM Studio, Ollama / Open WebUI, Python agents and raw TCP scripts are in [docs/MCP_SETUP.md](MCP_SETUP.md). `STRUKTURE_MCP_PORT` / `STRUKTURE_MCP_TOKEN` in the environment pin the port and token for scripted rigs.

**SHOW CHECK over MCP** [0.39.0]: `get_show_check` — the SHOW CHECK verdict (OK / NEEDS ATTENTION / NOT READY) and every finding with its area, how bad it is, what goes wrong on stage, its songs, routes or engines and its fix as a show target — pass it to `show` and the fix comes into view; where an MCP write tool does the same, the finding names it. It is read-only: the fix buttons stay the operator's, a model never presses them. `refresh: true` checks again now, the slower reads too; otherwise it gives the last result, checked again when it is older than 35 s. `notChecked` says what could not be judged now, and why. With FOLLOW THE MODEL on, the first call opens SHOW CHECK; a model that keeps reading it does not bring it forward again. If the MCP server itself is down, only the SHOW chip can say so. Tip: before doors, ask the model to read `get_show_check` and walk you through each NOT READY item. See [SHOW CHECK](#show-check--is-the-show-ready). Its `machine` block holds this computer's readings — CPU, each drive the show writes to with its free space, StruKture's pauses and the engine's answer times, the capture's gaps, LTC OUT's and ESSENTIA's load [0.40.0].

**ESSENTIA over MCP** [0.35.0]: `essentia_status` reads LISTEN, every feature's live value, the active song's analysis, ANALYZE ALL's progress and each deck — the song it plays, whether its values come from ESSENTIA or the player (PLAYER FALLBACK), its key, tempo and values now [0.35.5]; `essentia_listen` switches LISTEN; `essentia_analyze_song` runs ANALYZE SONG and waits for it; `essentia_analyze_all` [0.35.1] starts ANALYZE ALL; `essentia_song_values` hands a song's curves over as numbers, scaled as ROUTING reads them, to write KEYFRAMES from; `essentia_settings` changes the settings (`deckFallback` switches PLAYER FALLBACK). With FOLLOW THE MODEL on, the ESSENTIA panel opens on each call that changes something, and on a model's first read; a model polling `essentia_status` after that moves nothing [0.41.0].

**DECK HISTORY over MCP** [0.37.0]: `deck_history` reads the tracks the DJ played, newest first — when, the deck, title, artist, album, genre, key, BPM, length, how long it played, kept, saved — with `search`, `keptOnly` and `limit`, and the AUTO CLEAR setting. With FOLLOW THE MODEL on, a model's first `deck_history` opens the DECK HISTORY panel; reading it again moves nothing [0.41.0].

**DECK SYNC over MCP** [0.40.0]: `get_decks` reads the decks — each player's track, playhead, pitch, PLAY / ON AIR / MASTER, how many rekordbox cues it sent and the set-list song it plays. With `player` and `cues: true` it also reads that deck's cues as the player sends them. `adopt_cues` does what ADOPT CUES does — from a deck (`player`) into the song it plays, or from the rekordbox XML (`from: "xml"`) — as one undo step in that song and one LOG line; the song that is playing needs `whilePlaying: true`. With FOLLOW THE MODEL on, the first `get_decks` opens DECK VIEWER; `adopt_cues` opens CUE SHEET on the first cue it changed, or SET LIST on the song when it is not the active one.

**REAPER over MCP** [0.40.0]: `get_reaper_file` reads what an import would do, without changing anything; `import_reaper` brings a `.rpp`, a marker / region CSV or a `.mid` on this computer into a song (one undo step, one LOG line; the playing song needs `whilePlaying: true`); `export_reaper` writes the three files into the song's Reaper folder (a song with no library folder yet is refused — Export for REAPER in its ⋯ menu asks where to save). With FOLLOW THE MODEL on, an import shows CUE SHEET (the active song) or SET LIST (another song).

**Ableton Live Sets over MCP** [0.53.0]: `get_ableton_set` reads a `.als` — its locators, tempo and tracks — and what an import would do for a song, without changing anything; `import_ableton` brings it into the active song (one undo step, the TC offset in it, and one LOG line). See [Ableton Live Sets](#ableton-live-sets--a-songs-tempo-sections-cues-notes-and-automation-0530).

**TIMECODE OUT health over MCP** [0.40.0]: `get_timecode_health` reads the TIMECODE panel's IN SYNC and 100 % SPEED dots for each output, with what each found and why — StruKture's side only, unless an input engine reads StruKture's own output back. It is passive: polling it changes nothing. With the window minimised each read judges one sample, so an output past 40 ms in it reads red. The first call opens TIMECODE with FOLLOW THE MODEL on; a model polling it after that brings nothing forward [0.41.0].

**Notch over MCP** [0.34.0]: `notch_status`, `notch_inspect`, `notch_link_lanes`, `notch_prepare`, `notch_live`, `notch_bake` and `notch_render` do what the NOTCH BRIDGE panel's buttons do, through the panel itself — with FOLLOW THE MODEL on, the panel opens on each call that changes something and on a model's first `notch_status` [0.41.0], and every call is a LOG line. Replacing a `_WORK`, `_BAKED` or rendered file needs `replace: true`, which a model should only pass after asking you. `notch_bake` takes `precision` (`standard` or `fine`), as BAKE's PRECISION [0.41.0]. `notch_export_osc` [0.64.1] is CREATE NOTCH PROJECT: with `preview: true` it only says how many messages there are, how many routes it would copy to Notch and how many KEYFRAMES lanes would get one, which a model should tell you first. `lanes: false` leaves the lanes without a route out, as switching **also send … lanes** off does.

**Unreal over MCP** [0.41.0]: `unreal_status` reads the UNREAL BRIDGE — the bridge, the Unreal that drives the panel and its clock, the ones watching, TEST LIVE, the bindings, the moods that are up, a bake running and the last report; `unreal_inspect` reads the open level's actors and keyable properties; `unreal_link_lanes` is CREATE LANES (one undo step); `unreal_live` switches TEST LIVE; `unreal_bake` asks Unreal to bake and waits for its report; `unreal_open` is OPEN IN UNREAL (the active song's last bake unless `assetPath` names another sequence). `set_mood` moves a MOODS fader (a mood by its name or id, 0–1) and `set_tempo` the TEMPO slider (50–150 %), as the fader and the slider do — no undo step, each call one LOG line; while the song plays, a TEMPO change adds the transport's own line, as the slider does: `TEMPO 110 % @ 0:50.20` (the new speed and where it took effect — the music never stops for it, so there is no stop or play line) — so a model can check what Unreal does with them. DECK SYNC's pitch stays the DJ's: no tool moves it. Replacing a Level Sequence needs `replace: true`, which a model passes only after asking you. A model cannot switch the bridge on, change its network or port, or read its token — that stays yours, in Settings › UNREAL BRIDGE. With FOLLOW THE MODEL on, a write opens UNREAL BRIDGE at the row it changed (`unreal_open` at BAKE), `set_mood` opens MOODS and `set_tempo` brings the LOG (the slider is in the transport bar, always on screen); a model's first read opens the panel once, and after that its reads move nothing.

**Blender over MCP** [0.72.0]: `blender_status` reads the BLENDER BRIDGE, the open file and what each lane drives; `blender_inspect` lists the scene's objects and the values that can take a lane; `blender_link_lanes` is NEW LANES, `blender_live` TEST LIVE, `blender_bake` BAKE. Keyframes that are in Blender already are replaced only with `replace: true`, after the user agreed. A model cannot switch the bridge on, change its network or read its token.

**Lanes for any bridge over MCP** [0.41.0]: `get_lanes_feed` gives a song's lanes exactly as StruKture plays them — timing (the beat at 0 s, the tempo ranges), every lane with its stored name ("" when it has none), its default mode, its keys with every mode spelled out, each parameter group with its constants and ranges, and the mood stack in order — the client applies the moods itself, as StruKture does. With `baked: true` it also gives the keys with the moods that are up baked in (and whether that is exact), what BAKE bakes; that takes much longer to build after a mood fader moves, so a client asks for it when it bakes, not in a poll. It carries a version: send it back and an unchanged feed says so, so a client can poll it twice a second. With no song named it reads the song `get_transport` names — the one playing, or the one loading — not the one highlighted in the set list. `get_moods` reads the moods in the order they apply and which lanes they reshape; `lane_values` reads every lane at one moment, as keyed and as the moods shape it. They are reads for models and programs on this computer: Unreal on another computer gets the same lanes through the UNREAL BRIDGE.

**Faster, steadier MCP** [0.41.0]: every MCP call answers about 100 ms sooner and one connection carries any number of requests; `get_transport` adds `heardSec`, `wallSec`, `rate`, `durationSec`, the position at full precision and `loading` (true while a song is being switched in — its audio is in, its analysis and lanes are not yet; `song` names that song then; a song whose analysis fails ends it at once); `get_keyframes` adds `storedName` and `smooth`; `get_song` adds `beatDurAt0`; `timecode_out` adds `fpsRational` and `df`; a model or program polling a read keeps one LOG line — per client and tool, updated where it stands. A read never opens the LOG, and a model polling a read opens its panel only the first time; a read sent with `quiet: true` (StruKture Link polling for itself) changes no view at all, and `get_guide` opens the USER GUIDE at the section a model reads, at most once a minute per section. `set_keyframes` refuses a malformed bend (`bend:` takes a plain decimal); the factory Unreal rows in Settings › OSC & NETWORK and TRANSPORT moved from port 8000 (Unreal Editor's own MCP server) to 8100, and a row for an Unreal Editor on this computer (127.0.0.1) was added; both are off.

**PERFORM and the WEB REMOTE over MCP** [0.44.0]: `perform` is PERFORM's BLACKOUT (`{action: "blackout", on: true}` holds every output at zero, `on: false` releases it) and PANIC (`{action: "panic"}`, whose answer says `blackout: true` when it switched BLACKOUT on too [0.64.0]) — a write like any other: a LOG line, refused on a STANDBY. A model calling with `quiet: true` now moves no view for a write either (before 0.44.0 only a read stayed quiet): no panel opens and the LOG is not raised. The WEB REMOTE's phones press through the same layer, always quiet, and each press is a LOG line under `mcp` that ends with *— WEB REMOTE · <phone>*; a model never reaches Settings › WEB REMOTE — it cannot switch the remote on, read the PIN or the phones, or send a phone alert.

**BACKUP over MCP** [0.43.0]: `get_backup_status` reads the pair; a model can never TAKE OVER, RECLAIM, switch BACKUP on or read the token, and on a STANDBY every write is refused. It answers which computer is LIVE and which stands by, this computer's designation, role, term and whether it is ARMED, the other computer as this one hears it (its name, version and build, when it was last heard, its paths and page rate), how far the STANDBY's copy has come, the versions, the last takeover and RECLAIM, and the readiness list Settings › BACKUP shows — never an address, and of the token only its last four characters. On a STANDBY every write tool answers *this computer is STANDBY (BACKUP) — model writes go to the LIVE computer; get_backup_status says which one is LIVE*; `show` and `log` still work. With FOLLOW THE MODEL on, a model's first `get_backup_status` opens Settings › BACKUP. `get_show_check` carries the pair beside `machine` while BACKUP is on. See [BACKUP STRUKTURE](#backup-strukture--a-second-computer-takes-over-0430).

**FILLER slots over MCP** [0.58.0]: `get_fillers` reads the fillers — each one's loop, BPM, DEFAULT, routes, lanes, moods and the start / stop address each TRANSPORT app gets — and the one running with its clock (what it follows, its BPM, bar and beat). `add_filler` is **+ FILLER**. `set_filler` is a filler's ⋯: its name, bars, BPM, `default: true`, `moods: "take"` or `"clear"`, `cue: {app, address}` and `value: {app, value}`. `remove_filler` takes one out with its routes; running, the show goes back to the song before it. `start_filler` punts (none named = the DEFAULT), and `back: true` goes back to the song. `set_filler_fallback` is DECK SYNC's FILLER chip. `activate_song` on a filler starts it too, and `get_project` lists fillers with their loop. Each write is a LOG line. With FOLLOW THE MODEL on, SET LIST opens at the filler, `start_filler` opens PERFORM and `set_filler_fallback` DECK SYNC. While a filler is the active entry (running, or stopped by PANIC), the MCP's `transport` play, stop, seek and loop are refused with the reason — a filler has no song to play, no playhead to move and no loop points — and so are `add_cue` and the grid tools (`set_tempo_map`, `set_grid_offset`, `align_grid`); `activate_song` goes back to a song (while the filler runs, `start_filler` with `back: true` does too). See [FILLER slots](#filler-slots--punt-when-a-track-has-no-visuals-0580).

**The guide, for models too** [0.33.2]: this guide ships inside the app — **+ PANEL › HELP › USER GUIDE** (also **Help › User Guide** and About › USER GUIDE) shows the guide of the version you run, offline, with its own chapter list and search; **ONLINE ↗** in its header opens the newest one on GitHub. A model reads the same guide with **get_guide**: a topic (`{ "topic": "resolume live" }`) gives the best sections with their ids and the panels they name, a section id gives that section whole, and no arguments give the contents. Every model that connects is told to read it before walking you through a panel or a workflow, so it follows the guide of your version instead of what it remembers. Like every call it is a LOG line, and with **FOLLOW THE MODEL** on the USER GUIDE panel opens at the section the model is reading, so you read along; `show { "guide": "<section id>" }` opens it anywhere.

---

**Timing and tools for TouchDesigner** [0.31.0]: `get_song` gives the lanes' beat length and BPM exactly (not rounded) and the song's audio file; `get_route_values` says what each route carries now, what it last sent and how long ago; `update_move` / `delete_move` change or remove a saved move instead of piling up `… v2`, `… v3`; `run_generator`'s preview returns the keys and the lane before and after, so a setting can be judged without applying it; `show {route}` flashes a ROUTING row and `show {move}` selects a move in MOVE LIBRARY. With FOLLOW THE MODEL on, the LOG comes into view when a model writes (opened small in the bottom-right corner when it is closed); a read never opens or raises it [0.41.0].

**KEYFRAMES' range tools, and notes → lanes** [0.59.5]: what the RANGE menu and the notes lanes' menu do, a model does with the same code — one undo step each, the same LOG line:

- **keyframe_move**: `repeat` (REPEAT ON EVERY <SECTION>: a span copied onto the other sections of its family, or onto cues), `loop` (LOOP until the section's end, the song's end or N times — Loop I → O is `span: "loop"`), `stutter`, `chase` (the lanes after the first play its keys a step later; or a parameter's components) and `freeze`. The lanes are named (`lanes: ["Wash", "Strobe"]`), and so is the span: `from` / `to` beats, a `section` (its index, or its name), `span: "loop"` (the loop's I → O) or `span: "keyframes"` (the range you drew). `options` are the panel's choices (ALIGN, FIT, LOOP MODE / UNTIL / N TIMES, STUTTER SLICE / TIMES, CHASE STEP / ORDER) — a call never changes the panel's own. `preview: true` says what it would write (lanes, keys, the LightAct export cost, the section families REPEAT can copy onto) without writing. Your KEYFRAMES range and key selection are never changed by a model.
- **notes_to_lanes**: SIGNAL NOTES lanes → KEYFRAMES lanes, as Send to KEYFRAMES does (`lanes` by name or index, or `all: true`); a lane sent again has its keys replaced.
- **midi_to_notes**: MIDI → NOTES — the song's bass notes and drum hits as notes on MIDI· lanes.

**CURVE LAB over MCP** [0.64.0]: what you drag out of CURVE LAB onto a KEYFRAMES lane, a model does by name — the same keys, one ⌘Z for all the lanes, the same LOG line:

- **get_curve_lab**: the behaviours and what each does, the source lanes as you have them set, the easings, the shapes (recipes, note shapes, your ★ presets and the show's ☆ ones) and the BLEND LAYER. It only reads.
- **apply_curve**: a **behavior** baked into keys (`{ lane: "ENERGY" }` as that lane is set in CURVE LAB, or with its own behaviour, easing, event shape, MIN / MAX, detail and blend layer), or a **shape** by name (`"Punch"`, `"easeOutCubic"`, `"★ My hit"`), a **bezier** or **points** of the model's own, stamped once over the span up to `peak`. The lanes are named, or a `parameter` (all its components); the span is `from` / `to` beats, a `section`, `span: "loop"` or `span: "keyframes"`. With `keys` (beats of keys) instead of a span, the segment each key starts takes the easing or ramp between its own two values, as the dialog's SHAPES do. `preview: true` says what it would write, without writing.

A LOCKED group refuses the call. Your selected lane, your range and CURVE LAB's own settings are not changed by it (to change a lane's settings, use CURVE LAB), and your selected keys stay selected, except one the write replaced.

**Everything a model does shows** [0.29.0]. Every MCP call is a LOG line under `mcp` — reads, writes and refusals, the tool with its arguments (all of them in the line's detail) and the time it took; a refused call is a warning saying why, and a read a client polls (get_transport, ndi_frame) keeps one line per client and tool, counting the calls (×N) [0.41.0]. From a model's first call, the **MCP chip** in the top bar shows the last one (green, amber when refused, a pulse on each new call); click it for the LOG filtered to `mcp`. **FOLLOW THE MODEL** (the chip's FOLLOW, or Settings › MCP › Follow the model; on by default) brings what a model writes into view: its panel opened as a floating panel or brought forward, and the lane or cue it made selected — KEYFRAMES for keys and lanes, CUE SHEET for cues, SIGNAL NOTES for notes, ROUTING for routes, MOVE LIBRARY for saves, the LOG for its `log` lines.

Switch it off and model edits land without moving your view. A model can also point at anything itself with **show** (open a panel, select a lane or cue, frame a span in KEYFRAMES or WAVEFORM, filter the LOG, open a Settings tab). The other tools added in 0.29.0: **rename_keyframe_track** and **delete_keyframe_track** (each one undo step and a LOG line, as the lane menu does), **save_move** and **save_template** (MOVE LIBRARY's SAVE MOVE / SAVE TEMPLATE), **get_analysis** (the analysis curves at full resolution, 30 values a second, with the beats, downbeats and sections of a span), and **get_settings**, **set_setting**, **set_destination** and **set_transport_app** for Settings › OSC & NETWORK and TRANSPORT (destinations, send interval, realtime lanes, mirror, the transport apps with STREAM POSITION, PER-SONG and TC CHASE) — every change a LOG line, and an open Settings shows it at once.

**Reuse over MCP** [0.27.0]: models can discover generators, moves, snapshots and templates, preview a generator or saved-work operation, inspect its cost and skipped items, then apply the returned plan token. A stale preview must be made again. `get_routes` / `set_route` also read and write frozen RESPONSE settings, and from 0.42.0 a route's GATE ([MCP setup › Beat gates and live override](MCP_SETUP.md#beat-gates-and-live-override-0420)). See [MCP setup › Reuse and response tools](MCP_SETUP.md#reuse-and-response-tools-0270) for the two-step protocol.

### EARSHOT — a model hears the music [0.46.0]

A model connected through the MCP reads your show as numbers: the analysis, the sections, the cues. With **EARSHOT** on it can also *hear* it. earshot (by Leon Lin, MIT — [github.com/Leonxlnx/earshot](https://github.com/Leonxlnx/earshot)) turns sound into words and measurements a model can reason about: what a song, a stem, a section or any audio file sounds like, whether a description fits it, where the moments are, a second-by-second listening transcript, an annotated picture and exact loudness. Ask "what's going on in the second chorus?", "where does the vocal chop come in?", "is there an 808 under the drop?", "which song in the set is the loudest?" — and have the model put cues and keys on what it heard.

**Set it up once**

1. Install the stem engine if you have not: **Settings › MODELS › INSTALL STEM ENGINE**. earshot lives in the same private Python.
2. **Settings › MCP › EARSHOT › ⬇ INSTALL EARSHOT** adds earshot 0.4.0 and downloads its two listening models (CLAP and an AudioSet tagger) — about 300 MB of packages and 1.1 GB of models, once. The **EARSHOT** line turns **READY** and says where the models are and how files are decoded.
3. Switch **Let models hear** on. Until then a model sees only `earshot_status`, which tells it EARSHOT is off and where you switch it on.
4. A client that listed its tools before you switched it on lists them again when it reconnects (Claude Code: `/mcp`; Claude Desktop: restart it).

Nothing leaves the computer: earshot runs on the CPU, in a process of its own that the MCP server your client starts opens on the first listen (`Helpers\strukture_mcp.py`, on the stem engine's Python — the Settings › MCP snippets set that up). That process runs below normal priority, so a listen never takes the CPU from the show, and after the install it never downloads anything while it listens.

**What a model can do**

- `earshot_describe` — what it sounds like: tags per category (instrument, source, character …) with the closest alternatives, AudioSet labels and measurements.
- `earshot_match` — whether a description fits ("a gated reverb snare"), with a verdict from strong to no match, against alternatives the model gives.
- `earshot_find` — the moments that match a description inside a song, a stem or a section, with their times: hits (a riser's crash, a vocal chop) or stretches (a pad, a breakdown).
- `earshot_timeline` — a listening transcript from start to end: events with time, level and tags, sections, the loudness curve, the beat earshot hears.
- `earshot_sheet` — the same as a picture: sections, labelled events, a spectrogram and the waveform on one time axis, for a model that reads images.
- `earshot_measure` — meters, no models: integrated LUFS, true peak, loudness range, noise floor, clipping, brightness; with `music: true` earshot's tempo and key too.
- `earshot_ab` — two places side by side (CHORUS against CHORUS 2, the vocal stem against the mix, one song's drop against another's), and how they differ in words.
- `earshot_status` and `earshot_result` — whether EARSHOT is on and ready, and the answer of a long listen.

Each one hears the active song unless the model names another: **song**, a **stem** (once you have made stems), a **section** by name or number, **from** / **to** in song seconds, or a **file** anywhere on this computer by its full path. A song with timecode on one channel is heard from its music side.

**How long it takes.** The first listen of a session loads the models — 20 to 60 seconds. After that a section or a stem takes seconds; a whole song's timeline takes a minute or more on a laptop CPU. A listen longer than the call waits (45 seconds, at most 55 — under the minute some clients give a call) comes back as a job number, and the model collects it with `earshot_result`.

**What to trust.** Measurements (loudness, peaks, timing, onsets) are exact. "Is this the kind of sound I asked for" is reliable on exposed sounds — a section or a stem more than a busy full mix. Tags of events under a dense mix, genre and mood are hints. earshot hears no words — `get_lyrics` has those — and its models hear nothing above 14 kHz.

**Formats.** WAV, AIFF, FLAC, OGG and MP3 songs and every stem are heard as they are. m4a, aac and the audio of a video need ffmpeg on PATH (`winget install Gyan.FFmpeg`); without it the model is told so.

**In the LOG.** Every call is a line under `mcp` as always, and every listen that ends adds one more: `EARSHOT heard "Fathom" · vocals · CHORUS 2 (describe, job 3, 4.2 s): …`, or why it could not hear. EARSHOT only listens: it changes nothing in the show, and a STANDBY computer answers it too.

**EARSHOT troubleshooting**

- *The model says EARSHOT is off* — switch **Settings › MCP › EARSHOT › Let models hear** on, then reconnect the client.
- *"earshot is not installed in this Python"* — the client starts `strukture_mcp.py` with another Python. Copy the client configuration from **Settings › MCP** again: it uses the stem engine's Python.
- *The EARSHOT line says the models are not downloaded* — the install lost its network part way. **⬇ REINSTALL EARSHOT** with internet access finishes it.
- *A listen keeps coming back as a job* — that is a long listen, not a fault: the model collects it with `earshot_result`. Hear a section or a span instead of the whole song for quicker answers.

## 13. Keyboard shortcuts

| Key | Does |
|---|---|
| Space | Play / pause — refused while a filler is the active entry: it has no song to play [0.58.0] |
| I · O · L | Loop in · loop out · loop on/off (I and O while playing: where you heard it) |
| M | Cue at the playhead (while playing: where you heard it, the output latency earlier) |
| 1 … 9 · 0 (CUE LANES in front) | Drop a cue on that lane — VIDEO, LIGHTING, AUDIO, PYRO, LASER, STAGE, GENERAL, CAMERA, then your own types — where you heard the song [0.59.0] |
| F | One key at the playhead on the selected keyframe lane, on its curve (from another panel: only a lane you picked in KEYFRAMES); on a collapsed color strip, the whole color [0.65.0] |
| G | Signal Notes magnet on/off (KEYFRAMES in front: SNAP and its SNAP TO targets) |
| [ · ] | Previous / next lyric word |
| { · } | Previous / next lyric line |
| Delete / Backspace | Delete the selected keys or notes (never behind an open dialog; KEYFRAMES with a range: clear the range [0.25.0]) |
| Escape | Cancel a MIDI learn first, then close an open dialog, then menus / cards, then clear selections (KEYFRAMES in front: lets go of the range before the keys [0.25.0]), then close SET LIST |
| Ctrl-A | Select all Signal Notes (KEYFRAMES in front: the selected lane's keys; Ctrl-Shift-A every lane on screen) |
| ← → ↑ ↓ · D | KEYFRAMES in front: nudge the selected keys (← → by the GRID division, Alt 1/16 beat, Shift a bar; ↑ ↓ by 0.01) · the DRAW pencil |
| Ctrl-C · Ctrl-X · Ctrl-V | Copy · cut · paste keyframes at the playhead — a copied run pastes whole [0.25.0]; KEYFRAMES with a range: copy it · cut it · paste into it |
| Ctrl-Z | Undo the last edit of the song you are in; a multi-song reuse action is one step reachable from any affected song [0.27.0]. Project-library and ALL-route RESPONSE edits are reachable from any song. During a keyframe canvas drag, takes the gesture back; release a held EASE PAD or BEND slider first. |
| Ctrl-Shift-Z · Ctrl-Y | Redo the step you undid; reuse/RESPONSE edits refuse if the affected work changed since [0.27.0] |
| 1 – 5 | KEYFRAMES: Linear · Smooth · Stepped · Ease In · Ease Out on the selected keys' segments |
| Ctrl-↑ · Ctrl-↓ | KEYFRAMES: bend the selected segments (Shift: 0.25 a press) |
| Alt while dragging a tangent handle | Change only that handle's slope; leave its partner alone [0.26.0] |
| Alt while dragging EASE PAD | Skip the named-shape and BEND magnets [0.26.0] |
| Arrows in EASE PAD | Change S0 / S1 by 0.05 (Shift: 0.25); a burst is one undo step [0.26.0] |
| Ctrl-Shift-V · Ctrl-Alt-V | KEYFRAMES: paste the copied ease onto the selected keys' segments |
| Z | KEYFRAMES: frame the range or the selection (else the loop, the section at the playhead, the song) |
| Page Up · Page Down | KEYFRAMES: previous / next section (paused: the playhead goes there; playing: the view only) |
| Middle-drag | KEYFRAMES: pan the song and scroll the rows |
| Double-click the section band | KEYFRAMES: that section becomes the range (Shift: grow the range to take it in) [0.25.0] |
| Shift-drag on the band / music strip | KEYFRAMES: paint a range on the bar lines (Alt: off the bar) [0.25.0] |
| Shift-Page Up · Shift-Page Down | KEYFRAMES: the previous / next section becomes the range [0.25.0] |
| Ctrl-S · Ctrl-Shift-S · Ctrl-O · Ctrl-N | Save · save as · open · new project |
| Ctrl-+ · Ctrl-− · Ctrl-0 | UI scale up · down · reset |
| Esc in RESPONSE | Discard the local response draft, like CANCEL; APPLY is the commit [0.27.0] |
| Drag a CURVE LAB shape into RESPONSE | Copy that scalar shape into the draft; APPLY commits it [0.27.0] |
| Drag a saved MOVES tile into KEYFRAMES | Preview placement on an expanded lane; PLACE MOVE commits, CANCEL or Esc abandons [0.27.0] |
| Esc · Enter in GATE | CANCEL · APPLY the GATE draft [0.42.0] |
| Double-click (or Enter on) a route's live value | ROUTING: OVERRIDE it at the OUT it shows; again releases it [0.42.0] |
| Drag the meter while overridden | ROUTING: change the OVERRIDE (a MIDI NOTE route plays it when you let go) [0.42.0] |
| Right-click a live value | Make an OSC, MIDI CC, MIDI NOTE or DMX route from it (ROUTING: also OVERRIDE) [0.42.0] |
| Alt while dragging a note | Bypass the magnet for that drag |
| Shift-drag | Marquee select (notes, keys) |
| Scroll / Shift-scroll | Zoom / pan in the grids and timelines |
| Click a filler | SET LIST, SET TRACKER or PERFORM › FILLERS: start it now — the punt; a click on the running filler does nothing [0.58.0] |
| Right-click a filler or PERFORM's ↩ SONG | MIDI learn its button; right-click again or Esc cancels [0.58.0] |
| Shift-right-click a filler or ↩ SONG | Unbind its MIDI button (with nothing bound, a learn starts instead) [0.58.0] |
| A learned pad or button | Start that filler — a note-on, or a CC as it rises through 64; the button learned on ↩ SONG goes back to the song [0.58.0] |
| ↩ SONG | Back to the song that was playing before the filler, else the set list's first song [0.58.0] |
| Drag a filler row | Move it in the running order, as a song's row [0.58.0] |
| Space · ▶ with a filler active | Refused, with a LOG line — a filler has no song to play: pick a song in SET LIST (stopped by PANIC: click the filler to start it again) [0.58.0] |
| I · O · L with a filler active | Refused, with a LOG line — a filler loops its own LOOP bars (its ⋯); loop points belong to songs (the transport's ↻ LOOP too) [0.58.0] |
| M with a filler active | Refused, with a LOG line — a filler has no cues; CUE CALLER calls the songs' cues [0.58.0] |
| Click or drag to move the playhead, with a filler active | Ignored, with a LOG line — a filler plays on the live beat and has no playhead to move [0.58.0] |
| Page Up · Page Down while a filler runs | KEYFRAMES: only the view moves, as while playing (with Shift too) [0.58.0] |
| F · Ctrl-V · PASTE while a filler runs | At the filler's place in its loop — as are KEYFRAMES' right-click *at the playhead* items and MOVE LIBRARY's PLAYHEAD [0.58.0] |
| PANIC while a filler runs | Stops it; DECK SYNC FOLLOW then holds until the deck plays another track, or you start a song or a filler [0.58.0] |

The top bar’s **HELP** button or **F1** opens **KEYBOARD SHORTCUTS**. Search by key or action and filter by category to find a command quickly — the filler rows above are its **FILLERS** category [0.58.0]. **Help › Keyboard Shortcuts…** and **Edit › Keyboard Shortcuts…** open the same page. Escape closes it and returns focus to your work; typing in the search field does not edit the song.

Hover over a button to show a help card explaining its action and any available shortcut. Keyboard focus shows the same help. You can move the pointer into the card to read it; Escape dismisses it. Disabled controls show their supplied reason, and help stays out of the way while dragging.

---

## 14. Tips and tricks

- **Read the LOG.** Every job, match and warning is written there with a tag. It answers most "why didn't it…" questions.
- **Name your tracks.** Keyframe tracks and moods match by name across songs, so a preset made on one song applies to the next.
- **Work in the loop.** Set I / O around a section, then GENERATOR › LOOP writes exactly that span; the loop is drawn in the keyframe editor.
- **Sections first.** Fix the structure (TIMELINE › ✎ SECTIONS) before generating cues or using SECTION ranges; everything downstream reads it.
- **Bake a behaviour, then edit.** GENERATOR › BEHAVIOR gives you the Curve Lab's follow / pulse / ramp as editable keys; DETAIL controls how many.
- **Paste the real lyrics.** Whisper can guess sung words; paste the performed text and ALIGN TO AUDIO, then review estimated words and difficult entries.
- **Let the magnet do the tidying.** Select the notes, right-click › Snap to grid, done.
- **Copy a note's feel.** COPY on a note, PASTE on another: curve, velocity and edited keys move over.
- **One file per running order.** Keep the client's CSV with the delivery; ORDER FROM CSV reorders in one drop, and it lists what it could not match.
- **Big set lists.** Songs kept decoded defaults to 8; choose 2, 4, 8, 12 or the whole set under MODELS & PROJECT. Increase it for rapid song/timecode jumps when memory allows; a song not yet decoded can briefly show LOADING….
- **Two machines, one show.** Use File › Export Package… to collect the project, source audio and prepared work; import the .strukpkg on the receiving machine and check its devices and network settings.
- **Test outputs without a song.** REALTIME capture or LIVE ANALYSIS stream through the routes with an empty set list; ROUTING › MON shows the values.
- **Stage controls.** PANIC pauses and sends zero/all-notes-off; BLACKOUT holds ordinary routes at zero until released. Test their effect on your receiver. Enable the clock and hardware outputs your show needs deliberately.

---

## 15. Troubleshooting

| Symptom | What it means · what to do |
|---|---|
| ⚠ NO AUDIO on a row | The file is not at its path, and the song library has no copy of it (a song last opened before 0.68.0, or no room on the drive). ⋯ › Relink audio…, or put the file back. |
| A song reads as one section named DROP | Analysis can be affected by the LTC side of a stereo delivery. Check the music channel (L / R) and listen. If the music channel is correct, edit or split the section structure to match the arrangement. |
| Lyrics missing or nonsense, chorus absent | Audition the real VOCALS stem and check REDO · CHANNEL. Use RE-SCAN after correcting the channel or choosing an appropriate installed language model; paste the performed lyrics and align when exact text is available. |
| REDO · CHANNEL on Create stems | The stems predate the channel choice. Create stems again (GET LYRICS does it for you). |
| Stem engine NOT READY / lyrics engine missing | Settings › MODELS & PROJECT › INSTALL STEM ENGINE, or REINSTALL when READY. Needs Python 3.10–3.12. Check Stem engine and Lyrics engine separately; READY alone does not prove all lyrics downloads succeeded. See the first chapter. |
| MCP client says bad token / 401 | The client read a stale copy of the discovery file. Clients launched by a sandboxed / packaged host (the Claude desktop app is one) can see a private shadow of `%APPDATA%`; since 0.17.3 the helper tries every source and skips stale ones, or set `STRUKTURE_MCP_PORT` / `STRUKTURE_MCP_TOKEN` from Settings › MCP. See docs/MCP_SETUP.md. |
| MCP server refuses to start: port in use | Another StruKture window already serves MCP, or something else holds the port. Change the Port in the tab. |
| Timecode engine never locks | Check the device / port in Settings › TIMECODE and the frame rate; FOLLOW only engages while the engine shows LOCKED. |
| LTC engine says NO CAPTURE / NO SIGNAL | NO CAPTURE: the audio capture is not running — press CAPTURE in the REALTIME panel or re-select LTC (audio in). NO SIGNAL: capture runs but the chosen channel carries no timecode — check Settings › TIMECODE › LTC input channel and Settings › AUDIO › Input channels; the level in the LTC line shows whether audio arrives at all. |
| App feels frozen while importing | Analysis runs in the app's own thread; each song stalls the interface for a few seconds during its heavy stages. Wait for IMPORTING to finish or ✕ it. |
| Typing a destination host in Settings › OSC & NETWORK (or a transport app's host) made the app stall | Fixed in 0.17.33: nothing is sent to a host until it is a complete IP address or a valid name (a warning under the row says what is missing), and a name is looked up in the background instead of on the interface thread. If a name never resolves, that destination's status in Settings says so and the app carries on. |
| A panel says **could not be drawn** | An error stopped that one panel; the show, its outputs and the other panels run on. It is drawn again by itself, at the latest every half minute; **DRAW AGAIN** does it now. If it keeps failing, close the panel and send the error from the **LOG** with a bug report [0.64.0]. |
| AudioSlice lanes stay at 0 | Settings › PLUGINS: the status line says which link is missing. WAITING: AudioSlice is not running or its HTTP API is off (AudioSlice › Advanced settings). CONNECTED · not configured: press CONFIGURE AUDIOSLICE (or enter the Manual setup rows in AudioSlice › Outputs). CONNECTED · waiting for OSC: AudioSlice has the group but sends nothing — check it hears audio (its Home panel) and that the group's port matches the Listen port. Another program holding the UDP port: pick a different Listen port and CONFIGURE again. *… already listens on UDP 9722*: another part of StruKture (OSC INCOMING, the SHOTZ plugin) has that port, and a port has one listener [0.64.0] — give one of them another port, then switch AudioSlice off and on. |
| CUE CALLER calls nothing, or misses a cue | A seek past a cue never calls it, a SKIPped cue or a department chip that is off neither. See [CUE CALLER](#cue-caller--standby-the-countdown-go-0450). |
| A phone says *No answer* or *StruKture is not answering* | The WEB REMOTE is off, or the phone is not on the show network it listens on. See [WEB REMOTE troubleshooting](#web-remote-troubleshooting). |
| No phone alert arrives | 🔔 SEND TEST in Settings › WEB REMOTE and read the LOG: 401 / 403 is the access token, no answer means this computer has no way to the internet. See [PHONE ALERTS](#phone-alerts). |
| Set list rows squashed together | Fixed in 0.11.2; upgrade. |
| Waveform hides the section labels | Fixed in 0.11.7; upgrade. |

Releases with their installers: [GitHub releases](https://github.com/coleworldla/StruKture/releases).


## Songs with tempo changes [0.16.0]

Open **BPM / BEAT GRID** beside the transport tempo slider, or click a BPM marker in SIGNAL NOTES or KEYFRAMES. Each marker holds its BPM from its start in song seconds until the next change. The first marker always starts at zero. The dark editor keeps the song overview, marker list and selected marker's controls together; all edits remain a draft until **APPLY GRID**.

### Navigate and align a marker

1. Choose a marker in **DRAFT BPM MARKERS**. Its START, BPM and BEAT 1 fields appear below the list, and **BEAT DETAIL** shows four beats at that marker. Arrow Up/Down and Home/End navigate the list.
2. To add a change, choose **+ AT PLAYHEAD**, or enter **NEW START (SEC)** and choose **+ ADD MARKER**. Adding at an existing marker selects it. Set the selected marker's **BPM**; **÷2 / ×2** correct half-time or double-time readings. **REMOVE** deletes the selected change; the song-start marker is protected.
3. Align the grid with a rhythmic transient in the detail waveform. **BEAT 1 HERE** uses the playhead, **ALIGN START** uses the marker start, or type a **BEAT 1 (SEC)** reference. This sets the local beat and four-beat bar phase. A reference outside the range can preserve its phase; clearing the field uses continuous beat phase.
4. Use **PLAY / PAUSE** to check the pulse by ear. **SEEK** returns to the selected marker. Times display to milliseconds; opening and applying without editing a field preserves its stored precision.

The **SONG OVERVIEW** stays visible above the workspace. Drag its detail window, or click elsewhere in the overview, to move the close view through a long song. In BEAT DETAIL, use the wheel or **− / +** to zoom, Shift-wheel or Alt-drag to pan, and **4 BEATS** to return to four beats around the playhead. **FIT RANGE** frames the analysis In/Out points; **WHOLE VIEW** fits the song. Zooming and panning leave In/Out fixed.

The detail view shows beats, bar downbeats and finer subdivisions as you zoom. **Grid** and **BPM** toggle the drawn grid and marker labels without changing the draft. Both views are the song's waveform as every panel draws it, in your waveform colour scheme [0.68.0]. Fine waveform detail uses the loaded audio and retains short transient peaks. When audio is offline, the cached overview and tempo map remain available; reload the audio for fine detail.

### Detect BPM within In/Out

Set **IN (SEC)** and **OUT (SEC)** by typing, using the playhead buttons, or dragging across the detail waveform. **USE LOOP** copies the transport loop; **WHOLE SONG** selects the full song. **SET IN/OUT** uses the selected marker's complete range.

Choose at least four seconds of rhythmic audio and set **MIN BPM / MAX BPM** to the musical range you expect. **ANALYZE IN/OUT** suggests one tempo and beat reference for that span. **AUTO DETECT CHANGES** looks for tempo changes within the span and proposes multiple markers when supported by the rhythm. Analysis runs in the background with progress; playback and view navigation remain available. **STOP ANALYSIS** cancels the scan and keeps the draft.

Review **SUGGESTED MARKERS**, uncheck unwanted changes, and use **SEEK BEAT** to audition an inferred beat. Checked suggestions preview the grid. **USE SELECTED MARKERS** merges them into the draft within In/Out and preserves the existing tempo and phase outside that span. **DISCARD** removes the suggestions. Automatic detection finds a pulse; check Beat 1 by ear because the pulse may begin on a different beat of the bar.

### Apply and save

Choose **APPLY GRID** after accepting or discarding any suggestions. **CANCEL**, CLOSE or Escape discards the draft and stops an unfinished scan.

Applying updates the waveform grid, beat/bar indicators, Signal Notes, keyframes, Curve Lab beat pulses and sequences, generators, lyric-to-effect placement and MIDI-file tempo events. The transport shows the current range's BPM multiplied by playback speed. Existing note endpoints, keyframe control points and cues keep their positions on the audio; interpolation between keyframe points follows the corrected beat timing. Ctrl+Z restores the previous map and authored data. Markers and Beat 1 references save with the project and song library.

Tempo changes are stepped, and bars use four beats. Editing the grid does not time-stretch the audio. Enabled OSC transport followers receive the current BPM on tempo changes, seeks and playback-speed changes. External timecode remains a clock in seconds.

---

## Resolume Arena browser and timeline

**Released in StruKture 0.33.0.** This chapter covers **RESOLUME BROWSER** and **RESOLUME TIMELINE**, including free arrangement rows, trigger clips, dashboard-dial transfer and edits during LIVE. Open **+ PANEL › SHOW PROGRAMMING** to find the panels. Real connections and playback require the StruKture desktop app containing the native Resolume service.

Use these panels to arrange Arena clips against a song, schedule existing composition effects, and turn Arena controls into editable **KEYFRAMES**. Arena renders the picture. StruKture supplies the timing and parameter animation.

### What the three panels do

| Panel | Your work there |
|---|---|
| **RESOLUME BROWSER** | Connect to Arena, inspect its loaded clips and effects, select a parameter and transfer it. |
| **RESOLUME TIMELINE** | Place clips in local layer rows, edit their starts/ends/source offsets, schedule composition-effect enable windows, and switch native control on or off. |
| **KEYFRAMES** | Draw and edit the parameter animation. **GENERATOR**, **CURVE LAB** and **MOODS** can shape the same ordinary lanes. |

The browser reads media and effects already present in Arena. Load new media and add effects in Arena first. StruKture's rows are free arrangement lanes: any clip can sit on any row. Each clip still plays on its own native Arena layer. Moving or reordering a local row does not change Arena's layer stack.

The older **OSC COMMANDS › READ ARENA** workflow discovers OSC addresses for **ROUTING**. The browser/timeline workflow connects through Arena's Webserver and manages clips and bound parameters directly. A bound native parameter needs the timeline's **LIVE** control, rather than an additional OSC route.

### Before the first connection

1. Run the StruKture desktop build that contains both panels.
2. Open the Arena composition containing your clips and effects. Select the deck that belongs to the song.
3. In Arena enable **Preferences › Webserver** and note the port. The default used by StruKture is **8080**.
4. In StruKture create/open the project, add the song and wait for analysis. The timeline needs the song's duration and timing information.
5. Check the song's **BPM / BEAT GRID** and section boundaries when you plan to place material on musical beats.
6. Decide how each source should play. A clip on Arena's **Timeline** transport, with position/direction controls and a positive media duration, can follow the song's exact media position. Other loaded clips appear as **TRIGGER**: StruKture connects them at the block's start and clears their layer at its end, while Arena plays them using their own transport, including BPM Sync.
7. For each parameter you intend to author directly, set its phase source to **Static** in Arena. A parameter linked to a dashboard dial transfers through that dial instead; the dial itself must be available for authoring. Composition-effect bypass also needs Static when used by an enable window.

This integration has no separate Demucs or lyrics-model download. Those models are required for stems and lyrics. Native Arena control depends on the desktop integration and Arena Webserver being available.

### Connect and recognize the source material

1. Open **+ PANEL › SHOW PROGRAMMING › RESOLUME BROWSER** and **RESOLUME TIMELINE**. Keep **KEYFRAMES** nearby; all three panels dock independently.
2. In RESOLUME BROWSER enter **HOST**. Use `127.0.0.1` when Arena runs on this computer, or the address/name of the Arena computer on your show network.
3. Enter Arena's **Webserver** port under **PORT** and press **CONNECT**. This is the Webserver port, separate from the UDP OSC port used by OSC routes.
4. Wait for **ARENA CONNECTED**. The browser shows the composition name and **DECK**, plus counts for **CLIPS** and **EFFECTS**.
5. Open **CLIPS**. Sources are grouped beneath their Arena layer headings. Each tile shows the clip name, its native **LAYER** and **COLUMN**, any custom column name, and the duration.
6. Use the search box to find loaded clips, effects and parameters. From two letters onward, matching controls appear under **PARAMETERS**. Every search word must match: try `synth 006 blend`, `crossfader blend` or `dashboard link 5`. Selecting a hit selects its owner and, for a clip, a matching timeline placement when one exists. This is also how to reach the composition's own controls.
7. Choose **EFFECTS** to browse composition, layer and clip effects. A selected owner's PARAMETERS list also has its own filter.
8. Use **↻** to reread the catalog after changing media, effects or dashboard links in Arena. Selecting an unavailable parameter also asks Arena for its phase source again, so setting it to Static need not require disconnecting.

**ARENA CONNECTED** confirms the connection, not that control is armed. The timeline should initially read **LIVE OFF** and **OFFLINE EDITING — LIVE is off**. Connecting or refreshing lets you inspect the loaded composition without scheduling playback.

Clip pictures come from Arena's own thumbnail endpoint and appear in browser tiles and timeline blocks. They load as visible sources are needed. A **▶** source glyph remains when Arena has no usable thumbnail; judge availability by the clip's transport message and the connection state, not its picture.

### Arrange the first clip

Start with a short, easy-to-recognize source and one local row.

1. Leave **LIVE OFF**.
2. Press **+ LAYER** in RESOLUME TIMELINE to make a local row, or drag the first clip straight onto the **NEW LAYER** strip to create a row and block together.
3. Drag any loaded clip from RESOLUME BROWSER onto a local row at the desired song time. There is no native-layer assignment dropdown. A new block starts there; its initial length uses the source duration when available, otherwise eight seconds, bounded by the song's end.
4. Read **PLAYS ON ARENA L…** in the row gutter to see the native layers used by its clips. A row can contain sources from different Arena layers at different times.
5. Check the block's **LAYER n · COLUMN n**. A narrow block can use the compact **Ln · Cn** form. These identify the source slot in Arena; horizontal position identifies when it runs in the song.
6. Choose **SECONDS** in the time-display dropdown for your first test. Select the block and type **START** and **END**. Enter or leaving the field applies the value; Escape restores a START/END field without applying its edited text.
7. For a positioned Timeline clip, set **SOURCE IN s** to the desired media start; leave it at **0** for the first test. A trigger clip instead shows **TRIGGERED · plays in Arena’s own transport** and does not offer SOURCE IN or LOOP SOURCE.
8. Seek just before the block using StruKture's transport, the timeline ruler or pink playhead head, or the **SECTIONS** strip. Click or drag to seek while paused or playing; a drag temporarily pauses playback and resumes it when released if it was playing.
9. Save the project before the live test.

For a positioned Timeline clip, a block from song second 10 to second 18 with SOURCE IN 2 uses media starting at second 2 for an eight-second placement. With **LOOP SOURCE** off, media position holds at its end if the placement outlasts the media. With LOOP SOURCE on, the source repeats throughout the placement. SOURCE IN must be less than the source's duration before LIVE can arm. A trigger block defines a connect/clear window; seeking into it does not frame-position its media.

Drag a block vertically to another local row without changing its native Arena layer. Drag a row's name/gutter or use **▲ / ▼** to reorder the local arrangement. This changes the editor's row order, not Arena's render order.

Two enabled blocks cannot overlap on one local row. Two enabled clips using the same native Arena layer also cannot overlap, even when placed on different local rows: Arena plays one clip per layer. Muted alternatives may remain in the arrangement, but **UNMUTE** is refused if it would create a conflict. Resolve overlap errors before arming.

### Timing, trimming and navigation

| Task | Control or behavior |
|---|---|
| Move a block | Drag its body horizontally or onto another local row. Its duration stays the same. |
| Trim its start/end | Drag the respective edge, or enter START/END. |
| Snap to musical time | Choose **BEAT**; this uses the song's BPM / BEAT GRID. |
| Snap to a video frame | Choose **FRAME**; its frame rate comes from Settings › TIMECODE. |
| Place freely | Choose **FREE**, switch SNAP off, or hold Alt during the pointer action. |
| Change time readouts | Choose **BEATS**, **BAR.BEAT**, **SECONDS** or **TC**. TC includes the song's TC offset and uses the configured frame rate. |
| Zoom | **−** and **+**; **FIT** shows the whole song. |
| Pan a zoomed view | The **VIEW** slider appears when the visible span is shorter than the song. |
| Select without playing | Click a block. Enter/Space on a focused block selects it. |
| Cancel an unfinished pointer move/trim | Escape; the original placement remains. |

START and END accept the common StruKture time-entry grammar. A plain number means beats in BEATS, bar/beat coordinates in BAR.BEAT, and song seconds in SECONDS or TC. A full `HH:MM:SS:FF` entry is timecode. Check the resulting label before proceeding. SOURCE IN always uses seconds into the clip, regardless of the display format.

**Moving** a clip shifts its placement-owned parameter keys with it. The shift follows seconds through the tempo map, so it remains attached to the same placement when tempo varies.

**Trimming** leaves the parameter keys at their existing song positions. For positioned Timeline clips, changing the left edge also changes SOURCE IN by the same amount; extending it left stops at media zero. Dragging the body and editing START have different consequences: the former moves the block, the latter trims its start. Trigger clips have no source-position offset to trim.

Clip and effect-window times are saved in audio seconds. A later BPM-grid change changes the musical labels and snap locations without moving the saved blocks themselves.

### Duplicate, mute or remove material

1. Select a block and use **DUPLICATE**, **MUTE** and **DELETE** in the lower inspector, or right-click it for the same actions.
2. DUPLICATE puts a same-length copy immediately after the original. A clip duplicate needs an empty span within the song.
3. For a clip, duplication copies its placement-owned parameter groups, lanes, constants and keys into independent identities, shifting the keys to the new placement. You can edit the copy independently.
4. Use MUTE to leave a block in the arrangement while excluding its playback. Click it again to unmute once overlap conflicts are resolved.
5. Deleting a clip placement removes its placement-owned bindings and lanes. Deleting an effect enable window leaves its song-wide parameter bindings available.
6. To remove a complete local clip row, select its gutter or a block on it and press **DELETE LAYER**. The row, its placements and their bound lanes are removed together.
7. Undo/Redo restores these arrangement edits as authored work. Arena's actual layer, media or effect objects are not deleted by them.

With a block focused, **M** toggles mute, **Ctrl+D** duplicates and **Delete/Backspace** removes it. Left/right arrows nudge it one beat with beat snapping, otherwise one configured timecode frame. Those block-specific keys act on the focused block; they are not general commands for marking the song.

Muted clip placements still reserve their native Arena layer during LIVE. If every placement on a native layer is muted, StruKture keeps that controlled layer clear. Use a native Arena layer that has no placements in this arrangement for independently operated Arena content.

### Transfer a parameter and author the first fade

Clip automation belongs to a specific placement. When the same source is placed several times, each placement can have its own automation.

1. Select the clip block in RESOLUME TIMELINE. Its source is selected in RESOLUME BROWSER.
2. Under **PARAMETERS**, select the control you want to animate, such as the clip's video opacity.
3. If it says **Checking the parameter phase source…**, allow the check to complete. If it asks for Static, make that change in Arena and select the parameter again. If it says **VIA DASHBOARD**, read which dial will be keyed before transferring.
4. Confirm the current value and displayed range. The browser follows Arena's display units: a native opacity of `0.65` may show **65%** with range **0–100%**. Hovering a numeric parameter also exposes its native value.
5. Press **TRANSFER PARAMETER TO KEYFRAME**. The existing KEYFRAMES panel opens or comes forward, and its new bound parameter is selected. The browser reports **Parameter transferred — edit its lane in KEYFRAMES.**
6. Before adding keys, understand the starting state: the Arena control's current value becomes an explicit constant. Transferring opacity at 65% starts it at that value rather than resetting it to zero.
7. Expand the lane, add a key at the intended start and another at the end of your fade, and edit their values. A normalized 0-to-1 curve spans the control's native range. The parameter group keeps Arena's user-facing units/range, such as 0–100%.
8. Choose Linear, Smooth or another interpolation in KEYFRAMES. You can also use GENERATOR or a CURVE LAB shape to build the motion.
9. Arm the timeline once the curve is ready, then observe the actual Arena control and picture during playback. Valid key edits can also be made while LIVE is on; the revised program is sent to Arena automatically.

Transferring the same parameter for the same placement/scope again focuses the existing binding. Select a different placement of the same clip first when you want a separate instance of that automation.

### Choose the right parameter owner

| You want to animate | How to select it | When it applies |
|---|---|---|
| A clip control | Select its placement, then the clip parameter. | Within that placement. |
| A clip effect | Select the clip placement, then its **CLIP FX** entry and parameter. | Within that placement. |
| A layer control | Click the browser's layer heading, or find the parameter with the top search. | Across the song. |
| A layer effect | Select its **LAYER FX** entry and parameter. | Across the song. |
| A composition effect | Select its **COMPOSITION FX · ALL LAYERS** entry and parameter. | Across the song. |
| A composition root control | Search its name/path in the top search and choose the parameter hit. | Across the song. |

For blend modes, use the control that matches your aim. **video › mixer › Blend Mode** governs normal clip/layer mixing; a clip's **Layer Determined** follows its layer. **transition › blend_mode**, marked **CROSSFADE ONLY**, matters when Arena actually crossfades into the clip/layer. Keying a transition blend mode while no transition runs may show no change. Some blend modes reveal extra controls of their own; changing a supported blend mode during LIVE is allowed.

A numeric range becomes one lane mapped to its native minimum/maximum. A color becomes linked **R/G/B/A** lanes with sRGB/straight-alpha semantics. A boolean uses OFF/ON; the 0–1 value switches at 0.5. A choice uses Arena's listed options and discrete steps. Read the option names in the browser rather than assuming a number names a particular blend/mode.

Arena clip transport controls belong to timeline playback and cannot be transferred as ordinary parameter curves. A composition effect's **bypassed** control can be keyed when that effect has no enable windows; **ON means bypassed**, **OFF means active**. Once windows own its bypass, transfer is refused. Likewise, adding a window is refused while a bound bypass lane already owns that effect. Unsupported values, unavailable objects and incompatible animation drivers show a reason. StruKture checks phase source during transfer and before LIVE; a refresh does not turn an animated control into Static.

Bound lane animation includes the MOODS stack captured when you turn LIVE on. Its weights remain fixed for that LIVE session, even if you change MOODS afterward. Turn LIVE off and on to capture a new mood mix. Use **MOODS › ALL OFF** before arming when you want the keys alone. Valid placement, window, row, key and Undo/Redo edits keep LIVE on and send the changed program to Arena.

### Transfer a dashboard-linked parameter

Dashboard links let one Arena dial move several controls. StruKture follows the link instead of fighting the dial.

1. In Arena link the desired control to a dashboard dial, such as the composition's Link 5. Check all other controls linked to that dial: they will respond together.
2. In RESOLUME BROWSER select the original parameter, or search `dashboard link 5` to find the dial directly.
3. Read the transfer hint, for example **the composition dashboard › Link 5**. The original parameter can show **VIA DASHBOARD › Link 5** even though it is not Static itself.
4. Make the dashboard dial Static and available for transfer, then press **TRANSFER PARAMETER TO KEYFRAME**.
5. Author the new lane in KEYFRAMES. A lane transferred from the original control keeps a useful source name such as **Mirror Quad › Opacity**, while its actual target is the dial. Arena moves every control linked to that dial.
6. Arm LIVE and verify the dial and all linked controls in Arena. A composition/layer dial applies across the song; a clip-owned dial needs the correct placement.

CONNECT, refresh and switching songs while connected relink the song's bound lanes. If an original control gained a dashboard link, its lane can follow the dial; after that link is removed it can target the original control again. Keys are preserved. Re-added effects with new IDs can also be found when exactly one eligible same-name effect/parameter matches. Review **LOG** and Arena after relinking, especially when effects were recreated. Clip-effect matching stays on the placement's clip; matching a song-wide effect requires a unique eligible non-clip match.

Each changed binding produces a LOG line, and the batch is one Undo step. Older generated long lane names become concise effect/control names; a name you typed is retained. Relinking repairs eligible parameter bindings, not deleted/recreated clip-placement identities.

### Schedule an existing composition effect

An enable window controls when an effect is bypassed. Its parameter curves are authored separately.

1. Add/configure the composition effect in Arena.
2. In StruKture choose **RESOLUME BROWSER › EFFECTS** and locate it beneath **COMPOSITION FX · ALL LAYERS**.
3. Ensure its bypass control uses Static in Arena. Ordinary controls you transfer also need Static.
4. Drag the effect onto the timeline's **COMPOSITION FX** row. An initial four-second enable window appears, bounded by the song's end.
5. Drag, trim or enter START/END to place it around the desired section.
6. Add more windows when the effect should return. During LIVE the effect is enabled inside any of its unmuted windows and bypassed outside them.
7. Transfer an effect parameter to KEYFRAMES if you also want its amount, color or another control to change. That parameter applies across the song, while the enable windows govern bypass.

Composition FX windows that do not overlap share the same visual height. Overlapping windows stack so each remains selectable. That visual stacking does not change Arena's effect processing order; Arena's native effect stack determines the result.

You can have overlapping windows for the same composition effect. Their enabled spans combine: muting one does not bypass the effect while another unmuted window is active.

Layer and clip effects retain their owners and offer parameter automation; they are not composition enable windows. A composition effect without an exposed bypass cannot be scheduled as a window. Arena's primary Transform is one such case; its editable parameters can still be transferred.

### Arm and verify native playback

1. In Arena select the deck saved with this song's arrangement. Check that the composition contains the expected sources and effects.
2. In StruKture refresh the browser. Resolve missing clips, non-Static target controls, type changes and timing/overlap errors; review any relink messages in LOG.
3. Pause the transport and seek to a deliberate test point. Arming evaluates that position, so a point inside a block can connect its clip immediately even while StruKture is paused.
4. Click the **LIVE OFF** button to switch it on. StruKture validates the program and captures the current values of the controls it will own. Wait for **LIVE ON** and the footer **LIVE — native clock controls Arena · edits go out as you make them**.
5. Play through a placement entry and exit. Confirm the right clip connects on its own native Arena layer. A positioned clip follows SOURCE IN plus elapsed placement time; a TRIGGER clip plays in Arena's own transport for the block's connect/clear window.
6. Check a parameter curve in Arena. Confirm its visible result as well as its changing numerical value.
7. Pause, seek, change playback speed and test the transport loop. The arrangement follows the song clock, including a clock StruKture is already following.
8. Hide the panels briefly and check Arena again. Scheduling runs in the native service and continues while the panels are hidden.
9. Click **LIVE ON** to turn it off at the end of the test. Wait for control restoration to finish before rearming.

The native scheduler runs at approximately 60 updates per second, with authored controls sampled from the same evaluator KEYFRAMES uses. Compilation has a two-million-sample budget across the program. Shorten unnecessarily long spans or transfer fewer parameters if that limit is reached.

LIVE owns declared clip layers. During gaps it clears those layers, including a clip that was already connected when you armed in a gap. Other Arena layers remain outside that clip ownership.

When entering a placement, StruKture temporarily gives its source **Own Layer** targeting, **Normal** trigger style and **None** beat snap. For a positioned Timeline clip it also pauses native direction and writes the desired source position. A trigger clip keeps playing in its own transport. Captured controls participate in restoration when LIVE turns off while connected.

Playing an arranged song with LIVE off does not launch its Arena clips. When connected, the panel pulses the LIVE button and explains **LIVE is off — Arena is not following the playhead**. Inspecting or moving the playhead while offline remains useful for authoring.

### Stop, revise and recover

**LIVE OFF** disarms the native program. While Arena remains connected, StruKture clears the clips it still owns and restores captured parameter/control values. It does not reconnect a clip that was playing before LIVE; reestablish your desired Arena picture afterward when needed.

Turning off LIVE can take a moment while those writes finish. If the message says **Arena is still restoring its controls**, wait before trying to arm again. Restoration retries individual controls and continues even if one fails. If it reports **Resolume did not take back every value at LIVE OFF**, inspect Arena; the unrecovered baseline is retained, and turning LIVE on and off again can retry the remaining restoration.

**DISCONNECT**, **CONNECT** and quitting StruKture while LIVE give the values back in the same way, and wait up to a second and a half for Arena to read them [0.71.0]. An Arena that hangs does not hold LIVE OFF, PANIC, DISCONNECT or the quit until it is back: after a few seconds StruKture ends the connection by itself, and what Arena had not read stays as the timeline left it. Press CONNECT when Arena is back.

The following actions disarm the integration:

- Switching the active StruKture song.
- An edit that makes the compiled program invalid, such as a missing target, incompatible type, unsupported phase source or invalid timing. Valid arrangement/key edits update Arena while LIVE stays on.
- Changing to a deck incompatible with the song's saved clip arrangement, or an Arena composition change that invalidates the controlled objects. Unrelated catalog additions or changes need not disarm it.
- Disconnecting the Webserver connection.
- Pressing **PANIC**.
- Manually connecting a different clip on a controlled Arena layer.

When a manual replacement clip is detected, StruKture leaves that replacement playing. It reports that the controlled layer was triggered manually. Resolve what should own the layer, then explicitly switch LIVE on if you want StruKture to take it again.

An empty layer is allowed. A manual clear or **Play Once & Clear** does not by itself disarm LIVE; StruKture lets the clip go, and the next placement starts as usual. It does not immediately reconnect the emptied clip within the same block.

An actual connection loss cannot restore controls through the broken connection. The integration stays disarmed; it never reconnects or rearms by itself. Reconnect, inspect Arena's state, and explicitly arm when ready.

**BLACKOUT** holds ordinary routed control values at zero. It neither mutes song audio nor sends a visual-black command to Arena. Do not use it as a guarantee that this native timeline stops; **LIVE OFF** or **PANIC** disarms native Arena control.

Song switches need a fresh explicit arm for the new song. Incoming timecode can select and run a song in StruKture, but this integration still disarms on that switch; rehearse your intended song-to-song procedure.

### Use alongside other outputs

While the native timeline is LIVE and armed, it owns the standard **Settings › TRANSPORT** destination using the Resolume preset and the same configured host name/address. Those ordinary transport packets are suppressed for that destination; other applications and other Arena hosts keep receiving their own transport.

Use the same host spelling when both configurations refer to the same Arena computer. The ownership comparison uses the configured host strings; `localhost` and `127.0.0.1` are different spellings there.

This ownership covers the standard Resolume transport preset. Review independent **ROUTING** rows and other control software before assigning the same Arena parameter to them as well. A native bound curve and an ordinary OSC route can otherwise both write that control.

For an independent view of the result, enable NDI output in Arena and connect **NDI VIEWER**. Its small preview can help verify clip and effect timing, while Arena's real output remains the final visual check.

### Save and reopen the show

1. Save the StruKture project with Ctrl+S.
2. Save the Arena composition in Arena as well. Keep its media available on the machine that will render the show.
3. Reopen the StruKture project and the matching Arena composition/deck.
4. Connect and refresh RESOLUME BROWSER. LIVE begins off after reopening.
5. Check the block sources and parameters before arming.

Local rows, clip/effect windows, SOURCE IN, loop/mute choices and bindings save with the song in both the project and its song-library record. The ordinary parameter groups and keyframes travel with that work. Arena's own composition and video media must be preserved separately.

When connected, a block's displayed name, coordinates and custom layer/column names follow the current clip identity in Arena. Moving a source slot can update those labels without replacing the saved identity. This is a display update, not proof that every kind of layer move is playable: LIVE still validates that the clip belongs to the saved source layer.

If the saved clip identity is absent, the block reads **UNRESOLVED · ARENA CLIP MISSING**. Saved identifiers are retained for explicit repair; a similar name or the same numbered slot is never silently substituted. Refresh or return to the correct deck first. If the original source was deleted/recreated, replace the placement and review its parameter work before removing anything you need to retain.

### Practical troubleshooting

| What you see | What to do |
|---|---|
| Panels absent from + PANEL | Update to StruKture 0.33.0, then open + PANEL › SHOW PROGRAMMING. Both panels are included in that release. |
| “Resolume Timeline connects from the StruKture desktop app” | Use the desktop build with the native service. A browser UI preview cannot connect. |
| **ARENA DISCONNECTED** / no catalog | Enable Arena Webserver, confirm host and its Webserver port, and CONNECT. Check Arena is running on that machine. |
| **CATALOG LOADED · OUTPUT OFFLINE** | The retained catalog is inspectable; reconnect before relying on LIVE output. |
| Clip tile has no picture | A source glyph is allowed. Check the transport reason and clip identity; a thumbnail is not a prerequisite for scheduling. |
| **TRIGGER** / no SOURCE IN | The clip uses its own Arena transport. For frame-positioned playback, use Timeline with position/direction controls and positive duration, then refresh. |
| **Two clips cannot overlap in one row** | Move one block to another row or change its enabled time span. |
| **Arena plays one clip per layer** | Separate enabled clips using the same native Arena layer in time. Different local rows do not remove Arena's one-clip-per-layer limit. |
| Duplicate needs an empty span | Leave a same-length span after the original within the song, or move/trim material first. |
| Transfer needs a placement | Select that clip's timeline block, then its clip or clip-effect parameter. |
| Parameter asks for **Static** | Change its real phase source in Arena, refresh and retry. Composition-effect bypass also requires Static for LIVE windows. |
| Parameter shows **VIA DASHBOARD** | Transfer keys its named dial. Make that target dial available/Static and check everything linked to it in Arena. |
| Blend-mode lane changes but picture does not | Check whether you keyed **CROSSFADE ONLY**; it affects transitions. Use mixer Blend Mode for normal compositing. |
| **Checking the parameter phase source…** persists | Confirm the Webserver connection and refresh. Unknown phase sources are refused. |
| Parameter transferred but nothing moves | Confirm the correct placement/scope, create changing keys, arm LIVE, and inspect the target in Arena. A constant remains constant. |
| Parameter shows 65% instead of 0.65 | That is Arena's display multiplier. The native value and normalized curve remain consistent; use the displayed units/range when reviewing the control. |
| **Arena changed decks** | Select the song's saved deck in Arena and reconnect/refresh before LIVE. |
| **UNRESOLVED · ARENA CLIP MISSING** | Return to the correct composition/deck and refresh. If the source was replaced, repair the placement deliberately. |
| LIVE turns off after an edit | Read the specific compiler/target reason. Valid edits stay live; repair the invalid target, timing or phase source, then rearm. |
| MOODS changed but Arena did not | Mood weights are captured on arm. Turn LIVE off/on to capture the new stack. |
| Source-in/timing outside range | Keep START/END inside the song, END after START, and SOURCE IN below the media duration. |
| Sample/program limit | Shorten the program, reduce transferred parameters or avoid unnecessarily long spans; follow the compiler's refusal. |
| Native animation detected on arm | Set every bound control and scheduled effect bypass to Static. A successful earlier transfer does not prevent a later Arena-side driver change. |
| Layer triggered manually / replacement preserved | Decide whether Arena's operator or StruKture should own that layer. LIVE is off; explicitly rearm after resolving the handover. |
| **Arena is still restoring its controls** | Wait for LIVE OFF/restoration to complete before another arm. |
| **Resolume did not take back every value at LIVE OFF** | Inspect Arena and retry the remaining restoration with LIVE on/off once the target responds. |
| Output stops after a song switch | Expected disarm: check the new song's deck/bindings and explicitly arm its timeline. |
| BLACKOUT does not black the Arena picture | Use the appropriate visual-black control in the receiving rig. LIVE OFF/PANIC releases this integration rather than guaranteeing a black frame. |

Read **LOG** when a connection, transfer or arm fails. Capture the exact message, active song, deck, clip layer/column and app version/build when asking for help.

## BACKUP STRUKTURE — a second computer takes over [0.43.0]

BACKUP STRUKTURE runs one show on two StruKture computers, so the show goes on when one of them fails. **Settings › BACKUP** pairs them: one computer is the MAIN, the other the BACKUP, and the BACKUP keeps a live copy of the show and takes over by itself. Windows only for now. The **BACKUP** chip first in the top bar, the window title, the LOG (source `backup`) and SHOW CHECK's BACKUP area say at every moment which computer runs the show and whether the BACKUP would take over. A BACKUP is a second computer, not a backup file: for a spare of the show's files, export a `.strukpkg` package.

### What it does

Two computers run the same show. The LIVE one sends it; the STANDBY one follows in silence and takes over when the LIVE one goes quiet for about 3 seconds. It never hands the show back by itself.

Each computer is **designated** MAIN or BACKUP — fixed per computer, in **Settings › BACKUP › This computer**. At run time each is **LIVE** or **STANDBY**: the MAIN is normally LIVE, the BACKUP STANDBY. After a takeover the BACKUP is LIVE, and the MAIN, when it comes back, is STANDBY until you press **RECLAIM** on it.

The STANDBY copies the show from the LIVE computer as you work, plays along with its transport and holds every output: OSC, Art-Net DMX, MTC, Art-Net timecode and LTC, MIDI, its music, DJ Link and StageLinQ talk, Ableton Link LEAD, Resolume LIVE, NOTCH, UNREAL and BLENDER TEST LIVE, and writes to other programs. Held output is counted, never sent — **Settings › BACKUP › Outputs held** shows how much.

### What you need

- **Two computers with the same StruKture** — the same release and build on both. Another release or build copies the show and arms, with a warning; a StruKture whose data formats differ (the show file, the analysis cache, the routing evaluator, the lanes feed or the BACKUP protocol) copies nothing and never takes over by itself. Windows 10/11 x64 on both: the Mac version of BACKUP is on hold.
- **One show network** both computers are on. A cable straight between the two, on a second network port, is recommended as a second path, with a fixed address on both ends in a small private range of its own (see [Two LIVE, firewall and networks](#two-live-firewall-and-networks)).
- **Windows Firewall allowing StruKture** on both. Windows asks the first time BACKUP listens: allow it on private **and** public networks — or make the show networks Private.
- **The show's songs on the MAIN.** The BACKUP needs none of its own: what it lacks is copied.
- TCP port **47950** and UDP **47959** free on both — **Settings › BACKUP › Port** moves them; type the same on both computers.

### Set up the pair

1. **On the MAIN:** **Settings › BACKUP › Backup** on. A computer switched on for the first time listens 3 seconds for a MAIN on the network, its outputs as they were; it hears none, so **This computer** reads **MAIN**.
2. **Network:** keep **ALL WIRED NETWORKS** — the show network, and a direct cable when you add one.
3. **Pair token › COPY** (**👁 SHOW TOKEN** shows it for 10 seconds, to type it instead).
4. **On the other computer:** **Backup** on. It hears the MAIN and sets itself to **BACKUP** — the LOG says *this computer is set to BACKUP (a MAIN was found on the network)*. Until the two are paired it stands by, its outputs held, whatever it was sending. Paste the token into **Set token** and press Enter.
5. The two pair: **Other computer** names the MAIN, and the BACKUP's chip reads **STANDBY · COPYING 3/18** while its songs copy.
6. **Open the show on the MAIN** (or keep it open). The BACKUP opens its copy by itself — never open a show on the BACKUP.
7. **Wait for STANDBY · ARMED** on the BACKUP: in step with the MAIN for 10 seconds. Only an ARMED STANDBY takes over by itself. The MAIN's chip then reads **LIVE · BACKUP ARMED**.

A BACKUP is the second computer; the `.strukpkg` spare you export is a package — they are not the same thing.

### Pairing and the token

The token never travels on the network: each computer proves it holds it. It is 20 letters and digits (like `7K3Q-9XWM-2PDA-H4TN-ZB8R`; dashes and spaces do not matter), made when BACKUP is first switched on and kept in this computer's own BACKUP settings file beside the UNREAL BRIDGE's — never in the show and never in the LOG.

- **↻ NEW TOKEN** (click twice — the second click 0.6 to 4 seconds after the first) makes a new token and lets the other computer go until it has it. It is refused while this computer is LIVE and the STANDBY is armed: make the new token on the STANDBY instead (it lets this pair go), or switch BACKUP off here first.
- **Set token** takes the token from the other computer. A token is never applied half typed: it is taken when you press Enter or leave the field.
- **Main's address** (on the BACKUP only): for a MAIN that is not found by itself — its address on the show network, with `:port` when it is not 47950.
- **Allow routed computers**: off, the other computer must be on this network's own subnet; on, also through a router — the heartbeat then goes through it too, to the address the two paired on. Only on a show network you trust.

Only one pair works: a third StruKture with the token is refused (*already has a backup*), and so are two MAINs or two BACKUPs — set one to the other in **This computer**, which is fixed while paired (switch BACKUP off to change it). A computer whose pairing fails five times waits a minute.

### What is copied, and what is not

**Copied** from the LIVE computer to the STANDBY: the project (every change in a second or two), the transport (the STANDBY plays along, silently, where the LIVE computer's music is heard), BLACKOUT, OVERRIDEs, MOODS, Resolume LIVE, NOTCH, UNREAL and BLENDER TEST LIVE, the songs' audio, the MAIN's analysis and the stems the show uses. Each computer keeps its own devices: the audio and MIDI ports and the DECK SYNC adapter are never copied over. A LightAct preset takes the LIVE computer's .la path when that file is on this computer too, and keeps the .la this computer had for it when it is not.

Song folders on the BACKUP are never renamed, moved, merged or duplicated, and while it stands by it writes nothing into one that already exists: what it lacks goes into `<home>\Backup`. Once it has taken over and its transport has been stopped for 2 seconds, it updates its song records and audio caches in its own folders as any LIVE computer does. A song the BACKUP has no folder for gets one, as an import makes it; the MAIN's analysis goes to `<home>\Backup\analysis`, stems it lacks to `<home>\Backup\stems`, and the show itself to `<home>\Backup\Show\<Name>`. Files go one at a time, checked by their SHA-256, more slowly while the MAIN plays. While BACKUP is on, the BACKUP plays the MAIN's beat grid of every song. Keys therefore land at the same times on both; SHOW CHECK notes the songs whose own analysis on the BACKUP differs, and nothing moves because of it.

**Not taken over:** the NOTCH BRIDGE (it serves Notch on this computer), a paired Unreal or Blender (StruKture Link reconnects to the address it knows), MCP clients, NETWORK VIEWER bookmarks, and anything that sends OSC to this computer's address (AudioSlice, LightAct's OSC IN). Send those to both computers, or to a broadcast address. A LightAct driven over its [API](#lightacts-api-see-and-play-each-songs-timeline-0690) is not taken over either: each computer reaches only the LightAct beside it, which waits for the next play or song change. The SHOTZ BRIDGE is not taken over either: switch it on on both computers with the same token, and SHOTZ follows the LIVE one — see [SHOTZ BRIDGE](#shotz-bridge--shotz-follows-the-playhead-and-cuts-cameras-0510) [0.51.0]. The SHOTZ plugin is not copied either: switch it on in both computers with the same settings, and SHOTZ sends to both — with SHOTZ on one of the two computers, see [SHOTZ plugin](#shotz-plugin--camera-cuts-drive-your-looks-0520) for BACKUP [0.52.0]. **Not copied:** MIDI controllers plugged into the MAIN (plug them into the computer you play from) and the undo history — each computer keeps its own, and a copy or a role change clears it.

### LIVE and STANDBY

The chip first in the top bar says what this computer is; click it for the readiness list and **TAKE OVER** / **RECLAIM**. On a STANDBY the window title starts with `STANDBY · `.

| Chip | Means |
|---|---|
| **LIVE · BACKUP ARMED** | This computer sends the show; the other stands by, in step, and takes over after 3 s of quiet. |
| **LIVE · BACKUP NOT ARMED** | The other stands by but would not take over yet — its hover says why. |
| **LIVE · NO BACKUP** | BACKUP is on but no other computer is heard: if this one stops, nothing takes over. |
| **LIVE · TOOK OVER 21:14** | This computer took over by itself at 21:14 (a TAKE OVER or RECLAIM by hand does not show it). On the BACKUP, RECLAIM on the MAIN once it is back and in step; on the MAIN, the BACKUP stands by again once it is back. SHOW CHECK's ACKNOWLEDGE clears the chip. |
| **STANDBY · ARMED** | Outputs held silent; it follows the LIVE computer and takes over after 3 s of quiet. |
| **STANDBY · COPYING 15/18** | Outputs held silent; songs still copying. |
| **STANDBY · NOT ARMED** | It would NOT take over yet — its hover says why. |
| **QUIET 1.8 s** | The LIVE computer is not heard: the time left before the takeover — unless a veto stands, which its hover names. |
| **QUIET · NOT ARMED** | The LIVE computer is not heard, but this STANDBY is not armed: it does not take over by itself — TAKE OVER by hand if the show must go on. |
| **NOT TAKING OVER** | The LIVE computer is quiet, but a veto, or a STANDBY that is not armed, stops the takeover. |
| **HANDOVER…** | TAKE OVER or RECLAIM is under way. |
| **HELD · FINDING** | Starting up: outputs held while it finds the other computer — a few seconds. |
| **NOT LIVE · TAKE OVER?** | Nobody here is sure who is LIVE: outputs held until you press RECLAIM (only the MAIN shows it) — see [Two LIVE, firewall and networks](#two-live-firewall-and-networks). |
| **TWO LIVE** | Both computers say LIVE: the one with the older term stands down as soon as the two hear each other — at the same term, the BACKUP. |

**A STANDBY shows the show but edits none of it.** Each panel carries a strip — *STANDBY — <the LIVE computer> is LIVE: edit the show there; this view follows it* — and a click, a key or a drag that would edit does nothing; scrolling, zooming and the view controls still work. The transport is the LIVE computer's: PLAY, the keyboard, MIDI TEMPO and the menus are refused with a LOG line (*STANDBY — the LIVE computer drives the transport (PLAY not taken)*). BLACKOUT and PANIC are pressed on the LIVE computer — on a STANDBY they are disabled and their hover names it. **File › New** and **Open** are refused: switch BACKUP off first to open another show. THIS COMPUTER settings stay each computer's own and stay editable: the audio and MIDI devices, the DECK SYNC adapter and Settings › BACKUP itself. SHOW CHECK on a STANDBY only shows: a fix that would change the show is held there (press it on the LIVE computer), while CONNECT to Arena and the buttons that only open a place still work. A model over MCP reads a STANDBY but cannot write to it.

**Quitting.** A LIVE computer with an ARMED STANDBY asks *Quit — the STANDBY computer takes over*: **Quit and hand over** hands the show over at once. Quitting a STANDBY asks too: *Quitting leaves the show without a STANDBY computer.*

### When the LIVE computer goes quiet

The two computers send each other a heartbeat 20 times a second on every network path between them. When every path has been quiet for 3 seconds, an ARMED STANDBY takes over: its chip counts **QUIET** down, then reads **LIVE · TOOK OVER**, and the LOG says *BACKUP — this computer (BACKUP) took over from <the other computer> at 21:14:07 — it was quiet for 3.0 s · outputs are LIVE here*. In all, about 3 seconds pass with no output from either computer: set what reads StruKture's timecode to freewheel, and Art-Net nodes to keep their last frame, for longer than that — 4 seconds or more.

It also takes over, without waiting for every path to go quiet, when the LIVE computer:

- **stopped its window** for 3 seconds while it played — not while it loads a song or a show (then it waits up to 10 seconds);
- **lost its show** while it played — its window reloaded with no show open — 3 seconds later. File › New or opening another show on the LIVE computer is your own choice: the STANDBY never takes over for it;
- **lost the show network** and says so over a direct cable in a range of its own — after 3 seconds;
- **quit** — at once.

The computer that takes over keeps the show where it was. Its position does not move (it was already playing there). BLACKOUT and the OVERRIDEs stay as they were, each OVERRIDE sent once. Open gates close on time and none opens twice, no cue fires twice, and no PLAY, STOP or GO is sent again. Timecode goes on at the current frame — one MTC Full Frame, then running. Arena's timeline is armed again with ADOPT: clips already on Arena's layers are not launched again. With STANDBY AUDIO SILENT the music and LTC come up in 10 ms.

One limit: a LIVE computer whose StruKture is stuck — its window frozen together with the desktop side behind it — has its network outputs held at once when it stands down, but its MIDI and its music go on until StruKture responds again. The [hardware A/B switch](#sound-ltc-and-midi-on-cables) covers that.

### When it will not take over

- **Never armed.** A STANDBY that has not been in step with the LIVE computer for 10 seconds since StruKture started here does not take over by itself — the chip reads **NOT TAKING OVER**. ARMED lasts for the app run, except when the LIVE computer opens another show or starts a new one, the versions are refused, BACKUP is switched off, a new token is made or the role changes. An armed STANDBY whose current song is not copied yet takes over anyway and says so: *took over before "<song>" was ready here — it plays once its audio is decoded*.
- **A veto** — for the quiet takeover only. The STANDBY does not take over when:
  - *it still hears the MAIN on the show network — only the link between the two computers is down* (the MAIN's own DJ Link, Art-Net timecode, OSC or beacon heard within the last 2 seconds);
  - *it hears nothing of the show network — its own cable or firewall* (nothing it heard in the minute before — players and mixers on DJ Link, programs that send it OSC or Art-Net timecode — is heard now; the MAIN's own traffic and Ableton Link never count);
  - *its own network adapter is down*;
  - *Windows moved its network to Public, and nothing from the MAIN has come through it since*.

  It takes over the moment the veto clears. TAKE OVER by hand if the show must go on from there.
- **Different data formats:** a StruKture whose show file, analysis cache, routing evaluator, lanes feed or BACKUP protocol differs copies nothing and is never armed; another release or build with the same formats copies and arms, with a warning. SHOW CHECK says which long before the show.

### RECLAIM and TAKE OVER

On the MAIN, once it is STANDBY and in step, RECLAIM hands the show back at an agreed instant 0.3 seconds later — no output goes out twice and none is missed. Between songs is cleanest. On the BACKUP the same button is **TAKE OVER**: for a MAIN that misbehaves without going quiet. It is in the chip's popover and in Settings › BACKUP.

- **Two clicks**, the second 0.6 to 4 seconds after the first. While it cannot work the button is disabled and says why (a handover under way, BACKUP still finding the other computer …).
- At the instant, the computer giving the show away releases its MIDI notes, keeps sending the same DMX for 11 seconds and then one zero frame, and lets Arena go without restoring anything. The other goes LIVE one frame later: only cues after the instant fire, and the OVERRIDEs go out once. A MIDI NOTE sounding at the instant ends there.
- No answer within a quarter of a second: nothing changed (*did not reach*). The new LIVE computer not heard within 3 seconds: the first takes the show back.
- **TAKE OVER ANYWAY** (**RECLAIM ANYWAY** on the MAIN): when the pair is not in step — changes behind, songs still copying, its transport more than 20 ms off, not armed, the other computer out of reach, different versions — the button names the problem and takes two clicks too. This computer goes LIVE at once, and the other stands down as soon as it hears it, with one DMX zero frame and no 11-second overlap. With nobody LIVE, TAKE OVER makes this computer LIVE at once.

There is no MAKE STANDBY button: TAKE OVER on the other computer does that. A model over MCP can never press TAKE OVER or RECLAIM.

### Sound, LTC and MIDI on cables

With STANDBY AUDIO SILENT and StruKture carrying the music, a takeover leaves about 3 seconds of silence. For no gap, set STANDBY AUDIO LIVE on both and feed both into a hardware A/B switch. **Settings › BACKUP › Standby audio**: SILENT (the default) keeps the STANDBY's music and LTC at zero and its window muted, and brings them up in 10 ms at a takeover; LIVE plays them on the STANDBY too — LTC included — for an A/B switch that picks one computer.

LTC on a sound card, the music and MIDI over USB cannot be silenced by software on a computer that lost only its network — run them through a hardware A/B switch, or from one computer only. MIDI notes the dead computer left sounding on its own port cannot be released from the other. A STANDBY that analyses this computer's own playback (Settings › AUDIO › SYSTEM OUTPUT) hears silence while it stands by: give it its own split of the input.

### DMX and Art-Net nodes

An Art-Net node that hears two computers merges them. On HTP (most nodes' default) a stopped computer's last frame stays as a floor for about 10 seconds. At a hand-over the computer that stands down sends the same DMX for 11 seconds and then one zero frame. For a backup rig set the nodes to LTP, or to one source. After TAKE OVER ANYWAY, or when a computer stands down because the other took over, it sends one zero frame at once and no 11-second overlap. A computer that died can clear nothing: its last frame stays until the node lets it go.

### DECK SYNC and the CDJs

Only the LIVE computer talks to the players. After a takeover it joins them as a player (about 4 seconds) with a PLAYER № it picks itself; meanwhile it runs on from where the other computer was, FOLLOW holds the song where it is and DECK· gates wait. While BACKUP is on, DECK SYNC's **PLAYER №** is chosen automatically on both computers, so the one that joins never meets the other's number still held by the players. A STANDBY only listens to the players and never joins them, and DECK HISTORY's **SAVE** runs on the LIVE computer only. FOLLOW holds until the player's status is heard (at most 10 seconds), then goes on without a seek.

### Timecode across a takeover

Do not let the BACKUP chase the MAIN's own timecode: when the MAIN stops, that clock stops with it. A FOLLOW engine that followed the MAIN's own Art-Net timecode stops following at a takeover. A FOLLOW engine that chases house timecode takes over the LIVE computer's learned lead and checks for 2 seconds that the clock still runs. On the STANDBY, TIMECODE OUT runs held at the current frame; at a takeover MTC sends one Full Frame and Art-Net timecode one packet at once, so receivers do not jump.

### Two LIVE, firewall and networks

- **Firewall and Public networks.** Windows asks to allow StruKture the first time BACKUP listens — allow StruKture on public networks too, on both computers (an installer run as administrator allows it on every network already), or make the show networks Private (Windows Settings › Network & internet › the adapter › Network profile type); else the pair cannot hear each other on them, and SHOW CHECK says so. On a network Windows calls Public, a firewall that does not allow StruKture there blocks the heartbeat silently. While the other computer still comes through another path (a direct cable), **Settings › BACKUP › Listening** and SHOW CHECK name the Public network whose own path to it is quiet, or never carried a heartbeat — a quiet path on another network says nothing of it, and a network that carries no path between the two is not named. The pair's TCP session counts as coming through too [0.45.0]: when this computer's only network is Public and lets the session through (this computer dialled out) but keeps the heartbeat out, that network is named — before, nothing was, and the BACKUP simply never armed. The LOG says it once whenever a Public network's path carries nothing for 10 seconds, also when the other computer is simply switched off. When nothing of the other computer comes through at all, SHOW CHECK reads *not paired* and names a Public network on this computer as a possible cause. With StruKture allowed there, a Public network blocks nothing: the heartbeat comes through, nothing warns, and a takeover works as on any other network. A MAIN that starts alone goes LIVE on a Public network as on any other: a Public network never holds it by itself (see **Restarting**).
- **A second path.** A cable straight between the two computers, on a second network port, is a second path: give both ends of the direct cable a fixed address in a small private range of its own, different from the show network. The BACKUP then takes over only if both paths go quiet — or if the MAIN tells it over the cable that it lost the show network. Wi-Fi and VPNs are left out of ALL WIRED NETWORKS unless you pick them, so a computer that left the show network is not kept alive by them. A direct cable that shares the show network's range (both left with no address set, so Windows gives each one by itself) counts as part of the show network: a pulled show cable is then not seen as lost, so the BACKUP does not take over by itself — press TAKE OVER on it. Such a cable can also be taken for the show network itself when the show's own devices use addresses Windows gave by itself (CDJs with no address set): then pulling the direct cable reads as the MAIN losing its network. A fixed range of its own for the direct cable avoids both.
- **Two LIVE.** Each takeover starts a new term. When the two hear each other, the one with the older term stands down at once, with one DMX zero frame; at the same term the MAIN stays LIVE and the BACKUP stands down. Meanwhile both chips read **TWO LIVE** and SHOW CHECK says it on both. A MAIN whose cable comes back after the BACKUP took over sends until it hears the BACKUP — within a twentieth of a second — then stands down the same way.
- **Restarting.** A MAIN that restarts while the BACKUP is LIVE comes back STANDBY, opens the show by itself — mid-song too: the BACKUP sends it the whole show while it plays, each song's NOTCH BRIDGE profiles one every half second — follows, and arms after 10 seconds in step; it never joins the CDJs. The first time its own show file differs from the copy, it keeps it beside it as `<Name>.before-sync-<date>-<time>.struk`. A MAIN that starts alone and hears nothing (the BACKUP off, or not heard) goes LIVE after 5 seconds — on a network Windows calls Public too — unless it handed the show over when it last quit, was STANDBY then, stopped unexpectedly while the BACKUP was armed, or the BACKUP held the last term and this computer did not run the show in it (a switch-on while sending counts once the BACKUP has answered and stood by — not one that stood down for the BACKUP, or never heard it): then the BACKUP may have the show, so it stays held and asks first, with **NOT LIVE · TAKE OVER?**. Check the network (a network Windows calls Public, or the link down, keeps the two from hearing each other), or press **RECLAIM** (the MAIN's TAKE OVER) and it goes LIVE. A BACKUP that starts first stands by and never takes over at soundcheck.
- **Switching BACKUP on mid-show** on the computer that is sending the show keeps it LIVE: nothing is held. Sending means playing, its music or MIDI going out, or OSC, DMX or timecode sent in the last 2 seconds — an output only set up, and idle, does not count. A computer set to BACKUP that is not paired yet never goes LIVE this way: it stands by, not armed, until it is paired. If the other computer runs the show already, this one stands down to STANDBY as soon as it hears it; should both be switched on mid-show while sending, the MAIN stays LIVE and the BACKUP stands down.
- **Keep the STANDBY awake.** A minimised or sleeping window follows slowly — the MAIN's SHOW CHECK names the BACKUP's page rate. BACKUP keeps Windows from putting the computer to sleep while it is on (the screen may still turn off); **Window speed** in Settings › BACKUP asks for one restart of StruKture when a hidden window is not yet kept at full speed.

### Before the show: test the takeover

Test on the real rig, with a test installer on the second computer, before you rely on it:

1. **Pull the MAIN's power** mid-song: the BACKUP's outputs come back within about 3 seconds — DMX on an HTP and on an LTP node, OSC to LightAct, LTC, MTC, Art-Net timecode, Link, DECK SYNC on the CDJs (FOLLOW holds, then goes on) — and no cue or clip fires twice.
2. **Pull the MAIN's show cable**, first without and then with a direct cable between the two (fixed addresses in a range of its own): without it the BACKUP takes over on quiet and the MAIN's own LTC and music keep going (the cable rule above); with it the BACKUP takes over because the MAIN lost its network, and the MAIN falls silent. Plug it back: no burst.
3. **Freeze the MAIN's window** (Task Manager › end the *msedgewebview2* process of StruKture): the BACKUP takes over, the MAIN's window goes mute and its timecode stops. Then make the STANDBY's window hit an error (the diagnostic overlay shows) and check it still takes over, unmutes and plays MIDI.
4. **Set the STANDBY's network to Public.** With StruKture not allowed on public networks there, the heartbeat stops coming through and the STANDBY does not take over (veto: SHOW CHECK and the LOG say Windows moved its network to Public). With a direct cable that still passes the heartbeat, SHOW CHECK, **Settings › BACKUP › Listening** and the LOG name the show network as Public, and never the cable. With StruKture allowed on public networks (an installer run as administrator allows it on every network), the heartbeat keeps coming: nothing warns, and pulling the MAIN's power still makes the STANDBY take over.
5. **Minimise the STANDBY for 10 minutes**, lid open and plugged in: the MAIN's SHOW CHECK shows its page rate, and it stays within 40 ms.
6. **RECLAIM** mid-song and between songs: Resolume neither restores nor relaunches anything, DECK SYNC re-joins, DMX on HTP and LTP through the 11-second overlap and its zero frame, no gate edge twice (watch an EDGES route in OSC COMMANDS).
7. **Restart the MAIN while the BACKUP is LIVE**, mid-song: it comes back held, opens the show by itself while the BACKUP plays, keeps its own copy, follows, reads **STANDBY · ARMED** 10 seconds after it is in step, and never joins the CDJs. Again with its network Public and StruKture not allowed on public networks there: it hears nothing and comes back **NOT LIVE · TAKE OVER?**. With StruKture allowed on public networks it hears the BACKUP and comes back STANDBY, as before.
8. **Different versions**: a StruKture with other data formats is refused (nothing copied, never armed); another release or build with the same formats copies and arms, with a warning.
9. **A song whose own analysis differs** on the BACKUP: the MAIN's plays there (keys land at the same times), and SHOW CHECK lists the song.
10. **First run of a per-user install** on both: the firewall prompt shows; tick private and public; pairing works.
11. **Quit the MAIN cleanly** while it plays: the BACKUP takes over at once, and Arena is left alone by the quitting MAIN.
12. **TAKE OVER ANYWAY** on the BACKUP while the MAIN still sends: one zero frame from the MAIN, no 11-second overlap.

### BACKUP troubleshooting

SHOW CHECK's BACKUP area comes first in its panel; each finding's **OPEN SETTINGS › BACKUP** button goes to the pair.

| SHOW CHECK says | Why | What to do |
|---|---|---|
| **The two computers do not agree who is LIVE** | Both say LIVE (the link between them is cut), or neither does, or this computer cannot tell | Check the network between them. With nobody LIVE, TAKE OVER on the computer that should run the show. |
| **The two computers run different StruKture versions** | Other data formats (nothing is copied, never armed), or another release or build with the same formats (copied and armed, with a warning) | Install the same release and build on both. |
| **The BACKUP would not take over now** | Not armed: not in step for 10 s yet, still copying, the show changed, its page not running | Wait for the copy; keep the BACKUP's window open; the finding names the reason. |
| **The LIVE computer went quiet and this computer did not take over** | A veto: the MAIN still heard, nothing of the show network heard, the adapter down, or a Public network | Fix the network named; TAKE OVER by hand if the show must go on from here. |
| **The other computer is not heard** | Paired this run, then lost: its StruKture closed, its cable out, a firewall | Bring it back on the network; on the LIVE computer nothing takes over meanwhile. |
| **The BACKUP is not in step with the show** | Changes or songs still on their way | Wait a few seconds; behind for a minute while the show plays is a PROBLEM — check the network. |
| **BACKUP is on but this computer is not paired** | No other computer, different tokens, two MAINs or two BACKUPs, a third computer, or a firewall that lets nothing of the other computer through (a network Windows calls Public, StruKture not allowed there — the finding names it when this computer has one) | COPY the token on the MAIN and SET TOKEN on the BACKUP; set one computer to BACKUP; allow StruKture on private and public networks on both. |
| **BACKUP cannot hear the other computer on this network** | The port is taken, the adapter is missing, no wired network is up, or Windows calls the network Public and the heartbeat does not come through it while it comes through another path (with StruKture allowed on public networks it does, and nothing warns) | Free the port or pick another on both; pick the adapter; make the network Private, or allow StruKture on public networks. |
| **A BACKUP page runs slowly** | The STANDBY's window is minimised, asleep or hit an error | Keep its window open and the computer plugged in; reload it when the show allows. |
| **This computer took over the show** | It took over (the finding says why and when) | RECLAIM on the MAIN once it is back and in step, or ACKNOWLEDGE. |
| **Nothing on the show network tells a dead LIVE computer from a broken link** | No players, mixers or OSC / Art-Net timecode senders reach the STANDBY | Add a direct cable between the two computers as a second path. |
| **Some outputs leave this computer on its own cables** | Music, LTC on a sound card or MIDI over USB | Use a hardware A/B switch, or carry them from one computer only. |
| **Songs have an analysis of their own on the BACKUP** | The BACKUP analysed those songs itself | Nothing: the MAIN's analysis plays there while BACKUP is on. |
| **This computer is STANDBY** | It stands by (a NOTE) | Nothing — it says whether it is ARMED. |

## WEB REMOTE — a phone shows and runs the show [0.44.0]

The WEB REMOTE puts the show on a phone or tablet: open a page in its browser, type a PIN once, and it shows the clock, the song and its sections with a countdown, the cue list, the decks and the chips — and, when you allow it, big PLAY / PAUSE / STOP, the set list, BLACKOUT and PANIC. Nothing to install on the phone. **PHONE ALERTS** sends a short push to your phone through ntfy when the show needs you. Both are in **Settings › WEB REMOTE**, and both belong to this computer, not the project.

### What the phone shows

- **The clock** — the playhead and the song's length, green while playing, running on between updates; the song's name, and LOADING while a song is switched in.
- **The section now** in big letters, a bar of how far into it, and **NEXT <section> in m:ss**.
- **The chips** — SHOW CHECK's verdict, the BACKUP chip when BACKUP is on, and the incoming timecode when a timecode input is locked or stopped.
- **SECTIONS**, **CUES**, **SET LIST** and **DECKS** below: the sections and the cues of the song with their times (the one the playhead is in lit), the set list with each song's BPM and length, and every deck DECK SYNC sees — PLAY, ON AIR, MASTER, which one is FOLLOWED, the track, BPM and pitch, rekordbox's phrase and its bar (CHORUS 3/8), and the set-list song it matched.
- **Banners** for what changes everything: **StruKture is not answering** (the remote is off, or the phone left the show network), **This computer is STANDBY**, **BLACKOUT**.

The phone follows the desktop's skin (**Settings › LOOK › Skin**).

### Set it up

1. **Settings › WEB REMOTE › Network** — the show network's adapter: the one the phones' Wi-Fi access point is on. **ALL ADAPTERS** also listens on every other network this computer has (venue Wi-Fi, a VPN); **THIS COMPUTER ONLY** serves a browser on this computer.
2. Switch **Web remote** on. It starts with StruKture from then on. **Status** says LISTENING and **Open on the phone** lists the address — `http://<this computer's address>:47440/`.
3. Open that address in the phone's browser. Press **👁 SHOW PIN** on the desktop (the PIN shows for 30 seconds), type it on the phone, give the phone a name, **PAIR**. The phone stays paired across restarts — it asks for a PIN again only after **✕ FORGET PHONES**.
4. **Phones may** — **VIEW ONLY** (the default: the phone reads the show, its buttons are greyed out) or **CONTROL**.

Windows: an install for all users already lets StruKture through the firewall. Otherwise Windows asks the first time the remote listens — allow it, and tick Public too when the show network shows as Public (a switch with no internet often does).

### The buttons (CONTROL)

- **▶ PLAY** and **❚❚ PAUSE** — a tap. **■ STOP** (pause and back to 0:00) — **held** half a second.
- **◀ PREV SONG** / **NEXT SONG ▶**, and a song in **SET LIST** — the first tap arms it (TAP AGAIN), the second within 3 seconds switches to it.
- A tap on a section or a cue jumps the playhead there.
- **BLACKOUT** (every output held at zero; the same button releases it) — **held** for 0.8 s. **PANIC** (transport stopped, every route zeroed, MIDI silenced; BLACKOUT comes on too when a deck or a live input still streams [0.64.0]) — **held** for a second. A pocket press never fires them.

Every press goes through the same command layer models use over MCP, so each one is a LOG line under `mcp` that ends with the phone's name — `perform {"action":"blackout","on":true} · 2 ms — WEB REMOTE · Stage iPad` — and the desktop's view never moves (a model's call with `quiet: true` now moves none either). A press StruKture has not answered within 8 seconds is reported on the phone (*StruKture did not answer in time*) and is then dropped — it never runs late, after you have pressed again. A STANDBY computer refuses them (the phone says so); open the LIVE computer's WEB REMOTE instead — each computer of a BACKUP pair has its own. **PERFORM**'s BLACKOUT and PANIC are now MCP tools too (`perform`), so a model can press them — and a STANDBY refuses that the same way.

### Keep it safe

- **The PIN** is hidden until **👁 SHOW PIN**; keep it off screen shares and front-of-house monitors. **↻ NEW PIN** makes another; phones already paired keep working. Five wrong PINs from one phone lock it out for a minute; twenty wrong PINs retire the PIN until you make a new one. The LOG says so each time. The lockout is on pairing only: a phone already paired from that address keeps working.
- **✕ FORGET PHONES** (click twice) unpairs every phone — do it after the show, or when a phone was lost or lent. It also makes a new PIN and clears the **Phones** list, with the remote switched on or off, so the old PIN pairs nothing afterwards.
- **Ports**: the remote uses TCP **47440** (47440–47449 are kept for it). The UNREAL BRIDGE, the BLENDER BRIDGE and BACKUP refuse those ports, and the remote refuses theirs, the NETWORK VIEWER's, MCP's, Art-Net's and DECK SYNC's — the LOG names which part has a port it will not take.
- **Network**: the page answers only phones on the chosen adapter's own subnet; **Allow routed phones** accepts one through a router or a VPN.
- **VIEW ONLY** unless a phone needs the buttons. Switching to CONTROL is a warning line in the LOG.
- The page is plain HTTP, like OSC and Art-Net: anyone on the show network can read what a paired phone reads. Keep the show network to the show. Other web pages cannot reach the remote, and only the buttons on the phone page exist — a phone can never edit the show.

### PHONE ALERTS

A push to your phone when something on the show computer needs a person — through [ntfy](https://ntfy.sh), free, or your own ntfy server.

1. Install the ntfy app on the phone.
2. **Settings › WEB REMOTE › PHONE ALERTS** — press **⚄ MAKE TOPIC** (a long random topic: anyone who knows a topic reads its alerts), then subscribe to that topic in the ntfy app (**Subscribe on the phone** shows the address).
3. Switch **Phone alerts** on and press **🔔 SEND TEST**. The LOG says whether the server took it.

Tick what alerts you: **SHOW CHECK turns NOT READY** (from OK or NEEDS ATTENTION — not the first check after opening a show), **BACKUP changes hands** (this computer goes LIVE or STANDBY after being the other, or the other computer goes quiet), **Timecode input lost** (a locked input loses lock while the show plays — off by default: MTC and Art-Net cannot tell a source that stopped from a cut cable, so a source stopped mid-song alerts too) and **Timecode out of sync** (an output's IN SYNC dot turns red — off by default). The texts are fixed — "BACKUP changed hands", "Incoming timecode was lost" — and never carry a song, cue, project or computer name: they pass through a server outside the show network. The same alert goes at most once a minute, 30 alerts an hour. A STANDBY sends its alerts too — it is the computer with the news when the LIVE one goes quiet. For your own ntfy server, set **Alert server** (https:// keeps the alert private on the way) and, if it asks for one, **Access token** (never printed; a single `-` clears it).

### Before the show: try the remote

Try it once on the real rig, with the phones the crew will use:

1. **An iPhone and an Android phone** on the show Wi-Fi: open the address from **Open on the phone**, pair with the PIN, and watch the clock run, the section change and the countdown reach 0:00.
2. **VIEW ONLY**: the buttons are greyed out on the phone. Switch **Phones may** to **CONTROL**: they light within a second, without pairing again.
3. **The held buttons**: a quick tap on STOP, BLACKOUT or PANIC does nothing; held, it fires, and the LOG has the line with the phone's name.
4. **A song from the set list** (two taps), **a section** and **a cue** (one tap): the show screen does not move — no panel opens, the LOG stays where it is.
5. **A BACKUP pair**: a phone paired to the STANDBY shows the STANDBY banner and its presses are refused; the LIVE computer's remote runs them. After a takeover, the new LIVE computer's remote is the one to use.
6. **A phone on venue Wi-Fi or mobile data** (another network): the page does not answer — that is the network rule working.
7. **PHONE ALERTS through the venue's internet**: 🔔 SEND TEST from the show computer on the venue's network, and the push arrives on the phone. A closed show network has no way to ntfy.sh: then alerts need a computer with internet, or your own ntfy server on the show network.
8. **The firewall on a Public show network**: with StruKture not allowed on public networks, phones get no answer — allow it, or make the network Private.
9. **✕ FORGET PHONES** after the show: every phone asks for the PIN again, and the old PIN no longer pairs.

### WEB REMOTE troubleshooting

- **The phone says "No answer"** — the phone is on another network (venue Wi-Fi, mobile data), or the remote is off. Check **Status**, and that the phone's Wi-Fi is the show network.
- **"This phone is not on the show network the remote listens on"** — its address is outside the chosen adapter's subnet: pick the right **Network**, or switch on **Allow routed phones**.
- **Status: NOT LISTENING · port 47440 is already in use** — another StruKture or another program has the port: choose another **Port** (the ports other parts of StruKture use are refused) and open the new address on the phone.
- **Wrong PIN, locked** — wait the minute, or press **↻ NEW PIN** after twenty wrong tries. Phones already paired from the same address keep working meanwhile.
- **"StruKture did not answer in time"** — the show computer was busy for 8 seconds (switching to a song that was never analysed can take that long). The press was dropped and will not run late; press again once the song is in.
- **"StruKture's window is not ready"** — the show computer's window is starting or showing an error; the press did not run.
- **A page loads half, or not at all, on a busy network** — weak Wi-Fi: the page is sent whole however slowly, so wait or move closer to the access point. Up to 8 connections per address are served at once (a browser opens 6 for a page; several phones behind one router share them).
- **The phone's clock is a little behind the show computer** — it runs on between updates, twice a second, and can trail by about a quarter of a second. Go by the show computer for anything frame-exact.
- **The buttons are greyed out** — the phone is VIEW ONLY (**Phones may: CONTROL**), the computer is STANDBY, or the phone lost the connection.
- **No alert arrives** — **🔔 SEND TEST** and read the LOG: a 401 or 403 is the access token; no answer means this computer has no way to the internet. Check the phone subscribed to the same topic and server.

## Guided workflows

### Guided workflow index

| Workflow | Walkthrough |
|---|---|
| Notes and envelopes | [Signal Notes](#signal-notes-walkthrough), [Curve Lab](#curve-lab-walkthrough) |
| Show cues | [Cue Sheet](#cue-sheet-walkthrough) |
| Parameter animation | [First keyframe fade](#make-a-four-beat-fade), [Generator](#your-first-pulsing-lane), [Moods](#make-a-calm-mood) |
| Reuse across songs | [Factory moves](#place-a-built-in-move), [saved phrases](#save-a-phrase-of-your-own), [snapshots](#make-a-restore-point-before-experimenting), [templates](#reuse-a-lane-and-routing-setup-across-the-set) |
| Live control connections | [OSC to TouchDesigner](#first-route--song-energy-to-touchdesigner), [MIDI CC](#first-midi-cc-route), [Art-Net DMX](#first-dimmer-route) |
| External playback | [Transport follower](#first-transport-follower), [LightAct export](#lightact-export-walkthrough) |
| Show and DJ clocks | [Timecode](#timecode-walkthrough), [DECK SYNC](#follow-the-dj-with-deck-sync), [SET TRACKER](#give-set-tracker-a-show-clock) |
| Live input | [REALTIME and LIVE ANALYSIS](#live-audio-walkthrough), [AudioSlice](#audioslice-walkthrough), [SHOTZ plugin](#shotz-plugin--camera-cuts-drive-your-looks-0520) |
| Performance and monitoring | [PERFORM](#performance-walkthrough), [NDI](#connect-your-first-source), [connection troubleshooting](#connection-troubleshooting) |
| Arena arrangement | [Resolume browser and timeline](#resolume-arena-browser-and-timeline) |
| Lighting and pyro timing in REAPER | [REAPER round trip](#reaper-round-trip--markers-and-regions-in-and-out) |

Use one song and one receiver for a first trial. Finish the model setup first when the workflow needs separated stems or lyrics. The workflows below turn the controls in the reference chapters into complete preparation and rehearsal steps.

### Signal Notes walkthrough

A Signal Note is a timed control gesture. Its curve rises and falls while the note is active, and its velocity sets the strength. Use it for a drum hit, a lighting accent, a vocal phrase or a section-long movement. It does not produce a synthesizer sound on its own.

1. Load a song, check its grid, and choose **STUDIO**. Put **SIGNAL NOTES** beside **CURVE LAB** so you can see the note and its shape together.
2. Choose an existing lane or add one with **+ LANE**. Name it for its purpose, such as **Lighting hits**. Lanes are shared across the project; the notes on them belong to each song.
3. Turn the magnet on and choose a beat division. Use **4 BEATS** to work near the playhead, or FIT to see the full song.
4. Double-click empty space on the lane to add a note. Drag its body to place it on the beat you want, then drag its edge to set the duration. Notes on the same lane cannot overlap.
5. Select it and adjust **VEL**. Begin with a moderate value while checking the receiver's effect.
6. In **CURVE LAB**, choose **NOTE** to edit this note. Pick a quick pulse for a hit or a slower rise/fall for a phrase. For a custom shape, double-click to add a point, drag the points, and right-click a segment to choose its interpolation.
7. Loop the passage with I / O / L and listen while watching the envelope. Double-click the note for its info card when you need to inspect its details.
8. Open **ROUTING**, add a route from **NOTE·Lighting hits**, choose the receiver and address, and verify the output while the note plays. Note data alone does not create a working receiver connection.
9. Copy the selected note with **COPY NOTES**, seek to another beat and use **PASTE NOTES**. Inspect the pasted result; a paste that overlaps notes or leaves the song is refused.
10. To reuse just the feel on another note, use **COPY SHAPE / PASTE SHAPE**. That copies its curve and velocity while keeping the destination's timing and lane.

Hold Alt during a drag to bypass the magnet for that edit. Shift-drag selects a group, Ctrl-click adds a note to the selection, and Delete removes the selected notes. Ctrl+Z reverses an edit.

### Curve Lab walkthrough

CURVE LAB shapes either a selected note or the behavior of an analysis lane. Choose the source first so you are changing the intended thing.

1. Select an analysis lane in TIMELINE or in CURVE LAB's source list.
2. Choose a **BEHAVIOR** such as Envelope Follow for its changing level, Beat Pulse for a recurring musical pulse, or Section Ramp for movement across each section.
3. Choose an ease, recipe or custom curve. Watch the displayed shape and audition the relevant passage.
4. Use **BLEND LAYER** when you want this analysis behavior combined with another lane by ADD, MULT or MAX.
5. To make the result editable as keyframes, select a destination keyframe track in GENERATOR, use **BEHAVIOR**, choose the source and range, inspect its detail/preview, and generate.
6. Use **SAVE** to retain a useful shape preset. A **★** is kept on this computer; a **☆** can be a preset supplied by the project. Keep a supplied preset on this computer when you want it available in other shows.

When **NOTE** is selected, BEHAVIOR and BLEND LAYER are disabled because the note has its own envelope. Edit its points or choose a shape instead. You can drag CURVE LAB tiles onto KEYFRAMES, GENERATOR or a route's RESPONSE editor where supported; inspect the destination's preview before committing the shape.

### Cue Sheet walkthrough

CUE SHEET holds named moments for the song. Department labels help the video, lighting, audio, stage, laser and pyro operators read their own part of the running order. A cue label by itself does not fire external equipment; configured transport cue triggers and routes are separate connections.

1. Play the song and press **M** at a musical change, or use the panel's **+ MARK** button. The mark uses the time heard at the speakers during playback, accounting for output latency.
2. Open the cue card and name the moment clearly, such as **Chorus 1 — full stage**.
3. Choose the department, review the time, and add notes explaining the action. Enter a precise time when the heard mark needs adjustment.
4. Seek to the cue from CUE SHEET and play through it. Cue flags also appear on the timeline/waveform.
5. Add the remaining cues by hand, or press **GENERATE** to seed cues from sections and energy. Generated cues are suggestions: VIDEO at the start, LIGHTING at sections, a PYRO cue at the peak section and an AUDIO outro fade. Review and rename them for the real show.
6. Working with a DJ? **ADOPT CUES** brings their rekordbox hot cues and memory points in, named and coloured, from the deck that has the track loaded or from the rekordbox XML. Adopt again whenever the DJ changes them — your nudges, names, departments and notes stay.
7. Working with a lighting or pyro programmer in REAPER? **FROM REAPER** brings their markers in as cues and their regions as sections; **TO REAPER** writes yours out as a REAPER project, a marker CSV and a .mid.
8. Filter by department or search names/notes to review one operator's work. The displayed numbers remain the show's cue numbers.
9. Export **CSV** or **CSV FILTERED** for the complete or filtered cue list. Verify the song's TC offset and frame rate before sending a timecode cue list to another operator.

GENERATE replaces its own generated cues and keeps cues you placed. Deleting a cue can be undone. A selected lyric phrase can create a cue at its first word with **LYRICS › → CUE**.

### LightAct export walkthrough

Use live OSC when StruKture should drive controls while it plays. Use **LIGHTACT BRIDGE** when the authored curves should be written into a LightAct project and played there. The export writes a new project copy and a backup of the source.

1. Save the target project in LightAct. StruKture reads the saved `.la`; unsaved controls or renamed timelines are not available yet.
2. Open **LIGHTACT BRIDGE**, either from **+ PANEL › CONNECTIONS & OUTPUT** or **KEYFRAMES › EXPORT TO LIGHTACT…**.
3. Select the saved project. Choose the destination Group/Timeline for each song. Matching names can help, but review ambiguous or missing matches. A song with no timeline yet: **CREATE TIMELINES…** makes one per song, its sections as LightAct sections and its TC offset as their Start TC (see [Create timelines from the set list](#create-timelines-from-the-set-list)) — open that new project in LightAct, add the audio (and, without a Template, the layers), save, and read it here.
4. For each required lane, pick the actual control it should drive. Use the control search to inspect its layer, group, saved value and binding evidence. **CREATE LANES** [0.59.2] makes lanes already bound to the params you tick — with the keys LightAct plays on them, when you keyed them there — when starting new programming.
5. Review float controls and any CHOICE mappings. A control takes one lane; a lane can drive several controls. Resolve missing/unsupported controls and blocking rows, and deliberately exclude lanes that should not be exported.
6. Refresh after a LightAct save. If LightAct regenerated controls by reloading a block, inspect the repaired bindings and any lanes left unbound.
7. Use **PREVIEW EXPORT** on a complex lane when you need to inspect its generated key count and approximation. High-detail strobes or layered behavior can cost many keys.
8. Export **THIS SONG ONLY** for a trial, or **EXPORT ALL** for the selected ready songs. Read the result/report for the destination timelines, controls, key counts and skipped lanes.
9. Use **OPEN COPY IN LIGHTACT**, then play and save that copy there. Verify the actual visual result and timing. A file that was written successfully still needs a playback check.
10. If the receiver chases timecode, enable **Settings › TRANSPORT › TC CHASE** for it so transport messages do not override chase. If it follows OSC transport instead, verify its per-song addresses match the saved LightAct project.

The detailed binding, choice, range, build compatibility, export-size and validation behavior is in the [LIGHTACT BRIDGE reference](#lightact-bridge-reference). Use supported LightAct builds listed there; editing a show in a different build needs a compatibility check.

### KEYFRAMES — program your first parameter

KEYFRAMES draws continuous values across a song. A lane can drive opacity, brightness, motion amount or another numerical parameter. Values are normally normalized from **0 to 1**; routing or a bound parameter maps them to the destination's range.

#### Make a four-beat fade

1. Load and analyse the song, then select the **KEYFRAMES** workspace.
2. Choose **+ TRACK** in KEYFRAMES and name it, for example **Video opacity**. Naming helps reuse and makes the routing source clear.
3. Expand its row with **⤢** and choose **4 BEATS** to see a small musical passage. Select **TIME › BEATS** initially, or SECONDS if that feels clearer.
4. Turn **SNAP** on and choose a one-beat grid in its ▾ menu. Double-click on the lane to make a starting key and another key four beats later.
5. Select each key and use the inspector's time and VALUE fields to make the first value **0** and the last **1**. Enter applies; Escape restores the field.
6. Select the starting key and press **1** for Linear, or **2** for Smooth. Interpolation belongs to the segment after a key.
7. Seek just before the first key and play. The curve and lane meter should rise from 0 to 1 over that span. Press Space to pause; Ctrl+Z undoes an authored edit.
8. To send it, open **ROUTING**, choose the **KEY·Video opacity** source, assign the receiving application's destination and address, and enable the route. A lane's OSC-address field supplies its address when routed; it is not an output on its own. Use routing monitoring to confirm the moving value and then check the receiver.

**F** inserts one key at the playhead using the lane's value there. It is convenient for preserving a curve before changing the later portion. The exact curve-splitting command is the segment's right-click **insert a key on the curve**. From another panel, F acts only on a lane you selected in KEYFRAMES yourself.

#### Everyday editing

| Task | Control |
|---|---|
| Add a key at a chosen beat/value | Double-click empty lane space. |
| Move a key | Drag it; Shift constrains an axis, Alt bypasses snap during a drag. |
| Delete a key | Select and Delete; Alt-click also deletes on release. |
| Select a run | Shift-drag a marquee; Ctrl-click can build a separate selection. |
| Select the lane's keys | Ctrl+A; Ctrl+Shift+A includes all visible lanes. |
| Copy/cut/paste | Ctrl+C / Ctrl+X / Ctrl+V; normal paste starts at the playhead. |
| Nudge time/value | Arrow keys; Shift increases the movement; Alt uses fine time steps. |
| Draw a curve | **✎ DRAW** or D, then drag; D/Escape returns to normal editing. |
| Set interpolation | 1–5: Linear, Smooth, Stepped, Ease In, Ease Out. |
| Frame the important span | Z frames the range/selection, then loop/section/song as available. |
| Show the whole song | FIT; use 4 BEATS for a close view. |
| View the next/previous section | Page Down / Page Up; during playback they move the view without seeking. |
| Undo/redo | Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y. |

The wheel zooms the lanes until overflowing rows make it scroll vertically; Ctrl-wheel always zooms then. Shift-wheel pans time, and middle-drag pans/scrolls the view. **FOLLOW** keeps the playhead visible and suspends while you edit or move away to inspect something.

#### Work in sections and reuse a phrase

1. Check the song sections and grid first.
2. Double-click a section in KEYFRAMES' band to make it a **range**. Shift-double-click another section to grow it, or Shift-drag over the band/music strip to paint a span.
3. Right-click the range for COPY, CUT, PASTE ONCE, PASTE — REPEAT TO FILL, CLEAR (LINE/HOLD), MOVE TO/COPY TO another section, or **Open in GENERATOR**.
4. Copy the range, make another section the destination range, and paste. This operates across the visible lanes, with LINKed parameter components kept together.
5. Press Z to inspect the result and play through both boundaries. Escape releases the range.

A range and selected keys are different editing modes: clicking a key releases the range. With a range active, Delete clears that span and Ctrl+V pastes into it. With normal keys selected, those commands act on the key selection. Consult the KEYFRAMES reference in section 7 for REPEAT, LOOP, FREEZE, STUTTER, CHASE and FIT previews.

#### Shape a segment beyond the five interpolation buttons

On an expanded lane, use the segment's bend handle or the inspector's **BEND** to curve the transition. Open **PAD** for **EASE PAD** when you want to control its start and end slopes independently. Drag a selected key's tangent handle to shape the neighboring segment; Alt lets that handle move independently. **SPLINE** smooths a selected run through its existing positions, preserving monotone motion between peaks and valleys.

Use **Ctrl+Z** during a canvas drag to cancel that gesture. Release a held EASE PAD/BEND slider before invoking other edit shortcuts. Older app versions play newer bend/custom-ease modes as straight lines, so use an appropriate current version on the computer that performs or exports the show.

#### Prepare a changed edit of the same recording

1. Add both the old and revised audio to this set. Open the revised song.
2. Choose **TRANSFER WORK…** in KEYFRAMES and select the old song under FROM. Only other songs in this set with keys appear.
3. Wait for audio alignment. Review **HOW THEY LINE UP**, including the sampled windows and any disagreement warning. If one offset does not explain the recut, do not assume the result is correct throughout.
4. Choose the lanes to take and whether to take the old **tempo map** and **cues**. The preview explains same-name replacement, keys before the new start and keys past the new end.
5. Review or manually correct the offset, then **TRANSFER**. Check the beginning, several transitions and the end by ear and by curve position. The whole transfer is one undo step.

This workflow shifts timing for the same recording with an offset. A recut with rearranged passages may not have one consistent offset; the measurement warns when its windows disagree.

### GENERATOR — make a beat-synced pattern without drawing every key

GENERATOR previews a pattern, then writes ordinary editable keys to a KEYFRAMES lane. Choosing a recipe or changing its settings changes the preview; **APPLY** makes the edit.

#### Your first pulsing lane

1. Load an analysed song and select the **KEYFRAMES** workspace. In GENERATOR, choose **+ LANE**, then rename the new lane **Pulse** in KEYFRAMES. Confirm GENERATOR's **TARGET** names that lane.
2. Set a short transport loop with **I** and **O**, then choose **RANGE › LOOP**. Review the displayed beat range. If you have not set loop points, LOOP uses the whole song; set them before applying.
3. In the gallery, search **PULSE** and select the PULSE wave. A disabled recipe says which input it lacks — lyrics, cues, bands or another analysis source. SINE is another simple starting wave.
4. Set **CYCLE** to 1 beat for one pulse per beat, or 4 for one per bar. Set **MIN** to 0, **MAX** to a suitable peak such as 0.8, and **WIDTH** for the fraction of each cycle that remains high. PHASE shifts where the cycle starts.
5. Leave **MODIFIERS** off for this first pass and choose **REPLACE** in the footer. Inspect the preview and its key count; the preview includes the chosen blend with existing lane data.
6. Choose **APPLY TO PULSE**. Inspect the resulting keys in KEYFRAMES and play the loop. Route KEY·Pulse when you want the receiving app to use the output.
7. Undo with Ctrl+Z if necessary. To try a different wave, choose **change** beside the selected recipe and select another. APPLY again commits the new preview.

#### Choose a range deliberately

| Range | How to set it |
|---|---|
| SONG | The entire song. |
| LOOP | I/O transport loop; without points it falls back to the song. |
| SECTION | The section at the playhead; it follows the active section during playback. |
| RANGE | Double-click/paint a range in KEYFRAMES first. |
| SELECTION | Select at least two keys for their span; otherwise the current KEYFRAMES range or song is used. |
| VIEW | Zoom/pan KEYFRAMES to the area you want to fill. |
| CUSTOM | Type FROM and TO in beats. |

Pause and check the range label before APPLY, especially with SECTION while a song plays. SNAP places SECTION/LOOP on their musical bar boundaries. Generated keys outside the selected range are not used; REPLACE preserves the lane's existing behavior outside it.

#### Blend and refine

**REPLACE** substitutes the curve within the range. **ADD** adds the new curve and caps values at 1. **MULT** multiplies by it: 1 preserves the existing amount, 0 removes it. **MAX** and **MIN** keep the larger/smaller value at each point. These affect the selected lane; they do not mix song audio.

After the basic pattern works, use MODIFIERS for shift, reverse, swing, humanize, invert, depth fade, quantize, clamp, smooth and thin. They run in that order and retain settings per generator. Reproducible random patterns use **SEED**. Right-click a gallery tile to save a favourite; RECENT and FAVOURITES make repeat choices easier. A CURVE LAB shape dropped on GENERATOR becomes the CURVE wave.

For a complete song's overall intensity, try **SONG › SECTION LEVELS**, choose ENERGY, ALTERNATE or MY LIST, and adjust **CROSSFADE**. Its crossfade is the number of beats used to move between section values; zero makes cuts. For motion through each section, use SECTION RAMPS. Recipes based on cues or lyric timing need those sources prepared first.

If the preview is empty or APPLY is disabled, verify TARGET, the range and the recipe's required inputs. Very dense patterns can produce many keys; a longer cycle, shorter range or THIN reduces their cost. LightAct-bound lanes also show an export-cost estimate; the actual export preview makes the exact check.

### MOODS — perform a softer or stronger version of your curves

A mood changes the evaluated keyframe output through gain, offset and inversion while leaving the authored keys intact. Its fader blends from the original output at 0% toward the mood's full shaping at 100%. Moods belong to the project, and named lanes can match across its songs.

#### Make a CALM mood

1. Create and name at least one KEYFRAMES lane with a changing curve. Open **MOODS** beside KEYFRAMES or use the factory KEYFRAMES workspace.
2. Choose **+ MOOD** and rename it **CALM**. A new mood starts at 0% with neutral shaping.
3. Open **▾ SHAPE**. For **Pulse** or another intensity lane, set **GAIN** to 0.5 and leave OFFSET at 0. This will halve its motion at a full fader.
4. Use **SKIP** on lanes that CALM should leave alone. **SHAPE** puts a skipped lane back with neutral settings.
5. Play the song and raise CALM's **FADER** from 0% to 100%. Check the lane/output preview and receiving app; the underlying keys retain their original points.
6. Choose **ALL OFF** to return every mood to 0% without deleting its shaping. Before an export or a rehearsal baseline, check which moods still have a nonzero percentage.

GAIN ranges from 0 to 2; OFFSET from −1 to +1. INVERT applies `1 − value` before gain/offset. Moods apply from top to bottom; the ▴/▾ controls change their order, and later moods reshape what the earlier ones leave. This lets one mood remain partly active while another is blended over it.

#### Put the fader on a controller and reuse the look

1. Connect your MIDI input in Settings.
2. Right-click the mood's FADER area, then move the desired controller. MIDI LEARN shows the target and waits for a message. Shift-right-click removes its binding.
3. In SHAPE choose **SAVE AS PRESET** to keep the shaping on this device. Give your keyframe tracks meaningful names first: only named tracks are stored and later matched by name.
4. On another project/song, pick that device preset in MOODS and choose **LOAD**. It adds a new mood at 0%; same-name tracks receive its shaping and other tracks remain neutral.

Removing a mood with ✕ acts immediately and has no undo; save a useful preset first. **FORGET** deletes a device preset and also has no undo, while moods already loaded from it retain their data. ALL OFF is the reversible way to stop hearing/seeing the mood's effect without removing its definition.

### MOVE LIBRARY — start with a preset, then keep your own work

MOVE LIBRARY has three uses: **MOVES** are reusable keyframe phrases, **SNAPSHOTS** are song restore points, and **TEMPLATES** reuse lane/routing setups. It is separate from **SET LIST › FROM LIBRARY**, which adds audio songs.

#### Place a built-in move

1. Load a song and add/name at least one KEYFRAMES lane. Select the destination lane and seek to where the phrase should begin.
2. Open **+ PANEL › SHOW PROGRAMMING › MOVE LIBRARY**. Leave MOVES selected and choose **BUILT-IN PRESETS**.
3. Filter the category or search. Select a tile and read its description and beat length. The collection includes fades, envelopes, pulses, rhythms, builds, drops, motion and multi-lane looks, and manimgx’s eases, timing curves and animations [0.58.0] — search one by its manimgx name (`easeOutBounce`, `there_and_back`, `FadeIn`).
4. Under **DESTINATION LANES**, choose the existing lane for each part. Single-lane built-ins start with the selected KEYFRAMES lane; multi-lane moves can use unique lane names or your explicit choices. The action does not create missing lanes.
5. Choose **PLAYHEAD**, **SECTION**, or **EVERY FAMILY** for placement. For a section/family, choose **ONCE / REPEAT** and **SAME PLACE / END** alignment.
6. Choose **PREVIEW**. Review the cyan ghost, affected lanes, placement count, unmatched-lane messages and export-cost estimate. Preview changes nothing.
7. Choose **PLACE MOVE** to commit ordinary editable keys in one undo step. Play through the result, including its boundaries. **CANCEL** dismisses a preview without writing it.

When an estimated LightAct cost exceeds the limit, review the preview and its acknowledgement before applying. The actual export still validates exact native-key cost. An ambiguous same-name lane is skipped and reported rather than selected arbitrarily.

#### Save a phrase of your own

1. In KEYFRAMES select the keys you want, make a range, or select a parameter group.
2. In MOVES change the collection from BUILT-IN to **PROJECT** or **THIS COMPUTER**. PROJECT travels with the show/package; THIS COMPUTER stays reusable across shows on this device.
3. Enter a saved-work name and choose **RANGE**, **SELECTED KEYS** or **PARAMETER** as the capture source. For PARAMETER select the group.
4. Choose **SAVE MOVE**. Select the saved tile, choose its destination/lanes and PREVIEW before placing it elsewhere.
5. Use **COPY TO THIS COMPUTER / PROJECT** to keep it in the other collection. **EXPORT LIBRARY / IMPORT LIBRARY** carries moves/templates as JSON without audio.

Built-in moves can be copied with **KEEP IN PROJECT** or **KEEP ON THIS COMPUTER**. You can also drag a move tile onto an expanded KEYFRAMES lane; releasing opens a preview and **PLACE MOVE** commits it. Renaming/deleting the saved source later leaves already placed keys unchanged.

#### Make a restore point before experimenting

1. Select a lane/parameter and open **SNAPSHOTS**.
2. Enter a name, choose **LANE**, **PARAMETER** or **ALL SONG LANES**, and **TAKE SNAPSHOT**.
3. Make your experimental edits.
4. Select the snapshot and choose **COMPARE**. Review what would be changed, added, removed or skipped, including the ghost.
5. Choose **RESTORE** to apply it in one undo step, or CANCEL to leave the song as it is.

Each song keeps its latest 20 snapshots; the 21st drops and reports the oldest. A whole-song snapshot restores the captured layout, including additions/removals shown in COMPARE. A lane snapshot cannot recreate a missing/regrouped vector component independently; use a PARAMETER snapshot for that complete group. Edits or song switches invalidate an old preview, so compare again before restoring.

#### Reuse a lane and routing setup across the set

1. Prepare the source song's named lanes, parameter groups and SONG routes.
2. In **TEMPLATES** select PROJECT or THIS COMPUTER, enter a name and choose **SAVE TEMPLATE**. Keep **WITH KEYS** off for a setup-only template, or select it when the original authored keys should travel too.
3. Select the saved template and choose **CURRENT SONG**, a named destination or **ENTIRE SET**.
4. Review WITH KEYS and **OVERWRITE KEYED LANES**. Existing keys stay protected unless both are selected; a parameter is protected as a whole when any component has keys.
5. Choose PREVIEW, read the affected-song count and skipped/unresolved bindings, then **APPLY TEMPLATE**.

Templates remap SONG routes, leave ALL routes as they are, and carry semantic LightAct binding information. Unresolved bindings remain visibly pending/unbound until reviewed. Optional keys keep their original beat positions, so check any preview warnings about keys beyond a shorter destination song. The complete apply is one undo step, including an entire set. Reapplying does not duplicate equivalent lanes/routes/bindings.


### Performance walkthrough

#### Read PERFORM

PERFORM shows the active song, song clock, SMPTE clock, the current section under **NOW**, its progress, **NEXT**, bars until the next section, a four-beat indicator, an eight-bar phrase count, and the last detected event. **CUE QUEUE** is the song's section list, not the CUE SHEET's departmental cue list.

1. Select the **PERFORM** workspace after preparing a song.
2. Play and verify that NOW changes as the playhead enters each section.
3. Click a CUE QUEUE section to jump to its start. Playing continues from the jump; paused, only the playhead moves. Use this for deliberate rehearsal jumps.
4. Choose **BLACKOUT** to hold OSC/MIDI route output values at zero while the song keeps its position/transport. Click again to release. This is the latched hold control.
5. Choose **PANIC** to pause the transport, zero routes and send MIDI all-notes-off. Check the receiver and clock before resuming. If an external clock is following, manual pause holds chase until Play or the source clock stops/restarts.

BLACKOUT acts on the control outputs; it is not a command to mute the song's audio or a guarantee about independently running equipment. For the Resolume timeline, BLACKOUT does not send visual black to Arena. Use LIVE OFF or PANIC to stop StruKture’s native Arena control.

#### Run the show from a phone

1. In **Settings › WEB REMOTE**, pick the show network and switch **Web remote** on. Leave **Phones may** on **VIEW ONLY** for now.
2. On the phone, join the show Wi-Fi and open the address under **Open on the phone**. Press **👁 SHOW PIN** on the show computer and type it on the phone, with a name the LOG will show (*Stage iPad*).
3. Play the song: the phone's clock runs, NOW and the countdown to the next section follow the playhead, and the SHOW CHECK and BACKUP chips match the top bar.
4. For a stage manager or a second operator who needs the buttons, set **Phones may** to **CONTROL**. PLAY and PAUSE are a tap; STOP, BLACKOUT and PANIC are held; a section or a cue is a tap to jump; a song is two taps.
5. Read the LOG: every press is a line ending *— WEB REMOTE · Stage iPad*. Nothing moved on the show screen.
6. For pushes when something needs you, set up [PHONE ALERTS](#phone-alerts) and press **🔔 SEND TEST**.
7. After the show, **✕ FORGET PHONES**.

#### Call the cues to the crew

1. Give the song its cues in CUE SHEET, each with its department (LIGHTING, VIDEO, PYRO …).
2. Open **CUE CALLER** (the panel list › LIVE & PERFORMANCE) where the crew can see it — a second screen in the booth works well.
3. Pick the lead: **STANDBY 4 BARS** gives a lighting or pyro operator four bars of warning. It is saved with the show.
4. Play: each cue goes to **STANDBY** at the lead and counts down in bars and beats, then says **GO** in its department's colour on the cue. Each GO is a LOG line.
5. A cue that should not go tonight: **SKIP** it (this song only; UNSKIP brings it back).
6. On an operator's own computer, light only their department's chip, so it calls only their cues.

#### Give SET TRACKER a show clock

SET TRACKER compares each song's timecode range with incoming timecode. It is most useful once every song has a real **TC offset**.

1. In SET LIST, choose a song's **⋯ › Set TC offset**. Enter the show-clock time at its first audio sample as **HH:MM:SS:FF**, then Enter or click away.
2. For a file with music on one side and LTC on the other, choose its music channel and use **Read timecode (LTC)** to infer that offset from the timecode channel.
3. Repeat for the set, matching the house frame rate and each song's actual start. `00:00:00:00` is treated as **NO TC** for automatic matching.
4. Configure the incoming source in TIMECODE/Settings and enable FOLLOW. Wait for the engine to lock.
5. In SET TRACKER, verify **INCOMING TIMECODE · ENG …**, the current song's elapsed/remaining time, NEXT countdown and the status of the rows.

| Row status | Meaning |
|---|---|
| PLAYING | The incoming show clock is in this song's range, or the active manual transport is running. |
| ACTIVE | This is the selected song while the manual transport is paused. |
| NEXT | The nearest upcoming song by its TC start; countdown appears when the incoming clock is available. |
| QUEUED | An upcoming song with an offset. |
| DONE | The incoming clock has passed its range. |
| NO TC | No nonzero offset has been supplied. |
| NO AUDIO | The audio file is missing, the song library has no copy of it, and it needs relinking. |

A song's range ends at its duration or at the next greater song offset, whichever is earlier. NEXT therefore follows timecode starts, not just which row is immediately below the current song. Click a tracker row to make it active manually; the running FOLLOW source can subsequently select the song its clock identifies. **TIMECODE STOPPED** retains the last incoming clock reading; **NO INCOMING TIMECODE** means there is no followed locked/stopped source for that readout.

#### A practical rehearsal pass

1. Load each song once and confirm its audio path before show day.
2. Verify tempo/sections and any imported lyrics, stems and authored curves.
3. Test one route at a time and observe the receiving application.
4. Run the expected external clock or DJ source and confirm the correct song selection, phase and section transitions.
5. Rehearse Play/Pause, deliberate section jumps, BLACKOUT and PANIC, watching what the receiver actually does.
6. Save and export a package if another StruKture computer will run the show.

### Export options at a glance

| You need | Use | Result |
|---|---|---|
| The saved show on this machine | Ctrl+S / File › Save | `.struk` project referring to local audio and library work. |
| The complete show for another StruKture machine | File › Export Package… | `.strukpkg` with audio, essential work, and optional analysis/stems. |
| Detected bass/drum notes and tempo data | SET LIST › song ⋯ › Extract MIDI | `.mid` under the song's Midi folder, or a save dialog when no fingerprint is available. |
| A departmental or complete cue list | CUE SHEET › CSV / CSV FILTERED | CSV of the displayed cues, preserving show cue numbers. |
| Authored parameter animation in LightAct | KEYFRAMES › EXPORT TO LIGHTACT… / LIGHTACT BRIDGE | Bind and validate the show, then write the exported project copy using the LightAct workflow. |
| Live control of Arena clips and parameters [0.33.0] | RESOLUME TIMELINE › LIVE ON | Native scheduling to the connected Arena composition; Arena renders the visuals. |
| Lanes as a Level Sequence in Unreal Engine [0.41.0] | UNREAL BRIDGE › BAKE | Unreal writes the lanes it binds as keys (the moods that are up included), checks every frame and reports back to the panel. |
| Lanes as keyframes in Blender [0.72.0] | BLENDER BRIDGE › BAKE | A few editable keys on each linked value, checked at every frame, with the song in the sequencer and the timeline set to it. Ctrl+Z in Blender takes it back. |

### Connect a visual application and send your first OSC route

OSC sends a value to a named address on another application. In StruKture, **ROUTING** chooses the value, **Settings › OSC & NETWORK** chooses the receiving machine and port, and the receiving application decides what that address controls. A route can send an analyzed musical feature, a Signal Note envelope, a keyframe curve, a frequency band, a live input lane, a lyric pulse or a beat/bar phase.

You need the StruKture desktop app, a receiver with OSC input enabled, and matching UDP ports. If both applications run on this computer, the destination host is `127.0.0.1`. If they run on different computers, use the receiver's IP address on the show network. The example IP addresses in a new project's destination list describe an example rig; replace them with the actual addresses in your rig.

#### First route — song energy to TouchDesigner

1. Load a song, let its analysis finish, and make that song active. Its energy curve is available as **AN·ENERGY**.
2. In TouchDesigner, add an **OSC In CHOP** and set its network port to `9000`, or the port you want to use. For an existing patch, use the port that patch already listens on.
3. Open **Settings › OSC & NETWORK**. Find or add the **TouchDesigner** destination. Switch it on. Enter `127.0.0.1` for TouchDesigner on this computer, or the TouchDesigner computer's IP address. Set its port to the OSC In CHOP's port. Switch off destinations that are not part of this rig.
4. Open **ROUTING** from **+ PANEL › CONNECTIONS & OUTPUT**. Press **+ ROUTE**. Click the source name and choose **AN·ENERGY** in the searchable source list.
5. Set the target to **TouchDesigner**, choose **OSC**, and enter a simple address such as `/show/energy`. Keep **FLOAT** selected. The receiving patch must listen to this exact address, including its spelling and slashes.
6. Leave **SONG** on if this is this song's route. Click it to select **ALL** if the same route should run through the set list. A SONG route appears and sends only while its song is active.
7. Press play. The row should show a changing **IN → OUT** value and a moving meter. Under its address, confirm that the arrow points to the intended host and port. In **OSC COMMANDS**, choose **SOURCE › OUTGOING**: `/show/energy` should appear with a fresh age, a growing count and a float value. The OSC In CHOP should receive the same changing value.
8. Use that channel to drive opacity, scale, brightness, a blend or another parameter in the TouchDesigner patch. Start with a visible, moderate range so you can see the connection working.

This connection does not require downloading the stem or lyric models. The song's normal analysis provides AN· sources. If you want a route to respond to music outside StruKture, use an RT· source and start **REALTIME › CAPTURE**, as described below.

#### Choose the source that suits the job

| Source shown in ROUTING | Use it for | What it follows |
|---|---|---|
| **AN·ENERGY, LOW, BASS, MID, HIGH, BRIGHTNESS, DRUM ENERGY, VOCAL, KICK** | Quickly make a visual respond to a song | The active song's stored analysis; KICK is a short pulse for each detected kick |
| **RT·energy, low, mid, high, bass, vocal, brightness, density, onset, drumsLikelihood, activity** | Audio-reactive control from the machine's audio or an interface | Native capture when it runs; otherwise the active song's analysis while playing |
| **NOTE·<lane>** | Authored pulses, gestures and section changes | The active Signal Notes in that lane, including their envelopes and velocity |
| **KEY·<track>** | Precise parameter automation | The track's keyframes and current MOODS shaping |
| **BAND·<band>** | Respond to a particular frequency range | That band's song analysis, or the live spectrum while LIVE ANALYSIS runs |
| **LYRIC·WORD** | A pulse on sung words | Word timing from the active song's saved lyrics; appears after lyrics exist |
| **PHASE·BEAT / PHASE·BAR** | A repeating beat or four-beat bar phase | A ramp from 0 to 1 on the active song's BPM / BEAT GRID; bar phase starts on a downbeat |
| **ON·BEAT, ON·BAR, ON·PHRASE, ON·SECTION** [0.42.0] | Fire on the beat — a cue, a strobe, a MIDI note | The active song's BPM / BEAT GRID (the detected beats without one), counted song-wide; they open a [GATE](#beat-gates-0420) with a value of 1 |
| **DECK·LOW, MID, HIGH, LEVEL, HIT, BEAT, BAR** (and **DECK 2·…**, **MIX·…**) [0.34.2] | React to whatever the DJ plays, with no audio input | The waveform DECK VIEWER shows for the followed deck (or that deck) at its playhead; 0 while it is paused or off air |
| **ESS·CENTROID, KEY, ONSET, MOMENTARY, CHROMA …** [0.35.0] | Pitch, key, brightness, loudness and onsets measured by Essentia | LISTEN's live analysis of the capture; with LISTEN off, the active song's ESSENTIA analysis at the playhead |
| **DECK·KEY, MOMENTARY, ONSET, BEAT PULSE, BPM, CENTROID …** (and **DECK 2·…**, **MIX·…**) [0.35.1, 0.35.5] | Key, loudness, beat and onsets of whatever the DJ plays | ESSENTIA's analysis of the deck's set-list song; for any other track, the player's key, grid, hits and waveform (PLAYER FALLBACK) |
| **AudioSlice plugin sources** | External per-stem hits, levels, pitch and timing | AudioSlice's incoming OSC while the plugin is on |

All route values are normalized to 0–1. A route with a source that exists but is silent can legitimately read 0. **MISSING** means the source lane, keyframe track or band was deleted or is absent for this song. That route sends nothing until you choose an existing source or undo the deletion.

When you change a source, an automatic OSC address normally follows the new source name. Choose **ADDRESS STAYS** in the source picker to keep an address that another application's patch already uses. **↺** beside the address returns it to the automatic naming scheme. Custom addresses you type remain custom when you change scope or source.

The destination line matters: an amber line can mean the target has no enabled destination of its name, so the route is using the first enabled destination. Set the route's target to the correct destination and make sure that destination is enabled. Do not assume that selecting an application's name alone creates or finds a working connection.

#### Set the amount and shape of a route with RESPONSE

**RESPONSE** adapts one live route without changing the source data. You can send one energy curve to several applications with different response ranges.

1. Press **RESPONSE** on the route. The editor shows an input-to-output graph.
2. Choose a **SHAPE**: a basic interpolation, an ease, a recipe, a saved curve, or a scalar shape dragged from **CURVE LAB**. A copied shape stays with this route; changing the original Curve Lab preset later does not change this response.
3. Set **DEAD ZONE** if quiet input should stay at zero. A dead zone of `0.2` maps inputs from 0 through 0.2 to zero and stretches 0.2–1 across the remaining range. An input of 0.6 then becomes 0.5 before shaping.
4. Set **MIN / MAX** for the final output range. For a restrained opacity movement, try MIN `0.1` and MAX `0.6`. Use **INVERT** when a stronger input should lower the output. MIN and MAX are normalized values between 0 and 1; DEAD ZONE can be as high as 0.99.
5. Press **APPLY** and play the song. Compare **IN → OUT** on the route. **CANCEL** or Escape discards the draft. **ENABLED** off bypasses the response while keeping its settings; **REMOVE** removes it. Applying is one undo step.

The order is dead zone, shape, invert, then MIN/MAX. OSC INT rounding, MIDI scaling and DMX conversion happen after the response. **BLACKOUT** and **PANIC** still force zero even when MIN is above zero or INVERT is on. A live route's response is separate from curves baked by **LIGHTACT BRIDGE**, and it does not reshape the optional default realtime broadcasts.

Keep **FLOAT** for a continuously varying OSC parameter. Even an exact 0 or 1 is sent as a float. Choose **INT** only when the receiver needs an integer switch: input below 0.5 sends 0, and 0.5 or above sends 1. A receiver that expects float parameters may ignore integer messages. **OSC COMMANDS › OUTGOING** shows the actual type beside each sent value.

#### Send rate and time information

**Settings › OSC & NETWORK › Send interval** controls the normal streaming interval: the default `66 ms` is about 15 updates a second. A destination's **RATE** can set its OSC route rate independently from 1 to 120 Hz; leaving it empty uses Send interval. Raise the rate only when the receiving patch needs it. A destination's RATE applies to OSC routes; MIDI, DMX and transport STREAM POSITION have their own normal send paths.

Switch a destination's **TIME** on when the receiving patch uses timing information. Each route send to it is then an OSC bundle beginning with `/strukture/time`: song second `t`, beat, bar, playing state, a tick counter and `heard`, the song second currently reaching the speakers. The difference between `t` and `heard` describes the audio output latency. The receiver must understand this bundle and its values to use them; TIME is not a timecode chase switch.

**ALL LEVEL** is useful when your receiver expects the same address depth for all routes. For example, `all` puts that level where a SONG route puts its song name. It changes automatic ALL addresses; typed addresses stay as you entered them.

### See what is being sent with OSC COMMANDS

Open **OSC COMMANDS** when making a connection, finding an address, or diagnosing a route. Its **SOURCE** list separates several useful views:

- **OUTGOING** shows messages StruKture attempted to send: their values and OSC types, destinations, counts and ages. Use it to copy a verified address into the receiver. Repeated addresses show the most recent packet. **↻ REFRESH** removes entries not heard for 10 seconds; **AUTO 10 s** keeps that cleanup running.
- **STRUKTURE** lists configured routes from all songs, transport commands, LightAct cue triggers and optional realtime broadcasts. An entry can be configured without being active now. **SENDING NOW**, category chips and the search filter narrow the list.
- The application views, such as **→ TouchDesigner**, **→ LightAct** or **→ Notch**, show what is aimed at that app. Their destination and transport host/port controls let you match the receiver in the same panel. **= TRANSPORT** copies the app's transport address to its route destination; **+ ADD DESTINATION** adds one when needed.
- **INCOMING** is a receiver and traffic viewer. Set **PORT** (default `9010`), press **LISTEN**, and point the other application's OSC sender at this computer and that port. Each line shows the sender, last value, count and age. **FROM** filters by sender IP; **CLEAR** clears the list. Seeing an incoming address does not automatically make it a song route or an application command.

Click an address or **COPY** to copy one address; **COPY ALL** copies the filtered list. In an OUTGOING row, `f` means a float, `i` an integer, `T / F` OSC boolean type tags, and `s` a string. The list is useful when a receiver sees packets but ignores their values.

#### Find receiver addresses instead of typing them from memory

For **Resolume Arena**, enable its **Preferences › Webserver**. In OSC COMMANDS choose **Resolume Arena webserver · its own addresses**, enter the Arena host and webserver port (normally `8080`), and press **READ ARENA**. StruKture lists the controls Arena publishes, including their OSC addresses, names, parameter ranges and values. **→ ROUTE** makes a route for the active song; choose its source in ROUTING. That discovery port is distinct from Arena's OSC input port, normally `7000`.

For **LightAct**, expose the desired controls in its **OSC IN** window and save the `.la` project. In OSC COMMANDS choose the LightAct project source and press **READ PROJECT**; **PROJECT…** chooses another file and **↻ REFRESH** reads a later save. **READY** means an unambiguous song and lane match exists; **LINK** creates that song's route and **LINK ALL** creates the READY routes together. **NO LANE**, **NO SONG** or **GLOBAL** require you to choose a source yourself with **→ ROUTE**. The saved project's own address spelling is used. Save LightAct again after changing its OSC IN controls, then refresh here.

#### Let another operator inspect the connection

**Settings › OSC & NETWORK › NETWORK VIEWER** serves a page on this computer. Switch it on and share the URL listed for the show-network adapter. An operator on the same network can see active route values and destinations, transport commands and realtime lanes, and copy addresses without opening your project. The usual viewer port is `47420`; use the actual URL displayed because a busy port can make it take another one.

**⌕ DETECT NETWORKS** lists wired, Wi-Fi and virtual adapters. Share the address on the network connecting your show computers. A VPN or virtual adapter address may not be reachable from the venue's LAN. An address beginning `169.254` indicates an adapter without its normal network configuration.

To inspect the actual packet traffic from another StruKture, start **OSC COMMANDS › INCOMING › LISTEN** on that computer. On the sending StruKture enable **Mirror every outgoing message** and enter the viewer computer's host and incoming port. It receives copies of routes, transport commands and realtime broadcasts while the original receivers continue to get their packets.

### MIDI — export musical notes, learn a controller, or send a CC route

These are three different workflows. **Extract MIDI** makes a `.mid` file from the song's analysis. **MIDI learn** lets a controller manipulate supported StruKture controls. A **ROUTING** row of kind MIDI CC streams its value as a continuous-controller message; one of kind **MIDI NOTE** [0.42.0] plays a note at each opening of its [GATE](#beat-gates-0420).

#### Export the analysis as a MIDI file

1. Analyze the song and open the **MIDI** panel.
2. Inspect the drum and bass roll. Click a drum hit or pitched bass note to see its details; click or drag elsewhere to scrub. The roll displays the detected notes; inspect the results against the music.
3. Set the **MAP** channel chips for **BASS, KICK, SNARE and HAT**. Defaults are bass CH 2, kick CH 10, snare CH 11 and hat CH 12. The maps save with the project.
4. In the song's **⋯** menu choose **Extract MIDI**. It writes a MIDI file into the song's **Midi** folder; a song without a library fingerprint uses a save dialog.
5. Use **Reveal folder** to find it and import the `.mid` into your DAW or other MIDI application. The export includes tempo-map events, pitched bass notes and kick/snare/hat hits. Choose the instruments and drum mappings in the receiving application.

This is a file-export workflow. The detected notes in the panel are not a general MIDI synthesizer or a promise that those note events will play live out of the selected MIDI port.

#### Learn a pad for Signal Notes or a fader for MOODS

1. Connect the controller and open **Settings › MIDI** or the MIDI panel. Select its input. The **Web MIDI** status should report a live input.
2. Right-click a supported control to start learn, then move its knob/fader or hit its pad. A learned binding appears as a label such as `CC74·1` or `N36·10`: controller/note number followed by MIDI channel.
3. Try the control again. A learned lane pad adds a Signal Note at the playhead while paused, or against the audible song position while playing; its position respects the note grid. A knob learned to a lane changes the selected note's velocity on that lane. A learned MOODS fader blends that mood.
4. Use Shift-right-click to unbind a control, or the lane's right-click menu to remove its binding. Escape cancels a pending learn.

Other learnable targets include note velocity, Curve Lab blend amount and Bezier controls, selected editor-point value/time, and the transport TEMPO control. MIDI bindings are saved on this computer. They do not travel as part of the show's project settings, so learn/check the controller again on another machine.

#### First MIDI CC route

1. Connect the intended MIDI receiving port or virtual MIDI cable. Choose its **Output device** in **Settings › MIDI**. Open the MIDI panel so Web MIDI initializes, and confirm the device is listed.
2. In ROUTING press **+ ROUTE**, select **AN·ENERGY** for a song-driven example or **RT·energy** for a live input, and change the route's kind to **MIDI CC**.
3. Set its address to `MIDI CC 74 · ch 1`, or the CC and channel your receiver expects. **↺** picks a free CC automatically. For MIDI, the OSC target name is not the physical output device; the selected MIDI output in Settings determines that device.
4. Set SONG or ALL scope as appropriate. Use RESPONSE for the desired range and shape.
5. Play the song or start live capture. A normalized output of 0 becomes CC value 0, 0.5 becomes about 64, and 1 becomes 127. Confirm that the receiver sees that CC on the chosen channel.

MIDI CC routes send CC messages, not note-on messages; for notes set the kind to **MIDI NOTE** — see [BEAT GATES](#beat-gates-0420) — and choose an Output device, because MIDI NOTE routes send nothing while it is None. **PANIC** sends zero to mapped CCs and all-notes-off on all 16 channels, and a note-off for every note a MIDI NOTE route is sounding. **MTC input/output** in Settings › TIMECODE is separate from these musical MIDI devices and channels.

StruKture sends no MIDI clock. The **Send MIDI clock** switch earlier versions showed in Settings › MIDI never sent one, and it is gone. When the receiving application needs a clock, use MTC out, Art-Net timecode or the OSC transport paths, and verify its actual incoming signal before a show.

### Drive lights or a DMX receiver with Art-Net

An Art-Net **DMX** route scales a normalized value to a channel level from 0 to 255. Art-Net DMX output is separate from the Art-Net timecode settings.

#### First dimmer route

1. Connect the Art-Net receiver to this computer's show network. Set the receiver's Art-Net net/subnet/universe and fixture channel according to its patch.
2. Open **Settings › OSC & NETWORK › ART-NET DMX OUT**. For a single receiver enter its IP in **Art-Net host**. The default `255.255.255.255` broadcasts to Art-Net nodes on the network and this computer. The usual port is `6454`.
3. Set **Universes** to the number you need (1–64). Start with one for this example.
4. Create a ROUTING row, choose an appropriate source such as **AN·ENERGY** or a KEY· dimmer curve, and choose **DMX**. Set the address to `Art-Net U1 · Ch 1`.
5. Confirm the line below the route says the correct universe and host. StruKture **U1** corresponds to Art-Net **net 0 › subnet 0 › universe 0**. U2 is Art-Net universe 1. StruKture's displayed universe count begins at 1 while the Art-Net port address begins at 0.
6. Play the song and verify the receiving channel. An output of 0.5 becomes about 128. Use RESPONSE MIN/MAX to keep it within the range the fixture should use.

While the active song has DMX routes, all configured universes are sent as complete 512-channel frames, with unrouted channels at zero, at the send interval and no more than 40 frames a second. A universe above the configured count is not sent; its row warns about this. Two routes on the same channel use the higher output. With no DMX route, no ArtDmx frames are emitted.

To repeat a dimmer across fixtures, press **⧉** on its route. **COPIES** is the number of additional routes; **EVERY** is the fixture's channel footprint. For four-channel fixtures, a dimmer starting at channel 1 with EVERY 4 makes additional dimmer routes at 5, 9, 13 and so on. Review the preview for occupied channels or universes that are not enabled, then press **DUPLICATE**. Copies retain the source, scope and response. **BLACKOUT** holds DMX at zero and PANIC sends zero frames.

### Have another application's transport follow StruKture

**Settings › TRANSPORT** handles play, pause, stop, seeks, song name, tempo and optional streamed position over OSC. It controls an application's transport independently of the value routes in ROUTING. A new project's transport apps are off until you enable the ones in your rig, also when the show open before it had them on [0.65.2]: their hosts, ports and addresses stay filled in.

#### First transport follower

1. Enable OSC input in the receiving application and note its address and port.
2. Open Settings › TRANSPORT, add or find the application row, enter its host/port, and choose the preset that matches it. Expand **▾ ADDRESSES** to inspect every command. An empty address means that command is skipped.
3. Switch the application row on. Use **▶ SEND PLAY TO ENABLED APPS** and **■ SEND STOP TO ENABLED APPS** for a connection test. These buttons send real commands to the enabled applications.
4. Open OSC COMMANDS › OUTGOING and confirm the transport packet's address, argument type and destination. Confirm the receiving application reacts.
5. Play and pause StruKture. Seeks follow scrubs; song identity and tempo are sent on play and song changes. Enable **STREAM POSITION** only if the receiver supports that TIME address and should follow continuously while playing. It sends at the normal OSC send interval.

| Preset | Useful behavior and setup detail |
|---|---|
| **Generic** | Your own TouchDesigner, Unreal or other patch listens on `/strukture/transport/play`, `/pause`, `/stop`, `/seek`, `/time`, `/bpm` and `/song`. Play/pause/stop carry 1; seek/time carry seconds and song carries a string. Build the receiver logic for the actions you use. |
| **Resolume Arena** | Drives Arena's tempo controller. The default OSC input is normally 7000. BPM is normalized from 20–500 BPM to 0–1. The preset does not provide a song-position seek address. |
| **disguise** | Uses `/d3/showcontrol/...`; play, stop and return-to-start commands carry no arguments. Position remains the d3 timeline's responsibility. |
| **QLab** | Uses `/go`, `/pause` and `/stop`, with no arguments; the usual OSC port is 53000. |
| **Notch** | Requires an exported Standalone with OSC Enabled and Transport Enabled. Builder ignores these transport commands. STOP sends pause then reset; position commands send float seconds. **OSC BOOLEANS** changes play/pause from integer 1 to OSC true when the receiver requires it. |
| **LightAct** | Uses the timeline action addresses in LightAct's Control by OSC window and the port of its OSC Receiver node. Play/pause/stop carry 1. Timeline position uses a separate timecode chase when needed. With LightAct 4.18 or newer on this computer, the row also shows [which timeline each song has](#lightacts-api-see-and-play-each-songs-timeline-0690), and can play it over LightAct's API, seeks included. |
| **Custom** | Type only the addresses the receiver supports; empty entries are skipped. |

#### PER-SONG and TC CHASE

**PER-SONG** lets each set-list song address a different external target. LightAct gets one timeline segment per song; you can type the actual number/name or use the automatic song-name token. Generic/custom addresses can use `{song}`, replaced by the per-song value or the song's name token. The automatic token removes spaces and the `_TC_...` suffix: “Bend and Break” becomes `bendandbreak`.

For Notch, PER-SONG selects a layer index starting at 0. It sends when that song becomes active and again before play. A song with no layer index sends none. Disable Keyboard Transport in the Standalone if it prevents OSC layer switching.

LightAct's per-song **▾ TIMELINE** also exposes editable action addresses and cue triggers (on a row set to API they are under **▾ SONGS › ▾ CUES**). Type a cue's actual ID/address and the song-second where it should fire. It fires when playback crosses that time; seeking over a cue does not fire it.

Enable **TC CHASE** on an app that already follows MTC, Art-Net timecode or house LTC. That mutes its transport commands and cue triggers so the timecode remains in charge. This matters for LightAct: an OSC play/pause/cue sent during timecode chase can put its timeline into Ignoring TC. TC CHASE mutes transport control; it does not mute ordinary parameter routes.

#### LightAct's API: see and play each song's timeline [0.69.0]

With LightAct 4.18 or newer on the same computer as StruKture, the LightAct row says whether the running LightAct has a timeline for every song. It can also play those timelines over the API, at StruKture's position: a scrub then moves LightAct too, which OSC cannot do. Until you choose that, play, pause, stop and cues go out over OSC as always. Either way you see LightAct's own time beside StruKture's.

1. In LightAct, open **Edit › Preferences**, switch on **Enable REST & WebUI**, and restart LightAct. It is off by default, and StruKture cannot switch it on for you.
2. In Settings › TRANSPORT, switch the LightAct row on with the host `127.0.0.1`.
3. The line under the row reads **LIGHTACT API · connected**, the project LightAct has open, and how many songs have a timeline in it. **▾ SONGS** lists them: a timeline of the song's name is taken by itself, one that has only part of the name waits for **CONFIRM**, and any other can be picked. LightAct keeps only the first 31 characters of a timeline's name. A long song name cut there still counts as the song's [0.69.1], unless another song in the set list begins with the same 31 characters: then you confirm it. Your picks are kept with the show, for that LightAct project and the copies LIGHTACT BRIDGE exports from it. Save a new LightAct project once before you pick.
4. To drive LightAct this way, press **API** beside the line (**OSC** is the default). Play, pause, stop and every seek now go to the song's own timeline, its cue triggers fire LightAct's sections, and no OSC goes to this row. Its addresses are kept for when you press **OSC** again. Pick a timeline under **▾ SONGS** for every song the line counts as missing: a song without one plays nothing in LightAct. The fillers are in that list too.
5. For cues, press **▾ CUES** beside a song in that list, then **+ CUE TRIGGER**. Type the time and the section's cue number (Cue X, Y and Z in LightAct, such as *1.2.3*), or take it from **section…**. The line says which section will play, or why none.
6. Play a song, scrub it, change to the next one and pause. The LOG shows each play, pause and stop, such as *→ LightAct · play "Glass Harbor" @ 0:12.50 (API)*, and any command LightAct did not take.

**Before you switch it on:** the same LightAct switch also starts an older web page server on port 9899, on every network the computer is connected to, with no login. Anyone on that network can open it. On a network you do not trust, leave it off or block port 9899 in Windows Firewall.

| The line says | What to do |
|---|---|
| not connected · LightAct is not open on this computer, or its API is off | Open LightAct, check step 1, restart it, then press **TRY NOW** (or wait: StruKture keeps trying). |
| not connected · port 9899 answers, but not with LightAct's API | Update LightAct to 4.18 or newer, or close the other program that uses port 9899. |
| not used · … this row's host is another one | LightAct answers its API only on its own computer. To use it, run StruKture there; OSC works from any computer. API cannot be chosen until the host is `127.0.0.1`. |
| not connected · nothing goes to LightAct until it is, or you switch this row to OSC | The row is on API and the connection is gone. StruKture never changes to OSC by itself: wait for it, or press **OSC**. After it is back, LightAct joins at the next play or cue trigger. |
| connected · save it in LightAct: nothing is sent until then | Save the project once in LightAct. |
| connected · LightAct is not answering right now, or … no timelines in it yet | LightAct is usually still opening the project. StruKture waits. |

**On API, know this before a show:**

- **TC CHASE** on still means nothing is sent.
- **A paused song** keeps its picture in LightAct until another song or a filler plays. Its timeline is stopped then, so it does not cover the new one [0.69.1].
- **Other songs' timelines on Pause** are stopped when a song or a filler plays, too [0.72.2]. LightAct draws every timeline that is on Pause, and it opens a project with each one as its **On open** says, which is Pause unless you change it: all those pictures are on then, one over the other, also after SEND TO OPEN LIGHTACT. The song plays first; right after, the others that belong to the set list go off, and the LOG names them. One that runs, one of no song, and one you pause in LightAct while a song plays are left alone, that last one until the next play. To have nothing on before the first song, set **On open** to **Stop** in each timeline's properties in LightAct. The timelines CREATE TIMELINES makes are on Stop already.
- **A cue trigger** plays the section with its cue number: in the song's own timeline first, else the only one in the project. If two have that number, nothing is fired, and the LOG says so. Markers cannot be fired over the API.
- A cue moves the song's timeline to the section's start, and LightAct plays on from there. The next play, seek or song change puts it back at StruKture's position. A section in another timeline starts that one, and StruKture does not stop it again.
- LightAct plays at normal speed. At another **TEMPO**, or with a deck's pitch, it drifts away from StruKture for as long as that lasts, and is in place again at the next play, seek or song change (with STRUKTURE SYNC LOCK, each time the two are half a second apart). Use timecode with TC CHASE when the picture must follow the pitch.
- A command LightAct refused or did not answer is never sent again; the LOG names it.
- With **BACKUP**, each StruKture reaches only the LightAct on its own computer, and a STANDBY sends it nothing. After a takeover the LightAct beside the new LIVE computer waits for the next play, song change or cue trigger. For one that is in step at the takeover use timecode with TC CHASE on both computers.

**LightAct's own time.** While LightAct is connected, the **LIGHTACT** tile in the TIMECODE panel shows where the song's timeline stands by LightAct's own clock, and how far it is from StruKture: *0.03 s behind* is normal. The line under the LightAct row in Settings › TRANSPORT shows the same. By itself it is only shown: StruKture does not move LightAct to correct it. That is what STRUKTURE SYNC LOCK is for.

#### STRUKTURE SYNC LOCK: keep LightAct in step with the song [0.72.0]

A switch under the LightAct row, there when the row is on **API**. With it on:

- **LightAct starts with the sound.** Without it LightAct starts at the press of PLAY. After a few minutes of silence the sound card can take a second to wake up, and LightAct is then that second ahead for the whole song.
- **The two are compared four times a second**, by what LightAct says and by what you hear. The line reads *IN STEP · 12 ms ahead*.
- **More than 0.1 s apart, twice in a row, LightAct is moved to the song.** That is a small jump in the picture, so smaller differences are left alone. The LOG says each one: *was 0.34 s behind: put right @ 1:12.40*.

| The line says | What it means |
|---|---|
| on, waits for PLAY | Nothing plays. |
| on, but nothing of this song plays in LightAct | The song has no timeline there, LightAct was not connected at PLAY, a filler plays, or this computer is on STANDBY. |
| waits for the sound | PLAY was pressed, and LightAct starts the moment the song is heard. |
| IN STEP · 12 ms ahead | All is well. |
| 0.30 s behind, being put right | LightAct is about to be moved to the song. |
| does not stay in step | Three corrections did not hold: usually LightAct is too busy to play at full speed. It is left alone, so that the picture does not keep jumping, until the next play or jump, or until TEMPO changes. |
| LightAct's timeline does not run | Somebody paused it in LightAct, or this computer has just taken over as LIVE. It is left as it is. PAUSE and PLAY in StruKture start it again. |
| LightAct's timeline is over | It is shorter than the song. |
| LightAct does not answer | It said nothing for a second. The lock goes on when it is back. |

SHOW CHECK › OUTPUTS warns of *does not stay in step*, *does not run* and *does not answer*. Another program reads the same line, and the distance in seconds, over MCP (`get_transport`, under `lightact`) and from the WEB REMOTE's state [0.72.1]. A cue trigger that sends LightAct to another place in the song's timeline is kept: the lock holds it from there. A filler has no song to be held to. With **TC CHASE** on the switch is not needed: the timecode holds LightAct. The lock is good to about a twentieth of a second. For the frame itself, use timecode with TC CHASE.

#### Match the timecode of the set list and LightAct [0.72.0]

**▾ TIMECODE** beside ▾ SONGS lists each song's TC offset next to the Start TC of its timeline in the project LightAct has open, **=** where they are the same and **≠** where they are not. It is there on OSC and on API. It needs LightAct 4.18 with its API switched on (steps 1 to 3 above), and nothing playing. It waits while SEND TO OPEN LIGHTACT or an export of the LIGHTACT BRIDGE is at work. Then one button each way:

- **SET LIST → LIGHTACT** gives the timelines that differ the TC offset of their song. LightAct saves a copy of its project, what you have not saved there included, the Start TCs go into the copy, and LightAct opens it. Its picture stops for a few seconds. The show file, the order of the timelines and everything on them stay as they are. A later section with a Start TC of its own moves by the same amount.
- **LIGHTACT → SET LIST** gives the songs that differ the Start TC of their timeline. Nothing changes in LightAct. The old TC offsets are in the LOG.

Both say what they will do and ask once more. Neither empties anything: a song without a TC offset leaves its timeline alone, and a timeline without a Start TC leaves the song alone. A TC offset of 00:00:00:00 counts as none. A song with no sure timeline is listed with the reason: pick it under **▾ SONGS**, then **READ AGAIN**. To put the timelines in set-list order as well, use [TIMECODE & ORDER…](#timecode-and-order-from-the-set-list-05912) in the LIGHTACT BRIDGE.

SHOW CHECK › OUTPUTS names the songs with no timeline, with several of their name, or with one to confirm: as information while the row is on OSC, as a warning on API. On API it also names the songs with a cue trigger that fires nothing, and says when nothing can reach LightAct. The matching rules are in `docs/LIGHTACT.md`.

### Follow the DJ with DECK SYNC

**DECK SYNC** is the supported show-following workflow for a Pro DJ Link network: CDJ-3000s, NXS2s, XDJs, a DJM, and rekordbox in LINK mode. It matches deck tracks to your set-list songs and follows the selected deck's playhead and pitch. Downstream routes, generator MTC/Art-Net and external transport followers then follow StruKture.

1. Put the exact versions of the DJ's songs in your StruKture set list and analyze them. The visuals and authoring are attached to these songs; DECK SYNC does not fetch the DJ's audio into the set list for you.
2. Connect this computer to the players' network switch or the mixer's LINK port and open **+ PANEL › CONNECTIONS & OUTPUT › DECK SYNC**.
3. Switch DECK SYNC on. Open **NETWORK** and keep **JOIN**, **PLAYER № › AUTO** and **TRACK DETAILS** on initially. AUTO takes an unused player number and gives it up if a real player claims it. Pick **ADAPTER** if this computer has several network connections. Without JOIN, it only listens and many players send it nothing.
4. Confirm deck rows appear. A row shows its PLAY/PAUSE, ON AIR and MASTER state, track title, playhead, BPM, pitch and matching set-list song. **POSITION** means a player's precise position (CDJ-3000); **GRID** means position is read/interpolated from rekordbox's beat grid; **BEATS** means only beat count and BPM are available and position may be off by part of a beat.
5. If a row says **not in the set list**, use **LINK ▾** to choose the correct song. That link is saved with the song and in its library record. Automatic matching prefers existing links, title/name matches, and only uses length when the title is unavailable and exactly one song fits. Ambiguous matches are not guessed.
6. Choose **ON AIR**, **MASTER** or **PLAYER**. ON AIR holds the currently audible deck through a blend and moves on when it stops or its fader closes; it uses DJM information and falls back to tempo master when no mixer supplies it. PLAYER fixes the chosen player number.
7. Enable **FOLLOW** and normally **PITCH**. Play the deck and confirm the correct song becomes active and the followed deck is marked. Pause and cue the deck, test a blend/switch, and check an authored event against the actual audio.
8. Use **TRIM** to correct a consistent offset: positive values put StruKture later in the song. This can compensate for a file-start difference such as an MP3 decoded with a different offset. A manual pause in StruKture holds following; play resumes it.
9. To light the DJ's own marks, press **ADOPT n CUES** on the deck in DECK VIEWER (or ADOPT CUES in CUE SHEET) while the DJ cues the next track. The hot cues and memory points become that song's cues at the time FOLLOW plays them — set TRIM first; adopting again after a TRIM change moves them with it.

No Pro DJ Link network — a DJ on Serato or Traktor, or turntables? Use **LISTEN TO THE MIX** instead ([DECK SYNC › MIX](#deck-sync--mix--follow-serato-traktor-and-turntables-by-ear-0330)): the mixer's booth or record out goes into an audio input and StruKture recognises the set-list song by its sound. Run **MIX TEST** first, and enable **Ableton Link › FOLLOW** when the DJ software has Link on. `docs/DECK_SYNC_RIG_TEST.md` is the checklist for a first rig test.

For collection linking, export **rekordbox › File › Export Collection in xml format** and press **IMPORT REKORDBOX XML**. StruKture links matching set-list audio by file, filename/length or title and stores the imported metadata/cues/grid. **USE REKORDBOX GRID** replaces the active song's BPM / BEAT GRID with the imported grid in one undo step; existing notes and keys keep their audio times.

The computer needs an available player number for track details, particularly 1–4 on older players. A fixed number already held by a player is not stolen: StruKture falls back to listening. If decks never appear, check the physical LAN connection, adapter, JOIN state, firewall and the actual network rather than changing your song routes.

### Connection troubleshooting

| Symptom | Check in order |
|---|---|
| ROUTING meter stays at 0 | Confirm the chosen source exists. AN·/NOTE·/KEY· song sources require an active analyzed song; live RT· sources require CAPTURE; AudioSlice requires incoming packets; ESS· requires LISTEN hearing the capture or an ESSENTIA-analysed active song; DECK· and the decks' Essentia sources require DECK SYNC with the deck playing and on air (ESSENTIA › DECKS shows each deck's values — a deck whose track is not analysed needs PLAYER FALLBACK on, and pitch, chroma and the like need the analysis). Check SONG scope. A silent source can correctly output 0. |
| Route shows MISSING | Choose an existing source, keeping ADDRESS STAYS if the receiver expects that address, or undo the deleted lane/band/track. Missing sources emit nothing. |
| Route value moves, receiver gets nothing | Confirm the row is enabled, its actual destination arrow, complete host and port, exact OSC address, receiver OSC input and firewall/network. OUTGOING verifies a send attempt from StruKture; it does not prove receiver delivery. |
| Route goes to the wrong computer | An amber destination line shows target fallback. Enable the matching destination and select its name on the row. Replace new-project example IPs. |
| Receiver sees packets but parameter does not move | Inspect OSC type and range in OUTGOING. Keep FLOAT for float parameters; use INT only for integer switches. Confirm the control is mapped/listening on this exact address and its own animation driver is not overriding it. |
| Expected OSC transport commands are absent | Enable the app in Settings › TRANSPORT, check its nonempty addresses and host/port, and confirm TC CHASE is not muting them. STREAM POSITION needs both its switch and a nonempty TIME address. |
| INCOMING is empty | Press LISTEN, match the sender to this computer's IP and the displayed PORT, and check the sender itself is sending. This listener's port is separate from the outbound destination ports. |
| Network viewer URL will not open | Use its actual displayed port/URL and show-network adapter. Check Network viewer is on and the client shares/reaches that network. Virtual-adapter URLs may not work from the LAN. |
| No live lanes move | Confirm CAPTURE is running on the intended output/input and source audio is actually present. Refresh devices after plugging in an interface. Check the device's input channel count and capture status. |
| PulseNet is selected but not loaded | Start capture and inspect Status/Source, then the LOG. BUNDLED uses the model bundled with the build (the official builds have none: it runs OFF there, and SHOW CHECK says so); FILE needs a real compatible model. The stem-engine installation is a different dependency. |
| AudioSlice says WAITING | Run AudioSlice and enable its HTTP API; check API port/token. REFRESH STATUS shows whether it is reachable. |
| AudioSlice is reachable but not configured | Press CONFIGURE AUDIOSLICE or make the exact Manual setup output group. |
| AudioSlice waits for OSC | Confirm it hears audio and the StruKture output group's port matches Listen port. If another program has that UDP port, choose another and configure again. |
| Learned MIDI control does nothing | Select the actual input, inspect Web MIDI status, learn the intended channel/controller, and check the control's required selection. A lane knob changes the selected note on that lane. |
| MIDI CC route does nothing | Select the actual output device, choose kind MIDI CC, use a CC/channel address the receiver understands, and check that route's scope/value. OSC target labels do not choose MIDI output devices. |
| MIDI NOTE route plays nothing [0.42.0] | Choose Settings › MIDI › Output device — with None no note leaves. Check the row's chip: **GATE !** means nothing opens its GATE (a level source needs a REPEAT), and a gate on the song's grid stays closed while the song is stopped. A value of 0 plays no note. |
| A gated route never opens [0.42.0] | Read the row's gate state beside IN → OUT (**○ stopped**, **○ no beat grid**, **○ no deck grid**, **○ never opens** …) or open its GATE: the Now line says why. A song not analysed yet has no beats to open on; SHOW CHECK names it. |
| DMX route warns its universe is not sent | Raise Settings › OSC & NETWORK › ART-NET DMX OUT › Universes, or choose an enabled universe. Check StruKture U1 maps to Art-Net 0:0:0. |
| LTC says NO CAPTURE | Start REALTIME CAPTURE or reselect the LTC source; ensure Settings › AUDIO points at the right capture device. |
| LTC says NO SIGNAL or captures input level but no frames | Check LTC is alone on that channel, channel number/Input channels, source level and signal quality. Confirm the engine's frame rate. |
| LTC locks but the wrong song starts | Correct song TC offsets and ranges. Check that the received show clock is inside the intended song's range and that engine/sender frame rates match. |
| App stops following timecode | Verify input lock and FOLLOW/AUTO. A manual pause holds chase until play; TC CHASE in TRANSPORT controls only the receiving app's OSC commands. |
| DECK SYNC has no decks | Use the players' LAN, JOIN on and the correct ADAPTER. Verify available player number, firewall and that the players/rekordbox are actually on Pro DJ Link. |
| Deck is visible but song is unmatched | Add the same track to the set list and LINK it manually, or import the correct rekordbox XML. StruKture does not guess between ambiguous songs. |
| NDI is connected but blank | Check sender rendering, source availability and the connection wait counter. Try a smaller SIZE/RATE if encoding falls behind; use NDI Access Manager for other subnets. |
| Unreal never pairs | StruKture Link installed and loaded (**Tools › StruKture Link** opens its tab — [Install StruKture Link in Unreal](#install-strukture-link-in-unreal)); Settings › UNREAL BRIDGE: a network picked and the bridge on, the same port in StruKture Link's **Address**, the token pasted once (**Token › Paste**) on another computer — on StruKture's own computer StruKture Link reads it from StruKture while the bridge is on; let StruKture through the firewall (Public too on an unidentified show network). The LOG under unreal says each refusal and why. |
| Unreal paired but nothing moves | TEST LIVE on; StruKture Link's **Follow** on (**Release control** turns it off) and no Level Sequence open in Sequencer — even with Follow on, Sequencer holds the actors; BINDINGS shows NO ACTOR for lanes whose actor is not in the level; the live line says when the editor stopped drawing, or when Unreal applies none of the lanes and why. |
| StruKture Link's **StruKture computers heard** is empty | StruKture Link's **Address** on `auto` and a token set (it listens for the beacon only then); Beacon on in Settings › UNREAL BRIDGE; under ALL ADAPTERS the beacon reaches only wired adapters with no gateway — pick the show network's adapter instead; the Unreal computer's firewall must let Unreal Editor receive UDP 47939; with an Unreal driving the panel the beacon comes every 10 seconds — or type the address. Paired on StruKture's own computer, the list says *not listening while paired with this computer's StruKture* — as it should. |
| Blender does not connect, or a value does not move | See [BLENDER BRIDGE](#blender-bridge--blender-follows-your-lanes-0720), *If something does not work*. |

### Live audio walkthrough

**Settings › AUDIO** has separate capture and playback sections. Selecting an input is for analysis/LTC capture. Selecting an output determines where StruKture's song playback goes.

For normal listening:

1. Open **Settings › AUDIO › PLAYBACK**.
2. Set **Output device** to your speakers/headphones or interface. **System default output** follows Windows Sound's default output.
3. Choose **Output channels › MUSIC** to honor the song's L/ST/R music choice. **STEREO** sends both original file sides, including a timecode side if present. **LEFT** or **RIGHT** duplicates that original side onto both playback outputs.
4. Use **REFRESH DEVICES** after connecting or disconnecting hardware. A saved device absent from this machine is shown as **saved device (not found now)**.
5. Play a linked song and check that audio reaches the expected output. Device-selection errors are shown beside the setting and in LOG.

For external LTC, **Settings › TIMECODE › LTC OUT** [0.38.0] sends LTC to a second output: the file's own timecode side for a song that has one, LTC generated from the show clock for every other song (LTC source AUTO), or always one or the other (FILE / GENERATE). The AUDIO tab shows its status and a shortcut; the complete workflow is in *StruKture is the clock* below.

#### REALTIME: live-input control lanes

REALTIME exposes eleven normalized lanes: energy, low, mid, high, bass, vocal, brightness, density, onset, drumsLikelihood and activity. With native capture running, their meters reflect the selected live source. With no live capture, they can follow the loaded song's analysis while it plays, so moving meters during song playback alone do not prove an external input was opened.

1. Open the **REALTIME** workspace or add **REALTIME** and **LIVE ANALYSIS**.
2. In **Settings › AUDIO › CAPTURE**, choose **SYSTEM OUTPUT** for what Windows is playing, or **HARDWARE INPUT** for a physical input. Windows system capture uses WASAPI loopback. Choose a specific available device when required.
3. In REALTIME's **CAPTURE** selector, verify the exact source. The built-in **BlackHole 2ch (legacy)** choice is a legacy source label, not a Windows software requirement.
4. Choose **CAPTURE**. Check the header for **LIVE · <device>**, and **Settings › AUDIO › Capture backend** for a running backend. **ARMED · waiting for frames** means it has not begun supplying fresh frames yet.
5. Play/send a known test sound through the source and confirm that the meters follow it. A paused song is a useful way to distinguish input from song-analysis fallback.
6. In **ROUTING**, choose an **RT·** lane as the source and configure the intended destination. The gain field beside each meter is a per-lane gain from 0 to 4 for the optional direct realtime OSC broadcasts. It changes that transmitted value rather than the meter or an RT· route; use RESPONSE for the routed value.
7. If you want all eleven convenience addresses sent, enable **Settings › OSC & NETWORK › Publish all realtime lanes**. Otherwise these convenience addresses are off; ROUTING and transport keep their separate outputs. Publishing sends `/strukture/realtime/<lane>` to the first enabled destination.
8. Choose **STOP** when finished capturing. The lanes fall back to song analysis during playback.

PulseNet configuration belongs to **MODELS & PROJECT**: OFF uses DSP lanes, BUNDLED uses a model bundled with the build (the official builds have none), and FILE uses a provided model path. It is separate from the downloadable Demucs/lyrics environment. Normal live capture does not require the stem or lyrics downloads.

#### LIVE ANALYSIS: tune frequency responses on the input

1. In the panel's input picker, choose the source carrying the live audio.
2. Choose **START**. In the desktop app, this starts the shared REALTIME native capture on the chosen source.
3. Watch the live spectrum, band-level histories and hit marks while feeding a repeatable sound.
4. Use **+ BAND ▾** or double-click blank spectrum space to add the frequency range you need. The bands are the same project bands used by ANALYSIS.
5. Drag range edges/body and threshold line until the target event produces consistent activity without constant false hits. Use the selected band in ROUTING for live control.
6. Choose **STOP** when finished.

REALTIME, LIVE ANALYSIS and **LTC (audio in)** share the desktop capture. Stopping LIVE ANALYSIS stops REALTIME capture and LTC decoding; stopping REALTIME removes the input feeding LIVE ANALYSIS and LTC. Changing a live input restarts capture on that source. Check those dependencies before stopping an input used by the running show.

If capture fails, read LOG and the backend status. Verify the chosen device exists, the audio actually reaches it, and its channels match your source. The initial audio-driver scan can take time; a bridge timeout can report that input is still opening and capture may become live when it finishes. After success, use a known test sound and a paused transport to validate input rather than relying on the song-analysis fallback.

### AudioSlice walkthrough

The **AudioSlice** plugin reads an independently installed, running AudioSlice on this computer. StruKture does not bundle, launch or replace it. Its plugin settings stay on this device rather than traveling in the `.struk` project.

1. Run AudioSlice and make sure its Home panel hears the intended audio. Enable its local **HTTP API** in Advanced settings.
2. Open **Settings › PLUGINS** and enable **AudioSlice lanes**.
3. Confirm **AudioSlice API port** matches AudioSlice (default `8722`). Enter **API token** only if you set one in AudioSlice. **Listen port** is where AudioSlice sends OSC into StruKture (default `9722`).
4. Press **⚙ CONFIGURE AUDIOSLICE**. StruKture creates or repairs an AudioSlice output group named **StruKture**, pointed at that listen port, with a modulator for each supported lane. You can instead follow the **Manual setup** text in AudioSlice › Outputs.
5. Check the AudioSlice status, **Engine** and **Incoming OSC** lines. The engine should hear audio and the packet count should increase. REALTIME shows an **AUDIOSLICE PLUGIN** block. ROUTING adds an **audioslice plugin** source group.
6. Make a route from a hit, level or pitch lane to the visual parameter. AudioSlice hit lanes arrive as short pulses; beat/downbeat lanes arrive as ticks. Optional **Stereo lanes** adds pan/spread modulators; press CONFIGURE again after changing it.

The plugin adds kick, snare, hihat, tom, perc and mix hits, stem levels, vocal and bass pitch, beat/downbeat and is-music information. It runs alongside StruKture's native realtime analyzer. CONFIGURE briefly interrupts AudioSlice's OSC, so configure before the show.

#### Turn one AudioSlice rehearsal pass into editable Signal Notes

1. Analyze and activate the song. Run the AudioSlice integration and confirm its lanes move.
2. Set playback to **×1.00**. In SIGNAL NOTES press **● AS CAPTURE**, then play the passage or song you want to record.
3. Confirm the capture chip reads **REC** and its count increases. Stop capture after the take. The capture is saved in the song's AudioSlice folder.
4. Press **⚡ AS → NOTES**. Hit streams become notes with hit strength as velocity; level streams become notes with their envelopes baked into curves. The new lanes have names such as **AS·KICK HIT** and **AS·BASS**.
5. Inspect them against the waveform and play them back. Route their NOTE· sources and edit them as ordinary Signal Notes. The LOG reports measured timing corrections. The conversion measures kick, snare and hi-hat delay independently against the song's analysis; streams without a usable measurement keep their captured timing.

Repeating the conversion replaces the notes the conversion made rather than deleting your other authored notes. Dense hits are shortened to fit. Continuous levels are split into phrases of at most 16 beats. Pan and spread are omitted because stereo position is not a note intensity.

### SHOTZ plugin — camera cuts drive your looks [0.52.0]

The **SHOTZ plugin** turns SHOTZ's camera cuts into lanes ROUTING can use: a flash on every cut, a look while one camera is on program, a build-up into the next cut. SHOTZ sends its status — its program camera, every cut, a standby before a cue, the next camera, ARMED or SAFE, held, the song it is on — and StruKture reads it. StruKture never depends on SHOTZ: switched off, or with SHOTZ closed, every SHOTZ lane reads 0 and nothing else changes, and nothing SHOTZ sends moves the playhead, the song or a setting. These settings belong to this computer, not the project.

1. Open **Settings › PLUGINS** and, under **SHOTZ**, switch on **SHOTZ lanes**.
2. Connect SHOTZ one way:
   - **Over the SHOTZ BRIDGE:** with [Settings › SHOTZ BRIDGE](#shotz-bridge--shotz-follows-the-playhead-and-cuts-cameras-0510) on and SHOTZ feeding it, there is nothing else to do.
   - **Over UDP:** in SHOTZ add a **StruKture Status Out** aimed at this computer, port **9120** (`127.0.0.1` when SHOTZ runs on this computer), or add SHOTZ's rig **StruKture: timecode + song check**. Change **Listen port** only if 9120 is taken: type the port and press Enter, and set the same one in SHOTZ.

   Send to a computer one way only: by both, SHOTZ's status arrives twice and the status line says so.
3. Check the **SHOTZ** line here, or the SHOTZ block in REALTIME. It reads like `SHOTZ CHASE · ARMED · CAM 3 · “Song” · next CAM 5 in 1.5 s · via UDP 9120`, and the CAM lanes light in turn as SHOTZ cuts.
4. In ROUTING the **shotz plugin** source group holds the lanes, with default addresses `/strukture/<destination>/shotz_<lane>`:
   - **SHOTZ·cut**: a hit on every cut — a flash, or a BEAT GATE;
   - **SHOTZ·CAM 3**: 1 while camera 3 is on program — that camera's look;
   - **SHOTZ·next**: climbs 0 → 1 over **Ramp before a cut** before the next cut — a build-up. SHOTZ counts down 10 times a second only in the last 4 s, so a longer ramp climbs in steps;
   - **SHOTZ·program**, **SHOTZ·preview**, **SHOTZ·armed**, **SHOTZ·held**, **SHOTZ·same song**, **SHOTZ·standby**, and **SHOTZ·PVW n** with **Preview lanes**.

   **Camera lanes up to CAM** sets how many CAM lanes there are; SHOTZ's own "Camera lanes up to CAM" must cover your highest camera number too.

**REHEARSAL and SAFE send the planned cut.** The lanes still move — cuts drive looks in rehearsal too — and the line says `REHEARSAL (planned)` or `SAFE (planned)` in amber, with **SHOTZ·armed** at 0. For a show-critical look switch on **Live cuts only**: program, CAM, cut and next then read 0 until SHOTZ is ARMED. **Same song only** (on) holds them at 0 while SHOTZ is on another song, or on none. **Keep routes running while paused** (off): a paused show sends nothing just because SHOTZ refreshes; on, every route keeps sending while SHOTZ talks. A cut that comes while StruKture's window reloads is lost; the levels come back with SHOTZ's next refresh. **● AS CAPTURE** never records SHOTZ's lanes, so an armed capture keeps AudioSlice's take whole.

**With BACKUP** switch the plugin on in both computers with the same settings — BACKUP does not copy it — and have SHOTZ send to both (one Status Out per computer). Run SHOTZ on a third PC: UDP to both computers is then safe, and SHOTZ even counts as an independent witness. Once SHOTZ can feed both computers over the SHOTZ BRIDGE, that avoids the problem (TCP is never a witness). If SHOTZ must run on one StruKture computer and send UDP to the other, BACKUP will not take over by itself after StruKture alone crashes there while SHOTZ keeps sending: be ready to press TAKE OVER ANYWAY, or disable that Status Out.

| The SHOTZ line says | What to do |
|---|---|
| `LISTENING on UDP 9120 …` | Nothing arrives. Check SHOTZ's Status Out — this computer's address, the same port, the node enabled — or that the SHOTZ BRIDGE is on and SHOTZ feeds it. |
| `UDP 9120 cannot be used (…)` | Another part of StruKture, or SHOTZ itself, uses that port. Pick another **Listen port**, and the same in SHOTZ. |
| `could not listen on UDP 9120 · …` | Another program holds the port. Pick another one. |
| `SHOTZ is on another song (“…”)` | SHOTZ and StruKture are on different songs; the camera lanes read 0 while **Same song only** is on. |
| `SHOTZ has no song active` or `no song is active here` | One side has no song; the camera lanes read 0. |
| `SHOTZ's song id is not in this show: Re-sync in SHOTZ` | SHOTZ links the song by an id this show does not have. Re-sync the show in SHOTZ. |
| `SHOTZ status arrives over UDP 9120 and the SHOTZ BRIDGE` | SHOTZ sends to this computer both ways. Keep one. |
| `two SHOTZ senders: each cut counts twice` | Two Status Out nodes send here. Keep one per computer. |

### Timecode walkthrough

Song seconds begin at 0. A song's **TC offset** is the show-clock time at its first sample. For example, a song beginning at `01:00:00:00` with a playhead 12 seconds in has a show clock of about `01:00:12:00`. Set the offset from its set-list **⋯ › Set TC offset** action. **TIMECODE**, the transport SMPTE display, cues and SET TRACKER use that show clock.

The **TIMECODE** panel shows each stream as a tile [0.59.0]: the SHOW CLOCK, the three outputs (LTC, MTC, Art-Net) with their switches, and each input you add with **+ ADD INPUT** — LTC audio, MTC or Art-Net timecode. **FOLLOW** on an input's tile makes the StruKture transport chase it. **Settings › TIMECODE › Auto-play songs from incoming timecode** enables chase for every input; their chips display AUTO. A click on a tile opens its settings under the tiles — the same rows as Settings › TIMECODE, which the steps below name.

#### Set up timecode out, step by step

The checklist for sending StruKture's clock to LightAct (or any app that chases timecode), from nothing to a timeline that follows [0.38.1]. **Settings › TIMECODE › STEP-BY-STEP SETUP** and the TIMECODE panel's **SETUP GUIDE…** open it here. The sections after it explain each setting in depth.

**Which one should I use?** Any one is enough; they all carry the same time, and you can run all three at once.

| | On the same computer | On another computer | Install anything? |
|---|---|---|---|
| **Art-Net timecode** (network) | Send to *This computer · 127.0.0.1* | Send to the other computer's IP | No — the easiest start |
| **MTC** (MIDI) | the **StruKture MTC** port | a MIDI interface between the two | Windows: loopMIDI (free). Mac: nothing |
| **LTC** (audio) | **Strukture TC Out**, a virtual audio cable | an audio cable from an output to its audio input | Windows: VB-CABLE (free). Mac: one click in StruKture |

**Before you start — every setup**

1. Give every song its **TC offset**: set list **⋯ › Set TC offset** (`01:00:00:00` for the first song, `02:00:00:00` for the second, …). LightAct's timeline sections start at the same times.
2. Pick **Settings › TIMECODE › Frame rate** and set LightAct to the same rate. 25 or 30 are the safe choices (29.97 NDF and 23.976 have no Art-Net or MTC type of their own).
3. In the **TIMECODE** panel the **SHOW CLOCK** tile reads STOPPED or RUNNING — it does in a new project, and switching an output on from its tile makes sure of it. Every output sends that clock: if the tile reads **OFF**, the outputs read *NO CLOCK* and send nothing — click **SWITCH ON**.
4. In **Settings › TRANSPORT** switch **TC CHASE** on for LightAct, so StruKture's OSC play / pause never fights the timecode.

**A — Art-Net timecode (nothing to install)**

1. StruKture: **Settings › TIMECODE › ART-NET TIMECODE OUT › Art-Net timecode out** on. **Send to**: *This computer · 127.0.0.1* when LightAct runs on this computer, otherwise the LightAct computer's IP (or *Everyone on* the show network).
2. LightAct: **Project settings › DMX › NIC** = *localhost* on the same computer, or the show-network adapter on another one. LightAct hears Art-Net only on that adapter.
3. LightAct: **Tools › DMX In › Art-Net › Enabled**. Press play in StruKture: the timecode appears under **Timecode inputs** — create a reference to keep it.
4. LightAct: the timeline group's **Source** = *(Art-Net TC)*.
5. If Windows asks whether StruKture may use the network, allow it on private networks.

**B — MTC (MIDI timecode)**

*Windows* — Windows has no virtual MIDI port of its own yet, so StruKture uses one loopMIDI makes:

1. Install **loopMIDI** (free, from tobias-erichsen.de) and open it.
2. In **New port-name** type `StruKture MTC` exactly, then click **+**. The port appears in the list.
3. Keep loopMIDI running — the port exists only while it runs (loopMIDI remembers it and makes it again the next time it starts).
4. **Restart LightAct** if it was open: it lists MIDI ports only when it starts.

*Mac* — nothing to install: StruKture makes the **StruKture MTC** port itself while it runs.

Then, on both:

1. StruKture: **Settings › TIMECODE › MTC OUT › MTC output** = **StruKture MTC**. The **MTC out** line reads SENDING once you press play.
2. LightAct: **Devices › MIDI Receiver** on *StruKture MTC*, **Receive** on. The timecode shows at the bottom of its Data section.
3. LightAct: the timeline group's **Source** = that MIDI Receiver.

**C — LTC (audio timecode)**

LTC is a loud buzz. On one computer it goes into **Strukture TC Out**, a virtual cable nobody hears; on two computers, an audio cable from a spare output to the other computer's audio input.

*Windows* — StruKture uses VB-Audio's free virtual cable:

1. Download **VB-CABLE** (vb-audio.com), unzip it, right-click **VBCABLE_Setup_x64.exe › Run as administrator › Install Driver**, then restart Windows.
2. **Your sound may stop after the install**: VB-CABLE makes itself the Windows default output. Open **Windows Settings › System › Sound** and set **Output** back to your speakers or interface. (StruKture's **Settings › AUDIO › Output device** row warns while the music goes into the cable.)
3. Still in **Sound**, rename the cable so you know it at a glance (optional — StruKture finds it either way). Click the output *Speakers (VB-Audio Virtual Cable)* › **Rename** › `Strukture TC Out`. Under **Input**, click *CABLE Output (VB-Audio Virtual Cable)* › **Rename** › `Strukture TC In`. Leave *CABLE In 16 Ch* alone.
4. StruKture: **Settings › TIMECODE › LTC OUT › LTC out** on. The **Strukture TC Out** row says *found*: click **→ SEND LTC TO STRUKTURE TC OUT**.
5. LightAct: **Devices › Audio Input** on **Strukture TC In** (*CABLE Output* if you did not rename it), **Receive** and **Parse LTC** on. Its Rate readout shows the LTC rate once you press play. An app that uses Windows' older audio names may list the cable's input as *Strukture TC Out (VB-Audio Virt…)* instead — an input with *VB-Audio* in its name is the cable's input side.
6. LightAct: the timeline group's **Source** = that Audio Input.

*Mac* — StruKture brings its own cable:

1. StruKture: **Settings › TIMECODE › LTC OUT › LTC out** on, then **⤓ INSTALL STRUKTURE TC OUT**. macOS asks for your password once; all sound stops for a second while Core Audio reloads. StruKture then sends LTC to it.
2. The app that follows: its audio input = **StruKture TC Out**, with its LTC reading on.

*Two computers* — **LTC device** = a spare output of your interface (or **LTC channel** = a spare channel, 3 and up), cabled to the LightAct computer's audio input; LightAct reads that input as in step 5.

**Check it works**

- StruKture's TIMECODE panel: each output's tile reads **ON** while playing, with the timecode it sends in big digits (ARMED = waiting for play, NO CLOCK = the SHOW CLOCK tile is off, ERROR = hover it for why). **Settings › TIMECODE › Sending now** shows the timecode going out. On each output's tile sit two dots — IN SYNC and 100 % SPEED — both green while it plays in step with the music; amber settles by itself after a play or a seek, red says what is wrong when you hover it. They see StruKture's side only: compare the receiver's display with the readout once ([the OUT line's dots](#the-out-lines-dots--in-sync-and-100--speed)).
- LightAct shows the same timecode as StruKture's SMPTE readout, 2–3 frames behind it — that is LightAct's decode time, and normal. To line LightAct's display up with the readout, click **↧ LEAD = READOUT** in Settings › TIMECODE › LTC OUT.
- Press play, pause and seek in StruKture and switch songs: the LightAct timeline follows. While StruKture stands, **HOLD** (the default) keeps sending the stopped frame, so LightAct holds it.

**When it does not work**

- **A loud buzz from the speakers** — LTC is on the music's output. Pick **Strukture TC Out** (one computer) or a spare output / channel as the LTC device. The **LTC out** line warns while LTC shares the music's speakers.
- **No sound at all since installing VB-CABLE** — Windows made the cable its default output: Windows › Sound › Output → your speakers.
- **LightAct has no *Strukture TC In*** — it may show the cable's input under an older name: *CABLE Output*, or *Strukture TC Out (VB-Audio Virt…)*. Any input with *VB-Audio* in its name is the one.
- **MTC out says *No "StruKture MTC" port*** — make the port in loopMIDI (B, step 2) and keep loopMIDI running.
- **LightAct does not list StruKture MTC** — make the port first, then restart LightAct.
- **An output says *NO CLOCK*** — TIMECODE panel: **SWITCH ON** on the SHOW CLOCK tile.
- **LightAct shows timecode but the timeline does not move** — the group's **Source** must be that input, the timeline needs a synced section (Timeline › Properties › Syncing: *Start TC*, *Engaged*), and a manual play or pause in LightAct makes it *Ignoring TC* until the timecode jumps — keep TC CHASE on.
- **LightAct is off by whole seconds or hours** — the song's TC offset and LightAct's *Start TC* disagree, or the frame rates differ.
- **Art-Net never arrives** — LightAct's DMX NIC and StruKture's Send to must match (*localhost* ↔ *127.0.0.1*); allow StruKture through the Windows firewall.
- **Mac: StruKture TC Out does not appear after installing** — **↻ RE-SCAN AUDIO OUTPUTS**, or restart the Mac.
- **The LTC went quiet after unplugging an interface** — on purpose: it never falls back to the speakers. Plug the interface back in and LTC carries on.
- **IN SYNC amber, *steps every N s*** — TEMPO, or DECK SYNC's pitch, is off ×1.00: MTC, Art-Net timecode and the Mac's LTC run at ×1.00 and jump to catch up. TEMPO back to ×1.00; with the DJ's pitch it is the price of MTC / Art-Net — give the follower the LTC from this page (Windows), which follows smoothly.
- **IN SYNC amber, *DECK SYNC re-seeks every N s*** — PITCH is off while the DJ's deck is not at 0 %, so the music drifts off it: switch PITCH on in DECK SYNC. The hover says so only when that drift is quick enough to make re-seeks that often (at +0.10 % it takes 40 s to drift a frame off). Otherwise (PITCH on, the deck at 0 %, or re-seeks far quicker than that drift could make them) the re-seeks are the DJ's own jumps on the deck — a loop, a hot cue, a search — and the hover says so; each one is a DECK SYNC line in the LOG. *TC FOLLOW re-seeks every N s* is TEMPO off ×1.00, or the incoming clock jumping (its sender locating or looping).
- **IN SYNC red, *re-aligned* again and again** — on Windows LTC is on another audio device than the music, and the two clocks drift apart: put LTC on the music's interface (a spare channel), or send Art-Net / MTC.
- **IN SYNC red, *device gone* or *device stopped*** — the LTC interface was unplugged or stopped taking audio. Plug it back in, or pick it again in Settings › TIMECODE › LTC OUT. Windows says when a device leaves; StruKture cannot hear what actually comes out.

#### StruKture is the clock — LTC, MTC and Art-Net timecode out [0.38.0]

StruKture can be the show's clock for LightAct, a lighting console or a media server, on any or all of three protocols at once. Every one carries the same time: the song position plus the song's TC offset, at the project frame rate, lined up with the music as you hear it.

1. Set every song's TC offset (set list **⋯ › Set TC offset**) and pick **Settings › TIMECODE › Frame rate** — the rate the receiver expects. Generators run at it (a Generator row's rate picker changes it too).
2. The show clock runs — TIMECODE's **SHOW CLOCK** tile, a Generator engine (new projects have ENG 1, and an output switched on from its tile makes sure of it). It mirrors the transport; MTC and Art-Net go out from it.
3. Switch on the outputs you need under **Settings › TIMECODE › TIMECODE OUT**:
   - **LTC OUT** — **LTC out** on, an **LTC device** (an output of this machine cabled to the receiver's audio input, or the same output as the music on its own **LTC channel**), **LTC source** AUTO (the file's timecode side when a song has one, generated LTC for every other song), FILE or GENERATE, and **LTC level** (−10 dBFS peak by default: loud enough to read, never clipping the receiver's input). LTC is a loud buzz: keep it off the speakers the song plays on. For a receiver on the same computer send it into **Strukture TC Out**, a virtual cable (below) — or carry the clock silently over Art-Net / MTC instead; on a show rig, another interface output or a spare channel (3 and up). The **LTC out** status line warns while LTC shares the music's output. On a Mac the LTC comes from StruKture's own audio engine [0.38.1]: it is always generated from the show clock (the Generator MTC and Art-Net carry), into any output of the Mac.
   - **MTC OUT** — a MIDI output. For a receiver on the same computer pick **StruKture MTC** [0.38.1]: on a Mac it is StruKture's own MIDI port — every app on the Mac lists "StruKture MTC" as a MIDI input, nothing to install; on Windows it is the loopMIDI port of that name (loopMIDI: New port-name *StruKture MTC*, **+**, keep loopMIDI running). Windows gets StruKture's own port once Microsoft ships its new MIDI API in Windows. MTC goes out as quarter frames, four a frame, each cycle carrying one frame, with a Full Frame on every play, stop and seek.
   - **ART-NET TIMECODE OUT** — **Art-Net timecode out** on and **Send to**: *This computer · 127.0.0.1* for a receiver on this machine, the receiver's IP (or its network's broadcast) on another one. One ArtTimeCode packet a frame, its type naming the rate (24 Film, 25 EBU, 29.97 DF, 30 SMPTE).
4. **When the transport stops**: **HOLD** (the default) keeps every output sending the frame the playhead stands on, so the receiver holds that frame and follows a paused scrub; **SILENT** stops sending (one locate on a seek), and the receiver does what it does when timecode stops.
5. On play every output starts the moment the music is *heard* — an audio device waking up can take a few hundred milliseconds, and the held frame bridges it — so the first frames already line up. **Timecode lead** starts every output that much earlier than the music as heard, to cover the receiver's decode and render time. **Sending now** and each output's status line show what goes out; the TIMECODE panel's **OUT** line shows the same at a glance.
6. If the receiver is also a TRANSPORT app, switch its **TC CHASE** on so no OSC play / pause reaches a timeline that chases timecode.
7. Press play, pause and seek in StruKture, switch songs, and watch the receiver follow.

Only the first switched-on Generator carries MTC / Art-Net, so a rig never gets two streams. 29.97 NDF and 23.976 have no Art-Net or MTC type of their own: they go out as 29.97 DF and 24, so pick a rate both sides share.

#### The OUT line's dots — IN SYNC and 100 % SPEED

From 0.40.0 each output in the TIMECODE panel has two dots — from 0.59.0 on its tile (**LTC OUT**, **MTC OUT**, **ART-NET OUT**), before that after its chip on the OUT line; hover one for what it found.

- **IN SYNC** — the output carries the music's position (as heard, plus the Timecode lead and the song's TC offset) within 40 ms — about a frame, the step StruKture's own drift corrections take. It sees StruKture's side only: whether the receiver gets it, or reads it at the same frame rate and offset, it cannot tell — so a green reads *in step*. With an input engine locked on StruKture's own output (the timecode cabled back in) it measures at that input and reads *in sync · at the input*, on the same 40 ms — never with an engine FOLLOW or Auto-play chases, which reads the house clock, and never past StruKture's own side when that is the one further than 40 ms off. MTC, Art-Net timecode and the Mac's LTC run on one Generator, so their dots agree unless one stops sending; LTC on Windows is the page's own.
- **100 % SPEED** — the output runs at ×1.00, real time. 29.97 NDF and 23.976 count 0.1 % slow by definition, which is real time too.

| Dot | Means |
|---|---|
| green, round | in step |
| amber | *starting*, *locating*, *not measured* — settles by itself after a play, a seek, a loop or a song change |
| amber, a half-filled ring | *steps every N s*, *DECK SYNC re-seeks every N s*, *TC FOLLOW re-seeks every N s* — stays while the speed is off, or while DECK SYNC / TC FOLLOW keeps seeking the music back |
| red, square | stays at least a second: *N ms off*, *re-aligned*, *skipped ahead*, *not running*, *nothing sent*, *device gone*, *device stopped*, *engine slow*, *holds another frame*, an error |
| hollow | nothing goes out by design — SILENT while stopped, SPEED while stopped |
| grey | the output is off, or no Generator is switched on |

Stopped, HOLD's IN SYNC is green when the held frame is the playhead's. Your own jumps — play, seek, loop, a song change, a Timecode lead slider until it rests — read amber *locating*; only a jump nobody asked for reads red. An output that sends nothing of the music or cannot be timed — *not running*, *not playing*, *silent*, *engine slow* — reads red even while the speed is off or the re-seeks run: it never reads as one that steps.

**TEMPO off ×1.00, or the DJ's pitch** (DECK SYNC with PITCH): SPEED reads red — amber for the page's LTC, which carries the pitch. MTC, Art-Net timecode and the Mac's LTC step to catch up, so their IN SYNC reads amber *steps every N s*; LTC on Windows follows smoothly, so its IN SYNC stays green.

A re-alignment or a skip ahead, the start of steps or re-seeks, an output out of sync for two seconds (and back in sync), and an LTC device that goes and comes back each write a LOG line under `timecode`. Steps get one line while they last, never one a step; steps that were over before any line said so are named by count. The re-seeks line gives the why that holds however they come — PITCH off is named when the deck's pitch alone makes the music drift off it — and the dot reads the re-seeks live. Nothing is written while the window is hidden, but for the Generator's re-alignments and its steps at a speed off ×1.00: StruKture moves the clock then too. The re-alignments are named as they come; the steps once for the hidden stretch, with a note that the LOG cannot see them stop. Both are named for the outputs switched on then, none while every output is off. SHOW CHECK's TIMECODE area warns about an output that is not in sync with the music or keeps re-aligning — an output another check already reports as not going out is left to that check, the others are still named — and about DECK SYNC's pitch making MTC / Art-Net step or PITCH off making every output jump. A model reads the dots with `get_timecode_health`.

#### Strukture TC Out — LTC to an app on this computer, never to the speakers [0.38.1]

**Strukture TC Out** is a virtual audio cable: what StruKture plays into it comes out of its input side, where the app that follows (LightAct's Audio Input) reads it, and nobody hears it. Settings › TIMECODE › LTC OUT shows whether this computer has one and sends LTC to it in one click.

- **Mac** — StruKture carries its own: **⤓ INSTALL STRUKTURE TC OUT** asks for your password once, puts it in /Library/Audio/Plug-Ins/HAL and restarts Core Audio (all sound stops for a second), then sends LTC to it. It has two channels, plays at the rate it is asked for and never becomes the Mac's default output. In LightAct (or any app) pick **StruKture TC Out** as the audio input. **↻ RE-SCAN AUDIO OUTPUTS** reads the outputs again after plugging something in. If the LTC device goes away (an interface unplugged) the LTC goes silent — never to the speakers — and comes back on that device when it is back. To remove it, delete StruKtureTC.driver from /Library/Audio/Plug-Ins/HAL and restart the Mac.
- **Windows** — install VB-Audio's free **VB-CABLE** (vb-audio.com; run its setup as administrator, then restart). Installing it makes it the Windows default output — set Windows › Sound › Output back to your speakers (StruKture's Output device row warns while the music goes into the cable). In Windows › Sound rename its output (*Speakers, VB-Audio Virtual Cable*) to **Strukture TC Out** and its input (*CABLE Output*) to **Strukture TC In**: StruKture finds it by either name, and **→ SEND LTC TO …** makes it the LTC device. In LightAct pick **Strukture TC In** (or *CABLE Output*) as the Audio Input.

#### LightAct follows StruKture

LightAct (4.16) takes all three. In each case a **timeline group's Source** picks the input, and every timeline in the group syncs to it in its synced sections (Timeline › Properties › Syncing: *Start TC* per section, *Engaged*).

- **LTC** — StruKture: LTC OUT on, its device cabled into the LightAct machine's audio input — or, on one machine, LTC device = **Strukture TC Out** and LightAct's input = its other side (StruKture TC Out on a Mac, Strukture TC In / CABLE Output on Windows). LightAct: Devices › **Audio Input** node on that input, **Receive** and **Parse LTC** on; its Rate readout shows the LTC rate and its volume control trims the level. LightAct confirms a jump over a few frames before it follows it.
- **MTC** — StruKture: MTC output = **StruKture MTC** (on Windows make the loopMIDI port before starting LightAct: it lists MIDI ports when it starts). LightAct: Devices › **MIDI Receiver** on that port, **Receive** on — it reads the quarter frames ("MTC short messages"); the timecode shows at the bottom of its Data section.
- **Art-Net timecode** — LightAct hears Art-Net only on the adapter its **Project settings › DMX › NIC** names. On one machine: NIC = localhost and StruKture's Send to = *This computer · 127.0.0.1*; on two: NIC = the show-network adapter and Send to = the LightAct machine's IP. Then **Tools › DMX In › Art-Net › Enabled**; the timecode appears under **Timecode inputs** (create a reference to keep it) and in a group's Source as "(Art-Net TC)".

LightAct marks a timecode stale when packets stop, and after its grace period (2 s by default) applies the timeline's **On no TC** behaviour — HOLD keeps it fed while StruKture is stopped. A manual play, pause or cue on a chasing timeline makes it *Ignoring TC* until the timecode jumps: keep TC CHASE on for LightAct in Settings › TRANSPORT.

#### Follow live house LTC from an interface

1. Give each song its TC offset. Its range begins at that offset and lasts to its duration or the next song's offset, whichever comes first. Ensure the intended song covers the incoming clock.
2. Put LTC alone on one interface input. Do not mix music and LTC into that channel. In **Settings › AUDIO** select the interface and enough Input channels to include it.
3. In **Settings › TIMECODE › LTC input channel**, leave **auto** to inspect all captured inputs, or choose a specific numbered input to pin it.
4. In TIMECODE use **+ ADD INPUT › LTC (audio in)**, set the rate on its tile to the source's expected rate, and press FOLLOW. StruKture starts capture if needed; REALTIME CAPTURE and LTC use the same input stream.
5. Start the source. Confirm **LOCKED**, the correct input number, an advancing show-clock readout and a healthy LTC LEVEL. The appropriate song should become active and stay on that clock. **SET TRACKER** shows the active and next song against it. From 0.59.0 its header also shows the set's own clocks: the time of day, how much of the set is left (what remains of the song that plays plus every song after it; fillers and songs with no audio have no length to count), and when the set ends if it runs straight through.
6. Stop and restart the source to test its pause/resume behavior. Pausing StruKture by hand holds the chase; play resumes it. Check a source jump into another song's range too.

Set the engine's rate to the incoming rate. The LTC status reports its measured rate, and a mismatch produces a warning. Aim for roughly **20–50%** on its level readout. Under 5% reports LOW LEVEL; reduce clipping/distortion if the input is excessively hot. **NO CAPTURE** means there is no active audio capture. **NO SIGNAL** means capture is running but no readable LTC arrives on the chosen input. A healthy incoming level with unreadable timecode suggests the wrong channel, music mixed into LTC, distorted/weak signal, or an incompatible source setup.

#### Follow MTC or Art-Net timecode

For MTC, select **Settings › TIMECODE › MTC input**, add the input in TIMECODE (**+ ADD INPUT › MTC (MIDI device)**), choose the expected rate and press FOLLOW. This input is independent of a controller selected in Settings › MIDI.

For Art-Net, match **Settings › TIMECODE › Input port** to the sender, add the **Art-Net** input in TIMECODE (**+ ADD INPUT**) and press FOLLOW. The sender must be able to reach this computer's show-network address. Confirm LOCKED and that the incoming clock falls in a song's TC range. Art-Net timecode uses its own protocol settings; a DMX route does not supply it.

**External CHOP** was a placeholder rather than a working input, and **+ ADD INPUT** does not offer it [0.59.0]; a project that has one switched on shows it as an EXT FEED tile — remove it with ✕. Use MTC, LTC, Art-Net, or the DECK SYNC workflow for a verified clock input. StageLinQ and the older protocol-source controls are marked BETA; test them with the actual rig before relying on them.

#### Stereo client files with music on one side and LTC on the other

StruKture checks both channels of an imported/first-activated stereo file for LTC. When it finds timecode on one side it uses the other as music, unless you already chose a music channel, and reads the song's TC offset. Check the LOG for the result. You can manually choose the song's **L / R** music channel and use **⋯ › Read timecode (LTC)** to decode the beginning again.

For normal playback use **Settings › AUDIO › Output channels › MUSIC**, which plays the chosen music side. STEREO plays both file channels, including the timecode side; LEFT or RIGHT puts that side on both music outputs.

To deliver the file's LTC separately:

1. Under **Settings › AUDIO › PLAYBACK**, choose the music output device and MUSIC mode.
2. In **Settings › TIMECODE › LTC OUT** switch **LTC out** on, select its **LTC device**, set **LTC source** to AUTO or FILE, and leave **File timecode side › AUTO** for the side opposite the song's music channel. A song set to stereo has no automatic timecode side; choose LEFT/RIGHT explicitly only when that is the correct LTC channel (or let AUTO generate LTC for it).
3. Cable that output to the external application's/interface's dedicated LTC input. Keep it out of the room's music path.
4. Play and read the **LTC out** status. It should identify the file side, destination and measured output latencies. First use can decode/cache the timecode side; the LOG reports when it is ready.
5. Follow the **What a follower reads** line to account for music output latency and frame decoding. **LEAD = READOUT**, **LEAD = READOUT + 1 FRAME** and **Timecode lead** help line the receiver up. Judge both its display and the visual/audio output you hear and see; decoding/rendering add delay beyond the cable.

For an end-to-end check, cable the timecode output to a spare capture input and decode it with an LTC engine. The status can then report how many milliseconds that input clock is ahead of or behind the playhead.

### NDI VIEWER — see what the video application sends

NDI VIEWER monitors one network video source in the desktop app. It serves a small, rate-capped preview for review; it is not a video output renderer or a recording/export tool.

#### Connect your first source

1. In the media server, camera software or test-pattern tool, enable NDI output and ensure it is actually rendering video.
2. Open **+ PANEL › MONITORING › NDI VIEWER**.
3. If the panel says **NDI runtime not found**, choose **GET NDI TOOLS** to obtain the runtime from NDI's installer, install it on this machine, then **TRY AGAIN**. The panel lists the locations it checked when useful.
4. Choose **SCAN**, then select the source under **SOURCE** and press **CONNECT**.
5. Wait for a picture and **● LIVE** in the status strip. The strip reports source/served size, frame rate, frame sequence and encoded image size.
6. Start with **PROXY**, **480** and **12 FPS** for a lightweight operator view. Choose **30 FPS** for a 30-frame source when inspecting changing timecode or motion, or 60 for a 60-frame source if the machine can serve it.
7. Use **DISCONNECT** when you finish monitoring.

**PROXY** uses the sender's small preview stream. **FULL** receives the original stream and downsizes it locally, which can be sharper and uses the original stream's network bandwidth. Even FULL is displayed as a reduced JPEG preview here. SIZE offers 320, 480, 640 and 960 pixels on the longest side; RATE offers 5, 12, 24, 30 and 60 FPS caps. Stream changes keep the previous picture playing while the new receiver starts.

#### Read connection problems

| What you see | What to check |
|---|---|
| No source found | The sender needs to be running and sending. Another subnet may need NDI Access Manager on this receiving machine. |
| Waiting for sender to accept | Wait: some senders hold a reconnected receiver for several seconds. Pressing CONNECT repeatedly restarts that wait. If it remains after about 20 seconds, check sender operation and network reachability. |
| Connected, waiting for video | The sender accepted the connection but sends no frames; confirm its renderer/output is active. |
| ○ WAITING after a picture | No recent frame has arrived; inspect the sender. The last displayed frame alone does not prove it is still running. |
| Serving fewer frames than the source | Reduce SIZE or RATE to ease JPEG encoding, or use PROXY. |

The viewer receives video for inspection; it does not provide a user-facing audio-monitoring control. MCP's `ndi_sources`, `ndi_connect` and `ndi_frame` inspect the same preview pipeline. NDI runtime downloads are separate from the Demucs/lyrics models in Settings.

## Settings reference

Open Settings with the top-bar gear or **File › Preferences…**. The tabs cover eleven areas. The header's **⛶** expands the dialog to fill the window; **⧉** restores its smaller size. Double-clicking the header does the same. The size is remembered on this device.

Many audio, network, transport and timing choices are saved with the project. Choices such as the home folder, the skin, UI scale, lyrics model preference, plugin configuration and local server settings belong to this computer. When a show moves to another computer, check the hardware and network settings there even if the project opens correctly.

| Settings tab | Use it for | First setup action |
|---|---|---|
| **LOOK** | App version, skin, UI scale and waveform colors | Pick the skin for the room and a readable scale for this display. |
| **AUDIO** | Capture source, playback output and a separate file-LTC output | Verify the output device with one song. |
| **OSC & NETWORK** | OSC destinations, update cadence, realtime broadcasts, DMX, mirroring and network viewer | Enter the receiver's actual host and listening port. |
| **TRANSPORT** | Play, pause, stop, seek, song and tempo messages to other apps | Pick an app preset, set its host/port and test it. |
| **TIMECODE** | TIMECODE OUT (LTC, MTC, Art-Net timecode — StruKture as the clock) and TIMECODE IN (MTC, Art-Net, LTC input) | Match the show's frame rate; switch on the outputs the receiver reads. |
| **MIDI** | MIDI input and output devices | Confirm the device is available before making CC routes. |
| **MCP** | Local connection for an AI assistant and its activity display | Enable the server and copy the configuration shown by this installation. |
| **UNREAL BRIDGE** | The network bridge StruKture Link in Unreal Engine connects to; **📁 REVEAL TEST KIT** opens the plugin and the test kit | Install StruKture Link in the Unreal project, pick the show network, switch it on, copy the bridge token. |
| **BLENDER BRIDGE** [0.72.0] | The link to the StruKture Link add-on in Blender; **📁 REVEAL ADD-ON** opens its zip | Install the zip in Blender once and switch the bridge on. A Blender on another computer also needs the network and the bridge token. |
| **BACKUP** | A second StruKture that copies the show and takes over when this one goes quiet [0.43.0] | On the MAIN switch Backup on and COPY the pair token; on the other computer switch it on and SET TOKEN. |
| **PLUGINS** | Your own programs, and external analysis lanes (AudioSlice, SHOTZ) | Put a shortcut into the Plugins folder; or run AudioSlice, enable its HTTP API and configure the output group. |
| **MODELS & PROJECT** | Stem/lyrics installation, PulseNet, project saving and song library | Complete **INSTALL STEM ENGINE** and verify lyrics models. |

### LOOK

**StruKture** shows the version; **ABOUT STRUKTURE…** opens the full About dialog. Use **COPY VERSION** when reporting a problem so the person helping you knows the app version and build.

**Skin** [0.36.0] sets how the whole app looks — every panel, menu and canvas, the waveforms and the user guide included:

- **DARK** — near-black surfaces and light text, StruKture as it always was: for a dark venue, a booth, a stage at night.
- **MIDDAY** — a plain mid grey with dark text, between DARK and LIGHT: for a lit room or a daytime rehearsal.
- **LIGHT** — near-white surfaces and dark text: for daylight, an office or a bright stage.

The skin changes at once, with nothing to restart, and belongs to this computer — a show opened on another rig keeps that rig's skin. Accent, lane, section and department colours stay the same colours in every skin — a lit button, a note, a lane's meter keep their full colour; where one of them colours text (a lane's name, a section's label), MIDDAY and LIGHT darken it enough to read on grey or white, and a label on a lit button stays dark. What a route, an export or a timecode sends never changes.

**UI scale** fits dense controls to a laptop or high-resolution display. **Ctrl+plus**, **Ctrl+minus** and **Ctrl+0** increase, decrease and reset scale. If a panel feels cramped, also resize its dock or maximize it; changing the scale alone cannot create more panel space.

**Waveform colour scheme** colours every waveform in the app, and they all look the same [0.68.0]: WAVEFORM, the timeline's waveform lane, the overview, the KEYFRAMES music strip, CUE LANES, STEMS, SHOTZ, DECK VIEWER and the BPM editor. Each moment is drawn in one colour, the scheme's low, mid and high blended by how much of each it holds (a kick leans to the low colour, hats to the high): a translucent peak around a solid core, which is how loud it is. Before 0.68.0 only WAVEFORM and DECK VIEWER showed the lows, mids and highs. There are eleven named schemes: **Rekordbox Classic**, **Signal Pink**, **Ice**, **Heat** and **Mono**, plus **Neon**, **Sunset**, **Ocean**, **Ultraviolet**, **Gold** and **Fire & Ice** [0.62.1]. **SECTIONS** [0.62.1] paints each section of the song in that section's own colour, as on the splash page, so a verse, a chorus and a drop can be told apart at a glance. It is redrawn when you add, move or recolour a section. A song with no sections yet stays in Rekordbox Classic, and so does DECK VIEWER, whose player waveforms have no sections. **Ice** and **Heat** have stronger colours, so their lows, mids and highs can be told apart [0.68.0]. Interface accents, lane colours and department colours stay the same, so the same show stays recognisable.

### AUDIO

There are three separate choices to understand:

- **Capture source / Input device** decide what live analysis listens to. **SYSTEM OUTPUT** captures the computer's playback through Windows WASAPI loopback; **HARDWARE INPUT** uses an input device; **DEFAULT INPUT** uses the default input. Confirm the real source with the capture backend status and moving REALTIME meters.
- **Output device / Output channels** decide what the loaded song plays through. Use **REFRESH DEVICES** after connecting an interface. A saved device marked as not found needs attention on this machine.
- **LTC out** (Settings › TIMECODE since 0.38.0) plays LTC to a second output device: the timecode side of a two-channel source file, or LTC generated from the show clock for a song without one. The AUDIO tab shows its status.

For normal music, choose **MUSIC** output channels. MUSIC respects each song's L / ST / R music selection. **STEREO** plays the source file's original left and right channels, so a music/LTC delivery can send LTC into the music output. **LEFT** or **RIGHT** sends the chosen side on both music outputs.

The LTC output's device, channel, source, level and lead live in **Settings › TIMECODE › LTC OUT**; see the TIMECODE tab below.

The tab also exposes **Input channels** (how many inputs the capture opens). Use the actual capture status and device behavior to verify your input. The **Noise gate**, **Sample rate** and **Buffer size** rows earlier versions showed here set nothing — the capture was never gated, and capture and playback run at the audio device's own rate and buffer — and they are gone. To keep noise out of the live lanes, fix it at the source: the input's level and the interface's own gain.

### OSC & NETWORK

A destination is the receiver of your parameter values. Give it a useful name, an actual IP address or resolvable hostname, the UDP port the receiver listens on, and an enabled toggle. The sample addresses in a new project are examples; replace them for your rig.

For software on this same computer, the host is usually **127.0.0.1**. For another computer, use that computer's address on the show network. The ports must agree at both ends. **DETECT NETWORKS** helps identify this computer's network addresses for incoming traffic or a shared viewer; it does not discover every application's listening port.

Each destination can have:

- **ALL LEVEL**, an optional path component for automatically named ALL routes. It helps keep every-song and song-specific addresses at the same depth for a receiver's parser.
- **RATE**, a destination-specific rate from 1–120 Hz. An empty rate follows **Send interval**. More frequent messages do not correct an incorrect beat grid or a wrong receiver address.
- **TIME**, which sends each update as an OSC bundle beginning with `/strukture/time`. It includes the song second represented by the values, beat, bar, playback state, tick counter and the song second currently heard at the speakers.

**Send interval** is the shared cadence used when a destination has no separate rate. **Publish all realtime lanes** enables the optional default realtime OSC broadcasts in addition to explicit ROUTING rows. Use **OSC COMMANDS › OUTGOING** to see the exact addresses, values, types and destinations that leave the app.

**ART-NET DMX OUT** is a separate output configuration. Choose the Art-Net host, port and number of universes. The usual port is **6454**; U1 corresponds to Art-Net 0:0:0. This sends lighting channel values from DMX routes. **Art-Net timecode** is configured under TIMECODE and carries a clock instead of channel levels.

**Mirror every outgoing message** copies outgoing OSC to a second host/port, useful for another StruKture's incoming viewer. **NETWORK VIEWER** provides a browser page of outgoing activity. Use the URL shown for the network your other device can reach; the default viewer port is 47420. If a viewer is unreachable, check the correct interface, address, port and Windows Firewall access.

### TRANSPORT

Transport controls another application's playback; ROUTING controls its parameters. You often need both.

1. Add or enable the app you want to control.
2. Select its address preset and enter its actual host and port.
3. Expand **ADDRESSES** and compare those commands with the receiver's configuration.
4. Enable **PER-SONG** when each song should address its own timeline or layer. Fill in the target values; LightAct's per-song list includes its timeline action table and cue triggers. The fillers are not in that list: they have **FILLER CUES** (below).
5. Use **SEND PLAY TO ENABLED APPS** and **SEND STOP TO ENABLED APPS** to verify the receiver's response.
6. Use **STREAM POSITION** only when the receiver should get continuing song-position messages while playback runs.

**TC CHASE** mutes that app's transport messages and cue triggers while its own timecode input controls it. For LightAct, a transport play command reaching a chasing timeline can make it ignore timecode. Choose who owns the receiver's clock and set TC CHASE accordingly.

**FILLER CUES** [0.58.0], under an app's **▾ ADDRESSES** once the set list has a [filler](#filler-slots--punt-when-a-track-has-no-visuals-0580): a filler sends no play — when one starts, the app gets the address typed for that filler, else with PER-SONG on its own `{song}` address with the filler's value or name (a Notch app: the layer typed for the filler, then its play), else nothing. A field typed in and emptied again sends nothing; **↺** brings the default back. When the filler ends, a typed …/play sends its …/stop; with nothing typed, a PER-SONG app sends its own `{song}` stop. An app an address is typed for in that filler gets no pause or stop of the whole app from the song at the punt, only a stop aimed at the song's own target — but LightAct always gets the song's timeline pause or stop first, since it names that timeline; TC CHASE mutes the PER-SONG defaults, not a typed address. The filler's ⋯ › CUE in SET LIST has the same fields.

A blank command address is not sent. Inspect **OSC COMMANDS › OUTGOING** while testing to check message activity, address, type and destination. Then check the receiving application to verify delivery and the resulting action.

### TIMECODE

From 0.59.0 the TIMECODE panel opens these same rows under its tiles — a click on SHOW CLOCK, an output or an input — so most of this tab is one click from the panel. **TIMECODE OUT** [0.38.0] comes first: **Frame rate** (every timecode StruKture sends, the song TC offsets and the readout), **When the transport stops** (HOLD / SILENT), **Timecode lead** and **Sending now**; then **LTC OUT** (LTC out, **Strukture TC Out** — found, or how to get it — with **→ SEND LTC TO …** [0.38.1], LTC source AUTO / FILE / GENERATE, LTC device, LTC channel, LTC level, File timecode side, its status and the lead shortcuts; on a Mac the native LTC rows instead: ⤓ INSTALL STRUKTURE TC OUT, the Mac's outputs, ↻ RE-SCAN AUDIO OUTPUTS), **MTC OUT** (MTC output — StruKture MTC first — and its status) and **ART-NET TIMECODE OUT** (Art-Net timecode out, Send to — this computer, an adapter of it, its network's broadcast or everyone — Output host, Output port and its status). The whole workflow, LightAct's side included, is *StruKture is the clock* in the Timecode walkthrough.

**TIMECODE IN** follows: Auto-play, the chase status, **SMPTE in transport** (that clock beside elapsed song time), **MTC input**, the Art-Net **Input port** and **Accept broadcasts**, and LTC (audio in). These clock settings are separate from ROUTING's MIDI CC and DMX outputs. The MTC ports are opened by name or by the system's device id — before 0.38.0 a picked port could fail to open.

For **LTC (audio in)**, choose the capture device under AUDIO and the correct **LTC input channel** here. AUTO scans the capture's available channels; a numbered choice pins one. In TIMECODE, **+ ADD INPUT › LTC (audio in)**, set its rate to match the incoming LTC and wait for **LOCKED**. The native status warns if the detected LTC rate and engine rate disagree.

**Auto-play songs from incoming timecode** enables following for every input. You can also use **FOLLOW** on one input's tile. Each song needs a correct **TC offset**, and its timecode interval must identify it unambiguously. Use SET TRACKER to watch the current and upcoming intervals. If DECK SYNC is driving transport, its follow behavior takes precedence over timecode following.

**DJ PROTOCOLS** points at where DJ decks really connect: **→ DECK SYNC** closes Settings and opens the DECK SYNC panel, where StruKture joins the Pro DJ Link network and the set list follows the decks (the dedicated **DECK SYNC** chapter has its network, matching and FOLLOW workflow). A single deck's playhead as a clock is a TIMECODE input — **+ ADD INPUT › Pro DJ Link** or **StageLinQ** (BETA). The **Pro DJ Link** and **StageLinQ** switches earlier versions showed here drove nothing, and they are gone. Test the exact hardware and network you will use before a show.

### MIDI

Choose the **Input device** for controller input and learn. The selection is shared with the MIDI panel. Choose **Output device** for live MIDI CC routes, then verify the output with an actual route and receiver.

The panel's analysis-derived bass and drum notes can be exported as `.mid` files for another application. The current source does not send those extracted note streams live, and StruKture sends no MIDI clock (the **Send MIDI clock** switch earlier versions showed here never sent one and is gone). Use ROUTING for confirmed live CC output, file export for extracted notes, and TIMECODE's MTC output when you need a verified timecode protocol.

### MCP

MCP gives an AI assistant a connection to the currently running show. It is separate from the audio models downloaded by **INSTALL STEM ENGINE**: installing Whisper does not connect an assistant, and enabling MCP does not download a lyrics model.

Enable **MCP server** and look for **RUNNING**. Copy the client-specific configuration shown by your installation rather than substituting someone else's file paths, session token or port. Keep StruKture and the intended project open, then connect your client. The helper uses local discovery to reach the running app.

**Follow the model** opens or selects what the assistant edits, and the LOG comes into view when a model writes. A read never opens the LOG: a model's first read of SHOW CHECK, the decks, the timecode health or a bridge's status opens that panel once, a client polling a read changes nothing on screen after that, and get_guide opens the USER GUIDE at the section a model reads [0.41.0]. The top-bar **MCP** chip and **LOG** make calls visible; **RECENT CALLS** shows the latest activity in Settings. Begin with a read request such as asking for the set list, then a small change you can review and undo. The complete client connection instructions are in [MCP_SETUP.md](MCP_SETUP.md).

The app-side server listens on this machine. What an external assistant sends to its own model service depends on that client; local audio processing and a local MCP endpoint do not make every assistant interaction offline.

**Developer tools in the app** adds tools for development, including code evaluation. It also exposes the training-capture controls intended for local development. Normal show programming does not need that option.

**EARSHOT** [0.46.0]: **Let models hear** gives a connected model the `earshot_*` tools, so it can hear songs, stems, sections and audio files; the **EARSHOT** line says whether earshot and its models are installed, and **⬇ INSTALL EARSHOT** adds them to the stem engine (about 300 MB of packages and 1.1 GB of models, once). It is a setting of this computer, not the project. See [EARSHOT — a model hears the music](#earshot--a-model-hears-the-music-0460).

### UNREAL BRIDGE

**Unreal bridge** switches the bridge on for this computer — with no **Network** picked yet it takes the suggested show adapter, else **THIS COMPUTER ONLY** — and it then starts with StruKture; a start that fails because the adapter is not up or the port is held is tried again every 5 seconds while it is on, and **↻ REFRESH NETWORKS** tries it at once. **Network** is the adapter Unreal reaches StruKture on — StruKture suggests a wired one with no gateway; **ALL ADAPTERS** listens on every network, Wi-Fi and VPNs included; **THIS COMPUTER ONLY** serves an Unreal on this computer. **Port** (TCP 47930 by default) must match StruKture Link's. **Beacon** announces StruKture on UDP 47939 so StruKture Link lists it by name — once a second, every 10 seconds while an Unreal drives the panel; under ALL ADAPTERS only on wired adapters with no gateway. **Allow routed computers** accepts an Unreal reached through a router or VPN; taking it off closes one already paired that way. **Bridge token** (masked; COPY, 👁 SHOW TOKEN for 10 s) is what StruKture Link needs once; **↻ NEW TOKEN** (click twice) makes a new one and unpairs every Unreal; **Set token** restores one StruKture Link already holds. **Status**, **Unreal**, **Reach it at** and **Beacon** say whether it listens, which Unreal is paired and where. **📁 REVEAL TEST KIT** opens `Helpers\unreal`: **StruKtureLink**, the plugin to copy into your Unreal project's `Plugins` folder ([Install StruKture Link in Unreal](#install-strukture-link-in-unreal)), its `INSTALL.md` and `RELEASE_NOTES.md`, and the test kit ([Check the Unreal computer before the plugin](#check-the-unreal-computer-before-the-plugin)). These settings belong to this computer, not the project. See [UNREAL BRIDGE](#unreal-bridge--unreal-engine-follows-your-lanes-over-the-network-0410).

### BLENDER BRIDGE

These settings belong to this computer, not the project [0.72.0]. **Blender bridge** switches the bridge on, and it then starts with StruKture; with no **Network** picked it serves the Blender on this computer. **📁 REVEAL ADD-ON** opens `Helpers\blender` with `StruKture_Link_Blender.zip`, and **→ BLENDER BRIDGE** opens the panel. **Status** and **Blender** say whether it listens and which file is open in Blender.

**A BLENDER ON ANOTHER COMPUTER** is only for that. **Network** is the adapter the other computer reaches StruKture on: **THIS COMPUTER ONLY**, one adapter, or **ALL ADAPTERS**. **Bridge token** (masked; **COPY**, **👁 SHOW TOKEN** for 10 seconds) is pasted once in the other Blender. **↻ NEW TOKEN** (click twice) makes a new one and disconnects every other computer; **Set token** puts back one the other Blender already holds. **Port** is TCP 47980 unless another program has it. **Beacon** announces StruKture on UDP 47989, so the other Blender finds this computer by itself. **Allow routed computers** accepts a Blender reached through a router or a VPN. **Reach it at** and the second **Beacon** row show the address and what is announced; **↻ REFRESH NETWORKS** reads the adapters again. See [BLENDER BRIDGE](#blender-bridge--blender-follows-your-lanes-0720).

### SHOTZ BRIDGE

These settings belong to this computer, not the project [0.51.0]. **SHOTZ bridge** switches the bridge on for this computer, and it then starts with StruKture; a start that fails is tried again every 5 seconds, and **↻ REFRESH NETWORKS** tries at once. **Network** is the adapter SHOTZ reaches StruKture on — **THIS COMPUTER ONLY** (the default), an adapter (a wired one with no gateway is *suggested*) or **ALL ADAPTERS**. **Port** is TCP 47970 unless another program has it; SHOTZ needs the same port. **Allow routed computers** accepts a SHOTZ reached through a router or VPN; switching it off closes one already connected that way. **Token** (its last 4 characters; **⧉ COPY TOKEN**, **👁 SHOW TOKEN** for 10 s), **↻ NEW TOKEN** (click twice), **Set token** (a BACKUP pair holds one token) and **⊘ CLEAR LOCKOUTS** follow. **Status**, **SHOTZ** (each SHOTZ connected), **Reach it at** and **Status in** say whether it listens, who is connected, where, and what the FEEDER sent. **📁 REVEAL TEST KIT** opens `Helpers\shotz`. See [SHOTZ BRIDGE](#shotz-bridge--shotz-follows-the-playhead-and-cuts-cameras-0510).

### BACKUP

These settings belong to this computer, not the project [0.43.0]: they live in this computer's own BACKUP file beside the UNREAL BRIDGE's, and a show opened elsewhere never carries them. **Backup** switches BACKUP on for this computer — off on a STANDBY whose LIVE computer is heard is refused (TAKE OVER first, or switch it off on the LIVE computer). **This computer** is MAIN or BACKUP (fixed while paired). **Role** and **Other computer** say what this computer is and which computer it hears — its name, MAIN or BACKUP, LIVE or STANDBY, its version and build, how long ago it was heard, its page rate and its network paths. **TAKE OVER** / **RECLAIM** (two clicks) and the readiness list — under **READY TO TAKE OVER** on a STANDBY, **THE BACKUP** on the LIVE computer — follow. **PAIRING**: **Pair token** (masked; COPY copies it whole, **👁 SHOW TOKEN** shows it for 10 s), **↻ NEW TOKEN** (two clicks), **Set token**, **Network** (**ALL WIRED NETWORKS** suggested, an adapter, or **EVERY ADAPTER**), **Main's address** (on the BACKUP), **Allow routed computers**, **Port** (TCP 47950; the heartbeat takes UDP 9 above it — the ports other parts of StruKture and Unreal Engine use are refused), **Listening** and **Paths**. **THIS COMPUTER**: **Standby audio** (SILENT or LIVE), **Window speed**, **Outputs held**, **Copy** and **Songs**, then the firewall and rig notes, **→ SHOW CHECK › BACKUP**, **→ USER GUIDE › BACKUP** and **↻ REFRESH NETWORKS**. See [BACKUP STRUKTURE](#backup-strukture--a-second-computer-takes-over-0430).

### PLUGINS

The external analyzer integrations are **AudioSlice** and the **SHOTZ plugin** [0.52.0]. Run AudioSlice separately and make sure it hears the intended audio. In its advanced settings, enable the HTTP API and note its port and any token. In StruKture, turn on **AudioSlice lanes**, set **Listen port**, **AudioSlice API port** and **API token**, then press **CONFIGURE AUDIOSLICE**.

**Stereo lanes** requests additional pan/spread signals; configure again after changing it. **REFRESH STATUS** reads the current link. Inspect **AudioSlice**, **Engine** and **Incoming OSC** to tell whether the API works, an output group is configured and packets actually arrive. The **Manual setup** block provides the equivalent output addresses and streams if you configure AudioSlice by hand.

AudioSlice has its own installation and models. StruKture does not download or start that external program through the stem-engine button. Its incoming lanes can be routed beside StruKture's own realtime lanes; they do not replace them.

**SHOTZ lanes** listens for SHOTZ's status on **Listen port** (UDP 9120 by default, applied on Enter; a port another part of StruKture uses is refused) and over the SHOTZ BRIDGE [0.52.0]. **Camera lanes up to CAM**, **Preview lanes**, **Same song only**, **Live cuts only**, **Ramp before a cut (s)** and **Keep routes running while paused** shape the lanes; the **SHOTZ** line says what arrives and by which path. See [SHOTZ plugin](#shotz-plugin--camera-cuts-drive-your-looks-0520).

**YOUR PROGRAMS**, at the top of the page, opens tools of your own from StruKture [0.65.3]. Press **OPEN PLUGINS FOLDER** (`Documents\StruKture\Plugins`, made the first time), put a shortcut to a program into it, and come back: the program has a row, named like the shortcut, and **OPEN** starts it as a double-click would. To take one off the list, delete its shortcut. StruKture only opens these programs: it sends them nothing, and they stay open when you close it. The list belongs to this computer, so no project carries it. Windows only.

### WEB REMOTE

These settings belong to this computer, not the project [0.44.0]. **Web remote** switches the phone page on; it starts with StruKture while on. **Network** is the adapter phones reach it on (**ALL ADAPTERS**, **THIS COMPUTER ONLY**, or one adapter); **Port** is TCP 47440 unless another program has it (the ports other parts of StruKture use are refused); **Phones may** is **VIEW ONLY** or **CONTROL**; **Allow routed phones** accepts a phone outside the adapter's subnet. **Status**, **Open on the phone**, **PIN** (hidden; **👁 SHOW PIN** for 30 s, **↻ NEW PIN**), **Phones** (each paired phone, its address and when it was last seen) and **✕ FORGET PHONES** (two clicks) follow. **PHONE ALERTS**: **Phone alerts**, **Alert server**, **Topic** (**⚄ MAKE TOPIC**), **Access token**, what alerts you, and **🔔 SEND TEST**. See [WEB REMOTE](#web-remote--a-phone-shows-and-runs-the-show-0440).

### MODELS & PROJECT

Use the [first chapter](#1-install-and-download-the-models) for the full model setup. This tab also gives you:

- **Stems made by** [0.67.0], once DeFormer is installed: Demucs, or DeFormer's medium or small model, for the next **Create stems**. See [DeFormer](#deformer--other-opens-into-its-instruments-0670).
- **StruKture home**, **REVEAL HOME FOLDER** and **REVEAL SONG LIBRARY** to find the device's data locations.
- **Current project** and SAVE / SAVE AS / OPEN / NEW controls to manage the `.struk` file.
- **Autosave**, normally on, to save the project after an edit burst.
- **Songs kept decoded**, with choices 2, 4, 8, 12 or the whole set; the default is **8**. A higher count improves readiness for rapid song or timecode jumps at the cost of memory.
- **Undo depth**, from 20–200 steps, to choose how much edit history to retain during work.
- **Songs on this device** to see the local song-library count. The same audio fingerprint restores its song work when added to another set.

**RESET DEFAULTS** resets the project's settings immediately. It is not a model download or repair action. Save the show first if you need to preserve its network and device configuration.

## Show preparation checklist

### SHOW CHECK — is the show ready?

While a show is open, the **SHOW** chip in the top bar, after READY / ANALYZED, is StruKture's verdict on it [0.39.0]. SHOW CHECK only reads — it never changes the show:

- **SHOW · CHECKING…** — the first look at a show that has just opened.
- **SHOW · OK** (green) — nothing that this show uses needs you.
- **SHOW · NEEDS ATTENTION · n** (amber; **SHOW · ATTENTION · n** on a window under 1440 px wide) — n WARNINGs: the show runs, but something may not go out the way you built it.
- **SHOW · NOT READY · n** (red) — n PROBLEMs: something goes wrong on stage if you start now.

Hover the chip for the first findings; click it for the **SHOW CHECK** panel (also **+ PANEL › MONITORING**). The panel's caption says when it last checked, and its **GUIDE** button opens this page.

**Reading the panel.** The banner on top repeats the verdict. Below it come the areas — BACKUP [0.43.0] (only while BACKUP is on), PROJECT, SONGS, PLAYBACK, TIMECODE, ROUTING, OUTPUTS, DECKS & LIVE, INTEGRATIONS, MCP — the worst first, and only those with something to say. Each finding says how bad it is, what goes wrong on stage in plain words, the songs, routes or engines it is about, since when, and has a button that takes you to the fix:

- **PROBLEM** — it goes wrong on stage. The show is NOT READY until it is fixed.
- **WARNING** — the show runs, but not quite as you built it. With no PROBLEM, the chip reads NEEDS ATTENTION.
- **NOTE** — worth knowing; it never changes the verdict. FOLLOW waiting for the house clock to roll, or learned controls waiting for **START MIDI**, are NOTEs.

Each song, route or engine a finding names is a button of its own — it opens that song in SET LIST, flashes that route in ROUTING, and so on; **+N MORE** shows the rest.

**The fix buttons.** Most open the place where the fix is: a Settings tab, a panel, a song's TC OFFSET field in SET LIST, a route's row in ROUTING, the LOG filtered to the reason. Some fix it on the spot, doing exactly what the matching control elsewhere in the app does: **LOOP OFF**, **FULL MIX** (STEMS; LISTEN OFF before 0.59.0), **TEMPO ×1.00**, **CANCEL LEARN**, **START MIDI**, **SWITCH ON A GENERATOR**, **RE-OPEN MTC PORT**, **SEND LTC TO …**, **LTC SOURCE AUTO**, **OUTPUT CHANNELS: MUSIC**, **LOAD NOW**, **RELINK…**, **START CAPTURE**, **RETRY DECK SYNC**, **ADAPTER AUTO**, **CONNECT**, **LIVE ON**, **ANALYZE ALL**, **SAVE NOW**, **SAVE AS…** and **SHOW FOLDER** (a folder on a full drive, or of a `song.json` the library cannot read, in File Explorer / Finder). A button does only what it says, and nothing when the finding has already gone. Those that would restart the music, make another song the active one, re-open the DJ network or start a heavy job wait until the transport is stopped — while it plays the button is disabled, and its hover card says why. BLACKOUT is never released for you: SHOW CHECK opens PERFORM, where it was pressed.

**What it looks at.** Only what this show uses: a timecode output you switched on, routes you made, DECK SYNC when it is on, Arena when a song has Arena clips. A feature the show does not use is not judged. A new project reads OK — its example routes are not judged; change one and it is checked like any other. When the verdict is OK, the panel lists what it looked at, area by area, under **Checked:**.

**When.** Every 30 s, after every fix, when a show opens and when you press **CHECK NOW**; opening the panel checks again when the last full check is more than a minute old. CHECK NOW also does the slower reads: each song's file on disk (while the transport is stopped), the names of the output devices, the song library and the ESSENTIA analyses. While the window is minimised SHOW CHECK waits, and it looks again a few seconds after the window comes back. The free space of the drives the show writes to is read at every check, in the background — a sleeping or network drive never holds the show up.

**Things that settle.** Joining the DJ network, a device coming up or a song loading take a moment. A finding like that waits a few seconds before it counts — meanwhile it is listed under **BEING CONFIRMED** and does not change the chip — and it clears the moment it is fixed. DECK SYNC's *sees no players* stays a few seconds longer, because players come and go on the network.

**ACKNOWLEDGE.** A WARNING you mean — a TEMPO you chose, a destination a router reaches — can be acknowledged for tonight: it stops counting toward the verdict until it changes (another song, route or port, or it becomes a PROBLEM) or StruKture restarts. It moves to **ACKNOWLEDGED**, where **UNDO** counts it again. It is never saved with the show, and opening another show clears it. A **PROBLEM** cannot be acknowledged, so NOT READY is never hidden.

**NOT CHECKED.** What applies to this show but could not be judged right now, and why — MIDI not started yet, the LightAct project not read this session, the output device names not readable yet, song files on disk not looked at yet, the host not answering in time. Most say what to do, often **CHECK NOW**. NOT CHECKED never counts as OK: a finding that already counted keeps counting while its check cannot run — the window minimised, a read that did not answer — marked *Not checked again this time*, until a check sees it gone.

**In the LOG.** When what counts changes, SHOW CHECK writes one line under `show check` — a warning when something new needs you, an info line when things clear (a first OK after StruKture starts writes nothing). It is never an error, so the ERR pill does not count it. Every fix button, ACKNOWLEDGE and UNDO writes a line too.

**What it cannot see.** A receiver that is switched off (OSC and Art-Net get no answer back), the speakers themselves, an MTC port error while the transport is stopped with SILENT, an analysis that a music-channel change made stale on a song you have not played since, dropouts in the music's own audio output (its audio engine reports none — a busy computer and StruKture's pauses are the signs), whether a receiver reads StruKture's timecode at the same frame rate and offset; on a Mac, a StruKture window behind other apps may be slowed by macOS (App Nap) — keep it in front during the show. It does not replace a rehearsal on the real rig.

| Area | What SHOW CHECK looks for |
|---|---|
| BACKUP [0.43.0] | two computers LIVE or none; different versions; a STANDBY that would not take over now, or did not when the LIVE computer went quiet; the other computer not heard; a copy behind the show; not paired; not listening (a port, an adapter, a Public network); a STANDBY page that runs slowly; a takeover that happened; nothing on the show network to tell a dead LIVE computer from a broken link; outputs on this computer's own cables; songs with an analysis of their own on the BACKUP; this computer STANDBY. Read [BACKUP STRUKTURE](#backup-strukture--a-second-computer-takes-over-0430) |
| PROJECT | a save that failed; unsaved changes with Autosave off; an empty set list; a drive the show writes to almost full or not connected |
| SONGS | the highlighted song not being the one that plays; NO AUDIO; a song file gone since the show opened; songs that will analyse when they start; a `song.json` in the song library that cannot be read, and the songs it holds back; lyrics not timed to the voice, with TIME TO VOICE for each [0.48.2]; a filler that would change nothing — no route of its own, no keyed lane a route reads, no TRANSPORT cue, no MOODS [0.58.0] |
| PLAYBACK | LOOP, a STEMS S or M, BLACKOUT or MIDI learn left on; TEMPO not at ×1.00; the music going into a virtual audio cable or to a device that is gone; Output channels that send a timecode side to the PA; learned MIDI controls not listening; the computer's processors busy most of the last minute |
| TIMECODE | timecode out with no Generator; the MTC port missing or closed; Art-Net timecode with no address or failing; LTC on the music's speakers, on a missing device, or silent during some songs; TC offsets missing, invalid, shared or overlapping; timecode in that cannot open, is too quiet or at another rate; two clocks driving the playhead; StruKture's own timecode coming back into its input; FOLLOW still waiting for the house clock; a timecode output that is not in sync with the music, or keeps re-aligning; DECK SYNC's pitch making MTC / Art-Net timecode step, or PITCH off making every output jump |
| ROUTING | OSC routes with no destination or landing on another one; routes that send nothing — or only 0, a STREAM or DMX route whose GATE nothing opens; routes reading DECK SYNC, AudioSlice lanes or lyrics that are off; gated routes on a song not analysed yet, or on a deck playing a track with no beat grid; routes overridden by hand; a filler's routes gated on the song's beat grid, which stay closed while it runs [0.58.0] |
| OUTPUTS | destinations that cannot be reached or are on no network of this computer; bad ports; DMX not going out; MIDI routes with no or the wrong port; MIDI NOTE routes, or CUE OUT's MIDI notes [0.64.0], with no MIDI output; transport apps with a bad host or no addresses; LightAct play addresses that do not match; songs with no sure timeline in the project LightAct has open (read through [LightAct's API](#lightacts-api-see-and-play-each-songs-timeline-0690); information, or a warning when the row is set to API); a row set to API that cannot reach LightAct; StruKture pausing or its engine answering late while the show runs; incoming OSC dropped |
| DECKS & LIVE | DECK SYNC ports, listening, adapter, players, joining and FOLLOW; the audio capture off when something needs it; MIX not hearing; Ableton Link; ESSENTIA LISTEN and songs it has not analysed; gaps in the audio capture; StruKture's audio engine or ESSENTIA LISTEN not keeping up; FOLLOW with FILLER FALLBACK on and no filler in the set list to fall back to (a NOTE) [0.58.0] |
| INTEGRATIONS | Arena not connected, or LIVE off for the song; NOTCH BRIDGE TEST LIVE not read by Notch; the UNREAL BRIDGE not listening (or on a Public network, or its beacon silent), its TEST LIVE not read by Unreal, lanes whose actor Unreal cannot find, and lanes changed after their bake into Unreal; the same four for the BLENDER BRIDGE [0.72.0]; AudioSlice lanes not arriving; OSC COMMANDS › INCOMING not listening |
| MCP | the MCP server on but unreachable; developer tools open to models |

Models read the same verdict with `get_show_check` — see [Models over MCP](#12-models-over-mcp-0100).

#### Machine health

From 0.40.0 SHOW CHECK also watches this computer. Its findings live in PROJECT, PLAYBACK, OUTPUTS and DECKS & LIVE, and each area's **Checked:** line shows the numbers when all is well — `400 GB free on C:`, `CPU 14 %`, `no pauses while the show ran`, `the engine answers in 4 ms`.

| What | WARNING | PROBLEM |
|---|---|---|
| drives | < 10 GB free | < 2 GB, or the drive of the show or the home folder not connected |
| processors | 85 % over the minute, or 95 % for 10 s | 95 % over the minute while the show runs |
| pauses | 3 of a quarter second, or one of half a second, while the show ran — or fewer than 10 frames a second for half the time it ran | two of a second within 30 s, or 10, while StruKture plays the show — not counting your edits, a song loading or SHOW CHECK itself |
| beat gates [0.42.0] | one opening of a [GATE](#beat-gates-0420) sent late after a pause of 100 ms or more, or one opening skipped, while the show ran | — |
| engine | one answer in twenty taking 150 ms, one taking a second, or incoming OSC dropped | 400 ms / 2 s while it runs |
| capture | 2 gaps a minute | 5 while LTC timecode in or MIX starts the songs |
| audio engine | 70 % of its time slot, or LTC OUT broke once | 90 % / three times while it runs |
| ESSENTIA LISTEN | 80 % of real time, or audio dropped | falls behind while ESS· routes play and the show runs |

- **The drives** are the ones the show writes to: the StruKture home folder (each song's record, its stems and caches), the show's file and the system disk. A full or disconnected disk is a PROBLEM even while nothing plays, because saving fails — every change then exists only in this window.
- **"While the show runs"** is ROUTING's streaming. A DJ set streams all night, so pauses you cause by editing, a song loading or SHOW CHECK's own reads are named in the finding and stay a WARNING; after a stop, what happened stays a WARNING for a minute. A pause is your edit when it began within 0.3 s of a click, a release, a key (a held one's repeats too), a wheel step or a drag's move — a zoom, a drag or a held arrow redraws what it edits, and on a heavy KEYFRAMES view that redraw is the pause. Those come every frame while they last, so a pause with another cause while you ride a fader, drag or scroll is called yours as well: it stays a WARNING, the price of never counting your own edits against the show. A click made while StruKture is already paused waits for the pause to end, so it makes neither that pause nor the next one yours. A pause keeps its name however much you do after it.
- **A pause** is StruKture's window stopping for a moment — the computer busy, a heavy edit — however long it lasts: a window frozen for a minute and a computer that slept with StruKture open read the same, because the show sent nothing meanwhile either way. While it is paused, routes without their own RATE send nothing: the lights and video that follow them hold, then jump; FOLLOW reacts late. The music keeps playing. A pause of a second or more while the show runs writes a LOG line under `machine` (`StruKture paused for 1.2 s while the show was running …`). A destination you switch off, set to RATE 0 or retype the host of starts its RATE afresh when it is back — the time it was away is not a pause.
- **The engine** is StruKture's desktop side, which sends every OSC packet and reads the timecode. Late answers make OSC leave late and in bunches, and the timecode readouts lag; the finding says how many of the timecode answers were too slow for timecode out's drift correction (the TIMECODE panel's IN SYNC dot shows it). Answers StruKture's own window held up — while it drew slowly, or was frozen — never count against the engine. While the window draws fewer than 10 frames a second the engine is not measured at all, and that is a WARNING of its own, **StruKture draws slowly while the show runs**: routes without their own RATE then send only once a frame, so the lights and video that follow them step. It and the pauses' warning are acknowledged apart — leaving one for tonight never silences the other.
- **The fix buttons**: **SHOW FOLDER** on a full drive (the show's folder on it in File Explorer / Finder — the home folder's Songs folder holds the stems and caches that take the most room), **SAVE AS…** when the drive of the show is gone, **OPEN SETTINGS › MODELS & PROJECT** to move the StruKture home, **WHY (LOG)** for the pauses, **OPEN OSC COMMANDS** for dropped incoming OSC, **OPEN REALTIME** and **OPEN SETTINGS › AUDIO** for the capture, **OPEN SETTINGS › TIMECODE** for LTC OUT, **OPEN ESSENTIA** / **LISTEN OFF**, and **GUIDE**, which opens this section. The cure is almost always the same: close the programs the show does not need, and leave big edits for between songs.
- **A minimised window** reads these findings NOT CHECKED — the readings pause while it is — and starts over when it comes back. The drives are read in the background at every check, so a sleeping or network disk never holds the show up.
- **What it cannot see**: dropouts in the music's own audio output, other computers, the gaps of macOS's own system-audio capture, and macOS slowing a StruKture window that sits behind other apps (App Nap) — keep it in front during the show.
- **Models** read the numbers behind these findings in `get_show_check`'s `machine` block — CPU, each drive with its free space, the pauses (and how many came from your edits, a song loading or SHOW CHECK, and how long StruKture drew slowly), the engine's answer times, the capture's gaps, LTC OUT's and ESSENTIA's load. Before you trust the limits on a new rig, read it once during a real DJ set.

### Before programming the show

- Install the intended StruKture version on the actual show computer and record the build from About.
- Complete **Settings › MODELS & PROJECT › INSTALL STEM ENGINE**. Confirm **READY**, a lyrics-engine version and installed transcription models, then test separation and lyrics on one song.
- Choose the playback device and MUSIC output channels. Check L / ST / R on any music/LTC files before making stems or lyrics.
- Import the delivered audio with the file/folder pickers, check song names and running order, and relink anything marked **NO AUDIO**.
- Check each song's tempo grid, first downbeat and section boundaries before generating section-based programming.
- Save a project with a clear name and a known location.

### Before rehearsal

- Choose how the show clock is controlled: StruKture playback, an incoming timecode engine, or DECK SYNC. Check the matching workflow with the intended source.
- Check TC offsets, frame rates and song intervals when using timecode. Watch a start, pause, seek and a transition into another song on the receiver.
- Verify every required OSC destination and transport app. Use one route first; inspect OUTGOING and test the actual parameter in the receiving app.
- Check MIDI CC channels and device choices, or DMX universe/channel patches, on the receiving hardware.
- Preview reused moves, templates and generated phrases before applying them. Inspect at least one entrance and exit so ranges and held values behave as intended.
- Review lyrics against the vocal audio. Check that repeated lines and choruses have the intended timing.
- If exporting to LightAct, refresh the saved project, resolve required bindings, export a copy, then open and play that copy in LightAct.
- If using the Resolume timeline, connect to the intended deck, resolve missing targets and deliberately arm LIVE after edits.

### Before the performance

- Open [SHOW CHECK](#show-check--is-the-show-ready) and press **CHECK NOW**. Clear every PROBLEM; fix each WARNING, or ACKNOWLEDGE the ones you mean for tonight.
- Run the show from the actual machine and outputs. Check that songs needed for fast jumps are ready under **Songs kept decoded**.
- Open PERFORM, SET TRACKER, TIMECODE and the relevant monitoring panels. Verify the transport and the external receiver agree.
- Test **PANIC** and **BLACKOUT** on the intended rig so you know their different recovery behavior.
- Save the project and keep an exported `.strukpkg` backup with the assets the receiving computer needs. Include stems if you want to avoid repeating separation there.
- Import that package on the receiving machine as a test when the show will move. Check its audio devices, network destinations and local model environment separately.
- Finish necessary downloads and first jobs before depending on offline operation.
- With a BACKUP computer [0.43.0]: wait for **STANDBY · ARMED** and **LIVE · BACKUP ARMED**, read SHOW CHECK's BACKUP area on both, and [test the takeover](#before-the-show-test-the-takeover) on the real rig. A BACKUP computer is not the `.strukpkg` spare above — keep both.
- At a DJ set [0.58.0]: give the show a [filler](#filler-slots--punt-when-a-track-has-no-visuals-0580) with a look of its own — SHOW CHECK flags one that would change nothing — and punt to it once on the real rig: check what each TRANSPORT app gets, then **↩ SONG**. With DECK SYNC FOLLOW, leave **FILLER** lit, so a track that is not in the set list starts the DEFAULT filler instead of pausing the show.

### When asking for help

Include the app version/build, what you clicked, what you expected, what happened and the relevant LOG entries. For model setup, include **Stem engine**, **Lyrics engine**, selected **Lyrics model**, CPU/GPU status and the last installer output. For a package import, use **COPY REPORT**. For a connection problem, include the protocol, destination host/port, source/address/type and whether OUTGOING or the native status shows activity.

## Glossary

| Term | Meaning in StruKture |
|---|---|
| ACKNOWLEDGE | In SHOW CHECK, leaving a WARNING for tonight: it stops counting toward the verdict until it changes or StruKture restarts. Never saved with the show; a PROBLEM cannot be acknowledged. |
| Analysis | Beat, section, hit and continuous-value information extracted from audio. It is not separated instrument audio. |
| BACKUP | The second computer of a BACKUP STRUKTURE pair [0.43.0] — designated BACKUP, it normally stands by — and Settings › BACKUP, where the pair is set up. Not the `.strukpkg` spare. |
| Band | A chosen frequency region used to follow energy or detect hits. |
| Beat grid | The musical timing reference used by notes, keyframes, generators and phase sources. |
| BEING CONFIRMED | SHOW CHECK findings just seen that wait a few seconds before they count — things that settle by themselves, like joining the DJ network. They never change the verdict meanwhile. |
| BPM marker / tempo map | A timing marker or map for songs whose tempo or beat alignment changes. |
| Cue | A named point in a song, often used for a department's show action. |
| CUE CALLER | The panel that calls the active song's cues [0.45.0]: STANDBY a set number of bars before each, a bar and beat countdown, GO on the cue. |
| Destination | A named host and port to which OSC routes send. |
| EARSHOT | Settings › MCP › EARSHOT [0.46.0]: a connected model hears songs, stems, sections and audio files through earshot (the `earshot_*` tools), on this computer's CPU. Off until you switch it on. |
| DMX universe | A group of 512 lighting channels. StruKture labels U1 as Art-Net 0:0:0. |
| FILLER | A set-list entry that is not a song [0.58.0]: a look — its own routes, KEYFRAMES loops, MOODS and a TRANSPORT cue per app — that loops on the live beat. A click, a learned MIDI button or DECK SYNC's FILLER FALLBACK starts it when a track has no visuals (the punt); it has no song to play, no playhead to move and no loop points. See [FILLER slots](#filler-slots--punt-when-a-track-has-no-visuals-0580). |
| Fingerprint | The audio-file identity used to restore the same song's saved work across sets. |
| GATE | A route's beat gate [0.42.0]: what opens it, how long it stays open (LENGTH, in beats or bars) and how it is sent (STREAM or EDGES). Closed, the route sends exactly 0. |
| Keyframe | A value at a musical time; its following segment defines how the lane changes toward the next key. |
| Lane / track | A stream of analysis, notes or parameter values. The exact kind depends on the panel. |
| LIVE | With BACKUP on, the computer that sends the show's outputs [0.43.0]. |
| LTC | Timecode carried as audio, either in a file channel or from a live audio input. |
| MAIN | The computer of a BACKUP pair that runs the show when both are up [0.43.0]; after a takeover it comes back STANDBY until RECLAIM. |
| Model | Downloaded or bundled data used by an audio-processing engine. An AI assistant connected over MCP is a separate use of the word. |
| manimgx | An open-source animation engine (MIT): MOVE LIBRARY’s Eases, Timing curves and Animations are its rate functions and animation presets [0.58.0]. |
| Mood | A blend of per-track gain, offset or inversion applied to the output of existing keys. |
| Move | A reusable phrase of keyframe programming, placed through a preview. |
| MTC | MIDI timecode, a show-clock protocol distinct from MIDI CC and MIDI beat clock. |
| NOT CHECKED | A SHOW CHECK check that applies to the show but could not run just now, with the reason. It never counts as OK. |
| OSC | Network messages carrying addresses and values to other show applications. |
| OVERRIDE | A value set by hand on a route's live value in ROUTING [0.42.0], sent instead of its source until released. Never saved. |
| Package | A `.strukpkg` containing a project and transferable show assets. |
| Parameter | A control in a receiving application, such as opacity, position, a color component or a choice. |
| PHONE ALERTS | A short push to your phone through ntfy when the show needs a person — SHOW CHECK NOT READY, BACKUP changed hands, timecode lost [0.44.0]. Off until switched on in Settings › WEB REMOTE; the texts never carry a song or project name. |
| Project | A `.struk` holding the set and show configuration; the original audio may remain elsewhere. |
| RECLAIM | TAKE OVER pressed on the MAIN [0.43.0]: it hands the show back to the MAIN at an agreed instant 0.3 s later. |
| RESPONSE | A route's transformation of its source value before output conversion. |
| Route | A connection from a source lane to an OSC address, MIDI CC, MIDI NOTE or DMX channel. |
| SHOW CHECK | StruKture's verdict on the open show — the SHOW chip in the top bar and its panel: OK, NEEDS ATTENTION (warnings) or NOT READY (problems), each finding with its fix. It only reads. |
| Signal Note | A timed note whose velocity and curve produce a control envelope. |
| Snapshot | A saved state of a song's keyframe work for comparison or restoration. |
| SMPTE / TC offset | A show-clock format / the clock value at which a song begins. |
| STANDBY | With BACKUP on, the computer that copies the show and follows the transport with every output held silent, ready to take over [0.43.0]. |
| Stem | A separated audio part, such as VOCALS or BASS. |
| TAKE OVER | Making this computer LIVE by hand [0.43.0] — two clicks; at an agreed instant when the pair is in step, at once (ANYWAY) when it is not. |
| Template | Reusable programming structure applied to songs after preview. |
| Term | A BACKUP pair's count of takeovers [0.43.0]: each takeover starts a new term, and of two computers that both say LIVE the one with the older term stands down. |
| WEB REMOTE | The phone page [0.44.0]: a phone or tablet on the show network shows the clock, the sections, the cues and the decks, and with CONTROL presses PLAY, STOP, BLACKOUT and PANIC. Set up in Settings › WEB REMOTE. |
| Workspace | A remembered arrangement of docked and floating panels. |

## Open-source notices

StruKture is built with the open-source software below, and some of its own code follows other projects' published work. Each entry says what the part does in StruKture, its version and licence, and quotes the notice its licence asks to go with the app. `docs/THIRD_PARTY_NOTICES.md` in StruKture's source has the same list, with where each part lives, and the installer puts it beside StruKture.exe as THIRD_PARTY_NOTICES.txt.

StruKture itself is free software under the GNU AGPL-3.0 (or later); the installer puts its text beside StruKture.exe as LICENSE.txt. Its plugins for other software — StruKture Link for Unreal Engine and for Blender, the TouchDesigner, Notch and disguise pieces — and the Rust and C++ core they share are under the MIT License. Copyright (c) 2026 Cole Emery.

### StruKture.exe: JUCE and the libraries it carries

**JUCE 8.0.4** is the app's framework — the window, audio devices and files, the web view the interface runs in, OSC and MIDI:

> The JUCE Framework — Copyright (c) Raw Material Software Limited
>
> The JUCE Framework modules are dual-licensed under the AGPLv3 (https://www.gnu.org/licenses/agpl-3.0.en.html) and the commercial JUCE licence (https://juce.com/legal/juce-8-licence/).
>
> THE JUCE FRAMEWORK IS PROVIDED "AS IS" WITHOUT ANY WARRANTY, AND ALL WARRANTIES, WHETHER EXPRESSED OR IMPLIED, INCLUDING WARRANTY OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE, ARE DISCLAIMED.

StruKture takes JUCE under the AGPLv3. JUCE carries these libraries into StruKture.exe.

**FLAC** (libFLAC 1.4.3) reads and writes FLAC audio:

> libFLAC - Free Lossless Audio Codec library
>
> Copyright (C) 2000-2009  Josh Coalson
>
> Copyright (C) 2011-2023  Xiph.Org Foundation
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> - Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
>
> - Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
>
> - Neither the name of the Xiph.Org Foundation nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS \`\`AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

**Ogg Vorbis** (libvorbis 1.3.7 and libogg) reads Ogg Vorbis audio:

> Copyright (c) 2002-2020 Xiph.org Foundation
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> - Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
>
> - Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
>
> - Neither the name of the Xiph.org Foundation nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS \`\`AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

**libjpeg 6b** decodes JPEG images, such as album art. This software is based in part on the work of the Independent JPEG Group:

> The authors make NO WARRANTY or representation, either express or implied, with respect to this software, its quality, accuracy, merchantability, or fitness for a particular purpose.  This software is provided "AS IS", and you, its user, assume the entire risk as to its quality and accuracy.
>
> This software is copyright (C) 1991-1998, Thomas G. Lane. All Rights Reserved except as specified below.
>
> Permission is hereby granted to use, copy, modify, and distribute this software (or portions thereof) for any purpose, without fee, subject to these conditions:
>
> (1) If any part of the source code for this software is distributed, then this README file must be included, with this copyright and no-warranty notice unaltered; and any additions, deletions, or changes to the original files must be clearly indicated in accompanying documentation.
>
> (2) If only executable code is distributed, then the accompanying documentation must state that "this software is based in part on the work of the Independent JPEG Group".
>
> (3) Permission for use of this software is granted only if the user accepts full responsibility for any undesirable consequences; the authors accept NO LIABILITY for damages of any kind.
>
> These conditions apply to any software derived from or based on the IJG code, not just to the unmodified library.  If you use our work, you ought to acknowledge us.
>
> Permission is NOT granted for the use of any IJG author's name or company name in advertising or publicity relating to this software or products derived from it.  This software may be referred to only as "the Independent JPEG Group's software".
>
> We specifically permit and encourage the use of this software as the basis of commercial products, provided that all warranty or liability claims are assumed by the product vendor.

**libpng 1.6.37** reads and writes PNG images:

> - Copyright (c) 1995-2019 The PNG Reference Library Authors.
> - Copyright (c) 2018-2019 Cosmin Truta.
> - Copyright (c) 2000-2002, 2004, 2006-2018 Glenn Randers-Pehrson.
> - Copyright (c) 1996-1997 Andreas Dilger.
> - Copyright (c) 1995-1996 Guy Eric Schalnat, Group 42, Inc.
>
> The software is supplied "as is", without warranty of any kind, express or implied, including, without limitation, the warranties of merchantability, fitness for a particular purpose, title, and non-infringement.  In no event shall the Copyright owners, or anyone distributing the software, be liable for any damages or other liability, whether in contract, tort or otherwise, arising from, out of, or in connection with the software, or the use or other dealings in the software, even if advised of the possibility of such damage.
>
> Permission is hereby granted to use, copy, modify, and distribute this software, or portions hereof, for any purpose, without fee, subject to the following restrictions:
>
> 1. The origin of this software must not be misrepresented; you must not claim that you wrote the original software.  If you use this software in a product, an acknowledgment in the product documentation would be appreciated, but is not required.
>
> 2. Altered source versions must be plainly marked as such, and must not be misrepresented as being the original software.
>
> 3. This Copyright notice may not be removed or altered from any source or altered source distribution.

**zlib 1.2.3** compresses and expands data:

> (C) 1995-2004 Jean-loup Gailly and Mark Adler
>
> This software is provided 'as-is', without any express or implied warranty.  In no event will the authors be held liable for any damages arising from the use of this software.
>
> Permission is granted to anyone to use this software for any purpose, including commercial applications, and to alter it and redistribute it freely, subject to the following restrictions:
>
> 1. The origin of this software must not be misrepresented; you must not claim that you wrote the original software. If you use this software in a product, an acknowledgment in the product documentation would be appreciated but is not required.
>
> 2. Altered source versions must be plainly marked as such, and must not be misrepresented as being the original software.
>
> 3. This notice may not be removed or altered from any source distribution.

**HarfBuzz 9.0.0** shapes text:

> HarfBuzz is licensed under the so-called "Old MIT" license.  Details follow. For parts of HarfBuzz that are licensed under different licenses see individual files names COPYING in subdirectories where applicable.
>
> - Copyright © 2010-2022  Google, Inc.
> - Copyright © 2015-2020  Ebrahim Byagowi
> - Copyright © 2019,2020  Facebook, Inc.
> - Copyright © 2012,2015  Mozilla Foundation
> - Copyright © 2011  Codethink Limited
> - Copyright © 2008,2010  Nokia Corporation and/or its subsidiary(-ies)
> - Copyright © 2009  Keith Stribley
> - Copyright © 2011  Martin Hosken and SIL International
> - Copyright © 2007  Chris Wilson
> - Copyright © 2005,2006,2020,2021,2022,2023  Behdad Esfahbod
> - Copyright © 2004,2007,2008,2009,2010,2013,2021,2022,2023  Red Hat, Inc.
> - Copyright © 1998-2005  David Turner and Werner Lemberg
> - Copyright © 2016  Igalia S.L.
> - Copyright © 2022  Matthias Clasen
> - Copyright © 2018,2021  Khaled Hosny
> - Copyright © 2018,2019,2020  Adobe, Inc
> - Copyright © 2013-2015  Alexei Podtelezhnikov
>
> For full copyright notices consult the individual files in the package.
>
> Permission is hereby granted, without written agreement and without license or royalty fees, to use, copy, modify, and distribute this software and its documentation for any purpose, provided that the above copyright notice and the following two paragraphs appear in all copies of this software.
>
> IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE TO ANY PARTY FOR DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS DOCUMENTATION, EVEN IF THE COPYRIGHT HOLDER HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
>
> THE COPYRIGHT HOLDER SPECIFICALLY DISCLAIMS ANY WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS ON AN "AS IS" BASIS, AND THE COPYRIGHT HOLDER HAS NO OBLIGATION TO PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.

**SheenBidi** orders text that runs right to left — Copyright (C) 2014-2022 Muhammad Tayyab Akram, under the Apache License 2.0: its text is under [The Apache License 2.0](#the-apache-license-20).

**The Microsoft WebView2 loader** (WebView2 SDK 1.0.1901.177) starts the Microsoft Edge WebView2 Runtime the interface runs in. The Runtime is Microsoft's own: the installer fetches it from Microsoft when it is missing.

> Copyright (C) Microsoft Corporation. All rights reserved.
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> * Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
>
> * Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
>
> * The name of Microsoft Corporation, or the names of its contributors may not be used to endorse or promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### StruKture.exe: sync, analysis and the core

**Ableton Link 4.1** is DECK SYNC › ABLETON LINK. Copyright 2016, Ableton AG, Berlin. All rights reserved. StruKture uses Link under the GNU GPL 2.0 or later.

**asio 1.38.2** is Link's networking:

> Copyright (c) 2003-2026 Christopher M. Kohlhoff (chris at kohlhoff dot com)
>
> Distributed under the Boost Software License, Version 1.0. (See accompanying file LICENSE_1_0.txt or copy at http://www.boost.org/LICENSE_1_0.txt)
>
> Boost Software License - Version 1.0 - August 17th, 2003
>
> Permission is hereby granted, free of charge, to any person or organization obtaining a copy of the software and accompanying documentation covered by this license (the "Software") to use, reproduce, display, distribute, execute, and transmit the Software, and to prepare derivative works of the Software, and to permit third-parties to whom the Software is furnished to do so, all subject to the following:
>
> The copyright notices in the Software and this entire statement, including the above license grant, this restriction and the following disclaimer, must be included in all copies of the Software, in whole or in part, and all derivative works of the Software, unless such copies or derivative works are solely in the form of machine-executable object code generated by a source language processor.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE AND NON-INFRINGEMENT. IN NO EVENT SHALL THE COPYRIGHT HOLDERS OR ANYONE DISTRIBUTING THE SOFTWARE BE LIABLE FOR ANY DAMAGES OR OTHER LIABILITY, WHETHER IN CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

**Essentia** is the ESSENTIA panel and the ESS· routes — see [ESSENTIA](#essentia--essentias-audio-features-0350). StruKture builds it from source the way **EssentiaTD** by Darien Brito does (https://github.com/DarienBrito/EssentiaTD, under the GNU Affero General Public License 3.0 too), and gives it this notice:

> Essentia is © Universitat Pompeu Fabra 2009-2020
>
> Original Developers: See AUTHORS file
>
> Essentia is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
>
> Essentia is distributed in the hope that it will be useful, but WITHOUT  ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public License for more details.
>
> You should have received a copy of the GNU Affero General Public License along with Essentia.  If not, see \<http://www.gnu.org/licenses/\>.

Inside the part of Essentia that StruKture builds:

**KissFFT 1.3.0** is Essentia's FFT here:

> Copyright (c) 2003-2010 Mark Borgerding
>
> All rights reserved.
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> * Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
>
> * Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
>
> * Neither the author nor the names of any contributors may be used to endorse or promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

**Mersenne Twister** (Richard J. Wagner's MTRand) makes Essentia's noise:

> Copyright (C) 1997 - 2002, Makoto Matsumoto and Takuji Nishimura,
>
> Copyright (C) 2000 - 2003, Richard J. Wagner
>
> All rights reserved.
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
>
> 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
>
> 3. The names of its contributors may not be used to endorse or promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

**Cephes** — Copyright 1984, 1987, 1988, 1992, 2000 by Stephen L. Moshier — Essentia uses "under the BSD license with the explicit consent of the author". **spline**, by John Burkardt, is Essentia's spline interpolation, under the GNU Lesser General Public License 3.0 (https://www.gnu.org/licenses/lgpl-3.0.html). **TNT**, the Template Numerical Toolkit, is in the public domain.

**libsamplerate 0.2.2** resamples audio for Essentia:

> Copyright (c) 2012-2016, Erik de Castro Lopo \<erikd@mega-nerd.com\>
>
> All rights reserved.
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
>
> 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

**The Rust core** carries serde and serde_core 1.0.228 and serde_json 1.0.150 (by Erick Tryzelaar and David Tolnay), itoa 1.0.18 and zmij 1.0.21 (by David Tolnay), memchr 2.8.0 (Copyright (c) 2015 Andrew Gallant) and the Rust standard library (The Rust Project Developers), each under the MIT licence — under [The MIT licence](#the-mit-licence).

**StageLinQ:** DECK SYNC's StageLinQ discovery and BeatInfo framing follow go-stagelinq (https://github.com/icedream/go-stagelinq), Copyright (c) 2021 Carl Kittelberger, under the MIT licence — under [The MIT licence](#the-mit-licence).

**Pro DJ Link and rekordbox:** DECK SYNC's own code reads the packet and file layouts that Deep Symmetry documents in its DJ Link Ecosystem Analysis (https://djl-analysis.deepsymmetry.org/), Beat Link and Crate Digger — with thanks.

### The interface, its fonts and its curves

**React 19.2.8, React DOM 19.2.8 and scheduler 0.27.0** (Copyright (c) Meta Platforms, Inc. and affiliates), **zustand 5.0.15** (Copyright (c) 2019 Paul Henschel) and the module-preload helpers **Vite 7.3.6** writes into the interface (Copyright (c) 2019-present, VoidZero Inc. and Vite contributors) are under the MIT licence — under [The MIT licence](#the-mit-licence). The WEB REMOTE page is built from the same packages.

**Manrope** (Copyright 2019 The Manrope Project Authors, https://github.com/sharanda/manrope) and **Red Hat Mono** (Copyright 2024 The Red Hat Project Authors, https://github.com/RedHatOfficial/RedHatFont) are the interface's fonts, from Fontsource 5.3.0; `StruKture.exe` carries them too, for the start-up splash [0.62.0]. This Font Software is licensed under the SIL Open Font License, Version 1.1 — its text is under [The SIL Open Font License 1.1](#the-sil-open-font-license-11).

**The easing presets** of CURVE LAB, SIGNAL NOTES and KEYFRAMES are written again from AHEasing (https://github.com/warrenm/AHEasing), which is in the public domain — with thanks.

**manimgx** [0.58.0] — MOVE LIBRARY’s Eases, Timing curves and Animations play the rate functions and animation presets of [manimgx](https://github.com/academa-labs/manimgx), written again in StruKture from its formulas (its `easing.py` is itself a port of Manim Community’s `rate_functions.py`). manimgx’s table of those curves checks StruKture’s (in its tests, not in the app). Both are under the MIT licence:

> Copyright (c) 2026 Academa, Inc.
> Copyright (c) 2024 the Manim Community Developers
> Copyright (c) 2018 3Blue1Brown LLC
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### The helpers

**lightact_adapter**, the LIGHTACT BRIDGE's curve writer, is in `Helpers\lightact\lightact_adapter` with its `LICENSE` beside it: Copyright (c) 2026 LightAct MCP contributors, under the MIT licence — under [The MIT licence](#the-mit-licence).

### The MIT licence

For every part above under the MIT licence but manimgx, whose notice is with it:

> - Copyright (c) Meta Platforms, Inc. and affiliates. (React, React DOM, scheduler)
> - Copyright (c) 2019 Paul Henschel (zustand)
> - Copyright (c) 2019-present, VoidZero Inc. and Vite contributors (Vite)
> - Copyright (c) Erick Tryzelaar and David Tolnay (serde, serde_core, serde_json)
> - Copyright (c) David Tolnay (itoa, zmij)
> - Copyright (c) 2015 Andrew Gallant (memchr)
> - Copyright (c) The Rust Project Developers (the Rust standard library)
> - Copyright (c) 2021 Carl Kittelberger \<icedream@icedream.pw\> (go-stagelinq)
> - Copyright (c) 2026 LightAct MCP contributors (lightact_adapter)
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### The Apache License 2.0

For SheenBidi:

> Apache License Version 2.0, January 2004 http://www.apache.org/licenses/
>
> TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION
>
> 1. Definitions.
>
> "License" shall mean the terms and conditions for use, reproduction, and distribution as defined by Sections 1 through 9 of this document.
>
> "Licensor" shall mean the copyright owner or entity authorized by the copyright owner that is granting the License.
>
> "Legal Entity" shall mean the union of the acting entity and all other entities that control, are controlled by, or are under common control with that entity. For the purposes of this definition, "control" means (i) the power, direct or indirect, to cause the direction or management of such entity, whether by contract or otherwise, or (ii) ownership of fifty percent (50%) or more of the outstanding shares, or (iii) beneficial ownership of such entity.
>
> "You" (or "Your") shall mean an individual or Legal Entity exercising permissions granted by this License.
>
> "Source" form shall mean the preferred form for making modifications, including but not limited to software source code, documentation source, and configuration files.
>
> "Object" form shall mean any form resulting from mechanical transformation or translation of a Source form, including but not limited to compiled object code, generated documentation, and conversions to other media types.
>
> "Work" shall mean the work of authorship, whether in Source or Object form, made available under the License, as indicated by a copyright notice that is included in or attached to the work (an example is provided in the Appendix below).
>
> "Derivative Works" shall mean any work, whether in Source or Object form, that is based on (or derived from) the Work and for which the editorial revisions, annotations, elaborations, or other modifications represent, as a whole, an original work of authorship. For the purposes of this License, Derivative Works shall not include works that remain separable from, or merely link (or bind by name) to the interfaces of, the Work and Derivative Works thereof.
>
> "Contribution" shall mean any work of authorship, including the original version of the Work and any modifications or additions to that Work or Derivative Works thereof, that is intentionally submitted to Licensor for inclusion in the Work by the copyright owner or by an individual or Legal Entity authorized to submit on behalf of the copyright owner. For the purposes of this definition, "submitted" means any form of electronic, verbal, or written communication sent to the Licensor or its representatives, including but not limited to communication on electronic mailing lists, source code control systems, and issue tracking systems that are managed by, or on behalf of, the Licensor for the purpose of discussing and improving the Work, but excluding communication that is conspicuously marked or otherwise designated in writing by the copyright owner as "Not a Contribution."
>
> "Contributor" shall mean Licensor and any individual or Legal Entity on behalf of whom a Contribution has been received by Licensor and subsequently incorporated within the Work.
>
> 2. Grant of Copyright License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, prepare Derivative Works of, publicly display, publicly perform, sublicense, and distribute the Work and such Derivative Works in Source or Object form.
>
> 3. Grant of Patent License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable (except as stated in this section) patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer the Work, where such license applies only to those patent claims licensable by such Contributor that are necessarily infringed by their Contribution(s) alone or by combination of their Contribution(s) with the Work to which such Contribution(s) was submitted. If You institute patent litigation against any entity (including a cross-claim or counterclaim in a lawsuit) alleging that the Work or a Contribution incorporated within the Work constitutes direct or contributory patent infringement, then any patent licenses granted to You under this License for that Work shall terminate as of the date such litigation is filed.
>
> 4. Redistribution. You may reproduce and distribute copies of the Work or Derivative Works thereof in any medium, with or without modifications, and in Source or Object form, provided that You meet the following conditions:
>
> (a) You must give any other recipients of the Work or Derivative Works a copy of this License; and
>
> (b) You must cause any modified files to carry prominent notices stating that You changed the files; and
>
> (c) You must retain, in the Source form of any Derivative Works that You distribute, all copyright, patent, trademark, and attribution notices from the Source form of the Work, excluding those notices that do not pertain to any part of the Derivative Works; and
>
> (d) If the Work includes a "NOTICE" text file as part of its distribution, then any Derivative Works that You distribute must include a readable copy of the attribution notices contained within such NOTICE file, excluding those notices that do not pertain to any part of the Derivative Works, in at least one of the following places: within a NOTICE text file distributed as part of the Derivative Works; within the Source form or documentation, if provided along with the Derivative Works; or, within a display generated by the Derivative Works, if and wherever such third-party notices normally appear. The contents of the NOTICE file are for informational purposes only and do not modify the License. You may add Your own attribution notices within Derivative Works that You distribute, alongside or as an addendum to the NOTICE text from the Work, provided that such additional attribution notices cannot be construed as modifying the License.
>
> You may add Your own copyright statement to Your modifications and may provide additional or different license terms and conditions for use, reproduction, or distribution of Your modifications, or for any such Derivative Works as a whole, provided Your use, reproduction, and distribution of the Work otherwise complies with the conditions stated in this License.
>
> 5. Submission of Contributions. Unless You explicitly state otherwise, any Contribution intentionally submitted for inclusion in the Work by You to the Licensor shall be under the terms and conditions of this License, without any additional terms or conditions. Notwithstanding the above, nothing herein shall supersede or modify the terms of any separate license agreement you may have executed with Licensor regarding such Contributions.
>
> 6. Trademarks. This License does not grant permission to use the trade names, trademarks, service marks, or product names of the Licensor, except as required for reasonable and customary use in describing the origin of the Work and reproducing the content of the NOTICE file.
>
> 7. Disclaimer of Warranty. Unless required by applicable law or agreed to in writing, Licensor provides the Work (and each Contributor provides its Contributions) on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied, including, without limitation, any warranties or conditions of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A PARTICULAR PURPOSE. You are solely responsible for determining the appropriateness of using or redistributing the Work and assume any risks associated with Your exercise of permissions under this License.
>
> 8. Limitation of Liability. In no event and under no legal theory, whether in tort (including negligence), contract, or otherwise, unless required by applicable law (such as deliberate and grossly negligent acts) or agreed to in writing, shall any Contributor be liable to You for damages, including any direct, indirect, special, incidental, or consequential damages of any character arising as a result of this License or out of the use or inability to use the Work (including but not limited to damages for loss of goodwill, work stoppage, computer failure or malfunction, or any and all other commercial damages or losses), even if such Contributor has been advised of the possibility of such damages.
>
> 9. Accepting Warranty or Additional Liability. While redistributing the Work or Derivative Works thereof, You may choose to offer, and charge a fee for, acceptance of support, warranty, indemnity, or other liability obligations and/or rights consistent with this License. However, in accepting such obligations, You may act only on Your own behalf and on Your sole responsibility, not on behalf of any other Contributor, and only if You agree to indemnify, defend, and hold each Contributor harmless for any liability incurred by, or claims asserted against, such Contributor by reason of your accepting any such warranty or additional liability.
>
> END OF TERMS AND CONDITIONS
>
> APPENDIX: How to apply the Apache License to your work.
>
> To apply the Apache License to your work, attach the following boilerplate notice, with the fields enclosed by brackets "[]" replaced with your own identifying information. (Don't include the brackets!)  The text should be enclosed in the appropriate comment syntax for the file format. We also recommend that a file or class name and description of purpose be included on the same "printed page" as the copyright notice for easier identification within third-party archives.
>
> Copyright [yyyy] [name of copyright owner]
>
> Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at
>
> http://www.apache.org/licenses/LICENSE-2.0
>
> Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.

### The SIL Open Font License 1.1

For Manrope and Red Hat Mono:

> SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
>
> PREAMBLE
>
> The goals of the Open Font License (OFL) are to stimulate worldwide development of collaborative font projects, to support the font creation efforts of academic and linguistic communities, and to provide a free and open framework in which fonts may be shared and improved in partnership with others.
>
> The OFL allows the licensed fonts to be used, studied, modified and redistributed freely as long as they are not sold by themselves. The fonts, including any derivative works, can be bundled, embedded, redistributed and/or sold with any software provided that any reserved names are not used by derivative works. The fonts and derivatives, however, cannot be released under any other type of license. The requirement for fonts to remain under this license does not apply to any document created using the fonts or their derivatives.
>
> DEFINITIONS
>
> "Font Software" refers to the set of files released by the Copyright Holder(s) under this license and clearly marked as such. This may include source files, build scripts and documentation.
>
> "Reserved Font Name" refers to any names specified as such after the copyright statement(s).
>
> "Original Version" refers to the collection of Font Software components as distributed by the Copyright Holder(s).
>
> "Modified Version" refers to any derivative made by adding to, deleting, or substituting -- in part or in whole -- any of the components of the Original Version, by changing formats or by porting the Font Software to a new environment.
>
> "Author" refers to any designer, engineer, programmer, technical writer or other person who contributed to the Font Software.
>
> PERMISSION & CONDITIONS
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of the Font Software, to use, study, copy, merge, embed, modify, redistribute, and sell modified and unmodified copies of the Font Software, subject to the following conditions:
>
> 1) Neither the Font Software nor any of its individual components, in Original or Modified Versions, may be sold by itself.
>
> 2) Original or Modified Versions of the Font Software may be bundled, redistributed and/or sold with any software, provided that each copy contains the above copyright notice and this license. These can be included either as stand-alone text files, human-readable headers or in the appropriate machine-readable metadata fields within text or binary files as long as those fields can be easily viewed by the user.
>
> 3) No Modified Version of the Font Software may use the Reserved Font Name(s) unless explicit written permission is granted by the corresponding
>
> Copyright Holder. This restriction only applies to the primary font name as presented to the users.
>
> 4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font Software shall not be used to promote, endorse or advertise any Modified Version, except to acknowledge the contribution(s) of the
>
> Copyright Holder(s) and the Author(s) or with their explicit written permission.
>
> 5) The Font Software, modified or unmodified, in part or in whole, must be distributed entirely under this license, and must not be distributed under any other license. The requirement for fonts to remain under this license does not apply to any document created using the Font Software.
>
> TERMINATION
>
> This license becomes null and void if any of the above conditions are not met.
>
> DISCLAIMER
>
> THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM OTHER DEALINGS IN THE FONT SOFTWARE.

### The GNU licences

Essentia and EssentiaTD are under the GNU Affero General Public License 3.0 (https://www.gnu.org/licenses/agpl-3.0.html), and Essentia's spline code under the GNU Lesser General Public License 3.0 (https://www.gnu.org/licenses/lgpl-3.0.html). JUCE's open-source licence is the AGPL 3.0 as well.
