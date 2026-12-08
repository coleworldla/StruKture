// ShotzBridgeServer.cpp - see the header. [0.51.0]
//
// The UNREAL BRIDGE's skeleton (UnrealBridgeServer.cpp), copied: the listener, the pending caps, the lockouts and the
// refusal de-duplication, the subnet rule, the per-connection run loop and its deadlines, the handshake, the time replies,
// the transport anchor and its back-dating, the pump's tick and stale rule, the token file, the reaper, the event ring.
// What is the SHOTZ BRIDGE's own: the ordered changes, the role rule, mirror / show / info / feed, the feeder, status in.
//
// The rule written at the top of every socket user: these sockets are read only with net::recvSome after net::waitIo
// said readable; StreamingSocket::read(..., true) is never called on them (it would switch a Windows socket back to
// blocking).
//
// Locks: State::lock (a juce::CriticalSection) guards every piece of server state and each session's connections
// vector; each Connection's sendMutex guards its outbound queues and its raw sends. Never both at once: snapshot under
// the lock, release it, then work per connection under its own sendMutex. No JSON parse, file read or socket call under
// State::lock.
//
// Order (protocol sections 8, 9, 12): a change (a page push that moves the playhead, the gate, a role change, a seed, the
// page going stale) builds its line at once under State::lock, with the next seq, and appends it to State::outbox. Only
// the pump queues transport, mirror and role lines on the connections: it takes the outbox and builds the tick in one
// locked section, then hands them out in that order. So every change is its own line, in order; a role line that makes
// this computer serve `mirror` drops the transport lines still queued before it goes; a change line drops a tick still
// waiting (it is older), so seq always rises on a connection.

#ifdef _WIN32
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <winsock2.h>
 #include <ws2tcpip.h>
 #include <windows.h>
#else
 #include <arpa/inet.h>
 #include <netinet/in.h>
 #include <netinet/tcp.h>
 #include <sys/socket.h>
#endif

#include "ShotzBridgeServer.h"
#include "net/NetCategory.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <deque>
#include <limits>
#include <map>
#include <mutex>
#include <set>
#include <thread>

namespace strukture::shotz {

using juce::Array;
using juce::DynamicObject;
using juce::File;
using juce::ScopedLock;
using juce::String;
using juce::StringArray;
using juce::var;
using juce::int64;
using strukture::timecode::NetInterface;
using wire::Line;

namespace {
    // UTF-8 pieces of the LOG texts (the source stays ASCII; juce::String(const char*) takes ASCII only)
    #define SB_EM "\xe2\x80\x94"
    #define SB_DOT "\xc2\xb7"
    #define SB_GT "\xe2\x80\xba"
    String T(const char* utf8) { return String::fromUTF8(utf8); }
    String sb(const String& tail) { return T("SHOTZ BRIDGE " SB_EM " ") + tail; }
    String settingsPath() { return T("Settings " SB_GT " SHOTZ BRIDGE"); }

    constexpr double kNaN = std::numeric_limits<double>::quiet_NaN();

    double steadySeconds() {
        return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
    }
    double wallSeconds() {
        return std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count();
    }
    String secText(double s) {
        if (std::abs(s - std::round(s)) < 1e-9) return String(static_cast<int64>(std::llround(s)));
        return String(s, 1);
    }
    var obj() { return var(new DynamicObject()); }
    void put(var& o, const char* key, const var& v) { if (auto* d = o.getDynamicObject()) d->setProperty(key, v); }
    var num(double v) { return std::isfinite(v) ? var(v) : var(); }
    var strArray(const StringArray& a) { Array<var> out; for (const auto& x : a) out.add(x); return var(out); }
    bool isNumber(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
    String quoted(const String& host, const String& address) { return "\"" + (host.isNotEmpty() ? host : address) + "\""; }
    bool isLoopback(const String& address) { return address.startsWith("127."); }
    String plural(int n, const char* one, const char* many) { return String(n) + " " + (n == 1 ? one : many); }

#ifdef _WIN32
    using RawSocket = SOCKET;
    using SockLen = int;
#else
    using RawSocket = int;
    using SockLen = socklen_t;
#endif
    /** the peer's TCP port (the status entries' remotePort) */
    int peerPortOf(int fd) {
        sockaddr_in a {};
        SockLen len = static_cast<SockLen>(sizeof(a));
        if (fd < 0 || getpeername(static_cast<RawSocket>(fd), reinterpret_cast<sockaddr*>(&a), &len) != 0) return 0;
        return static_cast<int>(ntohs(a.sin_port));
    }
    /** TCP_NODELAY on an accepted socket (JUCE sets it on every socket waitForNextConnection returns) - protocol 4 */
    bool noDelayOf(int fd) {
        int v = 0;
        SockLen len = static_cast<SockLen>(sizeof(v));
        if (fd < 0 || getsockopt(static_cast<RawSocket>(fd), IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<char*>(&v), &len) != 0) return false;
        return v != 0;
    }

    class FnThread : public juce::Thread {
    public:
        FnThread(const String& name, std::function<void(FnThread&)> body) : juce::Thread(name), fn(std::move(body)) {}
        ~FnThread() override { signalThreadShouldExit(); waitForThreadToExit(3000); }
        void run() override { fn(*this); }
    private:
        std::function<void(FnThread&)> fn;
    };

    /** what a SHOTZ hello says (pairing and heartbeat); fake, feed are read from the pairing hellos only */
    struct HelloInfo {
        String app, version, host, show, followState, followWhy, followSong;
        bool fake = false, feed = false, takeFeed = false, followThis = false, hasFollow = false;
        double clockOffsetMs = kNaN, clockRttMs = kNaN, clockSamples = kNaN, followErrMs = kNaN;
    };

    HelloInfo parseHello(const var& m, HelloInfo h) {
        const auto text = [&m](const char* key, String& into, int chars = 200) {
            const auto v = m.getProperty(key, var());
            if (! v.isVoid()) into = wire::sanitize(v.toString(), chars);
        };
        const auto flagOf = [](const var& v, bool& into) {
            if (v.isBool() || isNumber(v)) { into = static_cast<bool>(v); return true; }
            return false;
        };
        text("app", h.app, 64); text("version", h.version, 64); text("host", h.host, 64); text("show", h.show);
        flagOf(m.getProperty("fake", var()), h.fake);
        flagOf(m.getProperty("feed", var()), h.feed);
        h.takeFeed = false;
        flagOf(m.getProperty("takeFeed", var()), h.takeFeed);
        const auto clock = m.getProperty("clock", var());
        if (clock.isObject()) {
            if (isNumber(clock["offsetMs"])) h.clockOffsetMs = static_cast<double>(clock["offsetMs"]);
            if (isNumber(clock["rttMs"])) h.clockRttMs = static_cast<double>(clock["rttMs"]);
            if (isNumber(clock["samples"])) h.clockSamples = static_cast<double>(clock["samples"]);
        }
        const auto follow = m.getProperty("follow", var());
        if (follow.isObject()) {
            h.hasFollow = true;
            h.followState = wire::sanitize(follow["state"].toString(), 16);
            h.followWhy = wire::sanitize(follow["why"].toString(), 200);
            h.followSong = wire::sanitize(follow["songId"].toString(), 200);
            flagOf(follow["thisComputer"], h.followThis);
            if (isNumber(follow["errMs"])) h.followErrMs = static_cast<double>(follow["errMs"]);
        }
        return h;
    }

    /** one stretch of the playhead line (UnrealBridgeServer.cpp's Segment, the position part): held at anchorPos until
     *  anchorMono (a play or a seek not heard yet), never extrapolated back */
    struct Segment {
        double anchorPos = 0.0, anchorMono = 0.0, rate = 1.0, duration = 0.0, loopA = 0.0, loopB = 0.0;
        bool playing = false, looping = false;
        double positionAt(double m) const {
            double p = anchorPos;
            if (playing) {
                p += juce::jmax(0.0, m - anchorMono) * rate;
                if (looping && p >= loopB && anchorPos < loopB) p = loopA + std::fmod(p - loopA, loopB - loopA);
            }
            return duration > 0.0 ? juce::jlimit(0.0, duration, p) : juce::jmax(0.0, p);
        }
    };

    /** one ordered change for the pump: a role line (with or without dropping the queued transport), a transport change
     *  line, a mirror line */
    struct Item {
        enum class Kind { role, change, mirror } kind = Kind::change;
        Line line;
        bool dropTransport = false;   // it makes this computer serve mirror: no queued transport line goes after it
        bool dropMirror = false;      // it makes this computer serve transport: no waiting mirror goes after it
    };

    var defaultShow() {
        auto o = obj();
        put(o, "name", "");
        put(o, "path", "");
        put(o, "dirty", false);
        put(o, "savedAtMs", 0);
        put(o, "fps", "30");
        Array<var> rational; rational.add(30); rational.add(1);
        put(o, "fpsRational", rational);
        put(o, "df", false);
        put(o, "tcLeadMs", 0);
        put(o, "tcStop", "hold");
        put(o, "active", var());
        put(o, "songs", Array<var>());
        return o;
    }

    wire::SongRef songOf(const var& v, bool withIndex) {
        wire::SongRef r;
        if (! v.isObject() || v["id"].toString().isEmpty()) return r;
        r.has = true;
        r.id = wire::sanitize(v["id"].toString(), 200);
        r.name = wire::sanitize(v["name"].toString(), 200);
        const auto sha = v["sha256"].toString().trim().toLowerCase();
        r.sha256 = wire::isLowerHex(sha, 64) ? sha : String();
        if (withIndex && isNumber(v["setIndex"])) r.setIndex = juce::jmax(0, static_cast<int>(v["setIndex"]));
        return r;
    }
} // namespace

// ---- state ----------------------------------------------------------------------------------------------------------

struct ShotzBridgeServer::State {
    explicit State(ShotzBridgeServer& o) : owner(o) {}
    ShotzBridgeServer& owner;
    Limits& L() const { return owner.limits; }
    double mono() const { return owner.monoClock ? owner.monoClock() : steadySeconds(); }
    double wall() const { return owner.wallClock ? owner.wallClock() : wallSeconds(); }

    mutable juce::CriticalSection lock;
    String appVersion, appBuild, appHost;

    // the token and the computer's id (shotz-bridge.json)
    std::mutex tokenMutex;                        // loading and writing the file (never under `lock`)
    Array<File> tokenFiles;
    bool tokenLoaded = false;
    String tokenNorm, tokenIdHex, tokenCreated, tokenError, computerIdHex;

    // the session
    BridgeConfig cfg;
    std::shared_ptr<Session> session;
    String errorText, errorCode;
    bool firewallHintLogged = false;
    int connectionCounter = 0;

    // events
    struct Event { int64 seq; String level, text; };
    std::deque<Event> events;
    int64 eventSeq = 0;
    mutable int64 readUpTo = 0, dropped = 0;

    // refusals and lockouts (a lockout's key: the address, or on loopback the address and the clientId)
    struct Refusal { double firstMono = 0.0, summaryMono = 0.0; int unlogged = 0, count = 0; };
    std::map<String, Refusal> refusals;
    String lastRefusedAddress, lastRefusedCode;
    double lastRefusedMono = -1.0;
    int lastRefusedCount = 0;
    struct Failures { std::vector<std::pair<String, double>> keys; double lockedUntil = -1.0; };
    std::map<String, Failures> lockouts;
    int64 proofFailures = 0;
    std::set<String> pairedAddresses;
    double lastEvictEventMono = -1e9;

    // the transport anchor (the UNREAL BRIDGE's), and what the page said with it
    double anchorPos = 0.0, anchorMono = 0.0, rate = 1.0, rateV = 100.0, duration = 0.0, loopA = 0.0, loopB = 0.0;
    bool playing = false, looping = false, hasTransport = false, stale = false, switching = false;
    wire::SongRef song;
    wire::IncomingRef incoming;
    double lastPushMono = -1.0, lastLagMs = kNaN, outputLatencyMs = kNaN;
    String feedId;
    int64 lastPushSeq = 0, pushesDropped = 0, pushGaps = 0;
    double lastGapLogMono = -1e9;
    int clockSkew = 0;
    String project;
    int64 seq = 0;                                // transport and mirror share it
    double lastSentPosition = -1.0;

    // the role (protocol section 8): held from this computer's gate, the rest from BACKUP's role changes and the seeds
    String role = "off", roleFrom = "off", roleCause = "start";
    int64 epoch = 0;
    bool claimsTerm = true, held = false;
    double roleAtMono = 0.0;
    String designation, peerHost, peerDesignation, fireFloorSong;
    double fireFloorSec = 0.0;
    int64 roleChanges = 0;                        // setBackupState calls since the last plain seed

    // show and info
    var showPage = defaultShow();
    std::string showBody = wire::showBody(defaultShow());   // the page's fields as the line carries them, to tell a change
    int64 showRev = 0;
    Line showLine;
    bool pluginPresent = false, pluginOn = false, infoDirty = false;

    // the feeder (protocol section 6)
    std::shared_ptr<Connection> feeder;
    struct Left { String clientId; double mono = -1e9; bool valid = false; };
    Left lastLeft;

    // the ordered changes the pump hands out (only while a session runs)
    std::vector<Item> outbox;

    // counters
    std::atomic<int64> accepted { 0 }, refused { 0 }, badLines { 0 }, transportSent { 0 }, mirrorSent { 0 }, timeReplies { 0 },
                       timeDropped { 0 }, bytesIn { 0 }, bytesOut { 0 };
    std::atomic<int64> statusLines { 0 }, statusMsgs { 0 }, statusDropped { 0 }, statusNotFeeder { 0 }, statusBad { 0 }, statusOverCap { 0 };

    // the reaper
    std::mutex reapMutex;
    std::deque<std::shared_ptr<Session>> toReap;
    std::unique_ptr<FnThread> reaper;
    juce::WaitableEvent reapWake;
    std::atomic<bool> reaperExit { false };
    bool reaperActive = false;                    // reapMutex

    // pumpNow (tests)
    std::atomic<int64> passStarted { 0 }, passDone { 0 };

    // ---- helpers (Locked: `lock` held by the caller) ----
    void eventLocked(const String& level, const String& text) {
        events.push_back({ ++eventSeq, level, text });
        while (static_cast<int>(events.size()) > juce::jmax(1, L().eventRing)) {
            if (events.front().seq > readUpTo) ++dropped;
            events.pop_front();
        }
    }
    void event(const String& level, const String& text) { const ScopedLock sl(lock); eventLocked(level, text); }

    Segment segmentLocked() const {
        Segment g;
        g.anchorPos = anchorPos; g.anchorMono = anchorMono; g.rate = rate; g.duration = duration; g.loopA = loopA; g.loopB = loopB;
        g.playing = playing; g.looping = looping;
        return g;
    }
    double positionAtLocked(double m) const { return segmentLocked().positionAt(m); }

    String stateLocked() const {
        if (stale) return "stale";
        if (switching || incoming.has) return "loading";
        if (playing && hasTransport) return "playing";
        return "paused";
    }
    /** protocol 8: transport only while not held and the role is live or off */
    bool servesTransportLocked() const { return ! held && (role == "live" || role == "off"); }

