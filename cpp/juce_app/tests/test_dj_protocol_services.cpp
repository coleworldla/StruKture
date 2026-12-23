#include "net/WriteAll.h"
#include "timecode/DjLinkFileSaver.h"
#include "timecode/ProDjLinkNfs.h"
#include "timecode/ProDjLinkService.h"
#include "timecode/StageLinqService.h"

#include <juce_core/juce_core.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <csignal>
#include <cstring>
#include <iostream>
#include <limits>
#include <memory>
#include <optional>
#include <tuple>
#include <vector>

using namespace juce;
using namespace strukture::timecode;

namespace {
void expect(bool condition, const char* message) {
    if (!condition) {
        std::cerr << "FAIL: " << message << "\n";
        std::exit(1);
    }
}

void putU16(std::vector<uint8_t>& data, size_t offset, uint16_t value) {
    data[offset] = static_cast<uint8_t>((value >> 8) & 0xff);
    data[offset + 1] = static_cast<uint8_t>(value & 0xff);
}

void putU32(std::vector<uint8_t>& data, size_t offset, uint32_t value) {
    data[offset] = static_cast<uint8_t>((value >> 24) & 0xff);
    data[offset + 1] = static_cast<uint8_t>((value >> 16) & 0xff);
    data[offset + 2] = static_cast<uint8_t>((value >> 8) & 0xff);
    data[offset + 3] = static_cast<uint8_t>(value & 0xff);
}

void appendU16(std::vector<uint8_t>& data, uint16_t value) {
    data.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
    data.push_back(static_cast<uint8_t>(value & 0xff));
}

void appendU32(std::vector<uint8_t>& data, uint32_t value) {
    data.push_back(static_cast<uint8_t>((value >> 24) & 0xff));
    data.push_back(static_cast<uint8_t>((value >> 16) & 0xff));
    data.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
    data.push_back(static_cast<uint8_t>(value & 0xff));
}

void appendU64(std::vector<uint8_t>& data, uint64_t value) {
    for (int shift = 56; shift >= 0; shift -= 8)
        data.push_back(static_cast<uint8_t>((value >> shift) & 0xff));
}

void appendDouble(std::vector<uint8_t>& data, double value) {
    uint64_t bits = 0;
    std::memcpy(&bits, &value, sizeof(bits));
    appendU64(data, bits);
}

void appendUtf16(std::vector<uint8_t>& data, const char* ascii) {
    const size_t length = std::strlen(ascii);
    appendU32(data, static_cast<uint32_t>(length * 2));
    for (size_t index = 0; index < length; ++index)
        appendU16(data, static_cast<uint16_t>(static_cast<unsigned char>(ascii[index])));
}

std::vector<uint8_t> makeStageDiscovery(const char* action) {
    std::vector<uint8_t> packet { 'a', 'i', 'r', 'D' };
    for (int index = 0; index < 16; ++index) packet.push_back(static_cast<uint8_t>(index + 1));
    appendUtf16(packet, "prime4");
    appendUtf16(packet, action);
    appendUtf16(packet, "EngineOS");
    appendUtf16(packet, "4.2.0");
    appendU16(packet, 0); // Fixture stays passive; no TCP session is started.
    return packet;
}

std::vector<uint8_t> makeBeatInfo(double beat, double totalBeats, double bpm, double timeline) {
    std::vector<uint8_t> payload;
    appendU32(payload, 2);
    appendU64(payload, 7095225450924ull);
    appendU32(payload, 1);
    appendDouble(payload, beat);
    appendDouble(payload, totalBeats);
    appendDouble(payload, bpm);
    appendDouble(payload, timeline);
    std::vector<uint8_t> packet;
    appendU32(packet, static_cast<uint32_t>(payload.size()));
    packet.insert(packet.end(), payload.begin(), payload.end());
    return packet;
}

// ---- DECK SYNC fixtures, laid out from the DJ Link Ecosystem Analysis byte tables

std::vector<uint8_t> djHeader(uint8_t type, size_t length, const char* name, size_t nameAt) {
    std::vector<uint8_t> packet(length, 0);
    std::copy(djlink::kMagic.begin(), djlink::kMagic.end(), packet.begin());
    packet[0x0a] = type;
    std::memcpy(packet.data() + nameAt, name, std::strlen(name));
    return packet;
}

std::vector<uint8_t> makeKeepAlive(int device, std::array<uint8_t, 4> ip, int type = 1) {
    auto packet = djHeader(0x06, 0x36, "CDJ-3000", 0x0c);
    packet[0x20] = 0x01;
    packet[0x21] = 0x02;
    packet[0x23] = 0x36;
    packet[0x24] = static_cast<uint8_t>(device);
    packet[0x25] = 0x01;
    std::copy(ip.begin(), ip.end(), packet.begin() + 0x2c);
    packet[0x30] = 2;
    packet[0x34] = static_cast<uint8_t>(type);
    return packet;
}

std::vector<uint8_t> makeClaimStage2(int device, std::array<uint8_t, 4> ip) {
    auto packet = djHeader(0x02, 0x32, "CDJ-3000", 0x0c);
    packet[0x20] = 0x01;
    packet[0x21] = 0x02;
    packet[0x23] = 0x32;
    std::copy(ip.begin(), ip.end(), packet.begin() + 0x24);
    packet[0x2e] = static_cast<uint8_t>(device);
    packet[0x2f] = 1;
    packet[0x30] = 1;
    packet[0x31] = 2;
    return packet;
}

struct StatusSpec {
    int device = 2;
    int sourcePlayer = 2;
    int slot = 3;
    int trackType = 1;
    uint32_t rekordboxId = 4242;
    int playState = 0x03;
    uint8_t flags = 0x40;
    double pitch = 1.0;
    double bpm = 128.0;
    uint32_t beat = 65;
    /** U_l: 00 a stick is in, 04 the USB slot is empty */
    int usb = 0x00;
    size_t length = 0x200;
};

std::vector<uint8_t> makeCdjStatus(const StatusSpec& spec) {
    auto packet = djHeader(0x0a, spec.length, "CDJ-3000", 0x0b);
    packet[0x1f] = 0x01;
    packet[0x21] = static_cast<uint8_t>(spec.device);
    packet[0x24] = static_cast<uint8_t>(spec.device);
    packet[0x28] = static_cast<uint8_t>(spec.sourcePlayer);
    packet[0x29] = static_cast<uint8_t>(spec.slot);
    packet[0x2a] = static_cast<uint8_t>(spec.trackType);
    putU32(packet, 0x2c, spec.rekordboxId);
    packet[0x6f] = static_cast<uint8_t>(spec.usb);
    packet[0x73] = 0x04;
    packet[0x7b] = static_cast<uint8_t>(spec.playState);
    std::memcpy(packet.data() + 0x7c, "3.30", 4);
    packet[0x89] = spec.flags;
    putU32(packet, 0x8c, static_cast<uint32_t>(std::lround(spec.pitch * 0x100000)));
    putU16(packet, 0x90, 0x8000);
    putU16(packet, 0x92, static_cast<uint16_t>(std::lround(spec.bpm * 100.0)));
    putU32(packet, 0xa0, spec.beat);
    packet[0xa6] = 1;
    putU32(packet, 0xc8, 7);
    return packet;
}

std::vector<uint8_t> makePosition(int device, uint32_t playheadMs, int32_t pitchHundredths, uint32_t bpmTenths, uint32_t lengthSec) {
    auto packet = djHeader(0x0b, 0x3c, "CDJ-3000", 0x0b);
    packet[0x1f] = 0x02;
    packet[0x21] = static_cast<uint8_t>(device);
    putU16(packet, 0x22, 0x0018);
    putU32(packet, 0x24, lengthSec);
    putU32(packet, 0x28, playheadMs);
    putU32(packet, 0x2c, static_cast<uint32_t>(pitchHundredths));
    putU32(packet, 0x38, bpmTenths);
    return packet;
}

std::vector<uint8_t> makeBeat(int device, double bpm) {
    auto packet = djHeader(0x28, 0x60, "CDJ-3000", 0x0b);
    packet[0x1f] = 0x01;
    packet[0x21] = static_cast<uint8_t>(device);
    putU16(packet, 0x22, 0x003c);
    putU32(packet, 0x24, 469);
    putU32(packet, 0x2c, 1406);
    putU32(packet, 0x54, 0x100000);
    putU16(packet, 0x5a, static_cast<uint16_t>(std::lround(bpm * 100.0)));
    packet[0x5c] = 2;
    packet[0x5f] = static_cast<uint8_t>(device);
    return packet;
}

std::vector<uint8_t> makeOnAir(std::initializer_list<int> flags) {
    const bool six = flags.size() > 4;
    auto packet = djHeader(0x03, six ? 0x35 : 0x2d, "DJM-V10", 0x0b);
    packet[0x1f] = 0x01;
    packet[0x20] = six ? 0x03 : 0x00;
    packet[0x21] = 0x21;
    putU16(packet, 0x22, six ? 0x0011 : 0x0009);
    size_t i = 0;
    for (int flag : flags) {
        const size_t at = i < 4 ? 0x24 + i : 0x2d + (i - 4);
        packet[at] = static_cast<uint8_t>(flag);
        ++i;
    }
    return packet;
}

std::vector<uint8_t> beatGridBlob(double firstBeatSec, double beatSec, int beats) {
    std::vector<uint8_t> blob(0x14 + static_cast<size_t>(beats) * 16, 0);
    for (int i = 0; i < beats; ++i) {
        uint8_t* entry = blob.data() + 0x14 + static_cast<size_t>(i) * 16;
        const uint16_t inBar = static_cast<uint16_t>(i % 4 + 1);
        const uint16_t tempo = 12000;
        const uint32_t ms = static_cast<uint32_t>(std::lround((firstBeatSec + i * beatSec) * 1000.0));
        entry[0] = static_cast<uint8_t>(inBar & 0xff); entry[1] = static_cast<uint8_t>(inBar >> 8);
        entry[2] = static_cast<uint8_t>(tempo & 0xff); entry[3] = static_cast<uint8_t>(tempo >> 8);
        for (int b = 0; b < 4; ++b) entry[4 + b] = static_cast<uint8_t>((ms >> (8 * b)) & 0xff);
    }
    return blob;
}

// ---- rekordbox cue fixtures [0.40.0], laid out as ProDjLinkDbClient.cpp reads them (the public analysis, Beat Link, Crate Digger)

void appendLe16(std::vector<uint8_t>& data, uint16_t value) {
    data.push_back(static_cast<uint8_t>(value & 0xff));
    data.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
}

void appendLe32(std::vector<uint8_t>& data, uint32_t value) {
    for (int shift = 0; shift < 32; shift += 8) data.push_back(static_cast<uint8_t>((value >> shift) & 0xff));
}

void putLe16(std::vector<uint8_t>& data, size_t at, uint16_t value) {
    data[at] = static_cast<uint8_t>(value & 0xff);
    data[at + 1] = static_cast<uint8_t>((value >> 8) & 0xff);
}

void putLe32(std::vector<uint8_t>& data, size_t at, uint32_t value) {
    for (int b = 0; b < 4; ++b) data[at + static_cast<size_t>(b)] = static_cast<uint8_t>((value >> (8 * b)) & 0xff);
}

std::vector<uint8_t> utf16Bytes(const String& text, bool bigEndian) {
    std::vector<uint8_t> out;
    if (text.isEmpty()) return out;
    for (const auto* p = text.toUTF16().getAddress(); *p != 0; ++p) {
        const auto unit = static_cast<uint16_t>(*p);
        if (bigEndian) appendU16(out, unit);
        else appendLe16(out, unit);
    }
    out.push_back(0);
    out.push_back(0);
    return out;
}

/** One 0x4e02 entry: its length, H at 4, Fl at 6 (1 memory point, 2 loop), the cue at 0c and a loop's end at 10 (ms), the
    colour id at 22, the comment's byte length at 48 and the comment from 4a (UTF-16LE with its NUL), then the colour code,
    red, green and blue — padded to four bytes. */
std::vector<uint8_t> extCueEntry(int hot, bool loop, uint32_t startMs, uint32_t endMs, const String& comment, int colorId, int code,
                                 int r, int g, int b) {
    const auto text = utf16Bytes(comment, false);
    const size_t lenc = text.size();
    const size_t length = (0x4e + lenc + 4 + 3) & ~static_cast<size_t>(3);
    std::vector<uint8_t> e(length, 0);
    putLe32(e, 0, static_cast<uint32_t>(length));
    e[4] = static_cast<uint8_t>(hot);
    e[6] = loop ? 2 : 1;
    putLe32(e, 12, startMs);
    putLe32(e, 16, loop ? endMs : 0xffffffffu);
    e[0x22] = static_cast<uint8_t>(colorId);
    putLe16(e, 0x48, static_cast<uint16_t>(lenc));
    std::copy(text.begin(), text.end(), e.begin() + 0x4a);
    e[0x4e + lenc] = static_cast<uint8_t>(code);
    e[0x4f + lenc] = static_cast<uint8_t>(r);
    e[0x50 + lenc] = static_cast<uint8_t>(g);
    e[0x51 + lenc] = static_cast<uint8_t>(b);
    return e;
}

/** a track's extended list: hot cue A "Drop" #ff007f at 61.002 s, a memory point, a memory loop (colour id 3), an unnamed hot B */
std::vector<uint8_t> extCueBlob() {
    std::vector<uint8_t> blob;
    for (const auto& e : { extCueEntry(1, false, 61002, 0, "Drop", 0, 0x2a, 0xff, 0x00, 0x7f),
                           extCueEntry(0, false, 30000, 0, {}, 0, 0, 0, 0, 0),
                           extCueEntry(0, true, 90000, 98000, "Break loop", 3, 0, 0, 0, 0),
                           extCueEntry(2, false, 120000, 0, {}, 0, 0, 0, 0, 0) })
        blob.insert(blob.end(), e.begin(), e.end());
    return blob;
}

/** the original list: 36-byte entries in half-frames — hot A at 61 s, an empty entry, a 10-14 s memory loop, hot C at 100 s */
std::vector<uint8_t> stdCueBlob() {
    std::vector<uint8_t> blob(36 * 4, 0);
    auto entry = [&blob](size_t i, bool loop, int hot, uint32_t start, uint32_t end) {
        const size_t at = i * 36;
        blob[at] = loop ? 1 : 0;
        blob[at + 1] = 1;
        blob[at + 2] = static_cast<uint8_t>(hot);
        putLe32(blob, at + 12, start);
        putLe32(blob, at + 16, end);
    };
    entry(0, false, 1, 150u * 61u, 0);
    entry(2, true, 0, 150u * 10u, 150u * 14u);
    entry(3, false, 3, 150u * 100u, 0);
    return blob;
}

/** One PCP2 entry (big-endian): code, header length, entry length, hot cue at 0c, type at 10 (1 memory, 2 loop), the time at
    14 and a loop's end at 18 (ms), colour id at 1c, the comment's byte length at 28, the comment from 2c (UTF-16BE), then the
    colour code, red, green, blue. */
std::vector<uint8_t> pcp2Entry(uint32_t hot, bool loop, uint32_t startMs, uint32_t endMs, int colorId, const String& comment, int code,
                               int r, int g, int b) {
    const auto text = utf16Bytes(comment, true);
    const size_t lenc = text.size();
    const size_t length = (0x30 + lenc + 3) & ~static_cast<size_t>(3);
    std::vector<uint8_t> e(length, 0);
    std::memcpy(e.data(), "PCP2", 4);
    putU32(e, 4, 0x10);
    putU32(e, 8, static_cast<uint32_t>(length));
    putU32(e, 0x0c, hot);
    e[0x10] = loop ? 2 : 1;
    e[0x12] = 0x03; e[0x13] = 0xe8;
    putU32(e, 0x14, startMs);
    putU32(e, 0x18, loop ? endMs : 0xffffffffu);
    e[0x1c] = static_cast<uint8_t>(colorId);
    putU32(e, 0x28, static_cast<uint32_t>(lenc));
    std::copy(text.begin(), text.end(), e.begin() + 0x2c);
    e[0x2c + lenc] = static_cast<uint8_t>(code);
    e[0x2d + lenc] = static_cast<uint8_t>(r);
    e[0x2e + lenc] = static_cast<uint8_t>(g);
    e[0x2f + lenc] = static_cast<uint8_t>(b);
    return e;
}

std::vector<uint8_t> pco2Tag(uint32_t type, const std::vector<std::vector<uint8_t>>& entries) {
    std::vector<uint8_t> tag(0x14, 0);
    std::memcpy(tag.data(), "PCO2", 4);
    putU32(tag, 4, 0x14);
    putU32(tag, 12, type);
    putU16(tag, 16, static_cast<uint16_t>(entries.size()));
    for (const auto& e : entries) tag.insert(tag.end(), e.begin(), e.end());
    putU32(tag, 8, static_cast<uint32_t>(tag.size()));
    return tag;
}

/** an EXT file's cue tags behind its file header: memory (a point at 5 s, a 32-40 s loop) and hot (A "Intro" #112233 at 1 s,
    C at 64 s in #00c800) */
std::vector<uint8_t> pco2Blob(bool withMemoryTag, bool withHotTag) {
    std::vector<uint8_t> blob { 'P', 'M', 'A', 'I', 0, 0, 0, 0x1c, 0, 0, 0, 0 };
    blob.resize(0x1c, 0);
    if (withMemoryTag) {
        const auto tag = pco2Tag(0, { pcp2Entry(0, false, 5000, 0, 1, {}, 0, 0, 0, 0), pcp2Entry(0, true, 32000, 40000, 4, "Build", 0, 0, 0, 0) });
        blob.insert(blob.end(), tag.begin(), tag.end());
    }
    if (withHotTag) {
        const auto tag = pco2Tag(1, { pcp2Entry(1, false, 1000, 0, 0, "Intro", 0x16, 0x11, 0x22, 0x33),
                                      pcp2Entry(3, false, 64000, 0, 0, {}, 0x0b, 0x00, 0xc8, 0x00) });
        blob.insert(blob.end(), tag.begin(), tag.end());
    }
    return blob;
}

bool near(double a, double b, double tolerance = 1.0e-6) { return std::abs(a - b) <= tolerance; }

std::vector<uint8_t> threeBandBlob(int columns) {
    std::vector<uint8_t> blob(0x28, 0xee);
    const char* code = "PWV7";
    blob.insert(blob.end(), code, code + 4);
    auto be32 = [&blob](uint32_t v) { for (int s = 24; s >= 0; s -= 8) blob.push_back(static_cast<uint8_t>((v >> s) & 0xff)); };
    be32(0x18);                                   // header length
    be32(0x18 + static_cast<uint32_t>(columns) * 3); // tag length
    be32(3);                                      // bytes per entry
    be32(static_cast<uint32_t>(columns));         // entries
    be32(0x00960000);                             // unknown
    for (int i = 0; i < columns; ++i) {
        blob.push_back(static_cast<uint8_t>(i % 200));        // mid
        blob.push_back(static_cast<uint8_t>((i * 3) % 200));  // high
        blob.push_back(static_cast<uint8_t>(255 - i % 200));  // low
    }
    return blob;
}

void testPacketBuilders() {
    djlink::LocalIdentity self;
    self.mac = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x55 };
    self.ip = { 192, 168, 1, 50 };

