// backup/BackupLiveness.h - BACKUP STRUKTURE [0.43.0]: the pure decisions: stepWatch (the watch on the STANDBY, 1.4.9),
// witnessVeto (1.4.10), decideBoot (1.4.16), ArmClock (1.4.12), the handover fallback (1.4.15 step 7). No sockets, no
// threads, no clocks of their own: every time is a native monotonic receipt time (s) the peer passes in. Table-tested in
// tests/test_backup_liveness.cpp; scripts/tests/test_backup_fake.py holds a reference of the same rules.

#pragma once

#include <juce_core/juce_core.h>

#include "backup/BackupTypes.h"

#include <map>
#include <utility>
#include <vector>

namespace strukture::backup {

// ---- the watch (1.4.9) --------------------------------------------------------------------------------------------------

/** the LIVE peer's last valid heartbeat, as the watch reads it */
struct PeerBeat {
    bool have = false;
    double rxAt = -1.0e9;          // its receipt (mono s)
    juce::String show;             // hb.show ("" with no show open)
    double pageAgeMs = 0.0;        // hb.pg.age at its send
    juce::String busy;             // hb.pg.bz
    double busyMs = 0.0;           // hb.pg.bzs at its send
    bool playing = false;          // hb.tp.pl or hb.pg.pl
    bool streaming = false;        // hb.pg.str
    int sn = -1;                   // hb.sn: -1 null, 0, 1
};

struct WatchInput {
    double now = 0.0;
    double lastLiveAt = -1.0e9;    // the newest datagram new in the window, any path, from the peer saying LIVE at e >= known
    double lastTcpAt = -1.0e9;     // the newest authenticated TCP line
    double stallFloor = -1.0e9;    // guard 1: the quiet clock restarts after this computer's own stall
    double sessionAt = -1.0e9;     // the session started (guard 5)
    double armedAt = -1.0e9;       // armed since (guard 5)
    bool armed = false;
    bool peerWasLive = false;      // the peer was heard LIVE at least once this session
    PeerBeat hb;
    Veto veto = Veto::none;        // witnessVeto now: it applies to the quiet cause only
};

/** what stepWatch keeps from one step to the next (a fresh one on every role change) */
struct WatchMemory {
    double showLostAt = -1.0;      // the first fresh heartbeat with no show (-1: the show is there)
    double lastPlayingAt = -1.0e9; // the newest heartbeat that said playing with a show open
    double linkDownAt = -1.0;      // sn:0 since (-1: not)
    bool snSeenTrueWhileArmed = false;
    bool latched = false;          // due once: nothing reverts by itself (guard 3)
    Watch last = Watch::none;
    double lastQuietMs = 0.0;
};

struct WatchResult {
    Watch watch = Watch::none;
    Cause cause = Cause::quiet;    // quiet | page | showLost | link
    double quietMs = 0.0;
    double limitMs = 3000.0;
    Veto veto = Veto::none;        // the veto that holds a vetoed watch
    bool due = false;              // take over now
    bool back = false;             // a valid heartbeat ended a late / quiet stretch (event peer-back)
    double backAfterMs = 0.0;
};

/** one step of the STANDBY's watch: the four causes (quiet, page stall, show lost, link), the table of 1.4.9 and its
 *  guards (busy grace with X8's bzs + pageAge, the one-way latch, start grace, the arming gate; the self-stall floor is
 *  the caller's, guard 1) */
WatchResult stepWatch(const WatchInput& in, WatchMemory& mem, const Limits& L);

/** guard 1: the loop woke more than selfStallMs after its last pass (lastPass <= 0: the first pass) */
inline bool selfStalled(double lastPass, double now, const Limits& L) {
    return lastPass > 0.0 && (now - lastPass) * 1000.0 > L.selfStallMs;
}

// ---- witness vetoes (1.4.10): the quiet cause only ---------------------------------------------------------------------

struct VetoInput {
    double now = 0.0;
    double quietBeganAt = 0.0;                          // the watch's floor: the LIVE computer was last heard then
    std::vector<WitnessSource> heard;                   // every source this computer hears, newest packet each
    std::vector<juce::String> peerAddresses;            // every address of the LIVE computer (advertised and seen)
    double peerUnknownSessionAt = -1.0e9;               // a datagram from a peer address whose session is not ours
    std::vector<std::pair<juce::String, juce::String>> pathAdapters;   // (IPv4, name) that carried a path in the last 60 s
    std::vector<timecode::NetInterface> adaptersUp;     // the adapters up now
    std::map<juce::String, juce::String> categoryNow;   // path adapter IPv4 -> "public" | "private" | "domain" | ""
    std::map<juce::String, juce::String> categoryAtArm; // the same when this computer armed
};
/** main-heard, then adapter-down, public, deaf [X17: only witnesses independent of the MAIN count for deaf - never its
 *  beacon or anything from one of its addresses]; Veto::none when none holds */
Veto witnessVeto(const VetoInput& in, const Limits& L);
/** the sentence of a veto (LOG / chip / SHOW CHECK words live on the page; this is the test's and the doc's name) */
const char* vetoCode(Veto v);

// ---- paths (1.4.1, D6) --------------------------------------------------------------------------------------------------

/** one path: this computer's adapter (its IPv4; "" = the system routes it) and the peer's address it sends to */
struct PathPlan { juce::String local, name, adapterId, peer; };
/** [9] every (path adapter, peer address) pair in one subnet - two adapters or two addresses in one subnet are two
 *  paths; [16] the session's TCP address that no adapter's subnet holds is a path routed by the system ("127.0.0.1"
 *  for the fake on this computer) */
std::vector<PathPlan> planPaths(const std::vector<timecode::NetInterface>& adapters, const juce::StringArray& peerAddresses,
                                const juce::String& tcpAddress);

// ---- the boot decision (1.4.16) -----------------------------------------------------------------------------------------

struct BootInput {
    Designation self = Designation::main;
    bool windowOver = false;                 // bootWindowMs passed with nothing below heard
    bool heardLive = false;                  // an authenticated peer LIVE (a heartbeat r:live, a role or takeover line)
    juce::int64 heardLiveEpoch = 0;
    bool heardBeaconLive = false;            // the paired peer's beacon says role:"live" (veto direction only, I8)
    bool heardOther = false;                 // an authenticated peer STANDBY / BOOT / AMBIGUOUS
    // backup.json as it was loaded
    juce::String lastExit = "first";         // first | clean | unclean | unclean-live
    Role lastRole = Role::off;
    bool byeArmed = false, peerArmedAtLastBeat = false;
    juce::int64 epoch = 0;                   // stored (the highest heard or held)
    bool liveInTerm = false;                 // [R3-N5] backup.json liveEpoch == epoch: this MAIN ran the show in its stored term
    bool anyPathPublic = false;              // [N-C] never a hold of its own: the why of an AMBIGUOUS one ("public")
};
struct BootDecision {
    bool decided = false;
    Role role = Role::boot;                  // live | standby | ambiguous
    juce::int64 epoch = 0;                   // live: the epoch to hold; standby: the epoch known
    juce::String why;                        // "live: ..." | "standby: ..." | "ambiguous: <code>" (status bootDecision)
};
/** every row of 1.4.16. With windowOver false only what was heard decides (the same rows resolve AMBIGUOUS) */
BootDecision decideBoot(const BootInput& in);

// ---- arming (1.4.12, guard 4) -------------------------------------------------------------------------------------------

class ArmClock {
public:
    /** one step: IN SYNC now or not. Arms after armMs of IN SYNC without a break; true on the step that arms. A break
     *  after arming does not disarm (revision lag warns, Q12) */
    bool step(bool inSync, double now, const Limits& L);
    /** a show change, a version refusal, BACKUP off, a new token, a role change: armed no more, the clock starts over */
    void disarm(const juce::String& why);
    bool armed() const { return isArmed; }
    double armedAt() const { return armedSince; }
    double inSyncSince() const { return syncSince; }
    double inSyncForMs(double now) const { return syncSince < 0.0 ? 0.0 : (now - syncSince) * 1000.0; }
    juce::String whyNot() const { return isArmed ? juce::String() : why; }
    void setWhyNot(const juce::String& w) { why = w; }

private:
    bool isArmed = false;
    double armedSince = -1.0e9, syncSince = -1.0;
    juce::String why = "never-live";
};

// ---- the handover fallback (1.4.15 step 7) ------------------------------------------------------------------------------

/** the old LIVE computer demoted at T_Y and has not heard the new one LIVE at e' by T_Y + verifyAfterMs: it takes back */
inline bool handoverFallbackDue(double demotedAt, double now, bool heardNewLive, const Limits& L) {
    return ! heardNewLive && demotedAt > 0.0 && (now - demotedAt) * 1000.0 >= L.verifyAfterMs;
}

} // namespace strukture::backup
