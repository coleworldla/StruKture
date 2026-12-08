// test_smpte.cpp — landmark + round-trip tests for SmpteEngine.
//
// Build standalone:
//   cd cpp && c++ -std=c++17 -I src tests/test_smpte.cpp src/SmpteEngine.cpp -o build/test_smpte && build/test_smpte
//
// All landmark TC values below are textbook SMPTE 12M; if any of these fail,
// the C++ math has drifted from the JS implementation (frontend/src/time/smpte.ts).

#include "SmpteEngine.h"

#include <cstdio>
#include <cmath>
#include <string>
#include <vector>

using namespace strukture;

static int g_pass = 0;
static int g_fail = 0;

static void check(bool cond, const char* label, const std::string& got, const std::string& want) {
    if (cond) {
        ++g_pass;
        std::printf("  PASS  %s  -> %s\n", label, got.c_str());
    } else {
        ++g_fail;
        std::printf("  FAIL  %s  got: %s   want: %s\n", label, got.c_str(), want.c_str());
    }
}

static void checkClose(double got, double want, double tol, const char* label) {
    if (std::fabs(got - want) <= tol) {
        ++g_pass;
        std::printf("  PASS  %s  -> %.9f (~%.9f)\n", label, got, want);
    } else {
        ++g_fail;
        std::printf("  FAIL  %s  got: %.9f   want: %.9f   tol: %g\n", label, got, want, tol);
    }
}

static std::string tc(double sec, SmpteRate r) {
    return secToTC(sec, r);
}

