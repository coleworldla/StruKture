// UnrealBridgeServer.h - the UNREAL BRIDGE [0.41.0]: StruKture listens on the show network (TCP 47930 by default) and
// the "StruKture Link" plugin in Unreal Engine on this or another computer connects, pairs with the bridge token
// (an HMAC-SHA256 challenge - the token never travels), follows the playhead, plays the lanes and bakes them.
// Protocol 1 is docs/UNREAL_BRIDGE_PROTOCOL.md; the page <-> native contract is the 16 unrealBridge* native functions
// (WebBridge.h). Golden sessions: scripts/tests/unreal_bridge_session.jsonl.
//
// Threads (none of them the message thread or the audio callback, which never wait on the network):
//   listener  - waits on its listening sockets 25 ms at a time and accepts only when one is ready; the pending caps,
//               lockouts and the network rule; re-checks the chosen adapter every 10 s
//   client    - one per connection: the read loop, the handshake, time replies, inbound answers; closes its own socket
//   pump      - Priority::high: the transport at 20 Hz and on every change, lanes / moods fan-out, requests and their
//               deadlines, the beacon, reaping and promotion
//   audio     - Priority::low, on demand: hashes the song's file (cancellable), then sends it paced
//   reaper    - joins a stopped session's threads, so stop() returns at once and the port is free when it does
//
// The connected sockets are non-blocking and read only with net::recvSome after net::waitIo said readable
// (net/SocketIo.h): StreamingSocket::read(..., true) is never called on them.

#pragma once

#include <juce_core/juce_core.h>

#include "UnrealBridgeWire.h"
#include "timecode/NetInterfaces.h"

#include <atomic>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <vector>

namespace strukture::unreal {

/** the program one bridge serves [0.72.0]: the words of its LOG lines and errors, its ports, the key its codes and
 *  origins carry. UNREAL BRIDGE and BLENDER BRIDGE are two instances of one server: each has its own port, beacon, token
 *  file and connections, so both run at once and neither knows of the other. Protocol 1 is the same for both; `asks`
 *  adds what the Blender plugin may ask StruKture for (docs/BLENDER_BRIDGE_PROTOCOL.md). */
struct BridgeProduct {
    static constexpr int kBlenderPort = 47980, kBlenderBeaconPort = 47989;
    juce::String bridge = "UNREAL BRIDGE", app = "Unreal", plugin = "StruKture Link", key = "unreal", levelWord = "level",
                 bakeThing = "the asset", busyWhy = "the editor is busy: a level load, a shader compile or a dialog";
    int defaultPort = 47930, beaconPort = 47939;
    bool asks = false;                // takes `ask` lines and answers them (the page does the work)
    static BridgeProduct blender();
};

struct BridgeConfig {
    int port = 47930;                 // 1024..65535, never the beacon's; 0 = any free port (tests)
    juce::String interfaceAddress;    // "all" · "127.0.0.1" · an IPv4 of this machine ("" -> no-interface)
    juce::String interfaceName;       // the adapter's name as last resolved (follows a DHCP change)
    bool beacon = true, allowRouted = false, live = false;
    juce::String liveCause = "startup";
    juce::String project;
};

struct Limits {                       // public: tests shrink them before start()
    double firstHelloSec = 2.0, proofSec = 2.0, preAuthSec = 4.0, helloFreshSec = 3.0, silentSec = 20.0, stallSec = 10.0;
    double lockoutWindowSec = 60.0, lockoutSec = 60.0; int badTokensForLockout = 5;
    double refusalDedupSec = 600.0, refusalSummarySec = 60.0;
    /** a request's deadlines run from when its line goes out (one held behind a baked body waits for it first); an ack
     *  after ackSec still counts, and the LOG says it came late [0.41.0] */
    double inspectSec = 20.0, bakeIdleSec = 30.0, bakeTotalSec = 1800.0, ackSec = 5.0;
    double askSec = 20.0; int maxAsks = 16;   // an `ask` the page has not answered by then is answered "timeout" [0.72.0]
    // maxPreAuthLineBytes: room for a pairing hello that carries a heartbeat's fields (200 missing lane ids and more);
    // maxSendLineBytes: every line StruKture sends whole (a moods message, a request) - what every client must accept
    size_t maxPreAuthLineBytes = 64u << 10, maxLineBytes = 4u << 20, maxLanesBytes = 16u << 20, lanesPartChars = 48u << 10,
           maxQueuedBytes = 24u << 20, maxSendLineBytes = 1u << 20;
    int maxJsonDepth = 32, maxPendingPerAddress = 2, maxPending = 16, maxWatchers = 8, maxBadJsonInARow = 5, maxTimeRepliesPerSec = 50;
    int beaconPort = 47939; double beaconPeriodSec = 1.0, beaconPairedPeriodSec = 10.0, beaconFastAfterLeaveSec = 120.0,
        beaconTargetsRefreshSec = 10.0, beaconPermissionGraceSec = 10.0;
    // maxPageLagSec: the page's clock map is good to RTT/2 (its pings over 50 ms are dropped), so a push read up to 2.5 s
    // ago is a late delivery (a busy message thread) and is back-dated by all of it; maxHoldSec: the longest output
    // latency a push may say its position is not heard yet for (holdSec)
    double transportPeriodSec = 0.050, seekJumpSec = 0.020, reanchorSec = 0.003, maxPageLagSec = 2.5, minPageLagSec = -0.005, stalePageSec = 2.5,
           maxHoldSec = 1.0;
    // appliedSettleSec: a hello applied this soon after a jump (play, seek, song) reached the host may still be on the line
    // before it (the line's trip, a TCP resend, a frame) - its APPLIED is not judged [0.41.0]
    double appliedSettleSec = 0.5;
    double rebindCheckSec = 10.0, notDrawingSec = 3.0, notDrawingEventSec = 4.0;
    size_t audioChunkBytes = 48u << 10, audioQueueRoom = 256u << 10; double audioRate = 8.0 * 1048576;
    juce::int64 maxAudioBytes = juce::int64(2) << 30; size_t takeInlineBytes = 256u << 10;
    int eventRing = 1000, eventsPerStatus = 200, stopFlushMs = 150;
    double audioIdleSec = 10.0;
};

class UnrealBridgeServer {
public:
    static constexpr int kDefaultPort = 47930, kBeaconPort = 47939, kProtocol = 1;

