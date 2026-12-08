// DECK SYNC > MIX feature tap: the live mix measured exactly as the song analysis measures a song.
// The pinned frames below are the same numbers frontend/src/engine/mixFeatures.test.ts pins for
// the TypeScript twin - if either side changes its maths, both tests say so.
#include "analysis/MixFeatureTap.h"

#include <cmath>
#include <complex>
#include <cstdio>
#include <string>
#include <vector>

using strukture::mix::Biquad;
using strukture::mix::FilterType;
using strukture::mix::MixFeatureTap;

namespace {
int failures = 0;

void expect(bool ok, const std::string& what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what.c_str());
    if (!ok) ++failures;
}

bool near(double a, double b, double tol) { return std::abs(a - b) <= tol * std::max(1.0, std::abs(b)); }

double gainAt(const Biquad& c, double freq, double sampleRate) {
    const double pi = 3.14159265358979323846;
    const std::complex<double> z = std::polar(1.0, -2.0 * pi * freq / sampleRate);
    const auto num = c.b0 + c.b1 * z + c.b2 * z * z;
    const auto den = 1.0 + c.a1 * z + c.a2 * z * z;
    return std::abs(num / den);
}

std::vector<float> fixture(int n, double sr) {
    const double pi = 3.14159265358979323846;
    std::vector<float> x(static_cast<size_t>(n));
    for (int i = 0; i < n; ++i) {
        const double t = i / sr;
        x[static_cast<size_t>(i)] = static_cast<float>(0.5 * std::sin(2 * pi * 57 * t) + 0.3 * std::sin(2 * pi * 1234.5 * t)
            + 0.2 * std::sin(2 * pi * 5321 * t) * (i % 4321 < 2000 ? 1.0 : 0.25));
    }
    return x;
}

void testCoefficients() {
    const double sr = 48000.0;
    const auto lp = strukture::mix::biquadCoefs(FilterType::lowpass, 100, 0.9, sr);
    const auto bp = strukture::mix::biquadCoefs(FilterType::bandpass, 1200, 0.8, sr);
    const auto hp = strukture::mix::biquadCoefs(FilterType::highpass, 4000, 0.8, sr);
    expect(near(gainAt(lp, 0.0, sr), 1.0, 1e-9), "lowpass passes DC");
    expect(gainAt(lp, 2000.0, sr) < 0.01, "lowpass stops 2 kHz");
    expect(near(gainAt(bp, 1200.0, sr), 1.0, 1e-9), "bandpass is unity at its centre");
    expect(gainAt(hp, 0.0, sr) < 1e-9, "highpass stops DC");
    expect(near(gainAt(hp, 20000.0, sr), 1.0, 0.05), "highpass passes 20 kHz");
    // Web Audio's lowpass Q is a resonance in dB: 0.9 dB of peak just under the corner
    expect(gainAt(lp, 90.0, sr) > 1.0, "lowpass Q in dB gives a small resonance");
}

void testPinnedFrames() {
    const double sr = 48000.0;
    const auto x = fixture(48000, sr);
    MixFeatureTap tap;
    tap.setEnabled(true);
    for (size_t at = 0; at < x.size(); at += 333)
        tap.processMono(x.data() + at, static_cast<int>(std::min<size_t>(333, x.size() - at)), sr);
    const auto r = tap.read(0, 900);
    expect(r.next - r.first == 30, "one second at 48 kHz is 30 frames of 1600 samples");
    expect(r.frameSamples == 1600, "frame length is floor(rate / 30)");
    struct Pin { int frame; double v[4]; };
    const Pin pins[] = {
        { 0, { 0.441900045, 0.400372565, 0.214851856, 0.174773961 } },
        { 1, { 0.416657567, 0.406456113, 0.214440629, 0.0961977839 } },
        { 3, { 0.432921261, 0.425346047, 0.215844572, 0.171558365 } },
        { 7, { 0.406771004, 0.414266765, 0.212913170, 0.0481176265 } },
        { 13, { 0.422472507, 0.425176680, 0.214399442, 0.127461389 } },
        { 29, { 0.426112384, 0.424544603, 0.214365929, 0.103206843 } },
    };
    for (const auto& p : pins) {
        bool ok = r.values.size() >= static_cast<size_t>((p.frame + 1) * 4);
        for (int k = 0; ok && k < 4; ++k)
            ok = near(r.values[static_cast<size_t>(p.frame * 4 + k)], p.v[k], 2e-6);
        expect(ok, "frame " + std::to_string(p.frame) + " matches the TypeScript twin (full, low, mid, high)");
    }
}

void testChannelsAndSwitches() {
    const double sr = 44100.0;
    const auto x = fixture(4410, sr);
    std::vector<float> silent(x.size(), 0.0f);
    const float* chans[2] = { x.data(), silent.data() };

    MixFeatureTap off;
    off.process(chans, 2, static_cast<int>(x.size()), sr);
    expect(off.framesWritten() == 0, "switched off it does nothing");

    MixFeatureTap one, both;
    one.setEnabled(true);
    one.setChannelMask(1u);
    both.setEnabled(true);
    one.process(chans, 2, static_cast<int>(x.size()), sr);
    both.process(chans, 2, static_cast<int>(x.size()), sr);
    const auto a = one.read(0, 100), b = both.read(0, 100);
    expect(a.next == 3 && b.next == 3, "0.1 s at 44.1 kHz is 3 frames of 1470");
    bool half = a.values.size() == b.values.size() && !a.values.empty();
    for (size_t i = 0; half && i < a.values.size(); ++i) half = near(b.values[i], a.values[i] * 0.5, 1e-5);
    expect(half, "all inputs: the mean (input 2 is silent, so half); input 1 only: the full level");

    const auto g = one.generation();
    one.reset(48000.0);
    const auto c = one.read(0, 100);
    expect(one.generation() == g + 1 && c.base == 3 && c.first == 3 && c.values.empty(), "a new stream starts a new generation and hides the old frames");
    one.processMono(x.data(), 1600, 48000.0);
    const auto d = one.read(c.next, 100);
    expect(d.first == 3 && d.next == 4 && d.values.size() == 4, "frames carry on numbering in the new stream");

    // off and on again: a new stream, so frames from before the pause are never joined to the new ones
    const auto g2 = one.generation();
    one.setEnabled(false);
    one.processMono(x.data(), 1600, 48000.0);
    one.setEnabled(true);
    one.processMono(x.data(), 1600, 48000.0);
    const auto e = one.read(0, 100);
    expect(one.generation() == g2 + 1 && e.base == 4 && e.first == 4 && e.next == 5, "switched on again it starts a new stream");
}

void testRing() {
    MixFeatureTap tap;
    tap.setEnabled(true);
    std::vector<float> block(735, 0.1f);
    const int frames = static_cast<int>(MixFeatureTap::kCapacity) + 50;
    for (int i = 0; i < frames; ++i) tap.processMono(block.data(), 735, 22050.0);
    const auto r = tap.read(0, static_cast<int>(MixFeatureTap::kCapacity));
    expect(r.next == static_cast<uint64_t>(frames) && r.first == r.next - MixFeatureTap::kCapacity, "the ring keeps the newest frames");
    const auto tail = tap.read(0, 10);
    expect(tail.first == r.next - 10 && tail.values.size() == 40, "maxFrames returns the newest");
    expect(tap.read(r.next, 10).values.empty(), "nothing new, nothing returned");
}
} // namespace

int main() {
    testCoefficients();
    testPinnedFrames();
    testChannelsAndSwitches();
    testRing();
    std::printf("%s\n", failures ? "FAILED" : "all passed");
    return failures ? 1 : 0;
}
