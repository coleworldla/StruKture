// UnrealBridgeServer.cpp - see the header. [0.41.0]
//
// The rule written at the top of both socket users (here and McpGateway.cpp): these sockets are read only with
// net::recvSome after net::waitIo said readable; StreamingSocket::read(..., true) is never called on them (it would
// switch a Windows socket back to blocking).
//
// Locks: State::lock (a juce::CriticalSection) guards every piece of server state and each session's connections
// vector; each Connection's sendMutex guards its outbound queue and its raw sends. Never both at once: snapshot the
// shared_ptrs under the lock, release it, then work per connection under its own sendMutex. No JSON parse, file read or
// socket call under State::lock.

#ifdef _WIN32
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <winsock2.h>
 #include <ws2tcpip.h>
 #include <windows.h>
#endif

#include "UnrealBridgeServer.h"
#include "net/NetCategory.h"
#include "net/FnThread.h"
#include "net/SocketIo.h"

#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>
#include <random>
#include <thread>

namespace strukture::unreal {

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
    #define UB_EM "\xe2\x80\x94"
    #define UB_DOT "\xc2\xb7"
    #define UB_GT "\xe2\x80\xba"
    String T(const char* utf8) { return String::fromUTF8(utf8); }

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
    var strArray(const StringArray& a) { Array<var> out; for (const auto& s : a) out.add(s); return var(out); }
    bool isNumber(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
    String quoted(const String& host, const String& address) { return "\"" + (host.isNotEmpty() ? host : address) + "\""; }

    using net::FnThread;

    /** "no-unreal" / "no-blender": nothing drives the panel */
    String noneCode(const BridgeProduct& p) { return "no-" + p.key; }

    /** the answer to an `ask`: its id, ok, and whatever the page said */
    Line answerLine(const var& id, const var& fields) {
        auto m = obj();
        put(m, "v", 1);
        put(m, "type", "answer");
        put(m, "id", id);
        put(m, "ok", false);
        if (auto* o = fields.getDynamicObject())
            for (const auto& p : o->getProperties())
                if (p.name.toString() != "v" && p.name.toString() != "type" && p.name.toString() != "id") m.getDynamicObject()->setProperty(p.name, p.value);
        return wire::lineOf(m);
    }
    var refusal(const char* code, const String& error) { auto o = obj(); put(o, "code", code); put(o, "error", error); return o; }

    /** an InputStream over a file that turns empty once `stop` says so (the hash is then discarded) */
    class CancellableInputStream : public juce::InputStream {
    public:
        CancellableInputStream(juce::FileInputStream& s, std::function<bool()> stopNow) : in(s), stop(std::move(stopNow)) {}
        int64 getTotalLength() override { return in.getTotalLength(); }
        bool isExhausted() override { return stop() || in.isExhausted(); }
        int read(void* dest, int n) override { return stop() ? 0 : in.read(dest, n); }
        int64 getPosition() override { return in.getPosition(); }
        bool setPosition(int64 p) override { return in.setPosition(p); }
    private:
        juce::FileInputStream& in;
        std::function<bool()> stop;
    };

    String mimeFor(const String& ext) {
        const auto e = ext.toLowerCase();
        if (e == "mp3") return "audio/mpeg";
        if (e == "wav") return "audio/wav";
        if (e == "aif" || e == "aiff") return "audio/aiff";
        if (e == "flac") return "audio/flac";
        if (e == "m4a") return "audio/mp4";
        if (e == "ogg") return "audio/ogg";
        return "application/octet-stream";
    }
} // namespace

// ---- state ----------------------------------------------------------------------------------------------------------

namespace {
    struct Offer { String song, path, sha256, name; int64 size = 0; };

    struct Body {
        std::string text;
        String version, kind, song, keysVersion, moodsVersion;
        std::vector<Line> parts;                  // built by the pump only
        bool built = false;
    };

    struct RequestRec {
        String id, type, state = "sent", code, error, stage, assetName, bake, lanesVersion, hostQuoted;
        double progress = 0.0, startedMono = 0.0, lastWordMono = 0.0;
        int rev = 0, connection = 0;
        Line line;
        /** queued behind a baked body that is still going out: its deadline starts when its line goes [0.41.0] */
        bool held = false;
    };

    struct Stored { String id, origin; bool fake = false; std::shared_ptr<const std::string> text; double mono = 0.0; };

    struct HelloInfo {
        String app, plugin, engine, host, os, project, level, levelVersion, mode, song, lanesVersion, moodsVersion, role;
        bool live = false, following = false, playing = false, hasFollowing = false, takeOver = false, fake = false;
        StringArray missing;
        double applied = kNaN, problems = kNaN, feedErrMs = kNaN, appliedMonoSec = kNaN, appliedPositionSec = kNaN,
               appliedAgoMs = kNaN, fps = kNaN, clockOffsetMs = kNaN, clockRttMs = kNaN, clockSamples = kNaN, bindingsRev = kNaN;
    };

    HelloInfo parseHello(const var& m, HelloInfo h) {
        const auto text = [&m](const char* key, String& into) {
            const auto v = m.getProperty(key, var());
            if (! v.isVoid()) into = wire::sanitize(v.toString(), 200);
        };
        const auto flag = [&m](const char* key, bool& into) {
            const auto v = m.getProperty(key, var());
            if (v.isBool() || isNumber(v)) { into = static_cast<bool>(v); return true; }
            return false;
        };
        const auto number = [&m](const char* key, double& into) {
            const auto v = m.getProperty(key, var());
            if (isNumber(v)) into = static_cast<double>(v);
        };
        text("app", h.app); text("plugin", h.plugin); text("engine", h.engine); text("host", h.host); text("os", h.os);
        text("project", h.project); text("level", h.level); text("levelVersion", h.levelVersion); text("mode", h.mode);
        text("song", h.song); text("lanesVersion", h.lanesVersion); text("moodsVersion", h.moodsVersion); text("role", h.role);
        flag("live", h.live); flag("playing", h.playing); flag("takeOver", h.takeOver); flag("fake", h.fake);
        if (flag("following", h.following)) h.hasFollowing = true;
        number("applied", h.applied); number("problems", h.problems); number("feedErrMs", h.feedErrMs);
        number("appliedMonoSec", h.appliedMonoSec); number("appliedPositionSec", h.appliedPositionSec);
        number("appliedAgoMs", h.appliedAgoMs); number("fps", h.fps); number("bindingsRev", h.bindingsRev);
        if (const auto* missing = m.getProperty("missing", var()).getArray()) {
            h.missing.clear();
            for (int i = 0; i < missing->size() && i < 200; ++i) h.missing.add(wire::sanitize((*missing)[i].toString(), 200));
        }
        const auto clock = m.getProperty("clock", var());
        if (clock.isObject()) {
            if (isNumber(clock["offsetMs"])) h.clockOffsetMs = static_cast<double>(clock["offsetMs"]);
            if (isNumber(clock["rttMs"])) h.clockRttMs = static_cast<double>(clock["rttMs"]);
            if (isNumber(clock["samples"])) h.clockSamples = static_cast<double>(clock["samples"]);
        }
        return h;
    }

    /** one stretch of the playhead line, from `from` (the reading time it starts at) until the next one's - a hello's
     *  APPLIED is judged on the stretch it was applied on, so a seek since does not count against it [0.41.0] */
    struct Segment {
        double from = 0.0, known = 0.0;           // known: when the host had it - Unreal cannot have had it before
        bool jump = false;                        // it starts with a jump (play, pause, seek, song, stale), not a drift or a rate step
        double anchorPos = 0.0, anchorMono = 0.0, rate = 1.0, duration = 0.0, loopA = 0.0, loopB = 0.0;
        bool playing = false, looping = false, hasSong = false;
        String songId;
        /** held at anchorPos until anchorMono (a play or a seek not heard yet), never extrapolated back */
        double positionAt(double m) const {
            double p = anchorPos;
            if (playing) {
                p += juce::jmax(0.0, m - anchorMono) * rate;
                if (looping && p >= loopB && anchorPos < loopB) p = loopA + std::fmod(p - loopA, loopB - loopA);
            }
            return duration > 0.0 ? juce::jlimit(0.0, duration, p) : juce::jmax(0.0, p);
        }
    };
} // namespace

struct UnrealBridgeServer::State {
    explicit State(UnrealBridgeServer& o) : owner(o) {}
    UnrealBridgeServer& owner;
    Limits& L() const { return owner.limits; }
    /** the program this bridge serves: its words, ports and origin key [0.72.0] */
    const BridgeProduct& P() const { return owner.product; }
    String ub(const String& tail) const { return P().bridge + T(" " UB_EM " ") + tail; }
    String settingsPath() const { return T("Settings " UB_GT " ") + P().bridge; }
    double mono() const { return owner.monoClock ? owner.monoClock() : steadySeconds(); }
    double wall() const { return owner.wallClock ? owner.wallClock() : wallSeconds(); }

    mutable juce::CriticalSection lock;
    String appVersion, appBuild, appHost;

    // token
    std::mutex tokenMutex;                        // loading and writing the file (never under `lock`)
    Array<File> tokenFiles;
    bool tokenLoaded = false;
    String tokenNorm, tokenIdHex, tokenCreated, tokenError, lastExit = "first";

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

    // refusals and lockouts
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

    // the transport anchor (NotchLinkServer's model)
    double anchorPos = 0.0, anchorMono = 0.0, rate = 1.0, duration = 0.0, loopA = 0.0, loopB = 0.0;
    bool playing = false, looping = false, hasTransport = false, stale = false, hasSong = false;
    String songId, songName;
    double segFrom = 0.0, segKnown = 0.0;         // the stretch the anchor starts (Segment); the ones it ended, newest last
    bool segJump = false;
    std::deque<Segment> pastSegs;
    double lastPushMono = -1.0, lastLagMs = 0.0;
    bool clockMapped = false;
    int clockSkew = 0;
    String showHost;                              // what the host sends of the show now ("" = nothing; setShowRunning)
    bool showPage = false;
    String kick;
    bool live = false;
    String liveCause = "startup";
    String project;
    int64 seq = 0;
    double lastSentPosition = -1.0;

    // lanes and moods
    std::shared_ptr<Body> keysBody;
    std::vector<std::shared_ptr<Body>> baked;     // the last two, newest last
    String lanesError;
    std::set<String> tooBigLogged;
    Line moodsLine;
    String moodsVersion;
    String moodsKey;                              // version|keysVersion|song: a new one is a new moods line for everyone
    bool moodsTooBig = false;                     // the last moods did not fit in one line (said once)

    // audio
    std::vector<Offer> offers;
    struct Transfer { String id, song, name; int64 sent = 0, size = 0; String state; int connection = 0; std::shared_ptr<std::atomic<int>> cancel; };
    Transfer transfer;
    bool hasTransfer = false;
    struct HashEntry { int64 size = 0, mtime = 0; String sha; };
    std::map<String, HashEntry> hashCache;

    // requests and what came back
    std::vector<RequestRec> requests;
    int64 nextRequest = 0;
    std::deque<String> queuedRequests;
    std::map<String, Stored> inspects, bakes;
    String latestInspect, latestBake;
    Stored bindings;
    bool hasBindings = false;
    int revInspect = 0, revBindings = 0, revBake = 0;
    int64 unsolicited = 0;
    var sumInspect, sumBindings, sumBake;
    double sumInspectMono = 0.0, sumBindingsMono = 0.0, sumBakeMono = 0.0;

    // what the plugin asked for (product.asks), until the page answers [0.72.0]
    struct Ask { String key; var id; int connection = 0; String what; std::shared_ptr<const std::string> text; double mono = 0.0; bool taken = false; };
    std::deque<Ask> asks;
    int64 nextAsk = 0;
    int revAsk = 0;

    // counters
    std::atomic<int64> accepted { 0 }, refused { 0 }, badLines { 0 }, transportSent { 0 }, transportReplaced { 0 },
                       timeReplies { 0 }, timeDropped { 0 }, lanesParts { 0 }, bytesIn { 0 }, bytesOut { 0 };

    // the reaper
    std::mutex reapMutex;
    std::deque<std::shared_ptr<Session>> toReap;
    std::unique_ptr<FnThread> reaper;
    juce::WaitableEvent reapWake;
    std::atomic<bool> reaperExit { false };
    bool reaperActive = false;                    // reapMutex

    // ---- helpers (Locked: `lock` held by the caller) ----
    void eventLocked(const String& level, const String& text) {
        events.push_back({ ++eventSeq, level, text });
        while (static_cast<int>(events.size()) > juce::jmax(1, L().eventRing)) {
            if (events.front().seq > readUpTo) ++dropped;
            events.pop_front();
        }
    }
    void event(const String& level, const String& text) { const ScopedLock sl(lock); eventLocked(level, text); }

    /** what sends the show now, named ("the transport plays, Art-Net timecode out is sending"); "" when nothing does.
     *  The audio waits for it to stop, and its refusal and LOG line say what it is [0.41.0] */
    String showCauseLocked() const {
        StringArray why;
        if (playing) why.add("the transport plays");
        else if (showPage) why.add("ROUTING streams");
        for (const auto& c : StringArray::fromTokens(showHost, ",", "")) if (c.trim().isNotEmpty()) why.addIfNotAlreadyThere(c.trim());
        return why.joinIntoString(", ");
    }
    bool showRunningLocked() const { return showCauseLocked().isNotEmpty(); }

    Segment segmentLocked() const {
        Segment g;
        g.from = segFrom; g.known = segKnown; g.jump = segJump;
        g.anchorPos = anchorPos; g.anchorMono = anchorMono; g.rate = rate; g.duration = duration; g.loopA = loopA; g.loopB = loopB;
        g.playing = playing; g.looping = looping; g.hasSong = hasSong; g.songId = songId;
        return g;
    }
    double positionAtLocked(double m) const { return segmentLocked().positionAt(m); }

    /** the anchor is about to move (call it first): the stretch it ends is kept - those of the last 3 s, at most 64 (a
     *  hello comes every second) - and the new one starts at `from`, the host having it at `known` */
    void newSegmentLocked(double from, double known, bool jump) {
        if (hasTransport) {
            pastSegs.push_back(segmentLocked());
            while (pastSegs.size() > 64 || (pastSegs.size() > 1 && pastSegs[1].from < known - 3.0)) pastSegs.pop_front();
        }
        segFrom = from;
        segKnown = known;
        segJump = jump;
    }

    /** APPLIED in ms: how far the position a hello says Unreal applied was from what StruKture's speakers played then, on
     *  the stretch of the line current at appliedMonoSec. Void when that is no error: not playing the same song (now or
     *  then), older than the stretches kept, or within appliedSettleSec of a jump reaching the host - Unreal may not have
     *  had the jump yet, and the old line against the new one would be the jump, not an error [0.41.0] */
    var appliedErrLocked(const HelloInfo& h) const {
        if (! playing || ! hasTransport || ! std::isfinite(h.appliedMonoSec) || ! std::isfinite(h.appliedPositionSec)) return {};
        const double m = h.appliedMonoSec;
        Segment g;
        if (m >= segFrom) g = segmentLocked();
        else {
            const auto it = std::find_if(pastSegs.rbegin(), pastSegs.rend(), [m](const Segment& p) { return p.from <= m; });
            if (it == pastSegs.rend()) return {};
            g = *it;
        }
        if (! g.playing || ! g.hasSong || g.songId != h.song || (g.jump && m < g.known + L().appliedSettleSec)) return {};
        return (h.appliedPositionSec - g.positionAt(m)) * 1000.0;
    }

    wire::TransportFrame frameLocked(double now, double wallNow, const String& reason) {
        wire::TransportFrame f;
        f.seq = ++seq;
        // after a play, a seek or a loop wrap the target is heard only one output latency later (holdSec): the line
        // says so - monoSec is then, ahead of now, and positionSec the target; the client holds until monoSec
        const double at = playing && hasTransport && anchorMono > now ? anchorMono : now;
        f.monoSec = at;
        f.wallSec = wallNow + (at - now);
        f.positionSec = positionAtLocked(at);
        f.playing = playing && hasTransport;
        f.rate = rate;
        f.live = live;
        f.liveCause = liveCause;
        f.stale = stale;
        f.durationSec = duration;
        f.loop = looping;
        f.loopA = loopA;
        f.loopB = loopB;
        f.hasSong = hasSong;
        f.songId = songId;
        f.songName = songName;
        f.lanesVersion = keysBody != nullptr ? keysBody->version : String();
        f.moodsVersion = moodsVersion;
        f.reason = reason;
        return f;
    }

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

    /** one failed token or proof from an address; true when it now locks the address out */
    bool recordFailureLocked(const String& address, const String& key, double now) {
        auto& f = lockouts[address];
        f.keys.erase(std::remove_if(f.keys.begin(), f.keys.end(), [&](const auto& e) { return now - e.second > L().lockoutWindowSec; }), f.keys.end());
        if (std::none_of(f.keys.begin(), f.keys.end(), [&](const auto& e) { return e.first == key; })) f.keys.emplace_back(key, now);
        if (static_cast<int>(f.keys.size()) >= L().badTokensForLockout && f.lockedUntil < now) {
            f.lockedUntil = now + L().lockoutSec;
            f.keys.clear();
            eventLocked("warn", ub(address + " sent " + String(L().badTokensForLockout) + " wrong tokens in a minute " + T(UB_EM)
                                  + " ignored for " + secText(L().lockoutSec) + " s (copying or making the token in Settings lifts it)"));
            return true;
        }
        return false;
    }
    double lockedForLocked(const String& address, double now) const {
        const auto it = lockouts.find(address);
        return it != lockouts.end() && it->second.lockedUntil > now ? it->second.lockedUntil - now : 0.0;
    }

    RequestRec* findRequestLocked(const String& id) {
        for (auto& r : requests) if (r.id == id) return &r;
        return nullptr;
    }
    bool bakePendingLocked() const {
        for (const auto& r : requests) if (r.type == "bakeRequest" && (r.state == "sent" || r.state == "progress")) return true;
        return false;
    }

    // token
    void loadToken();
    void replaceToken(const String& norm, bool made);
    String tokenFileText(bool running, int liveFlag = -1) const;
    void saveToken(bool running);
    void reaperRun(FnThread& t);
    void queueReap(std::shared_ptr<Session> stopped);
};

// ---- a connection -------------------------------------------------------------------------------------------------

class UnrealBridgeServer::Connection : public juce::Thread {
public:
    enum class Stage { awaitHello, awaitProof, paired };

