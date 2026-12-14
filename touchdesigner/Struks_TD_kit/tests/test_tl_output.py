"""kit/strukture_timeline/tl_core.py, the project's output: resolution presets and Custom, the aspect override, the
fit rectangles, thumbnail and preview sizes."""
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'kit', 'strukture_timeline'))
import tl_core as tl  # noqa: E402


def test_presets_and_custom():
    assert [tl.resolution_size(n, 0, 0) for n, _, _, _ in tl.RESOLUTIONS] == [
        (1280, 720), (1920, 1080), (2560, 1440), (3840, 2160), (1080, 1920)]
    assert tl.resolution_size('custom', 1024.4, 768) == (1024, 768)
    assert tl.resolution_size('custom', 4, 99999) == (16, 16384)  # clamped
    assert tl.resolution_size('custom', 'x', None) == (1920, 1080)
    assert tl.resolution_size('nonsense', 800, 600) == (800, 600)  # not a preset: as Custom


def test_output_from_resolution():
    assert tl.output_format('1920x1080', 0, 0, 'auto', 0, 0, 'fit') == {'w': 1920, 'h': 1080,
                                                                          'aspect': pytest.approx(16 / 9, abs=1e-6),
                                                                          'fit': 'fit'}
    f = tl.output_format('1080x1920', 0, 0, 'auto', 0, 0, 'fill')
    assert (f['w'], f['h'], f['fit']) == (1080, 1920, 'fill') and f['aspect'] == round(1080 / 1920, 6)
    f = tl.output_format('custom', 1000, 1000, 'auto', 0, 0, 'stretch')
    assert (f['w'], f['h'], f['aspect'], f['fit']) == (1000, 1000, 1.0, 'stretch')
    assert tl.output_format('1920x1080', 0, 0, 'auto', 0, 0, 'zoom')['fit'] == 'fit'  # an unknown fit: the default


def test_aspect_override_keeps_square_pixels_inside_the_resolution():
    f = tl.output_format('1920x1080', 0, 0, '4x3', 0, 0, 'fit')
    assert (f['w'], f['h'], f['aspect']) == (1440, 1080, round(4 / 3, 6))
    f = tl.output_format('1920x1080', 0, 0, '21x9', 0, 0, 'fit')
    assert (f['w'], f['h']) == (1920, 823) and f['aspect'] == round(21 / 9, 6)
    f = tl.output_format('1920x1080', 0, 0, '9x16', 0, 0, 'fit')
    assert (f['w'], f['h']) == (608, 1080)
    f = tl.output_format('3840x2160', 0, 0, '1x1', 0, 0, 'native')
    assert (f['w'], f['h'], f['aspect'], f['fit']) == (2160, 2160, 1.0, 'native')
    f = tl.output_format('1920x1080', 0, 0, 'custom', 2.39, 1, 'fit')
    assert (f['w'], f['h']) == (1920, 803) and f['aspect'] == 2.39
    f = tl.output_format('1920x1080', 0, 0, 'custom', 0, 1, 'fit')  # a custom aspect that is no ratio: the resolution's
    assert (f['w'], f['h']) == (1920, 1080)
    f = tl.output_format('1920x1080', 0, 0, '16x9', 0, 0, 'fit')
    assert (f['w'], f['h']) == (1920, 1080)


def test_fit_rectangles():
    # a 1920 x 1080 picture into a 1080 x 1920 output
    assert tl.fit_rect(1920, 1080, 1080, 1920, 'fit') == pytest.approx((0.0, 656.25, 1080.0, 607.5))
    assert tl.fit_rect(1920, 1080, 1080, 1920, 'fill') == pytest.approx((-1166.6667, 0.0, 3413.3333, 1920.0),
                                                                          abs=1e-3)
    assert tl.fit_rect(1920, 1080, 1080, 1920, 'stretch') == (0.0, 0.0, 1080.0, 1920.0)
    assert tl.fit_rect(1920, 1080, 1080, 1920, 'native') == (-420.0, 420.0, 1920.0, 1080.0)
    # the same size: every fit is the whole output
    for f in ('fit', 'fill', 'stretch', 'native'):
        assert tl.fit_rect(1920, 1080, 1920, 1080, f) == (0.0, 0.0, 1920.0, 1080.0)
    # a 4:3 picture into 16:9: pillarboxed, or cropped top and bottom
    assert tl.fit_rect(1440, 1080, 1920, 1080, 'fit') == (240.0, 0.0, 1440.0, 1080.0)
    assert tl.fit_rect(1440, 1080, 1920, 1080, 'fill') == (0.0, -180.0, 1920.0, 1440.0)
    assert tl.FIT_TOP == {'fit': 'fitbest', 'fill': 'fitoutside', 'stretch': 'fill', 'native': 'nativeres'}


def test_thumbnail_and_preview_sizes():
    assert tl.thumb_size(16 / 9) == (320, 180)
    assert tl.thumb_size(9 / 16) == (180, 320)
    assert tl.thumb_size(4 / 3) == (320, 240)
    assert tl.thumb_size(1.0) == (320, 320)
    assert tl.fit_size(16 / 9, *tl.PREVIEW_BOX) == (1280, 720)
    assert tl.fit_size(9 / 16, *tl.PREVIEW_BOX) == (405, 720)
    assert tl.fit_size(21 / 9, *tl.PREVIEW_BOX) == (1280, 549)


def test_output_label():
    assert tl.output_label(tl.output_format('1920x1080', 0, 0, 'auto', 0, 0, 'fit')) == '1920 × 1080 · 16:9 · FIT'
    assert tl.output_label(tl.output_format('1080x1920', 0, 0, 'auto', 0, 0, 'fill')) == '1080 × 1920 · 9:16 · FILL'
    assert tl.output_label(tl.output_format('custom', 1000, 800, 'auto', 0, 0, 'native')) == \
        '1000 × 800 · 1.25:1 · NATIVE'
