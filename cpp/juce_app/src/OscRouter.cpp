// OscRouter.cpp — see header for design notes.

// The resolver below uses getaddrinfo directly. JUCE only exposes the socket
// headers to its own native code, so pull them in here — on Windows the
// Winsock pair must precede <windows.h>, hence before the JUCE header.
#if defined(_WIN32)
 #ifndef WIN32_LEAN_AND_MEAN
  #define WIN32_LEAN_AND_MEAN 1
 #endif
 #ifndef NOMINMAX
  #define NOMINMAX 1
 #endif
 #include <winsock2.h>
 #include <ws2tcpip.h>
#else
 #include <netdb.h>
 #include <sys/socket.h>
 #include <sys/types.h>
#endif

#include "OscRouter.h"

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <memory>
#include <thread>
#include <utility>
#include <vector>

namespace strukture {

using juce::var;
using juce::String;
using juce::Array;

// ─── Internal entries ───────────────────────────────────────────────────────

struct OscRouter::SenderEntry {
    enum class Resolve { numeric, pending, ok, failed };

    juce::OSCSender sender;
    juce::String    host;
    int             port = 0;
    // Everything below is guarded by `m` (per entry, so the resolver thread
    // never needs the router); the router's own mutex guards only the map.
    std::mutex      m;
    int             msgsSent = 0;
    int64_t         lastErrorMs = 0;
    juce::String    lastError;
    Resolve         resolve = Resolve::numeric;
    juce::String    ip;              // the numeric address the sender is connected to
    bool            connected = false;
    int64_t         lastAttemptMs = 0;
    int             dropped = 0;     // packets not sent while the host was unresolved
    std::unique_ptr<juce::DatagramSocket> rawSocket;   // messages with true / false tags (encodeMessage)
    double          lastSentMono = 0.0;   // BACKUP's show adapters [0.43.0]: the newest message that left for here
};

/**
 * A UDP receiver that reads raw datagrams on its own thread, so every message carries the
 * sender's address (JUCE's OSCReceiver hides it). Decoded messages are handed to the message
 * thread the way JUCE's MessageLoopCallback does it — one callAsync per datagram — so the
 * consumers (the inbound batch) keep their threading.
 */
class OscRouter::RawReceiver : public juce::Thread {
public:
    RawReceiver(OscRouter& routerIn, juce::String labelIn, int portIn)
        : juce::Thread("StruKture OSC in " + juce::String(portIn)), router(routerIn), label(std::move(labelIn)), port(portIn),
          alive(std::make_shared<std::atomic<bool>>(true)) {}

    ~RawReceiver() override {
        *alive = false;                     // pending callAsync deliveries find the receiver gone
        signalThreadShouldExit();
        if (socket) socket->shutdown();     // wakes waitUntilReady
        stopThread(2000);
    }

    bool bind(juce::String* errorOut) {
        socket = std::make_unique<juce::DatagramSocket>(false);
        if (! socket->bindToPort(port)) {
            if (errorOut) *errorOut = "could not open UDP port " + juce::String(port) + " (in use by another program?)";
            socket.reset();
            return false;
        }
        startThread();
        return true;
    }