    wire::TransportFrame transportFrameLocked(double now, double wallNow, const String& reason) {
        wire::TransportFrame f;
        f.seq = ++seq;
        f.sentMono = now;
        f.state = stateLocked();
        f.playing = f.state == "playing";
        // after a play, a seek or a loop wrap the target is heard only one output latency later (holdSec): monoSec is
        // then, ahead of now, and positionSec the target; in every other state monoSec is when the line was made
        const double at = f.playing && anchorMono > now ? anchorMono : now;
        f.monoSec = at;
        f.wallSec = wallNow + (at - now);
        f.positionSec = positionAtLocked(at);
        f.rate = rate;
        f.rateV = rateV;
        f.durationSec = duration;
        f.loop = looping;
        f.loopA = loopA;
        f.loopB = loopB;
        f.song = song;
        f.incoming = incoming;
        f.role = role;
        f.epoch = epoch;
        f.claimsTerm = claimsTerm;
        f.lagMs = lastLagMs;
        f.pushAgeMs = lastPushMono >= 0.0 ? (now - lastPushMono) * 1000.0 : 0.0;   // no push yet: 0 (a non-finite number is 0, protocol 4)
        f.reason = reason;
        return f;
    }
    Line transportLineLocked(double now, double wallNow, const String& reason) {
        return wire::makeLine(wire::transportLine(transportFrameLocked(now, wallNow, reason)));
    }
    Line mirrorLineLocked(double now) {
        wire::MirrorFrame f;
        f.seq = ++seq;
        f.sentMono = now;
        const bool run = stateLocked() == "playing";
        const double at = run && anchorMono > now ? anchorMono : now;
        f.monoSec = at;
        f.positionSec = positionAtLocked(at);
        f.playing = run;
        f.song = song;
        f.song.name.clear();
        f.role = role;
        f.epoch = epoch;
        return wire::makeLine(wire::mirrorLine(f));
    }
    Line roleLineLocked() const {
        wire::RoleFrame f;
        f.role = role;
        f.from = roleFrom;
        f.epoch = epoch;
        f.claimsTerm = claimsTerm;
        f.held = held;
        f.serves = servesTransportLocked() ? "transport" : "mirror";
        f.cause = roleCause;
        f.atMono = roleAtMono;
        f.designation = designation;
        f.peerHost = peerHost;
        f.peerDesignation = peerDesignation;
        f.fireFloorSong = fireFloorSong;
        f.fireFloorSec = fireFloorSec;
        return wire::makeLine(wire::roleLine(f));
    }
    wire::InfoFrame infoFrameLocked(int clients) const;
    Line infoLineLocked(int clients) const { return wire::makeLine(wire::infoLine(infoFrameLocked(clients))); }

    /** a playhead change: its own line now, in order - a transport line while this computer serves transport, else a
     *  mirror (display only) */
    void queueChangeLocked(const String& reason, double now) {
        if (session == nullptr) return;
        if (servesTransportLocked()) outbox.push_back({ Item::Kind::change, transportLineLocked(now, wall(), reason), false, false });
        else outbox.push_back({ Item::Kind::mirror, mirrorLineLocked(now), false, false });
        wakeLocked();
    }
    /** a change of role, epoch, claimsTerm or held (rule 2): the role line, dropping every queued transport when it makes
     *  this computer serve mirror; then a transport (reason role) or a mirror after it */
    void roleChangedLocked(const String& cause, double atMono, bool servedTransport) {
        roleCause = cause;
        roleAtMono = atMono;
        if (session == nullptr) return;           // kept for the next start, which serves it at once
        const bool serves = servesTransportLocked();
        const double now = mono();
        outbox.push_back({ Item::Kind::role, roleLineLocked(), ! serves, serves });
        if (serves) outbox.push_back({ Item::Kind::change, transportLineLocked(now, wall(), "role"), false, false });
        else outbox.push_back({ Item::Kind::mirror, mirrorLineLocked(now), false, false });
        if (servedTransport && ! serves)
            eventLocked("info", sb("this computer stands by: SHOTZ gets its mirror, not its transport (epoch " + String(epoch) + ")"));
        else if (! servedTransport && serves && role == "live")
            eventLocked("info", claimsTerm ? sb("LIVE at epoch " + String(epoch) + ": SHOTZ can follow this computer now")
                                           : sb("LIVE by a switch-on (epoch " + String(epoch) + ", no term claimed): SHOTZ prefers a LIVE computer that claims its term"));
        else if (! servedTransport && serves)
            eventLocked("info", sb("BACKUP is off: SHOTZ can follow this computer now"));
        else if (serves && role == "live" && cause == "enable" && ! claimsTerm)
            eventLocked("info", sb("LIVE by a switch-on (epoch " + String(epoch) + ", no term claimed): SHOTZ prefers a LIVE computer that claims its term"));
        wakeLocked();
    }
    void wakeLocked();

    void refusalLocked(const String& address, const String& code, const String& text, const String& repeatText, double now) {
        ++refused;
        const auto key = address + "|" + code;
        auto& r = refusals[key];
        const bool fresh = r.count == 0 || now - r.firstMono > L().refusalDedupSec;
        if (fresh) {
            r = Refusal {};
            r.firstMono = r.summaryMono = now;
            r.count = 1;
            if (text.isNotEmpty()) eventLocked("warn", text);
        } else {
            ++r.count;
            ++r.unlogged;
            if (now - r.summaryMono >= L().refusalSummarySec && repeatText.isNotEmpty()) {
                eventLocked("warn", repeatText + " (" + String(r.unlogged) + " more " + (r.unlogged == 1 ? "try" : "tries") + ")");
                r.summaryMono = now;
                r.unlogged = 0;
            }
        }
        lastRefusedAddress = address;
        lastRefusedCode = code;
        lastRefusedMono = now;
        lastRefusedCount = r.count;
    }

    /** one failed token or proof under a lockout key; true when it now locks the key out */
    bool recordFailureLocked(const String& lockKey, const String& address, const String& key, double now) {
        auto& f = lockouts[lockKey];
        f.keys.erase(std::remove_if(f.keys.begin(), f.keys.end(), [&](const auto& e) { return now - e.second > L().lockoutWindowSec; }), f.keys.end());
        if (std::none_of(f.keys.begin(), f.keys.end(), [&](const auto& e) { return e.first == key; })) f.keys.emplace_back(key, now);
        if (static_cast<int>(f.keys.size()) >= L().badTokensForLockout && f.lockedUntil < now) {
            f.lockedUntil = now + L().lockoutSec;
            f.keys.clear();
            eventLocked("warn", sb(address + " sent " + String(L().badTokensForLockout) + " wrong tokens in a minute " + T(SB_EM)
                                  + " ignored for " + secText(L().lockoutSec) + " s"));
            return true;
        }
        return false;
    }
    double lockedForLocked(const String& lockKey, double now) const {
        const auto it = lockouts.find(lockKey);
        return it != lockouts.end() && it->second.lockedUntil > now ? it->second.lockedUntil - now : 0.0;
    }

    // the show line of the current body and rev (one shared line): the body was built and size-checked off the lock
    void rebuildShowLocked() { showLine = std::make_shared<const std::string>(wire::showLineOf(showRev, showBody)); }

    // the token
    void loadToken();
    void replaceToken(const String& norm, bool made);
    String tokenFileText(bool running) const;
    void saveToken(bool running);
    void reaperRun(FnThread& t);
    void queueReap(std::shared_ptr<Session> stopped);
};

// ---- a connection -------------------------------------------------------------------------------------------------

class ShotzBridgeServer::Connection : public juce::Thread {
public:
    enum class Stage { awaitHello, awaitProof, paired };

    Connection(State& state, Session& sess, int n, std::unique_ptr<juce::StreamingSocket> sock, const String& addr, const String& viaAddr,
               int remotePort, bool tcpNoDelay, double now)
        : juce::Thread("StruKture SHOTZ bridge client"), st(state), session(sess), number(n), socket(std::move(sock)),
          fd(socket != nullptr ? socket->getRawSocketHandle() : -1), address(addr), via(viaAddr), peerPort(remotePort),
          noDelay(tcpNoDelay), acceptedMono(now) {
        lastInbound = now;
    }
    ~Connection() override {
        signalThreadShouldExit();
        waitForThreadToExit(3000);
        if (socket != nullptr) socket->close();
    }

    void run() override;

    // ---- the outbound queues, in protocol 12's send order: time replies > control > transport changes (in order) >
    //      show > the latest tick > mirror > info
    void enqueueControl(const Line& l) {
        if (l == nullptr) return;
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          if (holding) preIntro.push_back(l); else control.push_back(l);
          queuedBytes += l->size(); }
        afterEnqueue();
    }
    /** between the welcome and its first lines (role, show, info, transport or mirror) every other control line waits */
    void holdForIntro() { std::lock_guard<std::mutex> g(sendMutex); holding = true; }
    /** the first lines after welcome, then what waited for them (protocol 5 step 4, 12) */
    void enqueueIntro(const std::vector<Line>& lines) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          for (const auto& l : lines) if (l != nullptr) { control.push_back(l); queuedBytes += l->size(); }
          for (auto& l : preIntro) control.push_back(std::move(l));
          preIntro.clear();
          holding = false; }
        afterEnqueue();
    }
    void enqueueTime(std::string head) {
        { std::lock_guard<std::mutex> g(sendMutex); if (sealed) return; queuedBytes += head.size(); timeReplies.push_back(std::move(head)); }
        afterEnqueue();
    }
    /** a transport change line: after every one queued before it; a tick still waiting is older, so it goes */
    void enqueueChange(const Line& l) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          if (tickSlot != nullptr) { queuedBytes -= tickSlot->size(); tickSlot.reset(); }
          changes.push_back(l); queuedBytes += l->size(); }
        ++st.transportSent;
        afterEnqueue();
    }
    void setTickSlot(const Line& l) { setSlot(tickSlot, l); ++st.transportSent; }
    void setShowSlot(const Line& l) { setSlot(showSlot, l); }
    void setMirrorSlot(const Line& l) { setSlot(mirrorSlot, l); ++st.mirrorSent; }
    void setInfoSlot(const Line& l) { setSlot(infoSlot, l); }
    /** a role line that makes this computer serve transport: no mirror still waiting goes out after it (its seq is older) */
    void dropMirror() {
        std::lock_guard<std::mutex> g(sendMutex);
        if (mirrorSlot != nullptr) { queuedBytes -= mirrorSlot->size(); mirrorSlot.reset(); }
    }
    /** a role line that makes this computer serve mirror: no transport line still queued goes out after it */
    void dropTransport() {
        std::lock_guard<std::mutex> g(sendMutex);
        for (const auto& l : changes) queuedBytes -= l->size();
        changes.clear();
        if (tickSlot != nullptr) { queuedBytes -= tickSlot->size(); tickSlot.reset(); }
    }
    /** the last lines (control, in order) - then nothing else is accepted; whatever else waits is dropped (a line half
     *  sent is finished first) */
    void seal(const std::vector<Line>& last) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          sealed = true;
          for (auto* slot : { &tickSlot, &showSlot, &mirrorSlot, &infoSlot })
              if (*slot != nullptr) { queuedBytes -= (*slot)->size(); slot->reset(); }
          for (const auto& l : changes) queuedBytes -= l->size();
          changes.clear();
          for (const auto& l : preIntro) queuedBytes -= l->size();
          preIntro.clear();
          holding = false;
          for (const auto& l : last) if (l != nullptr) { control.push_back(l); queuedBytes += l->size(); } }
        flushSome();
    }
    bool hasQueued() { std::lock_guard<std::mutex> g(sendMutex); return hasQueuedLocked(); }
    /** close the socket: nothing is sent on its handle after this (Windows reuses handles) */
    void closeSocket() {
        { std::lock_guard<std::mutex> g(sendMutex); dead = true; sealed = true; }
        socket->close();
    }

    void flushSome() {
        std::lock_guard<std::mutex> g(sendMutex);
        if (dead.load()) return;
        for (;;) {
            if (cur == nullptr && ! pickLocked()) break;
            const size_t left = cur->size() - curOffset;
            const long r = net::sendSome(fd, cur->data() + curOffset, left);
            if (r < 0) { dead = true; break; }
            if (r == 0) break;
            curOffset += static_cast<size_t>(r);
            st.bytesOut += r;
            if (curOffset >= cur->size()) {
                queuedBytes -= juce::jmin(queuedBytes, cur->size());
                cur = nullptr;
                curShared.reset();
                curOwned.clear();
                curOffset = 0;
            }
        }
        queuedNow = queuedBytes;
    }

    // identity
    State& st;
    Session& session;
    const int number;
    std::unique_ptr<juce::StreamingSocket> socket;
    const int fd;
    const String address, via;
    const int peerPort;
    const bool noDelay;
    const double acceptedMono;

    // guarded by st.lock
    Stage stage = Stage::awaitHello;
    Line refuse;
    bool ready = false, introduced = false, closing = false, fake = false, askedFeed = false, saidTakeFeed = false;
    bool notFeederSaid = false;
    String clientId, nonce, clientNonce;
    double challengeMono = 0.0, pairedMono = -1.0, helloMono = -1.0;
    HelloInfo hello;
    String host;                                   // sanitised, for the panel and the LOG
    std::vector<Line> afterIntro;                  // a feed line for a pairing that reclaimed the feed: after its first lines
    String exitCause, byeReason, closeCause;
    double closeDeadline = 0.0;
    int64 statusIn = 0, cuts = 0;
    int statusPerSec = 0;
    double rateLogMono = -1e9, badLogMono = -1e9, overCapLogMono = -1e9, overCapErrorMono = -1e9;
    int64 overCapSince = 0;

    std::atomic<bool> finished { false }, dead { false }, evicted { false }, wantClose { false };
    std::atomic<double> lastInbound { 0.0 };
    std::atomic<size_t> queuedNow { 0 };
    int64 showSent = -1;                           // the pump only

    String hostQuoted() const { return quoted(host, address); }

