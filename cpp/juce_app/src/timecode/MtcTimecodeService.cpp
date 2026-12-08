#include "timecode/MtcTimecodeService.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>

using namespace juce;

namespace strukture::timecode {
namespace {

double partsToSeconds(const TimecodeParts& parts) {
    char buf[16] {};
    std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d:%02d",
                  std::clamp(parts.hours, 0, 23),
                  std::clamp(parts.minutes, 0, 59),
                  std::clamp(parts.seconds, 0, 59),
                  std::clamp(parts.frames, 0, 99));
    return tcToSec(buf, parts.rate);
}

TimecodeParts partsFromSeconds(double seconds, SmpteRate rate) {
    const auto tc = secToTC(seconds, rate);
    TimecodeParts parts;
    parts.rate = rate;
    if (tc.size() >= 11) {
        parts.hours = std::atoi(tc.substr(0, 2).c_str());
        parts.minutes = std::atoi(tc.substr(3, 2).c_str());
        parts.seconds = std::atoi(tc.substr(6, 2).c_str());
        parts.frames = std::atoi(tc.substr(9, 2).c_str());
    }
    return parts;
}

DynamicObject::Ptr makeDeviceObject(const MidiDeviceInfo& info) {
    auto obj = new DynamicObject();
    obj->setProperty("id", info.identifier);
    obj->setProperty("name", info.name);
    return obj;
}

} // namespace

MtcTimecodeService::MtcTimecodeService() = default;
MtcTimecodeService::~MtcTimecodeService() { stop(); }

void MtcTimecodeService::configure(const String& inputDeviceId,
                                   const String& outputDeviceId,
                                   bool inputRequired,
                                   bool outputRequired) {
    std::lock_guard<std::mutex> lock(mutex);
    reopenInputLocked(inputDeviceId, inputRequired);
    reopenOutputLocked(outputDeviceId, outputRequired);
}

void MtcTimecodeService::stop() {
    std::lock_guard<std::mutex> lock(mutex);
    if (input) {
        input->stop();
        input.reset();
    }
    output.reset();
    outputScheduler.reset();
    runtime.inputState = "offline";
    runtime.outputState = "offline";
}

String MtcTimecodeService::deviceNameForId(const Array<MidiDeviceInfo>& devices, const String& id) {
    for (const auto& device : devices) {
        if (device.identifier == id) return device.name;
    }
    for (const auto& device : devices) {
        if (device.name == id) return device.name;
    }
    return {};
}

String MtcTimecodeService::resolveDeviceId(const Array<MidiDeviceInfo>& devices, const String& idOrName) {
    // Settings keeps the port's NAME (what the picker shows); JUCE opens by identifier - a device interface path on
    // Windows, a CoreMIDI unique id on the Mac - so a name is looked up here (before 0.38.0 it never opened)
    for (const auto& device : devices)
        if (device.identifier == idOrName) return device.identifier;
    for (const auto& device : devices)
        if (device.name == idOrName) return device.identifier;
    return idOrName;
}

void MtcTimecodeService::reopenInputLocked(const String& id, bool required) {
    const bool changed = runtime.inputDeviceId != id;
    runtime.inputDeviceId = id;
    runtime.inputDeviceName = deviceNameForId(MidiInput::getAvailableDevices(), id);
    runtime.inputError = {};

    if (!required) {
        if (input) {
            input->stop();
            input.reset();
        }
        runtime.inputState = "offline";
        return;
    }

    if (id.isEmpty()) {
        if (input) {
            input->stop();
            input.reset();
        }
        runtime.inputState = "offline";
        runtime.inputError = "No MTC input device selected";
        return;
    }

    if (input && !changed) {
        runtime.inputState = "online";
        return;
    }

    if (input) {
        input->stop();
        input.reset();
    }

    input = MidiInput::openDevice(resolveDeviceId(MidiInput::getAvailableDevices(), id), this);
    if (input) {
        input->start();
        runtime.inputState = "online";
    } else {
        runtime.inputState = "error";
        runtime.inputError = "Could not open MTC input device";
    }
}