    void run() override {
        juce::HeapBlock<char> buffer(65536);
        while (! threadShouldExit()) {
            const int ready = socket->waitUntilReady(true, 100);
            if (ready < 0) { wait(50); continue; }   // shut down or errored: the loop condition ends it
            if (ready == 0) continue;
            juce::String host;
            int remotePort = 0;
            const int n = socket->read(buffer.getData(), 65536, false, host, remotePort);
            if (n <= 0) continue;
            router.noteInbound(host);       // BACKUP's witness: someone on the show network sends here [0.43.0]
            auto msgs = std::make_shared<std::vector<InboundMessage>>();
            if (! OscRouter::decodePacket(buffer.getData(), static_cast<size_t>(n), *msgs, label, host, remotePort) || msgs->empty()) continue;
            juce::MessageManager::callAsync([keep = alive, routerPtr = &router, msgs] {
                if (! *keep) return;
                for (const auto& m : *msgs) routerPtr->deliverInbound(m);
            });
        }
    }

private:
    OscRouter&                             router;
    juce::String                           label;
    int                                    port = 0;
    std::unique_ptr<juce::DatagramSocket>  socket;
    std::shared_ptr<std::atomic<bool>>     alive;
};

struct OscRouter::ReceiverEntry {
    std::unique_ptr<RawReceiver> receiver;
    int                          port = 0;
    juce::String                 label;
};

// Friend-ish access for the listener. Defined here so the header doesn't
// need to expose the inbound dispatch.
namespace {
    int64_t nowMs() {
        using namespace std::chrono;
        return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
    }

    constexpr int64_t kResolveRetryMs = 30000;   // an unresolvable host is tried again this often
}

// Resolve `host` off the message thread and store the numeric result in the
// entry. The entry is held weakly: a destination removed while the lookup
// runs simply drops the result. A resolver can take seconds when the name
// does not exist or the DNS server is away — exactly the case while a host
// is being typed into Settings.
void OscRouter::resolveAsync(std::weak_ptr<SenderEntry> weak, juce::String host, int port) {
        std::thread([weak, host, port] {
            juce::DatagramSocket winsockInit;   // JUCE initialises the socket layer in the first socket it makes
            juce::ignoreUnused(winsockInit);
            addrinfo hints {};
            hints.ai_family   = AF_UNSPEC;
            hints.ai_socktype = SOCK_DGRAM;
            hints.ai_flags    = AI_NUMERICSERV;
            addrinfo* info = nullptr;
            juce::String ip;
            if (::getaddrinfo(host.toRawUTF8(), juce::String(port).toRawUTF8(), &hints, &info) == 0 && info != nullptr) {
                char buf[NI_MAXHOST] = {};
                if (::getnameinfo(info->ai_addr, static_cast<socklen_t>(info->ai_addrlen), buf, sizeof(buf), nullptr, 0, NI_NUMERICHOST) == 0)
                    ip = juce::String(buf);
                ::freeaddrinfo(info);
            }
            if (auto e = weak.lock()) {
                std::lock_guard<std::mutex> l(e->m);
                e->lastAttemptMs = nowMs();
                if (ip.isNotEmpty()) {
                    e->resolve = SenderEntry::Resolve::ok;
                    e->ip = ip;
                    e->lastError = {};
                } else {
                    e->resolve = SenderEntry::Resolve::failed;
                    e->lastError = "host not resolvable: " + host + " (packets are dropped until it is; retried every 30 s)";
                    e->lastErrorMs = nowMs();
                }
            }
        }).detach();
}

bool OscRouter::isNumericHost(const String& hostIn) {
    const auto host = hostIn.trim();
    if (host.isEmpty()) return false;
    if (host.containsChar(':')) {
        // IPv6 literal (a zone index or a dotted IPv4 tail are fine)
        return host.containsOnly("0123456789abcdefABCDEF:.%");
    }
    juce::StringArray parts;
    parts.addTokens(host, ".", "");
    if (parts.size() != 4) return false;
    for (const auto& p : parts) {
        if (p.isEmpty() || p.length() > 3 || ! p.containsOnly("0123456789")) return false;
        if (p.getIntValue() > 255) return false;
    }
    return true;
}

// ─── Construction ───────────────────────────────────────────────────────────

OscRouter::OscRouter(const backup::OutputGate* gateIn) : gate(gateIn) {}
OscRouter::~OscRouter() = default;

void OscRouter::setInboundCallback(InboundCallback cb) {
    std::lock_guard<std::mutex> lock(mutex);
    inboundCb = std::move(cb);
}

void OscRouter::deliverInbound(const InboundMessage& msg) {
    InboundCallback cb;
    {
        std::lock_guard<std::mutex> lock(mutex);
        cb = inboundCb;
    }
    if (cb) cb(msg);
}

// ─── Sender pool ────────────────────────────────────────────────────────────

std::shared_ptr<OscRouter::SenderEntry>
OscRouter::getOrCreateSender(const String& host, int port, String* errorOut) {
    const auto key = (host + ":" + String(port)).toStdString();
    std::lock_guard<std::mutex> lock(mutex);
    auto it = senders.find(key);
    if (it != senders.end()) return it->second;

    auto entry = std::make_shared<SenderEntry>();
    entry->host = host;
    entry->port = port;
    if (isNumericHost(host)) {
        entry->ip = host.trim();
        if (! entry->sender.connect(entry->ip, port)) {
            const auto err = "OSCSender.connect failed for " + host + ":" + String(port);
            entry->lastError = err;
            entry->lastErrorMs = nowMs();
            if (errorOut) *errorOut = err;
            // Cache the failure so callers see it via listSenders, but don't store
            // the entry permanently — let the next send() retry connection.
            return nullptr;
        }
        entry->connected = true;
    } else {
        // a hostname, or an address still being typed: resolve off-thread, send nothing until it is known
        entry->resolve = SenderEntry::Resolve::pending;
        entry->lastAttemptMs = nowMs();
        entry->lastError = "resolving host " + host + "…";
        resolveAsync(entry, host, port);
    }
    senders.emplace(key, entry);
    return entry;
}

// ─── Type coercion ──────────────────────────────────────────────────────────

namespace {
    // { "f": n } / { "i": n } — an argument whose OSC type the page chose explicitly
    bool typedNumber(const var& v, char& tag, double& value) {
        auto* obj = v.getDynamicObject();
        if (obj == nullptr) return false;
        if (obj->hasProperty("f")) { tag = 'f'; value = static_cast<double>(obj->getProperty("f")); return true; }
        if (obj->hasProperty("i")) { tag = 'i'; value = static_cast<double>(obj->getProperty("i")); return true; }
        return false;
    }

