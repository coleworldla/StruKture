#include "../src/NativeRealtimeAudioAnalyzer.h"

#include <juce_core/juce_core.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstring>
#include <functional>
#include <iostream>
#include <limits>
#include <system_error>

using namespace juce;

void setInstalledModelFinalRevalidationTestHook(std::function<void()> hook);

namespace
{
bool fail(const String& message)
{
    std::cerr << "FAIL: " << message << "\n";
    return false;
}

bool sameDoubleEncoding(double lhs, double rhs)
{
    return std::memcmp(&lhs, &rhs, sizeof(lhs)) == 0;
}

bool hasObjectProperty(const var& value, const Identifier& key)
{
    auto* obj = value.getDynamicObject();
    return obj != nullptr && obj->hasProperty(key);
}

var makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return var(obj);
}

var exactSampleClockFrameContract()
{
    return makeObj({
        { "schema", "strukture.audio.frame_contract.v1" },
        { "id", "exact_sample_clock_15hz_floor_v1" },
        { "frameRateHz", 15 },
        { "boundaryRule", "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)" },
        { "includeFinalPartial", true },
        { "finalPartialRule", "clip_end_to_total_samples" },
    });
}

String canonicalJson(const var& value)
{
    if (value.isVoid() || value.isUndefined()) return "null";
    if (value.isBool()) return static_cast<bool>(value) ? "true" : "false";
    if (value.isInt()) return String(static_cast<int>(value));
    if (value.isInt64()) return String(static_cast<int64>(value));
    if (value.isDouble())
    {
        std::array<char, 64> buffer {};
        const auto result = std::to_chars(
            buffer.data(), buffer.data() + buffer.size(),
            static_cast<double>(value), std::chars_format::general);
        if (result.ec != std::errc {}) return {};
        String out = String::fromUTF8(
            buffer.data(), static_cast<int>(result.ptr - buffer.data()));
        if (! out.containsAnyOf(".eE")) out << ".0";
        return out;
    }
    if (value.isString()) return "\"" + JSON::escapeString(value.toString()) + "\"";
    if (auto* array = value.getArray())
    {
        String out("[");
        for (int index = 0; index < array->size(); ++index)
        {
            if (index != 0) out << ",";
            out << canonicalJson(array->getReference(index));
        }
        return out + "]";
    }
    if (auto* object = value.getDynamicObject())
    {
        std::vector<String> keys;
        const auto& properties = object->getProperties();
        for (int index = 0; index < properties.size(); ++index)
            keys.push_back(properties.getName(index).toString());
        std::sort(keys.begin(), keys.end());
        String out("{");
        for (size_t index = 0; index < keys.size(); ++index)
        {
            if (index != 0) out << ",";
            out << "\"" << JSON::escapeString(keys[index]) << "\":"
                << canonicalJson(object->getProperty(Identifier(keys[index])));
        }
        return out + "}";
    }
    return {};
}

String canonicalDigest(const var& value)
{
    const auto canonical = canonicalJson(value);
    const auto utf8 = canonical.toUTF8();
    return SHA256(utf8.getAddress(), static_cast<size_t>(utf8.sizeInBytes() - 1))
        .toHexString().toLowerCase();
}

var frameV3RobustValidation(double activationThreshold)
{
    Array<var> neighbors;
    constexpr auto thresholdStep = 0.0001;
    const auto lower = std::round((activationThreshold - thresholdStep) * 1.0e12) / 1.0e12;
    const auto upper = std::round((activationThreshold + thresholdStep) * 1.0e12) / 1.0e12;
    if (lower > 0.0)
        neighbors.add(lower);
    if (upper <= 1.0)
        neighbors.add(upper);
    return makeObj({
        { "foldAssignmentSha256", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
        { "foldCount", 7 },
        { "groupCount", 77 },
        { "minimumFoldPrecision", 1.0 },
        { "minimumFoldRecall", 1.0 },
        { "minimumFoldF1", 1.0 },
        { "robustMargin", 0.20 },
        { "neighborThresholds", var(neighbors) },
        { "neighborPlateauPass", true },
        { "allFoldsPass", true },
    });
}

var frameV3Head(double activationThreshold)
{
    return makeObj({
        { "activationThreshold", activationThreshold },
        { "minimumPrecision", 0.80 },
        { "minimumRecall", 0.60 },
        { "validationCounts", makeObj({
            { "truePositive", 10 },
            { "falsePositive", 0 },
            { "falseNegative", 0 },
            { "precision", 1.0 },
            { "recall", 1.0 },
            { "f1", 1.0 },
        }) },
        { "robustValidation", frameV3RobustValidation(activationThreshold) },
    });
}

bool isJsonInteger(const var& value)
{
    return value.isInt() || value.isInt64();
}

class FakeNativeSystemAudioCapture final
    : public strukture::audio::NativeSystemAudioCapture
{
public:
    explicit FakeNativeSystemAudioCapture(std::vector<std::vector<float>> callbackBlocks,
                                          double rate = 48000.0)
        : blocks(std::move(callbackBlocks))
    {
        info.backend = "test_native_system_audio";
        info.endpointId = "test-output";
        info.endpointName = "Test System Output";
        info.permission = "granted";
        info.sampleRate = rate;
        info.channels = 1;
        info.blockSize = 4096;
        info.latencyMs = 5.0;
    }

    std::string backendId() const override { return info.backend; }

    std::vector<strukture::audio::NativeSystemAudioEndpoint> listEndpoints() override
    {
        return { { info.endpointId, info.endpointName, true } };
    }

    strukture::audio::NativeSystemAudioResult open(const std::string& endpointId,
                                                    AudioCallback audioCallback,
                                                    void* audioCallbackContext) override
    {
        callback = audioCallback;
        callbackContext = audioCallbackContext;
        if (! endpointId.empty())
            info.endpointId = endpointId;
        return strukture::audio::NativeSystemAudioResult::success();
    }

    strukture::audio::NativeSystemAudioResult start() override
    {
        info.active = true;
        for (const auto& block : blocks)
        {
            const float* channels[] = { block.data() };
            if (callback != nullptr)
                callback(callbackContext,
                         channels,
                         1,
                         static_cast<int>(block.size()),
                         info.sampleRate);
            ++info.callbacks;
            info.framesCaptured += block.size();
        }
        return strukture::audio::NativeSystemAudioResult::success();
    }

    void stop() noexcept override { info.active = false; }

    strukture::audio::NativeSystemAudioStreamInfo streamInfo() const override
    {
        return info;
    }

private:
    std::vector<std::vector<float>> blocks;
    AudioCallback callback = nullptr;
    void* callbackContext = nullptr;
    strukture::audio::NativeSystemAudioStreamInfo info;
};
}

