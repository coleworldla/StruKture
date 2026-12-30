# SPDX-License-Identifier: MIT
"""StruKture Link: StruKture's songs and lanes in Blender. The StruKture tab in the 3D view's sidebar shows what comes in;
right-click any value to give it a lane; TEST LIVE plays the scene from StruKture, BAKE writes the keyframes."""
from . import runtime, ui


def register():
    ui.register()
    runtime.start(ui.prefs().settings())


def unregister():
    runtime.stop()                         # every value back first: its record goes with the classes
    ui.unregister()
