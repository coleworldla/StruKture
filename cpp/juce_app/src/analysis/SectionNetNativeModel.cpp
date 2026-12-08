#include "SectionNetNativeModel.h"

#include "SectionNetFeatures.h"

#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <utility>

namespace strukture::sectionnet
{
namespace
{
juce::DynamicObject::Ptr makeObj(std::initializer_list<std::pair<juce::Identifier, juce::var>> props)
{
    auto object = new juce::DynamicObject();
    for (const auto& item : props)
        object->setProperty(item.first, item.second);
    return object;
}

juce::Array<juce::var> floatArray(const std::vector<float>& values)
{
    juce::Array<juce::var> out;
    out.ensureStorageAllocated(static_cast<int>(values.size()));
    for (const auto value : values)
        out.add(static_cast<double>(value));
    return out;
}

juce::Array<juce::var> doubleArray(const std::vector<double>& values)
{
    juce::Array<juce::var> out;
    out.ensureStorageAllocated(static_cast<int>(values.size()));
    for (const auto value : values)
        out.add(value);
    return out;
}

bool finite(float value)
{
    return std::isfinite(static_cast<double>(value));
}

bool allFinite(const std::vector<float>& values)
{
    return std::all_of(values.begin(), values.end(), [](float value) { return finite(value); });
}

bool allFinite(const std::vector<std::vector<float>>& values)
{
    return std::all_of(values.begin(), values.end(), [](const auto& row) { return allFinite(row); });
}

int plannedSectionCount(double durationSec)
{
    if (durationSec < 30.0) return 2;
    if (durationSec < 240.0) return 3;
    if (durationSec < 420.0) return 4;
    if (durationSec < 600.0) return 5;
    return 6;
}

std::vector<double> targetFractions(int sectionCount)
{
    if (sectionCount <= 2) return { 0.0, 0.5, 1.0 };
    if (sectionCount <= 3) return { 0.0, 0.12, 0.68, 1.0 };
    if (sectionCount == 4) return { 0.0, 0.10, 0.38, 0.72, 1.0 };
    if (sectionCount == 5) return { 0.0, 0.08, 0.28, 0.50, 0.75, 1.0 };
    return { 0.0, 0.07, 0.24, 0.43, 0.62, 0.84, 1.0 };
}

double roundMillis(double value)
{
    return std::round(value * 1000.0) / 1000.0;
}
} // namespace

juce::var SectionNetInference::toVar(const juce::String& modelId,
                                     const juce::String& modelVersion,
                                     const juce::String& runtimeStatus,
                                     const juce::String& modelPath,
                                     const juce::String& modelSha256) const
{
    juce::Array<juce::var> classLogitRows;
    juce::Array<juce::var> classProbabilityRows;
    juce::Array<juce::var> classIndexRows;
    for (const auto& row : classLogits)
        classLogitRows.add(floatArray(row));
    for (const auto& row : classProbabilities)
        classProbabilityRows.add(floatArray(row));
    for (const auto value : classIndices)
        classIndexRows.add(value);

    juce::Array<juce::var> sectionRows;
    for (const auto& section : sections)
    {
        sectionRows.add(juce::var(makeObj({
            { "startSec", section.startSec },
            { "endSec", section.endSec },
            { "classIndex", section.classIndex },
            { "className", section.className },
            { "confidence", section.confidence },
        }).get()));
    }

    return juce::var(makeObj({
        { "schema", "strukture.sectionnet.runtime_result.v1" },
        { "status", runtimeStatus },
        { "active", runtimeStatus == SectionNetNativeModel::kIntegratedStatus },
        { "source", "sectionnet_native_v2" },
        { "markerSource", "native_sections" },
        { "modelId", modelId },
        { "modelVersion", modelVersion },
        { "modelPath", modelPath },
        { "modelSha256", modelSha256 },
        { "decoder", "fraction_argmax" },
        { "decoderScoreSource", "transient" },
        { "boundaryLogits", floatArray(boundaryLogits) },
        { "boundaryProbabilities", floatArray(boundaryProbabilities) },
        { "classLogits", classLogitRows },
        { "classProbabilities", classProbabilityRows },
        { "classIndices", classIndexRows },
        { "boundaries", doubleArray(decodedBoundaries) },
        { "sections", sectionRows },
    }).get());
}

juce::Result SectionNetNativeModel::loadFromFile(const juce::File& artifactFile)
{
    resetState();

    juce::FileInputStream input(artifactFile);
    if (! input.openedOk())
        return juce::Result::fail("SectionNet model could not be opened: " + artifactFile.getFullPathName());
    juce::MemoryBlock snapshot;
    constexpr size_t kMaximumArtifactBytes = 32u * 1024u * 1024u;
    input.readIntoMemoryBlock(snapshot, static_cast<juce::int64>(kMaximumArtifactBytes + 1u));
    if (snapshot.getSize() == 0 || snapshot.getSize() > kMaximumArtifactBytes)
        return juce::Result::fail("SectionNet model size is invalid");
    if (std::memchr(snapshot.getData(), 0, snapshot.getSize()) != nullptr)
        return juce::Result::fail("SectionNet model contains an embedded null byte");

    const auto text = juce::String::fromUTF8(static_cast<const char*>(snapshot.getData()),
                                             static_cast<int>(snapshot.getSize()));
    const auto parsed = juce::JSON::parse(text);
    if (! parsed.isObject())
        return juce::Result::fail("SectionNet model is not valid JSON");
    const auto result = loadFromJson(parsed);
    if (result.wasOk())
    {
        sourcePath = artifactFile.getFullPathName();
        juce::SHA256 digest(snapshot);
        sourceSha256 = digest.toHexString();
    }
    return result;
}

juce::Result SectionNetNativeModel::loadFromJson(const juce::var& artifact)
{
    resetState();
    SectionNetNativeModel candidate;
    const auto result = candidate.loadValidatedJson(artifact);
    if (result.failed())
        return result;
    *this = std::move(candidate);
    return juce::Result::ok();
}

juce::Result SectionNetNativeModel::loadValidatedJson(const juce::var& artifact)
{
    if (! artifact.isObject())
        return juce::Result::fail("SectionNet artifact must be a JSON object");
    if (stringProperty(artifact, "schema") != kSchema)
        return juce::Result::fail("SectionNet schema must be strukture.sectionnet.native_model.v2");
    if (stringProperty(artifact, "artifactFormat") != kArtifactFormat)
        return juce::Result::fail("SectionNet artifactFormat must be native_bigru_json");
    if (! static_cast<bool>(property(artifact, "weightsEmbedded")))
        return juce::Result::fail("SectionNet artifact does not contain embedded weights");

    inputDim = intProperty(artifact, "inputDim");
    hiddenDim = intProperty(artifact, "hiddenDim");
    classCount = intProperty(artifact, "classCount");
    if (inputDim != kInputDim || hiddenDim <= 0 || hiddenDim > 1024 || classCount != kClassCount)
        return juce::Result::fail("SectionNet input/hidden/class dimensions are unsupported");

    modelId = stringProperty(artifact, "modelId");
    modelVersion = stringProperty(artifact, "modelVersion");
    runtimeStatus = stringProperty(artifact, "runtimeStatus");
    if (modelId != kModelId)
        return juce::Result::fail("SectionNet modelId must be strukture_sectionnet");
    if (modelVersion.trim().isEmpty() || modelVersion.length() > 128)
        return juce::Result::fail("SectionNet modelVersion must be a non-empty bounded identifier");
    if (stringProperty(artifact, "recordSchemaVersion") != kRecordSchema)
        return juce::Result::fail("SectionNet recordSchemaVersion must be strukture.sectionnet.beat_records.v2");
    if (runtimeStatus != kIntegratedStatus)
        return juce::Result::fail("SectionNet runtimeStatus must be integrated");
    if (stringProperty(artifact, "promotionNote").containsIgnoreCase("DO NOT SHIP"))
        return juce::Result::fail("SectionNet artifact is explicitly marked DO NOT SHIP");
    featureNames = readStrings(property(artifact, "featureNames"));
    sectionClasses = readStrings(property(artifact, "sectionClasses"));
    if (featureNames.size() != static_cast<size_t>(inputDim))
        return juce::Result::fail("SectionNet featureNames length does not match inputDim");
    for (int index = 0; index < inputDim; ++index)
        if (featureNames[static_cast<size_t>(index)] != SectionNetFeatureBuilder::featureNames()[static_cast<size_t>(index)])
            return juce::Result::fail("SectionNet featureNames do not match the native feature builder");
    const std::vector<juce::String> expectedClasses {
        "intro", "verse", "chorus", "bridge", "outro", "instrumental",
    };
    if (sectionClasses != expectedClasses)
        return juce::Result::fail("SectionNet sectionClasses must match the native class order");

    const auto config = property(artifact, "config");
    if (! config.isObject()
        || stringProperty(config, "decoder") != "fraction_argmax"
        || stringProperty(config, "decoderScoreSource") != "transient"
        || readStrings(property(config, "featureNames")) != featureNames
        || readStrings(property(config, "sectionClasses")) != expectedClasses)
        return juce::Result::fail("SectionNet v2 requires fraction_argmax with transient evidence");

    if (auto result = readLayerNorm(property(artifact, "inputNorm"), inputDim, inputNorm); result.failed())
        return result;
    const auto encoder = property(artifact, "encoder");
    if (! encoder.isObject()
        || stringProperty(encoder, "type") != "bigru"
        || ! static_cast<bool>(property(encoder, "batchFirst"))
        || ! static_cast<bool>(property(encoder, "bidirectional"))
        || intProperty(encoder, "hiddenDim") != hiddenDim)
        return juce::Result::fail("SectionNet encoder must be a batch-first bidirectional GRU");
    const auto gateOrder = readStrings(property(encoder, "gateOrder"));
    if (gateOrder != std::vector<juce::String>({ "reset", "update", "new" }))
        return juce::Result::fail("SectionNet GRU gate order must be reset/update/new");
    if (auto result = readGruDirection(property(encoder, "forward"), "forward", inputDim, hiddenDim, forward); result.failed())
        return result;
    if (auto result = readGruDirection(property(encoder, "reverse"), "reverse", inputDim, hiddenDim, reverse); result.failed())
        return result;
    if (auto result = readDense(property(artifact, "boundaryHead"), "boundaryHead", 1, hiddenDim * 2, boundaryHead); result.failed())
        return result;
    if (auto result = readDense(property(artifact, "classHead"), "classHead", classCount, hiddenDim * 2, classHead); result.failed())
        return result;

    loaded = true;
    return juce::Result::ok();
}

void SectionNetNativeModel::resetState()
{
    loaded = false;
    inputDim = 0;
    hiddenDim = 0;
    classCount = 0;
    modelId.clear();
    modelVersion.clear();
    runtimeStatus.clear();
    sourcePath.clear();
    sourceSha256.clear();
    featureNames.clear();
    sectionClasses.clear();
    inputNorm = {};
    forward = {};
    reverse = {};
    boundaryHead = {};
    classHead = {};
}

juce::Result SectionNetNativeModel::infer(const std::vector<std::vector<float>>& features,
                                          const std::vector<double>& beats,
                                          double durationSec,
                                          SectionNetInference& out) const
{
    out = {};
    if (! loaded)
        return juce::Result::fail("SectionNet model is not loaded");
    if (features.empty() || features.size() != beats.size())
        return juce::Result::fail("SectionNet features and beats must have the same non-zero length");
    if (! std::isfinite(durationSec) || durationSec <= 0.0)
        return juce::Result::fail("SectionNet duration must be positive");

    std::vector<std::vector<float>> normalized;
    normalized.reserve(features.size());
    for (size_t rowIndex = 0; rowIndex < features.size(); ++rowIndex)
    {
        if (features[rowIndex].size() != static_cast<size_t>(inputDim))
            return juce::Result::fail("SectionNet feature row dimension mismatch");
        for (const auto value : features[rowIndex])
            if (! finite(value))
                return juce::Result::fail("SectionNet feature rows must contain only finite values");
        if (! std::isfinite(beats[rowIndex]) || beats[rowIndex] < 0.0 || beats[rowIndex] >= durationSec
            || (rowIndex > 0 && beats[rowIndex] <= beats[rowIndex - 1]))
            return juce::Result::fail("SectionNet beat times must be finite, ordered, and inside the track");
        auto row = layerNorm(features[rowIndex], inputNorm);
        if (! allFinite(row))
            return juce::Result::fail("SectionNet layer normalization produced a non-finite value");
        normalized.push_back(std::move(row));
    }

    const auto forwardState = runDirection(normalized, forward, hiddenDim, false);
    const auto reverseState = runDirection(normalized, reverse, hiddenDim, true);
    if (! allFinite(forwardState) || ! allFinite(reverseState))
        return juce::Result::fail("SectionNet GRU produced a non-finite value");
    out.boundaryLogits.reserve(features.size());
    out.boundaryProbabilities.reserve(features.size());
    out.classLogits.reserve(features.size());
    out.classProbabilities.reserve(features.size());
    out.classIndices.reserve(features.size());
    for (size_t index = 0; index < features.size(); ++index)
    {
        std::vector<float> encoded;
        encoded.reserve(static_cast<size_t>(hiddenDim * 2));
        encoded.insert(encoded.end(), forwardState[index].begin(), forwardState[index].end());
        encoded.insert(encoded.end(), reverseState[index].begin(), reverseState[index].end());
        std::vector<float> boundary;
        std::vector<float> classes;
        dense(boundaryHead, encoded, boundary);
        dense(classHead, encoded, classes);
        if (boundary.size() != 1 || classes.size() != static_cast<size_t>(classCount))
            return juce::Result::fail("SectionNet inference head output dimension mismatch");
        if (! allFinite(boundary) || ! allFinite(classes))
            return juce::Result::fail("SectionNet inference head produced a non-finite value");
        out.boundaryLogits.push_back(boundary.front());
        const float boundaryProbability = sigmoid(boundary.front());
        if (! finite(boundaryProbability))
            return juce::Result::fail("SectionNet boundary probability is non-finite");
        out.boundaryProbabilities.push_back(boundaryProbability);
        out.classLogits.push_back(classes);
        auto probabilities = softmax(classes);
        if (! allFinite(probabilities))
            return juce::Result::fail("SectionNet class probabilities contain a non-finite value");
        const auto best = std::max_element(probabilities.begin(), probabilities.end());
        out.classIndices.push_back(static_cast<int>(std::distance(probabilities.begin(), best)));
        out.classProbabilities.push_back(std::move(probabilities));
    }

    std::vector<float> transientScores;
    transientScores.reserve(features.size());
    for (const auto& row : features)
        transientScores.push_back(row[31]); // transientMax, guarded by exact featureNames validation.
    out.decodedBoundaries = fractionArgmaxBoundaries(beats, transientScores, durationSec);
    out.sections = buildSections(out.decodedBoundaries, beats, out.classProbabilities, sectionClasses, durationSec);
    return juce::Result::ok();
}

std::vector<double> SectionNetNativeModel::fractionArgmaxBoundaries(const std::vector<double>& beats,
                                                                    const std::vector<float>& scores,
                                                                    double durationSec)
{
    if (beats.empty() || scores.empty() || ! std::isfinite(durationSec) || durationSec <= 0.0)
        return {};
    const size_t count = std::min(beats.size(), scores.size());
    const int sectionCount = plannedSectionCount(durationSec);
    const auto fractions = targetFractions(sectionCount);
    const double minLength = std::max(0.5, std::min(32.0, durationSec / (static_cast<double>(sectionCount) * 3.0)));
    if (durationSec < static_cast<double>(sectionCount) * minLength)
        return {};
    const double window = std::max(0.5, std::min(36.0, durationSec * 0.04));
    std::vector<double> boundaries { 0.0 };
    for (size_t index = 1; index + 1 < fractions.size(); ++index)
    {
        const double target = durationSec * fractions[index];
        const int remaining = sectionCount - static_cast<int>(index);
        const double low = boundaries.back() + minLength;
        const double high = durationSec - static_cast<double>(remaining) * minLength;
        if (! std::isfinite(low) || ! std::isfinite(high) || high <= low)
            return {};
        double bestScore = 0.0;
        double boundary = std::min(std::max(target, low), high);
        bool found = false;
        for (size_t beatIndex = 0; beatIndex < count; ++beatIndex)
        {
            if (! std::isfinite(beats[beatIndex]) || ! finite(scores[beatIndex]))
                continue;
            if (beats[beatIndex] < low || beats[beatIndex] > high || std::abs(beats[beatIndex] - target) > window)
                continue;
            if (! found || scores[beatIndex] > bestScore)
            {
                found = true;
                bestScore = scores[beatIndex];
                boundary = beats[beatIndex];
            }
        }
        if (! found || bestScore <= 0.0)
            boundary = std::min(std::max(target, low), high);
        const double next = roundMillis(std::max(low, std::min(high, boundary)));
        if (! std::isfinite(next) || next <= boundaries.back() || next >= durationSec)
            return {};
        boundaries.push_back(next);
    }
    boundaries.erase(boundaries.begin());
    return boundaries;
}

juce::Result SectionNetNativeModel::readDense(const juce::var& value,
                                              const juce::String& name,
                                              int expectedRows,
                                              int expectedCols,
                                              DenseLayer& out)
{
    if (! value.isObject())
        return juce::Result::fail("SectionNet " + name + " is missing");
    out.rows = intProperty(value, "rows");
    out.cols = intProperty(value, "cols");
    if (out.rows != expectedRows || out.cols != expectedCols)
        return juce::Result::fail("SectionNet " + name + " dimensions do not match the model");
    if (auto result = readFiniteArray(property(value, "weight"), name + ".weight",
                                      static_cast<size_t>(expectedRows * expectedCols), out.weight); result.failed())
        return result;
    return readFiniteArray(property(value, "bias"), name + ".bias", static_cast<size_t>(expectedRows), out.bias);
}

juce::Result SectionNetNativeModel::readLayerNorm(const juce::var& value, int expectedSize, LayerNorm& out)
{
    if (! value.isObject())
        return juce::Result::fail("SectionNet inputNorm is missing");
    out.eps = floatProperty(value, "eps", 1.0e-5f);
    if (! finite(out.eps) || out.eps <= 0.0f || out.eps > 1.0f)
        return juce::Result::fail("SectionNet inputNorm.eps is invalid");
    if (auto result = readFiniteArray(property(value, "weight"), "inputNorm.weight",
                                      static_cast<size_t>(expectedSize), out.weight); result.failed())
        return result;
    return readFiniteArray(property(value, "bias"), "inputNorm.bias", static_cast<size_t>(expectedSize), out.bias);
}

juce::Result SectionNetNativeModel::readGruDirection(const juce::var& value,
                                                     const juce::String& name,
                                                     int expectedInputDim,
                                                     int expectedHiddenDim,
                                                     GruDirection& out)
{
    if (! value.isObject())
        return juce::Result::fail("SectionNet encoder." + name + " is missing");
    out.inputRows = intProperty(value, "inputRows");
    out.inputCols = intProperty(value, "inputCols");
    out.hiddenRows = intProperty(value, "hiddenRows");
    out.hiddenCols = intProperty(value, "hiddenCols");
    if (out.inputRows != 3 * expectedHiddenDim || out.inputCols != expectedInputDim
        || out.hiddenRows != 3 * expectedHiddenDim || out.hiddenCols != expectedHiddenDim)
        return juce::Result::fail("SectionNet encoder." + name + " matrix dimensions are invalid");
    if (auto result = readFiniteArray(property(value, "inputWeight"), "encoder." + name + ".inputWeight",
                                      static_cast<size_t>(out.inputRows * out.inputCols), out.inputWeight); result.failed())
        return result;
    if (auto result = readFiniteArray(property(value, "inputBias"), "encoder." + name + ".inputBias",
                                      static_cast<size_t>(out.inputRows), out.inputBias); result.failed())
        return result;
    if (auto result = readFiniteArray(property(value, "hiddenWeight"), "encoder." + name + ".hiddenWeight",
                                      static_cast<size_t>(out.hiddenRows * out.hiddenCols), out.hiddenWeight); result.failed())
        return result;
    return readFiniteArray(property(value, "hiddenBias"), "encoder." + name + ".hiddenBias",
                           static_cast<size_t>(out.hiddenRows), out.hiddenBias);
}

juce::Result SectionNetNativeModel::readFiniteArray(const juce::var& value,
                                                    const juce::String& name,
                                                    size_t expectedSize,
                                                    std::vector<float>& out)
{
    out.clear();
    auto* array = value.getArray();
    if (array == nullptr)
        return juce::Result::fail("SectionNet " + name + " must be an array");
    if (static_cast<size_t>(array->size()) != expectedSize)
        return juce::Result::fail("SectionNet " + name + " has the wrong length");
    out.reserve(expectedSize);
    for (const auto& item : *array)
    {
        if (! item.isDouble() && ! item.isInt() && ! item.isInt64())
            return juce::Result::fail("SectionNet " + name + " contains a non-numeric value");
        const float number = static_cast<float>(item);
        if (! finite(number))
            return juce::Result::fail("SectionNet " + name + " contains a non-finite value");
        out.push_back(number);
    }
    return juce::Result::ok();
}

juce::var SectionNetNativeModel::property(const juce::var& value, const juce::Identifier& key)
{
    if (auto* object = value.getDynamicObject())
        return object->getProperty(key);
    return {};
}

juce::String SectionNetNativeModel::stringProperty(const juce::var& value, const juce::Identifier& key)
{
    if (auto* object = value.getDynamicObject())
        if (object->hasProperty(key))
            return object->getProperty(key).toString();
    return {};
}

int SectionNetNativeModel::intProperty(const juce::var& value, const juce::Identifier& key)
{
    if (auto* object = value.getDynamicObject())
        if (object->hasProperty(key))
        {
            const auto item = object->getProperty(key);
            if (item.isInt())
                return static_cast<int>(item);
            if (item.isInt64())
            {
                const auto number = static_cast<juce::int64>(item);
                if (number >= std::numeric_limits<int>::min() && number <= std::numeric_limits<int>::max())
                    return static_cast<int>(number);
                return 0;
            }
            if (item.isDouble())
            {
                const double number = static_cast<double>(item);
                if (std::isfinite(number)
                    && number == std::floor(number)
                    && number >= static_cast<double>(std::numeric_limits<int>::min())
                    && number <= static_cast<double>(std::numeric_limits<int>::max()))
                    return static_cast<int>(number);
            }
        }
    return 0;
}

float SectionNetNativeModel::floatProperty(const juce::var& value, const juce::Identifier& key, float fallback)
{
    if (auto* object = value.getDynamicObject())
        if (object->hasProperty(key))
            return static_cast<float>(object->getProperty(key));
    return fallback;
}

std::vector<juce::String> SectionNetNativeModel::readStrings(const juce::var& value)
{
    std::vector<juce::String> out;
    if (auto* array = value.getArray())
    {
        out.reserve(static_cast<size_t>(array->size()));
        for (const auto& item : *array)
            out.push_back(item.toString());
    }
    return out;
}

void SectionNetNativeModel::dense(const DenseLayer& layer,
                                  const std::vector<float>& input,
                                  std::vector<float>& output)
{
    output.assign(static_cast<size_t>(layer.rows), 0.0f);
    for (int row = 0; row < layer.rows; ++row)
    {
        double sum = layer.bias[static_cast<size_t>(row)];
        for (int column = 0; column < layer.cols; ++column)
            sum += static_cast<double>(layer.weight[static_cast<size_t>(row * layer.cols + column)])
                * input[static_cast<size_t>(column)];
        output[static_cast<size_t>(row)] = static_cast<float>(sum);
    }
}

std::vector<float> SectionNetNativeModel::layerNorm(const std::vector<float>& input, const LayerNorm& norm)
{
    double mean = 0.0;
    for (const auto value : input)
        mean += value;
    mean /= static_cast<double>(input.size());
    double variance = 0.0;
    for (const auto value : input)
    {
        const double delta = value - mean;
        variance += delta * delta;
    }
    variance /= static_cast<double>(input.size());
    const double inverseStd = 1.0 / std::sqrt(variance + norm.eps);
    std::vector<float> output(input.size(), 0.0f);
    for (size_t index = 0; index < input.size(); ++index)
        output[index] = static_cast<float>((input[index] - mean) * inverseStd)
            * norm.weight[index] + norm.bias[index];
    return output;
}

std::vector<std::vector<float>> SectionNetNativeModel::runDirection(const std::vector<std::vector<float>>& inputs,
                                                                    const GruDirection& direction,
                                                                    int hiddenDim,
                                                                    bool reverseOrder)
{
    std::vector<std::vector<float>> outputs(inputs.size(), std::vector<float>(static_cast<size_t>(hiddenDim), 0.0f));
    std::vector<float> hidden(static_cast<size_t>(hiddenDim), 0.0f);
    for (size_t step = 0; step < inputs.size(); ++step)
    {
        const size_t time = reverseOrder ? inputs.size() - 1 - step : step;
        std::vector<float> next(static_cast<size_t>(hiddenDim), 0.0f);
        for (int row = 0; row < hiddenDim; ++row)
        {
            auto inputGate = [&](int gate) {
                const int matrixRow = gate * hiddenDim + row;
                double sum = direction.inputBias[static_cast<size_t>(matrixRow)];
                for (int column = 0; column < direction.inputCols; ++column)
                    sum += static_cast<double>(direction.inputWeight[static_cast<size_t>(matrixRow * direction.inputCols + column)])
                        * inputs[time][static_cast<size_t>(column)];
                return static_cast<float>(sum);
            };
            auto hiddenGate = [&](int gate) {
                const int matrixRow = gate * hiddenDim + row;
                double sum = direction.hiddenBias[static_cast<size_t>(matrixRow)];
                for (int column = 0; column < hiddenDim; ++column)
                    sum += static_cast<double>(direction.hiddenWeight[static_cast<size_t>(matrixRow * hiddenDim + column)])
                        * hidden[static_cast<size_t>(column)];
                return static_cast<float>(sum);
            };
            const float reset = sigmoid(inputGate(0) + hiddenGate(0));
            const float update = sigmoid(inputGate(1) + hiddenGate(1));
            const float candidate = std::tanh(inputGate(2) + reset * hiddenGate(2));
            next[static_cast<size_t>(row)] = (1.0f - update) * candidate + update * hidden[static_cast<size_t>(row)];
        }
        hidden.swap(next);
        outputs[time] = hidden;
    }
    return outputs;
}

float SectionNetNativeModel::sigmoid(float value)
{
    if (value >= 40.0f) return 1.0f;
    if (value <= -40.0f) return 0.0f;
    return 1.0f / (1.0f + std::exp(-value));
}

std::vector<float> SectionNetNativeModel::softmax(const std::vector<float>& logits)
{
    std::vector<float> out(logits.size(), 0.0f);
    if (logits.empty())
        return out;
    const float maximum = *std::max_element(logits.begin(), logits.end());
    double total = 0.0;
    for (size_t index = 0; index < logits.size(); ++index)
    {
        out[index] = std::exp(logits[index] - maximum);
        total += out[index];
    }
    for (auto& value : out)
        value = static_cast<float>(value / std::max(total, std::numeric_limits<double>::min()));
    return out;
}

std::vector<SectionRegion> SectionNetNativeModel::buildSections(const std::vector<double>& boundaries,
                                                                const std::vector<double>& beats,
                                                                const std::vector<std::vector<float>>& classProbabilities,
                                                                const std::vector<juce::String>& classes,
                                                                double durationSec)
{
    std::vector<double> edges { 0.0 };
    for (const auto boundary : boundaries)
    {
        if (! std::isfinite(boundary) || boundary <= edges.back() || boundary >= durationSec)
            continue;
        edges.push_back(boundary);
    }
    edges.push_back(durationSec);
    std::vector<SectionRegion> sections;
    for (size_t sectionIndex = 0; sectionIndex + 1 < edges.size(); ++sectionIndex)
    {
        std::vector<double> totals(classes.size(), 0.0);
        int beatCount = 0;
        for (size_t beat = 0; beat < std::min(beats.size(), classProbabilities.size()); ++beat)
        {
            const bool inRegion = beats[beat] >= edges[sectionIndex]
                && (beats[beat] < edges[sectionIndex + 1]
                    || (sectionIndex + 2 == edges.size() && beats[beat] <= edges[sectionIndex + 1]));
            if (! inRegion)
                continue;
            for (size_t classIndex = 0; classIndex < std::min(classes.size(), classProbabilities[beat].size()); ++classIndex)
                totals[classIndex] += classProbabilities[beat][classIndex];
            ++beatCount;
        }
        const auto best = std::max_element(totals.begin(), totals.end());
        const int classIndex = best == totals.end() ? 0 : static_cast<int>(std::distance(totals.begin(), best));
        sections.push_back({
            edges[sectionIndex],
            edges[sectionIndex + 1],
            classIndex,
            juce::isPositiveAndBelow(classIndex, static_cast<int>(classes.size())) ? classes[static_cast<size_t>(classIndex)] : "instrumental",
            beatCount > 0 && best != totals.end() ? static_cast<float>(*best / static_cast<double>(beatCount)) : 0.0f,
        });
    }
    return sections;
}

} // namespace strukture::sectionnet
