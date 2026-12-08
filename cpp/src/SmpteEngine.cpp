// SmpteEngine.cpp — implementation of the SMPTE 12M math layer.
// See SmpteEngine.h for the public API contract.

#include "SmpteEngine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <cstdlib>

namespace strukture {

// Order MUST match the SmpteRate enum and the JS SMPTE_RATE_KEYS array so
// that integer indices and string keys round-trip cleanly across the bridge.
static constexpr SmpteRateSpec kRates[static_cast<int>(SmpteRate::Count)] = {
    {"23.976",  "23.976",    24000, 1001, 24, false},
    {"24",      "24",        24,    1,    24, false},
    {"25",      "25",        25,    1,    25, false},
    {"29.97",   "29.97 NDF", 30000, 1001, 30, false},
    {"29.97DF", "29.97 DF",  30000, 1001, 30, true },
    {"30",      "30",        30,    1,    30, false},
};

const SmpteRateSpec& getRateSpec(SmpteRate r) {
    int idx = static_cast<int>(r);
    if (idx < 0 || idx >= static_cast<int>(SmpteRate::Count)) idx = static_cast<int>(SmpteRate::Rate_30);
    return kRates[idx];
}

SmpteRate mapLegacyFps(double fps) {
    if (!std::isfinite(fps)) return SmpteRate::Rate_30;
    if (fps >= 23.9 && fps < 24.0)  return SmpteRate::Rate_23_976;
    if (fps == 24.0)                return SmpteRate::Rate_24;
    if (fps == 25.0)                return SmpteRate::Rate_25;
    if (fps >= 29.9 && fps < 30.0)  return SmpteRate::Rate_29_97;
    if (fps == 30.0)                return SmpteRate::Rate_30;
    return SmpteRate::Rate_30;
}

SmpteRate rateFromKey(const char* key) {
    if (!key) return SmpteRate::Rate_30;
    for (int i = 0; i < static_cast<int>(SmpteRate::Count); ++i) {
        if (std::strcmp(kRates[i].key, key) == 0) return static_cast<SmpteRate>(i);
    }
    return SmpteRate::Rate_30;
}

double trueFps(SmpteRate r) {
    const auto& s = getRateSpec(r);
    return static_cast<double>(s.num) / static_cast<double>(s.den);
}

int64_t secToFrames(double sec, SmpteRate r) {
    if (!std::isfinite(sec) || sec < 0.0) sec = 0.0;
    const auto& s = getRateSpec(r);
    // Match the JS Math.floor() semantics exactly.
    return static_cast<int64_t>(std::floor(sec * s.num / s.den));
}

double framesToSec(int64_t frames, SmpteRate r) {
    if (frames < 0) frames = 0;
    const auto& s = getRateSpec(r);
    return static_cast<double>(frames) * s.den / s.num;
}

// SMPTE 12M drop-frame: a continuous frame index → [hh, mm, ss, ff].
// Drop 2 frames at the start of every minute except every 10th minute.
static void framesToDFParts(int64_t totalFrames, int& hr, int& mn, int& sc, int& fr) {
    constexpr int64_t FRAMES_PER_10MIN = 17982;
    constexpr int64_t FRAMES_PER_MIN   = 1798;
    int64_t D = totalFrames / FRAMES_PER_10MIN;
    int64_t M = totalFrames % FRAMES_PER_10MIN;
    int64_t f = totalFrames + 18 * D;
    if (M > 1) f += 2 * ((M - 2) / FRAMES_PER_MIN);
    hr = static_cast<int>(f / 108000);
    mn = static_cast<int>((f / 1800) % 60);
    sc = static_cast<int>((f / 30)   % 60);
    fr = static_cast<int>(f % 30);
}

static void framesToNDFParts(int64_t totalFrames, int fpsInt, int& hr, int& mn, int& sc, int& fr) {
    const int64_t fpi = static_cast<int64_t>(fpsInt);
    hr = static_cast<int>(totalFrames / (fpi * 3600));
    mn = static_cast<int>((totalFrames / (fpi * 60)) % 60);
    sc = static_cast<int>((totalFrames / fpi) % 60);
    fr = static_cast<int>(totalFrames % fpi);
}

static int64_t partsToFrames(int hr, int mn, int sc, int fr, const SmpteRateSpec& s) {
    if (s.dropFrame) {
        const int totalMinutes = 60 * hr + mn;
        return (static_cast<int64_t>(hr) * 3600 + mn * 60 + sc) * 30 + fr
             - 2 * (totalMinutes - totalMinutes / 10);
    }
    return (static_cast<int64_t>(hr) * 3600 + mn * 60 + sc) * s.nominalFps + fr;
}

static void pad2(char* dst, int n) {
    if (n < 0) n = 0;
    if (n > 99) n = 99;
    dst[0] = static_cast<char>('0' + (n / 10));
    dst[1] = static_cast<char>('0' + (n % 10));
}

std::string secToTC(double sec, SmpteRate r) {
    const auto& s = getRateSpec(r);
    const int64_t totalFrames = secToFrames(sec, r);
    int hr = 0, mn = 0, sc = 0, fr = 0;
    if (s.dropFrame) framesToDFParts(totalFrames, hr, mn, sc, fr);
    else             framesToNDFParts(totalFrames, s.nominalFps, hr, mn, sc, fr);

    char buf[16];
    pad2(buf + 0, hr);
    buf[2] = ':';
    pad2(buf + 3, mn);
    buf[5] = ':';
    pad2(buf + 6, sc);
    buf[8] = s.dropFrame ? ';' : ':';
    pad2(buf + 9, fr);
    buf[11] = '\0';
    return std::string(buf);
}

std::string framesToTC(int64_t frames, SmpteRate r) {
    return secToTC(framesToSec(frames, r), r);
}

double tcToSec(const std::string& tc, SmpteRate r) {
    if (tc.empty()) return 0.0;
    const char* p = tc.c_str();
    int sign = 1;
    if (*p == '-') { sign = -1; ++p; }

    auto parseInt = [](const char*& cur) -> long {
        char* end = nullptr;
        long v = std::strtol(cur, &end, 10);
        if (end == cur) return -1;
        cur = end;
        return v;
    };

    long hr = parseInt(p);
    if (hr < 0 || *p != ':') return 0.0; ++p;
    long mn = parseInt(p);
    if (mn < 0 || *p != ':') return 0.0; ++p;
    long sc = parseInt(p);
    if (sc < 0 || (*p != ':' && *p != ';')) return 0.0; ++p;
    long fr = parseInt(p);
    if (fr < 0) return 0.0;

    const auto& s = getRateSpec(r);
    const int64_t totalFrames = partsToFrames(static_cast<int>(hr), static_cast<int>(mn),
                                              static_cast<int>(sc), static_cast<int>(fr), s);
    return sign * framesToSec(totalFrames, r);
}

} // namespace strukture
