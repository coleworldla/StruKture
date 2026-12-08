"""kit/strukture_lyrics/strukture_lyrics.py: StruKture's words CSV read, and the lyrics at a song time - the same
expectations Notch's StruKture Lyrics.js is held to (fixtures/lyrics_expected.json)."""
import json
import os
import shutil
import sys
import time
import types

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'kit', 'strukture_lyrics'))
import strukture_lyrics as sl  # noqa: E402

CSV = os.path.join(HERE, 'fixtures', 'lyrics_words.csv')
EXPECT = json.load(open(os.path.join(HERE, 'fixtures', 'lyrics_expected.json'), encoding='utf-8'))


@pytest.mark.parametrize('case', EXPECT['states'], ids=lambda c: '%s s %s' % (c['t'], c['why']))
def test_the_lyrics_at_a_song_time_match_the_shared_expectations(case):
    lyr = sl.load(CSV)
    st = lyr.at(case['t'], EXPECT['preroll'], EXPECT['hold'])
    for k in sl.STATE_KEYS + ('live',):
        if isinstance(case[k], str):
            assert st[k] == case[k], k
        else:
            assert st[k] == pytest.approx(case[k], abs=1e-6), k


def test_the_csv_is_read_with_its_quotes_and_numbers():
    lyr = sl.parse(sl.read_csv(CSV))
    assert [w.w for w in lyr.words] == ['Hello,', 'world', 'Say', '"hi"', 'now', 'Last', 'line']
    assert [w.n for w in lyr.words] == [1, 2, 3, 4, 5, 6, 7]
    assert [(l.n, l.s, l.e, l.text) for l in lyr.lines] == [(1, 10.0, 12.0, 'Hello, world'), (2, 13.5, 15.0, 'Say "hi" now'), (3, 20.0, 21.0, 'Last line')]


def test_a_byte_order_mark_and_a_csv_without_the_visualizer_columns_still_read(tmp_path):
    # StruKture before 0.47.0 wrote only the first eleven columns, every field quoted
    old = tmp_path / 'old words.csv'
    old.write_text('\ufeff"line","word_index","word","start_s","end_s","duration_s","start_tc","end_tc","confidence","estimated","line_text"\n'
                   '"1","1","Hello,","10.000","10.500","0.500","","","","","Hello, world"\n'
                   '"1","2","world","10.600","12.000","1.400","","","","","Hello, world"\n', encoding='utf-8')
    lyr = sl.load(str(old))
    st = lyr.at(11.3)
    assert (st['line'], st['word'], st['line_text'], st['line_so_far'], st['word_text']) == (1, 2, 'Hello, world', 'Hello, world', 'world')
    assert [w.n for w in lyr.words] == [1, 2]


def test_it_is_none_for_a_file_that_is_not_lyrics_or_missing(tmp_path):
    other = tmp_path / 'cues.csv'
    other.write_text('time,name\n1,GO\n', encoding='utf-8')
    assert sl.load(str(other)) is None
    assert sl.load(str(tmp_path / 'nope.csv')) is None


def test_a_new_export_is_read_again(tmp_path):
    path = tmp_path / 'song words.csv'
    shutil.copy(CSV, path)
    assert sl.load(str(path)).at(10.25)['word_text'] == 'Hello,'
    text = path.read_text(encoding='utf-8').replace('Hello,', 'Howdy,')
    time.sleep(0.01)
    path.write_text(text + '\n', encoding='utf-8')     # a different size, whatever the clock's resolution
    assert sl.load(str(path)).at(10.25)['word_text'] == 'Howdy,'


class _Par(object):
    def __init__(self, value):
        self.value = value

    def eval(self):
        return self.value


class _Chan(object):
    def __init__(self, v):
        self.v = v

    def eval(self):
        return self.v


class _Chop(object):
    numChans = 1

    def __init__(self, t):
        self.t = t

    def __getitem__(self, key):
        return _Chan(self.t) if key in ('t_song', 0) else None