private:
    void setSlot(Line& slot, const Line& l) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed || l == nullptr) return;
          if (slot != nullptr) queuedBytes -= slot->size();
          slot = l; queuedBytes += l->size(); }
        afterEnqueue();
    }
    bool hasQueuedLocked() const {
        return cur != nullptr || ! timeReplies.empty() || ! control.empty() || ! changes.empty() || showSlot != nullptr
            || tickSlot != nullptr || mirrorSlot != nullptr || infoSlot != nullptr;
    }
    /** more than maxQueuedBytes waiting: bye slow, then close (protocol 12) */
    void afterEnqueue() {
        size_t q;
        { std::lock_guard<std::mutex> g(sendMutex); q = queuedBytes; }
        if (q > st.L().maxQueuedBytes && ! slowSaid.exchange(true)) {
            seal({ wire::byeLine("slow") });
            closeSoon("slow", st.L().slowCloseSec);
            return;
        }
        flushSome();
    }
    bool pickLocked() {
        if (! timeReplies.empty()) {
            auto head = std::move(timeReplies.front());
            timeReplies.pop_front();
            const double m = st.mono(), w = st.wall();
            curOwned = head + ",\"txMono\":" + wire::fixed(m, 6).toStdString() + ",\"txWall\":" + wire::fixed(w, 6).toStdString() + "}\n";
            queuedBytes += curOwned.size() - juce::jmin(curOwned.size(), head.size());
            cur = &curOwned;
            return true;
        }
        if (! control.empty()) { curShared = control.front(); control.pop_front(); cur = curShared.get(); return true; }
        if (! changes.empty()) { curShared = changes.front(); changes.pop_front(); cur = curShared.get(); return true; }
        for (auto* slot : { &showSlot, &tickSlot, &mirrorSlot, &infoSlot })
            if (*slot != nullptr) { curShared = std::move(*slot); slot->reset(); cur = curShared.get(); return true; }
        return false;
    }

    /** stop accepting and close once what is queued is out (or the deadline passes): `cause` names why */
    void closeSoon(const String& cause, double seconds);
    void handleLine(const std::string& text, double rxMono, double rxWall);
    void onFirstHello(const var& msg, const String& type, double now);
    void onProofHello(const var& msg, const String& type, double rxMono, double rxWall, double now);
    void onPaired(const var& msg, const String& type, double rxMono, double rxWall, double now);
    void onStatusLine(const var& msg, double now);
    void onBadJson(double now);
    void fatal(const String& code, const String& message, const var& extra = {});
    void lingerClose();
    void finish(const String& cause);

    std::mutex sendMutex;
    std::deque<std::string> timeReplies;
    std::deque<Line> control, changes;
    std::vector<Line> preIntro;                    // control lines that came before the first lines after welcome
    bool holding = false;
    Line showSlot, tickSlot, mirrorSlot, infoSlot;
    const std::string* cur = nullptr;
    Line curShared;
    std::string curOwned;
    size_t curOffset = 0, queuedBytes = 0;
    bool sealed = false;
    std::atomic<bool> slowSaid { false };

    // the read side (its own thread)
    net::LineSplitter splitter { 4096, 32 };
    int badInARow = 0;
    double timeWindowStart = 0.0;
    int timeCount = 0;
    var firstHello;
    double statusSeq = -1e300;
    double statusWindowStart = -1e9;
    int statusLinesInWindow = 0, statusEntriesInWindow = 0;
    friend class ShotzBridgeServer;
};

// ---- a session (one per start) --------------------------------------------------------------------------------------

class ShotzBridgeServer::Session {
public:
    Session(State& state, const BridgeConfig& c, const String& sessionId) : st(state), cfg(c), id(sessionId) {}
    ~Session() {
        listenerThread.reset();
        pumpThread.reset();
        connections.clear();
    }

    State& st;
    BridgeConfig cfg;                              // st.lock (the listener updates the address on a DHCP change)
    const String id;
    int port = 0;

    struct ListenSock { std::unique_ptr<juce::StreamingSocket> socket; String address; };
    std::mutex listenMutex;
    std::vector<ListenSock> listeners;

    std::vector<std::shared_ptr<Connection>> connections;   // st.lock
    std::vector<NetInterface> ifaces;                        // st.lock
    String boundAddress, interfaceName, interfaceKind, category, adapterId;
    StringArray listening, addresses;
    bool adapterDown = false;

    std::unique_ptr<FnThread> listenerThread, pumpThread;
    juce::WaitableEvent wake;
    std::atomic<bool> stopping { false };
    double stoppedMono = 0.0;

    void closeListeners() {
        std::lock_guard<std::mutex> g(listenMutex);
        for (auto& l : listeners) if (l.socket != nullptr) l.socket->close();
        listeners.clear();
    }
    void listenRun(FnThread& t);
    void pumpRun(FnThread& t);
    void accept(std::unique_ptr<juce::StreamingSocket> socket);
    void closeRouted();
    void rebindCheck();
    void join();
    /** the feeder left (closed, silent, slow; not replaced): the oldest real connection that asked to feed, else the
     *  oldest fake that asked - never `except`. With st.lock held; the feed line goes to `lines` */
    void promoteLocked(const Connection* except, std::vector<std::pair<std::shared_ptr<Connection>, Line>>& lines, const String& leftQuoted);
    int pairedCountLocked() const {
        int n = 0;
        for (const auto& c : connections) if (! c->finished.load() && ! c->closing && c->stage == Connection::Stage::paired) ++n;
        return n;
    }
};

void ShotzBridgeServer::State::wakeLocked() { if (session != nullptr) session->wake.signal(); }

wire::InfoFrame ShotzBridgeServer::State::infoFrameLocked(int clients) const {
    wire::InfoFrame f;
    if (feeder != nullptr) {
        f.hasFeeder = true;
        f.feederHost = feeder->host;
        f.feederVersion = feeder->hello.version;
        f.feederFake = feeder->fake;
    }
    f.pluginPresent = pluginPresent;
    f.pluginOn = pluginOn;
    f.outputLatencyMs = outputLatencyMs;
    f.clients = clients;
    f.lines = statusLines.load();
    f.msgs = statusMsgs.load();
    f.dropped = statusDropped.load();
    f.notFeeder = statusNotFeeder.load();
    f.bad = statusBad.load();
    f.overCap = statusOverCap.load();
    return f;
}

void ShotzBridgeServer::Session::promoteLocked(const Connection* except, std::vector<std::pair<std::shared_ptr<Connection>, Line>>& lines, const String& leftQuoted) {
    std::shared_ptr<Connection> real, fakeOne;
    for (auto& c : connections) {
        if (c.get() == except || c->finished.load() || c->closing || c->stage != Connection::Stage::paired || ! c->askedFeed) continue;
        auto& pick = c->fake ? fakeOne : real;
        if (pick == nullptr || c->pairedMono < pick->pairedMono) pick = c;
    }
    auto next = real != nullptr ? real : fakeOne;
    st.feeder = next;
    st.infoDirty = true;
    if (next == nullptr) {
        if (leftQuoted.isNotEmpty()) st.eventLocked("info", sb(leftQuoted + " fed the SHOTZ plugin; no SHOTZ feeds it now"));
        return;
    }
    lines.emplace_back(next, wire::makeLine(wire::feedLine(true, "promoted", {})));
    st.eventLocked("info", sb(next->hostQuoted() + " feeds the SHOTZ plugin now (promoted)"));
}

// ---- the token file (shotz-bridge.json) ---------------------------------------------------------------------------

void ShotzBridgeServer::State::loadToken() {
    std::lock_guard<std::mutex> g(tokenMutex);
    { const ScopedLock sl(lock); if (tokenLoaded) return; }
    Array<File> files;
    { const ScopedLock sl(lock); files = tokenFiles; }
    String found, created, cid;
    bool corrupt = false;
    for (const auto& f : files) {
        if (! f.existsAsFile()) continue;
        var parsed;
        if (! juce::JSON::parse(f.loadFileAsString(), parsed).wasOk() || ! parsed.isObject()) { corrupt = true; continue; }
        const auto c = parsed["computerId"].toString();
        if (cid.isEmpty() && wire::isLowerHex(c, 16)) cid = c;   // kept even when the token beside it is not readable
        const auto norm = wire::normalizeToken(parsed["token"].toString());
        if (! wire::isToken(norm)) { corrupt = true; continue; }
        if (found.isEmpty()) { found = norm; created = parsed["created"].toString(); }
    }
    String made;
    if (found.isEmpty()) {
        made = wire::normalizeToken(wire::makeToken());
        created = wire::isoUtc(juce::Time::currentTimeMillis());
    } else if (const auto t = juce::Time::fromISO8601(created); t.toMilliseconds() != 0) {
        created = wire::isoUtc(t.toMilliseconds());
    }
    const bool madeId = cid.isEmpty();
    if (madeId) cid = wire::makeNonce();         // 16 lowercase hex, made once and kept in the file
    {
        const ScopedLock sl(lock);
        tokenNorm = found.isNotEmpty() ? found : made;
        tokenIdHex = wire::tokenId(tokenNorm);
        tokenCreated = created;
        computerIdHex = cid;
        tokenLoaded = true;
        if (found.isEmpty())
            eventLocked(corrupt ? "warn" : "info",
                        corrupt ? sb(T("the saved token could not be read " SB_EM " made a new one; pair SHOTZ again"))
                                : sb(T("made this computer's token (Settings " SB_GT " SHOTZ BRIDGE shows it)")));
    }
    // a new token or id, or a copy that disagrees with the one read: (re)write every copy
    bool rewrite = found.isEmpty() || madeId;
    if (! rewrite)
        for (const auto& f : files) {
            var parsed;
            if (! f.existsAsFile() || ! juce::JSON::parse(f.loadFileAsString(), parsed).wasOk()
                || wire::normalizeToken(parsed["token"].toString()) != found || parsed["computerId"].toString() != cid) { rewrite = true; break; }
        }
    if (! rewrite) return;
    String text;
    { const ScopedLock sl(lock); text = tokenFileText(false); }
    StringArray failures;
    for (const auto& f : files) {
        f.getParentDirectory().createDirectory();
        bool ok = f.replaceWithText(text);
        if (! ok) {
            juce::FileOutputStream out(f);
            ok = out.openedOk() && out.setPosition(0) && out.truncate().wasOk() && out.writeText(text, false, false, nullptr);
            out.flush();
        }
        if (! ok) failures.add(f.getFullPathName() + ": " + (f.hasWriteAccess() ? "the write failed" : "no write access"));
    }
    const ScopedLock sl(lock);
    if (! failures.isEmpty() && failures.size() == files.size()) {
        tokenError = failures.joinIntoString("; ");
        eventLocked("warn", sb("could not save the token (" + tokenError + ") " + T(SB_EM) + " it lasts until StruKture closes"));
    } else {
        tokenError.clear();
    }
}

String ShotzBridgeServer::State::tokenFileText(bool running) const {
    auto o = obj();
    put(o, "v", 1);
    put(o, "app", "StruKture");
    put(o, "token", wire::formatToken(tokenNorm));
    put(o, "tokenId", tokenIdHex);
    put(o, "created", tokenCreated);
    put(o, "running", running && session != nullptr);
    put(o, "port", running && session != nullptr ? session->port : 0);
    put(o, "interface", session != nullptr ? session->cfg.interfaceAddress : cfg.interfaceAddress);
    put(o, "addresses", running && session != nullptr ? strArray(session->addresses) : var(Array<var>()));
    put(o, "computerId", computerIdHex);
    put(o, "version", appVersion);
    put(o, "build", appBuild);
    return juce::JSON::toString(o, true) + "\n";
}

void ShotzBridgeServer::State::saveToken(bool running) {
    std::lock_guard<std::mutex> g(tokenMutex);
    String text;
    Array<File> files;
    {
        const ScopedLock sl(lock);
        if (! tokenLoaded) return;
        text = tokenFileText(running);
        files = tokenFiles;
    }
    StringArray failures;
    for (const auto& f : files) {
        f.getParentDirectory().createDirectory();
        bool ok = f.replaceWithText(text);
        if (! ok) {
            juce::FileOutputStream out(f);
            ok = out.openedOk() && out.setPosition(0) && out.truncate().wasOk() && out.writeText(text, false, false, nullptr);
            out.flush();
        }
        if (! ok) failures.add(f.getFullPathName() + ": " + (f.hasWriteAccess() ? "the write failed" : "no write access"));
    }
    const ScopedLock sl(lock);
    const bool allFailed = ! files.isEmpty() && failures.size() == files.size();
    if (allFailed && tokenError.isEmpty())
        eventLocked("warn", sb("could not save the token (" + failures.joinIntoString("; ") + ") " + T(SB_EM) + " it lasts until StruKture closes"));
    tokenError = allFailed ? failures.joinIntoString("; ") : String();
}

// ---- the reaper -----------------------------------------------------------------------------------------------------

void ShotzBridgeServer::State::queueReap(std::shared_ptr<Session> stopped) {
    {
        std::lock_guard<std::mutex> g(reapMutex);
        toReap.push_back(std::move(stopped));
        if (! reaperActive) {
            reaperActive = true;
            reaper.reset();
            reaper = std::make_unique<FnThread>("StruKture SHOTZ bridge reaper", [this](FnThread& t) { reaperRun(t); });
            reaper->startThread(juce::Thread::Priority::low);
        }
    }
    reapWake.signal();
}

void ShotzBridgeServer::State::reaperRun(FnThread&) {
    bool waited = false;
    for (;;) {
        std::shared_ptr<Session> next;
        {
            std::lock_guard<std::mutex> g(reapMutex);
            if (! toReap.empty()) { next = toReap.front(); toReap.pop_front(); }
            else if (waited || reaperExit.load()) { reaperActive = false; return; }
        }
        if (next == nullptr) { reapWake.wait(200); waited = true; continue; }
        waited = false;
        bool running;
        { const ScopedLock sl(lock); running = session != nullptr; }
        saveToken(running);
        next->join();
        next.reset();
    }
}

void ShotzBridgeServer::Session::join() {
    if (listenerThread != nullptr) { listenerThread->signalThreadShouldExit(); listenerThread->waitForThreadToExit(1000); }
    if (pumpThread != nullptr) { pumpThread->signalThreadShouldExit(); wake.signal(); pumpThread->waitForThreadToExit(1000); }
    // connection threads flush their last lines (transport "stopping", bye) for stopFlushMs, then close
    const double flushUntil = stoppedMono + st.L().stopFlushMs / 1000.0;   // the real clock: a test's may stand still
    while (steadySeconds() < flushUntil) juce::Thread::sleep(5);
    std::vector<std::shared_ptr<Connection>> conns;
    { const ScopedLock sl(st.lock); conns = connections; }
    for (auto& c : conns) c->signalThreadShouldExit();
    for (auto& c : conns) c->waitForThreadToExit(1000);
    const ScopedLock sl(st.lock);
    connections.clear();
}

// ---- the server ---------------------------------------------------------------------------------------------------

ShotzBridgeServer::ShotzBridgeServer() : s(std::make_unique<State>(*this)) {
    monoClock = [] { return steadySeconds(); };
    wallClock = [] { return wallSeconds(); };
    interfaces = [] { return strukture::timecode::listNetInterfaces(); };
    nonceSource = [] { return wire::makeNonce(); };
    networkCategory = [](const String& adapterId) { return strukture::net::networkCategory(adapterId); };
}

ShotzBridgeServer::~ShotzBridgeServer() {
    stop("closing");
    s->reaperExit = true;
    s->reapWake.signal();
    std::unique_ptr<FnThread> r;
    { std::lock_guard<std::mutex> g(s->reapMutex); r = std::move(s->reaper); }
    if (r != nullptr) {
        r->waitForThreadToExit(2500);
        r.reset();
    }
    for (;;) {
        std::shared_ptr<Session> left;
        { std::lock_guard<std::mutex> g(s->reapMutex); if (s->toReap.empty()) break; left = s->toReap.front(); s->toReap.pop_front(); }
        s->saveToken(false);
        left->join();
    }
}

void ShotzBridgeServer::setTokenFiles(const Array<File>& files) {
    const ScopedLock sl(s->lock);
    s->tokenFiles = files;
}

void ShotzBridgeServer::setAppInfo(const String& version, const String& build, const String& host) {
    const ScopedLock sl(s->lock);
    s->appVersion = version;
    s->appBuild = build;
    s->appHost = wire::sanitize(host, 64);
}

double ShotzBridgeServer::clockNow() const { return s->mono(); }

bool ShotzBridgeServer::isRunning() const { const ScopedLock sl(s->lock); return s->session != nullptr; }
int ShotzBridgeServer::port() const { const ScopedLock sl(s->lock); return s->session != nullptr ? s->session->port : 0; }
BridgeConfig ShotzBridgeServer::config() const { const ScopedLock sl(s->lock); return s->session != nullptr ? s->session->cfg : s->cfg; }

