"""Strukture Timeline's show display: the `display` panel (the Show HUD), fed by the extension, and the whole control
surface of the component: an operator runs the show and sets every parameter here, never in the network editor. The
component's own panel is this display (it fills the component), so its node viewer in the network, a floating View...
of it, the display window and Perform mode all show it.

The extension makes one Display and calls update() at the end of every Tick. It returns at once unless the display is
open (its window, Perform mode, a floating viewer, or the component's viewer in a network pane showing it) and
something it shows moved (the extension's _drev counts those changes), so a closed display and a stopped show cost
nothing. The display holds no parameter expressions: every value is written here as a constant, and only when it
changed.

Every control calls the extension's public methods (Play, Go, Preview, SetSetting, ...), the same a script or Perform
mode uses; nothing here changes the show by itself. Clicks, drags, typing, hovering and keys come from the DATs in the
display (clicks, drags, hovers, field_callbacks, kbd) through the extension's OnHud to click().

Layout (built by build_strukture_timeline.py from the SETTINGS_UI and HELP below): the bar (PERFORM, ? HELP, CURVES,
SETTINGS), the live block (name, time, the live scene's picture, progress, END PREVIEW), the clock block (source
buttons, latency, lock state, transport, timecode, next scene, the bake stamp), the show strip (one block per scene,
the playhead; click or drag to scrub), the set list (select, double-click to preview, GO, THUMB) and the parameter
list (the live scene's, or the selected scene's under its card), the status line. SETTINGS covers them with four tabs;
a picker lists operators, channels and devices.

The parameter list is grouped as StruKture's KEYFRAMES groups it (the layout a bake carries: folders any depth, order,
names, colours; a twisty opens and shuts a group, remembered per scene); a scene baked without a layout lists its
channels flat. Its rows are a fixed pool (ROWS) paged with the arrows under it, so a song change only rewrites text.

CURVES covers the show too: per parameter (or every parameter of a group) over the scene's time, StruKture's reference
lane, TouchDesigner's own keys (the table that plays) and the parameter's ACTUAL value (recorded only while CURVES is
open and the scene plays), the playhead, zoom and pan, and the largest differences graded (green within 1e-4 of the
range, amber within 1 %, red beyond). Its plot is a Script TOP drawn with numpy only when something in it changed.

Only characters the display's fonts have: Open Sans (the labels and buttons) lacks the arrows, triangles and boxes;
PT Mono (the readouts) has the arrows and dots. NO_GLYPH lists the ones a label must not use.
"""
import datetime
import os
import re
import time

ROWS = 24  # parameter rows built (the pool); as many as fit are shown, the rest paged
CV_ROWS = 18  # CURVES' parameter rows
CV_MAX = 12  # curves drawn at once (a group: its first CV_MAX channels)
SLOW = 30  # frames between the display's slow checks (link stamp, the live scene's picture source)
LOOK = 15  # frames between checks that the display is open
DOUBLE = 0.4  # seconds: a second click on a set-list row within this is a double-click (PREVIEW)
PICK_ROWS = 14  # rows in the picker
SCENE_ROWS = 13  # song rows on the SCENES tab (paged)
RV_ROWS = 16  # file rows in ADD SCENES FROM FOLDER's review (paged)

# StruKture's DARK skin
PAL = {'deep': '#08090b', 'body': '#0b0c0f', 'panel': '#0e0f13', 'canvas': '#121318', 'header': '#14161c',
       'sel': '#171922', 'control': '#1a1d25', 'border': '#1c1f27', 'raised': '#23262f', 'cborder': '#262a35',
       't1': '#e8eaf0', 't2': '#c6cbd8', 't3': '#a8aec0', 'tm': '#8a90a0', 'th': '#575d6d',
       'acc': '#ff4d8f', 'ok': '#6ee7b7', 'warn': '#ffc94d', 'err': '#f36f7c', 'info': '#7dd8ff',
       'bar': '#1b1b1b', 'bartext': '#9a9a9a', 'barline': '#2a2a2a', 'statusbg': '#1d1b17', 'statusline': '#3e341f',
       'black': '#000000', 'white': '#ffffff', 'pv': '#0f2a33'}

# a live parameter's state: label, colour; and its bar's colour
STATES = {'driven': ('DRIVEN', 'ok'), 'gliding': ('DRIVEN', 'ok'), 'held': ('HELD', 'tm'),
          'overridden': ('BY HAND', 'warn'), 'missing': ('MISSING', 'err'), 'refused': ('REFUSED', 'err')}
BARS = {'driven': 'info', 'gliding': 'info', 'held': 'tm', 'overridden': 'warn'}
KINDS = {'ltcinCHOP': 'LTC', 'midiinCHOP': 'MTC', 'dmxinCHOP': 'DMX', 'timecodeCHOP': 'TIMECODE'}
SOURCES = (('timecode', 'LTC / MTC'), ('artnet', 'ART-NET'), ('internal', 'INTERNAL'), ('project', 'PROJECT'),
           ('chop', 'CHOP SECONDS'))
TABS = (('clock', 'CLOCK'), ('link', 'LINK'), ('scenes', 'SCENES'), ('output', 'OUTPUT'), ('gpu', 'GPU'))
ON_OFF = ((True, 'ON'), (False, 'OFF'))
FIT_CHOICES = (('fit', 'FIT (LETTERBOX)'), ('fill', 'FILL (CROP)'), ('stretch', 'STRETCH'), ('native', 'NATIVE'))
# the GPU strip along the bottom of the display: (cell, label, fill weight); DROPS is clicked to start again
STRIP = (('gpu', 'GPU', 2.4), ('load', 'LOAD', 1.0), ('vram', 'VRAM', 1.7), ('temp', 'TEMP', 1.0),
         ('power', 'POWER', 1.0), ('frame', 'FRAME', 1.15), ('fps', 'FPS', 0.9), ('ram', 'RAM', 1.1),
         ('drops', 'DROPS', 1.0))
# a scene COMP's GPU state (tl_core.UNLOAD_STATES) in the set list's memory column: colour
MEM_KEYS = {'live': 'ok', 'preroll': 'info', 'tail': 't3', 'unloading': 'warn', 'unloaded': 'th', 'loaded': 't3'}
VIEWS = ('show', 'settings', 'curves')  # what the display shows over the show
SHOW_RATE_CHOICES = (('auto', 'TIMECODE (ELSE 30)'), ('23976', '23.976'), ('24', '24'), ('25', '25'),
                     ('2997', '29.97'), ('30', '30'), ('50', '50'), ('60', '60'))
MONITORS = ((0, '1'), (1, '2'), (2, '3'), (3, '4'))

# The SETTINGS view: per tab, rows (key, label, kind, parameter, options). kind: choice (a button per option: value,
# label), pick (the value and PICK, a picker of Candidates(options)), field (typed; Enter commits, Esc cancels),
# nudge (- field +; options: steps, unit), action (buttons: name, label), info (a line of text). `when`: the clock
# sources a row shows for, or {parameter: value} (it shows while that parameter has that value). SPLIT: a tab laid out
# in two columns, the second from that row on.
SETTINGS_UI = {
    'clock': [
        ('source', 'CLOCK SOURCE', 'choice', 'Clocksource', SOURCES, None),
        ('tcop', 'TIMECODE OP', 'pick', 'Timecodeop', 'timecode', ('timecode',)),
        ('ltc', 'NEW LTC INPUT', 'action', None, (('ltc', '+ CREATE LTC INPUT'),), ('timecode',)),
        ('anport', 'ART-NET PORT', 'field', 'Artnetport', None, ('artnet',)),
        ('anaddr', 'LISTEN ON', 'choice', 'Artnetaddress', (('0.0.0.0', 'ALL ADAPTERS'), ('127.0.0.1', 'THIS COMPUTER')),
         ('artnet',)),
        ('secop', 'SECONDS CHOP', 'pick', 'Secondschop', 'chop', ('chop',)),
        ('secchan', 'CHANNEL', 'pick', 'Secondschan', 'chan', ('chop',)),
        ('rate', 'FRAME RATE', 'pick', 'Framerate', 'rate', ('timecode', 'artnet', 'chop')),
        ('showrate', 'SHOW RATE', 'choice', 'Showrate', SHOW_RATE_CHOICES, None),
        ('cook', 'COOK RATE', 'action', None, (('match', 'MATCH'),), None),
        ('offset', 'OFFSET', 'nudge', 'Offset', ((1,), 'frames'), ('timecode', 'artnet', 'chop')),
        ('latency', 'LATENCY', 'nudge', 'Latency', ((1, 10), 'ms'), ('timecode', 'artnet', 'chop')),
        ('stall', 'STALLED TC', 'choice', 'Stalledtc', (('hold', 'FOLLOW IT (HELD)'), ('freewheel', 'LOST (FREEWHEEL)')),
         ('timecode', 'artnet', 'chop')),
        ('fw', 'FREEWHEEL', 'nudge', 'Freewheel', ((0.5,), 's'), ('timecode', 'artnet', 'chop')),
        ('after', 'AFTER FREEWHEEL', 'choice', 'Afterfreewheel', (('hold', 'HOLD'), ('stop', 'STOP'),
                                                                   ('letgo', 'LET GO')), ('timecode', 'artnet', 'chop')),
    ],
    'link': [
        ('server', 'SERVER', 'choice', 'Server', ((True, 'ON'), (False, 'OFF')), None),
        ('port', 'PORT', 'field', 'Port', None, None),
        ('network', 'NETWORK', 'choice', 'Network', (('local', 'THIS COMPUTER ONLY'), ('all', 'ALL ADAPTERS')), None),
        ('pin', 'PIN', 'field', 'Pin', 'password', None),
        ('pinshow', '', 'action', None, (('pinshow', 'SHOW PIN'),), None),
        ('name', 'NAME', 'field', 'Name', None, None),
        ('linkstate', 'STRUKTURE', 'info', None, None, None),
        ('linkurl', 'ADDRESS', 'info', None, None, None),
    ],
    'scenes': [
        ('root', 'SCENES ROOT', 'pick', 'Scenesroot', 'comp', None),
        ('deftpl', 'DEFAULT TEMPLATE', 'choice', 'Defaulttemplate', (('2d', '2D'), ('3d', '3D'), ('custom', 'CUSTOM')),
         None),
        ('template', 'TEMPLATE COMP', 'pick', 'Templatecomp', 'comp', None),
        ('templatetox', 'TEMPLATE .TOX', 'field', 'Templatetox', None, None),
        ('tplinfo', 'NEW SCENES', 'info', None, None, None),
        ('scfolder', 'SCENES FOLDER', 'field', 'Scenesfolder', None, None),
        ('scan', '', 'action', None, (('scan', 'ADD SCENES FROM FOLDER'),), None),
        ('outtop', 'OUTPUT TOP', 'pick', 'Outputtop', 'top', None),
        ('preroll', 'PRE-ROLL', 'nudge', 'Preroll', ((0.5,), 's'), None),
        ('tail', 'TAIL', 'nudge', 'Tail', ((0.5,), 's'), None),
        ('between', 'BETWEEN SCENES', 'choice', 'Betweenscenes', (('hold', 'HOLD LAST VALUES'), ('letgo', 'LET GO'),
                                                                   ('defaults', 'DEFAULTS')), None),
        ('folder', 'SIDECAR FOLDER', 'action', None, (('folder', 'OPEN FOLDER'),), None),
    ],
    'output': [
        ('writemode', 'WRITE MODE', 'choice', 'Writemode', (('write', 'WRITE'), ('export', 'EXPORT')), None),
        ('glide', 'GLIDE', 'nudge', 'Glide', ((0.1,), 's'), None),
        ('window', 'DISPLAY WINDOW', 'action', None, (('winopen', 'OPEN'), ('winfill', 'OPEN FULL SCREEN'),
                                                      ('winclose', 'CLOSE')), None),
        ('winsize', 'WINDOW SIZE', 'choice', 'Windowsize', (('window', 'WINDOW'), ('fill', 'FILL THE MONITOR')), None),
        ('monitor', 'MONITOR', 'choice', 'Monitor', MONITORS, None),
        ('perform', 'PERFORM MODE', 'action', None, (('performuse', 'USE AS PERFORM WINDOW'),
                                                     ('performon', 'ENTER PERFORM MODE')), None),
        ('program', 'PROGRAM OUT', 'choice', 'Programsource', (('live', 'LIVE SCENE'), ('top', 'CHOSEN TOP')), None),
        ('progtop', 'PROGRAM TOP', 'pick', 'Programtop', 'top', None),
        ('progout', 'OUTPUT TOP', 'info', None, None, None),
        ('progwin', 'PROGRAM WINDOW', 'action', None, (('pwopen', 'OPEN'), ('pwclose', 'CLOSE')), None),
        ('progmon', 'PROGRAM MONITOR', 'choice', 'Programmonitor', MONITORS, None),
        ('res', 'RESOLUTION', 'pick', 'Resolution', 'menu:Resolution', None),
        ('resw', 'WIDTH', 'field', 'Customw', None, {'Resolution': 'custom'}),
        ('resh', 'HEIGHT', 'field', 'Customh', None, {'Resolution': 'custom'}),
        ('aspect', 'ASPECT', 'pick', 'Aspectmode', 'menu:Aspectmode', None),
        ('aspw', 'ASPECT W', 'field', 'Aspectw', None, {'Aspectmode': 'custom'}),
        ('asph', 'ASPECT H', 'field', 'Aspecth', None, {'Aspectmode': 'custom'}),
        ('fit', 'FIT', 'choice', 'Fit', FIT_CHOICES, None),
        ('outfmt', 'OUTPUT', 'info', None, None, None),
        ('outexpr', 'IN A SCENE', 'info', None, None, None),
    ],
    'gpu': [
        ('ccook', 'CONTROL COOK', 'choice', 'Controlcook', ON_OFF, None),
        ('unload', 'UNLOAD GPU', 'choice', 'Unloadgpu', ON_OFF, None),
        ('udelay', 'UNLOAD DELAY', 'nudge', 'Unloaddelay', ((1, 10), 'frames'), None),
        ('umethod', 'UNLOAD METHOD', 'choice', 'Unloadmethod', (('progressive', 'PROGRESSIVE'),
                                                                 ('immediate', 'IMMEDIATE')), None),
        ('ubudget', 'UNLOAD BUDGET', 'nudge', 'Unloadbudget', ((0.1, 1), 'ms'), None),
        ('gpreroll', 'PRE-ROLL', 'nudge', 'Preroll', ((0.5,), 's'), None),
        ('gpuindex', 'GPU INDEX', 'nudge', 'Gpuindex', ((1,), ''), None),
        ('gstrip', 'GPU STRIP', 'choice', 'Gpustrip', ((True, 'SHOW'), (False, 'HIDE')), None),
        ('gcard', 'CARD', 'info', None, None, None),
        ('glast', 'LAST UNLOAD', 'info', None, None, None),
    ],
}
SPLIT = {'output': 'res'}

