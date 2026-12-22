#include "timecode/StageLinqService.h"

// Discovery and BeatInfo framing follow the MIT-licensed go-stagelinq
// protocol reference: https://github.com/icedream/go-stagelinq

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <limits>

using namespace juce;

namespace strukture::timecode {
namespace {
constexpr int kDiscoveryPort = 51337;
constexpr double kDeviceTimeoutMs = 10000.0;
constexpr size_t kMaxNetworkStringBytes = 4096;
constexpr uint32_t kMaxBeatInfoBytes = 64 * 1024;
constexpr uint32_t kMaxDecks = 16;
constexpr size_t kMaxDevices = 16;
constexpr std::array<uint8_t, 4> kDiscoveryMagic { 'a', 'i', 'r', 'D' };

double nowMs() {
    return Time::getMillisecondCounterHiRes();
}

void appendU16(std::vector<uint8_t>& out, uint16_t value) {
    out.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
    out.push_back(static_cast<uint8_t>(value & 0xff));
}

void appendU32(std::vector<uint8_t>& out, uint32_t value) {
    out.push_back(static_cast<uint8_t>((value >> 24) & 0xff));
    out.push_back(static_cast<uint8_t>((value >> 16) & 0xff));
    out.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
    out.push_back(static_cast<uint8_t>(value & 0xff));
}

void appendU64(std::vector<uint8_t>& out, uint64_t value) {
    for (int shift = 56; shift >= 0; shift -= 8)
        out.push_back(static_cast<uint8_t>((value >> shift) & 0xff));
}

void appendToken(std::vector<uint8_t>& out, const std::array<uint8_t, 16>& token) {
    out.insert(out.end(), token.begin(), token.end());
}

void appendUtf16NetworkString(std::vector<uint8_t>& out, const String& value) {
    std::vector<uint8_t> encoded;
    for (auto pointer = value.getCharPointer(); !pointer.isEmpty(); ++pointer) {
        const auto codepoint = static_cast<uint32_t>(*pointer);
        if (codepoint <= 0xffff) {
            appendU16(encoded, static_cast<uint16_t>(codepoint));
        } else {
            const auto scalar = codepoint - 0x10000;
            appendU16(encoded, static_cast<uint16_t>(0xd800 + (scalar >> 10)));
            appendU16(encoded, static_cast<uint16_t>(0xdc00 + (scalar & 0x3ff)));
        }
    }
    appendU32(out, static_cast<uint32_t>(encoded.size()));
    out.insert(out.end(), encoded.begin(), encoded.end());
}

bool readUtf16NetworkString(const uint8_t* data,
                            size_t size,
                            size_t& offset,
                            String& value) {
    if (offset + 4 > size) return false;
    const uint32_t byteLength = ByteOrder::bigEndianInt(data + offset);
    offset += 4;
    if (byteLength > kMaxNetworkStringBytes || (byteLength & 1u) != 0 || offset + byteLength > size)
        return false;

    String decoded;
    for (size_t index = 0; index < byteLength; index += 2) {
        const uint16_t first = ByteOrder::bigEndianShort(data + offset + index);
        if (first >= 0xd800 && first <= 0xdbff && index + 3 < byteLength) {
            const uint16_t second = ByteOrder::bigEndianShort(data + offset + index + 2);
            if (second >= 0xdc00 && second <= 0xdfff) {
                const juce_wchar codepoint = static_cast<juce_wchar>(
                    0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00));
                decoded += String::charToString(codepoint);
                index += 2;
                continue;
            }
        }
        decoded += String::charToString(static_cast<juce_wchar>(first));
    }
    offset += byteLength;
    value = decoded;
    return true;
}

double readBigEndianDouble(const uint8_t* data) {
    const uint64_t bits = ByteOrder::bigEndianInt64(data);
    double value = 0.0;
    static_assert(sizeof(value) == sizeof(bits));
    std::memcpy(&value, &bits, sizeof(value));
    return value;
}

std::vector<uint8_t> makeDiscoveryAnnouncement(const std::array<uint8_t, 16>& token,
                                               const String& action) {
    std::vector<uint8_t> packet(kDiscoveryMagic.begin(), kDiscoveryMagic.end());
    appendToken(packet, token);
    appendUtf16NetworkString(packet, "StruKture");
    appendUtf16NetworkString(packet, action);
    appendUtf16NetworkString(packet, "StruKture");
    appendUtf16NetworkString(packet, "0.2.0-beta.2");
    appendU16(packet, 0);
    return packet;
}

bool writeAll(StreamingSocket& socket, const std::vector<uint8_t>& bytes) {
    size_t offset = 0;
    while (offset < bytes.size()) {
        if (socket.waitUntilReady(false, 500) <= 0) return false;
        const int written = socket.write(bytes.data() + offset, static_cast<int>(bytes.size() - offset));
        if (written <= 0) return false;
        offset += static_cast<size_t>(written);
    }
    return true;
}
} // namespace

