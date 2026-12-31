// LightActApiService.h - LIGHTACT API: the link to the LightAct (4.18+) on this computer. It connects to LightAct's own
// JSON-RPC 2.0 API, keeps reading what LightAct has open (the project, its timelines, their sections) and sends it play,
// pause, stop and seek for one timeline, and the trigger of one section (a cue).
//
// One worker thread, one TCP connection to 127.0.0.1:9899, one JSON object a line, one question at a time. LightAct
// serves this API on 127.0.0.1 only (on the computer's other addresses the same port is its older web page server), so the
// host is not a setting. It ASKS with readMethods(), COMMANDS with controlMethods() and, for SEND TO OPEN LIGHTACT only, hands
// a project over with transferMethods(); it can send nothing else. No topic
// of the API tells that another project was opened or a timeline renamed, so the lists are read again on a timer.
//
// A command is sent once or not at all. It goes out ahead of the next question, after the open project was asked again
// (ids belong to one project). One that got no answer, or was still waiting when the connection ended, is told in `faults`
// and forgotten: nothing is sent by a reconnect. On a STANDBY computer the hold flag stops every command here, below the
// page (OUTPUT-GATE: G5).
//
// Beside the commands there is one job, stopPaused(): the other songs' timelines that stand on Pause, which LightAct goes on
// drawing, get a stop each. It works by what LightAct says of them right then, and every command goes ahead of it.
//
// A transfer saves a copy of the open project beside it (never over a file), or has LightAct open another project: LightAct
// has no method for that, so a timeline of its own gets a layer whose Open Project File node does it. LightAct asks nothing
// about what was not saved in the project that was open: the caller has a copy saved first. Each step goes out once.
//
// start(), stop(), command(), stopPaused(), transfer(), drop() and snapshot() never wait for LightAct (any thread).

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
        /** stopPaused(): what LightAct said of its timelines holds for this long, then it is asked again */
        int standMs = 100;
        /** ... and what it stopped is told by the snapshot for this long */
        int toldMs = 5000;
        /** while somebody looks at LightAct's own time (snapshot's `watch`) the timelines are asked this often ... */
        int clockMs = 250;
        /** ... until nobody looked for this long */
        int watchMs = 1500;
        /** the sections are read again this often, and at once when the project or its timelines changed */
        int sectionsMs = 5000;
        /** LightAct answers this long with the old project after it was told to open another one: it did not open it */
        int ignoredMs = 30000;
        /** opening a project may take this long, a lost connection included */
        int openMs = 180000;
        /** nobody listens on LightAct's port for this long meanwhile: it is not loading, it is closed (it never hung up in 35 loads) */
        int goneMs = 20000;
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
     * { state: 'off' | 'connecting' | 'connected' | 'down', reason, detail, stalled, version, project: {path, name, file} | null,
     *   revision, timelines: [{id, name, duration}], sections: [{id, timelineId, name, start, end, cueX, cueY, cueZ}],
     *   faults: [{n, do, id, why, detail}], clock: { age, timelines: [{id, state, time}] },
     *   stopped: [{n, id}] (what stopPaused() stopped just now, numbered from 1 up; left out while there is nothing),
     *   transfer: { n, do, state: 'waiting' | 'running' | 'done' | 'failed', why, detail } (only once there was one) }
     * reason (down): 'closed' nothing listens there, 'not-api' something else answers, 'no-answer', 'lost' LightAct closed
     * the connection, 'bad-answer' LightAct's answer to a list is an error or cannot be read (detail: to what), 'missing' this LightAct lacks a
     * method (detail names it), 'refused' LightAct said no to the handshake (detail: its words).
     * project.file is `path` without links and mapped drives: the same file has one name there.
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
    /**
     * Stops what stands on Pause in LightAct, which goes on drawing it [0.72.2]: `ids` are timelines of the project at
     * `projectPath`, those of the songs that do not play. LightAct is asked once where they stand, after the commands given
     * before this; each one that is on Pause gets one stop, by what LightAct said at most standMs before it, so one that runs
     * by now, or that a command has played meanwhile, is left alone. Every command goes ahead of the next stop. A newer call
     * takes the place of this one. drop(), another project, a STANDBY and the end of the connection end it.
     * { ok } or { ok: false, error: 'not-connected' | 'bad-command' }, and held: 'standby' on a STANDBY computer. What was
     * stopped is the snapshot's `stopped`, what went wrong shows in `faults`.
     */
    juce::var stopPaused(const juce::String& projectPath, const juce::var& ids);
    /**
     * SEND TO OPEN LIGHTACT, one at a time, for the project at `project` (LightAct must have it open):
     *   { do: 'save', project, to }          a copy of it as it is in LightAct, unsaved changes too, to the new file `to` beside it
     *   { do: 'open', project, to, layer, saved }   the project file `to`, through the layer file `layer` (la_open_layer.py),
     *                                        when LightAct's project is still what it was in the copy `saved`
     * { ok } or { ok: false, error: 'not-connected' | 'bad-request' | 'busy' }, held: 'standby' on a STANDBY computer. How it
     * went is the snapshot's `transfer`. why: 'project' another project is open, 'playing' a timeline plays there, 'refused'
     * LightAct said no (detail: its words), 'not-written' it wrote no copy, 'changed' something was changed there since `saved`, 'not-opened' it went on with the old project,
     * 'lost' the connection ended, 'standby'.
     */
    juce::var transfer(const juce::var& request);
    /** What still waits, the rest of the group being sent and of stopPaused() does not go out any more: the row is on OSC or on timecode from now on. */
    void drop();
    /** the OutputGate's flag: while it is up no command is taken or sent */
    void setHoldFlag(const std::atomic<bool>* flag);
    void shutdown();

    /** every method this service can send: what it asks with, what it commands with, what a transfer uses */
    static const juce::StringArray& readMethods();
    static const juce::StringArray& controlMethods();
    static const juce::StringArray& transferMethods();

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace strukture
