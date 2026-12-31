"""LightAct's timelines and their sections: every fact about how a saved .la stores them, in this one module.

MEASURED on 2026-11-04 from five saves LightAct 4.16.5 made of one small project, one step at a time
(scripts/lightact/tests/samples/, NOTES.md there; read with tests/diff_samples.py):

  0 empty project                     Group 1, Timeline 1 (LAId 2) with its default Section 1 at [0, 600]
  1 a timeline added                  Timeline 2 (LAId 28): the whole record below, 3 tracks, Section 1 [0, 600]
  2 renamed, split into three cues    `samplesong`; intro 0 -> 72.95, `verse ` 72.95 -> 186.333, outro -> 342.483;
                                      Duration followed the last end (AutoDuration)
  3 Start TC 01:00:00:00 on the 1st   intro.OffsetStart 0 -> 3600.0, intro.Mode 0 -> 1, the timeline's
                                      ShowOffsetLabels false -> true; nothing else
  4 a cue renamed, one shortened      the next cue's start moved with it, Duration shrank: they always tile

What a CUE is: a timeline SECTION (`Timeline.Sections[]`, LAType 31). `Pos` = [start seconds, length seconds, 0.0]. The
sections run back to back from 0 - each starts where the one before ends - and with `AutoDuration` the timeline's
`Duration` is the last one's end. Every section carries its own `OSC.BindV2` (LAType 10, `/la/playctrl/cue/`, regenerated
by LightAct), so a section is TWO LAIds. `DMX.CueX/Y/Z` stay -1 on every section LightAct made (only Timeline 1's
Section 1 carries 83.69.67). A Start TC is a section's, not the timeline's: `OffsetStart` (seconds: 01:00:00:00 = 3600.0)
with `Mode` 1 on the first section; LightAct then set the timeline's `ShowOffsetLabels`. Times are float32: LightAct
writes them truncated to 8 decimals (72.94999694 for 72.95). New objects took LAIds LightAct had free (28, 29,
then 330... - not 5, nor 15-20 and 27, which it held in memory for asset folders it wrote only in its next save).
Sections are stored in time order. Timeline `Markers` (point cues, LAType 30) are not used here.

Not measured, and what is done about it:
  - whether LightAct keeps an unknown field through its Save: not relied on. StruKture marks its sections in the
    section's own `Notes` (OURS_NOTE), a field LightAct writes itself; a round trip through LightAct's Save is still to
    be checked on the first written project;
  - how LightAct reads a section that does not tile, or a timeline with no section: never written;
  - a Start TC with frames: only whole seconds were measured (OffsetStart is seconds; the project stores no TC rate).

LightAct 4.17.0 [0.60.1] - MEASURED on 2026-11-18 from show A (a real show project, not in the repo) saved by 4.16.5 and then by 4.17.0 (25
timelines, 223 sections, StruKture's and LightAct's own) and from LightAct 4.17.0's own start project:
  - a timeline gains `DefaultCrossFadeHold` false and `DefaultCrossFadeTime` 0.0 after `PauseFade`, and `LayerGroups` []
    after `Lanes`; every other field kept its value;
  - a section gains `Size` = [its length, 0.0, 0.0] after `Pos` (all 223: Size[0] is Pos[1], Pos itself unchanged), and
    `CFMode` 0 became `CrossFadeHold` false in its place; Start TCs (`OffsetStart`, `Mode`) unchanged;
  - a track loses `Muted`; a layer loses `CFadeMode`, `CrossingFade` and `Muted` (layers are only ever copied here);
  - LightAct's default Section 1 carries DMX cue numbers -1 (4.16.5: 83.69.67) - kept as found, as before.
A new timeline is 4.16.5's new-timeline record with those changes (4.16.5's new timeline differed from its start
project's only in id, name, Video.Pre 7, WinPanUni and a third track; 4.17.0's start timeline has the same fields as the
show's). So every record below takes the project's build: RECORDS_417 get 4.17's fields.

LightAct 4.18.0 [0.69.2] - MEASURED on 2026-12-29: a 4.17.0 project saved by 4.18.0 kept every field of its timeline, section,
tracks and layers, and the start timeline of 4.18.0's own start project is 4.17.0's, value for value. So it is one of RECORDS_417. Written into a
4.18.0 project - a new timeline, two copies of a template, sections taken over, Start TCs moved, the order - and opened and saved
in LightAct 4.18.0, all of it came back as planned.

On open [0.72.2] - what a timeline does when its project opens: `BehOnOpen` 0 = Stop, 1 = Play, 2 = Pause (LightAct's default), with
`PlayOnOpen` true beside Play and false beside the other two. MEASURED on 2026-12-30 against LightAct's own log (`[OnOpen] "..." set to "Stop"`),
4.16.5 to 4.18.0. LightAct goes on drawing a paused timeline, so with every song on Pause all their pictures are on as soon as the
project opens. A song's timeline is made on Stop: a play starts it from there, and so does timecode (seen in both kinds of show).

The writer (la_timelines) never reads or writes a timeline's sections except through this module.
"""
from __future__ import annotations

