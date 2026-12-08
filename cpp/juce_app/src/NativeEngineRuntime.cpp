#include "NativeEngineRuntime.h"

#if STRUKTURE_USE_RUST_CORE
#include "strukture_rust_ffi.h"
#endif

#include <array>
#include <cmath>

namespace strukture {

using juce::Array;
using juce::DynamicObject;
using juce::Identifier;
using juce::String;
using juce::Time;
using juce::var;

namespace {
double clamp01(double v) {
    if (!std::isfinite(v)) return 0.0;
    return juce::jlimit(0.0, 1.0, v);
}

String formatNativeTimecode(double seconds, SmpteRate rate) {
#if STRUKTURE_USE_RUST_CORE
    char buf[32] = {};
    if (strukture_format_timecode(seconds, static_cast<int32_t>(rate), buf, sizeof(buf)) >= 0)
        return String::fromUTF8(buf);
#endif
    return String(secToTC(seconds, rate));
}
} // namespace

#if STRUKTURE_USE_RUST_CORE
struct NativeEngineRuntime::RustContext {
    RustContext() : ctx(strukture_context_create()) {}
    ~RustContext() { if (ctx != nullptr) strukture_context_destroy(ctx); }
    StruktureContext* ctx = nullptr;
};
#endif

NativeEngineRuntime::NativeEngineRuntime(EngineRuntimeOsc& oscRuntimeIn)
    : oscRuntime(oscRuntimeIn)
{
#if STRUKTURE_USE_RUST_CORE
    rust = std::make_unique<RustContext>();
#endif
}

NativeEngineRuntime::~NativeEngineRuntime() {
    stop();
}

void NativeEngineRuntime::setSnapshotEmitter(SnapshotEmitter cb) {
    std::lock_guard<std::mutex> lock(mutex);
    emitter = std::move(cb);
}

double NativeEngineRuntime::getNumberProperty(const DynamicObject& obj, const Identifier& key, double fallback) {
    return obj.hasProperty(key) ? static_cast<double>(obj.getProperty(key)) : fallback;
}

int NativeEngineRuntime::getIntProperty(const DynamicObject& obj, const Identifier& key, int fallback) {
    return obj.hasProperty(key) ? static_cast<int>(obj.getProperty(key)) : fallback;
}

var NativeEngineRuntime::configure(const var& configVar) {
    auto* obj = configVar.getDynamicObject();
    if (obj == nullptr) {
        auto err = new DynamicObject();
        err->setProperty("error", "Missing native engine config");
        return var(err);
    }

    {
        std::lock_guard<std::mutex> lock(mutex);
        config.durationSeconds = juce::jmax(0.001, getNumberProperty(*obj, "durationSeconds", config.durationSeconds));
        config.bpm = juce::jmax(1.0, getNumberProperty(*obj, "bpm", config.bpm));
        config.originalBpm = juce::jmax(1.0, getNumberProperty(*obj, "originalBpm", config.bpm));
        config.beatsPerBar = juce::jmax(1, getIntProperty(*obj, "beatsPerBar", config.beatsPerBar));
        config.phraseBars = juce::jmax(1, getIntProperty(*obj, "phraseBars", config.phraseBars));
        if (obj->hasProperty("loopEnabled")) config.loopEnabled = static_cast<bool>(obj->getProperty("loopEnabled"));
        if (obj->hasProperty("loopInSec")) config.loopInSec = juce::jlimit(0.0, config.durationSeconds, (double) obj->getProperty("loopInSec"));
        if (obj->hasProperty("loopOutSec")) config.loopOutSec = juce::jlimit(0.0, config.durationSeconds, (double) obj->getProperty("loopOutSec"));
        if (config.loopOutSec <= config.loopInSec + 0.001) config.loopEnabled = false;
        const String rateKey = obj->getProperty("smpteRate").toString();
        if (rateKey.isNotEmpty()) config.smpteRate = rateFromKey(rateKey.toRawUTF8());
        if (obj->hasProperty("animationLanesJson"))
            config.animationLanesJson = obj->getProperty("animationLanesJson").toString();
        if (obj->hasProperty("animationsJson"))
            config.animationsJson = obj->getProperty("animationsJson").toString();

        transport.seconds = juce::jlimit(0.0, config.durationSeconds, transport.seconds);
        oscRuntime.updateLaneModel(config.animationLanesJson, config.animationsJson);
        lastSnapshot = buildSnapshotLocked(Time::getMillisecondCounterHiRes());
    }

    if (transport.playing) startTimerHz(30);
    else stopTimer();
    emitSnapshot();
    return snapshot();
}

var NativeEngineRuntime::setTransport(const var& transportVar) {
    auto* obj = transportVar.getDynamicObject();
    if (obj == nullptr) {
        auto err = new DynamicObject();
        err->setProperty("error", "Missing native transport object");
        return var(err);
    }

    {
        std::lock_guard<std::mutex> lock(mutex);
        const double nowMs = Time::getMillisecondCounterHiRes();
        if (obj->hasProperty("seconds")) {
            transport.seconds = juce::jlimit(0.0, config.durationSeconds, (double) obj->getProperty("seconds"));
        } else if (obj->hasProperty("playhead01")) {
            transport.seconds = juce::jlimit(0.0, config.durationSeconds, (double) obj->getProperty("playhead01") * config.durationSeconds);
        }
        if (obj->hasProperty("loopEnabled")) config.loopEnabled = static_cast<bool>(obj->getProperty("loopEnabled"));
        if (obj->hasProperty("loopInSec")) config.loopInSec = juce::jlimit(0.0, config.durationSeconds, (double) obj->getProperty("loopInSec"));
        if (obj->hasProperty("loopOutSec")) config.loopOutSec = juce::jlimit(0.0, config.durationSeconds, (double) obj->getProperty("loopOutSec"));
        if (config.loopOutSec <= config.loopInSec + 0.001) config.loopEnabled = false;
        if (obj->hasProperty("playing")) {
            const bool nextPlaying = static_cast<bool>(obj->getProperty("playing"));
            transport.playing = nextPlaying;
            transport.startedAtMs = nowMs;
            transport.startedAtSeconds = transport.seconds;
        }
        lastSnapshot = buildSnapshotLocked(nowMs);
    }

    if (transport.playing) startTimerHz(30);
    else stopTimer();
    emitSnapshot();
    return snapshot();
}

void NativeEngineRuntime::stop() {
    stopTimer();
}

void NativeEngineRuntime::timerCallback() {
    emitSnapshot();
}

var NativeEngineRuntime::snapshot() {
    std::lock_guard<std::mutex> lock(mutex);
    lastSnapshot = buildSnapshotLocked(Time::getMillisecondCounterHiRes());
    return lastSnapshot;
}

var NativeEngineRuntime::buildSnapshotLocked(double nowMs) {
    double seconds = transport.seconds;
    if (transport.playing) {
        seconds = transport.startedAtSeconds + (nowMs - transport.startedAtMs) * 0.001;
        if (config.loopEnabled && config.loopOutSec > config.loopInSec + 0.001 && seconds >= config.loopOutSec) {
            const double loopDur = juce::jmax(0.001, config.loopOutSec - config.loopInSec);
            seconds = config.loopInSec + std::fmod(seconds - config.loopInSec, loopDur);
            transport.seconds = seconds;
            transport.startedAtSeconds = seconds;
            transport.startedAtMs = nowMs;
        } else if (seconds >= config.durationSeconds) {
            seconds = config.durationSeconds;
            transport.playing = false;
            transport.seconds = seconds;
            transport.startedAtSeconds = seconds;
            transport.startedAtMs = nowMs;
        }
    }

    const double playhead01 = clamp01(seconds / juce::jmax(0.001, config.durationSeconds));
    auto obj = new DynamicObject();
    obj->setProperty("nativeEngine", true);
    obj->setProperty("playing", transport.playing);
    obj->setProperty("seconds", seconds);
    obj->setProperty("playhead01", playhead01);
    obj->setProperty("durationSeconds", config.durationSeconds);
    obj->setProperty("bpm", config.bpm);
    obj->setProperty("timecode", formatNativeTimecode(seconds, config.smpteRate));

#if STRUKTURE_USE_RUST_CORE
    if (rust && rust->ctx != nullptr) {
        StruktureSyncInput input {};
        input.current_bpm = config.bpm;
        input.original_bpm = config.originalBpm;
        input.time_seconds = seconds;
        input.time_normalized = playhead01;
        input.latency_ms = 0.0;
        input.min_playback_rate = 0.5;
        input.max_playback_rate = 2.0;
        input.beats_per_bar = config.beatsPerBar;
        input.phrase_bars = config.phraseBars;
        input.locked = 1;
        StruktureSyncOutput sync {};
        if (strukture_update_sync_frame(rust->ctx, input, &sync) >= 0) {
            obj->setProperty("tempoRatio", sync.tempo_ratio);
            obj->setProperty("playbackRate", sync.playback_rate);
            obj->setProperty("beatCurrent", sync.beat_current);
            obj->setProperty("beatInBar", sync.beat_in_bar);
            obj->setProperty("beatPhase", sync.beat_phase);
            obj->setProperty("beatPulse", sync.beat_pulse);
            obj->setProperty("barCurrent", sync.bar_current);
            obj->setProperty("barPhase", sync.bar_phase);
            obj->setProperty("barPulse", sync.bar_pulse);
            obj->setProperty("phraseCurrent", sync.phrase_current);
            obj->setProperty("phrasePhase", sync.phrase_phase);
            obj->setProperty("phrasePulse", sync.phrase_pulse);
            obj->setProperty("isDownbeat", sync.is_downbeat != 0);
        }

        if (config.animationLanesJson.isNotEmpty() && config.animationsJson.isNotEmpty()) {
            std::array<StruktureLaneValue, 256> out {};
            size_t count = 0;
            if (strukture_eval_parameter_lanes(
                    config.animationLanesJson.toRawUTF8(),
                    config.animationsJson.toRawUTF8(),
                    seconds,
                    out.data(),
                    out.size(),
                    &count) >= 0) {
                Array<var> lanes;
                for (size_t i = 0; i < count; ++i) {
                    auto laneObj = new DynamicObject();
                    laneObj->setProperty("slug", String::fromUTF8(out[i].id));
                    laneObj->setProperty("value", out[i].value);
                    lanes.add(var(laneObj));
                }
                obj->setProperty("lanes", lanes);
            }
        }
    }
#else
    const double beats = seconds * config.bpm / 60.0;
    obj->setProperty("beatCurrent", static_cast<int>(std::floor(beats)));
    obj->setProperty("beatPhase", beats - std::floor(beats));
#endif

    oscRuntime.update(config.bpm, seconds);
    return var(obj);
}

void NativeEngineRuntime::emitSnapshot() {
    SnapshotEmitter cb;
    var snap;
    {
        std::lock_guard<std::mutex> lock(mutex);
        lastSnapshot = buildSnapshotLocked(Time::getMillisecondCounterHiRes());
        cb = emitter;
        snap = lastSnapshot;
    }
    if (cb) cb(snap);
    if (auto* obj = snap.getDynamicObject()) {
        if (!static_cast<bool>(obj->getProperty("playing"))) stopTimer();
    }
}

} // namespace strukture