bool ShotzBridgeServer::start(const BridgeConfig& config, String& error) {
    auto& st = *s;
    bool wasRunning = false;
    int oldPort = 0, told = 0;
    {
        const ScopedLock sl(st.lock);
        if (st.session != nullptr) {
            wasRunning = true;
            oldPort = st.session->port;
            for (const auto& c : st.session->connections) if (c->stage == Connection::Stage::paired && ! c->closing) ++told;
        }
    }
    const auto fail = [&](const String& code, const String& text) {
        const ScopedLock sl(st.lock);
        st.errorCode = code;
        st.errorText = text;
        st.cfg = config;
        st.eventLocked("error", text);
        error = text;
        return false;
    };
    const auto couldNot = [](const String& tail) { return T("SHOTZ BRIDGE could not start " SB_EM " ") + tail; };
    if (config.port != 0) {
        const auto why = wire::portProblem(config.port, config.inUse);
        if (why.isNotEmpty()) return fail("port-refused", couldNot("port " + String(config.port) + " not taken: " + why));
    }
    if (config.interfaceAddress.trim().isEmpty())
        return fail("no-interface", couldNot("no network is chosen. Pick it in " + settingsPath() + T(" " SB_GT " Network.")));
    // checked first: a port or network refused leaves a running bridge as it was, and SHOTZ is not told it moved
    if (wasRunning) stop("restarting");
    st.loadToken();

    BridgeConfig cfg = config;
    cfg.interfaceAddress = cfg.interfaceAddress.trim();
    StringArray listenAddrs, reachAt;
    String boundAddress, name, kind, adapterId, hadAddress;
    bool resolvedByName = false;
    std::vector<NetInterface> ifaces = interfaces ? interfaces() : std::vector<NetInterface> {};
    if (cfg.interfaceAddress == "all") {
        listenAddrs.add(String());
        boundAddress = "0.0.0.0";
        for (const auto& n : ifaces) if (! n.loopback) reachAt.addIfNotAlreadyThere(wire::ipv4Text(n.ip));
    } else if (cfg.interfaceAddress == "127.0.0.1") {
        listenAddrs.add("127.0.0.1");
        boundAddress = "127.0.0.1";
        reachAt.add("127.0.0.1");
    } else {
        const NetInterface* hit = nullptr;
        for (const auto& n : ifaces) if (! n.loopback && wire::ipv4Text(n.ip) == cfg.interfaceAddress) { hit = &n; break; }
        if (hit == nullptr && cfg.interfaceName.isNotEmpty())
            for (const auto& n : ifaces) if (! n.loopback && n.name == cfg.interfaceName) { hit = &n; resolvedByName = true; break; }
        if (hit == nullptr)
            return fail("interface-missing", couldNot("the network adapter " + (cfg.interfaceName.isNotEmpty() ? cfg.interfaceName + " " : String())
                                                       + "(" + cfg.interfaceAddress + ") is not up. Plug it in, or choose another network in " + settingsPath() + "."));
        hadAddress = cfg.interfaceAddress;
        boundAddress = wire::ipv4Text(hit->ip);
        name = hit->name;
        kind = hit->kind;
        adapterId = hit->adapterId;
        cfg.interfaceAddress = boundAddress;
        cfg.interfaceName = name;
        listenAddrs.add(boundAddress);
        listenAddrs.add("127.0.0.1");             // always this computer as well
        reachAt.add(boundAddress);
    }

    // anything that answers on the port owns it (Windows lets a second listener bind a port another holds on every
    // address - JUCE sets SO_REUSEADDR only off Windows)
    if (cfg.port > 0) {
        juce::StreamingSocket probe;
        if (probe.connect("127.0.0.1", cfg.port, 200))
            return fail("port-in-use", couldNot("port " + String(cfg.port) + " is already in use on this computer (another StruKture, or another program). "
                                                "Choose another port in " + settingsPath() + " and type the same one in SHOTZ."));
    }
    std::vector<Session::ListenSock> socks;
    int boundPort = cfg.port;
    for (const auto& a : listenAddrs) {
        auto sock = std::make_unique<juce::StreamingSocket>();
        if (! sock->createListener(boundPort, a)) {
            for (auto& l : socks) l.socket->close();
            return fail("listen-failed", couldNot("StruKture could not listen on " + (a.isEmpty() ? String("0.0.0.0") : a) + ":" + String(boundPort)
                                                  + ". Choose another port or network in " + settingsPath() + "."));
        }
        if (boundPort == 0) boundPort = sock->getBoundPort();
        net::setNonBlocking(sock->getRawSocketHandle());
        socks.push_back({ std::move(sock), a.isEmpty() ? String("0.0.0.0") : a });
    }

    auto sess = std::make_shared<Session>(st, cfg, wire::makeNonce().substring(0, 8));
    sess->port = boundPort;
    sess->listeners = std::move(socks);
    sess->boundAddress = boundAddress;
    sess->interfaceName = name;
    sess->interfaceKind = kind;
    sess->adapterId = adapterId;
    sess->ifaces = ifaces;
    sess->addresses = reachAt;
    for (const auto& l : sess->listeners) sess->listening.add(l.address + ":" + String(boundPort));
    {
        const ScopedLock sl(st.lock);
        st.session = sess;
        st.cfg = cfg;
        st.errorCode.clear();
        st.errorText.clear();
        if (cfg.project.isNotEmpty()) st.project = wire::sanitize(cfg.project, 200);
        st.pairedAddresses.clear();
        st.outbox.clear();
        st.feeder.reset();
        st.lastLeft = {};
        st.showRev = 1;                           // rev starts again at 1 with a new session (protocol 10.2)
        st.rebuildShowLocked();
        st.statusLines = 0; st.statusMsgs = 0; st.statusDropped = 0; st.statusNotFeeder = 0; st.statusBad = 0; st.statusOverCap = 0;
        if (resolvedByName && hadAddress != boundAddress)
            st.eventLocked("info", sb(name + " now has " + boundAddress + " (it had " + hadAddress + ") " + T(SB_EM)
                                      + " listening there; SHOTZ may need the new address"));
        if (cfg.interfaceAddress == "127.0.0.1")
            st.eventLocked("info", T("SHOTZ BRIDGE on " SB_EM " this computer only (127.0.0.1:") + String(boundPort) + ")");
        else if (cfg.interfaceAddress == "all")
            st.eventLocked("info", T("SHOTZ BRIDGE on " SB_EM " listening on every adapter, port ") + String(boundPort)
                                   + (reachAt.isEmpty() ? String() : " (reach it at " + reachAt.joinIntoString(" or ") + ")"));
        else
            st.eventLocked("info", T("SHOTZ BRIDGE on " SB_EM " listening on ") + name + " " + boundAddress + " and this computer, port " + String(boundPort));
        if (oldPort != 0 && oldPort != boundPort && told > 0)
            st.eventLocked("info", sb("moved to port " + String(boundPort) + " " + T(SB_EM) + " SHOTZ was told; type the new port in SHOTZ"));
        if (! st.firewallHintLogged && cfg.interfaceAddress != "127.0.0.1") {
            st.firewallHintLogged = true;
#if JUCE_WINDOWS
            st.eventLocked("info", sb(T("if Windows asks whether StruKture may use this network, allow it " SB_EM
                                        " tick Public too when the show network shows as Public (a switch with no internet often does)")));
#elif JUCE_MAC
            st.eventLocked("info", sb("if macOS asks to accept incoming connections or to find devices on the local network, allow StruKture"));
#endif
        }
    }
    Session* raw = sess.get();
    sess->listenerThread = std::make_unique<FnThread>("StruKture SHOTZ bridge listener", [raw](FnThread& t) { raw->listenRun(t); });
    sess->pumpThread = std::make_unique<FnThread>("StruKture SHOTZ bridge pump", [raw](FnThread& t) { raw->pumpRun(t); });
    sess->listenerThread->startThread();
    sess->pumpThread->startThread(juce::Thread::Priority::high);
    st.saveToken(true);
    return true;
}

void ShotzBridgeServer::reconfigure(const BridgeConfig& config) {
    auto& st = *s;
    std::shared_ptr<Session> tightened;
    {
        const ScopedLock sl(st.lock);
        if (st.session == nullptr) { st.cfg = config; return; }
        auto& c = st.session->cfg;
        if (c.allowRouted && ! config.allowRouted) tightened = st.session;
        c.allowRouted = config.allowRouted;
        c.inUse = config.inUse;
        if (config.project.isNotEmpty()) { c.project = config.project; st.project = wire::sanitize(config.project, 200); }
        st.cfg = c;
    }
    if (tightened != nullptr) tightened->closeRouted();
}

void ShotzBridgeServer::stop(const String& reason) {
    auto& st = *s;
    std::shared_ptr<Session> sess;
    std::vector<std::shared_ptr<Connection>> paired, others;
    std::set<const Connection*> introduced;
    Line stopping, bye;
    {
        const ScopedLock sl(st.lock);
        sess = std::move(st.session);
        st.session.reset();
        if (sess == nullptr) return;
        sess->stopping = true;
        sess->stoppedMono = steadySeconds();
        for (auto& c : sess->connections) {
            if (c->finished.load()) continue;
            if (c->stage == Connection::Stage::paired && ! c->closing) paired.push_back(c); else others.push_back(c);
            if (c->introduced) introduced.insert(c.get());
            c->closing = true;
            c->closeCause = "stopped";
            c->closeDeadline = sess->stoppedMono + st.L().stopFlushMs / 1000.0;
        }
        // a last transport only where this computer serves transport: a held one never sends one (protocol 8, 15)
        if (st.servesTransportLocked()) stopping = st.transportLineLocked(st.mono(), st.wall(), "stopping");
        bye = wire::byeLine(reason);
        st.outbox.clear();
        st.feeder.reset();
    }
    for (auto& c : paired) { c->seal(introduced.count(c.get()) ? std::vector<Line> { stopping, bye } : std::vector<Line> { bye }); c->wantClose = true; }
    for (auto& c : others) { c->seal({}); c->wantClose = true; }
    sess->closeListeners();                            // the port is free when stop() returns
    if (sess->listenerThread != nullptr) sess->listenerThread->signalThreadShouldExit();
    if (sess->pumpThread != nullptr) sess->pumpThread->signalThreadShouldExit();
    sess->wake.signal();
    {
        const ScopedLock sl(st.lock);
        if (reason != "restarting") {
            const auto n = static_cast<int>(paired.size());
            st.eventLocked("info", n == 0 ? String("SHOTZ BRIDGE off")
                                          : T("SHOTZ BRIDGE off " SB_EM " ") + String(n) + (n == 1 ? " SHOTZ was told and let go" : " SHOTZ were told and let go"));
        }
    }
    st.queueReap(sess);                                 // it also rewrites the token file (running:false), off this thread
}

String ShotzBridgeServer::token() {
    s->loadToken();
    const ScopedLock sl(s->lock);
    return wire::formatToken(s->tokenNorm);
}

String ShotzBridgeServer::computerId() {
    s->loadToken();
    const ScopedLock sl(s->lock);
    return s->computerIdHex;
}

String ShotzBridgeServer::newToken() {
    s->loadToken();
    s->replaceToken(wire::normalizeToken(wire::makeToken()), true);
    return token();
}

bool ShotzBridgeServer::setToken(const String& text, String& error) {
    s->loadToken();
    const auto norm = wire::normalizeToken(text);
    if (! wire::isToken(norm)) { error = "not a SHOTZ BRIDGE token"; return false; }
    s->replaceToken(norm, false);
    return true;
}

void ShotzBridgeServer::State::replaceToken(const String& norm, bool made) {
    std::vector<std::shared_ptr<Connection>> paired, pending;
    std::set<const Connection*> introduced;
    Line stopping, bye;
    bool running = false;
    {
        const ScopedLock sl(lock);
        tokenNorm = norm;
        tokenIdHex = wire::tokenId(norm);
        tokenCreated = wire::isoUtc(juce::Time::currentTimeMillis());
        lockouts.clear();
        running = session != nullptr;
        if (session != nullptr)
            for (auto& c : session->connections) {
                if (c->finished.load() || c->closing) continue;
                c->closing = true;
                c->closeCause = "token-changed";
                c->closeDeadline = steadySeconds() + L().stopFlushMs / 1000.0;
                (c->stage == Connection::Stage::paired ? paired : pending).push_back(c);
                if (c->introduced) introduced.insert(c.get());
            }
        if (running && servesTransportLocked()) stopping = transportLineLocked(mono(), wall(), "stopping");
        bye = wire::byeLine("token-changed");
        if (! paired.empty()) feeder.reset();
    }
    // every SHOTZ paired with the old token is told, and every one still pairing is closed
    for (auto& c : paired) { c->seal(introduced.count(c.get()) ? std::vector<Line> { stopping, bye } : std::vector<Line> { bye }); c->wantClose = true; }
    for (auto& c : pending) { c->seal({}); c->wantClose = true; }
    saveToken(running);
    const ScopedLock sl(lock);
    const auto n = static_cast<int>(paired.size());
    eventLocked("warn", sb((made ? String("new token") : String("the token was set by hand"))
                           + ": every SHOTZ must pair again with it (" + String(n) + (n == 1 ? " was" : " were") + " closed)"));
}

void ShotzBridgeServer::clearLockouts() {
    const ScopedLock sl(s->lock);
    s->lockouts.clear();
}

void ShotzBridgeServer::setProject(const String& project) {
    const ScopedLock sl(s->lock);
    s->project = wire::sanitize(project, 200);
    if (s->session != nullptr) s->session->cfg.project = s->project;
}

