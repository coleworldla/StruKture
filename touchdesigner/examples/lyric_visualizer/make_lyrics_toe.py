"""Make the lyric visualizer TouchDesigner project StruKture puts in every song's "Lyric Visualizer" folder.

    python make_lyrics_toe.py

It writes lyrics.toe beside this script and frontend/src/engine/lyricsToe.ts (the same bytes as base64, which the app
writes as "Lyric Visualizer.toe" when LYRICS > CSV WORDS fills a song's Lyric Visualizer folder - only when that
folder has no .toe yet, so a project you changed and saved stays yours, whatever number TouchDesigner saved it under).

The project is the same for every song. When it opens, its start DAT finds the "<song> words.csv" beside it and reads
the song's audio file and length from the song folder's song.json (one folder up). Press play (space bar): the song
plays from TouchDesigner's timeline and the lyrics follow it - the line being sung revealed word by word over the whole
line, the word sounding now above it with a pop, the next line below.

The network (all in /project1):
    strukture_lyrics  Text DAT, synced to strukture_lyrics.py beside the project
    lyrics            Script DAT  - name / value table (line_text, line_so_far, word_text, next_text, ...)
    lyrics_chop       Script CHOP - line, word, word_progress, line_progress, sung, live
                      both with strukture_lyrics as callbacks and a Lyrics page: Csv, Timeop, Clock, Offset, Preroll, Hold
    audio, audio_out  the song, locked to the timeline, and out of the speakers - left / right / music play only the
                      music side, on both speakers, when the song has timecode on the other channel
    line_full, line_sung, word, next, live   Text TOPs reading the table; over_* and out1 put them together (1920x1080)
    start             Execute DAT: finds the CSV, the audio and the length when the project opens
    readme            what this is and how to change it

It needs TouchDesigner installed (not running): its toeexpand / toecollapse and its blank project, from the default
install folder or --td <TouchDesigner folder>. Standard library only.
"""
import argparse
import base64
import os
import shutil
import struct
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, '..', '..', '..'))
READER = os.path.join(REPO, 'touchdesigner', 'Struks_TD_kit', 'kit', 'strukture_lyrics', 'strukture_lyrics.py')
TOE = os.path.join(HERE, 'lyrics.toe')
TS = os.path.join(REPO, 'frontend', 'src', 'engine', 'lyricsToe.ts')
NAME = 'lyrics'


def q(s):
    """A parameter value as a .parm file writes it: quoted when it needs to be, backslashes and quotes escaped."""
    s = str(s)
    if s and not any(c in s for c in ' "\'\\\t') and s == s.strip():
        return s
    return '"' + s.replace('\\', '\\\\').replace('"', '\\"') + '"'


def dat_text(text):
    """A Text DAT's .text file: '2', '*', five 32-bit counts (one cell), the byte length, the text."""
    data = text.replace('\r\n', '\n').encode('cp1252')
    return b'2\n*' + struct.pack('>IIIII', 1, 1, 1, 1, 2) + struct.pack('>I', len(data)) + data


class Net(object):
    """The files of /project1's operators, in the order the .toc lists them."""

    def __init__(self):
        self.files = []          # (relative path, bytes)

    def add(self, name, kind, x, y, parms=(), inputs=(), text=None, cparm=None):
        n = [kind, 'tile %d %d 130 90' % (x, y), 'flags =  viewer 1 parlanguage 0']
        if inputs:
            n += ['inputs', '{'] + ['%d \t%s' % (i, src) for i, src in enumerate(inputs)] + ['}']
        n += ['color 0.55 0.55 0.55 ', 'end']
        self.files.append(('project1/%s.n' % name, ('\n'.join(n) + '\n').encode('ascii')))
        if cparm:
            self.files.append(('project1/%s.cparm' % name, ('?\n' + '\n'.join(cparm) + '\n?\n').encode('ascii')))
        if parms:
            lines = []
            for p in parms:
                if len(p) == 2:                       # constant
                    lines.append('%s 0 %s' % (p[0], q(p[1])))
                elif p[2] == 'expr':                  # Python expression, its last value cached
                    lines.append('%s 17 %s %s' % (p[0], q(p[1]), q(p[3])))
                elif p[2] == 'custom':                # a custom parameter's constant
                    lines.append('%s 67108928 %s' % (p[0], q(p[1])))
                elif p[2] == 'customexpr':            # a custom parameter's Python expression
                    lines.append('%s 67108945 %s %s' % (p[0], q(p[1]), q(p[3])))
            self.files.append(('project1/%s.parm' % name, ('?\n' + '\n'.join(lines) + '\n?\n').encode('ascii')))
        if text is not None:
            self.files.append(('project1/%s.text' % name, dat_text(text)))


