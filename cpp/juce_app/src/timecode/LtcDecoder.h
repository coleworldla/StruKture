// LtcDecoder.h — streaming SMPTE LTC (linear timecode) decoder for a live
// audio input.
//
// LTC is biphase-mark coded: every bit period starts with a level transition
// and a '1' bit has a second transition in the middle. A frame is 80 bits —
// BCD fields LSB-first, closed by the sync word 0011 1111 1111 1101. Polarity
// and level do not matter, only transition timing does, so a -20 dBFS line
// feed and a hot +4 dBu return decode the same.
//
// The decoder is the C++ counterpart of frontend/src/engine/ltc.ts (which
// reads LTC out of a client's stereo file). This one is fed block by block
// from the audio thread: it never allocates after construction, never blocks,
// and publishes the latest frame through a try-lock so the timecode manager
// can read it from its own timer thread.
//
// Pure C++17 (no JUCE) so every target that compiles the realtime analyzer
// can include it without new dependencies.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace strukture::timecode {

class LtcDecoder {
public:
    struct Frame {
        int hours = 0;
        int minutes = 0;
        int seconds = 0;
        int frames = 0;
        bool dropFrame = false;
        /** frame rate measured from the frame boundaries (EMA); the bit period's estimate until two frames decode in a row */
        double measuredFps = 0.0;
        /** wall clock of the frame's end — the last transition of its sync word */
        double receivedAtMs = 0.0;
        /** valid frames since reset (1-based) */
        uint64_t frameCount = 0;
        /** stream position (samples since reset, fractional) of the frame's end */
        double endSample = 0.0;
        double bitPeriodSamples = 0.0;
    };

    struct Status {
        double sampleRate = 0.0;
        uint64_t frameCount = 0;
        /** sync words whose fields were out of range or did not continue the previous frame (noise, wrong speed) */
        uint64_t rejectedFrames = 0;
        double lastFrameAtMs = 0.0;
        double bitPeriodSamples = 0.0;
        double measuredFps = 0.0;
        bool dropFrame = false;
        /** recent peak of the high-passed input, 0..1 — a VU for the panel */
        float level = 0.0f;
        /** a bit period has been found (from the interval statistics or a decoded frame) */
        bool periodLocked = false;
        /** audio delivered since the last decoded frame ended (samples): the stop detector's clock — bursty delivery cannot fake a stop */
        double samplesSinceFrame = 0.0;
        /** wall clock of the last processed block (0 = nothing processed since reset) */
        double lastBlockAtMs = 0.0;
        /** audio delivered since the last level transition (samples): a generator that stops goes flat — this is the stop detector */
        double samplesSinceTransition = 0.0;
    };

    static constexpr int kIntervalRing = 256;
    static constexpr uint16_t kSyncWord = 0xBFFC; // 0011 1111 1111 1101 packed LSB-first

    LtcDecoder() { reset(0.0); }

    /** Forget everything; `sampleRate` 0 = take it from the first processed block. */
    void reset(double sampleRate) {
        sr = sampleRate;
        peakDecay = sr > 0.0 ? static_cast<float>(std::exp(-1.0 / (0.05 * sr))) : 0.999f;
        px = py = prevY = 0.0f;
        peak = 0.0f;
        state = 0;
        streamPos = 0;
        lastTransitionPos = 0.0;
        haveTransition = false;
        ring.fill(0.0f);
        ringCount = 0;
        ringHead = 0;
        period = 0.0;
        periodKnown = false;
        intervalsSinceFrame = 0;
        pendingHalf = false;
        pendingHalfLen = 0.0;
        data = 0;
        sync = 0;
        bitsSinceReset = 0;
        bitsSinceFrame = 0;
        lastFrameEnd = 0.0;
        haveFrameEnd = false;
        fpsEma = 0.0;
        frameCount = 0;
        rejected = 0;
        lastFrameAtMs = 0.0;
        lastBlockMs = 0.0;
        lastDropFrame = false;
        haveAnchor = false;
        anchorMs = 0.0;
        windowMin = 0.0;
        windowStartMs = 0.0;
        zeroRun = 0;
        zerosSinceTransition = 0.0;
        haveAccepted = false;
        acceptedIdx = 0;
        acceptedEnd = 0.0;
        haveCandidate = false;
        candidateIdx = 0;
        candidateEnd = 0.0;
        latest.reset();
        std::lock_guard<std::mutex> lock(publishMutex);
        publishedFrame.reset();
        publishedStatus = Status {};
        publishedStatus.sampleRate = sr;
    }