    void padTo4(juce::MemoryOutputStream& out) {
        while ((out.getDataSize() & 3) != 0) out.writeByte(0);
    }

    void writeOscString(juce::MemoryOutputStream& out, const String& s) {
        out.write(s.toRawUTF8(), s.getNumBytesAsUTF8());
        out.writeByte(0);
        padTo4(out);
    }
}

juce::OSCArgument OscRouter::toOscArgument(const var& v) {
    char tag = 0; double typed = 0.0;
    if (typedNumber(v, tag, typed)) return tag == 'f' ? juce::OSCArgument(static_cast<float>(typed)) : juce::OSCArgument(static_cast<juce::int32>(typed));
    if (v.isBool())   return juce::OSCArgument(static_cast<bool>(v) ? 1 : 0);  // only reached for a receiver path that cannot take T / F
    if (v.isInt64()) return juce::OSCArgument(static_cast<juce::int32>(static_cast<juce::int64>(v)));
    if (v.isInt())   return juce::OSCArgument(static_cast<juce::int32>(static_cast<int>(v)));
    if (v.isDouble()) return juce::OSCArgument(static_cast<float>(double(v)));
    if (v.isString()) return juce::OSCArgument(v.toString());
    if (v.isArray()) {
        // Flatten arrays as strings — the bridge contract treats nested
        // arrays as out-of-spec; surface the JSON so the user sees something.
        return juce::OSCArgument(juce::JSON::toString(v));
    }
    return juce::OSCArgument(v.toString());
}

bool OscRouter::hasBoolArg(const Array<var>& args) {
    for (const auto& v : args) if (v.isBool()) return true;
    return false;
}

juce::MemoryBlock OscRouter::encodeMessage(const String& address, const Array<var>& args) {
    juce::MemoryOutputStream out;
    writeOscString(out, address);
    String tags(",");
    for (const auto& v : args) {
        char tag = 0; double typed = 0.0;
        if (typedNumber(v, tag, typed)) tags << tag;
        else if (v.isBool()) tags << (static_cast<bool>(v) ? 'T' : 'F');
        else if (v.isInt() || v.isInt64()) tags << 'i';
        else if (v.isDouble()) tags << 'f';
        else tags << 's';
    }
    writeOscString(out, tags);
    for (const auto& v : args) {
        char tag = 0; double typed = 0.0;
        if (typedNumber(v, tag, typed)) {
            if (tag == 'f') out.writeFloatBigEndian(static_cast<float>(typed)); else out.writeIntBigEndian(static_cast<int>(typed));
        }
        else if (v.isBool()) continue;   // T / F carry no bytes
        else if (v.isInt() || v.isInt64()) out.writeIntBigEndian(static_cast<int>(static_cast<juce::int64>(v)));
        else if (v.isDouble()) out.writeFloatBigEndian(static_cast<float>(static_cast<double>(v)));
        else writeOscString(out, v.isArray() ? juce::JSON::toString(v) : v.toString());
    }
    return out.getMemoryBlock();
}

var OscRouter::fromOscArgument(const juce::OSCArgument& a) {
    if (a.isInt32())   return var((int) a.getInt32());
    if (a.isFloat32()) return var((double) a.getFloat32());
    if (a.isString())  return var(a.getString());
    return {};
}

// ─── Public API ─────────────────────────────────────────────────────────────

bool OscRouter::ensureReady(const std::shared_ptr<SenderEntry>& entry, String* errorOut) {
    std::lock_guard<std::mutex> lock(entry->m);
    if (entry->resolve == SenderEntry::Resolve::pending) {
        entry->dropped++;
        if (errorOut) *errorOut = entry->lastError;
        return false;
    }
    if (entry->resolve == SenderEntry::Resolve::failed) {
        entry->dropped++;
        if (nowMs() - entry->lastAttemptMs > kResolveRetryMs) {
            entry->resolve = SenderEntry::Resolve::pending;
            entry->lastAttemptMs = nowMs();
            resolveAsync(entry, entry->host, entry->port);
        }
        if (errorOut) *errorOut = entry->lastError;
        return false;
    }
    if (! entry->connected) {
        // resolved off-thread: the sender is bound here, on the caller's thread
        if (! entry->sender.connect(entry->ip, entry->port)) {
            entry->lastError   = "OSCSender.connect failed for " + entry->ip + ":" + String(entry->port);
            entry->lastErrorMs = nowMs();
            if (errorOut) *errorOut = entry->lastError;
            return false;
        }
        entry->connected = true;
        if (entry->dropped > 0) entry->lastError = String(entry->dropped) + " packets were dropped while " + entry->host + " resolved";
    }
    return true;
}

bool OscRouter::writeRaw(SenderEntry& entry, const juce::MemoryBlock& block, int messages, String* errorOut) {
    juce::DatagramSocket* raw = nullptr;
    {
        std::lock_guard<std::mutex> lock(entry.m);
        if (entry.rawSocket == nullptr) {
            entry.rawSocket = std::make_unique<juce::DatagramSocket>();
            entry.rawSocket->bindToPort(0);
        }
        raw = entry.rawSocket.get();
    }
    const int written = raw->write(entry.ip, entry.port, block.getData(), static_cast<int>(block.getSize()));
    std::lock_guard<std::mutex> lock(entry.m);
    if (written < 0) {
        entry.lastError   = "DatagramSocket.write failed";
        entry.lastErrorMs = nowMs();
        if (errorOut) *errorOut = entry.lastError;
        return false;
    }
    entry.msgsSent += messages;
    entry.lastSentMono = backup::monoNow();
    lastSendMono.store(entry.lastSentMono, std::memory_order_relaxed);
    return true;
}

void OscRouter::noteSent(SenderEntry& entry) {
    const double now = backup::monoNow();
    {
        std::lock_guard<std::mutex> lock(entry.m);
        entry.lastSentMono = now;
    }
    lastSendMono.store(now, std::memory_order_relaxed);
}

std::vector<juce::MemoryBlock> OscRouter::encodeBundles(const std::vector<juce::MemoryBlock>& elements, size_t maxBytes) {
    std::vector<juce::MemoryBlock> out;
    if (elements.empty()) return out;
    // "#bundle\0", a timetag of 1 (immediately), then each element as its int32 size and its bytes
    const auto begin = [](juce::MemoryOutputStream& s) { s.write("#bundle", 8); s.writeInt64BigEndian(1); };
    const auto element = [](juce::MemoryOutputStream& s, const juce::MemoryBlock& e) { s.writeIntBigEndian(static_cast<int>(e.getSize())); s.write(e.getData(), e.getSize()); };
    const size_t head = 16 + 4 + elements[0].getSize();    // the header and the first element, in every part
    juce::MemoryOutputStream cur;
    begin(cur); element(cur, elements[0]);
    size_t size = head, inPart = 0;
    for (size_t i = 1; i < elements.size(); ++i) {
        const size_t add = 4 + elements[i].getSize();
        if (inPart > 0 && size + add > maxBytes) {
            out.push_back(cur.getMemoryBlock());
            cur.reset(); begin(cur); element(cur, elements[0]);
            size = head; inPart = 0;
        }
        element(cur, elements[i]);
        size += add; ++inPart;
    }
    out.push_back(cur.getMemoryBlock());
    return out;
}

int OscRouter::sendBundle(const String& host, int port, const std::vector<BundleMessage>& messages, String* errorOut) {
    // OUTPUT-GATE: G1 - a STANDBY computer sends no bundle; the messages are counted as held [0.43.0]
    if (gate != nullptr && gate->holds(backup::OutPath::osc)) {
        gate->countHeld(backup::OutPath::osc, static_cast<int>(messages.size()));
        return 0;
    }
    if (messages.empty()) return 0;
    auto entry = getOrCreateSender(host, port, errorOut);
    if (! entry || ! ensureReady(entry, errorOut)) return 0;
    std::vector<juce::MemoryBlock> elements;
    elements.reserve(messages.size());
    for (const auto& m : messages) elements.push_back(encodeMessage(m.address, m.args));
    const auto parts = encodeBundles(elements);
    int sent = 0;
    for (size_t p = 0; p < parts.size(); ++p) {
        // the first message rides in every part; count it once
        const int carried = p == 0 ? 1 : 0;
        const size_t elementsInPart = [&] {
            juce::MemoryInputStream in(parts[p], false);
            in.skipNextBytes(16);
            size_t n = 0;
            while (! in.isExhausted()) { const int len = in.readIntBigEndian(); in.skipNextBytes(len); ++n; }
            return n;
        }();
        if (! writeRaw(*entry, parts[p], static_cast<int>(elementsInPart) - 1 + carried, errorOut)) break;
        sent += static_cast<int>(elementsInPart) - 1 + carried;
    }
    return sent;
}

bool OscRouter::send(const String& host, int port,
                     const String& address, const Array<var>& args,
                     String* errorOut) {
    // OUTPUT-GATE: G1 - a STANDBY computer sends nothing: counted as held, answered as sent (EngineRuntimeOsc logs nothing) [0.43.0]
    if (gate != nullptr && gate->holds(backup::OutPath::osc)) {
        gate->countHeld(backup::OutPath::osc, 1);
        return true;
    }
    auto entry = getOrCreateSender(host, port, errorOut);
    if (! entry) return false;
    if (! ensureReady(entry, errorOut)) return false;

    if (hasBoolArg(args)) {
        // true / false type tags: JUCE's OSCSender cannot carry them, so the packet is built here
        return writeRaw(*entry, encodeMessage(address, args), 1, errorOut);
    }

    juce::OSCMessage msg{juce::OSCAddressPattern(address)};
    for (const auto& v : args) msg.addArgument(toOscArgument(v));

    if (! entry->sender.send(msg)) {
        std::lock_guard<std::mutex> lock(entry->m);
        entry->lastError   = "OSCSender.send returned false";
        entry->lastErrorMs = nowMs();
        if (errorOut) *errorOut = entry->lastError;
        return false;
    }
    {
        std::lock_guard<std::mutex> lock(entry->m);
        entry->msgsSent++;
    }
    noteSent(*entry);
    return true;
}

int OscRouter::sendBatch(const Array<var>& messages, String* errorOut, bool* heldOut) {
    // OUTPUT-GATE: G1 - held before the loop: every message counted, no error, nothing sent [0.43.0]
    if (heldOut != nullptr) *heldOut = false;
    if (gate != nullptr && gate->holds(backup::OutPath::osc)) {
        gate->countHeld(backup::OutPath::osc, messages.size());
        if (heldOut != nullptr) *heldOut = true;
        if (errorOut != nullptr) errorOut->clear();
        return 0;
    }
    int sent = 0;
    String firstErr;
    const auto argsOf = [](juce::DynamicObject* obj) {
        const var argsVar = obj->getProperty("args");
        Array<var> args;
        if (argsVar.isArray()) args = *argsVar.getArray();
        return args;
    };
    // a "bundle" number groups a run of messages to one host:port into one OSC bundle; none = one datagram each
    const auto bundleOf = [](juce::DynamicObject* obj) { const var b = obj->getProperty("bundle"); return b.isVoid() || b.isUndefined() ? (juce::int64) -1 : (juce::int64) b; };
    for (int i = 0; i < messages.size(); ++i) {
        auto* obj = messages[i].getDynamicObject();
        if (obj == nullptr) continue;
        const auto host = obj->getProperty("host").toString();
        const int  port = (int) obj->getProperty("port");
        const auto id   = bundleOf(obj);
        String e;
        if (id >= 0) {
            std::vector<BundleMessage> run;
            int j = i;
            for (; j < messages.size(); ++j) {
                auto* o = messages[j].getDynamicObject();
                if (o == nullptr || bundleOf(o) != id || o->getProperty("host").toString() != host || (int) o->getProperty("port") != port) break;
                run.push_back({ o->getProperty("address").toString(), argsOf(o) });
            }
            const int n = sendBundle(host, port, run, &e);
            sent += n;
            if (n < (int) run.size() && firstErr.isEmpty()) firstErr = e;
            i = j - 1;
            continue;
        }
        if (send(host, port, obj->getProperty("address").toString(), argsOf(obj), &e)) ++sent;
        else if (firstErr.isEmpty()) firstErr = e;
    }
    if (errorOut) *errorOut = firstErr;
    return sent;
}

bool OscRouter::openReceiver(int localPort, const String& label, String* errorOut) {
    std::lock_guard<std::mutex> lock(mutex);
    if (receivers.count(localPort)) return true;  // already open

    auto entry = std::make_unique<ReceiverEntry>();
    entry->port  = localPort;
    entry->label = label.isNotEmpty() ? label : ("0.0.0.0:" + String(localPort));
    entry->receiver = std::make_unique<RawReceiver>(*this, entry->label, localPort);
    if (! entry->receiver->bind(errorOut)) return false;
    receivers.emplace(localPort, std::move(entry));
    return true;
}

bool OscRouter::closeReceiver(int localPort) {
    std::unique_ptr<ReceiverEntry> gone;
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto it = receivers.find(localPort);
        if (it == receivers.end()) return false;
        gone = std::move(it->second);
        receivers.erase(it);
    }
    gone.reset();   // stops the thread outside the lock
    return true;
}

