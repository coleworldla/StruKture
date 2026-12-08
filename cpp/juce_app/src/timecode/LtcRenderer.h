// LtcRenderer.h — SMPTE LTC rendered from a show time [0.38.1]: the C++ twin of frontend/src/engine/ltcGen.ts
// (renderLtc). Frame N = floor(tau * fps) is labelled as the readout labels it (drop-frame at 29.97 DF), its 80 bits are
// biphase-mark coded and the polarity bit evens each frame's transitions, so the waveform is a pure function of tau:
// any sample can be rendered without the samples before it. Each sample holds the mean level over its interval (edges
// land between samples). Pure C++17, no allocation after construction: safe on an audio thread.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace strukture::timecode {

struct LtcRate {
    double fps = 30.0;  // real frames a second (30000/1001 at 29.97)
    int nom = 30;       // label frames a second
    bool dropFrame = false;
};

class LtcRenderer {
public:
    /** Render `count` samples: sample k covers show time [tau0 + k*dtau, tau0 + (k+1)*dtau). Time before 0 is silence. */
    void render(float* out, int count, double tau0, double dtau, const LtcRate& rate, float amp) {
        const double hpt = rate.fps * 160.0; // half-bits a second of show time
        for (int k = 0; k < count; ++k) {
            const double a = tau0 + k * dtau;
            const double b = a + dtau;
            if (b <= 0.0) { out[k] = 0.0f; continue; }
            const double start = a * hpt;
            const double end = b * hpt;
            double x = std::max(0.0, start);
            double acc = 0.0;
            while (x < end) {
                const double hc = std::floor(x);
                const double next = std::min(end, hc + 1.0);
                acc += level(static_cast<int64_t>(hc), rate) * (next - x);
                x = next;
            }
            out[k] = static_cast<float>(amp * acc / (end - start));
        }
    }

    static LtcRate rateFor(int nominal, bool trueRate2997, bool dropFrame) {
        LtcRate r;
        r.nom = nominal;
        r.fps = trueRate2997 ? (nominal == 24 ? 24000.0 / 1001.0 : 30000.0 / 1001.0) : static_cast<double>(nominal);
        r.dropFrame = dropFrame;
        return r;
    }

private:
    int8_t level(int64_t halfCell, const LtcRate& rate) {
        const int64_t n = halfCell >= 0 ? halfCell / 160 : (halfCell - 159) / 160;
        if (n != cachedFrame || rate.nom != cachedNom || rate.dropFrame != cachedDf) fill(n, rate);
        return levels[static_cast<size_t>(halfCell - n * 160)];
    }

    void fill(int64_t n, const LtcRate& rate) {
        int64_t fr = std::max<int64_t>(0, n);
        if (rate.dropFrame) {
            const int64_t d = fr / 17982;
            const int64_t m = fr % 17982;
            fr = fr + 18 * d + 2 * std::max<int64_t>(0, (m - 2) / 1798);
        }
        const int nom = std::max(1, rate.nom);
        const int f = static_cast<int>(fr % nom);
        const int s = static_cast<int>((fr / nom) % 60);
        const int mi = static_cast<int>((fr / nom / 60) % 60);
        const int h = static_cast<int>((fr / nom / 3600) % 24);
        std::array<uint8_t, 80> bits {};
        const auto put = [&bits](int at, int v, int w) { for (int i = 0; i < w; ++i) bits[static_cast<size_t>(at + i)] = static_cast<uint8_t>((v >> i) & 1); };
        put(0, f % 10, 4); put(8, f / 10, 2); bits[10] = rate.dropFrame ? 1 : 0;
        put(16, s % 10, 4); put(24, s / 10, 3);
        put(32, mi % 10, 4); put(40, mi / 10, 3);
        put(48, h % 10, 4); put(56, h / 10, 2);
        static const uint8_t sync[16] = { 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1 };
        for (int i = 0; i < 16; ++i) bits[static_cast<size_t>(64 + i)] = sync[i];
        int ones = 0;
        for (auto b : bits) ones += b;
        if (ones % 2) bits[nom == 25 ? 59 : 27] = 1; // polarity correction
        int8_t lvl = -1;
        for (int b = 0; b < 80; ++b) {
            lvl = static_cast<int8_t>(-lvl);
            levels[static_cast<size_t>(2 * b)] = lvl;
            if (bits[static_cast<size_t>(b)]) lvl = static_cast<int8_t>(-lvl);
            levels[static_cast<size_t>(2 * b + 1)] = lvl;
        }
        cachedFrame = n;
        cachedNom = rate.nom;
        cachedDf = rate.dropFrame;
    }

    std::array<int8_t, 160> levels {};
    int64_t cachedFrame = INT64_MIN;
    int cachedNom = 0;
    bool cachedDf = false;
};

} // namespace strukture::timecode
