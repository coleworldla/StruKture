#pragma once

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_dsp/juce_dsp.h>
#include <juce_events/juce_events.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include "NativeSystemAudioCapture.h"
#include "analysis/MixFeatureTap.h"
#include "analysis/PulseNetNativeModel.h"
#include "timecode/LtcDecoder.h"

#include <atomic>
#include <functional>
#include <memory>
#include <vector>

class NativeRealtimeAudioAnalyzer : public strukture::timecode::LtcInputSource,
                                    private juce::AudioIODeviceCallback,
                                    private juce::Timer
{
public:
    using SnapshotEmitter = std::function<void(juce::var)>;

    NativeRealtimeAudioAnalyzer();
    explicit NativeRealtimeAudioAnalyzer(
        std::unique_ptr<strukture::audio::NativeSystemAudioCapture> systemAudioCapture);
    ~NativeRealtimeAudioAnalyzer() override;

    void setSnapshotEmitter(SnapshotEmitter cb);

    // Native host configuration only. WebBridge supplies the fixed app-owned
    // directory; this value is never accepted from JavaScript or a project.
    // Tests and the hidden app smoke may supply an isolated root before start.
    void setInstalledPulseNetRoot(const juce::File& root);
    static juce::File defaultInstalledPulseNetRoot();
    // The model shipped next to the executable (Models/PulseNet/realtime_values.native.json — the
    // Seed 31 single network, copied there by the build): the fallback when the project names no
    // model and no installed bundle is active. Tests may point it elsewhere before start.
    void setBundledPulseNetModel(const juce::File& artifact);
    static juce::File defaultBundledPulseNetModel();

    juce::var listDevices() const;
    juce::var start(const juce::var& options);
    juce::var stop();
    juce::var snapshot() const;

    // DECK SYNC > MIX: the capture's band levels at 30 frames a second (analysis/MixFeatureTap.h).
    // options: { enable?, channels? (bit n = input n + 1, 0 = all), since?, maxFrames? }.
    // Returns { ok, active, enabled, channels, generation, sampleRate, frameSamples, base, first,
    // next, frames: [full, low, mid, high, ...] }. Message thread.
    juce::var mixFeatures(const juce::var& options);
    strukture::mix::MixFeatureTap& mixFeatureTapForTests() noexcept { return mixFeatureTap; }

    // A listener on the capture's audio thread (ESSENTIA's live analysis): every block the capture
    // delivers, as it arrives. It must not block or allocate.
    class CaptureTap
    {
    public:
        virtual ~CaptureTap() = default;
        virtual void captured(const float* const* channels, int numChannels, int numSamples, double sampleRate) noexcept = 0;
    };
    // One tap at a time; nullptr removes it. Returns once no audio callback is still inside the old
    // one, so the old tap may be destroyed straight after. Any thread but the audio thread.
    void setCaptureTap(CaptureTap* tap) noexcept;

    // LTC (SMPTE linear timecode) read from one channel of the running
    // capture — the TIMECODE panel's "LTC (audio in)" source. The timecode
    // manager owns the channel choice (-1 = off, no CPU spent) and reads the
    // frames from its own timer thread.
    void setLtcChannel(int zeroBasedChannel) override;
    std::optional<strukture::timecode::LtcDecoder::Frame> latestLtcFrame() const override;
    strukture::timecode::LtcInputStatus ltcInputStatus() const override;
    int ltcWinnerIndex() const;

    juce::Result loadPulseNetModel(const juce::File& modelOrCardFile);
    bool isPulseNetModelLoaded() const;
    juce::var processTestFrame(const std::vector<float>& monoSamples, double sampleRate);
    juce::var processTestBlocks(const std::vector<std::vector<float>>& blocks, double sampleRate);
    // Host-less capture path: one multi-channel device block through the same
    // tap the audio callback uses (LTC decoder + mono mix + exact framing).
    juce::var processTestCapturedChannels(const std::vector<std::vector<float>>& channels, double sampleRate);
    juce::var processTestExactSampleClockBlocks(
        const std::vector<std::vector<float>>& blocks,
        double sampleRate,
        bool includeFinalPartial);

    static juce::var exactSampleClockFrameContract(double sampleRate,
                                                   bool includeFinalPartial = true);
    static uint64_t exactFrameQueueCapacityForTests() noexcept;

    static juce::var describeAudioInputDevice(const juce::String& typeName,
                                              const juce::String& deviceName);
    static juce::var buildLoopbackStatus(const juce::Array<juce::var>& inputs);

private:
    struct FeatureState
    {
        double low = 0.0;
        double midLow = 0.0;
        double previous = 0.0;
        bool hasPrevious = false;
    };

    // Raw feature sums handed from the audio thread to the message thread.
    // Accumulated across every block since the last consume so the computed
    // features cover the whole window — no audio is dropped and the results
    // do not depend on the device block size. Kept POD-small so the exchange
    // is a plain copy.
    static constexpr int kFluxFftOrder = 11;
    static constexpr int kFluxFftSize = 1 << kFluxFftOrder;   // 2048
    static constexpr int kFluxHop = kFluxFftSize / 2;         // 50% overlap
    static constexpr int kFluxSlots = 16;                     // per-exchange flux frames
    static constexpr int kFluxHistorySize = 512;              // ~11 s at 48 kHz hop rate
    // Live spectrum published with every snapshot: log-spaced bands 31 Hz – 16 kHz
    // (the UI's ANALYSIS axis), dB-normalised 0..1 over a 36 dB window.
    static constexpr int kSpectrumBands = 64;

    struct FeatureAccumulator
    {
        double sumSquares = 0.0;
        double lowSum = 0.0;
        double midSum = 0.0;
        double highSum = 0.0;
        double derivativeSum = 0.0;
        double peak = 0.0;
        int64_t zeroCrossings = 0;
        int64_t signalSamples = 0;
        int64_t sampleCount = 0;
        double sampleRate = 0.0;
        // Raw (unclamped) spectral-flux values, one per FFT hop, in capture
        // order. kFluxSlots comfortably covers one 15 Hz window plus carry;
        // overflow drops the oldest values (only possible under sustained
        // lock contention).
        std::array<float, kFluxSlots> fluxValues {};
        int fluxCount = 0;
        // per-band peak over the FFT hops in this window (0..1, dB-normalised)
        std::array<float, kSpectrumBands> spectrum {};

        void add(const FeatureAccumulator& other);
        void addFlux(float value);
        void clear();
    };

    struct FeatureFrame
    {
        std::array<float, 6> features {};
        double levelDb = -100.0;
        double peakDb = -100.0;
        double sampleRate = 0.0;
        double signalRatio = 0.0;
        double spectralFlux = 0.0;
        std::array<float, kFluxSlots> fluxValues {};
        int fluxCount = 0;
        std::array<float, kSpectrumBands> spectrum {};
        int64_t numSamples = 0;
        int64_t analysisFrameIndex = -1;
        int64_t startSample = 0;
        bool discontinuityBeforeFrame = false;
    };

    struct CompletedFeatureFrame
    {
        FeatureAccumulator accumulator;
        int64_t analysisFrameIndex = -1;
        int64_t startSample = 0;
        bool discontinuityBeforeFrame = false;
    };

    struct Snapshot
    {
        bool active = false;
        bool modelLoaded = false;
        juce::String modelId;
        juce::String modelVersion;
        juce::String modelInputPath;
        juce::String modelInputSha256;
        int64_t modelInputBytes = 0;
        juce::String modelArtifactPath;
        juce::String modelArtifactSha256;
        int64_t modelArtifactBytes = 0;
        juce::String modelSelectionSource = "none";
        // which rule produced onset / drumsLikelihood and their events: "model" (an accepted event
        // threshold profile, or the experimental toggle), "dsp" (the analyzer's heuristic lanes — the
        // shipped Seed 31 network's onset / drums failed acceptance, so they stay off by default),
        // "none" (no model loaded)
        juce::String modelEventSource = "none";
        bool modelFrontEnd = false;            // the loaded artifact carries the causal 7 -> 28 front end
        juce::String bundleId;
        juce::String activationId;
        juce::String deviceName;
        juce::String deviceType;
        juce::String routeType;
        juce::String captureBackend;
        juce::String endpointId;
        juce::String permission = "not_applicable";
        juce::String status = "idle";
        juce::String error;
        double sampleRate = 0.0;
        double latencyMs = 0.0;
        int blockSize = 0;
        int inputChannels = 0;
        bool nativeSystemAudio = false;
        int64_t framesProcessed = 0;
        int64_t silentFrames = 0;
        int64_t discontinuities = 0;
        int64_t analysisStreamGeneration = 0;
        int64_t analysisFrameIndex = -1;
        int64_t analysisFrameStartSample = 0;
        int64_t analysisFrameNumSamples = 0;
        int64_t onsetEventCount = 0;
        int64_t drumsEventCount = 0;
        int64_t analysisDiscontinuityCount = 0;
        int64_t sequentialStateResetCount = 0;
        bool discontinuityBeforeFrame = false;
        double levelDb = -100.0;
        double peakDb = -100.0;
        double signalRatio = 0.0;
        double spectralFlux = 0.0;
        double tempoBpm = 0.0;
        bool datasetCaptureActive = false;
        juce::String datasetStatus = "idle";
        juce::String datasetSessionId;
        juce::String datasetDirectory;
        juce::String datasetWavPath;
        juce::String datasetFeaturePath;
        juce::String datasetManifestPath;
        int64_t datasetFeatureRecords = 0;
        int64_t datasetDroppedFrames = 0;
        std::array<float, 6> features {};
        strukture::pulsenet::PulseNetValues values;
        std::array<float, kSpectrumBands> spectrum {};
    };

    struct DatasetCaptureState
    {
        bool requested = false;
        bool active = false;
        juce::String status = "idle";
        juce::String sessionId;
        juce::String captureSource = "system_loopback";
        juce::String routeType;
        juce::String loopbackHint;
        juce::String deviceName;
        juce::String deviceType;
        juce::String captureBackend;
        juce::String endpointId;
        juce::String permission;
        double latencyMs = 0.0;
        juce::String startWallClock;
        juce::String stopWallClock;
        juce::File rootDir;
        juce::File sessionDir;
        juce::File wavFile;
        juce::File featureFile;
        juce::File manifestFile;
        double sampleRate = 0.0;
        int inputChannels = 0;
        int64_t wavSamples = 0;
        int64_t featureStartSample = 0;
        int64_t featureRecords = 0;
    };

    void audioDeviceIOCallbackWithContext(const float* const* inputChannelData,
                                          int numInputChannels,
                                          float* const* outputChannelData,
                                          int numOutputChannels,
                                          int numSamples,
                                          const juce::AudioIODeviceCallbackContext& context) override;
    void audioDeviceAboutToStart(juce::AudioIODevice* device) override;
    void audioDeviceStopped() override;
    void timerCallback() override;

    static juce::String routeTypeForDeviceName(const juce::String& name);
    static juce::String loopbackHintForDeviceName(const juce::String& name);
    static bool findSystemLoopbackInput(juce::String& typeName, juce::String& deviceName);
    static juce::var describeNativeSystemAudioEndpoint(
        const strukture::audio::NativeSystemAudioEndpoint& endpoint,
        const juce::String& backend);
    static juce::var makeObj(std::initializer_list<std::pair<juce::Identifier, juce::var>> props);
    static double dbFor(double value);
    static float clamp01(double value);
    static juce::File resolvePulseNetArtifact(const juce::File& modelOrCardFile,
                                              const juce::var& parsedModelCard);
    static juce::String isoNow();
    static juce::String safeSessionId(juce::String sessionId);
    static juce::File defaultDatasetRoot();

    void accumulateFromMono(const float* monoSamples, size_t count, FeatureAccumulator& accum);
    void processCapturedBlock(const float* const* inputChannelData,
                              int numInputChannels,
                              int numSamples,
                              double sampleRate);
    static void nativeSystemAudioCallback(void* context,
                                          const float* const* inputChannelData,
                                          int numInputChannels,
                                          int numSamples,
                                          double sampleRate);
    void resetCaptureProcessingState(int blockSize, double sampleRate);
    void refreshNativeStreamInfo();
    void accumulateFlux(const float* monoSamples, size_t count, FeatureAccumulator& accum);
    float computeFluxFrame(FeatureAccumulator& accum);
    void accumulateExactSampleClock(const float* monoSamples, size_t count, double sampleRate);
    bool enqueueCompletedFrame(const CompletedFeatureFrame& frame);
    bool dequeueCompletedFrame(CompletedFeatureFrame& frame);
    int drainCompletedFrames();
    bool flushExactFinalPartial();
    void markExactDiscontinuity(bool queueOverflow) noexcept;
    void emitCurrentSnapshot();
    juce::Result loadInstalledPulseNetModel();
    static FeatureFrame frameFromAccumulator(const FeatureAccumulator& accum);
    static FeatureFrame frameFromCompleted(const CompletedFeatureFrame& completed);
    void applyFeatureFrame(const FeatureFrame& frame);
    void updateTempoEstimate(const FeatureFrame& frame);
    juce::var snapshotToVar(const Snapshot& source) const;
    void clearPulseNetModelState(const juce::String& error = {});
    juce::Result beginDatasetCapture(const juce::var& options, const Snapshot& deviceSnapshot);
    void writeDatasetFeatureRecord(const FeatureFrame& frame);
    juce::var buildDatasetManifest() const;
    void finishDatasetCapture();
    void syncDatasetSnapshotFields();

    mutable juce::CriticalSection stateLock;
    mutable juce::CriticalSection datasetLock;
    juce::AudioDeviceManager deviceManager;
    std::unique_ptr<strukture::audio::NativeSystemAudioCapture> nativeSystemAudioCapture;
    Snapshot snapshotState;
    SnapshotEmitter emitter;
    juce::File installedPulseNetRoot;
    juce::File bundledPulseNetModel = defaultBundledPulseNetModel();
    // start option experimentalModelEvents: read the model's onset / drums lanes and events even when
    // the artifact carries no accepted event threshold profile (Settings > MODELS toggle)
    bool modelEventsExperimental = false;
    FeatureState featureState;              // audio-thread only while running
    strukture::pulsenet::PulseNetNativeModel pulseNet;  // message-thread only
    std::atomic<bool> active { false };
    std::atomic<bool> usingNativeSystemAudio { false };
    bool testCapturePrepared = false;

    // Audio-thread scratch, preallocated in audioDeviceAboutToStart so the
    // realtime callback never touches the heap.
    std::vector<float> monoScratch;
    std::atomic<double> deviceRate { 0.0 };

    // LTC tap: fed the chosen capture channel on the audio thread, read by the
    // timecode manager. Never allocates after construction.
    // one decoder per input (auto mode runs them all; a fixed channel uses its own slot)
    std::array<strukture::timecode::LtcDecoder, strukture::timecode::kLtcMaxAutoChannels> ltcDecoders;
    std::atomic<int> ltcChannelIndex { -1 };
    std::atomic<int> ltcActiveChannels { 0 };

    // DECK SYNC > MIX: fed every capture block on the audio thread while enabled.
    strukture::mix::MixFeatureTap mixFeatureTap;
    std::atomic<CaptureTap*> captureTap { nullptr };
    std::atomic<int> captureTapCalls { 0 };

    // Exact sample-clock framing is produced on the audio thread and passed to
    // the message thread through a bounded SPSC queue. Frame boundaries are
    // floor(i * sampleRate / 15), independent of callback/timer chunking.
    static constexpr uint64_t kCompletedFrameQueueCapacity = 256;
    FeatureAccumulator exactFrameAccumulator;  // audio-thread only while live
    int64_t exactFrameSampleRate = 0;
    int64_t exactRateFrameIndex = 0;
    int64_t exactNextAnalysisFrameIndex = 0;
    int64_t exactSamplesSeen = 0;
    int64_t exactStreamSampleOffset = 0;
    std::array<CompletedFeatureFrame, kCompletedFrameQueueCapacity> completedFrameQueue {};
    std::atomic<uint64_t> completedFrameWrite { 0 };
    std::atomic<uint64_t> completedFrameRead { 0 };
    std::atomic<bool> exactDiscontinuityPending { false };
    std::atomic<int64_t> queueOverflowDroppedFramesTotal { 0 };
    std::atomic<int64_t> framesProcessedTotal { 0 };
    // Monotonic for this analyzer instance and deliberately not reset with a
    // capture session. It lets consumers reject a late final frame from the
    // previous session after a restart resets frame/event counters to zero.
    std::atomic<int64_t> analysisStreamGenerationCounter { 0 };

    // Spectral flux: fixed-size FFT machinery preallocated at construction so
    // the audio thread never allocates. Audio-thread only while running (the
    // test path drives it from the message thread with no device active).
    juce::dsp::FFT fluxFft { kFluxFftOrder };
    std::vector<float> fluxWindowTable;
    std::vector<float> fluxFillBuffer;
    std::vector<float> fluxFftData;
    std::vector<float> fluxPrevMagnitudes;
    size_t fluxFillCount = 0;
    bool fluxHasPrev = false;

    // Tempo tracking over the flux envelope. Message-thread only.
    std::array<float, kFluxHistorySize> fluxHistory {};
    int fluxHistoryCount = 0;
    int fluxHistoryHead = 0;
    std::vector<float> tempoScratch;
    double smoothedBpm = 0.0;
    double trackedTempoConfidence = 0.0;

    DatasetCaptureState datasetCapture;
    std::unique_ptr<juce::TimeSliceThread> datasetWriterThread;
    std::unique_ptr<juce::AudioFormatWriter::ThreadedWriter> datasetThreadedWriter;
    std::atomic<juce::AudioFormatWriter::ThreadedWriter*> activeDatasetWriter { nullptr };
    std::atomic<int64_t> datasetWavSamplesTotal { 0 };
    std::atomic<int64_t> datasetDroppedFramesTotal { 0 };
    std::unique_ptr<juce::FileOutputStream> datasetFeatureStream;
    double datasetStartHostMs = 0.0;
};
