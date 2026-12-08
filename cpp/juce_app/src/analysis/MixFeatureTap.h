#pragma once

// DECK SYNC > MIX: what StruKture hears in a DJ's mix, measured exactly the way the song analysis
// measures a song (frontend/src/engine/analysis.ts, and its twin frontend/src/engine/mixFeatures.ts):
// the same three filters - low = 100 Hz lowpass (Q 0.9 dB), mid = 1200 Hz bandpass (Q 0.8),
// high = 4000 Hz highpass (Q 0.8 dB), Web Audio's biquads - the same 30 frames a second
// (floor(sampleRate / 30) samples a frame) and the RMS of every 4th sample of each frame. So a
// frame of the mix and a frame of a set-list song are the same kind of number, and the
// recogniser in the UI (engine/mixTrack.ts) can lay one over the other.
//
// Header-only so every target that builds the realtime analyzer gets it without a new source file.
// The audio thread runs process(); the message thread reads finished frames from a ring. Nothing
// here allocates after construction.

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>

namespace strukture::mix
{

struct Biquad
{
    double b0 = 1.0, b1 = 0.0, b2 = 0.0, a1 = 0.0, a2 = 0.0;
};

enum class FilterType
{
    lowpass,
    bandpass,
    highpass
};

// Web Audio's BiquadFilterNode coefficients (the Audio EQ Cookbook as the Web Audio spec writes it):
// for lowpass and highpass Q is a resonance in dB, for bandpass it is the plain Q.
inline Biquad biquadCoefs(FilterType type, double freq, double q, double sampleRate)
{
    const double pi = 3.14159265358979323846;
    const double w0 = 2.0 * pi * std::min(freq, sampleRate / 2.0) / sampleRate;
    const double cw = std::cos(w0);
    const double sw = std::sin(w0);
    double b0 = 0, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
    if (type == FilterType::bandpass)
    {
        const double alpha = sw / (2.0 * q);
        b0 = alpha; b1 = 0.0; b2 = -alpha;
        a0 = 1.0 + alpha; a1 = -2.0 * cw; a2 = 1.0 - alpha;
    }
    else
    {
        const double alpha = sw / (2.0 * std::pow(10.0, q / 20.0));
        if (type == FilterType::lowpass) { b0 = (1.0 - cw) / 2.0; b1 = 1.0 - cw; b2 = b0; }
        else { b0 = (1.0 + cw) / 2.0; b1 = -(1.0 + cw); b2 = b0; }
        a0 = 1.0 + alpha; a1 = -2.0 * cw; a2 = 1.0 - alpha;
    }
    return { b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0 };
}

class MixFeatureTap
{
public:
    static constexpr int kFps = 30;
    static constexpr int kValues = 4;                 // full, low, mid, high
    static constexpr uint64_t kCapacity = 4096;       // frames kept: ~136 s

    struct Read
    {
        int64_t generation = 0;
        double sampleRate = 0.0;
        int frameSamples = 0;
        // the first frame of this generation (the stream started there)
        uint64_t base = 0;
        // the first frame returned and the one after the last
        uint64_t first = 0;
        uint64_t next = 0;
        std::vector<float> values;                    // (next - first) x kValues
    };

    MixFeatureTap() { ring.fill(0.0f); }

    static int frameSamplesFor(double sampleRate)
    {
        return std::max(1, static_cast<int>(std::floor(sampleRate / kFps)));
    }

    // Off: process() returns at once (no CPU spent). Switched on again, the next block starts a new
    // stream: the frames before the pause are never joined to the ones after it. Any thread.
    void setEnabled(bool on) noexcept
    {
        const bool was = enabledFlag.exchange(on, std::memory_order_acq_rel);
        if (on && ! was)
            resetPending.store(true, std::memory_order_release);
    }
    bool enabled() const noexcept { return enabledFlag.load(std::memory_order_acquire); }

    // Which inputs make the mono mix: bit n = input n + 1; 0 = all of them. Any thread.
    void setChannelMask(uint32_t mask) noexcept { channelMask.store(mask, std::memory_order_release); }
    uint32_t channelMaskValue() const noexcept { return channelMask.load(std::memory_order_acquire); }

    // A new capture stream (the device opened, the rate changed). Call while no callback runs, or
    // from the audio thread itself.
    void reset(double sampleRate) noexcept
    {
        rate = sampleRate > 0.0 ? sampleRate : 0.0;
        frameLen = rate > 0.0 ? frameSamplesFor(rate) : 0;
        const FilterType types[3] = { FilterType::lowpass, FilterType::bandpass, FilterType::highpass };
        const double freqs[3] = { 100.0, 1200.0, 4000.0 };
        const double qs[3] = { 0.9, 0.8, 0.8 };
        for (int b = 0; b < 3; ++b)
        {
            coefs[static_cast<size_t>(b)] = rate > 0.0 ? biquadCoefs(types[b], freqs[b], qs[b], rate) : Biquad {};
            state[static_cast<size_t>(b)] = {};
        }
        acc.fill(0.0);
        count = 0;
        k = 0;
        const auto w = written.load(std::memory_order_relaxed);
        streamBase.store(w, std::memory_order_relaxed);
        streamRate.store(rate, std::memory_order_relaxed);
        generationCounter.fetch_add(1, std::memory_order_release);
    }

