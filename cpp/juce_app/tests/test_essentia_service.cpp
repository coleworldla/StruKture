// ESSENTIA service: capture blocks reach the worker and come back as features, settings rebuild the
// analysis, LIVE stops itself when nobody asks, and a SONG job turns a song file into essentia.json.
#include "EssentiaService.h"

#include <juce_audio_formats/juce_audio_formats.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <thread>

using namespace juce;
using strukture::ess::EssentiaService;

namespace {
int failures = 0;
constexpr double kPi = 3.14159265358979323846;

void expect(bool ok, const String& what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what.toRawUTF8());
    if (!ok) ++failures;
}

void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

// feed `seconds` of a signal in 480-sample stereo blocks, as a capture does
template <typename F>
void feed(EssentiaService& s, double seconds, double sr, F signal, double t0 = 0) {
    const int block = 480;
    std::vector<float> l(block), r(block);
    const float* ch[2] = { l.data(), r.data() };
    const int blocks = static_cast<int>(seconds * sr / block);
    for (int b = 0; b < blocks; ++b) {
        for (int i = 0; i < block; ++i) {
            const double t = t0 + (b * block + i) / sr;
            l[static_cast<size_t>(i)] = r[static_cast<size_t>(i)] = static_cast<float>(signal(t));
        }
        s.feedForTests(ch, 2, block, sr);
        if (b % 20 == 0) s.live(var());   // the UI keeps asking
        if (b % 100 == 0) sleepMs(1);
    }
}

var waitForFrames(EssentiaService& s, int64 atLeast) {
    var r;
    for (int i = 0; i < 300; ++i) {
        r = s.live(var());
        if (static_cast<int64>(r["frames"]) >= atLeast) break;
        sleepMs(10);
    }
    return r;
}

double click(double t, double bpm) {
    const double period = 60.0 / bpm;
    const double k = std::fmod(t, period);
    return k < 0.05 ? 0.6 * std::sin(2 * kPi * 70 * k) * std::exp(-k / 0.015) : 0.0;
}

File writeWav(const File& f, double seconds, double sr, double bpm) {
    WavAudioFormat wav;
    f.deleteFile();
    std::unique_ptr<OutputStream> out(f.createOutputStream().release());
    std::unique_ptr<AudioFormatWriter> w(wav.createWriterFor(out.get(), sr, 2, 16, {}, 0));
    out.release();
    AudioBuffer<float> buf(2, static_cast<int>(seconds * sr));
    for (int i = 0; i < buf.getNumSamples(); ++i) {
        const double t = i / sr;
        const float v = static_cast<float>(click(t, bpm) + 0.1 * std::sin(2 * kPi * 220 * t));
        buf.setSample(0, i, v);
        buf.setSample(1, i, v * 0.9f);
    }
    w->writeFromAudioSampleBuffer(buf, 0, buf.getNumSamples());
    return f;
}
} // namespace

