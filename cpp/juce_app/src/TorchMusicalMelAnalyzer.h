#pragma once

#include <juce_core/juce_core.h>
#include <functional>
#include <vector>

#ifndef STRUKTURE_HAS_LIBTORCH
#define STRUKTURE_HAS_LIBTORCH 0
#endif

namespace strukture
{

struct TorchMusicalMelResult
{
    bool torchAvailable = false;
    bool used = false;

    juce::String backend = "native_heuristic";
    juce::String mode = "unavailable";
    juce::String fallbackReason;

    std::vector<float> musicalBass;
    std::vector<float> rootConfidence;
    std::vector<float> tonalEnergy;
    std::vector<float> pitchStability;
    std::vector<float> melOnset;

    juce::String dominantNote;
    double dominantMidi = 0.0;
    double dominantHz = 0.0;
    double bassConfidence = 0.0;
    double lowEndConfidence = 0.0;
};

class TorchMusicalMelAnalyzer
{
public:
    static bool isAvailable();
    static juce::String availabilityMessage();

    TorchMusicalMelResult analyse(const std::vector<float>& mono,
                                  double sampleRate,
                                  int outputSamples,
                                  const std::function<bool()>& shouldCancel);
};

} // namespace strukture