void MtcTimecodeService::reopenOutputLocked(const String& id, bool required) {
    const bool changed = runtime.outputDeviceId != id;
    runtime.outputDeviceId = id;
    runtime.outputDeviceName = deviceNameForId(MidiOutput::getAvailableDevices(), id);
    runtime.outputError = {};

    if (!required) {
        output.reset();
        outputScheduler.reset();
        runtime.outputState = "offline";
        return;
    }

    if (id.isEmpty()) {
        output.reset();
        outputScheduler.reset();
        runtime.outputState = "offline";
        runtime.outputError = "No MTC output device selected";
        return;
    }

    if (output && !changed) {
        runtime.outputState = "online";
        return;
    }

    output.reset();
    outputScheduler.reset();
    if (id == kOwnPortId) {
        // "StruKture MTC" [0.38.1]: StruKture's own port. macOS (and Linux) publish it as a virtual MIDI source any app
        // can read; Windows has no app-created ports without the preview Windows MIDI Services API, so there it is a
        // loopMIDI port of that name the user made
       #if JUCE_MAC || JUCE_LINUX || JUCE_BSD
        output = MidiOutput::createNewDevice(kOwnPortName);
        runtime.outputDeviceName = kOwnPortName;
        if (!output) runtime.outputError = "Could not create the StruKture MTC port";
       #else
        for (const auto& device : MidiOutput::getAvailableDevices()) {
            if (device.name.equalsIgnoreCase(kOwnPortName)) {
                output = MidiOutput::openDevice(device.identifier);
                runtime.outputDeviceName = device.name;
                break;
            }
        }
        if (!output) runtime.outputError = "No \"StruKture MTC\" port - make one in loopMIDI (New port-name: StruKture MTC, +) and keep loopMIDI running";
       #endif
        runtime.outputState = output ? "online" : "error";
        return;
    }
    output = MidiOutput::openDevice(resolveDeviceId(MidiOutput::getAvailableDevices(), id));
    if (output) {
        runtime.outputState = "online";
    } else {
        runtime.outputState = "error";
        runtime.outputError = "Could not open MTC output device";
    }
}

std::optional<MtcTimecodeService::Frame> MtcTimecodeService::latestFrame() const {
    std::lock_guard<std::mutex> lock(mutex);
    return latest;
}

MtcTimecodeService::Status MtcTimecodeService::status() const {
    std::lock_guard<std::mutex> lock(mutex);
    return runtime;
}

var MtcTimecodeService::listDevices() const {
    auto makeList = [](const Array<MidiDeviceInfo>& devices) {
        Array<var> arr;
        for (const auto& device : devices)
            arr.add(var(makeDeviceObject(device).get()));
        return arr;
    };

    auto obj = new DynamicObject();
    obj->setProperty("inputs", makeList(MidiInput::getAvailableDevices()));
    obj->setProperty("outputs", makeList(MidiOutput::getAvailableDevices()));
    return var(obj);
}

bool MtcTimecodeService::sendTimecode(double seconds, SmpteRate rate, bool fullFrame) {
    std::lock_guard<std::mutex> lock(mutex);
    runtime.outputError = {};

    if (!output) {
        runtime.outputState = runtime.outputDeviceId.isEmpty() ? "offline" : "error";
        runtime.outputError = runtime.outputDeviceId.isEmpty()
            ? "No MTC output device selected"
            : "MTC output device is not open";
        return false;
    }

    const auto parts = partsFromSeconds(seconds, rate);
    if (fullFrame) {
        output->sendMessageNow(MidiMessage::fullFrame(parts.hours, parts.minutes, parts.seconds,
                                                      parts.frames, midiTypeFromRate(rate)));
        outputScheduler.reset();
        ++runtime.outputSentCount;
    } else {
        const auto qf = outputScheduler.next(parts);
        output->sendMessageNow(MidiMessage::quarterFrame(qf.piece, qf.value));
        ++runtime.outputSentCount;
    }

    runtime.lastOutputAtMs = Time::getMillisecondCounterHiRes();
    runtime.outputState = "online";
    return true;
}

void MtcTimecodeService::setOutputSinkForTest(std::function<void(const MidiMessage&)> sink) {
    std::lock_guard<std::mutex> lock(mutex);
    testSink = std::move(sink);
}

bool MtcTimecodeService::sendQuarterFrame(uint8_t piece, uint8_t value) {
    std::lock_guard<std::mutex> lock(mutex);
    runtime.outputError = {};
    if (testSink) {
        testSink(MidiMessage::quarterFrame(piece & 0x07, value & 0x0f));
        ++runtime.outputSentCount;
        runtime.lastOutputAtMs = Time::getMillisecondCounterHiRes();
        runtime.outputState = "online";
        return true;
    }
    if (!output) {
        runtime.outputState = runtime.outputDeviceId.isEmpty() ? "offline" : "error";
        runtime.outputError = runtime.outputDeviceId.isEmpty() ? "No MTC output device selected" : "MTC output device is not open";
        return false;
    }
    output->sendMessageNow(MidiMessage::quarterFrame(piece & 0x07, value & 0x0f));
    ++runtime.outputSentCount;
    runtime.lastOutputAtMs = Time::getMillisecondCounterHiRes();
    runtime.outputState = "online";
    return true;
}

