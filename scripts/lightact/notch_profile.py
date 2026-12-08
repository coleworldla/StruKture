"""Static inspection of a Notch block (.dfxdll): what it exposes, by exact identity.

A block is a DLL with a ZIP appended; one member, `Demolition.script`, is the
project XML. This module opens the file as a ZIP, reads that one member under
hard limits and walks it. The DLL is never loaded, no script, shader or embedded
code is run, nothing is extracted to disk, and the XML parser resolves nothing
(a document with a DOCTYPE or entity declaration is refused outright).

Identity of an exposed parameter: whole-file SHA-256 + composition (Layer) GUID +
the exact `uniqueId` string + the channel index. Names, ranges and XML order are
display aids. `PRP.value` is the value stored in the project - a candidate
initial value, not a guaranteed runtime default. A four-channel numeric property
is four channels: nothing here says RGBA.

This is a supported-format reader, not a promise that every block has this
format: anything else ends in "cannot inspect this block format".
"""
from __future__ import annotations

import hashlib
import re
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree

from la_bindings import sha256_file

PROFILE_SCHEMA = "strukture.notch-profile.v1"
PARSER_VERSION = "strukture-notch-static-1"
INSPECTION_METHOD = "static-zip-xml"
XML_MEMBER = "Demolition.script"

# Engineering limits of this reader (not facts about the Notch format); all overridable per call.
DEFAULT_LIMITS = {
    "max_file_bytes": 8 * 1024 ** 3,
    "max_zip_entries": 10_000,
    "max_xml_bytes": 64 * 1024 ** 2,
    "max_inflation_ratio": 200,
    "max_depth": 128,
    "max_nodes": 500_000,
}
FLOAT_LIMIT_SENTINEL = 3.0e38
_NUMBER = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


class BlockFormatError(ValueError):
    """The file is not a block this reader understands (or breaks a safety limit)."""


def _limits(overrides: dict | None) -> dict:
    limits = dict(DEFAULT_LIMITS)
    for key, value in (overrides or {}).items():
        if key in limits and type(value) is int and value > 0:
            limits[key] = value
    return limits


def read_block_xml(path: Path, limits: dict | None = None) -> tuple[bytes, dict]:
    """Return the one metadata member's bytes plus facts about the archive."""
    lim = _limits(limits)
    try:
        archive = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as exc:
        raise BlockFormatError(f"Cannot inspect this block format: no readable archive in {path.name} ({exc})") from exc
    with archive:
        infos = archive.infolist()
        if len(infos) > lim["max_zip_entries"]:
            raise BlockFormatError(f"Cannot inspect this block: {len(infos)} archive entries exceed the limit of {lim['max_zip_entries']}")
        members = [i for i in infos if i.filename.replace("\\", "/").split("/")[-1].lower() == XML_MEMBER.lower()]
        if not members:
            raise BlockFormatError(f"Cannot inspect this block format: it has no {XML_MEMBER} member")
        if len(members) > 1:
            raise BlockFormatError(f"Cannot inspect this block: {len(members)} members are named {XML_MEMBER}; which one Notch reads is ambiguous")
        info = members[0]
        if info.flag_bits & 0x1:
            raise BlockFormatError("Cannot inspect this block: its metadata is encrypted")
        if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise BlockFormatError(f"Cannot inspect this block: unsupported compression method {info.compress_type}")
        if info.file_size > lim["max_xml_bytes"]:
            raise BlockFormatError(f"Cannot inspect this block: its metadata is {info.file_size} bytes, over the {lim['max_xml_bytes']} byte limit")
        if info.compress_size > 0 and info.file_size / info.compress_size > lim["max_inflation_ratio"]:
            raise BlockFormatError("Cannot inspect this block: its metadata inflates more than the allowed ratio")
        with archive.open(info) as handle:
            data = handle.read(lim["max_xml_bytes"] + 1)          # the header's size is a claim; the read is the limit
        if len(data) > lim["max_xml_bytes"]:
            raise BlockFormatError("Cannot inspect this block: its metadata is larger than its header says and over the limit")
    return data, {"member": info.filename, "entries": len(infos), "uncompressed": len(data), "compressed": info.compress_size}


