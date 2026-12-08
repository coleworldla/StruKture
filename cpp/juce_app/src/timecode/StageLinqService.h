#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>

namespace strukture::timecode {

class StageLinqService final : private juce::Thread {
public:
    struct Device {
        std::array<uint8_t, 16> token {};
        juce::String ipAddress;
        juce::String name;
        juce::String softwareName;
        juce::String softwareVersion;
        int mainPort = 0;
        double lastPacketAtMs = 0.0;
    };

    struct DeckFrame {
        int deckIndex = 0;
        double beat = 0.0;
        double totalBeats = 0.0;
        double bpm = 0.0;
        double seconds = 0.0;
        double timelineRaw = 0.0;
        bool playing = false;
        uint64_t clock = 0;
        uint64_t packetCount = 0;
        double receivedAtMs = 0.0;
    };

    struct Status {
        juce::String state = "offline";
        juce::String error;
        uint64_t discoveryPacketCount = 0;
        uint64_t beatPacketCount = 0;
        double lastPacketAtMs = 0.0;
        std::vector<Device> devices;
    };

    StageLinqService();
    ~StageLinqService() override;

    void start();
    void stop();
    /** BACKUP [0.43.0], G5 backstop: the OutputGate's roles flag; while it reads true no discovery is written and no
     *  player is connected to */
    void setTalkHold(const std::atomic<bool>* flag);
    Status status() const;
    std::optional<DeckFrame> latestFrame(int deckIndex) const;

    static bool parseDiscoveryPacket(const uint8_t* data,
                                     size_t size,
                                     const juce::String& senderIp,
                                     Device& device,
                                     bool& leaving,
                                     juce::String& error);
    static bool parseBeatInfoPacket(const uint8_t* data,
                                    size_t size,
                                    std::vector<DeckFrame>& frames,
                                    juce::String& error);

    bool injectDiscoveryForTest(const uint8_t* data,
                                size_t size,
                                const juce::String& senderIp,
                                double receivedAtMs);
    bool injectBeatInfoForTest(const uint8_t* data,
                               size_t size,
                               double receivedAtMs);

private:
    class BeatSession;
    friend class BeatSession;

    void run() override;
    bool ingestDiscovery(const uint8_t* data,
                         size_t size,
                         const juce::String& senderIp,
                         double receivedAtMs);
    void ingestBeatFrames(std::vector<DeckFrame> nextFrames, double receivedAtMs);
    void reportSessionError(const juce::String& error);
    void ensureSessionForDevice(const Device& device);
    void pruneStale(double atMs);
    static juce::String deviceKey(const Device& device);

    mutable std::mutex mutex;
    std::unique_ptr<juce::DatagramSocket> discoverySocket;
    std::array<uint8_t, 16> localToken {};
    Status runtimeStatus;
    std::vector<DeckFrame> frames;
    std::vector<std::unique_ptr<BeatSession>> sessions;

    /** BACKUP [0.43.0]: the OutputGate's roles flag (not owned; nullptr = never held) */
    std::atomic<const std::atomic<bool>*> talkHold { nullptr };
    bool talkHeld() const noexcept;
};

} // namespace strukture::timecode
