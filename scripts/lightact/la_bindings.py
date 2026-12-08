"""Graph evidence: which layer variable is wired straight into which Play Notch input.

The catalog says which variables the native writer can take. It says nothing
about where a variable's value goes. This module reads the layer's node graph
of a saved LightAct 4.16 project and reports, per variable, whether it reaches
an exposed parameter input of a Play Notch Block node *directly* - one Reference
getter, one connection, no math in between - and which block file, composition
and exact exposed-parameter id that input stands for.

Measured shapes (LightAct 4.16.0, a saved .la is one JSON object):
  layer.Setup.Nodes[]        LAType 2; integer `Type` is the kind (8 Reference, 61 Play Notch Block)
  node.Inputs[] / Outputs[]  pins, LAType 26, identity = 16-letter `ID`; optional single InLife / OutLife pins
  Reference node             Data.Parent = the variable's LAId; Data.Output true = getter
  layer.Setup.Connections[]  {Node0, Node1} are pin IDs; direction is NOT fixed - normalise by pin.IsOutput
  Play Notch input           `Attribute` = the exposed parameter's whole id string; Type 22 = a group header
                             pin that repeats its first child's Attribute and must be skipped
  asset                      Asset pin <- getter <- variable.Data.SrcData.Parent -> RAssets[] (LAType 12, Type 32)
  composition                Layer pin <- getter <- variable.Data.SrcData.Value (index) + Labels[index] ('name')
  LayerConnections[]         top level; an enabled entry with this dstVariable overrides the variable

A layer needs no Notch node to be a destination. For ANY layer variable the report lists
its `consumers` - every node input one of its getters is wired to, with the node's kind and the
input's name ("Opacity" of "Render Texture") - so an ordinary control such as a video layer's
Render > Opacity is exported on the evidence of what it drives. That is a graph fact, not a
certificate of what the picture will do: only a Notch input is checked against a block.

Nothing here is written anywhere, no block is loaded or executed, and names are
never used as identity: a name match is reported as a hint at most.
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Any

BINDINGS_SCHEMA = "strukture.lightact-bindings.v1"

NODE_REFERENCE = 8
NODE_PLAY_NOTCH = 61
PIN_GROUP_HEADER = 22
PIN_ASSET = 19
ASSET_LATYPE = 12
ASSET_TYPE_NOTCH = 32
HASH_CHUNK = 4 * 1024 * 1024


_HASHED: dict[tuple[str, int, int], tuple[str, int]] = {}


def sha256_file(path: Path, *, max_bytes: int | None = None) -> tuple[str, int]:
    """Stream a file's SHA-256; refuse a file that changes size while it is read. Within one process a file
    that has not changed (same path, size and mtime) is hashed once — layers often share one large block."""
    before = path.stat()
    cached = _HASHED.get((str(path), before.st_size, before.st_mtime_ns))
    if cached and (max_bytes is None or before.st_size <= max_bytes):
        return cached
    if max_bytes is not None and before.st_size > max_bytes:
        raise ValueError(f"{path.name} is larger than the {max_bytes} byte limit")
    digest = hashlib.sha256()
    total = 0
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(HASH_CHUNK)
            if not chunk:
                break
            digest.update(chunk)
            total += len(chunk)
    after = path.stat()
    if after.st_size != before.st_size or after.st_mtime_ns != before.st_mtime_ns or total != before.st_size:
        raise ValueError(f"{path.name} changed while it was being read")
    _HASHED[(str(path), before.st_size, before.st_mtime_ns)] = (digest.hexdigest(), total)
    return digest.hexdigest(), total


def find_layer(project: dict, layer_id: int) -> tuple[dict, dict, dict]:
    hits = []
    for group in project.get("Groups", []) or []:
        for timeline in group.get("Timelines", []) or []:
            for layer in timeline.get("Layers", []) or []:
                if layer.get("LAId") == layer_id:
                    hits.append((group, timeline, layer))
    if len(hits) != 1:
        raise ValueError(f"Layer {layer_id} is missing or ambiguous")
    return hits[0]


def _pins(node: dict):
    for key in ("Inputs", "Outputs"):
        for pin in node.get(key) or []:
            if isinstance(pin, dict):
                yield pin
    for key in ("InLife", "OutLife"):
        pin = node.get(key)
        if isinstance(pin, dict):
            yield pin


class LayerGraph:
    """Pin / node / connection index of one layer's Setup."""

    def __init__(self, layer: dict):
        setup = layer.get("Setup") or {}
        self.nodes: list[dict] = [n for n in setup.get("Nodes") or [] if isinstance(n, dict)]
        self.warnings: list[str] = []
        self.pin: dict[str, tuple[dict, dict]] = {}
        for node in self.nodes:
            for pin in _pins(node):
                pid = pin.get("ID")
                if not isinstance(pid, str) or not pid:
                    continue
                if pid in self.pin:
                    raise ValueError(f"Pin id {pid} is used twice in layer {layer.get('LAId')}; the graph cannot be read safely")
                self.pin[pid] = (node, pin)
        # incoming[input pin id] -> [output pin ids], outgoing[output pin id] -> [input pin ids]
        self.incoming: dict[str, list[str]] = {}
        self.outgoing: dict[str, list[str]] = {}
        for link in setup.get("Connections") or []:
            if not isinstance(link, dict):
                continue
            a, b = link.get("Node0"), link.get("Node1")
            if a not in self.pin or b not in self.pin:
                self.warnings.append(f"connection {link.get('LAId')} names a pin that is not in this layer")
                continue
            a_out, b_out = bool(self.pin[a][1].get("IsOutput")), bool(self.pin[b][1].get("IsOutput"))
            if a_out == b_out:
                self.warnings.append(f"connection {link.get('LAId')} joins two {'outputs' if a_out else 'inputs'}")
                continue
            src, dst = (a, b) if a_out else (b, a)
            self.incoming.setdefault(dst, []).append(src)
            self.outgoing.setdefault(src, []).append(dst)

    def getters_of(self, variable_id: int) -> list[dict]:
        return [n for n in self.nodes if n.get("Type") == NODE_REFERENCE
                and (n.get("Data") or {}).get("Parent") == variable_id and (n.get("Data") or {}).get("Output") is True]

    def setters_of(self, variable_id: int) -> list[dict]:
        return [n for n in self.nodes if n.get("Type") == NODE_REFERENCE
                and (n.get("Data") or {}).get("Parent") == variable_id and (n.get("Data") or {}).get("Output") is not True]

    def feeding_variable(self, input_pin_id: str) -> tuple[int | None, str]:
        """The variable read by the single getter wired to this input, else (None, why)."""
        sources = self.incoming.get(input_pin_id, [])
        if not sources:
            return None, "unconnected"
        if len(sources) > 1:
            return None, f"{len(sources)} links end at this input"
        node, _pin = self.pin[sources[0]]
        if node.get("Type") != NODE_REFERENCE or (node.get("Data") or {}).get("Output") is not True:
            return None, f"fed by a {node.get('_name') or node.get('Type')} node, not a variable"
        parent = (node.get("Data") or {}).get("Parent")
        if type(parent) is not int:
            return None, "the getter names no variable"
        return parent, f"getter {node.get('LAId')}"