    Connection(State& state, Session& sess, int n, std::unique_ptr<juce::StreamingSocket> sock, const String& addr, const String& viaAddr, double now)
        : juce::Thread("StruKture " + state.P().app + " bridge client"), st(state), session(sess), number(n), socket(std::move(sock)),
          fd(socket != nullptr ? socket->getRawSocketHandle() : -1), address(addr), via(viaAddr), acceptedMono(now) {
        lastInbound = now;
        progressMono = now;
    }
    ~Connection() override {
        stopThread(-1);   // as long as it takes (net/FnThread.h)
        if (socket != nullptr) socket->close();
    }

    void run() override;

    struct TimeReply { std::string head; };
    struct Transfer { String version, kind; std::vector<Line> lines; size_t next = 0; std::vector<Line> after; size_t afterNext = 0; };

    void enqueueControl(const Line& l) {
        if (l == nullptr) return;
        { std::lock_guard<std::mutex> g(sendMutex); if (sealed) return; noteQueued(); control.push_back(l); queuedBytes += l->size(); }
        afterEnqueue();
    }
    void enqueueTime(std::string head) {
        { std::lock_guard<std::mutex> g(sendMutex); if (sealed) return; noteQueued(); queuedBytes += head.size(); timeReplies.push_back({ std::move(head) }); }
        afterEnqueue();
    }
    void setTransportSlot(const Line& l) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          noteQueued();
          if (transportSlot != nullptr) { queuedBytes -= transportSlot->size(); ++st.transportReplaced; }
          transportSlot = l; queuedBytes += l->size(); }
        ++st.transportSent;
        afterEnqueue();
    }
    void setMoodsSlot(const Line& l) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          noteQueued();
          if (moodsSlot != nullptr) queuedBytes -= moodsSlot->size();
          moodsSlot = l; queuedBytes += l->size(); }
        afterEnqueue();
    }
    void addTransfer(Transfer t) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          noteQueued();
          if (t.kind == "keys") {
              // a newer keys body replaces the queued parts of an older one; one already begun ends "aborted"
              for (auto it = lanes.begin(); it != lanes.end();) {
                  if (it->kind != "keys" || it->next >= it->lines.size()) { ++it; continue; }
                  for (size_t i = it->next; i < it->lines.size(); ++i) queuedBytes -= it->lines[i]->size();
                  if (it->next == 0) { it = lanes.erase(it); continue; }
                  it->lines.resize(it->next);
                  auto abort = wire::makeLine("{\"v\":1,\"type\":\"lanesEnd\",\"version\":" + wire::jsonString(it->version) + ",\"aborted\":true}");
                  queuedBytes += abort->size();
                  it->lines.push_back(abort);
                  ++it;
              }
          }
          for (const auto& l : t.lines) queuedBytes += l->size();
          lanes.push_back(std::move(t)); }
        afterEnqueue();
    }
    /** a line that must come after the baked body being sent (the bakeRequest that names it); false when none is. With
     *  `onlyBehindRequest` only when a baked body still holds a line back - any of them, not just the last: a request made
     *  after a bakeRequest that waits there goes after it, so a bakeCancel never overtakes its bake, even with a second
     *  baked body queued behind the first [0.41.0]. The line goes behind the last baked body, which is served last. */
    bool appendAfterBaked(const Line& l, bool onlyBehindRequest = false) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return true;
          Transfer* last = nullptr;
          bool holding = false;
          for (auto& t : lanes)
              if (t.kind == "baked") { last = &t; holding = holding || t.afterNext < t.after.size(); }
          if (last == nullptr) return false;
          if (onlyBehindRequest && ! holding) return false;
          noteQueued();
          last->after.push_back(l);
          queuedBytes += l->size(); }
        afterEnqueue();
        return true;
    }
    /** the request lines held behind a baked body that went out since the last call */
    void takeReleased(std::vector<Line>& into) {
        std::lock_guard<std::mutex> g(sendMutex);
        for (auto& l : released) into.push_back(std::move(l));
        released.clear();
    }
    void enqueueAudio(const Line& l) {
        { std::lock_guard<std::mutex> g(sendMutex); if (sealed) return; noteQueued(); audio.push_back(l); queuedBytes += l->size(); audioBytes += l->size(); }
        afterEnqueue();
    }
    void dropAudio() {
        std::lock_guard<std::mutex> g(sendMutex);
        for (const auto& l : audio) queuedBytes -= l->size();
        audio.clear();
        audioBytes = 0;
    }
    size_t queuedAudio() { std::lock_guard<std::mutex> g(sendMutex); return audioBytes; }
    /** the last lines (control, in order) - then nothing else is accepted; whatever else waits is dropped */
    void seal(const std::vector<Line>& last) {
        { std::lock_guard<std::mutex> g(sendMutex);
          if (sealed) return;
          sealed = true;
          if (transportSlot != nullptr) { queuedBytes -= transportSlot->size(); transportSlot.reset(); }
          if (moodsSlot != nullptr) { queuedBytes -= moodsSlot->size(); moodsSlot.reset(); }
          for (const auto& t : lanes) {
              for (size_t i = t.next; i < t.lines.size(); ++i) queuedBytes -= t.lines[i]->size();
              for (size_t i = t.afterNext; i < t.after.size(); ++i) queuedBytes -= t.after[i]->size();
          }
          lanes.clear();
          for (const auto& l : audio) queuedBytes -= l->size();
          audio.clear();
          audioBytes = 0;
          noteQueued();
          for (const auto& l : last) if (l != nullptr) { control.push_back(l); queuedBytes += l->size(); } }
        flushSome();
    }
    bool isSealed() { std::lock_guard<std::mutex> g(sendMutex); return sealed; }
    bool hasQueued() { std::lock_guard<std::mutex> g(sendMutex); return hasQueuedLocked(); }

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
            progressMono = st.mono();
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
    const double acceptedMono;

    // guarded by st.lock
    Stage stage = Stage::awaitHello;
    Line refuse;
    String refuseCode;
    bool ready = false, introduced = false, closing = false, askedPrimary = true, fake = false, notDrawing = false;
    bool saidTakeOver = false;                     // the last hello's takeOver: a heartbeat acts when it turns true
    String role, clientId, nonce, clientNonce;
    double challengeMono = 0.0, pairedMono = -1.0, helloMono = -1.0;
    HelloInfo hello;
    String host;                                   // sanitised, for the panel and the LOG
    String keysSent, moodsSent;
    bool bakedWanted = false;
    std::set<String> readOnlyWarned;               // its own thread only
    String exitCause, byeReason, closeCause;
    double closeDeadline = 0.0;

    std::atomic<bool> finished { false }, dead { false }, evicted { false }, wantClose { false };
    std::atomic<double> lastInbound { 0.0 }, progressMono { 0.0 };
    std::atomic<size_t> queuedNow { 0 };

    String hostQuoted() const { return quoted(host, address); }

private:
    void noteQueued() { if (! hasQueuedLocked()) progressMono = st.mono(); }
    bool hasQueuedLocked() const {
        return cur != nullptr || ! timeReplies.empty() || ! control.empty() || transportSlot != nullptr || moodsSlot != nullptr
            || ! lanes.empty() || ! audio.empty();
    }
    void afterEnqueue() {
        size_t q;
        { std::lock_guard<std::mutex> g(sendMutex); q = queuedBytes; }
        if (q > st.L().maxQueuedBytes) { stalledOver = true; dead = true; return; }
        flushSome();
    }
    /** stop accepting and close once what is queued is out (or the deadline passes): `cause` names why */
    void closeSoon(const String& cause, double seconds);
    bool pickLocked() {
        if (! timeReplies.empty()) {
            auto head = std::move(timeReplies.front().head);
            timeReplies.pop_front();
            const double m = st.mono(), w = st.wall();
            curOwned = head + ",\"txMono\":" + wire::fixed(m, 6).toStdString() + ",\"txWall\":" + wire::fixed(w, 6).toStdString() + "}\n";
            queuedBytes += curOwned.size() - juce::jmin(curOwned.size(), head.size());
            cur = &curOwned;
            return true;
        }
        if (! control.empty()) { curShared = control.front(); control.pop_front(); cur = curShared.get(); return true; }
        if (transportSlot != nullptr) { curShared = std::move(transportSlot); transportSlot.reset(); cur = curShared.get(); return true; }
        if (moodsSlot != nullptr) { curShared = std::move(moodsSlot); moodsSlot.reset(); cur = curShared.get(); return true; }
        for (int round = 0; round < 2; ++round) {
            const bool haveLanes = ! lanes.empty(), haveAudio = ! audio.empty();
            if (haveLanes && (laneTurn || ! haveAudio)) {
                laneTurn = false;
                while (! lanes.empty()) {
                    auto& t = lanes.front();
                    if (t.next < t.lines.size()) {
                        curShared = t.lines[t.next++];
                        if (t.next > 1 && t.next < t.lines.size()) ++st.lanesParts;   // not begin, not end
                        cur = curShared.get();
                        return true;
                    }
                    if (t.afterNext < t.after.size()) {
                        curShared = t.after[t.afterNext++];
                        released.push_back(curShared);   // its request's deadline starts now
                        cur = curShared.get();
                        return true;
                    }
                    lanes.pop_front();
                }
                continue;
            }
            if (haveAudio) {
                laneTurn = true;
                curShared = audio.front();
                audio.pop_front();
                audioBytes -= juce::jmin(audioBytes, curShared->size());
                cur = curShared.get();
                return true;
            }
            return false;
        }
        return false;
    }

    // the read side (its own thread)
    void handleLine(const std::string& text, double rxMono, double rxWall);
    void onFirstHello(const var& msg, const String& type, double now);
    void onProofHello(const var& msg, const String& type, double rxMono, double rxWall, double now);
    void onPaired(const var& msg, const String& type, const std::string& text, double rxMono, double rxWall, double now);
    void onBadJson(double now);
    void fatal(const String& code, const String& message, const var& extra = {});
    void readOnly(const String& type, const var& id);
    void storeInspect(const var& msg, std::shared_ptr<const std::string> text, double now);
    void onAsk(const var& msg, const std::string& text, double now);
    void onAudioRequest(const var& msg, double now);
    void lingerClose();
    void finish(const String& cause);

public:
    std::atomic<bool> stalledOver { false };

private:
    std::mutex sendMutex;
    std::deque<TimeReply> timeReplies;
    std::deque<Line> control;
    Line transportSlot, moodsSlot;
    std::deque<Transfer> lanes;
    std::vector<Line> released;                    // `after` lines picked to go out (takeReleased)
    std::deque<Line> audio;
    const std::string* cur = nullptr;
    Line curShared;
    std::string curOwned;
    size_t curOffset = 0, queuedBytes = 0, audioBytes = 0;
    bool sealed = false, laneTurn = true;

    net::LineSplitter splitter { 4096, 32 };
    int badInARow = 0;
    double timeWindowStart = 0.0;
    int timeCount = 0;
    var firstHello;
    struct Parts { String id; int64 bytes = 0; int parts = 0, next = 0; std::string text; };
    std::unique_ptr<Parts> inspectParts;
};

// ---- a session (one per start) --------------------------------------------------------------------------------------

