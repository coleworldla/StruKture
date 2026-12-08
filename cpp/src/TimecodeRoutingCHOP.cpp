// TimecodeRoutingCHOP.cpp — see header for the class contract.

#include "TimecodeRoutingCHOP.h"

#if STRUKTURE_USE_RUST_CORE
#include "strukture_rust_ffi.h"
#endif

#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <utility>

using namespace TD;

namespace strukture {

namespace {

// ─── Plugin entry points (extern "C" so TD's loader can find them) ──────────

extern "C" {

DLLEXPORT void FillCHOPPluginInfo(CHOP_PluginInfo* info) {
    if (!info->setAPIVersion(CHOPCPlusPlusAPIVersion)) return;

    // opType: must start uppercase, then [a-z0-9]+. TD prefixes a 'p' for
    // "plugin" when the operator appears in the OP Create dialog.
    info->customOPInfo.opType->setString("Strukturetimecode");
    info->customOPInfo.opLabel->setString("StruKture Timecode");

    info->customOPInfo.authorName->setString("StruKture");
    info->customOPInfo.authorEmail->setString("strukture@local");

    info->customOPInfo.minInputs = 0;
    info->customOPInfo.maxInputs = 1;   // optional: external time CHOP

    info->customOPInfo.opHelpURL->setString("https://github.com/coleworldla/StruKture");
}

DLLEXPORT CHOP_CPlusPlusBase* CreateCHOPInstance(const OP_NodeInfo* info) {
    return new TimecodeRoutingCHOP(info);
}

DLLEXPORT void DestroyCHOPInstance(CHOP_CPlusPlusBase* instance) {
    delete static_cast<TimecodeRoutingCHOP*>(instance);
}

}  // extern "C"

// Small helper: snprintf wrapper that always null-terminates.
void formatBuf(char* dst, size_t cap, const char* fmt, ...) {
    va_list args;
    va_start(args, fmt);
    int n = std::vsnprintf(dst, cap, fmt, args);
    va_end(args);
    if (n < 0) dst[0] = '\0';
    else if (static_cast<size_t>(n) >= cap) dst[cap - 1] = '\0';
}

// Channel-naming convention. Each engine exports a compact runtime snapshot.
const char* channelNameForIndex(int idx) {
    static thread_local char buf[40];
    if (idx == TimecodeRoutingCHOP::kTotalChans - 1) {
        return "active_engine_count";
    }
    int engine = idx / TimecodeRoutingCHOP::kChansPerEngine;
    int sub    = idx % TimecodeRoutingCHOP::kChansPerEngine;
    const char* names[TimecodeRoutingCHOP::kChansPerEngine] = {
        "seconds",
        "frames",
        "bpm",
        "effective_bpm",
        "bpm_multiplier",
        "beat_phase01",
        "bar_phase01",
        "beat_in_bar",
        "pitch_pct",
        "player",
        "on_air",
        "master",
        "reverse",
        "locked"
    };
    formatBuf(buf, sizeof(buf), "tc%d_%s", engine, names[sub]);
    return buf;
}

std::string formatTimecodeForRuntime(double seconds, SmpteRate rate) {
#if STRUKTURE_USE_RUST_CORE
    char buf[32] = {};
    if (strukture_format_timecode(seconds, static_cast<int32_t>(rate), buf, sizeof(buf)) >= 0) {
        return std::string(buf);
    }
#endif
    return secToTC(seconds, rate);
}

}  // anonymous namespace

// `kTotalChans` is private; redeclare for the file-local helper.
constexpr int TimecodeRoutingCHOP::kChansPerEngine;
constexpr int TimecodeRoutingCHOP::kStatusChans;
constexpr int TimecodeRoutingCHOP::kTotalChans;

// ─── Lifecycle ──────────────────────────────────────────────────────────────

TimecodeRoutingCHOP::TimecodeRoutingCHOP(const OP_NodeInfo*) {
    // All engines start disabled. The user enables and configures them
    // via the per-engine parameter pages.
}

TimecodeRoutingCHOP::~TimecodeRoutingCHOP() = default;

// ─── CHOP info ──────────────────────────────────────────────────────────────

void TimecodeRoutingCHOP::getGeneralInfo(CHOP_GeneralInfo* ginfo,
                                         const OP_Inputs*, void*) {
    ginfo->cookEveryFrameIfAsked = true;
    ginfo->timeslice = false;            // we emit one sample per cook (current TC value)
    ginfo->inputMatchIndex = 0;
}

bool TimecodeRoutingCHOP::getOutputInfo(CHOP_OutputInfo* info, const OP_Inputs*, void*) {
    info->numChannels = kTotalChans;
    info->numSamples  = 1;
    info->sampleRate  = 60;              // declared sample rate; actual cadence is the TD cook rate
    return true;
}

void TimecodeRoutingCHOP::getChannelName(int32_t index, OP_String* name,
                                         const OP_Inputs*, void*) {
    name->setString(channelNameForIndex(index));
}

// ─── Per-cook execution ─────────────────────────────────────────────────────

void TimecodeRoutingCHOP::execute(CHOP_Output* output, const OP_Inputs* inputs, void*) {
    ++mExecuteCount;

    readConfigFromParams(inputs);

    const OP_TimeInfo* ti = inputs->getTimeInfo();
    const double deltaMs = (ti && ti->deltaMS > 0.0) ? ti->deltaMS : 16.6667;

    tickEngines(deltaMs, inputs);

    // Write output. Channel layout matches channelNameForIndex().
    int activeCount = 0;
    for (int e = 0; e < kMaxEngines; ++e) {
        if (mConfig[e].enabled) ++activeCount;

        const int base = e * kChansPerEngine;
        const auto& rt = mRuntime[e];
        output->channels[base + 0][0] = static_cast<float>(rt.seconds);
        output->channels[base + 1][0] = static_cast<float>(rt.frames);
        output->channels[base + 2][0] = static_cast<float>(rt.bpm);
        output->channels[base + 3][0] = static_cast<float>(rt.effectiveBpm);
        output->channels[base + 4][0] = static_cast<float>(rt.bpmMultiplier);
        output->channels[base + 5][0] = static_cast<float>(rt.beatPhase01);
        output->channels[base + 6][0] = static_cast<float>(rt.barPhase01);
        output->channels[base + 7][0] = static_cast<float>(rt.beatInBar);
        output->channels[base + 8][0] = static_cast<float>(rt.pitchPct);
        output->channels[base + 9][0] = static_cast<float>(rt.player);
        output->channels[base + 10][0] = rt.onAir ? 1.0f : 0.0f;
        output->channels[base + 11][0] = rt.master ? 1.0f : 0.0f;
        output->channels[base + 12][0] = rt.reverse ? 1.0f : 0.0f;
        output->channels[base + 13][0] = rt.locked ? 1.0f : 0.0f;
    }
    output->channels[kTotalChans - 1][0] = static_cast<float>(activeCount);
}

// ─── Engine ticking ─────────────────────────────────────────────────────────

void TimecodeRoutingCHOP::tickEngines(double deltaMs, const OP_Inputs* inputs) {
    const double dt = deltaMs * 0.001;

    // Optional input CHOP supplies external times (channels named ext_seconds_N).
    const OP_CHOPInput* extIn = inputs->getNumInputs() > 0 ? inputs->getInputCHOP(0) : nullptr;

    auto readExtValue = [extIn](const char* prefix, int engineIdx, double fallback) -> double {
        if (!extIn) return fallback;
        char wanted[40];
        std::snprintf(wanted, sizeof(wanted), "%s_%d", prefix, engineIdx);
        for (int c = 0; c < extIn->numChannels; ++c) {
            const char* name = extIn->getChannelName(c);
            if (name && std::strcmp(name, wanted) == 0) {
                return static_cast<double>(extIn->getChannelData(c)[0]);
            }
        }
        return fallback;
    };

    auto readExtSeconds = [&readExtValue](int engineIdx) -> double {
        return readExtValue("ext_seconds", engineIdx, 0.0);
    };

    auto readExternalSnapshot = [&](int engineIdx, const char* sourceName, int playerFallback) -> SourceTimeSnapshot {
        SourceTimeSnapshot snap;
        snap.seconds = readExtSeconds(engineIdx);
        snap.bpm = readExtValue("ext_bpm", engineIdx, 0.0);
        snap.pitchPct = readExtValue("ext_pitch_pct", engineIdx, 0.0);
        snap.beatInBar = static_cast<int>(readExtValue("ext_beat_in_bar", engineIdx, 1.0));
        snap.player = static_cast<int>(readExtValue("ext_player", engineIdx, static_cast<double>(playerFallback)));
        snap.onAir = readExtValue("ext_on_air", engineIdx, 0.0) >= 0.5;
        snap.master = readExtValue("ext_master", engineIdx, 0.0) >= 0.5;
        snap.reverse = readExtValue("ext_reverse", engineIdx, 0.0) >= 0.5;
        snap.locked = readExtValue("ext_locked", engineIdx, snap.seconds != 0.0 ? 1.0 : 0.0) >= 0.5;
        snap.setSourceName(sourceName);
        return snap;
    };

    bool needMtc = false;
    bool needLtc = false;
    bool needArtnet = false;
    bool needProDJLink = false;
    bool needStageLinQ = false;
    for (int e = 0; e < kMaxEngines; ++e) {
        if (!mConfig[e].enabled) continue;
        switch (mConfig[e].source) {
            case EngineSource::Mtc: needMtc = true; break;
            case EngineSource::Ltc: needLtc = true; break;
            case EngineSource::Artnet: needArtnet = true; break;
            case EngineSource::ProDJLink: needProDJLink = true; break;
            case EngineSource::StageLinQ: needStageLinQ = true; break;
            default: break;
        }
    }

    if (needMtc) mMtc.start(); else mMtc.stop();
    if (needLtc) mLtc.start(); else mLtc.stop();
    if (needArtnet) mArtnet.start(); else mArtnet.stop();
    if (needProDJLink) mProDJLink.start(); else mProDJLink.stop();
    if (needStageLinQ) mStageLinQ.start(); else mStageLinQ.stop();

    for (int e = 0; e < kMaxEngines; ++e) {
        EngineConfig&  cfg = mConfig[e];
        EngineRuntime& rt  = mRuntime[e];

        if (!cfg.enabled || cfg.source == EngineSource::Off) {
            rt.seconds = 0.0;
            rt.frames  = 0;
            rt.bpm = 0.0;
            rt.effectiveBpm = 0.0;
            rt.bpmMultiplier = cfg.bpmMultiplier;
            rt.beatPhase01 = 0.0;
            rt.barPhase01  = 0.0;
            rt.beatInBar = 1;
            rt.pitchPct = 0.0;
            rt.player = cfg.player;
            rt.onAir = cfg.onAir;
            rt.master = cfg.master;
            rt.reverse = cfg.reverse;
            rt.locked = false;
            rt.tcString[0] = '\0';
            continue;
        }

        double rawSec = 0.0;
        double rawBpm = cfg.generatorBpm;
        double pitchPct = 0.0;
        int beatInBar = 1;
        bool onAir = cfg.onAir;
        bool master = cfg.master;
        bool reverse = cfg.reverse;
        bool   locked = false;

        switch (cfg.source) {
            case EngineSource::Generator:
                // Self-advance from previous frame.
                rawSec = rt.seconds + dt - cfg.offsetSec;  // strip prior offset before re-adding below
                if (rawSec < 0.0) rawSec = 0.0;
                rawBpm = cfg.generatorBpm;
                locked = true;
                break;
            case EngineSource::External:
            {
                const SourceTimeSnapshot snap = readExternalSnapshot(e, "External", cfg.player);
                rawSec = snap.seconds;
                rawBpm = snap.bpm > 0.0 ? snap.bpm : cfg.generatorBpm;
                pitchPct = snap.pitchPct;
                beatInBar = snap.beatInBar;
                onAir = snap.onAir;
                master = snap.master;
                reverse = snap.reverse;
                locked = snap.locked;
                break;
            }
            case EngineSource::Mtc:
            {
                const SourceTimeSnapshot bridged = readExternalSnapshot(e, "MTC", cfg.player);
                if (bridged.locked || bridged.seconds != 0.0) mMtc.bridgeUpdate(bridged);
                SourceTimeSnapshot snap;
                if (mMtc.latestSnapshot(snap)) {
                    rawSec = snap.seconds;
                    rawBpm = snap.bpm > 0.0 ? snap.bpm : cfg.generatorBpm;
                    pitchPct = snap.pitchPct;
                    beatInBar = snap.beatInBar;
                    onAir = snap.onAir;
                    master = snap.master;
                    reverse = snap.reverse;
                    locked = snap.locked;
                }
                break;
            }
            case EngineSource::Ltc:
            {
                const SourceTimeSnapshot bridged = readExternalSnapshot(e, "LTC", cfg.player);
                if (bridged.locked || bridged.seconds != 0.0) mLtc.bridgeUpdate(bridged);
                SourceTimeSnapshot snap;
                if (mLtc.latestSnapshot(snap)) {
                    rawSec = snap.seconds;
                    rawBpm = snap.bpm > 0.0 ? snap.bpm : cfg.generatorBpm;
                    pitchPct = snap.pitchPct;
                    beatInBar = snap.beatInBar;
                    onAir = snap.onAir;
                    master = snap.master;
                    reverse = snap.reverse;
                    locked = snap.locked;
                }
                break;
            }
            case EngineSource::Artnet:
            {
                const SourceTimeSnapshot bridged = readExternalSnapshot(e, "Art-Net", cfg.player);
                if (bridged.locked || bridged.seconds != 0.0) mArtnet.bridgeUpdate(bridged);
                SourceTimeSnapshot snap;
                if (mArtnet.latestSnapshot(snap)) {
                    rawSec = snap.seconds;
                    rawBpm = snap.bpm > 0.0 ? snap.bpm : cfg.generatorBpm;
                    pitchPct = snap.pitchPct;
                    beatInBar = snap.beatInBar;
                    onAir = snap.onAir;
                    master = snap.master;
                    reverse = snap.reverse;
                    locked = snap.locked;
                }
                break;
            }
            case EngineSource::ProDJLink:
            {
                const SourceTimeSnapshot bridged = readExternalSnapshot(e, "Pro DJ Link", cfg.player);
                if (bridged.locked || bridged.seconds != 0.0) mProDJLink.bridgeUpdateSnapshot(bridged);
                SourceTimeSnapshot snap;
                if (mProDJLink.latestSourceSnapshot(snap)) {
                    rawSec = snap.seconds;
                    rawBpm = snap.bpm > 0.0 ? snap.bpm : cfg.generatorBpm;
                    pitchPct = snap.pitchPct;
                    beatInBar = snap.beatInBar;
                    onAir = snap.onAir;
                    master = snap.master;
                    reverse = snap.reverse;
                    locked = snap.locked;
                }
                break;
            }
            case EngineSource::StageLinQ:
            {
                const SourceTimeSnapshot bridged = readExternalSnapshot(e, "StageLinQ", cfg.player);
                if (bridged.locked || bridged.seconds != 0.0) mStageLinQ.bridgeUpdateSnapshot(bridged);
                SourceTimeSnapshot snap;
                if (mStageLinQ.latestSourceSnapshot(snap)) {
                    rawSec = snap.seconds;
                    rawBpm = snap.bpm > 0.0 ? snap.bpm : cfg.generatorBpm;
                    pitchPct = snap.pitchPct;
                    beatInBar = snap.beatInBar;
                    onAir = snap.onAir;
                    master = snap.master;
                    reverse = snap.reverse;
                    locked = snap.locked;
                }
                break;
            }
            default:
                break;
        }

        const double tSec = rawSec + cfg.offsetSec;
        rt.seconds = tSec;
        rt.frames  = secToFrames(tSec, cfg.rate);
        rt.bpmMultiplier = cfg.bpmMultiplier;
        rt.bpm = rawBpm;
        rt.effectiveBpm = rawBpm * cfg.bpmMultiplier;
        rt.pitchPct = pitchPct;
        rt.player = cfg.player;
        rt.onAir = onAir;
        rt.master = master;
        rt.reverse = reverse;

        // Beat/bar phase derived from generatorBpm — useful even for non-generator
        // sources so downstream visuals can sync to the engine's musical time.
        if (rt.effectiveBpm > 1e-3) {
            const double beats = tSec * rt.effectiveBpm / 60.0;
            const double bp = beats - std::floor(beats);
            const double bars = beats * 0.25;
            const double Bp = (bars - std::floor(bars));
            rt.beatPhase01 = bp;
            rt.barPhase01  = Bp;
            if (beatInBar <= 0) {
                rt.beatInBar = static_cast<int>(std::floor(beats)) % 4 + 1;
            } else {
                rt.beatInBar = beatInBar;
            }
        } else {
            rt.beatPhase01 = 0.0;
            rt.barPhase01  = 0.0;
            rt.beatInBar = beatInBar > 0 ? beatInBar : 1;
        }

        rt.locked = locked;
        const std::string tcStr = formatTimecodeForRuntime(tSec, cfg.rate);
        std::snprintf(rt.tcString, sizeof(rt.tcString), "%s", tcStr.c_str());
    }
}

// ─── Parameter setup + read ─────────────────────────────────────────────────

void TimecodeRoutingCHOP::readConfigFromParams(const OP_Inputs* inputs) {
    char nameBuf[24];

    // SMPTE rate menu uses the same key strings as the JS side, indexed by enum order.
    static const char* kRateNames[static_cast<int>(SmpteRate::Count)] = {
        "23p976", "24fps", "25fps", "29p97", "29p97df", "30fps"
    };
    auto rateFromMenuIdx = [](int idx) -> SmpteRate {
        if (idx < 0 || idx >= static_cast<int>(SmpteRate::Count)) return SmpteRate::Rate_30;
        return static_cast<SmpteRate>(idx);
    };

    for (int e = 0; e < kMaxEngines; ++e) {
        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%denable", e + 1);
        mConfig[e].enabled = inputs->getParInt(nameBuf, 0) != 0;

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dsource", e + 1);
        const int srcIdx = inputs->getParInt(nameBuf, 0);
        mConfig[e].source = sourceFromInt(srcIdx);

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%drate", e + 1);
        const int rateIdx = inputs->getParInt(nameBuf, 0);
        mConfig[e].rate = rateFromMenuIdx(rateIdx);

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%doffset", e + 1);
        mConfig[e].offsetSec = inputs->getParDouble(nameBuf, 0);

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dbpm", e + 1);
        mConfig[e].generatorBpm = inputs->getParDouble(nameBuf, 0);

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dbpmmult", e + 1);
        mConfig[e].bpmMultiplier = inputs->getParDouble(nameBuf, 0);
        if (mConfig[e].bpmMultiplier < 0.001) mConfig[e].bpmMultiplier = 1.0;

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dplayer", e + 1);
        mConfig[e].player = inputs->getParInt(nameBuf, 0);
        if (mConfig[e].player < 1) mConfig[e].player = e + 1;

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%donair", e + 1);
        mConfig[e].onAir = inputs->getParInt(nameBuf, 0) != 0;

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dmaster", e + 1);
        mConfig[e].master = inputs->getParInt(nameBuf, 0) != 0;

        std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dreverse", e + 1);
        mConfig[e].reverse = inputs->getParInt(nameBuf, 0) != 0;
    }
    (void)kRateNames; // silence -Wunused for the labels (kept for documentation)
}

void TimecodeRoutingCHOP::setupParameters(OP_ParameterManager* manager, void*) {
    // Source enum order MUST match EngineSource so the menu int maps directly.
    const char* sourceNames[]  = {"off", "generator", "external", "mtc", "ltc", "artnet", "pdjlink", "stagelinq"};
    const char* sourceLabels[] = {"Off","Generator","External CHOP","MTC (v0.2)","LTC (v0.2)","Art-Net (v0.2)","Pro DJ Link (v0.3)","StageLinQ (v0.3)"};
    static_assert(sizeof(sourceNames)/sizeof(sourceNames[0]) == static_cast<int>(EngineSource::Count),
                  "sourceNames length must match EngineSource::Count");

    const char* rateNames[]  = {"r23976", "r24", "r25", "r29p97", "r29p97df", "r30"};
    const char* rateLabels[] = {"23.976", "24", "25", "29.97 NDF", "29.97 DF", "30"};
    static_assert(sizeof(rateNames)/sizeof(rateNames[0]) == static_cast<int>(SmpteRate::Count),
                  "rateNames length must match SmpteRate::Count");

    char nameBuf[24];
    char labelBuf[24];
    char pageBuf[16];

    for (int e = 0; e < kMaxEngines; ++e) {
        std::snprintf(pageBuf, sizeof(pageBuf), "Engine %d", e + 1);

        // Enable
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%denable", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Enable");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = 0;
            OP_ParAppendResult res = manager->appendToggle(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // Source menu
        {
            OP_StringParameter sp;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dsource", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Source");
            sp.name = nameBuf;
            sp.label = labelBuf;
            sp.page = pageBuf;
            sp.defaultValue = "generator";
            OP_ParAppendResult res = manager->appendMenu(sp,
                                                         static_cast<int>(EngineSource::Count),
                                                         sourceNames, sourceLabels);
            assert(res == OP_ParAppendResult::Success);
        }

        // Rate menu
        {
            OP_StringParameter sp;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%drate", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "SMPTE Rate");
            sp.name = nameBuf;
            sp.label = labelBuf;
            sp.page = pageBuf;
            sp.defaultValue = "r30";
            OP_ParAppendResult res = manager->appendMenu(sp,
                                                         static_cast<int>(SmpteRate::Count),
                                                         rateNames, rateLabels);
            assert(res == OP_ParAppendResult::Success);
        }

        // Offset (sec)
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%doffset", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Offset (sec)");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = 0.0;
            np.minSliders[0] = -3600.0;
            np.maxSliders[0] =  3600.0;
            OP_ParAppendResult res = manager->appendFloat(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // Generator BPM
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dbpm", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Generator BPM");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = 120.0;
            np.minValues[0] = 1.0;
            np.maxValues[0] = 999.0;
            np.clampMins[0] = true;
            np.minSliders[0] = 60.0;
            np.maxSliders[0] = 200.0;
            OP_ParAppendResult res = manager->appendFloat(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // BPM multiplier
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dbpmmult", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "BPM Mult");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = 1.0;
            np.minValues[0] = 0.25;
            np.maxValues[0] = 4.0;
            np.clampMins[0] = true;
            np.clampMaxes[0] = true;
            np.minSliders[0] = 0.25;
            np.maxSliders[0] = 4.0;
            OP_ParAppendResult res = manager->appendFloat(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // Player assignment
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dplayer", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Player");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = static_cast<double>(e + 1);
            np.minValues[0] = 1.0;
            np.maxValues[0] = 8.0;
            np.clampMins[0] = true;
            np.clampMaxes[0] = true;
            OP_ParAppendResult res = manager->appendInt(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // On-air
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%donair", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "On Air");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = 0;
            OP_ParAppendResult res = manager->appendToggle(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // Master
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dmaster", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Master");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = (e == 0 ? 1 : 0);
            OP_ParAppendResult res = manager->appendToggle(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // Reverse
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dreverse", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Reverse");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            np.defaultValues[0] = 0;
            OP_ParAppendResult res = manager->appendToggle(np);
            assert(res == OP_ParAppendResult::Success);
        }

        // Reset pulse — zeroes this engine's running clock
        {
            OP_NumericParameter np;
            std::snprintf(nameBuf, sizeof(nameBuf), "Engine%dreset", e + 1);
            std::snprintf(labelBuf, sizeof(labelBuf), "Reset");
            np.name = nameBuf;
            np.label = labelBuf;
            np.page = pageBuf;
            OP_ParAppendResult res = manager->appendPulse(np);
            assert(res == OP_ParAppendResult::Success);
        }
    }
}