// ─── OSC decoding (raw datagrams → messages) ─────────────

namespace {
struct OscReader {
    const uint8_t* p;
    size_t n;
    size_t pos = 0;

    bool str(String& out) {
        const size_t start = pos;
        while (pos < n && p[pos] != 0) ++pos;
        if (pos >= n) return false;                              // no terminator
        out = String::fromUTF8(reinterpret_cast<const char*>(p + start), static_cast<int>(pos - start));
        pos = (pos + 4) & ~static_cast<size_t>(3);               // the null plus padding to 4
        return pos <= n;
    }
    bool u32(uint32_t& v) {
        if (pos + 4 > n) return false;
        v = (static_cast<uint32_t>(p[pos]) << 24) | (static_cast<uint32_t>(p[pos + 1]) << 16) | (static_cast<uint32_t>(p[pos + 2]) << 8) | p[pos + 3];
        pos += 4;
        return true;
    }
    bool i32(int32_t& v) { uint32_t u; if (! u32(u)) return false; v = static_cast<int32_t>(u); return true; }
    bool f32(float& v)   { uint32_t u; if (! u32(u)) return false; std::memcpy(&v, &u, 4); return true; }
    bool u64(uint64_t& v) { uint32_t hi, lo; if (! u32(hi) || ! u32(lo)) return false; v = (static_cast<uint64_t>(hi) << 32) | lo; return true; }
    bool f64(double& v)  { uint64_t u; if (! u64(u)) return false; std::memcpy(&v, &u, 8); return true; }
    bool blob() {
        int32_t len;
        if (! i32(len) || len < 0 || pos + static_cast<size_t>(len) > n) return false;
        pos = (pos + static_cast<size_t>(len) + 3) & ~static_cast<size_t>(3);
        return pos <= n;
    }
};

bool decodeOsc(const uint8_t* data, size_t size, std::vector<strukture::OscRouter::InboundMessage>& out,
               const String& label, const String& remoteHost, int remotePort, int depth) {
    if (size < 4 || depth > 8) return false;
    if (size >= 16 && std::memcmp(data, "#bundle", 8) == 0) {
        OscReader r { data, size, 16 };                          // "#bundle\0" + 8-byte time tag
        while (r.pos < size) {
            int32_t len;
            if (! r.i32(len) || len < 0 || r.pos + static_cast<size_t>(len) > size) return false;
            if (! decodeOsc(data + r.pos, static_cast<size_t>(len), out, label, remoteHost, remotePort, depth + 1)) return false;
            r.pos += static_cast<size_t>(len);
        }
        return true;
    }
    if (data[0] != '/') return false;
    OscReader r { data, size };
    String address;
    if (! r.str(address)) return false;
    strukture::OscRouter::InboundMessage m;
    m.sourceLabel = label;
    m.address     = address;
    m.remoteHost  = remoteHost;
    m.remotePort  = remotePort;
    if (r.pos < size) {
        String tags;
        if (! r.str(tags) || ! tags.startsWithChar(',')) return false;
        for (int i = 1; i < tags.length(); ++i) {
            switch (static_cast<char>(tags[i])) {
                case 'i': { int32_t v; if (! r.i32(v)) return false; m.args.add(var(static_cast<int>(v))); break; }
                case 'f': { float v;   if (! r.f32(v)) return false; m.args.add(var(static_cast<double>(v))); break; }
                case 's': case 'S': { String v; if (! r.str(v)) return false; m.args.add(var(v)); break; }
                case 'b': { if (! r.blob()) return false; m.args.add(var()); break; }
                case 'T': m.args.add(var(true));  break;
                case 'F': m.args.add(var(false)); break;
                case 'N': case 'I': m.args.add(var()); break;
                case 'd': { double v; if (! r.f64(v)) return false; m.args.add(var(v)); break; }
                case 'h': case 't': { uint64_t v; if (! r.u64(v)) return false; m.args.add(var(static_cast<juce::int64>(v))); break; }
                case 'c': { int32_t v; if (! r.i32(v)) return false; m.args.add(var(String::charToString(static_cast<juce::juce_wchar>(v)))); break; }
                case 'r': case 'm': { int32_t v; if (! r.i32(v)) return false; m.args.add(var(static_cast<int>(v))); break; }
                default: return false;                            // an unknown tag: the layout past it is unknowable
            }
        }
    }
    out.push_back(std::move(m));
    return true;
}
} // namespace

