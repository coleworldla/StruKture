#include "timecode/TimecodeEngineManager.h"

#include "timecode/ArtnetTimecodeService.h"
#include "timecode/DjLinkFileSaver.h"
#include "timecode/MtcTimecodeService.h"
#include "timecode/NetInterfaces.h"
#include "timecode/ProDjLinkService.h"
#include "timecode/StageLinqService.h"

#include <algorithm>
#include <cmath>
#include <memory>

using namespace juce;

namespace strukture::timecode {
namespace {
/** text written as UTF-8: a plain literal is read byte by byte, and a middle dot comes out as two characters [0.64.0] */
String T(const char* utf8) { return String::fromUTF8(utf8); }
DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props) {
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return obj;
}

Array<var> arrayFromVarArray(const var& value) {
    Array<var> out;
    if (auto* arr = value.getArray())
        out = *arr;
    return out;
}

bool hasProperty(const DynamicObject& obj, const Identifier& id) {
    return obj.hasProperty(id);
}

/** rekordbox's phrase analysis for DECK VIEWER: {mood, bank, endBeat, list: [{beat, kind, label, k1, k2, k3, fill, beatFill}]} (void: none) */
var phrasesVar(const djlink::db::SongStructure* s) {
    if (s == nullptr || s->phrases.empty()) return {};
    Array<var> list;
    for (const auto& p : s->phrases)
        list.add(var(makeObj({
            {"beat", p.beat},
            {"kind", p.kind},
            {"label", djlink::db::phraseLabel(s->mood, p)},
            {"k1", p.k1}, {"k2", p.k2}, {"k3", p.k3},
            {"fill", p.fill},
            {"beatFill", p.beatFill},
        }).get()));
    return var(makeObj({
        {"mood", s->mood},
        {"bank", s->bank},
        {"endBeat", s->endBeat},
        {"list", list},
    }).get());
}

/** cue tier bits (djlink::db::kCueTier*) as names: ["ext", "std", "anlz"] [0.40.0] */
var cueTierNames(uint8_t bits) {
    Array<var> names;
    if ((bits & djlink::db::kCueTierExt) != 0) names.add("ext");
    if ((bits & djlink::db::kCueTierStd) != 0) names.add("std");
    if ((bits & djlink::db::kCueTierAnlz) != 0) names.add("anlz");
    return var(names);
}

/** the cue tiers a player is no longer asked for: [{tier, why: "silent"}] — silent on three tracks in a row is the one reason */
var cueSkipVar(uint8_t silent) {
    Array<var> list;
    for (const auto bit : { djlink::db::kCueTierExt, djlink::db::kCueTierStd, djlink::db::kCueTierAnlz }) {
        if ((silent & bit) == 0) continue;
        const char* tier = bit == djlink::db::kCueTierExt ? "ext" : bit == djlink::db::kCueTierStd ? "std" : "anlz";
        list.add(var(makeObj({ {"tier", tier}, {"why", "silent"} }).get()));
    }
    return var(list);
}

// ── LTC (audio in) ──────────────────────────────────────────────────────────

const char* rateToKeyStatic(SmpteRate rate) {
    return getRateSpec(rate).key;
}

SmpteRate ltcNearestRate(double fps, bool dropFrame) {
    if (dropFrame) return SmpteRate::Rate_29_97DF;
    static const SmpteRate candidates[] = {
        SmpteRate::Rate_23_976, SmpteRate::Rate_24, SmpteRate::Rate_25, SmpteRate::Rate_29_97, SmpteRate::Rate_30 };
    SmpteRate best = SmpteRate::Rate_30;
    double bestError = 1.0e9;
    for (const auto rate : candidates) {
        const double error = std::abs(trueFps(rate) - fps);
        if (error < bestError) { bestError = error; best = rate; }
    }
    return best;
}

/** What the manager knows about the LTC input right now: state, the newest frame, its show-clock value. */
struct LtcView {
    String state = "offline";
    String error;
    /** a frame exists and the capture is live (stale frames still count; the age decides freewheel / timeout) */
    bool hasFrame = false;
    std::optional<LtcDecoder::Frame> frame;
    LtcInputStatus status;
    /** rate the seconds are computed at: the engine's configured rate (the stream's drop-frame flag wins) */
    SmpteRate rate = SmpteRate::Rate_30;
    /** rate measured from the stream, for the status line */
    SmpteRate measuredRate = SmpteRate::Rate_30;
    /** show clock at the frame's end: its timecode plus one frame */
    double seconds = 0.0;
    /** the frame's own timecode value in seconds (no +1 frame): where a stopped source holds */
    double frameSeconds = 0.0;
    /** the signal went flat for 2.5 frame periods: the generator stopped */
    bool stopped = false;
    /** transitions keep coming but no frame has decoded for 1.5 s: the feed is unreadable (level, noise) */
    bool starved = false;
    /** the stream runs at a different rate than the engine is set to */
    String rateNote;
};

constexpr double kLtcStopMinMs = 80.0;

/**
 * Seconds are computed at the ENGINE's configured rate, not the measured one: the
 * song TC offsets are strings interpreted at that same rate, so "01:00:00:00"
 * on the cable lands exactly on the song whose offset is 01:00:00:00 whatever
 * the true frame rate is. Only the drop-frame flag comes from the stream (its
 * minute skips must use drop math or the clock jumps at every minute).
 */
LtcView describeLtc(const LtcInputSource* input, SmpteRate engineRate, double atMs) {
    LtcView v;
    if (input == nullptr) {
        v.state = "error";
        v.error = "LTC input is not wired to the audio capture";
        return v;
    }
    v.status = input->ltcInputStatus();
    v.frame = input->latestLtcFrame();
    const String channelNo(v.status.channel + 1);
    if (!v.status.captureActive) {
        v.error = "arm CAPTURE in the REALTIME panel: LTC is read from the Settings > AUDIO input";
        v.frame.reset();
        return v;
    }
    if (v.status.channel < 0 && !v.status.autoChannel) {
        v.error = "LTC channel is off";
        v.frame.reset();
        return v;
    }
    if (v.status.channel < 0) {
        String levels;
        for (size_t i = 0; i < v.status.channelLevels.size(); ++i)
            levels += (i ? " / " : "") + String(static_cast<int>(std::lround(v.status.channelLevels[i] * 100.0f))) + "%";
        v.error = "listening on all " + String(static_cast<int>(v.status.channelLevels.size())) + " inputs for LTC (levels " + levels + ")";
        v.frame.reset();
        return v;
    }
    if (!v.status.autoChannel && v.status.inputChannels > 0 && v.status.channel >= v.status.inputChannels) {
        v.error = "LTC channel " + channelNo + " is beyond the capture's " + String(v.status.inputChannels)
            + " input(s) (Settings > AUDIO > Input channels)";
        v.frame.reset();
        return v;
    }
    if (!v.frame) {
        v.error = v.status.decoder.level > 0.01f
            ? "signal on channel " + channelNo + " but no LTC frames yet"
            : "no LTC on channel " + channelNo + " (silent)";
        return v;
    }
    v.hasFrame = true;
    v.state = "online";
    v.measuredRate = ltcNearestRate(v.frame->measuredFps, v.frame->dropFrame);
    if (v.frame->dropFrame) v.rate = SmpteRate::Rate_29_97DF;
    else if (engineRate == SmpteRate::Rate_29_97DF) v.rate = SmpteRate::Rate_29_97;
    else v.rate = engineRate;
    v.frameSeconds = tcToSec(LtcDecoder::format(*v.frame), v.rate);
    v.seconds = v.frameSeconds + 1.0 / trueFps(v.rate);
    const double fps = v.frame->measuredFps > 1.0 ? v.frame->measuredFps : trueFps(v.rate);
    const double framePeriodMs = 1000.0 / fps;
    // Stopped = the capture delivered two and a half frame periods of AUDIO after the last frame
    // and no frame came. Measured in samples, so late or bursty block delivery (DirectSound hands
    // audio over in lumps) cannot fake a stop; a capture that stalls entirely falls to the
    // wall-clock freewheel / timeout in updateInputSourceLocked like every other source.
    const double sr = v.status.decoder.sampleRate > 1000.0 ? v.status.decoder.sampleRate : 48000.0;
    const double audioSinceFrameMs = 1000.0 * v.status.decoder.samplesSinceFrame / sr;
    const double audioSinceTransitionMs = 1000.0 * v.status.decoder.samplesSinceTransition / sr;
    // A generator that stops goes flat: no transitions. Missing frames while the signal keeps
    // switching are a decode problem (weak or noisy feed), not a stop — the lock holds and the clock
    // keeps running from the last frame until the feed is unreadable for a whole 1.5 s.
    v.stopped = audioSinceTransitionMs > std::max(kLtcStopMinMs, 2.5 * framePeriodMs);
    v.starved = !v.stopped && audioSinceFrameMs > 4000.0;
    if (v.starved) v.error = "LTC present but unreadable for " + String(audioSinceFrameMs / 1000.0, 1) + " s - raise the timecode feed (level "
        + String(static_cast<int>(std::lround(v.status.decoder.level * 100.0f))) + "%)";
    (void) atMs;
    const bool confident = std::abs(trueFps(v.measuredRate) - v.frame->measuredFps) < 0.012;
    if (confident && v.measuredRate != engineRate && !(v.frame->dropFrame && engineRate == SmpteRate::Rate_29_97DF))
        v.rateNote = "LTC measures " + String(trueFps(v.measuredRate), 3).trimCharactersAtEnd("0").trimCharactersAtEnd(".")
            + (v.frame->dropFrame ? " DF" : " fps") + " but the engine is set to " + String(rateToKeyStatic(engineRate))
            + " - set the engine rate to match";
    return v;
}
}

TimecodeEngineManager::TimecodeEngineManager(const backup::OutputGate* gateIn) : gate(gateIn) {
    for (int i = 0; i < kTimecodeEngineCount; ++i)
        engines[static_cast<size_t>(i)] = makeDefaultEngine(i);
    mtcService = std::make_unique<MtcTimecodeService>();
    artnetService = std::make_unique<ArtnetTimecodeService>();
    ltcOut = std::make_unique<NativeLtcOutput>([this](double atMs) { return ltcClock(atMs); });
    proDjLinkService = std::make_unique<ProDjLinkService>();
    stageLinqService = std::make_unique<StageLinqService>();
    // BACKUP [0.43.0]: the gate's flags reach the services before anything starts, and a computer held at boot has its
    // listen-only DJ Link config before the first configure - the service's own join=true never reaches a start()
    if (gate != nullptr) {
        ltcOut->setHoldFlag(gate->flag(backup::OutPath::ltcNative), gate);
        proDjLinkService->setTalkHold(gate->flag(backup::OutPath::roles));
        stageLinqService->setTalkHold(gate->flag(backup::OutPath::roles));
        applyDjLinkLocked();
    }
    configureServicesLocked();
    if (MessageManager::getInstanceWithoutCreating() != nullptr)
        startTimer(4);
}

TimecodeEngineManager::~TimecodeEngineManager() {
    stopTimer();
    ltcOut.reset(); // its audio callback reads this manager: gone before anything else is
    fileSaver.reset();
    if (mtcService) mtcService->stop();
    if (artnetService) artnetService->stop();
    if (proDjLinkService) proDjLinkService->stop();
    if (stageLinqService) stageLinqService->stop();
}

// -- BACKUP [0.43.0]: the OutputGate - G3 (sendOutputIfDueLocked), G4 (the native LTC out's hold flag), G5 (DJ Link
// listen-only, StageLinQ stopped, DECK HISTORY › SAVE refused) ----------------------------------------------------------

void TimecodeEngineManager::setOutputGate(const backup::OutputGate* gateIn) {
    std::lock_guard<std::mutex> lock(mutex);
    gate = gateIn;
    ltcOut->setHoldFlag(gate != nullptr ? gate->flag(backup::OutPath::ltcNative) : nullptr, gate);
    proDjLinkService->setTalkHold(gate != nullptr ? gate->flag(backup::OutPath::roles) : nullptr);
    stageLinqService->setTalkHold(gate != nullptr ? gate->flag(backup::OutPath::roles) : nullptr);
    applyDjLinkLocked();
    configureStageLinqLocked();
}

bool TimecodeEngineManager::rolesHeldLocked() const {
    return gate != nullptr && gate->holds(backup::OutPath::roles);
}

