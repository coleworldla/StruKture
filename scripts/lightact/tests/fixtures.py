"""Small synthetic fixtures. No show file, media or Notch block ever goes into the repository."""
from __future__ import annotations

import copy
import io
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from lightact_adapter.strukture_native import SENTINEL, float32  # noqa: E402

BUILD = "4.16.0-0-geeb329161"
LAYER_SIZE = 8.0
DURATION = float32(LAYER_SIZE)
COMPOSITION_GUID = "1B8FDD6A-0000-0000-0000-000000000001"
ATTR_OPACITY = "Current Value::Attributes::AAAA0001"
ATTR_X = "Value::Attributes::AAAA0002"
ATTR_Y = "Value::Attributes::AAAA0003"
ATTR_TINT = "Global Tint Colour::Global::AAAA0004"


def variable(variable_id: int, curve_id: int, name: str, layer_id: int, group_id: int, **extra) -> dict:
    var = {
        "LAId": variable_id, "LAType": 6, "Type": 1, "Name": name, "Layer": layer_id, "Sublist": group_id,
        "InputSource": 0,
        "VariableCurve": {"Curves": [{"LAId": curve_id, "LAType": 14, "Type": 1, "Abs": True,
                                      "Keys": [[0, 0.2, SENTINEL, 1], [1, 0.2, SENTINEL, 0]]}]},
        "Data": {"Selected": False, "SrcData": {"Value": 0.2, "Default": 0.2, "Min": [0.0], "Max": [1.0]}},
    }
    var.update(extra)
    return var


def pin(pin_id: str, parent: int, *, output: bool, kind: int = 1, name: str = "", attribute: str | None = None, **data) -> dict:
    out = {"LAType": 26, "Parent": parent, "ID": pin_id, "Type": kind, "Description": name, "IsOutput": output,
           "Watch": False, "Flags": 0, "Data": data}
    if attribute is not None:
        out["Attribute"] = attribute
    return out


def getter(node_id: int, variable_id: int, out_pin: str, name: str = "") -> dict:
    return {"LAId": node_id, "LAType": 2, "ElementType": 0, "Window": 100, "Type": 8, "_name": "Reference",
            "Inputs": [], "Outputs": [pin(out_pin, node_id, output=True, name=name)],
            "Data": {"Output": True, "Parent": variable_id}}


def link(link_id: int, a: str, b: str) -> dict:
    return {"LAId": link_id, "LAType": 2, "ElementType": 1, "Type": 1, "Window": 100, "Node0": a, "Node1": b}