def _layer_variables(layer: dict) -> dict[int, tuple[dict, dict]]:
    out = {}
    for vgroup in (layer.get("Setup") or {}).get("Variables") or []:
        for var in vgroup.get("Vars") or []:
            if type(var.get("LAId")) is int:
                out[var["LAId"]] = (vgroup, var)
    return out


def _strip_quotes(label: Any) -> str:
    text = str(label) if label is not None else ""
    return text[1:-1] if len(text) >= 2 and text[0] == "'" and text[-1] == "'" else text


def _resolve_asset(project: dict, project_dir: Path, graph: LayerGraph, variables: dict, node: dict) -> dict:
    info = {"asset_id": None, "block_path": "", "block_resolved_path": "", "block_exists": False, "evidence": ""}
    pin = next((p for p in node.get("Inputs") or [] if p.get("Type") == PIN_ASSET), None)
    if pin is None:
        info["evidence"] = "the node has no Asset input"
        return info
    variable_id, why = graph.feeding_variable(pin.get("ID", ""))
    asset_id = None
    if variable_id is not None and variable_id in variables:
        asset_id = ((variables[variable_id][1].get("Data") or {}).get("SrcData") or {}).get("Parent")
        info["evidence"] = f"Asset input <- {why} <- variable {variable_id}"
    else:
        asset_id = (pin.get("Data") or {}).get("Parent")          # an unconnected Asset pin: not observed, read defensively
        info["evidence"] = f"Asset input {why}"
    if type(asset_id) is not int:
        return info
    assets = [a for a in project.get("RAssets") or [] if isinstance(a, dict) and a.get("LAId") == asset_id]
    if len(assets) != 1 or assets[0].get("LAType") != ASSET_LATYPE or assets[0].get("Type") != ASSET_TYPE_NOTCH:
        info["evidence"] += f"; asset {asset_id} is not a single Notch block asset"
        return info
    asset = assets[0]
    info["asset_id"] = asset_id
    candidates: list[Path] = []
    versions = asset.get("Versions") or []
    index = asset.get("VIndex") if type(asset.get("VIndex")) is int else 0
    version = versions[index] if 0 <= index < len(versions) and isinstance(versions[index], dict) else {}
    # the block's file: the asset's own Path (4.16), else - LightAct 4.17.0 keeps only a file name - its version's
    # ProxyList Filename. Measured 2026-11-18 on all 42 assets of show A (a real show project, not in the repo) saved by 4.16.5 and 4.17.0:
    # 4.17 dropped `Path` from the asset and its versions and kept `Filename` on the proxy, and
    # Assets\<the asset folder's Repository>\<Filename> is exactly the path 4.16.5 had stored, every time.
    proxies = version.get("ProxyList") if isinstance(version.get("ProxyList"), list) else []
    filename = asset.get("Path") or next((str(p["Filename"]) for p in proxies if isinstance(p, dict) and p.get("Filename")), "")
    info["block_path"] = str(filename or "")
    if version.get("Path"):
        candidates.append(Path(str(version["Path"])))
    # relative to the project's own repository folder, so a moved show folder still resolves
    folder = next((f for f in project.get("RAssets") or [] if isinstance(f, dict) and f.get("LAId") == asset.get("Parent")), None)
    if folder is not None and folder.get("Repository") and filename:
        candidates.append(project_dir / "Assets" / str(folder["Repository"]) / str(filename))
    for candidate in candidates:
        if candidate.is_file():
            info["block_resolved_path"] = candidate.as_posix()
            info["block_exists"] = True
            break
    else:
        if candidates:
            info["block_resolved_path"] = candidates[0].as_posix()
    return info


