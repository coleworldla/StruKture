# strukture_engine — note scheduler wiring

Use [note_scheduler.py](note_scheduler.py) inside **`/project1/strukture_engine`** (or your bootstrap root) with the rest of your transport.

## 1. Data inputs

- **Music + notes** — load from `model/project.json` (File In DAT + `json` module) or Table DATs that mirror [schemas/tables/notes.tsv](../schemas/tables/notes.tsv).
- **Time** — `time_sec` = global playback time in seconds (from `timeline`, `absTime.seconds`, or `playhead01 * durationSeconds` if shared with the video timeline).

## 2. Beat clock

```python
import note_scheduler as ns

bpm = 120.0  # from project.music.bpm
beat = ns.current_beat_from_transport(time_sec, bpm, loop_beats=32.0)  # optional loop
```

## 3. Active notes → Table DAT

Create a **Table DAT** `active_notes` with header:

`id` `lane` `velocity` `phase01` `tag`

Each frame (Timer CHOP → Script DAT, or `onCook` of a Constant CHOP + Script CHOP):

```python
# notes = list of dicts from JSON (project['notes'])
rows = ns.active_notes_table_rows(notes, beat)
# write rows to op('active_notes') — first row header, then one row per active note
```

Downstream: **Select DAT**, **Lookup CHOP**, or Python maps `tag` → target parameter.

## 4. Per-tag levels (optional)

```python
active = ns.active_notes(notes, beat)
levels = ns.aggregate_velocity_by_tag(active)
# levels['default'] -> drive one CHOP channel, etc.
```

## 5. Commit pulse from `nle-note-sequence.html`

When **`strukture_notes_commit`** rises to **1** on the web-UI output CHOP:

1. Read **`strukture_n0_start` … `strukture_n7_vel`** (see [UI_TD_CONTRACT.md](../docs/UI_TD_CONTRACT.md)).
2. Build note dicts with `ns.notes_from_chop_slots(me.inputCHOP)` or pass a dict of channel values.
3. Merge into your in-memory `notes` list and save `project.json` (assign stable `id` / `tag` as needed).

Example edge-detect pattern (conceptual):

```python
cur = parent().par.Commitread.eval()  # or read CHOP channel
if cur >= 0.5 and parent().fetch('prev_commit', 0) < 0.5:
    new_notes = ns.notes_from_chop_slots(op('ui_out'))
    # merge into storage DAT / JSON
parent().store('prev_commit', cur)
```

## 6. CHOP-only preview

For a quick visual without Table DAT:

- Use **Constant CHOP**; in a script, set one channel per `tag` from `aggregate_velocity_by_tag(active)`.

## Shaping note phase with a curve

If `project.json` includes **`curve`**, apply after `active_notes()`:

```python
import note_scheduler as ns
rows = ns.active_notes(notes, beat)
rows = ns.with_curved_phase(rows, project.get('curve'))
# use row['phase_shaped01'] for parameters
```

See [CURVE_EDITOR.md](../docs/CURVE_EDITOR.md).

## See also

- [NOTE_SEQUENCE.md](../docs/NOTE_SEQUENCE.md)
- [UI_TD_CONTRACT.md](../docs/UI_TD_CONTRACT.md)