class StageLinqService::BeatSession final : private Thread {
public:
    BeatSession(StageLinqService& ownerIn,
                Device deviceIn,
                std::array<uint8_t, 16> localTokenIn)
        : Thread("StruKture StageLinQ BeatInfo"),
          owner(ownerIn),
          device(std::move(deviceIn)),
          localToken(localTokenIn),
          key(StageLinqService::deviceKey(device)) {}

    ~BeatSession() override {
        signalThreadShouldExit();
        stopThread(-1);   // a connect gives up after 1.5 s
    }

    void begin() { startThread(Priority::normal); }
    const String& deviceKeyValue() const { return key; }
    bool isRunning() const { return isThreadRunning(); }

private:
    // a session ends when its thread is told to or when BACKUP's gate holds the two-way roles (G5)
    bool ending() const { return threadShouldExit() || owner.talkHeld(); }

    bool readExact(StreamingSocket& socket, void* destination, size_t bytes, int timeoutMs) {
        auto* output = static_cast<uint8_t*>(destination);
        size_t offset = 0;
        const double deadline = nowMs() + timeoutMs;
        while (offset < bytes && !ending()) {
            const int remainingMs = static_cast<int>(std::max(1.0, deadline - nowMs()));
            if (remainingMs <= 1 && nowMs() >= deadline) return false;
            const int ready = socket.waitUntilReady(true, std::min(100, remainingMs));
            if (ready < 0) return false;
            if (ready == 0) continue;
            const int count = socket.read(output + offset, static_cast<int>(bytes - offset), false);
            if (count <= 0) return false;
            offset += static_cast<size_t>(count);
        }
        return offset == bytes;
    }

    bool discoverBeatInfoPort(StreamingSocket& socket, int& beatInfoPort) {
        std::vector<uint8_t> reference;
        appendU32(reference, 1);
        appendToken(reference, localToken);
        appendToken(reference, device.token);
        appendU64(reference, 0);
        if (!writeAll(socket, reference)) return false;

        std::vector<uint8_t> request;
        appendU32(request, 2);
        appendToken(request, localToken);
        if (!writeAll(socket, request)) return false;

        const double deadline = nowMs() + 3000.0;
        while (!ending() && nowMs() < deadline) {
            std::array<uint8_t, 4> idBytes {};
            if (!readExact(socket, idBytes.data(), idBytes.size(), 750)) {
                if (ending()) return false;
                writeAll(socket, reference);
                continue;
            }
            const uint32_t id = ByteOrder::bigEndianInt(idBytes.data());
            if (id == 0) {
                std::array<uint8_t, 20> prefix {};
                if (!readExact(socket, prefix.data(), prefix.size(), 750)) return false;
                const uint32_t nameBytes = ByteOrder::bigEndianInt(prefix.data() + 16);
                if (nameBytes > kMaxNetworkStringBytes || (nameBytes & 1u) != 0) return false;
                std::vector<uint8_t> encodedName(nameBytes);
                if (nameBytes > 0 && !readExact(socket, encodedName.data(), encodedName.size(), 750)) return false;
                std::vector<uint8_t> wrapped;
                appendU32(wrapped, nameBytes);
                wrapped.insert(wrapped.end(), encodedName.begin(), encodedName.end());
                size_t offset = 0;
                String serviceName;
                if (!readUtf16NetworkString(wrapped.data(), wrapped.size(), offset, serviceName)) return false;
                std::array<uint8_t, 2> portBytes {};
                if (!readExact(socket, portBytes.data(), portBytes.size(), 750)) return false;
                const int port = static_cast<int>(ByteOrder::bigEndianShort(portBytes.data()));
                if (serviceName == "BeatInfo" && port > 0)
                    beatInfoPort = port;
            } else if (id == 1) {
                std::array<uint8_t, 40> remainder {};
                if (!readExact(socket, remainder.data(), remainder.size(), 750)) return false;
                return beatInfoPort > 0;
            } else if (id == 2) {
                std::array<uint8_t, 16> tokenBytes {};
                if (!readExact(socket, tokenBytes.data(), tokenBytes.size(), 750)) return false;
            } else {
                return false;
            }
            writeAll(socket, reference);
        }
        return beatInfoPort > 0;
    }