int main()
{
#if JUCE_MAC
    if (! NativeRealtimeAudioAnalyzer::defaultInstalledPulseNetRoot()
              .getFullPathName()
              .endsWith("/Library/Application Support/StruKture/Models/PulseNet"))
        return fail("macOS installed-default root did not match the installer path") ? 0 : 1;
#endif

    // The validation dumper serializes native float32 evidence as widened
    // doubles. max_digits10 must preserve both sides of an event boundary so
    // a strict evaluator can replay the runtime decision exactly.
    {
        const auto onsetThreshold =
            strukture::pulsenet::PulseNetEventContract::onsetThreshold;
        const auto onsetBelow = std::nextafter(onsetThreshold, 0.0f);
        const auto drumsThreshold =
            strukture::pulsenet::PulseNetEventContract::drumsLikelihoodThreshold;
        const auto drumsBelow = std::nextafter(drumsThreshold, 0.0f);
        const auto transportProbe = makeObj({
            { "onsetThreshold", static_cast<double>(onsetThreshold) },
            { "onsetBelow", static_cast<double>(onsetBelow) },
            { "onsetAtBoundaryEvent",
                strukture::pulsenet::PulseNetEventContract::onsetActive(onsetThreshold) },
            { "onsetBelowEvent",
                strukture::pulsenet::PulseNetEventContract::onsetActive(onsetBelow) },
            { "drumsThreshold", static_cast<double>(drumsThreshold) },
            { "drumsBelow", static_cast<double>(drumsBelow) },
            { "drumsAtBoundaryEvent",
                strukture::pulsenet::PulseNetEventContract::drumsActive(drumsThreshold) },
            { "drumsBelowEvent",
                strukture::pulsenet::PulseNetEventContract::drumsActive(drumsBelow) },
        });
        const auto transported = JSON::parse(JSON::toString(
            transportProbe, true, std::numeric_limits<double>::max_digits10));
        auto* transportedObject = transported.getDynamicObject();
        if (transportedObject == nullptr
            || ! sameDoubleEncoding(
                static_cast<double>(transportedObject->getProperty("onsetThreshold")),
                static_cast<double>(onsetThreshold))
            || ! sameDoubleEncoding(
                static_cast<double>(transportedObject->getProperty("onsetBelow")),
                static_cast<double>(onsetBelow))
            || ! sameDoubleEncoding(
                static_cast<double>(transportedObject->getProperty("drumsThreshold")),
                static_cast<double>(drumsThreshold))
            || ! sameDoubleEncoding(
                static_cast<double>(transportedObject->getProperty("drumsBelow")),
                static_cast<double>(drumsBelow))
            || ! static_cast<bool>(transportedObject->getProperty("onsetAtBoundaryEvent"))
            || static_cast<bool>(transportedObject->getProperty("onsetBelowEvent"))
            || ! static_cast<bool>(transportedObject->getProperty("drumsAtBoundaryEvent"))
            || static_cast<bool>(transportedObject->getProperty("drumsBelowEvent")))
            return fail("native float32 event evidence did not survive JSON transport") ? 0 : 1;
    }

    // LTC (audio in) rides on the capture tap: music on channel 0, timecode on
    // channel 1; the decoder listens where the timecode manager points it.
    {
        using strukture::timecode::LtcDecoder;
        NativeRealtimeAudioAnalyzer ltcAnalyzer;
        LtcDecoder::EncodeOptions encode;
        encode.sampleRate = 48000.0;
        encode.fps = 25.0;
        encode.hours = 1;
        encode.frameCount = 60;
        const auto ltc = LtcDecoder::encode(encode);
        std::vector<float> music(ltc.size());
        for (size_t i = 0; i < music.size(); ++i)
            music[i] = 0.4f * std::sin(static_cast<float>(i) * 2.0f * 3.14159265f * 110.0f / 48000.0f);
        const auto feed = [&] (int channel)
        {
            ltcAnalyzer.setLtcChannel(channel);
            for (size_t at = 0; at < ltc.size(); at += 480)
            {
                const size_t n = std::min<size_t>(480, ltc.size() - at);
                ltcAnalyzer.processTestCapturedChannels({
                    std::vector<float>(music.begin() + static_cast<std::ptrdiff_t>(at), music.begin() + static_cast<std::ptrdiff_t>(at + n)),
                    std::vector<float>(ltc.begin() + static_cast<std::ptrdiff_t>(at), ltc.begin() + static_cast<std::ptrdiff_t>(at + n)),
                }, 48000.0);
            }
        };
        feed(1);
        const auto frame = ltcAnalyzer.latestLtcFrame();
        if (! frame || frame->hours != 1 || frame->frameCount < 45)
            return fail("LTC on capture channel 1 should decode through the capture tap") ? 0 : 1;
        const auto ltcStatus = ltcAnalyzer.ltcInputStatus();
        if (ltcStatus.channel != 1 || ltcStatus.decoder.frameCount != frame->frameCount || std::abs(ltcStatus.decoder.measuredFps - 25.0) > 0.05)
            return fail("LTC input status should report the channel, the frame count and 25 fps") ? 0 : 1;
        if (ltcStatus.captureActive)
            return fail("the host-less test path must not leave the capture flagged active") ? 0 : 1;
        feed(0); // the music channel carries no timecode: switching resets the decoder and nothing decodes
        if (ltcAnalyzer.latestLtcFrame().has_value())
            return fail("switching the LTC channel to the music side must decode nothing") ? 0 : 1;
        ltcAnalyzer.setLtcChannel(-1);
        if (ltcAnalyzer.ltcInputStatus().channel != -1)
            return fail("LTC channel -1 switches the decoder off") ? 0 : 1;
    }

    NativeRealtimeAudioAnalyzer analyzer;
    std::vector<float> sine(512, 0.0f);
    for (size_t i = 0; i < sine.size(); ++i)
        sine[i] = static_cast<float>(0.45 * std::sin(2.0 * MathConstants<double>::pi * 220.0 * static_cast<double>(i) / 48000.0));

    const auto snapshot = analyzer.processTestFrame(sine, 48000.0);
    auto* obj = snapshot.getDynamicObject();
    if (obj == nullptr)
        return fail("snapshot was not an object") ? 0 : 1;
    if (! obj->hasProperty("features") || ! obj->hasProperty("values"))
        return fail("snapshot missing features or values") ? 0 : 1;
    auto* eventThresholds = obj->getProperty("eventThresholds").getDynamicObject();
    auto* eventThresholdProfile = obj->getProperty("eventThresholdProfile").getDynamicObject();
    if (eventThresholds == nullptr
        || std::abs(static_cast<double>(eventThresholds->getProperty("onset")) - 0.45) > 1.0e-7
        || std::abs(static_cast<double>(eventThresholds->getProperty("drumsLikelihood")) - 0.55) > 1.0e-7
        || eventThresholdProfile == nullptr
        || eventThresholdProfile->getProperty("mode").toString() != "legacy_per_frame_threshold_v1"
        || static_cast<bool>(eventThresholdProfile->getProperty("stateful")))
        return fail("snapshot missing calibrated PulseNet event thresholds") ? 0 : 1;
    if (! obj->hasProperty("datasetCaptureActive") ||
        obj->getProperty("datasetStatus").toString() != "idle")
        return fail("snapshot missing idle dataset-capture status") ? 0 : 1;
    if (static_cast<double>(obj->getProperty("levelDb")) <= -60.0)
        return fail("test frame should produce signal level") ? 0 : 1;

    auto* values = obj->getProperty("values").getDynamicObject();
    if (values == nullptr)
        return fail("values was not an object") ? 0 : 1;
    if (!values->hasProperty("vocalLikelihood") || !values->hasProperty("drumsLikelihood"))
        return fail("values missing realtime likelihood channels") ? 0 : 1;
    if (!values->getProperty("onsetEvent").isBool()
        || !values->getProperty("drumsEvent").isBool()
        || static_cast<bool>(values->getProperty("onsetEvent"))
        || static_cast<bool>(values->getProperty("drumsEvent")))
        return fail("fallback analysis must expose fail-closed boolean PulseNet events") ? 0 : 1;
    if (static_cast<double>(values->getProperty("energy")) <= 0.0)
        return fail("energy should be populated") ? 0 : 1;
    if (static_cast<juce::int64>(obj->getProperty("framesProcessed")) != static_cast<juce::int64>(sine.size()))
        return fail("framesProcessed should count processed samples") ? 0 : 1;
    if (! isJsonInteger(obj->getProperty("analysisFrameIndex"))
        || ! isJsonInteger(obj->getProperty("startSample"))
        || ! isJsonInteger(obj->getProperty("numSamples"))
        || ! isJsonInteger(obj->getProperty("onsetEventCount"))
        || ! isJsonInteger(obj->getProperty("drumsEventCount"))
        || static_cast<int64>(obj->getProperty("analysisFrameIndex")) != 0
        || static_cast<int64>(obj->getProperty("startSample")) != 0
        || static_cast<int64>(obj->getProperty("numSamples"))
            != static_cast<int64>(sine.size())
        || static_cast<int64>(obj->getProperty("onsetEventCount")) != 0
        || static_cast<int64>(obj->getProperty("drumsEventCount")) != 0)
        return fail("snapshot omitted exact frame identity or cumulative event counters") ? 0 : 1;
    // machine health [0.40.0]: the capture device's callback load and dropouts, -1 with no device open
    if (! obj->hasProperty("discontinuities") || ! obj->hasProperty("queueOverflowDroppedFrames")
        || ! obj->hasProperty("callbackLoad") || ! obj->hasProperty("xruns")
        || static_cast<double>(obj->getProperty("callbackLoad")) != -1.0
        || static_cast<int>(obj->getProperty("xruns")) != -1)
        return fail("a snapshot without a device must read callbackLoad -1 and xruns -1") ? 0 : 1;

    const auto secondSnapshot = analyzer.processTestFrame(sine, 48000.0);
    auto* secondObj = secondSnapshot.getDynamicObject();
    if (secondObj == nullptr ||
        static_cast<juce::int64>(secondObj->getProperty("framesProcessed")) != static_cast<juce::int64>(sine.size() * 2))
        return fail("framesProcessed should accumulate across frames") ? 0 : 1;

    // Multi-block windows: features must cover every block since the last
    // consume, not just the latest one. A spike in the first block followed by
    // silent blocks must still show up in the window's peak, and signalRatio
    // must report the loud fraction of the window.
    std::vector<float> spikeBlock(512, 0.0f);
    spikeBlock[10] = 0.9f;
    for (size_t i = 0; i < spikeBlock.size(); ++i)
        spikeBlock[i] += static_cast<float>(0.3 * std::sin(2.0 * MathConstants<double>::pi * 220.0 * static_cast<double>(i) / 48000.0));
    const std::vector<float> quietBlock(512, 0.0f);
    const auto windowSnapshot = analyzer.processTestBlocks({ spikeBlock, quietBlock, quietBlock, quietBlock }, 48000.0);
    auto* windowObj = windowSnapshot.getDynamicObject();
    if (windowObj == nullptr)
        return fail("windowed snapshot was not an object") ? 0 : 1;
    if (static_cast<double>(windowObj->getProperty("peakDb")) < -6.0)
        return fail("window peak should keep the spike from the first block") ? 0 : 1;
    const auto windowSignalRatio = static_cast<double>(windowObj->getProperty("signalRatio"));
    if (windowSignalRatio <= 0.0 || windowSignalRatio >= 0.5)
        return fail("signalRatio should report the loud-sample fraction of the window") ? 0 : 1;
    const auto expectedWindowFrames = static_cast<juce::int64>(sine.size() * 2 + spikeBlock.size() * 4);
    if (static_cast<juce::int64>(windowObj->getProperty("framesProcessed")) != expectedWindowFrames)
        return fail("framesProcessed should count every block in the window") ? 0 : 1;
    if (! windowObj->hasProperty("spectralFlux") || ! windowObj->hasProperty("tempoBpm"))
        return fail("snapshot should expose spectralFlux and tempoBpm") ? 0 : 1;

    // Live inference framing is sample-domain, not timer/callback-domain. The
    // exact 15 Hz frames and their features must be invariant to how the same
    // stream is divided into device callbacks, including the final partial.
    const auto verifyExactSampleClock = [&] (int sampleRate, int fullFrameSamples)
    {
        const size_t totalSamples = static_cast<size_t>(sampleRate + fullFrameSamples / 2);
        std::vector<float> stream(totalSamples, 0.0f);
        for (size_t index = 0; index < stream.size(); ++index)
        {
            const auto time = static_cast<double>(index) / static_cast<double>(sampleRate);
            stream[index] = static_cast<float>(
                0.31 * std::sin(2.0 * MathConstants<double>::pi * 173.0 * time)
                + 0.07 * std::sin(2.0 * MathConstants<double>::pi * 997.0 * time));
        }

        std::vector<std::vector<float>> irregular;
        const std::array<size_t, 7> pattern { 1, 127, 511, 73, 2048, 319, 4096 };
        size_t offset = 0;
        size_t patternIndex = 0;
        while (offset < stream.size())
        {
            const auto count = std::min(pattern[patternIndex++ % pattern.size()],
                                        stream.size() - offset);
            irregular.emplace_back(stream.begin() + static_cast<std::ptrdiff_t>(offset),
                                   stream.begin() + static_cast<std::ptrdiff_t>(offset + count));
            offset += count;
        }

        NativeRealtimeAudioAnalyzer contiguousAnalyzer;
        NativeRealtimeAudioAnalyzer irregularAnalyzer;
        const auto contiguous = contiguousAnalyzer.processTestExactSampleClockBlocks(
            { stream }, static_cast<double>(sampleRate), true);
        const auto chunked = irregularAnalyzer.processTestExactSampleClockBlocks(
            irregular, static_cast<double>(sampleRate), true);
        auto* contiguousFrames = contiguous.getDynamicObject()->getProperty("frames").getArray();
        auto* chunkedFrames = chunked.getDynamicObject()->getProperty("frames").getArray();
        if (contiguousFrames == nullptr || chunkedFrames == nullptr
            || contiguousFrames->size() != 16 || chunkedFrames->size() != 16)
            return false;
        for (int frameIndex = 0; frameIndex < contiguousFrames->size(); ++frameIndex)
        {
            auto* left = contiguousFrames->getReference(frameIndex).getDynamicObject();
            auto* right = chunkedFrames->getReference(frameIndex).getDynamicObject();
            if (left == nullptr || right == nullptr)
                return false;
            auto* leftContract = left->getProperty("frameContract").getDynamicObject();
            auto* rightSnapshot = right->getProperty("snapshot").getDynamicObject();
            if (! isJsonInteger(left->getProperty("windowIndex"))
                || ! isJsonInteger(left->getProperty("analysisFrameIndex"))
                || ! isJsonInteger(left->getProperty("startSample"))
                || ! isJsonInteger(left->getProperty("numSamples"))
                || ! isJsonInteger(left->getProperty("sampleRate"))
                || leftContract == nullptr
                || static_cast<int64>(leftContract->getProperty("sampleRate")) != sampleRate
                || leftContract->getProperty("id").toString()
                    != "exact_sample_clock_15hz_floor_v1"
                || ! static_cast<bool>(leftContract->getProperty("includeFinalPartial"))
                || rightSnapshot == nullptr
                || static_cast<int64>(rightSnapshot->getProperty("analysisFrameIndex"))
                    != frameIndex)
                return false;
            const auto expectedSamples = frameIndex < 15
                ? fullFrameSamples
                : fullFrameSamples / 2;
            if (static_cast<int>(left->getProperty("numSamples")) != expectedSamples
                || static_cast<int>(right->getProperty("numSamples")) != expectedSamples
                || static_cast<int>(left->getProperty("startSample"))
                    != frameIndex * fullFrameSamples
                || static_cast<int>(right->getProperty("startSample"))
                    != frameIndex * fullFrameSamples)
                return false;
            auto* leftFeatures = left->getProperty("features").getArray();
            auto* rightFeatures = right->getProperty("features").getArray();
            if (leftFeatures == nullptr || rightFeatures == nullptr
                || leftFeatures->size() != rightFeatures->size())
                return false;
            for (int feature = 0; feature < leftFeatures->size(); ++feature)
                if (std::abs(static_cast<double>(leftFeatures->getReference(feature))
                             - static_cast<double>(rightFeatures->getReference(feature))) > 1.0e-6)
                    return false;
            if (std::abs(static_cast<double>(left->getProperty("signalRatio"))
                         - static_cast<double>(right->getProperty("signalRatio"))) > 1.0e-12)
                return false;
        }
        return true;
    };
    if (! verifyExactSampleClock(44100, 2940)
        || ! verifyExactSampleClock(48000, 3200))
        return fail("exact 15 Hz sample-clock frames changed with callback chunking") ? 0 : 1;

    // Offline/native dumpers supply callback-sized blocks and must drain the
    // production queue as they go. More than one queue's worth of audio must
    // therefore preserve every exact frame without manufacturing a realtime
    // overflow/discontinuity. A new run also receives a higher generation so
    // late snapshots from the old run can be rejected by consumers.
    {
        NativeRealtimeAudioAnalyzer streamedAnalyzer;
        const auto queueCapacity =
            NativeRealtimeAudioAnalyzer::exactFrameQueueCapacityForTests();
        const auto expectedFrames = queueCapacity + 17;
        std::vector<std::vector<float>> callbackSizedBlocks(
            static_cast<size_t>(expectedFrames), std::vector<float>(3200, 0.0f));
        const auto streamed = streamedAnalyzer.processTestExactSampleClockBlocks(
            callbackSizedBlocks, 48000.0, true);
        auto* streamedRows = streamed.getDynamicObject() != nullptr
            ? streamed.getDynamicObject()->getProperty("frames").getArray()
            : nullptr;
        auto* lastRow = streamedRows != nullptr && ! streamedRows->isEmpty()
            ? streamedRows->getLast().getDynamicObject()
            : nullptr;
        auto* lastSnapshot = lastRow != nullptr
            ? lastRow->getProperty("snapshot").getDynamicObject()
            : nullptr;
        if (streamedRows == nullptr
            || static_cast<uint64_t>(streamedRows->size()) != expectedFrames
            || lastRow == nullptr
            || lastSnapshot == nullptr
            || static_cast<int64>(lastRow->getProperty("analysisFrameIndex"))
                != static_cast<int64>(expectedFrames - 1)
            || static_cast<int64>(lastRow->getProperty("startSample"))
                != static_cast<int64>((expectedFrames - 1) * 3200)
            || static_cast<int64>(lastSnapshot->getProperty("queueOverflowDroppedFrames")) != 0
            || static_cast<int64>(lastSnapshot->getProperty("analysisDiscontinuityCount")) != 0
            || ! isJsonInteger(lastSnapshot->getProperty("analysisStreamGeneration")))
            return fail("streamed exact dumper path lost frames above the realtime queue capacity") ? 0 : 1;

        const auto firstGeneration =
            static_cast<int64>(lastSnapshot->getProperty("analysisStreamGeneration"));
        const auto restarted = streamedAnalyzer.processTestExactSampleClockBlocks(
            { std::vector<float>(3200, 0.0f) }, 48000.0, true);
        auto* restartedRows = restarted.getDynamicObject() != nullptr
            ? restarted.getDynamicObject()->getProperty("frames").getArray()
            : nullptr;
        auto* restartedRow = restartedRows != nullptr && restartedRows->size() == 1
            ? restartedRows->getFirst().getDynamicObject()
            : nullptr;
        auto* restartedSnapshot = restartedRow != nullptr
            ? restartedRow->getProperty("snapshot").getDynamicObject()
            : nullptr;
        if (restartedSnapshot == nullptr
            || static_cast<int64>(restartedRow->getProperty("analysisFrameIndex")) != 0
            || static_cast<int64>(restartedSnapshot->getProperty("analysisStreamGeneration"))
                <= firstGeneration)
            return fail("exact analysis stream generation did not advance on restart") ? 0 : 1;
    }

    // Tempo + flux: ~10 s of a 120 BPM click track fed in 66 ms chunks (the
    // realtime consume cadence) must produce a confident ~120 BPM estimate
    // and non-zero spectral flux at the click onsets.
    {
        NativeRealtimeAudioAnalyzer tempoAnalyzer;
        const double rate = 48000.0;
        const int clickPeriod = 24000;      // 0.5 s => 120 BPM
        const int chunkSize = 3200;         // one 15 Hz window
        Random rng(42);
        std::vector<float> chunk(static_cast<size_t>(chunkSize), 0.0f);
        double maxFluxSeen = 0.0;
        var lastSnapshot;
        juce::int64 pos = 0;
        for (int call = 0; call < 150; ++call)
        {
            for (int i = 0; i < chunkSize; ++i)
            {
                const auto phase = static_cast<int>((pos + i) % clickPeriod);
                chunk[static_cast<size_t>(i)] = phase < 96
                    ? (rng.nextFloat() * 2.0f - 1.0f) * 0.8f
                    : 0.0f;
            }
            pos += chunkSize;
            lastSnapshot = tempoAnalyzer.processTestBlocks({ chunk }, rate);
            if (auto* snapObj = lastSnapshot.getDynamicObject())
                maxFluxSeen = std::max(maxFluxSeen, static_cast<double>(snapObj->getProperty("spectralFlux")));
        }
        auto* tempoObj = lastSnapshot.getDynamicObject();
        if (tempoObj == nullptr)
            return fail("tempo snapshot was not an object") ? 0 : 1;
        if (maxFluxSeen <= 0.01)
            return fail("click track should register spectral flux") ? 0 : 1;
        const auto bpm = static_cast<double>(tempoObj->getProperty("tempoBpm"));
        if (bpm < 110.0 || bpm > 130.0)
            return fail("click track tempo should land near 120 BPM, got " + String(bpm, 2)) ? 0 : 1;
        auto* tempoValues = tempoObj->getProperty("values").getDynamicObject();
        if (tempoValues == nullptr ||
            static_cast<double>(tempoValues->getProperty("tempoConfidence")) <= 0.25)
            return fail("click track should yield confident tempo") ? 0 : 1;
    }

    const auto devices = analyzer.listDevices();
    if (! hasObjectProperty(devices, "inputs") || ! hasObjectProperty(devices, "loopbackGuidanceMac"))
        return fail("device list missing inputs or loopback guidance") ? 0 : 1;
    if (! hasObjectProperty(devices, "loopbackStatus"))
        return fail("device list missing loopback status") ? 0 : 1;

    // A model card is a signed pointer contract: loading must bind the exact
    // native artifact bytes, while direct artifact loading remains available
    // for development tools that do not use a card. A public checkout has no
    // trained weights, so these cases skip there instead of failing.
    if (String(STRUKTURE_TEST_PULSENET_ARTIFACT).isEmpty())
    {
        std::cout << "skip  PulseNet artifact cases (no weights in this checkout)\n";
    }
    else
    {
        const File sourceArtifact(STRUKTURE_TEST_PULSENET_ARTIFACT);
        const auto tempDir = File::getSpecialLocation(File::tempDirectory)
            .getNonexistentChildFile("strukture-pulsenet-card-test", {}, false);
        if (! tempDir.createDirectory())
            return fail("could not create model-card test directory") ? 0 : 1;
        const auto artifact = tempDir.getChildFile("realtime_values.native.json");
        const auto card = tempDir.getChildFile("model_card.json");
        if (! sourceArtifact.copyFileTo(artifact))
            return fail("could not copy PulseNet fixture artifact") ? 0 : 1;

        const auto artifactSha = SHA256(artifact).toHexString();
        auto writeCard = [&] (const String& sha)
        {
            card.replaceWithText(JSON::toString(makeObj({
                { "schema", "strukture.pulsenet_v2.model_card.v1" },
                { "modelId", "strukture.pulsenet.realtime.v2" },
                { "modelVersion", "0.2.0-training" },
                { "nativeArtifactPath", artifact.getFileName() },
                { "nativeArtifactSha256", sha },
            }), true));
        };

        writeCard(artifactSha);
        NativeRealtimeAudioAnalyzer cardAnalyzer;
        if (cardAnalyzer.loadPulseNetModel(card).failed())
            return fail("valid model-card artifact SHA-256 should load") ? 0 : 1;
        const auto loadedSnapshot = cardAnalyzer.processTestFrame(sine, 48000.0);
        auto* loadedObject = loadedSnapshot.getDynamicObject();
        auto* loadedValues = loadedObject != nullptr
            ? loadedObject->getProperty("values").getDynamicObject()
            : nullptr;
        const auto serializedLoadedSnapshot = JSON::toString(
            loadedSnapshot, true, std::numeric_limits<double>::max_digits10);
        const auto serializedLoadedSnapshotValue = JSON::parse(serializedLoadedSnapshot);
        auto* serializedLoadedObject = serializedLoadedSnapshotValue.getDynamicObject();
        auto* loadedThresholds = loadedObject != nullptr
            ? loadedObject->getProperty("eventThresholds").getDynamicObject()
            : nullptr;
        auto* serializedLoadedThresholds = serializedLoadedObject != nullptr
            ? serializedLoadedObject->getProperty("eventThresholds").getDynamicObject()
            : nullptr;
        if (loadedObject == nullptr || loadedValues == nullptr
            || serializedLoadedObject == nullptr
            || loadedThresholds == nullptr || serializedLoadedThresholds == nullptr
            || ! static_cast<bool>(loadedObject->getProperty("modelLoaded"))
            || loadedObject->getProperty("modelInputPath").toString() != card.getFullPathName()
            || loadedObject->getProperty("modelInputSha256").toString()
                != SHA256(card).toHexString().toLowerCase()
            || ! isJsonInteger(loadedObject->getProperty("modelInputBytes"))
            || static_cast<int64>(loadedObject->getProperty("modelInputBytes")) != card.getSize()
            || ! isJsonInteger(serializedLoadedObject->getProperty("modelInputBytes"))
            || static_cast<int64>(serializedLoadedObject->getProperty("modelInputBytes"))
                != card.getSize()
            || loadedObject->getProperty("modelArtifactPath").toString() != artifact.getFullPathName()
            || loadedObject->getProperty("modelArtifactSha256").toString()
                != artifactSha.toLowerCase()
            || ! isJsonInteger(loadedObject->getProperty("modelArtifactBytes"))
            || static_cast<int64>(loadedObject->getProperty("modelArtifactBytes")) != artifact.getSize()
            || ! isJsonInteger(serializedLoadedObject->getProperty("modelArtifactBytes"))
            || static_cast<int64>(serializedLoadedObject->getProperty("modelArtifactBytes"))
                != artifact.getSize()
            || ! sameDoubleEncoding(
                static_cast<double>(serializedLoadedThresholds->getProperty("onset")),
                static_cast<double>(loadedThresholds->getProperty("onset")))
            || ! sameDoubleEncoding(
                static_cast<double>(serializedLoadedThresholds->getProperty("drumsLikelihood")),
                static_cast<double>(loadedThresholds->getProperty("drumsLikelihood")))
            || ! loadedValues->getProperty("onsetEvent").isBool()
            || ! loadedValues->getProperty("drumsEvent").isBool())
            return fail("loaded PulseNet snapshot binding contract is invalid") ? 0 : 1;
        const auto onsetScore = static_cast<float>(static_cast<double>(loadedValues->getProperty("onset")));
        const auto drumsScore = static_cast<float>(static_cast<double>(loadedValues->getProperty("drumsLikelihood")));
        if (static_cast<bool>(loadedValues->getProperty("onsetEvent"))
                != strukture::pulsenet::PulseNetEventContract::onsetActive(onsetScore)
            || static_cast<bool>(loadedValues->getProperty("drumsEvent"))
                != strukture::pulsenet::PulseNetEventContract::drumsActive(drumsScore))
            return fail("loaded snapshot event flags did not classify the raw GRU scores") ? 0 : 1;

        // A promoted dense-causal artifact carries its frozen profile inside
        // the SHA-bound native payload. The analyzer must publish those exact
        // activation thresholds instead of the legacy UI fallback values.
        const auto profiledDir = tempDir.getChildFile("profiled");
        if (! profiledDir.createDirectory())
            return fail("could not create profiled PulseNet fixture directory") ? 0 : 1;
        const auto profiledArtifact = profiledDir.getChildFile("realtime_values.native.json");
        const auto profiledCard = profiledDir.getChildFile("model_card.json");
        auto profiled = JSON::parse(sourceArtifact);
        auto* profiledObject = profiled.getDynamicObject();
        if (profiledObject == nullptr)
            return fail("could not parse PulseNet fixture for profiled binding test") ? 0 : 1;
        profiledObject->setProperty("trainingContracts", makeObj({
            { "targets", makeObj({
                { "schema", strukture::pulsenet::PulseNetNativeModel::kCausalEventTargetSchema },
                { "segmentStrategy", "dense" },
                { "preEventPositiveAllowed", false },
                { "onset", makeObj({
                    { "shape", "causal_binary_impulse" },
                    { "positiveFrameCount", 1 },
                }) },
                { "drumsLikelihood", makeObj({
                    { "shape", "causal_binary_impulse" },
                    { "positiveFrameCount", 1 },
                    { "releaseFrames", 0 },
                }) },
            }) },
        }));
        profiledObject->setProperty("eventThresholdProfile", makeObj({
            { "extractor", strukture::pulsenet::PulseNetNativeModel::kCausalEventExtractorV2 },
            { "scoreAvailability", "feature_frame_end" },
            { "futureFrameLookahead", false },
            { "thresholdProfileId", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" },
            { "releaseRatio", 0.5 },
            { "onset", makeObj({ { "activationThreshold", 0.81 } }) },
            { "drumsLikelihood", makeObj({ { "activationThreshold", 0.82 } }) },
        }));
        if (! profiledArtifact.replaceWithText(JSON::toString(profiled, true)))
            return fail("could not write profiled PulseNet fixture") ? 0 : 1;
        const auto profiledSha = SHA256(profiledArtifact).toHexString();
        if (! profiledCard.replaceWithText(JSON::toString(makeObj({
                { "schema", "strukture.pulsenet_v2.model_card.v1" },
                { "modelId", profiledObject->getProperty("modelId") },
                { "modelVersion", profiledObject->getProperty("modelVersion") },
                { "nativeArtifactPath", profiledArtifact.getFileName() },
                { "nativeArtifactSha256", profiledSha },
            }), true)))
            return fail("could not write profiled PulseNet model card") ? 0 : 1;
        NativeRealtimeAudioAnalyzer profiledAnalyzer;
        if (profiledAnalyzer.loadPulseNetModel(profiledCard).failed())
            return fail("profiled model-card artifact should load") ? 0 : 1;
        const auto profiledSnapshot = profiledAnalyzer.processTestFrame(sine, 48000.0);
        auto* profiledSnapshotObject = profiledSnapshot.getDynamicObject();
        auto* profiledThresholds = profiledSnapshotObject != nullptr
            ? profiledSnapshotObject->getProperty("eventThresholds").getDynamicObject()
            : nullptr;
        auto* publishedProfile = profiledSnapshotObject != nullptr
            ? profiledSnapshotObject->getProperty("eventThresholdProfile").getDynamicObject()
            : nullptr;
        if (profiledThresholds == nullptr || publishedProfile == nullptr
            || std::abs(static_cast<double>(profiledThresholds->getProperty("onset")) - 0.81) > 1.0e-7
            || std::abs(static_cast<double>(profiledThresholds->getProperty("drumsLikelihood")) - 0.82) > 1.0e-7
            || publishedProfile->getProperty("mode").toString()
                != strukture::pulsenet::PulseNetNativeModel::kCausalEventExtractorV2
            || ! static_cast<bool>(publishedProfile->getProperty("stateful"))
            || static_cast<bool>(publishedProfile->getProperty("futureFrameLookahead")))
            return fail("analyzer did not publish the loaded causal threshold profile") ? 0 : 1;

        // If multiple exact frames queue before one message-thread drain, an
        // event in the first frame must remain observable even when the final
        // frame has no event. A very low stateful threshold deterministically
        // fires on the first frame and remains armed-off on the adjacent one.
        const auto deliveryDir = tempDir.getChildFile("frame-delivery");
        if (! deliveryDir.createDirectory())
            return fail("could not create frame-delivery fixture directory") ? 0 : 1;
        const auto deliveryArtifact = deliveryDir.getChildFile("realtime_values.native.json");
        const auto deliveryCard = deliveryDir.getChildFile("model_card.json");
        auto deliveryJson = JSON::parse(JSON::toString(profiled, false));
        auto* deliveryObject = deliveryJson.getDynamicObject();
        auto* deliveryProfile = deliveryObject != nullptr
            ? deliveryObject->getProperty("eventThresholdProfile").getDynamicObject()
            : nullptr;
        if (deliveryObject == nullptr || deliveryProfile == nullptr)
            return fail("could not clone frame-delivery fixture") ? 0 : 1;
        deliveryProfile->getProperty("onset").getDynamicObject()
            ->setProperty("activationThreshold", 1.0e-6);
        deliveryProfile->getProperty("drumsLikelihood").getDynamicObject()
            ->setProperty("activationThreshold", 1.0e-6);
        if (! deliveryArtifact.replaceWithText(JSON::toString(deliveryJson, true)))
            return fail("could not write frame-delivery native fixture") ? 0 : 1;
        if (! deliveryCard.replaceWithText(JSON::toString(makeObj({
                { "schema", "strukture.pulsenet_v2.model_card.v1" },
                { "modelId", deliveryObject->getProperty("modelId") },
                { "modelVersion", deliveryObject->getProperty("modelVersion") },
                { "nativeArtifactPath", deliveryArtifact.getFileName() },
                { "nativeArtifactSha256", SHA256(deliveryArtifact).toHexString() },
            }), true)))
            return fail("could not write frame-delivery model card") ? 0 : 1;

        NativeRealtimeAudioAnalyzer deliveryAnalyzer;
        if (deliveryAnalyzer.loadPulseNetModel(deliveryCard).failed())
            return fail("frame-delivery model should load") ? 0 : 1;
        std::vector<var> emittedFrames;
        deliveryAnalyzer.setSnapshotEmitter(
            [&emittedFrames] (var emitted) { emittedFrames.push_back(std::move(emitted)); });
        const std::vector<float> twoExactFrames(6400, 0.0f);
        const auto delivered = deliveryAnalyzer.processTestExactSampleClockBlocks(
            { twoExactFrames }, 48000.0, true);
        auto* deliveredRows = delivered.getDynamicObject()->getProperty("frames").getArray();
        if (deliveredRows == nullptr || deliveredRows->size() != 2 || emittedFrames.size() != 2)
            return fail("two queued exact frames were not individually preserved and emitted") ? 0 : 1;
        auto* firstDelivered = emittedFrames[0].getDynamicObject();
        auto* secondDelivered = emittedFrames[1].getDynamicObject();
        auto* firstDeliveredValues = firstDelivered != nullptr
            ? firstDelivered->getProperty("values").getDynamicObject()
            : nullptr;
        auto* secondDeliveredValues = secondDelivered != nullptr
            ? secondDelivered->getProperty("values").getDynamicObject()
            : nullptr;
        if (firstDeliveredValues == nullptr || secondDeliveredValues == nullptr
            || ! static_cast<bool>(firstDeliveredValues->getProperty("onsetEvent"))
            || ! static_cast<bool>(firstDeliveredValues->getProperty("drumsEvent"))
            || static_cast<bool>(secondDeliveredValues->getProperty("onsetEvent"))
            || static_cast<bool>(secondDeliveredValues->getProperty("drumsEvent"))
            || static_cast<int64>(secondDelivered->getProperty("analysisFrameIndex")) != 1
            || static_cast<int64>(secondDelivered->getProperty("startSample")) != 3200
            || static_cast<int64>(secondDelivered->getProperty("onsetEventCount")) != 1
            || static_cast<int64>(secondDelivered->getProperty("drumsEventCount")) != 1)
            return fail("first-only queued event was overwritten instead of counted") ? 0 : 1;

        // Queue capacity + 1 complete frames forces one dropped exact frame.
        // A final one-sample partial then proves the GRU/event state resets
        // before any later inference: the low stateful threshold fires again.
        const auto queueCapacity =
            NativeRealtimeAudioAnalyzer::exactFrameQueueCapacityForTests();
        const auto completeFrames = queueCapacity + 1;
        std::vector<float> overflowingStream(
            static_cast<size_t>(completeFrames * 3200 + 1), 0.0f);
        emittedFrames.clear();
        const auto overflowed = deliveryAnalyzer.processTestExactSampleClockBlocks(
            { overflowingStream }, 48000.0, true);
        auto* overflowRows = overflowed.getDynamicObject()->getProperty("frames").getArray();
        if (overflowRows == nullptr
            || static_cast<uint64_t>(overflowRows->size()) != queueCapacity + 1
            || emittedFrames.size() != queueCapacity + 1)
            return fail("queue capacity+1 regression returned the wrong preserved-frame count") ? 0 : 1;
        auto* postGapRow = overflowRows->getLast().getDynamicObject();
        auto* postGapSnapshot = postGapRow != nullptr
            ? postGapRow->getProperty("snapshot").getDynamicObject()
            : nullptr;
        auto* postGapValues = postGapSnapshot != nullptr
            ? postGapSnapshot->getProperty("values").getDynamicObject()
            : nullptr;
        if (postGapRow == nullptr || postGapSnapshot == nullptr || postGapValues == nullptr
            || static_cast<int64>(postGapRow->getProperty("analysisFrameIndex"))
                != static_cast<int64>(queueCapacity + 1)
            || static_cast<int64>(postGapRow->getProperty("startSample"))
                != static_cast<int64>((queueCapacity + 1) * 3200)
            || ! static_cast<bool>(postGapRow->getProperty("discontinuityBeforeFrame"))
            || static_cast<int64>(postGapSnapshot->getProperty("analysisDiscontinuityCount")) != 1
            || static_cast<int64>(postGapSnapshot->getProperty("queueOverflowDroppedFrames")) != 1
            || static_cast<int64>(postGapSnapshot->getProperty("sequentialStateResetCount")) != 1
            || static_cast<bool>(postGapSnapshot->getProperty("continuityResetPending"))
            || ! static_cast<bool>(postGapValues->getProperty("onsetEvent"))
            || ! static_cast<bool>(postGapValues->getProperty("drumsEvent"))
            || static_cast<int64>(postGapSnapshot->getProperty("onsetEventCount")) != 2
            || static_cast<int64>(postGapSnapshot->getProperty("drumsEventCount")) != 2)
            return fail("queue overflow did not mark the gap and reset sequential inference") ? 0 : 1;

        // causal-frame-v3 is duplicated into the model card so the app can
        // fail closed if that human-readable contract diverges from the exact
        // SHA-bound native payload.
        const auto frameDir = tempDir.getChildFile("frame-v3");
        if (! frameDir.createDirectory())
            return fail("could not create causal-frame-v3 fixture directory") ? 0 : 1;
        const auto frameArtifact = frameDir.getChildFile("realtime_values.native.json");
        const auto frameCard = frameDir.getChildFile("model_card.json");
        auto frameJson = JSON::parse(sourceArtifact);
        auto* frameObject = frameJson.getDynamicObject();
        if (frameObject == nullptr)
            return fail("could not parse causal-frame-v3 fixture") ? 0 : 1;
        frameObject->setProperty("trainingContracts", profiledObject->getProperty("trainingContracts"));
        frameObject->getProperty("trainingContracts").getDynamicObject()
            ->setProperty("featureFrames", exactSampleClockFrameContract());
        auto frameThresholdProfile = makeObj({
            { "eventExtraction", strukture::pulsenet::PulseNetNativeModel::kCausalFrameEventExtractionV3 },
            { "extractor", strukture::pulsenet::PulseNetNativeModel::kCausalFrameEventExtractorV3 },
            { "candidateRule", strukture::pulsenet::PulseNetNativeModel::kCausalFrameCandidateRuleV3 },
            { "scoreAvailability", "feature_frame_end" },
            { "maximumEventsPerFramePerHead", 1 },
            { "futureLookaheadFrames", 0 },
            { "refractoryFrames", 0 },
            { "releaseRatio", 1.0 },
            { "releaseThresholdUsed", false },
            { "rearmPolicy", "stateless_each_frame" },
            { "primaryToleranceMs", 100.0 },
            { "featureFrameContract", exactSampleClockFrameContract() },
            { "selectionAlgorithm", "grouped_maximin_margin_with_neighbor_plateau_then_fold_f1_then_full_f1_then_precision_then_threshold_v1" },
            { "thresholdStep", 0.0001 },
            { "selectionMinimumPrecision", 0.82 },
            { "selectionMinimumRecall", 0.62 },
            { "fixedThresholdMatchingAlgorithm", "render_local_maximum_cardinality_v1" },
            { "robustFoldAssignmentAlgorithm", "deterministic_greedy_kit_reference_balance_sha256_v1" },
            { "robustFoldAssignmentSha256", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
            { "robustFoldCount", 7 },
            { "robustGroupCount", 77 },
            { "robustEveryFoldMinimumPrecision", 0.80 },
            { "robustEveryFoldMinimumRecall", 0.60 },
            { "robustNeighborPlateauRequired", true },
            { "onset", frameV3Head(0.0002) },
            { "drumsLikelihood", frameV3Head(0.0002) },
        });
        frameThresholdProfile.getDynamicObject()->setProperty(
            "thresholdProfileId", canonicalDigest(frameThresholdProfile));
        frameObject->setProperty("eventThresholdProfile", frameThresholdProfile);
        if (! frameArtifact.replaceWithText(JSON::toString(frameJson, true)))
            return fail("could not write causal-frame-v3 native fixture") ? 0 : 1;
        const auto frameSha = SHA256(frameArtifact).toHexString();
        const auto writeFrameCard = [&] (const var& profile)
        {
            auto frameCardObject = new DynamicObject();
            frameCardObject->setProperty("schema", "strukture.pulsenet_v2.model_card.v1");
            frameCardObject->setProperty("modelId", frameObject->getProperty("modelId"));
            frameCardObject->setProperty("modelVersion", frameObject->getProperty("modelVersion"));
            frameCardObject->setProperty("nativeArtifactPath", frameArtifact.getFileName());
            frameCardObject->setProperty("nativeArtifactSha256", frameSha);
            frameCardObject->setProperty("nativeArtifactByteCount", frameArtifact.getSize());
            frameCardObject->setProperty("promotionAuthorized", false);
            frameCardObject->setProperty("promotionReady", false);
            frameCardObject->setProperty("appIntegrationReady", false);
            frameCardObject->setProperty("humanApprovalRequired", false);
            frameCardObject->setProperty("humanVerificationRequired", false);
            frameCardObject->setProperty("rights", makeObj({
                { "datasetLicenseId", "cc-by-4.0" },
                { "datasetDoi", "10.5281/zenodo.4599666" },
                { "attributionRequired", true },
                { "localDataOnly", true },
                { "localLabelsOnly", true },
                { "localWeightsOnly", true },
                { "weightsRedistributionAllowed", false },
                { "derivedLabelsDistributionAllowed", false },
                { "publicModelRedistributionAuthorized", false },
            }));
            if (! profile.isVoid())
            {
                frameCardObject->setProperty("eventThresholdProfile", profile);
                frameCardObject->setProperty(
                    "thresholdProfileId",
                    profile.getDynamicObject()->getProperty("thresholdProfileId"));
            }
            return frameCard.replaceWithText(JSON::toString(var(frameCardObject), true));
        };
        if (! writeFrameCard(frameThresholdProfile))
            return fail("could not write causal-frame-v3 model card") ? 0 : 1;

        NativeRealtimeAudioAnalyzer frameAnalyzer;
        const auto frameLoadResult = frameAnalyzer.loadPulseNetModel(frameCard);
        if (frameLoadResult.failed())
            return fail("matching causal-frame-v3 model card should load: "
                        + frameLoadResult.getErrorMessage()) ? 0 : 1;
        const auto firstFrameSnapshot = frameAnalyzer.processTestFrame(sine, 48000.0);
        const auto adjacentFrameSnapshot = frameAnalyzer.processTestFrame(sine, 48000.0);
        auto* firstFrameValues = firstFrameSnapshot.getDynamicObject() != nullptr
            ? firstFrameSnapshot.getDynamicObject()->getProperty("values").getDynamicObject()
            : nullptr;
        auto* adjacentFrameValues = adjacentFrameSnapshot.getDynamicObject() != nullptr
            ? adjacentFrameSnapshot.getDynamicObject()->getProperty("values").getDynamicObject()
            : nullptr;
        if (firstFrameValues == nullptr || adjacentFrameValues == nullptr)
            return fail("analyzer causal-frame-v3 snapshots omitted values") ? 0 : 1;
        if (! static_cast<bool>(firstFrameValues->getProperty("onsetEvent"))
            || ! static_cast<bool>(firstFrameValues->getProperty("drumsEvent"))
            || ! static_cast<bool>(adjacentFrameValues->getProperty("onsetEvent"))
            || ! static_cast<bool>(adjacentFrameValues->getProperty("drumsEvent")))
            return fail("analyzer did not preserve causal-frame-v3 adjacent-frame events: first onset="
                        + firstFrameValues->getProperty("onset").toString()
                        + ", first drums=" + firstFrameValues->getProperty("drumsLikelihood").toString()
                        + ", adjacent onset=" + adjacentFrameValues->getProperty("onset").toString()
                        + ", adjacent drums=" + adjacentFrameValues->getProperty("drumsLikelihood").toString()) ? 0 : 1;

        // The product bridge supplies a fixed native app-data root. A blank
        // project path selects its self-bound active descriptor, while an
        // explicit project path always has precedence. No app-data directory
        // is accepted through the JavaScript start options.
        const auto installedAppData = tempDir.getChildFile("isolated-app-data");
        const auto installedRoot = installedAppData.getChildFile("StruKture")
            .getChildFile("Models").getChildFile("PulseNet");
        const auto receiptScratch = tempDir.getChildFile("installed-receipt.json");
        const auto cardSha = SHA256(frameCard).toHexString().toLowerCase();
        const auto nativeSha = SHA256(frameArtifact).toHexString().toLowerCase();
        const auto installedCard = JSON::parse(frameCard);
        const auto installedRights = installedCard.getDynamicObject()->getProperty("rights");
        const auto evidenceBinding = [] (const String& sha)
        {
            return makeObj({ { "byteCount", var(int64 { 1 }) }, { "sha256", sha } });
        };
        const auto sourceCommit = String::repeatedString("f", 40);
        const auto sourceManifest = String::repeatedString("a", 64);
        const auto finalQualityHead = [&] (const char* name)
        {
            constexpr int truePositive = 90;
            constexpr int falsePositive = 10;
            constexpr int falseNegative = 20;
            constexpr double precision = 0.9;
            constexpr double recall = 90.0 / 110.0;
            constexpr double f1 = 2.0 * precision * recall / (precision + recall);
            return makeObj({
                { "operatingThreshold", frameThresholdProfile.getDynamicObject()
                    ->getProperty(name).getDynamicObject()
                    ->getProperty("activationThreshold") },
                { "thresholdProfileId", frameThresholdProfile.getDynamicObject()
                    ->getProperty("thresholdProfileId") },
                { "truePositive", truePositive },
                { "falsePositive", falsePositive },
                { "falseNegative", falseNegative },
                { "candidateEventCount", truePositive + falsePositive },
                { "referenceEventCount", truePositive + falseNegative },
                { "precision", precision },
                { "recall", recall },
                { "f1", f1 },
                { "minimumPrecision", 0.8 },
                { "minimumRecall", 0.6 },
                { "qualityPass", true },
            });
        };
        auto receiptBase = makeObj({
            { "schema", "strukture.pulsenet.slakh_local_integration.v1" },
            { "status", "local_external_integration_passed" },
            { "localReleaseBundleSchema", "strukture.pulsenet.slakh_local_release_bundle.v1" },
            { "modelId", frameObject->getProperty("modelId") },
            { "modelVersion", frameObject->getProperty("modelVersion") },
            { "thresholdProfileId", frameThresholdProfile.getDynamicObject()
                ->getProperty("thresholdProfileId") },
            { "eventThresholdProfile", frameThresholdProfile },
            { "artifacts", makeObj({
                { "modelCard", makeObj({
                    { "fileName", "model_card.json" },
                    { "byteCount", var(frameCard.getSize()) },
                    { "sha256", cardSha },
                }) },
                { "nativeArtifact", makeObj({
                    { "fileName", "realtime_values.native.json" },
                    { "byteCount", var(frameArtifact.getSize()) },
                    { "sha256", nativeSha },
                }) },
            }) },
            { "artifactInventory", var(Array<var> {
                "model_card.json", "realtime_values.native.json", "promotion_receipt.json"
            }) },
            { "artifactPreservation", makeObj({
                { "modelCardByteIdentical", true },
                { "nativeArtifactByteIdentical", true },
                { "modelCardRewritten", false },
                { "nativeArtifactRepackaged", false },
            }) },
            { "authorities", makeObj({
                { "portableFinalSeal", makeObj({
                    { "byteCount", var(int64 { 1 }) },
                    { "sha256", String::repeatedString("b", 64) },
                    { "sealId", String::repeatedString("c", 64) },
                }) },
                { "appRuntimeStagingSmoke", makeObj({
                    { "byteCount", var(int64 { 1 }) },
                    { "sha256", String::repeatedString("d", 64) },
                    { "reportDigest", String::repeatedString("e", 64) },
                    { "sourceCommit", sourceCommit },
                    { "sourceManifestDigest", sourceManifest },
                }) },
            }) },
            { "finalQuality", makeObj({
                { "matchingScope", "render_local" },
                { "fixedThresholdMatchingAlgorithm", "render_local_maximum_cardinality_v1" },
                { "primaryToleranceMs", 100.0 },
                { "onset", finalQualityHead("onset") },
                { "drumsLikelihood", finalQualityHead("drumsLikelihood") },
            }) },
            { "oneUsePublisherTest", makeObj({
                { "logicalFinalSetId", String::repeatedString("1", 64) },
                { "runId", String::repeatedString("2", 64) },
                { "freezeId", String::repeatedString("3", 64) },
                { "consumptionId", String::repeatedString("4", 64) },
                { "reportDigest", String::repeatedString("5", 64) },
                { "outcomeId", String::repeatedString("6", 64) },
                { "publisherTestTrackCount", 151 },
                { "allTracksEvaluatedExactlyOnce", true },
                { "retryAllowed", false },
            }) },
            { "appRuntime", makeObj({
                { "certified", true },
                { "integrationAttempted", true },
                { "buildConfiguration", "Release" },
                { "sourceCommit", sourceCommit },
                { "sourceManifestDigest", sourceManifest },
                { "platforms", var(Array<var> { makeObj({
                    { "platformId", "mac-arm64-test" },
                    { "reportDigest", String::repeatedString("7", 64) },
                    { "appOwnedReportDigest", String::repeatedString("8", 64) },
                    { "appOwnedReceiptCanonicalSha256", String::repeatedString("9", 64) },
                    { "appExecutable", evidenceBinding(String::repeatedString("a", 64)) },
                    { "auditExecutable", evidenceBinding(String::repeatedString("b", 64)) },
                    { "sourceManifest", evidenceBinding(String::repeatedString("c", 64)) },
                }) }) },
            }) },
            { "rights", installedRights },
            { "localExternalIntegration", makeObj({
                { "authorized", true },
                { "scope", "local_external_app_runtime_and_continuous_training" },
                { "trainingAuthorized", true },
                { "trainingBlocked", false },
                { "humanApprovalRequired", false },
                { "humanVerificationRequired", false },
            }) },
            { "publicDistribution", makeObj({
                { "authorized", false },
                { "weightsRedistributionAllowed", false },
                { "derivedLabelsDistributionAllowed", false },
                { "datasetSourceFilesDistributionAllowed", false },
                { "legalAuthorityClaimed", false },
            }) },
            { "promotionAuthorized", true },
            { "promotionScope", "local_external_integration_only" },
            { "integrityBoundNotOriginSigned", true },
            { "cryptographicAuthenticityClaimed", false },
            { "localExternalIntegrationAuthorized", true },
            { "trainingAuthorized", true },
            { "trainingBlocked", false },
            { "publicDistributionAuthorized", false },
            { "weightsRedistributionAllowed", false },
            { "derivedLabelsDistributionAllowed", false },
            { "datasetSourceFilesDistributionAllowed", false },
            { "appRuntimeCertified", true },
            { "appIntegrationAttempted", true },
            { "humanApprovalRequired", false },
            { "humanVerificationRequired", false },
            { "blockers", var(Array<var> {}) },
        });
        receiptBase = JSON::parse(JSON::toString(receiptBase, false));
        const auto receiptId = canonicalDigest(receiptBase);
        receiptBase.getDynamicObject()->setProperty("receiptId", receiptId);
        if (! receiptScratch.replaceWithText(JSON::toString(receiptBase, true)))
            return fail("could not write installed-default receipt fixture") ? 0 : 1;
        const auto receiptSha = SHA256(receiptScratch).toHexString().toLowerCase();
        const auto bundleIdentity = makeObj({
            { "schema", "strukture.pulsenet.local_bundle_identity.v1" },
            { "modelCard", makeObj({
                { "byteCount", var(frameCard.getSize()) }, { "sha256", cardSha },
            }) },
            { "nativeArtifact", makeObj({
                { "byteCount", var(frameArtifact.getSize()) }, { "sha256", nativeSha },
            }) },
            { "promotionReceipt", makeObj({
                { "byteCount", var(receiptScratch.getSize()) },
                { "sha256", receiptSha }, { "receiptId", receiptId },
            }) },
        });
        const auto bundleId = canonicalDigest(bundleIdentity);
        const auto relativeDirectory = "bundles/" + bundleId;
        const auto installedBundle = installedRoot.getChildFile(relativeDirectory);
        if (! installedBundle.createDirectory()
            || ! frameCard.copyFileTo(installedBundle.getChildFile("model_card.json"))
            || ! frameArtifact.copyFileTo(
                installedBundle.getChildFile("realtime_values.native.json"))
            || ! receiptScratch.copyFileTo(
                installedBundle.getChildFile("promotion_receipt.json")))
            return fail("could not create installed-default bundle fixture") ? 0 : 1;

        const auto binding = [&] (const String& filename, int64 bytes, const String& sha)
        {
            return makeObj({
                { "relativePath", relativeDirectory + "/" + filename },
                { "byteCount", var(bytes) },
                { "sha256", sha },
            });
        };
        auto activeDescriptor = makeObj({
            { "bundleId", bundleId },
            { "relativeDirectory", relativeDirectory },
            { "receiptId", receiptId },
            { "modelId", frameObject->getProperty("modelId") },
            { "modelVersion", frameObject->getProperty("modelVersion") },
            { "thresholdProfileId", frameThresholdProfile.getDynamicObject()
                ->getProperty("thresholdProfileId") },
            { "modelCard", binding("model_card.json", frameCard.getSize(), cardSha) },
            { "nativeArtifact", binding(
                "realtime_values.native.json", frameArtifact.getSize(), nativeSha) },
            { "promotionReceipt", binding(
                "promotion_receipt.json", receiptScratch.getSize(), receiptSha) },
        });
        const auto writeLegacyPointer = [&] (const var& descriptor,
                                              const var& previous,
                                              bool validSelfHash)
        {
            auto pointer = makeObj({
                { "schema", "strukture.pulsenet.active_model.v1" },
                { "generation", var(int64 { 1 }) },
                { "activatedAt", "2026-07-14T12:00:00Z" },
                { "reason", "activate" },
                { "active", descriptor },
                { "previous", previous },
            });
            auto activationId = canonicalDigest(pointer);
            if (! validSelfHash)
                activationId = String::repeatedString("0", 64);
            pointer.getDynamicObject()->setProperty("activationId", activationId);
            return installedRoot.getChildFile("active_model.json")
                .replaceWithText(JSON::toString(pointer, true));
        };
        const auto writePointer = [&] (const var& descriptor, bool validSelfHash)
        {
            return writeLegacyPointer(descriptor, var(), validSelfHash);
        };
        auto disabledState = makeObj({
            { "schema", "strukture.pulsenet.disabled_model_state.v1" },
            { "state", "disabled" },
        });
        disabledState.getDynamicObject()->setProperty(
            "stateId", canonicalDigest(disabledState));
        const auto writeV2Pointer = [&] (const var& active, const var& previous,
                                         const String& reason)
        {
            auto pointer = makeObj({
                { "schema", "strukture.pulsenet.active_model.v2" },
                { "generation", var(int64 { 2 }) },
                { "activatedAt", "2026-07-14T12:01:00Z" },
                { "reason", reason },
                { "active", active },
                { "previous", previous },
            });
            pointer.getDynamicObject()->setProperty(
                "activationId", canonicalDigest(pointer));
            return installedRoot.getChildFile("active_model.json")
                .replaceWithText(JSON::toString(pointer, true));
        };
        if (! writePointer(activeDescriptor, true))
            return fail("could not write installed-default pointer fixture") ? 0 : 1;

        NativeRealtimeAudioAnalyzer installedAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        installedAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto installedStart = installedAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* installedStartObject = installedStart.getDynamicObject();
        auto* installedSnapshot = installedStartObject != nullptr
            ? installedStartObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (installedStartObject == nullptr || installedSnapshot == nullptr
            || ! static_cast<bool>(installedStartObject->getProperty("ok"))
            || ! static_cast<bool>(installedSnapshot->getProperty("modelLoaded"))
            || installedSnapshot->getProperty("modelSelectionSource").toString()
                != "installed_default"
            || installedSnapshot->getProperty("bundleId").toString() != bundleId)
            return fail("valid installed-default bundle did not load through blank-path start: "
                        + (installedStartObject != nullptr
                            ? installedStartObject->getProperty("error").toString()
                            : String("missing start result"))) ? 0 : 1;
        const auto installedPointer = JSON::parse(installedRoot.getChildFile("active_model.json"));
        const auto expectedActivationId = installedPointer.getDynamicObject()
            ->getProperty("activationId").toString();
        if (installedSnapshot->getProperty("activationId").toString()
                != expectedActivationId)
            return fail("installed-default snapshot omitted activation identity") ? 0 : 1;
        installedAnalyzer.stop();

        if (! writeV2Pointer(disabledState, activeDescriptor, "rollback"))
            return fail("could not write disabled installed-default pointer fixture") ? 0 : 1;
        NativeRealtimeAudioAnalyzer disabledAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        if (disabledAnalyzer.loadPulseNetModel(frameCard).failed()
            || ! disabledAnalyzer.isPulseNetModelLoaded())
            return fail("could not preload model before disabled-state regression") ? 0 : 1;
        disabledAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto disabledStart = disabledAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* disabledObject = disabledStart.getDynamicObject();
        auto* disabledSnapshot = disabledObject != nullptr
            ? disabledObject->getProperty("snapshot").getDynamicObject() : nullptr;
        const auto disabledPointer = JSON::parse(
            installedRoot.getChildFile("active_model.json"));
        const auto disabledActivationId = disabledPointer.getDynamicObject()
            ->getProperty("activationId").toString();
        if (disabledObject == nullptr || disabledSnapshot == nullptr
            || ! static_cast<bool>(disabledObject->getProperty("ok"))
            || static_cast<bool>(disabledSnapshot->getProperty("modelLoaded"))
            || disabledAnalyzer.isPulseNetModelLoaded()
            || disabledSnapshot->getProperty("modelSelectionSource").toString()
                != "installed_disabled"
            || disabledSnapshot->getProperty("activationId").toString()
                != disabledActivationId
            || disabledSnapshot->getProperty("bundleId").toString().isNotEmpty()
            || disabledSnapshot->getProperty("error").toString().isNotEmpty())
            return fail("self-bound disabled pointer did not clear the installed model") ? 0 : 1;
        disabledAnalyzer.stop();

        const auto installedPointerFailsClosed = [&] (const String& expectedError = {})
        {
            NativeRealtimeAudioAnalyzer probeAnalyzer(
                std::make_unique<FakeNativeSystemAudioCapture>(
                    std::vector<std::vector<float>> {}));
            probeAnalyzer.setInstalledPulseNetRoot(installedRoot);
            const auto started = probeAnalyzer.start(makeObj({
                { "captureSource", "system_loopback" },
            }));
            auto* object = started.getDynamicObject();
            auto* probeSnapshot = object != nullptr
                ? object->getProperty("snapshot").getDynamicObject() : nullptr;
            return object != nullptr && probeSnapshot != nullptr
                && ! static_cast<bool>(object->getProperty("ok"))
                && probeSnapshot->getProperty("status").toString() == "model_error"
                && ! static_cast<bool>(probeSnapshot->getProperty("modelLoaded"))
                && (expectedError.isEmpty()
                    || object->getProperty("error").toString() == expectedError);
        };

        if (! writeLegacyPointer(activeDescriptor, activeDescriptor, true))
            return fail("could not write legacy active/previous alias fixture") ? 0 : 1;
        if (! installedPointerFailsClosed(
                "PulseNet active and previous model states must differ"))
            return fail("legacy active/previous alias did not fail closed") ? 0 : 1;

        auto lowercaseMetadataAlias = JSON::parse(
            JSON::toString(activeDescriptor, false));
        auto* lowercaseMetadataObject = lowercaseMetadataAlias.getDynamicObject();
        lowercaseMetadataObject->setProperty(
            "receiptId", String::repeatedString("0", 64));
        lowercaseMetadataObject->setProperty(
            "thresholdProfileId", String::repeatedString("1", 64));
        lowercaseMetadataObject->setProperty(
            "modelId", "strukture.pulsenet.realtime.v2.metadata-variant");
        lowercaseMetadataObject->setProperty("modelVersion", "metadata-variant");
        for (const auto* bindingName : {
                "modelCard", "nativeArtifact", "promotionReceipt"
            })
            lowercaseMetadataObject->getProperty(bindingName).getDynamicObject()
                ->setProperty("sha256", String::repeatedString("2", 64));
        if (! writeLegacyPointer(activeDescriptor, lowercaseMetadataAlias, true))
            return fail("could not write lowercase same-bundle metadata alias fixture")
                ? 0 : 1;
        if (! installedPointerFailsClosed(
                "PulseNet active and previous model states must differ"))
            return fail("lowercase same-bundle metadata alias did not fail by identity")
                ? 0 : 1;

        auto uppercaseIdentityAlias = JSON::parse(
            JSON::toString(activeDescriptor, false));
        auto* uppercaseIdentityObject = uppercaseIdentityAlias.getDynamicObject();
        uppercaseIdentityObject->setProperty(
            "receiptId", uppercaseIdentityObject->getProperty("receiptId")
                             .toString().toUpperCase());
        uppercaseIdentityObject->setProperty(
            "thresholdProfileId",
            uppercaseIdentityObject->getProperty("thresholdProfileId")
                .toString().toUpperCase());
        if (! writeLegacyPointer(activeDescriptor, uppercaseIdentityAlias, true))
            return fail("could not write legacy uppercase-identity alias fixture") ? 0 : 1;
        if (! installedPointerFailsClosed())
            return fail("legacy uppercase receipt/profile alias did not fail closed") ? 0 : 1;

        auto uppercaseArtifactAlias = JSON::parse(
            JSON::toString(activeDescriptor, false));
        auto* uppercaseArtifactObject = uppercaseArtifactAlias.getDynamicObject();
        auto* uppercaseCardBinding = uppercaseArtifactObject->getProperty("modelCard")
            .getDynamicObject();
        uppercaseCardBinding->setProperty(
            "sha256", uppercaseCardBinding->getProperty("sha256")
                          .toString().toUpperCase());
        if (! writeLegacyPointer(activeDescriptor, uppercaseArtifactAlias, true))
            return fail("could not write legacy uppercase-artifact alias fixture") ? 0 : 1;
        if (! installedPointerFailsClosed())
            return fail("legacy uppercase artifact-SHA alias did not fail closed") ? 0 : 1;

        if (! writePointer(activeDescriptor, true))
            return fail("could not restore active pointer before final-inventory fixture")
                ? 0 : 1;
        const auto unexpectedInventoryFile = installedBundle.getChildFile(
            "unexpected-final-boundary-entry.json");
        bool wroteUnexpectedInventoryFile = false;
        setInstalledModelFinalRevalidationTestHook([&]
        {
            wroteUnexpectedInventoryFile = unexpectedInventoryFile.replaceWithText("{}\n");
        });
        if (! installedPointerFailsClosed(
                "PulseNet installed bundle changed while it was being activated")
            || ! wroteUnexpectedInventoryFile)
            return fail("final active-bundle inventory mutation did not fail closed") ? 0 : 1;
        if (! unexpectedInventoryFile.deleteFile())
            return fail("could not remove final-inventory mutation fixture") ? 0 : 1;

#if ! JUCE_WINDOWS
        if (! writePointer(activeDescriptor, true))
            return fail("could not restore active pointer before final-symlink fixture")
                ? 0 : 1;
        const auto activePointerForMutation = installedRoot.getChildFile(
            "active_model.json");
        const auto activePointerMutationTarget = tempDir.getChildFile(
            "active-pointer-final-revalidation-target.json");
        bool replacedPointerWithSymlink = false;
        setInstalledModelFinalRevalidationTestHook([&]
        {
            replacedPointerWithSymlink = activePointerForMutation.copyFileTo(
                    activePointerMutationTarget)
                && activePointerForMutation.deleteFile()
                && activePointerMutationTarget.createSymbolicLink(
                    activePointerForMutation, false);
        });
        if (! installedPointerFailsClosed(
                "PulseNet installed bundle changed while it was being activated")
            || ! replacedPointerWithSymlink)
            return fail("final active-pointer symlink mutation did not fail closed") ? 0 : 1;
        if (! activePointerForMutation.isSymbolicLink()
            || ! activePointerForMutation.deleteFile()
            || ! activePointerMutationTarget.deleteFile())
            return fail("could not clean final active-pointer symlink fixture") ? 0 : 1;
#endif

        if (! writeV2Pointer(disabledState, activeDescriptor, "rollback"))
            return fail("could not restore disabled pointer after legacy alias fixture") ? 0 : 1;

        const auto previousNative = installedBundle.getChildFile(
            "realtime_values.native.json");
        const auto previousNativeBackup = tempDir.getChildFile(
            "previous-native-backup.json");
        if (! previousNative.moveFileTo(previousNativeBackup))
            return fail("could not remove previous native artifact fixture") ? 0 : 1;
        if (! installedPointerFailsClosed())
            return fail("disabled pointer accepted a missing previous artifact") ? 0 : 1;
        if (! previousNativeBackup.moveFileTo(previousNative))
            return fail("could not restore previous native artifact fixture") ? 0 : 1;

        const auto previousCard = installedBundle.getChildFile("model_card.json");
        if (! previousCard.replaceWithText("{}"))
            return fail("could not tamper previous model-card fixture") ? 0 : 1;
        if (! installedPointerFailsClosed())
            return fail("disabled pointer accepted tampered previous content") ? 0 : 1;
        if (! previousCard.deleteFile() || ! frameCard.copyFileTo(previousCard))
            return fail("could not restore previous model-card fixture") ? 0 : 1;

        auto semanticallyInvalidReceipt = JSON::parse(JSON::toString(receiptBase, false));
        auto* invalidReceiptObject = semanticallyInvalidReceipt.getDynamicObject();
        invalidReceiptObject->setProperty("promotionAuthorized", false);
        invalidReceiptObject->setProperty(
            "blockers", var(Array<var> { "coherently_rehashed_semantic_invalidity" }));
        invalidReceiptObject->getProperty("appRuntime").getDynamicObject()
            ->setProperty("certified", false);
        invalidReceiptObject->getProperty("finalQuality").getDynamicObject()
            ->getProperty("onset").getDynamicObject()->setProperty("qualityPass", false);
        invalidReceiptObject->removeProperty("receiptId");
        const auto invalidReceiptId = canonicalDigest(semanticallyInvalidReceipt);
        invalidReceiptObject->setProperty("receiptId", invalidReceiptId);
        const auto invalidReceiptScratch = tempDir.getChildFile(
            "coherently-invalid-promotion-receipt.json");
        if (! invalidReceiptScratch.replaceWithText(
                JSON::toString(semanticallyInvalidReceipt, true)))
            return fail("could not write coherently invalid receipt fixture") ? 0 : 1;
        const auto invalidReceiptSha = SHA256(invalidReceiptScratch)
            .toHexString().toLowerCase();
        const auto invalidBundleIdentity = makeObj({
            { "schema", "strukture.pulsenet.local_bundle_identity.v1" },
            { "modelCard", makeObj({
                { "byteCount", var(frameCard.getSize()) }, { "sha256", cardSha },
            }) },
            { "nativeArtifact", makeObj({
                { "byteCount", var(frameArtifact.getSize()) }, { "sha256", nativeSha },
            }) },
            { "promotionReceipt", makeObj({
                { "byteCount", var(invalidReceiptScratch.getSize()) },
                { "sha256", invalidReceiptSha }, { "receiptId", invalidReceiptId },
            }) },
        });
        const auto invalidBundleId = canonicalDigest(invalidBundleIdentity);
        const auto invalidRelativeDirectory = "bundles/" + invalidBundleId;
        const auto invalidInstalledBundle = installedRoot.getChildFile(
            invalidRelativeDirectory);
        if (! invalidInstalledBundle.createDirectory()
            || ! frameCard.copyFileTo(
                invalidInstalledBundle.getChildFile("model_card.json"))
            || ! frameArtifact.copyFileTo(
                invalidInstalledBundle.getChildFile("realtime_values.native.json"))
            || ! invalidReceiptScratch.copyFileTo(
                invalidInstalledBundle.getChildFile("promotion_receipt.json")))
            return fail("could not publish coherently invalid prior bundle fixture") ? 0 : 1;
        const auto invalidBinding = [&] (const String& filename, int64 bytes,
                                         const String& sha)
        {
            return makeObj({
                { "relativePath", invalidRelativeDirectory + "/" + filename },
                { "byteCount", var(bytes) }, { "sha256", sha },
            });
        };
        const auto invalidPreviousDescriptor = makeObj({
            { "bundleId", invalidBundleId },
            { "relativeDirectory", invalidRelativeDirectory },
            { "receiptId", invalidReceiptId },
            { "modelId", frameObject->getProperty("modelId") },
            { "modelVersion", frameObject->getProperty("modelVersion") },
            { "thresholdProfileId", frameThresholdProfile.getDynamicObject()
                ->getProperty("thresholdProfileId") },
            { "modelCard", invalidBinding(
                "model_card.json", frameCard.getSize(), cardSha) },
            { "nativeArtifact", invalidBinding(
                "realtime_values.native.json", frameArtifact.getSize(), nativeSha) },
            { "promotionReceipt", invalidBinding(
                "promotion_receipt.json", invalidReceiptScratch.getSize(),
                invalidReceiptSha) },
        });
        if (! writeV2Pointer(disabledState, invalidPreviousDescriptor, "rollback"))
            return fail("could not point at coherently invalid prior bundle") ? 0 : 1;
        if (! installedPointerFailsClosed())
            return fail("disabled pointer accepted coherently rehashed semantic invalidity")
                ? 0 : 1;

        const auto invalidPreviousError =
            "PulseNet active_model.json previous bundle is invalid: "
            "PulseNet promotion receipt identity or authority is invalid";
        if (! writeLegacyPointer(activeDescriptor, invalidPreviousDescriptor, true))
            return fail("could not write legacy invalid-previous-content fixture") ? 0 : 1;
        if (! installedPointerFailsClosed(invalidPreviousError))
            return fail("legacy active pointer accepted invalid previous bundle content")
                ? 0 : 1;
        if (! writeV2Pointer(activeDescriptor, invalidPreviousDescriptor, "activate"))
            return fail("could not write v2 invalid-previous-content fixture") ? 0 : 1;
        if (! installedPointerFailsClosed(invalidPreviousError))
            return fail("v2 active pointer accepted invalid previous bundle content") ? 0 : 1;
        if (! writeV2Pointer(disabledState, activeDescriptor, "rollback"))
            return fail("could not restore pointer after semantic-invalidity fixture") ? 0 : 1;

        const auto pointerFileForStrictness = installedRoot.getChildFile("active_model.json");
        auto uppercaseActivationPointer = JSON::parse(pointerFileForStrictness);
        auto* uppercaseActivationObject = uppercaseActivationPointer.getDynamicObject();
        uppercaseActivationObject->setProperty(
            "activationId", uppercaseActivationObject->getProperty("activationId")
                                .toString().toUpperCase());
        if (! pointerFileForStrictness.replaceWithText(
                JSON::toString(uppercaseActivationPointer, true)))
            return fail("could not write uppercase activationId fixture") ? 0 : 1;
        if (! installedPointerFailsClosed())
            return fail("uppercase activationId did not fail closed") ? 0 : 1;

        if (! writeV2Pointer(disabledState, activeDescriptor, "rollback"))
            return fail("could not restore pointer before activatedAt type fixture") ? 0 : 1;
        auto nonStringActivatedAtPointer = JSON::parse(pointerFileForStrictness);
        auto* nonStringActivatedAtObject = nonStringActivatedAtPointer.getDynamicObject();
        nonStringActivatedAtObject->setProperty("activatedAt", var(int64 { 123 }));
        nonStringActivatedAtObject->removeProperty("activationId");
        nonStringActivatedAtObject->setProperty(
            "activationId", canonicalDigest(nonStringActivatedAtPointer));
        if (! pointerFileForStrictness.replaceWithText(
                JSON::toString(nonStringActivatedAtPointer, true)))
            return fail("could not write non-string activatedAt fixture") ? 0 : 1;
        if (! installedPointerFailsClosed())
            return fail("non-string activatedAt did not fail closed") ? 0 : 1;
        if (! writeV2Pointer(disabledState, activeDescriptor, "rollback"))
            return fail("could not restore valid disabled pointer fixture") ? 0 : 1;

        auto tamperedDisabledState = JSON::parse(JSON::toString(disabledState, false));
        tamperedDisabledState.getDynamicObject()->setProperty(
            "stateId", String::repeatedString("0", 64));
        if (! writeV2Pointer(tamperedDisabledState, activeDescriptor, "rollback"))
            return fail("could not write tampered disabled-state fixture") ? 0 : 1;
        NativeRealtimeAudioAnalyzer tamperedDisabledAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        tamperedDisabledAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto tamperedDisabledStart = tamperedDisabledAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* tamperedDisabledObject = tamperedDisabledStart.getDynamicObject();
        auto* tamperedDisabledSnapshot = tamperedDisabledObject != nullptr
            ? tamperedDisabledObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (tamperedDisabledObject == nullptr || tamperedDisabledSnapshot == nullptr
            || static_cast<bool>(tamperedDisabledObject->getProperty("ok"))
            || tamperedDisabledSnapshot->getProperty("status").toString() != "model_error"
            || static_cast<bool>(tamperedDisabledSnapshot->getProperty("modelLoaded")))
            return fail("tampered disabled pointer did not fail closed") ? 0 : 1;

        if (! writeV2Pointer(var(), activeDescriptor, "rollback"))
            return fail("could not write missing v2 active-state fixture") ? 0 : 1;
        NativeRealtimeAudioAnalyzer missingStateAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        missingStateAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto missingStateStart = missingStateAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* missingStateObject = missingStateStart.getDynamicObject();
        auto* missingStateSnapshot = missingStateObject != nullptr
            ? missingStateObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (missingStateObject == nullptr || missingStateSnapshot == nullptr
            || static_cast<bool>(missingStateObject->getProperty("ok"))
            || missingStateSnapshot->getProperty("status").toString() != "model_error"
            || static_cast<bool>(missingStateSnapshot->getProperty("modelLoaded")))
            return fail("missing v2 active state did not fail closed") ? 0 : 1;
        if (! writePointer(activeDescriptor, true))
            return fail("could not restore legacy installed pointer fixture") ? 0 : 1;

        const auto absentRoot = tempDir.getChildFile("absent-app-data")
            .getChildFile("StruKture").getChildFile("Models").getChildFile("PulseNet");
        NativeRealtimeAudioAnalyzer absentAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        absentAnalyzer.setInstalledPulseNetRoot(absentRoot);
        const auto absentStart = absentAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* absentStartObject = absentStart.getDynamicObject();
        auto* absentSnapshot = absentStartObject != nullptr
            ? absentStartObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (absentStartObject == nullptr || absentSnapshot == nullptr
            || ! static_cast<bool>(absentStartObject->getProperty("ok"))
            || static_cast<bool>(absentSnapshot->getProperty("modelLoaded"))
            || absentSnapshot->getProperty("modelSelectionSource").toString() != "none")
            return fail("absent installed pointer did not preserve no-model behavior") ? 0 : 1;
        absentAnalyzer.stop();

        if (! writePointer(activeDescriptor, false))
            return fail("could not write malformed pointer fixture") ? 0 : 1;
        NativeRealtimeAudioAnalyzer malformedAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        malformedAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto malformedStart = malformedAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* malformedObject = malformedStart.getDynamicObject();
        auto* malformedSnapshot = malformedObject != nullptr
            ? malformedObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (malformedObject == nullptr || malformedSnapshot == nullptr
            || static_cast<bool>(malformedObject->getProperty("ok"))
            || malformedSnapshot->getProperty("status").toString() != "model_error"
            || static_cast<bool>(malformedSnapshot->getProperty("modelLoaded")))
            return fail("malformed installed pointer did not fail closed") ? 0 : 1;

        // Explicit project selection wins even while the installed pointer is
        // malformed; it never reads or trusts that app-owned default.
        NativeRealtimeAudioAnalyzer precedenceAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        precedenceAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto precedenceStart = precedenceAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
            { "modelCardPath", frameCard.getFullPathName() },
        }));
        auto* precedenceObject = precedenceStart.getDynamicObject();
        auto* precedenceSnapshot = precedenceObject != nullptr
            ? precedenceObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (precedenceObject == nullptr || precedenceSnapshot == nullptr
            || ! static_cast<bool>(precedenceObject->getProperty("ok"))
            || ! static_cast<bool>(precedenceSnapshot->getProperty("modelLoaded"))
            || precedenceSnapshot->getProperty("modelSelectionSource").toString()
                != "explicit_project_path"
            || precedenceSnapshot->getProperty("bundleId").toString().isNotEmpty()
            || precedenceSnapshot->getProperty("activationId").toString().isNotEmpty())
            return fail("explicit project model did not take precedence over installed default") ? 0 : 1;
        precedenceAnalyzer.stop();

        auto mismatchedDescriptor = JSON::parse(JSON::toString(activeDescriptor, false));
        mismatchedDescriptor.getDynamicObject()->getProperty("nativeArtifact")
            .getDynamicObject()->setProperty("sha256", String::repeatedString("f", 64));
        if (! writePointer(mismatchedDescriptor, true))
            return fail("could not write mismatched pointer fixture") ? 0 : 1;
        NativeRealtimeAudioAnalyzer mismatchAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        mismatchAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto mismatchStart = mismatchAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* mismatchObject = mismatchStart.getDynamicObject();
        auto* mismatchSnapshot = mismatchObject != nullptr
            ? mismatchObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (mismatchObject == nullptr || mismatchSnapshot == nullptr
            || static_cast<bool>(mismatchObject->getProperty("ok"))
            || mismatchSnapshot->getProperty("status").toString() != "model_error"
            || static_cast<bool>(mismatchSnapshot->getProperty("modelLoaded")))
            return fail("mismatched installed bundle did not fail closed") ? 0 : 1;
        if (! writePointer(activeDescriptor, true))
            return fail("could not restore installed pointer fixture") ? 0 : 1;
#if ! JUCE_WINDOWS
        const auto pointerFile = installedRoot.getChildFile("active_model.json");
        const auto pointerTarget = tempDir.getChildFile("active-model-symlink-target.json");
        if (! pointerFile.copyFileTo(pointerTarget) || ! pointerFile.deleteFile()
            || ! pointerTarget.createSymbolicLink(pointerFile, false))
            return fail("could not create installed pointer symlink fixture") ? 0 : 1;
        NativeRealtimeAudioAnalyzer symlinkAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> {}));
        symlinkAnalyzer.setInstalledPulseNetRoot(installedRoot);
        const auto symlinkStart = symlinkAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* symlinkObject = symlinkStart.getDynamicObject();
        auto* symlinkSnapshot = symlinkObject != nullptr
            ? symlinkObject->getProperty("snapshot").getDynamicObject() : nullptr;
        if (symlinkObject == nullptr || symlinkSnapshot == nullptr
            || static_cast<bool>(symlinkObject->getProperty("ok"))
            || symlinkSnapshot->getProperty("status").toString() != "model_error"
            || static_cast<bool>(symlinkSnapshot->getProperty("modelLoaded")))
            return fail("symbolic-link installed pointer did not fail closed") ? 0 : 1;
        if (! pointerFile.deleteFile() || ! writePointer(activeDescriptor, true))
            return fail("could not restore pointer after symlink regression") ? 0 : 1;
