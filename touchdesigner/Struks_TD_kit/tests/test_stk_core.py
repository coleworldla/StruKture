"""kit/stk_core.py: the StruKture for TouchDesigner kit's pure logic (lanes, clock, ranges, conditioning)."""
import json
import math
import os
from pathlib import Path

import numpy as np
import pytest

from kit import stk_core as core

# StruKture's own answers for its evaluator (written by its JS engine): in the StruKture repository, or anywhere with
# STRUKTURE_EVAL3_FIXTURE pointing at a copy
FIXTURE = Path(os.environ.get('STRUKTURE_EVAL3_FIXTURE')
               or Path(__file__).resolve().parents[3] / 'scripts' / 'notch' / 'eval3_conformance.json')
needs_fixture = pytest.mark.skipif(not FIXTURE.is_file(), reason='eval3_conformance.json not found — run in the StruKture '
                                                                 'repository or set STRUKTURE_EVAL3_FIXTURE')


def _fixture():
    return json.loads(FIXTURE.read_text(encoding='utf-8'))


# ---------------------------------------------------------------- lanes: StruKture's evaluator
def test_beats_are_seconds_times_bpm_over_60_without_a_tempo_map():
    assert core.beats(np.array([88.23]), bpm=144)[0] == pytest.approx(211.752)


def test_beats_follow_a_tempo_map():
    tm = [{'start': 0.0, 'bpm': 120}, {'start': 10.0, 'bpm': 60}]
    b = core.beats(np.array([5.0, 10.0, 12.0]), bpm=120, tempo_map=tm)
    assert b.tolist() == pytest.approx([10.0, 20.0, 22.0])


def test_eval_track_holds_outside_and_honours_key_modes():
    keys = [[0, 0.0, 'linear'], [1, 1.0, 'stepped'], [2, 0.0, 'easeout'], [3, 1.0]]
    b = np.array([-1.0, 0.5, 1.5, 2.5, 4.0])
    v = core.eval_track(keys, b)
    assert v[0] == 0.0 and v[-1] == 1.0          # held before the first / after the last key
    assert v[1] == pytest.approx(0.5)            # linear
    assert v[2] == pytest.approx(1.0)            # stepped holds the left key
    assert v[3] == pytest.approx(1 - (1 - 0.5) ** 3)   # easeout


def test_eval_track_default_mode_is_smoothstep_unless_track_is_not_smooth():
    keys = [[0, 0.0], [1, 1.0]]
    assert core.eval_track(keys, np.array([0.25]))[0] == pytest.approx(0.25 * 0.25 * (3 - 0.5))
    assert core.eval_track(keys, np.array([0.25]), smooth=False)[0] == pytest.approx(0.25)


# StruKture's own values, streamed from a test lane (2026-10-05, findings #28): (segment fraction h, value) on 0 -> 1
MEASURED = {
    'bend:0.9': [(0.19559, 0.45111), (0.4964, 0.83469), (0.7972, 0.97221)],
    'bend:-0.6': [(0.2076, 0.08841), (0.50839, 0.2822), (0.7964, 0.62163)],
    'bend:0.3': [(0.19, 0.27357), (0.4876, 0.60096), (0.7884, 0.84904)],
    'ease:0,2': [(0.2024, 0.04097), (0.50319, 0.25321), (0.804, 0.64642)],
    'ease:3,3': [(0.2092, 0.40163), (0.4972, 0.5), (0.8076, 0.61642)],
    'ease:0.5,1.5': [(0.19841, 0.11888), (0.49919, 0.3742), (0.8, 0.72)],
}


@pytest.mark.parametrize('mode', sorted(MEASURED))
def test_eval_track_bend_and_ease_match_strukture(mode):
    keys = [[10.0, 0.0, mode], [12.0, 1.0, 'linear']]
    h = np.array([p[0] for p in MEASURED[mode]])
    v = core.eval_track(keys, 10.0 + 2.0 * h)
    assert v.tolist() == pytest.approx([p[1] for p in MEASURED[mode]], abs=1e-4)


