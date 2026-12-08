#pragma once

#include "SmpteEngine.h"

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace strukture::timecode {

struct TimecodeParts {
    int hours = 0;
    int minutes = 0;
    int seconds = 0;
    int frames = 0;
    SmpteRate rate = SmpteRate::Rate_30;
};

// Collects MTC quarter-frame pieces into a time. A cycle decodes only when it closes on its own last piece (7 forward,
// 0 in reverse) with all eight pieces from that pass, so a stream joined mid-cycle never mixes two cycles' fields
// (frames from one, seconds from the next: a second off at every second boundary). The time is the cycle's own; the
// two frames the cycle took to send are the caller's to add (lastDirection says which way they run).
struct MtcQuarterFrameAssembler {
    std::array<uint8_t, 8> nibbles {};
    std::array<bool, 8> seen {};
    int lastPiece = -1;
    int direction = 0;
    int piecesInCycle = 0;
    int completedDirection = 0;

    void reset();
    std::optional<TimecodeParts> pushDataByte(uint8_t data);
    int lastDirection() const { return completedDirection; }
};

struct MtcQuarterFrameMessage {
    uint8_t piece = 0;
    uint8_t value = 0;
};

// Produces exactly one MTC quarter-frame piece per call. The caller owns the
// wall-clock cadence so MIDI output is never emitted as an eight-message burst.
struct MtcQuarterFrameScheduler {
    uint8_t nextPiece = 0;

    void reset();
    MtcQuarterFrameMessage next(const TimecodeParts& parts);
};

std::array<uint8_t, 8> encodeMtcQuarterFrameData(const TimecodeParts& parts);

// The MTC sender's quarter frames hang off the clock it sends [0.38.0]: quarter frame q = floor(seconds * fps * 4),
// piece q mod 8, and every cycle carries the label of the frame its piece 0 fell in (an even frame), unchanged across
// its eight pieces. A receiver adds the two frames the cycle took and reads the time the last piece arrived at.
int64_t mtcQuarterFrameIndex(double seconds, SmpteRate rate);
MtcQuarterFrameMessage mtcQuarterFrameAt(int64_t quarterFrame, SmpteRate rate);
// The label of real frame `frame` (frames counted at the true rate since 00:00:00:00; drop-frame labels at 29.97 DF).
TimecodeParts timecodePartsForFrame(int64_t frame, SmpteRate rate);
double mtcQuarterFrameIntervalMs(SmpteRate rate);
double nextMtcQuarterFrameDeadlineMs(double previousDeadlineMs, double nowMs, SmpteRate rate);
uint8_t mtcRateCode(SmpteRate rate);
SmpteRate smpteRateFromMtcCode(uint8_t code);

constexpr uint16_t kArtNetOpTimeCode = 0x9700;
constexpr uint16_t kArtNetOpTrigger = 0x9900;
constexpr size_t kArtNetTriggerDataSize = 512;
constexpr size_t kArtNetTriggerPacketSize = 18 + kArtNetTriggerDataSize;

std::vector<uint8_t> encodeArtNetTimeCode(const TimecodeParts& parts);
std::optional<TimecodeParts> decodeArtNetTimeCode(const uint8_t* data, size_t size);

std::vector<uint8_t> encodeArtNetTrigger(uint8_t key, uint8_t subKey, const std::string& payload);

constexpr uint16_t kArtNetOpDmx = 0x5000;
constexpr size_t kArtNetDmxHeaderSize = 18;
constexpr uint16_t kArtNetMaxPortAddress = 0x7fff;

// ArtDmx (OpOutput): one universe of up to 512 channels. portAddress is the 15-bit
// Port-Address (net << 8 | subnet << 4 | universe); the data is padded to an even
// length of at least 2, as the spec asks. sequence 0 = sequencing disabled.
std::vector<uint8_t> encodeArtNetDmx(uint16_t portAddress, uint8_t sequence, const uint8_t* data, size_t size);

} // namespace strukture::timecode
