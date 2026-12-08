#include "PulseNetNativeModel.h"

#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <limits>
#include <system_error>
#include <utility>

namespace strukture::pulsenet
{
namespace
{
juce::DynamicObject::Ptr makeObj(std::initializer_list<std::pair<juce::Identifier, juce::var>> props)
{
    auto obj = new juce::DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return obj;
}

bool finite(float value)
{
    return std::isfinite(static_cast<double>(value));
}

constexpr juce::int64 kMaxArtifactBytes = 16ll * 1024ll * 1024ll;
constexpr int kMaxDimension = 4096;
constexpr size_t kMaxTensorElements = 16u * 1024u * 1024u;
constexpr size_t kMaxTotalParameters = 32u * 1024u * 1024u;
constexpr float kMaxCoefficientMagnitude = 1.0e6f;

bool numericVar(const juce::var& value)
{
    return value.isInt() || value.isInt64() || value.isDouble();
}

bool numericProperty(const juce::var& object, const juce::Identifier& key)
{
    auto* obj = object.getDynamicObject();
    return obj != nullptr && obj->hasProperty(key) && numericVar(obj->getProperty(key));
}

bool booleanProperty(const juce::var& object, const juce::Identifier& key, bool expected)
{
    auto* obj = object.getDynamicObject();
    return obj != nullptr && obj->hasProperty(key) && obj->getProperty(key).isBool()
        && static_cast<bool>(obj->getProperty(key)) == expected;
}

bool integralPropertyEquals(const juce::var& object, const juce::Identifier& key, int expected)
{
    if (! numericProperty(object, key))
        return false;
    const auto value = static_cast<double>(object.getDynamicObject()->getProperty(key));
    return std::isfinite(value)
        && std::abs(value - static_cast<double>(expected))
            < std::numeric_limits<double>::epsilon();
}

bool validLowerSha256(const juce::String& value)
{
    return value.length() == 64
        && value == value.toLowerCase()
        && value.containsOnly("0123456789abcdef");
}

bool exactDoubleProperty(const juce::var& object,
                         const juce::Identifier& key,
                         double expected)
{
    if (! numericProperty(object, key))
        return false;
    const auto value = static_cast<double>(object.getDynamicObject()->getProperty(key));
    return std::isfinite(value) && value >= expected && value <= expected;
}

bool exactNonnegativeIntegerProperty(const juce::var& object,
                                     const juce::Identifier& key,
                                     juce::int64& out)
{
    auto* dynamic = object.getDynamicObject();
    if (dynamic == nullptr || ! dynamic->hasProperty(key))
        return false;
    const auto value = dynamic->getProperty(key);
    if (! value.isInt() && ! value.isInt64())
        return false;
    out = value.isInt64() ? static_cast<juce::int64>(value)
                          : static_cast<juce::int64>(static_cast<int>(value));
    return out >= 0;
}

bool finiteNumberInRange(const juce::var& object,
                         const juce::Identifier& key,
                         double minimum,
                         double maximum,
                         double& out)
{
    if (! numericProperty(object, key))
        return false;
    out = static_cast<double>(object.getDynamicObject()->getProperty(key));
    return std::isfinite(out) && out >= minimum && out <= maximum;
}

bool closeEnough(double left, double right)
{
    return std::abs(left - right) <= 1.0e-12
        + 1.0e-12 * std::max(std::abs(left), std::abs(right));
}

bool hasExactProperties(const juce::var& value,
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

bool canonicalJson(const juce::var& value, juce::String& out)
{
    if (value.isVoid() || value.isUndefined())
    {
        out << "null";
        return true;
    }
    if (value.isBool())
    {
        out << (static_cast<bool>(value) ? "true" : "false");
        return true;
    }
    if (value.isInt())
    {
        out << juce::String(static_cast<int>(value));
        return true;
    }
    if (value.isInt64())
    {
        out << juce::String(static_cast<juce::int64>(value));
        return true;
    }
    if (value.isDouble())
    {
        const auto number = static_cast<double>(value);
        if (! std::isfinite(number))
            return false;
        std::array<char, 64> buffer {};
        const auto result = std::to_chars(buffer.data(), buffer.data() + buffer.size(),
                                          number, std::chars_format::general);
        if (result.ec != std::errc {})
            return false;
        auto numberString = juce::String::fromUTF8(
            buffer.data(), static_cast<int>(result.ptr - buffer.data()));
        if (! numberString.containsAnyOf(".eE"))
            numberString << ".0";
        out << numberString;
        return true;
    }
    if (value.isString())
    {
        out << "\"" << juce::JSON::escapeString(value.toString()) << "\"";
        return true;
    }
    if (auto* array = value.getArray())
    {
        out << "[";
        for (int index = 0; index < array->size(); ++index)
        {
            if (index != 0)
                out << ",";
            if (! canonicalJson(array->getReference(index), out))
                return false;
        }
        out << "]";
        return true;
    }
    if (auto* object = value.getDynamicObject())
    {
        std::vector<juce::String> keys;
        const auto& properties = object->getProperties();
        keys.reserve(static_cast<size_t>(properties.size()));
        for (int index = 0; index < properties.size(); ++index)
            keys.push_back(properties.getName(index).toString());
        std::sort(keys.begin(), keys.end());
        out << "{";
        for (size_t index = 0; index < keys.size(); ++index)
        {
            if (index != 0)
                out << ",";
            out << "\"" << juce::JSON::escapeString(keys[index]) << "\":";
            if (! canonicalJson(object->getProperty(juce::Identifier(keys[index])), out))
                return false;
        }
        out << "}";
        return true;
    }
    return false;
}

juce::String canonicalDigestWithoutProperty(const juce::var& value,
                                            const juce::Identifier& excluded)
{
    auto* source = value.getDynamicObject();
    if (source == nullptr)
        return {};
    auto copy = new juce::DynamicObject();
    const auto& properties = source->getProperties();
    for (int index = 0; index < properties.size(); ++index)
    {
        const auto name = properties.getName(index);
        if (name != excluded)
            copy->setProperty(name, properties.getValueAt(index));
    }
    juce::String canonical;
    if (! canonicalJson(juce::var(copy), canonical))
        return {};
    const auto utf8 = canonical.toUTF8();
    return juce::SHA256(utf8.getAddress(), static_cast<size_t>(utf8.sizeInBytes() - 1))
        .toHexString().toLowerCase();
}

bool validateFrameV3Counts(const juce::var& counts,
                           double& precision,
                           double& recall)
{
    if (! hasExactProperties(counts, {
            "truePositive", "falsePositive", "falseNegative",
            "precision", "recall", "f1" }))
        return false;
    juce::int64 truePositive = 0;
    juce::int64 falsePositive = 0;
    juce::int64 falseNegative = 0;
    if (! exactNonnegativeIntegerProperty(counts, "truePositive", truePositive)
        || ! exactNonnegativeIntegerProperty(counts, "falsePositive", falsePositive)
        || ! exactNonnegativeIntegerProperty(counts, "falseNegative", falseNegative))
        return false;

    const auto predicted = static_cast<double>(truePositive)
        + static_cast<double>(falsePositive);
    const auto references = static_cast<double>(truePositive)
        + static_cast<double>(falseNegative);
    precision = predicted > 0.0 ? static_cast<double>(truePositive) / predicted : 0.0;
    recall = references > 0.0 ? static_cast<double>(truePositive) / references : 0.0;
    const auto f1 = precision + recall > 0.0
        ? 2.0 * precision * recall / (precision + recall)
        : 0.0;
    double observedPrecision = 0.0;
    double observedRecall = 0.0;
    double observedF1 = 0.0;
    return finiteNumberInRange(counts, "precision", 0.0, 1.0, observedPrecision)
        && finiteNumberInRange(counts, "recall", 0.0, 1.0, observedRecall)
        && finiteNumberInRange(counts, "f1", 0.0, 1.0, observedF1)
        && closeEnough(observedPrecision, precision)
        && closeEnough(observedRecall, recall)
        && closeEnough(observedF1, f1)
        && precision >= 0.82
        && recall >= 0.62;
}

double roundThreshold(double value)
{
    return std::round(value * 1.0e12) / 1.0e12;
}

bool validateFrameV3Robustness(const juce::var& robustness,
                               const juce::String& foldAssignmentSha,
                               double activationThreshold,
                               double thresholdStep,
                               double precision,
                               double recall)
{
    if (! hasExactProperties(robustness, {
            "foldAssignmentSha256", "foldCount", "groupCount",
            "minimumFoldPrecision", "minimumFoldRecall", "minimumFoldF1",
            "robustMargin", "neighborThresholds", "neighborPlateauPass",
            "allFoldsPass" }))
        return false;
    if (robustness.getDynamicObject()->getProperty("foldAssignmentSha256").toString()
            != foldAssignmentSha
        || ! integralPropertyEquals(robustness, "foldCount", 7)
        || ! integralPropertyEquals(robustness, "groupCount", 77)
        || ! booleanProperty(robustness, "neighborPlateauPass", true)
        || ! booleanProperty(robustness, "allFoldsPass", true))
        return false;

    double minimumFoldPrecision = 0.0;
    double minimumFoldRecall = 0.0;
    double minimumFoldF1 = 0.0;
    double robustMargin = 0.0;
    if (! finiteNumberInRange(
            robustness, "minimumFoldPrecision", 0.80, 1.0, minimumFoldPrecision)
        || ! finiteNumberInRange(
            robustness, "minimumFoldRecall", 0.60, 1.0, minimumFoldRecall)
        || ! finiteNumberInRange(
            robustness, "minimumFoldF1", 0.0, 1.0, minimumFoldF1)
        || ! finiteNumberInRange(
            robustness, "robustMargin", 0.0, 1.0, robustMargin))
        return false;
    const auto expectedMargin = std::min({
        precision - 0.80,
        recall - 0.60,
        minimumFoldPrecision - 0.80,
        minimumFoldRecall - 0.60,
    });
    if (! closeEnough(robustMargin, expectedMargin))
        return false;

    auto* neighbors = robustness.getDynamicObject()
        ->getProperty("neighborThresholds").getArray();
    if (neighbors == nullptr)
        return false;
    std::array<double, 2> expected {};
    int expectedCount = 0;
    const auto lower = roundThreshold(activationThreshold - thresholdStep);
    const auto upper = roundThreshold(activationThreshold + thresholdStep);
    if (lower > 0.0)
        expected[static_cast<size_t>(expectedCount++)] = lower;
    if (upper <= 1.0)
        expected[static_cast<size_t>(expectedCount++)] = upper;
    if (expectedCount != 2 || neighbors->size() != 2)
        return false;
    for (int index = 0; index < expectedCount; ++index)
    {
        const auto& value = neighbors->getReference(index);
        if (! numericVar(value)
            || ! std::isfinite(static_cast<double>(value))
            || ! closeEnough(static_cast<double>(value), expected[static_cast<size_t>(index)]))
            return false;
    }
    return true;
}

bool validateFrameV3Head(const juce::var& head,
                         const juce::String& foldAssignmentSha,
                         double activationThreshold,
                         double thresholdStep)
{
    if (! hasExactProperties(head, {
            "activationThreshold", "minimumPrecision", "minimumRecall",
            "validationCounts", "robustValidation" })
        || ! exactDoubleProperty(head, "minimumPrecision", 0.80)
        || ! exactDoubleProperty(head, "minimumRecall", 0.60))
        return false;
    double precision = 0.0;
    double recall = 0.0;
    return validateFrameV3Counts(
               head.getDynamicObject()->getProperty("validationCounts"),
               precision,
               recall)
        && validateFrameV3Robustness(
               head.getDynamicObject()->getProperty("robustValidation"),
               foldAssignmentSha,
               activationThreshold,
               thresholdStep,
               precision,
               recall);
}

constexpr int kCompositeFoldCount = 7;
constexpr int kCompositeCorpusCount = 2;
constexpr std::array<const char*, kCompositeCorpusCount> kCompositeCorpusKeys {
    "slakh", "star"
};
constexpr std::array<juce::int64, kCompositeCorpusCount> kCompositeCorpusTrackCounts {
    77, 53
};
constexpr juce::int64 kCompositeValidationTrackCount = 130;
constexpr double kCompositeCorpusMinimumPrecision = 0.82;
constexpr double kCompositeCorpusMinimumRecall = 0.62;
constexpr double kCompositeFoldMinimumPrecision = 0.80;
constexpr double kCompositeFoldMinimumRecall = 0.60;
constexpr double kCompositeNeighborMinimumPrecision = 0.80;
constexpr double kCompositeNeighborMinimumRecall = 0.60;

bool strictStringProperty(const juce::var& object,
                          const juce::Identifier& key,
                          juce::String& out)
{
    auto* dynamic = object.getDynamicObject();
    if (dynamic == nullptr || ! dynamic->hasProperty(key))
        return false;
    const auto value = dynamic->getProperty(key);
    if (! value.isString())
        return false;
    out = value.toString();
    return out.isNotEmpty() && out.trim().isNotEmpty();
}

bool strictStringPropertyEquals(const juce::var& object,
                                const juce::Identifier& key,
                                const juce::String& expected)
{
    juce::String observed;
    return strictStringProperty(object, key, observed) && observed == expected;
}

bool strictShaProperty(const juce::var& object,
                       const juce::Identifier& key,
                       juce::String* out = nullptr)
{
    juce::String observed;
    if (! strictStringProperty(object, key, observed) || ! validLowerSha256(observed))
        return false;
    if (out != nullptr)
        *out = observed;
    return true;
}

bool strictIntegerValue(const juce::var& value,
                        juce::int64 minimum,
                        juce::int64 maximum,
                        juce::int64& out)
{
    if (! value.isInt() && ! value.isInt64())
        return false;
    out = value.isInt64() ? static_cast<juce::int64>(value)
                          : static_cast<juce::int64>(static_cast<int>(value));
    return out >= minimum && out <= maximum;
}

bool strictIntegerProperty(const juce::var& object,
                           const juce::Identifier& key,
                           juce::int64 minimum,
                           juce::int64 maximum,
                           juce::int64& out)
{
    auto* dynamic = object.getDynamicObject();
    return dynamic != nullptr
        && dynamic->hasProperty(key)
        && strictIntegerValue(dynamic->getProperty(key), minimum, maximum, out);
}

bool strictIntegerPropertyEquals(const juce::var& object,
                                 const juce::Identifier& key,
                                 juce::int64 expected)
{
    juce::int64 observed = 0;
    return strictIntegerProperty(object, key, expected, expected, observed);
}

bool strictDoubleValue(const juce::var& value, double& out)
{
    if (! value.isDouble())
        return false;
    out = static_cast<double>(value);
    return std::isfinite(out);
}

bool strictDoubleProperty(const juce::var& object,
                          const juce::Identifier& key,
                          double& out)
{
    auto* dynamic = object.getDynamicObject();
    return dynamic != nullptr
        && dynamic->hasProperty(key)
        && strictDoubleValue(dynamic->getProperty(key), out);
}

bool exactlySameDouble(double left, double right)
{
    return left >= right && left <= right;
}

bool strictDoublePropertyEquals(const juce::var& object,
                                const juce::Identifier& key,
                                double expected)
{
    double observed = 0.0;
    return strictDoubleProperty(object, key, observed)
        && exactlySameDouble(observed, expected);
}

bool strictIntegerArray(const juce::var& value,
                        std::array<juce::int64, kCompositeFoldCount>& out)
{
    auto* array = value.getArray();
    if (array == nullptr || array->size() != kCompositeFoldCount)
        return false;
    for (int index = 0; index < kCompositeFoldCount; ++index)
    {
        if (! strictIntegerValue(
                array->getReference(index), 0, std::numeric_limits<juce::int64>::max(),
                out[static_cast<size_t>(index)]))
            return false;
    }
    return true;
}

bool safeCountSum(const std::array<juce::int64, kCompositeFoldCount>& values,
                  juce::int64& out)
{
    out = 0;
    for (const auto value : values)
    {
        if (value > std::numeric_limits<juce::int64>::max() - out)
            return false;
        out += value;
    }
    return true;
}

bool containsAbsolutePath(const juce::var& value)
{
    if (value.isString())
    {
        const auto text = value.toString();
        if (text.startsWithChar('/') || text.startsWith("\\\\"))
            return true;
        return text.length() >= 3
            && juce::CharacterFunctions::isLetter(text[0])
            && text[1] == ':'
            && (text[2] == '/' || text[2] == '\\');
    }
    if (auto* array = value.getArray())
    {
        for (const auto& item : *array)
            if (containsAbsolutePath(item))
                return true;
        return false;
    }
    if (auto* object = value.getDynamicObject())
    {
        const auto& properties = object->getProperties();
        for (int index = 0; index < properties.size(); ++index)
            if (containsAbsolutePath(properties.getValueAt(index)))
                return true;
    }
    return false;
}

struct CompositeValidationSummary
{
    juce::int64 referenceEventCount = 0;
    juce::int64 nativeFeatureFrameCount = 0;
};

struct CompositeCorpusBinding
{
    juce::int64 featureFrameCount = 0;
    std::array<juce::int64, kCompositeFoldCount> foldTrackCounts {};
    std::array<juce::int64, kCompositeFoldCount> foldReferenceEventCounts {};
    std::array<juce::int64, kCompositeFoldCount> foldFeatureFrameCounts {};
};

struct CompositeFoldBinding
{
    std::array<CompositeCorpusBinding, kCompositeCorpusCount> corpora;
};

struct CompositeMetric
{
    juce::int64 truePositive = 0;
    juce::int64 falsePositive = 0;
    juce::int64 falseNegative = 0;
    double precision = 0.0;
    double recall = 0.0;
    double f1 = 0.0;
};

struct CompositeSelectedCorpus
{
    CompositeMetric full;
    std::array<CompositeMetric, kCompositeFoldCount> folds;
    double minimumFoldPrecision = 0.0;
    double minimumFoldRecall = 0.0;
    double minimumFoldF1 = 0.0;
};

struct CompositeSelectedRow
{
    double threshold = 0.0;
    std::array<CompositeSelectedCorpus, kCompositeCorpusCount> corpora;
};

bool validateCompositeFeatureFrameContract(const juce::var& value)
{
    return hasExactProperties(value, {
            "schema", "id", "frameRateHz", "boundaryRule",
            "includeFinalPartial", "finalPartialRule" })
        && strictStringPropertyEquals(
            value, "schema", "strukture.audio.frame_contract.v1")
        && strictStringPropertyEquals(
            value, "id", "exact_sample_clock_15hz_floor_v1")
        && strictIntegerPropertyEquals(value, "frameRateHz", 15)
        && strictStringPropertyEquals(
            value, "boundaryRule",
            "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)")
        && booleanProperty(value, "includeFinalPartial", true)
        && strictStringPropertyEquals(
            value, "finalPartialRule", "clip_end_to_total_samples");
}

bool validateCompositeGatePolicy(const juce::var& value)
{
    return hasExactProperties(value, {
            "corpusAggregateMinimumPrecision", "corpusAggregateMinimumRecall",
            "everyFoldMinimumPrecision", "everyFoldMinimumRecall",
            "neighborCorpusMinimumPrecision", "neighborCorpusMinimumRecall",
            "wholeComponentFoldsPerCorpus", "maximumFoldCountPerCorpus" })
        && strictDoublePropertyEquals(
            value, "corpusAggregateMinimumPrecision", kCompositeCorpusMinimumPrecision)
        && strictDoublePropertyEquals(
            value, "corpusAggregateMinimumRecall", kCompositeCorpusMinimumRecall)
        && strictDoublePropertyEquals(
            value, "everyFoldMinimumPrecision", kCompositeFoldMinimumPrecision)
        && strictDoublePropertyEquals(
            value, "everyFoldMinimumRecall", kCompositeFoldMinimumRecall)
        && strictDoublePropertyEquals(
            value, "neighborCorpusMinimumPrecision", kCompositeNeighborMinimumPrecision)
        && strictDoublePropertyEquals(
            value, "neighborCorpusMinimumRecall", kCompositeNeighborMinimumRecall)
        && booleanProperty(value, "wholeComponentFoldsPerCorpus", true)
        && strictIntegerPropertyEquals(value, "maximumFoldCountPerCorpus", 7);
}

bool validateCompositeSummary(const juce::var& value,
                              CompositeValidationSummary& out)
{
    if (! hasExactProperties(value, {
            "validationTrackCount", "corpusValidationTrackCounts",
            "referenceEventCount", "nativeFeatureFrameCount",
            "quarantineTrackCountScored",
            "starProspectiveValidationTrackCountScored",
            "final151TrackCountScored" })
        || ! strictIntegerPropertyEquals(
            value, "validationTrackCount", kCompositeValidationTrackCount))
        return false;

    auto* summaryObject = value.getDynamicObject();
    const auto corpusCounts = summaryObject->getProperty("corpusValidationTrackCounts");
    if (! hasExactProperties(corpusCounts, { "slakh", "star" }))
        return false;
    for (int index = 0; index < kCompositeCorpusCount; ++index)
        if (! strictIntegerPropertyEquals(
                corpusCounts, kCompositeCorpusKeys[static_cast<size_t>(index)],
                kCompositeCorpusTrackCounts[static_cast<size_t>(index)]))
            return false;

    return strictIntegerProperty(
               value, "referenceEventCount", 1,
               std::numeric_limits<juce::int64>::max(), out.referenceEventCount)
        && strictIntegerProperty(
               value, "nativeFeatureFrameCount", 1,
               std::numeric_limits<juce::int64>::max(), out.nativeFeatureFrameCount)
        && strictIntegerPropertyEquals(value, "quarantineTrackCountScored", 0)
        && strictIntegerPropertyEquals(
               value, "starProspectiveValidationTrackCountScored", 0)
        && strictIntegerPropertyEquals(value, "final151TrackCountScored", 0);
}

bool validateCompositeFoldBinding(const juce::var& value,
                                  const CompositeValidationSummary& summary,
                                  CompositeFoldBinding& out)
{
    if (! hasExactProperties(value, {
            "algorithm", "maximumFoldCount", "sha256", "corpora" })
        || ! strictStringPropertyEquals(
            value, "algorithm",
            "per_corpus_whole_component_greedy_reference_balance_sha256_v1")
        || ! strictIntegerPropertyEquals(value, "maximumFoldCount", 7)
        || ! strictShaProperty(value, "sha256"))
        return false;

    const auto corpora = value.getDynamicObject()->getProperty("corpora");
    if (! hasExactProperties(corpora, { "slakh", "star" }))
        return false;

    juce::int64 totalReferences = 0;
    juce::int64 totalFrames = 0;
    for (int corpusIndex = 0; corpusIndex < kCompositeCorpusCount; ++corpusIndex)
    {
        const auto corpusKey = kCompositeCorpusKeys[static_cast<size_t>(corpusIndex)];
        const auto expectedTrackCount =
            kCompositeCorpusTrackCounts[static_cast<size_t>(corpusIndex)];
        const auto corpus = corpora.getDynamicObject()->getProperty(corpusKey);
        if (! hasExactProperties(corpus, {
                "corpusKey", "foldCount", "componentCount", "trackCount",
                "foldTrackCounts", "foldReferenceEventCounts", "featureFrameCount",
                "foldFeatureFrameCounts", "sha256" })
            || ! strictStringPropertyEquals(corpus, "corpusKey", corpusKey)
            || ! strictIntegerPropertyEquals(corpus, "foldCount", 7)
            || ! strictIntegerPropertyEquals(corpus, "trackCount", expectedTrackCount)
            || ! strictShaProperty(corpus, "sha256"))
            return false;

        juce::int64 componentCount = 0;
        auto& parsed = out.corpora[static_cast<size_t>(corpusIndex)];
        if (! strictIntegerProperty(
                corpus, "componentCount", kCompositeFoldCount, expectedTrackCount,
                componentCount)
            || ! strictIntegerProperty(
                corpus, "featureFrameCount", 1,
                std::numeric_limits<juce::int64>::max(), parsed.featureFrameCount)
            || ! strictIntegerArray(
                corpus.getDynamicObject()->getProperty("foldTrackCounts"),
                parsed.foldTrackCounts)
            || ! strictIntegerArray(
                corpus.getDynamicObject()->getProperty("foldReferenceEventCounts"),
                parsed.foldReferenceEventCounts)
            || ! strictIntegerArray(
                corpus.getDynamicObject()->getProperty("foldFeatureFrameCounts"),
                parsed.foldFeatureFrameCounts))
            return false;

        for (int fold = 0; fold < kCompositeFoldCount; ++fold)
        {
            const auto position = static_cast<size_t>(fold);
            if (parsed.foldTrackCounts[position] < 1
                || parsed.foldFeatureFrameCounts[position] < parsed.foldTrackCounts[position])
                return false;
        }
        juce::int64 trackSum = 0;
        juce::int64 referenceSum = 0;
        juce::int64 frameSum = 0;
        if (! safeCountSum(parsed.foldTrackCounts, trackSum)
            || ! safeCountSum(parsed.foldReferenceEventCounts, referenceSum)
            || ! safeCountSum(parsed.foldFeatureFrameCounts, frameSum)
            || trackSum != expectedTrackCount
            || frameSum != parsed.featureFrameCount
            || referenceSum > std::numeric_limits<juce::int64>::max() - totalReferences
            || parsed.featureFrameCount
                > std::numeric_limits<juce::int64>::max() - totalFrames)
            return false;
        totalReferences += referenceSum;
        totalFrames += parsed.featureFrameCount;
    }
    return totalReferences == summary.referenceEventCount
        && totalFrames == summary.nativeFeatureFrameCount;
}

bool validateCompositeContentBinding(const juce::var& value)
{
    juce::int64 byteCount = 0;
    return hasExactProperties(value, { "byteCount", "sha256" })
        && strictIntegerProperty(
            value, "byteCount", 1, std::numeric_limits<juce::int64>::max(), byteCount)
        && strictShaProperty(value, "sha256");
}

bool validateCompositeSource(const juce::var& value,
                             const juce::String& modelId,
                             const juce::String& modelVersion)
{
    if (! hasExactProperties(value, {
            "schema", "status", "evaluationRole", "reportDigestSha256",
            "compositeId", "modelId", "modelVersion", "compositeReceipt",
            "sourceDisjointManifest", "combinedTeacher", "featureBindingIndex",
            "checkpoint", "checkpointDatasetManifest",
            "compositeCheckpointIdentitySha256", "trainedNativeArtifact",
            "nativeSnapshotDumper" })
        || ! strictStringPropertyEquals(
            value, "schema",
            "strukture.pulsenet.composite_native_engineering_evaluation.v1")
        || ! strictStringPropertyEquals(
            value, "status", "engineering_quality_gate_passed_no_claim_authority")
        || ! strictStringPropertyEquals(
            value, "evaluationRole",
            "composite_development_engineering_selection_only")
        || ! strictShaProperty(value, "reportDigestSha256")
        || ! strictShaProperty(value, "compositeId")
        || ! strictStringPropertyEquals(value, "modelId", modelId)
        || ! strictStringPropertyEquals(value, "modelVersion", modelVersion)
        || ! strictShaProperty(value, "compositeCheckpointIdentitySha256"))
        return false;

    for (const auto* key : {
             "compositeReceipt", "sourceDisjointManifest", "combinedTeacher",
             "featureBindingIndex", "checkpoint", "checkpointDatasetManifest",
             "trainedNativeArtifact", "nativeSnapshotDumper" })
        if (! validateCompositeContentBinding(
                value.getDynamicObject()->getProperty(key)))
            return false;
    return true;
}

bool validateCompositeNativeAuthority(const juce::var& value,
                                      const CompositeValidationSummary& summary)
{
    if (! hasExactProperties(value, {
            "scoringRuntime", "qualityMetricAuthority",
            "thresholdSelectionAuthority", "nativeTrackCount", "nativeFrameCount",
            "nativeModelLoadedForEveryTrack", "allValidationAudioScoredInFullByNative",
            "finalPartialFrameRequiredForEveryTrack", "unstampedRuntimeProfile",
            "torchRole", "torchEligibilityRule" })
        || ! strictStringPropertyEquals(
            value, "scoringRuntime", "compiled_native_dump_realtime_feature_snapshots")
        || ! strictStringPropertyEquals(
            value, "qualityMetricAuthority", "compiled_native_scores_only")
        || ! strictStringPropertyEquals(
            value, "thresholdSelectionAuthority", "compiled_native_scores_only")
        || ! strictIntegerPropertyEquals(
            value, "nativeTrackCount", kCompositeValidationTrackCount)
        || ! strictIntegerPropertyEquals(
            value, "nativeFrameCount", summary.nativeFeatureFrameCount)
        || ! booleanProperty(value, "nativeModelLoadedForEveryTrack", true)
        || ! booleanProperty(value, "allValidationAudioScoredInFullByNative", true)
        || ! booleanProperty(value, "finalPartialFrameRequiredForEveryTrack", true)
        || ! strictStringPropertyEquals(
            value, "torchRole", "same_input_fail_closed_diagnostic_only")
        || ! strictStringPropertyEquals(
            value, "torchEligibilityRule",
            "exact_selected_and_two_adjacent_decisions_or_veto"))
        return false;

    const auto unstamped = value.getDynamicObject()->getProperty("unstampedRuntimeProfile");
    if (! hasExactProperties(unstamped, {
            "mode", "stateful", "futureFrameLookahead", "onset", "drumsLikelihood" })
        || ! strictStringPropertyEquals(
            unstamped, "mode", "legacy_per_frame_threshold_v1")
        || ! booleanProperty(unstamped, "stateful", false)
        || ! booleanProperty(unstamped, "futureFrameLookahead", false))
        return false;
    const auto onset = unstamped.getDynamicObject()->getProperty("onset");
    const auto drums = unstamped.getDynamicObject()->getProperty("drumsLikelihood");
    return hasExactProperties(onset, { "activationThreshold" })
        && hasExactProperties(drums, { "activationThreshold" })
        && strictDoublePropertyEquals(
            onset, "activationThreshold", 0.44999998807907104)
        && strictDoublePropertyEquals(
            drums, "activationThreshold", 0.550000011920929);
}

bool validateCompositeAuthorityBoundary(const juce::var& value)
{
    if (! hasExactProperties(value, {
            "engineeringSelectionOnly", "compiledNativeQualityAuthority",
            "torchQualityAuthority", "trainingAuthority",
            "starProspectiveValidationAccessAuthorized", "validationClaimAuthorized",
            "freezeAuthorized", "final151AccessAuthorized", "finalEvaluationAuthorized",
            "promotionAuthorized", "appIntegrationAuthorized" }))
        return false;
    return booleanProperty(value, "engineeringSelectionOnly", true)
        && booleanProperty(value, "compiledNativeQualityAuthority", true)
        && booleanProperty(value, "torchQualityAuthority", false)
        && booleanProperty(value, "trainingAuthority", false)
        && booleanProperty(value, "starProspectiveValidationAccessAuthorized", false)
        && booleanProperty(value, "validationClaimAuthorized", false)
        && booleanProperty(value, "freezeAuthorized", false)
        && booleanProperty(value, "final151AccessAuthorized", false)
        && booleanProperty(value, "finalEvaluationAuthorized", false)
        && booleanProperty(value, "promotionAuthorized", false)
        && booleanProperty(value, "appIntegrationAuthorized", false);
}

bool readCompositeMetric(const juce::var& value,
                         bool requireExactFields,
                         CompositeMetric& out)
{
    if (requireExactFields && ! hasExactProperties(value, {
            "truePositive", "falsePositive", "falseNegative",
            "precision", "recall", "f1" }))
        return false;
    if (! strictIntegerProperty(
            value, "truePositive", 0, std::numeric_limits<juce::int64>::max(),
            out.truePositive)
        || ! strictIntegerProperty(
            value, "falsePositive", 0, std::numeric_limits<juce::int64>::max(),
            out.falsePositive)
        || ! strictIntegerProperty(
            value, "falseNegative", 0, std::numeric_limits<juce::int64>::max(),
            out.falseNegative)
        || out.falsePositive > std::numeric_limits<juce::int64>::max() - out.truePositive
        || out.falseNegative > std::numeric_limits<juce::int64>::max() - out.truePositive)
        return false;

    const auto predicted = out.truePositive + out.falsePositive;
    const auto references = out.truePositive + out.falseNegative;
    const auto precision = predicted > 0
        ? static_cast<double>(out.truePositive) / static_cast<double>(predicted)
        : 0.0;
    const auto recall = references > 0
        ? static_cast<double>(out.truePositive) / static_cast<double>(references)
        : 0.0;
    const auto f1 = precision + recall > 0.0
        ? 2.0 * precision * recall / (precision + recall)
        : 0.0;
    if (! strictDoubleProperty(value, "precision", out.precision)
        || ! strictDoubleProperty(value, "recall", out.recall)
        || ! strictDoubleProperty(value, "f1", out.f1))
        return false;
    return exactlySameDouble(out.precision, precision)
        && exactlySameDouble(out.recall, recall)
        && exactlySameDouble(out.f1, f1);
}

bool validateCompositeSelectedCorpus(
    const juce::var& value,
    const CompositeCorpusBinding& binding,
    CompositeSelectedCorpus& out)
{
    if (! hasExactProperties(value, {
            "truePositive", "falsePositive", "falseNegative", "precision", "recall",
            "f1", "folds", "minimumFoldPrecision", "minimumFoldRecall",
            "minimumFoldF1" })
        || ! readCompositeMetric(value, false, out.full))
        return false;
    auto* folds = value.getDynamicObject()->getProperty("folds").getArray();
    if (folds == nullptr || folds->size() != kCompositeFoldCount)
        return false;

    juce::int64 truePositiveSum = 0;
    juce::int64 falsePositiveSum = 0;
    juce::int64 falseNegativeSum = 0;
    double minimumPrecision = std::numeric_limits<double>::infinity();
    double minimumRecall = std::numeric_limits<double>::infinity();
    double minimumF1 = std::numeric_limits<double>::infinity();
    for (int foldIndex = 0; foldIndex < kCompositeFoldCount; ++foldIndex)
    {
        const auto& fold = folds->getReference(foldIndex);
        auto& parsed = out.folds[static_cast<size_t>(foldIndex)];
        if (! hasExactProperties(fold, {
                "fold", "truePositive", "falsePositive", "falseNegative",
                "precision", "recall", "f1" })
            || ! strictIntegerPropertyEquals(fold, "fold", foldIndex)
            || ! readCompositeMetric(fold, false, parsed)
            || parsed.truePositive + parsed.falseNegative
                != binding.foldReferenceEventCounts[static_cast<size_t>(foldIndex)]
            || parsed.truePositive + parsed.falsePositive
                > binding.foldFeatureFrameCounts[static_cast<size_t>(foldIndex)])
            return false;
        if (parsed.truePositive > std::numeric_limits<juce::int64>::max() - truePositiveSum
            || parsed.falsePositive
                > std::numeric_limits<juce::int64>::max() - falsePositiveSum
            || parsed.falseNegative
                > std::numeric_limits<juce::int64>::max() - falseNegativeSum)
            return false;
        truePositiveSum += parsed.truePositive;
        falsePositiveSum += parsed.falsePositive;
        falseNegativeSum += parsed.falseNegative;
        minimumPrecision = std::min(minimumPrecision, parsed.precision);
        minimumRecall = std::min(minimumRecall, parsed.recall);
        minimumF1 = std::min(minimumF1, parsed.f1);
    }

    return out.full.truePositive == truePositiveSum
        && out.full.falsePositive == falsePositiveSum
        && out.full.falseNegative == falseNegativeSum
        && out.full.truePositive + out.full.falsePositive <= binding.featureFrameCount
        && strictDoubleProperty(value, "minimumFoldPrecision", out.minimumFoldPrecision)
        && strictDoubleProperty(value, "minimumFoldRecall", out.minimumFoldRecall)
        && strictDoubleProperty(value, "minimumFoldF1", out.minimumFoldF1)
        && exactlySameDouble(out.minimumFoldPrecision, minimumPrecision)
        && exactlySameDouble(out.minimumFoldRecall, minimumRecall)
        && exactlySameDouble(out.minimumFoldF1, minimumF1);
}

bool validateCompositeSelectedRow(const juce::var& value,
                                  double threshold,
                                  const CompositeFoldBinding& binding,
                                  CompositeSelectedRow& out)
{
    if (! hasExactProperties(value, {
            "threshold", "corpora", "neighborThresholds", "corpusAggregatePass",
            "everyFoldPass", "neighborPlateauPass", "robustMargin",
            "worstCorpusMinimumFoldF1", "worstCorpusFullF1", "equalCorpusMeanF1",
            "worstCorpusPrecision", "nativeEligibilityPass" })
        || ! strictDoubleProperty(value, "threshold", out.threshold)
        || ! exactlySameDouble(out.threshold, threshold))
        return false;
    const auto corpora = value.getDynamicObject()->getProperty("corpora");
    if (! hasExactProperties(corpora, { "slakh", "star" }))
        return false;
    for (int corpusIndex = 0; corpusIndex < kCompositeCorpusCount; ++corpusIndex)
        if (! validateCompositeSelectedCorpus(
                corpora.getDynamicObject()->getProperty(
                    kCompositeCorpusKeys[static_cast<size_t>(corpusIndex)]),
                binding.corpora[static_cast<size_t>(corpusIndex)],
                out.corpora[static_cast<size_t>(corpusIndex)]))
            return false;
    return true;
}

bool validateCompositeNeighbor(const juce::var& value,
                               double threshold,
                               const CompositeFoldBinding& binding,
                               std::array<CompositeMetric, kCompositeCorpusCount>& out)
{
    if (! hasExactProperties(value, { "threshold", "corpora" })
        || ! strictDoublePropertyEquals(value, "threshold", threshold))
        return false;
    const auto corpora = value.getDynamicObject()->getProperty("corpora");
    if (! hasExactProperties(corpora, { "slakh", "star" }))
        return false;
    for (int corpusIndex = 0; corpusIndex < kCompositeCorpusCount; ++corpusIndex)
    {
        auto& metric = out[static_cast<size_t>(corpusIndex)];
        if (! readCompositeMetric(
                corpora.getDynamicObject()->getProperty(
                    kCompositeCorpusKeys[static_cast<size_t>(corpusIndex)]),
                true, metric))
            return false;
        const auto& capacity = binding.corpora[static_cast<size_t>(corpusIndex)];
        juce::int64 expectedReferences = 0;
        if (! safeCountSum(capacity.foldReferenceEventCounts, expectedReferences)
            || metric.truePositive + metric.falseNegative != expectedReferences
            || metric.truePositive + metric.falsePositive > capacity.featureFrameCount)
            return false;
    }
    return true;
}

double roundCompositeThreshold(double value)
{
    return std::round(value * 100.0) / 100.0;
}

bool validateCompositeHead(const juce::var& value,
                           const CompositeFoldBinding& binding,
                           double& selectedThreshold)
{
    if (! hasExactProperties(value, {
            "activationThreshold", "precisionRecallCurveSha256",
            "selectedOperatingPoint", "neighborOperatingPoints" })
        || ! strictShaProperty(value, "precisionRecallCurveSha256"))
        return false;
    const auto selectedValue = value.getDynamicObject()->getProperty("selectedOperatingPoint");
    if (! strictDoubleProperty(selectedValue, "threshold", selectedThreshold))
        return false;
    if (selectedThreshold <= 0.01 || selectedThreshold >= 1.0)
        return false;
    const auto gridIndex = static_cast<int>(std::llround(selectedThreshold * 100.0));
    if (gridIndex <= 1 || gridIndex >= 100
        || ! exactlySameDouble(
            selectedThreshold, static_cast<double>(gridIndex) / 100.0)
        || ! strictDoublePropertyEquals(value, "activationThreshold", selectedThreshold))
        return false;

    CompositeSelectedRow selected;
    if (! validateCompositeSelectedRow(selectedValue, selectedThreshold, binding, selected))
        return false;
    auto* neighbors = value.getDynamicObject()->getProperty("neighborOperatingPoints").getArray();
    if (neighbors == nullptr || neighbors->size() != 2)
        return false;
    const std::array<double, 2> expectedThresholds {
        roundCompositeThreshold(selectedThreshold - 0.01),
        roundCompositeThreshold(selectedThreshold + 0.01),
    };
    std::array<std::array<CompositeMetric, kCompositeCorpusCount>, 2> neighborMetrics;
    for (int index = 0; index < 2; ++index)
        if (! validateCompositeNeighbor(
                neighbors->getReference(index), expectedThresholds[static_cast<size_t>(index)],
                binding, neighborMetrics[static_cast<size_t>(index)]))
            return false;

    auto* selectedNeighbors = selectedValue.getDynamicObject()
        ->getProperty("neighborThresholds").getArray();
    if (selectedNeighbors == nullptr || selectedNeighbors->size() != 2)
        return false;
    for (int index = 0; index < 2; ++index)
    {
        double observed = 0.0;
        if (! strictDoubleValue(selectedNeighbors->getReference(index), observed)
            || ! exactlySameDouble(
                observed, expectedThresholds[static_cast<size_t>(index)]))
            return false;
    }

    double robustMargin = std::numeric_limits<double>::infinity();
    double worstCorpusMinimumFoldF1 = std::numeric_limits<double>::infinity();
    double worstCorpusFullF1 = std::numeric_limits<double>::infinity();
    double equalCorpusMeanF1 = 0.0;
    double worstCorpusPrecision = std::numeric_limits<double>::infinity();
    bool corpusAggregatePass = true;
    bool everyFoldPass = true;
    bool neighborPlateauPass = true;
    for (int corpusIndex = 0; corpusIndex < kCompositeCorpusCount; ++corpusIndex)
    {
        const auto position = static_cast<size_t>(corpusIndex);
        const auto& corpus = selected.corpora[position];
        juce::int64 expectedReferences = 0;
        if (! safeCountSum(
                binding.corpora[position].foldReferenceEventCounts,
                expectedReferences))
            return false;
        const std::array<const CompositeMetric*, 3> retained {
            &neighborMetrics[0][position], &corpus.full, &neighborMetrics[1][position]
        };
        for (const auto* metric : retained)
            if (metric->truePositive + metric->falseNegative != expectedReferences)
                return false;
        for (int index = 0; index < 2; ++index)
        {
            const auto& left = *retained[static_cast<size_t>(index)];
            const auto& right = *retained[static_cast<size_t>(index + 1)];
            if (right.truePositive > left.truePositive
                || right.falsePositive > left.falsePositive
                || right.falseNegative < left.falseNegative)
                return false;
        }

        const auto corpusPrecisionMargin =
            corpus.full.precision - kCompositeCorpusMinimumPrecision;
        const auto corpusRecallMargin =
            corpus.full.recall - kCompositeCorpusMinimumRecall;
        robustMargin = std::min({
            robustMargin, corpusPrecisionMargin, corpusRecallMargin });
        corpusAggregatePass = corpusAggregatePass
            && corpusPrecisionMargin >= 0.0 && corpusRecallMargin >= 0.0;
        for (const auto& fold : corpus.folds)
        {
            const auto precisionMargin = fold.precision - kCompositeFoldMinimumPrecision;
            const auto recallMargin = fold.recall - kCompositeFoldMinimumRecall;
            robustMargin = std::min({ robustMargin, precisionMargin, recallMargin });
            everyFoldPass = everyFoldPass
                && precisionMargin >= 0.0 && recallMargin >= 0.0;
        }
        for (const auto& neighbor : neighborMetrics)
        {
            const auto precisionMargin =
                neighbor[position].precision - kCompositeNeighborMinimumPrecision;
            const auto recallMargin =
                neighbor[position].recall - kCompositeNeighborMinimumRecall;
            robustMargin = std::min({ robustMargin, precisionMargin, recallMargin });
            neighborPlateauPass = neighborPlateauPass
                && precisionMargin >= 0.0 && recallMargin >= 0.0;
        }
        worstCorpusMinimumFoldF1 =
            std::min(worstCorpusMinimumFoldF1, corpus.minimumFoldF1);
        worstCorpusFullF1 = std::min(worstCorpusFullF1, corpus.full.f1);
        equalCorpusMeanF1 += corpus.full.f1;
        worstCorpusPrecision = std::min(worstCorpusPrecision, corpus.full.precision);
    }
    equalCorpusMeanF1 /= static_cast<double>(kCompositeCorpusCount);
    const auto nativeEligibilityPass =
        corpusAggregatePass && everyFoldPass && neighborPlateauPass;
    if (! nativeEligibilityPass
        || ! booleanProperty(selectedValue, "corpusAggregatePass", corpusAggregatePass)
        || ! booleanProperty(selectedValue, "everyFoldPass", everyFoldPass)
        || ! booleanProperty(selectedValue, "neighborPlateauPass", neighborPlateauPass)
        || ! booleanProperty(selectedValue, "nativeEligibilityPass", nativeEligibilityPass)
        || ! strictDoublePropertyEquals(selectedValue, "robustMargin", robustMargin)
        || ! strictDoublePropertyEquals(
            selectedValue, "worstCorpusMinimumFoldF1", worstCorpusMinimumFoldF1)
        || ! strictDoublePropertyEquals(
            selectedValue, "worstCorpusFullF1", worstCorpusFullF1)
        || ! strictDoublePropertyEquals(
            selectedValue, "equalCorpusMeanF1", equalCorpusMeanF1)
        || ! strictDoublePropertyEquals(
            selectedValue, "worstCorpusPrecision", worstCorpusPrecision))
        return false;
    return true;
}

bool validateCompositeTorchHead(const juce::var& value,
                                double selectedThreshold,
                                juce::int64 nativeFrameCount)
{
    if (! hasExactProperties(value, {
            "performed", "selectedThreshold", "thresholds",
            "requiredAdjacentGridNeighbors", "exactDecisionParity",
            "eligibilityVetoed", "comparedTrackCount", "comparedFrameCount",
            "maximumAbsoluteScoreDelta", "mismatches" })
        || ! booleanProperty(value, "performed", true)
        || ! strictDoublePropertyEquals(value, "selectedThreshold", selectedThreshold)
        || ! strictIntegerPropertyEquals(value, "requiredAdjacentGridNeighbors", 2)
        || ! booleanProperty(value, "exactDecisionParity", true)
        || ! booleanProperty(value, "eligibilityVetoed", false)
        || ! strictIntegerPropertyEquals(
            value, "comparedTrackCount", kCompositeValidationTrackCount)
        || ! strictIntegerPropertyEquals(value, "comparedFrameCount", nativeFrameCount))
        return false;
    auto* thresholds = value.getDynamicObject()->getProperty("thresholds").getArray();
    if (thresholds == nullptr || thresholds->size() != 3)
        return false;
    const std::array<double, 3> expected {
        roundCompositeThreshold(selectedThreshold - 0.01),
        selectedThreshold,
        roundCompositeThreshold(selectedThreshold + 0.01),
    };
    for (int index = 0; index < 3; ++index)
    {
        double observed = 0.0;
        if (! strictDoubleValue(thresholds->getReference(index), observed)
            || ! exactlySameDouble(observed, expected[static_cast<size_t>(index)]))
            return false;
    }
    double delta = 0.0;
    auto* mismatches = value.getDynamicObject()->getProperty("mismatches").getArray();
    return strictDoubleProperty(value, "maximumAbsoluteScoreDelta", delta)
        && delta >= 0.0 && delta <= 1.0
        && mismatches != nullptr && mismatches->isEmpty();
}

bool validateCompositeTorchDiagnostic(
    const juce::var& value,
    const std::array<double, 2>& selectedThresholds,
    juce::int64 nativeFrameCount)
{
    if (! hasExactProperties(value, {
            "torchRole", "torchQualityMetricAuthority",
            "torchThresholdSelectionAuthority", "torchRankingAuthority",
            "torchInputAuthority", "torchInputDtype", "torchDevice",
            "selectedAndTwoAdjacentGridDecisionParityRequired", "exactDecisionParity",
            "onset", "drumsLikelihood" })
        || ! strictStringPropertyEquals(
            value, "torchRole", "same_input_fail_closed_diagnostic_only")
        || ! booleanProperty(value, "torchQualityMetricAuthority", false)
        || ! booleanProperty(value, "torchThresholdSelectionAuthority", false)
        || ! booleanProperty(value, "torchRankingAuthority", false)
        || ! strictStringPropertyEquals(
            value, "torchInputAuthority", "exact_native_jsonl_feature_rows")
        || ! strictStringPropertyEquals(value, "torchInputDtype", "float32")
        || ! strictStringPropertyEquals(value, "torchDevice", "cpu")
        || ! booleanProperty(
            value, "selectedAndTwoAdjacentGridDecisionParityRequired", true)
        || ! booleanProperty(value, "exactDecisionParity", true))
        return false;
    return validateCompositeTorchHead(
               value.getDynamicObject()->getProperty("onset"),
               selectedThresholds[0], nativeFrameCount)
        && validateCompositeTorchHead(
               value.getDynamicObject()->getProperty("drumsLikelihood"),
               selectedThresholds[1], nativeFrameCount);
}

bool readDimension(const juce::var& object, const juce::Identifier& key, int& out)
{
    auto* obj = object.getDynamicObject();
    if (obj == nullptr || ! obj->hasProperty(key))
        return false;
    const auto property = obj->getProperty(key);
    if (! numericVar(property))
        return false;
    const double value = static_cast<double>(property);
    if (! std::isfinite(value) || value < 1.0 || value > static_cast<double>(kMaxDimension)
        || std::floor(value) != value)
        return false;
    out = static_cast<int>(value);
    return true;
}

bool safeProduct(size_t left, size_t right, size_t& out)
{
    if (left == 0 || right == 0 || left > kMaxTensorElements / right)
        return false;
    out = left * right;
    return out <= kMaxTensorElements;
}

bool allSafeCoefficients(const std::vector<float>& values)
{
    return std::all_of(values.begin(), values.end(), [] (float value) {
        return finite(value) && std::abs(value) <= kMaxCoefficientMagnitude;
    });
}

bool sameNames(const std::vector<juce::String>& actual, std::initializer_list<const char*> expected)
{
    if (actual.size() != expected.size())
        return false;
    size_t index = 0;
    for (const auto* name : expected)
        if (actual[index++] != name)
            return false;
    return true;
}
} // namespace

juce::Result PulseNetNativeModel::validateThresholdProfileDocument(
    const juce::var& profile,
    const juce::String& expectedProfileId)
{
    if (! profile.isObject())
        return juce::Result::fail("PulseNet threshold profile document must be an object");

    juce::String schema;
    if (! strictStringProperty(profile, "schema", schema))
        return juce::Result::fail("PulseNet threshold profile document requires a schema");
    if (schema != kCompositeNativeThresholdProfileSchema)
        return juce::Result::fail("PulseNet threshold profile schema is unsupported");
    if (! validLowerSha256(expectedProfileId))
        return juce::Result::fail(
            "PulseNet composite threshold profile requires a trusted lowercase SHA-256 pin");

    if (! hasExactProperties(profile, {
            "schema", "profileRole", "identityAuthority", "modelId", "modelVersion",
            "eventExtraction", "candidateRule", "featureFrameContract",
            "primaryToleranceMs", "fixedThresholdMatchingAlgorithm", "thresholdStep",
            "thresholdGrid", "thresholdScope", "sharedThresholdAcrossCorpora",
            "selectionAlgorithm", "gatePolicy", "validationSummary",
            "foldAssignmentBinding", "sourceEvaluation", "nativeAuthority",
            "authorityBoundary", "torchDiagnostic", "onset", "drumsLikelihood",
            "thresholdProfileId" }))
        return juce::Result::fail(
            "PulseNet composite threshold profile fields are invalid");

    const auto identity = profile.getDynamicObject()->getProperty("identityAuthority");
    if (! strictStringPropertyEquals(
            profile, "profileRole",
            "composite_development_engineering_selection_only")
        || ! hasExactProperties(identity, {
            "selfIdentityAlgorithm", "profileAloneAuthority",
            "externalIdentityPinRequiredForTrust" })
        || ! strictStringPropertyEquals(
            identity, "selfIdentityAlgorithm", "sha256-canonical-json-v1")
        || ! strictStringPropertyEquals(
            identity, "profileAloneAuthority", "structural_validation_only")
        || ! booleanProperty(
            identity, "externalIdentityPinRequiredForTrust", true))
        return juce::Result::fail(
            "PulseNet composite threshold profile identity authority is invalid");

    juce::String modelId;
    juce::String modelVersion;
    if (! strictStringProperty(profile, "modelId", modelId)
        || modelId != "strukture.pulsenet.realtime.v2"
        || ! strictStringProperty(profile, "modelVersion", modelVersion)
        || ! strictStringPropertyEquals(
            profile, "eventExtraction", kCausalFrameEventExtractionV3)
        || ! strictStringPropertyEquals(
            profile, "candidateRule", kCausalFrameCandidateRuleV3)
        || ! validateCompositeFeatureFrameContract(
            profile.getDynamicObject()->getProperty("featureFrameContract"))
        || ! strictDoublePropertyEquals(profile, "primaryToleranceMs", 100.0)
        || ! strictStringPropertyEquals(
            profile, "fixedThresholdMatchingAlgorithm",
            "render_local_maximum_cardinality_v1")
        || ! strictDoublePropertyEquals(profile, "thresholdStep", 0.01)
        || ! strictStringPropertyEquals(
            profile, "thresholdScope", "per_head_shared_across_slakh_and_star")
        || ! booleanProperty(profile, "sharedThresholdAcrossCorpora", true)
        || ! strictStringPropertyEquals(
            profile, "selectionAlgorithm",
            "shared_threshold_maximin_margin_then_worst_corpus_min_fold_f1_then_"
            "worst_corpus_full_f1_then_equal_corpus_mean_f1_then_worst_corpus_"
            "precision_then_threshold_v1"))
        return juce::Result::fail(
            "PulseNet composite threshold profile fixed contract is invalid");

    auto* thresholdGrid = profile.getDynamicObject()->getProperty("thresholdGrid").getArray();
    if (thresholdGrid == nullptr || thresholdGrid->size() != 100)
        return juce::Result::fail(
            "PulseNet composite threshold profile threshold grid is invalid");
    for (int index = 0; index < thresholdGrid->size(); ++index)
    {
        double observed = 0.0;
        const auto expected = static_cast<double>(index + 1) / 100.0;
        if (! strictDoubleValue(thresholdGrid->getReference(index), observed)
            || ! exactlySameDouble(observed, expected))
            return juce::Result::fail(
                "PulseNet composite threshold profile threshold grid is invalid");
    }

    if (! validateCompositeGatePolicy(
            profile.getDynamicObject()->getProperty("gatePolicy")))
        return juce::Result::fail(
            "PulseNet composite threshold profile gate policy is invalid");
    CompositeValidationSummary summary;
    if (! validateCompositeSummary(
            profile.getDynamicObject()->getProperty("validationSummary"), summary))
        return juce::Result::fail(
            "PulseNet composite threshold profile validation summary is invalid");
    CompositeFoldBinding foldBinding;
    if (! validateCompositeFoldBinding(
            profile.getDynamicObject()->getProperty("foldAssignmentBinding"),
            summary,
            foldBinding))
        return juce::Result::fail(
            "PulseNet composite threshold profile fold binding is invalid");
    if (! validateCompositeSource(
            profile.getDynamicObject()->getProperty("sourceEvaluation"),
            modelId,
            modelVersion))
        return juce::Result::fail(
            "PulseNet composite threshold profile source bindings are invalid");
    if (! validateCompositeNativeAuthority(
            profile.getDynamicObject()->getProperty("nativeAuthority"), summary))
        return juce::Result::fail(
            "PulseNet composite threshold profile native authority is invalid");
    if (! validateCompositeAuthorityBoundary(
            profile.getDynamicObject()->getProperty("authorityBoundary")))
        return juce::Result::fail(
            "PulseNet composite threshold profile authority denials are invalid");

    std::array<double, 2> selectedThresholds {};
    if (! validateCompositeHead(
            profile.getDynamicObject()->getProperty("onset"),
            foldBinding,
            selectedThresholds[0])
        || ! validateCompositeHead(
            profile.getDynamicObject()->getProperty("drumsLikelihood"),
            foldBinding,
            selectedThresholds[1]))
        return juce::Result::fail(
            "PulseNet composite threshold profile operating points are invalid");
    if (! validateCompositeTorchDiagnostic(
            profile.getDynamicObject()->getProperty("torchDiagnostic"),
            selectedThresholds,
            summary.nativeFeatureFrameCount))
        return juce::Result::fail(
            "PulseNet composite threshold profile Torch diagnostic is invalid");
    if (containsAbsolutePath(profile))
        return juce::Result::fail(
            "PulseNet composite threshold profile must not contain absolute paths");

    juce::String profileId;
    if (! strictShaProperty(profile, "thresholdProfileId", &profileId))
        return juce::Result::fail(
            "PulseNet composite threshold profile ID is invalid");
    const auto canonicalId = canonicalDigestWithoutProperty(
        profile, juce::Identifier("thresholdProfileId"));
    if (canonicalId.isEmpty() || profileId != canonicalId)
        return juce::Result::fail(
            "PulseNet composite threshold profile ID is not its canonical digest");
    if (profileId != expectedProfileId)
        return juce::Result::fail(
            "PulseNet composite threshold profile does not match the trusted pin");
    return juce::Result::ok();
}

juce::var PulseNetEventContract::thresholdsToVar()
{
    return juce::var(makeObj({
        { "onset", onsetThreshold },
        { "drumsLikelihood", drumsLikelihoodThreshold },
    }).get());
}

juce::var PulseNetNativeModel::eventThresholdsToVar() const
{
    if (! causalEventThresholdProfile.enabled)
        return PulseNetEventContract::thresholdsToVar();
    return juce::var(makeObj({
        { "onset", causalEventThresholdProfile.onsetActivationThreshold },
        { "drumsLikelihood", causalEventThresholdProfile.drumsActivationThreshold },
    }).get());
}

juce::var PulseNetNativeModel::eventThresholdProfileToVar() const
{
    if (! causalEventThresholdProfile.enabled)
    {
        return juce::var(makeObj({
            { "mode", "legacy_per_frame_threshold_v1" },
            { "stateful", false },
            { "futureFrameLookahead", false },
            { "onset", juce::var(makeObj({
                { "activationThreshold", PulseNetEventContract::onsetThreshold },
            }).get()) },
            { "drumsLikelihood", juce::var(makeObj({
                { "activationThreshold", PulseNetEventContract::drumsLikelihoodThreshold },
            }).get()) },
        }).get());
    }

    if (causalEventThresholdProfile.eventMode
        == CausalEventThresholdProfile::EventMode::statelessFrameV3)
    {
        return juce::var(makeObj({
            { "mode", kCausalFrameEventExtractionV3 },
            { "eventExtraction", kCausalFrameEventExtractionV3 },
            { "extractor", kCausalFrameEventExtractorV3 },
            { "candidateRule", kCausalFrameCandidateRuleV3 },
            { "thresholdProfileId", causalEventThresholdProfile.profileId },
            { "scoreAvailability", "feature_frame_end" },
            { "maximumEventsPerFramePerHead", 1 },
            { "futureLookaheadFrames", 0 },
            { "refractoryFrames", 0 },
            { "releaseRatio", causalEventThresholdProfile.releaseRatio },
            { "releaseThresholdUsed", false },
            { "rearmPolicy", "stateless_each_frame" },
            { "stateful", false },
            { "onset", juce::var(makeObj({
                { "activationThreshold", causalEventThresholdProfile.onsetActivationThreshold },
            }).get()) },
            { "drumsLikelihood", juce::var(makeObj({
                { "activationThreshold", causalEventThresholdProfile.drumsActivationThreshold },
            }).get()) },
        }).get());
    }

    const auto onsetRelease = causalEventThresholdProfile.onsetActivationThreshold
        * causalEventThresholdProfile.releaseRatio;
    const auto drumsRelease = causalEventThresholdProfile.drumsActivationThreshold
        * causalEventThresholdProfile.releaseRatio;
    return juce::var(makeObj({
        { "mode", kCausalEventExtractorV2 },
        { "thresholdProfileId", causalEventThresholdProfile.profileId },
        { "scoreAvailability", "feature_frame_end" },
        { "stateful", true },
        { "futureFrameLookahead", false },
        { "releaseRatio", causalEventThresholdProfile.releaseRatio },
        { "onset", juce::var(makeObj({
            { "activationThreshold", causalEventThresholdProfile.onsetActivationThreshold },
            { "releaseThreshold", onsetRelease },
        }).get()) },
        { "drumsLikelihood", juce::var(makeObj({
            { "activationThreshold", causalEventThresholdProfile.drumsActivationThreshold },
            { "releaseThreshold", drumsRelease },
        }).get()) },
    }).get());
}

juce::var PulseNetValues::toVar() const
{
    return juce::var(makeObj({
        { "low", low },
        { "mid", mid },
        { "high", high },
        { "energy", energy },
        { "onset", onset },
        { "onsetEvent", onsetEvent },
        { "onsetEnvelope", onsetEnvelope },
        { "bassLikelihood", bassLikelihood },
        { "drumsLikelihood", drumsLikelihood },
        { "drumsEvent", drumsEvent },
        { "drumsEnvelope", drumsEnvelope },
        { "vocalLikelihood", vocalLikelihood },
        { "otherLikelihood", otherLikelihood },
        { "tempoConfidence", tempoConfidence },
    }).get());
}

juce::Result PulseNetNativeModel::loadFromFile(const juce::File& artifactFile)
{
    const auto failClosed = [this] (const juce::Result& failure)
    {
        *this = PulseNetNativeModel {};
        return failure;
    };

    if (! artifactFile.existsAsFile())
        return failClosed(juce::Result::fail("PulseNet native GRU artifact is missing: " + artifactFile.getFullPathName()));

    auto input = artifactFile.createInputStream();
    if (input == nullptr || input->failedToOpen())
        return failClosed(juce::Result::fail("PulseNet native GRU artifact could not be opened"));
    const auto length = input->getTotalLength();
    if (length <= 0 || length > kMaxArtifactBytes)
        return failClosed(juce::Result::fail("PulseNet native GRU artifact exceeds the 16 MiB size limit"));

    juce::MemoryBlock snapshot;
    snapshot.setSize(static_cast<size_t>(length), false);
    juce::int64 offset = 0;
    while (offset < length)
    {
        const auto remaining = static_cast<int>(std::min<juce::int64>(length - offset, 1024ll * 1024ll));
        const auto count = input->read(static_cast<char*>(snapshot.getData()) + offset, remaining);
        if (count <= 0)
            return failClosed(juce::Result::fail("PulseNet native GRU artifact changed or truncated while reading"));
        offset += count;
    }
    char extra = 0;
    if (input->read(&extra, 1) != 0)
        return failClosed(juce::Result::fail("PulseNet native GRU artifact changed or grew while reading"));

    juce::MemoryInputStream jsonInput(snapshot, false);
    const auto parsed = juce::JSON::parse(jsonInput);
    if (! parsed.isObject())
        return failClosed(juce::Result::fail("PulseNet native GRU artifact could not be parsed"));

    return loadFromJson(parsed);
}

juce::Result PulseNetNativeModel::loadFromJson(const juce::var& artifact)
{
    PulseNetNativeModel candidate;
    const auto result = candidate.loadCandidateFromJson(artifact);
    if (result.failed())
    {
        *this = PulseNetNativeModel {};
        return result;
    }

    *this = std::move(candidate);
    return juce::Result::ok();
}

juce::Result PulseNetNativeModel::loadCandidateFromJson(const juce::var& artifact)
{
    if (! artifact.isObject())
        return juce::Result::fail("PulseNet artifact must be a JSON object");

    const auto schema = stringProperty(artifact, "schema");
    if (schema != kSchema && schema != kSchemaV2)
        return juce::Result::fail("PulseNet artifact schema mismatch: " + schema);

    const auto featureSchema = stringProperty(artifact, "featureSchemaVersion");
    if (featureSchema != kFeatureSchemaVersion
        && featureSchema != kFeatureSchemaVersionV2
        && featureSchema != kFeatureValuesSchemaVersionV2)
        return juce::Result::fail("PulseNet feature schema mismatch: " + featureSchema);

    if (! readDimension(artifact, "inputDim", inputDim)
        || ! readDimension(artifact, "hiddenDim", hiddenDim)
        || ! readDimension(artifact, "outputDim", outputDim))
        return juce::Result::fail("PulseNet artifact dimensions must be positive, integral, and bounded");

    const auto modelIdValue = objectProperty(artifact, "modelId");
    const auto modelVersionValue = objectProperty(artifact, "modelVersion");
    if (! modelIdValue.isString() || ! modelVersionValue.isString())
        return juce::Result::fail("PulseNet modelId/modelVersion must be strings");
    modelId = modelIdValue.toString().trim();
    modelVersion = modelVersionValue.toString().trim();
    if (modelId.isEmpty() || modelVersion.isEmpty())
        return juce::Result::fail("PulseNet modelId/modelVersion must be non-empty");
    featureNames = readStringArray(objectProperty(artifact, "featureNames"));
    valueNames = readStringArray(objectProperty(artifact, "valueNames"));
    if (static_cast<int>(featureNames.size()) != inputDim)
        return juce::Result::fail("PulseNet featureNames length does not match inputDim");
    if (static_cast<int>(valueNames.size()) != outputDim)
        return juce::Result::fail("PulseNet valueNames length does not match outputDim");
    if (! sameNames(valueNames, {
            "low", "mid", "high", "energy", "onset", "bassLikelihood",
            "drumsLikelihood", "vocalLikelihood", "otherLikelihood", "tempoConfidence" }))
        return juce::Result::fail("PulseNet valueNames must use the canonical output order");
    const bool expectsV2Features = schema == kSchemaV2
        || featureSchema == kFeatureSchemaVersionV2
        || featureSchema == kFeatureValuesSchemaVersionV2;
    if (expectsV2Features)
    {
        if (! sameNames(featureNames, {
                "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing", "spectralFlux" }))
            return juce::Result::fail("PulseNet v2 featureNames must use the canonical feature order");
    }
    else if (! sameNames(featureNames, {
                 "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing" }))
    {
        return juce::Result::fail("PulseNet v1 featureNames must use the canonical feature order");
    }

    frontEnd = {};
    if (auto* artifactObject = artifact.getDynamicObject();
        artifactObject != nullptr && artifactObject->hasProperty("causalTemporalFrontEnd"))
    {
        if (auto result = readCausalFrontEnd(artifactObject->getProperty("causalTemporalFrontEnd")); result.failed())
            return result;
    }
    const int linearInputDim = frontEnd.enabled ? frontEnd.outputDim : inputDim;

    if (auto result = readDenseLayer(objectProperty(artifact, "inputLinear"), "inputLinear", inputLinear); result.failed())
        return result;
    if (inputLinear.rows != hiddenDim || inputLinear.cols != linearInputDim)
        return juce::Result::fail(frontEnd.enabled
            ? "PulseNet inputLinear dimensions do not match the causal front end's outputDim/hiddenDim"
            : "PulseNet inputLinear dimensions do not match inputDim/hiddenDim");

    if (auto result = readLayerNorm(objectProperty(artifact, "layerNorm"), hiddenDim, norm); result.failed())
        return result;
    if (auto result = readGruLayer(objectProperty(artifact, "gru"), hiddenDim, gru); result.failed())
        return result;
    if (auto result = readDenseLayer(objectProperty(artifact, "head0"), "head0", head0); result.failed())
        return result;
    if (head0.rows != hiddenDim || head0.cols != hiddenDim)
        return juce::Result::fail("PulseNet head0 dimensions do not match hiddenDim");
    if (auto result = readDenseLayer(objectProperty(artifact, "head2"), "head2", head2); result.failed())
        return result;
    if (head2.rows != outputDim || head2.cols != hiddenDim)
        return juce::Result::fail("PulseNet head2 dimensions do not match hiddenDim/outputDim");

    size_t totalParameters = 0;
    for (const auto count : {
             inputLinear.weight.size(), inputLinear.bias.size(), norm.weight.size(), norm.bias.size(),
             gru.inputWeight.size(), gru.inputBias.size(), gru.hiddenWeight.size(), gru.hiddenBias.size(),
             head0.weight.size(), head0.bias.size(), head2.weight.size(), head2.bias.size() })
    {
        if (count > kMaxTotalParameters - totalParameters)
            return juce::Result::fail("PulseNet total parameter count exceeds the runtime budget");
        totalParameters += count;
    }
    for (const auto& branch : frontEnd.branches)
        for (const auto count : { branch.weight.size(), branch.bias.size() })
        {
            if (count > kMaxTotalParameters - totalParameters)
                return juce::Result::fail("PulseNet total parameter count exceeds the runtime budget");
            totalParameters += count;
        }

    const auto calibration = objectProperty(artifact, "outputCalibration");
    if (! calibration.isVoid())
        if (auto result = readOutputCalibration(calibration); result.failed())
            return result;

    if (auto* artifactObject = artifact.getDynamicObject();
        artifactObject != nullptr && artifactObject->hasProperty("eventThresholdProfile"))
    {
        if (auto result = readCausalEventThresholdProfile(
                artifact, artifactObject->getProperty("eventThresholdProfile"));
            result.failed())
            return result;
    }

    loaded = true;
    reset();
    return juce::Result::ok();
}

juce::Result PulseNetNativeModel::readCausalFrontEnd(const juce::var& value)
{
    const auto fail = [] (const juce::String& why) { return juce::Result::fail("PulseNet causalTemporalFrontEnd " + why); };
    if (! value.isObject())
        return fail("must be an object");
    const auto schema = stringProperty(value, "schema");
    if (schema != kCausalFrontEndSchema)
        return fail("schema mismatch: " + schema);

    int feInput = 0, feOutput = 0, groups = 0, kernel = 0, stride = 0;
    if (! readDimension(value, "inputDim", feInput) || ! readDimension(value, "outputDim", feOutput)
        || ! readDimension(value, "groups", groups) || ! readDimension(value, "kernelSize", kernel)
        || ! readDimension(value, "stride", stride))
        return fail("dimensions must be positive integers");
    if (feInput != inputDim || groups != inputDim)
        return fail("must be depthwise over the model's input features (inputDim == groups)");
    if (stride != 1)
        return fail("stride must be 1 (one output per feature frame)");
    if (stringProperty(value, "padding") != "left_zero_only")
        return fail("padding must be left_zero_only (causal)");
    const auto lookahead = objectProperty(value, "futureFrameLookahead");
    if (! lookahead.isBool() || static_cast<bool>(lookahead))
        return fail("must declare futureFrameLookahead false");
    const auto zeroHistory = objectProperty(value, "zeroHistoryInitialization");
    if (! zeroHistory.isBool() || ! static_cast<bool>(zeroHistory))
        return fail("must declare zeroHistoryInitialization true (the runtime starts every stream from zero history)");
    if (stringProperty(value, "activation") != "silu")
        return fail("activation must be silu");

    const auto order = readStringArray(objectProperty(value, "concatenationOrder"));
    if (order.size() < 2 || order.front() != "raw")
        return fail("concatenationOrder must start with raw and name every branch");
    const auto branchesValue = objectProperty(value, "branches");
    auto* branches = branchesValue.getArray();
    if (branches == nullptr || branches->size() != static_cast<int>(order.size()) - 1)
        return fail("branches must match concatenationOrder");
    const auto dilations = readFloatArray(objectProperty(value, "dilations"));
    const auto leftPads = readFloatArray(objectProperty(value, "leftPaddingFrames"));
    if (static_cast<int>(dilations.size()) != branches->size() || static_cast<int>(leftPads.size()) != branches->size())
        return fail("dilations and leftPaddingFrames must list every branch");

    CausalFrontEnd parsed;
    int maxPadding = 0;
    for (int index = 0; index < branches->size(); ++index)
    {
        const auto& branchValue = branches->getReference(index);
        if (! branchValue.isObject())
            return fail("branch must be an object");
        CausalFrontEndBranch branch;
        branch.name = stringProperty(branchValue, "name");
        if (branch.name != order[static_cast<size_t>(index) + 1])
            return fail("branch order does not follow concatenationOrder");
        const auto dilation = floatProperty(branchValue, "dilation", 0.0f);
        const auto padding = floatProperty(branchValue, "leftPaddingFrames", -1.0f);
        if (dilation < 1.0f || dilation != std::floor(dilation) || dilation > 1024.0f)
            return fail("branch dilation must be a positive integer");
        branch.dilation = static_cast<int>(dilation);
        branch.leftPaddingFrames = static_cast<int>(padding);
        if (branch.leftPaddingFrames != (kernel - 1) * branch.dilation)
            return fail("branch leftPaddingFrames must be (kernelSize - 1) * dilation");
        if (static_cast<int>(dilations[static_cast<size_t>(index)]) != branch.dilation
            || static_cast<int>(leftPads[static_cast<size_t>(index)]) != branch.leftPaddingFrames)
            return fail("branch dilation / padding disagree with the front-end lists");
        const auto offsets = readFloatArray(objectProperty(branchValue, "offsets"));
        if (static_cast<int>(offsets.size()) != kernel)
            return fail("branch offsets must list one frame offset per tap");
        for (int tap = 0; tap < kernel; ++tap)
        {
            const int expected = -(kernel - 1 - tap) * branch.dilation;
            if (static_cast<int>(offsets[static_cast<size_t>(tap)]) != expected)
                return fail("branch offsets must be -(kernelSize - 1 - tap) * dilation, the current frame last");
            branch.offsets.push_back(expected);
        }
        const auto weightShape = readFloatArray(objectProperty(branchValue, "weightShape"));
        const auto biasShape = readFloatArray(objectProperty(branchValue, "biasShape"));
        if (weightShape.size() != 3 || static_cast<int>(weightShape[0]) != inputDim || static_cast<int>(weightShape[1]) != 1
            || static_cast<int>(weightShape[2]) != kernel || biasShape.size() != 1 || static_cast<int>(biasShape[0]) != inputDim)
            return fail("branch weightShape must be [inputDim, 1, kernelSize] and biasShape [inputDim]");
        branch.weight = readFloatArray(objectProperty(branchValue, "weight"));
        branch.bias = readFloatArray(objectProperty(branchValue, "bias"));
        if (static_cast<int>(branch.weight.size()) != inputDim * kernel || static_cast<int>(branch.bias.size()) != inputDim)
            return fail("branch weight / bias length does not match its shape");
        for (const auto w : branch.weight) if (! finite(w)) return fail("branch weight is not finite");
        for (const auto b : branch.bias) if (! finite(b)) return fail("branch bias is not finite");
        maxPadding = std::max(maxPadding, branch.leftPaddingFrames);
        parsed.branches.push_back(std::move(branch));
    }
    if (feOutput != inputDim * (1 + static_cast<int>(parsed.branches.size())))
        return fail("outputDim must be inputDim × (1 + branches)");

    parsed.enabled = true;
    parsed.inputDim = inputDim;
    parsed.outputDim = feOutput;
    parsed.kernelSize = kernel;
    parsed.historyFrames = maxPadding + 1;
    frontEnd = std::move(parsed);
    return juce::Result::ok();
}

void PulseNetNativeModel::pushFrontEndHistory(const std::vector<float>& frame)
{
    const auto frames = static_cast<size_t>(std::max(1, frontEnd.historyFrames));
    const auto width = static_cast<size_t>(std::max(0, inputDim));
    if (frontHistory.size() != frames * width)
    {
        frontHistory.assign(frames * width, 0.0f);
        frontHistoryHead = 0;
    }
    frontHistoryHead = static_cast<int>((static_cast<size_t>(frontHistoryHead) + 1) % frames);
    std::copy_n(frame.begin(), static_cast<std::ptrdiff_t>(std::min(width, frame.size())),
                frontHistory.begin() + static_cast<std::ptrdiff_t>(static_cast<size_t>(frontHistoryHead) * width));
}

void PulseNetNativeModel::applyCausalFrontEnd(std::vector<float>& out) const
{
    const auto frames = static_cast<size_t>(std::max(1, frontEnd.historyFrames));
    const auto width = static_cast<size_t>(std::max(0, inputDim));
    out.assign(static_cast<size_t>(frontEnd.outputDim), 0.0f);
    if (frontHistory.size() != frames * width)
        return;
    const auto at = [&] (int offset, size_t channel) -> float
    {
        // offset ≤ 0 frames back from the newest; the ring holds exactly the deepest padding + 1
        // frames, and slots not written since reset() are zeros (left zero padding)
        const auto slot = (static_cast<size_t>(frontHistoryHead) + frames + static_cast<size_t>(static_cast<int>(frames) + offset)) % frames;
        return frontHistory[slot * width + channel];
    };
    size_t cursor = 0;
    for (size_t channel = 0; channel < width; ++channel)
        out[cursor++] = at(0, channel);                              // raw
    for (const auto& branch : frontEnd.branches)
    {
        const auto taps = branch.offsets.size();
        for (size_t channel = 0; channel < width; ++channel)
        {
            float sum = branch.bias[channel];
            for (size_t tap = 0; tap < taps; ++tap)
                sum += branch.weight[channel * taps + tap] * at(branch.offsets[tap], channel);
            out[cursor++] = silu(sum);
        }
    }
}

void PulseNetNativeModel::reset()
{
    hidden.assign(static_cast<size_t>(std::max(0, hiddenDim)), 0.0f);
    frontHistory.assign(static_cast<size_t>(std::max(1, frontEnd.historyFrames)) * static_cast<size_t>(std::max(0, inputDim)), 0.0f);
    frontHistoryHead = 0;
    values = {};
    previousCalibrationFeatures.assign(static_cast<size_t>(std::max(0, inputDim)), 0.0f);
    hasPreviousCalibrationFeatures = false;
    onsetEventActive = false;
    drumsEventActive = false;
}

PulseNetValues PulseNetNativeModel::processFrame(const std::vector<float>& features)
{
    return processFrame(features.data(), static_cast<int>(features.size()));
}

PulseNetValues PulseNetNativeModel::processFrame(const float* features, int featureCount)
{
    if (! loaded)
        return {};

    scratchInput.assign(static_cast<size_t>(inputDim), 0.0f);
    if (features != nullptr)
    {
        const int count = std::min(inputDim, std::max(0, featureCount));
        for (int index = 0; index < count; ++index)
            scratchInput[static_cast<size_t>(index)] = finite(features[index]) ? features[index] : 0.0f;
    }

    if (frontEnd.enabled)
    {
        pushFrontEndHistory(scratchInput);
        applyCausalFrontEnd(scratchFront);
        dense(inputLinear, scratchFront, scratchA);
    }
    else
    {
        dense(inputLinear, scratchInput, scratchA);
    }
    for (auto& value : scratchA)
        value = silu(value);
    layerNormInPlace(scratchA);
    gruStep(scratchA);
    dense(head0, hidden, scratchB);
    for (auto& value : scratchB)
        value = silu(value);
    dense(head2, scratchB, scratchA);
    for (int index = 0; index < static_cast<int>(scratchA.size()); ++index)
        setOutput(index, sigmoid(scratchA[static_cast<size_t>(index)]));

    if (causalEventThresholdProfile.enabled
        && causalEventThresholdProfile.eventMode
            == CausalEventThresholdProfile::EventMode::statelessFrameV3)
    {
        values.onsetEvent = causalFrameEvent(
            values.onset,
            causalEventThresholdProfile.onsetActivationThreshold);
        values.drumsEvent = causalFrameEvent(
            values.drumsLikelihood,
            causalEventThresholdProfile.drumsActivationThreshold);
    }
    else if (causalEventThresholdProfile.enabled)
    {
        values.onsetEvent = causalEventCrossing(
            values.onset,
            causalEventThresholdProfile.onsetActivationThreshold,
            causalEventThresholdProfile.onsetActivationThreshold
                * causalEventThresholdProfile.releaseRatio,
            onsetEventActive);
        values.drumsEvent = causalEventCrossing(
            values.drumsLikelihood,
            causalEventThresholdProfile.drumsActivationThreshold,
            causalEventThresholdProfile.drumsActivationThreshold
                * causalEventThresholdProfile.releaseRatio,
            drumsEventActive);
    }
    else
    {
        values.onsetEvent = PulseNetEventContract::onsetActive(values.onset);
        values.drumsEvent = PulseNetEventContract::drumsActive(values.drumsLikelihood);
    }
    values.onsetEnvelope = values.onset;
    values.drumsEnvelope = values.drumsLikelihood;
    if (midCalibration.enabled)
        values.mid = clamp01(values.mid * midCalibration.scale + midCalibration.bias);
    if (onsetCalibration.enabled)
        values.onsetEnvelope = calibratedEnvelope(scratchInput, onsetCalibration);
    if (drumsCalibration.enabled)
        values.drumsEnvelope = calibratedEnvelope(scratchInput, drumsCalibration);
    previousCalibrationFeatures = scratchInput;
    hasPreviousCalibrationFeatures = true;
    return values;
}

float PulseNetNativeModel::clamp01(float value)
{
    if (! finite(value))
        return 0.0f;
    return juce::jlimit(0.0f, 1.0f, value);
}

float PulseNetNativeModel::sigmoid(float value)
{
    if (! finite(value))
        return 0.0f;
    if (value >= 40.0f)
        return 1.0f;
    if (value <= -40.0f)
        return 0.0f;
    return 1.0f / (1.0f + std::exp(-value));
}

float PulseNetNativeModel::silu(float value)
{
    return value * sigmoid(value);
}

void PulseNetNativeModel::dense(const DenseLayer& layer, const std::vector<float>& input, std::vector<float>& out)
{
    out.assign(static_cast<size_t>(layer.rows), 0.0f);
    for (int row = 0; row < layer.rows; ++row)
    {
        float sum = layer.bias[static_cast<size_t>(row)];
        for (int col = 0; col < layer.cols && col < static_cast<int>(input.size()); ++col)
            sum += layer.weight[static_cast<size_t>(row * layer.cols + col)] * input[static_cast<size_t>(col)];
        out[static_cast<size_t>(row)] = sum;
    }
}

void PulseNetNativeModel::layerNormInPlace(std::vector<float>& state) const
{
    if (state.empty())
        return;

    double mean = 0.0;
    for (const auto value : state)
        mean += value;
    mean /= static_cast<double>(state.size());

    double variance = 0.0;
    for (const auto value : state)
    {
        const double diff = value - mean;
        variance += diff * diff;
    }
    variance /= static_cast<double>(state.size());
    const double scale = 1.0 / std::sqrt(variance + static_cast<double>(norm.eps));

    for (size_t index = 0; index < state.size(); ++index)
        state[index] = static_cast<float>((state[index] - mean) * scale) * norm.weight[index] + norm.bias[index];
}

void PulseNetNativeModel::gruStep(const std::vector<float>& input)
{
    if (hidden.size() != static_cast<size_t>(hiddenDim))
        hidden.assign(static_cast<size_t>(hiddenDim), 0.0f);

    auto& next = hiddenNext;
    next.assign(static_cast<size_t>(hiddenDim), 0.0f);
    auto gateInput = [&] (int gate, int row)
    {
        const int base = gate * hiddenDim + row;
        float sum = gru.inputBias[static_cast<size_t>(base)];
        for (int col = 0; col < hiddenDim; ++col)
            sum += gru.inputWeight[static_cast<size_t>(base * hiddenDim + col)] * input[static_cast<size_t>(col)];
        return sum;
    };
    auto gateHidden = [&] (int gate, int row)
    {
        const int base = gate * hiddenDim + row;
        float sum = gru.hiddenBias[static_cast<size_t>(base)];
        for (int col = 0; col < hiddenDim; ++col)
            sum += gru.hiddenWeight[static_cast<size_t>(base * hiddenDim + col)] * hidden[static_cast<size_t>(col)];
        return sum;
    };

    for (int row = 0; row < hiddenDim; ++row)
    {
        const float resetGate = sigmoid(gateInput(0, row) + gateHidden(0, row));
        const float updateGate = sigmoid(gateInput(1, row) + gateHidden(1, row));
        const float newGate = std::tanh(gateInput(2, row) + resetGate * gateHidden(2, row));
        next[static_cast<size_t>(row)] =
            (1.0f - updateGate) * newGate + updateGate * hidden[static_cast<size_t>(row)];
    }

    hidden.swap(next);
}

void PulseNetNativeModel::setOutput(int index, float value)
{
    value = clamp01(value);
    if (index == 0) values.low = value;
    else if (index == 1) values.mid = value;
    else if (index == 2) values.high = value;
    else if (index == 3) values.energy = value;
    else if (index == 4) values.onset = value;
    else if (index == 5) values.bassLikelihood = value;
    else if (index == 6) values.drumsLikelihood = value;
    else if (index == 7) values.vocalLikelihood = value;
    else if (index == 8) values.otherLikelihood = value;
    else if (index == 9) values.tempoConfidence = value;
}

bool PulseNetNativeModel::causalEventCrossing(float score,
                                              double activationThreshold,
                                              double releaseThreshold,
                                              bool& active) noexcept
{
    const auto exactScore = static_cast<double>(score);
    if (! active && exactScore >= activationThreshold)
    {
        active = true;
        return true;
    }
    if (active && exactScore < releaseThreshold)
        active = false;
    return false;
}

bool PulseNetNativeModel::causalFrameEvent(float score, double activationThreshold) noexcept
{
    return static_cast<double>(score) >= activationThreshold;
}

float PulseNetNativeModel::calibratedEnvelope(
    const std::vector<float>& features,
    const ContinuousEnvelopeCalibration& calibration) const
{
    double regression = calibration.regressionBias;
    for (int index = 0; index < inputDim; ++index)
    {
        const auto offset = static_cast<size_t>(index);
        const float current = offset < features.size() ? features[offset] : 0.0f;
        const float previous = hasPreviousCalibrationFeatures && offset < previousCalibrationFeatures.size()
            ? previousCalibrationFeatures[offset]
            : current;
        regression += static_cast<double>(calibration.current[offset]) * current;
        regression += static_cast<double>(calibration.previous[offset]) * previous;
        regression += static_cast<double>(calibration.positiveDelta[offset]) * std::max(0.0f, current - previous);
        regression += static_cast<double>(calibration.squared[offset]) * current * current;
        regression += static_cast<double>(calibration.squareRoot[offset]) * std::sqrt(std::max(0.0f, current));
    }

    return clamp01(static_cast<float>(regression) * calibration.scale + calibration.bias);
}

juce::Result PulseNetNativeModel::readOutputCalibration(const juce::var& value)
{
    if (! value.isObject())
        return juce::Result::fail("PulseNet outputCalibration must be an object");
    if (stringProperty(value, "schema") != "strukture.pulsenet.output_calibration.v2")
        return juce::Result::fail("PulseNet outputCalibration schema mismatch");

    const auto calibrationFeatures = readStringArray(objectProperty(value, "featureNames"));
    if (calibrationFeatures != featureNames)
        return juce::Result::fail("PulseNet outputCalibration featureNames must match the artifact feature order");

    const auto mid = objectProperty(value, "mid");
    if (! mid.isObject() || stringProperty(mid, "type") != "affine")
        return juce::Result::fail("PulseNet outputCalibration mid affine adapter is missing");
    if (! numericProperty(mid, "scale") || ! numericProperty(mid, "bias"))
        return juce::Result::fail("PulseNet outputCalibration mid values must be numeric");
    midCalibration.enabled = true;
    midCalibration.scale = floatProperty(mid, "scale", 1.0f);
    midCalibration.bias = floatProperty(mid, "bias", 0.0f);
    if (! finite(midCalibration.scale) || ! finite(midCalibration.bias) || midCalibration.scale <= 0.0f
        || std::abs(midCalibration.scale) > kMaxCoefficientMagnitude
        || std::abs(midCalibration.bias) > kMaxCoefficientMagnitude)
        return juce::Result::fail("PulseNet outputCalibration mid values are invalid");

    if (auto result = readEventCalibration(objectProperty(value, "onset"), "onset", onsetCalibration); result.failed())
        return result;
    if (auto result = readEventCalibration(objectProperty(value, "drumsLikelihood"), "drumsLikelihood", drumsCalibration); result.failed())
        return result;
    return juce::Result::ok();
}

juce::Result PulseNetNativeModel::readEventCalibration(
    const juce::var& value,
    const juce::String& name,
    ContinuousEnvelopeCalibration& out)
{
    if (! value.isObject() || stringProperty(value, "type") != "continuous_feature_regression")
        return juce::Result::fail("PulseNet outputCalibration " + name + " adapter is missing");
    if (! numericProperty(value, "scale") || ! numericProperty(value, "bias"))
        return juce::Result::fail("PulseNet outputCalibration " + name + " scalars must be numeric");

    out.enabled = true;
    out.scale = floatProperty(value, "scale", 1.0f);
    out.bias = floatProperty(value, "bias", 0.0f);
    const auto regression = objectProperty(value, "regression");
    if (! regression.isObject() || ! numericProperty(regression, "bias"))
        return juce::Result::fail("PulseNet outputCalibration " + name + " regression bias must be numeric");
    out.regressionBias = floatProperty(regression, "bias", 0.0f);
    out.current = readFloatArray(objectProperty(regression, "current"));
    out.previous = readFloatArray(objectProperty(regression, "previous"));
    out.positiveDelta = readFloatArray(objectProperty(regression, "positiveDelta"));
    out.squared = readFloatArray(objectProperty(regression, "squared"));
    out.squareRoot = readFloatArray(objectProperty(regression, "sqrt"));

    const auto expected = static_cast<size_t>(inputDim);
    const bool sizesOk = out.current.size() == expected
        && out.previous.size() == expected
        && out.positiveDelta.size() == expected
        && out.squared.size() == expected
        && out.squareRoot.size() == expected;
    if (! sizesOk)
        return juce::Result::fail("PulseNet outputCalibration " + name + " regression size mismatch");
    if (! finite(out.scale) || ! finite(out.bias) || ! finite(out.regressionBias)
        || out.scale <= 0.0f || std::abs(out.scale) > kMaxCoefficientMagnitude
        || std::abs(out.bias) > kMaxCoefficientMagnitude
        || std::abs(out.regressionBias) > kMaxCoefficientMagnitude)
        return juce::Result::fail("PulseNet outputCalibration " + name + " scalar values are invalid");

    if (! allSafeCoefficients(out.current) || ! allSafeCoefficients(out.previous) || ! allSafeCoefficients(out.positiveDelta)
        || ! allSafeCoefficients(out.squared) || ! allSafeCoefficients(out.squareRoot))
        return juce::Result::fail("PulseNet outputCalibration " + name + " weights must be finite and bounded");
    return juce::Result::ok();
}

juce::Result PulseNetNativeModel::readCausalEventThresholdProfile(
    const juce::var& artifact,
    const juce::var& profile)
{
    if (! profile.isObject())
        return juce::Result::fail("PulseNet eventThresholdProfile must be an object");
    if (stringProperty(profile, "schema") == kCompositeNativeThresholdProfileSchema)
        return juce::Result::fail(
            "PulseNet composite development threshold profiles are not authorized "
            "as active eventThresholdProfile values");
    if (stringProperty(artifact, "schema") != kSchemaV2)
        return juce::Result::fail("PulseNet eventThresholdProfile requires the v2 native artifact schema");

    auto* profileObject = profile.getDynamicObject();
    const bool hasEventExtraction = profileObject != nullptr
        && profileObject->hasProperty("eventExtraction");
    const auto eventExtractionValue = hasEventExtraction
        ? profileObject->getProperty("eventExtraction")
        : juce::var {};
    if (hasEventExtraction && ! eventExtractionValue.isString())
        return juce::Result::fail(
            "PulseNet eventThresholdProfile eventExtraction must be an explicit string when present");
    const auto eventExtraction = hasEventExtraction
        ? eventExtractionValue.toString()
        : juce::String {};
    const auto extractor = stringProperty(profile, "extractor");
    const bool isStatelessFrameV3 = eventExtraction == kCausalFrameEventExtractionV3
        || extractor == kCausalFrameEventExtractorV3;
    const bool isNormalizedThresholdV2 = eventExtraction == kCausalThresholdEventExtractionV2;
    double frameThresholdStep = 0.0;
    juce::String frameFoldAssignmentSha;
    if (isStatelessFrameV3)
    {
        const auto frameContract = objectProperty(profile, "featureFrameContract");
        double parsedThresholdStep = 0.0;
        const auto foldAssignmentSha = stringProperty(
            profile, "robustFoldAssignmentSha256");
        if (! hasExactProperties(profile, {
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
                "thresholdProfileId" })
            || eventExtraction != kCausalFrameEventExtractionV3
            || extractor != kCausalFrameEventExtractorV3
            || stringProperty(profile, "candidateRule") != kCausalFrameCandidateRuleV3
            || stringProperty(profile, "scoreAvailability") != "feature_frame_end"
            || ! integralPropertyEquals(profile, "maximumEventsPerFramePerHead", 1)
            || ! integralPropertyEquals(profile, "futureLookaheadFrames", 0)
            || ! integralPropertyEquals(profile, "refractoryFrames", 0)
            || ! booleanProperty(profile, "releaseThresholdUsed", false)
            || stringProperty(profile, "rearmPolicy") != "stateless_each_frame"
            || stringProperty(profile, "selectionAlgorithm")
                != "grouped_maximin_margin_with_neighbor_plateau_then_fold_f1_then_full_f1_then_precision_then_threshold_v1"
            || stringProperty(profile, "fixedThresholdMatchingAlgorithm")
                != "render_local_maximum_cardinality_v1"
            || stringProperty(profile, "robustFoldAssignmentAlgorithm")
                != "deterministic_greedy_kit_reference_balance_sha256_v1"
            || ! validLowerSha256(foldAssignmentSha)
            || ! integralPropertyEquals(profile, "robustFoldCount", 7)
            || ! integralPropertyEquals(profile, "robustGroupCount", 77)
            || ! exactDoubleProperty(profile, "primaryToleranceMs", 100.0)
            || ! finiteNumberInRange(
                profile, "thresholdStep", std::numeric_limits<double>::min(), 0.25,
                parsedThresholdStep)
            || ! exactDoubleProperty(profile, "selectionMinimumPrecision", 0.82)
            || ! exactDoubleProperty(profile, "selectionMinimumRecall", 0.62)
            || ! exactDoubleProperty(profile, "robustEveryFoldMinimumPrecision", 0.80)
            || ! exactDoubleProperty(profile, "robustEveryFoldMinimumRecall", 0.60)
            || ! booleanProperty(profile, "robustNeighborPlateauRequired", true)
            || ! frameContract.isObject()
            || stringProperty(frameContract, "schema")
                != "strukture.audio.frame_contract.v1"
            || stringProperty(frameContract, "id")
                != "exact_sample_clock_15hz_floor_v1"
            || ! integralPropertyEquals(frameContract, "frameRateHz", 15)
            || stringProperty(frameContract, "boundaryRule")
                != "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)"
            || ! booleanProperty(frameContract, "includeFinalPartial", true)
            || stringProperty(frameContract, "finalPartialRule")
                != "clip_end_to_total_samples")
            return juce::Result::fail(
                "PulseNet causal-frame-v3 eventThresholdProfile contract mismatch");
        frameThresholdStep = parsedThresholdStep;
        frameFoldAssignmentSha = foldAssignmentSha;
    }
    else
    {
        if (extractor != kCausalEventExtractorV2
            || stringProperty(profile, "scoreAvailability") != "feature_frame_end")
            return juce::Result::fail("PulseNet eventThresholdProfile extractor contract mismatch");
        if (isNormalizedThresholdV2)
        {
            if (stringProperty(profile, "candidateRule") != kCausalThresholdCandidateRuleV2
                || ! integralPropertyEquals(profile, "maximumEventsPerFramePerHead", 1)
                || ! integralPropertyEquals(profile, "futureLookaheadFrames", 0)
                || ! integralPropertyEquals(profile, "refractoryFrames", 0)
                || ! booleanProperty(profile, "releaseThresholdUsed", true)
                || stringProperty(profile, "rearmPolicy") != "score_below_release_threshold")
                return juce::Result::fail(
                    "PulseNet normalized causal-threshold-v2 eventThresholdProfile contract mismatch");
        }
        else
        {
            if (hasEventExtraction)
                return juce::Result::fail(
                    "PulseNet eventThresholdProfile eventExtraction contract mismatch");
            if (! booleanProperty(profile, "futureFrameLookahead", false))
                return juce::Result::fail(
                    "PulseNet eventThresholdProfile must prohibit future-frame lookahead");
        }
    }

    const auto profileIdValue = objectProperty(profile, "thresholdProfileId");
    if (! profileIdValue.isString())
        return juce::Result::fail("PulseNet eventThresholdProfile ID must be a lowercase SHA-256 string");
    const auto profileId = profileIdValue.toString();
    if (! validLowerSha256(profileId))
        return juce::Result::fail("PulseNet eventThresholdProfile ID must be a lowercase SHA-256 string");
    if (isStatelessFrameV3
        && canonicalDigestWithoutProperty(profile, "thresholdProfileId") != profileId)
        return juce::Result::fail(
            "PulseNet causal-frame-v3 eventThresholdProfile ID is not its canonical digest");
    if (! numericProperty(profile, "releaseRatio"))
        return juce::Result::fail("PulseNet eventThresholdProfile releaseRatio must be numeric");
    const auto releaseRatio = static_cast<double>(
        profile.getDynamicObject()->getProperty("releaseRatio"));
    if (isStatelessFrameV3)
    {
        if (releaseRatio != 1.0)
            return juce::Result::fail(
                "PulseNet causal-frame-v3 eventThresholdProfile releaseRatio must equal 1.0");
    }
    else if (! std::isfinite(releaseRatio) || releaseRatio <= 0.0 || releaseRatio > 1.0)
    {
        return juce::Result::fail(
            "PulseNet eventThresholdProfile releaseRatio must be finite in (0,1]");
    }

    const auto readHead = [&] (const juce::String& name, double& activationThreshold)
    {
        const auto head = objectProperty(profile, name);
        if (! head.isObject() || ! numericProperty(head, "activationThreshold"))
            return juce::Result::fail(
                "PulseNet eventThresholdProfile " + name + " activationThreshold must be numeric");
        activationThreshold = static_cast<double>(
            head.getDynamicObject()->getProperty("activationThreshold"));
        if (! std::isfinite(activationThreshold)
            || activationThreshold <= 0.0
            || activationThreshold > 1.0)
            return juce::Result::fail(
                "PulseNet eventThresholdProfile " + name + " activationThreshold must be finite in (0,1]");
        return juce::Result::ok();
    };
    double onsetActivation = 0.0;
    double drumsActivation = 0.0;
    if (auto result = readHead("onset", onsetActivation); result.failed())
        return result;
    if (auto result = readHead("drumsLikelihood", drumsActivation); result.failed())
        return result;
    if (isStatelessFrameV3
        && (! validateFrameV3Head(
                objectProperty(profile, "onset"),
                frameFoldAssignmentSha,
                onsetActivation,
                frameThresholdStep)
            || ! validateFrameV3Head(
                objectProperty(profile, "drumsLikelihood"),
                frameFoldAssignmentSha,
                drumsActivation,
                frameThresholdStep)))
        return juce::Result::fail(
            "PulseNet causal-frame-v3 operating-point evidence is invalid");

    const auto trainingContracts = objectProperty(artifact, "trainingContracts");
    const auto targets = objectProperty(trainingContracts, "targets");
    const auto featureFrames = objectProperty(trainingContracts, "featureFrames");
    const auto onsetTargets = objectProperty(targets, "onset");
    const auto drumsTargets = objectProperty(targets, "drumsLikelihood");
    if (! trainingContracts.isObject()
        || ! targets.isObject()
        || stringProperty(targets, "schema") != kCausalEventTargetSchema
        || stringProperty(targets, "segmentStrategy") != "dense"
        || ! booleanProperty(targets, "preEventPositiveAllowed", false)
        || stringProperty(onsetTargets, "shape") != "causal_binary_impulse"
        || ! integralPropertyEquals(onsetTargets, "positiveFrameCount", 1)
        || stringProperty(drumsTargets, "shape") != "causal_binary_impulse"
        || ! integralPropertyEquals(drumsTargets, "positiveFrameCount", 1)
        || ! integralPropertyEquals(drumsTargets, "releaseFrames", 0)
        || (isStatelessFrameV3
            && (! featureFrames.isObject()
                || stringProperty(featureFrames, "schema")
                    != "strukture.audio.frame_contract.v1"
                || stringProperty(featureFrames, "id")
                    != "exact_sample_clock_15hz_floor_v1"
                || ! integralPropertyEquals(featureFrames, "frameRateHz", 15)
                || stringProperty(featureFrames, "boundaryRule")
                    != "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)"
                || ! booleanProperty(featureFrames, "includeFinalPartial", true)
                || stringProperty(featureFrames, "finalPartialRule")
                    != "clip_end_to_total_samples")))
        return juce::Result::fail(
            "PulseNet eventThresholdProfile requires the dense causal binary-target training contract");

    causalEventThresholdProfile.enabled = true;
    causalEventThresholdProfile.eventMode = isStatelessFrameV3
        ? CausalEventThresholdProfile::EventMode::statelessFrameV3
        : CausalEventThresholdProfile::EventMode::statefulThresholdCrossingV2;
    causalEventThresholdProfile.profileId = profileId;
    causalEventThresholdProfile.releaseRatio = releaseRatio;
    causalEventThresholdProfile.onsetActivationThreshold = onsetActivation;
    causalEventThresholdProfile.drumsActivationThreshold = drumsActivation;
    return juce::Result::ok();
}

juce::Result PulseNetNativeModel::readDenseLayer(const juce::var& value,
                                                 const juce::String& name,
                                                 DenseLayer& out)
{
    if (! value.isObject())
        return juce::Result::fail("PulseNet " + name + " layer is missing");

    if (! readDimension(value, "rows", out.rows) || ! readDimension(value, "cols", out.cols))
        return juce::Result::fail("PulseNet " + name + " dimensions must be positive, integral, and bounded");
    out.weight = readFloatArray(objectProperty(value, "weight"));
    out.bias = readFloatArray(objectProperty(value, "bias"));
    size_t weightSize = 0;
    if (! safeProduct(static_cast<size_t>(out.rows), static_cast<size_t>(out.cols), weightSize))
        return juce::Result::fail("PulseNet " + name + " dimensions overflow the tensor limit");
    if (out.weight.size() != weightSize)
        return juce::Result::fail("PulseNet " + name + " weight size mismatch");
    if (out.bias.size() != static_cast<size_t>(out.rows))
        return juce::Result::fail("PulseNet " + name + " bias size mismatch");
    if (! allSafeCoefficients(out.weight) || ! allSafeCoefficients(out.bias))
        return juce::Result::fail("PulseNet " + name + " weights and bias must be finite and bounded");
    return juce::Result::ok();
}

juce::Result PulseNetNativeModel::readLayerNorm(const juce::var& value, int expectedSize, LayerNorm& out)
{
    if (! value.isObject())
        return juce::Result::fail("PulseNet layerNorm is missing");

    if (! numericProperty(value, "eps"))
        return juce::Result::fail("PulseNet layerNorm eps must be numeric");
    out.eps = floatProperty(value, "eps", 1.0e-5f);
    out.weight = readFloatArray(objectProperty(value, "weight"));
    out.bias = readFloatArray(objectProperty(value, "bias"));
    if (out.weight.size() != static_cast<size_t>(expectedSize) ||
        out.bias.size() != static_cast<size_t>(expectedSize))
        return juce::Result::fail("PulseNet layerNorm size mismatch");
    if (! finite(out.eps) || out.eps <= 0.0f || out.eps > 1.0f)
        return juce::Result::fail("PulseNet layerNorm eps must be positive and finite");
    if (! allSafeCoefficients(out.weight) || ! allSafeCoefficients(out.bias))
        return juce::Result::fail("PulseNet layerNorm weights and bias must be finite and bounded");
    return juce::Result::ok();
}

juce::Result PulseNetNativeModel::readGruLayer(const juce::var& value, int expectedHiddenDim, GruLayer& out)
{
    if (! value.isObject())
        return juce::Result::fail("PulseNet GRU layer is missing");

    if (! readDimension(value, "hiddenDim", out.hiddenDim))
        return juce::Result::fail("PulseNet GRU hiddenDim must be positive, integral, and bounded");
    out.gateOrder = readStringArray(objectProperty(value, "gateOrder"));
    out.inputWeight = readFloatArray(objectProperty(value, "inputWeight"));
    out.inputBias = readFloatArray(objectProperty(value, "inputBias"));
    out.hiddenWeight = readFloatArray(objectProperty(value, "hiddenWeight"));
    out.hiddenBias = readFloatArray(objectProperty(value, "hiddenBias"));

    if (out.hiddenDim != expectedHiddenDim)
        return juce::Result::fail("PulseNet GRU hiddenDim mismatch");
    if (out.gateOrder.size() != 3 || out.gateOrder[0] != "reset" ||
        out.gateOrder[1] != "update" || out.gateOrder[2] != "new")
        return juce::Result::fail("PulseNet GRU gate order must be reset/update/new");

    size_t matrixSize = 0;
    size_t biasSize = 0;
    size_t tripleHidden = 0;
    if (! safeProduct(3u, static_cast<size_t>(expectedHiddenDim), tripleHidden)
        || ! safeProduct(tripleHidden, static_cast<size_t>(expectedHiddenDim), matrixSize))
        return juce::Result::fail("PulseNet GRU dimensions overflow the tensor limit");
    biasSize = tripleHidden;
    if (out.inputWeight.size() != matrixSize || out.hiddenWeight.size() != matrixSize)
        return juce::Result::fail("PulseNet GRU weight size mismatch");
    if (out.inputBias.size() != biasSize || out.hiddenBias.size() != biasSize)
        return juce::Result::fail("PulseNet GRU bias size mismatch");
    if (! allSafeCoefficients(out.inputWeight) || ! allSafeCoefficients(out.hiddenWeight)
        || ! allSafeCoefficients(out.inputBias) || ! allSafeCoefficients(out.hiddenBias))
        return juce::Result::fail("PulseNet GRU weights and bias must be finite and bounded");
    return juce::Result::ok();
}

std::vector<float> PulseNetNativeModel::readFloatArray(const juce::var& value)
{
    std::vector<float> out;
    if (auto* arr = value.getArray())
    {
        out.reserve(static_cast<size_t>(arr->size()));
        for (const auto& item : *arr)
            out.push_back(numericVar(item)
                ? static_cast<float>(item)
                : std::numeric_limits<float>::quiet_NaN());
    }
    return out;
}

std::vector<juce::String> PulseNetNativeModel::readStringArray(const juce::var& value)
{
    std::vector<juce::String> out;
    if (auto* arr = value.getArray())
    {
        out.reserve(static_cast<size_t>(arr->size()));
        for (const auto& item : *arr)
            out.push_back(item.toString());
    }
    return out;
}

juce::var PulseNetNativeModel::objectProperty(const juce::var& value, const juce::Identifier& key)
{
    if (auto* obj = value.getDynamicObject())
        return obj->getProperty(key);
    return {};
}

juce::String PulseNetNativeModel::stringProperty(const juce::var& value,
                                                 const juce::Identifier& key,
                                                 const juce::String& fallback)
{
    if (auto* obj = value.getDynamicObject())
        if (obj->hasProperty(key))
            return obj->getProperty(key).toString();
    return fallback;
}

float PulseNetNativeModel::floatProperty(const juce::var& value, const juce::Identifier& key, float fallback)
{
    if (auto* obj = value.getDynamicObject())
        if (obj->hasProperty(key))
        {
            const auto property = obj->getProperty(key);
            return numericVar(property)
                ? static_cast<float>(property)
                : std::numeric_limits<float>::quiet_NaN();
        }
    return fallback;
}

} // namespace strukture::pulsenet
