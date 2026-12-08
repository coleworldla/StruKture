// SmpteEngine.h — SMPTE 12M timecode math (drop-frame correct).
//
// Mirror-port of the JavaScript SMPTE math (first in the old single-file UI,
// now frontend/src/time/smpte.ts). Both sides MUST produce identical strings
// for any (sec, rate) pair so the C++ runtime and the HTML editor agree on
// timecode display.
//
// No TouchDesigner dependencies — pure C++17 so this header is reachable
// from the standalone tests (cpp/tests/test_smpte.cpp).

#pragma once

#include <cstdint>
#include <string>
#include <array>

namespace strukture {

enum class SmpteRate : int {
    Rate_23_976 = 0,
    Rate_24     = 1,
    Rate_25     = 2,
    Rate_29_97  = 3,    // 29.97 NDF
    Rate_29_97DF= 4,    // 29.97 drop-frame
    Rate_30     = 5,
    Count
};

struct SmpteRateSpec {
    const char* key;        // matches the JS SMPTE_RATES key (e.g. "29.97DF")
    const char* label;      // human-readable label
    int         num;        // true rate numerator (e.g. 30000)
    int         den;        // true rate denominator (e.g. 1001)
    int         nominalFps; // counter modulus for the FF field (e.g. 30)
    bool        dropFrame;  // SMPTE 12M drop-frame
};

const SmpteRateSpec& getRateSpec(SmpteRate r);

// Map a free-form fps number (legacy project files) to a SmpteRate.
SmpteRate    mapLegacyFps(double fps);

// Lookup by canonical key string ("23.976", "24", "25", "29.97", "29.97DF", "30").
// Returns Rate_30 if the key is unknown.
SmpteRate    rateFromKey(const char* key);

// True fractional frame rate, e.g. 23.976023976... for Rate_23_976.
double       trueFps(SmpteRate r);

// Convert real seconds to a frame index.
int64_t      secToFrames(double sec, SmpteRate r);

// Convert a frame index back to real seconds.
double       framesToSec(int64_t frames, SmpteRate r);

// Format real seconds as a SMPTE timecode string. Drop-frame rates use ';'
// before the frame field per SMPTE convention.
std::string  secToTC(double sec, SmpteRate r);

// Parse 'HH:MM:SS:FF' or 'HH:MM:SS;FF' into real seconds. Returns 0.0 on
// malformed input. Accepts a leading '-' for negative timecodes.
double       tcToSec(const std::string& tc, SmpteRate r);

// Convenience: format frame count directly as TC.
std::string  framesToTC(int64_t frames, SmpteRate r);

} // namespace strukture
