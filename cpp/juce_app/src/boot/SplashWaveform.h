// The splash's song waveform [0.62.0] (header-only C++17, no JUCE): the bars of the mockup Cole picked — five
// sections from a quiet INTRO to a full DROP, coloured as SECTIONS colours them — so the native splash draws the same
// song. Heights are shares of the half-height, mirrored about the centre line.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string_view>
#include <vector>

namespace strukture::boot {

struct SplashSection { std::string_view name; double from, to, level; std::uint32_t argb; };

inline constexpr std::array<SplashSection, 5> kSplashSections{{
    {"INTRO", 0.00, 0.14, 0.30, 0xff7d8db0},
    {"VERSE", 0.14, 0.38, 0.55, 0xff2dd4bf},
    {"CHORUS", 0.38, 0.57, 0.82, 0xffff4d8f},
    {"BREAK", 0.57, 0.69, 0.28, 0xff8b7bff},
    {"DROP", 0.69, 1.00, 1.00, 0xffffb020}}};

struct SplashBar { double t; double height; int section; };

inline std::vector<SplashBar> splashBars(int count = 150) {
    std::vector<SplashBar> bars;
    if (count <= 0) return bars;
    bars.reserve(static_cast<size_t>(count));
    const int drop = static_cast<int>(kSplashSections.size()) - 1;
    for (int i = 0; i < count; ++i) {
        const double t = count > 1 ? static_cast<double>(i) / (count - 1) : 0.0;
        int section = drop;
        for (int s = 0; s < static_cast<int>(kSplashSections.size()); ++s)
            if (kSplashSections[static_cast<size_t>(s)].from <= t && t <= kSplashSections[static_cast<size_t>(s)].to) { section = s; break; }
        const double level = kSplashSections[static_cast<size_t>(section)].level;
        const double x = static_cast<double>(i);
        const double wob = 0.55 + 0.25 * std::sin(0.9 * x) + 0.2 * std::sin(2.3 * x + 1.1) * std::cos(0.37 * x);
        const double kick = (i % 4 == 0 && level > 0.5) ? 1.18 : 1.0;
        bars.push_back({t, std::clamp(level * wob * kick, 0.06, 1.0), section});
    }
    return bars;
}

} // namespace strukture::boot
