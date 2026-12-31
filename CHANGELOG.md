# Changelog

What changed in each StruKture release, newest first. The app's own USER GUIDE panel
([docs/USER_GUIDE.md](docs/USER_GUIDE.md)) marks each feature with the version it arrived in, like [0.62.0].

## 0.72.2

In LightAct only the picture of the song that plays is on.

**Fixed**

- **LightAct draws a timeline that is on Pause, and it opens a project with every timeline on Pause**, unless the
  timeline's *On open* says otherwise. So all the songs' pictures were on at once, one over the other, until each song had
  played, and again after every SEND TO OPEN LIGHTACT.
  - **A row on API**: when a song or a filler plays, the other songs' timelines that stand on Pause are stopped right
    after it. The LOG names them. Timelines that run, and those of no song, are left alone.
  - **CREATE TIMELINES** makes every new timeline so that it is on Stop when the project opens, copies of your Template
    too. Play and timecode start it from there. Timelines that are in your project already keep their setting: *On open*,
    in the timeline's properties in LightAct.
- **The LIGHTACT BRIDGE panel stays on the project a program asked for.** When `lightact_inspect` was the first thing asked
  after StruKture started, the panel read that project and then the song's last one, and stayed on that.

## 0.72.1

Another program can send the songs into the open LightAct, and read how far LightAct is from the song.

**MCP**

- **`lightact_send` is SEND TO OPEN LIGHTACT.** Without `send` nothing goes to LightAct: it says what LightAct has open,
  which songs go in, which stay behind and why, and what is in the way. With `send: true` it sends once and answers when
  LightAct has the new project open. `lightact_status` says which of the four steps it is at.
- **`lightact_options` switches "Hold the last value to the layer end"**, for the open song or for every ticked one. Until
  now a layer longer than its song stopped an export over MCP, and only a click in StruKture could change that.
- **`get_transport` has `lightact`:** how far LightAct is from the song, and what STRUKTURE SYNC LOCK does about it.

**WEB REMOTE**

- What a paired device reads has the same `lightact`. The phone page looks as it did.

**Fixed**

- STRUKTURE SYNC LOCK's line said *on, waits for PLAY* also while a song played that has no timeline in LightAct. It says
  so now.
- SEND TO OPEN LIGHTACT waits while CREATE TIMELINES or TIMECODE & ORDER writes a project.

## 0.72.0

LightAct starts with the song and stays with it, and Blender follows your lanes, live and as keyframes.

**Settings › TRANSPORT › LightAct**

- **STRUKTURE SYNC LOCK**, a switch on the LightAct row when it is on API. LightAct starts when the song is heard, not at
  the press: after a few minutes of silence it could run a second ahead for the whole song. While the song plays the two
  are compared four times a second, and the row says how far apart they are, like *IN STEP · 12 ms ahead*. More than 0.1 s
  apart, LightAct is moved back to the song, and the LOG says so. It is off until you switch it on.
- **▾ TIMECODE** lists the set list's TC offsets beside the Start TCs of the project LightAct has open. **SET LIST →
  LIGHTACT** and **LIGHTACT → SET LIST** make them the same, whichever is right. Your LightAct show file is not written: the
  Start TCs go into a copy, which LightAct opens.

**SHOW CHECK**

- **It warns when LightAct does not stay in step with the song**, stands still while the song plays, or stops saying where
  it is. Only with STRUKTURE SYNC LOCK on.

**MCP**

- `set_transport_app` has `syncLock`, and the LightAct app says whether it is on.

**BLENDER BRIDGE** (new panel, with an add-on for Blender 5.2 and newer)

- **StruKture Link, an add-on for Blender, comes with StruKture.** Settings › BLENDER BRIDGE › 📁 REVEAL ADD-ON opens its
  zip; install it in Blender once. Press SWITCH ON in the new BLENDER BRIDGE panel, and a Blender on this computer connects
  by itself. One on another computer needs a code once.
