"""StruKture Lyrics: a lyric visualizer's text and timing in TouchDesigner, read from StruKture's lyrics CSV.

StruKture's LYRICS > CSV WORDS writes "<song> words.csv" into the song folder's Lyric Visualizer, with this file and
"Lyric Visualizer.toe" (a ready project that runs it) beside it
(it is also kit/strukture_lyrics/ in the Struks kit). No kit is needed:

1. Add a Text DAT, point its File parameter at this file and turn on Sync to File.
2. Add a Script DAT and/or a Script CHOP and set its Callbacks DAT to that Text DAT. It gets a Lyrics page (if it
   doesn't, pulse Setup Parameters on its Script page):
   - Csv: StruKture's "<song> words.csv";
   - Timeop: a CHOP with a `t_song` channel - the Struks Link's out3, which follows StruKture's transport - or
     empty for TouchDesigner's own timeline;
   - Clock: the song second the lyrics are read at, an expression of Timeop's t_song (or the timeline's seconds).
     Leave its expression alone: TouchDesigner cooks a Script operator again only when one of its parameters or
     inputs changes, and this is the parameter that changes every frame [0.47.3];
   - Offset (seconds added to that time), Preroll (a line shows this long before its first word, 1 s) and Hold (it
     stays this long after its last word unless the next line is due, 1 s).
3. The Script DAT is a name / value table - line, word, line_text, line_so_far, word_text, next_text,
   word_progress, line_progress, sung and live_text (the line only while it is sung: from its first word's start to
   its last word's end, nothing before or after, for concerts and lyric videos [0.48.1]): a Text TOP shows
   op('script1')['line_text', 1]. The Script CHOP has the numbers as channels (line, word, word_progress,
   line_progress, sung, and live: 1 while a line is being sung).

The CSV is read again when the file changes. Times are song seconds, the clock StruKture's Link nodes follow.
The pure part (read_csv, parse, Lyrics.at) runs in any Python 3; the kit's tests/test_strukture_lyrics.py checks it
against the same expectations as Notch's StruKture Lyrics.js.
"""
import csv
import io
import os

STATE_KEYS = ('line', 'word', 'line_text', 'line_so_far', 'word_text', 'next_text', 'word_progress', 'line_progress', 'sung',
              'live_text')
NUMBER_KEYS = ('line', 'word', 'word_progress', 'line_progress', 'sung', 'live')


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def read_csv(path):
    """The CSV file as a list of rows (the header first); a byte-order mark is dropped."""
    with io.open(path, 'r', encoding='utf-8-sig', newline='') as f:
        return [row for row in csv.reader(f)]


class Word(object):
    __slots__ = ('s', 'e', 'w', 'line', 'n')

    def __init__(self, s, e, w, line, n):
        self.s, self.e, self.w, self.line, self.n = s, e, w, line, n


class Line(object):
    __slots__ = ('n', 's', 'e', 'text', 'words')

    def __init__(self, n, s, e, text):
        self.n, self.s, self.e, self.text, self.words = n, s, e, text, []


class Lyrics(object):
    def __init__(self, words, lines):
        self.words = sorted(words, key=lambda w: w.s)
        self.lines = sorted(lines, key=lambda l: l.s)

    def at(self, t, preroll=1.0, hold=1.0):
        """The lyrics at song second t: the line on show (sung, coming within preroll, or held for hold after its
        last word, the coming line first), the line being sung (its first word started, its last not ended), the
        word sounding, the line up to now, the next line, the progress."""
        lines, L, li, nxt = self.lines, None, -1, None
        for i, ln in enumerate(lines):
            if ln.s <= t < ln.e:
                L, li = ln, i
        live = L
        if L is None:
            i = 0
            while i < len(lines) and lines[i].s <= t:
                i += 1
            if i < len(lines) and t >= lines[i].s - preroll:
                L, li = lines[i], i
            elif i > 0 and t < lines[i - 1].e + hold:
                L, li = lines[i - 1], i - 1
            else:
                nxt = lines[i] if i < len(lines) else None
        W = None
        for w in self.words:
            if w.s > t:
                break
            if t < w.e:
                W = w
        sofar = []
        if L is not None:
            sofar = [w.w for w in L.words if w.s <= t]
            nxt = lines[li + 1] if li + 1 < len(lines) else None
        return {
            'line': L.n if L else 0,
            'word': W.n if W else 0,
            'line_text': L.text if L else '',
            'line_so_far': ' '.join(sofar),
            'word_text': W.w if W else '',
            'next_text': nxt.text if nxt else '',
            'word_progress': min(1.0, max(0.0, (t - W.s) / (W.e - W.s))) if W and W.e > W.s else 0.0,
            'line_progress': min(1.0, max(0.0, (t - L.s) / (L.e - L.s))) if L and L.e > L.s else 0.0,
            'sung': 1 if W else 0,
            'live_text': live.text if live else '',
            'live': 1 if live else 0,
        }


