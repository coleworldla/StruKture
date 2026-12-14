"""kit/strukture_timeline/tl_core.py, the GPU part: each cooking scene's role (resolve), the scene COMPs' roles, and
the Unloader that releases the memory of scene COMPs off screen (delay, cancel on return, Progressive budget,
Immediate, what is never released)."""
import os
import sys
from types import SimpleNamespace

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'kit', 'strukture_timeline'))
import tl_core as tl  # noqa: E402


def S(id, start, length=None, order=0):
    return tl.SceneSpan(id, start, length, order, '')


class Clock:
    """Milliseconds that move only when an operator is released (each costs `cost` ms) or a gather runs."""

    def __init__(self, cost=0.3, gather=0.0):
        self.t, self.cost, self.gather_cost, self.reads = 0.0, cost, gather, 0

    def __call__(self):
        self.reads += 1
        return self.t


class Rig:
    """A stand-in for the extension: scene COMPs holding operators; gather lists them, unload releases one."""

    def __init__(self, comps, clock):
        self.ops = {p: ['%s/op%d' % (p, i) for i in range(n)] for p, n in comps.items()}
        self.released, self.gathered, self.clock = [], [], clock

    def gather(self, path, families):
        self.gathered.append((path, families))
        self.clock.t += self.clock.gather_cost
        return list(self.ops[path])

    def unload(self, o):
        self.released.append(o)
        self.clock.t += self.clock.cost


def run(u, rig, frame):
    return u.tick(frame, rig.gather, rig.unload, rig.clock)


# ---- roles ----

def test_resolve_gives_each_cooking_scene_its_role():
    scenes = [S('A', 100, 50, 1), S('B', 150, 50, 2), S('C', 300, 50, 3)]
    r = tl.resolve(scenes, 149.0, 2.0, 1.0)
    assert r.roles == {'A': 'live', 'B': 'preroll'} and r.cooking == {'A', 'B'}
    r = tl.resolve(scenes, 150.5, 2.0, 1.0)
    assert r.roles == {'B': 'live', 'A': 'tail'}
    r = tl.resolve(scenes, 160.0, 2.0, 1.0)
    assert r.roles == {'B': 'live'}
    r = tl.resolve(scenes, 298.5, 2.0, 1.0)
    assert r.roles == {'C': 'preroll'} and r.driving is None
    assert tl.resolve(scenes, None, 2.0, 1.0).roles == {}
    assert set(tl.resolve(scenes, 149.0, 2.0, 1.0).roles) == set(tl.resolve(scenes, 149.0, 2.0, 1.0).cooking)


def test_comp_roles_strongest_wins():
    paths = {'A': '/p/rig', 'B': '/p/rig', 'C': '/p/other'}
    assert tl.comp_roles({'A': 'tail', 'B': 'live'}, paths) == {'/p/rig': 'live'}
    assert tl.comp_roles({'A': 'preroll', 'B': 'tail', 'C': 'tail'}, paths) == {'/p/rig': 'preroll', '/p/other': 'tail'}
    assert tl.comp_roles({'X': 'live'}, paths) == {}  # a scene without a COMP


def test_comp_holds():
    assert tl.comp_holds('/project1/test_scenes', '/project1/test_scenes/scene_a')
    assert tl.comp_holds('/project1/test_scenes/', '/project1/test_scenes/scene_a/deep/x')
    assert not tl.comp_holds('/project1/test_scenes', '/project1/test_scenes')  # itself
    assert not tl.comp_holds('/project1/test', '/project1/test_scenes/scene_a')  # a name that starts the same
    assert not tl.comp_holds('', '/project1/x') and not tl.comp_holds('/project1/x', None)