- **A StruKture tab in Blender's sidebar shows what comes in:** the song, its timecode, BPM, bar and beat, every lane with its
  value and what it drives, and the moods.
- **Right-click almost any value in Blender › New StruKture lane.** Or link it to a lane you have. From StruKture, NEW LANES
  lists the scene's objects and their values.
- **TEST LIVE:** the scene follows play, seek, loops and every change to a lane. Off, every value goes back, and a file you
  save meanwhile keeps its own values.
- **BAKE writes the lanes as Blender keyframes:** a few keys you can edit, checked at every frame, with the song in the
  sequencer and the timeline set to it. One Ctrl+Z in Blender takes it back. Keys you made yourself are replaced only after
  you say so, and your file is never saved for you.
- It runs beside the UNREAL BRIDGE. SHOW CHECK watches it, BACKUP carries its TEST LIVE over, and a model can use it
  (`blender_status`, `blender_inspect`, `blender_link_lanes`, `blender_live`, `blender_bake`).

## 0.71.0

Every control on a LightAct layer takes keyframes.

**LIGHTACT BRIDGE**

- **CREATE LANES takes sliders of any range, whole numbers, switches, menus and colours**, not only values from 0 to 1. All
  the controls of a TouchDesigner component (a `.tox` on a LightAct layer) can be keyed. The lane is always 0 to 1 in
  StruKture and LightAct gets the real number: 0.5 on a BPM of 40 to 240 is 140. The list shows the range.
- **A colour becomes a color strip and a lane each for R, G and B, and for A where it has one.** Key the colour, or key one
  value by itself.
- **You can tell the lanes of one layer apart.** A lane header too narrow for "Layer › Param" shows the param now, not the
  beginning of the layer's name. Hover it for the whole name.
- **A menu with written entries lands on the right one.** Some entries in the middle of such a menu came out as the next
  one in LightAct. If you exported a lane on a menu like that with an earlier version, export the song again.

**OSC COMMANDS › LightAct project**

- **LINK sends whole numbers as LightAct reads them.** A lane on a Width of 256 to 3840 sent 0 or 1; it sends 256 to 3840
  now, and a menu's lane sends its entry. Remove such a route and LINK it again to get this.

**RESOLUME TIMELINE**

- **Quitting or DISCONNECT while LIVE gives Arena all its values back.** Now and then the last ones were lost, about one
  quit in seven in our tests, and a layer's opacity, for example, stayed where the timeline had left it. StruKture closed
  the connection before Arena had read everything. It waits now until Arena has, for a second and a half at most. The same
  goes for CONNECT while LIVE, and for a quit right after LIVE OFF.
- **An Arena that hangs no longer holds LIVE OFF, PANIC or DISCONNECT.** When Arena had stopped reading, the button could
  wait until Arena came back or you pressed it again. StruKture lets go of the connection by itself now, after a few
  seconds; press CONNECT when Arena is back.

## 0.70.0

Your keyframes go straight into the LightAct that is open.

**LIGHTACT BRIDGE**

- **SEND TO OPEN LIGHTACT**, beside EXPORT ALL: every ticked song, with all its layers, goes into the project LightAct has
  open on this computer, and LightAct opens the result. No file to look for and open by hand. What you had not saved in
  LightAct comes along, and your show file stays as it is. It asks once more before it starts, and shows its four steps.
  It does not start while a timeline plays in LightAct or while StruKture plays, because LightAct's picture stops while
  it opens the new project. When something is changed in LightAct during the send, or a control a lane is bound to is gone,
  LightAct keeps its project and the panel says why. For LightAct 4.18.0 on the same computer, with its API switched on.
- **OPEN COPY IN LIGHTACT** is gone when LightAct has that project open already.
- **The panel works when it is narrow.** Under 640 pixels wide, the bindings and the EXPORT ALL button were gone. The songs
  are above them now, as they were meant to be.