    explicit UnrealBridgeServer(BridgeProduct served = {});
    ~UnrealBridgeServer();                                   // stop("closing"), then joins the reaper (<= 2 s)

    /** where the token lives: the first is the primary copy (read lazily on first use) */
    void setTokenFiles(const juce::Array<juce::File>& files);
    void setAppInfo(const juce::String& version, const juce::String& build, const juce::String& host);

    /** stops a running session first ("restarting"); false with `error` (and status().errorCode) when it cannot listen */
    bool start(const BridgeConfig& config, juce::String& error);
    /** same port + interface: the beacon, allowRouted, the project and TEST LIVE only; allowRouted switched off closes
     *  every connection the network rule now refuses (error auth-network, fatal) */
    void reconfigure(const BridgeConfig& config);
    /** returns in < 20 ms; the port is free when it returns; every paired Unreal is told (transport "stopping", bye) */
    void stop(const juce::String& reason);
    bool isRunning() const;
    int port() const;
    BridgeConfig config() const;

    juce::String token();                                    // formatted
    juce::String newToken();
    bool setToken(const juce::String& text, juce::String& error);
    void clearLockouts();

    void setProject(const juce::String& project);
    void setLive(bool on, const juce::String& cause);
    bool isLive() const;
    /** what of the show the host sends now, named for the refusal and the LOG ("ROUTING streams, Art-Net timecode out is
     *  sending"; "" = nothing), sampled on the message thread (WebBridge::showSendingText). With the page's transport
     *  (playing; streaming = ROUTING) it is what an audioRequest waits for. */
    void setShowRunning(const juce::String& hostCause);
    /** the page's playhead push (UnrealTransportPush); `holdSec` (0..maxHoldSec): the position is heard only that long
     *  after the reading (a play, a seek, a loop wrap) - the anchor holds there until then */
    void setTransport(const juce::var& push);
    /** {ok, bytes, error?}: error "too-big" | "newline" | "empty" | "kind" */
    juce::var setLanes(const juce::String& body, const juce::String& version, const juce::String& songId, const juce::String& kind);
    juce::var setMoods(const juce::String& moodsArrayJson, const juce::String& moodsVersion, const juce::String& songId, const juce::String& keysVersion);
    /** [{song, path, sha256, size, name}] (at most 8; replaces the list) */
    void offerAudio(const juce::var& offers);
    /** {ok:true, id} | {ok:false, code, error}: code "no-unreal" | "busy" | "unknown-type" | "bad-body" */
    juce::var request(const juce::String& type, const juce::var& body);
    /** {ok, kind, id, text, bytes} | {ok:false, error} - kind inspect | bindings | bake, id or "latest" */
    juce::var take(const juce::String& kind, const juce::String& id) const;
    /** what the plugin asked and the page has not seen yet: [{key, what, body}] (each is handed out once) */
    juce::var takeAsks();
    /** the page's answer to one of them; `fields` {ok, ...} goes to the plugin as an `answer` line. False: no such ask */
    bool answerAsk(const juce::String& key, const juce::var& fields);
    /** the 2.16 status, events after sinceEventSeq */
    juce::var status(juce::int64 sinceEventSeq) const;
    double clockNow() const;

    // seams
    double positionAt(double mono) const;
    std::function<double()> monoClock, wallClock;
    std::function<std::vector<strukture::timecode::NetInterface>()> interfaces;
    std::function<juce::String()> nonceSource;
    std::function<juce::String(const juce::String& adapterId)> networkCategory;
    /** the network rule for one peer (default: wire::peerAllowed over the adapters StruKture knows) - tests make a
     *  loopback peer count as routed */
    std::function<bool(const juce::String& localIp, const juce::String& peerIp, bool allowRouted)> peerRule;
    const BridgeProduct product;
    Limits limits;

    class Session;
    class Connection;
    struct State;

private:
    std::unique_ptr<State> s;

    JUCE_DECLARE_NON_COPYABLE(UnrealBridgeServer)
};

} // namespace strukture::unreal