def parse_xml(data: bytes, limits: dict | None = None) -> ElementTree.Element:
    """Parse with no entity or DTD support and bounded depth / node count."""
    lim = _limits(limits)
    head = data[:4096].lower()
    if b"<!doctype" in head or b"<!entity" in data.lower():
        raise BlockFormatError("Cannot inspect this block: its metadata declares a DTD or entities, which this reader refuses")
    parser = ElementTree.XMLPullParser(events=("start", "end"))
    depth = nodes = 0
    root = None
    try:
        for offset in range(0, len(data), 1 << 20):
            parser.feed(data[offset:offset + (1 << 20)])
            for event, element in parser.read_events():
                if event == "start":
                    depth += 1
                    nodes += 1
                    if root is None:
                        root = element
                    if depth > lim["max_depth"]:
                        raise BlockFormatError(f"Cannot inspect this block: its metadata nests deeper than {lim['max_depth']}")
                    if nodes > lim["max_nodes"]:
                        raise BlockFormatError(f"Cannot inspect this block: its metadata has more than {lim['max_nodes']} elements")
                else:
                    depth -= 1
        parser.close()
    except ElementTree.ParseError as exc:
        raise BlockFormatError(f"Cannot inspect this block: its metadata is not well-formed XML ({exc})") from exc
    if root is None:
        raise BlockFormatError("Cannot inspect this block: its metadata is empty")
    return root


def _float(text: str | None) -> float | None:
    try:
        value = float(text) if text is not None else None
    except ValueError:
        return None
    return value if value is not None and value == value and abs(value) != float("inf") else None


def _numbers(text: str | None, channels: int) -> list[float] | None:
    if text is None:
        return None
    found = [float(m) for m in _NUMBER.findall(text)]
    return found if len(found) == channels and channels > 0 else None


def _parameter(exposed, prp, grp, effect) -> dict:
    ex = dict(exposed.attrib)
    pr = dict(prp.attrib) if prp is not None else {}
    try:
        channels = int(pr.get("numChannels", "0"))
    except ValueError:
        channels = 0
    raw_type = pr.get("propertyType", "")
    raw_min, raw_max = ex.get("minVal", ""), ex.get("maxVal", "")
    lo, hi = _float(raw_min), _float(raw_max)
    sentinel = lo is None or hi is None or abs(lo) >= FLOAT_LIMIT_SENTINEL or abs(hi) >= FLOAT_LIMIT_SENTINEL
    numeric = raw_type == "1" and 1 <= channels <= 4
    reason = None
    if prp is None:
        kind, semantic, reason = "unknown", "unknown", "This export has no property record; nothing says what it carries."
    elif numeric and not sentinel and hi > lo:
        kind, semantic = ("number", "float") if channels == 1 else ("numbers", "vector")
    elif numeric:
        kind, semantic = ("number" if channels == 1 else "numbers"), ("float" if channels == 1 else "vector")
        reason = "Its exposed range is not a usable minimum and maximum, so a 0-1 lane cannot be mapped onto it."
    elif sentinel and raw_type != "1":
        kind, semantic = "resource", "video" if raw_type == "2" else "resource"
        reason = "This export carries a resource (its stored value is a resource id and its range is the float-limit sentinel), not a number: it cannot become a curve."
    else:
        kind, semantic, reason = "unknown", "unknown", f"Property type {raw_type!r} with {channels} channel(s) is not a numeric type this reader knows."
    stored = pr.get("value", "")
    return {
        "xmlUniqueId": ex.get("uniqueId", ""),
        "name": ex.get("name", ""),
        "group": ex.get("groupName", ""),
        "sortKey": ex.get("sortKey", ""),
        "activeExport": ex.get("isExported") == "1",
        "propertyName": pr.get("name", ""),
        "propertyGroup": grp.get("name", "") if grp is not None else "",
        "ownerGuid": effect.get("guid", "") if effect is not None else "",
        "ownerName": effect.get("name", "") if effect is not None else "",
        "rawPropertyType": raw_type,
        "channels": channels,
        "valueKind": kind,
        "semanticType": semantic,
        # no label is inferred: four channels do not say X Y Z W, and certainly not R G B A
        "componentMappings": [{"index": i, "label": ""} for i in range(max(0, min(channels, 4)))],
        "range": {"min": None if sentinel else lo, "max": None if sentinel else hi, "rawMin": raw_min, "rawMax": raw_max},
        "storedValue": {"raw": stored, "parsed": _numbers(stored, channels) if numeric else None},
        "raw": {"exposed": ex, "property": pr},
        "provenance": f"{XML_MEMBER}: Layer/Effect[{effect.get('guid', '') if effect is not None else '?'}]/GRP[{grp.get('name', '') if grp is not None else '?'}]/PRP[{pr.get('name', '?')}]",
        "unsupportedReason": reason,
    }