## 0.69.2

LightAct 4.18.

- **EXPORT TO LIGHTACT and CREATE TIMELINES take LightAct 4.18 projects.** Until now a show saved in LightAct 4.18.0 was
  refused. The export, CREATE TIMELINES, NEW TIMELINES FROM and TIMECODE & ORDER write into it now, Notch parameters
  included. Checked in LightAct 4.18.0: the lanes play as in StruKture, and a Save there keeps every key, section and
  Start TC.

## 0.69.1

Two fixes for LightAct.

- **A paused song no longer covers the next one.** Pause a song, choose another and play it: the first song's timeline
  stayed paused in LightAct, which goes on drawing it, over the new song when it is higher in the timeline list. It is
  stopped now when another song or a filler plays, over OSC (with PER-SONG) and over the API. Until then its picture stays.
- **Long song names find their timeline by themselves.** LightAct keeps only the first 31 characters of a timeline's name,
  so StruKture asked you to confirm it for every longer name. A name cut there now counts as the song's. When two songs in
  the set list begin with the same 31 characters, StruKture still asks.

## 0.69.0

StruKture talks to LightAct over LightAct's own API.

**SETTINGS › TRANSPORT, LIGHTACT**

- **StruKture sees what LightAct has open.** With LightAct 4.18 or newer on the same computer and its API switched on
  (LightAct's Edit › Preferences › Enable REST & WebUI, then a restart), the LightAct row says which project is open and
  how many songs have a timeline in it. **▾ SONGS** lists each song with its timeline. One that is not certain is never
  used by itself: you confirm it, or pick another.
- **OSC or API.** A LightAct row set to **API** sends play, pause, stop and seek to the song's own timeline, with no OSC
  addresses to set up; fillers too. OSC is still the default and unchanged. API can only be chosen when LightAct runs on
  StruKture's computer, because LightAct answers it nowhere else.
- **Cue triggers fire LightAct's sections.** On an API row a cue trigger plays the section with its cue number, in the
  song's own timeline first. **▾ CUES** says which section each trigger fires, or why none does, and a list picks one.
- **Nothing is guessed, sent twice or sent late.** No timeline, no section with the number or two of them, a lost
  connection, another project open: nothing goes out and the LOG says why. StruKture never changes from API to OSC by
  itself. A cue LightAct could not take within half a second is not fired later.
- **TC CHASE** on still means that nothing is sent. A **STANDBY** computer sends LightAct nothing; after a takeover the new
  LIVE computer's own LightAct starts at the next play, song change or cue trigger.

**TIMECODE**

- **LightAct's own time beside StruKture's.** The new **LIGHTACT** tile, and a line under the LightAct row, show where the
  song's timeline stands by LightAct's clock and how far it is ahead or behind, whichever way the row drives it. It is
  only shown: StruKture sends no seek to correct it. Frame lock is still TC CHASE's job.

**SHOW CHECK**

- A LightAct row on API is checked: its connection, songs without a timeline, and cue triggers that fire no section.

## 0.68.0

A panel for EZY Stage Design's lights, and one look for every waveform.

**WAVEFORMS**

- **Every waveform looks the same, with its lows, mids and highs.** Only WAVEFORM and DECK VIEWER showed them. The
  timeline, the overview, KEYFRAMES and SHOTZ were drawn in one flat colour, STEMS in each stem's colour, and CUE LANES
  and the BPM editor in grey. All of them now draw one waveform: your colour scheme's low, mid and high blended by how
  much of each a moment holds, a see-through peak around a solid core that shows how loud it is.
- **STEMS shows what each stem holds**: the bass reads low, the hats high. A stem's own colour is still its name and the
  bands where it plays.
- **DECK VIEWER reads every player alike.** The colour waveform of an NXS2 and the blue one of older players follow your
  colour scheme too.
- **Ice and Heat have stronger colours.** Their lows and mids were nearly the same.

**STAGE DESIGN**

- **Program EZY Stage Design's lights from KEYFRAMES.** The new STAGE DESIGN panel (+ PANEL) lists the fixture groups that
  are open in EZY Stage Design on this computer. One press makes a lane for a group's colour, level, look, speed, size,
  spread, side, out or zoom, or the same lane for every group. Colour is a COLOR with its strip. Press a look to key it at
  the playhead.
- **Any parameter of the fixtures, there and back.** ▸ PARAMETERS lists what a group's fixtures can do (pan, tilt, gobo,
  prism, focus, strobe …): one press makes the lane, and a value with a name, such as a gobo, is keyed at the playhead.
  EZY Stage Design sends such lanes with the values its song has now; edit them in KEYFRAMES, and it plays them back.
