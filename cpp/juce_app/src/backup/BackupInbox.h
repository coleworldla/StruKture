// backup/BackupInbox.h - BACKUP STRUKTURE [0.43.0]: native -> page delivery (spec 1.6.3), the pure part WebBridge drives.
//
// Every message the peer posts ({kind, ...}) gets a `seq` and an `atWallMs`, waits in a queue for the next
// evaluateJavascript (latest-wins inside the queue for tp / live / watch / beat; role, holds, handover kept in order and
// flushed at once; others at most every 20 ms) and sits in a ring of 1000 the backupStatus poll returns (the page dedups
// by seq, one seq space for both ways). In the ring only the newest of each latest-wins kind is kept, so beats at 10 Hz
// never push a role change out of it. An evaluation whose completion never comes stops blocking the next after 500 ms
// [X18]. JUCE drops every completion and event while the WebView is invisible; evaluateJavascript itself is not gated.

#pragma once

#include <juce_core/juce_core.h>

#include "backup/BackupTypes.h"
#include "backup/OutputGate.h"

#include <deque>
#include <mutex>
#include <vector>

namespace strukture::backup {

class BackupInbox {
public:
    struct Options { int pendingCap = 500; int ringCap = 1000; double minGapMs = 20; double inFlightTimeoutMs = 500; };
    BackupInbox();
    explicit BackupInbox(Options options);

    /** one message (an object with `kind`): stamped with seq and atWallMs, queued and kept in the ring. Any thread. */
    void post(juce::var message, juce::int64 wallMs);
    /** ms until a flush is due: -1 nothing waits, 0 now, else how long (the 20 ms gap, or an evaluation still in flight) */
    double msUntilDue(double nowMs) const;
    /** the script to evaluate now ("" when nothing is due) and its id for evaluated(): every waiting message, in order */
    juce::String take(double nowMs, double monoSec, int& evaluationId);
    /** the completion of evaluation `id` came (a late one of an evaluation that timed out changes nothing) */
    void evaluated(int evaluationId);
    /** the ring's messages after `seq` (the backupStatus poll) */
    juce::Array<juce::var> since(juce::int64 seq) const;
    juce::int64 lastSeq() const;
    juce::int64 dropped() const;
    /** the queue and the ring are emptied (BACKUP switched off); the seq keeps counting */
    void clear();

    static bool latestWins(const juce::String& kind);    // tp, live, watch, beat
    static bool urgent(const juce::String& kind);        // role, holds, handover

    // ---- the messages WebBridge composes itself
    /** {kind:"holds", osc, dmx, midi, audio, holdsSeq} - true = held; holdsSeq [35]: the gate's generation, read before
     *  the holds (the page applies only a holds state with a newer seq than the one it has) */
    static juce::var holdsMessage(const OutputGate& gate);
    /** [X1] every beat carries the holds (with their holdsSeq) and STANDBY AUDIO, so a page that reloaded (or lagged)
     *  opens or closes its holds within one beat whatever it missed */
    static void addBeatHolds(juce::var& beat, const OutputGate& gate);
    /** {kind:"role", role, epoch, cause, peerDesignation, peerHost, atMono, forced, fireFloor?:{songId, sec}} */
    static juce::var roleMessage(Role role, juce::int64 epoch, const juce::String& cause, const juce::String& peerDesignation,
                                 const juce::String& peerHost, double atMono, bool forced,
                                 const juce::String& fireFloorSong = {}, double fireFloorSec = 0.0);
    /** window.__STRUKTURE_BACKUP_IN__&&window.__STRUKTURE_BACKUP_IN__({"monoSec":...,"msgs":[...]}) */
    static juce::String script(double monoSec, const juce::Array<juce::var>& messages);

private:
    const Options opts;
    mutable std::mutex lock;
    std::vector<juce::var> waiting;
    std::deque<juce::var> ring;
    juce::int64 seq = 0, droppedCount = 0;
    bool urgentWaiting = false;
    double lastFlushMs = -1.0e9, inFlightSinceMs = 0.0;
    int inFlightId = 0, nextEvaluationId = 1;
};

} // namespace strukture::backup
