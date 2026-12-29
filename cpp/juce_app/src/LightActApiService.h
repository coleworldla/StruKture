// LightActApiService.h - LIGHTACT API: the link to the LightAct (4.18+) on this computer. It connects to LightAct's own
// JSON-RPC 2.0 API, keeps reading what LightAct has open (the project, its timelines, their sections) and sends it play,
// pause, stop and seek for one timeline, and the trigger of one section (a cue).
//
// One worker thread, one TCP connection to 127.0.0.1:9899, one JSON object a line, one question at a time. LightAct
// serves this API on 127.0.0.1 only (on the computer's other addresses the same port is its older web page server), so the
// host is not a setting. It ASKS with readMethods() and COMMANDS with controlMethods(); it can send nothing else. No topic
// of the API tells that another project was opened or a timeline renamed, so the lists are read again on a timer.
//
// A command is sent once or not at all. It goes out ahead of the next question, after the open project was asked again
// (ids belong to one project). One that got no answer, or was still waiting when the connection ended, is told in `faults`
// and forgotten: nothing is sent by a reconnect. On a STANDBY computer the hold flag stops every command here, below the
// page (OUTPUT-GATE: G5).
//
// start(), stop(), command(), drop() and snapshot() never wait for LightAct (any thread).

#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <memory>

namespace strukture {

class LightActApiService {
public:
    static constexpr int kPort = 9899;

    struct Timing {
        /** on this computer a connection is made at once; a port nobody listens on is only seen when this is over */
        int connectMs = 300;
        /** no answer for this long: `stalled` (LightAct loads a project or a big block); the question stays open */
        int silentMs = 3000;
        /** no answer for this long: the connection is given up */
        int answerMs = 30000;
        int pollMs = 1000;
        /** a cue that could not go out for this long (LightAct stood still) is not fired any more: it would jump back in the song */
        int cueMs = 500;
        /** while somebody looks at LightAct's own time (snapshot's `watch`) the timelines are asked this often ... */
        int clockMs = 250;
        /** ... until nobody looked for this long */
        int watchMs = 1500;
        /** the sections are read again this often, and at once when the project or its timelines changed */
        int sectionsMs = 5000;
        /** the wait before the next attempt: the first, doubled after each failure up to the longest */
        int retryFirstMs = 1000;
        int retryMaxMs = 15000;
    };

    LightActApiService();
    /** tests: another port and shorter times */
    LightActApiService(int port, Timing timing);
    ~LightActApiService();
    LightActApiService(const LightActApiService&) = delete;
    LightActApiService& operator=(const LightActApiService&) = delete;

    /** the link is wanted: connects, and keeps trying. Called again while it waits for its next attempt: tries now. */
    juce::var start();
    /** the connection closes and nothing is asked any more */
    juce::var stop();
    /**
     * { state: 'off' | 'connecting' | 'connected' | 'down', reason, detail, stalled, version, project: {path, name} | null,
     *   revision, timelines: [{id, name, duration}], sections: [{id, timelineId, name, start, end, cueX, cueY, cueZ}],
     *   faults: [{n, do, id, why, detail}], clock: { age, timelines: [{id, state, time}] } }
     * reason (down): 'closed' nothing listens there, 'not-api' something else answers, 'no-answer', 'lost' LightAct closed
     * the connection, 'bad-answer' LightAct's answer to a list is an error or cannot be read (detail: to what), 'missing' this LightAct lacks a
     * method (detail names it), 'refused' LightAct said no to the handshake (detail: its words).
     * `revision` goes up when the project, a timeline or a section changed; the two lists are left out while it is `known`.
     * faults: the last commands that went wrong, numbered from 1 up. why: 'refused' LightAct answered no (detail: its
     * words), 'unanswered' it was sent and the connection ended before an answer (detail: the reason), 'unsent' the
     * connection ended while it waited, 'late' a trigger that LightAct kept waiting longer than cueMs, 'dropped' drop() came first, 'project' LightAct has another project open, 'standby'
     * the hold flag went up. `clock` (only with `watch`): where each timeline stood `age` ms ago - 'playing' | 'paused' |
     * 'stopped', in seconds. Asking with `watch` is what keeps it fresh: clockMs and watchMs. A group that was to play is told as its play, whichever step went wrong.
     */
    juce::var snapshot(juce::int64 known = -1, bool watch = false) const;
    /**
     * Commands for LightAct, one group, sent in order: steps [{ do: 'play' | 'pause' | 'stop' | 'seek', id, time?, rate? }]
     * for a timeline, { do: 'trigger', id } for a section (LightAct jumps to its start and plays), the ids of the project
     * at `projectPath`. A step LightAct refuses ends its group. `time` is in seconds; with `rate`
     * the position runs on at that speed until the step is sent, or the next command for that timeline came. A seek still waiting is replaced by a newer one for the
     * same timeline. { ok } or { ok: false, error: 'not-connected' | 'bad-command' | 'busy' }, and held: 'standby' on a
     * STANDBY computer. Whether LightAct took it shows in `faults`.
     */
    juce::var command(const juce::String& projectPath, const juce::var& steps);
    /** What still waits, and the rest of the group being sent, does not go out any more: the row is on OSC or on timecode from now on. */
    void drop();
    /** the OutputGate's flag: while it is up no command is taken or sent */
    void setHoldFlag(const std::atomic<bool>* flag);
    void shutdown();

    /** every method this service can send: what it asks with, and what it commands with */
    static const juce::StringArray& readMethods();
    static const juce::StringArray& controlMethods();

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace strukture