- **PLAY BAKE** sends the finished DMX of each song from StruKture, with EZY Stage Design closed. It goes out with
  ROUTING's DMX: same host, port and universes, dark under BLACKOUT and PANIC, held on a STANDBY. It is off until you
  switch it on.

**SET LIST, SONG LIBRARY**

- **The song library keeps a copy of your audio.** Every song you add has its original file copied into its own folder,
  `Songs\<song>\Source`, under the name it had. The song goes on playing the file you picked; if that file is moved,
  renamed or deleted, the copy plays instead of ⚠ NO AUDIO.
- **Songs you already had get theirs** the next time their show opens, in the background. None is begun while the show
  plays, a filler runs, or timecode or DECK SYNC drives it. A song whose file is already gone comes back by itself if its
  stems were ever made: Create stems had kept a copy.
- **Files dropped from Explorer keep their audio.** They used to reopen as NO AUDIO until you relinked them; now the song
  plays its copy in the library, and its stems can be made.
- **A new bounce saved over the old file** is not the library's copy: the LOG warns that the copy is the older audio.
  Relink audio… takes the new one into the song.
- **Packages and BACKUP use the copy too.** A song whose own file is gone still goes into a project package, and is not
  unpacked or fetched a second time on a computer that has its copy.
- The copy is checked against the song before it is kept, and StruKture never writes over one or deletes one. It is not
  made when it would leave the drive with less than 1 GB free: the LOG says so, and the song is added all the same.

**KEYFRAMES**

- **Every button in the bottom row shows.** In a panel too narrow for them, **+ COLOR**, **+ GROUP**, **CURVE LAB…** and
  the rest were cut off, with nothing to say the row scrolled. It wraps onto more lines now. It never grows while you
  press or drag, so the lanes stay under your pointer.

## 0.67.1

**STEMS**

- **INSTRUMENTAL plays.** The row said *no audio for this stem* for every song, whatever made its stems. It is now DRUMS,
  BASS and OTHER together, with its own waveform, S and → CUES. Songs you already separated have it too.
- **Progress comes as it happens.** Messages in the LOG are no longer cut in the middle of a word, and CREATING… 42%
  moves steadily instead of in jumps.
- The user guide gives the time DeFormer takes from CREATE STEMS to done, not only its separation.

## 0.67.0

A second way to make stems, and OTHER opens up.

**STEMS**

- **DeFormer, Meta's stem model, beside Demucs.** Settings › MODELS & PROJECT › INSTALL DEFORMER downloads it from Meta
  (about 800 MB, once). The list beside **CREATE STEMS** in the STEMS panel, and **Stems made by** in Settings, choose
  Demucs, DeFormer medium or DeFormer small. Demucs stays the default.
- **OTHER opens into its instruments.** With stems made by DeFormer, ▸ on OTHER shows electric and acoustic guitar, piano,
  keys, strings, wind, pitched percussion, sitar and sound effects, each with its own waveform, S, M and → CUES. Only the
  ones the song has are listed.
