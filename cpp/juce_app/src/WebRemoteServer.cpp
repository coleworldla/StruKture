// WebRemoteServer.cpp - see the header.

#include "WebRemoteServer.h"

#include "UnrealBridgeWire.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <cmath>

namespace strukture::remote {

using juce::CriticalSection;
using juce::DynamicObject;
using juce::MemoryBlock;
using juce::ScopedLock;
using juce::StreamingSocket;
using juce::String;
using juce::StringArray;
using juce::Thread;
using juce::var;
namespace wire = strukture::unreal::wire;

namespace {

constexpr int kMaxHeadBytes = 8192;
constexpr int kMaxBodyBytes = 16384;
constexpr int kReadDeadlineMs = 2000;
constexpr int kMaxConnections = 16;
constexpr int kMaxPerAddress = 8;           // a browser opens up to 6 at once for one page
constexpr int kLockAfter = 5;            // wrong PINs from one address in a minute
constexpr double kLockMs = 60000.0;
constexpr int kRetireAfter = 20;         // wrong PINs, any address, before the PIN stops working
constexpr double kRatePerSec = 20.0, kRateBurst = 40.0;
constexpr double kCallsPerSec = 8.0, kCallBurst = 8.0;
constexpr size_t kMaxPhones = 32, kMaxEvents = 50;
const char* const kTokenContext = "strukture-remote-1|";

String em() { return String::fromUTF8("\xe2\x80\x94"); }
String gt() { return String::fromUTF8("\xe2\x80\xba"); }

var obj(std::initializer_list<std::pair<const char*, var>> fields) {
    auto* o = new DynamicObject();
    for (const auto& f : fields) o->setProperty(f.first, f.second);
    return var(o);
}

Response json(int status, const var& body) {
    Response r;
    r.status = status;
    const auto text = juce::JSON::toString(body, true);
    r.body.append(text.toRawUTF8(), text.getNumBytesAsUTF8());
    return r;
}

Response fail(int status, const String& code, const var& extra = {}) {
    auto v = obj({ { "error", code } });
    if (auto* x = extra.getDynamicObject())
        for (const auto& p : x->getProperties()) v.getDynamicObject()->setProperty(p.name, p.value);
    return json(status, v);
}

String reason(int status) {
    switch (status) {
        case 200: return "OK";
        case 400: return "Bad Request";
        case 401: return "Unauthorized";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 405: return "Method Not Allowed";
        case 411: return "Length Required";
        case 413: return "Payload Too Large";
        case 415: return "Unsupported Media Type";
        case 421: return "Misdirected Request";
        case 423: return "Locked";
        case 429: return "Too Many Requests";
        case 503: return "Service Unavailable";
        case 504: return "Gateway Timeout";
        default:  return "Error";
    }
}

String mimeFor(const juce::File& f) {
    const auto ext = f.getFileExtension().toLowerCase();
    if (ext == ".html" || ext == ".htm") return "text/html; charset=utf-8";
    if (ext == ".js" || ext == ".mjs")   return "text/javascript; charset=utf-8";
    if (ext == ".css")                   return "text/css; charset=utf-8";
    if (ext == ".json" || ext == ".map") return "application/json; charset=utf-8";
    if (ext == ".webmanifest")           return "application/manifest+json";
    if (ext == ".svg")                   return "image/svg+xml";
    if (ext == ".png")                   return "image/png";
    if (ext == ".ico")                   return "image/x-icon";
    if (ext == ".webp")                  return "image/webp";
    if (ext == ".woff2")                 return "font/woff2";
    if (ext == ".woff")                  return "font/woff";
    if (ext == ".ttf")                   return "font/ttf";
    if (ext == ".txt")                   return "text/plain; charset=utf-8";
    return {};
}

bool parseBody(const String& body, var& out) {
    const auto* p = body.toRawUTF8();
    const auto n = body.getNumBytesAsUTF8();
    if (n == 0 || ! strukture::net::jsonShapeOk(p, n, 8)) return false;
    out = juce::JSON::parse(body);
    return out.getDynamicObject() != nullptr;   // an array is an object to var::isObject
}

String sixDigits() {
    // 32 bits of the OS random source (makeNonce) folded to 000000-999999
    const auto hex = wire::makeNonce().substring(0, 8);
    const auto n = static_cast<juce::uint32>(hex.getHexValue64());
    return String(static_cast<int>(n % 1000000u)).paddedLeft('0', 6);
}

/** Every byte, however the socket takes them (JUCE's non-blocking read leaves it non-blocking: one send may take part). */
bool writeAll(StreamingSocket& c, const juce::MemoryBlock& bytes, int deadlineMs) {
    const auto* p = static_cast<const char*>(bytes.getData());
    size_t left = bytes.getSize();
    const auto until = juce::Time::getMillisecondCounter() + static_cast<juce::uint32>(deadlineMs);
    while (left > 0) {
        if (juce::Time::getMillisecondCounter() >= until) return false;
        const int ready = c.waitUntilReady(false, 100);
        if (ready < 0) return false;
        if (ready == 0) continue;
        const int n = c.write(p, static_cast<int>(juce::jmin(left, static_cast<size_t>(64 * 1024))));
        if (n < 0) return false;
        p += n;
        left -= static_cast<size_t>(n);
    }
    return true;
}

/** Read what a refused connection sent (briefly), so closing it is a close and not a reset. */
void drain(StreamingSocket& c) {
    char buf[2048];
    const auto until = juce::Time::getMillisecondCounter() + 200;
    while (juce::Time::getMillisecondCounter() < until && c.waitUntilReady(true, 50) == 1)
        if (c.read(buf, static_cast<int>(sizeof(buf)), false) <= 0) break;
}

} // namespace

// ─── pure pieces ─────────────────────────────────────────────────────────────

bool parseHead(const String& head, Request& out) {
    StringArray lines;
    lines.addLines(head.upToFirstOccurrenceOf("\r\n\r\n", false, false));
    if (lines.isEmpty()) return false;
    StringArray parts;
    parts.addTokens(lines[0].trim(), " ", "");
    if (parts.size() != 3 || ! parts[2].startsWith("HTTP/1.")) return false;
    out.method = parts[0];
    if (! out.method.containsOnly("ABCDEFGHIJKLMNOPQRSTUVWXYZ")) return false;
    const auto target = parts[1];
    if (! target.startsWithChar('/')) return false;
    out.path = target.upToFirstOccurrenceOf("?", false, false);
    out.query = target.fromFirstOccurrenceOf("?", false, false);
    for (int i = 1; i < lines.size(); ++i) {
        const auto& l = lines[i];
        if (l.trim().isEmpty()) break;
        if (! l.containsChar(':')) return false;
        out.headers.set(l.upToFirstOccurrenceOf(":", false, false).trim().toLowerCase(), l.fromFirstOccurrenceOf(":", false, false).trim());
    }
    return true;
}

MemoryBlock toBytes(const Response& r, const String& path) {
    String head;
    head << "HTTP/1.1 " << r.status << " " << reason(r.status) << "\r\n";
    if (r.contentType.isNotEmpty()) head << "Content-Type: " << r.contentType << "\r\n";
    head << "Content-Length: " << static_cast<juce::int64>(r.body.getSize()) << "\r\n";
    // Vite's hashed assets never change under one name; everything else (the page, the API) is never cached
    head << (path.startsWith("/assets/") && r.status == 200 ? "Cache-Control: public, max-age=31536000, immutable\r\n" : "Cache-Control: no-store\r\n");
    head << "X-Content-Type-Options: nosniff\r\n"
            "Referrer-Policy: no-referrer\r\n"
            "X-Frame-Options: DENY\r\n"
            "Content-Security-Policy: default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'\r\n"
         << r.extraHeaders
         << "Connection: close\r\n\r\n";
    MemoryBlock out;
    out.append(head.toRawUTF8(), head.getNumBytesAsUTF8());
    out.append(r.body.getData(), r.body.getSize());
    return out;
}

String deviceToken(const String& secret, const String& id) {
    return id + "." + wire::hmacSha256Hex(secret, kTokenContext + id);
}

String tokenDevice(const String& secret, const String& token) {
    if (secret.length() < 32) return {};
    const auto id = token.upToFirstOccurrenceOf(".", false, false);
    const auto mac = token.fromFirstOccurrenceOf(".", false, false);
    if (! wire::isLowerHex(id, 16) || ! wire::isLowerHex(mac, 64)) return {};
    return wire::constantTimeEqual(mac, wire::hmacSha256Hex(secret, kTokenContext + id)) ? id : String();
}

juce::File staticFile(const juce::File& root, const String& path) {
    if (root == juce::File() || ! root.isDirectory()) return {};
    String rel = path == "/" ? String("/index.html") : path;
    if (! rel.startsWithChar('/')) return {};
    rel = rel.substring(1);
    // plain names only: no '..', no '%' escapes, no backslash, no drive letters, no hidden files
    if (rel.isEmpty() || ! rel.containsOnly("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-/")) return {};
    StringArray segs;
    segs.addTokens(rel, "/", "");
    for (const auto& s : segs) if (s.isEmpty() || s.startsWithChar('.')) return {};
    const auto f = root.getChildFile(rel);
    if (! f.existsAsFile() || ! f.isAChildOf(root) || mimeFor(f).isEmpty()) return {};
    return f;
}

bool hostAllowed(const String& hostHeader, const String& localIp) {
    auto host = hostHeader.trim().toLowerCase();
    if (host.isEmpty() || host.startsWithChar('[')) return false;
    if (host.containsChar(':')) {
        const auto port = host.fromLastOccurrenceOf(":", false, false);
        if (port.isEmpty() || ! port.containsOnly("0123456789")) return false;
        host = host.upToLastOccurrenceOf(":", false, false);
    }
    std::array<uint8_t, 4> local {};
    if (! wire::parseIpv4(localIp, local)) return false;
    if (local[0] == 127) {
        std::array<uint8_t, 4> h {};
        return host == "localhost" || (wire::parseIpv4(host, h) && h[0] == 127);
    }
    return host == localIp;
}

// ─── listening ───────────────────────────────────────────────────────────────

class WebRemoteServer::Listener : public Thread {
public:
    Listener(WebRemoteServer& s, String addr) : Thread("StruKture WEB REMOTE"), server(s), address(std::move(addr)) {}
    ~Listener() override { close(); stopThread(3000); }

