#include "PulseNetAppSmoke.h"

#include "NativeRealtimeAudioAnalyzer.h"
#include "analysis/PulseNetNativeModel.h"

#include <juce_core/juce_core.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <vector>

#if JUCE_WINDOWS
#include <windows.h>
#else
#include <fcntl.h>
#include <unistd.h>
#endif

#ifndef STRUKTURE_SOURCE_COMMIT
#define STRUKTURE_SOURCE_COMMIT "unknown"
#endif

#ifndef STRUKTURE_SOURCE_DIRTY
#define STRUKTURE_SOURCE_DIRTY 1
#endif

#ifndef STRUKTURE_BUILD_CONFIGURATION
#define STRUKTURE_BUILD_CONFIGURATION "unknown"
#endif

#ifndef STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256
#define STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256 "unknown"
#endif

namespace strukture
{
namespace
{
using namespace juce;

constexpr auto kWorkerFlag = "--pulsenet-app-smoke-worker";
constexpr auto kSelfTestFlag = "--pulsenet-app-smoke-self-test";

struct Args
{
    File modelCard;
    File output;
    String challenge;
    String expectedModelCardSha256;
    String expectedNativeSha256;
    String expectedProfileId;
    String expectedAppSha256;
    String sourceAppExecutable;
    File installedAppDataRoot;
    int64 sourceAppByteCount = 0;
    bool modelCardWasAbsolute = false;
    bool outputWasAbsolute = false;
    bool sourceAppWasAbsolute = false;
    bool installedAppDataRootWasAbsolute = false;
    bool selfTest = false;
};

struct BoundFile
{
    File file;
    String sha256;
    int64 bytes = 0;
    Time modified;
    MemoryBlock data;
};

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> values)
{
    auto object = new DynamicObject();
    for (const auto& value : values)
        object->setProperty(value.first, value.second);
    return object;
}

var property(const var& object, const Identifier& key)
{
    if (auto* dynamic = object.getDynamicObject())
        return dynamic->getProperty(key);
    return {};
}

void require(bool condition, const String& message)
{
    if (! condition)
        throw std::runtime_error(message.toStdString());
}

bool validSha256(const String& value)
{
    return value.length() == 64 && value.containsOnly("0123456789abcdef");
}

bool validCommit(const String& value)
{
    return value.length() == 40 && value.containsOnly("0123456789abcdef");
}

BoundFile bindFile(const File& file, int64 maximumBytes, const String& description)
{
    require(file.existsAsFile(), description + " does not exist");
    require(! file.isSymbolicLink(), description + " must not be a symbolic link");
    const auto bytes = file.getSize();
    require(bytes > 0 && bytes <= maximumBytes,
            description + " byte count is outside the fixed bound");
    MemoryBlock data;
    require(file.loadFileAsData(data), "cannot read " + description);
    require(static_cast<int64>(data.getSize()) == bytes,
            description + " changed while it was read");
    return { file, SHA256(data).toHexString().toLowerCase(), bytes,
             file.getLastModificationTime(), std::move(data) };
}

void requireUnchanged(const BoundFile& before, int64 maximumBytes, const String& description)
{
    const auto after = bindFile(before.file, maximumBytes, description);
    require(after.sha256 == before.sha256 && after.bytes == before.bytes
                && after.modified == before.modified,
            description + " changed during app-owned inference");
}

var parseJson(const BoundFile& binding, const String& description)
{
    const auto text = String::fromUTF8(static_cast<const char*>(binding.data.getData()),
                                       static_cast<int>(binding.data.getSize()));
    const auto parsed = JSON::parse(text);
    require(parsed.isObject(), description + " is not a JSON object");
    return parsed;
}

String jsonString(const String& value)
{
    return String("\"") + JSON::escapeString(value) + "\"";
}

String canonicalJson(const var& value)
{
    if (value.isVoid() || value.isUndefined()) return "null";
    if (value.isBool()) return static_cast<bool>(value) ? "true" : "false";
    if (value.isInt()) return String(static_cast<int>(value));
    if (value.isInt64()) return String(static_cast<int64>(value));
    if (value.isDouble())
    {
        const auto number = static_cast<double>(value);
        require(std::isfinite(number), "canonical JSON rejects non-finite numbers");
        std::array<char, 64> buffer {};
        const auto result = std::to_chars(buffer.data(), buffer.data() + buffer.size(), number,
                                          std::chars_format::general);
        require(result.ec == std::errc {}, "cannot serialize canonical JSON number");
        String out = String::fromUTF8(buffer.data(), static_cast<int>(result.ptr - buffer.data()));
        if (! out.containsAnyOf(".eE")) out << ".0";
        return out;
    }
    if (value.isString()) return jsonString(value.toString());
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
            out << jsonString(keys[index]) << ":"
                << canonicalJson(object->getProperty(Identifier(keys[index])));
        }
        return out + "}";
    }
    throw std::runtime_error("unsupported canonical JSON value");
}

