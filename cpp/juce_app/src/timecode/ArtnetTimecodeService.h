#pragma once

#include "HostResolver.h"
#include "timecode/TimecodeProtocols.h"

#include <juce_core/juce_core.h>

#include <mutex>
#include <optional>

namespace strukture::timecode {

class ArtnetTimecodeService final : private juce::Thread {
public:
    struct Settings {
        int inputPort = 6454;
        juce::String outputHost = "255.255.255.255";
        int outputPort = 6454;
        bool broadcast = true;
    };

    struct Frame {
        TimecodeParts parts;
        double seconds = 0.0;
        double receivedAtMs = 0.0;
        uint64_t packetCount = 0;
        juce::String senderHost;
        int senderPort = 0;
    };

    struct Status {
        Settings settings;
        juce::String inputState = "offline";
        juce::String outputState = "offline";
        juce::String inputError;
        juce::String outputError;
        uint64_t inputPacketCount = 0;
        uint64_t outputSentCount = 0;
        uint64_t triggerSentCount = 0;
        double lastInputAtMs = 0.0;
        double lastOutputAtMs = 0.0;
        double lastTriggerAtMs = 0.0;
        juce::String lastSenderHost;
        int lastSenderPort = 0;
        /** when lastSenderHost was last heard (ms, Time::getMillisecondCounterHiRes): BACKUP's witness [X29, 0.43.0] */
        double lastSenderAtMs = 0.0;
    };

    ArtnetTimecodeService();
    ~ArtnetTimecodeService() override;

    void configure(const Settings& settings, bool inputRequired, bool outputRequired);
    void stop();

    std::optional<Frame> latestFrame() const;
    Status status() const;

    bool sendTimecode(double seconds, SmpteRate rate);
    bool sendTrigger(uint8_t key, uint8_t subKey, const juce::String& payload);

    // Test/helper injection path. This does not touch the UDP socket.
    bool injectPacket(const uint8_t* data, size_t size, double receivedAtMs,
                      const juce::String& senderHost = "test", int senderPort = 0);

private:
    void run() override;
    void restartInputLocked(bool required);
    bool writePacketLocked(const std::vector<uint8_t>& packet, bool trigger);
    static double partsToSeconds(const TimecodeParts& parts);

    mutable std::mutex mutex;
    Settings currentSettings;
    std::unique_ptr<juce::DatagramSocket> inputSocket;
    juce::DatagramSocket outputSocket { true };
    HostResolver outputHosts;
    bool inputRequired = false;
    bool outputRequired = false;
    Status runtime;
    std::optional<Frame> latest;
};

} // namespace strukture::timecode