def test_bend_blends_linear_toward_easeout_or_easein_and_malformed_modes_are_linear():
    h = np.array([0.25, 0.5, 0.75])
    seg = lambda m: core.eval_track([[0.0, 0.0, m], [1.0, 1.0]], h)
    assert seg('bend:1').tolist() == pytest.approx(seg('easeout').tolist())
    assert seg('bend:-1').tolist() == pytest.approx(seg('easein').tolist())
    assert seg('bend:0').tolist() == pytest.approx(h.tolist())
    assert seg('ease:1,1').tolist() == pytest.approx(h.tolist())
    assert seg('bend:oops').tolist() == pytest.approx(h.tolist())
    assert core.eval_track([[0.0, 2.0, 'bend:0.5'], [1.0, 4.0]], np.array([0.5]))[0] == pytest.approx(2.0 + 2.0 * (0.5 + 0.375 * 0.5))


def test_eval_track_matches_the_rig_on_day4_codex_kick_keys():
    # measured in TD on 2026-10-01: rig lanes evaluator, Yosemite (144 BPM), d04_cx_kick after the remap
    keys = [[211.728, 0, 'linear'], [211.752, 1, 'easeout'], [212.112, 0, 'linear']]
    t = np.array([88.23, 88.2333, 88.25, 88.30])
    v = core.eval_track(keys, core.beats(t, bpm=144))
    assert v.tolist() == pytest.approx([1.0, 0.935, 0.651, 0.152], abs=2e-3)


@needs_fixture
def test_conformance_modes():
    x = _fixture()
    k1, b = x['segment']['k1'], np.array(x['segment']['b'])
    for m in x['modes']:
        for smooth, side in ((True, m['smooth']), (False, m['linear'])):
            v = core.eval_track([m['key'], k1], b, smooth=smooth)
            assert v.tolist() == pytest.approx(side['v'], abs=1e-12, rel=0), (m['key'], smooth)


@needs_fixture
def test_conformance_lanes():
    for lane in _fixture()['lanes']:                  # the unsorted lane too: read as StruKture's scan reads it
        v = core.eval_track(lane['keys'], np.array(lane['b']), smooth=lane['smooth'])
        assert v.tolist() == pytest.approx(lane['v'], abs=1e-12, rel=0), (lane['name'], lane['smooth'])


@needs_fixture
def test_conformance_timing():
    for t in _fixture()['timing']:
        got = core.beats(np.array(t['s']), bpm=None, tempo_map=t['tempoMap'], beat_dur=t['beatDur'])
        assert got.tolist() == pytest.approx(t['beat'], abs=1e-12, rel=1e-12), t['name']


def test_key_modes_follow_strukture_grammar():
    h = np.array([0.1, 0.25, 0.5, 0.75, 0.9])
    seg = lambda m: core.eval_track([[0.0, 0.0, m], [1.0, 1.0]], h).tolist()
    assert seg('smooth:x') == pytest.approx(seg('linear'))
    assert seg('stepped:1') == pytest.approx(seg('linear'))
    assert seg('bend:1_0') == pytest.approx(seg('linear'))         # Number() refuses "1_0" (float() would take it)
    assert seg('bend:0x1') == pytest.approx(seg('easeout'))        # Number() reads hex: tau 1
    assert seg('bend:5') == pytest.approx(seg('easeout'))          # tau clamped to 1
    assert seg('ease:7,-2') == pytest.approx(seg('ease:3,0'))      # slopes clamped to 0..3
    assert seg([]) == pytest.approx(seg('linear'))                 # a truthy non-string plays linear
    assert seg(0) == pytest.approx(seg('smooth'))                  # a falsy one is the lane default
    unsorted = [[0, 0, 'linear'], [4, 1, 'linear'], [2, 0.5, 'smooth'], [6, 0]]
    assert core.eval_track(unsorted, np.array([3.0]))[0] == pytest.approx(0.75)   # the scan stops at the beat-4 key


def test_lane_channel_names_are_sanitized_with_a_prefix():
    assert core.lane_channel('key_', 'd05 CL / Shape!') == 'key_d05_cl_shape'


# ---------------------------------------------------------------- clock
def test_clock_anchors_bar_one_at_in_and_counts_at_60_over_bpm():
    c = core.clock(89.679 + 0.4 * 5 + 0.1, bpm=150, anchor=89.679, loop=(89.679, 102.479))
    assert c['beat'] == 5 and c['bar'] == 1 and c['phrase'] == 0
    assert c['beat_phase'] == pytest.approx(0.25)
    assert c['bar_phase'] == pytest.approx((5.25 % 4) / 4)
    assert c['loop_phase'] == pytest.approx((2.1) / 12.8)


