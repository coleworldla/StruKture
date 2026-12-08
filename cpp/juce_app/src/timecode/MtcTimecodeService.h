#pragma once

#include "timecode/TimecodeProtocols.h"

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_core/juce_core.h>

#include <functional>
#include <mutex>
#include <optional>

namespace strukture::timecode {

class MtcTimecodeService final : private juce::MidiInputCallback {
public:
    struct Frame {
        TimecodeParts parts;
        double seconds = 0.0;
        double receivedAtMs = 0.0;
        uint64_t packetCount = 0;
        bool fullFrame = false;
    };

    struct Status {
        juce::String inputDeviceId;
        juce::String inputDeviceName;
        juce::String outputDeviceId;
        juce::String outputDeviceName;
        juce::String inputState = "offline";
        juce::String outputState = "offline";
        juce::String inputError;
        juce::String outputError;
        uint64_t inputPacketCount = 0;
        uint64_t outputSentCount = 0;
        double lastInputAtMs = 0.0;
        double lastOutputAtMs = 0.0;
    };

    MtcTimecodeService();
    ~MtcTimecodeService() override;

    void configure(const juce::String& inputDeviceId,
                   const juce::String& outputDeviceId,
                   bool inputRequired,
                   bool outputRequired);
    void stop();

    std::optional<Frame> latestFrame() const;
    Status status() const;
    juce::var listDevices() const;

    /** the MTC output id that means StruKture's own port "StruKture MTC" (Mac: created by StruKture; Windows: loopMIDI's) */
    static constexpr const char* kOwnPortId = "@strukture";
    static constexpr const char* kOwnPortName = "StruKture MTC";

    bool sendTimecode(double seconds, SmpteRate rate, bool fullFrame);
    /** one quarter-frame message (the manager owns the cadence and the piece: mtcQuarterFrameAt) */
    bool sendQuarterFrame(uint8_t piece, uint8_t value);
    /** a Full Frame (locate) message: the stopped / sought-to frame */
    bool sendFullFrame(const TimecodeParts& parts);

    // Test/helper injection path. This does not touch MIDI hardware.
    void injectQuarterFrameData(uint8_t dataByte, double receivedAtMs);
    /** tests: every message the sender would put on the MIDI output goes here instead (no device needed) */
    void setOutputSinkForTest(std::function<void(const juce::MidiMessage&)> sink);
    void injectFullFrame(const TimecodeParts& parts, double receivedAtMs);

private:
    void handleIncomingMidiMessage(juce::MidiInput* source,
                                   const juce::MidiMessage& message) override;

    void reopenInputLocked(const juce::String& id, bool required);
    void reopenOutputLocked(const juce::String& id, bool required);
    static juce::String resolveDeviceId(const juce::Array<juce::MidiDeviceInfo>& devices, const juce::String& idOrName);
    static juce::String deviceNameForId(const juce::Array<juce::MidiDeviceInfo>& devices,
                                        const juce::String& id);
    static TimecodeParts partsFromMidiFullFrame(const juce::MidiMessage& message);
    static juce::MidiMessage::SmpteTimecodeType midiTypeFromRate(SmpteRate rate);

    mutable std::mutex mutex;
    MtcQuarterFrameAssembler assembler;
    MtcQuarterFrameScheduler outputScheduler;
    std::unique_ptr<juce::MidiInput> input;
    std::unique_ptr<juce::MidiOutput> output;
    Status runtime;
    std::optional<Frame> latest;
    std::function<void(const juce::MidiMessage&)> testSink;
};

} // namespace strukture::timecode