    void run() override {
        // OUTPUT-GATE: G5 - no connect from a STANDBY computer, even one queued just before the hold
        if (device.mainPort <= 0 || owner.talkHeld()) return;
        StreamingSocket mainSocket;
        if (!mainSocket.connect(device.ipAddress, device.mainPort, 1500)) {
            owner.reportSessionError("StageLinQ main connection failed for " + device.name);
            return;
        }
        int beatInfoPort = 0;
        if (!discoverBeatInfoPort(mainSocket, beatInfoPort)) {
            if (!ending()) owner.reportSessionError("StageLinQ BeatInfo service was not advertised by " + device.name);
            return;
        }
        mainSocket.close();

        StreamingSocket beatSocket;
        if (ending()) return;
        if (!beatSocket.connect(device.ipAddress, beatInfoPort, 1500)) {
            owner.reportSessionError("StageLinQ BeatInfo connection failed for " + device.name);
            return;
        }

        std::vector<uint8_t> serviceAnnouncement;
        appendU32(serviceAnnouncement, 0);
        appendToken(serviceAnnouncement, localToken);
        appendUtf16NetworkString(serviceAnnouncement, "BeatInfo");
        appendU16(serviceAnnouncement, static_cast<uint16_t>(std::max(0, beatSocket.getBoundPort())));
        if (!writeAll(beatSocket, serviceAnnouncement)) return;

        const std::vector<uint8_t> startStream { 0, 0, 0, 4, 0, 0, 0, 0 };
        if (!writeAll(beatSocket, startStream)) return;

        while (!ending()) {
            std::array<uint8_t, 4> lengthBytes {};
            if (!readExact(beatSocket, lengthBytes.data(), lengthBytes.size(), 2500)) break;
            const uint32_t length = ByteOrder::bigEndianInt(lengthBytes.data());
            if (length < 16 || length > kMaxBeatInfoBytes) break;
            std::vector<uint8_t> packet(4 + length);
            std::copy(lengthBytes.begin(), lengthBytes.end(), packet.begin());
            if (!readExact(beatSocket, packet.data() + 4, length, 1500)) break;
            std::vector<DeckFrame> parsed;
            String error;
            if (!StageLinqService::parseBeatInfoPacket(packet.data(), packet.size(), parsed, error)) {
                owner.reportSessionError(error);
                break;
            }
            owner.ingestBeatFrames(std::move(parsed), nowMs());
        }
    }

    StageLinqService& owner;
    Device device;
    std::array<uint8_t, 16> localToken {};
    String key;
};

StageLinqService::StageLinqService()
    : Thread("StruKture StageLinQ discovery") {
    auto& random = Random::getSystemRandom();
    for (auto& byte : localToken)
        byte = static_cast<uint8_t>(random.nextInt(256));
}

StageLinqService::~StageLinqService() {
    stop();
}

