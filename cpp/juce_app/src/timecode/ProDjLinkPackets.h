#pragma once

// Pro DJ Link packet layouts, built from the public DJ Link Ecosystem Analysis
// (Deep Symmetry, https://djl-analysis.deepsymmetry.org/): "Mixer and CDJ Startup",
// "Detailed Device Status", "BPM, Beats, and Position" and "Mixer Integration".
// Pure functions only — no sockets — so every byte is covered by fixture tests.

#include <juce_core/juce_core.h>

#include <array>
#include <cstdint>
#include <vector>

namespace strukture::timecode::djlink {

constexpr int kAnnouncePort = 50000;
constexpr int kBeatPort = 50001;
constexpr int kStatusPort = 50002;
/** TCP port a player answers "which port is your database server on" */
constexpr int kDbQueryPort = 12523;

constexpr std::array<uint8_t, 10> kMagic { 0x51, 0x73, 0x70, 0x74, 0x31, 0x57, 0x6d, 0x4a, 0x4f, 0x4c };

bool hasMagic(const uint8_t* data, size_t size);
uint16_t readU16(const uint8_t* data);
uint32_t readU32(const uint8_t* data);
juce::String ipToString(const std::array<uint8_t, 4>& ip);
bool ipFromString(const juce::String& text, std::array<uint8_t, 4>& ip);

/** Who StruKture is on the DJ Link network. */
struct LocalIdentity {
    juce::String name = "StruKture";
    std::array<uint8_t, 6> mac {};
    std::array<uint8_t, 4> ip {};
};

// ---- port 50000: startup and keep-alive (CDJ-3000 compatible templates, so a CDJ-3000 on 5 or 6 is undisturbed)

std::vector<uint8_t> buildInitialAnnouncement(const LocalIdentity& self);
std::vector<uint8_t> buildClaimStage1(const LocalIdentity& self, uint8_t counter);
std::vector<uint8_t> buildClaimStage2(const LocalIdentity& self, uint8_t device, uint8_t counter, bool autoAssign);
std::vector<uint8_t> buildClaimFinal(const LocalIdentity& self, uint8_t device, uint8_t counter);
std::vector<uint8_t> buildKeepAlive(const LocalIdentity& self, uint8_t device, uint8_t peers);

enum class AnnounceKind { initial, claimStage1, claimStage2, claimFinal, keepAlive, conflict, assignFinished, other };

struct Announce {
    AnnounceKind kind = AnnounceKind::other;
    juce::String name;
    /** the device number the packet speaks for (0 when the kind carries none) */
    int device = 0;
    /** keep-alive byte 34: 01 player, 02 mixer, 03 rekordbox / a computer */
    int deviceType = 0;
    int peers = 0;
    std::array<uint8_t, 4> ip {};
    std::array<uint8_t, 6> mac {};
    bool hasIp = false;
};

bool parseAnnounce(const uint8_t* data, size_t size, Announce& out, juce::String& error);

// ---- port 50002: CDJ status (type 0a) and mixer status (type 29)

struct CdjStatus {
    int device = 0;
    juce::String name;
    int activity = 0;
    /** D_r · S_r · T_r: the player, slot and kind of media the loaded track came from */
    int sourcePlayer = 0;
    int slot = 0;
    int trackType = 0;
    uint32_t rekordboxId = 0;
    int trackNumber = 0;
    /** P_1 */
    int playState = 0;
    juce::String firmware;
    uint8_t flags = 0;
    bool playing = false;
    bool master = false;
    bool synced = false;
    bool onAir = false;
    /** effective pitch as a factor (1.0 = 0 %) */
    double pitch = 1.0;
    /** the track's own tempo (0 = unknown) */
    double trackBpm = 0.0;
    /** beat number in the track, 1-based; 0 = none */
    uint32_t beat = 0;
    int beatInBar = 0;
    int masterHandoff = 0xff;
    uint32_t packetCounter = 0;
    /** U_l / S_l: this player's USB and SD slot state (04 empty, 00 loaded, 02/03 unmounting / opening) */
    int usbState = 0x04;
    int sdState = 0x04;
    size_t length = 0;
};

struct MixerStatus {
    int device = 0;
    juce::String name;
    bool master = false;
    double bpm = 0.0;
};

/** play-state values (P_1) during which the playhead moves */
bool playStateAdvances(int playState);
bool parseCdjStatus(const uint8_t* data, size_t size, CdjStatus& out, juce::String& error);
bool parseMixerStatus(const uint8_t* data, size_t size, MixerStatus& out, juce::String& error);

// ---- port 50001: beat (28), CDJ-3000 absolute position (0b), mixer channels on air (03)

struct BeatPacket {
    int device = 0;
    uint32_t nextBeatMs = 0;
    uint32_t nextBarMs = 0;
    double pitch = 1.0;
    double trackBpm = 0.0;
    int beatInBar = 0;
};

struct PositionPacket {
    int device = 0;
    uint32_t trackLengthSec = 0;
    uint32_t playheadMs = 0;
    /** pitch slider in percent */
    double pitchPercent = 0.0;
    /** effective tempo (0 = unknown) */
    double effectiveBpm = 0.0;
};

struct OnAirPacket {
    int device = 0;
    /** on-air flag per mixer channel 1-6 (index 0 = channel 1) */
    std::array<bool, 6> onAir {};
    int channels = 4;
};

bool parseBeatPacket(const uint8_t* data, size_t size, BeatPacket& out, juce::String& error);
bool parsePositionPacket(const uint8_t* data, size_t size, PositionPacket& out, juce::String& error);
bool parseOnAirPacket(const uint8_t* data, size_t size, OnAirPacket& out, juce::String& error);

/** packet type byte (0a) of a DJ Link packet, -1 when it is not one */
int packetType(const uint8_t* data, size_t size);

} // namespace strukture::timecode::djlink