    const auto initial = djlink::buildInitialAnnouncement(self);
    expect(initial.size() == 0x26 && initial[0x0a] == 0x0a && initial[0x21] == 0x04, "initial announcement is the CDJ-3000 variant");
    expect(initial[0x23] == 0x26 && initial[0x24] == 0x01 && initial[0x25] == 0x40, "initial announcement length and payload");
    expect(std::memcmp(initial.data() + 0x0c, "StruKture", 9) == 0 && initial[0x20] == 0x01, "device name sits at 0c");

    const auto stage1 = djlink::buildClaimStage1(self, 2);
    expect(stage1.size() == 0x2c && stage1[0x0a] == 0x00 && stage1[0x21] == 0x03 && stage1[0x24] == 2 && stage1[0x25] == 1
           && stage1[0x26] == 0x02 && stage1[0x2b] == 0x55, "first-stage claim layout");

    const auto stage2 = djlink::buildClaimStage2(self, 4, 3, true);
    expect(stage2.size() == 0x32 && stage2[0x0a] == 0x02 && stage2[0x21] == 0x03, "second-stage claim header");
    expect(stage2[0x24] == 192 && stage2[0x27] == 50 && stage2[0x28] == 0x02 && stage2[0x2e] == 4 && stage2[0x2f] == 3
           && stage2[0x30] == 1 && stage2[0x31] == 1, "second-stage claim: IP 24, MAC 28, D 2e, N 2f, auto 31");

    const auto final = djlink::buildClaimFinal(self, 4, 1);
    expect(final.size() == 0x26 && final[0x0a] == 0x04 && final[0x24] == 4 && final[0x25] == 1, "final-stage claim layout");

    const auto keep = djlink::buildKeepAlive(self, 4, 3);
    expect(keep.size() == 0x36 && keep[0x0a] == 0x06 && keep[0x21] == 0x02 && keep[0x23] == 0x36, "keep-alive header");
    expect(keep[0x24] == 4 && keep[0x26] == 0x02 && keep[0x2c] == 192 && keep[0x2f] == 50 && keep[0x30] == 3
           && keep[0x34] == 1 && keep[0x35] == 0x64, "keep-alive: D, MAC, IP, peers, player type, CDJ-3000 byte 35");

    djlink::Announce announce;
    String error;
    expect(djlink::parseAnnounce(keep.data(), keep.size(), announce, error)
           && announce.kind == djlink::AnnounceKind::keepAlive && announce.device == 4 && announce.name == "StruKture"
           && djlink::ipToString(announce.ip) == "192.168.1.50" && announce.deviceType == 1, "keep-alive round trip");
    expect(djlink::parseAnnounce(stage2.data(), stage2.size(), announce, error)
           && announce.kind == djlink::AnnounceKind::claimStage2 && announce.device == 4, "claim round trip");
}

void testStatusAndPositionPackets() {
    String error;
    StatusSpec spec;
    spec.pitch = 1.05;
    spec.flags = 0x40 | 0x20 | 0x08;
    const auto status = makeCdjStatus(spec);
    djlink::CdjStatus cdj;
    expect(djlink::parseCdjStatus(status.data(), status.size(), cdj, error), "parses a CDJ-3000 status packet");
    expect(cdj.device == 2 && cdj.sourcePlayer == 2 && cdj.slot == 3 && cdj.trackType == 1 && cdj.rekordboxId == 4242,
           "status track source fields");
    expect(cdj.playing && cdj.master && cdj.onAir && !cdj.synced && cdj.firmware == "3.30", "status flags and firmware");
    expect(near(cdj.pitch, 1.05, 1.0e-6) && near(cdj.trackBpm, 128.0) && cdj.beat == 65, "status pitch, BPM and beat");

    auto older = status;
    older.resize(0xd0);
    expect(djlink::parseCdjStatus(older.data(), older.size(), cdj, error), "a d0-byte status from an older player parses");
    expect(!djlink::parseCdjStatus(status.data(), 0xc0, cdj, error), "a status shorter than the packet counter is rejected");

    const auto position = makePosition(3, 61234, -250, 1248, 245);
    djlink::PositionPacket pos;
    expect(djlink::parsePositionPacket(position.data(), position.size(), pos, error)
           && pos.device == 3 && pos.playheadMs == 61234 && near(pos.pitchPercent, -2.5) && near(pos.effectiveBpm, 124.8)
           && pos.trackLengthSec == 245, "absolute position packet");

    const auto beat = makeBeat(3, 126.0);
    djlink::BeatPacket beatPacket;
    expect(djlink::parseBeatPacket(beat.data(), beat.size(), beatPacket, error)
           && beatPacket.device == 3 && near(beatPacket.trackBpm, 126.0) && beatPacket.beatInBar == 2 && beatPacket.nextBeatMs == 469,
           "beat packet");

    djlink::OnAirPacket onAir;
    const auto four = makeOnAir({ 1, 0, 1, 0 });
    expect(djlink::parseOnAirPacket(four.data(), four.size(), onAir, error) && onAir.channels == 4
           && onAir.onAir[0] && !onAir.onAir[1] && onAir.onAir[2], "four-channel on-air packet");
    const auto six = makeOnAir({ 0, 0, 0, 0, 1, 1 });
    expect(djlink::parseOnAirPacket(six.data(), six.size(), onAir, error) && onAir.channels == 6 && onAir.onAir[4] && onAir.onAir[5],
           "six-channel on-air packet");
}

void testDbserverMessages() {
    using namespace djlink::db;
    const auto setup = encodeMessage(Message { kSetupTxId, 0x0000, { Field::num(4) } });
    const std::vector<uint8_t> expected {
        0x11, 0x87, 0x23, 0x49, 0xae, 0x11, 0xff, 0xff, 0xff, 0xfe, 0x10, 0x00, 0x00, 0x0f, 0x01,
        0x14, 0x00, 0x00, 0x00, 0x0c, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0x11, 0x00, 0x00, 0x00, 0x04 };
    expect(setup == expected, "query context setup message bytes");

    Message decoded;
    String error;
    expect(decodeMessage(setup.data(), setup.size(), decoded, error) == static_cast<int>(setup.size())
           && decoded.txId == kSetupTxId && decoded.type == 0 && decoded.args.size() == 1 && decoded.args[0].number == 4,
           "setup message round trip");
    expect(decodeMessage(setup.data(), setup.size() - 3, decoded, error) == 0, "a partial message waits for more bytes");
    expect(dmst(4, 1, 3, 1) == 0x04010301u, "DMST packs device, menu, slot, type");

    auto item = [](uint32_t type, uint32_t id, const String& label) {
        return Message { 2, 0x4101, { Field::num(0), Field::num(id), Field::num(0), Field::str(label), Field::num(0), Field::str({}),
                                      Field::num(type), Field::num(0), Field::num(0), Field::num(0), Field::num(0), Field::num(0) } };
    };
    // the CDJ-3000 sets the high bytes of the item type; only the low two count
    std::vector<Message> items { item(0x00010004, 4242, String::fromUTF8("Nightcall (Édit)")), item(0x0007, 9, "Kavinsky"),
                                 item(0x000b, 245, {}), item(0x000d, 12200, {}), item(0x000f, 0, "8A") };
    std::vector<uint8_t> wire;
    for (const auto& message : items) {
        const auto bytes = encodeMessage(message);
        wire.insert(wire.end(), bytes.begin(), bytes.end());
    }
    std::vector<Message> parsed;
    size_t at = 0;
    while (at < wire.size()) {
        Message next;
        const int used = decodeMessage(wire.data() + at, wire.size() - at, next, error);
        expect(used > 0, "menu items decode back to back from one buffer");
        parsed.push_back(next);
        at += static_cast<size_t>(used);
    }
    TrackMetadata metadata;
    applyMenuItems(parsed, metadata);
    expect(metadata.title == String::fromUTF8("Nightcall (Édit)") && metadata.artist == "Kavinsky" && metadata.durationSec == 245
           && near(metadata.bpm, 122.0) && metadata.key == "8A", "metadata menu items fill the track");

    // a zero-length blob is left out of the message although its tag is listed: the next message must stay intact
    auto omitted = encodeMessage(Message { 7, 0x4602, { Field::num(0x2204), Field::num(0), Field::num(0), Field::blob({}) } });
    omitted.resize(omitted.size() - 5);
    const auto following = encodeMessage(Message { 8, 0x4201, {} });
    std::vector<uint8_t> two(omitted);
    two.insert(two.end(), following.begin(), following.end());
    Message first, second;
    const int firstUsed = decodeMessage(two.data(), two.size(), first, error);
    expect(firstUsed == static_cast<int>(omitted.size()) && first.args.size() == 4 && first.args[3].kind == Field::Kind::blob
           && first.args[3].bytes.empty(), "an omitted blob decodes as empty without eating the next message");
    expect(decodeMessage(two.data() + firstUsed, two.size() - firstUsed, second, error) > 0 && second.txId == 8 && second.type == 0x4201,
           "the next message decodes whole");

    expect(fourccNumber("PWV7") == 0x37565750u && fourccNumber("2EX") == 0x00584532u && fourccNumber("PWV5") == 0x35565750u
           && fourccNumber("EXT") == 0x00545845u, "tag and file codes are their ASCII bytes in reverse order");
    Waveform wave;
    expect(parseWaveformTag(threeBandBlob(300), "PWV7", 3, wave) && wave.entryBytes == 3 && wave.data.size() == 900
           && wave.data[0] == 0 && wave.data[2] == 255 && wave.data[3 * 7] == 7, "3-band tag entries start where its header ends");
    expect(!parseWaveformTag(threeBandBlob(300), "PWV5", 2, wave), "another tag is not mistaken for it");
    std::vector<uint8_t> mono(19, 0);
    for (int i = 0; i < 1500; ++i) mono.push_back(static_cast<uint8_t>((i % 8) << 5 | (i % 32)));
    Waveform monoWave;
    expect(parseMonoDetail(mono, 10.0, monoWave) && monoWave.data.size() == 1500 && monoWave.data[1] == ((1 << 5) | 1),
           "mono detail: 150 columns a second find where the columns begin");

    expect(applyBeatGrid(beatGridBlob(0.1, 0.5, 8), metadata) && metadata.beatSec.size() == 8
           && near(metadata.beatSec[0], 0.1) && near(metadata.beatSec[7], 3.6) && metadata.beatInBar[5] == 2,
           "beat grid entries are little-endian, 16 bytes from 0x14");
}

