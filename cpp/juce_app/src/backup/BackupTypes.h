// backup/BackupTypes.h - BACKUP STRUKTURE [0.43.0]: the constants, the enums and their wire names, the limits and the
// epoch arithmetic every BACKUP piece shares (the native peer, the gate, backup.json, WebBridge). Pure: juce_core only.
//
// Words (D1): each computer is designated MAIN or BACKUP (fixed, per computer); at run time each is LIVE or STANDBY.

#pragma once

#include <juce_core/juce_core.h>

#include "timecode/NetInterfaces.h"

#include <chrono>
#include <cstdint>
#include <map>
#include <vector>

namespace strukture::backup {

inline constexpr int kProtocol = 1;
inline constexpr const char* kDomain = "strukture-backup-1";          // every HMAC message starts "strukture-backup-1|"
inline constexpr int kDefaultTcpPort = 47950;
inline constexpr int kDefaultUdpPort = 47959;

enum class Designation : uint8_t { main, backup };
/** listen: [X19] a first switch-on listening 3 s for a MAIN's beacon with its outputs as they are (the page keeps its role) */
enum class Role : uint8_t { off, boot, ambiguous, standby, live, listen };
enum class Watch : uint8_t { none, ok, late, quiet, due, vetoed, unarmed, handover };
enum class Veto : uint8_t { none, mainHeard, deaf, adapterDown, publicNet };
enum class Cause : uint8_t { boot, enable, quiet, page, showLost, link, bye, forced, handover, handoverFailed, fenced, twoLive, off };
enum class StandbyAudio : uint8_t { silent, live };
enum class Compat : uint8_t { unknown, same, warn, refused };

struct PageVersions { int sch = 0, anv = 0; juce::String ev, lf; bool known = false; };
struct Versions { int proto = kProtocol; juce::String ver, build; PageVersions page; };

struct Limits {                                     // every time in ms; tests shrink them
    // [45] a paired beacon (+ jitter and the 100 ms witness sample) lands inside main-heard's 2 s: when it is the only word
    // of a MAIN that is alive, the veto never lapses between two of them
    double heartbeatMs = 50, beaconUnpairedMs = 1000, beaconPairedMs = 1500, beaconJitterMs = 100;
    double okMs = 250, lateMs = 1000, quietMs = 3000, pageStallMs = 3000, busyGraceMs = 10000, showLostMs = 3000, linkDownMs = 3000;
    double selfStallMs = 500, startGraceMs = 5000, armMs = 10000, selfHealthMs = 3000, selfHealthBackMs = 2000;
    double mainHeardMs = 2000, witnessRecentMs = 3000, witnessWindowMs = 60000, showTargetWindowMs = 60000;
    double bootWindowMs = 5000, recentOutputMs = 2000;
    double handoverLeadMs = 300, ackTimeoutMs = 250, promoteAfterMs = 20, verifyAfterMs = 3000, handoverToleranceMs = 20;
    double dmxTailMs = 11000, dmxRecentMs = 5000, muteAfterHoldMs = 50, linkReturnHoldMs = 1500;
    double timePingMs = 2000, tcpSilentMs = 20000, helloDeadlineMs = 2000, proofDeadlineMs = 2000;
    double inboxFlushMs = 20, beatMs = 100, byeGapMs = 20;
    // [X18] an inbox evaluation whose completion never came (a hidden controller, a renderer crash) stops blocking the
    // next one after this; [X19] a first switch-on listens this long for a MAIN's beacon before it fixes the designation
    double inboxInFlightMs = 500, designationListenMs = 3000;
    int badProofsForLockout = 5; double lockoutWindowMs = 60000, lockoutMs = 60000; int pendingPerAddress = 2, pendingTotal = 16;
    int replayWindow = 128; size_t maxDatagram = 1400, maxPreAuthLine = 65536, maxLine = 4u << 20, partChars = 48u << 10, chunkBytes = 48u << 10;
    double filePlayingBps = 8.0 * 1048576, fileStoppedBps = 32.0 * 1048576; size_t maxQueuedBytes = 24u << 20; int eventRing = 1000;
    size_t streamLowWater = 4u << 20;              // [42] more parts go to the session while its part stream holds less
    // [N-E] a path that never delivered this long after it was planned (a cross pair of two link-local networks) is
    // unused: never shown, sent one heartbeat this often to find out whether it carries now
    double pathUnusedMs = 10000, pathProbeMs = 30000;
};

// ---- epochs (spec 1.4.8): the term's holder by parity, MAIN odd, BACKUP even ------------------------------------------

inline juce::int64 termOf(juce::int64 e) { return e >> 1; }
inline Designation holderOf(juce::int64 e) { return (e & 1) ? Designation::main : Designation::backup; }
inline juce::int64 nextEpoch(juce::int64 known, Designation who) { return ((termOf(known) + 1) << 1) | (who == Designation::main ? 1 : 0); }

/** the native monotonic clock every BACKUP time is on (s): the UNREAL BRIDGE's steady clock, so a mono stamp from the
 *  OSC router, the DMX path and the peer compare directly */
inline double monoNow() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// ---- wire / status names --------------------------------------------------------------------------------------------

inline const char* toString(Designation d) { return d == Designation::backup ? "BACKUP" : "MAIN"; }
inline const char* toString(Role r) {
    switch (r) {
        case Role::off: return "off";
        case Role::boot: return "boot";
        case Role::ambiguous: return "ambiguous";
        case Role::standby: return "standby";
        case Role::live: return "live";
        case Role::listen: return "listen";
    }
    return "off";
}
inline const char* toString(Watch w) {
    switch (w) {
        case Watch::none: return "none";
        case Watch::ok: return "ok";
        case Watch::late: return "late";
        case Watch::quiet: return "quiet";
        case Watch::due: return "due";
        case Watch::vetoed: return "vetoed";
        case Watch::unarmed: return "unarmed";
        case Watch::handover: return "handover";
    }
    return "none";
}
/** "" for none (the status field is '' | 'main-heard' | ...) */
inline const char* toString(Veto v) {
    switch (v) {
        case Veto::none: return "";
        case Veto::mainHeard: return "main-heard";
        case Veto::deaf: return "deaf";
        case Veto::adapterDown: return "adapter-down";
        case Veto::publicNet: return "public";
    }
    return "";
}
inline const char* toString(Cause c) {
    switch (c) {
        case Cause::boot: return "boot";
        case Cause::enable: return "enable";
        case Cause::quiet: return "quiet";
        case Cause::page: return "page";
        case Cause::showLost: return "showLost";
        case Cause::link: return "link";
        case Cause::bye: return "bye";
        case Cause::forced: return "forced";
        case Cause::handover: return "handover";
        case Cause::handoverFailed: return "handoverFailed";
        case Cause::fenced: return "fenced";
        case Cause::twoLive: return "twoLive";
        case Cause::off: return "off";
    }
    return "boot";
}
inline const char* toString(StandbyAudio a) { return a == StandbyAudio::live ? "live" : "silent"; }
inline const char* toString(Compat c) {
    switch (c) {
        case Compat::unknown: return "unknown";
        case Compat::same: return "same";
        case Compat::warn: return "warn";
        case Compat::refused: return "refused";
    }
    return "unknown";
}

inline bool parseDesignation(const juce::String& s, Designation& out) {
    if (s.equalsIgnoreCase("MAIN")) { out = Designation::main; return true; }
    if (s.equalsIgnoreCase("BACKUP")) { out = Designation::backup; return true; }
    return false;
}
inline bool parseRole(const juce::String& s, Role& out) {
    for (const auto r : { Role::off, Role::boot, Role::ambiguous, Role::standby, Role::live })
        if (s == toString(r)) { out = r; return true; }
    return false;
}
inline bool parseStandbyAudio(const juce::String& s, StandbyAudio& out) {
    if (s.equalsIgnoreCase("silent")) { out = StandbyAudio::silent; return true; }
    if (s.equalsIgnoreCase("live")) { out = StandbyAudio::live; return true; }
    return false;
}

// ---- witnesses (spec 1.4.10): what this computer hears of the show network, sampled for the peer's vetoes -------------

/** kind: "djlink" | "djlink-strukture" (a StruKture's own DJ Link keep-alive: it keeps the MAIN heard, and is never an
 *  independent witness, X17) | "artnet-tc" | "osc" | "beacon"; address: the source's IPv4; lastAtMono: monoNow() of its
 *  newest packet */
struct WitnessSource { juce::String kind; juce::String address; double lastAtMono = 0.0; };
struct WitnessReading {
    std::vector<WitnessSource> heard;                                 // every source heard, by address
    std::vector<timecode::NetInterface> adapters;                     // listNetInterfaces(), at most once a second
    std::map<juce::String, juce::String> category;                    // adapterId -> "public" | "private" | "domain" | ""
};

} // namespace strukture::backup
