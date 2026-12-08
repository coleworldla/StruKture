#include "MapperSourceRegistry.h"

namespace strukture::analysis
{
namespace
{
juce::DynamicObject::Ptr makeObj(std::initializer_list<std::pair<juce::Identifier, juce::var>> props)
{
    auto obj = new juce::DynamicObject();
    for (const auto& prop : props) obj->setProperty(prop.first, prop.second);
    return obj;
}

void addSource(juce::Array<juce::var>& out,
               const char* id,
               const char* label,
               const char* group,
               const char* kind,
               const char* valueType,
               double min,
               double max,
               double defaultSmoothingMs,
               const char* recommendedCurve,
               double confidence,
               bool enabled = true,
               const char* requestedSignalCategory = nullptr)
{
    const juce::String signalCategory = requestedSignalCategory != nullptr
        ? requestedSignalCategory
        : (juce::String(kind) == "event" ? "trigger" : "audio");
    const juce::String evaluationMode = signalCategory == "density"
        ? "count_window"
        : (signalCategory == "trigger" ? "trigger_interval" : "sample");
    out.add(juce::var(makeObj({
        { "id", id },
        { "value", id },
        { "label", label },
        { "group", group },
        { "kind", kind },
        { "valueType", valueType },
        { "min", min },
        { "max", max },
        { "defaultSmoothingMs", defaultSmoothingMs },
        { "recommendedCurve", recommendedCurve },
        { "confidence", confidence },
        { "sourceQuality", confidence },
        { "trainedConfidence", 0.0 },
        { "featureProvenance", "native_mir" },
        { "signalCategory", signalCategory },
        { "evaluationMode", evaluationMode },
        { "intervalPolicy", "half_open" },
        { "candidateProvenanceRequired", juce::String(group) == "Signal Notes" },
        { "enabled", enabled }
    }).get()));
}
} // namespace

juce::var buildMapperSourceRegistry(const KeyAnalysis& key)
{
    juce::Array<juce::var> sources;
    addSource(sources, "ana_low", "Analysis: Low", "Analysis", "continuous", "float", 0.0, 1.0, 80.0, "swell", 0.8);
    addSource(sources, "ana_mid", "Analysis: Mid", "Analysis", "continuous", "float", 0.0, 1.0, 80.0, "breath", 0.8);
    addSource(sources, "ana_high", "Analysis: High", "Analysis", "continuous", "float", 0.0, 1.0, 60.0, "stutter", 0.8);
    addSource(sources, "ana_energy", "Analysis: Energy", "Analysis", "continuous", "float", 0.0, 1.0, 70.0, "breath", 0.8);
    addSource(sources, "ana_kick", "Analysis: Kick", "Analysis", "event", "float", 0.0, 1.0, 20.0, "punch", 0.8);
    addSource(sources, "ana_snare", "Analysis: Snare", "Analysis", "event", "float", 0.0, 1.0, 20.0, "pulse", 0.8);
    addSource(sources, "ana_drums", "Analysis: Drums", "Analysis", "continuous", "float", 0.0, 1.0, 50.0, "pulse", 0.8);
    addSource(sources, "ana_brightness", "Analysis: Brightness", "Analysis", "continuous", "float", 0.0, 1.0, 90.0, "linear", 0.8);
    addSource(sources, "ana_pitch_stability", "Analysis: Pitch Stability", "Analysis", "continuous", "float", 0.0, 1.0, 120.0, "breath", key.confidence);
    addSource(sources, "ana_tonal_energy", "Analysis: Tonal Energy", "Analysis", "continuous", "float", 0.0, 1.0, 120.0, "swell", key.confidence);
    addSource(sources, "ana_key_tonic", "Key: Tonic Index", "Key", "state", "int", 0.0, 11.0, 0.0, "step", key.confidence);
    addSource(sources, "ana_key_mode_minor", "Key: Minor Mode", "Key", "state", "int", 0.0, 1.0, 0.0, "step", key.confidence);
    addSource(sources, "ana_key_confidence", "Key: Confidence", "Key", "continuous", "float", 0.0, 1.0, 120.0, "linear", key.confidence);
    addSource(sources, "ana_key_change", "Key: Change Pulse", "Key", "event", "float", 0.0, 1.0, 20.0, "pulse", key.confidence, false);
    addSource(sources, "sig_note_low", "Note: Low", "Signal Notes", "event", "float", 0.0, 1.0, 20.0, "swell", 0.8);
    addSource(sources, "sig_note_mid", "Note: Mid", "Signal Notes", "event", "float", 0.0, 1.0, 20.0, "breath", 0.8);
    addSource(sources, "sig_note_high", "Note: High", "Signal Notes", "event", "float", 0.0, 1.0, 20.0, "stutter", 0.8);
    addSource(sources, "sig_note_density", "Signal Notes: Density", "Signal Notes", "continuous", "float", 0.0, 1.0,
              120.0, "linear", 0.0, false, "density");
    addSource(sources, "transport_beat_phase", "Transport: Beat Phase", "Transport", "continuous", "float", 0.0, 1.0,
              0.0, "linear", 1.0, false, "beat");
    return juce::var(sources);
}

} // namespace strukture::analysis