- **It runs on your computer**, on an NVIDIA GPU. After the download nothing about your songs or your show is sent anywhere.
- **It does not take a computer down twice.** If the computer restarts in the middle of a DeFormer run, DeFormer leaves the
  GPU alone until you reinstall it. Demucs keeps working.
- **It stays inside the graphics card's memory.** It works in smaller pieces than Meta's own code, and stops with a clear
  message when the memory that is free is not enough.
- DeFormer is Meta's, for non-commercial use (CC BY-NC 4.0). It is not part of StruKture or its installer.

## 0.66.0

Lyrics that hear more and land better.

**LYRICS**

- **GET LYRICS listens to the song several times and takes a vote** (NVIDIA GPU). Every reading of a song gets different
  words wrong, so it now keeps, word by word, what enough of the readings agree on. On a chopped, sample-heavy song
  checked by hand it got about half as many words wrong as before. It takes longer: up to a few minutes a song.
- **Two models are better than one.** With a second large model installed, both listen. large-v2 beside large-v3 is the
  best pair. The panel and the LOG show which models did it.
- **The language comes from the whole song**, not from the first half minute, so an intro of chopped vowels no longer
  turns an English song into another language. This one works on the CPU too.
- **Pick the language yourself** when it still guesses wrong. The new **language** picker in the LYRICS panel is kept with
  the song, so RE-SCAN uses it again.
- **Pasted lyrics hold their place.** ALIGN TO AUDIO and TIME TO VOICE look at the whole song at once and start from where
  each word was heard. A line the transcript missed, or a long run of one repeated word, no longer drags the lines after
  it out of time. Words later in a song had also drifted a little early, and that is gone.
- **Lines in brackets are kept.** PASTE LYRICS threw away a sung line written in brackets, like an echo or a backing
  vocal. It still leaves out headings such as [Chorus] and notes such as (x2).
- **Words whisper splits in two are one word again**: "y'all", "good-night", "qu'on". Subtitle credits in other
  languages ("Sous-titrage ...") are no longer taken for lyrics.
- **Lyrics in other scripts work.** On the CPU a line in Russian, Greek, Arabic or Japanese was dropped, and PASTE LYRICS
  came out empty. Word times for them come from the transcript: the aligner only knows A to Z.
- **A song no longer fails at its very end.** Now and then a transcription stopped with an error on the last moment of
  the audio, and worked when you tried again.

## 0.65.3

**SETTINGS › PLUGINS**

- **Open your own programs from StruKture.** Put a shortcut to a program into `Documents\StruKture\Plugins`, and
  Settings › PLUGINS lists it under YOUR PROGRAMS with an OPEN button. OPEN PLUGINS FOLDER shows the folder, and makes it
  the first time. The list belongs to your computer: no project carries it.

## 0.65.2

**TIMECODE OUT, CUE OUT, TRANSPORT**

- **A new project starts with every output off.** Closing a show, or making a new project after having one open, left
  its outputs on: LTC, MTC and Art-Net timecode, CUE OUT and its MIDI notes, and the transport apps went on sending to
  that show's machines. They are off now until you switch them on. Where they go is kept: the devices, ports, hosts and
  addresses you set, and your OSC destinations. MTC OUT comes back to the port it used last.
- Your saved shows are untouched: each turns its own outputs on when it opens. One saved before StruKture had LTC out,
  MTC out or transport apps opens with them off, not as the last show had them.
- A project you made while another show's outputs were on was saved with them on, so check TIMECODE and Settings ›
  TRANSPORT there once.
- **MTC and Art-Net timecode go out as soon as a show opens.** With no song's audio loaded yet, or missing, they read ON
  and sent nothing until a song loaded.
- **RESET DEFAULTS stops them.** It switched MTC and Art-Net timecode off in the panel, but they went on sending.

## 0.65.1

**ROUTING**

