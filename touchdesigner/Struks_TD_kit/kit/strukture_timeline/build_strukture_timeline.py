"""Builds the Strukture Timeline component: the engine (scenes, clock, output, overrides, sidecars), the link
server StruKture's TOUCHDESIGNER BRIDGE talks to (Web Server DAT `server`, callbacks tl_server; Link page) and the
show display (the `display` panel, fed by tl_display; the `window` that Open Display and Perform mode open; the
`program_window` with the program picture alone). The component is a Container COMP whose own panel is the display:
its node's viewer in the network shows the show, a click on the viewer's button makes it work right there, and View...
opens it in a floating window. Open Display and Perform are the first two parameters.

Run from Python inside TouchDesigner (<kit> = the repo's touchdesigner/Struks_TD_kit):
    b = {}
    exec(open(r'<kit>/kit/strukture_timeline/build_strukture_timeline.py', encoding='utf-8').read(), b)
    comp = b['build'](op('/project1'), r'<kit>/kit/strukture_timeline')
The DATs get their text from the files in src_dir (and the measured key layout from the kit's
tests/fixtures/timeline/td_keys_golden.json); the built COMP carries that text and syncs to no file.

b['upgrade'](comp, r'<kit>/kit/strukture_timeline') brings a component built by an older version up to this one in
place: its scenes, bindings, thumbnails, sidecars, display window and parameter values stay (a renamed parameter's
value moves to its new name), the engine, display and parameters are new; a Base COMP from before 1.2 becomes a
Container COMP (its type changed in place: same path, same children). Save a copy (comp.save(path)) first, and use
what it returns (the component after its type changed).
"""
from td import *  # noqa: F401,F403 - code exec'd with its own globals does not see TD's
import json
import os
import re

NAME = 'strukture_timeline'
VERSION = '1.3.1'
SCENE_COLS = ['id', 'name', 'order', 'start_tc', 'start_sec', 'fps', 'length', 'scene_comp', 'target',
              'bake_version', 'baked_at', 'baker', 'channels', 'keys', 'worst_error', 'thumb_at', 'keys_hash', 'rate',
              'written_at']
# the parameters a user sets; own_pars hands their changes to the extension
SETTINGS = ['Betweenscenes', 'Clocksource', 'Timecodeop', 'Artnetport', 'Artnetaddress', 'Secondschop', 'Secondschan',
            'Framerate', 'Showrate', 'Offset', 'Latency', 'Stalledtc', 'Freewheel', 'Afterfreewheel', 'Scene', 'Play',
            'Position', 'Positiontc', 'Loopscene', 'Go', 'Stop', 'Previewscene', 'Endpreview', 'Grabthumb', 'Preroll',
            'Tail', 'Callbacks', 'Templatecomp', 'Templatetox', 'Scenesfolder', 'Scenesroot', 'Outputtop', 'Writemode', 'Backtotimeline', 'Glide',
            'Programsource', 'Programtop', 'Opendisplay', 'Perform', 'Windowsize', 'Monitor', 'Programmonitor', 'Server', 'Port',
            'Network', 'Pin', 'Name', 'Controlcook', 'Unloadgpu', 'Unloaddelay', 'Unloadmethod', 'Unloadbudget',
            'Gpuindex', 'Gpustrip', 'Resolution', 'Customw', 'Customh', 'Aspectmode', 'Aspectw', 'Aspecth', 'Fit',
            'Defaulttemplate']
SHORTCUT = 'Strukture'  # Global OP Shortcut: op.Strukture.par.Resw / Resh / Aspect / Fit (what scene TOPs follow)
# v1.0's parameters that went: their values move to these
RENAMED = {'Internalscene': 'Scene'}

FRAME_DAT = '''# Strukture Timeline: one Tick a frame; scenes kept beside the saved project come back on start.

def onStart():
\trun('args[0].ext.Timeline.LoadSidecars()', parent(), delayFrames=1, fromOP=me)
\treturn

def onCreate():
\ttry:
\t\text = parent().ext.Timeline
\texcept AttributeError:  # a build or an upgrade, the extension not started yet (they set the id themselves)
\t\treturn
\tif ext is not None:
\t\text.NewIdentity()  # a copy of a component already in the project gets its own id (sidecar manifest)
\trun('args[0].ext.Timeline.LoadSidecars()', parent(), delayFrames=1, fromOP=me)
\treturn

def onExit():
\treturn

def onFrameStart(frame: int):
\ttry:
\t\text = parent().ext.Timeline
\texcept AttributeError:  # the extension is (re)starting: the next frame ticks
\t\treturn
\text.Tick()
\treturn

def onFrameEnd(frame: int):
\treturn

def onPlayStateChange(state: bool):
\treturn

def onDeviceChange():
\treturn

def onProjectPreSave():
\treturn

def onProjectPostSave():
\tparent().ext.Timeline.OnProjectSaved()
\treturn
'''

PAREXEC_TAIL = '''
def onValuesChanged(changes):
\treturn

def onExpressionChange(par, val, prev):
\treturn

def onExportChange(par, val, prev):
\treturn

def onEnableChange(par, val, prev):
\treturn

def onModeChange(par, val, prev):
\treturn
'''

OWN_PARS_DAT = '''# Strukture Timeline: the component's own parameters -> its extension (read on the next frame).

def _ext():
\ttry:
\t\treturn parent().ext.Timeline
\texcept AttributeError:  # the extension is (re)starting (an upgrade): it reads its parameters itself
\t\treturn None

def onValueChange(par, prev):
\te = _ext()
\tif e is not None:
\t\te.OnOwnPar(par, prev)
\treturn

def onPulse(par):
\te = _ext()
\tif e is not None:
\t\te.OnPulse(par)
\treturn
''' + PAREXEC_TAIL

WATCH_DAT = '''# Strukture Timeline: the live scene's driven parameters. A change that is not the timeline's own
# write is an override (Output page). The extension sets this DAT's OPs and Parameters per scene.

def onValueChange(par, prev):
\ttry:
\t\te = parent().ext.Timeline
\texcept AttributeError:  # the extension is (re)starting (an upgrade): nothing to override yet
\t\treturn
\te.OnParValueChange(par, prev)
\treturn

def onPulse(par):
\treturn
''' + PAREXEC_TAIL

def _read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def _place(o, x, y, comment=None):
    o.nodeX, o.nodeY = x, y
    o.viewer = not o.isDAT  # a drawn DAT viewer keeps memory; CHOP/COMP viewers show what they hold
    if comment:
        o.comment = comment
    return o


def _code(c, kind, name, text, x, y, comment=None):
    d = _place(c.create(kind, name), x, y, comment)
    d.text = text
    if hasattr(d.par, 'language'):
        d.par.language = 'python'
    return d


def _ro(p):
    p.readOnly = True
    return p


def _menu(page, name, label, names, labels, default):
    p = page.appendMenu(name, label=label)[0]
    p.menuNames, p.menuLabels = names, labels
    p.default = p.val = default
    return p


def _number(page, kind, name, label, default, lo=None, hi=None, clamp_lo=False):
    p = getattr(page, kind)(name, label=label)[0]
    p.default = p.val = default
    if lo is not None:
        p.normMin, p.min, p.clampMin = lo, lo, clamp_lo
    if hi is not None:
        p.normMax = hi
    return p


def _pars(c, core):
    rates, show_rates = core['RATES'], core['SHOW_RATES']
    t = c.appendCustomPage('Timeline')
    t.appendPulse('Opendisplay', label='Open Display')  # first: the show display in its window
    t.appendPulse('Perform', label='Perform (F1)')  # Perform mode with this display (again: back to the editor)
    _ro(t.appendStr('Status', label='Status')[0])
    _ro(t.appendStr('Activescene', label='Active Scene')[0])
    _ro(t.appendFloat('Scenetime', label='Scene Time')[0])
    _menu(t, 'Betweenscenes', 'Between Scenes', ['hold', 'letgo', 'defaults'],
          ['Hold Last Values', 'Let Go', 'Defaults'], 'hold')

    k = c.appendCustomPage('Clock')
    # timecode: a Timecode OP (LTC In, MIDI In for MTC, Timecode CHOP); artnet: ArtTimeCode on a UDP port; internal:
    # the show clock (Transport page); project: TouchDesigner's own timeline, its seconds read as show seconds; chop: a
    # CHOP channel of show seconds
    _menu(k, 'Clocksource', 'Clock Source', ['timecode', 'artnet', 'internal', 'project', 'chop'],
          ['LTC / MTC (Timecode OP)', 'Art-Net Timecode', 'Internal Show Clock', 'TouchDesigner Timeline',
           'CHOP Seconds'], 'timecode')
    k.appendCHOP('Timecodeop', label='Timecode OP')
    port = _number(k, 'appendInt', 'Artnetport', 'Art-Net Port', 6454, 1, 65535, True)
    port.clampMax, port.max = True, 65535
    _menu(k, 'Artnetaddress', 'Art-Net Listen On', ['0.0.0.0', '127.0.0.1'], ['All Adapters', 'This Computer Only'],
          '0.0.0.0')
    k.appendCHOP('Secondschop', label='Seconds CHOP')
    k.appendStr('Secondschan', label='Seconds Channel')
    _menu(k, 'Framerate', 'Frame Rate', ['source'] + [re.sub('[^a-z0-9]', '', r.lower()) for r in rates],
          ['From Source'] + list(rates), 'source')
    # the rate scenes are baked (StruKture reads it) and played at: each timecode frame is one whole scene frame
    _menu(k, 'Showrate', 'Show Rate', ['auto'] + [n for n, _ in show_rates],
          ['Timecode Rate (else 30)'] + ['%g' % r for _, r in show_rates], 'auto')
    _number(k, 'appendInt', 'Offset', 'Offset (frames)', 0, -300, 300)
    lat = _number(k, 'appendFloat', 'Latency', 'Latency (ms)', 0.0, 0.0, 500.0, True)
    lat.clampMax, lat.max = True, 500.0
    # a reading that stops changing: a sender holding the frame its playhead stands on (StruKture's TIMECODE OUT
    # HOLD), or a source that freezes its last value when its signal goes
    _menu(k, 'Stalledtc', 'Stalled TC', ['hold', 'freewheel'], ['Follow it (held)', 'Lost (freewheel)'], 'hold')
    _number(k, 'appendFloat', 'Freewheel', 'Freewheel (s)', 2.0, 0.0, 10.0, True)
    _menu(k, 'Afterfreewheel', 'After Freewheel', ['hold', 'stop', 'letgo'], ['Hold', 'Stop', 'Let Go'], 'hold')

    r = c.appendCustomPage('Transport')
    r.appendStr('Scene', label='Scene')
    r.appendToggle('Play', label='Play')
    _number(r, 'appendFloat', 'Position', 'Position (s)', 0.0, 0.0, 86400.0, True)
    r.appendStr('Positiontc', label='Position (TC)')
    r.appendToggle('Loopscene', label='Loop Scene')
    r.appendPulse('Go', label='Go From Scene')
    r.appendPulse('Stop', label='Stop')
    r.appendPulse('Previewscene', label='Preview Scene')
    r.appendPulse('Endpreview', label='End Preview')
    r.appendPulse('Grabthumb', label='Grab Thumbnail')

    s = c.appendCustomPage('Scenes')
    _number(s, 'appendFloat', 'Preroll', 'Pre-roll (s)', 2.0, 0.0, 10.0, True)
    _number(s, 'appendFloat', 'Tail', 'Tail (s)', 1.0, 0.0, 10.0, True)
    s.appendDAT('Callbacks', label='Callbacks DAT')
    # what + NEW, GENERATE SCENE and StruKture's new scene COMPs are made from: the 2D or 3D scene template
    # (scene_templates), or Custom: a copy of Template COMP, else Template .tox loaded
    _menu(s, 'Defaulttemplate', 'Default Template', ['2d', '3d', 'custom'], ['2D', '3D', 'Custom'], '2d')
    s.appendCOMP('Templatecomp', label='Template COMP')
    s.appendFile('Templatetox', label='Template .tox')
    s.appendFolder('Scenesfolder', label='Scenes Folder')  # ADD SCENES FROM FOLDER loads the .tox files in it
    root = s.appendCOMP('Scenesroot', label='Scenes Root')[0]
    root.default = root.val = '..'  # new scene COMPs go beside this component unless set
    s.appendTOP('Outputtop', label='Output TOP')

    o = c.appendCustomPage('Output')
    _menu(o, 'Writemode', 'Write Mode', ['write', 'export'], ['Write', 'Export'], 'write')
    o.appendPulse('Backtotimeline', label='Back to Timeline')
    _number(o, 'appendFloat', 'Glide', 'Glide (s)', 0.5, 0.0, 5.0, True)
    _ro(o.appendStr('Overridden', label='Overridden')[0])
    _menu(o, 'Programsource', 'Program Out', ['live', 'top'], ['Live Scene', 'Program TOP'], 'live')
    o.appendTOP('Programtop', label='Program TOP')
    _menu(o, 'Windowsize', 'Window Size', ['window', 'fill'], ['Window', 'Fill the Monitor'], 'window')
    mon = _number(o, 'appendInt', 'Monitor', 'Display Monitor', 0, 0, 7, True)
    mon.clampMax, mon.max = True, 7
    mon = _number(o, 'appendInt', 'Programmonitor', 'Program Monitor', 0, 0, 7, True)
    mon.clampMax, mon.max = True, 7
    # the project's output: the program renders at it, thumbnails take its aspect, scene TOPs follow Resw / Resh
    # (op.Strukture.par.Resw ...), which the extension writes from Resolution, Aspect and Fit
    _menu(o, 'Resolution', 'Resolution', [n for n, _, _, _ in core['RESOLUTIONS']] + ['custom'],
          [lab for _, lab, _, _ in core['RESOLUTIONS']] + ['Custom'], '1920x1080')
    for name, label, v in (('Customw', 'Custom Width', 1920), ('Customh', 'Custom Height', 1080)):
        p = _number(o, 'appendInt', name, label, v, core['RES_MIN'], 7680, True)
        p.clampMax, p.max = True, core['RES_MAX']
    _menu(o, 'Aspectmode', 'Aspect', [n for n, _, _ in core['ASPECTS']] + ['custom'],
          [lab for _, lab, _ in core['ASPECTS']] + ['Custom'], 'auto')
    _number(o, 'appendFloat', 'Aspectw', 'Custom Aspect W', 16.0, 0.01, 32.0, True)
    _number(o, 'appendFloat', 'Aspecth', 'Custom Aspect H', 9.0, 0.01, 32.0, True)
    _menu(o, 'Fit', 'Fit', [n for n, _ in core['FITS']], [lab for _, lab in core['FITS']], 'fit')
    for name, label, v in (('Resw', 'Output Width', 1920), ('Resh', 'Output Height', 1080)):
        p = _ro(o.appendInt(name, label=label)[0])
        p.default = p.val = v
    p = _ro(o.appendFloat('Aspect', label='Output Aspect (w/h)')[0])
    p.default = p.val = round(16 / 9.0, 6)

    g = c.appendCustomPage('GPU')
    # Control Cook: only the scene COMPs that play, pre-roll or tail cook. Unload GPU: one off screen releases its
    # TOPs' and POPs' memory Unload Delay frames later (Progressive: at most Unload Budget ms a frame)
    _number(g, 'appendToggle', 'Controlcook', 'Control Cook', True)
    _number(g, 'appendToggle', 'Unloadgpu', 'Unload GPU', True)
    d = _number(g, 'appendInt', 'Unloaddelay', 'Unload Delay (frames)', 30, 0, 600, True)
    d.clampMax, d.max = True, 3600
    _menu(g, 'Unloadmethod', 'Unload Method', ['progressive', 'immediate'], ['Progressive', 'Immediate'],
          'progressive')
    b = _number(g, 'appendFloat', 'Unloadbudget', 'Unload Budget (ms)', 1.0, 0.05, 10.0, True)
    b.clampMax, b.max = True, 50.0
    i = _number(g, 'appendInt', 'Gpuindex', 'GPU Index', 0, 0, 7, True)
    i.clampMax, i.max = True, 15
    _number(g, 'appendToggle', 'Gpustrip', 'GPU Strip', True)

    n = c.appendCustomPage('Link')
    _number(n, 'appendToggle', 'Server', 'Server', True)
    port = _number(n, 'appendInt', 'Port', 'Port', 47940, 1024, 65535, True)
    port.clampMax, port.max = True, 65535
    _menu(n, 'Network', 'Network', ['local', 'all'], ['This Computer Only', 'All Adapters'], 'local')
    n.appendStr('Pin', label='PIN')
    n.appendStr('Name', label='Name')

    a = c.appendCustomPage('About')
    v = _ro(a.appendStr('Version', label='Version')[0])
    v.default = v.val = VERSION
    # this component's id in the sidecar folder's manifest (made once; a copy gets its own)
    _ro(a.appendStr('Uuid', label='Id')[0])