import copy
import json
import math
import re
import secrets
import string
import struct
from typing import Any, Iterable

from la_transaction import ExportError
from lightact_adapter import curve_import as adapter
from lightact_adapter.strukture_native import SENTINEL

MEASURED: str | None = ("2026-11-04, LightAct 4.16.5: scripts/lightact/tests/samples/la_timeline_sample_0_empty .. 4_edited "
                        "(a timeline added, split into cues, a Start TC set, a cue edited)")
BUILD_4165 = "4.16.5-0-g99f45723d"
BUILD_417 = "4.17.0-0-ga53e80a17"
MEASURED_417 = ("2026-11-18, LightAct 4.17.0: show A saved by 4.16.5 and by 4.17.0 (25 timelines, 223 sections) "
                "and LightAct 4.17.0's own start project (tests/samples/la_timeline_sample_417_start.la)")
BUILD_418 = "4.18.0-0-g39c26b16a"
MEASURED_418 = ("2026-12-29, LightAct 4.18.0: a 4.17.0 project saved by 4.18.0 and 4.18.0's own start project - every timeline, "
                "section, track and layer field as in 4.17.0 - and written timelines, sections and Start TCs through its own Save")
MEASURED_BUILDS: dict[str, str] = {BUILD_4165: MEASURED, BUILD_417: MEASURED_417, BUILD_418: MEASURED_418}
# builds whose timelines, sections and tracks are stored with 4.17's fields
RECORDS_417 = frozenset({BUILD_417, BUILD_418})

TIMELINE_LATYPE = 19
TRACK_LATYPE = 16
SECTION_LATYPE = 31
OSC_LATYPE = 10
NO_OBJECT = 4294967295                 # the `Variable` of an OSC row that binds a command, not a variable
CUE_ADDRESS = "/la/playctrl/cue/"
SECTIONS_FIELD = "Sections"
DEFAULT_SECTION = "Section 1"          # what LightAct names the one section of a new timeline
# StruKture's mark on a section it made: LightAct's own Notes field (an unknown field might not survive its Save)
OURS_NOTE = "StruKture - from the song's sections (CREATE TIMELINES)"
# how far a stored time may lie from what it was written for: float32 (half a step, at most 2^-24 of it) and LightAct's
# Save truncating to 8 decimals (1e-8)
TIME_TOLERANCE = {"relative": 2.0 ** -24, "absolute": 1e-8}
COMMANDS = [("play", "Play"), ("playloop", "Play & loop"), ("playpause", "Play & pause"), ("pause", "Pause"), ("stop", "Stop"),
            ("jumpnext", "Jump to next"), ("jumpprev", "Jump to previous")]
TRACKS = 3                             # a new timeline has Track 1..3
IDS_PER_TIMELINE = 1 + TRACKS + len(COMMANDS)
IDS_PER_SECTION = 2

UNMEASURED_MESSAGE = ("LightAct's timeline and section records have not been measured for this build. CREATE TIMELINES "
                      "writes into projects saved by the LightAct builds they were measured in.")


def status(version: str | None) -> dict:
    """What the catalog says about writing timelines into a project of this build."""
    measured = MEASURED is not None
    return {"measured": measured, "evidence": MEASURED, "builds": sorted(MEASURED_BUILDS),
            "writable": measured and version in MEASURED_BUILDS,
            "time_tolerance": dict(TIME_TOLERANCE) if measured else None,
            "note": None if measured and version in MEASURED_BUILDS else
            UNMEASURED_MESSAGE if not measured else
            f"Timelines and their sections were measured in LightAct {', '.join(sorted(MEASURED_BUILDS))}; this project was saved by {version}."}


def require_measured(version: str | None) -> None:
    if MEASURED is None:
        raise ExportError("UNMEASURED_FORMAT", UNMEASURED_MESSAGE + " Nothing was written.")
    if version not in MEASURED_BUILDS:
        raise ExportError("UNSUPPORTED_LIGHTACT_BUILD", f"Timelines and their sections were measured in LightAct {', '.join(sorted(MEASURED_BUILDS))}; "
                                                        f"this project was saved by {version}. Nothing was written.")