    // Audio thread: one device block, every input. The mono mix is the mean of the chosen inputs.
    void process(const float* const* channels, int numChannels, int numSamples, double sampleRate) noexcept
    {
        if (! enabled() || channels == nullptr || numSamples <= 0)
            return;
        if (resetPending.exchange(false, std::memory_order_acq_rel)
            || (sampleRate > 0.0 && std::abs(sampleRate - rate) > 1.0e-6))
            reset(sampleRate > 0.0 ? sampleRate : rate);
        if (frameLen <= 0)
            return;
        const uint32_t mask = channelMaskValue();
        const int nch = std::min(numChannels, 32);
        for (int i = 0; i < numSamples; ++i)
        {
            double sum = 0.0;
            int used = 0;
            for (int ch = 0; ch < nch; ++ch)
            {
                if (mask != 0 && (mask & (1u << ch)) == 0)
                    continue;
                if (channels[ch] == nullptr)
                    continue;
                const float v = channels[ch][i];
                sum += std::isfinite(v) ? static_cast<double>(v) : 0.0;
                ++used;
            }
            push(used > 0 ? sum / used : 0.0);
        }
    }

    // Audio thread (or a test): mono samples straight in.
    void processMono(const float* mono, int numSamples, double sampleRate) noexcept
    {
        if (! enabled() || mono == nullptr || numSamples <= 0)
            return;
        if (resetPending.exchange(false, std::memory_order_acq_rel)
            || (sampleRate > 0.0 && std::abs(sampleRate - rate) > 1.0e-6))
            reset(sampleRate > 0.0 ? sampleRate : rate);
        if (frameLen <= 0)
            return;
        for (int i = 0; i < numSamples; ++i)
            push(std::isfinite(mono[i]) ? static_cast<double>(mono[i]) : 0.0);
    }

    // Message thread: the frames from `since` on (at most `maxFrames`, the newest), of the current
    // stream only.
    Read read(uint64_t since, int maxFrames) const
    {
        Read r;
        r.generation = generationCounter.load(std::memory_order_acquire);
        r.base = streamBase.load(std::memory_order_relaxed);
        r.sampleRate = streamRate.load(std::memory_order_relaxed);
        r.frameSamples = r.sampleRate > 0.0 ? frameSamplesFor(r.sampleRate) : 0;
        const uint64_t end = written.load(std::memory_order_acquire);
        uint64_t from = std::max<uint64_t>({ since, r.base, end > kCapacity ? end - kCapacity : 0 });
        if (maxFrames > 0 && end > from && end - from > static_cast<uint64_t>(maxFrames))
            from = end - static_cast<uint64_t>(maxFrames);
        if (from > end)
            from = end;
        r.values.reserve(static_cast<size_t>((end - from) * kValues));
        for (uint64_t f = from; f < end; ++f)
        {
            const size_t o = static_cast<size_t>((f % kCapacity) * kValues);
            for (int v = 0; v < kValues; ++v)
                r.values.push_back(ring[o + static_cast<size_t>(v)]);
        }
        // a frame the audio thread overwrote while we copied is dropped from the front
        const uint64_t after = written.load(std::memory_order_acquire);
        uint64_t safeFrom = after > kCapacity ? after - kCapacity : 0;
        if (safeFrom > from)
        {
            const uint64_t drop = std::min<uint64_t>(safeFrom - from, end - from);
            r.values.erase(r.values.begin(), r.values.begin() + static_cast<std::ptrdiff_t>(drop * kValues));
            from += drop;
        }
        r.first = from;
        r.next = end;
        return r;
    }

    uint64_t framesWritten() const noexcept { return written.load(std::memory_order_acquire); }
    int64_t generation() const noexcept { return generationCounter.load(std::memory_order_acquire); }

private:
    struct State
    {
        double x1 = 0.0, x2 = 0.0, y1 = 0.0, y2 = 0.0;
    };

    void push(double s) noexcept
    {
        const bool take = (k & 3) == 0;
        if (take)
        {
            acc[0] += s * s;
            ++count;
        }
        for (size_t b = 0; b < 3; ++b)
        {
            const auto& c = coefs[b];
            auto& st = state[b];
            const double y = c.b0 * s + c.b1 * st.x1 + c.b2 * st.x2 - c.a1 * st.y1 - c.a2 * st.y2;
            st.x2 = st.x1; st.x1 = s; st.y2 = st.y1; st.y1 = y;
            if (take)
                acc[b + 1] += y * y;
        }
        if (++k >= frameLen)
        {
            const uint64_t w = written.load(std::memory_order_relaxed);
            const size_t o = static_cast<size_t>((w % kCapacity) * kValues);
            const double n = count > 0 ? static_cast<double>(count) : 1.0;
            for (size_t v = 0; v < static_cast<size_t>(kValues); ++v)
            {
                ring[o + v] = static_cast<float>(std::sqrt(acc[v] / n));
                acc[v] = 0.0;
            }
            count = 0;
            k = 0;
            written.store(w + 1, std::memory_order_release);
        }
    }

    // audio thread
    double rate = 0.0;
    int frameLen = 0;
    std::array<Biquad, 3> coefs {};
    std::array<State, 3> state {};
    std::array<double, kValues> acc {};
    int64_t count = 0;
    int k = 0;

    std::array<float, kCapacity * kValues> ring {};
    std::atomic<uint64_t> written { 0 };
    std::atomic<uint64_t> streamBase { 0 };
    std::atomic<double> streamRate { 0.0 };
    std::atomic<int64_t> generationCounter { 0 };
    std::atomic<bool> enabledFlag { false };
    std::atomic<bool> resetPending { false };
    std::atomic<uint32_t> channelMask { 0 };
};

} // namespace strukture::mix
