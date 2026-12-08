#pragma once

#include <juce_core/juce_core.h>
#include <juce_events/juce_events.h>

#include <atomic>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>

/**
 * Local gateway for the MCP helper (`Helpers/strukture_mcp.py`).
 *
 * Listens on 127.0.0.1 only. Clients send newline-delimited JSON requests
 * `{"id": …, "token": "…", "method": "tools/list" | "tools/call" | "ping", "params": {…}, "client"?: "name"}`
 * and receive `{"id": …, "result": …}` or `{"id": …, "error": {"code", "message"}}` lines, the id echoed with its
 * own JSON type. A connection is kept open (keep-alive): many requests, each with an id of its own on that connection,
 * answered by id in any order. Every request except `ping` is handed to the WebView (`onRequest`, through `dispatch`
 * - the message thread) and answered when the frontend calls `respond()`, which writes the reply at once [0.41.0]
 * (it used to wait for the client thread's next 100 ms wake). The token is generated per start and published in a
 * discovery file so the helper needs no setup.
 *
 * Its sockets are non-blocking and read only with net::recvSome after net::waitIo said readable (net/SocketIo.h):
 * StreamingSocket::read(..., true) is never called on them.
 *
 * What it refuses or gives up on [0.41.0] - the 33rd connection, a line over 1 MB, a line that is not a strict JSON
 * object in valid UTF-8 (net::jsonShapeOk, before JUCE parses it), a wrong token, an id already waiting, a request with
 * no answer in time - is an event (status().events, a ring of the last 100) that the page writes to the LOG; onEvent
 * tells the page at once (through dispatch). The first of a kind is a line at once; the same kind again within a minute
 * is counted, and the count is a line when that minute ends. An error that answers no request has "id": null: the line
 * never reached StruKture's interface, so nothing ran. Where the gateway closes after such an error it half-closes and
 * reads what the client still sends first (a refused 33rd connection for up to 10 s, on the listener's loop), so the
 * error line is not lost to a reset.
 */
class McpGateway {
public:
    struct Caller { int serial = 0; juce::String name; };
    using Dispatch = std::function<void(std::function<void()>)>;
    static constexpr int kMaxClients = 32, kMaxInFlightPerClient = 64, kMaxLineBytes = 1 << 20, kMaxJsonDepth = 64, kEventRing = 100;
    /** a refused 33rd connection: its -32003 line goes out, then what it sends is read and dropped this long (or until
     *  it closes), at most this many at a time (the oldest is closed for a newer one) */
    static constexpr int kRefusedDrainMs = 10000, kMaxRefusedDraining = 64;
    static constexpr size_t kMaxBacklogBytes = 64u << 20;

    McpGateway();
    ~McpGateway();

    /** port 0 = any free port (tests): no probe, port() = the bound port */
    bool start(int port, const juce::String& token);
    void stop();

    bool isRunning() const;
    int port() const;
    juce::String token() const;
    int clientCount() const;
    juce::int64 requestCount() const;
    juce::String lastError() const;
    /** { running, port, token, clients, requests, error, keepAlive: true, clientList: [{ serial, name, requests,
     *  inFlight, connectedSec, lastRequestAgoSec }], events: [{ seq, level, text }] (the ring, oldest first), eventSeq } */
    juce::var status() const;

    /** Forwarded requests (on the thread `dispatch` runs them on: the message thread). */
    std::function<void(const juce::String& id, const juce::String& method, const juce::var& params, const Caller&)> onRequest;
    /** a new event (through dispatch; at most one call waits at a time): the page reads status() and logs it */
    std::function<void()> onEvent;

    /** Answer a forwarded request (any thread): the reply is written now. */
    void respond(const juce::String& id, const juce::var& result, const juce::String& error);
    /** an event for the LOG (any thread); `key` dedups: the same key again within a minute is counted, and the count is
     *  an event of its own when the minute ends */
    void note(const juce::String& key, const juce::String& level, const juce::String& text);

    /** where a forwarded request runs: by default MessageManager::callAsync; tests run it on a thread */
    Dispatch dispatch;
    int pendingTimeoutMs = 300000;
    /** how long the same refusal is counted instead of repeated (tests shorten it) */
    juce::uint32 repeatWindowMs = 60000;
    /** test seam: runs inside a reply's write, with the write lock held, right before the bytes go to the socket */
    std::function<void(int fd)> beforeWrite;

private:
    class Listener;
    class Client;
    friend class Listener;
    friend class Client;
    struct Pending { std::weak_ptr<Client> client; juce::var clientId; juce::String idKey, method; juce::uint32 startedMs = 0; };
    struct Event { juce::int64 seq = 0; juce::String level, text; };
    /** a window of one kind of refusal: when it opened, how many more came, the newest of them */
    struct Repeat { juce::uint32 firstMs = 0; int unlogged = 0; juce::String level, text; };
    struct Refused { std::unique_ptr<juce::StreamingSocket> socket; juce::uint32 untilMs = 0; };

    void addClient(std::unique_ptr<juce::StreamingSocket> socket);
    void reapClients();
    void handleLine(Client& client, const char* data, size_t len);
    void expirePending(Client& client);
    void noteLocked(const juce::String& key, const juce::String& level, const juce::String& text);
    void addEventLocked(const juce::String& level, const juce::String& text);
    bool closeRepeatLocked(Repeat& r);
    /** the listener's loop: every window that ended writes its count */
    void flushRepeats();
    /** the listener's loop (and stop, with all): refused connections read and dropped, closed at EOF or their time */
    void drainRefused(bool all);
    void postEvent();
    static juce::String who(const Client& client);   // lock held

    mutable juce::CriticalSection lock;
    std::unique_ptr<Listener> listener;
    std::vector<std::shared_ptr<Client>> clients;   // guarded by lock
    std::map<juce::String, Pending> pending;         // forwarded id -> request, guarded by lock
    int listenPort = 0;
    juce::String authToken;
    juce::int64 requests = 0;
    juce::String error;
    int nextSerial = 0;
    juce::int64 nextRequest = 0;
    std::deque<Event> events;                        // guarded by lock
    juce::int64 eventSeq = 0;
    std::map<juce::String, Repeat> repeats;          // guarded by lock
    std::vector<Refused> draining;                   // refused sockets read until they close: the listener's thread only (stop: after it is gone)
    std::atomic<bool> eventPosted { false };
};
