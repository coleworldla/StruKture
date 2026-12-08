// NativeLtcOutput.h — LTC out of StruKture's own audio engine onto a chosen output device [0.38.1].
//
// The web page's LTC (Web Audio) reaches a chosen device only where AudioContext.setSinkId exists: WebView2 on Windows
// has it, macOS WebKit does not. This plays the generator's show clock as LTC through JUCE instead, so a Mac's LTC can
// go into "StruKture TC Out" (its own virtual cable) or any interface output. The waveform stays continuous: drift
// against the show clock is nudged out (±0.3 % of rate), only a real jump (a seek, a song change) re-anchors it.
// The clock it follows already carries the Timecode lead (the generator does), so no lead is added here.
#pragma once

#include "SmpteEngine.h"
#include "timecode/LtcRenderer.h"

#include <juce_audio_devices/juce_audio_devices.h>

#include <atomic>
#include <functional>
#include <mutex>

namespace strukture::backup { class OutputGate; }

namespace strukture::timecode {

class NativeLtcOutput final : private juce::AudioIODeviceCallback, private juce::ChangeListener {
public:
    /** The show clock at a wall time (ms, Time::getMillisecondCounterHiRes): where it is, whether it runs, its rate.
        busy = it could not be read this instant (its owner was publishing it): the last one, run on, stands in. */
    struct Clock {
        bool valid = false;
        double seconds = 0.0;
        bool running = false;
        SmpteRate rate = SmpteRate::Rate_30;
        bool hold = true;
        bool busy = false;
    };
    using ClockSource = std::function<Clock(double atMs)>;

    explicit NativeLtcOutput(ClockSource source);
    ~NativeLtcOutput() override;

    /** {outputs: [{type, name}]} — every output device of every device type */
    juce::var listDevices();
    /** {enabled, device ("" = the default output), channel ("both" | "1".."8"), levelDb, reopen} → status */
    juce::var configure(const juce::var& config);
    /** {state, device, deviceType, sampleRate, outputLatencyMs, channels, channel, error, renderedFrames, callbackLoad (0..1, -1 no device), xruns (-1 no device)} */
    juce::var status() const;
    /** TIMECODE OUT dots [0.40.0]: what the audio callback rendered last, from atomics only (no lock):
        {clock: "none" | "silent" | "hold" | "running" | "fallback" | "held" (BACKUP's gate zeroed it, 0.43.0) | "" (nothing
         rendered yet), errMs (the waveform minus the
         Generator's clock at the last running block, before its correction, ms), speed (its nudge, 0.997…1.003), jumps (re-anchors of
         a waveform already running: a seek, a song change, a drift past 40 ms — the first anchor after a start, a HOLD or a silence is
         not one), lastJumpAgeMs (null = none), lastJumpErrMs, lastBlockAgeMs (null = no block yet), renderedFrames}.
        Ages are in the heard domain renderBlock's atMs is in: heardNowMs = wall ms + the output latency. */
    juce::var health(double heardNowMs) const;
    juce::var health() const;   // health(Time::getMillisecondCounterHiRes() + outputLatencyMs)

    /** Tests: render a block as the device callback would, at a given wall time and sample rate (no device). */
    void renderForTest(float* out, int frames, double atMs, double sampleRate);

    /** BACKUP [0.43.0], G4: the OutputGate's ltcNative flag (OutputGate::flag) - while it reads true every block is
     *  rendered and then zeroed, so the waveform stays anchored for a takeover (no jump at the release). `counter`: the
     *  gate each held block is counted on (ltcBlocks), or nullptr. Set before the device opens. */
    void setHoldFlag(const std::atomic<bool>* flag, const backup::OutputGate* counter = nullptr);

private:
    void audioDeviceIOCallbackWithContext(const float* const* inputs, int numInputs, float* const* outputs, int numOutputs,
                                          int numSamples, const juce::AudioIODeviceCallbackContext& context) override;
    void audioDeviceAboutToStart(juce::AudioIODevice* device) override;
    void audioDeviceStopped() override;
    void changeListenerCallback(juce::ChangeBroadcaster*) override;
    /** the one exit every block leaves through: the waveform rendered, then zeroed while BACKUP's gate holds it (G4) */
    void renderBlock(float* mono, int frames, double atMs, double sampleRate);
    void renderClock(float* mono, int frames, double atMs, double sampleRate);
    void openLocked();
    void closeLocked();
    juce::var statusLocked() const;

    ClockSource clock;
    juce::AudioDeviceManager manager;
    mutable std::mutex configMutex;
    juce::String deviceName;      // the device asked for ("" = the default output); written on the message thread
    juce::String deviceType;
    juce::String lastError;
    std::atomic<bool> enabled { false };
    std::atomic<int> channel { 0 };     // 0 = every channel, n = only output n (1-based)
    std::atomic<float> amp { 0.316f };
    std::atomic<double> outputLatencyMs { 0.0 };
    std::atomic<double> sampleRate { 0.0 };
    std::atomic<int> deviceChannels { 0 };
    std::atomic<uint64_t> renderedFrames { 0 };
    // false while JUCE has fallen back to another device (the one asked for went away): silence, never the speakers
    std::atomic<bool> onAskedDevice { true };
    // BACKUP's G4 hold and the gate its held blocks are counted on (neither owned; nullptr = never held) [0.43.0]
    std::atomic<const std::atomic<bool>*> holdFlag { nullptr };
    std::atomic<const backup::OutputGate*> holdCounter { nullptr };

    // the TIMECODE OUT dots' reading [0.40.0], written by the audio callback only; kHeld: BACKUP's gate zeroed it [0.43.0]
    enum ClockState : int { kNotRendered = 0, kNone = 1, kSilent = 2, kHold = 3, kRunning = 4, kFallback = 5, kHeld = 6 };
    std::atomic<int> clockState { kNotRendered };
    std::atomic<double> lastErrMs { 0.0 }, lastSpeed { 1.0 }, lastJumpAtMs { 0.0 }, lastJumpErrMs { 0.0 }, lastBlockAtMs { 0.0 };
    std::atomic<uint64_t> jumpCount { 0 };

    // audio-thread state: where the waveform is (show seconds at the next sample) and how fast it runs
    LtcRenderer renderer;
    double tau = 0.0;
    bool anchored = false;
    double holdPhase = 0.0;
    Clock lastClock;
    double lastClockAtMs = 0.0;
    juce::HeapBlock<float> scratch;
    int scratchSize = 0;
};

} // namespace strukture::timecode
