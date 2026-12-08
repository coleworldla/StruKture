#include "../src/analysis/TrainedAnalysisModel.h"

#include <juce_core/juce_core.h>

#include <initializer_list>
#include <iostream>

using namespace juce;

namespace
{
bool fail(const String& message)
{
    std::cerr << "FAIL: " << message << "\n";
    return false;
}

DynamicObject::Ptr makeOptions(const String& path)
{
    auto obj = new DynamicObject();
    obj->setProperty("trainingModelPath", path);
    return obj;
}

DynamicObject::Ptr makeModelCardOptions(const String& path)
{
    auto obj = new DynamicObject();
    obj->setProperty("modelCardPath", path);
    return obj;
}

strukture::analysis::TempoAnalysis makeTempo()
{
    strukture::analysis::TempoAnalysis tempo;
    tempo.engineVersion = 2;
    tempo.primaryBpm = 128.0;
    tempo.displayBpm = 128.0;
    tempo.confidence = 0.82;
    tempo.lockState = "locked";
    strukture::analysis::TempoCandidate primary;
    primary.bpm = 128.0;
    primary.score = 1.0;
    primary.confidence = 0.82;
    primary.phaseSec = 0.0;
    primary.beatCount = 32;
    primary.relationship = "primary";
    tempo.candidates.push_back(primary);

    strukture::analysis::TempoCandidate half;
    half.bpm = 64.0;
    half.score = 0.42;
    half.confidence = 0.30;
    half.phaseSec = 0.0;
    half.beatCount = 16;
    half.relationship = "half";
    tempo.candidates.push_back(half);
    return tempo;
}

strukture::analysis::KeyAnalysis makeKey()
{
    strukture::analysis::KeyAnalysis key;
    key.primaryKey = "C major";
    key.tonicIndex = 0;
    key.mode = "major";
    key.confidence = 0.67;
    key.chromaProfile[0] = 0.4;
    key.chromaProfile[4] = 0.3;
    key.chromaProfile[7] = 0.3;
    return key;
}

strukture::analysis::AnalysisFeatureSummary makeSummary()
{
    strukture::analysis::AnalysisFeatureSummary summary;
    summary.onsetStrength = 0.72;
    summary.spectralFlux = 0.64;
    summary.transientConfidence = 0.68;
    summary.duplicateDensity = 0.18;
    summary.bassConfidence = 0.52;
    summary.lowEndConfidence = 0.58;
    return summary;
}

DynamicObject::Ptr makeHead(double bias, std::initializer_list<double> values)
{
    auto obj = new DynamicObject();
    Array<var> weights;
    for (double value : values)
        weights.add(value);
    obj->setProperty("bias", bias);
    obj->setProperty("weights", var(weights));
    return obj;
}

DynamicObject::Ptr makeSmoothing(double base, std::initializer_list<double> values)
{
    auto obj = makeHead(0.0, values);
    obj->setProperty("base", base);
    return obj;
}

bool expectStatus(const var& metadata,
                  const String& expected,
                  bool expectedActive,
                  const String& expectedSource = {})
{
    auto* root = metadata.getDynamicObject();
    auto* training = root ? root->getProperty("training").getDynamicObject() : nullptr;
    if (!training) return fail("missing training metadata");
    const String status = training->getProperty("status").toString();
    if (status != expected) return fail("expected status " + expected + ", got " + status);
    if (training->getProperty("featureSchemaVersion").toString() != strukture::analysis::TrainedAnalysisModel::kFeatureSchemaVersion)
        return fail("feature schema was not populated");
    auto* modelOutputs = root->getProperty("modelOutputs").getDynamicObject();
    if (!modelOutputs) return fail("missing model outputs");
    const bool active = static_cast<bool>(modelOutputs->getProperty("active"));
    if (active != expectedActive)
        return fail(String("expected active=") + (expectedActive ? "true" : "false"));
    const String source = modelOutputs->getProperty("source").toString();
    if (expectedSource.isNotEmpty() && source != expectedSource)
        return fail("expected source " + expectedSource + ", got " + source);
    if (expectedSource.isEmpty() && expectedActive && source != "native_trained_json")
        return fail("active model should report native_trained_json source");
    if (expectedSource.isEmpty() && ! expectedActive && source != "deterministic_native")
        return fail("fallback model should report deterministic_native source");
    if (expectedActive)
    {
        auto* signalNotes = modelOutputs->getProperty("signalNotes").getDynamicObject();
        auto* mapperSources = modelOutputs->getProperty("mapperSources").getDynamicObject();
        if (! signalNotes || static_cast<double>(signalNotes->getProperty("trainedCueConfidence")) <= 0.0)
            return fail("active model did not produce cue confidence");
        if (! mapperSources || mapperSources->getProperty("featureProvenance").toString() != "native_trained_json")
            return fail("active model did not mark mapper source provenance");
    }
    return true;
}

DynamicObject* diagnosticsFor(const var& metadata)
{
    auto* root = metadata.getDynamicObject();
    auto* training = root ? root->getProperty("training").getDynamicObject() : nullptr;
    return training ? training->getProperty("diagnostics").getDynamicObject() : nullptr;
}

Array<var> optionalArtifacts(std::initializer_list<var> values)
{
    Array<var> out;
    for (const auto& value : values)
        out.add(value);
    return out;
}

File makeWritableTempDir()
{
    const File roots[] {
        File::getSpecialLocation(File::tempDirectory),
        File::getCurrentWorkingDirectory()
    };

    for (const auto& root : roots)
    {
        if (root == File{} || ! root.isDirectory())
            continue;

        const auto dir = root.getChildFile("strukture_trained_analysis_model_test");
        dir.deleteRecursively();
        if (dir.createDirectory())
            return dir;
    }

    return {};
}
}