bool OscRouter::decodePacket(const void* data, size_t size, std::vector<InboundMessage>& out,
                             const String& label, const String& remoteHost, int remotePort) {
    if (data == nullptr) return false;
    const size_t before = out.size();
    if (decodeOsc(static_cast<const uint8_t*>(data), size, out, label, remoteHost, remotePort, 0)) return true;
    out.resize(before);                                          // a bad bundle element drops the whole datagram
    return false;
}

std::vector<OscRouter::SenderInfo> OscRouter::listSenders() const {
    std::vector<SenderInfo> out;
    std::lock_guard<std::mutex> lock(mutex);
    out.reserve(senders.size());
    for (const auto& kv : senders) {
        auto& s = *kv.second;
        std::lock_guard<std::mutex> l(s.m);
        out.push_back({ s.host, s.port, s.msgsSent, s.lastErrorMs, s.lastError });
    }
    return out;
}

void OscRouter::noteInbound(const String& host) {
    if (host.isEmpty()) return;
    const double now = backup::monoNow();
    std::lock_guard<std::mutex> lock(seenMutex);
    inboundHosts[host] = now;
    // a network of short-lived senders (DHCP, phones): keep the 64 newest
    while (inboundHosts.size() > 64) {
        auto oldest = inboundHosts.begin();
        for (auto it = inboundHosts.begin(); it != inboundHosts.end(); ++it)
            if (it->second < oldest->second) oldest = it;
        inboundHosts.erase(oldest);
    }
}

