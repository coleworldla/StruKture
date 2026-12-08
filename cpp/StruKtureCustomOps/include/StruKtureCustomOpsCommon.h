#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace strukture {

constexpr const char* kPackageName = "StruKtureCustomOps";
constexpr const char* kPackageVersion = "0.1.0";

inline double clampDouble(double value, double minValue, double maxValue)
{
    if (!std::isfinite(value)) return minValue;
    return std::min(maxValue, std::max(minValue, value));
}

inline float clampFloat(float value, float minValue, float maxValue)
{
    if (!std::isfinite(value)) return minValue;
    return std::min(maxValue, std::max(minValue, value));
}

inline double safeBpm(double bpm, double fallback)
{
    return (std::isfinite(bpm) && bpm > 0.0)
        ? bpm
        : ((std::isfinite(fallback) && fallback > 0.0) ? fallback : 120.0);
}

inline double tempoRatio(double currentBpm, double originalBpm)
{
    if (!std::isfinite(currentBpm) || !std::isfinite(originalBpm) ||
        currentBpm <= 0.0 || originalBpm <= 0.0)
    {
        return 1.0;
    }
    return currentBpm / originalBpm;
}

inline double playbackRate(double currentBpm, double originalBpm)
{
    return clampDouble(tempoRatio(currentBpm, originalBpm), 0.5, 2.0);
}

inline double fractionalPart(double value)
{
    if (!std::isfinite(value)) return 0.0;
    const double whole = std::floor(value);
    return value - whole;
}

inline float pulseFromChange(int currentValue, int& previousValue)
{
    if (previousValue < 0)
    {
        previousValue = currentValue;
        return 0.0f;
    }

    const bool changed = currentValue != previousValue;
    previousValue = currentValue;
    return changed ? 1.0f : 0.0f;
}

} // namespace strukture