    /**
     * Audio thread. `blockEndMs` is the wall clock when the last sample of this
     * block was captured (the callback time is close enough; device latency is
     * a constant the show can trim).
     */
    void process(const float* samples, int numSamples, double sampleRate, double blockEndMs) {
        if (samples == nullptr || numSamples <= 0) return;
        if (sampleRate > 1000.0 && std::abs(sampleRate - sr) > 0.5) reset(sampleRate);
        if (sr <= 0.0) return;
        const double blockStartPos = static_cast<double>(streamPos);
        // Audio-clock timestamps. Blocks arrive late and in lumps (DirectSound hands over several at
        // once), so the wall clock at a block's end is a poor stamp for the frames inside it. Sample 0
        // is anchored to the EARLIEST wall time any block has implied (a block can arrive late, never
        // early) and every frame is stamped from its sample position; the anchor slews up slowly
        // (4 ms per 2 s at most) so a capture clock that runs slow does not drift the stamps.
        {
            const double implied = blockEndMs - 1000.0 * static_cast<double>(streamPos + numSamples) / sr;
            if (!haveAnchor) { anchorMs = implied; windowMin = implied; windowStartMs = blockEndMs; haveAnchor = true; }
            else {
                if (implied < anchorMs) anchorMs = implied;
                if (implied < windowMin) windowMin = implied;
                if (blockEndMs - windowStartMs > 2000.0) {
                    if (windowMin > anchorMs) anchorMs += std::min(4.0, windowMin - anchorMs);
                    windowMin = implied;
                    windowStartMs = blockEndMs;
                }
            }
        }
        const double blockStartMs = anchorMs + 1000.0 * blockStartPos / sr;
        const float a = 0.995f; // one-pole high-pass: removes DC / rumble, keeps the 1-2.4 kHz LTC content
        for (int i = 0; i < numSamples; ++i) {
            float x = samples[i];
            if (!std::isfinite(x)) x = 0.0f;
            // exact digital zeros are an underrun or a mute, not a generator that stopped: a run of them
            // (5 ms or more) is left out of the flat-signal clock
            if (x == 0.0f) { ++zeroRun; }
            else { if (zeroRun >= kZeroRunMin) zerosSinceTransition += static_cast<double>(std::min(zeroRun, kZeroRunMax)); zeroRun = 0; }
            const float y = a * (py + x - px);
            px = x;
            py = y;
            const float mag = std::abs(y);
            peak = mag > peak ? mag : peak * peakDecay;
            const float th = std::max(peak * 0.15f, 0.0005f); // -66 dBFS floor: an open input's noise is below it, a weak line feed above
            if (state == 0) {
                if (mag > th) state = y > 0.0f ? 1 : -1;
                prevY = y;
                continue;
            }
            if ((state > 0 && y < -th) || (state < 0 && y > th)) {
                state = -state;
                // linear interpolation of the zero crossing between i-1 and i
                const float y0 = prevY;
                const float frac = y0 != y ? y0 / (y0 - y) : 0.0f;
                const double pos = blockStartPos + static_cast<double>(i - 1) + std::clamp(frac, 0.0f, 1.0f);
                onTransition(pos, blockStartPos, blockStartMs);
            }
            prevY = y;
        }
        streamPos += numSamples;
        lastBlockMs = blockEndMs;
        publish();
    }

