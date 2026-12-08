// EngineRuntimeOsc.cpp — see header.

#include "EngineRuntimeOsc.h"

#if STRUKTURE_USE_RUST_CORE
#include "strukture_rust_ffi.h"
#endif

#include <iterator>
#include <cstdio>

namespace strukture {

using juce::var;
using juce::String;
using juce::Array;

namespace {
std::string formatRuntimeTimecode(double seconds, SmpteRate rate) {
#if STRUKTURE_USE_RUST_CORE
    char buf[32] = {};
    if (strukture_format_timecode(seconds, static_cast<int32_t>(rate), buf, sizeof(buf)) >= 0) {
        return std::string(buf);
    }
#endif
    return secToTC(seconds, rate);
}
} // namespace

EngineRuntimeOsc::EngineRuntimeOsc(OscRouter& routerIn) : router(routerIn) {}

EngineRuntimeOsc::~EngineRuntimeOsc() { stop(); }

void EngineRuntimeOsc::configure(bool enabledIn, int intervalMsIn, SmpteRate rateIn,
                                 std::vector<Route> routesIn) {
    {
        std::lock_guard<std::mutex> lock(mutex);
        enabled    = enabledIn;
        intervalMs = juce::jlimit(5, 5000, intervalMsIn > 0 ? intervalMsIn : 33);
        rate       = rateIn;
        routes     = std::move(routesIn);
    }
    if (enabledIn && ! routes.empty()) {
        // Emit immediately so the next consumer sees current state without
        // waiting up to intervalMs for the first tick.
        emitOnce();
        startTimer(intervalMs);
    } else {
        stopTimer();
    }
}

void EngineRuntimeOsc::update(double bpm, double seconds) {
    if (bpm > 0.0)        currentBpm.store(bpm);
    if (std::isfinite(seconds)) currentSec.store(seconds);
}

void EngineRuntimeOsc::updateLaneModel(String lanesJsonIn, String animationsJsonIn) {
    std::lock_guard<std::mutex> lock(mutex);
    lanesJson = std::move(lanesJsonIn);
    animationsJson = std::move(animationsJsonIn);
    lanesSnapshot.clear();
}

void EngineRuntimeOsc::updateLanes(std::vector<LaneValue> lanesIn) {
    std::lock_guard<std::mutex> lock(mutex);
    lanesSnapshot = std::move(lanesIn);
}

void EngineRuntimeOsc::stop() {
    stopTimer();
}

void EngineRuntimeOsc::neutralizeAndStop() {
    // Latch output off before doing any network work so a pending timer tick
    // cannot race the final neutral frame.
    stopTimer();

    std::vector<Route> snapshot;
    std::vector<LaneValue> lanesCopy;
    String lanesJsonCopy;
    String animationsJsonCopy;
    {
        std::lock_guard<std::mutex> lock(mutex);
        enabled = false;
        snapshot = routes;
        lanesCopy = lanesSnapshot;
        lanesJsonCopy = lanesJson;
        animationsJsonCopy = animationsJson;
    }

#if STRUKTURE_USE_RUST_CORE
    if (lanesCopy.empty() && lanesJsonCopy.isNotEmpty() && animationsJsonCopy.isNotEmpty()) {
        StruktureLaneValue out[256] = {};
        size_t count = 0;
        if (strukture_eval_parameter_lanes(
                lanesJsonCopy.toRawUTF8(),
                animationsJsonCopy.toRawUTF8(),
                currentSec.load(),
                out,
                std::size(out),
                &count) >= 0) {
            lanesCopy.reserve(count);
            for (size_t i = 0; i < count; ++i) {
                LaneValue lane;
                lane.slug = String::fromUTF8(reinterpret_cast<const char*>(out[i].id));
                lane.value = 0.0;
                if (lane.slug.isNotEmpty()) lanesCopy.push_back(std::move(lane));
            }
        }
    }
#endif

    for (auto& lane : lanesCopy)
        lane.value = 0.0;

    for (const auto& route : snapshot) {
        if (route.host.isEmpty() || route.port <= 0 || route.laneAddressPrefix.isEmpty())
            continue;
        const String prefix = route.laneAddressPrefix.endsWithChar('/')
            ? route.laneAddressPrefix.dropLastCharacters(1)
            : route.laneAddressPrefix;
        for (const auto& lane : lanesCopy) {
            if (lane.slug.isEmpty()) continue;
            Array<var> args;
            args.add(var(0.0));
            router.send(route.host, route.port, prefix + "/" + lane.slug, args, nullptr);
        }
    }
}

std::vector<EngineRuntimeOsc::OutboundMessage>
EngineRuntimeOsc::buildOutboundMessages(const std::vector<Route>& routesIn,
                                        SmpteRate rateIn,
                                        double bpm,
                                        double seconds,
                                        const std::vector<LaneValue>& lanes)
{
    std::vector<OutboundMessage> messages;
    const auto tc = formatRuntimeTimecode(seconds, rateIn);
    Array<var> bpmArgs; bpmArgs.add(var(bpm));
    Array<var> tcArgs; tcArgs.add(var(String(tc)));
    Array<var> secArgs; secArgs.add(var(seconds));
    int tcH = 0, tcM = 0, tcS = 0, tcF = 0;
    const bool tcNumeric =
        std::sscanf(tc.c_str(), "%d:%d:%d%*1[:;]%d", &tcH, &tcM, &tcS, &tcF) == 4;
    Array<var> hmsfArgs;
    if (tcNumeric)
    {
        hmsfArgs.add(var(tcH));
        hmsfArgs.add(var(tcM));
        hmsfArgs.add(var(tcS));
        hmsfArgs.add(var(tcF));
    }

    for (const auto& r : routesIn)
    {
        if (r.host.isEmpty() || r.port <= 0)
            continue;

        if (r.bpmAddress.isNotEmpty())
            messages.push_back({ r.host, r.port, r.bpmAddress, bpmArgs });

        if (r.tcAddress.isNotEmpty())
        {
            messages.push_back({ r.host, r.port, r.tcAddress, tcArgs });
            messages.push_back({ r.host, r.port, r.tcAddress + "/seconds", secArgs });
            if (tcNumeric)
                messages.push_back({ r.host, r.port, r.tcAddress + "/hmsf", hmsfArgs });
        }

        if (r.laneAddressPrefix.isNotEmpty() && ! lanes.empty())
        {
            const String prefix = r.laneAddressPrefix.endsWithChar('/')
                ? r.laneAddressPrefix.dropLastCharacters(1)
                : r.laneAddressPrefix;
            for (const auto& lv : lanes)
            {
                if (lv.slug.isEmpty())
                    continue;
                Array<var> args;
                args.add(var(lv.value));
                messages.push_back({ r.host, r.port, prefix + "/" + lv.slug, args });
            }
        }
    }

    return messages;
}

void EngineRuntimeOsc::timerCallback() {
    emitOnce();
}

void EngineRuntimeOsc::emitOnce() {
    // Snapshot config under lock; release before doing network sends.
    std::vector<Route>     snapshot;
    std::vector<LaneValue> lanesCopy;
    String lanesJsonCopy;
    String animationsJsonCopy;
    SmpteRate snapshotRate;
    bool      snapshotEnabled;
    {
        std::lock_guard<std::mutex> lock(mutex);
        snapshot        = routes;
        snapshotRate    = rate;
        snapshotEnabled = enabled;
        lanesCopy       = lanesSnapshot;
        lanesJsonCopy   = lanesJson;
        animationsJsonCopy = animationsJson;
    }
    if (! snapshotEnabled || snapshot.empty()) return;

    const double bpm = currentBpm.load();
    const double sec = currentSec.load();

#if STRUKTURE_USE_RUST_CORE
    if (lanesJsonCopy.isNotEmpty() && animationsJsonCopy.isNotEmpty()) {
        StruktureLaneValue out[256] = {};
        size_t count = 0;
        if (strukture_eval_parameter_lanes(
                lanesJsonCopy.toRawUTF8(),
                animationsJsonCopy.toRawUTF8(),
                sec,
                out,
                std::size(out),
                &count) >= 0) {
            lanesCopy.clear();
            lanesCopy.reserve(count);
            for (size_t i = 0; i < count; ++i) {
                LaneValue lv;
                lv.slug = String::fromUTF8(reinterpret_cast<const char*>(out[i].id));
                lv.value = out[i].value;
                if (lv.slug.isNotEmpty()) lanesCopy.push_back(std::move(lv));
            }
            std::lock_guard<std::mutex> lock(mutex);
            lanesSnapshot = lanesCopy;
        }
    }
#endif

    for (const auto& message : buildOutboundMessages(snapshot, snapshotRate, bpm, sec, lanesCopy))
        router.send(message.host, message.port, message.address, message.args, nullptr);
}

} // namespace strukture