CLICKS_DAT = '''# Strukture Timeline: the display's buttons and rows -> the extension (OnHud), which hands them to tl_display.

def onOffToOn(panelValue):
\tparent(2).ext.Timeline.OnHud(panelValue.owner.name, panelValue.owner)
\treturn
'''

DRAGS_DAT = '''# Strukture Timeline: dragging on the show strip (scrub) or a parameter's bar (by hand) -> the extension.

def onValueChange(panelValue, prev):
\to = panelValue.owner
\tif o.panel.lselect.val:
\t\tparent(2).ext.Timeline.OnHud(o.name, o, panelValue.val)
\treturn
'''

HOVERS_DAT = '''# Strukture Timeline: HELP (?) on: the control under the pointer -> its one-line explanation.

def onValueChange(panelValue, prev):
\tparent(2).ext.Timeline.OnHud('hover', panelValue.owner, panelValue.val)
\treturn
'''

FIELDS_DAT = '''# Strukture Timeline: the display's text fields. Enter commits (onTextEditEnd), Esc cancels; the picker's search
# filters as you type.

def onValueChange(comp, value, prevValue):
\tif comp.name == 'pk_q':
\t\tparent(2).ext.Timeline.OnHud('search', comp, value)
\treturn

def onFocus(comp):
\tparent(2).ext.Timeline.OnHud('focus', comp)
\treturn

def onFocusEnd(comp, info):
\tparent(2).ext.Timeline.OnHud('blur', comp)
\treturn

def onTextEdit(comp):
\treturn

def onTextEditEnd(comp, value, prevValue):
\tif comp.name != 'pk_q':
\t\tparent(2).ext.Timeline.OnHud('commit', comp, value)
\treturn
'''

KBD_DAT = '''# Strukture Timeline: keys while the display has focus: Esc closes (picker, picture, help, settings), Space plays
# and pauses the internal clock or the preview (not while a field is typed in).

def onKey(dat, keyInfo):
\tif keyInfo.state and keyInfo.key == 'esc':
\t\tparent(2).ext.Timeline.OnHud('esc')
\telif keyInfo.state and keyInfo.key in ('space', ' '):
\t\tparent(2).ext.Timeline.OnHud('space')
\treturn

def onShortcut(dat, shortcutName, time):
\treturn
'''

ARTNET_DAT = '''# Strukture Timeline: Art-Net packets on Art-Net Port (this DAT listens only while Clock Source is Art-Net).

def onReceive(dat, rowIndex, message, byteData, peer):
\tparent().ext.Timeline.OnArtnet(byteData)
\treturn
'''

CHOPS_DAT = '''# Strukture Timeline: the two Script CHOPs. `live`: the live scene's channels this frame (one row of its table,
# into out1); `sampler`: the index a scene's Animation COMP is read through, every frame of the scene in one cook
# (only while a table is made; one sample, 0, otherwise).

def onSetupParameters(scriptOp):
\treturn

def onPulse(par):
\treturn

def onCook(scriptOp):
\tc = scriptOp.parent(2) if scriptOp.name == 'sampler' else scriptOp.parent()  # (sampler sits in scenes_root)
\ttry:
\t\text = c.ext.Timeline
\texcept AttributeError:  # the extension is (re)starting
\t\text = None
\tscriptOp.clear()
\tscriptOp.isTimeSlice = False
\tif scriptOp.name == 'sampler':
\t\tidx = ext.SamplerIndex() if ext is not None else None
\t\tscriptOp.numSamples = len(idx) if idx is not None else 1
\t\tc = scriptOp.appendChan('index')
\t\tif idx is not None:
\t\t\tc.copyNumpyArray(idx)
\t\treturn
\tnames, row = ext.LiveOut() if ext is not None else ([], None)
\tscriptOp.numSamples = 1
\tfor k, n in enumerate(names):
\t\tscriptOp.appendChan(n)[0] = float(row[k]) if row is not None else 0.0
\treturn
'''

CURVES_DAT = '''# Strukture Timeline: CURVES' plot. The display draws it with numpy (tl_display.curve_image), and cooks this TOP
# only when something in the plot changed.

def onSetupParameters(scriptOp):
\treturn

def onPulse(par):
\treturn

def onCook(scriptOp):
\text = parent(2).ext.Timeline
\tif ext is not None:
\t\text.CurveImage(scriptOp)
\treturn
'''

NOTES = {
    'n_engine': ('ENGINE', 'The extension Timeline (ext) and its pure logic (tl_core), the measured key layout, '
                 'the scenes table, the frame tick, the parameter callbacks and setlist (every song StruKture sent, '
                 'with its scene COMP).'),
    'n_output': ('OUTPUT', 'Each frame the live scene\'s table row goes out through the Script CHOP live, with the '
                 'clock, to out1 (Write Mode Export exports from it). chop_callbacks also feeds scenes_root/sampler, '
                 'which reads a scene\'s keys once, at its bake.'),
    'n_scenes': ('SCENES', 'scenes_root holds per scene its keys (scene_<id>, an Animation COMP), its bindings '
                 '(bind_<id>) and its KEYFRAMES layout and reference curves (extra_<id>). collapsed: the groups shut '
                 'in the display, per scene. scene_templates builds the 2D and 3D scene templates (GENERATE SCENE, '
                 '+ NEW, StruKture\'s new scene COMP; Default Template on the Scenes page).'),
    'n_gpu': ('GPU', 'Control Cook: only the scene COMPs that play, pre-roll or tail cook (a COMP holding one, or inside '
              'one, cooks with it). Unload GPU: Unload Delay frames after a scene COMP goes off screen its TOPs and '
              'POPs give their memory back (OP.unload; locked ones keep theirs), Progressive within Unload Budget ms '
              'a frame or Immediate; a scene that comes back first cancels it. tl_gpu reads the card for the strip '
              '(nvml.dll, else perform_gpu); perform gives frame time, FPS and RAM.'),
    'n_link': ('LINK', 'StruKture\'s TOUCHDESIGNER BRIDGE talks to the Web Server DAT server (Link page: port, network, '
               'PIN); tl_server routes it.'),
    'n_ui': ('UI', 'display is the show display; this component\'s own panel shows it (the node\'s viewer). window '
             'opens it (Open Display, Perform mode F1); tl_display feeds it.'),
    'n_program': ('PROGRAM', 'The live scene\'s picture (or Program TOP) through program_fit, at the output resolution '
                  '(Output page: Resolution, Aspect, Fit; op.Strukture.par.Resw / Resh / Aspect), as this component\'s '
                  'TOP out, and a window with only that picture for the projector.'),
    'n_inputs': ('CLOCK INPUTS', 'Art-Net timecode in (UDP, only while Clock Source is Art-Net) and the audio input '
                 'list for + CREATE LTC INPUT; thumbnails are grabbed through thumb_src.'),
}

REP_DAT = '''# Strukture Timeline: the display's replicators (show strip, set list, live parameters). The extension's
# display (tl_display) shows and places each replica once the scenes change.

def onRemoveReplicant(comp, replicant):
\treplicant.destroy()
\treturn

def onReplicate(comp, allOps, newOps, template, master):
\treturn
'''

