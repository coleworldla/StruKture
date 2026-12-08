#include "../src/NativeRealtimeAudioAnalyzer.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_events/juce_events.h>

#include <cmath>
#include <iostream>
#include <memory>
#include <vector>

using namespace juce;
using strukture::audio::NativeSystemAudioCapture;
using strukture::audio::NativeSystemAudioEndpoint;
using strukture::audio::NativeSystemAudioResult;
using strukture::audio::NativeSystemAudioStreamInfo;

namespace
{
bool fail(const String& message)
{
    std::cerr << "FAIL: " << message << "\n";
    return false;
}

var makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return var(obj);
}

var property(const var& object, const Identifier& key)
{
    if (auto* obj = object.getDynamicObject())
        return obj->getProperty(key);
    return {};
}

class FakeSystemAudioCapture final : public NativeSystemAudioCapture
{
public:
    std::string backendId() const override { return "fake_native_system_audio"; }

    std::vector<NativeSystemAudioEndpoint> listEndpoints() override
    {
        return { { "fake-output-1", "Fake Speakers", true } };
    }

    NativeSystemAudioResult open(const std::string& endpointId,
                                 AudioCallback newCallback,
                                 void* newContext) override
    {
        ++openCalls;
        if (failOpen)
        {
            info.error = "fake open failure";
            return NativeSystemAudioResult::failure(info.error);
        }
        if (! endpointId.empty() && endpointId != "fake-output-1")
            return NativeSystemAudioResult::failure("fake endpoint not found");
        callback = newCallback;
        context = newContext;
        info = {};
        info.backend = backendId();
        info.endpointId = "fake-output-1";
        info.endpointName = "Fake Speakers";
        info.permission = "granted";
        info.sampleRate = 48000.0;
        info.latencyMs = 5.333;
        info.channels = 2;
        info.blockSize = 256;
        return NativeSystemAudioResult::success();
    }

    NativeSystemAudioResult start() override
    {
        ++startCalls;
        if (failStart)
        {
            info.error = "fake start failure";
            info.permission = "denied";
            return NativeSystemAudioResult::failure(info.error);
        }
        info.active = true;
        left.assign(256, 0.25f);
        right.assign(256, 0.75f);
        const float* channels[] = { left.data(), right.data() };
        if (callback != nullptr)
            callback(context, channels, 2, 256, info.sampleRate);
        ++info.callbacks;
        info.framesCaptured += 256;
        return NativeSystemAudioResult::success();
    }

    void stop() noexcept override
    {
        ++stopCalls;
        info.active = false;
        callback = nullptr;
        context = nullptr;
    }

    NativeSystemAudioStreamInfo streamInfo() const override { return info; }

    void setRuntimeError()
    {
        info.error = "fake runtime failure";
        info.active = true;
    }

    bool failOpen = false;
    bool failStart = false;
    int openCalls = 0;
    int startCalls = 0;
    int stopCalls = 0;

private:
    AudioCallback callback = nullptr;
    void* context = nullptr;
    NativeSystemAudioStreamInfo info;
    std::vector<float> left;
    std::vector<float> right;
};
} // namespace

