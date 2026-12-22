// backup/BackupPeer.cpp - the peer service (see the header). [0.43.0]
//
// The rule of every socket user here (as UnrealBridgeServer.cpp and McpGateway.cpp): connected sockets are non-blocking
// and read only with net::recvSome after net::waitIo said readable; StreamingSocket::read(..., true) is never called.
//
// Locks: State::m guards every piece of peer state; a connection's qLock guards its outbound queue and its raw sends;
// effectsLock the effects queue. m is never held across a socket call, a file read or write, a JSON parse or a seam:
// the work that needs one is collected under m and done after it (`After`), and every gate transition, role change and
// inbox message is an effect - queued in the order it was decided, run by one draining thread at a time with no lock
// held (I9: the gate moves first, then the role, then the page hears it).
//
// Threads (runThreads): peer (Priority::high: UDP, heartbeats, beacons, the watch, the roles, the timers, the inbox),
// net (accept or dial, the handshake, the session's lines), files (hashing and paced sends), reaper (joins a stopped
// service, so stop() returns at once). With runThreads false the test drives all of it through pumpOnce(now).

#ifdef _WIN32
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <winsock2.h>
 #include <ws2tcpip.h>
 #include <mstcpip.h>
 #include <windows.h>
 #ifndef SIO_UDP_CONNRESET
  #define SIO_UDP_CONNRESET _WSAIOW(IOC_VENDOR, 12)
 #endif
#else
 #include <arpa/inet.h>
 #include <netinet/in.h>
 #include <sys/socket.h>
 #include <unistd.h>
#endif

#include "backup/BackupPeer.h"

#include "backup/BackupFiles.h"
#include "backup/BackupLiveness.h"
#include "backup/BackupWire.h"
#include "UnrealBridgeWire.h"
#include "net/FnThread.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <limits>
#include <map>
#include <mutex>
#include <random>
#include <set>
#include <thread>

namespace strukture::backup {

namespace uw = strukture::unreal::wire;
using juce::Array;
using juce::DynamicObject;
using juce::File;
using juce::String;
using juce::StringArray;
using juce::var;
using juce::int64;
using strukture::timecode::NetInterface;

namespace {
    var obj() { return var(new DynamicObject()); }
    void put(var& o, const char* key, const var& v) { if (auto* d = o.getDynamicObject()) d->setProperty(key, v); }
    bool isNum(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
    String str(const var& o, const char* key) { const auto v = o.getProperty(key, var()); return v.isString() ? v.toString() : String(); }
    double dbl(const var& o, const char* key, double fallback) { return wire::number(o.getProperty(key, var()), fallback); }
    int64 whole(const var& o, const char* key, int64 fallback) { const auto v = o.getProperty(key, var()); return isNum(v) ? static_cast<int64>(v) : fallback; }
    bool flag(const var& o, const char* key) { const auto v = o.getProperty(key, var()); return (v.isBool() || isNum(v)) && static_cast<bool>(v); }
    var ms(double milliseconds) { return std::isfinite(milliseconds) ? var(static_cast<int64>(std::llround(milliseconds))) : var(); }
    bool loopbackIp(const String& ip) { return ip.startsWith("127."); }
    var strings(const StringArray& a) { Array<var> out; for (const auto& s : a) out.add(s); return var(out); }
    std::string line(const var& v) { return wire::jsonOf(v); }
    String ipText(const std::array<uint8_t, 4>& ip) { return uw::ipv4Text(ip); }

    /** {"t":<t>, ...fields} as a line body */
    var msgOf(const char* t) { auto o = obj(); put(o, "t", t); return o; }

    /** one effect, run after m is released, in the order decided */
    struct Effect {
        enum class Kind { hold, release, endTail, backupOn, zeroFrames, role, inbox };
        Kind kind = Kind::inbox;
        bool tail = false, on = false;
        StandbyAudio audio = StandbyAudio::silent;
        double at = 0.0;
        RoleChange change;
        String json;
    };

    /** one line waiting to go: mac lines get the session's sid, s and MAC tail as they go; a stamp line (timeReply) its
     *  txMono */
    struct Item { std::string body; bool mac = true; bool stamp = false; };

    String hostPortText(const String& host, int port) { return host + ":" + String(port); }

    using net::FnThread;

    /** [49] whether another socket holds the UDP port: JUCE's DatagramSocket binds with SO_REUSEADDR, which Windows lets
     *  share a port another program holds (the unicast heartbeats would reach only one of the two). An exclusive test
     *  bind tells; a probe that cannot run says free and the real bind decides. */
    bool udpPortFree(int port) {
       #ifdef _WIN32
        const SOCKET s = ::socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
        if (s == INVALID_SOCKET) return true;
        BOOL exclusive = TRUE;
        ::setsockopt(s, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char*>(&exclusive), sizeof(exclusive));
        sockaddr_in a {};
        a.sin_family = AF_INET;
        a.sin_port = htons(static_cast<u_short>(port));
        a.sin_addr.s_addr = htonl(INADDR_ANY);
        const bool ok = ::bind(s, reinterpret_cast<const sockaddr*>(&a), sizeof(a)) == 0;
        ::closesocket(s);
        return ok;
       #else
        const int s = ::socket(AF_INET, SOCK_DGRAM, 0);
        if (s < 0) return true;
        sockaddr_in a {};
        a.sin_family = AF_INET;
        a.sin_port = htons(static_cast<uint16_t>(port));
        a.sin_addr.s_addr = htonl(INADDR_ANY);
        const bool ok = ::bind(s, reinterpret_cast<const sockaddr*>(&a), sizeof(a)) == 0;   // no reuse option: a held port refuses
        ::close(s);
        return ok;
       #endif
    }

    /** a datagram socket's ICMP errors never turn a read into an error (WSAECONNRESET) */
    void quietIcmp(juce::DatagramSocket& u) {
       #ifdef _WIN32
        BOOL reportReset = FALSE;
        DWORD got = 0;
        WSAIoctl(static_cast<SOCKET>(u.getRawSocketHandle()), SIO_UDP_CONNRESET, &reportReset, sizeof(reportReset), nullptr, 0, &got, nullptr, nullptr);
       #else
        juce::ignoreUnused(u);
       #endif
    }
} // namespace

// ---- a TCP connection (the handshake, then the session) ---------------------------------------------------------------

struct Conn {
    enum class Stage { hello, proof, challenge, welcome, up };   // server: hello -> proof -> up; client: challenge -> welcome -> up
    std::unique_ptr<juce::StreamingSocket> socket;
    int fd = -1;
    String address, via;                       // the other end's IPv4, this computer's
    bool client = false;
    Stage stage = Stage::hello;
    double openedAt = 0.0, stageAt = 0.0;
    net::LineSplitter splitter { 65536, 32 };
    // the handshake (m)
    String peerId, peerHost, nonce, clientNonce, serverPeer;
    var hello;
    double t0 = 0.0;
    bool closing = false;
    double closeAt = 0.0;
    int64 sIn = 0;
    std::atomic<bool> dead { false };

    // the send side (qLock)
    std::mutex qLock;
    std::string key;
    String session;
    int64 sOut = 0;
    std::deque<Item> lanes[4];                 // 0 time, 1 control, 2 the ordered part stream, 3 files
    std::unique_ptr<Item> slotLive, slotReady; // latest wins
    std::string cur;
    size_t curOff = 0, bytes = 0, streamBytes = 0;

    ~Conn() { if (socket != nullptr) socket->close(); }

    /** lane 0 time, 1 control, 2 stream, 3 files; -1 the live slot, -2 the ready slot */
    void enqueue(int lane, Item it) {
        std::lock_guard<std::mutex> g(qLock);
        bytes += it.body.size();
        if (lane == -1 || lane == -2) {
            auto& slot = lane == -1 ? slotLive : slotReady;
            if (slot != nullptr) bytes -= juce::jmin(bytes, slot->body.size());
            slot = std::make_unique<Item>(std::move(it));
            return;
        }
        if (lane == 2) streamBytes += it.body.size();
        lanes[juce::jlimit(0, 3, lane)].push_back(std::move(it));
    }
    size_t queued() { std::lock_guard<std::mutex> g(qLock); return bytes + cur.size() - curOff; }
    /** the ordered part stream not yet handed to the socket (lane 2) */
    size_t queuedStream() { std::lock_guard<std::mutex> g(qLock); return streamBytes; }
    size_t queuedFiles() { std::lock_guard<std::mutex> g(qLock); size_t n = 0; for (const auto& i : lanes[3]) n += i.body.size(); return n; }
    bool hasQueued() { std::lock_guard<std::mutex> g(qLock); return curOff < cur.size() || slotLive || slotReady || ! lanes[0].empty() || ! lanes[1].empty() || ! lanes[2].empty() || ! lanes[3].empty(); }

    /** sends what the socket takes now; false once the connection is dead */
    bool flush(double now) {
        std::lock_guard<std::mutex> g(qLock);
        if (dead.load() || fd < 0) return false;
        for (;;) {
            if (curOff >= cur.size()) {
                std::unique_ptr<Item> next;
                if (! lanes[0].empty()) { next = std::make_unique<Item>(std::move(lanes[0].front())); lanes[0].pop_front(); }
                else if (! lanes[1].empty()) { next = std::make_unique<Item>(std::move(lanes[1].front())); lanes[1].pop_front(); }
                else if (slotLive != nullptr) next = std::move(slotLive);
                else if (slotReady != nullptr) next = std::move(slotReady);
                else if (! lanes[2].empty()) {
                    next = std::make_unique<Item>(std::move(lanes[2].front()));
                    lanes[2].pop_front();
                    streamBytes -= juce::jmin(streamBytes, next->body.size());
                }
                else if (! lanes[3].empty()) { next = std::make_unique<Item>(std::move(lanes[3].front())); lanes[3].pop_front(); }
                if (next == nullptr) return true;
                bytes -= juce::jmin(bytes, next->body.size());
                std::string text = std::move(next->body);
                if (next->stamp && ! text.empty() && text.back() == '}') {
                    text.pop_back();
                    text += ",\"txMono\":" + uw::fixed(now, 6).toStdString() + "}";
                }
                if (next->mac && ! key.empty()) text = wire::seal(key, "tcp", wire::withSession(text, session, ++sOut));
                text += '\n';
                cur = std::move(text);
                curOff = 0;
            }
            const long r = net::sendSome(fd, cur.data() + curOff, cur.size() - curOff);
            if (r < 0) { dead = true; return false; }
            if (r == 0) return true;
            curOff += static_cast<size_t>(r);
        }
    }
    void close() {
        dead = true;
        if (socket != nullptr) socket->close();
    }
};

// ---- the state ----------------------------------------------------------------------------------------------------------

struct BackupPeer::State {
    State(BackupPeer& o, OutputGate& g, BackupConfig& c) : owner(o), gate(g), config(c) {}
    BackupPeer& owner;
    OutputGate& gate;
    BackupConfig& config;
    const Limits& L() const { return owner.limits; }
    PeerSeams& S() const { return owner.seams; }
    double mono() const { return owner.seams.monoClock ? owner.seams.monoClock() : monoNow(); }
    int64 wall() const { return owner.seams.wallClock ? owner.seams.wallClock() : juce::Time::currentTimeMillis(); }
    int64 wallAt(double monoT, double nowMono) const { return wall() - static_cast<int64>(std::llround((nowMono - monoT) * 1000.0)); }

    mutable std::mutex m;
    using After = std::vector<std::function<void()>>;

    // ---- this computer
    String appVersion = "0.43.0", appBuild, appHost;
    BackupFile file;                               // backup.json as this service last read or wrote it
    BackupFile loaded;                             // backup.json as it was at start: the boot rows read it
    String tokenNorm, tokenIdHex;
    bool corrupt = false;
    String lastExit = "first";

    // ---- the service
    bool running = false;
    std::atomic<bool> dead { false };
    std::atomic<int> roleNow { static_cast<int>(Role::off) };
    Role role = Role::off;
    int64 roleSinceWall = 0;
    bool hasRoleSince = false;
    int64 known = 0;                               // the highest epoch heard or held (I3)
    Cause lastCause = Cause::boot;
    double bootAt = -1.0;
    bool bootHeardLive = false, bootHeardBeaconLive = false, bootHeardOther = false;
    int64 bootHeardLiveEpoch = 0;
    String bootDecision;
    double listenUntil = -1.0;                     // [X19] the first switch-on listens for a MAIN's beacon until then
    bool heardMainBeacon = false;
    bool pageSending = false;                      // [6] the switch-on's word from the page: its music, MIDI or LTC sounds
    bool switchedOn = false;                       // [N-A] LIVE by a switch-on and the peer not heard yet: it claims no term
    int64 liveEpoch = 0;                           // [N-A] the epoch it went LIVE at: what its page hears while LIVE
    double startedAt = 0.0;

    // ---- sockets
    std::unique_ptr<juce::DatagramSocket> udp;
    std::map<String, std::unique_ptr<juce::DatagramSocket>> sendSocks;   // [9] udpLock: one per path adapter, bound to it
    std::mutex udpLock;
    int udpBound = 0, tcpBound = 0;
    bool socketsFailed = false;                    // [30] tried again every 5 s from the peer thread
    double socketsRetryAt = 0.0;
    struct Listen { std::unique_ptr<juce::StreamingSocket> socket; String address; };
    std::mutex listenLock;
    double rebindAt = 0.0;
    std::vector<Listen> listeners;                 // listenLock: the net thread accepts, start and stop change them
    std::vector<std::shared_ptr<Conn>> conns;      // m: every connection, pending and the session's
    std::shared_ptr<Conn> sess;                    // m: the authenticated one
    String listenError, listenCode;
    StringArray listening;
    std::vector<NetInterface> ifaces;
    double ifacesAt = -1.0e9, categoriesAt = -1.0e9;
    std::map<String, String> categoryByIp;         // path adapter IPv4 -> Windows' category
    std::map<String, String> categoryAtArm;
    std::map<String, double> publicSince;          // [21] adapter IPv4 -> when its category was first seen Public
    std::set<String> publicLogged;

    // ---- the session (the key outlives a dropped TCP connection: heartbeats go on until a new pairing)
    String sessionId;
    std::string sessionKey;
    bool sessionUp = false;
    double sessionAt = -1.0e9;
    int64 sessionWall = 0;
    int64 dgSeq = 0;
    wire::ReplayWindow window { 128 };
    double nextTimePing = 0.0;
    std::deque<std::pair<double, double>> clockSamples;   // (rtt, offset) s
    double clockOffset = 0.0, rttMs = -1.0;        // peer mono - this mono (s)
    bool clockKnown = false;
    int dialAttempt = 0;
    double nextDialAt = 0.0;
    String dialing;
    String addrSent;                               // [4] the adapters this computer last told the session it has
    struct Failures { std::vector<double> at; double lockedUntil = -1.0; };
    std::map<String, Failures> lockouts;

    // ---- the peer
    String peerId, peerHostName, peerTcpAddress;
    Designation peerDes = Designation::main;
    bool peerDesKnown = false;
    Versions peerVers;
    bool peerVersKnown = false;
    int peerTcp = 0, peerUdp = 0;
    std::vector<std::pair<String, int>> peerAddr;
    StringArray peerAddresses;
    double peerHeardAt = -1.0e9, lastTcpAt = -1.0e9, lastLiveAt = -1.0e9, peerUnknownSessionAt = -1.0e9;
    wire::Heartbeat hb;
    bool haveHb = false;
    double hbRxAt = -1.0e9;
    bool peerWasLive = false, peerOff = false, byeSeen = false;
    String peerShowSeen;
    int64 peerRevSeen = -1;
    double peerRevChangedAt = -1.0e9;
    var peerReady;                                 // on the LIVE computer: what the STANDBY reported
    bool peerArmed = false, peerArmedWritten = false;
    double peerArmedWrittenAt = -1.0e9;
    Compat compat = Compat::unknown;
    String compatWhy, lastCompatEvent;
    std::set<int64> staleLogged;
    String lastPeerSig;

    // ---- paths
    /** since: when it was planned; probeAt: [N-E] the next heartbeat of an unused one */
    struct Path { String local, name, adapterId, peer; double lastRx = -1.0e9, lastTx = -1.0e9, since = 0.0, probeAt = 0.0; };
    std::map<String, Path> paths;                  // by this computer's IPv4 on the path
    std::map<String, std::pair<String, double>> pathSeen;   // adapter IPv4 -> (name, the last time it carried a path)

    // ---- beacons heard
    struct Heard { wire::Beacon b; String from; double at = -1.0e9; };
    std::map<String, Heard> beacons;               // by peer id
    std::set<String> foundLogged, tokenDiffLogged;
    double nextBeaconAt = 0.0;
    int64 beaconSeq = 0;
    std::mt19937 rng { 0x5eed };

    // ---- the watch (STANDBY)
    WatchMemory wm;
    WatchResult wr;
    double stallFloor = -1.0e9, lastPass = -1.0;
    int selfStalls = 0;
    ArmClock arm;
    bool inSync = false, inSyncLogged = false, selfHealthy = true;
    double pushRunSince = -1.0;
    Veto veto = Veto::none;
    Watch postedWatch = Watch::none;
    String postedWatchSig;
    double postedWatchAt = -1.0e9, beatAt = -1.0e9;
    bool quietLogged = false, notTakingLogged = false;
    double nextHbAt = 0.0;
    bool hbNow = false;

    // ---- the witnesses and the show adapters (1.4.10, 1.4.11)
    WitnessReading witness;
    double witnessAt = -1.0e9;
    std::vector<WitnessSource> heard;
    String artnetTc;
    struct ShowAdapter { String key, name, ip; };
    std::vector<ShowAdapter> showAdapters;
    int sn = -1;

    // ---- the handover (1.4.15)
    struct Handover {
        bool active = false, promote = false, acked = false, demoted = false, reclaim = false;
        int64 e = 0;
        double at = 0.0, sentAt = 0.0, demotedAt = 0.0;
        String fireSong;
        double fireSec = 0.0;
    } ho;
    double tailEndAt = -1.0;
    var lastTakeover, lastReclaim;
    String lastTakeoverCause;

    // ---- the page (1.6.2)
    PageVersions page;
    String home;
    String showId, showName, showPath;
    int64 showRev = 0;
    double lastPushRx = -1.0e9, pageMono = 0.0, pageHz = 0.0, bzs = 0.0;
    String bz;
    bool pl = false, strm = false, hid = false, hasPush = false;
    var tp;
    int64 lv = 0, midiHeld = 0;
    var ready;                                     // the STANDBY page's readiness
    std::string liveBody;                          // the LIVE page's latest live state, as a line body

    // ---- the copy: LIVE side
    struct Kept { String hash; std::string text; int64 rev = 0; };
    std::map<String, Kept> kept;
    String pubShow;
    int64 pubRev = 0;
    var pubTable;
    double tableSentAt = -1.0e9;
    struct Chunked { String hash; int n = 0, next = 0; std::string text; };
    std::map<String, Chunked> chunked;
    struct Queued { String key; bool full = false; };   // key "": the table, after the parts queued before it
    std::deque<Queued> partQueue;                  // [42] the part stream, handed to the session a few MiB at a time
    // the copy: STANDBY side
    struct Inbound { String hash, show; int64 rev = 0; int n = 0, got = 0; bool full = false; std::string text; };
    std::map<String, Inbound> inbound;
    struct Served { File file; String hash; };
    std::map<String, Served> servedParts;          // key -> the part file the page reads
    std::map<String, String> applied;              // key -> hash applied (this STANDBY's page)
    std::map<String, String> peerApplied;          // key -> hash the STANDBY applied (the LIVE side)
    int64 appliedRev = 0, partCounter = 0;
    String tableShow;
    int64 tableRev = 0;
    var table;
    double lastPartAt = -1.0e9;

    // ---- files: LIVE side
    struct Offer { String songId, sha, kind, rel, path, title, channel, sha256; int64 size = 0; bool hashed = false, failed = false; };
    std::vector<Offer> offers;
    String offerShow;
    bool offersChanged = false;
    std::string manifestBody;
    files::HashCache hashCache;
    String hashCacheFor;
    struct SendJob { String id, songId, rel, sha256, path; int64 size = 0; };
    std::deque<SendJob> sendJobs;
    struct Sending { SendJob job; std::unique_ptr<juce::FileInputStream> in; files::Pacer pacer; int64 i = 0; };
    std::unique_ptr<Sending> sending;              // the files thread's only
    String sendingRel;
    // files: STANDBY side
    struct Fetch { String id, songId, kind, rel, sha256, dst; int64 size = 0; };
    std::deque<Fetch> fetchQueue;
    std::unique_ptr<Fetch> fetching;
    bool fetchChecked = false, fetchAsked = false;
    double fetchHeardAt = 0.0;                     // asked for, or its last bytes
    int64 fetchBytes = 0;
    int64 fetchCounter = 0;
    Array<var> filesDone, filesFailed;
    int64 doneFiles = 0, totalFiles = 0, rateBytes = 0;
    double rateSince = 0.0;
    String filesLastError;
    std::mutex inLock;                             // the incoming file (net thread writes, files thread starts it)
    files::Incoming incoming;
    String incomingId;
    std::string incomingSha;

    // ---- events, counters
    std::deque<var> events;
    int64 eventSeq = 0, eventsDropped = 0;
    int64 rejMac = 0, rejReplay = 0, rejSession = 0, rejSize = 0, rejJson = 0, rejUnlogged = 0;
    double rejLoggedAt = -1.0e9;
    String rejWhy;

    // ---- effects
    std::mutex effectsLock, drainLock;
    std::deque<Effect> effects;

    // ---- threads
    std::atomic<bool> exitThreads { false };
    std::mutex threadsLock;
    std::unique_ptr<FnThread> peerT, netT, filesT;
    std::thread reaper;
    juce::WaitableEvent peerWake;
    std::atomic<int64> bytesIn { 0 };
    double rateBps = 0.0;

    // ================================================================================================================
    Designation self() const { return file.designation; }
    bool isPeerAddress(const String& ip) const { return peerAddresses.contains(ip); }
    String peerHostOr(const String& fallback) const { return peerHostName.isNotEmpty() ? peerHostName : fallback; }
    String wireRole() const { return toString(role); }
    bool peerLiveNow(double now) const { return haveHb && hb.r == "live" && hb.e >= known && (now - lastLiveAt) * 1000.0 < L().lateMs; }
    /** [N-A] the epoch the page hears: a LIVE computer's is the one it went LIVE at - a newer one it learns while LIVE
     *  (from a computer that stood by for it) is the wire's alone, so no epoch-only change ever reaches a LIVE page */
    int64 pageEpoch() const { return role == Role::live ? liveEpoch : known; }

    // ---- effects and events (m held or not: they only queue) ----------------------------------------------------------
    void fx(Effect e) { std::lock_guard<std::mutex> g(effectsLock); effects.push_back(std::move(e)); }
    void inboxMsg(const var& msg) { Effect e; e.kind = Effect::Kind::inbox; e.json = String(line(msg)); fx(std::move(e)); }
    void drain() {
        for (;;) {
            {
                std::unique_lock<std::mutex> dl(drainLock, std::try_to_lock);
                if (! dl.owns_lock()) return;
                for (;;) {
                    Effect e;
                    {
                        std::lock_guard<std::mutex> g(effectsLock);
                        if (effects.empty()) break;
                        e = std::move(effects.front());
                        effects.pop_front();
                    }
                    run(e);
                }
            }
            std::lock_guard<std::mutex> g(effectsLock);
            if (effects.empty()) return;
        }
    }
    void run(const Effect& e) {
        switch (e.kind) {
            case Effect::Kind::hold: gate.hold(e.at, e.tail); break;
            case Effect::Kind::release: gate.release(e.at); break;
            case Effect::Kind::endTail: gate.endDmxTail(); break;
            case Effect::Kind::backupOn: gate.setBackupOn(e.on, e.audio); break;
            case Effect::Kind::zeroFrames: if (S().dmxZeroFrames) S().dmxZeroFrames(); break;
            case Effect::Kind::role: if (S().onRole) S().onRole(e.change); break;
            case Effect::Kind::inbox: if (S().inbox) S().inbox(e.json); break;
        }
    }

