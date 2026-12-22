"""kit/strukture_recorder/recorder.py: Stop while StruKture has not answered yet, with stand-ins for TouchDesigner and for
the gateway (each call waits in a list until the test answers it, so no thread and no clock)."""
import os
import sys
import types

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.join(HERE, '..', 'kit')
sys.path.insert(0, KIT)
import stk_core  # noqa: E402


class Par:
    def __init__(self, val=0):
        self.val, self.expr, self.mode, self.pulses = val, '', 'constant', 0

    def eval(self):
        return self.val

    def pulse(self):
        self.pulses += 1

    def __int__(self):
        return int(self.val)

    def __float__(self):
        return float(self.val)


class Pars:
    """par.X reads a parameter, par.X = v sets its value"""

    def __init__(self, **vals):
        object.__setattr__(self, '_p', {k: Par(v) for k, v in vals.items()})

    def __getattr__(self, name):
        return self._p.setdefault(name, Par())

    def __setattr__(self, name, v):
        self._p.setdefault(name, Par()).val = v


class Node:
    def __init__(self, ops=None, module=None, **pars):
        self.par, self.ops, self.module = Pars(**pars), ops or {}, module

    def op(self, name):
        return self.ops.get(name)


class Rig:
    """the Recorder in a project; StruKture plays 10 s..20 s of a song and has a loop at 0..15 s"""

    def __init__(self, tmp_path, mode):
        self.calls, self.waiting, self.timers, self.checked = [], [], [], []
        self.loop = {'a': 0.0, 'b': 15.0}
        self.playing = False
        link_module = types.SimpleNamespace(Tool=self.tool, AudioPath=lambda: 'song.wav', ReadBundle=lambda: None)
        self.link = Node({'link': Node(module=link_module), 'live': types.SimpleNamespace(chans=lambda: [])},
                         Rangestart=10.0, Rangeend=20.0, Bpm=120.0, Songname='Low Tide', Song='s1', Clock='timeline')
        self.writer, self.audio = Node(), Node()
        self.host = Node({'writer': self.writer, 'song_audio': self.audio, 'stk_core': Node(module=stk_core)},
                         Filename='{song}_{mode}', Mode=mode, Outdir='out', Fps=30, Bitrate=20, Preroll=1, Postroll=1,
                         Source='top', Bakefile='bake.json', Link=self.link, Lastfile='')
        path = os.path.join(KIT, 'strukture_recorder', 'recorder.py')
        self.m = types.ModuleType('recorder')
        self.m.__dict__.update(me=types.SimpleNamespace(parent=lambda: self.host), op=types.SimpleNamespace(TDResources=None),
                               run=lambda *a, **k: self.timers.append((a, k)),
                               project=types.SimpleNamespace(folder=str(tmp_path)))
        exec(compile(open(path, encoding='utf-8').read(), path, 'exec'), self.m.__dict__)
        self.m._in_thread = lambda work, done, *args: self.waiting.append((work, done, args))
        self.m._selfcheck = lambda *a: self.checked.append(a)

    def tool(self, name, args):
        self.calls.append((name, args))
        if name == 'get_transport':
            return {'loop': dict(self.loop)}
        if name == 'transport':
            if args['action'] == 'loop':
                self.loop = {'a': args['a'], 'b': args['b']}
            elif args['action'] in ('play', 'pause'):
                self.playing = args['action'] == 'play'
            return {'positionSec': 10.0}
        return {}

    def ask(self):
        """StruKture does the oldest waiting call; the reply is on its way"""
        work, done, args = self.waiting.pop(0)
        try:
            res, err = work(*args), None
        except Exception as e:
            res, err = None, e
        return lambda: done(res, err)

    def answer(self):
        self.ask()()

    def settle(self):
        while self.waiting:
            self.answer()

    @property
    def status(self):
        return self.host.par.Status.eval()


def test_a_realtime_capture_records_the_range_and_is_checked(tmp_path):
    r = Rig(tmp_path, 'realtime')
    r.m.Record()
    r.settle()
    assert r.writer.par.record.val == 1 and r.playing
    r.m.Stop()
    r.settle()
    assert r.writer.par.record.val == 0 and not r.playing
    assert len(r.checked) == 1 and r.host.par.Lastfile.val == r.m._rt['path']
    assert r.link.par.Clock.val == 'timeline'


@pytest.mark.parametrize('when', ['before the seek answers', 'before the play is asked', 'before the play answers'])
def test_stop_before_strukture_answers_never_starts_the_movie(tmp_path, when):
    r = Rig(tmp_path, 'realtime')
    r.m.Record()
    reply = r.ask()                          # the seek is done, its reply is on its way
    if when != 'before the seek answers':
        reply()
        if when == 'before the play answers':
            reply = r.ask()
    r.m.Stop()
    if when != 'before the play is asked':
        reply()
    r.settle()
    assert r.writer.par.record.val == 0
    assert not r.playing
    assert r.m._busy() is False
    assert r.checked == [] and r.host.par.Lastfile.val == ''        # no movie was made: nothing to check
    assert 'stopped' in r.status


def test_a_reply_to_a_stopped_capture_leaves_the_next_one_alone(tmp_path):
    r = Rig(tmp_path, 'realtime')
    r.m.Record()
    late = r.ask()
    r.m.Stop()
    r.settle()
    r.m.Record()
    late()
    assert len(r.waiting) == 1               # only the new capture's seek
    r.settle()
    assert r.writer.par.record.val == 1 and r.playing


def test_stop_during_a_bake_pauses_strukture_and_puts_its_loop_back(tmp_path):
    r = Rig(tmp_path, 'baked')
    r.m.Record()
    r.settle()
    assert r.playing and r.loop == {'a': 0.0, 'b': 22.0}
    assert r.m._bake['sampling']
    r.m.Stop()
    r.settle()
    assert not r.playing
    assert r.loop == {'a': 0.0, 'b': 15.0}
    assert r.m._busy() is False


def test_stop_before_the_bake_plays_does_the_same_once_strukture_answers(tmp_path):
    r = Rig(tmp_path, 'baked')
    r.m.Record()
    reply = r.ask()
    r.m.Stop()
    reply()
    r.settle()
    assert not r.playing
    assert r.loop == {'a': 0.0, 'b': 15.0}
    assert not r.m._bake.get('sampling')


def test_stop_while_a_bake_is_stored_does_not_go_on_to_render(tmp_path):
    r = Rig(tmp_path, 'baked')
    r.m._offline_start = lambda use_bake: pytest.fail('rendered after Stop')
    r.m.Record()
    r.settle()
    r.m._bake['sampling'] = False
    r.m._bake_finish()
    reply = r.ask()
    r.m.Stop()
    reply()
    r.settle()
    assert r.m._busy() is False
    assert r.loop == {'a': 0.0, 'b': 15.0}


def test_a_bake_that_cannot_start_puts_the_loop_back(tmp_path):
    r = Rig(tmp_path, 'baked')
    plain = r.tool

    def tool(name, args):
        if args.get('action') == 'seek':
            raise RuntimeError('no answer')
        return plain(name, args)
    r.link.op('link').module.Tool = tool
    r.m.Record()
    r.settle()
    assert 'failed' in r.status
    assert r.loop == {'a': 0.0, 'b': 15.0}