def project(block_path: str = "") -> dict:
    """One Notch layer: opacity and X wired straight in, Y through a Multiply node, Z read by nothing."""
    layer_id, group_id, notch = 100, 102, 150
    variables = [
        variable(1001, 1002, "block_a_opacity", layer_id, group_id),
        variable(1003, 1004, "block_a_x", layer_id, group_id),
        variable(1005, 1006, "block_a_y", layer_id, group_id),
        variable(1007, 1008, "unused_z", layer_id, group_id),
        {"LAId": 1100, "LAType": 6, "Type": 19, "Name": "Notch", "Layer": layer_id, "Sublist": group_id,
         "InputSource": 0, "Data": {"SrcData": {"Parent": 300, "Filter": 32}}},
        {"LAId": 1101, "LAType": 6, "Type": 2, "Name": "Layer", "Layer": layer_id, "Sublist": group_id,
         "InputSource": 0, "Data": {"SrcData": {"Value": 1, "Default": 1, "Labels": ["'Template'", "'Fathom'"]}}},
        {"LAId": 1102, "LAType": 6, "Type": 6, "Name": "tint", "Layer": layer_id, "Sublist": group_id,
         "InputSource": 0, "Data": {"SrcData": {"Value": [0.5, 0.5, 0.5, 0.0]}}},
    ]
    play = {"LAId": notch, "LAType": 2, "ElementType": 0, "Window": layer_id, "Type": 61, "_name": "Play Notch Block", "Name": "",
            "Inputs": [
                pin("pAsset", notch, output=False, kind=19, name="Asset", Filter=32),
                pin("pLayer", notch, output=False, kind=2, name="Layer", Value=0, Labels=["'Template'", "'Fathom'"]),
                pin("pHeader", notch, output=False, kind=22, name="05_scene", attribute=ATTR_OPACITY, Collapsed=False),
                pin("pOpacity", notch, output=False, name="block_a_opacity", attribute=ATTR_OPACITY, Min=[0.0], Max=[1.0]),
                pin("pX", notch, output=False, name="block_a_x", attribute=ATTR_X, Min=[0.0], Max=[1.0]),
                pin("pY", notch, output=False, name="block_a_y", attribute=ATTR_Y, Min=[0.0], Max=[1.0]),
                pin("pTint", notch, output=False, kind=6, name="Global Tint Colour", attribute=ATTR_TINT),
            ],
            "Outputs": [pin("pTex", notch, output=True, kind=7, name="Texture")],
            "Data": {"Layer": "'Fathom'"}}
    multiply = {"LAId": 160, "LAType": 2, "ElementType": 0, "Window": layer_id, "Type": 19, "_name": "Multiply",
                "Inputs": [pin("mA", 160, output=False), pin("mB", 160, output=False)],
                "Outputs": [pin("mOut", 160, output=True)], "Data": {}}
    nodes = [play, multiply,
             getter(170, 1001, "gOpacity", "block_a_opacity"), getter(171, 1003, "gX", "block_a_x"),
             getter(172, 1005, "gY", "block_a_y"), getter(173, 1100, "gAsset", "Notch"),
             getter(174, 1101, "gLayer", "Layer"), getter(175, 1102, "gTint", "tint")]
    connections = [link(180, "gOpacity", "pOpacity"), link(181, "pX", "gX"),      # the second one is stored reversed
                   link(182, "gY", "mA"), link(183, "mOut", "pY"), link(184, "gAsset", "pAsset"),
                   link(185, "gLayer", "pLayer"), link(186, "gTint", "pTint")]
    layer = {"LAId": layer_id, "LAType": 29, "Name": "Notch", "Timeline": 10, "Pos": [0.0, 1.0], "Size": LAYER_SIZE,
             "Setup": {"LAId": 101, "Variables": [{"LAId": group_id, "LAType": 15, "Layer": layer_id, "Private": notch,
                                                   "Label": "Notch", "Vars": variables}],
                       "Nodes": nodes, "Connections": connections}}
    # an ordinary video layer - no Notch anywhere: Render > Opacity feeds Render Texture's Opacity input AND a
    # Larger node (the template's "skip when 0" test), as the real show does; "Unread" is read by nothing
    render = {"LAId": 450, "LAType": 2, "ElementType": 0, "Window": 400, "Type": 5, "_name": "Render Texture", "Name": "",
              "Inputs": [pin("vTex", 450, output=False, kind=7, name="Texture"), pin("vOp", 450, output=False, name="Opacity", Min=[0.0], Max=[1.0])],
              "Outputs": [], "Data": {}}
    player = {"LAId": 460, "LAType": 2, "ElementType": 0, "Window": 400, "Type": 60, "_name": "Play Video", "Name": "",
              "Inputs": [], "Outputs": [pin("pvTex", 460, output=True, kind=7, name="Texture")], "Data": {}}
    larger = {"LAId": 470, "LAType": 2, "ElementType": 0, "Window": 400, "Type": 13, "_name": "Larger", "Name": "",
              "Inputs": [pin("lgA", 470, output=False, name="Input")], "Outputs": [pin("lgOut", 470, output=True, kind=3)], "Data": {}}
    video = {"LAId": 400, "LAType": 29, "Name": "Clip", "Timeline": 10, "Pos": [0.0, 0.0], "Size": LAYER_SIZE,
             "Setup": {"LAId": 401, "Variables": [{"LAId": 402, "LAType": 15, "Layer": 400, "Label": "Render", "Vars": [
                 variable(4001, 4002, "Opacity", 400, 402, Data={"Selected": False, "SrcData": {"Value": 1.0, "Default": 1.0, "Min": [0.0], "Max": [1.0]}}),
                 variable(4003, 4004, "Unread", 400, 402),
                 # a layer's Mapping as LightAct stores it: a reference to a Viewport object, with its default, unkeyed curve
                 {"LAId": 4005, "LAType": 6, "Type": 89, "Name": "Mapping", "Layer": 400, "Sublist": 402, "InputSource": 2,
                  "VariableCurve": {"Curves": [{"LAId": 4006, "LAType": 14, "Type": 89, "Abs": True, "Keys": [[0.0, 0.5, SENTINEL, 2], [1.0, 0.5, SENTINEL, 2]]}]},
                  "Data": {"Selected": False, "SrcData": {"Parent": 7001}}},
                 # a layer's Blend mode as LightAct stores it: a numbered choice (its names are LightAct's own, not in the file)
                 {"LAId": 4007, "LAType": 6, "Type": 2, "Name": "Blend mode", "Layer": 400, "Sublist": 402, "InputSource": 2, "Normalize": False,
                  "VariableCurve": {"Curves": [{"LAId": 4008, "LAType": 14, "Type": 2, "Abs": True, "Keys": [[0.0, 0.5, SENTINEL, 2], [1.0, 0.5, SENTINEL, 2]]}]},
                  "Data": {"Selected": False, "SrcData": {"Enumerator": 6, "Value": 0, "Min": [0], "Max": [20], "Scroll": 7, "Mode": 0, "Labels": [], "Default": 0}}}]}],
                       "Nodes": [render, player, larger, getter(480, 4001, "gvOp1", "Opacity"), getter(481, 4001, "gvOp2", "Opacity")],
                       "Connections": [link(490, "gvOp1", "vOp"), link(491, "lgA", "gvOp2"), link(492, "pvTex", "vTex")]}}
    late = {"LAId": 410, "LAType": 29, "Name": "Late clip", "Timeline": 10, "Pos": [4.0, 0.0], "Size": LAYER_SIZE,
            "Setup": {"LAId": 411, "Variables": [{"LAId": 412, "LAType": 15, "Layer": 410, "Label": "Render",
                                                  "Vars": [variable(4101, 4102, "Opacity", 410, 412)]}], "Nodes": [], "Connections": []}}
    other = {"LAId": 200, "LAType": 29, "Name": "Notch", "Timeline": 20, "Pos": [4.0, 0.0], "Size": LAYER_SIZE,
             "Setup": {"LAId": 201, "Variables": [{"LAId": 202, "LAType": 15, "Layer": 200, "Label": "Other",
                                                   "Vars": [variable(2001, 2002, "block_a_opacity", 200, 202)]}],
                       "Nodes": [], "Connections": []}}
    return {
        "Version": BUILD, "ProjectSettings": {"PreserveThis": True, "Ratio": 1.0, "Count": 1},
        "RAssets": [{"LAId": 17, "LAType": 23, "Name": "Notch", "Type": 256, "Repository": "Notch", "Children": [300]},
                    {"LAId": 300, "LAType": 12, "Name": "Block", "Type": 32, "Repo": True, "Path": "Block.dfxdll", "Parent": 17,
                     "Versions": [{"LAId": 301, "LAType": 46, "Path": block_path, "Version": "No version"}], "VIndex": 0, "Data": {}}],
        "Viewport": {"Objects": [{"LAId": 7001, "LAType": 0, "Type": 0, "Name": "Stage centre"}, {"LAId": 7002, "LAType": 0, "Type": 0, "Name": "IMAG left"},
                                 {"LAId": 7003, "LAType": 0, "Type": 15, "Name": "chair.obj prop"}]},
        "Groups": [{"LAId": 1, "LAType": 38, "Name": "Show", "Timelines": [
            {"LAId": 10, "LAType": 19, "Name": "Main", "Lanes": [{"LAId": 11, "LAType": 16, "Name": "Track"}, {"LAId": 12, "LAType": 16, "Name": "Track"}], "Layers": [layer, video, late]},
            {"LAId": 20, "LAType": 19, "Name": "Main", "Lanes": [{"LAId": 21, "LAType": 16, "Name": "Track"}], "Layers": [other]},
            # a second song's timeline: one clip that starts at 0 (several songs, one export)
            {"LAId": 30, "LAType": 19, "Name": "Encore", "Lanes": [{"LAId": 31, "LAType": 16, "Name": "Track"}], "Layers": [
                {"LAId": 500, "LAType": 29, "Name": "Encore clip", "Timeline": 30, "Pos": [0.0, 0.0], "Size": LAYER_SIZE,
                 "Setup": {"LAId": 501, "Variables": [{"LAId": 502, "LAType": 15, "Layer": 500, "Label": "Render", "Vars": [variable(5001, 5002, "Opacity", 500, 502)]}],
                           "Nodes": [], "Connections": []}}]},
        ]}],
        "LayerConnections": [],
    }


