// Streaming LTC decoder: reference-encoded timecode fed in device-sized blocks
// must decode frame by frame, at every rate, at any polarity or level, through
// noise, and recover after a dropout.
#include "timecode/LtcDecoder.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

using strukture::timecode::LtcDecoder;

namespace {
int failures = 0;

void expect(bool ok, const std::string& what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what.c_str());
    if (!ok) ++failures;
}

struct Run {
    std::vector<LtcDecoder::Frame> frames;
    LtcDecoder::Status status;
};

/** Feed `signal` through the decoder in blocks, collecting every new frame. */
Run feed(LtcDecoder& dec, const std::vector<float>& signal, double sampleRate, int blockSize, double startMs = 1000.0) {
    Run run;
    uint64_t seen = 0;
    double nowMs = startMs;
    for (size_t at = 0; at < signal.size(); at += static_cast<size_t>(blockSize)) {
        const int n = static_cast<int>(std::min<size_t>(static_cast<size_t>(blockSize), signal.size() - at));
        nowMs += 1000.0 * n / sampleRate;
        dec.process(signal.data() + at, n, sampleRate, nowMs);
        if (auto f = dec.latestFrame()) {
            if (f->frameCount != seen) { seen = f->frameCount; run.frames.push_back(*f); }
        }
    }
    run.status = dec.status();
    return run;
}

bool consecutive(const std::vector<LtcDecoder::Frame>& frames, int fpsNominal, bool dropFrame) {
    for (size_t i = 1; i < frames.size(); ++i) {
        const auto& a = frames[i - 1];
        const auto& b = frames[i];
        int f = a.frames + 1, s = a.seconds, m = a.minutes, h = a.hours;
        if (f >= fpsNominal) {
            f = 0; ++s;
            if (s >= 60) { s = 0; ++m; if (m >= 60) { m = 0; h = (h + 1) % 24; } }
            if (dropFrame && s == 0 && m % 10 != 0) f = 2;
        }
        if (b.frames != f || b.seconds != s || b.minutes != m || b.hours != h) {
            std::printf("     break after %s -> %s\n", LtcDecoder::format(a).c_str(), LtcDecoder::format(b).c_str());
            return false;
        }
    }
    return true;
}
}

