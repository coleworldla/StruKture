"""What LightAct listens on for each timeline's transport (Control by OSC > Timeline control), read from the project's
`OSC.Bind` lists and the master rows of `OSC.Control.Master` [0.26.0].

The shape is the one measured in a real show after a timeline was renamed in LightAct: seven entries per timeline,
the same entry shape as `OSC.Table`, and on the renamed timeline play, pause and stop kept in the OLD name form while
the other four stayed in the id form. Every address here is a placeholder; no show file goes into the repository.
"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import fixtures
from fixtures import project

import strukture_lightact
from lightact_adapter import curve_import as adapter

NO_OBJECT = 4294967295      # LightAct's "no object" id: these rows bind a timeline command, not a variable
LABELS = ["Play", "Play & loop", "Play & pause", "Pause", "Stop", "Jump to next", "Jump to previous"]
COMMANDS = ["play", "playloop", "playpause", "pause", "stop", "jumpnext", "jumpprev"]


def bind(entry_id: int, address, label: str, regenerate: bool = True) -> dict:
    return {"LAId": entry_id, "LAType": 10, "Address.root": address, "Label": label, "Variable": NO_OBJECT, "Component": 0, "Regenerate": regenerate}


def timeline_binds(first_id: int, timeline_id: int, name_form: str | None = None) -> list[dict]:
    """The seven rows of one timeline: the id form, or - after a rename - play, pause and stop in the old name form."""
    out = []
    for n, (command, label) in enumerate(zip(COMMANDS, LABELS)):
        segment = name_form if name_form and command in ("play", "pause", "stop") else timeline_id
        out.append(bind(first_id + n, f"/la/playctrl/timeline/{segment}/{command}", label))
    return out


def minimal_project() -> dict:
    """Two groups, four timelines: 763 renamed (the measured shape), 984 in the id form, 5618 without the key, 5700 with junk rows."""
    return {
        "Version": fixtures.BUILD,
        "OSC": {"Table": [], "Control.Enable": False, "Control.Master": [
            bind(9101, "/la/playctrl/master/fade", "Master fade"), bind(9102, "/la/playctrl/master/volume", "Master volume"),
            bind(9103, 12, "not an address"), "not an entry"]},
        "Groups": [
            {"LAId": 749, "LAType": 38, "Name": "Northline Tour", "Timelines": [
                {"LAId": 763, "LAType": 19, "Name": "Anchor", "Lanes": [], "Layers": [], "OSC.Bind": timeline_binds(8001, 763, "bendandbreak")},
                {"LAId": 984, "LAType": 19, "Name": "Fathom", "Lanes": [], "Layers": [], "OSC.Bind": timeline_binds(8101, 984)},
            ]},
            {"LAId": 5617, "LAType": 38, "Name": "pixel_map", "Timelines": [
                {"LAId": 5618, "LAType": 19, "Name": "fpixelmap", "Lanes": [], "Layers": []},
                {"LAId": 5700, "LAType": 19, "Name": "junk", "Lanes": [], "Layers": [], "OSC.Bind": [
                    bind(8201, None, "no address"), bind(8202, 42, "a number"), bind(8203, "no-slash", "no slash"), "not an entry",
                    bind(8204, "/la/playctrl/timeline/5700/stop", "Stop", regenerate=False)]},
            ]},
        ],
    }


class Playctrl(unittest.TestCase):
    def setUp(self):
        self.project = minimal_project()
        self.catalog = adapter.inspect_project(self.project, project_sha256="0" * 64)

    def test_the_renamed_timeline_keeps_play_pause_and_stop_in_the_old_name_form(self):
        rows = strukture_lightact.playctrl(self.project, self.catalog)
        self.assertEqual([(r["group_id"], r["timeline_id"], r["timeline"]) for r in rows],
                         [(749, 763, "Anchor"), (749, 984, "Fathom"), (5617, 5618, "fpixelmap"), (5617, 5700, "junk")])
        anchor = rows[0]["commands"]
        self.assertEqual(len(anchor), 7)
        self.assertEqual([c["command"] for c in anchor], COMMANDS)
        self.assertEqual([c["label"] for c in anchor], LABELS)
        self.assertTrue(all(c["regenerate"] is True for c in anchor))
        by_command = {c["command"]: c["address"] for c in anchor}
        self.assertEqual({k: by_command[k] for k in ("play", "pause", "stop")},
                         {"play": "/la/playctrl/timeline/bendandbreak/play", "pause": "/la/playctrl/timeline/bendandbreak/pause", "stop": "/la/playctrl/timeline/bendandbreak/stop"})
        self.assertEqual({k: by_command[k] for k in ("playloop", "playpause", "jumpnext", "jumpprev")},
                         {"playloop": "/la/playctrl/timeline/763/playloop", "playpause": "/la/playctrl/timeline/763/playpause",
                          "jumpnext": "/la/playctrl/timeline/763/jumpnext", "jumpprev": "/la/playctrl/timeline/763/jumpprev"})
        # the timeline that was never renamed: every row in the id form
        self.assertEqual([c["address"] for c in rows[1]["commands"]], [f"/la/playctrl/timeline/984/{c}" for c in COMMANDS])

    def test_a_timeline_without_the_key_has_an_empty_list_and_junk_rows_are_skipped(self):
        rows = strukture_lightact.playctrl(self.project, self.catalog)
        self.assertEqual(rows[2]["commands"], [])
        self.assertEqual(rows[3]["commands"], [{"command": "stop", "address": "/la/playctrl/timeline/5700/stop", "label": "Stop", "regenerate": False}])

    def test_the_master_rows_come_from_osc_control_master(self):
        self.assertEqual(strukture_lightact.master_control(self.project),
                         [{"command": "fade", "address": "/la/playctrl/master/fade", "label": "Master fade"},
                          {"command": "volume", "address": "/la/playctrl/master/volume", "label": "Master volume"}])
        self.assertEqual(strukture_lightact.master_control({}), [])
        self.assertEqual(strukture_lightact.master_control({"OSC": {"Table": []}}), [])

    def test_the_catalog_command_carries_playctrl_and_master(self):
        data = project()
        data["Groups"][0]["Timelines"][0]["OSC.Bind"] = timeline_binds(8301, 10)
        data["OSC"] = {"Table": [], "Control.Enable": False, "Control.Master": [bind(9201, "/la/playctrl/master/fade", "Master fade")]}
        with tempfile.TemporaryDirectory() as tmp:
            la, _ = fixtures.write_project(Path(tmp), data)
            answer = strukture_lightact.run({"command": "catalog", "project": str(la)})
        self.assertTrue(answer["ok"], answer)
        catalog = answer["result"]
        self.assertEqual([(p["timeline_id"], len(p["commands"])) for p in catalog["playctrl"]], [(10, 7), (20, 0), (30, 0)])
        self.assertEqual(catalog["playctrl"][0]["commands"][0], {"command": "play", "address": "/la/playctrl/timeline/10/play", "label": "Play", "regenerate": True})
        self.assertEqual(catalog["master"], [{"command": "fade", "address": "/la/playctrl/master/fade", "label": "Master fade"}])


if __name__ == "__main__":
    unittest.main()
