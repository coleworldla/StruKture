"""kit/strukture_timeline/scene_templates.py: the 2D and 3D scene templates' plain-Python side. describe() (GENERATE
SCENE's popup text), the name and kind checks build() makes before it touches TouchDesigner, and the resolution
rule each scene runs (its resolution_rule DAT's text, run here on stand-in operators): follow the Strukture
Timeline's Resw x Resh, else the scene's own Resolution and Aspect."""
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'kit', 'strukture_timeline'))
import scene_templates as st  # noqa: E402
import tl_core  # noqa: E402


class Par:
    def __init__(self, v):
        self.v = v

    def eval(self):
        return self.v


class Pars:
    def __init__(self, **values):
        for k, v in values.items():
            setattr(self, k, Par(v))


class Comp:
    def __init__(self, **values):
        self.par = Pars(**values)


class Ops:
    """`op` inside TouchDesigner: op.Strukture is the Global OP Shortcut, an AttributeError when there is none."""

    def __init__(self, strukture=None):
        if strukture is not None:
            self.Strukture = strukture


def scene(follow=True, timeline=None, w=1280, h=720, aspect=0.0):
    return Comp(Followproject=follow, Timeline=timeline, Resolution1=w, Resolution2=h, Aspect=aspect)


def timeline(w=1920, h=1080, aspect=None):
    return Comp(Resw=w, Resh=h, Aspect=aspect if aspect is not None else round(w / float(h), 6), Fit='fit')


@pytest.fixture
def no_shortcut():
    st._RES['op'] = Ops()
    yield
    st._RES.pop('op', None)


def test_kinds_and_describe():
    assert st.KINDS == ('2d', '3d')
    for kind in st.KINDS:
        d = st.describe(kind)
        assert d['kind'] == kind and d['label'] == kind.upper() and len(d['blurb']) > 40
        assert [c[0] for c in d['controls']] == ['Fx1', 'Fx2', 'Fx3', 'Fx4', 'Fx5']
        for name, label, lo, hi in d['controls']:
            assert label.startswith('FX %s \u00b7 ' % name[2:]) and (lo, hi) == (0.0, 1.0)
    assert [c[1] for c in st.describe('2d')['controls']] == [
        'FX 1 \u00b7 Intensity', 'FX 2 \u00b7 Hue', 'FX 3 \u00b7 Speed', 'FX 4 \u00b7 Size', 'FX 5 \u00b7 Strobe']
    assert [c[1].split(' \u00b7 ')[1] for c in st.describe('3d')['controls']] == [
        'Rotation speed', 'Scale', 'Hue', 'Spread', 'Camera orbit']


def test_fx_labels():
    assert st.fx_label(1, 'Intensity') == 'FX 1 \u00b7 Intensity'
    assert st.fx_label(6) == 'FX 6' and st.fx_label(10) == 'FX 10'


@pytest.mark.parametrize('kind', ['', '2D', 'custom', None, '4d'])
def test_bad_kind(kind):
    with pytest.raises(ValueError):
        st.describe(kind)
    with pytest.raises(ValueError):
        st.build(kind, None, 'scene1')  # refused before TouchDesigner is needed


@pytest.mark.parametrize('name, ok', [('scene1', True), ('Night_Signal', True), ('_a', True), ('0a', True),
                                      ('0', False), ('123', False), ('', False), ('a-b', False), ('a b', False),
                                      ('a.b', False), ('caf\u00e9', False), (None, False), (5, False)])
def test_valid_name(name, ok):
    assert st.valid_name(name) is ok


def test_build_refuses_a_bad_name_before_touching_touchdesigner():
    with pytest.raises(ValueError):
        st.build('2d', None, 'a-b')


@pytest.mark.parametrize('v, want', [(1.5, 1.5), ('1.25', 1.25), (0, None), (0.0, None), (-1, None), ('auto', None),
                                     (None, None)])
def test_ratio(v, want):
    assert st.ratio(v) == want


@pytest.mark.parametrize('v, want', [(1919.6, 1920), ('720', 720), (3, 16), (99999, 16384), ('wide', 77), (None, 77)])
def test_whole(v, want):
    assert st.whole(v, 77) == want


