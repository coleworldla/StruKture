"""Export to LightAct: a verified backup, then a new sibling project - or nothing.

The vendored adapter (lightact_adapter.curve_import) stays the one authority for
validation, native key encoding and the project re-encode. This module replaces
only its publication step, which wrote straight to the final file names:

  1. freeze   read the project and the package once; hash both; every later step uses those bytes
  2. validate plan_import on the frozen bytes; resource limits; expected project / block hashes
  3. stage    encode the new project in memory, decode it again and prove that ONLY the selected
              curves' Keys and their variables' InputSource differ from the source
  4. journal  an append-only, fsynced record of each stage, keyed by the job id
  5. publish  backup first (verified byte-identical) and only then the package copy, the target
              catalog, the native keys, the new project, the provenance - each written to a
              job-owned temp file on the destination's own filesystem, fsynced, and renamed to a
              name that must not exist. There is no replace-existing path anywhere.
  6. receipt  the completion report is published last; a job without it is not complete

The selected .la is never a write target. Immediately before anything is published the
source is hashed again: if LightAct saved in the meantime the job ends as stale.
Cancellation is honoured up to the moment before each publication; what was already
published (a backup is harmless and useful) is kept and reported, and only temp files
carrying this job's id are removed.
"""
from __future__ import annotations

import errno
import json
import math
import os
import re
import shutil
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from lightact_adapter import curve_import as adapter
from lightact_adapter.strukture_native import SENTINEL, native_saved_keys

REPORT_SCHEMA = "strukture.lightact-export-report.v1"
JOURNAL_SCHEMA = "strukture.lightact-export-journal.v1"
NATIVE_KEYS_SCHEMA = "strukture.lightact-native-keys.v1"
JOB_ID = re.compile(r"^[0-9A-Za-z][0-9A-Za-z_-]{7,63}$")

# A project StruKture wrote carries the job that made it in its name (`Show__curves_<job>.la`). An export FROM such a
# project used to stack the next job on top, and LightAct is then opened on the newest - so the name grew by 37
# characters an export, until the backup's staged name ran past Windows' MAX_PATH and the write failed with ENOENT
# (the fourth export of a real show). The names an export makes are built on the project's name WITHOUT the jobs
# before it: the pairing of a backup and its project is the job id they share, and the source's full path and
# hash are in the report and the provenance.
EXPORT_SUFFIX = re.compile(r"(?:__curves_\d{8}T\d{6,9}Z_[0-9a-f]{8})+$")
# Windows refuses a path of 260 characters or more unless long paths are switched on system-wide - and LightAct has
# to open the project that is written. Checked before anything is staged, so the refusal says what is wrong.
MAX_WINDOWS_PATH = 259


def export_stem(stem: str) -> str:
    """The project's own name: `stem` without the `__curves_<job>` tails of the exports it came from."""
    return EXPORT_SUFFIX.sub("", stem) or stem


MAX_PROJECT_BYTES = 1024 ** 3
MAX_PACKAGE_BYTES = 256 * 1024 ** 2
MAX_TOTAL_KEYS = 2_000_000


class ExportError(Exception):
    """A failure the UI can act on: a stable code, a message that names the control and the fix."""

    def __init__(self, code: str, message: str, **detail: Any):
        super().__init__(message)
        self.code, self.message, self.detail = code, message, detail


# The vendored validator raises ValueError with these measured messages (the file is hash-pinned,
# and tests/test_transaction.py proves every mapping against the real messages).
_MESSAGE_CODES = (
    ("Stale or wrong project fingerprint", "STALE_PROJECT"),
    ("has no validated writer", "UNSUPPORTED_LIGHTACT_BUILD"),
    ("lightact_version does not match the saved project", "UNSUPPORTED_LIGHTACT_BUILD"),
    ("Nonzero layer start", "NONZERO_LAYER_START"),
    ("Package duration must equal", "DURATION_MISMATCH"),
    ("bound more than once", "DUPLICATE_DESTINATION"),
    ("collide after native time quantization", "TIME_QUANTIZATION_COLLISION"),
    ("is missing or ambiguous", "AMBIGUOUS_DESTINATION"),
    ("not on the selected track", "AMBIGUOUS_DESTINATION"),
    ("belongs to a different timeline", "AMBIGUOUS_DESTINATION"),
    ("ownership does not match", "AMBIGUOUS_DESTINATION"),
    ("duplicate native object IDs", "AMBIGUOUS_DESTINATION"),
    ("Only existing Float variables", "UNSUPPORTED_NATIVE_TYPE"),
    ("does not match the measured Float adapter", "UNSUPPORTED_NATIVE_TYPE"),
    ("0..1 Float range", "UNSUPPORTED_NATIVE_TYPE"),
    ("do not match the measured [time, value, sentinel, mode] layout", "UNSUPPORTED_NATIVE_TYPE"),
    ("endpoint keys are required", "INVALID_KEYS"),
    ("each key must be", "INVALID_KEYS"),
    ("times must increase", "INVALID_KEYS"),
    ("values must be normalized", "INVALID_KEYS"),
    ("only evaluated linear or hold", "INVALID_KEYS"),
    ("explicitly span 0 through", "INVALID_KEYS"),
    ("must be finite and numeric", "INVALID_KEYS"),
    ("cannot be represented as", "INVALID_KEYS"),
)


def classify(message: str) -> str:
    for needle, code in _MESSAGE_CODES:
        if needle in message:
            return code
    return "INVALID_REQUEST"