void TimecodeEngineManager::applyDjLinkLocked() {
    if (proDjLinkService == nullptr) return;
    // OUTPUT-GATE: G5 - a STANDBY computer only listens on DJ Link: no announcement, no claim, no dbserver question
    // (ProDjLinkService's talk hold is the backstop while this config is on its way)
    ProDjLinkService::Config effective;
    effective.join = requestedDj.join;
    effective.deviceNumber = gate != nullptr && gate->backupOn() ? 0 : requestedDj.deviceNumber;
    effective.interfaceIp = requestedDj.interfaceIp;
    effective.metadata = requestedDj.metadata;
    if (rolesHeldLocked()) {
        effective.join = false;
        effective.metadata = false;
    }
    proDjLinkService->configure(effective);   // the same config again changes nothing
}

void TimecodeEngineManager::configureStageLinqLocked() {
    if (stageLinqService == nullptr) return;
    const bool needed = std::any_of(engines.begin(), engines.end(), [](const Engine& engine) {
        return engine.enabled && engine.source == "stagelinq";
    });
    // OUTPUT-GATE: G5 - StageLinQ talks to the players (discovery, a session each): never on a STANDBY computer
    if (needed && !rolesHeldLocked()) stageLinqService->start();
    else stageLinqService->stop();
}

void TimecodeEngineManager::onGateChanged() {
    std::lock_guard<std::mutex> lock(mutex);
    applyDjLinkLocked();
    // the service's talk hold has already silenced its discovery and every session's connect: a stop here only closes
    // what is left
    configureStageLinqLocked();
    // [X32] a DECK HISTORY › SAVE still copying talks dbserver and NFS to a player: it stops with the hold (its partial
    // file goes, the job says stopped)
    if (rolesHeldLocked() && fileSaver != nullptr)
        for (const auto& job : fileSaver->jobs())
            if (job.state == "queued" || job.state == "running") fileSaver->cancel(job.id);
}

juce::var TimecodeEngineManager::backupWitness() const {
    std::lock_guard<std::mutex> lock(mutex);
    const auto dj = proDjLinkService ? proDjLinkService->status() : ProDjLinkService::Status {};
    Array<var> devices;
    String firstPlayer;
    for (const auto& device : dj.devices) {
        if (device.ipAddress.isEmpty() || device.lastPacketAtMs <= 0.0) continue;
        // [X17] a StruKture on the network (the MAIN joined as a virtual player) is no witness of the show network, but
        // [29] its keep-alive is heard: marked, it keeps the MAIN heard and never counts as an independent witness
        const bool strukture = device.name == "StruKture";
        if (! strukture && firstPlayer.isEmpty()) firstPlayer = device.ipAddress;
        devices.add(var(makeObj({ {"ip", device.ipAddress}, {"lastAtMs", device.lastPacketAtMs}, {"strukture", strukture} }).get()));
    }
    // the adapter DJ Link talks on: the one it joined on, the one DECK SYNC names, else any player's (same subnet)
    String djInterface = dj.interfaceIp.isNotEmpty() ? dj.interfaceIp : requestedDj.interfaceIp;
    if (djInterface.isEmpty()) djInterface = firstPlayer;
    // [1]=[10] the newest timecode this computer really sent (running, or HOLD's stopped frame): the "sent show output in
    // the last 2 s" of a switch-on - an output only configured sends nothing. Nothing while the gate holds timecode.
    double sentAtMs = 0.0;
    if (gate == nullptr || !gate->holds(backup::OutPath::timecode))
        for (const auto& engine : engines) {
            if (!engine.enabled) continue;
            const auto& o = engine.outputs;
            const auto& r = engine.outputRuntime;
            if (o.mtc) sentAtMs = std::max(sentAtMs, r.mtc.lastSentAtMs);
            if (o.artnetTimecode) sentAtMs = std::max(sentAtMs, r.artnetTimecode.lastSentAtMs);
            if (o.artnetTrigger) sentAtMs = std::max(sentAtMs, r.artnetTrigger.lastSentAtMs);
        }
    const auto art = artnetService ? artnetService->status() : ArtnetTimecodeService::Status {};
    const bool artnetOut = std::any_of(engines.begin(), engines.end(), [](const Engine& engine) {
        return engine.enabled && (engine.outputs.artnetTimecode || engine.outputs.artnetTrigger);
    });
    const bool heard = art.lastSenderHost.isNotEmpty() && art.lastSenderAtMs > 0.0;
    return var(makeObj({
        {"djInterfaceIp", djInterface},
        {"djDevices", devices},
        {"artnetInSender", heard ? art.lastSenderHost : String()},
        {"artnetInAtMs", heard ? art.lastSenderAtMs : 0.0},
        {"artnetOutHost", protocolSettings.artnetOutputHost},
        {"artnetOutRunning", artnetOut},
        {"timecodeSentAtMs", sentAtMs},
    }).get());
}

void TimecodeEngineManager::setLtcInput(LtcInputSource* source) {
    std::lock_guard<std::mutex> lock(mutex);
    if (ltcInput != nullptr && ltcInput != source) ltcInput->setLtcChannel(-1);
    ltcInput = source;
    configureServicesLocked();
}

TimecodeEngineManager::Engine TimecodeEngineManager::makeDefaultEngine(int index) {
    Engine engine;
    const int number = index + 1;
    engine.id = "eng_" + String(number);
    engine.label = "Engine " + String(number);
    engine.enabled = index == 0;
    engine.source = index == 0 ? "generator" : "off";
    engine.deckIndex = number;
    // External protocol outputs are opt-in. A new project must never begin
    // transmitting MIDI or UDP timecode merely because Engine 1 is enabled.
    engine.outputs = {};
    engine.trackTitle = index == 0 ? "Generator Session" : "Unloaded Track";
    engine.generatorStartedAtMs = nowMs();
    return engine;
}

juce::String TimecodeEngineManager::rateToKey(SmpteRate rate) {
    return String(getRateSpec(rate).key);
}

SmpteRate TimecodeEngineManager::rateFromVar(const var& value, SmpteRate fallback) {
    if (value.isString()) return rateFromKey(value.toString().toRawUTF8());
    if (value.isInt() || value.isInt64() || value.isDouble())
        return mapLegacyFps(static_cast<double>(value));
    return fallback;
}

double TimecodeEngineManager::nowMs() {
    return Time::getMillisecondCounterHiRes();
}

static String normalizeSourceKey(const String& source) {
    static const StringArray valid { "off", "generator", "mtc", "artnet", "ltc", "pdj_link", "stagelinq" };
    return valid.contains(source) ? source : "off";
}

double TimecodeEngineManager::numberProperty(const DynamicObject& obj, const Identifier& id, double fallback) {
    if (!obj.hasProperty(id)) return fallback;
    const auto value = obj.getProperty(id);
    if (value.isVoid() || value.isUndefined()) return fallback;
    return static_cast<double>(value);
}

bool TimecodeEngineManager::boolProperty(const DynamicObject& obj, const Identifier& id, bool fallback) {
    if (!obj.hasProperty(id)) return fallback;
    return static_cast<bool>(obj.getProperty(id));
}

String TimecodeEngineManager::stringProperty(const DynamicObject& obj, const Identifier& id, const String& fallback) {
    if (!obj.hasProperty(id)) return fallback;
    const auto value = obj.getProperty(id);
    if (value.isVoid() || value.isUndefined()) return fallback;
    return value.toString();
}

String TimecodeEngineManager::sourceRuntimeState(const Engine& engine) {
    if (!engine.enabled || engine.source == "off")
        return "offline";
    if (engine.source == "generator")
        return engine.generatorRunning ? "online" : "offline";
    return engine.sourceState;
}

TimecodeEngineManager::OutputRuntime& TimecodeEngineManager::outputRuntimeForKey(Engine& engine, const String& key) {
    if (key == "mtc") return engine.outputRuntime.mtc;
    if (key == "artnetTimecode") return engine.outputRuntime.artnetTimecode;
    if (key == "artnetTrigger") return engine.outputRuntime.artnetTrigger;
    if (key == "ltc") return engine.outputRuntime.ltc;
    if (key == "tcnet") return engine.outputRuntime.tcnet;
    if (key == "hippotizer") return engine.outputRuntime.hippotizer;
    return engine.outputRuntime.audioThru;
}

const TimecodeEngineManager::OutputRuntime& TimecodeEngineManager::outputRuntimeForKey(const Engine& engine, const String& key) {
    if (key == "mtc") return engine.outputRuntime.mtc;
    if (key == "artnetTimecode") return engine.outputRuntime.artnetTimecode;
    if (key == "artnetTrigger") return engine.outputRuntime.artnetTrigger;
    if (key == "ltc") return engine.outputRuntime.ltc;
    if (key == "tcnet") return engine.outputRuntime.tcnet;
    if (key == "hippotizer") return engine.outputRuntime.hippotizer;
    return engine.outputRuntime.audioThru;
}

TimecodeEngineManager::Engine* TimecodeEngineManager::engineForId(const String& id) {
    for (auto& engine : engines) {
        if (engine.id == id) return &engine;
    }
    return nullptr;
}

const TimecodeEngineManager::Engine* TimecodeEngineManager::engineForId(const String& id) const {
    for (const auto& engine : engines) {
        if (engine.id == id) return &engine;
    }
    return nullptr;
}

double TimecodeEngineManager::rawSeconds(const Engine& engine, double atMs) const {
    double seconds = engine.source == "generator" && engine.generatorRunning
        ? engine.generatorSeconds + std::max(0.0, (atMs - engine.generatorStartedAtMs) / 1000.0)
        : (engine.source == "generator" ? engine.generatorSeconds : engine.inputSeconds);

    if (engine.source != "generator"
        && !engine.inputStanding
        && (engine.inputAdvancing || engine.freewheel)
        && engine.lastPacketAtMs > 0.0)
        seconds += std::max(0.0, (atMs - engine.lastPacketAtMs) / 1000.0);

    return std::clamp(seconds, 0.0, std::max(0.001, engine.durationSec));
}

double TimecodeEngineManager::currentSeconds(const Engine& engine, double atMs) const {
    double seconds = rawSeconds(engine, atMs);

    seconds += engine.offsetSec;
    if (engine.hasTrackMapOffset)
        seconds += engine.trackMapOffsetSec;
    // durationSec bounds the source media, not the mapped show clock. Track-map
    // offsets routinely place a local track beyond its own duration, while a
    // negative engine offset represents valid pre-roll.
    return seconds;
}

double TimecodeEngineManager::rawSecondsForShowSeconds(const Engine& engine, double showSeconds) {
    double raw = std::isfinite(showSeconds) ? showSeconds : 0.0;
    raw -= engine.offsetSec;
    if (engine.hasTrackMapOffset)
        raw -= engine.trackMapOffsetSec;
    return std::clamp(raw, 0.0, std::max(0.001, engine.durationSec));
}

var TimecodeEngineManager::outputsToVar(const Outputs& outputs) {
    return var(makeObj({
        {"mtc", outputs.mtc},
        {"artnetTimecode", outputs.artnetTimecode},
        {"artnetTrigger", outputs.artnetTrigger},
        {"ltc", outputs.ltc},
        {"tcnet", outputs.tcnet},
        {"hippotizer", outputs.hippotizer},
        {"audioThru", outputs.audioThru},
    }).get());
}

TimecodeEngineManager::Outputs TimecodeEngineManager::outputsFromVar(const var& value, const Outputs& fallback, int engineIndex) {
    Outputs out = fallback;
    if (auto* obj = value.getDynamicObject()) {
        out.mtc = boolProperty(*obj, "mtc", out.mtc);
        out.artnetTimecode = boolProperty(*obj, "artnetTimecode", out.artnetTimecode);
        out.artnetTrigger = boolProperty(*obj, "artnetTrigger", out.artnetTrigger);
        out.ltc = boolProperty(*obj, "ltc", out.ltc);
        out.tcnet = boolProperty(*obj, "tcnet", out.tcnet);
        out.hippotizer = boolProperty(*obj, "hippotizer", out.hippotizer);
        out.audioThru = engineIndex == 0 && boolProperty(*obj, "audioThru", out.audioThru);
    }
    if (engineIndex != 0)
        out.audioThru = false;
    return out;
}

