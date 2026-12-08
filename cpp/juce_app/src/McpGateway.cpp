// McpGateway.cpp - see the header.
//
// [0.41.0] These sockets are read only with net::recvSome after net::waitIo said readable; StreamingSocket::read(...,
// true) is never called on them (on Windows it switches a socket back to blocking, and its 0 means EOF, would-block
// and error alike - the old read()==0 trap closed healthy connections). A reply is written by the thread that answers
// (respond), at once; what the socket cannot take yet waits in the client's backlog, which its own thread flushes.

#include "McpGateway.h"
#include "net/SocketIo.h"

#include <cstring>

using namespace juce;

namespace {
std::string replyLine(const var& id, const var* result, int code, const String& message) {
    std::string s = "{\"id\":";
    strukture::net::appendJson(s, id);
    if (result != nullptr) {
        s += ",\"result\":";
        strukture::net::appendJson(s, *result);
    } else {
        s += ",\"error\":{\"code\":" + std::to_string(code) + ",\"message\":";
        const char* m = message.toRawUTF8();
        strukture::net::appendJsonString(s, m, std::strlen(m));
        s += "}";
    }
    s += "}\n";
    return s;
}
String utf8(const char* text) { return String::fromUTF8(text); }
String mcp(const String& tail) { return utf8("MCP \xe2\x80\x94 ") + tail; }

/** The end of a connection the gateway refuses or gives up on, once its error line is out: a half-close, then what the
 *  client still sends is read and dropped until it closes (or `until` passes) - a close with unread bytes would be a
 *  reset, and a reset can take the error line with it before the client reads it [0.41.0]. */
void drainUntilClosed(int fd, uint32 until) {
    strukture::net::shutdownSend(fd);
    char buf[16384];
    while (Time::getMillisecondCounter() < until) {
        const int r = strukture::net::waitIo(fd, false, 20);
        if ((r & 1) != 0) {
            const long n = strukture::net::recvSome(fd, buf, sizeof(buf));
            if (n == 0 || n == -2) break;
        } else if ((r & 4) != 0) {
            break;
        }
    }
}
} // namespace

// ─── one connected client ───────────────────────────────────────────────────

class McpGateway::Client : public Thread {
public:
    Client(McpGateway& g, std::unique_ptr<StreamingSocket> s, int clientSerial)
        : Thread("StruKture MCP client"), serial(clientSerial), connectedMs(Time::getMillisecondCounter()),
          fd(s != nullptr ? s->getRawSocketHandle() : -1), gateway(g), socket(std::move(s)) {}

    ~Client() override {
        signalThreadShouldExit();
        waitForThreadToExit(3000);
        if (socket != nullptr) socket->close();
    }

    /** any thread; never blocks: what the socket cannot take now waits in the backlog. The socket is closed only under
     *  the same lock, after `done` (run's end): a reply never goes to a handle that was closed - and maybe reused by
     *  another connection - while it was being written [0.41.0]. */
    void send(const std::string& line) {
        const ScopedLock sl(writeLock);
        if (done.load()) return;
        if (backlogSize() == 0) {
            if (gateway.beforeWrite) gateway.beforeWrite(fd);
            size_t at = 0;
            while (at < line.size()) {
                const long r = strukture::net::sendSome(fd, line.data() + at, juce::jmin(line.size() - at, static_cast<size_t>(1) << 20));
                if (r < 0) { done = true; return; }
                if (r == 0) break;
                at += static_cast<size_t>(r);
            }
            if (at < line.size()) backlog.append(line, at, std::string::npos);
        } else {
            backlog += line;
        }
        if (backlogSize() > kMaxBacklogBytes) done = true;
    }

    bool finished() const { return done.load(); }

