// IMPORT A LIVE SET [0.54.0]: a song rendered from a set's audio files — pieces placed, resampled and mixed where the
// plan says, a missing file named, a mix past full scale brought under it, the plan read from the UI's JSON.
#include "LiveMixRender.h"
#include <cmath>
#include <iostream>

using namespace juce;
using namespace strukture::livemix;

static bool expect(bool cond, const char* what) {
    if (! cond) std::cerr << "FAIL: " << what << "\n";
    return cond;
}

/** a mono WAV whose sample i is i / scale (a straight ramp: the cubic reads a ramp exactly) */
static File writeRamp(const File& dir, const String& name, double sr, int n, float scale, int channels = 1) {
    const File f = dir.getChildFile(name);
    std::unique_ptr<FileOutputStream> stream(f.createOutputStream());
    WavAudioFormat wav;
    std::unique_ptr<AudioFormatWriter> w(wav.createWriterFor(stream.get(), sr, static_cast<unsigned>(channels), 24, {}, 0));
    stream.release();
    AudioBuffer<float> b(channels, n);
    for (int c = 0; c < channels; ++c)
        for (int i = 0; i < n; ++i) b.setSample(c, i, (c == 0 ? 1.0f : -1.0f) * static_cast<float>(i) / scale);
    w->writeFromAudioSampleBuffer(b, 0, n);
    return f;
}

static AudioBuffer<float> readBack(const File& f, double& sr) {
    AudioFormatManager fm;
    fm.registerBasicFormats();
    std::unique_ptr<AudioFormatReader> r(fm.createReaderFor(f));
    AudioBuffer<float> b(static_cast<int>(r->numChannels), static_cast<int>(r->lengthInSamples));
    r->read(&b, 0, static_cast<int>(r->lengthInSamples), 0, true, true);
    sr = r->sampleRate;
    return b;
}

