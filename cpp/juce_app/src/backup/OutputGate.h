// backup/OutputGate.h - BACKUP STRUKTURE [0.43.0]: the one native gate every output path of a STANDBY computer is held
// at (spec 1.2). Five holds: G1 OSC (OscRouter::send / sendBundle), G2 Art-Net DMX (WebBridge::artnetDmx), G3 MTC and
// Art-Net timecode / trigger (TimecodeEngineManager), G4 the native LTC out (NativeLtcOutput::renderBlock), G5 the two-way
// roles (DJ Link, StageLinQ, Ableton Link LEAD, Resolume LIVE, the UNREAL and NOTCH bridges, jobs that write to other
// programs). Each gated file carries the literal comment "OUTPUT-GATE: G<n>" at its hook (tests/backup_egress_files.txt).
//
// Reads are one relaxed atomic load (any thread, the audio callback too); transitions come from the peer thread, or from
// WebBridge on the message thread at construction. A transition never blocks and runs its listeners on the thread that
// made it, never under a lock. A computer that never switched BACKUP on builds the gate open and nothing ever moves it.
//
// Only juce_core and the standard library: OscRouter.h, TimecodeEngineManager.h and NativeLtcOutput.h include it in
// their ctest targets without the GUI modules.

#pragma once

#include <juce_core/juce_core.h>

#include "backup/BackupTypes.h"

#include <array>
#include <atomic>
#include <functional>
#include <map>
#include <mutex>
#include <tuple>
#include <utility>
#include <vector>

namespace strukture::backup {

enum class OutPath : int { osc = 0, dmx, timecode, ltcNative, roles, count };   // G1 G2 G3 G4 G5

class OutputGate {
public:
    explicit OutputGate(bool heldAtBoot);              // every path held from construction when true (BACKUP on, I1)

    // ---- reads: any thread incl. the audio callback; one relaxed atomic load each
    bool backupOn() const noexcept { return on.load(std::memory_order_relaxed); }
    bool held() const noexcept { return isHeld.load(std::memory_order_relaxed); }   // the role hold (boot, ambiguous, standby)
    bool holds(OutPath p) const noexcept { return pathHeld[index(p)].load(std::memory_order_relaxed); }
    /** the pointer a service keeps (the talk holds, the LTC out, the Resolume worker) */
    const std::atomic<bool>* flag(OutPath p) const noexcept { return &pathHeld[index(p)]; }
    bool inDmxTail() const noexcept { return tail.load(std::memory_order_relaxed); }
    /** STANDBY AUDIO LIVE (a hardware A/B switch picks one computer): the native LTC and the page's audio stay open while held */
    bool standbyAudioLive() const noexcept { return audioLive.load(std::memory_order_relaxed); }
    /** one more held send on a path (refused two-way calls count under OutPath::roles as `refused`); never logged */
    void countHeld(OutPath p, int n = 1) const noexcept {
        counters[p == OutPath::roles ? kRefused : index(p)].fetch_add(n, std::memory_order_relaxed);
    }
    struct Counts { juce::int64 osc = 0, dmx = 0, timecode = 0, ltcBlocks = 0, refused = 0; double heldSinceMono = 0; };
    Counts counts() const noexcept;                    // reset at every release
    /** +1 at every transition, after its holds are stored: read before the holds, it never names newer holds than they
     *  are (the page's holdsSeq, [35]) */
    juce::int64 generation() const noexcept { return gen.load(std::memory_order_acquire); }

    // ---- transitions: the peer thread, or WebBridge on the message thread (construction); never blocks, no lock held
    /** off: release() and the gate stays open; audio LIVE: ltcNative open while held */
    void setBackupOn(bool on, StandbyAudio audio);
    /** every path held at once; dmxTail: dmx stays open until endDmxTail() (a scheduled handover's 11 s, D9). Held
     *  already: only a tail that ends here (dmxTail false) is a transition. */
    void hold(double nowMono, bool dmxTail);
    /** every path open, the tail cleared, the counters reset */
    void release(double nowMono);
    /** dmx held now (the peer thread, at the tail's end, after posting the zero frame) */
    void endDmxTail();

    using Listener = std::function<void(bool held, juce::int64 generation)>;
    int addListener(Listener fn);
    void removeListener(int id);

    /** {on, held, holds:{osc,dmx,timecode,ltcNative,roles}, counts:{osc,dmx,timecode,ltcBlocks,refused,heldSinceMono}, tail,
     *  standbyAudio, generation} */
    juce::var toVar() const;
    /** the page's four holds {osc, dmx, midi, audio} (true = held): osc and dmx as the gate holds them (dmx false during a
     *  tail), midi while held at all, audio while held unless STANDBY AUDIO is LIVE - what the inbox `holds` message, every
     *  `beat` [X1] and the boot user script carry */
    juce::var pageHolds() const;

private:
    static constexpr size_t kRefused = static_cast<size_t>(OutPath::count);
    static constexpr size_t index(OutPath p) noexcept { return static_cast<size_t>(p); }
    void notify();

    std::atomic<bool> on { false }, isHeld { false }, tail { false }, audioLive { false };
    std::array<std::atomic<bool>, static_cast<size_t>(OutPath::count)> pathHeld {};
    mutable std::array<std::atomic<juce::int64>, static_cast<size_t>(OutPath::count) + 1> counters {};   // + refused
    std::atomic<double> heldSince { 0.0 };
    std::atomic<juce::int64> gen { 0 };
    /** transitions from two threads (the peer's, the message thread's) are serialised here; listeners run after it */
    std::mutex transitionLock;
    std::mutex listenerLock;
    std::vector<std::pair<int, Listener>> listeners;
    int nextId = 1;
};

/** The targets a DMX zero frame clears (WebBridge member `dmxRecent`): written by artnetDmx on the message thread, read by
 *  the zero frame there and by the peer's show adapters (spec 1.4.11) - so it keeps its own small lock. */
class DmxRecent {
public:
    void note(const juce::String& host, int port, int universe, double nowMono);
    /** the targets written within the window, then every entry cleared */
    std::vector<std::tuple<juce::String, int, int>> take(double nowMono, double windowMs);
    /** the hosts written within the window (the show adapters, 1.4.11) */
    std::vector<juce::String> hosts(double nowMono, double windowMs) const;
    /** a write within the window (the "sent show output in the last 2 s" seam, 1.4.16) */
    bool any(double nowMono, double windowMs) const;

private:
    mutable std::mutex lock;
    std::map<std::tuple<juce::String, int, int>, double> targets;    // (host, port, universe) -> last write (mono s)
};

} // namespace strukture::backup
