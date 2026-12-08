#include "../src/analysis/SectionNetFeatures.h"
#include "../src/analysis/SectionNetNativeModel.h"
#include "SectionNetEvidenceIdentity.h"

#include <juce_core/juce_core.h>

#include <algorithm>
#include <cmath>
#include <iostream>
#include <limits>

namespace
{
juce::var property(const juce::var& value, const char* key)
{
    if (auto* object = value.getDynamicObject())
        return object->getProperty(key);
    return {};
}

std::vector<double> doubles(const juce::var& value)
{
    std::vector<double> out;
    if (auto* array = value.getArray())
    {
        out.reserve(static_cast<size_t>(array->size()));
        for (const auto& item : *array)
            out.push_back(static_cast<double>(item));
    }
    return out;
}

std::vector<std::vector<float>> matrix(const juce::var& value)
{
    std::vector<std::vector<float>> out;
    if (auto* rows = value.getArray())
    {
        out.reserve(static_cast<size_t>(rows->size()));
        for (const auto& row : *rows)
        {
            std::vector<float> values;
            if (auto* columns = row.getArray())
            {
                values.reserve(static_cast<size_t>(columns->size()));
                for (const auto& item : *columns)
                    values.push_back(static_cast<float>(item));
            }
            out.push_back(std::move(values));
        }
    }
    return out;
}

double maxDelta(const std::vector<float>& actual, const std::vector<double>& expected)
{
    if (actual.size() != expected.size())
        return std::numeric_limits<double>::infinity();
    double maximum = 0.0;
    for (size_t index = 0; index < actual.size(); ++index)
        maximum = std::max(maximum, std::abs(static_cast<double>(actual[index]) - expected[index]));
    return maximum;
}

double maxMatrixDelta(const std::vector<std::vector<float>>& actual,
                      const std::vector<std::vector<float>>& expected)
{
    if (actual.size() != expected.size())
        return std::numeric_limits<double>::infinity();
    double maximum = 0.0;
    for (size_t row = 0; row < actual.size(); ++row)
    {
        if (actual[row].size() != expected[row].size())
            return std::numeric_limits<double>::infinity();
        for (size_t column = 0; column < actual[row].size(); ++column)
            maximum = std::max(maximum,
                               std::abs(static_cast<double>(actual[row][column]) - expected[row][column]));
    }
    return maximum;
}

bool fail(const juce::String& message)
{
    std::cerr << "FAIL: " << message << "\n";
    return false;
}
} // namespace

int main()
{
    const auto reference = juce::JSON::parse(sectionNetEvidenceParityReferenceFile());
    if (! reference.isObject()) return fail("parity reference is unreadable") ? 0 : 1;
    if (property(reference, "schema").toString() != "strukture.sectionnet.native_runtime_reference.v1")
        return fail("parity reference schema mismatch") ? 0 : 1;
    const auto modelMetadata = property(reference, "model");
    if (property(modelMetadata, "sha256").toString() != STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256)
        return fail("parity reference does not match the configured evidence model") ? 0 : 1;

    const auto fixture = property(reference, "fixture");
    const auto beats = doubles(property(fixture, "beats"));
    const auto baseFeatures = matrix(property(fixture, "baseFeatures"));
    const double durationSec = static_cast<double>(property(fixture, "durationSec"));
    const int beatsPerBar = static_cast<int>(property(fixture, "beatsPerBar"));
    std::vector<strukture::sectionnet::RealtimeFeatureFrame> realtime;
    if (auto* rows = property(fixture, "realtimeFrames").getArray())
    {
        realtime.reserve(static_cast<size_t>(rows->size()));
        for (const auto& row : *rows)
        {
            strukture::sectionnet::RealtimeFeatureFrame frame;
            frame.timeSec = static_cast<double>(property(row, "timeSec"));
            frame.rms = static_cast<double>(property(row, "rms"));
            frame.derivative = static_cast<double>(property(row, "derivative"));
            frame.spectralFlux = static_cast<double>(property(row, "spectralFlux"));
            realtime.push_back(frame);
        }
    }

    std::vector<std::vector<float>> nativeFeatures;
    auto result = strukture::sectionnet::SectionNetFeatureBuilder::deriveV2(
        baseFeatures, beats, durationSec, beatsPerBar, realtime, nativeFeatures);
    if (result.failed()) return fail(result.getErrorMessage()) ? 0 : 1;

    const auto expected = property(reference, "expected");
    const auto expectedFeatures = matrix(property(expected, "features"));
    const double featureDelta = maxMatrixDelta(nativeFeatures, expectedFeatures);
    // Both exporters quantize v2 records to six decimals. A float32 parse can
    // land one ULP either side of that quantized value, so the fail gate allows
    // one micro-unit plus float representation noise, but not a second step.
    constexpr double kFeatureTolerance = 1.1e-6;
    if (featureDelta > kFeatureTolerance)
        return fail("feature parity exceeded tolerance: " + juce::String(featureDelta, 12)) ? 0 : 1;

    strukture::sectionnet::SectionNetNativeModel model;
    result = model.loadFromFile(sectionNetEvidenceModelFile());
    if (result.failed()) return fail(result.getErrorMessage()) ? 0 : 1;
    if (model.getSourceSha256() != STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256)
        return fail("loaded model does not match the configured evidence identity") ? 0 : 1;
    strukture::sectionnet::SectionNetInference inference;
    result = model.infer(nativeFeatures, beats, durationSec, inference);
    if (result.failed()) return fail(result.getErrorMessage()) ? 0 : 1;

    const double boundaryLogitDelta = maxDelta(inference.boundaryLogits, doubles(property(expected, "boundaryLogits")));
    const double boundaryProbabilityDelta = maxDelta(inference.boundaryProbabilities,
                                                       doubles(property(expected, "boundaryProbabilities")));
    const double classLogitDelta = maxMatrixDelta(inference.classLogits, matrix(property(expected, "classLogits")));
    const double classProbabilityDelta = maxMatrixDelta(inference.classProbabilities,
                                                         matrix(property(expected, "classProbabilities")));
    constexpr double kLogitTolerance = 1.0e-4;
    constexpr double kProbabilityTolerance = 2.0e-5;
    if (boundaryLogitDelta > kLogitTolerance || classLogitDelta > kLogitTolerance)
        return fail("logit parity exceeded tolerance") ? 0 : 1;
    if (boundaryProbabilityDelta > kProbabilityTolerance || classProbabilityDelta > kProbabilityTolerance)
        return fail("probability parity exceeded tolerance") ? 0 : 1;

    const auto expectedBoundaries = doubles(property(expected, "decodedBoundaries"));
    if (inference.decodedBoundaries != expectedBoundaries)
        return fail("decoded boundary parity mismatch") ? 0 : 1;

    std::cout
        << "PASS sectionnet runtime parity"
        << " featureMaxDelta=" << featureDelta
        << " boundaryLogitMaxDelta=" << boundaryLogitDelta
        << " classLogitMaxDelta=" << classLogitDelta
        << " boundaryProbabilityMaxDelta=" << boundaryProbabilityDelta
        << " classProbabilityMaxDelta=" << classProbabilityDelta
        << " decodedBoundaries=" << inference.decodedBoundaries.size()
        << "\n";
    printSectionNetEvidenceIdentity();
    return 0;
}
