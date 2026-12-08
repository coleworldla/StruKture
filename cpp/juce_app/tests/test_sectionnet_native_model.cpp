#include "../src/analysis/SectionNetNativeModel.h"
#include "SectionNetEvidenceIdentity.h"

#include <juce_core/juce_core.h>

#include <cmath>
#include <iostream>

namespace
{
bool check(bool condition, const juce::String& message)
{
    if (! condition)
        std::cerr << "FAIL: " << message << "\n";
    return condition;
}

juce::var readArtifact()
{
    return juce::JSON::parse(sectionNetEvidenceModelFile());
}

juce::var nested(juce::var value, std::initializer_list<const char*> keys)
{
    for (const auto* key : keys)
    {
        auto* object = value.getDynamicObject();
        if (object == nullptr)
            return {};
        value = object->getProperty(key);
    }
    return value;
}
} // namespace

int main()
{
    using strukture::sectionnet::SectionNetInference;
    using strukture::sectionnet::SectionNetNativeModel;

    const auto modelFile = sectionNetEvidenceModelFile();
    if (! check(modelFile.existsAsFile(), "tracked SectionNet model is missing")) return 1;

    SectionNetNativeModel model;
    auto result = model.loadFromFile(modelFile);
    if (! check(result.wasOk(), result.getErrorMessage())) return 1;
    if (! check(model.isLoaded(), "model did not report loaded")) return 1;
    if (! check(model.getInputDim() == 35 && model.getHiddenDim() == 96 && model.getClassCount() == 6,
                "model dimensions do not match the export")) return 1;
    if (! check(model.getRuntimeStatus() == "integrated", "model runtime status was not preserved")) return 1;
    if (! check(model.getSourceSha256() == STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256,
                "loaded model SHA-256 does not match the configured evidence identity")) return 1;

    std::vector<std::vector<float>> features(16, std::vector<float>(35, 0.0f));
    std::vector<double> beats;
    for (int row = 0; row < 16; ++row)
    {
        beats.push_back(row * 0.5);
        for (int column = 0; column < 35; ++column)
            features[static_cast<size_t>(row)][static_cast<size_t>(column)] =
                static_cast<float>((std::sin(row * 0.31 + column * 0.17) + 1.0) * 0.5);
    }
    SectionNetInference inference;
    result = model.infer(features, beats, 8.0, inference);
    if (! check(result.wasOk(), result.getErrorMessage())) return 1;
    if (! check(inference.boundaryLogits.size() == 16 && inference.classLogits.size() == 16,
                "inference row count mismatch")) return 1;
    if (! check(inference.decodedBoundaries.size() == 1 && inference.sections.size() == 2,
                "fraction decoder did not create the expected short-track regions")) return 1;
    const auto runtime = inference.toVar(model.getModelId(), model.getModelVersion(), model.getRuntimeStatus(),
                                         model.getSourcePath(), model.getSourceSha256());
    if (! check(nested(runtime, { "status" }).toString() == "integrated"
                && static_cast<bool>(nested(runtime, { "active" })),
                "runtime result did not preserve integrated truth")) return 1;
    const auto inactiveRuntime = inference.toVar(model.getModelId(), model.getModelVersion(), "not_integrated",
                                                 model.getSourcePath(), model.getSourceSha256());
    if (! check(nested(inactiveRuntime, { "status" }).toString() == "not_integrated"
                && ! static_cast<bool>(nested(inactiveRuntime, { "active" })),
                "runtime result hardcoded integrated/active")) return 1;
    for (const auto value : inference.boundaryLogits)
        if (! check(std::isfinite(value), "non-finite boundary logit")) return 1;
    for (const auto& row : inference.classLogits)
        if (! check(row.size() == 6, "class logit width mismatch")) return 1;

    const auto decoded = SectionNetNativeModel::fractionArgmaxBoundaries(
        { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9 },
        { 0, 0, 0, 0, 0, 0.9f, 0, 0, 0, 0 },
        20.0);
    if (! check(decoded.size() == 1 && std::abs(decoded[0] - 10.0) < 1.0e-9,
                "fraction decoder fallback did not match the Python prior")) return 1;
    if (! check(SectionNetNativeModel::fractionArgmaxBoundaries({ 0.0 }, { 1.0f }, 0.1).empty(),
                "infeasible sub-second duration must not emit a boundary")) return 1;

    std::vector<std::vector<float>> tinyFeatures(1, std::vector<float>(35, 0.5f));
    SectionNetInference tinyInference;
    if (! check(model.infer(tinyFeatures, { 0.0 }, 0.1, tinyInference).wasOk(),
                "sub-second single-section inference failed")) return 1;
    if (! check(tinyInference.decodedBoundaries.empty()
                && tinyInference.sections.size() == 1
                && tinyInference.sections[0].startSec == 0.0
                && std::abs(tinyInference.sections[0].endSec - 0.1) < 1.0e-9,
                "sub-second inference emitted non-monotonic sections")) return 1;

    auto wrongSchema = readArtifact();
    wrongSchema.getDynamicObject()->setProperty("schema", "wrong.schema");
    if (! check(model.loadFromJson(wrongSchema).failed(), "wrong schema must fail closed")) return 1;

    const auto nullByteArtifact = juce::File::getSpecialLocation(juce::File::tempDirectory)
        .getNonexistentChildFile("sectionnet-embedded-null", ".json", false);
    if (! check(modelFile.copyFileTo(nullByteArtifact), "could not create embedded-null fixture")) return 1;
    {
        juce::FileOutputStream output(nullByteArtifact);
        output.setPosition(nullByteArtifact.getSize());
        const char zero = 0;
        output.write(&zero, 1);
        output.flush();
    }
    if (! check(model.loadFromFile(nullByteArtifact).failed(), "embedded null artifact must fail closed")) return 1;
    nullByteArtifact.deleteFile();

    auto notIntegrated = readArtifact();
    notIntegrated.getDynamicObject()->setProperty("runtimeStatus", "not_integrated");
    if (! check(model.loadFromFile(modelFile).wasOk(), "could not prime model for status rejection")) return 1;
    if (! check(model.loadFromJson(notIntegrated).failed(), "not_integrated artifact must fail closed")) return 1;
    if (! check(! model.isLoaded()
                && model.getInputDim() == 0
                && model.getModelId().isEmpty()
                && model.getRuntimeStatus().isEmpty()
                && model.getSourcePath().isEmpty()
                && model.getSourceSha256().isEmpty(),
                "status rejection left a prior or partial model active")) return 1;

    auto doNotShip = readArtifact();
    doNotShip.getDynamicObject()->setProperty("promotionNote", "DO NOT SHIP: pending integration");
    if (! check(model.loadFromJson(doNotShip).failed(), "DO NOT SHIP artifact must fail closed")) return 1;

    auto missingIdentity = readArtifact();
    missingIdentity.getDynamicObject()->setProperty("modelId", "");
    if (! check(model.loadFromJson(missingIdentity).failed(), "missing model identity must fail closed")) return 1;

    auto wrongIdentity = readArtifact();
    wrongIdentity.getDynamicObject()->setProperty("modelId", "other_model");
    if (! check(model.loadFromFile(modelFile).wasOk(), "could not prime model for identity rejection")) return 1;
    if (! check(model.loadFromJson(wrongIdentity).failed(), "unexpected model identity must fail closed")) return 1;
    if (! check(! model.isLoaded()
                && model.getInputDim() == 0
                && model.getModelId().isEmpty()
                && model.getRuntimeStatus().isEmpty()
                && model.getSourcePath().isEmpty()
                && model.getSourceSha256().isEmpty(),
                "identity rejection left a prior or partial model active")) return 1;

    auto missingVersion = readArtifact();
    missingVersion.getDynamicObject()->setProperty("modelVersion", "");
    if (! check(model.loadFromJson(missingVersion).failed(), "missing model version must fail closed")) return 1;

    auto wrongRecordSchema = readArtifact();
    wrongRecordSchema.getDynamicObject()->setProperty("recordSchemaVersion", "strukture.sectionnet.beat_records.v1");
    if (! check(model.loadFromJson(wrongRecordSchema).failed(), "wrong record schema must fail closed")) return 1;

    for (const auto& [propertyName, fractional] : std::vector<std::pair<const char*, double>> {
             { "inputDim", 35.9 }, { "hiddenDim", 96.9 }, { "classCount", 6.9 } })
    {
        auto fractionalDimensions = readArtifact();
        fractionalDimensions.getDynamicObject()->setProperty(propertyName, fractional);
        if (! check(model.loadFromJson(fractionalDimensions).failed(),
                    juce::String("fractional ") + propertyName + " must fail closed")) return 1;
    }

    auto wrongClassOrder = readArtifact();
    auto classes = wrongClassOrder.getDynamicObject()->getProperty("sectionClasses").getArray();
    classes->set(0, "verse");
    classes->set(1, "intro");
    if (! check(model.loadFromJson(wrongClassOrder).failed(), "wrong section class order must fail closed")) return 1;

    auto ragged = readArtifact();
    auto inputWeight = nested(ragged, { "encoder", "forward", "inputWeight" });
    inputWeight.getArray()->removeLast();
    if (! check(model.loadFromJson(ragged).failed(), "ragged forward input matrix must fail closed")) return 1;

    auto wrongRows = readArtifact();
    nested(wrongRows, { "encoder", "reverse" }).getDynamicObject()->setProperty("hiddenRows", 287);
    if (! check(model.loadFromJson(wrongRows).failed(), "malformed reverse matrix dimensions must fail closed")) return 1;

    auto nonNumeric = readArtifact();
    auto classWeight = nested(nonNumeric, { "classHead", "weight" }).getArray();
    classWeight->set(0, "not-a-number");
    if (! check(model.loadFromJson(nonNumeric).failed(), "non-numeric weights must fail closed")) return 1;

    auto badFeatures = features;
    badFeatures[3].pop_back();
    if (! check(model.loadFromFile(modelFile).wasOk(), "model did not reload after negative tests")) return 1;
    if (! check(model.infer(badFeatures, beats, 8.0, inference).failed(), "ragged feature rows must fail closed")) return 1;

    auto overflowModel = readArtifact();
    auto overflowWeights = nested(overflowModel, { "classHead", "weight" }).getArray();
    for (int index = 0; index < overflowWeights->size(); ++index)
        overflowWeights->set(index, 3.0e38);
    if (! check(model.loadFromJson(overflowModel).wasOk(), "large finite weights must remain loadable")) return 1;
    if (! check(model.infer(features, beats, 8.0, inference).failed(),
                "non-finite inference output must fail closed")) return 1;

    std::cout << "PASS sectionnet native model\n";
    printSectionNetEvidenceIdentity();
    return 0;
}