def float32(value: float) -> float:
    return struct.unpack("<f", struct.pack("<f", value))[0]


def time_tolerance(seconds: float) -> float:
    return TIME_TOLERANCE["absolute"] + TIME_TOLERANCE["relative"] * abs(seconds)


def stored_seconds(seconds: float) -> float:
    """A time as LightAct holds it: float32 seconds."""
    return float32(seconds)


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None


# ---------------------------------------------------------------- reading


def length_seconds(timeline: dict) -> float | None:
    """The timeline's `Duration` (seconds, float32), or None when it is not a positive number."""
    value = _number(timeline.get("Duration"))
    return value if value is not None and value > 0 else None


def sections(timeline: dict) -> list | None:
    value = timeline.get(SECTIONS_FIELD)
    return value if isinstance(value, list) else None


def is_ours(record: Any) -> bool:
    return isinstance(record, dict) and record.get("Notes") == OURS_NOTE


def read_section(record: Any) -> dict | None:
    """{id, osc_id, name, seconds, length, ours, tc_seconds, tc_mode, numbers} of one stored section, or None when the
    record is not a section as measured."""
    if not isinstance(record, dict) or record.get("LAType") != SECTION_LATYPE or type(record.get("LAId")) is not int or record["LAId"] == SENTINEL:
        return None
    pos = record.get("Pos")
    if not isinstance(pos, list) or len(pos) != 3 or any(_number(v) is None for v in pos):
        return None
    osc = record.get("OSC.BindV2")
    offset, mode = _number(record.get("OffsetStart")), record.get("Mode")
    if not isinstance(osc, dict) or type(osc.get("LAId")) is not int or offset is None or type(mode) is not int:
        return None
    numbers = [record.get(k) for k in ("DMX.CueX", "DMX.CueY", "DMX.CueZ")]
    return {"id": record["LAId"], "osc_id": osc["LAId"], "name": str(record.get("Name") or ""), "seconds": float(pos[0]), "length": float(pos[1]),
            "ours": is_ours(record), "tc_seconds": offset, "tc_mode": mode, "numbers": numbers if all(type(n) is int for n in numbers) else None}


def adoptable(timeline: dict, *, build: str) -> int | None:
    """The id of LightAct's untouched default section, which StruKture may take over as its first section: the one
    section of the timeline, and field for field the record LightAct makes (sample 1: `Section 1`, no notes, 0 to the
    timeline's end, unlocked, its fades and levels as made) - its id, colour, OSC row and DMX cue numbers aside, which are
    kept, and its Start TC aside, which the caller compares with the song's (`tc_conflict`): a TC its user typed is never
    replaced. A section that differs in anything else is its user's."""
    found = sections(timeline)
    duration = length_seconds(timeline)
    if not found or len(found) != 1 or duration is None or type(timeline.get("LAId")) is not int:
        return None
    record = found[0]
    one = read_section(record)
    if not one or one["ours"]:
        return None
    default = new_section(one["id"], one["osc_id"], timeline["LAId"], name=DEFAULT_SECTION, start=0.0, length=duration, color=[0.5, 0.5, 0.5], build=build)
    default["Notes"] = ""
    for kept in ("OSC.BindV2", "DMX.CueX", "DMX.CueY", "DMX.CueZ", "OffsetStart", "Mode", "Color"):
        if kept in record:
            default[kept] = record[kept]
    return one["id"] if json.dumps(default) == json.dumps(record) else None


def tc_conflict(section: dict, tc_seconds: float) -> bool:
    """A Start TC its user set on the default section that is not the song's: taking the section over would replace it."""
    return section["tc_mode"] != 0 and not (section["tc_mode"] == 1 and tc_seconds > 0 and abs(section["tc_seconds"] - tc_seconds) <= time_tolerance(tc_seconds))


def keep(stored: dict, *, name: str, seconds: float, end: float, tc_seconds: float, first: bool) -> bool:
    """A section of StruKture's that already is the wanted one, as LightAct holds it - the one KEEP rule (the page's
    `reconcileCues` applies the same arithmetic with the catalog's `time_tolerance`): same name, its start within the
    tolerance of the section's, its end within twice that of where the next one starts, the same Start TC."""
    tc_mode = 1 if first and tc_seconds > 0 else 0
    tc = tc_seconds if tc_mode else 0.0
    return (stored["ours"] and stored["name"] == name and abs(stored["seconds"] - seconds) <= time_tolerance(seconds)
            and abs(stored["seconds"] + stored["length"] - end) <= 2 * time_tolerance(end)
            and stored["tc_mode"] == tc_mode and abs(stored["tc_seconds"] - tc) <= time_tolerance(tc))