void StageLinqService::start() {
    if (isThreadRunning()) return;
    auto socket = std::make_unique<DatagramSocket>(true);
    socket->setEnablePortReuse(true);
    if (!socket->bindToPort(kDiscoveryPort)) {
        std::lock_guard<std::mutex> lock(mutex);
        runtimeStatus.state = "error";
        runtimeStatus.error = "Could not bind StageLinQ discovery UDP port 51337";
        return;
    }
    {
        std::lock_guard<std::mutex> lock(mutex);
        discoverySocket = std::move(socket);
        runtimeStatus = Status {};
        frames.clear();
        runtimeStatus.state = "scanning";
        runtimeStatus.error.clear();
    }
    startThread(Priority::normal);
}

void StageLinqService::stop() {
    signalThreadShouldExit();
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (discoverySocket) discoverySocket->shutdown();
    }
    stopThread(-1);

    std::vector<std::unique_ptr<BeatSession>> sessionsToStop;
    {
        std::lock_guard<std::mutex> lock(mutex);
        discoverySocket.reset();
        sessionsToStop = std::move(sessions);
        runtimeStatus = Status {};
        frames.clear();
    }
    sessionsToStop.clear();
}

// BACKUP [0.43.0], G5: the backstop under TimecodeEngineManager's stop - from the instant the gate flips no discovery is
// written, no player is connected to, and a running session lets go (within its 100 ms read step)
void StageLinqService::setTalkHold(const std::atomic<bool>* flag) { talkHold.store(flag); }

bool StageLinqService::talkHeld() const noexcept {
    const auto* flag = talkHold.load(std::memory_order_relaxed);
    return flag != nullptr && flag->load(std::memory_order_relaxed);
}

StageLinqService::Status StageLinqService::status() const {
    std::lock_guard<std::mutex> lock(mutex);
    return runtimeStatus;
}

std::optional<StageLinqService::DeckFrame> StageLinqService::latestFrame(int deckIndex) const {
    std::lock_guard<std::mutex> lock(mutex);
    const auto found = std::find_if(frames.begin(), frames.end(), [deckIndex](const DeckFrame& frame) {
        return frame.deckIndex == deckIndex;
    });
    if (found == frames.end()) return {};
    return *found;
}

bool StageLinqService::parseDiscoveryPacket(const uint8_t* data,
                                            size_t size,
                                            const String& senderIp,
                                            Device& device,
                                            bool& leaving,
                                            String& error) {
    if (data == nullptr || size < kDiscoveryMagic.size() + device.token.size()
        || std::memcmp(data, kDiscoveryMagic.data(), kDiscoveryMagic.size()) != 0) {
        error = "invalid StageLinQ discovery header";
        return false;
    }
    size_t offset = kDiscoveryMagic.size();
    std::copy_n(data + offset, device.token.size(), device.token.begin());
    offset += device.token.size();
    String action;
    if (!readUtf16NetworkString(data, size, offset, device.name)
        || !readUtf16NetworkString(data, size, offset, action)
        || !readUtf16NetworkString(data, size, offset, device.softwareName)
        || !readUtf16NetworkString(data, size, offset, device.softwareVersion)
        || offset + 2 != size) {
        error = "malformed StageLinQ discovery packet";
        return false;
    }
    device.mainPort = static_cast<int>(ByteOrder::bigEndianShort(data + offset));
    device.ipAddress = senderIp;
    if (action == "DISCOVERER_HOWDY_") leaving = false;
    else if (action == "DISCOVERER_EXIT_") leaving = true;
    else {
        error = "invalid StageLinQ discovery action";
        return false;
    }
    error.clear();
    return true;
}