int main()
{
    const auto tempo = makeTempo();
    const auto key = makeKey();
    const auto summary = makeSummary();
    const auto tempDir = makeWritableTempDir();
    if (tempDir == File{})
        return fail("could not create writable temp directory") ? 0 : 1;

    const auto missing = strukture::analysis::TrainedAnalysisModel::buildRuntimeMetadata(
        var(), {}, tempo, key, summary, 8192, 12.0);
    if (!expectStatus(missing, "missing", false)) return 1;

    const File goodArtifact = tempDir.getChildFile("analysis_net.native.json");
    {
        auto artifact = new DynamicObject();
        artifact->setProperty("schema", "strukture.analysis.native_model.v1");
        artifact->setProperty("modelId", "analysis_net_smoke");
        artifact->setProperty("modelVersion", "0.2.0-native-json");
        artifact->setProperty("featureSchemaVersion", strukture::analysis::TrainedAnalysisModel::kFeatureSchemaVersion);
        Array<var> inputNames;
        inputNames.add("tempoConfidence");
        inputNames.add("keyConfidence");
        inputNames.add("onsetStrength");
        inputNames.add("spectralFlux");
        inputNames.add("transientConfidence");
        inputNames.add("duplicateClarity");
        inputNames.add("bassConfidence");
        inputNames.add("lowEndConfidence");
        artifact->setProperty("inputNames", var(inputNames));
        artifact->setProperty("cueConfidence", var(makeHead(-0.85, {0.70, 0.35, 1.20, 0.80, 1.10, 0.55, 0.35, 0.25}).get()));
        artifact->setProperty("mapperSourceQuality", var(makeHead(-0.35, {1.05, 0.65, 0.55, 0.45, 0.50, 0.75, 0.40, 0.35}).get()));
        artifact->setProperty("tempoTrust", var(makeHead(-0.45, {2.10, 0.10, 0.55, 0.45, 0.65, 0.35, 0.10, 0.10}).get()));
        artifact->setProperty("keyTrust", var(makeHead(-0.55, {0.10, 2.15, 0.10, 0.15, -0.15, 0.35, 0.35, 0.20}).get()));
        artifact->setProperty("recommendedSmoothingMs", var(makeSmoothing(120.0, {-18.0, -8.0, -34.0, -18.0, -40.0, 22.0, 8.0, 8.0}).get()));
        if (! goodArtifact.replaceWithText(JSON::toString(var(artifact), true)))
            return fail("could not write native artifact") ? 0 : 1;
    }
    const File goodCard = tempDir.getChildFile("model_card.json");
    if (!goodCard.replaceWithText(JSON::toString(var(new DynamicObject()), true))) return fail("could not write card") ? 0 : 1;
    {
        auto obj = new DynamicObject();
        obj->setProperty("modelId", "analysis_net_smoke");
        obj->setProperty("modelVersion", "0.2.0-native-json");
        obj->setProperty("featureSchemaVersion", strukture::analysis::TrainedAnalysisModel::kFeatureSchemaVersion);
        obj->setProperty("artifactPath", "analysis_net.native.json");
        obj->setProperty("artifactFormat", "native_json");
        goodCard.replaceWithText(JSON::toString(var(obj), true));
    }

    const auto valid = strukture::analysis::TrainedAnalysisModel::buildRuntimeMetadata(
        var(makeOptions(goodCard.getFullPathName()).get()), {}, tempo, key, summary, 8192, 12.0);
    if (!expectStatus(valid, "active", true)) return 1;
    auto* validDiagnostics = diagnosticsFor(valid);
    if (!validDiagnostics || validDiagnostics->getProperty("artifactFormat").toString() != "native_json")
        return fail("valid native_json metadata did not report artifact format") ? 0 : 1;

    const auto validModelCardOption = strukture::analysis::TrainedAnalysisModel::buildRuntimeMetadata(
        var(makeModelCardOptions(goodCard.getFullPathName()).get()), {}, tempo, key, summary, 8192, 12.0);
    if (!expectStatus(validModelCardOption, "active", true)) return 1;

    const File badCard = tempDir.getChildFile("bad_model_card.json");
    {
        auto obj = new DynamicObject();
        obj->setProperty("modelId", "wrong_schema");
        obj->setProperty("featureSchemaVersion", "wrong.schema");
        badCard.replaceWithText(JSON::toString(var(obj), true));
    }
    const auto incompatible = strukture::analysis::TrainedAnalysisModel::buildRuntimeMetadata(
        var(makeOptions(badCard.getFullPathName()).get()), {}, tempo, key, summary, 8192, 12.0);
    if (!expectStatus(incompatible, "incompatible", false)) return 1;

    const File onnxArtifact = tempDir.getChildFile("analysis_net.onnx");
    if (!onnxArtifact.replaceWithText("not a real onnx model"))
        return fail("could not write fake onnx artifact") ? 0 : 1;
    const File onnxCard = tempDir.getChildFile("onnx_model_card.json");
    {
        auto obj = new DynamicObject();
        obj->setProperty("modelId", "analysis_net_onnx");
        obj->setProperty("modelVersion", "0.3.0-onnx");
        obj->setProperty("featureSchemaVersion", strukture::analysis::TrainedAnalysisModel::kFeatureSchemaVersion);
        obj->setProperty("artifactPath", onnxArtifact.getFileName());
        obj->setProperty("artifactFormat", "onnx");
        onnxCard.replaceWithText(JSON::toString(var(obj), true));
    }
    const auto onnxFallback = strukture::analysis::TrainedAnalysisModel::buildRuntimeMetadata(
        var(makeOptions(onnxCard.getFullPathName()).get()), {}, tempo, key, summary, 8192, 12.0);
    if (!expectStatus(onnxFallback, "fallback", false, "deterministic_native")) return 1;
    auto* onnxDiagnostics = diagnosticsFor(onnxFallback);
    if (!onnxDiagnostics) return fail("missing onnx diagnostics") ? 0 : 1;
    if (onnxDiagnostics->getProperty("artifactFormat").toString() != "onnx")
        return fail("onnx model card did not report artifact format") ? 0 : 1;
#if ! STRUKTURE_HAS_ONNX_RUNTIME
    if (static_cast<bool>(onnxDiagnostics->getProperty("onnxRuntimeLinked")))
        return fail("fallback build should report onnxRuntimeLinked=false") ? 0 : 1;
    if (!onnxDiagnostics->getProperty("fallbackReason").toString().containsIgnoreCase("not linked"))
        return fail("fallback build did not explain missing ONNX Runtime") ? 0 : 1;
#endif

    const File onnxWithNativeFallbackCard = tempDir.getChildFile("onnx_with_native_fallback_card.json");
    {
        auto optionalNative = new DynamicObject();
        optionalNative->setProperty("artifactPath", goodArtifact.getFileName());
        optionalNative->setProperty("artifactFormat", "native_json");

        auto obj = new DynamicObject();
        obj->setProperty("modelId", "analysis_net_onnx_with_native_fallback");
        obj->setProperty("modelVersion", "0.3.0-onnx");
        obj->setProperty("featureSchemaVersion", strukture::analysis::TrainedAnalysisModel::kFeatureSchemaVersion);
        obj->setProperty("artifactPath", onnxArtifact.getFileName());
        obj->setProperty("artifactFormat", "onnx");
        obj->setProperty("optionalArtifacts", var(optionalArtifacts({ var(optionalNative) })));
        onnxWithNativeFallbackCard.replaceWithText(JSON::toString(var(obj), true));
    }
    const auto optionalNativeFallback = strukture::analysis::TrainedAnalysisModel::buildRuntimeMetadata(
        var(makeOptions(onnxWithNativeFallbackCard.getFullPathName()).get()), {}, tempo, key, summary, 8192, 12.0);
    if (!expectStatus(optionalNativeFallback, "active", true, "native_trained_json")) return 1;

    tempDir.deleteRecursively();
    std::cout << "PASS trained analysis model metadata\n";
    return 0;
}