class UnrealBridgeServer::Session {
public:
    Session(State& state, const BridgeConfig& c, const String& sessionId) : st(state), cfg(c), id(sessionId) {}
    ~Session() {
        listenerThread.reset();
        pumpThread.reset();
        audioThread.reset();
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

    // the beacon (st.lock)
    bool beaconRunning = false;
    int64 beaconSent = 0;
    StringArray beaconTargets;
    String beaconError;
    double beaconPeriod = 1.0;
    std::set<String> beaconFailing;
    double lastPrimaryLeftMono = -1e9;
    double lastMoodsMono = -1e9;                   // the pump only
    bool moodsWaiting = false;                     // the pump only

    std::unique_ptr<FnThread> listenerThread, pumpThread, audioThread;
    juce::WaitableEvent wake, audioWake;
    std::atomic<bool> stopping { false };
    double stoppedMono = 0.0;

    struct AudioJob { std::weak_ptr<Connection> conn; String id, song; int64 offset = 0; std::shared_ptr<std::atomic<int>> cancel; };
    std::deque<AudioJob> audioJobs;                // st.lock
    bool audioRunning = false;                     // st.lock
    void runAudioJob(FnThread& t, const AudioJob& job);

    void closeListeners() {
        std::lock_guard<std::mutex> g(listenMutex);
        for (auto& l : listeners) if (l.socket != nullptr) l.socket->close();
        listeners.clear();
    }
    void listenRun(FnThread& t);
    void pumpRun(FnThread& t);
    void audioRun(FnThread& t);
    void accept(std::unique_ptr<juce::StreamingSocket> socket);
    /** Allow routed computers was switched off: every connection the network rule refuses now gets auth-network */
    void closeRouted();
    void rebindCheck();
    void join();
    void startAudioLocked();
};

// ---- the token file -----------------------------------------------------------------------------------------------

void UnrealBridgeServer::State::loadToken() {
    std::lock_guard<std::mutex> g(tokenMutex);
    { const ScopedLock sl(lock); if (tokenLoaded) return; }
    Array<File> files;
    { const ScopedLock sl(lock); files = tokenFiles; }
    String found, created;
    bool anyFile = false, wasRunning = false, wasLive = false, corrupt = false;
    for (const auto& f : files) {
        if (! f.existsAsFile()) continue;
        anyFile = true;
        var parsed;
        const auto text = f.loadFileAsString();
        if (! juce::JSON::parse(text, parsed).wasOk() || ! parsed.isObject()) { corrupt = true; continue; }
        const auto norm = wire::normalizeToken(parsed["token"].toString());
        if (! wire::isToken(norm)) { corrupt = true; continue; }
        if (found.isEmpty()) {
            found = norm;
            created = parsed["created"].toString();
            wasRunning = static_cast<bool>(parsed.getProperty("running", false));
            wasLive = static_cast<bool>(parsed.getProperty("live", false));
        }
    }
    String made;
    if (found.isEmpty()) {
        made = wire::normalizeToken(wire::makeToken());
        created = wire::isoUtc(juce::Time::currentTimeMillis());
    } else if (const auto t = juce::Time::fromISO8601(created); t.toMilliseconds() != 0) {
        created = wire::isoUtc(t.toMilliseconds());   // UTC with Z, as the spec shows: a file written in local time is rewritten so
    }
    {
        const ScopedLock sl(lock);
        tokenNorm = found.isNotEmpty() ? found : made;
        tokenIdHex = wire::tokenId(tokenNorm);
        tokenCreated = created;
        lastExit = ! anyFile || found.isEmpty() ? "first" : ! wasRunning ? "clean" : wasLive ? "unclean-live" : "unclean";
        tokenLoaded = true;
        if (found.isEmpty())
            eventLocked(corrupt ? "warn" : "info",
                        corrupt ? ub(T("the saved token could not be read " UB_EM " made a new one; pair ") + P().app + " again")
                                : ub("made this computer's bridge token (" + settingsPath() + " shows it)"));
        if (lastExit == "unclean-live")
            eventLocked("warn", ub(T("StruKture stopped unexpectedly last time while TEST LIVE was on " UB_EM " ")
                                   + P().app + " holds its last pose; TEST LIVE AGAIN in " + P().bridge + " resumes"));
    }
    // a new token, or a copy that disagrees with the one read: (re)write every copy
    bool rewrite = found.isEmpty();
    if (! rewrite)
        for (const auto& f : files) {
            var parsed;
            if (! f.existsAsFile() || ! juce::JSON::parse(f.loadFileAsString(), parsed).wasOk()
                || wire::normalizeToken(parsed["token"].toString()) != found) { rewrite = true; break; }
        }
    if (rewrite) {
        // keep what the last run left (running / live) until this run starts the bridge
        const bool keep = found.isNotEmpty();
        String text;
        {
            const ScopedLock sl(lock);
            text = tokenFileText(keep && wasRunning, keep && wasLive ? 1 : 0);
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
            var back;
            if (! ok || ! juce::JSON::parse(f.loadFileAsString(), back).wasOk() || wire::normalizeToken(back["token"].toString()) != (found.isNotEmpty() ? found : made))
                failures.add(f.getFullPathName() + ": " + (f.hasWriteAccess() ? "the copy did not read back" : "no write access"));
        }
        const ScopedLock sl(lock);
        if (! failures.isEmpty() && failures.size() == files.size()) {
            tokenError = failures.joinIntoString("; ");
            eventLocked("warn", ub("could not save the token (" + tokenError + ") " + T(UB_EM) + " it lasts until StruKture closes"));
        } else {
            tokenError.clear();
        }
    }
}

String UnrealBridgeServer::State::tokenFileText(bool running, int liveFlag) const {
    auto o = obj();
    put(o, "v", 1);
    put(o, "app", "StruKture");
    put(o, "token", wire::formatToken(tokenNorm));
    put(o, "tokenId", tokenIdHex);
    put(o, "created", tokenCreated);
    put(o, "running", running);
    put(o, "live", liveFlag >= 0 ? liveFlag == 1 : running && live);
    put(o, "port", session != nullptr ? session->port : 0);
    put(o, "interface", session != nullptr ? session->cfg.interfaceAddress : String());
    put(o, "addresses", session != nullptr ? strArray(session->addresses) : var(Array<var>()));
    put(o, "version", appVersion);
    put(o, "build", appBuild);
    return juce::JSON::toString(o, false) + "\n";
}

void UnrealBridgeServer::State::saveToken(bool running) {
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
        eventLocked("warn", ub("could not save the token (" + failures.joinIntoString("; ") + ") " + T(UB_EM) + " it lasts until StruKture closes"));
    tokenError = allFailed ? failures.joinIntoString("; ") : String();
}

// ---- the reaper -----------------------------------------------------------------------------------------------------

void UnrealBridgeServer::State::queueReap(std::shared_ptr<Session> stopped) {
    {
        std::lock_guard<std::mutex> g(reapMutex);
        toReap.push_back(std::move(stopped));
        if (! reaperActive) {
            reaperActive = true;
            reaper.reset();                               // an idle one has returned already (it cleared reaperActive)
            reaper = std::make_unique<FnThread>("StruKture " + P().app + " bridge reaper", [this](FnThread& t) { reaperRun(t); });
            reaper->startThread(juce::Thread::Priority::low);
        }
    }
    reapWake.signal();
}

void UnrealBridgeServer::State::reaperRun(FnThread&) {
    bool waited = false;
    for (;;) {
        std::shared_ptr<Session> next;
        {
            std::lock_guard<std::mutex> g(reapMutex);
            if (! toReap.empty()) { next = toReap.front(); toReap.pop_front(); }
            else if (waited || reaperExit.load()) { reaperActive = false; return; }   // idle: the next stop starts another
        }
        if (next == nullptr) { reapWake.wait(200); waited = true; continue; }
        waited = false;
        bool running;
        { const ScopedLock sl(lock); running = session != nullptr; }
        saveToken(running);                               // what is true now (a new session may run already)
        next->join();
        next.reset();
    }
}

void UnrealBridgeServer::Session::join() {
    if (listenerThread != nullptr) { listenerThread->signalThreadShouldExit(); listenerThread->waitForThreadToExit(1000); }
    if (pumpThread != nullptr) { pumpThread->signalThreadShouldExit(); wake.signal(); pumpThread->waitForThreadToExit(1000); }
    if (audioThread != nullptr) { audioThread->signalThreadShouldExit(); audioWake.signal(); audioThread->waitForThreadToExit(1000); }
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

BridgeProduct BridgeProduct::blender() {
    BridgeProduct p;
    p.bridge = "BLENDER BRIDGE";
    p.app = "Blender";
    p.key = "blender";
    p.levelWord = "scene";
    p.bakeThing = "the timeline";
    p.busyWhy = "Blender is busy: a render, a file load or a dialog";
    p.defaultPort = kBlenderPort;
    p.beaconPort = kBlenderBeaconPort;
    p.asks = true;
    return p;
}

UnrealBridgeServer::UnrealBridgeServer(BridgeProduct served) : product(std::move(served)), s(std::make_unique<State>(*this)) {
    limits.beaconPort = product.beaconPort;
    s->cfg.port = product.defaultPort;      // what the status names before the first start
    monoClock = [] { return steadySeconds(); };
    wallClock = [] { return wallSeconds(); };
    interfaces = [] { return strukture::timecode::listNetInterfaces(); };
    nonceSource = [] { return wire::makeNonce(); };
    // Windows' Public / Private / Domain (net/NetCategory.h, shared with BACKUP from 0.43.0); "" on the Mac
    networkCategory = [](const String& adapterId) { return strukture::net::networkCategory(adapterId); };
}

UnrealBridgeServer::~UnrealBridgeServer() {
    stop("closing");
    s->reaperExit = true;
    s->reapWake.signal();
    std::unique_ptr<FnThread> r;
    { std::lock_guard<std::mutex> g(s->reapMutex); r = std::move(s->reaper); }
    if (r != nullptr) {
        r->waitForThreadToExit(2500);
        r.reset();
    }
    // sessions the reaper did not get to in time: join them here
    for (;;) {
        std::shared_ptr<Session> left;
        { std::lock_guard<std::mutex> g(s->reapMutex); if (s->toReap.empty()) break; left = s->toReap.front(); s->toReap.pop_front(); }
        s->saveToken(false);
        left->join();
    }
}

void UnrealBridgeServer::setTokenFiles(const Array<File>& files) {
    const ScopedLock sl(s->lock);
    s->tokenFiles = files;
}

void UnrealBridgeServer::setAppInfo(const String& version, const String& build, const String& host) {
    const ScopedLock sl(s->lock);
    s->appVersion = version;
    s->appBuild = build;
    s->appHost = wire::sanitize(host, 64);
}

double UnrealBridgeServer::clockNow() const { return s->mono(); }
double UnrealBridgeServer::positionAt(double mono) const { const ScopedLock sl(s->lock); return s->positionAtLocked(mono); }

bool UnrealBridgeServer::isRunning() const { const ScopedLock sl(s->lock); return s->session != nullptr; }
int UnrealBridgeServer::port() const { const ScopedLock sl(s->lock); return s->session != nullptr ? s->session->port : 0; }
BridgeConfig UnrealBridgeServer::config() const { const ScopedLock sl(s->lock); return s->session != nullptr ? s->session->cfg : s->cfg; }

bool UnrealBridgeServer::start(const BridgeConfig& config, String& error) {
    auto& st = *s;
    int oldPort = 0;
    int told = 0;
    {
        const ScopedLock sl(st.lock);
        if (st.session != nullptr) {
            oldPort = st.session->port;
            for (const auto& c : st.session->connections) if (c->stage == Connection::Stage::paired && ! c->closing) ++told;
        }
    }
    if (oldPort != 0) stop("restarting");
    st.loadToken();

    const auto fail = [&](const String& code, const String& text) {
        const ScopedLock sl(st.lock);
        st.errorCode = code;
        st.errorText = text;
        st.cfg = config;
        st.eventLocked("error", text);
        error = text;
        return false;
    };
    const auto couldNot = [&st](const String& tail) { return st.P().bridge + T(" could not start " UB_EM " ") + tail; };
    const int beaconPort = limits.beaconPort;
    if (wire::isReservedPort(config.port, beaconPort))
        return fail("port-reserved", couldNot("port " + String(config.port) + " is the bridge beacon's. Choose another port in " + st.settingsPath() + "."));
    if (config.port < 0 || config.port > 65535)
        return fail("listen-failed", couldNot("port " + String(config.port) + " is not a port. Choose another port in " + st.settingsPath() + "."));
    if (config.interfaceAddress.trim().isEmpty())
        return fail("no-interface", couldNot("no network is chosen. Pick the show network in " + st.settingsPath() + T(" " UB_GT " Network.")));

    BridgeConfig cfg = config;
    cfg.interfaceAddress = cfg.interfaceAddress.trim();
    StringArray listenAddrs;
    String boundAddress, name, kind, adapterId;
    bool resolvedByName = false;
    String hadAddress;
    std::vector<NetInterface> ifaces = interfaces ? interfaces() : std::vector<NetInterface> {};
    StringArray reachAt;
    if (cfg.interfaceAddress == "all") {
        listenAddrs.add(String());
        boundAddress = "0.0.0.0";
        for (const auto& n : ifaces) if (! n.loopback) reachAt.addIfNotAlreadyThere(wire::ipv4Text(n.ip));
    } else if (cfg.interfaceAddress == "127.0.0.1") {
        listenAddrs.add("127.0.0.1");
        boundAddress = "127.0.0.1";
    } else {
        const NetInterface* hit = nullptr;
        for (const auto& n : ifaces) if (! n.loopback && wire::ipv4Text(n.ip) == cfg.interfaceAddress) { hit = &n; break; }
        if (hit == nullptr && cfg.interfaceName.isNotEmpty())
            for (const auto& n : ifaces) if (! n.loopback && n.name == cfg.interfaceName) { hit = &n; resolvedByName = true; break; }
        if (hit == nullptr)
            return fail("interface-missing", couldNot("the network adapter " + (cfg.interfaceName.isNotEmpty() ? cfg.interfaceName + " " : String())
                                                       + "(" + cfg.interfaceAddress + ") is not up. Plug it in, or choose another network in " + st.settingsPath() + "."));
        hadAddress = cfg.interfaceAddress;
        boundAddress = wire::ipv4Text(hit->ip);
        name = hit->name;
        kind = hit->kind;
        adapterId = hit->adapterId;
        cfg.interfaceAddress = boundAddress;
        cfg.interfaceName = name;
        listenAddrs.add(boundAddress);
        listenAddrs.add("127.0.0.1");
        reachAt.add(boundAddress);
    }

    // anything that answers on the port owns it (Windows lets a second listener bind a port another holds on every
    // address - JUCE sets SO_REUSEADDR only off Windows, juce_Socket.cpp)
    if (cfg.port > 0) {
        juce::StreamingSocket probe;
        if (probe.connect("127.0.0.1", cfg.port, 200))
            return fail("port-in-use", couldNot("port " + String(cfg.port) + " is already in use on this computer (another StruKture, or another program). "
                                                "Choose another port in " + st.settingsPath() + " and type the same one in " + st.P().plugin + "."));
    }
    std::vector<Session::ListenSock> socks;
    int boundPort = cfg.port;
    for (const auto& a : listenAddrs) {
        auto sock = std::make_unique<juce::StreamingSocket>();
        if (! sock->createListener(boundPort, a)) {
            for (auto& l : socks) l.socket->close();
            return fail("listen-failed", couldNot("StruKture could not listen on " + (a.isEmpty() ? String("0.0.0.0") : a) + ":" + String(boundPort)
                                                  + ". Choose another port or network in " + st.settingsPath() + "."));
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
    sess->beaconPeriod = limits.beaconPeriodSec;
    {
        const ScopedLock sl(st.lock);
        st.session = sess;
        st.cfg = cfg;
        st.errorCode.clear();
        st.errorText.clear();
        st.live = cfg.live;
        st.liveCause = cfg.liveCause.isNotEmpty() ? cfg.liveCause : String("startup");
        if (cfg.project.isNotEmpty()) st.project = cfg.project;
        st.pairedAddresses.clear();
        if (resolvedByName && hadAddress != boundAddress)
            st.eventLocked("info", st.ub(name + " now has " + boundAddress + " (it had " + hadAddress + ") " + T(UB_EM)
                                      + " listening there; " + st.P().plugin + " may need the new address"));
        if (cfg.interfaceAddress == "127.0.0.1")
            st.eventLocked("info", st.P().bridge + T(" on " UB_EM " this computer only (127.0.0.1:") + String(boundPort) + ")");
        else if (cfg.interfaceAddress == "all")
            st.eventLocked("info", st.P().bridge + T(" on " UB_EM " listening on every adapter, port ") + String(boundPort)
                                   + (reachAt.isEmpty() ? String() : " (reach it at " + reachAt.joinIntoString(" or ") + ")"));
        else
            st.eventLocked("info", st.P().bridge + T(" on " UB_EM " listening on ") + name + " " + boundAddress + " and this computer, port " + String(boundPort));
        if (oldPort != 0 && oldPort != boundPort && told > 0)
            st.eventLocked("info", st.ub("moved to port " + String(boundPort) + " " + T(UB_EM) + " " + st.P().app + " was told; type the new port in " + st.P().plugin));
        if (! st.firewallHintLogged && cfg.interfaceAddress != "127.0.0.1") {
            st.firewallHintLogged = true;
#if JUCE_WINDOWS
            st.eventLocked("info", st.ub(T("if Windows asks whether StruKture may use this network, allow it " UB_EM
                                        " tick Public too when the show network shows as Public (a switch with no internet often does)")));
#elif JUCE_MAC
            st.eventLocked("info", st.ub("if macOS asks to accept incoming connections or to find devices on the local network, allow StruKture"));
#endif
        }
    }
    Session* raw = sess.get();
    sess->listenerThread = std::make_unique<FnThread>("StruKture " + st.P().app + " bridge listener", [raw](FnThread& t) { raw->listenRun(t); });
    sess->pumpThread = std::make_unique<FnThread>("StruKture " + st.P().app + " bridge pump", [raw](FnThread& t) { raw->pumpRun(t); });
    sess->listenerThread->startThread();
    sess->pumpThread->startThread(juce::Thread::Priority::high);
    st.saveToken(true);
    return true;
}

void UnrealBridgeServer::reconfigure(const BridgeConfig& config) {
    auto& st = *s;
    std::shared_ptr<Session> tightened;
    {
        const ScopedLock sl(st.lock);
        if (st.session == nullptr) { st.cfg = config; return; }
        auto& c = st.session->cfg;
        c.beacon = config.beacon;
        if (c.allowRouted && ! config.allowRouted) tightened = st.session;
        c.allowRouted = config.allowRouted;
        if (config.project.isNotEmpty()) { c.project = config.project; st.project = config.project; }
        st.cfg = c;
        if (st.live != config.live) {
            st.live = config.live;
            st.liveCause = config.liveCause.isNotEmpty() ? config.liveCause : String("operator");
            st.kick = "live";
        }
        st.session->wake.signal();
    }
    // Allow routed computers switched off: what the rule refuses now is closed now, not on its next reconnect [0.41.0]
    if (tightened != nullptr) tightened->closeRouted();
    st.saveToken(true);
}

void UnrealBridgeServer::stop(const String& reason) {
    auto& st = *s;
    std::shared_ptr<Session> sess;
    std::vector<std::shared_ptr<Connection>> paired, others;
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
            c->closing = true;
            c->closeCause = "stopped";
            c->closeDeadline = sess->stoppedMono + st.L().stopFlushMs / 1000.0;
        }
        stopping = wire::makeLine(wire::transportLine(st.frameLocked(st.mono(), st.wall(), "stopping")));
        bye = wire::byeLine(reason, st.P().bridge, st.P().app);
        if (st.hasTransfer) { if (st.transfer.cancel) st.transfer.cancel->store(3); }
        // what Unreal was asked and has not answered will not be answered on this session
        for (auto& r : st.requests) {
            if (r.state != "sent" && r.state != "progress") continue;
            r.state = "failed";
            r.code = "stopped";
            r.error = "the " + st.P().bridge + " stopped";
            ++r.rev;
        }
        st.queuedRequests.clear();
        st.asks.clear();                               // nor is what Blender asked and the page has not taken
    }
    for (auto& c : paired) { c->seal({ stopping, bye }); c->wantClose = true; }
    for (auto& c : others) { c->seal({}); c->wantClose = true; }
    sess->closeListeners();                            // the port is free when stop() returns
    if (sess->listenerThread != nullptr) sess->listenerThread->signalThreadShouldExit();
    if (sess->pumpThread != nullptr) sess->pumpThread->signalThreadShouldExit();
    if (sess->audioThread != nullptr) sess->audioThread->signalThreadShouldExit();
    sess->wake.signal();
    sess->audioWake.signal();
    {
        const ScopedLock sl(st.lock);
        if (reason != "restarting") {
            const auto n = static_cast<int>(paired.size());
            st.eventLocked("info", n == 0 ? st.P().bridge + " off"
                                          : st.P().bridge + T(" off " UB_EM " ") + String(n) + " " + st.P().app + (n == 1 ? " was told and let go" : "s were told and let go"));
        }
    }
    st.queueReap(sess);                                 // it also rewrites the token file (running:false), off this thread
}

String UnrealBridgeServer::token() {
    s->loadToken();
    const ScopedLock sl(s->lock);
    return wire::formatToken(s->tokenNorm);
}

String UnrealBridgeServer::newToken() {
    s->loadToken();
    s->replaceToken(wire::normalizeToken(wire::makeToken()), true);
    return token();
}

bool UnrealBridgeServer::setToken(const String& text, String& error) {
    s->loadToken();
    const auto norm = wire::normalizeToken(text);
    if (! wire::isToken(norm)) { error = "not a bridge token"; return false; }
    s->replaceToken(norm, false);
    return true;
}

void UnrealBridgeServer::State::replaceToken(const String& norm, bool made) {
    std::vector<std::shared_ptr<Connection>> paired, pending;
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
            }
        stopping = wire::makeLine(wire::transportLine(frameLocked(mono(), wall(), "stopping")));
        bye = wire::byeLine("token-changed", P().bridge, P().app);
    }
    // every Unreal paired with the old token is told, and every one still pairing is closed
    for (auto& c : paired) { c->seal({ stopping, bye }); c->wantClose = true; }
    for (auto& c : pending) { c->seal({}); c->wantClose = true; }
    saveToken(running);
    const ScopedLock sl(lock);
    const auto n = static_cast<int>(paired.size());
    eventLocked("warn", ub((made ? String("new token") : String("the token was set by hand"))
                           + ": every " + P().app + " must pair again with it (" + String(n) + (n == 1 ? " was" : " were") + " closed)"));
}

void UnrealBridgeServer::clearLockouts() {
    const ScopedLock sl(s->lock);
    s->lockouts.clear();
}

void UnrealBridgeServer::setProject(const String& project) {
    const ScopedLock sl(s->lock);
    s->project = wire::sanitize(project, 200);
    if (s->session != nullptr) s->session->cfg.project = s->project;
}

void UnrealBridgeServer::setLive(bool on, const String& cause) {
    {
        const ScopedLock sl(s->lock);
        s->live = on;
        s->liveCause = cause == "operator" || cause == "startup" || cause == "bridge" ? cause : String("operator");
        s->kick = "live";
        if (s->session != nullptr) { s->session->cfg.live = on; s->session->wake.signal(); }
    }
    if (isRunning()) s->saveToken(true);
}

bool UnrealBridgeServer::isLive() const { const ScopedLock sl(s->lock); return s->live; }

void UnrealBridgeServer::setShowRunning(const String& hostCause) {
    const ScopedLock sl(s->lock);
    const bool was = s->showRunningLocked();
    s->showHost = hostCause;
    if (! was && s->showRunningLocked() && s->hasTransfer && s->transfer.cancel) s->transfer.cancel->store(2);
}

void UnrealBridgeServer::setTransport(const var& push) {
    auto& st = *s;
    const auto number = [&push](const char* key, double fallback) {
        const auto v = push.getProperty(key, var());
        const double d = v.isVoid() ? fallback : static_cast<double>(v);
        return std::isfinite(d) ? d : fallback;
    };
    const ScopedLock sl(st.lock);
    const double now = st.mono();
    const auto& L = st.L();
    // 1. back-date by the page's own reading time, mapped onto this clock (unrealBridgeClock). The map is good to a few
    //    ms, so a push read long ago (up to maxPageLagSec) was delivered late - a busy message thread - and the music
    //    ran on meanwhile: anchoring it at now would be a seek back by the delay, and the next push one forward [0.41.0]
    double lag = 0.0;
    const auto pageMono = push.getProperty("pageMonoSec", var());
    st.clockMapped = isNumber(pageMono);
    if (st.clockMapped) {
        lag = now - static_cast<double>(pageMono);
        if (lag < L.minPageLagSec || lag > L.maxPageLagSec) { lag = 0.0; ++st.clockSkew; }
    }
    st.lastLagMs = lag * 1000.0;
    const double anchorTime = now - juce::jmax(0.0, lag);
    // 2. the push
    const double pushed = juce::jmax(0.0, number("positionSec", 0.0));
    const double newRate = juce::jlimit(0.01, 4.0, number("rate", 1.0));
    const bool newPlaying = static_cast<bool>(push.getProperty("playing", false));
    // the position is heard only holdSec after the reading (a play, a seek or a loop wrap still in the output latency)
    const double hold = newPlaying ? juce::jlimit(0.0, L.maxHoldSec, number("holdSec", 0.0)) : 0.0;
    const double a = number("loopStartSec", 0.0), b = number("loopEndSec", 0.0);
    const bool newLooping = static_cast<bool>(push.getProperty("loopEnabled", false)) && b > a;
    const auto song = push.getProperty("song", var());
    const bool newHasSong = song.isObject() && song["id"].toString().isNotEmpty();
    const String newSongId = newHasSong ? wire::sanitize(song["id"].toString(), 200) : String();
    const String newSongName = newHasSong ? wire::sanitize(song["name"].toString(), 200) : String();
    const bool wasShow = st.showRunningLocked();
    st.showPage = static_cast<bool>(push.getProperty("streaming", false));
    // 3. what changed (the first that applies)
    const double predicted = st.positionAtLocked(anchorTime);
    String kick;
    if (! st.hasTransport) kick = newPlaying ? "play" : "seek";
    else if (newSongId != st.songId || newHasSong != st.hasSong) kick = "song";
    else if (newPlaying != st.playing) kick = newPlaying ? "play" : "pause";
    else if (std::abs(pushed - predicted) > L.seekJumpSec) kick = "seek";
    else if (newLooping != st.looping || (newLooping && (std::abs(a - st.loopA) > 1e-9 || std::abs(b - st.loopB) > 1e-9))) kick = "loop";
    else if (std::abs(newRate - st.rate) > 1e-6) kick = "rate";
    else if (st.stale) kick = newPlaying ? "play" : "seek";
    // 4. re-anchor only on a kick or a drift over 3 ms
    if (kick.isNotEmpty() || std::abs(pushed - predicted) > L.reanchorSec) {
        st.newSegmentLocked(anchorTime, now, kick.isNotEmpty() && kick != "rate" && kick != "loop");
        st.anchorPos = pushed;
        st.anchorMono = anchorTime + hold;
    }
    st.rate = newRate;
    st.playing = newPlaying;
    st.looping = newLooping;
    st.loopA = a;
    st.loopB = b;
    st.duration = juce::jmax(0.0, number("durationSec", 0.0));
    st.hasSong = newHasSong;
    st.songId = newSongId;
    st.songName = newSongName;
    st.hasTransport = true;
    st.lastPushMono = now;
    if (st.stale) {
        st.stale = false;
        st.eventLocked("info", st.ub(T("StruKture's interface answers again " UB_EM " ") + st.P().app + " follows the playhead"));
    }
    if (kick.isNotEmpty()) {
        if (st.kick.isEmpty()) st.kick = kick;
        if (st.session != nullptr) st.session->wake.signal();
    }
    if (! wasShow && st.showRunningLocked() && st.hasTransfer && st.transfer.cancel) st.transfer.cancel->store(2);
}

