#include "NativeRealtimeAudioAnalyzer.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <limits>
#include <memory>
#include <utility>
#include <vector>

#ifndef STRUKTURE_SOURCE_COMMIT
#define STRUKTURE_SOURCE_COMMIT "unknown"
#endif

#ifndef STRUKTURE_SOURCE_DIRTY
#define STRUKTURE_SOURCE_DIRTY 1
#endif

#ifndef STRUKTURE_BUILD_CONFIGURATION
#define STRUKTURE_BUILD_CONFIGURATION "unknown"
#endif

#ifndef STRUKTURE_CXX_COMPILER_ID
#define STRUKTURE_CXX_COMPILER_ID "unknown"
#endif

#ifndef STRUKTURE_CXX_COMPILER_VERSION
#define STRUKTURE_CXX_COMPILER_VERSION "unknown"
#endif

#ifndef STRUKTURE_GIT_SOURCE_VERIFIED
#define STRUKTURE_GIT_SOURCE_VERIFIED 0
#endif

#ifndef STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256
#define STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256 "unknown"
#define STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256 "unknown"
#define STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256 "unknown"
#define STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256 "unknown"
#define STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256 "unknown"
#define STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256 "unknown"
#define STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256 "unknown"
#define STRUKTURE_NATIVE_DUMPER_SOURCE_MANIFEST_SHA256 "unknown"
#endif

using namespace juce;

namespace
{
constexpr int kJsonMaximumDecimalPlaces = std::numeric_limits<double>::max_digits10;
constexpr const char* kSelfTestSchema =
    "strukture.pulsenet.native_snapshot_dumper_self_test.v1";
constexpr const char* kScoringRuntime =
    "compiled_native_dump_realtime_feature_snapshots";
constexpr const char* kSourceManifestSchema =
    "strukture.pulsenet.native_snapshot_dumper_source_manifest.v1";

struct Options
{
    File wav;
    File out;
    File modelPath;
    int windowSamples = 3200;
    double maxSeconds = 0.0;
    bool includePartial = false;
    bool exactSampleClock15Hz = false;
};

void printUsage()
{
    std::cerr
        << "Usage: dump_realtime_feature_snapshots --wav <input.wav> --out <snapshots.jsonl> [options]\n"
        << "       dump_realtime_feature_snapshots --self-test-contract\n"
        << "\nOptions:\n"
        << "  --window-samples <n>  Window size to feed processTestBlocks (default 3200)\n"
        << "  --exact-sample-clock-15hz  Use floor(i*sampleRate/15) boundaries and include the final partial\n"
        << "  --model-path <path>    Load a native PulseNet artifact before dumping scores\n"
        << "  --max-seconds <sec>   Stop after this many seconds\n"
        << "  --include-partial     Emit the final short window\n";
}

bool parseArgs(int argc, char** argv, Options& opts)
{
    for (int i = 1; i < argc; ++i)
    {
        const String arg(argv[i]);
        auto next = [&]() -> String {
            if (i + 1 >= argc)
                return {};
            return String(argv[++i]);
        };

        if (arg == "--wav")
        {
            opts.wav = File(next());
        }
        else if (arg == "--out")
        {
            opts.out = File(next());
        }
        else if (arg == "--window-samples")
        {
            opts.windowSamples = next().getIntValue();
        }
        else if (arg == "--exact-sample-clock-15hz")
        {
            opts.exactSampleClock15Hz = true;
        }
        else if (arg == "--model-path")
        {
            opts.modelPath = File(next());
        }
        else if (arg == "--max-seconds")
        {
            opts.maxSeconds = next().getDoubleValue();
        }
        else if (arg == "--include-partial")
        {
            opts.includePartial = true;
        }
        else if (arg == "--help" || arg == "-h")
        {
            printUsage();
            return false;
        }
        else
        {
            std::cerr << "Unknown argument: " << arg << "\n";
            printUsage();
            return false;
        }
    }

    if (! opts.wav.existsAsFile())
    {
        std::cerr << "Input WAV does not exist: " << opts.wav.getFullPathName() << "\n";
        return false;
    }
    if (opts.out == File{})
    {
        std::cerr << "--out is required\n";
        return false;
    }
    if (opts.windowSamples <= 0)
    {
        std::cerr << "--window-samples must be positive\n";
        return false;
    }
    if (opts.modelPath != File{} && ! opts.modelPath.existsAsFile())
    {
        std::cerr << "PulseNet model does not exist: " << opts.modelPath.getFullPathName() << "\n";
        return false;
    }
    return true;
}

var makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return var(obj);
}