LYRICS_PAGE = [
    'pages 1 Lyrics',
    '772804868 Csv "Words CSV" 1 1 0 0 1 1 1 2 0 "" "" Lyrics 0',
    '772804868 Timeop "Time CHOP (t_song)" 1 1 0 0 1 1 1 2 0 "" "" Lyrics 1',
    '772804865 Clock "Clock (s)" 1 1 0 0 1 1 1 2 0 "" "" Lyrics 2',
    '772804865 Offset "Offset (s)" 1 1 0 0 1 1 1 2 0 "" "" Lyrics 3',
    '772804865 Preroll "Preroll (s)" 1 1 0 0 1 1 1 2 0 "" "" Lyrics 4',
    '772804865 Hold "Hold (s)" 1 1 0 0 1 1 1 2 0 "" "" Lyrics 5',
]
# the reader's own expression for Clock (strukture_lyrics.CLOCK_EXPR), so a project and a Setup Parameters agree
CLOCK_EXPR = "op(me.par.Timeop.eval())['t_song'] if me.par.Timeop.eval() else me.time.seconds"

START = r'''# StruKture lyric visualizer: runs when the project opens.
# It finds the "<song> words.csv" beside the project, and the song's audio file and length in the song folder's
# song.json (one folder up), and makes the timeline as long as the song. What you set yourself is kept: a Csv that
# exists, and an audio file of your own (not TouchDesigner's default sample), are left alone.
import glob
import json
import os


def _song():
    try:
        with open(os.path.join(project.folder, '..', 'song.json'), encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


def _exists(path):
    return bool(path) and os.path.exists(path if os.path.isabs(path) else os.path.join(project.folder, path))


def _not_chosen(par):
    """A file parameter nobody set: at its default (Audio File In starts on one of TouchDesigner's own samples), in
    TouchDesigner's install folder, or pointing at a file that is not there."""
    try:
        if par.isDefault:
            return True
    except Exception:
        pass
    path = par.eval().replace('\\', '/').lower()
    try:
        if path.startswith(app.installFolder.replace('\\', '/').lower()):
            return True
    except Exception:
        pass
    return not _exists(par.eval())


_done = []


def setup():
    _done.append(True)
    song = _song()
    readers = [op('lyrics'), op('lyrics_chop')]
    for s in readers:
        if not hasattr(s.par, 'Csv'):              # no Lyrics page: strukture_lyrics.py makes it
            s.par.setuppars.pulse()
    if not _exists(readers[0].par.Csv.eval()):
        found = sorted(glob.glob(os.path.join(project.folder, '* words.csv')))
        for s in readers:
            s.par.Csv = os.path.basename(found[0]) if found else ''
        if not found:
            debug('StruKture lyric visualizer: no "<song> words.csv" beside the project - LYRICS > CSV WORDS writes it')
    audio = op('audio')
    path = ((song.get('audio') or {}).get('path') or '').replace('\\', '/')
    if path and _not_chosen(audio.par.file):     # the song, unless a file of your own is there
        audio.par.file.mode = ParMode.CONSTANT   # Audio File In's default sample is an expression
        audio.par.file = path
        audio.par.play = True                    # off, Audio File In is silent even locked to the timeline
        debug('StruKture lyric visualizer: playing ' + path)
    elif not path:
        debug('StruKture lyric visualizer: no audio file in ../song.json - set the file on "audio"')
    side = (song.get('channel') or '').lower()     # timecode on the other side: play the music side on both
    op('left').par.channames = 'chan2' if side == 'right' else 'chan1'
    op('right').par.channames = 'chan1' if side == 'left' else 'chan2'
    seconds = (song.get('fingerprint') or {}).get('durationSec') or 0
    if not seconds:                                # no song.json: the last word, and some
        lyr = op('strukture_lyrics').module.load(os.path.join(project.folder, readers[0].par.Csv.eval()))
        seconds = (lyr.words[-1].e + 10) if lyr and lyr.words else 600
    t = op('/local/time')
    frames = int(seconds * t.par.rate.eval()) + 60
    t.par.end = frames
    t.par.rangeend = frames
    return


def onStart():
    setup()
    return


def onCreate():
    return


def onExit():
    return


def onFrameStart(frame):
    if not _done:                                  # onStart did not run (the project opened another way): now
        setup()
    return


def onFrameEnd(frame):
    return


def onPlayStateChange(state):
    return


def onDeviceChange():
    return


def onProjectPreSave():
    return


def onProjectPostSave():
    return
'''

