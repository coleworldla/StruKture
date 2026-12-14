"""kit/strukture_timeline/tl_core.py: timecode maths, scene resolution and the clock - held to the same fixtures
StruKture's own vitest reads (fixtures/timeline/)."""
import json
import math
import os
import re
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'kit', 'strukture_timeline'))
import tl_core as tl  # noqa: E402

FIX = os.path.join(HERE, 'fixtures', 'timeline')


def _load(name):
    with open(os.path.join(FIX, name), encoding='utf-8') as f:
        return json.load(f)


def S(id, start, length=None, order=0, baked_at=''):
    return tl.SceneSpan(id, start, length, order, baked_at)


def test_tc_cases_fixture_matches():
    cases = _load('tc_cases.json')['cases']
    assert len(cases) >= 11
    for c in cases:
        assert abs(tl.tc_to_seconds(c['tc'], c['rate']) - c['seconds']) < 1e-9, c


def test_ranges_fixture_matches():
    for group in _load('ranges_cases.json')['sets']:
        scenes = [S(s['id'], s['start'], s['length'], s['order']) for s in group['scenes']]
        for c in group['cases']:
            assert tl.resolve(scenes, c['t'], 0, 0).driving == c['driving'], (group['name'], c)


def test_tc_fps_mirrors_strukture():
    assert tl.tc_fps('bogus') == ('30', False, 30.0)
    assert tl.tc_fps('23.976')[2] == 23.976
    assert tl.tc_fps('29.97 DF') == ('29.97 DF', True, 29.97)
    assert tl.tc_fps('29.97 NDF')[2] == 29.97
    assert tl.real_scale('29.97 NDF') == 1.001 and tl.real_scale('23.976') == 1.001 and tl.real_scale('29.97 DF') == 1


def test_hmsf_matches_tc_to_seconds():
    assert tl.hmsf_to_seconds(1, 0, 0, 2, '29.97 DF') == tl.tc_to_seconds('01:00:00;02', '29.97 DF')