    bool open(int port) { return socket.createListener(port, address); }
    int boundPort() const { return socket.getBoundPort(); }
    void close() { signalThreadShouldExit(); socket.close(); }

    void run() override {
        while (! threadShouldExit()) {
            std::shared_ptr<StreamingSocket> c(socket.waitForNextConnection());
            if (c == nullptr) {
                if (threadShouldExit()) break;
                Thread::sleep(50);
                continue;
            }
            const auto peer = c->getHostName();
            bool take = false;
            {
                const ScopedLock sl(server.lock);
                if (! server.stopping && server.active.load() < kMaxConnections && server.activePerAddress[peer] < kMaxPerAddress) {
                    ++server.active;
                    ++server.activePerAddress[peer];
                    take = true;
                }
            }
            if (! take) {
                drain(*c);
                writeAll(*c, toBytes(fail(503, "busy"), "/api"), 1000);
                c->close();
                continue;
            }
            auto* s = &server;
            Thread::launch([s, c, peer] { s->serve(c, peer); });
        }
    }

private:
    WebRemoteServer& server;
    StreamingSocket socket;
    String address;
};

// ─── server ──────────────────────────────────────────────────────────────────

WebRemoteServer::WebRemoteServer()
    : interfaces([] { return strukture::timecode::listNetInterfaces(); }),
      nowMs([] { return juce::Time::getMillisecondCounterHiRes(); }) {}

WebRemoteServer::~WebRemoteServer() {
    {
        const ScopedLock sl(lock);
        onCall = nullptr;
        onEvent = nullptr;
    }
    stop();
}

bool WebRemoteServer::start(const Config& wanted) {
    stop();
    auto setError = [this](const String& c, const String& text) {
        const ScopedLock sl(lock);
        code = c;
        error = text;
        return false;
    };
    if (wanted.secret.length() < 32) return setError("no-secret", "no pairing secret was given");
    const auto addr = wanted.address.trim();
    if (addr.isEmpty()) return setError("no-interface", "no network is chosen " + em() + " pick one in Settings " + gt() + " WEB REMOTE");

    StringArray listenAddrs;
    String bound;
    if (addr == "all") {
        listenAddrs.add(String());
        bound = "0.0.0.0";
    } else if (addr == "127.0.0.1") {
        listenAddrs.add("127.0.0.1");
        bound = "127.0.0.1";
    } else {
        bool found = false;
        for (const auto& n : interfaces ? interfaces() : std::vector<strukture::timecode::NetInterface> {})
            if (! n.loopback && wire::ipv4Text(n.ip) == addr) found = true;
        if (! found) return setError("interface-missing", "the network adapter " + addr + " is not up " + em() + " plug it in, or choose another network");
        listenAddrs.add(addr);
        listenAddrs.add("127.0.0.1");
        bound = addr;
    }
    // anything that answers on the port owns it (Windows lets a second listener bind a port another holds)
    if (wanted.port > 0) {
        StreamingSocket probe;
        if (probe.connect("127.0.0.1", wanted.port, 200))
            return setError("port-in-use", "port " + String(wanted.port) + " is already in use on this computer (another StruKture, or another program)");
    }
    std::vector<std::unique_ptr<Listener>> made;
    int port = wanted.port;
    for (const auto& a : listenAddrs) {
        auto l = std::make_unique<Listener>(*this, a);
        if (! l->open(port))
            return setError("listen-failed", "could not listen on " + (a.isEmpty() ? String("0.0.0.0") : a) + ":" + String(port));
        if (port == 0) port = l->boundPort();
        made.push_back(std::move(l));
    }
    {
        const ScopedLock sl(lock);
        // FORGET PHONES (a new secret): the phones listed and the PIN go with the old one
        if (config.secret.isNotEmpty() && config.secret != wanted.secret) {
            phones.clear();
            pin = sixDigits();
            pinRetired = false;
            wrongSincePin = 0;
        }
        config = wanted;
        config.address = addr;
        listenPort = port;
        boundAddress = bound;
        error.clear();
        code.clear();
        stopping = false;
        if (pin.isEmpty()) pin = sixDigits();
        failures.clear();
        buckets.clear();
        callBuckets.clear();
        ifaceAt = -1.0e12;
    }
    listeners = std::move(made);
    for (auto& l : listeners) l->startThread();
    return true;   // the page says so in the LOG, with the URL to open
}

void WebRemoteServer::stop() {
    {
        const ScopedLock sl(lock);
        stopping = true;
        for (auto& p : pending) p.second->done.signal();
    }
    for (auto& l : listeners) l->close();
    listeners.clear();
    // a connection thread holds `this`: wait for every one (reads end within 2 s, a relayed call is woken above)
    for (int i = 0; i < 500 && active.load() > 0; ++i) Thread::sleep(10);
    const ScopedLock sl(lock);
    listenPort = 0;
    pending.clear();
    activePerAddress.clear();
}

void WebRemoteServer::setAccess(bool control, bool allowRouted) {
    const ScopedLock sl(lock);
    config.control = control;
    config.allowRouted = allowRouted;
}

String WebRemoteServer::newPin() {
    String made;
    {
        const ScopedLock sl(lock);
        pin = sixDigits();
        pinRetired = false;
        wrongSincePin = 0;
        made = pin;
    }
    note("info", "WEB REMOTE " + em() + " a new PIN; the old one no longer pairs a phone");
    return made;
}

bool WebRemoteServer::isRunning() const { const ScopedLock sl(lock); return ! listeners.empty() && listenPort > 0; }
int WebRemoteServer::port() const { const ScopedLock sl(lock); return listenPort; }
String WebRemoteServer::lastError() const { const ScopedLock sl(lock); return error; }
String WebRemoteServer::errorCode() const { const ScopedLock sl(lock); return code; }

var WebRemoteServer::status() const {
    const ScopedLock sl(lock);
    const double now = nowMs ? nowMs() : 0.0;
    juce::Array<var> list;
    std::vector<std::pair<String, Phone>> sorted(phones.begin(), phones.end());
    std::sort(sorted.begin(), sorted.end(), [](const auto& a, const auto& b) { return a.second.lastSeen > b.second.lastSeen; });
    for (const auto& p : sorted)
        list.add(obj({ { "id", p.first }, { "name", p.second.name }, { "address", p.second.address }, { "agoMs", juce::jmax(0.0, now - p.second.lastSeen) } }));
    juce::Array<var> ev;
    for (const auto& e : events) ev.add(obj({ { "seq", static_cast<double>(e.seq) }, { "level", e.level }, { "text", e.text } }));
    return obj({ { "running", ! listeners.empty() && listenPort > 0 },
                 { "port", listenPort },
                 { "address", boundAddress },
                 { "error", error },
                 { "errorCode", code },
                 { "pin", pin },
                 { "pinRetired", pinRetired },
                 { "access", config.control ? "control" : "view" },
                 { "routed", config.allowRouted },
                 { "phones", list },
                 { "calls", static_cast<double>(calls) },
                 { "events", ev },
                 { "eventSeq", static_cast<double>(eventSeq) } });
}

void WebRemoteServer::publish(const String& snapshotJson) {
    const ScopedLock sl(lock);
    snap = snapshotJson;
}

bool WebRemoteServer::isPending(const String& id) const {
    const ScopedLock sl(lock);
    return pending.count(id) > 0;
}

void WebRemoteServer::respond(const String& id, const var& result, const String& err) {
    const ScopedLock sl(lock);
    const auto it = pending.find(id);
    if (it == pending.end()) return;   // timed out already
    it->second->result = result;
    it->second->error = err;
    it->second->answered = true;
    it->second->done.signal();
}

void WebRemoteServer::note(const String& level, const String& text) {
    std::function<void()> tell;
    {
        const ScopedLock sl(lock);
        events.push_back({ ++eventSeq, level, text });
        if (events.size() > kMaxEvents) events.erase(events.begin());
        tell = onEvent;
    }
    if (tell) tell();
}

// ─── guards ──────────────────────────────────────────────────────────────────

bool WebRemoteServer::lockedOut(const String& address, double now, int& retrySec) {
    const auto it = failures.find(address);
    if (it == failures.end() || it->second.lockedUntil <= now) return false;
    retrySec = static_cast<int>(std::ceil((it->second.lockedUntil - now) / 1000.0));
    return true;
}

void WebRemoteServer::recordFailure(const String& address, double now, bool pinAttempt) {
    String warn;
    {
        const ScopedLock sl(lock);
        auto& f = failures[address];
        f.at.erase(std::remove_if(f.at.begin(), f.at.end(), [now](double t) { return now - t > kLockMs; }), f.at.end());
        f.at.push_back(now);
        if (static_cast<int>(f.at.size()) >= kLockAfter) {
            f.lockedUntil = now + kLockMs;
            f.at.clear();
            warn = "WEB REMOTE " + em() + " " + String(kLockAfter) + " wrong PINs from " + address + " in a minute " + em() + " that address waits 60 s";
        }
        if (pinAttempt && ! pinRetired && ++wrongSincePin >= kRetireAfter) {
            pinRetired = true;
            warn = "WEB REMOTE " + em() + " " + String(kRetireAfter) + " wrong PINs " + em() + " the PIN no longer pairs; NEW PIN in Settings " + gt() + " WEB REMOTE makes another (paired phones keep working)";
        }
        if (failures.size() > 256) {   // forget the oldest addresses that are not locked
            for (auto i = failures.begin(); i != failures.end() && failures.size() > 256;)
                i = (i->second.lockedUntil <= now && i->first != address) ? failures.erase(i) : std::next(i);
        }
    }
    if (warn.isNotEmpty()) note("warn", warn);
}

bool WebRemoteServer::rateOk(const String& address, double now) {
    const ScopedLock sl(lock);
    if (buckets.size() > 256) buckets.clear();
    auto& b = buckets[address];
    if (b.at == 0) b.tokens = kRateBurst;
    else b.tokens = juce::jmin(kRateBurst, b.tokens + (now - b.at) / 1000.0 * kRatePerSec);
    b.at = now;
    if (b.tokens < 1.0) return false;
    b.tokens -= 1.0;
    return true;
}

void WebRemoteServer::seen(const String& id, const String& name, const String& address, double now) {
    const ScopedLock sl(lock);
    auto& p = phones[id];
    if (name.isNotEmpty() || p.name.isEmpty()) p.name = name.isNotEmpty() ? name : "phone " + id.substring(0, 4);
    p.address = address;
    p.lastSeen = now;
    while (phones.size() > kMaxPhones) {
        auto oldest = phones.begin();
        for (auto i = phones.begin(); i != phones.end(); ++i) if (i->second.lastSeen < oldest->second.lastSeen) oldest = i;
        phones.erase(oldest);
    }
}

std::vector<strukture::timecode::NetInterface> WebRemoteServer::currentInterfaces(double now) {
    {
        const ScopedLock sl(lock);
        if (now - ifaceAt < 10000.0) return ifaceCache;
    }
    auto list = interfaces ? interfaces() : std::vector<strukture::timecode::NetInterface> {};
    const ScopedLock sl(lock);
    ifaceCache = list;
    ifaceAt = now;
    return list;
}

// ─── the protocol ────────────────────────────────────────────────────────────

Response WebRemoteServer::handle(const Request& r) {
    const double now = nowMs ? nowMs() : 0.0;
    bool routed;
    {
        const ScopedLock sl(lock);
        routed = config.allowRouted;
    }
    if (! wire::peerAllowed(r.local, r.peer, currentInterfaces(now), routed)) return fail(403, "other-network");
    if (! rateOk(r.peer, now)) return fail(429, "too-fast");
    if (! hostAllowed(r.headers.getValue("host", {}), r.local)) return fail(421, "host");
    if (r.path.startsWith("/api/")) return api(r, now);

    if (r.method != "GET" && r.method != "HEAD") return fail(405, "get-only");
    juce::File root;
    {
        const ScopedLock sl(lock);
        root = config.root;
    }
    const auto f = staticFile(root, r.path);
    if (f == juce::File()) {
        Response nf;
        nf.status = 404;
        nf.contentType = "text/plain; charset=utf-8";
        const String text = root.isDirectory() ? "not here" : "the phone page is missing from this install (UI/remote) " + em() + " reinstall StruKture";
        nf.body.append(text.toRawUTF8(), text.getNumBytesAsUTF8());
        return nf;
    }
    Response ok;
    ok.contentType = mimeFor(f);
    if (! f.loadFileAsData(ok.body)) return fail(404, "unreadable");
    return ok;
}

Response WebRemoteServer::api(const Request& r, double now) {
    const bool post = r.method == "POST";
    if (post) {
        if (! r.headers.getValue("content-type", {}).trim().toLowerCase().startsWith("application/json")) return fail(415, "json-only");
        // a browser names the page that sent a POST: only the phone page itself, served from this Host
        const auto origin = r.headers.getValue("origin", {}).trim();
        if (origin.isNotEmpty() && origin != "http://" + r.headers.getValue("host", {}).trim()) return fail(403, "origin");
    }
    const auto name = wire::sanitize(r.headers.getValue("x-strukture-name", {}), 32);

    if (r.path == "/api/pair") {
        if (! post) return fail(405, "post-only");
        {
            // wrong PINs lock out pairing from that address; phones already paired there keep working
            const ScopedLock sl(lock);
            int retry = 0;
            if (lockedOut(r.peer, now, retry)) return fail(429, "locked", obj({ { "retryAfterSec", retry } }));
        }
        var body;
        if (! parseBody(r.body, body)) return fail(400, "bad-json");
        const auto given = body.getProperty("pin", var()).toString().trim();
        String secret, current;
        bool retired, control;
        {
            const ScopedLock sl(lock);
            secret = config.secret;
            current = pin;
            retired = pinRetired;
            control = config.control;
        }
        if (retired) return fail(423, "pin-retired");
        if (given.length() != 6 || ! given.containsOnly("0123456789") || ! wire::constantTimeEqual(given, current)) {
            recordFailure(r.peer, now, true);
            return fail(403, "wrong-pin");
        }
        const auto id = wire::makeNonce();
        const auto phoneName = wire::sanitize(body.getProperty("name", var()).toString(), 32);
        seen(id, phoneName, r.peer, now);
        note("info", "WEB REMOTE " + em() + " " + (phoneName.isNotEmpty() ? phoneName : "a phone") + " paired from " + r.peer + (control ? " (CONTROL)" : " (VIEW ONLY)"));
        return json(200, obj({ { "token", deviceToken(secret, id) }, { "device", id }, { "access", control ? "control" : "view" } }));
    }

    String secret;
    bool control;
    {
        const ScopedLock sl(lock);
        secret = config.secret;
        control = config.control;
    }
    const auto auth = r.headers.getValue("authorization", {}).trim();
    const auto device = auth.startsWithIgnoreCase("Bearer ") ? tokenDevice(secret, auth.substring(7).trim()) : String();
    // an unsigned or stale token (FORGET PHONES) is not a guess worth a lockout - 256 bits of HMAC are not guessed
    if (device.isEmpty()) return fail(401, "unpaired");
    seen(device, name, r.peer, now);

    if (r.path == "/api/state") {
        if (r.method != "GET") return fail(405, "get-only");
        String s;
        {
            const ScopedLock sl(lock);
            s = snap;
        }
        const String text = "{\"v\":1,\"access\":\"" + String(control ? "control" : "view") + "\",\"device\":\"" + device + "\",\"state\":"
                          + (s.isNotEmpty() ? s : String("null")) + "}";
        Response ok;
        ok.body.append(text.toRawUTF8(), text.getNumBytesAsUTF8());
        return ok;
    }

    if (r.path == "/api/call") {
        if (! post) return fail(405, "post-only");
        if (! control) return fail(403, "view-only");
        {
            const ScopedLock sl(lock);
            if (callBuckets.size() > 256) callBuckets.clear();
            auto& b = callBuckets[device];
            b.tokens = b.at == 0 ? kCallBurst : juce::jmin(kCallBurst, b.tokens + (now - b.at) / 1000.0 * kCallsPerSec);
            b.at = now;
            if (b.tokens < 1.0) return fail(429, "too-fast");
            b.tokens -= 1.0;
        }
        var body;
        if (! parseBody(r.body, body)) return fail(400, "bad-json");
        const auto tool = body.getProperty("tool", var()).toString();
        if (tool.isEmpty() || tool.length() > 40 || ! tool.containsOnly("abcdefghijklmnopqrstuvwxyz_")) return fail(400, "bad-tool");
        const auto args = body.getProperty("args", var());
        if (! args.isVoid() && args.getDynamicObject() == nullptr) return fail(400, "bad-args");

        auto p = std::make_shared<Pending>();
        String id;
        std::function<bool(const var&)> call;
        {
            const ScopedLock sl(lock);
            if (stopping) return fail(503, "stopping");
            id = "r" + String(++nextCall);
            pending[id] = p;
            call = onCall;
            ++calls;
        }
        String shown;
        {
            const ScopedLock sl(lock);
            shown = phones.count(device) ? phones[device].name : device.substring(0, 4);
        }
        const auto payload = obj({ { "id", id }, { "tool", tool }, { "args", args.getDynamicObject() != nullptr ? args : var(new DynamicObject()) },
                                   { "device", device }, { "name", shown }, { "address", r.peer } });
        if (! call || ! call(payload)) {
            const ScopedLock sl(lock);
            pending.erase(id);
            return fail(503, "no-page");
        }
        p->done.wait(callTimeoutMs);
        const ScopedLock sl(lock);
        pending.erase(id);
        if (! p->answered) return fail(504, "timeout");
        if (p->error.isNotEmpty()) return json(200, obj({ { "ok", false }, { "error", p->error } }));
        return json(200, obj({ { "ok", true }, { "result", p->result } }));
    }
    return fail(404, "no-such-api");
}

// ─── one connection ──────────────────────────────────────────────────────────

void WebRemoteServer::serve(std::shared_ptr<StreamingSocket> c, const String& peer) {
    std::string raw;
    char buf[2048];
    const auto deadline = juce::Time::getMillisecondCounter() + kReadDeadlineMs;
    size_t headEnd = std::string::npos;
    while (juce::Time::getMillisecondCounter() < deadline && raw.size() < static_cast<size_t>(kMaxHeadBytes) && ! stopping) {
        if (c->waitUntilReady(true, 100) != 1) continue;
        const int n = c->read(buf, static_cast<int>(sizeof(buf)), false);
        if (n <= 0) break;
        raw.append(buf, static_cast<size_t>(n));
        headEnd = raw.find("\r\n\r\n");
        if (headEnd != std::string::npos) break;
    }
    Response out;
    Request req;
    String path = "/api";
    if (headEnd == std::string::npos || ! parseHead(String::fromUTF8(raw.data(), static_cast<int>(headEnd + 4)), req)) {
        out = fail(400, "bad-request");
    } else {
        path = req.path;
        const auto te = req.headers.getValue("transfer-encoding", {});
        const auto lenText = req.headers.getValue("content-length", "0").trim();
        const auto len = lenText.containsOnly("0123456789") && lenText.length() <= 7 ? lenText.getIntValue() : -1;
        if (te.isNotEmpty()) out = fail(411, "length-required");
        else if (len < 0 || len > kMaxBodyBytes) out = fail(413, "too-large");
        else {
            std::string body = raw.substr(headEnd + 4);
            while (static_cast<int>(body.size()) < len && juce::Time::getMillisecondCounter() < deadline && ! stopping) {
                if (c->waitUntilReady(true, 100) != 1) continue;
                const int n = c->read(buf, static_cast<int>(sizeof(buf)), false);
                if (n <= 0) break;
                body.append(buf, static_cast<size_t>(n));
            }
            if (static_cast<int>(body.size()) < len) out = fail(400, "short-body");
            else {
                body.resize(static_cast<size_t>(len));
                req.body = String::fromUTF8(body.data(), static_cast<int>(body.size()));
                req.peer = peer;
                req.local = strukture::net::localAddressOf(c->getRawSocketHandle());
                out = handle(req);
            }
        }
    }
    auto bytes = toBytes(out, path);
    if (req.method == "HEAD") {
        const auto text = String::fromUTF8(static_cast<const char*>(bytes.getData()), static_cast<int>(bytes.getSize()));
        const auto headOnly = text.upToFirstOccurrenceOf("\r\n\r\n", true, false);
        bytes = MemoryBlock(headOnly.toRawUTF8(), headOnly.getNumBytesAsUTF8());
    }
    writeAll(*c, bytes, 15000);   // a phone on weak Wi-Fi takes the page's script in many sends
    c->close();
    const ScopedLock sl(lock);
    if (--activePerAddress[peer] <= 0) activePerAddress.erase(peer);
    --active;
}

} // namespace strukture::remote
