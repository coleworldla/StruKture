#pragma once

#include <juce_core/juce_core.h>

#include <vector>

namespace strukture::analysis
{

struct TempoMethodBreakdown
{
    double peakIntervals = 0.0;
    double lowPeakIntervals = 0.0;
    double autocorrelation = 0.0;
    double comb = 0.0;
};

struct TempoPeak
{
    int index = 0;
    double timeSec = 0.0;
    double value = 0.0;
};

struct TempoCandidate
{
    double bpm = 0.0;
    double score = 0.0;
    double confidence = 0.0;
    double phaseSec = 0.0;
    int beatCount = 0;
    juce::String relationship = "alternate";
    TempoMethodBreakdown methodBreakdown;
};

struct TempoChangeMarker
{
    double timeSec = 0.0;
    double bpm = 0.0;
    double confidence = 0.0;
};

struct TempoAnalysis
{
    int engineVersion = 2;
    double primaryBpm = 0.0;
    double displayBpm = 0.0;
    double confidence = 0.0;
    juce::String lockState = "unknown";
    TempoMethodBreakdown methodScores;
    std::vector<TempoCandidate> candidates;
    std::vector<int> beatIndices;
    std::vector<TempoPeak> onsetPeaks;
    std::vector<TempoChangeMarker> tempoChanges;
};

struct TempoFeatureInput
{
    double durationSec = 0.0;
    int analysisSamples = 8192;
    std::vector<float> beatScore;
    std::vector<float> onset;
    std::vector<float> melOnset;
    std::vector<float> low;
    std::vector<float> kick;
    std::vector<float> high;
    std::vector<float> energy;
    std::vector<float> spectralFlux;
    std::vector<float> transientConfidence;
    std::vector<float> rawTempoEnvelope;
};

struct RealtimeTempoInputChunk
{
    const float* samples = nullptr;
    int numSamples = 0;
    double sampleRate = 0.0;
};

struct RealtimeTempoState
{
    int chunksProcessed = 0;
    double observedSeconds = 0.0;
    bool stable = false;
    TempoAnalysis tempo;
};

double normalizeTempoBpm(double bpm);
double displayTempoBpm(double bpm);
std::vector<float> buildRawTempoEnvelope(const std::vector<float>& mono,
                                         double sampleRate,
                                         double durationSec,
                                         int outputSamples = 8192);
std::vector<int> buildBeatIndicesFromTempo(double bpm,
                                           double phaseSec,
                                           double durationSec,
                                           int analysisSamples = 8192);
TempoAnalysis analyseTempo(const TempoFeatureInput& input);

class RealtimeTempoTracker
{
public:
    explicit RealtimeTempoTracker(double stabilizationWindowSec = 20.0);

    void reset();
    RealtimeTempoState pushChunk(const RealtimeTempoInputChunk& chunk);
    RealtimeTempoState getState() const;

private:
    double windowSec = 20.0;
    double sampleRate = 0.0;
    int chunksProcessed = 0;
    std::vector<float> pcm;
    RealtimeTempoState state;
};

} // namespace strukture::analysis