# ---------------------------------------------------------------- writing


# LightAct keeps its built-in objects (viewport props and the like) at 1,000,000,000 and up (samples: 1000000002-06), so
# no new id is taken there. It does not make an id up there LightAct's own: tools that build layers from outside number
# them from there too (2026-12-21: inside the timelines of 220 of 340 projects read, none of them used outside one).
RESERVED_IDS_FROM = 1_000_000_000


def allocate_ids(project: dict, count: int) -> list[int]:
    """New LAIds counting on from the highest id below LightAct's reserved range. LightAct itself reuses ids it has
    free (samples 0 -> 1: 28, 29, then 330 - with ids up to 451 in use), but it also HOLDS ids the file does not show:
    the asset folders 15-20 and 27 it wrote only in its next save. An id below the highest one could be one of those, so
    none is taken; and none that any integer field of the project names, so a stale reference never comes to point at a
    new object."""
    used: set[int] = set()

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)
        elif type(value) is int:
            used.add(value)

    walk(project)
    top = max((obj["LAId"] for obj in adapter._objects(project) if type(obj.get("LAId")) is int and obj["LAId"] < RESERVED_IDS_FROM), default=0)
    out, n = [], top + 1
    while len(out) < count:
        if n >= RESERVED_IDS_FROM:
            raise ExportError("RESOURCE_LIMIT", "The project has no LightAct ids left below LightAct's own range.")
        if n not in used:
            out.append(n)
        n += 1
    return out


def counter_paths(project: dict) -> list[str]:
    """Paths outside the new records that an allocation changes: none (LightAct keeps no id counter in the file)."""
    del project
    return []


def layout(starts: list[float], end: float) -> list[tuple[float, float]]:
    """[(start, length)] as LightAct holds back-to-back sections: float32 starts, each length float32 of the distance to
    the next start (the last one's to `end`), so they tile [0, end] as LightAct's own did."""
    s = [stored_seconds(t) for t in starts]
    e = stored_seconds(end)
    return [(s[i], float32((s[i + 1] if i + 1 < len(s) else e) - s[i])) for i in range(len(s))]


def colour(rgb: Iterable[float] | None) -> list[float]:
    """A section's Color as LightAct writes it: three 0..1 floats to 8 decimals. A neutral grey when none is given."""
    values = list(rgb) if rgb is not None else [0.5, 0.5, 0.5]
    if len(values) != 3 or any(_number(v) is None or not 0 <= v <= 1 for v in values):
        raise ExportError("INVALID_REQUEST", "A section colour is three numbers from 0 to 1.")
    return [round(float(v), 8) for v in values]


def new_section(section_id: int, osc_id: int, timeline_id: int, *, name: str, start: float, length: float, color: list[float],
                build: str, tc_seconds: float = 0.0, first: bool = False) -> dict:
    """A section exactly as LightAct 4.16.5 wrote a new one (sample 2, LAId 341: every field, in its order), StruKture's
    mark in its Notes, and the song's Start TC on the first one (sample 3) - with 4.17's `Size` and `CrossFadeHold` in a
    4.17 project (RECORDS_417)."""
    later = build in RECORDS_417
    record: dict = {"LAId": section_id, "LAType": SECTION_LATYPE, "Name": name, "Notes": OURS_NOTE, "Timeline": timeline_id,
                    "Pos": [float(start), float(length), 0.0]}
    if later:
        record["Size"] = [float(length), 0.0, 0.0]
    record.update({"Locked": False, "Cue": True, "State": 5, "Fade.In": 0.0, "Fade.Out": 0.0, "MasterFade": 1.0, "MasterVol": 1.0})
    record.update({"CrossFadeHold": False} if later else {"CFMode": 0})
    record.update({
        "CrossFadeTime": 0.0, "Color": list(color), "OffsetStart": 0.0, "Mode": 0,
        "OSC.BindV2": {"LAId": osc_id, "LAType": OSC_LATYPE, "Address.root": CUE_ADDRESS, "Label": "", "Variable": NO_OBJECT,
                       "Component": 0, "Regenerate": True},
        "DMX.CueX": -1, "DMX.CueY": -1, "DMX.CueZ": -1,
    })
    set_tc(record, tc_seconds if first else 0.0)
    return record


def set_section(record: dict, *, name: str, start: float, length: float, tc_seconds: float = 0.0, first: bool = False) -> None:
    """One of StruKture's sections (or the default it took over) given its name, place and Start TC; its id, its OSC
    row, its colour, its fades and its DMX cue numbers stay as they are. A 4.17 section's `Size` follows its length
    (measured: Size[0] is Pos[1] on every section 4.17.0 saved)."""
    record["Name"] = name
    record["Notes"] = OURS_NOTE
    record["Pos"] = [float(start), float(length), 0.0]
    if isinstance(record.get("Size"), list) and record["Size"]:
        record["Size"] = [float(length)] + list(record["Size"][1:])
    set_tc(record, tc_seconds if first else 0.0)