    /** Any thread: the newest valid frame (empty until one decoded since reset). */
    std::optional<Frame> latestFrame() const {
        std::lock_guard<std::mutex> lock(publishMutex);
        return publishedFrame;
    }

    /** Any thread. */
    Status status() const {
        std::lock_guard<std::mutex> lock(publishMutex);
        return publishedStatus;
    }

    /** "HH:MM:SS:FF" (';' before the frames for drop-frame). */
    static std::string format(const Frame& f) {
        char buf[16] {};
        std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d%c%02d", f.hours, f.minutes, f.seconds, f.dropFrame ? ';' : ':', f.frames);
        return buf;
    }

    /**
     * Reference LTC encoder for tests and fixtures (mirrors encodeLtc in
     * frontend/src/engine/ltc.ts): biphase mark, 80 bits per frame, LSB-first
     * BCD fields, sync word. Not used at runtime.
     */
    struct EncodeOptions {
        double sampleRate = 48000.0;
        double fps = 30.0;
        bool dropFrame = false;
        int hours = 0, minutes = 0, seconds = 0, frames = 0;
        int frameCount = 30;
        double leadSeconds = 0.0;
        float level = 0.7f;
        bool invert = false;
        float noise = 0.0f;
    };

    static std::vector<float> encode(const EncodeOptions& o) {
        const double bitLen = o.sampleRate / (o.fps * 80.0);
        const int lead = static_cast<int>(std::lround(o.leadSeconds * o.sampleRate));
        const size_t total = static_cast<size_t>(lead) + static_cast<size_t>(std::ceil(o.frameCount * 80.0 * bitLen)) + 10;
        std::vector<float> out(total, 0.0f);
        int h = o.hours, m = o.minutes, s = o.seconds, f = o.frames;
        float lvl = o.invert ? -o.level : o.level;
        double pos = lead;
        const auto setBits = [](std::array<int, 80>& bits, int at, int v, int n) {
            for (int i = 0; i < n; ++i) bits[static_cast<size_t>(at + i)] = (v >> i) & 1;
        };
        static const int SYNC[16] = { 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1 };
        for (int k = 0; k < o.frameCount; ++k) {
            std::array<int, 80> bits {};
            setBits(bits, 0, f % 10, 4); setBits(bits, 8, f / 10, 2); bits[10] = o.dropFrame ? 1 : 0;
            setBits(bits, 16, s % 10, 4); setBits(bits, 24, s / 10, 3);
            setBits(bits, 32, m % 10, 4); setBits(bits, 40, m / 10, 3);
            setBits(bits, 48, h % 10, 4); setBits(bits, 56, h / 10, 2);
            for (int i = 0; i < 16; ++i) bits[static_cast<size_t>(64 + i)] = SYNC[i];
            for (int b = 0; b < 80; ++b) {
                const double bStart = pos;
                const double bEnd = pos + bitLen;
                lvl = -lvl;
                const double mid = bStart + bitLen / 2.0;
                for (long i = std::lround(bStart); i < std::lround(bEnd) && static_cast<size_t>(i) < total; ++i)
                    out[static_cast<size_t>(i)] = bits[static_cast<size_t>(b)] == 1 && i >= std::lround(mid) ? -lvl : lvl;
                if (bits[static_cast<size_t>(b)] == 1) lvl = -lvl;
                pos = bEnd;
            }
            ++f;
            const int nom = static_cast<int>(std::lround(o.fps));
            if (f >= nom) {
                f = 0; ++s;
                if (s >= 60) { s = 0; ++m; if (m >= 60) { m = 0; h = (h + 1) % 24; } }
                // drop-frame: frames 0 and 1 are skipped at the top of every minute except each tenth
                if (o.dropFrame && s == 0 && m % 10 != 0) f = 2;
            }
        }
        if (o.noise > 0.0f) {
            uint32_t seed = 7;
            for (auto& v : out) {
                seed = (seed * 1103515245u + 12345u) & 0x7fffffffu;
                v += (static_cast<float>(seed) / 2147483647.0f - 0.5f) * o.noise;
            }
        }
        return out;
    }

private:
    void onTransition(double pos, double blockStartPos, double blockStartMs) {
        if (!haveTransition) { haveTransition = true; lastTransitionPos = pos; return; }
        const double d = pos - lastTransitionPos;
        lastTransitionPos = pos;
        zerosSinceTransition = 0;
        zeroRun = 0;
        if (d <= 0.0) return;
        ring[static_cast<size_t>(ringHead)] = static_cast<float>(d);
        ringHead = (ringHead + 1) % kIntervalRing;
        if (ringCount < kIntervalRing) ++ringCount;
        ++intervalsSinceFrame;

        if ((!periodKnown || intervalsSinceFrame > 2 * kIntervalRing) && ringCount == kIntervalRing) {
            estimatePeriodFromRing();
            intervalsSinceFrame = 0;
            if (!periodKnown) return;
        }
        if (!periodKnown) return;

        const double T = period;
        const double thr = 0.75 * T;
        const bool tracking = bitsSinceFrame < 200; // only let clean data steer the period
        if (d < thr) {
            if (pendingHalf) {
                // two half periods = a '1'
                pendingHalf = false;
                if (tracking) period += 0.01 * ((pendingHalfLen + d) - period);
                pushBit(1, pos, blockStartPos, blockStartMs);
            } else {
                pendingHalf = true;
                pendingHalfLen = d;
            }
            return;
        }
        // a full period (or longer): a lone pending half re-aligns and is dropped
        pendingHalf = false;
        if (d < 1.6 * T) {
            if (tracking) period += 0.01 * (d - period);
            pushBit(0, pos, blockStartPos, blockStartMs);
        } else {
            // dropout / gap: the bit stream is broken, wait for a fresh sync word
            bitsSinceReset = 0;
            data = 0;
            sync = 0;
        }
    }

