#include "timecode/NativeLtcOutput.h"

#include "backup/OutputGate.h"

#include <cmath>

using namespace juce;

namespace strukture::timecode {

namespace {
LtcRate ltcRateOf(SmpteRate rate) {
    const auto& spec = getRateSpec(rate);
    LtcRate r;
    r.fps = static_cast<double>(spec.num) / static_cast<double>(spec.den);
    r.nom = spec.nominalFps;
    r.dropFrame = spec.dropFrame;
    return r;
}

constexpr int kMaxChannels = 8; // the LTC channel picker's CH 1 … CH 8
} // namespace

NativeLtcOutput::NativeLtcOutput(ClockSource source) : clock(std::move(source)) {
    manager.addChangeListener(this);
}

NativeLtcOutput::~NativeLtcOutput() {
    manager.removeChangeListener(this);
    std::lock_guard<std::mutex> lock(configMutex);
    closeLocked();
}

var NativeLtcOutput::listDevices() {
    Array<var> outs;
    OwnedArray<AudioIODeviceType> types;
    manager.createAudioDeviceTypes(types);
    for (auto* type : types) {
        type->scanForDevices();
        for (const auto& name : type->getDeviceNames(false)) {
            auto* o = new DynamicObject();
            o->setProperty("type", type->getTypeName());
            o->setProperty("name", name);
            outs.add(var(o));
        }
    }
    auto* root = new DynamicObject();
    root->setProperty("outputs", outs);
    return var(root);
}

void NativeLtcOutput::closeLocked() {
    manager.removeAudioCallback(this);
    manager.closeAudioDevice();
}

var NativeLtcOutput::configure(const var& config) {
    std::lock_guard<std::mutex> lock(configMutex);
    const auto* o = config.getDynamicObject();
    const bool wantOn = o != nullptr && static_cast<bool>(o->getProperty("enabled"));
    const String wantDevice = o ? o->getProperty("device").toString() : String();
    const String ch = o ? o->getProperty("channel").toString() : String("both");
    const double db = o && o->hasProperty("levelDb") ? static_cast<double>(o->getProperty("levelDb")) : -10.0;
    amp.store(static_cast<float>(std::pow(10.0, std::clamp(db, -60.0, 0.0) / 20.0)));
    const int wantChannel = std::clamp(ch.getIntValue(), 0, kMaxChannels);
    // a level is read live; another device, channel or on / off (or a reopen asked for: Core Audio restarted, a device
    // came back) opens the device again
    const bool reopen = wantOn != enabled.load() || wantDevice != deviceName || wantChannel != channel.load()
        || (o != nullptr && static_cast<bool>(o->getProperty("reopen")));
    enabled.store(wantOn);
    channel.store(wantChannel);
    if (reopen) {
        closeLocked();
        deviceName = wantDevice;
        lastError.clear();
        if (wantOn) openLocked();
    }
    return statusLocked();
}

void NativeLtcOutput::openLocked() {
    // the device by its name, in whichever device type has it (CoreAudio on a Mac, WASAPI first on Windows)
    String typeName;
    // (the manager's own device types: they also tell it when a device comes or goes — changeListenerCallback)
    if (deviceName.isNotEmpty()) {
        for (auto* type : manager.getAvailableDeviceTypes()) {
            type->scanForDevices();
            if (type->getDeviceNames(false).contains(deviceName)) { typeName = type->getTypeName(); break; }
        }
        if (typeName.isEmpty()) { lastError = "no output device \"" + deviceName + "\""; return; }
    }
    if (typeName.isNotEmpty()) manager.setCurrentAudioDeviceType(typeName, true);
    deviceType = manager.getCurrentAudioDeviceType();
    String err = manager.initialise(0, 2, nullptr, false);
    if (err.isEmpty()) {
        AudioDeviceManager::AudioDeviceSetup setup;
        manager.getAudioDeviceSetup(setup);
        if (deviceName.isNotEmpty()) setup.outputDeviceName = deviceName;
        setup.inputDeviceName = {};
        setup.useDefaultInputChannels = false;
        setup.inputChannels.clear();
        // every output up to 8 (the device keeps the ones it has): an LTC channel past the stereo pair is open too
        setup.useDefaultOutputChannels = false;
        setup.outputChannels.clear();
        setup.outputChannels.setRange(0, kMaxChannels, true);
        err = manager.setAudioDeviceSetup(setup, true);
    }
    if (err.isNotEmpty() || manager.getCurrentAudioDevice() == nullptr) {
        lastError = err.isNotEmpty() ? err : String("could not open the output device");
        closeLocked();
        return;
    }
    manager.addAudioCallback(this);
}

var NativeLtcOutput::status() const {
    std::lock_guard<std::mutex> lock(configMutex);
    return statusLocked();
}

var NativeLtcOutput::statusLocked() const {
    auto* o = new DynamicObject();
    auto* device = manager.getCurrentAudioDevice();
    String error = lastError;
    if (enabled.load() && error.isEmpty() && device != nullptr && !onAskedDevice.load())
        error = "\"" + deviceName + "\" went away - LTC is silent until it is back";
    o->setProperty("state", !enabled.load() ? "off" : error.isNotEmpty() ? "error" : device ? "running" : "starting");
    o->setProperty("device", device && onAskedDevice.load() ? device->getName() : deviceName);
    o->setProperty("deviceType", deviceType);
    o->setProperty("sampleRate", sampleRate.load());
    o->setProperty("outputLatencyMs", outputLatencyMs.load());
    o->setProperty("channels", deviceChannels.load());
    o->setProperty("channel", channel.load());
    o->setProperty("error", error);
    o->setProperty("renderedFrames", static_cast<double>(renderedFrames.load()));
    // the device callback's own load and its dropouts (machine health in SHOW CHECK) [0.40.0]
    o->setProperty("callbackLoad", device != nullptr ? manager.getCpuUsage() : -1.0);
    o->setProperty("xruns", device != nullptr ? manager.getXRunCount() : -1);
    return var(o);
}

var NativeLtcOutput::health() const {
    return health(Time::getMillisecondCounterHiRes() + outputLatencyMs.load());
}

var NativeLtcOutput::health(double heardNowMs) const {
    static const char* const kClockNames[] = { "", "none", "silent", "hold", "running", "fallback", "held" };
    const int state = std::clamp(clockState.load(), 0, 6);
    const double jumpAt = lastJumpAtMs.load();
    const double blockAt = lastBlockAtMs.load();
    auto* o = new DynamicObject();
    o->setProperty("clock", String(kClockNames[state]));
    o->setProperty("errMs", lastErrMs.load());
    o->setProperty("speed", lastSpeed.load());
    o->setProperty("jumps", static_cast<double>(jumpCount.load()));
    o->setProperty("lastJumpAgeMs", jumpAt > 0.0 ? var(heardNowMs - jumpAt) : var());
    o->setProperty("lastJumpErrMs", lastJumpErrMs.load());
    o->setProperty("lastBlockAgeMs", blockAt > 0.0 ? var(std::max(0.0, heardNowMs - blockAt)) : var());
    o->setProperty("renderedFrames", static_cast<double>(renderedFrames.load()));
    return var(o);
}

// The manager's device list changed (an interface unplugged or back, Core Audio restarted). JUCE falls back to the
// default output when the open device goes away — LTC is held silent there (onAskedDevice) — and does not return by
// itself: the device asked for is opened again as soon as it is listed.
void NativeLtcOutput::changeListenerCallback(ChangeBroadcaster*) {
    std::unique_lock<std::mutex> lock(configMutex, std::try_to_lock);
    if (!lock.owns_lock() || !enabled.load() || deviceName.isEmpty()) return; // configure() is opening it right now
    // a device that failed to open stays closed until it is asked for again (no retry loop); one that was not
    // listed when asked for opens once it is
    if (lastError.isNotEmpty() && !lastError.startsWith("no output device")) return;
    auto* device = manager.getCurrentAudioDevice();
    if (device != nullptr && device->getName() == deviceName) return;
    for (auto* type : manager.getAvailableDeviceTypes()) {
        if (type->getDeviceNames(false).contains(deviceName)) {
            closeLocked();
            lastError.clear();
            openLocked();
            return;
        }
    }
}

void NativeLtcOutput::audioDeviceAboutToStart(AudioIODevice* device) {
    // the message thread, while the device opens (deviceName is not being written now)
    onAskedDevice.store(deviceName.isEmpty() || device->getName() == deviceName);
    sampleRate.store(device->getCurrentSampleRate());
    // JUCE's output latency already counts the device buffer (Core Audio and WASAPI alike)
    outputLatencyMs.store(1000.0 * device->getOutputLatencyInSamples() / std::max(1.0, device->getCurrentSampleRate()));
    deviceChannels.store(device->getActiveOutputChannels().countNumberOfSetBits());
    const int want = std::max(4096, device->getCurrentBufferSizeSamples() * 2);
    if (scratchSize < want) { scratch.allocate(static_cast<size_t>(want), true); scratchSize = want; }
    anchored = false;
}

void NativeLtcOutput::audioDeviceStopped() {
    anchored = false;
}

void NativeLtcOutput::audioDeviceIOCallbackWithContext(const float* const*, int, float* const* outputs, int numOutputs,
                                                       int numSamples, const AudioIODeviceCallbackContext&) {
    const bool silent = !onAskedDevice.load() || scratchSize < numSamples; // a fallback device, or an oversized block
    // the first sample of this block is heard one output latency from now
    const double atMs = Time::getMillisecondCounterHiRes() + outputLatencyMs.load();
    if (silent) {
        lastBlockAtMs.store(atMs);
        clockState.store(kFallback);
    } else {
        renderBlock(scratch.get(), numSamples, atMs, sampleRate.load());
    }
    const int only = channel;
    for (int c = 0; c < numOutputs; ++c) {
        if (outputs[c] == nullptr) continue;
        if (!silent && (only == 0 || only == c + 1)) std::memcpy(outputs[c], scratch.get(), sizeof(float) * static_cast<size_t>(numSamples));
        else std::memset(outputs[c], 0, sizeof(float) * static_cast<size_t>(numSamples));
    }
    if (silent) anchored = false;
    renderedFrames.fetch_add(static_cast<uint64_t>(numSamples));
}

void NativeLtcOutput::renderForTest(float* out, int frames, double atMs, double rate) {
    renderBlock(out, frames, atMs, rate);
}

void NativeLtcOutput::setHoldFlag(const std::atomic<bool>* flag, const backup::OutputGate* counter) {
    holdCounter.store(counter);
    holdFlag.store(flag);
}

void NativeLtcOutput::renderBlock(float* mono, int frames, double atMs, double rate) {
    renderClock(mono, frames, atMs, rate);
    // OUTPUT-GATE: G4 - a STANDBY computer's LTC out is silent [0.43.0]. The block was rendered all the same (tau, the
    // anchor and the HOLD phase ran on as if heard), so the first block after the release carries on the waveform: no jump
    const auto* hold = holdFlag.load(std::memory_order_relaxed);
    if (hold != nullptr && hold->load(std::memory_order_relaxed)) {
        std::fill(mono, mono + frames, 0.0f);
        clockState.store(kHeld);
        if (const auto* counter = holdCounter.load(std::memory_order_relaxed)) counter->countHeld(backup::OutPath::ltcNative);
    }
}

void NativeLtcOutput::renderClock(float* mono, int frames, double atMs, double rate) {
    lastBlockAtMs.store(atMs);
    Clock c = clock ? clock(atMs) : Clock {};
    if (c.busy) {
        // the clock's owner was publishing it this instant: the last reading, run on to now, stands in for it
        c = lastClock;
        if (c.valid && c.running) c.seconds += (atMs - lastClockAtMs) / 1000.0;
    } else {
        lastClock = c;
        lastClockAtMs = atMs;
    }
    if (!c.valid || rate <= 0.0 || (!c.running && !c.hold)) {
        clockState.store(!c.valid || rate <= 0.0 ? kNone : kSilent);
        std::fill(mono, mono + frames, 0.0f);
        anchored = false;
        return;
    }
    const LtcRate r = ltcRateOf(c.rate);
    const float a = amp.load();
    if (!c.running) {
        clockState.store(kHold);
        // HOLD: the stopped frame, again and again (its own phase, so the frame always plays whole)
        const double frameStart = std::floor(c.seconds * r.fps + 1.0e-6) / r.fps;
        const double period = 1.0 / r.fps;
        for (int k = 0; k < frames; ++k) {
            renderer.render(mono + k, 1, frameStart + holdPhase, 1.0 / rate, r, a);
            holdPhase += 1.0 / rate;
            if (holdPhase >= period) holdPhase -= period;
        }
        anchored = false;
        return;
    }
    holdPhase = 0.0;
    // running: a big difference (a seek, a song change, the first block) jumps; a small one is nudged out by running up
    // to 0.3 % fast or slow (3 ms a second, as the page's LTC does), so the waveform never breaks
    const double err = anchored ? c.seconds - tau : 1.0e9;
    // a re-anchor of a waveform already running is a jump (the dots: a seek, a song change, a drift past 40 ms); the first
    // anchor after a start, a HOLD or a silence is not
    if (anchored && std::abs(err) > 0.040) {
        jumpCount.fetch_add(1);
        lastJumpAtMs.store(atMs);
        lastJumpErrMs.store(-err * 1000.0);
    }
    lastErrMs.store(anchored ? -err * 1000.0 : 0.0);
    double speed = 1.0;
    if (std::abs(err) > 0.040) tau = c.seconds;
    else speed = 1.0 + std::clamp(err * 2.0, -0.003, 0.003);
    anchored = true;
    lastSpeed.store(speed);
    clockState.store(kRunning);
    const double dtau = speed / rate;
    renderer.render(mono, frames, tau, dtau, r, a);
    tau += dtau * frames;
}

} // namespace strukture::timecode