README = '''StruKture lyric visualizer - the song's lyrics, on time, in TouchDesigner.

StruKture's LYRICS > CSV WORDS made this folder: the song's "<song> words.csv", this project, strukture_lyrics.py
(the reader this project runs) and the Notch scene. When the project opens, start finds the words CSV beside it and
the song's audio file, its music side and its length in the song folder's song.json. A song with timecode on one
channel plays only its music side, on both speakers (left / right / music).

Press play (space bar). The song plays from the timeline and the lyrics follow it:
  line_full   the whole line being sung (dim)
  line_sung   the same line up to the word being sung (bright) - a karaoke reveal
  word        the word sounding now, popping as it starts
  next        the next line
  live        the line only while it is sung - on with its first word, off when its last word ends
  out1        all of it together, 1920x1080

Where the text comes from:
  lyrics (Script DAT) is a name / value table - line, word, line_text, line_so_far, word_text, next_text,
  word_progress, line_progress, sung, live_text. A Text TOP reads a cell: op('lyrics')['line_text', 1].val
  lyrics_chop (Script CHOP) has line, word, word_progress, line_progress, sung and live as channels.
  Both run strukture_lyrics.py (the Text DAT strukture_lyrics, synced to the file beside the project).

Their Lyrics page:
  Csv      StruKture's "<song> words.csv" - found beside the project when empty
  Timeop   empty: TouchDesigner's timeline. A CHOP with a t_song channel - the Struks Link's out3 - follows
           StruKture's transport instead; switch audio_out off then, StruKture plays the song.
  Clock    the song second the lyrics are read at: an expression of Timeop (or the timeline). Leave the
           expression alone - it is what makes the readers cook every frame.
  Offset   seconds added to that time
  Preroll  a line shows this long before its first word (1 s)
  Hold     and stays this long after its last word, unless the next line is due (1 s)

Save your changes here: StruKture never writes over this project. Delete it and press CSV WORDS again for a fresh one.
'''


def text_top(name, x, y, expr, size, color, alpha_expr=None, align='left', posx=120, posy=0, bg=0.0, size_expr=None):
    parms = [('text', '', 'expr', expr),
             ('font', 'Open Sans'),
             ('fontsizex', size) if size_expr is None else ('fontsizex', size, 'expr', size_expr),
             ('alignx', align), ('aligny', 'center'),
             ('positionx', posx), ('positiony', posy),
             ('fontcolorr', color[0]), ('fontcolorg', color[1]), ('fontcolorb', color[2]),
             ('fontalpha', 1) if alpha_expr is None else ('fontalpha', 1, 'expr', alpha_expr),
             ('bgcolorr', 0), ('bgcolorg', 0), ('bgcolorb', 0), ('bgalpha', bg),
             ('outputresolution', 'custom'), ('resolutionw', 1920), ('resolutionh', 1080), ('resmult', 'off')]
    return dict(name=name, kind='TOP:text', x=x, y=y, parms=parms)


def build():
    net = Net()
    reader = open(READER, encoding='ascii').read()
    net.add('readme', 'DAT:text', -600, 400, text=README)
    net.add('strukture_lyrics', 'DAT:text', -600, 200,
            parms=[('file', 'strukture_lyrics.py'), ('syncfile', 'on'), ('language', 'python')], text=reader)
    # Clock: the song second, an expression of Timeop (empty: the timeline) - the parameter that changes every frame, so
    # TouchDesigner cooks the readers every frame (a time reference inside onCook is no reason to)
    lyrics_parms = [('callbacks', 'strukture_lyrics'), ('Clock', 0, 'customexpr', CLOCK_EXPR), ('Preroll', 1, 'custom'), ('Hold', 1, 'custom')]
    net.add('lyrics', 'DAT:script', -400, 200, parms=lyrics_parms, cparm=LYRICS_PAGE)
    net.add('lyrics_chop', 'CHOP:script', -400, 50, parms=lyrics_parms, cparm=LYRICS_PAGE)
    net.add('start', 'DAT:execute', -600, -100, parms=[('start', 'on'), ('framestart', 'on'), ('language', 'python')], text=START)
    net.add('audio', 'CHOP:audiofilein', -400, -150, parms=[('playmode', 'locked'), ('play', 'on')])
    # the music side of a song with timecode on the other channel, on both speakers (start sets which; stereo as it is)
    net.add('left', 'CHOP:select', -250, -100, inputs=['audio'], parms=[('channames', 'chan1'), ('renamefrom', '*'), ('renameto', 'chan1')])
    net.add('right', 'CHOP:select', -250, -250, inputs=['audio'], parms=[('channames', 'chan2'), ('renamefrom', '*'), ('renameto', 'chan2')])
    net.add('music', 'CHOP:merge', -100, -150, inputs=['left', 'right'])
    net.add('audio_out', 'CHOP:audiodevout', 50, -150, inputs=['music'])
    tops = [
        text_top('line_full', -200, 350, "op('lyrics')['line_text', 1].val", 64, (0.35, 0.35, 0.38), bg=1.0),
        text_top('line_sung', -200, 200, "op('lyrics')['line_so_far', 1].val", 64, (1.0, 0.302, 0.561)),
        text_top('word', -200, 50, "op('lyrics')['word_text', 1].val", 140, (1.0, 1.0, 1.0),
                 alpha_expr="op('lyrics_chop')['sung'].eval()", align='center', posx=0, posy=220,
                 size_expr="140 + 40 * max(0, 1 - 4 * op('lyrics_chop')['word_progress'].eval())"),
        text_top('next', -200, -400, "op('lyrics')['next_text', 1].val", 44, (0.6, 0.6, 0.65), posy=-200),
        # [0.48.1] the line only while it is sung: on with its first word, off when its last word ends
        text_top('live', -200, -550, "op('lyrics')['live_text', 1].val", 64, (1.0, 0.85, 0.3), align='center', posx=0, posy=-380),
    ]
    for t in tops:
        net.add(t['name'], t['kind'], t['x'], t['y'], parms=t['parms'])
    net.add('over_line', 'TOP:over', 0, 275, inputs=['line_sung', 'line_full'])
    net.add('over_word', 'TOP:over', 150, 150, inputs=['word', 'over_line'])
    net.add('over_next', 'TOP:over', 300, 0, inputs=['next', 'over_word'])
    net.add('over_live', 'TOP:over', 450, -150, inputs=['live', 'over_next'])
    net.add('out1', 'TOP:null', 600, 0, inputs=['over_live'])
    return net