/** A localhost stand-in for a player: answers the port query on 12523 and serves one track. */
/** A PSSI tag behind a few bytes of file header: high mood, Intro 1 @ 1, Up 2 @ 33, Chorus 2 @ 65, ending at 129, bank Hot. */
std::vector<uint8_t> songStructureBlob(bool masked) {
    const uint16_t count = 3;
    std::vector<uint8_t> tag(0x20 + count * 24, 0);
    std::memcpy(tag.data(), "PSSI", 4);
    putU32(tag, 4, 0x20);
    putU32(tag, 8, static_cast<uint32_t>(tag.size()));
    putU32(tag, 12, 24);
    putU16(tag, 16, count);
    putU16(tag, 0x12, 1);
    putU16(tag, 0x1a, 129);
    tag[0x1e] = 3;
    const std::array<std::array<int, 6>, 3> entries { { { 1, 1, 1, 1, 0, 0 }, { 2, 33, 2, 0, 0, 1 }, { 3, 65, 5, 0, 0, 0 } } };
    for (size_t i = 0; i < entries.size(); ++i) {
        const size_t at = 0x20 + i * 24;
        putU16(tag, at, static_cast<uint16_t>(entries[i][0]));
        putU16(tag, at + 2, static_cast<uint16_t>(entries[i][1]));
        putU16(tag, at + 4, static_cast<uint16_t>(entries[i][2]));
        tag[at + 7] = static_cast<uint8_t>(entries[i][3]);
        tag[at + 9] = static_cast<uint8_t>(entries[i][4]);
        tag[at + 0x13] = static_cast<uint8_t>(entries[i][5]);
    }
    if (masked) {
        static constexpr uint8_t mask[19] = { 0xcb, 0xe1, 0xee, 0xfa, 0xe5, 0xee, 0xad, 0xee, 0xe9, 0xd2, 0xe9, 0xeb, 0xe1, 0xe9, 0xf3, 0xe8, 0xe9, 0xf4, 0xe1 };
        for (size_t i = 0x12; i < tag.size(); ++i) tag[i] ^= static_cast<uint8_t>(mask[(i - 0x12) % 19] + count);
    }
    std::vector<uint8_t> blob { 'P', 'M', 'A', 'I', 0, 0, 0, 0x1c };
    blob.insert(blob.end(), tag.begin(), tag.end());
    return blob;
}

std::vector<uint8_t> pathBlob(const String& path) {
    std::vector<uint8_t> utf16;
    for (const auto* p = path.toUTF16().getAddress(); *p != 0; ++p) { utf16.push_back(static_cast<uint8_t>(*p >> 8)); utf16.push_back(static_cast<uint8_t>(*p & 0xff)); }
    utf16.push_back(0); utf16.push_back(0);
    std::vector<uint8_t> tag(0x10, 0);
    std::memcpy(tag.data(), "PPTH", 4);
    putU32(tag, 4, 0x10);
    putU32(tag, 8, static_cast<uint32_t>(0x10 + utf16.size()));
    putU32(tag, 12, static_cast<uint32_t>(utf16.size()));
    tag.insert(tag.end(), utf16.begin(), utf16.end());
    return tag;
}

class FakeDbServer final : public Thread {
public:
    FakeDbServer() : Thread("fake dbserver") {}
    ~FakeDbServer() override { stopThread(3000); }

    bool open() {
        return query.createListener(djlink::kDbQueryPort, "127.0.0.1") && db.createListener(0, "127.0.0.1");
    }

    void run() override {
        using namespace djlink::db;
        std::unique_ptr<StreamingSocket> q(query.waitForNextConnection());
        if (!q) return;
        uint8_t buf[256];
        q->waitUntilReady(true, 2000);
        q->read(buf, 19, true);
        const int port = db.getBoundPort();
        const uint8_t reply[] { static_cast<uint8_t>(port >> 8), static_cast<uint8_t>(port & 0xff) };
        q->write(reply, 2);
        std::unique_ptr<StreamingSocket> s(db.waitForNextConnection());
        if (!s) return;
        s->waitUntilReady(true, 2000);
        s->read(buf, 5, true);
        s->write(buf, 5);
        std::vector<uint8_t> pending;
        for (int replies = 0; replies < 24 && !threadShouldExit();) {
            Message request;
            String error;
            const int used = pending.empty() ? 0 : decodeMessage(pending.data(), pending.size(), request, error);
            if (used <= 0) {
                if (s->waitUntilReady(true, 2000) <= 0) return;
                const int got = s->read(buf, sizeof(buf), false);
                if (got <= 0) return;
                pending.insert(pending.end(), buf, buf + got);
                continue;
            }
            pending.erase(pending.begin(), pending.begin() + used);
            std::vector<uint8_t> out;
            auto add = [&out](const Message& m) { auto b = encodeMessage(m); out.insert(out.end(), b.begin(), b.end()); };
            ++replies;
            if (request.type == 0x0000) {
                requestedDevice = static_cast<int>(request.args[0].number);
                add(Message { request.txId, 0x4000, { Field::num(0), Field::num(2) } });
            } else if (request.type == 0x2002) {
                requestedDmst = request.args[0].number;
                add(Message { request.txId, 0x4000, { Field::num(0x2002), Field::num(2) } });
            } else if (request.type == 0x3000) {
                // header, two items and the footer in ONE write, as rekordbox does
                add(Message { request.txId, 0x4001, { Field::num(1), Field::num(0) } });
                for (auto [type, id, label] : { std::make_tuple(0x0004u, 4242u, String("Strobe")), std::make_tuple(0x000bu, 634u, String()) })
                    add(Message { request.txId, 0x4101, { Field::num(0), Field::num(id), Field::num(0), Field::str(label), Field::num(0),
                                                          Field::str({}), Field::num(type), Field::num(0), Field::num(type == 0x0004u ? 77u : 0u),
                                                          Field::num(0), Field::num(0), Field::num(0) } });
                add(Message { request.txId, 0x4201, {} });
            } else if (request.type == 0x2204) {
                auto grid = beatGridBlob(0.25, 60.0 / 128.0, 16);
                add(Message { request.txId, 0x4602, { Field::num(0x2204), Field::num(0), Field::num(static_cast<uint32_t>(grid.size())),
                                                      Field::blob(grid) } });
            } else if (request.type == 0x2c04) {
                waveRequests.push_back(request.args.size() >= 3 ? request.args[2].number : 0);
                const uint32_t tag = request.args.size() >= 3 ? request.args[2].number : 0;
                std::vector<uint8_t> blob;
                if (tag == fourccNumber("PWV7")) blob = threeBandBlob(150 * 634);
                else if (tag == fourccNumber("PSSI") && request.args[3].number == fourccNumber("EXT")) blob = songStructureBlob(true);
                else if (tag == fourccNumber("PPTH") && request.args[3].number == fourccNumber("DAT")) blob = pathBlob("/Contents/Daft Punk/Strobe.mp3");
                else if (tag == fourccNumber("PCO2") && request.args[3].number == fourccNumber("EXT")) {
                    // a player that answers no cue request at all sends no tags either
                    if (cueMode == CueMode::mute || cueMode == CueMode::partial) continue;
                    blob = pco2Blob(true, true);
                }
                if (!blob.empty()) {
                    add(Message { request.txId, 0x4f02, { Field::num(0x2c04), Field::num(0), Field::num(static_cast<uint32_t>(blob.size())),
                                                          Field::blob(blob), Field::num(0) } });
                } else {
                    add(Message { request.txId, 0x4f02, { Field::num(0x2c04), Field::num(0), Field::num(0), Field::blob({}), Field::num(0) } });
                }
            } else if (request.type == 0x2b04) {
                // the extended cue list [0.40.0]: answered (ext), answered with another type (std: the client falls back) or not at all
                cueRequests.push_back(0x2b04);
                cueDmst = request.args.empty() ? 0 : request.args[0].number;
                if (cueMode == CueMode::ext || cueMode == CueMode::partial) {
                    const auto blob = extCueBlob();
                    add(Message { request.txId, 0x4e02, { Field::num(0x2b04), Field::num(0), Field::num(static_cast<uint32_t>(blob.size())),
                                                          Field::blob(blob), Field::num(4) } });
                    // partial: a player that starts its answer and stalls (busy, or a lost packet resent too late) [0.40.0]
                    if (cueMode == CueMode::partial) out.resize(out.size() / 2);
                } else if (cueMode == CueMode::std) {
                    add(Message { request.txId, 0x4003, { Field::num(0x2b04) } });
                }
            } else if (request.type == 0x2104) {
                cueRequests.push_back(0x2104);
                if (cueMode == CueMode::std) {
                    // nine arguments, the last blob (its length 0) left out of the message as a player leaves it out
                    const auto blob = stdCueBlob();
                    auto bytes = encodeMessage(Message { request.txId, 0x4702, {
                        Field::num(0x2104), Field::num(0), Field::num(static_cast<uint32_t>(blob.size())), Field::blob(blob), Field::num(0x24),
                        Field::num(3), Field::num(1), Field::num(0), Field::blob({}) } });
                    bytes.resize(bytes.size() - 5);
                    out.insert(out.end(), bytes.begin(), bytes.end());
                }
            } else if (request.type == 0x2003) {
                artworkRequests.push_back({ request.args[0].number, request.args[1].number, static_cast<int>(request.args.size()) });
                const std::vector<uint8_t> jpeg { 0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9 };
                add(Message { request.txId, 0x4002, { Field::num(0x2003), Field::num(0), Field::num(static_cast<uint32_t>(jpeg.size())), Field::blob(jpeg) } });
            } else if (request.type == 0x0100) {
                return;
            }
            if (!out.empty()) strukture::net::writeAll(*s, MemoryBlock(out.data(), out.size()), 5000);
        }
    }

    StreamingSocket query;
    StreamingSocket db;
    std::atomic<int> requestedDevice { 0 };
    std::atomic<uint32_t> requestedDmst { 0 };
    std::vector<uint32_t> waveRequests;
    struct ArtworkAsk { uint32_t dmst; uint32_t id; int args; };
    std::vector<ArtworkAsk> artworkRequests;
    /** how the cue requests are answered (set before the thread starts) and what was asked: ext · std (2b04 with another type,
        then 2104) · silent (neither list; the tags answer) · mute (no cue request answered, tags neither) · partial (half of the
        2b04 answer, then nothing) */
    enum class CueMode { ext, std, silent, mute, partial };
    CueMode cueMode = CueMode::ext;
    std::atomic<uint32_t> cueDmst { 0 };
    std::vector<uint16_t> cueRequests;
};

void testDbserverSession() {
    FakeDbServer server;
    if (!server.open()) {
        std::cout << "SKIP: localhost port 12523 is busy, dbserver session not exercised\n";
        return;
    }
    server.startThread();
    djlink::db::TrackRequest request;
    request.playerIp = "127.0.0.1";
    request.ourDevice = 4;
    request.slot = 3;
    request.trackType = 1;
    request.rekordboxId = 4242;
    request.preferThreeBand = true;
    djlink::db::TrackMetadata metadata;
    String error;
    const bool ok = djlink::db::fetchTrack(request, metadata, error, 5000);
    if (!ok) std::cerr << "fetch error: " << error << "\n";
    expect(ok && metadata.title == "Strobe" && metadata.durationSec == 634, "fetchTrack reads title and duration over TCP");
    expect(metadata.beatSec.size() == 16 && near(metadata.beatSec[0], 0.25), "fetchTrack reads the beat grid");
    expect(server.requestedDevice == 4 && server.requestedDmst == 0x04010301u, "the request carries our device and D·M·S·T");
    expect(metadata.waveform.style == "3band" && metadata.waveform.entryBytes == 3 && metadata.waveform.data.size() == 150u * 634u * 3u,
           "a CDJ-3000 serves its 3-band waveform, 150 columns a second");
    expect(metadata.structure.mood == 1 && metadata.structure.phrases.size() == 3 && metadata.structure.phrases[1].beat == 33,
           "fetchTrack reads rekordbox's phrases (a masked PSSI tag from the EXT file)");
    expect(metadata.filePath == "/Contents/Daft Punk/Strobe.mp3", "fetchTrack reads the audio file's path (PPTH from the DAT file)");
    expect(metadata.artworkId == 77 && metadata.artwork.size() == 10 && metadata.artwork[0] == 0xff && metadata.artwork[1] == 0xd8,
           "fetchTrack reads the album art the title item names");
    expect(!server.artworkRequests.empty() && server.artworkRequests[0].id == 77 && server.artworkRequests[0].dmst == 0x04080301u
               && server.artworkRequests[0].args == 3,
           "the art is asked for by its id, menu 8, at 240 x 240");
    server.waitForThreadToExit(3000);
    expect(server.cueRequests.empty(), "the track's details never ask for its cues (they are a job of their own) [0.40.0]");
}