std::vector<OscRouter::Seen> OscRouter::inboundSeen() const {
    std::lock_guard<std::mutex> lock(seenMutex);
    std::vector<Seen> out;
    out.reserve(inboundHosts.size());
    for (const auto& kv : inboundHosts) out.push_back({ kv.first, kv.second });
    return out;
}

std::vector<OscRouter::Seen> OscRouter::outboundTargets() const {
    std::vector<std::shared_ptr<SenderEntry>> entries;
    {
        std::lock_guard<std::mutex> lock(mutex);
        for (const auto& kv : senders) entries.push_back(kv.second);
    }
    std::vector<Seen> out;
    for (const auto& e : entries) {
        std::lock_guard<std::mutex> l(e->m);
        if (e->lastSentMono <= 0.0 || e->ip.isEmpty()) continue;
        // loopback and the limited broadcast name no show adapter
        if (e->ip.startsWith("127.") || e->ip == "255.255.255.255" || e->ip == "::1") continue;
        out.push_back({ e->ip, e->lastSentMono });
    }
    return out;
}

void OscRouter::syncDestinations(const var& destinationsJson) {
    // Pre-warm senders for every enabled destination so the first send() in
    // EngineRuntimeOsc's tight loop doesn't pay for socket setup. We don't
    // tear down stale entries — UDP sockets are cheap and a destination
    // returning later (DHCP shuffle, app restart) reuses its existing entry.
    if (! destinationsJson.isArray()) return;
    for (const auto& d : *destinationsJson.getArray()) {
        auto* obj = d.getDynamicObject();
        if (! obj) continue;
        const bool enabled = obj->hasProperty("enabled") ? (bool) obj->getProperty("enabled") : true;
        if (! enabled) continue;
        const String host = obj->getProperty("host").toString();
        const int    port = (int) obj->getProperty("port");
        if (host.isEmpty() || port <= 0) continue;
        getOrCreateSender(host, port, /*errorOut*/ nullptr);
    }
}

} // namespace strukture