def set_tc(record: dict, tc_seconds: float) -> None:
    """Start TC (sample 3): `OffsetStart` seconds with `Mode` 1; none = 0.0 with `Mode` 0, as LightAct's own sections."""
    record["OffsetStart"] = float(stored_seconds(tc_seconds)) if tc_seconds > 0 else 0.0
    record["Mode"] = 1 if tc_seconds > 0 else 0


ON_OPEN_STOP = {"PlayOnOpen": False, "BehOnOpen": 0}


def new_timeline(ids: list[int], *, name: str, length: float, build: str) -> dict:
    """A timeline exactly as LightAct 4.16.5 wrote a new one (sample 1, LAId 28: every field, in its order, three tracks,
    the seven Timeline control rows in the id form LightAct generates) - with no section yet: the caller places them - and
    4.17's fields in a 4.17 project (RECORDS_417: the cross-fade defaults, LayerGroups, tracks without Muted). One thing is not
    LightAct's: it is on Stop when the project opens.
    `ids` = the timeline, its tracks, its OSC rows (IDS_PER_TIMELINE)."""
    later = build in RECORDS_417
    timeline_id, tracks, binds = ids[0], ids[1:1 + TRACKS], ids[1 + TRACKS:IDS_PER_TIMELINE]
    record: dict = {
        "LAId": timeline_id, "LAType": TIMELINE_LATYPE, "Name": name, "Notes": "", "Duration": float(stored_seconds(length)),
        "PlayOnOpen": ON_OPEN_STOP["PlayOnOpen"], "PlayOnOpenTime": 0.0, "StopCooldown": 0.0, "StartWarmup": 0.0, "MasterFade": 1.0, "MasterVolume": 1.0,
        "BehOnOpen": ON_OPEN_STOP["BehOnOpen"], "OnNoTC": 3, "AutoDuration": True, "Engaged": False,
        "DMX.U": -1, "DMX.C": -1, "DMX.PS": 0, "DMX.Fade": 1, "DMX.Vol": 2, "DMX.Engaged": 3, "DMX.CueX": 4, "DMX.CueY": 5, "DMX.CueZ": 6,
        "DMX.Enables": 112, "DMX.Play": [1, 34], "DMX.PlayPause": [35, 69], "DMX.PlayLoop": [70, 104], "DMX.Pause": [105, 139],
        "DMX.Stop": [140, 174], "DMX.Next": [210, 255], "DMX.Prev": [175, 209],
        "Video.Size": 20, "Video.Mode": 0, "Video.Time": 5.0, "Video.Pre": 7, "FollowSectionsMode": 0, "followSections": [],
        "ShowOffsetLabels": False, "SpeedMultiplier": 1.0, "SnapPlayhead": True, "PauseFade": True,
    }
    if later:
        record.update({"DefaultCrossFadeHold": False, "DefaultCrossFadeTime": 0.0})
    record.update({"WinPanUni": [-150.0, -600.0], "Zoom": 10.0,
                   "Lanes": [{"LAId": track, "LAType": TRACK_LATYPE, "Name": f"Track {n + 1}", "States": [False, False, False], **({} if later else {"Muted": False})}
                             for n, track in enumerate(tracks)]})
    if later:
        record["LayerGroups"] = []
    record.update({
        "Layers": [], "Markers": [], SECTIONS_FIELD: [],
        "OSC.Bind": [{"LAId": bind, "LAType": OSC_LATYPE, "Address.root": f"/la/playctrl/timeline/{timeline_id}/{command}", "Label": label,
                      "Variable": NO_OBJECT, "Component": 0, "Regenerate": True} for bind, (command, label) in zip(binds, COMMANDS)],
    })
    return record


def show_offset_labels(timeline: dict) -> None:
    """LightAct switched the timeline's offset labels on when a Start TC was set (sample 3); StruKture does the same, and
    never switches them off (a view setting of its user's)."""
    timeline["ShowOffsetLabels"] = True


def copy_record(record: dict) -> dict:
    return copy.deepcopy(record)


# ---------------------------------------------------------------- TIMECODE & ORDER [0.59.12]
# A timeline's Start TC moved with the song's TC offset, and nothing else of it: measured as sample 3 set it - `OffsetStart`
# with `Mode` 1 on the FIRST section (the one at 0). A Start TC LightAct's user put on a later section is moved by the same
# amount when the first one carries one too; a timeline whose ONLY Start TC is on a later section is not read into.