// ADOPT CUES [0.40.0]: the cues in a session of their own — the extended list, else the original one, else the PCO2 tags; a
// tier the player never answers costs its own short budget and is remembered as silent.
void testDbserverCues() {
    using namespace djlink::db;
    TrackRequest request;
    request.playerIp = "127.0.0.1";
    request.ourDevice = 4;
    request.slot = 3;
    request.trackType = 1;
    request.rekordboxId = 4242;
    // one server a session: each made after the previous one is gone
    const auto run = [&request](FakeDbServer::CueMode mode, uint8_t skip, CueList& out, String& error, std::vector<uint16_t>& asked,
                                uint32_t& dm, double& tookMs, int askMs = 200, int timeoutMs = 3000) {
        FakeDbServer server;
        if (!server.open()) return false;
        server.cueMode = mode;
        server.startThread();
        const double t0 = Time::getMillisecondCounterHiRes();
        const bool ok = fetchCues(request, skip, out, error, askMs, timeoutMs);
        tookMs = Time::getMillisecondCounterHiRes() - t0;
        expect(ok, "fetchCues opens a session with the player");
        server.waitForThreadToExit(3000);
        asked = server.cueRequests;
        dm = server.cueDmst.load();
        return true;
    };
    CueList out;
    String error;
    std::vector<uint16_t> asked;
    uint32_t dm = 0;
    double tookMs = 0.0;
    if (!run(FakeDbServer::CueMode::ext, 0, out, error, asked, dm, tookMs)) {
        std::cout << "SKIP: localhost port 12523 is busy, the cue session not exercised\n";
        return;
    }
    expect(out.source == "ext" && out.cues.size() == 4 && out.hotMax == 8 && out.memory && out.names && out.colours,
           "the extended list: A-H, memory points, names and colours");
    expect(out.cues[1].name == "Drop" && out.cues[1].startMs == 61002 && out.silentTiers == 0, "with the cues' names and times");
    expect(dm == 0x04080301u, "asked with our device, menu 8 (data), the slot and the track type");
    expect(asked.size() == 1 && asked[0] == 0x2b04, "the extended list answered: nothing else is asked");

    expect(out.askedTiers == kCueTierExt && out.refusedTiers == 0 && out.unansweredTiers == 0 && out.skippedTiers == 0,
           "only the extended list was asked, and it answered");

    expect(run(FakeDbServer::CueMode::std, 0, out, error, asked, dm, tookMs), "a second session");
    expect(out.source == "std" && out.hotMax == 3 && out.memory && !out.names && !out.colours && out.cues.size() == 3,
           "an older player: the original list, hot cues A-C and memory points without names or colours");
    expect(out.silentTiers == 0 && out.unansweredTiers == 0, "an answer of another type is no silence");
    expect(out.refusedTiers == kCueTierExt, "it is the player saying it has no extended list [0.40.0]");

    expect(run(FakeDbServer::CueMode::silent, 0, out, error, asked, dm, tookMs), "a third session");
    expect(out.source == "anlz" && out.cues.size() == 4 && out.hotMax == 8 && out.memory && out.names && out.colours,
           "neither list answered: the cues from the EXT file's PCO2 tags");
    expect(out.silentTiers == 3 && out.unansweredTiers == 3 && out.refusedTiers == 0,
           "the two lists that sent nothing in their whole budget are silent");
    expect(tookMs < 3000.0, "a silent tier costs its own budget, not the session's");

    expect(run(FakeDbServer::CueMode::silent, 3, out, error, asked, dm, tookMs), "a fourth session");
    expect(std::find(asked.begin(), asked.end(), static_cast<uint16_t>(0x2b04)) == asked.end()
               && std::find(asked.begin(), asked.end(), static_cast<uint16_t>(0x2104)) == asked.end(),
           "tiers skipped are not asked");
    expect(out.source == "anlz" && out.silentTiers == 0 && out.skippedTiers == 3, "and the tags still answer");

    // a slow answer is never silence [0.40.0]: part of the reply came, then nothing — the tiers after it sent nothing at all
    expect(run(FakeDbServer::CueMode::partial, 0, out, error, asked, dm, tookMs), "a fifth session");
    expect(out.source.isEmpty() && out.unansweredTiers == 7, "no list: every tier went unanswered");
    expect(out.silentTiers == (kCueTierStd | kCueTierAnlz), "the list that started to answer is slow, not silent");

    // a session whose time runs out: the later tiers had no whole budget, so they are only "not answered" [0.40.0]
    expect(run(FakeDbServer::CueMode::mute, 0, out, error, asked, dm, tookMs, 800, 1200), "a sixth session");
    expect(out.source.isEmpty() && out.unansweredTiers == 7, "nothing answered");
    expect(out.silentTiers == kCueTierExt, "only the tier that had its whole budget counts as silent");
}

// ADOPT CUES [0.40.0]: a cue read lets a deck's details go first — it stops within a slice of giveWay turning true
void testDbserverCuesGiveWay() {
    using namespace djlink::db;
    FakeDbServer server;
    if (!server.open()) {
        std::cout << "SKIP: localhost port 12523 is busy, the cue read's give-way not exercised\n";
        return;
    }
    server.cueMode = FakeDbServer::CueMode::mute;
    server.startThread();
    TrackRequest request;
    request.playerIp = "127.0.0.1";
    request.ourDevice = 4;
    request.slot = 3;
    request.trackType = 1;
    request.rekordboxId = 4242;
    CueList out;
    String error;
    const double t0 = Time::getMillisecondCounterHiRes();
    // a deck's details start waiting 150 ms into a read of a player that answers nothing (3 x 1.5 s without giving way)
    const bool ok = fetchCues(request, 0, out, error, 1500, 6000, [t0] { return Time::getMillisecondCounterHiRes() - t0 > 150.0; });
    const double tookMs = Time::getMillisecondCounterHiRes() - t0;
    server.waitForThreadToExit(3000);
    expect(!ok && out.gaveWay, "the read stops and says it gave way");
    expect(out.source.isEmpty() && out.silentTiers == 0 && out.unansweredTiers == 0, "and keeps nothing of what it had asked");
    expect(tookMs < 1000.0, "within a slice, not after the player's budget");
}

void testPhrasesAndPath() {
    using namespace djlink::db;
    for (const bool masked : { false, true }) {
        SongStructure s;
        expect(parseSongStructure(songStructureBlob(masked), s), masked ? "a masked PSSI tag parses" : "a clear PSSI tag parses");
        expect(s.mood == 1 && s.endBeat == 129 && s.bank == 3 && s.phrases.size() == 3, "mood, end beat, bank and the phrases");
        expect(phraseLabel(s.mood, s.phrases[0]) == "Intro 1" && phraseLabel(s.mood, s.phrases[1]) == "Up 2" && phraseLabel(s.mood, s.phrases[2]) == "Chorus 2",
               "high mood labels read the k flags");
    }
    Phrase p;
    p.kind = 9;
    expect(phraseLabel(2, p) == "Chorus" && phraseLabel(3, p) == "Chorus", "mid and low chorus");
    p.kind = 4;
    expect(phraseLabel(2, p) == "Verse 3" && phraseLabel(3, p) == "Verse 1", "low verse 1c shows as Verse 1");
    p.kind = 2; p.k2 = 1;
    expect(phraseLabel(1, p) == "Up 3", "Up 3 is k2");
    SongStructure none;
    expect(!parseSongStructure(std::vector<uint8_t>(64, 0), none), "no PSSI code, no phrases");
    String path;
    expect(parsePathTag(pathBlob(String::fromUTF8("/Contents/Ré/Été.wav")), path) && path == String::fromUTF8("/Contents/Ré/Été.wav"),
           "PPTH is UTF-16 big endian");
}

// ADOPT CUES [0.40.0]: the three cue sources a player's database can answer with, each as the public analysis lays it out
void testCueParsers() {
    using namespace djlink::db;
    // the extended list (4e02): variable-length little-endian entries with names and colours, A-H and memory points
    std::vector<CuePoint> cues;
    expect(parseExtendedCueList(extCueBlob(), 4, cues) && cues.size() == 4, "the extended list reads its four entries");
    // in the order they play: the memory point 30 s, A 61.002 s, the memory loop 90 s, B 120 s
    expect(cues[0].hot == 0 && !cues[0].loop && cues[0].startMs == 30000 && cues[0].name.isEmpty() && !cues[0].hasRgb,
           "a memory point: no letter, no loop, no name, no colour");
    expect(cues[1].hot == 1 && !cues[1].loop && cues[1].startMs == 61002 && cues[1].name == "Drop" && cues[1].hasRgb
               && cues[1].r == 0xff && cues[1].g == 0x00 && cues[1].b == 0x7f,
           "hot cue A \"Drop\" at 61.002 s in #ff007f (the colour after its comment)");
    expect(cues[2].hot == 0 && cues[2].loop && cues[2].startMs == 90000 && cues[2].endMs == 98000 && cues[2].colorId == 3
               && cues[2].name == "Break loop" && !cues[2].hasRgb,
           "a memory loop keeps its end and its colour id (a memory point's colour is no RGB)");
    expect(cues[3].hot == 2 && cues[3].name.isEmpty() && !cues[3].hasRgb && cues[3].startMs == 120000, "an unnamed hot cue B without a colour");
    auto trailing = extCueBlob();
    std::vector<uint8_t> broken(0x20, 0);
    broken[0] = 0x10; // a length shorter than an entry's fixed part
    trailing.insert(trailing.end(), broken.begin(), broken.end());
    expect(parseExtendedCueList(trailing, 0, cues) && cues.size() == 4, "a trailing entry too short to be one stops the walk, the four kept");
    expect(parseExtendedCueList({}, 0, cues) && cues.empty(), "no cues at all: an empty list, not a failure");
    expect(!parseExtendedCueList(broken, 2, cues), "entries promised and none readable: a failure");

    // the original list (4702): 36-byte entries in half-frames, hot cues A-C only
    expect(parseCueList(stdCueBlob(), cues) && cues.size() == 3, "the original list skips its empty entry");
    expect(cues[0].loop && cues[0].hot == 0 && cues[0].startMs == 10000 && cues[0].endMs == 14000, "a loop keeps its end (half-frames → ms)");
    expect(cues[1].hot == 1 && cues[1].startMs == 61000, "150 × 61 half-frames is 61 s, hot cue A");
    expect(cues[2].hot == 3 && cues[2].startMs == 100000, "hot cue 3 reads C");

    // the EXT file's PCO2 tags: big-endian, UTF-16BE comments, a tag each for memory points and hot cues
    bool sawMemory = false, sawHot = false;
    expect(parseCueTags(pco2Blob(true, true), cues, sawMemory, sawHot) && sawMemory && sawHot && cues.size() == 4,
           "both PCO2 tags are found");
    expect(cues[0].hot == 1 && cues[0].startMs == 1000 && cues[0].name == "Intro" && cues[0].hasRgb
               && cues[0].r == 0x11 && cues[0].g == 0x22 && cues[0].b == 0x33,
           "hot cue A \"Intro\": its name decoded and its RGB read");
    expect(cues[1].hot == 0 && cues[1].startMs == 5000 && !cues[1].loop && cues[1].colorId == 1, "a memory point from the memory tag is hot 0");
    expect(cues[2].hot == 0 && cues[2].loop && cues[2].startMs == 32000 && cues[2].endMs == 40000 && cues[2].name == "Build",
           "a memory loop with its name");
    expect(cues[3].hot == 3 && cues[3].hasRgb && cues[3].g == 0xc8 && cues[3].name.isEmpty(), "an unnamed hot cue C with its colour");
    expect(parseCueTags(pco2Blob(false, true), cues, sawMemory, sawHot) && !sawMemory && sawHot && cues.size() == 2,
           "only the hot tag: no memory points are said to be there");
    expect(!parseCueTags(std::vector<uint8_t>(64, 0), cues, sawMemory, sawHot), "no PCO2 tag, no cues");

    // the bridge's shape
    parseExtendedCueList(extCueBlob(), 4, cues);
    const auto list = cuesToVar(cues);
    expect(list.isArray() && list.size() == 4, "cuesToVar lists every cue");
    expect(list[1].getProperty("rgb", var()).toString() == "#ff007f" && list[1].getProperty("name", var()).toString() == "Drop"
               && static_cast<int>(list[1].getProperty("hot", var())) == 1 && static_cast<double>(list[1].getProperty("startMs", var())) == 61002.0,
           "a hot cue's colour goes as #rrggbb");
    expect(list[1].getProperty("endMs", var(1)).isVoid() && !static_cast<bool>(list[1].getProperty("loop", var())), "a point has no end");
    expect(static_cast<double>(list[2].getProperty("endMs", var())) == 98000.0 && static_cast<int>(list[2].getProperty("colorId", var())) == 3,
           "a loop's end and a memory point's colour id");
    expect(list[0].getProperty("rgb", var(1)).toString().isEmpty(), "no colour is \"\"");
}

/** A player's NFS file server on localhost: port mapper, MOUNT v1 and NFS v2, one tree /C/Contents/Kavinsky/Nightcall.mp3. */
class FakeNfsServer final : public Thread {
public:
    FakeNfsServer() : Thread("fake nfs") {
        for (auto* s : { &portmap, &mount, &nfsd }) s->bindToPort(0, "127.0.0.1");
        for (size_t i = 0; i < file.size(); ++i) file[i] = static_cast<uint8_t>((i * 7 + 3) & 0xff);
    }
    ~FakeNfsServer() override { stopThread(3000); }

    void run() override {
        std::vector<uint8_t> buf(65536);
        while (!threadShouldExit()) {
            for (auto* s : { &portmap, &mount, &nfsd }) {
                if (s->waitUntilReady(true, 5) <= 0) continue;
                String from;
                int fromPort = 0;
                const int got = s->read(buf.data(), static_cast<int>(buf.size()), false, from, fromPort);
                if (got < 40) continue;
                std::vector<uint8_t> reply = answer(buf.data(), static_cast<size_t>(got), s);
                if (!reply.empty()) s->write(from, fromPort, reply.data(), static_cast<int>(reply.size()));
            }
        }
    }

