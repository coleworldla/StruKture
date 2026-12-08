// test_mcp_gateway.cpp - the MCP gateway [0.41.0]: a reply is written the moment respond() is called (it used to wait for
// the client thread's next 100 ms wake), connections stay open for many requests with ids of their own, a line is
// decoded whole (a "›" may straddle two reads), a half-closed client still gets its answers, a slow reader never
// blocks a write to anyone else, and a reader that is idle but open is never taken for a closed one. What it refuses
// is an event for the LOG, its id-null errors reach the client, a single-quoted string hides no nesting from the depth
// check, and a client that resets mid-reply never has its socket closed under the write.

#ifdef _WIN32
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <winsock2.h>
 #include <ws2tcpip.h>
#else
 #include <sys/socket.h>
#endif

#include "McpGateway.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace net = strukture::net;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
    else std::cout << "ok   " << what << "\n";
}
double nowMs() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

struct Peer {
    std::unique_ptr<juce::StreamingSocket> socket;
    int fd = -1;
    std::string buffer;
    bool open(int port, int receiveBuffer = 0) {
        socket = receiveBuffer > 0 ? std::make_unique<juce::StreamingSocket>(juce::StreamingSocket::Options {}.withReceiveBufferSize(receiveBuffer))
                                   : std::make_unique<juce::StreamingSocket>();
        if (! socket->connect("127.0.0.1", port, 2000)) return false;
        fd = socket->getRawSocketHandle();
        net::setNonBlocking(fd);
        return true;
    }
    bool send(const std::string& text) {
        size_t at = 0;
        const double until = nowMs() + 5000;
        while (at < text.size() && nowMs() < until) {
            const long r = net::sendSome(fd, text.data() + at, text.size() - at);
            if (r < 0) return false;
            if (r == 0) { net::waitIo(fd, true, 5); continue; }
            at += static_cast<size_t>(r);
        }
        return at == text.size();
    }
    /** one line (without its newline); false on timeout or EOF */
    bool line(std::string& out, int ms) {
        const double until = nowMs() + ms;
        for (;;) {
            const auto nl = buffer.find('\n');
            if (nl != std::string::npos) { out = buffer.substr(0, nl); buffer.erase(0, nl + 1); return true; }
            const double left = until - nowMs();
            if (left <= 0) return false;
            if ((net::waitIo(fd, false, static_cast<int>(std::max(1.0, std::min(left, 50.0)))) & 1) == 0) continue;
            char buf[65536];
            const long n = net::recvSome(fd, buf, sizeof(buf));
            if (n > 0) buffer.append(buf, static_cast<size_t>(n));
            else if (n == 0 || n == -2) return false;
        }
    }
    juce::var json(int ms) {
        std::string l;
        if (! line(l, ms)) return {};
        return juce::JSON::parse(juce::String::fromUTF8(l.data(), static_cast<int>(l.size())));
    }
    void close() { if (socket != nullptr) socket->close(); fd = -1; }
};

std::string request(const juce::String& idJson, const juce::String& method, const juce::String& paramsJson = "{}", const juce::String& token = "t") {
    return ("{\"id\":" + idJson + ",\"token\":\"" + token + "\",\"method\":\"" + method + "\",\"params\":" + paramsJson + "}\n").toStdString();
}

struct Seen { juce::String fwd, method; juce::var params; McpGateway::Caller caller; };

/** the handle is still an open socket (getsockopt answers) */
bool isSocket(int fd) {
    int type = 0;
#ifdef _WIN32
    int len = static_cast<int>(sizeof(type));
    return ::getsockopt(static_cast<SOCKET>(fd), SOL_SOCKET, SO_TYPE, reinterpret_cast<char*>(&type), &len) == 0;
#else
    socklen_t len = sizeof(type);
    return ::getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &len) == 0;
#endif
}
/** close with a reset (SO_LINGER 0): the gateway's read sees an error, not an EOF */
void resetClose(Peer& p) {
    linger l {};
    l.l_onoff = 1;
    l.l_linger = 0;
#ifdef _WIN32
    ::setsockopt(static_cast<SOCKET>(p.fd), SOL_SOCKET, SO_LINGER, reinterpret_cast<const char*>(&l), sizeof(l));
#else
    ::setsockopt(p.fd, SOL_SOCKET, SO_LINGER, &l, sizeof(l));
#endif
    p.close();
}
bool hasEvent(const McpGateway& g, const juce::String& part) {
    const auto st = g.status();                        // kept: the events array lives in it
    if (const auto* e = st["events"].getArray())
        for (const auto& x : *e) if (x["text"].toString().contains(part)) return true;
    return false;
}
}

