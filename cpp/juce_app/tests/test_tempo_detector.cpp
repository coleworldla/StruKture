#include "../src/analysis/TempoDetector.h"

#include <cmath>
#include <iostream>
#include <vector>

using namespace juce;
using namespace strukture::analysis;

namespace
{
constexpr double kSampleRate = 44100.0;

bool fail(const String& message)
{
    std::cerr << message << "\n";
    return false;
}

void addPulse(std::vector<float>& samples, double timeSec, double amp, double widthMs = 8.0)
{
    const int center = static_cast<int>(std::round(timeSec * kSampleRate));
    const int radius = std::max(2, static_cast<int>(std::round((widthMs / 1000.0) * kSampleRate)));
    for (int i = center - radius; i <= center + radius; ++i)
    {
        if (i < 0 || i >= static_cast<int>(samples.size())) continue;
        const double d = static_cast<double>(i - center) / static_cast<double>(std::max(1, radius));
        const double env = std::exp(-d * d * 5.0);
        samples[static_cast<size_t>(i)] += static_cast<float>(amp * env);
    }
}

std::vector<float> makePulseTrain(double bpm,
                                  double durationSec,
                                  bool denseHats = false,
                                  int kickEveryBeats = 1)
{
    std::vector<float> samples(static_cast<size_t>(std::ceil(durationSec * kSampleRate)), 0.0f);
    const double beatSec = 60.0 / bpm;
    for (double t = 0.0, beat = 0.0; t < durationSec; t += beatSec, beat += 1.0)
    {
        if (static_cast<int>(std::round(beat)) % kickEveryBeats == 0)
            addPulse(samples, t, 0.95, 10.0);
        if (denseHats)
        {
            addPulse(samples, t + beatSec * 0.25, 0.18, 2.0);
            addPulse(samples, t + beatSec * 0.50, 0.24, 2.0);
            addPulse(samples, t + beatSec * 0.75, 0.18, 2.0);
        }
    }
    return samples;
}

std::vector<float> makeTempoChange(double firstBpm, double secondBpm, double durationSec, double changeSec)
{
    std::vector<float> samples(static_cast<size_t>(std::ceil(durationSec * kSampleRate)), 0.0f);
    for (double t = 0.0; t < changeSec; t += 60.0 / firstBpm)
        addPulse(samples, t, 0.95, 9.0);
    for (double t = changeSec; t < durationSec; t += 60.0 / secondBpm)
        addPulse(samples, t, 0.95, 9.0);
    return samples;
}

TempoAnalysis analyzeSamples(const std::vector<float>& samples, double durationSec)
{
    auto raw = buildRawTempoEnvelope(samples, kSampleRate, durationSec, 8192);
    TempoFeatureInput input;
    input.durationSec = durationSec;
    input.analysisSamples = 8192;
    input.rawTempoEnvelope = raw;
    input.beatScore = raw;
    input.onset = raw;
    input.low = raw;
    input.kick = raw;
    input.energy = raw;
    input.spectralFlux = raw;
    return analyseTempo(input);
}

bool expectCandidateNear(const TempoAnalysis& tempo, double bpm, const String& label)
{
    for (const auto& candidate : tempo.candidates)
    {
        if (std::abs(candidate.bpm - bpm) <= 2.0)
            return true;
    }
    return fail(label + ": missing candidate near " + String(bpm, 2));
}

bool expectPrimaryNear(const TempoAnalysis& tempo, double bpm, const String& label)
{
    if (std::abs(tempo.primaryBpm - bpm) <= 1.0)
        return true;

    String detail;
    for (const auto& candidate : tempo.candidates)
        detail += " " + String(candidate.bpm, 2) + "@" + String(candidate.score, 3) + "/" + candidate.relationship;
    return fail(label + ": expected primary near " + String(bpm, 2)
        + ", got " + String(tempo.primaryBpm, 2)
        + " lock=" + tempo.lockState
        + " candidates:" + detail);
}

bool expectTempoChangeNear(const TempoAnalysis& tempo, double sec)
{
    for (const auto& marker : tempo.tempoChanges)
    {
        if (std::abs(marker.timeSec - sec) <= 6.0)
            return true;
    }
    return fail("tempo change marker missing near " + String(sec, 1));
}
} // namespace

int main()
{
    {
        auto samples = makePulseTrain(128.0, 12.0, true, 1);
        auto tempo = analyzeSamples(samples, 12.0);
        if (! expectPrimaryNear(tempo, 128.0, "steady_128")) return 1;
        if (tempo.lockState != "locked") return fail("steady_128 should lock, got " + tempo.lockState) ? 0 : 1;
        if (tempo.methodScores.lowPeakIntervals <= 0.0) return fail("steady_128 missing low peak interval score") ? 0 : 1;
        if (tempo.methodScores.comb <= 0.0) return fail("steady_128 missing comb score") ? 0 : 1;
    }

    {
        auto samples = makePulseTrain(140.0, 16.0, true, 2);
        auto tempo = analyzeSamples(samples, 16.0);
        if (! expectCandidateNear(tempo, 70.0, "trap_70_140")) return 1;
        if (! expectCandidateNear(tempo, 140.0, "trap_70_140")) return 1;
        if (tempo.lockState != "ambiguous" && tempo.lockState != "locked")
            return fail("trap_70_140 should be ambiguous or locked, got " + tempo.lockState) ? 0 : 1;
    }

    {
        auto samples = makeTempoChange(120.0, 128.0, 36.0, 18.0);
        auto tempo = analyzeSamples(samples, 36.0);
        if (! expectTempoChangeNear(tempo, 18.0)) return 1;
    }

    {
        auto samples = makePulseTrain(100.0, 20.0, false, 4);
        auto tempo = analyzeSamples(samples, 20.0);
        if (! expectCandidateNear(tempo, 100.0, "sparse_bar_kick")) return 1;
        if (tempo.confidence <= 0.0) return fail("sparse_bar_kick confidence missing") ? 0 : 1;
    }

    {
        auto samples = makePulseTrain(120.0, 12.0, false, 1);
        RealtimeTempoTracker tracker(20.0);
        const int chunk = 4096;
        RealtimeTempoState state;
        for (int offset = 0; offset < static_cast<int>(samples.size()); offset += chunk)
        {
            const int count = std::min(chunk, static_cast<int>(samples.size()) - offset);
            state = tracker.pushChunk({ samples.data() + offset, count, kSampleRate });
        }
        if (! expectPrimaryNear(state.tempo, 120.0, "realtime_chunked_120")) return 1;
        if (state.chunksProcessed <= 0 || state.observedSeconds < 11.0)
            return fail("realtime tracker did not accumulate chunk state") ? 0 : 1;
    }

    {
        std::vector<float> shortNoise(static_cast<size_t>(kSampleRate * 1.5), 0.001f);
        auto tempo = analyzeSamples(shortNoise, 1.5);
        if (tempo.lockState != "unknown" && tempo.lockState != "weak")
            return fail("short weak fixture should not lock, got " + tempo.lockState) ? 0 : 1;
    }

    std::cout << "PASS tempo detector realtime-ready fixtures\n";
    return 0;
}