int main()
{
    ScopedJuceInitialiser_GUI juceInitialiser;

    if (strukture::audio::detail::shouldCountStreamDiscontinuity(false, true)
        || strukture::audio::detail::shouldCountStreamDiscontinuity(false, false)
        || strukture::audio::detail::shouldCountStreamDiscontinuity(true, false)
        || ! strukture::audio::detail::shouldCountStreamDiscontinuity(true, true))
        return fail("stream-start discontinuity accounting contract regressed") ? 0 : 1;

    auto backend = std::make_unique<FakeSystemAudioCapture>();
    auto* fake = backend.get();
    NativeRealtimeAudioAnalyzer analyzer(std::move(backend));

    const auto devices = analyzer.listDevices();
    auto* endpoints = property(devices, "systemAudioEndpoints").getArray();
    if (endpoints == nullptr || endpoints->size() != 1)
        return fail("native endpoint enumeration was not exposed") ? 0 : 1;
    const auto endpoint = endpoints->getReference(0);
    if (! static_cast<bool>(property(endpoint, "nativeSystemAudio"))
        || property(endpoint, "captureBackend").toString() != "fake_native_system_audio"
        || property(endpoint, "endpointId").toString() != "fake-output-1")
        return fail("native endpoint identity was not preserved") ? 0 : 1;

    const auto tempRoot = File::getSpecialLocation(File::tempDirectory)
        .getNonexistentChildFile("strukture-native-system-audio-test", {}, false);
    const auto started = analyzer.start(makeObj({
        { "captureSource", "system_loopback" },
        { "captureBackend", "fake_native_system_audio" },
        { "endpointId", "fake-output-1" },
        { "captureToDataset", true },
        { "datasetDir", tempRoot.getFullPathName() },
        { "sessionId", "fake-native-capture" },
    }));
    if (! static_cast<bool>(property(started, "ok")) || fake->openCalls != 1 || fake->startCalls != 1)
        return fail("native system-audio start did not use the selected backend") ? 0 : 1;
    const auto running = property(started, "snapshot");
    if (! static_cast<bool>(property(running, "active"))
        || ! static_cast<bool>(property(running, "nativeSystemAudio"))
        || property(running, "routeType").toString() != "system_loopback"
        || property(running, "captureBackend").toString() != "fake_native_system_audio"
        || property(running, "endpointId").toString() != "fake-output-1"
        || static_cast<int64>(property(running, "framesProcessed")) != 256)
        return fail("native capture snapshot did not reflect the live stream") ? 0 : 1;

    fake->setRuntimeError();
    MessageManager::getInstance()->runDispatchLoopUntil(100);
    const auto runtimeFailure = analyzer.snapshot();
    if (property(runtimeFailure, "status").toString() != "system_audio_error"
        || property(runtimeFailure, "error").toString() != "fake runtime failure")
        return fail("active native backend error was masked as running") ? 0 : 1;

    const auto stopCallsBeforeExplicitStop = fake->stopCalls;
    analyzer.stop();
    if (fake->stopCalls != stopCallsBeforeExplicitStop + 1)
        return fail("native backend stop lifecycle was not completed") ? 0 : 1;

    const auto sessionDir = tempRoot.getChildFile("fake-native-capture");
    const auto wavFile = sessionDir.getChildFile("fake-native-capture.wav");
    const auto manifestFile = sessionDir.getChildFile("realtime_features.v2.jsonl.manifest.json");
    WavAudioFormat wav;
    std::unique_ptr<AudioFormatReader> reader(wav.createReaderFor(wavFile.createInputStream().release(), true));
    if (reader == nullptr || reader->lengthInSamples != 256 || reader->numChannels != 1)
        return fail("native dataset WAV was not written as mono PCM") ? 0 : 1;
    AudioBuffer<float> sample(1, 1);
    if (! reader->read(&sample, 0, 1, 0, true, false)
        || std::abs(sample.getSample(0, 0) - 0.5f) > 0.001f)
        return fail("native stereo capture did not use the shared mono downmix") ? 0 : 1;
    const auto manifest = JSON::parse(manifestFile);
    if (property(manifest, "captureBackend").toString() != "fake_native_system_audio"
        || property(manifest, "endpointId").toString() != "fake-output-1"
        || property(manifest, "routeType").toString() != "system_loopback")
        return fail("native dataset manifest lost backend provenance") ? 0 : 1;
    MemoryBlock manifestBeforeSecondStop;
    MemoryBlock manifestAfterSecondStop;
    if (! manifestFile.loadFileAsData(manifestBeforeSecondStop))
        return fail("native dataset manifest could not be snapshotted") ? 0 : 1;
    analyzer.stop();
    if (! manifestFile.loadFileAsData(manifestAfterSecondStop)
        || manifestBeforeSecondStop != manifestAfterSecondStop)
        return fail("repeated stop mutated the finalized dataset manifest") ? 0 : 1;
    tempRoot.deleteRecursively();

    fake->failOpen = true;
    const auto restartedFailure = analyzer.start(makeObj({
        { "captureSource", "system_loopback" },
        { "captureBackend", "fake_native_system_audio" },
    }));
    const auto restartedSnapshot = property(restartedFailure, "snapshot");
    if (static_cast<bool>(property(restartedFailure, "ok"))
        || property(restartedSnapshot, "deviceName").toString().isNotEmpty()
        || static_cast<double>(property(restartedSnapshot, "sampleRate")) != 0.0
        || static_cast<int64>(property(restartedSnapshot, "framesProcessed")) != 0
        || std::abs(static_cast<double>(property(restartedSnapshot, "peakDb")) + 100.0) > 1.0e-9)
        return fail("failed restart leaked the prior native stream snapshot") ? 0 : 1;

    auto failingBackend = std::make_unique<FakeSystemAudioCapture>();
    auto* failing = failingBackend.get();
    failing->failOpen = true;
    NativeRealtimeAudioAnalyzer failedAnalyzer(std::move(failingBackend));
    const auto rejected = failedAnalyzer.start(makeObj({
        { "captureSource", "system_loopback" },
        { "captureBackend", "fake_native_system_audio" },
    }));
    if (static_cast<bool>(property(rejected, "ok")) || failing->openCalls != 1
        || failing->startCalls != 0
        || property(property(rejected, "snapshot"), "status").toString() != "system_audio_error")
        return fail("native open failure was not fail-closed") ? 0 : 1;

    auto deniedBackend = std::make_unique<FakeSystemAudioCapture>();
    auto* denied = deniedBackend.get();
    denied->failStart = true;
    NativeRealtimeAudioAnalyzer deniedAnalyzer(std::move(deniedBackend));
    const auto deniedStart = deniedAnalyzer.start(makeObj({
        { "captureSource", "system_loopback" },
        { "captureBackend", "fake_native_system_audio" },
    }));
    if (static_cast<bool>(property(deniedStart, "ok")) || denied->startCalls != 1
        || property(property(deniedStart, "snapshot"), "permission").toString() != "denied")
        return fail("native start failure did not propagate denied permission") ? 0 : 1;

    auto legacyBackend = std::make_unique<FakeSystemAudioCapture>();
    auto* legacy = legacyBackend.get();
    NativeRealtimeAudioAnalyzer legacyAnalyzer(std::move(legacyBackend));
    const auto legacyRejected = legacyAnalyzer.start(makeObj({
        { "captureSource", "system_loopback" },
        { "captureBackend", "juce_input" },
        { "deviceName", "Built-in Microphone" },
    }));
    if (static_cast<bool>(property(legacyRejected, "ok")) || legacy->openCalls != 0
        || property(property(legacyRejected, "snapshot"), "status").toString() != "loopback_missing")
        return fail("explicit legacy loopback must stay separate from native capture") ? 0 : 1;

    const auto untrustedDataset = legacyAnalyzer.start(makeObj({
        { "captureSource", "system_loopback" },
        { "captureBackend", "juce_input" },
        { "deviceName", "BlackHole 2ch" },
        { "captureToDataset", true },
    }));
    if (static_cast<bool>(property(untrustedDataset, "ok")) || legacy->openCalls != 0
        || property(property(untrustedDataset, "snapshot"), "status").toString()
            != "dataset_capture_requires_native_system_audio")
        return fail("dataset capture must require a native system-output endpoint") ? 0 : 1;

    std::cout << "PASS native system audio capture contract\n";
    return 0;
}