    DatagramSocket portmap, mount, nfsd;
    std::vector<uint8_t> file = std::vector<uint8_t>(5000);
    std::vector<String> names;
    String mountedPath;
    std::atomic<int> reads { 0 };
    bool dropFirstRead = true;

private:
    static uint32_t be(const uint8_t* p) { return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | p[3]; }
    static String fromUtf16le(const uint8_t* p, size_t n) {
        std::vector<CharPointer_UTF16::CharType> units;
        for (size_t i = 0; i + 1 < n; i += 2) units.push_back(static_cast<CharPointer_UTF16::CharType>(p[i] | (p[i + 1] << 8)));
        units.push_back(0);
        return String(CharPointer_UTF16(units.data()));
    }
    static std::vector<uint8_t> handle(uint8_t id) { std::vector<uint8_t> h(32, 0); h[0] = id; return h; }
    std::vector<uint8_t> attr(uint32_t type, uint32_t size) {
        djlink::nfs::Xdr x;
        x.u32(type); x.u32(0644); x.u32(1); x.u32(0); x.u32(0); x.u32(size);
        for (int i = 0; i < 11; ++i) x.u32(0);
        return x.bytes;
    }

    std::vector<uint8_t> answer(const uint8_t* m, size_t, DatagramSocket* on) {
        const uint32_t xid = be(m), proc = be(m + 20);
        size_t at = 24;
        for (int auth = 0; auth < 2; ++auth) { const uint32_t len = be(m + at + 4); at += 8 + len + (4 - len % 4) % 4; }
        const uint8_t* a = m + at;
        djlink::nfs::Xdr r;
        r.u32(xid); r.u32(1); r.u32(0); r.u32(0); r.u32(0); r.u32(0);
        if (on == &portmap && proc == 3) {
            r.u32(static_cast<uint32_t>(be(a) == djlink::nfs::kMountProgram ? mount.getBoundPort() : nfsd.getBoundPort()));
        } else if (on == &mount && proc == 1) {
            const uint32_t len = be(a);
            mountedPath = fromUtf16le(a + 4, len);
            r.u32(mountedPath == "/C/" ? 0 : 2);
            if (mountedPath == "/C/") r.opaque(handle(1), false);
        } else if (on == &nfsd && proc == 4) {
            const uint8_t dir = a[0];
            const uint32_t len = be(a + 32);
            const String name = fromUtf16le(a + 36, len);
            names.push_back(name);
            const uint8_t next = dir == 1 && name == "Contents" ? 2 : dir == 2 && name == "Kavinsky" ? 3 : dir == 3 && name == "Nightcall.mp3" ? 4 : 0;
            if (next == 0) { r.u32(2); return r.bytes; }
            r.u32(0);
            r.opaque(handle(next), false);
            const auto at2 = attr(next == 4 ? 1 : 2, next == 4 ? static_cast<uint32_t>(file.size()) : 0);
            r.opaque(at2, false);
        } else if (on == &nfsd && proc == 6) {
            if (dropFirstRead) { dropFirstRead = false; return {}; }   // lost on the wire: the client must send it again
            ++reads;
            const uint32_t offset = be(a + 32), count = be(a + 36);
            const uint32_t end = std::min<uint32_t>(offset + count, static_cast<uint32_t>(file.size()));
            r.u32(0);
            r.opaque(attr(1, static_cast<uint32_t>(file.size())), false);
            r.opaque(std::vector<uint8_t>(file.begin() + offset, file.begin() + end));
        } else {
            return {};
        }
        return r.bytes;
    }
};

void testNfsFetch() {
    using namespace djlink::nfs;
    expect(mountPathForSlot(2) == "/B/" && mountPathForSlot(3) == "/C/" && mountPathForSlot(4).isEmpty(), "SD is /B/, USB /C/, the rest none");
    const auto le = utf16le(String::fromUTF8("Été"));
    expect(le.size() == 6 && le[0] == 0xc9 && le[1] == 0x00, "a path element goes as UTF-16 little endian");

    FakeNfsServer server;
    server.startThread();
    const File dest = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture-nfs-test").getChildFile("Nightcall.mp3");
    dest.getParentDirectory().deleteRecursively();
    Options options;
    options.portmapPort = server.portmap.getBoundPort();
    options.retransmitMs = 60;
    std::vector<int64> seen;
    String error;
    const bool ok = fetchFile("127.0.0.1", "/C/", "/Contents/Kavinsky/Nightcall.mp3", dest,
                              [&](int64 done, int64 total) { seen.push_back(done); return total == 5000; }, error, options);
    if (!ok) std::cerr << "nfs error: " << error << "\n";
    MemoryBlock got;
    dest.loadFileAsData(got);
    expect(ok && got.getSize() == 5000 && std::memcmp(got.getData(), server.file.data(), 5000) == 0, "fetchFile copies the file byte for byte");
    expect(server.mountedPath == "/C/" && server.names.size() == 3 && server.names[2] == "Nightcall.mp3", "mounts /C/ and looks the path up one element at a time");
    expect(server.reads.load() == 3 && seen.size() == 3 && seen.back() == 5000, "2 kB reads, with progress after each (a lost read is sent again)");

    dest.deleteFile();
    String missing;
    expect(!fetchFile("127.0.0.1", "/C/", "/Contents/Nobody/Nothing.mp3", dest, {}, missing, options) && missing.contains("no such file") && !dest.exists(),
           "a missing file fails and leaves nothing behind");
    String stopped;
    server.dropFirstRead = false;
    expect(!fetchFile("127.0.0.1", "/C/", "/Contents/Kavinsky/Nightcall.mp3", dest, [](int64, int64) { return false; }, stopped, options)
               && stopped == "stopped" && !dest.exists(),
           "a stopped copy removes the partial file");
    dest.getParentDirectory().deleteRecursively();
}

void testFileSaver() {
    using namespace djlink;
    const File folder = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture-saver-test");
    folder.deleteRecursively();
    std::atomic<int> lookups { 0 };
    FileSaver saver(
        [&](const FileSaver::Request&, String& path, String&) { ++lookups; path = "/Contents/Kavinsky/Nightcall.mp3"; return true; },
        [](const String&, const String& mount, const String&, const File& destination, const nfs::Progress& progress, String& error) {
            if (mount != "/C/") { error = "wrong mount"; return false; }
            progress(10, 10);
            return destination.replaceWithText("audio");
        });
    expect(FileSaver::safeName("AC/DC: Back?") == "AC-DC- Back-", "a file name loses path separators and reserved characters");
    FileSaver::Request r;
    r.ip = "127.0.0.1"; r.sourcePlayer = 2; r.slot = 3; r.rekordboxId = 9; r.folder = folder; r.name = "Kavinsky - Nightcall"; r.title = "Nightcall";
    String error;
    const int a = saver.start(r, error);
    const int b = saver.start(r, error);
    FileSaver::Request cd = r;
    cd.slot = 4;
    expect(saver.start(cd, error) == 0 && error.contains("USB"), "a track from rekordbox on a laptop cannot be saved");
    for (int i = 0; i < 200; ++i) {
        const auto jobs = saver.jobs();
        if (jobs.size() == 2 && jobs[0].state == "done" && jobs[1].state == "done") break;
        Thread::sleep(10);
    }
    const auto jobs = saver.jobs();
    expect(a > 0 && b > a && jobs.size() == 2 && jobs[0].state == "done" && jobs[1].state == "done", "both saves finish");
    expect(jobs[0].path.endsWith("Kavinsky - Nightcall.mp3") && jobs[1].path.endsWith("Kavinsky - Nightcall (2).mp3"),
           "the original extension, and a second save beside the first");
    expect(lookups.load() == 2 && jobs[0].done == 10 && jobs[0].total == 10, "the file path is asked for, progress kept");
    folder.deleteRecursively();
}

NetInterface lanInterface() {
    NetInterface net;
    net.name = "Ethernet";
    net.ip = { 192, 168, 1, 50 };
    net.prefixLength = 24;
    net.broadcast = { 192, 168, 1, 255 };
    net.mac = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x55 };
    net.hasMac = true;
    return net;
}

void testJoinAndYield() {
    ProDjLinkService service;
    service.setInterfacesForTest({ lanInterface() });
    service.tickForTest(0.0);
    expect(service.takeSentForTest().empty(), "nothing is sent before a DJ Link device is heard");

    for (int player : { 1, 2 }) {
        const auto keep = makeKeepAlive(player, { 192, 168, 1, static_cast<uint8_t>(20 + player) });
        expect(service.injectPacketForTest(keep.data(), keep.size(), djlink::kAnnouncePort, "192.168.1." + String(20 + player), 10.0),
               "player keep-alive is accepted");
    }
    std::vector<std::vector<uint8_t>> sent;
    for (double t = 100.0; t < 100.0 + 13 * 300.0; t += 300.0) {
        service.tickForTest(t);
        for (auto& packet : service.takeSentForTest()) sent.push_back(packet);
    }
    expect(sent.size() == 13, "three of each startup packet, then a keep-alive");
    expect(sent[0][0x0a] == 0x0a && sent[3][0x0a] == 0x00 && sent[6][0x0a] == 0x02 && sent[9][0x0a] == 0x04 && sent[12][0x0a] == 0x06,
           "startup order: announce, claim 1, claim 2, final, keep-alive");
    expect(sent[6][0x2e] == 4 && sent[12][0x24] == 4, "auto picks player 4 when 1 and 2 are taken");
    expect(sent[12][0x2c] == 192 && sent[12][0x2f] == 50 && sent[12][0x30] == 3, "keep-alive carries our address and the peer count");
    auto status = service.status();
    expect(status.joined && status.ourDevice == 4 && status.interfaceIp == "192.168.1.50", "joined as player 4 on the players' subnet");

    // a CDJ powering up asks for 4: StruKture gives it up and moves on
    const auto claim = makeClaimStage2(4, { 192, 168, 1, 24 });
    service.injectPacketForTest(claim.data(), claim.size(), djlink::kAnnouncePort, "192.168.1.24", 5000.0);
    status = service.status();
    expect(!status.joined && status.ourDevice == 0, "StruKture leaves a number a player claims");
    service.tickForTest(5001.0);
    auto moved = service.takeSentForTest();
    expect(moved.size() == 1 && moved[0][0x0a] == 0x02 && moved[0][0x2e] == 3, "and claims the next free number, 3");

    // a fixed number that a player holds: listen only
    ProDjLinkService fixed;
    fixed.setInterfacesForTest({ lanInterface() });
    ProDjLinkService::Config config;
    config.deviceNumber = 2;
    fixed.configure(config);
    const auto keep2 = makeKeepAlive(2, { 192, 168, 1, 22 });
    fixed.injectPacketForTest(keep2.data(), keep2.size(), djlink::kAnnouncePort, "192.168.1.22", 10.0);
    fixed.tickForTest(20.0);
    expect(fixed.takeSentForTest().empty() && !fixed.status().joined && fixed.status().message.contains("player number 2"),
           "a fixed player number that is taken is never claimed");
}