def build_profile(path: Path, limits: dict | None = None) -> dict:
    path = path.resolve(strict=True)
    lim = _limits(limits)
    sha, size = sha256_file(path, max_bytes=lim["max_file_bytes"])
    data, archive = read_block_xml(path, lim)
    root = parse_xml(data, lim)
    if path.stat().st_size != size:
        raise BlockFormatError("The block changed while it was being inspected; inspect it again")
    if root.tag != "Demolition":
        raise BlockFormatError(f"Cannot inspect this block format: the metadata root is <{root.tag}>, not <Demolition>")
    parents = {child: parent for parent in root.iter() for child in parent}

    def ancestor(element, tag):
        node = parents.get(element)
        while node is not None and node.tag != tag:
            node = parents.get(node)
        return node

    warnings: list[str] = []
    compositions = []
    layers = [layer for scene in root.findall("Scene") for layer in scene.findall("Layer")]
    seen_guids: set[str] = set()
    for index, layer in enumerate(layers):
        guid = layer.get("guid", "")
        if not guid or guid in seen_guids:
            warnings.append(f"composition {index} ({layer.get('name', '')!r}) has {'no' if not guid else 'a repeated'} GUID and cannot be bound")
        seen_guids.add(guid)
        parameters, ids = [], set()
        for exposed in layer.iter("ExposedParameterSettings"):
            if ancestor(exposed, "Layer") is not layer:
                continue
            parameter = _parameter(exposed, ancestor(exposed, "PRP"), ancestor(exposed, "GRP"), ancestor(exposed, "Effect"))
            if not parameter["xmlUniqueId"]:
                warnings.append(f"{layer.get('name', '')}: an exposed parameter named {parameter['name']!r} has no uniqueId and is left out")
                continue
            if parameter["xmlUniqueId"] in ids:
                warnings.append(f"{layer.get('name', '')}: uniqueId {parameter['xmlUniqueId']!r} appears twice; it cannot identify one control and is marked unsupported")
                for other in parameters:
                    if other["xmlUniqueId"] == parameter["xmlUniqueId"]:
                        other["unsupportedReason"] = "This uniqueId appears more than once in the composition, so it does not identify one control."
                parameter["unsupportedReason"] = "This uniqueId appears more than once in the composition, so it does not identify one control."
            ids.add(parameter["xmlUniqueId"])
            parameters.append(parameter)
        segments = [{"start": _float(t.get("start")), "end": _float(t.get("end")), "raw": dict(t.attrib)} for t in layer.findall("Time")]
        compositions.append({"guid": guid, "name": layer.get("name", ""), "xmlIndex": index,
                             "authoredSegments": segments, "parameters": parameters})
    if not compositions:
        raise BlockFormatError("Cannot inspect this block format: its metadata has no Scene/Layer compositions")
    select = root.find("Settings/SelectLayersSeparately")
    return {
        "schema": PROFILE_SCHEMA,
        "source": {"fileName": path.name, "path": path.as_posix(), "byteSize": size, "sha256": sha,
                   "inspectionMethod": INSPECTION_METHOD, "parserVersion": PARSER_VERSION,
                   "notchBuild": root.get("build", ""), "projectGuid": root.get("guid", ""),
                   "timeBase": root.get("timeBase", ""), "xmlMember": archive["member"],
                   "xmlSha256": hashlib.sha256(data).hexdigest(),
                   "isCompiledProject": root.get("isCompiledProject", ""),
                   "selectLayersSeparately": select.get("value", "") if select is not None else ""},
        "compositions": compositions,
        "inspectedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "warnings": warnings,
    }


_INDEX_CACHE: dict[tuple[str, str], dict] = {}


def block_index(path: Path, sha256: str) -> dict:
    """Composition lookup for the binding inspector, memoised by content hash + parser version."""
    key = (sha256, PARSER_VERSION)
    if key not in _INDEX_CACHE:
        profile = build_profile(path)
        if profile["source"]["sha256"] != sha256:
            raise BlockFormatError("The block changed between hashing and inspection")
        _INDEX_CACHE[key] = {"compositions": [
            {"guid": c["guid"], "name": c["name"], "xmlIndex": c["xmlIndex"],
             "exported_ids": {p["xmlUniqueId"] for p in c["parameters"] if p["activeExport"]},
             # the range the block's author gave a one-channel number, and the value stored in the block: LightAct
             # ignores the range of a whole number (it makes the control rangeless), so the inspector passes it on
             "ranges": {p["xmlUniqueId"]: {"min": p["range"]["min"], "max": p["range"]["max"],
                                           "stored": (p.get("storedValue") or {}).get("parsed", [None])[0]}
                        for p in c["parameters"]
                        if p.get("channels") == 1 and p.get("valueKind") == "number" and isinstance(p.get("range"), dict)
                        and isinstance(p["range"].get("min"), (int, float)) and isinstance(p["range"].get("max"), (int, float))}}
            for c in profile["compositions"]]}
    return _INDEX_CACHE[key]