var TimecodeEngineManager::outputStatsToVar(const Engine& engine) const {
    auto makeOutput = [&engine](const String& key, bool enabled) -> var {
        const auto& runtime = outputRuntimeForKey(engine, key);
        const String state = (!engine.enabled || !enabled) ? "offline" : runtime.state;
        auto obj = new DynamicObject();
        obj->setProperty("enabled", enabled);
        obj->setProperty("state", state);
        obj->setProperty("sentCount", static_cast<double>(runtime.sentCount));
        obj->setProperty("lastSentAgeMs", runtime.lastSentAtMs > 0.0 ? var(nowMs() - runtime.lastSentAtMs) : var());
        obj->setProperty("lastError", runtime.lastError);
        // the TIMECODE OUT dots [0.40.0]: skips ahead the output made on its own (a stalled timer), never a locate
        obj->setProperty("resyncs", static_cast<double>(runtime.resyncCount));
        obj->setProperty("lastResyncAgeMs", runtime.lastResyncAtMs > 0.0 ? var(nowMs() - runtime.lastResyncAtMs) : var());
        return var(obj);
    };

    auto obj = new DynamicObject();
    obj->setProperty("mtc", makeOutput("mtc", engine.outputs.mtc));
    obj->setProperty("artnetTimecode", makeOutput("artnetTimecode", engine.outputs.artnetTimecode));
    obj->setProperty("artnetTrigger", makeOutput("artnetTrigger", engine.outputs.artnetTrigger));
    obj->setProperty("ltc", makeOutput("ltc", engine.outputs.ltc));
    obj->setProperty("tcnet", makeOutput("tcnet", engine.outputs.tcnet));
    obj->setProperty("hippotizer", makeOutput("hippotizer", engine.outputs.hippotizer));
    obj->setProperty("audioThru", makeOutput("audioThru", engine.outputs.audioThru));
    return var(obj);
}

var TimecodeEngineManager::engineToVar(const Engine& engine, double atMs) const {
    const double seconds = currentSeconds(engine, atMs);
    const auto tc = secToTC(seconds, engine.rate);
    const double beatSec = 60.0 / std::max(1.0, engine.bpm);
    const double beatPhase = std::fmod(seconds / beatSec, 1.0);
    const String sourceState = sourceRuntimeState(engine);
    const bool locked = engine.inputLocked || (engine.source == "generator" && engine.generatorRunning);

    return var(makeObj({
        {"id", engine.id},
        {"label", engine.label},
        {"enabled", engine.enabled},
        {"source", engine.source},
        {"deckIndex", engine.deckIndex},
        {"smpteRate", rateToKey(engine.rate)},
        {"offsetSec", engine.offsetSec},
        {"durationSec", engine.durationSec},
        {"bpm", engine.bpm},
        {"trackMapOffsetSec", engine.hasTrackMapOffset ? var(engine.trackMapOffsetSec) : var()},
        {"trackTitle", engine.trackTitle},
        {"artist", engine.artist},
        {"generatorRunning", engine.generatorRunning},
        {"generatorSeconds", engine.generatorSeconds},
        {"rawSec", rawSeconds(engine, atMs)},
        {"inputLocked", locked},
        {"sourceState", sourceState},
        {"sourceLockState", locked ? "locked" : (engine.freewheel ? "freewheel" : sourceState)},
        {"inputPacketCount", static_cast<double>(engine.inputPacketCount)},
        {"lastPacketAgeMs", engine.lastPacketAtMs > 0.0 ? var(atMs - engine.lastPacketAtMs) : var()},
        {"lastError", engine.sourceError},
        {"freewheel", engine.freewheel},
        {"inputSec", engine.inputSeconds},
        {"currentSec", seconds},
        {"frames", static_cast<double>(secToFrames(seconds, engine.rate))},
        {"timecode", String(tc)},
        {"beatPhase01", std::clamp(beatPhase, 0.0, 1.0)},
        {"vu01", std::clamp(engine.vu01, 0.0, 1.0)},
        {"outputs", outputsToVar(engine.outputs)},
        {"outputStats", outputStatsToVar(engine)},
    }).get());
}

void TimecodeEngineManager::applyEngineObject(Engine& engine,
                                              const DynamicObject& obj,
                                              bool allowConfigEdits,
                                              bool allowRuntimeState) {
    const int index = std::max(0, engine.deckIndex - 1);

    if (allowConfigEdits) {
        engine.label = stringProperty(obj, "label", engine.label);
        engine.enabled = boolProperty(obj, "enabled", engine.enabled);
        engine.source = normalizeSourceKey(stringProperty(obj, "source", engine.source));
        engine.deckIndex = std::clamp(static_cast<int>(std::round(numberProperty(obj, "deckIndex", engine.deckIndex))), 1, kTimecodeEngineCount);
        engine.rate = rateFromVar(obj.getProperty("smpteRate"), engine.rate);
        engine.offsetSec = numberProperty(obj, "offsetSec", engine.offsetSec);
        engine.durationSec = std::max(0.001, numberProperty(obj, "durationSec", engine.durationSec));
        engine.bpm = std::max(1.0, numberProperty(obj, "bpm", engine.bpm));
        engine.trackTitle = stringProperty(obj, "trackTitle", engine.trackTitle);
        engine.artist = stringProperty(obj, "artist", engine.artist);
        engine.outputs = outputsFromVar(obj.getProperty("outputs"), engine.outputs, index);
        if (hasProperty(obj, "trackMapOffsetSec")) {
            const var value = obj.getProperty("trackMapOffsetSec");
            engine.hasTrackMapOffset = !value.isVoid() && !value.isUndefined();
            if (engine.hasTrackMapOffset)
                engine.trackMapOffsetSec = static_cast<double>(value);
        }
    }

    if (allowRuntimeState) {
        engine.generatorRunning = boolProperty(obj, "generatorRunning", engine.generatorRunning);
        engine.generatorSeconds = std::clamp(numberProperty(obj, "generatorSeconds", engine.generatorSeconds), 0.0, std::max(0.001, engine.durationSec));
        engine.inputLocked = boolProperty(obj, "inputLocked", engine.inputLocked);
        engine.freewheel = boolProperty(obj, "freewheel", engine.freewheel);
        engine.inputSeconds = std::clamp(numberProperty(obj, "inputSec", engine.inputSeconds), 0.0, std::max(0.001, engine.durationSec));
        engine.vu01 = std::clamp(numberProperty(obj, "vu01", engine.vu01), 0.0, 1.0);
    }
}

var TimecodeEngineManager::buildStatus(bool ok, const String& message) const {
    return var(makeObj({
        {"ok", ok},
        {"message", message},
        {"showLock", showLock},
        {"revision", static_cast<double>(revision)},
    }).get());
}

var TimecodeEngineManager::configure(const var& config) {
    std::lock_guard<std::mutex> lock(mutex);
    if (!config.isObject())
        return buildStatus(false, "timecode config must be an object");

    auto* obj = config.getDynamicObject();
    showLock = boolProperty(*obj, "showLock", showLock);
    activeEngineId = stringProperty(*obj, "activeEngineId", activeEngineId);
    applyProtocolSettingsObject(obj->getProperty("protocolSettings"));

    const auto engineArray = arrayFromVarArray(obj->getProperty("engines"));
    // a re-sent configuration (a frame rate, HOLD or an output switched mid-show) must not stop a running generator:
    // an engine whose source stays the same keeps its clock and its outputs' cadence [0.38.0]
    const auto previous = engines;
    if (!engineArray.isEmpty()) {
        for (int i = 0; i < kTimecodeEngineCount; ++i)
            engines[static_cast<size_t>(i)] = makeDefaultEngine(i);
    }
    for (int i = 0; i < std::min(kTimecodeEngineCount, engineArray.size()); ++i) {
        if (auto* engineObj = engineArray[i].getDynamicObject()) {
            const bool allowConfigEdits = true;
            const bool allowRuntimeState = false;
            auto& engine = engines[static_cast<size_t>(i)];
            applyEngineObject(engine, *engineObj, allowConfigEdits, allowRuntimeState);
            engine.id = "eng_" + String(i + 1);
            if (i != 0)
                engine.outputs.audioThru = false;
            const auto& was = previous[static_cast<size_t>(i)];
            if (was.enabled && engine.enabled && was.source == engine.source && engine.source == "generator" && was.generatorRunning) {
                engine.generatorRunning = true;
                engine.generatorSeconds = was.generatorSeconds;
                engine.generatorStartedAtMs = was.generatorStartedAtMs;
                engine.outputRuntime = was.outputRuntime;
            } else if (engine.source == "generator" && hasProperty(*engineObj, "startSeconds")) {
                // a stopped or newly switched-on Generator stands where the show clock is (its first locate is never
                // 00:00:00:00 when the playhead is elsewhere)
                engine.generatorSeconds = rawSecondsForShowSeconds(engine, numberProperty(*engineObj, "startSeconds", 0.0));
                engine.generatorStartedAtMs = nowMs();
            } else if (was.enabled && engine.enabled && was.source == engine.source && was.inputStanding) {
                // a chased source held on its frame stays held: read afresh, the clock would run for a moment and TC
                // FOLLOW would start the song [0.64.0]
                engine.hasReportedInputSeconds = was.hasReportedInputSeconds;
                engine.reportedInputSeconds = was.reportedInputSeconds;
                engine.reportedSinceMs = was.reportedSinceMs;
                engine.heldSinceMs = was.heldSinceMs;
                engine.inputStanding = true;
            }
        }
    }
    configureServicesLocked();
    updateRuntimeLocked(nowMs(), true, true);
    ++revision;
    return snapshotUnlocked(nowMs());
}

var TimecodeEngineManager::setEngine(const var& patch) {
    std::lock_guard<std::mutex> lock(mutex);
    if (!patch.isObject()) return buildStatus(false, "engine patch must be an object");
    if (showLock) return buildStatus(false, "Show Lock is enabled");

    auto* obj = patch.getDynamicObject();
    const String id = stringProperty(*obj, "id", activeEngineId);
    auto* engine = engineForId(id);
    if (!engine) return buildStatus(false, "unknown engine");

    applyEngineObject(*engine, *obj, true, false);
    activeEngineId = id;
    configureServicesLocked();
    updateRuntimeLocked(nowMs(), true, true);
    ++revision;
    return snapshotUnlocked(nowMs());
}

var TimecodeEngineManager::setShowLock(bool locked) {
    std::lock_guard<std::mutex> lock(mutex);
    showLock = locked;
    ++revision;
    return snapshotUnlocked(nowMs());
}

var TimecodeEngineManager::generatorControl(const var& command) {
    std::lock_guard<std::mutex> lock(mutex);
    if (!command.isObject()) return buildStatus(false, "generator command must be an object");
    auto* obj = command.getDynamicObject();
    const String id = stringProperty(*obj, "id", activeEngineId);
    const String action = stringProperty(*obj, "action", "snapshot");
    auto* engine = engineForId(id);
    if (!engine) return buildStatus(false, "unknown engine");

    const double atMs = nowMs();
    if (action == "play") {
        engine->generatorSeconds = rawSeconds(*engine, atMs);
        engine->generatorStartedAtMs = atMs;
        engine->generatorRunning = true;
        engine->source = "generator";
    } else if (action == "pause") {
        engine->generatorSeconds = rawSeconds(*engine, atMs);
        engine->generatorRunning = false;
    } else if (action == "stop") {
        engine->generatorSeconds = 0.0;
        engine->generatorRunning = false;
    } else if (action == "seek") {
        engine->generatorSeconds = rawSecondsForShowSeconds(
            *engine, numberProperty(*obj, "seconds", currentSeconds(*engine, atMs)));
        engine->generatorStartedAtMs = atMs;
    }
    activeEngineId = id;
    updateRuntimeLocked(nowMs(), true, true);
    ++revision;
    return snapshotUnlocked(nowMs());
}

var TimecodeEngineManager::seekEngine(const String& engineId, double seconds) {
    std::lock_guard<std::mutex> lock(mutex);
    auto* engine = engineForId(engineId.isNotEmpty() ? engineId : activeEngineId);
    if (!engine) return buildStatus(false, "unknown engine");

    // The bridge seeks in show-clock coordinates. Convert back to the bounded
    // local source position so track-map/engine offsets are applied exactly once.
    const double raw = rawSecondsForShowSeconds(*engine, seconds);
    if (engine->source == "generator") {
        engine->generatorSeconds = raw;
        engine->generatorStartedAtMs = nowMs();
    } else {
        engine->inputSeconds = raw;
    }
    activeEngineId = engine->id;
    updateRuntimeLocked(nowMs(), true, true);
    ++revision;
    return snapshotUnlocked(nowMs());
}

