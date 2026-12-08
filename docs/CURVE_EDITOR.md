# Curve editor (easings + Bezier)

StruKture includes a **0–1 in → 0–1 out** curve for shaping motion signals (e.g. note `phase01` before driving parameters). Visual reference: [easings.net](https://easings.net/). Math: **AHEasing**-compatible Python from zeffii’s gist ([easing_p.py gist](https://gist.github.com/zeffii/c1e14dd6620ad855d81ec2e89a859719)), original C by Auerhaus ([WTFPL](http://sam.zoy.org/wtfpl/COPYING)).

## Files

| Path | Role |
|------|------|
| [scripts/easing_p.py](../scripts/easing_p.py) | Easing functions (TouchDesigner Python) |
| [scripts/curve_eval.py](../scripts/curve_eval.py) | `eval_curve()`, preset table, Bezier x→y |
| `UI/nle-curve-editor.html` | canvas UI (the first prototype's; not in this repository) |
| [docs/UI_TD_CONTRACT.md](UI_TD_CONTRACT.md) | CHOP channel names |

## Project JSON

Optional **`curve`** object in `project.json` ([schema](../schemas/project.schema.json)):

- `mode`: `"preset"` | `"bezier"`
- `presetIndex`: `0`–`30` (31 easings, same order as `curve_eval.PRESET_NAMES`)
- `c0x`, `c0y`, `c1x`, `c1y`: Bézier handles in `[0,1]` for `(0,0)` → `(1,1)` (CSS cubic-bezier style)

## TouchDesigner usage

```python
import curve_eval as ce
y = ce.eval_curve(x01, 0, 5, 0.25, 0.1, 0.75, 0.9)
# args: x01, mode (<0.5=preset), presetIndex, c0x, c0y, c1x, c1y
```

Shape active note phases after `active_notes()`:

```python
import note_scheduler as ns
rows = ns.active_notes(notes, beat)
rows = ns.with_curved_phase(rows, project.get('curve'))
# each row has phase_shaped01
```

## UI wiring

1. Add a web-UI COMP (or a second instance on port **9981** if **9980** is taken).
2. Set **UI HTML Source** to `StruKture/UI/nle-curve-editor.html`.
3. Match `TD_OUTPUT_URL` in the HTML to your Web Server DAT port.

Pulse **Commit** to assert **`curve_commit`** for one frame; TD can edge-detect and write `project.json` / Table DAT from CHOP channels.

## Preset index ↔ name

Order is `curve_eval.PRESET_NAMES` (same as the HTML labels): `linear`, `easeInQuad`, … `easeInOutBounce` (indices `0`–`30`).