void ShotzBridgeServer::setTransport(const var& push) {
    auto& st = *s;
    const auto number = [&push](const char* key, double fallback) {
        const auto v = push.getProperty(key, var());
        const double d = isNumber(v) ? static_cast<double>(v) : fallback;
        return std::isfinite(d) ? d : fallback;
    };
    const ScopedLock sl(st.lock);
    const double now = st.mono();
    const auto& L = st.L();
    // 0. one push per change, in order (the page's queue): a repeat is dropped, a gap is said once a minute. A new
    //    feedId is a new feed (the page reloaded, or the bridge started again): its pushSeq starts over
    const auto feedId = push.getProperty("feedId", var()).toString();
    if (feedId != st.feedId) { st.feedId = feedId; st.lastPushSeq = 0; }
    const auto seqVar = push.getProperty("pushSeq", var());
    if (isNumber(seqVar)) {
        const auto pushSeq = static_cast<int64>(seqVar);
        if (pushSeq <= st.lastPushSeq) { ++st.pushesDropped; return; }
        if (st.lastPushSeq > 0 && pushSeq > st.lastPushSeq + 1) {
            ++st.pushGaps;
            if (now - st.lastGapLogMono >= L.pushGapLogSec) {
                st.lastGapLogMono = now;
                st.eventLocked("warn", sb("pushes " + String(st.lastPushSeq + 1) + " to " + String(pushSeq - 1)
                                          + " of StruKture's interface did not arrive " + T(SB_EM) + " SHOTZ may have missed a change"));
            }
        }
        st.lastPushSeq = pushSeq;
    }
    // 1. back-date by the page's own reading time, mapped onto this clock (shotzBridgeClock), as the UNREAL BRIDGE does;
    //    lagMs is null when the push had no mapped time or one out of range, and the push is then anchored at its arrival
    double lag = 0.0;
    st.lastLagMs = kNaN;
    const auto pageMono = push.getProperty("pageMonoSec", var());
    if (isNumber(pageMono)) {
        lag = now - static_cast<double>(pageMono);
        if (lag < L.minPageLagSec || lag > L.maxPageLagSec) { lag = 0.0; ++st.clockSkew; }
        else st.lastLagMs = lag * 1000.0;
    }
    const double anchorTime = now - juce::jmax(0.0, lag);
    // 2. the push
    const auto newSong = songOf(push.getProperty("song", var()), true);
    wire::IncomingRef newIncoming;
    if (const auto in = push.getProperty("incoming", var()); in.isObject() && in["id"].toString().isNotEmpty()) {
        const auto r = songOf(in, false);
        newIncoming.has = true;
        newIncoming.id = r.id;
        newIncoming.name = r.name;
        newIncoming.sha256 = r.sha256;
        newIncoming.failed = static_cast<bool>(in.getProperty("failed", false));
    }
    const bool newSwitching = static_cast<bool>(push.getProperty("switching", false));
    const bool loading = newSwitching || newIncoming.has;
    const double pushed = juce::jmax(0.0, number("positionSec", 0.0));
    const double newRate = juce::jlimit(0.01, 4.0, number("rate", 1.0));
    const bool newPlaying = static_cast<bool>(push.getProperty("playing", false)) && ! loading;
    const double hold = newPlaying ? juce::jlimit(0.0, L.maxHoldSec, number("holdSec", 0.0)) : 0.0;
    const double a = number("loopStartSec", 0.0), b = number("loopEndSec", 0.0);
    const bool newLooping = static_cast<bool>(push.getProperty("loopEnabled", false)) && b > a;
    // 3. what changed (the first that applies): a song is its id, its sha256, the song coming in (and whether it failed)
    //    and the switch itself
    const double predicted = st.positionAtLocked(anchorTime);
    const bool songChanged = newSong.has != st.song.has || newSong.id != st.song.id || newSong.sha256 != st.song.sha256
                          || newIncoming.has != st.incoming.has || newIncoming.id != st.incoming.id || newIncoming.failed != st.incoming.failed
                          || newSwitching != st.switching;
    String kick;
    if (! st.hasTransport) kick = newPlaying ? "play" : "seek";
    else if (songChanged) kick = "song";
    else if (newPlaying != st.playing) kick = newPlaying ? "play" : "pause";
    else if (std::abs(pushed - predicted) > L.seekJumpSec) kick = "seek";
    else if (newLooping != st.looping || (newLooping && (std::abs(a - st.loopA) > 1e-9 || std::abs(b - st.loopB) > 1e-9))) kick = "loop";
    else if (std::abs(newRate - st.rate) > 1e-6) kick = "rate";
    else if (st.stale) kick = newPlaying ? "play" : "seek";
    // 4. re-anchor only on a kick or a drift over 3 ms
    if (kick.isNotEmpty() || std::abs(pushed - predicted) > L.reanchorSec) {
        st.anchorPos = pushed;
        st.anchorMono = anchorTime + hold;
    }
    st.rate = newRate;
    st.rateV = number("rateV", newRate * 100.0);
    st.playing = newPlaying;
    st.looping = newLooping;
    st.loopA = a;
    st.loopB = b;
    st.duration = juce::jmax(0.0, number("durationSec", 0.0));
    st.song = newSong;
    st.incoming = newIncoming;
    st.switching = newSwitching;
    st.hasTransport = true;
    st.lastPushMono = now;
    const auto lat = push.getProperty("outputLatencyMs", var());
    st.outputLatencyMs = isNumber(lat) && std::isfinite(static_cast<double>(lat)) ? static_cast<double>(lat) : kNaN;
    if (st.stale) {
        st.stale = false;
        if (st.session != nullptr) st.eventLocked("info", sb(T("StruKture's interface answers again " SB_EM " SHOTZ follows the playhead")));
    }
    // 5. every change its own line, now, in order
    if (kick.isNotEmpty()) st.queueChangeLocked(kick, now);
}

var ShotzBridgeServer::setShow(const var& show) {
    auto& st = *s;
    auto answer = obj();
    if (! show.isObject()) { put(answer, "ok", false); put(answer, "error", "not-object"); return answer; }
    auto body = wire::showBody(show);                   // off the lock: up to 256 KiB of JSON
    const size_t bytes = wire::showLineOf(1u << 30, body).size();
    put(answer, "bytes", static_cast<int64>(bytes));
    if (bytes > limits.maxSendLineBytes) {
        // over 256 KiB as one line, running or not: SHOTZ keeps the last show it was sent (protocol 4)
        st.event("warn", sb("the show is over " + String(static_cast<int64>(limits.maxSendLineBytes / 1024)) + " KB as one line " + T(SB_EM)
                            + " SHOTZ keeps the last one it was sent"));
        put(answer, "ok", false);
        put(answer, "error", "too-big");
        return answer;
    }
    const ScopedLock sl(st.lock);
    put(answer, "ok", true);
    if (body == st.showBody) return answer;
    st.showPage = show;
    st.showBody = std::move(body);
    if (st.session == nullptr) return answer;          // served from rev 1 at the next start
    ++st.showRev;
    st.rebuildShowLocked();
    // no wake: the show goes at the pump's next pass (50 ms at most; the page debounces it 250 ms already), so a pause made
    // meanwhile goes ahead of it (protocol 12: a show never goes ahead of a transport change)
    put(answer, "ok", true);
    return answer;
}

void ShotzBridgeServer::setInfo(const var& info) {
    const ScopedLock sl(s->lock);
    const bool present = static_cast<bool>(info.getProperty("pluginPresent", false));
    const bool on = static_cast<bool>(info.getProperty("pluginOn", false));
    if (present == s->pluginPresent && on == s->pluginOn) return;
    s->pluginPresent = present;
    s->pluginOn = on;
    s->infoDirty = true;
    s->wakeLocked();
}

void ShotzBridgeServer::setGateHeld(bool held) {
    auto& st = *s;
    const ScopedLock sl(st.lock);
    if (held == st.held) return;                        // BACKUP on or off, a DMX tail ending: nothing changes
    const bool served = st.servesTransportLocked();
    st.held = held;
    st.roleFrom = st.role;
    st.roleChangedLocked("gate", st.mono(), served);
}

void ShotzBridgeServer::setBackupState(const BackupState& c) {
    auto& st = *s;
    if (c.role == "listen") return;                     // BACKUP makes no role change for it; never reported (rule 7)
    const ScopedLock sl(st.lock);
    ++st.roleChanges;
    const bool served = st.servesTransportLocked();
    const String wasRole = st.role, wasFrom = st.roleFrom;
    const int64 wasEpoch = st.epoch;
    const bool wasClaims = st.claimsTerm;
    st.roleFrom = st.role;                              // the bridge's own: never listen
    st.role = c.role;
    if (c.role == "off") {
        st.epoch = 0;                                   // BACKUP off carries its known epoch: the bridge says 0 (rule 6)
        st.claimsTerm = true;
        st.designation.clear();
        st.peerHost.clear();
        st.peerDesignation.clear();
        st.fireFloorSong.clear();
        st.fireFloorSec = 0.0;
    } else {
        st.epoch = c.epoch;
        st.claimsTerm = ! (c.role == "live" && c.cause == "enable");   // a switch-on LIVE claims no term
        st.designation = c.designation;
        st.peerHost = c.peerHost;
        st.peerDesignation = c.peerHost.isNotEmpty() ? c.peerDesignation : String();
        st.fireFloorSong = c.fireFloorSong;
        st.fireFloorSec = c.fireFloorSec;
    }
    if (st.role == wasRole && st.epoch == wasEpoch && st.claimsTerm == wasClaims) { st.roleFrom = wasFrom; return; }   // nothing SHOTZ sees changed: no role line
    st.roleChangedLocked(c.cause, c.atMono > 0.0 ? c.atMono : st.mono(), served);
}

bool ShotzBridgeServer::seed(const String& role, int64 epoch, bool held, bool onlyIfNoRoleChange, const String& designation) {
    auto& st = *s;
    if (role == "live" || role == "listen") return false;   // a seed is never live, so it always claims a term
    const ScopedLock sl(st.lock);
    if (onlyIfNoRoleChange && st.roleChanges > 0) return false;   // a newer role change came from BACKUP's threads: it wins
    if (! onlyIfNoRoleChange) st.roleChanges = 0;
    const bool served = st.servesTransportLocked();
    const int64 e = role == "off" ? 0 : epoch;
    const String d = role == "off" ? String() : designation;
    const bool changed = role != st.role || e != st.epoch || held != st.held || ! st.claimsTerm || d != st.designation;
    st.roleFrom = st.role;
    st.role = role;
    st.epoch = e;
    st.held = held;
    st.claimsTerm = true;
    st.designation = d;
    st.peerHost.clear();
    st.peerDesignation.clear();
    st.fireFloorSong.clear();
    st.fireFloorSec = 0.0;
    if (changed) st.roleChangedLocked("start", st.mono(), served);
    else { st.roleCause = "start"; st.roleAtMono = st.mono(); }
    return true;
}

void ShotzBridgeServer::pumpNow() {
    std::shared_ptr<Session> sess;
    { const ScopedLock sl(s->lock); sess = s->session; }
    if (sess == nullptr) return;
    const int64 want = s->passStarted.load() + 1;
    sess->wake.signal();
    const double until = steadySeconds() + 1.0;
    while (s->passDone.load() < want && steadySeconds() < until) {
        sess->wake.signal();
        juce::Thread::sleep(1);
    }
}

var ShotzBridgeServer::status(int64 since) const {
    auto& st = *s;
    const ScopedLock sl(st.lock);
    const double now = st.mono();
    const auto& L = st.L();
    const auto* sess = st.session.get();
    const auto& cfg = sess != nullptr ? sess->cfg : st.cfg;
    auto o = obj();
    put(o, "running", sess != nullptr);
    put(o, "port", sess != nullptr ? sess->port : cfg.port);
    put(o, "interface", cfg.interfaceAddress);
    put(o, "interfaceName", sess != nullptr ? sess->interfaceName : cfg.interfaceName);
    put(o, "interfaceKind", sess != nullptr ? sess->interfaceKind : String());
    put(o, "interfaceCategory", sess != nullptr ? sess->category : String());
    put(o, "adapterDown", sess != nullptr && sess->adapterDown);
    put(o, "allowRouted", cfg.allowRouted);
    put(o, "listening", sess != nullptr ? strArray(sess->listening) : var(Array<var>()));
    put(o, "addresses", sess != nullptr ? strArray(sess->addresses) : var(Array<var>()));
    put(o, "host", st.appHost);
    put(o, "error", sess != nullptr ? String() : st.errorText);
    put(o, "errorCode", sess != nullptr ? String() : st.errorCode);
    put(o, "session", sess != nullptr ? sess->id : String());
    // the token never: its last 4 characters for Settings (COPY and SHOW ask shotzBridgeToken)
    put(o, "tokenTail", st.tokenLoaded ? st.tokenNorm.getLastCharacters(4) : String());
    put(o, "tokenId", st.tokenIdHex);
    {
        Array<var> files;
        for (const auto& f : st.tokenFiles) files.add(f.getFullPathName());
        put(o, "tokenFiles", files);
    }
    put(o, "tokenError", st.tokenError);
    put(o, "computerId", st.computerIdHex);
    put(o, "project", st.project);

    auto role = obj();
    put(role, "role", st.role);
    put(role, "from", st.roleFrom);
    put(role, "epoch", st.epoch);
    put(role, "claimsTerm", st.claimsTerm);
    put(role, "held", st.held);
    put(role, "serves", st.servesTransportLocked() ? "transport" : "mirror");
    put(role, "cause", st.roleCause);
    put(role, "designation", st.designation.isNotEmpty() ? var(st.designation) : var());
    put(o, "role", role);

    auto transport = obj();
    put(transport, "seq", st.seq);
    put(transport, "state", st.stateLocked());
    put(transport, "playing", st.stateLocked() == "playing");
    put(transport, "positionSec", st.positionAtLocked(now));
    put(transport, "song", st.song.has ? var(st.song.id) : var());
    put(transport, "sha256", st.song.has && st.song.sha256.isNotEmpty() ? var(st.song.sha256) : var());
    put(transport, "incoming", st.incoming.has ? var(st.incoming.id) : var());
    put(transport, "failed", st.incoming.has && st.incoming.failed);
    put(transport, "pushAgoSec", st.lastPushMono >= 0.0 ? var(now - st.lastPushMono) : var());
    put(transport, "lagMs", num(st.lastLagMs));
    put(transport, "outputLatencyMs", num(st.outputLatencyMs));
    put(transport, "clockSkew", st.clockSkew);
    put(transport, "pushesDropped", st.pushesDropped);
    put(transport, "pushGaps", st.pushGaps);
    put(transport, "stale", st.stale);
    put(o, "transport", transport);

    auto show = obj();
    put(show, "rev", st.showRev);
    put(show, "bytes", st.showLine != nullptr ? static_cast<int64>(st.showLine->size()) : 0);
    put(show, "error", String());
    put(o, "show", show);

    auto plugin = obj();
    put(plugin, "present", st.pluginPresent);
    put(plugin, "on", st.pluginOn);
    put(o, "plugin", plugin);

    Array<var> conns;
    int pending = 0;
    if (sess != nullptr)
        for (const auto& c : sess->connections) {
            if (c->finished.load()) continue;
            if (c->stage != Connection::Stage::paired) { if (c->refuse == nullptr && ! c->closing) ++pending; continue; }
            if (c->closing) continue;
            const auto& h = c->hello;
            auto v = obj();
            put(v, "id", c->number);
            put(v, "clientId", c->clientId);
            put(v, "address", c->address);
            put(v, "via", c->via);
            put(v, "port", c->peerPort);
            put(v, "host", c->host);
            put(v, "app", h.app);
            put(v, "version", h.version);
            put(v, "show", h.show);
            put(v, "fake", c->fake);
            put(v, "feeder", st.feeder == c);
            put(v, "asksFeed", c->askedFeed);
            put(v, "pairedAgoSec", c->pairedMono >= 0.0 ? now - c->pairedMono : 0.0);
            put(v, "helloAgoSec", c->helloMono >= 0.0 ? var(now - c->helloMono) : var());
            put(v, "connected", c->helloMono >= 0.0 && now - c->helloMono < L.helloFreshSec);
            auto follow = obj();
            put(follow, "state", h.followState);
            put(follow, "thisComputer", h.followThis);
            put(follow, "why", h.followWhy);
            put(follow, "songId", h.followSong);
            put(follow, "errMs", num(h.followErrMs));
            put(v, "follow", h.hasFollow ? follow : var());
            auto clock = obj();
            put(clock, "offsetMs", num(h.clockOffsetMs));
            put(clock, "rttMs", num(h.clockRttMs));
            put(clock, "samples", num(h.clockSamples));
            put(v, "clock", clock);
            put(v, "statusPerSec", c->statusPerSec);
            put(v, "statusIn", c->statusIn);
            put(v, "cuts", c->cuts);
            put(v, "noDelay", c->noDelay);
            put(v, "queuedBytes", static_cast<int64>(c->queuedNow.load()));
            conns.add(v);
        }
    put(o, "connections", conns);
    put(o, "pending", pending);
    if (st.feeder != nullptr) {
        auto f = obj();
        put(f, "id", st.feeder->number);
        put(f, "host", st.feeder->host);
        put(f, "fake", st.feeder->fake);
        put(o, "feeder", f);
    } else {
        put(o, "feeder", var());
    }

    if (st.lastRefusedMono >= 0.0) {
        auto r = obj();
        put(r, "address", st.lastRefusedAddress);
        put(r, "code", st.lastRefusedCode);
        put(r, "agoSec", now - st.lastRefusedMono);
        put(r, "count", st.lastRefusedCount);
        put(o, "lastRefused", r);
    } else {
        put(o, "lastRefused", var());
    }

    auto statusIn = obj();
    put(statusIn, "lines", st.statusLines.load());
    put(statusIn, "msgs", st.statusMsgs.load());
    put(statusIn, "dropped", st.statusDropped.load());
    put(statusIn, "notFeeder", st.statusNotFeeder.load());
    put(statusIn, "bad", st.statusBad.load());
    put(statusIn, "overCap", st.statusOverCap.load());
    put(o, "statusIn", statusIn);

    Array<var> events;
    int64 last = since;
    for (const auto& e : st.events) {
        if (e.seq <= since) continue;
        if (events.size() >= L.eventsPerStatus) break;
        auto v = obj();
        put(v, "seq", e.seq);
        put(v, "level", e.level);
        put(v, "text", e.text);
        events.add(v);
        last = e.seq;
    }
    st.readUpTo = juce::jmax(st.readUpTo, last);
    put(o, "events", events);
    put(o, "eventSeq", st.eventSeq);
    put(o, "eventsDropped", st.dropped);

    auto counters = obj();
    put(counters, "accepted", st.accepted.load());
    put(counters, "refused", st.refused.load());
    put(counters, "badLines", st.badLines.load());
    put(counters, "transportSent", st.transportSent.load());
    put(counters, "mirrorSent", st.mirrorSent.load());
    put(counters, "timeReplies", st.timeReplies.load());
    put(counters, "timeDropped", st.timeDropped.load());
    put(counters, "bytesIn", st.bytesIn.load());
    put(counters, "bytesOut", st.bytesOut.load());
    put(o, "counters", counters);
    return o;
}

