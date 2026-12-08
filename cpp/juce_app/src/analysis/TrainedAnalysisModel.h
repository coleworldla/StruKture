#pragma once

#include <juce_core/juce_core.h>

#include "KeyDetector.h"
#include "TempoDetector.h"

#include <vector>

#ifndef STRUKTURE_HAS_ONNX_RUNTIME
#define STRUKTURE_HAS_ONNX_RUNTIME 0
#endif

namespace strukture::analysis
{

struct AnalysisFeatureSummary
{
    double onsetStrength = 0.0;
    double spectralFlux = 0.0;
    double transientConfidence = 0.0;
    double duplicateDensity = 0.0;
    double bassConfidence = 0.0;
    double lowEndConfidence = 0.0;
};

struct AnalysisFeatureFrame
{
    float kick = 0.0f;
    float snare = 0.0f;
    float high = 0.0f;
    float drums = 0.0f;
    float bass = 0.0f;
    float low = 0.0f;
    float mid = 0.0f;
    float energy = 0.0f;
    float brightness = 0.0f;
    float onset = 0.0f;
    float spectralFlux = 0.0f;
    float transientConfidence = 0.0f;
};

struct TrainedAnalysisEvaluation
{
    juce::var metadata;
    std::vector<float> frameCueConfidence;
};

class TrainedAnalysisModel
{
public:
    static constexpr const char* kFeatureSchemaVersion = "strukture.analysis.features.v1";
    static constexpr const char* kFallbackModelId = "native_deterministic_fallback";

    static juce::var buildRuntimeMetadata(const juce::var& options,
                                          const juce::File& audioFile,
                                          const TempoAnalysis& tempo,
                                          const KeyAnalysis& key,
                                          const AnalysisFeatureSummary& summary,
                                          int sampleCount,
                                          double durationSec);

    static TrainedAnalysisEvaluation evaluate(const juce::var& options,
                                              const juce::File& audioFile,
                                              const TempoAnalysis& tempo,
                                              const KeyAnalysis& key,
                                              const AnalysisFeatureSummary& summary,
                                              const std::vector<AnalysisFeatureFrame>& featureFrames,
                                              int sampleCount,
                                              double durationSec,
                                              double sampleRate = 0.0);

    static juce::var buildMapperSourceQuality(double nativeConfidence,
                                              const juce::String& provenance);
};

} // namespace strukture::analysis