class _ScriptOp(object):
    """Just enough of a TouchDesigner Script DAT / Script CHOP for the callbacks."""

    def __init__(self, chop, pars, seconds=0.0):
        self.isCHOP, self.isDAT = chop, not chop
        self.par = type('Par', (), {k: _Par(v) for k, v in pars.items()})()
        self.time = type('Time', (), {'seconds': seconds})()
        self.rows, self.chans, self.warnings, self.numSamples = [], {}, [], 0

    def clear(self):
        self.rows, self.chans = [], {}

    def appendRow(self, row):
        self.rows.append(row)

    def appendChan(self, name):
        self.chans[name] = [0.0]
        return self.chans[name]

    def addWarning(self, msg):
        self.warnings.append(msg)


def test_the_script_dat_and_chop_callbacks_read_the_clock_and_say_what_is_missing():
    # [0.47.3] the Clock parameter (an expression of Timeop) is the song second, and the reason they cook every frame
    pars = {'Csv': CSV, 'Timeop': _Chop(99.0), 'Clock': 10.25, 'Offset': 0.0, 'Preroll': 1.0, 'Hold': 1.0}
    dat = _ScriptOp(False, pars)
    sl.onCook(dat)
    table = {r[0]: r[1] for r in dat.rows[1:]}
    assert dat.rows[0] == ['name', 'value']
    assert (table['line_text'], table['line_so_far'], table['word_text'], table['next_text']) == ('Hello, world', 'Hello,', 'Hello,', 'Say "hi" now')
    assert dat.warnings == []
    chop = _ScriptOp(True, dict(pars, Clock=14.0, Offset=0.2))           # song 14.2 s
    sl.onCook(chop)
    assert chop.chans['word'] == [4] and chop.chans['sung'] == [1] and chop.chans['word_progress'][0] == pytest.approx(0.5)
    timeline = _ScriptOp(True, dict(pars, Timeop=None, Clock=21.5))      # no CHOP: the Clock is the timeline
    sl.onCook(timeline)
    assert timeline.chans['line'] == [3]
    bare = _ScriptOp(False, {}, seconds=10.25)                    # cooked before Setup Parameters
    sl.onCook(bare)
    assert bare.warnings == ['no Lyrics page yet: pulse Setup Parameters on the Script page']
    assert {r[0]: r[1] for r in bare.rows[1:]}['line'] == 0
    other = _ScriptOp(False, dict(pars, Csv=os.path.join(HERE, 'test_strukture_lyrics.py')))
    sl.onCook(other)
    assert other.warnings[0].startswith("not StruKture's words CSV")


def test_a_lyrics_page_without_clock_still_reads_timeop_and_says_to_set_up_again_and_a_relative_csv_sits_beside_the_project():
    sl.project = type('Project', (), {'folder': os.path.dirname(CSV)})()   # TouchDesigner's global
    try:
        s = _ScriptOp(True, {'Csv': os.path.basename(CSV), 'Timeop': 'clock', 'Offset': 0.0, 'Preroll': 1.0, 'Hold': 1.0})
        s.op = lambda path: _Chop(11.3) if path == 'clock' else None
        sl.onCook(s)
        assert s.chans['word'] == [2] and s.chans['line'] == [1]
        assert s.warnings == ['no Clock parameter (a Lyrics page from before 0.47.3): pulse Setup Parameters on the Script '
                              'page - without it the lyrics do not move']
        s.par.Timeop = _Par('')                                      # empty: TouchDesigner's timeline
        s.time.seconds = 14.2
        sl.onCook(s)
        assert s.chans['word'] == [4]
    finally:
        del sl.project


class _Page(object):
    def __init__(self):
        self.pars = {}

    def _add(self, name, **kw):
        p = types.SimpleNamespace(name=name, expr=None, default=None, val=None)
        self.pars[name] = p
        return [p]

    appendFile = appendCHOP = appendFloat = _add


def test_setup_parameters_gives_the_clock_its_expression():
    page = _Page()
    op = types.SimpleNamespace(appendCustomPage=lambda name: page)
    sl.onSetupParameters(op)
    assert list(page.pars) == ['Csv', 'Timeop', 'Clock', 'Offset', 'Preroll', 'Hold']
    assert page.pars['Clock'].expr == sl.CLOCK_EXPR == "op(me.par.Timeop.eval())['t_song'] if me.par.Timeop.eval() else me.time.seconds"
    assert (page.pars['Preroll'].val, page.pars['Hold'].val) == (1.0, 1.0)
