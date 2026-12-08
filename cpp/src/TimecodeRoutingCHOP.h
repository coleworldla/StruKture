// TimecodeRoutingCHOP.h — Custom CHOP exposing 8 independent timecode engines.
//
// Each engine has its own parameter page (Engine1..Engine8) with: enable,
// source, rate, offset (sec), generator BPM. The CHOP outputs five channels
// per engine plus one status channel; see CPP_BRIDGE.md for the full list.
//
// v0.1 supports two real sources — Generator (internal clock advanced by
// TD's frame delta) and External (time piped in via the optional input
// CHOP, channel named `ext_seconds_N`). MTC / LTC / Art-Net / Pro DJ Link
// / StageLinQ are stubbed and report locked=0 until v0.2 / v0.3 ship.

#pragma once

#include "CHOP_CPlusPlusBase.h"
#include "ArtnetAdapter.h"
#include "EngineState.h"
#include "LtcAdapter.h"
#include "MtcAdapter.h"
#include "ProDJLinkAdapter.h"
#include "StageLinQAdapter.h"

using namespace TD;

namespace strukture {

class TimecodeRoutingCHOP : public CHOP_CPlusPlusBase {
public:
    TimecodeRoutingCHOP(const OP_NodeInfo* info);
    ~TimecodeRoutingCHOP() override;

    void  getGeneralInfo(CHOP_GeneralInfo*, const OP_Inputs*, void*) override;
    bool  getOutputInfo(CHOP_OutputInfo*,  const OP_Inputs*, void*) override;
    void  getChannelName(int32_t index, OP_String* name, const OP_Inputs*, void* reserved) override;

    void  execute(CHOP_Output*, const OP_Inputs*, void* reserved) override;

    int32_t getNumInfoCHOPChans(void* reserved1) override;
    void    getInfoCHOPChan(int index, OP_InfoCHOPChan* chan, void* reserved1) override;

    bool    getInfoDATSize(OP_InfoDATSize* infoSize, void* reserved1) override;
    void    getInfoDATEntries(int32_t index, int32_t nEntries,
                              OP_InfoDATEntries* entries, void* reserved1) override;

    void    setupParameters(OP_ParameterManager* manager, void* reserved1) override;
    void    pulsePressed(const char* name, void* reserved1) override;

    // Channel-layout constants — public so the file-scope channel-naming helper
    // (and any external diagnostic code) can read them.
    static constexpr int kChansPerEngine = 14;  // expanded STC-style engine telemetry
    static constexpr int kStatusChans    = 1;   // active_engine_count
    static constexpr int kTotalChans     = kChansPerEngine * kMaxEngines + kStatusChans;

private:
    void readConfigFromParams(const OP_Inputs* inputs);
    void tickEngines(double deltaMs, const OP_Inputs* inputs);

    EngineConfig   mConfig[kMaxEngines];
    EngineRuntime  mRuntime[kMaxEngines];

    int64_t        mExecuteCount = 0;

    // Protocol adapters — stubbed in v0.1 but instantiated so the rest of the
    // pipeline can route through them once v0.3 fills them in.
    MtcAdapter        mMtc;
    LtcAdapter        mLtc;
    ArtnetAdapter     mArtnet;
    ProDJLinkAdapter  mProDJLink;
    StageLinQAdapter  mStageLinQ;
};

} // namespace strukture
