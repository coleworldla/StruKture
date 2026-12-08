#pragma once

#include <juce_core/juce_core.h>

#include <vector>

namespace strukture::sectionnet
{

struct SectionRegion
{
    double startSec = 0.0;
    double endSec = 0.0;
    int classIndex = 0;
    juce::String className;
    float confidence = 0.0f;
};

struct SectionNetInference
{
    std::vector<float> boundaryLogits;
    std::vector<float> boundaryProbabilities;
    std::vector<std::vector<float>> classLogits;
    std::vector<std::vector<float>> classProbabilities;
    std::vector<int> classIndices;
    std::vector<double> decodedBoundaries;
    std::vector<SectionRegion> sections;

    juce::var toVar(const juce::String& modelId,
                    const juce::String& modelVersion,
                    const juce::String& runtimeStatus,
                    const juce::String& modelPath,
                    const juce::String& modelSha256) const;
};

class SectionNetNativeModel
{
public:
    static constexpr const char* kSchema = "strukture.sectionnet.native_model.v2";
    static constexpr const char* kArtifactFormat = "native_bigru_json";
    static constexpr const char* kModelId = "strukture_sectionnet";
    static constexpr const char* kRecordSchema = "strukture.sectionnet.beat_records.v2";
    static constexpr const char* kIntegratedStatus = "integrated";
    static constexpr int kInputDim = 35;
    static constexpr int kClassCount = 6;

    juce::Result loadFromFile(const juce::File& artifactFile);
    juce::Result loadFromJson(const juce::var& artifact);

    juce::Result infer(const std::vector<std::vector<float>>& features,
                       const std::vector<double>& beats,
                       double durationSec,
                       SectionNetInference& out) const;

    static std::vector<double> fractionArgmaxBoundaries(const std::vector<double>& beats,
                                                         const std::vector<float>& scores,
                                                         double durationSec);

    bool isLoaded() const { return loaded; }
    int getInputDim() const { return inputDim; }
    int getHiddenDim() const { return hiddenDim; }
    int getClassCount() const { return classCount; }
    const juce::String& getModelId() const { return modelId; }
    const juce::String& getModelVersion() const { return modelVersion; }
    const juce::String& getRuntimeStatus() const { return runtimeStatus; }
    const juce::String& getSourcePath() const { return sourcePath; }
    const juce::String& getSourceSha256() const { return sourceSha256; }
    const std::vector<juce::String>& getFeatureNames() const { return featureNames; }
    const std::vector<juce::String>& getSectionClasses() const { return sectionClasses; }

private:
    struct DenseLayer
    {
        int rows = 0;
        int cols = 0;
        std::vector<float> weight;
        std::vector<float> bias;
    };

    struct LayerNorm
    {
        float eps = 1.0e-5f;
        std::vector<float> weight;
        std::vector<float> bias;
    };

    struct GruDirection
    {
        int inputRows = 0;
        int inputCols = 0;
        int hiddenRows = 0;
        int hiddenCols = 0;
        std::vector<float> inputWeight;
        std::vector<float> inputBias;
        std::vector<float> hiddenWeight;
        std::vector<float> hiddenBias;
    };

    static juce::Result readDense(const juce::var& value,
                                  const juce::String& name,
                                  int expectedRows,
                                  int expectedCols,
                                  DenseLayer& out);
    static juce::Result readLayerNorm(const juce::var& value, int expectedSize, LayerNorm& out);
    static juce::Result readGruDirection(const juce::var& value,
                                         const juce::String& name,
                                         int expectedInputDim,
                                         int expectedHiddenDim,
                                         GruDirection& out);
    static juce::Result readFiniteArray(const juce::var& value,
                                        const juce::String& name,
                                        size_t expectedSize,
                                        std::vector<float>& out);
    static juce::var property(const juce::var& value, const juce::Identifier& key);
    static juce::String stringProperty(const juce::var& value, const juce::Identifier& key);
    static int intProperty(const juce::var& value, const juce::Identifier& key);
    static float floatProperty(const juce::var& value, const juce::Identifier& key, float fallback = 0.0f);
    static std::vector<juce::String> readStrings(const juce::var& value);
    static void dense(const DenseLayer& layer, const std::vector<float>& input, std::vector<float>& output);
    static std::vector<float> layerNorm(const std::vector<float>& input, const LayerNorm& norm);
    static std::vector<std::vector<float>> runDirection(const std::vector<std::vector<float>>& inputs,
                                                         const GruDirection& direction,
                                                         int hiddenDim,
                                                         bool reverse);
    static float sigmoid(float value);
    static std::vector<float> softmax(const std::vector<float>& logits);
    static std::vector<SectionRegion> buildSections(const std::vector<double>& boundaries,
                                                     const std::vector<double>& beats,
                                                     const std::vector<std::vector<float>>& classProbabilities,
                                                     const std::vector<juce::String>& sectionClasses,
                                                     double durationSec);
    juce::Result loadValidatedJson(const juce::var& artifact);
    void resetState();

    bool loaded = false;
    int inputDim = 0;
    int hiddenDim = 0;
    int classCount = 0;
    juce::String modelId;
    juce::String modelVersion;
    juce::String runtimeStatus;
    juce::String sourcePath;
    juce::String sourceSha256;
    std::vector<juce::String> featureNames;
    std::vector<juce::String> sectionClasses;
    LayerNorm inputNorm;
    GruDirection forward;
    GruDirection reverse;
    DenseLayer boundaryHead;
    DenseLayer classHead;
};

} // namespace strukture::sectionnet
