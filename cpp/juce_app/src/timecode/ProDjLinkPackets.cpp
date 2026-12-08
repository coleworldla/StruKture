#include "timecode/ProDjLinkPackets.h"

#include <cmath>
#include <cstring>

using namespace juce;

namespace strukture::timecode::djlink {
namespace {
/** byte 21 of the port-50000 startup packets: 04 initial / 03 claims in the CDJ-3000 compatible templates, 02 keep-alive */
constexpr uint8_t kStructInitial = 0x04;
constexpr uint8_t kStructClaim = 0x03;
constexpr uint8_t kStructKeepAlive = 0x02;

String readName(const uint8_t* data, size_t size) {
    size_t length = 0;
    while (length < size && data[length] != 0) ++length;
    return String::fromUTF8(reinterpret_cast<const char*>(data), static_cast<int>(length)).trim();
}

/** The shared head of every port-50000 packet: magic, type, subtype 00, the 20-byte name at 0c, 01, structure byte, length. */
std::vector<uint8_t> startupHead(const LocalIdentity& self, uint8_t type, uint8_t structure, size_t length) {
    std::vector<uint8_t> packet(length, 0);
    std::copy(kMagic.begin(), kMagic.end(), packet.begin());
    packet[0x0a] = type;
    packet[0x0b] = 0x00;
    const auto name = self.name.toRawUTF8();
    const size_t nameLength = std::min<size_t>(std::strlen(name), 20);
    std::memcpy(packet.data() + 0x0c, name, nameLength);
    packet[0x20] = 0x01;
    packet[0x21] = structure;
    packet[0x22] = static_cast<uint8_t>((length >> 8) & 0xff);
    packet[0x23] = static_cast<uint8_t>(length & 0xff);
    return packet;
}
} // namespace

bool hasMagic(const uint8_t* data, size_t size) {
    return data != nullptr && size > kMagic.size() && std::memcmp(data, kMagic.data(), kMagic.size()) == 0;
}

uint16_t readU16(const uint8_t* data) {
    return static_cast<uint16_t>((data[0] << 8) | data[1]);
}

uint32_t readU32(const uint8_t* data) {
    return (static_cast<uint32_t>(data[0]) << 24) | (static_cast<uint32_t>(data[1]) << 16)
         | (static_cast<uint32_t>(data[2]) << 8) | static_cast<uint32_t>(data[3]);
}

String ipToString(const std::array<uint8_t, 4>& ip) {
    return String(ip[0]) + "." + String(ip[1]) + "." + String(ip[2]) + "." + String(ip[3]);
}

bool ipFromString(const String& text, std::array<uint8_t, 4>& ip) {
    StringArray parts;
    parts.addTokens(text.trim(), ".", {});
    if (parts.size() != 4) return false;
    for (int i = 0; i < 4; ++i) {
        if (!parts[i].containsOnly("0123456789") || parts[i].isEmpty()) return false;
        const int value = parts[i].getIntValue();
        if (value < 0 || value > 255) return false;
        ip[static_cast<size_t>(i)] = static_cast<uint8_t>(value);
    }
    return true;
}

int packetType(const uint8_t* data, size_t size) {
    return hasMagic(data, size) ? static_cast<int>(data[0x0a]) : -1;
}

// ---- port 50000

std::vector<uint8_t> buildInitialAnnouncement(const LocalIdentity& self) {
    auto packet = startupHead(self, 0x0a, kStructInitial, 0x26);
    packet[0x24] = 0x01;
    packet[0x25] = 0x40;
    return packet;
}

std::vector<uint8_t> buildClaimStage1(const LocalIdentity& self, uint8_t counter) {
    auto packet = startupHead(self, 0x00, kStructClaim, 0x2c);
    packet[0x24] = counter;
    packet[0x25] = 0x01;
    std::copy(self.mac.begin(), self.mac.end(), packet.begin() + 0x26);
    return packet;
}

std::vector<uint8_t> buildClaimStage2(const LocalIdentity& self, uint8_t device, uint8_t counter, bool autoAssign) {
    auto packet = startupHead(self, 0x02, kStructClaim, 0x32);
    std::copy(self.ip.begin(), self.ip.end(), packet.begin() + 0x24);
    std::copy(self.mac.begin(), self.mac.end(), packet.begin() + 0x28);
    packet[0x2e] = device;
    packet[0x2f] = counter;
    packet[0x30] = 0x01;
    packet[0x31] = autoAssign ? 0x01 : 0x02;
    return packet;
}

std::vector<uint8_t> buildClaimFinal(const LocalIdentity& self, uint8_t device, uint8_t counter) {
    auto packet = startupHead(self, 0x04, kStructClaim, 0x26);
    packet[0x24] = device;
    packet[0x25] = counter;
    return packet;
}

std::vector<uint8_t> buildKeepAlive(const LocalIdentity& self, uint8_t device, uint8_t peers) {
    auto packet = startupHead(self, 0x06, kStructKeepAlive, 0x36);
    packet[0x24] = device;
    // 01: other devices were already present when we started — StruKture only joins a network it can hear
    packet[0x25] = 0x01;
    std::copy(self.mac.begin(), self.mac.end(), packet.begin() + 0x26);
    std::copy(self.ip.begin(), self.ip.end(), packet.begin() + 0x2c);
    packet[0x30] = peers;
    packet[0x34] = 0x01;
    // 64 here keeps CDJ-3000s on player 5 or 6 from dropping off the network
    packet[0x35] = 0x64;
    return packet;
}

bool parseAnnounce(const uint8_t* data, size_t size, Announce& out, String& error) {
    if (!hasMagic(data, size) || size < 0x24) {
        error = "not a DJ Link announcement";
        return false;
    }
    out = Announce {};
    out.name = readName(data + 0x0c, 20);
    switch (data[0x0a]) {
        case 0x0a:
            out.kind = AnnounceKind::initial;
            break;
        case 0x00:
            out.kind = AnnounceKind::claimStage1;
            if (size >= 0x2c) std::memcpy(out.mac.data(), data + 0x26, 6);
            break;
        case 0x02:
            if (size < 0x32) { error = "short claim packet"; return false; }
            out.kind = AnnounceKind::claimStage2;
            std::memcpy(out.ip.data(), data + 0x24, 4);
            std::memcpy(out.mac.data(), data + 0x28, 6);
            out.hasIp = true;
            out.device = data[0x2e];
            break;
        case 0x04:
            if (size < 0x26) { error = "short claim packet"; return false; }
            out.kind = AnnounceKind::claimFinal;
            out.device = data[0x24];
            break;
        case 0x05:
            if (size < 0x25) { error = "short assignment packet"; return false; }
            out.kind = AnnounceKind::assignFinished;
            out.device = data[0x24];
            break;
        case 0x06:
            if (size < 0x36) { error = "short keep-alive"; return false; }
            out.kind = AnnounceKind::keepAlive;
            out.device = data[0x24];
            std::memcpy(out.mac.data(), data + 0x26, 6);
            std::memcpy(out.ip.data(), data + 0x2c, 4);
            out.hasIp = true;
            out.peers = data[0x30];
            out.deviceType = data[0x34];
            break;
        case 0x08:
            if (size < 0x29) { error = "short conflict packet"; return false; }
            out.kind = AnnounceKind::conflict;
            out.device = data[0x24];
            std::memcpy(out.ip.data(), data + 0x25, 4);
            out.hasIp = true;
            break;
        default:
            out.kind = AnnounceKind::other;
            break;
    }
    error.clear();
    return true;
}

// ---- port 50002

bool playStateAdvances(int playState) {
    // 03 playing, 04 looping, 07 cue play, 09 searching — the playhead moves
    return playState == 0x03 || playState == 0x04 || playState == 0x07 || playState == 0x09;
}

bool parseCdjStatus(const uint8_t* data, size_t size, CdjStatus& out, String& error) {
    if (!hasMagic(data, size) || data[0x0a] != 0x0a) {
        error = "not a CDJ status packet";
        return false;
    }
    // Every generation sends at least d0 bytes; the packet counter at c8 is the last field read here.
    if (size < 0xcc) {
        error = "short CDJ status packet";
        return false;
    }
    out = CdjStatus {};
    out.length = size;
    out.name = readName(data + 0x0b, 20);
    out.device = data[0x21];
    if (out.device <= 0 || out.device > 0x7f) {
        error = "invalid CDJ status device number";
        return false;
    }
    out.activity = data[0x27];
    out.sourcePlayer = data[0x28];
    out.slot = data[0x29];
    out.trackType = data[0x2a];
    out.rekordboxId = readU32(data + 0x2c);
    out.trackNumber = readU16(data + 0x32);
    out.usbState = data[0x6f];
    out.sdState = data[0x73];
    out.playState = data[0x7b];
    out.firmware = String::fromUTF8(reinterpret_cast<const char*>(data + 0x7c), 4).trim().retainCharacters("0123456789.");
    out.flags = data[0x89];
    out.master = (out.flags & 0x20) != 0;
    out.synced = (out.flags & 0x10) != 0;
    out.onAir = (out.flags & 0x08) != 0;
    out.playing = (out.flags & 0x40) != 0 || playStateAdvances(out.playState);
    const uint32_t pitchRaw = readU32(data + 0x8c);
    out.pitch = static_cast<double>(pitchRaw) / static_cast<double>(0x100000);
    if (!(out.pitch >= 0.0 && out.pitch <= 2.0)) out.pitch = 1.0;
    const uint16_t validity = readU16(data + 0x90);
    const uint16_t bpmRaw = readU16(data + 0x92);
    out.trackBpm = validity == 0x7fff || bpmRaw == 0xffff ? 0.0 : static_cast<double>(bpmRaw) / 100.0;
    if (out.trackBpm != 0.0 && (out.trackBpm < 20.0 || out.trackBpm > 400.0)) {
        error = "out-of-range CDJ status BPM";
        return false;
    }
    const uint32_t beat = readU32(data + 0xa0);
    out.beat = beat == 0xffffffffu ? 0u : beat;
    out.beatInBar = data[0xa6];
    out.masterHandoff = data[0x9f];
    out.packetCounter = readU32(data + 0xc8);
    error.clear();
    return std::isfinite(out.pitch) && std::isfinite(out.trackBpm);
}

bool parseMixerStatus(const uint8_t* data, size_t size, MixerStatus& out, String& error) {
    if (!hasMagic(data, size) || data[0x0a] != 0x29 || size < 0x30) {
        error = "not a mixer status packet";
        return false;
    }
    out = MixerStatus {};
    out.name = readName(data + 0x0b, 20);
    out.device = data[0x21];
    out.master = (data[0x27] & 0x20) != 0;
    const uint16_t bpmRaw = readU16(data + 0x2e);
    out.bpm = bpmRaw == 0xffff ? 0.0 : static_cast<double>(bpmRaw) / 100.0;
    error.clear();
    return true;
}

// ---- port 50001

bool parseBeatPacket(const uint8_t* data, size_t size, BeatPacket& out, String& error) {
    if (!hasMagic(data, size) || data[0x0a] != 0x28 || size < 0x60) {
        error = "not a beat packet";
        return false;
    }
    out = BeatPacket {};
    out.device = data[0x21];
    out.nextBeatMs = readU32(data + 0x24);
    out.nextBarMs = readU32(data + 0x2c);
    out.pitch = static_cast<double>(readU32(data + 0x54)) / static_cast<double>(0x100000);
    if (!(out.pitch >= 0.0 && out.pitch <= 2.0)) out.pitch = 1.0;
    const uint16_t bpmRaw = readU16(data + 0x5a);
    out.trackBpm = bpmRaw == 0xffff ? 0.0 : static_cast<double>(bpmRaw) / 100.0;
    out.beatInBar = data[0x5c];
    if (out.device <= 0) { error = "invalid beat device number"; return false; }
    error.clear();
    return true;
}

bool parsePositionPacket(const uint8_t* data, size_t size, PositionPacket& out, String& error) {
    if (!hasMagic(data, size) || data[0x0a] != 0x0b || size < 0x3c) {
        error = "not an absolute position packet";
        return false;
    }
    out = PositionPacket {};
    out.device = data[0x21];
    out.trackLengthSec = readU32(data + 0x24);
    out.playheadMs = readU32(data + 0x28);
    out.pitchPercent = static_cast<double>(static_cast<int32_t>(readU32(data + 0x2c))) / 100.0;
    const uint32_t bpmRaw = readU32(data + 0x38);
    out.effectiveBpm = bpmRaw == 0xffffffffu ? 0.0 : static_cast<double>(bpmRaw) / 10.0;
    if (out.device <= 0 || !std::isfinite(out.pitchPercent) || std::abs(out.pitchPercent) > 100.0) {
        error = "invalid absolute position packet";
        return false;
    }
    error.clear();
    return true;
}

bool parseOnAirPacket(const uint8_t* data, size_t size, OnAirPacket& out, String& error) {
    if (!hasMagic(data, size) || data[0x0a] != 0x03 || size < 0x28) {
        error = "not a channels-on-air packet";
        return false;
    }
    out = OnAirPacket {};
    out.device = data[0x21];
    for (size_t i = 0; i < 4; ++i) out.onAir[i] = data[0x24 + i] != 0;
    const uint16_t remaining = readU16(data + 0x22);
    if (remaining >= 0x11 && size >= 0x2f) {
        out.onAir[4] = data[0x2d] != 0;
        out.onAir[5] = data[0x2e] != 0;
        out.channels = 6;
    }
    error.clear();
    return true;
}

} // namespace strukture::timecode::djlink