var TimecodeEngineManager::snapshotUnlocked(double atMs) const {
    Array<var> engineVars;
    for (const auto& engine : engines)
        engineVars.add(engineToVar(engine, atMs));

    return var(makeObj({
        {"ok", true},
        {"engineCount", kTimecodeEngineCount},
        {"activeEngineId", activeEngineId},
        {"showLock", showLock},
        {"revision", static_cast<double>(revision)},
        {"engines", engineVars},
        {"protocolSettings", protocolSettingsToVar()},
        {"protocolStatus", lastProtocolMessage},
        {"protocolStates", protocolStatesToVar(atMs)},
    }).get());
}

var TimecodeEngineManager::protocolStatesToVar(double atMs) const {
    SmpteRate ltcEngineRate = SmpteRate::Rate_30;
    const Engine* ltcEngine = nullptr;
    for (const auto& engine : engines)
        if (engine.enabled && engine.source == "ltc") { ltcEngineRate = engine.rate; ltcEngine = &engine; break; }
    const auto ltc = describeLtc(ltcInput, ltcEngineRate, atMs);
    // The LTC readout (meter, LTC line) is the SAME show clock the engine row shows — the frame's
    // value plus one frame at its end, advanced to this instant, or the held frame while stopped —
    // never the raw word, which by SMPTE is one frame behind the generator's display. Both are
    // computed at the snapshot's atMs, so the two readouts cannot disagree.
    String ltcClock;
    if (ltc.frame)
        ltcClock = ltcEngine != nullptr && ltc.hasFrame
            ? String(secToTC(rawSeconds(*ltcEngine, atMs), ltcEngine->rate))
            : String(LtcDecoder::format(*ltc.frame));
    const auto mtc = mtcService ? mtcService->status() : MtcTimecodeService::Status {};
    const auto artnet = artnetService ? artnetService->status() : ArtnetTimecodeService::Status {};
    const auto proDjLink = proDjLinkService ? proDjLinkService->status() : ProDjLinkService::Status {};
    const auto stageLinq = stageLinqService ? stageLinqService->status() : StageLinqService::Status {};
    auto ageOrVoid = [atMs](double stamp) -> var {
        return stamp > 0.0 ? var(atMs - stamp) : var();
    };

    return var(makeObj({
        {"prodjlink", var(makeObj({
            {"state", proDjLink.state},
            {"message", proDjLink.error.isNotEmpty() ? proDjLink.error
                                                     : proDjLink.message.isNotEmpty() ? proDjLink.message : String("Pro DJ Link UDP 50000-50002")},
            {"lastPacketAgeMs", ageOrVoid(proDjLink.lastPacketAtMs)},
            {"packetCount", static_cast<double>(proDjLink.statusPacketCount + proDjLink.beatPacketCount + proDjLink.positionPacketCount)},
            {"deviceCount", static_cast<int>(proDjLink.devices.size())},
            {"hardwareVerified", proDjLink.statusPacketCount > 0},
        }).get())},
        {"stagelinq", var(makeObj({
            {"state", stageLinq.state},
            {"message", stageLinq.error.isNotEmpty() ? stageLinq.error : "StageLinQ discovery/BeatInfo service"},
            {"lastPacketAgeMs", ageOrVoid(stageLinq.lastPacketAtMs)},
            {"packetCount", static_cast<double>(stageLinq.beatPacketCount)},
            {"deviceCount", static_cast<int>(stageLinq.devices.size())},
            {"hardwareVerified", stageLinq.beatPacketCount > 0},
        }).get())},
        {"artnet", var(makeObj({
            {"state", artnet.inputState},
            {"message", artnet.inputError.isNotEmpty() ? artnet.inputError : "Art-Net UDP timecode service"},
            {"lastPacketAgeMs", ageOrVoid(artnet.lastInputAtMs)},
            {"packetCount", static_cast<double>(artnet.inputPacketCount)},
            {"outputState", artnet.outputState},
            {"sentCount", static_cast<double>(artnet.outputSentCount)},
            {"lastSentAgeMs", ageOrVoid(artnet.lastOutputAtMs)},
            {"outputHost", artnet.settings.outputHost},
            {"outputPort", artnet.settings.outputPort},
            {"inputPort", artnet.settings.inputPort},
        }).get())},
        {"mtc", var(makeObj({
            {"state", mtc.inputState},
            {"message", mtc.inputError.isNotEmpty() ? mtc.inputError : "MTC MIDI timecode service"},
            {"lastPacketAgeMs", ageOrVoid(mtc.lastInputAtMs)},
            {"packetCount", static_cast<double>(mtc.inputPacketCount)},
            {"outputState", mtc.outputState},
            {"sentCount", static_cast<double>(mtc.outputSentCount)},
            {"lastSentAgeMs", ageOrVoid(mtc.lastOutputAtMs)},
            {"inputDeviceId", mtc.inputDeviceId},
            {"inputDeviceName", mtc.inputDeviceName},
            {"outputDeviceId", mtc.outputDeviceId},
            {"outputDeviceName", mtc.outputDeviceName},
        }).get())},
        {"ltc", var(makeObj({
            {"state", ltc.hasFrame && ltc.stopped ? "stopped" : ltc.state},
            {"message", ltc.error.isNotEmpty() ? ltc.error
                : ltc.rateNote.isNotEmpty() ? ltc.rateNote
                : (ltc.hasFrame && ltc.stopped ? "timecode stopped at " + String(LtcDecoder::format(*ltc.frame))
                : ltc.hasFrame ? "LTC " + String(trueFps(ltc.measuredRate), 3).trimCharactersAtEnd("0").trimCharactersAtEnd(".") + (ltc.frame->dropFrame ? " DF" : " fps") + " on channel " + String(ltc.status.channel + 1) : String())},
            {"lastPacketAgeMs", ltc.frame ? var(nowMs() - ltc.frame->receivedAtMs) : var()},
            {"captureActive", ltc.status.captureActive},
            {"device", String(ltc.status.deviceName)},
            {"inputChannels", ltc.status.inputChannels},
            {"channel", ltc.status.channel + 1},
            {"autoChannel", ltc.status.autoChannel},
            {"channelLevels", [&]() { Array<var> a; for (const float l : ltc.status.channelLevels) a.add(static_cast<double>(l)); return var(a); }()},
            {"frameCount", static_cast<double>(ltc.status.decoder.frameCount)},
            {"rejectedFrames", static_cast<double>(ltc.status.decoder.rejectedFrames)},
            {"measuredFps", ltc.status.decoder.measuredFps},
            {"dropFrame", ltc.status.decoder.dropFrame},
            {"smpteRate", ltc.hasFrame ? rateToKey(ltc.measuredRate) : String()},
            {"stopped", ltc.hasFrame && ltc.stopped},
            {"timecode", ltcClock},
            {"level", static_cast<double>(ltc.status.decoder.level)},
        }).get())},
    }).get());
}

var TimecodeEngineManager::protocolSettingsToVar() const {
    return var(makeObj({
        {"mtc", var(makeObj({
            {"inputDeviceId", protocolSettings.mtcInputDeviceId},
            {"inputDevice", protocolSettings.mtcInputDeviceId},
            {"outputDeviceId", protocolSettings.mtcOutputDeviceId},
            {"outputDevice", protocolSettings.mtcOutputDeviceId},
        }).get())},
        {"artnet", var(makeObj({
            {"inputPort", protocolSettings.artnetInputPort},
            {"host", protocolSettings.artnetOutputHost},
            {"outputHost", protocolSettings.artnetOutputHost},
            {"port", protocolSettings.artnetOutputPort},
            {"outputPort", protocolSettings.artnetOutputPort},
            {"broadcast", protocolSettings.artnetBroadcast},
        }).get())},
        {"ltc", var(makeObj({
            {"inputChannel", protocolSettings.ltcInputChannel},
        }).get())},
        {"output", var(makeObj({
            {"hold", protocolSettings.outputHold},
        }).get())},
    }).get());
}

var TimecodeEngineManager::snapshot(bool withLtcHealth) {
    var snap;
    {
        std::lock_guard<std::mutex> lock(mutex);
        const double atMs = nowMs();
        updateRuntimeLocked(atMs, true, false);
        snap = snapshotUnlocked(atMs);
    }
    // the native LTC out's own reading (atomics, no lock — never under the manager's mutex): the TIMECODE OUT dots [0.40.0]
    if (withLtcHealth && ltcOut != nullptr)
        if (auto* o = snap.getDynamicObject()) o->setProperty("ltcOutHealth", ltcOut->health());
    return snap;
}

var TimecodeEngineManager::exportBackup() {
    // live readings never go into the backup file
    const auto snap = snapshot(false);
    if (snap.getDynamicObject() != nullptr) {
        auto backup = new DynamicObject();
        backup->setProperty("schema", "strukture.timecode.backup.v1");
        backup->setProperty("createdAt", Time::getCurrentTime().toISO8601(true));
        backup->setProperty("timecode", snap);
        return var(makeObj({
            {"ok", true},
            {"filename", "strukture-timecode-backup.json"},
            {"json", JSON::toString(var(backup), true)},
        }).get());
    }
    return buildStatus(false, "could not export backup");
}

var TimecodeEngineManager::importBackup(const var& backup) {
    if (backup.isString()) {
        auto parsed = JSON::parse(backup.toString());
        if (parsed.isVoid()) return buildStatus(false, "backup JSON parse failed");
        return importBackup(parsed);
    }
    if (!backup.isObject()) return buildStatus(false, "backup must be JSON object");
    auto* obj = backup.getDynamicObject();
    const auto timecode = obj->getProperty("timecode");
    if (timecode.isObject()) return configure(timecode);
    return configure(backup);
}

var TimecodeEngineManager::listMtcDevices() const {
    return mtcService ? mtcService->listDevices() : var(makeObj({
        {"inputs", Array<var>()},
        {"outputs", Array<var>()},
    }).get());
}

bool TimecodeEngineManager::hasActiveOutputs() const {
    std::lock_guard<std::mutex> lock(mutex);
    // BACKUP: a STANDBY computer's timecode outputs are held - it streams nothing the quit box could warn of
    if (gate != nullptr && gate->holds(backup::OutPath::timecode)) return false;
    return std::any_of(engines.begin(), engines.end(), [](const Engine& engine) {
        if (!engine.enabled) return false;
        const auto& out = engine.outputs;
        return out.mtc || out.artnetTimecode || out.artnetTrigger
            || out.ltc || out.tcnet || out.hippotizer || out.audioThru;
    });
}

juce::StringArray TimecodeEngineManager::sendingOutputs() const {
    std::lock_guard<std::mutex> lock(mutex);
    juce::StringArray names;
    if (gate != nullptr && gate->holds(backup::OutPath::timecode)) return names;   // held: nothing goes out
    for (const auto& engine : engines) {
        if (!engine.enabled || !clockRuns(engine)) continue;   // the rule sendOutputIfDueLocked runs by
        const auto& out = engine.outputs;
        if (out.mtc) names.addIfNotAlreadyThere("MTC out");
        if (out.artnetTimecode) names.addIfNotAlreadyThere("Art-Net timecode out");
        if (out.artnetTrigger) names.addIfNotAlreadyThere("Art-Net trigger out");
        if (out.ltc) names.addIfNotAlreadyThere("LTC out");
        if (out.tcnet || out.hippotizer || out.audioThru) names.addIfNotAlreadyThere("a timecode output");
    }
    return names;
}

void TimecodeEngineManager::publishGeneratorSnapLocked() {
    GeneratorSnap next;
    for (const auto& engine : engines) {
        if (!engine.enabled || engine.source != "generator") continue;
        next.valid = true;
        next.running = engine.generatorRunning;
        next.seconds = engine.generatorSeconds;
        next.startedAtMs = engine.generatorStartedAtMs;
        next.shift = engine.offsetSec + (engine.hasTrackMapOffset ? engine.trackMapOffsetSec : 0.0);
        next.rate = engine.rate;
        break;
    }
    next.hold = protocolSettings.outputHold;
    const SpinLock::ScopedLockType lock(snapLock);
    genSnap = next;
}

