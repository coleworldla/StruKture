"""The lyric visualizer project's start DAT (make_lyrics_toe.START) on a fake TouchDesigner, in a fake song folder:
it finds the words CSV beside the project, the audio and the length in ../song.json, and keeps what the user set."""
import json
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', '..', 'Struks_TD_kit', 'kit', 'strukture_lyrics'))
import make_lyrics_toe  # noqa: E402
import strukture_lyrics  # noqa: E402

FIXTURE = os.path.join(HERE, '..', '..', 'Struks_TD_kit', 'tests', 'fixtures', 'lyrics_words.csv')


class Par(object):
    def __init__(self, v=''):
        self.v = v

    def eval(self):
        return self.v


class Pars(object):
    def __setattr__(self, name, value):
        if isinstance(value, Par):
            object.__setattr__(self, name, value)
        else:
            getattr(self, name).v = value


def node(**pars):
    n = types.SimpleNamespace(par=Pars())
    for k, v in pars.items():
        setattr(n.par, k, Par(v))
    return n


def run(folder, script_pars=None, audio_file='', audio_default=None, install=None):
    readers = {'lyrics': node(**(script_pars or {})), 'lyrics_chop': node(**(script_pars or {}))}
    for s in readers.values():
        if script_pars is None:                      # no Lyrics page yet: setuppars makes it
            s.par.setuppars = Par()
            s.par.setuppars.pulse = (lambda s=s: setattr(s.par, 'Csv', Par('')))
    ops = dict(readers, audio=node(file=audio_file, play=False), left=node(channames='chan1'), right=node(channames='chan2'),
               strukture_lyrics=types.SimpleNamespace(module=strukture_lyrics))
    if audio_default is not None:                    # TouchDesigner's Par.isDefault
        ops['audio'].par.file.isDefault = audio_default
    ops['/local/time'] = node(rate=60, end=600, rangeend=600)
    said = []
    g = {'op': ops.__getitem__, 'project': types.SimpleNamespace(folder=folder), 'debug': said.append,
         'ParMode': types.SimpleNamespace(CONSTANT='CONSTANT', EXPRESSION='EXPRESSION')}
    if install:
        g['app'] = types.SimpleNamespace(installFolder=install)
    exec(compile(make_lyrics_toe.START, 'start', 'exec'), g)
    g['onStart']()
    return ops, said


def song_folder(tmp_path, with_song_json=True, channel=None):
    viz = tmp_path / 'Night Drive' / 'Lyric Visualizer'
    viz.mkdir(parents=True)
    (viz / 'Night Drive words.csv').write_bytes(open(FIXTURE, 'rb').read())
    if with_song_json:
        song = {'fingerprint': {'durationSec': 262.15}, 'audio': {'path': 'C:\\Music\\Night Drive.aif'}}
        if channel:
            song['channel'] = channel
        (tmp_path / 'Night Drive' / 'song.json').write_text(json.dumps(song), encoding='utf-8')
    return str(viz)


def test_a_timecode_song_plays_its_music_side_on_both_speakers(tmp_path):
    ops, _ = run(song_folder(tmp_path, channel='right'))
    assert (ops['left'].par.channames.eval(), ops['right'].par.channames.eval()) == ('chan2', 'chan2')
    ops, _ = run(song_folder(tmp_path / 'b', channel='left'))
    assert (ops['left'].par.channames.eval(), ops['right'].par.channames.eval()) == ('chan1', 'chan1')
    ops, _ = run(song_folder(tmp_path / 'c'))                              # stereo: as it is
    assert (ops['left'].par.channames.eval(), ops['right'].par.channames.eval()) == ('chan1', 'chan2')


def test_it_finds_the_csv_the_audio_and_the_length(tmp_path):
    ops, said = run(song_folder(tmp_path))
    assert ops['lyrics'].par.Csv.eval() == 'Night Drive words.csv'
    assert ops['lyrics_chop'].par.Csv.eval() == 'Night Drive words.csv'
    assert ops['audio'].par.file.eval() == 'C:/Music/Night Drive.aif'
    assert ops['/local/time'].par.end.eval() == int(262.15 * 60) + 60
    assert ops['/local/time'].par.rangeend.eval() == int(262.15 * 60) + 60
    assert said == ['StruKture lyric visualizer: playing C:/Music/Night Drive.aif']


