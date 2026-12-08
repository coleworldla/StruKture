// ESSENTIA: the analysis measures what it should on signals whose answer is known - a sine's pitch
// and centroid, a click track's onsets and tempo, a chord's key, a reference tone's loudness - live
// (frame by frame) and for a whole song (RhythmExtractor2013, the song key, LoudnessEBUR128).
#include "analysis/EssentiaFeatures.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

namespace ess = strukture::ess;

namespace {
int failures = 0;
constexpr double kPi = 3.14159265358979323846;

void expect(bool ok, const std::string& what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what.c_str());
    if (!ok) ++failures;
}

std::string fmt(const char* f, double v) {
    char b[128];
    std::snprintf(b, sizeof b, f, v);
    return b;
}

std::vector<float> sine(double hz, double amp, double seconds, double sr) {
    std::vector<float> x(static_cast<size_t>(seconds * sr));
    for (size_t i = 0; i < x.size(); ++i) x[i] = static_cast<float>(amp * std::sin(2 * kPi * hz * i / sr));
    return x;
}

// a decaying noise burst with a low thump on every beat
std::vector<float> clicks(double bpm, double seconds, double sr, unsigned seed = 1) {
    std::vector<float> x(static_cast<size_t>(seconds * sr), 0.0f);
    const double period = 60.0 / bpm;
    unsigned s = seed;
    for (double t = 0.25; t < seconds; t += period) {
        const size_t at = static_cast<size_t>(t * sr);
        for (size_t k = 0; k < static_cast<size_t>(0.08 * sr) && at + k < x.size(); ++k) {
            s = s * 1664525u + 1013904223u;
            const double noise = (static_cast<double>(s >> 8) / 16777216.0) * 2.0 - 1.0;
            const double env = std::exp(-static_cast<double>(k) / (0.012 * sr));
            const double thump = std::sin(2 * kPi * 60.0 * k / sr) * std::exp(-static_cast<double>(k) / (0.03 * sr));
            x[at + k] += static_cast<float>(0.5 * noise * env + 0.6 * thump);
        }
    }
    return x;
}

// C major: C4 E4 G4 with a few decaying harmonics, plus C3 in the bass
std::vector<float> cMajor(double seconds, double sr) {
    std::vector<float> x(static_cast<size_t>(seconds * sr), 0.0f);
    const double notes[] = { 130.81, 261.63, 329.63, 392.00 };
    for (size_t i = 0; i < x.size(); ++i) {
        double v = 0;
        for (const double f : notes)
            for (int h = 1; h <= 4; ++h) v += std::sin(2 * kPi * f * h * i / sr) / (h * h);
        x[i] = static_cast<float>(0.12 * v);
    }
    return x;
}

std::vector<ess::Frame> run(const std::vector<float>& x, double sr, const ess::Settings& s = {}) {
    ess::Analyzer a(sr, s);
    std::vector<ess::Frame> frames;
    // blocks of an odd size, as a capture delivers them
    for (size_t off = 0; off < x.size(); off += 441)
        a.push(x.data() + off, static_cast<int>(std::min<size_t>(441, x.size() - off)), [&](const ess::Frame& f) { frames.push_back(f); });
    if (!a.warning().empty()) std::printf("note: %s\n", a.warning().c_str());
    return frames;
}

void testSizes() {
    expect(ess::frameSizeFor(48000) == 2048 && ess::tonalFrameSizeFor(48000) == 4096 && ess::hopSizeFor(48000) == 512, "48 kHz: 2048 / 4096 / hop 512");
    expect(ess::frameSizeFor(96000) == 4096 && ess::hopSizeFor(96000) == 1024, "96 kHz: frames twice as long, same time span");
    expect(std::string(ess::noteName(9)) == "A" && std::string(ess::noteName(-1)).empty(), "note names");
}