void TimecodeRoutingCHOP::pulsePressed(const char* name, void*) {
    if (!name) return;
    int e = 0;
    if (std::sscanf(name, "Engine%dreset", &e) == 1 && e >= 1 && e <= kMaxEngines) {
        mRuntime[e - 1].seconds = 0.0;
        mRuntime[e - 1].frames  = 0;
    }
}

// ─── Info CHOP / Info DAT (for diagnostics in TD) ───────────────────────────

int32_t TimecodeRoutingCHOP::getNumInfoCHOPChans(void*) {
    // executeCount + per-engine seconds/locked/effective_bpm.
    return 1 + 3 * kMaxEngines;
}

void TimecodeRoutingCHOP::getInfoCHOPChan(int index, OP_InfoCHOPChan* chan, void*) {
    if (index == 0) {
        chan->name->setString("executeCount");
        chan->value = static_cast<float>(mExecuteCount);
        return;
    }
    int idx = index - 1;
    int e   = idx / 3;
    int sub = idx % 3;
    if (e < 0 || e >= kMaxEngines) return;
    char buf[32];
    if (sub == 0) {
        std::snprintf(buf, sizeof(buf), "engine%d_locked", e);
        chan->name->setString(buf);
        chan->value = mRuntime[e].locked ? 1.0f : 0.0f;
    } else if (sub == 1) {
        std::snprintf(buf, sizeof(buf), "engine%d_seconds", e);
        chan->name->setString(buf);
        chan->value = static_cast<float>(mRuntime[e].seconds);
    } else {
        std::snprintf(buf, sizeof(buf), "engine%d_effective_bpm", e);
        chan->name->setString(buf);
        chan->value = static_cast<float>(mRuntime[e].effectiveBpm);
    }
}