bool validLowerHex(const String& value, int expectedLength)
{
    return value.length() == expectedLength
        && value.containsOnly("0123456789abcdef");
}

bool varIsFiniteNumber(const var& value)
{
    if (! value.isInt() && ! value.isInt64() && ! value.isDouble())
        return false;
    return std::isfinite(static_cast<double>(value));
}

bool varIsExactInt64(const var& value, int64 expected)
{
    return (value.isInt() || value.isInt64())
        && static_cast<int64>(value) == expected;
}

int runSelfTestContract()
{
    const String sourceCommit(STRUKTURE_SOURCE_COMMIT);
    const String buildConfiguration(STRUKTURE_BUILD_CONFIGURATION);
    const String compilerId(STRUKTURE_CXX_COMPILER_ID);
    const String compilerVersion(STRUKTURE_CXX_COMPILER_VERSION);
    const bool commitBound = validLowerHex(sourceCommit, 40);
    const bool gitSourceVerified = STRUKTURE_GIT_SOURCE_VERIFIED != 0;
    const bool sourceDirty = STRUKTURE_SOURCE_DIRTY != 0;
    const String sourceManifestMaterial =
        "cpp/CMakeLists.txt:" STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256 "\n"
        "cpp/juce_app/CMakeLists.txt:" STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256 "\n"
        "cpp/juce_app/tools/dump_realtime_feature_snapshots.cpp:"
            STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256 "\n"
        "cpp/juce_app/src/NativeRealtimeAudioAnalyzer.cpp:"
            STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256 "\n"
        "cpp/juce_app/src/NativeRealtimeAudioAnalyzer.h:"
            STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256 "\n"
        "cpp/juce_app/src/analysis/PulseNetNativeModel.cpp:"
            STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256 "\n"
        "cpp/juce_app/src/analysis/PulseNetNativeModel.h:"
            STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256 "\n";
    const auto sourceManifestUtf8 = sourceManifestMaterial.toUTF8();
    const auto recomputedManifestSha256 = SHA256(
        sourceManifestUtf8.getAddress(),
        static_cast<size_t>(sourceManifestUtf8.sizeInBytes() - 1))
        .toHexString()
        .toLowerCase();
    const String embeddedManifestSha256(
        STRUKTURE_NATIVE_DUMPER_SOURCE_MANIFEST_SHA256);
    const std::array<String, 7> sourceDigests {
        STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256,
        STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256,
        STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256,
        STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256,
        STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256,
        STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256,
        STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256,
    };
    const bool sourceManifestVerified =
        std::all_of(sourceDigests.begin(), sourceDigests.end(),
            [] (const String& digest) { return validLowerHex(digest, 64); })
        && validLowerHex(embeddedManifestSha256, 64)
        && embeddedManifestSha256 == recomputedManifestSha256;

    // Exercise the production accumulator directly with a deterministic,
    // candidate-blind in-memory signal. The irregular block boundaries are
    // deliberately unrelated to the 3,200-sample frame boundary so this
    // proves the same exact-sample-clock path used for WAV evaluation rather
    // than a parallel framing implementation in the self-test.
    constexpr int64 selfTestSampleRate = 48000;
    constexpr int64 selfTestSampleCount = 8000;
    constexpr std::array<int, 7> selfTestBlockPattern { 1, 127, 511, 73, 2048, 319, 4096 };
    std::vector<std::vector<float>> selfTestBlocks;
    int64 selfTestPosition = 0;
    size_t selfTestPatternIndex = 0;
    while (selfTestPosition < selfTestSampleCount)
    {
        const auto blockSize = static_cast<int>(std::min<int64>(
            selfTestBlockPattern[selfTestPatternIndex++ % selfTestBlockPattern.size()],
            selfTestSampleCount - selfTestPosition));
        std::vector<float> block(static_cast<size_t>(blockSize), 0.0f);
        for (int i = 0; i < blockSize; ++i)
        {
            const auto sampleIndex = static_cast<double>(selfTestPosition + i);
            block[static_cast<size_t>(i)] = static_cast<float>(
                0.20 * std::sin(2.0 * MathConstants<double>::pi * 173.0
                                * sampleIndex / static_cast<double>(selfTestSampleRate))
                + 0.05 * std::sin(2.0 * MathConstants<double>::pi * 911.0
                                  * sampleIndex / static_cast<double>(selfTestSampleRate)));
        }
        selfTestPosition += blockSize;
        selfTestBlocks.push_back(std::move(block));
    }

    NativeRealtimeAudioAnalyzer selfTestAnalyzer;
    const auto runtimeResult = selfTestAnalyzer.processTestExactSampleClockBlocks(
        selfTestBlocks, static_cast<double>(selfTestSampleRate), true);
    constexpr std::array<int64, 3> expectedFrameStarts { 0, 3200, 6400 };
    constexpr std::array<int64, 3> expectedFrameCounts { 3200, 3200, 1600 };
    bool runtimeStructuralInvariantsPassed = false;
    if (const auto* resultObject = runtimeResult.getDynamicObject())
    {
        const auto frameContract = resultObject->getProperty("frameContract");
        const auto frames = resultObject->getProperty("frames");
        const auto* contractObject = frameContract.getDynamicObject();
        const auto* frameArray = frames.getArray();
        bool framesValid = frameArray != nullptr
            && frameArray->size() == static_cast<int>(expectedFrameStarts.size());
        for (int frameIndex = 0;
             framesValid && frameIndex < static_cast<int>(expectedFrameStarts.size());
             ++frameIndex)
        {
            const auto* frameObject = frameArray->getReference(frameIndex).getDynamicObject();
            if (frameObject == nullptr)
            {
                framesValid = false;
                break;
            }
            const auto features = frameObject->getProperty("features");
            const auto snapshot = frameObject->getProperty("snapshot");
            const auto* featureArray = features.getArray();
            const auto* snapshotObject = snapshot.getDynamicObject();
            bool featuresFinite = featureArray != nullptr && featureArray->size() == 7;
            if (featureArray != nullptr)
            {
                for (const auto& feature : *featureArray)
                    featuresFinite = featuresFinite && varIsFiniteNumber(feature);
            }
            framesValid = framesValid
                && frameObject->getProperty("schema")
                    == var("strukture.realtime.exact_feature_frame.v1")
                && varIsExactInt64(frameObject->getProperty("windowIndex"), frameIndex)
                && varIsExactInt64(frameObject->getProperty("analysisFrameIndex"), frameIndex)
                && varIsExactInt64(frameObject->getProperty("startSample"),
                                   expectedFrameStarts[static_cast<size_t>(frameIndex)])
                && varIsExactInt64(frameObject->getProperty("numSamples"),
                                   expectedFrameCounts[static_cast<size_t>(frameIndex)])
                && varIsExactInt64(frameObject->getProperty("sampleRate"), selfTestSampleRate)
                && featuresFinite
                && varIsFiniteNumber(frameObject->getProperty("signalRatio"))
                && snapshotObject != nullptr
                && varIsExactInt64(snapshotObject->getProperty("analysisFrameIndex"), frameIndex);
        }
        runtimeStructuralInvariantsPassed =
            resultObject->getProperty("frameContractId")
                == var("exact_sample_clock_15hz_floor_v1")
            && resultObject->getProperty("includeFinalPartial") == var(true)
            && contractObject != nullptr
            && contractObject->getProperty("schema")
                == var("strukture.audio.frame_contract.v1")
            && contractObject->getProperty("id")
                == var("exact_sample_clock_15hz_floor_v1")
            && varIsExactInt64(contractObject->getProperty("sampleRate"), selfTestSampleRate)
            && varIsExactInt64(contractObject->getProperty("frameRateHz"), 15)
            && contractObject->getProperty("includeFinalPartial") == var(true)
            && contractObject->getProperty("finalPartialRule")
                == var("clip_end_to_total_samples")
            && framesValid;
    }
    const bool passed = commitBound
        && gitSourceVerified
        && ! sourceDirty
        && buildConfiguration == "Release"
        && compilerId.isNotEmpty()
        && compilerId != "unknown"
        && compilerVersion.isNotEmpty()
        && compilerVersion != "unknown"
        && sourceManifestVerified
        && runtimeStructuralInvariantsPassed;

    Array<var> files;
    files.add(makeObj({
        { "path", "cpp/CMakeLists.txt" },
        { "sha256", STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256 },
    }));
    files.add(makeObj({
        { "path", "cpp/juce_app/CMakeLists.txt" },
        { "sha256", STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256 },
    }));
    files.add(makeObj({
        { "path", "cpp/juce_app/tools/dump_realtime_feature_snapshots.cpp" },
        { "sha256", STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256 },
    }));
    files.add(makeObj({
        { "path", "cpp/juce_app/src/NativeRealtimeAudioAnalyzer.cpp" },
        { "sha256", STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256 },
    }));
    files.add(makeObj({
        { "path", "cpp/juce_app/src/NativeRealtimeAudioAnalyzer.h" },
        { "sha256", STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256 },
    }));
    files.add(makeObj({
        { "path", "cpp/juce_app/src/analysis/PulseNetNativeModel.cpp" },
        { "sha256", STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256 },
    }));
    files.add(makeObj({
        { "path", "cpp/juce_app/src/analysis/PulseNetNativeModel.h" },
        { "sha256", STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256 },
    }));
    Array<var> frameStartSamples;
    Array<var> frameSampleCounts;
    for (const auto start : expectedFrameStarts)
        frameStartSamples.add(var(start));
    for (const auto count : expectedFrameCounts)
        frameSampleCounts.add(var(count));
    const auto report = makeObj({
        { "schema", kSelfTestSchema },
        { "passed", passed },
        { "scoringRuntime", kScoringRuntime },
        { "source", makeObj({
            { "commit", sourceCommit },
            { "commitBound", commitBound },
            { "gitStatusVerified", gitSourceVerified },
            { "dirty", sourceDirty },
            { "manifest", makeObj({
                { "schema", kSourceManifestSchema },
                { "captureScope", "cmake_configure_time_exact_source_bytes_embedded_at_build" },
                { "sha256", embeddedManifestSha256 },
                { "recomputedEmbeddedSha256", recomputedManifestSha256 },
                { "verified", sourceManifestVerified },
                { "files", var(files) },
            }) },
        }) },
        { "build", makeObj({
            { "configuration", buildConfiguration },
            { "compilerId", compilerId },
            { "compilerVersion", compilerVersion },
        }) },
        { "runtimeProof", makeObj({
            { "productionPath", "NativeRealtimeAudioAnalyzer.processTestExactSampleClockBlocks" },
            { "deterministicSyntheticInput", true },
            { "candidateOrModelBytesRead", false },
            { "sampleRate", var(selfTestSampleRate) },
            { "totalSampleCount", var(selfTestSampleCount) },
            { "irregularBlockCount", static_cast<int>(selfTestBlocks.size()) },
            { "includeFinalPartial", true },
            { "frameContractId", "exact_sample_clock_15hz_floor_v1" },
            { "frameCount", static_cast<int>(expectedFrameStarts.size()) },
            { "frameStartSamples", var(frameStartSamples) },
            { "frameSampleCounts", var(frameSampleCounts) },
            { "featureCountPerFrame", 7 },
            { "structuralInvariantsPassed", runtimeStructuralInvariantsPassed },
        }) },
    });
    std::cout << JSON::toString(report, true, kJsonMaximumDecimalPlaces) << "\n";
    return passed ? 0 : 2;
}