    void estimatePeriodFromRing() {
        std::array<float, kIntervalRing> sorted = ring;
        std::sort(sorted.begin(), sorted.end());
        const float p5 = sorted[static_cast<size_t>(kIntervalRing / 20)];
        if (!(p5 > 0.0f)) return;
        double sShort = 0.0, sLong = 0.0;
        int nShort = 0, nLong = 0;
        for (const float d : ring) {
            if (d < 1.5f * p5) { sShort += d; ++nShort; }
            else if (d < 3.0f * p5) { sLong += d; ++nLong; }
        }
        const double T = nLong > 0 ? sLong / nLong : (nShort > 0 ? 2.0 * sShort / nShort : 0.0);
        // plausible LTC: 80 bits per frame at 10-70 fps (shuttle included)
        const double fps = T > 0.0 ? sr / (80.0 * T) : 0.0;
        if (!(T > 1.0) || fps < 10.0 || fps > 70.0) { periodKnown = false; return; }
        period = T;
        periodKnown = true;
        bitsSinceReset = 0;
        data = 0;
        sync = 0;
        pendingHalf = false;
    }

    void pushBit(int bit, double bitEndPos, double blockStartPos, double blockStartMs) {
        // shift right so that, once 80 bits are in, the first received bit sits at position 0
        const uint64_t carry = sync & 1u;
        sync = static_cast<uint16_t>((sync >> 1) | (static_cast<uint16_t>(bit) << 15));
        data = (data >> 1) | (carry << 63);
        ++bitsSinceReset;
        ++bitsSinceFrame;
        if (bitsSinceReset < 80 || sync != kSyncWord) return;

        const auto bcd = [this](int at, int n) { return static_cast<int>((data >> at) & ((1ull << n) - 1ull)); };
        Frame f;
        f.frames = bcd(0, 4) + 10 * bcd(8, 2);
        f.dropFrame = ((data >> 10) & 1ull) != 0;
        f.seconds = bcd(16, 4) + 10 * bcd(24, 3);
        f.minutes = bcd(32, 4) + 10 * bcd(40, 3);
        f.hours = bcd(48, 4) + 10 * bcd(56, 2);
        // BCD: every units digit must be decimal, every field in range
        if (bcd(0, 4) > 9 || bcd(16, 4) > 9 || bcd(32, 4) > 9 || bcd(48, 4) > 9) { ++rejected; return; }
        if (f.frames >= 60 || f.seconds >= 60 || f.minutes >= 60 || f.hours >= 24) { ++rejected; return; }
        // Continuity, judged against the audio that elapsed: a frame is plausible when its value is
        // within two frames of "last accepted value + frames of audio since then" — so any number of
        // missed frames re-syncs at once on a weak feed, a frozen generator (same value again) is
        // fine, and a garbage value that passed the range checks is not. A value that does not fit
        // becomes a candidate and is accepted when the next frame continues IT — a real jump costs
        // one frame, garbage costs nothing.
        {
            const double fpsNow = fpsEma > 1.0 ? fpsEma : (periodKnown ? sr / (80.0 * period) : 30.0);
            const int nominal = static_cast<int>(std::lround(fpsNow));
            const double spf = sr / fpsNow;
            const int64_t idx = ((static_cast<int64_t>(f.hours) * 60 + f.minutes) * 60 + f.seconds) * std::max(1, nominal) + f.frames;
            const auto fits = [&](bool have, int64_t fromIdx, double fromEnd) {
                if (!have) return false;
                if (idx == fromIdx) return true; // a paused generator repeats its frame
                const double elapsedFrames = (bitEndPos - fromEnd) / spf;
                return std::abs(static_cast<double>(idx - fromIdx) - elapsedFrames) <= 2.0 && idx > fromIdx;
            };
            if (fits(haveAccepted, acceptedIdx, acceptedEnd)) {
                if (haveCandidate) ++rejected;   // the lone value in between was garbage
            } else if (fits(haveCandidate, candidateIdx, candidateEnd)) {
                // a jump (or the first lock) confirmed by its second frame
            } else {
                if (haveCandidate) ++rejected;   // a candidate nobody continued
                haveCandidate = true;
                candidateIdx = idx;
                candidateEnd = bitEndPos;
                return;
            }
            haveAccepted = true;
            acceptedIdx = idx;
            acceptedEnd = bitEndPos;
            haveCandidate = false;
        }

        // frame rate from consecutive frame ends (exactly 80 bits apart)
        if (haveFrameEnd && bitsSinceFrame == 80) {
            const double fps = sr / (bitEndPos - lastFrameEnd);
            fpsEma = fpsEma > 0.0 ? fpsEma + 0.02 * (fps - fpsEma) : fps;
        } else if (!haveFrameEnd) {
            fpsEma = sr / (80.0 * period);
        }
        lastFrameEnd = bitEndPos;
        haveFrameEnd = true;
        bitsSinceFrame = 0;
        intervalsSinceFrame = 0;

        f.measuredFps = fpsEma;
        f.receivedAtMs = anchorMs + 1000.0 * bitEndPos / sr; // audio clock, not the block's arrival
        f.frameCount = ++frameCount;
        f.endSample = bitEndPos;
        f.bitPeriodSamples = period;
        lastFrameAtMs = f.receivedAtMs;
        lastDropFrame = f.dropFrame;
        latest = f;
    }