bool StageLinqService::parseBeatInfoPacket(const uint8_t* data,
                                           size_t size,
                                           std::vector<DeckFrame>& output,
                                           String& error) {
    output.clear();
    if (data == nullptr || size < 20) {
        error = "short StageLinQ BeatInfo packet";
        return false;
    }
    const uint32_t length = ByteOrder::bigEndianInt(data);
    if (length != size - 4 || length < 16 || length > kMaxBeatInfoBytes
        || ByteOrder::bigEndianInt(data + 4) != 2) {
        error = "invalid StageLinQ BeatInfo envelope";
        return false;
    }
    const uint64_t clock = ByteOrder::bigEndianInt64(data + 8);
    const uint32_t count = ByteOrder::bigEndianInt(data + 16);
    if (count > kMaxDecks || length != 16u + count * 32u) {
        error = "invalid StageLinQ BeatInfo record count";
        return false;
    }

    const uint8_t* playerData = data + 20;
    const uint8_t* timelineData = playerData + count * 24u;
    output.reserve(count);
    for (uint32_t index = 0; index < count; ++index) {
        DeckFrame frame;
        frame.deckIndex = static_cast<int>(index + 1);
        frame.beat = readBigEndianDouble(playerData + index * 24u);
        frame.totalBeats = readBigEndianDouble(playerData + index * 24u + 8u);
        frame.bpm = readBigEndianDouble(playerData + index * 24u + 16u);
        frame.timelineRaw = readBigEndianDouble(timelineData + index * 8u);
        if (!std::isfinite(frame.beat) || !std::isfinite(frame.totalBeats)
            || !std::isfinite(frame.bpm) || !std::isfinite(frame.timelineRaw)
            || frame.beat < 0.0 || frame.beat > 1.0e9
            || frame.totalBeats < 0.0 || frame.totalBeats > 1.0e9
            || frame.bpm < 0.0 || frame.bpm > 400.0
            || std::abs(frame.timelineRaw) > 1.0e15) {
            error = "non-finite or out-of-range StageLinQ BeatInfo value";
            output.clear();
            return false;
        }
        frame.seconds = frame.bpm > 0.0 && frame.beat > 0.0
            ? std::max(0.0, frame.beat - 1.0) * 60.0 / frame.bpm
            : 0.0;
        if (!std::isfinite(frame.seconds) || frame.seconds > 1.0e9) {
            error = "out-of-range StageLinQ derived time";
            output.clear();
            return false;
        }
        frame.playing = frame.beat > 0.0 && frame.bpm > 0.0;
        frame.clock = clock;
        output.push_back(frame);
    }
    error.clear();
    return true;
}

String StageLinqService::deviceKey(const Device& device) {
    String key = device.ipAddress + ":" + String(device.mainPort) + ":";
    for (auto byte : device.token) key += String::toHexString(static_cast<int>(byte)).paddedLeft('0', 2);
    return key;
}

bool StageLinqService::injectDiscoveryForTest(const uint8_t* data,
                                              size_t size,
                                              const String& senderIp,
                                              double receivedAtMs) {
    return ingestDiscovery(data, size, senderIp, receivedAtMs);
}

bool StageLinqService::injectBeatInfoForTest(const uint8_t* data,
                                             size_t size,
                                             double receivedAtMs) {
    std::vector<DeckFrame> parsed;
    String error;
    if (!parseBeatInfoPacket(data, size, parsed, error)) return false;
    ingestBeatFrames(std::move(parsed), receivedAtMs);
    return true;
}

bool StageLinqService::ingestDiscovery(const uint8_t* data,
                                       size_t size,
                                       const String& senderIp,
                                       double receivedAtMs) {
    Device device;
    bool leaving = false;
    String error;
    if (!parseDiscoveryPacket(data, size, senderIp, device, leaving, error)) return false;
    device.lastPacketAtMs = receivedAtMs;
    if (device.name == "StruKture" && device.softwareName == "StruKture")
        return true;
    const auto key = deviceKey(device);
    {
        std::lock_guard<std::mutex> lock(mutex);
        ++runtimeStatus.discoveryPacketCount;
        runtimeStatus.lastPacketAtMs = receivedAtMs;
        auto found = std::find_if(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [&key](const Device& existing) {
            return deviceKey(existing) == key;
        });
        if (leaving) {
            if (found != runtimeStatus.devices.end()) runtimeStatus.devices.erase(found);
        } else if (found == runtimeStatus.devices.end()) {
            if (runtimeStatus.devices.size() >= kMaxDevices) {
                runtimeStatus.error = "StageLinQ device limit reached";
                return false;
            }
            runtimeStatus.devices.push_back(device);
        } else {
            *found = device;
        }
        runtimeStatus.state = runtimeStatus.devices.empty() ? "scanning" : "online";
    }
    if (!leaving && device.mainPort > 0) ensureSessionForDevice(device);
    return true;
}