int main() {
    McpGateway gateway;                                // no message loop: dispatch runs each request on a thread
    std::mutex seenLock;
    std::vector<Seen> seen;
    std::atomic<bool> autoAnswer { true };
    gateway.dispatch = [](std::function<void()> fn) { std::thread(std::move(fn)).detach(); };
    gateway.onRequest = [&](const juce::String& fwd, const juce::String& method, const juce::var& params, const McpGateway::Caller& caller) {
        if (autoAnswer.load()) {
            auto* o = new juce::DynamicObject();
            o->setProperty("echo", params);
            o->setProperty("method", method);
            gateway.respond(fwd, juce::var(o), {});
            return;
        }
        const std::lock_guard<std::mutex> g(seenLock);
        seen.push_back({ fwd, method, params, caller });
    };
    std::atomic<int> eventCalls { 0 };
    gateway.onEvent = [&] { ++eventCalls; };
    check(gateway.start(0, "t"), "the gateway starts on any free port (port 0, no probe)");
    const int port = gateway.port();
    check(port > 0, "port() is the bound port");

    // 1. latency: 20 tools/call on one connection
    {
        Peer p;
        check(p.open(port), "1: connects");
        std::vector<double> times;
        bool allOk = true;
        for (int i = 0; i < 20; ++i) {
            const double t0 = nowMs();
            p.send(request(juce::String(i + 1), "tools/call", "{\"name\":\"x\"}"));
            const auto reply = p.json(2000);
            times.push_back(nowMs() - t0);
            allOk = allOk && static_cast<int>(reply["id"]) == i + 1 && reply["result"]["method"].toString() == "tools/call";
        }
        std::sort(times.begin(), times.end());
        check(allOk, "1: every reply carries its id and its result");
        check(times[10] < 10.0, "1: the median reply takes under 10 ms (it was ~100 ms)");
        check(times.back() < 30.0, "1: every reply takes under 30 ms");
        std::cout << "     median " << times[10] << " ms, worst " << times.back() << " ms\n";
    }
    // 2. keep-alive: 50 requests on one connection; ids keep their JSON type
    {
        Peer p;
        p.open(port);
        int answered = 0;
        for (int i = 0; i < 50; ++i) {
            p.send(request("\"s" + juce::String(i) + "\"", "tools/list"));
            const auto r = p.json(2000);
            if (r["id"].isString() && r["id"].toString() == "s" + juce::String(i)) ++answered;
        }
        check(answered == 50, "2: keep-alive - 50 requests answered on one connection, a string id comes back a string");
        p.send(request("7", "tools/list"));
        const auto r = p.json(2000);
        check(r["id"].isInt() && static_cast<int>(r["id"]) == 7, "2: the id 7 comes back the number 7");
    }
    // 3. the same id on two connections, answered in reverse order
    {
        autoAnswer = false;
        { const std::lock_guard<std::mutex> g(seenLock); seen.clear(); }
        Peer a, b;
        a.open(port);
        b.open(port);
        a.send(request("\"1\"", "tools/call", "{\"who\":\"a\"}"));
        b.send(request("\"1\"", "tools/call", "{\"who\":\"b\"}"));
        for (int i = 0; i < 100; ++i) { { const std::lock_guard<std::mutex> g(seenLock); if (seen.size() >= 2) break; } juce::Thread::sleep(10); }
        std::vector<Seen> got;
        { const std::lock_guard<std::mutex> g(seenLock); got = seen; seen.clear(); }
        check(got.size() == 2 && got[0].fwd != got[1].fwd, "3: two requests with id \"1\" on two connections are forwarded with ids of their own");
        for (auto it = got.rbegin(); it != got.rend(); ++it) {
            auto* o = new juce::DynamicObject();
            o->setProperty("who", it->params["who"]);
            gateway.respond(it->fwd, juce::var(o), {});
        }
        const auto ra = a.json(2000), rb = b.json(2000);
        check(ra["result"]["who"].toString() == "a" && rb["result"]["who"].toString() == "b" && ra["id"].toString() == "1",
              "3: answered in reverse order, each connection gets its own answer");
        check(got.size() == 2 && got[0].caller.serial != got[1].caller.serial && got[0].caller.serial > 0, "3: the caller names its connection");
    }
    // 4. a duplicate id in flight
    {
        Peer p;
        p.open(port);
        p.send(request("42", "tools/call"));
        p.send(request("42", "tools/call"));
        const auto dup = p.json(2000);
        check(static_cast<int>(dup["error"]["code"]) == -32600 && dup["error"]["message"].toString().contains("already waiting"),
              "4: an id already waiting on this connection is refused (-32600)");
        for (int i = 0; i < 100; ++i) { { const std::lock_guard<std::mutex> g(seenLock); if (! seen.empty()) break; } juce::Thread::sleep(10); }
        std::vector<Seen> got;
        { const std::lock_guard<std::mutex> g(seenLock); got = seen; seen.clear(); }
        if (! got.empty()) gateway.respond(got[0].fwd, juce::var("first"), {});
        const auto first = p.json(2000);
        check(got.size() == 1 && first["result"].toString() == "first" && static_cast<int>(first["id"]) == 42, "4: the first is still answered");
    }
    // 5. UTF-8 across reads: a "›" straddling the 16384-byte read boundary
    {
        Peer p;
        p.open(port);
        const std::string head = "{\"id\":5,\"token\":\"t\",\"method\":\"tools/call\",\"params\":{\"text\":\"";
        std::string text(16383 - head.size(), 'a');
        text += "\xe2\x80\xba";                         // bytes 16383..16385
        text += std::string(40000 - text.size(), 'b');
        p.send(head + text + "\"}}\n");
        juce::String got;
        for (int i = 0; i < 200; ++i) {
            { const std::lock_guard<std::mutex> g(seenLock); if (! seen.empty()) { got = seen[0].params["text"].toString(); gateway.respond(seen[0].fwd, juce::var(true), {}); seen.clear(); break; } }
            juce::Thread::sleep(10);
        }
        check(got == juce::String::fromUTF8(text.data(), static_cast<int>(text.size())), "5: a 40 kB request with a \xe2\x80\xba across reads reaches onRequest exactly");
        p.json(2000);
    }
    // 6. a 4 MB reply to a slow reader; a healthy client meanwhile
    {
        Peer slow, healthy;
        slow.open(port, 8192);
        healthy.open(port);
        slow.send(request("\"big\"", "tools/call"));
        for (int i = 0; i < 200; ++i) { { const std::lock_guard<std::mutex> g(seenLock); if (! seen.empty()) break; } juce::Thread::sleep(5); }
        std::vector<Seen> got;
        { const std::lock_guard<std::mutex> g(seenLock); got = seen; seen.clear(); }
        const juce::String big = juce::String::repeatedString("x", 4 * 1024 * 1024);
        const double t0 = nowMs();
        if (! got.empty()) gateway.respond(got[0].fwd, juce::var(big), {});
        const double took = nowMs() - t0;
        check(took < 50.0, "6: respond() of a 4 MB reply returns in under 50 ms (serialising included)");
        std::cout << "     respond took " << took << " ms\n";
        autoAnswer = true;
        const double h0 = nowMs();
        healthy.send(request("1", "tools/list"));
        const auto hr = healthy.json(2000);
        check(static_cast<int>(hr["id"]) == 1 && nowMs() - h0 < 30.0, "6: a healthy client's reply meanwhile takes under 30 ms");
        juce::Thread::sleep(300);
        std::string l;
        const bool whole = slow.line(l, 5000);
        check(whole && l.size() > 4u * 1024 * 1024 && l.find("\"id\":\"big\"") != std::string::npos, "6: the 4 MB reply reaches the slow reader whole");
        autoAnswer = false;
    }
    // 7. a client that closes before its reply
    {
        Peer p;
        p.open(port);
        p.send(request("9", "tools/call"));
        for (int i = 0; i < 200; ++i) { { const std::lock_guard<std::mutex> g(seenLock); if (! seen.empty()) break; } juce::Thread::sleep(5); }
        std::vector<Seen> got;
        { const std::lock_guard<std::mutex> g(seenLock); got = seen; seen.clear(); }
        p.close();
        juce::Thread::sleep(200);
        if (! got.empty()) gateway.respond(got[0].fwd, juce::var(1), {});
        bool zero = false;
        for (int i = 0; i < 100 && ! zero; ++i) { zero = gateway.clientCount() == 0; if (! zero) juce::Thread::sleep(20); }
        check(! got.empty() && zero, "7: respond() after the client left does not crash, clientCount() reaches 0");
    }
    // 8. a bad token, ping
    {
        autoAnswer = true;
        Peer p;
        p.open(port);
        p.send(request("\"x\"", "tools/list", "{}", "wrong"));
        const auto bad = p.json(2000);
        check(static_cast<int>(bad["error"]["code"]) == 401 && bad["id"].toString() == "x", "8: a bad token is answered 401 with the id");
        p.send(request("3", "ping"));
        const auto ping = p.json(2000);
        check(static_cast<bool>(ping["result"]["keepAlive"]) && static_cast<int>(ping["id"]) == 3 && static_cast<int>(ping["result"]["client"]) > 0,
              "8: ping says keepAlive: true and names the connection");
    }
    // 9. no answer within pendingTimeoutMs
    {
        autoAnswer = false;
        gateway.pendingTimeoutMs = 200;
        Peer p;
        p.open(port);
        const double t0 = nowMs();
        p.send(request("11", "tools/call"));
        const auto late = p.json(1500);
        check(static_cast<int>(late["error"]["code"]) == -32001 && nowMs() - t0 < 600.0, "9: an unanswered request gets -32001 within 600 ms");
        gateway.pendingTimeoutMs = 300000;
        const std::lock_guard<std::mutex> g(seenLock);
        seen.clear();
    }
#if ! JUCE_WINDOWS
    // 10. half-close: the client stops sending, the reply still comes
    {
        autoAnswer = true;
        Peer p;
        p.open(port);
        p.send(request("12", "tools/list"));
        net::shutdownSend(p.fd);
        const auto r = p.json(2000);
        check(static_cast<int>(r["id"]) == 12, "10: a half-closed client still gets its reply");
    }
#endif
    // 11. the 33rd connection
    {
        autoAnswer = true;
        std::vector<std::unique_ptr<Peer>> peers;
        for (int i = 0; i < McpGateway::kMaxClients; ++i) {
            auto p = std::make_unique<Peer>();
            p->open(port);
            peers.push_back(std::move(p));
        }
        for (int i = 0; i < 100 && gateway.clientCount() < McpGateway::kMaxClients; ++i) juce::Thread::sleep(10);
        Peer extra;
        extra.open(port);
        const auto refused = extra.json(2000);
        check(static_cast<int>(refused["error"]["code"]) == -32003, "11: the 33rd connection is refused with -32003");
        check(refused["id"].isVoid() && hasEvent(gateway, "refused a new connection: 32 are open already"),
              "11: the refusal has id null and is an event for the LOG");
        // a client that sends its request at once (as strukture_mcp.py does) still reads the refusal: no reset takes it
        int got = 0;
        for (int k = 0; k < 5; ++k) {
            Peer eager;
            if (! eager.open(port)) continue;
            eager.send(request(juce::String(900 + k), "tools/call", "{\"name\":\"set_keyframes\"}"));
            const auto r = eager.json(2000);
            if (static_cast<int>(r["error"]["code"]) == -32003 && r["id"].isVoid()) ++got;
        }
        check(got == 5, ("11: five clients that send at once each read the -32003 line (" + juce::String(got) + " of 5)").toRawUTF8());
        // ... and so do clients that send late (a busy machine, a script that builds its request after connecting): the
        // refused socket is read for 10 s, not closed 250 ms after the accept - a close there reset them, and the reset
        // took the line with it ("it may have run" for a write that never ran)
        int late = 0;
        std::vector<std::unique_ptr<Peer>> slowPeers;
        for (int k = 0; k < 3; ++k) {
            auto s = std::make_unique<Peer>();
            if (s->open(port)) slowPeers.push_back(std::move(s));
        }
        juce::Thread::sleep(700);
        for (auto& s : slowPeers) {
            s->send(request(juce::String(950), "tools/call", "{\"name\":\"set_keyframes\"}"));
            juce::Thread::sleep(50);
            const auto r = s->json(2000);
            if (static_cast<int>(r["error"]["code"]) == -32003 && r["id"].isVoid()) ++late;
        }
        check(late == 3, ("11: three clients that send 700 ms after connecting each read the -32003 line (" + juce::String(late) + " of 3)").toRawUTF8());
        slowPeers.clear();
        const auto st = gateway.status();
        int countedOnce = 0;
        if (const auto* e = st["events"].getArray())
            for (const auto& x : *e) if (x["text"].toString().contains("refused a new connection")) ++countedOnce;
        check(countedOnce == 1, "11: the same refusal within a minute is one LOG line, not six");
        for (int i = 0; i < 100 && eventCalls.load() == 0; ++i) juce::Thread::sleep(10);
        check(eventCalls.load() > 0, "11: onEvent tells the page at once");
        for (auto& p : peers) p->close();
        for (int i = 0; i < 200 && gateway.clientCount() > 0; ++i) juce::Thread::sleep(10);
    }
    // 12. a backlog with a reader that is idle but open does not close the connection
    {
        autoAnswer = false;
        Peer p;
        p.open(port, 8192);
        p.send(request("\"idle\"", "tools/call"));
        for (int i = 0; i < 200; ++i) { { const std::lock_guard<std::mutex> g(seenLock); if (! seen.empty()) break; } juce::Thread::sleep(5); }
        std::vector<Seen> got;
        { const std::lock_guard<std::mutex> g(seenLock); got = seen; seen.clear(); }
        if (! got.empty()) gateway.respond(got[0].fwd, juce::var(juce::String::repeatedString("y", 2 * 1024 * 1024)), {});
        juce::Thread::sleep(600);
        check(gateway.clientCount() == 1, "12: an idle reader with a backlog stays connected (the old read()==0 trap)");
        std::string l;
        check(p.line(l, 5000) && l.size() > 2u * 1024 * 1024, "12: and then gets the whole reply");
        autoAnswer = true;
    }
    // 13. 60 000 '[' in one line
    {
        Peer p;
        p.open(port);
        p.send(std::string(60000, '[') + "\n");
        const auto r = p.json(2000);
        check(static_cast<int>(r["error"]["code"]) == -32700, "13: a line of 60 000 '[' is answered -32700");
        p.send(request("13", "tools/list"));
        check(static_cast<int>(p.json(2000)["id"]) == 13, "13: the gateway is alive and the connection still works");
        // an object first, so the depth is what is checked
        p.send("{\"a\":" + std::string(60000, '[') + "\n");
        check(static_cast<int>(p.json(2000)["error"]["code"]) == -32700, "13: an object nesting 60 000 '[' is answered -32700");
        // JUCE's parser reads '...' as a string: a '"' inside one must not hide the brackets after it from the check
        p.send("{\"a\":'\"',\"b\":" + std::string(500000, '[') + "\n");
        check(static_cast<int>(p.json(5000)["error"]["code"]) == -32700, "13: {\"a\":'\"',\"b\":[[[... (500 000 deep) is answered -32700, not parsed");
        p.send(request("14", "tools/list"));
        check(static_cast<int>(p.json(2000)["id"]) == 14, "13: and the gateway is alive (it was a stack overflow)");
        check(hasEvent(gateway, "not a JSON object StruKture can read"), "13: the refusal is an event for the LOG");
        // the check fails closed: JUCE decodes the overlong C1 9B as '[' (and E0 81 9B), which a bracket count over the
        // raw bytes never saw - 500 000 of them in 1 000 005 bytes, under the 1 MB cap, with no token
        std::string overlong = "{\"a\":";
        for (int i = 0; i < 500000; ++i) overlong += "\xc1\x9b";
        p.send(overlong + "\n");
        check(static_cast<int>(p.json(5000)["error"]["code"]) == -32700, "13: {\"a\": and 500 000 overlong '[' (C1 9B) is answered -32700, not parsed");
        std::string overlong3 = "{\"a\":";
        for (int i = 0; i < 300000; ++i) overlong3 += "\xe0\x81\x9b";
        p.send(overlong3 + "\n");
        check(static_cast<int>(p.json(5000)["error"]["code"]) == -32700, "13: 300 000 three-byte overlong '[' (E0 81 9B) too");
        p.send(std::string("{\"id\":15,\"token\":\"t\",\"method\":\"tools/list\",\"params\":{\"x\":\"a") + '\0' + "b\"}}\n");
        check(static_cast<int>(p.json(2000)["error"]["code"]) == -32700, "13: a NUL byte is answered -32700");
        p.send(request("16", "tools/list", "{\"text\":\"Miss \xe2\x80\xba You \xf0\x9f\x8e\xb5\"}"));
        check(static_cast<int>(p.json(2000)["id"]) == 16, "13: valid UTF-8 (a 4-byte character too) still passes, and the gateway is alive");
    }
    // 14. a client that resets while its reply is being written: its socket is not closed under the write
    {
        autoAnswer = false;
        Peer p;
        p.open(port);
        p.send(request("\"w\"", "tools/call"));
        for (int i = 0; i < 200; ++i) { { const std::lock_guard<std::mutex> g(seenLock); if (! seen.empty()) break; } juce::Thread::sleep(5); }
        std::vector<Seen> got;
        { const std::lock_guard<std::mutex> g(seenLock); got = seen; seen.clear(); }
        std::atomic<int> writes { 0 };
        std::atomic<bool> openDuringWrite { false };
        gateway.beforeWrite = [&](int fd) {
            if (writes++ != 0) return;
            resetClose(p);                             // the client thread reads the reset and ends at once
            juce::Thread::sleep(300);
            openDuringWrite = isSocket(fd);            // closed meanwhile = the bytes would go to whatever reuses the handle
        };
        if (! got.empty()) gateway.respond(got[0].fwd, juce::var(1), {});
        gateway.beforeWrite = nullptr;
        check(! got.empty() && writes.load() >= 1 && openDuringWrite.load(),
              "14: a client that resets mid-reply: its socket stays open until the write is done (closed under the write lock)");
        bool zero = false;
        for (int i = 0; i < 100 && ! zero; ++i) { zero = gateway.clientCount() == 0; if (! zero) juce::Thread::sleep(20); }
        check(zero, "14: and then it is closed");
        autoAnswer = true;
    }
    // 15. a request line over 1 MB: the -32600 (id null) reaches the client, and the LOG says so
    {
        Peer p;
        p.open(port);
        std::string big = "{\"id\":15,\"token\":\"t\",\"method\":\"tools/call\",\"params\":{\"pad\":\"";
        big.append(static_cast<size_t>(McpGateway::kMaxLineBytes) + 1000, 'x');
        big += "\"}}\n";
        p.send(big);
        const auto r = p.json(3000);
        check(static_cast<int>(r["error"]["code"]) == -32600 && r["id"].isVoid(), "15: a line over 1 MB is answered -32600 with id null");
        check(hasEvent(gateway, "sent a request line over 1 MB"), "15: and it is an event for the LOG");
    }
    // 16. a wrong token and a request no one answers in time are events too
    {
        Peer p;
        p.open(port);
        p.send(request("\"z\"", "tools/list", "{}", "wrong"));
        p.json(2000);
        check(hasEvent(gateway, "sent a wrong token"), "16: a wrong token is an event for the LOG");
        autoAnswer = false;
        gateway.pendingTimeoutMs = 200;
        p.send(("{\"id\":16,\"token\":\"t\",\"method\":\"tools/call\",\"client\":\"late client\",\"params\":{}}\n"));
        const auto late = p.json(1500);
        gateway.pendingTimeoutMs = 300000;
        check(static_cast<int>(late["error"]["code"]) == -32001 && hasEvent(gateway, "late client asked for tools/call and StruKture's interface did not answer"),
              "16: a request with no answer in time is an event naming the client and the method");
        { const std::lock_guard<std::mutex> g(seenLock); seen.clear(); }
        autoAnswer = true;
    }
    // 17. the same refusal again within the window is counted, and the count is a LOG line when the window ends - even
    // with no later refusal to carry it (it used to wait for one, so a second session refused 30 s after the first was in
    // the LOG neither as a line nor in a count)
    {
        gateway.repeatWindowMs = 400;
        juce::Thread::sleep(500);                      // the windows the earlier cases opened end
        Peer p;
        p.open(port);
        for (int i = 0; i < 3; ++i) {
            p.send("{\"id\":" + std::to_string(170 + i) + ",\"token\":\"wrong\",\"method\":\"tools/list\",\"client\":\"repeat client\",\"params\":{}}\n");
            p.json(2000);
        }
        int lines = 0;
        bool counted = false;
        for (int i = 0; i < 100 && ! counted; ++i) {
            juce::Thread::sleep(20);
            const auto st = gateway.status();
            lines = 0;
            if (const auto* e = st["events"].getArray())
                for (const auto& x : *e) {
                    const auto t = x["text"].toString();
                    if (! t.contains("repeat client sent a wrong token")) continue;
                    ++lines;
                    counted = counted || t.contains("(2 more times in the minute after the first)");
                }
        }
        check(counted && lines == 2, "17: three wrong tokens in the window: one line at once, then one line with the other 2 counted when it ends");
        gateway.repeatWindowMs = 60000;
    }

    gateway.stop();
    juce::Thread::sleep(100);
    if (failures == 0) std::cout << "test_mcp_gateway: all passed\n";
    else std::cerr << "test_mcp_gateway: " << failures << " failed\n";
    return failures == 0 ? 0 : 1;
}