var UnrealBridgeServer::setLanes(const String& body, const String& version, const String& songId, const String& kind) {
    auto& st = *s;
    auto answer = obj();
    const auto refuse = [&](const char* code, int64 bytes) {
        put(answer, "ok", false);
        put(answer, "bytes", bytes);
        put(answer, "error", code);
        return answer;
    };
    if (kind != "keys" && kind != "baked") return refuse("kind", 0);
    const char* raw = body.toRawUTF8();
    const size_t n = std::strlen(raw);
    if (n == 0 || version.isEmpty()) return refuse("empty", 0);
    if (n > limits.maxLanesBytes) {
        const ScopedLock sl(st.lock);
        st.lanesError = "too-big";
        if (st.tooBigLogged.insert(version).second)
            st.eventLocked("warn", st.ub("the lanes are " + wire::megabytes(static_cast<int64>(n)) + ", over the "
                                      + String(static_cast<int64>(limits.maxLanesBytes / 1048576)) + " MB the bridge sends " + T(UB_EM) + " " + st.P().app + " keeps the last ones"));
        return refuse("too-big", static_cast<int64>(n));
    }
    if (std::memchr(raw, '\n', n) != nullptr || std::memchr(raw, '\r', n) != nullptr) return refuse("newline", static_cast<int64>(n));
    auto b = std::make_shared<Body>();
    b->text.assign(raw, n);
    b->version = version;
    b->kind = kind;
    b->song = songId;
    b->keysVersion = wire::headField(b->text, "keysVersion");
    b->moodsVersion = wire::headField(b->text, "moodsVersion");
    if (kind == "keys" && b->keysVersion.isEmpty()) b->keysVersion = version;
    {
        const ScopedLock sl(st.lock);
        st.lanesError.clear();
        if (kind == "keys") {
            if (st.keysBody == nullptr || st.keysBody->version != version) {
                st.keysBody = b;
                if (st.kick.isEmpty()) st.kick = "tick";   // transport.lanesVersion changed: say so at once
            }
        } else {
            st.baked.erase(std::remove_if(st.baked.begin(), st.baked.end(), [&](const auto& x) { return x->version == version; }), st.baked.end());
            st.baked.push_back(b);
            while (st.baked.size() > 2) st.baked.erase(st.baked.begin());
            if (st.session != nullptr)
                for (auto& c : st.session->connections)
                    if (c->stage == Connection::Stage::paired && c->role == "primary" && ! c->closing) c->bakedWanted = true;
        }
        if (st.session != nullptr) st.session->wake.signal();
    }
    put(answer, "ok", true);
    put(answer, "bytes", static_cast<int64>(n));
    return answer;
}

var UnrealBridgeServer::setMoods(const String& moodsArrayJson, const String& moodsVersion, const String& songId, const String& keysVersion) {
    auto& st = *s;
    auto answer = obj();
    const char* raw = moodsArrayJson.toRawUTF8();
    const size_t n = std::strlen(raw);
    const auto refuse = [&](const char* code) { put(answer, "ok", false); put(answer, "bytes", static_cast<int64>(n)); put(answer, "error", code); return answer; };
    size_t first = 0;
    while (first < n && (raw[first] == ' ' || raw[first] == '\t')) ++first;
    if (n == 0 || first >= n || raw[first] != '[' || moodsVersion.isEmpty()) return refuse("empty");
    if (std::memchr(raw, '\n', n) != nullptr || std::memchr(raw, '\r', n) != nullptr) return refuse("newline");
    std::string line = "{\"v\":1,\"type\":\"moods\",\"version\":" + wire::jsonString(moodsVersion) + ",\"keysVersion\":"
                     + (keysVersion.isEmpty() ? std::string("null") : wire::jsonString(keysVersion)) + ",\"song\":"
                     + (songId.isEmpty() ? std::string("null") : wire::jsonString(songId)) + ",\"moods\":";
    // the moods go whole, in one line: with its head and its '\n' it is at most what every client must accept
    if (line.size() + (n - first) + 2 > limits.maxSendLineBytes) {
        const ScopedLock sl(st.lock);
        if (! st.moodsTooBig)                      // once until moods fit again (a fader ride makes a version a move)
            st.eventLocked("warn", st.ub("the moods are " + wire::megabytes(static_cast<int64>(n)) + " as JSON, over the "
                                      + String(static_cast<int64>(limits.maxSendLineBytes / 1048576)) + " MB the bridge sends in one line "
                                      + T(UB_EM) + " " + st.P().app + " keeps the last moods it had: fewer moods, or fewer mod rows"));
        st.moodsTooBig = true;
        return refuse("too-big");
    }
    line.append(raw + first, n - first);
    line += "}";
    {
        const ScopedLock sl(st.lock);
        st.moodsTooBig = false;
        // the line names the keys body and the song it was cut for: a song change or a lane edit with the same moods is
        // a new line too, for every client (the version alone would leave the old song and keysVersion on the wire)
        const String key = moodsVersion + "|" + keysVersion + "|" + songId;
        if (st.moodsKey != key) {
            st.moodsLine = wire::makeLine(std::move(line));
            st.moodsVersion = moodsVersion;
            st.moodsKey = key;
            // no transport kick: a fader ride would flood the LAN; transport.moodsVersion follows on the next tick
            if (st.session != nullptr) st.session->wake.signal();
        }
    }
    put(answer, "ok", true);
    put(answer, "bytes", static_cast<int64>(n));
    return answer;
}

void UnrealBridgeServer::offerAudio(const var& offers) {
    std::vector<Offer> list;
    if (const auto* a = offers.getArray())
        for (const auto& o : *a) {
            if (list.size() >= 8) break;
            Offer f;
            f.song = o["song"].toString();
            f.path = o["path"].toString();
            f.sha256 = o["sha256"].toString().toLowerCase();
            f.name = o["name"].toString();
            f.size = isNumber(o["size"]) ? static_cast<int64>(o["size"]) : 0;
            if (f.name.isEmpty()) f.name = File(f.path).getFileName();
            if (f.song.isNotEmpty() && f.path.isNotEmpty()) list.push_back(f);
        }
    const ScopedLock sl(s->lock);
    s->offers = std::move(list);
}

var UnrealBridgeServer::request(const String& type, const var& body) {
    auto& st = *s;
    auto answer = obj();
    const auto refuse = [&](const String& code, const String& text) { put(answer, "ok", false); put(answer, "code", code); put(answer, "error", text); return answer; };
    if (type != "inspectRequest" && type != "bakeRequest" && type != "bakeCancel" && type != "openAsset")
        return refuse("unknown-type", st.P().bridge + " takes inspectRequest, bakeRequest, bakeCancel or openAsset");
    if (! body.isObject() && ! body.isVoid()) return refuse("bad-body", "the request's body must be an object");
    const auto str = [&body](const char* k) { return body.getProperty(k, var()).toString(); };
    if (type == "bakeRequest" && (str("assetName").isEmpty() || str("lanesVersion").isEmpty()))
        return refuse("bad-body", "a bakeRequest needs assetName and lanesVersion");
    if (type == "bakeCancel" && str("bake").isEmpty()) return refuse("bad-body", "a bakeCancel needs the bake's id (bake)");
    if (type == "openAsset" && str("assetPath").isEmpty()) return refuse("bad-body", "an openAsset needs the asset's path (assetPath)");
    const ScopedLock sl(st.lock);
    bool primary = false;
    if (st.session != nullptr)
        for (const auto& c : st.session->connections)
            if (c->stage == Connection::Stage::paired && c->role == "primary" && ! c->closing && ! c->finished.load()) primary = true;
    if (! primary) return refuse(noneCode(st.P()), "no " + st.P().app + " drives the " + st.P().bridge + T(" panel " UB_EM " connect ") + st.P().plugin + " first");
    if (type == "bakeRequest" && st.bakePendingLocked()) return refuse("busy", "a BAKE is already running " + T(UB_EM) + " wait for its report, or cancel it");
    RequestRec r;
    r.id = "u" + String(++st.nextRequest);
    r.type = type;
    r.assetName = wire::sanitize(str("assetName"), 64);
    r.bake = str("bake");
    r.lanesVersion = str("lanesVersion");
    r.startedMono = r.lastWordMono = st.mono();
    auto m = obj();
    put(m, "v", 1);
    put(m, "type", type);
    put(m, "id", r.id);
    if (auto* o = body.getDynamicObject())
        for (const auto& p : o->getProperties())
            if (p.name.toString() != "v" && p.name.toString() != "type" && p.name.toString() != "id") m.getDynamicObject()->setProperty(p.name, p.value);
    r.line = wire::lineOf(m);
    if (r.line->size() > limits.maxSendLineBytes) {
        --st.nextRequest;
        return refuse("bad-body", "the request is over " + String(static_cast<int64>(limits.maxSendLineBytes / 1048576)) + " MB as one line");
    }
    st.requests.push_back(r);
    while (st.requests.size() > 40) st.requests.erase(st.requests.begin());
    st.queuedRequests.push_back(r.id);
    if (st.session != nullptr) st.session->wake.signal();
    put(answer, "ok", true);
    put(answer, "id", r.id);
    return answer;
}

var UnrealBridgeServer::take(const String& kind, const String& id) const {
    auto answer = obj();
    const ScopedLock sl(s->lock);
    const Stored* hit = nullptr;
    if (kind == "inspect") {
        const auto key = id == "latest" || id.isEmpty() ? s->latestInspect : id;
        const auto it = s->inspects.find(key);
        if (it != s->inspects.end()) hit = &it->second;
    } else if (kind == "bake") {
        const auto key = id == "latest" || id.isEmpty() ? s->latestBake : id;
        const auto it = s->bakes.find(key);
        if (it != s->bakes.end()) hit = &it->second;
    } else if (kind == "bindings") {
        if (s->hasBindings) hit = &s->bindings;
    }
    if (hit == nullptr || hit->text == nullptr) {
        put(answer, "ok", false);
        put(answer, "error", "nothing to take");
        return answer;
    }
    put(answer, "ok", true);
    put(answer, "kind", kind);
    put(answer, "id", hit->id);
    put(answer, "origin", hit->origin);
    put(answer, "fake", hit->fake);
    put(answer, "text", String::fromUTF8(hit->text->data(), static_cast<int>(hit->text->size())));
    put(answer, "bytes", static_cast<int64>(hit->text->size()));
    return answer;
}

var UnrealBridgeServer::takeAsks() {
    Array<var> out;
    const ScopedLock sl(s->lock);
    for (auto& a : s->asks) {
        if (a.taken) continue;
        a.taken = true;
        auto o = obj();
        put(o, "key", a.key);
        put(o, "what", a.what);
        put(o, "body", juce::JSON::parse(String::fromUTF8(a.text->data(), static_cast<int>(a.text->size()))));
        out.add(o);
    }
    return var(out);
}

bool UnrealBridgeServer::answerAsk(const String& key, const var& fields) {
    std::shared_ptr<Connection> to;
    Line line;
    {
        const ScopedLock sl(s->lock);
        const auto it = std::find_if(s->asks.begin(), s->asks.end(), [&key](const State::Ask& a) { return a.key == key; });
        if (it == s->asks.end()) return false;
        line = answerLine(it->id, fields);
        if (line->size() > limits.maxSendLineBytes) line = answerLine(it->id, refusal("too-big", "the answer is too long to send"));
        if (s->session != nullptr)
            for (const auto& c : s->session->connections) if (c->number == it->connection && ! c->finished.load()) to = c;
        s->asks.erase(it);
    }
    if (to == nullptr) return false;
    to->enqueueControl(line);
    return true;
}

var UnrealBridgeServer::status(int64 since) const {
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
    put(o, "allowRouted", cfg.allowRouted);
    put(o, "listening", sess != nullptr ? strArray(sess->listening) : var(Array<var>()));
    put(o, "addresses", sess != nullptr ? strArray(sess->addresses) : var(Array<var>()));
    put(o, "host", st.appHost);
    put(o, "error", sess != nullptr ? String() : st.errorText);
    put(o, "errorCode", sess != nullptr ? String() : st.errorCode);
    put(o, "session", sess != nullptr ? sess->id : String());
    put(o, "token", st.tokenLoaded ? wire::formatToken(st.tokenNorm) : String());
    put(o, "tokenId", st.tokenIdHex);
    {
        Array<var> files;
        for (const auto& f : st.tokenFiles) files.add(f.getFullPathName());
        put(o, "tokenFiles", files);
    }
    put(o, "tokenError", st.tokenError);
    put(o, "lastExit", st.lastExit);
    put(o, "live", st.live);
    put(o, "liveCause", st.liveCause);
    put(o, "showRunning", st.showRunningLocked());
    put(o, "project", st.project);
    put(o, "pageStale", st.stale);

    auto beacon = obj();
    put(beacon, "on", cfg.beacon);
    put(beacon, "running", sess != nullptr && cfg.beacon && sess->beaconRunning);
    put(beacon, "port", L.beaconPort);
    put(beacon, "periodSec", sess != nullptr ? sess->beaconPeriod : L.beaconPeriodSec);
    put(beacon, "sent", sess != nullptr ? sess->beaconSent : 0);
    put(beacon, "targets", sess != nullptr ? strArray(sess->beaconTargets) : var(Array<var>()));
    put(beacon, "error", sess != nullptr ? sess->beaconError : String());
    put(beacon, "waitingForPermission", false);
    put(o, "beacon", beacon);

    auto lanes = obj();
    put(lanes, "keysVersion", st.keysBody != nullptr ? st.keysBody->version : String());
    put(lanes, "bakedVersion", ! st.baked.empty() ? st.baked.back()->version : String());
    put(lanes, "moodsVersion", st.moodsVersion);
    put(lanes, "song", st.keysBody != nullptr ? st.keysBody->song : String());
    put(lanes, "bytes", st.keysBody != nullptr ? static_cast<int64>(st.keysBody->text.size()) : 0);
    put(lanes, "bakedBytes", ! st.baked.empty() ? static_cast<int64>(st.baked.back()->text.size()) : 0);
    put(lanes, "error", st.lanesError);
    put(o, "lanes", lanes);

    auto transport = obj();
    put(transport, "seq", st.seq);
    put(transport, "playing", st.playing && st.hasTransport);
    put(transport, "positionSec", st.positionAtLocked(now));
    put(transport, "rate", st.rate);
    put(transport, "song", st.songId);
    put(transport, "pushAgoSec", st.lastPushMono >= 0.0 ? var(now - st.lastPushMono) : var());
    put(transport, "lastLagMs", st.lastLagMs);
    put(transport, "clockMapped", st.clockMapped);
    put(transport, "clockSkew", st.clockSkew);
    put(transport, "stale", st.stale);
    put(o, "transport", transport);

    const auto connVar = [&](const Connection& c) {
        auto v = obj();
        const auto& h = c.hello;
        put(v, "id", c.number);
        put(v, "clientId", c.clientId);
        put(v, "role", c.role);
        put(v, "fake", c.fake);
        put(v, "address", c.address);
        put(v, "via", c.via);
        put(v, "host", c.host);
        put(v, "app", h.app.substring(0, 64));
        put(v, "plugin", h.plugin.substring(0, 64));
        put(v, "engine", h.engine.substring(0, 64));
        put(v, "os", h.os.substring(0, 64));
        put(v, "project", h.project.substring(0, 64));
        put(v, "level", h.level.substring(0, 200));
        put(v, "levelVersion", h.levelVersion.substring(0, 64));
        put(v, "mode", h.mode.substring(0, 16));
        put(v, "pairedAgoSec", c.pairedMono >= 0.0 ? now - c.pairedMono : 0.0);
        put(v, "helloAgoSec", c.helloMono >= 0.0 ? var(now - c.helloMono) : var());
        put(v, "connected", c.helloMono >= 0.0 && now - c.helloMono < L.helloFreshSec);
        put(v, "live", h.live);
        put(v, "following", h.following);
        put(v, "playing", h.playing);
        put(v, "song", h.song);
        put(v, "lanesVersion", h.lanesVersion);
        put(v, "moodsVersion", h.moodsVersion);
        put(v, "applied", num(h.applied));
        put(v, "missing", strArray(h.missing));
        put(v, "problems", num(h.problems));
        put(v, "feedErrMs", num(h.feedErrMs));
        put(v, "appliedErrMs", st.appliedErrLocked(h));
        put(v, "appliedAgoMs", std::isfinite(h.appliedAgoMs) && c.helloMono >= 0.0 ? var(h.appliedAgoMs + (now - c.helloMono) * 1000.0) : var());
        put(v, "fps", num(h.fps));
        auto clock = obj();
        put(clock, "offsetMs", num(h.clockOffsetMs));
        put(clock, "rttMs", num(h.clockRttMs));
        put(clock, "samples", num(h.clockSamples));
        put(v, "clock", clock);
        put(v, "bindingsRev", num(h.bindingsRev));
        put(v, "queuedBytes", static_cast<int64>(c.queuedNow.load()));
        return v;
    };
    var primary;
    Array<var> watchers;
    int pending = 0;
    if (sess != nullptr)
        for (const auto& c : sess->connections) {
            if (c->finished.load()) continue;
            if (c->stage != Connection::Stage::paired) { if (c->refuse == nullptr && ! c->closing) ++pending; continue; }
            if (c->closing) continue;
            if (c->role == "primary") primary = connVar(*c); else watchers.add(connVar(*c));
        }
    put(o, "primary", primary);
    put(o, "watchers", watchers);
    put(o, "pending", pending);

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

    Array<var> requests;
    for (const auto& r : st.requests) {
        auto v = obj();
        put(v, "id", r.id);
        put(v, "type", r.type);
        put(v, "state", r.state);
        put(v, "code", r.code);
        put(v, "error", r.error);
        put(v, "progress", r.progress);
        put(v, "stage", r.stage);
        put(v, "agoSec", now - r.startedMono);
        put(v, "rev", r.rev);
        requests.add(v);
    }
    put(o, "requests", requests);
    auto revs = obj();
    put(revs, "inspect", st.revInspect);
    put(revs, "bindings", st.revBindings);
    put(revs, "bake", st.revBake);
    if (st.P().asks) put(revs, "ask", st.revAsk);
    put(o, "revs", revs);
    auto summaries = obj();
    const auto withAgo = [now](const var& v, double mono) {
        if (! v.isObject()) return var();
        auto copy = obj();
        for (const auto& p : v.getDynamicObject()->getProperties()) copy.getDynamicObject()->setProperty(p.name, p.value);
        put(copy, "agoSec", now - mono);
        return copy;
    };
    put(summaries, "inspect", withAgo(st.sumInspect, st.sumInspectMono));
    put(summaries, "bindings", withAgo(st.sumBindings, st.sumBindingsMono));
    put(summaries, "bake", withAgo(st.sumBake, st.sumBakeMono));
    put(o, "summaries", summaries);

    auto audio = obj();
    Array<var> offered;
    for (const auto& f : st.offers) {
        auto v = obj();
        put(v, "song", f.song);
        put(v, "name", f.name);
        put(v, "size", f.size);
        offered.add(v);
    }
    put(audio, "offered", offered);
    if (st.hasTransfer) {
        auto t = obj();
        put(t, "id", st.transfer.id);
        put(t, "song", st.transfer.song);
        put(t, "sent", st.transfer.sent);
        put(t, "size", st.transfer.size);
        put(t, "state", st.transfer.state);
        put(audio, "transfer", t);
    } else {
        put(audio, "transfer", var());
    }
    put(o, "audio", audio);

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
    put(counters, "transportReplaced", st.transportReplaced.load());
    put(counters, "timeReplies", st.timeReplies.load());
    put(counters, "timeDropped", st.timeDropped.load());
    put(counters, "lanesParts", st.lanesParts.load());
    put(counters, "bytesIn", st.bytesIn.load());
    put(counters, "bytesOut", st.bytesOut.load());
    put(o, "counters", counters);
    return o;
}