bool MtcTimecodeService::sendFullFrame(const TimecodeParts& parts) {
    std::lock_guard<std::mutex> lock(mutex);
    runtime.outputError = {};
    if (testSink) {
        testSink(MidiMessage::fullFrame(parts.hours, parts.minutes, parts.seconds, parts.frames, midiTypeFromRate(parts.rate)));
        ++runtime.outputSentCount;
        runtime.lastOutputAtMs = Time::getMillisecondCounterHiRes();
        runtime.outputState = "online";
        return true;
    }
    if (!output) {
        runtime.outputState = runtime.outputDeviceId.isEmpty() ? "offline" : "error";
        runtime.outputError = runtime.outputDeviceId.isEmpty() ? "No MTC output device selected" : "MTC output device is not open";
        return false;
    }
    output->sendMessageNow(MidiMessage::fullFrame(parts.hours, parts.minutes, parts.seconds, parts.frames, midiTypeFromRate(parts.rate)));
    ++runtime.outputSentCount;
    runtime.lastOutputAtMs = Time::getMillisecondCounterHiRes();
    runtime.outputState = "online";
    return true;
}

void MtcTimecodeService::injectQuarterFrameData(uint8_t dataByte, double receivedAtMs) {
    std::lock_guard<std::mutex> lock(mutex);
    if (auto parts = assembler.pushDataByte(dataByte)) {
        Frame frame;
        frame.parts = *parts;
        // a cycle's time is the frame its first piece went out in: two frames have passed by its last piece
        const int dir = assembler.lastDirection();
        frame.seconds = std::max(0.0, partsToSeconds(*parts) + (dir > 0 ? 2.0 : dir < 0 ? -2.0 : 0.0) / trueFps(parts->rate));
        frame.receivedAtMs = receivedAtMs;
        frame.packetCount = ++runtime.inputPacketCount;
        frame.fullFrame = false;
        latest = frame;
        runtime.lastInputAtMs = receivedAtMs;
        runtime.inputState = "online";
        runtime.inputError = {};
    }
}

void MtcTimecodeService::injectFullFrame(const TimecodeParts& parts, double receivedAtMs) {
    std::lock_guard<std::mutex> lock(mutex);
    Frame frame;
    frame.parts = parts;
    frame.seconds = partsToSeconds(parts);
    frame.receivedAtMs = receivedAtMs;
    frame.packetCount = ++runtime.inputPacketCount;
    frame.fullFrame = true;
    latest = frame;
    runtime.lastInputAtMs = receivedAtMs;
    runtime.inputState = "online";
    runtime.inputError = {};
    assembler.reset();
}

void MtcTimecodeService::handleIncomingMidiMessage(MidiInput*, const MidiMessage& message) {
    const double atMs = Time::getMillisecondCounterHiRes();
    if (message.isQuarterFrame()) {
        const auto dataByte = static_cast<uint8_t>(((message.getQuarterFrameSequenceNumber() & 0x07) << 4)
                                                 | (message.getQuarterFrameValue() & 0x0f));
        injectQuarterFrameData(dataByte, atMs);
        return;
    }

    if (message.isFullFrame()) {
        injectFullFrame(partsFromMidiFullFrame(message), atMs);
    }
}

TimecodeParts MtcTimecodeService::partsFromMidiFullFrame(const MidiMessage& message) {
    int hours = 0;
    int minutes = 0;
    int seconds = 0;
    int frames = 0;
    MidiMessage::SmpteTimecodeType type = MidiMessage::fps30;
    message.getFullFrameParameters(hours, minutes, seconds, frames, type);

    TimecodeParts parts;
    parts.hours = hours;
    parts.minutes = minutes;
    parts.seconds = seconds;
    parts.frames = frames;
    switch (type) {
        case MidiMessage::fps24: parts.rate = SmpteRate::Rate_24; break;
        case MidiMessage::fps25: parts.rate = SmpteRate::Rate_25; break;
        case MidiMessage::fps30drop: parts.rate = SmpteRate::Rate_29_97DF; break;
        case MidiMessage::fps30: parts.rate = SmpteRate::Rate_30; break;
        default: parts.rate = SmpteRate::Rate_30; break;
    }
    return parts;
}

MidiMessage::SmpteTimecodeType MtcTimecodeService::midiTypeFromRate(SmpteRate rate) {
    switch (rate) {
        case SmpteRate::Rate_24:
        case SmpteRate::Rate_23_976:
            return MidiMessage::fps24;
        case SmpteRate::Rate_25:
            return MidiMessage::fps25;
        case SmpteRate::Rate_29_97:
        case SmpteRate::Rate_29_97DF:
            return MidiMessage::fps30drop;
        case SmpteRate::Rate_30:
        case SmpteRate::Count:
        default:
            return MidiMessage::fps30;
    }
}

} // namespace strukture::timecode
