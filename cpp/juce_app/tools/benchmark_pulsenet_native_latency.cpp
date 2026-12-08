#include "analysis/PulseNetNativeModel.h"

#include <juce_core/juce_core.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/types.h>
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

#ifndef STRUKTURE_CXX_COMPILER_ID
#define STRUKTURE_CXX_COMPILER_ID "unknown"
#endif

#ifndef STRUKTURE_CXX_COMPILER_VERSION
#define STRUKTURE_CXX_COMPILER_VERSION "unknown"
#endif

#ifndef STRUKTURE_GIT_SOURCE_VERIFIED
#define STRUKTURE_GIT_SOURCE_VERIFIED 0
#endif

#ifndef STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256
#define STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256 "unknown"
#define STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256 "unknown"
#define STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256 "unknown"
#define STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256 "unknown"
#define STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256 "unknown"
#define STRUKTURE_NATIVE_LATENCY_SOURCE_MANIFEST_SHA256 "unknown"
#endif

using namespace juce;

namespace
{
using Clock = std::chrono::steady_clock;

constexpr int kFeatureCount = 7;
constexpr int kWarmupFrames = 8192;
constexpr int kMeasuredFrames = 131072;
constexpr int64 kMaximumNativeArtifactBytes = 16ll * 1024ll * 1024ll;
constexpr int64 kMaximumCandidateGateBytes = 1024ll * 1024ll;
constexpr double kP95LimitMilliseconds = 10.6666667;
constexpr double kMaximumLimitMilliseconds = 66.6666667;
constexpr bool kFloatDigestContractSupported = sizeof(float) == 4
    && std::numeric_limits<float>::is_iec559
    && std::numeric_limits<float>::radix == 2
    && std::numeric_limits<float>::digits == 24;
constexpr int kJsonMaximumDecimalPlaces = std::numeric_limits<double>::max_digits10;
constexpr const char* kReportSchema =
    "strukture.pulsenet.native_computational_latency_screening.v1";
constexpr const char* kGateId =
    "pulsenet-native-process-frame-computational-screening-v1";
constexpr const char* kGeneratorId =
    "splitmix64-top24-seven-feature-sequence-v1";

struct Options
{
    File nativeArtifact;
    File candidateGate;
    File out;
    String expectedNativeArtifactSha256;
    String expectedCandidateGateSha256;
};

struct ImmutableSnapshot
{
    File file;
    MemoryBlock bytes;
    String sha256;
};

struct LatencySummary
{
    double p50Milliseconds = 0.0;
    double p95Milliseconds = 0.0;
    double p99Milliseconds = 0.0;
    double maximumMilliseconds = 0.0;
    double meanMilliseconds = 0.0;
};

struct GateResult
{
    bool p95Passed = false;
    bool maximumPassed = false;
    bool passed = false;
};

var makeObj(std::initializer_list<std::pair<Identifier, var>> properties)
{
    auto* object = new DynamicObject();
    for (const auto& property : properties)
        object->setProperty(property.first, property.second);
    return var(object);
}

bool isHexDigit(juce_wchar character)
{
    return (character >= '0' && character <= '9')
        || (character >= 'a' && character <= 'f')
        || (character >= 'A' && character <= 'F');
}

bool validSha256(const String& value)
{
    if (value.length() != 64)
        return false;
    for (const auto character : value)
        if (! isHexDigit(character))
            return false;
    return value != String::repeatedString("0", 64);
}

bool validCommit(const String& value)
{
    if (value.length() != 40)
        return false;
    for (const auto character : value)
        if (! isHexDigit(character))
            return false;
    return true;
}

void printUsage()
{
    std::cerr
        << "Usage: benchmark_pulsenet_native_latency \\\n  --native-artifact <absolute-path> \\\n  --expected-native-artifact-sha256 <sha256> \\\n  --candidate-gate <absolute-path> \\\n  --expected-candidate-gate-sha256 <sha256> \\\n  --out <new-absolute-report-path>\n"
        << "       benchmark_pulsenet_native_latency --self-test-contract\n\n"
        << "The benchmark uses a fixed 8,192-frame warmup and 131,072-frame measured sequence.\n"
        << "The output path must not exist and is created with exclusive-create semantics.\n";
}

String requireValue(int argc, char** argv, int& index, const String& option)
{
    if (index + 1 >= argc)
        throw std::runtime_error((option + " requires a value").toStdString());
    const String value(argv[++index]);
    if (value.isEmpty() || value.startsWith("--"))
        throw std::runtime_error((option + " requires a non-empty value").toStdString());
    return value;
}

Options parseOptions(int argc, char** argv)
{
    Options options;
    bool sawArtifact = false;
    bool sawExpectedArtifactSha = false;
    bool sawCandidateGate = false;
    bool sawExpectedCandidateGateSha = false;
    bool sawOut = false;

    for (int index = 1; index < argc; ++index)
    {
        const String option(argv[index]);
        if (option == "--native-artifact")
        {
            if (sawArtifact)
                throw std::runtime_error("--native-artifact may be specified only once");
            const auto value = requireValue(argc, argv, index, option);
            if (! File::isAbsolutePath(value))
                throw std::runtime_error("--native-artifact must be an absolute path");
            options.nativeArtifact = File(value);
            sawArtifact = true;
        }
        else if (option == "--expected-native-artifact-sha256")
        {
            if (sawExpectedArtifactSha)
                throw std::runtime_error(
                    "--expected-native-artifact-sha256 may be specified only once");
            options.expectedNativeArtifactSha256 =
                requireValue(argc, argv, index, option).trim().toLowerCase();
            sawExpectedArtifactSha = true;
        }
        else if (option == "--candidate-gate")
        {
            if (sawCandidateGate)
                throw std::runtime_error("--candidate-gate may be specified only once");
            const auto value = requireValue(argc, argv, index, option);
            if (! File::isAbsolutePath(value))
                throw std::runtime_error("--candidate-gate must be an absolute path");
            options.candidateGate = File(value);
            sawCandidateGate = true;
        }
        else if (option == "--expected-candidate-gate-sha256")
        {
            if (sawExpectedCandidateGateSha)
                throw std::runtime_error(
                    "--expected-candidate-gate-sha256 may be specified only once");
            options.expectedCandidateGateSha256 =
                requireValue(argc, argv, index, option).trim().toLowerCase();
            sawExpectedCandidateGateSha = true;
        }
        else if (option == "--out")
        {
            if (sawOut)
                throw std::runtime_error("--out may be specified only once");
            const auto value = requireValue(argc, argv, index, option);
            if (! File::isAbsolutePath(value))
                throw std::runtime_error("--out must be an absolute path");
            options.out = File(value);
            sawOut = true;
        }
        else
        {
            throw std::runtime_error(("unknown argument: " + option).toStdString());
        }
    }

    if (! sawArtifact || ! sawExpectedArtifactSha || ! sawCandidateGate
        || ! sawExpectedCandidateGateSha || ! sawOut)
        throw std::runtime_error(
            "native artifact, candidate gate, both expected SHA-256 values, and --out are required");
    if (! validSha256(options.expectedNativeArtifactSha256))
        throw std::runtime_error(
            "--expected-native-artifact-sha256 must be exactly 64 hexadecimal characters");
    if (! validSha256(options.expectedCandidateGateSha256))
        throw std::runtime_error(
            "--expected-candidate-gate-sha256 must be exactly 64 hexadecimal characters");
    if (options.nativeArtifact != options.candidateGate.getSiblingFile(
                                      "realtime_values.native.json"))
        throw std::runtime_error(
            "--native-artifact must be the candidate gate's exact realtime_values.native.json sibling");
    if (! options.out.getParentDirectory().isDirectory())
        throw std::runtime_error("--out parent directory must already exist");
    return options;
}

#if ! defined(_WIN32)
int openAbsoluteNoFollow(const File& file, bool requireDirectory, const char* label)
{
    const auto fullPath = file.getFullPathName().toStdString();
    if (fullPath.empty() || fullPath.front() != '/')
        throw std::runtime_error(std::string(label) + " path must be absolute");
    int current = ::open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (current < 0)
        throw std::runtime_error(std::string(label) + " root directory could not be opened");

    size_t cursor = 1;
    bool openedComponent = false;
    while (cursor < fullPath.size())
    {
        const auto separator = fullPath.find('/', cursor);
        const auto component = fullPath.substr(
            cursor, separator == std::string::npos ? std::string::npos : separator - cursor);
        cursor = separator == std::string::npos ? fullPath.size() : separator + 1;
        if (component.empty())
            continue;
        if (component == "." || component == "..")
        {
            ::close(current);
            throw std::runtime_error(std::string(label) + " path contains a traversal component");
        }
        openedComponent = true;
        const bool finalComponent = cursor >= fullPath.size();
        int flags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW;
        if (! finalComponent || requireDirectory)
            flags |= O_DIRECTORY;
        const int next = ::openat(current, component.c_str(), flags);
        if (next < 0)
        {
            const auto failure = std::string(std::strerror(errno));
            ::close(current);
            throw std::runtime_error(std::string(label)
                                     + " component walk rejected '" + component + "': " + failure);
        }
        struct stat status {};
        const bool typeMatches = ::fstat(next, &status) == 0
            && (finalComponent && ! requireDirectory ? S_ISREG(status.st_mode)
                                                     : S_ISDIR(status.st_mode));
        ::close(current);
        if (! typeMatches)
        {
            ::close(next);
            throw std::runtime_error(std::string(label) + " component has the wrong type");
        }
        current = next;
    }
    if (! openedComponent && ! requireDirectory)
    {
        ::close(current);
        throw std::runtime_error(std::string(label) + " may not be the filesystem root");
    }
    return current;
}
#endif

ImmutableSnapshot readImmutableSnapshot(const File& file, int64 maximumBytes, const char* label)
{
    ImmutableSnapshot snapshot;
    snapshot.file = file;
#if defined(_WIN32)
    std::vector<File> pathChain;
    for (auto current = file;; current = current.getParentDirectory())
    {
        pathChain.push_back(current);
        const auto parent = current.getParentDirectory();
        if (parent == current)
            break;
    }
    std::reverse(pathChain.begin(), pathChain.end());
    std::vector<HANDLE> handles;
    const auto closeHandles = [&handles] {
        for (auto iterator = handles.rbegin(); iterator != handles.rend(); ++iterator)
            CloseHandle(*iterator);
        handles.clear();
    };
    for (size_t index = 0; index < pathChain.size(); ++index)
    {
        const bool finalComponent = index + 1 == pathChain.size();
        const auto componentPath = pathChain[index].getFullPathName();
        const auto componentHandle = CreateFileW(
            componentPath.toWideCharPointer(), finalComponent ? GENERIC_READ : 0,
            finalComponent ? FILE_SHARE_READ : (FILE_SHARE_READ | FILE_SHARE_WRITE),
            nullptr, OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT
                | (finalComponent ? FILE_FLAG_SEQUENTIAL_SCAN : FILE_FLAG_BACKUP_SEMANTICS),
            nullptr);
        if (componentHandle == INVALID_HANDLE_VALUE)
        {
            closeHandles();
            throw std::runtime_error(std::string(label) + " component handle could not be opened");
        }
        FILE_ATTRIBUTE_TAG_INFO componentAttributes {};
        const bool componentValid = GetFileInformationByHandleEx(
            componentHandle, FileAttributeTagInfo,
            &componentAttributes, sizeof(componentAttributes))
            && (componentAttributes.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) == 0
            && (finalComponent
                    ? (componentAttributes.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0
                    : (componentAttributes.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0);
        if (! componentValid)
        {
            CloseHandle(componentHandle);
            closeHandles();
            throw std::runtime_error(std::string(label) + " component is reparse-backed or wrong type");
        }
        handles.push_back(componentHandle);
    }
    const auto handle = handles.back();

    BY_HANDLE_FILE_INFORMATION before {};
    FILE_ATTRIBUTE_TAG_INFO attributes {};
    if (! GetFileInformationByHandle(handle, &before)
        || ! GetFileInformationByHandleEx(
            handle, FileAttributeTagInfo, &attributes, sizeof(attributes))
        || (attributes.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || (attributes.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0)
    {
        closeHandles();
        throw std::runtime_error(std::string(label) + " must be a non-reparse regular file");
    }
    const auto byteCount = (static_cast<uint64_t>(before.nFileSizeHigh) << 32u)
        | static_cast<uint64_t>(before.nFileSizeLow);
    if (byteCount == 0 || byteCount > static_cast<uint64_t>(maximumBytes))
    {
        closeHandles();
        throw std::runtime_error(std::string(label) + " size is outside its fail-closed limit");
    }
    snapshot.bytes.setSize(static_cast<size_t>(byteCount), false);
    size_t offset = 0;
    while (offset < snapshot.bytes.getSize())
    {
        const auto remaining = std::min<size_t>(
            snapshot.bytes.getSize() - offset,
            static_cast<size_t>(std::numeric_limits<DWORD>::max()));
        DWORD count = 0;
        if (! ReadFile(handle, static_cast<char*>(snapshot.bytes.getData()) + offset,
                       static_cast<DWORD>(remaining), &count, nullptr)
            || count == 0)
        {
            closeHandles();
            throw std::runtime_error(std::string(label) + " changed or truncated while reading");
        }
        offset += count;
    }
    char extra = 0;
    DWORD extraCount = 0;
    BY_HANDLE_FILE_INFORMATION after {};
    const bool stable = ReadFile(handle, &extra, 1, &extraCount, nullptr)
        && extraCount == 0
        && GetFileInformationByHandle(handle, &after)
        && before.dwVolumeSerialNumber == after.dwVolumeSerialNumber
        && before.nFileIndexHigh == after.nFileIndexHigh
        && before.nFileIndexLow == after.nFileIndexLow
        && before.nFileSizeHigh == after.nFileSizeHigh
        && before.nFileSizeLow == after.nFileSizeLow
        && before.ftLastWriteTime.dwHighDateTime == after.ftLastWriteTime.dwHighDateTime
        && before.ftLastWriteTime.dwLowDateTime == after.ftLastWriteTime.dwLowDateTime;
    closeHandles();
    if (! stable)
        throw std::runtime_error(std::string(label) + " changed while reading");
#else
    const int descriptor = openAbsoluteNoFollow(file, false, label);
    struct stat before {};
    if (::fstat(descriptor, &before) != 0 || ! S_ISREG(before.st_mode)
        || before.st_size <= 0 || before.st_size > maximumBytes)
    {
        ::close(descriptor);
        throw std::runtime_error(std::string(label) + " size is outside its fail-closed limit");
    }
    snapshot.bytes.setSize(static_cast<size_t>(before.st_size), false);
    size_t offset = 0;
    while (offset < snapshot.bytes.getSize())
    {
        const auto count = ::read(descriptor,
                                  static_cast<char*>(snapshot.bytes.getData()) + offset,
                                  snapshot.bytes.getSize() - offset);
        if (count < 0 && errno == EINTR)
            continue;
        if (count <= 0)
        {
            ::close(descriptor);
            throw std::runtime_error(std::string(label) + " changed or truncated while reading");
        }
        offset += static_cast<size_t>(count);
    }
    char extra = 0;
    ssize_t extraCount = -1;
    do
    {
        extraCount = ::read(descriptor, &extra, 1);
    }
    while (extraCount < 0 && errno == EINTR);
    struct stat after {};
    const bool stable = extraCount == 0
        && ::fstat(descriptor, &after) == 0
        && before.st_dev == after.st_dev
        && before.st_ino == after.st_ino
        && before.st_size == after.st_size
        && before.st_mtime == after.st_mtime
        && before.st_ctime == after.st_ctime;
    ::close(descriptor);
    if (! stable)
        throw std::runtime_error(std::string(label) + " changed while reading its stable descriptor");
#endif
    snapshot.sha256 = SHA256(snapshot.bytes).toHexString().toLowerCase();
    if (! validSha256(snapshot.sha256))
        throw std::runtime_error(std::string(label) + " snapshot hashing failed");
    return snapshot;
}

bool containsOneExactJsonObject(const MemoryBlock& bytes)
{
    const auto* data = static_cast<const uint8_t*>(bytes.getData());
    size_t index = 0;
    const auto whitespace = [] (uint8_t value) {
        return value == ' ' || value == '\t' || value == '\r' || value == '\n';
    };
    while (index < bytes.getSize() && whitespace(data[index]))
        ++index;
    if (index >= bytes.getSize() || data[index] != '{')
        return false;

    std::vector<uint8_t> nesting;
    bool inString = false;
    bool escaped = false;
    for (; index < bytes.getSize(); ++index)
    {
        const auto value = data[index];
        if (inString)
        {
            if (escaped)
                escaped = false;
            else if (value == '\\')
                escaped = true;
            else if (value == '"')
                inString = false;
            continue;
        }
        if (value == '"')
        {
            inString = true;
            continue;
        }
        if (value == '{' || value == '[')
        {
            nesting.push_back(value);
            continue;
        }
        if (value == '}' || value == ']')
        {
            if (nesting.empty()
                || (value == '}' && nesting.back() != '{')
                || (value == ']' && nesting.back() != '['))
                return false;
            nesting.pop_back();
            if (nesting.empty())
            {
                ++index;
                while (index < bytes.getSize() && whitespace(data[index]))
                    ++index;
                return index == bytes.getSize();
            }
        }
    }
    return false;
}

var parseExactJson(const ImmutableSnapshot& snapshot, const char* label)
{
    if (! containsOneExactJsonObject(snapshot.bytes))
        throw std::runtime_error(std::string(label) + " is not one exact JSON object");
    MemoryInputStream input(snapshot.bytes, false);
    const auto document = JSON::parse(input);
    if (! document.isObject())
        throw std::runtime_error(std::string(label) + " is not an exact JSON object");
    return document;
}

var property(const var& object, const char* name)
{
    if (auto* dynamic = object.getDynamicObject())
        if (dynamic->hasProperty(name))
            return dynamic->getProperty(name);
    return {};
}

void validateCandidateGate(const var& gate,
                           const ImmutableSnapshot& artifact,
                           const strukture::pulsenet::PulseNetNativeModel& model)
{
    const auto requireString = [&gate] (const char* name, const String& expected) {
        const auto value = property(gate, name);
        if (! value.isString() || value.toString() != expected)
            throw std::runtime_error(std::string("candidate gate ") + name + " mismatch");
    };
    const auto requireBool = [&gate] (const char* name, bool expected) {
        const auto value = property(gate, name);
        if (! value.isBool() || static_cast<bool>(value) != expected)
            throw std::runtime_error(std::string("candidate gate ") + name + " mismatch");
    };
    requireString("schema", "strukture.pulsenet_v2.export_gate.v1");
    requireString("nativeArtifactPath", "realtime_values.native.json");
    requireString("nativeArtifactSha256", artifact.sha256);
    requireString("modelVersion", model.getModelVersion());
    requireBool("candidateTrainingOnly", true);
    requireBool("trainingArtifactReady", true);
    requireBool("promotionAuthorized", false);
}

uint64_t splitmix64(uint64_t value)
{
    value += UINT64_C(0x9e3779b97f4a7c15);
    value = (value ^ (value >> 30u)) * UINT64_C(0xbf58476d1ce4e5b9);
    value = (value ^ (value >> 27u)) * UINT64_C(0x94d049bb133111eb);
    return value ^ (value >> 31u);
}

std::array<float, kFeatureCount> syntheticFeatures(uint64_t frameIndex)
{
    std::array<float, kFeatureCount> features {};
    for (int featureIndex = 0; featureIndex < kFeatureCount; ++featureIndex)
    {
        const auto key = frameIndex * UINT64_C(0xd1342543de82ef95)
            + static_cast<uint64_t>(featureIndex + 1) * UINT64_C(0xa24baed4963ee407);
        const auto top24 = static_cast<uint32_t>(splitmix64(key) >> 40u);
        features[static_cast<size_t>(featureIndex)] =
            std::ldexp(static_cast<float>(top24), -24);
    }
    return features;
}

void appendFloatBits(OutputStream& stream, float value)
{
    static_assert(sizeof(float) == sizeof(uint32_t), "benchmark requires 32-bit floats");
    uint32_t bits = 0;
    std::memcpy(&bits, &value, sizeof(bits));
    const std::array<uint8_t, 4> encoded {
        static_cast<uint8_t>((bits >> 24u) & 0xffu),
        static_cast<uint8_t>((bits >> 16u) & 0xffu),
        static_cast<uint8_t>((bits >> 8u) & 0xffu),
        static_cast<uint8_t>(bits & 0xffu),
    };
    stream.write(encoded.data(), encoded.size());
}

void appendFeatureFrame(OutputStream& stream,
                        uint64_t frameIndex,
                        const std::array<float, kFeatureCount>& features)
{
    stream.writeInt64BigEndian(static_cast<int64>(frameIndex));
    for (const auto value : features)
        appendFloatBits(stream, value);
}

void appendOutputFrame(OutputStream& stream,
                       uint64_t frameIndex,
                       const strukture::pulsenet::PulseNetValues& values)
{
    stream.writeInt64BigEndian(static_cast<int64>(frameIndex));
    for (const auto value : {
             values.low, values.mid, values.high, values.energy, values.onset,
             values.onsetEnvelope, values.bassLikelihood, values.drumsLikelihood,
             values.drumsEnvelope, values.vocalLikelihood, values.otherLikelihood,
             values.tempoConfidence })
        appendFloatBits(stream, value);
    stream.writeByte(values.onsetEvent ? 1 : 0);
    stream.writeByte(values.drumsEvent ? 1 : 0);
}

double percentileMilliseconds(const std::vector<int64>& sortedNanoseconds, double percentile)
{
    if (sortedNanoseconds.empty())
        throw std::runtime_error("latency series is empty");
    const auto rank = static_cast<size_t>(std::ceil(
        percentile * static_cast<double>(sortedNanoseconds.size())));
    const auto index = std::min(sortedNanoseconds.size() - 1, std::max<size_t>(1, rank) - 1);
    return static_cast<double>(sortedNanoseconds[index]) / 1000000.0;
}

LatencySummary summarizeLatencies(const std::vector<int64>& nanoseconds)
{
    if (nanoseconds.empty())
        throw std::runtime_error("latency series is empty");
    auto sorted = nanoseconds;
    std::sort(sorted.begin(), sorted.end());
    long double sum = 0.0;
    for (const auto value : nanoseconds)
    {
        if (value < 0)
            throw std::runtime_error("latency series contains a negative duration");
        sum += static_cast<long double>(value);
    }
    return {
        percentileMilliseconds(sorted, 0.50),
        percentileMilliseconds(sorted, 0.95),
        percentileMilliseconds(sorted, 0.99),
        static_cast<double>(sorted.back()) / 1000000.0,
        static_cast<double>(sum / static_cast<long double>(nanoseconds.size())) / 1000000.0,
    };
}

GateResult evaluateGate(double p95Milliseconds, double maximumMilliseconds)
{
    GateResult result;
    result.p95Passed = std::isfinite(p95Milliseconds)
        && p95Milliseconds <= kP95LimitMilliseconds;
    result.maximumPassed = std::isfinite(maximumMilliseconds)
        && maximumMilliseconds < kMaximumLimitMilliseconds;
    result.passed = result.p95Passed && result.maximumPassed;
    return result;
}

String architectureName()
{
#if defined(__aarch64__) || defined(_M_ARM64)
    return "arm64";
#elif defined(__x86_64__) || defined(_M_X64)
    return "x86_64";
#elif defined(__i386__) || defined(_M_IX86)
    return "x86";
#else
    return "unknown";
#endif
}

File reportStagingFile(const File& out)
{
    return out.getSiblingFile("." + out.getFileName() + ".strukture-latency-staging");
}

bool pathEntryExistsNoFollow(const File& file, String& error)
{
#if defined(_WIN32)
    const auto attributes = GetFileAttributesW(file.getFullPathName().toWideCharPointer());
    if (attributes != INVALID_FILE_ATTRIBUTES)
        return true;
    const auto code = GetLastError();
    if (code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND)
        return false;
    error = "path-entry inspection failed with Windows error " + String(static_cast<int>(code));
    return true;
#else
    struct stat value {};
    if (::lstat(file.getFullPathName().toRawUTF8(), &value) == 0)
        return true;
    if (errno == ENOENT)
        return false;
    error = "path-entry inspection failed: " + String(std::strerror(errno));
    return true;
#endif
}

bool outputDestinationAvailable(const File& out, String& error)
{
    if (pathEntryExistsNoFollow(out, error))
    {
        if (error.isEmpty())
            error = "final report path already exists";
        return false;
    }
    if (pathEntryExistsNoFollow(reportStagingFile(out), error))
    {
        if (error.isEmpty())
            error = "deterministic staging orphan exists; refusing recovery or overwrite";
        return false;
    }
    return true;
}

bool publishReportNoReplace(const File& out, const std::string& bytes, String& error)
{
    const auto staging = reportStagingFile(out);
    if (! outputDestinationAvailable(out, error))
        return false;
#if defined(_WIN32)
    const auto stagingPath = staging.getFullPathName();
    const auto finalPath = out.getFullPathName();
    const auto handle = CreateFileW(stagingPath.toWideCharPointer(), GENERIC_WRITE, 0, nullptr,
                                    CREATE_NEW, FILE_ATTRIBUTE_HIDDEN, nullptr);
    if (handle == INVALID_HANDLE_VALUE)
    {
        error = "exclusive private staging create failed with Windows error "
            + String(static_cast<int>(GetLastError()));
        return false;
    }

    size_t offset = 0;
    bool ok = true;
    while (offset < bytes.size())
    {
        const auto remaining = std::min<size_t>(
            bytes.size() - offset, static_cast<size_t>(std::numeric_limits<DWORD>::max()));
        DWORD written = 0;
        if (! WriteFile(handle, bytes.data() + offset, static_cast<DWORD>(remaining),
                        &written, nullptr)
            || written == 0)
        {
            error = "report write failed with Windows error "
                + String(static_cast<int>(GetLastError()));
            ok = false;
            break;
        }
        offset += written;
    }
    if (ok && ! FlushFileBuffers(handle))
    {
        error = "report flush failed with Windows error "
            + String(static_cast<int>(GetLastError()));
        ok = false;
    }
    CloseHandle(handle);
    if (! ok)
    {
        DeleteFileW(stagingPath.toWideCharPointer());
        return false;
    }
    if (! MoveFileExW(stagingPath.toWideCharPointer(), finalPath.toWideCharPointer(),
                      MOVEFILE_WRITE_THROUGH))
    {
        error = "atomic no-replace report install failed with Windows error "
            + String(static_cast<int>(GetLastError()));
        DeleteFileW(stagingPath.toWideCharPointer());
        return false;
    }
    return true;
#else
    const auto stagingName = staging.getFileName();
    const auto finalName = out.getFileName();
    int directory = -1;
    try
    {
        directory = openAbsoluteNoFollow(
            out.getParentDirectory(), true, "report parent directory");
    }
    catch (const std::exception& failure)
    {
        error = failure.what();
        return false;
    }
    struct stat entry {};
    if (::fstatat(directory, stagingName.toRawUTF8(), &entry, AT_SYMLINK_NOFOLLOW) == 0
        || errno != ENOENT
        || ::fstatat(directory, finalName.toRawUTF8(), &entry, AT_SYMLINK_NOFOLLOW) == 0
        || errno != ENOENT)
    {
        error = "report or deterministic staging path appeared before publication";
        ::close(directory);
        return false;
    }
    const int descriptor = ::openat(
        directory, stagingName.toRawUTF8(),
        O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (descriptor < 0)
    {
        error = "exclusive private staging create failed: " + String(std::strerror(errno));
        ::close(directory);
        return false;
    }

    size_t offset = 0;
    bool ok = true;
    while (offset < bytes.size())
    {
        const auto count = ::write(descriptor, bytes.data() + offset, bytes.size() - offset);
        if (count < 0 && errno == EINTR)
            continue;
        if (count <= 0)
        {
            error = "report write failed: " + String(std::strerror(errno));
            ok = false;
            break;
        }
        offset += static_cast<size_t>(count);
    }
    if (ok && ::fsync(descriptor) != 0)
    {
        error = "report flush failed: " + String(std::strerror(errno));
        ok = false;
    }
    if (::close(descriptor) != 0 && ok)
    {
        error = "report close failed: " + String(std::strerror(errno));
        ok = false;
    }
    if (! ok)
    {
        ::unlinkat(directory, stagingName.toRawUTF8(), 0);
        ::fsync(directory);
        ::close(directory);
        return false;
    }
    if (::linkat(directory, stagingName.toRawUTF8(), directory, finalName.toRawUTF8(), 0) != 0)
    {
        error = "atomic no-replace report install failed: " + String(std::strerror(errno));
        ::unlinkat(directory, stagingName.toRawUTF8(), 0);
        ::fsync(directory);
        ::close(directory);
        return false;
    }
    if (::unlinkat(directory, stagingName.toRawUTF8(), 0) != 0)
    {
        error = "report installed but deterministic staging cleanup failed: "
            + String(std::strerror(errno));
        ::fsync(directory);
        ::close(directory);
        return false;
    }
    if (::fsync(directory) != 0)
    {
        error = "report installed but parent-directory fsync failed: "
            + String(std::strerror(errno));
        ::close(directory);
        return false;
    }
    if (::close(directory) != 0)
    {
        error = "report installed but parent-directory close failed: "
            + String(std::strerror(errno));
        return false;
    }
    return true;
#endif
}

String sha256Of(const MemoryOutputStream& material)
{
    return SHA256(material.getData(), material.getDataSize()).toHexString().toLowerCase();
}

void require(bool condition, const char* message)
{
    if (! condition)
        throw std::runtime_error(message);
}

int runSelfTest()
{
    require(kFloatDigestContractSupported,
            "platform does not provide IEC 559 binary32 float digest semantics");
    const auto first = syntheticFeatures(0);
    const auto repeated = syntheticFeatures(0);
    require(first == repeated, "synthetic feature generator is not repeatable");

    MemoryOutputStream featureMaterial;
    for (uint64_t index = 0; index < 256; ++index)
        appendFeatureFrame(featureMaterial, index, syntheticFeatures(index));
    require(sha256Of(featureMaterial)
                == "66e3f027e4b6b6aba95f6524be03465aa7645788840983a5c339f11eea135308",
            "synthetic feature generator contract digest changed");

    const auto summary = summarizeLatencies({ 1000000, 2000000, 3000000, 4000000 });
    require(summary.p50Milliseconds == 2.0, "p50 nearest-rank contract failed");
    require(summary.p95Milliseconds == 4.0, "p95 nearest-rank contract failed");
    require(summary.p99Milliseconds == 4.0, "p99 nearest-rank contract failed");
    require(summary.maximumMilliseconds == 4.0, "maximum contract failed");
    require(summary.meanMilliseconds == 2.5, "mean contract failed");

    require(evaluateGate(kP95LimitMilliseconds,
                         std::nextafter(kMaximumLimitMilliseconds, 0.0)).passed,
            "gate rejected its inclusive p95 and strict-below-maximum boundaries");
    require(! evaluateGate(std::nextafter(kP95LimitMilliseconds,
                                          std::numeric_limits<double>::infinity()),
                           1.0).passed,
            "gate accepted p95 above its inclusive limit");
    require(! evaluateGate(1.0, kMaximumLimitMilliseconds).passed,
            "gate accepted a maximum equal to its strict limit");

    ImmutableSnapshot gateArtifact;
    gateArtifact.sha256 = String::repeatedString("a", 64);
    strukture::pulsenet::PulseNetNativeModel unloadedModel;
    auto gateFixture = makeObj({
        { "schema", "strukture.pulsenet_v2.export_gate.v1" },
        { "modelVersion", "" },
        { "nativeArtifactPath", "realtime_values.native.json" },
        { "nativeArtifactSha256", gateArtifact.sha256 },
        { "candidateTrainingOnly", true },
        { "trainingArtifactReady", true },
        { "promotionAuthorized", false },
    });
    validateCandidateGate(gateFixture, gateArtifact, unloadedModel);
    gateFixture.getDynamicObject()->setProperty(
        "nativeArtifactSha256", String::repeatedString("b", 64));
    bool gateMismatchRejected = false;
    try
    {
        validateCandidateGate(gateFixture, gateArtifact, unloadedModel);
    }
    catch (const std::runtime_error&)
    {
        gateMismatchRejected = true;
    }
    require(gateMismatchRejected, "candidate-gate artifact mismatch was accepted");
    ImmutableSnapshot trailingJson;
    constexpr char trailingBytes[] = "{} trailing";
    trailingJson.bytes.append(trailingBytes, sizeof(trailingBytes) - 1);
    bool trailingJsonRejected = false;
    try
    {
        ignoreUnused(parseExactJson(trailingJson, "trailing JSON fixture"));
    }
    catch (const std::runtime_error&)
    {
        trailingJsonRejected = true;
    }
    require(trailingJsonRejected, "exact JSON parser accepted trailing bytes");

    const auto directory = File::getSpecialLocation(File::currentExecutableFile)
        .getParentDirectory()
        .getNonexistentChildFile("strukture-pulsenet-latency-self-test", {}, false);
    require(directory.createDirectory().wasOk(), "could not create self-test directory");
    const auto report = directory.getChildFile("report.json");
    const auto staging = reportStagingFile(report);
    String error;
    require(staging.replaceWithText("partial\n", false, false, "\n"),
            "could not create crash-orphan fixture");
    require(! publishReportNoReplace(report, "first\n", error),
            "publication accepted a deterministic crash orphan");
    require(staging.loadFileAsString() == "partial\n" && ! report.exists(),
            "crash-orphan rejection mutated evidence");
    require(staging.deleteFile(), "could not remove owned crash-orphan fixture");
    error.clear();
    require(publishReportNoReplace(report, "first\n", error),
            "atomic no-replace report first write failed");
    require(! publishReportNoReplace(report, "second\n", error),
            "atomic no-replace report overwrote a file");
    require(report.loadFileAsString() == "first\n", "exclusive report content changed");
#if ! defined(_WIN32)
    const auto symlinkTarget = directory.getChildFile("target.json");
    const auto symlink = directory.getChildFile("symlink.json");
    require(symlinkTarget.replaceWithText("{}\n", false, false, "\n"),
            "could not create symlink fixture target");
    require(symlinkTarget.createSymbolicLink(symlink, false), "could not create symlink fixture");
    bool symlinkRejected = false;
    try
    {
        ignoreUnused(readImmutableSnapshot(symlink, 1024, "symlink fixture"));
    }
    catch (const std::runtime_error&)
    {
        symlinkRejected = true;
    }
    require(symlinkRejected, "immutable snapshot accepted a symlink");
    const auto realDirectory = directory.getChildFile("real-directory");
    const auto linkedDirectory = directory.getChildFile("linked-directory");
    require(realDirectory.createDirectory().wasOk(), "could not create ancestor-link target");
    require(realDirectory.getChildFile("child.json").replaceWithText(
                "{}\n", false, false, "\n"),
            "could not create ancestor-link child");
    require(realDirectory.createSymbolicLink(linkedDirectory, false),
            "could not create ancestor-directory symlink fixture");
    bool ancestorSymlinkRejected = false;
    try
    {
        ignoreUnused(readImmutableSnapshot(
            linkedDirectory.getChildFile("child.json"), 1024, "ancestor symlink fixture"));
    }
    catch (const std::runtime_error&)
    {
        ancestorSymlinkRejected = true;
    }
    require(ancestorSymlinkRejected,
            "component-walk snapshot accepted a symlinked ancestor directory");
#endif
    require(directory.deleteRecursively(), "could not remove self-test directory");

    std::cout << JSON::toString(makeObj({
        { "schema", "strukture.pulsenet.native_computational_latency_screening_self_test.v1" },
        { "passed", true },
        { "reportSchema", kReportSchema },
        { "gateId", kGateId },
    }), true, kJsonMaximumDecimalPlaces) << "\n";
    return 0;
}

int runBenchmark(const Options& options)
{
    if (! kFloatDigestContractSupported)
        throw std::runtime_error(
            "deterministic output digest requires IEC 559 radix-2 float with 24 digits");
    const String buildConfiguration(STRUKTURE_BUILD_CONFIGURATION);
    if (buildConfiguration != "Release")
        throw std::runtime_error(
            "authoritative native computational latency screening requires a Release build");
    String destinationError;
    if (! outputDestinationAvailable(options.out, destinationError))
        throw std::runtime_error(("report destination is unavailable: " + destinationError)
                                     .toStdString());

    const auto candidateGateSnapshot = readImmutableSnapshot(
        options.candidateGate, kMaximumCandidateGateBytes, "candidate gate");
    if (candidateGateSnapshot.sha256 != options.expectedCandidateGateSha256)
        throw std::runtime_error("candidate gate SHA-256 does not match the explicit expectation");
    const auto candidateGate = parseExactJson(candidateGateSnapshot, "candidate gate");
    const auto artifactSnapshot = readImmutableSnapshot(
        options.nativeArtifact, kMaximumNativeArtifactBytes, "native artifact");
    if (artifactSnapshot.sha256 != options.expectedNativeArtifactSha256)
        throw std::runtime_error("native artifact SHA-256 does not match the explicit expectation");
    const auto nativeArtifact = parseExactJson(artifactSnapshot, "native artifact");

    const auto executableFile = File::getSpecialLocation(File::currentExecutableFile);
    const auto executableAtStart = readImmutableSnapshot(
        executableFile, 256ll * 1024ll * 1024ll, "benchmark executable");

    strukture::pulsenet::PulseNetNativeModel model;
    const auto loadResult = model.loadFromJson(nativeArtifact);
    if (loadResult.failed())
        throw std::runtime_error(
            ("native artifact load failed: " + loadResult.getErrorMessage()).toStdString());
    if (model.getInputDim() != kFeatureCount)
        throw std::runtime_error("native artifact must use the canonical seven-feature input");
    validateCandidateGate(candidateGate, artifactSnapshot, model);

    model.reset();
    const auto coldFeatures = syntheticFeatures(0);
    const auto coldStart = Clock::now();
    const auto coldValues = model.processFrame(coldFeatures.data(), kFeatureCount);
    const auto coldEnd = Clock::now();
    const auto coldNanoseconds =
        std::chrono::duration_cast<std::chrono::nanoseconds>(coldEnd - coldStart).count();
    MemoryOutputStream coldOutputMaterial;
    appendOutputFrame(coldOutputMaterial, 0, coldValues);

    model.reset();
    for (int index = 0; index < kWarmupFrames; ++index)
    {
        const auto frameIndex = static_cast<uint64_t>(index + 1);
        const auto features = syntheticFeatures(frameIndex);
        ignoreUnused(model.processFrame(features.data(), kFeatureCount));
    }

    std::vector<int64> latencyNanoseconds;
    latencyNanoseconds.reserve(kMeasuredFrames);
    MemoryOutputStream inputMaterial(static_cast<size_t>(kMeasuredFrames) * 36u);
    MemoryOutputStream outputMaterial(static_cast<size_t>(kMeasuredFrames) * 58u);
    for (int index = 0; index < kMeasuredFrames; ++index)
    {
        const auto frameIndex = static_cast<uint64_t>(kWarmupFrames + index + 1);
        const auto features = syntheticFeatures(frameIndex);
        appendFeatureFrame(inputMaterial, frameIndex, features);
        const auto start = Clock::now();
        const auto values = model.processFrame(features.data(), kFeatureCount);
        const auto end = Clock::now();
        latencyNanoseconds.push_back(
            std::chrono::duration_cast<std::chrono::nanoseconds>(end - start).count());
        appendOutputFrame(outputMaterial, frameIndex, values);
    }

    const auto summary = summarizeLatencies(latencyNanoseconds);
    const auto gate = evaluateGate(summary.p95Milliseconds, summary.maximumMilliseconds);
    const auto executableAtEnd = readImmutableSnapshot(
        executableFile, 256ll * 1024ll * 1024ll, "benchmark executable");
    const bool executableStable = executableAtStart.file == executableAtEnd.file
        && executableAtStart.bytes.getSize() == executableAtEnd.bytes.getSize()
        && executableAtStart.sha256 == executableAtEnd.sha256;
    const String sourceCommit(STRUKTURE_SOURCE_COMMIT);
    const bool sourceCommitBound = validCommit(sourceCommit);
    const bool gitSourceVerified = STRUKTURE_GIT_SOURCE_VERIFIED != 0;
    const bool sourceDirty = STRUKTURE_SOURCE_DIRTY != 0;
    const String sourceManifestMaterial =
        "cpp/CMakeLists.txt:" STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256 "\n"
        "cpp/juce_app/CMakeLists.txt:" STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256 "\n"
        "cpp/juce_app/tools/benchmark_pulsenet_native_latency.cpp:"
            STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256 "\n"
        "cpp/juce_app/src/analysis/PulseNetNativeModel.cpp:"
            STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256 "\n"
        "cpp/juce_app/src/analysis/PulseNetNativeModel.h:"
            STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256 "\n";
    const auto sourceManifestUtf8 = sourceManifestMaterial.toUTF8();
    const auto recomputedSourceManifestSha256 = SHA256(
        sourceManifestUtf8.getAddress(),
        static_cast<size_t>(sourceManifestUtf8.sizeInBytes() - 1)).toHexString().toLowerCase();
    const String embeddedSourceManifestSha256(
        STRUKTURE_NATIVE_LATENCY_SOURCE_MANIFEST_SHA256);
    const bool sourceManifestVerified = validSha256(embeddedSourceManifestSha256)
        && validSha256(STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256)
        && validSha256(STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256)
        && validSha256(STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256)
        && validSha256(STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256)
        && validSha256(STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256)
        && embeddedSourceManifestSha256 == recomputedSourceManifestSha256;
    Array<var> sourceManifestFiles;
    sourceManifestFiles.add(makeObj({
        { "path", "cpp/CMakeLists.txt" },
        { "sha256", STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256 },
    }));
    sourceManifestFiles.add(makeObj({
        { "path", "cpp/juce_app/CMakeLists.txt" },
        { "sha256", STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256 },
    }));
    sourceManifestFiles.add(makeObj({
        { "path", "cpp/juce_app/tools/benchmark_pulsenet_native_latency.cpp" },
        { "sha256", STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256 },
    }));
    sourceManifestFiles.add(makeObj({
        { "path", "cpp/juce_app/src/analysis/PulseNetNativeModel.cpp" },
        { "sha256", STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256 },
    }));
    sourceManifestFiles.add(makeObj({
        { "path", "cpp/juce_app/src/analysis/PulseNetNativeModel.h" },
        { "sha256", STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256 },
    }));
    const bool screeningProvenanceAccepted = sourceCommitBound && gitSourceVerified && ! sourceDirty
        && sourceManifestVerified && executableStable;
    const bool screeningAccepted = gate.passed && screeningProvenanceAccepted;
#if defined(_WIN32)
    constexpr bool parentDirectoryFsync = false;
    constexpr const char* publicationDurability =
        "MoveFileExW_no_replace_with_MOVEFILE_WRITE_THROUGH";
#else
    constexpr bool parentDirectoryFsync = true;
    constexpr const char* publicationDurability =
        "fsync_private_staging_linkat_no_replace_unlinkat_parent_fsync";
#endif

    const auto report = makeObj({
        { "schema", kReportSchema },
        { "generatedAt", Time::getCurrentTime().toISO8601(true) },
        { "status", screeningAccepted ? "passed" : (gate.passed ? "invalid_provenance" : "failed_gate") },
        { "screeningAccepted", screeningAccepted },
        { "promotionAuthority", false },
        { "requiresIndependentFreezeBinding", true },
        { "authority", makeObj({
            { "classification", "newly_adopted_native_computational_screening_gate" },
            { "newlyAdopted", true },
            { "legacyAuthority", false },
            { "qualityValidationAuthority", false },
            { "promotionAuthority", false },
            { "requiresIndependentFreezeBinding", true },
            { "qualityOrFinalDatasetUsed", false },
            { "scope", "synthetic_native_process_frame_computation_only" },
        }) },
        { "source", makeObj({
            { "commit", sourceCommit },
            { "commitBound", sourceCommitBound },
            { "gitStatusVerified", gitSourceVerified },
            { "dirty", sourceDirty },
            { "manifest", makeObj({
                { "schema", "strukture.pulsenet.native_latency_source_manifest.v1" },
                { "captureScope", "cmake_configure_time_exact_source_bytes_embedded_at_build" },
                { "expectedCommit", sourceCommit },
                { "sha256", embeddedSourceManifestSha256 },
                { "recomputedEmbeddedSha256", recomputedSourceManifestSha256 },
                { "verified", sourceManifestVerified },
                { "files", var(sourceManifestFiles) },
            }) },
        }) },
        { "build", makeObj({
            { "configuration", buildConfiguration },
            { "compilerId", STRUKTURE_CXX_COMPILER_ID },
            { "compilerVersion", STRUKTURE_CXX_COMPILER_VERSION },
            { "juceVersion", SystemStats::getJUCEVersion() },
        }) },
        { "platform", makeObj({
            { "operatingSystem", SystemStats::getOperatingSystemName() },
            { "architecture", architectureName() },
            { "operatingSystem64Bit", SystemStats::isOperatingSystem64Bit() },
            { "cpuVendor", SystemStats::getCpuVendor() },
            { "cpuModel", SystemStats::getCpuModel() },
            { "logicalCpuCount", SystemStats::getNumCpus() },
            { "physicalCpuCount", SystemStats::getNumPhysicalCpus() },
            { "cpuSpeedMegahertz", SystemStats::getCpuSpeedInMegahertz() },
        }) },
        { "runtime", makeObj({
            { "timer", "std::chrono::steady_clock" },
            { "timerIsSteady", Clock::is_steady },
            { "timerPeriodNumerator", static_cast<int64>(Clock::period::num) },
            { "timerPeriodDenominator", static_cast<int64>(Clock::period::den) },
            { "singleThreaded", true },
        }) },
        { "executable", makeObj({
            { "path", executableAtStart.file.getFullPathName() },
            { "bytes", static_cast<int64>(executableAtStart.bytes.getSize()) },
            { "sha256", executableAtStart.sha256 },
            { "stableThroughMeasurement", executableStable },
        }) },
        { "candidateGate", makeObj({
            { "path", candidateGateSnapshot.file.getFullPathName() },
            { "bytes", static_cast<int64>(candidateGateSnapshot.bytes.getSize()) },
            { "sha256", candidateGateSnapshot.sha256 },
            { "expectedSha256", options.expectedCandidateGateSha256 },
            { "schema", property(candidateGate, "schema") },
            { "modelVersion", property(candidateGate, "modelVersion") },
            { "nativeArtifactPath", property(candidateGate, "nativeArtifactPath") },
            { "nativeArtifactSha256", property(candidateGate, "nativeArtifactSha256") },
            { "candidateTrainingOnly", property(candidateGate, "candidateTrainingOnly") },
            { "trainingArtifactReady", property(candidateGate, "trainingArtifactReady") },
            { "promotionAuthorized", property(candidateGate, "promotionAuthorized") },
            { "immutableNoFollowSnapshotBound", true },
        }) },
        { "nativeArtifact", makeObj({
            { "path", artifactSnapshot.file.getFullPathName() },
            { "bytes", static_cast<int64>(artifactSnapshot.bytes.getSize()) },
            { "sha256", artifactSnapshot.sha256 },
            { "expectedSha256", options.expectedNativeArtifactSha256 },
            { "loadedFromExactHashedBuffer", true },
            { "immutableNoFollowSnapshotBound", true },
        }) },
        { "model", makeObj({
            { "modelId", model.getModelId() },
            { "modelVersion", model.getModelVersion() },
            { "inputDim", model.getInputDim() },
            { "hiddenDim", model.getHiddenDim() },
            { "outputDim", model.getOutputDim() },
        }) },
        { "workload", makeObj({
            { "processPath", "strukture::pulsenet::PulseNetNativeModel::processFrame(const float*, int)" },
            { "featureCount", kFeatureCount },
            { "featureGenerator", kGeneratorId },
            { "coldFirstFrameCount", 1 },
            { "warmupFrames", kWarmupFrames },
            { "measuredSteadyStateFrames", kMeasuredFrames },
            { "syntheticInputOnly", true },
            { "qualityOrFinalDatasetRead", false },
        }) },
        { "digests", makeObj({
            { "encoding", "frame-index-u64be_then_ieee754-f32be_and_event-u8" },
            { "floatContract", makeObj({
                { "isIec559", std::numeric_limits<float>::is_iec559 },
                { "radix", std::numeric_limits<float>::radix },
                { "digits", std::numeric_limits<float>::digits },
                { "bytes", static_cast<int>(sizeof(float)) },
                { "supported", kFloatDigestContractSupported },
            }) },
            { "syntheticMeasuredInputSha256", sha256Of(inputMaterial) },
            { "coldFirstFrameOutputSha256", sha256Of(coldOutputMaterial) },
            { "measuredSteadyStateOutputSha256", sha256Of(outputMaterial) },
            { "measuredOutputScope", "all_returned_scores_envelopes_and_event_booleans" },
        }) },
        { "latencyMilliseconds", makeObj({
            { "coldFirstFrame", static_cast<double>(coldNanoseconds) / 1000000.0 },
            { "steadyState", makeObj({
                { "percentileMethod", "nearest_rank" },
                { "p50", summary.p50Milliseconds },
                { "p95", summary.p95Milliseconds },
                { "p99", summary.p99Milliseconds },
                { "maximum", summary.maximumMilliseconds },
                { "mean", summary.meanMilliseconds },
            }) },
        }) },
        { "screeningGate", makeObj({
            { "gateId", kGateId },
            { "newlyAdopted", true },
            { "legacyAuthority", false },
            { "p95", makeObj({
                { "comparator", "less_than_or_equal" },
                { "limitMilliseconds", kP95LimitMilliseconds },
                { "observedMilliseconds", summary.p95Milliseconds },
                { "passed", gate.p95Passed },
            }) },
            { "maximumSteadyState", makeObj({
                { "comparator", "strict_less_than" },
                { "limitMilliseconds", kMaximumLimitMilliseconds },
                { "observedMilliseconds", summary.maximumMilliseconds },
                { "passed", gate.maximumPassed },
            }) },
            { "passed", gate.passed },
        }) },
        { "publication", makeObj({
            { "finalPath", options.out.getFullPathName() },
            { "stagingPath", reportStagingFile(options.out).getFullPathName() },
            { "stagingPrivateAndExclusive", true },
            { "atomicNoReplaceInstall", true },
            { "deterministicOrphanPolicy", "reject_without_mutation" },
            { "parentDirectoryFsync", parentDirectoryFsync },
            { "durabilityContract", publicationDurability },
        }) },
        { "provenance", makeObj({
            { "sourceCommitBound", sourceCommitBound },
            { "gitStatusVerified", gitSourceVerified },
            { "sourceClean", ! sourceDirty },
            { "sourceManifestVerified", sourceManifestVerified },
            { "candidateGateSnapshotBound", true },
            { "nativeArtifactSnapshotBound", true },
            { "executableStable", executableStable },
            { "screeningProvenanceAccepted", screeningProvenanceAccepted },
        }) },
    });

    auto reportText = JSON::toString(report, true, kJsonMaximumDecimalPlaces).toStdString();
    reportText.push_back('\n');
    String writeError;
    if (! publishReportNoReplace(options.out, reportText, writeError))
        throw std::runtime_error(("report publication failed: " + writeError).toStdString());
    const auto publishedReport = readImmutableSnapshot(
        options.out, 4ll * 1024ll * 1024ll, "published report");

    std::cout << JSON::toString(makeObj({
        { "schema", "strukture.pulsenet.native_computational_latency_screening_summary.v1" },
        { "report", options.out.getFullPathName() },
        { "reportSha256", publishedReport.sha256 },
        { "screeningGatePassed", gate.passed },
        { "screeningProvenanceAccepted", screeningProvenanceAccepted },
        { "screeningAccepted", screeningAccepted },
        { "promotionAuthority", false },
        { "requiresIndependentFreezeBinding", true },
    }), true, kJsonMaximumDecimalPlaces) << "\n";

    if (! screeningProvenanceAccepted)
        return 2;
    return gate.passed ? 0 : 1;
}
} // namespace

int main(int argc, char** argv)
{
    try
    {
        if (argc == 2 && String(argv[1]) == "--self-test-contract")
            return runSelfTest();
        if (argc == 2 && (String(argv[1]) == "--help" || String(argv[1]) == "-h"))
        {
            printUsage();
            return 0;
        }
        return runBenchmark(parseOptions(argc, argv));
    }
    catch (const std::exception& error)
    {
        std::cerr << "PulseNet native latency benchmark error: " << error.what() << "\n";
        printUsage();
        return 2;
    }
}
