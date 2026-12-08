#pragma once

// The players' file server: every Link-capable player shares the media in its slots over NFS version 2 on UDP, so a
// track's audio file can be copied off the USB stick or SD card a deck is playing from (DECK HISTORY › SAVE). Clean-room
// from the ONC RPC (RFC 5531), MOUNT and NFS version 2 (RFC 1094) specifications and the public notes on the players'
// quirks: the media mount at "/B/" (SD) and "/C/" (USB), every path element is sent as UTF-16 little endian, a lookup
// takes one element at a time, and reads stay small (2 kB) so a reply is never split into IP fragments.

#include <juce_core/juce_core.h>

#include <atomic>
#include <cstdint>
#include <functional>
#include <vector>

namespace strukture::timecode::djlink::nfs {

constexpr int kPortmapPort = 111;
constexpr uint32_t kPortmapProgram = 100000;
constexpr uint32_t kMountProgram = 100005;
constexpr uint32_t kNfsProgram = 100003;
constexpr int kHandleBytes = 32;

/** The mount path of a player's media slot: 2 SD → "/B/", 3 USB → "/C/"; empty for a slot with no file server. */
juce::String mountPathForSlot(int slot);

/** XDR: big-endian words, opaque data padded to four bytes. */
struct Xdr {
    std::vector<uint8_t> bytes;
    void u32(uint32_t value);
    void opaque(const std::vector<uint8_t>& data, bool withLength = true);
};
/** A path element (or the mount path) as the players want it: UTF-16 little endian, no terminator. */
std::vector<uint8_t> utf16le(const juce::String& text);

/** An ONC RPC call message (AUTH_NONE) around `args`. */
std::vector<uint8_t> rpcCall(uint32_t xid, uint32_t program, uint32_t version, uint32_t procedure, const std::vector<uint8_t>& args);
/** A reply's results: 1 the accepted, successful reply to `xid` (results filled); 0 not the reply to `xid`; -1 refused or failed (error says why). */
int rpcResults(const uint8_t* data, size_t size, uint32_t xid, std::vector<uint8_t>& results, juce::String& error);

struct Options {
    int portmapPort = kPortmapPort;
    /** bytes a read asks for */
    int readSize = 2048;
    /** the first wait before a call is sent again; it doubles each time */
    int retransmitMs = 250;
    int attempts = 6;
};

/** Called as the file arrives; returning false stops the copy. */
using Progress = std::function<bool(juce::int64 done, juce::int64 total)>;

/**
 * Blocking: copy `filePath` ("/Contents/Artist/track.mp3") from the media mounted at `mountPath` on the player at
 * `playerIp` into `destination` (written as it arrives, removed if the copy fails or is stopped). Call from a worker thread.
 */
bool fetchFile(const juce::String& playerIp, const juce::String& mountPath, const juce::String& filePath, const juce::File& destination,
               const Progress& progress, juce::String& error, const Options& options = {});

} // namespace strukture::timecode::djlink::nfs