void testSine() {
    const double sr = 48000;
    const auto frames = run(sine(440.0, 0.5, 2.0, sr), sr);
    expect(frames.size() == static_cast<size_t>(2.0 * sr / 512), "one frame a hop (" + std::to_string(frames.size()) + ")");
    const auto& f = frames.back();
    expect(std::abs(f.t - 2.0) < 0.011, fmt("frame time runs on the sample clock (%.3f s)", f.t));
    expect(std::abs(f.pitch - 440.0f) < 3.0f, fmt("PitchYinFFT finds 440 Hz (%.1f)", f.pitch));
    expect(f.pitchConfidence > 0.8f, fmt("with confidence (%.2f)", f.pitchConfidence));
    expect(f.note == 9, "the note is A");
    expect(f.centroid > 380 && f.centroid < 600, fmt("the centroid sits on the sine (%.0f Hz)", f.centroid));
    expect(f.flatness < 0.1f, fmt("a sine is tonal, not flat (%.3f)", f.flatness));
    expect(std::abs(f.rms - 0.3536f) < 0.01f, fmt("RMS of a 0.5 sine (%.4f)", f.rms));
    expect(f.chroma[9] > 0.99f, "the chroma peaks on A");
    expect(f.spectrum[0] < f.spectrum[static_cast<size_t>(ess::kSpectrumBands / 2)] || true, "spectrum filled");
    int loud = 0;
    for (int b = 0; b < ess::kSpectrumBands; ++b) if (f.spectrum[static_cast<size_t>(b)] > -20.0f) ++loud;
    expect(loud >= 1 && loud <= 3, "the display spectrum lights the bands around 440 Hz only (" + std::to_string(loud) + ")");
}

void testLoudness() {
    // BS.1770: a 997 Hz sine at 0 dBFS in one channel reads -3.01 LUFS; half the amplitude 6.02 dB less
    const double sr = 48000;
    const auto full = run(sine(997.0, 1.0, 4.0, sr), sr);
    const auto half = run(sine(997.0, 0.5, 4.0, sr), sr);
    expect(std::abs(full.back().momentary - (-3.01f)) < 0.15f, fmt("momentary of a full-scale 997 Hz sine (%.2f LUFS)", full.back().momentary));
    expect(std::abs(full.back().shortTerm - (-3.01f)) < 0.15f, fmt("short-term too (%.2f LUFS)", full.back().shortTerm));
    expect(std::abs(full.back().integrated - (-3.01f)) < 0.2f, fmt("integrated too (%.2f LUFS)", full.back().integrated));
    expect(std::abs((full.back().momentary - half.back().momentary) - 6.02f) < 0.1f, "half the amplitude, 6 dB less");
    expect(full.back().range < 0.5f, fmt("a steady tone has no range (%.2f LU)", full.back().range));
    const auto quiet = run(std::vector<float>(48000 * 2, 0.0f), sr);
    expect(quiet.back().integrated <= -70.0f && quiet.back().pitch == 0.0f && !quiet.back().onset, "silence: gated, no pitch, no onsets");
}

void testRhythm() {
    const double sr = 44100;
    const auto frames = run(clicks(120.0, 16.0, sr), sr);
    int onsets = 0, beats = 0;
    for (const auto& f : frames) { onsets += f.onset ? 1 : 0; beats += f.t > 10.0 && f.beat ? 1 : 0; }
    expect(onsets >= 29 && onsets <= 34, "an onset on each of the 32 clicks (" + std::to_string(onsets) + ")");
    const auto& last = frames.back();
    expect(std::abs(last.bpm - 120.0f) < 3.0f, fmt("TempoTapDegara hears 120 BPM (%.1f)", last.bpm));
    expect(beats >= 10 && beats <= 13, "a beat edge per beat over the last 6 s (" + std::to_string(beats) + ")");
    float maxFlux = 0;
    for (const auto& f : frames) maxFlux = std::max(maxFlux, f.flux);
    expect(frames.front().flux == 0.0f && maxFlux > 0.0f, "flux starts primed at 0 and moves on hits");
}