def test_a_comp_holding_the_live_scene_keeps_cooking():
    """The tester's set list: song 2's scene COMP is the parent of songs 1's and 3's. Whichever is needed, nothing
    that holds it or is inside it is switched off (cooking is transitive) or unloaded."""
    comps = {'/project1/test_scenes', '/project1/test_scenes/scene_a', '/project1/test_scenes/scene_c',
             '/project1/scene_b'}
    live_a = tl.with_relatives({'/project1/test_scenes/scene_a': 'live'}, comps)
    assert live_a == {'/project1/test_scenes/scene_a': 'live', '/project1/test_scenes': 'live'}
    live_parent = tl.with_relatives({'/project1/test_scenes': 'live', '/project1/scene_b': 'preroll'}, comps)
    assert live_parent == {'/project1/test_scenes': 'live', '/project1/test_scenes/scene_a': 'live',
                           '/project1/test_scenes/scene_c': 'live', '/project1/scene_b': 'preroll'}
    mixed = tl.with_relatives({'/project1/test_scenes/scene_a': 'tail', '/project1/test_scenes/scene_c': 'live'},
                              comps)
    assert mixed['/project1/test_scenes'] == 'live' and '/project1/scene_b' not in mixed
    assert tl.with_relatives({}, comps) == {}
    # through the unloader: the parent is never released while a scene inside it plays
    u = tl.Unloader(delay=0)
    rig = Rig({p: 2 for p in comps}, Clock())
    u.set_comps(0, comps, live_a)
    run(u, rig, 0)
    assert u.state['/project1/test_scenes'] == 'live' and u.state['/project1/test_scenes/scene_c'] == 'unloaded'
    assert not any(x.startswith('/project1/test_scenes/op') or x.startswith('/project1/test_scenes/scene_a/')
                   for x in rig.released)
    # song 2 goes live while the parent is being released: its unload stops
    u2 = tl.Unloader(delay=0, budget_ms=0.5)
    rig2 = Rig({p: 6 for p in comps}, Clock(cost=0.3))
    u2.set_comps(0, comps, tl.with_relatives({'/project1/scene_b': 'live'}, comps))
    run(u2, rig2, 0)
    u2.set_comps(1, comps, tl.with_relatives({'/project1/test_scenes/scene_a': 'live'}, comps))
    assert u2.state['/project1/test_scenes'] == 'live' and u2.state['/project1/test_scenes/scene_a'] == 'live'
    assert u2.pending('/project1/test_scenes', 1) is None


def test_off_screen_comps_cook_until_their_unload_is_done():
    """TouchDesigner releases a COMP's TOPs and POPs when its cooking goes off, so a scene COMP whose unload delay or
    release runs keeps cooking, and so does what holds it or sits inside it; the rest goes off."""
    comps = {'/p/test_scenes', '/p/test_scenes/scene_a', '/p/test_scenes/scene_c', '/p/scene_b', '/p/scene_d'}
    on = tl.with_relatives({'/p/scene_b': 'live'}, comps)
    assert tl.cooking_comps(on, [], comps) == {'/p/scene_b'}
    assert tl.cooking_comps(on, ['/p/scene_d'], comps) == {'/p/scene_b', '/p/scene_d'}
    assert tl.cooking_comps(on, ['/p/test_scenes/scene_a'], comps) == {
        '/p/scene_b', '/p/test_scenes/scene_a', '/p/test_scenes'}  # its parent cooks, or it would go off with it
    assert tl.cooking_comps(on, ['/p/scene_b'], comps) == {'/p/scene_b'}
    # through the unloader: cooking while 'unloading', off once 'unloaded'
    u = tl.Unloader(delay=2, method='immediate')
    rig = Rig({p: 2 for p in comps}, Clock())
    u.set_comps(0, comps, {'/p/scene_b': 'live'})
    holding = [p for p, s in u.state.items() if s == 'unloading']
    assert tl.cooking_comps({'/p/scene_b': 'live'}, holding, comps) == comps
    for f in range(6):
        run(u, rig, f)
    holding = [p for p, s in u.state.items() if s == 'unloading']
    assert holding == [] and tl.cooking_comps({'/p/scene_b': 'live'}, holding, comps) == {'/p/scene_b'}