// ---- a connection's thread ------------------------------------------------------------------------------------------

namespace {
    const char* const kPrimaryOnly[] = { "bindings", "inspect", "inspectBegin", "inspectPart", "inspectEnd", "bakeProgress",
                                         "bakeReport", "ack", "audioRequest", "audioCancel" };
    bool primaryOnly(const String& type) {
        for (const auto* t : kPrimaryOnly) if (type == t) return true;
        return false;
    }
    String wrongToken(const BridgeProduct& p) { return T("wrong token " UB_EM " copy it from StruKture " UB_GT " Settings " UB_GT " ") + p.bridge; }
    var retryFalse() { auto o = obj(); put(o, "retry", false); return o; }
    String subnetText(const NetInterface& n) {
        const int bits = juce::jlimit(0, 32, n.prefixLength);
        const uint32_t v = (static_cast<uint32_t>(n.ip[0]) << 24) | (static_cast<uint32_t>(n.ip[1]) << 16) | (static_cast<uint32_t>(n.ip[2]) << 8) | n.ip[3];
        const uint32_t mask = bits == 0 ? 0u : (0xffffffffu << (32 - bits));
        const uint32_t net = v & mask;
        return String(net >> 24) + "." + String((net >> 16) & 255) + "." + String((net >> 8) & 255) + "." + String(net & 255) + "/" + String(bits);
    }
    bool peerAllowedBy(const UnrealBridgeServer& owner, const String& via, const String& peer, const std::vector<NetInterface>& list, bool allowRouted) {
        return owner.peerRule ? owner.peerRule(via, peer, allowRouted) : wire::peerAllowed(via, peer, list, allowRouted);
    }
    /** a peer the network rule refuses: the fatal error it gets, and the adapter it arrived on (name, subnet) */
    struct NetRefusal { Line line; String name, subnet; };
    NetRefusal networkRefusal(const BridgeProduct& p, const String& viaAddress, const std::vector<NetInterface>& list) {
        const NetInterface* arrival = nullptr;
        for (const auto& n : list) if (wire::ipv4Text(n.ip) == viaAddress) arrival = &n;
        NetRefusal r;
        r.subnet = arrival != nullptr ? subnetText(*arrival) : viaAddress;
        r.name = arrival != nullptr ? arrival->name : viaAddress;
        r.line = wire::errorLine("auth-network", "StruKture accepts " + p.app + " only from its show network (" + r.subnet + T(") " UB_EM " or tick Allow routed computers in Settings " UB_GT " ")
                                                 + p.bridge, var(), true);
        return r;
    }
}

void UnrealBridgeServer::Connection::closeSoon(const String& cause, double seconds) {
    {
        const ScopedLock sl(st.lock);
        if (closeCause.isEmpty()) closeCause = cause;
        closing = true;
        closeDeadline = steadySeconds() + seconds;   // closing runs on the real clock (a test's may stand still)
    }
    wantClose = true;
}

void UnrealBridgeServer::Connection::fatal(const String& code, const String& message, const var& extra) {
    seal({ wire::errorLine(code, message, var(), true, extra) });
    String cause = "authFailed";
    if (code == "too-big") cause = "tooBig";
    else if (code == "bad-json") cause = "badJson";
    closeSoon(cause, 0.5);
}

void UnrealBridgeServer::Connection::readOnly(const String& type, const var& id) {
    if (! readOnlyWarned.insert(type).second) return;
    enqueueControl(wire::errorLine("read-only", T("this connection is watching " UB_EM " only the ") + st.P().app + " that drives the panel can send " + type, id, false));
}

void UnrealBridgeServer::Connection::lingerClose() {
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
    socket->close();
}

void UnrealBridgeServer::Connection::finish(const String& cause) {
    {
        const ScopedLock sl(st.lock);
        exitCause = cause;
        const auto& L = st.L();
        if (stage == Stage::paired && ! session.stopping.load()) {
            const auto h = hostQuoted();
            if (cause == "peerBye")
                st.eventLocked("info", st.ub(h + " left" + (byeReason.isNotEmpty() ? " (it said: " + byeReason + ")" : String())));
            else if (cause == "peerClosed" || cause == "readError")
                st.eventLocked("warn", st.ub("lost " + h + ": the connection dropped"));
            else if (cause == "silent")
                st.eventLocked("warn", st.ub("lost " + h + ": nothing heard for " + secText(L.silentSec) + " s " + T(UB_EM) + " closed"));
            else if (cause == "stalled")
                st.eventLocked("warn", st.ub(h + " stopped reading for " + secText(L.stallSec) + " s (" + wire::megabytes(static_cast<int64>(queuedNow.load()))
                                          + " waiting) " + T(UB_EM) + " closed"));
            else if (cause == "tooBig")
                st.eventLocked("warn", st.ub(h + " sent a line over " + wire::megabytes(static_cast<int64>(L.maxLineBytes)).upToFirstOccurrenceOf(".", false, false)
                                          + " MB " + T(UB_EM) + " closed"));
            else if (cause == "badJson")
                st.eventLocked("warn", st.ub(h + " sent " + String(L.maxBadJsonInARow) + " lines that are not JSON StruKture can read " + T(UB_EM) + " closed"));
        }
    }
    finished = true;
    session.wake.signal();
}

void UnrealBridgeServer::Connection::run() {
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
        if (dead.load()) { cause = stalledOver.load() ? "stalled" : "readError"; break; }
        Stage stageNow;
        double deadline;
        String why;
        {
            const ScopedLock sl(st.lock);
            stageNow = stage;
            deadline = closeDeadline;
            why = closeCause;
        }
        const bool queued = hasQueued();
        if (wantClose.load() && (! queued || steadySeconds() > deadline)) {
            lingerClose();
            finish(why.isNotEmpty() ? why : String("closed"));
            return;
        }
        if (! wantClose.load()) {
            // the handshake's deadlines; after pairing, silence and a reader that stopped
            const bool lateHello = stageNow == Stage::awaitHello && now - acceptedMono > L.firstHelloSec;
            double challengeAt;
            { const ScopedLock sl(st.lock); challengeAt = challengeMono; }
            const bool lateProof = stageNow == Stage::awaitProof && (now - challengeAt > L.proofSec || now - acceptedMono > L.preAuthSec);
            if (lateHello || lateProof) {
                {
                    const ScopedLock sl(st.lock);
                    st.refusalLocked(address, "auth-timeout",
                                     st.ub(address + " connected but did not finish pairing in " + secText(L.preAuthSec) + " s " + T(UB_EM) + " closed"),
                                     st.ub(address + " still connects without finishing pairing"), now);
                }
                fatal("auth-timeout", "pairing did not finish in " + secText(L.preAuthSec) + " s");
                continue;
            }
            if (stageNow == Stage::paired && now - lastInbound.load() > L.silentSec) {
                seal({ wire::byeLine("silent") });
                closeSoon("silent", 0.25);
                continue;
            }
        }
        if (queued && queuedNow.load() > 0 && now - progressMono.load() > L.stallSec) {
            cause = "stalled";
            break;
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
                    if (stageNow == Stage::paired) {
                        fatal("too-big", T("a line over ") + String(static_cast<int64>(L.maxLineBytes / 1048576)) + " MB (" + String(static_cast<int64>(L.maxPreAuthLineBytes / 1024)) + " KB before pairing)");
                    } else {
                        {
                            const ScopedLock sl(st.lock);
                            st.refusalLocked(address, "too-big", st.ub("refused " + address + ": its first line was over " + String(static_cast<int64>(L.maxPreAuthLineBytes / 1024)) + " KB"), {}, rxMono);
                        }
                        fatal("too-big", T("a line over ") + String(static_cast<int64>(L.maxLineBytes / 1048576)) + " MB (" + String(static_cast<int64>(L.maxPreAuthLineBytes / 1024)) + " KB before pairing)");
                    }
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
    socket->close();
    finish(cause);
}

void UnrealBridgeServer::Connection::onBadJson(double now) {
    ++st.badLines;
    Stage stageNow;
    { const ScopedLock sl(st.lock); stageNow = stage; }
    if (stageNow != Stage::paired) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "bad-json", st.ub("refused " + address + ": it did not send JSON StruKture can read"), {}, now);
        }
        fatal("bad-json", "a line was not a JSON object StruKture can read");
        return;
    }
    if (++badInARow >= st.L().maxBadJsonInARow) { fatal("bad-json", "a line was not a JSON object StruKture can read"); return; }
    enqueueControl(wire::errorLine("bad-json", "a line was not a JSON object StruKture can read", var(), false));
}

void UnrealBridgeServer::Connection::handleLine(const std::string& text, double rxMono, double rxWall) {
    var msg;
    const auto parsed = juce::JSON::parse(String::fromUTF8(text.data(), static_cast<int>(text.size())), msg);
    if (parsed.failed() || ! msg.isObject()) { onBadJson(rxMono); return; }
    badInARow = 0;
    const String type = msg.getProperty("type", var()).toString();
    Stage stageNow;
    { const ScopedLock sl(st.lock); stageNow = stage; }
    const double now = st.mono();
    if (stageNow == Stage::awaitHello) { onFirstHello(msg, type, now); return; }
    if (stageNow == Stage::awaitProof) { onProofHello(msg, type, rxMono, rxWall, now); return; }
    onPaired(msg, type, text, rxMono, rxWall, now);
}

void UnrealBridgeServer::Connection::onFirstHello(const var& msg, const String& type, double now) {
    if (type != "hello") {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "auth", st.ub("refused " + address + ": it did not start with a hello carrying the bridge token"),
                             st.ub(address + " is still being refused: it did not start with a hello"), now);
        }
        fatal("auth", "send hello with the bridge token first", retryFalse());
        return;
    }
    const String given = msg.getProperty("tokenId", var()).toString();
    String ours;
    { const ScopedLock sl(st.lock); ours = st.tokenIdHex; }
    if (ours.isEmpty() || ! wire::constantTimeEqual(given, ours)) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "auth", st.ub("refused " + address + ": wrong bridge token. Copy the token from " + st.settingsPath() + " into " + st.P().plugin + "."),
                             st.ub(address + " is still being refused: wrong bridge token"), now);
            st.recordFailureLocked(address, "id:" + given.substring(0, 32), now);
        }
        fatal("auth", wrongToken(st.P()), retryFalse());
        return;
    }
    String cid = wire::sanitize(msg.getProperty("clientId", var()).toString(), 200);
    if (cid.isEmpty()) cid = "ip:" + address;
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
    auto extra = obj();
    put(extra, "nonce", n);
    enqueueControl(wire::errorLine("auth-challenge", "answer with the proof of the bridge token", var(), false, extra));
}

void UnrealBridgeServer::Connection::onProofHello(const var& msg, const String& type, double rxMono, double rxWall, double now) {
    const auto& L = st.L();
    // only a hello carrying `proof` is the proof: a time ping or a heartbeat hello a client sends early is ignored like any
    // unknown line (the deadlines still close a client that never proves) - it is not a wrong token [0.41.0]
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
    const String expected = wire::clientProof(norm, cid, n, cn);
    if (proof.isEmpty() || ! wire::constantTimeEqual(proof, expected)) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "auth", st.ub("refused " + address + ": wrong bridge token. Copy the token from " + st.settingsPath() + " into " + st.P().plugin + "."),
                             st.ub(address + " is still being refused: wrong bridge token"), now);
            st.recordFailureLocked(address, "proof#" + String(++st.proofFailures), now);
        }
        fatal("auth", wrongToken(st.P()), retryFalse());
        return;
    }
    const var v = msg.getProperty("v", var());
    if (! isNumber(v) || static_cast<double>(v) != 1.0) {
        {
            const ScopedLock sl(st.lock);
            st.refusalLocked(address, "version", st.ub("refused " + address + ": its " + st.P().plugin + " speaks bridge protocol " + v.toString() + ", this StruKture speaks 1 "
                                                    + T(UB_EM) + " update StruKture or the plugin"), {}, now);
        }
        fatal("version", "this StruKture speaks bridge protocol 1");
        return;
    }
    const HelloInfo h = parseHello(msg, parseHello(firstHello, HelloInfo {}));
    const bool wantsPrimary = h.role != "watcher";
    const String serverProofHex = wire::serverProof(norm, cn, n);
    const var t0 = msg.getProperty("t0", var());
    std::shared_ptr<Connection> replaced, demoted;
    bool busy = false;
    std::string head;
    {
        const ScopedLock sl(st.lock);
        const String newHost = wire::sanitize(h.host, 64);
        const String newQuoted = quoted(newHost, address);
        for (auto& c : session.connections) {
            if (c.get() == this || c->finished.load() || c->closing || c->stage != Stage::paired || c->clientId != cid) continue;
            replaced = c;
            c->closing = true;
            c->closeCause = "replaced";
            c->closeDeadline = steadySeconds() + L.stopFlushMs / 1000.0;
            st.eventLocked("info", st.ub(newQuoted + " (" + address + ") reconnected " + T(UB_EM) + " the old connection was closed"));
        }
        std::shared_ptr<Connection> current;
        int watchers = 0;
        for (auto& c : session.connections) {
            if (c.get() == this || c->finished.load() || c->closing || c->stage != Stage::paired) continue;
            if (c->role == "primary") current = c; else ++watchers;
        }
        String newRole = "watcher";
        bool wouldTakeOver = false;
        if (wantsPrimary) {
            if (current == nullptr) newRole = "primary";
            else if (h.takeOver || (current->fake && ! h.fake)) {
                // the primary it takes the panel from goes to watch: with the watchers full that would be one too many,
                // so the newcomer is refused busy like any watcher over the limit [0.41.0]
                wouldTakeOver = true;
                if (watchers < L.maxWatchers) {
                    newRole = "primary";
                    demoted = current;
                    demoted->role = "watcher";
                    st.eventLocked("info", st.ub(newQuoted + " took over from " + current->hostQuoted() + " (now watching)"));
                    ++watchers;
                }
            }
        }
        if (newRole == "watcher" && watchers >= L.maxWatchers) {
            busy = true;
            st.refusalLocked(address, "busy", st.ub("refused " + address + ": " + String(L.maxWatchers) + " " + st.P().app + " computers are watching already"
                                                 + (wouldTakeOver ? T(" " UB_EM " it asked to drive the panel, and the one driving it has no room to watch") : String())), {}, now);
        } else {
            stage = Stage::paired;
            role = newRole;
            askedPrimary = wantsPrimary;
            fake = h.fake;
            hello = h;
            saidTakeOver = h.takeOver;
            host = newHost;
            pairedMono = helloMono = now;
            lastInbound = now;
            st.pairedAddresses.insert(address);
            for (auto it = st.refusals.begin(); it != st.refusals.end();)
                it = it->first.startsWith(address + "|") ? st.refusals.erase(it) : std::next(it);
            const auto join = [](const StringArray& parts) {
                StringArray kept;
                for (const auto& p : parts) if (p.isNotEmpty()) kept.add(p);
                return kept.joinIntoString(T(" " UB_DOT " "));
            };
            // "Unreal 5.8.3" and "StruKture Link 1.2.0": a version goes after its name; a field that is no version (the
            // fake's engine "none", its plugin "unreal_bridge_fake 1", which names itself) is not dressed up as one [0.41.0]
            const auto isVersion = [](const String& v) { return v.isNotEmpty() && juce::CharacterFunctions::isDigit(v[0]); };
            const String engine = isVersion(h.engine) ? st.P().app + " " + h.engine : String();
            const String plugin = isVersion(h.plugin) ? (h.app.isNotEmpty() ? h.app : st.P().plugin) + " " + h.plugin
                                : h.plugin.isNotEmpty() ? h.plugin : h.app;
            if (newRole == "primary") {
                st.eventLocked("info", st.ub(address + " paired and drives the panel: " + join({ newQuoted, h.project, h.level, engine, plugin })
                                          + (h.fake ? T(" " UB_EM " a TEST CLIENT") : String())));
            } else {
                st.eventLocked("info", st.ub(address + " paired read-only: " + join({ newQuoted, h.project, engine })
                                          + (current != nullptr ? T(" " UB_EM " ") + current->hostQuoted() + " drives the panel" : T(" " UB_EM " no ") + st.P().app + " drives the panel")
                                          + (h.fake ? T(" " UB_EM " a TEST CLIENT") : String())));
            }
            using wire::jsonString;
            head = "{\"v\":1,\"type\":\"welcome\",\"protocol\":1,\"app\":\"StruKture\",\"version\":" + jsonString(st.appVersion)
                 + ",\"build\":" + jsonString(st.appBuild) + ",\"host\":" + jsonString(st.appHost) + ",\"project\":" + jsonString(st.project)
                 + ",\"session\":" + jsonString(session.id) + ",\"connection\":" + std::to_string(number) + ",\"role\":" + jsonString(newRole)
                 + ",\"readOnly\":" + (newRole == "primary" ? "false" : "true") + ",\"primary\":";
            if (newRole == "primary" || current == nullptr) head += "null";
            else head += "{\"host\":" + jsonString(current->host) + ",\"project\":" + jsonString(current->hello.project) + "}";
            head += ",\"live\":" + std::string(st.live ? "true" : "false") + ",\"liveCause\":" + jsonString(st.liveCause)
                  + ",\"transportHz\":" + std::to_string(static_cast<int>(std::lround(1.0 / juce::jmax(0.001, L.transportPeriodSec))))
                  + ",\"maxLineBytes\":" + std::to_string(L.maxLineBytes)
                  + ",\"features\":[\"transport\",\"lanes\",\"moods\",\"time\",\"inspect\",\"bake\",\"audio\"," + (st.P().asks ? "\"ask\"" : "\"openAsset\"") + ",\"watchers\"]"
                  + ",\"serverProof\":" + jsonString(serverProofHex) + ",\"t0\":" + (isNumber(t0) ? wire::jsonValue(t0) : std::string("0"))
                  + ",\"rxMono\":" + wire::fixed(rxMono, 6).toStdString() + ",\"rxWall\":" + wire::fixed(rxWall, 6).toStdString();
        }
    }
    if (replaced != nullptr) { replaced->seal({ wire::byeLine("replaced", st.P().bridge, st.P().app) }); replaced->wantClose = true; }
    if (demoted != nullptr) demoted->enqueueControl(wire::roleLine("watcher", "taken-over"));
    if (busy) {
        fatal("busy", "StruKture already has " + String(L.maxWatchers) + " " + st.P().app + " computers watching");
        return;
    }
    enqueueTime(std::move(head));
    splitter.setMax(L.maxLineBytes);
    { const ScopedLock sl(st.lock); ready = true; }
    session.wake.signal();
}