NativeLtcOutput::Clock TimecodeEngineManager::ltcClock(double atMs) const {
    GeneratorSnap s;
    {
        const SpinLock::ScopedTryLockType lock(snapLock);
        if (!lock.isLocked()) { NativeLtcOutput::Clock busy; busy.busy = true; return busy; } // publishing this instant: never a wait
        s = genSnap;
    }
    NativeLtcOutput::Clock c;
    c.valid = s.valid;
    c.running = s.running;
    c.rate = s.rate;
    c.hold = s.hold;
    c.seconds = (s.running ? s.seconds + std::max(0.0, (atMs - s.startedAtMs) / 1000.0) : s.seconds) + s.shift;
    return c;
}

var TimecodeEngineManager::ltcOutConfigure(const var& config) { return ltcOut ? ltcOut->configure(config) : var(); }
var TimecodeEngineManager::ltcOutStatus() const { return ltcOut ? ltcOut->status() : var(); }
var TimecodeEngineManager::ltcOutDevices() { return ltcOut ? ltcOut->listDevices() : var(); }

void TimecodeEngineManager::injectMtcQuarterFrameData(uint8_t dataByte, double receivedAtMs) {
    if (mtcService) mtcService->injectQuarterFrameData(dataByte, receivedAtMs);
}

bool TimecodeEngineManager::injectArtnetPacket(const uint8_t* data, size_t size, double receivedAtMs) {
    return artnetService && artnetService->injectPacket(data, size, receivedAtMs);
}

bool TimecodeEngineManager::injectProDjLinkPacket(const uint8_t* data,
                                                  size_t size,
                                                  int destinationPort,
                                                  const String& senderIp,
                                                  double receivedAtMs) {
    std::lock_guard<std::mutex> lock(mutex);
    return proDjLinkService
        && proDjLinkService->injectPacketForTest(data, size, destinationPort, senderIp, receivedAtMs);
}

bool TimecodeEngineManager::injectStageLinqBeatInfoPacket(const uint8_t* data,
                                                          size_t size,
                                                          double receivedAtMs) {
    std::lock_guard<std::mutex> lock(mutex);
    return stageLinqService
        && stageLinqService->injectBeatInfoForTest(data, size, receivedAtMs);
}

void TimecodeEngineManager::flushRuntimeForTest(double atMs, bool sendOutputs) {
    std::lock_guard<std::mutex> lock(mutex);
    updateRuntimeLocked(atMs, sendOutputs, true);
}

void TimecodeEngineManager::tickForTest(double atMs) {
    std::lock_guard<std::mutex> lock(mutex);
    updateRuntimeLocked(atMs, true, false);
}

var TimecodeEngineManager::snapshotForTest(double atMs) {
    std::lock_guard<std::mutex> lock(mutex);
    updateRuntimeLocked(atMs, false, false);
    return snapshotUnlocked(atMs);
}

void TimecodeEngineManager::hiResTimerCallback() {
    std::vector<var> events;
    EventEmitter emitter;
    {
        std::lock_guard<std::mutex> lock(mutex);
        updateRuntimeLocked(nowMs(), true, false);
        if (eventEmitter && !pendingEvents.empty()) {
            events.swap(pendingEvents);
            emitter = eventEmitter;
        } else {
            pendingEvents.clear();
        }
    }
    if (emitter && !events.empty())
        MessageManager::callAsync([emitter, events]() { for (const auto& event : events) emitter(event); });
}

void TimecodeEngineManager::setEventEmitter(EventEmitter emitter) {
    std::lock_guard<std::mutex> lock(mutex);
    eventEmitter = std::move(emitter);
}

std::vector<var> TimecodeEngineManager::takeEventsForTest() {
    std::lock_guard<std::mutex> lock(mutex);
    std::vector<var> out;
    out.swap(pendingEvents);
    return out;
}

void TimecodeEngineManager::applyProtocolSettingsObject(const var& settings) {
    if (!settings.isObject()) return;
    auto* root = settings.getDynamicObject();

    if (auto* mtc = root->getProperty("mtc").getDynamicObject()) {
        protocolSettings.mtcInputDeviceId = stringProperty(*mtc, "inputDeviceId",
            stringProperty(*mtc, "inputDevice", protocolSettings.mtcInputDeviceId));
        protocolSettings.mtcOutputDeviceId = stringProperty(*mtc, "outputDeviceId",
            stringProperty(*mtc, "outputDevice", protocolSettings.mtcOutputDeviceId));
    }

    if (auto* artnet = root->getProperty("artnet").getDynamicObject()) {
        protocolSettings.artnetInputPort = std::clamp(static_cast<int>(std::round(numberProperty(*artnet, "inputPort", protocolSettings.artnetInputPort))), 1, 65535);
        protocolSettings.artnetOutputHost = stringProperty(*artnet, "outputHost",
            stringProperty(*artnet, "host", protocolSettings.artnetOutputHost));
        protocolSettings.artnetOutputPort = std::clamp(static_cast<int>(std::round(numberProperty(*artnet, "outputPort",
            numberProperty(*artnet, "port", protocolSettings.artnetOutputPort)))), 1, 65535);
        protocolSettings.artnetBroadcast = boolProperty(*artnet, "broadcast", protocolSettings.artnetBroadcast);
    }

    if (auto* output = root->getProperty("output").getDynamicObject())
        protocolSettings.outputHold = boolProperty(*output, "hold", protocolSettings.outputHold);

    if (auto* ltc = root->getProperty("ltc").getDynamicObject()) {
        // 0 = auto (every input, the one with frames wins); 1..32 = that input
        protocolSettings.ltcInputChannel = std::clamp(static_cast<int>(std::round(numberProperty(*ltc, "inputChannel",
            numberProperty(*ltc, "channel", protocolSettings.ltcInputChannel)))), 0, 32);
    }
}

void TimecodeEngineManager::configureServicesLocked() {
    bool needsMtcInput = false;
    bool needsMtcOutput = false;
    bool needsArtnetInput = false;
    bool needsArtnetOutput = false;
    bool needsProDjLinkInput = false;
    bool needsLtcInput = false;
    for (const auto& engine : engines) {
        if (!engine.enabled) continue;
        needsLtcInput = needsLtcInput || engine.source == "ltc";
        needsMtcInput = needsMtcInput || engine.source == "mtc";
        needsArtnetInput = needsArtnetInput || engine.source == "artnet";
        needsProDjLinkInput = needsProDjLinkInput || engine.source == "pdj_link";
        needsMtcOutput = needsMtcOutput || engine.outputs.mtc;
        needsArtnetOutput = needsArtnetOutput || engine.outputs.artnetTimecode || engine.outputs.artnetTrigger;
    }

    if (mtcService) {
        mtcService->configure(protocolSettings.mtcInputDeviceId,
                              protocolSettings.mtcOutputDeviceId,
                              needsMtcInput,
                              needsMtcOutput);
    }

    if (artnetService) {
        ArtnetTimecodeService::Settings settings;
        settings.inputPort = protocolSettings.artnetInputPort;
        settings.outputHost = protocolSettings.artnetOutputHost;
        settings.outputPort = protocolSettings.artnetOutputPort;
        settings.broadcast = protocolSettings.artnetBroadcast;
        artnetService->configure(settings, needsArtnetInput, needsArtnetOutput);
    }

    if (proDjLinkService) {
        // DECK SYNC keeps the service up even with no Pro DJ Link engine switched on (on a STANDBY computer it only
        // listens: applyDjLinkLocked)
        if (needsProDjLinkInput || deckSyncEnabled) proDjLinkService->start();
        else proDjLinkService->stop();
    }
    configureStageLinqLocked();
    if (ltcInput) ltcInput->setLtcChannel(!needsLtcInput ? -1 : protocolSettings.ltcInputChannel == 0 ? kLtcAutoChannel : protocolSettings.ltcInputChannel - 1);
}

void TimecodeEngineManager::updateInputSourceLocked(Engine& engine,
                                                    const String& serviceState,
                                                    const String& error,
                                                    uint64_t packetCount,
                                                    double lastPacketAtMs,
                                                    double inputSeconds,
                                                    bool hasFrame,
                                                    bool inputAdvancing,
                                                    double heldAfterMs,
                                                    double heldSeconds,
                                                    double atMs) {
    const double maxSeconds = std::max(0.001, engine.durationSec);
    const bool receivedNewFrame = hasFrame
        && packetCount != engine.inputPacketCount
        && lastPacketAtMs > 0.0
        && (engine.lastPacketAtMs <= 0.0
            || std::abs(lastPacketAtMs - engine.lastPacketAtMs) > 1.0e-6);
    if (receivedNewFrame) {
        const double reportedSeconds = std::clamp(inputSeconds, 0.0, maxSeconds);
        double anchorSeconds = reportedSeconds;
        const bool repeated = engine.hasReportedInputSeconds
            && std::abs(reportedSeconds - engine.reportedInputSeconds) <= 1.0e-9;
        if (!repeated) {
            engine.reportedSinceMs = lastPacketAtMs;
            engine.heldSinceMs = 0.0;
        } else if (engine.heldSinceMs <= 0.0 && lastPacketAtMs - engine.reportedSinceMs > heldAfterMs) {
            engine.heldSinceMs = lastPacketAtMs;
        }

        // PRO DJ LINK reports an integer beat counter rather than a fractional
        // playhead, and an Art-Net sender may send each frame twice. Repeated
        // packets within the same beat or frame must advance the prior anchor
        // instead of snapping the show clock back to it.
        if (repeated
            && engine.inputAdvancing
            && engine.lastPacketAtMs > 0.0) {
            anchorSeconds = std::clamp(
                engine.inputSeconds + std::max(0.0, (lastPacketAtMs - engine.lastPacketAtMs) / 1000.0),
                0.0,
                maxSeconds);
        }

        engine.inputSeconds = anchorSeconds;
        engine.reportedInputSeconds = reportedSeconds;
        engine.hasReportedInputSeconds = true;
    }
    engine.inputPacketCount = packetCount;
    engine.lastPacketAtMs = lastPacketAtMs;
    // The source stands once the repeat has lasted: a lump of late packets can start with a repeat of the frame before
    // the gap, and its next packet, a moment later, is a new one.
    constexpr double kHeldConfirmMs = 40.0;
    engine.inputStanding = hasFrame && heldAfterMs > 0.0 && engine.heldSinceMs > 0.0 && atMs - engine.heldSinceMs >= kHeldConfirmMs;
    if (engine.inputStanding) engine.inputSeconds = std::clamp(heldSeconds, 0.0, maxSeconds);
    engine.inputAdvancing = hasFrame && inputAdvancing && !engine.inputStanding;
    engine.sourceError = error;

    if (serviceState == "error") {
        engine.sourceState = "error";
        engine.inputLocked = false;
        engine.freewheel = false;
        engine.inputAdvancing = false;
        return;
    }

    if (!hasFrame || lastPacketAtMs <= 0.0) {
        engine.sourceState = "offline";
        engine.inputLocked = false;
        engine.freewheel = false;
        engine.inputAdvancing = false;
        if (engine.sourceError.isEmpty())
            engine.sourceError = "waiting for timecode packets";
        return;
    }

    const double ageMs = atMs - lastPacketAtMs;
    if (ageMs <= 500.0) {
        engine.inputLocked = true;
        engine.freewheel = false;
        engine.sourceState = "online";
        engine.sourceError.clear();
    } else if (ageMs <= 2000.0) {
        engine.inputLocked = false;
        engine.freewheel = true;
        engine.sourceState = "freewheel";
        engine.sourceError = "input packets paused";
    } else {
        engine.inputLocked = false;
        engine.freewheel = false;
        engine.inputAdvancing = false;
        engine.sourceState = "offline";
        engine.sourceError = "input timed out";
    }
}