# ---------------------------------------------------------------- LightAct's null id on graph nodes [0.22.7]
#
# 4294967294 is the id LightAct writes for "no object". The vendored check (`curve_import._check_ids`) lets it pass on
# the untyped viewport `Data` records every project has, and refuses it anywhere else - so a whole project could not be
# read once LightAct had saved it with the id on GRAPH NODES: measured on a show after a Notch block was reloaded, two
# Notch layers held 75 and 15 getter nodes (`LAType 2`, `Type 8` Reference, `Data {"Output": true}` with no `Parent`,
# their one output wired to nothing), all with that id - LightAct re-creates a reloaded block's variables and leaves the
# getters of the old ones behind, naming no object themselves. ("LAId must be a nonnegative object ID, not a native
# sentinel", with no project read at all.)
#
# A graph node is never what an export addresses: a binding names a group, a timeline, a track, a layer, a variable and a
# curve, each looked up by `_one()`, which refuses this id as an identifier and demands exactly one match - that stays as
# it is, as does the refusal of the id on anything that is NOT a node (a layer, a variable, a curve with it cannot be
# told from another). The file is hash-pinned, so the rule is stated here and put in its place at import.
# LightAct 4.17.0 saves graph nodes as LAType 50 (connections 52, comments 51) where 4.16 wrote 2 for all three -
# measured on show A (a real show project, not in the repo) saved by both builds (2026-11-18): a node is a node in either build.
NODE_LATYPE = 2
NODE_LATYPES = frozenset({NODE_LATYPE, 50})


def is_null_identity(obj: dict) -> bool:
    """An object carrying LightAct's "no object" id that identifies nothing an export can address."""
    return obj.get("LAId") == SENTINEL and ("LAType" not in obj or obj.get("LAType") in NODE_LATYPES)


def null_nodes(project: dict) -> list[dict]:
    """Where LightAct left graph nodes with its null id: [{ timeline, layer, layer_id, count, unreferencing }]."""
    out = []
    for group in project.get("Groups") or []:
        for timeline in (group.get("Timelines") or []) if isinstance(group, dict) else []:
            for layer in (timeline.get("Layers") or []) if isinstance(timeline, dict) else []:
                nodes = [n for n in ((layer.get("Setup") or {}).get("Nodes") or []) if isinstance(n, dict) and n.get("LAId") == SENTINEL]
                if nodes:
                    out.append({"timeline": str(timeline.get("Name") or ""), "layer": str(layer.get("Name") or ""), "layer_id": layer.get("LAId"), "count": len(nodes),
                                "unreferencing": sum(1 for n in nodes if "Parent" not in (n.get("Data") or {}))})
    return out


def _check_ids(project: dict) -> None:
    ids = [adapter._id(obj["LAId"], "LAId") for obj in adapter._objects(project) if "LAId" in obj and not is_null_identity(obj)]
    if len(ids) != len(set(ids)):
        raise ValueError("Project contains duplicate native object IDs")


adapter._check_ids = _check_ids


# ---------------------------------------------------------------- a build's own Save, measured [0.31.0]
#
# The vendored WRITER_BUILDS lists LightAct 4.16.5 as `native_save_pending`: the writer takes it, but no project the writer
# wrote had been through 4.16.5's own Save (upstream's `verify-save` step). Measured on 2026-10-05 on the real show: an
# export of 50 curves - Float lanes, Mapping and Blend mode choices, 143,130 keys - written into a 4.16.5 save, opened in
# LightAct 4.16.5 and saved there, came back with every key count, mode and object id unchanged, every coordinate within
# 1e-8 of what was written (the 4.16.0 save model's own numbers), and every variable still playing its curve. The vendored
# file is hash-pinned, so the evidence is recorded here and the entry promoted at import, as `_check_ids` is replaced above.
NATIVE_SAVE_MEASURED = {
    "4.16.5-0-g99f45723d": "2026-10-05, the real show: 50 curves, 143,130 keys through LightAct 4.16.5's own Save - "
                           "counts, modes and object ids unchanged, coordinates within 1e-8, every variable still playing",
    "4.18.0-0-g39c26b16a": "2026-12-29, test projects: an eased, smooth and stepped Opacity lane and a Mapping choice (410 keys) written "
                           "into a 4.18.0 save and into a 4.17.0 one, and four lanes of a real Notch block with its layer's Opacity (186 keys) "
                           "into a 4.18.0 save; opened and saved in LightAct 4.18.0 - counts, modes and references unchanged, "
                           "coordinates within 1e-8, the picture within 1 % of the lane, every Notch-bound control within 4e-5",
}
for _build in NATIVE_SAVE_MEASURED:
    if adapter.WRITER_BUILDS.get(_build) == "native_save_pending":
        adapter.WRITER_BUILDS[_build] = "native_save_verified"


# ---------------------------------------------------------------- LightAct 4.17.0 [0.60.1]
#
# The vendored WRITER_BUILDS ends at 4.16.5. LightAct 4.17.0 (`4.17.0-0-ga53e80a17`, installed 2026-11-18) changed how a
# project is saved - graph nodes LAType 50, timelines / sections / tracks / layers with other fields, asset records with a
# file name instead of a path - but NOT what the writer touches. Measured on show A (a real show project), saved by 4.16.5 and
# then by 4.17.0: all 18,244 variable, list and curve records (LAType 6 / 15 / 14) kept their fields, their order and their
# key layout [x, y, sentinel, mode]; 8,763 of 8,964 curves are byte-identical, and the other 201 are the RESTING flat
# curves of choice controls (Blend mode, Clip mode, Play mode - none of them playing) that 4.17 re-wrote from LightAct's
# 0.5 placeholder to the control's own value, at exactly (Value - Min) / (Max - Min): the height the enum writer
# (la_reference) keys. So the writer takes 4.17.0; that a curve the writer wrote comes back from 4.17's own Save is a
# separate measurement (`verify-save`), pending until it is made - the same path 4.16.5 took.
#
# LightAct 4.18.0 (`4.18.0-0-g39c26b16a`) [0.69.2] changed none of it: a 4.17.0 project opened and saved by 4.18.0 (2026-12-29) kept
# all 121 variable, list and curve records with their fields, their order and their key layout, and every timeline, section,
# track and layer field; the project itself gained `Plugin` and `ImgExport`. Its own Save of what the writer wrote is measured
# too (NATIVE_SAVE_MEASURED above), so it is verified, where 4.17.0's is still pending.
LATER_BUILDS = {
    "4.17.0-0-ga53e80a17": "2026-11-18, show A saved by 4.16.5 and 4.17.0: 18,244 variable / list / curve "
                           "records with their fields, order and key layout unchanged",
    "4.18.0-0-g39c26b16a": "2026-12-29, a 4.17.0 project saved by 4.18.0: 121 variable / list / curve records with their "
                           "fields, order and key layout unchanged",
}
for _build in LATER_BUILDS:
    adapter.WRITER_BUILDS.setdefault(_build, "native_save_verified" if _build in NATIVE_SAVE_MEASURED else "native_save_pending")