    void run() override {
        strukture::net::LineSplitter splitter(static_cast<size_t>(kMaxLineBytes));
        std::vector<char> buf(16384);
        bool eof = false;
        uint32 eofAt = 0;
        while (! threadShouldExit() && ! done.load()) {
            if (hasBacklog() && (strukture::net::waitIo(fd, true, 20) & 2) != 0) flushBacklog();
            gateway.expirePending(*this);
            if (eof) {
                // the client half-closed: no more requests, but the answers still go out
                bool idle;
                { const ScopedLock sl(gateway.lock); idle = inFlight.empty(); }
                if ((idle && ! hasBacklog()) || Time::getMillisecondCounter() - eofAt > 5000) break;
                if (! hasBacklog()) Thread::sleep(10);
                continue;
            }
            const int r = strukture::net::waitIo(fd, false, hasBacklog() ? 0 : 100);
            if ((r & 1) != 0) {
                const long n = strukture::net::recvSome(fd, buf.data(), buf.size());
                if (n > 0) {
                    splitter.append(buf.data(), static_cast<size_t>(n));
                    std::string line;
                    while (splitter.next(line)) gateway.handleLine(*this, line.data(), line.size());
                    if (splitter.overLimit()) {
                        {
                            String whoText;
                            { const ScopedLock gl(gateway.lock); whoText = McpGateway::who(*this); }
                            gateway.note("big", "warn", mcp(whoText + utf8(" sent a request line over 1 MB \xe2\x80\x94 it was refused before it ran, and the connection closed")));
                        }
                        send(replyLine(var(), nullptr, -32600, "a request line is longer than 1 MB"));
                        const uint32 until = Time::getMillisecondCounter() + 1000;
                        while (hasBacklog() && ! done.load() && Time::getMillisecondCounter() < until)
                            if ((strukture::net::waitIo(fd, true, 20) & 2) != 0) flushBacklog();
                        { const ScopedLock sl(writeLock); done = true; }
                        drainUntilClosed(fd, until);
                        break;
                    }
                } else if (n == 0) {
                    eof = true;
                    eofAt = Time::getMillisecondCounter();
                } else if (n == -2) {
                    break;
                }
            } else if ((r & 4) != 0) {
                break;
            }
        }
        const ScopedLock sl(writeLock);                // a reply being written (respond) finishes first; none starts after
        done = true;
        if (socket != nullptr) socket->close();
    }

    const int serial;
    String name;                                   // gateway lock
    const uint32 connectedMs;
    uint32 lastRequestMs = 0;                      // gateway lock
    int64 requestCount = 0;                        // gateway lock
    std::set<String> inFlight;                     // original ids (JSON text), gateway lock
    std::weak_ptr<Client> self;
    const int fd;

private:
    size_t backlogSize() const { return backlog.size() - backlogAt; }
    bool hasBacklog() { const ScopedLock sl(writeLock); return backlogSize() > 0; }
    void flushBacklog() {
        const ScopedLock sl(writeLock);
        while (backlogSize() > 0) {
            const long r = strukture::net::sendSome(fd, backlog.data() + backlogAt, juce::jmin(backlogSize(), static_cast<size_t>(1) << 20));
            if (r < 0) { done = true; break; }
            if (r == 0) break;
            backlogAt += static_cast<size_t>(r);
        }
        if (backlogAt == backlog.size()) { backlog.clear(); backlogAt = 0; }
        else if (backlogAt > (static_cast<size_t>(4) << 20)) { backlog.erase(0, backlogAt); backlogAt = 0; }
    }

    McpGateway& gateway;
    std::unique_ptr<StreamingSocket> socket;
    CriticalSection writeLock;
    std::string backlog;
    size_t backlogAt = 0;
public:
    std::atomic<bool> done { false };
};

// ─── the accept loop ────────────────────────────────────────────────────────

class McpGateway::Listener : public Thread {
public:
    Listener(McpGateway& g, int port) : Thread("StruKture MCP listener"), gateway(g), wantPort(port) {}
    ~Listener() override { close(); stopThread(3000); }

    bool open() {
        if (! socket.createListener(wantPort, "127.0.0.1")) return false;
        boundPort = socket.getBoundPort();
        strukture::net::setNonBlocking(socket.getRawSocketHandle());   // accept never blocks
        return boundPort > 0;
    }
    void close() {
        signalThreadShouldExit();
        const ScopedLock sl(socketLock);
        socket.close();
    }
    int port() const { return boundPort; }

