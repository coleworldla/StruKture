# filepath: StruKture/scripts/rebuild_strukture_from_scratch.py
# Run inside TouchDesigner Textport (full globals — not exec(..., {})):
#   exec(open(r'G:/.../StruKture/scripts/rebuild_strukture_from_scratch.py', encoding='utf-8').read())
#
# Tears down StruKture bootstrap ops under /project1 and recreates them, then verifies Python imports.

# Edit if your clone lives elsewhere (always forward slashes).
DEFAULT_SCRIPTS = (
    r'C:/path/to/StruKture/scripts'
)

BOOTSTRAP_DAT = """import sys
p = parent().op('nle_scripts_path')
if p is None:
    p = op('/project1/nle_scripts_path')
_PATH = (p.text or '').strip()
if _PATH and _PATH not in sys.path:
    sys.path.insert(0, _PATH)
"""


def _destroy_if_exists(parent, name):
    o = parent.op(name)
    if o is not None:
        o.destroy()


def rebuild(scripts_dir=None):
    scripts_dir = (scripts_dir or DEFAULT_SCRIPTS).strip().replace('\\', '/')
    root = op('/project1')
    if root is None:
        raise RuntimeError('Missing /project1 — open or create a project first.')

    # Remove previous bootstrap (order: DATs then COMPs avoids odd refs)
    for name in (
        'nle_scripts_bootstrap',
        'nle_scripts_path',
        'strukture_engine',
        'strukture_ui',
        'strukture_model',
    ):
        _destroy_if_exists(root, name)

    def _ensure_container(parent, name, node_x, node_y):
        c = parent.create(containerCOMP, name)
        c.nodeX = node_x
        c.nodeY = node_y
        return c

    _ensure_container(root, 'strukture_model', 0, 0)
    _ensure_container(root, 'strukture_ui', 400, 0)
    _ensure_container(root, 'strukture_engine', 800, 0)

    path_dat = root.create(textDAT, 'nle_scripts_path')
    path_dat.text = scripts_dir

    boot_dat = root.create(textDAT, 'nle_scripts_bootstrap')
    boot_dat.text = BOOTSTRAP_DAT

    # Same session: wire path and smoke-test modules
    import sys

    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import curve_eval  # noqa: F401
    import easing_p  # noqa: F401
    import note_scheduler  # noqa: F401

    y = curve_eval.eval_curve(0.5, 0, 5, 0.25, 0.1, 0.75, 0.9)
    return {
        'ok': True,
        'root': root.path,
        'scripts': scripts_dir,
        'curve_eval(0.5)': float(y),
        'children': [c.name for c in root.children],
    }


result = rebuild()