HELP = {
    'help_btn': 'HELP: point at any control to read what it does here. Click ? again to stop.',
    'set_btn': 'SETTINGS: every setting of this component: clock, link, scenes, output.',
    'clk_warn': 'Not frame for frame: what differs (rates, dropped frames) and what puts it right.',
    'perf_btn': 'PERFORM: TouchDesigner shows only this display (Perform mode); again to go back to the editor.',
    's_showrate': 'SHOW RATE: the rate scenes play at, one scene frame a timecode frame. StruKture bakes at it.',
    's_cook': 'MATCH: TouchDesigner cooks at the Show Rate (one cook a show frame, no frames in between).',
    's_perform': 'PERFORM MODE: make this display the Perform Window (F1), or go to Perform mode now.',
    's_progwin': 'PROGRAM WINDOW: a second window with only the program picture, for the projector.',
    's_progmon': 'PROGRAM MONITOR: the monitor the program window fills.',
    'expand': 'EXPAND: the live picture fills the display (Esc puts it back).',
    'collapse': 'BACK: the picture goes back to its block.',
    'end_pv': 'END PREVIEW: the show clock drives the outputs again.',
    'src_timecode': 'LTC / MTC: show time from a Timecode OP (an LTC In or MIDI In CHOP).',
    'src_artnet': 'ART-NET: show time from Art-Net timecode packets (StruKture TIMECODE OUT sends them).',
    'src_internal': 'INTERNAL: this component plays the set list on its own clock (PLAY, GO).',
    'src_project': "PROJECT: TouchDesigner's own timeline is the show time.",
    'src_chop': 'CHOP SECONDS: a CHOP channel gives the show time in seconds (OSC In, your own clock).',
    'tp_play': 'PLAY: runs the internal show clock (or the preview). Space does it too.',
    'tp_pause': 'PAUSE: stops the internal clock (or the preview) where it is.',
    'tp_stop': 'STOP: stops and goes back to where PLAY started (a preview: to its start).',
    'tp_loop': 'LOOP SCENE: at the end of a scene the internal clock plays it again from its start.',
    'tp_go': 'GO FROM SCENE: the internal clock starts at the selected scene and plays on.',
    'strip_hit': 'SHOW STRIP: every scene at its Start TC. Click or drag to scrub INTERNAL or a preview.',
    'back': 'BACK TO TIMELINE: every parameter taken by hand glides back to the timeline.',
    'sel_close': 'CLOSE: back to the live parameters.',
    'card_go': 'GO FROM SCENE: the internal clock plays from this scene.',
    'card_pv': 'PREVIEW: plays this scene on its own time; the show clock is not touched.',
    'card_thumb': 'THUMB: grab this scene\'s thumbnail now (not while show timecode runs).',
    'row': 'SET LIST: click selects a scene, double-click previews it. Drop a COMP or a .tox on a song to give it.',
    'r_go': 'GO: the internal clock plays from this scene\'s Start TC.',
    'r_thumb': 'THUMB: grab this scene\'s thumbnail now (not while show timecode runs).',
    'c_name': 'Click: select this operator in the network editor.',
    'c_bar': 'Drag: take this parameter by hand (it shows BY HAND; StruKture sees it).',
    'c_back': 'BACK: give just this parameter back to the timeline.',
    'c_tw': 'A group: click to open or shut it (as in StruKture\'s KEYFRAMES; remembered per scene).',
    'lp_prev': 'Earlier rows of the parameter list.',
    'lp_next': 'Later rows of the parameter list.',
    'cv_btn': 'CURVES: each parameter over the scene: StruKture\'s reference, the keys TouchDesigner plays, its value.',
    'cv_close': 'CLOSE: back to the show (nothing is recorded while CURVES is closed).',
    'cv_zin': 'Zoom in (around the playhead while FOLLOW is on).',
    'cv_zout': 'Zoom out.',
    'cv_left': 'Earlier in the scene.',
    'cv_right': 'Later in the scene.',
    'cv_fit': 'FIT: the whole scene.',
    'cv_follow': 'FOLLOW: zoomed in, the view pages along with the playhead.',
    'cv_row': 'Click a parameter to draw it, a group to draw all of its parameters; the twisty opens or shuts it.',
    'cv_prev': 'Earlier rows.',
    'cv_next': 'Later rows.',
    'set_close': 'CLOSE: back to the show.',
    'tab_clock': 'CLOCK: where show time comes from and how it is read.',
    'tab_link': 'LINK: the server StruKture\'s TOUCHDESIGNER BRIDGE talks to.',
    'tab_scenes': 'SCENES: where scene COMPs live, their pictures, thumbnails and sidecars.',
    'tab_output': 'OUTPUT: how values reach parameters, the display window, the program picture, the resolution.',
    'tab_gpu': 'GPU: which scene COMPs cook, the memory of those off screen, the GPU strip.',
    's_ccook': 'CONTROL COOK: only the live scene COMP (and those in pre-roll or tail) cook. OFF: every one cooks.',
    's_unload': 'UNLOAD GPU: a scene COMP off screen cooks on through UNLOAD DELAY, then gives back its memory. OFF with '
                'CONTROL COOK on: at once (TD frees a COMP when it stops cooking). Keep memory: CONTROL COOK off.',
    's_udelay': 'UNLOAD DELAY: frames a scene keeps its memory off screen (a jump back within them finds it there).',
    's_umethod': 'UNLOAD METHOD: PROGRESSIVE spreads it over frames (UNLOAD BUDGET); IMMEDIATE does every TOP at once.',
    's_ubudget': 'UNLOAD BUDGET: milliseconds a frame PROGRESSIVE may spend giving memory back (one operator at least).',
    's_gpreroll': 'PRE-ROLL: seconds a scene COMP cooks (its memory back) before its scene starts.',
    's_gpuindex': 'GPU INDEX: the NVIDIA card the strip reads (0 is the first).',
    's_gstrip': 'GPU STRIP: the card, frame time, FPS, memory and drops along the bottom of this display.',
    's_gcard': 'CARD: how the strip reads it: the NVIDIA library, else TouchDesigner\'s Perform CHOP.',
    's_glast': 'LAST UNLOAD: the scene COMP, operators released, frames it took, the worst frame\'s milliseconds.',
    's_res': 'RESOLUTION: the output every picture follows: the program, thumbnails, new scene COMPs.',
    's_resw': 'WIDTH: the custom resolution\'s width in pixels. Type, then Enter.',
    's_resh': 'HEIGHT: the custom resolution\'s height in pixels. Type, then Enter.',
    's_aspect': 'ASPECT: the resolution\'s own, or another inside it (square pixels).',
    's_aspw': 'ASPECT W: the custom aspect\'s width (2.39 and 1 is 2.39:1).',
    's_asph': 'ASPECT H: the custom aspect\'s height.',
    's_fit': 'FIT: a picture of another size: whole inside (letterbox), covering (crop), stretched or at its own pixels.',
    's_outfmt': 'OUTPUT: the frame the program renders at.',
    's_outexpr': 'IN A SCENE: a TOP\'s Resolution W / H = op.Strukture.par.Resw / Resh: the output\'s size.',
    'g_gpu': 'GPU: the card the strip reads (GPU INDEX in SETTINGS › GPU).',
    'g_load': 'LOAD: how busy the card is (every program on it). Red at 90 % or more.',
    'g_vram': 'VRAM: the card\'s memory used, by every program on it, of its total. Red at 90 % or more.',
    'g_temp': 'TEMP: the card\'s temperature. Red at 85°C or more.',
    'g_power': 'POWER: what the card draws now.',
    'g_frame': 'FRAME: TouchDesigner\'s last frame in ms; the bar is the frame\'s budget at the cook rate. Red over it.',
    'g_fps': 'FPS: frames a second TouchDesigner cooks. Red under 90 % of the cook rate.',
    'g_ram': 'RAM: the memory TouchDesigner uses.',
    'g_drops': 'DROPS: frames dropped since the last reset; red for 2 s after a drop. Click: start counting again.',
    's_source': 'CLOCK SOURCE: what drives the show. Leaving a running source takes a second click.',
    's_tcop': 'TIMECODE OP: the LTC In / MIDI In / Timecode CHOP to read. PICK lists those in the project.',
    's_ltc': '+ CREATE LTC INPUT: pick an audio input; an Audio Device In (0.05 s buffer) and LTC In are built.',
    's_anport': 'ART-NET PORT: the UDP port to listen on (6454 is Art-Net\'s). Type, then Enter.',
    's_anaddr': 'LISTEN ON: every network adapter, or only this computer (StruKture on this PC).',
    's_secop': 'SECONDS CHOP: the CHOP whose channel is the show time in seconds.',
    's_secchan': 'CHANNEL: the channel of Seconds CHOP to read (else its first).',
    's_rate': 'FRAME RATE: the timecode rate; From Source reads it from the timecode.',
    's_offset': 'OFFSET: frames added to the timecode reading.',
    's_latency': 'LATENCY: ms added while timecode runs (decode + audio buffer). StruKture\'s MEASURE sets it.',
    's_stall': 'STALLED TC: a reading that stops: follow it (StruKture held) or call it lost.',
    's_fw': 'FREEWHEEL: seconds the clock counts on by itself after timecode drops out.',
    's_after': 'AFTER FREEWHEEL: what the outputs do once timecode is lost.',
    's_server': 'SERVER: the link StruKture talks to. Off: StruKture cannot bake or read status.',
    's_port': 'PORT: the link\'s TCP port (StruKture\'s TOUCHDESIGNER BRIDGE uses the same).',
    's_network': 'NETWORK: only this computer, or every adapter (set a PIN for that).',
    's_pin': 'PIN: StruKture on another computer sends it. Type, then Enter.',
    's_pinshow': 'SHOW PIN: show or hide the PIN.',
    's_name': 'NAME: how StruKture lists this component.',
    's_root': 'SCENES ROOT: the COMP new scene COMPs go in.',
    's_deftpl': 'DEFAULT TEMPLATE: what + NEW and StruKture\'s new scene COMPs are made from: 2D, 3D or CUSTOM.',
    's_template': 'TEMPLATE COMP: the CUSTOM template: copied for a new scene COMP.',
    's_templatetox': 'TEMPLATE .TOX: the CUSTOM template when no Template COMP is set: loaded for a new scene COMP.',
    's_tplinfo': 'What a new scene COMP is made from now.',
    'set_gen': 'GENERATE SCENE: a new scene COMP from the 2D, 3D or CUSTOM template, for a song of the set list.',
    'gen_k_3d': '3D: a rendered scene (camera, SSAO); FX 1-5 move it. Add a Light COMP and the render picks it up.',
    'gen_k_2d': '2D: a TOP-only generative look, cheap at 1080p; FX 1-5 drive it.',
    'gen_k_custom': 'CUSTOM: a copy of Template COMP, else Template .tox (SETTINGS › SCENES).',
    'gen_name_f': 'NAME: the new scene COMP\'s name (made a legal name, unique in Scenes Root). Type, then Enter.',
    'gen_song_pick': 'SONG: the set-list song this scene COMP is given to (or none).',
    'gen_go': 'GENERATE: build it in Scenes Root and give it to the song (StruKture takes it).',
    'gen_cancel': 'CANCEL: make nothing.',
    'gen_close': 'CLOSE: make nothing.',
    's_scfolder': 'SCENES FOLDER: a folder of .tox files, one per song. BROWSE picks it; or type the path, then Enter.',
    's_scbrowse': 'BROWSE: pick the folder of scene .tox files, then review which song each becomes (show stopped).',
    's_scan': 'ADD SCENES FROM FOLDER: pick a folder of .tox files, match each to a song by name, review, then APPLY.',
    'sl_folder': 'ADD SCENES FROM FOLDER: pick a folder of .tox files (or drop one here); each becomes a song\'s scene '
                 'COMP, matched by name, after a review. The show stopped: the dialog pauses TD.',
    'r_new': '+ NEW: GENERATE SCENE for this song: a new scene COMP from the 2D, 3D or CUSTOM template.',
    'sc_new': '+ NEW: GENERATE SCENE for this song: a new scene COMP from the 2D, 3D or CUSTOM template.',
    'sc_st': 'BAKED: StruKture baked it. NOT BAKED: it has a scene COMP, no keys yet. NO SCENE: give it a COMP.',
    'rv_song': 'Click: the song this file becomes the scene COMP of (or none).',
    'rv_close': 'CANCEL: load nothing.',
    'rv_apply': 'APPLY: load every file with a song into Scenes Root as that song\'s scene COMP.',
    'rv_keep': 'KEEP BOTH: a file whose name Scenes Root holds loads beside it (_2).',
    'rv_replace': 'REPLACE: a file whose name Scenes Root holds replaces the COMP there.',
    'rv_prev': 'Earlier files.',
    'rv_next': 'More files.',
    'ask_replace': 'REPLACE: the dropped .tox takes the place of the COMP of that name.',
    'ask_keep': 'KEEP BOTH: the dropped .tox loads beside it, with a new name.',
    'ask_cancel': 'CANCEL: load nothing.',
    's_outtop': 'OUTPUT TOP: the picture of a scene whose COMP has no Out TOP.',
    's_preroll': 'PRE-ROLL: seconds a scene COMP cooks (its memory back) before its scene starts.',
    's_tail': 'TAIL: seconds a scene COMP keeps cooking after its scene ends.',
    's_between': 'BETWEEN SCENES: what parameters do when no scene drives.',
    's_folder': 'OPEN FOLDER: the scenes and thumbnails kept beside the saved project.',
    's_writemode': 'WRITE MODE: write each parameter, or export from out1.',
    's_glide': 'GLIDE: seconds a parameter given back takes to reach the timeline.',
    's_window': 'DISPLAY WINDOW: open this display in its own window, or full screen.',
    's_winsize': 'WINDOW SIZE: a window, or the whole monitor.',
    's_monitor': 'MONITOR: which monitor the display window opens on.',
    's_program': 'PROGRAM OUT: the picture the program TOP gives: the live scene, or a TOP you choose.',
    's_progtop': 'PROGRAM TOP: the TOP the program TOP gives when PROGRAM OUT is CHOSEN TOP.',
    'sc_comp': 'PICK: the COMP this song\'s scene drives (StruKture takes it; its keys still come from there).',
    'sc_thumb': 'THUMB: grab this scene\'s thumbnail again.',
    'sc_remove': 'REMOVE: remove this scene from TouchDesigner (click twice).',
    'sc_prev': 'Earlier scenes.',
    'sc_next': 'Later scenes.',
    'pk_q': 'SEARCH: type to narrow the list.',
    'pk_close': 'CLOSE: pick nothing.',
    'pk_prev': 'Earlier entries.',
    'pk_next': 'More entries.',
}


def rgb(key):
    h = PAL.get(key, key).lstrip('#')
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def rgb255(key):
    h = PAL.get(key, key).lstrip('#')
    return [int(h[i:i + 2], 16) for i in (0, 2, 4)]


# glyphs the display's Open Sans has none of (measured): a label shows a box for them
NO_GLYPH = '●○▣▶◀■□←→↑↓▲▼✕✓★⚙▾◆◉'
GRADE_KEY = {'ok': 'ok', 'warn': 'warn', 'err': 'err'}
GRADE_TEXT = {'ok': 'OK', 'warn': 'CLOSE', 'err': 'DIFFERS'}