def test_scene_overlaps():
    songs = [('s1', '/project1/test_scenes/scene_a'), ('s2', '/project1/test_scenes'),
             ('s3', '/project1/test_scenes/scene_c'), ('s4', '/project1/scene_b'), ('s5', '/project1/scene_b')]
    assert tl.scene_overlaps(songs) == [{'song': 's2', 'comp': '/project1/test_scenes', 'contains': ['s1', 's3']}]
    assert tl.scene_overlaps(songs[:1] + songs[2:]) == []  # two songs on one COMP share it: no overlap
    assert tl.overlaps_of('/project1/test_scenes', songs, 's2') == (['s1', 's3'], [])
    assert tl.overlaps_of('/project1/test_scenes/scene_a', songs, 's1') == ([], ['s2'])
    assert tl.overlaps_of('/project1/test_scenes/new_song', songs) == ([], ['s2'])  # a new COMP made in there
    assert tl.overlaps_of('/project1/elsewhere', songs) == ([], [])


def test_families_and_targets():
    assert tl.unload_families('progressive') == ('TOP', 'POP')
    assert tl.unload_families('immediate') == ('TOP',)
    ops = [SimpleNamespace(name=n, family=f, lock=lk) for n, f, lk in (
        ('noise', 'TOP', False), ('held', 'TOP', True), ('points', 'POP', False), ('wave', 'CHOP', False),
        ('pts_locked', 'POP', True))]
    names = lambda fam: [o.name for o in tl.unload_targets(ops, fam)]  # noqa: E731
    assert names(('TOP', 'POP')) == ['noise', 'points']  # locked operators keep their data
    assert names(('TOP',)) == ['noise']


# ---- the unloader ----

def test_off_screen_waits_its_delay_then_progressive_within_budget():
    clock = Clock(cost=0.3)
    rig = Rig({'/a': 2, '/b': 10}, clock)
    u = tl.Unloader(delay=30, method='progressive', budget_ms=1.0)
    assert u.set_comps(0, {'/a', '/b'}, {'/a': 'live'}) == []
    assert u.state == {'/a': 'live', '/b': 'unloading'} and u.pending('/b', 0) == 30
    for f in range(1, 30):
        assert run(u, rig, f) == 0
    assert rig.gathered == [] and u.state['/b'] == 'unloading'
    assert run(u, rig, 30) == 4  # 0.3 ms each: the fourth passes 1.0 ms, the frame stops there
    assert rig.gathered == [('/b', ('TOP', 'POP'))] and u.state['/b'] == 'unloading' and u.pending('/b', 30) == 0
    assert run(u, rig, 31) == 4 and run(u, rig, 32) == 2
    assert u.state['/b'] == 'unloaded' and not u.busy
    assert rig.released == ['/b/op%d' % i for i in range(10)]  # in the order gathered
    info = u.last
    assert info['comp'] == '/b' and info['started'] == 30 and info['done'] == 32 and info['frames'] == 3
    assert info['items'] == 10 and abs(info['ms'] - 3.0) < 1e-9 and abs(info['worst'] - 1.2) < 1e-9
    assert u.state['/a'] == 'live' and not any(r.startswith('/a/') for r in rig.released)


def test_one_operator_a_frame_at_least():
    clock = Clock(cost=5.0)
    rig = Rig({'/a': 0, '/b': 3}, clock)
    u = tl.Unloader(delay=0, budget_ms=1.0)
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    assert [run(u, rig, f) for f in (0, 1, 2, 3)] == [1, 1, 1, 0]
    assert u.state['/b'] == 'unloaded'


def test_immediate_releases_every_top_in_one_frame():
    clock = Clock(cost=0.3)
    rig = Rig({'/a': 1, '/b': 12}, clock)
    u = tl.Unloader(delay=5, method='immediate', budget_ms=1.0)
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    assert run(u, rig, 4) == 0
    assert run(u, rig, 5) == 12 and u.state['/b'] == 'unloaded'
    assert rig.gathered == [('/b', ('TOP',))]
    assert u.last['frames'] == 1 and abs(u.last['worst'] - 3.6) < 1e-9