#endif

        if (! writeFrameCard({})
            || frameAnalyzer.loadPulseNetModel(frameCard).wasOk()
            || frameAnalyzer.isPulseNetModelLoaded())
            return fail("missing causal-frame-v3 model-card profile did not fail closed") ? 0 : 1;
        auto tamperedFrameProfile = JSON::parse(JSON::toString(frameThresholdProfile, false));
        tamperedFrameProfile.getDynamicObject()->setProperty("candidateRule", "wrong");
        if (! writeFrameCard(tamperedFrameProfile)
            || frameAnalyzer.loadPulseNetModel(frameCard).wasOk()
            || frameAnalyzer.isPulseNetModelLoaded())
            return fail("tampered causal-frame-v3 model-card profile did not fail closed") ? 0 : 1;

        const auto rejectedStart = cardAnalyzer.start(makeObj({
            { "captureSource", "hardware_input" },
            { "modelCardPath", tempDir.getChildFile("missing-model.json").getFullPathName() },
        }));
        auto* rejectedStartObject = rejectedStart.getDynamicObject();
        auto* rejectedStartSnapshot = rejectedStartObject != nullptr
            ? rejectedStartObject->getProperty("snapshot").getDynamicObject()
            : nullptr;
        auto* rejectedStartValues = rejectedStartSnapshot != nullptr
            ? rejectedStartSnapshot->getProperty("values").getDynamicObject()
            : nullptr;
        if (rejectedStartObject == nullptr
            || static_cast<bool>(rejectedStartObject->getProperty("ok"))
            || rejectedStartSnapshot == nullptr
            || rejectedStartSnapshot->getProperty("status").toString() != "model_error"
            || static_cast<bool>(rejectedStartSnapshot->getProperty("active"))
            || static_cast<bool>(rejectedStartSnapshot->getProperty("modelLoaded"))
            || rejectedStartSnapshot->getProperty("modelId").toString().isNotEmpty()
            || rejectedStartSnapshot->getProperty("modelVersion").toString().isNotEmpty()
            || rejectedStartValues == nullptr
            || ! rejectedStartValues->getProperty("onsetEvent").isBool()
            || ! rejectedStartValues->getProperty("drumsEvent").isBool()
            || static_cast<bool>(rejectedStartValues->getProperty("onsetEvent"))
            || static_cast<bool>(rejectedStartValues->getProperty("drumsEvent"))
            || cardAnalyzer.isPulseNetModelLoaded())
            return fail("failed explicit-model start must return its cleared fail-closed snapshot") ? 0 : 1;
        if (cardAnalyzer.loadPulseNetModel(card).failed())
            return fail("could not reload valid model before empty-path restart test") ? 0 : 1;

        // A new start is an explicit model-selection boundary. Use the
        // pre-device dataset guard to keep this regression deterministic on
        // machines with no audio input while still exercising start().
        const auto emptyModelStart = cardAnalyzer.start(makeObj({
            { "captureSource", "hardware_input" },
            { "captureToDataset", true },
            { "modelCardPath", "" },
        }));
        auto* emptyStartObject = emptyModelStart.getDynamicObject();
        auto* emptyStartSnapshot = emptyStartObject != nullptr
            ? emptyStartObject->getProperty("snapshot").getDynamicObject()
            : nullptr;
        auto* emptyStartValues = emptyStartSnapshot != nullptr
            ? emptyStartSnapshot->getProperty("values").getDynamicObject()
            : nullptr;
        if (emptyStartObject == nullptr
            || static_cast<bool>(emptyStartObject->getProperty("ok"))
            || emptyStartSnapshot == nullptr
            || static_cast<bool>(emptyStartSnapshot->getProperty("modelLoaded"))
            || emptyStartSnapshot->getProperty("modelId").toString().isNotEmpty()
            || emptyStartSnapshot->getProperty("modelVersion").toString().isNotEmpty()
            || emptyStartValues == nullptr
            || ! emptyStartValues->getProperty("onsetEvent").isBool()
            || ! emptyStartValues->getProperty("drumsEvent").isBool()
            || static_cast<bool>(emptyStartValues->getProperty("onsetEvent"))
            || static_cast<bool>(emptyStartValues->getProperty("drumsEvent"))
            || cardAnalyzer.isPulseNetModelLoaded())
            return fail("start with an empty model path must unload prior PulseNet identity and events") ? 0 : 1;
        const auto fallbackSnapshot = cardAnalyzer.processTestFrame(sine, 48000.0);
        auto* fallbackObject = fallbackSnapshot.getDynamicObject();
        auto* fallbackValues = fallbackObject != nullptr
            ? fallbackObject->getProperty("values").getDynamicObject()
            : nullptr;
        if (fallbackObject == nullptr || fallbackValues == nullptr
            || static_cast<bool>(fallbackObject->getProperty("modelLoaded"))
            || fallbackObject->getProperty("modelId").toString().isNotEmpty()
            || fallbackObject->getProperty("modelVersion").toString().isNotEmpty()
            || ! fallbackValues->getProperty("onsetEvent").isBool()
            || ! fallbackValues->getProperty("drumsEvent").isBool()
            || static_cast<bool>(fallbackValues->getProperty("onsetEvent"))
            || static_cast<bool>(fallbackValues->getProperty("drumsEvent"))
            || static_cast<double>(fallbackValues->getProperty("energy")) <= 0.0)
            return fail("empty-path restart must process subsequent frames through fail-closed fallback") ? 0 : 1;

        if (cardAnalyzer.loadPulseNetModel(card).failed())
            return fail("could not reload valid model before failed replacement test") ? 0 : 1;
        writeCard(String::repeatedString("0", 64));
        if (cardAnalyzer.loadPulseNetModel(card).wasOk())
            return fail("wrong model-card artifact SHA-256 should fail") ? 0 : 1;
        if (cardAnalyzer.isPulseNetModelLoaded())
            return fail("failed replacement must unload the previously active PulseNet model") ? 0 : 1;
        const auto rejectedSnapshot = cardAnalyzer.processTestFrame(sine, 48000.0);
        auto* rejectedObject = rejectedSnapshot.getDynamicObject();
        auto* rejectedValues = rejectedObject != nullptr
            ? rejectedObject->getProperty("values").getDynamicObject()
            : nullptr;
        if (rejectedObject == nullptr
            || static_cast<bool>(rejectedObject->getProperty("modelLoaded"))
            || rejectedObject->getProperty("modelId").toString().isNotEmpty()
            || rejectedObject->getProperty("modelVersion").toString().isNotEmpty()
            || rejectedValues == nullptr
            || ! rejectedValues->getProperty("onsetEvent").isBool()
            || ! rejectedValues->getProperty("drumsEvent").isBool()
            || static_cast<bool>(rejectedValues->getProperty("onsetEvent"))
            || static_cast<bool>(rejectedValues->getProperty("drumsEvent")))
            return fail("failed replacement must process subsequent frames without rejected model state") ? 0 : 1;
        writeCard({});
        if (cardAnalyzer.loadPulseNetModel(card).wasOk())
            return fail("missing model-card artifact SHA-256 should fail") ? 0 : 1;
        writeCard(artifactSha);
        auto wrongIdentity = JSON::parse(card);
        wrongIdentity.getDynamicObject()->setProperty("modelVersion", "forged-version");
        card.replaceWithText(JSON::toString(wrongIdentity, true));
        if (cardAnalyzer.loadPulseNetModel(card).wasOk() || cardAnalyzer.isPulseNetModelLoaded())
            return fail("wrong model-card identity should fail closed") ? 0 : 1;
        writeCard(artifactSha);
        auto wrongSchema = JSON::parse(card);
        wrongSchema.getDynamicObject()->setProperty("schema", "forged.model_card.v1");
        card.replaceWithText(JSON::toString(wrongSchema, true));
        if (cardAnalyzer.loadPulseNetModel(card).wasOk())
            return fail("wrong model-card schema should fail") ? 0 : 1;
        card.deleteFile();
        {
            FileOutputStream oversized(card);
            oversized.setPosition(4ll * 1024ll * 1024ll + 1ll);
            oversized.writeByte(0);
        }
        if (cardAnalyzer.loadPulseNetModel(card).wasOk())
            return fail("oversized model card should fail before parsing") ? 0 : 1;
        if (cardAnalyzer.loadPulseNetModel(artifact).failed())
            return fail("direct native artifact loading should remain supported") ? 0 : 1;
        tempDir.deleteRecursively();
    }

    const auto blackHole = NativeRealtimeAudioAnalyzer::describeAudioInputDevice("CoreAudio", "BlackHole 2ch");
    auto* blackHoleObj = blackHole.getDynamicObject();
    if (blackHoleObj == nullptr ||
        blackHoleObj->getProperty("routeType").toString() != "system_loopback" ||
        blackHoleObj->getProperty("loopbackHint").toString() != "mac_loopback_blackhole" ||
        ! static_cast<bool>(blackHoleObj->getProperty("recommendedForSystemAudio")))
        return fail("BlackHole should be classified as a macOS loopback device") ? 0 : 1;

    const auto loopback = NativeRealtimeAudioAnalyzer::describeAudioInputDevice("CoreAudio", "Loopback Audio");
    auto* loopbackObj = loopback.getDynamicObject();
    if (loopbackObj == nullptr || loopbackObj->getProperty("loopbackHint").toString() != "mac_loopback_rogue_amoeba")
        return fail("Loopback should get the Rogue Amoeba hint") ? 0 : 1;

    const auto soundflower = NativeRealtimeAudioAnalyzer::describeAudioInputDevice("CoreAudio", "Soundflower (2ch)");
    auto* soundflowerObj = soundflower.getDynamicObject();
    if (soundflowerObj == nullptr || soundflowerObj->getProperty("loopbackHint").toString() != "mac_loopback_soundflower")
        return fail("Soundflower should get the macOS Soundflower hint") ? 0 : 1;

    const auto wasapi = NativeRealtimeAudioAnalyzer::describeAudioInputDevice("WASAPI", "Speakers (Realtek) WASAPI loopback");
    auto* wasapiObj = wasapi.getDynamicObject();
    if (wasapiObj == nullptr ||
        wasapiObj->getProperty("routeType").toString() != "system_loopback" ||
        wasapiObj->getProperty("loopbackHint").toString() != "windows_loopback")
        return fail("WASAPI loopback should be classified as a Windows loopback device") ? 0 : 1;

    const auto mic = NativeRealtimeAudioAnalyzer::describeAudioInputDevice("CoreAudio", "MacBook Pro Microphone");
    auto* micObj = mic.getDynamicObject();
    if (micObj == nullptr ||
        micObj->getProperty("routeType").toString() != "hardware_input" ||
        static_cast<bool>(micObj->getProperty("recommendedForSystemAudio")))
        return fail("Built-in microphone should not be recommended for system audio") ? 0 : 1;

    Array<var> fakeInputs;
    fakeInputs.add(mic);
    fakeInputs.add(blackHole);
    const auto loopbackStatus = NativeRealtimeAudioAnalyzer::buildLoopbackStatus(fakeInputs);
    auto* loopbackStatusObj = loopbackStatus.getDynamicObject();
    if (loopbackStatusObj == nullptr ||
        ! static_cast<bool>(loopbackStatusObj->getProperty("available")) ||
        loopbackStatusObj->getProperty("recommendedDeviceName").toString() != "BlackHole 2ch" ||
        loopbackStatusObj->getProperty("problem").toString().isNotEmpty() ||
        static_cast<int>(loopbackStatusObj->getProperty("inputCount")) != 2)
        return fail("loopback status should recommend the available loopback device") ? 0 : 1;

    Array<var> hardwareOnly;
    hardwareOnly.add(mic);
    const auto missingStatus = NativeRealtimeAudioAnalyzer::buildLoopbackStatus(hardwareOnly);
    auto* missingStatusObj = missingStatus.getDynamicObject();
    if (missingStatusObj == nullptr ||
        static_cast<bool>(missingStatusObj->getProperty("available")) ||
        missingStatusObj->getProperty("status").toString() != "setup_needed" ||
        missingStatusObj->getProperty("problem").toString() != "no_system_loopback" ||
        ! static_cast<bool>(missingStatusObj->getProperty("canUseHardwareInput")) ||
        static_cast<bool>(missingStatusObj->getProperty("needsInputPermissionReview")))
        return fail("hardware-only input list should report loopback setup needed") ? 0 : 1;

    Array<var> noInputs;
    const auto noInputStatus = NativeRealtimeAudioAnalyzer::buildLoopbackStatus(noInputs);
    auto* noInputStatusObj = noInputStatus.getDynamicObject();
    if (noInputStatusObj == nullptr ||
        static_cast<bool>(noInputStatusObj->getProperty("available")) ||
        noInputStatusObj->getProperty("problem").toString() != "no_input_devices" ||
        static_cast<int>(noInputStatusObj->getProperty("inputCount")) != 0 ||
        ! static_cast<bool>(noInputStatusObj->getProperty("needsInputPermissionReview")) ||
        static_cast<bool>(noInputStatusObj->getProperty("canUseHardwareInput")))
        return fail("zero-input list should call out input permission/device setup") ? 0 : 1;

    // A native app capture writes exact integer frame coordinates and the
    // complete framing contract on every JSONL row. Its manifest binds those
    // exact JSONL bytes, record count, schema, and contract by SHA-256.
    {
        std::vector<float> captureStream(6417, 0.0f);
        for (size_t index = 0; index < captureStream.size(); ++index)
            captureStream[index] = static_cast<float>(
                0.2 * std::sin(2.0 * MathConstants<double>::pi * 311.0
                               * static_cast<double>(index) / 48000.0));
        std::vector<std::vector<float>> captureBlocks;
        const std::array<size_t, 7> pattern { 1, 127, 511, 73, 2048, 319, 4096 };
        size_t captureOffset = 0;
        size_t patternIndex = 0;
        while (captureOffset < captureStream.size())
        {
            const auto count = std::min(
                pattern[patternIndex++ % pattern.size()],
                captureStream.size() - captureOffset);
            captureBlocks.emplace_back(
                captureStream.begin() + static_cast<std::ptrdiff_t>(captureOffset),
                captureStream.begin() + static_cast<std::ptrdiff_t>(captureOffset + count));
            captureOffset += count;
        }

        const auto captureRoot = File::getSpecialLocation(File::tempDirectory)
            .getNonexistentChildFile("strukture-native-capture-contract", {}, false);
        NativeRealtimeAudioAnalyzer captureAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(std::move(captureBlocks)));
        const auto captureStart = captureAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
            { "captureToDataset", true },
            { "datasetDir", captureRoot.getFullPathName() },
            { "sessionId", "native-contract" },
        }));
        auto* captureStartObject = captureStart.getDynamicObject();
        if (captureStartObject == nullptr
            || ! static_cast<bool>(captureStartObject->getProperty("ok")))
            return fail("fake native dataset capture did not start") ? 0 : 1;
        captureAnalyzer.stop();

        const auto sessionDir = captureRoot.getChildFile("native-contract");
        const auto featureFile = sessionDir.getChildFile("realtime_features.v2.jsonl");
        const auto manifestFile =
            sessionDir.getChildFile("realtime_features.v2.jsonl.manifest.json");
        // [0.62.0] a capture records the machine's own audio and features only: no other
        // program's events beside them, and nothing in the manifest about them
        if (sessionDir.getChildFile("external_events.jsonl").exists())
            return fail("dataset capture must not write another program's events") ? 0 : 1;
        if (manifestFile.existsAsFile())
        {
            const auto manifestText = manifestFile.loadFileAsString();
            if (manifestText.contains("externalEvents") || manifestText.contains("external_events"))
                return fail("capture manifest must not mention another program's events") ? 0 : 1;
        }
        auto featureLines = StringArray::fromLines(featureFile.loadFileAsString());
        featureLines.removeEmptyStrings();
        if (featureLines.size() != 3 || ! manifestFile.existsAsFile())
            return fail("native dataset capture did not persist three exact feature rows: lines="
                        + String(featureLines.size()) + ", feature="
                        + featureFile.getFullPathName() + ", featureExists="
                        + String(featureFile.existsAsFile() ? "true" : "false")
                        + ", manifestExists="
                        + String(manifestFile.existsAsFile() ? "true" : "false")) ? 0 : 1;
        const std::array<int64, 3> expectedStarts { 0, 3200, 6400 };
        const std::array<int64, 3> expectedLengths { 3200, 3200, 17 };
        for (int rowIndex = 0; rowIndex < featureLines.size(); ++rowIndex)
        {
            const auto row = JSON::parse(featureLines[rowIndex]);
            auto* rowObject = row.getDynamicObject();
            auto* contract = rowObject != nullptr
                ? rowObject->getProperty("frameContract").getDynamicObject()
                : nullptr;
            if (rowObject == nullptr || contract == nullptr
                || ! isJsonInteger(rowObject->getProperty("windowIndex"))
                || ! isJsonInteger(rowObject->getProperty("analysisFrameIndex"))
                || ! isJsonInteger(rowObject->getProperty("startSample"))
                || ! isJsonInteger(rowObject->getProperty("numSamples"))
                || ! isJsonInteger(rowObject->getProperty("sampleRate"))
                || static_cast<int64>(rowObject->getProperty("windowIndex")) != rowIndex
                || static_cast<int64>(rowObject->getProperty("analysisFrameIndex")) != rowIndex
                || static_cast<int64>(rowObject->getProperty("startSample"))
                    != expectedStarts[static_cast<size_t>(rowIndex)]
                || static_cast<int64>(rowObject->getProperty("numSamples"))
                    != expectedLengths[static_cast<size_t>(rowIndex)]
                || static_cast<int64>(rowObject->getProperty("sampleRate")) != 48000
                || contract->getProperty("schema").toString()
                    != "strukture.audio.frame_contract.v1"
                || contract->getProperty("id").toString()
                    != "exact_sample_clock_15hz_floor_v1"
                || static_cast<int64>(contract->getProperty("sampleRate")) != 48000
                || ! static_cast<bool>(contract->getProperty("includeFinalPartial")))
                return fail("native capture JSONL row violated the exact integer frame contract") ? 0 : 1;
        }

        const auto manifest = JSON::parse(manifestFile);
        auto* manifestObject = manifest.getDynamicObject();
        auto* manifestContract = manifestObject != nullptr
            ? manifestObject->getProperty("frameContract").getDynamicObject()
            : nullptr;
        auto* featureBinding = manifestObject != nullptr
            ? manifestObject->getProperty("featureJsonlBinding").getDynamicObject()
            : nullptr;
        if (manifestObject == nullptr || manifestContract == nullptr || featureBinding == nullptr
            || static_cast<int64>(manifestObject->getProperty("recordCount")) != 3
            || static_cast<int64>(manifestObject->getProperty("sampleRate")) != 48000
            || manifestContract->getProperty("id").toString()
                != "exact_sample_clock_15hz_floor_v1"
            || static_cast<int64>(manifestContract->getProperty("sampleRate")) != 48000
            || featureBinding->getProperty("schema").toString()
                != "strukture.file_binding.sha256.v1"
            || featureBinding->getProperty("path").toString() != featureFile.getFullPathName()
            || static_cast<int64>(featureBinding->getProperty("bytes")) != featureFile.getSize()
            || featureBinding->getProperty("sha256").toString()
                != SHA256(featureFile).toHexString().toLowerCase()
            || static_cast<int64>(featureBinding->getProperty("recordCount")) != 3)
            return fail("native capture manifest did not bind the exact JSONL artifact") ? 0 : 1;
        captureRoot.deleteRecursively();
    }

    // MainComponent shutdown detaches its WebView-owned emitter before stop.
    // Prove that the stop-time final-partial flush still occurs without
    // invoking a callback that has already been detached.
    {
        NativeRealtimeAudioAnalyzer shutdownAnalyzer(
            std::make_unique<FakeNativeSystemAudioCapture>(
                std::vector<std::vector<float>> { std::vector<float>(127, 0.1f) }));
        int callbackCount = 0;
        shutdownAnalyzer.setSnapshotEmitter(
            [&callbackCount] (var) { ++callbackCount; });
        const auto started = shutdownAnalyzer.start(makeObj({
            { "captureSource", "system_loopback" },
        }));
        auto* startedObject = started.getDynamicObject();
        if (startedObject == nullptr || ! static_cast<bool>(startedObject->getProperty("ok")))
            return fail("shutdown regression fake capture did not start") ? 0 : 1;
        shutdownAnalyzer.setSnapshotEmitter({});
        const auto stoppedAfterDetach = shutdownAnalyzer.stop();
        auto* stoppedObject = stoppedAfterDetach.getDynamicObject();
        auto* stoppedSnapshot = stoppedObject != nullptr
            ? stoppedObject->getProperty("snapshot").getDynamicObject()
            : nullptr;
        if (callbackCount != 0
            || stoppedSnapshot == nullptr
            || static_cast<int64>(stoppedSnapshot->getProperty("analysisFrameIndex")) != 0
            || static_cast<int64>(stoppedSnapshot->getProperty("startSample")) != 0
            || static_cast<int64>(stoppedSnapshot->getProperty("numSamples")) != 127)
            return fail("detached shutdown callback fired or final partial was not flushed") ? 0 : 1;
    }

    {
        NativeRealtimeAudioAnalyzer guardAnalyzer;
        const auto blockedCapture = guardAnalyzer.start(makeObj({
            { "captureSource", "hardware_input" },
            { "captureToDataset", true },
        }));
        auto* blockedObj = blockedCapture.getDynamicObject();
        if (blockedObj == nullptr || static_cast<bool>(blockedObj->getProperty("ok")))
            return fail("dataset capture should reject hardware_input captureSource") ? 0 : 1;
        auto* blockedSnapshot = blockedObj->getProperty("snapshot").getDynamicObject();
        if (blockedSnapshot == nullptr ||
            blockedSnapshot->getProperty("status").toString() != "dataset_capture_requires_loopback")
            return fail("dataset capture guard should report dataset_capture_requires_loopback") ? 0 : 1;
    }

    const auto stopped = analyzer.stop();
    if (! hasObjectProperty(stopped, "snapshot"))
        return fail("stop should return a snapshot") ? 0 : 1;

    std::cout << "PASS native realtime audio analyzer\n";
    return 0;
}
