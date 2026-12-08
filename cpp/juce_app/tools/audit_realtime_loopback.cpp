#include "NativeRealtimeAudioAnalyzer.h"
#include "OscRouter.h"
#include "PlaybackCaptureCorrelation.h"
#include "StruKtureAppExecutableBinding.h"

#include <juce_core/juce_core.h>
#include <juce_cryptography/juce_cryptography.h>
#include <juce_events/juce_events.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <deque>
#include <fstream>
#include <initializer_list>
#include <iostream>
#include <iterator>
#include <limits>
#include <map>
#include <stdexcept>
#include <set>
#include <utility>
#include <vector>

#if JUCE_WINDOWS
#ifndef NOMINMAX
#define NOMINMAX   // windows.h's min / max macros break std::min / std::max below
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

using namespace juce;

#ifndef STRUKTURE_SOURCE_COMMIT
#define STRUKTURE_SOURCE_COMMIT "unknown"
#endif

#ifndef STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256
#define STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256 "unknown"
#endif

#ifndef STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH
#define STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH ""
#endif

#ifndef STRUKTURE_SOURCE_DIRTY
#define STRUKTURE_SOURCE_DIRTY 1
#endif

#ifndef STRUKTURE_BUILD_CONFIGURATION
#define STRUKTURE_BUILD_CONFIGURATION "unknown"
#endif

#ifndef STRUKTURE_TEST_PULSENET_ARTIFACT
#define STRUKTURE_TEST_PULSENET_ARTIFACT ""
#endif

#ifndef STRUKTURE_TRUSTED_APP_EXECUTABLE_PATH
#define STRUKTURE_TRUSTED_APP_EXECUTABLE_PATH ""
#endif

namespace
{
constexpr double kMinimumLiveEvidenceDurationSec = 60.0;
constexpr double kLiveEvidenceDurationToleranceSec = 1.0;
constexpr double kPipelineParityTolerance = 1.0e-3;
constexpr double kLaneUpdateTolerance = 1.0e-4;
constexpr int kMinimumPipelineSnapshots = 100;
constexpr int kMinimumOscMessagesPerAddress = 10;

const std::array<const char*, 36> kExpectedRealtimeSourcePaths {
    "schemas/test_ui_project_roundtrip.js",
    "cpp/CMakeLists.txt",
    "cpp/juce_app/CMakeLists.txt",
    "cpp/juce_app/cmake/GenerateAppExecutableBinding.cmake",
    "cpp/juce_app/cmake/ResolveRealtimeSourceDirty.cmake",
    "cpp/juce_app/src/AudioFormatSupport.cpp",
    "cpp/juce_app/src/AudioFormatSupport.h",
    "cpp/juce_app/src/AudioFormatSupport.mm",
    "cpp/juce_app/src/Main.cpp",
    "cpp/juce_app/src/MainComponent.cpp",
    "cpp/juce_app/src/MainComponent.h",
    "cpp/juce_app/src/NativeRealtimeAudioAnalyzer.cpp",
    "cpp/juce_app/src/NativeRealtimeAudioAnalyzer.h",
    "cpp/juce_app/src/NativeSystemAudioCapture.h",
    "cpp/juce_app/src/NativeSystemAudioCapture_mac.mm",
    "cpp/juce_app/src/NativeSystemAudioCapture_stub.cpp",
    "cpp/juce_app/src/NativeSystemAudioCapture_windows.cpp",
    "cpp/juce_app/src/OscRouter.cpp",
    "cpp/juce_app/src/OscRouter.h",
    "cpp/juce_app/src/PlaybackCaptureCorrelation.cpp",
    "cpp/juce_app/src/PlaybackCaptureCorrelation.h",
    "cpp/juce_app/src/PulseNetAppSmoke.cpp",
    "cpp/juce_app/src/PulseNetAppSmoke.h",
    "cpp/juce_app/src/WebBridge.cpp",
    "cpp/juce_app/src/WebBridge.h",
    "cpp/juce_app/src/analysis/PulseNetNativeModel.cpp",
    "cpp/juce_app/src/analysis/PulseNetNativeModel.h",
    "cpp/juce_app/src/analysis/PulseNetEventMetrics.cpp",
    "cpp/juce_app/src/analysis/PulseNetEventMetrics.h",
    "cpp/juce_app/tests/test_native_realtime_audio_analyzer.cpp",
    "cpp/juce_app/tests/test_native_system_audio_capture.cpp",
    "cpp/juce_app/tests/test_playback_capture_correlation.cpp",
    "cpp/juce_app/tests/test_pulsenet_event_metrics.cpp",
    "cpp/juce_app/tests/test_realtime_source_dirty_gate.cmake",
    "cpp/juce_app/tools/audit_pulsenet_egmd_events.cpp",
    "cpp/juce_app/tools/audit_realtime_loopback.cpp",
};

const std::array<String, 3> kOscAddresses {
    "/strukture/realtime/energy",
    "/strukture/realtime/onset",
    "/strukture/realtime/vocals",
};

const std::array<String, 3> kOscValueKeys {
    "energy",
    "onset",
    "vocalLikelihood",
};

const std::array<String, 10> kRealtimeLaneKeys {
    "low",
    "mid",
    "high",
    "energy",
    "onset",
    "bassLikelihood",
    "drumsLikelihood",
    "vocalLikelihood",
    "otherLikelihood",
    "tempoConfidence",
};

struct Args
{
    File outJson;
    File outMarkdown;
    File datasetDir;
    File modelPath;
    File playbackSource;
    String endpointId;
    String captureBackend;
    String sessionId;
    String expectedModelCardSha256;
    String expectedNativeArtifactSha256;
    String expectedThresholdProfileId;
    String expectedAuditExecutableSha256;
    String expectedAppExecutableSha256;
    File appExecutable;
    StringArray unknownArgs;
    double durationSec = 0.0;
    bool pulseNetReleaseSmoke = false;
    bool pulseNetReleaseSmokeSelfTest = false;
    bool outWasAbsolute = false;
    bool modelPathWasAbsolute = false;
    bool appExecutableWasAbsolute = false;
    bool probeStart = false;
    bool requireSignal = false;
    bool requirePipeline = false;
};

struct FeatureSnapshot
{
    std::array<double, 7> values {};
};

struct PipelineState
{
    int snapshotCount = 0;
    int modelSnapshotCount = 0;
    int64 lastDatasetRecordCount = 0;
    std::map<int64, FeatureSnapshot> featuresByRecordCount;
    std::map<String, double> laneMinimum;
    std::map<String, double> laneMaximum;
    int oscPort = 0;
    int oscSendAttempts = 0;
    int oscSendSuccesses = 0;
    int oscReceiveCount = 0;
    double oscMaximumError = 0.0;
    std::map<String, int> oscReceivedByAddress;
    std::map<String, std::deque<double>> oscPendingValues;
};

struct DatasetEvaluation
{
    bool captureVerified = false;
    bool parityVerified = false;
    String status = "missing";
    File wavFile;
    File featureFile;
    File manifestFile;
    String wavSha256;
    String featureSha256;
    String manifestSha256;
    int64 wavSamples = 0;
    int64 recordCount = 0;
    int64 droppedFrames = 0;
    int64 pairedRecords = 0;
    int64 recomputedRecords = 0;
    int64 coveredSamples = 0;
    int64 decodedWavSamples = 0;
    bool windowsContiguous = false;
    bool wavDecoded = false;
    double maximumParityDelta = std::numeric_limits<double>::infinity();
    var manifest;
};

struct PlaybackSourceEvaluation
{
    bool verified = false;
    String sha256;
    int64 bytes = 0;
    double sampleRate = 0.0;
    int channels = 0;
    int bitsPerSample = 0;
    int64 frames = 0;
    double durationSec = 0.0;
};

struct SourceManifestEvaluation
{
    bool schemaValid = false;
    bool exactPathSet = false;
    bool rowsValid = false;
    bool digestRecomputed = false;
    bool verified = false;
    int fileCount = 0;
    String recomputedDigest;
};

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return obj;
}

var getObjProp(const var& object, const Identifier& key)
{
    if (auto* obj = object.getDynamicObject())
        return obj->getProperty(key);
    return {};
}

String sha256ForFile(const File& file)
{
    return file.existsAsFile() ? SHA256(file).toHexString().toLowerCase() : String();
}

SourceManifestEvaluation evaluateSourceManifest(const var& manifest)
{
    SourceManifestEvaluation result;
    result.schemaValid = getObjProp(manifest, "schema").toString()
        == "strukture.realtime_system_audio.source_manifest.v1";
    auto* files = getObjProp(manifest, "files").getArray();
    result.rowsValid = files != nullptr;
    std::set<String> actualPaths;
    String material;
    if (files != nullptr)
    {
        result.fileCount = files->size();
        for (const auto& row : *files)
        {
            const auto path = getObjProp(row, "path").toString();
            const auto sha = getObjProp(row, "sha256").toString().toLowerCase();
            const bool valid = row.isObject()
                && path.isNotEmpty()
                && sha.length() == 64
                && sha.containsOnly("0123456789abcdef")
                && actualPaths.insert(path).second;
            result.rowsValid = result.rowsValid && valid;
            material << path << ":" << sha << "\n";
        }
    }
    std::set<String> expectedPaths;
    for (const auto* path : kExpectedRealtimeSourcePaths)
        expectedPaths.insert(path);
    result.exactPathSet = actualPaths == expectedPaths
        && result.fileCount == static_cast<int>(kExpectedRealtimeSourcePaths.size());
    result.recomputedDigest = SHA256(material.toRawUTF8(), material.getNumBytesAsUTF8())
        .toHexString().toLowerCase();
    result.digestRecomputed = result.rowsValid
        && result.recomputedDigest == getObjProp(manifest, "digest").toString().toLowerCase();
    result.verified = result.schemaValid && result.exactPathSet
        && result.rowsValid && result.digestRecomputed;
    return result;
}

struct BoundFile
{
    File file;
    String sha256;
    int64 bytes = 0;
    Time modified;
    MemoryBlock data;
};

void requireSmoke(bool condition, const String& message)
{
    if (! condition)
        throw std::runtime_error(message.toStdString());
}

bool validSha256(const String& value)
{
    const auto normalized = value.trim().toLowerCase();
    return normalized.length() == 64 && normalized.containsOnly("0123456789abcdef");
}

bool validCommit(const String& value)
{
    const auto normalized = value.trim().toLowerCase();
    return normalized.length() == 40 && normalized.containsOnly("0123456789abcdef");
}

BoundFile bindFile(const File& file, int64 maximumBytes, const String& description)
{
    requireSmoke(file.existsAsFile(), description + " does not exist");
    requireSmoke(! file.isSymbolicLink(), description + " must not be a symbolic link");
    const auto bytes = file.getSize();
    requireSmoke(bytes > 0 && bytes <= maximumBytes,
                 description + " byte count is outside the fixed bound");
    MemoryBlock data;
    requireSmoke(file.loadFileAsData(data), "cannot read " + description);
    requireSmoke(static_cast<int64>(data.getSize()) == bytes,
                 description + " changed while it was read");
    return { file, SHA256(data).toHexString().toLowerCase(), bytes,
             file.getLastModificationTime(), std::move(data) };
}