// ---- a connection's thread ------------------------------------------------------------------------------------------

namespace {
    var retryFalse() { auto o = obj(); put(o, "retry", false); return o; }
    String subnetText(const NetInterface& n) {
        const int bits = juce::jlimit(0, 32, n.prefixLength);
        const uint32_t v = (static_cast<uint32_t>(n.ip[0]) << 24) | (static_cast<uint32_t>(n.ip[1]) << 16) | (static_cast<uint32_t>(n.ip[2]) << 8) | n.ip[3];
        const uint32_t mask = bits == 0 ? 0u : (0xffffffffu << (32 - bits));
        const uint32_t net = v & mask;
        return String(net >> 24) + "." + String((net >> 16) & 255) + "." + String((net >> 8) & 255) + "." + String(net & 255) + "/" + String(bits);
    }
    bool peerAllowedBy(const ShotzBridgeServer& owner, const String& via, const String& peer, const std::vector<NetInterface>& list, bool allowRouted) {
        return owner.peerRule ? owner.peerRule(via, peer, allowRouted) : wire::peerAllowed(via, peer, list, allowRouted);
    }
    struct NetRefusal { Line line; String name, subnet; };
    NetRefusal networkRefusal(const String& viaAddress, const std::vector<NetInterface>& list) {
        const NetInterface* arrival = nullptr;
        for (const auto& n : list) if (wire::ipv4Text(n.ip) == viaAddress) arrival = &n;
        NetRefusal r;
        r.subnet = arrival != nullptr ? subnetText(*arrival) : viaAddress;
        r.name = arrival != nullptr ? arrival->name : viaAddress;
        r.line = wire::errorLine("auth-network", wire::authNetworkMessage(r.subnet), true);
        return r;
    }
    /** a lockout's key: the address, or on loopback the address and the clientId (protocol 5) */
    String lockKeyOf(const String& address, const String& clientId) { return isLoopback(address) ? address + "|" + clientId : address; }
    String wrongTokenText(const String& address) {
        return sb("refused " + address + ": wrong token. Copy the token from " + settingsPath() + " into SHOTZ.");
    }
}

void ShotzBridgeServer::Connection::closeSoon(const String& cause, double seconds) {
    std::vector<std::pair<std::shared_ptr<Connection>, Line>> lines;
    {
        const ScopedLock sl(st.lock);
        if (closeCause.isEmpty()) closeCause = cause;
        closing = true;
        closeDeadline = steadySeconds() + seconds;     // closing runs on the real clock (a test's may stand still)
        // the feeder leaves (rule 5): the feed moves now, so the same SHOTZ pairing again in this close window reclaims it
        if (st.feeder.get() == this && stage == Stage::paired && ! session.stopping.load()) {
            st.lastLeft = { clientId, st.mono(), true };
            session.promoteLocked(this, lines, hostQuoted());
        }
    }
    wantClose = true;
    for (auto& l : lines) l.first->enqueueControl(l.second);
}

void ShotzBridgeServer::Connection::fatal(const String& code, const String& message, const var& extra) {
    seal({ wire::errorLine(code, message, true, extra) });
    String cause = "authFailed";
    if (code == "too-big") cause = "tooBig";
    else if (code == "bad-json") cause = "badJson";
    else if (code == "busy") cause = "busy";
    closeSoon(cause, 0.5);
}

void ShotzBridgeServer::Connection::lingerClose() {
    const double until = steadySeconds() + 0.25;
    while (hasQueued() && ! dead.load() && steadySeconds() < until)
        if ((net::waitIo(fd, true, 10) & 2) != 0) flushSome();
    net::shutdownSend(fd);
    const double drainUntil = steadySeconds() + 0.1;
    char buf[4096];
    while (steadySeconds() < drainUntil) {
        const int r = net::waitIo(fd, false, 10);
        if ((r & 1) != 0) {
            const long n = net::recvSome(fd, buf, sizeof(buf));
            if (n == 0 || n == -2) break;
        } else if ((r & 4) != 0) {
            break;
        }
    }
    closeSocket();
}

void ShotzBridgeServer::Connection::finish(const String& cause) {
    {
        const ScopedLock sl(st.lock);
        exitCause = cause;
        const auto& L = st.L();
        if (stage == Stage::paired && ! session.stopping.load()) {
            const auto h = hostQuoted();
            if (cause == "peerBye") st.eventLocked("info", sb(h + " left" + (byeReason.isNotEmpty() ? " (it said: " + byeReason + ")" : String(" (closed)"))));
            else if (cause == "peerClosed" || cause == "readError") st.eventLocked("info", sb(h + " left (closed)"));
            else if (cause == "silent") st.eventLocked("info", sb(h + " left (nothing heard for " + secText(L.silentSec) + " s)"));
            else if (cause == "replaced") st.eventLocked("info", sb(h + " left (replaced)"));
            else if (cause == "slow") st.eventLocked("info", sb(h + " left (read too slowly)"));
            else if (cause == "tooBig") st.eventLocked("warn", sb(h + " sent a line over 1 MB " + T(SB_EM) + " closed"));
            else if (cause == "badJson") st.eventLocked("warn", sb(h + " sent " + String(L.maxBadJsonInARow) + " lines that are not JSON StruKture can read " + T(SB_EM) + " closed"));
        }
        st.infoDirty = true;
    }
    finished = true;
    session.wake.signal();
}

void ShotzBridgeServer::Connection::run() {
    const auto& L = st.L();
    Line refusal;
    { const ScopedLock sl(st.lock); refusal = refuse; }
    if (refusal != nullptr) {                          // refused at accept: one line, then close
        seal({ refusal });
        lingerClose();
        finish("authFailed");
        return;
    }
    splitter = net::LineSplitter(L.maxPreAuthLineBytes, L.maxJsonDepth);
    std::vector<char> buf(16384);
    String cause;
    for (;;) {
        const double now = st.mono();
        if (threadShouldExit()) { cause = "stopped"; break; }
        if (evicted.load()) { cause = "evicted"; break; }
        if (session.stopping.load() && ! wantClose.load()) { seal({}); closeSoon("stopped", 0.0); continue; }
        if (dead.load()) { cause = "readError"; break; }
        Stage stageNow;
        double deadline, challengeAt;
        String why;
        {
            const ScopedLock sl(st.lock);
            stageNow = stage;
            deadline = closeDeadline;
            why = closeCause;
            challengeAt = challengeMono;
        }
        const bool queued = hasQueued();
        if (wantClose.load() && (! queued || steadySeconds() > deadline)) {
            lingerClose();
            finish(why.isNotEmpty() ? why : String("closed"));
            return;
        }
        if (! wantClose.load()) {
            // the handshake's deadlines (2 s, 2 s, 4 s in all); after pairing, 20 s of silence
            const bool lateHello = stageNow == Stage::awaitHello && now - acceptedMono > L.firstHelloSec;
            const bool lateProof = stageNow == Stage::awaitProof && (now - challengeAt > L.proofSec || now - acceptedMono > L.preAuthSec);
            if (lateHello || lateProof) {
                {
                    const ScopedLock sl(st.lock);
                    st.refusalLocked(address, "auth-timeout",
                                     sb(address + " connected but did not finish pairing in " + secText(L.preAuthSec) + " s " + T(SB_EM) + " closed"),
                                     sb(address + " still connects without finishing pairing"), now);
                }
                fatal("auth-timeout", wire::errorMessage("auth-timeout"));
                continue;
            }
            if (stageNow == Stage::paired && now - lastInbound.load() > L.silentSec) {
                seal({ wire::byeLine("silent") });
                closeSoon("silent", 0.25);
                continue;
            }
        }
        const int r = net::waitIo(fd, queued, queued ? 2 : 50);
        if ((r & 2) != 0) flushSome();
        if ((r & 1) != 0) {
            const long n = net::recvSome(fd, buf.data(), buf.size());
            if (n > 0) {
                const double rxMono = st.mono(), rxWall = st.wall();
                lastInbound = rxMono;
                st.bytesIn += n;
                if (wantClose.load()) continue;           // closing: what it sends now is not read
                splitter.append(buf.data(), static_cast<size_t>(n));
                std::string line;
                for (;;) {
                    const auto kind = splitter.nextItem(line);
                    if (kind == net::LineSplitter::Kind::none) break;
                    if (kind == net::LineSplitter::Kind::bad) onBadJson(rxMono);
                    else handleLine(line, rxMono, rxWall);
                    if (wantClose.load()) break;
                }
                if (splitter.overLimit() && ! wantClose.load()) {
                    if (stageNow != Stage::paired) {
                        const ScopedLock sl(st.lock);
                        st.refusalLocked(address, "too-big", sb("refused " + address + ": its first line was over " + String(static_cast<int64>(L.maxPreAuthLineBytes / 1024)) + " KB"), {}, rxMono);
                    }
                    fatal("too-big", wire::errorMessage("too-big"));
                }
            } else if (n == 0) {
                cause = "peerClosed";
                break;
            } else if (n == -2) {
                cause = "readError";
                break;
            }
        } else if ((r & 4) != 0) {
            cause = "readError";
            break;
        }
    }
    closeSocket();
    finish(cause);
}

void ShotzBridgeServer::Connection::onBadJson(double now) {
    ++st.badLines;
    Stage stageNow;
    { const ScopedLock sl(st.lock); stageNow = stage; }
    if (stageNow != Stage::paired) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "bad-json", sb("refused " + address + ": it did not send JSON StruKture can read"), {}, now);
        }
        fatal("bad-json", wire::errorMessage("bad-json"));
        return;
    }
    if (++badInARow >= st.L().maxBadJsonInARow) { fatal("bad-json", wire::errorMessage("bad-json")); return; }
    enqueueControl(wire::errorLine("bad-json", wire::errorMessage("bad-json"), false));
}

void ShotzBridgeServer::Connection::handleLine(const std::string& text, double rxMono, double rxWall) {
    Stage stageNow;
    { const ScopedLock sl(st.lock); stageNow = stage; }
    const double now = st.mono();
    if (stageNow == Stage::paired && text.size() > st.L().maxKeptLineBytes) {
        // over welcome.maxLineBytes: dropped and counted, not fatal, not a bad line either way (protocol 4)
        ++st.statusOverCap;
        Line err;
        {
            const ScopedLock sl(st.lock);
            ++overCapSince;
            if (now - overCapErrorMono >= st.L().overCapErrorSec) {
                overCapErrorMono = now;
                auto extra = obj();
                put(extra, "dropped", overCapSince);
                err = wire::errorLine("over-cap", wire::errorMessage("over-cap"), false, extra);
                overCapSince = 0;
            }
            if (now - overCapLogMono >= st.L().statusLogSec) {
                overCapLogMono = now;
                st.eventLocked("warn", sb(hostQuoted() + " sent a line over 64 KB: dropped"));
            }
        }
        if (err != nullptr) enqueueControl(err);
        return;
    }
    var msg;
    const auto parsed = juce::JSON::parse(String::fromUTF8(text.data(), static_cast<int>(text.size())), msg);
    if (parsed.failed() || ! msg.isObject()) { onBadJson(rxMono); return; }
    badInARow = 0;
    const String type = msg.getProperty("type", var()).toString();
    if (stageNow == Stage::awaitHello) { onFirstHello(msg, type, now); return; }
    if (stageNow == Stage::awaitProof) { onProofHello(msg, type, rxMono, rxWall, now); return; }
    onPaired(msg, type, rxMono, rxWall, now);
}

void ShotzBridgeServer::Connection::onFirstHello(const var& msg, const String& type, double now) {
    if (type != "hello") {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "auth", sb("refused " + address + ": it did not start with a hello carrying the SHOTZ BRIDGE token"),
                             sb(address + " is still being refused: it did not start with a hello"), now);
        }
        fatal("auth", wire::errorMessage("auth"), retryFalse());
        return;
    }
    const String cid = wire::sanitize(msg.getProperty("clientId", var()).toString(), 200);
    const String lockKey = lockKeyOf(address, cid);
    // on loopback the lockout is the address's and the clientId's: known only now (protocol 5)
    if (isLoopback(address)) {
        double wait;
        { const ScopedLock sl(st.lock); wait = st.lockedForLocked(lockKey, now); }
        if (wait > 0.0) {
            const int secs = static_cast<int>(std::ceil(wait));
            auto extra = obj();
            put(extra, "retryAfterSec", secs);
            { const ScopedLock sl(st.lock); st.refusalLocked(address, "auth-wait", {}, {}, now); }
            fatal("auth-wait", wire::authWaitMessage(secs), extra);
            return;
        }
    }
    const String given = msg.getProperty("tokenId", var()).toString();
    String ours;
    { const ScopedLock sl(st.lock); ours = st.tokenIdHex; }
    if (ours.isEmpty() || ! wire::constantTimeEqual(given, ours)) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "auth", wrongTokenText(address), sb(address + " is still being refused: wrong token"), now);
            st.recordFailureLocked(lockKey, address, "id:" + given.substring(0, 32), now);   // a stale token retried counts once
        }
        fatal("auth", wire::errorMessage("auth"), retryFalse());
        return;
    }
    const String cn = msg.getProperty("clientNonce", var()).toString().substring(0, 64);
    const String n = st.owner.nonceSource ? st.owner.nonceSource() : wire::makeNonce();
    {
        const ScopedLock sl(st.lock);
        stage = Stage::awaitProof;
        challengeMono = now;
        clientId = cid;
        clientNonce = cn;
        nonce = n;
    }
    firstHello = msg;
    enqueueControl(wire::challengeLine(n));
}