def num_text(v):
    a = abs(v)
    if a == 0:
        return '0'
    return '%.2e' % v if a < 1e-3 or a >= 1e5 else ('%.4f' % v if a < 1 else '%.3f' % v)


def pct_text(frac):
    if frac is None:
        return '-'
    p = frac * 100.0
    return '%.4f%%' % p if p < 0.01 else ('%.3f%%' % p if p < 1 else '%.1f%%' % p)


def worst_grade(tl, d):
    """The worse of a channel's two comparisons (reference vs keys, keys vs actual): 'ok', 'warn', 'err' or ''."""
    order = {'': 0, 'ok': 1, 'warn': 2, 'err': 3}
    g = [tl.diff_grade(d['refKeys'][1]), tl.diff_grade(d['keysActual'][1])]
    return max(g, key=lambda x: order[x])


def column_spans(vals, f0, f1, w):
    """Per pixel column of a plot from frame f0 to f1: the lowest and highest value of `vals` (one per frame) in it,
    the values where the column starts and ends included, so a line crossing a column is unbroken. NaN: none there."""
    import numpy as np
    vals = np.asarray(vals, dtype=np.float64)
    n = len(vals)
    edges = np.linspace(f0, f1, w + 1)
    ev = np.interp(edges, np.arange(n, dtype=np.float64), vals) if n else np.full(w + 1, np.nan)
    ev[(edges < 0) | (edges > n - 1)] = np.nan
    lo, hi = np.fmin(ev[:-1], ev[1:]), np.fmax(ev[:-1], ev[1:])
    if n and (f1 - f0) / w > 1.0:  # several frames a column: each one's extremes too
        vp = np.append(vals, np.nan)
        idx = np.clip(np.ceil(edges).astype(np.int64), 0, n)
        mn = np.fmin.reduceat(vp, idx)[:-1]
        mx = np.fmax.reduceat(vp, idx)[:-1]
        empty = idx[1:] <= idx[:-1]
        mn[empty], mx[empty] = np.nan, np.nan
        lo, hi = np.fmin(lo, mn), np.fmax(hi, mx)
    return lo, hi


def draw_curve(img, vals, f0, f1, lo, hi, color, thick, pad):
    """Draw one curve into img (rows from the bottom, as a TOP's are): value lo at row pad, hi at the top less pad."""
    import numpy as np
    h, w = img.shape[:2]
    a, b = column_spans(vals, f0, f1, w)
    span = (hi - lo) if hi != lo else 1.0
    s = (h - 1 - 2 * pad) / span
    with np.errstate(invalid='ignore'):
        ya = np.floor(pad + (a - lo) * s) - thick
        yb = np.ceil(pad + (b - lo) * s) + thick
        rows = np.arange(h, dtype=np.float64)[:, None]
        m = (rows >= ya[None, :]) & (rows <= yb[None, :])
    img[m] = list(color) + [255]