def test_coming_back_cancels_a_waiting_unload():
    clock = Clock()
    rig = Rig({'/a': 4, '/b': 4}, clock)
    u = tl.Unloader(delay=30)
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live', '/b': 'preroll'})
    u.set_comps(10, {'/a', '/b'}, {'/b': 'live'})  # a goes off screen at frame 10
    assert u.state['/a'] == 'unloading' and u.pending('/a', 10) == 30
    for f in range(11, 25):
        run(u, rig, f)
    u.set_comps(25, {'/a', '/b'}, {'/a': 'live', '/b': 'tail'})  # a jump back before its unload
    assert u.state['/a'] == 'live' and u.pending('/a', 25) is None and not u.busy
    for f in range(25, 100):
        run(u, rig, f)
    assert rig.released == [] and rig.gathered == []


def test_coming_back_mid_unload_leaves_the_rest():
    clock = Clock(cost=0.3)
    rig = Rig({'/a': 1, '/b': 10}, clock)
    u = tl.Unloader(delay=0, budget_ms=1.0)
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    assert run(u, rig, 0) == 4
    u.set_comps(1, {'/a', '/b'}, {'/b': 'live'})  # a preview of b, say
    assert u.state['/b'] == 'live' and u.state['/a'] == 'unloading'
    run(u, rig, 1)
    assert [r for r in rig.released if r.startswith('/b/')] == ['/b/op%d' % i for i in range(4)]
    assert u.info['/b']['done'] is None  # cut short: never finished
    assert u.state['/b'] == 'live'


def test_preroll_from_off_screen_asks_for_a_cook_back():
    u = tl.Unloader(delay=0)
    rig = Rig({'/a': 2, '/b': 2}, Clock())
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    run(u, rig, 0)
    assert u.state['/b'] == 'unloaded'
    assert u.set_comps(5, {'/a', '/b'}, {'/a': 'live', '/b': 'preroll'}) == ['/b']
    assert u.set_comps(6, {'/a', '/b'}, {'/a': 'tail', '/b': 'live'}) == []  # live from its pre-roll: nothing more
    assert u.set_comps(7, {'/a', '/b'}, {'/a': 'preroll', '/b': 'live'}) == []  # a was cooking (tail)


def test_never_releases_live_preroll_or_preview_through_a_show():
    """A show run: the live scene, the next in its pre-roll and the previous in its tail always cook and are never
    released; the rest go 'unloading' then 'unloaded'."""
    scenes = [S('A', 100, 50, 1), S('B', 150, 50, 2), S('C', 300, 50, 3)]
    paths = {'A': '/p/a', 'B': '/p/b', 'C': '/p/c'}
    plan = tl.Plan(scenes)
    clock = Clock(cost=0.2)
    rig = Rig({'/p/a': 6, '/p/b': 6, '/p/c': 6}, clock)
    u = tl.Unloader(delay=30, budget_ms=1.0)
    frame, rate, b_on, backs = 0, 60, None, []
    for k in range(int(55 * rate)):
        t = 140.0 + k / rate
        r = tl.resolve(plan, t, 2.0, 1.0)
        roles = tl.comp_roles(r.roles, paths)
        backs += u.set_comps(frame, set(paths.values()), roles)
        if b_on is None and '/p/b' in roles:
            b_on = len(rig.released)
        run(u, rig, frame)
        for path, role in roles.items():
            assert u.state[path] == role, (t, path, u.state)
        frame += 1
    assert u.state == {'/p/a': 'unloaded', '/p/b': 'live', '/p/c': 'unloaded'}
    assert any(x.startswith('/p/b/') for x in rig.released[:b_on])  # off screen before its pre-roll: released
    assert not any(x.startswith('/p/b/') for x in rig.released[b_on:])  # from its pre-roll on: never
    assert backs == ['/p/b']  # cooked back at the start of its pre-roll
    # a preview of C: only C is live; B goes off screen and is released after its delay
    for f in range(frame, frame + 40):
        u.set_comps(f, set(paths.values()), tl.comp_roles({'C': 'live'}, paths))
        run(u, rig, f)
    assert u.state == {'/p/a': 'unloaded', '/p/b': 'unloaded', '/p/c': 'live'}