bool TimecodeRoutingCHOP::getInfoDATSize(OP_InfoDATSize* infoSize, void*) {
    infoSize->rows = kMaxEngines + 1;   // header + one row per engine
    infoSize->cols = 11;                // richer engine diagnostics
    infoSize->byColumn = false;
    return true;
}

void TimecodeRoutingCHOP::getInfoDATEntries(int32_t index, int32_t /*nEntries*/,
                                            OP_InfoDATEntries* entries, void*) {
    char buf[64];
    if (index == 0) {
        entries->values[0]->setString("engine");
        entries->values[1]->setString("enabled");
        entries->values[2]->setString("source");
        entries->values[3]->setString("rate");
        entries->values[4]->setString("seconds");
        entries->values[5]->setString("timecode");
        entries->values[6]->setString("bpm");
        entries->values[7]->setString("effective_bpm");
        entries->values[8]->setString("player");
        entries->values[9]->setString("on_air");
        entries->values[10]->setString("master");
        return;
    }
    const int e = index - 1;
    if (e < 0 || e >= kMaxEngines) return;

    std::snprintf(buf, sizeof(buf), "%d", e);
    entries->values[0]->setString(buf);
    entries->values[1]->setString(mConfig[e].enabled ? "1" : "0");
    entries->values[2]->setString(sourceLabel(mConfig[e].source));
    entries->values[3]->setString(getRateSpec(mConfig[e].rate).key);
    std::snprintf(buf, sizeof(buf), "%.6f", mRuntime[e].seconds);
    entries->values[4]->setString(buf);
    entries->values[5]->setString(mRuntime[e].tcString[0] ? mRuntime[e].tcString : "");
    std::snprintf(buf, sizeof(buf), "%.3f", mRuntime[e].bpm);
    entries->values[6]->setString(buf);
    std::snprintf(buf, sizeof(buf), "%.3f", mRuntime[e].effectiveBpm);
    entries->values[7]->setString(buf);
    std::snprintf(buf, sizeof(buf), "%d", mRuntime[e].player);
    entries->values[8]->setString(buf);
    entries->values[9]->setString(mRuntime[e].onAir ? "1" : "0");
    entries->values[10]->setString(mRuntime[e].master ? "1" : "0");
}

} // namespace strukture
