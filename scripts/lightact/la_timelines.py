"""CREATE TIMELINES: LightAct timelines from the songs of StruKture's set list, each song's sections as LightAct sections.

The page plans; this module checks the plan against the saved project, writes it into a copy and proves afterwards that
what is in the copy is what was planned. How a timeline and a section are stored is not decided here: every read and
write of one goes through `la_timeline_format`, the one module that holds that format (measured on LightAct 4.16.5).

A LightAct "cue" is a timeline SECTION, and sections run back to back from 0 to the timeline's end - so a song's sections
map onto them one for one: section i starts at the song section's start and lasts until the next one starts (the last
until the timeline's end). The first one starts at 0 (the page adds a "Start" section before a song's first section when
that starts later) and carries the song's Start TC.

Transport: `timelines` beside `packages` and `references` in the curve bundle (`strukture.lightact-curve-bundle.v1`), so
this is an `export` like any other - one frozen source, one backup, one new project, one receipt - and needs no command
of its own (the native host allow-lists the helper's command names):

    {"song": "Fathom", "song_id": "...", "action": "create", "group_id": 1, "name": "Fathom", "length_seconds": 187.4,
     "tc_start_seconds": 6300.0, "cues": [{"name": "Intro", "seconds": 0.0, "color": [0.2, 0.4, 0.9]}, ...]}
    {"song": "Anchor", "song_id": "...", "action": "update", "group_id": 1, "timeline_id": 28, "timeline_name": "Anchor",
     "tc_start_seconds": 0, "cues": [{"name": "Intro", "seconds": 0.0, "cue_id": 332}, {"name": "Drop", "seconds": 80.0}],
     "remove": [341]}

TIMECODE & ORDER [0.59.12] (the set list re-ordered and its TC offsets changed, nothing else): a `retime` entry moves one
timeline's Start TC and nothing else of it - `la_timeline_format.retime` - never blocked by sections made by hand, and
`timeline_order` puts a group's timelines in a new order (a permutation of exactly the ones it has; never with a new
timeline of that group in the same export):

    {"song": "Anchor", "song_id": "...", "action": "retime", "group_id": 1, "timeline_id": 28, "timeline_name": "Anchor",
     "tc_start_seconds": 10800.0, "tc_from_seconds": 3600.0}           (tc_from_seconds null: the timeline had none)
    "timeline_order": [{"group_id": 1, "timeline_ids": [28, 2]}]

NEW TIMELINES FROM a template [0.60.0]: a `create` entry with `template_id` (and the `template_name` it was read with) makes
the new timeline a copy of that one - its tracks, layers, node graphs and the layer connections between its layers - as
LightAct duplicates a timeline (`la_timeline_format.copy_template`, measured), with the song's name, length, sections and
Start TC; the template itself is not changed:

    {"song": "Fathom", "song_id": "...", "action": "create", "group_id": 1, "name": "Fathom", "length_seconds": 187.4,
     "template_id": 2, "template_name": "TEMPLATE", "tc_start_seconds": 6300.0, "cues": [...]}

Rules, all or nothing:
  - a new timeline never shares its name key with a timeline of the project: a song that has one is an update;
  - an update writes only a timeline whose sections are all StruKture's - or LightAct's untouched default `Section 1`,
    which it takes over. A section made by hand is never renamed, moved, resized or removed: because sections tile, a
    timeline that has one is refused (the page says so before anything is sent);
  - the plan names every section of the timeline (kept, changed, or in `remove`); the timeline keeps its length;
  - sections start at 0 and increase as stored, all before the timeline's end; a timeline is written once per export.
"""
from __future__ import annotations

import json
import math
import re
from typing import Any

import la_timeline_format as fmt
from la_transaction import ExportError

MAX_TIMELINES = 512
MAX_CUES = 2000
MAX_SECONDS = 24 * 3600.0
MAX_NAME = 200
ENTRY_FIELDS = {"song", "song_id", "action", "group_id", "timeline_id", "timeline_name", "name", "length_seconds", "tc_start_seconds", "tc_from_seconds", "cues", "remove",
                "template_id", "template_name"}
ORDER_FIELDS = {"group_id", "timeline_ids"}
CUE_FIELDS = {"name", "seconds", "cue_id", "color"}
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
_TC_TAIL = re.compile(r"[_\s-]*tc[_\s-]*\d{6,8}.*$", re.IGNORECASE)


def name_key(name: str) -> str:
    """The page's rule for "the timeline carries the song's name" (lightactTimelines.nameKey): the `_TC_hhmmssff` tail
    dropped, then lower-case letters and digits only - so FATHOM_TC_01450000 and Fathom are one name."""
    return re.sub(r"[^a-z0-9]+", "", _TC_TAIL.sub("", name).lower())


