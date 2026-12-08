// WebRemoteServer.h - the WEB REMOTE [0.44.0]: a small HTTP server a phone or tablet on the show network opens in its
// browser. It serves the phone page (the second Vite bundle, UI/remote), the show as the desktop page last published
// it, and relays the phone's buttons to the desktop page, which runs them through the MCP command layer - so every
// action is a LOG line, and a STANDBY (BACKUP) refuses them the way it refuses a model's writes.
//
//   GET  /, /assets/...   the phone page (static files under UI/remote; never a path outside it)
//   POST /api/pair        {pin, name} -> {token, access}: the 6-digit PIN shown in Settings › WEB REMOTE
//   GET  /api/state       (Bearer token) {v, access, device, state: <the page's snapshot>}
//   POST /api/call        (Bearer token, CONTROL only) {tool, args} -> the page's answer {ok, text}
//
// Pairing hands out a device token: 16 hex of id, '.', HMAC-SHA256(secret, "strukture-remote-1|" + id). Nothing is
// stored per phone, so a phone stays paired across restarts until FORGET PHONES makes a new secret.
//
// Guards, in the order a request meets them: the network rule (the phone's address in the chosen adapter's subnet
// unless routed networks are allowed), a lockout per address (5 wrong PINs or tokens in 60 s -> 60 s), a request rate
// per address, the Host header (an IP of this computer: no DNS rebinding), and for a POST a JSON body and an Origin, if
// any, equal to http://<Host>. No CORS header is ever sent, so another site's page cannot read an answer.
//
// One thread per connection (at most 16, 4 per address), one request per connection. `handle` is the whole protocol
// without sockets - tests/test_web_remote_server.cpp drives it.

#pragma once

#include <juce_core/juce_core.h>

#include "timecode/NetInterfaces.h"

#include <atomic>
#include <functional>
#include <map>
#include <memory>
#include <vector>

namespace strukture::remote {

inline constexpr int kDefaultPort = 47440;

struct Config {
    int port = kDefaultPort;
    juce::String address = "all";   // "all", "127.0.0.1" or one adapter's IPv4
    bool allowRouted = false;       // phones on another subnet (a VPN, a routed show network)
    bool control = false;           // false: VIEW ONLY
    juce::String secret;            // 32+ hex from the page's prefs; signs device tokens
    juce::File root;                // UI/remote
};

struct Request {
    juce::String method, path, query;
    juce::StringPairArray headers;   // names lower-cased
    juce::String body;
    juce::String peer, local;        // IPv4 text of the phone and of this computer's end of the connection
};

struct Response {
    int status = 200;
    juce::String contentType = "application/json; charset=utf-8";
    juce::MemoryBlock body;
    juce::String extraHeaders;   // "Name: value\r\n" lines
};

/** Request line and headers of `head` (up to the blank line). False when it is not an HTTP/1.x request. */
bool parseHead(const juce::String& head, Request& out);
/** The bytes of a response, with the fixed headers (no-store or a cache for hashed assets, nosniff, no referrer, CSP). */
juce::MemoryBlock toBytes(const Response& r, const juce::String& path);
/** Device token for `id` (16 lower hex) under `secret`. */
juce::String deviceToken(const juce::String& secret, const juce::String& id);
/** The id of a token signed by `secret`, or "" when it is not one. */
juce::String tokenDevice(const juce::String& secret, const juce::String& token);
/** The file under root a URL path names, or File() when the path is not a plain one inside root. */
juce::File staticFile(const juce::File& root, const juce::String& path);
/** "host[:port]" from a Host header is this connection's local address (or a loopback name on a loopback connection). */
bool hostAllowed(const juce::String& hostHeader, const juce::String& localIp);

class WebRemoteServer {
public:
    WebRemoteServer();
    ~WebRemoteServer();

    /** Listen as `config` says. False with lastError()/errorCode(): no-interface, interface-missing, port-in-use,
     *  listen-failed, no-secret. */
    bool start(const Config& config);
    void stop();
    /** VIEW ONLY / CONTROL and the routed rule change at once, without dropping a phone. */
    void setAccess(bool control, bool allowRouted);
    /** A new PIN (the old one stops working, a retired PIN is back in service). */
    juce::String newPin();

    bool isRunning() const;
    int port() const;
    juce::String lastError() const;
    juce::String errorCode() const;

    /** { running, port, address, error, errorCode, pin, pinRetired, access, routed, phones: [{ id, name, address,
     *  agoMs }], calls, events: [{ seq, level, text }], eventSeq } */
    juce::var status() const;

    /** The page's snapshot (JSON text), served inside /api/state. */
    void publish(const juce::String& snapshotJson);
    /** A relayed call still waits for the page (not timed out, not stopped): a late one is never run. */
    bool isPending(const juce::String& id) const;
    /** The page's answer to a relayed call. */
    void respond(const juce::String& id, const juce::var& result, const juce::String& error);

    /** A phone's call for the page: { id, tool, args, device, name }. From a connection thread; false when nobody
     *  listens (the call is answered at once). */
    std::function<bool(const juce::var& payload)> onCall;
    /** Something worth a LOG line happened (status().events grew). */
    std::function<void()> onEvent;

    /** The whole protocol for one request (no sockets). */
    Response handle(const Request& request);

    // seams for the tests
    std::function<std::vector<strukture::timecode::NetInterface>()> interfaces;
    std::function<double()> nowMs;
    int callTimeoutMs = 8000;

private:
    class Listener;
    friend class Listener;
    void serve(std::shared_ptr<juce::StreamingSocket> connection, const juce::String& peer);
    void note(const juce::String& level, const juce::String& text);
    bool lockedOut(const juce::String& address, double now, int& retrySec);
    void recordFailure(const juce::String& address, double now, bool pinAttempt);
    bool rateOk(const juce::String& address, double now);
    void seen(const juce::String& id, const juce::String& name, const juce::String& address, double now);
    std::vector<strukture::timecode::NetInterface> currentInterfaces(double now);
    Response api(const Request& request, double now);

    mutable juce::CriticalSection lock;
    std::vector<std::unique_ptr<Listener>> listeners;
    Config config;
    int listenPort = 0;
    juce::String error, code, boundAddress;
    juce::String snap;
    juce::String pin;
    bool pinRetired = false;
    int wrongSincePin = 0;
    juce::int64 calls = 0;

    struct Failures { std::vector<double> at; double lockedUntil = 0; };
    std::map<juce::String, Failures> failures;
    struct Bucket { double tokens = 0, at = 0; };
    std::map<juce::String, Bucket> buckets, callBuckets;
    struct Phone { juce::String name, address; double lastSeen = 0; };
    std::map<juce::String, Phone> phones;

    struct Pending { juce::WaitableEvent done; juce::var result; juce::String error; bool answered = false; };
    std::map<juce::String, std::shared_ptr<Pending>> pending;
    juce::int64 nextCall = 0;

    struct Event { juce::int64 seq; juce::String level, text; };
    std::vector<Event> events;
    juce::int64 eventSeq = 0;

    std::vector<strukture::timecode::NetInterface> ifaceCache;
    double ifaceAt = -1.0e12;

    std::atomic<int> active { 0 };
    std::map<juce::String, int> activePerAddress;
    std::atomic<bool> stopping { false };
};

} // namespace strukture::remote
