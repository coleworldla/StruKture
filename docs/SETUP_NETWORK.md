# StruKture — TouchDesigner network setup

## 1. Bootstrap COMPs

1. Open a **new** or existing project (default root is usually `/project1`).
2. Create a **Text DAT** anywhere convenient (e.g. under `/project1`), paste the contents of  
   `StruKture/scripts/init_strukture_network.py`.
3. Run the DAT (RMB → **Run Script**) **or** open the **Textport** and execute:

```python
exec(open(r'C:/path/to/StruKture/scripts/init_strukture_network.py', encoding='utf-8').read())
```

Use this form in the **Textport** so `op` / `containerCOMP` resolve. Do **not** use `exec(..., {})` — an empty globals dict hides TouchDesigner builtins.

Adjust the path to match your machine (always use **forward slashes** in TD).

You should see three **container COMPs**:

- `/project1/strukture_model` — DATs / extensions that load [schemas/examples/project.empty.json](../schemas/examples/project.empty.json) (or TSV tables).
- `/project1/strukture_ui` — drop a **web-UI COMP** here: a COMP of your own that shows an HTML page in a Web Render TOP and serves its values from a Web Server DAT (none is included).
- `/project1/strukture_engine` — transport clock, Movie File In TOP, audio, etc. (wire from model).

## 2. Wire the web-UI COMP

> The HTML pages below (`UI/nle-*.html`) were the first prototype's and are not part of this repository; this section
> stays as a reference for the TouchDesigner side.

1. Inside **`strukture_ui`**, add your **web-UI COMP**.
2. Set **UI HTML Source** to:

`C:/path/to/StruKture/UI/nle-timeline.html`

3. Pulse **Reload** on the tox after HTML edits.
4. Ensure the **Web Server DAT** inside the tox listens on the same port as `TD_OUTPUT_URL` in the HTML (default **9980**).

### 2b. Note sequence UI (optional second instance)

For [nle-note-sequence.html](../UI/nle-note-sequence.html) you can either:

- Add a **second** web-UI COMP under `strukture_ui` (e.g. name it `ui_notes`), **or**
- Create **`strukture_ui_notes`** as a sibling COMP and place one tox there.

Set **UI HTML Source** to:

`.../StruKture/UI/nle-note-sequence.html`

Use a **different Web Server output port** if two tox instances conflict (e.g. **9981**), and set `TD_OUTPUT_URL` at the top of `nle-note-sequence.html` to match.

### 2c. Curve editor UI (optional)

Same pattern: another web-UI COMP or a dedicated one, **UI HTML Source** →  
`.../StruKture/UI/nle-curve-editor.html`.  
If you already use **9980** and **9981**, pick **9982** and update `TD_OUTPUT_URL` in the HTML file.

See [CURVE_EDITOR.md](CURVE_EDITOR.md) and [UI_TD_CONTRACT.md](UI_TD_CONTRACT.md) § Curve editor.

## 3. Engine (`strukture_engine`)

See [scripts/strukture_engine_setup.md](../scripts/strukture_engine_setup.md) and [scripts/note_scheduler.py](../scripts/note_scheduler.py) for:

- beat clock from **BPM** + time in seconds
- **active note** Table DAT rows (`id`, `lane`, `velocity`, `phase01`, `tag`)
- handling **`strukture_notes_commit`** + CHOP slots from the note UI

**File → Save As…** → `StruKture/project_files/StruKture.toe`

## Grid alignment

Initial operator positions use a **200-unit** horizontal step so you can extend the network without overlapping nodes.