BoundFile writeExclusiveExecutableCopy(const BoundFile& source,
                                       const File& destination)
{
    requireSmoke(destination.getParentDirectory().isDirectory(),
                 "private app-copy parent directory is unavailable");
    requireSmoke(! destination.exists(), "private app-copy destination already exists");
#if JUCE_WINDOWS
    const auto path = destination.getFullPathName();
    HANDLE handle = CreateFileW(path.toWideCharPointer(), GENERIC_WRITE, 0, nullptr,
                                CREATE_NEW, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH,
                                nullptr);
    requireSmoke(handle != INVALID_HANDLE_VALUE, "cannot create private app copy");
    bool open = true;
    try
    {
        size_t offset = 0;
        const auto byteCount = source.data.getSize();
        while (offset < byteCount)
        {
            DWORD written = 0;
            const auto chunk = static_cast<DWORD>(
                std::min<size_t>(byteCount - offset, 1u << 30));
            requireSmoke(WriteFile(handle,
                                   static_cast<const char*>(source.data.getData()) + offset,
                                   chunk, &written, nullptr)
                             && written == chunk,
                         "cannot write private app copy");
            offset += written;
        }
        requireSmoke(FlushFileBuffers(handle) != 0, "cannot flush private app copy");
        requireSmoke(CloseHandle(handle) != 0, "cannot close private app copy");
        open = false;
    }
    catch (...)
    {
        if (open) CloseHandle(handle);
        DeleteFileW(path.toWideCharPointer());
        throw;
    }
#else
    const int descriptor = ::open(destination.getFullPathName().toRawUTF8(),
                                  O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                                  0700);
    requireSmoke(descriptor >= 0, "cannot create private app copy");
    bool open = true;
    try
    {
        size_t offset = 0;
        const auto byteCount = source.data.getSize();
        while (offset < byteCount)
        {
            const auto written = ::write(
                descriptor,
                static_cast<const char*>(source.data.getData()) + offset,
                byteCount - offset);
            requireSmoke(written > 0, "cannot write private app copy");
            offset += static_cast<size_t>(written);
        }
        requireSmoke(::fchmod(descriptor, 0700) == 0,
                     "cannot protect private app copy");
        requireSmoke(::fsync(descriptor) == 0, "cannot fsync private app copy");
        requireSmoke(::close(descriptor) == 0, "cannot close private app copy");
        open = false;
        const int parent = ::open(
            destination.getParentDirectory().getFullPathName().toRawUTF8(),
            O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        if (parent >= 0) { ::fsync(parent); ::close(parent); }
    }
    catch (...)
    {
        if (open) ::close(descriptor);
        ::unlink(destination.getFullPathName().toRawUTF8());
        throw;
    }
#endif
    const auto copy = bindFile(destination, source.bytes, "private app executable copy");
    requireSmoke(copy.bytes == source.bytes && copy.sha256 == source.sha256,
                 "private app executable copy differs from the trusted build target");
    return copy;
}

void requireUnchanged(const BoundFile& before, int64 maximumBytes, const String& description)
{
    const auto after = bindFile(before.file, maximumBytes, description);
    requireSmoke(after.bytes == before.bytes && after.sha256 == before.sha256
                     && after.modified == before.modified,
                 description + " changed during the offline inference audit");
}

var parseBoundJson(const BoundFile& binding, const String& description)
{
    const auto text = String::fromUTF8(static_cast<const char*>(binding.data.getData()),
                                       static_cast<int>(binding.data.getSize()));
    const auto parsed = JSON::parse(text);
    requireSmoke(parsed.isObject(), description + " is not a JSON object");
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
        requireSmoke(std::isfinite(number), "canonical JSON rejects non-finite numbers");
        std::array<char, 64> buffer {};
        const auto result = std::to_chars(buffer.data(), buffer.data() + buffer.size(), number,
                                          std::chars_format::general);
        requireSmoke(result.ec == std::errc {}, "cannot serialize canonical JSON number");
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

var withoutProperty(const var& source, const Identifier& omitted)
{
    auto copy = JSON::parse(JSON::toString(source, false));
    requireSmoke(copy.isObject(), "cannot copy JSON object");
    copy.getDynamicObject()->removeProperty(omitted);
    return copy;
}

var fileBinding(const BoundFile& value)
{
    return var(makeObj({
        { "path", value.file.getFullPathName() },
        { "byteCount", value.bytes },
        { "sha256", value.sha256 },
    }).get());
}

StringArray exactModelInventory(const File& directory)
{
    StringArray inventory;
    for (const auto& child : directory.findChildFiles(File::findFilesAndDirectories, false))
        inventory.add(child.getFileName());
    inventory.sort(true);
    return inventory;
}

void requireExactModelInventory(const File& directory)
{
    StringArray expected;
    expected.add("model_card.json");
    expected.add("realtime_values.native.json");
    requireSmoke(exactModelInventory(directory) == expected,
                 "model staging directory must contain exactly model_card.json and realtime_values.native.json");
}

void atomicNoOverwrite(const File& output, const String& text)
{
    requireSmoke(output.getParentDirectory().isDirectory(),
                 "output parent directory must already exist");
    requireSmoke(! output.exists(), "output already exists (no overwrite)");
    const auto temporary = output.getSiblingFile("." + output.getFileName()
                                                  + ".tmp-" + Uuid().toString());
    const auto bytes = text.toUTF8();
    const auto byteCount = static_cast<size_t>(bytes.sizeInBytes() - 1);
#if JUCE_WINDOWS
    const auto temporaryPath = temporary.getFullPathName();
    const auto outputPath = output.getFullPathName();
    HANDLE handle = CreateFileW(temporaryPath.toWideCharPointer(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH, nullptr);
    requireSmoke(handle != INVALID_HANDLE_VALUE, "cannot create exclusive temporary output");
    bool open = true;
    try
    {
        size_t offset = 0;
        while (offset < byteCount)
        {
            DWORD written = 0;
            const auto chunk = static_cast<DWORD>(std::min<size_t>(byteCount - offset, 1u << 30));
            requireSmoke(WriteFile(handle, bytes.getAddress() + offset, chunk, &written, nullptr)
                             && written == chunk,
                         "cannot write temporary output");
            offset += written;
        }
        requireSmoke(FlushFileBuffers(handle) != 0, "cannot flush temporary output");
        requireSmoke(CloseHandle(handle) != 0, "cannot close temporary output");
        open = false;
        requireSmoke(MoveFileExW(temporaryPath.toWideCharPointer(),
                                 outputPath.toWideCharPointer(),
                                 MOVEFILE_WRITE_THROUGH) != 0,
                     "cannot atomically publish no-overwrite output");
    }
    catch (...)
    {
        if (open) CloseHandle(handle);
        DeleteFileW(temporaryPath.toWideCharPointer());
        throw;
    }
#else
    const int descriptor = ::open(temporary.getFullPathName().toRawUTF8(),
                                  O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
    requireSmoke(descriptor >= 0, "cannot create exclusive temporary output");
    bool open = true;
    bool linked = false;
    try
    {
        size_t offset = 0;
        while (offset < byteCount)
        {
            const auto written = ::write(descriptor, bytes.getAddress() + offset, byteCount - offset);
            requireSmoke(written > 0, "cannot write temporary output");
            offset += static_cast<size_t>(written);
        }
        requireSmoke(::fsync(descriptor) == 0, "cannot fsync temporary output");
        requireSmoke(::close(descriptor) == 0, "cannot close temporary output");
        open = false;
        requireSmoke(::link(temporary.getFullPathName().toRawUTF8(),
                            output.getFullPathName().toRawUTF8()) == 0,
                     "cannot atomically publish no-overwrite output");
        linked = true;
        requireSmoke(::unlink(temporary.getFullPathName().toRawUTF8()) == 0,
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

double finiteNumber(const var& value, const String& description)
{
    requireSmoke(value.isInt() || value.isInt64() || value.isDouble(),
                 description + " must be numeric");
    const auto result = static_cast<double>(value);
    requireSmoke(std::isfinite(result), description + " must be finite");
    return result;
}

bool exactDouble(double left, double right)
{
    std::uint64_t leftBits = 0;
    std::uint64_t rightBits = 0;
    static_assert(sizeof(leftBits) == sizeof(left));
    std::memcpy(&leftBits, &left, sizeof(left));
    std::memcpy(&rightBits, &right, sizeof(right));
    return leftBits == rightBits;
}

bool exactInteger(const var& value, int64 expected)
{
    return (value.isInt() && static_cast<int64>(static_cast<int>(value)) == expected)
        || (value.isInt64() && static_cast<int64>(value) == expected);
}

bool hasExactProperties(const var& value,
                        std::initializer_list<const char*> expected)
{
    auto* object = value.getDynamicObject();
    if (object == nullptr
        || object->getProperties().size() != static_cast<int>(expected.size()))
        return false;
    return std::all_of(expected.begin(), expected.end(), [object] (const char* key) {
        return object->hasProperty(key);
    });
}

bool exactSampleClockContract(const var& value, int64 sampleRate)
{
    return hasExactProperties(value, {
               "schema", "id", "sampleRate", "frameRateHz", "boundaryRule",
               "includeFinalPartial", "finalPartialRule" })
        && getObjProp(value, "schema").toString()
            == "strukture.audio.frame_contract.v1"
        && getObjProp(value, "id").toString()
            == "exact_sample_clock_15hz_floor_v1"
        && exactInteger(getObjProp(value, "sampleRate"), sampleRate)
        && exactInteger(getObjProp(value, "frameRateHz"), 15)
        && getObjProp(value, "boundaryRule").toString()
            == "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)"
        && getObjProp(value, "includeFinalPartial").isBool()
        && static_cast<bool>(getObjProp(value, "includeFinalPartial"))
        && getObjProp(value, "finalPartialRule").toString()
            == "clip_end_to_total_samples";
}

double roundThreshold(double value)
{
    return std::round(value * 1.0e12) / 1.0e12;
}

std::vector<double> replayThresholdGridNeighbors(double activationThreshold,
                                                 double thresholdStep,
                                                 const String& name)
{
    const auto rawStepCount = std::floor(1.0 / thresholdStep);
    requireSmoke(std::isfinite(rawStepCount) && rawStepCount >= 1.0
                     && rawStepCount <= 1'000'000.0,
                 name + " threshold grid is outside the fixed validation bound");
    std::set<double> uniqueGrid;
    const auto stepCount = static_cast<int64>(rawStepCount);
    for (int64 index = 1; index <= stepCount; ++index)
        uniqueGrid.insert(roundThreshold(static_cast<double>(index) * thresholdStep));
    const std::vector<double> grid(uniqueGrid.begin(), uniqueGrid.end());
    const auto roundedActivation = roundThreshold(activationThreshold);
    const auto found = std::find(grid.begin(), grid.end(), roundedActivation);
    requireSmoke(found != grid.end(), name + " activation threshold is outside the declared grid");
    std::vector<double> neighbors;
    if (found != grid.begin())
        neighbors.push_back(*std::prev(found));
    if (std::next(found) != grid.end())
        neighbors.push_back(*std::next(found));
    requireSmoke(! neighbors.empty(), name + " threshold grid has no replayable neighbors");
    return neighbors;
}

std::pair<double, double> validateCountContract(const var& head, const String& name)
{
    const auto counts = getObjProp(head, "validationCounts");
    requireSmoke(hasExactProperties(counts, {
                     "truePositive", "falsePositive", "falseNegative",
                     "precision", "recall", "f1" }),
                 name + " validationCounts have an unexpected shape");
    const auto tpValue = getObjProp(counts, "truePositive");
    const auto fpValue = getObjProp(counts, "falsePositive");
    const auto fnValue = getObjProp(counts, "falseNegative");
    requireSmoke((tpValue.isInt() || tpValue.isInt64())
                     && (fpValue.isInt() || fpValue.isInt64())
                     && (fnValue.isInt() || fnValue.isInt64()),
                 name + " validation counts must be integers");
    const auto tp = static_cast<int64>(tpValue);
    const auto fp = static_cast<int64>(fpValue);
    const auto fn = static_cast<int64>(fnValue);
    requireSmoke(tp >= 0 && fp >= 0 && fn >= 0, name + " validation counts must be non-negative");
    const auto precision = tp + fp > 0 ? static_cast<double>(tp) / static_cast<double>(tp + fp) : 0.0;
    const auto recall = tp + fn > 0 ? static_cast<double>(tp) / static_cast<double>(tp + fn) : 0.0;
    const auto f1 = precision + recall > 0.0 ? 2.0 * precision * recall / (precision + recall) : 0.0;
    requireSmoke(std::abs(finiteNumber(getObjProp(counts, "precision"), name + " precision") - precision) <= 1.0e-12
                     && std::abs(finiteNumber(getObjProp(counts, "recall"), name + " recall") - recall) <= 1.0e-12
                     && std::abs(finiteNumber(getObjProp(counts, "f1"), name + " f1") - f1) <= 1.0e-12,
                 name + " validation metrics do not match integer counts");
    requireSmoke(precision >= 0.82 && recall >= 0.62,
                 name + " does not satisfy the 0.82 precision / 0.62 recall selection margins");
    return { precision, recall };
}

String validateCausalFrameV3Profile(const var& profile)
{
    requireSmoke(hasExactProperties(profile, {
                     "eventExtraction", "extractor", "candidateRule",
                     "scoreAvailability", "maximumEventsPerFramePerHead",
                     "futureLookaheadFrames", "refractoryFrames", "releaseRatio",
                     "releaseThresholdUsed", "rearmPolicy", "primaryToleranceMs",
                     "featureFrameContract", "selectionAlgorithm", "thresholdStep",
                     "selectionMinimumPrecision", "selectionMinimumRecall",
                     "fixedThresholdMatchingAlgorithm", "robustFoldAssignmentAlgorithm",
                     "robustFoldAssignmentSha256", "robustFoldCount", "robustGroupCount",
                     "robustEveryFoldMinimumPrecision", "robustEveryFoldMinimumRecall",
                     "robustNeighborPlateauRequired", "onset", "drumsLikelihood",
                     "thresholdProfileId" }),
                 "eventThresholdProfile has an unexpected causal-frame-v3 shape");
    const auto frameContract = getObjProp(profile, "featureFrameContract");
    const auto foldAssignmentSha = getObjProp(profile, "robustFoldAssignmentSha256").toString();
    const auto thresholdStep = finiteNumber(getObjProp(profile, "thresholdStep"), "thresholdStep");
    requireSmoke(getObjProp(profile, "eventExtraction").toString() == "causal-frame-v3"
                     && getObjProp(profile, "extractor").toString()
                            == "causal_current_frame_threshold_per_frame_v3"
                     && getObjProp(profile, "candidateRule").toString()
                            == "one_event_per_current_frame_at_or_above_activation_threshold"
                     && getObjProp(profile, "scoreAvailability").toString() == "feature_frame_end"
                     && exactInteger(getObjProp(profile, "maximumEventsPerFramePerHead"), 1)
                     && exactInteger(getObjProp(profile, "futureLookaheadFrames"), 0)
                     && exactInteger(getObjProp(profile, "refractoryFrames"), 0)
                     && exactDouble(finiteNumber(getObjProp(profile, "releaseRatio"), "releaseRatio"), 1.0)
                     && getObjProp(profile, "releaseThresholdUsed").isBool()
                     && ! static_cast<bool>(getObjProp(profile, "releaseThresholdUsed"))
                     && getObjProp(profile, "rearmPolicy").toString() == "stateless_each_frame"
                     && exactDouble(finiteNumber(getObjProp(profile, "primaryToleranceMs"), "primaryToleranceMs"), 100.0)
                     && getObjProp(profile, "selectionAlgorithm").toString()
                            == "grouped_maximin_margin_with_neighbor_plateau_then_fold_f1_then_full_f1_then_precision_then_threshold_v1"
                     && getObjProp(profile, "fixedThresholdMatchingAlgorithm").toString()
                            == "render_local_maximum_cardinality_v1"
                     && getObjProp(profile, "robustFoldAssignmentAlgorithm").toString()
                            == "deterministic_greedy_kit_reference_balance_sha256_v1"
                     && foldAssignmentSha == foldAssignmentSha.trim().toLowerCase()
                     && validSha256(foldAssignmentSha)
                     && exactInteger(getObjProp(profile, "robustFoldCount"), 7)
                     && exactInteger(getObjProp(profile, "robustGroupCount"), 77)
                     && thresholdStep > 0.0
                     && thresholdStep <= 0.25
                     && exactDouble(finiteNumber(getObjProp(profile, "robustEveryFoldMinimumPrecision"), "robustEveryFoldMinimumPrecision"), 0.80)
                     && exactDouble(finiteNumber(getObjProp(profile, "robustEveryFoldMinimumRecall"), "robustEveryFoldMinimumRecall"), 0.60)
                     && getObjProp(profile, "robustNeighborPlateauRequired").isBool()
                     && static_cast<bool>(getObjProp(profile, "robustNeighborPlateauRequired"))
                     && exactDouble(finiteNumber(getObjProp(profile, "selectionMinimumPrecision"), "selectionMinimumPrecision"), 0.82)
                     && exactDouble(finiteNumber(getObjProp(profile, "selectionMinimumRecall"), "selectionMinimumRecall"), 0.62),
                 "eventThresholdProfile is not the exact causal-frame-v3 selection contract");
    requireSmoke(hasExactProperties(frameContract, {
                     "schema", "id", "frameRateHz", "boundaryRule",
                     "includeFinalPartial", "finalPartialRule" })
                     && getObjProp(frameContract, "schema").toString()
                            == "strukture.audio.frame_contract.v1"
                     && getObjProp(frameContract, "id").toString()
                            == "exact_sample_clock_15hz_floor_v1"
                     && exactInteger(getObjProp(frameContract, "frameRateHz"), 15)
                     && getObjProp(frameContract, "boundaryRule").toString()
                            == "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)"
                     && getObjProp(frameContract, "includeFinalPartial").isBool()
                     && static_cast<bool>(getObjProp(frameContract, "includeFinalPartial"))
                     && getObjProp(frameContract, "finalPartialRule").toString()
                            == "clip_end_to_total_samples",
                 "eventThresholdProfile feature-frame contract is invalid");
    for (const auto* key : { "onset", "drumsLikelihood" })
    {
        const auto head = getObjProp(profile, key);
        const auto name = String(key);
        const auto activationThreshold = finiteNumber(
            getObjProp(head, "activationThreshold"), name + " activationThreshold");
        requireSmoke(hasExactProperties(head, {
                         "activationThreshold", "minimumPrecision", "minimumRecall",
                         "validationCounts", "robustValidation" })
                         && activationThreshold > 0.0
                         && activationThreshold <= 1.0
                         && exactDouble(finiteNumber(getObjProp(head, "minimumPrecision"), String(key) + " minimumPrecision"), 0.80)
                         && exactDouble(finiteNumber(getObjProp(head, "minimumRecall"), String(key) + " minimumRecall"), 0.60),
                     String(key) + " operating contract is invalid");
        const auto [precision, recall] = validateCountContract(head, key);
        const auto robustness = getObjProp(head, "robustValidation");
        const auto minimumFoldPrecision = finiteNumber(
            getObjProp(robustness, "minimumFoldPrecision"), name + " minimumFoldPrecision");
        const auto minimumFoldRecall = finiteNumber(
            getObjProp(robustness, "minimumFoldRecall"), name + " minimumFoldRecall");
        const auto minimumFoldF1 = finiteNumber(
            getObjProp(robustness, "minimumFoldF1"), name + " minimumFoldF1");
        const auto robustMargin = finiteNumber(
            getObjProp(robustness, "robustMargin"), name + " robustMargin");
        const auto expectedMargin = std::min({
            precision - 0.80,
            recall - 0.60,
            minimumFoldPrecision - 0.80,
            minimumFoldRecall - 0.60,
        });
        requireSmoke(hasExactProperties(robustness, {
                         "foldAssignmentSha256", "foldCount", "groupCount",
                         "minimumFoldPrecision", "minimumFoldRecall", "minimumFoldF1",
                         "robustMargin", "neighborThresholds", "neighborPlateauPass",
                         "allFoldsPass" })
                         && getObjProp(robustness, "foldAssignmentSha256")
                                .toString() == foldAssignmentSha
                         && exactInteger(getObjProp(robustness, "foldCount"), 7)
                         && exactInteger(getObjProp(robustness, "groupCount"), 77)
                         && minimumFoldPrecision >= 0.80
                         && minimumFoldPrecision <= 1.0
                         && minimumFoldRecall >= 0.60
                         && minimumFoldRecall <= 1.0
                         && minimumFoldF1 >= 0.0
                         && minimumFoldF1 <= 1.0
                         && robustMargin >= 0.0
                         && robustMargin <= 1.0
                         && std::abs(robustMargin - expectedMargin) <= 1.0e-12
                                + 1.0e-12 * std::max(std::abs(robustMargin),
                                                     std::abs(expectedMargin))
                         && getObjProp(robustness, "neighborPlateauPass").isBool()
                         && static_cast<bool>(getObjProp(robustness, "neighborPlateauPass"))
                         && getObjProp(robustness, "allFoldsPass").isBool()
                         && static_cast<bool>(getObjProp(robustness, "allFoldsPass")),
                     String(key) + " robust validation proof is invalid");
        const auto expectedNeighbors = replayThresholdGridNeighbors(
            activationThreshold, thresholdStep, name);
        auto* neighbors = getObjProp(robustness, "neighborThresholds").getArray();
        requireSmoke(neighbors != nullptr
                         && expectedNeighbors.size() == 2
                         && neighbors->size() == 2,
                     name + " robust neighbor thresholds do not match the declared grid");
        for (int index = 0; index < neighbors->size(); ++index)
        {
            const auto observed = finiteNumber(
                neighbors->getReference(index), name + " robust neighbor threshold");
            requireSmoke(std::abs(observed - expectedNeighbors[static_cast<size_t>(index)])
                             <= 1.0e-12,
                         name + " robust neighbor thresholds do not replay from the declared grid");
        }
    }
    const auto profileId = getObjProp(profile, "thresholdProfileId").toString();
    const auto recomputedProfileId = canonicalDigest(withoutProperty(profile, "thresholdProfileId"));
    requireSmoke(profileId == profileId.trim().toLowerCase()
                     && validSha256(profileId) && recomputedProfileId == profileId,
                 "thresholdProfileId is not the canonical profile digest (claimed=" + profileId
                     + ", recomputed=" + recomputedProfileId + ")");
    return profileId;
}

String platformId()
{
#if defined(__aarch64__) || defined(_M_ARM64)
    constexpr const char* architecture = "arm64";
#elif defined(__x86_64__) || defined(_M_X64)
    constexpr const char* architecture = "x86_64";
#else
    constexpr const char* architecture = "unknown";
#endif
#if JUCE_WINDOWS
    return String("windows-") + architecture;
#elif JUCE_MAC
    return String("macos-") + architecture;
#elif JUCE_LINUX
    return String("linux-") + architecture;
#else
    return "unknown-platform";
#endif
}

void validateRuntimeProfile(const var& runtime, const var& frozen, const String& profileId)
{
    requireSmoke(runtime.isObject()
                     && getObjProp(runtime, "mode").toString() == "causal-frame-v3"
                     && getObjProp(runtime, "eventExtraction").toString() == "causal-frame-v3"
                     && getObjProp(runtime, "extractor").toString()
                            == getObjProp(frozen, "extractor").toString()
                     && getObjProp(runtime, "candidateRule").toString()
                            == getObjProp(frozen, "candidateRule").toString()
                     && getObjProp(runtime, "thresholdProfileId").toString() == profileId
                     && getObjProp(runtime, "scoreAvailability").toString() == "feature_frame_end"
                     && exactInteger(getObjProp(runtime, "maximumEventsPerFramePerHead"), 1)
                     && exactInteger(getObjProp(runtime, "futureLookaheadFrames"), 0)
                     && exactInteger(getObjProp(runtime, "refractoryFrames"), 0)
                     && exactDouble(finiteNumber(getObjProp(runtime, "releaseRatio"), "runtime releaseRatio"), 1.0)
                     && getObjProp(runtime, "releaseThresholdUsed").isBool()
                     && ! static_cast<bool>(getObjProp(runtime, "releaseThresholdUsed"))
                     && getObjProp(runtime, "rearmPolicy").toString() == "stateless_each_frame"
                     && getObjProp(runtime, "stateful").isBool()
                     && ! static_cast<bool>(getObjProp(runtime, "stateful"))
                     && exactDouble(finiteNumber(getObjProp(getObjProp(runtime, "onset"), "activationThreshold"),
                                     "runtime onset threshold")
                            , finiteNumber(getObjProp(getObjProp(frozen, "onset"), "activationThreshold"),
                                           "frozen onset threshold"))
                     && exactDouble(finiteNumber(getObjProp(getObjProp(runtime, "drumsLikelihood"), "activationThreshold"),
                                     "runtime drums threshold")
                            , finiteNumber(getObjProp(getObjProp(frozen, "drumsLikelihood"), "activationThreshold"),
                                           "frozen drums threshold")),
                 "production analyzer did not publish the exact frozen causal-frame-v3 runtime profile");
}

Array<var> runDeterministicInferences(NativeRealtimeAudioAnalyzer& analyzer,
                                      const var& frozenProfile,
                                      const String& profileId,
                                      String& inputSha256)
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
        requireSmoke(snapshot.isObject(), "production analyzer returned no inference snapshot");
        requireSmoke(static_cast<bool>(getObjProp(snapshot, "modelLoaded")),
                     "production analyzer unloaded the model during inference");
        validateRuntimeProfile(getObjProp(snapshot, "eventThresholdProfile"),
                               frozenProfile, profileId);
        const auto frames = static_cast<int64>(static_cast<double>(getObjProp(snapshot, "framesProcessed")));
        requireSmoke(frames == previousFrames + samplesPerInference,
                     "production analyzer frame counter did not advance exactly once");
        previousFrames = frames;
        const auto values = getObjProp(snapshot, "values");
        requireSmoke(values.isObject(), "production analyzer omitted values");
        const auto onset = static_cast<float>(finiteNumber(getObjProp(values, "onset"), "onset output"));
        const auto drums = static_cast<float>(finiteNumber(getObjProp(values, "drumsLikelihood"),
                                                          "drumsLikelihood output"));
        const auto onsetEvent = getObjProp(values, "onsetEvent");
        const auto drumsEvent = getObjProp(values, "drumsEvent");
        requireSmoke(onsetEvent.isBool() && drumsEvent.isBool(),
                     "production analyzer event outputs are not booleans");
        const auto onsetThreshold = finiteNumber(
            getObjProp(getObjProp(frozenProfile, "onset"), "activationThreshold"),
            "onset activation threshold");
        const auto drumsThreshold = finiteNumber(
            getObjProp(getObjProp(frozenProfile, "drumsLikelihood"), "activationThreshold"),
            "drums activation threshold");
        const bool expectedOnset = static_cast<double>(onset) >= onsetThreshold;
        const bool expectedDrums = static_cast<double>(drums) >= drumsThreshold;
        requireSmoke(static_cast<bool>(onsetEvent) == expectedOnset
                         && static_cast<bool>(drumsEvent) == expectedDrums,
                     "observed production event outputs differ from causal-frame-v3 score parity");
        observations.add(var(makeObj({
            { "inferenceIndex", inference },
            { "sampleCount", samplesPerInference },
            { "sampleRate", sampleRate },
            { "framesProcessed", frames },
            { "values", values },
            { "onsetExpectedEvent", expectedOnset },
            { "drumsExpectedEvent", expectedDrums },
            { "runtimeEventThresholdProfile", getObjProp(snapshot, "eventThresholdProfile") },
        }).get()));
    }
    inputSha256 = SHA256(inputBytes).toHexString().toLowerCase();
    return observations;
}

struct AppOwnedSmokeResult
{
    var receipt;
    String receiptCanonicalSha256;
};

void requireBindingObject(const var& binding, const BoundFile& expected,
                          const String& description)
{
    requireSmoke(binding.isObject()
                     && getObjProp(binding, "path").toString()
                            == expected.file.getFullPathName()
                     && static_cast<int64>(finiteNumber(
                            getObjProp(binding, "byteCount"), description + " byteCount"))
                            == expected.bytes
                     && getObjProp(binding, "sha256").toString().toLowerCase()
                            == expected.sha256,
                 description + " binding differs");
}

void validateAppBoundaryContract(const var& boundary)
{
    const auto below = getObjProp(boundary, "below");
    const auto equal = getObjProp(boundary, "equal");
    const auto above = getObjProp(boundary, "above");
    const auto* repeated = getObjProp(boundary, "repeatedAbove").getArray();
    requireSmoke(boundary.isObject()
                     && getObjProp(boundary, "implementation").toString()
                            == "PulseNetNativeModel::causalFrameEvent"
                     && getObjProp(boundary, "comparison").toString()
                            == "double_promoted_float_greater_than_or_equal_double_threshold"
                     && getObjProp(boundary, "stateful").isBool()
                     && ! static_cast<bool>(getObjProp(boundary, "stateful"))
                     && below.isObject() && getObjProp(below, "event").isBool()
                     && ! static_cast<bool>(getObjProp(below, "event"))
                     && equal.isObject() && getObjProp(equal, "event").isBool()
                     && static_cast<bool>(getObjProp(equal, "event"))
                     && above.isObject() && getObjProp(above, "event").isBool()
                     && static_cast<bool>(getObjProp(above, "event"))
                     && repeated != nullptr && repeated->size() == 2
                     && repeated->getReference(0).isBool()
                     && repeated->getReference(1).isBool()
                     && static_cast<bool>(repeated->getReference(0))
                     && static_cast<bool>(repeated->getReference(1)),
                 "app-owned causal-frame-v3 boundary contract is invalid");
    const auto threshold = finiteNumber(getObjProp(boundary, "threshold"), "boundary threshold");
    const auto belowScore = static_cast<float>(finiteNumber(getObjProp(below, "score"), "below score"));
    const auto equalScore = static_cast<float>(finiteNumber(getObjProp(equal, "score"), "equal score"));
    const auto aboveScore = static_cast<float>(finiteNumber(getObjProp(above, "score"), "above score"));
    requireSmoke(static_cast<double>(belowScore) < threshold
                     && exactDouble(static_cast<double>(equalScore), threshold)
                     && static_cast<double>(aboveScore) > threshold,
                 "app-owned boundary scores do not straddle the exact threshold");
}

AppOwnedSmokeResult runAppOwnedSmoke(const BoundFile& app,
                                     const BoundFile& card,
                                     const BoundFile& native,
                                     const var& frozenProfile,
                                     const String& profileId,
                                     const Array<var>& auditObservations,
                                     const String& deterministicInputSha256,
                                     bool selfTest)
{
    requireSmoke(! app.file.isSymbolicLink(), "app executable must not be a symbolic link");
#if ! JUCE_WINDOWS
    requireSmoke(::access(app.file.getFullPathName().toRawUTF8(), X_OK) == 0,
                 "app executable is not executable");
#endif
    const auto tempDirectory = File::getSpecialLocation(File::tempDirectory)
        .getChildFile("strukture-app-owned-pulsenet-smoke-" + Uuid().toString());
    requireSmoke(tempDirectory.createDirectory(),
                 "cannot create app-owned smoke receipt directory");
    try
    {
        const auto privateApp = writeExclusiveExecutableCopy(
            app, tempDirectory.getChildFile(app.file.getFileName()));
        const auto receiptPath = tempDirectory.getChildFile("app-owned-receipt.json");
        const auto challenge = Uuid().toString();
        StringArray command;
        command.add(privateApp.file.getFullPathName());
        command.add("--pulsenet-app-smoke-worker");
        if (selfTest) command.add("--pulsenet-app-smoke-self-test");
        command.add("--model-card");
        command.add(card.file.getFullPathName());
        command.add("--output");
        command.add(receiptPath.getFullPathName());
        command.add("--challenge");
        command.add(challenge);
        command.add("--expected-model-card-sha256");
        command.add(card.sha256);
        command.add("--expected-native-sha256");
        command.add(native.sha256);
        command.add("--expected-profile-id");
        command.add(profileId);
        command.add("--expected-app-sha256");
        command.add(app.sha256);
        command.add("--source-app-executable");
        command.add(app.file.getFullPathName());
        command.add("--source-app-byte-count");
        command.add(String(app.bytes));

        ChildProcess child;
        requireSmoke(child.start(command), "cannot start exact StruKture app smoke worker");
        requireSmoke(child.waitForProcessToFinish(60000),
                     "StruKture app smoke worker exceeded 60 seconds");
        const auto childOutput = child.readAllProcessOutput();
        requireSmoke(child.getExitCode() == 0,
                     "StruKture app smoke worker failed: " + childOutput);
        const auto receiptBinding = bindFile(receiptPath, 16 * 1024 * 1024,
                                             "app-owned smoke receipt");
        const auto receipt = parseBoundJson(receiptBinding, "app-owned smoke receipt");
        const auto digest = getObjProp(receipt, "reportDigest");
        requireSmoke(digest.isObject()
                         && getObjProp(digest, "algorithm").toString()
                                == "sha256-canonical-json-v1"
                         && validSha256(getObjProp(digest, "sha256").toString())
                         && canonicalDigest(withoutProperty(receipt, "reportDigest"))
                                == getObjProp(digest, "sha256").toString(),
                     "app-owned smoke receipt is not self-bound");
        const auto expectedSchema = selfTest
            ? "strukture.pulsenet.app_owned_runtime_smoke.self_test.v1"
            : "strukture.pulsenet.app_owned_runtime_smoke.v1";
        const auto expectedStatus = selfTest ? "self_test_passed"
                                             : "app_owned_runtime_smoke_passed";
        const auto source = getObjProp(receipt, "source");
        const auto model = getObjProp(receipt, "model");
        const auto inference = getObjProp(receipt, "inference");
        const auto load = getObjProp(receipt, "loadObservation");
        requireSmoke(getObjProp(receipt, "schema").toString() == expectedSchema
                         && getObjProp(receipt, "status").toString() == expectedStatus
                         && getObjProp(receipt, "challenge").toString() == challenge
                         && source.isObject()
                         && getObjProp(source, "commit").toString()
                                == String(STRUKTURE_SOURCE_COMMIT).toLowerCase()
                         && getObjProp(source, "dirty").isBool()
                         && static_cast<bool>(getObjProp(source, "dirty"))
                                == (STRUKTURE_SOURCE_DIRTY != 0)
                         && getObjProp(source, "buildConfiguration").toString()
                                == String(STRUKTURE_BUILD_CONFIGURATION)
                         && getObjProp(source, "manifestDigest").toString()
                                == String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256).toLowerCase()
                         && getObjProp(receipt, "guiCreated").isBool()
                         && ! static_cast<bool>(getObjProp(receipt, "guiCreated"))
                         && getObjProp(receipt, "liveAudioAccessed").isBool()
                         && ! static_cast<bool>(getObjProp(receipt, "liveAudioAccessed"))
                         && getObjProp(receipt, "final40Accessed").isBool()
                         && ! static_cast<bool>(getObjProp(receipt, "final40Accessed"))
                         && getObjProp(receipt, "humanApprovalRequired").isBool()
                         && ! static_cast<bool>(getObjProp(receipt, "humanApprovalRequired"))
                         && getObjProp(receipt, "launchMode").toString()
                                == "private_bound_executable_copy",
                     "app-owned smoke receipt envelope/source is invalid");
        requireBindingObject(getObjProp(receipt, "appExecutable"), privateApp,
                             "app-owned private executable");
        requireBindingObject(getObjProp(receipt, "sourceAppExecutable"), app,
                             "app-owned source executable");
        requireBindingObject(getObjProp(model, "modelCard"), card,
                             "app-owned model card");
        requireBindingObject(getObjProp(model, "nativeArtifact"), native,
                             "app-owned native artifact");
        requireSmoke(getObjProp(model, "thresholdProfileId").toString() == profileId,
                     "app-owned threshold-profile ID differs");
        requireSmoke(canonicalJson(getObjProp(model, "eventThresholdProfile"))
                         == canonicalJson(frozenProfile),
                     "app-owned threshold profile differs");
        requireSmoke(static_cast<bool>(getObjProp(load, "modelLoaded")),
                     "app-owned load snapshot is not loaded");
        requireSmoke(getObjProp(load, "modelInputSha256").toString() == card.sha256,
                     "app-owned model-card hash differs: "
                         + getObjProp(load, "modelInputSha256").toString());
        requireSmoke(getObjProp(load, "modelArtifactSha256").toString() == native.sha256,
                     "app-owned native-artifact hash differs: "
                         + getObjProp(load, "modelArtifactSha256").toString());
        const auto* observations = getObjProp(inference, "observations").getArray();
        requireSmoke(inference.isObject()
                         && getObjProp(inference, "implementation").toString()
                                == "StruKtureApp::NativeRealtimeAudioAnalyzer::processTestFrame"
                         && getObjProp(inference, "deterministicInputSha256").toString()
                                == deterministicInputSha256
                         && exactInteger(getObjProp(inference, "inferenceCount"), 2)
                         && observations != nullptr && observations->size() == 2,
                     "app-owned inference envelope is invalid");
        for (int index = 0; index < 2; ++index)
        {
            const auto childObservation = observations->getReference(index);
            const auto auditObservation = auditObservations.getReference(index);
            const auto childValues = getObjProp(childObservation, "values");
            const auto auditValues = getObjProp(auditObservation, "values");
            requireSmoke(exactInteger(getObjProp(childObservation, "inferenceIndex"), index)
                             && exactInteger(getObjProp(childObservation, "sampleCount"), 3200)
                             && exactDouble(finiteNumber(getObjProp(childObservation, "sampleRate"),
                                                         "app-owned sampleRate"), 48000.0)
                             && exactInteger(getObjProp(childObservation, "framesProcessed"),
                                             static_cast<int64>((index + 1) * 3200)),
                         "app-owned observation frame identity is invalid");
            validateRuntimeProfile(getObjProp(childObservation,
                                               "runtimeEventThresholdProfile"),
                                   frozenProfile, profileId);
            const auto childOnset = static_cast<float>(finiteNumber(
                getObjProp(childValues, "onset"), "app-owned onset"));
            const auto childDrums = static_cast<float>(finiteNumber(
                getObjProp(childValues, "drumsLikelihood"), "app-owned drums"));
            const auto auditOnset = static_cast<float>(finiteNumber(
                getObjProp(auditValues, "onset"), "audit onset"));
            const auto auditDrums = static_cast<float>(finiteNumber(
                getObjProp(auditValues, "drumsLikelihood"), "audit drums"));
            const auto onsetThreshold = finiteNumber(
                getObjProp(getObjProp(frozenProfile, "onset"), "activationThreshold"),
                "frozen onset threshold");
            const auto drumsThreshold = finiteNumber(
                getObjProp(getObjProp(frozenProfile, "drumsLikelihood"), "activationThreshold"),
                "frozen drums threshold");
            const bool expectedOnset = static_cast<double>(childOnset) >= onsetThreshold;
            const bool expectedDrums = static_cast<double>(childDrums) >= drumsThreshold;
            requireSmoke(getObjProp(childValues, "onsetEvent").isBool()
                             && getObjProp(childValues, "drumsEvent").isBool()
                             && static_cast<bool>(getObjProp(childValues, "onsetEvent"))
                                    == expectedOnset
                             && static_cast<bool>(getObjProp(childValues, "drumsEvent"))
                                    == expectedDrums
                             && getObjProp(childObservation, "onsetExpectedEvent").isBool()
                             && getObjProp(childObservation, "drumsExpectedEvent").isBool()
                             && static_cast<bool>(getObjProp(childObservation,
                                                              "onsetExpectedEvent"))
                                    == expectedOnset
                             && static_cast<bool>(getObjProp(childObservation,
                                                              "drumsExpectedEvent"))
                                    == expectedDrums,
                         "app-owned raw outputs do not prove exact event parity");
            requireSmoke(std::abs(static_cast<double>(childOnset) - auditOnset) <= 1.0e-6
                             && std::abs(static_cast<double>(childDrums) - auditDrums) <= 1.0e-6,
                         "app-owned event scores differ materially from audit runtime");
        }
        validateAppBoundaryContract(getObjProp(receipt, "eventBoundaryContract"));
        const auto revalidation = getObjProp(receipt, "inputRevalidation");
        requireSmoke(revalidation.isObject()
                         && getObjProp(revalidation, "status").toString()
                                == "all_inputs_unchanged"
                         && exactInteger(getObjProp(revalidation, "bindingCount"), 3),
                     "app-owned input revalidation is invalid");
        requireUnchanged(privateApp, app.bytes, "private app executable copy");
        requireSmoke(tempDirectory.deleteRecursively(),
                     "cannot remove app-owned smoke receipt directory");
        return { receipt, canonicalDigest(receipt) };
    }
    catch (...)
    {
        tempDirectory.deleteRecursively();
        throw;
    }
}

int runPulseNetReleaseSmoke(const Args& args, bool selfTest)
{
    requireSmoke(args.outJson != File{}, "--out is required for PulseNet release smoke");
    requireSmoke(args.modelPathWasAbsolute, "--model-path must be absolute");
    requireSmoke(args.appExecutableWasAbsolute, "--app-executable must be absolute");
    requireSmoke(args.outWasAbsolute, "--out must be absolute");
    requireSmoke(args.modelPath.getFileName() == "model_card.json",
                 "--model-path must identify model_card.json");
    requireSmoke(validSha256(args.expectedModelCardSha256)
                     && validSha256(args.expectedNativeArtifactSha256)
                     && validSha256(args.expectedThresholdProfileId)
                     && validSha256(args.expectedAuditExecutableSha256)
                     && validSha256(args.expectedAppExecutableSha256),
                 "all expected SHA-256/profile bindings are required and must be lowercase hex");
    requireSmoke(args.outMarkdown == File{} && args.datasetDir == File{}
                     && args.playbackSource == File{} && args.endpointId.isEmpty()
                     && args.captureBackend.isEmpty() && args.sessionId.isEmpty()
                     && ! args.probeStart && ! args.requireSignal && ! args.requirePipeline
                     && args.durationSec == 0.0,
                 "offline PulseNet release smoke rejects all live-audio and dataset arguments");

    constexpr int64 maxModelCardBytes = 4 * 1024 * 1024;
    constexpr int64 maxNativeBytes = 16 * 1024 * 1024;
    constexpr int64 maxExecutableBytes = 1024LL * 1024LL * 1024LL;
    constexpr int64 maxManifestBytes = 4 * 1024 * 1024;
    const auto auditAtStart = bindFile(
        File::getSpecialLocation(File::currentExecutableFile), maxExecutableBytes, "audit executable");
    const auto appAtStart = bindFile(args.appExecutable, maxExecutableBytes, "app executable");
    const String trustedAppPathText(STRUKTURE_TRUSTED_APP_EXECUTABLE_PATH);
    const File trustedAppPath(trustedAppPathText);
    const String trustedAppSha256(STRUKTURE_TRUSTED_APP_EXECUTABLE_SHA256);
    requireSmoke(File::isAbsolutePath(trustedAppPathText)
                     && validSha256(trustedAppSha256)
                     && appAtStart.file.getFullPathName()
                            == trustedAppPath.getFullPathName()
                     && appAtStart.sha256 == trustedAppSha256,
                 "app executable is not the audit's exact build-bound StruKture target");
    const auto cardAtStart = bindFile(args.modelPath, maxModelCardBytes, "model card");
    const auto modelDirectory = args.modelPath.getParentDirectory();
    requireSmoke(modelDirectory.isDirectory() && ! modelDirectory.isSymbolicLink(),
                 "model staging directory is invalid");
    requireExactModelInventory(modelDirectory);
    requireSmoke(auditAtStart.sha256 == args.expectedAuditExecutableSha256.toLowerCase(),
                 "audit executable SHA-256 differs from the expected binding");
    requireSmoke(appAtStart.sha256 == args.expectedAppExecutableSha256.toLowerCase(),
                 "app executable SHA-256 differs from the expected binding");
    requireSmoke(cardAtStart.sha256 == args.expectedModelCardSha256.toLowerCase(),
                 "model-card SHA-256 differs from the expected binding");

    const auto card = parseBoundJson(cardAtStart, "model card");
    requireSmoke(getObjProp(card, "schema").toString()
                     == "strukture.pulsenet_v2.model_card.v1",
                 "model card schema is not supported");
    requireSmoke(getObjProp(card, "nativeArtifactPath").toString()
                     == "realtime_values.native.json",
                 "model card nativeArtifactPath must be the fixed release filename");
    const auto nativePath = args.modelPath.getSiblingFile("realtime_values.native.json");
    const auto nativeAtStart = bindFile(nativePath, maxNativeBytes, "native artifact");
    requireSmoke(nativeAtStart.sha256 == args.expectedNativeArtifactSha256.toLowerCase()
                     && getObjProp(card, "nativeArtifactSha256").toString().toLowerCase()
                            == nativeAtStart.sha256,
                 "native artifact SHA-256 differs from the expected/card binding");
    const auto native = parseBoundJson(nativeAtStart, "native artifact");
    requireSmoke(getObjProp(native, "schema").toString() == "strukture.realtime.native_gru.v2",
                 "native artifact schema is not supported");
    requireSmoke(getObjProp(card, "modelId").toString().isNotEmpty()
                     && getObjProp(card, "modelId").toString() == getObjProp(native, "modelId").toString()
                     && getObjProp(card, "modelVersion").toString().isNotEmpty()
                     && getObjProp(card, "modelVersion").toString()
                            == getObjProp(native, "modelVersion").toString(),
                 "model card/native identity differs");
    const auto frozenProfile = getObjProp(native, "eventThresholdProfile");
    const auto profileId = validateCausalFrameV3Profile(frozenProfile);
    requireSmoke(profileId == args.expectedThresholdProfileId.toLowerCase()
                     && getObjProp(card, "thresholdProfileId").toString().toLowerCase() == profileId
                     && canonicalJson(getObjProp(card, "eventThresholdProfile"))
                            == canonicalJson(frozenProfile),
                 "model-card/native frozen threshold-profile binding differs");

    const auto manifestPath = File(STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH);
    const auto manifestAtStart = bindFile(manifestPath, maxManifestBytes, "realtime source manifest");
    const auto manifest = parseBoundJson(manifestAtStart, "realtime source manifest");
    const auto manifestEvaluation = evaluateSourceManifest(manifest);
    requireSmoke(manifestEvaluation.verified
                     && manifestEvaluation.recomputedDigest
                            == String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256).toLowerCase()
                     && getObjProp(manifest, "digest").toString().toLowerCase()
                            == String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256).toLowerCase(),
                 "runtime source manifest is not the exact compiled source manifest");
    requireSmoke(validCommit(STRUKTURE_SOURCE_COMMIT),
                 "release smoke requires an exact 40-hex source commit");
    requireSmoke(selfTest || STRUKTURE_SOURCE_DIRTY == 0,
                 "release smoke requires a source-clean build");
    requireSmoke(selfTest || String(STRUKTURE_BUILD_CONFIGURATION) == "Release",
                 "release smoke requires a Release app/audit build configuration");

    NativeRealtimeAudioAnalyzer analyzer;
    const auto loadResult = analyzer.loadPulseNetModel(args.modelPath);
    requireSmoke(loadResult.wasOk(), "production analyzer rejected model: " + loadResult.getErrorMessage());
    const auto loaded = analyzer.snapshot();
    requireSmoke(static_cast<bool>(getObjProp(loaded, "modelLoaded"))
                     && getObjProp(loaded, "modelId").toString() == getObjProp(card, "modelId").toString()
                     && getObjProp(loaded, "modelVersion").toString()
                            == getObjProp(card, "modelVersion").toString()
                     && getObjProp(loaded, "modelInputSha256").toString().toLowerCase()
                            == cardAtStart.sha256
                     && getObjProp(loaded, "modelArtifactSha256").toString().toLowerCase()
                            == nativeAtStart.sha256,
                 "production analyzer load snapshot differs from exact candidate bindings");
    validateRuntimeProfile(getObjProp(loaded, "eventThresholdProfile"), frozenProfile, profileId);
    String inputSha256;
    const auto observations = runDeterministicInferences(analyzer, frozenProfile,
                                                         profileId, inputSha256);
    const auto appOwned = runAppOwnedSmoke(appAtStart, cardAtStart,
                                           nativeAtStart, frozenProfile, profileId,
                                           observations, inputSha256, selfTest);

    requireUnchanged(cardAtStart, maxModelCardBytes, "model card");
    requireUnchanged(nativeAtStart, maxNativeBytes, "native artifact");
    requireUnchanged(appAtStart, maxExecutableBytes, "app executable");
    requireUnchanged(auditAtStart, maxExecutableBytes, "audit executable");
    requireUnchanged(manifestAtStart, maxManifestBytes, "realtime source manifest");
    requireExactModelInventory(modelDirectory);

    Array<var> inventoryRows;
    inventoryRows.add("model_card.json");
    inventoryRows.add("realtime_values.native.json");
    auto report = makeObj({
        { "schema", selfTest
              ? "strukture.pulsenet.app_runtime_staging_smoke.self_test.v1"
              : "strukture.pulsenet.app_runtime_staging_smoke.v1" },
        { "status", selfTest ? "self_test_passed" : "app_runtime_staging_smoke_passed" },
        { "generatedAt", Time::getCurrentTime().toISO8601(true) },
        { "platformId", platformId() },
        { "buildConfiguration", STRUKTURE_BUILD_CONFIGURATION },
        { "source", var(makeObj({
            { "commit", String(STRUKTURE_SOURCE_COMMIT).toLowerCase() },
            { "dirty", STRUKTURE_SOURCE_DIRTY != 0 },
            { "manifest", fileBinding(manifestAtStart) },
            { "manifestDigest", manifestEvaluation.recomputedDigest },
            { "manifestFileCount", manifestEvaluation.fileCount },
        }).get()) },
        { "executables", var(makeObj({
            { "audit", fileBinding(auditAtStart) },
            { "app", fileBinding(appAtStart) },
        }).get()) },
        { "model", var(makeObj({
            { "modelCard", fileBinding(cardAtStart) },
            { "nativeArtifact", fileBinding(nativeAtStart) },
            { "modelId", getObjProp(card, "modelId") },
            { "modelVersion", getObjProp(card, "modelVersion") },
            { "thresholdProfileId", profileId },
            { "eventThresholdProfile", frozenProfile },
            { "artifactInventory", var(inventoryRows) },
        }).get()) },
        { "loadObservation", loaded },
        { "inference", var(makeObj({
            { "implementation", "NativeRealtimeAudioAnalyzer::processTestFrame" },
            { "deterministicInputSha256", inputSha256 },
            { "sampleEncoding", "native_float32" },
            { "inferenceCount", observations.size() },
            { "observations", var(observations) },
        }).get()) },
        { "appOwnedRuntime", var(makeObj({
            { "receiptCanonicalSha256", appOwned.receiptCanonicalSha256 },
            { "receipt", appOwned.receipt },
        }).get()) },
        { "liveAudioAccessed", false },
        { "final40Accessed", false },
        { "humanApprovalRequired", false },
        { "inputRevalidation", var(makeObj({
            { "status", "all_inputs_unchanged" },
            { "bindingCount", 5 },
        }).get()) },
    });
    auto stableReport = JSON::parse(JSON::toString(var(report.get()), false));
    requireSmoke(stableReport.isObject(), "cannot stabilize release-smoke receipt JSON");
    const auto digest = canonicalDigest(stableReport);
    stableReport.getDynamicObject()->setProperty("reportDigest", var(makeObj({
        { "algorithm", "sha256-canonical-json-v1" },
        { "sha256", digest },
    }).get()));
    const auto reportText = JSON::toString(stableReport, true) + "\n";
    requireUnchanged(cardAtStart, maxModelCardBytes, "model card");
    requireUnchanged(nativeAtStart, maxNativeBytes, "native artifact");
    requireUnchanged(appAtStart, maxExecutableBytes, "app executable");
    requireUnchanged(auditAtStart, maxExecutableBytes, "audit executable");
    requireUnchanged(manifestAtStart, maxManifestBytes, "realtime source manifest");
    requireExactModelInventory(modelDirectory);
    atomicNoOverwrite(args.outJson, reportText);
    const auto written = bindFile(args.outJson, 16 * 1024 * 1024, "release-smoke receipt");
    const auto writtenJson = parseBoundJson(written, "release-smoke receipt");
    requireSmoke(getObjProp(getObjProp(writtenJson, "reportDigest"), "sha256").toString() == digest
                     && canonicalDigest(withoutProperty(writtenJson, "reportDigest")) == digest,
                 "written release-smoke receipt failed self-binding verification");
    std::cout << reportText << std::flush;
    return 0;
}

int runPulseNetReleaseSmokeSelfTest(const File& appExecutable)
{
    const File sourceArtifact(STRUKTURE_TEST_PULSENET_ARTIFACT);
    requireSmoke(sourceArtifact.existsAsFile(), "PulseNet self-test source artifact is missing");
    requireSmoke(File::isAbsolutePath(appExecutable.getFullPathName())
                     && appExecutable.existsAsFile(),
                 "PulseNet self-test requires the exact app executable");
    const auto tempDir = File::getSpecialLocation(File::tempDirectory)
        .getChildFile("strukture-pulsenet-release-smoke-" + Uuid().toString());
    requireSmoke(tempDir.createDirectory(), "cannot create PulseNet release-smoke self-test directory");
    try
    {
        const auto modelDir = tempDir.getChildFile("model");
        requireSmoke(modelDir.createDirectory(), "cannot create self-test model directory");
        const auto nativePath = modelDir.getChildFile("realtime_values.native.json");
        const auto cardPath = modelDir.getChildFile("model_card.json");
        auto native = JSON::parse(sourceArtifact);
        requireSmoke(native.isObject(), "cannot parse PulseNet self-test source artifact");
        native.getDynamicObject()->setProperty("trainingContracts", var(makeObj({
            { "targets", var(makeObj({
                { "schema", "strukture.pulsenet.causal_event_targets.v1" },
                { "segmentStrategy", "dense" },
                { "preEventPositiveAllowed", false },
                { "onset", var(makeObj({
                    { "shape", "causal_binary_impulse" },
                    { "positiveFrameCount", 1 },
                }).get()) },
                { "drumsLikelihood", var(makeObj({
                    { "shape", "causal_binary_impulse" },
                    { "positiveFrameCount", 1 },
                    { "releaseFrames", 0 },
                }).get()) },
            }).get()) },
            { "featureFrames", var(makeObj({
                { "schema", "strukture.audio.frame_contract.v1" },
                { "id", "exact_sample_clock_15hz_floor_v1" },
                { "frameRateHz", 15 },
                { "boundaryRule", "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)" },
                { "includeFinalPartial", true },
                { "finalPartialRule", "clip_end_to_total_samples" },
            }).get()) },
        }).get()));
        constexpr double precision = 1.0;
        constexpr double recall = 1.0;
        constexpr double f1 = 1.0;
        const auto counts = [&]() -> var {
            return var(makeObj({
                { "truePositive", 100 },
                { "falsePositive", 0 },
                { "falseNegative", 0 },
                { "precision", precision },
                { "recall", recall },
                { "f1", f1 },
            }).get());
        };
        const String foldAssignmentSha = String::repeatedString("a", 64);
        const auto robustValidation = [&]() -> var {
            Array<var> neighbors;
            neighbors.add(0.49);
            neighbors.add(0.51);
            return var(makeObj({
                { "foldAssignmentSha256", foldAssignmentSha },
                { "foldCount", 7 },
                { "groupCount", 77 },
                { "minimumFoldPrecision", 1.0 },
                { "minimumFoldRecall", 1.0 },
                { "minimumFoldF1", 1.0 },
                { "robustMargin", 0.2 },
                { "neighborThresholds", var(neighbors) },
                { "neighborPlateauPass", true },
                { "allFoldsPass", true },
            }).get());
        };
        auto profile = makeObj({
            { "eventExtraction", "causal-frame-v3" },
            { "extractor", "causal_current_frame_threshold_per_frame_v3" },
            { "candidateRule", "one_event_per_current_frame_at_or_above_activation_threshold" },
            { "scoreAvailability", "feature_frame_end" },
            { "maximumEventsPerFramePerHead", 1 },
            { "futureLookaheadFrames", 0 },
            { "refractoryFrames", 0 },
            { "releaseRatio", 1.0 },
            { "releaseThresholdUsed", false },
            { "rearmPolicy", "stateless_each_frame" },
            { "primaryToleranceMs", 100.0 },
            { "featureFrameContract", var(makeObj({
                { "schema", "strukture.audio.frame_contract.v1" },
                { "id", "exact_sample_clock_15hz_floor_v1" },
                { "frameRateHz", 15 },
                { "boundaryRule", "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)" },
                { "includeFinalPartial", true },
                { "finalPartialRule", "clip_end_to_total_samples" },
            }).get()) },
            { "selectionAlgorithm", "grouped_maximin_margin_with_neighbor_plateau_then_fold_f1_then_full_f1_then_precision_then_threshold_v1" },
            { "thresholdStep", 0.01 },
            { "selectionMinimumPrecision", 0.82 },
            { "selectionMinimumRecall", 0.62 },
            { "fixedThresholdMatchingAlgorithm", "render_local_maximum_cardinality_v1" },
            { "robustFoldAssignmentAlgorithm", "deterministic_greedy_kit_reference_balance_sha256_v1" },
            { "robustFoldAssignmentSha256", foldAssignmentSha },
            { "robustFoldCount", 7 },
            { "robustGroupCount", 77 },
            { "robustEveryFoldMinimumPrecision", 0.80 },
            { "robustEveryFoldMinimumRecall", 0.60 },
            { "robustNeighborPlateauRequired", true },
            { "onset", var(makeObj({
                { "activationThreshold", 0.50 },
                { "minimumPrecision", 0.80 },
                { "minimumRecall", 0.60 },
                { "validationCounts", counts() },
                { "robustValidation", robustValidation() },
            }).get()) },
            { "drumsLikelihood", var(makeObj({
                { "activationThreshold", 0.50 },
                { "minimumPrecision", 0.80 },
                { "minimumRecall", 0.60 },
                { "validationCounts", counts() },
                { "robustValidation", robustValidation() },
            }).get()) },
        });
        const auto profileId = canonicalDigest(var(profile.get()));
        profile->setProperty("thresholdProfileId", profileId);
        requireSmoke(validateCausalFrameV3Profile(var(profile.get())) == profileId,
                     "valid self-test causal-frame-v3 profile was rejected");
        const auto requireProfileTamperRejected = [&] (var tampered,
                                                       const String& description) {
            requireSmoke(tampered.isObject(), "cannot construct " + description + " tamper");
            tampered.getDynamicObject()->removeProperty("thresholdProfileId");
            tampered.getDynamicObject()->setProperty(
                "thresholdProfileId", canonicalDigest(tampered));
            bool rejected = false;
            try
            {
                validateCausalFrameV3Profile(tampered);
            }
            catch (const std::exception&)
            {
                rejected = true;
            }
            requireSmoke(rejected, description + " tamper was accepted after digest recomputation");
        };
        const auto cloneProfile = [&]() {
            const auto clone = JSON::parse(JSON::toString(var(profile.get()), false));
            requireSmoke(clone.isObject(), "cannot clone self-test causal-frame-v3 profile");
            return clone;
        };
        {
            auto tampered = cloneProfile();
            tampered.getDynamicObject()->removeProperty("thresholdStep");
            requireProfileTamperRejected(tampered, "missing thresholdStep");
        }
        {
            auto tampered = cloneProfile();
            getObjProp(getObjProp(tampered, "onset"), "validationCounts")
                .getDynamicObject()->setProperty("precision", 0.99);
            requireProfileTamperRejected(tampered, "count-derived precision");
        }
        {
            auto tampered = cloneProfile();
            getObjProp(getObjProp(tampered, "onset"), "robustValidation")
                .getDynamicObject()->setProperty("robustMargin", 0.19);
            requireProfileTamperRejected(tampered, "count-derived robust margin");
        }
        {
            auto tampered = cloneProfile();
            Array<var> wrongNeighbors;
            wrongNeighbors.add(0.48);
            wrongNeighbors.add(0.52);
            getObjProp(getObjProp(tampered, "onset"), "robustValidation")
                .getDynamicObject()->setProperty("neighborThresholds", var(wrongNeighbors));
            requireProfileTamperRejected(tampered, "robust neighbor replay");
        }
        {
            auto tampered = cloneProfile();
            getObjProp(tampered, "onset").getDynamicObject()->setProperty(
                "unexpected", true);
            requireProfileTamperRejected(tampered, "exact head shape");
        }
        native.getDynamicObject()->setProperty("eventThresholdProfile", var(profile.get()));
        requireSmoke(nativePath.replaceWithText(JSON::toString(native, true)),
                     "cannot write self-test native artifact");
        const auto nativeSha = sha256ForFile(nativePath);
        const auto card = var(makeObj({
            { "schema", "strukture.pulsenet_v2.model_card.v1" },
            { "modelId", getObjProp(native, "modelId") },
            { "modelVersion", getObjProp(native, "modelVersion") },
            { "nativeArtifactPath", "realtime_values.native.json" },
            { "nativeArtifactSha256", nativeSha },
            { "thresholdProfileId", profileId },
            { "eventThresholdProfile", var(profile.get()) },
        }).get());
        requireSmoke(cardPath.replaceWithText(JSON::toString(card, true)),
                     "cannot write self-test model card");
        const auto executable = File::getSpecialLocation(File::currentExecutableFile);
        Args args;
        args.pulseNetReleaseSmoke = true;
        args.modelPath = cardPath;
        args.appExecutable = appExecutable;
        args.outJson = tempDir.getChildFile("self-test-receipt.json");
        args.modelPathWasAbsolute = true;
        args.appExecutableWasAbsolute = true;
        args.outWasAbsolute = true;
        args.expectedModelCardSha256 = sha256ForFile(cardPath);
        args.expectedNativeArtifactSha256 = nativeSha;
        args.expectedThresholdProfileId = profileId;
        args.expectedAuditExecutableSha256 = sha256ForFile(executable);
        args.expectedAppExecutableSha256 = sha256ForFile(appExecutable);
        runPulseNetReleaseSmoke(args, true);
        bool rejectedOverwrite = false;
        try { runPulseNetReleaseSmoke(args, true); }
        catch (const std::exception&) { rejectedOverwrite = true; }
        requireSmoke(rejectedOverwrite, "release-smoke output was not no-overwrite");
        requireSmoke(tempDir.deleteRecursively(), "cannot clean PulseNet release-smoke self-test directory");
        return 0;
    }
    catch (...)
    {
        tempDir.deleteRecursively();
        throw;
    }
}

PlaybackSourceEvaluation evaluatePlaybackSource(const File& file)
{
    PlaybackSourceEvaluation result;
    if (! file.existsAsFile() || ! file.hasFileExtension("wav;wave"))
        return result;
    result.sha256 = sha256ForFile(file);
    result.bytes = file.getSize();
    WavAudioFormat wav;
    std::unique_ptr<AudioFormatReader> reader(
        wav.createReaderFor(file.createInputStream().release(), true));
    if (reader == nullptr)
        return result;
    result.sampleRate = reader->sampleRate;
    result.channels = static_cast<int>(reader->numChannels);
    result.bitsPerSample = static_cast<int>(reader->bitsPerSample);
    result.frames = reader->lengthInSamples;
    result.durationSec = result.sampleRate > 0.0
        ? static_cast<double>(result.frames) / result.sampleRate
        : 0.0;
    result.verified = result.sha256.isNotEmpty()
        && result.bytes > 44
        && result.sampleRate > 1000.0
        && result.channels > 0
        && result.bitsPerSample >= 16
        && result.durationSec >= kMinimumLiveEvidenceDurationSec;
    return result;
}

FeatureSnapshot featureSnapshotFromVar(const var& snapshot)
{
    FeatureSnapshot out;
    if (auto* features = getObjProp(snapshot, "features").getArray())
    {
        for (int index = 0; index < std::min(6, features->size()); ++index)
            out.values[static_cast<size_t>(index)] = static_cast<double>(features->getReference(index));
    }
    out.values[6] = static_cast<double>(getObjProp(snapshot, "spectralFlux"));
    return out;
}

DatasetEvaluation evaluateDatasetCapture(const var& stoppedSnapshot,
                                         const PipelineState& pipeline,
                                         const String& backend,
                                         const String& endpointId)
{
    DatasetEvaluation result;
    result.wavFile = File(getObjProp(stoppedSnapshot, "datasetWavPath").toString());
    result.featureFile = File(getObjProp(stoppedSnapshot, "datasetFeaturePath").toString());
    result.manifestFile = File(getObjProp(stoppedSnapshot, "datasetManifestPath").toString());
    result.status = getObjProp(stoppedSnapshot, "datasetStatus").toString();
    result.droppedFrames = static_cast<int64>(getObjProp(stoppedSnapshot, "datasetDroppedFrames"));
    result.wavSha256 = sha256ForFile(result.wavFile);
    result.featureSha256 = sha256ForFile(result.featureFile);
    result.manifestSha256 = sha256ForFile(result.manifestFile);
    if (result.manifestFile.existsAsFile())
        result.manifest = JSON::parse(result.manifestFile);

    const auto manifestWavSamples = getObjProp(result.manifest, "wavSamples");
    const auto manifestRecordCount = getObjProp(result.manifest, "recordCount");
    const auto manifestDroppedFrames = getObjProp(result.manifest, "droppedFrames");
    const auto manifestSampleRate = getObjProp(result.manifest, "sampleRate");
    const bool manifestIntegers =
        (manifestWavSamples.isInt() || manifestWavSamples.isInt64())
        && (manifestRecordCount.isInt() || manifestRecordCount.isInt64())
        && (manifestDroppedFrames.isInt() || manifestDroppedFrames.isInt64())
        && (manifestSampleRate.isInt() || manifestSampleRate.isInt64());
    result.wavSamples = manifestIntegers
        ? static_cast<int64>(manifestWavSamples)
        : int64 { -1 };
    result.recordCount = manifestIntegers
        ? static_cast<int64>(manifestRecordCount)
        : int64 { -1 };
    const auto manifestDropped = manifestIntegers
        ? static_cast<int64>(manifestDroppedFrames)
        : int64 { -1 };
    result.droppedFrames = std::max(result.droppedFrames, manifestDropped);

    struct StoredFeatureRow
    {
        int64 windowIndex = -1;
        int64 analysisFrameIndex = -1;
        int64 startSample = -1;
        int64 numSamples = 0;
        int64 sampleRate = 0;
        bool discontinuityBeforeFrame = true;
        FeatureSnapshot features;
    };
    std::vector<StoredFeatureRow> rows;
    bool rowsValid = result.featureFile.existsAsFile();
    StringArray featureLines;
    if (rowsValid)
        result.featureFile.readLines(featureLines);
    for (const auto& rawLine : featureLines)
    {
        const auto line = rawLine.trim();
        if (line.isEmpty())
            continue;
        const auto row = JSON::parse(line);
        auto* features = getObjProp(row, "features").getArray();
        if (! row.isObject() || features == nullptr || features->size() != 7
            || getObjProp(row, "schema").toString() != "strukture.realtime.native_gru.v2")
        {
            rowsValid = false;
            continue;
        }
        StoredFeatureRow stored;
        const auto windowIndex = getObjProp(row, "windowIndex");
        const auto analysisFrameIndex = getObjProp(row, "analysisFrameIndex");
        const auto startSample = getObjProp(row, "startSample");
        const auto numSamples = getObjProp(row, "numSamples");
        const auto sampleRate = getObjProp(row, "sampleRate");
        const auto discontinuity = getObjProp(row, "discontinuityBeforeFrame");
        const bool integerCoordinates = (windowIndex.isInt() || windowIndex.isInt64())
            && (analysisFrameIndex.isInt() || analysisFrameIndex.isInt64())
            && (startSample.isInt() || startSample.isInt64())
            && (numSamples.isInt() || numSamples.isInt64())
            && (sampleRate.isInt() || sampleRate.isInt64());
        rowsValid = rowsValid && integerCoordinates
            && discontinuity.isBool();
        if (integerCoordinates)
        {
            stored.windowIndex = static_cast<int64>(windowIndex);
            stored.analysisFrameIndex = static_cast<int64>(analysisFrameIndex);
            stored.startSample = static_cast<int64>(startSample);
            stored.numSamples = static_cast<int64>(numSamples);
            stored.sampleRate = static_cast<int64>(sampleRate);
        }
        if (discontinuity.isBool())
            stored.discontinuityBeforeFrame = static_cast<bool>(discontinuity);
        rowsValid = rowsValid
            && exactSampleClockContract(getObjProp(row, "frameContract"), stored.sampleRate)
            && ! stored.discontinuityBeforeFrame;
        for (int index = 0; index < 7; ++index)
        {
            const auto value = features->getReference(index);
            const bool numeric = value.isInt() || value.isInt64() || value.isDouble();
            const auto actual = numeric ? static_cast<double>(value) : 0.0;
            if (! numeric || ! std::isfinite(actual))
                rowsValid = false;
            stored.features.values[static_cast<size_t>(index)] = actual;
        }
        rows.push_back(stored);
    }

    WavAudioFormat wav;
    std::unique_ptr<AudioFormatReader> reader;
    if (result.wavFile.existsAsFile())
        reader.reset(wav.createReaderFor(result.wavFile.createInputStream().release(), true));
    result.wavDecoded = reader != nullptr;
    if (reader != nullptr)
        result.decodedWavSamples = reader->lengthInSamples;

    double maximumDelta = 0.0;
    int64 expectedStartSample = 0;
    int64 paired = 0;
    int64 recomputed = 0;
    std::set<int64> seenWindowIndices;
    std::vector<std::vector<float>> decodedBlocks;
    const auto decodedSampleRate = reader != nullptr
        ? static_cast<int64>(std::llround(reader->sampleRate))
        : int64 { 0 };
    const bool decodedRateIsIntegral = reader != nullptr
        && decodedSampleRate >= 15
        && std::abs(reader->sampleRate - static_cast<double>(decodedSampleRate)) <= 1.0e-9;
    rowsValid = rowsValid && decodedRateIsIntegral;
    for (size_t index = 0; index < rows.size(); ++index)
    {
        const auto& row = rows[index];
        const auto frameIndex = static_cast<int64>(index);
        const auto floorStart = decodedRateIsIntegral
            ? (frameIndex * decodedSampleRate) / 15
            : int64 { -1 };
        const auto floorEnd = decodedRateIsIntegral && reader != nullptr
            ? std::min<int64>(((frameIndex + 1) * decodedSampleRate) / 15,
                              reader->lengthInSamples)
            : int64 { -1 };
        const bool rowIdentityValid = row.windowIndex == static_cast<int64>(index)
            && row.analysisFrameIndex == static_cast<int64>(index)
            && seenWindowIndices.insert(row.windowIndex).second
            && row.startSample == floorStart
            && row.startSample == expectedStartSample
            && row.numSamples == floorEnd - floorStart
            && row.numSamples > 0
            && row.numSamples <= std::numeric_limits<int>::max()
            && reader != nullptr
            && row.sampleRate == decodedSampleRate
            && row.startSample + row.numSamples <= reader->lengthInSamples;
        if (! rowIdentityValid)
        {
            rowsValid = false;
            continue;
        }

        const auto live = pipeline.featuresByRecordCount.find(row.windowIndex + 1);
        if (live == pipeline.featuresByRecordCount.end())
        {
            rowsValid = false;
        }
        else
        {
            for (int feature = 0; feature < 7; ++feature)
                maximumDelta = std::max(
                    maximumDelta,
                    std::abs(row.features.values[static_cast<size_t>(feature)]
                             - live->second.values[static_cast<size_t>(feature)]));
            ++paired;
        }

        const auto blockSamples = static_cast<int>(row.numSamples);
        AudioBuffer<float> audio(1, blockSamples);
        if (! reader->read(&audio,
                           0,
                           blockSamples,
                           row.startSample,
                           true,
                           false))
        {
            rowsValid = false;
            continue;
        }
        std::vector<float> mono(static_cast<size_t>(row.numSamples));
        std::copy_n(audio.getReadPointer(0), blockSamples, mono.begin());
        decodedBlocks.push_back(std::move(mono));
        expectedStartSample += row.numSamples;
    }

    // Recompute the whole capture through the same exact sample-clock
    // accumulator as production, not as independently pre-framed windows.
    // This replays sequential feature/GRU state and revalidates every floor
    // boundary inside the implementation under audit.
    if (rowsValid && decodedBlocks.size() == rows.size() && reader != nullptr)
    {
        NativeRealtimeAudioAnalyzer recomputeAnalyzer;
        const auto exact = recomputeAnalyzer.processTestExactSampleClockBlocks(
            decodedBlocks, reader->sampleRate, true);
        auto* exactRows = getObjProp(exact, "frames").getArray();
        rowsValid = exactRows != nullptr && exactRows->size() == static_cast<int>(rows.size());
        if (exactRows != nullptr && exactRows->size() == static_cast<int>(rows.size()))
        {
            for (int index = 0; index < exactRows->size(); ++index)
            {
                const auto& recomputedRow = exactRows->getReference(index);
                auto* features = getObjProp(recomputedRow, "features").getArray();
                const auto& stored = rows[static_cast<size_t>(index)];
                const bool identityMatches = exactInteger(
                        getObjProp(recomputedRow, "analysisFrameIndex"), index)
                    && exactInteger(getObjProp(recomputedRow, "startSample"),
                                    stored.startSample)
                    && exactInteger(getObjProp(recomputedRow, "numSamples"),
                                    stored.numSamples)
                    && exactInteger(getObjProp(recomputedRow, "sampleRate"),
                                    decodedSampleRate)
                    && exactSampleClockContract(
                        getObjProp(recomputedRow, "frameContract"), decodedSampleRate)
                    && getObjProp(recomputedRow, "discontinuityBeforeFrame").isBool()
                    && ! static_cast<bool>(
                        getObjProp(recomputedRow, "discontinuityBeforeFrame"));
                if (! identityMatches || features == nullptr || features->size() != 7)
                {
                    rowsValid = false;
                    continue;
                }
                for (int feature = 0; feature < 7; ++feature)
                {
                    const auto value = features->getReference(feature);
                    if (! (value.isInt() || value.isInt64() || value.isDouble()))
                    {
                        rowsValid = false;
                        continue;
                    }
                    maximumDelta = std::max(
                        maximumDelta,
                        std::abs(stored.features.values[static_cast<size_t>(feature)]
                                 - static_cast<double>(value)));
                }
                ++recomputed;
            }
        }
    }
    result.pairedRecords = paired;
    result.recomputedRecords = recomputed;
    result.coveredSamples = expectedStartSample;
    result.windowsContiguous = rowsValid
        && seenWindowIndices.size() == rows.size()
        && expectedStartSample == result.wavSamples
        && result.decodedWavSamples == result.wavSamples;
    result.maximumParityDelta = recomputed > 0
        ? maximumDelta
        : std::numeric_limits<double>::infinity();

    const auto manifestRate = manifestIntegers
        ? static_cast<int64>(manifestSampleRate)
        : int64 { -1 };
    const auto manifestFrameContract = getObjProp(result.manifest, "frameContract");
    const auto featureBinding = getObjProp(result.manifest, "featureJsonlBinding");
    const auto bindingSha = getObjProp(featureBinding, "sha256").toString().toLowerCase();
    const bool manifestFrameContractValid = manifestIntegers
        && manifestRate == decodedSampleRate
        && exactSampleClockContract(manifestFrameContract, manifestRate);
    const bool featureBindingValid = hasExactProperties(featureBinding, {
            "schema", "path", "bytes", "sha256", "recordSchema",
            "recordCount", "frameContract" })
        && getObjProp(featureBinding, "schema").toString()
            == "strukture.file_binding.sha256.v1"
        && getObjProp(featureBinding, "path").toString()
            == result.featureFile.getFullPathName()
        && exactInteger(getObjProp(featureBinding, "bytes"), result.featureFile.getSize())
        && validSha256(bindingSha)
        && bindingSha == result.featureSha256
        && getObjProp(featureBinding, "recordSchema").toString()
            == "strukture.realtime.native_gru.v2"
        && exactInteger(getObjProp(featureBinding, "recordCount"), result.recordCount)
        && exactSampleClockContract(
            getObjProp(featureBinding, "frameContract"), manifestRate);

    result.captureVerified = result.status == "captured"
        && getObjProp(result.manifest, "schema").toString()
            == "strukture.realtime.dataset_capture_manifest.v1"
        && manifestIntegers
        && manifestFrameContractValid
        && featureBindingValid
        && getObjProp(result.manifest, "sourceWav").toString()
            == result.wavFile.getFullPathName()
        && getObjProp(result.manifest, "featureJsonl").toString()
            == result.featureFile.getFullPathName()
        && getObjProp(result.manifest, "featureSchema").toString()
            == "strukture.realtime.native_gru.v2"
        && getObjProp(result.manifest, "captureBackend").toString() == backend
        && getObjProp(result.manifest, "endpointId").toString() == endpointId
        && static_cast<bool>(getObjProp(result.manifest, "audioComplete"))
        && result.droppedFrames == 0
        && result.wavSamples > 0
        && result.wavDecoded
        && result.decodedWavSamples == result.wavSamples
        && result.recordCount >= kMinimumPipelineSnapshots
        && static_cast<int64>(rows.size()) == result.recordCount
        && result.wavSha256.isNotEmpty()
        && result.featureSha256.isNotEmpty()
        && result.manifestSha256.isNotEmpty();
    result.parityVerified = result.captureVerified
        && rowsValid
        && paired == result.recordCount
        && recomputed == result.recordCount
        && result.windowsContiguous
        && result.maximumParityDelta <= kPipelineParityTolerance;
    return result;
}

Args parseArgs(int argc, char** argv)
{
    Args args;
    for (int i = 1; i < argc; ++i)
    {
        const String key(argv[i]);
        const auto next = [&]() -> String {
            if (i + 1 >= argc)
                return {};
            return String(argv[++i]);
        };

        if (key == "--out")
        {
            const auto value = next();
            args.outWasAbsolute = File::isAbsolutePath(value);
            args.outJson = File(value);
        }
        else if (key == "--md-out")
            args.outMarkdown = File(next());
        else if (key == "--dataset-dir")
            args.datasetDir = File(next());
        else if (key == "--model-path")
        {
            const auto value = next();
            args.modelPathWasAbsolute = File::isAbsolutePath(value);
            args.modelPath = File(value);
        }
        else if (key == "--pulsenet-release-smoke")
            args.pulseNetReleaseSmoke = true;
        else if (key == "--self-test-pulsenet-release-smoke-contract")
            args.pulseNetReleaseSmokeSelfTest = true;
        else if (key == "--expected-model-card-sha256")
            args.expectedModelCardSha256 = next();
        else if (key == "--expected-native-artifact-sha256")
            args.expectedNativeArtifactSha256 = next();
        else if (key == "--expected-threshold-profile-id")
            args.expectedThresholdProfileId = next();
        else if (key == "--expected-audit-executable-sha256")
            args.expectedAuditExecutableSha256 = next();
        else if (key == "--app-executable")
        {
            const auto value = next();
            args.appExecutableWasAbsolute = File::isAbsolutePath(value);
            args.appExecutable = File(value);
        }
        else if (key == "--expected-app-executable-sha256")
            args.expectedAppExecutableSha256 = next();
        else if (key == "--playback-source-path")
            args.playbackSource = File(next());
        else if (key == "--session-id")
            args.sessionId = next();
        else if (key == "--endpoint-id")
            args.endpointId = next();
        else if (key == "--capture-backend")
            args.captureBackend = next();
        else if (key == "--duration-sec")
            args.durationSec = jlimit(0.0, 3600.0, next().getDoubleValue());
        else if (key == "--probe-start")
            args.probeStart = true;
        else if (key == "--require-signal")
            args.requireSignal = true;
        else if (key == "--require-pipeline")
            args.requirePipeline = true;
        else
            args.unknownArgs.add(key);
    }
    if (args.durationSec > 0.0 || args.requireSignal || args.requirePipeline)
        args.probeStart = true;
    return args;
}

String readinessStatus(const var& loopbackStatus)
{
    const auto status = getObjProp(loopbackStatus, "status").toString();
    return status.isNotEmpty() ? status : "unknown";
}

String renderMarkdown(const var& report)
{
    const auto devices = getObjProp(report, "devices");
    const auto loopback = getObjProp(report, "loopbackStatus");
    const auto capture = getObjProp(report, "capture");
    const auto pipeline = getObjProp(report, "pipeline");
    const auto playbackSource = getObjProp(pipeline, "playbackSource");
    const auto playbackCorrelation = getObjProp(pipeline, "playbackCaptureCorrelation");
    const auto lanes = getObjProp(pipeline, "lanes");
    const auto osc = getObjProp(pipeline, "osc");
    const auto dataset = getObjProp(pipeline, "dataset");
    const auto binary = getObjProp(report, "binary");
    String md;
    md << "# Native System Audio Capture Audit\n\n";
    md << "Generated: `" << getObjProp(report, "generatedAt").toString() << "`\n\n";
    md << "## Summary\n\n";
    md << "- os: `" << getObjProp(report, "osName").toString() << "`\n";
    md << "- machine: `" << getObjProp(report, "machineName").toString() << "`\n";
    md << "- discovery: `" << readinessStatus(loopback) << "`\n";
    md << "- proofLevel: `" << getObjProp(report, "proofLevel").toString() << "`\n";
    md << "- nativePcmVerified: `" << (static_cast<bool>(getObjProp(report, "nativePcmVerified")) ? "true" : "false") << "`\n";
    md << "- nativePipelineVerified: `" << (static_cast<bool>(getObjProp(report, "nativePipelineVerified")) ? "true" : "false") << "`\n";
    md << "- backend: `" << getObjProp(capture, "backend").toString() << "`\n";
    md << "- endpoint: `" << getObjProp(capture, "endpointName").toString() << "` (`" << getObjProp(capture, "endpointId").toString() << "`)\n";
    md << "- permission: `" << getObjProp(capture, "permission").toString() << "`\n";
    md << "- format: `" << String(static_cast<double>(getObjProp(capture, "sampleRate")), 1)
       << " Hz / " << static_cast<int>(getObjProp(capture, "channels")) << " ch`\n";
    md << "- latencyMs: `" << String(static_cast<double>(getObjProp(capture, "latencyMs")), 3) << "`\n";
    md << "- framesProcessed: `" << static_cast<int64>(getObjProp(capture, "framesProcessed")) << "`\n";
    md << "- silentFrames: `" << static_cast<int64>(getObjProp(capture, "silentFrames")) << "`\n";
    md << "- discontinuities: `" << static_cast<int64>(getObjProp(capture, "discontinuities")) << "`\n";
    md << "- capturedDurationSec: `" << String(static_cast<double>(getObjProp(capture, "capturedDurationSec")), 3) << "`\n";
    md << "- peakDb: `" << String(static_cast<double>(getObjProp(capture, "peakDb")), 2) << "`\n";
    md << "- error: " << getObjProp(capture, "error").toString() << "\n\n";

    md << "## Live Pipeline Proof\n\n";
    md << "- playbackSourceVerified: `" << (static_cast<bool>(getObjProp(playbackSource, "verified")) ? "true" : "false") << "`\n";
    md << "- playbackSourceStable: `" << (static_cast<bool>(getObjProp(playbackSource, "stable")) ? "true" : "false") << "`\n";
    md << "- playbackSourceSha256BeforeStart: `" << getObjProp(playbackSource, "sha256BeforeStart").toString() << "`\n";
    md << "- playbackSourceSha256AfterStop: `" << getObjProp(playbackSource, "sha256AfterStop").toString() << "`\n";
    md << "- playbackSourceDurationSec: `" << String(static_cast<double>(getObjProp(playbackSource, "durationSec")), 3) << "`\n";
    md << "- playbackCaptureCorrelationVerified: `" << (static_cast<bool>(getObjProp(playbackCorrelation, "verified")) ? "true" : "false") << "`\n";
    md << "- playbackCaptureBestCorrelation: `" << String(static_cast<double>(getObjProp(playbackCorrelation, "bestCorrelation")), 6) << "`\n";
    md << "- playbackCaptureUniqueMargin: `" << String(static_cast<double>(getObjProp(playbackCorrelation, "uniqueMargin")), 6) << "`\n";
    md << "- playbackCaptureCoverageSec: `" << String(static_cast<double>(getObjProp(playbackCorrelation, "coverageSec")), 3) << "`\n";
    md << "- modelLoaded: `" << (static_cast<bool>(getObjProp(pipeline, "modelLoaded")) ? "true" : "false") << "`\n";
    md << "- laneUpdatesVerified: `" << (static_cast<bool>(getObjProp(lanes, "verified")) ? "true" : "false") << "`\n";
    md << "- changedLaneCount: `" << static_cast<int>(getObjProp(lanes, "changedLaneCount")) << "`\n";
    md << "- oscOutputVerified: `" << (static_cast<bool>(getObjProp(osc, "verified")) ? "true" : "false") << "`\n";
    md << "- oscMessagesReceived: `" << static_cast<int>(getObjProp(osc, "receiveCount")) << "`\n";
    md << "- datasetCaptureVerified: `" << (static_cast<bool>(getObjProp(dataset, "captureVerified")) ? "true" : "false") << "`\n";
    md << "- datasetParityVerified: `" << (static_cast<bool>(getObjProp(dataset, "parityVerified")) ? "true" : "false") << "`\n";
    md << "- datasetRecordCount: `" << static_cast<int64>(getObjProp(dataset, "recordCount")) << "`\n";
    md << "- datasetRecomputedRecords: `" << static_cast<int64>(getObjProp(dataset, "recomputedRecords")) << "`\n";
    md << "- datasetCoveredSamples: `" << static_cast<int64>(getObjProp(dataset, "coveredSamples")) << "`\n";
    md << "- datasetMaximumParityDelta: `" << String(static_cast<double>(getObjProp(dataset, "maximumParityDelta")), 9) << "`\n\n";

    md << "## Native and Legacy Sources\n\n";
    md << "| Backend | Name | Endpoint ID | Native | Default |\n";
    md << "|---|---|---|---|---|\n";
    if (auto* inputs = getObjProp(devices, "inputs").getArray())
    {
        for (const auto& input : *inputs)
        {
            md << "| " << getObjProp(input, "captureBackend").toString()
               << " | " << getObjProp(input, "name").toString()
               << " | " << getObjProp(input, "endpointId").toString()
               << " | " << (static_cast<bool>(getObjProp(input, "nativeSystemAudio")) ? "yes" : "no")
               << " | " << (static_cast<bool>(getObjProp(input, "isDefault")) ? "yes" : "no")
               << " |\n";
        }
    }

    md << "\n## Byte Binding\n\n";
    md << "- executable: `" << getObjProp(binary, "path").toString() << "`\n";
    md << "- executableSha256: `" << getObjProp(binary, "sha256").toString() << "`\n";
    md << "- executableStable: `" << (static_cast<bool>(getObjProp(binary, "stable")) ? "true" : "false") << "`\n";
    md << "- sourceCommit: `" << getObjProp(report, "sourceCommit").toString() << "`\n";
    md << "- sourceManifestSha256: `" << getObjProp(report, "sourceManifestSha256").toString() << "`\n\n";
    md << "Silence is reported as silence only; it is not treated as proof of DRM or protected content.\n";
    return md;
}
} // namespace

int main(int argc, char** argv)
{
    ScopedJuceInitialiser_GUI juceInitialiser;
    const auto args = parseArgs(argc, argv);
    try
    {
        if (args.pulseNetReleaseSmokeSelfTest)
            return runPulseNetReleaseSmokeSelfTest(args.appExecutable);
        if (args.pulseNetReleaseSmoke)
        {
            requireSmoke(args.unknownArgs.isEmpty(),
                         "offline PulseNet release smoke rejects unknown arguments: "
                             + args.unknownArgs.joinIntoString(", "));
            return runPulseNetReleaseSmoke(args, false);
        }
    }
    catch (const std::exception& error)
    {
        std::cerr << "PulseNet release smoke failed: " << error.what() << std::endl;
        return 2;
    }
    const auto executable = File::getSpecialLocation(File::currentExecutableFile);
    const auto binaryBytesAtStart = executable.existsAsFile() ? executable.getSize() : 0;
    const auto binarySha256AtStart = sha256ForFile(executable);
    const auto playbackSourceBeforeStart = evaluatePlaybackSource(args.playbackSource);

    const bool pipelineRequested = args.requirePipeline
        || args.datasetDir != File{}
        || args.modelPath != File{}
        || args.playbackSource != File{};
    PipelineState pipeline;
    strukture::OscRouter oscRouter;
    oscRouter.setInboundCallback([&](const strukture::OscRouter::InboundMessage& message) {
        if (std::find(kOscAddresses.begin(), kOscAddresses.end(), message.address)
                == kOscAddresses.end()
            || message.args.size() != 1)
            return;
        auto pending = pipeline.oscPendingValues.find(message.address);
        if (pending == pipeline.oscPendingValues.end() || pending->second.empty())
            return;
        const auto expected = pending->second.front();
        pending->second.pop_front();
        const auto actual = static_cast<double>(message.args.getReference(0));
        if (! std::isfinite(actual))
            return;
        pipeline.oscMaximumError = std::max(pipeline.oscMaximumError,
                                            std::abs(actual - expected));
        ++pipeline.oscReceiveCount;
        ++pipeline.oscReceivedByAddress[message.address];
    });
    if (pipelineRequested)
    {
        const auto firstPort = 42000 + static_cast<int>(Time::getMillisecondCounter() % 18000u);
        for (int attempt = 0; attempt < 64 && pipeline.oscPort == 0; ++attempt)
        {
            const auto candidate = 42000 + ((firstPort - 42000 + attempt) % 18000);
            if (oscRouter.openReceiver(candidate, "strukture-native-audio-audit"))
                pipeline.oscPort = candidate;
        }
    }

    NativeRealtimeAudioAnalyzer analyzer;
    double maximumPeakDb = -100.0;
    double maximumLevelDb = -100.0;
    int64 signalWindows = 0;
    analyzer.setSnapshotEmitter([&](const var& current) {
        ++pipeline.snapshotCount;
        const auto currentPeak = static_cast<double>(getObjProp(current, "peakDb"));
        const auto currentLevel = static_cast<double>(getObjProp(current, "levelDb"));
        maximumPeakDb = std::max(maximumPeakDb, currentPeak);
        maximumLevelDb = std::max(maximumLevelDb, currentLevel);
        if (currentPeak > -60.0)
            ++signalWindows;

        const auto datasetRecordCount = static_cast<int64>(
            getObjProp(current, "datasetFeatureRecords"));
        if (datasetRecordCount > 0 && datasetRecordCount != pipeline.lastDatasetRecordCount)
        {
            pipeline.featuresByRecordCount[datasetRecordCount] = featureSnapshotFromVar(current);
            pipeline.lastDatasetRecordCount = datasetRecordCount;
        }

        if (! static_cast<bool>(getObjProp(current, "modelLoaded")))
            return;
        ++pipeline.modelSnapshotCount;
        const auto values = getObjProp(current, "values");
        for (const auto& lane : kRealtimeLaneKeys)
        {
            const auto value = static_cast<double>(getObjProp(values, Identifier(lane)));
            if (! std::isfinite(value))
                continue;
            auto minimum = pipeline.laneMinimum.find(lane);
            if (minimum == pipeline.laneMinimum.end())
            {
                pipeline.laneMinimum[lane] = value;
                pipeline.laneMaximum[lane] = value;
            }
            else
            {
                minimum->second = std::min(minimum->second, value);
                pipeline.laneMaximum[lane] = std::max(pipeline.laneMaximum[lane], value);
            }
        }

        if (pipeline.oscPort <= 0 || pipeline.modelSnapshotCount % 4 != 0)
            return;
        for (size_t index = 0; index < kOscAddresses.size(); ++index)
        {
            const auto value = static_cast<double>(
                getObjProp(values, Identifier(kOscValueKeys[index])));
            if (! std::isfinite(value))
                continue;
            ++pipeline.oscSendAttempts;
            pipeline.oscPendingValues[kOscAddresses[index]].push_back(value);
            Array<var> messageArgs;
            messageArgs.add(value);
            if (oscRouter.send("127.0.0.1",
                               pipeline.oscPort,
                               kOscAddresses[index],
                               messageArgs))
            {
                ++pipeline.oscSendSuccesses;
            }
            else
            {
                pipeline.oscPendingValues[kOscAddresses[index]].pop_back();
            }
        }
    });
    const auto devices = analyzer.listDevices();
    const auto loopbackStatus = getObjProp(devices, "loopbackStatus");
    const bool endpointReady = static_cast<bool>(getObjProp(loopbackStatus, "spotifyReady"));
    const auto problem = getObjProp(loopbackStatus, "problem").toString();
    var probeStartResult;
    var captureSnapshot;
    var stoppedSnapshot;

    if (args.probeStart)
    {
        auto options = new DynamicObject();
        options->setProperty("captureSource", "system_loopback");
        options->setProperty("captureBackend", args.captureBackend);
        options->setProperty("endpointId", args.endpointId);
        if (pipelineRequested)
        {
            auto datasetDir = args.datasetDir;
            if (datasetDir == File{})
            {
                const auto parent = args.outJson != File{}
                    ? args.outJson.getParentDirectory()
                    : File::getSpecialLocation(File::tempDirectory);
                datasetDir = parent.getChildFile("native-system-audio-audit-dataset");
            }
            const auto sessionId = args.sessionId.isNotEmpty()
                ? args.sessionId
                : ("native_audio_audit_" + Time::getCurrentTime().formatted("%Y%m%d_%H%M%S"));
            options->setProperty("captureToDataset", true);
            options->setProperty("datasetDir", datasetDir.getFullPathName());
            options->setProperty("sessionId", sessionId);
            if (args.modelPath != File{})
                options->setProperty("modelCardPath", args.modelPath.getFullPathName());
        }
        probeStartResult = analyzer.start(var(options));
        if (static_cast<bool>(getObjProp(probeStartResult, "ok")) && args.durationSec > 0.0)
        {
            const auto deadline = Time::getMillisecondCounterHiRes() + args.durationSec * 1000.0;
            while (Time::getMillisecondCounterHiRes() < deadline)
            {
                const auto remaining = deadline - Time::getMillisecondCounterHiRes();
                MessageManager::getInstance()->runDispatchLoopUntil(
                    static_cast<int>(std::max(1.0, std::min(100.0, remaining))));
            }
            MessageManager::getInstance()->runDispatchLoopUntil(200);
        }
        captureSnapshot = analyzer.snapshot();
        stoppedSnapshot = getObjProp(analyzer.stop(), "snapshot");
        const auto stoppedRecordCount = static_cast<int64>(
            getObjProp(stoppedSnapshot, "datasetFeatureRecords"));
        if (stoppedRecordCount > 0
            && pipeline.featuresByRecordCount.find(stoppedRecordCount)
                == pipeline.featuresByRecordCount.end())
            pipeline.featuresByRecordCount[stoppedRecordCount]
                = featureSnapshotFromVar(stoppedSnapshot);
    }
    if (pipeline.oscPort > 0)
        oscRouter.closeReceiver(pipeline.oscPort);

    const auto frames = static_cast<int64>(getObjProp(captureSnapshot, "framesProcessed"));
    const auto sampleRate = static_cast<double>(getObjProp(captureSnapshot, "sampleRate"));
    const auto finalPeakDb = captureSnapshot.isObject()
        ? static_cast<double>(getObjProp(captureSnapshot, "peakDb"))
        : -100.0;
    const auto peakDb = std::max(maximumPeakDb, finalPeakDb);
    const auto capturedDurationSec = sampleRate > 0.0 ? static_cast<double>(frames) / sampleRate : 0.0;
    const bool startOk = static_cast<bool>(getObjProp(probeStartResult, "ok"));
    const bool nativeBackend = static_cast<bool>(getObjProp(captureSnapshot, "nativeSystemAudio"));
    const auto backend = getObjProp(captureSnapshot, "captureBackend").toString();
    const auto endpointId = getObjProp(captureSnapshot, "endpointId").toString();
    const auto permission = getObjProp(captureSnapshot, "permission").toString();
    const auto captureError = getObjProp(captureSnapshot, "error").toString();
    const auto binaryBytesAtReport = executable.existsAsFile() ? executable.getSize() : 0;
    const auto binarySha256AtReport = sha256ForFile(executable);
    const bool binaryStable = binaryBytesAtStart > 0
        && binaryBytesAtStart == binaryBytesAtReport
        && binarySha256AtStart.isNotEmpty()
        && binarySha256AtStart == binarySha256AtReport;
    const File sourceManifestFile(STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH);
    const auto sourceManifest = sourceManifestFile.existsAsFile()
        ? JSON::parse(sourceManifestFile)
        : var();
    const auto sourceManifestEvaluation = evaluateSourceManifest(sourceManifest);
    const bool sourceClean = STRUKTURE_SOURCE_DIRTY == 0;
    const bool byteBound = binaryStable
        && sourceManifestEvaluation.verified
        && getObjProp(sourceManifest, "digest").toString()
            == STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256
        && String(STRUKTURE_SOURCE_COMMIT) != "unknown";
    const bool durationSatisfied = args.durationSec >= kMinimumLiveEvidenceDurationSec
        && capturedDurationSec >= args.durationSec - kLiveEvidenceDurationToleranceSec;
    const bool finalStreamHealthy = static_cast<bool>(getObjProp(captureSnapshot, "active"))
        && getObjProp(captureSnapshot, "status").toString() == "running"
        && captureError.isEmpty();
    const bool permissionAcceptable = permission == "granted" || permission == "not_required";
    const bool identityComplete = (backend == "macos_coreaudio_tap"
                                    || backend == "windows_wasapi_loopback")
        && endpointId.isNotEmpty();
    const bool nativePcmVerified = startOk && nativeBackend && identityComplete
        && permissionAcceptable && durationSatisfied && finalStreamHealthy
        && sourceClean && byteBound && frames > 0 && peakDb > -60.0;

    const auto modelInputPath = getObjProp(captureSnapshot, "modelInputPath").toString();
    const auto loadedModelInputSha256 = getObjProp(captureSnapshot, "modelInputSha256").toString();
    const auto loadedModelInputBytes = static_cast<int64>(getObjProp(captureSnapshot, "modelInputBytes"));
    const auto modelArtifactPath = getObjProp(captureSnapshot, "modelArtifactPath").toString();
    const auto loadedModelArtifactSha256 = getObjProp(captureSnapshot, "modelArtifactSha256").toString();
    const auto loadedModelArtifactBytes = static_cast<int64>(getObjProp(captureSnapshot, "modelArtifactBytes"));
    const File modelInputFile(modelInputPath);
    const File modelArtifactFile(modelArtifactPath);
    const auto modelInputSha256AtReport = sha256ForFile(modelInputFile);
    const auto modelArtifactSha256AtReport = sha256ForFile(modelArtifactFile);
    const bool modelInputStable = modelInputFile.existsAsFile()
        && modelInputFile.getSize() == loadedModelInputBytes
        && modelInputSha256AtReport == loadedModelInputSha256;
    const bool modelArtifactStable = modelArtifactFile.existsAsFile()
        && modelArtifactFile.getSize() == loadedModelArtifactBytes
        && modelArtifactSha256AtReport == loadedModelArtifactSha256;
    const bool modelBound = static_cast<bool>(getObjProp(captureSnapshot, "modelLoaded"))
        && args.modelPath != File{}
        && args.modelPath.getFullPathName() == modelInputPath
        && loadedModelInputSha256.isNotEmpty()
        && loadedModelArtifactSha256.isNotEmpty()
        && loadedModelInputBytes > 0
        && loadedModelArtifactBytes > 0
        && modelInputStable
        && modelArtifactStable
        && getObjProp(captureSnapshot, "modelId").toString().isNotEmpty()
        && getObjProp(captureSnapshot, "modelVersion").toString().isNotEmpty();

    Array<var> laneRows;
    int changedLaneCount = 0;
    for (const auto& lane : kRealtimeLaneKeys)
    {
        const auto minimum = pipeline.laneMinimum.find(lane);
        const auto maximum = pipeline.laneMaximum.find(lane);
        const bool observed = minimum != pipeline.laneMinimum.end()
            && maximum != pipeline.laneMaximum.end();
        const auto minValue = observed ? minimum->second : 0.0;
        const auto maxValue = observed ? maximum->second : 0.0;
        const auto range = maxValue - minValue;
        const bool changed = observed && range > kLaneUpdateTolerance;
        if (changed)
            ++changedLaneCount;
        laneRows.add(var(makeObj({
            { "name", lane },
            { "observed", observed },
            { "minimum", minValue },
            { "maximum", maxValue },
            { "range", range },
            { "changed", changed },
        }).get()));
    }
    const bool laneUpdatesVerified = modelBound
        && pipeline.modelSnapshotCount >= kMinimumPipelineSnapshots
        && changedLaneCount >= 3;

    Array<var> oscAddressRows;
    bool oscAddressesComplete = true;
    for (const auto& address : kOscAddresses)
    {
        const auto count = pipeline.oscReceivedByAddress[address];
        oscAddressesComplete = oscAddressesComplete
            && count >= kMinimumOscMessagesPerAddress;
        oscAddressRows.add(var(makeObj({
            { "address", address },
            { "received", count },
        }).get()));
    }
    const auto oscReceiptRatio = pipeline.oscSendSuccesses > 0
        ? static_cast<double>(pipeline.oscReceiveCount)
            / static_cast<double>(pipeline.oscSendSuccesses)
        : 0.0;
    const bool oscOutputVerified = pipeline.oscPort > 0
        && oscAddressesComplete
        && pipeline.oscSendAttempts == pipeline.oscSendSuccesses
        && pipeline.oscReceiveCount == pipeline.oscSendSuccesses
        && oscReceiptRatio == 1.0
        && pipeline.oscMaximumError <= kPipelineParityTolerance;

    const auto dataset = pipelineRequested
        ? evaluateDatasetCapture(stoppedSnapshot, pipeline, backend, endpointId)
        : DatasetEvaluation {};
    const auto playbackSourceAfterStop = evaluatePlaybackSource(args.playbackSource);
    const bool playbackSourceStable = playbackSourceBeforeStart.verified
        && playbackSourceAfterStop.verified
        && playbackSourceBeforeStart.bytes == playbackSourceAfterStop.bytes
        && playbackSourceBeforeStart.sha256 == playbackSourceAfterStop.sha256;
    const auto playbackCaptureCorrelation =
        strukture::evidence::evaluatePlaybackCaptureCorrelation(
            args.playbackSource,
            dataset.wavFile);
    const bool nativePipelineVerified = nativePcmVerified
        && playbackSourceStable
        && playbackCaptureCorrelation.verified
        && modelBound
        && laneUpdatesVerified
        && oscOutputVerified
        && dataset.captureVerified
        && dataset.parityVerified;

    String proofLevel;
    if (nativePipelineVerified)
        proofLevel = "live_native_pipeline_verified";
    else if (nativePcmVerified)
        proofLevel = "live_native_pcm_verified";
    else if (startOk && nativeBackend && frames > 0 && peakDb > -60.0
             && (! sourceClean || ! byteBound))
        proofLevel = "live_native_pcm_unbound_source";
    else if (startOk && nativeBackend && frames > 0 && peakDb > -60.0
             && ! durationSatisfied)
        proofLevel = "live_native_pcm_duration_short";
    else if (startOk && nativeBackend && frames > 0 && peakDb > -60.0
             && ! finalStreamHealthy)
        proofLevel = "live_native_pcm_stream_error";
    else if (startOk && frames > 0)
        proofLevel = "native_pcm_silent";
    else if (startOk)
        proofLevel = "native_stream_started_no_frames";
    else if (args.probeStart)
        proofLevel = "native_stream_start_failed";
    else if (endpointReady)
        proofLevel = "ready_device_detected";
    else
        proofLevel = problem == "no_input_devices"
            ? String("setup_needed_no_input_devices")
            : String("setup_needed_no_loopback_device");

    const auto report = var(makeObj({
        { "schema", "strukture.native_system_audio_capture_evidence.v3" },
        { "generatedAt", Time::getCurrentTime().toISO8601(true) },
        { "osName", SystemStats::getOperatingSystemName() },
        { "machineName", SystemStats::getComputerName() },
        { "devices", devices },
        { "loopbackStatus", loopbackStatus },
        { "systemAudioReady", endpointReady },
        { "nativePcmVerified", nativePcmVerified },
        { "nativePipelineVerified", nativePipelineVerified },
        { "pipelineRequested", pipelineRequested },
        { "playbackSourceVerified", playbackSourceStable },
        { "playbackCaptureCorrelationVerified", playbackCaptureCorrelation.verified },
        { "durationSatisfied", durationSatisfied },
        { "finalStreamHealthy", finalStreamHealthy },
        { "identityComplete", identityComplete },
        { "permissionAcceptable", permissionAcceptable },
        { "sourceClean", sourceClean },
        { "byteBound", byteBound },
        { "binaryStable", binaryStable },
        { "modelIdentityStable", modelBound },
        { "sourceManifestVerified", sourceManifestEvaluation.verified },
        { "proofLevel", proofLevel },
        { "probeStartRequested", args.probeStart },
        { "requestedDurationSec", args.durationSec },
        { "probeStartResult", probeStartResult },
        { "capture", var(makeObj({
            { "backend", getObjProp(captureSnapshot, "captureBackend") },
            { "endpointId", getObjProp(captureSnapshot, "endpointId") },
            { "endpointName", getObjProp(captureSnapshot, "deviceName") },
            { "nativeSystemAudio", getObjProp(captureSnapshot, "nativeSystemAudio") },
            { "active", getObjProp(captureSnapshot, "active") },
            { "status", getObjProp(captureSnapshot, "status") },
            { "permission", getObjProp(captureSnapshot, "permission") },
            { "sampleRate", sampleRate },
            { "channels", getObjProp(captureSnapshot, "inputChannels") },
            { "blockSize", getObjProp(captureSnapshot, "blockSize") },
            { "latencyMs", getObjProp(captureSnapshot, "latencyMs") },
            { "framesProcessed", static_cast<double>(frames) },
            { "silentFrames", getObjProp(captureSnapshot, "silentFrames") },
            { "discontinuities", getObjProp(captureSnapshot, "discontinuities") },
            { "capturedDurationSec", capturedDurationSec },
            { "peakDb", peakDb },
            { "finalPeakDb", finalPeakDb },
            { "maximumLevelDb", maximumLevelDb },
            { "signalWindows", static_cast<double>(signalWindows) },
            { "signalDetected", nativePcmVerified },
            { "error", getObjProp(captureSnapshot, "error") },
        }).get()) },
        { "pipeline", var(makeObj({
            { "playbackSource", var(makeObj({
                { "verified", playbackSourceStable },
                { "stable", playbackSourceStable },
                { "path", args.playbackSource.getFullPathName() },
                { "bytes", static_cast<double>(playbackSourceBeforeStart.bytes) },
                { "bytesBeforeStart", static_cast<double>(playbackSourceBeforeStart.bytes) },
                { "bytesAfterStop", static_cast<double>(playbackSourceAfterStop.bytes) },
                { "sha256", playbackSourceBeforeStart.sha256 },
                { "sha256BeforeStart", playbackSourceBeforeStart.sha256 },
                { "sha256AfterStop", playbackSourceAfterStop.sha256 },
                { "format", "PCM WAV" },
                { "sampleRate", playbackSourceBeforeStart.sampleRate },
                { "channels", playbackSourceBeforeStart.channels },
                { "bitsPerSample", playbackSourceBeforeStart.bitsPerSample },
                { "frames", static_cast<double>(playbackSourceBeforeStart.frames) },
                { "durationSec", playbackSourceBeforeStart.durationSec },
                { "purpose", "deterministic unprotected live-capture test source" },
            }).get()) },
            { "playbackCaptureCorrelation", var(makeObj({
                { "verified", playbackCaptureCorrelation.verified },
                { "status", playbackCaptureCorrelation.status },
                { "error", playbackCaptureCorrelation.error },
                { "sourceSha256Before", playbackCaptureCorrelation.sourceSha256Before },
                { "sourceSha256After", playbackCaptureCorrelation.sourceSha256After },
                { "sourceHashStable", playbackCaptureCorrelation.sourceHashStable },
                { "captureSha256", playbackCaptureCorrelation.captureSha256 },
                { "sourceSampleRate", playbackCaptureCorrelation.sourceSampleRate },
                { "sourceChannels", playbackCaptureCorrelation.sourceChannels },
                { "sourceBitsPerSample", playbackCaptureCorrelation.sourceBitsPerSample },
                { "sourceFrames", static_cast<double>(playbackCaptureCorrelation.sourceFrames) },
                { "sourceDurationSec", playbackCaptureCorrelation.sourceDurationSec },
                { "sourcePeak", playbackCaptureCorrelation.sourcePeak },
                { "sourceRms", playbackCaptureCorrelation.sourceRms },
                { "sourceEnvelopeP10Db", playbackCaptureCorrelation.sourceEnvelopeP10Db },
                { "sourceEnvelopeP90Db", playbackCaptureCorrelation.sourceEnvelopeP90Db },
                { "sourceEnvelopeDynamicRangeDb", playbackCaptureCorrelation.sourceEnvelopeDynamicRangeDb },
                { "captureSampleRate", playbackCaptureCorrelation.captureSampleRate },
                { "captureChannels", playbackCaptureCorrelation.captureChannels },
                { "captureBitsPerSample", playbackCaptureCorrelation.captureBitsPerSample },
                { "captureFrames", static_cast<double>(playbackCaptureCorrelation.captureFrames) },
                { "captureDurationSec", playbackCaptureCorrelation.captureDurationSec },
                { "envelopeWindowMs", playbackCaptureCorrelation.envelopeWindowMs },
                { "captureEdgeTrimSec", playbackCaptureCorrelation.captureEdgeTrimSec },
                { "minimumCoverageSec", playbackCaptureCorrelation.minimumCoverageSec },
                { "uniqueLagExclusionSec", playbackCaptureCorrelation.uniqueLagExclusionSec },
                { "matchedWindows", playbackCaptureCorrelation.matchedWindows },
                { "candidateLagCount", playbackCaptureCorrelation.candidateLagCount },
                { "coverageSec", playbackCaptureCorrelation.coverageSec },
                { "bestCorrelation", playbackCaptureCorrelation.bestCorrelation },
                { "secondBestCorrelation", playbackCaptureCorrelation.secondBestCorrelation },
                { "uniqueMargin", playbackCaptureCorrelation.uniqueMargin },
                { "captureDelaySec", playbackCaptureCorrelation.captureDelaySec },
                { "sourcePeakPassed", playbackCaptureCorrelation.sourcePeakPassed },
                { "sourceRmsPassed", playbackCaptureCorrelation.sourceRmsPassed },
                { "sourceDynamicRangePassed", playbackCaptureCorrelation.sourceDynamicRangePassed },
                { "coveragePassed", playbackCaptureCorrelation.coveragePassed },
                { "correlationPassed", playbackCaptureCorrelation.correlationPassed },
                { "uniquenessPassed", playbackCaptureCorrelation.uniquenessPassed },
                { "minimumSourcePeak", 0.01 },
                { "minimumSourceRms", 0.003 },
                { "minimumSourceEnvelopeDynamicRangeDb", 6.0 },
                { "minimumCorrelation", 0.80 },
                { "minimumUniqueMargin", 0.08 },
            }).get()) },
            { "modelLoaded", modelBound },
            { "model", var(makeObj({
                { "inputPath", modelInputPath },
                { "inputSha256", loadedModelInputSha256 },
                { "inputBytes", static_cast<double>(loadedModelInputBytes) },
                { "inputSha256AtReport", modelInputSha256AtReport },
                { "inputStable", modelInputStable },
                { "artifactPath", modelArtifactPath },
                { "artifactSha256", loadedModelArtifactSha256 },
                { "artifactBytes", static_cast<double>(loadedModelArtifactBytes) },
                { "artifactSha256AtReport", modelArtifactSha256AtReport },
                { "artifactStable", modelArtifactStable },
                { "identityStable", modelBound },
                { "modelId", getObjProp(captureSnapshot, "modelId") },
                { "modelVersion", getObjProp(captureSnapshot, "modelVersion") },
                { "purpose", "pipeline transport proof only; no promotion or model-quality claim" },
            }).get()) },
            { "lanes", var(makeObj({
                { "verified", laneUpdatesVerified },
                { "snapshotCount", pipeline.snapshotCount },
                { "modelSnapshotCount", pipeline.modelSnapshotCount },
                { "minimumSnapshots", kMinimumPipelineSnapshots },
                { "changedLaneCount", changedLaneCount },
                { "minimumChangedLanes", 3 },
                { "updateTolerance", kLaneUpdateTolerance },
                { "rows", laneRows },
            }).get()) },
            { "osc", var(makeObj({
                { "verified", oscOutputVerified },
                { "transport", "OscRouter UDP loopback" },
                { "host", "127.0.0.1" },
                { "port", pipeline.oscPort },
                { "sendAttempts", pipeline.oscSendAttempts },
                { "sendSuccesses", pipeline.oscSendSuccesses },
                { "receiveCount", pipeline.oscReceiveCount },
                { "receiptRatio", oscReceiptRatio },
                { "maximumValueError", pipeline.oscMaximumError },
                { "tolerance", kPipelineParityTolerance },
                { "minimumMessagesPerAddress", kMinimumOscMessagesPerAddress },
                { "addresses", oscAddressRows },
            }).get()) },
            { "dataset", var(makeObj({
                { "captureVerified", dataset.captureVerified },
                { "parityVerified", dataset.parityVerified },
                { "status", dataset.status },
                { "wavPath", dataset.wavFile.getFullPathName() },
                { "wavSha256", dataset.wavSha256 },
                { "wavBytes", static_cast<double>(dataset.wavFile.existsAsFile() ? dataset.wavFile.getSize() : 0) },
                { "featurePath", dataset.featureFile.getFullPathName() },
                { "featureSha256", dataset.featureSha256 },
                { "featureBytes", static_cast<double>(dataset.featureFile.existsAsFile() ? dataset.featureFile.getSize() : 0) },
                { "manifestPath", dataset.manifestFile.getFullPathName() },
                { "manifestSha256", dataset.manifestSha256 },
                { "manifestBytes", static_cast<double>(dataset.manifestFile.existsAsFile() ? dataset.manifestFile.getSize() : 0) },
                { "wavSamples", static_cast<double>(dataset.wavSamples) },
                { "recordCount", static_cast<double>(dataset.recordCount) },
                { "pairedRecords", static_cast<double>(dataset.pairedRecords) },
                { "recomputedRecords", static_cast<double>(dataset.recomputedRecords) },
                { "coveredSamples", static_cast<double>(dataset.coveredSamples) },
                { "decodedWavSamples", static_cast<double>(dataset.decodedWavSamples) },
                { "wavDecoded", dataset.wavDecoded },
                { "windowsContiguous", dataset.windowsContiguous },
                { "droppedFrames", static_cast<double>(dataset.droppedFrames) },
                { "maximumParityDelta", dataset.pairedRecords > 0
                    ? dataset.maximumParityDelta : -1.0 },
                { "parityTolerance", kPipelineParityTolerance },
                { "manifest", dataset.manifest },
            }).get()) },
        }).get()) },
        { "binary", var(makeObj({
            { "path", executable.getFullPathName() },
            { "bytes", static_cast<double>(binaryBytesAtReport) },
            { "sha256", binarySha256AtReport },
            { "bytesAtStart", static_cast<double>(binaryBytesAtStart) },
            { "bytesAtReport", static_cast<double>(binaryBytesAtReport) },
            { "sha256AtStart", binarySha256AtStart },
            { "sha256AtReport", binarySha256AtReport },
            { "stable", binaryStable },
        }).get()) },
        { "sourceCommit", STRUKTURE_SOURCE_COMMIT },
        { "sourceDirty", ! sourceClean },
        { "sourceManifestSha256", STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256 },
        { "sourceManifest", sourceManifest },
        { "sourceManifestChecks", var(makeObj({
            { "verified", sourceManifestEvaluation.verified },
            { "schemaValid", sourceManifestEvaluation.schemaValid },
            { "exactPathSet", sourceManifestEvaluation.exactPathSet },
            { "rowsValid", sourceManifestEvaluation.rowsValid },
            { "digestRecomputed", sourceManifestEvaluation.digestRecomputed },
            { "recomputedDigest", sourceManifestEvaluation.recomputedDigest },
            { "fileCount", sourceManifestEvaluation.fileCount },
            { "expectedFileCount", static_cast<int>(kExpectedRealtimeSourcePaths.size()) },
        }).get()) },
        { "silenceInterpretation", "Silence may mean idle playback, routing, permission, protected content, or backend failure; this audit does not infer DRM from silence alone." },
    }).get());

    const auto json = JSON::toString(report, true);
    if (args.outJson != File{})
    {
        args.outJson.getParentDirectory().createDirectory();
        args.outJson.replaceWithText(json + "\n");
    }
    if (args.outMarkdown != File{})
    {
        args.outMarkdown.getParentDirectory().createDirectory();
        args.outMarkdown.replaceWithText(renderMarkdown(report));
    }

    std::cout << json << "\n";
    if (args.requirePipeline && ! nativePipelineVerified)
        return 3;
    return args.requireSignal && ! nativePcmVerified ? 2 : 0;
}