def _clean_name(value: Any, what: str) -> str:
    """A name is written exactly as it is sent - never trimmed or changed here, so the receipt names what the page planned."""
    if (not isinstance(value, str) or not value.strip() or value != value.strip() or len(value) > MAX_NAME
            or _CONTROL.search(value)):
        raise ExportError("INVALID_REQUEST", f"{what} must be a name of 1 to {MAX_NAME} characters, with no control characters "
                                             "and no spaces at either end.")
    return value


def _seconds(value: Any, what: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ExportError("INVALID_KEYS", f"{what} must be a finite number of seconds.")
    return float(value)


def _where(project: dict) -> tuple[dict, dict]:
    """group id -> [(index, group)]; timeline id -> [(group index, timeline index, timeline)]."""
    groups, timelines = {}, {}
    for gi, group in enumerate(project.get("Groups") or []):
        if not isinstance(group, dict) or type(group.get("LAId")) is not int:
            continue
        groups.setdefault(group["LAId"], []).append((gi, group))
        for ti, timeline in enumerate(group.get("Timelines") or []):
            if isinstance(timeline, dict) and type(timeline.get("LAId")) is int:
                timelines.setdefault(timeline["LAId"], []).append((gi, ti, timeline))
    return groups, timelines


def _read(timeline: dict) -> list[dict] | None:
    """Every section of a timeline as the format reads it - all of them, or None."""
    found = fmt.sections(timeline)
    if found is None:
        return None
    read = [fmt.read_section(r) for r in found]
    return read if read and all(r is not None for r in read) else None


def catalog_timelines(project: dict) -> list[dict]:
    """Every timeline of the project with its length and sections as `la_timeline_format` reads them - for the page's
    plan. `cues` is null when one of them is not stored as measured (the timeline is then not offered for an update);
    `adoptable` names LightAct's untouched default section, which StruKture may take over."""
    measured = fmt.MEASURED is not None
    out = []
    for group in project.get("Groups") or []:
        if not isinstance(group, dict):
            continue
        for timeline in group.get("Timelines") or []:
            if not isinstance(timeline, dict) or type(timeline.get("LAId")) is not int:
                continue
            row = {"group_id": group.get("LAId"), "group": str(group.get("Name") or ""), "timeline_id": timeline["LAId"],
                   "name": str(timeline.get("Name") or ""), "length_seconds": None, "cues": None, "adoptable": None,
                   "layers": fmt.layer_rows(timeline),
                   "tracks": len(timeline.get("Lanes") or []) if isinstance(timeline.get("Lanes"), list) else 0, "template_problem": None}
            if measured:
                row["length_seconds"] = fmt.length_seconds(timeline)
                row["cues"] = _read(timeline)
                row["adoptable"] = fmt.adoptable(timeline, build=project.get("Version"))
                row["template_problem"] = fmt.template_problem(project, timeline)
            out.append(row)
    return out


def _plan_cues(song: str, cues: Any, end: float, tc: float, existing: dict[int, dict]) -> list[dict]:
    """The sections as written: each start, the length to the next one (the last to `end`), the KEEP decision."""
    if not isinstance(cues, list) or not cues or len(cues) > MAX_CUES:
        raise ExportError("INVALID_REQUEST", f"{song}: a timeline needs 1 to {MAX_CUES} sections.")
    planned, last = [], -math.inf
    for index, cue in enumerate(cues):
        if not isinstance(cue, dict):
            raise ExportError("INVALID_REQUEST", f"{song}: section {index + 1} is not an object.")
        extra = set(cue) - CUE_FIELDS
        if extra:
            raise ExportError("INVALID_REQUEST", f"{song}: unknown field(s) in section {index + 1}: {', '.join(sorted(extra))}")
        name = _clean_name(cue.get("name"), f"{song}: the name of section {index + 1}")
        seconds = _seconds(cue.get("seconds"), f"{song}: the start of section {name}")
        if index == 0 and seconds != 0:
            raise ExportError("INVALID_KEYS", f"{song}: the first section must start at 0 - LightAct's sections run back to back from the timeline's start.")
        if not 0 <= seconds < end:
            raise ExportError("INVALID_KEYS", f"{song}: section {name} at {seconds:.3f} s lies outside the timeline (0 to {end:.3f} s).")
        stored = fmt.stored_seconds(seconds)
        if not stored > last:
            raise ExportError("TIME_QUANTIZATION_COLLISION", f"{song}: section {name} at {seconds:.6f} s does not start after the one before it as LightAct holds the time.")
        last = stored
        cue_id = cue.get("cue_id")
        if cue_id is not None and type(cue_id) is not int:
            raise ExportError("INVALID_REQUEST", f"{song}: section {name} names an id that is not a LightAct id.")
        if cue_id is not None and cue_id not in existing:
            raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: section {cue_id} is not one StruKture made on this timeline. A section made by hand is never changed. "
                                                       "Refresh the project.")
        planned.append({"name": name, "seconds": seconds, "cue_id": cue_id, "color": fmt.colour(cue.get("color")) if cue_id is None else None})
    places = fmt.layout([c["seconds"] for c in planned], end)
    for index, (cue, (start, length)) in enumerate(zip(planned, places)):
        if not length > 0:
            raise ExportError("TIME_QUANTIZATION_COLLISION", f"{song}: section {cue['name']} has no length as LightAct holds the time.")
        wanted_end = planned[index + 1]["seconds"] if index + 1 < len(planned) else end
        was = existing.get(cue["cue_id"]) if cue["cue_id"] is not None else None
        if was is not None and fmt.keep(was, name=cue["name"], seconds=cue["seconds"], end=wanted_end, tc_seconds=tc, first=index == 0):
            start, length, action = was["seconds"], was["length"], "keep"
        else:
            action = "add" if cue["cue_id"] is None else "update"
        cue.update(stored_seconds=start, length_seconds=length, error_seconds=abs(start - cue["seconds"]), action=action)
        if action == "update":
            cue["was"] = {"name": was["name"], "seconds": was["seconds"], "length": was["length"]}
        if cue["color"] is None:
            del cue["color"]
    return planned