def _resolve_composition(graph: LayerGraph, variables: dict, node: dict) -> dict:
    info = {"composition_index": None, "composition_name": None, "evidence": "", "animated": False}
    pin = next((p for p in node.get("Inputs") or [] if p.get("Description") == "Layer" and not p.get("Attribute")), None)
    data: dict = {}
    if pin is not None:
        variable_id, why = graph.feeding_variable(pin.get("ID", ""))
        if variable_id is not None and variable_id in variables:
            var = variables[variable_id][1]
            data = (var.get("Data") or {}).get("SrcData") or {}
            info["animated"] = var.get("InputSource") == 3
            info["evidence"] = f"Layer input <- {why} <- variable {variable_id}"
        else:
            data = pin.get("Data") or {}
            info["evidence"] = f"Layer input {why}"
    index, labels = data.get("Value"), data.get("Labels") or []
    if type(index) is int and 0 <= index < len(labels):
        info["composition_index"] = index
        info["composition_name"] = _strip_quotes(labels[index])
    stored = (node.get("Data") or {}).get("Layer")
    if stored is not None and info["composition_name"] is not None and _strip_quotes(stored) != info["composition_name"]:
        info["evidence"] += f"; the node's own Layer note says {stored!r}"
        info["composition_name"] = None                        # two views disagree: do not pick one
    return info