void TimecodeEngineManager::sendOutputIfDueLocked(Engine& engine,
                                                  const String& key,
                                                  bool enabled,
                                                  double atMs,
                                                  bool force) {
    auto& runtime = outputRuntimeForKey(engine, key);
    if (!engine.enabled || !enabled) {
        runtime.state = "offline";
        runtime.nextDueAtMs = 0.0;
        runtime.lastIndex = INT64_MIN;
        return;
    }

    const bool running = clockRuns(engine);

    // OUTPUT-GATE: G3 - a STANDBY computer sends no MTC, Art-Net timecode or trigger, running or under HOLD [0.43.0]. The
    // runtime is kept (lastIndex, nextDueAtMs): the first send after the release is a locate - one Full Frame of the frame
    // the clock stands on, one Art-Net packet at once - never a resync. A trigger stands as if sent: a release fires none.
    if (gate != nullptr && gate->holds(backup::OutPath::timecode)) {
        const bool wouldSend = key == "artnetTrigger" ? force || runtime.lastSentAtMs <= 0.0
                                                      : running || protocolSettings.outputHold || force;
        runtime.state = "held";
        if (key != "artnetTrigger") runtime.relocate = true;
        else runtime.lastSentAtMs = atMs;
        if (wouldSend) gate->countHeld(backup::OutPath::timecode);
        return;
    }
    if (runtime.relocate) {
        runtime.relocate = false;
        force = true;
    }
    const double seconds = currentSeconds(engine, atMs);

    if (key == "mtc") {
        if (!mtcService) return;
        bool ok = true;
        if (force) {
            // locate (play, pause, seek, a new configuration): a Full Frame of the frame the clock stands on, and the
            // quarter frames carry on from here
            ok = mtcService->sendFullFrame(timecodePartsForFrame(static_cast<int64_t>(std::floor(seconds * trueFps(engine.rate) + 1.0e-6)), engine.rate));
            runtime.lastIndex = mtcQuarterFrameIndex(seconds, engine.rate) - 1;
            runtime.holdPiece = 0;
            runtime.nextDueAtMs = 0.0;
        }
        if (running) {
            // every quarter frame the clock has passed since the last one sent; behind by more than a cycle
            // (a stall, a jump) it starts again where the clock is
            const int64_t q = mtcQuarterFrameIndex(seconds, engine.rate);
            if (q < 0) return;
            if (runtime.lastIndex == INT64_MIN || q - runtime.lastIndex > 8 || q < runtime.lastIndex) {
                // a stall or a jump the output catches up on by itself (a locate has just set lastIndex = q - 1 above)
                if (runtime.lastIndex != INT64_MIN) { ++runtime.resyncCount; runtime.lastResyncAtMs = atMs; }
                runtime.lastIndex = q - 1;
            }
            while (ok && runtime.lastIndex < q) {
                const auto msg = mtcQuarterFrameAt(++runtime.lastIndex, engine.rate);
                ok = mtcService->sendQuarterFrame(msg.piece, msg.value);
            }
        } else if (protocolSettings.outputHold) {
            // HOLD: the stopped frame's cycle again and again at the running cadence, labelled two frames back so a
            // receiver that adds the cycle's two frames reads the frame the clock stands on
            const bool due = runtime.nextDueAtMs <= 0.0 || atMs >= runtime.nextDueAtMs;
            if (due) {
                const int64_t frame = std::max<int64_t>(0, static_cast<int64_t>(std::floor(seconds * trueFps(engine.rate) + 1.0e-6)) - 2);
                const auto data = encodeMtcQuarterFrameData(timecodePartsForFrame(frame, engine.rate));
                const uint8_t piece = static_cast<uint8_t>(runtime.holdPiece & 0x07);
                runtime.holdPiece = static_cast<uint8_t>((piece + 1) & 0x07);
                ok = mtcService->sendQuarterFrame(piece, static_cast<uint8_t>(data[piece] & 0x0f));
                runtime.nextDueAtMs = nextMtcQuarterFrameDeadlineMs(runtime.nextDueAtMs, atMs, engine.rate);
            }
        }
        const auto status = mtcService->status();
        runtime.state = ok ? (running || protocolSettings.outputHold || force ? "online" : "idle") : status.outputState;
        runtime.lastError = ok ? String() : status.outputError;
        runtime.sentCount = status.outputSentCount;
        runtime.lastSentAtMs = status.lastOutputAtMs;
        return;
    }

    if (key == "artnetTimecode") {
        // one packet a frame: on each new frame while running, the stopped frame once a frame period under HOLD
        // (LightAct and consoles mark a timecode stale when packets stop), nothing but the locate when silent
        const int64_t frame = static_cast<int64_t>(std::floor(seconds * trueFps(engine.rate) + 1.0e-6));
        const double periodMs = 1000.0 / std::max(1.0, trueFps(engine.rate));
        bool due = force || runtime.lastSentAtMs <= 0.0;
        if (running) due = due || frame != runtime.lastIndex;
        else if (protocolSettings.outputHold) due = due || atMs - runtime.lastSentAtMs >= periodMs - 1.0;
        if (!due) return;
        const bool ok = artnetService && artnetService->sendTimecode(seconds, engine.rate);
        const auto status = artnetService ? artnetService->status() : ArtnetTimecodeService::Status {};
        // more than two frames skipped (or a step back) without a locate: the output caught up on its own
        if (running && !force && runtime.lastIndex != INT64_MIN && (frame - runtime.lastIndex > 2 || frame < runtime.lastIndex)) {
            ++runtime.resyncCount;
            runtime.lastResyncAtMs = atMs;
        }
        runtime.lastIndex = frame;
        runtime.state = ok ? "online" : status.outputState;
        runtime.lastError = ok ? String() : status.outputError;
        runtime.sentCount = status.outputSentCount;
        runtime.lastSentAtMs = ok ? atMs : status.lastOutputAtMs;
        return;
    }

    if (key == "artnetTrigger") {
        const bool due = force || runtime.lastSentAtMs <= 0.0;
        if (due && artnetService) {
            const bool ok = artnetService->sendTrigger(0x01, static_cast<uint8_t>(std::max(1, engine.deckIndex)),
                                                       engine.id + ":" + String(secToTC(currentSeconds(engine, atMs), engine.rate)));
            const auto status = artnetService->status();
            runtime.state = ok ? "online" : status.outputState;
            runtime.lastError = ok ? String() : status.outputError;
            runtime.sentCount = status.triggerSentCount;
            runtime.lastSentAtMs = status.lastTriggerAtMs;
        } else {
            runtime.state = "online";
        }
        return;
    }
}

void TimecodeEngineManager::markUnsupportedOutputsLocked(Engine& engine) {
    auto mark = [&engine](const String& key, bool enabled, const String& message) {
        auto& runtime = outputRuntimeForKey(engine, key);
        if (!engine.enabled || !enabled) {
            runtime.state = "offline";
            return;
        }
        runtime.state = "not implemented";
        runtime.lastError = message;
    };

    mark("ltc", engine.outputs.ltc, "LTC output is reserved for the audio I/O pass");
    mark("tcnet", engine.outputs.tcnet, "TCNet output is reserved for the media-server pass");
    mark("hippotizer", engine.outputs.hippotizer, "Hippotizer output is reserved for the media-server pass");
    mark("audioThru", engine.outputs.audioThru, engine.id == "eng_1"
        ? "Audio Thru routing is reserved for the audio I/O pass"
        : "Audio Thru is only available on Engine 1");
}

bool TimecodeEngineManager::clockRuns(const Engine& engine) {
    return engine.source == "generator" ? engine.generatorRunning : engine.inputLocked && !engine.inputStanding;
}

void TimecodeEngineManager::updateRuntimeLocked(double atMs, bool sendOutputs, bool forceOutputs) {
    // MTC, Art-Net and LTC carry a new value every frame (MTC every second one): the same one for more than three frames
    // is a stopped master repeating its frame
    const auto threeFramesMs = [](SmpteRate rate) { return 3000.0 / std::max(1.0, trueFps(rate)); };
    const auto mtcFrame = mtcService ? mtcService->latestFrame() : std::optional<MtcTimecodeService::Frame> {};
    const auto mtcStatus = mtcService ? mtcService->status() : MtcTimecodeService::Status {};
    const auto artFrame = artnetService ? artnetService->latestFrame() : std::optional<ArtnetTimecodeService::Frame> {};
    const auto artStatus = artnetService ? artnetService->status() : ArtnetTimecodeService::Status {};
    const auto proStatus = proDjLinkService ? proDjLinkService->status() : ProDjLinkService::Status {};
    const auto stageStatus = stageLinqService ? stageLinqService->status() : StageLinqService::Status {};
    String ltcStateLabel = "off";

    for (auto& engine : engines) {
        if (!engine.enabled || engine.source == "off") {
            engine.sourceState = "offline";
            engine.inputLocked = false;
            engine.freewheel = false;
            engine.inputAdvancing = false;
        } else if (engine.source == "generator") {
            engine.sourceState = engine.generatorRunning ? "online" : "offline";
            engine.inputLocked = engine.generatorRunning;
            engine.freewheel = false;
            engine.inputAdvancing = false;
            engine.sourceError.clear();
            engine.vu01 = engine.generatorRunning ? 0.62 : 0.22;
        } else if (engine.source == "mtc") {
            updateInputSourceLocked(engine,
                                    mtcStatus.inputState,
                                    mtcStatus.inputError,
                                    mtcStatus.inputPacketCount,
                                    mtcStatus.lastInputAtMs,
                                    mtcFrame ? mtcFrame->seconds : engine.inputSeconds,
                                    mtcFrame.has_value(),
                                    mtcFrame.has_value(),
                                    threeFramesMs(mtcFrame ? mtcFrame->parts.rate : engine.rate),
                                    mtcFrame ? mtcFrame->seconds : engine.inputSeconds,
                                    atMs);
            engine.vu01 = engine.inputLocked ? 0.78 : (engine.freewheel ? 0.38 : 0.0);
        } else if (engine.source == "artnet") {
            updateInputSourceLocked(engine,
                                    artStatus.inputState,
                                    artStatus.inputError,
                                    artStatus.inputPacketCount,
                                    artStatus.lastInputAtMs,
                                    artFrame ? artFrame->seconds : engine.inputSeconds,
                                    artFrame.has_value(),
                                    artFrame.has_value(),
                                    threeFramesMs(artFrame ? artFrame->parts.rate : engine.rate),
                                    artFrame ? artFrame->seconds : engine.inputSeconds,
                                    atMs);
            engine.vu01 = engine.inputLocked ? 0.72 : (engine.freewheel ? 0.34 : 0.0);
        } else if (engine.source == "pdj_link") {
            const auto frame = proDjLinkService ? proDjLinkService->latestFrame(engine.deckIndex)
                                                : std::optional<ProDjLinkService::Frame> {};
            if (frame && frame->bpm > 0.0) engine.bpm = frame->bpm;
            if (frame && frame->trackId > 0) {
                const auto title = proDjLinkService->trackTitle(engine.deckIndex);
                engine.trackTitle = title.isNotEmpty() ? title : "Pro DJ Link Track " + String(frame->trackId);
            }
            updateInputSourceLocked(engine,
                                    proStatus.state,
                                    proStatus.error,
                                    proStatus.statusPacketCount + proStatus.beatPacketCount + proStatus.positionPacketCount,
                                    frame ? frame->receivedAtMs : proStatus.lastPacketAtMs,
                                    frame ? frame->seconds : engine.inputSeconds,
                                    frame.has_value(),
                                    frame && frame->playing,
                                    0.0,   // the player says whether it plays
                                    0.0,
                                    atMs);
            engine.vu01 = engine.inputLocked ? (frame && frame->playing ? 0.82 : 0.48)
                                             : (engine.freewheel ? 0.34 : 0.0);
        } else if (engine.source == "stagelinq") {
            const auto frame = stageLinqService ? stageLinqService->latestFrame(engine.deckIndex)
                                                : std::optional<StageLinqService::DeckFrame> {};
            if (frame && frame->bpm > 0.0) engine.bpm = frame->bpm;
            updateInputSourceLocked(engine,
                                    stageStatus.state,
                                    stageStatus.error,
                                    stageStatus.beatPacketCount,
                                    frame ? frame->receivedAtMs : stageStatus.lastPacketAtMs,
                                    frame ? frame->seconds : engine.inputSeconds,
                                    frame.has_value(),
                                    frame && frame->playing,
                                    // BeatInfo has no play state: a paused deck repeats its beat, its BPM still up. A beat
                                    // and a half, so a player that sends whole beats never reads as paused between two
                                    frame && frame->bpm > 0.0 ? 90000.0 / frame->bpm : 0.0,
                                    frame ? frame->seconds : engine.inputSeconds,
                                    atMs);
            engine.vu01 = engine.inputLocked ? (frame && frame->playing ? 0.80 : 0.46)
                                             : (engine.freewheel ? 0.34 : 0.0);
        } else if (engine.source == "ltc") {
            const auto ltc = describeLtc(ltcInput, engine.rate, atMs);
            updateInputSourceLocked(engine,
                                    ltc.state,
                                    ltc.error,
                                    ltc.frame ? ltc.frame->frameCount : engine.inputPacketCount,
                                    ltc.frame && !ltc.starved ? ltc.frame->receivedAtMs : 0.0,
                                    ltc.hasFrame ? ltc.seconds : engine.inputSeconds,
                                    ltc.hasFrame && !ltc.starved,
                                    ltc.hasFrame && !ltc.stopped && !ltc.starved,
                                    threeFramesMs(ltc.rate),
                                    ltc.frameSeconds,   // as the flat stop below: what the generator shows
                                    atMs);
            if (ltc.hasFrame && !ltc.stopped && !ltc.starved && engine.lastPacketAtMs > 0.0) {
                // sporadic frames on a weak feed: the wall-clock age would freewheel / time out between
                // them; the signal is there and the last frame is plausible, so the lock holds
                engine.inputLocked = true;
                engine.freewheel = false;
                engine.inputAdvancing = !engine.inputStanding;
                engine.sourceState = "online";
                if (engine.sourceError.startsWith("input")) engine.sourceError.clear();
            }
            if (ltc.hasFrame && ltc.stopped) {
                // The source stopped: no freewheel, hold the clock on the last frame's own value so the
                // readout equals what the generator shows, and drop the lock so FOLLOW pauses at once.
                engine.inputLocked = false;
                engine.freewheel = false;
                engine.inputAdvancing = false;
                engine.inputSeconds = std::clamp(ltc.frameSeconds, 0.0, std::max(0.001, engine.durationSec));
                engine.sourceState = "stopped";
                engine.sourceError = "timecode stopped at " + String(LtcDecoder::format(*ltc.frame));
            } else if (ltc.hasFrame && ltc.rateNote.isNotEmpty() && engine.sourceError.isEmpty()) {
                engine.sourceError = ltc.rateNote;
            }
            engine.vu01 = ltc.status.captureActive
                ? std::clamp(static_cast<double>(ltc.status.decoder.level) * 1.5, 0.0, 1.0)
                : 0.0;
            ltcStateLabel = ltc.hasFrame && ltc.stopped ? "stopped" : ltc.state == "online" ? "online" : (ltc.status.captureActive ? "no signal" : "no capture");
        } else {
            engine.sourceState = "not implemented";
            engine.inputLocked = false;
            engine.freewheel = false;
            engine.inputAdvancing = false;
            engine.sourceError = "native input service is pending";
            engine.vu01 = 0.0;
        }

        if (engine.enabled && engine.source != "off" && engine.source != "generator") {
            const String lockState = engine.inputLocked ? "locked" : (engine.sourceState == "stopped" ? "stopped" : "unlocked");
            if (engine.lastLockState.isNotEmpty() && lockState != engine.lastLockState) {
                const double seconds = currentSeconds(engine, atMs);
                pendingEvents.push_back(var(makeObj({
                    {"id", engine.id},
                    {"event", lockState},
                    {"source", engine.source},
                    {"seconds", seconds},
                    {"timecode", String(secToTC(seconds, engine.rate))},
                }).get()));
                if (pendingEvents.size() > 64) pendingEvents.erase(pendingEvents.begin());
            }
            engine.lastLockState = lockState;
        } else {
            engine.lastLockState.clear();
        }

        if (sendOutputs) {
            sendOutputIfDueLocked(engine, "mtc", engine.outputs.mtc, atMs, forceOutputs);
            sendOutputIfDueLocked(engine, "artnetTimecode", engine.outputs.artnetTimecode, atMs, forceOutputs);
            sendOutputIfDueLocked(engine, "artnetTrigger", engine.outputs.artnetTrigger, atMs, forceOutputs);
        }
        markUnsupportedOutputsLocked(engine);
    }

    publishGeneratorSnapLocked();
    const int lockedInputs = static_cast<int>(std::count_if(engines.begin(), engines.end(), [](const Engine& engine) {
        return engine.inputLocked;
    }));
    const auto mtcLabel = mtcStatus.inputState == "online" || mtcStatus.outputState == "online" ? "MTC online" : "MTC " + mtcStatus.inputState;
    const auto artLabel = artStatus.inputState == "online" || artStatus.outputState == "online" ? "Art-Net online" : "Art-Net " + artStatus.inputState;
    lastProtocolMessage = mtcLabel + T(" \xC2\xB7 ") + artLabel
        + T(" \xC2\xB7 Pro DJ Link ") + proStatus.state
        + T(" \xC2\xB7 StageLinQ ") + stageStatus.state
        + T(" \xC2\xB7 LTC ") + ltcStateLabel
        + T(" \xC2\xB7 ") + String(lockedInputs) + " locked";
}