def test_clock_before_the_anchor_counts_negative_bars_with_positive_phases():
    c = core.clock(89.679 - 0.4, bpm=150, anchor=89.679)
    assert c['beat'] == -1 and c['bar'] == -1
    assert c['bar_phase'] == pytest.approx(0.75)


def test_clock_phrases_default_to_8_bars():
    c = core.clock(10.0 + 8 * 4 * 0.5 + 0.01, bpm=120, anchor=10.0)
    assert c['phrase'] == 1 and c['phrase_phase'] == pytest.approx(0.01 / 16.0, abs=1e-6)


def test_clock_grid_offset_shifts_the_anchor():
    a = core.clock(10.2, bpm=120, anchor=10.0, offset=0.2)
    assert a['beat'] == 0 and a['beat_phase'] == pytest.approx(0.0)


# ---------------------------------------------------------------- ranges from cues
CUES = [{'name': 'POPtober D06 IN', 't': 89.679}, {'name': 'POPtober D06 OUT', 't': 102.479},
        {'name': 'Intro', 't': 0.0}, {'name': 'POPtober D05 IN', 't': 91.48}]


def test_pick_range_matches_cue_name_patterns_case_insensitively():
    assert core.pick_range(CUES, '*d06 in', '*D06 OUT') == (89.679, 102.479, 'cues')


def test_pick_range_falls_back_to_the_transport_loop_then_none():
    assert core.pick_range(CUES, '*D09 IN', '*D09 OUT', loop={'a': 3.0, 'b': 9.0}) == (3.0, 9.0, 'loop')
    assert core.pick_range(CUES, '*D09 IN', '*D09 OUT', loop={'a': 9.0, 'b': 3.0}) is None
    assert core.pick_range(CUES, '*D09 IN', '*D09 OUT') is None


# ---------------------------------------------------------------- live conditioning
def test_one_euro_follows_a_step_quickly_but_smooths_jitter():
    f = core.OneEuro(min_cutoff=1.0, beta=0.5)
    y = [f.step(0.0, 1 / 60) for _ in range(30)]
    y += [f.step(1.0, 1 / 60) for _ in range(12)]
    assert y[-1] > 0.8                                   # 0.2 s after the step it is most of the way there
    f2 = core.OneEuro(min_cutoff=1.0, beta=0.0)
    noisy = [f2.step(0.5 + (0.05 if i % 2 else -0.05), 1 / 60) for i in range(120)]
    assert max(noisy[60:]) - min(noisy[60:]) < 0.03      # +-0.05 jitter is mostly removed


def test_phase_smoother_crosses_the_wrap_forwards():
    p = core.PhaseSmoother(lag=0.05)
    out = [p.step(x, 1 / 60) for x in (0.90, 0.95, 0.99, 0.02, 0.06)]
    assert all(0.0 <= v < 1.0 for v in out)
    assert out[3] > 0.9 or out[3] < 0.1                  # never swings back through 0.5


def test_kick_shaper_has_attack_release_and_a_saturation_guard():
    k = core.KickShaper(gain=3.0, attack=0.0, release=0.2, knee=0.8)
    hit = k.step(1.0, 1 / 60)
    assert 0.8 < hit < 1.0                               # gain*1 = 3 is squashed below 1 by the knee, never pinned
    assert core.KickShaper(gain=3.0, knee=0.8).step(0.2, 1 / 60) == pytest.approx(0.6, abs=1e-6)   # below the knee: linear
    tail = [k.step(0.0, 1 / 60) for _ in range(12)]      # 0.2 s of silence
    assert tail[-1] < hit * 0.5


def test_pulse_decays_from_one_at_the_start_of_each_cycle():
    assert core.pulse(0.0, cycle_s=0.5, decay_s=0.1) == pytest.approx(1.0)
    assert core.pulse(0.5, cycle_s=0.5, decay_s=0.1) == pytest.approx(math.exp(-2.5))
    assert core.pulse(0.99, cycle_s=0.5, decay_s=0.1) < 0.01


def test_loop_phase_spans_n_bars_and_wraps_seamlessly():
    assert core.loop_phase(bar=0, bar_phase=0.0, bars=8) == 0.0
    assert core.loop_phase(bar=3, bar_phase=0.5, bars=8) == pytest.approx(3.5 / 8)
    assert core.loop_phase(bar=8, bar_phase=0.0, bars=8) == 0.0
    assert core.loop_phase(bar=-1, bar_phase=0.5, bars=8) == pytest.approx(7.5 / 8)


