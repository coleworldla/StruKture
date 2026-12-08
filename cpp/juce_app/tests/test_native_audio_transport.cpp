#include "../src/NativeAudioTransport.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_events/juce_events.h>

#include <cmath>
#include <iostream>
#include <memory>

using namespace juce;
using strukture::NativeAudioTransport;

namespace {
void expect(bool condition, const char* message) {
    if (!condition) {
        std::cerr << "FAIL: " << message << "\n";
        std::exit(1);
    }
}

const DynamicObject* object(const var& value) {
    const auto* result = value.getDynamicObject();
    expect(result != nullptr, "expected object response");
    return result;
}

bool writeFixture(const File& file) {
    constexpr double sampleRate = 48000.0;
    AudioBuffer<float> buffer(2, static_cast<int>(sampleRate));
    for (int sample = 0; sample < buffer.getNumSamples(); ++sample) {
        const auto value = static_cast<float>(0.05 * std::sin(
            MathConstants<double>::twoPi * 440.0 * static_cast<double>(sample) / sampleRate));
        buffer.setSample(0, sample, value);
        buffer.setSample(1, sample, value);
    }

    WavAudioFormat wav;
    std::unique_ptr<FileOutputStream> stream(file.createOutputStream());
    if (!stream) return false;
    std::unique_ptr<AudioFormatWriter> writer(
        wav.createWriterFor(stream.get(), sampleRate, 2, 16, {}, 0));
    if (!writer) return false;
    stream.release();
    return writer->writeFromAudioSampleBuffer(buffer, 0, buffer.getNumSamples());
}
} // namespace

int main() {
    ScopedJuceInitialiser_GUI juce;
    const File fixture = File::getSpecialLocation(File::tempDirectory)
        .getNonexistentChildFile("strukture-native-transport", ".wav", false);
    expect(writeFixture(fixture), "writes playback fixture");

    NativeAudioTransport transport;
    const auto loaded = transport.loadFile(fixture);
    const auto* loadedObject = object(loaded);
    expect(static_cast<bool>(loadedObject->getProperty("ok")), "loads supported local audio");
    expect(static_cast<bool>(loadedObject->getProperty("loaded")), "snapshot reports loaded source");
    expect(std::abs(static_cast<double>(loadedObject->getProperty("durationSec")) - 1.0) < 0.01,
           "reports decoded duration");
    expect(static_cast<int>(loadedObject->getProperty("channels")) == 2, "reports channel count");

    auto seek = new DynamicObject();
    seek->setProperty("action", "seek");
    seek->setProperty("seconds", 0.375);
    const auto sought = transport.control(var(seek));
    expect(std::abs(static_cast<double>(object(sought)->getProperty("seconds")) - 0.375) < 0.01,
           "native seek updates transport position");

    auto gain = new DynamicObject();
    gain->setProperty("action", "gain");
    gain->setProperty("gain", 4.0);
    const auto gained = transport.control(var(gain));
    expect(std::abs(static_cast<double>(object(gained)->getProperty("gain")) - 2.0) < 0.001,
           "gain is bounded");

    auto unload = new DynamicObject();
    unload->setProperty("action", "unload");
    const auto unloaded = transport.control(var(unload));
    expect(!static_cast<bool>(object(unloaded)->getProperty("loaded")), "unload releases source");

    const auto missing = transport.loadFile(fixture.getSiblingFile("does-not-exist.wav"));
    expect(!static_cast<bool>(object(missing)->getProperty("ok")), "missing source fails closed");

    fixture.deleteFile();
    std::cout << "Native audio transport tests passed\n";
    return 0;
}