    void publish() {
        // try-lock: the audio thread never waits; a contended block is published with the next one
        if (!publishMutex.try_lock()) return;
        publishedFrame = latest;
        publishedStatus.sampleRate = sr;
        publishedStatus.frameCount = frameCount;
        publishedStatus.rejectedFrames = rejected;
        publishedStatus.lastFrameAtMs = lastFrameAtMs;
        publishedStatus.bitPeriodSamples = periodKnown ? period : 0.0;
        publishedStatus.measuredFps = fpsEma;
        publishedStatus.dropFrame = lastDropFrame;
        publishedStatus.level = std::clamp(peak, 0.0f, 1.0f);
        publishedStatus.periodLocked = periodKnown;
        publishedStatus.samplesSinceFrame = haveFrameEnd ? std::max(0.0, static_cast<double>(streamPos) - lastFrameEnd) : 0.0;
        publishedStatus.lastBlockAtMs = lastBlockMs;
        {
            const double zeros = zerosSinceTransition + (zeroRun >= kZeroRunMin ? static_cast<double>(std::min(zeroRun, kZeroRunMax)) : 0.0);
            const double since = haveTransition ? static_cast<double>(streamPos) - lastTransitionPos : static_cast<double>(streamPos);
            publishedStatus.samplesSinceTransition = std::max(0.0, since - zeros);
        }
        publishMutex.unlock();
    }

