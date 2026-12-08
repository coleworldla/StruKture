"""Struks family callbacks (TDFam): what happens when a Struks node comes out of the TAB menu.

Runs as the file-synced Text DAT `struks_callbacks` inside the Struks family COMP (`struks`, saved as
kit/tdfam/struks_fam.tox); the family's `Callbackdat` points here. TDFam skips hooks that aren't defined.
"""
import os

GRID = 200                     # the kit's column spacing
LINK_SHORTCUT = 'StruKture'    # Link's global opshortcut: every Lanes / Live / Musical Clock / Recorder finds it by this

_existing_link = None          # the project's Link before a new one is placed (set in onPlaceOp)


def onPlaceOp(info):
    """Remember the project's Link, so a second one doesn't steal op.StruKture."""
    global _existing_link
    _existing_link = None
    if info.get('lookupName') == 'strukture_link':
        try:
            _existing_link = getattr(op, LINK_SHORTCUT, None)
        except Exception:
            _existing_link = None
    return True


def onPostPlaceOp(info):
    """Tidy a freshly placed Struks node: its manifest on the grid, and one Link per project."""
    clone = info.get('clone')
    if not clone:
        return
    manifest = clone.op('FamManifest')
    if manifest:
        others = [c for c in clone.children if c is not manifest and c.OPType != 'annotateCOMP']
        if others:
            manifest.nodeX = min(c.nodeX for c in others)
            manifest.nodeY = min(c.nodeY for c in others) - GRID
        manifest.comment = ('TDFam manifest: this node\'s Struks identity and what survives stubs and updates. '
                            'Managed by TDFam; edit kit/manifest.json instead.')
    if (_existing_link is not None and _existing_link.valid and _existing_link != clone
            and hasattr(clone.par, 'opshortcut') and clone.par.opshortcut.eval() == LINK_SHORTCUT):
        clone.par.opshortcut = ''
        print('[Struks] %s already holds op.%s; %s has no shortcut (one Link per project)'
              % (_existing_link.path, LINK_SHORTCUT, clone.path))


def onOpenReadme(info):
    """Family right-click item: open the Struks README."""
    path = os.path.join(project.folder, 'kit', 'README.md')
    if os.path.isfile(path):
        ui.viewFile(path)
    else:
        print('[Struks] README not found: ' + path)