void ShotzBridgeServer::Connection::onProofHello(const var& msg, const String& type, double rxMono, double rxWall, double now) {
    const auto& L = st.L();
    // only a hello carrying `proof` is the proof: anything else is ignored and is no strike (protocol 5)
    if (type != "hello" || msg.getProperty("proof", var()).isVoid()) return;
    String cid, cn, n, norm;
    {
        const ScopedLock sl(st.lock);
        cid = clientId;
        cn = clientNonce;
        n = nonce;
        norm = st.tokenNorm;
    }
    const String proof = msg.getProperty("proof", var()).toString().trim().toLowerCase();
    if (proof.isEmpty() || ! wire::constantTimeEqual(proof, wire::clientProof(norm, cid, n, cn))) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "auth", wrongTokenText(address), sb(address + " is still being refused: wrong token"), now);
            st.recordFailureLocked(lockKeyOf(address, cid), address, "proof#" + String(++st.proofFailures), now);
        }
        fatal("auth", wire::errorMessage("auth"), retryFalse());
        return;
    }
    const var v = msg.getProperty("v", var());
    if (! isNumber(v) || static_cast<double>(v) != 1.0) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "version", sb("refused " + address + ": it speaks SHOTZ BRIDGE protocol " + v.toString() + ", this StruKture speaks 1 "
                                                    + T(SB_EM) + " update StruKture or SHOTZ"), {}, now);
        }
        fatal("version", wire::errorMessage("version"));
        return;
    }
    const HelloInfo h = parseHello(msg, parseHello(firstHello, HelloInfo {}));
    const String serverProofHex = wire::serverProof(norm, cn, n);
    std::shared_ptr<Connection> replaced;
    std::vector<std::pair<std::shared_ptr<Connection>, Line>> feedLines;
    bool busy = false, late = false;
    std::string head;
    holdForIntro();                                  // from here every control line waits for the lines after welcome
    {
        const ScopedLock sl(st.lock);
        // NEW TOKEN, a stop or a restart came first: it is let go below without a welcome (review 2)
        late = closing || session.stopping.load() || st.session.get() != &session;
        const String newHost = wire::sanitize(h.host, 64);
        const String newQuoted = quoted(newHost, address);
        std::shared_ptr<Connection> self;
        for (auto& c : session.connections) {
            if (late) break;
            if (c.get() == this) { self = c; continue; }
            if (c->finished.load() || c->closing || c->stage != Stage::paired || cid.isEmpty() || c->clientId != cid) continue;
            replaced = c;                              // the same SHOTZ install again: checked before busy, never busy
        }
        if (late) {
            // nothing changes
        } else if (replaced == nullptr && session.pairedCountLocked() >= L.maxPaired) {
            busy = true;
            st.refusalLocked(address, "busy", sb("refused " + address + ": " + String(L.maxPaired) + " SHOTZ are connected already"), {}, now);
        } else {
            if (replaced != nullptr) {
                replaced->closing = true;
                replaced->closeCause = "replaced";
                replaced->closeDeadline = steadySeconds() + L.stopFlushMs / 1000.0;
            }
            stage = Stage::paired;
            fake = h.fake;
            askedFeed = h.feed;
            saidTakeFeed = h.takeFeed;
            hello = h;
            host = newHost;
            pairedMono = helloMono = now;
            lastInbound = now;
            st.pairedAddresses.insert(address);
            for (auto it = st.refusals.begin(); it != st.refusals.end();)
                it = it->first.startsWith(address + "|") ? st.refusals.erase(it) : std::next(it);
            // the feed belongs to a clientId (protocol 6)
            const auto current = st.feeder;
            bool feeds = false;
            String took;
            if (h.feed) {
                if (replaced != nullptr && current == replaced) {
                    feeds = true;                          // rule 4: it inherits the feed at once; no feed line
                } else if (current == nullptr) {
                    feeds = true;                          // rule 2
                } else {
                    const bool back = st.lastLeft.valid && st.lastLeft.clientId == cid && now - st.lastLeft.mono <= L.feedReclaimSec
                                   && (! h.fake || current->fake);
                    if (back) {                            // rule 6: back within 20 s, it takes the feed back
                        feeds = true;
                        feedLines.emplace_back(current, wire::makeLine(wire::feedLine(false, "reclaimed", newHost)));
                        afterIntro.push_back(wire::makeLine(wire::feedLine(true, "reclaimed", {})));
                        st.eventLocked("info", sb(newQuoted + " feeds the SHOTZ plugin now (back after " + secText(std::round(now - st.lastLeft.mono))
                                                  + " s: took the feed back from " + current->hostQuoted() + ")"));
                    } else if (! h.fake && current->fake) {   // rule 2: a real client takes the feed from a fake
                        feeds = true;
                        feedLines.emplace_back(current, wire::makeLine(wire::feedLine(false, "displaced", newHost)));
                        took = " (took the feed from the TEST CLIENT " + current->hostQuoted() + ")";
                    } else if (h.takeFeed && (! h.fake || current->fake)) {   // rule 3, in a pairing hello
                        feeds = true;
                        st.lastLeft.valid = false;         // the operator chose: a feeder back from a blip does not undo it
                        feedLines.emplace_back(current, wire::makeLine(wire::feedLine(false, "taken", newHost)));
                        took = " (took the feed from " + current->hostQuoted() + ")";
                    } else if (h.takeFeed) {
                        st.eventLocked("info", sb("the TEST CLIENT " + newQuoted + " asked for the feed: a real SHOTZ feeds the SHOTZ plugin, so it keeps it"));
                    }
                }
            } else if (replaced != nullptr && current == replaced) {
                // rule 4: a replacing connection that does not ask leaves the feed, as rule 5
                st.lastLeft = { cid, now, true };
                session.promoteLocked(replaced.get(), feedLines, replaced->hostQuoted());
            }
            if (feeds) {
                st.feeder = self;
                if (st.lastLeft.clientId == cid) st.lastLeft.valid = false;
                if (took.isNotEmpty()) st.eventLocked("info", sb(newQuoted + " feeds the SHOTZ plugin now" + took));
            }
            st.infoDirty = true;
            String what = h.app.isNotEmpty() ? h.app : String("SHOTZ");
            if (h.version.isNotEmpty()) what += " " + h.version;
            const String role = feeds ? String("feeds the SHOTZ plugin")
                              : st.feeder != nullptr ? T("watches " SB_EM " ") + st.feeder->hostQuoted() + " feeds the SHOTZ plugin"
                              : String("watches");
            st.eventLocked("info", sb(newQuoted + " (" + address + ") paired " + T(SB_DOT) + " " + what + " " + T(SB_DOT) + " " + role
                                      + (h.fake ? T(" " SB_EM " a TEST CLIENT") : String())));
            wire::WelcomeHead w;
            w.version = st.appVersion;
            w.build = st.appBuild;
            w.host = st.appHost;
            w.project = st.project;
            w.session = session.id;
            w.connection = number;
            w.computerId = st.computerIdHex;
            w.feeder = feeds;
            w.transportHz = static_cast<int>(std::lround(1.0 / juce::jmax(0.001, L.transportPeriodSec)));
            w.maxLineBytes = static_cast<int64>(L.maxKeptLineBytes);
            w.serverProof = serverProofHex;
            w.t0 = msg.getProperty("t0", var());
            w.rxMono = rxMono;
            w.rxWall = rxWall;
            head = wire::welcomeHead(w);
        }
    }
    if (late) { seal({}); closeSoon("stopped", 0.0); return; }
    if (replaced != nullptr) { replaced->seal({ wire::byeLine("replaced") }); replaced->wantClose = true; }
    for (auto& fl : feedLines) fl.first->enqueueControl(fl.second);
    if (busy) { fatal("busy", wire::errorMessage("busy")); return; }
    enqueueTime(std::move(head));                    // the welcome's tx stamps are taken as it enters the socket
    splitter.setMax(L.maxLineBytes);
    { const ScopedLock sl(st.lock); ready = true; }
    session.wake.signal();                           // the pump queues role, show, info and the first transport or mirror
}

void ShotzBridgeServer::Connection::onPaired(const var& msg, const String& type, double rxMono, double rxWall, double now) {
    const auto& L = st.L();
    if (type == "time") {
        if (now - timeWindowStart >= 1.0) { timeWindowStart = now; timeCount = 0; }
        if (++timeCount > L.maxTimeRepliesPerSec) { ++st.timeDropped; return; }   // unanswered, never a bad line
        std::string head = "{\"v\":1,\"type\":\"time\",\"id\":" + wire::jsonValue(msg.getProperty("id", var())) + ",\"t0\":"
                         + wire::jsonValue(msg.getProperty("t0", var())) + ",\"rxMono\":" + wire::fixed(rxMono, 6).toStdString()
                         + ",\"rxWall\":" + wire::fixed(rxWall, 6).toStdString();
        ++st.timeReplies;
        enqueueTime(std::move(head));
        return;
    }
    if (type == "status") { onStatusLine(msg, now); return; }
    if (type == "hello") {
        std::vector<std::pair<std::shared_ptr<Connection>, Line>> lines;
        {
            const ScopedLock sl(st.lock);
            const auto old = hello;
            auto h = parseHello(msg, old);
            h.fake = old.fake;                     // fake and feed are the pairing's
            h.feed = old.feed;
            const auto q = [&] { return quoted(h.host.isNotEmpty() ? wire::sanitize(h.host, 64) : host, address); };
            if (h.hasFollow && (! old.hasFollow || h.followState != old.followState || h.followThis != old.followThis || h.followWhy != old.followWhy)) {
                if (h.followState == "following") st.eventLocked("info", sb(q() + (h.followThis ? " follows this computer" : " follows another StruKture")));
                else if (h.followState == "held") st.eventLocked("info", sb(q() + " holds" + (h.followWhy.isNotEmpty() ? ": " + h.followWhy : String())));
            }
            hello = h;
            helloMono = now;
            if (h.host.isNotEmpty()) host = wire::sanitize(h.host, 64);
            // TAKE FEED: the rising edge (rule 3); one hello per press
            const bool edge = h.takeFeed && ! saidTakeFeed;
            saidTakeFeed = h.takeFeed;
            std::shared_ptr<Connection> self;
            for (auto& c : session.connections) if (c.get() == this) self = c;
            if (edge && askedFeed && ! closing && self != nullptr && st.feeder != self) {
                const auto current = st.feeder;
                if (current == nullptr || ! fake || current->fake) {
                    st.feeder = self;
                    st.infoDirty = true;
                    st.lastLeft.valid = false;             // the operator chose: a feeder back from a blip does not undo it
                    if (current != nullptr) lines.emplace_back(current, wire::makeLine(wire::feedLine(false, "taken", host)));
                    lines.emplace_back(self, wire::makeLine(wire::feedLine(true, "took", {})));
                    st.eventLocked("info", sb(hostQuoted() + " feeds the SHOTZ plugin now"
                                              + (current != nullptr ? " (took the feed from " + current->hostQuoted() + ")" : String())));
                } else {
                    st.eventLocked("info", sb("the TEST CLIENT " + hostQuoted() + " asked for the feed: a real SHOTZ feeds the SHOTZ plugin, so it keeps it"));
                }
            }
        }
        for (auto& l : lines) l.first->enqueueControl(l.second);
        return;
    }
    if (type == "bye") {
        { const ScopedLock sl(st.lock); byeReason = wire::sanitize(msg.getProperty("reason", var()).toString(), 200); }
        seal({});
        closeSoon("peerBye", 0.0);
        return;
    }
    // unknown types are ignored (protocol 4); protocol 1 has no inbound type that writes StruKture state
}

void ShotzBridgeServer::Connection::onStatusLine(const var& msg, double now) {
    const auto& L = st.L();
    Line err;
    std::shared_ptr<Connection> feederNow;
    bool isFeeder = false;
    {
        const ScopedLock sl(st.lock);
        feederNow = st.feeder;
        isFeeder = feederNow != nullptr && feederNow.get() == this && ! closing;
        if (! isFeeder) {
            // rule 7: dropped and counted; error not-feeder once per connection
            ++st.statusNotFeeder;
            if (! notFeederSaid) {
                notFeederSaid = true;
                auto extra = obj();
                put(extra, "feeder", feederNow != nullptr ? var(feederNow->host) : var());
                err = wire::errorLine("not-feeder", wire::errorMessage("not-feeder"), false, extra);
                st.eventLocked("warn", feederNow != nullptr
                    ? sb(hostQuoted() + " sends status, but " + feederNow->hostQuoted() + " feeds the SHOTZ plugin: " + (host.isNotEmpty() ? host : address) + "'s status is ignored")
                    : sb(hostQuoted() + " sends status, but it did not ask to feed the SHOTZ plugin: its status is ignored"));
            }
        }
    }
    if (! isFeeder) { if (err != nullptr) enqueueControl(err); return; }
    auto check = wire::validateStatus(msg, L.maxStatusEntries, L.maxStatusArgs, L.maxStatusChars);
    const int raw = static_cast<int>(check.kept.size()) + check.dropped;
    if (! check.ok) {
        ++st.statusBad;
        const ScopedLock sl(st.lock);
        if (now - badLogMono >= L.statusLogSec) { badLogMono = now; st.eventLocked("warn", sb(hostQuoted() + " sent a status line StruKture cannot use: dropped")); }
        return;
    }
    if (! check.hasSeq || check.seq <= statusSeq) { st.statusDropped += static_cast<int64>(check.kept.size()); return; }   // seq rises
    statusSeq = check.seq;
    // the rates: 100 lines and 600 entries a second per connection
    if (now - statusWindowStart >= 1.0) {
        const ScopedLock sl(st.lock);
        statusPerSec = statusEntriesInWindow;
        statusWindowStart = now;
        statusLinesInWindow = 0;
        statusEntriesInWindow = 0;
    }
    if (statusLinesInWindow + 1 > L.maxStatusLinesPerSec || statusEntriesInWindow + raw > L.maxStatusEntriesPerSec) {
        st.statusDropped += static_cast<int64>(check.kept.size());
        const ScopedLock sl(st.lock);
        if (now - rateLogMono >= L.statusLogSec) {
            rateLogMono = now;
            st.eventLocked("warn", sb(hostQuoted() + " sent more than " + String(L.maxStatusEntriesPerSec) + " status messages a second: "
                                      + String(static_cast<int64>(check.kept.size())) + " dropped"));
        }
        return;
    }
    ++statusLinesInWindow;
    statusEntriesInWindow += raw;
    String host2;
    {
        const ScopedLock sl(st.lock);
        if (check.dropped > 0) {
            st.statusBad += check.dropped;
            if (now - badLogMono >= L.statusLogSec) {
                badLogMono = now;
                st.eventLocked("warn", sb(hostQuoted() + " sent " + plural(check.dropped, "status message", "status messages") + " StruKture cannot use: dropped"));
            }
        }
        ++st.statusLines;
        st.statusMsgs += static_cast<int64>(check.kept.size());
        ++statusIn;
        for (const auto& e : check.kept) if (e.address == "/shotz/status/cut") ++cuts;
    }
    if (! check.kept.empty() && st.owner.onStatus) st.owner.onStatus(std::move(check.kept), address, peerPort);
}