    void run() override {
        while (! threadShouldExit()) {
            gateway.reapClients();
            gateway.drainRefused(false);
            gateway.flushRepeats();
            int handle;
            { const ScopedLock sl(socketLock); handle = socket.getRawSocketHandle(); }
            if (handle < 0) break;
            const int r = strukture::net::waitIo(handle, false, 50);
            if (threadShouldExit()) break;
            if ((r & 1) == 0) { if ((r & 4) != 0) Thread::sleep(20); continue; }
            std::unique_ptr<StreamingSocket> c;
            { const ScopedLock sl(socketLock); c.reset(socket.waitForNextConnection()); }
            if (c != nullptr) gateway.addClient(std::move(c));
        }
    }

private:
    McpGateway& gateway;
    CriticalSection socketLock;
    StreamingSocket socket;
    int wantPort = 0, boundPort = 0;
};

// ─── gateway ────────────────────────────────────────────────────────────────

McpGateway::McpGateway() {
    dispatch = [](std::function<void()> fn) { MessageManager::callAsync(std::move(fn)); };
}
McpGateway::~McpGateway() { stop(); }

bool McpGateway::start(int port, const String& token) {
    stop();
    if (port > 0) {
        // Anything that answers on the port owns it. JUCE sets SO_REUSEADDR only off Windows (juce_Socket.cpp), and on
        // Windows a second listener may still bind 127.0.0.1 while another program holds the port on every address -
        // so connect first: a listener that accepts there is somebody else's.
        StreamingSocket probe;
        if (probe.connect("127.0.0.1", port, 200)) {
            const ScopedLock sl(lock);
            error = "127.0.0.1:" + String(port) + " is already in use (another StruKture window?)";
            return false;
        }
    }
    auto l = std::make_unique<Listener>(*this, port);
    if (! l->open()) {
        const ScopedLock sl(lock);
        error = "could not listen on 127.0.0.1:" + String(port) + " (port in use?)";
        return false;
    }
    {
        const ScopedLock sl(lock);
        listenPort = l->port();
        authToken = token;
        requests = 0;
        error.clear();
    }
    listener = std::move(l);
    listener->startThread();
    return true;
}

void McpGateway::stop() {
    if (listener != nullptr) {
        listener->close();
        listener.reset();
    }
    drainRefused(true);                                // the listener's thread is gone: closes what it was draining
    std::vector<std::shared_ptr<Client>> gone;
    {
        const ScopedLock sl(lock);
        gone.swap(clients);
        pending.clear();
        listenPort = 0;
    }
    for (auto& c : gone) c->done = true;
    gone.clear(); // joins the client threads outside the lock
}

bool McpGateway::isRunning() const { return listener != nullptr && listener->isThreadRunning(); }
int McpGateway::port() const { const ScopedLock sl(lock); return listenPort; }
String McpGateway::token() const { const ScopedLock sl(lock); return authToken; }
int McpGateway::clientCount() const {
    const ScopedLock sl(lock);
    int n = 0;
    for (const auto& c : clients) if (! c->finished()) ++n;
    return n;
}
int64 McpGateway::requestCount() const { const ScopedLock sl(lock); return requests; }
String McpGateway::lastError() const { const ScopedLock sl(lock); return error; }

var McpGateway::status() const {
    auto* o = new DynamicObject();
    o->setProperty("running", isRunning());
    o->setProperty("port", port());
    o->setProperty("token", token());
    o->setProperty("clients", clientCount());
    o->setProperty("requests", static_cast<double>(requestCount()));
    o->setProperty("error", lastError());
    o->setProperty("keepAlive", true);
    Array<var> list;
    {
        const ScopedLock sl(lock);
        const auto now = Time::getMillisecondCounter();
        for (const auto& c : clients) {
            if (c->finished()) continue;
            auto* e = new DynamicObject();
            e->setProperty("serial", c->serial);
            e->setProperty("name", c->name);
            e->setProperty("requests", c->requestCount);
            e->setProperty("inFlight", static_cast<int>(c->inFlight.size()));
            e->setProperty("connectedSec", static_cast<double>(now - c->connectedMs) / 1000.0);
            e->setProperty("lastRequestAgoSec", c->lastRequestMs == 0 ? var() : var(static_cast<double>(now - c->lastRequestMs) / 1000.0));
            list.add(var(e));
        }
    }
    o->setProperty("clientList", list);
    Array<var> ev;
    juce::int64 seq = 0;
    {
        const ScopedLock sl(lock);
        for (const auto& e : events) {
            auto* x = new DynamicObject();
            x->setProperty("seq", e.seq);
            x->setProperty("level", e.level);
            x->setProperty("text", e.text);
            ev.add(var(x));
        }
        seq = eventSeq;
    }
    o->setProperty("events", ev);
    o->setProperty("eventSeq", seq);
    return var(o);
}