    /** one native event: the peer's own ring (status, tests) and the inbox (the page's LOG line, backupLog.ts) */
    void event(const char* code, const char* level, std::initializer_list<std::pair<const char*, var>> fields = {}) {
        auto o = obj();
        put(o, "kind", "event");
        put(o, "code", code);
        put(o, "level", level);
        for (const auto& f : fields) {
            jassert (String(f.first) != "code" && String(f.first) != "level" && String(f.first) != "kind");   // a field never renames the event
            if (! o.hasProperty(f.first)) put(o, f.first, f.second);
        }
        inboxMsg(o);
        auto ring = obj();
        put(ring, "seq", ++eventSeq);
        put(ring, "atWallMs", wall());
        put(ring, "level", level);
        put(ring, "code", code);
        for (const auto& f : fields) if (! ring.hasProperty(f.first)) put(ring, f.first, f.second);
        events.push_back(ring);
        while (static_cast<int>(events.size()) > juce::jmax(1, L().eventRing)) { events.pop_front(); ++eventsDropped; }
    }

    // ---- backup.json --------------------------------------------------------------------------------------------------
    void persist(const std::function<void(BackupFile&)>& edit) {
        config.update([&](BackupFile& f) { edit(f); });
        file = config.get();
    }
    void setKnown(int64 e) {
        if (e <= known) return;
        known = e;
        persist([e](BackupFile& f) { f.epoch = juce::jmax(f.epoch, e); });
    }

    // ---- the role -----------------------------------------------------------------------------------------------------
    RoleChange change(Role to, Role from, int64 e, Cause cause, double now) const {
        RoleChange c;
        c.role = to; c.from = from; c.epoch = e; c.cause = cause; c.atMono = now;
        c.peerHost = sessionUp || peerWasLive ? peerHostName : String();
        c.peerDesignation = peerDesKnown ? peerDes : (self() == Designation::main ? Designation::backup : Designation::main);
        return c;
    }
    void setRole(Role r, Cause cause) {
        role = r;
        roleNow = static_cast<int>(r);
        roleSinceWall = wall();
        hasRoleSince = true;
        lastCause = cause;
        switchedOn = false;                        // enableNow sets it again after a switch-on to LIVE
        liveEpoch = known;
    }
    void sendRoleLine(Cause cause) {
        if (sess == nullptr || ! sessionUp) return;
        auto msg = msgOf("role");
        put(msg, "e", known);
        put(msg, "r", wireRole());
        put(msg, "cause", toString(cause));
        if (switchedOn) put(msg, "so", true);
        sess->enqueue(1, { line(msg) });
    }

    /** [N-A] this computer went LIVE by a switch-on and claims no term (its stored epoch is no claim: an unheard claimant
     *  always loses). The peer's first authenticated word settles who runs the show: a LIVE peer does, and this computer
     *  stands down at once - unless that peer was switched on LIVE too, when the designated MAIN stays LIVE ([27]=[48]).
     *  A peer that is not LIVE: this computer is the show, and from now on claims its term like any LIVE computer. m held */
    void meetPeer(bool peerLive, bool peerSwitchedOn, int64 e, double now) {
        if (role != Role::live || ! switchedOn) return;
        switchedOn = false;
        if (peerLive && (! peerSwitchedOn || self() == Designation::backup)) demote(Cause::enable, e, now, false, false);
    }

    /** I9 native-first: the gate opens, then the role changes (the page's promote steps) */
    void goLive(int64 e, Cause cause, double now, bool forced, const String& fireSong = {}, double fireSec = 0.0) {
        const Role from = role;
        setKnown(e);
        setRole(Role::live, cause);
        persist([](BackupFile& f) { f.lastRole = Role::live; });
        Effect rel; rel.kind = Effect::Kind::release; rel.at = now; fx(rel);
        auto c = change(Role::live, from, known, cause, now);
        c.forced = forced; c.fireFloorSong = fireSong; c.fireFloorSec = fireSec;
        Effect rc; rc.kind = Effect::Kind::role; rc.change = c; fx(rc);
        sendRoleLine(cause);
        hbNow = true;
        wm = WatchMemory {};
        wr = WatchResult {};
        tailEndAt = -1.0;                          // the release ended any DMX tail
        showAdapters.clear();                      // remembered for this LIVE term (1.4.11)
        sn = -1;
    }

    /** native-first: every path held at once (a scheduled handover keeps DMX 11 s, D9), the zero frame when there is no
     *  tail, then the role */
    void demote(Cause cause, int64 e, double now, bool tail, bool forced) {
        const Role from = role;
        setKnown(e);
        setRole(Role::standby, cause);
        // [S3] a stand-down in the term backup.json says this computer ran the show in: it no longer runs it there, so a
        // lone start at that term is not this computer's to go LIVE in (the other computer may run it)
        const bool clearLive = file.liveEpoch != 0 && file.liveEpoch == known;
        persist([clearLive](BackupFile& f) { f.lastRole = Role::standby; if (clearLive) f.liveEpoch = 0; });
        Effect h; h.kind = Effect::Kind::hold; h.at = now; h.tail = tail; fx(h);
        if (! tail) { Effect z; z.kind = Effect::Kind::zeroFrames; fx(z); tailEndAt = -1.0; }
        else { tailEndAt = now + L().dmxTailMs / 1000.0; event("dmx-tail", "info", { { "seconds", L().dmxTailMs / 1000.0 } }); }
        auto c = change(Role::standby, from, known, cause, now);
        c.dmxTail = tail; c.forced = forced;
        Effect rc; rc.kind = Effect::Kind::role; rc.change = c; fx(rc);
        sendRoleLine(cause);
        hbNow = true;
        wm = WatchMemory {};
        wr = WatchResult {};
        arm.disarm("never-live");
        peerWasLive = true;
        lastLiveAt = now;
        // one line a demotion: two LIVE at one term; a hand-over says handover-done when the new LIVE computer is heard;
        // anything else is the peer's newer term (fenced, or its forced TAKE OVER); [N-A] a switch-on that met the show
        // stands by for it
        if (cause == Cause::twoLive) event("two-live", "warn", { { "epoch", known }, { "host", peerHostName } });
        else if (cause == Cause::enable) event("standby", "info", { { "host", peerHostName } });
        else if (cause != Cause::handover)
            event("taken-over", "warn", { { "cause", toString(cause) }, { "byHost", peerHostName }, { "epoch", known }, { "atWallMs", wall() } });
    }

    /** boot / ambiguous -> STANDBY: held already (a first switch-on that listened had its gate open: hold it) */
    void becomeStandby(Cause cause, double now) {
        const Role from = role;
        setRole(Role::standby, cause);
        persist([](BackupFile& f) { f.lastRole = Role::standby; });
        if (! gate.held()) { Effect h; h.kind = Effect::Kind::hold; h.at = now; fx(h); }
        Effect rc; rc.kind = Effect::Kind::role; rc.change = change(Role::standby, from, known, cause, now); fx(rc);
        sendRoleLine(cause);
        hbNow = true;
        wm = WatchMemory {};
        if (peerWasLive || peerLiveNow(now)) event("standby", "info", { { "host", peerHostName } });
    }

    void becomeAmbiguous(const String& why, double now) {
        const Role from = role;
        setRole(Role::ambiguous, Cause::boot);
        persist([](BackupFile& f) { f.lastRole = Role::ambiguous; });
        if (! gate.held()) { Effect h; h.kind = Effect::Kind::hold; h.at = now; fx(h); }
        Effect rc; rc.kind = Effect::Kind::role; rc.change = change(Role::ambiguous, from, known, Cause::boot, now); fx(rc);
        sendRoleLine(Cause::boot);
        event("boot-ambiguous", "warn", { { "why", why.fromFirstOccurrenceOf(": ", false, false) } });
    }

    /** the STANDBY takes the show (1.4.13): a new term, the gate open, the takeover line, the event */
    void takeover(Cause cause, double quietMs, double now, bool forced) {
        const int64 e = nextEpoch(known, self());
        goLive(e, cause, now, forced);
        if (sess != nullptr && sessionUp) {
            auto msg = msgOf("takeover");
            put(msg, "e", e);
            put(msg, "cause", toString(cause));
            sess->enqueue(1, { line(msg) });
        }
        lastTakeover = obj();
        put(lastTakeover, "atWallMs", wall());
        put(lastTakeover, "cause", toString(cause));
        put(lastTakeover, "fromHost", peerHostName);
        put(lastTakeover, "epoch", e);
        lastTakeoverCause = toString(cause);
        event("took-over", "warn", { { "cause", toString(cause) }, { "from", toString(peerDesKnown ? peerDes : Designation::main) },
                                     { "fromHost", peerHostName }, { "quietMs", ms(quietMs) }, { "epoch", e }, { "atWallMs", wall() },
                                     { "designation", toString(self()) } });
        const auto current = ready.getProperty("current", var());
        if (ready.isObject() && current.isObject() && ! flag(current, "ready"))
            event("took-over-not-ready", "warn", { { "songId", current.getProperty("songId", var()) } });
    }

    /** Y, demoted at a hand-over's T: the new LIVE computer never came (its fallback, step 7) or the hand-over was called
     *  off after T ([25]=[44]) - this computer takes the show back at once on a new term */
    void takeBack(double now) {
        const auto h = ho;
        ho = Handover {};
        goLive(nextEpoch(juce::jmax(known, h.e), self()), Cause::handoverFailed, now, false);
        event("handover-fallback", "warn", { { "host", peerHostName }, { "epoch", known } });
        auto msg = obj();
        put(msg, "kind", "handover"); put(msg, "phase", "aborted"); put(msg, "side", "demote"); put(msg, "atMono", h.at); put(msg, "epoch", h.e);
        inboxMsg(msg);
    }

    // ---- this computer's addresses (the hello, the beacon, the `addr` line) ---------------------------------------------
    /** [[ip, prefix], ...] of the path adapters: where the peer may send heartbeats */
    Array<var> addrList() const {
        Array<var> out;
        for (const auto& a : pathAdapters()) out.add(Array<var> { ipText(a.ip), a.prefixLength });
        return out;
    }
    /** [32] every IPv4 of this computer: its traffic from any of them is this computer's, never an independent witness */
    Array<var> allList() const {
        Array<var> out;
        for (const auto& n : ifaces) if (! n.loopback) out.addIfNotAlreadyThere(ipText(n.ip));
        return out;
    }
    /** the peer's addresses from its hello, welcome or `addr` line: its path addresses, and every address that is its own */
    void readAddrs(const var& msg) {
        if (const auto* list = msg.getProperty("addr", var()).getArray()) {
            peerAddr.clear();
            for (const auto& a : *list)
                if (const auto* pair = a.getArray(); pair != nullptr && pair->size() >= 2) {
                    std::array<uint8_t, 4> ip {};
                    if (uw::parseIpv4((*pair)[0].toString(), ip)) peerAddr.emplace_back((*pair)[0].toString(), static_cast<int>((*pair)[1]));
                }
        }
        for (const auto& a : peerAddr) peerAddresses.addIfNotAlreadyThere(a.first);
        if (const auto* list = msg.getProperty("all", var()).getArray())
            for (int i = 0; i < list->size() && i < 16; ++i) {
                std::array<uint8_t, 4> ip {};
                if (uw::parseIpv4((*list)[i].toString(), ip)) peerAddresses.addIfNotAlreadyThere((*list)[i].toString());
            }
    }

    // ---- [42] the part stream, paced: a big show is handed to the session a few MiB at a time ----------------------------
    void queueParts(const std::vector<String>& keys, bool full) {
        for (const auto& key : keys) {
            const auto it = std::find_if(partQueue.begin(), partQueue.end(), [&](const Queued& q) { return q.key == key; });
            if (it != partQueue.end()) it->full = it->full || full;   // queued already: it goes once, as it is then
            else partQueue.push_back({ key, full });
        }
        pumpParts();
    }
    /** the table after every part queued before it (one table waits at most) */
    void queueTable() {
        partQueue.erase(std::remove_if(partQueue.begin(), partQueue.end(), [](const Queued& q) { return q.key.isEmpty(); }), partQueue.end());
        partQueue.push_back({});
        pumpParts();
    }
    void pumpParts() {
        if (sess == nullptr || ! sessionUp) return;
        while (! partQueue.empty() && sess->queuedStream() < L().streamLowWater) {
            const auto q = partQueue.front();
            partQueue.pop_front();
            if (q.key.isNotEmpty()) { sendParts({ q.key }, q.full); continue; }
            auto tb = msgOf("table"); put(tb, "show", pubShow); put(tb, "rev", pubRev); put(tb, "hashes", pubTable);
            sess->enqueue(2, { line(tb) });
            tableSentAt = mono();
        }
    }

    // ---- versions -----------------------------------------------------------------------------------------------------
    Versions myVersions() const { Versions v; v.ver = appVersion; v.build = appBuild; v.page = page; return v; }
    void recomputeCompat() {
        if (! peerVersKnown) { compat = Compat::unknown; compatWhy.clear(); return; }
        const auto c = wire::compare(myVersions(), peerVers);
        compat = c.compat;
        compatWhy = c.why;
        const String sig = String(toString(compat)) + "|" + compatWhy + "|" + peerVers.ver + "|" + peerVers.build;
        if (sig == lastCompatEvent) return;
        lastCompatEvent = sig;
        if (compat != Compat::refused && compat != Compat::warn) return;
        const bool refused = compat == Compat::refused;
        event(refused ? "compat-refused" : "compat-warn", refused ? "warn" : "info",
              { { "why", compatWhy }, { "host", peerHostName }, { "version", peerVers.ver }, { "build", peerVers.build },
                { "sch", peerVers.page.known ? var(peerVers.page.sch) : var() }, { "mine", appVersion }, { "mineBuild", appBuild },
                { "mineSch", page.known ? var(page.sch) : var() } });
        if (refused) disarm("versions");
    }

    /** armed no more (the event when it was armed), the clock starts over */
    void disarm(const String& why) {
        if (arm.armed()) event("disarmed", "info", { { "why", why } });
        arm.disarm(why);
    }

    /** a refusal's LOG line: once per address and code in 10 minutes (a computer that keeps trying is said once) */
    std::map<String, double> refusalSaid;
    bool sayRefusal(const String& address, const String& code, double now) {
        const String k = address + "|" + code;
        const auto it = refusalSaid.find(k);
        if (it != refusalSaid.end() && now - it->second < 600.0) return false;
        refusalSaid[k] = now;
        return true;
    }

    /** [N-D] the listen state (`listenCode` "" = listening): its LOG line once each time it changes - failed, listening,
     *  failed again - never at every 5 s retry of a port that is still taken. m held */
    void setListen(const String& code, const String& error) {
        if (code == listenCode && error == listenError) return;
        listenCode = code;
        listenError = error;
        if (code.isNotEmpty()) event("listen-failed", "warn", { { "reason", error }, { "listenCode", code } });
    }

    /** a rejected datagram or line: counted always, one event a minute at most (never one a packet) */
    void noteReject(const char* why, double now) {
        ++rejUnlogged;
        rejWhy = why;
        if ((now - rejLoggedAt) * 1000.0 < 60000.0) return;
        rejLoggedAt = now;
        event("rejected", "warn", { { "n", rejUnlogged }, { "why", rejWhy } });
        rejUnlogged = 0;
    }

    // ---- the inbox `peer` message (on change) ---------------------------------------------------------------------------
    void postPeer(double now) {
        const bool heardNow = (now - std::max(peerHeardAt, lastTcpAt)) * 1000.0 < L().quietMs;   // [58] never a silent session
        const String sig = String(heardNow ? "1" : "0") + "|" + toString(peerDes) + "|" + peerHostName + "|" + toString(compat) + "|"
                         + (haveHb ? hb.r : String()) + "|" + String(haveHb ? hb.e : 0) + "|" + peerVers.ver + "|" + peerVers.build;
        if (sig == lastPeerSig) return;
        lastPeerSig = sig;
        auto msg = obj();
        put(msg, "kind", "peer");
        put(msg, "heard", heardNow);
        put(msg, "designation", peerDesKnown ? String(toString(peerDes)) : String());
        put(msg, "host", peerHostName);
        put(msg, "versions", wire::versionsVar(peerVers));
        put(msg, "compat", toString(compat));
        put(msg, "role", haveHb ? hb.r : String());
        put(msg, "epoch", haveHb ? hb.e : static_cast<int64>(0));
        inboxMsg(msg);
    }

    // ---- paths ----------------------------------------------------------------------------------------------------------
    std::vector<NetInterface> pathAdapters() const {
        std::vector<NetInterface> out;
        for (const auto& n : ifaces) {
            if (n.loopback) continue;
            const String ip = ipText(n.ip);
            if (file.iface == "all") out.push_back(n);
            else if (file.iface == "wired" || file.iface.isEmpty()) { if (n.kind == "ethernet") out.push_back(n); }
            else if (ip == file.iface || (file.ifaceName.isNotEmpty() && n.name == file.ifaceName)) out.push_back(n);
        }
        return out;
    }
    /** [4] the peer's addresses as it last said them (hello, welcome, `addr`) and the session's TCP address; [9] every
     *  adapter in each one's subnet; [16] a routed TCP address the system's way */
    void computePaths(double now) {
        std::map<String, Path> next;
        StringArray addrs;
        for (const auto& a : peerAddr) addrs.addIfNotAlreadyThere(a.first);
        for (const auto& plan : planPaths(pathAdapters(), addrs, peerTcpAddress)) {
            Path path;
            path.local = plan.local; path.name = plan.name; path.adapterId = plan.adapterId; path.peer = plan.peer;
            next[pathKey(plan.local, plan.peer)] = path;
        }
        for (auto& [k, p] : next) {
            const auto it = paths.find(k);
            if (it != paths.end()) { p.lastRx = it->second.lastRx; p.lastTx = it->second.lastTx; p.since = it->second.since; p.probeAt = it->second.probeAt; }
            else p.since = now;
            if (p.local.isNotEmpty()) pathSeen[p.local] = { p.name, now };
        }
        paths = std::move(next);
    }
    static String pathKey(const String& local, const String& peer) { return local + ">" + peer; }
    /** [R3-N2] a Public adapter that passes no heartbeat (the publicBlocking rule): a path runs from it, and none from it
     *  delivered since Windows called the adapter Public ([21]: one that did blocks nothing - a firewall rule allows public
     *  networks) in the 10 s each has had since it was planned or the adapter went Public (never at a pairing or a flip) */
    bool publicBlocks(const String& local, double now) const {
        const auto c = categoryByIp.find(local);
        const auto since = publicSince.find(local);
        if (c == categoryByIp.end() || c->second != "public" || since == publicSince.end()) return false;
        bool any = false;
        for (const auto& [k, p] : paths) {
            if (p.local != local) continue;
            if (p.lastRx > since->second || (now - std::max(p.since, since->second)) * 1000.0 < L().pathUnusedMs) return false;
            any = true;
        }
        return any;
    }
    /** [N-E] a path that never delivered in the 10 s after it was planned (a cross pair of two link-local networks): it
     *  is never shown and carries one heartbeat every 30 s - one that delivers makes it a path like any other. [R3-N2] Not
     *  one from a Public adapter that passes nothing: that is the firewall's, shown QUIET so the Public warning names it */
    bool unusedPath(const Path& p, double now) const {
        return p.lastRx < 0.0 && (now - p.since) * 1000.0 >= L().pathUnusedMs && ! publicBlocks(p.local, now);
    }
    /** a path from this adapter (its IPv4), or nullptr */
    const Path* pathFrom(const String& local) const {
        for (const auto& [k, p] : paths) if (p.local == local) return &p;
        return nullptr;
    }

