#!/usr/bin/env python3
"""Lightweight StruKture .struk contract checks.

This intentionally avoids third-party JSON Schema dependencies so it can run in
the repo's current environment. It verifies the project schema declares the v1
public fields and that examples keep cue/mapping/output references coherent.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent
SCHEMA = ROOT / "project.schema.json"
EXAMPLES = sorted((ROOT / "examples").glob("project*.json"))

REQUIRED_TOP_LEVEL = {
    "version",
    "name",
    "durationSeconds",
    "tracks",
    "clips",
    "markers",
    "cues",
    "music",
    "notes",
    "curve",
    "mappings",
    "osc",
    "syncSources",
    "assets",
}

SYNC_PRIORITY = ["ltc", "mtc", "artnet", "prodjlink", "stagelinq"]


def load_json(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def check_schema() -> list[str]:
    schema = load_json(SCHEMA)
    errors: list[str] = []

    required = set(schema.get("required", []))
    missing = sorted(REQUIRED_TOP_LEVEL - required)
    if missing:
        errors.append(f"schema missing required top-level fields: {missing}")

    defs = schema.get("$defs", {})
    for name in ["cue", "mapping", "setlistItem", "osc", "syncSources", "assets", "assetRef"]:
        if name not in defs:
            errors.append(f"schema missing $defs/{name}")

    if "setlist" not in schema.get("properties", {}):
        errors.append("schema missing optional setlist property")

    assets_properties = defs.get("assets", {}).get("properties", {})
    for name in ["midi", "transcripts", "lyrics"]:
        if name not in assets_properties:
            errors.append(f"schema missing assets.{name}")
    asset_properties = defs.get("assetRef", {}).get("properties", {})
    for name in ["sha256", "sourceGroupId", "rightsStatus", "reviewStatus", "correctionApplied"]:
        if name not in asset_properties:
            errors.append(f"schema missing assetRef.{name}")

    return errors


def check_project(path: Path, project: dict) -> list[str]:
    errors: list[str] = []
    prefix = path.name

    missing = sorted(REQUIRED_TOP_LEVEL - set(project))
    if missing:
        errors.append(f"{prefix}: missing top-level fields {missing}")

    cue_ids = {cue.get("id") for cue in project.get("cues", [])}
    mapping_ids = {mapping.get("id") for mapping in project.get("mappings", [])}
    osc_dest_ids = {dest.get("id") for dest in project.get("osc", {}).get("destinations", [])}
    curve_ids = {curve.get("id") for curve in project.get("curvePresets", []) if curve.get("id")}
    if project.get("curve", {}).get("id"):
        curve_ids.add(project["curve"]["id"])

    for cue in project.get("cues", []):
        for mapping_id in cue.get("mappingIds", []):
            if mapping_id not in mapping_ids:
                errors.append(f"{prefix}: cue {cue.get('id')} references missing mapping {mapping_id}")
        curve_id = cue.get("curveId")
        if curve_id and curve_id not in curve_ids:
            errors.append(f"{prefix}: cue {cue.get('id')} references missing curve {curve_id}")

    for mapping in project.get("mappings", []):
        cue_id = mapping.get("cueId")
        if cue_id and cue_id not in cue_ids:
            errors.append(f"{prefix}: mapping {mapping.get('id')} references missing cue {cue_id}")
        dest_id = mapping.get("destId")
        if dest_id and dest_id not in osc_dest_ids:
            errors.append(f"{prefix}: mapping {mapping.get('id')} references missing OSC destination {dest_id}")

    osc = project.get("osc", {})
    default_dest_id = osc.get("defaultDestId")
    if default_dest_id and default_dest_id not in osc_dest_ids:
        errors.append(f"{prefix}: default OSC destination {default_dest_id} is missing")

    sync = project.get("syncSources", {})
    if sync.get("priority") != SYNC_PRIORITY:
        errors.append(f"{prefix}: sync priority must be {SYNC_PRIORITY}")
    sources = sync.get("sources", {})
    for key in SYNC_PRIORITY:
        if key not in sources:
            errors.append(f"{prefix}: missing sync source {key}")

    preview = project.get("assets", {}).get("realtimeStemPreview", {})
    if preview.get("beta") is not True:
        errors.append(f"{prefix}: realtime stem preview must remain beta=true")

    errors.extend(check_cue_lifecycle_contract(prefix, project))
    errors.extend(check_setlist_offset_contract(prefix, project))

    return errors


def check_cue_lifecycle_contract(prefix: str, project: dict) -> list[str]:
    """Exercise cue duplicate/delete reference rules on a copy of an example."""
    cues = project.get("cues", [])
    if not cues:
        return []

    errors: list[str] = []
    original = cues[0]
    duplicate = copy.deepcopy(project)
    cue_copy = copy.deepcopy(original)
    cue_copy["id"] = f"{original.get('id')}_copy"
    cue_copy["name"] = f"{original.get('name', 'Cue')} Copy"
    cue_copy["timeSec"] = float(original.get("timeSec", 0)) + 1
    cue_copy["markerId"] = None
    cue_copy["mappingIds"] = []

    source_mapping = next(
        (m for m in duplicate.get("mappings", []) if m.get("id") in original.get("mappingIds", [])),
        None,
    )
    if source_mapping:
        mapping_copy = copy.deepcopy(source_mapping)
        mapping_copy["id"] = f"{source_mapping.get('id')}_copy"
        mapping_copy["source"] = cue_copy["id"]
        mapping_copy["sourceType"] = "cue"
        mapping_copy["cueId"] = cue_copy["id"]
        cue_copy["mappingIds"] = [mapping_copy["id"]]
        duplicate.setdefault("mappings", []).append(mapping_copy)

    duplicate.setdefault("cues", []).append(cue_copy)
    errors.extend(check_project_references(f"{prefix}:duplicate", duplicate))

    deleted = copy.deepcopy(project)
    deleted_cue_id = original.get("id")
    linked_mapping_ids = set(original.get("mappingIds", []))
    auto_mapping_id = f"{deleted_cue_id}_auto_delete_contract"
    shared_mapping_id = f"{deleted_cue_id}_shared_unlink_contract"
    deleted.setdefault("mappings", []).extend(
        [
            {
                "id": auto_mapping_id,
                "enabled": True,
                "source": deleted_cue_id,
                "sourceType": "cue",
                "cueId": "",
                "path": "/strukture/contract/auto",
                "min": 0,
                "max": 1,
                "mode": "trigger",
                "autoCreatedForCue": True,
            },
            {
                "id": shared_mapping_id,
                "enabled": True,
                "source": deleted_cue_id,
                "sourceType": "cue",
                "cueId": deleted_cue_id,
                "path": "/strukture/contract/shared",
                "min": 0,
                "max": 1,
                "mode": "trigger",
                "autoCreatedForCue": False,
            },
        ]
    )
    deleted["cues"] = [cue for cue in deleted.get("cues", []) if cue.get("id") != deleted_cue_id]
    next_mappings = []
    for mapping in deleted.get("mappings", []):
        linked = (
            mapping.get("id") in linked_mapping_ids
            or mapping.get("cueId") == deleted_cue_id
            or (mapping.get("sourceType") == "cue" and mapping.get("source") == deleted_cue_id)
        )
        if linked:
            if mapping.get("autoCreatedForCue") is True:
                continue
            mapping["cueId"] = ""
            if mapping.get("sourceType") == "cue":
                mapping["sourceType"] = ""
            if mapping.get("source") == deleted_cue_id:
                mapping["source"] = "curve"
        next_mappings.append(mapping)
    deleted["mappings"] = next_mappings
    deleted_mapping_ids = {mapping.get("id") for mapping in deleted.get("mappings", [])}
    if auto_mapping_id in deleted_mapping_ids:
        errors.append(f"{prefix}:delete: auto-created cue mapping was not removed")
    shared_mapping = next(
        (mapping for mapping in deleted.get("mappings", []) if mapping.get("id") == shared_mapping_id),
        None,
    )
    if not shared_mapping:
        errors.append(f"{prefix}:delete: shared cue mapping was removed instead of unlinked")
    elif shared_mapping.get("cueId") or shared_mapping.get("sourceType") == "cue":
        errors.append(f"{prefix}:delete: shared cue mapping still links to deleted cue")
    errors.extend(check_project_references(f"{prefix}:delete", deleted))
    return errors


def check_project_references(prefix: str, project: dict) -> list[str]:
    errors: list[str] = []
    cue_ids = {cue.get("id") for cue in project.get("cues", [])}
    mapping_ids = {mapping.get("id") for mapping in project.get("mappings", [])}

    for cue in project.get("cues", []):
        for mapping_id in cue.get("mappingIds", []):
            if mapping_id not in mapping_ids:
                errors.append(f"{prefix}: cue {cue.get('id')} references missing mapping {mapping_id}")

    for mapping in project.get("mappings", []):
        cue_id = mapping.get("cueId")
        if cue_id and cue_id not in cue_ids:
            errors.append(f"{prefix}: mapping {mapping.get('id')} references missing cue {cue_id}")
        if mapping.get("sourceType") == "cue" and mapping.get("source") not in cue_ids:
            errors.append(f"{prefix}: cue mapping {mapping.get('id')} has stale source {mapping.get('source')}")

    return errors


def check_setlist_offset_contract(prefix: str, project: dict) -> list[str]:
    """Verify performance setlist offsets survive JSON save/reopen shape."""
    setlist = project.get("setlist", [])
    if not setlist:
        return []

    errors: list[str] = []
    seen_ids: set[str] = set()
    for item in setlist:
        item_id = item.get("id")
        if not item_id:
            errors.append(f"{prefix}: setlist item missing id")
        elif item_id in seen_ids:
            errors.append(f"{prefix}: duplicate setlist item id {item_id}")
        seen_ids.add(item_id)
        if not isinstance(item.get("startSec"), (int, float)) or item.get("startSec") < 0:
            errors.append(f"{prefix}: setlist item {item_id} has invalid startSec")
        if "tcOffsetSec" in item and (
            not isinstance(item.get("tcOffsetSec"), (int, float)) or item.get("tcOffsetSec") < 0
        ):
            errors.append(f"{prefix}: setlist item {item_id} has invalid tcOffsetSec")
        if not isinstance(item.get("durationSec"), (int, float)) or item.get("durationSec") < 0:
            errors.append(f"{prefix}: setlist item {item_id} has invalid durationSec")

    edited = copy.deepcopy(project)
    first = edited["setlist"][0]
    original_id = first.get("id")
    first["startSec"] = float(first.get("startSec", 0)) + 1.25
    first["tcOffsetSec"] = float(first.get("tcOffsetSec", 0)) + 3600.0
    first["audioName"] = first.get("audioName") or first.get("title") or "contract_track.wav"
    first["audioSourcePath"] = first.get("audioSourcePath") or "/contract/audio/contract_track.wav"
    first["audioObjectUrl"] = first.get("audioObjectUrl") or "blob:contract-track"
    first["audioSampleRate"] = first.get("audioSampleRate") or 48000
    reopened = json.loads(json.dumps(edited))
    reopened_first = next(
        (item for item in reopened.get("setlist", []) if item.get("id") == original_id),
        None,
    )
    if not reopened_first:
        errors.append(f"{prefix}: setlist item {original_id} was not preserved after reopen")
    else:
        for key in ["startSec", "tcOffsetSec"]:
            if reopened_first.get(key) != first.get(key):
                errors.append(
                    f"{prefix}: setlist time field {key} changed after reopen "
                    f"({first.get(key)!r} -> {reopened_first.get(key)!r})"
                )
        for key in ["audioName", "audioSourcePath", "audioObjectUrl", "audioSampleRate"]:
            if reopened_first.get(key) != first.get(key):
                errors.append(
                    f"{prefix}: setlist audio field {key} changed after reopen "
                    f"({first.get(key)!r} -> {reopened_first.get(key)!r})"
                )

    return errors


def main() -> int:
    errors = check_schema()
    for example in EXAMPLES:
        errors.extend(check_project(example, load_json(example)))

    if errors:
        print("StruKture project contract checks failed:")
        for error in errors:
            print(f"- {error}")
        return 1

    print(f"StruKture project contract checks passed ({len(EXAMPLES)} examples).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
