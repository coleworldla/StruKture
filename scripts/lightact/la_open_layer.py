"""SEND TO OPEN LIGHTACT: the layer that makes a running LightAct open a project.

LightAct's API (4.18) has no command to open a project, but it adds a layer from a file, and LightAct has a node, Open
Project File, that opens one. This layer holds that node and a trigger. Measured on LightAct 4.18.0 (2026-12-29):

  - fired from On Begin the node does nothing; from Run Every it opens the project, with no question about what was not
    saved in the one that was open - so the caller saves a copy of that one first;
  - a layer without the General and DMX settings every layer has crashed LightAct when it was added. The settings are
    therefore a real layer's, taken from the project itself: LightAct wrote them, whichever build it is;
  - 12 projects opened one after the other this way, none failed.

Nothing here writes a file: the `open-layer` command puts it into the job folder.
"""
from __future__ import annotations

import copy
from typing import Any

from la_timeline_format import new_pins, project_pins
from la_transaction import ExportError

NAME = "StruKture opens the export"
SETTINGS = ["General", "DMX"]
#: the trigger fires again after this long: LightAct does not take the first one on every machine
EVERY_SECONDS = 0.5
_EVENT, _FLOAT, _INT, _TEXT = 9, 1, 2, 4


def _ids(value: Any) -> list[int]:
    if isinstance(value, dict):
        own = [value["LAId"]] if isinstance(value.get("LAId"), int) else []
        return own + [i for child in value.values() for i in _ids(child)]
    return [i for child in value for i in _ids(child)] if isinstance(value, list) else []


def _source(project: dict) -> dict | None:
    """An ordinary layer: its settings are plain values (a Disabled that plays a curve could switch the new layer off)."""
    for group in project.get("Groups") or []:
        for timeline in group.get("Timelines") or []:
            for layer in timeline.get("Layers") or []:
                setup = layer.get("Setup") or {}
                settings = (setup.get("Variables") or [])[:2]
                if [d.get("Label") for d in settings] != SETTINGS or not setup.get("Nodes") or not setup.get("Connections"):
                    continue
                values = {v.get("Name"): v for v in settings[0].get("Vars") or []}
                if all(name in values and values[name].get("InputSource") == 0 for name in ("Name", "Disabled")):
                    return layer
    return None


def open_layer(project: dict, target: str) -> dict:
    """The layer file (a `.lay` document) that opens `target`, made with the settings of a layer of `project`."""
    source = _source(project)
    if source is None:
        raise ExportError("INVALID_REQUEST", "The project has no ordinary layer to make the loading layer from. Open the new project in LightAct by hand.")
    window, setup = source["LAId"], source["Setup"]
    variables = copy.deepcopy(setup["Variables"][:2])
    for v in variables[0]["Vars"]:
        if v["Name"] == "Name":
            v["Data"]["SrcData"]["Value"] = NAME
        elif v["Name"] == "Disabled":
            v["Data"]["SrcData"]["Value"] = False
    first = max([window, *_ids(variables)]) + 1
    run_id, open_id, wire_id = first, first + 1, first + 2
    delay, mode, fired, life_in, life_out, path = new_pins(6, project_pins(project))

    def pin(parent: int, ident: str, kind: int, text: str, output: bool, data: dict) -> dict:
        return {"LAType": 26, "Parent": parent, "ID": ident, "Type": kind, "Description": text, "IsOutput": output, "Watch": False, "Flags": 0, "Data": data}

    def node(ident: int, kind: int, name: str, x: float, **pins: Any) -> dict:
        return {"LAId": ident, "LAType": setup["Nodes"][0]["LAType"], "ElementType": 0, "Window": window, "Type": kind, "_name": name, "Pos": [x, 0.0],
                "Name": "", "Notes": "", "Notes.show": False, "Passthrough": False, "Preview": False, **pins, "Data": {}}

    run = node(run_id, 116, "Run Every", 0.0, Inputs=[
        pin(run_id, delay, _FLOAT, "Delay", False, {"Value": EVERY_SECONDS, "Min": [0.0], "Max": [536870912.0], "Scroll": 5, "Mode": -1, "Default": 1.0}),
        pin(run_id, mode, _INT, "Delay mode", False, {"Enumerator": -1, "Value": 0, "Min": [-536870911], "Max": [536870911], "Scroll": 4, "Mode": 1,
                                                     "Labels": ["Time [s]", "Frame"], "Default": 0}),
    ], Outputs=[pin(run_id, fired, _EVENT, "Trigger", True, {})])
    opens = node(open_id, 160, "Open Project File", 400.0, InLife=pin(open_id, life_in, _EVENT, "", False, {}), OutLife=pin(open_id, life_out, _EVENT, "", True, {}),
                 Inputs=[pin(open_id, path, _TEXT, "File path", False, {"Value": target, "Default": ""})], Outputs=[])
    wire = {"LAId": wire_id, "LAType": setup["Connections"][0]["LAType"], "ElementType": 1, "Type": 1, "Window": window, "Node0": fired, "Node1": life_in}
    return {"Version": project.get("Version"), "VersionTag": project.get("VersionTag"), "Timestamp": project.get("Timestamp"), "Source": "LayerLayouts",
            "Data": {"Connections": [wire], "Nodes": [run, opens], "Variables": variables, "Comments": [], "Dock": [0.0, 0.0]},
            "Category": "", "Keywords": "", "Shortcut": -1}
