// backup/BackupPeer.h - BACKUP STRUKTURE [0.43.0]: the native peer service, the one authority on LIVE / STANDBY (I2).
// FROZEN by CORE-NATIVE: the peer builder adds private members only, inside the pimpl `State` (BackupPeer.cpp).
//
// What it does (spec 1.4): the unauthenticated discovery beacon (UDP), the pairing handshake and the session (TCP,
// JSON lines with a MAC tail), the 20 Hz heartbeat on every path, the clock, the epochs, the watch on the STANDBY and
// the takeover, the demotion and the TAKE OVER / RECLAIM handover, the file sync. It owns every transition of the
// OutputGate after construction (setBackupOn when `configure` switches BACKUP on or off, hold, release, endDmxTail) and
// every write of backup.json (BackupConfig::update). Its own sockets, never OscRouter.
//
// Threads: listener, session, dialer, peer (Priority::high, a 10 ms loop), files (Priority::low), reaper - none of them
// the message thread or an audio callback. One `std::mutex` for peer state, never held across a socket call, a file
// read, a JSON parse - or a seam: every seam below is called with no peer lock held, from the peer's own threads.

#pragma once

#include <juce_core/juce_core.h>

#include "backup/BackupConfig.h"
#include "backup/BackupTypes.h"
#include "backup/OutputGate.h"
#include "timecode/NetInterfaces.h"

#include <functional>
#include <memory>
#include <vector>

namespace strukture::backup {

/** A role change the peer made (it moved the gate first: I9 native-first). WebBridge turns it into the inbox `role`
 *  message (spec 1.6.3) - the peer never posts `role` itself. */
struct RoleChange {
    Role role = Role::off;
    Role from = Role::off;
    juce::int64 epoch = 0;
    Cause cause = Cause::boot;
    bool dmxTail = false;                  // a scheduled in-step handover: DMX stays open 11 s (D9)
    bool forced = false;                   // TAKE OVER ANYWAY
    juce::String fireFloorSong;            // a handover's fire floor (A5): openings at or before it are counted, not sent
    double fireFloorSec = 0.0;
    double atMono = 0.0;
    juce::String peerHost;                 // sanitized, authenticated only ("" with no session)
    Designation peerDesignation = Designation::main;
};

struct PeerSeams {
    std::function<double()> monoClock;                                   // seconds (backup::monoNow); tests step it
    std::function<juce::int64()> wallClock;                              // ms since 1970
    std::function<std::vector<timecode::NetInterface>()> interfaces;
    std::function<juce::String()> nonceSource;
    std::function<juce::String(const juce::String& adapterId)> networkCategory;   // net::networkCategory
    std::function<bool(const juce::String& local, const juce::String& peer, bool allowRouted)> peerRule;
    /** sampled every 100 ms; [X17] `deaf` counts only sources independent of the MAIN: DJ Link players and mixers (never
     *  the MAIN's own keep-alive) and senders at none of the MAIN's addresses; Ableton Link is never a witness */
    std::function<WitnessReading()> witness;
    std::function<std::vector<juce::String>()> showTargets;              // 1.4.11 addresses (OSC dests, DMX targets, TC out host, DJ Link iface)
    std::function<bool(const juce::String& from, const juce::String& to, const juce::String& type)> dropDatagram;   // fault injection
    std::function<juce::String(const juce::File&)> serveFile;            // the file route url (WebBridge::serveDataFile)
    /** WebBridge::postBackupInbox (1.6.3): one message object as JSON, any kind but `role` and `holds` (WebBridge composes
     *  those from onRole and the gate). A `beat` is {kind, role, epoch, watch, monoSec, artnetTc}: WebBridge adds holds
     *  and standbyAudio to every one [X1]. */
    std::function<void(const juce::String& json)> inbox;
    std::function<void(const RoleChange&)> onRole;                       // WebBridge: the inbox `role`, the title
    std::function<bool()> recentShowOutput;                              // sent show output in the last 2 s (1.4.16)
    /** WebBridge::sendDmxZeroFrames posted to the message thread, returns at once: the peer calls it at a DMX tail's end
     *  before endDmxTail(), and at once on a demotion with no tail (1.2.4) */
    std::function<void()> dmxZeroFrames;
    juce::File tempDir;                                                  // parts and staged files
    juce::StringArray beaconTargets;                                     // "" = directed broadcasts; tests "127.0.0.1:<port>"
    bool runThreads = true;                                              // false: the test drives pumpOnce()
};

class BackupPeer {
public:
    BackupPeer(OutputGate& gate, BackupConfig& config);
    ~BackupPeer();                                                       // stop("closing")
    PeerSeams seams; Limits limits;                                      // set before start()
    void setAppInfo(const juce::String& version, const juce::String& build, const juce::String& host);
    /** BACKUP on in backup.json at boot: UDP bind, TCP listen (MAIN) or dial (BACKUP), threads, role `boot`. A port that
     *  fails (false, `error`) is said in the status and tried again every 5 s; the boot decision runs all the same */
    bool start(juce::String& error);
    /** < 50 ms, idempotent. "quit": LIVE with an armed peer -> every path held first, then bye (the STANDBY takes over at
     *  once), byeArmed; LIVE with no armed peer -> nothing held, so the Resolume worker restores Arena as in 0.42.0 [X15];
     *  then running:false and lastRole queued (WebBridge calls BackupConfig::flushForQuit after) */
    void stop(const juce::String& byeReason);
    /** 1.6.1 backupConfigure: starts or stops the service itself when `enabled` changes; the first switch-on listens 3 s
     *  for a MAIN's beacon before it fixes the designation [X19] (role `listen`: the page keeps its role); `pageSending`
     *  beside enabled:true is the page's word that its own show output sounds (music, Web MIDI, page LTC) [6] */
    juce::var configure(const juce::var& patch);
    juce::var newToken();
    juce::var setToken(const juce::String& text);
    juce::var takeOver(const juce::var& args);                           // {force}
    /** strukture_backup_out (1.6.2), as the page sent it plus `rxMono` (native receipt, s) on every message and `hid`
     *  (the WebView is hidden after a js-error or a boot timeout) on `push`. Every `push` carries the page's show
     *  {id, name, path, rev} (id "" with no show open) [X2]; a `versions` message is a new page: the show reads "" until
     *  its first push (a LIVE page that reloads mid-show -> hb.show "" -> the show-lost takeover). */
    void pageMessage(const juce::var& msg);
    /** BackupStatus (1.6.5). WebBridge replaces `events` / `eventSeq` / `eventsDropped` with the inbox ring (one seq space
     *  for the inbox and the poll) and fills `muteAvailable`, `muted`, `windowSpeed`, `held.midi`; the peer may keep its
     *  own event ring for its tests. */
    juce::var status(juce::int64 sinceEventSeq) const;
    juce::var interfaces() const;
    double clockNow() const;
    Role role() const;                                                   // the title prefix, the quit guard
    bool peerArmed() const;
    juce::String peerHost() const;                                       // sanitized, authenticated only
    void pumpOnce(double nowMono);                                       // tests (runThreads == false)
    void simulateDeath();                                                // tests: every socket closed, no bye, threads stopped
private:
    struct State; std::unique_ptr<State> st;
};

} // namespace strukture::backup
