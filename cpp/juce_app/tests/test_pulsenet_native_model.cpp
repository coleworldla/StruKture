#include "../src/analysis/PulseNetNativeModel.h"

#include <juce_core/juce_core.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <iostream>
#include <limits>
#include <system_error>

using namespace juce;

namespace
{
bool fail(const String& message)
{
    std::cerr << "FAIL: " << message << "\n";
    return false;
}

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return obj;
}

DynamicObject::Ptr exactSampleClockFrameContract()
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

String canonicalDigestWithoutProperty(const var& value, const Identifier& excluded)
{
    auto* source = value.getDynamicObject();
    if (source == nullptr)
        return {};
    auto copy = new DynamicObject();
    const auto& properties = source->getProperties();
    for (int index = 0; index < properties.size(); ++index)
    {
        const auto name = properties.getName(index);
        if (name != excluded)
            copy->setProperty(name, properties.getValueAt(index));
    }
    return canonicalDigest(var(copy));
}

var loadCompositeProfileFixture()
{
#ifndef STRUKTURE_PULSENET_COMPOSITE_PROFILE_FIXTURE_PATH
#error STRUKTURE_PULSENET_COMPOSITE_PROFILE_FIXTURE_PATH must name the golden fixture
#endif
    const File fixture(STRUKTURE_PULSENET_COMPOSITE_PROFILE_FIXTURE_PATH);
    if (! fixture.existsAsFile())
        return {};
    return JSON::parse(fixture.loadFileAsString());
}

String rehashCompositeProfile(var& profile)
{
    const auto id = canonicalDigestWithoutProperty(profile, "thresholdProfileId");
    if (auto* object = profile.getDynamicObject())
        object->setProperty("thresholdProfileId", id);
    return id;
}