void testDeckClockAndMetadata() {
    ProDjLinkService service;
    service.setInterfacesForTest({ lanInterface() });
    int fetches = 0;
    service.setMetadataFetcherForTest([&fetches](const djlink::db::TrackRequest& request, djlink::db::TrackMetadata& out, String&) {
        ++fetches;
        expect(request.playerIp == "192.168.1.22" && request.ourDevice == 4 && request.rekordboxId == 4242 && request.slot == 3,
               "metadata is asked of the source player with our number");
        out.title = "Strobe";
        out.artist = "deadmau5";
        out.durationSec = 634;
        out.bpm = 128.0;
        djlink::db::applyBeatGrid(beatGridBlob(0.1, 0.5, 200), out);
        return true;
    });
    // ADOPT CUES [0.40.0]: the cues are a job of their own, after the track's details
    int cueFetches = 0;
    bool detailsFirst = false;
    service.setCueFetcherForTest([&cueFetches, &detailsFirst, &service](const djlink::db::TrackRequest& request, uint8_t,
                                                                        djlink::db::CueList& out, String&, const std::function<bool()>&) {
        ++cueFetches;
        // this runs outside the service's lock: the deck already shows its track while its cues are read
        const auto now = service.decks();
        detailsFirst = now.size() == 1 && now[0].track.title == "Strobe" && now[0].track.cueState == "pending";
        expect(request.playerIp == "192.168.1.22" && request.rekordboxId == 4242, "the cues are asked of the source player");
        out.source = "ext";
        out.hotMax = 8;
        out.memory = out.names = out.colours = true;
        djlink::db::CuePoint drop;
        drop.hot = 1;
        drop.startMs = 61000;
        drop.name = "Drop";
        djlink::db::CuePoint memory;
        memory.startMs = 30000;
        out.cues = { memory, drop };
        return true;
    });
    for (int player : { 1, 2 }) {
        const auto keep = makeKeepAlive(player, { 192, 168, 1, static_cast<uint8_t>(20 + player) });
        service.injectPacketForTest(keep.data(), keep.size(), djlink::kAnnouncePort, "192.168.1." + String(20 + player), 10.0);
    }
    for (double t = 100.0; t < 100.0 + 13 * 300.0; t += 300.0) service.tickForTest(t);
    expect(service.status().joined, "joined before the track loads");

    // NXS2-style: beat numbers + the beat grid
    StatusSpec spec;
    spec.beat = 61;
    spec.bpm = 120.0;
    spec.length = 0xd4;
    const auto status = makeCdjStatus(spec);
    service.injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", 10000.0);
    service.tickForTest(10001.0);
    expect(fetches == 1, "a new track is looked up once");
    auto decks = service.decks();
    expect(decks.size() == 1 && decks[0].track.state == "ok" && decks[0].track.title == "Strobe" && decks[0].track.beatSec.size() == 200,
           "the deck carries the track's title and beat grid");
    expect(cueFetches == 1 && detailsFirst, "the cues are read once, after the track's details are on the deck");
    expect(decks[0].track.cueState == "done" && decks[0].track.cues && decks[0].track.cues->cues.size() == 2
               && decks[0].track.cues->source == "ext",
           "and then the deck carries them");
    expect(near(ProDjLinkService::positionAt(decks[0], 10000.0), 30.1), "beat 61 sits at its grid time");
    expect(near(ProDjLinkService::positionAt(decks[0], 10200.0), 30.3), "and runs on at the pitch between beats");
    const auto beat = makeBeat(2, 120.0);
    service.injectPacketForTest(beat.data(), beat.size(), djlink::kBeatPort, "192.168.1.22", 10450.0);
    decks = service.decks();
    expect(decks[0].anchorBeat == 62 && near(ProDjLinkService::positionAt(decks[0], 10550.0), 30.7), "a beat packet moves the anchor to beat 62");
    expect(service.trackTitle(2) == String::fromUTF8("deadmau5 — Strobe"), "the TIMECODE engine sees the track's name");

    // the same status again does not refetch
    service.injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", 10600.0);
    service.tickForTest(10601.0);
    expect(fetches == 1, "metadata is cached per track");
    decks = service.decks();
    expect(cueFetches == 1 && decks[0].track.cues && decks[0].track.cues->cues.size() == 2, "and so are its cues");

    // a B2B changeover: the stick comes out, another goes in, and its track 4242 is another track
    auto ejected = spec;
    ejected.usb = 0x04;
    ejected.rekordboxId = 0;
    ejected.trackType = 0;
    ejected.slot = 0;
    const auto out = makeCdjStatus(ejected);
    service.injectPacketForTest(out.data(), out.size(), djlink::kStatusPort, "192.168.1.22", 10700.0);
    service.injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", 10800.0);
    service.tickForTest(10801.0);
    expect(fetches == 2, "another stick in the slot: the track is read again, not taken from the cache");
    expect(cueFetches == 2, "and its cues too");

    // CDJ-3000: the absolute position wins over beats
    const auto position = makePosition(2, 90000, 200, 1224, 634);
    service.injectPacketForTest(position.data(), position.size(), djlink::kBeatPort, "192.168.1.22", 11000.0);
    decks = service.decks();
    expect(near(ProDjLinkService::positionAt(decks[0], 11500.0), 90.0 + 0.5 * 1.02), "the playhead advances by the +2 % pitch");
    const auto frame = service.latestFrame(2);
    expect(frame && near(frame->seconds, 90.0) && near(frame->receivedAtMs, 11000.0) && frame->trackId == 4242,
           "the engine frame is anchored at the position packet");

    // paused: the playhead holds
    spec.flags = 0x00;
    spec.playState = 0x05;
    const auto paused = makeCdjStatus(spec);
    service.injectPacketForTest(paused.data(), paused.size(), djlink::kStatusPort, "192.168.1.22", 11010.0);
    decks = service.decks();
    expect(!decks[0].playing && near(ProDjLinkService::positionAt(decks[0], 12000.0), 90.0), "a paused deck holds its position");

    // the mixer decides what is on air
    expect(!decks[0].onAir, "no mixer and no flag: not on air");
    const auto onAir = makeOnAir({ 0, 1, 0, 0 });
    service.injectPacketForTest(onAir.data(), onAir.size(), djlink::kBeatPort, "192.168.1.30", 11100.0);
    decks = service.decks();
    expect(decks[0].onAir && decks[0].onAirFromMixer && service.status().mixerPresent, "channel 2 on air puts player 2 on air");
}
/**
 * [0.42.0] BEAT GATES' deck clock: a CDJ-3000's jumps between two of its position packets — a hot cue, a loop wrap, a
 * needle search while paused — each counted once with where the deck would have been and where it landed; never a stop, a
 * start, a packet's jitter, a small move back, the run at its pitch, or another track.
 */
void testPositionJumps() {
    ProDjLinkService service;
    StatusSpec spec;                                   // player 2, a CDJ-3000 (0x200 bytes), playing
    const auto playing = makeCdjStatus(spec);
    service.injectPacketForTest(playing.data(), playing.size(), djlink::kStatusPort, "192.168.1.22", 1000.0);
    double sentMs = 1000.0;
    uint32_t playheadMs = 60000;
    // a packet sent every 30 ms, received 0-4 ms late
    auto feed = [&](uint32_t at, int32_t pitchHundredths = 0, uint32_t lengthSec = 300, double lateMs = 0.0) {
        const auto packet = makePosition(2, at, pitchHundredths, 1280, lengthSec);
        service.injectPacketForTest(packet.data(), packet.size(), djlink::kBeatPort, "192.168.1.22", sentMs + lateMs);
    };
    auto play = [&](int packets) {
        for (int i = 0; i < packets; ++i) { sentMs += 30.0; playheadMs += 30; feed(playheadMs, 0, 300, (i % 3) * 2.0); }
    };
    auto jump = [&]() { return service.decks().at(0).jump; };
    auto motion = [&]() { return service.decks().at(0).motion; };
    feed(playheadMs);
    play(34);
    expect(jump().seq == 0, "a second of play, a packet every 30 ms with its jitter: no jump");
    expect(motion() == 1, "and its packets move on: it plays");

    const uint32_t before = playheadMs;
    const double movingSince = service.decks().at(0).motionAtMs;
    sentMs += 30.0;
    playheadMs = 90000;                                // a hot cue while playing
    feed(playheadMs);
    auto j = jump();
    expect(j.seq == 1 && near(j.toSec, 90.0) && near(j.fromSec, before / 1000.0 + 0.030, 0.0005) && near(j.atMs, sentMs),
           "a hot cue is one jump: from where the deck would have been (run on while it moved on), to where the packet put it");
    expect(motion() == 1 && near(service.decks().at(0).motionAtMs, movingSince), "a jump's own packet keeps the motion before it: still moving");
    play(20);
    expect(jump().seq == 1, "and it plays on from there");
    expect(motion() == 1 && near(service.decks().at(0).motionAtMs, movingSince), "moving on through it, never changed");

    spec.flags = 0x00;                                 // PAUSE: the status says so, the playhead stands
    spec.playState = 0x05;
    const auto paused = makeCdjStatus(spec);
    service.injectPacketForTest(paused.data(), paused.size(), djlink::kStatusPort, "192.168.1.22", sentMs + 5.0);
    for (int i = 0; i < 10; ++i) { sentMs += 30.0; feed(playheadMs); }
    expect(motion() == 0, "a deck whose packets stand is stood");
    play(10);                                          // PLAY again, its status not here yet
    expect(jump().seq == 1, "a stop and a start are no jump");
    expect(motion() == 1 && !service.decks().at(0).playing, "the packets say it plays before its status does");

    for (int i = 0; i < 5; ++i) { sentMs += 30.0; feed(playheadMs); }
    const uint32_t stood = playheadMs;
    sentMs += 30.0;
    playheadMs += 200;                                 // a needle search while paused (the status says paused)
    feed(playheadMs);
    j = jump();
    expect(j.seq == 2 && near(j.fromSec, stood / 1000.0) && near(j.toSec, playheadMs / 1000.0),
           "a needle search while paused: from where the deck stood");
    expect(motion() == 0, "and its packet stays standing");

    service.injectPacketForTest(playing.data(), playing.size(), djlink::kStatusPort, "192.168.1.22", sentMs + 5.0);
    play(5);
    sentMs += 30.0;
    playheadMs -= 20;                                  // 30 ms on, 50 ms back: under kJumpSec
    feed(playheadMs);
    expect(jump().seq == 2, "a move back under kJumpSec is no jump");
    sentMs += 30.0;
    playheadMs -= 70;                                  // a loop wrap: 100 ms back
    feed(playheadMs);
    expect(jump().seq == 3 && near(jump().toSec, playheadMs / 1000.0), "a loop wrap 100 ms back is one");

    sentMs += 30.0;
    playheadMs += 32;                                  // the pitch to +8 %
    feed(playheadMs, 800);
    sentMs += 30.0;
    playheadMs += 32 + 59;                             // the run at +8 % (32.4 ms) and 59 ms more: 1 ms past it at ×1.00
    feed(playheadMs, 800);
    expect(jump().seq == 3, "the run at the deck's pitch and a packet's error: no jump");
    sentMs += 30.0;
    playheadMs += 32 + 70;                             // 70 ms past the run at +8 %
    feed(playheadMs, 800);
    expect(jump().seq == 4, "past it, one");

    for (int i = 0; i < 4; ++i) { sentMs += 30.0; playheadMs -= 30; feed(playheadMs); }
    expect(motion() == -1 && jump().seq == 4, "reverse play goes back a packet's run each packet: it plays back, no jump");
    sentMs += 90.0;
    playheadMs -= 90;                                  // two packets lost while it plays back
    feed(playheadMs);
    expect(jump().seq == 4 && motion() == -1, "nor when packets are lost while it plays back");
    const uint32_t reversed = playheadMs;
    sentMs += 30.0;
    playheadMs = 30000;                                // CUE while it plays back
    feed(playheadMs);
    expect(jump().seq == 5 && near(jump().fromSec, reversed / 1000.0) && near(jump().toSec, 30.0) && motion() == -1,
           "a jump from reverse play: from where the deck was, never run on — its packet still going back");

    sentMs += 30.0;
    feed(1000, 0, 211);                                // another track's first packet, its status not here yet
    expect(jump().seq == 5, "a packet of another length is another track, not a jump");
    expect(motion() == 0, "and it moves on only when its next packet does");
}

/**
 * [0.42.0] BEAT GATES' deck clock plays a CDJ-3000 as the newer of its packets' motion and its status's last change: a
 * packet that moved less than three quarters of the run at its pitch (of one packet's run at most) stands — a CDJ pauses at
 * once, so a pause is seen within one packet — and the status's change between PLAYING and PAUSED is timed.
 */
void testPositionMotion() {
    ProDjLinkService service;
    StatusSpec spec;                                   // player 2, a CDJ-3000, playing
    const auto playing = makeCdjStatus(spec);
    service.injectPacketForTest(playing.data(), playing.size(), djlink::kStatusPort, "192.168.1.22", 1000.0);
    auto deck = [&]() { return service.decks().at(0); };
    expect(deck().playing && near(deck().playingChangedAtMs, 1000.0), "a deck first heard playing: its status changed then");
    double atMs = 1000.0;
    uint32_t playheadMs = 60000;
    // a packet `gapMs` after the last, the playhead `stepMs` on
    auto feed = [&](double gapMs, int stepMs) {
        atMs += gapMs;
        playheadMs = static_cast<uint32_t>(static_cast<long long>(playheadMs) + stepMs);
        const auto packet = makePosition(2, playheadMs, 0, 1280, 300);
        service.injectPacketForTest(packet.data(), packet.size(), djlink::kBeatPort, "192.168.1.22", atMs);
    };
    feed(0.0, 0);
    for (int i = 0; i < 10; ++i) feed(30.0, 30);
    expect(deck().motion == 1, "it plays");
    feed(40.0, 30);                                    // a packet 10 ms late, the next on time
    feed(20.0, 30);
    expect(deck().motion == 1, "a late packet is no stop");
    feed(30.0, 23);                                    // PAUSE 7 ms before this packet: 23 of its 30 ms moved
    expect(deck().motion == 1, "a packet that moved three quarters of the run still plays");
    feed(30.0, 0);
    expect(deck().motion == 0 && near(deck().motionAtMs, atMs), "the next one stands: stood");
    for (int i = 0; i < 5; ++i) feed(30.0, 30);
    expect(deck().motion == 1, "it plays again");
    feed(30.0, 20);                                    // PAUSE 10 ms after the last packet: 20 of the 30 ms moved
    expect(deck().motion == 0 && near(deck().motionAtMs, atMs), "a packet that moved less than three quarters of it stands: the pause seen within one packet");
    expect(deck().playing && near(deck().playingChangedAtMs, 1000.0), "its status still PLAYING, unchanged since it was first heard");

    spec.flags = 0x00;                                 // its status says PAUSED, 100 ms on
    spec.playState = 0x05;
    const auto paused = makeCdjStatus(spec);
    service.injectPacketForTest(paused.data(), paused.size(), djlink::kStatusPort, "192.168.1.22", atMs + 100.0);
    expect(!deck().playing && near(deck().playingChangedAtMs, atMs + 100.0), "its PAUSED status: changed then");
    service.injectPacketForTest(paused.data(), paused.size(), djlink::kStatusPort, "192.168.1.22", atMs + 300.0);
    expect(near(deck().playingChangedAtMs, atMs + 100.0), "the same status again changes nothing");
    atMs += 300.0;

    feed(30.0, 5000);                                  // a needle search while it stands
    expect(deck().jump.seq == 1 && deck().motion == 0, "a jump from a stand stays standing");
    feed(30.0, 30);
    expect(deck().motion == 1 && near(deck().motionAtMs, atMs), "until a packet after it moves on");
    const double movingSince = atMs;
    feed(30.0, 30);
    feed(30.0, -20000);                                // a hot cue while it plays
    expect(deck().jump.seq == 2 && deck().motion == 1 && near(deck().motionAtMs, movingSince), "a jump while it plays keeps moving");
}