var TimecodeEngineManager::scanProDJLink() {
    std::lock_guard<std::mutex> lock(mutex);
    if (proDjLinkService) proDjLinkService->start();
    const auto status = proDjLinkService ? proDjLinkService->status() : ProDjLinkService::Status {};
    Array<var> players;
    for (const auto& device : status.devices) {
        players.add(var(makeObj({
            {"playerId", device.playerId},
            {"name", device.name},
            {"ipAddress", device.ipAddress},
            {"deviceType", device.deviceType},
            {"lastPacketAgeMs", device.lastPacketAtMs > 0.0 ? var(nowMs() - device.lastPacketAtMs) : var()},
        }).get()));
    }
    lastProtocolMessage = status.error.isNotEmpty() ? status.error
        : "Pro DJ Link " + status.state + T(" \xC2\xB7 ") + String(players.size()) + " players";
    return var(makeObj({
        {"ok", status.state != "error"},
        {"protocol", "prodjlink"},
        {"online", !status.devices.empty()},
        {"state", status.state},
        {"players", players},
        {"hardwareVerified", status.statusPacketCount > 0},
        {"message", lastProtocolMessage},
    }).get());
}

var TimecodeEngineManager::scanStageLinQ() {
    std::lock_guard<std::mutex> lock(mutex);
    // OUTPUT-GATE: G5 - a scan is a discovery broadcast: a STANDBY computer answers what it has without starting one
    if (stageLinqService && !rolesHeldLocked()) stageLinqService->start();
    const auto status = stageLinqService ? stageLinqService->status() : StageLinqService::Status {};
    Array<var> decks;
    for (const auto& device : status.devices) {
        decks.add(var(makeObj({
            {"name", device.name},
            {"softwareName", device.softwareName},
            {"softwareVersion", device.softwareVersion},
            {"ipAddress", device.ipAddress},
            {"mainPort", device.mainPort},
            {"lastPacketAgeMs", device.lastPacketAtMs > 0.0 ? var(nowMs() - device.lastPacketAtMs) : var()},
        }).get()));
    }
    lastProtocolMessage = status.error.isNotEmpty() ? status.error
        : "StageLinQ " + status.state + T(" \xC2\xB7 ") + String(decks.size()) + " devices";
    return var(makeObj({
        {"ok", status.state != "error"},
        {"protocol", "stagelinq"},
        {"online", !status.devices.empty()},
        {"state", status.state},
        {"decks", decks},
        {"hardwareVerified", status.beatPacketCount > 0},
        {"message", lastProtocolMessage},
    }).get());
}

var TimecodeEngineManager::djLinkConfigure(const var& config) {
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (proDjLinkService == nullptr) return buildStatus(false, "Pro DJ Link is not available");
        // the page's wish is kept as it is; what the service runs is that wish under BACKUP's gate (applyDjLinkLocked)
        auto& settings = requestedDj;
        if (auto* obj = config.getDynamicObject()) {
            deckSyncEnabled = boolProperty(*obj, "enabled", deckSyncEnabled);
            settings.join = boolProperty(*obj, "join", settings.join);
            settings.deviceNumber = std::clamp(static_cast<int>(std::lround(numberProperty(*obj, "deviceNumber", settings.deviceNumber))), 0, 6);
            settings.interfaceIp = stringProperty(*obj, "interfaceIp", settings.interfaceIp).trim();
            settings.metadata = boolProperty(*obj, "metadata", settings.metadata);
        }
        applyDjLinkLocked();
        configureServicesLocked();
    }
    return djLinkSnapshot(true);
}

var TimecodeEngineManager::djLinkTrackVisual(int player) {
    ProDjLinkService* service = nullptr;
    {
        std::lock_guard<std::mutex> lock(mutex);
        service = proDjLinkService.get();
    }
    const auto track = service ? service->trackOn(player) : std::optional<ProDjLinkService::Track> {};
    if (!track) return buildStatus(false, "no player " + String(player) + " on the network");
    Array<var> beats;
    for (const double beat : track->beatSec) beats.add(beat);
    Array<var> inBar;
    for (const auto b : track->beatInBar) inBar.add(static_cast<int>(b));
    const auto& wave = track->waveform;
    return var(makeObj({
        {"ok", true},
        {"player", player},
        {"key", track->key},
        {"state", track->state},
        {"durationSec", track->durationSec},
        {"style", wave ? var(wave->style) : var(String())},
        {"perSecond", wave ? wave->perSecond : 150},
        {"entryBytes", wave ? wave->entryBytes : 0},
        // one string, not an array of numbers: a six-minute 3-band waveform is 160,000 bytes
        {"data", wave && !wave->data.empty() ? var(Base64::toBase64(wave->data.data(), wave->data.size())) : var(String())},
        {"beats", beats},
        {"beatInBar", inBar},
        {"phrases", phrasesVar(track->structure.get())},
        {"filePath", track->filePath},
        {"hasArt", track->artwork != nullptr && !track->artwork->empty()},
    }).get());
}

var TimecodeEngineManager::djLinkTrackArt(int player) {
    ProDjLinkService* service = nullptr;
    {
        std::lock_guard<std::mutex> lock(mutex);
        service = proDjLinkService.get();
    }
    const auto track = service ? service->trackOn(player) : std::optional<ProDjLinkService::Track> {};
    if (!track) return buildStatus(false, "no player " + String(player) + " on the network");
    if (track->artwork == nullptr || track->artwork->empty()) return buildStatus(false, "no album art for this track");
    const auto& art = *track->artwork;
    // JPEG from rekordbox exports; a PNG says so in its first bytes
    const bool png = art.size() > 4 && art[0] == 0x89 && art[1] == 'P' && art[2] == 'N' && art[3] == 'G';
    return var(makeObj({
        {"ok", true},
        {"player", player},
        {"key", track->key},
        {"mime", png ? "image/png" : "image/jpeg"},
        {"data", var(Base64::toBase64(art.data(), art.size()))},
    }).get());
}

var TimecodeEngineManager::djLinkTrackCues(int player) {
    ProDjLinkService* service = nullptr;
    {
        std::lock_guard<std::mutex> lock(mutex);
        service = proDjLinkService.get();
    }
    const auto track = service ? service->trackOn(player) : std::optional<ProDjLinkService::Track> {};
    if (!track) return buildStatus(false, "no player " + String(player) + " on the network");
    const auto* list = track->cues.get();
    // what the source can carry: ADOPT CUES pairs, removes and recolours nothing outside it
    auto scope = var(makeObj({
        {"hotMax", list ? list->hotMax : 0},
        {"memory", list ? list->memory : false},
        {"names", list ? list->names : false},
        {"colours", list ? list->colours : false},
    }).get());
    return var(makeObj({
        {"ok", true},
        {"player", player},
        {"key", track->key},
        {"state", track->state},
        {"cueState", track->cueState},
        {"source", list ? var(list->source) : var(String())},
        {"scope", scope},
        {"cues", list ? djlink::db::cuesToVar(list->cues) : var(Array<var>())},
        // what this read left out and why it may be short [0.40.0]: tiers not asked (the player does not answer them), tiers
        // that did not answer in time, tiers the player answered with another reply type ("none" for this track), and why a
        // read failed
        {"skipped", cueTierNames(list ? list->skippedTiers : 0)},
        {"unanswered", cueTierNames(list ? list->unansweredTiers : 0)},
        {"refused", cueTierNames(list ? list->refusedTiers : 0)},
        {"error", track->cueError},
    }).get());
}

