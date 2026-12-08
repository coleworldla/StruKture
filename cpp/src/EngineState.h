// EngineState.h — per-engine config + runtime state.
//
// One TimecodeRoutingCHOP instance owns kMaxEngines of these. The plugin's
// parameters and input CHOP populate the EngineConfig fields; the cook loop
// updates EngineRuntime each frame.
//
// Sources mirror the JS-side ProjectModel.timecodeEngines[].source enum so
// both layers can serialize/route consistently.

#pragma once

#include "SmpteEngine.h"

#include <cstdint>
#include <string>

namespace strukture {

constexpr int kMaxEngines = 8;

enum class EngineSource : int {
    Off       = 0,
    Generator = 1,   // internally advanced clock
    External  = 2,   // value piped in via input CHOP channel ext_seconds_N
    Mtc       = 3,   // [v0.2] MIDI Time Code
    Ltc       = 4,   // [v0.2] Linear Time Code (audio)
    Artnet    = 5,   // [v0.2] Art-Net timecode
    ProDJLink = 6,   // [v0.3] Pioneer Pro DJ Link
    StageLinQ = 7,   // [v0.3] Denon StageLinQ
    Count
};

struct EngineConfig {
    bool         enabled       = false;
    EngineSource source        = EngineSource::Off;
    SmpteRate    rate          = SmpteRate::Rate_30;
    double       offsetSec     = 0.0;
    double       generatorBpm  = 120.0;  // used for beat/bar phase outputs
    double       bpmMultiplier = 1.0;
    int          player        = 1;
    bool         onAir         = false;
    bool         master        = false;
    bool         reverse       = false;
};

struct EngineRuntime {
    double  seconds         = 0.0;       // current time in seconds (post-offset)
    int64_t frames          = 0;         // current frame index
    double  bpm             = 0.0;       // current source BPM
    double  effectiveBpm    = 0.0;       // BPM after multiplier
    double  bpmMultiplier   = 1.0;
    double  beatPhase01     = 0.0;       // 0..1 within current beat at generatorBpm
    double  barPhase01      = 0.0;       // 0..1 within current 4-beat bar
    int     beatInBar       = 1;         // 1..16; most DJ sources use 1..4
    double  pitchPct        = 0.0;       // +/- pitch percentage
    int     player          = 1;
    bool    onAir           = false;
    bool    master          = false;
    bool    reverse         = false;
    bool    locked          = false;     // true when source is reporting valid signal
    char    tcString[16]    = {0};       // last formatted timecode (for Info DAT export)
};

inline EngineSource sourceFromInt(int v) {
    if (v < 0 || v >= static_cast<int>(EngineSource::Count)) return EngineSource::Off;
    return static_cast<EngineSource>(v);
}

inline const char* sourceLabel(EngineSource s) {
    switch (s) {
        case EngineSource::Off:       return "Off";
        case EngineSource::Generator: return "Generator";
        case EngineSource::External:  return "External CHOP";
        case EngineSource::Mtc:       return "MTC (v0.2)";
        case EngineSource::Ltc:       return "LTC (v0.2)";
        case EngineSource::Artnet:    return "Art-Net (v0.2)";
        case EngineSource::ProDJLink: return "Pro DJ Link (v0.3)";
        case EngineSource::StageLinQ: return "StageLinQ (v0.3)";
        default: return "?";
    }
}

} // namespace strukture