- **A new project no longer keeps the last show's routes.** Closing a show, or making a new project after having one
  open, left its routes in ROUTING, and a route set to ALL (every song) went on sending to that show's receivers. A new
  project starts with the example routes, and while a show opens no route sends until its own are in. The routes saved
  in your shows are untouched.

## 0.65.0

Key a color as a color.

**KEYFRAMES › COLOR STRIP**

- **A second way to key color.** Click **color** on a parameter's header, or press **+ COLOR**, and its lanes get a strip
  that shows the color they play along the song. Each color key is one swatch: click it, drag it, double-click for a new
  one. The red, green and blue lanes stay under it with the same keys, so keying them by hand works as it did and
  nothing you have changes.
- **A color picker** opens over the lanes: saturation and brightness, hue, alpha, or a hex color typed in. With the song
  stopped it changes the selected color key, or sets one at the playhead.
- **REC records your color live.** Turn it on, play, hold the mouse down in the picker and move: the color is keyed at
  the playhead and goes out through your live routes as you pick it. Let go and the take is tidied into fewer keys, one
  undo step. With REC off, a drag in the picker writes nothing to a playing song.
- **BLEND or HOLD** for each color key, and **F** keys the whole color when only the strip is showing.
- Colors recorded or picked this way are ordinary keys: ROUTING, the bridges, the exports and MCP read them as before.

## 0.64.2

**SET LIST**

- **Dragging holds still.** A file from Explorer held over the set list made the whole list jump up and down, and a
  song's row dragged to another place flickered with its line and the "not allowed" cursor: every step from one part of
  a row to the next counted as leaving the list. Now nothing moves but the line, and a quick drop is taken.
- **A song lands where the line is**: above a row when you hold it over its upper half, under it over its lower half.
  One place down and the end of the list work now; they did nothing before. A song let go where it was changes nothing.

## 0.64.1

Your whole show in Notch from one button.

**NOTCH BRIDGE › CREATE NOTCH PROJECT**

- **A Notch project with every OSC message of the show, ready to connect.** One button writes a `.dfx` that listens on
  the port StruKture sends to; opened in Notch Builder it makes one receiver for each message — named by song and
  source, with its address and range — and a moving meter for each, so you see what arrives. Stay in Notch until the
  meters are all there: Notch stops its scripts behind another window, and a few hundred take about a minute.
- **Every OSC route goes to Notch**: a route aimed at another app gets a copy aimed at Notch, in ROUTING like any other.
  Where your other apps' data goes does not change. An INT route goes to Notch as a FLOAT 0 or 1, because Notch reads
  an INT as 0.
- **So does every KEYFRAMES lane, routed or not.** The panel counts the lanes that have keys and no route — "also send
  12 lanes" — and the button gives each one, in every song, a route to Notch in ROUTING. Switch a route off or take it
  out and it stays out; switch **also send … lanes** off and only what you routed goes.
- **Export again when the show changes.** Your Notch project is never overwritten: it reads the new list, adds what is
  new, changes what moved on the receiver it has — connections stay — and marks what is no longer sent. A lane renamed
  in KEYFRAMES, or given another range, is changed in Notch too.
- `StruKture OSC.js` does the same in a Notch project of your own. Over MCP: `notch_export_osc`.

**LIGHTACT BRIDGE**

- LightAct: NEW TIMELINES FROM a template works when the template's layers carry very high ids, as layers made by outside tools do. It used to refuse with 'duplicate native object IDs'.

## 0.64.0

A lighter app on a big show, and a sweep of bugs that could cost you work or a cue.

**Speed**

- **A paused app does almost nothing now.** Every frame used to rewrite each readout on screen, changed or not: 200
  cues in CUE SHEET and 66 routes in ROUTING were written and laid out again sixty times a second. Only what changed
  is written, and rows out of view or untouched are not painted again.
- **ANALYZE no longer stutters while a spectrogram builds**: each step redrew every canvas of the app. Building one
  does not mark the project unsaved any more either.
- CUE CALLER rests while the playhead stands still.