def parse(rows):
    """StruKture's words CSV (as rows, the header first) as Lyrics; None when it is not one."""
    if not rows or len(rows) < 2:
        return None
    col = {str(h).lstrip('\ufeff').strip(): i for i, h in enumerate(rows[0])}
    if not all(k in col for k in ('line', 'word', 'start_s', 'end_s')):
        return None

    def cell(r, name, default=''):
        i = col.get(name)
        return r[i] if i is not None and i < len(r) else default

    words, lines = [], {}
    for r in rows[1:]:
        if len(r) < 4 or cell(r, 'start_s') == '':
            continue
        w = Word(_num(cell(r, 'start_s')), _num(cell(r, 'end_s')), cell(r, 'word'), _num(cell(r, 'line')),
                 _num(cell(r, 'number', len(words) + 1)))
        words.append(w)
        ln = lines.get(w.line)
        if ln is None:
            ln = lines[w.line] = Line(w.line, _num(cell(r, 'line_start_s', w.s)), _num(cell(r, 'line_end_s', w.e)), cell(r, 'line_text'))
        ln.words.append(w)
        if 'line_start_s' not in col:
            ln.s, ln.e = min(ln.s, w.s), max(ln.e, w.e)
        if 'line_text' not in col:
            ln.text = (ln.text + ' ' + w.w) if ln.text else w.w
    for ln in lines.values():
        ln.n = int(ln.n)
    for w in words:
        w.n = int(w.n)
    return Lyrics(words, list(lines.values()))


_cache = {}   # path -> (modified time, size, Lyrics or None)


def load(path):
    """The Lyrics of a words CSV, read again only when the file changes; None when it is missing or not one."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    hit = _cache.get(path)
    if hit and hit[0] == st.st_mtime and hit[1] == st.st_size:
        return hit[2]
    try:
        lyr = parse(read_csv(path))
    except (OSError, UnicodeDecodeError, csv.Error):
        lyr = None
    _cache[path] = (st.st_mtime, st.st_size, lyr)
    return lyr


# ---------------------------------------------------------------- TouchDesigner (Script DAT / Script CHOP callbacks)

# The song second the lyrics are read at, as the expression of the Clock parameter: Timeop's t_song, or with Timeop
# empty the timeline's seconds. TouchDesigner cooks a Script operator again only when one of its parameters or inputs
# changes - reading a CHOP or the time inside onCook is no reason (measured in 0.47.2: one cook, ever) - so the clock
# lives in a parameter, whose expression changes every frame [0.47.3].
CLOCK_EXPR = "op(me.par.Timeop.eval())['t_song'] if me.par.Timeop.eval() else me.time.seconds"


def onSetupParameters(scriptOp):
    page = scriptOp.appendCustomPage('Lyrics')
    page.appendFile('Csv', label='Words CSV')
    page.appendCHOP('Timeop', label='Time CHOP (t_song)')
    clock = page.appendFloat('Clock', label='Clock (s)')[0]
    clock.expr = CLOCK_EXPR
    for name, label, value in (('Offset', 'Offset (s)', 0.0), ('Preroll', 'Preroll (s)', 1.0), ('Hold', 'Hold (s)', 1.0)):
        p = page.appendFloat(name, label=label)[0]
        p.default = value
        p.val = value
    return


def onPulse(par):
    return


def _song_time(scriptOp):
    clock = getattr(scriptOp.par, 'Clock', None)
    if clock is not None:                      # the Clock parameter: the reason this operator cooks every frame
        return float(clock.eval())
    chop = scriptOp.par.Timeop.eval()
    if isinstance(chop, str):                  # a path in a text parameter (the lyrics example's)
        chop = scriptOp.op(chop) if chop else None
    if chop is not None and getattr(chop, 'numChans', 0):
        ch = chop['t_song'] if chop['t_song'] is not None else chop[0]
        return float(ch.eval())
    return float(scriptOp.time.seconds)


def _par(scriptOp, name, default):
    p = getattr(scriptOp.par, name, None)
    return p.eval() if p is not None else default


def onCook(scriptOp):
    scriptOp.clear()
    if getattr(scriptOp.par, 'Csv', None) is None:
        scriptOp.addWarning('no Lyrics page yet: pulse Setup Parameters on the Script page')
    path = _par(scriptOp, 'Csv', '')
    if path and not os.path.isabs(path):       # beside the project
        try:
            path = os.path.join(project.folder, path)   # noqa: F821 - TouchDesigner's global
        except NameError:
            pass
    lyr = load(path) if path else None
    if lyr is None and path:
        scriptOp.addWarning('not StruKture\'s words CSV: ' + str(path))
    elif lyr is None and getattr(scriptOp.par, 'Csv', None) is not None:
        scriptOp.addWarning('set Csv to StruKture\'s "<song> words.csv"')
    if getattr(scriptOp.par, 'Csv', None) is not None and getattr(scriptOp.par, 'Clock', None) is None:
        scriptOp.addWarning('no Clock parameter (a Lyrics page from before 0.47.3): pulse Setup Parameters on the Script '
                            'page - without it the lyrics do not move')
    t = (_song_time(scriptOp) if getattr(scriptOp.par, 'Timeop', None) is not None or getattr(scriptOp.par, 'Clock', None) is not None
         else float(scriptOp.time.seconds)) + _par(scriptOp, 'Offset', 0.0)
    st = lyr.at(t, _par(scriptOp, 'Preroll', 1.0), _par(scriptOp, 'Hold', 1.0)) if lyr else Lyrics([], []).at(t)
    if scriptOp.isCHOP:
        scriptOp.numSamples = 1
        for k in NUMBER_KEYS:
            scriptOp.appendChan(k)[0] = st[k]
    else:
        scriptOp.appendRow(['name', 'value'])
        for k in STATE_KEYS:
            scriptOp.appendRow([k, st[k]])
    return