String McpGateway::who(const Client& client) {
    return client.name.isNotEmpty() ? client.name : "connection " + String(client.serial);
}

void McpGateway::addEventLocked(const String& level, const String& text) {
    events.push_back({ ++eventSeq, level, text });
    while (static_cast<int>(events.size()) > kEventRing) events.pop_front();
}

// The first of a kind is a line at once; the same kind again within the window is counted, and the count is a line of
// its own when the window closes (flushRepeats, from the listener's loop) - so every refusal is in the LOG within a
// minute, as a line or in a count [0.41.0]. (The count used to wait for a later refusal, and never came.)
bool McpGateway::closeRepeatLocked(Repeat& r) {
    const bool counted = r.unlogged > 0;
    if (counted)
        addEventLocked(r.level, r.text + " (" + String(r.unlogged) + (r.unlogged == 1 ? " more time" : " more times") + " in the minute after the first)");
    r = Repeat {};
    return counted;
}

void McpGateway::noteLocked(const String& key, const String& level, const String& text) {
    const auto now = Time::getMillisecondCounter();
    auto& r = repeats[key];
    if (r.firstMs != 0 && now - r.firstMs < repeatWindowMs) {
        ++r.unlogged;
        r.level = level;
        r.text = text;
        return;
    }
    closeRepeatLocked(r);
    r.firstMs = now == 0 ? 1u : now;
    addEventLocked(level, text);
}

void McpGateway::note(const String& key, const String& level, const String& text) {
    { const ScopedLock sl(lock); noteLocked(key, level, text); }
    postEvent();
}

void McpGateway::flushRepeats() {
    bool added = false;
    {
        const ScopedLock sl(lock);
        const auto now = Time::getMillisecondCounter();
        for (auto it = repeats.begin(); it != repeats.end();) {
            if (it->second.firstMs != 0 && now - it->second.firstMs < repeatWindowMs) { ++it; continue; }
            added = closeRepeatLocked(it->second) || added;
            it = repeats.erase(it);
        }
    }
    if (added) postEvent();
}

void McpGateway::drainRefused(bool all) {
    char buf[16384];
    const auto now = Time::getMillisecondCounter();
    for (auto it = draining.begin(); it != draining.end();) {
        const int fd = it->socket->getRawSocketHandle();
        bool closeIt = all || static_cast<int>(it->untilMs - now) <= 0;
        while (! closeIt) {
            const int r = strukture::net::waitIo(fd, false, 0);
            if ((r & 4) != 0) { closeIt = true; break; }
            if ((r & 1) == 0) break;
            const long n = strukture::net::recvSome(fd, buf, sizeof(buf));
            if (n == 0 || n == -2) closeIt = true;
            if (n <= 0) break;
        }
        if (closeIt) { it->socket->close(); it = draining.erase(it); }
        else ++it;
    }
}

void McpGateway::postEvent() {
    if (! onEvent || ! dispatch) return;
    if (eventPosted.exchange(true)) return;          // one waits already: it reads every event there is by then
    dispatch([this] { eventPosted = false; if (onEvent) onEvent(); });
}

