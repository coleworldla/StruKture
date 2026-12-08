# BPM markers and beat grid — 0.15.0

Open **BPM / BEAT GRID** from the transport. The green marker strips in Timeline
and Waveform open the same editor: click an existing BPM label, double-click
blank strip space to add a marker, or use **+ BPM** at the playhead.

## Analyze a song or a passage

1. Set **In** and **Out** in audio seconds, drag a span on the waveform, or choose
   **Use loop** / **Whole song**. **Zoom In/Out** gives a closer view of beat ticks.
2. Choose minimum and maximum BPM. Narrower limits help avoid half/double-time
   interpretations. Use at least four seconds of rhythmic audio.
3. **Analyze In/Out** proposes one BPM and beat phase for that passage.
   **Auto detect changes** scans overlapping windows and proposes persistent
   tempo changes plus beat ticks. Stop analysis is available while scanning.
4. Review the checked suggestions and seek to their beats. Choose **Use selected
   markers** to transfer them to the draft. This replaces the selected span;
   the prior tempo and grid phase resume at Out. Discard leaves the draft alone.
5. Edit each marker's start, BPM, and **Beat 1** reference. **Align start** places
   Beat 1 on the marker; **Beat 1 here** captures the playhead. Half/double buttons
   adjust metrical interpretation. The preview follows draft edits immediately.
6. **Apply grid** commits the draft as one undo step. Cancel discards it.

## What follows the map

Timeline, Waveform, note/keyframe grids, snapping, beat pulses, step sequences,
and beat/bar/phrase displays follow the local tempo and alignment. A marker
continues until the next marker or song end. Beat 1 is a phase reference and can
lie outside its range when preserving alignment around an In/Out edit.

Applying the grid preserves existing note start/end times, keyframe times,
cues, and lyrics in audio seconds. Notes can be deliberately moved onto the
corrected grid with Snap to grid. Maps and phase references save with songs and
projects; Ctrl+Z restores the preceding map and authored data. Existing maps
without explicit references retain their continuous phase.

Automatic ticks describe an inferred pulse grid, not individual drum-hit
transcriptions or verified bar downbeats. Sparse passages, subdivisions, brief
changes, and gradual tempo drift need review or smaller manually analyzed spans.
The editor uses constant BPM between markers; it does not create tempo ramps.

## Moving the grid onto the kicks [0.31.0]

A detected grid can sit off the music by a fixed amount — a third of a beat (locked to off-beat hats), 171 ms after the
kicks — or put the bars a beat late. The grid moves by its Beat-1 references and nothing else, so lane keys and notes stay
where they are in time while beats, downbeats, PHASE·BEAT / PHASE·BAR, the KEYFRAMES and SIGNAL NOTES bars, BAR RAMPS,
DOWNBEAT PULSES, swing and `/strukture/time` follow. A song without a map gets one at its detected tempo, with Beat 1 on
its first downbeat. Every move is one undo step and a `tempo` LOG line; it keeps the KEYFRAMES / SIGNAL NOTES view.

- **WAVEFORM** footer: **◂ / ▸** move the grid a 16th of a beat (Shift: a whole beat — the bars); **GRID ±x.xx** is how far
  it sits from the analysis; **ALIGN KICK** puts the grid line nearest the playhead on the kick there (Shift: that kick
  becomes beat 1 of a bar — a drop the downbeats put late); **ON GRID n%** is the share of kicks within 0.1 beat of a grid
  line, and a click moves the grid by the offset it suggests.
- The analysis finds kicks on 30-a-second frames (33 ms). ALIGN KICK reads the kick's attack from the decoded audio (the
  low band's envelope crossing half way to its peak, less the filter delay), to about a millisecond.
- **Grid confidence** (`gridConfidence`): `score` = the share of kicks on a line, `consistency` = how alike their offsets
  are (high with a low score = off by a fixed amount, which a nudge fixes; low = a wrong tempo, a sparse or syncopated
  kick), `offsetBeats` / `offsetMs` = their typical offset (positive: the kicks come after the lines), `suggestedOffsetBeats`,
  `downbeatShare` (of the kicks on the grid, the share on beat 1). Read from the audio for the active song, from the frames
  otherwise.
- **Bars count from a downbeat.** On a song without a map, PHASE·BAR, the BAR / BEAT dots and the phrase number counted bars
  from the analysis' first BEAT; they now count from its first DOWNBEAT (`gridBarBeatAt`), and a new map's Beat 1 defaults
  to it too. A song whose detected downbeats sat on beats 1, 5, 9 … streamed every bar a beat late. KEYFRAMES bars on a
  song without a map still count from 0 s — moving the grid once gives the song a map that everything follows.

## Signal Notes and Keyframes

For precise waveform alignment, open **BPM / BEAT GRID** and choose **BEAT
DETAIL** to show four beats around the playhead at the current BPM. Use **+ / −**
or the mouse wheel to zoom further, down to a 50 ms view. The wheel keeps the
time under the pointer fixed. **Shift-wheel**, **Alt-drag**, the arrows, and the
position slider pan through the song. **ZOOM IN/OUT** fits the analysis selection;
**WHOLE VIEW** returns to the entire song. Zooming and panning leave In/Out and
the tempo map unchanged.

Detailed waveform views read the loaded audio samples so individual transients
remain visible. If only cached analysis is available, reload the song audio for
fine detail. Close views show beat positions and view bounds in milliseconds.

Both editors display a green BPM strip above the ruler. It shows each tempo
change and a vertical guide through the editable area. The labels stay aligned
with the beat grid as you zoom and pan; click one to edit that marker, or
double-click empty strip space to add a marker at that audio time.

Use **View** in the Signal Notes header or Keyframes footer to show or hide:

- **Beat grid** — beat/bar lines and ruler labels.
- **BPM markers** — the BPM strip and tempo-change guide lines.
- **Section markers** — the song's section guides.

Each editor remembers its own choices on this device. These controls change
visibility only: snapping, the tempo map, note timing, and keyframe timing remain
active. Hiding the BPM strip returns that space to the editor.

The **4 BEATS** preset in each editor jumps to the playhead. **+ / −** and the
wheel can zoom further to a quarter-beat view, with stronger grid lines at close
zoom. **FIT** returns to the whole song.

## Copy and paste Signal Notes

Select one note, or select a group with Shift-drag / Ctrl-click. Choose **COPY
NOTES** or press **Ctrl/Cmd-C** while working in Signal Notes. Move the playhead
to the destination and choose **PASTE NOTES** or **Ctrl/Cmd-V**. The first copied
note lands on the local snap grid; the group keeps its beat spacing, durations,
lanes, velocities, and shapes. Pasting is one undo step. Overlapping notes or a
group extending beyond the song are rejected with an explanation.

**COPY SHAPE / PASTE SHAPE** still transfer only the curve and velocity between
existing notes. Text fields retain normal text copy/paste shortcuts.

## MCP

`estimate_bpm_range` returns BPM plus a suggested anchor and beat ticks.
`detect_tempo_markers` returns read-only marker/beat proposals for an In/Out span.
`set_tempo_map` accepts `{start, bpm, anchor?}` entries and applies the same
undoable time-preserving operation as the editor. `get_song` exposes the map — the saved one, whether or not the
song is the active one [0.24.2]; its `bpm` is the tempo the analysis detected. `set_grid_offset {offsetBeats}` and
`align_grid {t, bar?}` move the grid as the WAVEFORM controls do, and `get_song` / `get_analysis` carry `gridConfidence`
[0.31.0].