// ---- the listener ---------------------------------------------------------------------------------------------------

void ShotzBridgeServer::Session::listenRun(FnThread& t) {
    const auto& L = st.L();
    if (adapterId.isNotEmpty() && st.owner.networkCategory) {
        const auto cat = st.owner.networkCategory(adapterId);         // COM, on this thread
        const ScopedLock sl(st.lock);
        category = cat;
        if (cat == "public")
            st.eventLocked("warn", sb(interfaceName + " is on a Public network: Windows blocks StruKture there unless it is allowed on Public networks "
                                      "(Windows Security " + T(SB_GT) + " Firewall & network protection " + T(SB_GT) + " Allow an app through firewall "
                                      + T(SB_GT) + " StruKture)"));
    }
    double nextCheck = st.mono() + L.rebindCheckSec;
    while (! t.threadShouldExit() && ! stopping.load()) {
        std::vector<std::pair<int, juce::StreamingSocket*>> handles;
        {
            std::lock_guard<std::mutex> g(listenMutex);
            for (auto& l : listeners) if (l.socket != nullptr) handles.emplace_back(l.socket->getRawSocketHandle(), l.socket.get());
        }
        if (handles.empty()) juce::Thread::sleep(25);
        for (const auto& h : handles) {
            if (t.threadShouldExit() || stopping.load()) break;
            const int r = net::waitIo(h.first, false, 25);
            if ((r & 1) == 0) { if ((r & 4) != 0) juce::Thread::sleep(5); continue; }
            std::unique_ptr<juce::StreamingSocket> c;
            {
                std::lock_guard<std::mutex> g(listenMutex);
                bool open = false;
                for (auto& l : listeners) if (l.socket.get() == h.second) open = true;
                if (open) c.reset(h.second->waitForNextConnection());   // JUCE sets TCP_NODELAY on it (protocol 4)
            }
            if (c != nullptr) accept(std::move(c));
        }
        if (st.mono() >= nextCheck) {
            rebindCheck();
            nextCheck = st.mono() + L.rebindCheckSec;
        }
    }
}

void ShotzBridgeServer::Session::accept(std::unique_ptr<juce::StreamingSocket> socket) {
    const auto& L = st.L();
    const int fd = socket->getRawSocketHandle();
    net::setNonBlocking(fd);
    net::setNoSigPipe(fd);
    const String address = socket->getHostName();
    const String viaAddress = net::localAddressOf(fd);
    std::vector<NetInterface> list;
    bool allowRouted;
    {
        const ScopedLock sl(st.lock);
        list = ifaces;
        allowRouted = cfg.allowRouted;
    }
    const auto holds = [&viaAddress](const std::vector<NetInterface>& l) {
        for (const auto& n : l) if (wire::ipv4Text(n.ip) == viaAddress) return true;
        return false;
    };
    if (! viaAddress.startsWith("127.") && ! holds(list) && st.owner.interfaces) {
        list = st.owner.interfaces();
        const ScopedLock sl(st.lock);
        ifaces = list;
    }
    const bool allowed = peerAllowedBy(st.owner, viaAddress, address, list, allowRouted);
    const int remotePort = peerPortOf(fd);
    const bool noDelay = noDelayOf(fd);
    const double now = st.mono();
    std::shared_ptr<Connection> conn;
    {
        const ScopedLock sl(st.lock);
        // stop() has begun (its stopping is set under this lock): this one is in no list it seals - it never runs (review 2)
        if (stopping.load()) { socket->close(); return; }
        ++st.accepted;
        conn = std::make_shared<Connection>(st, *this, ++st.connectionCounter, std::move(socket), address, viaAddress, remotePort, noDelay, now);
        if (! allowed) {
            const auto r = networkRefusal(viaAddress, list);
            conn->refuse = r.line;
            st.refusalLocked(address, "auth-network", sb("refused " + address + ": it is not on " + r.name + "'s network (" + r.subnet + "). Tick Allow routed computers in "
                                                         + settingsPath() + " if it reaches StruKture through a router or VPN."),
                             sb(address + " is still being refused: it is not on " + r.name + "'s network"), now);
        } else if (const double wait = isLoopback(address) ? 0.0 : st.lockedForLocked(address, now); wait > 0.0) {
            // off loopback the lockout is the address's (on loopback it waits for the clientId, at hello #1)
            const int secs = static_cast<int>(std::ceil(wait));
            auto extra = obj();
            put(extra, "retryAfterSec", secs);
            conn->refuse = wire::errorLine("auth-wait", wire::authWaitMessage(secs), true, extra);
            st.refusalLocked(address, "auth-wait", {}, {}, now);
        } else {
            // the pending caps: at most 2 a computer, 16 in all - the oldest goes, first from computers that never paired
            std::vector<std::shared_ptr<Connection>> pendingAll, pendingHere, evict;
            for (auto& c : connections)
                if (! c->finished.load() && ! c->closing && ! c->evicted.load() && c->refuse == nullptr && c->stage != Connection::Stage::paired) {
                    pendingAll.push_back(c);
                    if (c->address == address) pendingHere.push_back(c);
                }
            const auto older = [](const auto& a, const auto& b) { return a->acceptedMono < b->acceptedMono; };
            std::sort(pendingAll.begin(), pendingAll.end(), older);
            std::sort(pendingHere.begin(), pendingHere.end(), older);
            if (static_cast<int>(pendingHere.size()) >= L.maxPendingPerAddress) {
                evict.push_back(pendingHere.front());
                pendingAll.erase(std::remove(pendingAll.begin(), pendingAll.end(), pendingHere.front()), pendingAll.end());
            }
            if (static_cast<int>(pendingAll.size()) >= L.maxPending) {
                auto pick = pendingAll.front();
                for (auto& c : pendingAll) if (st.pairedAddresses.count(c->address) == 0) { pick = c; break; }
                evict.push_back(pick);
            }
            for (auto& e : evict) { e->evicted = true; e->closing = true; e->closeCause = "evicted"; }
            if (! evict.empty() && now - st.lastEvictEventMono >= 10.0) {
                st.lastEvictEventMono = now;
                st.eventLocked("warn", sb(T("too many unpaired connections from the network " SB_EM " the oldest were closed")));
            }
        }
        connections.push_back(conn);
    }
    conn->startThread();
}

void ShotzBridgeServer::Session::closeRouted() {
    std::vector<std::pair<std::shared_ptr<Connection>, Line>> closed;
    {
        const ScopedLock sl(st.lock);
        for (auto& c : connections) {
            if (c->finished.load() || c->closing || c->refuse != nullptr) continue;
            if (peerAllowedBy(st.owner, c->via, c->address, ifaces, false)) continue;
            const auto r = networkRefusal(c->via, ifaces);
            c->closing = true;
            c->closeCause = "network";
            c->closeDeadline = steadySeconds() + st.L().stopFlushMs / 1000.0;
            const String who = c->stage == Connection::Stage::paired ? c->hostQuoted() + " (" + c->address + ")" : c->address;
            st.eventLocked("warn", sb(who + " is not on " + r.name + "'s network (" + r.subnet + ") and Allow routed computers is off now " + T(SB_EM) + " closed"));
            closed.emplace_back(c, r.line);
        }
    }
    for (auto& c : closed) { c.first->seal({ c.second }); c.first->wantClose = true; }
}

void ShotzBridgeServer::Session::rebindCheck() {
    String want, name, bound;
    {
        const ScopedLock sl(st.lock);
        want = cfg.interfaceAddress;
        name = interfaceName;
        bound = boundAddress;
    }
    auto list = st.owner.interfaces ? st.owner.interfaces() : std::vector<NetInterface> {};
    {
        const ScopedLock sl(st.lock);
        ifaces = list;
    }
    if (want == "all" || want == "127.0.0.1" || name.isEmpty()) return;
    const NetInterface* hit = nullptr;
    for (const auto& n : list) if (! n.loopback && n.name == name) { hit = &n; break; }
    if (hit == nullptr) {
        const ScopedLock sl(st.lock);
        if (! adapterDown) {
            adapterDown = true;
            st.eventLocked("warn", sb(name + " (" + bound + ") went down " + T(SB_EM) + " no SHOTZ can connect on it until it is back"));
        }
        return;
    }
    { const ScopedLock sl(st.lock); adapterDown = false; }
    const String now = wire::ipv4Text(hit->ip);
    if (now == bound) return;
    auto sock = std::make_unique<juce::StreamingSocket>();
    if (! sock->createListener(port, now)) {
        st.event("warn", sb("could not listen on " + now + ":" + String(port) + " " + T(SB_EM) + " SHOTZ can still reach this computer at " + bound));
        return;
    }
    net::setNonBlocking(sock->getRawSocketHandle());
    {
        std::lock_guard<std::mutex> g(listenMutex);
        for (auto& l : listeners)
            if (l.address == bound) { if (l.socket != nullptr) l.socket->close(); l.socket = std::move(sock); l.address = now; break; }
    }
    {
        const ScopedLock sl(st.lock);
        st.eventLocked("info", sb(name + " now has " + now + " (it had " + bound + ") " + T(SB_EM) + " listening there; SHOTZ may need the new address"));
        boundAddress = now;
        cfg.interfaceAddress = now;
        st.cfg.interfaceAddress = now;
        addresses = StringArray(now);
        listening.clear();
        std::lock_guard<std::mutex> g(listenMutex);
        for (const auto& l : listeners) listening.add(l.address + ":" + String(port));
    }
    st.saveToken(true);
}

// ---- the pump -------------------------------------------------------------------------------------------------------

void ShotzBridgeServer::Session::pumpRun(FnThread& t) {
    const auto& L = st.L();
    double nextTransport = st.mono(), nextMirror = st.mono(), nextInfo = st.mono();
    while (! t.threadShouldExit() && ! stopping.load()) {
        double now = st.mono();
        bool serves;
        { const ScopedLock sl(st.lock); serves = st.servesTransportLocked(); }
        const double until = juce::jmin(serves ? nextTransport : nextMirror, nextInfo);
        wake.wait(juce::jlimit(1, 50, static_cast<int>(std::ceil((until - now) * 1000.0))));
        if (t.threadShouldExit() || stopping.load()) break;
        const int64 pass = ++st.passStarted;
        now = st.mono();
        const double wallNow = st.wall();

        std::vector<Item> items;
        Line tick, mirror, info, show;
        int64 showRev = 0;
        bool infoDue = false, mirrorItem = false;
        std::vector<std::shared_ptr<Connection>> regular, reaped;
        std::vector<std::pair<std::shared_ptr<Connection>, std::vector<Line>>> intros;
        {
            const ScopedLock sl(st.lock);
            // the page silent for 1.5 s while playing: stale, held where it had got to (protocol 9)
            if (st.playing && st.hasTransport && ! st.stale && st.lastPushMono >= 0.0 && now - st.lastPushMono > L.stalePageSec) {
                const double heldAt = st.positionAtLocked(now);
                st.anchorPos = heldAt;
                st.anchorMono = now;
                st.playing = false;
                st.stale = true;
                st.eventLocked("warn", sb("StruKture's interface stopped answering for " + secText(L.stalePageSec) + " s while playing " + T(SB_EM)
                                          + " SHOTZ holds at " + String(heldAt, 1) + " s"));
                st.queueChangeLocked("stale", now);
            }
            items.swap(st.outbox);
            serves = st.servesTransportLocked();
            for (auto& c : connections) {
                if (c->finished.load()) { reaped.push_back(c); continue; }
                if (c->stage != Connection::Stage::paired || ! c->ready || c->closing) continue;
                if (c->introduced) regular.push_back(c);
                else intros.push_back({ c, {} });
            }
            if (serves && now >= nextTransport) {
                const double pos = st.positionAtLocked(now);
                const bool wrapped = st.looping && st.playing && st.lastSentPosition >= 0.0 && pos + 1e-9 < st.lastSentPosition;
                tick = st.transportLineLocked(now, wallNow, wrapped ? "loop" : "tick");
                st.lastSentPosition = pos;
            }
            if (! serves && now >= nextMirror) mirror = st.mirrorLineLocked(now);
            infoDue = now >= nextInfo || st.infoDirty;
            st.infoDirty = false;
            const int clients = pairedCountLocked();
            if (infoDue || ! intros.empty()) info = st.infoLineLocked(clients);
            show = st.showLine;
            showRev = st.showRev;
            if (show == nullptr) show = std::make_shared<const std::string>(wire::showLine(defaultShow(), showRev, L.maxSendLineBytes));
            for (auto& [c, lines] : intros) {
                // after welcome, in this order: role, show, info, then one transport (reason connect) or one mirror
                lines.push_back(st.roleLineLocked());
                lines.push_back(show);
                lines.push_back(info);
                lines.push_back(serves ? st.transportLineLocked(now, wallNow, "connect") : st.mirrorLineLocked(now));
                for (auto& l : c->afterIntro) lines.push_back(l);
                c->afterIntro.clear();
                c->introduced = true;
                c->showSent = showRev;
            }
        }

        // hand out: the ordered changes, then the tick, mirror, show and info (connections paired in this pass got their
        // first lines instead: what the changes said is in them)
        for (auto& c : regular) {
            for (const auto& item : items) {
                if (item.kind == Item::Kind::role) {
                    if (item.dropTransport) c->dropTransport();
                    if (item.dropMirror) c->dropMirror();
                    c->enqueueControl(item.line);
                } else if (item.kind == Item::Kind::change) {
                    c->enqueueChange(item.line);
                } else {
                    c->setMirrorSlot(item.line);
                }
            }
            if (tick != nullptr) c->setTickSlot(tick);
            if (mirror != nullptr) c->setMirrorSlot(mirror);
            if (c->showSent != showRev) { c->setShowSlot(show); c->showSent = showRev; }
            if (infoDue && info != nullptr) c->setInfoSlot(info);
        }
        for (auto& [c, lines] : intros) c->enqueueIntro(lines);
        for (const auto& item : items) if (item.kind == Item::Kind::mirror || (item.kind == Item::Kind::role && item.dropTransport)) mirrorItem = true;

        if (tick != nullptr) {
            nextTransport += L.transportPeriodSec;
            if (nextTransport < now - 0.1) nextTransport = now + L.transportPeriodSec;
        }
        if (mirror != nullptr || mirrorItem) nextMirror = now + L.mirrorPeriodSec;
        if (infoDue) nextInfo = now + L.infoPeriodSec;

        // reap the connections that ended; when the feeder left, the oldest that asked to feed is promoted (rule 5)
        if (! reaped.empty()) {
            for (auto& c : reaped) c->waitForThreadToExit(200);
            std::vector<std::pair<std::shared_ptr<Connection>, Line>> feedLines;
            {
                const ScopedLock sl(st.lock);
                for (auto& c : reaped) {
                    connections.erase(std::remove(connections.begin(), connections.end(), c), connections.end());
                    if (c->stage != Connection::Stage::paired || st.feeder != c) continue;
                    st.lastLeft = { c->clientId, now, true };
                    promoteLocked(c.get(), feedLines, c->hostQuoted());
                }
                st.infoDirty = true;
            }
            for (auto& fl : feedLines) fl.first->enqueueControl(fl.second);
        }
        st.passDone = pass;
    }
}

} // namespace strukture::shotz