int main() {
    // 30 fps at 48 kHz, 01:00:12:05 onward, 90 frames, typical device blocks of 480 samples
    {
        LtcDecoder::EncodeOptions o;
        o.sampleRate = 48000.0; o.fps = 30.0; o.hours = 1; o.minutes = 0; o.seconds = 12; o.frames = 5; o.frameCount = 90; o.leadSeconds = 0.25;
        const auto sig = LtcDecoder::encode(o);
        LtcDecoder dec;
        const auto run = feed(dec, sig, 48000.0, 480);
        expect(run.frames.size() >= 79, "30 fps: decodes nearly every frame (" + std::to_string(run.frames.size()) + " of 90; the bootstrap eats the first few)");
        expect(consecutive(run.frames, 30, false), "30 fps: frames arrive in order without gaps");
        expect(!run.frames.empty() && run.frames.front().hours == 1 && run.frames.front().minutes == 0 && run.frames.front().seconds == 12,
               "30 fps: the first decoded frame carries the encoded hour/minute/second");
        expect(std::abs(run.status.measuredFps - 30.0) < 0.05, "30 fps: measured rate " + std::to_string(run.status.measuredFps));
        expect(!run.status.dropFrame, "30 fps: no drop-frame flag");
        expect(run.status.level > 0.3f, "level follows the input");
        expect(run.status.rejectedFrames == 0, "no rejected sync words on a clean signal");
        // the frame end wall clock moves by one frame period per frame
        if (run.frames.size() > 10) {
            const double dt = run.frames[10].receivedAtMs - run.frames[9].receivedAtMs;
            expect(std::abs(dt - 1000.0 / 30.0) < 0.5, "receivedAtMs advances one frame per frame (" + std::to_string(dt) + " ms)");
        }
        // the first frame after a 0.25 s lead ends about 0.25 s + one frame into the stream
        if (!run.frames.empty()) {
            const int skipped = (run.frames.front().seconds - 12) * 30 + run.frames.front().frames - 5;
            const double expectEnd = 0.25 * 48000.0 + (skipped + 1) * 1600.0;
            expect(std::abs(run.frames.front().endSample - expectEnd) < 3.0, "frame end sample is placed on the sync word's last transition");
        }
    }

    // 25 fps at 44.1 kHz, inverted polarity, quiet (-30 dBFS), tiny blocks
    {
        LtcDecoder::EncodeOptions o;
        o.sampleRate = 44100.0; o.fps = 25.0; o.hours = 10; o.minutes = 59; o.seconds = 58; o.frames = 20; o.frameCount = 75; o.invert = true; o.level = 0.03f;
        const auto sig = LtcDecoder::encode(o);
        LtcDecoder dec;
        const auto run = feed(dec, sig, 44100.0, 64);
        expect(run.frames.size() >= 64, "25 fps inverted, quiet, 64-sample blocks: " + std::to_string(run.frames.size()) + " frames");
        expect(consecutive(run.frames, 25, false), "25 fps: consecutive (crosses 11:00:00:00)");
        expect(std::abs(run.status.measuredFps - 25.0) < 0.05, "25 fps: measured " + std::to_string(run.status.measuredFps));
        bool crossed = false;
        for (const auto& f : run.frames) crossed = crossed || (f.hours == 11 && f.minutes == 0 && f.seconds == 0);
        expect(crossed, "25 fps: the hour rollover decodes");
    }

    // 29.97 drop-frame with noise: the flag is set and the minute skip is honoured
    {
        LtcDecoder::EncodeOptions o;
        o.sampleRate = 48000.0; o.fps = 30000.0 / 1001.0; o.dropFrame = true; o.hours = 0; o.minutes = 0; o.seconds = 59; o.frames = 20; o.frameCount = 60; o.noise = 0.15f;
        const auto sig = LtcDecoder::encode(o);
        LtcDecoder dec;
        const auto run = feed(dec, sig, 48000.0, 256);
        expect(run.frames.size() >= 49, "29.97 DF with noise: " + std::to_string(run.frames.size()) + " frames");
        expect(run.status.dropFrame, "29.97 DF: drop-frame flag decoded");
        expect(consecutive(run.frames, 30, true), "29.97 DF: 00:00:59:29 -> 00:01:00:02");
        expect(std::abs(run.status.measuredFps - 29.97) < 0.05, "29.97 DF: measured " + std::to_string(run.status.measuredFps));
    }

    // 24 fps and 23.976 are told apart by the measured rate
    {
        for (const double fps : { 24.0, 24000.0 / 1001.0 }) {
            LtcDecoder::EncodeOptions o;
            o.sampleRate = 48000.0; o.fps = fps; o.frameCount = 120;
            const auto sig = LtcDecoder::encode(o);
            LtcDecoder dec;
            const auto run = feed(dec, sig, 48000.0, 512);
            expect(run.frames.size() >= 100 && std::abs(run.status.measuredFps - fps) < 0.01,
                   "rate " + std::to_string(fps) + " measured as " + std::to_string(run.status.measuredFps));
        }
    }

    // a dropout: silence in the middle, then timecode from a different value — the decoder re-syncs
    {
        LtcDecoder::EncodeOptions a;
        a.sampleRate = 48000.0; a.fps = 30.0; a.hours = 2; a.frameCount = 45;
        LtcDecoder::EncodeOptions b = a;
        b.hours = 3; b.minutes = 30; b.frameCount = 60;
        auto sig = LtcDecoder::encode(a);
        sig.insert(sig.end(), static_cast<size_t>(48000 * 2), 0.0f); // 2 s of nothing
        const auto second = LtcDecoder::encode(b);
        sig.insert(sig.end(), second.begin(), second.end());
        LtcDecoder dec;
        const auto run = feed(dec, sig, 48000.0, 480);
        size_t before = 0, after = 0;
        for (const auto& f : run.frames) { if (f.hours == 2) ++before; if (f.hours == 3 && f.minutes == 30) ++after; }
        expect(before >= 34, "before the dropout: " + std::to_string(before) + " frames of 02:00");
        expect(after >= 49, "after the dropout: " + std::to_string(after) + " frames of 03:30 (re-synced, one frame to confirm the jump)");
        expect(run.status.rejectedFrames <= 2, "the gap produces at most the jump's candidate frame as rejected");
        // audio-time stop clock: after the second burst ends the trailing samples count up from the last frame end
        std::vector<float> tail(48000 / 2, 0.0f);
        const auto tailRun = feed(dec, tail, 48000.0, 480, 9000.0);
        expect(tailRun.status.samplesSinceFrame >= 24000.0 - 1700.0 && tailRun.status.samplesSinceFrame < 24000.0 + 1700.0,
               "samplesSinceFrame counts the audio delivered since the last frame (" + std::to_string(tailRun.status.samplesSinceFrame) + ")");
        expect(tailRun.status.lastBlockAtMs > 9000.0, "lastBlockAtMs follows the newest block");
    }

    // a lone garbage frame in a clean stream (a weak line decodes wrong values that pass the range checks)
    // is dropped, the stream continues; a real jump is accepted after one confirming frame
    {
        LtcDecoder::EncodeOptions a;
        a.sampleRate = 48000.0; a.fps = 30.0; a.hours = 5; a.minutes = 45; a.frameCount = 40;
        LtcDecoder::EncodeOptions junk = a;
        junk.hours = 10; junk.minutes = 8; junk.seconds = 48; junk.frames = 11; junk.frameCount = 1;
        LtcDecoder::EncodeOptions b = a;
        b.seconds = 1; b.frames = 11; b.frameCount = 40; // continues where a stopped (frame 40 of second 0 → 00:01:10 … +1 slot)
        auto sig = LtcDecoder::encode(a);
        const auto j = LtcDecoder::encode(junk);
        sig.insert(sig.end(), j.begin(), j.end());
        const auto second = LtcDecoder::encode(b);
        sig.insert(sig.end(), second.begin(), second.end());
        LtcDecoder dec;
        const auto run = feed(dec, sig, 48000.0, 480);
        bool sawJunk = false; size_t after = 0;
        for (const auto& f : run.frames) { if (f.hours == 10) sawJunk = true; if (f.hours == 5 && f.seconds >= 1) ++after; }
        expect(!sawJunk, "a lone garbage frame is never published");
        expect(after >= 38, "the stream continues past the garbage frame (" + std::to_string(after) + " frames)");
        LtcDecoder::EncodeOptions c = a; c.hours = 7; c.frameCount = 30;
        const auto third = LtcDecoder::encode(c);
        const auto jump = feed(dec, third, 48000.0, 480, 9000.0);
        size_t atSeven = 0; for (const auto& f : jump.frames) if (f.hours == 7) ++atSeven;
        expect(atSeven >= 28, "a real jump lands after one confirming frame (" + std::to_string(atSeven) + " of 30)");
    }

    // a weak feed: every third frame is destroyed — the stream re-syncs on each survivor, no garbage
    {
        LtcDecoder::EncodeOptions o;
        o.sampleRate = 48000.0; o.fps = 30.0; o.hours = 6; o.minutes = 15; o.frameCount = 90;
        auto sig = LtcDecoder::encode(o);
        const size_t spf = 1600;
        for (int k = 2; k < 90; k += 3) for (size_t i = k * spf + 200; i < (k + 1) * spf - 200 && i < sig.size(); ++i) sig[i] = 0.0f;
        LtcDecoder dec;
        const auto run = feed(dec, sig, 48000.0, 480);
        bool clean = true; for (const auto& f : run.frames) clean = clean && f.hours == 6 && f.minutes == 15;
        expect(clean, "a sparse stream publishes only real values");
        expect(run.frames.size() >= 40, "a sparse stream still yields most surviving frames (" + std::to_string(run.frames.size()) + ")");
        expect(run.status.samplesSinceTransition < 2000.0, "the signal counts as present while it switches");
        // a paused generator repeats its last frame: every repeat is accepted
        LtcDecoder::EncodeOptions frozen = o; frozen.frameCount = 1; frozen.seconds = 3; frozen.frames = 0;
        auto rep = LtcDecoder::encode(frozen);
        std::vector<float> loop; for (int k = 0; k < 20; ++k) loop.insert(loop.end(), rep.begin(), rep.begin() + static_cast<std::ptrdiff_t>(spf));
        const auto held = feed(dec, loop, 48000.0, 480, 9000.0);
        size_t repeats = 0; for (const auto& f : held.frames) if (f.seconds == 3 && f.frames == 0) ++repeats;
        expect(repeats >= 15, "a frozen generator's repeated frame is accepted (" + std::to_string(repeats) + ")");
        // silence (an analogue noise floor, not exact zeros): no transitions — the stop clock runs
        std::vector<float> quietFloor(48000);
        uint32_t qs = 11; for (auto& v : quietFloor) { qs = (qs * 1103515245u + 12345u) & 0x7fffffffu; v = (static_cast<float>(qs) / 2147483647.0f - 0.5f) * 0.0002f; }
        const auto quiet = feed(dec, quietFloor, 48000.0, 480, 12000.0);
        expect(quiet.status.samplesSinceTransition > 40000.0, "silence: samplesSinceTransition counts up");
    }

    // audio-clock stamps: blocks delivered in lumps of three (the same wall time) still stamp frames one
    // period apart; a run of exact zeros (an underrun) does not advance the flat-signal clock
    {
        LtcDecoder::EncodeOptions o;
        o.sampleRate = 48000.0; o.fps = 30.0; o.hours = 3; o.frameCount = 90;
        const auto sig = LtcDecoder::encode(o);
        LtcDecoder dec;
        std::vector<LtcDecoder::Frame> frames;
        uint64_t seen = 0;
        double nowMs = 5000.0;
        for (size_t at = 0; at < sig.size(); at += 480 * 3) {
            nowMs += 30.0; // three 10 ms blocks arrive together
            for (int b = 0; b < 3; ++b) {
                const size_t start = at + static_cast<size_t>(b) * 480;
                if (start >= sig.size()) break;
                const int n = static_cast<int>(std::min<size_t>(480, sig.size() - start));
                dec.process(sig.data() + start, n, 48000.0, nowMs);
                if (auto f = dec.latestFrame()) if (f->frameCount != seen) { seen = f->frameCount; frames.push_back(*f); }
            }
        }
        double worst = 0.0;
        for (size_t i = 2; i < frames.size(); ++i) worst = std::max(worst, std::abs((frames[i].receivedAtMs - frames[i - 1].receivedAtMs) - 1000.0 / 30.0));
        expect(frames.size() >= 80 && worst < 1.0, "bursty delivery: frame stamps stay one period apart (worst " + std::to_string(worst) + " ms)");
        std::vector<float> zeros(48000 / 4, 0.0f); // 250 ms of exact zeros
        const auto z = feed(dec, zeros, 48000.0, 480, 9000.0);
        expect(z.status.samplesSinceTransition < 480.0, "exact-zero run does not count as a flat signal (" + std::to_string(z.status.samplesSinceTransition) + ")");
        // ... but a long one is a mute or a stopped digital source: only its first 300 ms are excused
        std::vector<float> longZeros(48000, 0.0f); // one more second of exact zeros (1.25 s in total)
        const auto zz = feed(dec, longZeros, 48000.0, 480, 9500.0);
        expect(zz.status.samplesSinceTransition > 44000.0 && zz.status.samplesSinceTransition < 47000.0,
               "1.25 s of exact zeros counts as 0.95 s of flat signal (" + std::to_string(zz.status.samplesSinceTransition) + ")");
        // analogue silence (a noise floor) does count
        std::vector<float> floor(48000 / 4);
        uint32_t seed = 3; for (auto& v : floor) { seed = (seed * 1103515245u + 12345u) & 0x7fffffffu; v = (static_cast<float>(seed) / 2147483647.0f - 0.5f) * 0.0002f; }
        const auto q = feed(dec, floor, 48000.0, 480, 10000.0);
        expect(q.status.samplesSinceTransition > 55000.0, "a quiet noise floor counts as flat (" + std::to_string(q.status.samplesSinceTransition) + ")");
    }

    // silence / noise only: no frames, no period lock claimed
    {
        std::vector<float> noise(48000 * 2, 0.0f);
        uint32_t seed = 99;
        for (auto& v : noise) { seed = (seed * 1103515245u + 12345u) & 0x7fffffffu; v = (static_cast<float>(seed) / 2147483647.0f - 0.5f) * 0.02f; }
        LtcDecoder dec;
        const auto run = feed(dec, noise, 48000.0, 480);
        expect(run.frames.empty(), "white noise decodes nothing");
        std::vector<float> silence(48000, 0.0f);
        LtcDecoder quiet;
        const auto q = feed(quiet, silence, 48000.0, 480);
        expect(q.frames.empty() && !q.status.periodLocked && q.status.level < 0.001f, "silence: idle, level 0");
    }

    // a sample-rate change mid-stream resets and re-locks at the new rate
    {
        LtcDecoder::EncodeOptions o;
        o.sampleRate = 48000.0; o.fps = 25.0; o.frameCount = 50;
        LtcDecoder dec;
        feed(dec, LtcDecoder::encode(o), 48000.0, 480);
        o.sampleRate = 96000.0; o.hours = 5;
        const auto run = feed(dec, LtcDecoder::encode(o), 96000.0, 960);
        size_t at96 = 0;
        for (const auto& f : run.frames) if (f.hours == 5) ++at96;
        expect(at96 >= 40 && std::abs(run.status.sampleRate - 96000.0) < 1.0, "re-locks after the sample rate changes (" + std::to_string(at96) + " frames at 96 kHz)");
    }

    expect(LtcDecoder::format(LtcDecoder::Frame { 1, 2, 3, 4, false }) == "01:02:03:04", "format NDF");
    expect(LtcDecoder::format(LtcDecoder::Frame { 1, 2, 3, 4, true }) == "01:02:03;04", "format DF");

    std::printf("%s\n", failures == 0 ? "all LTC decoder checks passed" : "LTC decoder checks FAILED");
    return failures == 0 ? 0 : 1;
}