void UnrealBridgeServer::Connection::storeInspect(const var& msg, std::shared_ptr<const std::string> text, double now) {
    const var idVar = msg.getProperty("id", var());
    int actors = 0, properties = 0;
    if (const auto* list = msg.getProperty("actors", var()).getArray()) {
        actors = list->size();
        for (const auto& a : *list)
            if (const auto* comps = a.getProperty("components", var()).getArray())
                for (const auto& c : *comps)
                    if (const auto* props = c.getProperty("properties", var()).getArray()) properties += props->size();
    }
    if (isNumber(msg.getProperty("propertiesListed", var()))) properties = static_cast<int>(msg["propertiesListed"]);
    Line unknown;
    {
        const ScopedLock sl(st.lock);
        String key, origin = "request";
        if (idVar.isVoid() || idVar.toString().isEmpty()) {
            key = st.P().key + String(++st.unsolicited);
            origin = st.P().key;
        } else {
            key = idVar.toString();
            auto* r = st.findRequestLocked(key);
            if (r == nullptr || r->type != "inspectRequest") {
                unknown = wire::errorLine("unknown-request", "no request " + key + " is waiting for an answer", idVar, false);
            } else if (r->state == "sent" || r->state == "progress") {
                r->state = "done";
                r->lastWordMono = now;
                ++r->rev;
            }
        }
        if (unknown == nullptr) {
            st.inspects[key] = Stored { key, origin, fake, text, now };
            st.latestInspect = key;
            while (st.inspects.size() > 8) {
                auto oldest = st.inspects.begin();
                for (auto it = st.inspects.begin(); it != st.inspects.end(); ++it) if (it->second.mono < oldest->second.mono) oldest = it;
                st.inspects.erase(oldest);
            }
            ++st.revInspect;
            auto sum = obj();
            put(sum, "id", key);
            put(sum, "origin", origin);
            put(sum, "fake", fake);
            put(sum, "ok", static_cast<bool>(msg.getProperty("ok", true)));
            put(sum, "actors", actors);
            put(sum, "properties", properties);
            put(sum, "truncated", static_cast<bool>(msg.getProperty("truncated", false)));
            put(sum, "bytes", static_cast<int64>(text != nullptr ? text->size() : 0));
            st.sumInspect = sum;
            st.sumInspectMono = now;
        }
    }
    if (unknown != nullptr) enqueueControl(unknown);
}

void UnrealBridgeServer::Connection::onPaired(const var& msg, const String& type, const std::string& text, double rxMono, double rxWall, double now) {
    const auto& L = st.L();
    if (type == "time") {
        if (now - timeWindowStart >= 1.0) { timeWindowStart = now; timeCount = 0; }
        if (++timeCount > L.maxTimeRepliesPerSec) { ++st.timeDropped; return; }
        std::string head = "{\"v\":1,\"type\":\"time\",\"id\":" + wire::jsonValue(msg.getProperty("id", var())) + ",\"t0\":"
                         + wire::jsonValue(msg.getProperty("t0", var())) + ",\"rxMono\":" + wire::fixed(rxMono, 6).toStdString()
                         + ",\"rxWall\":" + wire::fixed(rxWall, 6).toStdString();
        ++st.timeReplies;
        enqueueTime(std::move(head));
        return;
    }
    if (type == "hello") {
        HelloInfo old;
        { const ScopedLock sl(st.lock); old = hello; }
        const auto h = parseHello(msg, old);
        // takeOver acts when it turns true (absent counts as false): one hello per TAKE OVER press makes this connection
        // the primary, a flag left on does nothing more. role and fake are the pairing's [0.41.0]
        const auto takeOverVar = msg.getProperty("takeOver", var());
        const bool saysTakeOver = (takeOverVar.isBool() || isNumber(takeOverVar)) && static_cast<bool>(takeOverVar);
        std::shared_ptr<Connection> demoted;
        bool tookOver = false;
        {
            const ScopedLock sl(st.lock);
            const auto q = hostQuoted();
            if (h.level.isNotEmpty() && old.level.isNotEmpty() && h.level != old.level)
                st.eventLocked("info", st.ub(q + " is on " + st.P().levelWord + " " + h.level + " now"));
            if (h.hasFollowing && old.hasFollowing && h.following != old.following)
                st.eventLocked("info", st.ub(q + (h.following ? " follows the playhead" : " stopped following")));
            hello = h;
            hello.role = old.role;
            hello.fake = old.fake;
            hello.takeOver = saysTakeOver;
            helloMono = now;
            if (h.host.isNotEmpty()) host = wire::sanitize(h.host, 64);
            const bool edge = saysTakeOver && ! saidTakeOver;
            saidTakeOver = saysTakeOver;
            if (edge && role != "primary" && ! closing) {
                for (auto& c : session.connections)
                    if (c.get() != this && ! c->finished.load() && ! c->closing && c->stage == Stage::paired && c->role == "primary") demoted = c;
                if (demoted != nullptr) demoted->role = "watcher";
                role = "primary";
                askedPrimary = true;
                tookOver = true;
                st.eventLocked("info", st.ub(hostQuoted() + (demoted != nullptr ? " took over from " + demoted->hostQuoted() + " (now watching)"
                                                                                : String(" drives the panel now (it asked to take over)"))));
            }
        }
        if (demoted != nullptr) demoted->enqueueControl(wire::roleLine("watcher", "taken-over"));
        if (tookOver) enqueueControl(wire::roleLine("primary", "took-over"));
        return;
    }
    if (type == "bye") {
        { const ScopedLock sl(st.lock); byeReason = wire::sanitize(msg.getProperty("reason", var()).toString(), 200); }
        seal({});
        closeSoon("peerBye", 0.0);
        return;
    }
    if (type == "lanesRequest") {
        const var id = msg.getProperty("id", var());
        String kind = msg.getProperty("kind", var()).toString();
        if (kind.isEmpty()) kind = "keys";
        const String have = msg.getProperty("have", var()).toString();
        Line reply;
        {
            const ScopedLock sl(st.lock);
            if (kind == "baked" && role != "primary") {
                // a watcher holds keys bodies only
            } else {
                const auto body = kind == "baked" ? (st.baked.empty() ? nullptr : st.baked.back()) : st.keysBody;
                if (body == nullptr)
                    reply = wire::errorLine("no-lanes", "StruKture has no lanes of that kind yet", id, false);
                else if (have.isNotEmpty() && have == body->version)
                    reply = wire::makeLine("{\"v\":1,\"type\":\"lanesUnchanged\",\"id\":" + wire::jsonValue(id) + ",\"version\":" + wire::jsonString(body->version) + "}");
                else {
                    if (kind == "baked") bakedWanted = true; else keysSent.clear();
                    session.wake.signal();
                }
            }
        }
        if (kind == "baked" && reply == nullptr) {
            bool watcher;
            { const ScopedLock sl(st.lock); watcher = role != "primary"; }
            if (watcher) { readOnly(type, id); return; }
        }
        if (reply != nullptr) enqueueControl(reply);
        return;
    }
    if (type == "ask" && st.P().asks) { onAsk(msg, text, now); return; }
    if (! primaryOnly(type)) return;                    // unknown types are ignored
    const var idVar = msg.getProperty("id", var());
    bool isPrimary;
    { const ScopedLock sl(st.lock); isPrimary = role == "primary"; }
    if (! isPrimary) { readOnly(type, idVar); return; }
    const auto shared = [&text] { return std::make_shared<const std::string>(text); };

    if (type == "bindings") {
        int rows = 0, ok = 0, noActor = 0, problem = 0, noKeys = 0, unbound = 0;
        if (const auto* list = msg.getProperty("rows", var()).getArray())
            for (const auto& r : *list) {
                if (rows >= 5000) break;
                ++rows;
                const auto status = r.getProperty("status", var()).toString();
                if (status == "ok") ++ok; else if (status == "no-actor") ++noActor; else if (status == "problem") ++problem;
                else if (status == "no-keys") ++noKeys; else ++unbound;
            }
        auto sum = obj();
        put(sum, "rev", msg.getProperty("rev", 0));
        put(sum, "fake", false);
        put(sum, "rows", rows);
        put(sum, "ok", ok);
        put(sum, "noActor", noActor);
        put(sum, "problem", problem);
        put(sum, "noKeys", noKeys);
        put(sum, "unbound", unbound);
        put(sum, "lanesVersion", wire::sanitize(msg.getProperty("lanesVersion", var()).toString(), 64));
        put(sum, "song", wire::sanitize(msg.getProperty("song", var()).toString(), 200));
        auto stored = shared();
        const ScopedLock sl(st.lock);
        put(sum, "fake", fake);
        st.bindings = Stored { String(static_cast<int64>(msg.getProperty("rev", 0))), st.P().key, fake, stored, now };
        st.hasBindings = true;
        ++st.revBindings;
        st.sumBindings = sum;
        st.sumBindingsMono = now;
        return;
    }
    if (type == "inspect") { storeInspect(msg, shared(), now); return; }
    if (type == "inspectBegin") {
        inspectParts = std::make_unique<Parts>();
        inspectParts->id = idVar.toString();
        inspectParts->bytes = static_cast<int64>(msg.getProperty("bytes", 0));
        inspectParts->parts = static_cast<int>(msg.getProperty("parts", 0));
        return;
    }
    if (type == "inspectPart") {
        if (inspectParts == nullptr || idVar.toString() != inspectParts->id) return;
        if (static_cast<int>(msg.getProperty("i", -1)) != inspectParts->next) { inspectParts.reset(); return; }
        const auto data = msg.getProperty("data", var()).toString();
        inspectParts->text.append(data.toRawUTF8());
        ++inspectParts->next;
        if (inspectParts->text.size() > 4 * L.maxLineBytes) inspectParts.reset();
        return;
    }
    if (type == "inspectEnd") {
        if (inspectParts == nullptr || idVar.toString() != inspectParts->id) return;
        auto whole = std::move(inspectParts);
        var body;
        if (net::jsonShapeOk(whole->text.data(), whole->text.size(), 64)
            && juce::JSON::parse(String::fromUTF8(whole->text.data(), static_cast<int>(whole->text.size())), body).wasOk() && body.isObject()) {
            if (body.getProperty("id", var()).isVoid()) body.getDynamicObject()->setProperty("id", idVar);
            storeInspect(body, std::make_shared<const std::string>(std::move(whole->text)), now);
        } else {
            enqueueControl(wire::errorLine("bad-json", "the inspect parts did not make a JSON object StruKture can read", idVar, false));
        }
        return;
    }
    if (type == "bakeProgress" || type == "ack") {
        Line unknown;
        {
            const ScopedLock sl(st.lock);
            const auto id = idVar.toString();
            auto* r = st.findRequestLocked(id);
            const bool fits = r != nullptr && (type == "bakeProgress" ? r->type == "bakeRequest" : (r->type == "openAsset" || r->type == "bakeCancel"));
            if (! fits) unknown = wire::errorLine("unknown-request", "no request " + id + " is waiting for an answer", idVar, false);
            else if (r->state == "sent" || r->state == "progress") {
                r->lastWordMono = now;
                ++r->rev;
                if (type == "bakeProgress") {
                    r->state = "progress";
                    const auto p = msg.getProperty("progress", var());
                    if (isNumber(p)) r->progress = juce::jlimit(0.0, 1.0, static_cast<double>(p));
                    r->stage = wire::sanitize(msg.getProperty("stage", var()).toString(), 200);
                } else if (static_cast<bool>(msg.getProperty("ok", false))) {
                    r->state = "done";
                    // an ok ack of a bakeCancel ends the bake it names: cancelled now, so BAKE is free again (a
                    // bakeReport "cancelled" after it is still taken, and changes nothing)
                    if (r->type == "bakeCancel")
                        if (auto* b = st.findRequestLocked(r->bake); b != nullptr && b->type == "bakeRequest" && (b->state == "sent" || b->state == "progress")) {
                            b->state = "failed";
                            b->code = "cancelled";
                            b->error = "cancelled";
                            b->lastWordMono = now;
                            ++b->rev;
                        }
                } else {
                    r->state = "failed";
                    r->code = "refused";
                    r->error = wire::sanitize(msg.getProperty("error", var()).toString(), 200);
                }
            } else if (type == "ack" && r->state == "failed" && r->code == "timeout") {
                // an ack after the 5 s deadline still counts, and the LOG says it came late: an ok ack of a bakeCancel
                // ends the bake it names as cancelled (BAKE is free again) - dropping it left BAKE blocked until the
                // bake's 30 s idle deadline and "check the asset" [0.41.0]
                const String what = r->type == "openAsset" ? "OPEN IN " + st.P().app.toUpperCase() : String("the BAKE cancel");
                const String late = hostQuoted() + " answered " + what + " after the " + secText(st.L().ackSec) + " s deadline";
                r->lastWordMono = now;
                ++r->rev;
                if (static_cast<bool>(msg.getProperty("ok", false))) {
                    r->state = "done";
                    r->code = {};
                    r->error = {};
                    String tail;
                    if (r->type == "bakeCancel")
                        if (auto* b = st.findRequestLocked(r->bake); b != nullptr && b->type == "bakeRequest" && (b->state == "sent" || b->state == "progress")) {
                            b->state = "failed";
                            b->code = "cancelled";
                            b->error = "cancelled";
                            b->lastWordMono = now;
                            ++b->rev;
                            tail = T(" " UB_EM " BAKE ") + b->assetName + " is cancelled";
                        }
                    st.eventLocked("info", st.ub(late + tail));
                } else {
                    r->code = "refused";
                    r->error = wire::sanitize(msg.getProperty("error", var()).toString(), 200);
                    st.eventLocked("info", st.ub(late + ": " + (r->error.isNotEmpty() ? r->error : String("refused"))));
                }
            }
        }
        if (unknown != nullptr) enqueueControl(unknown);
        return;
    }
    if (type == "bakeReport") {
        double worst = kNaN;
        const auto w = msg.getProperty("worst", var());
        if (w.isObject() && isNumber(w["maxError"])) worst = static_cast<double>(w["maxError"]);
        else if (msg["selfCheck"].isObject() && isNumber(msg["selfCheck"]["maxError"])) worst = static_cast<double>(msg["selfCheck"]["maxError"]);
        const auto* notes = msg.getProperty("notes", var()).getArray();
        auto sum = obj();
        put(sum, "ok", static_cast<bool>(msg.getProperty("ok", false)));
        put(sum, "code", wire::sanitize(msg.getProperty("code", var()).toString(), 64));
        put(sum, "assetPath", wire::sanitize(msg.getProperty("assetPath", var()).toString(), 300));
        put(sum, "worstError", num(worst));
        put(sum, "notes", notes != nullptr ? notes->size() : 0);
        put(sum, "lanesVersion", wire::sanitize(msg.getProperty("lanesVersion", var()).toString(), 64));
        put(sum, "moods", wire::sanitize(msg.getProperty("moods", var()).toString(), 32));
        put(sum, "audioIncluded", msg["audio"].isObject() && static_cast<bool>(msg["audio"].getProperty("included", false)));
        auto stored = shared();
        Line unknown;
        {
            const ScopedLock sl(st.lock);
            String key, origin = "request";
            if (idVar.isVoid() || idVar.toString().isEmpty()) {
                key = st.P().key + String(++st.unsolicited);
                origin = st.P().key;
            } else {
                key = idVar.toString();
                auto* r = st.findRequestLocked(key);
                if (r == nullptr || r->type != "bakeRequest") {
                    unknown = wire::errorLine("unknown-request", "no request " + key + " is waiting for an answer", idVar, false);
                } else if (r->state == "sent" || r->state == "progress") {
                    r->state = "done";
                    r->lastWordMono = now;
                    r->progress = 1.0;
                    ++r->rev;
                }
            }
            if (unknown == nullptr) {
                st.bakes[key] = Stored { key, origin, fake, stored, now };
                st.latestBake = key;
                while (st.bakes.size() > 8) {
                    auto oldest = st.bakes.begin();
                    for (auto it = st.bakes.begin(); it != st.bakes.end(); ++it) if (it->second.mono < oldest->second.mono) oldest = it;
                    st.bakes.erase(oldest);
                }
                ++st.revBake;
                put(sum, "id", key);
                put(sum, "origin", origin);
                put(sum, "fake", fake);
                st.sumBake = sum;
                st.sumBakeMono = now;
            }
        }
        if (unknown != nullptr) enqueueControl(unknown);
        return;
    }
    if (type == "audioRequest") { onAudioRequest(msg, now); return; }
    if (type == "audioCancel") {
        const ScopedLock sl(st.lock);
        if (st.hasTransfer && st.transfer.connection == number && st.transfer.id == idVar.toString() && st.transfer.cancel) st.transfer.cancel->store(1);
        for (auto it = session.audioJobs.begin(); it != session.audioJobs.end();)
            it = it->id == idVar.toString() && it->conn.lock().get() == this ? session.audioJobs.erase(it) : std::next(it);
        return;
    }
}