def test_unload_off_keeps_memory_and_on_schedules_it():
    clock = Clock()
    rig = Rig({'/a': 1, '/b': 3, '/c': 3}, clock)
    u = tl.Unloader(delay=10, active=False)
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    assert u.state['/b'] == 'loaded' and not u.busy
    u.set_active(4, True)
    assert u.state['/b'] == 'unloading' and u.pending('/b', 4) == 10
    u.set_active(5, False)
    assert u.state['/b'] == 'loaded' and not u.busy
    u.set_active(6, True)
    run(u, rig, 16)
    assert u.state['/b'] == 'unloaded'
    u.set_active(17, False)  # already released: stays so
    assert u.state['/b'] == 'unloaded'


def test_unload_off_mid_unload_cancels_it():
    clock = Clock(cost=0.4)
    rig = Rig({'/a': 1, '/b': 10}, clock)
    u = tl.Unloader(delay=0, budget_ms=1.0)
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    run(u, rig, 0)
    u.set_active(1, False)
    assert u.state['/b'] == 'loaded' and not u.busy
    assert run(u, rig, 1) == 0 and len(rig.released) == 3


def test_comps_that_go_away_are_forgotten_and_new_ones_start_off_screen():
    u = tl.Unloader(delay=3)
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    u.set_comps(1, {'/a', '/c'}, {'/a': 'live'})
    assert set(u.state) == {'/a', '/c'} and u.pending('/b', 1) is None and u.pending('/c', 1) == 3


def test_due_in_the_order_their_delays_ran_out():
    clock = Clock(cost=0.1)
    rig = Rig({'/a': 1, '/b': 2, '/c': 2}, clock)
    u = tl.Unloader(delay=10, budget_ms=10.0)
    u.set_comps(0, {'/a', '/b', '/c'}, {'/a': 'live', '/b': 'live'})
    u.set_comps(3, {'/a', '/b', '/c'}, {'/a': 'live'})  # b off at frame 3, c since frame 0
    run(u, rig, 13)
    assert [g[0] for g in rig.gathered] == ['/c', '/b']
    assert rig.released == ['/c/op0', '/c/op1', '/b/op0', '/b/op1']


def test_nothing_waiting_costs_no_clock_read():
    clock = Clock()
    u = tl.Unloader()
    u.set_comps(0, {'/a'}, {'/a': 'live'})
    assert run(u, Rig({'/a': 2}, clock), 1) == 0 and clock.reads == 0 and not u.busy


def test_empty_comp_is_unloaded_at_once():
    u = tl.Unloader(delay=0)
    rig = Rig({'/a': 0, '/b': 0}, Clock())
    u.set_comps(0, {'/a', '/b'}, {'/a': 'live'})
    assert run(u, rig, 0) == 0 and u.state['/b'] == 'unloaded' and u.last['items'] == 0


def test_gpu_status_shape():
    s = tl.gpu_status(True, True, 'progressive', 1.0, 2.0, 30, ['/p/a', '/p/b', '/p/c'],
                      {'/p/a': 'live', '/p/b': 'unloaded'}, {'/p/a': 412.5, '/p/b': 0.0}, None)
    assert s == {'controlCook': True, 'unload': True, 'method': 'progressive', 'budgetMs': 1.0, 'prerollSec': 2.0,
                 'delayFrames': 30, 'card': None,
                 'scenes': [{'comp': '/p/a', 'state': 'live', 'mem_mb': 412.5},
                            {'comp': '/p/b', 'state': 'unloaded', 'mem_mb': 0.0},
                            {'comp': '/p/c', 'state': 'loaded', 'mem_mb': None}]}
    assert set(tl.UNLOAD_STATES) == {'live', 'preroll', 'tail', 'unloading', 'unloaded', 'loaded'}
