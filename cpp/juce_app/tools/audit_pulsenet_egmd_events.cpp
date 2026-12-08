#include "AudioFormatSupport.h"
#include "NativeRealtimeAudioAnalyzer.h"
#include "analysis/PulseNetEventMetrics.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <charconv>
#include <cmath>
#include <cstring>
#include <exception>
#include <iostream>
#include <limits>
#include <locale.h>
#include <map>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

#if JUCE_MAC || JUCE_LINUX
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

using namespace juce;

#ifndef STRUKTURE_SOURCE_COMMIT
#define STRUKTURE_SOURCE_COMMIT "unknown"
#endif

#ifndef STRUKTURE_SOURCE_DIRTY
#define STRUKTURE_SOURCE_DIRTY 1
#endif

#ifndef STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256
#define STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256 "unknown"
#endif

namespace
{
constexpr int kExpectedSmokeRenderCount = 20;
constexpr int kExpectedCalibrationRenderCount = 4;
constexpr int kExpectedFinalRenderCount = 103;
constexpr int kMaxInferenceWorkerCount = 8;
constexpr int kFrameRate = 15;
constexpr int kOnsetSignalIndex = 4;
constexpr int kDrumsSignalIndex = 6;
constexpr double kOnsetDiagnosticThreshold = 0.45;
constexpr double kDrumsDiagnosticThreshold = 0.55;
constexpr double kFrozenMinimumPrecision = 0.80;
constexpr double kFrozenMinimumRecall = 0.60;
constexpr const char* kOfficialPlanDigest =
    "bc18452e5fae03f17085dafd28026ab8b61ebe48bdc8b19bef03af7420468459";
constexpr const char* kOfficialPlanSha256 =
    "32e31254cb946e08eb8e21147fdb59786f1d01a867d931ff10f889070a99fb18";
constexpr const char* kOfficialSourceDisjointManifestId =
    "513cf5350b1fa96b5c5713a6b8c13079b057050fd6bc225a747aba514d56e429";
constexpr const char* kOfficialSourceDisjointManifestSha256 =
    "307161de31cdea7d6c551a61f9dc53c9b1b877dc479ee9a6c6304bd3d219c011";
constexpr const char* kOfficialFinalRenderIdsSha256 =
    "bb1bfea9e52ca7b419a599e343d09cd978d7e3168a340b859edc275063af6e97";
constexpr const char* kOfficialFinalSetId =
    "bd2c62e0ca756d55a775f2579ad1996d40c15c08e76c4d19e8fa9f33bdcc9ac0";
constexpr const char* kOfficialSmokeRosterProjectionSha256 =
    "3ff1ca29c8fcd03bfe136e0685f3be6020a8f478fb01e94b80dc410e6b9172b0";
constexpr const char* kOfficialValidationRosterProjectionSha256 =
    "512a0076d95285f2118f660383a277a07e546f92208c76a6b684963737c2afee";
constexpr const char* kOfficialFinalRosterProjectionSha256 =
    "88c5f3acfdb198414b0e4530c11150360cacc383c9faa1e109e48712da0b0692";
constexpr const char* kThresholdSelectionAlgorithm =
    "causal100ms_descriptiveBestF1_from_ranked_plateau_candidates_v1";
constexpr const char* kThresholdTieBreak =
    "first maximum-F1 precisionRecallCurve point; curve order is descending threshold";
constexpr const char* kCausalThresholdExtractorV2 =
    "causal_inactive_to_active_threshold_crossing_current_frame_v2";
constexpr const char* kCausalFrameExtractorV3 =
    "causal_current_frame_threshold_per_frame_v3";
constexpr const char* kCausalFrameCandidateRuleV3 =
    "one_event_per_current_frame_at_or_above_activation_threshold";
constexpr const char* kCausalThresholdSelectionAlgorithmV2 =
    "maximum_recall_subject_to_precision_and_recall_floors_then_precision_then_threshold_v1";
constexpr const char* kCausalFrameSelectionAlgorithmV3 =
    "grouped_maximin_margin_with_neighbor_plateau_then_fold_f1_then_full_f1_then_precision_then_threshold_v1";
constexpr const char* kFixedThresholdMatchingAlgorithmV1 =
    "render_local_maximum_cardinality_v1";
constexpr const char* kRobustFoldAssignmentAlgorithmV1 =
    "deterministic_greedy_kit_reference_balance_sha256_v1";
constexpr const char* kExactSampleClockFrameContractId =
    "exact_sample_clock_15hz_floor_v1";
constexpr const char* kExactSampleClockBoundaryRule =
    "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)";
constexpr double kCausalFrameSelectionMinimumPrecision = 0.82;
constexpr double kCausalFrameSelectionMinimumRecall = 0.62;
constexpr int64 kMaxModelCardBytes = 1024 * 1024;
constexpr int64 kMaxNativeArtifactBytes = 64 * 1024 * 1024;
constexpr int64 kMaxAnnotationsBytes = 128 * 1024 * 1024;

File canonicalFinalEvaluationLedgerRoot()
{
    auto home = SystemStats::getEnvironmentVariable("HOME", {});
#if JUCE_WINDOWS
    if (home.isEmpty())
        home = SystemStats::getEnvironmentVariable("USERPROFILE", {});
#endif
    if (home.isEmpty() || ! File::isAbsolutePath(home))
        throw std::runtime_error(
            "current user home is unavailable for canonical final ledger");
    return File(home).getChildFile("StruKtureAudioLearning")
                     .getChildFile("evaluations")
                     .getChildFile("pulsenet")
                     .getChildFile("final-set-ledger");
}
constexpr int64 kMaxReceiptBytes = 1024 * 1024;
constexpr int64 kMaxCycleContractBytes = 4 * 1024 * 1024;
constexpr int64 kMaxAudioBytes = 128 * 1024 * 1024;

enum class EvaluationPhase
{
    smoke,
    calibration,
    finalEvaluation,
};

enum class EventExtractionMode
{
    strictPlateauV1,
    causalThresholdV2,
    causalFrameV3,
};

struct EventExtractionPolicy
{
    EventExtractionMode mode = EventExtractionMode::strictPlateauV1;
    double onsetActivationThreshold = kOnsetDiagnosticThreshold;
    double drumsActivationThreshold = kDrumsDiagnosticThreshold;
    double releaseRatio = 1.0;
};

struct Args
{
    EvaluationPhase phase = EvaluationPhase::smoke;
    File modelCard;
    String expectedModelCardSha256;
    String expectedNativeArtifactSha256;
    File annotations;
    String expectedAnnotationsSha256;
    File conversionReceipt;
    String expectedConversionReceiptSha256;
    File freezeContract;
    String expectedFreezeContractSha256;
    File finalReservation;
    String expectedFinalReservationSha256;
    File finalConsumption;
    String expectedFinalConsumptionSha256;
    File finalOutcome;
    String expectedFinalOutcomeSha256;
    File out;
    EventExtractionPolicy eventExtraction;
    bool onsetThresholdProvided = false;
    bool drumsThresholdProvided = false;
    bool releaseRatioProvided = false;
};

struct Snapshot
{
    File file;
    String sha256;
    int64 bytes = 0;
    Time modificationTime;
    MemoryBlock data;
};

struct CycleControl
{
    bool qualityThresholdsFrozen = false;
    double onsetThreshold = kOnsetDiagnosticThreshold;
    double drumsThreshold = kDrumsDiagnosticThreshold;
    double onsetMinimumPrecision = 0.0;
    double onsetMinimumRecall = 0.0;
    double drumsMinimumPrecision = 0.0;
    double drumsMinimumRecall = 0.0;
    String freezeId;
    String thresholdProfileId;
    String selectionDigest;
    String finalSetId;
    String reservationId;
    File consumptionMarker;
    Snapshot freezeSnapshot;
    Snapshot reservationSnapshot;
    Snapshot calibrationReportSnapshot;
    Snapshot validationSelectionSnapshot;
    Snapshot consumptionMarkerSnapshot;
    Snapshot outcomeSnapshot;
    Snapshot evaluationMarkerSnapshot;
    Snapshot holdoutPlanSnapshot;
    Snapshot finalMaterializationSnapshot;
    Snapshot nativeArtifactSnapshot;
    var freeze;
    var reservation;
    var outcome;
    var holdoutPlan;
    var finalMaterialization;
    double releaseRatio = 1.0;
    bool causalV2 = false;
    EventExtractionMode eventExtractionMode = EventExtractionMode::strictPlateauV1;
    String materializedFinalSetId;
    String consumptionId;
    String evaluationId;
    File evaluationMarker;
};

void publishCausalEvaluationConsumption(const Args& args,
                                        CycleControl& cycle,
                                        const Snapshot& executableAtStart);

struct FrameScore
{
    int64 startSample = 0;
    int64 endSample = 0;
    double eventTimeSec = 0.0;
    double availabilitySec = 0.0;
    double onset = 0.0;
    double drumsLikelihood = 0.0;
};

struct RenderInput
{
    String renderId;
    String sourceGroupId;
    String semanticDigest;
    File wav;
    String relativePath;
    String sha256;
    int64 bytes = 0;
    int64 frameCount = 0;
    double sampleRate = 0.0;
    int channels = 0;
    int bitsPerSample = 0;
    int64 positiveHitCount = 0;
    int64 simultaneousEventCount = 0;
    std::vector<strukture::pulsenet::EventReference> metricReferences;
};

struct RenderInference
{
    std::vector<FrameScore> frames;
    std::vector<strukture::pulsenet::EventCandidate> onsetCandidates;
    std::vector<strukture::pulsenet::EventCandidate> drumsCandidates;
    String seriesDigest;
};

struct ValidatedInputs
{
    var annotations;
    var receipt;
    var modelCard;
    var selectionContract;
    String modelId;
    String modelVersion;
    String evaluationRole;
    String selectionDigest;
    String finalSetId;
    String rosterProjectionSha256;
    int expectedRenderCount = 0;
    Snapshot nativeArtifact;
    std::vector<Snapshot> nestedSources;
    std::vector<RenderInput> renders;
};

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto object = new DynamicObject();
    for (const auto& prop : props)
        object->setProperty(prop.first, prop.second);
    return object;
}

var getObjProp(const var& value, const Identifier& key)
{
    if (auto* object = value.getDynamicObject())
        return object->getProperty(key);
    return {};
}

void require(bool condition, const String& message);
void requireNoSymlinkChain(const File& file, const String& description);
bool validSha256(const String& value);
void runCausalEventExtractionSelfTest();
void runCausalFrameEventExtractionSelfTest();
void runCausalFinalProfileSelfTest();

bool exactFalse(const var& object, const Identifier& key)
{
    const auto value = getObjProp(object, key);
    return value.isBool() && ! static_cast<bool>(value);
}

bool exactTrue(const var& object, const Identifier& key)
{
    const auto value = getObjProp(object, key);
    return value.isBool() && static_cast<bool>(value);
}

int64 exactInt64(const var& value, const String& description)
{
    require(value.isInt() || value.isInt64(), description + " must be an integer");
    return value.isInt64() ? static_cast<int64>(value) : static_cast<int>(value);
}

double finiteNumber(const var& value, const String& description)
{
    require(value.isInt() || value.isInt64() || value.isDouble(), description + " must be a number");
    const auto number = static_cast<double>(value);
    require(std::isfinite(number), description + " must be finite");
    return number;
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
        keys.reserve(static_cast<size_t>(properties.size()));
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
    const auto material = canonical.toUTF8();
    return SHA256(material.getAddress(), static_cast<size_t>(material.sizeInBytes() - 1))
        .toHexString().toLowerCase();
}

var rosterAssetProjection(const var& value, const String& description)
{
    require(value.isObject(), description + " binding is missing");
    const auto relativePath = getObjProp(value, "relativePath").toString();
    const auto byteCount = exactInt64(getObjProp(value, "byteCount"),
                                      description + " byteCount");
    const auto sha256 = getObjProp(value, "sha256").toString().trim().toLowerCase();
    require(relativePath.isNotEmpty() && ! File::isAbsolutePath(relativePath)
                && ! relativePath.startsWith("../") && relativePath != ".."
                && ! relativePath.contains("/../") && byteCount > 0 && validSha256(sha256),
            description + " normalized projection is invalid");
    return var(makeObj({
        { "relativePath", relativePath },
        { "byteCount", byteCount },
        { "sha256", sha256 },
    }).get());
}

String rosterProjectionDigest(const Array<var>& rows, EvaluationPhase phase)
{
    std::vector<std::pair<String, var>> projected;
    projected.reserve(static_cast<size_t>(rows.size()));
    for (int index = 0; index < rows.size(); ++index)
    {
        const auto& row = rows.getReference(index);
        require(row.isObject(), "roster projection row must be an object");
        const auto performanceId = getObjProp(row, "performanceId").toString();
        const auto sourceGroupId = getObjProp(row, "sourceGroupId").toString();
        const auto renderId = getObjProp(row, "renderId").toString();
        const auto kitName = getObjProp(row, "kitName").toString();
        const auto split = phase == EvaluationPhase::smoke
            ? getObjProp(getObjProp(row, "publisherMetadata"), "split").toString()
            : getObjProp(row, "split").toString();
        require(performanceId.isNotEmpty() && sourceGroupId.isNotEmpty()
                    && renderId.isNotEmpty() && kitName.isNotEmpty()
                    && split == (phase == EvaluationPhase::calibration ? "validation" : "test"),
                "roster projection identity/split is invalid");
        projected.emplace_back(renderId, var(makeObj({
            { "performanceId", performanceId },
            { "sourceGroupId", sourceGroupId },
            { "renderId", renderId },
            { "kitName", kitName },
            { "split", split },
            { "audio", rosterAssetProjection(getObjProp(row, "audio"), "roster audio") },
            { "midi", rosterAssetProjection(getObjProp(row, "midi"), "roster MIDI") },
        }).get()));
    }
    std::sort(projected.begin(), projected.end(), [] (const auto& left, const auto& right) {
        return left.first < right.first;
    });
    for (size_t index = 1; index < projected.size(); ++index)
        require(projected[index - 1].first != projected[index].first,
                "roster projection render IDs must be unique");
    Array<var> canonicalRows;
    for (const auto& row : projected) canonicalRows.add(row.second);
    return canonicalDigest(var(canonicalRows));
}

var withoutProperty(const var& value, const Identifier& excluded)
{
    auto copy = new DynamicObject();
    auto* object = value.getDynamicObject();
    require(object != nullptr, "digest scope must be a JSON object");
    const auto& properties = object->getProperties();
    for (int index = 0; index < properties.size(); ++index)
    {
        const auto name = properties.getName(index);
        if (name != excluded)
            copy->setProperty(name, properties.getValueAt(index));
    }
    return var(copy);
}

void rejectForbiddenKeys(const var& value)
{
    static const std::set<String> forbidden {
        "positiveLabels", "negativeLabels", "trusted", "approved", "reviewed", "trainingReady",
    };
    if (auto* object = value.getDynamicObject())
    {
        const auto& properties = object->getProperties();
        for (int index = 0; index < properties.size(); ++index)
        {
            const auto name = properties.getName(index).toString();
            require(forbidden.count(name) == 0, "forbidden label/review key: " + name);
            rejectForbiddenKeys(properties.getValueAt(index));
        }
    }
    else if (auto* array = value.getArray())
    {
        for (const auto& item : *array) rejectForbiddenKeys(item);
    }
}

bool validSha256(const String& value)
{
    const auto normalized = value.trim().toLowerCase();
    return normalized.length() == 64 && normalized.containsOnly("0123456789abcdef");
}

bool exactDoubleBits(double lhs, double rhs)
{
    std::array<unsigned char, sizeof(double)> lhsBits {};
    std::array<unsigned char, sizeof(double)> rhsBits {};
    std::memcpy(lhsBits.data(), &lhs, sizeof(double));
    std::memcpy(rhsBits.data(), &rhs, sizeof(double));
    return lhsBits == rhsBits;
}

EvaluationPhase parsePhase(const String& value)
{
    if (value == "smoke") return EvaluationPhase::smoke;
    if (value == "calibration") return EvaluationPhase::calibration;
    if (value == "final") return EvaluationPhase::finalEvaluation;
    throw std::runtime_error("--phase must be smoke, calibration, or final");
}

EventExtractionMode parseEventExtractionMode(const String& value)
{
    if (value == "strict-plateau-v1") return EventExtractionMode::strictPlateauV1;
    if (value == "causal-threshold-v2") return EventExtractionMode::causalThresholdV2;
    if (value == "causal-frame-v3") return EventExtractionMode::causalFrameV3;
    throw std::runtime_error(
        "--event-extraction must be strict-plateau-v1, causal-threshold-v2, or causal-frame-v3");
}

String eventExtractionName(EventExtractionMode mode)
{
    if (mode == EventExtractionMode::causalThresholdV2) return "causal-threshold-v2";
    if (mode == EventExtractionMode::causalFrameV3) return "causal-frame-v3";
    return "strict-plateau-v1";
}

double parseFiniteArgument(const String& value, const String& description)
{
    const auto text = value.trim().toStdString();
    require(! text.empty(), description + " is missing");
    char* end = nullptr;
    errno = 0;
#if JUCE_WINDOWS
    static _locale_t cLocale = _create_locale(LC_ALL, "C");
    require(cLocale != nullptr, "cannot create C locale for numeric arguments");
    const auto parsed = _strtod_l(text.c_str(), &end, cLocale);
#else
    static locale_t cLocale = newlocale(LC_ALL_MASK, "C", nullptr);
    require(cLocale != nullptr, "cannot create C locale for numeric arguments");
    const auto parsed = strtod_l(text.c_str(), &end, cLocale);
#endif
    require(errno != ERANGE && end == text.c_str() + text.size()
                && std::isfinite(parsed),
            description + " must be a finite decimal number");
    return parsed;
}

String phaseName(EvaluationPhase phase)
{
    if (phase == EvaluationPhase::calibration) return "calibration";
    if (phase == EvaluationPhase::finalEvaluation) return "final";
    return "smoke";
}

int expectedRenderCount(EvaluationPhase phase)
{
    if (phase == EvaluationPhase::calibration) return kExpectedCalibrationRenderCount;
    if (phase == EvaluationPhase::finalEvaluation) return kExpectedFinalRenderCount;
    return kExpectedSmokeRenderCount;
}

Args parseArgs(int argc, char** argv)
{
    Args args;
    for (int index = 1; index < argc; ++index)
    {
        const String key(argv[index]);
        const auto next = [&]() -> String {
            if (index + 1 >= argc)
                return {};
            return String(argv[++index]);
        };
        if (key == "--phase") args.phase = parsePhase(next().trim().toLowerCase());
        else if (key == "--model-card") args.modelCard = File(next());
        else if (key == "--expected-model-card-sha256") args.expectedModelCardSha256 = next().trim().toLowerCase();
        else if (key == "--expected-native-artifact-sha256") args.expectedNativeArtifactSha256 = next().trim().toLowerCase();
        else if (key == "--annotations") args.annotations = File(next());
        else if (key == "--expected-annotations-sha256") args.expectedAnnotationsSha256 = next().trim().toLowerCase();
        else if (key == "--conversion-receipt") args.conversionReceipt = File(next());
        else if (key == "--expected-conversion-receipt-sha256") args.expectedConversionReceiptSha256 = next().trim().toLowerCase();
        else if (key == "--freeze-contract") args.freezeContract = File(next());
        else if (key == "--expected-freeze-contract-sha256") args.expectedFreezeContractSha256 = next().trim().toLowerCase();
        else if (key == "--final-reservation") args.finalReservation = File(next());
        else if (key == "--expected-final-reservation-sha256") args.expectedFinalReservationSha256 = next().trim().toLowerCase();
        else if (key == "--final-consumption") args.finalConsumption = File(next());
        else if (key == "--expected-final-consumption-sha256") args.expectedFinalConsumptionSha256 = next().trim().toLowerCase();
        else if (key == "--final-outcome") args.finalOutcome = File(next());
        else if (key == "--expected-final-outcome-sha256") args.expectedFinalOutcomeSha256 = next().trim().toLowerCase();
        else if (key == "--event-extraction")
            args.eventExtraction.mode = parseEventExtractionMode(next().trim().toLowerCase());
        else if (key == "--onset-activation-threshold")
        {
            args.eventExtraction.onsetActivationThreshold = parseFiniteArgument(
                next(), "--onset-activation-threshold");
            args.onsetThresholdProvided = true;
        }
        else if (key == "--drums-activation-threshold")
        {
            args.eventExtraction.drumsActivationThreshold = parseFiniteArgument(
                next(), "--drums-activation-threshold");
            args.drumsThresholdProvided = true;
        }
        else if (key == "--release-ratio")
        {
            args.eventExtraction.releaseRatio = parseFiniteArgument(next(), "--release-ratio");
            args.releaseRatioProvided = true;
        }
        else if (key == "--out") args.out = File(next());
        else throw std::runtime_error("unknown argument: " + key.toStdString());
    }
    return args;
}

void validateEventExtractionPolicy(const Args& args)
{
    const auto& policy = args.eventExtraction;
    if (policy.mode == EventExtractionMode::strictPlateauV1)
    {
        require(! args.onsetThresholdProvided && ! args.drumsThresholdProvided
                    && ! args.releaseRatioProvided,
                "strict-plateau-v1 rejects causal threshold/release arguments");
        return;
    }
    require(args.onsetThresholdProvided && args.drumsThresholdProvided
                && args.releaseRatioProvided,
            eventExtractionName(policy.mode)
                + " requires both activation thresholds and --release-ratio");
    require(policy.onsetActivationThreshold > 0.0
                && policy.onsetActivationThreshold <= 1.0
                && policy.drumsActivationThreshold > 0.0
                && policy.drumsActivationThreshold <= 1.0,
            "causal activation thresholds must be finite in (0,1]");
    require(policy.releaseRatio > 0.0 && policy.releaseRatio <= 1.0,
            "--release-ratio must be finite in (0,1]");
    if (policy.mode == EventExtractionMode::causalFrameV3)
        require(exactDoubleBits(policy.releaseRatio, 1.0),
                "causal-frame-v3 requires --release-ratio 1.0");
}

void require(bool condition, const String& message)
{
    if (! condition)
        throw std::runtime_error(message.toStdString());
}

Snapshot snapshotFile(const File& file, int64 maximumBytes, const String& description)
{
    require(file.existsAsFile(), description + " does not exist");
    require(! file.isSymbolicLink(), description + " must not be a symbolic link");
    const auto bytes = file.getSize();
    require(bytes > 0 && bytes <= maximumBytes, description + " byte count is outside the fixed bound");
    MemoryBlock data;
    require(file.loadFileAsData(data), "cannot read " + description);
    require(static_cast<int64>(data.getSize()) == bytes, description + " changed while read");
    return { file, SHA256(data).toHexString().toLowerCase(), bytes, file.getLastModificationTime(), std::move(data) };
}

Snapshot snapshotIdentityFile(const File& file, int64 expectedBytes, const String& description)
{
    require(file.existsAsFile(), description + " does not exist");
    requireNoSymlinkChain(file, description);
    require(file.getSize() == expectedBytes && expectedBytes > 0,
            description + " byte count differs from binding");
    return { file, SHA256(file).toHexString().toLowerCase(), expectedBytes,
             file.getLastModificationTime(), {} };
}

class StrictJsonSyntax
{
public:
    StrictJsonSyntax(const MemoryBlock& bytes, String label)
        : data(static_cast<const char*>(bytes.getData()), bytes.getSize()), description(std::move(label)) {}

    void validate()
    {
        value(0);
        whitespace();
        require(position == data.size(), description + " has trailing JSON bytes");
    }

private:
    void whitespace()
    {
        while (position < data.size()
               && (data[position] == ' ' || data[position] == '\t'
                   || data[position] == '\r' || data[position] == '\n'))
            ++position;
    }

    void value(int depth)
    {
        require(depth <= 128, description + " JSON nesting exceeds 128");
        whitespace();
        require(position < data.size(), description + " has truncated JSON");
        const char token = data[position];
        if (token == '{') object(depth + 1);
        else if (token == '[') array(depth + 1);
        else if (token == '"') stringToken();
        else if (token == '-' || (token >= '0' && token <= '9')) number();
        else if (data.compare(position, 4, "true") == 0) position += 4;
        else if (data.compare(position, 5, "false") == 0) position += 5;
        else if (data.compare(position, 4, "null") == 0) position += 4;
        else require(false, description + " contains an invalid JSON token");
    }

    String stringToken()
    {
        const auto start = position++;
        while (position < data.size())
        {
            const auto byte = static_cast<unsigned char>(data[position++]);
            if (byte == '"')
            {
                const auto raw = String::fromUTF8(data.data() + start,
                                                  static_cast<int>(position - start));
                const auto decoded = JSON::fromString(raw);
                require(decoded.isString(), description + " contains an invalid JSON string");
                return decoded.toString();
            }
            require(byte >= 0x20, description + " contains a control byte in a JSON string");
            if (byte != '\\') continue;
            require(position < data.size(), description + " has a truncated JSON escape");
            const char escaped = data[position++];
            require(std::strchr("\"\\/bfnrtu", escaped) != nullptr,
                    description + " contains an invalid JSON escape");
            if (escaped == 'u')
            {
                require(position + 4 <= data.size(), description + " has a truncated Unicode escape");
                for (int index = 0; index < 4; ++index)
                {
                    const char hex = data[position++];
                    require((hex >= '0' && hex <= '9') || (hex >= 'a' && hex <= 'f')
                                || (hex >= 'A' && hex <= 'F'),
                            description + " contains an invalid Unicode escape");
                }
            }
        }
        require(false, description + " has an unterminated JSON string");
        return {};
    }

    void number()
    {
        if (data[position] == '-') ++position;
        require(position < data.size(), description + " has a truncated JSON number");
        if (data[position] == '0')
        {
            ++position;
            require(position >= data.size() || data[position] < '0' || data[position] > '9',
                    description + " JSON number has a leading zero");
        }
        else
        {
            require(data[position] >= '1' && data[position] <= '9',
                    description + " JSON number has an invalid integer part");
            while (position < data.size() && data[position] >= '0' && data[position] <= '9') ++position;
        }
        if (position < data.size() && data[position] == '.')
        {
            ++position;
            require(position < data.size() && data[position] >= '0' && data[position] <= '9',
                    description + " JSON number has an invalid fraction");
            while (position < data.size() && data[position] >= '0' && data[position] <= '9') ++position;
        }
        if (position < data.size() && (data[position] == 'e' || data[position] == 'E'))
        {
            ++position;
            if (position < data.size() && (data[position] == '+' || data[position] == '-')) ++position;
            require(position < data.size() && data[position] >= '0' && data[position] <= '9',
                    description + " JSON number has an invalid exponent");
            while (position < data.size() && data[position] >= '0' && data[position] <= '9') ++position;
        }
    }

    void object(int depth)
    {
        ++position;
        whitespace();
        if (position < data.size() && data[position] == '}') { ++position; return; }
        std::set<String> keys;
        while (true)
        {
            whitespace();
            require(position < data.size() && data[position] == '"',
                    description + " JSON object key must be a string");
            const auto key = stringToken();
            require(keys.insert(key).second, description + " contains duplicate JSON key " + key);
            whitespace();
            require(position < data.size() && data[position++] == ':',
                    description + " JSON object is missing ':'");
            value(depth);
            whitespace();
            require(position < data.size(), description + " has a truncated JSON object");
            const char separator = data[position++];
            if (separator == '}') return;
            require(separator == ',', description + " JSON object is missing ','");
        }
    }

    void array(int depth)
    {
        ++position;
        whitespace();
        if (position < data.size() && data[position] == ']') { ++position; return; }
        while (true)
        {
            value(depth);
            whitespace();
            require(position < data.size(), description + " has a truncated JSON array");
            const char separator = data[position++];
            if (separator == ']') return;
            require(separator == ',', description + " JSON array is missing ','");
        }
    }

    std::string data;
    String description;
    size_t position = 0;
};

