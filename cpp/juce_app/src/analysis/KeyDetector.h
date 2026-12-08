#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <vector>

namespace strukture::analysis
{

struct KeyCandidate
{
    int tonicIndex = 0;
    juce::String tonicName;
    juce::String mode;
    double score = 0.0;
};

struct KeyAnalysis
{
    juce::String primaryKey = "unknown";
    int tonicIndex = -1;
    juce::String mode = "unknown";
    double confidence = 0.0;
    std::array<double, 12> chromaProfile {};
    std::vector<KeyCandidate> alternates;
};

juce::String noteNameForPitchClass(int pitchClass);
KeyAnalysis detectKeyFromChroma(const std::array<double, 12>& chromaProfile);
juce::var keyAnalysisToVar(const KeyAnalysis& key);

} // namespace strukture::analysis