def test_match_any_uses_space_separated_glob_patterns():
    assert core.match_any('d03_cl_bar', '*bar* *beat*')
    assert not core.match_any('d03_cl_kick', '*bar* *beat*')
    assert not core.match_any('anything', '')


def test_song_audio_prefers_the_stem_separated_original_then_song_json(tmp_path):
    import json as _json
    src = tmp_path / 'X (b40ec4)' / 'source'
    src.mkdir(parents=True)
    (src / 'stem_original.mp3').write_bytes(b'')
    assert core.song_audio('song_80ec6bb40ec4', tmp_path).endswith('stem_original.mp3')
    song = tmp_path / 'Y (f31dbe)'
    song.mkdir()
    audio = tmp_path / 'Y.mp3'
    audio.write_bytes(b'')
    (song / 'song.json').write_text(_json.dumps({'audio': {'path': str(audio)}}), encoding='utf-8')
    assert core.song_audio('song_795911f31dbe', tmp_path) == str(audio)


def test_audio_path_prefers_get_songs_audioPath_then_the_song_folder(tmp_path):
    own = tmp_path / 'music' / 'track.mp3'
    own.parent.mkdir()
    own.write_bytes(b'')
    assert core.audio_path({'audioPath': str(own)}, 'song_80ec6bb40ec4', tmp_path) == str(own)
    src = tmp_path / 'X (b40ec4)' / 'source'                 # older StruKture: no audioPath, read the song folder
    src.mkdir(parents=True)
    (src / 'stem_original.mp3').write_bytes(b'')
    assert core.audio_path({}, 'song_80ec6bb40ec4', tmp_path).endswith('stem_original.mp3')
    assert core.audio_path({'audioPath': str(tmp_path / 'gone.mp3')}, 'song_80ec6bb40ec4', tmp_path).endswith('stem_original.mp3')
    assert core.audio_path({}, 'song_000000000000', tmp_path) == ''


# ---------------------------------------------------------------- recorder self-check
def test_repeated_runs_counts_frozen_frames_and_long_runs():
    diffs = [8.0, 0.1, 0.0, 0.05, 9.0, 0.1, 7.0, 0.0, 0.0, 0.0, 0.0, 6.0]
    count, runs = core.repeated_runs(diffs, thresh=0.2, min_run=3)
    assert count == 8                        # every near-zero step
    assert runs == [(2, 4), (8, 11)]         # 1-based frame indices of runs of 3+ repeated frames


def test_low_onset_ms_finds_the_opening_hit():
    sr = 8000
    t = np.arange(int(0.6 * sr)) / sr
    quiet = 0.01 * np.sin(2 * np.pi * 60 * t)
    hit = np.where(t >= 0.05, 0.8 * np.sin(2 * np.pi * 60 * t), 0.0)
    assert core.low_onset_ms(quiet + hit, sr) == pytest.approx(50, abs=15)
    assert core.low_onset_ms(quiet, sr) is None


def test_verdict_passes_a_clean_render_and_names_each_failure():
    good = {'frames': 800, 'video_s': 13.333, 'audio_s': 13.328, 'audio_rms': 0.2, 'repeated': 0, 'runs': [],
            'onset_ms': 12}
    v = core.verdict(good, expected_frames=800, fps=60)
    assert v['pass'] and v['failures'] == []
    bad = dict(good, frames=897 - 50, audio_s=12.0, runs=[(2, 12)])
    v = core.verdict(bad, expected_frames=800, fps=60, mode='realtime')
    assert not v['pass'] and set(v['failures']) == {'frames', 'av_length', 'freezes'}


def test_verdict_freezes_only_fail_realtime_but_silence_and_a_static_render_always_fail():
    still = {'frames': 768, 'video_s': 12.8, 'audio_s': 12.79, 'audio_rms': 0.2, 'repeated': 219,
             'runs': [(19, 23), (42, 47)]}
    assert core.verdict(still, 768, 60, mode='offline')['pass']           # a still scene between kicks is fine offline
    assert 'freezes' in core.verdict(still, 768, 60, mode='realtime')['failures']
    silent = dict(still, audio_rms=0.0)
    assert 'silent' in core.verdict(silent, 768, 60, mode='offline')['failures']
    static = dict(still, repeated=760)
    assert 'static' in core.verdict(static, 768, 60, mode='offline')['failures']