def _tc(entry: dict, song: str) -> float:
    value = entry.get("tc_start_seconds")
    if value is None:
        return 0.0
    tc = _seconds(value, f"{song}: the Start TC")
    if not 0 <= tc <= MAX_SECONDS:
        raise ExportError("INVALID_REQUEST", f"{song}: a Start TC is 0 to 24 hours.")
    return tc


def _plan_order(groups: dict, order: Any, creating_in: set[int]) -> list[dict]:
    """TIMECODE & ORDER: each group's timelines in a new order - exactly the ones it has, each once - or nothing for a group
    whose order does not change. [{gi, group, before, after, perm}]: `perm[i]` is where the i-th timeline was."""
    if not isinstance(order, list) or len(order) > MAX_TIMELINES or not all(isinstance(o, dict) for o in order):
        raise ExportError("INVALID_REQUEST", "timeline_order must be a list of groups, each with its timelines in order.")
    out, seen = [], set()
    for one in order:
        extra = set(one) - ORDER_FIELDS
        if extra:
            raise ExportError("INVALID_REQUEST", f"unknown field(s) in timeline_order: {', '.join(sorted(extra))}")
        group_id = one.get("group_id")
        found = groups.get(group_id) if type(group_id) is int else None
        if not found or len(found) != 1:
            raise ExportError("AMBIGUOUS_DESTINATION", f"timeline group {group_id} is not in this project. Refresh the project.")
        if group_id in seen:
            raise ExportError("DUPLICATE_DESTINATION", f"timeline group {group_id} is ordered twice in this export.")
        seen.add(group_id)
        if group_id in creating_in:
            raise ExportError("INVALID_REQUEST", f"timeline group {group_id} gets a new timeline in this export: order it once the new project is read.")
        gi, group = found[0]
        timelines = group.get("Timelines")
        if not isinstance(timelines, list) or not all(isinstance(t, dict) and type(t.get("LAId")) is int for t in timelines):
            raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"timeline group {group.get('Name') or group_id} does not hold its timelines the way they were measured.")
        before = [t["LAId"] for t in timelines]
        after = one.get("timeline_ids")
        if not isinstance(after, list) or not all(type(i) is int for i in after):
            raise ExportError("INVALID_REQUEST", f"timeline group {group_id}: timeline_ids must be a list of LightAct ids.")
        if sorted(after) != sorted(before) or len(set(after)) != len(after):
            raise ExportError("STALE_PROJECT", f"timeline group {group.get('Name') or group_id} does not hold the timelines the order names - it was read from "
                                               "another save. Refresh the project.")
        if after != before:
            out.append({"gi": gi, "group": group, "before": before, "after": after, "perm": [before.index(i) for i in after]})
    return out


def _template(project: dict, timelines: dict, entry: dict, song: str, seen: dict[int, dict]) -> dict | None:
    """NEW TIMELINES FROM [0.60.0]: the timeline a new one is copied from, checked once per export - None for LightAct's
    blank timeline. {timeline, id, name, ids, pins, connections}: its own objects and pins, the LayerConnections it holds."""
    template_id = entry.get("template_id")
    if template_id is None:
        if entry.get("template_name") is not None:
            raise ExportError("INVALID_REQUEST", f"{song}: a template is named by its id.")
        return None
    if template_id in seen:
        found = seen[template_id]
    else:
        hits = timelines.get(template_id) if type(template_id) is int else None
        if not hits or len(hits) != 1:
            raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: the template timeline {template_id} is not in this project. Refresh the project.")
        timeline = hits[0][2]
        problem = fmt.template_problem(project, timeline)
        if problem:
            raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{song}: {timeline.get('Name')!r} cannot be copied as a template - {problem}. Nothing was written.")
        own_ids, own_pins = fmt.template_ids(timeline)
        found = seen[template_id] = {"timeline": timeline, "id": template_id, "name": str(timeline.get("Name") or ""), "ids": own_ids, "pins": own_pins,
                                     "connections": fmt.connections_of(project, template_id)[0]}
    if entry.get("template_name") is not None and entry.get("template_name") != found["name"]:
        raise ExportError("STALE_PROJECT", f"{song}: timeline {template_id} is now named {found['name']!r}, not {entry.get('template_name')!r}. Refresh the project.")
    return found


