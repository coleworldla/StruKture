# Note sequence (Vizibeat-style)

This package adds a **music-first note layer** alongside the video NLE model, inspired by [Vizibeat Note Sequence](https://vizibeat.com/docs/note-sequence/): place **notes** on a beat grid; at playback time the engine exposes **which notes are active** and their **phase** so you can drive TouchDesigner parameters, materials, particles, or CHOP chains—the TD analogue of feeding “signals” into a motion graph.

## Data model

Authoritative fields live in `project.json` (see [schemas/project.schema.json](../schemas/project.schema.json)):

| Block | Fields |
|-------|--------|
| **`music`** | `bpm`, `timeSignatureNum`, `timeSignatureDen`, `ppq`, `lengthBeats` |
| **`notes[]`** | `id`, `startBeat`, `durationBeats`, `lane`, `velocity`, optional `label`, `color`, `tag` |

- **`lane`**: vertical row index in the piano-roll-style editor (not MIDI pitch unless you map it that way).
- **`tag`**: optional routing key; the sample scheduler can aggregate velocity per tag for **Constant CHOP** channels.
- **`ppq`**: ticks per quarter for future quantization; the HTML stub snaps to **0.25 beat** by default.

Table import: [schemas/tables/notes.tsv](../schemas/tables/notes.tsv).

## UI

- `UI/nle-note-sequence.html` — separate page from the video timeline; same web-UI COMP POST protocol as `UI/nle-timeline.html` (both pages were the first prototype's and are not in this repository). Point a second web-UI COMP (or reload the same one) at this file when editing notes.
- Channel contract: [UI_TD_CONTRACT.md](UI_TD_CONTRACT.md) § Note sequence.

## Engine

- [scripts/note_scheduler.py](../scripts/note_scheduler.py) — pure functions: seconds→beats, pick **active notes**, build **Table DAT** rows; **`with_curved_phase()`** applies [CURVE_EDITOR.md](CURVE_EDITOR.md) shaping to `phase01`.
- [scripts/strukture_engine_setup.md](../scripts/strukture_engine_setup.md) — how to wire **`strukture_engine`** with a Timer CHOP or frame script.

## Quick wiring example

1. Load `model/project.json` in **`strukture_model`** (Python or File In DAT + parse).
2. Drive **`currentTimeSec`** from your transport (same clock as `playhead01` × `durationSeconds` if you unify).
3. Each frame, call `note_scheduler.active_notes_table_rows(music, notes, beat)` and write a **Table DAT** `active_notes`.
4. Use **Lookup DAT**, **Select CHOP**, or a small extension to map `tag` + `velocity` to target parameters.

## Out of scope (v1)

- MIDI file import/export
- Audio synthesis
- Full Vizibeat/Unreal feature parity