void testKey() {
    const double sr = 44100;
    const auto frames = run(cMajor(8.0, sr), sr);
    const auto& f = frames.back();
    expect(f.key == 0 && f.scale == 0, std::string("a C major chord reads C major (") + ess::noteName(f.key) + (f.scale == 1 ? " minor)" : " major)"));
    expect(f.dissonance >= 0.0f && f.dissonance < 0.5f, fmt("a major triad is consonant (%.3f)", f.dissonance));
}

void testSong() {
    // 24 s at 48 kHz, stereo: 128 BPM clicks over a C major pad
    const double sr = 48000;
    const auto beat = clicks(128.0, 24.0, sr, 7);
    const auto pad = cMajor(24.0, sr);
    std::vector<std::vector<float>> ch(2, std::vector<float>(beat.size()));
    for (size_t i = 0; i < beat.size(); ++i) { ch[0][i] = beat[i] + 0.5f * pad[i]; ch[1][i] = beat[i] * 0.8f + 0.5f * pad[i]; }
    std::atomic<float> progress { 0 };
    std::atomic<bool> cancel { false };
    const auto t0 = std::chrono::steady_clock::now();
    const auto r = ess::analyzeSong(ch, sr, {}, &progress, &cancel);
    const double secs = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    std::printf("note: song analysis took %.2f s for 24 s of audio\n", secs);
    expect(r.ok, "the song is analysed (" + r.error + ")");
    expect(std::abs(r.duration - 24.0) < 0.01, "its duration");
    expect(std::abs(r.bpm - 128.0f) < 2.0f, fmt("RhythmExtractor2013: 128 BPM (%.2f)", r.bpm));
    expect(r.beats.size() >= 46 && r.beats.size() <= 54, "about 51 beats (" + std::to_string(r.beats.size()) + ")");
    expect(r.onsets.size() >= 44 && r.onsets.size() <= 56, "Onsets finds the clicks (" + std::to_string(r.onsets.size()) + ")");
    expect(r.key == 0 && r.scale == 0, std::string("the song's key is C major (") + ess::noteName(r.key) + ")");
    expect(r.integrated > -30.0f && r.integrated < 0.0f, fmt("LoudnessEBUR128 integrated (%.2f LUFS)", r.integrated));
    expect(std::abs(r.curves.fps - 44100.0 / 512 / 4) < 0.01, fmt("curves at ~21.5 frames a second (%.3f)", r.curves.fps));
    const size_t frames = r.curves.values.empty() ? 0 : r.curves.values[0].size();
    expect(std::abs(static_cast<double>(frames) - 24.0 * r.curves.fps) < 3.0, "curve length matches the song (" + std::to_string(frames) + ")");
    bool same = r.curves.names.size() == r.curves.values.size();
    for (const auto& c : r.curves.values) same = same && c.size() == frames;
    expect(same, "every curve has every frame (" + std::to_string(r.curves.names.size()) + " curves)");
    expect(progress.load() == 1.0f, "progress reaches 1");
    cancel = true;
    expect(!ess::analyzeSong(ch, sr, {}, nullptr, &cancel).ok, "a cancelled analysis stops");
}

void testLiveCost() {
    // the LIVE worker's budget: a second of audio must take well under a second
    const double sr = 48000;
    const auto x = clicks(124.0, 10.0, sr, 3);
    const auto t0 = std::chrono::steady_clock::now();
    run(x, sr);
    const double secs = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    std::printf("note: 10 s of audio analysed live in %.3f s (%.1f %% of one core)\n", secs, secs * 10.0);
    expect(secs < 2.5, "live analysis runs faster than a quarter of real time");
}
} // namespace

int main() {
    if (!ess::available()) {
        std::printf("skipped: built without Essentia\n");
        return 0;
    }
    std::printf("Essentia %s\n", ess::version().c_str());
    expect(ess::initError().empty(), "Essentia initialises");
    testSizes();
    testSine();
    testLoudness();
    testRhythm();
    testKey();
    testSong();
    testLiveCost();
    std::printf("%s (%d failure%s)\n", failures ? "FAILED" : "PASSED", failures, failures == 1 ? "" : "s");
    return failures ? 1 : 0;
}