DynamicObject::Ptr frameV3RobustValidation(double activationThreshold)
{
    Array<var> neighborThresholds;
    const auto lower = std::round((activationThreshold - 0.01) * 1.0e12) / 1.0e12;
    const auto upper = std::round((activationThreshold + 0.01) * 1.0e12) / 1.0e12;
    if (lower > 0.0)
        neighborThresholds.add(lower);
    if (upper <= 1.0)
        neighborThresholds.add(upper);
    return makeObj({
        { "foldAssignmentSha256", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
        { "foldCount", 7 },
        { "groupCount", 77 },
        { "minimumFoldPrecision", 0.90 },
        { "minimumFoldRecall", 0.80 },
        { "minimumFoldF1", 0.84 },
        { "robustMargin", 0.10 },
        { "neighborThresholds", var(neighborThresholds) },
        { "neighborPlateauPass", true },
        { "allFoldsPass", true },
    });
}

DynamicObject::Ptr frameV3Head(double activationThreshold)
{
    return makeObj({
        { "activationThreshold", activationThreshold },
        { "minimumPrecision", 0.80 },
        { "minimumRecall", 0.60 },
        { "validationCounts", var(makeObj({
            { "truePositive", 80 },
            { "falsePositive", 5 },
            { "falseNegative", 10 },
            { "precision", 80.0 / 85.0 },
            { "recall", 80.0 / 90.0 },
            { "f1", 160.0 / 175.0 },
        }).get()) },
        { "robustValidation", var(frameV3RobustValidation(activationThreshold).get()) },
    });
}

Array<var> floats(std::initializer_list<double> values)
{
    Array<var> out;
    for (const auto value : values)
        out.add(value);
    return out;
}

Array<var> strings(std::initializer_list<const char*> values)
{
    Array<var> out;
    for (const auto* value : values)
        out.add(value);
    return out;
}

DynamicObject::Ptr dense(int rows, int cols, std::initializer_list<double> weight, std::initializer_list<double> bias)
{
    auto obj = makeObj({
        { "rows", rows },
        { "cols", cols },
        { "weight", var(floats(weight)) },
        { "bias", var(floats(bias)) },
    });
    return obj;
}

DynamicObject::Ptr eventCalibration(double regressionBias)
{
    return makeObj({
        { "type", "continuous_feature_regression" },
        { "scale", 1.0 },
        { "bias", 0.0 },
        { "regression", var(makeObj({
            { "bias", regressionBias },
            { "current", var(floats({ 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 })) },
            { "previous", var(floats({ 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 })) },
            { "positiveDelta", var(floats({ 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 })) },
            { "squared", var(floats({ 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 })) },
            { "sqrt", var(floats({ 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 })) },
        }).get()) },
    });
}

DynamicObject::Ptr outputCalibration()
{
    return makeObj({
        { "schema", "strukture.pulsenet.output_calibration.v2" },
        { "featureNames", var(strings({ "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing" })) },
        { "mid", var(makeObj({ { "type", "affine" }, { "scale", 2.0 }, { "bias", 0.0 } }).get()) },
        { "onset", var(eventCalibration(0.25).get()) },
        { "drumsLikelihood", var(eventCalibration(0.30).get()) },
    });
}

var makeFixture()
{
    auto obj = new DynamicObject();
    obj->setProperty("schema", strukture::pulsenet::PulseNetNativeModel::kSchema);
    obj->setProperty("artifactFormat", "native_gru_json");
    obj->setProperty("modelId", "strukture.pulsenet.realtime.v1");
    obj->setProperty("modelVersion", "test");
    obj->setProperty("featureSchemaVersion", strukture::pulsenet::PulseNetNativeModel::kFeatureSchemaVersion);
    obj->setProperty("inputDim", 6);
    obj->setProperty("hiddenDim", 2);
    obj->setProperty("outputDim", 10);
    obj->setProperty("featureNames", var(strings({ "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing" })));
    obj->setProperty("valueNames", var(strings({
        "low", "mid", "high", "energy", "onset",
        "bassLikelihood", "drumsLikelihood", "vocalLikelihood", "otherLikelihood", "tempoConfidence"
    })));
    obj->setProperty("inputLinear", var(dense(2, 6, {
        1.0, 0.0, 0.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0, 0.0, 0.0
    }, { 0.0, 0.0 }).get()));
    obj->setProperty("layerNorm", var(makeObj({
        { "eps", 1.0e-5 },
        { "weight", var(floats({ 1.0, 1.0 })) },
        { "bias", var(floats({ 0.0, 0.0 })) },
    }).get()));
    obj->setProperty("gru", var(makeObj({
        { "hiddenDim", 2 },
        { "gateOrder", var(strings({ "reset", "update", "new" })) },
        { "inputWeight", var(floats({
            0.0, 0.0, 0.0, 0.0,
            0.0, 0.0, 0.0, 0.0,
            1.0, 0.0, 0.0, 1.0
        })) },
        { "inputBias", var(floats({ 0.0, 0.0, -40.0, -40.0, 0.0, 0.0 })) },
        { "hiddenWeight", var(floats({
            0.0, 0.0, 0.0, 0.0,
            0.0, 0.0, 0.0, 0.0,
            0.0, 0.0, 0.0, 0.0
        })) },
        { "hiddenBias", var(floats({ 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 })) },
    }).get()));
    obj->setProperty("head0", var(dense(2, 2, {
        1.0, 0.0,
        0.0, 1.0
    }, { 0.0, 0.0 }).get()));
    obj->setProperty("head2", var(dense(10, 2, {
        1.0, 0.0,
        0.0, 1.0,
        0.5, 0.5,
        1.0, 1.0,
        2.0, 0.0,
        0.0, 2.0,
        -1.0, 1.0,
        1.0, -1.0,
        -0.5, -0.5,
        0.25, 0.75
    }, {
        0.0, 0.0, 0.0, 0.1, -0.1,
        0.2, 0.0, 0.0, -0.2, 0.0
    }).get()));
    return var(obj);
}

var makeDenseCausalFixture(bool includeThresholdProfile = true)
{
    auto artifact = makeFixture();
    auto* obj = artifact.getDynamicObject();
    obj->setProperty("schema", strukture::pulsenet::PulseNetNativeModel::kSchemaV2);
    obj->setProperty("modelId", "strukture.pulsenet.realtime.v2");
    obj->setProperty("modelVersion", "0.4.0-candidate.test");
    obj->setProperty(
        "featureSchemaVersion",
        strukture::pulsenet::PulseNetNativeModel::kFeatureSchemaVersionV2);
    obj->setProperty("inputDim", 7);
    obj->setProperty("featureNames", var(strings({
        "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing", "spectralFlux"
    })));
    obj->setProperty("inputLinear", var(dense(2, 7, {
        1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0
    }, { 0.0, 0.0 }).get()));

    // Give both event heads a clear high/low operating range while keeping
    // all unrelated fixture outputs intact.
    auto* headWeights = obj->getProperty("head2").getDynamicObject()
        ->getProperty("weight").getArray();
    headWeights->set(8, 4.0);
    headWeights->set(9, 0.0);
    headWeights->set(12, -2.0);
    headWeights->set(13, 2.0);
    auto* headBias = obj->getProperty("head2").getDynamicObject()
        ->getProperty("bias").getArray();
    headBias->set(4, -1.0);
    headBias->set(6, 0.0);

    obj->setProperty("trainingContracts", var(makeObj({
        { "targets", var(makeObj({
            { "schema", strukture::pulsenet::PulseNetNativeModel::kCausalEventTargetSchema },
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
    }).get()));

    if (includeThresholdProfile)
    {
        obj->setProperty("eventThresholdProfile", var(makeObj({
            { "extractor", strukture::pulsenet::PulseNetNativeModel::kCausalEventExtractorV2 },
            { "scoreAvailability", "feature_frame_end" },
            { "futureFrameLookahead", false },
            { "thresholdProfileId", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" },
            { "releaseRatio", 0.5 },
            { "onset", var(makeObj({ { "activationThreshold", 0.7 } }).get()) },
            { "drumsLikelihood", var(makeObj({ { "activationThreshold", 0.7 } }).get()) },
        }).get()));
    }
    return artifact;
}

var makeDenseFrameV3Fixture(double onsetActivationThreshold = 0.7,
                            double drumsActivationThreshold = 0.7)
{
    auto artifact = makeDenseCausalFixture(false);
    artifact.getDynamicObject()->getProperty("trainingContracts").getDynamicObject()
        ->setProperty("featureFrames", var(exactSampleClockFrameContract().get()));
    auto profile = makeObj({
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
        { "featureFrameContract", var(exactSampleClockFrameContract().get()) },
        { "selectionAlgorithm", "grouped_maximin_margin_with_neighbor_plateau_then_fold_f1_then_full_f1_then_precision_then_threshold_v1" },
        { "thresholdStep", 0.01 },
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
        { "onset", var(frameV3Head(onsetActivationThreshold).get()) },
        { "drumsLikelihood", var(frameV3Head(drumsActivationThreshold).get()) },
    });
    profile->setProperty("thresholdProfileId", canonicalDigest(var(profile.get())));
    artifact.getDynamicObject()->setProperty("eventThresholdProfile", var(profile.get()));
    return artifact;
}

var makeNormalizedThresholdV2Fixture()
{
    auto artifact = makeDenseCausalFixture();
    auto* profile = artifact.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject();
    profile->removeProperty("futureFrameLookahead");
    profile->setProperty(
        "eventExtraction",
        strukture::pulsenet::PulseNetNativeModel::kCausalThresholdEventExtractionV2);
    profile->setProperty(
        "candidateRule",
        strukture::pulsenet::PulseNetNativeModel::kCausalThresholdCandidateRuleV2);
    profile->setProperty("maximumEventsPerFramePerHead", 1);
    profile->setProperty("futureLookaheadFrames", 0);
    profile->setProperty("refractoryFrames", 0);
    profile->setProperty("releaseThresholdUsed", true);
    profile->setProperty("rearmPolicy", "score_below_release_threshold");
    return artifact;
}

bool inRange(float value)
{
    return std::isfinite(value) && value >= 0.0f && value <= 1.0f;
}

bool expectValuesInRange(const strukture::pulsenet::PulseNetValues& values)
{
    return inRange(values.low)
        && inRange(values.mid)
        && inRange(values.high)
        && inRange(values.energy)
        && inRange(values.onset)
        && inRange(values.onsetEvent)
        && inRange(values.onsetEnvelope)
        && inRange(values.bassLikelihood)
        && inRange(values.drumsLikelihood)
        && inRange(values.drumsEvent)
        && inRange(values.drumsEnvelope)
        && inRange(values.vocalLikelihood)
        && inRange(values.otherLikelihood)
        && inRange(values.tempoConfidence);
}

bool isFailClosed(const strukture::pulsenet::PulseNetNativeModel& model,
                  const strukture::pulsenet::PulseNetValues& values)
{
    return ! model.isLoaded()
        && model.getModelId().isEmpty()
        && model.getModelVersion().isEmpty()
        && model.getFeatureNames().empty()
        && model.getValueNames().empty()
        && model.getInputDim() == 0
        && model.getHiddenDim() == 0
        && model.getOutputDim() == 0
        && values.low == 0.0f
        && values.mid == 0.0f
        && values.high == 0.0f
        && values.energy == 0.0f
        && values.onset == 0.0f
        && ! values.onsetEvent
        && values.onsetEnvelope == 0.0f
        && values.bassLikelihood == 0.0f
        && values.drumsLikelihood == 0.0f
        && ! values.drumsEvent
        && values.drumsEnvelope == 0.0f
        && values.vocalLikelihood == 0.0f
        && values.otherLikelihood == 0.0f
        && values.tempoConfidence == 0.0f;
}

String runtimeSnapshot(
    const var& artifact,
    const std::vector<std::vector<float>>& frames)
{
    strukture::pulsenet::PulseNetNativeModel model;
    if (model.loadFromJson(artifact).failed())
        return {};
    String snapshot;
    snapshot << canonicalJson(model.eventThresholdsToVar()) << "\n"
             << canonicalJson(model.eventThresholdProfileToVar());
    for (const auto& frame : frames)
        snapshot << "\n" << canonicalJson(model.processFrame(frame).toVar());
    return snapshot;
}

bool runtimeSnapshotMatchesFrozenBaseline(const String& observed,
                                          const String& expected)
{
    StringArray observedLines;
    StringArray expectedLines;
    observedLines.addLines(observed);
    expectedLines.addLines(expected);
    if (observedLines.size() != expectedLines.size()
        || observedLines.size() < 3
        || observedLines[0] != expectedLines[0]
        || observedLines[1] != expectedLines[1])
        return false;

    for (int line = 2; line < observedLines.size(); ++line)
    {
        const auto observedFrame = JSON::parse(observedLines[line]);
        const auto expectedFrame = JSON::parse(expectedLines[line]);
        auto* observedObject = observedFrame.getDynamicObject();
        auto* expectedObject = expectedFrame.getDynamicObject();
        if (observedObject == nullptr || expectedObject == nullptr
            || observedObject->getProperties().size()
                != expectedObject->getProperties().size())
            return false;
        const auto& expectedProperties = expectedObject->getProperties();
        for (int property = 0; property < expectedProperties.size(); ++property)
        {
            const auto key = expectedProperties.getName(property);
            if (! observedObject->hasProperty(key))
                return false;
            const auto actual = observedObject->getProperty(key);
            const auto baseline = expectedProperties.getValueAt(property);
            if (baseline.isBool())
            {
                if (! actual.isBool()
                    || static_cast<bool>(actual) != static_cast<bool>(baseline))
                    return false;
                continue;
            }
            if ((! actual.isInt() && ! actual.isInt64() && ! actual.isDouble())
                || (! baseline.isInt() && ! baseline.isInt64() && ! baseline.isDouble())
                || std::abs(static_cast<double>(actual) - static_cast<double>(baseline))
                    > 1.0e-6)
                return false;
        }
    }
    return true;
}
}

int main()
{
    using EventContract = strukture::pulsenet::PulseNetEventContract;
    if (EventContract::onsetActive(0.4499f)
        || ! EventContract::onsetActive(0.45f)
        || ! EventContract::onsetActive(0.50f)
        || EventContract::drumsActive(0.50f)
        || EventContract::drumsActive(0.5499f)
        || ! EventContract::drumsActive(0.55f))
        return fail("PulseNet event decisions did not use the calibrated .45/.55 operating points") ? 0 : 1;

    const auto thresholds = EventContract::thresholdsToVar();
    auto* thresholdObject = thresholds.getDynamicObject();
    if (thresholdObject == nullptr
        || std::abs(static_cast<double>(thresholdObject->getProperty("onset")) - 0.45) > 1.0e-7
        || std::abs(static_cast<double>(thresholdObject->getProperty("drumsLikelihood")) - 0.55) > 1.0e-7)
        return fail("PulseNet event threshold metadata drifted from the native source of truth") ? 0 : 1;

    using NativeModel = strukture::pulsenet::PulseNetNativeModel;
    constexpr const char* goldenCompositeProfileId =
        "55dd06da9fdf7882896008b9fbf1e32305cdf7af185bf384bcb84158e20f4c64";
    const auto goldenCompositeProfile = loadCompositeProfileFixture();
    auto* goldenCompositeObject = goldenCompositeProfile.getDynamicObject();
    if (goldenCompositeObject == nullptr
        || goldenCompositeObject->getProperty("schema").toString()
            != NativeModel::kCompositeNativeThresholdProfileSchema
        || goldenCompositeObject->getProperty("thresholdProfileId").toString()
            != goldenCompositeProfileId)
        return fail("composite threshold profile golden fixture is missing or drifted") ? 0 : 1;

    const std::vector<std::vector<float>> legacyV1Frames {
        { 0.9f, 0.2f, 0.1f, 0.0f, 0.4f, 0.05f },
        { 0.2f, 0.9f, 0.0f, 0.1f, 0.0f, 0.03f },
    };
    const std::vector<std::vector<float>> denseFrames {
        { 0.9f, 0.2f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f },
        { 0.2f, 0.9f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f },
    };
    const auto legacyV1Before = runtimeSnapshot(makeFixture(), legacyV1Frames);
    const auto legacyV2Before = runtimeSnapshot(makeDenseCausalFixture(), denseFrames);
    const auto legacyFrameV3Before = runtimeSnapshot(
        makeDenseFrameV3Fixture(0.7, 0.7), denseFrames);
    if (legacyV1Before.isEmpty() || legacyV2Before.isEmpty()
        || legacyFrameV3Before.isEmpty())
        return fail("could not capture legacy runtime metadata before composite validation") ? 0 : 1;
    const String expectedLegacyV1Snapshot = R"snapshot({"drumsLikelihood":0.550000011920929,"onset":0.44999998807907104}
{"drumsLikelihood":{"activationThreshold":0.550000011920929},"futureFrameLookahead":false,"mode":"legacy_per_frame_threshold_v1","onset":{"activationThreshold":0.44999998807907104},"stateful":false}
{"bassLikelihood":0.42927196621894836,"drumsEnvelope":0.31830674409866333,"drumsEvent":false,"drumsLikelihood":0.31830674409866333,"energy":0.5930871367454529,"high":0.534537672996521,"low":0.6269497871398926,"mid":0.43969228863716125,"onset":0.7187574505805969,"onsetEnvelope":0.7187574505805969,"onsetEvent":true,"otherLikelihood":0.4162052273750305,"tempoConfidence":0.48699796199798584,"vocalLikelihood":0.6816932559013367}
{"bassLikelihood":0.775269091129303,"drumsEnvelope":0.6816932559013367,"drumsEvent":true,"drumsLikelihood":0.6816932559013367,"energy":0.5930871367454529,"high":0.534537672996521,"low":0.43969228863716125,"mid":0.6269497871398926,"onset":0.35782381892204285,"onsetEnvelope":0.35782381892204285,"onsetEvent":false,"otherLikelihood":0.4162052273750305,"tempoConfidence":0.5814581513404846,"vocalLikelihood":0.31830674409866333})snapshot";
    const String expectedLegacyV2Snapshot = R"snapshot({"drumsLikelihood":0.7,"onset":0.7}
{"drumsLikelihood":{"activationThreshold":0.7,"releaseThreshold":0.35},"futureFrameLookahead":false,"mode":"causal_inactive_to_active_threshold_crossing_current_frame_v2","onset":{"activationThreshold":0.7,"releaseThreshold":0.35},"releaseRatio":0.5,"scoreAvailability":"feature_frame_end","stateful":true,"thresholdProfileId":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
{"bassLikelihood":0.42927196621894836,"drumsEnvelope":0.17900130152702332,"drumsEvent":false,"drumsLikelihood":0.17900130152702332,"energy":0.5930871367454529,"high":0.534537672996521,"low":0.6269497871398926,"mid":0.43969228863716125,"onset":0.7458524703979492,"onsetEnvelope":0.7458524703979492,"onsetEvent":true,"otherLikelihood":0.4162052273750305,"tempoConfidence":0.48699796199798584,"vocalLikelihood":0.6816932559013367}
{"bassLikelihood":0.775269091129303,"drumsEnvelope":0.8209987282752991,"drumsEvent":true,"drumsLikelihood":0.8209987282752991,"energy":0.5930871367454529,"high":0.534537672996521,"low":0.43969228863716125,"mid":0.6269497871398926,"onset":0.12242711335420609,"onsetEnvelope":0.12242711335420609,"onsetEvent":false,"otherLikelihood":0.4162052273750305,"tempoConfidence":0.5814581513404846,"vocalLikelihood":0.31830674409866333})snapshot";
    const String expectedLegacyFrameV3Snapshot = R"snapshot({"drumsLikelihood":0.7,"onset":0.7}
{"candidateRule":"one_event_per_current_frame_at_or_above_activation_threshold","drumsLikelihood":{"activationThreshold":0.7},"eventExtraction":"causal-frame-v3","extractor":"causal_current_frame_threshold_per_frame_v3","futureLookaheadFrames":0,"maximumEventsPerFramePerHead":1,"mode":"causal-frame-v3","onset":{"activationThreshold":0.7},"rearmPolicy":"stateless_each_frame","refractoryFrames":0,"releaseRatio":1.0,"releaseThresholdUsed":false,"scoreAvailability":"feature_frame_end","stateful":false,"thresholdProfileId":"07e1a6d7c9394fb1fea8b7c3b5b49d7ddb31778dae693489f39507b04f0d571c"}
{"bassLikelihood":0.42927196621894836,"drumsEnvelope":0.17900130152702332,"drumsEvent":false,"drumsLikelihood":0.17900130152702332,"energy":0.5930871367454529,"high":0.534537672996521,"low":0.6269497871398926,"mid":0.43969228863716125,"onset":0.7458524703979492,"onsetEnvelope":0.7458524703979492,"onsetEvent":true,"otherLikelihood":0.4162052273750305,"tempoConfidence":0.48699796199798584,"vocalLikelihood":0.6816932559013367}
{"bassLikelihood":0.775269091129303,"drumsEnvelope":0.8209987282752991,"drumsEvent":true,"drumsLikelihood":0.8209987282752991,"energy":0.5930871367454529,"high":0.534537672996521,"low":0.43969228863716125,"mid":0.6269497871398926,"onset":0.12242711335420609,"onsetEnvelope":0.12242711335420609,"onsetEvent":false,"otherLikelihood":0.4162052273750305,"tempoConfidence":0.5814581513404846,"vocalLikelihood":0.31830674409866333})snapshot";
    if (! runtimeSnapshotMatchesFrozenBaseline(
            legacyV1Before, expectedLegacyV1Snapshot)
        || ! runtimeSnapshotMatchesFrozenBaseline(
            legacyV2Before, expectedLegacyV2Snapshot)
        || ! runtimeSnapshotMatchesFrozenBaseline(
            legacyFrameV3Before, expectedLegacyFrameV3Snapshot))
        return fail("legacy runtime metadata or frame semantics drifted from the frozen baseline") ? 0 : 1;

    if (auto validation = NativeModel::validateThresholdProfileDocument(
            goldenCompositeProfile, goldenCompositeProfileId);
        validation.failed())
        return fail("golden composite threshold profile was rejected: "
                    + validation.getErrorMessage()) ? 0 : 1;
    if (NativeModel::validateThresholdProfileDocument(
            goldenCompositeProfile,
            "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff").wasOk()
        || NativeModel::validateThresholdProfileDocument(
            goldenCompositeProfile, {}).wasOk())
        return fail("composite threshold profile validation did not require the exact external pin") ? 0 : 1;

    const auto legacyV1After = runtimeSnapshot(makeFixture(), legacyV1Frames);
    const auto legacyV2After = runtimeSnapshot(makeDenseCausalFixture(), denseFrames);
    const auto legacyFrameV3After = runtimeSnapshot(
        makeDenseFrameV3Fixture(0.7, 0.7), denseFrames);
    if (! runtimeSnapshotMatchesFrozenBaseline(
            legacyV1After, expectedLegacyV1Snapshot)
        || ! runtimeSnapshotMatchesFrozenBaseline(
            legacyV2After, expectedLegacyV2Snapshot)
        || ! runtimeSnapshotMatchesFrozenBaseline(
            legacyFrameV3After, expectedLegacyFrameV3Snapshot))
        return fail("composite validation changed legacy v1/v2/causal-frame-v3 runtime semantics") ? 0 : 1;

    auto reboundCompositeProfile = loadCompositeProfileFixture();
    reboundCompositeProfile.getDynamicObject()->getProperty("sourceEvaluation")
        .getDynamicObject()->setProperty(
            "reportDigestSha256", String::repeatedString("a", 64));
    if (NativeModel::validateThresholdProfileDocument(
            reboundCompositeProfile, goldenCompositeProfileId).wasOk())
        return fail("stale composite self-ID was accepted when its body changed") ? 0 : 1;
    const auto reboundCompositeProfileId = rehashCompositeProfile(reboundCompositeProfile);
    if (NativeModel::validateThresholdProfileDocument(
            reboundCompositeProfile, reboundCompositeProfileId).failed())
        return fail("valid opaque-SHA substitution was not structurally valid under its new pin") ? 0 : 1;
    if (NativeModel::validateThresholdProfileDocument(
            reboundCompositeProfile, goldenCompositeProfileId).wasOk())
        return fail("self-rehashed opaque-SHA substitution bypassed the original external pin") ? 0 : 1;

    const auto expectSemanticCompositeMutationRejected = [] (auto mutate)
    {
        auto profile = loadCompositeProfileFixture();
        if (! profile.isObject())
            return false;
        mutate(profile);
        const auto newId = rehashCompositeProfile(profile);
        return newId.length() == 64
            && NativeModel::validateThresholdProfileDocument(profile, newId).failed();
    };
    if (! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->getProperty("authorityBoundary").getDynamicObject()
                ->setProperty("appIntegrationAuthorized", true);
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->getProperty("validationSummary").getDynamicObject()
                ->setProperty("validationTrackCount", 130.0);
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            auto* counts = profile.getDynamicObject()->getProperty("foldAssignmentBinding")
                .getDynamicObject()->getProperty("corpora").getDynamicObject()
                ->getProperty("slakh").getDynamicObject()
                ->getProperty("foldFeatureFrameCounts").getArray();
            counts->set(0, 10);
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->getProperty("onset").getDynamicObject()
                ->getProperty("selectedOperatingPoint").getDynamicObject()
                ->getProperty("corpora").getDynamicObject()
                ->getProperty("slakh").getDynamicObject()
                ->setProperty("precision", 0.99);
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            auto* metric = profile.getDynamicObject()->getProperty("onset").getDynamicObject()
                ->getProperty("neighborOperatingPoints").getArray()->getReference(0)
                .getDynamicObject()->getProperty("corpora").getDynamicObject()
                ->getProperty("slakh").getDynamicObject();
            metric->setProperty("truePositive", 76);
            metric->setProperty("falseNegative", 1);
            metric->setProperty("precision", 1.0);
            metric->setProperty("recall", 76.0 / 77.0);
            metric->setProperty("f1", 152.0 / 153.0);
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->getProperty("torchDiagnostic").getDynamicObject()
                ->getProperty("drumsLikelihood").getDynamicObject()
                ->setProperty("maximumAbsoluteScoreDelta", 1.01);
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->getProperty("sourceEvaluation").getDynamicObject()
                ->getProperty("checkpoint").getDynamicObject()
                ->setProperty("path", "/tmp/not-authorized.pt");
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->setProperty("modelVersion", "/tmp/model.pt");
            profile.getDynamicObject()->getProperty("sourceEvaluation").getDynamicObject()
                ->setProperty("modelVersion", "/tmp/model.pt");
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->setProperty("unexpected", true);
        })
        || ! expectSemanticCompositeMutationRejected([] (var& profile) {
            profile.getDynamicObject()->setProperty("schema", "unknown.profile.v1");
        }))
        return fail("rehashed composite profile semantic mutation was accepted") ? 0 : 1;

    NativeModel nonActivatingModel;
    if (nonActivatingModel.loadFromJson(makeDenseCausalFixture()).failed())
        return fail("could not prime model before composite non-activation check") ? 0 : 1;
    auto compositeAsActiveProfile = makeDenseCausalFixture(false);
    compositeAsActiveProfile.getDynamicObject()->setProperty(
        "eventThresholdProfile", loadCompositeProfileFixture());
    if (nonActivatingModel.loadFromJson(compositeAsActiveProfile).wasOk()
        || ! isFailClosed(
            nonActivatingModel,
            nonActivatingModel.processFrame(denseFrames.front())))
        return fail("engineering-only composite profile activated as an eventThresholdProfile") ? 0 : 1;

    strukture::pulsenet::PulseNetNativeModel model;
    auto result = model.loadFromJson(makeFixture());
    if (result.failed())
        return fail(result.getErrorMessage()) ? 0 : 1;

    if (! model.isLoaded())
        return fail("model did not report loaded") ? 0 : 1;
    if (model.getInputDim() != 6 || model.getHiddenDim() != 2 || model.getOutputDim() != 10)
        return fail("model dimensions were not populated") ? 0 : 1;
    if (model.getFeatureNames().size() != 6 || model.getValueNames().size() != 10)
        return fail("model names were not populated") ? 0 : 1;

    const std::vector<float> frame { 0.9f, 0.2f, 0.1f, 0.0f, 0.4f, 0.05f };
    const auto first = model.processFrame(frame);
    if (! expectValuesInRange(first))
        return fail("model produced out-of-range values") ? 0 : 1;
    if (first.energy <= 0.5f)
        return fail("fixture should produce an active energy value") ? 0 : 1;
    if (first.vocalLikelihood <= 0.0f)
        return fail("fixture should populate vocalLikelihood") ? 0 : 1;

    model.reset();
    const auto afterReset = model.processFrame(frame);
    if (std::abs(first.energy - afterReset.energy) > 0.0001f ||
        std::abs(first.vocalLikelihood - afterReset.vocalLikelihood) > 0.0001f)
        return fail("reset did not make frame inference deterministic") ? 0 : 1;

    const auto repeatedLegacy = model.processFrame(frame);
    if (! afterReset.onsetEvent || ! repeatedLegacy.onsetEvent)
        return fail("legacy artifacts must keep emitting fixed per-frame threshold booleans") ? 0 : 1;

    // The causal profile is dormant unless a v2 dense-target artifact embeds
    // it. Once present, the first crossing is available on the current frame,
    // held scores do not retrigger, a score in the hysteresis band does not
    // rearm, and reset starts a new independent stream.
    strukture::pulsenet::PulseNetNativeModel causalModel;
    if (auto causalResult = causalModel.loadFromJson(makeDenseCausalFixture()); causalResult.failed())
        return fail(causalResult.getErrorMessage()) ? 0 : 1;
    if (! causalModel.usesCausalEventThresholdProfile())
        return fail("dense causal threshold profile was not activated") ? 0 : 1;

    const std::vector<float> onsetHigh { 0.9f, 0.2f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
    const std::vector<float> onsetLow { 0.2f, 0.9f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
    const auto firstCrossing = causalModel.processFrame(onsetHigh);
    if (! firstCrossing.onsetEvent || firstCrossing.onset < 0.7f)
        return fail("causal event was not emitted on its current activation frame") ? 0 : 1;
    if (causalModel.processFrame(onsetHigh).onsetEvent)
        return fail("held causal activation retriggered without release") ? 0 : 1;

    std::vector<float> onsetBand;
    strukture::pulsenet::PulseNetNativeModel probeModel;
    if (auto probeResult = probeModel.loadFromJson(makeDenseCausalFixture(false)); probeResult.failed())
        return fail(probeResult.getErrorMessage()) ? 0 : 1;
    for (int step = 1; step <= 100 && onsetBand.empty(); ++step)
    {
        std::vector<float> candidate { 0.5f + 0.001f * static_cast<float>(step), 0.5f,
                                      0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
        probeModel.reset();
        const auto score = probeModel.processFrame(candidate).onset;
        if (score >= 0.35f && score < 0.7f)
            onsetBand = std::move(candidate);
    }
    if (onsetBand.empty())
        return fail("could not construct a score inside the causal hysteresis band") ? 0 : 1;
    if (causalModel.processFrame(onsetBand).onsetEvent
        || causalModel.processFrame(onsetHigh).onsetEvent)
        return fail("score in the hysteresis band incorrectly rearmed the event gate") ? 0 : 1;
    if (causalModel.processFrame(onsetLow).onsetEvent
        || ! causalModel.processFrame(onsetHigh).onsetEvent)
        return fail("score below the release threshold did not rearm the event gate") ? 0 : 1;
    causalModel.reset();
    if (! causalModel.processFrame(onsetHigh).onsetEvent)
        return fail("reset did not clear causal event state") ? 0 : 1;

    // New calibration reports spell out the v2 state-machine contract, while
    // historical v2 artifacts retain their smaller profile above. Both must
    // produce the same held-score suppression behavior.
    strukture::pulsenet::PulseNetNativeModel normalizedV2Model;
    if (auto normalizedResult = normalizedV2Model.loadFromJson(makeNormalizedThresholdV2Fixture());
        normalizedResult.failed())
        return fail(normalizedResult.getErrorMessage()) ? 0 : 1;
    if (! normalizedV2Model.processFrame(onsetHigh).onsetEvent
        || normalizedV2Model.processFrame(onsetHigh).onsetEvent)
        return fail("normalized causal-threshold-v2 changed stateful event behavior") ? 0 : 1;
    auto tamperedNormalizedV2 = makeNormalizedThresholdV2Fixture();
    tamperedNormalizedV2.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
        ->setProperty("futureLookaheadFrames", 1);
    if (normalizedV2Model.loadFromJson(tamperedNormalizedV2).wasOk()
        || ! isFailClosed(normalizedV2Model, normalizedV2Model.processFrame(onsetHigh)))
        return fail("tampered normalized causal-threshold-v2 did not fail closed") ? 0 : 1;

    const auto causalThresholds = causalModel.eventThresholdsToVar();
    const auto causalProfile = causalModel.eventThresholdProfileToVar();
    auto* causalThresholdObject = causalThresholds.getDynamicObject();
    auto* causalProfileObject = causalProfile.getDynamicObject();
    if (causalThresholdObject == nullptr || causalProfileObject == nullptr
        || std::abs(static_cast<double>(causalThresholdObject->getProperty("onset")) - 0.7) > 1.0e-7
        || causalProfileObject->getProperty("mode").toString()
            != strukture::pulsenet::PulseNetNativeModel::kCausalEventExtractorV2
        || ! static_cast<bool>(causalProfileObject->getProperty("stateful"))
        || static_cast<bool>(causalProfileObject->getProperty("futureFrameLookahead")))
        return fail("causal runtime threshold metadata was not exposed") ? 0 : 1;

    auto exactProfileFixture = makeDenseCausalFixture();
    constexpr double exactActivation = 0.7000000000000001;
    constexpr double exactReleaseRatio = 0.5000000000000001;
    const auto exactProfileValue = JSON::parse(R"json({
        "extractor":"causal_inactive_to_active_threshold_crossing_current_frame_v2",
        "scoreAvailability":"feature_frame_end",
        "futureFrameLookahead":false,
        "thresholdProfileId":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        "releaseRatio":0.5000000000000001,
        "onset":{"activationThreshold":0.7000000000000001},
        "drumsLikelihood":{"activationThreshold":0.7000000000000001}
    })json");
    exactProfileFixture.getDynamicObject()->setProperty(
        "eventThresholdProfile", exactProfileValue);
    auto* exactProfile = exactProfileFixture.getDynamicObject()
        ->getProperty("eventThresholdProfile").getDynamicObject();
    const auto sourceReleaseRatio = static_cast<double>(
        exactProfile->getProperty("releaseRatio"));
    const auto sourceActivation = static_cast<double>(
        exactProfile->getProperty("onset").getDynamicObject()
            ->getProperty("activationThreshold"));
    if (sourceReleaseRatio < exactReleaseRatio
        || sourceReleaseRatio > exactReleaseRatio
        || sourceActivation < exactActivation
        || sourceActivation > exactActivation)
        return fail("exact-double causal test fixture narrowed before model load") ? 0 : 1;
    if (causalModel.loadFromJson(exactProfileFixture).failed())
        return fail("exact-double causal threshold fixture did not load") ? 0 : 1;
    const auto exactPublished = causalModel.eventThresholdProfileToVar();
    auto* exactPublishedObject = exactPublished.getDynamicObject();
    auto* exactOnsetObject = exactPublishedObject != nullptr
        ? exactPublishedObject->getProperty("onset").getDynamicObject()
        : nullptr;
    const auto publishedReleaseRatio = exactPublishedObject != nullptr
        ? static_cast<double>(exactPublishedObject->getProperty("releaseRatio"))
        : -1.0;
    const auto publishedActivation = exactOnsetObject != nullptr
        ? static_cast<double>(exactOnsetObject->getProperty("activationThreshold"))
        : -1.0;
    if (exactOnsetObject == nullptr
        || publishedReleaseRatio < exactReleaseRatio
        || publishedReleaseRatio > exactReleaseRatio
        || publishedActivation < exactActivation
        || publishedActivation > exactActivation)
        return fail("causal runtime narrowed the frozen double threshold profile: release="
                    + String(publishedReleaseRatio, 17) + ", activation="
                    + String(publishedActivation, 17)) ? 0 : 1;

    // causal-frame-v3 uses no event-gate state: equality fires on the current
    // frame, adjacent qualifying frames each fire once, and reset cannot
    // suppress the next qualifying frame. The GRU itself remains stateful.
    strukture::pulsenet::PulseNetNativeModel frameProbe;
    if (auto probeResult = frameProbe.loadFromJson(makeDenseCausalFixture(false)); probeResult.failed())
        return fail(probeResult.getErrorMessage()) ? 0 : 1;
    frameProbe.reset();
    const auto onsetBoundary = static_cast<double>(frameProbe.processFrame(onsetHigh).onset);
    frameProbe.reset();
    const auto drumsBoundary = static_cast<double>(frameProbe.processFrame(onsetLow).drumsLikelihood);
    if (! std::isfinite(onsetBoundary) || ! std::isfinite(drumsBoundary)
        || onsetBoundary <= 0.0 || onsetBoundary >= 1.0
        || drumsBoundary <= 0.0 || drumsBoundary >= 1.0)
        return fail("could not construct exact causal-frame-v3 score boundaries") ? 0 : 1;

    const auto frameV3Fixture = makeDenseFrameV3Fixture(onsetBoundary, drumsBoundary);
    strukture::pulsenet::PulseNetNativeModel frameV3Model;
    if (auto frameResult = frameV3Model.loadFromJson(frameV3Fixture); frameResult.failed())
        return fail(frameResult.getErrorMessage()) ? 0 : 1;
    if (! frameV3Model.usesCausalEventThresholdProfile())
        return fail("causal-frame-v3 threshold profile was not activated") ? 0 : 1;

    const auto frameBoundaryEvent = frameV3Model.processFrame(onsetHigh);
    if (! frameBoundaryEvent.onsetEvent
        || static_cast<double>(frameBoundaryEvent.onset) < onsetBoundary
        || static_cast<double>(frameBoundaryEvent.onset) > onsetBoundary)
        return fail("causal-frame-v3 did not emit at the exact activation boundary") ? 0 : 1;
    if (! frameV3Model.processFrame(onsetHigh).onsetEvent)
        return fail("causal-frame-v3 suppressed an adjacent qualifying onset frame") ? 0 : 1;
    frameV3Model.reset();
    if (! frameV3Model.processFrame(onsetHigh).onsetEvent)
        return fail("reset changed causal-frame-v3 stateless onset decisions") ? 0 : 1;
    frameV3Model.reset();
    if (! frameV3Model.processFrame(onsetLow).drumsEvent
        || ! frameV3Model.processFrame(onsetLow).drumsEvent)
        return fail("causal-frame-v3 suppressed adjacent qualifying drums frames") ? 0 : 1;

    const auto aboveOnsetBoundary = std::nextafter(onsetBoundary, 1.0);
    strukture::pulsenet::PulseNetNativeModel aboveBoundaryModel;
    if (aboveBoundaryModel.loadFromJson(
            makeDenseFrameV3Fixture(aboveOnsetBoundary, drumsBoundary)).failed())
        return fail("causal-frame-v3 above-boundary fixture did not load") ? 0 : 1;
    if (aboveBoundaryModel.processFrame(onsetHigh).onsetEvent)
        return fail("causal-frame-v3 emitted below its activation threshold") ? 0 : 1;

    const auto frameProfile = frameV3Model.eventThresholdProfileToVar();
    auto* frameProfileObject = frameProfile.getDynamicObject();
    auto* frameOnsetObject = frameProfileObject != nullptr
        ? frameProfileObject->getProperty("onset").getDynamicObject()
        : nullptr;
    if (frameProfileObject == nullptr || frameOnsetObject == nullptr
        || frameProfileObject->getProperty("mode").toString()
            != strukture::pulsenet::PulseNetNativeModel::kCausalFrameEventExtractionV3
        || frameProfileObject->getProperty("eventExtraction").toString()
            != strukture::pulsenet::PulseNetNativeModel::kCausalFrameEventExtractionV3
        || frameProfileObject->getProperty("extractor").toString()
            != strukture::pulsenet::PulseNetNativeModel::kCausalFrameEventExtractorV3
        || frameProfileObject->getProperty("candidateRule").toString()
            != strukture::pulsenet::PulseNetNativeModel::kCausalFrameCandidateRuleV3
        || frameProfileObject->getProperty("scoreAvailability").toString()
            != "feature_frame_end"
        || static_cast<int>(frameProfileObject->getProperty("maximumEventsPerFramePerHead")) != 1
        || static_cast<int>(frameProfileObject->getProperty("futureLookaheadFrames")) != 0
        || static_cast<int>(frameProfileObject->getProperty("refractoryFrames")) != 0
        || static_cast<double>(frameProfileObject->getProperty("releaseRatio")) != 1.0
        || static_cast<bool>(frameProfileObject->getProperty("releaseThresholdUsed"))
        || frameProfileObject->getProperty("rearmPolicy").toString() != "stateless_each_frame"
        || static_cast<bool>(frameProfileObject->getProperty("stateful"))
        || static_cast<double>(frameOnsetObject->getProperty("activationThreshold")) < onsetBoundary
        || static_cast<double>(frameOnsetObject->getProperty("activationThreshold")) > onsetBoundary)
        return fail("causal-frame-v3 runtime metadata did not expose the frozen contract") ? 0 : 1;

    const auto expectFrameV3MutationRejected = [&] (const Identifier& key, const var& badValue)
    {
        strukture::pulsenet::PulseNetNativeModel rejected;
        if (rejected.loadFromJson(frameV3Fixture).failed())
            return false;
        auto tampered = makeDenseFrameV3Fixture(onsetBoundary, drumsBoundary);
        tampered.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
            ->setProperty(key, badValue);
        return rejected.loadFromJson(tampered).failed()
            && isFailClosed(rejected, rejected.processFrame(onsetHigh));
    };
    if (! expectFrameV3MutationRejected("eventExtraction", "causal-frame-v4")
        || ! expectFrameV3MutationRejected("extractor", "wrong")
        || ! expectFrameV3MutationRejected("candidateRule", "wrong")
        || ! expectFrameV3MutationRejected("scoreAvailability", "future")
        || ! expectFrameV3MutationRejected("maximumEventsPerFramePerHead", 2)
        || ! expectFrameV3MutationRejected("futureLookaheadFrames", 1)
        || ! expectFrameV3MutationRejected("refractoryFrames", 1)
        || ! expectFrameV3MutationRejected("releaseRatio", 0.999)
        || ! expectFrameV3MutationRejected("releaseThresholdUsed", true)
        || ! expectFrameV3MutationRejected("rearmPolicy", "release_then_rearm")
        || ! expectFrameV3MutationRejected("selectionAlgorithm", "wrong")
        || ! expectFrameV3MutationRejected("fixedThresholdMatchingAlgorithm", "wrong")
        || ! expectFrameV3MutationRejected("robustFoldAssignmentAlgorithm", "wrong")
        || ! expectFrameV3MutationRejected("robustFoldAssignmentSha256", String::repeatedString("b", 64))
        || ! expectFrameV3MutationRejected("robustFoldCount", 6)
        || ! expectFrameV3MutationRejected("robustGroupCount", 76)
        || ! expectFrameV3MutationRejected("selectionMinimumPrecision", 0.80)
        || ! expectFrameV3MutationRejected("selectionMinimumRecall", 0.60)
        || ! expectFrameV3MutationRejected("thresholdStep", 0.0)
        || ! expectFrameV3MutationRejected("primaryToleranceMs", 99.0)
        || ! expectFrameV3MutationRejected("robustNeighborPlateauRequired", false))
        return fail("tampered causal-frame-v3 contract did not fail closed") ? 0 : 1;

    auto badProfileFrameContract = makeDenseFrameV3Fixture(onsetBoundary, drumsBoundary);
    badProfileFrameContract.getDynamicObject()
        ->getProperty("eventThresholdProfile").getDynamicObject()
        ->getProperty("featureFrameContract").getDynamicObject()
        ->setProperty("boundaryRule", "fixed_width_3200_samples");
    if (frameV3Model.loadFromJson(badProfileFrameContract).wasOk()
        || ! isFailClosed(frameV3Model, frameV3Model.processFrame(onsetHigh)))
        return fail("tampered causal-frame-v3 profile frame contract did not fail closed") ? 0 : 1;

    auto badTrainingFrameContract = makeDenseFrameV3Fixture(onsetBoundary, drumsBoundary);
    badTrainingFrameContract.getDynamicObject()
        ->getProperty("trainingContracts").getDynamicObject()
        ->getProperty("featureFrames").getDynamicObject()
        ->setProperty("includeFinalPartial", false);
    if (frameV3Model.loadFromJson(badTrainingFrameContract).wasOk()
        || ! isFailClosed(frameV3Model, frameV3Model.processFrame(onsetHigh)))
        return fail("tampered causal-frame-v3 training frame contract did not fail closed") ? 0 : 1;

    const auto expectFrameV3EvidenceMutationRejected = [&] (auto mutate)
    {
        auto tampered = makeDenseFrameV3Fixture(onsetBoundary, drumsBoundary);
        mutate(tampered);
        return frameV3Model.loadFromJson(tampered).failed()
            && isFailClosed(frameV3Model, frameV3Model.processFrame(onsetHigh));
    };
    if (! expectFrameV3EvidenceMutationRejected([] (var& artifact) {
            artifact.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
                ->getProperty("onset").getDynamicObject()
                ->getProperty("validationCounts").getDynamicObject()
                ->setProperty("precision", 0.99);
        })
        || ! expectFrameV3EvidenceMutationRejected([] (var& artifact) {
            artifact.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
                ->getProperty("drumsLikelihood").getDynamicObject()
                ->getProperty("robustValidation").getDynamicObject()
                ->setProperty("minimumFoldPrecision", 0.79);
        })
        || ! expectFrameV3EvidenceMutationRejected([] (var& artifact) {
            auto* neighbors = artifact.getDynamicObject()
                ->getProperty("eventThresholdProfile").getDynamicObject()
                ->getProperty("onset").getDynamicObject()
                ->getProperty("robustValidation").getDynamicObject()
                ->getProperty("neighborThresholds").getArray();
            neighbors->set(0, 0.123);
        })
        || ! expectFrameV3EvidenceMutationRejected([] (var& artifact) {
            artifact.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
                ->getProperty("onset").getDynamicObject()
                ->getProperty("robustValidation").getDynamicObject()
                ->setProperty("robustMargin", 0.11);
        }))
        return fail("tampered causal-frame-v3 validation evidence did not fail closed") ? 0 : 1;

    auto endpointPlateau = makeDenseFrameV3Fixture(1.0, drumsBoundary);
    if (frameV3Model.loadFromJson(endpointPlateau).wasOk()
        || ! isFailClosed(frameV3Model, frameV3Model.processFrame(onsetHigh)))
        return fail("causal-frame-v3 endpoint passed with only one grid neighbor") ? 0 : 1;

    for (const auto& invalidEventExtraction : { var(), var(0) })
    {
        auto invalidExplicitExtraction = makeDenseCausalFixture();
        invalidExplicitExtraction.getDynamicObject()
            ->getProperty("eventThresholdProfile").getDynamicObject()
            ->setProperty("eventExtraction", invalidEventExtraction);
        if (causalModel.loadFromJson(invalidExplicitExtraction).wasOk()
            || ! isFailClosed(causalModel, causalModel.processFrame(onsetHigh)))
            return fail("explicit non-string eventExtraction was accepted as omitted legacy v2") ? 0 : 1;
    }

    auto missingFrameField = makeDenseFrameV3Fixture(onsetBoundary, drumsBoundary);
    missingFrameField.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
        ->removeProperty("candidateRule");
    if (frameV3Model.loadFromJson(missingFrameField).wasOk()
        || ! isFailClosed(frameV3Model, frameV3Model.processFrame(onsetHigh)))
        return fail("missing causal-frame-v3 contract field did not fail closed") ? 0 : 1;

    auto invalidProfile = makeDenseCausalFixture();
    invalidProfile.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
        ->setProperty("futureFrameLookahead", true);
    if (causalModel.loadFromJson(invalidProfile).wasOk())
        return fail("future-looking event threshold profile should fail closed") ? 0 : 1;
    if (! isFailClosed(causalModel, causalModel.processFrame(onsetHigh)))
        return fail("invalid event threshold profile did not clear prior model state") ? 0 : 1;

    auto invalidContract = makeDenseCausalFixture();
    invalidContract.getDynamicObject()->getProperty("trainingContracts").getDynamicObject()
        ->getProperty("targets").getDynamicObject()->setProperty("segmentStrategy", "legacy");
    if (causalModel.loadFromJson(invalidContract).wasOk())
        return fail("causal threshold profile without dense targets should fail") ? 0 : 1;

    auto invalidRatio = makeDenseCausalFixture();
    invalidRatio.getDynamicObject()->getProperty("eventThresholdProfile").getDynamicObject()
        ->setProperty("releaseRatio", 0.0);
    if (causalModel.loadFromJson(invalidRatio).wasOk())
        return fail("invalid causal releaseRatio should fail") ? 0 : 1;

    auto calibratedFixture = makeFixture();
    calibratedFixture.getDynamicObject()->setProperty("outputCalibration", var(outputCalibration().get()));
    strukture::pulsenet::PulseNetNativeModel calibratedModel;
    if (auto calibrationResult = calibratedModel.loadFromJson(calibratedFixture); calibrationResult.failed())
        return fail(calibrationResult.getErrorMessage()) ? 0 : 1;
    const auto calibrated = calibratedModel.processFrame(frame);
    if (std::abs(calibrated.mid - std::min(1.0f, first.mid * 2.0f)) > 0.0001f)
        return fail("mid affine output calibration was not applied") ? 0 : 1;
    if (std::abs(calibrated.onset - first.onset) > 0.000001f
        || std::abs(calibrated.drumsLikelihood - first.drumsLikelihood) > 0.000001f)
        return fail("continuous calibration changed raw GRU event confidence") ? 0 : 1;
    if (calibrated.onsetEvent != EventContract::onsetActive(first.onset)
        || calibrated.drumsEvent != EventContract::drumsActive(first.drumsLikelihood))
        return fail("continuous calibration changed the .45/.55 event decisions") ? 0 : 1;
    if (std::abs(calibrated.onsetEnvelope - 0.25f) > 0.0001f
        || std::abs(calibrated.drumsEnvelope - 0.30f) > 0.0001f)
        return fail("continuous feature envelopes were not applied") ? 0 : 1;

    // Equality at every frame proves ranking is unchanged, not merely the
    // first threshold decision. Both models receive the same state sequence.
    const std::vector<std::vector<float>> rankingFrames {
        { 0.05f, 0.90f, 0.10f, 0.20f, 0.70f, 0.02f },
        { 0.80f, 0.10f, 0.60f, 0.30f, 0.05f, 0.40f },
        { 0.20f, 0.30f, 0.40f, 0.90f, 0.50f, 0.10f },
    };
    model.reset();
    calibratedModel.reset();
    for (const auto& rankingFrame : rankingFrames)
    {
        const auto raw = model.processFrame(rankingFrame);
        const auto adapted = calibratedModel.processFrame(rankingFrame);
        if (std::abs(raw.onset - adapted.onset) > 0.000001f
            || std::abs(raw.drumsLikelihood - adapted.drumsLikelihood) > 0.000001f
            || adapted.onsetEvent != EventContract::onsetActive(adapted.onset)
            || adapted.drumsEvent != EventContract::drumsActive(adapted.drumsLikelihood))
            return fail("continuous envelopes changed raw event ranking") ? 0 : 1;
    }

    auto malformedCalibration = makeFixture();
    auto malformed = outputCalibration();
    malformed->setProperty("featureNames", var(strings({ "wrong" })));
    malformedCalibration.getDynamicObject()->setProperty("outputCalibration", var(malformed.get()));
    if (calibratedModel.loadFromJson(malformedCalibration).wasOk())
        return fail("mismatched calibration feature order should fail") ? 0 : 1;

    auto asVar = first.toVar();
    auto* obj = asVar.getDynamicObject();
    if (obj == nullptr || ! obj->hasProperty("vocalLikelihood") || ! obj->hasProperty("tempoConfidence")
        || ! obj->hasProperty("onsetEvent") || ! obj->hasProperty("drumsEvent")
        || ! obj->hasProperty("onsetEnvelope") || ! obj->hasProperty("drumsEnvelope"))
        return fail("PulseNetValues did not convert to expected var object") ? 0 : 1;
    if (! obj->getProperty("onsetEvent").isBool() || ! obj->getProperty("drumsEvent").isBool())
        return fail("PulseNet event outputs must serialize as thresholded booleans") ? 0 : 1;

    auto bad = makeFixture();
    bad.getDynamicObject()->setProperty("schema", "wrong.schema");
    if (model.loadFromJson(makeFixture()).failed())
        return fail("could not prime valid model before invalid JSON replacement") ? 0 : 1;
    if (model.loadFromJson(bad).wasOk())
        return fail("wrong schema should fail") ? 0 : 1;
    if (! isFailClosed(model, model.processFrame(frame)))
        return fail("invalid JSON replacement must clear all prior model state and inference") ? 0 : 1;

    auto badValueOrder = makeFixture();
    badValueOrder.getDynamicObject()->setProperty("valueNames", var(strings({
        "mid", "low", "high", "energy", "onset",
        "bassLikelihood", "drumsLikelihood", "vocalLikelihood", "otherLikelihood", "tempoConfidence"
    })));
    if (model.loadFromJson(badValueOrder).wasOk())
        return fail("non-canonical value order should fail") ? 0 : 1;

    auto badFeatureOrder = makeFixture();
    badFeatureOrder.getDynamicObject()->setProperty(
        "featureNames", var(strings({ "lowBand", "rms", "midBand", "highBand", "derivative", "zeroCrossing" })));
    if (model.loadFromJson(badFeatureOrder).wasOk())
        return fail("non-canonical feature order should fail") ? 0 : 1;

    auto emptyIdentity = makeFixture();
    emptyIdentity.getDynamicObject()->setProperty("modelId", "");
    if (model.loadFromJson(emptyIdentity).wasOk())
        return fail("empty model identity should fail") ? 0 : 1;

    auto stringDimension = makeFixture();
    stringDimension.getDynamicObject()->setProperty("inputDim", "6");
    if (model.loadFromJson(stringDimension).wasOk())
        return fail("string-coerced dimensions should fail") ? 0 : 1;

    auto badEpsilon = makeFixture();
    badEpsilon.getDynamicObject()->getProperty("layerNorm").getDynamicObject()->setProperty("eps", 0.0);
    if (model.loadFromJson(badEpsilon).wasOk())
        return fail("non-positive LayerNorm epsilon should fail") ? 0 : 1;

    auto nonFinite = makeFixture();
    auto* nonFiniteWeights = nonFinite.getDynamicObject()
        ->getProperty("inputLinear").getDynamicObject()->getProperty("weight").getArray();
    nonFiniteWeights->set(0, std::numeric_limits<double>::quiet_NaN());
    if (model.loadFromJson(nonFinite).wasOk())
        return fail("non-finite model weights should fail") ? 0 : 1;

    auto stringWeight = makeFixture();
    auto* stringWeights = stringWeight.getDynamicObject()
        ->getProperty("inputLinear").getDynamicObject()->getProperty("weight").getArray();
    stringWeights->set(0, "1.0");
    if (model.loadFromJson(stringWeight).wasOk())
        return fail("string-coerced model weights should fail") ? 0 : 1;

    auto finiteOverflowWeight = makeFixture();
    auto* overflowWeights = finiteOverflowWeight.getDynamicObject()
        ->getProperty("inputLinear").getDynamicObject()->getProperty("weight").getArray();
    overflowWeights->set(0, static_cast<double>(std::numeric_limits<float>::max()) / 2.0);
    if (model.loadFromJson(finiteOverflowWeight).wasOk())
        return fail("finite weights capable of overflowing inference should fail") ? 0 : 1;

    auto hugeDimensions = makeFixture();
    hugeDimensions.getDynamicObject()->getProperty("inputLinear").getDynamicObject()
        ->setProperty("rows", std::numeric_limits<int>::max());
    if (model.loadFromJson(hugeDimensions).wasOk())
        return fail("overflow-sized tensor dimensions should fail") ? 0 : 1;

    auto stringCalibrationScalar = makeFixture();
    auto badScalarCalibration = outputCalibration();
    badScalarCalibration->getProperty("onset").getDynamicObject()->setProperty("scale", "1.0");
    stringCalibrationScalar.getDynamicObject()->setProperty("outputCalibration", var(badScalarCalibration.get()));
    if (model.loadFromJson(stringCalibrationScalar).wasOk())
        return fail("string-coerced calibration scalars should fail") ? 0 : 1;

    const auto fileTestDir = File::getSpecialLocation(File::tempDirectory)
        .getNonexistentChildFile("strukture-pulsenet-file-load", {}, false);
    if (! fileTestDir.createDirectory())
        return fail("could not create native artifact file-load test directory") ? 0 : 1;
    const auto validFile = fileTestDir.getChildFile("valid.json");
    if (! validFile.replaceWithText(JSON::toString(makeFixture(), true)))
        return fail("could not write valid native artifact fixture") ? 0 : 1;

    const auto expectRejectedFileReplacement = [&] (const File& rejectedFile, const String& description)
    {
        if (model.loadFromFile(validFile).failed() || ! model.isLoaded())
            return fail("could not prime valid model before " + description);
        if (model.loadFromFile(rejectedFile).wasOk())
            return fail(description + " should fail");
        if (! isFailClosed(model, model.processFrame(frame)))
            return fail(description + " must clear all prior model state and inference");
        return true;
    };

    const auto missingFile = fileTestDir.getChildFile("missing.json");
    if (! expectRejectedFileReplacement(missingFile, "missing native artifact replacement"))
        return 1;

    const auto hugeFile = fileTestDir.getChildFile("oversized.json");
    {
        FileOutputStream stream(hugeFile);
        stream.setPosition(17ll * 1024ll * 1024ll);
        stream.writeByte(0);
    }
    if (hugeFile.getSize() <= 16ll * 1024ll * 1024ll)
        return fail("could not write oversized native artifact fixture") ? 0 : 1;
    if (! expectRejectedFileReplacement(hugeFile, "oversized native artifact replacement"))
        return 1;

    const auto malformedFile = fileTestDir.getChildFile("malformed.json");
    if (! malformedFile.replaceWithText("{ this is not valid JSON"))
        return fail("could not write unparseable native artifact fixture") ? 0 : 1;
    if (! expectRejectedFileReplacement(malformedFile, "unparseable native artifact replacement"))
        return 1;

    const auto invalidFile = fileTestDir.getChildFile("invalid.json");
    if (! invalidFile.replaceWithText(JSON::toString(bad, true)))
        return fail("could not write invalid native artifact fixture") ? 0 : 1;
    if (! expectRejectedFileReplacement(invalidFile, "invalid native artifact replacement"))
        return 1;

    fileTestDir.deleteRecursively();

    std::cout << "PASS pulsenet native model\n";
    return 0;
}