std::unique_ptr<AudioFormatReader> createReader(const File& wav)
{
    AudioFormatManager formats;
    formats.registerBasicFormats();
    auto stream = wav.createInputStream();
    if (stream == nullptr || ! stream->openedOk())
        return nullptr;
    return std::unique_ptr<AudioFormatReader>(formats.createReaderFor(std::move(stream)));
}
} // namespace

int main(int argc, char** argv)
{
    if (argc == 2 && String(argv[1]) == "--self-test-contract")
        return runSelfTestContract();

    Options opts;
    if (! parseArgs(argc, argv, opts))
        return 1;

    auto reader = createReader(opts.wav);
    if (reader == nullptr)
    {
        std::cerr << "Could not open WAV: " << opts.wav.getFullPathName() << "\n";
        return 1;
    }

    const int64 totalSamples = static_cast<int64>(reader->lengthInSamples);
    int64 samplesToProcess = totalSamples;
    if (opts.maxSeconds > 0.0 && std::isfinite(opts.maxSeconds))
        samplesToProcess = std::min(samplesToProcess, static_cast<int64>(std::floor(opts.maxSeconds * reader->sampleRate)));
    const auto integerSampleRate = static_cast<int64>(std::llround(reader->sampleRate));
    if (opts.exactSampleClock15Hz
        && (integerSampleRate < 15
            || std::abs(reader->sampleRate - static_cast<double>(integerSampleRate)) > 1.0e-9))
    {
        std::cerr << "Exact sample clock requires an integral sample rate of at least 15 Hz\n";
        return 1;
    }

    opts.out.getParentDirectory().createDirectory();
    opts.out.deleteFile();
    FileOutputStream output(opts.out);
    if (! output.openedOk())
    {
        std::cerr << "Could not open output: " << opts.out.getFullPathName() << "\n";
        return 1;
    }

    NativeRealtimeAudioAnalyzer analyzer;
    if (opts.modelPath != File{})
    {
        const auto loadResult = analyzer.loadPulseNetModel(opts.modelPath);
        if (loadResult.failed())
        {
            std::cerr << "Could not load PulseNet model: " << loadResult.getErrorMessage() << "\n";
            return 1;
        }
    }
    int64 position = 0;
    int64 windowCount = 0;

    if (opts.exactSampleClock15Hz)
    {
        // Exercise the production sample-clock accumulator itself. In
        // particular, do not pre-frame the WAV into exact windows before
        // calling the legacy processTestBlocks helper: that would hide
        // callback-boundary bugs. The deliberately irregular pattern crosses
        // every relevant 15 Hz boundary differently.
        constexpr std::array<int, 7> chunkPattern { 1, 127, 511, 73, 2048, 319, 4096 };
        const int maximumChunk = *std::max_element(chunkPattern.begin(), chunkPattern.end());
        const int channelCount = std::max(1, static_cast<int>(reader->numChannels));
        AudioBuffer<float> buffer(channelCount, maximumChunk);
        std::vector<std::vector<float>> irregularBlocks;
        size_t patternIndex = 0;
        while (position < samplesToProcess)
        {
            const auto count = static_cast<int>(std::min<int64>(
                chunkPattern[patternIndex++ % chunkPattern.size()],
                samplesToProcess - position));
            buffer.clear();
            if (! reader->read(&buffer, 0, count, position, true, true))
            {
                std::cerr << "Failed reading WAV at sample " << position << "\n";
                return 1;
            }
            std::vector<float> mono(static_cast<size_t>(count), 0.0f);
            for (int sample = 0; sample < count; ++sample)
            {
                double sum = 0.0;
                for (int channel = 0; channel < channelCount; ++channel)
                    sum += buffer.getSample(channel, sample);
                mono[static_cast<size_t>(sample)] =
                    static_cast<float>(sum / static_cast<double>(channelCount));
            }
            irregularBlocks.push_back(std::move(mono));
            position += count;
        }

        const auto exact = analyzer.processTestExactSampleClockBlocks(
            irregularBlocks, reader->sampleRate, true);
        auto* exactObject = exact.getDynamicObject();
        auto* frames = exactObject != nullptr
            ? exactObject->getProperty("frames").getArray()
            : nullptr;
        if (frames == nullptr)
        {
            std::cerr << "Exact sample-clock analyzer returned no frame array\n";
            return 1;
        }
        for (auto& frame : *frames)
        {
            auto* frameObject = frame.getDynamicObject();
            if (frameObject == nullptr)
            {
                std::cerr << "Exact sample-clock analyzer returned a non-object row\n";
                return 1;
            }
            frameObject->setProperty("type", "processTestExactSampleClockBlocks");
            output << JSON::toString(frame, true, kJsonMaximumDecimalPlaces) << "\n";
            ++windowCount;
        }
    }
    else
    {
        const int channelCount = std::max(1, static_cast<int>(reader->numChannels));
        AudioBuffer<float> buffer(channelCount, opts.windowSamples);
        std::vector<float> mono(static_cast<size_t>(opts.windowSamples), 0.0f);
        while (position < samplesToProcess)
        {
            const auto remaining = static_cast<int>(
                std::min<int64>(opts.windowSamples, samplesToProcess - position));
            if (remaining < opts.windowSamples && ! opts.includePartial)
                break;

            buffer.clear();
            if (! reader->read(&buffer, 0, remaining, position, true, true))
            {
                std::cerr << "Failed reading WAV at sample " << position << "\n";
                return 1;
            }
            mono.assign(static_cast<size_t>(remaining), 0.0f);
            for (int sample = 0; sample < remaining; ++sample)
            {
                double sum = 0.0;
                for (int channel = 0; channel < channelCount; ++channel)
                    sum += buffer.getSample(channel, sample);
                mono[static_cast<size_t>(sample)] =
                    static_cast<float>(sum / static_cast<double>(channelCount));
            }

            auto snapshot = analyzer.processTestBlocks({ mono }, reader->sampleRate);
            auto row = makeObj({
                { "schema", "strukture.realtime.feature_snapshot_row.v1" },
                { "type", "processTestBlocks" },
                { "windowIndex", var(windowCount) },
                { "startSample", var(position) },
                { "numSamples", var(static_cast<int64>(remaining)) },
                { "sampleRate", reader->sampleRate },
                { "snapshot", snapshot },
            });
            output << JSON::toString(row, true, kJsonMaximumDecimalPlaces) << "\n";

            position += remaining;
            ++windowCount;
        }
    }

    output.flush();
    auto summaryObject = new DynamicObject();
    summaryObject->setProperty("ok", true);
    summaryObject->setProperty("wav", opts.wav.getFullPathName());
    summaryObject->setProperty("out", opts.out.getFullPathName());
    summaryObject->setProperty("sampleRate", opts.exactSampleClock15Hz
        ? var(integerSampleRate)
        : var(reader->sampleRate));
    summaryObject->setProperty("windowSamples", opts.windowSamples);
    summaryObject->setProperty("exactSampleClock15Hz", opts.exactSampleClock15Hz);
    summaryObject->setProperty(
        "finalPartialIncluded", opts.exactSampleClock15Hz || opts.includePartial);
    summaryObject->setProperty("modelLoaded", opts.modelPath != File{});
    summaryObject->setProperty("windows", var(windowCount));
    summaryObject->setProperty("processedSamples", var(position));
    if (opts.exactSampleClock15Hz)
        summaryObject->setProperty(
            "frameContract",
            NativeRealtimeAudioAnalyzer::exactSampleClockFrameContract(reader->sampleRate, true));
    summaryObject->setProperty("outputJsonlBinding", makeObj({
        { "schema", "strukture.file_binding.sha256.v1" },
        { "path", opts.out.getFullPathName() },
        { "bytes", var(opts.out.getSize()) },
        { "sha256", SHA256(opts.out).toHexString().toLowerCase() },
        { "recordCount", var(windowCount) },
        { "frameContract", opts.exactSampleClock15Hz
            ? NativeRealtimeAudioAnalyzer::exactSampleClockFrameContract(reader->sampleRate, true)
            : var() },
    }));
    auto summary = var(summaryObject);
    std::cout << JSON::toString(summary, true, kJsonMaximumDecimalPlaces) << "\n";
    return 0;
}
