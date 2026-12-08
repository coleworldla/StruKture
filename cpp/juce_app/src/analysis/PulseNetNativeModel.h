#pragma once

#include <juce_core/juce_core.h>

#include <vector>

namespace strukture::pulsenet
{

struct PulseNetEventContract
{
    // Holdout-calibrated operating points from
    // docs/PULSENET_V2_CALIBRATION_2026-07-08.json. Keep every native event
    // consumer on these helpers; continuous lanes must continue to use the
    // raw scores below.
    static constexpr float onsetThreshold = 0.45f;
    static constexpr float drumsLikelihoodThreshold = 0.55f;

    static constexpr bool onsetActive(float rawScore) noexcept
    {
        return rawScore >= onsetThreshold;
    }

    static constexpr bool drumsActive(float rawScore) noexcept
    {
        return rawScore >= drumsLikelihoodThreshold;
    }

    static juce::var thresholdsToVar();
};

struct PulseNetValues
{
    float low = 0.0f;
    float mid = 0.0f;
    float high = 0.0f;
    float energy = 0.0f;
    // Raw GRU event confidences remain continuous for ranking, visualization,
    // and review. The corresponding Event fields are thresholded booleans;
    // consumers must not threshold the calibrated envelopes instead.
    float onset = 0.0f;
    bool onsetEvent = false;
    float bassLikelihood = 0.0f;
    float drumsLikelihood = 0.0f;
    bool drumsEvent = false;
    // Continuous feature-regression envelopes are audit/UI aids only. They
    // must never replace the raw event confidences above.
    float onsetEnvelope = 0.0f;
    float drumsEnvelope = 0.0f;
    float vocalLikelihood = 0.0f;
    float otherLikelihood = 0.0f;
    float tempoConfidence = 0.0f;

    juce::var toVar() const;
};

class PulseNetNativeModel
{
public:
    static constexpr const char* kSchema = "strukture.realtime.native_gru.v1";
    static constexpr const char* kSchemaV2 = "strukture.realtime.native_gru.v2";
    static constexpr const char* kFeatureSchemaVersion = "strukture.realtime.values.v1";
    static constexpr const char* kFeatureSchemaVersionV2 = "strukture.realtime.native_gru.v2";
    static constexpr const char* kFeatureValuesSchemaVersionV2 = "strukture.realtime.values.v2";
    static constexpr const char* kCausalEventTargetSchema = "strukture.pulsenet.causal_event_targets.v1";
    static constexpr const char* kCausalThresholdEventExtractionV2 = "causal-threshold-v2";
    static constexpr const char* kCausalEventExtractorV2 =
        "causal_inactive_to_active_threshold_crossing_current_frame_v2";
    static constexpr const char* kCausalThresholdCandidateRuleV2 =
        "causal_inactive_to_active_threshold_crossing";
    static constexpr const char* kCausalFrameEventExtractionV3 = "causal-frame-v3";
    static constexpr const char* kCausalFrameEventExtractorV3 =
        "causal_current_frame_threshold_per_frame_v3";
    static constexpr const char* kCausalFrameCandidateRuleV3 =
        "one_event_per_current_frame_at_or_above_activation_threshold";
    static constexpr const char* kCompositeNativeThresholdProfileSchema =
        "strukture.pulsenet.composite_native_threshold_profile.v1";

    juce::Result loadFromFile(const juce::File& artifactFile);
    juce::Result loadFromJson(const juce::var& artifact);

    void reset();
    PulseNetValues processFrame(const float* features, int featureCount);
    PulseNetValues processFrame(const std::vector<float>& features);

    bool isLoaded() const { return loaded; }
    const juce::String& getModelId() const { return modelId; }
    const juce::String& getModelVersion() const { return modelVersion; }
    const std::vector<juce::String>& getFeatureNames() const { return featureNames; }
    const std::vector<juce::String>& getValueNames() const { return valueNames; }
    int getInputDim() const { return inputDim; }
    int getHiddenDim() const { return hiddenDim; }
    int getOutputDim() const { return outputDim; }
    // The causal temporal front end (strukture.pulsenet.causal_depthwise_multires_front_end.v1):
    // three depthwise dilated 3-tap convolutions over the past frames (left zero padding, no
    // lookahead), silu, concatenated after the raw features — 7 → 28 for the Seed 31 model. The
    // input layer then reads the 28. Its frame history is part of the sequential state and clears
    // with reset(). Artifacts without the block feed the raw features to the input layer as before.
    static constexpr const char* kCausalFrontEndSchema = "strukture.pulsenet.causal_depthwise_multires_front_end.v1";
    bool usesCausalFrontEnd() const { return frontEnd.enabled; }
    int getFrontEndDim() const { return frontEnd.enabled ? frontEnd.outputDim : inputDim; }
    int getFrontEndHistoryFrames() const { return frontEnd.enabled ? frontEnd.historyFrames : 1; }
    // Existing artifacts omit eventThresholdProfile and keep the historical
    // stateless .45/.55 booleans. A promoted dense-causal artifact may embed
    // its frozen profile to opt into either the v2 crossing state machine or
    // the v3 stateless current-frame rule explicitly.
    bool usesCausalEventThresholdProfile() const { return causalEventThresholdProfile.enabled; }
    juce::var eventThresholdsToVar() const;
    juce::var eventThresholdProfileToVar() const;

    // Shared by the production runtime and the app-owned release smoke. Keep
    // the comparison here so boundary evidence exercises the exact code path
    // used for causal-frame-v3 events.
    static bool causalFrameEvent(float score, double activationThreshold) noexcept;