def test_frame_no_aspect_is_the_resolution():
    assert st.frame(1920, 1080) == (1920, 1080)
    assert st.frame(1920, 1080, None) == (1920, 1080)
    assert st.frame(1920, 1080, 16 / 9.0) == (1920, 1080)


@pytest.mark.parametrize('w, h, aspect', [(1920, 1080, 4 / 3.0), (1920, 1080, 21 / 9.0), (1920, 1080, 1.0),
                                          (1080, 1920, 16 / 9.0), (1000, 800, 9 / 16.0), (3840, 2160, 2.39)])
def test_frame_matches_the_component(w, h, aspect):
    """The scene's frame of an aspect inside its resolution is the component's own (tl_core.fit_size)."""
    assert st.frame(w, h, aspect) == tl_core.fit_size(aspect, w, h)


def test_frame_clamps_and_defaults():
    assert st.frame(5, 5) == (16, 16)
    assert st.frame(20000, 100) == (16384, 100)
    assert st.frame('x', None) == (1920, 1080)
    assert st.frame(1920, 1080, 1000.0) == (1920, 16)  # a very wide aspect never makes a frame under 16


def test_follows_the_timeline_given(no_shortcut):
    t = timeline(1440, 1080)
    s = scene(timeline=t)
    assert st._RES['timeline'](s) is t
    assert st._RES['size'](s) == (1440, 1080, round(1440 / 1080.0, 6), 1)


def test_follows_op_strukture_when_no_timeline_is_given():
    st._RES['op'] = Ops(timeline(1080, 1920))
    try:
        assert st._RES['size'](scene()) == (1080, 1920, round(1080 / 1920.0, 6), 1)
    finally:
        st._RES.pop('op')


def test_the_timeline_given_wins_over_op_strukture():
    st._RES['op'] = Ops(timeline(1080, 1920))
    try:
        assert st._RES['size'](scene(timeline=timeline(2560, 1440)))[:2] == (2560, 1440)
    finally:
        st._RES.pop('op')


def test_falls_back_to_its_own_size_without_a_timeline(no_shortcut):
    assert st._RES['timeline'](scene()) is None
    assert st._RES['size'](scene(w=1280, h=720)) == (1280, 720, round(1280 / 720.0, 6), 0)
    assert st._RES['size'](scene(w=1920, h=1080, aspect=1.0)) == (1080, 1080, 1.0, 0)


def test_follow_project_off_uses_its_own_size(no_shortcut):
    s = scene(follow=False, timeline=timeline(3840, 2160), w=1024, h=1024)
    assert st._RES['timeline'](s) is None
    assert st._RES['size'](s) == (1024, 1024, 1.0, 0)


def test_a_comp_without_the_output_parameters_is_not_followed(no_shortcut):
    s = scene(timeline=Comp(Speed=1.0), w=800, h=600)
    assert st._RES['timeline'](s) is None
    assert st._RES['size'](s)[:2] == (800, 600)


def test_the_timeline_frame_is_taken_as_it_is(no_shortcut):
    """Resw x Resh is the component's frame with its Aspect already applied: not cut again."""
    t = timeline(1000, 429, aspect=round(21 / 9.0, 6))
    assert st._RES['size'](scene(timeline=t))[:2] == (1000, 429)
    assert st._RES['size'](scene(timeline=timeline(5, 99999)))[:2] == (16, 16384)


def test_the_rule_is_the_text_the_scene_runs():
    """build() writes RES_RULE into the scene's resolution_rule DAT; the module's functions come from that text."""
    assert 'def size(scene)' in st.RES_RULE and 'def timeline(scene)' in st.RES_RULE
    assert st.frame is st._RES['frame'] and st.ratio is st._RES['ratio']


def test_ssao_settings_cover_every_quality():
    assert [q for q, _ in st.SSAO] == [q for q, _ in st.AO_QUALITY] == ['low', 'high', 'ultra']
    assert "'ssao_' + scene.par.Aoquality.eval()" in st.AO_SETTINGS


def test_no_third_party_camera_is_embedded():
    """The camera comes from the TouchDesigner install at build time: a path inside it, never a file of the kit."""
    assert st.CAMERA_TOX.startswith('Samples/Palette/')
    kit = os.path.join(HERE, '..', 'kit', 'strukture_timeline')
    assert not [f for f in os.listdir(kit) if 'camera' in f.lower()]