void StageLinqService::ingestBeatFrames(std::vector<DeckFrame> nextFrames, double receivedAtMs) {
    std::lock_guard<std::mutex> lock(mutex);
    ++runtimeStatus.beatPacketCount;
    runtimeStatus.lastPacketAtMs = receivedAtMs;
    for (auto& next : nextFrames) {
        next.receivedAtMs = receivedAtMs;
        next.packetCount = runtimeStatus.beatPacketCount;
        auto found = std::find_if(frames.begin(), frames.end(), [&next](const DeckFrame& frame) {
            return frame.deckIndex == next.deckIndex;
        });
        if (found == frames.end()) frames.push_back(next);
        else *found = next;
    }
    runtimeStatus.state = "online";
    runtimeStatus.error.clear();
}

void StageLinqService::reportSessionError(const String& error) {
    std::lock_guard<std::mutex> lock(mutex);
    if (runtimeStatus.beatPacketCount == 0)
        runtimeStatus.error = error;
}

void StageLinqService::ensureSessionForDevice(const Device& device) {
    if (talkHeld()) return;   // G5: no session (a TCP connect) from a STANDBY computer
    const auto key = deviceKey(device);
    std::lock_guard<std::mutex> lock(mutex);
    sessions.erase(std::remove_if(sessions.begin(), sessions.end(), [](const std::unique_ptr<BeatSession>& session) {
        return !session || !session->isRunning();
    }), sessions.end());
    const auto found = std::find_if(sessions.begin(), sessions.end(), [&key](const std::unique_ptr<BeatSession>& session) {
        return session && session->deviceKeyValue() == key && session->isRunning();
    });
    if (found != sessions.end()) return;
    if (sessions.size() >= kMaxDevices) {
        runtimeStatus.error = "StageLinQ session limit reached";
        return;
    }
    auto session = std::make_unique<BeatSession>(*this, device, localToken);
    session->begin();
    sessions.push_back(std::move(session));
}

void StageLinqService::pruneStale(double atMs) {
    std::lock_guard<std::mutex> lock(mutex);
    runtimeStatus.devices.erase(
        std::remove_if(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [atMs](const Device& device) {
            return device.lastPacketAtMs > 0.0 && atMs - device.lastPacketAtMs > kDeviceTimeoutMs;
        }), runtimeStatus.devices.end());
    frames.erase(
        std::remove_if(frames.begin(), frames.end(), [atMs](const DeckFrame& frame) {
            return frame.receivedAtMs > 0.0 && atMs - frame.receivedAtMs > kDeviceTimeoutMs;
        }), frames.end());
    if (runtimeStatus.devices.empty() && frames.empty() && runtimeStatus.state != "error")
        runtimeStatus.state = "scanning";
}

void StageLinqService::run() {
    std::array<uint8_t, 8192> packet {};
    double nextAnnouncementAtMs = 0.0;
    while (!threadShouldExit()) {
        DatagramSocket* socket = nullptr;
        {
            std::lock_guard<std::mutex> lock(mutex);
            socket = discoverySocket.get();
        }
        if (socket == nullptr) break;

        const double atMs = nowMs();
        if (atMs >= nextAnnouncementAtMs) {
            // OUTPUT-GATE: G5 - a STANDBY computer announces nothing (it still hears the players' own discovery)
            if (!talkHeld()) {
                const auto announcement = makeDiscoveryAnnouncement(localToken, "DISCOVERER_HOWDY_");
                socket->write("255.255.255.255", kDiscoveryPort,
                              announcement.data(), static_cast<int>(announcement.size()));
            }
            nextAnnouncementAtMs = atMs + 1000.0;
        }

        if (socket->waitUntilReady(true, 100) > 0) {
            String senderIp;
            int senderPort = 0;
            const int bytes = socket->read(packet.data(), static_cast<int>(packet.size()), false, senderIp, senderPort);
            if (bytes > 0)
                ingestDiscovery(packet.data(), static_cast<size_t>(bytes), senderIp, nowMs());
        }
        pruneStale(nowMs());
    }

}

} // namespace strukture::timecode