/** The real receive path: the service on UDP 50000-50002, packets sent to it over loopback. */
void testLiveSockets() {
    {
        // another DJ Link program on this computer holds the ports: unicast would go to it, not to us
        DatagramSocket probe(false);
        probe.setEnablePortReuse(false);
        if (!probe.bindToPort(djlink::kStatusPort)) {
            std::cout << "SKIP: UDP 50002 is held by another program, live socket path not exercised\n";
            return;
        }
    }
    ProDjLinkService service;
    ProDjLinkService::Config config;
    config.join = false; // listen only: the test sends nothing onto the real network
    service.configure(config);
    service.start();
    expect(service.running() && service.status().state != "error", "the service binds UDP 50000-50002");

    DatagramSocket sender(false);
    sender.bindToPort(0);
    StatusSpec spec;
    spec.device = 3;
    spec.sourcePlayer = 3;
    const auto status = makeCdjStatus(spec);
    const auto position = makePosition(3, 42000, 0, 1280, 300);
    std::optional<ProDjLinkService::Deck> found;
    for (int attempt = 0; attempt < 40 && !found; ++attempt) {
        sender.write("127.0.0.1", djlink::kStatusPort, status.data(), static_cast<int>(status.size()));
        sender.write("127.0.0.1", djlink::kBeatPort, position.data(), static_cast<int>(position.size()));
        Thread::sleep(25);
        for (const auto& deck : service.decks())
            if (deck.player == 3 && deck.hasPosition) found = deck;
    }
    expect(found.has_value(), "status and position packets arrive through the real sockets");
    const double seconds = ProDjLinkService::positionAt(*found, found->positionAtMs);
    expect(near(seconds, 42.0) && found->track.rekordboxId == 4242 && found->ip == "127.0.0.1",
           "the live deck carries the packet's playhead, track and sender");
    expect(service.takeSentForTest().empty(), "listen-only sends nothing");
    service.stop();
    expect(!service.running(), "the service stops and releases the ports");
}
void testRetryAndPrune() {
    ProDjLinkService service;
    service.setInterfacesForTest({ lanInterface() });
    int calls = 0;
    service.setMetadataFetcherForTest([&calls](const djlink::db::TrackRequest&, djlink::db::TrackMetadata& out, String& error) {
        if (++calls == 1) { error = "the player did not answer in time"; return false; }
        out.title = "Second Try";
        out.durationSec = 200;
        return true;
    });
    // the track's cue job [0.40.0] must not reach for the fixture's player address on the real network
    service.setCueFetcherForTest([](const djlink::db::TrackRequest&, uint8_t, djlink::db::CueList&, String& error, const std::function<bool()>&) {
        error = "no player here";
        return false;
    });
    const auto keep = makeKeepAlive(2, { 192, 168, 1, 22 });
    service.injectPacketForTest(keep.data(), keep.size(), djlink::kAnnouncePort, "192.168.1.22", 10.0);
    for (double t = 100.0; t < 100.0 + 13 * 300.0; t += 300.0) service.tickForTest(t);
    const auto status = makeCdjStatus(StatusSpec {});
    service.injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", 4000.0);
    service.tickForTest(4001.0);
    expect(calls == 1 && service.decks()[0].track.state == "failed", "a fetch that times out marks the track failed");
    service.injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", 6000.0);
    service.tickForTest(6001.0);
    expect(calls == 1, "no retry before the backoff");
    service.injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", 9100.0);
    service.tickForTest(9101.0);
    expect(calls == 2 && service.decks()[0].track.state == "ok" && service.decks()[0].track.title == "Second Try",
           "a failed fetch is retried after its backoff");

    // listen-only: a player heard only through its beat packets still leaves when it goes quiet
    ProDjLinkService quiet;
    ProDjLinkService::Config listen;
    listen.join = false;
    quiet.configure(listen);
    const auto beat = makeBeat(1, 128.0);
    quiet.injectPacketForTest(beat.data(), beat.size(), djlink::kBeatPort, "192.168.1.21", 1000.0);
    quiet.tickForTest(1001.0);
    expect(quiet.decks().size() == 1, "a beat packet shows the deck");
    quiet.tickForTest(12000.0);
    expect(quiet.decks().empty(), "ten silent seconds and it is gone");
}

// ---- ADOPT CUES [0.40.0]: what a player's cue tiers are remembered for, and when they are asked again

/** a service joined next to players 1 and 2; every track's details answer "Track <id>" (then `details`, when given) */
void joinForCues(ProDjLinkService& service,
                 std::function<bool(const djlink::db::TrackRequest&, djlink::db::TrackMetadata&)> details = {}) {
    service.setInterfacesForTest({ lanInterface() });
    service.setMetadataFetcherForTest([details](const djlink::db::TrackRequest& request, djlink::db::TrackMetadata& out, String&) {
        out.title = "Track " + String(static_cast<int64>(request.rekordboxId));
        out.durationSec = 300;
        return details ? details(request, out) : true;
    });
    for (int player : { 1, 2 }) {
        const auto keep = makeKeepAlive(player, { 192, 168, 1, static_cast<uint8_t>(20 + player) });
        service.injectPacketForTest(keep.data(), keep.size(), djlink::kAnnouncePort, "192.168.1." + String(20 + player), 10.0);
    }
    for (double t = 100.0; t < 100.0 + 13 * 300.0; t += 300.0) service.tickForTest(t);
    expect(service.status().joined, "joined before the tracks load");
}

/** player `player` reports track `id` (0 = none loaded) at `atMs`, its USB slot as `usb` says (0x04 = empty); one tick */
void loadOn(ProDjLinkService& service, uint32_t id, double atMs, int usb = 0x00, int player = 2, bool tick = true) {
    StatusSpec spec;
    spec.device = player;
    spec.sourcePlayer = player;
    spec.rekordboxId = id;
    spec.usb = usb;
    if (id == 0) { spec.slot = 0; spec.trackType = 0; }
    const auto packet = makeCdjStatus(spec);
    service.injectPacketForTest(packet.data(), packet.size(), djlink::kStatusPort, "192.168.1." + String(20 + player), atMs);
    if (tick) service.tickForTest(atMs + 1.0);
}

/** how a fake player answers one cue list */
enum class TierAnswer { answers, refuses, silent, slow };
/** a cue read of a player that answers its two lists as `lists` says; its PCO2 tags always answer */
bool fakeCueRead(const std::array<TierAnswer, 2>& lists, uint8_t skip, djlink::db::CueList& out) {
    using namespace djlink::db;
    const uint8_t bits[2] = { kCueTierExt, kCueTierStd };
    const char* names[2] = { "ext", "std" };
    for (int i = 0; i < 2 && out.source.isEmpty(); ++i) {
        const uint8_t bit = bits[i];
        if ((skip & bit) != 0) { out.skippedTiers = static_cast<uint8_t>(out.skippedTiers | bit); continue; }
        out.askedTiers = static_cast<uint8_t>(out.askedTiers | bit);
        switch (lists[static_cast<size_t>(i)]) {
            case TierAnswer::answers: out.source = names[i]; break;
            case TierAnswer::refuses: out.refusedTiers = static_cast<uint8_t>(out.refusedTiers | bit); break;
            case TierAnswer::silent:
                out.unansweredTiers = static_cast<uint8_t>(out.unansweredTiers | bit);
                out.silentTiers = static_cast<uint8_t>(out.silentTiers | bit);
                break;
            case TierAnswer::slow: out.unansweredTiers = static_cast<uint8_t>(out.unansweredTiers | bit); break;
        }
    }
    if (out.source.isEmpty()) {
        out.askedTiers = static_cast<uint8_t>(out.askedTiers | kCueTierAnlz);
        out.source = "anlz";
    }
    out.hotMax = 8;
    return true;
}

// a list the player answers with another reply type is asked again for the next track; silence is skipped only after
// kCueSilentTracks separate tracks in a row; a slow answer never; a track loaded again and a media change ask everything again
void testCueTierMemory() {
    using namespace djlink::db;
    ProDjLinkService service;
    joinForCues(service);
    std::array<TierAnswer, 2> lists { TierAnswer::refuses, TierAnswer::refuses };
    std::vector<std::pair<uint32_t, uint8_t>> asks;
    service.setCueFetcherForTest([&asks, &lists](const TrackRequest& request, uint8_t skip, CueList& out, String&, const std::function<bool()>&) {
        asks.push_back({ request.rekordboxId, skip });
        return fakeCueRead(lists, skip, out);
    });
    const auto player2 = [&service] {
        for (const auto& d : service.status().devices) if (d.playerId == 2) return d;
        return ProDjLinkService::Device {};
    };
    const auto lastSkip = [&asks] { return asks.empty() ? uint8_t { 0xff } : asks.back().second; };
    double t = 10000.0;

    // another reply type can be about the track (a file rekordbox has not analysed), not the player: never remembered, so the
    // next track is asked for every list and gets its full one [0.40.0]
    loadOn(service, 901, t += 500);    // both lists answered with another reply type
    lists = { TierAnswer::answers, TierAnswer::answers };
    loadOn(service, 902, t += 500);
    expect(asks.size() == 2 && asks[0].second == 0 && asks[1].second == 0,
           "a list answered with another reply type for one track is asked again for the next");
    expect(service.decks()[0].track.cues && service.decks()[0].track.cues->source == "ext" && player2().cueSilent == 0,
           "and the next track gets the player's full list; nothing is reported as no longer asked");
    asks.clear();

    lists = { TierAnswer::silent, TierAnswer::refuses };
    loadOn(service, 1001, t += 500);   // the extended list silent (1), the original one answered with another reply type
    loadOn(service, 1002, t += 500);   // silent (2)
    expect(asks.size() == 2 && asks[0].second == 0 && asks[1].second == 0,
           "one silent track is not enough to skip a list, and another reply type skips nothing");
    loadOn(service, 1003, t += 500);   // silent (3)
    loadOn(service, 1004, t += 500);
    expect(asks.size() == 4 && asks[2].second == 0 && asks[3].second == kCueTierExt,
           "silent on three separate tracks in a row: skipped from the next one");
    expect(player2().cueSilent == kCueTierExt, "the player's status says which list");
    expect(service.decks()[0].track.cues && service.decks()[0].track.cues->skippedTiers == kCueTierExt,
           "and the track's read says what it left out");

    // loaded again: every tier is asked; one that answers is no longer skipped
    lists = { TierAnswer::answers, TierAnswer::refuses };
    loadOn(service, 0, t += 500);
    loadOn(service, 1004, t += 500);
    expect(asks.size() == 5 && asks[4].first == 1004 && asks[4].second == 0, "a track loaded again is read with every tier");
    expect(service.decks()[0].track.cues && service.decks()[0].track.cues->source == "ext", "and gets the full list this time");
    expect(player2().cueSilent == 0, "the list that answered is asked again from now on");

    // slow (part of an answer, or a budget the session's deadline cut short): never remembered
    lists = { TierAnswer::slow, TierAnswer::refuses };
    for (uint32_t id = 1010; id < 1015; ++id) loadOn(service, id, t += 500);
    expect(asks.size() == 10 && std::all_of(asks.begin() + 5, asks.end(), [](const auto& a) { return a.second == 0; }),
           "a list that answers slowly on track after track is still asked");

    // the same track twice counts once, and an answer starts the count over
    lists = { TierAnswer::silent, TierAnswer::refuses };
    loadOn(service, 1020, t += 500);   // 1
    loadOn(service, 0, t += 500);
    loadOn(service, 1020, t += 500);   // loaded again: asked again, still silent — the same track, still 1
    loadOn(service, 1021, t += 500);   // 2
    lists[0] = TierAnswer::answers;
    loadOn(service, 1022, t += 500);   // it answered: 0
    lists[0] = TierAnswer::silent;
    loadOn(service, 1023, t += 500);   // 1
    loadOn(service, 1024, t += 500);   // 2
    loadOn(service, 1025, t += 500);   // 3
    expect(asks.back().first == 1025 && (lastSkip() & kCueTierExt) == 0, "one track read twice and an answer in between keep it asked");
    loadOn(service, 1026, t += 500);
    expect(asks.back().first == 1026 && (lastSkip() & kCueTierExt) != 0, "three separate silent tracks in a row skip it");

    // other media in the slot: everything remembered of that player is asked again
    loadOn(service, 0, t += 500, 0x04);
    expect(player2().cueSilent == 0, "a media change forgets what the player was not asked for");
    loadOn(service, 1030, t += 500, 0x00);
    expect(asks.back().first == 1030 && lastSkip() == 0, "and the next track asks every tier");
}

// a player silent to every list on three tracks: asked nothing (no session) until a track is loaded again
void testCuePlayerAnswersNothing() {
    using namespace djlink::db;
    ProDjLinkService service;
    joinForCues(service);
    std::vector<uint8_t> skips;
    service.setCueFetcherForTest([&skips](const TrackRequest&, uint8_t skip, CueList& out, String&, const std::function<bool()>&) {
        skips.push_back(skip);
        // a session, but no list answers anything in its whole budget
        out.askedTiers = static_cast<uint8_t>(7 & ~skip);
        out.unansweredTiers = out.silentTiers = out.askedTiers;
        out.skippedTiers = skip;
        return true;
    });
    double t = 10000.0;
    for (uint32_t id = 5001; id <= 5004; ++id) loadOn(service, id, t += 500);
    expect(skips.size() == 3, "after three silent tracks the player is asked nothing, not even a session");
    const auto deck = service.decks()[0];
    expect(deck.track.cueState == "done" && deck.track.cues && deck.track.cues->skippedTiers == 7 && ProDjLinkService::cueCount(deck.track) == -1,
           "the track's read says every list was left out, and counts as no cue list");
    loadOn(service, 0, t += 500);
    loadOn(service, 5004, t += 500);
    expect(skips.size() == 4 && skips[3] == 0, "loaded again: every list is asked");
}

// a read that failed, or got no list, is no "rekordbox has no cues" and is read again when the track is loaded again
void testCueReadFailureAndNoList() {
    using namespace djlink::db;
    ProDjLinkService service;
    joinForCues(service);
    int calls = 0;
    std::vector<uint8_t> skips;
    service.setCueFetcherForTest([&calls, &skips](const TrackRequest&, uint8_t skip, CueList& out, String& error, const std::function<bool()>&) {
        skips.push_back(skip);
        if (++calls == 1) { error = "could not reach 192.168.1.22:12523"; return false; }   // a network blip: no session at all
        if (calls == 2) {
            // a session, but no list in time: every tier slow
            out.askedTiers = out.unansweredTiers = static_cast<uint8_t>(kCueTierExt | kCueTierStd | kCueTierAnlz);
            return true;
        }
        out.askedTiers = kCueTierExt;
        out.source = "ext";
        out.hotMax = 8;
        out.memory = out.names = out.colours = true;
        return true;   // the extended list, with no cue on it
    });
    double t = 10000.0;
    loadOn(service, 2001, t += 500);
    auto deck = service.decks()[0];
    expect(calls == 1 && deck.track.cueState == "done" && !deck.track.cues && deck.track.cueError.contains("could not reach"),
           "a cue read that failed says why");
    expect(ProDjLinkService::cueCount(deck.track) == -1, "and counts as no cue list");
    loadOn(service, 0, t += 500);
    loadOn(service, 2001, t += 500);
    deck = service.decks()[0];
    expect(calls == 2 && skips[1] == 0, "a failed cue read is read again when the track is loaded again");
    expect(deck.track.cues && deck.track.cues->source.isEmpty() && ProDjLinkService::cueCount(deck.track) == -1,
           "a session that got no list is no cue list either, never \"no cues\"");
    loadOn(service, 0, t += 500);
    loadOn(service, 2001, t += 500);
    deck = service.decks()[0];
    expect(calls == 3 && ProDjLinkService::cueCount(deck.track) == 0 && deck.track.cueError.isEmpty(),
           "a list without cues counts 0: rekordbox has none");
    loadOn(service, 0, t += 500);
    loadOn(service, 2001, t += 500);
    expect(calls == 3, "a complete read is taken from the cache");
}