def _native_label(n, sel):
    """StruKture's TIMECODE OUT label of frame n (native SmpteEngine / LtcRenderer, written out independently)."""
    nominal = {'23.976': 24, '29.97 NDF': 30, '29.97 DF': 30}.get(sel) or int(sel)
    if sel == '29.97 DF':
        d, m = divmod(n, 17982)
        n += 18 * d + 2 * max(0, (m - 2) // 1798)
    f, s = n % nominal, n // nominal
    return '%02d:%02d:%02d%s%02d' % (s // 3600 % 24, s // 60 % 60, s % 60, ';' if sel == '29.97 DF' else ':', f)


def test_tc_inverts_strukture_timecode_out_exactly():
    true = {'23.976': 24000 / 1001, '29.97 NDF': 30000 / 1001, '29.97 DF': 30000 / 1001, '24': 24, '25': 25,
            '30': 30, '50': 50, '60': 60}
    frames = list(range(0, 4000)) + list(range(17970, 18010)) + list(range(107880, 107900)) + \
        [1798, 1799, 1800, 1801, 1802, 1803, 3597, 3598, 3599, 3600, 3601, 3602, 17981, 17982, 17983, 2000000]
    for sel, fps in true.items():
        for n in frames:
            label = _native_label(n, sel)
            sec = n / fps  # TIMECODE OUT sends frame n from n / true fps on (frame N = floor(realSec x num / den))
            assert abs(tl.tc_to_seconds(label, sel) - sec) < 1e-9, (sel, n, label)
            assert tl.seconds_to_tc(sec, sel) == label, (sel, n)
            assert tl.seconds_to_tc(sec + 0.4 / fps, sel) == label, (sel, n)  # anywhere inside the frame
            assert tl.hmsf_to_frames(*tl.frames_to_hmsf(n, sel), sel) == n
    # labels wrap at 24 h, as TIMECODE OUT's do
    assert tl.seconds_to_tc(86400 + 1.0, '25') == '00:00:01:00'
    assert tl.seconds_to_tc(2589408 * 1001 / 30000, '29.97 DF') == '00:00:00;00'  # a DF day is 2589408 frames


def test_drop_frame_labels():
    df = '29.97 DF'
    # minute 1 starts at ;02 (frames ;00 and ;01 are skipped), every tenth minute keeps them
    assert tl.seconds_to_tc(1800 * 1001 / 30000, df) == '00:01:00;02'
    assert tl.seconds_to_tc(1799 * 1001 / 30000, df) == '00:00:59;29'
    assert tl.seconds_to_tc(17982 * 1001 / 30000, df) == '00:10:00;00'
    assert tl.tc_to_seconds('00:10:00;00', df) == 17982 * 1001 / 30000  # 599.9994: ten DF minutes are 17982 frames
    assert tl.tc_to_seconds('01:00:00;00', df) == 107892 * 1001 / 30000  # 3599.9964
    assert tl.nominal_fps('23.976') == 24 and tl.nominal_fps(df) == 30 and tl.nominal_fps('50') == 50
    assert tl.true_fps('29.97 NDF') == tl.true_fps(df) == 30000 / 1001 and tl.true_fps('25') == 25.0


def test_seconds_to_tc_round_trip():
    for sel in ('30', '25'):
        n = int(sel)
        labels = ['%02d:%02d:%02d:%02d' % (h, m, s, f)
                  for h, m, s, f in [(0, 0, 0, 0), (0, 0, 1, 1), (0, 0, 59, n - 1), (0, 1, 0, 0), (0, 59, 59, n - 1),
                                     (1, 0, 0, 0), (1, 0, 0, 1), (1, 2, 3, 4), (2, 30, 15, 7), (3, 3, 3, 3),
                                     (5, 0, 0, 0), (9, 59, 59, 12), (10, 0, 0, 12), (11, 11, 11, 11),
                                     (12, 0, 0, 0), (15, 45, 30, 10), (18, 18, 18, 18), (20, 0, 1, 0),
                                     (23, 0, 0, 5), (23, 59, 59, n - 1)]]
        assert len(labels) == 20
        for x in labels:
            assert tl.seconds_to_tc(tl.tc_to_seconds(x, sel), sel) == x


def test_seconds_to_tc_df_separator_and_ndf_rate():
    assert tl.seconds_to_tc(tl.tc_to_seconds('01:00:00;02', '29.97 DF'), '29.97 DF') == '01:00:00;02'
    assert tl.seconds_to_tc(tl.tc_to_seconds('01:00:00:00', '29.97 NDF'), '29.97 NDF') == '01:00:00:00'


def test_seconds_to_tc_wraps_at_24h():
    assert tl.seconds_to_tc(86400 + 1.0, '30') == '00:00:01:00'


def test_invalid_tc_is_zero():
    assert tl.tc_to_seconds('1:2:3', '30') == 0.0 and tl.tc_to_seconds(None, '30') == 0.0


def test_range_ends_at_next_start():
    r = {x.id: x for x in tl.scene_ranges([S('A', 100, 50), S('B', 120, None, 1)])}
    assert r['A'].end == 120


def test_range_ends_at_length():
    r = {x.id: x for x in tl.scene_ranges([S('A', 100, 10), S('B', 120, None, 1)])}
    assert r['A'].end == 110


def test_unset_scene_only_as_fallback():
    scenes = [S('U', 0, None, 0), S('A', 100, 50, 1)]
    assert tl.resolve(scenes, 110, 0, 0).driving == 'A'
    assert tl.resolve(scenes, 5, 0, 0).driving == 'U'


def test_same_start_newer_bake_drives():
    scenes = [S('a', 100, 50, 0, '2026-12-13T10:00Z'), S('b', 100, 50, 1, '2026-12-13T11:00Z')]
    r = tl.resolve(scenes, 110, 0, 0)
    assert r.driving == 'b' and r.warnings == ('same-start:a,b',)


def test_preroll_and_tail_cook_but_do_not_drive():
    scenes = [S('A', 100, 50, 0), S('B', 150, 50, 1)]
    r = tl.resolve(scenes, 148.5, 2, 1)
    assert r.driving == 'A' and r.cooking == {'A', 'B'}
    r = tl.resolve(scenes, 150.5, 2, 1)
    assert r.driving == 'B' and r.cooking == {'A', 'B'}
    r = tl.resolve(scenes, 151.5, 2, 1)
    assert r.driving == 'B' and r.cooking == {'B'}


def test_scene_time_is_t_minus_start():
    assert tl.resolve([S('A', 100, 50)], 110.25, 0, 0).scene_time == 10.25


def test_next_and_to_next():
    r = tl.resolve([S('A', 100, 50, 0), S('B', 150, 50, 1)], 110, 0, 0)
    assert r.next == 'B' and r.to_next == 40.0


def test_none_time_drives_nothing():
    r = tl.resolve([S('A', 100, 50)], None, 2, 1)
    assert r.driving is None and r.cooking == frozenset() and r.next is None and r.to_next is None


def test_rate_warning_names_both_rates():
    assert tl.rate_warning('25', {'30'}) == 'Timecode is 25 fps but the set list is 30 fps.'
    assert tl.rate_warning('30', {'30'}) == ''
    assert tl.rate_warning(None, {'30'}) == ''
    assert tl.rate_warning('25', {'30', '24'}) == 'Timecode is 25 fps but the set list is 24 / 30 fps.'


def test_clock_locked_freewheel_lost():
    c = tl.Clock()
    assert c.update(0, 10) == (10, 'LOCKED')
    assert c.update(1, None) == (11, 'FREEWHEEL')
    assert c.update(2.5, None) == (None, 'LOST')
    assert c.dropouts == 1


def test_clock_relock_counts_new_dropout():
    c = tl.Clock()
    c.update(0, 10)
    c.update(0.5, None)
    c.update(0.6, None)  # still the same dropout
    assert c.dropouts == 1
    assert c.update(1, 11) == (11, 'LOCKED')  # back where the freewheel had got to: taken at once
    c.update(1.5, None)
    assert c.dropouts == 2


def test_clock_relock_elsewhere_after_dropout_needs_confirmation():
    # the signal comes back at another place (StruKture located during the dropout): followed once confirmed
    c = tl.Clock(frame=1 / 30)
    c.update(0, 10)
    c.update(0.5, None)
    assert c.update(1.0, 20.0)[1] == 'FREEWHEEL'
    assert c.update(1.0 + 1 / 30, 20.0 + 1 / 30)[1] == 'FREEWHEEL'
    assert c.update(1.0 + 2 / 30, 20.0 + 2 / 30) == (pytest.approx(20.0 + 2 / 30), 'LOCKED')
    assert c.dropouts == 1 and c.glitches == 0


def test_clock_never_locked_is_lost():
    assert tl.Clock().update(5, None) == (None, 'LOST')


def test_clock_long_gap_counts_dropout():
    # the first missing reading comes after the freewheel window: still one dropout, straight to LOST
    c = tl.Clock(freewheel=2.0)
    c.update(0, 10)
    assert c.update(5, None) == (None, 'LOST')
    assert c.dropouts == 1
    assert c.update(6, None) == (None, 'LOST')
    assert c.dropouts == 1


def test_clock_backwards_wall_is_safe():
    # a wall clock that steps back counts as no time passed, never as negative time
    c = tl.Clock()
    c.update(10, 100)
    assert c.update(9.5, None) == (100, 'FREEWHEEL')
    assert c.dropouts == 1


def test_clock_follows_running_timecode_smoothly():
    # 30 fps timecode read by a 60 fps TouchDesigner: every reading comes twice. LOCKED throughout, no dropout,
    # and the time rises every cook by one cook's wall time (never a 33 ms step), never a frame past the reading
    c = tl.Clock(frame=1 / 30)
    cook, prev = 1 / 60, None
    for k in range(600):
        wall, reading = 100 + k * cook, 3600 + (k // 2) / 30
        t, state = c.update(wall, reading)
        assert state == 'LOCKED' and not c.held
        assert reading - 1e-9 <= t <= reading + 1 / 30 + 1e-9
        if prev is not None:
            assert 0 < t - prev <= cook + 1e-9
        prev = t
    assert c.dropouts == 0


def test_clock_held_reading_is_locked_without_dropout():
    # a sender holding the frame its playhead stands on: the time is that reading exactly, still LOCKED
    c = tl.Clock(frame=1 / 30)
    for k in range(120):
        t, state = c.update(k / 60, 10.0)
    assert (t, state) == (10.0, 'LOCKED') and c.held and c.dropouts == 0
    # moving again from the frame it stood on: followed at once
    assert c.update(2.1, 10.0 + 1 / 30) == (pytest.approx(10.0 + 1 / 30), 'LOCKED') and not c.held


def _run(c, k0, k1, start, at=0, every=2):
    """Feed 30 fps timecode from `start` (reading frame `at` at Tick k0) to a 60 fps Tick; returns [(t, state)]."""
    return [c.update(k / 60, start + (at + (k - k0) // every) / 30) for k in range(k0, k1)]


def test_clock_locate_lands_within_four_ticks():
    # a real jump (StruKture located, or the next song): three readings that continue each other confirm it
    c = tl.Clock(frame=1 / 30)
    _run(c, 0, 20, 100.0)
    out = _run(c, 20, 30, 250.0)
    landed = next(i for i, (t, _) in enumerate(out) if abs(t - 250.0) < 0.2)
    assert landed <= 4, out
    assert all(abs(t - 100.0 - 20 / 60) < 0.2 for t, _ in out[:landed])  # ran on meanwhile
    assert all(s == 'LOCKED' for _, s in out) and c.dropouts == 0 and c.glitches == 0
    assert out[-1][0] == pytest.approx(250.0 + 4 / 30 + 1 / 60, abs=1e-6)


def test_clock_locate_while_stopped_lands():
    # held at one frame, then StruKture locates while stopped: a reading that stands still elsewhere
    c = tl.Clock(frame=1 / 30)
    for k in range(30):
        c.update(k / 60, 50.0)
    assert c.held
    out = [c.update(k / 60, 80.0) for k in range(30, 45)]
    landed = next(i for i, (t, _) in enumerate(out) if t == 80.0)
    assert landed <= 7 and all(t == 50.0 for t, _ in out[:landed]) and c.glitches == 0


def test_clock_refuses_the_measured_ltc_glitches():
    # measured with a 0.02 s audio buffer: 02:01:16:17 running, then single readings 02:02:22:03 (a flipped bit,
    # fields possible), 22:52:10:04 and 00:01:16:xx (the hour bit dropped); 02:02:22:31 and frame 35 are refused by
    # tc_fields_ok before the clock. The clock never follows one, stays LOCKED, counts each once.
    sec = lambda h, m, s, f: tl.hmsf_to_seconds(h, m, s, f, '30')
    c = tl.Clock(frame=1 / 30)
    start = sec(2, 1, 16, 17)
    bad = {40: sec(2, 2, 22, 3), 41: sec(2, 2, 22, 3), 90: sec(22, 52, 10, 4), 140: sec(0, 1, 18, 8),
           141: sec(0, 1, 18, 8)}
    prev = None
    for k in range(200):
        true = start + (k // 2) / 30
        if k in (60, 61):  # 02:02:22:31: frame 31 at 30 fps
            assert not tl.tc_fields_ok(2, 2, 22, 31, '30')
            t, state = c.refuse(k / 60, key=(2, 2, 22, 31))
        elif k == 110:
            assert not tl.tc_fields_ok(2, 1, 20, 35, '30')
            t, state = c.refuse(k / 60, key=(2, 1, 20, 35))
        else:
            t, state = c.update(k / 60, bad.get(k, true))
        assert state == 'LOCKED' and abs(t - true) <= 2 / 30 + 1e-9, (k, t, true)
        if prev is not None:
            assert t >= prev - 1e-9
        prev = t
    assert c.glitches == 5 and c.dropouts == 0


def test_clock_glitch_while_held_is_refused():
    c = tl.Clock(frame=1 / 30)
    for k in range(20):
        c.update(k / 60, 50.0)
    assert c.update(20 / 60, 7342.1) == (50.0, 'LOCKED') and c.held
    assert c.update(21 / 60, 50.0) == (50.0, 'LOCKED') and c.glitches == 0  # given up: a glitch after GRACE
    for k in range(22, 40):
        c.update(k / 60, 50.0)
    assert c.glitches == 1 and c.jumps == 0


def test_clock_seek_with_a_late_old_frame_is_a_jump_not_a_glitch():
    # a sender that, after a seek, sends one more frame of where it was before going on from the new place
    c = tl.Clock(frame=1 / 30)
    _run(c, 0, 20, 100.0)
    old = 100.0 + 10 / 30
    feed = [(20, 250.0), (21, 250.0), (22, old), (23, old), (24, 250.0 + 2 / 30), (25, 250.0 + 2 / 30),
            (26, 250.0 + 3 / 30), (27, 250.0 + 3 / 30), (28, 250.0 + 4 / 30)]
    out = [c.update(k / 60, tc) for k, tc in feed]
    assert abs(out[-1][0] - (250.0 + 4 / 30)) < 1 / 30, out
    assert all(s == 'LOCKED' for _, s in out)
    for k in range(29, 80):
        c.update(k / 60, 250.0 + (k - 20) // 2 / 30)
    assert c.glitches == 0 and c.jumps == 1 and c.dropouts == 0


def test_clock_three_seeks_three_jumps():
    c = tl.Clock(frame=1 / 30)
    _run(c, 0, 20, 100.0)
    _run(c, 20, 60, 400.0)
    _run(c, 60, 100, 30.0)
    _run(c, 100, 140, 1200.0)
    assert c.glitches == 0 and c.jumps == 3
    assert abs(c.last - (1200.0 + 19 / 30)) < 2 / 30


def test_clock_a_valid_but_garbled_reading_is_still_a_glitch():
    c = tl.Clock(frame=1 / 30)
    _run(c, 0, 20, 100.0)
    c.update(20 / 60, 3700.0)  # one reading an hour away, never gone on from
    out = _run(c, 21, 60, 100.0, at=10)
    assert all(abs(t - (100.0 + (10 + (k - 21) // 2) / 30)) <= 2 / 30 + 1e-9 for k, (t, _) in zip(range(21, 60), out))
    assert c.glitches == 1 and c.jumps == 0
    c.update(60 / 60, 3800.0)
    c.update(61 / 60, 3800.0 + 1 / 30)  # two in a row, then nothing more: still not a jump
    _run(c, 62, 100, 100.0, at=31)
    assert c.glitches == 3 and c.jumps == 0


def test_tc_fields_ok():
    assert tl.tc_fields_ok(2, 1, 16, 29, '30') and tl.tc_fields_ok(23, 59, 59, 24, '25')
    for h, m, s, f, r in ((2, 1, 16, 30, '30'), (2, 1, 16, 35, '30'), (24, 0, 0, 0, '30'), (1, 60, 0, 0, '30'),
                          (1, 0, 60, 0, '30'), (1, 0, 0, 25, '25'), (1, 0, 0, 24, '24'), (-1, 0, 0, 0, '30')):
        assert not tl.tc_fields_ok(h, m, s, f, r), (h, m, s, f, r)
    assert tl.tc_fields_ok(1, 0, 0, 29, '29.97 DF') and tl.tc_fields_ok(1, 10, 0, 0, '29.97 DF')
    assert not tl.tc_fields_ok(1, 1, 0, 0, '29.97 DF') and not tl.tc_fields_ok(1, 1, 0, 1, '29.97 DF')
    assert tl.tc_fields_ok(1, 1, 0, 2, '29.97 DF') and not tl.tc_fields_ok('x', 0, 0, 0, '30')


def test_clock_latency_runs_ahead_only_while_running():
    c = tl.Clock(frame=1 / 30, latency=0.15)
    t, s = c.update(0.0, 100.0)
    assert (t, s) == (pytest.approx(100.15), 'LOCKED')
    t, s = c.update(1 / 60, 100.0)
    assert t == pytest.approx(100.15 + 1 / 60)
    for k in range(2, 20):
        t, s = c.update(k / 60, 100.0)
    assert c.held and t == 100.0  # held: the stop position exactly
    t, s = c.update(20 / 60, 100.0 + 1 / 30)
    assert t == pytest.approx(100.0 + 1 / 30 + 0.15)
    t, s = c.update(1.0, None)
    assert s == 'FREEWHEEL' and t > 100.15


def test_clock_counts_one_glitch_per_refused_reading():
    c = tl.Clock(frame=1 / 30)
    c.update(0, 10.0)
    c.refuse(1 / 60, key=(1, 2, 3, 40))
    c.refuse(2 / 60, key=(1, 2, 3, 40))  # the same garbled frame read on the next Tick
    c.update(3 / 60, 10.0 + 1 / 30)
    c.refuse(4 / 60, key=(1, 2, 3, 40))  # again later: counted again
    assert c.glitches == 2


def test_clock_frozen_source_freewheels_when_told():
    # stall='freewheel': a source that freezes its last value when its signal goes; a stall is a loss
    c = tl.Clock(freewheel=2.0, frame=1 / 30, stall='freewheel')
    states = [c.update(k / 60, 10.0)[1] for k in range(60)]
    assert states[0] == 'LOCKED' and states[-1] == 'FREEWHEEL' and c.dropouts == 1 and not c.held
    # counting on at rate 1 from the reading, from when it last changed
    assert c.update(1.0, 10.0) == (pytest.approx(11.0), 'FREEWHEEL')
    assert c.update(3.0, 10.0) == (None, 'LOST') and c.dropouts == 1
    assert c.update(3.1, 12.0) == (12.0, 'LOCKED')


def test_clock_reading_is_the_last_reading():
    c = tl.Clock(frame=1 / 30.0)
    assert c.reading is None
    c.update(0.0, 10.0)
    c.update(0.2, 10.0)  # held
    assert c.reading == 10.0 and c.held
    c.update(0.3, None)
    assert c.reading == 10.0  # a missing reading leaves the last one


def test_clock_reset_forgets_the_hold():
    # a new source: its first reading is new even when it equals the old one, and the hold is timed afresh
    c = tl.Clock(frame=1 / 30)
    for k in range(30):
        c.update(k / 60, 10.0)
    assert c.held
    c.reset()
    assert c.update(5.0, 10.0) == (10.0, 'LOCKED') and not c.held
    assert c.update(5.0 + 1 / 60, 10.0)[0] == pytest.approx(10 + 1 / 60) and not c.held
    c.reset(lose=True)  # the clock source changed: the old time is not freewheeled, and no dropout
    assert c.update(6.0, None) == (None, 'LOST') and c.dropouts == 0


def test_clock_float64_after_hours():
    c = tl.Clock()
    t = 0.0
    for i in range(4 * 3600 * 60):
        t += 1 / 60
        c.update(t, t)
    assert abs(c.last - t) < 1e-9


def _golden():
    g = _load('td_keys_golden.json')
    return {k: v for k, v in g.items() if k != 'cases'}, g['cases']


def test_key_rows_match_golden():
    meta, cases = _golden()
    assert len(cases) >= 7
    for c in cases:
        assert tl.key_rows('c0', c['keys'], meta) == c['rows'], c['name']


def test_channel_row_matches_golden():
    meta, cases = _golden()
    assert tl.channel_row('c0', 'c0', meta) == cases[0]['channelRow']


def test_key_rows_reject_unknown_fn():
    meta, _ = _golden()
    with pytest.raises(tl.PayloadError) as e:
        tl.key_rows('c0', [[0, 0, 'linear'], [1, 1, 'bezier']], meta)
    assert e.value.code == 'BAD_REQUEST' and 'bezier' in e.value.message and 'c0' in e.value.message


# ---- contract: validation, routing, PIN, ids, sidecar path, chunk assembly (Task 3) ----
import copy  # noqa: E402
import re  # noqa: E402


def _scene():
    return copy.deepcopy(_load('scene_min.json'))


def _err(fn, *a):
    with pytest.raises(tl.PayloadError) as e:
        fn(*a)
    return e.value


def test_scene_min_is_valid():
    out = tl.validate_scene(_load('scene_min.json'))
    assert out['scene']['id'] == 'night-signal'
    assert isinstance(out['scene']['rate'], float) and out['scene']['rate'] == 60.0
    assert out['channels'][0]['keys'][1] == [2.0, 0.75, 'cubic', 0.5, -0.25]


def test_rejects_wrong_protocol():
    p = _scene()
    p['protocol'] = 'strukture.timeline.0'
    assert _err(tl.validate_scene, p).code == 'PROTOCOL'


def test_rejects_bad_rate():
    for bad in (0, -60, float('nan'), '60', None):
        p = _scene()
        p['scene']['rate'] = bad
        assert _err(tl.validate_scene, p).code == 'BAD_REQUEST', bad
    p = _scene()
    del p['scene']['rate']
    assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'


def test_rejects_keys_out_of_order():
    p = _scene()
    p['channels'][0]['keys'] = [[0, 0, 'linear'], [2, 1, 'linear'], [1, 0, 'linear']]
    e = _err(tl.validate_scene, p)
    assert e.code == 'BAD_REQUEST' and 'c0' in e.message


def test_rejects_non_finite_value():
    for bad in (float('nan'), float('inf')):
        p = _scene()
        p['channels'][0]['keys'][0][1] = bad
        assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'


def test_rejects_slope_on_linear():
    p = _scene()
    p['channels'][0]['keys'][0] = [0, 0, 'linear', 1.0, 1.0]
    assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'


def test_cubic_needs_both_finite_slopes():
    for keys in ([[0, 0, 'cubic'], [1, 1, 'linear']],
                 [[0, 0, 'cubic', 1.0], [1, 1, 'linear']],
                 [[0, 0, 'cubic', 1.0, float('nan')], [1, 1, 'linear']]):
        p = _scene()
        p['channels'][0]['keys'] = keys
        assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'


def test_rejects_unknown_fn_and_kind():
    p = _scene()
    p['channels'][0]['keys'][0][2] = 'bezier'
    assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'
    p = _scene()
    p['channels'][0]['kind'] = 'text'
    assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'


def test_rejects_menu_without_names():
    p = _scene()
    del p['channels'][1]['menu']
    assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'


def test_rejects_duplicate_channel_ids():
    p = _scene()
    p['channels'][1]['id'] = 'c0'
    assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'


def test_rejects_empty_ids_and_non_dict():
    p = _scene()
    p['scene']['id'] = ''
    assert _err(tl.validate_scene, p).code == 'BAD_REQUEST'
    assert _err(tl.validate_scene, []).code == 'BAD_REQUEST'


def test_validate_times_and_verify():
    rows = tl.validate_times({'protocol': tl.PROTOCOL, 'scenes': [
        {'id': 'a', 'order': 0, 'startTc': '01:00:00:00', 'startSec': 3600, 'fps': '30', 'length': None}]})
    assert rows[0]['startSec'] == 3600.0 and rows[0]['length'] is None
    assert _err(tl.validate_times, {'protocol': 'x', 'scenes': []}).code == 'PROTOCOL'
    assert tl.validate_verify({'protocol': tl.PROTOCOL, 'id': 'a', 'times': [0, 1.5]}) == ('a', [0.0, 1.5])


def test_verify_caps_times():
    p = {'protocol': tl.PROTOCOL, 'id': 'a', 'times': [0.0] * 20001}
    assert _err(tl.validate_verify, p).code == 'BAD_REQUEST'
    p['times'] = [0.0] * 20000
    assert len(tl.validate_verify(p)[1]) == 20000
    p['times'] = [float('nan')]
    assert _err(tl.validate_verify, p).code == 'BAD_REQUEST'


def test_route_table():
    r = tl.route
    assert r('POST', '/strukture/v1/scene') == 'scene'
    assert r('DELETE', '/strukture/v1/scene') == 'delete'
    assert r('DELETE', '/strukture/v1/scene?id=a') == 'delete'
    assert r('GET', '/strukture/v1/thumb') == 'thumb_get'
    assert r('POST', '/strukture/v1/thumb') == 'thumb_post'
    assert r('OPTIONS', '/strukture/v1/status') == 'options'
    assert r('GET', '/strukture/v1/status') == 'status'
    assert r('GET', '/strukture/v1/inspect?op=/x') == 'inspect'
    assert r('POST', '/strukture/v1/verify') == 'verify'
    assert r('POST', '/strukture/v1/times') == 'times'
    assert r('POST', '/strukture/v1/scenecomp') == 'scenecomp'
    assert r('POST', '/strukture/v1/preview') == 'preview'
    assert r('POST', '/strukture/v1/latency') == 'latency'
    assert r('GET', '/strukture/v1/latency') is None
    assert r('GET', '/other') is None
    assert r('GET', '/strukture/v1/nope') is None
    assert r('PUT', '/strukture/v1/scene') is None


def test_pin_rules():
    # the Web Server DAT's clientAddress is 'host:port' (measured: '127.0.0.1:55493')
    for c in ('127.0.0.1', '127.0.0.1:55493', '::1', '[::1]:8080', '::ffff:127.0.0.1', 'localhost'):
        assert tl.pin_ok(c, True, '', None) == (True, ''), c
        assert tl.pin_ok(c, True, '1234', None) == (True, ''), c
        assert tl.pin_ok(c, False, '', None) == (True, ''), c  # All Adapters without a PIN listens on 127.0.0.1
        # All Adapters with a PIN: this computer sends it too (a header can stand in for the client address)
        assert tl.pin_ok(c, False, '1234', None) == (False, 'PIN needed'), c
        assert tl.pin_ok(c, False, '1234', 'nope') == (False, 'wrong PIN'), c
        assert tl.pin_ok(c, False, '1234', '1234') == (True, ''), c
    far = '192.0.2.5:55493'
    assert tl.pin_ok(far, True, '1234', '1234') == (False, 'this computer only')
    assert tl.pin_ok(far, False, '', '') == (False, 'this computer only')  # no PIN set
    assert tl.pin_ok(far, False, '1234', None) == (False, 'PIN needed')
    assert tl.pin_ok(far, False, '1234', '') == (False, 'PIN needed')
    assert tl.pin_ok(far, False, '1234', '9999') == (False, 'wrong PIN')
    assert tl.pin_ok(far, False, '1234', '1234') == (True, '')


def test_client_host_strips_the_port():
    assert tl.client_host('127.0.0.1:55493') == '127.0.0.1'
    assert tl.client_host('[::1]:55493') == '::1'
    assert tl.client_host('::1') == '::1'
    assert tl.client_host('::ffff:127.0.0.1') == '::ffff:127.0.0.1'
    assert tl.client_host('localhost:80') == 'localhost'
    assert tl.client_host('192.0.2.5') == '192.0.2.5'
    assert tl.client_host(None) == ''


def test_is_local():
    for a in ('127.0.0.1', '127.0.0.1:55493', '127.4.5.6:1', '::1', '[::1]:8080', '::ffff:127.0.0.1',
              '[::ffff:127.0.0.1]:9', 'localhost', 'LOCALHOST:1'):
        assert tl.is_local(a), a
    for a in ('192.0.2.5:55493', '192.0.2.20', '::ffff:192.0.2.5', '', None, 'example.test', '0.0.0.0',
              '192.0.2.127:1', '[::1'):
        assert not tl.is_local(a), a


def test_safe_id_plain_and_odd():
    assert tl.safe_id('night_signal') == 'night_signal'
    a, b = tl.safe_id('Mara Vell \u203a Low Tide \u2726'), tl.safe_id('Mara Vell \u203a Low Tide')
    assert re.match(r'^[a-z0-9_]{1,49}$', a) and a != b


def test_safe_id_long_is_unique():
    base = 'a' * 40
    a, b = tl.safe_id(base + 'x' * 20), tl.safe_id(base + 'y' * 20)
    assert a != b and len(a) <= 49 and len(b) <= 49


def test_op_name_rules():
    assert tl.op_name('03 Glass Harbor') == 'n03_Glass_Harbor'
    assert tl.op_name('') == 'scene'
    assert tl.op_name('\u2726\u2726') == 'scene'


def test_sidecar_dir_none_for_untitled():
    assert tl.sidecar_dir('/x', False) is None
    assert tl.sidecar_dir('', True) is None
    assert tl.sidecar_dir('/x', True) == '/x/strukture_timeline'


def test_assembler_joins_parts_any_order():
    a = tl.Assembler()
    assert a.add(0, 'u', 2, 3, 'c') is None
    assert a.add(1, 'u', 0, 3, 'a') is None
    assert a.add(2, 'u', 1, 3, 'b') == 'abc'
    assert a.add(3, 'u', 0, 1, 'z') == 'z'  # a finished upload is forgotten


def test_assembler_rejects_bad_parts():
    a = tl.Assembler()
    assert _err(a.add, 0, 'u', 2, 2, 'x').code == 'BAD_REQUEST'
    assert _err(a.add, 0, 'u', -1, 2, 'x').code == 'BAD_REQUEST'
    a.add(0, 'v', 0, 3, 'x')
    assert _err(a.add, 1, 'v', 1, 4, 'y').code == 'BAD_REQUEST'


def test_assembler_drops_stale_uploads():
    a = tl.Assembler()
    assert a.add(0, 'u', 0, 2, 'a') is None
    assert a.expire(60) == []
    assert a.expire(61) == ['u']
    assert a.add(62, 'u', 1, 2, 'b') is None


def test_assembler_caps_concurrent_uploads():
    big = tl.Assembler(max_chars=10)
    assert big.add(0.0, 'u', 0, 3, 'abcd') is None and big.add(0.0, 'u', 1, 3, 'efgh') is None
    assert 'larger than' in _err(big.add, 0.0, 'u', 2, 3, 'ijk').message and big.pending() == []
    assert big.add(0.0, 'v', 0, 2, 'abcdefghij') is None  # a resent part replaces its own size
    assert big.add(0.0, 'v', 0, 2, 'abcdefghij') is None
    a = tl.Assembler(cap=2)
    assert a.add(0, 'u1', 0, 2, 'a') is None
    assert a.add(1, 'u2', 0, 2, 'b') is None
    assert a.add(2, 'u1', 1, 2, 'A') == 'aA'  # a finished upload frees its place
    assert a.add(3, 'u3', 0, 2, 'c') is None
    assert a.add(4, 'u4', 0, 2, 'd') is None  # a third at once: the oldest (u2) is dropped
    assert a.pending() == ['u3', 'u4']
    assert (a.received('u3'), a.received('u2')) == (1, 0)
    assert a.add(5, 'u3', 1, 2, 'C') == 'cC'
    assert _err(a.add, 6, 'u5', True, 2, 'x').code == 'BAD_REQUEST'  # a bool is not a part number


# ---- the link server (Task 5): request parsing, chunk envelopes, inspect rows ----

def _env(**up):
    u = {'id': 'up-1', 'part': 0, 'parts': 2}
    u.update(up)
    return {'protocol': tl.PROTOCOL, 'upload': u, 'text': '{"a"'}


def test_validate_chunk():
    assert tl.validate_chunk(_env()) == ('up-1', 0, 2, '{"a"')
    assert tl.is_chunk(_env()) and not tl.is_chunk(_scene()) and not tl.is_chunk([])
    for bad in ({'part': True}, {'parts': True}, {'part': 1.0}, {'parts': '2'}, {'id': ''}, {'id': 7},
                {'part': 2}, {'part': -1}, {'parts': 0}, {'parts': tl.MAX_UPLOAD_PARTS + 1}, {'id': 'x' * 201}):
        assert _err(tl.validate_chunk, _env(**bad)).code == 'BAD_REQUEST', bad
    e = _env()
    del e['text']
    assert _err(tl.validate_chunk, e).code == 'BAD_REQUEST'
    assert _err(tl.validate_chunk, dict(_env(), text=5)).code == 'BAD_REQUEST'
    assert _err(tl.validate_chunk, dict(_env(), upload='up-1')).code == 'BAD_REQUEST'
    assert _err(tl.validate_chunk, dict(_env(), protocol='x')).code == 'PROTOCOL'


def test_parse_body():
    assert tl.parse_body(b'{"a": 1}') == {'a': 1}
    assert tl.parse_body('{"a": [1.5]}') == {'a': [1.5]}
    for bad in (b'', b'  ', None, b'{not json', b'\xff\xfe{}', b'[1, 2]', b'"x"', b'{"a": NaN}', b'{"a": -Infinity}',
                b'[' * 100000, b'{"a": ' + b'9' * 5000 + b'}'):
        assert _err(tl.parse_body, bad).code == 'BAD_REQUEST', bad[:20] if bad else bad


def test_huge_numbers_are_bad_requests():
    big = tl.parse_body(b'{"protocol": "strukture.timeline.1", "id": "x", "times": [' + b'9' * 400 + b', 1e999]}')
    assert _err(tl.validate_verify, big).code == 'BAD_REQUEST'
    big['times'] = [1e999]
    assert _err(tl.validate_verify, big).code == 'BAD_REQUEST'


def test_payload_paths_are_operator_paths():
    p = _scene()
    p['channels'][0]['op'] = 'op("/project1")'
    assert 'operator path' in _err(tl.validate_scene, p).message
    p = _scene()
    p['scene']['sceneComp'] = '../scene_a'
    assert 'scene.sceneComp' in _err(tl.validate_scene, p).message
    p = _scene()
    p['scene']['target'] = '/project1/out*'
    assert 'scene.target' in _err(tl.validate_scene, p).message
    p = _scene()
    p['scene']['sceneComp'], p['scene']['target'] = '', None
    out = tl.validate_scene(p)
    assert (out['scene']['sceneComp'], out['scene']['target']) == ('', None)


def _layout():
    return {'groups': [{'id': 'g1', 'name': 'LIGHTS', 'color': '#FF6AD5', 'parent': None, 'order': 0, 'collapsed': False},
                       {'id': 'g2', 'name': 'warm', 'color': None, 'parent': 'g1', 'order': 1, 'collapsed': True}],
            'lanes': [{'channel': 'c0', 'laneId': 'l-hue', 'name': 'Hue', 'color': '#00ffaa', 'group': 'g2', 'order': 2},
                      {'channel': 'c1', 'laneId': 'l-mood', 'name': 'Mood', 'color': None, 'group': None, 'order': 3}]}


def test_layout_is_optional_and_kept():
    assert 'layout' not in tl.validate_scene(_scene()) and 'reference' not in tl.validate_scene(_scene())
    p = _scene()
    p['layout'] = _layout()
    out = tl.validate_scene(p)['layout']
    assert out['groups'][0]['color'] == '#ff6ad5' and out['groups'][1]['parent'] == 'g1'
    assert out['groups'][1]['collapsed'] is True and out['lanes'][0]['group'] == 'g2'
    assert out['lanes'][1] == {'channel': 'c1', 'laneId': 'l-mood', 'name': 'Mood', 'color': None, 'group': None,
                               'order': 3.0}


def test_layout_refusals():
    cases = [
        (lambda l: l['groups'][1].update(parent='nope'), 'does not list'),
        (lambda l: l['groups'][0].update(parent='g2'), 'inside itself'),
        (lambda l: l['groups'].append(dict(l['groups'][0])), 'twice'),
        (lambda l: l['lanes'][0].update(channel='c9'), 'does not have'),
        (lambda l: l['lanes'][1].update(channel='c0'), 'two lanes'),
        (lambda l: l['lanes'][0].update(group='g9'), 'does not list'),
        (lambda l: l['lanes'][0].update(color='red'), '#rrggbb'),
        (lambda l: l['groups'][0].update(collapsed='yes'), 'true or false'),
        (lambda l: l.update(lanes={}), 'must be lists'),
    ]
    for change, said in cases:
        p = _scene()
        p['layout'] = _layout()
        change(p['layout'])
        e = _err(tl.validate_scene, p)
        assert e.code == 'BAD_REQUEST' and said in e.message, (said, e.message)


def _b64(values):
    import base64
    import struct
    return base64.b64encode(struct.pack('<%df' % len(values), *values)).decode('ascii')


def test_reference_is_kept_and_decoded():
    p = _scene()
    p['reference'] = {'rate': 60, 'start': 0, 'channels': {'c0': _b64([0.0, 0.25, 0.5]), 'c1': _b64([1.0])}}
    out = tl.validate_scene(p)['reference']
    assert (out['rate'], out['start'], out['step']) == (60.0, 0, 1)
    assert tl.reference_values(out['channels']['c0']) == [0.0, 0.25, 0.5]
    assert tl.reference_values('!!!!') == []
    for bad, said in (({'rate': 0}, 'greater than 0'), ({'start': 1.5}, 'whole number'), ({'step': 0}, 'whole number'),
                      ({'channels': {'c7': _b64([1.0])}}, 'not in the scene'),
                      ({'channels': {'c0': 'abc'}}, 'base64'),
                      ({'channels': {'c0': 'AAA='}}, 'whole float32')):
        p = _scene()
        p['reference'] = dict({'rate': 60, 'start': 0, 'channels': {'c0': _b64([0.0])}}, **bad)
        e = _err(tl.validate_scene, p)
        assert said in e.message, (bad, e.message)


def test_param_label_scene_then_parameter():
    sc = '/project1/test_scenes/scene_a'
    assert tl.param_label(sc, sc, 'Hue') == 'scene_a › Hue'
    assert tl.param_label(sc, sc + '/noise', 'Period') == 'scene_a › noise › Period'
    assert tl.param_label(sc, sc + '/fx/level1', 'Opacity') == 'scene_a › fx › level1 › Opacity'
    assert tl.param_label(sc, '/project1/lights/wash', 'Dimmer') == 'wash › Dimmer'  # outside the scene COMP
    assert tl.param_label(None, sc, 'Hue') == 'scene_a › Hue'
    assert tl.param_label(sc + '/', sc + '/noise/', 'Period') == 'scene_a › noise › Period'
    assert tl.param_label('/project1/test', '/project1/test_scenes/x', 'Hue') == 'x › Hue'  # not inside


def test_lane_label_the_names_seen_live():
    # exactly the name a tester saw shown in full in CURVES and LIVE PARAMETERS: never the path or the range
    name = '/project1/test_scenes/scene_a › Hue [0..1]'
    sc = '/project1/test_scenes/scene_a'
    assert tl.lane_label(name, sc, 'Hue', sc) == 'scene_a › Hue'
    assert tl.lane_label(name, sc, 'Hue') == 'scene_a › Hue'
    assert tl.lane_label('Wash level', sc, 'Intensity', sc) == 'scene_a › Intensity'  # by the binding, always
    assert tl.lane_label('scene_a › Hue', sc, 'Hue', sc) == 'scene_a › Hue'  # the new short form
    assert tl.lane_label(name, '', 'Hue', sc) == 'scene_a › Hue'  # no operator bound: the name says it
    assert tl.lane_label('scene_a › noise › Period', '', '', sc) == 'scene_a › noise › Period'
    assert tl.lane_label('Wash [0..1]', '', 'x') == 'Wash'
    assert tl.lane_label('', '', 'Hue') == 'Hue'
    # the layout's lane names show as their channel does
    layout = {'groups': [], 'lanes': [{'channel': 'c1', 'laneId': 'l1', 'name': name, 'color': None, 'group': None,
                                       'order': 0}]}
    named = {'c1': 'scene_a › Hue'}
    rows = tl.layout_rows(layout, [('c1', 'scene_a › Hue')], (), lambda cid, nm: named.get(cid))
    assert rows[0]['name'] == 'scene_a › Hue'
    assert tl.layout_rows(layout, [('c1', 'Hue')])[0]['name'] == name  # no label given: as sent


def test_lane_target_long_and_short_forms():
    sc = '/project1/test_scenes/scene_a'
    assert tl.lane_target('/project1/test_scenes/scene_a › Hue [0..1]') == (sc, 'Hue')
    assert tl.lane_target('/project1/x/noise1 > Period') == ('/project1/x/noise1', 'Period')
    assert tl.lane_target('scene_a › Hue', sc) == (sc, 'Hue')
    assert tl.lane_target('scene_a › noise › Period [0..4]', sc) == (sc + '/noise', 'Period')
    assert tl.lane_target('scene_a › fx › level1 › Opacity', sc) == (sc + '/fx/level1', 'Opacity')
    assert tl.lane_target('scene_b › Hue', sc) is None  # another scene's name
    assert tl.lane_target('scene_a › Hue') is None  # no scene COMP to resolve it against
    assert tl.lane_target('Wash level', sc) is None and tl.lane_target('', sc) is None
    assert tl.lane_target('scene_a › ', sc) is None


def test_layout_rows_groups_any_depth():
    layout = {'groups': [{'id': 'g1', 'name': 'LIGHTS', 'color': '#ff0000', 'parent': None, 'order': 0, 'collapsed': False},
                         {'id': 'g2', 'name': 'warm', 'color': None, 'parent': 'g1', 'order': 1, 'collapsed': False},
                         {'id': 'g3', 'name': 'empty', 'color': None, 'parent': None, 'order': 5, 'collapsed': False}],
              'lanes': [{'channel': 'c2', 'laneId': '', 'name': 'Hue', 'color': None, 'group': 'g2', 'order': 2},
                        {'channel': 'c1', 'laneId': '', 'name': '', 'color': '#00ff00', 'group': None, 'order': 4},
                        {'channel': 'c3', 'laneId': '', 'name': 'Dim', 'color': None, 'group': 'g1', 'order': 3}]}
    chans = [('c1', 'Mood'), ('c2', 'hue'), ('c3', 'dim'), ('c4', 'Speed')]
    rows = tl.layout_rows(layout, chans)
    assert [(r['kind'], r.get('id') or r.get('channel'), r['depth']) for r in rows] == [
        ('group', 'g1', 0), ('group', 'g2', 1), ('chan', 'c2', 2), ('chan', 'c3', 1), ('chan', 'c1', 0),
        ('chan', 'c4', 0)]
    assert rows[0]['count'] == 2 and rows[1]['count'] == 1 and rows[2]['color'] == '#ff0000'  # inherits LIGHTS
    assert rows[4]['name'] == 'Mood' and rows[4]['color'] == '#00ff00'  # no lane name: the channel's
    shut = tl.layout_rows(layout, chans, {'g2'})
    assert [r.get('id') or r.get('channel') for r in shut] == ['g1', 'g2', 'c3', 'c1', 'c4'] and shut[1]['collapsed']
    assert [r.get('id') or r.get('channel') for r in tl.layout_rows(layout, chans, {'g1'})] == ['g1', 'c1', 'c4']
    flat = tl.layout_rows(None, chans)
    assert [(r['channel'], r['depth'], r['name']) for r in flat] == [('c1', 0, 'Mood'), ('c2', 0, 'hue'),
                                                                     ('c3', 0, 'dim'), ('c4', 0, 'Speed')]


def test_max_diff_and_grade():
    m, frac, n = tl.max_diff([0.0, 0.5, float('nan'), 1.0], [0.0, 0.50005, 0.2, 1.0], 0.0, 1.0)
    assert abs(m - 5e-5) < 1e-12 and abs(frac - 5e-5) < 1e-12 and n == 3
    assert tl.max_diff([], [1.0], 0, 1) == (None, None, 0)
    assert tl.max_diff([float('nan')], [1.0], 0, 1) == (None, None, 0)
    assert tl.max_diff([2.0], [3.0], 5.0, 5.0)[1] == math.inf
    assert [tl.diff_grade(x) for x in (None, 0.0, 1e-4, 5e-3, 0.5)] == ['', 'ok', 'ok', 'warn', 'err']


def test_host_and_origin():
    for host in (None, '', '127.0.0.1:47940', 'localhost', '[::1]:47940', '127.0.0.5', 'Mara-PC:47940', 'mara-pc.'):
        assert tl.host_ok(host, ['mara-pc'], False) == (True, ''), host
    for host in ('glass-harbor.example:47940', '192.0.2.5', '[2001:db8::1]:47940', 'localhost.example'):
        ok, why = tl.host_ok(host, ['mara-pc'], False)
        assert not ok and 'not this computer' in why, host
    assert tl.host_ok('glass-harbor.example', ['mara-pc'], True) == (True, '')  # a PIN guards the link
    for origin in (None, 'http://localhost:5173', 'http://127.0.0.1:5173', 'http://[::1]:5173', 'https://juce.backend',
                   'HTTP://LOCALHOST:5173'):
        assert tl.origin_ok(origin), origin
    for origin in ('null', 'https://example.com', 'http://localhost.example.com', 'http://192.0.2.9:5173', 'file://',
                   'http://localhost:5173/path', 'javascript:alert(1)'):
        assert not tl.origin_ok(origin), origin


def test_backoff():
    b = tl.Backoff(limit=3, window=10.0, hold=5.0)
    for t in (0.0, 1.0):
        b.failed('a', t)
        assert b.blocked('a', t) == 0.0
    b.failed('a', 2.0)
    assert b.blocked('a', 2.0) == 5.0 and b.blocked('b', 2.0) == 0.0
    assert b.blocked('a', 7.0) == 0.0
    b.failed('a', 8.0)
    b.passed('a')
    b.failed('a', 9.0)
    b.failed('a', 9.5)
    assert b.blocked('a', 9.5) == 0.0  # a good PIN clears the count
    b.failed('c', 0.0)
    b.failed('c', 20.0)
    b.failed('c', 21.0)
    assert b.blocked('c', 21.0) == 0.0  # the first is outside the window


def test_splice_written_at():
    text = '{"protocol":"strukture.timeline.1","scene":{"id":"low-tide"},"channels":[]}  \n'
    out = tl.splice_written_at(text, '2026-12-13T10:00:00Z')
    assert json.loads(out) == dict(json.loads(text), writtenAt='2026-12-13T10:00:00Z')
    with pytest.raises(ValueError):
        tl.splice_written_at('[1]', 'x')


def test_plan_resolves_like_a_list():
    scenes = [S('A', 100, 50), S('B', 120, None, 1), S('C', 120, 10, 2, 'z')]
    plan = tl.Plan(scenes)
    for t in (None, 99.0, 100.0, 119.9, 120.0, 125.0, 131.0, 500.0):
        assert tl.resolve(plan, t, 2.0, 1.0) == tl.resolve(scenes, t, 2.0, 1.0), t
    assert tl.scene_range_at(plan, 121.0) == tl.scene_range_at(scenes, 121.0)
    assert plan.warnings == ('same-start:B,C',) and len(plan) == 3


def test_op_path():
    assert tl.op_path('/project1/scenes/night_signal') == '/project1/scenes/night_signal'
    assert tl.op_path('/') == '/'
    for bad in ('', 'project1', '../x', '/project1/', '/project1//x', '/project1/*', '/a b', "/x')", '/x\n',
                None, 5):
        assert _err(tl.op_path, bad).code == 'BAD_REQUEST', bad


def test_query_values():
    assert tl.query_str({'id': 'night-signal'}, 'id') == 'night-signal'
    for pars in ({}, {'id': ''}, None, {'id': 5}):
        assert _err(tl.query_str, pars, 'id').code == 'BAD_REQUEST'
    assert tl.query_flag({'all': '1'}, 'all') and tl.query_flag({'all': 'true'}, 'all')
    assert not tl.query_flag({}, 'all') and not tl.query_flag({'all': '0'}, 'all') and not tl.query_flag(None, 'all')


def test_validate_preview():
    P = tl.PROTOCOL
    assert tl.validate_preview({'protocol': P, 'id': 'night-signal', 'at': 2, 'play': True}) == \
        ('night-signal', 2.0, True)
    assert tl.validate_preview({'protocol': P, 'id': 'night-signal'}) == ('night-signal', 0.0, False)
    assert tl.validate_preview({'protocol': P, 'id': None, 'at': None, 'play': None}) == (None, 0.0, False)
    for bad in ({'id': ''}, {}, {'id': 'x', 'at': 'soon'}, {'id': 'x', 'at': float('nan')}, {'id': 'x', 'play': 1},
                {'id': 'x', 'play': 'yes'}, {'id': 3}):
        assert _err(tl.validate_preview, dict(bad, protocol=P)).code == 'BAD_REQUEST', bad
    assert _err(tl.validate_preview, {'id': None}).code == 'PROTOCOL'


def test_validate_thumb_and_scenecomp():
    P = tl.PROTOCOL
    assert tl.validate_thumb({'protocol': P, 'id': 'a', 'at': 2}) == ('a', 2.0)
    for bad in ({'id': 'a'}, {'id': 'a', 'at': None}, {'id': '', 'at': 0}, {'id': 'a', 'at': True}):
        assert _err(tl.validate_thumb, dict(bad, protocol=P)).code == 'BAD_REQUEST', bad
    assert tl.validate_scenecomp({'protocol': P, 'name': 'Paper Moons'}) == ('Paper Moons', True)
    assert tl.validate_scenecomp({'protocol': P, 'name': 'Paper Moons', 'template': False}) == ('Paper Moons', False)
    assert _err(tl.validate_scenecomp, {'protocol': P, 'name': 'x', 'template': 0}).code == 'BAD_REQUEST'
    for kind in ('2d', '3d', 'custom'):
        assert tl.validate_scenecomp({'protocol': P, 'name': 'Low Tide', 'template': kind}) == ('Low Tide', kind)
    for bad in ('2D', 'no', '', None, 1):
        assert _err(tl.validate_scenecomp, {'protocol': P, 'name': 'x', 'template': bad}).code == 'BAD_REQUEST', bad
    for bad in ({'name': ''}, {'name': 5}, {}):
        assert _err(tl.validate_scenecomp, dict(bad, protocol=P)).code == 'BAD_REQUEST', bad
    assert _err(tl.validate_scenecomp, {'name': 'x'}).code == 'PROTOCOL'


def test_template_kind():
    assert tl.template_kind(True, '3d') == '3d'
    assert tl.template_kind(True, 'custom') == 'custom'
    assert tl.template_kind(True, 'nonsense') == '2d'
    assert tl.template_kind(False, '3d') is None
    assert tl.template_kind('2d', 'custom') == '2d'
    assert tl.template_kind('custom', '2d') == 'custom'
    assert tl.TEMPLATE_KINDS == ('2d', '3d', 'custom')


def test_error_codes_map_to_http():
    assert tl.HTTP_STATUS == {'BAD_REQUEST': 400, 'PROTOCOL': 400, 'NOT_FOUND': 404, 'PIN': 403, 'FORBIDDEN': 403,
                              'REFUSED': 409, 'BUSY': 409, 'INTERNAL': 500}


def _par(**kw):
    a = dict(name='Hue', label='Hue', style='Float', page='Look', min=0.0, max=1.0, normMin=0.0, normMax=1.0,
             clampMin=False, clampMax=False, mode='constant', isFloat=True, isInt=False, isToggle=False, isMenu=False,
             isPulse=False, isMomentary=False, menuNames=None, menuLabels=None)
    a.update(kw)
    return a


def test_td_par_kinds():
    hue = tl.td_par(_par())
    assert hue == {'name': 'Hue', 'label': 'Hue', 'style': 'Float', 'page': 'Look', 'min': 0.0, 'max': 1.0,
                   'normMin': 0.0, 'normMax': 1.0, 'clampMin': False, 'clampMax': False, 'mode': 'constant',
                   'kind': 'float', 'drivable': True}
    assert tl.td_par(_par(style='Int', isFloat=False, isInt=True))['kind'] == 'int'
    tog = tl.td_par(_par(style='Toggle', isFloat=False, isToggle=True, menuNames=['off', 'on']))
    assert (tog['kind'], tog['drivable']) == ('toggle', True) and 'menuNames' not in tog
    menu = tl.td_par(_par(style='StrMenu', isFloat=False, isMenu=True, menuNames=['a', 'b'], menuLabels=['A', 'B']))
    assert (menu['kind'], menu['menuNames'], menu['menuLabels']) == ('menu', ['a', 'b'], ['A', 'B'])
    for style, flag in (('Pulse', 'isPulse'), ('Momentary', 'isMomentary'), ('Str', None), ('File', None)):
        p = tl.td_par(_par(style=style, isFloat=False, **({flag: True} if flag else {})))
        assert (p['kind'], p['drivable']) == (None, False) and p['reason'] == 'a %s parameter cannot be keyed' % style
    for mode in ('expression', 'export', 'bind'):
        p = tl.td_par(_par(mode=mode))
        assert (p['kind'], p['drivable']) == ('float', False) and mode in p['reason']
    # a Menu parameter with no entries (a TOP's chanmask, measured): nothing to key
    mask = tl.td_par(_par(style='Menu', isFloat=False, isMenu=True, menuNames=None, menuLabels=None))
    assert (mask['kind'], mask['drivable'], mask['reason']) == (None, False, 'a Menu parameter without entries '
                                                                             'cannot be keyed')
    assert 'menuNames' not in mask
    ro = tl.td_par(_par(readOnly=True))
    assert (ro['kind'], ro['drivable'], ro['reason']) == ('float', False, 'it is read-only')


def test_td_par_own_export_is_drivable():
    # the component's own out1 exports to the parameter (Write Mode export): drivable, kind as usual
    own = tl.td_par(_par(mode='export', ownExport=True))
    assert (own['kind'], own['drivable'], own['mode']) == ('float', True, 'export') and 'reason' not in own
    menu = tl.td_par(_par(style='Menu', isFloat=False, isMenu=True, menuNames=['a'], menuLabels=['A'], mode='export',
                          ownExport=True))
    assert (menu['kind'], menu['drivable']) == ('menu', True)
    # an export from anything else, an expression or a bind is not
    for kw in (dict(mode='export', ownExport=False), dict(mode='export'), dict(mode='expression', ownExport=True),
               dict(mode='bind', ownExport=True)):
        p = tl.td_par(_par(**kw))
        assert (p['kind'], p['drivable']) == ('float', False) and kw['mode'] in p['reason'], kw
    assert tl.td_par(_par(mode='export', ownExport=True, readOnly=True))['reason'] == 'it is read-only'


def test_validate_latency():
    P = tl.PROTOCOL
    assert tl.validate_latency({'protocol': P, 'latencyMs': 150}) == 150.0
    assert tl.validate_latency({'protocol': P, 'latencyMs': 0}) == 0.0
    assert tl.validate_latency({'protocol': P, 'latencyMs': 500.0}) == 500.0
    for bad in (-1, 500.5, 'x', None, True, float('nan')):
        assert _err(tl.validate_latency, {'protocol': P, 'latencyMs': bad}).code == 'BAD_REQUEST', bad
    assert _err(tl.validate_latency, {'latencyMs': 10}).code == 'PROTOCOL'


def test_art_timecode_parser():
    pk = tl.art_timecode_packet(2, 1, 16, 17, 3)
    assert len(pk) == 19 and pk[:8] == b'Art-Net\x00' and pk[8:10] == b'\x00\x97'
    assert tl.parse_art_timecode(pk) == (2, 1, 16, 17, '30')
    for kind, rate in ((0, '24'), (1, '25'), (2, '29.97 DF'), (3, '30')):
        assert tl.parse_art_timecode(tl.art_timecode_packet(1, 2, 3, 4, kind)) == (1, 2, 3, 4, rate)
    assert tl.parse_art_timecode(tl.art_timecode_packet(1, 2, 3, 4, 4)) is None  # unknown Type
    dmx = bytearray(pk)
    dmx[8:10] = b'\x00\x50'  # ArtDmx
    assert tl.parse_art_timecode(bytes(dmx)) is None
    assert tl.parse_art_timecode(pk[:18]) is None and tl.parse_art_timecode(b'') is None
    assert tl.parse_art_timecode(b'Art-Nyt\x00' + pk[8:]) is None
    assert tl.parse_art_timecode(bytearray(pk)) == (2, 1, 16, 17, '30')
    assert tl.parse_art_timecode(pk + b'\x00\x00') == (2, 1, 16, 17, '30')  # padding after the packet
    assert tl.parse_art_timecode(None) is None


def test_show_clock_plays_through_a_gap():
    spans = [S('a', 100, 10), S('b', 130, 10)]
    c = tl.ShowClock(105.0)
    assert not c.playing
    c.play()
    for _ in range(60 * 20):  # 20 s at 60 fps: past the end of a, through the gap, into b
        c.advance(1 / 60, spans)
    assert c.pos == pytest.approx(125.0)
    assert tl.resolve(spans, c.pos, 0, 0).driving is None  # in the gap, still running
    for _ in range(60 * 10):
        c.advance(1 / 60, spans)
    assert tl.resolve(spans, c.pos, 0, 0).driving == 'b'


def test_show_clock_go_pause_stop():
    spans = [S('a', 100, 10), S('b', 130, 10)]
    c = tl.ShowClock(0.0)
    c.go(130.0)
    assert c.playing and c.pos == 130.0
    c.advance(2.0, spans)
    c.pause()
    c.advance(1.0, spans)
    assert c.pos == pytest.approx(132.0) and not c.playing
    c.play()
    c.advance(1.0, spans)
    c.stop()
    assert c.pos == pytest.approx(132.0) and not c.playing  # back to where PLAY started
    c.locate(90.0)
    c.play()
    c.advance(3.0, spans)
    c.stop()
    assert c.pos == 90.0
    c.locate(-5)
    assert c.pos == 0.0


def test_show_clock_loop_scene():
    spans = [S('a', 100, 10), S('b', 130, 10)]
    c = tl.ShowClock(108.0)
    c.loop = True
    c.play()
    c.advance(3.0, spans)
    assert c.pos == pytest.approx(101.0)  # a ends at 110: back to its start
    c.locate(120.0)  # in the gap nothing loops
    c.advance(15.0, spans)
    assert c.pos == pytest.approx(135.0)
    c.loop = False
    c.advance(10.0, spans)
    assert c.pos == pytest.approx(145.0)


def test_show_clock_stays_stopped_after_reload():
    c = tl.ShowClock.from_saved(212.5, playing=True)
    assert c.pos == 212.5 and not c.playing
    c.advance(1.0)
    assert c.pos == 212.5


def test_confirm_second_click_within_window():
    k = tl.Confirm(2.0)
    assert not k.ask('internal', 10.0)
    assert k.ask('internal', 11.5)
    assert not k.ask('internal', 12.0)  # used up: asks again
    assert not k.ask('project', 12.5)  # another change starts over
    assert not k.ask('internal', 13.0)
    assert not k.ask('internal', 15.5)  # too late: this is a first click again
    assert k.ask('internal', 16.0)


def test_show_running_and_scrub():
    assert tl.show_running('timecode', 'LOCKED', False, False)
    assert not tl.show_running('timecode', 'LOCKED', True, False)
    assert tl.show_running('artnet', 'FREEWHEEL', False, False)
    assert not tl.show_running('chop', 'LOST', False, False)
    assert tl.show_running('internal', 'INTERNAL', False, True)
    assert not tl.show_running('internal', 'INTERNAL', False, False)
    assert not tl.show_running('project', 'INTERNAL', False, True)
    assert tl.scrub_refusal('internal', False) is None and tl.scrub_refusal('timecode', True) is None
    assert 'Timecode drives' in tl.scrub_refusal('artnet', False)
    assert 'timeline' in tl.scrub_refusal('project', False)
    assert set(tl.EXTERNAL) < set(tl.CLOCK_SOURCES)


def test_anim_end_is_a_whole_number_of_frames():
    # a 77 BPM song baked to 190.129875 s: end = last key + 10 s spread TouchDesigner's samples, the scene ran late
    e = tl.anim_end(190.129875 + 10.0, 60)
    assert e == 201.0 and (e * 60).is_integer()
    assert tl.anim_end(200.0, 60) == 200.0 and tl.anim_end(200.0000001, 30) == 201.0
    for end in (200.129875, 314.7325, 12.0, 0.5):
        e = tl.anim_end(end, 59.94)
        n = e * 59.94
        assert e >= end and n == float(round(n)), (end, e, n)
        assert e - end < 1 / 59.94 + 1e-9  # the next whole frame, not later
    assert tl.anim_end(5.0, 0) == 5.0


def test_tc_valid():
    assert tl.tc_valid('02:00:00:00') and tl.tc_valid('1:2:3;4')
    assert not tl.tc_valid('') and not tl.tc_valid('2:00') and not tl.tc_valid(None)


def test_show_rate_choice_and_auto():
    assert tl.show_rate('30') == 30.0
    assert tl.show_rate('2997') == 30000 / 1001  # the frames TIMECODE OUT counts a real second, not 29.97
    assert tl.show_rate('23976') == 24000 / 1001
    assert tl.show_rate('auto') == 30.0  # no timecode read yet
    assert tl.show_rate('auto', '25') == 25.0
    assert tl.show_rate('auto', '29.97 DF') == tl.show_rate('auto', '29.97 NDF') == 30000 / 1001
    assert tl.show_rate('auto', 'bogus') == 30.0
    assert tl.show_rate_name(60.0) == '60' and tl.show_rate_name(29.97) == '2997'
    assert tl.show_rate_name(30000 / 1001) == '2997' and tl.show_rate_name(24000 / 1001) == '23976'
    assert tl.show_rate_name(48.0) is None


def test_frame_rate_and_same_rate():
    assert tl.frame_rate(29.97) == tl.frame_rate(30000 / 1001) == 30000 / 1001
    assert tl.frame_rate(23.976) == 24000 / 1001 and tl.frame_rate(25) == 25.0 and tl.frame_rate(None) == 0.0
    assert tl.same_rate(29.97, 30000 / 1001) and tl.same_rate(23.976, 24000 / 1001)
    assert not tl.same_rate(29.97, 30) and not tl.same_rate(23.976, 24)


def _start_sec(tc, sel):
    """StruKture's startSec for a Start TC (tdStartSec): its tcOffsetSec, the label read as seconds at 29.97 / 23.976
    (x 1.001 at 29.97 NDF and 23.976), on the frame TIMECODE OUT sends there: floor(offset x R + 1e-6) / R."""
    h, m, s, f = (int(x) for x in re.split(r'[:;.]', tc))
    fps = {'23.976': 23.976, '29.97 NDF': 29.97, '29.97 DF': 29.97}.get(sel) or float(sel)
    offset = (h * 3600 + m * 60 + s + f / fps) * tl.real_scale(sel)
    r = tl.true_fps(sel)
    return math.floor(offset * r + 1e-6) / r


SHOW_RATE_OF = {'23.976': '23976', '24': '24', '25': '25', '29.97 NDF': '2997', '29.97 DF': '2997', '30': '30'}


@pytest.mark.parametrize('sel,start', [
    ('29.97 NDF', '01:02:03:15'),  # a non-zero frames field
    ('29.97 NDF', '01:00:00:00'),  # a whole second
    ('29.97 DF', '01:00:00;00'),
    ('29.97 DF', '00:03:10;14'),
    ('23.976', '00:10:00:00'),  # from a whole second
    ('23.976', '01:02:03:21'),
    ('24', '01:00:00:05'),
    ('25', '00:59:59:24'),
    ('30', '01:02:03:15'),
])
def test_timecode_frame_n_plays_scene_frame_n_for_an_hour(sel, start):
    """Walk TIMECODE OUT's labels from a song's start for an hour: label n frames in decodes (hmsf_to_seconds) to a
    show time whose scene frame (frame_index at the Show Rate) is n, every frame: none late, none doubled."""
    rate = tl.show_rate(SHOW_RATE_OF[sel])
    start_sec = _start_sec(start, sel)
    first = int(round(start_sec * tl.true_fps(sel)))
    hour = int(round(3600 * tl.true_fps(sel)))
    prev = -1
    for n in range(hour + 1):
        h, m, s, f = tl.frames_to_hmsf(first + n, sel)
        t = tl.hmsf_to_seconds(h, m, s, f, sel)
        k = tl.frame_index(t - start_sec, rate)
        assert k == n, (sel, start, n, k, '%02d:%02d:%02d:%02d' % (h, m, s, f))
        assert k == prev + 1
        prev = k
        if n % 997 == 0:  # TouchDesigner cooking faster than timecode: inside the frame it stays on n
            assert tl.frame_index(t - start_sec + 0.9 / tl.true_fps(sel), rate) == n
            assert abs(tl.scene_frame(t - start_sec, rate) * rate - n) < 1e-6


def test_scene_frame_plays_whole_frames():
    r = 30.0
    for n in (0, 1, 29, 30, 1799, 9000):
        v = tl.hmsf_to_seconds(0, 0, 0, n, '30')  # timecode frame n
        assert round(tl.scene_frame(v, r) * r, 9) == n
        # predicted times inside frame n (TouchDesigner cooking at 60, latency) stay on n
        assert round(tl.scene_frame(v + 0.4 / r, r) * r, 9) == n
        assert round(tl.scene_frame(v + 0.999 / r, r) * r, 9) == n
    # a time a hair under a frame (floating error of start TC subtraction) is that frame
    start = tl.hmsf_to_seconds(15, 0, 0, 0, '30')
    t = tl.hmsf_to_seconds(15, 1, 44, 17, '30')
    assert round(tl.scene_frame(t - start, r) * r, 9) == 104 * 30 + 17
    assert tl.scene_frame(None, r) is None


def test_drops_counts_skipped_frames():
    d = tl.Drops()
    assert d.tick(100, 0.0) == 0
    assert d.tick(101, 0.016) == 0
    assert d.tick(104, 0.066) == 2
    assert d.tick(105, 30.0) == 0
    assert d.total == 2 and d.last_minute(30.0) == 2
    assert d.tick(110, 61.0) == 4
    assert d.total == 6 and d.last_minute(61.0) == 4  # the first two are over a minute old


# ---- the set list and scene assignment ----

def _song(sid, name, order, comp=None):
    return {'id': sid, 'name': name, 'order': order, 'startTc': '01:00:00:00', 'startSec': 3600.0 + order,
            'length': 200.0, 'sceneComp': comp}


def test_setlist_validated_and_ordered():
    songs = tl.validate_setlist({'protocol': tl.PROTOCOL, 'songs': [
        _song('b', 'Low Tide', 2, '/project1/scenes/low_tide'), _song('a', 'Glass Harbor', 1)]})
    assert [s['id'] for s in songs] == ['a', 'b']
    assert songs[0]['sceneComp'] == '' and songs[1]['sceneComp'] == '/project1/scenes/low_tide'
    assert songs[1]['length'] == 200.0
    assert _err(tl.validate_setlist, {'protocol': 'x', 'songs': []}).code == 'PROTOCOL'
    for bad in ({'protocol': tl.PROTOCOL}, {'protocol': tl.PROTOCOL, 'songs': [_song('a', 'x', 1)] * 2},
                {'protocol': tl.PROTOCOL, 'songs': [dict(_song('a', 'x', 1), sceneComp='scenes/x')]},
                {'protocol': tl.PROTOCOL, 'songs': [dict(_song('a', 'x', 1), order='1')]},
                {'protocol': tl.PROTOCOL, 'songs': [dict(_song('a', 'x', 1), id='')]}):
        assert _err(tl.validate_setlist, bad).code == 'BAD_REQUEST'


def test_setlist_merge_keeps_a_td_assignment_until_adopted():
    songs = tl.validate_setlist({'protocol': tl.PROTOCOL, 'songs': [_song('a', 'Glass Harbor', 0),
                                                                    _song('b', 'Low Tide', 1, '/p/low')]})
    first = {e['id']: e for e in tl.merge_setlist(songs, {}, 'T0')}
    assert first['a']['sceneComp'] == '' and first['b']['assignedAt'] == 'T0' and first['b']['sent'] == '/p/low'
    assert first['a']['assignedAt'] is None  # never given a COMP
    held = dict(first, a=dict(first['a'], sceneComp='/p/glass', assignedBy='td', assignedAt='2026-12-13T20:00:00Z'))
    out = {e['id']: e for e in tl.merge_setlist(songs, held, 'NOW')}  # StruKture has not taken it yet
    assert out['a']['sceneComp'] == '/p/glass' and out['a']['assignedBy'] == 'td'
    assert out['b']['sceneComp'] == '/p/low' and out['b']['assignedBy'] == 'strukture' and out['b']['assignedAt'] == 'T0'
    st = {e['id']: e for e in tl.setlist_status(tl.merge_setlist(songs, held, 'NOW'))}
    assert st['a']['sceneComp'] == '/p/glass' and st['a']['assignedBy'] == 'td' and 'sent' not in st['a']
    # StruKture adopted it: the same COMP comes back, and it is StruKture's again (its later changes apply)
    songs2 = [dict(s, sceneComp='/p/glass') if s['id'] == 'a' else s for s in songs]
    out2 = {e['id']: e for e in tl.merge_setlist(songs2, out, 'LATER')}
    assert out2['a']['assignedBy'] == 'strukture' and out2['a']['assignedAt'] == '2026-12-13T20:00:00Z'
    songs3 = [dict(s, sceneComp='/p/other') if s['id'] == 'a' else s for s in songs2]
    out3 = {e['id']: e for e in tl.merge_setlist(songs3, out2, 'LAST')}
    assert out3['a']['sceneComp'] == '/p/other' and out3['a']['assignedAt'] == 'LAST'
    # StruKture changed its own mind after TouchDesigner's (it sends another COMP than before): that wins
    held4 = dict(out3, b=dict(out3['b'], sceneComp='/p/td_low', assignedBy='td', assignedAt='X'))
    songs4 = [dict(s, sceneComp='/p/new_low') if s['id'] == 'b' else s for s in songs3]
    out4 = {e['id']: e for e in tl.merge_setlist(songs4, held4, 'T4')}
    assert out4['b']['sceneComp'] == '/p/new_low' and out4['b']['assignedBy'] == 'strukture'
    # a song StruKture clears (null) is cleared, stamped
    songs5 = [dict(s, sceneComp='') if s['id'] == 'b' else s for s in songs4]
    out5 = {e['id']: e for e in tl.merge_setlist(songs5, out4, 'T5')}
    assert out5['b']['sceneComp'] == '' and out5['b']['assignedAt'] == 'T5'
    assert tl.setlist_status([out5['b']])[0]['sceneComp'] is None


def test_setlist_away_keeps_td_assignments_of_another_project():
    """Project A's song given a COMP here, then project B opened (its set list lacks that song): the assignment is
    kept aside, and stands again when A's set list comes back."""
    a = tl.validate_setlist({'protocol': tl.PROTOCOL, 'songs': [_song('a', 'Glass Harbor', 0),
                                                                _song('n', 'Night Signal', 1)]})
    held = {e['id']: e for e in tl.merge_setlist(a, {}, 'T0')}
    held['a'] = dict(held['a'], sceneComp='/p/glass', assignedBy='td', assignedAt='T1')
    b = tl.validate_setlist({'protocol': tl.PROTOCOL, 'songs': [_song('m', 'Paper Moons', 0)]})
    away = tl.setlist_away(b, held)
    assert list(away) == ['a']  # n was never given one here: nothing to keep
    kept = {e['id']: e for e in tl.merge_setlist(b, held, 'T2')}
    assert list(kept) == ['m']
    back = dict(away)
    back.update(kept)
    again = {e['id']: e for e in tl.merge_setlist(a, back, 'T3')}
    assert again['a']['sceneComp'] == '/p/glass' and again['a']['assignedBy'] == 'td' and again['a']['assignedAt'] == 'T1'
    assert tl.setlist_away(a, back) == {}  # back in the set list: nothing aside
    many = {str(i): {'id': str(i), 'assignedBy': 'td', 'assignedAt': 'T%03d' % i} for i in range(5)}
    assert list(tl.setlist_away([], many, limit=2)) == ['4', '3']  # the newest


def test_outside_paths():
    paths = ['/project1/scenes/a/noise1', '/project1/scenes/a', '/project1/other/level1', '/project1/scenes/ab/x',
             '/project1/other/level1', '']
    assert tl.outside_paths('/project1/scenes/a', paths) == ['/project1/other/level1', '/project1/scenes/ab/x']
    assert tl.outside_paths('', paths) == []
    assert tl.outside_paths('/project1/scenes', paths) == ['/project1/other/level1']


def test_name_tokens():
    assert tl.name_tokens('6B - M V L L 26 v1.3') == ['6b', 'mvll', '26']
    assert tl.name_tokens('15 GLASS HARBOR bpm77 FULL SONG') == ['glass', 'harbor', 'full', 'song']
    assert tl.name_tokens('NSIG4 26 v4.1') == ['nsig4', '26']
    assert tl.name_tokens('glass_harbor.tox') == ['glass', 'harbor']
    assert tl.name_tokens('Paper-Moons_v2.tox') == ['paper', 'moons']
    assert tl.name_tokens('120 BPM Low Tide') == ['low', 'tide']
    assert tl.name_tokens('22') == ['22']
    assert tl.name_tokens('') == []


def test_match_names_pairs_files_with_songs():
    songs = [('s1', '6B - M V L L 26 v1.3'), ('s2', '15 GLASS HARBOR bpm77 FULL SONG'), ('s3', 'NSIG4 26 v4.1'),
             ('s4', 'Paper Moons'), ('s5', 'Low Tide'), ('s6', 'Mara Vell Intro')]
    files = ['6B.tox', 'glass_harbor.tox', 'nsig4.tox', 'paper-moons_v2.tox', 'lowtide.tox', 'test_card.tox']
    m = tl.match_names(files, songs)
    got = {f: sid for f, sid, _ in m['pairs']}
    assert got == {'6B.tox': 's1', 'glass_harbor.tox': 's2', 'nsig4.tox': 's3', 'paper-moons_v2.tox': 's4',
                   'lowtide.tox': 's5'}
    assert m['unmatched'] == ['test_card.tox'] and m['left'] == ['s6']
    assert all(s >= tl.MATCH_AT for _, _, s in m['pairs'])
    # each song once: the better file wins it
    m = tl.match_names(['glass_harbor_old.tox', 'glass_harbor.tox'], songs)
    assert m['pairs'] == [('glass_harbor.tox', 's2', m['pairs'][0][2])] and m['unmatched'] == ['glass_harbor_old.tox']
    assert tl.match_names([], songs) == {'pairs': [], 'unmatched': [], 'left': [s for s, _ in songs]}
