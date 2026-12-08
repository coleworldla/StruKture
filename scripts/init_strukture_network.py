# filepath: StruKture/scripts/init_strukture_network.py
# Run inside TouchDesigner once to create strukture_model / strukture_ui / strukture_engine under /project1.
# Example (Textport): exec(open(r'G:/.../StruKture/scripts/init_strukture_network.py', encoding='utf-8').read())


def main(project_root=None):
    def _ensure_container(parent, name, node_x, node_y):
        existing = parent.op(name)
        if existing is not None:
            return existing
        c = parent.create(containerCOMP, name)
        c.nodeX = node_x
        c.nodeY = node_y
        return c

    root = op(project_root) if project_root else op('/project1')
    if root is None:
        raise RuntimeError('Root COMP not found — pass project_root or create /project1')
    specs = [
        ('strukture_model', 0, 0),
        ('strukture_ui', 400, 0),
        ('strukture_engine', 800, 0),
    ]
    for name, nx, ny in specs:
        _ensure_container(root, name, nx, ny)
    return 'StruKture: created/verified strukture_model, strukture_ui, strukture_engine under %s' % root.path


result = main()
