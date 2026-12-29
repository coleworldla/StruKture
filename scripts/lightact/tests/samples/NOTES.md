# LightAct timeline samples (CREATE TIMELINES)

Five saves of one small test project, made by Cole in **LightAct 4.16.5** (`4.16.5-0-g99f45723d`) on 2026-11-04, one step
at a time. They are not show data. The only change from LightAct's bytes: this computer's two private network addresses
(LightAct writes them under `Devices.LightNetNodes` and `DMX.ReceiverIp`) were swapped for `192.0.2.10` and `192.0.2.20`.
The stage setup came with the project: screens "IMAG Screens", "IMAGVideoScreen 1" / "2" and two "Color grid" layers on
Timeline 1.

What changed between saves was read with `scripts/lightact/tests/diff_samples.py` (records matched by LAId). All times are
seconds, stored as float32 (72.94999694 for 72.95).

| # | File | What was done in LightAct before saving |
|---|---|---|
| 0 | `la_timeline_sample_0_empty.la` | A new, empty project: Group 1 with Timeline 1 (LAId 2, `Duration` 600, `AutoDuration` true, the default Section 1 at [0, 600]). Taken from LightAct's snapshot of the first save (11:38:50): the project file of that name was saved again at 11:42 and now equals sample 4. |
| 1 | `la_timeline_sample_1_timeline.la` | **A timeline added:** Timeline 2 (LAId 28), `Duration` 600, `AutoDuration` true, `OnNoTC` 3, with its default Section 1 (LAId 332, its `OSC.BindV2` 333) at `Pos` [0, 600, 0]. 20 new LAIds in all; LightAct also listed its seven asset folders (`RAssets` 15–20, 27) in this save. |
| 2 | `la_timeline_sample_2_cues.la` | **Renamed and split into three cues:** the timeline renamed `samplesong`; Section 1 renamed `intro`, 0 → 72.95; `verse ` (typed with a trailing space; LAId 341, OSC 342) 72.95 → 186.333; `outro` (343, OSC 344) 186.333 → 342.483. `Duration` followed the last cue's end: 600 → 342.4833 (`AutoDuration`). |
| 3 | `la_timeline_sample_3_tc.la` | **Start TC 01:00:00:00 on the first cue:** `intro.OffsetStart` 0 → 3600.0 and `intro.Mode` 0 → 1; the timeline's `ShowOffsetLabels` false → true. Nothing else changed — no timeline-level TC field, nothing on `verse` / `outro`. |
| 4 | `la_timeline_sample_4_edited.la` | **Edited:** `verse ` renamed `verse 1`; `verse 1` shortened to 32.517 s (ends 105.467); `outro` moved to start at 105.467 (its length 156.15 unchanged); `Duration` 342.4833 → 261.6167. The cues still tile the timeline. |

## The cues as saved (sample 4)

A cue is a section (`Timeline.Sections[]`, LAType 31): `Pos` = [start, length, 0]; each starts where the one before ends, and
with `AutoDuration` the timeline's `Duration` is the last one's end. Each carries its own `OSC.BindV2` record (LAType 10,
`/la/playctrl/cue/`) with its own LAId, so a new cue takes two new LAIds — LightAct gave the next free ones.

| LAId | Name | Pos | Ends | DMX.CueX.CueY.CueZ | OffsetStart | Mode |
|---|---|---|---|---|---|---|
| 332 | intro | [0.0, 72.94999694, 0] | 72.95 | -1.-1.-1 | 3600.0 | 1 |
| 341 | verse 1 | [72.94999694, 32.51667022, 0] | 105.467 | -1.-1.-1 | 0.0 | 0 |
| 343 | outro | [105.46666717, 156.14999389, 0] | 261.617 | -1.-1.-1 | 0.0 | 0 |

**Cue numbers:** every cue of `samplesong` stores `DMX.CueX` / `CueY` / `CueZ` = -1 / -1 / -1 (none set) in all five saves;
Timeline 1's Section 1 stores 83.69.67. These are the numbers in the files; what LightAct's own cue list displayed was not
recorded here — if it showed other numbers, add them.

**Frame rate:** the project stores `ProjectSettings.ApplicationFramerate` [60, 1] (60 fps, `EnableFramerate` false) and
`DMX.Framerate` 40. No timecode frame rate is stored (`Groups[0].TC.Provider` 0). `OffsetStart` is in seconds, so a whole-second
Start TC needs no frame rate; a start with frames would depend on the TC rate, which this project does not record.

No sample has a marker (`Timeline.Markers` stays empty); measured from an earlier 4.16.5 save, a marker holds `Pos`
(one time in seconds) and LAType 30.

## LightAct 4.17.0 (2026-11-18)

`la_timeline_sample_417_start.la` is LightAct 4.17.0's own start project, `C:\Program Files\LightAct\LightAct4\startProject.la`
as the 4.17.0 installer (`4.17.0-0-ga53e80a17`, LightAct4.exe of 17 Nov 2026) put it there: 108,376 bytes, sha256 starting
fcdd1649adb083f7. Its `Version` still names the build it was first made in (`4.13.B2-0-gdb288d1d2`, like `Orig.Ver`); here it
reads `4.17.0-0-ga53e80a17`, the one byte changed, so the helper takes it for the 4.17.0 save its records are. Everything else
is LightAct's.

Its records are 4.17's, the same changes show A (a real show project) shows saved by 4.16.5 and then by 4.17.0 (that show is not
in the repo): graph nodes LAType 50 / connections 52 / comments 51 (4.16: 2); a timeline gains `DefaultCrossFadeHold`,
`DefaultCrossFadeTime` (after `PauseFade`) and `LayerGroups` (after `Lanes`); a section gains `Size` [length, 0, 0] after `Pos`
and has `CrossFadeHold` where `CFMode` was; a track has no `Muted`; a layer has no `CFadeMode`, `CrossingFade`, `Muted`; an asset
keeps only a file name (`Versions[].ProxyList[].Filename`, no `Path`). Variables, lists, curves and their keys are unchanged.
Timeline 1's Section 1 carries DMX cue numbers -1.-1.-1 here (4.16.5's start project: 83.69.67).

## LightAct 4.18.0 (2026-12-29)

No sample of its own: 4.18.0 (`4.18.0-0-g39c26b16a`) stores what the helper reads and writes as 4.17.0 does. The 4.17.0 sample above
opened and saved by 4.18.0 kept every field of its timeline, section, tracks and layers and all 121 variable, list and curve
records; the start timeline of 4.18.0's own start project is 4.17.0's, value for value. A project gains `Plugin` and `ImgExport`
at its top level. The tests stamp the 4.17.0 sample with 4.18.0's `Version`.
