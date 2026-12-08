// EngineRuntimeOsc.h — Phase 3 of docs/OSC.md.
//
// Owns the BPM/timecode keep-alive cadence on a juce::Timer (message thread).
// JS pushes state via update(); we fan out to a configured route table on
// each tick. Timecode formatting goes through SmpteEngine so the strings
// match exactly what the UI shows.
//
// Tick cadence is owned by C++ — JS does not need to call update() at the
// emission rate. We re-emit the last-known state on every tick.

#pragma once

#include <juce_events/juce_events.h>

#include "OscRouter.h"
#include "SmpteEngine.h"

#include <atomic>
#include <mutex>
#include <vector>

namespace strukture {

class EngineRuntimeOsc : private juce::Timer {
public:
    struct Route {
        juce::String destLabel;          // diagnostics only
        juce::String host;
        int          port = 0;
        juce::String bpmAddress;         // empty → don't send BPM
        juce::String tcAddress;          // empty → don't send timecode
        // Pass 6: when non-empty, every animation lane in the snapshot is
        // emitted as "<laneAddressPrefix>/<lane.slug> <value>". Empty disables
        // animation fanout for this route.
        juce::String laneAddressPrefix;
    };

    // Per-tick animation lane snapshot. JS pushes a list of these in update().
    struct LaneValue {
        juce::String slug;    // already-sluggified lane name (filesystem-safe)
        double       value = 0.0;
    };

    struct OutboundMessage {
        juce::String host;
        int          port = 0;
        juce::String address;
        juce::Array<juce::var> args;
    };

    explicit EngineRuntimeOsc(OscRouter& routerIn);
    ~EngineRuntimeOsc() override;

    // JS contract — see WebBridge::oscEngineConfigure / oscEngineUpdate.
    void configure(bool enabled, int intervalMs, SmpteRate rate,
                   std::vector<Route> routesIn);
    void update(double bpm, double seconds);
    void updateLaneModel(juce::String lanesJson, juce::String animationsJson);
    void updateLanes(std::vector<LaneValue> lanesIn);
    void stop();
    void neutralizeAndStop();

    static std::vector<OutboundMessage> buildOutboundMessages(const std::vector<Route>& routes,
                                                              SmpteRate rate,
                                                              double bpm,
                                                              double seconds,
                                                              const std::vector<LaneValue>& lanes);

    // Used by the app shell to protect a live OSC stream from accidental quit.
    bool isStreaming() const { return isTimerRunning(); }

private:
    void timerCallback() override;
    void emitOnce();   // common tick body

    OscRouter& router;

    std::mutex          mutex;        // guards routes + rate + interval + enabled
    std::vector<Route>  routes;
    SmpteRate           rate          = SmpteRate::Rate_30;
    int                 intervalMs    = 33;     // ~30 Hz default
    bool                enabled       = false;

    std::atomic<double> currentBpm    { 0.0 };
    std::atomic<double> currentSec    { 0.0 };

    // Animation lane snapshot — mutex-guarded because the vector grows/shrinks
    // with the project; cheap copy under lock per tick is fine for tens of lanes.
    std::vector<LaneValue> lanesSnapshot;
    juce::String lanesJson;
    juce::String animationsJson;
};

} // namespace strukture