def inspect_bindings(project: dict, *, project_sha256: str, project_dir: Path, layer_id: int,
                     block_index=None, hash_blocks: bool = True) -> dict:
    """Report every Play Notch node of a layer, its inputs, and how each layer variable reaches them.

    `block_index(path, sha256)` may return {"compositions": [{guid, name, xmlIndex, exported_ids: set}]}
    for a block file; with it the composition GUID is resolved and each attribute id is checked
    against the block's active exports.
    """
    _group, _timeline, layer = find_layer(project, layer_id)
    graph = LayerGraph(layer)
    variables = _layer_variables(layer)
    warnings = list(graph.warnings)
    overridden = {c.get("dstVariable") for c in project.get("LayerConnections") or []
                  if isinstance(c, dict) and c.get("dstLayer") == layer_id and c.get("Enabled", True)}

    nodes_out = []
    reach: dict[int, list[dict]] = {}
    for node in graph.nodes:
        if node.get("Type") != NODE_PLAY_NOTCH:
            continue
        asset = _resolve_asset(project, project_dir, graph, variables, node)
        comp = _resolve_composition(graph, variables, node)
        block_sha, block_size, comp_guid, exported, ranges = None, None, None, None, {}
        if asset["block_exists"] and hash_blocks:
            try:
                block_sha, block_size = sha256_file(Path(asset["block_resolved_path"]))
            except (OSError, ValueError) as exc:
                warnings.append(f"block of node {node.get('LAId')}: {exc}")
        if comp["animated"]:
            warnings.append(f"node {node.get('LAId')}: its composition selector is curve-driven, so no single composition can be verified")
        if block_sha and block_index is not None and comp["composition_name"] is not None and not comp["animated"]:
            try:
                index = block_index(Path(asset["block_resolved_path"]), block_sha)
            except (OSError, ValueError) as exc:
                index = None
                warnings.append(f"block of node {node.get('LAId')}: {exc}")
            if index:
                named = [c for c in index["compositions"] if c["name"] == comp["composition_name"]]
                if len(named) == 1 and named[0]["xmlIndex"] == comp["composition_index"]:
                    comp_guid, exported, ranges = named[0]["guid"], named[0]["exported_ids"], named[0].get("ranges") or {}
                elif len(named) == 1:
                    warnings.append(f"node {node.get('LAId')}: composition {comp['composition_name']!r} is index {named[0]['xmlIndex']} in the block but {comp['composition_index']} in the project")
                else:
                    warnings.append(f"node {node.get('LAId')}: composition {comp['composition_name']!r} is {'missing from' if not named else 'not unique in'} the block")
        inputs = []
        for pin in node.get("Inputs") or []:
            attribute = pin.get("Attribute")
            if not isinstance(attribute, str) or not attribute or pin.get("Type") == PIN_GROUP_HEADER:
                continue
            variable_id, why = graph.feeding_variable(pin.get("ID", ""))
            source = "variable" if variable_id is not None else ("unconnected" if why == "unconnected" else "other")
            in_block = None if exported is None else attribute in exported
            # what the BLOCK says this parameter's range is (None when the block or the composition was not read)
            block_range = ranges.get(attribute) if in_block else None
            inputs.append({"attribute_id": attribute, "name": str(pin.get("Description") or ""), "pin_id": pin.get("ID"),
                           "pin_type": pin.get("Type"), "source": source, "variable_id": variable_id, "evidence": why,
                           "active_export_in_block": in_block, "block_range": block_range})
            if variable_id is not None:
                reach.setdefault(variable_id, []).append({"node_id": node.get("LAId"), "attribute_id": attribute,
                                                          "input_name": str(pin.get("Description") or ""),
                                                          "pin_id": pin.get("ID"), "active_export_in_block": in_block})
        nodes_out.append({"node_id": node.get("LAId"), "name": str(node.get("Name") or node.get("_name") or ""),
                          "asset_id": asset["asset_id"], "block_path": asset["block_path"],
                          "block_resolved_path": asset["block_resolved_path"], "block_exists": asset["block_exists"],
                          "block_sha256": block_sha, "block_size": block_size,
                          "composition_index": comp["composition_index"], "composition_guid": comp_guid,
                          "composition_name": comp["composition_name"],
                          "evidence": "; ".join(x for x in (asset["evidence"], comp["evidence"]) if x), "inputs": inputs})

    variables_out = []
    for variable_id, (vgroup, var) in variables.items():
        getters = graph.getters_of(variable_id)
        setters = graph.setters_of(variable_id)
        targets = reach.get(variable_id, [])
        notes = []
        # every node input a getter of this variable is wired to: what the variable drives, as the graph states it
        consumers = []
        for getter in getters:
            for out in getter.get("Outputs") or []:
                for dest in graph.outgoing.get(out.get("ID", ""), []):
                    node, dest_pin = graph.pin[dest]
                    consumers.append({"node_id": node.get("LAId"), "node_type": node.get("Type"),
                                      "node_name": str(node.get("_name") or node.get("Name") or ""),
                                      "input_name": str(dest_pin.get("Description") or ""), "pin_id": dest_pin.get("ID"),
                                      "notch_attribute_id": dest_pin.get("Attribute") if node.get("Type") == NODE_PLAY_NOTCH and dest_pin.get("Type") != PIN_GROUP_HEADER else None})
        if not targets:
            # reaches a Notch node only through other nodes, or not at all
            downstream = [graph.pin[d][0] for g in getters for p in g.get("Outputs") or [] for d in graph.outgoing.get(p.get("ID", ""), [])]
            status = "indirect" if downstream else "unconnected"
            if downstream:
                notes.append("read by " + ", ".join(sorted({str(n.get("_name") or n.get("Type")) for n in downstream})) + " - not wired straight into a Play Notch input")
            else:
                notes.append("no getter of this variable is connected to anything" if getters else "nothing in the graph reads this variable")
        else:
            status = "direct"
            fan = [d for g in getters for p in g.get("Outputs") or [] for d in graph.outgoing.get(p.get("ID", ""), [])]
            others = [d for d in fan if d not in {t["pin_id"] for t in targets}]
            if others:
                status = "ambiguous"
                notes.append(f"also feeds {len(others)} other input(s): its value is used elsewhere in the graph too")
            notes.append(", ".join(f"node {t['node_id']} {t['input_name']}" for t in targets))
            if any(t["active_export_in_block"] is False for t in targets):
                status = "ambiguous"
                notes.append("the input's attribute id is not an active export of the block on disk")
            io_attr = (var.get("Data") or {}).get("IOAttribute")
            if io_attr and io_attr not in {t["pin_id"] for t in targets}:
                notes.append("the variable's own IOAttribute names another pin (stale template id)")
        if setters:
            status = "ambiguous" if status == "direct" else status
            notes.append(f"{len(setters)} setter node(s) write to this variable inside the layer")
        if variable_id in overridden:
            status = "ambiguous" if status == "direct" else status
            notes.append("an enabled layer connection writes to this variable from another layer")
        variables_out.append({"variable_id": variable_id, "variable_name": str(var.get("Name") or ""),
                              "variable_group_id": vgroup.get("LAId"), "variable_group_name": str(vgroup.get("Label") or ""),
                              "status": status,
                              "targets": [{k: t[k] for k in ("node_id", "attribute_id", "input_name")} for t in targets],
                              "consumers": consumers,
                              # something else writes this variable: a curve on it may never be what plays
                              "overwritten": bool(setters) or variable_id in overridden,
                              "evidence": "; ".join(notes)})
    if not nodes_out:
        # an ordinary layer (video, render, effect): its variables are plain layer variables, judged by `consumers`
        for row in variables_out:
            row["status"] = "not_notch"
    return {"schema": BINDINGS_SCHEMA, "project_sha256": project_sha256, "layer_id": layer_id,
            "notch_nodes": nodes_out, "variables": variables_out, "warnings": warnings}
