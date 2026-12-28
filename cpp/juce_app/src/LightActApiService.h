// LightActApiService.h - LIGHTACT API: the link to the LightAct (4.18+) on this computer. It connects to LightAct's own
// JSON-RPC 2.0 API and keeps reading what LightAct has open: the project, its timelines, their sections.
//
// One worker thread, one TCP connection to 127.0.0.1:9899, one JSON object a line, one question at a time. LightAct
// serves this API on 127.0.0.1 only (on the computer's other addresses the same port is its older web page server), so the
// host is not a setting. It only ASKS: every method it can send is in readMethods(), and none of them plays, moves or
// changes anything in LightAct. No topic of the API tells that another project was opened or a timeline renamed, so the
// lists are read again on a timer.
//
// start(), stop() and snapshot() never wait for LightAct (any thread).

#pragma once

#include <juce_core/juce_core.h>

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
     *   revision, timelines: [{id, name, duration}], sections: [{id, timelineId, name, start, end, cueX, cueY, cueZ}] }
     * reason (down): 'closed' nothing listens there, 'not-api' something else answers, 'no-answer', 'lost' LightAct closed
     * the connection, 'bad-answer' LightAct's answer to a list is an error or cannot be read (detail: to what), 'missing' this LightAct lacks a
     * method (detail names it), 'refused' LightAct said no to the handshake (detail: its words).
     * `revision` goes up when the project, a timeline or a section changed; the two lists are left out while it is `known`.
     */
    juce::var snapshot(juce::int64 known = -1) const;
    void shutdown();

    /** every method this service can send */
    static const juce::StringArray& readMethods();

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace strukture
