# Export to LightAct — native curves from StruKture lanes

Released in 0.19.0 (2026-09-18). This is the developer document;
the user-facing text is in `docs/USER_GUIDE.md`. The OSC side of LightAct — transport, cue
triggers, routed values while StruKture runs — is `docs/LIGHTACT.md` and is unrelated: an export
makes a LightAct project that plays the automation **without StruKture running**.

```
Notch block ─► parameter profile ─► named lanes / vector groups (KEYFRAMES)
                                              │  keys + tempo map + captured moods
                                              ▼
saved LightAct project ─► targets by id ─► bindings proven from the node graph
                                              │
                        bake with an exact error bound · audit as written + after one Save
                                              ▼
                 verified backup ─► a NEW project beside the original (never the original)
```

A block supplies parameter *definitions*. It does not supply an animation: lanes are created
empty, playing an explicit constant, and the existing tools (keys, GENERATOR, BAKE, LYRICS) make
the motion.

## Two kinds of destination

This is a general LightAct **layer-control** exporter with an optional Notch extension. What
makes a control eligible is its saved structure, range, ownership, the project's build and the
layer's timing — never the layer's name. A Notch block and profile are needed only when a lane
claims to BE a Notch property.

| `BindingKind` | When | What is checked |
|---|---|---|
| `layer-variable` | any lane without a Notch identity: a video layer's Render › Opacity, a Volume, a crop, a custom variable — or a Notch lane whose row was switched to **VARIABLE** | storage, ownership, build, zero start, duration, fidelity. The helper reports the control's `consumers` — every node input one of its getters feeds ("Opacity" of "Render Texture") — and the row shows them: **WIRED** when the graph shows what it drives, **CUSTOM** when nothing reads it, something else writes it (a warning names it), or the graph could not be read. Evidence, not a certificate of the picture. Never blocks. |
| `notch-exposed` | the lane carries a Notch identity (made by NOTCH PARAMETERS…, or bound with `bindLaneToNotch`) | all of the above, and the row carries the evidence of the identity: **VERIFIED** (the control feeds that very property: same block bytes, composition GUID and attribute id, through one getter and one connection), **REMAPPED** (it feeds another property, another block revision or composition, or an ordinary control's consumers) or **UNPROVEN** (not wired straight in, or no graph). From 0.19.2 none of them blocks: the identity is evidence, not a lock — REMAPPED / UNPROVEN are warnings on the row and verdicts in the provenance. `expectedBlocks` still pins the block bytes of the VERIFIED rows. (`asVariable`, the 0.19.0 per-row withdrawal, is still read; the dialog no longer offers it.) |

The tags live in the preset and the provenance report; the strict package carries neither.

**What blocks, from 0.19.2:** only what the writer cannot do or would do wrongly — an unmeasured
LightAct build, a stale project, a destination that is gone, a non-zero layer start, a control that
is gone / renamed under its id / not importable / whose curve changed / bound twice, a colour group
without semantics, a longer layer without the hold,
and an export of nothing. A lane with no destination is `check.unboundLanes`: a warning, the
footer's count, `unboundLanes` in the provenance — `exclude` is how the user says it is on purpose.

**Rows follow their controls (`healRows`, 0.19.2).** Measured on the Fathom project: re-picking the
block of a Play Notch Block node makes LightAct delete and re-create every Notch variable and its
getter — new LAIds, freed ids handed to unrelated controls (the old `block_b_x` id came back as
`Brightness`), curves and `InputSource` of the old variables gone, all inputs re-wired. A saved row
is stale (`rowStaleReason`) when its id is gone, when the id now carries another name than the
`variableName` recorded at binding time, or when its curve id changed. `chooseDestination` heals
before it auto-binds: the one free importable control of the same name (and `variableGroup`, when
two share a name), else — for a lane with an identity — the one control proven to feed its
property, else the row is dropped and the lane shows NOT EXPORTED with the old control named
(`useLightAct().healed`). A stale row therefore never blocks `autoBindRows`, which skips lanes that
still have a row. `checkExport` keeps the same three conditions as hard errors for anything that
reaches it unhealed, so an id that changed hands is never written to silently.

**Bindings are carried to the project an export wrote (`carryPreset`, 0.22.8).** A preset is kept per
project FILE (`samePath`), and the export never writes the file it read: it writes
`<stem>__curves_<job>.la` beside it (`la_transaction.export_stem`), and a Save As in LightAct makes
another name again. Measured on the show: seven presets for one song down a chain of five files,
most of them with 0 rows — every file change meant linking the whole show again by hand.
`loadPreset` now falls back to `carryPreset(saved, project, id)` when the song has no preset for this
file: the newest preset with rows, ranked by kin (`projectLineage` = the folder, and the file name
without its `__curves_<job>` tails: same name +2, same folder +1, ties to the last saved), copied
under a new id and this file's path. It is a starting point, not a claim — the rows then go through
exactly what a saved preset goes through in `chooseDestination`: rows of a layer this timeline does
not have are orphans placed only where ONE layer can take them, `healRows` re-points what is stale
by name or proven identity, what neither finds is dropped and shows NOT EXPORTED, and `checkExport`
judges the rest. `useLightAct().carried` = `{ from, rows }` counted AFTER the heal (per song, in
`SongSession`), shown as a green line in BINDINGS with **START FRESH** (`clearCarried`: drop this
timeline's rows, keep the preset they came from). The carried preset is saved under the new path as
soon as the destination is read, so the next read of that file is an ordinary `known` preset.

**A timeline is the destination; a layer is a package (0.19.2).** The strict package addresses
exactly one layer (`target.layer_id`) and the vendored adapter is not edited, so an export to
several layers of a timeline is **one package per layer**, staged as one bundle
(`strukture.lightact-curve-bundle.v1`: `{ schema, packages: [...] }`; a single layer still goes
out as a plain package). `la_transaction.plan` validates every package through the adapter
against the SAVED project's fingerprint and applies each to the result of the one before it; two
packages never share a layer or a curve; anything one layer refuses (a later start, a wrong
duration) refuses the whole export before a file is written. The rest of the transaction is
unchanged — one frozen source, one semantic diff over the union of the curves, one backup, one new
project, one receipt (`layers` lists each layer's target, duration and count; the native-keys
document carries `layer_id` / `duration_seconds` per component). `bindings` takes `layer_ids`
and returns one report per layer from one process (the project is read once and a block — often
the same 244 MB file on several layers — is hashed once, `la_bindings._HASHED`).

On the page: `findTimeline` lists every layer of the chosen Group › Timeline; rows carry
`layerId` (rows from before 0.19.2 belong to the preset's destination layer); `checkTimeline`
runs `checkExport` for every layer that has a row — against that layer's own graph, start and
duration (`laneCoverage: false`) — and judges once what is about the whole export: is anything
bound, which lanes go nowhere. It is shaped like one `ExportCheck` plus `layers: LayerCheck[]`;
`holdSeconds` is the longest hold any layer needs. `runLightActExport` bakes a lane once per
layer it goes to (`bakeKey(layerId, trackId)`: the bake depends on the layer's duration), builds
one package per `LayerCheck` and audits every written curve against its own layer's duration.
`chooseDestination` reads all the graphs in one call, heals each layer's rows, places a row whose
LAYER is gone (a rebuilt layer has a new id) on the one layer that can take it, auto-binds by
identity layer by layer, and parks the rows of the project's other timelines
(`useLightAct().parked`) — looking elsewhere never heals, drops or reddens a binding. A by-name
suggestion that several layers could answer (every clip has an Opacity) is not made.

**Several songs, one export (0.20.0).** The helper never knew about songs: a bundle is packages
(and references) for layers of ONE project, so a whole show is just a bigger bundle. On the page:
- `runLightActBatch({ songs: ExportSongInput[] … })` in `lightactJob.ts` is the job;
  `runLightActExport` is the batch of one (same result shape as before). Each song is checked
  (`checkTimeline`) and baked on its own — its snapshot, its preset, its layers' durations — then
  ALL packages and references go out as one bundle: one frozen source, one backup, one new project.
  Refused before anything is baked: a song whose check fails (named), songs of different projects,
  two songs that write one layer ("a timeline takes one song"). Provenance: one song's record as
  ever; several → `{ generator, batch: { songs, layers }, songs: [record per song] }`. The audit
  runs per song against what the writer reports.
- `lightactStore.ts` keeps a session per song (`SongSession`: preset, parked rows, reports, hints,
  heal notes, what was carried, check). The top-level `preset … check` are the session of the song IN VIEW
  (`songId`); the others wait in `sessions`. `songContext(id)` gives a song's lanes / groups /
  timing / duration from `songDataFor(id)` — the active song's live arrays when it is the active
  one — so a song need not be open. Timing = the analysis' (`beatDur`, `tempoMap`) when the song
  was opened this session, else its saved tempo map; with neither the check carries an error (the
  beat length is only in the analysis). `selectSong`, `readProject`, `chooseDestination` and
  `prepareAll` take turns through one promise chain (`inTurn`): each awaits the helper, and one that
  started for a song must not finish into another song's bindings. `prepareAll` walks the set list
  once per project read and gives every song with lanes its session; `batchSongs` is what EXPORT
  ALL takes (check ok, a live row, not skipped), in set-list order.
- `matchTimeline(catalog, songName)`: lower-case letters and digits, a `_TC_hhmmssff` tail dropped;
  exactly one equal name, else exactly one containing / contained name, else none.
- AUTO-LINK in `chooseDestination`, after the identity auto-bind: a by-name hint whose control is
  `direct` in a layer's binding report (wired straight into a Play Notch input) becomes a row;
  every other hint stays a hint.
- UI: `panels/LightActExport.tsx` (songs column) + `shell/LightActExportDialog.tsx`
  (`LightActExportBody`, the former dialog without its scrim), registered as panel `lightact`
  (`dock/tree.ts`, `panels/registry.tsx`; it opens large). KEYFRAMES' button opens the panel.

**Reference curves — a layer's Mapping (0.19.4).** Measured on 2026-09-18 from a project whose user keyed a
Mapping by hand in LightAct 4.16.0 and saved: the control is a variable of `Type 89` whose
`Data.SrcData.Parent` is the LAId of a `Viewport.Objects[]` entry; its curve (also `Type 89`) holds
`[x, y, OBJECT_ID, mode]` — the third field, a constant sentinel `4294967294` on every Float curve,
is the LAId of the object selected FROM that key on; `y` is only the key's height in the curve
editor. LightAct wrote mode 2 on the first key, mode 1 on the keys its user added, left its default
end key `[1.0, 0.5, 4294967294, 2]` in place and set `InputSource` to 3. `scripts/lightact/la_reference.py`
writes exactly that and nothing cleverer; the vendored Float adapter is not edited. How LightAct
evaluates such a curve between keys was observed by its user (the mapping switches at a key and
stays), not measured.
- Catalog: `annotate_catalog` adds `reference: { options, current, keyed }` to a Type-89 control
  with one curve on a layer that starts at 0. `options` = the Viewport objects of a KIND some
  layer of the project already uses as a mapping (a 3D prop nobody maps to is not offered).
- Transport: `references: [{ name, layer_id, variable_id, curve_id, duration_seconds, keys:
  [[seconds, object id, editor height], …] }]` beside `packages` in the curve bundle (which may then
  have no package at all). `la_transaction.plan` applies them after the Float packages, in the same
  transaction; the changes join the report, so the one semantic diff allows exactly `Keys` of those
  curves and `InputSource` of those variables. Refused, all or nothing: an object that is not an
  option, a first key not at 0, two switches on one native time, a control that is not Type 89, a
  layer that starts later, a wrong duration, a control written twice.
- Page: `LaBindingRow.choices` (objects in band order) makes a CHOICE row — verdict `choice`, never in
  the strict Float package. `choiceBand(v, n) = min(n − 1, floor(v · n))`. `bakeChoiceLane` takes the
  switch times from the lane's analytic model, not from samples: a const piece is one band, a STEPPED
  jump switches at the step's own time (not along its export ramp), an eased piece — monotonic —
  crosses each band edge once (bisection); times go onto the native grid, two on one grid point are
  one. `choiceNativeKeys` predicts the tuples the helper writes, and the job's audit compares them
  with what was written, object ids and all — there is no error to bound.

**Enum curves — a layer's Blend mode (0.20.2).** Measured on 2026-09-19 from a Blend mode keyed by
hand in LightAct 4.16.0: variable `Type 2`, `Normalize: false`, `Data.SrcData = { Enumerator: 6,
Value, Min: [0], Max: [20], Labels: [] }`; its curve `Type 2` with keys `[x, (entry − Min) / (Max −
Min), 4294967294, mode]` — the user's entries 17, 1 and 8 came out as y = 0.85, 0.05, 0.4; the third
field stays the sentinel; added keys got mode 1. Whether LightAct interpolates an enum between two
keys of different height was NOT measured, so the writer does not depend on it: `_enum_keys` writes a
switch as TWO keys `ENUM_GAP` (2e-7 of the layer) apart — the old height just before, the new one at
the switch — and the end key carries the last height, so every stretch is flat. The entries' NAMES
are not in a project (`Labels` is empty; they belong to LightAct's built-in enumerator): `enum_options`
uses `Labels` when a control has them, `ENUMERATOR_NAMES[enumerator]` when known, else the number.
`ENUMERATOR_NAMES[6]` (0.20.3) is Blend mode's 21 names, read off the layer's dropdown in LightAct 4.16.0 top
to bottom with Normal = 0 (the value 44 of the measured show's 48 layers hold); a list is used only for a control
whose range has exactly as many entries, so another build's longer list falls back to numbers. Enumerators 5
(Clip mode) and 13 (Play mode) are not named yet. `checkExport` labels a row's choices by the catalog's CURRENT
name for their id, so rows saved by number read as blends.
Catalog: `reference: { kind: 'enum', options, current, keyed, min, max }` on a `Type 2` control with
one curve, integer `Min` / `Max`, 2–64 entries, on a layer that starts at 0 (Blend mode, Clip mode,
Play mode …). Transport: a reference entry with `kind: 'enum'` and keys `[[seconds, entry], …]`. Page:
the same CHOICE row (`choices` = entries in band order); `enumNativeKeys` predicts the tuples and the
job's audit compares them with what was written; `optionLabel` shows a nameless entry as “Blend mode 17”.

**A whole number a Notch block exposes (0.20.5).** Measured on 2026-09-19 from a `Blend Mode` of a
Custom Shader Post Effect (a float 0…3 in the block's profile) keyed by hand on the Notch layer: LightAct
makes it a `Type 2` variable with NO range (`Min [-536870911]`, `Max [536870911]`, `Enumerator 0`, no
`Labels`) — a height over that range cannot tell 0 from 3 in float32, so `enum_range` refuses it and
`annotate_catalog` replaces its `unsupported_reason` with what to do (give it a Min and a Max in
LightAct, save, refresh). With `Min [0]` / `Max [3]` it IS the enum format: keys dragged to the top were
`y = 1.0`, to the bottom `0.0`, one between `0.69075822`. Two differences from a layer's own Blend mode,
both reproduced: **InputSource** — LightAct's own controls are 2 unkeyed / 3 keyed, a Notch parameter 0
unkeyed / 1 keyed by hand, so bit 0 is “plays its curve”: the writer sets `InputSource | 1` and `keyed`
reads that bit (the vendored Float adapter writes 3 on Notch floats, which plays); and the hand-made keys
were all mode 1 where the writer's end keys are mode 2 — with every stretch flat the mode cannot change
what plays. New evidence from the saved projects: LightAct INTERPOLATES an enum between two keys (a saved
Blend mode held `Value 18` between its keys for 17 and 19) and ROUNDS (`Value 19` on a key of height
0.95 = 18.9999998 in float32) — which is why every switch is two keys a hair apart.

**The project's OSC IN list (0.21.0).** Measured in a 4.16.0 project: `OSC.Table` = `[{ LAId, LAType 10,
"Address.root", Label, Variable (the control's LAId), Component, Regenerate }]`, one entry per line of LightAct's
OSC IN window; generated addresses are `/la/lv/<timeline>/<layer>/<variable>` in LightAct's own spelling
(`reveal_thresh` → `revealthresh`) — the rule is not reproduced, the address is READ. `strukture_lightact.osc_in`
adds `catalog.osc_in`: each entry with group / timeline / track / layer ids and names, the control's group, name,
native type and saved value; an entry whose control is on no layer (a global variable, a viewport object) comes
back with nulls. `engine/lightactOsc.ts` (pure): `planOscLinks(catalog, songs, mappings)` → a row per address —
song = the one whose name matches the timeline (`matchTimeline`), lane = first the one the song's EXPORT bindings
tie to that control id under the same name, else the one lane whose normalised name is `layer+control`, the
control, or the address's last part (two that fit = none), status `linked | ready | no-lane | no-song | global`;
`routesForLinks` → routes `kf:<lane>` → the address, `addrAuto: false`, that song, INT for native types 2 / 3;
`routing.addRoutes` adds them in one change. UI: OSC COMMANDS › SOURCE `lightact-project`
(`LightActProjectView`), its own small store `useLightActOsc` / `readOscProject` so reading the list never
disturbs an export being prepared.

**The range from the block (0.22.2).** A hand-typed Min / Max does not last: LightAct re-creates every Notch
variable at a block reload, rangeless again (seen on the show: a Blend Mode set to 0…3 was ±536870911 two saves
later). The range is in neither the variable nor the Play Notch pin (measured: both rangeless; typing Min / Max
changes ONLY the variable's `Data.SrcData.Min / Max`) — it is in the BLOCK: the exposed property's `minVal` /
`maxVal`. `notch_profile.block_index` keeps `ranges` per composition (`{ min, max, stored }` of one-channel
numbers), `la_bindings` reports it per Play Notch input as `block_range`, and the page's `applyBlockRanges(catalog,
reports)` (run when a timeline's wiring is read) opens a rangeless Type 2 control wired straight into such an input
as `reference { kind: 'enum', options min…max, fromBlock: true }` — only when the range is whole numbers of 2…64
entries AND both the block's stored value and the control's saved value lie inside it (a parameter left at Notch's
default 0…1 while it stores 2 has not said its range: its `unsupported_reason` says so). The job sends such a row
with `range: [min, max]`; `la_reference._requested_range` refuses a control that already has ANOTHER usable range
(its user's is never replaced), a saved value outside it, and a malformed range, returns nothing to do when the
control already has that range, and otherwise `apply` sets `SrcData.Min / Max` and keys over it. `semantic_diff`
lets exactly that through (`range_ids`: `Min` / `Max` under `/Data/SrcData` of that variable, nothing else of it).

**Binding (`bindRow(trackId, variableId, replaceRowId?)`).** Any lane to any importable control.
With `replaceRowId` the row is re-pointed in place (the control chip on a row); without it the
control is added (fan-out), except that the lane's rows in error are replaced. A control another
lane holds is moved, with a LOG line. The picker is `shell/LightActControlPicker.tsx`: every
control under its LightAct group with id, `current_value`, `controlDrives()` (direct Notch targets
or consumers from the binding report) and its holder; the search covers all of it.
**+ create a lane from a control** (`createLaneFromControl`) makes an empty float lane named after
a LightAct control, bound to it, at the value the project has saved (`current_value`, which the
helper adds to the catalog — the vendored catalog code is not edited). Values are 0–1 of the
control's range (0–1 = 0–100 %); nothing is converted twice. Controls the writer cannot take stay
in the list, greyed, with the adapter's reason.

Measured on the real show (read-only, 2026-09-18): Fathom › Track 2 › video layer `14 - Too` ›
Render › **Opacity** has TWO getters — one into `Render Texture › Opacity`, one into a `Larger`
node (the template's skip-when-zero test) — so a generic control is judged by all its consumers,
not by one wire. That layer lists 11 exportable controls (Opacity, Volume, four Crop edges, four
Channel multiplies, Blend strength). Not yet done for it: a real export with a rendered check at
0, an intermediate value and 1 — an in-memory plan is not a visual test.

**Timelines from the set list — CREATE TIMELINES.** One LightAct timeline per set-list song, the song's sections as the
timeline's SECTIONS, the song's TC offset as the first one's Start TC, written through the same transaction as the curves.

*Measured* (2026-11-04, five saves LightAct 4.16.5 made of one small project, one step at a time —
`scripts/lightact/tests/samples/`, `NOTES.md` there; read with `tests/diff_samples.py`, which matches records by LAId):
- a timeline (`Groups[].Timelines[]`, LAType 19) is the record LightAct made in sample 1 — 45 fields in a fixed order,
  three tracks, `Duration` (float32 seconds) with `AutoDuration` true, its seven `OSC.Bind` transport rows in the id form;
- a CUE is a timeline SECTION (`Sections[]`, LAType 31): `Pos` = [start, length, 0.0]; sections run back to back from 0
  (a cue's length is edited by moving the next one's start) and `Duration` follows the last end; each carries its own
  `OSC.BindV2` (LAType 10, `/la/playctrl/cue/`, regenerated by LightAct): two LAIds; `DMX.CueX/Y/Z` are -1;
- Start TC is a SECTION's: `OffsetStart` seconds (01:00:00:00 = 3600.0) with `Mode` 1 on the first one; LightAct then set
  the timeline's `ShowOffsetLabels`. No timeline-level TC field; no TC frame rate stored (`Groups[].TC.Provider` 0);
- LightAct gave new objects ids it had free (28, 29, then 330… with ids up to 451 in use) — but not 5, nor 15–20 and 27,
  which it already HELD for asset folders it wrote only in its next save; times are float32, written by LightAct's Save
  truncated to 8 decimals;
- `Markers` (LAType 30, a point in time with its own OSC row) exist and are not used.
`la_timeline_format.py` holds all of it: `new_timeline` and `new_section` reproduce LightAct's own records field for
field, in order, with their number types (tested against samples 1–3), but for one: a new timeline, and a copy of a
template, is on Stop when the project opens [0.72.2] — `BehOnOpen` 0 with `PlayOnOpen` false (1 with true is Play, 2 is
Pause, LightAct's own: it draws a paused timeline); `MEASURED_BUILDS` = 4.16.5, 4.17.0 and
4.18.0 (`RECORDS_417`: the last two store the same fields); any other build is refused
(`UNSUPPORTED_LIGHTACT_BUILD`) and the catalog says `timeline_format.writable: false`.

*Chosen, not measured:* StruKture marks its sections in the section's own `Notes` (`OURS_NOTE`) — a field LightAct writes
itself, so it survives a Save, where an unknown field might not (to be confirmed on the first project LightAct saves);
new ids count on from the highest id below LightAct's own range (1,000,000,000 and up), skipping any that an integer
field names — never a gap below the highest, which may be one LightAct holds without having saved it (452… on samples
0 and 1); a Start TC is the label in seconds, frames at the project's nominal rate (only whole seconds were measured);
a label outside a day or with too many frames blocks its song (`tcStartOf`).

- Transport: `timelines: [...]` beside `packages` / `references` in the curve bundle — an `export` like any other, so the
  native host's command allow-list is unchanged. An entry is `create` (`group_id`, `name`, `length_seconds`,
  `tc_start_seconds`, `cues: [{name, seconds, color}]`) or `update` (`group_id`, `timeline_id`, `timeline_name`,
  `tc_start_seconds`, `cues: [{name, seconds, cue_id?}]`, `remove: [ids]`). The page plans (`engine/lightactTimelines.ts`);
  `la_timelines.apply` checks the plan against the saved project and writes it; `la_transaction.plan` applies timelines
  after the Float packages and the references and reports them as `timelines` (never as curve `changes`) with
  `timeline_paths`.
- Rules, all or nothing: the first section starts at 0, starts increase as stored, all before the timeline's end, each
  section ends where the next starts (`layout`: float32 starts, each length float32 of the distance to the next, the last
  to the end); a new timeline never shares its name key with one of the project (`name_key` = the page's `nameKey`: the
  `_TC_hhmmssff` tail dropped, letters and digits) — a song that has one is an update; an update keeps the timeline's
  `Duration`, writes only a timeline whose sections are all StruKture's or LightAct's untouched default `Section 1`
  (`adoptable`: the one section, field for field the record LightAct makes — `Section 1`, no notes, 0 → Duration,
  unlocked, its fades and levels as made — its id, OSC row, colour and DMX numbers aside, which are kept; a Start TC on
  it is taken over only when it is the song's, else the song is BLOCKED: a TC its user typed is never replaced), and
  names every one of them (kept, changed, or in `remove`); any section made by hand blocks the timeline —
  sections tile, so ours would move it; names are written exactly as sent (no C0/C1 controls, no end spaces, ≤ 200).
- KEEP is one rule on both sides (`la_timeline_format.keep` / `keepsAsIs`): StruKture's section, same name, start within
  `time_tolerance(start)`, end within twice that of where the next starts, the same Start TC — tolerance = 2⁻²⁴ of the
  time (float32) + 1e-8 s (LightAct's 8-decimal Save), given to the page as `timeline_format.time_tolerance`. A plan made
  from the copy an export wrote has nothing left to write, before and after a modelled LightAct Save (tested at 22.3 and
  100.1 s, which float32 cannot hold exactly).
- Proof: `semantic_diff` takes `appended` (a group's `Timelines` may grow by exactly the new ones, at the end) and
  `free_paths` (an updated timeline's `Sections`, and its `ShowOffsetLabels` when a Start TC switches them on), and
  nothing else; `la_timelines.verify` then reads the ENCODED bytes back and compares each touched timeline WHOLE with
  what the PLAN makes of it: the sections' places recomputed from the starts that were asked for and the timeline's end
  (never `apply`'s own numbers — a review planted a gap before the end, shifted starts and a reused id in `apply`, and
  each stops the export before a project exists), every record rebuilt through the format module, every start within
  the tolerance of the one asked, the sections back to back from 0 to `Duration`, every LAId of the copy once and no new
  one the source used. The page then checks the receipt against its plan (`receiptMatches`) with LightAct's tolerance,
  not the error the helper reports.
- Timing: each section in the receipt carries `stored_seconds`, `length_seconds` and `error_seconds`, each timeline
  `max_error_seconds`; the panel states the worst distance from the SONG section's own start (“every section within … µs
  of the song section's start” — a first section within 1 ms of 0 that was written at 0 counts with its real offset): at
  most 2⁻²⁴ of the time as written (9 µs at 2:30), and LightAct's Save moves it by under 1e-8 s more.
- Page: `planTimelines` — per song a pick (a timeline, NEW, SKIP), else AUTO: the timeline the song's bindings aim at,
  else the ONE whose `nameKey` equals the song's (two are a pick, never a guess), else `matchTimeline`'s loose match (said
  on the song); a timeline two songs want goes to a pick or binding before a whole name and a whole name before a loose
  one, then set-list order — a loose match that loses makes its song a new timeline, any other loser is BLOCKED. A
  timeline whose length or sections the helper could not read, or that has a section made by hand, is BLOCKED on the
  page, so it never fails the export of the others. `sectionCues` (the operator's sections else the analysis', time
  order, the later of two within 1 ms, none in the timeline's last millisecond or after it, a section within 1 ms of 0 is
  at 0, else a `Start` section before the first; none → one section over the whole song; colours from the sections),
  `reconcileCues` (StruKture's sections and the adoptable default paired by name, then in order; the rest removed; a new
  section takes the song section's colour, an existing one keeps its own). The Start TC = `tcToSec(tcOffset, nominal
  fps)`. UI: `panels/LightActTimelines.tsx` in the LIGHTACT BRIDGE panel (CREATE TIMELINES…; it follows the set list,
  analyses, sections and lanes), state and LOG lines in `engine/lightactTimelinesStore.ts`. No MCP tool.
- Not written: the song's audio (Cole places it in the show folder and on the timeline himself), layers, markers; an
  existing timeline's length; a section made by hand.
- Tests: `scripts/lightact/tests/test_timelines.py` on the samples (the records against LightAct's, the ids, the write,
  the take-over, the refusals, plans from the copy as written and after a modelled Save, whole-record read-back, end to
  end through the real CLI, the app's bundle list), `lightactTimelines.test.ts`, `lightactTimelinesStore.test.ts`,
  `lightactTimelinesE2E.local.test.ts` (the real helper on sample 4: plan → write → receipt → the copy read back and
  planned again to nothing; another build planned and refused by the helper itself).
- To check in LightAct on the first real project: the new timelines and sections open and play, a Start TC chases,
  StruKture's Notes survive a Save there, and that copy read back plans to nothing.

## What is supported, and what is refused

| | |
|---|---|
| LightAct build | the builds the vendored `WRITER_BUILDS` lists (0.31.0): `4.16.0-0-geeb329161` (`native_save_verified` — written keys measured through LightAct's own Save) and `4.16.5-0-g99f45723d` (`native_save_pending` in the vendored table, promoted to `native_save_verified` by `la_transaction.NATIVE_SAVE_MEASURED` — a 4.16.5 save of the real show measured identical in format to its 4.16.0 save: the same 147 object shapes, top-level layout, minified encoding and number spelling; all 115,666 keys with the same count, modes and sentinels; 2,624 of 2,646 Float curves byte-identical, the rest re-rounded by at most 1.8e-8 — the same as two 4.16.0 saves of one show; the 90 null-id getters of 0.22.7 came back with real ids — and its own Save of an exported project measured: 50 curves, 143,130 keys (Float lanes, Mapping and Blend mode) written into a 4.16.5 save, opened and saved in LightAct 4.16.5, came back with every key count, mode and object id unchanged, every coordinate within 1e-8 of what was written (the 4.16.0 save model's numbers) and every variable still playing; LightAct changed nothing else but view state (timeline pan / zoom, a selection, a control's resting value)). Later builds are listed by `la_transaction.LATER_BUILDS`: `4.17.0-0-ga53e80a17` (0.60.1, `native_save_pending`) and `4.18.0-0-g39c26b16a` (0.69.2, `native_save_verified`: into 4.18.0 saves went an Opacity lane with eases, a smooth stretch and STEPPED jumps with a Mapping choice, 410 keys, and four lanes of a real Notch block with its layer's Opacity, 186 keys; opened in LightAct 4.18.0 the picture was within 1 % of the lane at 50 points and every Notch-bound control within 4e-5 at 41, and its own Save kept every key count, mode and reference, coordinates within 1e-8). A build listed as pending gets the panel's note to open the new project, check it plays and save it once. Any other saved version is refused before anything is written — the Float packages by the vendored `plan_import`, a bundle of reference curves alone by `la_transaction.plan` — and the panel says which builds it takes. Existing keys of a destination must have the measured `[time, value, sentinel, mode]` layout (`mode` in −2, 0, 1, 2), in every build. The catalog carries `writer_version` (the project's build, or null), `writer_evidence` and `supported_writer_versions`; on a pending build `checkExport` adds a warning to open the new project in LightAct, check it plays and save it once. |
| Destination | an existing **Float** variable (`LAType 6`, `Type 1`, range 0…1, one absolute curve) on a layer that **starts at 0** (within 0.1 ms — see *Not yet supported*). Vectors go to 2 / 3 / 4 separate Float variables. |
| Not written | native vector / colour / integer / boolean / enum / texture variables; new tracks, layers, variables or graph connections; layers placed later on the timeline (a start more than 0.1 ms off 0). New timelines and their sections: CREATE TIMELINES (above), into LightAct 4.16.5, 4.17.0 and 4.18.0 projects. |
| Timing | song-local seconds from 0. The show offset (`tcOffset`, e.g. 01:45:00) is recorded in the report and **never** added to a key. Nothing is shifted or stretched. A lane that runs past the layer's end is exported up to the end (0.20.4: `buildLaneModel` clips its pieces at `duration`, a jump after the end never happens — the old value is held —, `keysAfterEnd` counts what is left out; the end key is the lane's value AT the layer's end); a layer longer than the song needs the explicit *hold the last value* option. |
| Curves | linear, smooth, ease-in, ease-out segments, per key, on a piecewise tempo map, through the mood stack **as captured at export**. |
| STEPPED jumps (0.19.3) | A jump's boundary timing is a different guarantee from the continuous error bound, so it is exported under a **separate, stated criterion**, never under that bound's name. `buildLaneModel` turns a STEPPED segment that changes value into a const piece and a `ramp` piece `stepRampSeconds` long (preset `stepRampMs`, default 1 ms, never narrower than 6 guards) that ENDS at the step; both ends are snapped to the native time grid (`serializeCoordinate(t / D) * D`), so as written they are exact, and the next piece starts on that grid point. `chordError` leaves ramp pieces and a guard of `1e-7 · D` on either side out of the continuous bound (one native Save moves a key's time by up to ~4e-8 · D); `auditSteps` checks the criterion on the keys — one key at the window start with the old value, the very next at its end with the new one, each within the guard — as written, after one Save, and again on what the writer reports; `verifyLaneModel` proves the model against playback on both sides of every window. Only LINEAR keys are written: native Hold (mode 2) is stored by the writer, but how it plays at the boundary was never measured, and the brief rules out relying on storage alone. Playback holds the old value AT the step's exact time (`b <= nextBeat`) and has the new one right after; the export reaches the new value at the step's grid point. The result and the provenance (`fidelity.steps`) carry the count, the ramp length, the worst arrival error and the criterion's text. |
| Key-on-key jumps (0.20.1) | Two keys closer than `MIN_SEGMENT_BEATS` (1e-6 beat) whose values differ are a jump with no held segment to put the ramp in. `buildLaneModel` cuts the pieces already laid down back to the window's start (`pieces.pop()` / `tail.t1 = r0`, never back into the previous step's window) and runs the ramp from the lane's value THERE (`evalPiece(tail, r0)`) to the new value, ending at the jump; everything else — grid snapping, `chordError`'s guard, `auditSteps`, the choice bake switching at `p.at` — is the STEPPED path. A jump on the very first beat needs no window: the lane simply begins on the new value. `verifyLaneModel` compares the MODEL with playback on both sides of a window (the ramp may start on a moving piece, so its own `v0` is not the test). |
| Steeper than the time grid (0.20.4) | A key's time is a float32 share of the layer rounded to 8 decimals: a grid of ~6e-8 · D (10 µs on 170 s), and a Save moves a key by up to ~4e-8 · D more. A corner of the lane lies BETWEEN two grid points; with slope `s` the chord across it is off by up to `s · h / 4` in value — over 1e-4 for anything steeper than ~20 / s (0 → 1 in under 50 ms), whatever keys are chosen. That used to be `FIDELITY_LIMIT` (“changes faster than LightAct's time grid can follow”, first met on a show lane with cuts drawn 0.001 beat apart). The bound is now stated in TIME where it cannot be met in value: **at every moment the exported value is within the target of the lane's value at a moment no more than `timingSeconds(D)` = 4e-7 · D away.** `bakeOnce` stops subdividing a stretch no longer than `TIMING_STOP_SHARE` (3e-7): both ends are on the lane and the lane is continuous (jumps are ramp pieces, never spanned), so every value on the chord is the lane's own at a moment inside the stretch; the halves of a stretch it does split stay ≥ 1.1e-7 apart — two keys through a Save — and a seed closer than `SEED_MIN_SHARE` (1e-7) to its neighbour is dropped (step-window ends never are). `auditKeys(model, keys, D, { target, original })` applies it only to a stretch over the target in value: a short one counts by how far its ENDS are off the lane (so a key bent off the lane is still caught), and keys a Save moved (≤ `SAVE_SHIFT_SHARE`, checked) are compared at the times they were written for — the saved curve is the written one played that little earlier or later. `timedChords` counts the stretches; `BakedComponent.timedChords / timingSeconds`, `LaneAudit`, provenance `fidelity.timing { seconds, stretches, criterion }`. A gentle lane has none and bakes to the keys it always did (the goldens are unchanged). Proven in the tests against PLAYBACK, independent of the baker: for dense moments around every cut, the distance from the exported line to the range playback covers within ±T — as written, after a Save, and over the whole layer. |
| Jumps closer than their ramp (0.22.3) | Keys stacked on one beat (0.174 → 0.116 → 0.116 → 0 stopped a show export: “the jump … comes 0.002 ms after the one before it”), a cut a hair after a cut, a STEPPED value held for less than the ramp. `buildLaneModel` handles every jump in one place: the held value of a STEPPED segment is laid down as a const piece, then the window `[tb − width, tb]` is cut out of whatever precedes it (`pieces.pop()` / `tail.t1 = r0`, `from = evalPiece(tail, r0)`). When the window would run into the step before it (`r0 − before.t1 ≤ 2 · guard`) that ramp and what followed it are taken back (`steps.pop()`, `mergedJumps++`) and ONE ramp runs from the value before the first jump to the value after the last, starting no earlier than the window it replaces and arriving at the last jump; a jump within 6 guards of the layer's start simply makes the lane begin on the new value. Nothing is refused for closeness any more. `auditSteps` compares the keys at a window's ends with the MODEL's value at those grid points (`evalModel(model, p.t0 / p.t1)`), not the ramp's bare `v0 / v1`: a linear rise that follows a cut has already moved a few millionths by the grid point the cut lands on (this failed the audit on linear lanes since 0.19.3). `BakedComponent.mergedJumps`, `LaneAudit.mergedJumps`, provenance `fidelity.steps.merged`, the result line. |
| The proof around a jump, and lanes nobody drew on purpose (0.22.4) | A show export stopped with “the export model differs from playback by 1.00e+0” on a lane with a STEPPED jump and a SECOND key on the jump's own beat (`[15.56, 0] → [16, 1] → [16, 1]`). Nothing was wrong with the lane or the keys: the ramp ends on a grid point a hair BEFORE the jump (0.58 µs there), the duplicate key makes a piece out of that hair, and `verifyLaneModel` sampled it — the model already has the new value, playback has it a fraction of a microsecond later. That hair belongs to the step criterion, which `auditSteps` judges. `verifyLaneModel` now leaves every step zone (`[t0 − guard, max(t1, at) + guard]`) and the layer's first 6 guards out of the pieces' samples, checks each ramp a guard before and after its window only where the layer has such a moment, and allows a cubic piece the round-off of its own beat arithmetic (`BEAT_ROUNDOFF` 1e-11 beat over the segment's length — on a segment a millionth of a beat long that is 1e-8 in value, which was being read as a disagreement). Found by the stress test and fixed with it: a merged jump's ramp starts where the FIRST jump's ramp started (`r0 = before.t0`; 0.22.3 let it start later, so a chain of close jumps longer than one ramp lost the value before it); a window that would start within 6 guards of the layer's start starts WITH it; a jump inside those first guards makes the lane begin on the new value as a const piece of its own (it used to extend the following curve backwards); with nothing before a window the ramp leaves from the lane's first key; a choice lane whose first piece is a ramp starts on the band of the ramp's `v0`. **`lightactBake.fuzz.test.ts`** is the guard against a sixth time: seeded lanes built from what editing leaves behind — 1–3 keys stacked on a beat (equal values included), keys 1e-7 … 0.005 beat apart, strobes of STEPPED cuts, every ease, keys past the layer's end, tempo maps, six layer lengths — each baked as a value and as a choice of 2 / 3 / 5 and judged against PLAYBACK by a check that shares nothing with the baker (outside the step zones the exported lines, as written and after a Save, lie within the target of what playback covers within ±`timingSeconds`, the source keys inside that window included). 240 lanes run with the suite; `FUZZ_LANES=3000 FUZZ_SALT=n` hunts, `FUZZ_SEED=n` looks at one. Before a baker change ships: that hunt, and the whole real show baked offline from its `.struk` with the real layer lengths. |
| Refused | keys out of order or outside 0…1. |
| LightAct's null id on graph nodes (0.22.7) | `4294967294` is what LightAct writes for “no object”. The vendored `_check_ids` lets it pass on the untyped viewport `Data` records every project has and refuses it anywhere else — so a project could not be READ AT ALL (“LAId must be a nonnegative object ID, not a native sentinel”) once LightAct had saved it with the id on graph nodes. Measured on a show after a Notch block was reloaded: 75 and 15 Reference nodes in two Notch layers (`LAType 2`, `Type 8`, `Data {"Output": true}` with NO `Parent`, the one output pin's `Parent` the same id, wired to nothing) — the getters of variables LightAct re-created under new ids. The vendored file is hash-pinned, so the rule lives in `la_transaction` and is put in its place at import (`adapter._check_ids = _check_ids`): `is_null_identity` = that id on an untyped record or on a graph element (`LAType 2`); such objects are left out of the id check, everything else is checked as before. A graph node is never what an export addresses — a binding names a group, timeline, track, layer, variable and curve, each found by `_one()`, which refuses the id as an identifier and demands exactly one match — and the id stays refused on a layer, a variable or a curve, where two objects could not be told apart. `la_bindings` already reads a getter that names no variable as unconnected. The nodes are written back exactly as they were (`semantic_diff` is unchanged). `catalog.null_nodes` = `[{ timeline, layer, layer_id, count, unreferencing }]`; the panel shows it as a note. |
| Colour | a `color` group exports only with its channel order, colour space and alpha convention stated. Four channels do not say RGBA. |

## Pieces

| File | Responsibility |
|---|---|
| `frontend/src/engine/parameterEvaluation.ts` | **The one evaluator.** `sampleKeys`, the mood stack (`applyMoods`), mood identity (`moodKeyOf`), `evaluateScalar`; the frozen `EvalSnapshot`. Pure — playback (`keyframes.trackValueAt`) and the export read the same call. |
| `engine/state.ts`, `engine/parameterGroups.ts` | `ParameterGroup` / `ParameterComponent`: additive over `KfTrack` (a lane keeps id, keys, OSC address, route, mood shaping). Grouping, explicit constants, KEY ALL, linked time edits, load-time repair, fresh-identity copies, and `kfRows` / `layoutKfRows` — the single row projection KEYFRAMES draws, lists, hit-tests, selects and scrolls by. |
| `engine/notchProfiles.ts` | `strukture.notch-profile.v1` types; identity = block SHA-256 + composition GUID + exact `uniqueId` + channel. Re-import diff by identity. |
| `engine/lightactBake.ts` (+ `.worker.ts`) | The baker (below). Pure; runs in a worker. |
| `engine/lightactExport.ts` | `captureSnapshot`, `checkExport` (every refusal, naming the control and the fix), `autoBindRows` (identities only; names are hints), `buildPackage`, `buildProvenance`. |
| `engine/lightactJob.ts` | The job: check → bake → stage → helper transaction → audit of the keys the writer reports. `HelperRunner` abstraction. |
| `engine/lightactHelper.ts`, `engine/lightactStore.ts` | The helper over the native bridge; dialog state and actions. |
| `shell/NotchBrowserDialog.tsx`, `shell/LightActExportDialog.tsx`, `panels/Keyframes.tsx` | UI. |
| `cpp/juce_app/src/LightActExportService.*` | Runs the fixed helper as jobs. No LightAct knowledge lives here. |
| `engine/lightactTimelines.ts`, `engine/lightactTimelinesStore.ts`, `panels/LightActTimelines.tsx` | CREATE TIMELINES: the plan, the job, the panel view. |
| `scripts/lightact/` | The helper (Python 3.9+, standard library only), bundled as `Helpers/lightact/` — every module listed in `STRUKTURE_LIGHTACT_HELPER_FILES` (`cpp/juce_app/CMakeLists.txt`; a test fails on one that is missing). |

### The helper (`scripts/lightact`)

`lightact_adapter/` is the measured LightAct 4.16 curve adapter from the LightAct MCP repository
(MIT), **vendored byte-for-byte** — `curve_import.py`, `strukture_native.py`, the package schema.
It is the one native writer: validation, native key encoding and the project re-encode happen in
it, so what was measured against a real LightAct Save is what ships. Its hashes are pinned in
`lightact_adapter/__init__.py` and tested; change it upstream, never in place. Re-vendored for
0.31.0 from the upstream change of 2026-10-05: `SUPPORTED_VERSION` became `WRITER_BUILDS` (build →
evidence), refusals read “LightAct X has no validated writer; supported: …” and “Package
lightact_version does not match the saved project” (both `UNSUPPORTED_LIGHTACT_BUILD`) and “Existing
curve keys do not match the measured [time, value, sentinel, mode] layout” (`UNSUPPORTED_NATIVE_TYPE`),
and upstream gained `verify-save` (its own import reports only; StruKture's records are
`<job>.native-keys.json`, which hold the keys as written and after one modelled Save).

Around it:

- `la_transaction.py` — the publication. Freeze the project and package bytes; `plan_import`;
  encode, decode again and prove with a strict `semantic_diff` that **only** the selected curves'
  `Keys` and their variables' `InputSource` differ (`1` is not `1.0`); an fsynced job journal; every
  artefact staged beside its destination under a job-owned temp name and renamed to a name that
  **must not exist** — backup first and verified byte-identical, the completion receipt last;
  the source hashed again before the project copy (`STALE_PROJECT`); cancel honoured before each
  publication; `recover` reports an interrupted job and at most writes a missing receipt. There
  is no replace-existing path. Adapter refusals map to stable codes (tested against the real
  messages).
- `la_bindings.py` — graph evidence. Reference getters (`Type 8`, `Data.Parent` = variable id),
  pin-id connections normalised by `IsOutput` (direction is not fixed in the file), group-header
  pins (`Type 22`) skipped, the whole `Attribute` string as the id (the GUID alone repeats), asset →
  block path → SHA-256, the Layer variable's index + label → composition → GUID from the block.
  A setter node, an enabled `LayerConnections` entry or a second consumer makes a variable
  `ambiguous`; a math node in between makes it `indirect`.
- `notch_profile.py` — bounded static reader. One exact `Demolition.script` member; no DOCTYPE or
  entities; nothing extracted, loaded or executed; limits on file size, entries, XML size,
  inflation ratio, depth and node count. A resource export (video) is listed with its reason.
- `la_timelines.py`, `la_timeline_format.py` — CREATE TIMELINES: the plan's checks, the write, the read-back; the one
  module that holds the timeline and section format (measured on LightAct 4.16.5, 4.17.0 and 4.18.0).
- `la_open_layer.py` [0.70.0] — SEND TO OPEN LIGHTACT: the layer file that makes a running LightAct open a project (Run
  Every → Open Project File; On Begin fires nothing). Its General and DMX settings are copied from a layer of the
  project: without them LightAct 4.18.0 crashed when the layer was added. Command `open-layer`; it writes only the
  `.lay` in the job folder, and refuses a project with no ordinary layer.
- `strukture_lightact.py` — the single entry: `--request file --result file [--cancel-flag file]`,
  commands `selftest catalog bindings notch-profile curve-keys validate export recover open-layer` (`curve-keys` [0.57.0]: a
  control's native keys read back for KEYS FROM LIGHTACT, `la_curve_keys.py`; never writes), progress as JSON
  lines on stdout, `{ ok, result }` or `{ ok: false, error: { code, message, detail } }`.

Files beside the show (`Curve Imports` is StruKture's staging folder, not a LightAct watch folder):

Names (0.20.6): `export_stem` takes the `__curves_<job>` tails of earlier exports off the project's name before
the new ones are made, so an export FROM an exported project is `Show__curves_<job>.la` again, not a name
37 characters longer each time — on a real show the fourth export's staged backup came to 261 characters and
Windows answered ENOENT. The backup and its project pair by the job id they share; the source's full path
and hash are in the report and the provenance. On Windows the longest name the job would stage is checked
against 259 characters BEFORE the adapter makes the first folder; too long is `OUTPUT_PUBLISH_FAILED` with
the length and the path.

```
Show/
  Show.la                                   never written
  Show__curves_<job>.la                     the new project — beside the source so relative media paths resolve
  Curve Imports/
    Backups/Show__before_curves_<job>.la    byte-identical, verified before the copy exists
    Inbox/<job>.curves.json                 the package that was applied
    Targets/<job>.targets.json              the catalog the job saw
    Reports/<job>.native-keys.json          the tuples written, and after one modelled Save
    Reports/<job>.export-provenance.json    source, evidence, fidelity, artefact hashes, milestones
    Reports/<job>.report.json               the completion receipt — a job without it is not complete
    Reports/<job>.journal.jsonl             stage log (recovery)
```

A backup is the saved `.la`, not a media archive.

### The baker

1. **Model.** From the snapshot, a lane becomes pieces in seconds: constants, or
   `alpha * (v0 + delta * P(u(t))) + beta` with `P` the easing's cubic and `u` affine in `t` inside
   a tempo range. Pieces split at source keys, tempo changes and the times a mood's clamp engages
   (`moodMap` turns the stack into exact linear segments; a lane is monotonic inside a segment, so
   each kink is crossed once).
2. **Proof.** `verifyLaneModel` compares the model with `evaluateScalar` inside every piece; a lane
   that disagrees is refused, not approximated.
3. **Subdivision** on the native grid: quantise x, re-evaluate the source at that representable
   time, quantise y; accept a chord when the **exact** maximum of `|lane − chord|` — from the
   cubic's critical points — is inside 90 % of the tolerance. End points and mid points alone miss
   a smoothstep's 0.0962 entirely.
4. **Audit** as written **and after one modelled native Save** (LightAct truncates float32
   coordinates to 8 decimals on Save). The internal tolerance starts at half the target and halves
   until both hold, else `FIDELITY_LIMIT`.
5. After the helper wrote the project, the job reads `native-keys.json` and requires the written
   tuples to equal the predicted ones number for number, then audits the writer's own numbers.

`serializeCoordinate` (float32 → 8 decimals round-half-even → float32; `f * 1e8` is exact in a
double) and `savedCoordinate` are pinned to the vendored Python by 743 goldens including 101 exact
ties, where JavaScript's `toFixed` rounds the other way. Regenerate with
`python scripts/lightact/tests/make_serialization_golden.py` / `make_bake_golden.py`.

Not covered by the bound: repeated Saves, and LightAct's own arithmetic between keys.

### Native host

`lightactHelperStatus` · `lightactJobCreate` → `{ jobId, dir }` · the page writes `package.json` /
`provenance.json` into `dir` with `fsWriteText` · `lightactJobStart [jobId, request, python?]`
(`{ "$file": "package.json" }` values become paths inside the job folder; anything that is not a
plain file name is refused) · `lightactJobStatus` · `lightactJobCancel` · `lightactOpenProject
[exe, project]` (`-project "<path>"`; an existing exe the user pointed at; never closes a running
LightAct, never plays) · `lightactApiTransfer [{ do: 'save' | 'open', project, to, layer?, saved? }]` [0.70.0]
(SEND TO OPEN LIGHTACT; one at a time, its end in `lightactApiStatus`'s `transfer`). Interpreter: the stem engine's Python when installed, else
`STRUKTURE_HELPER_PYTHON`, else `python`. Large data never rides a bridge completion.

## Tests

```powershell
cd frontend; npm run typecheck; npm test                     # unit + goldens
python -m unittest discover -s scripts/lightact/tests        # helper: 32 tests, a fault at every publication step
cmake --build cpp\build-redesign --target test_lightact_export_service --config Release
```

Opt-in, local (skipped when their inputs are absent; no show data is in the repository):

- `lightactE2E.local.test.ts` — needs a `python`: TypeScript bakes and packages, the real helper
  reads, proves, backs up and writes a synthetic project, TypeScript audits what was written. It
  covers a Notch layer (identity binding, a claim blocked by a Multiply node, then withdrawn) and
  an ordinary video layer (Opacity 0 → intermediate → 1 with no Notch profile; a late clip refused).

## Fathom

The reference run (LightAct 4.16, 2026-09-18): eleven aliases drive twelve Float controls (`by`
fans out to `block_b_x` and `block_b_y`); `paper`, `tint`, `contrast`, `sat` are deliberately
unbound and must be **excluded** in the dialog. Ids are never hard-coded: the catalog is read from
the saved file each time, and a rebuilt layer gets new ids (LightAct also reuses ids for unrelated
objects). User visual acceptance of that run is recorded separately from the curve audit.

## Not done yet

- Not run end to end in the **installed** app against the real show: the helper was run on the
  real `.la` and block read-only, and the full transaction against a synthetic project.
- A clip placed later on the timeline (non-zero layer start): song time → clip-local time, the
  clipping policy and its serialisation need their own measured extension. Refused until then.
  A layer within `LAYER_START_TOLERANCE_SECONDS` (0.1 ms) of 0 is NOT such a clip: it is LightAct's float residue after a
  layer is dragged or snapped back to the start (measured on a real show: -2^-14, +2^-18 and -7.86e-06 s). `la_transaction`
  shows the vendored `inspect_project` / `plan_import` a view of the project with that start at 0 (only the containers on the
  way are copied), puts LightAct's own start back into the planned project so the semantic diff still proves only curves
  changed, and reports it: `start_offset_seconds` on the catalog layer, `layer_start_offset_seconds` on the report (per
  layer in `layers` for a bundle) with a note, `layer_start_offset_seconds` from `curve-keys`. Its curves play that offset
  early or late: at most 0.1 ms, inside the stated timing bound (4e-7 x the layer) for a layer over 250 s.
- Controls with a range other than 0…1 (position, scale, rotation, speed …), native vectors /
  colours, integers, booleans, enums, asset selectors, triggers: listed with the reason, not written.
- Stepped / hold export (needs measured boundary behaviour in LightAct).
- Native vector / colour storage; units conversion beyond normalised 0…1 lanes.
- Batch export of several songs or layers; presets are per song and per `.la`.
- The helper needs a Python on the machine (the stem engine's, or any 3.9+); no interpreter is
  bundled.