# ---------------------------------------------------------------- StruKture's timestamped stream (/strukture/time)
TIME = ['strukture/time%d' % i for i in range(1, 7)]


def test_stream_clock_names_finds_the_six_time_arguments_however_the_osc_in_names_them():
    assert core.stream_clock_names(['d06_cl_bar'] + TIME) == dict(zip(core.STREAM_ROLES, TIME))
    stripped = ['kick'] + ['time%d' % i for i in range(1, 7)]
    assert core.stream_clock_names(stripped)['heard'] == 'time6'
    assert core.stream_clock_names(TIME[:2]) is None                          # all six or nothing
    assert core.stream_clock_names(['d06_cl_time%d' % i for i in range(1, 7)]) is None   # a route, not the clock


def test_stream_clock_follows_heard_between_bundles_and_goes_stale():
    # values from the first bundle measured on 2026-10-05 (Don't Stop, 150 BPM)
    first = {'t': 91.89793, 'beat': 229.7448, 'bar': 56.77996, 'playing': 1.0, 'tick': 1.0, 'heard': 91.86735}
    c = core.StreamClock()
    assert not c.fresh(10.0)
    assert c.update(first, now=10.0)
    assert not c.update(first, now=10.008)                                   # same tick: not a new bundle
    assert c.song_time(10.010) == pytest.approx(91.87735)                    # heard + 10 ms of wall time
    assert c.song_time(10.010, which='t') == pytest.approx(91.90793)
    assert c.update(dict(first, tick=2.0, t=91.90859, heard=91.88506), now=10.0167)
    assert c.fresh(10.05) and not c.fresh(10.5)                              # stale after max(0.1 s, 3 bundles)
    assert c.update(dict(first, tick=3.0, playing=0.0, heard=92.0), now=11.0)
    assert c.song_time(11.05) == pytest.approx(92.0)                         # paused: no extrapolation


def test_stream_clock_smooths_heard_jitter_and_jumps_on_a_seek():
    c = core.StreamClock()
    for i in range(30):                                                      # 0.5 s of bundles, heard +-15 ms jitter
        wall = 10.0 + i / 60.0
        c.update({'t': 0, 'beat': 0, 'bar': 0, 'playing': 1.0, 'tick': i + 1,
                  'heard': 100.0 + i / 60.0 + (0.015 if i % 2 else -0.015)}, now=wall)
    now = 10.0 + 29 / 60.0 + 0.008
    assert c.song_time(now) == pytest.approx(100.0 + 29 / 60.0 + 0.008, abs=0.016)
    c.update({'t': 0, 'beat': 0, 'bar': 0, 'playing': 1.0, 'tick': 99, 'heard': 140.0}, now=now + 0.01)
    assert c.song_time(now + 0.02) == pytest.approx(140.01, abs=1e-6)        # a seek: the old offsets are dropped


def test_stamp_appends_only_changed_values():
    ev = {}
    core.stamp(ev, 1.0, {'a': 0.5, 'b': 1.0})
    core.stamp(ev, 1.1, {'a': 0.5, 'b': 0.0})
    assert ev == {'a': [(1.0, 0.5)], 'b': [(1.0, 1.0), (1.1, 0.0)]}


def test_stream_covers_needs_stamps_across_in_out_without_long_gaps():
    stamps = [89.0 + i / 60.0 for i in range(15 * 60)]                       # 89.0 .. 104.0 at 60 Hz
    assert core.stream_covers(stamps, 89.679, 102.479)
    assert not core.stream_covers(stamps[60:], 89.679, 102.479)              # first bundle 0.32 s after IN
    gap = [s for s in stamps if not 95.0 < s < 95.5]
    assert not core.stream_covers(gap, 89.679, 102.479)
    assert not core.stream_covers([], 89.679, 102.479)


def test_onset_offset_reports_where_the_low_end_rises_in_beats():
    fps, t0, bd = 30, 86.0, 60 / 144
    curve = [0.02 if t0 + i / fps < 88.23 else 0.8 for i in range(120)]
    d = core.onset_offset(87.17, curve, fps, t0, bd)
    assert d == pytest.approx((88.23 - 87.17) / bd, abs=0.1)
