#include "TrainedAnalysisModel.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <vector>

#if STRUKTURE_HAS_ONNX_RUNTIME
#include <onnxruntime_cxx_api.h>
#endif

namespace strukture::analysis
{
namespace
{
#if STRUKTURE_HAS_ONNX_RUNTIME
constexpr int kAnalysisNetInputDim = 12;
constexpr int kAnalysisNetLaneCount = 13;
#endif
constexpr const char* kOnnxSourceName = "onnx_analysis_net";

juce::DynamicObject::Ptr makeObj(std::initializer_list<std::pair<juce::Identifier, juce::var>> props)
{
    auto obj = new juce::DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return obj;
}

juce::String getStringProperty(const juce::var& value,
                               const juce::Identifier& key,
                               const juce::String& fallback = {})
{
    if (auto* obj = value.getDynamicObject())
    {
        if (obj->hasProperty(key))
            return obj->getProperty(key).toString();
    }
    return fallback;
}

double clamp01(double value)
{
    return juce::jlimit(0.0, 1.0, std::isfinite(value) ? value : 0.0);
}

double sigmoid(double value)
{
    if (!std::isfinite(value))
        return 0.0;

    if (value >= 40.0)
        return 1.0;

    if (value <= -40.0)
        return 0.0;

    return 1.0 / (1.0 + std::exp(-value));
}

double getDoubleProperty(const juce::var& value,
                         const juce::Identifier& key,
                         double fallback = 0.0)
{
    if (auto* obj = value.getDynamicObject())
    {
        if (obj->hasProperty(key))
            return static_cast<double>(obj->getProperty(key));
    }
    return fallback;
}

juce::String optionPath(const juce::var& options)
{
    if (auto* obj = options.getDynamicObject())
    {
        const juce::Identifier keys[] {
            "modelCardPath",
            "trainingModelPath",
            "trainedModelPath",
            "analysisModelPath"
        };
        for (const auto& key : keys)
        {
            const auto path = obj->getProperty(key).toString();
            if (path.isNotEmpty())
                return path;
        }
    }

    if (const auto* env = std::getenv("STRUKTURE_ANALYSIS_MODEL_CARD"))
        if (juce::String(env).isNotEmpty())
            return juce::String(env);

    if (const auto* env = std::getenv("STRUKTURE_ANALYSIS_MODEL"))
        if (juce::String(env).isNotEmpty())
            return juce::String(env);

    return {};
}

juce::File resolveModelCardFile(const juce::String& rawPath)
{
    if (rawPath.isEmpty())
        return {};

    juce::File path(rawPath);
    if (path.isDirectory())
        return path.getChildFile("model_card.json");

    if (path.getFileName().equalsIgnoreCase("model_card.json") || path.hasFileExtension("json"))
        return path;

    return path.getSiblingFile("model_card.json");
}

juce::File resolveArtifactPath(const juce::File& modelCardFile, const juce::var& modelCard, const juce::String& rawPath)
{
    auto artifact = getStringProperty(modelCard, "artifactPath");
    if (artifact.isEmpty())
        artifact = getStringProperty(modelCard, "artifact_path");

    if (artifact.isEmpty() && rawPath.isNotEmpty())
    {
        const juce::File path(rawPath);
        if (path.existsAsFile() && ! path.getFileName().equalsIgnoreCase("model_card.json"))
            return path;
    }

    if (artifact.isEmpty())
        return {};

    juce::File artifactFile(artifact);
    if (juce::File::isAbsolutePath(artifact))
        return artifactFile;

    return modelCardFile.getParentDirectory().getChildFile(artifact);
}

juce::String artifactFormat(const juce::var& modelCard)
{
    return getStringProperty(modelCard, "artifactFormat",
        getStringProperty(modelCard, "artifact_format")).toLowerCase();
}

juce::File resolveOptionalArtifactPath(const juce::File& modelCardFile,
                                       const juce::var& modelCard,
                                       const juce::String& wantedFormat)
{
    auto optionalArtifacts = juce::var();
    if (auto* obj = modelCard.getDynamicObject())
        optionalArtifacts = obj->getProperty("optionalArtifacts");

    if (auto* arr = optionalArtifacts.getArray())
    {
        for (const auto& item : *arr)
        {
            const auto format = artifactFormat(item);
            if (format != wantedFormat)
                continue;

            auto artifact = getStringProperty(item, "artifactPath");
            if (artifact.isEmpty())
                artifact = getStringProperty(item, "artifact_path");
            if (artifact.isEmpty())
                continue;

            if (juce::File::isAbsolutePath(artifact))
                return juce::File(artifact);

            return modelCardFile.getParentDirectory().getChildFile(artifact);
        }
    }
    return {};
}

std::vector<double> readDoubleArray(const juce::var& value)
{
    std::vector<double> out;
    if (auto* arr = value.getArray())
    {
        out.reserve(static_cast<size_t>(arr->size()));
        for (const auto& item : *arr)
            out.push_back(static_cast<double>(item));
    }
    return out;
}

juce::var getObjectProperty(const juce::var& value, const juce::Identifier& key)
{
    if (auto* obj = value.getDynamicObject())
        return obj->getProperty(key);
    return {};
}

struct NativeJsonModel
{
    bool usable = false;
    juce::String error;
    juce::String modelSchema;
    std::vector<juce::String> inputNames;
    std::vector<double> cueWeights;
    std::vector<double> sourceWeights;
    std::vector<double> tempoWeights;
    std::vector<double> keyWeights;
    std::vector<double> smoothingWeights;
    double cueBias = 0.0;
    double sourceBias = 0.0;
    double tempoBias = 0.0;
    double keyBias = 0.0;
    double smoothingBase = 80.0;
};

struct OnnxOutputs
{
    bool usable = false;
    juce::String error;
    std::vector<float> frameCueConfidence;
    double cueConfidence = 0.0;
    double tempoTrust = 0.0;
    double keyTrust = 0.0;
    double mapperQuality = 0.0;
};

NativeJsonModel loadNativeJsonModel(const juce::File& artifactFile)
{
    NativeJsonModel model;
    if (!artifactFile.existsAsFile())
    {
        model.error = "Native JSON artifact missing";
        return model;
    }

    const auto parsed = juce::JSON::parse(artifactFile);
    if (!parsed.isObject())
    {
        model.error = "Native JSON artifact could not be parsed";
        return model;
    }

    model.modelSchema = getStringProperty(parsed, "schema");
    if (model.modelSchema != "strukture.analysis.native_model.v1")
    {
        model.error = "Native JSON artifact schema mismatch";
        return model;
    }

    if (auto* arr = getObjectProperty(parsed, "inputNames").getArray())
    {
        for (const auto& item : *arr)
            model.inputNames.push_back(item.toString());
    }

    const auto cue = getObjectProperty(parsed, "cueConfidence");
    const auto source = getObjectProperty(parsed, "mapperSourceQuality");
    const auto tempo = getObjectProperty(parsed, "tempoTrust");
    const auto key = getObjectProperty(parsed, "keyTrust");
    const auto smoothing = getObjectProperty(parsed, "recommendedSmoothingMs");
    model.cueBias = getDoubleProperty(cue, "bias", 0.0);
    model.cueWeights = readDoubleArray(getObjectProperty(cue, "weights"));
    model.sourceBias = getDoubleProperty(source, "bias", 0.0);
    model.sourceWeights = readDoubleArray(getObjectProperty(source, "weights"));
    model.tempoBias = getDoubleProperty(tempo, "bias", 0.0);
    model.tempoWeights = readDoubleArray(getObjectProperty(tempo, "weights"));
    model.keyBias = getDoubleProperty(key, "bias", 0.0);
    model.keyWeights = readDoubleArray(getObjectProperty(key, "weights"));
    model.smoothingBase = getDoubleProperty(smoothing, "base", 80.0);
    model.smoothingWeights = readDoubleArray(getObjectProperty(smoothing, "weights"));

    const auto expected = model.inputNames.size();
    if (expected == 0 || model.cueWeights.size() != expected || model.sourceWeights.size() != expected ||
        model.tempoWeights.size() != expected || model.keyWeights.size() != expected)
    {
        model.error = "Native JSON artifact has incomplete weight vectors";
        return model;
    }

    model.usable = true;
    return model;
}

double linear(const std::vector<double>& weights, const std::vector<double>& inputs, double bias)
{
    double sum = bias;
    const auto count = std::min(weights.size(), inputs.size());
    for (size_t i = 0; i < count; ++i)
        sum += weights[i] * inputs[i];
    return sum;
}

std::vector<double> buildNativeInputs(const NativeJsonModel& model,
                                      const TempoAnalysis& tempo,
                                      const KeyAnalysis& key,
                                      const AnalysisFeatureSummary& summary)
{
    std::vector<double> out;
    out.reserve(model.inputNames.size());
    for (const auto& name : model.inputNames)
    {
        if (name == "tempoConfidence") out.push_back(clamp01(tempo.confidence));
        else if (name == "keyConfidence") out.push_back(clamp01(key.confidence));
        else if (name == "onsetStrength") out.push_back(clamp01(summary.onsetStrength));
        else if (name == "spectralFlux") out.push_back(clamp01(summary.spectralFlux));
        else if (name == "transientConfidence") out.push_back(clamp01(summary.transientConfidence));
        else if (name == "duplicateClarity") out.push_back(clamp01(1.0 - summary.duplicateDensity));
        else if (name == "bassConfidence") out.push_back(clamp01(summary.bassConfidence));
        else if (name == "lowEndConfidence") out.push_back(clamp01(summary.lowEndConfidence));
        else out.push_back(0.0);
    }
    return out;
}

juce::Array<juce::var> floatsToVarArray(const std::vector<float>& values)
{
    juce::Array<juce::var> out;
    out.ensureStorageAllocated(static_cast<int>(values.size()));
    for (const auto value : values)
        out.add(juce::var(static_cast<double>(value)));
    return out;
}

#if STRUKTURE_HAS_ONNX_RUNTIME
double averageClamped(const std::vector<float>& values)
{
    if (values.empty())
        return 0.0;

    double sum = 0.0;
    for (const auto value : values)
        sum += clamp01(value);
    return clamp01(sum / static_cast<double>(values.size()));
}

std::vector<float> featureTensorFor(const std::vector<AnalysisFeatureFrame>& frames)
{
    std::vector<float> tensor;
    tensor.reserve(frames.size() * static_cast<size_t>(kAnalysisNetInputDim));
    for (const auto& frame : frames)
    {
        tensor.push_back(frame.kick);
        tensor.push_back(frame.snare);
        tensor.push_back(frame.high);
        tensor.push_back(frame.drums);
        tensor.push_back(frame.bass);
        tensor.push_back(frame.low);
        tensor.push_back(frame.mid);
        tensor.push_back(frame.energy);
        tensor.push_back(frame.brightness);
        tensor.push_back(frame.onset);
        tensor.push_back(frame.spectralFlux);
        tensor.push_back(frame.transientConfidence);
    }
    return tensor;
}
#endif

OnnxOutputs runOnnxModel(const juce::File& artifactFile,
                         const juce::var& modelCard,
                         const std::vector<AnalysisFeatureFrame>& featureFrames,
                         double sampleRate)
{
    OnnxOutputs out;
#if ! STRUKTURE_HAS_ONNX_RUNTIME
    juce::ignoreUnused(artifactFile, modelCard, featureFrames, sampleRate);
    out.error = "ONNX Runtime is not linked into this StruKture build";
    return out;
#else
    const auto sampleRateSupported = [] (const juce::var& card, double rate)
    {
        auto* arr = getObjectProperty(card, "supportedSampleRates").getArray();
        if (arr == nullptr || arr->isEmpty() || rate <= 0.0)
            return true;

        for (const auto& item : *arr)
        {
            if (std::abs(static_cast<double>(item) - rate) < 1.0)
                return true;
        }
        return false;
    };

    if (featureFrames.empty())
    {
        out.error = "ONNX AnalysisNet requires feature frames";
        return out;
    }

    if (! sampleRateSupported(modelCard, sampleRate))
    {
        out.error = "ONNX model card does not support this audio sample rate";
        return out;
    }

    if (! artifactFile.existsAsFile())
    {
        out.error = "ONNX artifact missing";
        return out;
    }

    try
    {
        static Ort::Env env(ORT_LOGGING_LEVEL_WARNING, "strukture-analysis");
        Ort::SessionOptions sessionOptions;
        sessionOptions.SetIntraOpNumThreads(1);
        sessionOptions.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_BASIC);
        const auto artifactPath = artifactFile.getFullPathName();
#if JUCE_WINDOWS
        Ort::Session session(env, artifactPath.toWideCharPointer(), sessionOptions);
#else
        Ort::Session session(env, artifactPath.toRawUTF8(), sessionOptions);
#endif
        Ort::AllocatorWithDefaultOptions allocator;

        if (session.GetInputCount() != 1)
        {
            out.error = "ONNX AnalysisNet must expose exactly one input";
            return out;
        }

        const auto inputNameAllocated = session.GetInputNameAllocated(0, allocator);
        const juce::String inputName(inputNameAllocated.get());
        if (inputName != "features")
        {
            out.error = "ONNX AnalysisNet input must be named features";
            return out;
        }

        const std::array<const char*, 4> expectedOutputs {
            "cue_logits", "tempo", "key_logits", "mapper_quality"
        };
        if (session.GetOutputCount() != expectedOutputs.size())
        {
            out.error = "ONNX AnalysisNet must expose cue_logits, tempo, key_logits, mapper_quality";
            return out;
        }

        std::array<Ort::AllocatedStringPtr, 4> outputNameStorage {
            session.GetOutputNameAllocated(0, allocator),
            session.GetOutputNameAllocated(1, allocator),
            session.GetOutputNameAllocated(2, allocator),
            session.GetOutputNameAllocated(3, allocator)
        };
        std::array<const char*, 4> outputNames {};
        for (size_t i = 0; i < expectedOutputs.size(); ++i)
        {
            outputNames[i] = outputNameStorage[i].get();
            if (juce::String(outputNames[i]) != expectedOutputs[i])
            {
                out.error = "ONNX AnalysisNet output name mismatch";
                return out;
            }
        }

        auto inputInfo = session.GetInputTypeInfo(0).GetTensorTypeAndShapeInfo();
        auto inputShape = inputInfo.GetShape();
        if (inputShape.size() != 3)
        {
            out.error = "ONNX AnalysisNet input must have rank [batch, frames, features]";
            return out;
        }
        if (inputShape[2] != -1 && inputShape[2] != kAnalysisNetInputDim)
        {
            out.error = "ONNX AnalysisNet input feature dimension must be 12";
            return out;
        }

        auto tensor = featureTensorFor(featureFrames);
        std::array<int64_t, 3> shape {
            1,
            static_cast<int64_t>(featureFrames.size()),
            kAnalysisNetInputDim
        };
        auto memoryInfo = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
        auto inputTensor = Ort::Value::CreateTensor<float>(
            memoryInfo, tensor.data(), tensor.size(), shape.data(), shape.size());
        const char* inputNames[] { inputNameAllocated.get() };
        auto outputs = session.Run(Ort::RunOptions { nullptr },
                                   inputNames,
                                   &inputTensor,
                                   1,
                                   outputNames.data(),
                                   outputNames.size());
        if (outputs.size() != expectedOutputs.size())
        {
            out.error = "ONNX AnalysisNet returned an unexpected output count";
            return out;
        }

        auto cueInfo = outputs[0].GetTensorTypeAndShapeInfo();
        auto cueShape = cueInfo.GetShape();
        if (cueShape.size() != 3 || cueShape[0] != 1 ||
            cueShape[1] != static_cast<int64_t>(featureFrames.size()) ||
            cueShape[2] != kAnalysisNetLaneCount)
        {
            out.error = "ONNX cue_logits shape must be [1, frames, 13]";
            return out;
        }

        const auto* cue = outputs[0].GetTensorData<float>();
        out.frameCueConfidence.assign(featureFrames.size(), 0.0f);
        for (size_t frame = 0; frame < featureFrames.size(); ++frame)
        {
            double maxProb = 0.0;
            const size_t base = frame * static_cast<size_t>(kAnalysisNetLaneCount);
            for (int lane = 0; lane < kAnalysisNetLaneCount; ++lane)
                maxProb = std::max(maxProb, sigmoid(cue[base + static_cast<size_t>(lane)]));
            out.frameCueConfidence[frame] = static_cast<float>(clamp01(maxProb));
        }
        out.cueConfidence = averageClamped(out.frameCueConfidence);

        auto tempoInfo = outputs[1].GetTensorTypeAndShapeInfo().GetShape();
        if (tempoInfo.size() != 2 || tempoInfo[0] != 1 || tempoInfo[1] < 1)
        {
            out.error = "ONNX tempo output shape must be [1, N]";
            return out;
        }
        const auto* tempo = outputs[1].GetTensorData<float>();
        out.tempoTrust = clamp01(sigmoid(tempo[0]));

        auto keyInfo = outputs[2].GetTensorTypeAndShapeInfo().GetShape();
        if (keyInfo.size() != 2 || keyInfo[0] != 1 || keyInfo[1] < 1)
        {
            out.error = "ONNX key_logits output shape must be [1, N]";
            return out;
        }
        const auto* key = outputs[2].GetTensorData<float>();
        double bestKey = key[0];
        for (int64_t i = 1; i < keyInfo[1]; ++i)
            bestKey = std::max(bestKey, static_cast<double>(key[i]));
        out.keyTrust = clamp01(sigmoid(bestKey));

        auto mapperInfo = outputs[3].GetTensorTypeAndShapeInfo().GetShape();
        if (mapperInfo.size() != 2 || mapperInfo[0] != 1 || mapperInfo[1] < 1)
        {
            out.error = "ONNX mapper_quality output shape must be [1, N]";
            return out;
        }
        const auto* mapper = outputs[3].GetTensorData<float>();
        out.mapperQuality = clamp01(sigmoid(mapper[0]));
        out.usable = true;
        return out;
    }
    catch (const std::exception& exc)
    {
        out.error = juce::String("ONNX AnalysisNet failed: ") + exc.what();
        return out;
    }
#endif
}

juce::String modelStatusFor(const juce::File& modelCardFile,
                            const juce::var& modelCard,
                            const juce::File& artifactFile,
                            const NativeJsonModel& nativeJson,
                            const OnnxOutputs& onnx)
{
    if (modelCardFile == juce::File{})
        return "missing";

    if (! modelCardFile.existsAsFile())
        return "missing";

    if (! modelCard.isObject())
        return "invalid";

    const auto schema = getStringProperty(modelCard, "featureSchemaVersion",
        getStringProperty(modelCard, "feature_schema_version"));
    if (schema != TrainedAnalysisModel::kFeatureSchemaVersion)
        return "incompatible";

    if (artifactFile == juce::File{} || ! artifactFile.existsAsFile())
        return "fallback";

    if (artifactFormat(modelCard) == "onnx")
        return onnx.usable ? "active" : "fallback";

    if (artifactFormat(modelCard) == "native_json")
        return nativeJson.usable ? "active" : "invalid";

    return "fallback";
}

juce::String fallbackReasonFor(const juce::String& status,
                               const juce::File& modelCardFile,
                               const juce::var& modelCard,
                               const juce::File& artifactFile,
                               const NativeJsonModel& nativeJson,
                               const OnnxOutputs& onnx)
{
    if (status == "missing")
        return "No trained analysis model card configured; deterministic native analysis is active";

    if (status == "invalid" && nativeJson.error.isNotEmpty())
        return nativeJson.error;

    if (status == "invalid")
        return "Configured trained model card could not be parsed as JSON";

    if (status == "incompatible")
    {
        const auto schema = getStringProperty(modelCard, "featureSchemaVersion",
            getStringProperty(modelCard, "feature_schema_version", "missing"));
        return "Model feature schema " + schema + " does not match " + TrainedAnalysisModel::kFeatureSchemaVersion;
    }

    if (artifactFile == juce::File{} || ! artifactFile.existsAsFile())
        return "Model card is valid but the exported artifact is missing";

    if (artifactFormat(modelCard) == "onnx")
        return onnx.usable ? "ONNX AnalysisNet inference active" : onnx.error;

    if (artifactFormat(modelCard) == "native_json")
        return "Native C++ JSON inference active";

    juce::ignoreUnused(modelCardFile);
    return "Model card and artifact are valid, but this artifact format is not native C++ yet";
}
} // namespace

