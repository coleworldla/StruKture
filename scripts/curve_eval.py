# filepath: StruKture/scripts/curve_eval.py
# Map normalized input x in [0,1] to output y in [0,1] using preset easings or a cubic Bezier.
# Presets match scripts/easing_p.py order (see easings.net for visual reference).

import easing_p as ep

# Display names (easings.net style) — index matches PRESET_FUNCS
PRESET_NAMES = [
    'linear',
    'easeInQuad',
    'easeOutQuad',
    'easeInOutQuad',
    'easeInCubic',
    'easeOutCubic',
    'easeInOutCubic',
    'easeInQuart',
    'easeOutQuart',
    'easeInOutQuart',
    'easeInQuint',
    'easeOutQuint',
    'easeInOutQuint',
    'easeInSine',
    'easeOutSine',
    'easeInOutSine',
    'easeInCirc',
    'easeOutCirc',
    'easeInOutCirc',
    'easeInExpo',
    'easeOutExpo',
    'easeInOutExpo',
    'easeInElastic',
    'easeOutElastic',
    'easeInOutElastic',
    'easeInBack',
    'easeOutBack',
    'easeInOutBack',
    'easeInBounce',
    'easeOutBounce',
    'easeInOutBounce',
]

PRESET_FUNCS = [
    ep.LinearInterpolation,
    ep.QuadraticEaseIn,
    ep.QuadraticEaseOut,
    ep.QuadraticEaseInOut,
    ep.CubicEaseIn,
    ep.CubicEaseOut,
    ep.CubicEaseInOut,
    ep.QuarticEaseIn,
    ep.QuarticEaseOut,
    ep.QuarticEaseInOut,
    ep.QuinticEaseIn,
    ep.QuinticEaseOut,
    ep.QuinticEaseInOut,
    ep.SineEaseIn,
    ep.SineEaseOut,
    ep.SineEaseInOut,
    ep.CircularEaseIn,
    ep.CircularEaseOut,
    ep.CircularEaseInOut,
    ep.ExponentialEaseIn,
    ep.ExponentialEaseOut,
    ep.ExponentialEaseInOut,
    ep.ElasticEaseIn,
    ep.ElasticEaseOut,
    ep.ElasticEaseInOut,
    ep.BackEaseIn,
    ep.BackEaseOut,
    ep.BackEaseInOut,
    ep.BounceEaseIn,
    ep.BounceEaseOut,
    ep.BounceEaseInOut,
]

NUM_PRESETS = len(PRESET_FUNCS)


def _clamp01(v):
    return max(0.0, min(1.0, float(v)))


def _bezier_component_x(t, cx0, cx1):
    """Cubic Bezier x from P0=(0,0) to P3=(1,1), control x only."""
    omt = 1.0 - t
    return 3.0 * omt * omt * t * cx0 + 3.0 * omt * t * t * cx1 + t * t * t


def _bezier_component_y(t, cy0, cy1):
    omt = 1.0 - t
    return 3.0 * omt * omt * t * cy0 + 3.0 * omt * t * t * cy1 + t * t * t


def bezier_eval_y_at_x(x, c0x, c0y, c1x, c1y, iterations=56):
    """
    Given x in (0,1), find t with x(t) ~= x, return y(t).
    P0=(0,0), P1=(c0x,c0y), P2=(c1x,c1y), P3=(1,1).
    """
    x = _clamp01(x)
    c0x, c0y, c1x, c1y = map(_clamp01, (c0x, c0y, c1x, c1y))
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    lo, hi = 0.0, 1.0
    for _ in range(iterations):
        mid = (lo + hi) * 0.5
        if _bezier_component_x(mid, c0x, c1x) < x:
            lo = mid
        else:
            hi = mid
    t = (lo + hi) * 0.5
    return _clamp01(_bezier_component_y(t, c0y, c1y))


def eval_curve(x01, mode, preset_index, c0x, c0y, c1x, c1y):
    """
    mode: float — < 0.5 = preset, >= 0.5 = Bezier (matches the web-UI float channels).
    preset_index: float — clamped to [0, NUM_PRESETS-1].
    """
    x = _clamp01(x01)
    if float(mode) < 0.5:
        i = int(round(float(preset_index)))
        i = max(0, min(NUM_PRESETS - 1, i))
        try:
            y = PRESET_FUNCS[i](x)
        except (ValueError, ArithmeticError, OverflowError):
            y = x
        return _clamp01(y)
    return bezier_eval_y_at_x(x, c0x, c0y, c1x, c1y)


def preset_index_from_normalized(n01):
    """Map 0-1 CHOP channel to preset index (uniform buckets)."""
    if NUM_PRESETS <= 1:
        return 0
    return int(_clamp01(n01) * (NUM_PRESETS - 1) + 1e-9)


def preset_normalized_from_index(i):
    """Inverse for UI: index to 0-1 for even spacing on CHOP."""
    if NUM_PRESETS <= 1:
        return 0.0
    return float(max(0, min(NUM_PRESETS - 1, int(i)))) / float(NUM_PRESETS - 1)
