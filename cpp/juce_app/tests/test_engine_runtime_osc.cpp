// test_engine_runtime_osc.cpp — runtime fanout contract.
//
// Asserts the production outbound OSC message plan without relying on local UDP
// receiver permissions, then smoke-pumps the timer path on the JUCE message
// thread.

#include "EngineRuntimeOsc.h"
#include "OscRouter.h"
#include "SmpteEngine.h"

#include <juce_events/juce_events.h>

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <vector>

namespace
{
bool fail(const char* message)
{
    std::cerr << "FAIL: " << message << "\n";
    return false;
}

bool hasAddress(const std::vector<strukture::EngineRuntimeOsc::OutboundMessage>& messages,
                const juce::String& address)
{
    return std::find_if(messages.begin(), messages.end(), [&](const auto& message) {
        return message.address == address;
    }) != messages.end();
}
}

class PlayheadDriver : public juce::Timer {
public:
    PlayheadDriver(strukture::EngineRuntimeOsc& e) : engine(e) { startTimer(100); }
    void timerCallback() override {
        engine.update(120.0 + iter, iter * 0.5);
        // Pass 6: also push a sliding lane snapshot — two lanes, both
        // climbing as the test progresses so we can see fanout in the listener.
        std::vector<strukture::EngineRuntimeOsc::LaneValue> lanes;
        lanes.push_back({ "opacity",  static_cast<double>(iter) * 0.1 });
        lanes.push_back({ "scale",    1.0 + static_cast<double>(iter) * 0.05 });
        engine.updateLanes(std::move(lanes));
        if (++iter > 7) {
            stopTimer();
            // Give EngineRuntimeOsc one more tick to fire with final state,
            // then exit the dispatch loop on the next message-thread cycle.
            juce::Timer::callAfterDelay(150, [] {
                juce::MessageManager::getInstance()->stopDispatchLoop();
            });
        }
    }
private:
    int iter = 0;
    strukture::EngineRuntimeOsc& engine;
};

int main(int argc, char** argv) {
    const int port = (argc > 1) ? std::atoi(argv[1]) : 19007;

    juce::ScopedJuceInitialiser_GUI init;     // boots the JUCE message thread

    strukture::OscRouter router;
    strukture::EngineRuntimeOsc engine(router);

    std::vector<strukture::EngineRuntimeOsc::Route> routes;
    routes.push_back({
        /* destLabel         */ "smoke",
        /* host              */ "127.0.0.1",
        /* port              */ port,
        /* bpmAddress        */ "/td/bpm",
        /* tcAddress         */ "/td/tc",
        /* laneAddressPrefix */ "/td/anim",
    });

    const std::vector<strukture::EngineRuntimeOsc::LaneValue> plannedLanes {
        { "opacity", 0.25 },
        { "scale", 1.25 },
    };
    const auto plannedMessages = strukture::EngineRuntimeOsc::buildOutboundMessages(
        routes, strukture::SmpteRate::Rate_30, 120.0, 0.5, plannedLanes);
    if (plannedMessages.size() != 6)
        return fail("runtime OSC fanout should plan BPM, TC, seconds, hmsf, and two lane messages") ? 0 : 1;
    if (! hasAddress(plannedMessages, "/td/bpm") ||
        ! hasAddress(plannedMessages, "/td/tc") ||
        ! hasAddress(plannedMessages, "/td/tc/seconds") ||
        ! hasAddress(plannedMessages, "/td/tc/hmsf") ||
        ! hasAddress(plannedMessages, "/td/anim/opacity") ||
        ! hasAddress(plannedMessages, "/td/anim/scale"))
        return fail("runtime OSC fanout planned the wrong addresses") ? 0 : 1;

    engine.update(120.0, 0.0);
    engine.updateLanes(plannedLanes);
    engine.configure(/*enabled*/ true, /*intervalMs*/ 100,
                     strukture::SmpteRate::Rate_30, routes);

    PlayheadDriver driver(engine);

    // runDispatchLoop() in JUCE 8 returns immediately on macOS for console
    // apps without a Cocoa run loop. Pump the message queue manually with a
    // bounded duration so timers actually fire.
    auto* mm = juce::MessageManager::getInstance();
    const double endMs = juce::Time::getMillisecondCounterHiRes() + 1200.0;
    while (juce::Time::getMillisecondCounterHiRes() < endMs) {
        if (! mm->runDispatchLoopUntil(50)) break;
    }

    engine.stop();
    std::cout << "PASS engine runtime OSC fanout contract\n";
    return 0;
}