def synced_start(timeline: dict) -> tuple[str, float | None]:
    """Where a timeline's Start TC is: ('first', seconds) - its first section (at 0) carries it; ('none', None) - no section
    is synced; ('later', None) - only a later section is; ('unread', None) - a section is not stored as measured, the
    first does not start at 0, or one has a sync mode other than the measured 0 and 1."""
    found = sections(timeline)
    read = [read_section(r) for r in found] if found is not None else None
    if not read or any(r is None for r in read) or read[0]["seconds"] != 0 or any(r["tc_mode"] not in (0, 1) for r in read):
        return "unread", None
    if read[0]["tc_mode"] == 1:
        return "first", read[0]["tc_seconds"]
    return ("later", None) if any(r["tc_mode"] == 1 for r in read) else ("none", None)


def retime(timeline: dict, tc_from: float | None, tc_to: float) -> list[dict]:
    """Move a timeline's Start TC from `tc_from` (its first section's, as `synced_start` read it; None = none was set) to
    `tc_to`: the first section gets `tc_to`, every other synced section moves by the same amount - each keeps its place
    against the first. Nothing else of any section, nor of the timeline, changes here. Returns what moved:
    [{cue_id, name, from, to}] (`from` None where the first section had no Start TC)."""
    found = sections(timeline) or []
    delta = (tc_to - tc_from) if tc_from is not None else 0.0
    moved = []
    for index, record in enumerate(found):
        if index == 0:
            was = record["OffsetStart"] if record.get("Mode") == 1 else None
            set_tc(record, tc_to)
        elif record.get("Mode") == 1 and tc_from is not None:
            was = record["OffsetStart"]
            to = was + delta
            if not to > 0:
                raise ExportError("INVALID_KEYS", f"section {record.get('Name')!r} on {timeline.get('Name')!r} would start before 00:00:00:00 ({to:g} s).")
            set_tc(record, to)
        else:
            continue
        moved.append({"cue_id": record["LAId"], "name": str(record.get("Name") or ""), "from": was, "to": record["OffsetStart"]})
    return moved


# ---------------------------------------------------------------- NEW TIMELINES FROM a template [0.60.0]
# A new timeline made as a copy of one the user keeps as a template (`Template`): its tracks, its layers with every node,
# connection, variable, clip and setting - the song's name, length, sections and Start TC in place of the template's own.
#
# MEASURED on 2026-11-16 from LightAct 4.16.5's OWN duplicate of a timeline: in show B (a real show project, not in the repo), `intermission`
# (LAId 16848) is LightAct's copy of `Template` (LAId 2) - read side by side, layer by layer (a scratchpad comparison,
# the walk `template_ids` does), with a one-to-one map of 1,166 ids and 908 pins and no clash:
#   - every object of the timeline got a new LAId, and every Parent / Layer / Timeline / Window / Sublist / Private that
#     named one of its objects names the copy's (none kept the template's);
#   - every pin got a new 16-letter ID - pins are unique across a project (27,170 in show B, none twice) - and the
#     Node0 / Node1 of each connection and the Group of a pin name the copy's pins;
#   - a variable's IOAttribute was KEPT as it was (an attribute id, the same in every copy: 85 uses shared between
#     timelines) - and so are all other fields: enums (InputSource, Exposed, Kind, Filter, ElementType, DMX.*), values,
#     names, asset paths, colours (LightAct re-rounded some floats in their last digit; a copy here keeps them exactly);
#   - its Timeline control OSC rows (OSC.Bind) kept the template's address, /la/playctrl/timeline/2/...: the ONE thing done
#     differently here - a copy's rows name the copy, as LightAct writes them for a new timeline (`new_timeline`), so its
#     play address plays the song, not the template.
# Read from show A (2026-11-16, its `TEMPLATE`: 5 layers, 7 tracks, 2,938 objects, 2,595 pins): the
# same six link fields are the only integer fields whose every value names one of the timeline's objects; nothing outside
# a timeline points into it but the project's `Focused` (left alone) and LayerConnections (LAType 33) - each of those
# joins two layers of ONE timeline in every project read (72 in show B), so a template's are copied with it, and one
# that runs to another timeline makes a template unusable here. A layer is placed by `Pos` [start, track index] and lasts
# `Size` seconds (song timelines: Size = the timeline's Duration); keys are stored as a share of their layer's length
# (keys-from-lightact), so a layer as long as the template is made as long as the song and its keys stretch with it.
# Opened in LightAct 4.16.5 on 2026-11-16: show A with two songs copied here from its TEMPLATE (5 layers, 7
# tracks, Start TCs 01:00:00:00 / 01:05:00:00) - "It opened fine in LightAct". A template's sections are not copied (the
# song's take their place); one that `followSections` lists them is not used.