/** what only StruKture can do for the plugin (make lanes, switch TEST LIVE, BAKE): held for the page, which does it exactly
 *  as its own buttons do, and answers. The id is the plugin's; the key is this server's, so two asks never meet. */
void UnrealBridgeServer::Connection::onAsk(const var& msg, const std::string& text, double now) {
    const var idVar = msg.getProperty("id", var());
    const String what = wire::sanitize(msg.getProperty("what", var()).toString(), 32);
    bool isPrimary;
    Line refused;
    {
        const ScopedLock sl(st.lock);
        isPrimary = role == "primary";
        if (! isPrimary) {}
        else if (what.isEmpty() || idVar.toString().isEmpty())
            refused = answerLine(idVar, refusal("bad-ask", "an ask needs an id and what it asks for"));
        else if (static_cast<int>(st.asks.size()) >= st.L().maxAsks)
            refused = answerLine(idVar, refusal("busy", "StruKture is still busy with the last ones"));
        else {
            st.asks.push_back({ "ask" + String(++st.nextAsk), idVar, number, what, std::make_shared<const std::string>(text), now, false });
            ++st.revAsk;
        }
    }
    if (! isPrimary) { readOnly("ask", idVar); return; }
    if (refused != nullptr) enqueueControl(refused);
}

void UnrealBridgeServer::Connection::onAudioRequest(const var& msg, double now) {
    juce::ignoreUnused(now);
    const var idVar = msg.getProperty("id", var());
    const String id = idVar.toString();
    const String song = msg.getProperty("song", var()).toString();
    const auto offsetVar = msg.getProperty("offset", var());
    const int64 offset = isNumber(offsetVar) ? juce::jmax(static_cast<int64>(0), static_cast<int64>(offsetVar)) : 0;
    Line err;
    {
        const ScopedLock sl(st.lock);
        const Offer* offer = nullptr;
        for (const auto& f : st.offers) if (f.song == song) { offer = &f; break; }
        bool busyHere = st.hasTransfer && st.transfer.connection == number;
        for (const auto& j : session.audioJobs) if (j.conn.lock().get() == this) busyHere = true;
        if (offer == nullptr) {
            err = wire::errorLine("no-audio", T("StruKture has not offered this song's audio " UB_EM " open the song in StruKture, or its file is missing there"), idVar, false);
            st.eventLocked("warn", st.ub(hostQuoted() + " asked for the audio of a song StruKture has not offered " + T(UB_EM) + " refused"));
        } else if (busyHere) {
            err = wire::errorLine("audio-busy", T("another audio transfer is running " UB_EM " wait for it, or send audioCancel"), idVar, false);
        } else if (const auto cause = st.showCauseLocked(); cause.isNotEmpty()) {
            // the refusal names what sends the show: a held stopped timecode frame is none (setShowRunning) [0.41.0]
            err = wire::errorLine("show-running", "StruKture is sending the show (" + cause + T(") " UB_EM " ask for the audio again once it is stopped"), idVar, false);
            st.eventLocked("info", st.ub(hostQuoted() + " asked for " + offer->name + " while the show runs (" + cause + T(") " UB_EM " not sent; it can ask again once that stops")));
        } else {
            std::shared_ptr<Connection> self;
            for (auto& c : session.connections) if (c.get() == this) self = c;
            if (self != nullptr) {
                session.audioJobs.push_back({ self, id, song, offset, std::make_shared<std::atomic<int>>(0) });
                session.startAudioLocked();
            }
        }
    }
    if (err != nullptr) enqueueControl(err);
    session.audioWake.signal();
}

// ---- the listener ---------------------------------------------------------------------------------------------------

void UnrealBridgeServer::Session::listenRun(FnThread& t) {
    const auto& L = st.L();
    if (adapterId.isNotEmpty() && st.owner.networkCategory) {
        const auto cat = st.owner.networkCategory(adapterId);         // COM, on this thread
        const ScopedLock sl(st.lock);
        category = cat;
        if (cat == "public")
            st.eventLocked("warn", st.ub(interfaceName + " is on a Public network: Windows blocks StruKture there unless it is allowed on Public networks "
                                      "(Windows Security " + T(UB_GT) + " Firewall & network protection " + T(UB_GT) + " Allow an app through firewall "
                                      + T(UB_GT) + " StruKture)"));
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
                if (open) c.reset(h.second->waitForNextConnection());
            }
            if (c != nullptr) accept(std::move(c));
        }
        if (st.mono() >= nextCheck) {
            rebindCheck();
            nextCheck = st.mono() + L.rebindCheckSec;
        }
    }
}

void UnrealBridgeServer::Session::accept(std::unique_ptr<juce::StreamingSocket> socket) {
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
    const double now = st.mono();
    std::vector<std::shared_ptr<Connection>> evict;
    std::shared_ptr<Connection> conn;
    {
        const ScopedLock sl(st.lock);
        ++st.accepted;
        conn = std::make_shared<Connection>(st, *this, ++st.connectionCounter, std::move(socket), address, viaAddress, now);
        if (! allowed) {
            const auto r = networkRefusal(st.P(), viaAddress, list);
            conn->refuse = r.line;
            st.refusalLocked(address, "auth-network", st.ub("refused " + address + ": it is not on " + r.name + "'s network (" + r.subnet + "). Tick Allow routed computers in "
                                                         + st.settingsPath() + " if it reaches StruKture through a router or VPN."),
                             st.ub(address + " is still being refused: it is not on " + r.name + "'s network"), now);
        } else if (const double wait = st.lockedForLocked(address, now); wait > 0.0) {
            auto extra = obj();
            put(extra, "retryAfterSec", static_cast<int>(std::ceil(wait)));
            conn->refuse = wire::errorLine("auth-wait", T("too many wrong tokens from this computer " UB_EM " try again in ") + String(static_cast<int>(std::ceil(wait))) + " s",
                                           var(), true, extra);
            st.refusalLocked(address, "auth-wait", {}, {}, now);
        } else {
            // the pending caps: at most 2 a computer, 16 in all - the oldest goes, first from computers that never paired
            std::vector<std::shared_ptr<Connection>> pendingAll, pendingHere;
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
                st.eventLocked("warn", st.ub(T("too many unpaired connections from the network " UB_EM " the oldest were closed")));
            }
        }
        connections.push_back(conn);
    }
    conn->startThread();
}

void UnrealBridgeServer::Session::closeRouted() {
    std::vector<std::pair<std::shared_ptr<Connection>, Line>> closed;
    {
        const ScopedLock sl(st.lock);
        for (auto& c : connections) {
            if (c->finished.load() || c->closing || c->refuse != nullptr) continue;
            if (peerAllowedBy(st.owner, c->via, c->address, ifaces, false)) continue;
            const auto r = networkRefusal(st.P(), c->via, ifaces);
            c->closing = true;
            c->closeCause = "network";
            c->closeDeadline = steadySeconds() + st.L().stopFlushMs / 1000.0;
            const String who = c->stage == Connection::Stage::paired ? c->hostQuoted() + " (" + c->address + ")" : c->address;
            st.eventLocked("warn", st.ub(who + " is not on " + r.name + "'s network (" + r.subnet + ") and Allow routed computers is off now " + T(UB_EM) + " closed"));
            closed.emplace_back(c, r.line);
        }
    }
    for (auto& c : closed) { c.first->seal({ c.second }); c.first->wantClose = true; }
}