DROP_DAT = '''# Strukture Timeline: drops on the display. A COMP dragged from a network, or a .tox file from the file browser,
# dropped on a song's row (the set list, or SETTINGS > SCENES) becomes that song's scene COMP (the extension). A folder
# dropped anywhere on the display becomes Scenes Folder: its .tox files are matched to the songs for review.

def _display():
\ttry:
\t\treturn parent(2).ext.Timeline._display
\texcept AttributeError:  # the extension is (re)starting
\t\treturn None

def onHoverStartGetAccept(comp, info):
\td = _display()
\treturn bool(d is not None and d.drop(comp, info.get('dragItems') or [], False))

def onHoverEnd(comp, info):
\treturn

def onDropGetResults(comp, info):
\td = _display()
\tif d is not None:
\t\td.drop(comp, info.get('dragItems') or [], True)
\treturn {}

def onDragStartGetItems(comp, info):
\treturn []

def onDragEnd(comp, info):
\treturn
'''

_SIDES = {'l': 'leftborder', 'r': 'rightborder', 'b': 'bottomborder', 't': 'topborder'}


def _no_exprs(o):
    """A new panel's Resize / Reposition COMP default to the expression `me`. Every frame the component's own
    parameters change (Scene Time, Position), and TouchDesigner then re-checks every expression on a panel inside it:
    the display keeps none (everything in it is written by tl_display as a constant)."""
    for name in ('resizecomp', 'repocomp'):
        p = getattr(o.par, name, None)
        if p is not None and p.mode != ParMode.CONSTANT:
            p.mode = ParMode.CONSTANT
            p.val = '.'