String canonicalDigest(const var& value)
{
    const auto canonical = canonicalJson(value);
    const auto utf8 = canonical.toUTF8();
    return SHA256(utf8.getAddress(), static_cast<size_t>(utf8.sizeInBytes() - 1))
        .toHexString().toLowerCase();
}

var fileBinding(const BoundFile& file)
{
    return var(makeObj({
        { "path", file.file.getFullPathName() },
        { "byteCount", file.bytes },
        { "sha256", file.sha256 },
    }).get());
}

void atomicNoOverwrite(const File& output, const String& text)
{
    require(output.getParentDirectory().isDirectory(),
            "output parent directory must already exist");
    require(! output.exists(), "output already exists (no overwrite)");
    const auto temporary = output.getSiblingFile("." + output.getFileName()
                                                  + ".tmp-" + Uuid().toString());
    const auto bytes = text.toUTF8();
    const auto byteCount = static_cast<size_t>(bytes.sizeInBytes() - 1);
#if JUCE_WINDOWS
    HANDLE handle = CreateFileW(temporary.getFullPathName().toWideCharPointer(),
                                GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH, nullptr);
    require(handle != INVALID_HANDLE_VALUE, "cannot create exclusive temporary output");
    bool open = true;
    try
    {
        size_t offset = 0;
        while (offset < byteCount)
        {
            DWORD written = 0;
            const auto chunk = static_cast<DWORD>(std::min<size_t>(byteCount - offset, 1u << 30));
            require(WriteFile(handle, bytes.getAddress() + offset, chunk, &written, nullptr)
                        && written == chunk,
                    "cannot write temporary output");
            offset += written;
        }
        require(FlushFileBuffers(handle) != 0, "cannot flush temporary output");
        require(CloseHandle(handle) != 0, "cannot close temporary output");
        open = false;
        require(MoveFileExW(temporary.getFullPathName().toWideCharPointer(),
                            output.getFullPathName().toWideCharPointer(),
                            MOVEFILE_WRITE_THROUGH) != 0,
                "cannot atomically publish no-overwrite output");
    }
    catch (...)
    {
        if (open) CloseHandle(handle);
        DeleteFileW(temporary.getFullPathName().toWideCharPointer());
        throw;
    }
#else
    const int descriptor = ::open(temporary.getFullPathName().toRawUTF8(),
                                  O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    require(descriptor >= 0, "cannot create exclusive temporary output");
    bool open = true;
    bool linked = false;
    try
    {
        size_t offset = 0;
        while (offset < byteCount)
        {
            const auto written = ::write(descriptor, bytes.getAddress() + offset,
                                         byteCount - offset);
            require(written > 0, "cannot write temporary output");
            offset += static_cast<size_t>(written);
        }
        require(::fsync(descriptor) == 0, "cannot fsync temporary output");
        require(::close(descriptor) == 0, "cannot close temporary output");
        open = false;
        require(::link(temporary.getFullPathName().toRawUTF8(),
                       output.getFullPathName().toRawUTF8()) == 0,
                "cannot atomically publish no-overwrite output");
        linked = true;
        require(::unlink(temporary.getFullPathName().toRawUTF8()) == 0,
                "cannot remove temporary output link");
        const int parent = ::open(output.getParentDirectory().getFullPathName().toRawUTF8(),
                                  O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        if (parent >= 0) { ::fsync(parent); ::close(parent); }
    }
    catch (...)
    {
        if (open) ::close(descriptor);
        ::unlink(temporary.getFullPathName().toRawUTF8());
        if (linked) ::unlink(output.getFullPathName().toRawUTF8());
        throw;
    }
#endif
}

Args parseArgs()
{
    const auto values = JUCEApplicationBase::getCommandLineParameterArray();
    Args args;
    bool worker = false;
    for (int index = 0; index < values.size(); ++index)
    {
        const auto key = values[index];
        const auto next = [&]() -> String {
            require(index + 1 < values.size(), "missing value for " + key);
            return values[++index];
        };
        if (key == kWorkerFlag) worker = true;
        else if (key == kSelfTestFlag) args.selfTest = true;
        else if (key == "--model-card")
        {
            const auto value = next();
            args.modelCardWasAbsolute = File::isAbsolutePath(value);
            args.modelCard = File(value);
        }
        else if (key == "--output")
        {
            const auto value = next();
            args.outputWasAbsolute = File::isAbsolutePath(value);
            args.output = File(value);
        }
        else if (key == "--challenge") args.challenge = next();
        else if (key == "--expected-model-card-sha256") args.expectedModelCardSha256 = next();
        else if (key == "--expected-native-sha256") args.expectedNativeSha256 = next();
        else if (key == "--expected-profile-id") args.expectedProfileId = next();
        else if (key == "--expected-app-sha256") args.expectedAppSha256 = next();
        else if (key == "--installed-app-data-root")
        {
            const auto value = next();
            args.installedAppDataRootWasAbsolute = File::isAbsolutePath(value);
            args.installedAppDataRoot = File(value);
        }
        else if (key == "--source-app-executable")
        {
            args.sourceAppExecutable = next();
            args.sourceAppWasAbsolute = File::isAbsolutePath(args.sourceAppExecutable);
        }
        else if (key == "--source-app-byte-count")
        {
            const auto value = next();
            args.sourceAppByteCount = value.getLargeIntValue();
            require(args.sourceAppByteCount > 0
                        && String(args.sourceAppByteCount) == value,
                    "source app byte count is invalid");
        }
        else require(false, "unknown app-smoke argument: " + key);
    }
    require(worker, "app-smoke worker flag is missing");
    return args;
}

Array<var> runInference(NativeRealtimeAudioAnalyzer& analyzer, String& inputSha256)
{
    constexpr int samplesPerInference = 3200;
    constexpr double sampleRate = 48000.0;
    MemoryBlock inputBytes;
    Array<var> observations;
    int64 previousFrames = 0;
    for (int inference = 0; inference < 2; ++inference)
    {
        std::vector<float> samples(static_cast<size_t>(samplesPerInference));
        for (int index = 0; index < samplesPerInference; ++index)
        {
            const auto phase = static_cast<double>(index + inference * 37);
            const auto tone = 0.31 * std::sin(2.0 * MathConstants<double>::pi * 220.0
                                              * phase / sampleRate);
            const auto transientIndex = index % (inference == 0 ? 401 : 353);
            const auto transient = transientIndex < 20
                ? 0.42 * (1.0 - static_cast<double>(transientIndex) / 20.0)
                : 0.0;
            samples[static_cast<size_t>(index)] = static_cast<float>(tone + transient);
        }
        inputBytes.append(samples.data(), samples.size() * sizeof(float));
        const auto snapshot = analyzer.processTestFrame(samples, sampleRate);
        require(snapshot.isObject() && static_cast<bool>(property(snapshot, "modelLoaded")),
                "production app analyzer returned no loaded inference snapshot");
        const auto frames = static_cast<int64>(static_cast<double>(property(snapshot, "framesProcessed")));
        require(frames == previousFrames + samplesPerInference,
                "production app frame counter did not advance exactly once");
        previousFrames = frames;
        const auto values = property(snapshot, "values");
        const auto profile = property(snapshot, "eventThresholdProfile");
        require(values.isObject() && profile.isObject(),
                "production app inference omitted values/profile");
        const auto onset = static_cast<float>(static_cast<double>(property(values, "onset")));
        const auto drums = static_cast<float>(static_cast<double>(property(values, "drumsLikelihood")));
        const auto onsetThreshold = static_cast<double>(property(property(profile, "onset"), "activationThreshold"));
        const auto drumsThreshold = static_cast<double>(property(property(profile, "drumsLikelihood"), "activationThreshold"));
        const bool expectedOnset = static_cast<double>(onset) >= onsetThreshold;
        const bool expectedDrums = static_cast<double>(drums) >= drumsThreshold;
        require(property(values, "onsetEvent").isBool()
                    && property(values, "drumsEvent").isBool()
                    && static_cast<bool>(property(values, "onsetEvent")) == expectedOnset
                    && static_cast<bool>(property(values, "drumsEvent")) == expectedDrums,
                "production app event outputs differ from exact score parity");
        observations.add(var(makeObj({
            { "inferenceIndex", inference },
            { "sampleCount", samplesPerInference },
            { "sampleRate", sampleRate },
            { "framesProcessed", frames },
            { "values", values },
            { "onsetExpectedEvent", expectedOnset },
            { "drumsExpectedEvent", expectedDrums },
            { "runtimeEventThresholdProfile", profile },
        }).get()));
    }
    inputSha256 = SHA256(inputBytes).toHexString().toLowerCase();
    return observations;
}

var boundaryContract()
{
    constexpr float thresholdScore = 0.5f;
    constexpr double threshold = static_cast<double>(thresholdScore);
    const auto below = std::nextafter(thresholdScore, -std::numeric_limits<float>::infinity());
    const auto above = std::nextafter(thresholdScore, std::numeric_limits<float>::infinity());
    const bool belowResult = pulsenet::PulseNetNativeModel::causalFrameEvent(below, threshold);
    const bool equalResult = pulsenet::PulseNetNativeModel::causalFrameEvent(thresholdScore, threshold);
    const bool aboveResult = pulsenet::PulseNetNativeModel::causalFrameEvent(above, threshold);
    const bool repeatedAboveFirst = pulsenet::PulseNetNativeModel::causalFrameEvent(above, threshold);
    const bool repeatedAboveSecond = pulsenet::PulseNetNativeModel::causalFrameEvent(above, threshold);
    require(! belowResult && equalResult && aboveResult
                && repeatedAboveFirst && repeatedAboveSecond,
            "production causal-frame-v3 boundary contract failed");
    return var(makeObj({
        { "implementation", "PulseNetNativeModel::causalFrameEvent" },
        { "comparison", "double_promoted_float_greater_than_or_equal_double_threshold" },
        { "stateful", false },
        { "threshold", threshold },
        { "below", var(makeObj({ { "score", below }, { "event", belowResult } }).get()) },
        { "equal", var(makeObj({ { "score", thresholdScore }, { "event", equalResult } }).get()) },
        { "above", var(makeObj({ { "score", above }, { "event", aboveResult } }).get()) },
        { "repeatedAbove", var(Array<var> { repeatedAboveFirst, repeatedAboveSecond }) },
    }).get());
}

int run()
{
    const auto args = parseArgs();
    require(args.modelCardWasAbsolute && args.outputWasAbsolute
                && args.sourceAppWasAbsolute,
            "model-card, output, and source-app paths must be absolute");
    require(args.installedAppDataRoot == File{}
                || args.installedAppDataRootWasAbsolute,
            "installed app-data root override must be absolute");
    require(args.modelCard.getFileName() == "model_card.json",
            "model-card path must identify model_card.json");
    require(args.challenge.length() >= 32 && args.challenge.length() <= 128
                && args.challenge.containsOnly("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_"),
            "challenge is invalid");
    require(validSha256(args.expectedModelCardSha256)
                && validSha256(args.expectedNativeSha256)
                && validSha256(args.expectedProfileId)
                && validSha256(args.expectedAppSha256),
            "expected hashes/profile ID must be lowercase SHA-256");
    require(validCommit(String(STRUKTURE_SOURCE_COMMIT).toLowerCase()),
            "app smoke requires an exact source commit");
    require(args.selfTest || STRUKTURE_SOURCE_DIRTY == 0,
            "production app smoke requires a clean source build");
    require(args.selfTest || String(STRUKTURE_BUILD_CONFIGURATION) == "Release",
            "production app smoke requires a Release build");
    require(validSha256(String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256).toLowerCase()),
            "app smoke source-manifest digest is invalid");

    constexpr int64 maxCardBytes = 4 * 1024 * 1024;
    constexpr int64 maxNativeBytes = 16 * 1024 * 1024;
    constexpr int64 maxExecutableBytes = 1024LL * 1024LL * 1024LL;
    const auto app = bindFile(File::getSpecialLocation(File::currentExecutableFile),
                              maxExecutableBytes, "app executable");
    const auto card = bindFile(args.modelCard, maxCardBytes, "model card");
    const auto nativePath = args.modelCard.getSiblingFile("realtime_values.native.json");
    const auto native = bindFile(nativePath, maxNativeBytes, "native artifact");
    require(app.sha256 == args.expectedAppSha256
                && card.sha256 == args.expectedModelCardSha256
                && native.sha256 == args.expectedNativeSha256,
            "app/model input differs from its expected binding");
    require(args.sourceAppByteCount == app.bytes,
            "private app copy differs in size from its source binding");
    const auto cardJson = parseJson(card, "model card");
    require(property(cardJson, "nativeArtifactSha256").toString().toLowerCase() == native.sha256
                && property(cardJson, "thresholdProfileId").toString().toLowerCase()
                    == args.expectedProfileId,
            "model card differs from native/profile binding");

    NativeRealtimeAudioAnalyzer analyzer;
    var loaded;
    if (args.installedAppDataRoot != File{})
    {
        const auto installedRoot = args.installedAppDataRoot
            .getChildFile("StruKture").getChildFile("Models").getChildFile("PulseNet");
        require(installedRoot != NativeRealtimeAudioAnalyzer::defaultInstalledPulseNetRoot(),
                "installed-default smoke requires an isolated app-data root");
        analyzer.setInstalledPulseNetRoot(installedRoot);
        const auto startResult = analyzer.start(var(makeObj({
            { "captureSource", "system_loopback" },
            { "captureBackend", "juce_input" },
            { "captureToDataset", true },
        }).get()));
        loaded = property(startResult, "snapshot");
        require(! static_cast<bool>(property(startResult, "ok"))
                    && property(loaded, "status").toString()
                        == "dataset_capture_requires_native_system_audio"
                    && property(loaded, "modelSelectionSource").toString()
                        == "installed_default"
                    && property(loaded, "modelInputPath").toString()
                        == args.modelCard.getFullPathName(),
                "installed-default smoke did not select the isolated app-data bundle");
    }
    else
    {
        const auto loadResult = analyzer.loadPulseNetModel(args.modelCard);
        require(loadResult.wasOk(),
                "app analyzer rejected model: " + loadResult.getErrorMessage());
        loaded = analyzer.snapshot();
    }
    require(static_cast<bool>(property(loaded, "modelLoaded"))
                && property(loaded, "modelInputSha256").toString().toLowerCase() == card.sha256
                && property(loaded, "modelArtifactSha256").toString().toLowerCase() == native.sha256
                && property(property(loaded, "eventThresholdProfile"), "thresholdProfileId")
                    .toString().toLowerCase() == args.expectedProfileId,
            "app analyzer load snapshot differs from exact model bindings");
    String inputSha256;
    const auto observations = runInference(analyzer, inputSha256);
    const auto boundary = boundaryContract();

    requireUnchanged(app, maxExecutableBytes, "app executable");
    requireUnchanged(card, maxCardBytes, "model card");
    requireUnchanged(native, maxNativeBytes, "native artifact");

    auto report = var(makeObj({
        { "schema", args.selfTest
              ? "strukture.pulsenet.app_owned_runtime_smoke.self_test.v1"
              : "strukture.pulsenet.app_owned_runtime_smoke.v1" },
        { "status", args.selfTest ? "self_test_passed" : "app_owned_runtime_smoke_passed" },
        { "challenge", args.challenge },
        { "generatedAt", Time::getCurrentTime().toISO8601(true) },
        { "source", var(makeObj({
            { "commit", String(STRUKTURE_SOURCE_COMMIT).toLowerCase() },
            { "dirty", STRUKTURE_SOURCE_DIRTY != 0 },
            { "buildConfiguration", STRUKTURE_BUILD_CONFIGURATION },
            { "manifestDigest", String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256).toLowerCase() },
        }).get()) },
        { "launchMode", args.installedAppDataRoot == File{}
              ? "private_bound_executable_copy"
              : "private_bound_executable_copy_installed_default" },
        { "appExecutable", fileBinding(app) },
        { "sourceAppExecutable", var(makeObj({
            { "path", args.sourceAppExecutable },
            { "byteCount", args.sourceAppByteCount },
            { "sha256", args.expectedAppSha256 },
        }).get()) },
        { "model", var(makeObj({
            { "modelCard", fileBinding(card) },
            { "nativeArtifact", fileBinding(native) },
            { "modelId", property(cardJson, "modelId") },
            { "modelVersion", property(cardJson, "modelVersion") },
            { "thresholdProfileId", args.expectedProfileId },
            { "eventThresholdProfile", property(cardJson, "eventThresholdProfile") },
        }).get()) },
        { "loadObservation", loaded },
        { "inference", var(makeObj({
            { "implementation", "StruKtureApp::NativeRealtimeAudioAnalyzer::processTestFrame" },
            { "deterministicInputSha256", inputSha256 },
            { "sampleEncoding", "native_float32" },
            { "inferenceCount", observations.size() },
            { "observations", var(observations) },
        }).get()) },
        { "eventBoundaryContract", boundary },
        { "guiCreated", false },
        { "liveAudioAccessed", false },
        { "final40Accessed", false },
        { "humanApprovalRequired", false },
        { "inputRevalidation", var(makeObj({
            { "status", "all_inputs_unchanged" },
            { "bindingCount", 3 },
        }).get()) },
    }).get());
    auto stableReport = JSON::parse(JSON::toString(report, false));
    require(stableReport.isObject(), "cannot stabilize app-owned receipt JSON");
    const auto digest = canonicalDigest(stableReport);
    stableReport.getDynamicObject()->setProperty("reportDigest", var(makeObj({
        { "algorithm", "sha256-canonical-json-v1" },
        { "sha256", digest },
    }).get()));
    const auto text = JSON::toString(stableReport, true) + "\n";
    requireUnchanged(app, maxExecutableBytes, "app executable");
    requireUnchanged(card, maxCardBytes, "model card");
    requireUnchanged(native, maxNativeBytes, "native artifact");
    atomicNoOverwrite(args.output, text);
    const auto written = bindFile(args.output, 16 * 1024 * 1024, "app-owned receipt");
    const auto writtenJson = parseJson(written, "app-owned receipt");
    auto withoutDigest = JSON::parse(JSON::toString(writtenJson, false));
    withoutDigest.getDynamicObject()->removeProperty("reportDigest");
    require(property(property(writtenJson, "reportDigest"), "sha256").toString() == digest
                && canonicalDigest(withoutDigest) == digest,
            "written app-owned receipt failed self-binding verification");
    return 0;
}

} // namespace

bool isPulseNetAppSmokeInvocation()
{
    return JUCEApplicationBase::getCommandLineParameterArray().contains(kWorkerFlag);
}

int runPulseNetAppSmoke()
{
    try
    {
        return run();
    }
    catch (const std::exception& error)
    {
        std::cerr << "PulseNet app-owned smoke failed: " << error.what() << std::endl;
        return 2;
    }
}

} // namespace strukture