**On the show**

- **PANIC stays at zero.** With a DJ deck, a live input, ESSENTIA or a plugin still streaming, the next frame used to
  write over PANIC's zeros. BLACKOUT now comes on with it, and the LOG says what still streams; release BLACKOUT to
  send again. PANIC on the LIVE computer stops the STANDBY's filler too.
- **BLACKOUT works with the song stopped**: pressed then, the zeros go out once, and releasing it gives the values at
  the playhead back. It used to reach the rig only at the next PLAY.
- **A timecode master that pauses and keeps sending its frame** (MTC, Art-Net or LTC under HOLD) stands still in
  StruKture now. The clock used to run on, so FOLLOW played past the stop and "incoming timecode stopped" was never
  said. FOLLOW pauses on that frame and chases again when the clock rolls.
- **A loop that ends at the song's end loops.** It used to stop the song.
- **Cues at the edges.** CUE CALLER, CUE OUT and the LightAct cue triggers no longer miss a cue right before the song's
  end or a loop's OUT, or one at 0:00, a loop's IN or the point you moved to; a small DECK SYNC or timecode correction
  neither skips a cue nor calls it twice, and neither does TEMPO on the move.
- TEMPO moved in a song's last moment no longer jumps back to its top.
- **TRANSPORT OUT sends the song that is playing**, also while another one is still loading.
- **LIVE ANALYSIS says NO INPUT and reads 0** when its input goes away, instead of holding the last sound.
- **One panel's error no longer takes the interface, and the outputs, with it.** The panel says that it could not be drawn
  and comes back by itself (**DRAW AGAIN** does it at once), everything beside it runs on, and the LOG names the error.
- **The LOG keeps its history when something fails again and again**: the same error counts on one line (×N) instead of
  pushing everything else out.
- **Timecode past midnight counts from 00.** MTC and Art-Net sent 23:00:05 for 24:00:05.
- **A computer name works as the Art-Net address** of timecode and DMX, and one that cannot be found no longer holds up
  the show clock; when that computer gets another address, StruKture finds it again within a minute or so. OSC bundles
  reach a broadcast address too.
- A timecode setting changed while the last one was still being applied is applied too, and Art-Net timecode waits for
  a complete address and says so.

**Your work**

- **Closing StruKture saves first.** Edits of the last two seconds were lost when you closed the window before the
  autosave ran. The app now writes them, and asks **Quit Without Saving** or **Keep Running** when it cannot.
- **Open, Open Recent and New save first too**, and ask when work is still unsaved (Autosave off, a failed save).
- **A save that failed is tried again by itself.** It used to wait for your next edit.
- An edit made while a save was being written is no longer marked as saved, two saves always land in order, and a show
  file that breaks while opening is never autosaved over the show you had open.
- **The song you picked last is the one that loads.** A slower song picked before it used to take over when it
  arrived, and could stop the show.
- **Stems, lyrics and imports go to the song they were made for**, also when you moved it, removed it or opened another
  show meanwhile; for a closed show they wait in the song library. IMPORT FROM ABLETON LIVE stops when its show
  closes.
- TRANSFER WORK never writes into a song you switched to while it measured.
- **A save, a package or an export that cannot be written whole says so and leaves the old file as it was.** On a full
  disk the part that fitted used to take its place. Paths of up to 259 characters work everywhere, and a read-only show
  file is never written over.
- **BACKUP**: a big file on a slow link is no longer given up after two minutes while it is still arriving, and two quick
  edits of the same part no longer lose the second on the STANDBY until the next one.
- A show whose tempo changes run past the end of a song opens: those changes are left out, and the LOG says so.

**Stems, lyrics and the installer**

- **NVIDIA cards with the newest drivers separate stems on the GPU again.** The installer did not recognise how those
  drivers name their CUDA version and put the CPU build in. If Settings › MODELS says CPU on an NVIDIA computer, press
  **REINSTALL STEM ENGINE** once; when it stays on the CPU, Settings now says why.