class _Ui:
    """Builds the display's panels: palette colours, borders and fonts by name; every value a constant."""

    def __init__(self, pal):
        self.pal = pal

    def rgb(self, key):
        h = self.pal.get(key, key).lstrip('#')
        return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))

    def op(self, parent, kind, name, bg=None, bga=1.0, border=None, bord_a=1.0, sides='', inner='', **pars):
        n = sum(1 for x in parent.children if x.isPanel)  # this one's place among its parent's panels
        o = parent.create(kind, name)
        o.nodeX, o.nodeY = (n % 6) * 160, -(n // 6) * 130
        o.viewer = False
        if o.isPanel:
            _no_exprs(o)
        if o.isPanel and 'alignorder' not in pars:
            o.par.alignorder = n  # a laid-out parent orders its children by this (else by name)
        if bg is not None:
            o.par.bgcolorr, o.par.bgcolorg, o.par.bgcolorb = self.rgb(bg)
            o.par.bgalpha = bga
        if border is not None:
            o.par.borderar, o.par.borderag, o.par.borderab = self.rgb(border)
            o.par.borderaalpha = bord_a
            for s in sides:
                setattr(o.par, _SIDES[s], 'bordera')
            for s in inner:
                setattr(o.par, _SIDES[s] + 'i', 'bordera')
        for k, v in pars.items():
            setattr(o.par, k, v)
        return o

    def box(self, parent, name, **kw):
        kw.setdefault('hmode', 'fill')
        kw.setdefault('vmode', 'fill')
        return self.op(parent, containerCOMP, name, **kw)

    def text(self, parent, name, text='', size=12, mono=False, weight='Regular', fg='t2', **kw):
        p = {'font': 'PT Mono' if mono else 'Open Sans'}
        if not mono:
            p['typeface'] = weight
        p.update(fontsizeunits='panelunits', fontsize=size, text=text, alignx='left', aligny='center',
                 clickthrough=True, wordwrap=False, hmode='fill', vmode='fill')
        p.update(kw)
        o = self.op(parent, textCOMP, name, **p)
        o.par.fontcolorr, o.par.fontcolorg, o.par.fontcolorb = self.rgb(fg)
        auto = o.par.callbacks.eval()  # a new Text COMP makes itself a callbacks DAT: these need none
        o.par.callbacks = ''
        if auto is not None:
            auto.destroy()
        return o

    def chip(self, parent, name, text, w, h, fg, **kw):
        kw.setdefault('border', fg)
        kw.setdefault('bord_a', 0.4)
        kw.setdefault('sides', 'lrbt')
        for k, v in (('hmode', 'fixed'), ('vmode', 'fixed'), ('w', w), ('h', h), ('alignx', 'center')):
            kw.setdefault(k, v)
        return self.text(parent, name, text, 9, weight='Bold', fg=fg, **kw)

    def button(self, parent, name, text, w, h, **kw):
        for k, v in (('bg', 'control'), ('border', 'cborder'), ('bord_a', 1.0), ('clickthrough', False),
                     ('cursor', 'linkselect')):
            kw.setdefault(k, v)
        if not w:
            kw.setdefault('hmode', 'fill')
        return self.chip(parent, name, text, w, h, 't2', **kw)

    def field(self, parent, name, w, password=False, continuous=False, placeholder=''):
        """A typed field: Enter commits, Esc cancels (the display's field_callbacks)."""
        kw = {'hmode': 'fixed', 'w': w} if w else {'hmode': 'fill'}
        o = self.text(parent, name, '', 12, mono=True, fg='t1', bg='canvas', border='cborder', sides='lrbt',
                      vmode='fixed', h=24, textpaddingl=8, clickthrough=False, cursor='ibeam',
                      editmode='editablecontinuous' if continuous else 'editable', **kw)
        if password:
            o.par.type = 'password'
        if placeholder:
            o.par.placeholdertext = placeholder
        o.par.callbacks = o.relativePath(self.fields)
        return o


def _replicator(ui, box, name, template, master, cb):
    rep = ui.op(box, replicatorCOMP, name)
    auto = rep.par.callbacks.eval()
    rep.par.callbacks = rep.relativePath(cb)
    if auto is not None and auto != cb:
        auto.destroy()
    rep.par.template = rep.relativePath(template)
    rep.par.master = master.name
    rep.par.opprefix = name.split('_')[0]
    return rep


def _display(c, pal, schema, tabs, scene_rows, pick_rows, button_w, rows, cv_rows, rv_rows=16, split=None, cells=()):
    """The `display` panel (the Show HUD and every control of the component) and the `window` that opens it.
    tl_display fills it; its SETTINGS_UI (schema) lays out the SETTINGS rows."""
    ui = _Ui(pal)
    d = _place(c.create(containerCOMP, 'display'), 200, -800,
               'the show display: live and next scene, clock, strip, set list, live parameters, settings (tl_display)')
    _no_exprs(d)
    d.par.w, d.par.h = 1280, 760  # every panel inside follows these (fill and anchors): set them to the screen's size
    d.par.hmode, d.par.vmode = 'fill', 'fill'  # and it fills the component, whose own panel it is
    d.par.bgcolorr, d.par.bgcolorg, d.par.bgcolorb = ui.rgb('panel')
    d.par.bgalpha = 1.0
    d.par.align = 'verttb'
    fcb = _code(d, textDAT, 'field_callbacks', FIELDS_DAT, 600, -1450, 'the text fields -> the extension')
    ui.fields = fcb
    dcb = _code(d, textDAT, 'drop_callbacks', DROP_DAT, 800, -1450, 'a COMP or .tox dropped on a song row')
    dcb.viewer = False

    bar = ui.box(d, 'bar', vmode='fixed', h=26, bg='bar', border='barline', sides='b', align='horizlr',
                 marginl=10, marginr=6, spacing=8, justifyv='center')
    ui.text(bar, 'bar_l', 'Strukture Timeline', 11, mono=True, fg='bartext', vmode='fill')
    ui.text(bar, 'bar_r', '', 11, mono=True, fg='bartext', hmode='fixed', w=380, vmode='fill', alignx='right')
    ui.button(bar, 'perf_btn', 'PERFORM', 96, 20)
    ui.button(bar, 'help_btn', '?', 26, 20)
    ui.button(bar, 'cv_btn', 'CURVES', 84, 20)
    ui.button(bar, 'set_btn', 'SETTINGS', 104, 20)

    top = ui.box(d, 'top', vfillweight=1.15, align='horizlr', marginl=14, marginr=14, margint=12, marginb=12,
                 spacing=18)
    live = ui.box(top, 'live', hfillweight=1.25, align='verttb', spacing=8)
    head = ui.box(live, 'live_head', vmode='fixed', h=26, align='horizlr', spacing=10, justifyv='center')
    ui.chip(head, 'live_chip', 'LIVE', 72, 18, 'th', bg='control', border=None)
    ui.text(head, 'live_name', 'Nothing live', 18, weight='Bold', fg='th', vmode='fill')
    ui.text(head, 'live_time', '', 14, mono=True, fg='t3', hmode='fixed', w=170, vmode='fill', alignx='right')
    ui.button(head, 'end_pv', 'END PREVIEW', 112, 24, display=False)
    pic = ui.box(live, 'live_pic', bg='black', topfill='best', crop='on')
    ui.text(pic, 'live_none', 'No picture: give the scene COMP an Out TOP, or set Output TOP (SETTINGS › SCENES).',
            12, fg='th', hmode='anchors', vmode='anchors', alignx='center', display=False)
    ui.button(pic, 'expand', 'EXPAND', 76, 24, hmode='anchors', leftanchor=1, leftoffset=-88, rightanchor=1,
              rightoffset=-12, vmode='anchors', bottomanchor=1, bottomoffset=-36, topanchor=1, topoffset=-12,
              layer=1, display=False)
    prog = ui.box(live, 'live_prog', vmode='fixed', h=4, bg='border')
    ui.box(prog, 'live_prog_fill', bg='acc', hmode='anchors', leftanchor=0, rightanchor=0, vmode='anchors')

    clk = ui.box(top, 'clk', align='verttb', spacing=7)
    src = ui.box(clk, 'clk_src', vmode='fixed', h=24, align='horizlr', spacing=5, justifyv='center')
    for name, label in (('timecode', 'LTC / MTC'), ('artnet', 'ART-NET'), ('internal', 'INTERNAL'),
                        ('project', 'PROJECT'), ('chop', 'CHOP')):
        ui.button(src, 'src_' + name, label, button_w(label) - 6, 22)
    ui.text(src, 'clk_lat', '', 11, mono=True, fg='t3', vmode='fill', alignx='right')
    ch = ui.box(clk, 'clk_head', vmode='fixed', h=22, align='horizlr', spacing=10, justifyv='center')
    ui.text(ch, 'clk_label', 'LTC', 10, weight='Bold', fg='th', vmode='fill')
    ui.chip(ch, 'clk_chip', 'LOST', 90, 20, 'err')
    ui.text(ch, 'clk_drop', '', 11, mono=True, fg='t3', hmode='fixed', w=260, vmode='fill', alignx='right')
    ui.text(ch, 'clk_dot', '●', 16, mono=True, fg='err', hmode='fixed', w=16, vmode='fill', alignx='center')
    tp = ui.box(clk, 'clk_tp', vmode='fixed', h=24, align='horizlr', spacing=5, justifyv='center')
    for name, label, w in (('tp_play', 'PLAY', 56), ('tp_pause', 'PAUSE', 58), ('tp_stop', 'STOP', 56),
                           ('tp_loop', 'LOOP SCENE', 88), ('tp_go', 'GO FROM SCENE', 126)):
        ui.button(tp, name, label, w, 22)
    ui.text(tp, 'tp_pos', '', 11, mono=True, fg='t3', vmode='fill', alignx='right')
    ui.text(clk, 'clk_tc', '--:--:--:--', 400, mono=True, fg='t1', scaletofit='always')
    ui.text(clk, 'clk_warn', '', 11, weight='SemiBold', fg='warn', vmode='fixed', h=18, display=False,
            clickthrough=False)
    nx = ui.box(clk, 'clk_next', vmode='fixed', h=96, align='verttb', spacing=6, margint=10, border='border',
                sides='t')
    ui.text(nx, 'next_label', 'NEXT', 10, weight='Bold', fg='th', vmode='fixed', h=14)
    body = ui.box(nx, 'next_body', align='horizlr', spacing=12)
    ui.box(body, 'next_pic', hmode='fixed', w=124, bg='black', topfill='best')
    txt = ui.box(body, 'next_txt', align='verttb', spacing=2, justifyv='center')
    ui.text(txt, 'next_name', 'Nothing next', 15, weight='Bold', fg='th', vmode='fixed', h=24)
    ui.text(txt, 'next_meta', '', 12, mono=True, fg='t3', vmode='fixed', h=20)
    ui.text(clk, 'clk_stamp', '', 11, mono=True, fg='tm', vmode='fixed', h=18)

    cb = _code(d, textDAT, 'rep_callbacks', REP_DAT, 0, -1300, 'the replicators\' callbacks')
    cb.viewer = False

    strip = ui.box(d, 'strip', vmode='fixed', h=46, bg='canvas', border='border', sides='tb', crop='on')
    blk = ui.box(strip, 'blk_m', bg='header', border='acc', hmode='anchors', leftanchor=0, rightanchor=0.1,
                 leftoffset=1, rightoffset=-1, vmode='anchors', bottomanchor=0, bottomoffset=7, topanchor=1,
                 topoffset=-7, topfill='outside', opacity=0.8, display=False, clickthrough=True)
    ui.text(blk, 'b_lbl', '', 10, mono=True, fg='white', hmode='anchors', vmode='anchors', aligny='bottom',
            textpaddingl=5, textpaddingb=3, dropshadow=True)
    _replicator(ui, strip, 'blk_rep', c.op('scenes'), blk, cb).name = 'strip_rep'
    ui.box(strip, 'ph', bg='acc', hmode='anchors', leftanchor=0, rightanchor=0, leftoffset=-1, rightoffset=1,
           vmode='anchors', layer=5, display=False, clickthrough=True)
    ui.text(strip, 'strip_none', 'No scenes yet: bake them from StruKture (TOUCHDESIGNER BRIDGE).', 12, fg='th',
            hmode='anchors', vmode='anchors', alignx='center', display=False)
    ui.box(strip, 'strip_hit', hmode='anchors', vmode='anchors', layer=6, bga=0.0, cursor='cross')

    bottom = ui.box(d, 'bottom', align='horizlr')
    sl = ui.box(bottom, 'sl', align='verttb', border='border', sides='r', crop='on')
    slh = ui.box(sl, 'sl_head', vmode='fixed', h=34, align='horizlr', marginl=12, marginr=10, spacing=8,
                 justifyv='center', border='border', sides='b', alignorder=-1)
    ui.text(slh, 'sl_label', 'SET LIST', 10, weight='Bold', fg='th', vmode='fill')
    ui.button(slh, 'sl_folder', 'ADD SCENES FROM FOLDER', 196, 24)
    slrows = _place(d.create(tableDAT, 'sl_rows'), 800, -1300, 'the set list\'s rows: every song (tl_display)')
    slrows.clear()
    slrows.appendRow(['id'])
    slrows.viewer = False
    row = ui.box(sl, 'row_m', vmode='fixed', h=38, align='horizlr', marginl=12, marginr=10, spacing=8,
                 justifyv='center', bg='panel', border='acc', display=False, cursor='linkselect')
    row.par.borderbr, row.par.borderbg, row.par.borderbb = ui.rgb('border')
    row.par.bottomborder = 'borderb'
    ui.text(row, 'r_n', '', 11, mono=True, fg='th', hmode='fixed', w=22, vmode='fill')
    ui.box(row, 'r_pic', hmode='fixed', w=48, vmode='fixed', h=27, bg='black', topfill='outside', clickthrough=True)
    ui.text(row, 'r_name', '', 13, weight='Bold', fg='t2', vmode='fill')
    ui.text(row, 'r_tc', '', 12, mono=True, fg='t3', hmode='fixed', w=98, vmode='fill', alignx='right')
    ui.text(row, 'r_mem', '', 11, mono=True, fg='t3', hmode='fixed', w=62, vmode='fill', alignx='right')
    ui.chip(row, 'r_state', '', 78, 18, 'ok')
    ui.button(row, 'r_new', '+ NEW', 60, 22, display=False)
    ui.button(row, 'r_go', 'GO', 44, 22)
    ui.button(row, 'r_thumb', 'THUMB', 72, 22)
    _replicator(ui, sl, 'row_rep', slrows, row, cb)
    ui.text(sl, 'sl_none', 'The set list shows here once StruKture connects (TOUCHDESIGNER BRIDGE).', 12, fg='th',
            vmode='fixed', h=40, textpaddingl=12, alignorder=1e9, display=False)

    lp = ui.box(bottom, 'lp', align='verttb')
    lh = ui.box(lp, 'lp_head', vmode='fixed', h=34, align='horizlr', marginl=12, marginr=12, spacing=10,
                justifyv='center', border='border', sides='b', alignorder=-1)
    ui.text(lh, 'lp_label', 'LIVE PARAMETERS', 10, weight='Bold', fg='th', vmode='fill')
    ui.button(lh, 'sel_close', 'CLOSE', 70, 24, display=False)
    ui.button(lh, 'back', 'BACK TO TIMELINE', 150, 24)
    card = ui.box(lp, 'card', vmode='fixed', h=150, align='horizlr', marginl=12, marginr=12, margint=10, marginb=10,
                  spacing=14, justifyv='top', alignorder=0.5, display=False, border='border', sides='b')
    ui.box(card, 'card_pic', hmode='fixed', w=200, vmode='fixed', h=112, bg='black', topfill='best',
           clickthrough=True)
    side = ui.box(card, 'card_side', align='verttb', spacing=6)
    ui.text(side, 'card_txt', '', 11, mono=True, fg='t2', aligny='top', clickthrough=True, type='multiline')
    cbt = ui.box(side, 'card_btns', vmode='fixed', h=26, align='horizlr', spacing=6)
    ui.button(cbt, 'card_go', 'GO FROM SCENE', 120, 24)
    ui.button(cbt, 'card_pv', 'PREVIEW', 80, 24)
    ui.button(cbt, 'card_thumb', 'THUMB', 110, 24)
    for k in range(rows):  # the parameter list: a fixed pool (tl_display fills, shows and pages it)
        _param_row(ui, lp, 'ch%d' % k, 1 + k, live=True)
    pg = ui.box(lp, 'lp_pg', vmode='fixed', h=26, align='horizlr', marginl=12, marginr=12, spacing=8,
                justifyv='center', alignorder=1e6, display=False)
    ui.button(pg, 'lp_prev', '‹', 30, 20)
    ui.text(pg, 'lp_info', '', 11, mono=True, fg='tm', vmode='fill', alignx='center')
    ui.button(pg, 'lp_next', '›', 30, 20)
    ui.text(lp, 'lp_none', 'Nothing live.', 12, fg='th', vmode='fixed', h=40, textpaddingl=12, alignorder=1e6 + 1,
            display=False)

    # the GPU strip: a cell per figure (label, value, a bar along its foot); tl_display writes the cells that changed
    gs = ui.box(d, 'gpu_strip', vmode='fixed', h=28, bg='deep', border='border', sides='t', align='horizlr',
                spacing=1)
    for key, label, weight in cells:
        cell = ui.box(gs, 'g_' + key, hfillweight=weight, bg='panel', cursor='linkselect' if key == 'drops'
                      else 'arrow')
        ui.text(cell, 'g_%s_l' % key, label, 8, weight='Bold', fg='th', hmode='fixed', w=46, x=8, tracking=0.16)
        ui.text(cell, 'g_%s_v' % key, 'n/a', 12, weight='Bold', fg='t1', hmode='anchors', leftanchor=0,
                rightanchor=1, leftoffset=58, rightoffset=-6, vmode='anchors')
        ui.box(cell, 'g_%s_b' % key, bg='info', hmode='anchors', leftanchor=0, rightanchor=0, vmode='fixed', h=2,
               layer=2, clickthrough=True)

    st = ui.box(d, 'status', vmode='fixed', h=30, bg='statusbg', border='statusline', sides='t', align='horizlr',
                marginl=12, marginr=12, spacing=8, justifyv='center', display=False)
    ui.text(st, 'status_dot', '●', 14, mono=True, fg='warn', hmode='fixed', w=16, vmode='fill',
            alignx='center')
    ui.text(st, 'status_text', '', 12, weight='SemiBold', fg='warn', vmode='fill')

    ex = ui.box(d, 'expanded', alignallow='ignore', hmode='anchors', vmode='anchors', bg='black', topfill='best',
                layer=10, display=False)
    ui.button(ex, 'collapse', 'BACK', 76, 24, hmode='anchors', leftanchor=1, leftoffset=-88, rightanchor=1,
              rightoffset=-12, vmode='anchors', bottomanchor=1, bottomoffset=-36, topanchor=1, topoffset=-12,
              layer=1)

    _settings_panel(ui, d, schema, tabs, scene_rows, button_w, split or {})
    _curves_panel(ui, d, cv_rows)
    _review_panel(ui, d, rv_rows)
    _gen_panel(ui, d)
    _ask_panel(ui, d)
    _picker_panel(ui, d, pick_rows)
    songs = [x for x in d.findChildren(type=containerCOMP) if x.name.startswith('sc_') and x.name[3:].isdigit()]
    for o in [row] + songs + [d]:
        # a COMP or .tox dropped on a song row (its controls pass it up), a folder anywhere (the display) ->
        # tl_display.drop
        o.par.drop = 'usecallbacks'
        o.par.dragdropcallbacks = o.relativePath(dcb)
    hb = ui.box(d, 'helpbar', alignallow='ignore', hmode='anchors', vmode='anchors', bottomanchor=0, topanchor=0,
                topoffset=30, layer=15, bg='pv', border='info', sides='t', align='horizlr', marginl=12, marginr=12,
                justifyv='center', display=False, clickthrough=True)
    ui.text(hb, 'help_text', '', 12, weight='SemiBold', fg='info', vmode='fill')

    # the live picture: the live scene's TOP, fitted to the block (only cooks while the display draws it)
    sel = _place(d.create(selectTOP, 'live_sel'), 400, -1300, 'the live scene\'s picture (tl_display sets it)')
    sel.par.top = ''
    sel.viewer = False
    fit = _place(d.create(fitTOP, 'live_fit'), 600, -1300, 'the live picture at the output\'s aspect (the extension '
                 'sets its size and fit)')
    fit.viewer = False
    fit.inputConnectors[0].connect(sel)
    fit.par.outputresolution = 'custom'
    fit.par.resolutionw, fit.par.resolutionh = 1280, 720
    fit.par.fit = 'fitbest'
    gsel = _place(d.create(selectTOP, 'gen_sel'), 1000, -1600, 'GENERATE SCENE: the new scene\'s picture (only while '
                  'its popup shows it)')
    gsel.par.top = ''
    gsel.viewer = False
    gpic = d.op('gen/gen_body/gen_right/gen_pic')
    gpic.par.top = gpic.relativePath(gsel)
    th = _place(d.create(baseCOMP, 'thumbs'), 800, -1300, 'one Movie File In per scene thumbnail (tl_display)')
    th.viewer = False

    clicks = _code(d, panelexecuteDAT, 'clicks', CLICKS_DAT, 0, -1450, 'buttons and rows -> the extension (OnHud)')
    clicks.par.panels = ''  # tl_display lists every control (the replicas' too)
    clicks.par.panelvalue = 'lselect'
    clicks.par.offtoon = True
    drags = _code(d, panelexecuteDAT, 'drags', DRAGS_DAT, 0, -1600, 'strip scrub and parameter bars -> the extension')
    drags.par.panels = ''
    drags.par.panelvalue = 'u'
    drags.par.valuechange = True
    hovers = _code(d, panelexecuteDAT, 'hovers', HOVERS_DAT, 200, -1600, 'HELP: the control under the pointer')
    hovers.par.panels = ''
    hovers.par.panelvalue = 'inside'
    hovers.par.valuechange = True
    hovers.par.active = False
    kbd = _place(d.create(keyboardinDAT, 'kbd'), 200, -1450, 'Esc and Space while the display has focus')
    kbd.par.panels = kbd.relativePath(d)
    kcb = kbd.par.callbacks.eval()
    if kcb is not None:
        kcb.text = KBD_DAT
        _place(kcb, 400, -1450)
    else:
        kbd.par.callbacks = kbd.relativePath(_code(d, textDAT, 'kbd_callbacks', KBD_DAT, 400, -1450))

    w = c.op('window')
    if w is None:
        w = _place(c.create(windowCOMP, 'window'), 400, -800, 'Open Display opens the display in this window')
        w.par.title = 'Strukture Timeline'
        w.par.size = 'automatic'
        w.par.closeescape = False  # Esc closes the display's picker, picture, settings; Shift+Esc the window
    w.par.winop = w.relativePath(d)
    return d


def _param_row(ui, parent, name, order, live):
    """One row of a parameter list (KEYFRAMES' groups): indent, colour, twisty, name; the live list adds the bar,
    value, state and BACK, CURVES' list a grade."""
    row = ui.box(parent, name, vmode='fixed', h=26 if live else 24, align='horizlr', marginl=8, marginr=12, spacing=6,
                 justifyv='center', border='border', sides='b', display=False, alignorder=order,
                 cursor='linkselect' if not live else 'arrow', bg='panel')
    ui.box(row, 'c_ind', hmode='fixed', w=2, clickthrough=True, bga=0.0)
    ui.box(row, 'c_sw', hmode='fixed', w=4, vmode='fixed', h=14, bg='border', clickthrough=True)
    ui.text(row, 'c_tw', '', 13, mono=True, fg='t3', hmode='fixed', w=16, vmode='fill', alignx='center',
            clickthrough=False, cursor='linkselect')
    hlp = row.create(textDAT, 'c_help')
    hlp.nodeX, hlp.nodeY, hlp.viewer = 0, -400, False
    if not live:
        ui.text(row, 'c_name', '', 12, mono=True, fg='t2', vmode='fill', clickthrough=True)
        ui.text(row, 'c_g', '', 10, weight='Bold', fg='th', hmode='fixed', w=64, vmode='fill', alignx='right',
                clickthrough=True)
        return row
    ui.text(row, 'c_name', '', 12, mono=True, fg='t2', hmode='fixed', w=230, vmode='fill', clickthrough=False,
            cursor='linkselect', helpdat='c_help')
    cbar = ui.box(row, 'c_bar', cursor='arrowLeftRight')
    trk = ui.box(cbar, 'c_trk', bg='border', hmode='anchors', leftanchor=0, rightanchor=1, vmode='anchors',
                 bottomanchor=0.5, bottomoffset=-3, topanchor=0.5, topoffset=3, clickthrough=True)
    ui.box(trk, 'c_fill', bg='info', hmode='anchors', leftanchor=0, rightanchor=0, vmode='anchors', clickthrough=True)
    ui.text(row, 'c_val', '', 12, mono=True, fg='t2', hmode='fixed', w=64, vmode='fill', alignx='right')
    ui.chip(row, 'c_state', '', 80, 18, 'ok')
    ui.button(row, 'c_back', 'BACK', 44, 20, display=False)
    return row


def _curves_panel(ui, d, cv_rows):
    """CURVES: over the scene's time, per parameter (or a group's), StruKture's reference, TouchDesigner's keys and
    the recorded value; the plot is the Script TOP cv_top (tl_display draws it)."""
    cv = ui.box(d, 'curves', alignallow='ignore', hmode='anchors', vmode='anchors', bottomanchor=0, bottomoffset=30,
                topanchor=1, topoffset=-26, layer=8, bg='panel', align='verttb', display=False)
    hd = ui.box(cv, 'cv_head', vmode='fixed', h=42, align='horizlr', marginl=14, marginr=14, spacing=6,
                justifyv='center', border='border', sides='b', bg='header')
    ui.text(hd, 'cv_title', 'CURVES', 11, weight='Bold', fg='t1', vmode='fill')
    for name, label, w in (('cv_zout', '−', 30), ('cv_zin', '+', 30), ('cv_left', '‹', 30), ('cv_right', '›', 30),
                           ('cv_fit', 'FIT', 50), ('cv_follow', 'FOLLOW', 76), ('cv_close', 'CLOSE', 80)):
        ui.button(hd, name, label, w, 26)
    body = ui.box(cv, 'cv_body', align='horizlr')
    lst = ui.box(body, 'cv_list', hmode='fixed', w=380, align='verttb', border='border', sides='r', crop='on')
    for k in range(cv_rows):
        _param_row(ui, lst, 'cv%d' % k, k, live=False)
    pg = ui.box(lst, 'cv_pg', vmode='fixed', h=26, align='horizlr', marginl=12, marginr=12, spacing=8,
                justifyv='center', alignorder=1e6, display=False)
    ui.button(pg, 'cv_prev', '‹', 30, 20)
    ui.text(pg, 'cv_info', '', 11, mono=True, fg='tm', vmode='fill', alignx='center')
    ui.button(pg, 'cv_next', '›', 30, 20)
    right = ui.box(body, 'cv_right', align='verttb', marginl=14, marginr=14, margint=10, marginb=8, spacing=6)
    leg = ui.box(right, 'cv_leg', vmode='fixed', h=20, align='horizlr', spacing=18, justifyv='center')
    ui.text(leg, 'cv_l_ref', 'REFERENCE (StruKture)', 10, weight='Bold', fg='tm', hmode='fixed', w=250, vmode='fill')
    ui.text(leg, 'cv_l_keys', 'TD KEYS (what plays)', 10, weight='Bold', fg='info', hmode='fixed', w=170,
            vmode='fill')
    ui.text(leg, 'cv_l_act', 'ACTUAL', 10, weight='Bold', fg='acc', hmode='fixed', w=200, vmode='fill')
    plot = ui.box(right, 'cv_plot', bg='canvas', border='border', sides='lrtb', top='cv_top', topfill='fill')
    ui.box(plot, 'cv_ph', bg='white', hmode='anchors', leftanchor=0, rightanchor=0, leftoffset=-1, rightoffset=0,
           vmode='anchors', layer=5, display=False, clickthrough=True)
    ui.text(plot, 'cv_hi', '', 10, mono=True, fg='tm', hmode='anchors', vmode='anchors', aligny='top',
            textpaddingl=6, textpaddingt=4, clickthrough=True, layer=4)
    ui.text(plot, 'cv_lo', '', 10, mono=True, fg='tm', hmode='anchors', vmode='anchors', aligny='bottom',
            textpaddingl=6, textpaddingb=4, clickthrough=True, layer=4)
    ui.text(plot, 'cv_none', '', 12, fg='th', hmode='anchors', vmode='anchors', alignx='center', display=False,
            layer=6)
    tl = ui.box(right, 'cv_time', vmode='fixed', h=16, align='horizlr')
    ui.text(tl, 'cv_t0', '', 10, mono=True, fg='tm', vmode='fill')
    ui.text(tl, 'cv_t1', '', 10, mono=True, fg='tm', vmode='fill', alignx='right')
    ui.text(right, 'cv_d1', '', 11, mono=True, fg='th', vmode='fixed', h=18)
    ui.text(right, 'cv_d2', '', 11, mono=True, fg='th', vmode='fixed', h=18)
    top = _place(d.create(scriptTOP, 'cv_top'), 1000, -1300, 'CURVES\' plot: cooks only when CURVES asks')
    top.viewer = False
    auto = top.par.callbacks.eval()
    cb = _code(d, textDAT, 'cv_draw', CURVES_DAT, 1000, -1450, 'CURVES\' plot -> the extension (CurveImage)')
    cb.viewer = False
    top.par.callbacks = top.relativePath(cb)
    if auto is not None and auto != cb:
        auto.destroy()
    plot.par.top = plot.relativePath(top)
    return cv


def _section(c, name, title, body, ops, color, pad=40):
    """An annotate around `ops` in c's network: a labelled section (title, a line or two of what it holds)."""
    old = c.op(name)
    if old is not None:
        old.destroy()
    ops = [o for o in ops if o is not None]
    if not ops:
        return None
    x0 = min(o.nodeX for o in ops) - pad
    y0 = min(o.nodeY for o in ops) - pad
    x1 = max(o.nodeX + o.nodeWidth for o in ops) + pad
    lines = 1 + len(body) // max(20, int((x1 - x0) / 7))
    y1 = max(o.nodeY + o.nodeHeight for o in ops) + pad + 34 + 16 * lines
    a = c.create(annotateCOMP, name)
    a.name = name  # (TouchDesigner names a new annotate annotateN whatever create() was given)
    a.par.Titletext, a.par.Bodytext = title, body
    a.par.Backcolorr, a.par.Backcolorg, a.par.Backcolorb = color
    a.par.Backcoloralpha = 0.55
    a.par.Bodyfontsize = 11
    a.nodeX, a.nodeY, a.nodeWidth, a.nodeHeight = x0, y0, x1 - x0, y1 - y0
    return a


LAYOUT = {  # the component's network: (x, y) per operator, in labelled sections (NOTES)
    'ext': (-1100, 420), 'tl_core': (-900, 420), 'key_meta': (-700, 420), 'scenes': (-500, 420),
    'frame': (-1100, 240), 'own_pars': (-900, 240), 'watch': (-700, 240),
    'scenes_root': (-180, 420), 'collapsed': (20, 420), 'scene_templates': (220, 420), 'setlist': (-500, 240),
    'live': (-1100, -40), 'clock': (-1100, -200), 'merge': (-900, -120), 'out1': (-700, -120),
    'export_map': (-700, -300), 'chop_callbacks': (-1100, -380),
    'tl_display': (-180, -60), 'display': (20, -60), 'window': (240, -60),
    'program_sel': (-180, -380), 'program_fit': (20, -380), 'program': (220, -380), 'program_window': (420, -380),
    'tl_gpu': (520, 420), 'perform': (720, 420), 'perform_gpu': (920, 420),
    'tl_server': (-1100, -660), 'server': (-900, -660),
    'artnet': (-460, -660), 'artnet_callbacks': (-260, -660), 'audio_devices': (-60, -660),
    'thumb_src': (140, -660), 'thumb_fit': (340, -660),
}
SECTIONS = (  # annotate name, its NOTES key, its operators, its colour
    ('n_engine', ('ext', 'tl_core', 'key_meta', 'scenes', 'frame', 'own_pars', 'watch', 'setlist'),
     (0.20, 0.26, 0.34)),
    ('n_scenes', ('scenes_root', 'collapsed', 'scene_templates'), (0.22, 0.30, 0.24)),
    ('n_gpu', ('tl_gpu', 'perform', 'perform_gpu'), (0.24, 0.30, 0.20)),
    ('n_output', ('live', 'clock', 'merge', 'out1', 'export_map', 'chop_callbacks'), (0.30, 0.24, 0.32)),
    ('n_ui', ('tl_display', 'display', 'window'), (0.34, 0.20, 0.27)),
    ('n_program', ('program_sel', 'program_fit', 'program', 'program_window'), (0.30, 0.28, 0.20)),
    ('n_link', ('tl_server', 'server'), (0.20, 0.30, 0.32)),
    ('n_inputs', ('artnet', 'artnet_callbacks', 'audio_devices', 'thumb_src', 'thumb_fit'), (0.26, 0.26, 0.26)),
)


def _organize(c):
    """Every operator of the component in its place, each section labelled (an annotate)."""
    for name, (x, y) in LAYOUT.items():
        o = c.op(name)
        if o is not None:
            o.nodeX, o.nodeY = x, y
    for name, members, color in SECTIONS:
        title, body = NOTES[name]
        _section(c, name, title, body, [c.op(m) for m in members], color)
    d = c.op('display')
    if d is not None:
        dats = [o for o in d.children if not o.isPanel and o.type != 'annotate']
        for k, o in enumerate(sorted(dats, key=lambda x: x.name)):
            o.nodeX, o.nodeY = (k % 6) * 200, -600 - (k // 6) * 160
        _section(d, 'n_panels', 'PANELS', 'The display\'s panels, top to bottom: bar, live and clock blocks (top), show '
                 'strip, set list (its MEM column: each scene COMP\'s GPU memory, coloured by its state) and parameter '
                 'list (bottom), the GPU strip (gpu_strip: card, LOAD, VRAM, TEMP, POWER, FRAME, FPS, RAM, DROPS; '
                 'click DROPS to reset), status; settings, curves, GENERATE SCENE (gen), picker, helpbar cover them '
                 'when open. tl_display writes every value, each only when it changed.',
                 [o for o in d.children if o.isPanel], (0.20, 0.26, 0.34))
        _section(d, 'n_feeds', 'CALLBACKS AND PICTURES', 'Clicks, drags, hovers, keys and fields go to the extension\'s '
                 'OnHud; drop_callbacks takes a COMP or .tox dropped on a song row; sl_rows lists the set list\'s '
                 'songs; live_sel and live_fit fit the live picture (at the output\'s aspect); thumbs holds the '
                 'thumbnails; cv_top is CURVES\' plot; gen_sel shows a scene GENERATE SCENE just made (only while '
                 'its popup is open).', dats, (0.30, 0.24, 0.32))
    root = c.op('scenes_root')
    if root is not None and root.op('n_scenes') is None:
        a = root.create(annotateCOMP, 'n_scenes')
        a.name = 'n_scenes'
        a.par.Titletext = 'SCENES (made by the bakes)'
        a.par.Bodytext = ('Per scene, a row: scene_<id> (its keys, an Animation COMP), bind_<id> (channel -> operator, '
                          'parameter) and extra_<id> (its KEYFRAMES layout and reference curves). sampler reads a '
                          'scene\'s keys into its table once, at the bake. Bake again from StruKture rather than '
                          'editing them.')
        a.par.Backcolorr, a.par.Backcolorg, a.par.Backcolorb = 0.22, 0.30, 0.24
        a.par.Backcoloralpha = 0.55
        a.nodeX, a.nodeY, a.nodeWidth, a.nodeHeight = -40, 120, 640, 110


def _settings_panel(ui, d, schema, tabs, scene_rows, button_w, split):
    """SETTINGS: a tab per page of the schema, a row per setting (tl_display.SETTINGS_UI); a tab in `split` in two
    columns, the second from that row on."""
    sv = ui.box(d, 'settings', alignallow='ignore', hmode='anchors', vmode='anchors', bottomanchor=0, bottomoffset=30,
                topanchor=1, topoffset=-26, layer=8, bg='panel', align='verttb', display=False)
    tb = ui.box(sv, 'set_tabs', vmode='fixed', h=42, align='horizlr', marginl=14, marginr=14, spacing=8,
                justifyv='center', border='border', sides='b', bg='header')
    for key, label in tabs:
        ui.button(tb, 'tab_' + key, label, 92, 26)
    ui.text(tb, 'set_title', 'SETTINGS', 10, weight='Bold', fg='th', vmode='fill', alignx='right')
    ui.button(tb, 'set_gen', 'GENERATE SCENE', 150, 26)
    ui.button(tb, 'set_close', 'CLOSE', 80, 26)
    body = ui.box(sv, 'set_body')
    for key, _ in tabs:
        two = key in ('clock', 'scenes', 'gpu') or key in split
        page = ui.box(body, 'set_' + key, align='horizlr' if two else 'verttb', marginl=16, marginr=16,
                      margint=12, marginb=12, spacing=16, display=key == 'clock')
        rows = ui.box(page, 'set_%s_rows' % key, align='verttb', spacing=4,
                      hfillweight=1.5 if key in ('clock', 'gpu') else 1.25 if key in split else 1.0) if two else page
        for r in schema[key]:
            if r[0] == split.get(key):
                rows = ui.box(page, 'set_%s_rows2' % key, align='verttb', spacing=4)
            _setting_row(ui, rows, r, button_w)
        if key == 'gpu':
            rd = ui.box(page, 'set_gpu_readout', align='verttb', spacing=6, bg='canvas', border='border',
                        sides='lrtb', marginl=14, marginr=14, margint=12, marginb=12)
            ui.text(rd, 's_gpu_readout_l', 'SCENE COMPS: STATE AND GPU MEMORY', 10, weight='Bold', fg='th',
                    vmode='fixed', h=18)
            ui.text(rd, 's_gpu_readout', '', 12, mono=True, fg='t2', aligny='top', type='multiline')
        if key == 'clock':
            rd = ui.box(page, 'set_readout', align='verttb', spacing=6, bg='canvas', border='border', sides='lrtb',
                        marginl=14, marginr=14, margint=12, marginb=12)
            ui.text(rd, 's_readout_l', 'LIVE READOUT OF THE SOURCE', 10, weight='Bold', fg='th', vmode='fixed', h=18)
            ui.text(rd, 's_readout', '', 13, mono=True, fg='t2', aligny='top', type='multiline')
        if key == 'scenes':
            lst = ui.box(page, 'set_scenes_list', align='verttb', spacing=4, hfillweight=1.6)
            ui.text(lst, 'sc_head', 'SONGS AND THEIR SCENE COMPS  ·  drop a COMP or a .tox on a row', 10,
                    weight='Bold', fg='th', vmode='fixed', h=26)
            for i in range(scene_rows):
                sr = ui.box(lst, 'sc_%d' % i, vmode='fixed', h=32, align='horizlr', spacing=8, justifyv='center',
                            border='border', sides='b', display=False)
                ui.text(sr, 'sc_%d_name' % i, '', 12, weight='Bold', fg='t2', hmode='fixed', w=180, vmode='fill')
                ui.chip(sr, 'sc_%d_st' % i, '', 78, 18, 'ok')
                ui.text(sr, 'sc_%d_v' % i, '', 11, fg='t3', vmode='fill')
                ui.button(sr, 'sc_%d_comp' % i, 'PICK', 56, 24)
                ui.button(sr, 'sc_%d_new' % i, '+ NEW', 60, 24, display=False)
                ui.button(sr, 'sc_%d_thumb' % i, 'THUMB', 64, 24)
                ui.button(sr, 'sc_%d_remove' % i, 'REMOVE', 72, 24)
            pg = ui.box(lst, 'sc_pager', vmode='fixed', h=30, align='horizlr', spacing=8, justifyv='center')
            ui.button(pg, 'sc_prev', '‹', 36, 24)
            ui.text(pg, 'sc_page', '', 11, mono=True, fg='tm', hmode='fixed', w=200, vmode='fill', alignx='center')
            ui.button(pg, 'sc_next', '›', 36, 24)


def _setting_row(ui, parent, r, button_w):
    key, label, kind, par, opts, when = r
    row = ui.box(parent, 's_' + key, vmode='fixed', h=32, align='horizlr', spacing=6, justifyv='center')
    ui.text(row, 's_%s_l' % key, label, 10, weight='Bold', fg='th', hmode='fixed', w=150, vmode='fill')
    if kind == 'choice':
        for i, (_, lab) in enumerate(opts):
            ui.button(row, 's_%s_%d' % (key, i), lab, button_w(lab) if key not in ('monitor', 'progmon') else 120, 24)
    elif kind == 'pick':
        ui.text(row, 's_%s_v' % key, '', 12, mono=True, fg='t1', bg='canvas', border='border', sides='lrtb',
                vmode='fixed', h=24, textpaddingl=8)
        ui.button(row, 's_%s_pick' % key, 'PICK', 72, 24)
    elif kind == 'field':
        ui.field(row, 's_%s_f' % key, 260, password=opts == 'password')
        if key == 'scfolder':  # the folder of scene .tox files: picked in a folder dialog, or typed
            ui.button(row, 's_scbrowse', 'BROWSE', 80, 24)
    elif kind == 'nudge':
        steps, unit = opts
        if len(steps) > 1:
            ui.button(row, 's_%s_dn2' % key, '−%g' % steps[-1], 44, 24)
        ui.button(row, 's_%s_dn' % key, '−%g' % steps[0] if len(steps) > 1 else '−', 36, 24)
        ui.field(row, 's_%s_f' % key, 96)
        ui.button(row, 's_%s_up' % key, '+%g' % steps[0] if len(steps) > 1 else '+', 36, 24)
        if len(steps) > 1:
            ui.button(row, 's_%s_up2' % key, '+%g' % steps[-1], 44, 24)
        ui.text(row, 's_%s_u' % key, unit, 11, mono=True, fg='tm', hmode='fixed', w=52, vmode='fill')
        ui.text(row, 's_%s_i' % key, '', 11, mono=True, fg='t3', vmode='fill')
    elif kind == 'action':
        for i, (_, lab) in enumerate(opts):
            ui.button(row, 's_%s_%d' % (key, i), lab, button_w(lab), 24)
        ui.text(row, 's_%s_v' % key, '', 11, mono=True, fg='t3', vmode='fill')
    else:
        ui.text(row, 's_%s_v' % key, '', 12, mono=True, fg='t2', vmode='fill')
    return row


def _review_panel(ui, d, rv_rows):
    """ADD SCENES FROM FOLDER: each .tox file of the folder and the song it becomes the scene of, for review."""
    rv = ui.box(d, 'review', alignallow='ignore', hmode='anchors', vmode='anchors', bottomanchor=0, bottomoffset=30,
                topanchor=1, topoffset=-26, layer=10, bg='panel', align='verttb', display=False)
    hd = ui.box(rv, 'rv_head', vmode='fixed', h=42, align='horizlr', marginl=14, marginr=14, spacing=10,
                justifyv='center', border='border', sides='b', bg='header')
    ui.text(hd, 'rv_title', 'ADD SCENES FROM FOLDER', 11, weight='Bold', fg='t1', hmode='fixed', w=220, vmode='fill')
    ui.text(hd, 'rv_folder', '', 11, mono=True, fg='t3', vmode='fill')
    ui.button(hd, 'rv_close', 'CANCEL', 80, 26)
    body = ui.box(rv, 'rv_body', align='verttb', marginl=14, marginr=14, margint=8, marginb=8, spacing=2)
    ui.text(body, 'rv_hint', 'Each .tox file, and the song it becomes the scene COMP of (matched by name). Click a song '
            'to pick another, or none.', 11, fg='th', vmode='fixed', h=24, alignorder=-1)
    for i in range(rv_rows):
        r = ui.box(body, 'rv%d' % i, vmode='fixed', h=28, align='horizlr', spacing=10, justifyv='center',
                   border='border', sides='b', display=False, alignorder=i)
        ui.text(r, 'rv%d_file' % i, '', 12, mono=True, fg='t2', hmode='fixed', w=420, vmode='fill')
        ui.text(r, 'rv%d_to' % i, '›', 15, fg='tm', hmode='fixed', w=20, vmode='fill', alignx='center')
        ui.button(r, 'rv%d_song' % i, '', 0, 24, alignx='left', textpaddingl=10)
        ui.chip(r, 'rv%d_score' % i, '', 78, 18, 'ok')
    ui.text(body, 'rv_left', '', 11, fg='t3', vmode='fixed', h=44, wordwrap=True, aligny='top', alignorder=1e5)
    ft = ui.box(rv, 'rv_foot', vmode='fixed', h=44, align='horizlr', marginl=14, marginr=14, spacing=8,
                justifyv='center', border='border', sides='t', bg='header')
    ui.button(ft, 'rv_prev', '‹', 36, 26)
    ui.text(ft, 'rv_page', '', 11, mono=True, fg='tm', hmode='fixed', w=150, vmode='fill', alignx='center')
    ui.button(ft, 'rv_next', '›', 36, 26)
    ui.text(ft, 'rv_mode_l', 'NAME TAKEN IN SCENES ROOT', 10, weight='Bold', fg='th', hmode='fixed', w=190,
            vmode='fill', alignx='right')
    ui.button(ft, 'rv_keep', 'KEEP BOTH', 96, 26)
    ui.button(ft, 'rv_replace', 'REPLACE', 84, 26)
    ui.text(ft, 'rv_sum', '', 11, fg='t3', vmode='fill', alignx='right')
    ui.button(ft, 'rv_apply', 'APPLY', 100, 26)
    return rv


def _gen_panel(ui, d):
    """GENERATE SCENE: a template (3D, 2D, CUSTOM) with what it does, a name, a song; GENERATE builds it in Scenes
    Root and shows its picture."""
    g = ui.box(d, 'gen', alignallow='ignore', hmode='anchors', leftanchor=0.5, leftoffset=-420, rightanchor=0.5,
               rightoffset=420, vmode='anchors', bottomanchor=0.5, bottomoffset=-230, topanchor=0.5, topoffset=230,
               layer=11, bg='panel', border='acc', sides='lrtb', align='verttb', display=False)
    hd = ui.box(g, 'gen_head', vmode='fixed', h=42, align='horizlr', marginl=14, marginr=14, spacing=8,
                justifyv='center', border='border', sides='b', bg='header')
    ui.text(hd, 'gen_title', 'GENERATE SCENE', 11, weight='Bold', fg='t1', vmode='fill')
    ui.button(hd, 'gen_close', 'CLOSE', 70, 26)
    body = ui.box(g, 'gen_body', align='horizlr', marginl=14, marginr=14, margint=12, marginb=8, spacing=14)
    left = ui.box(body, 'gen_left', align='verttb', spacing=8)
    ks = ui.box(left, 'gen_kinds', vmode='fixed', h=32, align='horizlr', spacing=8)
    for k, label in (('3d', '3D'), ('2d', '2D'), ('custom', 'CUSTOM')):
        ui.button(ks, 'gen_k_' + k, label, 110, 30)
    ui.text(left, 'gen_blurb', '', 11, fg='t2', bg='canvas', border='border', sides='lrtb', type='multiline',
            wordwrap=True, aligny='top', textpaddingl=10, textpaddingt=8, textpaddingr=10, vmode='fixed', h=170)
    nr = ui.box(left, 'gen_name', vmode='fixed', h=30, align='horizlr', spacing=6, justifyv='center')
    ui.text(nr, 'gen_name_l', 'NAME', 10, weight='Bold', fg='th', hmode='fixed', w=70, vmode='fill')
    ui.field(nr, 'gen_name_f', 0)
    sr = ui.box(left, 'gen_song', vmode='fixed', h=30, align='horizlr', spacing=6, justifyv='center')
    ui.text(sr, 'gen_song_l', 'SONG', 10, weight='Bold', fg='th', hmode='fixed', w=70, vmode='fill')
    ui.text(sr, 'gen_song_v', '', 12, mono=True, fg='t1', bg='canvas', border='border', sides='lrtb', vmode='fixed',
            h=24, textpaddingl=8)
    ui.button(sr, 'gen_song_pick', 'PICK', 72, 24)
    ui.text(left, 'gen_msg', '', 11, weight='SemiBold', fg='th', wordwrap=True, aligny='top', vmode='fixed', h=40)
    right = ui.box(body, 'gen_right', hmode='fixed', w=300, align='verttb', spacing=6)
    ui.text(right, 'gen_pic_l', 'THE NEW SCENE', 10, weight='Bold', fg='th', vmode='fixed', h=18)
    pic = ui.box(right, 'gen_pic', vmode='fixed', h=169, bg='black', topfill='best', clickthrough=True)
    ui.text(pic, 'gen_pic_none', 'its picture shows here once made', 11, fg='th', hmode='anchors', vmode='anchors',
            alignx='center')
    ft = ui.box(g, 'gen_foot', vmode='fixed', h=44, align='horizlr', marginl=14, marginr=14, spacing=8,
                justifyv='center', border='border', sides='t', bg='header')
    ui.box(ft, 'gen_pad', bga=0.0, clickthrough=True)
    ui.button(ft, 'gen_cancel', 'CANCEL', 90, 26)
    ui.button(ft, 'gen_go', 'GENERATE', 120, 26)
    return g


def _ask_panel(ui, d):
    """A .tox dropped on a song whose name Scenes Root already holds: REPLACE, KEEP BOTH or CANCEL."""
    ak = ui.box(d, 'ask', alignallow='ignore', hmode='anchors', leftanchor=0.5, leftoffset=-300, rightanchor=0.5,
                rightoffset=300, vmode='anchors', bottomanchor=0.5, bottomoffset=-80, topanchor=0.5, topoffset=80,
                layer=13, bg='header', border='acc', sides='lrtb', align='verttb', marginl=14, marginr=14,
                margint=12, marginb=12, spacing=10, display=False)
    ui.text(ak, 'ask_text', '', 12, fg='t1', type='multiline', wordwrap=True, aligny='top')
    bt = ui.box(ak, 'ask_btns', vmode='fixed', h=28, align='horizlr', spacing=8)
    ui.box(bt, 'ask_pad', bga=0.0, clickthrough=True)
    ui.button(bt, 'ask_replace', 'REPLACE', 90, 26)
    ui.button(bt, 'ask_keep', 'KEEP BOTH', 100, 26)
    ui.button(bt, 'ask_cancel', 'CANCEL', 80, 26)
    return ak


def _picker_panel(ui, d, pick_rows):
    """The picker: an in-display list (searchable) of operators, channels, devices, rates."""
    pk = ui.box(d, 'picker', alignallow='ignore', hmode='anchors', leftanchor=0.5, leftoffset=-300, rightanchor=0.5,
                rightoffset=300, vmode='anchors', bottomanchor=0.5, bottomoffset=-300, topanchor=0.5, topoffset=300,
                layer=12, bg='header', border='acc', sides='lrtb', align='verttb', marginl=12, marginr=12, margint=12,
                marginb=12, spacing=5, display=False)
    hd = ui.box(pk, 'pk_head', vmode='fixed', h=26, align='horizlr', spacing=8, justifyv='center')
    ui.text(hd, 'pk_title', 'PICK', 11, weight='Bold', fg='t1', vmode='fill')
    ui.button(hd, 'pk_close', 'CLOSE', 64, 24)
    ui.field(pk, 'pk_q', 0, continuous=True, placeholder='type to search')
    for i in range(pick_rows):
        ui.button(pk, 'pk_%d' % i, '', 0, 26, alignx='left', textpaddingl=10, display=False)
    ft = ui.box(pk, 'pk_foot', vmode='fixed', h=26, align='horizlr', spacing=8, justifyv='center')
    ui.button(ft, 'pk_prev', '‹', 36, 24)
    ui.text(ft, 'pk_count', '', 11, mono=True, fg='tm', vmode='fill', alignx='center')
    ui.button(ft, 'pk_next', '›', 36, 24)


def _artnet(c):
    """The Art-Net timecode listener: a UDP In DAT, active only while Clock Source is Art-Net (the extension)."""
    u = c.op('artnet')
    if u is None:
        u = _place(c.create(udpinDAT, 'artnet'), -600, -650, 'Art-Net timecode in (only while Clock Source is Art-Net)')
        auto = u.par.callbacks.eval()
        if auto is not None:
            auto.destroy()
    u.par.active = False
    u.par.format = 'permessage'
    u.par.maxlines, u.par.clamp = 1, True
    u.par.port = 6454
    cb = c.op('artnet_callbacks') or _code(c, textDAT, 'artnet_callbacks', ARTNET_DAT, -400, -650,
                                         'ArtTimeCode -> the extension')
    cb.text = ARTNET_DAT
    u.par.callbacks = 'artnet_callbacks'
    a = c.op('audio_devices')
    if a is None:
        a = _place(c.create(audiodeviceinCHOP, 'audio_devices'), -200, -650,
                   'never active: lists the audio inputs for + CREATE LTC INPUT')
    a.par.active = False
    return u


def _program(c):
    """The program TOP out of this component (the live scene's picture or Program TOP: the extension sets it) and
    the program window that shows it alone, filling Program Monitor (for the projector)."""
    sel = c.op('program_sel')
    if sel is None:
        sel = _place(c.create(selectTOP, 'program_sel'), 0, -650, 'the program picture (the extension picks it)')
        sel.par.top = ''
        sel.viewer = False
    fit = c.op('program_fit')
    if fit is None:  # the output resolution: the extension sets its size and fit (Output page)
        fit = _place(c.create(fitTOP, 'program_fit'), 100, -650, 'the program at the output resolution (Resolution, '
                      'Aspect, Fit on the Output page)')
        fit.par.outputresolution = 'custom'
        fit.par.resolutionw, fit.par.resolutionh = 1920, 1080
        fit.par.fit = 'fitbest'
        fit.viewer = False
    fit.inputConnectors[0].connect(sel)
    out = c.op('program')
    if out is None:
        out = _place(c.create(outTOP, 'program'), 200, -650, 'the program picture: this component\'s TOP out')
        out.viewer = False
    out.inputConnectors[0].connect(fit)
    w = c.op('program_window')
    if w is None:
        w = _place(c.create(windowCOMP, 'program_window'), 600, -800, 'the program picture alone (OPEN PROGRAM WINDOW)')
        w.par.winop = w.relativePath(out)
        w.par.title = 'Strukture Timeline program'
        w.par.size = 'fill'
        w.par.borders = False
    return out


def _golden_meta(src_dir):
    path = os.path.normpath(os.path.join(src_dir, '..', '..', 'tests', 'fixtures', 'timeline',
                                         'td_keys_golden.json'))
    if not os.path.isfile(path):
        raise FileNotFoundError('the measured key layout is missing: ' + path)
    g = json.loads(_read(path))
    g.pop('cases', None)
    return g


def _sources(src_dir):
    t = {k: _read(os.path.join(src_dir, f)) for k, f in (('ext', 'strukture_timeline.py'), ('core', 'tl_core.py'),
                                                          ('server', 'tl_server.py'), ('display', 'tl_display.py'),
                                                          ('gpu', 'tl_gpu.py'))}
    tpl = os.path.join(src_dir, 'scene_templates.py')  # the 2D and 3D scene templates (GENERATE SCENE)
    t['templates'] = _read(tpl) if os.path.isfile(tpl) else None
    disp, core = {}, {}
    exec(t['display'], disp)  # its palette and layout; tl_display needs TouchDesigner only when the extension runs it
    exec(t['core'], core)  # tl_core imports nothing from TouchDesigner
    return t, disp, core


def _make_display(c, disp):
    return _display(c, disp['PAL'], disp['SETTINGS_UI'], disp['TABS'], disp['SCENE_ROWS'], disp['PICK_ROWS'],
                    disp['button_w'], disp['ROWS'], disp['CV_ROWS'], disp['RV_ROWS'], disp.get('SPLIT'),
                    disp.get('STRIP', ()))


def _gpu_ops(c, t):
    """The GPU strip's module tl_gpu, the scene templates' module scene_templates (when the kit has it), and the two
    Perform CHOPs the strip reads: perform (frame ms, FPS, RAM) and perform_gpu (the card's memory and temperature,
    read only without the NVIDIA library). Nothing views them: they cook only when read, twice a second."""
    for name, text, x, comment in (('tl_gpu', t['gpu'], 520, 'the GPU strip\'s figures (nvml.dll, else perform_gpu)'),
                                   ('scene_templates', t.get('templates'), 220,
                                    'the 2D and 3D scene templates (GENERATE SCENE, Default Template)')):
        if text is None:
            continue
        d = c.op(name) or _code(c, textDAT, name, text, x, 420, comment)
        d.text = text
    for name, on, off, comment in (('perform', ('msec', 'cpumemused', 'droppedframes'), (),
                                    'frame ms, FPS, RAM for the GPU strip'),
                                   ('perform_gpu', ('gpumemused', 'totalgpumem', 'gputemp'), ('fps',),
                                    'the card\'s memory and temperature (only without nvml.dll)')):
        p = c.op(name) or _place(c.create(performCHOP, name), 720 if name == 'perform' else 920, 420, comment)
        for par in on:
            if hasattr(p.par, par):
                setattr(p.par, par, True)
        for par in off:
            if hasattr(p.par, par):
                setattr(p.par, par, False)
        p.viewer = False


def _shortcut(c):
    """The Global OP Shortcut op.Strukture, unless another operator holds it (a second Strukture Timeline)."""
    try:
        holder = getattr(op, SHORTCUT, None)
    except Exception:  # noqa: BLE001
        holder = None
    if holder is None or holder == c:
        c.par.opshortcut = SHORTCUT
    return c.par.opshortcut.eval()


def _panel(c, pal):
    """The component's own panel: the display, filling it (its node's viewer shows the show)."""
    _no_exprs(c)
    c.par.w, c.par.h = 1280, 760
    h = pal['panel'].lstrip('#')
    c.par.bgcolorr, c.par.bgcolorg, c.par.bgcolorb = (int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))
    c.par.bgalpha = 1.0
    c.viewer = True
    c.nodeWidth, c.nodeHeight = 320, 190  # a node big enough to read the show on


def _engine_ops(c):
    """The engine's operators an older build lacks: the Script CHOPs live (out1's scene channels) and sampler (a
    scene's table, once a bake), their callbacks, and the table of groups shut in the display."""
    cb = c.op('chop_callbacks') or _code(c, textDAT, 'chop_callbacks', CHOPS_DAT, -900, -380,
                                         'the Script CHOPs live and sampler -> the extension')
    cb.text = CHOPS_DAT
    old = c.op('live')
    if old is not None and old.type != 'script':
        old.destroy()  # a Select CHOP of the Animation COMP that was live: the table plays now
    live = c.op('live')
    if live is None:
        live = _place(c.create(scriptCHOP, 'live'), -1100, -40, 'the live scene\'s channels this frame (its table)')
        auto = live.par.callbacks.eval()
        live.par.callbacks = 'chop_callbacks'
        if auto is not None and auto != cb:
            auto.destroy()
    merge = c.op('merge')
    if merge is not None:
        merge.inputConnectors[0].connect(live)
    old = c.op('sampler')  # beside the scenes: a COMP's input takes only a sibling
    if old is not None:
        old.destroy()
    root = c.op('scenes_root')
    smp = root.op('sampler') if root is not None else None
    if smp is None and root is not None:
        smp = _place(root.create(scriptCHOP, 'sampler'), -300, 150, 'a scene\'s frames, read once at its bake')
        auto = smp.par.callbacks.eval()
        smp.par.callbacks = smp.relativePath(cb)
        if auto is not None and auto != cb:
            auto.destroy()
    if smp is not None:
        smp.viewer = False
    col = c.op('collapsed')
    if col is None:
        col = _place(c.create(tableDAT, 'collapsed'), 20, 420, 'per scene: the groups shut in the display')
        col.clear()
        col.appendRow(['scene', 'groups'])
    sl = c.op('setlist')
    if sl is None:
        sl = _place(c.create(textDAT, 'setlist'), -500, 240, 'the set list StruKture sent, and each song\'s scene COMP')
        sl.text = '{}'
    sc = c.op('server_callbacks')  # the Web Server DAT's own callbacks DAT, made with it: tl_server answers
    if sc is not None and c.op('server') is not None and c.op('server').par.callbacks.eval() != sc:
        sc.destroy()


def _own_pars(c):
    own = c.op('own_pars')
    own.par.op = '..'
    own.par.pars = ' '.join(SETTINGS)
    own.par.custom, own.par.builtin, own.par.valuechange, own.par.onpulse = True, False, True, True
    return own


def _start(c):
    c.par.ext0object = "op('./ext').module.StruktureTimelineExt(me)"
    c.par.ext0name = 'Timeline'
    c.par.ext0promote = True
    c.par.reinitextensions.pulse()
    if c.ext.Timeline is None:
        raise RuntimeError('the Timeline extension did not start: see the textport')
    return c


def build(parent, src_dir, name=NAME, port=None):
    """Create <parent>/<name>, a Strukture Timeline component, from the files in src_dir (port: its link's Port,
    set before the server first listens; else 47940)."""
    if parent.op(name) is not None:
        raise RuntimeError('%s/%s already exists: remove it or pick another name' % (parent.path, name))
    meta = _golden_meta(src_dir)
    t, disp, core = _sources(src_dir)

    c = parent.create(containerCOMP, name)
    _panel(c, disp['PAL'])
    c.color = (0.18, 0.32, 0.42)
    c.comment = 'Strukture Timeline: StruKture set-list songs as scenes of native keys, played from show timecode'
    _pars(c, core)
    if port:
        c.par.Port = int(port)

    _code(c, textDAT, 'ext', t['ext'], -800, 200, 'the engine (extension Timeline)')
    _code(c, textDAT, 'tl_core', t['core'], -600, 200, 'pure logic: timecode, scene ranges, clock, key rows')
    _place(c.create(textDAT, 'key_meta'), -400, 200, 'how TouchDesigner reads keys (measured)').text = \
        json.dumps(meta, indent=1)
    scenes = _place(c.create(tableDAT, 'scenes'), -200, 200, 'one row per baked scene')
    scenes.clear()
    scenes.appendRow(SCENE_COLS)
    _code(c, textDAT, 'tl_display', t['display'], -800, -800, 'the show display\'s feeds (the display panel)')
    _make_display(c, disp)

    _place(c.create(baseCOMP, 'scenes_root'), 0, 200,
           'per scene: scene_<id> (Animation COMP, a keys_watch inside), bind_<id> and extra_<id> (its layout)')

    frame = _code(c, executeDAT, 'frame', FRAME_DAT, -800, 0, 'Tick every frame')
    for p in ('start', 'create', 'framestart', 'projectpostsave'):
        setattr(frame.par, p, True)
    _code(c, parameterexecuteDAT, 'own_pars', OWN_PARS_DAT, -600, 0, 'settings -> extension')
    _own_pars(c)
    watch = _code(c, parameterexecuteDAT, 'watch', WATCH_DAT, -400, 0, 'the live scene\'s parameters: overrides')
    watch.par.op, watch.par.pars = '', ''
    watch.par.custom, watch.par.builtin, watch.par.valuechange, watch.par.onpulse = True, True, True, False
    watch.par.active = False

    clock = _place(c.create(constantCHOP, 'clock'), -400, -250, 'tl_scene (order, -1 none), scene time, tc s, locked')
    for i, ch in enumerate(('tl_scene', 'tl_scene_time', 'tl_tc_seconds', 'tl_locked')):
        setattr(clock.par, 'const%dname' % i, ch)
        setattr(clock.par, 'const%dvalue' % i, -1.0 if ch == 'tl_scene' else 0.0)
    merge = _place(c.create(mergeCHOP, 'merge'), -200, -175)
    _engine_ops(c)  # the Script CHOP live (merge's first input) and sampler
    merge.inputConnectors[1].connect(clock)
    out1 = _place(c.create(outCHOP, 'out1'), 0, -175, 'live scene + clock; Write Mode export exports from here')
    out1.inputConnectors[0].connect(merge)
    em = _place(c.create(tableDAT, 'export_map'), 0, -350, 'export mode: channel -> op, parameter')
    em.clear()
    em.appendRow(['name', 'path', 'parameter'])
    out1.par.exportmethod = 'datname'
    out1.par.exporttable = 'export_map'

    # the link: Server, Port, Network, PIN on the Link page. It listens on 127.0.0.1 alone on This Computer Only and
    # on All Adapters until a PIN is set (tl_core.pin_ok)
    _code(c, textDAT, 'tl_server', t['server'], -800, -500, 'the link server: route, PIN, JSON replies')
    srv = _place(c.create(webserverDAT, 'server'), -600, -500, 'StruKture\'s TOUCHDESIGNER BRIDGE talks to this')
    auto = srv.par.callbacks.eval()
    srv.par.callbacks = 'tl_server'
    if auto is not None and auto.name != 'tl_server':
        auto.destroy()
    srv.par.port.expr = 'parent().par.Port'
    srv.par.localaddress.expr = ("'127.0.0.1' if parent().par.Network.eval() == 'local' or not parent().par.Pin.eval() "
                                 "else ''")
    srv.par.active.expr = 'parent().par.Server'
    tsrc = _place(c.create(selectTOP, 'thumb_src'), -400, -500, 'thumbnails: the scene\'s picture, only while one is made')
    tsrc.par.top = ''
    fit = _place(c.create(fitTOP, 'thumb_fit'), -200, -500, 'thumbnails: 320x180 JPEG beside the saved project')
    fit.inputConnectors[0].connect(tsrc)
    fit.par.outputresolution = 'custom'
    fit.par.resolutionw, fit.par.resolutionh = 320, 180
    fit.par.fit = 'fitbest'
    _artnet(c)
    _program(c)
    _engine_ops(c)
    _gpu_ops(c, t)
    _shortcut(c)
    _organize(c)
    return _start(c)


def upgrade(c, src_dir):
    """Bring the Strukture Timeline `c` (built by an older version) up to this one in place. Kept: scenes_root (scene
    COMPs, bindings, indexes), the scenes table, thumbnails and sidecars on disk, the display `window` (its size and
    place), and every parameter value (Internalscene's moves to Scene). New: the parameters, the engine and display
    text, the display panel, the Art-Net listener, the program TOP and window. Show Rate stays as set; one from before
    Show Rate is set to the rate the component runs at now."""
    if c.op('scenes_root') is None or c.op('scenes') is None or c.op('ext') is None:
        raise RuntimeError('%s is not a Strukture Timeline' % c.path)
    t, disp, core = _sources(src_dir)
    rate = float(c.time.rate)
    keep = {}
    for p in c.customPars:
        if p.isPulse or (p.readOnly and p.name != 'Uuid'):  # its id names its scenes in the sidecar manifest
            continue
        name = RENAMED.get(p.name, p.name)
        if p.mode == ParMode.EXPRESSION:
            keep[name] = ('expr', p.expr)
        elif p.mode == ParMode.BIND:
            keep[name] = ('bind', p.bindExpr)
        else:
            keep[name] = ('val', p.val)
    # the old engine stops before anything it watches goes
    c.par.ext0object = ''
    for n in ('frame', 'own_pars'):
        o = c.op(n)
        if o is not None:
            o.par.active = False
    if c.type != 'container':  # before 1.2: a Base COMP. Same path, same children, a panel of its own now
        srv = c.op('server')
        if srv is not None:
            srv.par.active.mode = ParMode.CONSTANT
            srv.par.active = False  # its port is free before the new one listens
        c = c.changeType(containerCOMP)
    _panel(c, disp['PAL'])
    c.destroyCustomPars()
    _pars(c, core)
    for name, (kind, v) in keep.items():
        p = getattr(c.par, name, None)
        if p is None:
            continue
        try:
            if kind == 'expr':
                p.expr = v
            elif kind == 'bind':
                p.bindExpr = v
            elif p.isMenu and v not in p.menuNames:
                continue  # a menu entry that went: the new default
            else:
                p.val = v
        except Exception as e:  # noqa: BLE001 - one value that does not fit must not stop the upgrade
            print('Strukture Timeline upgrade: %s not kept (%s)' % (name, e))
    if 'Showrate' not in keep:  # from before Show Rate: the rate it ran at. A Show Rate set by the user stays.
        rn = core['show_rate_name'](rate)
        c.par.Showrate = rn if rn else 'auto'
    c.par.Play = False
    if 'Defaulttemplate' not in keep and ('Templatecomp' in keep and keep['Templatecomp'][1] or
                                          'Templatetox' in keep and keep['Templatetox'][1]):
        c.par.Defaulttemplate = 'custom'  # a Scene Template set before 2D / 3D came: new scenes still copy it
    w = c.op('window')
    if w is not None and 'Windowsize' not in keep:  # the window's size and monitor become the new parameters
        c.par.Windowsize = 'fill' if w.par.size.eval() in ('fill', 'exclusive') else 'window'
        if w.par.justifyoffsetto.eval() == 'specifydisplay':
            c.par.Monitor = int(w.par.display.eval())
    for name, text in (('tl_core', t['core']), ('tl_server', t['server']), ('tl_display', t['display']),
                       ('ext', t['ext'])):
        c.op(name).text = text
    c.op('frame').text = FRAME_DAT
    c.op('own_pars').text = OWN_PARS_DAT
    c.op('watch').text = WATCH_DAT
    _own_pars(c)
    k = c.op('key_meta')
    if k is not None:
        k.text = json.dumps(_golden_meta(src_dir), indent=1)
    old = c.op('display')
    if old is not None:
        old.destroy()
    _make_display(c, disp)
    _artnet(c)
    _program(c)
    _engine_ops(c)
    _gpu_ops(c, t)
    _shortcut(c)
    old = c.op('scene_template')  # the built-in starter before the 2D / 3D templates: gone unless a template needs it
    if old is not None and c.par.Templatecomp.eval() != old:
        old.destroy()
    srv = c.op('server')
    srv.par.active.expr = 'parent().par.Server'
    srv.par.active.mode = ParMode.EXPRESSION
    for n in ('frame', 'own_pars'):
        c.op(n).par.active = True
    c.par.Version = VERSION
    _organize(c)
    c = _start(c)
    c.ext.Timeline.NewIdentity()
    return c