    // audio-thread state
    double sr = 0.0;
    float peakDecay = 0.999f;
    float px = 0.0f, py = 0.0f, prevY = 0.0f;
    float peak = 0.0f;
    int state = 0;
    int64_t streamPos = 0;
    double lastTransitionPos = 0.0;
    bool haveTransition = false;
    std::array<float, kIntervalRing> ring {};
    int ringCount = 0;
    int ringHead = 0;
    double period = 0.0;
    bool periodKnown = false;
    int intervalsSinceFrame = 0;
    bool pendingHalf = false;
    double pendingHalfLen = 0.0;
    uint64_t data = 0;
    uint16_t sync = 0;
    int bitsSinceReset = 0;
    int bitsSinceFrame = 0;
    double lastFrameEnd = 0.0;
    bool haveFrameEnd = false;
    double fpsEma = 0.0;
    uint64_t frameCount = 0;
    uint64_t rejected = 0;
    double lastFrameAtMs = 0.0;
    double lastBlockMs = 0.0;
    bool lastDropFrame = false;
    bool haveAnchor = false;
    double anchorMs = 0.0;
    double windowMin = 0.0;
    double windowStartMs = 0.0;
    static constexpr int64_t kZeroRunMin = 240; // 5 ms at 48 kHz
    /** an exact-zero run longer than this is a mute or a stopped digital source, not an underrun:
     *  only its first 300 ms are left out of the flat-signal clock, so a generator that goes digitally
     *  silent between tracks reads as stopped ~0.4 s later instead of freewheeling until starvation */
    static constexpr int64_t kZeroRunMax = 14400; // 300 ms at 48 kHz
    int64_t zeroRun = 0;
    double zerosSinceTransition = 0.0;
    bool haveAccepted = false;
    int64_t acceptedIdx = 0;
    double acceptedEnd = 0.0;
    bool haveCandidate = false;
    int64_t candidateIdx = 0;
    double candidateEnd = 0.0;
    std::optional<Frame> latest;

    // shared with readers
    mutable std::mutex publishMutex;
    std::optional<Frame> publishedFrame;
    Status publishedStatus;
};

/** Live status of whatever captures the LTC audio (the realtime analyzer). */
struct LtcInputStatus {
    bool captureActive = false;
    std::string deviceName;
    int inputChannels = 0;
    /** 0-based channel the decoder listens to, -1 = off; in auto mode the input that decodes frames (-1 until one does) */
    int channel = -1;
    /** every capture input is decoded and the one with frames wins */
    bool autoChannel = false;
    /** recent signal level per capture input (0..1), as many as are decoded */
    std::vector<float> channelLevels;
    LtcDecoder::Status decoder;
};

constexpr int kLtcAutoChannel = -2;
constexpr int kLtcMaxAutoChannels = 8;

/** What the timecode manager needs from the audio capture that hosts the decoder. */
class LtcInputSource {
public:
    virtual ~LtcInputSource() = default;
    /** 0-based capture channel to decode, -1 = off (no CPU spent), kLtcAutoChannel = every input, the one with frames wins. */
    virtual void setLtcChannel(int zeroBasedChannel) = 0;
    virtual std::optional<LtcDecoder::Frame> latestLtcFrame() const = 0;
    virtual LtcInputStatus ltcInputStatus() const = 0;
};

} // namespace strukture::timecode
