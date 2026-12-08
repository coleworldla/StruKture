#include "StruKtureSyncCHOP.h"
#include "strukture_rust_ffi.h"

#include <cassert>
#include <cstring>
#include <string>

using namespace TD;

namespace strukture {
namespace {

const char* kChannelNames[StruKtureSyncCHOP::kNumChannels] = {
    "sync_bpm_current",
    "sync_bpm_original",
    "sync_tempo_ratio",
    "sync_playback_rate",
    "sync_latency_ms",
    "sync_locked",
    "time_seconds",
    "time_normalized",
    "beat_current",
    "beat_in_bar",
    "beat_phase",
    "beat_pulse",
    "beat_is_downbeat",
    "bar_current",
    "bar_phase",
    "bar_pulse",
    "phrase_current",
    "phrase_phase",
    "phrase_pulse",
};

void appendFloat(OP_ParameterManager* manager, const char* name, const char* label,
                 double defaultValue, double minSlider = 0.0, double maxSlider = 1.0)
{
    OP_NumericParameter p;
    p.name = name;
    p.label = label;
    p.defaultValues[0] = defaultValue;
    p.minSliders[0] = minSlider;
    p.maxSliders[0] = maxSlider;
    [[maybe_unused]] const OP_ParAppendResult res = manager->appendFloat(p);
    assert(res == OP_ParAppendResult::Success);
}

void appendInt(OP_ParameterManager* manager, const char* name, const char* label,
               int defaultValue, int minSlider = 0, int maxSlider = 16)
{
    OP_NumericParameter p;
    p.name = name;
    p.label = label;
    p.defaultValues[0] = defaultValue;
    p.minSliders[0] = minSlider;
    p.maxSliders[0] = maxSlider;
    [[maybe_unused]] const OP_ParAppendResult res = manager->appendInt(p);
    assert(res == OP_ParAppendResult::Success);
}

void appendToggle(OP_ParameterManager* manager, const char* name, const char* label, bool defaultValue)
{
    OP_NumericParameter p;
    p.name = name;
    p.label = label;
    p.defaultValues[0] = defaultValue ? 1.0 : 0.0;
    [[maybe_unused]] const OP_ParAppendResult res = manager->appendToggle(p);
    assert(res == OP_ParAppendResult::Success);
}

} // namespace

extern "C" {

DLLEXPORT void FillCHOPPluginInfo(CHOP_PluginInfo* info)
{
    if (!info->setAPIVersion(CHOPCPlusPlusAPIVersion)) return;
    info->customOPInfo.opType->setString("Strukturesync");
    info->customOPInfo.opLabel->setString("StruKture Sync");
    info->customOPInfo.opIcon->setString("SYN");
    info->customOPInfo.authorName->setString("StruKture");
    info->customOPInfo.authorEmail->setString("strukture@local");
    info->customOPInfo.minInputs = 0;
    info->customOPInfo.maxInputs = 1;
    info->customOPInfo.opHelpURL->setString("https://github.com/TouchDesigner/CustomOperatorSamples");
}

DLLEXPORT CHOP_CPlusPlusBase* CreateCHOPInstance(const OP_NodeInfo* info)
{
    return new StruKtureSyncCHOP(info);
}

DLLEXPORT void DestroyCHOPInstance(CHOP_CPlusPlusBase* instance)
{
    delete static_cast<StruKtureSyncCHOP*>(instance);
}

} // extern "C"

StruKtureSyncCHOP::StruKtureSyncCHOP(const OP_NodeInfo* info)
    : mNodeInfo(info)
{
#if STRUKTURE_USE_RUST_CORE
    mRustContext = strukture_context_create();
#endif
}

StruKtureSyncCHOP::~StruKtureSyncCHOP()
{
#if STRUKTURE_USE_RUST_CORE
    if (mRustContext)
    {
        strukture_context_destroy(mRustContext);
        mRustContext = nullptr;
    }
#endif
}

void StruKtureSyncCHOP::getGeneralInfo(CHOP_GeneralInfo* info, const OP_Inputs*, void*)
{
    info->cookEveryFrameIfAsked = true;
    info->timeslice = false;
    info->inputMatchIndex = 0;
}

bool StruKtureSyncCHOP::getOutputInfo(CHOP_OutputInfo* info, const OP_Inputs*, void*)
{
    info->numChannels = kNumChannels;
    info->numSamples = 1;
    info->sampleRate = 60;
    return true;
}

void StruKtureSyncCHOP::getChannelName(int32_t index, OP_String* name, const OP_Inputs*, void*)
{
    if (index >= 0 && index < kNumChannels) name->setString(kChannelNames[index]);
}

double StruKtureSyncCHOP::readInputChannel(const OP_CHOPInput* chop, const char* wanted,
                                       double fallback, bool& found) const
{
    found = false;
    if (!chop || !wanted) return fallback;
    for (int32_t c = 0; c < chop->numChannels; ++c)
    {
        const char* channelName = chop->getChannelName(c);
        if (channelName && std::strcmp(channelName, wanted) == 0)
        {
            found = true;
            return static_cast<double>(chop->getChannelData(c)[0]);
        }
    }
    return fallback;
}

double StruKtureSyncCHOP::readParamDouble(const OP_Inputs* inputs, const char* name, double fallback) const
{
    if (!inputs || !name) return fallback;
    const double value = inputs->getParDouble(name, 0);
    return std::isfinite(value) ? value : fallback;
}

int StruKtureSyncCHOP::readParamInt(const OP_Inputs* inputs, const char* name, int fallback) const
{
    if (!inputs || !name) return fallback;
    return inputs->getParInt(name, 0);
}

StruKtureSyncCHOP::SyncFrame StruKtureSyncCHOP::readFrame(const OP_Inputs* inputs) const
{
    SyncFrame frame;
    const bool useInput = readParamInt(inputs, "Useinput", 1) != 0;
    const double fallbackBpm = safeBpm(readParamDouble(inputs, "Fallbackbpm", 120.0), 120.0);
    const double minPlaybackRate = readParamDouble(inputs, "Minplaybackrate", 0.5);
    const double maxPlaybackRate = std::max(minPlaybackRate, readParamDouble(inputs, "Maxplaybackrate", 2.0));
    const int lockMode = readParamInt(inputs, "Lockmode", 2);
    const OP_CHOPInput* chop = (useInput && inputs && inputs->getNumInputs() > 0) ? inputs->getInputCHOP(0) : nullptr;

    bool foundCurrent = false;
    bool foundOriginal = false;
    bool foundLatency = false;
    bool foundTime = false;
    bool foundNorm = false;
    bool foundBeat = false;
    bool foundBeatInBar = false;
    bool foundDownbeat = false;
    bool foundBar = false;
    bool foundPhrase = false;

    const double paramCurrent = readParamDouble(inputs, "Currentbpm", fallbackBpm);
    const double paramOriginal = readParamDouble(inputs, "Originalbpm", paramCurrent);

    frame.currentBpm = readInputChannel(chop, "sync_bpm_current", paramCurrent, foundCurrent);
    frame.originalBpm = readInputChannel(chop, "sync_bpm_original", paramOriginal, foundOriginal);
    frame.latencyMs = readInputChannel(chop, "sync_latency_ms", readParamDouble(inputs, "Latencyms", 0.0), foundLatency);
    frame.timeSeconds = readInputChannel(chop, "time_seconds", readParamDouble(inputs, "Timeseconds", 0.0), foundTime);
    frame.timeNormalized = readInputChannel(chop, "time_normalized", readParamDouble(inputs, "Timenormalized", 0.0), foundNorm);
    frame.beatCurrent = static_cast<int>(readInputChannel(chop, "beat_current", readParamInt(inputs, "Beatcurrent", 0), foundBeat));
    frame.beatInBar = static_cast<int>(readInputChannel(chop, "beat_in_bar", readParamInt(inputs, "Beatinbar", 1), foundBeatInBar));
    frame.isDownbeat = readInputChannel(chop, "beat_is_downbeat", readParamInt(inputs, "Isdownbeat", 0), foundDownbeat) >= 0.5;
    frame.barCurrent = static_cast<int>(readInputChannel(chop, "bar_current", readParamInt(inputs, "Barcurrent", 1), foundBar));
    frame.phraseCurrent = static_cast<int>(readInputChannel(chop, "phrase_current", readParamInt(inputs, "Phrasecurrent", 1), foundPhrase));

    frame.beatsPerBar = std::max(1, readParamInt(inputs, "Beatsperbar", 4));
    frame.phraseBars = std::max(1, readParamInt(inputs, "Phrasebars", 8));
    frame.providedFlags = 0;
    if (foundBeat) frame.providedFlags |= STRUKTURE_SYNC_PROVIDED_BEAT;
    if (foundBeatInBar) frame.providedFlags |= STRUKTURE_SYNC_PROVIDED_BEAT_IN_BAR;
    if (foundDownbeat) frame.providedFlags |= STRUKTURE_SYNC_PROVIDED_DOWNBEAT;
    if (foundBar) frame.providedFlags |= STRUKTURE_SYNC_PROVIDED_BAR;
    if (foundPhrase) frame.providedFlags |= STRUKTURE_SYNC_PROVIDED_PHRASE;

    const bool validBpm = frame.currentBpm > 0.0 && frame.originalBpm > 0.0;
    const bool foundTiming = foundCurrent || foundBeat || foundTime || foundBar || foundPhrase;
    if (lockMode == 0) frame.locked = validBpm;
    else if (lockMode == 1) frame.locked = validBpm && useInput && chop != nullptr && foundTiming;
    else frame.locked = validBpm && (foundTiming || !useInput || chop == nullptr);
    frame.currentBpm = safeBpm(frame.currentBpm, fallbackBpm);
    frame.originalBpm = safeBpm(frame.originalBpm, frame.currentBpm);
    frame.ratio = tempoRatio(frame.currentBpm, frame.originalBpm);
    frame.rate = clampDouble(frame.ratio, minPlaybackRate, maxPlaybackRate);
    frame.timeNormalized = clampDouble(frame.timeNormalized, 0.0, 1.0);

    if ((!foundBeat || !foundBar || !foundPhrase) && frame.currentBpm > 0.0)
    {
        const double adjustedTime = std::max(0.0, frame.timeSeconds + frame.latencyMs * 0.001);
        const double beats = adjustedTime * frame.currentBpm / 60.0;
        if (!foundBeat) frame.beatCurrent = static_cast<int>(std::floor(beats));
        if (!foundBeatInBar) frame.beatInBar = (frame.beatCurrent % frame.beatsPerBar) + 1;
        if (!foundDownbeat) frame.isDownbeat = frame.beatInBar == 1;
        if (!foundBar) frame.barCurrent = static_cast<int>(std::floor(beats / frame.beatsPerBar)) + 1;
        if (!foundPhrase) frame.phraseCurrent = static_cast<int>(std::floor((frame.barCurrent - 1) / frame.phraseBars)) + 1;
    }

    frame.beatInBar = std::max(1, frame.beatInBar);
    frame.barCurrent = std::max(1, frame.barCurrent);
    frame.phraseCurrent = std::max(1, frame.phraseCurrent);
    (void)foundOriginal;
    (void)foundLatency;
    (void)foundTime;
    (void)foundNorm;
    return frame;
}

void StruKtureSyncCHOP::execute(CHOP_Output* output, const OP_Inputs* inputs, void*)
{
    ++mCookCount;
    SyncFrame frame = readFrame(inputs);
#if STRUKTURE_USE_RUST_CORE
    if (mRustContext)
    {
        StruktureSyncInput rustInput {};
        rustInput.current_bpm = frame.currentBpm;
        rustInput.original_bpm = frame.originalBpm;
        rustInput.time_seconds = frame.timeSeconds;
        rustInput.time_normalized = frame.timeNormalized;
        rustInput.latency_ms = frame.latencyMs;
        rustInput.min_playback_rate = readParamDouble(inputs, "Minplaybackrate", 0.5);
        rustInput.max_playback_rate = readParamDouble(inputs, "Maxplaybackrate", 2.0);
        rustInput.beat_current = frame.beatCurrent;
        rustInput.beat_in_bar = frame.beatInBar;
        rustInput.bar_current = frame.barCurrent;
        rustInput.phrase_current = frame.phraseCurrent;
        rustInput.beats_per_bar = frame.beatsPerBar;
        rustInput.phrase_bars = frame.phraseBars;
        rustInput.is_downbeat = frame.isDownbeat ? 1 : 0;
        rustInput.locked = frame.locked ? 1 : 0;
        rustInput.provided_flags = frame.providedFlags;

        StruktureSyncOutput rustOutput {};
        if (strukture_update_sync_frame(mRustContext, rustInput, &rustOutput) == 0)
        {
            output->channels[0][0] = static_cast<float>(rustOutput.current_bpm);
            output->channels[1][0] = static_cast<float>(rustOutput.original_bpm);
            output->channels[2][0] = static_cast<float>(rustOutput.tempo_ratio);
            output->channels[3][0] = static_cast<float>(rustOutput.playback_rate);
            output->channels[4][0] = static_cast<float>(rustOutput.latency_ms);
            output->channels[5][0] = rustOutput.locked ? 1.0f : 0.0f;
            output->channels[6][0] = static_cast<float>(rustOutput.time_seconds);
            output->channels[7][0] = static_cast<float>(rustOutput.time_normalized);
            output->channels[8][0] = static_cast<float>(rustOutput.beat_current);
            output->channels[9][0] = static_cast<float>(rustOutput.beat_in_bar);
            output->channels[10][0] = static_cast<float>(rustOutput.beat_phase);
            output->channels[11][0] = static_cast<float>(rustOutput.beat_pulse);
            output->channels[12][0] = rustOutput.is_downbeat ? 1.0f : 0.0f;
            output->channels[13][0] = static_cast<float>(rustOutput.bar_current);
            output->channels[14][0] = static_cast<float>(rustOutput.bar_phase);
            output->channels[15][0] = static_cast<float>(rustOutput.bar_pulse);
            output->channels[16][0] = static_cast<float>(rustOutput.phrase_current);
            output->channels[17][0] = static_cast<float>(rustOutput.phrase_phase);
            output->channels[18][0] = static_cast<float>(rustOutput.phrase_pulse);

            frame.currentBpm = rustOutput.current_bpm;
            frame.originalBpm = rustOutput.original_bpm;
            frame.ratio = rustOutput.tempo_ratio;
            frame.rate = rustOutput.playback_rate;
            frame.latencyMs = rustOutput.latency_ms;
            frame.locked = rustOutput.locked != 0;
            frame.timeSeconds = rustOutput.time_seconds;
            frame.timeNormalized = rustOutput.time_normalized;
            frame.beatCurrent = rustOutput.beat_current;
            frame.beatInBar = rustOutput.beat_in_bar;
            frame.isDownbeat = rustOutput.is_downbeat != 0;
            frame.barCurrent = rustOutput.bar_current;
            frame.phraseCurrent = rustOutput.phrase_current;
            mLastFrame = frame;
            return;
        }
    }
#endif
    const double adjustedTime = std::max(0.0, frame.timeSeconds + frame.latencyMs * 0.001);
    const double beats = frame.currentBpm > 0.0 ? adjustedTime * frame.currentBpm / 60.0 : 0.0;
    const double bars = beats / std::max(1, frame.beatsPerBar);
    const double phrases = bars / std::max(1, frame.phraseBars);
    const float beatPulse = pulseFromChange(frame.beatCurrent, mPreviousBeat);
    const float barPulse = pulseFromChange(frame.barCurrent, mPreviousBar);
    const float phrasePulse = pulseFromChange(frame.phraseCurrent, mPreviousPhrase);

    output->channels[0][0] = static_cast<float>(frame.currentBpm);
    output->channels[1][0] = static_cast<float>(frame.originalBpm);
    output->channels[2][0] = static_cast<float>(frame.ratio);
    output->channels[3][0] = static_cast<float>(frame.rate);
    output->channels[4][0] = static_cast<float>(frame.latencyMs);
    output->channels[5][0] = frame.locked ? 1.0f : 0.0f;
    output->channels[6][0] = static_cast<float>(frame.timeSeconds);
    output->channels[7][0] = static_cast<float>(frame.timeNormalized);
    output->channels[8][0] = static_cast<float>(frame.beatCurrent);
    output->channels[9][0] = static_cast<float>(frame.beatInBar);
    output->channels[10][0] = static_cast<float>(fractionalPart(beats));
    output->channels[11][0] = beatPulse;
    output->channels[12][0] = frame.isDownbeat ? 1.0f : 0.0f;
    output->channels[13][0] = static_cast<float>(frame.barCurrent);
    output->channels[14][0] = static_cast<float>(fractionalPart(bars));
    output->channels[15][0] = barPulse;
    output->channels[16][0] = static_cast<float>(frame.phraseCurrent);
    output->channels[17][0] = static_cast<float>(fractionalPart(phrases));
    output->channels[18][0] = phrasePulse;
    mLastFrame = frame;
}

void StruKtureSyncCHOP::resetPulses()
{
    mPreviousBeat = -1;
    mPreviousBar = -1;
    mPreviousPhrase = -1;
#if STRUKTURE_USE_RUST_CORE
    if (mRustContext) strukture_context_reset(mRustContext);
#endif
}

int32_t StruKtureSyncCHOP::getNumInfoCHOPChans(void*)
{
    return 3;
}

void StruKtureSyncCHOP::getInfoCHOPChan(int32_t index, OP_InfoCHOPChan* chan, void*)
{
    if (index == 0) { chan->name->setString("cook_count"); chan->value = static_cast<float>(mCookCount); }
    if (index == 1) { chan->name->setString("last_bpm"); chan->value = static_cast<float>(mLastFrame.currentBpm); }
    if (index == 2) { chan->name->setString("locked"); chan->value = mLastFrame.locked ? 1.0f : 0.0f; }
}

bool StruKtureSyncCHOP::getInfoDATSize(OP_InfoDATSize* infoSize, void*)
{
    infoSize->rows = 3;
    infoSize->cols = 2;
    infoSize->byColumn = false;
    return true;
}

void StruKtureSyncCHOP::getInfoDATEntries(int32_t index, int32_t, OP_InfoDATEntries* entries, void*)
{
    if (index == 0) { entries->values[0]->setString("package"); entries->values[1]->setString(kPackageName); }
    if (index == 1) { entries->values[0]->setString("operator"); entries->values[1]->setString("StruKtureSyncCHOP"); }
    if (index == 2) { entries->values[0]->setString("version"); entries->values[1]->setString(kPackageVersion); }
}

void StruKtureSyncCHOP::setupParameters(OP_ParameterManager* manager, void*)
{
    appendFloat(manager, "Currentbpm", "Current BPM", 120.0, 40.0, 220.0);
    appendFloat(manager, "Originalbpm", "Original BPM", 120.0, 40.0, 220.0);
    appendFloat(manager, "Timeseconds", "Time Seconds", 0.0, 0.0, 600.0);
    appendFloat(manager, "Timenormalized", "Time Normalized", 0.0, 0.0, 1.0);
    appendInt(manager, "Beatcurrent", "Beat Current", 0, 0, 4096);
    appendInt(manager, "Beatinbar", "Beat In Bar", 1, 1, 16);
    appendInt(manager, "Barcurrent", "Bar Current", 1, 1, 2048);
    appendInt(manager, "Phrasecurrent", "Phrase Current", 1, 1, 512);
    appendToggle(manager, "Isdownbeat", "Is Downbeat", false);
    appendFloat(manager, "Latencyms", "Latency ms", 0.0, -250.0, 250.0);
    appendInt(manager, "Beatsperbar", "Beats Per Bar", 4, 1, 16);
    appendInt(manager, "Phrasebars", "Phrase Bars", 8, 1, 32);
    appendToggle(manager, "Useinput", "Use Input", true);
    appendFloat(manager, "Fallbackbpm", "Fallback BPM", 120.0, 40.0, 220.0);
    appendFloat(manager, "Minplaybackrate", "Min Playback Rate", 0.5, 0.1, 2.0);
    appendFloat(manager, "Maxplaybackrate", "Max Playback Rate", 2.0, 0.5, 4.0);

    const char* lockNames[] = { "manual", "input", "hybrid" };
    const char* lockLabels[] = { "Manual", "Input", "Hybrid" };
    OP_StringParameter lockMode;
    lockMode.name = "Lockmode";
    lockMode.label = "Lock Mode";
    lockMode.defaultValue = "hybrid";
    [[maybe_unused]] const OP_ParAppendResult menuRes = manager->appendMenu(lockMode, 3, lockNames, lockLabels);
    assert(menuRes == OP_ParAppendResult::Success);

    OP_NumericParameter reset;
    reset.name = "Resetpulse";
    reset.label = "Reset Pulse";
    [[maybe_unused]] const OP_ParAppendResult resetRes = manager->appendPulse(reset);
    assert(resetRes == OP_ParAppendResult::Success);
}

void StruKtureSyncCHOP::pulsePressed(const char* name, void*)
{
    if (name && std::strcmp(name, "Resetpulse") == 0) resetPulses();
}

} // namespace strukture