// a cue read already running lets another deck's details go first: it is told, stops, and is read again after them
void testCueReadGivesWay() {
    using namespace djlink::db;
    ProDjLinkService service;
    std::vector<String> order;
    joinForCues(service, [&order](const TrackRequest& request, TrackMetadata&) {
        order.push_back("details " + String(static_cast<int64>(request.rekordboxId)));
        return true;
    });
    bool told = false;
    service.setCueFetcherForTest([&order, &told, &service](const TrackRequest& request, uint8_t, CueList& out, String&,
                                                          const std::function<bool()>& giveWay) {
        order.push_back("cues " + String(static_cast<int64>(request.rekordboxId)));
        if (request.rekordboxId == 3001 && !told) {
            // the DJ loads a track on player 3 while player 2's cues are read (this runs outside the service's lock)
            loadOn(service, 3002, 10600.0, 0x00, 3, false);
            told = giveWay();
            out.gaveWay = told;
            return false;
        }
        out.askedTiers = kCueTierExt;
        out.source = "ext";
        out.hotMax = 8;
        return true;
    });
    loadOn(service, 3001, 10500.0);
    expect(told, "a running cue read is told the moment a deck's details wait");
    expect(order == std::vector<String> { "details 3001", "cues 3001", "details 3002", "cues 3001", "cues 3002" },
           "the details go first, then the read starts over");
    const auto decks = service.decks();
    expect(decks.size() == 2 && std::all_of(decks.begin(), decks.end(), [](const auto& d) {
               return d.track.state == "ok" && d.track.cueState == "done" && d.track.cues && d.track.cues->source == "ext";
           }),
           "and both decks get their details and their cues");
}

// listen only (or TRACK DETAILS off): no cue job runs with the number StruKture gave up, queued or still to come; joining
// again reads them with the number it holds then
void testCueJobsStopWhenStruktureStopsAsking() {
    using namespace djlink::db;
    ProDjLinkService service;
    bool switchNow = false;
    joinForCues(service, [&service, &switchNow](const TrackRequest& request, TrackMetadata&) {
        if (switchNow && request.rekordboxId == 4002) {
            // the operator switches DECK SYNC to listening only while this track's details are read
            auto listen = service.config();
            listen.join = false;
            service.configure(listen);
        }
        return true;
    });
    std::vector<int> numbers;
    service.setCueFetcherForTest([&numbers](const TrackRequest& request, uint8_t, CueList& out, String&, const std::function<bool()>&) {
        numbers.push_back(request.ourDevice);
        out.askedTiers = kCueTierExt;
        out.source = "ext";
        out.hotMax = 8;
        return true;
    });
    switchNow = true;
    // two tracks load at once, on players 2 and 3
    loadOn(service, 4001, 10000.0, 0x00, 2, false);
    loadOn(service, 4002, 10000.0, 0x00, 3, false);
    service.tickForTest(10001.0);
    expect(!service.status().joined, "listening only");
    expect(numbers.empty(), "no cue read goes out once StruKture only listens, queued or still to come");
    auto decks = service.decks();
    expect(decks.size() == 2 && std::all_of(decks.begin(), decks.end(), [](const auto& d) {
               return d.track.state == "ok" && d.track.cueState.isEmpty();
           }),
           "both decks keep their details; their cues are not asked");

    switchNow = false;
    auto join = service.config();
    join.join = true;
    service.configure(join);
    for (double t = 10100.0; t < 10100.0 + 13 * 300.0; t += 300.0) service.tickForTest(t);
    const int ours = service.status().ourDevice;
    expect(service.status().joined && ours >= 1, "joined again");
    expect(numbers.size() == 2 && std::all_of(numbers.begin(), numbers.end(), [ours](int n) { return n == ours; }),
           "the cues are read once StruKture has joined again, with the number it holds now");
    decks = service.decks();
    expect(std::all_of(decks.begin(), decks.end(), [](const auto& d) { return d.track.cueState == "done" && d.track.cues; }),
           "and both decks have them");
}
} // namespace

/** DECK FADERS [0.59.11]: the mixer's packets are captured — the last of each kind and the offsets that moved — a player's
 *  own status is not; a reset starts the capture again */
void testMixerPacketCapture() {
    ProDjLinkService service;
    auto mixer = djHeader(0x39, 0x40, "DJM-V10", 0x0b);
    mixer[0x30] = 10;
    expect(!service.injectPacketForTest(mixer.data(), mixer.size(), djlink::kBeatPort, "192.168.1.30", 10.0), "a type DECK SYNC does not read is still not read");
    mixer[0x30] = 90;                                                // a channel fader moved
    mixer[0x31] = 7;
    service.injectPacketForTest(mixer.data(), mixer.size(), djlink::kBeatPort, "192.168.1.30", 20.0);
    const auto onAir = makeOnAir({ 1, 0, 0, 0 });
    expect(service.injectPacketForTest(onAir.data(), onAir.size(), djlink::kBeatPort, "192.168.1.30", 30.0), "the on-air flags are read as before");
    auto list = service.otherPackets();
    expect(list.size() == 2, "the mixer's two kinds of packet are kept");
    const auto it = std::find_if(list.begin(), list.end(), [](const ProDjLinkService::OtherPacket& p) { return p.type == 0x39; });
    expect(it != list.end() && it->name == "DJM-V10" && it->port == djlink::kBeatPort && it->count == 2 && it->ip == "192.168.1.30",
           "kept by port, type and sender, with its name and count");
    expect(it->last[0x30] == 90 && it->first[0x30] == 10 && it->changed == std::vector<int> { 0x30, 0x31 }, "the bytes that moved since the first");
    service.otherPackets(true);
    expect(service.otherPackets().empty(), "a reset starts the capture again");
}

int main() {
   #ifdef SIGPIPE
    std::signal(SIGPIPE, SIG_IGN);   // as Main.cpp: a write to a player that hung up fails, it does not end the program
   #endif
    testMixerPacketCapture();
    testPacketBuilders();
    testLiveSockets();
    testStatusAndPositionPackets();
    testDbserverMessages();
    testDbserverSession();
    testPhrasesAndPath();
    testCueParsers();
    testDbserverCues();
    testDbserverCuesGiveWay();
    testNfsFetch();
    testFileSaver();
    testJoinAndYield();
    testDeckClockAndMetadata();
    testPositionJumps();
    testPositionMotion();
    testRetryAndPrune();
    testCueTierMemory();
    testCuePlayerAnswersNothing();
    testCueReadFailureAndNoList();
    testCueReadGivesWay();
    testCueJobsStopWhenStruktureStopsAsking();

    constexpr uint8_t header[] {
        0x51, 0x73, 0x70, 0x74, 0x31, 0x57, 0x6d, 0x4a, 0x4f, 0x4c
    };

    std::vector<uint8_t> announcement(54, 0);
    std::copy(std::begin(header), std::end(header), announcement.begin());
    announcement[0x0a] = 0x06;
    std::memcpy(announcement.data() + 0x0c, "CDJ-3000", 8);
    announcement[0x24] = 2;
    announcement[0x34] = 1;
    ProDjLinkService::Device proDevice;
    String error;
    expect(ProDjLinkService::parseAnnouncement(announcement.data(), announcement.size(), "192.168.1.20", proDevice, error),
           "parses Pro DJ Link announcement");
    expect(proDevice.playerId == 2 && proDevice.name == "CDJ-3000", "announcement identity fields match");

    std::vector<uint8_t> statusPacket(0xff, 0);
    std::copy(std::begin(header), std::end(header), statusPacket.begin());
    statusPacket[0x0a] = 0x0a;
    statusPacket[0x21] = 2;
    putU32(statusPacket, 0x2c, 4242);
    statusPacket[0x7b] = 0x03;
    statusPacket[0x89] = 0x30;
    putU16(statusPacket, 0x92, 12800);
    putU32(statusPacket, 0xa0, 65);
    putU32(statusPacket, 0xc8, 99);
    ProDjLinkService::Frame proFrame;
    expect(ProDjLinkService::parseStatusPacket(statusPacket.data(), statusPacket.size(), proFrame, error),
           "parses Pro DJ Link status");
    expect(proFrame.playerId == 2 && proFrame.trackId == 4242 && proFrame.playing,
           "status identity and play state match");
    expect(std::abs(proFrame.bpm - 128.0) < 0.001 && std::abs(proFrame.seconds - 30.0) < 0.001,
           "status beat clock derives seconds");
    expect(proFrame.synced && proFrame.master, "status sync flags parse");
    expect(!ProDjLinkService::parseStatusPacket(statusPacket.data(), 40, proFrame, error),
           "short Pro DJ Link status is rejected");
    auto invalidStatusType = statusPacket;
    invalidStatusType[0x0a] = 0x06;
    expect(!ProDjLinkService::parseStatusPacket(invalidStatusType.data(), invalidStatusType.size(), proFrame, error),
           "non-status Pro DJ Link packet type is rejected");
    auto invalidBpmStatus = statusPacket;
    putU16(invalidBpmStatus, 0x92, 100);
    expect(!ProDjLinkService::parseStatusPacket(invalidBpmStatus.data(), invalidBpmStatus.size(), proFrame, error),
           "out-of-range Pro DJ Link BPM is rejected");

    ProDjLinkService proService;
    expect(proService.injectPacketForTest(announcement.data(), announcement.size(), 50000, "192.168.1.20", 1000.0),
           "announcement fixture enters runtime");
    expect(proService.injectPacketForTest(statusPacket.data(), statusPacket.size(), 50002, "192.168.1.20", 1010.0),
           "status fixture enters runtime");
    expect(proService.status().devices.size() == 1 && proService.latestFrame(2).has_value(),
           "Pro DJ Link runtime exposes device and frame");

    const auto discovery = makeStageDiscovery("DISCOVERER_HOWDY_");
    StageLinqService::Device stageDevice;
    bool leaving = false;
    expect(StageLinqService::parseDiscoveryPacket(discovery.data(), discovery.size(), "192.168.1.30", stageDevice, leaving, error),
           "parses StageLinQ discovery");
    expect(!leaving && stageDevice.name == "prime4" && stageDevice.softwareName == "EngineOS",
           "StageLinQ discovery fields match");

    const auto exitPacket = makeStageDiscovery("DISCOVERER_EXIT_");
    expect(StageLinqService::parseDiscoveryPacket(exitPacket.data(), exitPacket.size(), "192.168.1.30", stageDevice, leaving, error)
           && leaving, "parses StageLinQ departure");

    const auto beatPacket = makeBeatInfo(65.0, 400.0, 128.0, 6865523.5);
    std::vector<StageLinqService::DeckFrame> stageFrames;
    expect(StageLinqService::parseBeatInfoPacket(beatPacket.data(), beatPacket.size(), stageFrames, error),
           "parses StageLinQ BeatInfo");
    expect(stageFrames.size() == 1 && stageFrames[0].deckIndex == 1, "BeatInfo deck count matches");
    expect(std::abs(stageFrames[0].seconds - 30.0) < 0.001 && stageFrames[0].playing,
           "BeatInfo beat clock derives seconds");

    auto invalidBeat = makeBeatInfo(65.0, 400.0, std::numeric_limits<double>::quiet_NaN(), 0.0);
    expect(!StageLinqService::parseBeatInfoPacket(invalidBeat.data(), invalidBeat.size(), stageFrames, error),
           "non-finite StageLinQ values are rejected");
    invalidBeat = beatPacket;
    putU32(invalidBeat, 16, 1000);
    expect(!StageLinqService::parseBeatInfoPacket(invalidBeat.data(), invalidBeat.size(), stageFrames, error),
           "oversized StageLinQ record count is rejected");
    invalidBeat = makeBeatInfo(1.0e12, 1.0e12, 128.0, 0.0);
    expect(!StageLinqService::parseBeatInfoPacket(invalidBeat.data(), invalidBeat.size(), stageFrames, error),
           "out-of-range StageLinQ beat values are rejected");

    StageLinqService stageService;
    expect(stageService.injectDiscoveryForTest(discovery.data(), discovery.size(), "192.168.1.30", 2000.0),
           "StageLinQ discovery fixture enters runtime");
    expect(stageService.injectBeatInfoForTest(beatPacket.data(), beatPacket.size(), 2010.0),
           "StageLinQ BeatInfo fixture enters runtime");
    expect(stageService.status().devices.size() == 1 && stageService.latestFrame(1).has_value(),
           "StageLinQ runtime exposes device and frame");

    for (int index = 0; index < 15; ++index) {
        auto additional = discovery;
        additional[4] = static_cast<uint8_t>(40 + index);
        expect(stageService.injectDiscoveryForTest(additional.data(), additional.size(), "192.168.1.31", 2100.0 + index),
               "bounded StageLinQ device fixture is accepted");
    }
    auto overflowDevice = discovery;
    overflowDevice[4] = 99;
    expect(!stageService.injectDiscoveryForTest(overflowDevice.data(), overflowDevice.size(), "192.168.1.32", 2200.0),
           "StageLinQ device flood is bounded");
    expect(stageService.status().devices.size() == 16, "StageLinQ runtime caps discovered devices");

    std::cout << "DJ protocol service tests passed\n";
    return 0;
}
