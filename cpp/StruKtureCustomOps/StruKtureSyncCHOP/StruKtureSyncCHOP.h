#pragma once

#include "CHOP_CPlusPlusBase.h"
#include "StruKtureCustomOpsCommon.h"
#if STRUKTURE_USE_RUST_CORE
#include "strukture_rust_ffi.h"
#endif

#include <array>

namespace strukture {

class StruKtureSyncCHOP final : public TD::CHOP_CPlusPlusBase
{
public:
    explicit StruKtureSyncCHOP(const TD::OP_NodeInfo* info);
    ~StruKtureSyncCHOP() override;

    void getGeneralInfo(TD::CHOP_GeneralInfo* info, const TD::OP_Inputs* inputs, void* reserved) override;
    bool getOutputInfo(TD::CHOP_OutputInfo* info, const TD::OP_Inputs* inputs, void* reserved) override;
    void getChannelName(int32_t index, TD::OP_String* name, const TD::OP_Inputs* inputs, void* reserved) override;
    void execute(TD::CHOP_Output* output, const TD::OP_Inputs* inputs, void* reserved) override;

    int32_t getNumInfoCHOPChans(void* reserved) override;
    void getInfoCHOPChan(int32_t index, TD::OP_InfoCHOPChan* chan, void* reserved) override;
    bool getInfoDATSize(TD::OP_InfoDATSize* infoSize, void* reserved) override;
    void getInfoDATEntries(int32_t index, int32_t nEntries, TD::OP_InfoDATEntries* entries, void* reserved) override;

    void setupParameters(TD::OP_ParameterManager* manager, void* reserved) override;
    void pulsePressed(const char* name, void* reserved) override;

    static constexpr int kNumChannels = 19;

private:
    struct SyncFrame
    {
        double currentBpm = 120.0;
        double originalBpm = 120.0;
        double ratio = 1.0;
        double rate = 1.0;
        double latencyMs = 0.0;
        double timeSeconds = 0.0;
        double timeNormalized = 0.0;
        int beatCurrent = 0;
        int beatInBar = 1;
        int barCurrent = 1;
        int phraseCurrent = 1;
        int beatsPerBar = 4;
        int phraseBars = 8;
        bool isDownbeat = false;
        bool locked = false;
        uint32_t providedFlags = 0;
    };

    SyncFrame readFrame(const TD::OP_Inputs* inputs) const;
    double readInputChannel(const TD::OP_CHOPInput* chop, const char* name, double fallback, bool& found) const;
    double readParamDouble(const TD::OP_Inputs* inputs, const char* name, double fallback) const;
    int readParamInt(const TD::OP_Inputs* inputs, const char* name, int fallback) const;
    void resetPulses();

    const TD::OP_NodeInfo* mNodeInfo = nullptr;
    int mPreviousBeat = -1;
    int mPreviousBar = -1;
    int mPreviousPhrase = -1;
    int64_t mCookCount = 0;
    SyncFrame mLastFrame;
#if STRUKTURE_USE_RUST_CORE
    StruktureContext* mRustContext = nullptr;
#endif

};

} // namespace strukture
