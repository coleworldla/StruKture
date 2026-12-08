#include "NotchLinkServer.h"

#include <chrono>
#include <cmath>

namespace strukture::notch {

using juce::DynamicObject;
using juce::JSON;
using juce::MemoryBlock;
using juce::ScopedLock;
using juce::StreamingSocket;
using juce::String;
using juce::StringArray;
using juce::Thread;
using juce::Time;
using juce::var;

namespace {
    var object(std::initializer_list<std::pair<juce::Identifier, var>> props) {
        DynamicObject::Ptr o = new DynamicObject();
        for (const auto& p : props) o->setProperty(p.first, p.second);
        return var(o.get());
    }

    MemoryBlock httpBytes(const String& status, const String& contentType, const String& body) {
        const auto bytes = body.toRawUTF8();
        const auto len = strlen(bytes);
        String head;
        head << "HTTP/1.1 " << status << "\r\n"
             << "Content-Type: " << contentType << "\r\n"
             << "Content-Length: " << static_cast<int>(len) << "\r\n"
             << "Cache-Control: no-store\r\n"
             << "Access-Control-Allow-Origin: *\r\n"
             << "Connection: close\r\n\r\n";
        MemoryBlock out;
        out.append(head.toRawUTF8(), strlen(head.toRawUTF8()));
        if (len > 0) out.append(bytes, len);
        return out;
    }
    MemoryBlock json(const String& status, const var& v) { return httpBytes(status, "application/json; charset=utf-8", JSON::toString(v, true)); }

    // a query value as the node sent it: numbers as numbers, everything else as text
    var queryNumber(const String& s) {
        const auto t = s.trim();
        if (t.isEmpty() || ! t.containsOnly("-+.0123456789eE")) return var(t);
        if (t.containsAnyOf(".eE")) return var(t.getDoubleValue());
        return var(static_cast<juce::int64>(t.getLargeIntValue()));
    }

    double steadySeconds() {
        return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
    }
}

class NotchLinkServer::Listener : public Thread {
public:
    explicit Listener(NotchLinkServer& o) : Thread("StruKture Notch link"), owner(o) {}
    ~Listener() override { close(); stopThread(3000); }

    bool open(int port) {
        if (! socket.createListener(port, "127.0.0.1")) return false;    // loopback only
        bound = socket.getBoundPort();
        return bound > 0;
    }
    void close() { signalThreadShouldExit(); socket.close(); }
    int port() const { return bound; }

