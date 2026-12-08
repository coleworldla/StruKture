# StruKture — UI ↔ TouchDesigner contract

This document describes the **web-UI COMP** protocol (a COMP of your own that shows an HTML page in a Web Render
TOP and serves its values from a Web Server DAT; none is included) and the HTML stubs `nle-timeline.html`, `nle-note-sequence.html` and
`nle-curve-editor.html`. Those stubs are no longer in this repository; the contract stays as a
reference for the TouchDesigner side.

## Transport

| Mechanism | Detail |
|-----------|--------|
| **UI → TD** | Each frame, the HTML POSTs a JSON object of channel names → numeric values to `http://localhost:9980/output` (configurable in HTML as `TD_OUTPUT_URL`). |
| **TD → UI** | The web-UI COMP injects the last received values into `window._tdInput` before each draw; the page reads them as `channels` in the main loop. |
| **Resolution** | TD sends `td_resX`, `td_resY`; the canvas resizes to match the Panel / tox resolution. |
| **Panel pointer** | TD may send `td_lselect` (0/1), `td_u`, `td_v` (normalized 0–1) for touch/mouse inside the panel. |

## Pro override rule (critical)

If TouchDesigner feeds a **CHOP input** to the web-UI COMP with a channel name that matches an output channel, the UI control is **overridden** (typically read-only for that control). Use this for:

- Playhead driven by engine (`playhead01`)
- Loop / snap flags forced from transport
- Layout parameters owned by TD

If TD does **not** send a channel, the user interaction owns that value.

## NLE channel map (stub)

All values are **floats** in JSON over HTTP; TD CHOPs treat them as numeric samples. Booleans are **0** or **1**.

### Timeline / transport (user → TD)

| Channel | Range | Meaning |
|---------|-------|---------|
| `playhead01` | 0–1 | Normalized timeline position (0 = start, 1 = end of `durationSeconds` in model). |
| `zoom01` | 0–1 | Horizontal zoom (pixels-per-second scale). |
| `scroll01` | 0–1 | Horizontal scroll of the timeline view (view window into long projects). |
| `snap01` | 0 / 1 | Snap playhead / edits to grid (stub toggle). |
| `loop01` | 0 / 1 | Loop playback region (stub). |

### Layout (bidirectional)

Same pattern as `LAYOUT_*_RAW`: UI sends current values every frame; TD may override.

| Channel | Range | Meaning |
|---------|-------|---------|
| `LAYOUT_NTRACKS_RAW` | 1–16 (float) | Number of visible track rows in the stub UI. |
| `LAYOUT_PPS_RAW` | 20–200 (float) | Pixels per second at `zoom01` = 0.5 baseline; TD can clamp. |

### Optional engine feedback (TD → UI)

| Channel | Range | Meaning |
|---------|-------|---------|
| `playhead01` | 0–1 | When sent from TD, overrides scrubber (transport master). |
| `durationHint01` | 0–1 | Optional: TD can hint total length vs model for preview sync. |

## Note sequence (`nle-note-sequence.html`)

Musical grid is in **beats**; normalized playhead maps to `music.lengthBeats` from the project JSON.

### Transport (user → TD)

| Channel | Range | Meaning |
|---------|-------|---------|
| `playhead01` | 0–1 | Normalized over **note sequence** length: `currentBeat / music.lengthBeats` (clamped). |
| `zoom01` | 0–1 | Horizontal zoom for the roll. |
| `scroll01` | 0–1 | Horizontal scroll (view start beat / max scroll). |
| `snap01` | 0 / 1 | Snap edits to **0.25 beat** grid when enabled. |
| `strukture_notes_commit` | 0 / 1 | **Pulse:** UI sets `1` for **one frame** after **Commit**; TD detects rising edge and copies CHOP slots into `project.json` / Table DAT (see below). |

### Live note slots (UI → TD, MVP = 8 notes × 4 floats)

Empty slot: `nle_n{i}_start` **< 0**. When committing, TD reads up to 8 notes.