    // ---- the rest is below the class -----------------------------------------------------------------------------------
    void stepPeer(double now);
    void stepNet(double now, bool threaded);
    void stepFiles(double now);
    void drainUdp(double now);
    void handleDatagram(const std::string& bytes, const String& from, double now);
    void onHeartbeat(const wire::Heartbeat& h, const String& from, double now);
    void onBye(const String& reason, int64 e, bool wasLive, double now);
    void onBeacon(const wire::Beacon& b, const String& from, double now);
    void sendDatagrams(const std::vector<std::tuple<String, int, String, std::string, const char*>>& out);
    void connIo(const std::shared_ptr<Conn>& c, double now);
    void handleLine(const std::shared_ptr<Conn>& c, const std::string& text, double now);
    void onServerLine(const std::shared_ptr<Conn>& c, const var& msg, double now, After& after);
    void onClientLine(const std::shared_ptr<Conn>& c, const var& msg, double now, After& after);
    void onSessionLine(const std::shared_ptr<Conn>& c, const var& msg, const std::string& text, double now, After& after);
    void sessionUpNow(const std::shared_ptr<Conn>& c, const String& session, const std::string& key, const var& peerMsg, double now);
    void connClosed(const std::shared_ptr<Conn>& c, double now);
    void refuse(const std::shared_ptr<Conn>& c, const String& code, const String& message, int retryAfterSec = 0);
    void accept(std::unique_ptr<juce::StreamingSocket> socket, double now);
    void dial(double now, bool threaded);
    void witnessStep(double now);
    var helloFields(const char* t) const;
    void sendParts(const std::vector<String>& keys, bool full);
    juce::DatagramSocket* sendSocketFor(const String& local);
    void onFd(const var& msg);
    void recordIncoming(const String& id, const String& reason, int64 bytes, double now);
    void postFiles();
    bool openSockets(String& error, double now, bool tcp = true);
    bool openTcp(String& error);
    void rebindListeners();
    void closeSockets();
    void startThreads();
    void stopThreads(bool wait);
    var statusVar(int64 since) const;
    bool computeInSync(double now) const;
    void enableNow(double now, bool recentOutput);
    void replaceToken(const String& norm, double now);
};

using Datagram = std::tuple<String, int, String, std::string, const char*>;   // to, port, local, bytes, type

// ---- UDP: beacons, heartbeats, bye --------------------------------------------------------------------------------------

/** [9] a socket bound to this adapter's address (udpLock held): what it sends leaves by that adapter (Windows' strong host
 *  model), so two adapters in one subnet - a link-local show network and a link-local cable - are two paths for real */
juce::DatagramSocket* BackupPeer::State::sendSocketFor(const String& local) {
    if (local.isEmpty()) return udp.get();        // a routed path: the system picks the way
    if (const auto it = sendSocks.find(local); it != sendSocks.end()) return it->second.get();
    auto s = std::make_unique<juce::DatagramSocket>(true);
    if (! s->bindToPort(0, local)) return udp.get();
    quietIcmp(*s);
    auto* raw = s.get();
    sendSocks[local] = std::move(s);
    return raw;
}

void BackupPeer::State::sendDatagrams(const std::vector<Datagram>& out) {
    for (const auto& [to, port, local, bytes, type] : out) {
        if (S().dropDatagram && S().dropDatagram(local, to, String(type))) continue;   // fault injection (tests)
        std::lock_guard<std::mutex> g(udpLock);
        if (udp == nullptr || port <= 0) continue;
        auto* s = sendSocketFor(local);
        if (s->write(to, port, bytes.data(), static_cast<int>(bytes.size())) < 0 && s != udp.get())
            sendSocks.erase(local);               // its adapter went: bound again (or the main socket) next time
    }
}

void BackupPeer::State::drainUdp(double now) {
    if (udp == nullptr) return;                   // the peer thread's: closed only after it is joined
    char buf[2048];
    for (int i = 0; i < 512; ++i) {
        if (udp->waitUntilReady(true, 0) != 1) return;
        String from;
        int port = 0;
        const int n = udp->read(buf, static_cast<int>(sizeof(buf)), false, from, port);
        if (n <= 0) continue;                     // an ICMP error read as nothing
        handleDatagram(std::string(buf, static_cast<size_t>(n)), from, now);
    }
}

void BackupPeer::State::handleDatagram(const std::string& bytes, const String& from, double now) {
    if (bytes.size() > L().maxDatagram || bytes.size() >= 2048) {
        std::lock_guard<std::mutex> g(m);
        if (isPeerAddress(from)) { ++rejSize; noteReject("size", now); }
        return;
    }
    var v;
    if (! net::jsonShapeOk(bytes.data(), bytes.size(), 8)
        || ! juce::JSON::parse(String::fromUTF8(bytes.data(), static_cast<int>(bytes.size())), v).wasOk() || ! v.isObject()) {
        std::lock_guard<std::mutex> g(m);
        if (isPeerAddress(from)) { ++rejJson; noteReject("json", now); }
        return;
    }
    const String t = str(v, "t");
    if (t == "beacon") {
        // unauthenticated: discovery, display and the main-heard veto only (X30: never filtered by path)
        wire::Beacon b;
        if (! wire::parseBeacon(v, b)) return;
        std::lock_guard<std::mutex> g(m);
        onBeacon(b, from, now);
        return;
    }
    if (t != "hb" && t != "bye") return;
    std::string key;
    {
        std::lock_guard<std::mutex> g(m);
        const bool fromPeer = isPeerAddress(from) || (loopbackIp(from) && loopbackIp(peerTcpAddress));
        if (sessionKey.empty() || str(v, "sid") != sessionId) {
            // another session: the peer is alive but not ours to hear - it counts for the main-heard veto only
            if (fromPeer) { peerUnknownSessionAt = now; ++rejSession; noteReject("session", now); }
            return;
        }
        key = sessionKey;                          // [N-F] from any address: the session's key decides below
    }
    std::string text;
    if (wire::open(key, "udp", bytes, text) != wire::Opened::ok) {
        std::lock_guard<std::mutex> g(m);
        ++rejMac;
        noteReject("mac", now);
        return;
    }
    std::lock_guard<std::mutex> g(m);
    if (str(v, "sid") != sessionId) return;
    // one window for the session across every path: a replay on another path never refreshes anything (F24)
    if (window.accept(whole(v, "s", -1)) != wire::ReplayWindow::Seen::fresh) { ++rejReplay; noteReject("replay", now); return; }
    // [N-F] fresh, and the session's key opened it: the peer's, from wherever it came - an address it has not said yet (a
    // direct cable that came up after pairing, its `addr` line not through) is the peer's from now on, a path the next pass
    // plans
    peerAddresses.addIfNotAlreadyThere(from);
    if (std::none_of(peerAddr.begin(), peerAddr.end(), [&](const std::pair<String, int>& a) { return a.first == from; })) peerAddr.emplace_back(from, 0);
    if (t == "hb") {
        wire::Heartbeat h;
        if (wire::parseHeartbeat(v, h)) onHeartbeat(h, from, now);
    } else {
        onBye(str(v, "reason"), whole(v, "e", 0), flag(v, "wasLive"), now);
    }
}

void BackupPeer::State::onHeartbeat(const wire::Heartbeat& h, const String& from, double now) {
    // the path it came by: to this computer's address `pa` from the peer's adapter `from` (each sent from its own adapter);
    // a routed path's way back is the system's
    auto path = paths.find(pathKey(h.pa, from));
    if (path == paths.end())
        path = std::find_if(paths.begin(), paths.end(), [&](const auto& kv) { return kv.second.local.isEmpty() && kv.second.peer == from; });
    if (path != paths.end()) path->second.lastRx = now;
    peerHeardAt = now;
    hbRxAt = now;
    hb = h;
    haveHb = true;
    // [N-A] a computer switched on LIVE settles with the peer first; a switched-on peer's LIVE is no claim of its term
    meetPeer(h.r == "live", h.so, h.e, now);
    const bool claim = h.r == "live" && ! h.so;
    // epochs (1.4.8): a LIVE claim of a newer term held by the peer fences this computer at once
    if (h.e > known) {
        setKnown(h.e);
        if (claim && holderOf(h.e) != self() && role == Role::live) demote(Cause::fenced, h.e, now, false, false);
    }
    if (h.r == "live") {
        if (h.e >= known || h.so) {
            lastLiveAt = now;
            peerWasLive = true;
            peerOff = false;
            if (role == Role::boot || role == Role::ambiguous) { bootHeardLive = true; bootHeardLiveEpoch = juce::jmax(bootHeardLiveEpoch, h.e); }
            // one term, two LIVE (a link that came back): the designated BACKUP stands down, the MAIN stays LIVE - never
            // both ([27]=[48], D7); a newer term fenced this computer above, a switch-on settled in meetPeer
            if (claim && role == Role::live && h.e == known && self() == Designation::backup) demote(Cause::twoLive, h.e, now, false, false);
            if (ho.active && ! ho.promote && ho.demoted && h.e == ho.e) {
                // Y: the new LIVE computer is heard at e' - the hand-over is done
                event("handover-done", "warn", { { "side", "demote" }, { "reclaim", ho.reclaim }, { "host", peerHostName }, { "epoch", h.e },
                                                 { "atWallMs", wall() } });
                auto msg = obj();
                put(msg, "kind", "handover"); put(msg, "phase", "done"); put(msg, "side", "demote");
                put(msg, "atMono", ho.at); put(msg, "epoch", ho.e);
                inboxMsg(msg);
                if (ho.reclaim) {
                    lastReclaim = obj();
                    put(lastReclaim, "atWallMs", wall()); put(lastReclaim, "by", "peer"); put(lastReclaim, "epoch", h.e);
                }
                ho = Handover {};
            }
        } else if (role == Role::live && staleLogged.insert(h.e).second) {
            // only a LIVE computer's newer term makes the other stand down (a STANDBY that knows a newer term than the
            // LIVE one - a switch-on that stood down - tells it with its next heartbeat)
            event("stale-live", "warn", { { "host", peerHostName }, { "epoch", h.e }, { "known", known } });
        }
    } else if (role == Role::boot || role == Role::ambiguous) {
        bootHeardOther = true;
    }
    // the LIVE computer's show and revision (IN SYNC, arming: another show disarms). [28] The last show it held is kept
    // through "" (File > New, a page reload): the show opened after it is another show all the same
    if (h.r == "live" && h.show.isNotEmpty() && h.show != peerShowSeen) {
        if (peerShowSeen.isNotEmpty() && role != Role::live) {
            disarm("show-changed");
            event("show-changed", "info", { { "host", peerHostName }, { "show", h.show } });
        }
        peerShowSeen = h.show;
    }
    if (h.rev != peerRevSeen) { peerRevSeen = h.rev; peerRevChangedAt = now; }
    if (role == Role::live) peerArmed = h.ar && ! byeSeen;   // [43] a heartbeat sent before its bye (UDP behind TCP) arms nothing
    // the LIVE peer's transport, on this computer's clock (the follower, STANDBY only)
    if (role != Role::live && h.r == "live" && h.hasTp) {
        auto msg = obj();
        put(msg, "kind", "tp");
        put(msg, "s", h.tp.s); put(msg, "sw", h.tp.sw); put(msg, "nx", h.tp.nx); put(msg, "pl", h.tp.pl ? 1 : 0);
        put(msg, "p", h.tp.p); put(msg, "g", h.tp.g); put(msg, "h", h.tp.h); put(msg, "r", h.tp.r); put(msg, "rv", h.tp.rv);
        put(msg, "lo", h.tp.lo ? 1 : 0);
        put(msg, "la", std::isfinite(h.tp.la) ? var(h.tp.la) : var());
        put(msg, "lb", std::isfinite(h.tp.lb) ? var(h.tp.lb) : var());
        put(msg, "d", h.tp.d); put(msg, "rd", h.tp.rd ? 1 : 0);
        put(msg, "atMono", clockKnown ? h.tp.at - clockOffset : now);
        inboxMsg(msg);
    }
}

void BackupPeer::State::onBye(const String& reason, int64 e, bool wasLive, double now) {
    if (byeSeen) return;                          // three datagrams and a line: one bye
    byeSeen = true;
    if (role == Role::live && ! wasLive) {
        // [43] the STANDBY went: nothing would take over from this computer now (its quit box, its next blind boot)
        peerArmed = false;
        if (peerArmedWritten) {
            persist([](BackupFile& f) { f.peerArmedAtLastBeat = false; });
            peerArmedWritten = false;
            peerArmedWrittenAt = now;
        }
    }
    if (! wasLive || e < known || role == Role::live) return;
    if (reason == "quit") {
        // the LIVE computer quit cleanly: an armed STANDBY takes over at once, no veto (it said so)
        if (role == Role::standby && arm.armed() && selfHealthy && peerWasLive) { takeover(Cause::bye, 0.0, now, false); return; }
        event("not-taking-over", "warn", { { "why", "unarmed" }, { "cause", "bye" }, { "host", peerHostName } });
        return;
    }
    if (reason == "backup-off") event("peer-backup-off", "warn", { { "host", peerHostName } });
    peerOff = true;                               // nothing is watched until the peer is heard LIVE again
    disarm("off");
}

void BackupPeer::State::onBeacon(const wire::Beacon& b, const String& from, double now) {
    if (b.peer == file.peerId) return;            // its own, looped back
    if (beacons.count(b.peer) == 0 && beacons.size() >= 32) {
        // a busy show network: the computer heard longest ago makes room (never the paired one)
        auto oldest = beacons.end();
        for (auto it = beacons.begin(); it != beacons.end(); ++it)
            if (it->first != file.paired.peerId && (oldest == beacons.end() || it->second.at < oldest->second.at)) oldest = it;
        if (oldest != beacons.end()) beacons.erase(oldest);
    }
    auto& heardB = beacons[b.peer];
    heardB.b = b;
    heardB.from = from;
    heardB.at = now;
    if (listenUntil > 0.0 && b.des == Designation::main) heardMainBeacon = true;
    if (! running || tokenIdHex.isEmpty()) return;
    const bool pairedPeer = file.paired.peerId.isNotEmpty() && b.peer == file.paired.peerId;
    const bool ours = b.tok == tokenIdHex;
    if (ours && (file.paired.peerId.isEmpty() || pairedPeer)) {
        if (! sessionUp && b.des != self() && foundLogged.insert(b.peer).second)
            event("found", "info", { { "host", b.host }, { "designation", toString(b.des) } });
        if (pairedPeer || b.peer == peerId) {
            peerAddresses.addIfNotAlreadyThere(from);
            for (const auto& a : b.addr) peerAddresses.addIfNotAlreadyThere(a.first);
            for (const auto& a : b.all) peerAddresses.addIfNotAlreadyThere(a);   // [32] off its paths too: still the peer
        }
        if (pairedPeer && b.role == "live" && (role == Role::boot || role == Role::ambiguous)) bootHeardBeaconLive = true;
    } else if (! ours && b.des != self() && tokenDiffLogged.insert(b.peer + "|" + b.tok).second) {
        event("refused-token", "warn", { { "host", b.host }, { "why", "beacon" } });
    }
}

// ---- witnesses, show adapters, interfaces (1.4.10, 1.4.11) --------------------------------------------------------------

void BackupPeer::State::witnessStep(double now) {
    if ((now - witnessAt) * 1000.0 < 100.0) return;
    // the seams, with no lock held
    WitnessReading w;
    if (S().witness) w = S().witness();
    std::vector<String> targets;
    if (S().showTargets) targets = S().showTargets();
    std::vector<NetInterface> list;
    bool haveList = false;
    if (! w.adapters.empty()) { list = w.adapters; haveList = true; }
    else if (S().interfaces && (now - ifacesAt >= 1.0 || ifaces.empty())) { list = S().interfaces(); haveList = true; }
    std::map<String, String> cats;
    if (haveList)
        for (const auto& n : list) {
            const auto it = w.category.find(n.adapterId);
            if (it != w.category.end()) cats[ipText(n.ip)] = it->second;
        }
    if (! S().witness && S().networkCategory && haveList && now - categoriesAt >= 5.0) {
        // no witness cache (tests): ask for the categories ourselves, at most every 5 s
        for (const auto& n : list) if (! n.loopback) cats[ipText(n.ip)] = S().networkCategory(n.adapterId);
        categoriesAt = now;
    }

    std::lock_guard<std::mutex> g(m);
    witnessAt = now;
    if (haveList) { ifaces = list; ifacesAt = now; }
    for (const auto& [ip, c] : cats) {
        // [21] since when an adapter is Public: a path that carried a heartbeat after that is not blocked by it
        const auto was = categoryByIp.find(ip);
        if (c != "public") publicSince.erase(ip);
        else if (was == categoryByIp.end() || was->second != "public") publicSince[ip] = now;
        categoryByIp[ip] = c;
    }
    heard = w.heard;
    for (const auto& [id, hb2] : beacons)
        if (file.paired.peerId.isNotEmpty() && id == file.paired.peerId) heard.push_back({ "beacon", hb2.from, hb2.at });
    // whose Art-Net timecode the input last heard (the R20 rule, the page's TC FOLLOW at a takeover)
    const WitnessSource* tc = nullptr;
    for (const auto& s : w.heard) if (s.kind == "artnet-tc" && (tc == nullptr || s.lastAtMono > tc->lastAtMono)) tc = &s;
    if (tc == nullptr) artnetTc.clear();
    else if (isPeerAddress(tc->address)) artnetTc = "peer";
    else {
        bool mine = loopbackIp(tc->address);
        for (const auto& n : ifaces) if (ipText(n.ip) == tc->address) mine = true;
        artnetTc = mine ? "self" : "other";
    }
    // [R3-N3] Windows calls a path adapter Public and the heartbeat does not come through it: said once per adapter (and
    // SHOW CHECK keeps saying it) - never for one that passes heartbeats, never at the instant of a pairing
    for (const auto& kv : categoryByIp)
        if (const auto* p = pathFrom(kv.first); p != nullptr && publicBlocks(kv.first, now) && publicLogged.insert(kv.first).second)
            event("public-network", "warn", { { "adapter", p->name } });
    // the show adapters of this LIVE term, by subnet alone: every adapter whose subnet holds a show target (an address it
    // sends show output to, the DJ Link interface) or an independent witness heard lately - never an address of the
    // peer's (an OSC route to the other StruKture over a cable of its own would make a pulled cable read sn 0 while the
    // show network still carries the heartbeats). A direct cable that shares the show network's subnet (both link-local)
    // is one of them, so there a pulled show cable keeps sn 1 and takes nothing over - the safe side: a false takeover of a
    // healthy MAIN is worse than a missed one (TAKE OVER by hand; the guide asks for the cable's own subnet). A 127.x
    // address matches no real adapter (those are loopback).
    if (role == Role::live) {
        StringArray addrs;
        for (const auto& t : targets) if (! isPeerAddress(t)) addrs.addIfNotAlreadyThere(t);
        for (const auto& s : w.heard)
            if (! isPeerAddress(s.address) && (now - s.lastAtMono) * 1000.0 <= L().showTargetWindowMs) addrs.addIfNotAlreadyThere(s.address);
        for (const auto& a : addrs) {
            std::array<uint8_t, 4> ip {};
            if (! uw::parseIpv4(a, ip) || a == "255.255.255.255") continue;
            for (const auto& n : ifaces) {
                if (n.loopback || ! timecode::sameSubnet(n.ip, ip, n.prefixLength)) continue;
                const String key = n.adapterId.isNotEmpty() ? n.adapterId : n.name;
                if (std::none_of(showAdapters.begin(), showAdapters.end(), [&](const ShowAdapter& s) { return s.key == key; }))
                    showAdapters.push_back({ key, n.name, ipText(n.ip) });
            }
        }
        if (showAdapters.empty()) sn = -1;
        else {
            bool up = false;
            for (const auto& s : showAdapters)
                for (const auto& n : ifaces)
                    if ((n.adapterId.isNotEmpty() ? n.adapterId : n.name) == s.key) up = true;
            sn = up ? 1 : 0;
        }
    }
}

// ---- IN SYNC (1.4.12) ---------------------------------------------------------------------------------------------------

bool BackupPeer::State::computeInSync(double now) const {
    if (! sessionUp || compat == Compat::refused || ! peerLiveNow(now) || ! ready.isObject()) return false;
    if (hb.show.isEmpty() || str(ready, "showId") != hb.show) return false;
    const bool revOk = whole(ready, "appliedRev", -1) == hb.rev || (now - peerRevChangedAt) * 1000.0 < 2000.0;
    const bool pageFresh = (now - lastPushRx) * 1000.0 < L().selfHealthMs;
    return revOk && flag(ready, "complete") && flag(ready, "locked") && pageFresh;
}

// ---- the peer thread's step ---------------------------------------------------------------------------------------------

void BackupPeer::State::stepPeer(double now) {
    if (dead.load()) return;
    bool stalled, retry = false, retryUdp = false, retryTcp = false;
    {
        std::lock_guard<std::mutex> g(m);
        if (! running) return;
        stalled = selfStalled(lastPass, now, L());
        lastPass = now;
        if (socketsFailed && now >= socketsRetryAt) {
            retry = true;
            socketsRetryAt = now + 5.0;
            retryTcp = listenUntil < 0.0;          // a first switch-on listens on UDP only
        }
    }
    if (retry) {
        // [30]=[46] a port held at start (an old instance closing): tried again here, the peer thread that reads the socket
        { std::lock_guard<std::mutex> g(udpLock); retryUdp = udp == nullptr; }
        String error;
        const bool ok = retryUdp ? openSockets(error, now, retryTcp) : (! retryTcp || openTcp(error));
        std::lock_guard<std::mutex> g(m);
        if (ok) socketsFailed = false;
    }
    // guard 1: after a stall of this computer's own, every socket is drained first, then the quiet clock restarts
    drainUdp(now);
    if (stalled) { std::lock_guard<std::mutex> g(m); stallFloor = now; ++selfStalls; }
    witnessStep(now);

    std::vector<Datagram> out;
    After after;
    {
        std::lock_guard<std::mutex> g(m);
        if (! running) return;
        computePaths(now);

        // [X19] the first switch-on: 3 s of listening for a MAIN's beacon fix the designation
        if (listenUntil > 0.0) {
            if (now >= listenUntil) {
                listenUntil = -1.0;
                const Designation d = heardMainBeacon ? Designation::backup : Designation::main;
                persist([d](BackupFile& f) { f.designation = d; f.designationSet = true; });
                if (d == Designation::backup) event("designation-auto", "info", { { "designation", "BACKUP" } });
                after.push_back([this, now] {
                    String error;
                    const bool listening = openTcp(error);   // the designated MAIN listens from now on
                    const bool recent = S().recentShowOutput ? S().recentShowOutput() : false;
                    std::lock_guard<std::mutex> g2(m);
                    if (! listening) { socketsFailed = true; socketsRetryAt = now + 5.0; }
                    enableNow(now, recent || pageSending);
                });
            }
        } else if (role == Role::boot || role == Role::ambiguous) {
            // the boot decision (1.4.16), and AMBIGUOUS resolving toward safety
            BootInput in;
            in.self = self();
            in.windowOver = role == Role::boot && bootAt >= 0.0 && (now - bootAt) * 1000.0 >= L().bootWindowMs;
            in.heardLive = bootHeardLive;
            in.heardLiveEpoch = bootHeardLiveEpoch;
            in.heardBeaconLive = bootHeardBeaconLive;
            in.heardOther = bootHeardOther;
            in.lastExit = lastExit;
            in.lastRole = loaded.lastRole;
            in.byeArmed = loaded.byeArmed;
            in.peerArmedAtLastBeat = loaded.peerArmedAtLastBeat;
            in.epoch = known;
            in.liveInTerm = file.liveEpoch == known;      // [R3-N5]
            // [7] the path adapters (the iface rule), whether or not a path runs on them yet: at boot none does
            for (const auto& a : pathAdapters())
                if (const auto it = categoryByIp.find(ipText(a.ip)); it != categoryByIp.end() && it->second == "public") in.anyPathPublic = true;
            const auto d = decideBoot(in);
            bootHeardLive = bootHeardOther = bootHeardBeaconLive = false;
            if (d.decided && ! (role == Role::ambiguous && d.role == Role::ambiguous)) {
                bootDecision = d.why;
                if (d.role == Role::live) {
                    goLive(d.epoch, Cause::boot, now, false);
                    event("boot-live", "info", { { "why", d.why }, { "epoch", known } });
                } else if (d.role == Role::standby) {
                    setKnown(d.epoch);
                    becomeStandby(Cause::boot, now);
                } else {
                    becomeAmbiguous(d.why, now);
                }
            }
        }

        // the STANDBY: self-health (guard 7), IN SYNC and arming (guard 4), the watch and the takeover (1.4.9)
        if (role == Role::standby) {
            if ((now - lastPushRx) * 1000.0 >= L().selfHealthMs) selfHealthy = false;
            else if (! selfHealthy && pushRunSince >= 0.0 && (now - pushRunSince) * 1000.0 >= L().selfHealthBackMs) selfHealthy = true;
            inSync = computeInSync(now);
            if (inSync && ! inSyncLogged) {
                inSyncLogged = true;
                event("in-sync", "info", { { "host", peerHostName }, { "rev", hb.rev }, { "armInMs", ms(arm.armed() ? 0.0 : L().armMs) } });
            } else if (! inSync) {
                inSyncLogged = false;
            }
            if (arm.step(inSync && selfHealthy && ! peerOff, now, L())) {
                categoryAtArm = categoryByIp;
                event("armed", "info", { { "host", peerHostName }, { "quietMs", L().quietMs } });
                hbNow = true;
            }
            if (peerWasLive && ! peerOff) {
                VetoInput vi;
                vi.now = now;
                vi.quietBeganAt = std::max({ lastLiveAt, lastTcpAt, stallFloor });
                vi.heard = heard;
                for (const auto& a : peerAddresses) vi.peerAddresses.push_back(a);
                vi.peerUnknownSessionAt = peerUnknownSessionAt;
                for (const auto& [ip, seen] : pathSeen)
                    if ((now - seen.second) * 1000.0 <= L().witnessWindowMs && ! loopbackIp(ip)) vi.pathAdapters.emplace_back(ip, seen.first);
                vi.adaptersUp = ifaces;
                for (const auto& [ip, c] : categoryByIp) {
                    // [21] a path adapter on Public that carried a heartbeat after it went Public blocks nothing (the
                    // firewall rule allows public networks): only one that went silent with it can be the reason
                    const auto since = publicSince.find(ip);
                    bool onPath = false, passed = false;
                    for (const auto& [k, p] : paths)
                        if (p.local == ip) { onPath = true; passed = passed || (since != publicSince.end() && p.lastRx > since->second); }
                    if (onPath && ! passed) vi.categoryNow[ip] = c;
                }
                vi.categoryAtArm = categoryAtArm;
                veto = witnessVeto(vi, L());

                WatchInput in;
                in.now = now;
                in.lastLiveAt = lastLiveAt;
                in.lastTcpAt = lastTcpAt;
                in.stallFloor = stallFloor;
                in.sessionAt = sessionAt;
                in.armedAt = arm.armed() ? arm.armedAt() : -1.0e9;
                in.armed = arm.armed() && selfHealthy;
                in.peerWasLive = peerWasLive;
                in.veto = veto;
                in.hb.have = haveHb && hb.r == "live";
                in.hb.rxAt = hbRxAt;
                in.hb.show = hb.show;
                in.hb.pageAgeMs = hb.pg.age;
                in.hb.busy = hb.pg.bz;
                in.hb.busyMs = hb.pg.bzs;
                in.hb.playing = (hb.hasTp && hb.tp.pl) || hb.pg.pl;
                in.hb.streaming = hb.pg.str;
                in.hb.sn = hb.sn;
                const Watch before = wr.watch;
                wr = stepWatch(in, wm, L());
                if (wr.watch != before) hbNow = true;
                if (wr.back) event("peer-back", "info", { { "host", peerHostName }, { "afterMs", ms(wr.backAfterMs) } });
                if (wr.watch == Watch::ok) { quietLogged = false; notTakingLogged = false; }
                if (wr.watch == Watch::quiet && ! quietLogged) {
                    quietLogged = true;
                    // armed and the veto: the LOG promises a takeover only when one would come
                    event("peer-quiet", "warn", { { "host", peerHostName }, { "cause", toString(wr.cause) }, { "quietMs", ms(wr.quietMs) },
                                                  { "limitMs", wr.limitMs }, { "armed", in.armed }, { "veto", toString(veto) } });
                }
                if ((wr.watch == Watch::vetoed || wr.watch == Watch::unarmed) && ! notTakingLogged) {
                    notTakingLogged = true;
                    event("not-taking-over", "warn", { { "why", wr.watch == Watch::vetoed ? String(toString(wr.veto)) : String("unarmed") },
                                                       { "cause", toString(wr.cause) }, { "host", peerHostName } });
                }
                if (wr.due) takeover(wr.cause, wr.quietMs, now, false);
            } else {
                wr = WatchResult {};
            }
        } else if (role != Role::live) {
            wr = WatchResult {};
        }

        // the hand-over's instants (1.4.15)
        if (ho.active) {
            if (ho.promote) {
                if (! ho.acked && (now - ho.sentAt) * 1000.0 >= L().ackTimeoutMs) {
                    if (sess != nullptr && sessionUp) { auto msg = msgOf("handoverAbort"); put(msg, "e", ho.e); sess->enqueue(1, { line(msg) }); }
                    event("handover-failed", "warn", { { "why", "no-ack" }, { "reclaim", ho.reclaim }, { "host", peerHostName } });
                    auto msg = obj();
                    put(msg, "kind", "handover"); put(msg, "phase", "aborted"); put(msg, "side", "promote"); put(msg, "atMono", ho.at); put(msg, "epoch", ho.e);
                    inboxMsg(msg);
                    ho = Handover {};
                } else if (ho.acked && now >= ho.at + L().promoteAfterMs / 1000.0) {
                    const auto h = ho;
                    ho = Handover {};
                    goLive(h.e, Cause::handover, now, false, h.fireSong, h.fireSec);
                    event("handover-done", "warn", { { "side", "promote" }, { "reclaim", h.reclaim }, { "host", peerHostName }, { "epoch", h.e },
                                                     { "atWallMs", wall() } });
                    auto msg = obj();
                    put(msg, "kind", "handover"); put(msg, "phase", "done"); put(msg, "side", "promote"); put(msg, "atMono", h.at); put(msg, "epoch", h.e);
                    inboxMsg(msg);
                    if (h.reclaim) {
                        lastReclaim = obj();
                        put(lastReclaim, "atWallMs", wall()); put(lastReclaim, "by", "this"); put(lastReclaim, "epoch", h.e);
                    }
                }
            } else if (! ho.demoted && now >= ho.at) {
                demote(Cause::handover, ho.e, now, true, false);
                ho.active = true;                 // demote() keeps it; the fallback watches below
                ho.demoted = true;
                ho.demotedAt = now;
            } else if (ho.demoted && handoverFallbackDue(ho.demotedAt, now, false, L())) {
                // the new LIVE computer was never heard: this one takes the show back (a one-shot arm for this window)
                takeBack(now);
            }
        }

        // the end of a DMX tail: one zero frame, then DMX held (D9)
        if (tailEndAt > 0.0 && now >= tailEndAt) {
            tailEndAt = -1.0;
            Effect z; z.kind = Effect::Kind::zeroFrames; fx(z);
            Effect t; t.kind = Effect::Kind::endTail; fx(t);
        }

        // the LIVE computer keeps the peer's armed bit in backup.json (the blind boot reads it), at most once a second
        if (role == Role::live) {
            // [R3-N5] the term it runs the show in, apart from lastRole (BACKUP off writes that): a lone start at it goes LIVE.
            // [S3] Only a settled term - a takeover, a boot LIVE, a switch-on the peer's first word confirmed as the show -
            // never a switch-on no peer has settled yet (the other computer may run the show at that term, unheard)
            if (! switchedOn && file.liveEpoch != known) { const int64 e = known; persist([e](BackupFile& f) { f.liveEpoch = e; }); }
            if ((now - peerHeardAt) * 1000.0 > L().quietMs) peerArmed = false;
            if (peerArmed != peerArmedWritten && now - peerArmedWrittenAt >= 1.0) {
                const bool a = peerArmed;
                persist([a](BackupFile& f) { f.peerArmedAtLastBeat = a; });
                peerArmedWritten = a;
                peerArmedWrittenAt = now;
            }
        }

        // the inbox: the beat (both roles), the watch (<= 10 Hz), the peer (on change)
        if ((now - beatAt) * 1000.0 >= L().beatMs) {
            beatAt = now;
            auto msg = obj();
            put(msg, "kind", "beat");
            put(msg, "role", wireRole());
            put(msg, "epoch", pageEpoch());
            put(msg, "watch", toString(wr.watch));
            put(msg, "monoSec", now);
            put(msg, "artnetTc", artnetTc);
            inboxMsg(msg);
        }
        const bool armedNow = arm.armed() && selfHealthy;
        const String watchSig = String(toString(wr.watch)) + "|" + toString(wr.cause) + "|" + toString(wr.veto) + "|" + (armedNow ? "1" : "0");
        const bool counting = wr.watch == Watch::late || wr.watch == Watch::quiet;
        if (watchSig != postedWatchSig || (counting && (now - postedWatchAt) * 1000.0 >= 100.0)) {
            postedWatchSig = watchSig;
            postedWatchAt = now;
            auto msg = obj();
            put(msg, "kind", "watch");
            put(msg, "watch", toString(wr.watch));
            put(msg, "quietMs", ms(wr.quietMs));
            put(msg, "limitMs", wr.limitMs);
            put(msg, "cause", wr.watch == Watch::none ? String() : String(toString(wr.cause)));
            put(msg, "veto", toString(wr.veto));
            put(msg, "armed", armedNow);
            inboxMsg(msg);
        }
        postPeer(now);

        // the heartbeats: 20 Hz on every path, and at once on a role, watch or arm change (1.4.5)
        if (! sessionKey.empty() && peerUdp > 0 && (hbNow || now >= nextHbAt) && ! paths.empty()) {
            hbNow = false;
            nextHbAt = now + L().heartbeatMs / 1000.0;
            wire::Heartbeat h;
            h.sid = sessionId;
            h.mono = now;
            h.e = known;
            h.r = wireRole();
            h.w = toString(wr.watch);
            h.ar = role == Role::standby && armedNow;
            h.is = role == Role::standby && inSync;
            h.hd = gate.held();
            h.so = switchedOn;
            h.show = showId;
            h.rev = showRev;
            h.ap = ready.isObject() ? whole(ready, "appliedRev", 0) : 0;
            h.lv = lv;
            h.pg.age = hasPush ? (now - lastPushRx) * 1000.0 : (now - startedAt) * 1000.0;
            h.pg.bz = bz;
            h.pg.bzs = bzs;
            h.pg.hz = pageHz;
            h.pg.hid = hid;
            h.pg.str = strm;
            h.pg.pl = pl;
            if (role == Role::live && tp.isObject()) {
                h.hasTp = true;
                h.tp.s = str(tp, "s"); h.tp.sw = str(tp, "sw"); h.tp.nx = str(tp, "nx");
                h.tp.pl = flag(tp, "pl"); h.tp.lo = flag(tp, "lo"); h.tp.rd = flag(tp, "rd");
                h.tp.p = dbl(tp, "p", 0.0); h.tp.g = dbl(tp, "g", 0.0); h.tp.h = dbl(tp, "h", 0.0); h.tp.r = dbl(tp, "r", 1.0);
                h.tp.rv = dbl(tp, "rv", 100.0); h.tp.la = dbl(tp, "la", wire::kNull); h.tp.lb = dbl(tp, "lb", wire::kNull); h.tp.d = dbl(tp, "d", 0.0);
                // the reading's time on this computer's clock, back-dated when the page's own stamp is believable
                const double lag = lastPushRx - pageMono;
                h.tp.at = lag >= -0.005 && lag <= 2.5 ? pageMono : lastPushRx;
            }
            h.sn = role == Role::live ? sn : -1;
            h.hy = peerHeardAt > 0.0 ? (now - peerHeardAt) * 1000.0 : -1.0;
            for (auto& [k, p] : paths) {
                if (unusedPath(p, now)) {
                    if (now < p.probeAt) continue;       // [N-E] an unused path: one heartbeat every 30 s
                    p.probeAt = now + L().pathProbeMs / 1000.0;
                }
                h.s = ++dgSeq;
                h.pa = p.peer;
                out.emplace_back(p.peer, peerUdp, p.local, wire::seal(sessionKey, "udp", wire::heartbeatText(h)), "hb");
                p.lastTx = now;
            }
        }

        // [4]=[8] this computer's addresses, whenever they change while paired (a direct cable that comes up after pairing,
        // a DHCP move): the peer sends its heartbeats to them too - authenticated, unlike the beacon
        if (sess != nullptr && sessionUp) {
            auto addr = msgOf("addr");
            put(addr, "addr", addrList());
            put(addr, "all", allList());
            const auto text = line(addr);
            if (String(text) != addrSent) {
                addrSent = String(text);
                sess->enqueue(1, { text });
            }
        }

        // the beacon: 1 s while unpaired, 1.5 s once paired (+ jitter); never the token (1.4.2)
        if (tokenIdHex.isNotEmpty() && listenUntil < 0.0 && now >= nextBeaconAt) {
            std::uniform_real_distribution<double> jitter(0.0, L().beaconJitterMs / 1000.0);
            nextBeaconAt = now + (sessionUp ? L().beaconPairedMs : L().beaconUnpairedMs) / 1000.0 + jitter(rng);
            wire::Beacon b;
            b.vers = myVersions();
            b.peer = file.peerId;
            b.host = appHost;
            b.des = self();
            b.tok = tokenIdHex;
            b.tcp = tcpBound > 0 ? tcpBound : file.tcpPort;
            b.udp = udpBound;
            const auto adapters = pathAdapters();
            for (const auto& a : adapters) b.addr.emplace_back(ipText(a.ip), a.prefixLength);
            for (const auto& a : allList()) b.all.push_back(a.toString());
            b.role = wireRole();
            b.e = known;
            b.seq = ++beaconSeq;
            const auto text = wire::beaconText(b);
            if (! S().beaconTargets.isEmpty()) {
                for (const auto& t : S().beaconTargets) {
                    int port = 0;
                    const auto host = wire::splitHostPort(t, file.udpPort, port);
                    out.emplace_back(host, port, String("127.0.0.1"), text, "beacon");
                }
            } else {
                for (const auto& a : adapters) out.emplace_back(ipText(a.broadcast), file.udpPort, ipText(a.ip), text, "beacon");
            }
        }
    }
    sendDatagrams(out);
    for (auto& f : after) f();
}

// ---- TCP: the handshake (1.4.3) and the session (1.4.6) -----------------------------------------------------------------

var BackupPeer::State::helloFields(const char* t) const {
    auto msg = obj();
    put(msg, "v", 1);
    put(msg, "t", t);
    put(msg, "peer", file.peerId);
    put(msg, "host", appHost);
    put(msg, "des", toString(self()));
    put(msg, "tcp", tcpBound > 0 ? tcpBound : file.tcpPort);
    put(msg, "udp", udpBound);
    put(msg, "addr", addrList());
    put(msg, "all", allList());
    put(msg, "vers", wire::versionsVar(myVersions()));
    put(msg, "e", known);
    put(msg, "r", wireRole());
    if (switchedOn) put(msg, "so", true);         // [N-A] LIVE by a switch-on: no claim on that epoch
    return msg;
}

void BackupPeer::State::refuse(const std::shared_ptr<Conn>& c, const String& code, const String& message, int retryAfterSec) {
    auto msg = obj();
    put(msg, "v", 1);
    put(msg, "t", "error");
    put(msg, "code", code);
    put(msg, "message", message);
    if (retryAfterSec > 0) put(msg, "retryAfterSec", retryAfterSec);
    put(msg, "fatal", true);
    c->enqueue(1, { line(msg), false });
    c->closing = true;
    c->closeAt = mono() + 0.25;
}

void BackupPeer::State::accept(std::unique_ptr<juce::StreamingSocket> socket, double now) {
    const int fd = socket->getRawSocketHandle();
    net::setNonBlocking(fd);
    net::setNoSigPipe(fd);
    auto c = std::make_shared<Conn>();
    c->fd = fd;
    c->address = socket->getHostName();
    c->via = net::localAddressOf(fd);
    c->socket = std::move(socket);
    c->client = false;
    c->stage = Conn::Stage::hello;
    c->openedAt = c->stageAt = now;
    if (S().dropDatagram && S().dropDatagram(c->via, c->address, "tcp")) return;   // the cable is cut (tests)
    bool allowRouted;
    std::vector<NetInterface> list;
    { std::lock_guard<std::mutex> g(m); allowRouted = file.allowRouted; list = ifaces; }
    const bool allowed = S().peerRule ? S().peerRule(c->via, c->address, allowRouted) : uw::peerAllowed(c->via, c->address, list, allowRouted);
    std::lock_guard<std::mutex> g(m);
    if (! running) return;
    if (! allowed) {
        refuse(c, "auth-network", "StruKture accepts the other computer only from its show network (or tick Allow routed computers)");
    } else if (auto it = lockouts.find(c->address); it != lockouts.end() && it->second.lockedUntil > now) {
        refuse(c, "auth-wait", "too many wrong tokens from this computer", static_cast<int>(std::ceil(it->second.lockedUntil - now)));
    } else {
        // the pending caps: 2 a computer, 16 in all - the oldest goes
        std::vector<std::shared_ptr<Conn>> pendingAll, pendingHere;
        for (auto& o : conns)
            if (o->stage != Conn::Stage::up && ! o->closing && ! o->client) { pendingAll.push_back(o); if (o->address == c->address) pendingHere.push_back(o); }
        if (static_cast<int>(pendingHere.size()) >= L().pendingPerAddress) pendingHere.front()->close();
        else if (static_cast<int>(pendingAll.size()) >= L().pendingTotal) pendingAll.front()->close();
    }
    conns.push_back(c);
}

void BackupPeer::State::dial(double now, bool threaded) {
    // where the MAIN is: the address typed in Settings, else its beacons (same subnet first)
    std::vector<std::pair<String, int>> targets;
    String cn;
    {
        std::lock_guard<std::mutex> g(m);
        if (file.peerAddress.isNotEmpty()) {
            int port = 0;
            const auto host = wire::splitHostPort(file.peerAddress, file.tcpPort, port);
            targets.emplace_back(host, port);
        } else {
            const auto adapters = pathAdapters();
            for (const auto& [id, heardB] : beacons) {
                const auto& b = heardB.b;
                if (b.tok != tokenIdHex || b.des != Designation::main || (now - heardB.at) * 1000.0 > 3.0 * L().beaconPairedMs) continue;
                if (file.paired.peerId.isNotEmpty() && b.peer != file.paired.peerId) continue;
                std::vector<std::pair<String, int>> sameNet, otherNet;
                for (const auto& a : b.addr) {
                    std::array<uint8_t, 4> ip {};
                    if (! uw::parseIpv4(a.first, ip)) continue;
                    bool same = false;
                    for (const auto& n : adapters) if (timecode::sameSubnet(n.ip, ip, n.prefixLength)) same = true;
                    (same ? sameNet : otherNet).emplace_back(a.first, b.tcp);
                }
                for (auto& t : sameNet) targets.push_back(t);
                targets.emplace_back(heardB.from, b.tcp);
                for (auto& t : otherNet) targets.push_back(t);
            }
        }
        if (targets.empty()) { nextDialAt = now + 0.5; return; }
        const auto pick = targets[static_cast<size_t>(dialAttempt) % targets.size()];
        targets = { pick };
        dialing = hostPortText(pick.first, pick.second);
    }
    cn = S().nonceSource ? S().nonceSource() : uw::makeNonce();
    const auto [host, port] = targets.front();
    auto socket = std::make_unique<juce::StreamingSocket>();
    const bool cut = S().dropDatagram && S().dropDatagram(String(), host, "tcp");
    const bool ok = ! cut && port > 0 && socket->connect(host, port, threaded ? 1000 : 300);
    std::lock_guard<std::mutex> g(m);
    if (! running) return;
    if (! ok) {
        static const double backoff[] = { 0.5, 1.0, 2.0, 4.0 };
        nextDialAt = now + backoff[juce::jmin(dialAttempt, 3)];
        ++dialAttempt;
        return;
    }
    auto c = std::make_shared<Conn>();
    c->fd = socket->getRawSocketHandle();
    net::setNonBlocking(c->fd);
    net::setNoSigPipe(c->fd);
    c->address = host == "localhost" ? String("127.0.0.1") : host;
    c->via = net::localAddressOf(c->fd);
    c->socket = std::move(socket);
    c->client = true;
    c->stage = Conn::Stage::challenge;
    c->openedAt = c->stageAt = now;
    c->clientNonce = cn;
    auto hello = helloFields("hello");
    put(hello, "tok", tokenIdHex);
    put(hello, "cn", cn);
    c->enqueue(1, { line(hello), false });
    conns.push_back(c);
    nextDialAt = now + 4.0;                       // the next try if this one never pairs
}

void BackupPeer::State::connIo(const std::shared_ptr<Conn>& c, double now) {
    if (c->dead.load() || c->fd < 0) return;
    if (S().dropDatagram && S().dropDatagram(c->via, c->address, "tcp")) { c->close(); return; }   // the cable is cut (tests)
    c->flush(now);
    std::vector<char> buf(65536);
    for (int i = 0; i < 64 && ! c->dead.load(); ++i) {
        if ((net::waitIo(c->fd, false, 0) & 1) == 0) break;
        const long n = net::recvSome(c->fd, buf.data(), buf.size());
        if (n > 0) {
            c->splitter.append(buf.data(), static_cast<size_t>(n));
            std::string text;
            for (;;) {
                const auto kind = c->splitter.nextItem(text);
                if (kind == net::LineSplitter::Kind::none) break;
                if (kind == net::LineSplitter::Kind::bad) {
                    std::lock_guard<std::mutex> g(m);
                    ++rejJson;
                    noteReject("json", now);
                    if (c->stage != Conn::Stage::up) { c->close(); break; }
                    continue;
                }
                handleLine(c, text, now);
                if (c->dead.load()) break;
            }
            if (c->splitter.overLimit()) { std::lock_guard<std::mutex> g(m); ++rejSize; c->close(); }
        } else if (n == 0 || n == -2) {
            c->dead = true;
        } else {
            break;
        }
    }
    if (! c->dead.load()) c->flush(now);
}

void BackupPeer::State::handleLine(const std::shared_ptr<Conn>& c, const std::string& text, double now) {
    Conn::Stage stage;
    { std::lock_guard<std::mutex> g(m); stage = c->stage; }
    After after;
    if (stage == Conn::Stage::up) {
        if (! wire::hasTail(text)) {
            // a file chunk carries no MAC: its bytes must hash to its authenticated fileBegin
            if (text.rfind("{\"t\":\"fd\"", 0) != 0) { std::lock_guard<std::mutex> g(m); ++rejMac; noteReject("mac", now); c->close(); return; }
            var msg;
            if (juce::JSON::parse(String::fromUTF8(text.data(), static_cast<int>(text.size())), msg).wasOk()) onFd(msg);
            return;
        }
        std::string key;
        { std::lock_guard<std::mutex> g(c->qLock); key = c->key; }
        std::string body;
        if (wire::open(key, "tcp", text, body) != wire::Opened::ok) {
            std::lock_guard<std::mutex> g(m);
            ++rejMac;
            noteReject("mac", now);
            c->close();                           // a bad MAC closes the session (the dialer pairs again)
            return;
        }
        var msg;
        if (! juce::JSON::parse(String::fromUTF8(body.data(), static_cast<int>(body.size())), msg).wasOk() || ! msg.isObject()) { c->close(); return; }
        {
            std::lock_guard<std::mutex> g(m);
            if (str(msg, "sid") != c->session || whole(msg, "s", -1) != c->sIn + 1) { ++rejSession; c->close(); return; }   // a gap or another session
            c->sIn += 1;
            lastTcpAt = now;
            onSessionLine(c, msg, body, now, after);
        }
    } else {
        var msg;
        if (! juce::JSON::parse(String::fromUTF8(text.data(), static_cast<int>(text.size())), msg).wasOk() || ! msg.isObject()) { c->close(); return; }
        // the nonces come from a seam: drawn before the lock
        const String n1 = S().nonceSource ? S().nonceSource() : uw::makeNonce();
        const String n2 = S().nonceSource ? S().nonceSource() : uw::makeNonce();
        std::lock_guard<std::mutex> g(m);
        put(msg, "_n1", n1);
        put(msg, "_n2", n2);
        if (c->client) onClientLine(c, msg, now, after);
        else onServerLine(c, msg, now, after);
    }
    for (auto& f : after) f();
    drain();
}

void BackupPeer::State::onServerLine(const std::shared_ptr<Conn>& c, const var& msg, double now, After&) {
    const String t = str(msg, "t");
    const auto failure = [&] {
        auto& f = lockouts[c->address];
        f.at.erase(std::remove_if(f.at.begin(), f.at.end(), [&](double a) { return (now - a) * 1000.0 > L().lockoutWindowMs; }), f.at.end());
        f.at.push_back(now);
        if (static_cast<int>(f.at.size()) >= L().badProofsForLockout && f.lockedUntil < now) {
            f.lockedUntil = now + L().lockoutMs / 1000.0;
            f.at.clear();
            event("lockout", "warn", { { "address", c->address }, { "seconds", L().lockoutMs / 1000.0 } });
        }
    };
    if (c->stage == Conn::Stage::hello) {
        if (t != "hello") { refuse(c, "auth", "send hello with the pair token first"); failure(); return; }
        Versions pv;
        wire::parseVersions(msg.getProperty("vers", var()), pv);
        const String host = uw::sanitize(str(msg, "host"), 40);
        if (whole(msg, "v", 0) != 1 || pv.proto != kProtocol) {
            refuse(c, "version-proto", "another BACKUP protocol: install the same StruKture on both computers");
            if (sayRefusal(c->address, "version-proto", now)) event("compat-refused", "warn", { { "why", "proto" }, { "host", host } });
            return;
        }
        if (! uw::constantTimeEqual(str(msg, "tok"), tokenIdHex)) {
            refuse(c, "auth", "the pair tokens differ: SET TOKEN on the other computer");
            failure();
            if (sayRefusal(c->address, "auth", now)) event("refused-token", "warn", { { "host", host }, { "why", "hello" } });
            return;
        }
        Designation d;
        if (! parseDesignation(str(msg, "des"), d) || d == self()) {
            refuse(c, "designation", String("both computers are set to ") + toString(self()) + ": set one of them to the other");
            if (sayRefusal(c->address, "designation", now)) event("refused-designation", "warn", { { "designation", toString(self()) }, { "host", host } });
            return;
        }
        const String peer = str(msg, "peer");
        if (! uw::isLowerHex(peer, 16)) { refuse(c, "auth", "no peer id"); failure(); return; }
        if (file.paired.peerId.isNotEmpty() && peer != file.paired.peerId) {
            refuse(c, "other-pair", "this computer is paired with another computer: make a NEW TOKEN to pair again");
            if (sayRefusal(c->address, "other-pair", now)) event("refused-busy", "warn", { { "host", host }, { "why", "other-pair" } });
            return;
        }
        if (sess != nullptr && sessionUp && ! sess->dead.load() && sess != c) {
            refuse(c, "busy", "this computer already has its pair: only one pair works");
            if (sayRefusal(c->address, "busy", now)) event("refused-busy", "warn", { { "host", host }, { "why", "busy" } });
            return;
        }
        c->hello = msg;
        c->peerId = peer;
        c->peerHost = host;
        c->clientNonce = str(msg, "cn").substring(0, 64);
        c->nonce = str(msg, "_n1");
        auto challenge = obj();
        put(challenge, "v", 1);
        put(challenge, "t", "challenge");
        put(challenge, "n", c->nonce);
        put(challenge, "peer", file.peerId);
        c->enqueue(1, { line(challenge), false });
        c->stage = Conn::Stage::proof;
        c->stageAt = now;
        return;
    }
    if (c->stage == Conn::Stage::proof) {
        if (t != "proof") return;                 // anything before the proof is ignored; the deadline closes a silent one
        const String expected = wire::clientProof(tokenNorm, c->peerId, file.peerId, c->nonce, c->clientNonce);
        if (! uw::constantTimeEqual(str(msg, "p").trim().toLowerCase(), expected)) {
            refuse(c, "auth", "the pair tokens differ: SET TOKEN on the other computer");
            failure();
            if (sayRefusal(c->address, "auth", now)) event("refused-token", "warn", { { "host", c->peerHost }, { "why", "proof" } });
            return;
        }
        const String session = str(msg, "_n2").substring(0, 8);
        const String key = wire::sessionKey(tokenNorm, session, c->clientNonce, c->nonce);
        auto welcome = helloFields("welcome");
        put(welcome, "sp", wire::serverProof(tokenNorm, file.peerId, c->peerId, c->clientNonce, c->nonce));
        put(welcome, "session", session);
        put(welcome, "show", showId);
        put(welcome, "rev", showRev);
        put(welcome, "t0", msg.getProperty("t0", var()));
        put(welcome, "rxMono", now);
        put(welcome, "txMono", now);
        c->enqueue(1, { line(welcome), false });
        sessionUpNow(c, session, key.toStdString(), c->hello, now);
    }
}

void BackupPeer::State::onClientLine(const std::shared_ptr<Conn>& c, const var& msg, double now, After&) {
    const String t = str(msg, "t");
    if (t == "error") {
        const String code = str(msg, "code");
        const String host = peerHostName;
        if (! sayRefusal(c->address, code, now)) { /* said already: the next try waits as below */ }
        else if (code == "auth") event("refused-token", "warn", { { "host", host }, { "why", "auth" } });
        else if (code == "auth-wait") event("lockout", "warn", { { "address", c->address }, { "seconds", whole(msg, "retryAfterSec", 60) } });
        else if (code == "designation") event("refused-designation", "warn", { { "designation", toString(self()) }, { "host", host } });
        else if (code == "busy" || code == "other-pair") event("refused-busy", "warn", { { "host", host }, { "why", code } });
        else if (code == "version-proto") event("compat-refused", "warn", { { "why", "proto" }, { "host", host } });
        else event("refused-network", "warn", { { "why", code }, { "address", c->address } });
        const int64 wait = whole(msg, "retryAfterSec", 0);
        nextDialAt = now + juce::jmax(4.0, static_cast<double>(wait));
        c->close();
        return;
    }
    if (c->stage == Conn::Stage::challenge) {
        if (t != "challenge") return;
        c->nonce = str(msg, "n").substring(0, 64);
        c->serverPeer = str(msg, "peer");
        auto proof = obj();
        put(proof, "v", 1);
        put(proof, "t", "proof");
        put(proof, "p", wire::clientProof(tokenNorm, file.peerId, c->serverPeer, c->nonce, c->clientNonce));
        put(proof, "t0", now);
        c->t0 = now;
        c->enqueue(1, { line(proof), false });
        c->stage = Conn::Stage::welcome;
        c->stageAt = now;
        return;
    }
    if (c->stage == Conn::Stage::welcome) {
        if (t != "welcome") return;
        // mutual: the MAIN proves it holds the token too
        const String sp = wire::serverProof(tokenNorm, c->serverPeer, file.peerId, c->clientNonce, c->nonce);
        if (str(msg, "peer") != c->serverPeer || ! uw::constantTimeEqual(str(msg, "sp"), sp)) {
            event("refused-token", "warn", { { "host", uw::sanitize(str(msg, "host"), 40) }, { "why", "server-proof" } });
            nextDialAt = now + 4.0;
            c->close();
            return;
        }
        const String session = str(msg, "session");
        if (! uw::isLowerHex(session, 8)) { c->close(); return; }
        // the welcome's stamps are the first clock sample (1.4.7)
        const double rx = dbl(msg, "rxMono", 0.0), tx = dbl(msg, "txMono", 0.0);
        const double rtt = (now - c->t0) - (tx - rx);
        clockSamples.clear();
        clockSamples.emplace_back(rtt, ((rx - c->t0) + (tx - now)) / 2.0);
        clockOffset = clockSamples.front().second;
        rttMs = rtt * 1000.0;
        clockKnown = true;
        sessionUpNow(c, session, wire::sessionKey(tokenNorm, session, c->clientNonce, c->nonce).toStdString(), msg, now);
    }
}

void BackupPeer::State::sessionUpNow(const std::shared_ptr<Conn>& c, const String& session, const std::string& key, const var& peerMsg, double now) {
    if (sess != nullptr && sess != c) sess->close();
    sess = c;
    c->stage = Conn::Stage::up;
    c->stageAt = now;
    c->sIn = 0;
    c->splitter.setMax(L().maxLine);
    {
        std::lock_guard<std::mutex> g(c->qLock);
        c->key = key;
        c->session = session;
        c->sOut = 0;
    }
    sessionId = session;
    sessionKey = key;
    sessionUp = true;
    sessionAt = now;
    sessionWall = wall();
    lastTcpAt = now;                              // the welcome was the session's first word
    window.reset();
    dgSeq = 0;
    byeSeen = false;
    peerOff = false;
    staleLogged.clear();
    // who the peer is (authenticated now)
    peerId = str(peerMsg, "peer");
    peerHostName = uw::sanitize(str(peerMsg, "host"), 40);
    peerDesKnown = parseDesignation(str(peerMsg, "des"), peerDes);
    peerVersKnown = wire::parseVersions(peerMsg.getProperty("vers", var()), peerVers);
    peerTcp = static_cast<int>(whole(peerMsg, "tcp", 0));
    peerUdp = static_cast<int>(whole(peerMsg, "udp", 0));
    peerAddr.clear();
    peerTcpAddress = c->address;
    peerAddresses.clear();
    peerAddresses.add(c->address);
    readAddrs(peerMsg);
    if (const auto it = beacons.find(peerId); it != beacons.end()) {
        peerAddresses.addIfNotAlreadyThere(it->second.from);
        for (const auto& a : it->second.b.all) peerAddresses.addIfNotAlreadyThere(a);
    }
    addrSent.clear();                             // this computer's addresses go again on the session's first pass [4]
    partQueue.clear();
    if (file.paired.peerId != peerId || file.paired.host != peerHostName) {
        const auto id = peerId, host = peerHostName;
        persist([id, host](BackupFile& f) { f.paired.peerId = id; f.paired.host = host; });
    }
    computePaths(now);
    recomputeCompat();
    // the role the hello / welcome says, as a role line; [N-A] a switch-on settles here, the two computers' first word
    const int64 e = whole(peerMsg, "e", 0);
    const String r = str(peerMsg, "r");
    const bool so = flag(peerMsg, "so");
    meetPeer(r == "live", so, e, now);
    if (r == "live") {
        if (e > known) { setKnown(e); if (! so && holderOf(e) != self() && role == Role::live) demote(Cause::fenced, e, now, false, false); }
        if (e >= known || so) {
            peerWasLive = true;
            if (role == Role::boot || role == Role::ambiguous) { bootHeardLive = true; bootHeardLiveEpoch = juce::jmax(bootHeardLiveEpoch, e); }
        }
    } else {
        if (e > known) setKnown(e);
        if (role == Role::boot || role == Role::ambiguous) bootHeardOther = true;
    }
    event("paired", "info", { { "host", peerHostName }, { "designation", toString(peerDes) }, { "role", r }, { "version", peerVers.ver },
                              { "build", peerVers.build }, { "paths", static_cast<int>(paths.size()) } });
    foundLogged.insert(peerId);
    // the first lines of the session
    if (page.known) { auto v = wire::versionsVar(myVersions()); put(v, "t", "versions"); c->enqueue(1, { line(v) }); }
    sendRoleLine(lastCause);
    if (c->client) nextTimePing = now;
    if (role == Role::live) {
        if (pubTable.isObject()) {
            auto tb = msgOf("table"); put(tb, "show", pubShow); put(tb, "rev", pubRev); put(tb, "hashes", pubTable);
            c->enqueue(2, { line(tb) });
            tableSentAt = now;
        }
        if (! liveBody.empty()) c->enqueue(-1, { liveBody });
        if (! manifestBody.empty()) c->enqueue(2, { manifestBody });
    } else {
        auto have = msgOf("have");
        put(have, "show", tableShow.isNotEmpty() ? tableShow : showId);
        auto parts = obj();
        for (const auto& [k, h] : applied) put(parts, k.toRawUTF8(), h);
        put(have, "parts", parts);
        c->enqueue(1, { line(have) });
        if (ready.isObject()) { auto rd = ready.clone(); put(rd, "t", "ready"); if (auto* o = rd.getDynamicObject()) o->removeProperty("kind"); c->enqueue(-2, { line(rd) }); }
    }
    dialAttempt = 0;
    hbNow = true;
    postPeer(now);
}

void BackupPeer::State::connClosed(const std::shared_ptr<Conn>& c, double now) {
    conns.erase(std::remove(conns.begin(), conns.end(), c), conns.end());
    if (c != sess) return;
    // the TCP session went; its key stays for the heartbeats until a new pairing replaces it
    sess = nullptr;
    sessionUp = false;
    partQueue.clear();                            // a new session starts from its `have`
    if (self() == Designation::backup) nextDialAt = juce::jmin(nextDialAt, now + 0.5);
    if (fetching != nullptr) { fetchQueue.push_front(*fetching); fetching.reset(); fetchAsked = false; fetchChecked = false; }
    postPeer(now);                                // (a file being sent stops on the files thread: it sees no session)
}

// ---- the session's lines ------------------------------------------------------------------------------------------------

void BackupPeer::State::sendParts(const std::vector<String>& keys, bool full) {
    if (sess == nullptr || ! sessionUp) return;
    for (const auto& key : keys) {
        const auto it = kept.find(key);
        if (it == kept.end()) continue;
        const auto& k = it->second;
        const auto pieces = wire::cutUtf8(k.text, L().partChars);
        auto begin = msgOf("partBegin");
        put(begin, "show", pubShow); put(begin, "rev", k.rev); put(begin, "key", key); put(begin, "hash", k.hash);
        put(begin, "bytes", static_cast<int64>(k.text.size())); put(begin, "n", static_cast<int>(pieces.size()));
        sess->enqueue(2, { line(begin) });
        for (size_t i = 0; i < pieces.size(); ++i) {
            std::string body = "{\"t\":\"partData\",\"key\":";
            const auto kk = key.toStdString();
            net::appendJsonString(body, kk.data(), kk.size());
            body += ",\"rev\":" + std::to_string(k.rev) + ",\"i\":" + std::to_string(i) + ",\"data\":";
            net::appendJsonString(body, pieces[i].data(), pieces[i].size());
            body += '}';
            sess->enqueue(2, { std::move(body) });
        }
        auto end = msgOf("partEnd");
        put(end, "key", key); put(end, "rev", k.rev); put(end, "hash", k.hash); put(end, "full", full);
        sess->enqueue(2, { line(end) });
    }
}

void BackupPeer::State::onSessionLine(const std::shared_ptr<Conn>& c, const var& msg, const std::string&, double now, After& after) {
    const String t = str(msg, "t");
    if (t == "time") {
        auto reply = msgOf("timeReply");
        put(reply, "t0", msg.getProperty("t0", var()));
        put(reply, "rxMono", now);
        c->enqueue(0, { line(reply), true, true });
    } else if (t == "timeReply") {
        const double t0 = dbl(msg, "t0", 0.0), rx = dbl(msg, "rxMono", 0.0), tx = dbl(msg, "txMono", 0.0);
        const double rtt = (now - t0) - (tx - rx);
        if (rtt >= 0.0 && rtt < 5.0) {
            clockSamples.emplace_back(rtt, ((rx - t0) + (tx - now)) / 2.0);
            while (clockSamples.size() > 8) clockSamples.pop_front();
            auto best = clockSamples.front();
            for (const auto& s : clockSamples) if (s.first < best.first) best = s;
            clockOffset = best.second;
            rttMs = best.first * 1000.0;
            clockKnown = true;
            auto clock = msgOf("clock");
            put(clock, "offsetMs", clockOffset * 1000.0);
            put(clock, "rttMs", rttMs);
            c->enqueue(1, { line(clock) });
        }
    } else if (t == "clock") {
        // the BACKUP's offset is MAIN - BACKUP: from this side the peer is that much behind
        clockOffset = -dbl(msg, "offsetMs", 0.0) / 1000.0;
        rttMs = dbl(msg, "rttMs", -1.0);
        clockKnown = true;
    } else if (t == "versions") {
        peerVersKnown = wire::parseVersions(msg, peerVers);
        recomputeCompat();
    } else if (t == "addr") {
        // [4]=[8] the peer's adapters now: a cable that came up after pairing becomes a path (the next pass)
        readAddrs(msg);
    } else if (t == "role") {
        const int64 e = whole(msg, "e", 0);
        const String r = str(msg, "r");
        const bool so = flag(msg, "so");          // [N-A] a switch-on's LIVE claims no term
        meetPeer(r == "live", so, e, now);
        if (e > known) {
            setKnown(e);
            if (r == "live" && ! so && holderOf(e) != self() && role == Role::live) demote(Cause::fenced, e, now, false, false);
        }
        if (r == "live" && (e >= known || so)) {
            peerWasLive = true;
            if (role == Role::boot || role == Role::ambiguous) { bootHeardLive = true; bootHeardLiveEpoch = juce::jmax(bootHeardLiveEpoch, e); }
        } else if (r != "live" && (role == Role::boot || role == Role::ambiguous)) {
            bootHeardOther = true;
        }
    } else if (t == "takeover") {
        const int64 e = whole(msg, "e", 0);
        const String cause = str(msg, "cause");
        if (e > known && holderOf(e) != self()) {
            if (role == Role::live) {
                // a forced TAKE OVER, or a takeover this computer did not hear coming: one zero frame, no tail (R-C)
                demote(cause == "forced" ? Cause::forced : Cause::fenced, e, now, false, cause == "forced");
            } else {
                setKnown(e);
            }
            peerWasLive = true;
            lastLiveAt = now;
            if (role == Role::boot || role == Role::ambiguous) { bootHeardLive = true; bootHeardLiveEpoch = juce::jmax(bootHeardLiveEpoch, e); }
        }
    } else if (t == "handover") {
        // Y, the LIVE computer: a proposal (its epoch never fences, X14)
        const int64 e = whole(msg, "e", 0);
        const double at = dbl(msg, "atPeerMono", 0.0);
        String reason;
        if (role != Role::live) reason = "not-live";
        else if (e <= known) reason = "stale";
        else if (ho.active) reason = "busy";
        else if (str(msg, "show") != showId) reason = "show";
        else if (at - now < 0.1 || at - now > 1.0) reason = "clock";
        auto ack = msgOf("handoverAck");
        put(ack, "e", e);
        if (reason.isNotEmpty()) {
            put(ack, "ok", false);
            put(ack, "reason", reason);
        } else {
            // the engine position at T_Y, from the last push (the fire floor, A5)
            const double reading = lastPushRx - pageMono >= -0.005 && lastPushRx - pageMono <= 2.5 ? pageMono : lastPushRx;
            const double engPos = tp.isObject() ? dbl(tp, "g", 0.0) + (flag(tp, "pl") ? (at - reading) * dbl(tp, "r", 1.0) : 0.0) : 0.0;
            put(ack, "ok", true);
            put(ack, "engPos", engPos);
            put(ack, "songId", tp.isObject() ? str(tp, "s") : String());
            ho = Handover {};
            ho.active = true;
            ho.promote = false;
            ho.e = e;
            ho.at = at;
            ho.reclaim = peerDesKnown && peerDes == Designation::main;
            auto in = obj();
            put(in, "kind", "handover"); put(in, "phase", "scheduled"); put(in, "side", "demote"); put(in, "atMono", at); put(in, "epoch", e);
            inboxMsg(in);
        }
        c->enqueue(1, { line(ack) });
    } else if (t == "handoverAck") {
        if (! ho.active || ! ho.promote || ho.acked || whole(msg, "e", -1) != ho.e) return;
        if (! flag(msg, "ok")) {
            event("handover-failed", "warn", { { "why", "refused" }, { "reason", str(msg, "reason") }, { "reclaim", ho.reclaim }, { "host", peerHostName } });
            auto in = obj();
            put(in, "kind", "handover"); put(in, "phase", "aborted"); put(in, "side", "promote"); put(in, "atMono", ho.at); put(in, "epoch", ho.e);
            inboxMsg(in);
            ho = Handover {};
            return;
        }
        ho.acked = true;
        ho.fireSong = str(msg, "songId");
        ho.fireSec = dbl(msg, "engPos", 0.0);
        auto in = obj();
        put(in, "kind", "handover"); put(in, "phase", "scheduled"); put(in, "side", "promote"); put(in, "atMono", ho.at); put(in, "epoch", ho.e);
        auto floor = obj(); put(floor, "songId", ho.fireSong); put(floor, "sec", ho.fireSec);
        put(in, "fireFloor", floor);
        inboxMsg(in);
    } else if (t == "handoverAbort") {
        if (ho.active && ! ho.promote && whole(msg, "e", -1) == ho.e) {
            if (ho.demoted) {
                // [25]=[44] called off after T (its ack came late): nobody would be LIVE until the 3 s fallback - this
                // computer takes the show back now
                takeBack(now);
            } else {
                auto in = obj();
                put(in, "kind", "handover"); put(in, "phase", "aborted"); put(in, "side", "demote"); put(in, "atMono", ho.at); put(in, "epoch", ho.e);
                inboxMsg(in);
                ho = Handover {};
            }
        }
    } else if (t == "bye") {
        onBye(str(msg, "reason"), whole(msg, "e", 0), flag(msg, "wasLive"), now);
        c->closing = true;
        c->closeAt = now + 0.25;
    } else if (t == "live") {
        auto in = obj();
        put(in, "kind", "live"); put(in, "lv", msg.getProperty("lv", var())); put(in, "state", msg.getProperty("state", var()));
        inboxMsg(in);
    } else if (t == "table") {
        tableShow = str(msg, "show");
        tableRev = whole(msg, "rev", 0);
        table = msg.getProperty("hashes", var());
        auto in = obj();
        put(in, "kind", "table"); put(in, "show", tableShow); put(in, "rev", tableRev); put(in, "hashes", table);
        inboxMsg(in);
    } else if (t == "partBegin") {
        Inbound ib;
        ib.hash = str(msg, "hash"); ib.show = str(msg, "show"); ib.rev = whole(msg, "rev", 0); ib.n = static_cast<int>(whole(msg, "n", 0));
        ib.text.reserve(static_cast<size_t>(juce::jlimit(static_cast<int64>(0), static_cast<int64>(64) << 20, whole(msg, "bytes", 0))));
        inbound[str(msg, "key")] = std::move(ib);
    } else if (t == "partData") {
        const auto it = inbound.find(str(msg, "key"));
        if (it == inbound.end() || whole(msg, "i", -1) != it->second.got) { if (it != inbound.end()) inbound.erase(it); return; }
        it->second.text += str(msg, "data").toStdString();
        ++it->second.got;
    } else if (t == "partEnd") {
        const String key = str(msg, "key");
        const auto it = inbound.find(key);
        if (it == inbound.end() || it->second.got != it->second.n || str(msg, "hash") != it->second.hash) { if (it != inbound.end()) inbound.erase(it); return; }
        auto ib = std::move(it->second);
        inbound.erase(it);
        ib.full = flag(msg, "full");
        lastPartAt = now;
        const File dir = S().tempDir != File() ? S().tempDir.getChildFile("parts") : File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture-backup").getChildFile("parts");
        const File f = dir.getChildFile(String(++partCounter) + ".json");
        const File old = servedParts.count(key) != 0 ? servedParts[key].file : File();
        servedParts[key] = { f, ib.hash };
        after.push_back([this, f, old, key, ib = std::move(ib)] {
            f.getParentDirectory().createDirectory();
            if (old != File()) old.deleteFile();
            if (! f.replaceWithData(ib.text.data(), ib.text.size())) return;
            const String url = S().serveFile ? S().serveFile(f) : f.getFullPathName();
            auto part = obj();
            put(part, "key", key); put(part, "hash", ib.hash); put(part, "rev", ib.rev); put(part, "full", ib.full);
            put(part, "url", url); put(part, "bytes", static_cast<int64>(ib.text.size()));
            auto in = obj();
            put(in, "kind", "parts");
            put(in, "parts", Array<var> { part });
            std::lock_guard<std::mutex> g(m);
            inboxMsg(in);
        });
    } else if (t == "request") {
        // LIVE: the STANDBY asked - parts native keeps are sent at once; the rest goes to the page
        const String kind = str(msg, "kind");
        std::vector<String> keys, missing;
        if (kind == "parts")
            if (const auto* list = msg.getProperty("keys", var()).getArray())
                for (const auto& k : *list) (kept.count(k.toString()) != 0 ? keys : missing).push_back(k.toString());
        if (kind == "parts" && missing.empty()) { queueParts(keys, false); return; }
        if (kind == "manifest" && ! manifestBody.empty()) { c->enqueue(2, { manifestBody }); return; }
        queueParts(keys, false);
        auto req = obj();
        put(req, "kind", kind);
        if (kind == "parts") { Array<var> ks; for (const auto& k : missing) ks.add(k); put(req, "keys", ks); }
        auto in = obj();
        put(in, "kind", "request"); put(in, "request", req);
        inboxMsg(in);
    } else if (t == "applied") {
        if (const auto* list = msg.getProperty("parts", var()).getArray())
            for (const auto& p : *list) if (flag(p, "ok")) peerApplied[str(p, "key")] = str(p, "hash");
    } else if (t == "have") {
        // after (re)pairing: every part whose hash differs goes again; another show (or nothing kept) asks the page
        const String show = str(msg, "show");
        const auto parts = msg.getProperty("parts", var());
        std::vector<String> keys;
        for (const auto& [k, kp] : kept) if (show != pubShow || parts.getProperty(k, var()).toString() != kp.hash) keys.push_back(k);
        if (! kept.empty()) queueParts(keys, show != pubShow);
        if (kept.empty() || show != pubShow) {
            auto req = obj(); put(req, "kind", "full");
            auto in = obj(); put(in, "kind", "request"); put(in, "request", req);
            inboxMsg(in);
        }
    } else if (t == "manifest") {
        std::string body = wire::jsonOf(msg);
        const File dir = S().tempDir != File() ? S().tempDir : File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture-backup");
        const File f = dir.getChildFile("manifest-" + String(++partCounter) + ".json");
        after.push_back([this, f, body = std::move(body)] {
            f.getParentDirectory().createDirectory();
            if (! f.replaceWithData(body.data(), body.size())) return;
            const String url = S().serveFile ? S().serveFile(f) : f.getFullPathName();
            auto in = obj();
            put(in, "kind", "manifest");
            put(in, "url", url);
            std::lock_guard<std::mutex> g(m);
            inboxMsg(in);
        });
    } else if (t == "fileGet") {
        // LIVE: only offered files are served, by their hash
        const String id = str(msg, "id"), songId = str(msg, "songId"), rel = str(msg, "rel"), sha = str(msg, "sha256");
        const Offer* hit = nullptr;
        for (const auto& o : offers) if (o.songId == songId && o.rel == rel && o.hashed && o.sha256 == sha) hit = &o;
        if (hit == nullptr) {
            auto err = msgOf("fileErr"); put(err, "id", id); put(err, "reason", "not-offered");
            c->enqueue(1, { line(err) });
        } else {
            sendJobs.push_back({ id, songId, rel, sha, hit->path, hit->size });
        }
    } else if (t == "fileBegin") {
        if (fetching == nullptr || str(msg, "id") != fetching->id) return;
        const auto item = *fetching;
        const int64 size = whole(msg, "size", -1);
        const String sha = str(msg, "sha256");
        after.push_back([this, item, size, sha, now] {
            bool ok;
            {
                std::lock_guard<std::mutex> g(inLock);
                ok = size == item.size && sha == item.sha256 && incoming.begin(File(item.dst), uw::makeNonce().substring(0, 8), size, sha);
                incomingId = ok ? item.id : String();
                incomingSha = sha.toStdString();
            }
            if (! ok) { std::lock_guard<std::mutex> g(m); recordIncoming(item.id, size != item.size || sha != item.sha256 ? "sha-mismatch" : "io", 0, now); }
        });
    } else if (t == "fileEnd") {
        const String id = str(msg, "id"), sha = str(msg, "sha256");
        after.push_back([this, id, sha, now] {
            String reason = "io";
            int64 bytes = 0;
            {
                std::lock_guard<std::mutex> g(inLock);
                if (incomingId != id) return;
                bytes = incoming.written();
                const auto r = incoming.finish(sha);   // checks the hash and renames into place - never over a file there
                reason = files::Incoming::reason(r);
                incomingId.clear();
            }
            std::lock_guard<std::mutex> g(m);
            recordIncoming(id, reason, bytes, now);
        });
    } else if (t == "fileErr") {
        if (fetching != nullptr && str(msg, "id") == fetching->id) {
            auto f = obj();
            put(f, "songId", fetching->songId); put(f, "kind", fetching->kind); put(f, "rel", fetching->rel); put(f, "dst", fetching->dst);
            put(f, "sha256", fetching->sha256); put(f, "reason", str(msg, "reason"));
            filesFailed.add(f);
            filesLastError = str(msg, "reason");
            fetching.reset();
            postFiles();
        }
    } else if (t == "ready") {
        auto rd = msg.clone();
        if (auto* o = rd.getDynamicObject()) { o->removeProperty("t"); o->removeProperty("sid"); o->removeProperty("s"); }
        peerReady = rd;
    } else if (t == "error") {
        event("refused-network", "warn", { { "why", str(msg, "code") } });
    }
}

// ---- files (1.4.17) -----------------------------------------------------------------------------------------------------

void BackupPeer::State::onFd(const var& msg) {
    // the net thread, no m: a chunk of the file being fetched; its hash is checked at its end
    const String id = str(msg, "id");
    std::string data;
    if (! files::base64Decode(str(msg, "data").toStdString(), data)) return;
    bool failed = false;
    {
        std::lock_guard<std::mutex> g(inLock);
        if (id != incomingId) return;
        if (! incoming.write(data.data(), data.size())) { incoming.abort(); incomingId.clear(); failed = true; }
    }
    bytesIn += static_cast<int64>(data.size());
    if (failed) { std::lock_guard<std::mutex> g(m); recordIncoming(id, "size", 0, mono()); }
}

void BackupPeer::State::recordIncoming(const String& id, const String& reason, int64 bytes, double) {
    if (fetching == nullptr || fetching->id != id) return;
    auto item = obj();
    put(item, "songId", fetching->songId); put(item, "kind", fetching->kind); put(item, "rel", fetching->rel);
    put(item, "dst", fetching->dst); put(item, "sha256", fetching->sha256);
    if (reason.isEmpty() || reason == "have") {
        filesDone.add(item);
        ++doneFiles;
    } else {
        put(item, "reason", reason);
        filesFailed.add(item);
        filesLastError = reason;
    }
    juce::ignoreUnused(bytes);
    fetching.reset();
    fetchAsked = fetchChecked = false;
    postFiles();
}

void BackupPeer::State::postFiles() {
    int64 left = 0;
    for (const auto& q : fetchQueue) left += q.size;
    if (fetching != nullptr) left += fetching->size;
    auto msg = obj();
    put(msg, "kind", "files");
    put(msg, "queued", static_cast<int>(fetchQueue.size()) + (fetching != nullptr ? 1 : 0));
    put(msg, "done", filesDone);
    put(msg, "failed", filesFailed);
    put(msg, "bytesLeft", left);
    put(msg, "rateBps", rateBps);
    inboxMsg(msg);
    filesDone.clear();
    filesFailed.clear();
}

void BackupPeer::State::stepFiles(double now) {
    if (dead.load()) return;
    // the receive rate, once a second
    if (now - rateSince >= 1.0) {
        const int64 b = bytesIn.load();
        std::lock_guard<std::mutex> g(m);
        rateBps = rateSince > 0.0 ? static_cast<double>(b - rateBytes) / (now - rateSince) : 0.0;
        rateBytes = b;
        rateSince = now;
    }

    // ---- LIVE: hash what the page offered (cached by path + size + mtime), then the manifest
    String homeNow;
    Offer next;
    bool haveNext = false, playing = false;
    {
        std::lock_guard<std::mutex> g(m);
        if (! running) return;
        homeNow = home;
        playing = pl;
        for (const auto& o : offers) if (! o.hashed && ! o.failed) { next = o; haveNext = true; break; }
    }
    if (homeNow != hashCacheFor) {
        hashCacheFor = homeNow;
        hashCache.setFile(homeNow.isNotEmpty() && File::isAbsolutePath(homeNow) ? File(homeNow).getChildFile("Backup").getChildFile("sha-cache.json") : File());
    }
    if (haveNext) {
        const File f(next.path);
        String sha;
        if (f.existsAsFile() && ! hashCache.lookup(f, sha)) {
            // paced like a send while the show plays, cancelled when the service stops
            const double bps = playing ? L().filePlayingBps : L().fileStoppedBps;
            const double started = monoNow();
            const bool threaded = S().runThreads;
            sha = files::hashFile(f, [&](int64 done) {
                if (exitThreads.load() || dead.load()) return false;
                if (threaded) {
                    const double ahead = static_cast<double>(done) / bps - (monoNow() - started);
                    if (ahead > 0.002) std::this_thread::sleep_for(std::chrono::duration<double>(juce::jmin(ahead, 0.2)));
                }
                return true;
            });
            if (sha.length() == 64) hashCache.store(f, sha);
        }
        std::lock_guard<std::mutex> g(m);
        for (auto& o : offers)
            if (o.path == next.path && ! o.hashed && ! o.failed) {
                if (sha.length() == 64) { o.sha256 = sha; o.hashed = true; } else o.failed = true;
            }
        return;                                   // one file a step: the next step sends, fetches, hashes on
    }
    bool saveCache = false;
    {
        std::lock_guard<std::mutex> g(m);
        if (offersChanged) {
            offersChanged = false;
            saveCache = true;
            // one manifest of the whole offer: per song, in the order offered
            Array<var> songs;
            std::map<String, int> index;
            for (const auto& o : offers) {
                if (! o.hashed) continue;
                if (index.count(o.songId) == 0) {
                    auto s = obj();
                    put(s, "id", o.songId); put(s, "sha", o.sha); put(s, "title", o.title);
                    if (o.channel.isNotEmpty()) put(s, "channel", o.channel);
                    put(s, "files", Array<var>());
                    index[o.songId] = songs.size();
                    songs.add(s);
                }
                auto fileV = obj();
                put(fileV, "kind", o.kind); put(fileV, "rel", o.rel); put(fileV, "size", o.size); put(fileV, "sha256", o.sha256);
                songs.getReference(index[o.songId]).getProperty("files", var()).getArray()->add(fileV);
            }
            auto manifest = msgOf("manifest");
            put(manifest, "show", offerShow);
            put(manifest, "songs", songs);
            manifestBody = line(manifest);
            if (sess != nullptr && sessionUp && role == Role::live) sess->enqueue(2, { manifestBody });
        }
    }
    if (saveCache) hashCache.save();

    // ---- LIVE: stream what the STANDBY asked for, paced (8 MiB/s while this computer plays, 32 MiB/s stopped)
    std::shared_ptr<Conn> c;
    double bps = L().fileStoppedBps;
    std::unique_ptr<SendJob> start;
    {
        std::lock_guard<std::mutex> g(m);
        c = sessionUp ? sess : nullptr;
        bps = pl ? L().filePlayingBps : L().fileStoppedBps;
        if (c != nullptr && sending == nullptr && ! sendJobs.empty()) { start = std::make_unique<SendJob>(sendJobs.front()); sendJobs.pop_front(); }
    }
    if (c == nullptr) sending.reset();
    if (start != nullptr && c != nullptr) {
        auto s = std::make_unique<Sending>();
        s->job = *start;
        s->in = std::make_unique<juce::FileInputStream>(File(start->path));
        if (! s->in->openedOk() || s->in->getTotalLength() != start->size) {
            auto err = msgOf("fileErr"); put(err, "id", start->id); put(err, "reason", "io");
            c->enqueue(1, { line(err) });
        } else {
            auto begin = msgOf("fileBegin"); put(begin, "id", start->id); put(begin, "size", start->size); put(begin, "sha256", start->sha256);
            c->enqueue(3, { line(begin) });
            s->pacer.start(now);
            sending = std::move(s);
            std::lock_guard<std::mutex> g(m);
            sendingRel = start->rel;
        }
    }
    if (sending != nullptr && c != nullptr) {
        const size_t chunk = L().chunkBytes;
        std::vector<char> buf(chunk);
        for (int i = 0; i < 64; ++i) {
            const int64 left = sending->job.size - sending->in->getPosition();
            if (left <= 0) {
                auto end = msgOf("fileEnd"); put(end, "id", sending->job.id); put(end, "sha256", sending->job.sha256);
                c->enqueue(3, { line(end) });
                sending.reset();
                std::lock_guard<std::mutex> g(m);
                sendingRel.clear();
                break;
            }
            if (c->queuedFiles() > 4 * chunk) break;          // a short files lane: the pacing does the rest
            const int64 want = juce::jmin(static_cast<int64>(chunk), left);
            if (sending->pacer.allowance(now, bps, static_cast<int64>(chunk)) < want) break;
            const int n = sending->in->read(buf.data(), static_cast<int>(want));
            if (n <= 0) {
                auto err = msgOf("fileErr"); put(err, "id", sending->job.id); put(err, "reason", "io");
                c->enqueue(1, { line(err) });
                sending.reset();
                break;
            }
            std::string body = "{\"t\":\"fd\",\"id\":";
            const auto id = sending->job.id.toStdString();
            net::appendJsonString(body, id.data(), id.size());
            body += ",\"i\":" + std::to_string(sending->i++) + ",\"data\":\"" + files::base64Encode(buf.data(), static_cast<size_t>(n)) + "\"}";
            c->enqueue(3, { std::move(body), false });
            sending->pacer.spent(n);
        }
    }

    // ---- STANDBY: the next file the page asked for; its destination is checked first (never over a file there)
    std::unique_ptr<Fetch> check;
    {
        std::lock_guard<std::mutex> g(m);
        if (fetching == nullptr && sessionUp && ! fetchQueue.empty()) {
            fetching = std::make_unique<Fetch>(fetchQueue.front());
            fetchQueue.pop_front();
            fetchChecked = fetchAsked = false;
        }
        if (fetching != nullptr && ! fetchChecked) { check = std::make_unique<Fetch>(*fetching); homeNow = home; }
        // two minutes with nothing coming, however long the file takes (a big one over a slow link) [0.64.0]
        if (const int64 b = bytesIn.load(); b != fetchBytes) { fetchBytes = b; fetchHeardAt = now; }
        if (fetching != nullptr && fetchAsked && now - fetchHeardAt > 120.0) recordIncoming(fetching->id, "timeout", 0, now);
    }
    if (check != nullptr) {
        const String verdict = files::checkDestination(File(check->dst), File(homeNow), check->sha256);
        std::lock_guard<std::mutex> g(m);
        if (fetching == nullptr || fetching->id != check->id) return;
        fetchChecked = true;
        if (verdict.isNotEmpty()) { recordIncoming(check->id, verdict, 0, now); return; }
        if (sess == nullptr || ! sessionUp) return;
        auto get = msgOf("fileGet");
        put(get, "id", check->id); put(get, "songId", check->songId); put(get, "rel", check->rel); put(get, "sha256", check->sha256);
        sess->enqueue(1, { line(get) });
        fetchAsked = true;
        fetchHeardAt = now;
    }
}

// ---- the net thread's step ----------------------------------------------------------------------------------------------

void BackupPeer::State::stepNet(double now, bool threaded) {
    if (dead.load()) return;
    // the designated MAIN listens (non-blocking listeners: only a ready one is accepted from)
    std::vector<std::unique_ptr<juce::StreamingSocket>> accepted;
    {
        std::lock_guard<std::mutex> g(listenLock);
        for (auto& l : listeners) {
            if (l.socket == nullptr) continue;
            const int fd = l.socket->getRawSocketHandle();
            for (int i = 0; i < 8; ++i) {
                if ((net::waitIo(fd, false, 0) & 1) == 0) break;
                std::unique_ptr<juce::StreamingSocket> c(l.socket->waitForNextConnection());
                if (c == nullptr) break;
                accepted.push_back(std::move(c));
            }
        }
    }
    for (auto& c : accepted) accept(std::move(c), now);
    if (now >= rebindAt) { rebindAt = now + 10.0; rebindListeners(); }
    bool wantDial = false;
    {
        std::lock_guard<std::mutex> g(m);
        if (! running) return;
        wantDial = self() == Designation::backup && listenUntil < 0.0 && tokenIdHex.isNotEmpty() && sess == nullptr && now >= nextDialAt
                && std::none_of(conns.begin(), conns.end(), [](const std::shared_ptr<Conn>& c) { return c->client && ! c->dead.load(); });
        if (sess != nullptr && sessionUp) {
            // the client's clock (1.4.7); the LIVE side's table every 5 s
            if (sess->client && now >= nextTimePing) {
                nextTimePing = now + L().timePingMs / 1000.0;
                auto t = msgOf("time");
                put(t, "t0", now);
                sess->enqueue(0, { line(t) });
            }
            pumpParts();                          // [42] more of the part stream as the session drains it
            if (role == Role::live && pubTable.isObject() && now - tableSentAt >= 5.0 && partQueue.empty()) {
                tableSentAt = now;
                auto tb = msgOf("table"); put(tb, "show", pubShow); put(tb, "rev", pubRev); put(tb, "hashes", pubTable);
                sess->enqueue(2, { line(tb) });
            }
        }
    }
    if (wantDial) dial(now, threaded);
    std::vector<std::shared_ptr<Conn>> list;
    { std::lock_guard<std::mutex> g(m); list = conns; }
    for (auto& c : list) connIo(c, now);
    {
        std::lock_guard<std::mutex> g(m);
        for (auto& c : list) {
            if (! c->dead.load()) {
                // the handshake's deadlines (2 s for the hello, 2 s for the proof); after pairing, silence; a queue that never drains
                const double age = (now - c->stageAt) * 1000.0;
                const bool late = (c->stage == Conn::Stage::hello && age > L().helloDeadlineMs)
                               || (c->stage == Conn::Stage::proof && age > L().proofDeadlineMs)
                               || ((c->stage == Conn::Stage::challenge || c->stage == Conn::Stage::welcome) && age > L().helloDeadlineMs + L().proofDeadlineMs);
                if (late && ! c->closing) { if (c->client) c->close(); else refuse(c, "auth", "pairing did not finish in time"); }
                if (c->stage == Conn::Stage::up && c == sess && (now - lastTcpAt) * 1000.0 > L().tcpSilentMs) c->close();
                if (c->queued() > L().maxQueuedBytes) c->close();
                if (c->closing && (now >= c->closeAt || ! c->hasQueued())) c->close();
            }
            if (c->dead.load()) connClosed(c, now);
        }
    }
    drain();
}

// ---- sockets and threads ------------------------------------------------------------------------------------------------


bool BackupPeer::State::openSockets(String& error, double now, bool tcp) {
    BackupFile f;
    { std::lock_guard<std::mutex> g(m); f = file; }
    std::vector<NetInterface> list;
    if (S().interfaces) list = S().interfaces();
    {
        std::lock_guard<std::mutex> g(m);
        ifaces = list;
        ifacesAt = now;
    }
    // UDP: one socket on 0.0.0.0:udpPort - beacons in, heartbeats and bye in and out ([49] a port another program holds
    // is in use, though Windows would let a second socket share it)
    auto u = std::make_unique<juce::DatagramSocket>(true);
    if (! udpPortFree(f.udpPort) || ! u->bindToPort(f.udpPort)) {
        error = "UDP port " + String(f.udpPort) + " is in use on this computer";
        std::lock_guard<std::mutex> g(m);
        setListen("port-in-use", error);
        return false;
    }
    quietIcmp(*u);                                // a datagram to a closed port must not turn the next read into an error
    const int boundUdp = u->getBoundPort();
    { std::lock_guard<std::mutex> g(udpLock); udp = std::move(u); }
    StringArray listenIps;
    String code;
    {
        std::lock_guard<std::mutex> g(m);
        udpBound = boundUdp;
        for (const auto& a : pathAdapters()) listenIps.addIfNotAlreadyThere(ipText(a.ip));
        if (f.iface != "wired" && f.iface != "all" && f.iface.isNotEmpty() && listenIps.isEmpty()) code = "interface-missing";
        listening = listenIps.isEmpty() ? StringArray("127.0.0.1") : listenIps;
        setListen(code, code.isNotEmpty() ? "the network adapter " + f.iface + " is not up" : String());
    }
    return ! tcp || openTcp(error);
}

bool BackupPeer::State::openTcp(String& error) {
    // TCP: the designated MAIN listens on its path adapters and this computer (every adapter with "all")
    BackupFile f;
    StringArray addrs;
    {
        std::lock_guard<std::mutex> g(m);
        f = file;
        if (f.designation != Designation::main) { tcpBound = 0; return true; }
        if (f.iface == "all") addrs.add(String());
        else { for (const auto& a : pathAdapters()) addrs.addIfNotAlreadyThere(ipText(a.ip)); addrs.addIfNotAlreadyThere("127.0.0.1"); }
    }
    const auto failed = [&](const String& text) {
        error = text;
        std::lock_guard<std::mutex> g(m);
        setListen("port-in-use", error);
        return false;
    };
    if (f.tcpPort > 0) {
        // anything that answers on the port owns it (Windows lets a second listener bind a port another holds)
        juce::StreamingSocket probe;
        if (probe.connect("127.0.0.1", f.tcpPort, 200)) return failed("TCP port " + String(f.tcpPort) + " is in use on this computer");
    }
    std::vector<Listen> made;
    int port = f.tcpPort;
    for (const auto& a : addrs) {
        auto sock = std::make_unique<juce::StreamingSocket>();
        if (! sock->createListener(port, a)) continue;    // an adapter that went: the others still listen
        if (port == 0) port = sock->getBoundPort();
        net::setNonBlocking(sock->getRawSocketHandle());
        made.push_back({ std::move(sock), a.isEmpty() ? String("0.0.0.0") : a });
    }
    if (made.empty()) return failed("StruKture could not listen on TCP port " + String(f.tcpPort));
    {
        std::lock_guard<std::mutex> g(listenLock);
        for (auto& l : made) listeners.push_back(std::move(l));
    }
    std::lock_guard<std::mutex> g(m);
    tcpBound = port;
    if (listenCode == "port-in-use") setListen({}, {});   // a retry that worked [46]
    return true;
}

/** every 10 s on the MAIN: a path adapter that has an address no listener holds (DHCP moved it, a cable came up) gets
 *  one on the same port; an adapter picked by hand is followed by its name (the UNREAL rule) */
void BackupPeer::State::rebindListeners() {
    StringArray want;
    int port = 0;
    {
        std::lock_guard<std::mutex> g(m);
        if (! running || file.designation != Designation::main || tcpBound <= 0 || file.iface == "all") return;
        port = tcpBound;
        const auto adapters = pathAdapters();
        for (const auto& a : adapters) want.addIfNotAlreadyThere(ipText(a.ip));
        std::array<uint8_t, 4> ip {};
        if (uw::parseIpv4(file.iface, ip) && file.ifaceName.isNotEmpty())
            for (const auto& a : adapters)
                if (a.name == file.ifaceName && ipText(a.ip) != file.iface) {
                    const String moved = ipText(a.ip);
                    persist([moved](BackupFile& f) { f.iface = moved; });
                }
        listening = want.isEmpty() ? StringArray("127.0.0.1") : want;
    }
    StringArray have;
    {
        std::lock_guard<std::mutex> g(listenLock);
        for (const auto& l : listeners) have.add(l.address);
    }
    for (const auto& ip : want) {
        if (have.contains(ip)) continue;
        auto sock = std::make_unique<juce::StreamingSocket>();
        if (! sock->createListener(port, ip)) continue;
        net::setNonBlocking(sock->getRawSocketHandle());
        std::lock_guard<std::mutex> g(listenLock);
        listeners.push_back({ std::move(sock), ip });
    }
}

void BackupPeer::State::closeSockets() {
    {
        std::lock_guard<std::mutex> g(listenLock);
        for (auto& l : listeners) if (l.socket != nullptr) l.socket->close();
        listeners.clear();
    }
    std::vector<std::shared_ptr<Conn>> list;
    {
        std::lock_guard<std::mutex> g(m);
        list = conns;
        conns.clear();
        sess = nullptr;
        sessionUp = false;
        tcpBound = 0;
    }
    for (auto& c : list) c->close();
    std::lock_guard<std::mutex> g(udpLock);
    if (udp != nullptr) udp->shutdown();
    udp.reset();
    sendSocks.clear();
}
void BackupPeer::State::startThreads() {
    if (! S().runThreads) return;
    exitThreads = false;
    std::lock_guard<std::mutex> g(threadsLock);
    peerT = std::make_unique<FnThread>("StruKture backup peer", [this](FnThread& th) {
        while (! th.threadShouldExit() && ! exitThreads.load()) {
            stepPeer(mono());
            drain();
            peerWake.wait(ho.active ? 5 : 10);
        }
    });
    netT = std::make_unique<FnThread>("StruKture backup net", [this](FnThread& th) {
        while (! th.threadShouldExit() && ! exitThreads.load()) {
            stepNet(mono(), true);
            juce::Thread::sleep(2);
        }
    });
    filesT = std::make_unique<FnThread>("StruKture backup files", [this](FnThread& th) {
        while (! th.threadShouldExit() && ! exitThreads.load()) {
            stepFiles(mono());
            drain();
            juce::Thread::sleep(sending != nullptr ? 2 : 10);
        }
    });
    peerT->startThread(juce::Thread::Priority::high);
    netT->startThread();
    filesT->startThread(juce::Thread::Priority::low);
}

void BackupPeer::State::stopThreads(bool wait) {
    exitThreads = true;
    peerWake.signal();
    std::unique_ptr<FnThread> p, n, f;
    {
        std::lock_guard<std::mutex> g(threadsLock);
        p = std::move(peerT);
        n = std::move(netT);
        f = std::move(filesT);
    }
    for (auto* t : { p.get(), n.get(), f.get() }) if (t != nullptr) t->signalThreadShouldExit();
    if (! wait) return;
    p.reset();                                    // each is joined in FnThread's destructor
    n.reset();
    f.reset();
}

/** BACKUP on with the gate open: LIVE at once when this computer sent show output in the last 2 s - claiming no term
 *  ([N-A] an unheard claimant always loses: the first LIVE peer it hears is the show and it stands down, claiming
 *  nothing; when both were switched on, the designated MAIN stays, [27]=[48]; meetPeer) - else held and the boot decision
 *  runs (1.4.16). [1] A BACKUP that was never paired has no show of its own to keep: it is held and stands by, unarmed,
 *  until it is paired. m held. */
void BackupPeer::State::enableNow(double now, bool recentOutput) {
    if (! running) return;
    const Role from = role;
    const bool live = recentOutput && ! (self() == Designation::backup && file.paired.peerId.isEmpty());
    if (live) {
        setRole(Role::live, Cause::enable);
        switchedOn = true;
        showAdapters.clear();                      // a LIVE term of its own (1.4.11)
        sn = -1;
        persist([](BackupFile& f) { f.lastRole = Role::live; });
        Effect rel; rel.kind = Effect::Kind::release; rel.at = now; fx(rel);
        Effect rc; rc.kind = Effect::Kind::role; rc.change = change(Role::live, from, known, Cause::enable, now); fx(rc);
        sendRoleLine(Cause::enable);
        bootDecision = "live: it was sending the show";
    } else {
        Effect h; h.kind = Effect::Kind::hold; h.at = now; fx(h);
        setRole(Role::boot, Cause::enable);
        bootAt = now;
        bootHeardLive = bootHeardOther = bootHeardBeaconLive = false;
        Effect rc; rc.kind = Effect::Kind::role; rc.change = change(Role::boot, from, known, Cause::enable, now); fx(rc);
    }
    event("enabled", "info", { { "designation", toString(self()) }, { "live", live } });
    hbNow = true;
}

// ---- the status (1.6.5, scripts/tests/backup_status.json) ---------------------------------------------------------------

var BackupPeer::State::statusVar(int64 since) const {
    const double now = mono();
    const int64 holdsSeq = gate.generation();      // [35] before the holds below: they are never older than it says
    const auto f = config.get();
    const bool isCorrupt = config.corrupt();
    const String writeError = config.writeError();
    const auto counts = gate.counts();
    std::lock_guard<std::mutex> g(m);
    const bool enabled = f.enabled || isCorrupt;
    const bool standby = role == Role::standby;
    const bool armedNow = standby && arm.armed() && selfHealthy;
    auto o = obj();
    put(o, "ok", true);
    put(o, "native", true);
    put(o, "enabled", enabled);
    put(o, "corrupt", isCorrupt);
    put(o, "designation", toString(f.designation));
    put(o, "designationSet", f.designationSet);
    put(o, "role", enabled ? toString(role) : "off");
    put(o, "since", hasRoleSince ? var(roleSinceWall) : var());
    const int64 epoch = running ? pageEpoch() : juce::jmax(known, f.epoch);
    put(o, "epoch", epoch);
    put(o, "term", termOf(epoch));
    const bool watching = standby && wr.watch != Watch::none;
    put(o, "watch", toString(watching ? wr.watch : Watch::none));
    put(o, "quietMs", watching ? ms(wr.quietMs) : var(0));
    put(o, "limitMs", watching ? wr.limitMs : L().quietMs);
    put(o, "cause", watching ? String(toString(wr.cause)) : String());
    put(o, "veto", toString(standby ? veto : Veto::none));
    put(o, "armed", armedNow);
    put(o, "armedSinceMs", armedNow ? var(wallAt(arm.armedAt(), now)) : var());
    String why;
    if (! enabled) why = "off";
    else if (armedNow) why = "";
    else if (compat == Compat::refused) why = "versions";
    else if (! peerWasLive || peerOff) why = peerOff ? (arm.whyNot() == "token" ? "token" : "off") : "never-live";
    else if (standby && ! selfHealthy) why = "page";
    else if (arm.whyNot() == "show-changed" && ! inSync) why = "show-changed";
    else why = "not-in-sync";
    put(o, "armWhyNot", why);
    put(o, "inSync", standby && inSync);
    put(o, "inSyncForMs", standby && inSync ? ms(arm.inSyncForMs(now)) : var(0));
    put(o, "compat", toString(compat));
    put(o, "compatWhy", compatWhy);
    put(o, "token", f.token);
    put(o, "tokenId", f.tokenId);
    put(o, "tokenError", isCorrupt ? String("backup.json could not be read") : writeError);
    put(o, "tcpPort", tcpBound > 0 ? tcpBound : f.tcpPort);
    put(o, "udpPort", udpBound > 0 ? udpBound : f.udpPort);
    put(o, "iface", f.iface);
    put(o, "ifaceName", f.ifaceName);
    put(o, "peerAddress", f.peerAddress);
    put(o, "allowRouted", f.allowRouted);
    put(o, "standbyAudio", toString(f.standbyAudio));
    put(o, "listening", running ? strings(listening) : var(Array<var>()));
    put(o, "listenError", listenError);
    put(o, "listenCode", listenCode);
    // [S4] the path adapters (the iface rule) Windows calls Public, by name - a Wi-Fi on a public hotspot is none of the
    // pair's business; the page names one only while the other computer is heard on another path
    StringArray publicNames;
    for (const auto& a : pathAdapters()) {
        const String ip = ipText(a.ip);
        const auto c = categoryByIp.find(ip);
        if (c == categoryByIp.end() || c->second != "public") continue;
        const auto* p = pathFrom(ip);
        publicNames.addIfNotAlreadyThere(p != nullptr ? p->name : a.name.isNotEmpty() ? a.name : ip);
    }
    put(o, "publicAdapters", strings(publicNames));
    put(o, "muteAvailable", var());
    put(o, "muted", false);
    put(o, "windowSpeed", "off");

    // the other computer: the session's, else the beacon that names it best
    const Heard* beacon = nullptr;
    for (const auto& [id, b] : beacons) {
        const bool pairedB = f.paired.peerId.isNotEmpty() && id == f.paired.peerId;
        const bool oursB = b.b.tok == tokenIdHex;
        if (b.b.des == f.designation) continue;
        if (beacon == nullptr || pairedB || (oursB && beacon->b.tok != tokenIdHex) || (b.at > beacon->at && (oursB || beacon->b.tok != tokenIdHex)))
            beacon = &b;
    }
    const bool fromSession = sessionUp || haveHb || peerId.isNotEmpty();
    if (running && (fromSession || beacon != nullptr)) {
        auto p = obj();
        const double hbAge = haveHb ? (now - hbRxAt) * 1000.0 : -1.0;
        // [58] heard = something of it arrived within the quiet limit (a heartbeat, a TCP line, a beacon) - a session a dead
        // peer never closed (no FIN: 20 s) is no word of it
        const double heardAt = std::max({ peerHeardAt, lastTcpAt, beacon != nullptr ? beacon->at : -1.0e9 });
        const bool hbFresh = haveHb && hbAge < L().quietMs;
        const Versions& v = fromSession && peerVersKnown ? peerVers : (beacon != nullptr ? beacon->b.vers : peerVers);
        put(p, "heard", (now - heardAt) * 1000.0 < L().quietMs);
        put(p, "paired", sessionUp);
        put(p, "designation", toString(fromSession && peerDesKnown ? peerDes : (beacon != nullptr ? beacon->b.des : peerDes)));
        put(p, "host", fromSession && peerHostName.isNotEmpty() ? peerHostName : (beacon != nullptr ? beacon->b.host : String()));
        put(p, "version", v.ver);
        put(p, "build", v.build);
        put(p, "proto", v.proto);
        put(p, "sch", v.page.known ? var(v.page.sch) : var());
        put(p, "anv", v.page.known ? var(v.page.anv) : var());
        put(p, "ev", v.page.known ? var(v.page.ev) : var());
        put(p, "lf", v.page.known ? var(v.page.lf) : var());
        put(p, "role", haveHb ? hb.r : (beacon != nullptr ? beacon->b.role : String()));
        put(p, "epoch", haveHb ? hb.e : (beacon != nullptr ? beacon->b.e : static_cast<int64>(0)));
        put(p, "heardAgoMs", haveHb ? ms(hbAge) : var());
        put(p, "tcpAgoMs", lastTcpAt > 0.0 ? ms((now - lastTcpAt) * 1000.0) : var());
        put(p, "heardYouMs", haveHb && hb.hy >= 0.0 ? ms(hb.hy + hbAge) : var());
        put(p, "pageAgeMs", haveHb ? ms(hb.pg.age + hbAge) : var(0));
        put(p, "pageHz", haveHb ? hb.pg.hz : 0.0);
        put(p, "pageHidden", haveHb && hb.pg.hid);
        put(p, "busy", haveHb ? hb.pg.bz : String());
        put(p, "playing", haveHb && ((hb.hasTp && hb.tp.pl) || hb.pg.pl));
        put(p, "armed", hbFresh && hb.ar && ! byeSeen);
        put(p, "inSync", hbFresh && hb.is);
        put(p, "sn", haveHb && hb.sn >= 0 ? var(hb.sn) : var());
        Array<var> pathList;
        for (const auto& [key, path] : paths) {
            if (unusedPath(path, now)) continue;  // [N-E] a cross pair that never carried: no path, never QUIET
            auto q = obj();
            const double age = path.lastRx > 0.0 ? (now - path.lastRx) * 1000.0 : -1.0;
            put(q, "local", path.local);
            put(q, "adapter", path.name);   // [R3-P4] its adapter's name, as publicAdapters names it ("routed" on a routed path)
            put(q, "peer", path.peer);
            put(q, "state", age >= 0.0 && age < L().lateMs ? "ok" : "quiet");
            put(q, "ageMs", age >= 0.0 ? ms(age) : var());
            pathList.add(q);
        }
        put(p, "paths", pathList);
        put(p, "readiness", role == Role::live && peerReady.isObject() ? peerReady : var());
        put(o, "peer", p);
    } else {
        put(o, "peer", var());
    }

    auto session = obj();
    put(session, "up", sessionUp);
    put(session, "sinceMs", sessionUp ? var(sessionWall) : var());
    put(session, "rttMs", clockKnown && rttMs >= 0.0 ? var(rttMs) : var());
    put(session, "offsetMs", clockKnown ? var(clockOffset * 1000.0) : var());
    put(o, "session", session);

    auto holds = obj();
    put(holds, "osc", gate.holds(OutPath::osc));
    put(holds, "dmx", gate.holds(OutPath::dmx));
    put(holds, "timecode", gate.holds(OutPath::timecode));
    put(holds, "ltcNative", gate.holds(OutPath::ltcNative));
    put(holds, "roles", gate.holds(OutPath::roles));
    put(holds, "tail", gate.inDmxTail());
    put(o, "holds", holds);
    put(o, "holdsSeq", holdsSeq);

    auto held = obj();
    put(held, "osc", counts.osc);
    put(held, "dmx", counts.dmx);
    put(held, "timecode", counts.timecode);
    put(held, "ltcBlocks", counts.ltcBlocks);
    put(held, "midi", midiHeld);
    put(held, "refused", counts.refused);
    put(held, "sinceMs", counts.heldSinceMono > 0.0 ? var(juce::Time::currentTimeMillis() - static_cast<int64>(std::llround((monoNow() - counts.heldSinceMono) * 1000.0)))
                                                    : var());
    put(o, "held", held);

    auto mirror = obj();
    int lag = 0;
    if (role == Role::live) {
        for (const auto& [k, kp] : kept) { const auto it = peerApplied.find(k); if (it == peerApplied.end() || it->second != kp.hash) ++lag; }
        put(mirror, "showId", showId);
        put(mirror, "rev", showRev);
        put(mirror, "appliedRev", peerReady.isObject() ? whole(peerReady, "appliedRev", 0) : static_cast<int64>(0));
    } else if (haveHb && hb.r == "live") {
        if (auto* hashes = table.getDynamicObject())
            for (const auto& p : hashes->getProperties()) { const auto it = applied.find(p.name.toString()); if (it == applied.end() || it->second != p.value.toString()) ++lag; }
        put(mirror, "showId", hb.show);
        put(mirror, "rev", hb.rev);
        put(mirror, "appliedRev", ready.isObject() ? whole(ready, "appliedRev", 0) : static_cast<int64>(0));
    } else {
        put(mirror, "showId", showId);
        put(mirror, "rev", showRev);
        put(mirror, "appliedRev", ready.isObject() ? whole(ready, "appliedRev", 0) : static_cast<int64>(0));
    }
    put(mirror, "lagParts", lag);
    put(mirror, "lastPartAgoMs", lastPartAt > 0.0 ? ms((now - lastPartAt) * 1000.0) : var());
    put(o, "mirror", mirror);

    auto filesV = obj();
    int64 left = 0;
    for (const auto& q : fetchQueue) left += q.size;
    if (fetching != nullptr) left += fetching->size;
    const int queued = static_cast<int>(fetchQueue.size()) + (fetching != nullptr ? 1 : 0) + static_cast<int>(sendJobs.size());
    put(filesV, "queued", queued);
    put(filesV, "doneFiles", doneFiles);
    put(filesV, "totalFiles", doneFiles + queued);
    put(filesV, "bytesLeft", left);
    put(filesV, "rateBps", rateBps);
    put(filesV, "current", fetching != nullptr ? fetching->rel : sendingRel);
    put(filesV, "lastError", filesLastError);
    put(o, "files", filesV);

    put(o, "lastTakeover", lastTakeover.isObject() ? lastTakeover : var());
    put(o, "lastReclaim", lastReclaim.isObject() ? lastReclaim : var());
    put(o, "bootDecision", bootDecision);
    put(o, "lastExit", lastExit.isNotEmpty() ? lastExit : config.lastExit());

    auto liveness = obj();
    put(liveness, "selfStalls", selfStalls);
    put(o, "liveness", liveness);
    auto rejected = obj();
    put(rejected, "mac", rejMac);
    put(rejected, "replay", rejReplay);
    put(rejected, "session", rejSession);
    put(rejected, "size", rejSize);
    put(rejected, "json", rejJson);
    put(o, "rejected", rejected);

    auto witnessV = obj();
    Array<var> sources;
    for (const auto& s : heard) {
        auto q = obj();
        put(q, "kind", s.kind);
        put(q, "isPeer", s.kind == "beacon" || isPeerAddress(s.address));
        put(q, "ageMs", ms((now - s.lastAtMono) * 1000.0));
        sources.add(q);
    }
    put(witnessV, "sources", sources);
    put(witnessV, "artnetTc", artnetTc);
    StringArray showNames;
    for (const auto& s : showAdapters) showNames.addIfNotAlreadyThere(s.name);
    put(witnessV, "showAdapters", strings(showNames));
    put(witnessV, "sn", role == Role::live && sn >= 0 ? var(sn) : var());
    put(o, "witness", witnessV);

    Array<var> list;
    for (const auto& e : events) if (static_cast<int64>(e.getProperty("seq", 0)) > since) list.add(e);
    put(o, "events", list);
    put(o, "eventSeq", eventSeq);
    put(o, "eventsDropped", eventsDropped);
    return o;
}

// ---- the public face ----------------------------------------------------------------------------------------------------

BackupPeer::BackupPeer(OutputGate& gate, BackupConfig& config) : st(std::make_unique<State>(*this, gate, config)) {}

BackupPeer::~BackupPeer() {
    stop("closing");
    if (st->reaper.joinable()) st->reaper.join();
    st->stopThreads(true);
    st->closeSockets();
}

void BackupPeer::setAppInfo(const String& version, const String& build, const String& host) {
    std::lock_guard<std::mutex> g(st->m);
    st->appVersion = version;
    st->appBuild = build;
    st->appHost = uw::sanitize(host, 40);
}

namespace {
    /** the pair token, the peer id: made the first time BACKUP needs them */
    void ensureIdentity(BackupFile& f, int64 nowWall) {
        if (! uw::isLowerHex(f.peerId, 16)) f.peerId = uw::makeNonce();
        if (! uw::isToken(uw::normalizeToken(f.token))) {
            const auto norm = uw::normalizeToken(uw::makeToken());
            f.token = uw::formatToken(norm);
            f.tokenId = wire::tokenId(norm);
            f.created = uw::isoUtc(nowWall);
            f.paired = {};
        } else {
            f.tokenId = wire::tokenId(uw::normalizeToken(f.token));
        }
    }
}

bool BackupPeer::start(String& error) {
    auto& s = *st;
    if (s.reaper.joinable()) s.reaper.join();      // a service stopped a moment ago is gone before this one binds
    const double now = s.mono();
    {
        std::lock_guard<std::mutex> g(s.m);
        if (s.running) return true;
        s.dead = false;
        s.corrupt = s.config.corrupt();
        s.lastExit = s.config.lastExit();
        s.loaded = s.config.get();
        s.file = s.loaded;
        s.known = s.file.epoch;
        if (s.corrupt) {
            // never silently off: held, AMBIGUOUS, never armed, until the pair is set up again (1.3)
            s.running = true;
            s.setRole(Role::ambiguous, Cause::boot);
            s.bootDecision = "ambiguous: corrupt";
            s.event("boot-ambiguous", "warn", { { "why", "corrupt" } });
            error = "backup.json could not be read";
            return false;
        }
        const int64 wallNow = s.wall();
        s.persist([wallNow, &s](BackupFile& f) {
            ensureIdentity(f, wallNow);
            f.running = true;
            f.version = s.appVersion;
            f.build = s.appBuild;
        });
        s.tokenNorm = uw::normalizeToken(s.file.token);
        s.tokenIdHex = s.file.tokenId;
    }
    // [30]=[46] a port that fails (an old instance still closing) is said in the status and tried again every 5 s; the boot
    // decision runs all the same - hearing nothing, the 'nothing heard' rows apply
    const bool opened = s.openSockets(error, now);
    {
        std::lock_guard<std::mutex> g(s.m);
        s.running = true;
        s.startedAt = now;
        s.setRole(Role::boot, Cause::boot);
        s.bootAt = now;
        s.bootHeardLive = s.bootHeardOther = s.bootHeardBeaconLive = false;
        s.nextBeaconAt = now;
        s.nextDialAt = now;
        s.socketsFailed = ! opened;
        s.socketsRetryAt = now + 5.0;
        s.event("enabled", "info", { { "designation", toString(s.self()) }, { "live", false } });
        if (s.lastExit == "unclean-live") s.event("boot-unclean", "warn", {});
    }
    s.startThreads();
    s.drain();
    return opened;
}

void BackupPeer::stop(const String& byeReason) {
    auto& s = *st;
    std::vector<std::vector<Datagram>> rounds(3);
    std::shared_ptr<Conn> sessConn;
    {
        std::lock_guard<std::mutex> g(s.m);
        if (! s.running) return;
        const double now = s.mono();
        const bool quitting = byeReason == "quit";
        const bool armedPeer = s.role == Role::live && s.peerArmed && (now - s.peerHeardAt) * 1000.0 < s.L().quietMs;
        // [X15] hold every path first only when handing the show to an armed STANDBY: a quit with none restores Arena as 0.42.0
        if (quitting && armedPeer) { Effect h; h.kind = Effect::Kind::hold; h.at = now; s.fx(h); }
        const bool wasLive = s.role == Role::live;
        if (! s.sessionKey.empty() && s.peerUdp > 0) {
            for (auto& round : rounds)
                for (const auto& [k, p] : s.paths) {
                    auto bye = msgOf("bye");
                    put(bye, "sid", s.sessionId); put(bye, "s", ++s.dgSeq); put(bye, "reason", byeReason); put(bye, "e", s.known); put(bye, "wasLive", wasLive);
                    round.emplace_back(p.peer, s.peerUdp, p.local, wire::seal(s.sessionKey, "udp", line(bye)), "bye");
                }
        }
        if (s.sess != nullptr && s.sessionUp) {
            auto bye = msgOf("bye");
            put(bye, "reason", byeReason); put(bye, "e", s.known); put(bye, "wasLive", wasLive);
            s.sess->enqueue(1, { line(bye) });
            sessConn = s.sess;
        }
        const Role last = s.role;
        const bool byeArmed = quitting && armedPeer;
        s.persist([last, byeArmed](BackupFile& f) {
            f.running = false;
            if (last == Role::live || last == Role::standby || last == Role::ambiguous) f.lastRole = last;
            f.byeArmed = byeArmed;
        });
        s.running = false;
        s.exitThreads = true;
    }
    s.drain();
    // the bye: three datagrams 20 ms apart on every path (the STANDBY takes over at once when it is armed)
    for (size_t i = 0; i < rounds.size(); ++i) {
        if (rounds[i].empty()) break;
        if (i > 0) juce::Thread::sleep(static_cast<int>(s.L().byeGapMs));
        s.sendDatagrams(rounds[i]);
    }
    const auto finish = [&s, sessConn] {
        s.stopThreads(true);
        if (sessConn != nullptr) {
            // the bye line goes out first (at most 250 ms)
            const double until = monoNow() + 0.25;
            while (sessConn->hasQueued() && ! sessConn->dead.load() && monoNow() < until) {
                if ((net::waitIo(sessConn->fd, true, 10) & 2) != 0) sessConn->flush(monoNow());
            }
        }
        s.closeSockets();
    };
    if (s.reaper.joinable()) s.reaper.join();
    if (s.S().runThreads) s.reaper = std::thread(finish);
    else finish();
}

var BackupPeer::configure(const var& patch) {
    auto& s = *st;
    const double now = s.mono();
    const auto refusal = [](const char* code, const String& error) {
        auto o = obj(); put(o, "ok", false); put(o, "code", code); put(o, "error", error); return o;
    };
    if (! patch.isObject()) return status(std::numeric_limits<int64>::max());
    bool turnOn = false, turnOff = false, restart = false;
    const bool pageSending = flag(patch, "pageSending");   // [6] with enabled:true: the page plays, sends MIDI or LTC
    {
        std::lock_guard<std::mutex> g(s.m);
        const auto f = s.config.get();
        const bool on = f.enabled || s.config.corrupt();
        const bool hasEnabled = patch.hasProperty("enabled");
        const bool wantOn = hasEnabled ? flag(patch, "enabled") : on;
        Designation des = f.designation;
        const bool hasDes = patch.hasProperty("designation");
        if (hasDes && ! parseDesignation(str(patch, "designation"), des)) return refusal("designation", "MAIN or BACKUP");
        if (hasDes && des != f.designation && on && f.paired.peerId.isNotEmpty())
            return refusal("designation-locked", "switch BACKUP off to change this computer's designation while it is paired");
        int tcp = f.tcpPort, udpP = f.udpPort;
        if (patch.hasProperty("tcpPort")) { tcp = static_cast<int>(whole(patch, "tcpPort", -1)); if (! patch.hasProperty("udpPort")) udpP = tcp + 9; }
        if (patch.hasProperty("udpPort")) udpP = static_cast<int>(whole(patch, "udpPort", -1));
        if (tcp < 1024 || tcp > 65535 || udpP < 1024 || udpP > 65535 || tcp == udpP)
            return refusal("port", "a port is a whole number from 1024 to 65535, and the TCP and UDP ports differ");
        String iface = f.iface;
        if (patch.hasProperty("iface")) {
            iface = str(patch, "iface").trim();
            std::array<uint8_t, 4> ip {};
            if (iface.isEmpty()) iface = "wired";
            if (iface != "wired" && iface != "all" && ! uw::parseIpv4(iface, ip)) return refusal("interface-missing", "no such network");
            if (iface != "wired" && iface != "all" && on && wantOn) {
                bool up = false;
                for (const auto& n : s.ifaces) if (ipText(n.ip) == iface || (patch.hasProperty("ifaceName") && n.name == str(patch, "ifaceName"))) up = true;
                if (! up && ! s.ifaces.empty()) return refusal("interface-missing", "the network adapter " + iface + " is not up");
            }
        }
        // [31] an authenticated LIVE peer heard: its heartbeats prove it, the TCP session may be re-dialling
        if (hasEnabled && ! wantOn && on && s.role == Role::standby && s.peerLiveNow(now))
            return refusal("peer-live", String("the other computer is LIVE: press ") + (s.self() == Designation::main ? "RECLAIM" : "TAKE OVER")
                                        + " first, or switch BACKUP off on the LIVE computer");
        StandbyAudio audio = f.standbyAudio;
        if (patch.hasProperty("standbyAudio") && ! parseStandbyAudio(str(patch, "standbyAudio"), audio)) return refusal("standbyAudio", "SILENT or LIVE");
        const bool netChanged = tcp != f.tcpPort || udpP != f.udpPort || iface != f.iface
                             || (patch.hasProperty("ifaceName") && str(patch, "ifaceName") != f.ifaceName) || (hasDes && des != f.designation);
        const String ifaceName = patch.hasProperty("ifaceName") ? str(patch, "ifaceName") : f.ifaceName;
        const String peerAddress = patch.hasProperty("peerAddress") ? str(patch, "peerAddress").trim() : f.peerAddress;
        const bool allowRouted = patch.hasProperty("allowRouted") ? flag(patch, "allowRouted") : f.allowRouted;
        s.persist([&](BackupFile& b) {
            b.enabled = wantOn;
            if (hasDes) { if (b.designation != des) b.paired = {}; b.designation = des; b.designationSet = true; }
            b.tcpPort = tcp; b.udpPort = udpP; b.iface = iface; b.ifaceName = ifaceName; b.peerAddress = peerAddress;
            b.allowRouted = allowRouted; b.standbyAudio = audio;
        });
        if (audio != f.standbyAudio && on) { Effect e; e.kind = Effect::Kind::backupOn; e.on = true; e.audio = audio; s.fx(e); }
        turnOn = wantOn && ! s.running;
        turnOff = ! wantOn && (s.running || on);
        restart = wantOn && s.running && netChanged;
    }
    s.drain();
    if (turnOff) {
        stop("backup-off");
        if (st->reaper.joinable()) st->reaper.join();
        std::lock_guard<std::mutex> g(s.m);
        const Role from = s.role;
        s.setRole(Role::off, Cause::off);
        s.persist([](BackupFile& f) { f.lastRole = Role::off; f.running = false; });
        // [R3-N6] nothing listens while off: the next switch-on says a port still taken again
        s.listenCode.clear();
        s.listenError.clear();
        Effect e; e.kind = Effect::Kind::backupOn; e.on = false; s.fx(e);
        Effect rc; rc.kind = Effect::Kind::role; rc.change = s.change(Role::off, from, s.known, Cause::off, now); s.fx(rc);
        s.disarm("off");
        s.event("disabled", "info", {});
    } else if (restart) {
        // the network moved (ports, adapter, designation): the same role and gate on new sockets
        s.stopThreads(true);
        s.closeSockets();
        String error;
        const bool opened = s.openSockets(error, now);
        {
            std::lock_guard<std::mutex> g(s.m);
            s.socketsFailed = ! opened;
            s.socketsRetryAt = now + 5.0;
        }
        s.startThreads();
    } else if (turnOn) {
        String error;
        const auto f = s.config.get();
        {
            std::lock_guard<std::mutex> g(s.m);
            s.dead = false;
            s.corrupt = false;                     // [17] the identity below makes a readable file of it
            s.pageSending = pageSending;
            s.lastExit = s.config.lastExit();
            s.loaded = f;
            s.file = f;
            s.known = juce::jmax(s.known, f.epoch);
            const int64 wallNow = s.wall();
            s.persist([wallNow, &s](BackupFile& b) { ensureIdentity(b, wallNow); b.running = true; b.version = s.appVersion; b.build = s.appBuild; });
            s.tokenNorm = uw::normalizeToken(s.file.token);
            s.tokenIdHex = s.file.tokenId;
        }
        if (s.reaper.joinable()) s.reaper.join();
        // [X19] a computer whose designation is not set listens (UDP only) before it knows whether it listens for TCP
        const bool opened = s.openSockets(error, now, f.designationSet);
        bool listen = false;
        {
            std::lock_guard<std::mutex> g(s.m);
            s.running = true;
            s.startedAt = now;
            s.nextBeaconAt = now;
            s.nextDialAt = now;
            s.socketsFailed = ! opened;
            s.socketsRetryAt = now + 5.0;
            Effect on; on.kind = Effect::Kind::backupOn; on.on = true; on.audio = s.file.standbyAudio; s.fx(on);
            if (! s.file.designationSet) {
                // [X19] listen 3 s for a MAIN's beacon, outputs as they are, before the designation is fixed; [23] the
                // role says so, so the page keeps the role it has (it neither stands by nor goes LIVE)
                listen = true;
                s.listenUntil = now + s.L().designationListenMs / 1000.0;
                s.heardMainBeacon = false;
                s.setRole(Role::listen, Cause::enable);
                s.bootDecision = "listening for a MAIN";
            }
        }
        s.startThreads();
        if (! listen) {
            // [6] the page's own show output (its music, MIDI, LTC) is its word in the patch: native cannot see it
            const bool recent = s.S().recentShowOutput ? s.S().recentShowOutput() : false;
            std::lock_guard<std::mutex> g(s.m);
            s.enableNow(now, recent || pageSending);
        }
    }
    s.drain();
    return status(std::numeric_limits<int64>::max());
}

namespace {
    var tokenRefusal() {
        auto o = obj();
        put(o, "ok", false);
        put(o, "code", "armed-live");
        put(o, "error", "Not while the STANDBY is armed to take over: make the new token on the STANDBY instead (it lets this pair go), or switch BACKUP off here first");
        return o;
    }
}

/** a new pair token (made or set): the old pair goes (bye token-changed), the paired peer is forgotten, lockouts lifted */
void BackupPeer::State::replaceToken(const String& norm, double now) {
    bool wasCorrupt;
    {
        std::lock_guard<std::mutex> g(m);
        wasCorrupt = config.corrupt();
        const int64 wallNow = wall();
        persist([&norm, wallNow, wasCorrupt](BackupFile& f) {
            if (wasCorrupt) { f.enabled = true; f.lastRole = Role::off; }
            if (! uw::isLowerHex(f.peerId, 16)) f.peerId = uw::makeNonce();
            f.token = uw::formatToken(norm);
            f.tokenId = wire::tokenId(norm);
            f.created = uw::isoUtc(wallNow);
            f.paired = {};
        });
        tokenNorm = norm;
        tokenIdHex = file.tokenId;
        lockouts.clear();
        disarm("token");
        if (sess != nullptr && sessionUp) {
            auto bye = msgOf("bye");
            put(bye, "reason", "token-changed"); put(bye, "e", known); put(bye, "wasLive", role == Role::live);
            sess->enqueue(1, { line(bye) });
            sess->closing = true;
            sess->closeAt = now + 0.25;
        }
        // the heartbeats of the old pair stop with its key
        sessionKey.clear();
        sessionId.clear();
        peerId.clear();
        peerOff = true;
        foundLogged.clear();
        tokenDiffLogged.clear();
        corrupt = false;
    }
    drain();
    if (wasCorrupt) {
        // the pair is set up again: the service runs as at boot (held, finding the other computer). [17] start() reads
        // whether backup.json is readable, so the fresh file is written first (a write that fails keeps it corrupt)
        {
            std::lock_guard<std::mutex> g(m);
            running = false;
        }
        config.flushForQuit(2000);
        String error;
        owner.start(error);
    }
}

var BackupPeer::newToken() {
    auto& s = *st;
    {
        std::lock_guard<std::mutex> g(s.m);
        if (s.role == Role::live && s.peerArmed) return tokenRefusal();
    }
    s.replaceToken(uw::normalizeToken(uw::makeToken()), s.mono());
    return status(std::numeric_limits<int64>::max());
}

var BackupPeer::setToken(const String& text) {
    auto& s = *st;
    const auto norm = uw::normalizeToken(text);
    if (! uw::isToken(norm)) { auto o = obj(); put(o, "ok", false); put(o, "error", "not a pair token"); return o; }
    bool same = false;
    {
        std::lock_guard<std::mutex> g(s.m);
        same = norm == s.tokenNorm && ! s.config.corrupt();
        if (! same && s.role == Role::live && s.peerArmed) return tokenRefusal();
    }
    if (! same) s.replaceToken(norm, s.mono());
    return status(std::numeric_limits<int64>::max());
}

var BackupPeer::takeOver(const var& args) {
    auto& s = *st;
    const bool force = flag(args, "force");
    const auto refusal = [](const char* code, const String& reason) {
        auto o = obj(); put(o, "ok", false); put(o, "code", code); put(o, "reason", reason); return o;
    };
    var answer;
    {
        std::lock_guard<std::mutex> g(s.m);
        const double now = s.mono();
        if (! s.running || s.corrupt) return refusal("off", "BACKUP is off on this computer");
        if (s.role == Role::live) return refusal("live", "this computer is LIVE already");
        if (s.ho.active) return refusal("busy", "a handover is already under way");
        const bool peerLive = s.peerLiveNow(now);
        const bool heard = s.haveHb && (now - s.hbRxAt) * 1000.0 < s.L().quietMs;
        if (force || (! peerLive && heard)) {
            // TAKE OVER ANYWAY, or nobody is LIVE: this computer goes LIVE now on a new term; a LIVE peer stands down with
            // one zero frame and no DMX tail (R-C)
            const int64 e = nextEpoch(s.known, s.self());
            s.goLive(e, Cause::forced, now, force);
            if (s.sess != nullptr && s.sessionUp) {
                auto msg = msgOf("takeover");
                put(msg, "e", e);
                put(msg, "cause", force ? "forced" : "nobody-live");
                s.sess->enqueue(1, { line(msg) });
            }
            s.lastTakeover = obj();
            put(s.lastTakeover, "atWallMs", s.wall()); put(s.lastTakeover, "cause", "forced");
            put(s.lastTakeover, "fromHost", s.peerHostName); put(s.lastTakeover, "epoch", e);
            if (force) s.event("forced", "warn", { { "problem", str(args, "problem") }, { "host", s.peerHostName }, { "epoch", e } });
            answer = obj();
            put(answer, "ok", true);
            put(answer, "phase", "live");
        } else if (! s.sessionUp || ! peerLive) {
            return refusal("no-session", "the other computer cannot be reached");
        } else {
            // the preconditions of a hand-over (1.4.15 step 0)
            const auto ready = s.ready;
            const var err = ready.isObject() ? ready.getProperty("transportErrMs", var()) : var();
            if (s.compat == Compat::refused) return refusal("versions", "the two computers run different StruKture versions");
            if (! s.inSync) return refusal("not-in-sync", "the show here is not in step with the LIVE computer");
            if (str(ready, "showId") != s.hb.show) return refusal("show", "the two computers hold different shows");
            if (! isNum(err) || std::abs(static_cast<double>(err)) > s.L().handoverToleranceMs)
                return refusal("transport", "this computer's transport is not within 20 ms of the LIVE computer's");
            if (s.hb.hasTp && s.hb.tp.sw.isNotEmpty()) return refusal("switching", "the LIVE computer is switching songs");
            const double atSelf = now + s.L().handoverLeadMs / 1000.0;
            const double atPeer = atSelf + (s.clockKnown ? s.clockOffset : 0.0);
            const int64 e = nextEpoch(s.known, s.self());
            auto msg = msgOf("handover");
            put(msg, "e", e);
            put(msg, "atPeerMono", atPeer);
            put(msg, "atSelfMono", atSelf);
            put(msg, "show", s.hb.show);
            s.sess->enqueue(1, { line(msg) });
            s.ho = State::Handover {};
            s.ho.active = true;
            s.ho.promote = true;
            s.ho.e = e;
            s.ho.at = atSelf;
            s.ho.sentAt = now;
            s.ho.reclaim = s.self() == Designation::main;
            s.peerWake.signal();
            answer = obj();
            put(answer, "ok", true);
            put(answer, "phase", "handover");
            put(answer, "atMono", atSelf);
        }
    }
    s.drain();
    return answer;
}

void BackupPeer::pageMessage(const var& msg) {
    auto& s = *st;
    const String kind = str(msg, "kind");
    State::After after;
    {
        std::lock_guard<std::mutex> g(s.m);
        const double rx = dbl(msg, "rxMono", s.mono());
        if (kind == "versions") {
            s.page.sch = static_cast<int>(whole(msg, "sch", 0));
            s.page.anv = static_cast<int>(whole(msg, "anv", 0));
            s.page.ev = str(msg, "ev");
            s.page.lf = str(msg, "lf");
            s.page.known = true;
            s.home = str(msg, "home");
            // [X2] a new page: it holds no show until its first push says which
            s.showId.clear(); s.showName.clear(); s.showPath.clear();
            s.showRev = 0;
            s.recomputeCompat();
            if (s.sess != nullptr && s.sessionUp) { auto v = wire::versionsVar(s.myVersions()); put(v, "t", "versions"); s.sess->enqueue(1, { line(v) }); }
        } else if (kind == "push") {
            if (rx - s.lastPushRx > 0.5) s.pushRunSince = rx;      // pushes resumed after a gap (guard 7 counts from here)
            s.lastPushRx = rx;
            s.hasPush = true;
            s.pageMono = dbl(msg, "pageMonoSec", rx);
            s.pageHz = dbl(msg, "hz", 0.0);
            s.bz = str(msg, "bz").substring(0, 16);
            s.bzs = dbl(msg, "bzs", 0.0);
            s.pl = flag(msg, "pl");
            s.strm = flag(msg, "str");
            s.hid = flag(msg, "hid");
            s.tp = msg.getProperty("tp", var());
            s.lv = whole(msg, "lv", s.lv);
            s.midiHeld += juce::jmax(static_cast<int64>(0), whole(msg, "midiHeld", 0));
            const auto show = msg.getProperty("show", var());
            if (show.isObject()) {
                const String id = str(show, "id"), name = str(show, "name"), path = str(show, "path");
                s.showRev = whole(show, "rev", 0);
                if (id != s.showId || path != s.showPath) {
                    s.showId = id; s.showName = name; s.showPath = path;
                    // the show this computer last held (the returning MAIN's side copy reads it, 2.13)
                    if (s.role == Role::live && id.isNotEmpty())
                        s.persist([id, name, path](BackupFile& f) { f.lastShow.showId = id; f.lastShow.name = name; f.lastShow.path = path; });
                }
            }
        } else if (kind == "live") {
            auto body = msgOf("live");
            put(body, "lv", msg.getProperty("lv", var()));
            put(body, "state", msg.getProperty("state", var()));
            s.liveBody = line(body);
            if (s.role == Role::live && s.sess != nullptr && s.sessionUp) s.sess->enqueue(-1, { s.liveBody });
        } else if (kind == "publish") {
            if (s.role == Role::live) {
                const bool full = flag(msg, "full");
                std::vector<String> keys;
                if (const auto* parts = msg.getProperty("parts", var()).getArray())
                    for (const auto& p : *parts) {
                        const String key = str(p, "key");
                        if (key.isEmpty()) continue;
                        s.kept[key] = { str(p, "hash"), str(p, "text").toStdString(), whole(msg, "rev", 0) };
                        keys.push_back(key);
                    }
                const auto chunk = msg.getProperty("chunk", var());
                if (chunk.isObject()) {
                    // a part over 512 KiB comes as consecutive chunks
                    const String key = str(chunk, "key"), hash = str(chunk, "hash");
                    const int i = static_cast<int>(whole(chunk, "i", -1)), n = static_cast<int>(whole(chunk, "n", 0));
                    auto& c = s.chunked[key];
                    if (i == 0 || c.hash != hash) { c = State::Chunked {}; c.hash = hash; c.n = n; }
                    if (i == c.next) { c.text += str(chunk, "data").toStdString(); ++c.next; }
                    if (c.next == c.n && c.n > 0) {
                        s.kept[key] = { hash, std::move(c.text), whole(msg, "rev", 0) };
                        s.chunked.erase(key);
                        keys.push_back(key);
                    }
                }
                s.pubShow = str(msg, "show");
                s.pubRev = whole(msg, "rev", s.pubRev);
                const auto tableV = msg.getProperty("table", var());
                if (tableV.isObject()) {
                    s.pubTable = tableV;
                    for (auto it = s.kept.begin(); it != s.kept.end();) it = tableV.hasProperty(it->first) ? std::next(it) : s.kept.erase(it);
                }
                if (s.sess != nullptr && s.sessionUp) {
                    // [42] paced: the parts, then the table, as the session drains them
                    s.queueParts(keys, full);
                    s.queueTable();
                }
            }
        } else if (kind == "offer") {
            std::vector<State::Offer> next;
            if (const auto* list = msg.getProperty("files", var()).getArray())
                for (const auto& f : *list) {
                    State::Offer o;
                    o.songId = str(f, "songId"); o.sha = str(f, "sha"); o.kind = str(f, "kind"); o.rel = str(f, "rel");
                    o.path = str(f, "path"); o.title = str(f, "title"); o.channel = str(f, "channel"); o.size = whole(f, "size", 0);
                    if (o.songId.isEmpty() || o.path.isEmpty() || ! File::isAbsolutePath(o.path)) continue;
                    for (const auto& old : s.offers)
                        if (old.path == o.path && old.size == o.size && old.hashed) { o.sha256 = old.sha256; o.hashed = true; }
                    next.push_back(o);
                }
            s.offers = std::move(next);
            s.offerShow = str(msg, "show");
            s.offersChanged = true;
        } else if (kind == "fetch") {
            if (const auto* list = msg.getProperty("files", var()).getArray())
                for (const auto& f : *list) {
                    State::Fetch item;
                    item.songId = str(f, "songId"); item.kind = str(f, "kind"); item.rel = str(f, "rel"); item.sha256 = str(f, "sha256");
                    item.dst = str(f, "dst"); item.size = whole(f, "size", 0);
                    if (item.dst.isEmpty() || item.sha256.length() != 64) continue;
                    const bool queued = std::any_of(s.fetchQueue.begin(), s.fetchQueue.end(), [&](const State::Fetch& q) { return q.dst == item.dst; })
                                     || (s.fetching != nullptr && s.fetching->dst == item.dst);
                    if (queued) continue;
                    item.id = "f" + String(++s.fetchCounter);
                    s.fetchQueue.push_back(item);
                }
        } else if (kind == "ready") {
            auto rd = msg.clone();
            if (auto* o = rd.getDynamicObject()) { o->removeProperty("kind"); o->removeProperty("rxMono"); }
            s.ready = rd;
            if (s.role != Role::live && s.sess != nullptr && s.sessionUp) {
                auto line2 = rd.clone();
                put(line2, "t", "ready");
                s.sess->enqueue(-2, { line(line2) });
            }
        } else if (kind == "request") {
            const auto req = msg.getProperty("request", var());
            if (req.isObject() && s.sess != nullptr && s.sessionUp) {
                auto body = msgOf("request");
                put(body, "kind", str(req, "kind"));
                if (req.hasProperty("keys")) put(body, "keys", req.getProperty("keys", var()));
                s.sess->enqueue(1, { line(body) });
            }
        } else if (kind == "applied") {
            Array<var> parts;
            std::vector<File> done;
            if (const auto* list = msg.getProperty("parts", var()).getArray())
                for (const auto& p : *list) {
                    const String key = str(p, "key");
                    if (flag(p, "ok")) s.applied[key] = str(p, "hash");
                    s.appliedRev = juce::jmax(s.appliedRev, whole(p, "rev", 0));
                    // the word on an older part leaves a newer one's file, which the page has yet to read [0.64.0]
                    if (const auto it = s.servedParts.find(key); it != s.servedParts.end() && it->second.hash == str(p, "hash")) {
                        done.push_back(it->second.file);
                        s.servedParts.erase(it);
                    }
                    parts.add(p);
                }
            if (s.sess != nullptr && s.sessionUp) { auto body = msgOf("applied"); put(body, "parts", parts); s.sess->enqueue(1, { line(body) }); }
            after.push_back([done] { for (const auto& f : done) f.deleteFile(); });
        }
    }
    for (auto& f : after) f();
    s.drain();
}

var BackupPeer::status(int64 sinceEventSeq) const { return st->statusVar(sinceEventSeq); }

var BackupPeer::interfaces() const {
    std::lock_guard<std::mutex> g(st->m);
    Array<var> out;
    for (const auto& n : st->ifaces) {
        if (n.loopback) continue;
        auto o = obj();
        const String ip = ipText(n.ip);
        put(o, "name", n.name); put(o, "address", ip); put(o, "prefix", n.prefixLength); put(o, "broadcast", ipText(n.broadcast));
        put(o, "kind", n.kind); put(o, "gateway", n.gateway); put(o, "linkLocal", n.ip[0] == 169 && n.ip[1] == 254);
        put(o, "suggested", false);
        const auto c = st->categoryByIp.find(ip);
        put(o, "category", c != st->categoryByIp.end() ? c->second : String());
        out.add(o);
    }
    return var(out);
}

double BackupPeer::clockNow() const { return st->mono(); }

Role BackupPeer::role() const { return static_cast<Role>(st->roleNow.load()); }

bool BackupPeer::peerArmed() const {
    std::lock_guard<std::mutex> g(st->m);
    return st->role == Role::live && st->peerArmed && (st->mono() - st->peerHeardAt) * 1000.0 < st->L().quietMs;
}

String BackupPeer::peerHost() const {
    std::lock_guard<std::mutex> g(st->m);
    return st->sessionUp || st->peerId.isNotEmpty() ? st->peerHostName : String();
}

void BackupPeer::pumpOnce(double nowMono) {
    // the test's clock: the network, the files, the peer's decisions, then what they queued goes out
    auto& s = *st;
    if (s.dead.load()) return;
    s.stepNet(nowMono, false);
    s.stepFiles(nowMono);
    s.stepPeer(nowMono);
    s.stepNet(nowMono, false);
    s.drain();
}

void BackupPeer::simulateDeath() {
    auto& s = *st;
    s.dead = true;
    {
        std::lock_guard<std::mutex> g(s.m);
        s.running = false;                        // a dead computer writes nothing more (no running:false, no bye)
    }
    s.exitThreads = true;
    s.stopThreads(true);
    if (s.reaper.joinable()) s.reaper.join();
    s.closeSockets();                             // no bye, no FIN of its own making beyond the sockets closing
}

} // namespace strukture::backup