- **REINSTALL STEM ENGINE repairs a broken engine**: one whose install was cut short, or whose Python was uninstalled.
  The downloaded models stay.
- The lyrics aligner installs again: its label file was written broken.
- A Windows user name with an apostrophe no longer breaks the model downloads.
- Stem separation and transcription really run below normal priority now, so they give way to a running show.
- Cancelling an engine install ends everything it started, and a working engine is checked instead of called missing. A
  package that is just being exchanged is finished first, so a cancel never leaves the engine without its PyTorch.
- ESSENTIA analyses songs in long folders.
- `·`, `…` and `—` read right in the stem engine's messages and on the OSC and NDI viewer pages.
- Quitting, or switching a bridge or BACKUP off, on a computer at full load no longer ends in a crash or a freeze.
- Upgrading removes the previous version's interface files, and no longer adds one more firewall rule each time.

**Notch and TouchDesigner**

- Cancelling a Notch render takes about 2 seconds (it took 25), and a render that hangs is ended at its time limit.
- Baking a song longer than its Notch composition no longer changes the length written in other compositions.
- The TouchDesigner Recorder's **Stop** works while StruKture has not answered yet: the movie used to go on recording.
  Stopping a bake pauses StruKture and puts its loop back.

**New**

- **CUE OUT plays MIDI notes for a lighting desk**: one note for each cue TYPE, so every LIGHTING cue steps the desk's
  LIGHTING sequence, and so on (Settings › OSC & NETWORK › CUE OUT; off until you turn it on). TO GRANDMA3 builds one
  sequence a type, so the two fit together. SHOW CHECK says when the notes have no MIDI output.
- **CURVE LAB for models (MCP)**: `get_curve_lab` lists its behaviours, easings, shapes and presets, and `apply_curve`
  bakes a behaviour or stamps a shape on the lanes you name, as dragging it there does: one undo step, with `preview`.

**Bridges and OSC**

- **TOUCHDESIGNER BRIDGE and DISGUISE BRIDGE stay disconnected after DISCONNECT**, and a new HOST or PORT is asked at
  once. An answer still on its way used to bring the old connection back.
- **disguise LIVE goes with the set list.** On a FILLER, or a song that cannot run it, the fields play their own keys
  and the button reads **LIVE WAITS**, with why; the next song that can run it starts it again. It used to stay off.
- **Resolume lanes keep their dashboard dials** after the composition changes in Arena, and a big composition is read
  without rebuilding the whole list for every parameter.
- **One listener on an OSC port.** OSC INCOMING, AudioSlice and the SHOTZ plugin could be set to the same port: one of
  them heard nothing. The second is refused now and says who holds it.
- **Notch TEST LIVE** holds its position while the song changes.
- **For models (MCP):** `timecode_out` with `generator` never takes an input's engine, and one wrong argument changes
  nothing; `transport`, `add_cue` and `add_note` refuse a missing number by name instead of reading it as 0;
  `shotz_cuts` never answers with another song's cuts; Settings › MCP lists only the tools a model is offered.

**Notes, keys and cues**

- **Ctrl+Z after Relink audio** gives back the keys, notes and cues and keeps the new file's beats. It used to restore
  the old file's timing, or stop with an error.
- **Ctrl+Z during a drag** in SIGNAL NOTES or CUE LANES ends the drag cleanly.
- **⚡ AUTO** writes its notes into the song it was pressed on, never into the one opened since.
- A cue block dragged past the song's end and back keeps its length, and a band's hit on the very first frame counts.
- Group SELECT, stamps, shapes and QUANTIZE work on lanes with more than 100,000 keys.
- An older project opens with its own CUE OUT settings and cue types, not those of the show before it.
- TO GRANDMA3 shortens a long name with "…" and always keeps its timecode.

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