    // Structural/authenticity validation only. Composite development profiles
    // are deliberately not runtime eventThresholdProfile inputs: callers must
    // supply a separately trusted profile ID and must make a distinct,
    // authorization-gated freeze/promotion decision before any activation.
    static juce::Result validateThresholdProfileDocument(
        const juce::var& profile,
        const juce::String& expectedProfileId);

private:
    juce::Result loadCandidateFromJson(const juce::var& artifact);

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

    struct GruLayer
    {
        int hiddenDim = 0;
        std::vector<juce::String> gateOrder;
        std::vector<float> inputWeight;
        std::vector<float> inputBias;
        std::vector<float> hiddenWeight;
        std::vector<float> hiddenBias;
    };

    struct AffineCalibration
    {
        bool enabled = false;
        float scale = 1.0f;
        float bias = 0.0f;
    };

    struct ContinuousEnvelopeCalibration
    {
        bool enabled = false;
        float scale = 1.0f;
        float bias = 0.0f;
        float regressionBias = 0.0f;
        std::vector<float> current;
        std::vector<float> previous;
        std::vector<float> positiveDelta;
        std::vector<float> squared;
        std::vector<float> squareRoot;
    };

    struct CausalFrontEndBranch
    {
        juce::String name;
        int dilation = 1;
        int leftPaddingFrames = 0;
        std::vector<int> offsets;      // frames back, oldest first, the last one 0 (the current frame)
        std::vector<float> weight;     // [channel * kernelSize + tap]
        std::vector<float> bias;       // [channel]
    };

    struct CausalFrontEnd
    {
        bool enabled = false;
        int inputDim = 0;
        int outputDim = 0;
        int kernelSize = 0;
        int historyFrames = 1;         // the deepest left padding + 1 (the current frame)
        std::vector<CausalFrontEndBranch> branches;   // in concatenation order after "raw"
    };

    struct CausalEventThresholdProfile
    {
        enum class EventMode
        {
            statefulThresholdCrossingV2,
            statelessFrameV3,
        };

        bool enabled = false;
        EventMode eventMode = EventMode::statefulThresholdCrossingV2;
        juce::String profileId;
        // Preserve the JSON/final-auditor values exactly. Scores are promoted
        // from float before comparison so app and evaluator share one boundary.
        double releaseRatio = 1.0;
        double onsetActivationThreshold = PulseNetEventContract::onsetThreshold;
        double drumsActivationThreshold = PulseNetEventContract::drumsLikelihoodThreshold;
    };

    static float clamp01(float value);
    static float sigmoid(float value);
    static float silu(float value);
    // in and out must be distinct buffers; out is resized to layer.rows.
    static void dense(const DenseLayer& layer, const std::vector<float>& input, std::vector<float>& out);
    void layerNormInPlace(std::vector<float>& state) const;
    void gruStep(const std::vector<float>& input);
    void setOutput(int index, float value);
    static bool causalEventCrossing(float score,
                                    double activationThreshold,
                                    double releaseThreshold,
                                    bool& active) noexcept;
    float calibratedEnvelope(const std::vector<float>& features,
                             const ContinuousEnvelopeCalibration& calibration) const;

    juce::Result readCausalFrontEnd(const juce::var& value);
    void pushFrontEndHistory(const std::vector<float>& frame);
    void applyCausalFrontEnd(std::vector<float>& out) const;
    static juce::Result readDenseLayer(const juce::var& value, const juce::String& name, DenseLayer& out);
    static juce::Result readLayerNorm(const juce::var& value, int expectedSize, LayerNorm& out);
    static juce::Result readGruLayer(const juce::var& value, int expectedHiddenDim, GruLayer& out);
    juce::Result readOutputCalibration(const juce::var& value);
    juce::Result readEventCalibration(const juce::var& value,
                                      const juce::String& name,
                                      ContinuousEnvelopeCalibration& out);
    juce::Result readCausalEventThresholdProfile(const juce::var& artifact,
                                                 const juce::var& profile);
    static std::vector<float> readFloatArray(const juce::var& value);
    static std::vector<juce::String> readStringArray(const juce::var& value);
    static juce::var objectProperty(const juce::var& value, const juce::Identifier& key);
    static juce::String stringProperty(const juce::var& value, const juce::Identifier& key, const juce::String& fallback = {});
    static float floatProperty(const juce::var& value, const juce::Identifier& key, float fallback = 0.0f);

    bool loaded = false;
    juce::String modelId;
    juce::String modelVersion;
    std::vector<juce::String> featureNames;
    std::vector<juce::String> valueNames;
    int inputDim = 0;
    int hiddenDim = 0;
    int outputDim = 0;

    DenseLayer inputLinear;
    LayerNorm norm;
    GruLayer gru;
    DenseLayer head0;
    DenseLayer head2;
    AffineCalibration midCalibration;
    ContinuousEnvelopeCalibration onsetCalibration;
    ContinuousEnvelopeCalibration drumsCalibration;
    CausalEventThresholdProfile causalEventThresholdProfile;
    CausalFrontEnd frontEnd;
    std::vector<float> frontHistory;   // historyFrames × inputDim ring, zeros after reset()
    int frontHistoryHead = 0;          // slot of the newest frame
    bool onsetEventActive = false;
    bool drumsEventActive = false;
    std::vector<float> hidden;
    PulseNetValues values;
    std::vector<float> previousCalibrationFeatures;
    bool hasPreviousCalibrationFeatures = false;

    // Reused per-frame scratch so steady-state processFrame calls do not
    // allocate (the correlation audit runs this per hop across whole tracks).
    std::vector<float> scratchInput;
    std::vector<float> scratchFront;
    std::vector<float> scratchA;
    std::vector<float> scratchB;
    std::vector<float> hiddenNext;
};

} // namespace strukture::pulsenet