TEMPLATE_MEASURED = ("2026-11-16, LightAct 4.16.5: show B `intermission`, LightAct's own duplicate of `Template` "
                     "(1,166 ids, 908 pins mapped one to one); show A `TEMPLATE` read (2,938 objects, 2,595 pins)")
TEMPLATE_LINKS = ("Parent", "Layer", "Timeline", "Window", "Sublist", "Private")
PIN_LINKS = ("Node0", "Node1", "Group")
PIN_FIELD = "ID"
PIN = re.compile(r"^[A-Za-z]{16}$")
LAYER_CONNECTIONS = "LayerConnections"
CONNECTION_LATYPE = 33
CONNECTION_LINKS = ("srcTimeline", "srcLayer", "srcVariable", "dstTimeline", "dstLayer", "dstVariable")
PLAYCTRL = "/la/playctrl/timeline/"


def _body(timeline: dict) -> dict:
    """What a copy is made of: all of the timeline but its sections (the song's take their place)."""
    return {k: ([] if k == SECTIONS_FIELD else v) for k, v in timeline.items()}


def template_ids(timeline: dict) -> tuple[list[int], list[str]]:
    """The timeline's own LAIds (any number: an object in a timeline is that timeline's) and pins, each once, in walk
    order - its sections left out. The same walk on a copy reads the copy's, in the same order: the map between the two is
    position for position."""
    ids: dict[int, None] = {}
    pins: dict[str, None] = {}

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            identity = value.get("LAId")
            if type(identity) is int and identity != SENTINEL:
                ids.setdefault(identity)
            pin = value.get(PIN_FIELD)
            if isinstance(pin, str) and PIN.match(pin):
                pins.setdefault(pin)
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)

    walk(_body(timeline))
    return list(ids), list(pins)


def connections_of(project: dict, timeline_id: int) -> tuple[list[dict], list[dict]]:
    """The project's LayerConnections that touch the timeline: (both ends in it, one end elsewhere)."""
    inside, crossing = [], []
    records = project.get(LAYER_CONNECTIONS)
    for record in records if isinstance(records, list) else []:
        if not isinstance(record, dict):
            continue
        ends = (record.get("srcTimeline"), record.get("dstTimeline"))
        if ends == (timeline_id, timeline_id):
            inside.append(record)
        elif timeline_id in ends:
            crossing.append(record)
    return inside, crossing


def template_problem(project: dict, timeline: dict) -> str | None:
    """Why a timeline cannot be a template here (None: it can)."""
    if not isinstance(timeline.get("Layers"), list) or not isinstance(timeline.get("Lanes"), list) or type(timeline.get("LAId")) is not int:
        return "it does not hold its layers and tracks the way they were measured"
    if length_seconds(timeline) is None:
        return "it has no length"
    if timeline.get("followSections"):
        return "it follows its own sections (followSections), which a copy does not have"
    if not isinstance(project.get(LAYER_CONNECTIONS, []), list):
        return "the project does not hold its layer connections the way they were measured"
    inside, crossing = connections_of(project, timeline["LAId"])
    if crossing:
        return "a layer connection runs from it to another timeline"
    if any(set(r) - {"LAId", "LAType"} - set(CONNECTION_LINKS) - {"Enabled"} or r.get("LAType") != CONNECTION_LATYPE for r in inside):
        return "one of its layer connections is not stored the way they were measured"
    pins: list[str] = []

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            if isinstance(value.get(PIN_FIELD), str) and PIN.match(value[PIN_FIELD]):
                pins.append(value[PIN_FIELD])
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)

    walk(_body(timeline))
    if len(pins) != len(set(pins)):
        return "a pin id appears twice in it"
    return None


def project_pins(project: dict) -> set[str]:
    """Every string of the project that could be a pin id: a new pin is never one of them."""
    found: set[str] = set()

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)
        elif isinstance(value, str) and PIN.match(value):
            found.add(value)

    walk(project)
    return found


def new_pins(count: int, taken: set[str]) -> list[str]:
    """`count` new pin ids as LightAct makes them (16 letters), none in `taken` - which they join."""
    out = []
    while len(out) < count:
        pin = "".join(secrets.choice(string.ascii_letters) for _ in range(16))
        if pin not in taken:
            taken.add(pin)
            out.append(pin)
    return out


