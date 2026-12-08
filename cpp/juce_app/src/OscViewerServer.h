#pragma once

#include <juce_core/juce_core.h>
#include <juce_events/juce_events.h>

#include <memory>

/**
 * The network OSC viewer (Settings › OSC & NETWORK › NETWORK VIEWER): a tiny HTTP
 * server on every interface, so a browser on another machine — the TouchDesigner,
 * Resolume or Notch operator — opens http://<this machine>:<port>/ and sees every
 * OSC address StruKture sends, its destination and live value, and copies it.
 *
 *   GET /               the embedded viewer page
 *   GET /snapshot.json  the last snapshot the page published (`publish`)
 *   anything else       404
 *
 * One request per connection, answered on the accept thread; the page polls a
 * few times a second. `respond` is pure so the protocol is testable without
 * sockets (test_osc_viewer_server).
 */
class OscViewerServer {
public:
    OscViewerServer();
    ~OscViewerServer();

    /** Listen on `port` (0 = any free port, see port()). */
    bool start(int port);
    void stop();

    bool isRunning() const;
    int port() const;
    juce::String lastError() const;
    juce::int64 hitCount() const;

    /** The page's snapshot (JSON text) — served verbatim at /snapshot.json. */
    void publish(const juce::String& snapshotJson);
    juce::String snapshot() const;

    /** Full HTTP response for one request head (the request line and headers). */
    juce::MemoryBlock respond(const juce::String& requestHead) const;

    /** IPv4 addresses of this machine other than loopback, for the URLs shown in Settings. */
    static juce::StringArray localAddresses();

    /**
     * DETECT NETWORKS: every adapter and IPv4 address of this machine as
     * [{ name, description, address, prefix, gateway, up, kind: ethernet | wifi | virtual | other, linkLocal }],
     * the ones worth sharing first (up, with a gateway, wired or Wi-Fi). Windows reads the adapter table
     * (GetAdaptersAddresses); elsewhere the addresses come back without names.
     */
    static juce::var networkInterfaces();
    static const char* pageHtml();

private:
    class Listener;
    friend class Listener;

    void serve(juce::StreamingSocket& connection);

    mutable juce::CriticalSection lock;
    std::unique_ptr<Listener> listener;
    int listenPort = 0;
    juce::String error;
    juce::String snap;
    juce::int64 hits = 0;
};