var TimecodeEngineManager::djLinkSaveTrack(const var& requestVar) {
    const auto* obj = requestVar.getDynamicObject();
    if (obj == nullptr) return buildStatus(false, "no track to save");
    ProDjLinkService* service = nullptr;
    {
        std::lock_guard<std::mutex> lock(mutex);
        // OUTPUT-GATE: G5 - SAVE talks to the player's dbserver and NFS server (with no join, G10): never from a STANDBY
        // computer [0.43.0]
        if (rolesHeldLocked()) {
            gate->countHeld(backup::OutPath::roles);
            return var(makeObj({
                {"ok", false},
                {"held", "standby"},
                {"error", String::fromUTF8("STANDBY \xe2\x80\x94 DECK HISTORY \xe2\x80\xba SAVE runs on the LIVE computer")},
            }).get());
        }
        service = proDjLinkService.get();
        if (!fileSaver)
            fileSaver = std::make_unique<djlink::FileSaver>([service](const djlink::FileSaver::Request& r, String& filePath, String& error) {
                // the file path from the track's analysis, asked of the player's database
                const int ourDevice = service ? service->status().ourDevice : 0;
                djlink::db::TrackRequest ask;
                ask.playerIp = r.ip;
                ask.ourDevice = ourDevice;
                ask.slot = r.slot;
                ask.trackType = r.trackType;
                ask.rekordboxId = r.rekordboxId;
                ask.pathOnly = true;
                djlink::db::TrackMetadata found;
                if (!djlink::db::fetchTrack(ask, found, error)) return false;
                filePath = found.filePath;
                return filePath.isNotEmpty();
            });
    }
    djlink::FileSaver::Request request;
    request.ip = stringProperty(*obj, "ip", {});
    request.sourcePlayer = static_cast<int>(numberProperty(*obj, "sourcePlayer", 0));
    request.slot = static_cast<int>(numberProperty(*obj, "slot", 0));
    request.trackType = static_cast<int>(numberProperty(*obj, "trackType", 1));
    request.rekordboxId = static_cast<uint32_t>(numberProperty(*obj, "rekordboxId", 0));
    request.filePath = stringProperty(*obj, "filePath", {});
    const String folder = stringProperty(*obj, "folder", {});
    if (folder.isEmpty() || !File::isAbsolutePath(folder)) return buildStatus(false, "no folder to save into");
    request.folder = File(folder);
    request.name = stringProperty(*obj, "name", "track");
    request.title = stringProperty(*obj, "title", request.name);
    String error;
    const int id = fileSaver->start(std::move(request), error);
    if (id == 0) return buildStatus(false, error);
    return var(makeObj({ {"ok", true}, {"id", id} }).get());
}

var TimecodeEngineManager::djLinkSaveStatus() {
    std::vector<djlink::FileSaver::Job> jobs;
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (fileSaver) jobs = fileSaver->jobs();
    }
    Array<var> list;
    for (const auto& job : jobs)
        list.add(var(makeObj({
            {"id", job.id},
            {"title", job.title},
            {"state", job.state},
            {"done", static_cast<double>(job.done)},
            {"total", static_cast<double>(job.total)},
            {"path", job.path},
            {"filePath", job.filePath},
            {"error", job.error},
        }).get()));
    return var(makeObj({ {"ok", true}, {"jobs", list} }).get());
}

var TimecodeEngineManager::djLinkSaveCancel(int id) {
    std::lock_guard<std::mutex> lock(mutex);
    const bool ok = fileSaver && fileSaver->cancel(id);
    return buildStatus(ok, ok ? String("stopping") : String("no such save"));
}

var TimecodeEngineManager::djLinkSnapshot(bool withInterfaces, int packets) {
    bool enabled = false;
    ProDjLinkService* service = nullptr;
    {
        std::lock_guard<std::mutex> lock(mutex);
        enabled = deckSyncEnabled;
        service = proDjLinkService.get();
    }
    if (service == nullptr) return buildStatus(false, "Pro DJ Link is not available");
    const double atMs = nowMs();
    const auto status = service->status();
    const auto settings = service->config();
    const auto decks = service->decks();
    auto ageOrVoid = [atMs](double stamp) -> var { return stamp > 0.0 ? var(atMs - stamp) : var(); };

    Array<var> devices;
    for (const auto& device : status.devices)
        devices.add(var(makeObj({
            {"player", device.playerId},
            {"name", device.name},
            {"ip", device.ipAddress},
            {"type", device.deviceType},
            {"ageMs", ageOrVoid(device.lastPacketAtMs)},
            // the cue tiers DECK SYNC no longer asks this player for, and why (the LOG says it once) [0.40.0]
            {"cueSkip", cueSkipVar(device.cueSilent)},
        }).get()));

    Array<var> deckList;
    for (const auto& deck : decks) {
        const bool precise = deck.hasPosition && atMs - deck.positionAtMs < 1500.0;
        const double pitchPercent = precise ? deck.positionPitchPercent : (deck.pitch - 1.0) * 100.0;
        const double effectiveBpm = precise && deck.effectiveBpm > 0.0 ? deck.effectiveBpm : deck.trackBpm * deck.pitch;
        const auto& track = deck.track;
        auto trackVar = var(makeObj({
            {"state", track.state},
            {"error", track.error},
            {"sourcePlayer", track.sourcePlayer},
            {"slot", track.slot},
            {"trackType", track.trackType},
            {"rekordboxId", static_cast<double>(track.rekordboxId)},
            {"title", track.title},
            {"artist", track.artist},
            {"album", track.album},
            {"key", track.musicalKey},
            {"genre", track.genre},
            {"durationSec", track.durationSec},
            {"bpm", track.bpm},
            {"beats", static_cast<int>(track.beatSec.size())},
            {"firstBeatSec", track.beatSec.empty() ? var() : var(track.beatSec.front())},
            {"trackKey", track.key},
            {"waveform", track.waveform ? var(track.waveform->style) : var(String())},
            {"phrases", track.structure ? static_cast<int>(track.structure->phrases.size()) : 0},
            {"hasArt", track.artwork != nullptr && !track.artwork->empty()},
            // ADOPT CUES [0.40.0]: a count only (this is polled every 40-150 ms), never the list (djLinkTrackCues); -1 = no cue
            // list was read (a read that got none is never "rekordbox has no cues")
            {"cues", ProDjLinkService::cueCount(track)},
            {"cueSource", track.cues ? var(track.cues->source) : var(String())},
            {"cueState", track.cueState},
            {"cueSkipped", cueTierNames(track.cues ? track.cues->skippedTiers : 0)},
            {"cueUnanswered", cueTierNames(track.cues ? track.cues->unansweredTiers : 0)},
            // answered with another reply type: "none" for this track, never remembered against the player [0.40.0]
            {"cueRefused", cueTierNames(track.cues ? track.cues->refusedTiers : 0)},
            {"cueError", track.cueError},
            {"filePath", track.filePath},
        }).get());
        deckList.add(var(makeObj({
            {"player", deck.player},
            {"name", deck.name},
            {"ip", deck.ip},
            {"playing", deck.playing},
            {"playState", deck.playState},
            {"onAir", deck.onAir},
            {"onAirFromMixer", deck.onAirFromMixer},
            {"master", deck.master},
            {"synced", deck.synced},
            {"pitchPercent", pitchPercent},
            {"trackBpm", deck.trackBpm},
            {"effectiveBpm", effectiveBpm},
            {"beat", static_cast<double>(deck.beat)},
            {"beatInBar", deck.beatInBar},
            {"positionSec", ProDjLinkService::positionAt(deck, atMs)},
            // false = the player gives no playhead for this track (no position packets, no beat counter): never seek on it
            {"positionKnown", precise || (deck.anchorBeat >= 1 && (deck.anchorBeat <= track.beatSec.size() || deck.trackBpm > 0.0 || track.bpm > 0.0))},
            // since the last packet of any kind from this player: a gap means the clock is extrapolating
            {"seenAgeMs", ageOrVoid(deck.lastSeenMs)},
            {"precise", precise},
            // [0.42.0] BEAT GATES' deck clock: the deck's last jump between two position packets (seq 0 = none yet), how old
            // that packet is now, and how old the last position packet is — null for a player that sends none
            {"jump", precise ? var(makeObj({
                {"seq", static_cast<double>(deck.jump.seq)},
                {"fromSec", deck.jump.fromSec},
                {"toSec", deck.jump.toSec},
                {"ageMs", ageOrVoid(deck.jump.atMs)},
            }).get()) : var()},
            {"positionAgeMs", deck.hasPosition ? ageOrVoid(deck.positionAtMs) : var()},
            // [0.42.0] whether its position packets move on and how old the packet that said so is — null for a player that
            // sends none — and how long ago its status last changed between PLAYING and PAUSED: BEAT GATES' deck clock plays
            // as whichever changed last says (the status can say a PLAY, a PAUSE or a CUE up to 200 ms late)
            {"moving", precise ? var(deck.motion > 0) : var()},
            {"motionAgeMs", precise ? ageOrVoid(deck.motionAtMs) : var()},
            {"playChangeAgeMs", ageOrVoid(deck.playingChangedAtMs)},
            {"gridTimed", !precise && deck.anchorBeat >= 1 && deck.anchorBeat <= track.beatSec.size()},
            {"trackLengthSec", deck.trackLengthSec},
            {"playingForMs", deck.playingSinceMs > 0.0 ? var(atMs - deck.playingSinceMs) : var()},
            {"onAirForMs", deck.onAirSinceMs > 0.0 ? var(atMs - deck.onAirSinceMs) : var()},
            {"statusAgeMs", ageOrVoid(deck.statusAtMs)},
            {"track", trackVar},
        }).get()));
    }

    // the adapter list is for the Settings picker: asked for, not polled 20 times a second
    Array<var> interfaces;
    if (withInterfaces) for (const auto& net : listNetInterfaces()) {
        if (net.loopback) continue;
        interfaces.add(var(makeObj({ {"name", net.name}, {"ip", djlink::ipToString(net.ip)}, {"broadcast", djlink::ipToString(net.broadcast)}, {"loopback", net.loopback} }).get()));
    }

    // DECK FADERS [0.59.11]: the mixer packets captured, asked for (never in the 40 ms poll): each kind's last bytes in hex
    // and the offsets that have moved since the capture began
    var otherPackets;
    if (packets > 0) {
        Array<var> list;
        for (const auto& p : service->otherPackets(packets == 2)) {
            Array<var> changed;
            for (const int offset : p.changed) changed.add(offset);
            list.add(var(makeObj({
                {"port", p.port}, {"type", p.type}, {"name", p.name}, {"ip", p.ip}, {"count", static_cast<double>(p.count)},
                {"ageMs", atMs - p.lastAtMs}, {"size", static_cast<int>(p.last.size())},
                {"hex", String::toHexString(p.last.data(), static_cast<int>(p.last.size()), 1)},
                {"firstHex", String::toHexString(p.first.data(), static_cast<int>(p.first.size()), 1)},
                {"changed", changed},
            }).get()));
        }
        otherPackets = list;
    }

    return var(makeObj({
        {"otherPackets", otherPackets},
        {"ok", status.state != "error"},
        {"enabled", enabled},
        {"running", service->running()},
        {"state", status.state},
        {"message", status.message},
        {"error", status.error},
        {"joined", status.joined},
        {"ourDevice", status.ourDevice},
        {"interfaceIp", status.interfaceIp},
        {"interfaceName", status.interfaceName},
        {"mixerPresent", status.mixerPresent},
        {"mixerName", status.mixerName},
        {"lastPacketAgeMs", ageOrVoid(status.lastPacketAtMs)},
        {"statusPackets", static_cast<double>(status.statusPacketCount)},
        {"beatPackets", static_cast<double>(status.beatPacketCount)},
        {"positionPackets", static_cast<double>(status.positionPacketCount)},
        {"config", var(makeObj({
            {"join", settings.join},
            {"deviceNumber", settings.deviceNumber},
            {"interfaceIp", settings.interfaceIp},
            {"metadata", settings.metadata},
        }).get())},
        {"interfaces", interfaces},
        {"devices", devices},
        {"decks", deckList},
    }).get());
}

} // namespace strukture::timecode