    void run() override {
        while (! threadShouldExit()) {
            std::unique_ptr<StreamingSocket> c(socket.waitForNextConnection());
            if (c == nullptr) { if (threadShouldExit()) break; Thread::sleep(20); continue; }
            // one short-lived thread per request: Notch's synchronous transport read (while paused) must never queue
            // behind a slow lanes answer
            std::shared_ptr<StreamingSocket> conn(c.release());
            NotchLinkServer* target = &owner;
            Thread::launch([target, conn] { target->serve(*conn); conn->close(); });
        }
    }

private:
    NotchLinkServer& owner;
    StreamingSocket socket;
    int bound = 0;
};

NotchLinkServer::NotchLinkServer()
    : wallClock([] { return static_cast<double>(Time::currentTimeMillis()) / 1000.0; }),
      monoClock([] { return steadySeconds(); }) {}

NotchLinkServer::~NotchLinkServer() {
    stop();
    for (int i = 0; i < 300 && inFlight.load() > 0; ++i) Thread::sleep(10);     // let a request in flight finish
}

bool NotchLinkServer::start(int port, String& err) {
    stop();
    auto l = std::make_unique<Listener>(*this);
    if (! l->open(port)) {
        err = port > 0 ? "Port " + String(port) + " is already in use on this computer - most likely another Notch bridge: the Notch "
                         "kit's strukture_notch.py serve, or a second StruKture. The StruKture Link node only knows this port: stop "
                         "the other one, then switch TEST LIVE on again."
                       : "Could not open a local port for the Notch live link.";
        const ScopedLock sl(lock);
        error = err;
        return false;
    }
    {
        const ScopedLock sl(lock);
        boundPort = l->port();
        error.clear();
    }
    l->startThread();
    listener = std::move(l);
    return true;
}

void NotchLinkServer::stop() {
    if (listener != nullptr) { listener->close(); listener.reset(); }
    const ScopedLock sl(lock);
    boundPort = 0;
}

bool NotchLinkServer::isRunning() const { return listener != nullptr; }
int NotchLinkServer::port() const { const ScopedLock sl(lock); return boundPort; }

void NotchLinkServer::setCode(const String& js) { const ScopedLock sl(lock); code = js; }

void NotchLinkServer::setLanes(const String& bodyJson, const String& version) {
    const ScopedLock sl(lock);
    lanesBody = bodyJson;
    lanesVersion = version;
}

void NotchLinkServer::setLive(bool on) { const ScopedLock sl(lock); live = on; }
bool NotchLinkServer::isLive() const { const ScopedLock sl(lock); return live; }

void NotchLinkServer::setTransport(const var& t) {
    const auto num = [&t](const char* key, double fallback) {
        const auto v = t.getProperty(key, var());
        const double d = v.isVoid() ? fallback : static_cast<double>(v);
        return std::isfinite(d) ? d : fallback;
    };
    const ScopedLock sl(lock);
    anchorPosition = juce::jmax(0.0, num("positionSec", 0.0));
    anchorMono = monoClock();
    rate = juce::jlimit(0.01, 4.0, num("rate", 1.0));
    duration = juce::jmax(0.0, num("durationSec", 0.0));
    playing = static_cast<bool>(t.getProperty("playing", false));
    loopStart = num("loopStartSec", 0.0);
    loopEnd = num("loopEndSec", 0.0);
    looping = static_cast<bool>(t.getProperty("loopEnabled", false)) && loopEnd > loopStart;
    song = t.getProperty("song", var());
    hasTransport = true;
}

double NotchLinkServer::positionAt(double mono) const {
    const ScopedLock sl(lock);
    double p = anchorPosition;
    if (playing) {
        p += juce::jmax(0.0, mono - anchorMono) * rate;
        if (looping && p >= loopEnd && anchorPosition < loopEnd) p = loopStart + std::fmod(p - loopStart, loopEnd - loopStart);
    }
    return duration > 0.0 ? juce::jlimit(0.0, duration, p) : juce::jmax(0.0, p);
}

var NotchLinkServer::transportVar() const {
    const double mono = monoClock();
    const double wall = wallClock();
    const auto position = positionAt(mono);
    const ScopedLock sl(lock);
    return object({ { "live", live }, { "playing", playing && hasTransport }, { "positionSec", position },
                    { "loop", object({ { "enabled", looping }, { "startSec", loopStart }, { "endSec", loopEnd } }) },
                    { "rate", rate }, { "song", song }, { "wallSec", wall } });
}

var NotchLinkServer::helloVar(double mono) const {
    // (lock held by the caller)
    DynamicObject::Ptr o = new DynamicObject();
    if (auto* h = hello.getDynamicObject()) for (const auto& p : h->getProperties()) o->setProperty(p.name, p.value);
    const double age = helloMono < 0 ? -1.0 : mono - helloMono;
    // while Notch is paused its node sends no heartbeat (its frames stop) but still reads the playhead from a Timer
    const double readAge = nodeReadMono < 0 || helloMono < 0 ? -1.0 : mono - nodeReadMono;
    const bool beating = age >= 0 && age < 3.0, reading = readAge >= 0 && readAge < 3.0;
    o->setProperty("secondsAgo", age < 0 ? var() : var(std::round(age * 10.0) / 10.0));
    o->setProperty("connected", beating || reading);
    o->setProperty("paused", ! beating && reading);
    return var(o.get());
}

var NotchLinkServer::status() const {
    const double mono = monoClock();
    const ScopedLock sl(lock);
    DynamicObject::Ptr servedObj = new DynamicObject();
    for (const auto& s : served) servedObj->setProperty(s.first, s.second);
    return object({ { "running", listener != nullptr }, { "live", live }, { "port", boundPort }, { "error", error },
                    { "lanesVersion", lanesVersion }, { "hasCode", code.isNotEmpty() }, { "hasLanes", lanesBody.isNotEmpty() },
                    { "served", var(servedObj.get()) },
                    { "lastRequestAgoSec", lastRequestMono < 0 ? var() : var(mono - lastRequestMono) },
                    { "transportAgoSec", hasTransport ? var(mono - anchorMono) : var() },
                    { "notch", helloVar(mono) } });
}

MemoryBlock NotchLinkServer::respond(const String& requestHead) {
    const auto firstLine = requestHead.upToFirstOccurrenceOf("\r\n", false, false).upToFirstOccurrenceOf("\n", false, false);
    StringArray parts;
    parts.addTokens(firstLine, " ", "");
    const String method = parts.size() > 0 ? parts[0] : String();
    String path = parts.size() > 1 ? parts[1] : "/";
    const String query = path.fromFirstOccurrenceOf("?", false, false);
    path = path.upToFirstOccurrenceOf("?", false, false);
    const auto queryValue = [&query](const String& key) -> String {
        StringArray kv;
        kv.addTokens(query, "&", "");
        for (const auto& p : kv)
            if (p.upToFirstOccurrenceOf("=", false, false) == key)
                return juce::URL::removeEscapeChars(p.fromFirstOccurrenceOf("=", false, false).replace("+", " "));
        return {};
    };
    const auto count = [this](const String& what) {
        const ScopedLock sl(lock);
        ++served[what];
        lastRequestMono = monoClock();
    };
    if (method != "GET" && method != "HEAD")
        return json("405 Method Not Allowed", object({ { "error", "GET only (an NFetch POST crashed NotchRenderNodeCLI)" } }));

    if (path == "/notch/link.js") {
        count("code");
        const ScopedLock sl(lock);
        if (code.isEmpty()) return json("503 Service Unavailable", object({ { "error", "StruKture has not loaded the link code yet" } }));
        return httpBytes("200 OK", "application/javascript; charset=utf-8", code);
    }
    if (path == "/notch/lanes") {
        count("lanes");
        const auto v = queryValue("v");
        const ScopedLock sl(lock);
        if (lanesBody.isEmpty())
            return json("503 Service Unavailable", object({ { "error", "StruKture has no song with lanes for Notch yet" } }));
        if (v.isNotEmpty() && v == lanesVersion)
            return json("200 OK", object({ { "version", lanesVersion }, { "unchanged", true } }));
        return httpBytes("200 OK", "application/json; charset=utf-8", lanesBody);
    }
    if (path == "/notch/transport") {
        count("transport");
        { const ScopedLock sl(lock); nodeReadMono = monoClock(); }
        return json("200 OK", transportVar());
    }
    if (path == "/notch/hello") {
        count("hello");
        DynamicObject::Ptr h = new DynamicObject();
        StringArray kv;
        kv.addTokens(query, "&", "");
        for (const auto& p : kv) {
            const auto key = p.upToFirstOccurrenceOf("=", false, false);
            if (key.isEmpty() || key == "c" || key == "missing" || key == "v" || key == "notch") continue;
            h->setProperty(key, queryNumber(juce::URL::removeEscapeChars(p.fromFirstOccurrenceOf("=", false, false))));
        }
        h->setProperty("composition", queryValue("c"));
        h->setProperty("version", queryValue("v"));
        h->setProperty("notch", queryValue("notch"));
        juce::Array<var> missing;
        for (const auto& m : StringArray::fromTokens(queryValue("missing"), "|", "")) if (m.isNotEmpty()) missing.add(m);
        h->setProperty("missing", missing);
        {
            const ScopedLock sl(lock);
            hello = var(h.get());
            helloMono = monoClock();
        }
        return json("200 OK", object({ { "ok", true } }));
    }
    if (path == "/notch/status" || path == "/notch/health") {
        count("status");
        auto s = status();
        if (auto* o = s.getDynamicObject()) o->setProperty("transport", transportVar());
        return json("200 OK", s);
    }
    return json("404 Not Found", object({ { "error", "unknown path - /notch/link.js, /notch/lanes, /notch/transport, /notch/hello, /notch/status" } }));
}

void NotchLinkServer::serve(StreamingSocket& connection) {
    struct InFlight { std::atomic<int>& n; explicit InFlight(std::atomic<int>& c) : n(c) { ++n; } ~InFlight() { --n; } } guard(inFlight);
    String head;
    char buf[2048];
    const auto deadline = Time::getMillisecondCounter() + 1500;
    while (Time::getMillisecondCounter() < deadline && head.length() < 16384) {
        if (connection.waitUntilReady(true, 200) != 1) continue;
        const int n = connection.read(buf, static_cast<int>(sizeof(buf)) - 1, false);
        if (n <= 0) break;
        head += String::fromUTF8(buf, n);
        if (head.contains("\r\n\r\n") || head.contains("\n\n")) break;
    }
    if (head.isEmpty()) return;
    const auto reply = respond(head);
    connection.write(reply.getData(), static_cast<int>(reply.getSize()));
}

} // namespace strukture::notch