void McpGateway::addClient(std::unique_ptr<StreamingSocket> socket) {
    const int fd = socket->getRawSocketHandle();
    strukture::net::setNonBlocking(fd);
    strukture::net::setNoSigPipe(fd);
    std::shared_ptr<Client> client;
    {
        const ScopedLock sl(lock);
        int live = 0;
        for (const auto& c : clients) if (! c->finished()) ++live;
        if (live < kMaxClients) {
            client = std::make_shared<Client>(*this, std::move(socket), ++nextSerial);
            client->self = client;
            clients.push_back(client);
        } else {
            noteLocked("cap", "warn", mcp(utf8("refused a new connection: ") + String(kMaxClients)
                                          + utf8(" are open already \xe2\x80\x94 close the MCP clients (model sessions) you no longer use")));
        }
    }
    if (client == nullptr) {
        postEvent();
        const auto line = replyLine(var(), nullptr, -32003,
            utf8("StruKture's MCP server already has 32 connections \xe2\x80\x94 close the ones you no longer use"));
        // the line, then a half-close; the listener's loop then reads and drops what the client sends for up to
        // kRefusedDrainMs (draining, below) and closes when the client does: a request sent late - a busy machine, a
        // script that builds it after connecting - still finds the socket open, so no reset takes the line with it
        // [0.41.0] (it was closed 250 ms after the accept)
        const uint32 until = Time::getMillisecondCounter() + 250;
        size_t at = 0;
        while (at < line.size() && Time::getMillisecondCounter() < until) {
            const long r = strukture::net::sendSome(fd, line.data() + at, line.size() - at);
            if (r < 0) break;
            if (r == 0) { strukture::net::waitIo(fd, true, 10); continue; }
            at += static_cast<size_t>(r);
        }
        strukture::net::shutdownSend(fd);
        if (draining.size() >= static_cast<size_t>(kMaxRefusedDraining)) { draining.front().socket->close(); draining.erase(draining.begin()); }
        draining.push_back({ std::move(socket), Time::getMillisecondCounter() + static_cast<uint32>(kRefusedDrainMs) });
        return;
    }
    client->startThread();
}

void McpGateway::reapClients() {
    std::vector<std::shared_ptr<Client>> gone;
    {
        const ScopedLock sl(lock);
        for (auto it = clients.begin(); it != clients.end();) {
            if ((*it)->finished() && ! (*it)->isThreadRunning()) {
                for (auto p = pending.begin(); p != pending.end();) {
                    const auto c = p->second.client.lock();
                    if (c == nullptr || c == *it) p = pending.erase(p); else ++p;
                }
                gone.push_back(*it);
                it = clients.erase(it);
            } else {
                ++it;
            }
        }
    }
    gone.clear();
}

void McpGateway::expirePending(Client& client) {
    std::vector<var> late;
    {
        const ScopedLock sl(lock);
        if (pending.empty()) return;
        const auto now = Time::getMillisecondCounter();
        for (auto p = pending.begin(); p != pending.end();) {
            const auto c = p->second.client.lock();
            if (c.get() == &client && static_cast<int>(now - p->second.startedMs) > pendingTimeoutMs) {
                client.inFlight.erase(p->second.idKey);
                late.push_back(p->second.clientId);
                noteLocked("late:" + who(client) + ":" + p->second.method, "warn",
                           mcp(who(client) + " asked for " + p->second.method + utf8(" and StruKture's interface did not answer within ")
                               + String(pendingTimeoutMs / 1000) + utf8(" s \xe2\x80\x94 the client was told; it may still run")));
                p = pending.erase(p);
            } else {
                ++p;
            }
        }
    }
    if (late.empty()) return;
    postEvent();
    for (const auto& id : late)
        client.send(replyLine(id, nullptr, -32001, "no answer from StruKture's interface within " + String(pendingTimeoutMs / 1000) + " s"));
}