def apply(project: dict, entries: Any, *, project_sha256: str, order: Any = None) -> tuple[dict, list[dict], dict]:
    """Check every entry, then write them into a copy. Returns (updated project, changes, what the semantic diff allows)."""
    del project_sha256                                      # the transaction pins the bytes; nothing here is addressed by hash
    fmt.require_measured(project.get("Version"))
    build = project.get("Version")                                  # the records follow the project's own LightAct build
    entries = [] if entries is None and order is not None else entries
    if (not isinstance(entries, list) or (not entries and order is None) or len(entries) > MAX_TIMELINES
            or not all(isinstance(e, dict) for e in entries)):
        raise ExportError("INVALID_REQUEST", f"timelines must be a list of 1 to {MAX_TIMELINES} entries.")
    groups, timelines = _where(project)
    taken = {name_key(str(t.get("Name") or "")) for found in timelines.values() for _gi, _ti, t in found} - {""}
    creating: set[str] = set()
    updating: set[int] = set()
    templates: dict[int, dict] = {}
    plans = []
    for entry in entries:
        song = str(entry.get("song") or entry.get("name") or entry.get("timeline_name") or "a song")
        extra = set(entry) - ENTRY_FIELDS
        if extra:
            raise ExportError("INVALID_REQUEST", f"{song}: unknown field(s) in a timeline entry: {', '.join(sorted(extra))}")
        found = groups.get(entry.get("group_id")) if type(entry.get("group_id")) is int else None
        if not found or len(found) != 1:
            raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: timeline group {entry.get('group_id')} is not in this project. Refresh the project.")
        gi, group = found[0]
        tc = _tc(entry, song)
        action = entry.get("action")
        if action != "create" and (entry.get("template_id") is not None or entry.get("template_name") is not None):
            raise ExportError("INVALID_REQUEST", f"{song}: only a new timeline is made from a template.")
        if action == "create":
            name = _clean_name(entry.get("name"), f"{song}: the timeline's name")
            key = name_key(name)
            if not key:
                raise ExportError("INVALID_REQUEST", f"{song}: a timeline name needs a letter or a digit.")
            if key in taken:
                raise ExportError("DUPLICATE_DESTINATION", f"{song}: the project already has a timeline named like {name!r}. "
                                                           "Its sections are updated in place - a second timeline is never made. Refresh and pick it.")
            if key in creating:
                raise ExportError("DUPLICATE_DESTINATION", f"{song}: two new timelines would both be named {name!r}.")
            creating.add(key)
            length = _seconds(entry.get("length_seconds"), f"{song}: the timeline's length")
            if not 0 < length <= MAX_SECONDS:
                raise ExportError("INVALID_REQUEST", f"{song}: a timeline's length must be more than 0 and at most 24 hours.")
            if not isinstance(group.get("Timelines"), list):
                raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{song}: timeline group {group.get('Name') or group['LAId']} does not hold its timelines the way they were measured.")
            if entry.get("remove"):
                raise ExportError("INVALID_REQUEST", f"{song}: a new timeline has no sections to remove.")
            end = fmt.stored_seconds(length)
            if any(isinstance(c, dict) and c.get("cue_id") is not None for c in entry.get("cues") or []):
                raise ExportError("INVALID_REQUEST", f"{song}: a new timeline's sections are all new; none names an id.")
            cues = _plan_cues(song, entry.get("cues"), end, tc, {})
            template = _template(project, timelines, entry, song, templates)
            plans.append({"action": "create", "song": song, "song_id": str(entry.get("song_id") or ""), "gi": gi, "group": group, "name": name,
                          "length": end, "tc": tc, "cues": cues, "mine": {}, "template": template})
        elif action == "update":
            timeline_id = entry.get("timeline_id")
            hits = timelines.get(timeline_id) if type(timeline_id) is int else None
            if not hits or len(hits) != 1 or hits[0][0] != gi:
                raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: timeline {timeline_id} is not in group {group.get('Name') or group['LAId']}. Refresh the project.")
            _gi, ti, timeline = hits[0]
            label = timeline.get("Name")
            if entry.get("timeline_name") is not None and entry.get("timeline_name") != label:
                raise ExportError("STALE_PROJECT", f"{song}: timeline {timeline_id} is now named {label!r}, not {entry.get('timeline_name')!r}. Refresh the project.")
            if timeline_id in updating:
                raise ExportError("DUPLICATE_DESTINATION", f"{song}: timeline {label!r} is written twice in this export. A timeline takes one song.")
            updating.add(timeline_id)
            end = fmt.length_seconds(timeline)
            existing = _read(timeline)
            if end is None or existing is None:
                raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{song}: timeline {label!r} does not store its length or its sections the way they were measured.")
            adopted = fmt.adoptable(timeline, build=build)
            hand = [s for s in existing if not s["ours"] and s["id"] != adopted]
            if hand:
                raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: timeline {label!r} has sections made by hand ({', '.join(repr(s['name']) for s in hand[:3])}). "
                                                           "LightAct's sections run back to back, so the song's sections would move them; they are never changed. "
                                                           "Delete them in LightAct, or give the song a new timeline.")
            taken_over = next((s for s in existing if s["id"] == adopted), None)
            if taken_over is not None and fmt.tc_conflict(taken_over, tc):
                raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: the Start TC on {label!r}'s Section 1 ({taken_over['tc_seconds']:g} s) was set by hand and is not the song's "
                                                           f"({tc:g} s); it is never replaced. Change it in LightAct, or give the song a new timeline.")
            mine = {s["id"]: s for s in existing}               # StruKture's own, and the default it may take over
            cues = _plan_cues(song, entry.get("cues"), end, tc, mine)
            named = [c["cue_id"] for c in cues if c["cue_id"] is not None]
            remove = entry.get("remove") or []
            if not isinstance(remove, list) or not all(type(i) is int for i in remove):
                raise ExportError("INVALID_REQUEST", f"{song}: remove must be a list of section ids.")
            for cue_id in named + remove:
                if cue_id not in mine:
                    raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: section {cue_id} is not one StruKture made on timeline {label!r}. Refresh the project.")
            if len(set(named + remove)) != len(named) + len(remove):
                raise ExportError("DUPLICATE_DESTINATION", f"{song}: a section is named twice in this update.")
            unsaid = [s for i, s in mine.items() if i not in named and i not in remove]
            if unsaid:
                raise ExportError("STALE_PROJECT", f"{song}: the plan does not say what becomes of section {unsaid[0]['name']!r} ({unsaid[0]['id']}) on timeline "
                                                   f"{label!r} - it was read from another save. Refresh the project.")
            plans.append({"action": "update", "song": song, "song_id": str(entry.get("song_id") or ""), "gi": gi, "ti": ti, "group": group, "timeline": timeline,
                          "name": str(label or ""), "length": end, "tc": tc, "cues": cues, "remove": remove, "mine": mine, "adopted": adopted})
        elif action == "retime":
            # TIMECODE & ORDER: the Start TC moves with the song's TC offset, and nothing else of the timeline changes -
            # so sections made by hand are no reason to refuse it
            timeline_id = entry.get("timeline_id")
            hits = timelines.get(timeline_id) if type(timeline_id) is int else None
            if not hits or len(hits) != 1 or hits[0][0] != gi:
                raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: timeline {timeline_id} is not in group {group.get('Name') or group['LAId']}. Refresh the project.")
            _gi, ti, timeline = hits[0]
            label = timeline.get("Name")
            if entry.get("timeline_name") is not None and entry.get("timeline_name") != label:
                raise ExportError("STALE_PROJECT", f"{song}: timeline {timeline_id} is now named {label!r}, not {entry.get('timeline_name')!r}. Refresh the project.")
            if timeline_id in updating:
                raise ExportError("DUPLICATE_DESTINATION", f"{song}: timeline {label!r} is written twice in this export. A timeline takes one song.")
            updating.add(timeline_id)
            if entry.get("cues") or entry.get("remove") or entry.get("name") is not None or entry.get("length_seconds") is not None:
                raise ExportError("INVALID_REQUEST", f"{song}: a retime moves the Start TC only - it names no sections, name or length.")
            if not tc > 0:
                raise ExportError("INVALID_REQUEST", f"{song}: a retime needs the song's Start TC (its TC offset).")
            state, current = fmt.synced_start(timeline)
            if state == "unread":
                raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{song}: timeline {label!r} does not store its sections or their Start TC the way they were measured.")
            if state == "later":
                raise ExportError("AMBIGUOUS_DESTINATION", f"{song}: timeline {label!r} has its Start TC on a later section, not on its first - set the "
                                                           "first section's Start TC in LightAct, or move it there.")
            asked = entry.get("tc_from_seconds")
            if asked is not None:
                asked = _seconds(asked, f"{song}: the Start TC it had")
            if (state == "none") != (asked is None) or (current is not None and abs(current - asked) > fmt.time_tolerance(current)):
                now = f"{current:g} s" if current is not None else "none"
                raise ExportError("STALE_PROJECT", f"{song}: the Start TC on {label!r} is now {now}, not the one read "
                                                   f"({'none' if asked is None else f'{asked:g} s'}). Refresh the project.")
            plans.append({"action": "retime", "song": song, "song_id": str(entry.get("song_id") or ""), "gi": gi, "ti": ti, "group": group,
                          "timeline": timeline, "name": str(label or ""), "tc": tc, "from": current, "cues": []})
        else:
            raise ExportError("INVALID_REQUEST", f"{song}: a timeline entry's action is create, update or retime, not {action!r}.")

    orders = _plan_order(groups, order, {p["group"]["LAId"] for p in plans if p["action"] == "create"}) if order is not None else []
    if not plans and not orders:
        raise ExportError("INVALID_REQUEST", "Nothing to write: every timeline already has its Start TC and its place.")

    updated = fmt.copy_record(project)
    need = (sum(fmt.IDS_PER_SECTION for p in plans for c in p["cues"] if c["cue_id"] is None)
            + sum((len(p["template"]["ids"]) + len(p["template"]["connections"])) if p.get("template") else fmt.IDS_PER_TIMELINE
                  for p in plans if p["action"] == "create"))
    ids = iter(fmt.allocate_ids(updated, need))
    pins_taken = fmt.project_pins(updated) if any(p.get("template") for p in plans) else set()
    changes, appended, free = [], {}, set(fmt.counter_paths(updated))
    for p in plans:
        group = updated["Groups"][p["gi"]]
        record_ids = None
        copied = None
        if p["action"] == "retime":
            timeline = group["Timelines"][p["ti"]]
            moved = fmt.retime(timeline, p["from"], p["tc"])
            free.add(f"/Groups/{p['gi']}/Timelines/{p['ti']}/{fmt.SECTIONS_FIELD}")
            if timeline.get("ShowOffsetLabels") is not True:
                fmt.show_offset_labels(timeline)
                free.add(f"/Groups/{p['gi']}/Timelines/{p['ti']}/ShowOffsetLabels")
            changes.append({"kind": "timeline", "action": "retime", "song": p["song"], "song_id": p["song_id"], "group_id": p["group"]["LAId"],
                            "timeline_id": timeline["LAId"], "name": p["name"], "tc_start_seconds": fmt.stored_seconds(p["tc"]),
                            "tc_from_seconds": p["from"], "moved": moved})
            continue
        if p["action"] == "create" and p.get("template"):
            # NEW TIMELINES FROM a template [0.60.0]: a copy of it, as LightAct duplicates a timeline (la_timeline_format)
            template = p["template"]
            own = [next(ids) for _ in template["ids"]]
            timeline, idmap = fmt.copy_template(template["timeline"], own, fmt.new_pins(len(template["pins"]), pins_taken), name=p["name"], length=p["length"])
            group["Timelines"].append(timeline)
            path = f"/Groups/{p['gi']}/Timelines"
            appended[path] = appended.get(path, 0) + 1
            connection_ids = []
            for record in template["connections"]:
                connection_ids.append(next(ids))
                updated[fmt.LAYER_CONNECTIONS].append(fmt.copy_connection(record, connection_ids[-1], idmap))
            if connection_ids:
                path = f"/{fmt.LAYER_CONNECTIONS}"
                appended[path] = appended.get(path, 0) + len(connection_ids)
            copied = {"template_id": template["id"], "template_name": template["name"], "objects": len(own), "pins": len(template["pins"]),
                      "layers": fmt.template_layers(template["timeline"], p["length"]), "tracks": len(timeline.get("Lanes") or []),
                      "connections": connection_ids}
            source = {}
        elif p["action"] == "create":
            record_ids = [next(ids) for _ in range(fmt.IDS_PER_TIMELINE)]
            timeline = fmt.new_timeline(record_ids, name=p["name"], length=p["length"], build=build)
            group["Timelines"].append(timeline)
            path = f"/Groups/{p['gi']}/Timelines"
            appended[path] = appended.get(path, 0) + 1
            source = {}
        else:
            timeline = group["Timelines"][p["ti"]]
            free.add(f"/Groups/{p['gi']}/Timelines/{p['ti']}/{fmt.SECTIONS_FIELD}")
            source = {r["LAId"]: r for r in fmt.sections(timeline)}
        written = []
        for index, cue in enumerate(p["cues"]):
            first = index == 0
            if cue["cue_id"] is None:
                cue_id, osc_id = next(ids), next(ids)
                written.append(fmt.new_section(cue_id, osc_id, timeline["LAId"], name=cue["name"], start=cue["stored_seconds"], length=cue["length_seconds"],
                                               color=cue["color"], build=build, tc_seconds=p["tc"], first=first))
                cue.update(cue_id=cue_id, osc_id=osc_id)
                continue
            record = source[cue["cue_id"]]
            cue["osc_id"] = record["OSC.BindV2"]["LAId"]
            if cue["action"] == "update":
                fmt.set_section(record, name=cue["name"], start=cue["stored_seconds"], length=cue["length_seconds"], tc_seconds=p["tc"], first=first)
            written.append(record)
        timeline[fmt.SECTIONS_FIELD][:] = written                 # in time order, as LightAct keeps them; the removed ones gone
        if p["tc"] > 0 and timeline.get("ShowOffsetLabels") is not True:
            fmt.show_offset_labels(timeline)
            if p["action"] == "update":
                free.add(f"/Groups/{p['gi']}/Timelines/{p['ti']}/ShowOffsetLabels")
        removed = [{"cue_id": i, "name": p["mine"][i]["name"], "seconds": p["mine"][i]["seconds"]} for i in p.get("remove", [])]
        adopted = p.get("adopted")
        change = {"kind": "timeline", "action": p["action"], "song": p["song"], "song_id": p["song_id"], "group_id": p["group"]["LAId"],
                  "timeline_id": timeline["LAId"], "name": p["name"], "length_seconds": p["length"],
                  "tc_start_seconds": fmt.stored_seconds(p["tc"]) if p["tc"] > 0 else 0.0, "cues": p["cues"], "removed": removed,
                  "adopted": adopted if adopted is not None and any(c["cue_id"] == adopted for c in p["cues"]) else None,
                  "max_error_seconds": max((c["error_seconds"] for c in p["cues"]), default=0.0)}
        if record_ids:
            change["ids"] = record_ids
        if copied:
            change.update(copied)
        changes.append(change)
    # TIMECODE & ORDER: last - every path above is the source's (a timeline's index before it moved), as the semantic
    # diff walks the source's indices through `reordered`
    reordered = {}
    for o in orders:
        group = updated["Groups"][o["gi"]]
        group["Timelines"][:] = [group["Timelines"][k] for k in o["perm"]]
        reordered[f"/Groups/{o['gi']}/Timelines"] = o["perm"]
        names = {t["LAId"]: str(t.get("Name") or "") for t in group["Timelines"]}
        changes.append({"kind": "order", "group_id": o["group"]["LAId"], "group": str(o["group"].get("Name") or ""),
                        "before": o["before"], "after": o["after"], "names": [names[i] for i in o["after"]]})
    return updated, changes, {"appended": appended, "free": sorted(free), "reordered": reordered}


