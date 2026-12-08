#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <vector>

namespace strukture::sectionnet
{

struct RealtimeFeatureFrame
{
    double timeSec = 0.0;
    double rms = 0.0;
    double lowBand = 0.0;
    double midBand = 0.0;
    double highBand = 0.0;
    double derivative = 0.0;
    double spectralFlux = 0.0;

    double transientScore() const;
};

struct FeatureSequence
{
    std::vector<double> beats;
    std::vector<std::vector<float>> baseFeatures;
    std::vector<std::vector<float>> features;
    std::vector<RealtimeFeatureFrame> realtimeFrames;
};

class SectionNetFeatureBuilder
{
public:
    static constexpr int kBaseFeatureDim = 18;
    static constexpr int kFeatureDim = 35;
    static constexpr int kDefaultWindowSamples = 3200;

    static const std::array<const char*, kBaseFeatureDim>& baseFeatureNames()
    {
        static constexpr std::array<const char*, kBaseFeatureDim> names {
            "chroma0", "chroma1", "chroma2", "chroma3", "chroma4", "chroma5",
            "chroma6", "chroma7", "chroma8", "chroma9", "chroma10", "chroma11",
            "energy", "bass", "mid", "high", "drums", "vocals",
        };
        return names;
    }

    static const std::array<const char*, kFeatureDim>& featureNames()
    {
        static constexpr std::array<const char*, kFeatureDim> names {
            "chroma0", "chroma1", "chroma2", "chroma3", "chroma4", "chroma5",
            "chroma6", "chroma7", "chroma8", "chroma9", "chroma10", "chroma11",
            "energy", "bass", "mid", "high", "drums", "vocals",
            "novelty2", "novelty8", "novelty16", "novelty32",
            "chromaNovelty8", "chromaNovelty32", "timbreNovelty8", "timbreNovelty32",
            "localDelta", "energyMean16", "energyStd16", "barContrast", "position",
            "transientMax", "transientMean", "transientRank60", "transientZ",
        };
        return names;
    }

    // Builds the exact SectionNet v1 beat features used by
    // build_section_beat_records.py, then applies the v2 derivation from
    // build_sectionnet_v2_records.py. The realtime transient stream is the
    // same NativeRealtimeAudioAnalyzer evidence used by the parity exporter.
    static juce::Result buildFromAudio(const std::vector<float>& mono,
                                       double sampleRate,
                                       const std::vector<double>& beats,
                                       double durationSec,
                                       int beatsPerBar,
                                       FeatureSequence& out,
                                       int windowSamples = kDefaultWindowSamples);

    static juce::Result deriveV2(const std::vector<std::vector<float>>& baseFeatures,
                                 const std::vector<double>& beats,
                                 double durationSec,
                                 int beatsPerBar,
                                 const std::vector<RealtimeFeatureFrame>& realtimeFrames,
                                 std::vector<std::vector<float>>& out);

private:
    static std::vector<RealtimeFeatureFrame> buildRealtimeFrames(const std::vector<float>& mono,
                                                                  double sampleRate,
                                                                  int windowSamples);
    static std::vector<double> chromaForSegment(const std::vector<float>& mono,
                                                 double sampleRate,
                                                 double startSec,
                                                 double endSec);
    static std::array<double, 6> pooledTimbre(const std::vector<RealtimeFeatureFrame>& records,
                                               double startSec,
                                               double endSec);
};

} // namespace strukture::sectionnet
