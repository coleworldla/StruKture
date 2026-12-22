#include "timecode/TimecodeProtocols.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>

namespace strukture::timecode {

void MtcQuarterFrameAssembler::reset() {
    nibbles.fill(0);
    seen.fill(false);
    lastPiece = -1;
    direction = 0;
    piecesInCycle = 0;
}

TimecodeParts timecodePartsForFrame(int64_t frame, SmpteRate rate) {
    TimecodeParts parts;
    parts.rate = rate;
    // the middle of the frame, so the label never rounds into a neighbour
    const auto tc = secToTC((static_cast<double>(std::max<int64_t>(0, frame)) + 0.5) / trueFps(rate), rate);
    if (tc.size() >= 11) {
        parts.hours = std::atoi(tc.substr(0, 2).c_str()) % 24;   // past midnight it is 00 again, as in the LTC
        parts.minutes = std::atoi(tc.substr(3, 2).c_str());
        parts.seconds = std::atoi(tc.substr(6, 2).c_str());
        parts.frames = std::atoi(tc.substr(9, 2).c_str());
    }
    return parts;
}

int64_t mtcQuarterFrameIndex(double seconds, SmpteRate rate) {
    return static_cast<int64_t>(std::floor(seconds * trueFps(rate) * 4.0 + 1.0e-6));
}

MtcQuarterFrameMessage mtcQuarterFrameAt(int64_t quarterFrame, SmpteRate rate) {
    const int64_t q = std::max<int64_t>(0, quarterFrame);
    const auto piece = static_cast<uint8_t>(q % 8);
    const auto data = encodeMtcQuarterFrameData(timecodePartsForFrame((q - piece) / 4, rate));
    return { piece, static_cast<uint8_t>(data[piece] & 0x0f) };
}

uint8_t mtcRateCode(SmpteRate rate) {
    switch (rate) {
        case SmpteRate::Rate_24:      return 0;
        case SmpteRate::Rate_25:      return 1;
        case SmpteRate::Rate_29_97:
        case SmpteRate::Rate_29_97DF: return 2;
        case SmpteRate::Rate_30:      return 3;
        case SmpteRate::Rate_23_976:  return 0;
        case SmpteRate::Count:        return 3;
        default: return 3;
    }
}

SmpteRate smpteRateFromMtcCode(uint8_t code) {
    switch (code & 0x03) {
        case 0: return SmpteRate::Rate_24;
        case 1: return SmpteRate::Rate_25;
        // MIDI Time Code type 2 is 30-drop, whose real clock rate is 29.97 DF.
        case 2: return SmpteRate::Rate_29_97DF;
        default: return SmpteRate::Rate_30;
    }
}

std::array<uint8_t, 8> encodeMtcQuarterFrameData(const TimecodeParts& parts) {
    const uint8_t hh = static_cast<uint8_t>(std::max(0, parts.hours) % 24);
    const uint8_t mm = static_cast<uint8_t>(std::clamp(parts.minutes, 0, 59));
    const uint8_t ss = static_cast<uint8_t>(std::clamp(parts.seconds, 0, 59));
    const uint8_t ff = static_cast<uint8_t>(std::clamp(parts.frames, 0, 99));
    const uint8_t rate = mtcRateCode(parts.rate);

    return {
        static_cast<uint8_t>(0x00 | (ff & 0x0f)),
        static_cast<uint8_t>(0x10 | ((ff >> 4) & 0x01)),
        static_cast<uint8_t>(0x20 | (ss & 0x0f)),
        static_cast<uint8_t>(0x30 | ((ss >> 4) & 0x03)),
        static_cast<uint8_t>(0x40 | (mm & 0x0f)),
        static_cast<uint8_t>(0x50 | ((mm >> 4) & 0x03)),
        static_cast<uint8_t>(0x60 | (hh & 0x0f)),
        static_cast<uint8_t>(0x70 | ((rate << 1) | ((hh >> 4) & 0x01))),
    };
}

void MtcQuarterFrameScheduler::reset() {
    nextPiece = 0;
}

MtcQuarterFrameMessage MtcQuarterFrameScheduler::next(const TimecodeParts& parts) {
    const auto data = encodeMtcQuarterFrameData(parts);
    const uint8_t piece = static_cast<uint8_t>(nextPiece & 0x07);
    nextPiece = static_cast<uint8_t>((piece + 1) & 0x07);
    return { piece, static_cast<uint8_t>(data[static_cast<size_t>(piece)] & 0x0f) };
}

double mtcQuarterFrameIntervalMs(SmpteRate rate) {
    return 1000.0 / (std::max(1.0, trueFps(rate)) * 4.0);
}

double nextMtcQuarterFrameDeadlineMs(double previousDeadlineMs, double nowMs, SmpteRate rate) {
    const double intervalMs = mtcQuarterFrameIntervalMs(rate);
    double deadlineMs = std::isfinite(previousDeadlineMs) && previousDeadlineMs > 0.0
        ? previousDeadlineMs
        : nowMs;
    do {
        deadlineMs += intervalMs;
    } while (deadlineMs <= nowMs);
    return deadlineMs;
}

std::optional<TimecodeParts> MtcQuarterFrameAssembler::pushDataByte(uint8_t data) {
    const int piece = (data >> 4) & 0x07;
    const uint8_t value = data & 0x0f;

    if (lastPiece < 0) {
        nibbles[static_cast<size_t>(piece)] = value;
        seen[static_cast<size_t>(piece)] = true;
        lastPiece = piece;
        piecesInCycle = 1;
        return std::nullopt;
    }

    const int delta = (piece - lastPiece + 8) % 8;
    const int candidateDirection = delta == 1 ? 1 : (delta == 7 ? -1 : 0);
    if (candidateDirection == 0 || (direction != 0 && candidateDirection != direction)) {
        // A duplicate, skipped piece, or direction change invalidates the
        // partial cycle. Seed a fresh cycle with the current piece so the next
        // seven ordered messages can recover without stale nibbles.
        reset();
        nibbles[static_cast<size_t>(piece)] = value;
        seen[static_cast<size_t>(piece)] = true;
        lastPiece = piece;
        piecesInCycle = 1;
        return std::nullopt;
    }

    if (direction == 0)
        direction = candidateDirection;
    nibbles[static_cast<size_t>(piece)] = value;
    seen[static_cast<size_t>(piece)] = true;
    lastPiece = piece;
    ++piecesInCycle;

    if (piecesInCycle < 8 || !std::all_of(seen.begin(), seen.end(), [](bool v) { return v; }))
        return std::nullopt;
    // only a cycle that closes on its own last piece holds one cycle's fields (joined mid-cycle, the next close does)
    if (piece != (direction > 0 ? 7 : 0))
        return std::nullopt;

    TimecodeParts out;
    out.frames = static_cast<int>((nibbles[0] & 0x0f) | ((nibbles[1] & 0x01) << 4));
    out.seconds = static_cast<int>((nibbles[2] & 0x0f) | ((nibbles[3] & 0x03) << 4));
    out.minutes = static_cast<int>((nibbles[4] & 0x0f) | ((nibbles[5] & 0x03) << 4));
    out.hours = static_cast<int>((nibbles[6] & 0x0f) | ((nibbles[7] & 0x01) << 4));
    out.rate = smpteRateFromMtcCode(static_cast<uint8_t>((nibbles[7] >> 1) & 0x03));
    const int nominalFps = getRateSpec(out.rate).nominalFps;
    const bool valid = out.hours <= 23
        && out.minutes <= 59
        && out.seconds <= 59
        && out.frames >= 0
        && out.frames < nominalFps;
    completedDirection = direction;
    reset();
    return valid ? std::optional<TimecodeParts>(out) : std::nullopt;
}

namespace {
void appendArtNetHeader(std::vector<uint8_t>& packet, uint16_t opcode) {
    const char id[8] = { 'A', 'r', 't', '-', 'N', 'e', 't', 0x00 };
    packet.insert(packet.end(), id, id + 8);
    packet.push_back(static_cast<uint8_t>(opcode & 0xff));
    packet.push_back(static_cast<uint8_t>((opcode >> 8) & 0xff));
    packet.push_back(0x00);
    packet.push_back(14);
}

uint8_t artNetTimeCodeType(SmpteRate rate) {
    switch (rate) {
        case SmpteRate::Rate_24:
        case SmpteRate::Rate_23_976: return 0;
        case SmpteRate::Rate_25: return 1;
        case SmpteRate::Rate_29_97:
        case SmpteRate::Rate_29_97DF: return 2;
        case SmpteRate::Rate_30: return 3;
        case SmpteRate::Count: return 3;
        default: return 3;
    }
}

SmpteRate rateFromArtNetTimeCodeType(uint8_t type) {
    switch (type & 0x03) {
        case 0: return SmpteRate::Rate_24;
        case 1: return SmpteRate::Rate_25;
        // Art-Net TimeCode type 2 is 30-drop (29.97 DF).
        case 2: return SmpteRate::Rate_29_97DF;
        default: return SmpteRate::Rate_30;
    }
}
}

std::vector<uint8_t> encodeArtNetTimeCode(const TimecodeParts& parts) {
    std::vector<uint8_t> packet;
    packet.reserve(19);
    appendArtNetHeader(packet, kArtNetOpTimeCode);
    packet.push_back(0);
    packet.push_back(0);
    packet.push_back(static_cast<uint8_t>(std::clamp(parts.frames, 0, 99)));
    packet.push_back(static_cast<uint8_t>(std::clamp(parts.seconds, 0, 59)));
    packet.push_back(static_cast<uint8_t>(std::clamp(parts.minutes, 0, 59)));
    packet.push_back(static_cast<uint8_t>(std::max(0, parts.hours) % 24));
    packet.push_back(artNetTimeCodeType(parts.rate));
    return packet;
}

std::optional<TimecodeParts> decodeArtNetTimeCode(const uint8_t* data, size_t size) {
    if (!data || size < 19) return std::nullopt;
    if (std::memcmp(data, "Art-Net", 7) != 0 || data[7] != 0x00) return std::nullopt;
    const uint16_t opcode = static_cast<uint16_t>(data[8] | (data[9] << 8));
    if (opcode != kArtNetOpTimeCode) return std::nullopt;

    TimecodeParts out;
    out.frames = data[14];
    out.seconds = data[15];
    out.minutes = data[16];
    out.hours = data[17];
    out.rate = rateFromArtNetTimeCodeType(data[18]);
    return out;
}

std::vector<uint8_t> encodeArtNetTrigger(uint8_t key, uint8_t subKey, const std::string& payload) {
    std::vector<uint8_t> packet;
    packet.reserve(kArtNetTriggerPacketSize);
    appendArtNetHeader(packet, kArtNetOpTrigger);
    packet.push_back(0);
    packet.push_back(0);
    packet.push_back(0);
    packet.push_back(0);
    packet.push_back(key);
    packet.push_back(subKey);
    packet.resize(kArtNetTriggerPacketSize, 0);
    const size_t copySize = std::min(payload.size(), kArtNetTriggerDataSize);
    std::copy_n(payload.begin(), copySize, packet.begin() + 18);
    return packet;
}

std::vector<uint8_t> encodeArtNetDmx(uint16_t portAddress, uint8_t sequence, const uint8_t* data, size_t size) {
    const size_t channels = std::min<size_t>(data ? size : 0, 512);
    const size_t length = std::max<size_t>(2, channels + (channels & 1));
    const uint16_t address = static_cast<uint16_t>(portAddress & kArtNetMaxPortAddress);
    std::vector<uint8_t> packet;
    packet.reserve(kArtNetDmxHeaderSize + length);
    appendArtNetHeader(packet, kArtNetOpDmx);
    packet.push_back(sequence);
    packet.push_back(0);                                              // Physical: informational only
    packet.push_back(static_cast<uint8_t>(address & 0xff));           // SubUni: subnet << 4 | universe
    packet.push_back(static_cast<uint8_t>((address >> 8) & 0x7f));    // Net
    packet.push_back(static_cast<uint8_t>((length >> 8) & 0xff));     // Length, big-endian
    packet.push_back(static_cast<uint8_t>(length & 0xff));
    packet.resize(kArtNetDmxHeaderSize + length, 0);
    if (channels > 0) std::copy_n(data, channels, packet.begin() + kArtNetDmxHeaderSize);
    return packet;
}

} // namespace strukture::timecode