def _spans_template(layer: dict, duration: float) -> bool:
    pos, size = layer.get("Pos"), _number(layer.get("Size"))
    return (isinstance(pos, list) and len(pos) == 2 and _number(pos[0]) is not None and abs(pos[0]) <= time_tolerance(0.0)
            and size is not None and abs(size - duration) <= 2 * time_tolerance(duration))


def layer_rows(timeline: dict) -> list[dict]:
    """The timeline's layers for the page: [{name, start, seconds, track}] - where each starts, how long it lasts, its track."""
    out = []
    for layer in timeline.get("Layers") or [] if isinstance(timeline.get("Layers"), list) else []:
        if not isinstance(layer, dict):
            continue
        pos = layer.get("Pos") if isinstance(layer.get("Pos"), list) and len(layer.get("Pos")) == 2 else [None, None]
        out.append({"name": str(layer.get("Name") or ""), "start": _number(pos[0]), "seconds": _number(layer.get("Size")),
                    "track": int(pos[1]) if _number(pos[1]) is not None else None})
    return out


def template_layers(template: dict, length: float) -> list[dict]:
    """Each layer of the template as a copy holds it: [{name, start, seconds, resized, past_end}] - a layer from 0 to the
    template's end runs to the song's; any other keeps its place and length (`past_end`: it runs beyond the song's end)."""
    duration = length_seconds(template) or 0.0
    end = stored_seconds(length)
    out = []
    for layer in template.get("Layers") or []:
        if not isinstance(layer, dict):
            continue
        pos = layer.get("Pos") if isinstance(layer.get("Pos"), list) and layer.get("Pos") else [0.0]
        start, size = _number(pos[0]) or 0.0, _number(layer.get("Size")) or 0.0
        resized = _spans_template(layer, duration)
        seconds = end if resized else size
        out.append({"name": str(layer.get("Name") or ""), "start": start, "seconds": seconds, "resized": resized,
                    "past_end": not resized and start + size > end + time_tolerance(end)})
    return out


def copy_template(template: dict, ids: list[int], pins: list[str], *, name: str, length: float) -> tuple[dict, dict[int, int]]:
    """A new timeline as a copy of `template` - LightAct's own duplicate, field for field (TEMPLATE_MEASURED): `ids` and
    `pins` take the place of the template's own (`template_ids`, position for position), every link to one of its objects
    or pins follows, its playctrl OSC rows name the copy; then the song's name and length, Stop when the project opens, and every
    layer that ran the template's whole length runs the song's. No section yet: the caller places them. Returns (the timeline, old -> new id)."""
    own_ids, own_pins = template_ids(template)
    if len(ids) != len(own_ids) or len(pins) != len(own_pins) or len(set(ids)) != len(ids) or len(set(pins)) != len(pins):
        raise ExportError("INTERNAL", "A template copy was given the wrong number of ids or pins.")
    idmap, pinmap = dict(zip(own_ids, ids)), dict(zip(own_pins, pins))

    def walk(value: Any, key: str | None = None) -> Any:
        if isinstance(value, dict):
            return {k: walk(v, k) for k, v in value.items()}
        if isinstance(value, list):
            return [walk(v, key) for v in value]
        if type(value) is int and (key == "LAId" or key in TEMPLATE_LINKS):
            return idmap.get(value, value)
        if isinstance(value, str) and (key == PIN_FIELD or key in PIN_LINKS):
            return pinmap.get(value, value)
        return value

    old_id = template["LAId"]
    timeline = walk(_body(template))
    timeline["Name"] = name
    timeline["Duration"] = float(stored_seconds(length))
    timeline.update(ON_OPEN_STOP)
    for row in timeline.get("OSC.Bind") or []:
        address = row.get("Address.root") if isinstance(row, dict) else None
        if isinstance(address, str) and address.startswith(f"{PLAYCTRL}{old_id}/"):
            row["Address.root"] = f"{PLAYCTRL}{timeline['LAId']}/{address[len(f'{PLAYCTRL}{old_id}/'):]}"
    duration = length_seconds(template) or 0.0
    for layer in timeline.get("Layers") or []:
        if isinstance(layer, dict) and _spans_template(layer, duration):
            layer["Size"] = float(stored_seconds(length))
    return timeline, idmap


def copy_connection(record: dict, connection_id: int, idmap: dict[int, int]) -> dict:
    """One of the template's LayerConnections for the copy: a new LAId, both ends on the copy's layers and variables."""
    out = dict(record)
    out["LAId"] = connection_id
    for key in CONNECTION_LINKS:
        if type(out.get(key)) is int:
            out[key] = idmap.get(out[key], out[key])
    return out
