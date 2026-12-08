# filepath: StruKture/scripts/easing_p.py
# Python port of AHEasing (easing.c) for TouchDesigner.
#
# Original C code:
#   https://raw.githubusercontent.com/warrenm/AHEasing/master/AHEasing/easing.c
#   Copyright (c) 2011, Auerhaus Development, LLC
#   License: http://sam.zoy.org/wtfpl/COPYING (WTFPL)
#
# Python gist by zeffii (2016):
#   https://gist.github.com/zeffii/c1e14dd6620ad855d81ec2e89a859719
#
# This file is a cleaned copy for StruKture (same math as the gist).

from math import sqrt, pow, sin, cos
from math import pi as M_PI

M_PI_2 = M_PI * 2


def LinearInterpolation(p):
    return p


def QuadraticEaseIn(p):
    return p * p


def QuadraticEaseOut(p):
    return -(p * (p - 2))


def QuadraticEaseInOut(p):
    if p < 0.5:
        return 2 * p * p
    return (-2 * p * p) + (4 * p) - 1


def CubicEaseIn(p):
    return p * p * p


def CubicEaseOut(p):
    f = (p - 1)
    return f * f * f + 1


def CubicEaseInOut(p):
    if p < 0.5:
        return 4 * p * p * p
    f = ((2 * p) - 2)
    return 0.5 * f * f * f + 1


def QuarticEaseIn(p):
    return p * p * p * p


def QuarticEaseOut(p):
    f = (p - 1)
    return f * f * f * (1 - p) + 1


def QuarticEaseInOut(p):
    if p < 0.5:
        return 8 * p * p * p * p
    f = (p - 1)
    return -8 * f * f * f * f + 1


def QuinticEaseIn(p):
    return p * p * p * p * p


def QuinticEaseOut(p):
    f = (p - 1)
    return f * f * f * f * f + 1


def QuinticEaseInOut(p):
    if p < 0.5:
        return 16 * p * p * p * p * p
    f = ((2 * p) - 2)
    return 0.5 * f * f * f * f * f + 1


def SineEaseIn(p):
    return sin((p - 1) * M_PI_2) + 1


def SineEaseOut(p):
    return sin(p * M_PI_2)


def SineEaseInOut(p):
    return 0.5 * (1 - cos(p * M_PI))


def CircularEaseIn(p):
    return 1 - sqrt(1 - (p * p))


def CircularEaseOut(p):
    return sqrt((2 - p) * p)


def CircularEaseInOut(p):
    if p < 0.5:
        return 0.5 * (1 - sqrt(1 - 4 * (p * p)))
    return 0.5 * (sqrt(-((2 * p) - 3) * ((2 * p) - 1)) + 1)


def ExponentialEaseIn(p):
    return p if (p == 0.0) else pow(2, 10 * (p - 1))


def ExponentialEaseOut(p):
    return p if (p == 1.0) else 1 - pow(2, -10 * p)


def ExponentialEaseInOut(p):
    if p == 0.0 or p == 1.0:
        return p
    if p < 0.5:
        return 0.5 * pow(2, (20 * p) - 10)
    return -0.5 * pow(2, (-20 * p) + 10) + 1


def ElasticEaseIn(p):
    return sin(13 * M_PI_2 * p) * pow(2, 10 * (p - 1))


def ElasticEaseOut(p):
    return sin(-13 * M_PI_2 * (p + 1)) * pow(2, -10 * p) + 1


def ElasticEaseInOut(p):
    if p < 0.5:
        return 0.5 * sin(13 * M_PI_2 * (2 * p)) * pow(2, 10 * ((2 * p) - 1))
    return 0.5 * (sin(-13 * M_PI_2 * ((2 * p - 1) + 1)) * pow(2, -10 * (2 * p - 1)) + 2)


def BackEaseIn(p):
    return p * p * p - p * sin(p * M_PI)


def BackEaseOut(p):
    f = (1 - p)
    return 1 - (f * f * f - f * sin(f * M_PI))


def BackEaseInOut(p):
    if p < 0.5:
        f = 2 * p
        return 0.5 * (f * f * f - f * sin(f * M_PI))
    f = (1 - (2 * p - 1))
    return 0.5 * (1 - (f * f * f - f * sin(f * M_PI))) + 0.5


def BounceEaseOut(p):
    if p < 4 / 11.0:
        return (121 * p * p) / 16.0
    if p < 8 / 11.0:
        return (363 / 40.0 * p * p) - (99 / 10.0 * p) + 17 / 5.0
    if p < 9 / 10.0:
        return (4356 / 361.0 * p * p) - (35442 / 1805.0 * p) + 16061 / 1805.0
    return (54 / 5.0 * p * p) - (513 / 25.0 * p) + 268 / 25.0


def BounceEaseIn(p):
    return 1 - BounceEaseOut(1 - p)


def BounceEaseInOut(p):
    if p < 0.5:
        return 0.5 * BounceEaseIn(p * 2)
    return 0.5 * BounceEaseOut(p * 2 - 1) + 0.5