def _canon(value: Any) -> str:
    return json.dumps(value, sort_keys=False, ensure_ascii=False, allow_nan=False)


def verify(before: dict, after: dict, changes: list[dict]) -> list[str]:
    """The copy as encoded, read back: every timeline the plan touched is exactly what the PLAN makes of it - its sections'
    places recomputed here from the starts that were asked for and the timeline's end (never taken from `apply`'s own
    numbers), every record rebuilt through the format module from those places and the SOURCE - and the copy as a whole
    holds every LAId once, new ones never one the source used. Returns the differences (empty = as planned)."""
    import la_transaction
    from lightact_adapter import curve_import as adapter

    found: list[str] = []
    build = before.get("Version")                                   # the records the plan makes follow the source's build
    _groups, was = _where(before)
    groups, now = _where(after)
    try:
        la_transaction._check_ids(after)
    except ValueError as exc:
        found.append(f"the copy: {exc}")
    source_ids = {obj["LAId"] for obj in adapter._objects(before) if type(obj.get("LAId")) is int}
    source_pins: set[str] | None = None
    new_pins: list[str] = []
    connections: list[dict] = []                                  # the LayerConnections the copies were to add, in order
    for change in changes:
        if change.get("kind") == "order":
            # TIMECODE & ORDER: the group holds exactly the planned order (each record itself is the semantic diff's)
            hits = groups.get(change["group_id"]) or []
            held = [t.get("LAId") for t in (hits[0][1].get("Timelines") or [])] if len(hits) == 1 else None
            if held != change["after"]:
                found.append(f"group {change['group']}: its timelines are not in the planned order")
            continue
        if change.get("action") == "retime":
            hits = now.get(change["timeline_id"]) or []
            if len(hits) != 1 or len(was.get(change["timeline_id"]) or []) != 1:
                found.append(f"timeline {change['timeline_id']} is not once in the copy")
                continue
            expected = fmt.copy_record(was[change["timeline_id"]][0][2])
            fmt.retime(expected, change["tc_from_seconds"], change["tc_start_seconds"])
            fmt.show_offset_labels(expected)
            if _canon(hits[0][2]) != _canon(expected):
                found.append(f"{change['name']}: the timeline in the copy is not the planned one - only its Start TC was to move")
            continue
        name = change["name"]
        hits = now.get(change["timeline_id"]) or []
        if len(hits) != 1:
            found.append(f"timeline {change['timeline_id']} is not once in the copy")
            continue
        gi, _ti, timeline = hits[0]
        if [g for g, _grp in groups.get(change["group_id"], [])] != [gi]:
            found.append(f"{name}: the timeline is not in group {change['group_id']}")
        tc = change["tc_start_seconds"]
        cues = change["cues"]
        if change["action"] == "create" and change.get("template_id") is not None:
            # NEW TIMELINES FROM a template: the template from the SOURCE, copied with the ids and pins the copy holds (read
            # in the same walk, position for position) - every link, field and layer then has to be what the copy rule makes
            hits_t = was.get(change["template_id"]) or []
            got_ids, got_pins = fmt.template_ids(timeline)
            try:
                if len(hits_t) != 1 or not got_ids or got_ids[0] != change["timeline_id"]:
                    raise ExportError("INTERNAL", "not one for one")
                expected, idmap = fmt.copy_template(hits_t[0][2], got_ids, got_pins, name=name, length=change["length_seconds"])
            except ExportError:
                found.append(f"{name}: the copy does not hold the template's objects and pins one for one")
                continue
            inside = fmt.connections_of(before, change["template_id"])[0]
            if len(inside) != len(change.get("connections") or []):
                found.append(f"{name}: the template's layer connections were not all copied")
            connections += [fmt.copy_connection(r, i, idmap) for r, i in zip(inside, change.get("connections") or [])]
            if source_pins is None:
                source_pins = fmt.project_pins(before)
            if source_pins & set(got_pins):
                found.append(f"{name}: a pin of the copy is one the source already has")
            new_pins += got_pins
            source = {}
            end = fmt.stored_seconds(change["length_seconds"])
            fresh = got_ids + list(change.get("connections") or []) + [i for c in cues if c["action"] == "add" for i in (c["cue_id"], c["osc_id"])]
        elif change["action"] == "create":
            expected = fmt.new_timeline(change["ids"], name=name, length=change["length_seconds"], build=build)
            source: dict = {}
            end = fmt.stored_seconds(change["length_seconds"])
            fresh = list(change["ids"]) + [i for c in cues if c["action"] == "add" for i in (c["cue_id"], c["osc_id"])]
        else:
            _bgi, _bti, before_timeline = was[change["timeline_id"]][0]
            expected = fmt.copy_record(before_timeline)
            source = {r.get("LAId"): r for r in fmt.sections(before_timeline) or [] if isinstance(r, dict)}
            end = fmt.length_seconds(before_timeline) or 0.0
            fresh = [i for c in cues if c["action"] == "add" for i in (c["cue_id"], c["osc_id"])]
        reused = sorted(source_ids & set(fresh))
        if reused:
            found.append(f"{name}: a new record has an id the source already used ({reused[:3]})")
        if tc > 0:
            fmt.show_offset_labels(expected)
        places = fmt.layout([c["seconds"] for c in cues], end) if cues else []
        if not cues or cues[0]["seconds"] != 0:
            found.append(f"{name}: its first section does not start at 0")
        sections = []
        for index, (cue, (start, length)) in enumerate(zip(cues, places)):
            first = index == 0
            if cue["action"] == "keep":
                record = source.get(cue["cue_id"])
                held = fmt.read_section(record) if record else None
                wanted_end = cues[index + 1]["seconds"] if index + 1 < len(cues) else end
                if not held or not fmt.keep(held, name=cue["name"], seconds=cue["seconds"], end=wanted_end, tc_seconds=tc, first=first):
                    found.append(f"{name}: section {cue['name']} was kept but is not the section the plan asks for")
                sections.append(record)
                continue
            if abs(start - cue["seconds"]) > fmt.time_tolerance(cue["seconds"]):
                found.append(f"{name}: section {cue['name']} would start {start - cue['seconds']:+.6f} s from where it was asked")
            if cue["action"] == "add":
                sections.append(fmt.new_section(cue["cue_id"], cue["osc_id"], change["timeline_id"], name=cue["name"], start=start, length=length,
                                                color=cue["color"], build=build, tc_seconds=tc, first=first))
            else:
                record = fmt.copy_record(source.get(cue["cue_id"]) or {})
                fmt.set_section(record, name=cue["name"], start=start, length=length, tc_seconds=tc, first=first)
                sections.append(record)
        expected[fmt.SECTIONS_FIELD] = sections
        if _canon(timeline) != _canon(expected):
            differing = [k for k in expected if _canon(expected.get(k)) != _canon(timeline.get(k))] + [k for k in timeline if k not in expected]
            found.append(f"{name}: the timeline in the copy is not the planned one ({', '.join(differing[:6])})")
        read = [fmt.read_section(r) for r in fmt.sections(timeline) or []]
        duration = fmt.length_seconds(timeline) or 0.0
        if (not read or any(r is None for r in read) or read[0]["seconds"] != 0
                or any(abs(a["seconds"] + a["length"] - b["seconds"]) > 2 * fmt.time_tolerance(b["seconds"]) for a, b in zip(read, read[1:]))
                or abs(read[-1]["seconds"] + read[-1]["length"] - duration) > 2 * fmt.time_tolerance(duration)):
            found.append(f"{name}: its sections do not run back to back from 0 to its end")
    if len(new_pins) != len(set(new_pins)):
        found.append("two copies share a pin id")
    # the LayerConnections the copies added: exactly the templates' own, re-pointed - after every one the source had
    had = before.get(fmt.LAYER_CONNECTIONS) if isinstance(before.get(fmt.LAYER_CONNECTIONS), list) else []
    has = after.get(fmt.LAYER_CONNECTIONS) if isinstance(after.get(fmt.LAYER_CONNECTIONS), list) else []
    if connections and (_canon(has[:len(had)]) != _canon(had) or _canon(has[len(had):]) != _canon(connections)):
        found.append("the layer connections the copies added are not their templates' own")
    return found