| Channel | Meaning |
|---------|---------|
| `strukture_note_count` | Number of active notes (0–8), float. |
| `strukture_n0_start` … `strukture_n7_start` | `startBeat` (negative = empty slot). |
| `strukture_n0_dur` … `strukture_n7_dur` | `durationBeats`. |
| `strukture_n0_lane` … `strukture_n7_lane` | Lane index 0–15 (stored as float). |
| `strukture_n0_vel` … `strukture_n7_vel` | Velocity 0–1. |

Optional metadata (`label`, `color`, `tag`) are **not** in CHOP for MVP—merge defaults in Python on commit or extend with more channels later.

### Layout (bidirectional)

| Channel | Range | Meaning |
|---------|-------|---------|
| `LAYOUT_NLANES_RAW` | 4–16 | Visible piano-roll lanes. |
| `LAYOUT_BEATS_VISIBLE_RAW` | 4–64 | Beats visible in the viewport (float; UI clamps). |

### Engine feedback (TD → UI)

| Channel | Range | Meaning |
|---------|-------|---------|
| `playhead01` | 0–1 | When sent, overrides scrubber (transport master). |
| `music_bpm` | >0 | Optional: override displayed BPM from TD (if present, UI may show read-only). |

## Curve editor (`nle-curve-editor.html`)

Maps **x in [0,1]** to **y in [0,1]** for motion shaping. Reference: [easings.net](https://easings.net/). Full preset list: [CURVE_EDITOR.md](CURVE_EDITOR.md).

### Channels (bidirectional)

| Channel | Range | Meaning |
|---------|-------|---------|
| `curve_mode` | 0 / 1 | `0` = **preset** easing index; `1` = **Bezier** handles. |
| `curve_preset` | 0–30 | Preset index (float; round to int). Matches `curve_eval.PRESET_NAMES` order (31 entries). |
| `curve_c0x`, `curve_c0y`, `curve_c1x`, `curve_c1y` | 0–1 | Bézier control points P1, P2 for `(0,0)`→`(1,1)`. |
| `curve_demo_x01` | 0–1 | Horizontal position of pink **preview** dot on the curve. |
| `curve_demo_y01` | 0–1 | Output (read-only preview): `y = f(demo_x01)`. |
| `curve_commit` | 0 / 1 | **One-frame pulse** after **Commit**; TD edge-detect to persist CHOP → `project.curve`. |

TD → UI override: if any of the above are driven from CHOP input, handles mirror TD (the override rule above).

### Sync with video NLE

- Video timeline uses `durationSeconds` and `playhead01` in `nle-timeline.html`.
- Note sequence uses **beats** and `music.lengthBeats`. To lock them: in TD compute `beat = (timeSec * bpm) / 60.0` and drive both UIs’ `playhead01` from the same clock, **or** maintain a single transport extension that writes both CHOPs.

## JSON project file (source of truth)

The authoritative edit list for sequences is **not** the CHOP snapshot. Persist:

- [schemas/examples/project.empty.json](../schemas/examples/project.empty.json) shape (includes `music` + `notes` + optional `curve`)  
- or TSV tables under [schemas/tables/](../schemas/tables/) (`notes.tsv`, etc.)

Python in **`strukture_model`** should:

1. Load / save `model/project.json` (or DAT exports).
2. Map `playhead01` + model `durationSeconds` to frame/time for **`strukture_engine`**.
3. On clip edits, write tables/JSON first, then refresh any UI DAT that mirrors state.

## Reload workflow

1. Edit `nle-timeline.html`, `nle-note-sequence.html`, or `nle-curve-editor.html` on disk.
2. Pulse **Reload** on the web-UI COMP.
3. If port or URL changes, update **Web Server DAT** and `TD_OUTPUT_URL` together.

## Presets

The stub does **not** use the preset banner. If you add preset channels to this page, name them `presetSave`, `preset_1`, … so existing tox wiring keeps working.