def clock(s, tenths=True):
    """0:02.4 (tenths) or 3:42; an hour or more 12:54:06."""
    if s is None:
        return '—'
    s = max(0.0, float(s))
    if s >= 3600.0:
        s = int(s)
        return '%d:%02d:%02d' % (s // 3600, s // 60 % 60, s % 60)
    if tenths:
        s = int(s * 10) / 10.0
        m = int(s // 60)
        return '%d:%04.1f' % (m, s - 60 * m)
    s = int(s)
    return '%d:%02d' % (s // 60, s % 60)


def value_text(v, kind, labels):
    if v is None:
        return '—'
    if kind == 'menu':
        i = int(round(v))
        return labels[i] if labels and 0 <= i < len(labels) else str(i)
    if kind == 'toggle':
        return 'on' if v >= 0.5 else 'off'
    if kind == 'int':
        return '%d' % int(round(v))
    a = abs(v)
    return '%.2f' % v if a < 10 else ('%.1f' % v if a < 1000 else '%.0f' % v)


def baked_text(r):
    """baked 12:41 from StruKture · worst 3e-05 · 18 channels (local time)."""
    parts = []
    at = r.get('baked_at') or ''
    try:
        t = datetime.datetime.fromisoformat(at.replace('Z', '+00:00')).astimezone().strftime('%H:%M')
    except ValueError:
        t = ''
    if t:
        parts.append('baked %s%s' % (t, ' from ' + r['baker'] if r.get('baker') else ''))
    parts.append('worst %.0e' % (r.get('worst_error') or 0.0))
    n = r.get('channels') or 0
    parts.append('%d channel%s' % (n, '' if n == 1 else 's'))
    return ' · '.join(parts)


def chan_label(path, par):
    """A live parameter row: '<op name> · <parameter label>'."""
    o = path.rstrip('/').rsplit('/', 1)[-1] or path
    label = par.label if par is not None and getattr(par, 'label', '') else ''
    return '%s · %s' % (o, label or (par.name if par is not None else ''))


def button_w(label):
    return max(44, 7 * len(label) + 22)


def row_index(panel, prefix, base=1):
    """The index of a row panel (or a control inside it): a replica row3 -> 2 (base 1), a pool row ch3 -> 3 (base 0)."""
    o = panel
    for _ in range(4):
        if o is None:
            return None
        n = o.name
        if n.startswith(prefix) and n[len(prefix):].isdigit():
            return int(n[len(prefix):]) - base
        o = o.parent()
    return None


class Display:
    """The show display of one Strukture Timeline (its `display` panel)."""

    def __init__(self, ext):
        self.e = ext
        self.d = d = ext.ownerComp.op('display')
        self.win = ext.ownerComp.op('window')
        self.o = {}
        for c in d.findChildren():  # the display's own panels have unique names; replicas are looked up by row
            self.o.setdefault(c.name, c)
        self._cache = {}
        self._drev = self._rev = self._nch = None
        self._live = self._next = False  # False: not drawn yet (None: nothing live / next)
        self._src_top = None
        self._expanded = False
        self._n = 0
        self._open, self._was_open = True, None
        self._thumbs, self._thumb_keys = {}, {}
        self._blocks, self._rows, self._chs, self._ids = [], [], [], []
        self._span = (0.0, 1.0)
        self._view, self._tab, self._help = 'show', 'clock', False
        self._picker = None
        self._editing = None  # the field being typed in (no writes to it meanwhile; Space types a space)
        self._last_row = (None, 0.0)
        self._pin_shown = False
        self._sc_page, self._sc_ids, self._rv_page, self._rv_key = 0, [], 0, None
        self._hover = ''
        self._grev = self._ov = None  # the GPU strip's figures drawn (Monitor.rev); the scene overlaps drawn
        self._warn_rows = set()  # set-list songs whose scene COMP holds another's, or is inside one
        self._gen, self._gen_desc = None, {}  # GENERATE SCENE's popup: {kind, name, named, sid, made}; describe()s
        self._lp_pool = [d.op('bottom/lp/ch%d' % k) for k in range(ROWS)]
        self._lp_pool = [c for c in self._lp_pool if c is not None]
        self._cv_pool = [c for c in (d.op('curves/cv_body/cv_list/cv%d' % k) for k in range(CV_ROWS)) if c is not None]
        self._prows, self._chs, self._plist_key, self._plist_sid, self._plist_live = [], [], None, None, False
        self._lp_off, self._drag_u = 0, 0.0
        self._cv_rows, self._cv_key, self._cv_off, self._cv_sel, self._cv_grades = [], None, 0, {}, {}
        self._cv_win, self._cv_follow, self._cv_ph, self._cv_dirty, self._cv_rr, self._cv_n = None, True, None, True, 0, 0
        self._cv_curves, self._cv_span = [], (0.0, 1.0)
        rep = re.compile(r'^(row_m|blk_m|row\d+|blk\d+)$')
        self._static = [c for c in d.findChildren() if c.isPanel and not any(
            rep.match(a.name) for a in self._ancestors(c))]
        self._set(self.o['kbd'], 'active', True)
        self._set(self.o['expanded'], 'display', False)
        for name in ('settings', 'picker', 'helpbar', 'curves', 'review', 'ask', 'gen'):
            if name in self.o:
                self._set(self.o[name], 'display', False)

    def _ancestors(self, c):
        """c and its parents up to (not including) the display."""
        out = []
        while c is not None and c != self.d:
            out.append(c)
            c = c.parent()
        return out

    # ---- writes, each only when it changes ----

    def _set(self, o, name, v):
        k = (o.id, name)
        if self._cache.get(k, self) != v:
            self._cache[k] = v
            setattr(o.par, name, v)

    def _text(self, o, s):
        if o is not None and (self._editing is None or o.id != self._editing):
            self._set(o, 'text', s)

    def _fc(self, o, key):
        """Font colour (and a chip's border) from the palette."""
        k = (o.id, 'fc')
        if self._cache.get(k) != key:
            self._cache[k] = key
            o.par.fontcolorr, o.par.fontcolorg, o.par.fontcolorb = rgb(key)
            o.par.borderar, o.par.borderag, o.par.borderab = rgb(key)

    def _bg(self, o, key, alpha=1.0):
        k = (o.id, 'bg')
        if self._cache.get(k) != (key, alpha):
            self._cache[k] = (key, alpha)
            o.par.bgcolorr, o.par.bgcolorg, o.par.bgcolorb = rgb(key)
            o.par.bgalpha = alpha

    def _top(self, o, top):
        self._set(o, 'top', o.relativePath(top) if top is not None else '')

    def _btn(self, o, on, key='acc', dim=False):
        """A button's look: on (its colour), off (a control), or dim (not available now)."""
        if o is None:
            return
        if on:
            self._bg(o, 'raised')
            self._fc(o, key)
        else:
            self._bg(o, 'control')
            self._fc(o, 'th' if dim else 't2')

    def _show(self, o, on):
        if o is not None:
            self._set(o, 'display', bool(on))

    # ---- the frame ----

    def _is_open(self):
        """Is anyone looking: the display window, Perform mode, a floating viewer (View...) of the component or the
        display, the component's viewer in a network pane showing it (its node), or the display's viewer in a pane
        inside the component? Checked every LOOK frames."""
        w = self.win
        if w is not None and w.valid and w.isOpen:
            return True
        if ui.performMode:
            return True
        c, d = self.e.ownerComp, self.d
        for o in (c, d):
            try:
                if o.isPanel and o.panel.winopen.val:
                    return True
            except Exception:  # noqa: BLE001
                pass
        for p in ui.panes:
            if p.type == PaneType.NETWORKEDITOR:
                if (p.owner == c.parent() and c.viewer) or (p.owner == c and d.viewer):
                    return True
            elif p.owner in (c, d):
                return True
        return False

    def update(self):
        e = self.e
        self._n += 1
        if self._n % LOOK == 1:
            self._open = self._is_open()
            if self._open and not self._was_open:
                self._drev = self._rev = self._grev = self._ov = None  # everything afresh: it changed unseen
                self._cache = {}
            self._was_open = self._open
        if not self._open:
            return
        if self._n % SLOW == 1:
            self._slow()
        mon = e.Gpu
        if mon is not None and mon.rev != self._grev:
            self._strip(mon)
        if self._view == 'curves':
            self._curves_tick()
        if e._drev == self._drev:
            return
        self._drev = e._drev
        if e._rev != self._rev or e._overlaps is not self._ov:
            self._rev, self._ov = e._rev, e._overlaps
            self._scenes()
            self._mem_column()
            self._live = self._next = False
            self._plist_key = self._cv_key = self._src_top = None
            self._cv_dirty = True
        if e._live != self._live:
            self._set_live(e._live)
        if (e.NextId.peekVal or None) != self._next:
            self._set_next(e.NextId.peekVal or None)
        self._readouts()
        self._overlays()
        if self._gen is not None:
            self._gen_view()
        if self._view == 'settings':
            self._settings_view()
        elif self._selected_card():
            if self._plist_live:
                self._live_values()
        else:
            self._channels()
        self._show(self.o.get('gpu_strip'), mon is not None and e._strip_on)
        s = e._status or ''
        self._show(self.o['status'], bool(s) or self._view == 'settings')
        self._text(self.o['status_text'], s or 'Every setting here goes through the same method a script uses.')
        self._fc(self.o['status_text'], 'warn' if s else 'th')

    def redraw(self):
        self._drev = None
        self.e._drev += 1

    # ---- clicks, drags, typing, keys (from the extension's OnHud) ----

    def click(self, name, panel=None, value=None):
        e = self.e
        try:
            self._click(name, panel, value)
        except e.tl.PayloadError as err:  # a refusal (show timecode runs, busy ...): said, never acted on
            e.Note(err.message)
        self.redraw()

    def _click(self, name, panel, value):
        e = self.e
        if name == 'hover':
            return self._hovered(panel, value)
        if name == 'commit':
            return self._commit(panel, value)
        if name == 'focus':
            self._editing = panel.id if panel is not None else None
            return
        if name == 'blur':
            self._editing = None
            return
        if name == 'search':
            return self._search(value)
        if name == 'esc':
            if self._picker:
                return self._close_picker()
            if self._gen is not None:
                return self._close_gen()
            if e._ask is not None:
                return e.AnswerAsk(None)
            if e._review is not None:
                return e.CloseReview()
            if self._expanded:
                return self._expand(False)
            if self._help:
                return self._set_help(False)
            if self._view in ('settings', 'curves'):
                return self._set_view('show')
            return
        if name == 'space':
            if self._editing is None:
                e.TogglePlay()
            return
        if name == 'expand':
            return self._expand(not self._expanded)
        if name == 'collapse':
            return self._expand(False)
        if name == 'back':
            return e.BackToTimeline()
        if name == 'help_btn':
            return self._set_help(not self._help)
        if name == 'set_btn':
            return self._set_view('show' if self._view == 'settings' else 'settings')
        if name == 'cv_btn':
            return self._set_view('show' if self._view == 'curves' else 'curves')
        if name in ('lp_prev', 'lp_next'):
            cap = self._plist_key[-1] if self._plist_key else 10
            self._lp_off = max(0, self._lp_off + (cap if name == 'lp_next' else -cap))
            return
        if name.startswith('cv') and (name.startswith('cv_') or name[2:].isdigit()):
            return self._curves_click(name, panel)
        if name in ('c_tw', 'c_g') or (name == 'c_name' and row_index(panel, 'cv', 0) is not None):
            if row_index(panel, 'cv', 0) is not None:
                return self._curves_click(name, panel)
        if name == 'set_close':
            return self._set_view('show')
        if name == 'set_gen':
            return self._open_gen(e._selected)
        if name.startswith('gen_'):
            return self._gen_click(name)
        if name in ('sl_folder', 's_scbrowse'):  # the folder dialog (not while the show plays), then the review
            return e.BrowseScenesFolder()
        if name.startswith('ask_'):
            return e.AnswerAsk({'ask_replace': 'replace', 'ask_keep': 'keep'}.get(name))
        if name.startswith('rv') and (name.startswith('rv_') or re.match(r'^rv\d+', name)):
            return self._review_click(name)
        if name == 'perf_btn':
            return e.Perform(not ui.performMode)
        if name.startswith('tab_'):
            self._tab = name[4:]
            self._close_picker()
            return
        if name.startswith('src_'):
            return e.SetClockSource(name[4:])
        if name == 'end_pv':
            return e.EndPreview()
        if name == 'tp_play':
            return e.Play()
        if name == 'tp_pause':
            return e.Pause()
        if name == 'tp_stop':
            return e.Stop()
        if name == 'tp_loop':
            return e.SetLoop(not e._show.loop)
        if name == 'tp_go':
            return e.Go(e._selected)
        if name == 'strip_hit':
            u = value if value is not None else panel.panel.u.val
            return e.Scrub(self._span[0] + float(u) * self._span[1])
        if name == 'sel_close':
            return e.SelectScene(None)
        if name in ('card_go', 'card_pv', 'card_thumb'):
            sid = e._selected
            if name == 'card_go':
                return e.Go(sid)
            if name == 'card_pv':
                return e.Preview(sid, 0.0, True)
            return e.GrabThumb(sid, e._thumb_at(sid))
        if name in ('r_go', 'r_thumb', 'r_new') or (panel is not None and name.startswith('row')
                                                     and name[3:].isdigit()):
            k = row_index(panel, 'row')
            sid = self._ids[k] if k is not None and k < len(self._ids) else None
            if sid is None:
                return
            if name == 'r_new':
                return self._open_gen(sid)
            if sid not in e._rows:
                song = e.Song(sid) or {}
                return e.Note('%s is not baked yet: %s, then BAKE in StruKture (TOUCHDESIGNER BRIDGE).' % (
                    song.get('name') or sid, 'give it a scene COMP (drop a COMP or .tox, or + NEW)'
                    if not song.get('sceneComp') else 'bind its lanes'), 5.0)
            if name == 'r_go':
                return e.Go(sid)
            if name == 'r_thumb':
                return e.GrabThumb(sid, e._thumb_at(sid))
            last, at = self._last_row
            now = time.monotonic()
            self._last_row = (sid, now)
            if last == sid and now - at <= DOUBLE:
                self._last_row = (None, 0.0)
                return e.Preview(sid, 0.0, True)
            return e.SelectScene(None if e._selected == sid and last == sid else sid)
        if name in ('c_name', 'c_bar', 'c_back', 'c_tw'):
            self._drag_u = value if value is not None else (panel.panel.u.val if name == 'c_bar' else 0.0)
            return self._row_click(name, panel)
        if name.startswith('pk_'):
            return self._picker_click(name)
        if name == 'g_drops':
            return e.ResetDrops()
        if name.startswith('g_'):  # the strip's other cells: only their help
            return
        if name.startswith('sc_'):
            return self._scene_click(name, panel)
        if name.startswith('s_'):
            return self._setting_click(name)

    def _expand(self, on):
        self._expanded = bool(on)
        self._show(self.o['expanded'], self._expanded)
        self._text(self.o['expand'], 'BACK' if self._expanded else 'EXPAND')

    def _set_view(self, view):
        self._view = view
        self._show(self.o['settings'], view == 'settings')
        self._btn(self.o['set_btn'], view == 'settings', 'info')
        if 'curves' in self.o:
            self._show(self.o['curves'], view == 'curves')
            self._btn(self.o['cv_btn'], view == 'curves', 'info')
        self.e.SetCurvesOpen(view == 'curves')
        self._cv_dirty, self._cv_key = True, None
        if view != 'settings':
            self._close_picker()
            self._plist_key = None

    def _set_help(self, on):
        self._help = bool(on)
        self._set(self.o['hovers'], 'active', self._help)
        self._show(self.o['helpbar'], self._help)
        self._btn(self.o['help_btn'], self._help, 'info')
        self._text(self.o['help_text'], HELP['help_btn'] if self._help else '')

    def _hovered(self, panel, inside):
        if not self._help or panel is None:
            return
        name = panel.name
        key = name
        if name.startswith('row') and name[3:].isdigit():
            key = 'row'
        elif name.startswith('s_'):
            key = 's_' + name[2:].split('_')[0]
        elif name.startswith('sc_'):
            parts = name.split('_')
            key = 'sc_' + (parts[2] if len(parts) == 3 and parts[1].isdigit() else parts[1])
        elif re.match(r'^rv\d+_', name):
            key = 'rv_' + name.split('_', 1)[1]
        elif name.startswith('pk_') and name[3:].isdigit():
            key = 'pk_row'
        if row_index(panel, 'cv', 0) is not None and not name.startswith('cv_'):
            key = 'c_tw' if name == 'c_tw' else 'cv_row'
        text = HELP.get(key, '')
        if key == 'c_name':
            k = row_index(panel, 'ch', 0)
            r = self._prows[k] if k is not None and k < len(self._prows) else None
            i = r.get('bind') if r is not None and self._plist_live else None
            if i is not None and i < len(self.e._binds):
                text = '%s - %s' % (self.e._chan_rows[i]['name'], HELP['c_name'])
            elif r is not None and r['kind'] == 'group':
                text = HELP['c_tw']
        if inside and text:
            self._text(self.o['help_text'], text)

    # ---- scenes: thumbnails, strip blocks, set-list rows (only when ScenesRev moves) ----

    def _slow(self):
        """Every SLOW frames: the link stamp and the path in the title bar; a new picture source for the live scene."""
        e, P = self.e, self.e.ownerComp.par
        self._text(self.o['bar_l'], 'Strukture Timeline · ' + e.ownerComp.path)
        self._text(self.o['bar_r'], self._link_text(True))
        self._text(self.o['perf_btn'], 'EXIT PERFORM' if ui.performMode else 'PERFORM')
        if self._live and self._source(self._live) != self._src_top:
            self._live_picture(self._live)
        self._mem_column()

    def _strip(self, mon):
        """The GPU strip: each cell's value, its bar (a fraction of the cell) and its colour (red when hot). Only when
        the figures changed (Monitor.rev), and each write only when its value did."""
        self._grev = mon.rev
        o = self.o
        for key, _, _ in STRIP:
            row = mon.rows.get(key)
            v = o.get('g_%s_v' % key)
            if row is None or v is None:
                continue
            text, frac, hot = row
            self._text(v, text)
            self._fc(v, 'err' if hot else 't1')
            bar = o.get('g_%s_b' % key)
            if bar is not None:
                self._set(bar, 'rightanchor', round(frac, 3))
                self._bg(bar, 'err' if hot else 'info')

    def _mem_column(self):
        """The set list's MEM column: each song's scene COMP's GPU memory (measured every MEM_S at most), coloured by
        its state: live, pre-roll, tail, unloading, unloaded, loaded (SETTINGS › GPU says which)."""
        e = self.e
        if e.tg is None or not self._rows:
            return
        mem, comps = e.GpuMemory(), dict(e._song_comps())
        for k, sid in enumerate(self._ids):
            row = self._rows[k] if k < len(self._rows) else None
            cell = row.op('r_mem') if row is not None else None
            if cell is None:
                continue
            path = comps.get(sid)
            if path is None:
                self._text(cell, '')
                continue
            self._text(cell, e.tg.mem_text(mem.get(path)))
            self._fc(cell, MEM_KEYS.get(e.GpuState(path), 't3'))

    def _link_text(self, short):
        e, P = self.e, self.e.ownerComp.par
        if not P.Server.eval():
            return 'link off'
        port = int(P.Port.eval())
        if e.LinkSeen:
            ago = time.time() - e.LinkSeen
            stamp = time.strftime('%H:%M:%S' if not short else '%H:%M', time.localtime(e.LinkSeen))
            if short:
                return 'link ● StruKture %s · port %d' % (stamp, port)
            return 'connected · last request %s (%d s ago) · port %d' % (stamp, int(ago), port)
        return ('link ○ waiting for StruKture · port %d' if short else 'waiting for StruKture on port %d') % port

    def _scenes(self):
        e = self.e
        rows, table = e._rows, e._scenes
        files = e._thumb_files()
        box = self.o['thumbs']
        want = {}
        for sid in rows:
            if e._has_thumb(sid, files):
                want['th_' + e.tl.safe_id(sid)] = sid
        for c in list(box.children):
            if c.name not in want:
                c.destroy()
        self._thumbs = {}
        folder = (project.folder or '').replace('\\', '/').rstrip('/')
        for name, sid in want.items():
            t = box.op(name)
            if t is None:
                t = box.create(moviefileinTOP, name)
                t.viewer = False
                t.nodeX, t.nodeY = 0, -120 * len(box.children)
            path = e._thumb_path(sid).replace('\\', '/')
            if folder and e._test_project_folder is None and path.startswith(folder + '/'):
                path = path[len(folder) + 1:]  # beside the saved project: relative, so a moved show still finds it
            key = (path, rows[sid]['thumb_at'], rows[sid]['written_at'])
            if t.par.file.eval() != path:
                t.par.file = path
            elif self._thumb_keys.get(name) != key:
                t.par.reloadpulse.pulse()  # the same file grabbed again
            self._thumb_keys[name] = key
            self._thumbs[sid] = t
        for name in list(self._thumb_keys):
            if name not in want:
                del self._thumb_keys[name]
        spans = [(r['start_sec'], r['start_sec'] + (r['length'] or 0.0)) for r in rows.values()]
        t0 = min((a for a, _ in spans), default=0.0)
        t1 = max((b for _, b in spans), default=1.0)
        pad = max(t1 - t0, 1.0) * 0.01
        self._span = (t0 - pad, max(t1 - t0, 1.0) + 2 * pad)
        ids = [table[k, 'id'].val for k in range(1, table.numRows)]
        songs = e.SongRows()  # every song of the set list (baked or not), then scenes not on it
        sl_ids = [sid for sid, _, _ in songs]
        t = self.o['sl_rows']
        want = [['id']] + [[sid] for sid in sl_ids]
        if [[c.val for c in t.row(i)] for i in range(t.numRows)] != want:
            t.clear()
            t.appendRows(want)
        self._cache = {}  # replicas come and go: write everything afresh
        self._blocks = self._replicas(self.o['strip_rep'], self.o['strip'], 'blk', len(ids))
        self._rows = self._replicas(self.o['row_rep'], self.o['sl'], 'row', len(sl_ids))
        # a song whose scene COMP holds another's: said on both rows (both cook while either plays)
        num = {s: k + 1 for k, s in enumerate(sl_ids)}

        def who(ids):
            return ', '.join('%02d %s' % (num[s], e._song_name(s)) if s in num else e._song_name(s) for s in ids)
        holds, inside = {}, {}
        for ov in e._overlaps:
            holds[ov['song']] = ov['contains']
            for s in ov['contains']:
                inside.setdefault(s, []).append(ov['song'])
        self._warn_rows = set(holds) | set(inside)
        for k, sid in enumerate(ids):
            r = rows.get(sid)
            b = self._blocks[k]
            if r is None or b is None:
                continue
            a, w = self._frac(r['start_sec']), (r['length'] or 0.0) / self._span[1]
            self._set(b, 'leftanchor', a)
            self._set(b, 'rightanchor', a + max(w, 0.004))
            self._top(b, self._thumbs.get(sid))
            self._text(b.op('b_lbl'), r['name'] or sid)
            self._set(b, 'display', True)
        for k, (sid, song, r) in enumerate(songs):
            row = self._rows[k]
            if row is None:
                continue
            song = song or {}
            name = song.get('name') or (r['name'] if r else '') or sid
            comp = song.get('sceneComp') or (r['scene_comp'] if r else '')
            self._set(row, 'alignorder', float(k) + 1e-6)
            self._text(row.op('r_n'), '%02d' % (k + 1))
            self._top(row.op('r_pic'), self._thumbs.get(sid) if r else None)
            self._text(row.op('r_tc'), r['start_tc'] if r else song.get('startTc', ''))
            if r is None and not comp:
                label, key = 'NO SCENE', 'warn'
                name += '  ·  drop a COMP or .tox here'  # the chip says NO SCENE
            elif r is None:
                label, key = 'NOT BAKED', 'th'
            elif e._missing.get(sid):
                label, key = 'MISSING', 'err'
            elif sid in e._edited:
                label, key = 'EDITED', 'warn'
            else:
                label, key = 'BAKED', 'ok'
            if sid in holds:
                name += '  ·  contains the scene of %s' % who(holds[sid])
            if sid in inside:
                name += '  ·  inside the scene of %s' % who(inside[sid])
            if r is not None and e.BindingsOutside(sid):  # given another scene COMP since its bake: re-point it
                name += '  ·  drives operators outside its scene COMP'
                self._warn_rows.add(sid)
            self._text(row.op('r_name'), name)
            self._fc(row.op('r_name'), 'warn' if sid in self._warn_rows else ('t2' if r is not None else 'th'))
            st = row.op('r_state')
            self._text(st, label)
            self._fc(st, key)
            self._show(row.op('r_new'), r is None and not comp)
            self._show(row.op('r_go'), r is not None)
            self._show(row.op('r_thumb'), r is not None)
            self._set(row, 'display', True)
        self._ids = sl_ids
        self._show(self.o['strip_none'], not ids)
        self._show(self.o['sl_none'], not sl_ids)
        self._wire_panels()

    @staticmethod
    def _replicas(rep, box, prefix, n):
        rep.cook(force=True)  # make (or remove) the replicas now, before they are placed
        return [box.op('%s%d' % (prefix, k + 1)) for k in range(n)]

    def _wire_panels(self):
        """The click, drag and hover DATs watch every control, the replicas' included (made when the scenes or the
        live scene change)."""
        rows = [r for r in self._rows if r is not None]
        d = self.d
        cut = len(d.path) + 1

        def rel(o):  # relative to the DATs' network (display): a './x' path does not resolve from a DAT
            return o.path[cut:]
        fields = [o for o in self._static if o.valid and o.type == 'text' and o.par.editmode.eval() != 'locked']
        buttons = [o for o in self._static if o.valid and o not in fields and self._clickable(o)]
        clicks = [rel(o) for o in buttons]
        for r in rows:
            clicks += [rel(r), rel(r.op('r_go')), rel(r.op('r_thumb')), rel(r.op('r_new'))]
        drags = [rel(self.o['strip_hit'])] + [rel(c.op('c_bar')) for c in self._lp_pool]
        self._set(self.o['clicks'], 'panels', ' '.join(clicks))
        self._set(self.o['drags'], 'panels', ' '.join(drags))
        self._set(self.o['hovers'], 'panels', ' '.join(clicks + [rel(f) for f in fields]))

    @staticmethod
    def _clickable(o):
        try:
            return not o.par.clickthrough.eval()
        except Exception:  # noqa: BLE001
            return False

    def _frac(self, t):
        return (t - self._span[0]) / self._span[1]

    # ---- live and next ----

    def _source(self, sid):
        o = self.e._thumb_source(sid) if sid else None
        return o.path if o is not None else None

    def _num(self, sid, r):
        """A song's number as the set list shows it (01 first); a scene not on the list, its order + 1."""
        return self._ids.index(sid) + 1 if sid in self._ids else int(r['order']) + 1

    def _set_live(self, sid):
        self._live = sid
        e, o = self.e, self.o
        r = e._rows.get(sid) if sid else None
        self._text(o['live_name'], '%02d  %s' % (self._num(sid, r), r['name'] or sid) if r else 'Nothing live')
        self._fc(o['live_name'], 't1' if r else 'th')
        self._text(o['clk_stamp'], baked_text(r) if r else '')
        for k, b in enumerate(self._blocks):
            if b is None or k >= len(self._ids):
                continue
            on = self._ids[k] == sid
            for side in ('leftborder', 'rightborder', 'topborder', 'bottomborder',
                         'leftborderi', 'rightborderi', 'topborderi', 'bottomborderi'):
                self._set(b, side, 'bordera' if on else 'off')
            self._set(b, 'opacity', 1.0 if on else 0.8)
        self._live_picture(sid)

    def _live_picture(self, sid):
        """The live scene's own picture (its first Out TOP, else Output TOP) through live_sel + live_fit; its
        thumbnail when it has no picture; neither: a line saying how to give it one."""
        o = self.o
        src = self._source(sid)
        self._src_top = src
        self._set(o['live_sel'], 'top', src or '')
        thumb = self._thumbs.get(sid) if sid else None
        top = o['live_fit'] if src else thumb
        for p in (o['live_pic'], o['expanded']):
            self._top(p, top)
        self._show(o['live_none'], bool(sid) and top is None)
        self._show(o['expand'], top is not None)
        if top is None and self._expanded:
            self._expand(False)

    def _set_next(self, sid):
        self._next = sid
        e, o = self.e, self.o
        r = e._rows.get(sid) if sid else None
        self._top(o['next_pic'], self._thumbs.get(sid) if r else None)
        self._bg(o['next_pic'], 'black' if r else 'header')
        self._text(o['next_name'], '%02d  %s' % (self._num(sid, r), r['name'] or sid) if r else 'Nothing next')
        self._fc(o['next_name'], 't1' if r else 'th')
        self._text(o['next_meta'], '%s · %s' % (r['start_tc'], clock(r['length'], False)) if r else '')

    # ---- per frame while the show moves ----

    def _readouts(self):
        e, o = self.e, self.o
        live, pv = self._live, e._pv
        r = e._rows.get(live) if live else None
        st = e.SceneTime.peekVal or 0.0
        # the live block: LIVE, or PREVIEW in its own colour with END PREVIEW
        if pv is not None:
            self._bg(o['live_chip'], 'info')
            self._fc(o['live_chip'], 'black')
            self._text(o['live_chip'], 'PREVIEW')
        else:
            self._bg(o['live_chip'], 'acc' if r else 'control')
            self._fc(o['live_chip'], 'white' if r else 'th')
            self._text(o['live_chip'], 'LIVE')
        self._show(o['end_pv'], pv is not None)
        self._bg(o['live_pic'], 'pv' if pv is not None else 'black')
        if r:
            length = r['length']
            self._text(o['live_time'], '%s / %s' % (clock(st), clock(length, False) if length else '—'))
            self._set(o['live_prog_fill'], 'rightanchor', round(min(1.0, max(0.0, st / length)), 4) if length else 0.0)
        else:
            self._text(o['live_time'], '')
            self._set(o['live_prog_fill'], 'rightanchor', 0.0)
        self._bg(o['live_prog_fill'], 'info' if pv is not None else 'acc')
        # the clock: source buttons, latency, state, transport, timecode
        src, state = e._src, e._state
        for s, _ in SOURCES:
            self._btn(o['src_' + s], s == src, 'acc')
        lat = e._clock.latency * 1000.0
        self._text(o['clk_lat'], 'LATENCY %d ms' % round(lat) if src in e.tl.EXTERNAL else '')
        drop = ''
        if src in e.tl.EXTERNAL:
            if src == 'timecode':
                kind = KINDS.get(getattr(e._tcop, 'OPType', ''), 'TIMECODE')
                label = '%s · %s fps' % (kind, e._sel_label())
            elif src == 'artnet':
                label = 'ART-NET · %s fps · port %d' % (e._sel_label(), int(e.ownerComp.par.Artnetport.eval()))
            else:
                label = 'CHOP SECONDS · %s' % (e._secop.path if e._secop is not None else 'no CHOP')
            held = state == 'LOCKED' and e._clock.held
            chip = ('HELD', 'ok') if held else {'LOCKED': ('LOCKED', 'ok'), 'FREEWHEEL': ('FREEWHEEL', 'warn')}.get(
                state, ('LOST', 'err'))
            drop = 'dropouts %d · glitches %d' % (e._clock.dropouts, e._clock.glitches)
        elif src == 'project':
            label, chip = 'TOUCHDESIGNER TIMELINE · %g fps' % e.ownerComp.parent().time.rate, ('TIMELINE', 'tm')
        else:
            label, chip = 'INTERNAL SHOW CLOCK', ('PLAYING' if e._show.playing else 'STOPPED',
                                                   'ok' if e._show.playing else 'tm')
        n = e._drops.last_minute(absTime.seconds)
        if n:
            drop = (drop + ' · ' if drop else '') + 'dropped %d' % n
        if pv is not None:
            nm = (r['name'] if r else pv['id']) or pv['id']
            label = '%s · OWN TIME' % (nm if len(nm) <= 18 else nm[:17] + '...')  # the chip says PREVIEW
            chip = ('PREVIEW', 'info')
        self._text(o['clk_label'], label)
        self._text(o['clk_chip'], chip[0])
        self._fc(o['clk_chip'], chip[1])
        self._text(o['clk_drop'], drop)
        self._fc(o['clk_dot'], 'err' if chip[1] == 'err' else ('warn' if chip[1] == 'warn' or e._status else 'ok'))
        if pv is not None:
            self._text(o['clk_tc'], e.tl.seconds_to_tc(st, e._sel_label()))
            self._fc(o['clk_tc'], 'info')
        else:
            self._text(o['clk_tc'], e.TcText.peekVal or '--:--:--:--')
            self._fc(o['clk_tc'], 't1')
        transport = pv is not None or src == 'internal'
        self._show(o['clk_tp'], True)
        playing = pv['play'] if pv is not None else e._show.playing
        self._btn(o['tp_play'], transport and playing, 'ok', dim=not transport)
        self._btn(o['tp_pause'], False, dim=not transport)
        self._btn(o['tp_stop'], False, dim=not transport)
        self._btn(o['tp_loop'], e._show.loop and src == 'internal', 'info', dim=src != 'internal')
        self._btn(o['tp_go'], False, dim=e._selected is None)
        sel = e._rows.get(e._selected) if e._selected else None
        self._text(o['tp_go'], 'GO FROM %s' % ('%02d' % self._num(e._selected, sel) if sel else 'SCENE'))
        if pv is not None:  # (the slot is narrow: the clock block says the rest)
            pos = '%s / %s' % (clock(pv['at']), clock(r['length'], False) if r and r['length'] else '—')
        elif src == 'internal':
            pos = e.tl.seconds_to_tc(e._show.pos, e._sel_label())
        else:
            pos = ''
        self._text(o['tp_pos'], pos)
        warn = e.RateWarning()
        self._show(o['clk_warn'], bool(warn))
        self._text(o['clk_warn'], warn)
        to_next = e.ToNext.peekVal
        self._text(o['next_label'], 'NEXT · in %s' % clock(to_next) if self._next and to_next is not None
                   else 'NEXT')
        # the playhead, in show seconds (a preview: its scene's Start TC + its own time)
        if pv is not None:
            ts = (r['start_sec'] + st) if r else None
        else:
            ts = e._t
        x = self._frac(ts) if ts is not None and self._ids else None
        on = x is not None and 0.0 <= x <= 1.0
        self._show(o['ph'], on)
        self._bg(o['ph'], 'info' if pv is not None else 'acc')
        if on:
            x = round(x, 5)
            self._set(o['ph'], 'leftanchor', x)
            self._set(o['ph'], 'rightanchor', x)
        # the set list: the live row, the selected row
        for k, row in enumerate(self._rows):
            if row is None or k >= len(self._ids):
                continue
            sid = self._ids[k]
            on, picked = sid == live, sid == e._selected
            self._bg(row, 'raised' if picked else ('sel' if on else 'panel'))
            self._set(row, 'leftborder', 'bordera' if on or picked else 'off')
            self._set(row, 'leftborderi', 'bordera' if on or picked else 'off')
            k2 = (row.id, 'bcol')
            want = 'info' if picked and not on else 'acc'
            if self._cache.get(k2) != want:
                self._cache[k2] = want
                row.par.borderar, row.par.borderag, row.par.borderab = rgb(want)
            self._fc(row.op('r_name'), 'warn' if sid in self._warn_rows else ('t1' if on or picked else 't2'))

    def _selected_card(self):
        """A scene picked in the set list: its card (picture, Start TC, length, bake, buttons) over its parameter
        list, in place of the live parameters."""
        e, o = self.e, self.o
        sid = e._selected
        r = e._rows.get(sid) if sid else None
        self._show(o['card'], r is not None)
        self._show(o['sel_close'], r is not None)
        if r is None:
            self._text(o['lp_label'], 'LIVE PARAMETERS')
            return False
        self._text(o['lp_label'], 'SCENE %02d · %s' % (self._num(sid, r), r['name'] or sid))
        self._top(o['card_pic'], self._thumbs.get(sid))
        n = r.get('channels') or 0
        lines = ['START TC   %s' % r['start_tc'], 'LENGTH     %s' % clock(r['length'], False), baked_text(r),
                 'COMP       %s' % (r['scene_comp'] or '—'), 'PARAMETERS %d (below)' % n]
        self._text(o['card_txt'], '\n'.join(lines))
        self._text(o['card_thumb'], 'THUMB' if sid not in e._thumb_errs else 'THUMB (failed)')
        self._param_list(sid, sid == e._live)
        return True

    # ---- the parameter list: KEYFRAMES' groups, a fixed pool of rows ----

    def _capacity(self, card):
        """Rows that fit under the list's head (and the card), from the panel's size now."""
        try:
            h = float(self.o['lp'].height) - 34 - 26 - (150 if card else 0)
        except Exception:  # noqa: BLE001
            h = 260.0
        return max(1, min(ROWS, int(h // 26)))

    def _param_list(self, sid, live):
        """Fill the row pool with the parameter list of `sid` (the extension's ParamRows: group rows and channel
        rows), only when that list (or its page, or what is shut) changed; the live scene's channel rows then show
        their values every frame (_live_values)."""
        e, o = self.e, self.o
        card = sid is not None and sid == e._selected
        cap = self._capacity(card)
        key = (sid, live, card, e._rev, id(e._chan_rows) if live else None,
               tuple(sorted(e._shut(sid))) if sid else (), self._lp_off, cap)
        if key == self._plist_key:
            return
        rows = e.ParamRows(sid) if sid else []
        off = max(0, min(self._lp_off, max(0, len(rows) - cap)))
        if off != self._lp_off:
            self._lp_off = off
            key = key[:6] + (off, cap)
        self._plist_key = key
        self._plist_sid, self._plist_live = sid, live
        vis = rows[off:off + cap]
        self._prows = vis
        self._chs = []
        binds = e._binds
        for k, c in enumerate(self._lp_pool):
            r = vis[k] if k < len(vis) else None
            self._show(c, r is not None)
            if r is None:
                continue
            self._fill_row(c, r)
            chan = r['kind'] == 'chan'
            i = r.get('bind') if live and chan else None
            for n in ('c_bar', 'c_val'):
                self._show(c.op(n), i is not None)
            st = c.op('c_state')
            if chan and i is None:
                miss = any(m[0] == r['channel'] for m in e._missing.get(sid, [])) if sid else False
                self._show(st, miss)
                self._text(st, 'MISSING')
                self._fc(st, 'err')
            elif not chan:
                self._show(st, False)
            else:
                self._show(st, True)
            self._show(c.op('c_back'), False)
            if i is None or i >= len(binds):
                continue
            b = binds[i]
            p = b.par
            try:
                lo, hi = (float(p.normMin), float(p.normMax)) if p is not None and b.kind in ('float', 'int') \
                    else (0.0, float(max(1, b.top)) if b.kind == 'menu' else 1.0)
                labels = list(p.menuLabels or ()) if p is not None and b.kind == 'menu' else None
            except Exception:  # noqa: BLE001 - its operator went away: the bar stays empty
                lo, hi, labels = 0.0, 1.0, None
            h = c.op('c_help')
            label = e._chan_rows[i]['name'] if i < len(e._chan_rows) else b.name
            if h is not None and h.text != label:
                h.text = label
            self._chs.append((i, c.op('c_bar/c_trk/c_fill'), c.op('c_val'), st, lo, hi, labels, b.kind,
                              c.op('c_back')))
        more = len(rows) > cap
        self._show(o['lp_pg'], more)
        if more:
            self._text(o['lp_info'], 'rows %d-%d of %d' % (off + 1, off + len(vis), len(rows)))
            self._btn(o['lp_prev'], False, dim=off == 0)
            self._btn(o['lp_next'], False, dim=off + cap >= len(rows))
        self._show(o['lp_none'], not rows and not card)
        self._text(o['lp_none'], 'This scene drives no parameters.' if self._live else 'Nothing live.')

    def _fill_row(self, c, r):
        """One row of a parameter list: indent, colour, twisty (a group's), name (a group's with its count)."""
        self._set(c.op('c_ind'), 'w', 2 + 14 * int(r['depth']))
        sw = c.op('c_sw')
        if r.get('color'):
            self._bg(sw, r['color'])
        else:
            self._bg(sw, 'border', 0.0)
        tw, nm = c.op('c_tw'), c.op('c_name')
        if r['kind'] == 'group':
            self._text(tw, '+' if r['collapsed'] else '−')
            self._show(tw, True)
            self._text(nm, '%s  %d' % (r['name'], r['count']))
            self._fc(nm, 't1')
        else:
            self._text(tw, '')
            self._show(tw, True)
            self._text(nm, r['name'])
            self._fc(nm, 't2')

    def _channels(self):
        """The live scene's parameter list (nothing selected)."""
        self._param_list(self._live, True)
        self._live_values()

    def _live_values(self):
        """Every frame: the live scene's channel rows on this page (value, bar, state, the give-back button)."""
        e, o = self.e, self.o
        rows, binds = e._chan_rows, e._binds
        over = False
        for i, fill, val, chip, lo, hi, labels, kind, back in self._chs:
            if i >= len(rows):
                continue
            row = rows[i]
            state, v = row['state'], row['value']
            label, key = STATES.get(state, (state.upper(), 'tm'))
            self._text(chip, label)
            self._fc(chip, key)
            self._show(back, state == 'overridden')
            if state == 'overridden' and binds[i].par is not None:
                try:
                    v = float(binds[i].par.eval()) if kind != 'menu' else float(binds[i].par.menuIndex)
                except Exception:  # noqa: BLE001
                    pass
            if state in ('missing', 'refused'):
                v = None  # not driven: no value to show
            self._text(val, value_text(v, kind, labels))
            f = 0.0 if v is None or hi == lo else min(1.0, max(0.0, (v - lo) / (hi - lo)))
            self._set(fill, 'rightanchor', round(f, 3))
            self._bg(fill, BARS.get(state, 'border'))
        over = any(r['state'] == 'overridden' for r in rows)
        self._fc(o['back'], 'warn' if over else 'th')

    def _row_click(self, name, panel):
        """A click in the parameter list: a twisty (or a group's name) opens or shuts it; a channel's name selects
        its operator; its bar takes it by hand; BACK gives it back."""
        e = self.e
        k = row_index(panel, 'ch', 0)
        r = self._prows[k] if k is not None and k < len(self._prows) else None
        if r is None:
            return
        sid = self._plist_sid
        if r['kind'] == 'group':
            if name in ('c_tw', 'c_name') and sid:
                return e.ToggleGroup(sid, r['id'])
            return
        i = r.get('bind') if self._plist_live else None
        if name == 'c_name':
            if i is not None and i < len(e._binds):
                return e.HomeOp(e._binds[i].path)
            path = self._bound_path(sid, r['channel'])
            return e.HomeOp(path) if path else None
        if i is None or i >= len(e._binds):
            return
        b = e._binds[i]
        if name == 'c_back':
            return e.BackToTimeline(b.cid)
        if name == 'c_bar':
            ch = next((x for x in self._chs if x[0] == i), None)
            if ch is None:
                return
            u = self._drag_u
            lo, hi = ch[4], ch[5]
            return e.OverridePar(b.cid, lo + min(1.0, max(0.0, float(u))) * (hi - lo))

    def _bound_path(self, sid, cid):
        bt = self.e._root.op('bind_' + self.e.tl.safe_id(sid)) if sid else None
        row = bt.row(cid) if bt is not None else None
        return row[1].val if row is not None else None

    # ---- CURVES ----

    def _cv_scene(self):
        """The scene CURVES shows: the one selected in the set list, else the live one, else the first."""
        e = self.e
        for sid in (e._selected, e._live):
            if sid and sid in e._rows:
                return sid
        return min(e._rows, key=lambda k: (e._rows[k]['order'], k)) if e._rows else None

    def _cv_channels(self, sid):
        """The channel ids CURVES draws for its selection: one channel, or every channel of a group (any depth)."""
        sel = self._cv_sel.get(sid)
        rows = self.e.ParamRows(sid, shut=()) if sid else []
        chans = [r for r in rows if r['kind'] == 'chan']
        if sel is None or not rows:
            return [chans[0]] if chans else []
        if sel[0] == 'chan':
            hit = [r for r in chans if r['channel'] == sel[1]]
            return hit or ([chans[0]] if chans else [])
        out, depth = [], None
        for r in rows:
            if depth is None:
                if r['kind'] == 'group' and r['id'] == sel[1]:
                    depth = r['depth']
                continue
            if r['depth'] <= depth:
                break
            if r['kind'] == 'chan':
                out.append(r)
        return out[:CV_MAX]

    def _curves_list(self, sid):
        """CURVES' parameter list (its own pool and page, the selection lit), only when it changed."""
        e, o = self.e, self.o
        cap = CV_ROWS
        key = (sid, e._rev, tuple(sorted(e._shut(sid))) if sid else (), self._cv_off, self._cv_sel.get(sid))
        if key == self._cv_key:
            return
        rows = e.ParamRows(sid) if sid else []
        off = max(0, min(self._cv_off, max(0, len(rows) - cap)))
        self._cv_off = off
        self._cv_key = key[:3] + (off, key[4])
        vis = rows[off:off + cap]
        self._cv_rows = vis
        sel = self._cv_sel.get(sid)
        if sel is None:
            first = next((r for r in rows if r['kind'] == 'chan'), None)
            sel = ('chan', first['channel']) if first else None
        for k, c in enumerate(self._cv_pool):
            r = vis[k] if k < len(vis) else None
            self._show(c, r is not None)
            if r is None:
                continue
            self._fill_row(c, r)
            on = sel is not None and ((r['kind'] == 'chan' and sel == ('chan', r['channel'])) or
                                      (r['kind'] == 'group' and sel == ('group', r['id'])))
            self._bg(c, 'raised' if on else 'panel')
            g = c.op('c_g')
            if r['kind'] == 'group':
                self._text(g, '')
            else:
                grade = self._cv_grades.get((sid, r['channel']))
                self._text(g, GRADE_TEXT.get(grade, ''))
                self._fc(g, GRADE_KEY.get(grade, 'th'))
        more = len(rows) > cap
        self._show(o['cv_pg'], more)
        if more:
            self._text(o['cv_info'], 'rows %d-%d of %d' % (off + 1, off + len(vis), len(rows)))
        self._cv_dirty = True

    def _curves_click(self, name, panel):
        e = self.e
        sid = self._cv_scene()
        if name == 'cv_close':
            return self._set_view('show')
        if name in ('cv_zin', 'cv_zout', 'cv_left', 'cv_right', 'cv_fit', 'cv_follow'):
            return self._cv_zoom(name, sid)
        if name in ('cv_prev', 'cv_next'):
            self._cv_off = max(0, self._cv_off + (CV_ROWS if name == 'cv_next' else -CV_ROWS))
            return
        k = row_index(panel, 'cv', 0)
        r = self._cv_rows[k] if k is not None and k < len(self._cv_rows) else None
        if r is None or not sid:
            return
        if r['kind'] == 'group':
            if name == 'c_tw':
                return e.ToggleGroup(sid, r['id'])
            self._cv_sel[sid] = ('group', r['id'])
        else:
            self._cv_sel[sid] = ('chan', r['channel'])
        self._cv_dirty = True

    def _cv_zoom(self, name, sid):
        r = self.e._rows.get(sid) if sid else None
        length = max(1.0, float(r['length'] or 0.0)) if r else 1.0
        t0, t1 = self._cv_win or (0.0, length)
        span = t1 - t0
        if name == 'cv_fit':
            self._cv_win = None
        elif name == 'cv_follow':
            self._cv_follow = not self._cv_follow
        elif name in ('cv_zin', 'cv_zout'):
            mid = self._cv_ph if (self._cv_follow and self._cv_ph is not None and t0 <= self._cv_ph <= t1) \
                else (t0 + t1) / 2.0
            span = max(0.25, min(length * 1.2, span * (0.5 if name == 'cv_zin' else 2.0)))
            self._cv_win = (mid - span / 2.0, mid + span / 2.0)
        else:
            d = span * 0.25 * (1 if name == 'cv_right' else -1)
            self._cv_win = (t0 + d, t1 + d)
        self._cv_dirty = True

    def _curves_tick(self):
        """Every frame CURVES is open: the playhead; one row's grade (round robin); the plot redrawn when something
        in it changed (a few times a second while the live scene records)."""
        e, o = self.e, self.o
        sid = self._cv_scene()
        self._curves_list(sid)
        r = e._rows.get(sid) if sid else None
        length = max(1.0, float(r['length'] or 0.0)) if r else 1.0
        live = sid is not None and sid == e._live
        ph = (e.SceneTime.peekVal or 0.0) if live else None
        self._cv_ph = ph
        t0, t1 = self._cv_win or (0.0, length)
        if ph is not None and self._cv_follow and self._cv_win is not None and not t0 <= ph <= t1:
            span = t1 - t0
            self._cv_win = (ph - span * 0.1, ph + span * 0.9)  # the page moves with the playhead
            t0, t1 = self._cv_win
            self._cv_dirty = True
        x = None if ph is None else (ph - t0) / (t1 - t0)
        on = x is not None and 0.0 <= x <= 1.0
        self._show(o['cv_ph'], on)
        if on:
            self._set(o['cv_ph'], 'leftanchor', round(x, 5))
            self._set(o['cv_ph'], 'rightanchor', round(x, 5))
        chans = [x['channel'] for x in self._cv_rows if x['kind'] == 'chan']
        if chans and sid:
            self._cv_rr = (self._cv_rr + 1) % len(chans)
            cid = chans[self._cv_rr]
            d = e.CurveData(sid, cid)
            if d is not None:
                g = worst_grade(e.tl, d)
                if self._cv_grades.get((sid, cid)) != g:
                    self._cv_grades[(sid, cid)] = g
                    self._cv_key = None
        self._cv_n += 1
        if self._cv_dirty or (live and self._cv_n % 15 == 0):
            self._cv_dirty = False
            self._cv_paint(sid, t0, t1)

    def _cv_paint(self, sid, t0, t1):
        """Gather what the plot draws (the extension's CurveData per channel), write the legend, cook the plot."""
        e, o, tl = self.e, self.o, self.e.tl
        rows = self._cv_channels(sid) if sid else []
        r = e._rows.get(sid) if sid else None
        curves = []
        for row in rows:
            d = e.CurveData(sid, row['channel'])
            if d is not None:
                d['name'], d['color'] = row['name'], row.get('color')
                curves.append(d)
        self._cv_curves, self._cv_span = curves, (t0, t1)
        one = len(curves) == 1
        what = (curves[0]['name'] if one else '%d parameters (each in its own range)' % len(curves)) if curves \
            else 'no parameter'
        self._text(o['cv_title'], 'CURVES · %s · %s' % ((r['name'] or sid) if r else 'no scene', what))
        self._show(o['cv_none'], not curves)
        self._text(o['cv_none'], 'No scene to draw: bake one from StruKture.' if not r else
                   'This scene has no table yet (it is being sampled) or drives nothing.')
        self._text(o['cv_t0'], clock(max(0.0, t0)))
        self._text(o['cv_t1'], clock(max(0.0, t1)))
        if one:
            self._text(o['cv_hi'], value_text(curves[0]['hi'], 'float', None))
            self._text(o['cv_lo'], value_text(curves[0]['lo'], 'float', None))
        else:
            self._text(o['cv_hi'], '100%' if curves else '')
            self._text(o['cv_lo'], '0%' if curves else '')
        ref = any(c['reference'] is not None for c in curves)
        act = any(c['actual'] is not None for c in curves)
        self._text(o['cv_l_ref'], 'REFERENCE (StruKture)' if ref else 'NO REFERENCE (bake again to send it)')
        self._text(o['cv_l_act'], 'ACTUAL' if act else 'ACTUAL (while it plays live)')
        self._cv_diff(o['cv_d1'], 'REFERENCE vs TD KEYS', [(c['name'], c['refKeys']) for c in curves], tl,
                      'StruKture sent no reference curves with this bake.')
        self._cv_diff(o['cv_d2'], 'TD KEYS vs ACTUAL', [(c['name'], c['keysActual']) for c in curves], tl,
                      'ACTUAL is recorded while CURVES is open and this scene plays live.')
        top = o['cv_top']
        top.cook(force=True)

    def _cv_diff(self, o, label, items, tl, none):
        best = None
        for name, (m, frac, n) in items:
            if m is not None and (best is None or frac > best[2]):
                best = (name, m, frac, n)
        if best is None:
            self._text(o, '%s   %s' % (label, none))
            self._fc(o, 'th')
            return
        name, m, frac, n = best
        where = ' (%s)' % name if len(items) > 1 else ''
        self._text(o, '%s   max %s = %s of the range%s · %d frames' % (label, num_text(m), pct_text(frac), where, n))
        self._fc(o, GRADE_KEY.get(tl.diff_grade(frac), 'th'))

    def curve_image(self, script_op):
        """The plot (from the Script TOP cv_top's onCook): the curves gathered by _cv_paint, as an RGBA image the
        size of the plot panel."""
        import numpy as np
        o = self.o
        try:
            w = int(max(200, min(2400, o['cv_plot'].width)))
            h = int(max(120, min(1400, o['cv_plot'].height)))
        except Exception:  # noqa: BLE001
            w, h = 1000, 400
        img = np.empty((h, w, 4), np.uint8)
        img[...] = rgb255('canvas') + [255]
        curves = getattr(self, '_cv_curves', [])
        t0, t1 = getattr(self, '_cv_span', (0.0, 1.0))
        if not curves or t1 <= t0:
            script_op.copyNumpyArray(img)
            return
        rate = curves[0]['rate']
        f0, f1 = t0 * rate, t1 * rate
        n = len(curves[0]['keys'])
        # outside the scene: darker; grid: quarters of the range, time ticks
        xs = np.linspace(t0, t1, w + 1)[:-1]
        img[:, (xs < 0) | (xs > (n - 1) / rate)] = rgb255('body') + [255]
        pad = 6
        for q in (0.0, 0.25, 0.5, 0.75, 1.0):
            y = int(round(pad + q * (h - 1 - 2 * pad)))
            img[y, :] = rgb255('border') + [255]
        step = next((s for s in (0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600) if s * w / (t1 - t0) >= 70), 600)
        for t in np.arange(np.ceil(t0 / step) * step, t1, step):
            x = int((t - t0) / (t1 - t0) * w)
            if 0 <= x < w:
                img[:, x] = rgb255('border') + [255]
        one = len(curves) == 1
        for c in curves:
            lo, hi = (c['lo'], c['hi']) if one else (min(c['lo'], c['hi']), max(c['lo'], c['hi']))
            col = rgb255(c['color']) if (c['color'] and not one) else rgb255('info')
            if c['reference'] is not None:
                draw_curve(img, c['reference'], f0, f1, lo, hi, rgb255('tm'), 2, pad)
            draw_curve(img, c['keys'], f0, f1, lo, hi, col, 1 if c['reference'] is not None else 1, pad)
            if c['actual'] is not None:
                draw_curve(img, c['actual'], f0, f1, lo, hi, rgb255('acc'), 0, pad)
        script_op.copyNumpyArray(img)

    # ---- SETTINGS ----

    def _settings_view(self):
        e, o, P = self.e, self.o, self.e.ownerComp.par
        for tab, _ in TABS:
            self._show(o['set_' + tab], tab == self._tab)
            self._btn(o['tab_' + tab], tab == self._tab, 'acc')
        src = e._src
        for key, label, kind, par, opts, when in SETTINGS_UI[self._tab]:
            row = o.get('s_' + key)
            if row is None:
                continue
            self._show(row, self._when(when, src, P))
            p = getattr(P, par, None) if par else None
            if par and p is None:  # a component built before this setting: its upgrade adds it
                continue
            if kind == 'choice':
                cur = p.eval() if p is not None else None
                if par == 'Clocksource':
                    cur = src
                for i, (v, lab) in enumerate(opts):
                    b = o.get('s_%s_%d' % (key, i))
                    if b is None:
                        continue
                    if par in ('Monitor', 'Programmonitor'):
                        self._show(b, i < len(monitors))
                    self._btn(b, cur == v, 'acc')
            elif kind == 'pick':
                v = p.eval() if p is not None else None
                if p is not None and p.isOP:
                    text = v.path if v is not None else '— none —'
                elif p is not None and p.isMenu:
                    text = p.menuLabels[p.menuIndex] if p.menuNames else str(v)
                else:
                    text = str(v) if v else '— first channel —'
                self._text(o['s_%s_v' % key], text)
            elif kind == 'field':
                f = o.get('s_%s_f' % key)
                if f is not None:
                    self._text(f, str(p.eval()) if p is not None else '')
                    if opts == 'password':
                        self._set(f, 'type', 'string' if self._pin_shown else 'password')
            elif kind == 'nudge':
                v = p.eval()
                txt = ('%d' % v) if p.isInt else ('%g' % round(float(v), 3))
                self._text(o['s_%s_f' % key], txt)
                info = o.get('s_%s_i' % key)
                if info is not None and key == 'latency':
                    m = e._latency_set
                    self._text(info, 'measured by StruKture %s: %g ms' % (
                        time.strftime('%H:%M', time.localtime(m[1])), m[0]) if m else 'StruKture\'s MEASURE sets it')
        if self._tab == 'clock':
            self._text(o['s_readout'], self._source_readout())
            cook, rate = float(project.cookRate), e._srate
            same = e.tl.same_rate(cook, rate)
            self._text(o['s_cook_v'], 'TD %g fps · show %g fps%s · dropped %d (%d last min)' % (
                cook, rate, '' if same else ' · DIFFERENT', e._drops.total,
                e._drops.last_minute(absTime.seconds)))
            self._fc(o['s_cook_v'], 't3' if same else 'warn')
            a = e.ownerComp.op('ltc_audio_in')
            self._text(o['s_ltc_v'], 'built: %s' % a.par.device.menuLabels[a.par.device.menuIndex] if a is not None
                       else 'builds an Audio Device In (0.05 s) + LTC In')
        elif self._tab == 'link':
            self._text(o['s_linkstate_v'], self._link_text(False))
            local = P.Network.eval() == 'local' or not P.Pin.eval()
            self._text(o['s_linkurl_v'], 'http://%s:%d/strukture/v1/status' % (
                '127.0.0.1' if local else '<this computer>', int(P.Port.eval())))
            self._text(o['s_pinshow_0'], 'HIDE PIN' if self._pin_shown else 'SHOW PIN')
        elif self._tab == 'scenes':
            d = e._sidecar_dir()
            self._text(o['s_folder_l'], 'SIDECAR FOLDER')
            self._text(o['s_folder_v'], d or 'save the project first')
            kind = e.DefaultTemplate()
            src, tpl = e.CustomTemplate()
            if kind in ('2d', '3d'):
                info = 'build the %s template (follows the output resolution)' % kind.upper()
            elif src == 'comp':
                info = 'copy %s' % tpl.path
            elif src == 'tox':
                info = 'load %s' % tpl.replace('\\', '/').rsplit('/', 1)[-1]
            else:
                info = 'CUSTOM is not set: give Template COMP or Template .tox'
            self._text(o['s_tplinfo_v'], info)
            self._scene_list()
        elif self._tab == 'output':
            prog = e.ownerComp.op('program')
            self._text(o['s_progout_v'], '%s (the TOP out of this component)' % prog.path if prog is not None else '—')
            w = self.win
            self._text(o['s_window_v'], 'open' if w is not None and w.isOpen else 'closed')
            for i, m in enumerate(list(monitors)[:4]):
                for key in ('monitor', 'progmon'):
                    b = o.get('s_%s_%d' % (key, i))
                    if b is not None:
                        self._text(b, '%d · %dx%d%s' % (i + 1, m.width, m.height, ' MAIN' if m.isPrimary else ''))
            pw = e.ownerComp.op('program_window')
            self._text(o['s_progwin_v'], 'open' if pw is not None and pw.isOpen else 'closed')
            mine = w is not None and project.performWindowPath == w.path
            self._text(o['s_perform_v'], 'F1 opens this display' if mine else 'F1 opens %s' % project.performWindowPath)
            self._text(o.get('s_outfmt_v'), '%s  ·  %s renders at it' % (e.tl.output_label(e.OutputFormat()),
                                                                         prog.path if prog is not None else 'program'))
            me = 'op.Strukture' if e.ownerComp.par.opshortcut.eval() == 'Strukture' else "op('%s')" % \
                e.ownerComp.path
            self._text(o.get('s_outexpr_v'), '%s.par.Resw · Resh · Aspect · Fit' % me)
        elif self._tab == 'gpu':
            self._gpu_view()
        if self._picker:
            self._picker_view()

    @staticmethod
    def _when(when, src, P):
        """Does a SETTINGS row show: always (None), for these clock sources, or while {parameter: value} holds."""
        if when is None:
            return True
        if isinstance(when, dict):
            return all(getattr(P, k, None) is not None and getattr(P, k).eval() == v for k, v in when.items())
        return src in when

    def _gpu_view(self):
        """SETTINGS › GPU: how the card is read, the latest unload, and each scene COMP's state and memory."""
        e, o = self.e, self.o
        mon, u = e.Gpu, e._unloader
        if mon is None:
            card = 'no GPU monitor (tl_gpu is missing: upgrade the component)'
        elif mon.source == 'nvml':
            card = '%s  ·  NVIDIA library, %d reads a second' % (mon.card['name'], e.tg.POLLS_PER_S)
        elif mon.source == 'td':
            card = 'GPU %d  ·  Perform CHOP (%s)' % (mon.nvml.index, mon.nvml.why or 'no NVIDIA library')
        else:
            card = 'read while the strip shows'
        self._text(o.get('s_gcard_v'), card)
        last = u.last
        self._text(o.get('s_glast_v'), '%s  ·  %d operator%s  ·  %d frame%s  ·  worst %.2f ms  ·  %s' % (
            last['comp'].rsplit('/', 1)[-1], last['items'], '' if last['items'] == 1 else 's', last['frames'],
            '' if last['frames'] == 1 else 's', last['worst'], last['method'].upper()) if last else 'none yet')
        mem = e.GpuMemory()
        order = [p for _, p in e._song_comps() if p in e._managed]
        comps = list(dict.fromkeys(order)) + sorted(e._managed - set(order))
        lines = ['%-34s %-11s %s' % ('SCENE COMP', 'STATE', 'MEMORY')]
        total = 0.0
        for path in comps:
            st = e.GpuState(path)
            mb = mem.get(path)
            total += mb or 0.0
            if st == 'unloading':
                n = u.pending(path, e._frame)
                st = 'unloading' if not n else 'in %d fr' % n
            name = path if len(path) <= 34 else '...' + path[-31:]
            lines.append('%-34s %-11s %s' % (name, st.upper(), e.tg.mem_text(mb) or '-'))
        if not comps:
            lines.append('no scene COMPs yet')
        lines.append('')
        lines.append('SCENE COMPS %s  ·  CONTROL COOK %s  ·  UNLOAD GPU %s' % (
            e.tg.mem_text(total), 'ON' if e._control_cook else 'OFF', 'ON' if u.active else 'OFF'))
        c = mon.card if mon is not None else None
        if c and c.get('vramUsedGb') is not None:
            lines.append('CARD VRAM %.1f / %.1f GB (every program on it)' % (c['vramUsedGb'], c['vramTotalGb'] or 0.0))
        self._text(o.get('s_gpu_readout'), '\n'.join(lines))

    def _source_readout(self):
        e = self.e
        src, c = e._src, e._clock
        lines = ['SOURCE      %s' % dict(SOURCES).get(src, src)]
        if src == 'timecode':
            o = e._tcop
            tc = getattr(o, 'timecode', None) if o is not None and o.valid else None
            lines.append('OP          %s' % (('%s (%s)' % (o.path, KINDS.get(o.OPType, o.OPType))) if o is not None
                                              else 'none: PICK one, or + CREATE LTC INPUT'))
            if tc is not None:
                lines.append('RAW         %02d:%02d:%02d:%02d · %g fps%s' % (tc.hour, tc.minute, tc.second, tc.frame,
                                                                        tc.fps, ' DF' if tc.dropFrame else ''))
        elif src == 'artnet':
            a = e._art
            P = e.ownerComp.par
            lines.append('LISTENING   UDP %d · %s' % (int(P.Artnetport.eval()), 'this computer'
                                                    if P.Artnetaddress.eval() == '127.0.0.1' else 'all adapters'))
            lines.append('PACKETS     %d ArtTimeCode' % e._art_packets)
            if a is not None:
                lines.append('RAW         %02d:%02d:%02d:%02d · %s fps · %.1f s ago' % (
                    a[0], a[1], a[2], a[3], a[4], max(0.0, absTime.seconds - a[5])))
        elif src == 'chop':
            v = e._chop_seconds()
            lines.append('CHANNEL     %s%s' % (e._secop.path if e._secop is not None else 'no CHOP',
                                               ':' + e._secchan if e._secchan else ''))
            lines.append('RAW         %s' % ('%.3f s' % v if v is not None else 'none'))
        if src in e.tl.EXTERNAL:
            lines.append('CLOCK       %s%s' % (e._state, ' · held' if c.held else ''))
            lines.append('SHOW TIME   %s' % (e.TcText.peekVal or '--:--:--:--'))
            lines.append('DROPOUTS    %d    GLITCHES %d    JUMPS %d' % (c.dropouts, c.glitches, c.jumps))
            lines.append('LATENCY     %g ms' % round(c.latency * 1000.0, 3))
        elif src == 'internal':
            lines.append('POSITION    %s · %s' % (e.tl.seconds_to_tc(e._show.pos, e._sel_label()),
                                                  'playing' if e._show.playing else 'stopped'))
            lines.append('LOOP SCENE  %s' % ('on' if e._show.loop else 'off'))
        else:
            lines.append('SHOW TIME   %s' % (e.TcText.peekVal or '--:--:--:--'))
        return '\n'.join(lines)

    def _setting_row(self, key):
        for rows in SETTINGS_UI.values():
            for r in rows:
                if r[0] == key:
                    return r
        return None

    def _setting_click(self, name):
        e = self.e
        rest = name[2:]
        key, _, part = rest.rpartition('_')
        row = self._setting_row(key)
        if row is None:
            return
        _, label, kind, par, opts, _ = row
        P = e.ownerComp.par
        if kind == 'choice' and part.isdigit():
            v = opts[int(part)][0]
            return e.SetSetting(par, v)
        if kind == 'pick' and part == 'pick':
            return self._open_picker(label, e.Candidates(opts), ('set', par))
        if kind == 'nudge' and part in ('dn', 'up', 'dn2', 'up2'):
            steps = opts[0]
            step = steps[-1] if part.endswith('2') else steps[0]
            v = float(getattr(P, par).eval()) + (step if part.startswith('up') else -step)
            return e.SetSetting(par, round(v, 6))
        if kind == 'action':
            act = opts[int(part)][0] if part.isdigit() else part
            if act == 'ltc':
                return self._open_picker('AUDIO INPUT FOR LTC', e.Candidates('audio'), ('ltc',))
            if act == 'pinshow':
                self._pin_shown = not self._pin_shown
                return
            if act == 'folder':
                return e.OpenFolder()
            if act == 'scan':
                return e.BrowseScenesFolder()
            if act == 'winopen':
                return e.OpenDisplay(False)
            if act == 'winfill':
                return e.OpenDisplay(True)
            if act == 'winclose':
                return e.CloseDisplay()
            if act == 'match':
                return e.MatchCookRate()
            if act == 'performuse':
                return e.UsePerformWindow()
            if act == 'performon':
                return e.Perform(True)
            if act == 'pwopen':
                return e.OpenProgramWindow()
            if act == 'pwclose':
                return e.CloseProgramWindow()

    def _commit(self, panel, value):
        """A field typed in and committed (Enter, or focus moved away; Esc cancels in the field itself)."""
        self._editing = None
        if panel is None:
            return
        n = panel.name
        if n == 'gen_name_f':
            if self._gen is not None and isinstance(value, str) and value.strip():
                self._gen['name'], self._gen['named'] = value.strip(), True
            self._cache.pop((panel.id, 'text'), None)
            return
        if not (n.startswith('s_') and n.endswith('_f')):
            return
        row = self._setting_row(n[2:-2])
        if row is None:
            return
        par = row[3]
        v = value.strip() if isinstance(value, str) else value
        prev = getattr(self.e.ownerComp.par, par).eval() if par else None
        self.e.SetSetting(par, v)
        self._cache.pop((panel.id, 'text'), None)  # show what it took, not what was typed
        if par == 'Scenesfolder' and v and v != prev and os.path.isdir(v):  # a folder typed: its review, no dialog
            self.e.ScanFolder(v)

    def _scene_list(self):
        """SETTINGS › SCENES: every song with its scene COMP (StruKture's or given here) and whether it is baked."""
        e, o = self.e, self.o
        songs = e.SongRows()
        ids = [sid for sid, _, _ in songs]
        pages = max(1, (len(ids) + SCENE_ROWS - 1) // SCENE_ROWS)
        self._sc_page = min(self._sc_page, pages - 1)
        first = self._sc_page * SCENE_ROWS
        files = e._thumb_files()
        for i in range(SCENE_ROWS):
            row = o.get('sc_%d' % i)
            if row is None:
                continue
            k = first + i
            self._show(row, k < len(songs))
            if k >= len(songs):
                continue
            sid, song, r = songs[k]
            song = song or {}
            name = song.get('name') or (r['name'] if r else '') or sid
            comp = song.get('sceneComp') or (r['scene_comp'] if r else '')
            self._text(o['sc_%d_name' % i], '%02d  %s' % (k + 1, name))
            v = o['sc_%d_v' % i]
            self._text(v, (comp + ('  ·  given here' if song.get('assignedBy') == 'td' else '')) if comp else
                       'drop a COMP or .tox here, PICK, or + NEW')
            self._fc(v, 't3' if comp else 'warn')
            st = o.get('sc_%d_st' % i)
            if st is not None:
                label, key = ('BAKED', 'ok') if r else (('NOT BAKED', 'th') if comp else ('NO SCENE', 'warn'))
                self._text(st, label)
                self._fc(st, key)
            self._show(o.get('sc_%d_new' % i), not comp)
            self._show(o['sc_%d_thumb' % i], r is not None)
            self._show(o['sc_%d_remove' % i], r is not None)
            if r is not None:
                self._text(o['sc_%d_thumb' % i], 'REGRAB' if e._has_thumb(sid, files) else 'THUMB')
        self._text(o['sc_page'], 'songs %d-%d of %d' % (min(first + 1, len(ids)), min(first + SCENE_ROWS, len(ids)),
                                                        len(ids)) if ids else 'no set list yet')
        self._sc_ids = ids

    def _scene_click(self, name, panel):
        e = self.e
        if name == 'sc_prev':
            self._sc_page = max(0, self._sc_page - 1)
            return
        if name == 'sc_next':
            self._sc_page += 1
            return
        parts = name.split('_')
        if len(parts) < 3 or not parts[1].isdigit():
            return
        k = self._sc_page * SCENE_ROWS + int(parts[1])
        ids = self._sc_ids
        if k >= len(ids):
            return
        sid, act = ids[k], parts[2]
        song = e.Song(sid) or {}
        label = song.get('name') or (e._rows[sid]['name'] if sid in e._rows else '') or sid
        if act == 'comp':
            return self._open_picker('SCENE COMP FOR %s' % label, e.Candidates('scenecomp') or e.Candidates('comp'),
                                     ('assign', sid))
        if act == 'new':
            return self._open_gen(sid)
        if act == 'thumb' and sid in e._rows:
            return e.GrabThumb(sid, e._thumb_at(sid))
        if act == 'remove' and sid in e._rows:
            if e._confirm.ask(('remove', sid), absTime.seconds):
                return e.RemoveScene(sid)
            return e.Note('Click REMOVE again within 2 s to remove %s from TouchDesigner (StruKture can bake it '
                          'again).' % label, 2.5)

    # ---- drops: a COMP or a .tox on a song's row ----

    def _drop_song(self, panel):
        k = row_index(panel, 'row')
        if k is not None and 0 <= k < len(self._ids):
            return self._ids[k]
        k = row_index(panel, 'sc_', 0)
        if k is not None and self._view == 'settings' and self._tab == 'scenes':
            k += self._sc_page * SCENE_ROWS
            return self._sc_ids[k] if k < len(self._sc_ids) else None
        return None

    def drop(self, panel, items, do):
        """From drop_callbacks: one COMP (from a network) or one .tox file over a song's row is taken (True); `do`:
        it was dropped, and becomes the song's scene COMP. One folder (from Explorer) anywhere on the display becomes
        SCENES FOLDER, matched to the songs for review (ADD SCENES FROM FOLDER)."""
        e = self.e
        if len(items) == 1 and e.FolderOf(items[0]) is not None:
            if do:
                e.DropFolder(items[0])
                self.redraw()
            return True
        sid = self._drop_song(panel)
        if sid is None or len(items) != 1 or not e.DropAccept(items[0]):
            return False
        if do:
            try:
                e.DropOnSong(sid, items[0])
            except e.tl.PayloadError as err:
                e.Note(err.message)
            self.redraw()
        return True

    # ---- ADD SCENES FROM FOLDER and REPLACE / KEEP BOTH ----

    def _overlays(self):
        e, o = self.e, self.o
        rv = e._review
        if 'review' in o:
            self._show(o['review'], rv is not None)
            if rv is not None:
                self._review_view(rv)
        a = e._ask
        if 'ask' in o:
            self._show(o['ask'], a is not None)
            if a is not None:
                fn = a['path'].replace('\\', '/').rsplit('/', 1)[-1]
                self._text(o['ask_text'], 'Scenes Root already holds a COMP named %s.\n\nREPLACE it with %s, or KEEP '
                                          'BOTH (%s loads with a new name)?' % (a['name'], fn, fn))

    def _review_view(self, rv):
        e, o = self.e, self.o
        if self._rv_key != id(rv):
            self._rv_key, self._rv_page = id(rv), 0
        files = rv['files']
        pages = max(1, (len(files) + RV_ROWS - 1) // RV_ROWS)
        self._rv_page = min(self._rv_page, pages - 1)
        first = self._rv_page * RV_ROWS
        names = {x['id']: x.get('name') or x['id'] for x in e._setlist['songs']}
        self._text(o['rv_folder'], rv['folder'])
        none = not rv['match']  # no file named like a song: said plainly, so the review does not look empty-handed
        self._text(o['rv_hint'], 'No file name matched a song: pick a song for each file (click — not loaded —).'
                   if none else 'Each .tox file, and the song it becomes the scene COMP of (matched by name). Click a '
                   'song to pick another, or none.')
        self._fc(o['rv_hint'], 'warn' if none else 'th')
        for i in range(RV_ROWS):
            row = o.get('rv%d' % i)
            k = first + i
            self._show(row, k < len(files))
            if k >= len(files):
                continue
            fn = files[k]
            sid = rv['pick'].get(fn)
            self._text(o['rv%d_file' % i], fn)
            b = o['rv%d_song' % i]
            self._text(b, names.get(sid, sid) if sid else '— not loaded —')
            self._fc(b, 't1' if sid else 'th')
            chip = o['rv%d_score' % i]
            sc = rv['score'].get(fn) if rv['match'].get(fn) == sid else None
            self._show(chip, sid is not None)
            if sid is not None:
                self._text(chip, ('MATCH %d%%' % round(sc * 100)) if sc is not None else 'BY HAND')
                self._fc(chip, 'ok' if sc is not None and sc >= 0.85 else 'warn' if sc is not None else 'info')
        loading = set(rv['pick'].values())
        unmatched = [f for f in files if f not in rv['pick']]
        left = [names[x] for x in names if x not in loading]
        parts = []
        if unmatched:
            parts.append('Not loaded: %d file%s (%s).' % (len(unmatched), '' if len(unmatched) == 1 else 's',
                                                          ', '.join(unmatched[:6]) + (' …' if len(unmatched) > 6 else '')))
        if left:
            parts.append('Songs without a file here: %d (%s).' % (len(left), ', '.join(left[:6]) +
                                                                   (' …' if len(left) > 6 else '')))
        self._text(o['rv_left'], '  '.join(parts) or 'Every file has a song, every song a file.')
        self._btn(o['rv_keep'], rv['mode'] == 'keep', 'acc')
        self._btn(o['rv_replace'], rv['mode'] == 'replace', 'warn')
        self._text(o['rv_sum'], '%d of %d files load' % (len(rv['pick']), len(files)))
        self._text(o['rv_page'], 'files %d-%d of %d' % (first + 1, min(first + RV_ROWS, len(files)), len(files)))
        self._btn(o['rv_prev'], False, dim=self._rv_page == 0)
        self._btn(o['rv_next'], False, dim=self._rv_page >= pages - 1)

    def _review_click(self, name):
        e = self.e
        rv = e._review
        if name == 'rv_close':
            return e.CloseReview()
        if name == 'rv_apply':
            return e.ApplyReview()
        if name in ('rv_keep', 'rv_replace'):
            return e.ReviewMode(name[3:])
        if name == 'rv_prev':
            self._rv_page = max(0, self._rv_page - 1)
            return
        if name == 'rv_next':
            self._rv_page += 1
            return
        m = re.match(r'^rv(\d+)_song$', name)
        if m and rv is not None:
            k = self._rv_page * RV_ROWS + int(m.group(1))
            if k < len(rv['files']):
                fn = rv['files'][k]
                songs = sorted(e._setlist['songs'], key=lambda x: (x.get('order', 0), x['id']))
                items = [('— not loaded —', None)] + [('%02d  %s' % (i + 1, x.get('name') or x['id']), x['id'])
                                                      for i, x in enumerate(songs)]
                return self._open_picker('SONG FOR %s' % fn, items, ('review', fn))

    # ---- GENERATE SCENE: a template, a name, a song ----

    def _gen_name(self, sid):
        """The name a new scene COMP gets: the song's (else 'scene'), made a legal name, unique in Scenes Root."""
        e = self.e
        base = e.tl.op_name(e._song_name(sid) if sid else 'scene')
        root = e.ownerComp.par.Scenesroot.eval()
        return e._free_name(root, base) if root is not None and root.isCOMP else base

    def _open_gen(self, sid=None):
        e = self.e
        self._close_picker()
        self._gen = {'kind': e.DefaultTemplate(), 'sid': sid, 'name': self._gen_name(sid), 'named': False,
                     'made': None}
        self._show(self.o['gen'], True)
        self._cache.pop((self.o['gen_name_f'].id, 'text'), None)
        self._gen_view()

    def _close_gen(self):
        self._gen = None
        self._show(self.o['gen'], False)
        self._set(self.o['gen_sel'], 'top', '')  # the new scene's picture stops being pulled

    def _gen_ok(self, kind):
        """Can `kind` be generated now: (True, '') or (False, why)."""
        e = self.e
        if kind in ('2d', '3d'):
            return (True, '') if e.Templates() is not None else (False, 'this component holds no scene templates '
                                                                         '(upgrade it)')
        src, _ = e.CustomTemplate()
        if src is None and e.ownerComp.op('scene_template') is None:
            return False, 'set Template COMP or Template .tox in SETTINGS › SCENES'
        return True, ''

    def _describe(self, kind):
        """The popup's text for `kind`: scene_templates.describe()'s blurb and controls; CUSTOM, what it copies."""
        e = self.e
        if kind == 'custom':
            src, tpl = e.CustomTemplate()
            return ('A copy of %s.' % tpl.path if src == 'comp' else 'Loads %s.' % tpl if src == 'tox' else
                    'Not set: give Template COMP or Template .tox in SETTINGS › SCENES.')
        if kind not in self._gen_desc:
            m = e.Templates()
            try:
                d = m.describe(kind) if m is not None else None
            except Exception as err:  # noqa: BLE001
                d = {'blurb': 'describe(%s) failed: %s' % (kind, err)}
            if not d:
                return 'This component holds no scene templates: upgrade it.'
            ctl = ['%s  (%s)' % (c[1], c[0]) for c in d.get('controls') or []]
            self._gen_desc[kind] = '%s%s' % (d.get('blurb', ''), ('\n\n' + '\n'.join(ctl)) if ctl else '')
        return self._gen_desc[kind]

    def _gen_view(self):
        e, o, g = self.e, self.o, self._gen
        for k in ('3d', '2d', 'custom'):
            ok, _ = self._gen_ok(k)
            self._btn(o['gen_k_' + k], g['kind'] == k, 'acc', dim=not ok)
        self._text(o['gen_blurb'], self._describe(g['kind']))
        self._text(o['gen_name_f'], g['name'])
        sid = g['sid']
        if sid is None:
            self._text(o['gen_song_v'], '— none: a scene COMP for no song yet —')
        else:
            k = self._ids.index(sid) + 1 if sid in self._ids else 0
            comp = dict(e._song_comps()).get(sid)
            self._text(o['gen_song_v'], '%s%s%s' % ('%02d  ' % k if k else '', e._song_name(sid),
                                                   ('  ·  has %s' % comp.rsplit('/', 1)[-1]) if comp else ''))
        ok, why = self._gen_ok(g['kind'])
        self._btn(o['gen_go'], False, dim=not ok)
        if g.get('err'):
            msg, key = g['err'], 'err'
        elif g['made']:
            msg, key = 'MADE %s%s. GENERATE again for another.' % (
                g['made'], (' for %s' % e._song_name(g.get('made_for'))) if g.get('made_for') else ''), 'ok'
        elif not ok:
            msg, key = 'Not now: %s.' % why, 'warn'
        else:
            msg, key = 'Builds it in %s%s.' % (
                (e.ownerComp.par.Scenesroot.eval() or e.ownerComp).path,
                ' and gives it to the song (StruKture takes it)' if sid else ''), 'th'
        self._text(o['gen_msg'], msg)
        self._fc(o['gen_msg'], key)
        self._show(o['gen_pic_none'], not g['made'])

    def _gen_click(self, name):
        e, g = self.e, self._gen
        if g is None:
            return
        if name in ('gen_close', 'gen_cancel'):
            return self._close_gen()
        if name.startswith('gen_k_'):
            g['kind'], g['err'] = name[6:], ''
            return
        if name == 'gen_song_pick':
            items = [('— none —', None)]
            comps = dict(e._song_comps())
            for k, (sid, song, r) in enumerate(e.SongRows()):
                c = comps.get(sid)
                items.append(('%02d  %s%s' % (k + 1, e._song_name(sid), ('  ·  has %s' % c.rsplit('/', 1)[-1])
                                                                       if c else ''), sid))
            return self._open_picker('SONG FOR THE NEW SCENE COMP', items, ('gensong',))
        if name == 'gen_go':
            ok, why = self._gen_ok(g['kind'])
            if not ok:
                return e.Note('GENERATE SCENE: %s.' % why)
            r = e.GenerateScene(g['kind'], g['name'], g['sid'])
            g['err'] = ('The show runs: click GENERATE again within 2 s.' if r.get('confirm') else
                        r.get('error') or 'Not made.') if not r.get('ok') else ''
            if r.get('ok'):
                g['made'], g['made_for'] = r['path'], g['sid']
                c = op(r['path'])
                pic = next((x.outOP for x in c.outputConnectors if x.outOP is not None and x.outOP.isTOP),
                           None) if c is not None else None
                self._set(self.o['gen_sel'], 'top', pic.path if pic is not None else '')
                g['name'], g['named'] = self._gen_name(g['sid']), False
                self._cache.pop((self.o['gen_name_f'].id, 'text'), None)

    # ---- the picker: an in-display list, searchable ----

    def _open_picker(self, title, items, then):
        self._picker = {'title': title, 'items': list(items), 'q': '', 'page': 0, 'then': then}
        o = self.o
        self._show(o['picker'], True)
        self._cache.pop((o['pk_q'].id, 'text'), None)
        self._text(o['pk_q'], '')
        self._picker_view()

    def _close_picker(self):
        self._picker = None
        self._show(self.o['picker'], False)

    def _search(self, q):
        if self._picker is not None:
            self._picker['q'], self._picker['page'] = (q or '').strip().lower(), 0
            self._picker_view()

    def _filtered(self):
        pk = self._picker
        q = pk['q']
        return [it for it in pk['items'] if not q or q in str(it[0]).lower()]

    def _picker_view(self):
        pk, o = self._picker, self.o
        items = self._filtered()
        pages = max(1, (len(items) + PICK_ROWS - 1) // PICK_ROWS)
        pk['page'] = min(pk['page'], pages - 1)
        first = pk['page'] * PICK_ROWS
        self._text(o['pk_title'], pk['title'])
        for i in range(PICK_ROWS):
            b = o.get('pk_%d' % i)
            k = first + i
            self._show(b, k < len(items))
            if k < len(items):
                self._text(b, str(items[k][0]))
        self._text(o['pk_count'], '%d of %d' % (len(items), len(pk['items'])) if pk['items'] else 'nothing to pick')
        self._btn(o['pk_prev'], False, dim=pk['page'] == 0)
        self._btn(o['pk_next'], False, dim=pk['page'] >= pages - 1)

    def _picker_click(self, name):
        pk = self._picker
        if name == 'pk_close' or pk is None:
            return self._close_picker()
        if name == 'pk_prev':
            pk['page'] = max(0, pk['page'] - 1)
            return self._picker_view()
        if name == 'pk_next':
            pk['page'] += 1
            return self._picker_view()
        if name[3:].isdigit():
            items = self._filtered()
            k = pk['page'] * PICK_ROWS + int(name[3:])
            if k >= len(items):
                return
            value, then = items[k][1], pk['then']
            e = self.e
            if then[0] in ('scenecomp', 'assign'):  # a running show: the picker stays open for the second pick
                fn = e.SetSceneComp if then[0] == 'scenecomp' else e.AssignScene
                r = fn(then[1], value, guard=True)
                if not (isinstance(r, dict) and r.get('confirm')):
                    self._close_picker()
                return r
            self._close_picker()
            if then[0] == 'set':
                return e.SetSetting(then[1], value)
            if then[0] == 'ltc':
                return e.CreateLtcInput(value)
            if then[0] == 'review':
                return e.ReviewPick(then[1], value)
            if then[0] == 'gensong' and self._gen is not None:
                g = self._gen
                g['sid'] = value
                if not g['named']:
                    g['name'] = self._gen_name(value)
                return
