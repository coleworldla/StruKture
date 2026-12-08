# Schemas

| File | Purpose |
|------|---------|
| [project.schema.json](project.schema.json) | JSON Schema for `.struk` projects, `model/project.json`, and exports |
| [examples/project.empty.json](examples/project.empty.json) | Valid minimal project with v1 cue/routing defaults |
| [examples/project.cue-routing.json](examples/project.cue-routing.json) | Cue-to-OSC routing project for TouchDesigner + Resolume acceptance checks |
| [test_project_contract.py](test_project_contract.py) | Dependency-free contract check for schema/example coherence |
| [tables/*.tsv](tables/) | Tab-separated seeds for **Table DAT** import (`tracks`, `clips`, `markers`, `notes`) |

Optional **`curve`** (easing / Bezier) is documented in [docs/CURVE_EDITOR.md](../docs/CURVE_EDITOR.md).

The v1 `.struk` source of truth includes **cues**, **mappings**, **osc**, **syncSources**, and **assets** in addition to the existing timeline/music fields. Keep those ids and references stable when round-tripping between JSON, DATs, and the JUCE/HTML bridge.

Run the local contract check with:

```bash
python3 schemas/test_project_contract.py
```
