// NativeEngineRuntime.h
//
// Owns StruKture's live transport/runtime clock in C++ and calls Rust for the
// deterministic sync/lane math. The WebView configures this runtime and
// receives snapshots, but browser JavaScript is no longer the source of truth
// for engine time while the native shell is available.

#pragma once

#include <juce_events/juce_events.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include "EngineRuntimeOsc.h"
#include "SmpteEngine.h"

#include <functional>
#include <mutex>

namespace strukture {

class NativeEngineRuntime : private juce::Timer {
public:
    using SnapshotEmitter = std::function<void(juce::var)>;

    explicit NativeEngineRuntime(EngineRuntimeOsc& oscRuntimeIn);
    ~NativeEngineRuntime() override;

    void setSnapshotEmitter(SnapshotEmitter cb);
    juce::var configure(const juce::var& config);
    juce::var setTransport(const juce::var& transport);
    juce::var snapshot();
    void stop();

private:
    struct Config {
        double durationSeconds = 60.0;
        double bpm = 120.0;
        double originalBpm = 120.0;
        int beatsPerBar = 4;
        int phraseBars = 8;
        SmpteRate smpteRate = SmpteRate::Rate_30;
        bool loopEnabled = false;
        double loopInSec = 0.0;
        double loopOutSec = 60.0;
        juce::String animationLanesJson;
        juce::String animationsJson;
    };

    struct Transport {
        bool playing = false;
        double seconds = 0.0;
        double startedAtMs = 0.0;
        double startedAtSeconds = 0.0;
    };

    void timerCallback() override;
    juce::var buildSnapshotLocked(double nowMs);
    void emitSnapshot();
    static double getNumberProperty(const juce::DynamicObject& obj, const juce::Identifier& key, double fallback);
    static int getIntProperty(const juce::DynamicObject& obj, const juce::Identifier& key, int fallback);

    EngineRuntimeOsc& oscRuntime;
    SnapshotEmitter emitter;
    std::mutex mutex;
    Config config;
    Transport transport;
    juce::var lastSnapshot;

#if STRUKTURE_USE_RUST_CORE
    struct RustContext;
    std::unique_ptr<RustContext> rust;
#endif
};

} // namespace strukture