int main() {
    std::setvbuf(stdout, nullptr, _IONBF, 0);
    if (!strukture::ess::available()) {
        std::printf("skipped: built without Essentia\n");
        return 0;
    }
    NativeRealtimeAudioAnalyzer capture;
    EssentiaService s(capture);

    // ---- LIVE
    auto r = s.live(var());
    expect(static_cast<bool>(r["available"]) && !static_cast<bool>(r["enabled"]), "available, off until asked");
    // a var keeps its object alive: one built per call would be freed after the first
    auto* onObj = new DynamicObject();
    onObj->setProperty("enable", true);
    const var on(onObj);
    r = s.live(on);
    expect(static_cast<bool>(r["ok"]) && static_cast<bool>(r["enabled"]), "enable starts it");
    const double sr = 48000;
    feed(s, 1.5, sr, [](double t) { return 0.4 * std::sin(2 * kPi * 440 * t); });
    r = waitForFrames(s, 130);
    expect(static_cast<double>(r["sampleRate"]) == sr && static_cast<int>(r["hopSize"]) == 512, "the worker runs at the capture's rate");
    expect(static_cast<int64>(r["frames"]) >= 130, "frames come back (" + r["frames"].toString() + ")");
    expect(static_cast<bool>(r["hearing"]), "it says it hears the capture");
    const auto frame = r["frame"];
    expect(std::abs(static_cast<double>(frame["pitch"]) - 440.0) < 3.0, "the latest frame's pitch is 440 Hz (" + frame["pitch"].toString() + ")");
    expect(frame["spectrum"].size() == strukture::ess::kSpectrumBands && frame["chroma"].size() == 12, "spectrum and chroma arrays");
    expect(static_cast<int64>(r["dropped"]) == 0, "nothing dropped");

    const int64 onsetsBefore = static_cast<int64>(r["onsets"]);
    feed(s, 4.0, sr, [](double t) { return click(t, 120.0); }, 1.5);
    r = waitForFrames(s, static_cast<int64>(r["frames"]) + 370);
    const int64 heard = static_cast<int64>(r["onsets"]) - onsetsBefore;
    expect(heard >= 6 && heard <= 10, "onsets counted, none missed between polls (" + String(heard) + " in 4 s at 120 BPM)");

    const int64 gen = static_cast<int64>(r["generation"]);
    auto* change = new DynamicObject();
    auto* st = new DynamicObject();
    st->setProperty("onsetMethod", "complex");
    st->setProperty("keyProfile", "edma");
    st->setProperty("bpmMin", 100);
    st->setProperty("bpmMax", 105);
    change->setProperty("settings", var(st));
    s.live(var(change));
    feed(s, 0.3, sr, [](double t) { return 0.2 * std::sin(2 * kPi * 330 * t); });
    r = waitForFrames(s, static_cast<int64>(r["frames"]) + 10);
    expect(static_cast<int64>(r["generation"]) > gen, "new settings rebuild the analysis");
    expect(r["settings"]["onsetMethod"].toString() == "complex" && r["settings"]["keyProfile"].toString() == "edma", "settings kept");
    expect(static_cast<int>(r["settings"]["bpmMax"]) == 120, "a tempo range under 20 BPM widens to 20");
    auto* bad = new DynamicObject();
    auto* badSettings = new DynamicObject();
    badSettings->setProperty("onsetMethod", "nonsense");
    bad->setProperty("settings", var(badSettings));
    expect(s.live(var(bad))["settings"]["onsetMethod"].toString() == "complex", "an unknown method is ignored");

    s.setIdleTimeoutForTests(150);
    sleepMs(500);
    // read without the poll that would keep it alive: a fresh service-level read still counts as a poll,
    // so the check is that the worker stopped while nobody asked
    r = s.live(var());
    expect(!static_cast<bool>(r["enabled"]), "unasked for 150 ms, LIVE stops itself");
    s.setIdleTimeoutForTests(5000);
    r = s.live(on);
    expect(static_cast<bool>(r["enabled"]) && static_cast<int64>(r["frames"]) == 0, "and starts again, from nothing");
    auto* off = new DynamicObject();
    off->setProperty("enable", false);
    expect(!static_cast<bool>(s.live(var(off))["enabled"]), "enable false stops it");

    // ---- the real capture path: the analyzer's own callback (processCapturedBlock) through setCaptureTap
    {
        NativeRealtimeAudioAnalyzer cap;
        EssentiaService live(cap);
        const auto block = [&](double hz, int64 start) {
            std::vector<std::vector<float>> ch(2, std::vector<float>(512));
            for (int i = 0; i < 512; ++i)
                ch[0][static_cast<size_t>(i)] = ch[1][static_cast<size_t>(i)] = static_cast<float>(0.3 * std::sin(2 * kPi * hz * static_cast<double>(start + i) / sr));
            cap.processTestCapturedChannels(ch, sr);
        };
        r = live.live(on);
        int64 at = 0;
        for (int b = 0; b < 150; ++b, at += 512) { block(330.0, at); if (b % 20 == 0) live.live(var()); }
        r = waitForFrames(live, 140);
        expect(static_cast<int64>(r["frames"]) >= 140, "audio through the capture's own callback reaches Essentia (" + r["frames"].toString() + " frames)");
        expect(std::abs(static_cast<double>(r["frame"]["pitch"]) - 330.0) < 3.0, "and reads its pitch (" + r["frame"]["pitch"].toString() + " Hz)");
        auto* stopObj = new DynamicObject();
        stopObj->setProperty("enable", false);
        const var stop(stopObj);
        live.live(stop);
        const int64 framesAfterStop = static_cast<int64>(live.live(var())["frames"]);
        for (int b = 0; b < 50; ++b, at += 512) block(330.0, at);
        sleepMs(50);
        expect(static_cast<int64>(live.live(var())["frames"]) == framesAfterStop, "LISTEN off: the capture runs on, Essentia hears nothing");

        // LISTEN switched on and off fast while the capture streams on another thread: no crash, no hang
        std::atomic<bool> streaming { true };
        std::thread feeder([&] { int64 pos = 0; while (streaming.load()) { block(220.0, pos); pos += 512; } });
        const auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < 40; ++i) { live.live(on); sleepMs(3); live.live(stop); }
        live.live(on);
        sleepMs(200);
        r = live.live(var());
        streaming = false;
        feeder.join();
        const double took = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        expect(static_cast<bool>(r["enabled"]) && static_cast<int64>(r["frames"]) > 0, "40 quick LISTEN on / off while audio streams, then it runs");
        expect(took < 5.0, "and no switch waited on the audio thread (" + String(took, 2) + " s)");
        {
            // a service going away while the capture still runs takes its tap with it
            EssentiaService gone(cap);
            gone.live(on);
            for (int b = 0; b < 10; ++b, at += 512) block(440.0, at);
        }
        for (int b = 0; b < 10; ++b, at += 512) block(440.0, at);
        expect(true, "the capture runs on after a listening service is destroyed");
    }

    // ---- SONG
    const auto dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture_essentia_test");
    dir.deleteRecursively();
    dir.createDirectory();
    const auto wav = writeWav(dir.getChildFile("song.wav"), 20.0, 44100, 120.0);
    const auto out = dir.getChildFile("Songs").getChildFile("essentia.json");
    auto* job = new DynamicObject();
    job->setProperty("path", wav.getFullPathName());
    job->setProperty("out", out.getFullPathName());
    job->setProperty("tag", "sha-123");
    r = s.songStart(var(job));
    expect(static_cast<bool>(r["ok"]), "a song job starts");
    const auto id = r["jobId"].toString();
    var status;
    for (int i = 0; i < 600; ++i) {
        status = s.songStatus(id);
        if (status["state"].toString() != "running") break;
        sleepMs(20);
    }
    expect(status["state"].toString() == "done", "and finishes (" + status["state"].toString() + " " + status["error"].toString() + ")");
    const auto sum = status["summary"];
    expect(std::abs(static_cast<double>(sum["bpm"]) - 120.0) < 2.0, "summary: 120 BPM (" + sum["bpm"].toString() + ")");
    expect(out.existsAsFile() && !out.getSiblingFile("essentia.json.part").exists(), "essentia.json written, no part file left");
    const auto json = JSON::parse(out.loadFileAsString());
    expect(json["format"].toString() == "strukture-essentia" && json["tag"].toString() == "sha-123", "the file says what it is and whose");
    expect(json["beats"].size() >= 36 && json["beats"].size() <= 42, "beats in the file (" + String(json["beats"].size()) + ")");
    const auto curves = json["curves"];
    bool consistent = curves["names"].size() == curves["values"].size() && curves["names"].size() > 20;
    for (int c = 0; c < curves["values"].size(); ++c)
        consistent = consistent && curves["values"][c].size() == curves["values"][0].size();
    expect(consistent, "curves: names and values agree (" + String(curves["names"].size()) + ")");
    expect(std::abs(static_cast<double>(curves["fps"]) - 21.533) < 0.01, "at 21.5 frames a second");
    std::printf("note: essentia.json for 20 s is %lld bytes\n", static_cast<long long>(out.getSize()));

    // a song with timecode on the right: the left side alone (written as two channels, the right one silent)
    std::vector<std::vector<float>> decoded;
    double decodedRate = 0;
    String decodeError;
    expect(EssentiaService::decode(wav, decoded, decodedRate, decodeError, "left") && decoded.size() == 1 && decodedRate == 44100,
           "channel left: one channel, the left one");
    expect(EssentiaService::decode(wav, decoded, decodedRate, decodeError) && decoded.size() == 2, "stereo: both");
    expect(json["source"]["channel"].toString() == "stereo", "the file says which channel was analysed");

    auto* missing = new DynamicObject();
    missing->setProperty("path", dir.getChildFile("nope.wav").getFullPathName());
    missing->setProperty("out", out.getFullPathName());
    expect(!static_cast<bool>(s.songStart(var(missing))["ok"]), "no file, no job");
    auto* badOut = new DynamicObject();
    badOut->setProperty("path", wav.getFullPathName());
    badOut->setProperty("out", "relative/essentia.json");
    expect(!static_cast<bool>(s.songStart(var(badOut))["ok"]), "out must be absolute");
    auto* again = new DynamicObject();
    again->setProperty("path", wav.getFullPathName());
    again->setProperty("out", dir.getChildFile("other.json").getFullPathName());
    const auto id2 = s.songStart(var(again))["jobId"].toString();
    s.songCancel(id2);
    for (int i = 0; i < 300; ++i) {
        status = s.songStatus(id2);
        if (status["state"].toString() != "running") break;
        sleepMs(10);
    }
    expect(status["state"].toString() == "cancelled" || status["state"].toString() == "done", "a cancelled job stops (" + status["state"].toString() + ")");
    expect(!static_cast<bool>(s.songStatus("ess-999")["ok"]), "an unknown job");

    // a path as long as Windows allows (259) is written like any other [0.64.0]
    auto deep = dir;
    while (deep.getFullPathName().length() < 180) deep = deep.getChildFile(String::repeatedString("d", 30));
    deep = deep.getChildFile(String::repeatedString("e", 259 - 14 - 1 - deep.getFullPathName().length()));
    const auto longOut = deep.getChildFile("essentia.json");
    auto* longJob = new DynamicObject();
    longJob->setProperty("path", wav.getFullPathName());
    longJob->setProperty("out", longOut.getFullPathName());
    const auto id3 = s.songStart(var(longJob))["jobId"].toString();
    for (int i = 0; i < 600; ++i) {
        status = s.songStatus(id3);
        if (status["state"].toString() != "running") break;
        sleepMs(20);
    }
    expect(longOut.getFullPathName().length() == 259 && status["state"].toString() == "done" && longOut.existsAsFile()
               && deep.getNumberOfChildFiles(File::findFiles) == 1,
           "a path of 259 characters is written, nothing left beside it (" + status["state"].toString() + " " + status["error"].toString().substring(0, 20) + ")");
    dir.deleteRecursively();

    std::printf("%s (%d failure%s)\n", failures ? "FAILED" : "PASSED", failures, failures == 1 ? "" : "s");
    return failures ? 1 : 0;
}