# ---------------------------------------------------------------- a layer a hair off the timeline's start
#
# The vendored adapter takes a curve only on a layer that starts EXACTLY at 0: `layer["Pos"][0] != 0` refuses it, in
# inspect_project (the control is listed "Curve timing on layers with nonzero start has not been validated") and in
# plan_import. LightAct leaves float residue there when a layer is dragged or snapped back to the start - measured on a
# real show (2026-11-11): three song timelines held layers at -7.86e-06 s, +3.81e-06 s (2^-18) and -6.103e-05 s (2^-14),
# and EXPORT ALL left every lane bound to those layers out, a strobe here, a camera there.
#
# A layer within LAYER_START_TOLERANCE_SECONDS of 0 is taken to start at 0. The adapter is shown a view of the project
# in which that start is 0 (only the dicts and lists on the way to such a layer are copied; the caller's project is never
# touched), and the project it plans gets LightAct's own start back, so the semantic diff still proves that only the
# selected curves changed and the layer stays exactly where LightAct put it. Its curve then plays that offset early (a
# layer before 0) or late (after 0): at most 0.1 ms - a 167th of a frame at 60 fps, and inside the export's own stated
# timing bound (4e-7 x the layer's length) for any layer longer than 250 s. The catalog keeps start_seconds 0 for such a
# layer and adds start_offset_seconds; the report names the offset. A layer placed later stays refused, as before.
LAYER_START_TOLERANCE_SECONDS = 1e-4


def layer_start_offset(start: Any) -> float | None:
    """A layer start that is a hair off 0 - to be taken as 0 - else None (0 itself, a later start, not a number)."""
    if isinstance(start, bool) or not isinstance(start, (int, float)) or not math.isfinite(start) or start == 0:
        return None
    return start if abs(start) <= LAYER_START_TOLERANCE_SECONDS else None


def _zero_start_view(project: dict) -> tuple[dict, dict]:
    """`project` with every layer a hair off 0 starting at 0, and {layer id: LightAct's own start} for those layers."""
    offsets: dict = {}
    groups = project.get("Groups") if isinstance(project, dict) else None
    if not isinstance(groups, list):
        return project, offsets
    new_groups = None
    for gi, group in enumerate(groups):
        timelines = group.get("Timelines") if isinstance(group, dict) else None
        if not isinstance(timelines, list):
            continue
        new_timelines = None
        for ti, timeline in enumerate(timelines):
            layers = timeline.get("Layers") if isinstance(timeline, dict) else None
            if not isinstance(layers, list):
                continue
            new_layers = None
            for li, layer in enumerate(layers):
                pos = layer.get("Pos") if isinstance(layer, dict) else None
                offset = layer_start_offset(pos[0]) if isinstance(pos, list) and pos else None
                if offset is None:
                    continue
                if new_layers is None:
                    new_layers = list(layers)
                new_layers[li] = dict(layer, Pos=[0.0] + list(pos[1:]))
                offsets[layer.get("LAId")] = offset
            if new_layers is None:
                continue
            if new_timelines is None:
                new_timelines = list(timelines)
            new_timelines[ti] = dict(timeline, Layers=new_layers)
        if new_timelines is None:
            continue
        if new_groups is None:
            new_groups = list(groups)
        new_groups[gi] = dict(group, Timelines=new_timelines)
    return (project if new_groups is None else dict(project, Groups=new_groups)), offsets


def _restore_starts(updated: dict, offsets: dict) -> None:
    """Give the layers of a planned project (the adapter's own deep copy) LightAct's own start back."""
    for group in updated.get("Groups") or []:
        for timeline in group.get("Timelines") or []:
            for layer in timeline.get("Layers") or []:
                if isinstance(layer, dict) and layer.get("LAId") in offsets:
                    layer["Pos"][0] = offsets[layer["LAId"]]


def start_offset_note(layer_id: Any, offset: float) -> str:
    return (f"Layer {layer_id} starts {offset:+.3e} s off the timeline's start (LightAct's rounding); within "
            f"{LAYER_START_TOLERANCE_SECONDS * 1000:g} ms it is taken as 0, so its curves play {abs(offset) * 1e6:.1f} microseconds "
            f"{'early' if offset < 0 else 'late'}. The layer itself was not moved.")


_vendored_inspect_project = getattr(adapter.inspect_project, "__wrapped__", adapter.inspect_project)
_vendored_plan_import = getattr(adapter.plan_import, "__wrapped__", adapter.plan_import)


def _inspect_project(project: dict, *, project_sha256: str) -> dict:
    view, offsets = _zero_start_view(project)
    catalog = _vendored_inspect_project(view, project_sha256=project_sha256)
    if offsets:
        for group in catalog["groups"]:
            for timeline in group["timelines"]:
                for track in timeline["tracks"]:
                    for layer in track["layers"]:
                        if layer["id"] in offsets:
                            layer["start_offset_seconds"] = offsets[layer["id"]]
    return catalog


def _plan_import(project: dict, package: dict, *, project_sha256: str) -> tuple[dict, dict]:
    view, offsets = _zero_start_view(project)
    updated, report = _vendored_plan_import(view, package, project_sha256=project_sha256)
    if offsets:
        _restore_starts(updated, offsets)
        layer_id = (report.get("target") or {}).get("layer_id")
        if layer_id in offsets:
            report["layer_start_offset_seconds"] = offsets[layer_id]
            report["notes"] = list(report.get("notes") or []) + [start_offset_note(layer_id, offsets[layer_id])]
    return updated, report


_inspect_project.__wrapped__ = _vendored_inspect_project
_plan_import.__wrapped__ = _vendored_plan_import
adapter.inspect_project = _inspect_project
adapter.plan_import = _plan_import