void UnrealBridgeServer::Session::rebindCheck() {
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
            st.eventLocked("warn", st.ub(name + " (" + bound + ") went down " + T(UB_EM) + " no " + st.P().app + " can connect on it until it is back"));
        }
        return;
    }
    { const ScopedLock sl(st.lock); adapterDown = false; }
    const String now = wire::ipv4Text(hit->ip);
    if (now == bound) return;
    auto sock = std::make_unique<juce::StreamingSocket>();
    if (! sock->createListener(port, now)) {
        st.event("warn", st.ub("could not listen on " + now + ":" + String(port) + " " + T(UB_EM) + " " + st.P().plugin + " can still reach this computer at " + bound));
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
        st.eventLocked("info", st.ub(name + " now has " + now + " (it had " + bound + ") " + T(UB_EM) + " listening there; " + st.P().plugin + " may need the new address"));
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

void UnrealBridgeServer::Session::pumpRun(FnThread& t) {
    const auto& L = st.L();
    double nextTransport = st.mono();
    double nextBeacon = st.mono() + 0.02;
    double nextTargets = 0.0;
    std::unique_ptr<juce::DatagramSocket> udp;
    struct Target { String to, address, iface; };
    std::vector<Target> targets;
    int64 beaconSeq = 0;
    std::mt19937 rng(static_cast<unsigned>(juce::Time::getHighResolutionTicks() & 0xffffffff));
    std::uniform_real_distribution<double> jitter(0.0, 0.1);
    while (! t.threadShouldExit() && ! stopping.load()) {
        double now = st.mono();
        bool beaconOn;
        { const ScopedLock sl(st.lock); beaconOn = cfg.beacon; }
        double until = nextTransport;
        if (beaconOn) until = juce::jmin(until, nextBeacon);
        if (moodsWaiting) until = juce::jmin(until, lastMoodsMono + 0.1);   // a moods change held back by the 10 a second cap
        moodsWaiting = false;
        wake.wait(juce::jlimit(1, 50, static_cast<int>(std::ceil((until - now) * 1000.0))));
        if (t.threadShouldExit() || stopping.load()) break;
        now = st.mono();
        const double wallNow = st.wall();

        struct Send { std::shared_ptr<Connection> c; bool connect = false, keys = false, moods = false; };
        std::vector<Send> sends;
        std::vector<std::shared_ptr<Connection>> reaped;
        std::shared_ptr<Connection> primary;
        std::shared_ptr<Body> keys, bakedToSend;
        Line moods, tick, connectLine;
        std::vector<std::pair<Line, bool>> requestLines;
        std::vector<std::pair<std::shared_ptr<Connection>, Line>> lateAnswers;
        int clients = 0;
        bool due = false;
        {
            const ScopedLock sl(st.lock);
            String kick = st.kick;
            st.kick.clear();
            if (st.playing && st.hasTransport && st.lastPushMono >= 0.0 && now - st.lastPushMono > L.stalePageSec) {
                const double heldAt = st.positionAtLocked(now);
                st.newSegmentLocked(now, now, true);
                st.anchorPos = heldAt;
                st.anchorMono = now;
                st.playing = false;
                st.stale = true;
                kick = "stale";
                st.eventLocked("warn", st.ub("StruKture's interface stopped answering for " + secText(L.stalePageSec) + " s while playing " + T(UB_EM)
                                          + " " + st.P().app + " holds at " + String(st.anchorPos, 1) + " s"));
            }
            due = kick.isNotEmpty() || now >= nextTransport;
            if (due) {
                const double pos = st.positionAtLocked(now);
                String reason = kick;
                if (reason.isEmpty())
                    reason = st.looping && st.playing && st.lastSentPosition >= 0.0 && pos + 1e-9 < st.lastSentPosition ? "loop" : "tick";
                tick = wire::makeLine(wire::transportLine(st.frameLocked(now, wallNow, reason)));
                st.lastSentPosition = pos;
            }
            keys = st.keysBody;
            moods = st.moodsLine;
            const String moodsV = st.moodsKey;          // the version, the keys body and the song it names
            const bool moodsDue = now - lastMoodsMono >= 0.1;   // at most 10 moods messages a second (a fresh connection gets them at once)
            bool anyFresh = false, anyMoods = false;
            for (auto& c : connections) {
                if (c->finished.load()) { reaped.push_back(c); continue; }
                if (c->stage != Connection::Stage::paired || ! c->ready || c->closing) continue;
                ++clients;
                if (c->role == "primary") primary = c;
                Send snd;
                snd.c = c;
                if (! c->introduced) { c->introduced = true; snd.connect = true; anyFresh = true; }
                if (keys != nullptr && c->keysSent != keys->version) { c->keysSent = keys->version; snd.keys = true; }
                if (moods != nullptr && c->moodsSent != moodsV) {
                    if (moodsDue || snd.connect) { c->moodsSent = moodsV; snd.moods = true; anyMoods = ! snd.connect || anyMoods; }
                    else moodsWaiting = true;
                }
                sends.push_back(std::move(snd));
            }
            if (anyMoods) lastMoodsMono = now;
            if (anyFresh) connectLine = wire::makeLine(wire::transportLine(st.frameLocked(now, wallNow, "connect")));
            if (primary != nullptr && primary->bakedWanted && ! st.baked.empty()) { bakedToSend = st.baked.back(); primary->bakedWanted = false; }
            while (! st.queuedRequests.empty()) {
                const auto requestId = st.queuedRequests.front();
                st.queuedRequests.pop_front();
                auto* r = st.findRequestLocked(requestId);
                if (r == nullptr) continue;
                if (primary == nullptr) {
                    r->state = "failed";
                    r->code = noneCode(st.P());
                    r->error = "no " + st.P().app + " drives the panel";
                    ++r->rev;
                    continue;
                }
                r->connection = primary->number;
                r->hostQuoted = primary->hostQuoted();
                r->startedMono = r->lastWordMono = now;
                requestLines.emplace_back(r->line, r->type == "bakeRequest");
            }
            for (auto& r : st.requests) {
                // a request still waiting behind a baked body has not gone out: no deadline runs for it yet
                if ((r.state != "sent" && r.state != "progress") || r.connection == 0 || r.held) continue;
                String text;
                if (r.type == "inspectRequest" && now - r.startedMono > L.inspectSec)
                    text = st.ub(r.hostQuoted + " did not answer RE-READ in " + secText(L.inspectSec) + " s");
                else if (r.type == "bakeRequest" && (now - r.lastWordMono > L.bakeIdleSec || now - r.startedMono > L.bakeTotalSec))
                    text = st.ub("BAKE " + r.assetName + ": nothing from " + r.hostQuoted + " for "
                              + secText(now - r.startedMono > L.bakeTotalSec ? L.bakeTotalSec : L.bakeIdleSec) + " s " + T(UB_EM) + " given up; check " + st.P().bakeThing + " in " + st.P().app);
                else if ((r.type == "openAsset" || r.type == "bakeCancel") && now - r.startedMono > L.ackSec)
                    text = st.ub(r.hostQuoted + (r.type == "openAsset" ? " did not answer OPEN IN " + st.P().app.toUpperCase() + " in " : " did not answer the BAKE cancel in ") + secText(L.ackSec) + " s");
                if (text.isEmpty()) continue;
                r.state = "failed";
                r.code = "timeout";
                r.error = "no answer in time";
                ++r.rev;
                st.eventLocked("warn", text);
            }
            // an ask the page never answered (its interface hangs, or knows nothing of it): the plugin is told, not left waiting
            for (auto it = st.asks.begin(); it != st.asks.end();) {
                if (now - it->mono <= L.askSec) { ++it; continue; }
                for (auto& c : connections)
                    if (c->number == it->connection) lateAnswers.emplace_back(c, answerLine(it->id, refusal("timeout", "StruKture did not answer in " + secText(L.askSec) + " s")));
                it = st.asks.erase(it);
            }
            // "not drawing" only of a primary that follows and says it applies the lanes (live), as the page says it: Follow
            // off is its own line ("stopped following"). Out of that state a warning given is dropped without "draws the
            // lanes again" (it does not draw), so the next stall is said again
            const bool watchDrawing = primary != nullptr && st.live && primary->hello.live && primary->hello.following;
            if (primary != nullptr && ! watchDrawing) primary->notDrawing = false;
            if (watchDrawing && std::isfinite(primary->hello.appliedAgoMs) && primary->helloMono >= 0.0) {
                const double agoMs = primary->hello.appliedAgoMs + (now - primary->helloMono) * 1000.0;
                if (agoMs > L.notDrawingEventSec * 1000.0 && ! primary->notDrawing) {
                    primary->notDrawing = true;
                    st.eventLocked("warn", st.ub(primary->hostQuoted() + " is connected but has not drawn the lanes for " + secText(L.notDrawingEventSec)
                                              + " s (" + st.P().busyWhy + ")"));
                } else if (agoMs < L.notDrawingSec * 1000.0 && primary->notDrawing) {
                    primary->notDrawing = false;
                    st.eventLocked("info", st.ub(primary->hostQuoted() + " draws the lanes again"));
                }
            }
            const bool recentlyLeft = now - lastPrimaryLeftMono < L.beaconFastAfterLeaveSec;
            beaconPeriod = primary != nullptr && ! recentlyLeft ? L.beaconPairedPeriodSec : L.beaconPeriodSec;
        }

        // the bodies' lines are built here, once, and shared by every connection
        const auto build = [&L](const std::shared_ptr<Body>& b) {
            if (b == nullptr || b->built) return;
            wire::LanesHead head;
            head.kind = b->kind;
            head.keysVersion = b->keysVersion;
            head.moodsVersion = b->moodsVersion;
            head.song = b->song;
            b->parts = wire::laneParts(b->text, b->version, head, L.lanesPartChars);
            b->built = true;
        };
        if (std::any_of(sends.begin(), sends.end(), [](const Send& x) { return x.keys; })) build(keys);
        build(bakedToSend);
        for (auto& snd : sends) {
            if (snd.connect) snd.c->setTransportSlot(connectLine);
            else if (tick != nullptr) snd.c->setTransportSlot(tick);
            if (snd.moods) snd.c->setMoodsSlot(moods);
            if (snd.keys) snd.c->addTransfer({ keys->version, "keys", keys->parts, 0, {}, 0 });
        }
        if (primary != nullptr && bakedToSend != nullptr) primary->addTransfer({ bakedToSend->version, "baked", bakedToSend->parts, 0, {}, 0 });
        std::vector<Line> heldLines, released;
        for (auto& la : lateAnswers) la.first->enqueueControl(la.second);
        for (auto& rl : requestLines) {
            // requests reach Unreal in the order they were made: a bakeRequest comes after the body it names, and a request
            // made after one that still waits there (its bakeCancel) waits behind it [0.41.0]
            if (primary->appendAfterBaked(rl.first, ! rl.second)) { heldLines.push_back(rl.first); continue; }
            primary->enqueueControl(rl.first);
        }
        // a request's deadline (ack 5 s, inspect 20 s, bake idle 30 s) starts when its line goes out, not while it waits
        // behind a baked body of a few MB on a slow link: a cancel that worked was reported as unanswered [0.41.0]
        for (auto& snd : sends) snd.c->takeReleased(released);
        if (! heldLines.empty() || ! released.empty()) {
            const ScopedLock sl(st.lock);
            const double at = st.mono();
            for (auto& r : st.requests) {
                if (r.line == nullptr) continue;
                if (std::find(heldLines.begin(), heldLines.end(), r.line) != heldLines.end()) r.held = true;
                if (std::find(released.begin(), released.end(), r.line) != released.end()) {
                    r.held = false;
                    r.startedMono = r.lastWordMono = at;
                }
            }
        }
        if (due) {
            nextTransport += L.transportPeriodSec;
            if (nextTransport < now - 0.1) nextTransport = now + L.transportPeriodSec;
        }

        // the beacon
        if (beaconOn && now >= nextBeacon) {
            if (now >= nextTargets) {
                nextTargets = now + L.beaconTargetsRefreshSec;
                targets.clear();
                const ScopedLock sl(st.lock);
                if (cfg.interfaceAddress != "127.0.0.1") {
                    for (const auto& n : ifaces) {
                        if (n.loopback) continue;
                        const String ip = wire::ipv4Text(n.ip);
                        const bool chosen = cfg.interfaceAddress == "all"
                            ? n.kind == "ethernet" && n.gatewayKnown && n.gateway.isEmpty()
                            : ip == boundAddress;
                        if (chosen) targets.push_back({ wire::ipv4Text(n.broadcast), ip, n.name });
                    }
                }
                targets.push_back({ "127.0.0.1", "127.0.0.1", "this computer" });
                beaconTargets.clear();
                for (const auto& tg : targets) beaconTargets.add(tg.to);
            }
            if (udp == nullptr) udp = std::make_unique<juce::DatagramSocket>(true);
            String hostName, projectName, version, build2, tokenIdText;
            {
                const ScopedLock sl(st.lock);
                hostName = st.appHost;
                projectName = st.project.substring(0, 80);
                version = st.appVersion;
                build2 = st.appBuild;
                tokenIdText = st.tokenIdHex;
            }
            int ok = 0;
            String lastError;
            std::vector<std::pair<String, bool>> outcomes;
            ++beaconSeq;
            for (const auto& tg : targets) {
                using wire::jsonString;
                const std::string datagram = "{\"v\":1,\"type\":\"beacon\",\"app\":\"StruKture\"" + (st.P().asks ? ",\"bridge\":" + jsonString(st.P().key) : std::string()) + ",\"host\":" + jsonString(hostName)
                    + ",\"project\":" + jsonString(projectName) + ",\"version\":" + jsonString(version) + ",\"build\":" + jsonString(build2)
                    + ",\"bridgePort\":" + std::to_string(port) + ",\"address\":" + jsonString(tg.address) + ",\"interface\":" + jsonString(tg.iface)
                    + ",\"session\":" + jsonString(id) + ",\"tokenId\":" + jsonString(tokenIdText) + ",\"clients\":" + std::to_string(clients)
                    + ",\"seq\":" + std::to_string(beaconSeq) + "}";
                const int w = udp->write(tg.to, L.beaconPort, datagram.data(), static_cast<int>(datagram.size()));
                const bool sent = w == static_cast<int>(datagram.size());
                if (sent) ++ok; else lastError = "could not send to " + tg.to;
                outcomes.emplace_back(tg.to, sent);
            }
            {
                const ScopedLock sl(st.lock);
                beaconSent += ok;
                beaconRunning = ok > 0;
                beaconError = lastError;
                String reach = boundAddress == "0.0.0.0" ? (addresses.isEmpty() ? String("127.0.0.1") : addresses[0]) : boundAddress;
                for (const auto& o : outcomes) {
                    if (! o.second && beaconFailing.insert(o.first).second)
                        st.eventLocked("warn", st.ub("the beacon could not be sent on " + o.first + " " + T(UB_EM) + " " + st.P().plugin + " can still connect by typing "
                                                  + reach + ":" + String(port)));
                    else if (o.second && beaconFailing.erase(o.first) > 0)
                        st.eventLocked("info", st.ub("the beacon is reaching " + o.first + " again"));
                }
            }
            double period;
            { const ScopedLock sl(st.lock); period = beaconPeriod; }
            nextBeacon = now + period + jitter(rng);
        }

        // reap the connections that ended; when the one that drove the panel left, promote the oldest that asked to drive
        if (! reaped.empty()) {
            for (auto& c : reaped) c->waitForThreadToExit(200);
            std::vector<std::pair<std::shared_ptr<Connection>, Line>> roleLines;
            {
                const ScopedLock sl(st.lock);
                bool primaryLeft = false;
                String leftQuoted;
                for (auto& c : reaped) {
                    connections.erase(std::remove(connections.begin(), connections.end(), c), connections.end());
                    if (c->stage != Connection::Stage::paired) continue;
                    if (c->role == "primary") { primaryLeft = true; leftQuoted = c->hostQuoted(); }
                    for (auto& r : st.requests) {
                        if (r.connection != c->number || (r.state != "sent" && r.state != "progress")) continue;
                        r.state = "failed";
                        r.code = "disconnected";
                        r.error = "the " + st.P().app + " that was asked left";
                        ++r.rev;
                        if (r.type == "bakeRequest")
                            st.eventLocked("warn", st.ub(c->hostQuoted() + " left during BAKE " + r.assetName + " " + T(UB_EM) + " its outcome is unknown; check " + st.P().bakeThing + " in " + st.P().app));
                    }
                    st.asks.erase(std::remove_if(st.asks.begin(), st.asks.end(), [&c](const State::Ask& a) { return a.connection == c->number; }), st.asks.end());
                    if (st.hasTransfer && st.transfer.connection == c->number && st.transfer.cancel) st.transfer.cancel->store(4);
                    for (auto it = audioJobs.begin(); it != audioJobs.end();)
                        it = it->conn.expired() || it->conn.lock() == c ? audioJobs.erase(it) : std::next(it);
                }
                bool hasPrimary = false;
                std::shared_ptr<Connection> candidate;
                int others = 0;
                for (auto& c : connections) {
                    if (c->finished.load() || c->closing || c->stage != Connection::Stage::paired) continue;
                    ++others;
                    if (c->role == "primary") hasPrimary = true;
                    else if (c->askedPrimary && ! c->fake && (candidate == nullptr || c->pairedMono < candidate->pairedMono)) candidate = c;
                }
                if (primaryLeft && ! hasPrimary) {
                    lastPrimaryLeftMono = now;
                    if (candidate != nullptr) {
                        candidate->role = "primary";
                        roleLines.emplace_back(candidate, wire::roleLine("primary", "promoted"));
                        st.eventLocked("info", st.ub(candidate->hostQuoted() + " drives the panel now (" + leftQuoted + " left)"));
                    } else if (others > 0) {
                        st.eventLocked("info", st.ub(leftQuoted + " left; no " + st.P().app + " drives the panel now (a TEST CLIENT is never promoted)"));
                    }
                }
            }
            for (auto& rl : roleLines) rl.first->enqueueControl(rl.second);
            reaped.clear();
        }
    }
}

// ---- the audio worker -----------------------------------------------------------------------------------------------

void UnrealBridgeServer::Session::startAudioLocked() {
    if (audioRunning) { audioWake.signal(); return; }
    audioRunning = true;
    Session* raw = this;
    audioThread = std::make_unique<FnThread>("StruKture " + st.P().app + " bridge audio", [raw](FnThread& t) { raw->audioRun(t); });
    audioThread->startThread(juce::Thread::Priority::low);
}

void UnrealBridgeServer::Session::audioRun(FnThread& t) {
    const auto& L = st.L();
    double idleSince = st.mono();
    while (! t.threadShouldExit() && ! stopping.load()) {
        AudioJob job;
        bool have = false;
        {
            const ScopedLock sl(st.lock);
            if (! audioJobs.empty()) { job = audioJobs.front(); audioJobs.pop_front(); have = true; }
            else if (st.mono() - idleSince > L.audioIdleSec) { audioRunning = false; return; }
        }
        if (! have) { audioWake.wait(100); continue; }
        runAudioJob(t, job);
        idleSince = st.mono();
    }
    const ScopedLock sl(st.lock);
    audioRunning = false;
}

void UnrealBridgeServer::Session::runAudioJob(FnThread& t, const AudioJob& job) {
    const auto& L = st.L();
    auto conn = job.conn.lock();
    if (conn == nullptr || conn->finished.load()) return;
    const var idVar(job.id);
    Offer offer;
    bool found = false;
    String hostQ;
    {
        const ScopedLock sl(st.lock);
        for (const auto& f : st.offers) if (f.song == job.song) { offer = f; found = true; break; }
        hostQ = conn->hostQuoted();
        st.hasTransfer = true;
        st.transfer = State::Transfer { job.id, job.song, offer.name, 0, offer.size, "checking", conn->number, job.cancel };
    }
    // the transfer is over before its last line goes: a client that asks again the moment it reads it is never told
    // audio-busy by the transfer it just finished
    const auto refuse = [&](const char* code, const String& message, const String& level, const String& text) {
        {
            const ScopedLock sl(st.lock);
            if (text.isNotEmpty()) st.eventLocked(level, text);
            st.hasTransfer = false;
        }
        conn->enqueueControl(wire::errorLine(code, message, idVar, false));
    };
    if (! found) {
        refuse("no-audio", T("StruKture has not offered this song's audio " UB_EM " open the song in StruKture, or its file is missing there"), "warn",
               st.ub(hostQ + " asked for the audio of a song StruKture has not offered " + T(UB_EM) + " refused"));
        return;
    }
    const File f(offer.path);
    if (! f.existsAsFile()) {
        refuse("audio-missing", "the song's file is missing on StruKture's computer", "warn",
               st.ub(offer.name + " is missing on this computer (" + offer.path + ") " + T(UB_EM) + " not sent"));
        return;
    }
    const int64 size = f.getSize();
    if (size > L.maxAudioBytes) {
        refuse("audio-too-big", "the song's file is over " + String(L.maxAudioBytes / (int64(1) << 30)) + " GB", "", {});
        return;
    }
    const String changedText = st.ub(offer.name + " on this computer is not the file the song was made from (its sha256 differs) " + T(UB_EM) + " not sent. Relink the song's audio.");
    const String changedMessage = T("the song's file on StruKture's computer is not the audio the song was made from " UB_EM " relink it in StruKture");
    if (offer.size > 0 && size != offer.size) { refuse("audio-changed", changedMessage, "warn", changedText); return; }
    const auto stopNow = [&] {
        return t.threadShouldExit() || stopping.load() || job.cancel->load() != 0 || conn->finished.load();
    };
    const auto cancelCode = [&] {
        if (conn->finished.load()) return 4;
        if (t.threadShouldExit() || stopping.load()) return 3;
        return job.cancel->load();
    };
    const auto abortWith = [&](int code, int64 sentBytes) {
        const char* reason = code == 1 ? "cancelled" : code == 2 ? "show-running" : code == 4 ? "disconnected" : "stopped";
        {
            const ScopedLock sl(st.lock);
            if (code == 1)
                st.eventLocked("info", st.ub(hostQ + " stopped the audio transfer at " + wire::megabytes(sentBytes).upToFirstOccurrenceOf(" ", false, false)
                                          + " of " + wire::megabytes(size)));
            else if (code == 2) {
                const auto cause = st.showCauseLocked();
                st.eventLocked("warn", st.ub("stopped sending " + offer.name + " to " + hostQ + " at " + wire::megabytes(sentBytes).upToFirstOccurrenceOf(" ", false, false)
                                          + " of " + wire::megabytes(size) + ": the show started" + (cause.isNotEmpty() ? " (" + cause + ")" : String())));
            }
            st.hasTransfer = false;
        }
        if (code != 4) {
            conn->dropAudio();
            conn->enqueueAudio(wire::makeLine("{\"v\":1,\"type\":\"audioEnd\",\"id\":" + wire::jsonValue(idVar) + ",\"aborted\":true,\"reason\":\"" + reason + "\"}"));
        }
    };
    // the hash: only the song's own file is sent (its fingerprint)
    const int64 mtime = f.getLastModificationTime().toMilliseconds();
    String sha;
    {
        const ScopedLock sl(st.lock);
        const auto it = st.hashCache.find(offer.path);
        if (it != st.hashCache.end() && it->second.size == size && it->second.mtime == mtime) sha = it->second.sha;
        else st.transfer.state = "hashing";
    }
    if (sha.isEmpty()) {
        juce::FileInputStream in(f);
        if (! in.openedOk()) {
            refuse("audio-read", "StruKture could not read the song's file: " + in.getStatus().getErrorMessage(), "", {});
            return;
        }
        CancellableInputStream cin(in, stopNow);
        juce::SHA256 digest(cin);
        if (stopNow()) { abortWith(cancelCode(), 0); return; }
        sha = digest.toHexString().toLowerCase();
        const ScopedLock sl(st.lock);
        st.hashCache[offer.path] = State::HashEntry { size, mtime, sha };
    }
    if (offer.sha256.isNotEmpty() && sha != offer.sha256) { refuse("audio-changed", changedMessage, "warn", changedText); return; }
    const int64 offset = juce::jlimit(static_cast<int64>(0), size, job.offset);
    const int64 chunk = static_cast<int64>(juce::jmax(static_cast<size_t>(1024), L.audioChunkBytes));
    const int64 chunks = (size - offset + chunk - 1) / chunk;
    const String ext = File(offer.name).getFileExtension().removeCharacters(".").toLowerCase().isNotEmpty()
                     ? File(offer.name).getFileExtension().removeCharacters(".").toLowerCase()
                     : f.getFileExtension().removeCharacters(".").toLowerCase();
    {
        using wire::jsonString;
        conn->enqueueAudio(wire::makeLine("{\"v\":1,\"type\":\"audioBegin\",\"id\":" + wire::jsonValue(idVar) + ",\"song\":" + jsonString(job.song)
            + ",\"name\":" + jsonString(offer.name) + ",\"ext\":" + jsonString(ext) + ",\"mime\":" + jsonString(mimeFor(ext))
            + ",\"size\":" + std::to_string(size) + ",\"sha256\":" + jsonString(sha) + ",\"channel\":\"stereo\",\"offset\":" + std::to_string(offset)
            + ",\"chunkBytes\":" + std::to_string(chunk) + ",\"chunks\":" + std::to_string(chunks) + "}"));
    }
    {
        const ScopedLock sl(st.lock);
        st.transfer.state = "sending";
        st.transfer.sent = offset;
        st.eventLocked("info", st.ub("sending " + offer.name + " (" + wire::megabytes(size) + ") to " + hostQ));
    }
    juce::FileInputStream in(f);
    if (! in.openedOk() || ! in.setPosition(offset)) {
        refuse("audio-read", "StruKture could not read the song's file: " + in.getStatus().getErrorMessage(), "", {});
        return;
    }
    juce::HeapBlock<char> buf(static_cast<size_t>(chunk));
    int64 pos = offset;
    int64 seqNo = 0;
    const double started = st.mono();
    while (pos < size) {
        if (stopNow()) { abortWith(cancelCode(), pos); return; }
        if (conn->queuedAudio() >= L.audioQueueRoom) { juce::Thread::sleep(2); continue; }
        const int n = static_cast<int>(juce::jmin(chunk, size - pos));
        if (in.read(buf.get(), n) != n) {
            conn->dropAudio();
            refuse("audio-read", "StruKture could not read the song's file: a read came back short", "", {});
            conn->enqueueAudio(wire::makeLine("{\"v\":1,\"type\":\"audioEnd\",\"id\":" + wire::jsonValue(idVar) + ",\"aborted\":true,\"reason\":\"read\"}"));
            return;
        }
        const auto data = juce::Base64::toBase64(buf.get(), static_cast<size_t>(n));
        std::string line = "{\"v\":1,\"type\":\"audioChunk\",\"id\":" + wire::jsonValue(idVar) + ",\"seq\":" + std::to_string(seqNo)
                         + ",\"offset\":" + std::to_string(pos) + ",\"bytes\":" + std::to_string(n) + ",\"data\":\"";
        line += data.toStdString();
        line += "\"}";
        conn->enqueueAudio(wire::makeLine(std::move(line)));
        pos += n;
        ++seqNo;
        { const ScopedLock sl(st.lock); st.transfer.sent = pos; }
        const double dueSec = static_cast<double>(pos - offset) / juce::jmax(1.0, L.audioRate);
        const double spent = st.mono() - started;
        if (dueSec > spent) juce::Thread::sleep(juce::jmax(1, static_cast<int>((dueSec - spent) * 1000.0)));
    }
    const double seconds = st.mono() - started;
    {
        const ScopedLock sl(st.lock);
        st.eventLocked("info", st.ub(hostQ + " has " + offer.name + " (" + wire::megabytes(size) + " in " + String(seconds, 1) + " s, sha256 " + sha.substring(0, 8) + T("\xe2\x80\xa6)")));
        st.transfer.state = "done";
        st.hasTransfer = false;
    }
    conn->enqueueAudio(wire::makeLine("{\"v\":1,\"type\":\"audioEnd\",\"id\":" + wire::jsonValue(idVar) + ",\"size\":" + std::to_string(size)
                                      + ",\"sha256\":" + wire::jsonString(sha) + ",\"seconds\":" + wire::fixed(seconds, 3, true).toStdString() + "}"));
}

} // namespace strukture::unreal