def write_project(folder: Path, data: dict | None = None, name: str = "Show.la") -> tuple[Path, bytes]:
    """Minified on one line, as LightAct saves it."""
    raw = json.dumps(data if data is not None else project(), separators=(",", ":")).encode("utf-8")
    path = folder / name
    path.write_bytes(raw)
    return path, raw


def package(project_sha256: str, *, keys=None, components=None) -> dict:
    ramp = keys or [[0.0, 0.0, "linear"], [2.5, 1.0, "linear"], [DURATION, 0.25, "hold"]]
    return {
        "schema": "lightact.curve-import.v1",
        "target": {"project_sha256": project_sha256, "lightact_version": BUILD, "group_id": 1, "timeline_id": 10, "track_id": 12, "layer_id": 100},
        "duration_seconds": DURATION, "value_space": "normalized_0_1",
        "parameters": components or [
            {"name": "block_a_opacity", "kind": "float", "components": [{"name": "value", "variable_id": 1001, "curve_id": 1002, "keys": copy.deepcopy(ramp)}]},
            {"name": "Card position", "kind": "vec2", "components": [
                {"name": "X", "variable_id": 1003, "curve_id": 1004, "keys": [[0.0, 0.5, "hold"], [DURATION, 0.5, "hold"]]},
                {"name": "Y", "variable_id": 1005, "curve_id": 1006, "keys": copy.deepcopy(ramp)}]},
        ],
    }