def new_job_id() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "_" + uuid.uuid4().hex[:8]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


# ---------------------------------------------------------------- publication primitives

def _fsync_dir(folder: Path) -> None:
    if os.name == "nt":
        return                                              # no directory handles to sync on Windows
    try:
        fd = os.open(folder, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def stage_bytes(final: Path, job_id: str, data: bytes) -> Path:
    """Write `data` to a job-owned temp file beside `final` (same filesystem), durably."""
    tmp = final.with_name(f".{final.name}.{job_id}.tmp")
    with tmp.open("xb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    return tmp


def publish_exclusive(tmp: Path, final: Path) -> str:
    """Move a staged file to a name that must not exist yet. Never replaces. Returns the method used."""
    if final.exists():
        raise FileExistsError(errno.EEXIST, f"{final.name} already exists; nothing is ever overwritten", str(final))
    if os.name == "nt":
        os.rename(tmp, final)                               # MoveFile without REPLACE_EXISTING: atomic, fails if present
        method = "rename"
    else:
        try:
            os.link(tmp, final)                             # atomic, fails if present
            os.unlink(tmp)
            method = "link"
        except FileExistsError:
            raise
        except OSError:
            # a filesystem without hard links: exclusive create + copy. Exclusive, verified, but not atomic.
            with final.open("xb") as out, tmp.open("rb") as src:
                shutil.copyfileobj(src, out)
                out.flush()
                os.fsync(out.fileno())
            os.unlink(tmp)
            method = "exclusive-copy"
    _fsync_dir(final.parent)
    return method


def owned_temps(folders: list[Path], job_id: str) -> list[Path]:
    suffix = f".{job_id}.tmp"
    found = []
    for folder in folders:
        if folder.is_dir():
            found.extend(p for p in folder.iterdir() if p.is_file() and p.name.startswith(".") and p.name.endswith(suffix))
    return found


class Journal:
    """Append-only stage log. Each line is flushed and fsynced before the step it describes continues."""

    def __init__(self, path: Path, job_id: str):
        self.path, self.job_id = path, job_id
        self.handle = path.open("x", encoding="utf-8", newline="\n")
        self.write("journal_opened", schema=JOURNAL_SCHEMA)

    def write(self, stage: str, **fields: Any) -> None:
        record = {"at": _now(), "job_id": self.job_id, "stage": stage, **fields}
        self.handle.write(json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n")
        self.handle.flush()
        os.fsync(self.handle.fileno())

    def close(self) -> None:
        try:
            self.handle.close()
        except OSError:
            pass


def read_journal(path: Path) -> list[dict]:
    records = []
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except ValueError:
                break                                        # a torn last line: everything before it is intact
    return records


# ---------------------------------------------------------------- semantic diff

def semantic_diff(before: Any, after: Any, *, curve_ids: set[int], variable_ids: set[int], limit: int = 20,
                  range_ids: set[int] | None = None, free_paths: set[str] | None = None,
                  appended: dict[str, int] | None = None, reordered: dict[str, list[int]] | None = None) -> list[str]:
    """Paths where `after` differs from `before` beyond the intended fields. Types are compared
    strictly (1 is not 1.0): LightAct's own loader is the judge of what a number is.

    CREATE TIMELINES [la_timelines] adds two allowances, each checked in full by `la_timelines.verify`: `free_paths` are
    subtrees not compared here (the cue list of a timeline it updates), `appended` lists that may grow by exactly that
    many items at their END (a group's new timelines) - every item that was there is still compared. TIMECODE & ORDER
    [0.59.12] adds `reordered`: a list whose items were put in another order - `perm[i]` is where its i-th item was - each
    compared, whole, with the item it was (under the SOURCE's path, as the free paths name it)."""
    found: list[str] = []
    ranged = range_ids or set()
    free = free_paths or set()
    grows = appended or {}
    moved = reordered or {}

    def walk(a: Any, b: Any, path: str, owner: Any = None) -> None:
        if len(found) >= limit or path in free:
            return
        if type(a) is not type(b):
            found.append(f"{path}: {type(a).__name__} became {type(b).__name__}")
        elif isinstance(a, dict):
            if list(a.keys()) != list(b.keys()):
                found.append(f"{path}: fields changed or reordered")
                return
            identity = a.get("LAId")
            if type(identity) is int and b.get("LAId") == identity:
                owner = identity
            for key in a:
                if key == "Keys" and identity in curve_ids and b.get("LAId") == identity:
                    continue
                if key == "InputSource" and identity in variable_ids and b.get("LAId") == identity:
                    continue
                # a whole number given its range: its own Data.SrcData.Min / Max, and nothing else of it
                if key in ("Min", "Max") and owner in ranged and path.endswith("/Data/SrcData"):
                    continue
                walk(a[key], b[key], f"{path}/{key}", owner)
        elif isinstance(a, list):
            if len(b) != len(a) + grows.get(path, 0):
                found.append(f"{path}: {len(a)} items became {len(b)}")
                return
            perm = moved.get(path)
            if perm is not None:
                if path in grows or sorted(perm) != list(range(len(a))) or len(b) != len(a):
                    found.append(f"{path}: not a re-ordering of its {len(a)} items")
                    return
                for index, was in enumerate(perm):              # each item against the one it was, wherever it went
                    walk(a[was], b[index], f"{path}/{was}", owner)
                return
            for index, (x, y) in enumerate(zip(a, b)):         # an appended list: what was there, item by item
                walk(x, y, f"{path}/{index}", owner)
        elif a != b:
            found.append(f"{path}: {a!r} became {b!r}")

    walk(before, after, "")
    return found


# ---------------------------------------------------------------- the job

BUNDLE_SCHEMA = "strukture.lightact-curve-bundle.v1"


def packages_of(document: dict) -> list[dict]:
    """The strict packages of a staged document. The vendored package addresses exactly ONE layer, so an export
    to several layers of a project is a bundle of packages — one per layer — applied in one transaction."""
    if isinstance(document, dict) and document.get("schema") == BUNDLE_SCHEMA:
        packages = document.get("packages")
        references = document.get("references")
        timelines = document.get("timelines")
        order = document.get("timeline_order")                  # TIMECODE & ORDER [0.59.12]: a group's timelines re-ordered
        if not isinstance(packages, list) or not all(isinstance(p, dict) for p in packages) or not (packages or references or timelines or order):
            raise ExportError("INVALID_REQUEST", "A curve bundle needs a list of packages, reference curves or timelines.")
        extra = set(document) - {"schema", "packages", "references", "timelines", "timeline_order"}
        if extra:
            raise ExportError("INVALID_REQUEST", f"Unknown field(s) in the curve bundle: {', '.join(sorted(extra))}")
        return packages
    return [document]


def _check_package_limits(package_bytes: bytes, package: dict) -> int:
    if len(package_bytes) > MAX_PACKAGE_BYTES:
        raise ExportError("RESOURCE_LIMIT", f"The staged package is {len(package_bytes)} bytes; the limit is {MAX_PACKAGE_BYTES}. Raise the error target or export fewer controls.")
    total = 0
    parameters = [p for one in packages_of(package) for p in (one.get("parameters") or [])]
    for parameter in parameters:
        for component in (parameter.get("components") or []) if isinstance(parameter, dict) else []:
            keys = component.get("keys") if isinstance(component, dict) else None
            total += len(keys) if isinstance(keys, list) else 0
    if total > MAX_TOTAL_KEYS:
        raise ExportError("RESOURCE_LIMIT", f"The package has {total} keys; the limit is {MAX_TOTAL_KEYS}. Raise the error target or export fewer controls.")
    return total


def _read_frozen(path: Path, limit: int, what: str) -> bytes:
    size = path.stat().st_size
    if size > limit:
        raise ExportError("RESOURCE_LIMIT", f"{what} is {size} bytes; the limit is {limit}.")
    return path.read_bytes()


def plan(project_bytes: bytes, package_bytes: bytes) -> tuple[dict, dict, dict, dict]:
    """Validate through the vendored adapter. Returns (source project, updated project, report, package)."""
    try:
        project = adapter._decode(project_bytes)
        package = adapter._decode(package_bytes)
    except ValueError as exc:
        raise ExportError("INVALID_REQUEST", f"Not valid JSON: {exc}") from exc
    _check_package_limits(package_bytes, package)
    packages = packages_of(package)
    digest = adapter._sha(project_bytes)
    # every package is validated by the vendored adapter against the SAVED project's fingerprint and applied to
    # the result of the one before it; two packages never share a layer or a curve
    import la_controls
    updated, reports, layers, curves = project, [], set(), set()
    for one in packages:
        target = one.get("target") if isinstance(one.get("target"), dict) else {}
        layer_id = target.get("layer_id")
        if layer_id in layers:
            raise ExportError("DUPLICATE_DESTINATION", f"Two packages of this export address layer {layer_id}. A layer takes one package.")
        layers.add(layer_id)
        try:
            # a 0..1 Float is the vendored adapter's; a wide slider, a whole number, a value of a colour are la_controls' [0.71.0]
            rest, mine = la_controls.split(updated, one)
            report = None
            if rest is not None:
                updated, report = adapter.plan_import(updated, rest, project_sha256=digest)
            if mine:
                updated, own = la_controls.apply(updated, one, mine, project_sha256=digest)
                report = la_controls.merge(report, own)
        except (ValueError, KeyError, TypeError, OverflowError) as exc:
            message = str(exc) if not isinstance(exc, KeyError) else f"The project or package is missing the field {exc}"
            if len(packages) > 1:
                message = f"Layer {layer_id}: {message}"
            raise ExportError(classify(message), message) from exc
        for change in report["changes"]:
            if change["curve_id"] in curves:
                raise ExportError("DUPLICATE_DESTINATION", f"Curve {change['curve_id']} is written by two packages of this export.")
            curves.add(change["curve_id"])
        reports.append(report)
    # reference curves (a layer's Mapping keyed over time) are not the vendored adapter's: la_reference writes them,
    # from a format measured on a project LightAct saved — after the Float packages, in the same transaction
    references = package.get("references") if isinstance(package, dict) and package.get("schema") == BUNDLE_SCHEMA else None
    reference_changes: list[dict] = []
    if references:
        # the vendored build check sees only Float packages; a bundle of reference curves alone must pass it too
        version = project.get("Version")
        if version not in adapter.WRITER_BUILDS:
            raise ExportError("UNSUPPORTED_LIGHTACT_BUILD", f"LightAct {version} has no validated writer; supported: {', '.join(adapter.WRITER_BUILDS)}")
        import la_reference
        updated, reference_changes = la_reference.apply(updated, references, project_sha256=digest)
        for change in reference_changes:
            if change["curve_id"] in curves:
                raise ExportError("DUPLICATE_DESTINATION", f"Curve {change['curve_id']} is written by two parts of this export.")
            curves.add(change["curve_id"])
    # CREATE TIMELINES: timelines and their cues (la_timelines, through the one module that holds their format) - last,
    # in the same transaction. Their changes are not curve changes: they travel as `timelines`, with what the semantic
    # diff may let through for them as `timeline_paths`
    timelines = package.get("timelines") if isinstance(package, dict) and package.get("schema") == BUNDLE_SCHEMA else None
    order = package.get("timeline_order") if isinstance(package, dict) and package.get("schema") == BUNDLE_SCHEMA else None
    timeline_changes: list[dict] = []
    timeline_paths: dict = {"appended": {}, "free": [], "reordered": {}}
    if timelines or order:
        version = project.get("Version")
        if version not in adapter.WRITER_BUILDS:
            raise ExportError("UNSUPPORTED_LIGHTACT_BUILD", f"LightAct {version} has no validated writer; supported: {', '.join(adapter.WRITER_BUILDS)}")
        import la_timelines
        updated, timeline_changes, timeline_paths = la_timelines.apply(updated, timelines or [], project_sha256=digest, order=order)
    if len(reports) == 1 and not reference_changes and not timeline_changes:
        return project, updated, reports[0], package
    if reports:
        merged = dict(reports[0])
    else:
        notes = ["Only selected curve keys and their variables' InputSource were changed."] if reference_changes else []
        if any(c.get("action") in ("create", "update") for c in timeline_changes):
            notes.append("Timelines were created and StruKture's cues written; no cue made by hand was changed.")
        if any(c.get("action") == "retime" or c.get("kind") == "order" for c in timeline_changes):
            notes.append("Only timelines' Start TCs and their order in their groups were changed; no section was renamed, moved or removed.")
        merged = {"schema": "lightact.curve-import-report.v1", "status": "validated_in_memory",
                  "duration_seconds": reference_changes[0]["duration_seconds"] if reference_changes else None,
                  "lightact_version": project.get("Version"), "writer_evidence": adapter.WRITER_BUILDS[project.get("Version")],
                  "runtime_verified": False, "notes": notes}
    merged["changes"] = [dict(change, layer_id=r["target"]["layer_id"], duration_seconds=r["duration_seconds"]) for r in reports for change in r["changes"]] + reference_changes
    merged["changed_components"] = sum(r["changed_components"] for r in reports) + len(reference_changes)
    merged["layers"] = [{"target": r["target"], "duration_seconds": r["duration_seconds"], "changed_components": r["changed_components"],
                         **({"start_offset_seconds": r["layer_start_offset_seconds"]} if "layer_start_offset_seconds" in r else {})} for r in reports]
    merged.pop("layer_start_offset_seconds", None)               # per layer, in `layers`
    for r in reports[1:]:                                           # a layer a hair off 0 says so, whichever package it was
        for note in r.get("notes") or []:
            if note not in (merged.get("notes") or []):
                merged["notes"] = list(merged.get("notes") or []) + [note]
    if timeline_changes:
        merged["timelines"] = timeline_changes
        merged["timeline_paths"] = timeline_paths
    merged.pop("target", None)
    return project, updated, merged, package


def _native_keys_document(package: dict, updated: dict, report: dict) -> dict:
    by_id = {obj["LAId"]: obj for obj in adapter._objects(updated) if "LAId" in obj}
    components = []
    for change in report["changes"]:
        keys = by_id[change["curve_id"]]["Keys"]
        components.append({"parameter": change["parameter"], "component": change["component"],
                           "variable_id": change["variable_id"], "curve_id": change["curve_id"],
                           "keys": keys, "keys_after_one_save": native_saved_keys(keys)})
        if "layer_id" in change:                           # a bundle: each layer has its own duration
            components[-1].update(layer_id=change["layer_id"], duration_seconds=change["duration_seconds"])
    return {"schema": NATIVE_KEYS_SCHEMA, "duration_seconds": report["duration_seconds"], "sentinel": SENTINEL,
            "serialization": "float32_then_8_decimal_then_float32", "save_model": "float32_truncated_to_8_decimals",
            "components": components}


def run_export(project_path: Path, package_path: Path, *, job_id: str | None = None,
               expected_project_sha256: str | None = None, expected_blocks: list[dict] | None = None,
               provenance: dict | None = None, catalog: bool = True,
               progress: Callable[[float, str, str], None] = lambda p, s, m: None,
               cancelled: Callable[[], bool] = lambda: False,
               fault: Callable[[str], None] = lambda stage: None) -> dict:
    """The whole transaction. `fault(stage)` is a test hook called before each publication step."""
    job_id = job_id or new_job_id()
    if not JOB_ID.match(job_id):
        raise ExportError("INVALID_REQUEST", "The job id has characters that cannot go into a file name.")
    try:
        project_path = project_path.resolve(strict=True)
        package_path = package_path.resolve(strict=True)
    except OSError as exc:
        raise ExportError("INVALID_REQUEST", f"File not found: {exc}") from exc
    if project_path.suffix.lower() != ".la":
        raise ExportError("INVALID_REQUEST", "Select a saved .la project.")

    # 1. freeze
    progress(0.05, "validating", "reading the saved project")
    source = _read_frozen(project_path, MAX_PROJECT_BYTES, "The LightAct project")
    package_bytes = _read_frozen(package_path, MAX_PACKAGE_BYTES, "The staged package")
    digest = adapter._sha(source)
    if expected_project_sha256 and expected_project_sha256 != digest:
        raise ExportError("STALE_PROJECT", "The LightAct project was saved again after its targets were read. Refresh the destination and review the bindings.",
                          expected=expected_project_sha256, found=digest)
    for block in expected_blocks or []:
        from la_bindings import sha256_file
        path = Path(str(block.get("path", "")))
        if not path.is_file():
            raise ExportError("STALE_BLOCK", f"The Notch block {path.name} is no longer where the project points. Refresh the block profile and review the bindings.")
        found, _size = sha256_file(path)
        if found != block.get("sha256"):
            raise ExportError("STALE_BLOCK", f"{path.name} is a different block revision than the one the bindings were verified against. Refresh the block profile and review the bindings.",
                              expected=block.get("sha256"), found=found)

    # 2. validate + 3. stage in memory
    progress(0.15, "validating", "checking every binding against the project")
    source_project, updated, report, package = plan(source, package_bytes)
    encoded = adapter._encode(updated)
    progress(0.35, "validating", "proving that only the selected curves change")
    curve_ids = {c["curve_id"] for c in report["changes"]}
    # (one value of a colour is named by its curve; what is switched to play is the control it belongs to)
    variable_ids = {c.get("owner_id", c["variable_id"]) for c in report["changes"]}
    range_ids = {c["variable_id"] for c in report["changes"] if c.get("range")}
    allowed = report.get("timeline_paths") or {}
    decoded = adapter._decode(encoded)
    unexpected = semantic_diff(source_project, decoded, curve_ids=curve_ids, variable_ids=variable_ids, range_ids=range_ids,
                               free_paths=set(allowed.get("free") or []), appended=dict(allowed.get("appended") or {}),
                               reordered={k: list(v) for k, v in (allowed.get("reordered") or {}).items()})
    if unexpected:
        raise ExportError("OUTPUT_PUBLISH_FAILED", "The encoded project differs from the source outside the selected curves; nothing was written.", differences=unexpected)
    if report.get("timelines"):
        # what the diff let through for the timelines, read back from the encoded bytes: exactly the plan, and every cue
        # made by hand the very record it was
        import la_timelines
        wrong = la_timelines.verify(source_project, decoded, report["timelines"])
        if wrong:
            raise ExportError("OUTPUT_PUBLISH_FAILED", "The encoded project's timelines are not the planned ones; nothing was written.", differences=wrong)
    native_doc = _native_keys_document(package, updated, report)
    native_bytes = adapter._encode(native_doc)
    catalog_bytes = b""
    if catalog:
        listing = adapter.inspect_project(source_project, project_sha256=digest)
        listing["project_path"] = project_path.as_posix()
        catalog_bytes = adapter._encode(listing)

    stem = export_stem(project_path.stem)
    if os.name == "nt":
        # before the first folder is made (the adapter's setup_folder makes them): the longest name this job would stage
        where = project_path.resolve().parent / "Curve Imports"
        longest = max(str(where / "Backups" / f".{stem}__before_curves_{job_id}.la.{job_id}.tmp"),
                      str(where / "Reports" / f".{job_id}.export-provenance.json.{job_id}.tmp"), key=len)
        if len(longest) > MAX_WINDOWS_PATH:
            raise ExportError("OUTPUT_PUBLISH_FAILED", f"Windows cannot write a path this long ({len(longest)} characters, the limit is {MAX_WINDOWS_PATH}): {longest}. "
                                                       "Move the show folder nearer the drive's root or give the project a shorter name in LightAct (Save as), then export again. Nothing was written.")
    folder = adapter.setup_folder(project_path)
    paths = {
        "backup": folder / "Backups" / f"{stem}__before_curves_{job_id}.la",
        "package": folder / "Inbox" / f"{job_id}.curves.json",
        "targets": folder / "Targets" / f"{job_id}.targets.json",
        "native_keys": folder / "Reports" / f"{job_id}.native-keys.json",
        "output": project_path.with_name(f"{stem}__curves_{job_id}.la"),
        "provenance": folder / "Reports" / f"{job_id}.export-provenance.json",
        "report": folder / "Reports" / f"{job_id}.report.json",
        "journal": folder / "Reports" / f"{job_id}.journal.jsonl",
    }
    taken = [p for p in paths.values() if p.exists()]
    if taken:
        raise ExportError("RECOVERY_REQUIRED", f"Job {job_id} already has files on disk ({taken[0].name}). Recover it or export again as a new job; nothing was overwritten.")
    needed = (len(source) + len(encoded) + len(package_bytes) + len(native_bytes) + len(catalog_bytes)) * 2
    free = shutil.disk_usage(project_path.parent).free
    if free < needed:
        raise ExportError("RESOURCE_LIMIT", f"The export needs about {needed // (1024 * 1024)} MB free beside the project; {free // (1024 * 1024)} MB are available.")
    temp_folders = sorted({p.parent for p in paths.values()})

    # 4. journal
    try:
        journal = Journal(paths["journal"], job_id)
    except OSError as exc:
        raise ExportError("BACKUP_FAILED", f"Cannot write the job journal beside the project: {exc}") from exc
    published: dict[str, dict] = {}
    state = "failed"
    try:
        journal.write("frozen", source_path=project_path.as_posix(), source_sha256=digest, source_bytes=len(source),
                      package_sha256=adapter._sha(package_bytes), output_sha256=adapter._sha(encoded),
                      changed_components=report["changed_components"],
                      planned={k: v.as_posix() for k, v in paths.items()})

        def put(name: str, data: bytes, failure_code: str) -> None:
            if cancelled():
                raise ExportError("CANCELLED", "Cancelled before anything more was published.")
            final = paths[name]
            journal.write("staging", artifact=name, path=final.as_posix(), sha256=adapter._sha(data), bytes=len(data))
            try:
                fault(f"stage:{name}")
                tmp = stage_bytes(final, job_id, data)
                if adapter._sha(tmp.read_bytes()) != adapter._sha(data):
                    raise OSError("the staged file does not read back as written")
                fault(f"publish:{name}")
                method = publish_exclusive(tmp, final)
                if adapter._sha(final.read_bytes()) != adapter._sha(data):
                    raise OSError("the published file does not read back as written")
            except ExportError:
                raise
            except OSError as exc:
                raise ExportError(failure_code, f"Could not write {final.name}: {exc}. The original project is untouched.") from exc
            published[name] = {"path": final.as_posix(), "sha256": adapter._sha(data), "bytes": len(data), "method": method}
            journal.write("published", artifact=name, **published[name])

        # 5. publish - the backup first, verified, before any new project exists
        progress(0.5, "backing_up", "writing the verified backup")
        put("backup", source, "BACKUP_FAILED")
        progress(0.62, "writing_copy", "staging the package and the target catalog")
        put("package", package_bytes, "OUTPUT_PUBLISH_FAILED")
        if catalog_bytes:
            put("targets", catalog_bytes, "OUTPUT_PUBLISH_FAILED")
        put("native_keys", native_bytes, "OUTPUT_PUBLISH_FAILED")
        # the source must still be the bytes everything above was computed from
        if cancelled():
            raise ExportError("CANCELLED", "Cancelled before the project copy was published.")
        if adapter._sha(project_path.read_bytes()) != digest:
            raise ExportError("STALE_PROJECT", "LightAct saved the project while the export was running. The backup holds the version that was read; refresh the destination and export again.")
        progress(0.78, "writing_copy", "writing the new project beside the original")
        put("output", encoded, "OUTPUT_PUBLISH_FAILED")

        record = dict(provenance or {})
        record.update({"schema": "strukture.lightact-export-provenance.v1", "job_id": job_id,
                       "helper": {"adapter": sorted(adapter.WRITER_BUILDS), "python": sys.version.split()[0],
                                  "lightact_version": report.get("lightact_version"), "writer_evidence": report.get("writer_evidence")},
                       # the frontend's own record (song, evaluator, bindings, audits) keeps its keys; the helper adds these
                       "lightact_project": {"path": project_path.as_posix(), "sha256": digest, "bytes": len(source)},
                       "artifacts": published, "changes": report["changes"],
                       "milestones": {"packageStaged": True, "projectCopyCreated": True, "opened": False,
                                      "playbackChecked": False, "visualResultAccepted": False}})
        put("provenance", adapter._encode(record), "OUTPUT_PUBLISH_FAILED")

        # 6. the completion receipt, last
        progress(0.93, "writing_copy", "writing the completion receipt")
        report.update(schema=REPORT_SCHEMA, status="complete", job_id=job_id,
                      source_path=project_path.as_posix(), source_sha256=digest,
                      backup_path=paths["backup"].as_posix(), backup_sha256=digest,
                      output_path=paths["output"].as_posix(), output_sha256=published["output"]["sha256"],
                      package_path=paths["package"].as_posix(), package_sha256=published["package"]["sha256"],
                      native_keys_path=paths["native_keys"].as_posix(), provenance_path=paths["provenance"].as_posix(),
                      targets_path=paths["targets"].as_posix() if catalog_bytes else None,
                      journal_path=paths["journal"].as_posix(), report_path=paths["report"].as_posix(),
                      artifacts=published, runtime_verified=False, completed_at=_now())
        put("report", adapter._encode(report), "OUTPUT_PUBLISH_FAILED")
        journal.write("complete", report=paths["report"].as_posix())
        state = "complete"
        progress(1.0, "complete", "project copy created")
        return report
    except ExportError as exc:
        state = "cancelled" if exc.code == "CANCELLED" else "stale" if exc.code == "STALE_PROJECT" else "failed"
        exc.detail.setdefault("job_id", job_id)
        exc.detail.setdefault("published", published)
        exc.detail.setdefault("journal_path", paths["journal"].as_posix())
        try:
            journal.write(state, code=exc.code, message=exc.message, published=published)
        except OSError:
            pass
        raise
    finally:
        removed = []
        if state != "complete":
            for tmp in owned_temps(temp_folders, job_id):    # only files carrying this job's id
                try:
                    tmp.unlink()
                    removed.append(tmp.name)
                except OSError:
                    pass
            if removed:
                try:
                    journal.write("temps_removed", files=removed)
                except OSError:
                    pass
        journal.close()


def recover(project_path: Path, job_id: str) -> dict:
    """What an interrupted job left behind - and, when every required artifact is there and
    verifies against the journal, the missing completion receipt. Never overwrites, never
    re-runs the export, never starts another job."""
    if not JOB_ID.match(job_id):
        raise ExportError("INVALID_REQUEST", "That is not a job id.")
    project_path = project_path.resolve(strict=True)
    folder = project_path.parent / "Curve Imports"
    journal_path = folder / "Reports" / f"{job_id}.journal.jsonl"
    if not journal_path.is_file():
        raise ExportError("INVALID_REQUEST", f"No journal for job {job_id} beside {project_path.name}.")
    records = read_journal(journal_path)
    frozen = next((r for r in records if r.get("stage") == "frozen"), None)
    if frozen is None:
        return {"job_id": job_id, "state": "nothing_published", "artifacts": {}, "removed_temps": [], "journal_path": journal_path.as_posix()}
    planned = {k: Path(v) for k, v in (frozen.get("planned") or {}).items()}
    expected = {r["artifact"]: r for r in records if r.get("stage") == "published"}
    artifacts = {}
    for name, record in expected.items():
        path = Path(record["path"])
        ok = path.is_file() and adapter._sha(path.read_bytes()) == record["sha256"]
        artifacts[name] = {"path": path.as_posix(), "sha256": record["sha256"], "verified": ok}
    removed = []
    for tmp in owned_temps(sorted({p.parent for p in planned.values()}), job_id):
        try:
            tmp.unlink()
            removed.append(tmp.name)
        except OSError:
            pass
    report_path = planned.get("report")
    if report_path and report_path.is_file():
        state = "complete"
    elif all(artifacts.get(n, {}).get("verified") for n in ("backup", "package", "native_keys", "output", "provenance")):
        # everything required was published and verifies: only the receipt is missing
        receipt = {"schema": REPORT_SCHEMA, "status": "complete", "job_id": job_id, "recovered": True,
                   "source_path": frozen.get("source_path"), "source_sha256": frozen.get("source_sha256"),
                   "backup_path": artifacts["backup"]["path"], "backup_sha256": artifacts["backup"]["sha256"],
                   "output_path": artifacts["output"]["path"], "output_sha256": artifacts["output"]["sha256"],
                   "package_path": artifacts["package"]["path"], "package_sha256": artifacts["package"]["sha256"],
                   "native_keys_path": artifacts["native_keys"]["path"], "provenance_path": artifacts["provenance"]["path"],
                   "journal_path": journal_path.as_posix(), "report_path": report_path.as_posix() if report_path else None,
                   "changed_components": frozen.get("changed_components"), "runtime_verified": False, "completed_at": _now(),
                   "notes": ["The completion receipt was written by recovery; every artifact was verified against the journal first."]}
        if report_path:
            publish_exclusive(stage_bytes(report_path, job_id, adapter._encode(receipt)), report_path)
        state = "complete"
    elif artifacts.get("output", {}).get("verified"):
        state = "output_without_receipt"
    elif artifacts.get("backup", {}).get("verified"):
        state = "backup_only"
    else:
        state = "nothing_published"
    with journal_path.open("a", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps({"at": _now(), "job_id": job_id, "stage": "recovered", "state": state, "removed_temps": removed}) + "\n")
        handle.flush()
        os.fsync(handle.fileno())
    return {"job_id": job_id, "state": state, "artifacts": artifacts, "removed_temps": removed,
            "journal_path": journal_path.as_posix(), "report_path": report_path.as_posix() if report_path and report_path.is_file() else None}