String makeJuceLosslessNumericInput(const MemoryBlock& bytes, const String& description)
{
    const std::string input(static_cast<const char*>(bytes.getData()), bytes.getSize());
    std::string normalized;
    normalized.reserve(input.size());
    bool inString = false;
    bool escaped = false;
    size_t position = 0;
    const auto isDigit = [] (char value) { return value >= '0' && value <= '9'; };

    while (position < input.size())
    {
        const auto byte = input[position];
        if (inString)
        {
            normalized.push_back(byte);
            ++position;
            if (escaped) escaped = false;
            else if (byte == '\\') escaped = true;
            else if (byte == '"') inString = false;
            continue;
        }
        if (byte == '"')
        {
            inString = true;
            normalized.push_back(byte);
            ++position;
            continue;
        }
        if (byte != '-' && ! isDigit(byte))
        {
            normalized.push_back(byte);
            ++position;
            continue;
        }

        const auto start = position;
        if (input[position] == '-') ++position;
        while (position < input.size() && isDigit(input[position])) ++position;
        bool floatingPoint = false;
        if (position < input.size() && input[position] == '.')
        {
            floatingPoint = true;
            ++position;
            while (position < input.size() && isDigit(input[position])) ++position;
        }
        if (position < input.size() && (input[position] == 'e' || input[position] == 'E'))
        {
            floatingPoint = true;
            ++position;
            if (position < input.size() && (input[position] == '+' || input[position] == '-'))
                ++position;
            while (position < input.size() && isDigit(input[position])) ++position;
        }
        if (! floatingPoint)
        {
            normalized.append(input.data() + start, position - start);
            continue;
        }

        const std::string tokenInput(input.data() + start, position - start);
        char* parsedEnd = nullptr;
#if JUCE_WINDOWS
        static _locale_t cLocale = _create_locale(LC_ALL, "C");
        require(cLocale != nullptr, "cannot create C locale for JSON numbers");
        errno = 0;
        const auto value = _strtod_l(tokenInput.c_str(), &parsedEnd, cLocale);
#else
        static locale_t cLocale = newlocale(LC_ALL_MASK, "C", nullptr);
        require(cLocale != nullptr, "cannot create C locale for JSON numbers");
        errno = 0;
        const auto value = strtod_l(tokenInput.c_str(), &parsedEnd, cLocale);
#endif
        require(errno != ERANGE && parsedEnd == tokenInput.c_str() + tokenInput.size()
                    && std::isfinite(value),
                description + " contains a floating-point value that cannot be preserved");
        std::array<char, 64> buffer {};
        const auto serialized = std::to_chars(
            buffer.data(), buffer.data() + buffer.size(), value,
            std::chars_format::scientific, std::numeric_limits<double>::max_digits10 - 1);
        require(serialized.ec == std::errc {},
                description + " floating-point normalization failed");
        const auto tokenBytes = static_cast<size_t>(serialized.ptr - buffer.data());
        const auto token = String::fromUTF8(buffer.data(), static_cast<int>(tokenBytes));
        auto tokenCursor = token.getCharPointer();
        const auto reparsed = CharacterFunctions::readDoubleValue(tokenCursor);
        std::array<unsigned char, sizeof(double)> valueBits {};
        std::array<unsigned char, sizeof(double)> reparsedBits {};
        std::memcpy(valueBits.data(), &value, sizeof(double));
        std::memcpy(reparsedBits.data(), &reparsed, sizeof(double));
        require(valueBits == reparsedBits && tokenCursor.isEmpty(),
                description + " contains a floating-point value JUCE cannot preserve");
        normalized.append(buffer.data(), tokenBytes);
    }

    require(! inString && ! escaped, description + " has a truncated JSON string");
    return String::fromUTF8(normalized.data(), static_cast<int>(normalized.size()));
}

var parseSnapshotJson(const Snapshot& snapshot, const String& description)
{
    StrictJsonSyntax(snapshot.data, description).validate();
    // JUCE's JSON number reader counts leading fractional zeroes against its
    // significant-digit cap. Re-express finite JSON floats in exact scientific
    // form before parsing so small metric values retain their original IEEE value.
    const auto text = makeJuceLosslessNumericInput(snapshot.data, description);
    const auto value = JSON::parse(text);
    require(value.isObject(), description + " must be a JSON object");
    return value;
}

void runContractJsonSelfTest()
{
    const std::string expected =
        R"({"f1":0.0010787486515641857,"maximum":1.7976931348623157e+308,"minimum":2.2250738585072014e-308,"negativeZero":-0.0,"recall":0.0005411255411255411,"scientific":1e-07,"text":"0.0010787486515641857","whole":100.0})";
    Snapshot snapshot;
    snapshot.bytes = static_cast<int64>(expected.size());
    snapshot.data.append(expected.data(), expected.size());
    const auto parsed = parseSnapshotJson(snapshot, "contract JSON self-test");
    require(canonicalJson(parsed)
                == String::fromUTF8(expected.data(), static_cast<int>(expected.size())),
            "contract JSON self-test changed a small metric value");
    require(canonicalDigest(parsed)
                == "9d87865dd72c13456e75ba0973f3fa0421db14e3a93dea6d78a4630f9224b53c",
            "contract JSON self-test digest differs from Python canonical JSON");

    const std::string subnormal = R"({"subnormal":4.9406564584124654e-324})";
    Snapshot subnormalSnapshot;
    subnormalSnapshot.bytes = static_cast<int64>(subnormal.size());
    subnormalSnapshot.data.append(subnormal.data(), subnormal.size());
    bool rejectedSubnormal = false;
    try
    {
        ignoreUnused(parseSnapshotJson(subnormalSnapshot, "contract JSON subnormal self-test"));
    }
    catch (const std::runtime_error&)
    {
        rejectedSubnormal = true;
    }
    require(rejectedSubnormal, "contract JSON self-test accepted a lossy subnormal");
}

void requireUnchanged(const Snapshot& before, const String& description)
{
    const auto after = snapshotFile(before.file, std::max<int64>(1, before.bytes), description);
    require(after.bytes == before.bytes && after.sha256 == before.sha256
                && after.modificationTime == before.modificationTime,
            description + " changed during evaluation");
}

void requireUnchangedIdentity(const Snapshot& before, const String& description)
{
    const auto after = snapshotIdentityFile(before.file, before.bytes, description);
    require(after.sha256 == before.sha256 && after.modificationTime == before.modificationTime,
            description + " changed during evaluation");
}

String resolveRelativePath(const File& root, const String& relative, File& resolved)
{
    const auto normalized = relative.replaceCharacter('\\', '/');
    require(normalized.isNotEmpty() && ! File::isAbsolutePath(normalized), "audio relativePath must be relative");
    require(! normalized.startsWith("../") && normalized != ".." && ! normalized.contains("/../"),
            "audio relativePath escapes the dataset root");
    resolved = root.getChildFile(normalized);
    const auto rebound = resolved.getRelativePathFrom(root).replaceCharacter('\\', '/');
    require(rebound == normalized, "audio relativePath is not canonical");
    for (File cursor = resolved; cursor != root; cursor = cursor.getParentDirectory())
    {
        require(cursor != File{} && cursor != cursor.getParentDirectory(), "audio parent chain escaped dataset root");
        require(! cursor.isSymbolicLink(), "audio path contains a symbolic link");
    }
    return normalized;
}

void requireNoSymlinkChain(const File& file, const String& description)
{
    require(File::isAbsolutePath(file.getFullPathName()), description + " path must be absolute");
    for (File cursor = file; ; cursor = cursor.getParentDirectory())
    {
        require(! cursor.isSymbolicLink(), description + " path contains a symbolic link");
        const auto parent = cursor.getParentDirectory();
        if (parent == cursor) break;
        require(parent != File{}, description + " parent chain is invalid");
    }
}

#if JUCE_MAC || JUCE_LINUX
bool sameInode(const struct stat& left, const struct stat& right)
{
    return left.st_dev == right.st_dev && left.st_ino == right.st_ino;
}