NOTCH_XML = f"""<?xml version="1.0" encoding="UTF-8"?>
<Demolition guid="PROJECT-GUID" version="1" isCompiledProject="1" build="1.0.2.017 : RFX" timeBase="6000">
 <Settings><SelectLayersSeparately value="1"/></Settings>
 <Scene name="Main Scene">
  <Layer name="Template" guid="86F69E24-0000-0000-0000-000000000000"><Time/></Layer>
  <Layer name="Fathom" guid="{COMPOSITION_GUID}">
   <Time/>
   <Effect name="block_a_opacity" guid="AAAA0001">
    <PropertyManager><GRP name="Attributes" expand="1">
     <PRP name="Current Value" propertyType="1" numChannels="1" value="1.000000">
      <ExposedParameterSettings isExported="1" name="block_a_opacity" groupName="05_scene" uniqueId="{ATTR_OPACITY}" sortKey="14" isReadable="0" minVal="0.000000" maxVal="1.000000"/>
     </PRP>
     <PRP name="Value" propertyType="1" numChannels="1" value="1.000000">
      <ExposedParameterSettings isExported="0" name="ghost count" groupName="05_scene" uniqueId="Value::Attributes::AAAA0001" sortKey="15" isReadable="0" minVal="0.000000" maxVal="1.000000"/>
     </PRP>
    </GRP></PropertyManager>
   </Effect>
   <Effect name="block_a_x" guid="AAAA0002"><PropertyManager><GRP name="Attributes">
     <PRP name="Value" propertyType="1" numChannels="1" value="0.250000">
      <ExposedParameterSettings isExported="1" name="block_a_x" groupName="05_scene" uniqueId="{ATTR_X}" sortKey="16" minVal="-2.000000" maxVal="2.000000"/>
     </PRP></GRP></PropertyManager></Effect>
   <Effect name="block_a_y" guid="AAAA0003"><PropertyManager><GRP name="Attributes">
     <PRP name="Value" propertyType="1" numChannels="1" value="0.5">
      <ExposedParameterSettings isExported="1" name="block_a_y" groupName="05_scene" uniqueId="{ATTR_Y}" sortKey="17" minVal="0.000000" maxVal="1.000000"/>
     </PRP></GRP></PropertyManager></Effect>
   <Effect name="tint" guid="AAAA0004"><PropertyManager><GRP name="Global">
     <PRP name="Global Tint Colour" propertyType="1" numChannels="4" value="0.500000,0.500000,0.500000,0.000000">
      <ExposedParameterSettings isExported="1" name="Global Tint Colour" groupName="01" uniqueId="{ATTR_TINT}" sortKey="1" minVal="0.000000" maxVal="1.000000"/>
     </PRP></GRP></PropertyManager></Effect>
   <Effect name="video" guid="AAAA0005"><PropertyManager><GRP name="Attributes">
     <PRP name="Video" propertyType="2" numChannels="1" value="7">
      <ExposedParameterSettings isExported="1" name="Video" groupName="02" uniqueId="Video::Attributes::AAAA0005" sortKey="2" minVal="-340282346638528859811704183484516925440.000000" maxVal="340282346638528859811704183484516925440.000000"/>
     </PRP></GRP></PropertyManager></Effect>
  </Layer>
 </Scene>
</Demolition>
"""


def write_block(path: Path, members: dict[str, bytes] | None = None, *, prefix: bytes = b"MZ" + b"\x00" * 4096) -> Path:
    """A fake DLL image with a ZIP appended, like a .dfxdll."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in (members if members is not None else {"Demolition.script": NOTCH_XML.encode("utf-8"), "other.bin": b"x" * 64}).items():
            archive.writestr(name, data)
    path.write_bytes(prefix + buffer.getvalue())
    return path