juce::var TrainedAnalysisModel::buildRuntimeMetadata(const juce::var& options,
                                                     const juce::File& audioFile,
                                                     const TempoAnalysis& tempo,
                                                     const KeyAnalysis& key,
                                                     const AnalysisFeatureSummary& summary,
                                                     int sampleCount,
                                                     double durationSec)
{
    return evaluate(options, audioFile, tempo, key, summary, {}, sampleCount, durationSec).metadata;
}

TrainedAnalysisEvaluation TrainedAnalysisModel::evaluate(const juce::var& options,
                                                         const juce::File& audioFile,
                                                         const TempoAnalysis& tempo,
                                                         const KeyAnalysis& key,
                                                         const AnalysisFeatureSummary& summary,
                                                         const std::vector<AnalysisFeatureFrame>& featureFrames,
                                                         int sampleCount,
                                                         double durationSec,
                                                         double sampleRate)
{
    const auto rawPath = optionPath(options);
    const auto modelCardFile = resolveModelCardFile(rawPath);
    const auto parsedModelCard = modelCardFile.existsAsFile()
        ? juce::JSON::parse(modelCardFile)
        : juce::var();
    const auto artifactFile = resolveArtifactPath(modelCardFile, parsedModelCard, rawPath);
    const auto format = artifactFormat(parsedModelCard);
    const auto nativeFallbackArtifactFile = format == "onnx"
        ? resolveOptionalArtifactPath(modelCardFile, parsedModelCard, "native_json")
        : juce::File {};
    const auto primaryNativeJsonModel = format == "native_json"
        ? loadNativeJsonModel(artifactFile)
        : NativeJsonModel {};
    const auto fallbackNativeJsonModel = nativeFallbackArtifactFile.existsAsFile()
        ? loadNativeJsonModel(nativeFallbackArtifactFile)
        : NativeJsonModel {};
    const auto onnxOutputs = format == "onnx"
        ? runOnnxModel(artifactFile, parsedModelCard, featureFrames, sampleRate)
        : OnnxOutputs {};

    auto nativeJsonModel = primaryNativeJsonModel;
    auto status = modelStatusFor(modelCardFile, parsedModelCard, artifactFile, nativeJsonModel, onnxOutputs);
    bool useOnnx = format == "onnx" && onnxOutputs.usable && status == "active";
    bool useNativeJson = format == "native_json" && nativeJsonModel.usable && status == "active";
    if (! useOnnx && ! useNativeJson && fallbackNativeJsonModel.usable)
    {
        nativeJsonModel = fallbackNativeJsonModel;
        status = "active";
        useNativeJson = true;
    }
    const auto fallbackReason = useNativeJson && format == "onnx"
        ? juce::String("ONNX unavailable; optional native_json fallback active")
        : fallbackReasonFor(status, modelCardFile, parsedModelCard, artifactFile, nativeJsonModel, onnxOutputs);
    const bool hasValidCard = status == "fallback" || status == "active";
    const bool active = useOnnx || useNativeJson;
    const auto inputs = useNativeJson ? buildNativeInputs(nativeJsonModel, tempo, key, summary) : std::vector<double> {};
    const double cueConfidence = useOnnx ? onnxOutputs.cueConfidence
        : (useNativeJson ? sigmoid(linear(nativeJsonModel.cueWeights, inputs, nativeJsonModel.cueBias)) : 0.0);
    const double sourceQuality = useOnnx ? onnxOutputs.mapperQuality : (useNativeJson
        ? sigmoid(linear(nativeJsonModel.sourceWeights, inputs, nativeJsonModel.sourceBias))
        : clamp01((tempo.confidence * 0.62) + (key.confidence * 0.28) + 0.10));
    const double tempoTrust = useOnnx ? onnxOutputs.tempoTrust
        : (useNativeJson ? sigmoid(linear(nativeJsonModel.tempoWeights, inputs, nativeJsonModel.tempoBias)) : tempo.confidence);
    const double keyTrust = useOnnx ? onnxOutputs.keyTrust
        : (useNativeJson ? sigmoid(linear(nativeJsonModel.keyWeights, inputs, nativeJsonModel.keyBias)) : key.confidence);
    const double smoothingMs = useNativeJson
        ? juce::jlimit(10.0, 500.0, linear(nativeJsonModel.smoothingWeights, inputs, nativeJsonModel.smoothingBase))
        : (useOnnx ? 50.0 : 80.0);
    const auto sourceName = useOnnx ? juce::String(kOnnxSourceName)
        : (useNativeJson ? juce::String("native_trained_json") : juce::String("deterministic_native"));

    const auto modelId = hasValidCard
        ? getStringProperty(parsedModelCard, "modelId", getStringProperty(parsedModelCard, "model_id", kFallbackModelId))
        : juce::String(kFallbackModelId);
    const auto modelVersion = hasValidCard
        ? getStringProperty(parsedModelCard, "modelVersion", getStringProperty(parsedModelCard, "model_version", "0.0.0"))
        : juce::String("0.0.0");

    juce::Array<juce::var> candidateBpms;
    for (const auto& candidate : tempo.candidates)
    {
        candidateBpms.add(juce::var(makeObj({
            { "bpm", candidate.bpm },
            { "displayBpm", std::round(candidate.bpm) },
            { "confidence", candidate.confidence },
            { "relationship", candidate.relationship }
        }).get()));
        if (candidateBpms.size() >= 6)
            break;
    }

    const auto diagnostics = makeObj({
        { "status", status },
        { "configuredPath", rawPath },
        { "modelCardPath", modelCardFile == juce::File{} ? juce::String() : modelCardFile.getFullPathName() },
        { "artifactPath", artifactFile == juce::File{} ? juce::String() : artifactFile.getFullPathName() },
        { "artifactFormat", artifactFormat(parsedModelCard) },
        { "artifactExists", artifactFile != juce::File{} && artifactFile.existsAsFile() },
        { "nativeFallbackArtifactPath", nativeFallbackArtifactFile == juce::File{} ? juce::String() : nativeFallbackArtifactFile.getFullPathName() },
        { "fallbackReason", fallbackReason },
        { "nativeJsonRuntime", true },
        { "onnxRuntimeLinked", static_cast<bool>(STRUKTURE_HAS_ONNX_RUNTIME) },
        { "onnxRuntimeActive", useOnnx },
        { "onnxModelError", onnxOutputs.error },
        { "nativeModelError", nativeJsonModel.error },
        { "audioFile", audioFile.getFileName() },
        { "sampleCount", sampleCount },
        { "sampleRate", sampleRate },
        { "durationSec", durationSec },
        { "nativeTempoConfidence", tempo.confidence },
        { "nativeKeyConfidence", key.confidence },
        { "modelTempoTrust", tempoTrust },
        { "modelKeyTrust", keyTrust },
        { "modelCueConfidence", cueConfidence },
        { "modelSourceQuality", sourceQuality }
    });

    const auto training = makeObj({
        { "modelId", modelId },
        { "modelVersion", modelVersion },
        { "featureSchemaVersion", juce::String(kFeatureSchemaVersion) },
        { "inferenceMode", "offline" },
        { "status", status },
        { "active", active },
        { "diagnostics", juce::var(diagnostics.get()) }
    });

    const auto tempoOutput = makeObj({
        { "nativePrimaryBpm", tempo.primaryBpm },
        { "nativeDisplayBpm", tempo.displayBpm },
        { "nativeConfidence", tempo.confidence },
        { "trainedConfidence", active ? tempoTrust : 0.0 },
        { "lockState", tempo.lockState },
        { "candidateCount", static_cast<int>(tempo.candidates.size()) },
        { "topCandidates", juce::var(candidateBpms) },
        { "modelCanOverride", false }
    });

    const auto keyOutput = makeObj({
        { "nativePrimaryKey", key.primaryKey },
        { "nativeConfidence", key.confidence },
        { "trainedConfidence", active ? keyTrust : 0.0 },
        { "modelCanOverride", false }
    });

    const auto modelOutputs = makeObj({
        { "version", 1 },
        { "source", sourceName },
        { "available", active },
        { "active", active },
        { "status", status },
        { "fallbackReason", fallbackReason },
        { "tempo", juce::var(tempoOutput.get()) },
        { "key", juce::var(keyOutput.get()) },
        { "signalNotes", juce::var(makeObj({
            { "source", sourceName },
            { "trainedCueConfidence", cueConfidence },
            { "nativeCueConfidence", clamp01((tempo.confidence + key.confidence) * 0.5) },
            { "densityModelActive", active },
            { "frameCueConfidence", juce::var(floatsToVarArray(onnxOutputs.frameCueConfidence)) }
        }).get()) },
        { "mapperSources", juce::var(makeObj({
            { "sourceQuality", sourceQuality },
            { "trainedConfidence", active ? sourceQuality : 0.0 },
            { "recommendedSmoothingMs", smoothingMs },
            { "featureProvenance", active ? sourceName : juce::String("native_mir") }
        }).get()) }
    });

    auto metadata = juce::var(makeObj({
        { "training", juce::var(training.get()) },
        { "modelOutputs", juce::var(modelOutputs.get()) }
    }).get());
    return { metadata, onnxOutputs.frameCueConfidence };
}

juce::var TrainedAnalysisModel::buildMapperSourceQuality(double nativeConfidence,
                                                         const juce::String& provenance)
{
    return juce::var(makeObj({
        { "sourceQuality", clamp01(nativeConfidence) },
        { "trainedConfidence", 0.0 },
        { "featureProvenance", provenance },
        { "modelVersion", "native-fallback" }
    }).get());
}

} // namespace strukture::analysis