int openDirectoryNoFollow(const File& directory, const String& description)
{
    require(File::isAbsolutePath(directory.getFullPathName()), description + " must be absolute");
    int descriptor = ::open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    require(descriptor >= 0, "cannot open filesystem root for " + description);
    StringArray parts;
    parts.addTokens(directory.getFullPathName().substring(1), "/", "");
    parts.removeEmptyStrings();
    try
    {
        for (const auto& part : parts)
        {
            require(part != "." && part != ".." && ! part.containsChar('/'),
                    description + " has an unsafe path component");
            struct stat before {};
            require(::fstatat(descriptor, part.toRawUTF8(), &before, AT_SYMLINK_NOFOLLOW) == 0
                        && S_ISDIR(before.st_mode),
                    description + " path component is not a real directory");
            const int child = ::openat(descriptor, part.toRawUTF8(),
                                       O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
            require(child >= 0, "cannot open anchored directory component for " + description);
            struct stat opened {};
            if (::fstat(child, &opened) != 0 || ! sameInode(before, opened))
            {
                ::close(child);
                throw std::runtime_error((description + " directory changed while opened").toStdString());
            }
            ::close(descriptor);
            descriptor = child;
        }
        return descriptor;
    }
    catch (...)
    {
        ::close(descriptor);
        throw;
    }
}

void writeAll(int descriptor, const void* source, size_t byteCount, const String& description)
{
    auto* cursor = static_cast<const char*>(source);
    while (byteCount > 0)
    {
        const auto written = ::write(descriptor, cursor, byteCount);
        if (written < 0 && errno == EINTR) continue;
        require(written > 0, "cannot write " + description);
        cursor += written;
        byteCount -= static_cast<size_t>(written);
    }
}

class SecurePrivateDirectory
{
public:
    explicit SecurePrivateDirectory(const File& parentDirectory)
        : parentDescriptor(openDirectoryNoFollow(parentDirectory, "private-copy parent"))
    {
        try
        {
            for (int attempt = 0; attempt < 32; ++attempt)
            {
                directoryName = ".strukture-egmd-audit-" + Uuid().toString().removeCharacters("-");
                if (::mkdirat(parentDescriptor, directoryName.toRawUTF8(), 0700) == 0) break;
                if (errno != EEXIST)
                    throw std::runtime_error("cannot create secure private-copy directory");
                directoryName = {};
            }
            require(directoryName.isNotEmpty(), "cannot allocate unique private-copy directory");
            directoryDescriptor = ::openat(parentDescriptor, directoryName.toRawUTF8(),
                                           O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
            require(directoryDescriptor >= 0, "cannot open secure private-copy directory");
            struct stat pathState {}, openedState {};
            require(::fstatat(parentDescriptor, directoryName.toRawUTF8(), &pathState,
                              AT_SYMLINK_NOFOLLOW) == 0
                        && ::fstat(directoryDescriptor, &openedState) == 0
                        && sameInode(pathState, openedState) && S_ISDIR(openedState.st_mode)
                        && (openedState.st_mode & 0777) == 0700,
                    "private-copy directory identity/mode is unsafe");
            directoryIdentity = openedState;
            require(::fsync(parentDescriptor) == 0, "cannot fsync private-copy parent");
        }
        catch (...)
        {
            if (directoryDescriptor >= 0) ::close(directoryDescriptor);
            if (directoryName.isNotEmpty())
                ::unlinkat(parentDescriptor, directoryName.toRawUTF8(), AT_REMOVEDIR);
            ::fsync(parentDescriptor);
            ::close(parentDescriptor);
            parentDescriptor = -1;
            directoryDescriptor = -1;
            throw;
        }
    }

    SecurePrivateDirectory(const SecurePrivateDirectory&) = delete;
    SecurePrivateDirectory& operator=(const SecurePrivateDirectory&) = delete;

    ~SecurePrivateDirectory()
    {
        for (auto& record : records)
        {
            struct stat current {};
            if (::fstatat(directoryDescriptor, record.name.toRawUTF8(), &current,
                          AT_SYMLINK_NOFOLLOW) == 0
                && current.st_dev == record.device && current.st_ino == record.inode)
                ::unlinkat(directoryDescriptor, record.name.toRawUTF8(), 0);
            if (record.readDescriptor >= 0)
            {
                ::close(record.readDescriptor);
                record.readDescriptor = -1;
            }
        }
        if (directoryDescriptor >= 0) ::close(directoryDescriptor);
        struct stat currentDirectory {};
        if (parentDescriptor >= 0
            && ::fstatat(parentDescriptor, directoryName.toRawUTF8(), &currentDirectory,
                         AT_SYMLINK_NOFOLLOW) == 0
            && sameInode(currentDirectory, directoryIdentity))
            ::unlinkat(parentDescriptor, directoryName.toRawUTF8(), AT_REMOVEDIR);
        if (parentDescriptor >= 0)
        {
            ::fsync(parentDescriptor);
            ::close(parentDescriptor);
        }
    }

    File copyFromSnapshot(const Snapshot& source, const String& leafName, const String& description)
    {
        require(leafName.isNotEmpty() && leafName.containsOnly("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_."),
                description + " private-copy leaf is unsafe");
        require(source.bytes > 0 && static_cast<int64>(source.data.getSize()) == source.bytes,
                description + " snapshot bytes are incomplete");
        const int descriptor = ::openat(directoryDescriptor, leafName.toRawUTF8(),
                                        O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
        require(descriptor >= 0, "cannot create exclusive " + description + " private copy");
        bool open = true;
        int readDescriptor = -1;
        struct stat state {};
        bool identityKnown = false;
        try
        {
            writeAll(descriptor, source.data.getData(), source.data.getSize(), description + " private copy");
            require(::fsync(descriptor) == 0, "cannot fsync " + description + " private copy");
            require(::fstat(descriptor, &state) == 0 && S_ISREG(state.st_mode)
                        && state.st_nlink == 1 && state.st_size == source.bytes,
                    description + " private-copy identity is unsafe");
            identityKnown = true;
            require(::close(descriptor) == 0, "cannot close " + description + " private copy");
            open = false;
            readDescriptor = ::openat(directoryDescriptor, leafName.toRawUTF8(),
                                      O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
            require(readDescriptor >= 0, "cannot retain read-only " + description + " descriptor");
            struct stat readState {};
            require(::fstat(readDescriptor, &readState) == 0 && sameInode(readState, state)
                        && S_ISREG(readState.st_mode) && readState.st_size == source.bytes,
                    description + " retained descriptor differs from private-copy inode");
            require(::fsync(directoryDescriptor) == 0, "cannot fsync private-copy directory");
#if JUCE_LINUX
            const auto anchoredPath = String("/proc/self/fd/") + String(readDescriptor);
#else
            const auto anchoredPath = String("/dev/fd/") + String(readDescriptor);
#endif
            Record record { leafName, state.st_dev, state.st_ino, readDescriptor, File(anchoredPath) };
            validateRecord(record, source, description);
            records.push_back(record);
            readDescriptor = -1;
            return records.back().exposedPath;
        }
        catch (...)
        {
            if (open) ::close(descriptor);
            if (readDescriptor >= 0) ::close(readDescriptor);
            if (identityKnown)
            {
                struct stat current {};
                if (::fstatat(directoryDescriptor, leafName.toRawUTF8(), &current,
                              AT_SYMLINK_NOFOLLOW) == 0
                    && sameInode(current, state))
                    ::unlinkat(directoryDescriptor, leafName.toRawUTF8(), 0);
            }
            throw;
        }
    }

    void requireUnchangedCopy(const File& copy, const Snapshot& source, const String& description) const
    {
        const auto found = std::find_if(records.begin(), records.end(), [&copy] (const auto& record) {
            return record.exposedPath == copy;
        });
        require(found != records.end(), description + " private descriptor is not retained");
        validateRecord(*found, source, description + " revalidation");
    }

private:
    struct Record
    {
        String name;
        dev_t device;
        ino_t inode;
        int readDescriptor;
        File exposedPath;
    };

    static void validateRecord(const Record& record, const Snapshot& source, const String& description)
    {
        struct stat before {};
        require(record.readDescriptor >= 0 && ::fstat(record.readDescriptor, &before) == 0
                    && before.st_dev == record.device && before.st_ino == record.inode
                    && S_ISREG(before.st_mode) && before.st_size == source.bytes,
                description + " retained private descriptor identity is invalid");
        MemoryBlock observed(static_cast<size_t>(source.bytes), false);
        int64 offset = 0;
        while (offset < source.bytes)
        {
            const auto amount = static_cast<size_t>(std::min<int64>(source.bytes - offset, 1024 * 1024));
            const auto count = ::pread(record.readDescriptor,
                                       static_cast<char*>(observed.getData()) + offset,
                                       amount,
                                       static_cast<off_t>(offset));
            if (count < 0 && errno == EINTR) continue;
            require(count > 0, description + " retained private descriptor was truncated");
            offset += count;
        }
        struct stat after {};
        require(::fstat(record.readDescriptor, &after) == 0 && sameInode(before, after)
                    && after.st_size == source.bytes
                    && SHA256(observed).toHexString().toLowerCase() == source.sha256,
                description + " retained private descriptor bytes changed");
        auto input = record.exposedPath.createInputStream();
        require(record.exposedPath.existsAsFile() && input != nullptr && ! input->failedToOpen()
                    && input->getTotalLength() == source.bytes,
                description + " retained descriptor path is not readable by JUCE");
    }
    int parentDescriptor = -1;
    int directoryDescriptor = -1;
    String directoryName;
    struct stat directoryIdentity {};
    std::vector<Record> records;
};
#else
class SecurePrivateDirectory
{
public:
    explicit SecurePrivateDirectory(const File&) { throw std::runtime_error("secure private copies require POSIX"); }
    File copyFromSnapshot(const Snapshot&, const String&, const String&) { return {}; }
    void requireUnchangedCopy(const File&, const Snapshot&, const String&) const {}
};
#endif

File rootForBinding(const String& absolutePath, const String& relativePath)
{
    require(File::isAbsolutePath(absolutePath), "audio binding path must be absolute");
    const auto normalized = relativePath.replaceCharacter('\\', '/');
    StringArray parts;
    parts.addTokens(normalized, "/", "");
    parts.removeEmptyStrings();
    require(! parts.isEmpty() && normalized == parts.joinIntoString("/"),
            "audio relativePath must be canonical");
    File root(absolutePath);
    for (int index = 0; index < parts.size(); ++index)
        root = root.getParentDirectory();
    File rebound;
    resolveRelativePath(root, normalized, rebound);
    require(rebound.getFullPathName() == File(absolutePath).getFullPathName(),
            "audio absolute/relative bindings disagree");
    return root;
}

std::array<std::pair<int, String>, 2> rawTargets(const var& value, const String& description)
{
    auto* array = value.getArray();
    require(array != nullptr && array->size() == 2, description + " must contain two raw targets");
    std::array<std::pair<int, String>, 2> result {};
    for (int index = 0; index < 2; ++index)
    {
        const auto& row = array->getReference(index);
        require(row.isObject(), description + " row must be an object");
        result[static_cast<size_t>(index)] = {
            static_cast<int>(exactInt64(getObjProp(row, "signalIndex"), description + " signalIndex")),
            getObjProp(row, "signalKey").toString(),
        };
        require(finiteNumber(getObjProp(row, "value"), description + " value") == 1.0,
                description + " value must equal 1.0");
    }
    require(result[0].first == kOnsetSignalIndex && result[0].second == "onset"
                && result[1].first == kDrumsSignalIndex && result[1].second == "drumsLikelihood",
            description + " must bind raw outputs 4/onset and 6/drumsLikelihood");
    return result;
}

// Metric calls are intentionally centralized here. The sibling implementation owns
// candidate plateau extraction, equal-score matching, AP, and fixed diagnostics.
std::vector<strukture::pulsenet::EventCandidate> candidatesForFrames(
    const String& renderId,
    const std::vector<FrameScore>& frames,
    bool onset,
    const EventExtractionPolicy& policy)
{
    std::vector<strukture::pulsenet::TimedScore> scores;
    scores.reserve(frames.size());
    for (const auto& frame : frames)
    {
        scores.push_back({ renderId.toStdString(), frame.eventTimeSec * 1000.0,
                           frame.availabilitySec * 1000.0,
                           onset ? frame.onset : frame.drumsLikelihood });
    }
    if (policy.mode == EventExtractionMode::causalThresholdV2)
    {
        const auto activation = onset ? policy.onsetActivationThreshold
                                      : policy.drumsActivationThreshold;
        return strukture::pulsenet::extractCausalThresholdCrossings(
            scores, activation, activation * policy.releaseRatio);
    }
    if (policy.mode == EventExtractionMode::causalFrameV3)
    {
        const auto activation = onset ? policy.onsetActivationThreshold
                                      : policy.drumsActivationThreshold;
        std::vector<strukture::pulsenet::EventCandidate> candidates;
        candidates.reserve(scores.size());
        for (size_t index = 0; index < scores.size(); ++index)
        {
            const auto& score = scores[index];
            if (score.score >= activation)
                candidates.push_back({ score.renderId, score.eventTimeMs,
                                       score.availabilityTimeMs, score.score, index });
        }
        return candidates;
    }
    return strukture::pulsenet::extractStrictPlateauPeaks(scores);
}

void runCausalEventExtractionSelfTest()
{
    Args validArgs;
    validArgs.eventExtraction.mode = EventExtractionMode::causalThresholdV2;
    validArgs.eventExtraction.onsetActivationThreshold = 0.80;
    validArgs.eventExtraction.drumsActivationThreshold = 0.90;
    validArgs.eventExtraction.releaseRatio = 0.50;
    validArgs.onsetThresholdProvided = true;
    validArgs.drumsThresholdProvided = true;
    validArgs.releaseRatioProvided = true;
    validateEventExtractionPolicy(validArgs);
    auto invalidArgs = validArgs;
    invalidArgs.eventExtraction.releaseRatio = 1.01;
    bool rejectedUnsafeRatio = false;
    try
    {
        validateEventExtractionPolicy(invalidArgs);
    }
    catch (const std::runtime_error&)
    {
        rejectedUnsafeRatio = true;
    }
    require(rejectedUnsafeRatio, "causal audit policy accepted releaseRatio above one");
    auto finalArgs = validArgs;
    finalArgs.phase = EvaluationPhase::finalEvaluation;
    // Final mode passes the extraction-policy syntax gate, then main routes it
    // exclusively through the dedicated causal-v2 ledger/freeze loader.
    validateEventExtractionPolicy(finalArgs);

    const std::vector<FrameScore> frames {
        { 0, 1, 0.01, 0.02, 0.20, 0.90 },
        { 1, 2, 0.02, 0.03, 0.80, 0.90 },
        { 2, 3, 0.03, 0.04, 0.95, 0.10 },
        { 3, 4, 0.04, 0.05, 0.30, 0.10 },
        { 4, 5, 0.05, 0.06, 0.80, 0.90 },
    };
    EventExtractionPolicy causal;
    causal.mode = EventExtractionMode::causalThresholdV2;
    causal.onsetActivationThreshold = 0.80;
    causal.drumsActivationThreshold = 0.90;
    causal.releaseRatio = 0.50;
    const auto onset = candidatesForFrames("render", frames, true, causal);
    const auto drums = candidatesForFrames("render", frames, false, causal);
    require(onset.size() == 2 && onset[0].stableIndex == 1 && onset[1].stableIndex == 4
                && onset[0].eventTimeMs == 20.0 && onset[0].availabilityTimeMs == 30.0,
            "causal audit wiring did not emit current-frame onset threshold crossings");
    require(drums.size() == 2 && drums[0].stableIndex == 0 && drums[1].stableIndex == 4,
            "causal audit wiring did not maintain independent drums hysteresis");

    EventExtractionPolicy legacy;
    const auto legacyOnset = candidatesForFrames("render", frames, true, legacy);
    require(legacyOnset.size() == 2 && legacyOnset[0].stableIndex == 2
                && legacyOnset[0].availabilityTimeMs == 50.0,
            "legacy strict-plateau audit wiring changed while adding causal v2");
}

void runCausalFrameEventExtractionSelfTest()
{
    Args validArgs;
    validArgs.eventExtraction.mode = EventExtractionMode::causalFrameV3;
    validArgs.eventExtraction.onsetActivationThreshold = 0.80;
    validArgs.eventExtraction.drumsActivationThreshold = 0.90;
    validArgs.eventExtraction.releaseRatio = 1.0;
    validArgs.onsetThresholdProvided = true;
    validArgs.drumsThresholdProvided = true;
    validArgs.releaseRatioProvided = true;
    validateEventExtractionPolicy(validArgs);

    auto invalidRatio = validArgs;
    invalidRatio.eventExtraction.releaseRatio = std::nextafter(1.0, 0.0);
    bool rejectedNonUnitRatio = false;
    try
    {
        validateEventExtractionPolicy(invalidRatio);
    }
    catch (const std::runtime_error&)
    {
        rejectedNonUnitRatio = true;
    }
    require(rejectedNonUnitRatio,
            "causal-frame-v3 audit policy accepted a non-unit releaseRatio");

    const std::vector<FrameScore> frames {
        { 0, 1, 0.01, 0.02, 0.20, 0.90 },
        { 1, 2, 0.02, 0.03, 0.80, 0.90 },
        { 2, 3, 0.03, 0.04, 0.95, 0.10 },
        { 3, 4, 0.04, 0.05, 0.80, 0.95 },
        { 4, 5, 0.05, 0.06, 0.79, 0.89 },
    };
    const auto onset = candidatesForFrames(
        "render", frames, true, validArgs.eventExtraction);
    const auto drums = candidatesForFrames(
        "render", frames, false, validArgs.eventExtraction);
    require(onset.size() == 3
                && onset[0].stableIndex == 1
                && onset[1].stableIndex == 2
                && onset[2].stableIndex == 3
                && exactDoubleBits(onset[0].score, 0.80)
                && onset[0].eventTimeMs == 20.0
                && onset[0].availabilityTimeMs == 30.0,
            "causal-frame-v3 did not emit every qualifying current onset frame");
    require(drums.size() == 3
                && drums[0].stableIndex == 0
                && drums[1].stableIndex == 1
                && drums[2].stableIndex == 3,
            "causal-frame-v3 added state, rearming, or a refractory interval");

    EventExtractionPolicy causalV2;
    causalV2.mode = EventExtractionMode::causalThresholdV2;
    causalV2.onsetActivationThreshold = 0.80;
    causalV2.drumsActivationThreshold = 0.90;
    causalV2.releaseRatio = 0.50;
    const auto v2Onset = candidatesForFrames("render", frames, true, causalV2);
    require(v2Onset.size() == 1 && v2Onset[0].stableIndex == 1,
            "causal-threshold-v2 behavior changed while adding causal-frame-v3");
}

void requireAuthorityFlagsFalse(const var& document, const String& description)
{
    for (const auto* key : { "trainingEligible", "humanClaimed", "humanReviewed",
                             "promotionEligible", "localHumanReviewed", "promotionReady",
                             "trainingLaunched" })
        require(exactFalse(document, key), description + " must set " + key + " to false");
}

std::vector<Snapshot> validateNestedSourceBindings(const var& annotations,
                                                   EvaluationPhase phase)
{
    const auto bindings = getObjProp(annotations, "sourceBindings");
    require(bindings.isObject(), "annotation sourceBindings are missing");
    std::vector<Snapshot> snapshots;
    for (const auto* key : { "officialArchive", "evaluationPlan", "publisherCsv",
                             "extractionReceipt", "publisherLicenseRecord", "parserSource" })
    {
        const auto binding = getObjProp(bindings, key);
        require(binding.isObject(), String("annotation source binding missing: ") + key);
        const auto path = getObjProp(binding, "path").toString();
        const auto bytes = exactInt64(getObjProp(binding, "byteCount"), String(key) + " byteCount");
        const auto sha = getObjProp(binding, "sha256").toString().trim().toLowerCase();
        require(validSha256(sha), String(key) + " SHA-256 is invalid");
        auto snapshot = snapshotIdentityFile(File(path), bytes, String("nested source ") + key);
        require(snapshot.sha256 == sha, String(key) + " SHA-256 differs from annotation binding");
        snapshots.push_back(std::move(snapshot));
    }
    if (phase != EvaluationPhase::smoke)
    {
        const auto binding = getObjProp(bindings, "selectionContract");
        require(binding.isObject(), "annotation selection-contract binding is missing");
        const auto path = getObjProp(binding, "path").toString();
        const auto bytes = exactInt64(getObjProp(binding, "byteCount"),
                                      "selectionContract byteCount");
        const auto sha = getObjProp(binding, "sha256").toString().trim().toLowerCase();
        const auto selectionDigest = getObjProp(binding, "selectionDigest").toString().trim().toLowerCase();
        require(validSha256(sha) && validSha256(selectionDigest),
                "selection-contract identities are invalid");
        auto snapshot = snapshotIdentityFile(File(path), bytes, "nested source selectionContract");
        require(snapshot.sha256 == sha,
                "selectionContract SHA-256 differs from annotation binding");
        snapshots.push_back(std::move(snapshot));
    }
    const auto mapping = getObjProp(bindings, "pitchMapping");
    require(mapping.isObject() && validSha256(getObjProp(mapping, "mappingId").toString()),
            "pitch mapping identity is invalid");
    return snapshots;
}

File resolveNativeArtifact(const var& card, const File& modelCardFile)
{
    require(getObjProp(card, "schema").toString() == "strukture.pulsenet_v2.model_card.v1",
            "model-card schema mismatch");
    const auto relative = getObjProp(card, "nativeArtifactPath").toString();
    require(relative.isNotEmpty() && ! File::isAbsolutePath(relative),
            "model-card nativeArtifactPath must be relative");
    File artifact;
    resolveRelativePath(modelCardFile.getParentDirectory(), relative, artifact);
    requireNoSymlinkChain(artifact, "native artifact");
    return artifact;
}

ValidatedInputs validateInputs(const Args& args,
                               const Snapshot& modelCardSnapshot,
                               const Snapshot& annotationSnapshot,
                               const Snapshot& receiptSnapshot)
{
    ValidatedInputs validated;
    validated.expectedRenderCount = expectedRenderCount(args.phase);
    validated.modelCard = parseSnapshotJson(modelCardSnapshot, "model card");
    validated.annotations = parseSnapshotJson(annotationSnapshot, "annotation artifact");
    if (args.phase == EvaluationPhase::smoke)
        validated.receipt = parseSnapshotJson(receiptSnapshot, "conversion receipt");
    rejectForbiddenKeys(validated.annotations);
    if (args.phase == EvaluationPhase::smoke) rejectForbiddenKeys(validated.receipt);

    validated.modelId = getObjProp(validated.modelCard, "modelId").toString().trim();
    validated.modelVersion = getObjProp(validated.modelCard, "modelVersion").toString().trim();
    require(validated.modelId.isNotEmpty() && validated.modelVersion.isNotEmpty(),
            "model card must bind non-empty modelId/modelVersion");

    const auto nativeArtifactFile = resolveNativeArtifact(validated.modelCard, args.modelCard);
    validated.nativeArtifact = snapshotFile(nativeArtifactFile, kMaxNativeArtifactBytes, "native artifact");
    require(validated.nativeArtifact.sha256 == args.expectedNativeArtifactSha256,
            "native-artifact SHA-256 mismatch");
    require(getObjProp(validated.modelCard, "nativeArtifactSha256").toString().trim().toLowerCase()
                == validated.nativeArtifact.sha256,
            "model card does not bind the expected native artifact");

    require(getObjProp(validated.annotations, "schema").toString()
                == "strukture.pulsenet.egmd_publisher_midi_annotations.v1",
            "annotation schema mismatch");
    require(getObjProp(validated.annotations, "purpose").toString() == "publisher_evaluation_only",
            "annotation purpose mismatch");
    if (args.phase == EvaluationPhase::calibration)
        validated.evaluationRole = "validation_calibration";
    else if (args.phase == EvaluationPhase::finalEvaluation)
        validated.evaluationRole = "final_test";
    else
        validated.evaluationRole = "smoke";
    if (args.phase != EvaluationPhase::smoke)
        require(getObjProp(validated.annotations, "evaluationRole").toString()
                    == validated.evaluationRole,
                "annotation evaluationRole does not match --phase");
    requireAuthorityFlagsFalse(validated.annotations, "annotation artifact");
    rawTargets(getObjProp(validated.annotations, "rawSignalTargets"), "annotation rawSignalTargets");
    const auto manifestId = getObjProp(validated.annotations, "manifestId").toString().trim().toLowerCase();
    const auto recomputedManifestId = canonicalDigest(
        withoutProperty(validated.annotations, "manifestId"));
    require(validSha256(manifestId) && recomputedManifestId == manifestId,
            "annotation manifestId does not recompute (stored " + manifestId
                + ", recomputed " + recomputedManifestId + ")");

    if (args.phase == EvaluationPhase::smoke)
    {
        require(getObjProp(validated.receipt, "schema").toString()
                    == "strukture.egmd_publisher_midi_smoke_controller_receipt.v1",
                "conversion receipt schema mismatch");
        const auto controllerDigest = getObjProp(validated.receipt, "controllerDigest").toString().trim().toLowerCase();
        require(validSha256(controllerDigest)
                    && getObjProp(validated.receipt, "controllerDigestAlgorithm").toString()
                           == "sha256-canonical-json-v1"
                    && getObjProp(validated.receipt, "controllerDigestScope").toString()
                           == "all_fields_except_controllerDigest"
                    && canonicalDigest(withoutProperty(validated.receipt, "controllerDigest")) == controllerDigest,
                "conversion receipt controllerDigest does not recompute");
        requireAuthorityFlagsFalse(getObjProp(validated.receipt, "provenanceFlags"),
                                   "conversion receipt provenanceFlags");
        const auto receiptOutput = getObjProp(validated.receipt, "output");
        require(receiptOutput.isObject()
                    && getObjProp(receiptOutput, "path").toString() == args.annotations.getFullPathName()
                    && getObjProp(receiptOutput, "sha256").toString().trim().toLowerCase() == annotationSnapshot.sha256
                    && exactInt64(getObjProp(receiptOutput, "byteCount"), "receipt output byteCount") == annotationSnapshot.bytes
                    && getObjProp(receiptOutput, "manifestId").toString().trim().toLowerCase() == manifestId
                    && static_cast<bool>(getObjProp(receiptOutput, "manifestIdVerified")),
                "conversion receipt does not bind the exact annotation artifact");
    }

    validated.nestedSources = validateNestedSourceBindings(validated.annotations, args.phase);
    if (args.phase != EvaluationPhase::smoke)
    {
        const auto binding = getObjProp(getObjProp(validated.annotations, "sourceBindings"),
                                        "selectionContract");
        const auto selectionSnapshot = snapshotFile(File(getObjProp(binding, "path").toString()),
                                                    kMaxCycleContractBytes,
                                                    "selection contract");
        require(selectionSnapshot.sha256
                    == getObjProp(binding, "sha256").toString().trim().toLowerCase(),
                "selection-contract snapshot differs from annotation binding");
        validated.selectionContract = parseSnapshotJson(selectionSnapshot, "selection contract");
        require(getObjProp(validated.selectionContract, "schema").toString()
                    == "strukture.pulsenet.egmd_event_cycle_selection.v1"
                    && getObjProp(validated.selectionContract, "dataset").toString() == "E-GMD"
                    && getObjProp(validated.selectionContract, "datasetRelease").toString()
                           == "v1.0.0"
                    && getObjProp(validated.selectionContract, "role").toString()
                           == validated.evaluationRole
                    && exactInt64(getObjProp(validated.selectionContract, "expectedRenderCount"),
                                  "selection expectedRenderCount") == validated.expectedRenderCount,
                "selection contract phase/count mismatch");
        for (const auto* key : { "humanApprovalRequired", "humanReviewed",
                                 "promotionAuthorized", "promotionReady",
                                 "trainingEligible" })
            require(exactFalse(validated.selectionContract, key),
                    String("selection contract must set ") + key + " to false");
        validated.selectionDigest = getObjProp(validated.selectionContract, "selectionDigest")
                                        .toString().trim().toLowerCase();
        require(validSha256(validated.selectionDigest)
                    && canonicalDigest(withoutProperty(validated.selectionContract, "selectionDigest"))
                           == validated.selectionDigest
                    && getObjProp(binding, "selectionDigest").toString().trim().toLowerCase()
                           == validated.selectionDigest,
                "selection contract digest does not recompute or bind annotations");
        const auto selectionRowsValue = getObjProp(validated.selectionContract, "rows");
        require(getObjProp(validated.selectionContract, "rowsSha256")
                    .toString().trim().toLowerCase() == canonicalDigest(selectionRowsValue),
                "selection rowsSha256 does not recompute");
        const auto candidate = getObjProp(validated.selectionContract, "candidate");
        require(candidate.isObject()
                    && getObjProp(candidate, "modelCardSha256").toString().trim().toLowerCase()
                           == args.expectedModelCardSha256
                    && getObjProp(candidate, "nativeArtifactSha256").toString().trim().toLowerCase()
                           == args.expectedNativeArtifactSha256
                    && getObjProp(candidate, "modelVersion").toString() == validated.modelVersion,
                "selection candidate differs from evaluator candidate");
        const auto sources = getObjProp(validated.selectionContract, "sourceBindings");
        const auto planBinding = getObjProp(sources, "frozenEvaluationPlan");
        const auto manifestBinding = getObjProp(sources, "sourceDisjointManifest");
        const auto annotationPlanBinding = getObjProp(
            getObjProp(validated.annotations, "sourceBindings"), "evaluationPlan");
        require(sources.isObject() && planBinding.isObject() && manifestBinding.isObject()
                    && getObjProp(planBinding, "sha256").toString().trim().toLowerCase()
                           == kOfficialPlanSha256
                    && getObjProp(planBinding, "planDigest").toString().trim().toLowerCase()
                           == kOfficialPlanDigest
                    && getObjProp(manifestBinding, "manifestSha256")
                           .toString().trim().toLowerCase()
                           == kOfficialSourceDisjointManifestId
                    && getObjProp(manifestBinding, "sha256").toString().trim().toLowerCase()
                           == kOfficialSourceDisjointManifestSha256
                    && annotationPlanBinding.isObject()
                    && getObjProp(annotationPlanBinding, "path").toString()
                           == getObjProp(planBinding, "path").toString()
                    && getObjProp(annotationPlanBinding, "sha256").toString().trim().toLowerCase()
                           == getObjProp(planBinding, "sha256").toString().trim().toLowerCase()
                    && getObjProp(annotationPlanBinding, "planDigest").toString().trim().toLowerCase()
                           == kOfficialPlanDigest,
                "selection trusted plan/source-disjoint identities differ");
        auto manifestSnapshot = snapshotIdentityFile(
            File(getObjProp(manifestBinding, "path").toString()),
            exactInt64(getObjProp(manifestBinding, "byteCount"),
                       "selection source-disjoint manifest byteCount"),
            "selection source-disjoint manifest");
        require(manifestSnapshot.sha256 == kOfficialSourceDisjointManifestSha256,
                "selection source-disjoint manifest bytes differ from trusted identity");
        validated.nestedSources.push_back(std::move(manifestSnapshot));
        const auto partitionProof = getObjProp(validated.selectionContract,
                                               "testPartitionProof");
        validated.finalSetId = getObjProp(partitionProof, "finalSetId")
                                   .toString().trim().toLowerCase();
        require(partitionProof.isObject()
                    && exactTrue(partitionProof, "smokeAndFinalDisjoint")
                    && exactTrue(partitionProof, "smokeAndFinalUnionMatchesFrozenTest")
                    && getObjProp(partitionProof, "finalRenderIdsSha256")
                           .toString().trim().toLowerCase() == kOfficialFinalRenderIdsSha256
                    && validated.finalSetId == kOfficialFinalSetId,
                "selection final-set proof is not the authoritative 123/20/103 partition");
        if (args.phase == EvaluationPhase::finalEvaluation)
        {
            auto* selectedRows = selectionRowsValue.getArray();
            require(selectedRows != nullptr, "final selection rows are missing");
            std::vector<String> renderIds;
            renderIds.reserve(static_cast<size_t>(selectedRows->size()));
            for (const auto& row : *selectedRows)
            {
                const auto renderId = getObjProp(row, "renderId").toString();
                require(renderId.isNotEmpty(), "final selection renderId is empty");
                renderIds.push_back(renderId);
            }
            std::sort(renderIds.begin(), renderIds.end());
            require(std::adjacent_find(renderIds.begin(), renderIds.end()) == renderIds.end(),
                    "final selection render IDs are duplicated");
            Array<var> renderIdValues;
            for (const auto& renderId : renderIds) renderIdValues.add(renderId);
            require(canonicalDigest(var(renderIdValues)) == kOfficialFinalRenderIdsSha256,
                    "final selection rows are not the authoritative reserved 103 render IDs");
        }
    }
    const auto semanticRows = getObjProp(validated.annotations, "semanticAliasIndex");
    auto* semanticArray = semanticRows.getArray();
    require(semanticArray != nullptr
                && semanticArray->size() == validated.expectedRenderCount,
            "semantic alias index has the wrong row count");
    std::map<String, std::pair<String, String>> semanticByRender;
    for (const auto& row : *semanticArray)
    {
        const auto renderId = getObjProp(row, "renderId").toString();
        const auto sourceGroupId = getObjProp(row, "sourceGroupId").toString();
        const auto digest = getObjProp(row, "sha256").toString().trim().toLowerCase();
        require(renderId.isNotEmpty() && sourceGroupId.isNotEmpty() && validSha256(digest)
                    && semanticByRender.emplace(renderId, std::make_pair(sourceGroupId, digest)).second,
                "semantic alias row is malformed or duplicated");
    }

    auto* rows = getObjProp(validated.annotations, "rows").getArray();
    require(rows != nullptr && rows->size() == validated.expectedRenderCount
                && exactInt64(getObjProp(validated.annotations, "renderCount"), "annotation renderCount")
                       == validated.expectedRenderCount
                && exactInt64(getObjProp(validated.annotations,
                                         args.phase == EvaluationPhase::smoke
                                             ? Identifier("smokeSourceGroupCount")
                                             : Identifier("sourceGroupCount")),
                              "annotation source-group count") == validated.expectedRenderCount,
            "annotation render/source-group count differs from phase contract");
    auto* selectionRows = args.phase == EvaluationPhase::smoke
                              ? nullptr
                              : getObjProp(validated.selectionContract, "rows").getArray();
    require(args.phase == EvaluationPhase::smoke
                || (selectionRows != nullptr
                    && selectionRows->size() == validated.expectedRenderCount),
            "selection contract rows have the wrong count");
    std::set<String> renderIds;
    std::set<String> groupIds;
    File datasetRoot;
    size_t referenceCount = 0;
    for (int rowIndex = 0; rowIndex < rows->size(); ++rowIndex)
    {
        const auto& row = rows->getReference(rowIndex);
        RenderInput render;
        render.renderId = getObjProp(row, "renderId").toString();
        render.sourceGroupId = getObjProp(row, "sourceGroupId").toString();
        if (selectionRows != nullptr)
        {
            const auto& selected = selectionRows->getReference(rowIndex);
            require(getObjProp(selected, "renderId").toString() == render.renderId
                        && getObjProp(selected, "sourceGroupId").toString()
                               == render.sourceGroupId
                        && getObjProp(selected, "performanceId").toString()
                               == getObjProp(row, "performanceId").toString(),
                    "annotation row order/identity differs from selection contract");
        }
        require(renderIds.insert(render.renderId).second && groupIds.insert(render.sourceGroupId).second
                    && render.renderId.isNotEmpty() && render.sourceGroupId.isNotEmpty(),
                "render/source-group identities must be non-empty and unique");
        require(exactFalse(row, "localHumanReviewed") && exactFalse(row, "promotionReady"),
                "annotation row authority flags must be false");
        require(getObjProp(row, "provenanceKind").toString() == "publisherMachineAnnotation",
                "annotation row provenanceKind mismatch");
        const auto semantic = semanticByRender.find(render.renderId);
        require(semantic != semanticByRender.end(), "render is missing semantic identity");
        render.semanticDigest = semantic->second.second;
        require(semantic->second.first == render.sourceGroupId,
                "semantic source-group identity mismatch");

        const auto audio = getObjProp(row, "audio");
        render.relativePath = getObjProp(audio, "relativePath").toString();
        render.sha256 = getObjProp(audio, "sha256").toString().trim().toLowerCase();
        render.bytes = exactInt64(getObjProp(audio, "byteCount"), "audio byteCount");
        require(validSha256(render.sha256), "audio SHA-256 is invalid");
        if (selectionRows != nullptr)
        {
            const auto& selected = selectionRows->getReference(rowIndex);
            const auto selectedAudio = getObjProp(selected, "audio");
            const auto selectedMidi = getObjProp(selected, "midi");
            const auto rowMidi = getObjProp(row, "midi");
            require(selectedAudio.isObject() && selectedMidi.isObject() && rowMidi.isObject()
                        && getObjProp(selectedAudio, "path").toString()
                               == getObjProp(audio, "path").toString()
                        && getObjProp(selectedAudio, "relativePath").toString()
                               == render.relativePath
                        && getObjProp(selectedAudio, "sha256").toString().trim().toLowerCase()
                               == render.sha256
                        && exactInt64(getObjProp(selectedAudio, "byteCount"),
                                     "selected audio byteCount") == render.bytes
                        && getObjProp(selectedMidi, "path").toString()
                               == getObjProp(rowMidi, "path").toString()
                        && getObjProp(selectedMidi, "relativePath").toString()
                               == getObjProp(rowMidi, "relativePath").toString()
                        && getObjProp(selectedMidi, "sha256").toString().trim().toLowerCase()
                               == getObjProp(rowMidi, "sha256").toString().trim().toLowerCase()
                        && exactInt64(getObjProp(selectedMidi, "byteCount"),
                                     "selected MIDI byteCount")
                               == exactInt64(getObjProp(rowMidi, "byteCount"),
                                             "annotation MIDI byteCount"),
                    "annotation audio/MIDI binding differs from selection contract");
        }
        const auto currentRoot = rootForBinding(getObjProp(audio, "path").toString(), render.relativePath);
        if (datasetRoot == File{}) datasetRoot = currentRoot;
        require(currentRoot == datasetRoot, "all audio bindings must share one dataset root");
        resolveRelativePath(datasetRoot, render.relativePath, render.wav);
        requireNoSymlinkChain(render.wav, "audio render");

        const auto wave = getObjProp(row, "audioWave");
        require(getObjProp(wave, "encoding").toString() == "PCM", "audio must be publisher PCM WAV");
        render.channels = static_cast<int>(exactInt64(getObjProp(wave, "channels"), "WAV channels"));
        render.bitsPerSample = static_cast<int>(exactInt64(getObjProp(wave, "bitsPerSample"), "WAV bitsPerSample"));
        render.frameCount = exactInt64(getObjProp(wave, "frameCount"), "WAV frameCount");
        render.sampleRate = static_cast<double>(exactInt64(getObjProp(wave, "sampleRate"), "WAV sampleRate"));
        require(render.channels == 1 && render.bitsPerSample == 16 && render.frameCount > 0
                    && render.sampleRate > 1000.0,
                "WAV metadata is outside the frozen smoke contract");

        const auto annotationsForMidi = getObjProp(row, "midiAnnotations");
        require(getObjProp(getObjProp(annotationsForMidi, "normalizedSemanticDigest"), "sha256")
                    .toString().trim().toLowerCase() == render.semanticDigest,
                "MIDI semantic digest differs from semantic index");
        const auto bounded = getObjProp(annotationsForMidi, "audioBoundedEvaluation");
        auto* events = getObjProp(bounded, "evaluationEvents").getArray();
        require(events != nullptr
                    && exactInt64(getObjProp(bounded, "includedCollapsedEventCount"),
                                  "included collapsed event count") == events->size()
                    && exactInt64(getObjProp(getObjProp(bounded, "exactWavDuration"), "frameCount"),
                                  "bounded WAV frameCount") == render.frameCount
                    && exactInt64(getObjProp(getObjProp(bounded, "exactWavDuration"), "sampleRate"),
                                  "bounded WAV sampleRate") == static_cast<int64>(render.sampleRate),
                "audio-bounded evaluation does not bind the WAV/events");
        int64 lastTick = -1;
        double lastTime = -1.0;
        for (int eventIndex = 0; eventIndex < events->size(); ++eventIndex)
        {
            const auto& event = events->getReference(eventIndex);
            const auto tick = exactInt64(getObjProp(event, "tick"), "MIDI event tick");
            const auto rational = getObjProp(event, "secondsRational");
            const auto numerator = exactInt64(getObjProp(rational, "numerator"), "event seconds numerator");
            const auto denominator = exactInt64(getObjProp(rational, "denominator"), "event seconds denominator");
            require(denominator > 0 && numerator >= 0, "event rational time is invalid");
            const auto seconds = static_cast<double>(numerator) / static_cast<double>(denominator);
            require(tick > lastTick && seconds >= lastTime
                        && seconds < static_cast<double>(render.frameCount) / render.sampleRate,
                    "events must be tick-sorted and strictly inside exact WAV duration");
            require(getObjProp(event, "onset").isBool() && static_cast<bool>(getObjProp(event, "onset"))
                        && finiteNumber(getObjProp(event, "drumsLikelihood"), "event drumsLikelihood") == 1.0,
                    "event raw target values are invalid");
            rawTargets(getObjProp(event, "rawSignalTargets"), "event rawSignalTargets");
            require(exactInt64(getObjProp(event, "hitCount"), "event hitCount") > 0,
                    "event hitCount must be positive");
            const auto hitCount = exactInt64(getObjProp(event, "hitCount"), "event hitCount");
            render.positiveHitCount += hitCount;
            if (hitCount > 1) ++render.simultaneousEventCount;
            render.metricReferences.push_back({ render.renderId.toStdString(), seconds * 1000.0,
                                                static_cast<size_t>(eventIndex) });
            lastTick = tick;
            lastTime = seconds;
            ++referenceCount;
        }
        require(! render.metricReferences.empty(), "each render must have evaluation events");
        require(exactInt64(getObjProp(bounded, "includedPositiveHitCount"),
                           "included positive hit count") == render.positiveHitCount,
                "included positive-hit count differs from evaluation events");
        validated.renders.push_back(std::move(render));
    }

    validated.rosterProjectionSha256 = rosterProjectionDigest(
        args.phase == EvaluationPhase::smoke ? *rows : *selectionRows, args.phase);
    const String expectedRosterDigest = args.phase == EvaluationPhase::smoke
        ? kOfficialSmokeRosterProjectionSha256
        : (args.phase == EvaluationPhase::calibration
               ? kOfficialValidationRosterProjectionSha256
               : kOfficialFinalRosterProjectionSha256);
    require(validated.rosterProjectionSha256 == expectedRosterDigest,
            "phase roster does not match the exact official audio/MIDI binding projection");

    if (args.phase == EvaluationPhase::smoke)
    {
        const auto receiptResults = getObjProp(validated.receipt, "results");
        require(exactInt64(getObjProp(receiptResults, "renderCount"), "receipt renderCount")
                    == kExpectedSmokeRenderCount
                    && exactInt64(getObjProp(receiptResults, "smokeSourceGroupCount"),
                                  "receipt smokeSourceGroupCount") == kExpectedSmokeRenderCount
                    && exactInt64(getObjProp(receiptResults, "includedCollapsedEventCount"),
                                  "receipt includedCollapsedEventCount") == static_cast<int64>(referenceCount),
                "receipt event/render counts differ from annotations");
    }
    return validated;
}

void readFrozenHead(const var& row,
                    const String& description,
                    double& threshold,
                    double& minimumPrecision,
                    double& minimumRecall)
{
    require(row.isObject(), description + " threshold policy is missing");
    threshold = finiteNumber(getObjProp(row, "threshold"), description + " threshold");
    minimumPrecision = finiteNumber(getObjProp(row, "minimumPrecision"),
                                    description + " minimumPrecision");
    minimumRecall = finiteNumber(getObjProp(row, "minimumRecall"),
                                 description + " minimumRecall");
    require(threshold >= 0.0 && threshold <= 1.0
                && minimumPrecision >= 0.0 && minimumPrecision <= 1.0
                && minimumRecall >= 0.0 && minimumRecall <= 1.0,
            description + " threshold policy must be in [0,1]");
}

double validatedMetricF1(const var& counts, const String& description)
{
    require(counts.isObject(), description + " counts are missing");
    const auto truePositives = exactInt64(getObjProp(counts, "truePositives"),
                                          description + " truePositives");
    const auto falsePositives = exactInt64(getObjProp(counts, "falsePositives"),
                                           description + " falsePositives");
    const auto falseNegatives = exactInt64(getObjProp(counts, "falseNegatives"),
                                           description + " falseNegatives");
    require(truePositives >= 0 && falsePositives >= 0 && falseNegatives >= 0,
            description + " counts must be non-negative");
    const auto precision = finiteNumber(getObjProp(counts, "precision"),
                                        description + " precision");
    const auto recall = finiteNumber(getObjProp(counts, "recall"),
                                     description + " recall");
    const auto f1 = finiteNumber(getObjProp(counts, "f1"), description + " f1");
    const auto expectedPrecision = truePositives + falsePositives == 0
        ? 0.0 : static_cast<double>(truePositives)
                    / static_cast<double>(truePositives + falsePositives);
    const auto expectedRecall = truePositives + falseNegatives == 0
        ? 0.0 : static_cast<double>(truePositives)
                    / static_cast<double>(truePositives + falseNegatives);
    const auto expectedF1 = expectedPrecision + expectedRecall == 0.0
        ? 0.0 : 2.0 * expectedPrecision * expectedRecall
                    / (expectedPrecision + expectedRecall);
    require(std::abs(precision - expectedPrecision) <= 1.0e-12
                && std::abs(recall - expectedRecall) <= 1.0e-12
                && std::abs(f1 - expectedF1) <= 1.0e-12,
            description + " precision/recall/F1 do not match the integer counts");
    return f1;
}

double calibrationBestThreshold(const var& report, const Identifier& headKey)
{
    const auto metrics = getObjProp(getObjProp(report, headKey),
                                    "microCausalEventMetrics");
    auto* tolerances = getObjProp(metrics, "tolerances").getArray();
    require(tolerances != nullptr, headKey.toString() + " calibration tolerances are missing");
    int primaryRows = 0;
    double selectedThreshold = 0.0;
    for (const auto& tolerance : *tolerances)
    {
        if (std::abs(finiteNumber(getObjProp(tolerance, "toleranceMs"),
                                  "calibration toleranceMs") - 100.0) >= 1.0e-9)
            continue;
        ++primaryRows;
        auto* curve = getObjProp(tolerance, "precisionRecallCurve").getArray();
        require(curve != nullptr && ! curve->isEmpty(),
                headKey.toString() + " calibration precision-recall curve is missing");
        double previousThreshold = std::numeric_limits<double>::infinity();
        double maximumF1 = -1.0;
        var winningCounts;
        for (int index = 0; index < curve->size(); ++index)
        {
            const auto& point = curve->getReference(index);
            const auto threshold = finiteNumber(getObjProp(point, "threshold"),
                                                "calibration curve threshold");
            require(point.isObject() && threshold >= 0.0 && threshold <= 1.0
                        && threshold < previousThreshold,
                    headKey.toString()
                        + " calibration curve thresholds must strictly descend");
            const auto counts = getObjProp(point, "counts");
            const auto f1 = validatedMetricF1(
                counts, headKey.toString() + " calibration curve point " + String(index));
            if (f1 > maximumF1)
            {
                maximumF1 = f1;
                selectedThreshold = threshold;
                winningCounts = counts;
            }
            previousThreshold = threshold;
        }
        const auto best = getObjProp(tolerance, "descriptiveBestF1");
        const auto claimedThreshold = finiteNumber(getObjProp(best, "threshold"),
                                                   headKey.toString() + " best-F1 threshold");
        const auto claimedCounts = getObjProp(best, "counts");
        validatedMetricF1(claimedCounts, headKey.toString() + " claimed best-F1");
        require(best.isObject() && exactTrue(best, "available")
                    && exactTrue(best, "diagnosticOnly")
                    && std::abs(claimedThreshold - selectedThreshold) <= 1.0e-12
                    && canonicalJson(claimedCounts) == canonicalJson(winningCounts),
                headKey.toString()
                    + " best-F1 claim is not the descending-curve first maximum");
    }
    require(primaryRows == 1,
            headKey.toString() + " calibration report must contain exactly one 100ms row");
    return selectedThreshold;
}

CycleControl loadFinalCycleControl(const Args& args,
                                   const ValidatedInputs& validated,
                                   const Snapshot& executable)
{
    CycleControl control;
    require(args.phase == EvaluationPhase::finalEvaluation,
            "final cycle control is only valid for --phase final");
    control.freezeSnapshot = snapshotFile(args.freezeContract, kMaxCycleContractBytes,
                                          "freeze contract");
    control.reservationSnapshot = snapshotFile(args.finalReservation, kMaxCycleContractBytes,
                                               "final reservation");
    require(control.freezeSnapshot.sha256 == args.expectedFreezeContractSha256,
            "freeze-contract SHA-256 mismatch");
    require(control.reservationSnapshot.sha256 == args.expectedFinalReservationSha256,
            "final-reservation SHA-256 mismatch");
    control.freeze = parseSnapshotJson(control.freezeSnapshot, "freeze contract");
    control.reservation = parseSnapshotJson(control.reservationSnapshot, "final reservation");
    rejectForbiddenKeys(control.freeze);
    rejectForbiddenKeys(control.reservation);

    require(getObjProp(control.freeze, "schema").toString()
                == "strukture.pulsenet.event_calibration_freeze.v1"
                && exactTrue(control.freeze, "qualityThresholdsFrozen"),
            "freeze contract schema/status mismatch");
    control.freezeId = getObjProp(control.freeze, "freezeId").toString().trim().toLowerCase();
    require(validSha256(control.freezeId)
                && canonicalDigest(withoutProperty(control.freeze, "freezeId")) == control.freezeId,
            "freezeId does not recompute");
    const auto candidate = getObjProp(control.freeze, "candidate");
    require(candidate.isObject()
                && getObjProp(candidate, "modelCardSha256").toString().trim().toLowerCase()
                       == args.expectedModelCardSha256
                && getObjProp(candidate, "nativeArtifactSha256").toString().trim().toLowerCase()
                       == args.expectedNativeArtifactSha256
                && getObjProp(candidate, "modelVersion").toString() == validated.modelVersion,
            "freeze candidate identity differs from evaluator inputs");
    const auto finalSelection = getObjProp(control.freeze, "finalSelection");
    control.selectionDigest = getObjProp(finalSelection, "selectionDigest")
                                  .toString().trim().toLowerCase();
    control.finalSetId = getObjProp(finalSelection, "finalSetId")
                             .toString().trim().toLowerCase();
    const auto ledgerPath = getObjProp(finalSelection, "ledgerDirectory").toString();
    const auto trustedLedgerRoot = canonicalFinalEvaluationLedgerRoot();
    require(finalSelection.isObject() && control.selectionDigest == validated.selectionDigest
                && control.finalSetId == validated.finalSetId
                && control.finalSetId == kOfficialFinalSetId
                && exactInt64(getObjProp(finalSelection, "expectedRenderCount"),
                              "freeze final expectedRenderCount") == kExpectedFinalRenderCount
                && File::isAbsolutePath(trustedLedgerRoot.getFullPathName())
                && File::isAbsolutePath(ledgerPath)
                && File(ledgerPath).getFullPathName()
                       == trustedLedgerRoot.getFullPathName(),
            "freeze final selection differs from annotation selection");
    const File ledgerDirectory(ledgerPath);
    requireNoSymlinkChain(ledgerDirectory, "frozen final ledger directory");
    require(ledgerDirectory.isDirectory(), "frozen final ledger directory is unavailable");
    const auto expectedReservation = ledgerDirectory.getChildFile(
        control.finalSetId + ".reservation.json");
    const auto expectedMarker = ledgerDirectory.getChildFile(
        control.finalSetId + ".consumed.json");
    require(args.finalReservation.getFullPathName() == expectedReservation.getFullPathName(),
            "final reservation path differs from the freeze-bound deterministic ledger path");
    const auto frozenSelectionBinding = getObjProp(finalSelection, "selectionContract");
    const auto frozenAnnotations = getObjProp(finalSelection, "annotations");
    const auto annotationSources = getObjProp(validated.annotations, "sourceBindings");
    const auto annotationSelectionBinding = getObjProp(annotationSources, "selectionContract");
    const auto annotationParserBinding = getObjProp(annotationSources, "parserSource");
    require(frozenSelectionBinding.isObject() && frozenAnnotations.isObject()
                && getObjProp(frozenSelectionBinding, "path").toString()
                       == getObjProp(annotationSelectionBinding, "path").toString()
                && getObjProp(frozenSelectionBinding, "sha256").toString().trim().toLowerCase()
                       == getObjProp(annotationSelectionBinding, "sha256")
                              .toString().trim().toLowerCase()
                && getObjProp(frozenSelectionBinding, "selectionDigest")
                       .toString().trim().toLowerCase() == control.selectionDigest
                && getObjProp(frozenAnnotations, "path").toString()
                       == args.annotations.getFullPathName()
                && getObjProp(frozenAnnotations, "sha256").toString().trim().toLowerCase()
                       == args.expectedAnnotationsSha256
                && exactInt64(getObjProp(frozenAnnotations, "byteCount"),
                              "frozen final annotations byteCount") == args.annotations.getSize()
                && getObjProp(frozenAnnotations, "manifestId").toString().trim().toLowerCase()
                       == getObjProp(validated.annotations, "manifestId")
                              .toString().trim().toLowerCase()
                && getObjProp(finalSelection, "parserSourceSha256")
                       .toString().trim().toLowerCase()
                       == getObjProp(annotationParserBinding, "sha256")
                              .toString().trim().toLowerCase(),
            "freeze does not bind the exact final annotations/selection/parser truth");
    const auto evaluator = getObjProp(control.freeze, "evaluator");
    require(evaluator.isObject()
                && getObjProp(evaluator, "sha256").toString().trim().toLowerCase()
                       == executable.sha256
                && getObjProp(evaluator, "sourceCommit").toString() == STRUKTURE_SOURCE_COMMIT
                && getObjProp(evaluator, "realtimeSourceManifestSha256").toString().trim().toLowerCase()
                       == String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256).toLowerCase(),
            "freeze evaluator/build identity differs from running evaluator");
    const auto profile = getObjProp(control.freeze, "thresholdProfile");
    control.thresholdProfileId = getObjProp(profile, "thresholdProfileId")
                                     .toString().trim().toLowerCase();
    require(profile.isObject() && validSha256(control.thresholdProfileId)
                && getObjProp(profile, "selectionAlgorithm").toString()
                       == kThresholdSelectionAlgorithm
                && getObjProp(profile, "tieBreak").toString() == kThresholdTieBreak
                && exactInt64(getObjProp(profile, "primaryToleranceMs"),
                              "threshold primaryToleranceMs") == 100,
            "frozen threshold profile identity/tolerance is invalid");
    const auto profileWithoutId = withoutProperty(profile, "thresholdProfileId");
    require(canonicalDigest(profileWithoutId) == control.thresholdProfileId,
            "thresholdProfileId does not recompute");
    readFrozenHead(getObjProp(profile, "onset"), "onset",
                   control.onsetThreshold, control.onsetMinimumPrecision,
                   control.onsetMinimumRecall);
    readFrozenHead(getObjProp(profile, "drumsLikelihood"), "drumsLikelihood",
                   control.drumsThreshold, control.drumsMinimumPrecision,
                   control.drumsMinimumRecall);
    const auto exactFloor = [] (double lhs, double rhs) {
        return std::abs(lhs - rhs) < 1.0e-12;
    };
    require(exactFloor(control.onsetMinimumPrecision, kFrozenMinimumPrecision)
                && exactFloor(control.drumsMinimumPrecision, kFrozenMinimumPrecision)
                && exactFloor(control.onsetMinimumRecall, kFrozenMinimumRecall)
                && exactFloor(control.drumsMinimumRecall, kFrozenMinimumRecall),
            "frozen quality floors must match the precommitted strict PulseNet policy");
    control.qualityThresholdsFrozen = true;

    const auto calibration = getObjProp(control.freeze, "validationCalibration");
    const auto calibrationSelectionBinding = getObjProp(calibration, "selection");
    const auto calibrationReportBinding = getObjProp(calibration, "report");
    require(calibration.isObject() && calibrationSelectionBinding.isObject()
                && calibrationReportBinding.isObject()
                && exactInt64(getObjProp(calibration, "primaryToleranceMs"),
                              "calibration primaryToleranceMs") == 100,
            "freeze validation-calibration bindings are missing or invalid");
    const File calibrationSelectionPath(
        getObjProp(calibrationSelectionBinding, "path").toString());
    const File calibrationReportPath(getObjProp(calibrationReportBinding, "path").toString());
    requireNoSymlinkChain(calibrationSelectionPath, "calibration selection");
    requireNoSymlinkChain(calibrationReportPath, "calibration report");
    control.validationSelectionSnapshot = snapshotFile(
        calibrationSelectionPath, kMaxCycleContractBytes, "calibration selection");
    control.calibrationReportSnapshot = snapshotFile(
        calibrationReportPath, kMaxCycleContractBytes, "calibration report");
    require(control.validationSelectionSnapshot.sha256
                == getObjProp(calibrationSelectionBinding, "sha256")
                       .toString().trim().toLowerCase()
                && control.validationSelectionSnapshot.bytes
                       == exactInt64(getObjProp(calibrationSelectionBinding, "byteCount"),
                                     "calibration selection byteCount")
                && control.calibrationReportSnapshot.sha256
                       == getObjProp(calibrationReportBinding, "sha256")
                              .toString().trim().toLowerCase()
                && control.calibrationReportSnapshot.bytes
                       == exactInt64(getObjProp(calibrationReportBinding, "byteCount"),
                                     "calibration report byteCount"),
            "freeze calibration evidence byte bindings changed");
    const auto calibrationSelection = parseSnapshotJson(
        control.validationSelectionSnapshot, "calibration selection");
    const auto calibrationReport = parseSnapshotJson(
        control.calibrationReportSnapshot, "calibration report");
    const auto calibrationSelectionDigest = getObjProp(calibrationSelection,
                                                       "selectionDigest")
                                                .toString().trim().toLowerCase();
    require(getObjProp(calibrationSelection, "schema").toString()
                == "strukture.pulsenet.egmd_event_cycle_selection.v1"
                && getObjProp(calibrationSelection, "role").toString()
                       == "validation_calibration"
                && exactInt64(getObjProp(calibrationSelection, "expectedRenderCount"),
                              "calibration selection count") == kExpectedCalibrationRenderCount
                && validSha256(calibrationSelectionDigest)
                && canonicalDigest(withoutProperty(calibrationSelection, "selectionDigest"))
                       == calibrationSelectionDigest
                && calibrationSelectionDigest
                       == getObjProp(calibrationSelectionBinding, "selectionDigest")
                              .toString().trim().toLowerCase(),
            "freeze calibration selection does not recompute or bind validation4");
    const auto reportDigestObject = getObjProp(calibrationReport, "reportDigest");
    const auto calibrationReportDigest = getObjProp(reportDigestObject, "sha256")
                                             .toString().trim().toLowerCase();
    require(getObjProp(calibrationReport, "schema").toString()
                == "strukture.pulsenet.egmd_native_raw_event_audit.v1"
                && getObjProp(calibrationReport, "status").toString()
                       == "validation_calibration_complete_thresholds_unfrozen"
                && getObjProp(calibrationReport, "evaluationPhase").toString()
                       == "calibration"
                && getObjProp(calibrationReport, "evaluationRole").toString()
                       == "validation_calibration"
                && exactFalse(calibrationReport, "qualityGateApplied")
                && exactFalse(calibrationReport, "qualityThresholdsFrozen")
                && getObjProp(calibrationReport, "qualityPass").isVoid()
                && getObjProp(calibrationReport, "qualityGateScope").toString()
                       == "candidate_native_strict_plateau_event_quality_only"
                && exactFalse(calibrationReport, "appRuntimeCertified")
                && exactFalse(calibrationReport, "appIntegrationAttempted")
                && validSha256(calibrationReportDigest)
                && canonicalDigest(withoutProperty(calibrationReport, "reportDigest"))
                       == calibrationReportDigest
                && calibrationReportDigest
                       == getObjProp(calibrationReportBinding, "reportDigest")
                              .toString().trim().toLowerCase(),
            "freeze calibration report state/digest is invalid");
    const auto calibrationInputs = getObjProp(calibrationReport, "inputBindings");
    const auto calibrationAnnotationSources = getObjProp(
        calibrationInputs, "annotationSourceBindings");
    const auto reportSelectionBinding = getObjProp(calibrationAnnotationSources,
                                                   "selectionContract");
    const auto calibrationRoster = getObjProp(calibrationInputs, "rosterProjection");
    require(getObjProp(getObjProp(calibrationInputs, "modelCard"), "sha256")
                .toString().trim().toLowerCase() == args.expectedModelCardSha256
                && getObjProp(getObjProp(calibrationInputs, "nativeArtifact"), "sha256")
                       .toString().trim().toLowerCase() == args.expectedNativeArtifactSha256
                && getObjProp(reportSelectionBinding, "sha256")
                       .toString().trim().toLowerCase()
                       == control.validationSelectionSnapshot.sha256
                && getObjProp(reportSelectionBinding, "selectionDigest")
                       .toString().trim().toLowerCase() == calibrationSelectionDigest
                && getObjProp(calibrationRoster, "algorithm").toString()
                       == "sha256-canonical-path-independent-roster-v1"
                && getObjProp(calibrationRoster, "sha256").toString().trim().toLowerCase()
                       == kOfficialValidationRosterProjectionSha256,
            "calibration report inputs differ from the frozen candidate/selection");
    const auto calibrationProvenance = getObjProp(calibrationReport, "buildProvenance");
    const auto calibrationExecutable = getObjProp(calibrationProvenance, "executable");
    require(getObjProp(calibrationExecutable, "sha256AtStart")
                .toString().trim().toLowerCase() == executable.sha256
                && getObjProp(calibrationExecutable, "sha256AtReport")
                       .toString().trim().toLowerCase() == executable.sha256
                && getObjProp(calibrationProvenance, "sourceCommit").toString()
                       == STRUKTURE_SOURCE_COMMIT
                && getObjProp(calibrationProvenance, "realtimeSourceManifestSha256")
                       .toString().trim().toLowerCase()
                       == String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256).toLowerCase()
                && getObjProp(calibrationProvenance, "finalEvaluationLedgerRoot").toString()
                       == canonicalFinalEvaluationLedgerRoot().getFullPathName(),
            "calibration evaluator/build identity differs from the final evaluator");
    const auto inferenceDigest = getObjProp(calibrationReport, "inferenceSeriesDigest");
    require(getObjProp(inferenceDigest, "sha256").toString().trim().toLowerCase()
                == getObjProp(getObjProp(calibration, "inferenceSeriesDigest"), "sha256")
                       .toString().trim().toLowerCase(),
            "freeze calibration inference-series digest differs from the report");
    const auto calibrationOnsetThreshold = calibrationBestThreshold(calibrationReport, "onset");
    const auto calibrationDrumsThreshold = calibrationBestThreshold(calibrationReport,
                                                                    "drumsLikelihood");
    require(exactFloor(calibrationOnsetThreshold, control.onsetThreshold)
                && exactFloor(calibrationDrumsThreshold, control.drumsThreshold)
                && exactFloor(finiteNumber(getObjProp(getObjProp(calibration, "onset"),
                                                      "threshold"),
                                           "frozen calibration onset threshold"),
                              control.onsetThreshold)
                && exactFloor(finiteNumber(getObjProp(getObjProp(calibration, "drumsLikelihood"),
                                                      "threshold"),
                                           "frozen calibration drums threshold"),
                              control.drumsThreshold),
            "frozen thresholds were not deterministically derived from validation calibration");

    require(getObjProp(control.reservation, "schema").toString()
                == "strukture.pulsenet.egmd_final_evaluation_reservation.v1"
                && getObjProp(control.reservation, "status").toString()
                       == "reserved_unconsumed",
            "final reservation schema/status mismatch");
    control.reservationId = getObjProp(control.reservation, "reservationId")
                                .toString().trim().toLowerCase();
    require(validSha256(control.reservationId)
                && canonicalDigest(withoutProperty(control.reservation, "reservationId"))
                       == control.reservationId
                && getObjProp(control.reservation, "freezeId").toString().trim().toLowerCase()
                       == control.freezeId
                && getObjProp(control.reservation, "finalSetId").toString().trim().toLowerCase()
                       == control.finalSetId
                && getObjProp(control.reservation, "finalSelectionDigest")
                       .toString().trim().toLowerCase() == control.selectionDigest,
            "final reservation identity does not recompute or bind the freeze/selection");
    const auto markerPath = getObjProp(control.reservation, "consumptionMarkerPath").toString();
    require(File::isAbsolutePath(markerPath)
                && File(markerPath).getFullPathName() == expectedMarker.getFullPathName(),
            "final reservation consumptionMarkerPath differs from the freeze-bound path");
    control.consumptionMarker = File(markerPath);
    require(! control.consumptionMarker.exists(),
            "final reservation was already consumed; held-out evaluation cannot be retried");
    return control;
}

void requireSnapshotBinding(const var& binding,
                            const Snapshot& snapshot,
                            const String& description)
{
    require(binding.isObject()
                && getObjProp(binding, "path").toString()
                       == snapshot.file.getFullPathName()
                && exactInt64(getObjProp(binding, "byteCount"),
                              description + " byteCount") == snapshot.bytes
                && getObjProp(binding, "sha256").toString().trim().toLowerCase()
                       == snapshot.sha256,
            description + " does not bind the exact file");
}

void requireCausalCliMatchesFrozenProfile(const Args& args,
                                          const CycleControl& control)
{
    require(args.eventExtraction.mode == control.eventExtractionMode
                && exactDoubleBits(args.eventExtraction.onsetActivationThreshold,
                            control.onsetThreshold)
                && exactDoubleBits(args.eventExtraction.drumsActivationThreshold,
                                   control.drumsThreshold)
                && exactDoubleBits(args.eventExtraction.releaseRatio,
                                   control.releaseRatio),
            "causal CLI mode/thresholds/releaseRatio differ from the frozen profile");
}

EventExtractionMode causalFinalProfileEventExtraction(const var& profile,
                                                       bool& legacyV2Profile)
{
    auto* profileObject = profile.getDynamicObject();
    require(profileObject != nullptr,
            "causal final threshold profile must be an object");
    if (! profileObject->hasProperty("eventExtraction"))
    {
        legacyV2Profile = true;
        return EventExtractionMode::causalThresholdV2;
    }
    legacyV2Profile = false;
    const auto declared = profileObject->getProperty("eventExtraction");
    require(declared.isString(),
            "causal final threshold profile eventExtraction must be an explicit string when present");
    const auto name = declared.toString();
    if (name == "causal-threshold-v2")
        return EventExtractionMode::causalThresholdV2;
    if (name == "causal-frame-v3")
        return EventExtractionMode::causalFrameV3;
    require(false, "causal final threshold profile eventExtraction is invalid");
    return EventExtractionMode::causalThresholdV2;
}

void runCausalFinalProfileSelfTest()
{
    Args args;
    args.eventExtraction.mode = EventExtractionMode::causalThresholdV2;
    args.eventExtraction.onsetActivationThreshold = 0.40;
    args.eventExtraction.drumsActivationThreshold = 0.50;
    args.eventExtraction.releaseRatio = 0.75;
    CycleControl control;
    control.eventExtractionMode = EventExtractionMode::causalThresholdV2;
    control.onsetThreshold = 0.40;
    control.drumsThreshold = 0.50;
    control.releaseRatio = 0.75;
    requireCausalCliMatchesFrozenProfile(args, control);
    for (int mutation = 0; mutation < 3; ++mutation)
    {
        auto changed = args;
        if (mutation == 0)
            changed.eventExtraction.onsetActivationThreshold = std::nextafter(0.40, 1.0);
        if (mutation == 1)
            changed.eventExtraction.drumsActivationThreshold = std::nextafter(0.50, 0.0);
        if (mutation == 2)
            changed.eventExtraction.releaseRatio = std::nextafter(0.75, 1.0);
        bool rejected = false;
        try
        {
            requireCausalCliMatchesFrozenProfile(changed, control);
        }
        catch (const std::runtime_error&)
        {
            rejected = true;
        }
        require(rejected,
                "causal-v2 final profile self-test accepted a CLI override");
    }

    Args frameArgs;
    frameArgs.eventExtraction.mode = EventExtractionMode::causalFrameV3;
    frameArgs.eventExtraction.onsetActivationThreshold = 0.40;
    frameArgs.eventExtraction.drumsActivationThreshold = 0.50;
    frameArgs.eventExtraction.releaseRatio = 1.0;
    CycleControl frameControl;
    frameControl.eventExtractionMode = EventExtractionMode::causalFrameV3;
    frameControl.onsetThreshold = 0.40;
    frameControl.drumsThreshold = 0.50;
    frameControl.releaseRatio = 1.0;
    requireCausalCliMatchesFrozenProfile(frameArgs, frameControl);
    auto wrongFrameMode = frameArgs;
    wrongFrameMode.eventExtraction.mode = EventExtractionMode::causalThresholdV2;
    bool rejectedWrongMode = false;
    try
    {
        requireCausalCliMatchesFrozenProfile(wrongFrameMode, frameControl);
    }
    catch (const std::runtime_error&)
    {
        rejectedWrongMode = true;
    }
    require(rejectedWrongMode,
            "causal-frame-v3 final profile self-test accepted a v2 CLI mode");

    bool legacyV2Profile = false;
    const var omittedExtraction(makeObj({}).get());
    require(causalFinalProfileEventExtraction(omittedExtraction, legacyV2Profile)
                == EventExtractionMode::causalThresholdV2
                && legacyV2Profile,
            "causal final profile self-test rejected an omitted historical v2 mode");
    for (const auto& invalidExtraction : { var(), var(0) })
    {
        const var explicitInvalid(makeObj({
            { "eventExtraction", invalidExtraction },
        }).get());
        bool rejectedExplicitInvalid = false;
        try
        {
            causalFinalProfileEventExtraction(explicitInvalid, legacyV2Profile);
        }
        catch (const std::runtime_error&)
        {
            rejectedExplicitInvalid = true;
        }
        require(rejectedExplicitInvalid,
                "causal final profile accepted explicit null/non-string eventExtraction as legacy v2");
    }
}

CycleControl loadCausalFinalCycleControlV2(const Args& args,
                                           const Snapshot& modelCardSnapshot,
                                           const File& trustedRoot)
{
    CycleControl control;
    control.causalV2 = true;
    control.freezeSnapshot = snapshotFile(
        args.freezeContract, kMaxCycleContractBytes, "causal-v2 freeze contract");
    control.reservationSnapshot = snapshotFile(
        args.finalReservation, kMaxCycleContractBytes, "causal-v2 final reservation");
    control.consumptionMarkerSnapshot = snapshotFile(
        args.finalConsumption, kMaxCycleContractBytes, "causal-v2 consumption marker");
    control.outcomeSnapshot = snapshotFile(
        args.finalOutcome, kMaxCycleContractBytes, "causal-v2 final outcome");
    require(control.freezeSnapshot.sha256 == args.expectedFreezeContractSha256
                && control.reservationSnapshot.sha256
                       == args.expectedFinalReservationSha256
                && control.consumptionMarkerSnapshot.sha256
                       == args.expectedFinalConsumptionSha256
                && control.outcomeSnapshot.sha256 == args.expectedFinalOutcomeSha256,
            "causal-v2 cycle-control SHA-256 mismatch");
    control.freeze = parseSnapshotJson(control.freezeSnapshot, "causal-v2 freeze contract");
    control.reservation = parseSnapshotJson(
        control.reservationSnapshot, "causal-v2 final reservation");
    const auto consumption = parseSnapshotJson(
        control.consumptionMarkerSnapshot, "causal-v2 consumption marker");
    control.outcome = parseSnapshotJson(control.outcomeSnapshot, "causal-v2 final outcome");
    rejectForbiddenKeys(control.freeze);
    rejectForbiddenKeys(control.reservation);
    rejectForbiddenKeys(consumption);
    rejectForbiddenKeys(control.outcome);

    require(getObjProp(control.freeze, "schema").toString()
                == "strukture.pulsenet.causal_event_calibration_freeze.v3"
                && getObjProp(control.freeze, "status").toString()
                       == "causal_thresholds_frozen_final40_unopened"
                && exactTrue(control.freeze, "qualityThresholdsFrozen")
                && exactFalse(control.freeze, "finalEvaluationConsumed")
                && exactFalse(control.freeze, "humanApprovalRequired")
                && exactFalse(control.freeze, "humanVerificationRequired")
                && exactFalse(control.freeze, "promotionReady"),
            "causal-v2 freeze schema/status is invalid");
    control.freezeId = getObjProp(control.freeze, "freezeId").toString().trim().toLowerCase();
    require(validSha256(control.freezeId)
                && canonicalDigest(withoutProperty(control.freeze, "freezeId"))
                       == control.freezeId,
            "causal-v2 freezeId does not recompute");
    const auto fresh = getObjProp(control.freeze, "freshHoldout");
    const auto planBinding = getObjProp(fresh, "validationHoldoutPlan");
    const auto materializationBinding = getObjProp(fresh, "finalSetMaterialization");
    control.finalSetId = getObjProp(fresh, "logicalFinalSetId").toString().trim().toLowerCase();
    control.materializedFinalSetId = getObjProp(
        materializationBinding, "materializedFinalSetId").toString().trim().toLowerCase();
    require(fresh.isObject() && validSha256(control.finalSetId)
                && validSha256(control.materializedFinalSetId)
                && exactInt64(getObjProp(fresh, "calibrationGroupCount"),
                              "causal-v2 calibrationGroupCount") == 77
                && exactInt64(getObjProp(fresh, "finalGroupCount"),
                              "causal-v2 finalGroupCount") == 40
                && exactInt64(getObjProp(fresh, "frozenFinalAliasCount"),
                              "causal-v2 frozenFinalAliasCount") == 1720
                && exactTrue(fresh, "oneUseRequired")
                && exactFalse(fresh, "annotationsOpened")
                && exactTrue(fresh, "annotationAccessRequiresAtomicReservation")
                && getObjProp(fresh, "trustedLedgerRoot").toString()
                       == trustedRoot.getFullPathName()
                && exactFalse(fresh, "reserved") && exactFalse(fresh, "consumed"),
            "causal-v2 fresh holdout contract is invalid");

    const File holdoutPlanFile(getObjProp(planBinding, "path").toString());
    const File materializationFile(getObjProp(materializationBinding, "path").toString());
    requireNoSymlinkChain(holdoutPlanFile, "causal-v2 holdout plan");
    requireNoSymlinkChain(materializationFile, "causal-v2 final materialization");
    control.holdoutPlanSnapshot = snapshotFile(
        holdoutPlanFile,
        kMaxCycleContractBytes * 8,
        "causal-v2 holdout plan");
    control.finalMaterializationSnapshot = snapshotFile(
        materializationFile,
        kMaxCycleContractBytes * 8,
        "causal-v2 final materialization");
    requireSnapshotBinding(planBinding, control.holdoutPlanSnapshot,
                           "causal-v2 holdout plan");
    requireSnapshotBinding(materializationBinding,
                           control.finalMaterializationSnapshot,
                           "causal-v2 final materialization");
    control.holdoutPlan = parseSnapshotJson(
        control.holdoutPlanSnapshot, "causal-v2 holdout plan");
    control.finalMaterialization = parseSnapshotJson(
        control.finalMaterializationSnapshot, "causal-v2 final materialization");
    const auto planDigest = getObjProp(control.holdoutPlan, "planDigest");
    require(getObjProp(control.holdoutPlan, "schema").toString()
                == "strukture.pulsenet.egmd_validation_holdout_plan.v1"
                && validSha256(getObjProp(planDigest, "sha256").toString())
                && canonicalDigest(withoutProperty(control.holdoutPlan, "planDigest"))
                       == getObjProp(planDigest, "sha256").toString().trim().toLowerCase()
                && getObjProp(planBinding, "planDigest").toString().trim().toLowerCase()
                       == getObjProp(planDigest, "sha256").toString().trim().toLowerCase()
                && getObjProp(control.holdoutPlan, "finalSetId").toString().trim().toLowerCase()
                       == control.finalSetId,
            "causal-v2 holdout plan identity is invalid");
    const auto materializedId = getObjProp(
        control.finalMaterialization, "materializedFinalSetId").toString().trim().toLowerCase();
    const auto materializedAliases = getObjProp(control.finalMaterialization, "aliases");
    auto* materializedAliasArray = materializedAliases.getArray();
    require(getObjProp(control.finalMaterialization, "schema").toString()
                == "strukture.pulsenet.egmd_validation_final_set_materialization.v1"
                && getObjProp(control.finalMaterialization, "dataset").toString() == "E-GMD"
                && getObjProp(control.finalMaterialization, "datasetRelease").toString()
                       == "v1.0.0"
                && getObjProp(control.finalMaterialization, "logicalFinalSetId")
                       .toString().trim().toLowerCase() == control.finalSetId
                && exactTrue(control.finalMaterialization, "assetBytesResolved")
                && exactInt64(getObjProp(control.finalMaterialization, "aliasCount"),
                              "causal-v2 materialization aliasCount") == 1720
                && materializedAliasArray != nullptr
                && materializedAliasArray->size() == 1720
                && getObjProp(control.finalMaterialization, "aliasesSha256")
                       .toString().trim().toLowerCase()
                       == canonicalDigest(materializedAliases)
                && materializedId == control.materializedFinalSetId
                && canonicalDigest(withoutProperty(
                       control.finalMaterialization, "materializedFinalSetId"))
                       == materializedId,
            "causal-v2 final materialization identity is invalid");

    const auto profile = getObjProp(control.freeze, "thresholdProfile");
    control.thresholdProfileId = getObjProp(
        profile, "thresholdProfileId").toString().trim().toLowerCase();
    control.releaseRatio = finiteNumber(
        getObjProp(profile, "releaseRatio"), "causal-v2 releaseRatio");
    bool legacyV2Profile = false;
    control.eventExtractionMode = causalFinalProfileEventExtraction(
        profile, legacyV2Profile);
    const auto readCausalHead = [&] (const Identifier& key,
                                     double& threshold,
                                     double& minimumPrecision,
                                     double& minimumRecall) {
        const auto head = getObjProp(profile, key);
        threshold = finiteNumber(
            getObjProp(head, "activationThreshold"), key.toString() + " activationThreshold");
        minimumPrecision = finiteNumber(
            getObjProp(head, "minimumPrecision"), key.toString() + " minimumPrecision");
        minimumRecall = finiteNumber(
            getObjProp(head, "minimumRecall"), key.toString() + " minimumRecall");
        require(head.isObject() && threshold > 0.0 && threshold <= 1.0
                    && exactDoubleBits(minimumPrecision, kFrozenMinimumPrecision)
                    && exactDoubleBits(minimumRecall, kFrozenMinimumRecall),
                key.toString() + " causal frozen head is invalid");
    };
    readCausalHead("onset", control.onsetThreshold,
                   control.onsetMinimumPrecision, control.onsetMinimumRecall);
    readCausalHead("drumsLikelihood", control.drumsThreshold,
                   control.drumsMinimumPrecision, control.drumsMinimumRecall);
    require(profile.isObject() && validSha256(control.thresholdProfileId)
                && canonicalDigest(withoutProperty(profile, "thresholdProfileId"))
                       == control.thresholdProfileId
                && getObjProp(profile, "scoreAvailability").toString()
                       == "feature_frame_end"
                && exactDoubleBits(
                       finiteNumber(getObjProp(profile, "primaryToleranceMs"),
                                    "causal primaryToleranceMs"),
                       100.0)
                && control.releaseRatio > 0.0 && control.releaseRatio <= 1.0,
            "causal threshold profile is invalid");
    if (legacyV2Profile)
    {
        require(getObjProp(profile, "extractor").toString()
                       == kCausalThresholdExtractorV2
                    && exactFalse(profile, "futureFrameLookahead"),
                "legacy causal-threshold-v2 profile is invalid");
    }
    else
    {
        require(getObjProp(profile, "maximumEventsPerFramePerHead").isInt()
                    || getObjProp(profile, "maximumEventsPerFramePerHead").isInt64(),
                "causal profile maximumEventsPerFramePerHead must be an integer");
        require(getObjProp(profile, "futureLookaheadFrames").isInt()
                    || getObjProp(profile, "futureLookaheadFrames").isInt64(),
                "causal profile futureLookaheadFrames must be an integer");
        require(getObjProp(profile, "refractoryFrames").isInt()
                    || getObjProp(profile, "refractoryFrames").isInt64(),
                "causal profile refractoryFrames must be an integer");
        require(exactInt64(getObjProp(profile, "maximumEventsPerFramePerHead"),
                           "causal maximumEventsPerFramePerHead") == 1
                    && exactInt64(getObjProp(profile, "futureLookaheadFrames"),
                                  "causal futureLookaheadFrames") == 0
                    && exactInt64(getObjProp(profile, "refractoryFrames"),
                                  "causal refractoryFrames") == 0
                    && finiteNumber(getObjProp(profile, "thresholdStep"),
                                    "causal thresholdStep") > 0.0
                    && finiteNumber(getObjProp(profile, "thresholdStep"),
                                    "causal thresholdStep") <= 0.25,
                "causal threshold profile frame/selection contract is invalid");
        if (control.eventExtractionMode == EventExtractionMode::causalFrameV3)
        {
            const auto frameContract = getObjProp(profile, "featureFrameContract");
            const auto foldAssignmentSha = getObjProp(
                profile, "robustFoldAssignmentSha256").toString().trim().toLowerCase();
            require(getObjProp(profile, "extractor").toString()
                           == kCausalFrameExtractorV3
                        && getObjProp(profile, "candidateRule").toString()
                           == kCausalFrameCandidateRuleV3
                        && exactDoubleBits(control.releaseRatio, 1.0)
                        && exactFalse(profile, "releaseThresholdUsed")
                        && getObjProp(profile, "rearmPolicy").toString()
                           == "stateless_each_frame"
                        && getObjProp(profile, "selectionAlgorithm").toString()
                           == kCausalFrameSelectionAlgorithmV3
                        && getObjProp(profile, "fixedThresholdMatchingAlgorithm").toString()
                           == kFixedThresholdMatchingAlgorithmV1
                        && getObjProp(profile, "robustFoldAssignmentAlgorithm").toString()
                           == kRobustFoldAssignmentAlgorithmV1
                        && validSha256(foldAssignmentSha)
                        && exactInt64(getObjProp(profile, "robustFoldCount"),
                                      "causal-frame-v3 robustFoldCount") == 7
                        && exactInt64(getObjProp(profile, "robustGroupCount"),
                                      "causal-frame-v3 robustGroupCount") == 77
                        && exactDoubleBits(
                               finiteNumber(
                                   getObjProp(profile, "robustEveryFoldMinimumPrecision"),
                                   "causal-frame-v3 robustEveryFoldMinimumPrecision"),
                               kFrozenMinimumPrecision)
                        && exactDoubleBits(
                               finiteNumber(
                                   getObjProp(profile, "robustEveryFoldMinimumRecall"),
                                   "causal-frame-v3 robustEveryFoldMinimumRecall"),
                               kFrozenMinimumRecall)
                        && exactTrue(profile, "robustNeighborPlateauRequired")
                        && exactDoubleBits(
                               finiteNumber(
                                   getObjProp(profile, "selectionMinimumPrecision"),
                                   "causal-frame-v3 selectionMinimumPrecision"),
                               kCausalFrameSelectionMinimumPrecision)
                        && exactDoubleBits(
                               finiteNumber(
                                   getObjProp(profile, "selectionMinimumRecall"),
                                   "causal-frame-v3 selectionMinimumRecall"),
                               kCausalFrameSelectionMinimumRecall),
                    "causal-frame-v3 threshold profile is invalid");
            require(frameContract.isObject()
                        && getObjProp(frameContract, "schema").toString()
                           == "strukture.audio.frame_contract.v1"
                        && getObjProp(frameContract, "id").toString()
                           == kExactSampleClockFrameContractId
                        && exactInt64(getObjProp(frameContract, "frameRateHz"),
                                      "feature frameRateHz") == 15
                        && getObjProp(frameContract, "boundaryRule").toString()
                           == kExactSampleClockBoundaryRule
                        && exactTrue(frameContract, "includeFinalPartial")
                        && getObjProp(frameContract, "finalPartialRule").toString()
                           == "clip_end_to_total_samples",
                    "causal-frame-v3 feature-frame contract is invalid");
            for (const auto* headName : { "onset", "drumsLikelihood" })
            {
                const auto robustness = getObjProp(
                    getObjProp(profile, headName), "robustValidation");
                auto* neighborThresholds = getObjProp(
                    robustness, "neighborThresholds").getArray();
                require(robustness.isObject()
                            && getObjProp(robustness, "foldAssignmentSha256")
                                   .toString().trim().toLowerCase() == foldAssignmentSha
                            && exactInt64(getObjProp(robustness, "foldCount"),
                                          String(headName) + " foldCount") == 7
                            && exactInt64(getObjProp(robustness, "groupCount"),
                                          String(headName) + " groupCount") == 77
                            && finiteNumber(
                                   getObjProp(robustness, "minimumFoldPrecision"),
                                   String(headName) + " minimumFoldPrecision")
                                   >= kFrozenMinimumPrecision
                            && finiteNumber(
                                   getObjProp(robustness, "minimumFoldRecall"),
                                   String(headName) + " minimumFoldRecall")
                                   >= kFrozenMinimumRecall
                            && exactTrue(robustness, "neighborPlateauPass")
                            && exactTrue(robustness, "allFoldsPass")
                            && neighborThresholds != nullptr
                            && neighborThresholds->size() == 2,
                        String(headName) + " robust validation proof is invalid");
            }
        }
        else
        {
            require(getObjProp(profile, "extractor").toString()
                           == kCausalThresholdExtractorV2
                        && getObjProp(profile, "candidateRule").toString()
                           == "causal_inactive_to_active_threshold_crossing"
                        && exactTrue(profile, "releaseThresholdUsed")
                        && getObjProp(profile, "rearmPolicy").toString()
                           == "score_below_release_threshold"
                        && getObjProp(profile, "selectionAlgorithm").toString()
                           == kCausalThresholdSelectionAlgorithmV2,
                    "expanded causal-threshold-v2 profile is invalid");
        }
    }
    requireCausalCliMatchesFrozenProfile(args, control);
    control.qualityThresholdsFrozen = true;

    const auto reservationId = getObjProp(
        control.reservation, "reservationId").toString().trim().toLowerCase();
    const auto reservationFreeze = getObjProp(control.reservation, "freeze");
    require(trustedRoot != File{}
                && File::isAbsolutePath(trustedRoot.getFullPathName()),
            "causal-v2 trusted ledger root is disabled or not absolute");
    requireNoSymlinkChain(trustedRoot, "causal-v2 trusted ledger root");
    require(trustedRoot.isDirectory(), "causal-v2 trusted ledger root is unavailable");
#if JUCE_MAC || JUCE_LINUX
    struct stat ledgerStatus {};
    require(::stat(trustedRoot.getFullPathName().toRawUTF8(), &ledgerStatus) == 0
                && S_ISDIR(ledgerStatus.st_mode)
                && (ledgerStatus.st_mode & 0077) == 0,
            "causal-v2 trusted ledger root must be private (mode 0700)");
#endif
    const auto stem = control.finalSetId + ".causal-final40-v2";
    const auto expectedReservation = trustedRoot.getChildFile(stem + ".reservation.json");
    const auto expectedConsumption = trustedRoot.getChildFile(stem + ".consumed.json");
    const auto expectedAnnotations = trustedRoot.getChildFile(stem + ".annotations.json");
    const auto expectedOutcome = trustedRoot.getChildFile(stem + ".outcome.json");
    const auto expectedEvaluationMarker = trustedRoot.getChildFile(
        stem + ".evaluation-started.json");
    const auto expectedEvaluationReport = trustedRoot.getChildFile(
        stem + ".evaluation-report.json");
    const auto reservationEventExtraction = getObjProp(
        control.reservation, "eventExtraction");
    const bool reservationExtractionMatches = legacyV2Profile
        ? (reservationEventExtraction.isVoid()
            || reservationEventExtraction.isUndefined()
            || reservationEventExtraction.toString() == "causal-threshold-v2")
        : reservationEventExtraction.toString()
            == eventExtractionName(control.eventExtractionMode);
    require(getObjProp(control.reservation, "schema").toString()
                == "strukture.pulsenet.egmd_causal_final40_reservation.v2"
                && getObjProp(control.reservation, "status").toString()
                       == "reserved_semantic_annotation_access_not_started"
                && validSha256(reservationId)
                && canonicalDigest(withoutProperty(control.reservation, "reservationId"))
                       == reservationId
                && args.finalReservation.getFullPathName()
                       == expectedReservation.getFullPathName()
                && args.finalConsumption.getFullPathName()
                       == expectedConsumption.getFullPathName()
                && args.annotations.getFullPathName()
                       == expectedAnnotations.getFullPathName()
                && args.finalOutcome.getFullPathName()
                       == expectedOutcome.getFullPathName()
                && args.out.getFullPathName()
                       == expectedEvaluationReport.getFullPathName()
                && getObjProp(control.reservation, "reservationPath").toString()
                       == expectedReservation.getFullPathName()
                && getObjProp(control.reservation, "consumptionMarkerPath").toString()
                       == expectedConsumption.getFullPathName()
                && getObjProp(control.reservation, "annotationsPath").toString()
                       == expectedAnnotations.getFullPathName()
                && getObjProp(control.reservation, "outcomePath").toString()
                       == expectedOutcome.getFullPathName()
                && getObjProp(control.reservation, "evaluationMarkerPath").toString()
                       == expectedEvaluationMarker.getFullPathName()
                && getObjProp(control.reservation, "evaluationReportPath").toString()
                       == expectedEvaluationReport.getFullPathName()
                && getObjProp(control.reservation, "ledgerDirectory").toString()
                       == trustedRoot.getFullPathName()
                && getObjProp(control.reservation, "logicalFinalSetId").toString()
                       == control.finalSetId
                && getObjProp(control.reservation, "materializedFinalSetId").toString()
                       == control.materializedFinalSetId
                && getObjProp(control.reservation, "thresholdProfileId").toString()
                       == control.thresholdProfileId
                && reservationExtractionMatches
                && exactFalse(control.reservation, "humanApprovalRequired")
                && exactFalse(control.reservation, "humanVerificationRequired")
                && exactFalse(control.reservation, "promotionReady"),
            "causal-v2 reservation identity/path contract is invalid");
    require(! expectedEvaluationMarker.exists()
                && ! expectedEvaluationMarker.isSymbolicLink()
                && ! expectedEvaluationReport.exists()
                && ! expectedEvaluationReport.isSymbolicLink(),
            "causal-v2 final evaluation was already started; retry is forbidden");
    control.evaluationMarker = expectedEvaluationMarker;
    const auto accessPolicy = getObjProp(control.reservation, "accessPolicy");
    require(accessPolicy.isObject()
                && exactTrue(accessPolicy, "preReservationOpaqueAssetHashingAllowed")
                && exactFalse(accessPolicy, "preReservationMidiByteRetentionAllowed")
                && exactFalse(accessPolicy, "preReservationSemanticMidiParsingAllowed")
                && exactFalse(accessPolicy, "preReservationAnnotationGenerationAllowed")
                && exactFalse(accessPolicy, "preReservationScoringAllowed")
                && exactFalse(accessPolicy, "preReservationEvaluationAllowed")
                && getObjProp(accessPolicy, "semanticAnnotationAccess").toString()
                       == "not_started",
            "causal-v2 pre-claim semantic/annotation access policy is invalid");
    requireSnapshotBinding(reservationFreeze, control.freezeSnapshot,
                           "causal-v2 reservation freeze");
    require(getObjProp(reservationFreeze, "freezeId").toString() == control.freezeId,
            "causal-v2 reservation freezeId differs");
    requireSnapshotBinding(getObjProp(control.reservation, "modelCard"),
                           modelCardSnapshot,
                           "causal-v2 reservation model card");
    const auto reservedNative = getObjProp(control.reservation, "nativeArtifact");
    require(getObjProp(reservedNative, "sha256").toString().trim().toLowerCase()
                == args.expectedNativeArtifactSha256,
            "causal-v2 reservation native artifact differs");

    // Bind the exact app-runtime state machine and calibrated checkpoint
    // identity before this evaluator publishes its one-use evaluation marker.
    const auto modelCard = parseSnapshotJson(
        modelCardSnapshot, "causal-v2 reserved model card");
    const auto nativeArtifactFile = resolveNativeArtifact(modelCard, args.modelCard);
    control.nativeArtifactSnapshot = snapshotFile(
        nativeArtifactFile, kMaxNativeArtifactBytes,
        "causal-v2 reserved native artifact");
    requireSnapshotBinding(
        reservedNative, control.nativeArtifactSnapshot,
        "causal-v2 reserved native artifact");
    require(control.nativeArtifactSnapshot.sha256
                == args.expectedNativeArtifactSha256
                && getObjProp(modelCard, "nativeArtifactSha256")
                       .toString().trim().toLowerCase()
                       == control.nativeArtifactSnapshot.sha256
                && getObjProp(modelCard, "thresholdProfileId").toString()
                       == control.thresholdProfileId
                && (control.eventExtractionMode != EventExtractionMode::causalFrameV3
                    || canonicalJson(getObjProp(modelCard, "eventThresholdProfile"))
                           == canonicalJson(profile)),
            "causal-v2 model card does not bind the frozen runtime profile");
    const auto native = parseSnapshotJson(
        control.nativeArtifactSnapshot, "causal-v2 reserved native artifact");
    const auto candidate = getObjProp(control.freeze, "candidate");
    const auto frozenVersion = getObjProp(candidate, "modelVersionContract");
    const auto nativeContracts = getObjProp(native, "trainingContracts");
    const auto nativeTargets = getObjProp(nativeContracts, "targets");
    const auto nativeVersion = getObjProp(nativeContracts, "version");
    const auto onsetTargets = getObjProp(nativeTargets, "onset");
    const auto drumsTargets = getObjProp(nativeTargets, "drumsLikelihood");
    const auto nativeLayerNorm = getObjProp(native, "layerNorm");
    const auto* nativeObject = native.getDynamicObject();
    require(getObjProp(native, "schema").toString()
                == "strukture.realtime.native_gru.v2"
                && getObjProp(native, "artifactFormat").toString()
                       == "native_gru_json"
                && getObjProp(native, "featureSchemaVersion").toString()
                       == "strukture.realtime.native_gru.v2"
                && exactInt64(getObjProp(native, "inputDim"),
                              "causal-v2 native inputDim") == 7
                && exactInt64(getObjProp(native, "outputDim"),
                              "causal-v2 native outputDim") == 10
                && canonicalJson(getObjProp(native, "featureNames"))
                       == "[\"rms\",\"lowBand\",\"midBand\",\"highBand\","
                          "\"derivative\",\"zeroCrossing\",\"spectralFlux\"]"
                && canonicalJson(getObjProp(native, "valueNames"))
                       == "[\"low\",\"mid\",\"high\",\"energy\",\"onset\","
                          "\"bassLikelihood\",\"drumsLikelihood\",\"vocalLikelihood\","
                          "\"otherLikelihood\",\"tempoConfidence\"]"
                && nativeLayerNorm.isObject()
                && exactDoubleBits(
                       finiteNumber(getObjProp(nativeLayerNorm, "eps"),
                                    "causal-v2 native layerNorm.eps"),
                       1.0e-5)
                && nativeObject != nullptr
                && ! nativeObject->hasProperty("outputCalibration")
                && getObjProp(native, "modelId").toString()
                       == getObjProp(candidate, "modelId").toString()
                && getObjProp(native, "modelVersion").toString()
                       == getObjProp(candidate, "modelVersion").toString()
                && getObjProp(modelCard, "modelVersionContract").isObject()
                && frozenVersion.isObject()
                && canonicalJson(getObjProp(modelCard, "modelVersionContract"))
                       == canonicalJson(frozenVersion)
                && nativeVersion.isObject()
                && canonicalJson(nativeVersion) == canonicalJson(frozenVersion)
                && canonicalJson(getObjProp(native, "eventThresholdProfile"))
                       == canonicalJson(profile)
                && nativeTargets.isObject()
                && getObjProp(nativeTargets, "schema").toString()
                       == "strukture.pulsenet.causal_event_targets.v1"
                && getObjProp(nativeTargets, "segmentStrategy").toString()
                       == "dense"
                && exactFalse(nativeTargets, "preEventPositiveAllowed")
                && getObjProp(onsetTargets, "shape").toString()
                       == "causal_binary_impulse"
                && exactInt64(getObjProp(onsetTargets, "positiveFrameCount"),
                              "causal-v2 native onset positiveFrameCount") == 1
                && getObjProp(drumsTargets, "shape").toString()
                       == "causal_binary_impulse"
                && exactInt64(getObjProp(drumsTargets, "positiveFrameCount"),
                              "causal-v2 native drums positiveFrameCount") == 1
                && exactInt64(getObjProp(drumsTargets, "releaseFrames"),
                              "causal-v2 native drums releaseFrames") == 0,
            "causal-v2 native artifact is not the frozen dense-causal app runtime");

    control.reservationId = reservationId;
    const auto consumptionId = getObjProp(
        consumption, "consumptionId").toString().trim().toLowerCase();
    control.consumptionId = consumptionId;
    require(getObjProp(consumption, "schema").toString()
                == "strukture.pulsenet.egmd_causal_final40_consumption.v2"
                && getObjProp(consumption, "status").toString()
                       == "consumed_semantic_annotation_access_started_no_retry"
                && validSha256(consumptionId)
                && canonicalDigest(withoutProperty(consumption, "consumptionId"))
                       == consumptionId
                && getObjProp(consumption, "reservationId").toString() == reservationId
                && getObjProp(consumption, "freezeId").toString() == control.freezeId
                && getObjProp(consumption, "logicalFinalSetId").toString()
                       == control.finalSetId
                && getObjProp(consumption, "materializedFinalSetId").toString()
                       == control.materializedFinalSetId
                && getObjProp(consumption, "annotationsPath").toString()
                       == expectedAnnotations.getFullPathName()
                && getObjProp(consumption, "accessBoundary").toString()
                       == "semantic_midi_parse_annotation_generation_and_evaluation"
                && getObjProp(consumption, "semanticAnnotationAccess").toString()
                       == "started"
                && getObjProp(consumption, "startedAt").toString().isNotEmpty()
                && exactFalse(consumption, "retryAllowed"),
            "causal-v2 durable consumption marker is invalid");
    const auto outcomeId = getObjProp(
        control.outcome, "outcomeId").toString().trim().toLowerCase();
    const auto outcomeAnnotations = getObjProp(control.outcome, "annotations");
    require(getObjProp(control.outcome, "schema").toString()
                == "strukture.pulsenet.egmd_causal_final40_outcome.v2"
                && getObjProp(control.outcome, "status").toString()
                       == "final40_annotations_ready_consumed_no_retry"
                && validSha256(outcomeId)
                && canonicalDigest(withoutProperty(control.outcome, "outcomeId"))
                       == outcomeId
                && getObjProp(control.outcome, "reservationId").toString()
                       == reservationId
                && getObjProp(control.outcome, "consumptionId").toString()
                       == consumptionId
                && getObjProp(control.outcome, "logicalFinalSetId").toString()
                       == control.finalSetId
                && getObjProp(control.outcome, "finishedAt").toString().isNotEmpty()
                && exactFalse(control.outcome, "retryAllowed")
                && getObjProp(control.outcome, "error").isVoid()
                && outcomeAnnotations.isObject()
                && getObjProp(outcomeAnnotations, "path").toString()
                       == expectedAnnotations.getFullPathName()
                && exactInt64(getObjProp(outcomeAnnotations, "byteCount"),
                              "causal-v2 outcome annotation byteCount") > 0
                && exactInt64(getObjProp(outcomeAnnotations, "byteCount"),
                              "causal-v2 outcome annotation byteCount")
                       <= kMaxAnnotationsBytes
                && validSha256(getObjProp(outcomeAnnotations, "sha256").toString())
                && validSha256(getObjProp(outcomeAnnotations, "manifestId").toString()),
            "causal-v2 successful final outcome is invalid");
    return control;
}

ValidatedInputs validateCausalFinalInputsV2(const Args& args,
                                            const Snapshot& modelCardSnapshot,
                                            const Snapshot& annotationSnapshot,
                                            const CycleControl& cycle)
{
    ValidatedInputs validated;
    validated.expectedRenderCount = 40;
    validated.evaluationRole = "fresh_validation_final";
    validated.modelCard = parseSnapshotJson(modelCardSnapshot, "causal-v2 model card");
    validated.annotations = parseSnapshotJson(
        annotationSnapshot, "causal-v2 final40 annotations");
    rejectForbiddenKeys(validated.annotations);
    validated.modelId = getObjProp(validated.modelCard, "modelId").toString().trim();
    validated.modelVersion = getObjProp(validated.modelCard, "modelVersion").toString().trim();
    const auto candidate = getObjProp(cycle.freeze, "candidate");
    require(validated.modelId == getObjProp(candidate, "modelId").toString()
                && validated.modelVersion == getObjProp(candidate, "modelVersion").toString()
                && exactTrue(validated.modelCard, "candidateTrainingOnly")
                && exactFalse(validated.modelCard, "promotionAuthorized")
                && exactFalse(validated.modelCard, "promotionReady"),
            "causal-v2 model card differs from the frozen candidate");
    const auto nativeArtifactFile = resolveNativeArtifact(validated.modelCard, args.modelCard);
    validated.nativeArtifact = snapshotFile(
        nativeArtifactFile, kMaxNativeArtifactBytes, "causal-v2 native artifact");
    require(validated.nativeArtifact.sha256 == args.expectedNativeArtifactSha256,
            "causal-v2 native-artifact SHA-256 mismatch");
    requireSnapshotBinding(getObjProp(cycle.reservation, "nativeArtifact"),
                           validated.nativeArtifact,
                           "causal-v2 reserved native artifact");

    const auto manifestId = getObjProp(
        validated.annotations, "manifestId").toString().trim().toLowerCase();
    const auto outcomeAnnotations = getObjProp(cycle.outcome, "annotations");
    requireSnapshotBinding(outcomeAnnotations, annotationSnapshot,
                           "causal-v2 outcome annotations");
    require(getObjProp(outcomeAnnotations, "manifestId").toString()
                == manifestId,
            "causal-v2 outcome annotation manifest differs");
    require(getObjProp(validated.annotations, "schema").toString()
                == "strukture.pulsenet.egmd_causal_final40_annotations.v2"
                && getObjProp(validated.annotations, "dataset").toString() == "E-GMD"
                && getObjProp(validated.annotations, "datasetRelease").toString()
                       == "v1.0.0"
                && getObjProp(validated.annotations, "status").toString()
                       == "publisher_final40_annotations_ready_one_use_consumed"
                && getObjProp(validated.annotations, "purpose").toString()
                       == "publisher_causal_final_evaluation_only"
                && getObjProp(validated.annotations, "evaluationRole").toString()
                       == validated.evaluationRole
                && getObjProp(validated.annotations, "logicalFinalSetId").toString()
                       == cycle.finalSetId
                && getObjProp(validated.annotations, "materializedFinalSetId").toString()
                       == cycle.materializedFinalSetId
                && exactInt64(getObjProp(validated.annotations, "renderCount"),
                              "causal-v2 annotation renderCount") == 40
                && exactInt64(getObjProp(validated.annotations, "sourceGroupCount"),
                              "causal-v2 annotation sourceGroupCount") == 40
                && exactFalse(validated.annotations, "humanApprovalRequired")
                && exactFalse(validated.annotations, "humanVerificationRequired")
                && exactFalse(validated.annotations, "trainingEligible")
                && exactFalse(validated.annotations, "promotionReady")
                && exactTrue(validated.annotations, "finalEvaluationConsumed")
                && validSha256(manifestId)
                && canonicalDigest(withoutProperty(validated.annotations, "manifestId"))
                       == manifestId,
            "causal-v2 final40 annotation contract is invalid");
    rawTargets(getObjProp(validated.annotations, "rawSignalTargets"),
               "causal-v2 annotation rawSignalTargets");
    const auto sources = getObjProp(validated.annotations, "sourceBindings");
    requireSnapshotBinding(getObjProp(sources, "validationHoldoutPlan"),
                           cycle.holdoutPlanSnapshot,
                           "causal-v2 annotation holdout plan");
    requireSnapshotBinding(getObjProp(sources, "finalSetMaterialization"),
                           cycle.finalMaterializationSnapshot,
                           "causal-v2 annotation final materialization");
    const auto reservationBinding = getObjProp(sources, "reservation");
    const auto consumptionBinding = getObjProp(sources, "consumption");
    require(getObjProp(reservationBinding, "path").toString()
                == cycle.reservationSnapshot.file.getFullPathName()
                && getObjProp(reservationBinding, "reservationId").toString()
                       == cycle.reservationId
                && getObjProp(consumptionBinding, "path").toString()
                       == cycle.consumptionMarkerSnapshot.file.getFullPathName()
                && getObjProp(consumptionBinding, "consumptionId").toString()
                       == cycle.consumptionId,
            "causal-v2 annotations do not bind reservation/consumption evidence");
    const auto parserBinding = getObjProp(sources, "parserSource");
    auto parserSnapshot = snapshotIdentityFile(
        File(getObjProp(parserBinding, "path").toString()),
        exactInt64(getObjProp(parserBinding, "byteCount"),
                   "causal-v2 parser byteCount"),
        "causal-v2 MIDI parser source");
    requireSnapshotBinding(parserBinding, parserSnapshot, "causal-v2 MIDI parser source");
    validated.nestedSources.push_back(std::move(parserSnapshot));

    const auto allocation = getObjProp(cycle.holdoutPlan, "allocation");
    const auto finalAllocation = getObjProp(allocation, "final");
    const auto frozenAliasGroupsValue = getObjProp(finalAllocation, "frozenAliasGroups");
    const auto allFinalRenderIdsValue = getObjProp(finalAllocation, "allFinalRenderIds");
    auto* selectedRows = getObjProp(finalAllocation, "selectedRenders").getArray();
    auto* frozenAliasGroups = frozenAliasGroupsValue.getArray();
    auto* allFinalRenderIds = allFinalRenderIdsValue.getArray();
    auto* materializedAliases = getObjProp(cycle.finalMaterialization, "aliases").getArray();
    auto* annotationRows = getObjProp(validated.annotations, "rows").getArray();
    auto* semanticRows = getObjProp(validated.annotations, "semanticAliasIndex").getArray();
    require(selectedRows != nullptr && selectedRows->size() == 40
                && frozenAliasGroups != nullptr && frozenAliasGroups->size() == 40
                && allFinalRenderIds != nullptr && allFinalRenderIds->size() == 1720
                && materializedAliases != nullptr && materializedAliases->size() == 1720
                && annotationRows != nullptr && annotationRows->size() == 40
                && semanticRows != nullptr && semanticRows->size() == 40,
            "causal-v2 final40 row inventories are invalid");

    struct PlannedFinalAlias
    {
        String performanceId;
        String sourceGroupId;
        String renderId;
        String kitName;
        String audioRelativePath;
        String midiRelativePath;
    };
    std::map<String, PlannedFinalAlias> plannedByRender;
    std::vector<String> plannedRenderIds;
    for (const auto& group : *frozenAliasGroups)
    {
        const auto performanceId = getObjProp(group, "performanceId").toString();
        const auto sourceGroupId = getObjProp(group, "sourceGroupId").toString();
        const auto aliasesValue = getObjProp(group, "aliases");
        auto* aliases = aliasesValue.getArray();
        require(group.isObject() && performanceId.isNotEmpty()
                    && sourceGroupId.isNotEmpty()
                    && exactInt64(getObjProp(group, "aliasCount"),
                                  "causal-v2 frozen group aliasCount") == 43
                    && aliases != nullptr && aliases->size() == 43
                    && getObjProp(group, "aliasesSha256").toString().trim().toLowerCase()
                           == canonicalDigest(aliasesValue),
                "causal-v2 frozen final alias group is invalid");
        for (const auto& alias : *aliases)
        {
            PlannedFinalAlias planned {
                performanceId,
                sourceGroupId,
                getObjProp(alias, "renderId").toString(),
                getObjProp(alias, "kitName").toString(),
                getObjProp(alias, "audioRelativePath").toString(),
                getObjProp(alias, "midiRelativePath").toString(),
            };
            require(alias.isObject() && planned.renderId.isNotEmpty()
                        && planned.kitName.isNotEmpty()
                        && planned.audioRelativePath.isNotEmpty()
                        && planned.midiRelativePath.isNotEmpty()
                        && plannedByRender.emplace(planned.renderId, planned).second,
                    "causal-v2 frozen alias identity/path is invalid or duplicated");
            plannedRenderIds.push_back(planned.renderId);
        }
    }
    std::sort(plannedRenderIds.begin(), plannedRenderIds.end());
    require(plannedByRender.size() == 1720
                && exactInt64(getObjProp(finalAllocation, "aliasesPerGroup"),
                              "causal-v2 aliasesPerGroup") == 43
                && exactInt64(getObjProp(finalAllocation, "frozenAliasCount"),
                              "causal-v2 frozenAliasCount") == 1720
                && getObjProp(finalAllocation, "frozenAliasGroupsSha256")
                       .toString().trim().toLowerCase()
                       == canonicalDigest(frozenAliasGroupsValue)
                && getObjProp(finalAllocation, "allFinalRenderIdsSha256")
                       .toString().trim().toLowerCase()
                       == canonicalDigest(allFinalRenderIdsValue),
            "causal-v2 frozen 40 x 43 alias contract is invalid");
    for (int index = 0; index < allFinalRenderIds->size(); ++index)
    {
        require(allFinalRenderIds->getReference(index).toString()
                    == plannedRenderIds[static_cast<size_t>(index)],
                "causal-v2 all-final-render roster differs from alias groups");
    }

    const auto planSources = getObjProp(cycle.holdoutPlan, "sourceBindings");
    const auto datasetRootBinding = getObjProp(planSources, "datasetRoot");
    const File frozenDatasetRoot(getObjProp(datasetRootBinding, "path").toString());
    require(datasetRootBinding.isObject()
                && File::isAbsolutePath(frozenDatasetRoot.getFullPathName()),
            "causal-v2 frozen dataset root is invalid");
    std::map<String, var> aliasesByRender;
    for (const auto& alias : *materializedAliases)
    {
        const auto renderId = getObjProp(alias, "renderId").toString();
        const auto* aliasObject = alias.getDynamicObject();
        const auto planned = plannedByRender.find(renderId);
        const auto audio = getObjProp(alias, "audio");
        const auto midi = getObjProp(alias, "midi");
        File expectedAudio, expectedMidi;
        if (planned != plannedByRender.end())
        {
            resolveRelativePath(frozenDatasetRoot,
                                planned->second.audioRelativePath, expectedAudio);
            resolveRelativePath(frozenDatasetRoot,
                                planned->second.midiRelativePath, expectedMidi);
        }
        require(aliasObject != nullptr && renderId.isNotEmpty()
                    && planned != plannedByRender.end()
                    && getObjProp(alias, "performanceId").toString()
                           == planned->second.performanceId
                    && getObjProp(alias, "sourceGroupId").toString()
                           == planned->second.sourceGroupId
                    && getObjProp(alias, "kitName").toString()
                           == planned->second.kitName
                    && audio.isObject() && midi.isObject()
                    && getObjProp(audio, "path").toString()
                           == expectedAudio.getFullPathName()
                    && getObjProp(midi, "path").toString()
                           == expectedMidi.getFullPathName()
                    && exactInt64(getObjProp(audio, "byteCount"),
                                  "causal-v2 materialized audio byteCount") > 0
                    && exactInt64(getObjProp(midi, "byteCount"),
                                  "causal-v2 materialized MIDI byteCount") > 0
                    && validSha256(getObjProp(audio, "sha256").toString())
                    && validSha256(getObjProp(midi, "sha256").toString())
                    && ! aliasObject->hasProperty("midiSemanticSha256")
                    && ! aliasObject->hasProperty("midiAnnotations")
                    && aliasesByRender.emplace(renderId, alias).second,
                "causal-v2 materialization differs from the frozen 40 x 43 roster");
    }
    require(aliasesByRender.size() == plannedByRender.size(),
            "causal-v2 materialization does not cover every frozen alias exactly once");
    std::map<String, std::pair<String, String>> semanticByRender;
    for (const auto& semantic : *semanticRows)
    {
        const auto renderId = getObjProp(semantic, "renderId").toString();
        const auto sourceGroupId = getObjProp(semantic, "sourceGroupId").toString();
        const auto digest = getObjProp(semantic, "sha256").toString().trim().toLowerCase();
        require(renderId.isNotEmpty() && sourceGroupId.isNotEmpty() && validSha256(digest)
                    && semanticByRender.emplace(
                           renderId, std::make_pair(sourceGroupId, digest)).second,
                "causal-v2 semantic alias row is malformed or duplicated");
    }

    File datasetRoot = frozenDatasetRoot;
    std::set<String> renderIds;
    std::set<String> sourceGroupIds;
    for (int index = 0; index < annotationRows->size(); ++index)
    {
        const auto& row = annotationRows->getReference(index);
        const auto& selected = selectedRows->getReference(index);
        RenderInput render;
        render.renderId = getObjProp(row, "renderId").toString();
        render.sourceGroupId = getObjProp(row, "sourceGroupId").toString();
        const auto foundAlias = aliasesByRender.find(render.renderId);
        require(foundAlias != aliasesByRender.end()
                    && renderIds.insert(render.renderId).second
                    && sourceGroupIds.insert(render.sourceGroupId).second
                    && getObjProp(selected, "renderId").toString() == render.renderId
                    && getObjProp(selected, "sourceGroupId").toString()
                           == render.sourceGroupId
                    && getObjProp(selected, "performanceId").toString()
                           == getObjProp(row, "performanceId").toString()
                    && getObjProp(selected, "kitName").toString()
                           == getObjProp(row, "kitName").toString(),
                "causal-v2 annotation row differs from frozen final40 selection");
        const auto alias = foundAlias->second;
        require(getObjProp(alias, "performanceId").toString()
                    == getObjProp(row, "performanceId").toString()
                    && getObjProp(alias, "sourceGroupId").toString()
                           == render.sourceGroupId
                    && getObjProp(alias, "kitName").toString()
                           == getObjProp(row, "kitName").toString(),
                "causal-v2 annotation row differs from materialized alias");
        require(exactFalse(row, "localHumanReviewed")
                    && exactFalse(row, "promotionReady")
                    && getObjProp(row, "publisherSplit").toString() == "validation"
                    && getObjProp(row, "provenanceKind").toString()
                           == "publisherMachineAnnotation",
                "causal-v2 annotation row authority/provenance is invalid");
        const auto audio = getObjProp(row, "audio");
        const auto midi = getObjProp(row, "midi");
        const auto aliasAudio = getObjProp(alias, "audio");
        const auto aliasMidi = getObjProp(alias, "midi");
        render.relativePath = getObjProp(audio, "relativePath").toString();
        render.sha256 = getObjProp(audio, "sha256").toString().trim().toLowerCase();
        render.bytes = exactInt64(getObjProp(audio, "byteCount"), "causal-v2 audio byteCount");
        require(audio.isObject() && midi.isObject() && aliasAudio.isObject()
                    && aliasMidi.isObject() && validSha256(render.sha256)
                    && getObjProp(audio, "path").toString()
                           == getObjProp(aliasAudio, "path").toString()
                    && render.sha256 == getObjProp(aliasAudio, "sha256").toString()
                    && render.bytes == exactInt64(getObjProp(aliasAudio, "byteCount"),
                                                  "causal-v2 alias audio byteCount")
                    && getObjProp(midi, "path").toString()
                           == getObjProp(aliasMidi, "path").toString()
                    && getObjProp(midi, "sha256").toString()
                           == getObjProp(aliasMidi, "sha256").toString()
                    && exactInt64(getObjProp(midi, "byteCount"),
                                  "causal-v2 MIDI byteCount")
                           == exactInt64(getObjProp(aliasMidi, "byteCount"),
                                         "causal-v2 alias MIDI byteCount")
                    && render.relativePath
                           == getObjProp(getObjProp(selected, "audio"),
                                         "relativePath").toString()
                    && getObjProp(midi, "relativePath").toString()
                           == getObjProp(getObjProp(selected, "midi"),
                                         "relativePath").toString(),
                "causal-v2 audio/MIDI bytes differ from frozen materialization");
        const auto currentRoot = rootForBinding(
            getObjProp(audio, "path").toString(), render.relativePath);
        require(currentRoot == datasetRoot,
                "causal-v2 final audio bindings do not share one dataset root");
        resolveRelativePath(datasetRoot, render.relativePath, render.wav);
        requireNoSymlinkChain(render.wav, "causal-v2 final audio render");

        const auto wave = getObjProp(row, "audioWave");
        render.channels = static_cast<int>(exactInt64(
            getObjProp(wave, "channels"), "causal-v2 WAV channels"));
        render.bitsPerSample = static_cast<int>(exactInt64(
            getObjProp(wave, "bitsPerSample"), "causal-v2 WAV bitsPerSample"));
        render.frameCount = exactInt64(
            getObjProp(wave, "frameCount"), "causal-v2 WAV frameCount");
        render.sampleRate = static_cast<double>(exactInt64(
            getObjProp(wave, "sampleRate"), "causal-v2 WAV sampleRate"));
        require(getObjProp(wave, "encoding").toString() == "PCM"
                    && render.channels == 1 && render.bitsPerSample == 16
                    && render.frameCount > 0 && render.sampleRate > 1000.0,
                "causal-v2 final WAV metadata is unsupported");
        const auto semantic = semanticByRender.find(render.renderId);
        const auto midiAnnotations = getObjProp(row, "midiAnnotations");
        render.semanticDigest = getObjProp(
            getObjProp(midiAnnotations, "normalizedSemanticDigest"),
            "sha256").toString().trim().toLowerCase();
        require(semantic != semanticByRender.end()
                    && semantic->second.first == render.sourceGroupId
                    && semantic->second.second == render.semanticDigest,
                "causal-v2 final MIDI semantic identity differs");
        const auto bounded = getObjProp(midiAnnotations, "audioBoundedEvaluation");
        auto* events = getObjProp(bounded, "evaluationEvents").getArray();
        require(events != nullptr
                    && exactInt64(getObjProp(bounded, "includedCollapsedEventCount"),
                                  "causal-v2 included event count") == events->size(),
                "causal-v2 final bounded evaluation events are invalid");
        int64 lastTick = -1;
        double lastTime = -1.0;
        for (int eventIndex = 0; eventIndex < events->size(); ++eventIndex)
        {
            const auto& event = events->getReference(eventIndex);
            const auto tick = exactInt64(getObjProp(event, "tick"), "causal-v2 event tick");
            const auto rational = getObjProp(event, "secondsRational");
            const auto numerator = exactInt64(
                getObjProp(rational, "numerator"), "causal-v2 event numerator");
            const auto denominator = exactInt64(
                getObjProp(rational, "denominator"), "causal-v2 event denominator");
            require(numerator >= 0 && denominator > 0,
                    "causal-v2 event rational time is invalid");
            const auto seconds = static_cast<double>(numerator)
                               / static_cast<double>(denominator);
            const auto hitCount = exactInt64(
                getObjProp(event, "hitCount"), "causal-v2 event hitCount");
            require(tick > lastTick && seconds >= lastTime && hitCount > 0
                        && seconds < static_cast<double>(render.frameCount)
                                           / render.sampleRate
                        && exactTrue(event, "onset")
                        && finiteNumber(getObjProp(event, "drumsLikelihood"),
                                        "causal-v2 event drumsLikelihood") == 1.0,
                    "causal-v2 final event ordering/targets are invalid");
            rawTargets(getObjProp(event, "rawSignalTargets"),
                       "causal-v2 event rawSignalTargets");
            render.positiveHitCount += hitCount;
            if (hitCount > 1) ++render.simultaneousEventCount;
            render.metricReferences.push_back({
                render.renderId.toStdString(), seconds * 1000.0,
                static_cast<size_t>(eventIndex) });
            lastTick = tick;
            lastTime = seconds;
        }
        require(! render.metricReferences.empty(),
                "causal-v2 final render has no reference events");
        validated.renders.push_back(std::move(render));
    }
    validated.rosterProjectionSha256 = canonicalDigest(
        getObjProp(getObjProp(allocation, "final"), "selectedRenders"));
    validated.finalSetId = cycle.finalSetId;
    return validated;
}

void runCausalFinalContractFixtureSelfTest(const File& fixtureRoot,
                                           EventExtractionMode extractionMode)
{
    require(fixtureRoot.isDirectory()
                && File::isAbsolutePath(fixtureRoot.getFullPathName()),
            "causal-v2 fixture root must be an absolute directory");
    const auto ledger = canonicalFinalEvaluationLedgerRoot();
    require(ledger.isDirectory(),
            "causal-v2 fixture canonical ledger is unavailable");
    const auto logicalFinalSetId = String::repeatedString("a", 64);
    const auto stem = logicalFinalSetId + ".causal-final40-v2";
    Args args;
    args.phase = EvaluationPhase::finalEvaluation;
    args.eventExtraction.mode = extractionMode;
    args.eventExtraction.onsetActivationThreshold = 0.40;
    args.eventExtraction.drumsActivationThreshold = 0.50;
    args.eventExtraction.releaseRatio = extractionMode == EventExtractionMode::causalFrameV3
        ? 1.0 : 0.75;
    args.onsetThresholdProvided = true;
    args.drumsThresholdProvided = true;
    args.releaseRatioProvided = true;
    args.modelCard = fixtureRoot.getChildFile("model-card.json");
    args.annotations = ledger.getChildFile(stem + ".annotations.json");
    args.freezeContract = fixtureRoot.getChildFile("freeze.json");
    args.finalReservation = ledger.getChildFile(stem + ".reservation.json");
    args.finalConsumption = ledger.getChildFile(stem + ".consumed.json");
    args.finalOutcome = ledger.getChildFile(stem + ".outcome.json");
    args.out = ledger.getChildFile(stem + ".evaluation-report.json");

    validateEventExtractionPolicy(args);
    const auto modelCard = snapshotFile(
        args.modelCard, kMaxModelCardBytes, "causal-v2 fixture model card");
    const auto nativeArtifact = snapshotFile(
        fixtureRoot.getChildFile("native-fixture.json"),
        kMaxNativeArtifactBytes,
        "causal-v2 fixture native artifact");
    const auto freeze = snapshotFile(
        args.freezeContract, kMaxCycleContractBytes, "causal-v2 fixture freeze");
    const auto reservation = snapshotFile(
        args.finalReservation, kMaxCycleContractBytes,
        "causal-v2 fixture reservation");
    const auto consumption = snapshotFile(
        args.finalConsumption, kMaxCycleContractBytes,
        "causal-v2 fixture consumption");
    const auto outcome = snapshotFile(
        args.finalOutcome, kMaxCycleContractBytes, "causal-v2 fixture outcome");
    const auto annotations = snapshotFile(
        args.annotations, kMaxAnnotationsBytes, "causal-v2 fixture annotations");
    args.expectedModelCardSha256 = modelCard.sha256;
    args.expectedNativeArtifactSha256 = nativeArtifact.sha256;
    args.expectedFreezeContractSha256 = freeze.sha256;
    args.expectedFinalReservationSha256 = reservation.sha256;
    args.expectedFinalConsumptionSha256 = consumption.sha256;
    args.expectedFinalOutcomeSha256 = outcome.sha256;
    args.expectedAnnotationsSha256 = annotations.sha256;

    auto cycle = loadCausalFinalCycleControlV2(args, modelCard, ledger);
    auto validated = validateCausalFinalInputsV2(
        args, modelCard, annotations, cycle);
    require(validated.renders.size() == 40 && validated.expectedRenderCount == 40,
            "causal-v2 fixture did not validate exactly 40 final renders");

    auto malformedCycle = cycle;
    malformedCycle.finalMaterialization = JSON::parse(
        canonicalJson(cycle.finalMaterialization));
    auto* malformedAliases = getObjProp(
        malformedCycle.finalMaterialization, "aliases").getArray();
    require(malformedAliases != nullptr && malformedAliases->size() == 1720,
            "causal-v2 fixture materialization setup failed");
    malformedAliases->removeLast();
    bool rejectedWrongAliasCount = false;
    try
    {
        ignoreUnused(validateCausalFinalInputsV2(
            args, modelCard, annotations, malformedCycle));
    }
    catch (const std::runtime_error&)
    {
        rejectedWrongAliasCount = true;
    }
    require(rejectedWrongAliasCount,
            "causal-v2 fixture accepted a 1719-alias materialization");

    const auto hiddenConsumption = fixtureRoot.getChildFile("hidden-consumption.json");
    require(args.finalConsumption.moveFileTo(hiddenConsumption),
            "causal-v2 fixture could not hide consumption evidence");
    bool rejectedMissingConsumption = false;
    try
    {
        ignoreUnused(loadCausalFinalCycleControlV2(args, modelCard, ledger));
    }
    catch (const std::runtime_error&)
    {
        rejectedMissingConsumption = true;
    }
    require(hiddenConsumption.moveFileTo(args.finalConsumption),
            "causal-v2 fixture could not restore consumption evidence");
    require(rejectedMissingConsumption,
            "causal-v2 fixture accepted missing consumption evidence");

    const auto executableFile = File::getSpecialLocation(File::currentExecutableFile);
    const auto executable = snapshotIdentityFile(
        executableFile, executableFile.getSize(), "causal-v2 fixture executable");
    publishCausalEvaluationConsumption(args, cycle, executable);
    require(cycle.evaluationMarkerSnapshot.file == cycle.evaluationMarker
                && validSha256(cycle.evaluationId),
            "causal-v2 fixture did not publish bound evaluation evidence");
    bool rejectedEvaluationRetry = false;
    try
    {
        ignoreUnused(loadCausalFinalCycleControlV2(args, modelCard, ledger));
    }
    catch (const std::runtime_error&)
    {
        rejectedEvaluationRetry = true;
    }
    require(cycle.evaluationMarker.deleteFile(),
            "causal-v2 fixture could not remove its evaluation marker");
    require(rejectedEvaluationRetry,
            "causal-v2 fixture accepted a repeated native evaluation");
}

void requireLoadedNativeIdentity(
    NativeRealtimeAudioAnalyzer& analyzer,
    const String& expectedNativeArtifactSha256,
    const String& expectedModelId,
    const String& expectedModelVersion,
    const EventExtractionPolicy& eventExtraction,
    const String& expectedThresholdProfileId,
    bool requireRuntimeEventParity)
{
    const auto loadedIdentity = analyzer.snapshot();
    const auto loadedProfile = getObjProp(loadedIdentity, "eventThresholdProfile");
    const auto loadedOnsetProfile = getObjProp(loadedProfile, "onset");
    const auto loadedDrumsProfile = getObjProp(loadedProfile, "drumsLikelihood");
    require(getObjProp(loadedIdentity, "modelLoaded").isBool()
                && static_cast<bool>(getObjProp(loadedIdentity, "modelLoaded"))
                && getObjProp(loadedIdentity, "modelArtifactSha256").toString().trim().toLowerCase()
                       == expectedNativeArtifactSha256
                && getObjProp(loadedIdentity, "modelId").toString() == expectedModelId
                && getObjProp(loadedIdentity, "modelVersion").toString() == expectedModelVersion,
            "loaded private native artifact identity differs from original model card binding");
    if (requireRuntimeEventParity)
    {
        require(loadedProfile.isObject()
                    && getObjProp(loadedProfile, "thresholdProfileId").toString()
                           == expectedThresholdProfileId
                    && exactDoubleBits(
                           finiteNumber(getObjProp(loadedProfile, "releaseRatio"),
                                        "native runtime releaseRatio"),
                           eventExtraction.releaseRatio)
                    && exactDoubleBits(
                           finiteNumber(getObjProp(loadedOnsetProfile, "activationThreshold"),
                                        "native runtime onset activationThreshold"),
                           eventExtraction.onsetActivationThreshold)
                    && exactDoubleBits(
                           finiteNumber(getObjProp(loadedDrumsProfile, "activationThreshold"),
                                        "native runtime drums activationThreshold"),
                           eventExtraction.drumsActivationThreshold),
                "loaded native runtime profile differs from the frozen evaluator profile");
        if (eventExtraction.mode == EventExtractionMode::causalFrameV3)
        {
            const auto* onsetObject = loadedOnsetProfile.getDynamicObject();
            const auto* drumsObject = loadedDrumsProfile.getDynamicObject();
            require(getObjProp(loadedProfile, "mode").toString() == "causal-frame-v3"
                        && getObjProp(loadedProfile, "eventExtraction").toString()
                           == "causal-frame-v3"
                        && getObjProp(loadedProfile, "extractor").toString()
                           == kCausalFrameExtractorV3
                        && getObjProp(loadedProfile, "candidateRule").toString()
                           == kCausalFrameCandidateRuleV3
                        && getObjProp(loadedProfile, "scoreAvailability").toString()
                           == "feature_frame_end"
                        && exactInt64(
                               getObjProp(loadedProfile, "maximumEventsPerFramePerHead"),
                               "native runtime maximumEventsPerFramePerHead") == 1
                        && exactInt64(
                               getObjProp(loadedProfile, "futureLookaheadFrames"),
                               "native runtime futureLookaheadFrames") == 0
                        && exactInt64(
                               getObjProp(loadedProfile, "refractoryFrames"),
                               "native runtime refractoryFrames") == 0
                        && exactFalse(loadedProfile, "releaseThresholdUsed")
                        && getObjProp(loadedProfile, "rearmPolicy").toString()
                           == "stateless_each_frame"
                        && exactFalse(loadedProfile, "stateful")
                        && onsetObject != nullptr
                        && ! onsetObject->hasProperty("releaseThreshold")
                        && drumsObject != nullptr
                        && ! drumsObject->hasProperty("releaseThreshold"),
                    "loaded native runtime causal-frame-v3 profile differs from the frozen evaluator profile");
        }
        else
        {
            require(getObjProp(loadedProfile, "mode").toString()
                           == kCausalThresholdExtractorV2
                        && exactTrue(loadedProfile, "stateful")
                        && exactFalse(loadedProfile, "futureFrameLookahead")
                        && exactDoubleBits(
                               finiteNumber(
                                   getObjProp(loadedOnsetProfile, "releaseThreshold"),
                                   "native runtime onset releaseThreshold"),
                               eventExtraction.onsetActivationThreshold
                                   * eventExtraction.releaseRatio)
                        && exactDoubleBits(
                               finiteNumber(
                                   getObjProp(loadedDrumsProfile, "releaseThreshold"),
                                   "native runtime drums releaseThreshold"),
                               eventExtraction.drumsActivationThreshold
                                   * eventExtraction.releaseRatio),
                    "loaded native runtime causal-threshold-v2 profile differs from the frozen evaluator profile");
        }
    }
}

RenderInference inferRender(const RenderInput& render,
                            const File& privateAudio,
                            const File& privateNativeArtifact,
                            NativeRealtimeAudioAnalyzer& analyzer,
                            const String& expectedNativeArtifactSha256,
                            const String& expectedModelId,
                            const String& expectedModelVersion,
                            const EventExtractionPolicy& eventExtraction,
                            const String& expectedThresholdProfileId,
                            bool requireRuntimeEventParity,
                            bool modelAlreadyLoaded)
{
    AudioFormatManager formatManager;
    strukture::audio::registerSupportedAudioFormats(formatManager);
    auto privateAudioStream = privateAudio.createInputStream();
    require(privateAudioStream != nullptr && ! privateAudioStream->failedToOpen(),
            "cannot open private WAV stream for " + render.renderId);
    auto reader = std::unique_ptr<AudioFormatReader>(
        formatManager.createReaderFor(std::move(privateAudioStream)));
    require(reader != nullptr, "cannot decode WAV for " + render.renderId);
    require(reader->lengthInSamples == render.frameCount
                && reader->sampleRate == render.sampleRate
                && static_cast<int>(reader->numChannels) == render.channels
                && static_cast<int>(reader->bitsPerSample) == render.bitsPerSample,
            "decoded WAV metadata differs from annotation binding for " + render.renderId);
    const auto integerRate = static_cast<int64>(std::llround(reader->sampleRate));
    require(static_cast<double>(integerRate) == reader->sampleRate,
            "WAV sample rate must be an exact integer");

    if (! modelAlreadyLoaded)
    {
        const auto loaded = analyzer.loadPulseNetModel(privateNativeArtifact);
        require(loaded.wasOk() && analyzer.isPulseNetModelLoaded(),
                "native PulseNet model did not load for " + render.renderId + ": "
                    + loaded.getErrorMessage());
    }
    requireLoadedNativeIdentity(
        analyzer, expectedNativeArtifactSha256, expectedModelId,
        expectedModelVersion, eventExtraction, expectedThresholdProfileId,
        requireRuntimeEventParity);

    RenderInference result;
    const auto expectedFrameCount = (render.frameCount * kFrameRate + integerRate - 1) / integerRate;
    result.frames.reserve(static_cast<size_t>(expectedFrameCount));
    String seriesMaterial;
    int64 coveredSamples = 0;
    bool expectedOnsetActive = false;
    bool expectedDrumsActive = false;
    const auto expectedCrossing = [] (double score,
                                      double activation,
                                      double release,
                                      bool& active) {
        if (! active && score >= activation)
        {
            active = true;
            return true;
        }
        if (active && score < release)
            active = false;
        return false;
    };
    for (int64 frameIndex = 0; coveredSamples < render.frameCount; ++frameIndex)
    {
        const auto start = (frameIndex * integerRate) / kFrameRate;
        const auto end = std::min<int64>(render.frameCount,
                                         ((frameIndex + 1) * integerRate) / kFrameRate);
        require(start == coveredSamples && end > start, "15 Hz frame coverage is not contiguous");
        const auto block = static_cast<int>(end - start);
        AudioBuffer<float> buffer(static_cast<int>(reader->numChannels), block);
        buffer.clear();
        require(reader->read(&buffer, 0, block, start, true, true),
                "WAV decode failed for " + render.renderId);
        std::vector<float> mono(static_cast<size_t>(block), 0.0f);
        for (int sample = 0; sample < block; ++sample)
        {
            double sum = 0.0;
            for (int channel = 0; channel < buffer.getNumChannels(); ++channel)
                sum += buffer.getSample(channel, sample);
            mono[static_cast<size_t>(sample)] = static_cast<float>(sum / buffer.getNumChannels());
        }
        const auto snapshot = analyzer.processTestFrame(mono, reader->sampleRate);
        require(getObjProp(snapshot, "modelLoaded").isBool()
                    && static_cast<bool>(getObjProp(snapshot, "modelLoaded")),
                "PulseNet heuristic fallback was reached for " + render.renderId);
        const auto values = getObjProp(snapshot, "values");
        const auto onset = finiteNumber(getObjProp(values, "onset"), "raw onset score");
        const auto drums = finiteNumber(getObjProp(values, "drumsLikelihood"),
                                        "raw drumsLikelihood score");
        require(onset >= 0.0 && onset <= 1.0 && drums >= 0.0 && drums <= 1.0,
                "raw PulseNet score is outside [0,1]");
        if (requireRuntimeEventParity)
        {
            const auto onsetEvent = getObjProp(values, "onsetEvent");
            const auto drumsEvent = getObjProp(values, "drumsEvent");
            const bool frameV3 = eventExtraction.mode
                == EventExtractionMode::causalFrameV3;
            const auto expectedOnset = frameV3
                ? onset >= eventExtraction.onsetActivationThreshold
                : expectedCrossing(
                    onset,
                    eventExtraction.onsetActivationThreshold,
                    eventExtraction.onsetActivationThreshold
                        * eventExtraction.releaseRatio,
                    expectedOnsetActive);
            const auto expectedDrums = frameV3
                ? drums >= eventExtraction.drumsActivationThreshold
                : expectedCrossing(
                    drums,
                    eventExtraction.drumsActivationThreshold,
                    eventExtraction.drumsActivationThreshold
                        * eventExtraction.releaseRatio,
                    expectedDrumsActive);
            require(onsetEvent.isBool() && drumsEvent.isBool()
                        && static_cast<bool>(onsetEvent) == expectedOnset
                        && static_cast<bool>(drumsEvent) == expectedDrums,
                    "native app event output differs from independent frozen-profile extraction");
        }
        require(finiteNumber(getObjProp(snapshot, "framesProcessed"), "framesProcessed")
                    == static_cast<double>(end),
                "native analyzer sample coverage differs from deterministic frame boundary");
        FrameScore score;
        score.startSample = start;
        score.endSample = end;
        score.eventTimeSec = (static_cast<double>(start) + static_cast<double>(end))
            / (2.0 * reader->sampleRate);
        score.availabilitySec = static_cast<double>(end) / reader->sampleRate;
        score.onset = onset;
        score.drumsLikelihood = drums;
        result.frames.push_back(score);
        seriesMaterial << render.renderId << "\t" << String(start) << "\t" << String(end)
                       << "\t" << String(onset, 17) << "\t" << String(drums, 17) << "\n";
        coveredSamples = end;
    }
    require(coveredSamples == render.frameCount
                && static_cast<int64>(result.frames.size()) == expectedFrameCount,
            "full WAV coverage/final partial frame invariant failed");
    result.onsetCandidates = candidatesForFrames(
        render.renderId, result.frames, true, eventExtraction);
    result.drumsCandidates = candidatesForFrames(
        render.renderId, result.frames, false, eventExtraction);
    const auto material = seriesMaterial.toUTF8();
    result.seriesDigest = SHA256(material.getAddress(), static_cast<size_t>(material.sizeInBytes() - 1))
        .toHexString().toLowerCase();
    reader.reset();
    return result;
}

size_t boundedInferenceWorkerCount(size_t renderCount)
{
    require(renderCount > 0, "parallel inference requires at least one render");
    const auto hardwareWorkers = std::max(1u, std::thread::hardware_concurrency());
    return std::min({ renderCount,
                      static_cast<size_t>(kMaxInferenceWorkerCount),
                      static_cast<size_t>(hardwareWorkers) });
}

struct PinnedInferenceInputs
{
    std::unique_ptr<SecurePrivateDirectory> privateDirectory;
    File nativeArtifact;
    Snapshot nativeIdentity;
    std::vector<File> audioFiles;
    std::vector<Snapshot> audioIdentities;
};

std::vector<RenderInference> inferRendersBoundedParallel(
    const std::vector<RenderInput>& renders,
    const std::vector<std::unique_ptr<NativeRealtimeAudioAnalyzer>>& analyzers,
    size_t workerCount,
    const File& privateCopyParent,
    const Snapshot& nativeArtifact,
    const String& expectedNativeArtifactSha256,
    const String& expectedModelId,
    const String& expectedModelVersion,
    const EventExtractionPolicy& eventExtraction,
    const String& expectedThresholdProfileId,
    bool requireRuntimeEventParity,
    const PinnedInferenceInputs* pinnedInputs)
{
    require(! renders.empty(), "parallel inference requires at least one render");
    require(analyzers.size() == renders.size()
                && std::all_of(analyzers.begin(), analyzers.end(), [] (const auto& analyzer) {
                    return analyzer != nullptr;
                }),
            "parallel inference requires one preflighted analyzer per render");
    require(workerCount > 0 && workerCount <= renders.size()
                && workerCount <= static_cast<size_t>(kMaxInferenceWorkerCount),
            "parallel inference worker count is outside the bounded contract");
    require(pinnedInputs == nullptr
                || (pinnedInputs->privateDirectory != nullptr
                    && pinnedInputs->nativeArtifact.existsAsFile()
                    && pinnedInputs->audioFiles.size() == renders.size()
                    && pinnedInputs->audioIdentities.size() == renders.size()),
            "pinned inference inputs are incomplete");

    struct WorkerContext
    {
        std::unique_ptr<SecurePrivateDirectory> privateDirectory;
        File privateNativeArtifact;
    };

    std::vector<WorkerContext> contexts;
    contexts.reserve(workerCount);
    for (size_t workerIndex = 0;
         pinnedInputs == nullptr && workerIndex < workerCount;
         ++workerIndex)
    {
        WorkerContext context;
        context.privateDirectory = std::make_unique<SecurePrivateDirectory>(privateCopyParent);
        context.privateNativeArtifact = context.privateDirectory->copyFromSnapshot(
            nativeArtifact, "pulsenet.native.json",
            "native artifact worker " + String(static_cast<int>(workerIndex)));
        contexts.push_back(std::move(context));
    }

    std::vector<RenderInference> results(renders.size());
    std::vector<std::exception_ptr> workerErrors(workerCount);
    std::atomic<bool> cancel { false };
    std::vector<std::thread> workers;
    workers.reserve(workerCount);

    struct ThreadJoiner
    {
        std::vector<std::thread>& threads;
        ~ThreadJoiner()
        {
            for (auto& thread : threads)
                if (thread.joinable()) thread.join();
        }
    };

    {
        ThreadJoiner joiner { workers };
        try
        {
            for (size_t workerIndex = 0; workerIndex < workerCount; ++workerIndex)
            {
                // Workers own a fixed strided subset; the caller consumes the indexed
                // results in roster order so metrics and report digests stay stable.
                workers.emplace_back([&, workerIndex]
                {
                    try
                    {
                        auto* context = pinnedInputs == nullptr
                            ? &contexts[workerIndex] : nullptr;
                        for (size_t renderIndex = workerIndex;
                             renderIndex < renders.size();
                             renderIndex += workerCount)
                        {
                            if (cancel.load(std::memory_order_acquire)) break;
                            if (pinnedInputs != nullptr)
                            {
                                results[renderIndex] = inferRender(
                                    renders[renderIndex],
                                    pinnedInputs->audioFiles[renderIndex],
                                    pinnedInputs->nativeArtifact,
                                    *analyzers[renderIndex],
                                    expectedNativeArtifactSha256, expectedModelId,
                                    expectedModelVersion, eventExtraction,
                                    expectedThresholdProfileId,
                                    requireRuntimeEventParity, true);
                            }
                            else
                            {
                                const auto audioBefore = snapshotFile(
                                    renders[renderIndex].wav, kMaxAudioBytes,
                                    "audio render " + renders[renderIndex].renderId);
                                require(audioBefore.bytes == renders[renderIndex].bytes
                                            && audioBefore.sha256
                                                   == renders[renderIndex].sha256,
                                        "audio bytes/hash differ from annotation binding for "
                                            + renders[renderIndex].renderId);
                                const auto privateAudio =
                                    context->privateDirectory->copyFromSnapshot(
                                        audioBefore,
                                        "audio-" + String(static_cast<int>(renderIndex))
                                            + ".wav",
                                        "audio render "
                                            + renders[renderIndex].renderId);
                                results[renderIndex] = inferRender(
                                    renders[renderIndex], privateAudio,
                                    context->privateNativeArtifact,
                                    *analyzers[renderIndex],
                                    expectedNativeArtifactSha256, expectedModelId,
                                    expectedModelVersion, eventExtraction,
                                    expectedThresholdProfileId,
                                    requireRuntimeEventParity, false);
                                context->privateDirectory->requireUnchangedCopy(
                                    privateAudio, audioBefore,
                                    "audio render " + renders[renderIndex].renderId);
                                requireUnchanged(
                                    audioBefore,
                                    "audio render " + renders[renderIndex].renderId);
                            }
                        }
                        if (pinnedInputs == nullptr)
                            context->privateDirectory->requireUnchangedCopy(
                                context->privateNativeArtifact, nativeArtifact,
                                "native artifact worker "
                                    + String(static_cast<int>(workerIndex)));
                    }
                    catch (...)
                    {
                        workerErrors[workerIndex] = std::current_exception();
                        cancel.store(true, std::memory_order_release);
                    }
                });
            }
        }
        catch (...)
        {
            cancel.store(true, std::memory_order_release);
            throw;
        }
    }

    for (const auto& error : workerErrors)
        if (error != nullptr) std::rethrow_exception(error);
    if (pinnedInputs != nullptr)
    {
        pinnedInputs->privateDirectory->requireUnchangedCopy(
            pinnedInputs->nativeArtifact, pinnedInputs->nativeIdentity,
            "pinned native artifact");
        for (size_t index = 0; index < renders.size(); ++index)
            pinnedInputs->privateDirectory->requireUnchangedCopy(
                pinnedInputs->audioFiles[index],
                pinnedInputs->audioIdentities[index],
                "pinned audio render " + renders[index].renderId);
    }
    for (size_t renderIndex = 0; renderIndex < results.size(); ++renderIndex)
        require(validSha256(results[renderIndex].seriesDigest),
                "parallel inference did not complete render "
                    + String(static_cast<int>(renderIndex)));
    return results;
}

var countsToVar(const strukture::pulsenet::MetricCounts& counts)
{
    return var(makeObj({
        { "truePositives", static_cast<int64>(counts.truePositives) },
        { "falsePositives", static_cast<int64>(counts.falsePositives) },
        { "falseNegatives", static_cast<int64>(counts.falseNegatives) },
        { "precision", counts.precision },
        { "recall", counts.recall },
        { "f1", counts.f1 },
    }).get());
}

var latencyToVar(const strukture::pulsenet::LatencyPercentiles& latency)
{
    return var(makeObj({
        { "count", static_cast<int64>(latency.count) },
        { "minimumMs", latency.minimumMs },
        { "p50Ms", latency.p50Ms },
        { "p90Ms", latency.p90Ms },
        { "p95Ms", latency.p95Ms },
        { "maximumMs", latency.maximumMs },
    }).get());
}

var operatingPointToVar(const strukture::pulsenet::OperatingPointMetrics& value,
                        bool diagnosticOnly = true)
{
    return var(makeObj({
        { "threshold", value.threshold },
        { "toleranceMs", value.toleranceMs },
        { "counts", countsToVar(value.metrics) },
        { "latency", latencyToVar(value.latency) },
        { "diagnosticOnly", diagnosticOnly },
    }).get());
}

const strukture::pulsenet::ToleranceMetrics& toleranceAt(
    const strukture::pulsenet::EventEvaluation& value, double toleranceMs)
{
    const auto found = std::find_if(value.tolerances.begin(), value.tolerances.end(),
                                    [toleranceMs] (const auto& row) {
                                        return std::abs(row.toleranceMs - toleranceMs) < 1.0e-9;
                                    });
    require(found != value.tolerances.end(), "metric evaluator omitted a fixed tolerance");
    return *found;
}

var rankedToVar(const strukture::pulsenet::EventEvaluation& value)
{
    Array<var> tolerances;
    for (const auto& row : value.tolerances)
    {
        Array<var> curve;
        for (const auto& point : row.precisionRecallCurve)
            curve.add(var(makeObj({
                { "threshold", point.threshold },
                { "counts", countsToVar(point.metrics) },
            }).get()));
        tolerances.add(var(makeObj({
            { "toleranceMs", row.toleranceMs },
            { "averagePrecision", row.averagePrecision },
            { "microCounts", countsToVar(row.microMetrics) },
            { "latency", latencyToVar(row.latency) },
            { "descriptiveBestF1", var(makeObj({
                { "available", row.descriptiveBestF1.available },
                { "threshold", row.descriptiveBestF1.threshold },
                { "counts", countsToVar(row.descriptiveBestF1.metrics) },
                { "diagnosticOnly", true },
            }).get()) },
            { "precisionRecallCurve", var(curve) },
        }).get()));
    }
    return var(makeObj({
        { "candidateCount", static_cast<int64>(value.candidateCount) },
        { "referenceCount", static_cast<int64>(value.referenceCount) },
        { "primaryToleranceMs", 100.0 },
        { "tolerances", var(tolerances) },
    }).get());
}

var frozenFinalRankedSummaryToVar(const strukture::pulsenet::EventEvaluation& value)
{
    Array<var> tolerances;
    for (const auto& row : value.tolerances)
        tolerances.add(var(makeObj({
            { "toleranceMs", row.toleranceMs },
            { "averagePrecision", row.averagePrecision },
            { "microCountsAcrossAllPlateauCandidates", countsToVar(row.microMetrics) },
            { "latencyAcrossAllPlateauCandidates", latencyToVar(row.latency) },
        }).get()));
    return var(makeObj({
        { "candidateCount", static_cast<int64>(value.candidateCount) },
        { "referenceCount", static_cast<int64>(value.referenceCount) },
        { "primaryToleranceMs", 100.0 },
        { "thresholdSearchReported", false },
        { "frozenOperatingPointIsSeparate", true },
        { "tolerances", var(tolerances) },
    }).get());
}

var apSummary(const strukture::pulsenet::EventEvaluation& value)
{
    return var(makeObj({
        { "causal50ms", toleranceAt(value, 50.0).averagePrecision },
        { "causal100msPrimary", toleranceAt(value, 100.0).averagePrecision },
        { "causal150ms", toleranceAt(value, 150.0).averagePrecision },
    }).get());
}

String platformName()
{
#if JUCE_WINDOWS
    return "windows";
#elif JUCE_MAC
    return "macos";
#elif JUCE_LINUX
    return "linux";
#else
    return "unknown";
#endif
}

String compilerName()
{
#if defined(__clang__)
    return String("clang ") + __clang_version__;
#elif defined(__GNUC__)
    return String("gcc ") + __VERSION__;
#elif defined(_MSC_VER)
    return String("msvc ") + String(_MSC_VER);
#else
    return "unknown";
#endif
}

var snapshotBinding(const Snapshot& value)
{
    return var(makeObj({
        { "path", value.file.getFullPathName() },
        { "byteCount", value.bytes },
        { "sha256", value.sha256 },
    }).get());
}

void atomicNoOverwrite(const File& output, const String& text,
                       bool retainLinkedOutputOnFailure = false)
{
#if JUCE_MAC || JUCE_LINUX
    const auto parent = output.getParentDirectory();
    require(parent.isDirectory(), "output parent directory must already exist");
    const auto outputName = output.getFileName();
    require(outputName.isNotEmpty() && ! outputName.containsChar('/'), "output leaf name is unsafe");
    int parentDescriptor = openDirectoryNoFollow(parent, "output parent");
    struct stat existing {};
    if (! (::fstatat(parentDescriptor, outputName.toRawUTF8(), &existing,
                     AT_SYMLINK_NOFOLLOW) != 0 && errno == ENOENT))
    {
        ::close(parentDescriptor);
        throw std::runtime_error("output already exists (no overwrite)");
    }
    const auto temporaryName = "." + outputName + ".tmp-"
        + Uuid().toString().removeCharacters("-");
    int descriptor = ::openat(parentDescriptor, temporaryName.toRawUTF8(),
                              O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
    if (descriptor < 0)
    {
        ::close(parentDescriptor);
        throw std::runtime_error("cannot create exclusive temporary output");
    }
    bool descriptorOpen = true;
    bool temporaryExists = true;
    bool linked = false;
    bool ownedIdentityKnown = false;
    struct stat ownedIdentity {};
    if (::fstat(descriptor, &ownedIdentity) == 0 && S_ISREG(ownedIdentity.st_mode)
        && ownedIdentity.st_nlink == 1)
        ownedIdentityKnown = true;
    try
    {
        const auto bytes = text.toUTF8();
        const auto byteCount = static_cast<int64>(bytes.sizeInBytes() - 1);
        writeAll(descriptor, bytes.getAddress(), static_cast<size_t>(byteCount), "temporary output");
        require(::fsync(descriptor) == 0, "cannot fsync temporary output");
        struct stat completedIdentity {};
        require(ownedIdentityKnown && ::fstat(descriptor, &completedIdentity) == 0
                    && sameInode(completedIdentity, ownedIdentity)
                    && S_ISREG(completedIdentity.st_mode)
                    && completedIdentity.st_nlink == 1 && completedIdentity.st_size == byteCount,
                "temporary output identity is unsafe");
        ownedIdentity = completedIdentity;
        require(::close(descriptor) == 0, "cannot close temporary output");
        descriptorOpen = false;
        require(::linkat(parentDescriptor, temporaryName.toRawUTF8(),
                         parentDescriptor, outputName.toRawUTF8(), 0) == 0,
                "cannot atomically link no-overwrite output");
        linked = true;
        struct stat linkedState {};
        require(::fstatat(parentDescriptor, outputName.toRawUTF8(), &linkedState,
                          AT_SYMLINK_NOFOLLOW) == 0
                    && sameInode(linkedState, ownedIdentity)
                    && linkedState.st_nlink == 2 && linkedState.st_size == byteCount,
                "linked output identity differs from owned temporary output");
        const int linkedDescriptor = ::openat(parentDescriptor, outputName.toRawUTF8(),
                                              O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
        require(linkedDescriptor >= 0, "cannot reopen linked output through anchored parent");
        struct stat openedState {};
        const bool openedMatches = ::fstat(linkedDescriptor, &openedState) == 0
            && sameInode(openedState, ownedIdentity);
        ::close(linkedDescriptor);
        require(openedMatches, "anchored linked output changed while reopened");
        require(::unlinkat(parentDescriptor, temporaryName.toRawUTF8(), 0) == 0,
                "cannot remove linked temporary output");
        temporaryExists = false;
        require(::fsync(parentDescriptor) == 0, "cannot fsync output parent after publication");
        struct stat finalState {};
        require(::fstatat(parentDescriptor, outputName.toRawUTF8(), &finalState,
                          AT_SYMLINK_NOFOLLOW) == 0
                    && sameInode(finalState, ownedIdentity)
                    && finalState.st_nlink == 1 && finalState.st_size == byteCount,
                "final output identity changed after publication");
        require(::fsync(parentDescriptor) == 0, "cannot fsync final output parent state");
        ::close(parentDescriptor);
        parentDescriptor = -1;
    }
    catch (...)
    {
        if (descriptorOpen) ::close(descriptor);
        if (linked && ownedIdentityKnown && ! retainLinkedOutputOnFailure)
        {
            struct stat current {};
            if (::fstatat(parentDescriptor, outputName.toRawUTF8(), &current,
                          AT_SYMLINK_NOFOLLOW) == 0
                && sameInode(current, ownedIdentity))
                ::unlinkat(parentDescriptor, outputName.toRawUTF8(), 0);
        }
        if (temporaryExists && ownedIdentityKnown)
        {
            struct stat current {};
            if (::fstatat(parentDescriptor, temporaryName.toRawUTF8(), &current,
                          AT_SYMLINK_NOFOLLOW) == 0
                && sameInode(current, ownedIdentity))
                ::unlinkat(parentDescriptor, temporaryName.toRawUTF8(), 0);
        }
        if (parentDescriptor >= 0)
        {
            ::fsync(parentDescriptor);
            ::close(parentDescriptor);
        }
        throw;
    }
#else
    ignoreUnused(output, text);
    throw std::runtime_error("atomic no-overwrite publication requires POSIX");
#endif
}

void publishCausalEvaluationConsumption(const Args& args,
                                        CycleControl& cycle,
                                        const Snapshot& executableAtStart)
{
    auto marker = makeObj({
        { "schema", "strukture.pulsenet.egmd_causal_final40_evaluation_consumption.v2" },
        { "status", "evaluation_started_no_retry" },
        { "reservationId", cycle.reservationId },
        { "consumptionId", cycle.consumptionId },
        { "freezeId", cycle.freezeId },
        { "logicalFinalSetId", cycle.finalSetId },
        { "materializedFinalSetId", cycle.materializedFinalSetId },
        { "thresholdProfileId", cycle.thresholdProfileId },
        { "outcomeId", getObjProp(cycle.outcome, "outcomeId") },
        { "annotations", getObjProp(cycle.outcome, "annotations") },
        { "frozenProfile", var(makeObj({
            { "onsetActivationThreshold", cycle.onsetThreshold },
            { "drumsActivationThreshold", cycle.drumsThreshold },
            { "releaseRatio", cycle.releaseRatio },
        }).get()) },
        { "evaluator", var(makeObj({
            { "artifact", snapshotBinding(executableAtStart) },
            { "sourceCommit", STRUKTURE_SOURCE_COMMIT },
            { "sourceDirty", static_cast<bool>(STRUKTURE_SOURCE_DIRTY) },
            { "realtimeSourceManifestSha256",
              STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256 },
        }).get()) },
        { "reportPath", args.out.getFullPathName() },
        { "startedAt", Time::getCurrentTime().toISO8601(true) },
        { "retryAllowed", false },
    });
    cycle.evaluationId = canonicalDigest(var(marker.get()));
    marker->setProperty("evaluationId", cycle.evaluationId);
    atomicNoOverwrite(cycle.evaluationMarker,
                      canonicalJson(var(marker.get())) + "\n", true);
    cycle.evaluationMarkerSnapshot = snapshotFile(
        cycle.evaluationMarker, kMaxCycleContractBytes,
        "causal-v2 evaluation consumption marker");
    const auto observed = parseSnapshotJson(
        cycle.evaluationMarkerSnapshot,
        "causal-v2 evaluation consumption marker");
    require(getObjProp(observed, "schema").toString()
                == "strukture.pulsenet.egmd_causal_final40_evaluation_consumption.v2"
                && getObjProp(observed, "status").toString()
                       == "evaluation_started_no_retry"
                && getObjProp(observed, "evaluationId").toString()
                       == cycle.evaluationId
                && canonicalDigest(withoutProperty(observed, "evaluationId"))
                       == cycle.evaluationId
                && exactFalse(observed, "retryAllowed"),
            "causal-v2 evaluation consumption marker did not self-bind");
}

} // namespace

int main(int argc, char** argv)
{
    try
    {
        if (argc == 2 && String(argv[1]) == "--self-test-contract-json")
        {
            runContractJsonSelfTest();
            return 0;
        }
        if (argc == 2 && String(argv[1]) == "--self-test-causal-event-extraction")
        {
            runCausalEventExtractionSelfTest();
            return 0;
        }
        if (argc == 2 && String(argv[1]) == "--self-test-causal-frame-event-extraction")
        {
            runCausalFrameEventExtractionSelfTest();
            return 0;
        }
        if (argc == 2 && String(argv[1]) == "--self-test-causal-final-profile")
        {
            runCausalFinalProfileSelfTest();
            return 0;
        }
        if (argc == 3
            && String(argv[1]) == "--self-test-causal-final-contract-fixture")
        {
            runCausalFinalContractFixtureSelfTest(
                File(argv[2]), EventExtractionMode::causalThresholdV2);
            return 0;
        }
        if (argc == 3
            && String(argv[1]) == "--self-test-causal-frame-v3-final-contract-fixture")
        {
            runCausalFinalContractFixtureSelfTest(
                File(argv[2]), EventExtractionMode::causalFrameV3);
            return 0;
        }
        const auto args = parseArgs(argc, argv);
        validateEventExtractionPolicy(args);
        const bool causalEventAudit = args.eventExtraction.mode
            == EventExtractionMode::causalThresholdV2
            || args.eventExtraction.mode == EventExtractionMode::causalFrameV3;
        const bool causalFrameV3 = args.eventExtraction.mode
            == EventExtractionMode::causalFrameV3;
        const bool causalFinalV2 = causalEventAudit
            && args.phase == EvaluationPhase::finalEvaluation;
        require(args.modelCard != File{} && args.annotations != File{}
                    && args.out != File{}
                    && validSha256(args.expectedModelCardSha256)
                    && validSha256(args.expectedNativeArtifactSha256)
                    && validSha256(args.expectedAnnotationsSha256)
                    && (args.phase != EvaluationPhase::smoke
                        || (args.conversionReceipt != File{}
                            && validSha256(args.expectedConversionReceiptSha256)))
                    && (args.phase != EvaluationPhase::finalEvaluation
                        || (args.freezeContract != File{}
                            && validSha256(args.expectedFreezeContractSha256)
                            && args.finalReservation != File{}
                            && validSha256(args.expectedFinalReservationSha256)
                            && (! causalFinalV2
                                || (args.finalConsumption != File{}
                                    && validSha256(args.expectedFinalConsumptionSha256)
                                    && args.finalOutcome != File{}
                                    && validSha256(args.expectedFinalOutcomeSha256))))),
                "usage: audit_pulsenet_egmd_events --phase smoke|calibration|final --model-card CARD --expected-model-card-sha256 HEX --expected-native-artifact-sha256 HEX --annotations JSON --expected-annotations-sha256 HEX [--conversion-receipt JSON --expected-conversion-receipt-sha256 HEX] [--freeze-contract JSON --expected-freeze-contract-sha256 HEX --final-reservation JSON --expected-final-reservation-sha256 HEX --final-consumption JSON --expected-final-consumption-sha256 HEX --final-outcome JSON --expected-final-outcome-sha256 HEX] [--event-extraction strict-plateau-v1|causal-threshold-v2|causal-frame-v3 --onset-activation-threshold N --drums-activation-threshold N --release-ratio N] --out JSON");
        require(! args.out.exists(), "output already exists (no overwrite)");

        require(String(STRUKTURE_SOURCE_COMMIT) != "unknown" && STRUKTURE_SOURCE_DIRTY == 0,
                "evaluator must be built from an identified clean source commit");
        require(validSha256(String(STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256)),
                "evaluator must embed a valid realtime source-manifest SHA-256");
        requireNoSymlinkChain(args.modelCard, "model card");
        requireNoSymlinkChain(args.annotations, "annotation artifact");
        if (args.phase == EvaluationPhase::smoke)
            requireNoSymlinkChain(args.conversionReceipt, "conversion receipt");
        if (args.phase == EvaluationPhase::finalEvaluation)
        {
            requireNoSymlinkChain(args.freezeContract, "freeze contract");
            requireNoSymlinkChain(args.finalReservation, "final reservation");
            if (causalFinalV2)
            {
                requireNoSymlinkChain(args.finalConsumption, "final consumption marker");
                requireNoSymlinkChain(args.finalOutcome, "final outcome");
            }
        }
        const auto modelCard = snapshotFile(args.modelCard, kMaxModelCardBytes, "model card");
        Snapshot annotations;
        if (! causalFinalV2)
            annotations = snapshotFile(
                args.annotations, kMaxAnnotationsBytes, "annotation artifact");
        Snapshot receipt;
        if (args.phase == EvaluationPhase::smoke)
            receipt = snapshotFile(args.conversionReceipt, kMaxReceiptBytes, "conversion receipt");
        require(modelCard.sha256 == args.expectedModelCardSha256, "model-card SHA-256 mismatch");
        if (! causalFinalV2)
            require(annotations.sha256 == args.expectedAnnotationsSha256,
                    "annotation SHA-256 mismatch");
        if (args.phase == EvaluationPhase::smoke)
            require(receipt.sha256 == args.expectedConversionReceiptSha256,
                    "conversion-receipt SHA-256 mismatch");
        const auto executableFile = File::getSpecialLocation(File::currentExecutableFile);
        const auto executableAtStart = snapshotIdentityFile(executableFile, executableFile.getSize(),
                                                            "evaluator executable");
        CycleControl cycle;
        ValidatedInputs validated;
        if (causalFinalV2)
        {
            // Validate durable claim/outcome evidence, then structurally preflight
            // the one-use annotations and runtime before publishing evaluation start.
            cycle = loadCausalFinalCycleControlV2(
                args, modelCard, canonicalFinalEvaluationLedgerRoot());
            annotations = snapshotFile(
                args.annotations, kMaxAnnotationsBytes, "causal-v2 annotation artifact");
            require(annotations.sha256 == args.expectedAnnotationsSha256,
                    "annotation SHA-256 mismatch");
            validated = validateCausalFinalInputsV2(args, modelCard, annotations, cycle);
        }
        else
        {
            validated = validateInputs(args, modelCard, annotations, receipt);
        }
        // AudioDeviceManager lifecycle is message-thread-bound inside JUCE.  Legacy
        // v1 pre-creates analyzers before its marker; causal-v2 consumption was already
        // made durable by the claimed annotation path.  Destroy all on this thread.
        std::vector<std::unique_ptr<NativeRealtimeAudioAnalyzer>> renderAnalyzers;
        renderAnalyzers.reserve(validated.renders.size());
        for (size_t renderIndex = 0; renderIndex < validated.renders.size(); ++renderIndex)
            renderAnalyzers.push_back(std::make_unique<NativeRealtimeAudioAnalyzer>());
        const auto inferenceWorkerCount = boundedInferenceWorkerCount(validated.renders.size());
        if (args.phase == EvaluationPhase::finalEvaluation && ! causalFinalV2)
        {
            cycle = loadFinalCycleControl(args, validated, executableAtStart);
            auto marker = makeObj({
                { "schema", "strukture.pulsenet.egmd_final_evaluation_consumption.v1" },
                { "status", "consumed_started_no_retry" },
                { "reservationId", cycle.reservationId },
                { "freezeId", cycle.freezeId },
                { "finalSetId", cycle.finalSetId },
                { "finalSelectionDigest", cycle.selectionDigest },
                { "evaluatorSha256", executableAtStart.sha256 },
                { "startedAt", Time::getCurrentTime().toISO8601(true) },
            });
            marker->setProperty("consumptionId", canonicalDigest(var(marker.get())));
            atomicNoOverwrite(cycle.consumptionMarker,
                              canonicalJson(var(marker.get())) + "\n", true);
            cycle.consumptionMarkerSnapshot = snapshotFile(
                cycle.consumptionMarker, kMaxCycleContractBytes,
                "final consumption marker");
        }
        const auto onsetThreshold = causalEventAudit
            ? args.eventExtraction.onsetActivationThreshold
            : (cycle.qualityThresholdsFrozen
                   ? cycle.onsetThreshold : kOnsetDiagnosticThreshold);
        const auto drumsThreshold = causalEventAudit
            ? args.eventExtraction.drumsActivationThreshold
            : (cycle.qualityThresholdsFrozen
                   ? cycle.drumsThreshold : kDrumsDiagnosticThreshold);
        if (causalEventAudit && args.phase == EvaluationPhase::finalEvaluation)
        {
            require(exactDoubleBits(onsetThreshold, cycle.onsetThreshold)
                        && exactDoubleBits(drumsThreshold, cycle.drumsThreshold),
                    "causal final thresholds differ from the frozen threshold profile");
        }
        std::unique_ptr<PinnedInferenceInputs> pinnedInference;
        if (causalFinalV2)
        {
            pinnedInference = std::make_unique<PinnedInferenceInputs>();
            pinnedInference->privateDirectory =
                std::make_unique<SecurePrivateDirectory>(args.out.getParentDirectory());
            pinnedInference->nativeArtifact =
                pinnedInference->privateDirectory->copyFromSnapshot(
                    validated.nativeArtifact, "pulsenet.native.json",
                    "causal-v2 pinned native artifact");
            pinnedInference->nativeIdentity.file = validated.nativeArtifact.file;
            pinnedInference->nativeIdentity.sha256 = validated.nativeArtifact.sha256;
            pinnedInference->nativeIdentity.bytes = validated.nativeArtifact.bytes;
            pinnedInference->nativeIdentity.modificationTime =
                validated.nativeArtifact.modificationTime;
            pinnedInference->audioFiles.reserve(validated.renders.size());
            pinnedInference->audioIdentities.reserve(validated.renders.size());
            AudioFormatManager preflightFormats;
            strukture::audio::registerSupportedAudioFormats(preflightFormats);
            for (size_t renderIndex = 0;
                 renderIndex < validated.renders.size(); ++renderIndex)
            {
                const auto& render = validated.renders[renderIndex];
                const auto audio = snapshotFile(
                    render.wav, kMaxAudioBytes,
                    "causal-v2 preflight audio " + render.renderId);
                require(audio.bytes == render.bytes && audio.sha256 == render.sha256,
                        "causal-v2 preflight audio differs from annotation binding");
                const auto privateAudio =
                    pinnedInference->privateDirectory->copyFromSnapshot(
                        audio,
                        "audio-" + String(static_cast<int>(renderIndex)) + ".wav",
                        "causal-v2 pinned audio " + render.renderId);
                auto stream = privateAudio.createInputStream();
                require(stream != nullptr && ! stream->failedToOpen(),
                        "causal-v2 preflight cannot open pinned audio " + render.renderId);
                auto reader = std::unique_ptr<AudioFormatReader>(
                    preflightFormats.createReaderFor(std::move(stream)));
                require(reader != nullptr
                            && reader->lengthInSamples == render.frameCount
                            && exactDoubleBits(reader->sampleRate, render.sampleRate)
                            && static_cast<int>(reader->numChannels) == render.channels
                            && static_cast<int>(reader->bitsPerSample)
                                   == render.bitsPerSample,
                        "causal-v2 pinned audio metadata differs from annotations");
                Snapshot identity;
                identity.file = audio.file;
                identity.sha256 = audio.sha256;
                identity.bytes = audio.bytes;
                identity.modificationTime = audio.modificationTime;
                pinnedInference->audioFiles.push_back(privateAudio);
                pinnedInference->audioIdentities.push_back(std::move(identity));
            }
            for (size_t renderIndex = 0;
                 renderIndex < renderAnalyzers.size(); ++renderIndex)
            {
                const auto modelPreflight =
                    renderAnalyzers[renderIndex]->loadPulseNetModel(
                        pinnedInference->nativeArtifact);
                require(modelPreflight.wasOk()
                            && renderAnalyzers[renderIndex]->isPulseNetModelLoaded(),
                        "causal-v2 native runtime preflight failed for render "
                            + String(static_cast<int>(renderIndex)) + ": "
                            + modelPreflight.getErrorMessage());
                requireLoadedNativeIdentity(
                    *renderAnalyzers[renderIndex],
                    args.expectedNativeArtifactSha256,
                    validated.modelId, validated.modelVersion,
                    args.eventExtraction, cycle.thresholdProfileId, true);
            }
            pinnedInference->privateDirectory->requireUnchangedCopy(
                pinnedInference->nativeArtifact,
                pinnedInference->nativeIdentity,
                "causal-v2 pinned native artifact");
            for (size_t renderIndex = 0;
                 renderIndex < validated.renders.size(); ++renderIndex)
                pinnedInference->privateDirectory->requireUnchangedCopy(
                    pinnedInference->audioFiles[renderIndex],
                    pinnedInference->audioIdentities[renderIndex],
                    "causal-v2 pinned audio "
                        + validated.renders[renderIndex].renderId);
            publishCausalEvaluationConsumption(args, cycle, executableAtStart);
        }
        const auto renderInferences = inferRendersBoundedParallel(
            validated.renders, renderAnalyzers, inferenceWorkerCount,
            args.out.getParentDirectory(),
            validated.nativeArtifact,
            args.expectedNativeArtifactSha256, validated.modelId, validated.modelVersion,
            args.eventExtraction,
            causalFinalV2 ? cycle.thresholdProfileId : String {},
            causalFinalV2, pinnedInference.get());
        std::vector<strukture::pulsenet::EventCandidate> allOnsetCandidates;
        std::vector<strukture::pulsenet::EventCandidate> allDrumsCandidates;
        std::vector<strukture::pulsenet::EventReference> allReferences;
        Array<var> renderReports;
        String inferenceDigestMaterial;
        double onsetMacro50 = 0.0, onsetMacro100 = 0.0, onsetMacro150 = 0.0;
        double drumsMacro50 = 0.0, drumsMacro100 = 0.0, drumsMacro150 = 0.0;
        double worstOnsetAp = std::numeric_limits<double>::infinity();
        double worstDrumsAp = std::numeric_limits<double>::infinity();
        String worstOnsetRender, worstDrumsRender;
        int64 totalFrames = 0;
        int64 totalPositiveHits = 0;
        int64 totalSimultaneousEvents = 0;

        for (size_t renderIndex = 0; renderIndex < validated.renders.size(); ++renderIndex)
        {
            const auto& render = validated.renders[renderIndex];
            const auto& inference = renderInferences[renderIndex];
            const auto onsetRanked = strukture::pulsenet::evaluateRanked(
                inference.onsetCandidates, render.metricReferences);
            const auto drumsRanked = strukture::pulsenet::evaluateRanked(
                inference.drumsCandidates, render.metricReferences);
            const auto onset100 = toleranceAt(onsetRanked, 100.0).averagePrecision;
            const auto drums100 = toleranceAt(drumsRanked, 100.0).averagePrecision;
            onsetMacro50 += toleranceAt(onsetRanked, 50.0).averagePrecision;
            onsetMacro100 += onset100;
            onsetMacro150 += toleranceAt(onsetRanked, 150.0).averagePrecision;
            drumsMacro50 += toleranceAt(drumsRanked, 50.0).averagePrecision;
            drumsMacro100 += drums100;
            drumsMacro150 += toleranceAt(drumsRanked, 150.0).averagePrecision;
            if (onset100 < worstOnsetAp)
            {
                worstOnsetAp = onset100;
                worstOnsetRender = render.renderId;
            }
            if (drums100 < worstDrumsAp)
            {
                worstDrumsAp = drums100;
                worstDrumsRender = render.renderId;
            }
            const auto onsetOperating = strukture::pulsenet::evaluateAtThreshold(
                inference.onsetCandidates, render.metricReferences, 100.0,
                onsetThreshold);
            const auto drumsOperating = strukture::pulsenet::evaluateAtThreshold(
                inference.drumsCandidates, render.metricReferences, 100.0,
                drumsThreshold);
            const auto onsetDiagnostic = args.phase == EvaluationPhase::finalEvaluation
                    && ! causalEventAudit
                ? strukture::pulsenet::evaluateAtThreshold(
                    inference.onsetCandidates, render.metricReferences, 100.0,
                    kOnsetDiagnosticThreshold)
                : onsetOperating;
            const auto drumsDiagnostic = args.phase == EvaluationPhase::finalEvaluation
                    && ! causalEventAudit
                ? strukture::pulsenet::evaluateAtThreshold(
                    inference.drumsCandidates, render.metricReferences, 100.0,
                    kDrumsDiagnosticThreshold)
                : drumsOperating;
            renderReports.add(var(makeObj({
                { "renderId", render.renderId },
                { "sourceGroupId", render.sourceGroupId },
                { "semanticDigest", render.semanticDigest },
                { "audio", var(makeObj({
                    { "path", render.wav.getFullPathName() },
                    { "relativePath", render.relativePath },
                    { "byteCount", render.bytes },
                    { "sha256", render.sha256 },
                    { "sampleRate", render.sampleRate },
                    { "frameCount", render.frameCount },
                    { "channels", render.channels },
                    { "bitsPerSample", render.bitsPerSample },
                    { "identityVerifiedBeforeAndAfterInference", true },
                }).get()) },
                { "modelFrameCount15Hz", static_cast<int64>(inference.frames.size()) },
                { "referenceEventCount", static_cast<int64>(render.metricReferences.size()) },
                { "positiveHitCount", render.positiveHitCount },
                { "simultaneousEventCount", render.simultaneousEventCount },
                { "referenceEventsPerSecond", static_cast<double>(render.metricReferences.size())
                                                   / (static_cast<double>(render.frameCount) / render.sampleRate) },
                { "seriesDigest", inference.seriesDigest },
                { "onset", var(makeObj({
                    { "averagePrecision", apSummary(onsetRanked) },
                    { "operatingPoint", operatingPointToVar(
                        onsetOperating, args.phase != EvaluationPhase::finalEvaluation) },
                    { "diagnosticOperatingPoint", operatingPointToVar(
                        onsetDiagnostic, true) },
                }).get()) },
                { "drumsLikelihood", var(makeObj({
                    { "averagePrecision", apSummary(drumsRanked) },
                    { "operatingPoint", operatingPointToVar(
                        drumsOperating, args.phase != EvaluationPhase::finalEvaluation) },
                    { "diagnosticOperatingPoint", operatingPointToVar(
                        drumsDiagnostic, true) },
                }).get()) },
            }).get()));
            allOnsetCandidates.insert(allOnsetCandidates.end(),
                                      inference.onsetCandidates.begin(), inference.onsetCandidates.end());
            allDrumsCandidates.insert(allDrumsCandidates.end(),
                                      inference.drumsCandidates.begin(), inference.drumsCandidates.end());
            allReferences.insert(allReferences.end(), render.metricReferences.begin(), render.metricReferences.end());
            inferenceDigestMaterial << render.renderId << "\t" << inference.seriesDigest << "\n";
            totalFrames += static_cast<int64>(inference.frames.size());
            totalPositiveHits += render.positiveHitCount;
            totalSimultaneousEvents += render.simultaneousEventCount;
        }

        const auto onsetRanked = strukture::pulsenet::evaluateRanked(allOnsetCandidates, allReferences);
        const auto drumsRanked = strukture::pulsenet::evaluateRanked(allDrumsCandidates, allReferences);
        const auto onsetOperating = strukture::pulsenet::evaluateAtThreshold(
            allOnsetCandidates, allReferences, 100.0, onsetThreshold);
        const auto drumsOperating = strukture::pulsenet::evaluateAtThreshold(
            allDrumsCandidates, allReferences, 100.0, drumsThreshold);
        const auto onsetDiagnostic = args.phase == EvaluationPhase::finalEvaluation
                && ! causalEventAudit
            ? strukture::pulsenet::evaluateAtThreshold(
                allOnsetCandidates, allReferences, 100.0, kOnsetDiagnosticThreshold)
            : onsetOperating;
        const auto drumsDiagnostic = args.phase == EvaluationPhase::finalEvaluation
                && ! causalEventAudit
            ? strukture::pulsenet::evaluateAtThreshold(
                allDrumsCandidates, allReferences, 100.0, kDrumsDiagnosticThreshold)
            : drumsOperating;
        const bool qualityPass = args.phase == EvaluationPhase::finalEvaluation
            && onsetOperating.metrics.precision >= cycle.onsetMinimumPrecision
            && onsetOperating.metrics.recall >= cycle.onsetMinimumRecall
            && drumsOperating.metrics.precision >= cycle.drumsMinimumPrecision
            && drumsOperating.metrics.recall >= cycle.drumsMinimumRecall;
        const auto divisor = static_cast<double>(validated.renders.size());
        const auto inferenceMaterial = inferenceDigestMaterial.toUTF8();
        const auto inferenceDigest = SHA256(inferenceMaterial.getAddress(),
                                            static_cast<size_t>(inferenceMaterial.sizeInBytes() - 1))
            .toHexString().toLowerCase();

        requireUnchanged(modelCard, "model card");
        requireUnchanged(annotations, "annotation artifact");
        if (args.phase == EvaluationPhase::smoke)
            requireUnchanged(receipt, "conversion receipt");
        if (args.phase == EvaluationPhase::finalEvaluation)
        {
            requireUnchanged(cycle.freezeSnapshot, "freeze contract");
            requireUnchanged(cycle.reservationSnapshot, "final reservation");
            requireUnchanged(cycle.consumptionMarkerSnapshot, "final consumption marker");
            if (causalFinalV2)
            {
                requireUnchanged(cycle.evaluationMarkerSnapshot,
                                 "final evaluation consumption marker");
                requireUnchanged(cycle.outcomeSnapshot, "final outcome");
                requireUnchanged(cycle.holdoutPlanSnapshot, "fresh holdout plan");
                requireUnchanged(cycle.finalMaterializationSnapshot,
                                 "final materialization");
            }
            else
            {
                requireUnchanged(cycle.calibrationReportSnapshot, "calibration report");
                requireUnchanged(cycle.validationSelectionSnapshot, "calibration selection");
            }
        }
        requireUnchanged(validated.nativeArtifact, "native artifact");
        for (size_t index = 0; index < validated.nestedSources.size(); ++index)
            requireUnchangedIdentity(validated.nestedSources[index],
                                     "nested annotation source " + String(static_cast<int>(index)));
        const auto executableAtReport = snapshotIdentityFile(executableFile, executableAtStart.bytes,
                                                             "evaluator executable");
        require(executableAtReport.sha256 == executableAtStart.sha256
                    && executableAtReport.modificationTime == executableAtStart.modificationTime,
                "evaluator executable changed during audit");

        auto inputBindings = makeObj({
            { "modelCard", snapshotBinding(modelCard) },
            { "nativeArtifact", snapshotBinding(validated.nativeArtifact) },
            { "annotations", var(makeObj({
                { "path", annotations.file.getFullPathName() },
                { "byteCount", annotations.bytes },
                { "sha256", annotations.sha256 },
                { "manifestId", getObjProp(validated.annotations, "manifestId") },
            }).get()) },
            { "annotationSourceBindings", getObjProp(validated.annotations, "sourceBindings") },
            { "rosterProjection", var(makeObj({
                { "algorithm", "sha256-canonical-path-independent-roster-v1" },
                { "sha256", validated.rosterProjectionSha256 },
            }).get()) },
        });
        if (args.phase == EvaluationPhase::smoke)
            inputBindings->setProperty("conversionReceipt", var(makeObj({
                { "path", receipt.file.getFullPathName() },
                { "byteCount", receipt.bytes },
                { "sha256", receipt.sha256 },
                { "controllerDigest", getObjProp(validated.receipt, "controllerDigest") },
            }).get()));
        if (args.phase == EvaluationPhase::finalEvaluation)
        {
            inputBindings->setProperty("freezeContract", snapshotBinding(cycle.freezeSnapshot));
            inputBindings->setProperty("finalReservation", snapshotBinding(cycle.reservationSnapshot));
            inputBindings->setProperty("consumptionMarker",
                                       snapshotBinding(cycle.consumptionMarkerSnapshot));
            if (causalFinalV2)
            {
                inputBindings->setProperty(
                    "evaluationConsumptionMarker",
                    snapshotBinding(cycle.evaluationMarkerSnapshot));
                inputBindings->setProperty("finalOutcome",
                                           snapshotBinding(cycle.outcomeSnapshot));
                inputBindings->setProperty("validationHoldoutPlan",
                                           snapshotBinding(cycle.holdoutPlanSnapshot));
                inputBindings->setProperty("finalSetMaterialization",
                                           snapshotBinding(cycle.finalMaterializationSnapshot));
            }
            else
            {
                inputBindings->setProperty("validationSelection",
                                           snapshotBinding(cycle.validationSelectionSnapshot));
                inputBindings->setProperty("validationCalibrationReport",
                                           snapshotBinding(cycle.calibrationReportSnapshot));
            }
        }

        const bool finalPhase = args.phase == EvaluationPhase::finalEvaluation;
        const auto reportStatus = finalPhase
            ? (qualityPass ? String("final_quality_gate_passed")
                           : String("final_quality_gate_failed"))
            : (args.phase == EvaluationPhase::calibration
                   ? String("validation_calibration_complete_thresholds_unfrozen")
                   : String("measurement_complete_quality_thresholds_unfrozen"));

        auto evaluationPolicy = makeObj({
            { "modelFrameRateHz", kFrameRate },
            { "frameBoundaryRule", "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15); final partial included" },
            { "scoreAvailability", causalEventAudit
                ? String("feature_frame_end") : String("block_end") },
            { "candidateRule", causalFrameV3
                ? String(kCausalFrameCandidateRuleV3)
                : (causalEventAudit
                    ? String("causal_inactive_to_active_threshold_crossing_on_current_frame")
                    : String("strict_plateau_peaks_without_amplitude_threshold_or_nms")) },
            { "causalTolerancesMs", var(Array<var> { 50.0, 100.0, 150.0 }) },
            { "primaryToleranceMs", 100.0 },
            { "onsetOperatingThreshold", onsetThreshold },
            { "drumsLikelihoodOperatingThreshold", drumsThreshold },
            { "operatingThresholdsAffectQuality", finalPhase },
            { "thresholdProfileId", finalPhase ? var(cycle.thresholdProfileId) : var() },
            { "onsetDiagnosticThreshold", kOnsetDiagnosticThreshold },
            { "drumsLikelihoodDiagnosticThreshold", kDrumsDiagnosticThreshold },
            { "diagnosticThresholdsAffectQuality", false },
        });
        if (causalEventAudit)
        {
            if (causalFrameV3)
            {
                evaluationPolicy->setProperty("eventExtraction", "causal-frame-v3");
                evaluationPolicy->setProperty("extractor", kCausalFrameExtractorV3);
                evaluationPolicy->setProperty("maximumEventsPerFramePerHead", 1);
                evaluationPolicy->setProperty("futureLookaheadFrames", 0);
                evaluationPolicy->setProperty("refractoryFrames", 0);
                evaluationPolicy->setProperty("releaseRatio", 1.0);
                evaluationPolicy->setProperty("releaseThresholdUsed", false);
                evaluationPolicy->setProperty("rearmPolicy", "stateless_each_frame");
            }
            else
            {
                evaluationPolicy->setProperty("eventExtractionVersion", "causal-threshold-v2");
                evaluationPolicy->setProperty("futureFrameLookahead", false);
                evaluationPolicy->setProperty("releaseRatio", args.eventExtraction.releaseRatio);
                evaluationPolicy->setProperty(
                    "onsetReleaseThreshold",
                    onsetThreshold * args.eventExtraction.releaseRatio);
                evaluationPolicy->setProperty(
                    "drumsLikelihoodReleaseThreshold",
                    drumsThreshold * args.eventExtraction.releaseRatio);
            }
        }

        auto reportObject = makeObj({
            { "schema", causalFrameV3
                ? String("strukture.pulsenet.egmd_native_causal_event_audit.v3")
                : (causalEventAudit
                    ? String("strukture.pulsenet.egmd_native_causal_event_audit.v2")
                    : String("strukture.pulsenet.egmd_native_raw_event_audit.v1")) },
            { "generatedAt", Time::getCurrentTime().toISO8601(true) },
            { "status", reportStatus },
            { "purpose", finalPhase ? String("publisher_midi_frozen_final_quality_gate")
                                      : String("publisher_midi_native_raw_event_measurement_only") },
            { "evaluationPhase", phaseName(args.phase) },
            { "evaluationRole", validated.evaluationRole },
            { "qualityGateApplied", finalPhase },
            { "qualityThresholdsFrozen", cycle.qualityThresholdsFrozen },
            { "qualityPass", finalPhase ? var(qualityPass) : var() },
            { "qualityGateScope", causalFrameV3
                ? String("candidate_native_current_frame_threshold_per_frame_quality_only")
                : (causalEventAudit
                    ? String("candidate_native_current_frame_threshold_crossing_quality_only")
                    : String("candidate_native_strict_plateau_event_quality_only")) },
            { "appRuntimeCertified", false },
            { "appIntegrationAttempted", false },
            { "trainingEligible", false },
            { "candidateLearningBlocked", false },
            { "humanApprovalRequired", false },
            { "humanVerificationRequired", false },
            { "humanClaimed", false },
            { "humanReviewed", false },
            { "localHumanReviewed", false },
            { "promotionEligible", false },
            { "promotionReady", false },
            { "trainingLaunched", false },
            { "rawSignalTargets", getObjProp(validated.annotations, "rawSignalTargets") },
            { "evaluationPolicy", var(evaluationPolicy.get()) },
            { "summary", var(makeObj({
                { "renderCount", static_cast<int64>(validated.renders.size()) },
                { "sourceGroupCount", static_cast<int64>(validated.renders.size()) },
                { "referenceEventCount", static_cast<int64>(allReferences.size()) },
                { "positiveHitCount", totalPositiveHits },
                { "simultaneousEventCount", totalSimultaneousEvents },
                { "modelFrameCount15Hz", totalFrames },
            }).get()) },
            { "onset", var(makeObj({
                { "rawOutputIndex", kOnsetSignalIndex },
                { "rawOutputKey", "onset" },
                { "microCausalEventMetrics", finalPhase
                    ? frozenFinalRankedSummaryToVar(onsetRanked) : rankedToVar(onsetRanked) },
                { "macroAveragePrecision", var(makeObj({
                    { "causal50ms", onsetMacro50 / divisor },
                    { "causal100msPrimary", onsetMacro100 / divisor },
                    { "causal150ms", onsetMacro150 / divisor },
                }).get()) },
                { "operatingPoint", operatingPointToVar(onsetOperating, ! finalPhase) },
                { "diagnosticOperatingPoint", operatingPointToVar(onsetDiagnostic, true) },
                { "minimumPrecision", finalPhase ? var(cycle.onsetMinimumPrecision) : var() },
                { "minimumRecall", finalPhase ? var(cycle.onsetMinimumRecall) : var() },
                { "qualityPass", finalPhase
                    ? var(onsetOperating.metrics.precision >= cycle.onsetMinimumPrecision
                          && onsetOperating.metrics.recall >= cycle.onsetMinimumRecall)
                    : var() },
                { "worstRenderAt100ms", worstOnsetRender },
            }).get()) },
            { "drumsLikelihood", var(makeObj({
                { "rawOutputIndex", kDrumsSignalIndex },
                { "rawOutputKey", "drumsLikelihood" },
                { "microCausalEventMetrics", finalPhase
                    ? frozenFinalRankedSummaryToVar(drumsRanked) : rankedToVar(drumsRanked) },
                { "macroAveragePrecision", var(makeObj({
                    { "causal50ms", drumsMacro50 / divisor },
                    { "causal100msPrimary", drumsMacro100 / divisor },
                    { "causal150ms", drumsMacro150 / divisor },
                }).get()) },
                { "operatingPoint", operatingPointToVar(drumsOperating, ! finalPhase) },
                { "diagnosticOperatingPoint", operatingPointToVar(drumsDiagnostic, true) },
                { "minimumPrecision", finalPhase ? var(cycle.drumsMinimumPrecision) : var() },
                { "minimumRecall", finalPhase ? var(cycle.drumsMinimumRecall) : var() },
                { "qualityPass", finalPhase
                    ? var(drumsOperating.metrics.precision >= cycle.drumsMinimumPrecision
                          && drumsOperating.metrics.recall >= cycle.drumsMinimumRecall)
                    : var() },
                { "worstRenderAt100ms", worstDrumsRender },
            }).get()) },
            { "renders", var(renderReports) },
            { "inferenceSeriesDigest", var(makeObj({
                { "algorithm", "sha256-render-ordered-series-digests-v1" },
                { "sha256", inferenceDigest },
            }).get()) },
            { "inputBindings", var(inputBindings.get()) },
            { "buildProvenance", var(makeObj({
                { "sourceCommit", STRUKTURE_SOURCE_COMMIT },
                { "sourceDirty", static_cast<bool>(STRUKTURE_SOURCE_DIRTY) },
                { "realtimeSourceManifestSha256", STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256 },
                { "finalEvaluationLedgerRoot",
                    canonicalFinalEvaluationLedgerRoot().getFullPathName() },
                { "compiler", compilerName() },
                { "platform", platformName() },
                { "juceVersion", String(JUCE_MAJOR_VERSION) + "." + String(JUCE_MINOR_VERSION)
                                     + "." + String(JUCE_BUILDNUMBER) },
                { "inferenceExecution", var(makeObj({
                    { "mode", "bounded_parallel_per_render" },
                    { "effectiveWorkerCount", static_cast<int64>(inferenceWorkerCount) },
                    { "maximumWorkerCount", kMaxInferenceWorkerCount },
                    { "scheduling", "fixed_strided_render_indices" },
                    { "reductionOrder", "canonical_roster_order" },
                    { "analyzerLifecycle", "main_thread_preflight_and_destruction" },
                }).get()) },
                { "executable", var(makeObj({
                    { "path", executableAtStart.file.getFullPathName() },
                    { "byteCount", executableAtStart.bytes },
                    { "sha256AtStart", executableAtStart.sha256 },
                    { "sha256AtReport", executableAtReport.sha256 },
                }).get()) },
            }).get()) },
        });
        if (causalFrameV3 && finalPhase)
        {
            reportObject->setProperty("nativeAppRuntimeParity", var(makeObj({
                { "eventExtraction", "causal-frame-v3" },
                { "checkedForEveryFrameAndHead", true },
                { "status", "exact_match" },
                { "appOutputs", "onsetEvent_and_drumsEvent" },
                { "independentEvaluatorRule", kCausalFrameCandidateRuleV3 },
                { "comparisonBoundary", "double_promoted_float_score_greater_than_or_equal_double_activation_threshold" },
                { "stateCarriedAcrossFrames", false },
                { "profileIdentityVerifiedBeforeEvaluationMarker", true },
                { "allAnalyzersPreloadedBeforeEvaluationMarker", true },
                { "inputsPinnedBeforeEvaluationMarker", true },
            }).get()));
        }
        if (finalPhase)
        {
            auto cycleControl = makeObj({
                { "freezeId", cycle.freezeId },
                { "finalSetId", cycle.finalSetId },
                { "thresholdProfileId", cycle.thresholdProfileId },
                { "reservationId", cycle.reservationId },
                { "consumptionPolicy", causalFinalV2
                    ? String("opaque_hashing_preclaim_allowed; semantic_annotation_access_and_native_evaluation_are_independently_one_use; failure_consumes_without_retry")
                    : String("claim_and_marker_are_one_use; failure_consumes_without_retry") },
            });
            if (causalFinalV2)
            {
                cycleControl->setProperty("materializedFinalSetId",
                                          cycle.materializedFinalSetId);
                cycleControl->setProperty("consumptionId", cycle.consumptionId);
                cycleControl->setProperty("evaluationId", cycle.evaluationId);
                cycleControl->setProperty("lifecycleVersion", "causal-final40-v2");
                if (causalFrameV3)
                    cycleControl->setProperty("eventExtraction", "causal-frame-v3");
            }
            else
            {
                cycleControl->setProperty("finalSelectionDigest", cycle.selectionDigest);
            }
            reportObject->setProperty("cycleControl", var(cycleControl.get()));
        }
        var report(reportObject.get());
        rejectForbiddenKeys(report);
        reportObject->setProperty("reportDigest", var(makeObj({
            { "algorithm", "sha256-canonical-json-v1" },
            { "sha256", canonicalDigest(report) },
        }).get()));
        const auto json = canonicalJson(var(reportObject.get())) + "\n";
        atomicNoOverwrite(args.out, json);
        std::cout << json;
        return 0;
    }
    catch (const std::exception& error)
    {
        std::cerr << "audit_pulsenet_egmd_events: " << error.what() << "\n";
        return 2;
    }
}