int main() {
    std::printf("== SMPTE landmark tests ==\n");

    // Zero second always renders as 00:00:00:00 (or ;00 for DF).
    check(tc(0.0, SmpteRate::Rate_23_976)  == "00:00:00:00", "23.976 sec=0",   tc(0, SmpteRate::Rate_23_976), "00:00:00:00");
    check(tc(0.0, SmpteRate::Rate_24)      == "00:00:00:00", "24    sec=0",   tc(0, SmpteRate::Rate_24),     "00:00:00:00");
    check(tc(0.0, SmpteRate::Rate_25)      == "00:00:00:00", "25    sec=0",   tc(0, SmpteRate::Rate_25),     "00:00:00:00");
    check(tc(0.0, SmpteRate::Rate_29_97)   == "00:00:00:00", "29.97 sec=0",   tc(0, SmpteRate::Rate_29_97),  "00:00:00:00");
    check(tc(0.0, SmpteRate::Rate_29_97DF) == "00:00:00;00", "29.97DF sec=0", tc(0, SmpteRate::Rate_29_97DF),"00:00:00;00");
    check(tc(0.0, SmpteRate::Rate_30)      == "00:00:00:00", "30    sec=0",   tc(0, SmpteRate::Rate_30),     "00:00:00:00");

    // 10 real seconds at integer rates is exactly 10:00 of TC.
    check(tc(10.0, SmpteRate::Rate_24) == "00:00:10:00", "24 sec=10",  tc(10, SmpteRate::Rate_24), "00:00:10:00");
    check(tc(10.0, SmpteRate::Rate_25) == "00:00:10:00", "25 sec=10",  tc(10, SmpteRate::Rate_25), "00:00:10:00");
    check(tc(10.0, SmpteRate::Rate_30) == "00:00:10:00", "30 sec=10",  tc(10, SmpteRate::Rate_30), "00:00:10:00");

    // 23.976 at 10 real sec: frames = floor(10 * 24000/1001) = 239,
    // parts at fpsInt=24 -> 00:00:09:23.
    check(tc(10.0, SmpteRate::Rate_23_976) == "00:00:09:23", "23.976 sec=10", tc(10, SmpteRate::Rate_23_976), "00:00:09:23");

    // 1 hour of real wall time at 29.97 NDF drifts by ~3.6 sec → 00:59:56:12.
    check(tc(3600.0, SmpteRate::Rate_29_97) == "00:59:56:12",
          "29.97 NDF sec=3600 (drift)", tc(3600, SmpteRate::Rate_29_97), "00:59:56:12");

    // 1 hour of real wall time at 29.97 DF re-syncs to 01:00:00;00.
    check(tc(3600.0, SmpteRate::Rate_29_97DF) == "01:00:00;00",
          "29.97 DF sec=3600 (resync)", tc(3600, SmpteRate::Rate_29_97DF), "01:00:00;00");

    // DF must use ';' before the FF field; NDF must use ':'.
    {
        std::string a = tc(123.456, SmpteRate::Rate_29_97DF);
        std::string b = tc(123.456, SmpteRate::Rate_29_97);
        check(a.find(';') != std::string::npos, "DF separator present", a, "...;FF");
        check(b.find(';') == std::string::npos, "NDF separator absent",  b, "no ';'");
    }

    std::printf("\n== Round-trip tests ==\n");
    // For each rate, sec -> TC -> sec round-trips within 1 frame.
    const std::vector<double> sample_secs = {
        0.0, 0.5, 1.0, 1.5, 7.123, 59.95, 60.0, 120.0,
        599.94, 600.0, 1234.5, 3599.0, 3600.0, 3661.0, 7200.0,
    };
    for (int ri = 0; ri < static_cast<int>(SmpteRate::Count); ++ri) {
        const auto rate = static_cast<SmpteRate>(ri);
        const auto& spec = getRateSpec(rate);
        const double frameDur = static_cast<double>(spec.den) / spec.num;
        for (double s : sample_secs) {
            const std::string str = secToTC(s, rate);
            const double back = tcToSec(str, rate);
            char label[96];
            std::snprintf(label, sizeof(label), "%-8s rt sec=%-8.3f tc=%s", spec.key, s, str.c_str());
            // 1 frame tolerance — secToFrames floors, so we can land up to 1 frame earlier.
            checkClose(back, s, frameDur + 1e-9, label);
        }
    }

    std::printf("\n== Frame round-trip ==\n");
    // For each rate, frames -> sec -> frames matches within 1 frame.
    // Off-by-one is a known floor-vs-IEEE-754 artifact at exact frame boundaries
    // (e.g. framesToSec(24, 23.976) = 1.001 exactly, but secToFrames(1.001) floors to 23
    // because 1.001 isn't representable). The JS implementation uses Math.floor and shows
    // identical behavior — preserving it ensures C++ ↔ JS parity.
    const std::vector<int64_t> sample_frames = {0, 1, 24, 25, 29, 30, 1000, 17982, 108000, 250000};
    for (int ri = 0; ri < static_cast<int>(SmpteRate::Count); ++ri) {
        const auto rate = static_cast<SmpteRate>(ri);
        for (int64_t f : sample_frames) {
            const double s = framesToSec(f, rate);
            const int64_t back = secToFrames(s, rate);
            char label[96];
            std::snprintf(label, sizeof(label), "%-8s frame=%-8lld -> sec=%.9f -> frame=%lld",
                          getRateSpec(rate).key, (long long)f, s, (long long)back);
            const bool ok = (back == f) || (back == f - 1);
            check(ok, label, std::to_string(back), std::to_string(f));
        }
    }

    std::printf("\n== Legacy fps mapping ==\n");
    auto checkMap = [](double fps, SmpteRate want, const char* label) {
        SmpteRate got = mapLegacyFps(fps);
        bool ok = got == want;
        check(ok, label, getRateSpec(got).key, getRateSpec(want).key);
    };
    checkMap(23.976, SmpteRate::Rate_23_976, "fps 23.976 -> Rate_23_976");
    checkMap(24.0,   SmpteRate::Rate_24,     "fps 24    -> Rate_24");
    checkMap(25.0,   SmpteRate::Rate_25,     "fps 25    -> Rate_25");
    checkMap(29.97,  SmpteRate::Rate_29_97,  "fps 29.97 -> Rate_29_97 (NDF default)");
    checkMap(30.0,   SmpteRate::Rate_30,     "fps 30    -> Rate_30");

    std::printf("\n== Key lookup ==\n");
    auto checkKey = [](const char* key, SmpteRate want) {
        SmpteRate got = rateFromKey(key);
        bool ok = got == want;
        check(ok, key, getRateSpec(got).key, getRateSpec(want).key);
    };
    checkKey("23.976",  SmpteRate::Rate_23_976);
    checkKey("24",      SmpteRate::Rate_24);
    checkKey("25",      SmpteRate::Rate_25);
    checkKey("29.97",   SmpteRate::Rate_29_97);
    checkKey("29.97DF", SmpteRate::Rate_29_97DF);
    checkKey("30",      SmpteRate::Rate_30);

    std::printf("\n========\n%d passed, %d failed\n", g_pass, g_fail);
    return g_fail == 0 ? 0 : 1;
}
