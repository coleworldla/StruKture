# Strukture Timeline

**Timeline** in the Struks TAB menu (group Timing), `strukture_timeline.tox`. It plays StruKture's baked scenes from
show timecode: one scene per set-list song, each an Animation COMP of native TouchDesigner keys on any parameter of any
operator, with a show display. StruKture's **TOUCHDESIGNER BRIDGE** panel bakes the scenes into it over the link server;
nothing is keyed by hand in TouchDesigner.

The `.tox` is self-contained: its Python lives in its DATs, so the one file works in any project on any machine without
the kit folder.

## Use

The component is its own UI: its node's viewer in the network shows the show display (click the viewer's button
to work it right there), **View...** opens it in a floating window, and **Open Display** and **Perform** are the
first two parameters of its first page.

1. Drop `strukture_timeline.tox` into your project (or TAB → Struks → **Timeline**) and **save the project**. Bakes are
   kept beside the saved project (see [Moving a show](#moving-a-show)); an unsaved project plays them but says in
   Status to save it.
2. In StruKture, open TOUCHDESIGNER BRIDGE. It finds the component on this computer at port 47940 and sends it the set
   list: every song shows on the display's set list. For another computer set **Network** to All Adapters and a
   **PIN** (Link page), and enter the same PIN in StruKture.
3. Give each song a scene COMP (the COMP its keys drive): in StruKture, or here — drop a COMP from a network or a
   `.tox` file on the song's row (a name already taken asks REPLACE or KEEP BOTH), **PICK** one, **+ NEW** or
   **GENERATE SCENE** (a new scene COMP from the 2D, 3D or Custom template, see [Scenes](#parameters)), or **ADD
   SCENES FROM FOLDER** (every `.tox` of a folder matched to a song by name, a review list, then APPLY). StruKture
   takes a COMP given here. Build the look in it with custom parameters on a page.
4. Link your lanes to those parameters in StruKture (CREATE LANES, or link existing lanes by name) and **BAKE**. Each
   song arrives as a scene: its keys and its Start TC from the set list (and a thumbnail when StruKture grabs
   one).
5. Choose the clock (Clock page, or SETTINGS › CLOCK on the display):
   - **LTC / MTC (Timecode OP)**: point **Timecode OP** at an LTC In CHOP (LTC through an Audio Device In CHOP), a
     MIDI In CHOP on the MTC port (MTC), or a Timecode CHOP. SETTINGS › CLOCK › **+ CREATE LTC INPUT** builds the
     Audio Device In and LTC In for you.
   - **Art-Net Timecode**: ArtTimeCode on **Art-Net Port** (6454), no CHOP needed. StruKture's TIMECODE OUT sends it
     to this computer with no cable: TouchDesigner then follows the same clock as the lights.
   - **Internal Show Clock**, **TouchDesigner Timeline** or **CHOP Seconds** to run without any timecode (see
     [Clock](#parameters)).
6. Press **Open Display**, or **Perform** (F1) for a full screen. Play the show.

**LTC through an Audio Device In CHOP** needs its **Buffer Length** at 0.05 s or more: at 0.02 s the decoder reads
garbled frames. The buffer delays the timecode by about its length; set **Latency (ms)** to match (StruKture's
MEASURE measures it and sets it over the link).

The scene that owns the timecode drives; the next one starts cooking Pre-roll seconds before its Start TC and the one
before keeps cooking for Tail seconds, without driving anything. A scene owns the timecode from its Start TC until its
end or the next scene's Start TC, whichever comes first, exactly as StruKture's set list hands over.

Changing a driven parameter by hand takes that channel over: it stops following, shows **← BY HAND** on the display
and is listed in Overridden. **Back to Timeline** (or **← BACK TO TIMELINE** on the display) glides float parameters
back over Glide seconds; toggles and menus snap. A scene change hands everything back; a new bake of the live
scene keeps the hand changes.

## Parameters

**Timeline**
- **Status** (read-only): one sentence naming what to fix; empty when all is well.
- **Active Scene**, **Scene Time** (read-only): the scene that drives and the time inside it.
- **Between Scenes**: what the parameters do when no scene owns the timecode: Hold Last Values, Let Go, or Defaults.
  Let Go differs by Write Mode: in Write the parameters keep the last value written (as Hold); in Export they return
  to their own values when the export lets go of them.

**Clock**
- **Clock Source** (each also a button on the display; leaving a running, LOCKED source takes a second click within
  2 s):
  - **LTC / MTC (Timecode OP)**: the show timecode from Timecode OP.
  - **Art-Net Timecode**: ArtTimeCode on UDP **Art-Net Port** at **Art-Net Listen On** (All Adapters or This Computer
    Only). The port is open only while Art-Net is the source. The rate comes from the packet's Type unless Frame
    Rate is set.
  - **Internal Show Clock**: show time of its own through the whole set list, gaps included (Transport page). It is
    stopped when the project opens and never starts by itself; it drives the real outputs.
  - **TouchDesigner Timeline**: the seconds of TouchDesigner's own timeline are show seconds, read through each
    scene's Start TC like timecode (a scene at 01:10:00:00 plays when the timeline reaches 4200 s: extend the
    timeline's End to reach the show's last song; its default is 600 frames).
  - **CHOP Seconds**: **Seconds CHOP** and **Seconds Channel**, a channel of absolute show seconds.
- **Timecode OP**: the CHOP carrying the timecode.
- **Frame Rate**: From Source, or set.
- **Show Rate**: the rate scenes are baked at (StruKture reads it) and played at: each timecode frame plays one whole
  scene frame, whatever TouchDesigner cooks at. Timecode Rate (else 30) follows the incoming timecode. SETTINGS ›
  CLOCK shows TouchDesigner's cook rate beside it; **MATCH** sets the cook rate to the Show Rate, and the display
  warns while they differ, while timecode runs at another rate, or when TouchDesigner drops frames. After changing
  it, bake again in StruKture. 29.97 (NDF and DF) and 23.976 are counted as the frames timecode really runs:
  30000/1001 and 24000/1001 a second (the rate in status, the bake and MATCH), so timecode frame N plays scene frame
  N at every rate. An upgrade keeps the Show Rate you set.
- **Offset (frames)**: + is later.
- **Latency (ms)**: added to every timecode reading: how much older the reading is than the sound heard with it
  (0 to 500).
- **Stalled TC**: a reading that stops changing. Follow it (held) suits StruKture's TIMECODE OUT, which keeps sending
  the frame a stopped transport stands on. Lost (freewheel) suits a source that freezes its last value when its
  signal goes.
- **Freewheel (s)**: how long the clock counts on when timecode drops (FREEWHEEL), before **After Freewheel** (Hold,
  Stop, Let Go; LOST).

Timecode readings that cannot be (a frame past the rate, a minute or second over 59, an hour over 23) are refused,
and a reading more than 2 frames from where the timecode should be is followed only once 3 readings in a row continue
it (about 100 ms at 30 fps); meanwhile the clock runs on. Both are counted as **glitches** on the display, beside the
dropouts. A real jump or song change still lands within about 4 frames.

**Transport** (the Internal Show Clock): **Scene**, **Play**, **Position (s)** and **Position (TC)** (show time),
**Loop Scene**, **Go From Scene** (from the Start TC of Scene), **Stop** (back to where PLAY started), **Preview
Scene** and **End Preview** (Scene on its own time, apart from the show clock; refused while show timecode runs),
**Grab Thumbnail** (Scene's picture now; refused while show timecode runs).

**Scenes**
- **Pre-roll (s)** (2), **Tail (s)**: cooking before and after a scene drives.
- **Callbacks DAT**: `onSceneStart(comp, scene)` and `onSceneEnd(comp, scene)` (the scene COMP and the scene's
  summary: id, name, order, Start TC, ...), for anything custom (a Switch TOP, say).
- **Default Template**: what + NEW and StruKture's NEW SCENE COMP build: **2D** or **3D** (`scene_templates`: a
  Scene CTRL page, Fx1 ... Fx10, and an `out1` at the output resolution) or **CUSTOM**, a copy of **Template COMP**,
  else **Template .tox** loaded. **GENERATE SCENE** (on top of SETTINGS, and **+ NEW** on a NO SCENE row) picks the
  template, a name and a song in a popup, builds it, gives it to the song and shows its picture.
- **Scenes Folder**: the folder of `.tox` files ADD SCENES FROM FOLDER loads. **ADD SCENES FROM FOLDER** (above the
  set list, and in SETTINGS › SCENES) and **BROWSE** beside the field open a folder dialog every time (at this
  folder, else the project's), then a review of which song each file becomes, matched by name (a folder where no
  file name matches a song says so: pick a song for each file), and APPLY loads them. A folder dropped from Explorer
  anywhere on the display does the same; a path typed in the field and Enter opens the review too. While the show
  plays the dialog does not open (it pauses TouchDesigner, freezing the output): stop the show, or type the path.
- **Scenes Root**: where new scene COMPs go (beside this component unless set).
- **Output TOP**: the picture for thumbnails and the display's live picture when a scene COMP has no Out TOP.

**Output**
- **Write Mode**: Write (Python sets changed parameters once a frame) or Export (TouchDesigner's own CHOP export:
  cheapest, but the parameters are locked to it and cannot be taken over by hand). In Export, a parameter the scene
  before drove and the next one does not returns to its own value at the handover.
- **Back to Timeline**, **Glide (s)**, **Overridden** (read-only).
- **Program Out**: what the `program` Out TOP carries: the live scene's picture, or **Program TOP**.
- **Open Display**, **Window Size** (Window or Fill the Monitor), **Display Monitor**: the display's window.
- **Program Monitor**: the monitor of the program window (SETTINGS › OUTPUT › OPEN), the program picture full
  screen.
- **Resolution** (1280 × 720, 1920 × 1080, 2560 × 1440, 3840 × 2160, 1080 × 1920, Custom W × H), **Aspect** (From
  resolution, 16:9, 4:3, 1:1, 21:9, 9:16, Custom W : H) and **Fit** (Fit, Fill, Stretch, Native): the show's one
  output frame. The program goes through `program_fit` at that size, thumbnails and the live picture take its aspect.
  **Resw**, **Resh** and **Aspect** (read-only) are the frame itself: a scene's TOPs follow it with
  `op.Strukture.par.Resw` and `op.Strukture.par.Resh` (the component's Global OP Shortcut; the 2D and 3D templates
  do). Changing it while timecode drives takes a second click.

**GPU**
- **Control Cook** (on): scene COMPs cook only while they drive, pre-roll or tail, are previewed or grab a
  thumbnail. A COMP holding a scene COMP that is needed (or inside one) keeps cooking, and the display says which
  songs' scene COMPs sit inside each other.
- **Unload GPU** (on), **Unload Delay (frames)** (30), **Unload Method** (Progressive or Immediate), **Unload Budget
  (ms)** (1.0): a scene COMP that went off screen keeps cooking, and its memory, through its delay, then releases its
  TOPs' and POPs' memory, Progressive a few operators a frame within the budget, Immediate all in one frame, and only
  then stops cooking. A scene that comes back first cancels it and finds its memory still there; locked operators
  keep their data; the live scene, the next one in its pre-roll and a previewed or thumbnailed scene are never
  unloaded. What was released cooks back when the scene does (Pre-roll covers it). TouchDesigner itself releases a
  COMP's TOPs and POPs (all but locked ones) the moment its cooking goes off (measured; TouchDesigner has no way to
  stop a COMP cooking and keep its memory), so with Unload GPU off, Control Cook releases them as soon as a scene
  leaves (no delay, all at once). To keep every scene's memory, turn **Control Cook** off: every scene COMP then
  cooks all the time.
- **GPU Index** (0), **GPU Strip** (on): the card the strip along the bottom of the display reads (NVIDIA's library
  when present, else TouchDesigner's own Perform figures): GPU, LOAD, VRAM, TEMP, POWER, FRAME, FPS, RAM and DROPS
  (click to reset), red for 2 s when one runs hot. The set list's MEM column shows each scene COMP's GPU memory,
  coloured by its state; SETTINGS › GPU lists them all.

**Link**: **Server** (on/off), **Port** (47940), **Network** (This Computer Only / All Adapters), **PIN** (needed by
every client when All Adapters is on and a PIN is set; five wrong ones in a minute lock that client out for 30 s),
**Name** (what StruKture shows). Requests from web pages are refused.

**About**: **Version**.

`out1` carries the active scene's channels plus `tl_scene`, `tl_scene_time`, `tl_tc_seconds` and `tl_locked`.

## The show display

The display is the component's own panel: its node's viewer, **View...**, or **Open Display** (the `window` COMP
inside). It is for running and checking the show; keys are edited only in StruKture. It shows:

- **Top left**: LIVE (or PREVIEW, in blue, with **END PREVIEW**), the scene's name, time in the scene and its length,
  its picture (the scene's output while it plays, else its thumbnail) and a progress bar. **EXPAND** fills the
  display with the picture; click BACK or press Esc to return.
- **Top right, the clock**: the five source buttons, LATENCY, the source and rate (LTC · 30 fps), LOCKED / HELD /
  FREEWHEEL / LOST, dropouts, glitches and dropped frames, a health dot and the timecode of the frame being played,
  big. With the Internal Show Clock: PLAY, PAUSE, STOP, LOOP SCENE and a Position (TC) field. A warning line names a
  rate to fix (Show Rate, MATCH). Under it NEXT, with the time to it, then the bake stamp.
- **The show strip**: every scene as a block placed by its Start TC, the live one outlined, and the playhead. Click or
  drag it to move the Internal Show Clock or a preview; refused while timecode drives.
- **Bottom left, the set list**: every song StruKture sent — number, thumbnail, name, Start TC and state: BAKED,
  EDITED, MISSING, NOT BAKED (a scene COMP, no bake yet) or NO SCENE (drop a COMP or `.tox` on the row, or **+ NEW**).
  A row whose bindings drive operators outside its scene COMP (the song was given another scene COMP after its bake)
  says so, in amber, until StruKture points its lanes at the new one. While the show plays, a drop, a pick of another
  scene COMP and REPLACE / KEEP BOTH on a song row take a second one within 2 s; a scene COMP replaced under the same
  path is driven at once. **ADD SCENES FROM FOLDER** above it picks a folder of `.tox` files. Click a baked row to
  select it: the right side
  shows its thumbnail, Start TC, length, bake line and bound parameters. Double-click previews it; **GO** plays the
  Internal Show Clock from its Start TC; **THUMB** grabs its thumbnail now. Preview and thumbnails are refused while
  show timecode runs, said in the status line.
- **Bottom right, LIVE PARAMETERS**: grouped as in StruKture's KEYFRAMES (open or shut a group with its twisty),
  `<operator> · <parameter>` with the full path on hover, each value and state:
  DRIVEN, HELD, ← BY HAND, MISSING or REFUSED. Drag a value bar to take that parameter over by hand (overridden:
  StruKture sees it); **←** on its row gives just that parameter back (a glide); **← BACK TO TIMELINE** gives
  everything back. Click a name to show the operator in the network editor.
- **The status line** names what to fix; it is hidden when all is well.
- **CURVES**: per parameter (or a whole group), over the scene's time: StruKture's reference curve, the keys
  TouchDesigner plays and the value the parameter really had (recorded while CURVES is open), with the playhead, the
  largest differences, zoom, FIT and FOLLOW.
- **SETTINGS**: tabs CLOCK (source, timecode input with + CREATE LTC INPUT, Art-Net port and address, CHOP
  Seconds, Frame Rate, Show Rate and the cook rate with MATCH, Offset, Latency, Stalled TC, Freewheel, a live
  readout), LINK (server, port, network, PIN, name, connection), SCENES (Scenes Root, Default Template and the
  Custom template, Scenes Folder with ADD SCENES FROM FOLDER, the sidecar folder; beside them every song with its
  scene COMP: PICK, + NEW, THUMB, REMOVE, and a COMP or `.tox` dropped on its row), OUTPUT (resolution, aspect and
  fit with the expressions a TOP uses to follow them, Perform window, the program window and its monitor, Program
  Out) and GPU (Control Cook, Unload GPU and its delay, method and budget, Pre-roll, GPU Index, the strip, and every
  scene COMP's state and memory). **GENERATE SCENE** sits on top of every tab.
  Pickers are searchable lists; text fields commit on Enter and Esc cancels. Anything that would disturb a running
  show (source, port, Scenes Root, remove) takes a second click while timecode drives. **? HELP** explains each
  control in one line.

Space plays or stops the Internal Show Clock while the display has the keyboard. Every control is also a parameter
or an extension method (`op('strukture_timeline').Preview(...)`, `.SetClockSource(...)`, `.OverridePar(...)`, ...),
and the display costs nothing while it is closed.

### The display as the Perform window

- **PERFORM** on the display (or the **Perform** parameter, or SETTINGS › OUTPUT › **USE AS PERFORM WINDOW**, then
  **F1**) fills a screen with the whole display, every control working; **EXIT PERFORM** returns to the editor.
- **Display Monitor** and **Window Size** place it; the program window (SETTINGS › OUTPUT › **OPEN**) puts just the
  program picture full screen on **Program Monitor**, for a projector.
- The window ignores Esc (Esc closes EXPAND instead); **Shift+Esc** always closes it.
- The panel is 1280 × 760; to change it, set `display`'s Width and Height, and everything inside follows.
- **Never minimise TouchDesigner during a show.** With TouchDesigner's preference *Stop Playing when Minimized* on
  (Edit › Preferences), a minimised TouchDesigner stops cooking: the output freezes, and the component cannot say so
  because it is not running. Play from PERFORM, or turn that preference off on the show computer.

## Moving a show

Every bake is also written beside the saved project, in `<project folder>/strukture_timeline/`: one `<scene id>.json`
per scene, the set list in `_setlist_<component id>.json` and the thumbnails in `thumbs/`. A bake never saves your
project. When the project opens, the component rebuilds any scene whose file is newer than what the project holds, so a
crash or a restart before anyone saved still comes back with the latest bake.

To move the show to another machine, copy the project **with** its `strukture_timeline` folder. A scene whose file
cannot be written or deleted is named in Status, with the path.

## Development

- Source: `strukture_timeline.py` (the extension), `tl_core.py` (pure logic, pytest-tested without TouchDesigner),
  `tl_server.py` (the link server's callbacks), `tl_display.py` (the show display), `tl_gpu.py` (the GPU strip's
  figures: NVIDIA's library through ctypes, else the Perform CHOP), `scene_templates.py` (the 2D and 3D scene
  templates) and `build_strukture_timeline.py`, which builds the component from these files inside TouchDesigner. The built COMP
  carries their text and syncs to no file.
- Upgrade a component in a project in place (its scenes, bindings, thumbnails and parameter values stay):
  `b['upgrade'](op('/project1/strukture_timeline'), r'<kit>/kit/strukture_timeline')`.
- Build, then save the `.tox` before any scene is posted, so it holds no scenes and no paths:
  ```python
  b = {}
  exec(open(r'<kit>/kit/strukture_timeline/build_strukture_timeline.py', encoding='utf-8').read(), b)
  comp = b['build'](op('/project1'), r'<kit>/kit/strukture_timeline')
  comp.save(r'<kit>/kit/strukture_timeline/strukture_timeline.tox')
  ```
- Checks inside TouchDesigner: `dev/check_engine.py` (the engine against the bake model) and `dev/serve_check.py`
  with `dev/http_check.py` (the link server over HTTP). Both build from source, or take `tox=` to check the saved
  `.tox`. Each ends `RESULT <passed>/<total>`.
- Tests without TouchDesigner: `pytest tests` from `touchdesigner/Struks_TD_kit`.
- The protocol StruKture speaks to it is `docs/TOUCHDESIGNER_BRIDGE_PROTOCOL.md` in the StruKture repository.
