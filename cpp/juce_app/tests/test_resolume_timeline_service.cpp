#include "../src/ResolumeTimelineService.h"
#include <cmath>
#include <cstdlib>
#include <chrono>
#include <iostream>
#include <thread>

using strukture::ResolumeTimelineService;
using juce::Array;
using juce::var;

namespace {
void expect(bool condition, const char* message) {
    if (! condition) { std::cerr << "FAIL: " << message << '\n'; std::exit(1); }
}
bool near(double a, double b) { return std::abs(a - b) < 0.000001; }
}

int main(int argc, char** argv) {
    if (argc == 3 && juce::String(argv[1]).startsWith("--mock-")) {
        const juce::String mode(argv[1]);
        // --mock-retarget: an edit while LIVE — a second program replaces the first mid-song without LIVE going off
        const bool retarget = mode == "--mock-retarget";
        // --mock-mixer: Arena pushes a composition with new mixer parameters mid-LIVE (a keyed blend mode);
        // --mock-deck: Arena switches decks mid-LIVE
        const bool mixer = mode == "--mock-mixer", deckChange = mode == "--mock-deck";
        // --mock-lag: Arena shows a connect or clear a moment after it answers it, like the real one does
        const bool lag = mode == "--mock-lag";
        const bool allMuted = mode != "--mock-live" && ! retarget && ! mixer && ! deckChange && ! lag;
        const bool foreignReplacement = mode == "--mock-foreign";
        const int port = juce::String(argv[2]).getIntValue();
        expect(port > 0 && port != 8080, "mock output test cannot target the live Arena port");
        ResolumeTimelineService probe;
        probe.connect("127.0.0.1", port);
        var state;
        for (int i = 0; i < 100; ++i) {
            state = probe.snapshot();
            if (static_cast<bool>(state.getProperty("connected", false)) && state.getProperty("composition", {}).isObject()) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(25));
        }
        expect(state.getProperty("composition", {}).isObject(), "fake server composition received");
        auto program = juce::JSON::parse(R"({"deckId":"1","durationSec":1,"globals":[{"parameterId":"140","sampleRate":60,"step":false,"samples":[0.25,0.25]}],"placements":[{"id":"clip","kind":"clip","clipId":"20","layerId":"10","positionParameterId":"100","directionParameterId":"101","startSec":0.05,"endSec":0.2,"tracks":[{"parameterId":"100","sampleRate":60,"step":false,"samples":[0,16.6667,33.3333,50,66.6667,83.3333,100,116.6667,133.3333,150]}]},{"id":"effectA","kind":"composition-effect","effectId":"30","bypassParameterId":"130","startSec":0.02,"endSec":0.18,"tracks":[]},{"id":"effectB","kind":"composition-effect","effectId":"30","bypassParameterId":"130","startSec":0.15,"endSec":0.35,"tracks":[]},{"id":"mutedFX","kind":"composition-effect","effectId":"30","bypassParameterId":"130","startSec":0.45,"endSec":0.7,"muted":true,"tracks":[]}]})");
        if (allMuted) {
            auto actor = (*program.getProperty("placements", {}).getArray())[0];
            actor.getDynamicObject()->setProperty("muted", true);
            actor.getDynamicObject()->setProperty("startSec", 0.0);
            actor.getDynamicObject()->setProperty("endSec", 1.0);
            program.getDynamicObject()->setProperty("placements", Array<var> { actor });
            program.getDynamicObject()->setProperty("globals", Array<var>());
        }
        program.getDynamicObject()->setProperty("generation", state.getProperty("generation", 0));
        expect(probe.setProgram(program).getProperty("error", {}).toString().isEmpty(), "fake program accepted");
        probe.setTransport(juce::JSON::parse(R"({"positionSec":0,"durationSec":1,"playing":false,"rate":1,"loopEnabled":false})"));
        probe.arm(true);
        for (int i = 0; i < 100; ++i) {
            state = probe.snapshot();
            if (static_cast<int>(state.getProperty("sentFrames", 0)) > 0) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        expect(static_cast<bool>(state.getProperty("armed", false)), "LIVE can arm in an initial gap or all-muted timeline");
        probe.setTransport(juce::JSON::parse(R"({"positionSec":0,"durationSec":1,"playing":true,"rate":1,"loopEnabled":false})"));
        bool swapped = false;
        for (int i = 0; i < 150; ++i) {
            state = probe.snapshot();
            const auto position = static_cast<double>(state.getProperty("positionSec", 0));
            if (retarget && ! swapped && position >= 0.25) {
                // the song-wide lane is gone, the effect window and the clip moved later
                auto edited = juce::JSON::parse(R"({"deckId":"1","durationSec":1,"globals":[],"placements":[{"id":"clip","kind":"clip","clipId":"20","layerId":"10","positionParameterId":"100","directionParameterId":"101","startSec":0.6,"endSec":0.75,"tracks":[{"parameterId":"100","sampleRate":60,"step":false,"samples":[0,16.6667,33.3333,50,66.6667,83.3333,100,116.6667,133.3333,150]}]},{"id":"effectA","kind":"composition-effect","effectId":"30","bypassParameterId":"130","startSec":0.45,"endSec":0.55,"tracks":[]}]})");
                edited.getDynamicObject()->setProperty("generation", state.getProperty("generation", 0));
                expect(probe.setProgram(edited).getProperty("error", {}).toString().isEmpty(), "an edited program is accepted while LIVE");
                swapped = true;
            }
            if (position >= (retarget ? 0.9 : 0.6)) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        if (retarget) {
            expect(swapped, "the edit reached the native scheduler mid-song");
            expect(static_cast<bool>(state.getProperty("armed", false)), "LIVE stays on through an edit");
            expect(state.getProperty("error", {}).toString().isEmpty(), "an edit while LIVE raises no error");
        }
        if (deckChange) {
            expect(! probe.isArmed(), "a deck switch under LIVE turns LIVE off");
            expect(state.getProperty("error", {}).toString().contains("composition changed"), "the deck switch is named");
        } else if (foreignReplacement) {
            expect(! probe.isArmed(), "a later manual replacement disarms native layer ownership");
            expect(state.getProperty("error", {}).toString().contains("manually"), "manual replacement has a visible ownership error");
        } else {
            expect(static_cast<bool>(state.getProperty("armed", false)), "fake output remains armed through clip gaps and effect union");
            expect(static_cast<int>(state.getProperty("sentFrames", 0)) >= 20, "native scheduler emits frames independently of further UI updates");
            if (mixer) {
                expect(state.getProperty("error", {}).toString().isEmpty(), "new mixer parameters raise no error");
                expect(static_cast<int>(state.getProperty("catalogRevision", 0)) >= 1, "the panels are told to read the catalog again");
            }
        }
        probe.arm(false);
        for (int i = 0; i < 100 && probe.isArmed(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(10));
        expect(! probe.isArmed(), "disarm completes baseline restoration");
        probe.shutdown();
        std::cout << "Fake Resolume output/disarm passed\n";
        return 0;
    }
    if (argc == 2 && juce::String(argv[1]) == "--read-only-connect") {
        ResolumeTimelineService probe;
        probe.connect("127.0.0.1", 8080);
        bool ready = false;
        for (int i = 0; i < 100; ++i) {
            const auto state = probe.snapshot();
            ready = static_cast<bool>(state.getProperty("connected", false))
                    && state.getProperty("composition", {}).isObject();
            if (ready) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        expect(ready, "read-only WinHTTP connection receives composition");
        expect(! probe.isArmed(), "read-only connection never arms output");
        const auto started = std::chrono::steady_clock::now();
        probe.shutdown();
        expect(std::chrono::steady_clock::now() - started < std::chrono::seconds(3), "shutdown cancels blocked WebSocket receiver");
        std::cout << "Read-only Resolume connection/shutdown passed\n";
        return 0;
    }
    expect(ResolumeTimelineService::windowActive(2.0, 4.0, 2.0), "window includes entry");
    expect(! ResolumeTimelineService::windowActive(2.0, 4.0, 4.0), "window excludes exit, so adjacent blocks cannot compete");
    expect(! ResolumeTimelineService::windowActive(2.0, 4.0, 1.999), "gap stays inactive");
    expect(near(ResolumeTimelineService::advancePosition(2.0, 2.0, 1.5, 20.0, false, 0.0, 0.0), 5.0), "native clock respects pitch rate");
    expect(near(ResolumeTimelineService::advancePosition(9.0, 3.0, 1.0, 10.0, false, 0.0, 0.0), 10.0), "end clamps instead of overrunning show");
    expect(near(ResolumeTimelineService::advancePosition(3.9, 0.3, 1.0, 10.0, true, 2.0, 4.0), 2.2), "loop carries overshoot to loop start");
    expect(near(ResolumeTimelineService::advancePosition(3.0, 7.0, 1.0, 10.0, true, 2.0, 4.0), 2.0), "clock can cross multiple loops without replaying old frames");
    Array<var> ramp { var(0.0), var(10.0), var(20.0) };
    expect(near(static_cast<double>(ResolumeTimelineService::sampleTrack(ramp, 2.0, false, 0.25, 1.0)), 5.0), "range values interpolate in native units");
    expect(near(static_cast<double>(ResolumeTimelineService::sampleTrack(ramp, 2.0, false, 0.625, 0.75)), 15.0), "short final sample interval ends at exact placement boundary");
    expect(near(static_cast<double>(ResolumeTimelineService::sampleTrack(ramp, 2.0, false, 0.75, 0.75)), 20.0), "end selects final sample");
    expect(near(static_cast<double>(ResolumeTimelineService::sampleTrack(ramp, 2.0, true, 0.25, 1.0)), 0.0), "discrete values do not interpolate");
    Array<var> choice { var("Alpha"), var("Add"), var("Multiply") };
    expect(ResolumeTimelineService::sampleTrack(choice, 2.0, false, 0.75, 1.0).toString() == "Add", "choice samples remain native strings");
    Array<var> color { var("#ff0000"), var("#00ff00") };
    expect(ResolumeTimelineService::sampleTrack(color, 60.0, false, 0.0, 1.0 / 60.0).toString() == "#ff0000", "native color wire format is preserved");
    // No connection is made, and invalid programs never cause remote writes.
    ResolumeTimelineService service;
    const auto invalid = service.setProgram(juce::JSON::parse(R"({"generation":1,"deckId":"1","durationSec":1,"placements":[],"globals":[{"parameterId":"1","sampleRate":60,"samples":[{}]}]})"));
    expect(invalid.getProperty("error", {}).toString().contains("finite numbers"), "object samples rejected before LIVE");
    const auto unarmed = service.arm(true);
    expect(! static_cast<bool>(unarmed.getProperty("armed", false)), "connection alone never arms output");
    const auto overlapEffects = service.setProgram(juce::JSON::parse(R"({"generation":1,"deckId":"1","durationSec":3,"globals":[],"placements":[{"id":"a","kind":"composition-effect","effectId":"2","bypassParameterId":"3","startSec":0,"endSec":2,"tracks":[]},{"id":"b","kind":"composition-effect","effectId":"2","bypassParameterId":"3","startSec":1,"endSec":3,"muted":true,"tracks":[]}]})"));
    expect(overlapEffects.getProperty("error", {}).toString().contains("stale connection"), "overlapping and muted effect windows parse for native union scheduling");
    const auto overlapClips = service.setProgram(juce::JSON::parse(R"({"generation":1,"deckId":"1","durationSec":3,"globals":[],"placements":[{"id":"a","kind":"clip","clipId":"2","layerId":"3","positionParameterId":"4","directionParameterId":"5","startSec":0,"endSec":2,"tracks":[{"parameterId":"4","sampleRate":60,"samples":[0]}]},{"id":"b","kind":"clip","clipId":"6","layerId":"3","positionParameterId":"7","directionParameterId":"8","startSec":1,"endSec":3,"tracks":[{"parameterId":"7","sampleRate":60,"samples":[0]}]}]})"));
    expect(overlapClips.getProperty("error", {}).toString().contains("Overlapping windows"), "duplicate StruKture rows cannot compete for one native Arena layer");
    auto mutedOverlap = juce::JSON::parse(R"({"generation":1,"deckId":"1","durationSec":3,"globals":[],"placements":[{"id":"a","kind":"clip","clipId":"2","layerId":"3","positionParameterId":"4","directionParameterId":"5","startSec":0,"endSec":2,"muted":true,"tracks":[{"parameterId":"4","sampleRate":60,"samples":[0]}]},{"id":"b","kind":"clip","clipId":"6","layerId":"3","positionParameterId":"7","directionParameterId":"8","startSec":1,"endSec":3,"tracks":[{"parameterId":"7","sampleRate":60,"samples":[0]}]}]})");
    expect(service.setProgram(mutedOverlap).getProperty("error", {}).toString().contains("stale connection"), "muted clip actors retain ownership without competing for their Arena layer");
    expect(service.thumbnailUrl("1").isEmpty(), "disconnected thumbnail requests never reach remote hosts");
    service.shutdown();
    std::cout << "Resolume scheduler tests passed\n";
    return 0;
}