def td_folder(given):
    for d in ([given] if given else []) + [r'C:\Program Files\Derivative\TouchDesigner']:
        if d and os.path.exists(os.path.join(d, 'bin', 'toecollapse.exe')):
            return d
    sys.exit('TouchDesigner not found: pass --td <its folder>')


def collapse(net, td):
    """Expand TouchDesigner's blank project, add the network, collapse it: the .toe's bytes."""
    work = tempfile.mkdtemp(prefix='stk_toe_')
    try:
        base = os.path.join(work, 'base.toe')
        shutil.copy(os.path.join(td, 'Samples', 'Setup', 'Base', 'NewProject.toe'), base)
        r = subprocess.run([os.path.join(td, 'bin', 'toeexpand.exe'), base], cwd=work, capture_output=True, text=True)
        if not os.path.exists(base + '.toc'):         # its exit code is 1 even when it worked: look at what it wrote
            sys.exit('toeexpand failed: %s %s' % (r.stdout, r.stderr))
        toc = open(base + '.toc', encoding='ascii').read().split()
        dst = os.path.join(work, NAME + '.toe')
        dst_dir = dst + '.dir'
        shutil.copytree(base + '.dir', dst_dir)
        parm = open(os.path.join(dst_dir, 'project1.parm'), encoding='ascii').read()
        parm = parm.replace('w 0 1280', 'w 0 1920').replace('h 0 720', 'h 0 1080')
        open(os.path.join(dst_dir, 'project1.parm'), 'w', encoding='ascii', newline='\n').write(parm)
        os.makedirs(os.path.join(dst_dir, 'project1'), exist_ok=True)
        for rel, data in net.files:
            with open(os.path.join(dst_dir, rel), 'wb') as f:
                f.write(data)
        at = toc.index('project1.panel') + 1                  # the network right after /project1's own files
        toc = toc[:at] + [rel for rel, _ in net.files] + toc[at:]
        open(dst + '.toc', 'w', encoding='ascii', newline='\n').write('\n'.join(toc) + '\n')
        r = subprocess.run([os.path.join(td, 'bin', 'toecollapse.exe'), dst], cwd=work, capture_output=True, text=True)
        if not os.path.exists(dst):
            sys.exit('toecollapse failed: %s %s' % (r.stdout, r.stderr))
        return open(dst, 'rb').read()
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main():
    a = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    a.add_argument('--td', help='the TouchDesigner folder (default: the standard install)')
    args = a.parse_args()
    data = collapse(build(), td_folder(args.td))
    with open(TOE, 'wb') as f:
        f.write(data)
    b64 = base64.b64encode(data).decode('ascii')
    lines = [b64[i:i + 120] for i in range(0, len(b64), 120)]
    with open(TS, 'w', encoding='ascii', newline='\n') as f:
        f.write('// Generated by touchdesigner/examples/lyric_visualizer/make_lyrics_toe.py - do not edit; run it again.\n')
        f.write('// The lyric visualizer TouchDesigner project (lyrics.toe) that LYRICS > CSV WORDS writes into a song\'s\n')
        f.write('// Lyric Visualizer folder as "Lyric Visualizer.toe" [0.47.1, renamed 0.47.2].\n')
        f.write('export const LYRICS_TOE_BASE64 =\n')
        f.write('\n'.join("  '%s'%s" % (ln, ' +' if i < len(lines) - 1 else ';') for i, ln in enumerate(lines)) + '\n')
    print(TOE, len(data), 'bytes')
    print(TS)


if __name__ == '__main__':
    main()
