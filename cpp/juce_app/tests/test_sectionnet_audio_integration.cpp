#include "../src/analysis/SectionNetFeatures.h"
#include "../src/analysis/SectionNetNativeModel.h"
#include "SectionNetEvidenceIdentity.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <cmath>
#include <iostream>
#include <memory>

namespace
{
bool check(bool condition, const juce::String& message)
{
    if (! condition)
        std::cerr << "FAIL: " << message << "\n";
    return condition;
}

bool writeSyntheticWav(const juce::File& file)
{
    constexpr double sampleRate = 16000.0;
    constexpr double durationSec = 8.0;
    juce::AudioBuffer<float> buffer(1, static_cast<int>(sampleRate * durationSec));
    buffer.clear();
    for (int sample = 0; sample < buffer.getNumSamples(); ++sample)
    {
        const double time = sample / sampleRate;
        double value = 0.10 * std::sin(juce::MathConstants<double>::twoPi * 110.0 * time)
            + 0.07 * std::sin(juce::MathConstants<double>::twoPi * (time < 4.0 ? 220.0 : 330.0) * time);
        const double beatPhase = std::fmod(time, 0.5);
        if (beatPhase < 0.035)
            value += 0.55 * std::exp(-beatPhase * 90.0) * std::sin(juce::MathConstants<double>::twoPi * 62.0 * beatPhase);
        buffer.setSample(0, sample, static_cast<float>(juce::jlimit(-0.95, 0.95, value)));
    }

    file.deleteFile();
    juce::WavAudioFormat format;
    std::unique_ptr<juce::FileOutputStream> stream(file.createOutputStream());
    if (! stream)
        return false;
    std::unique_ptr<juce::AudioFormatWriter> writer(
        format.createWriterFor(stream.get(), sampleRate, 1, 24, {}, 0));
    if (! writer)
        return false;
    stream.release();
    return writer->writeFromAudioSampleBuffer(buffer, 0, buffer.getNumSamples());
}
} // namespace

int main()
{
    const auto tempDir = juce::File::getSpecialLocation(juce::File::tempDirectory)
        .getChildFile("strukture_sectionnet_integration_" + juce::String::toHexString(juce::Random::getSystemRandom().nextInt64()));
    tempDir.createDirectory();
    const auto wav = tempDir.getChildFile("deterministic_sectionnet_fixture.wav");
    if (! check(writeSyntheticWav(wav), "could not write deterministic WAV")) return 1;

    juce::WavAudioFormat format;
    std::unique_ptr<juce::AudioFormatReader> reader(
        format.createReaderFor(new juce::FileInputStream(wav), true));
    if (! check(reader != nullptr, "could not read deterministic WAV")) return 1;
    juce::AudioBuffer<float> decoded(1, static_cast<int>(reader->lengthInSamples));
    if (! check(reader->read(&decoded, 0, decoded.getNumSamples(), 0, true, false), "could not decode deterministic WAV")) return 1;
    std::vector<float> mono(decoded.getReadPointer(0), decoded.getReadPointer(0) + decoded.getNumSamples());

    std::vector<double> beats;
    for (double time = 0.0; time < 8.0; time += 0.5)
        beats.push_back(time);
    strukture::sectionnet::FeatureSequence sequence;
    auto result = strukture::sectionnet::SectionNetFeatureBuilder::buildFromAudio(
        mono, reader->sampleRate, beats, 8.0, 4, sequence);
    if (! check(result.wasOk(), result.getErrorMessage())) return 1;
    if (! check(sequence.features.size() == beats.size() && sequence.features.front().size() == 35,
                "WAV feature sequence dimension mismatch")) return 1;

    strukture::sectionnet::SectionNetNativeModel model;
    result = model.loadFromFile(sectionNetEvidenceModelFile());
    if (! check(result.wasOk(), result.getErrorMessage())) return 1;
    strukture::sectionnet::SectionNetInference inference;
    result = model.infer(sequence.features, beats, 8.0, inference);
    if (! check(result.wasOk(), result.getErrorMessage())) return 1;
    if (! check(inference.sections.size() == 2, "WAV to SectionNet did not emit two regions")) return 1;
    if (! check(inference.sections.front().startSec == 0.0
                && inference.sections.back().endSec == 8.0
                && inference.sections.front().endSec <= inference.sections.back().startSec,
                "SectionNet regions are invalid")) return 1;

    const auto runtime = inference.toVar(model.getModelId(), model.getModelVersion(), model.getRuntimeStatus(),
                                         model.getSourcePath(), model.getSourceSha256());
    auto* object = runtime.getDynamicObject();
    if (! check(object != nullptr
                && object->getProperty("source").toString() == "sectionnet_native_v2"
                && object->getProperty("markerSource").toString() == "native_sections",
                "runtime marker provenance is missing")) return 1;

    tempDir.deleteRecursively();
    std::cout << "PASS sectionnet WAV integration\n";
    printSectionNetEvidenceIdentity();
    return 0;
}