def test_touchdesigners_default_sample_gives_way_to_the_song(tmp_path):
    # Audio File In starts on one of TouchDesigner's samples: a file that exists, but nobody chose it (0.47.1 kept it)
    sample = tmp_path / 'TouchDesigner' / 'Samples' / 'Audio' / 'sample.wav'
    sample.parent.mkdir(parents=True)
    sample.write_bytes(b'RIFF')
    ops, _ = run(song_folder(tmp_path / 'a'), audio_file=str(sample), audio_default=True)
    assert ops['audio'].par.file.eval() == 'C:/Music/Night Drive.aif'
    assert ops['audio'].par.file.mode == 'CONSTANT'                         # the default is an expression
    assert ops['audio'].par.play.eval() is True                              # off, it is silent
    ops, _ = run(song_folder(tmp_path / 'b'), audio_file=str(sample), audio_default=False, install=str(tmp_path / 'TouchDesigner'))
    assert ops['audio'].par.file.eval() == 'C:/Music/Night Drive.aif'       # inside the install folder: TouchDesigner's


def test_without_song_json_the_timeline_runs_to_the_last_word_and_the_audio_stays_empty(tmp_path):
    ops, _ = run(song_folder(tmp_path, with_song_json=False))
    assert ops['audio'].par.file.eval() == ''
    assert ops['/local/time'].par.end.eval() == int((21.0 + 10) * 60) + 60


def test_what_the_user_set_is_kept(tmp_path):
    folder = song_folder(tmp_path)
    mine = os.path.join(folder, 'my words.csv')
    open(mine, 'wb').write(open(FIXTURE, 'rb').read())
    ops, _ = run(folder, script_pars={'Csv': 'my words.csv'}, audio_file=mine, audio_default=False,
                 install=r'C:\Program Files\Derivative\TouchDesigner')                # a file of your own
    assert ops['lyrics'].par.Csv.eval() == 'my words.csv'
    assert ops['audio'].par.file.eval() == mine


def test_the_first_frame_sets_up_when_onstart_did_not_run_and_only_once(tmp_path):
    folder = song_folder(tmp_path)
    ops = {'lyrics': node(Csv=''), 'lyrics_chop': node(Csv=''), 'audio': node(file='', play=False), 'left': node(channames='chan1'),
           'right': node(channames='chan2'), 'strukture_lyrics': types.SimpleNamespace(module=strukture_lyrics),
           '/local/time': node(rate=60, end=600, rangeend=600)}
    said = []
    g = {'op': ops.__getitem__, 'project': types.SimpleNamespace(folder=folder), 'debug': said.append,
         'ParMode': types.SimpleNamespace(CONSTANT='CONSTANT')}
    exec(compile(make_lyrics_toe.START, 'start', 'exec'), g)
    g['onFrameStart'](1)
    assert ops['lyrics'].par.Csv.eval() == 'Night Drive words.csv'
    g['onFrameStart'](2)
    assert len(said) == 1                                                  # set up once


def test_no_csv_beside_it_says_so(tmp_path):
    viz = tmp_path / 'Empty' / 'Lyric Visualizer'
    viz.mkdir(parents=True)
    ops, said = run(str(viz))
    assert ops['lyrics'].par.Csv.eval() == ''
    assert said and 'CSV WORDS' in said[0]


def test_the_project_and_the_reader_give_clock_the_same_expression():
    assert make_lyrics_toe.CLOCK_EXPR == strukture_lyrics.CLOCK_EXPR
    net = make_lyrics_toe.build()
    parm = dict(net.files)['project1/lyrics.parm'].decode('ascii')
    assert 'Clock 67108945 0 "op(me.par.Timeop.eval())[\'t_song\'] if me.par.Timeop.eval() else me.time.seconds"' in parm
    assert not [ln for ln in parm.splitlines() if ln.startswith('Timeop ')]      # empty: the timeline
    assert 'project1/clock.n' not in dict(net.files)


def test_the_live_line_is_on_out1_only_while_a_line_is_sung():
    # [0.48.1] live reads the reader's live_text (empty before a line's first word and after its last) and goes on top
    files = dict(make_lyrics_toe.build().files)
    assert 'text 17 "" "op(\'lyrics\')[\'live_text\', 1].val"' in files['project1/live.parm'].decode('ascii')
    assert '0 \tlive\n1 \tover_next' in files['project1/over_live.n'].decode('ascii')
    assert '0 \tover_live\n' in files['project1/out1.n'].decode('ascii')
    assert 'live_text' in strukture_lyrics.STATE_KEYS and 'live' in strukture_lyrics.NUMBER_KEYS