int main(int argc, char** argv) {
    // test_live_mix_render --plan <plan.json>: render a plan the UI wrote (a real set, by hand) and say how it went
    if (argc > 2 && String(argv[1]) == "--plan") {
        String error;
        const auto plan = planFromVar(JSON::parse(File(String(argv[2])).loadFileAsString()), error);
        if (error.isNotEmpty()) { std::cerr << error << "\n"; return 2; }
        const double t0 = Time::getMillisecondCounterHiRes();
        const auto r = render(plan);
        std::cout << (r.ok ? "rendered " : "FAILED ") << plan.out.getFullPathName() << " · " << plan.sources.size() << " sources, " << r.sourcesUsed << " used, "
                  << r.segments << " pieces · peak " << r.peak << " · scaled " << r.scaled << " · " << r.bytes / 1048576 << " MB · "
                  << (Time::getMillisecondCounterHiRes() - t0) / 1000.0 << " s · missing " << r.missing.size() << (r.ok ? "" : " · " + r.error) << "\n";
        return r.ok ? 0 : 1;
    }
    bool ok = true;
    const File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture_live_mix_" + String(Time::currentTimeMillis()));
    dir.createDirectory();
    const double sr = 1000.0;
    const File ramp = writeRamp(dir, "ramp.wav", sr, 4000, 8000.0f);           // 4 s, sample i = i / 8000
    const File stereo = writeRamp(dir, "stereo.wav", sr, 4000, 8000.0f, 2);    // left i / 8000, right -i / 8000

    // a piece at rate 1, one at double speed, gains on the two sides, a mono file in both
    {
        Plan p;
        p.out = dir.getChildFile("out1.wav");
        p.sampleRate = sr;
        p.duration = 3.0;
        p.sources.push_back({ ramp, 1.0f, 0.5f, { { 0.5, 1.0, 0.25, 1.0 }, { 2.0, 2.5, 1.0, 2.0 } } });
        const auto r = render(p);
        ok = expect(r.ok, "render failed") && ok;
        ok = expect(r.missing.isEmpty() && r.sourcesUsed == 1 && r.segments == 2, "counts") && ok;
        ok = expect(r.scaled == 1.0, "no scaling under full scale") && ok;
        double osr = 0;
        const auto b = readBack(p.out, osr);
        ok = expect(osr == sr && b.getNumChannels() == 2 && b.getNumSamples() == 3000, "the WAV is the song's length, stereo") && ok;
        // song 0.5 s … 1.0 s reads the file from 0.25 s: sample 600 → file sample 350
        ok = expect(std::abs(b.getSample(0, 600) - 350.0f / 8000.0f) < 1e-4f, "rate 1 lands where the plan says") && ok;
        ok = expect(std::abs(b.getSample(1, 600) - 0.5f * 350.0f / 8000.0f) < 1e-4f, "the right side at its gain") && ok;
        ok = expect(b.getSample(0, 400) == 0.0f && b.getSample(0, 1500) == 0.0f, "silence outside the pieces") && ok;
        // song 2.0 s … 2.5 s at double speed from 1.0 s: sample 2100 → file sample 1000 + 200
        ok = expect(std::abs(b.getSample(0, 2100) - 1200.0f / 8000.0f) < 1e-4f, "double speed reads twice as far") && ok;
    }
    // a stereo file keeps its sides; a file that is not there is named and the rest still renders
    {
        Plan p;
        p.out = dir.getChildFile("out2.wav");
        p.sampleRate = sr;
        p.duration = 1.0;
        p.sources.push_back({ stereo, 1.0f, 1.0f, { { 0.0, 1.0, 0.0, 1.0 } } });
        p.sources.push_back({ dir.getChildFile("gone.wav"), 1.0f, 1.0f, { { 0.0, 1.0, 0.0, 1.0 } } });
        const auto r = render(p);
        ok = expect(r.ok && r.missing.size() == 1 && r.missing[0].endsWith("gone.wav"), "a missing file is named") && ok;
        double osr = 0;
        const auto b = readBack(p.out, osr);
        ok = expect(std::abs(b.getSample(0, 500) - 500.0f / 8000.0f) < 1e-4f && std::abs(b.getSample(1, 500) + 500.0f / 8000.0f) < 1e-4f, "stereo sides kept") && ok;
    }
    // a sum past full scale is brought down to just under it
    {
        Plan p;
        p.out = dir.getChildFile("out3.wav");
        p.sampleRate = sr;
        p.duration = 1.0;
        for (int k = 0; k < 4; ++k) p.sources.push_back({ ramp, 1.0f, 1.0f, { { 0.0, 1.0, 3.0, 1.0 } } });   // 4 × up to 0.5
        const auto r = render(p);
        ok = expect(r.ok && r.peak > 1.9 && std::abs(r.scaled * r.peak - 0.98) < 1e-3, "a loud sum is scaled under full scale") && ok;
    }
    // the UI's JSON
    {
        String error;
        const var v = JSON::parse("{\"out\":\"" + dir.getChildFile("out4.wav").getFullPathName().replace("\\", "\\\\") + "\",\"sampleRate\":1000,\"duration\":2,\"bits\":16,"
                                  "\"sources\":[{\"path\":\"" + ramp.getFullPathName().replace("\\", "\\\\") + "\",\"gainL\":0.5,\"gainR\":0.25,\"segments\":[[0,1,0,1],[1,0.5,0,1],[1,2,0,-1]]},{\"path\":\"relative.wav\",\"segments\":[[0,1,0,1]]}]}");
        const auto p = planFromVar(v, error);
        ok = expect(error.isEmpty() && p.bits == 16 && p.duration == 2.0 && p.sources.size() == 1, "plan parsed; a relative path left out") && ok;
        ok = expect(p.sources.size() == 1 && p.sources[0].segments.size() == 1 && p.sources[0].gainR == 0.25f, "backwards and reversed pieces left out") && ok;
        String e2;
        planFromVar(JSON::parse("{\"out\":\"x.wav\",\"duration\":1}"), e2);
        ok = expect(e2 == "out must be an absolute path", "a relative out is refused") && ok;
    }
    dir.deleteRecursively();
    std::cout << (ok ? "live mix render: all passed" : "live mix render: FAILED") << "\n";
    return ok ? 0 : 1;
}