void McpGateway::handleLine(Client& client, const char* data, size_t len) {
    const auto notJson = [&] {
        String w;
        { const ScopedLock sl(lock); w = who(client); }
        note("json", "warn", mcp(w + utf8(" sent a line that is not a JSON object StruKture can read (strict JSON in valid UTF-8, nested at most ") + String(kMaxJsonDepth)
                                 + utf8(" deep) \xe2\x80\x94 refused before it ran")));
        client.send(replyLine(var(), nullptr, -32700, "request is not a JSON object"));
    };
    if (! strukture::net::jsonShapeOk(data, len, kMaxJsonDepth)) { notJson(); return; }
    var req;
    if (JSON::parse(String::fromUTF8(data, static_cast<int>(len)), req).failed() || req.getDynamicObject() == nullptr) { notJson(); return; }
    auto* o = req.getDynamicObject();
    const var id = o->getProperty("id");
    const String method = o->getProperty("method").toString();
    const String token = o->getProperty("token").toString();
    {
        bool refused = false;
        {
            const ScopedLock sl(lock);
            if (client.name.isEmpty()) {
                const auto n = o->getProperty("client");
                if (n.isString()) client.name = n.toString().removeCharacters("\r\n\t").trim().substring(0, 64);
            }
            if (token != authToken || authToken.isEmpty()) {
                refused = true;
                noteLocked("token", "warn", mcp(who(client) + utf8(" sent a wrong token \xe2\x80\x94 refused (an old mcp.json copy? the client reads the discovery file again)")));
            }
        }
        if (refused) {
            postEvent();
            client.send(replyLine(id, nullptr, 401, utf8("bad token \xe2\x80\x94 read it from the discovery file StruKture/mcp.json or Settings \xe2\x80\xba MCP")));
            return;
        }
    }
    if (method == "ping") {
        auto* r = new DynamicObject();
        r->setProperty("ok", true);
        r->setProperty("app", "StruKture");
#ifdef JUCE_APPLICATION_VERSION_STRING
        r->setProperty("version", JUCE_APPLICATION_VERSION_STRING);
#endif
#ifdef STRUKTURE_APP_BUILD_VERSION_STRING
        r->setProperty("build", STRUKTURE_APP_BUILD_VERSION_STRING);
#endif
        r->setProperty("keepAlive", true);
        r->setProperty("client", client.serial);
        const var result(r);
        client.send(replyLine(id, &result, 0, {}));
        return;
    }
    if (id.isVoid() || id.toString().isEmpty() || method.isEmpty()) {
        String w;
        { const ScopedLock sl(lock); w = who(client); }
        note("noid", "warn", mcp(w + utf8(" sent a request with no id or no method \xe2\x80\x94 refused before it ran")));
        client.send(replyLine(id, nullptr, -32600, "id and method are required"));
        return;
    }
    std::string keyText;
    strukture::net::appendJson(keyText, id);
    const String idKey(keyText);
    String fwd;
    Caller caller;
    std::string refusal;
    {
        const ScopedLock sl(lock);
        if (client.inFlight.count(idKey) > 0) {
            noteLocked("dup", "warn", mcp(who(client) + " sent id " + idKey + utf8(" again while the first was still waiting \xe2\x80\x94 the second was refused before it ran")));
            refusal = replyLine(id, nullptr, -32600,
                utf8("id ") + idKey + utf8(" is already waiting for its answer on this connection \xe2\x80\x94 give each request its own id"));
        } else if (static_cast<int>(client.inFlight.size()) >= kMaxInFlightPerClient) {
            noteLocked("inflight", "warn", mcp(who(client) + " has " + String(kMaxInFlightPerClient) + utf8(" requests waiting already \xe2\x80\x94 one more was refused before it ran")));
            refusal = replyLine(id, nullptr, -32005, String(kMaxInFlightPerClient) + " requests are already waiting on this connection");
        }
    }
    if (! refusal.empty()) {
        postEvent();
        client.send(refusal);
        return;
    }
    {
        const ScopedLock sl(lock);
        fwd = "g" + String(client.serial) + "." + String(++nextRequest);
        pending[fwd] = Pending { client.self, id, idKey, method, Time::getMillisecondCounter() };
        client.inFlight.insert(idKey);
        ++requests;
        ++client.requestCount;
        client.lastRequestMs = Time::getMillisecondCounter();
        caller.serial = client.serial;
        caller.name = client.name;
    }
    const var params = o->getProperty("params");
    auto run = [this, fwd, method, params, caller]() {
        if (onRequest) onRequest(fwd, method, params, caller);
        else respond(fwd, {}, "the interface is not listening for MCP requests");
    };
    if (dispatch) dispatch(std::move(run)); else run();
}

void McpGateway::respond(const String& fwd, const var& result, const String& err) {
    std::shared_ptr<Client> client;
    var clientId;
    {
        const ScopedLock sl(lock);
        const auto it = pending.find(fwd);
        if (it == pending.end()) return;
        client = it->second.client.lock();
        clientId = it->second.clientId;
        if (client != nullptr) client->inFlight.erase(it->second.idKey);
        pending.erase(it);
    }
    if (client == nullptr || client->finished()) return;
    client->send(err.isNotEmpty() ? replyLine(clientId, nullptr, -32000, err) : replyLine(clientId, &result, 0, {}));
}
