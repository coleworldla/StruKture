// ShotzBridgeServer.h - the SHOTZ BRIDGE [0.51.0]: StruKture listens (TCP 47970, this computer only by default) and SHOTZ
// connects, pairs with the bridge token (an HMAC-SHA256 challenge in its own strukture-shotz-1| domain - the token never
// travels), follows the heard playhead with the song's id and sha256, the exact rate and the BACKUP role and epoch, and
// sends its own state and camera cuts back for the SHOTZ analyzer plugin. Protocol 1 is docs/SHOTZ_BRIDGE_PROTOCOL.md;
// the page <-> native contract is the shotzBridge* native functions (WebBridge.h). Golden sessions:
// scripts/tests/shotz_bridge_session.jsonl. A sibling of the UNREAL BRIDGE (its skeleton copied, nothing shared but the
// wire helpers); it knows nothing of OscRouter: the feeder's status leaves through onStatus.
//
// Threads (none of them the message thread or the audio callback, which never wait on the network):
//   listener  - waits on its listening sockets 25 ms at a time and accepts only when one is ready; the pending caps,
//               lockouts and the network rule; re-checks the chosen adapter every 10 s
//   client    - one per connection: the read loop, the handshake, time replies, heartbeats, status in; closes its own
//               socket; calls onStatus with the feeder's entries
//   pump      - Priority::high: the one thread that queues transport, mirror and role lines - the ordered changes first,
//               then the 20 Hz tick (or the mirror once a second), info, show; the new connections' first lines;
//               reaping and the feeder's promotion
//   reaper    - joins a stopped session's threads, so stop() returns at once and the port is free when it does
// setTransport, setShow, setInfo (the message thread), setGateHeld, setBackupState and seed (a BACKUP thread or the
// message thread) only store, append to the ordered changes and wake the pump: a short lock, never a socket call.
//
// The connected sockets are non-blocking and read only with net::recvSome after net::waitIo said readable
// (net/SocketIo.h): StreamingSocket::read(..., true) is never called on them.

#pragma once

#include <juce_core/juce_core.h>

#include "ShotzBridgeWire.h"
#include "timecode/NetInterfaces.h"

#include <atomic>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace strukture::shotz {

using StatusEntry = wire::StatusEntry;

struct BridgeConfig {
    int port = wire::kDefaultPort;    // 1024..65535; 0 = any free port (tests)
    juce::String interfaceAddress = "127.0.0.1";   // "127.0.0.1" · "all" · an IPv4 of this computer ("" -> no-interface)
    juce::String interfaceName;       // the adapter's name as last resolved (follows a DHCP change)
    bool allowRouted = false;
    juce::String project;
    /** the configured ports of the rest of StruKture, refused at start (the UNREAL BRIDGE's, the BACKUP pair, OSC
     *  INCOMING, MCP, NETWORK VIEWER) */
    std::vector<wire::PortUse> inUse;
};

struct Limits {                       // public: tests shrink them before start(); protocol section 12
    double firstHelloSec = 2.0, proofSec = 2.0, preAuthSec = 4.0, helloFreshSec = 3.0, silentSec = 20.0;
    double lockoutWindowSec = 60.0, lockoutSec = 60.0; int badTokensForLockout = 5;
    double refusalDedupSec = 600.0, refusalSummarySec = 60.0;
    size_t maxPreAuthLineBytes = 64u << 10, maxLineBytes = 1u << 20, maxKeptLineBytes = 64u << 10, maxSendLineBytes = 256u << 10,
           maxQueuedBytes = 1u << 20;
    int maxJsonDepth = 32, maxPendingPerAddress = 2, maxPending = 16, maxPaired = 4, maxBadJsonInARow = 5, maxTimeRepliesPerSec = 50;
    int maxStatusLinesPerSec = 100, maxStatusEntriesPerSec = 600, maxStatusEntries = 64, maxStatusArgs = 8, maxStatusChars = 200;
    // the transport: the UNREAL BRIDGE's anchor, with the page stale after 1.5 s (SHOTZ holds on pushAgeMs earlier)
    double transportPeriodSec = 0.050, mirrorPeriodSec = 1.0, infoPeriodSec = 1.0, seekJumpSec = 0.020, reanchorSec = 0.003,
           maxPageLagSec = 2.5, minPageLagSec = -0.005, stalePageSec = 1.5, maxHoldSec = 1.0;
    double feedReclaimSec = 20.0, overCapErrorSec = 60.0, statusLogSec = 60.0, pushGapLogSec = 60.0, slowCloseSec = 1.0;
    double rebindCheckSec = 10.0;
    int eventRing = 1000, eventsPerStatus = 200, stopFlushMs = 150;
};

/** a BACKUP role change as RoleChange carries it (backup/BackupPeer.h), names as BACKUP's toString gives them */
struct BackupState {
    juce::String role = "off", from = "off", cause = "boot";
    juce::int64 epoch = 0;
    double atMono = 0.0;                 // 0: now
    juce::String designation;            // this computer's: "MAIN" | "BACKUP"
    juce::String peerHost, peerDesignation;
    juce::String fireFloorSong;
    double fireFloorSec = 0.0;
};

class ShotzBridgeServer {
public:
    static constexpr int kDefaultPort = wire::kDefaultPort, kReservedPort = wire::kReservedPort, kProtocol = wire::kProtocol;

    ShotzBridgeServer();
    ~ShotzBridgeServer();                                    // stop("closing"), then joins the reaper (<= 2 s)

    /** where the token and the computerId live (shotz-bridge.json): the first is the primary copy (read lazily) */
    void setTokenFiles(const juce::Array<juce::File>& files);
    void setAppInfo(const juce::String& version, const juce::String& build, const juce::String& host);

    /** stops a running session first ("restarting"); false with `error` (and status().errorCode) when it cannot listen.
     *  The native side never retries: the page does, every 5 s while the switch is on */
    bool start(const BridgeConfig& config, juce::String& error);
    /** same port + interface: allowRouted and the project; Allow routed computers switched off closes every connection
     *  the network rule now refuses (error auth-network, fatal) */
    void reconfigure(const BridgeConfig& config);
    /** returns in < 20 ms; the port is free when it returns; every paired SHOTZ served transport gets a last transport
     *  (reason stopping), then every one gets bye <reason> */
    void stop(const juce::String& reason);
    bool isRunning() const;
    int port() const;
    BridgeConfig config() const;

    juce::String token();                                    // formatted - for COPY and SHOW only, never in a status
    juce::String newToken();
    bool setToken(const juce::String& text, juce::String& error);
    void clearLockouts();
    juce::String computerId();

    void setProject(const juce::String& project);
    /** the page's playhead push (shotzBridgeFeed.ts): pushSeq, feedId, positionSec, holdSec, playing, rate, rateV,
     *  durationSec, loopEnabled, loopStartSec, loopEndSec, song {id, name, sha256, setIndex}, incoming {id, name, sha256,
     *  failed}, switching, pageMonoSec, pageWallMs, outputLatencyMs, cause */
    void setTransport(const juce::var& push);
    /** the page's show object (protocol 10.2 without rev; the native side numbers it); {ok, bytes, error?} */
    juce::var setShow(const juce::var& show);
    /** {pluginPresent, pluginOn} */
    void setInfo(const juce::var& info);

    /** this computer's OutputGate moved (its own listener): a change of `held` is a role line (cause gate) */
    void setGateHeld(bool held);
    /** a BACKUP role change (WebBridge::onBackupRole): role off -> epoch 0, claimsTerm true, no designation or peer;
     *  role live with cause enable -> claimsTerm false until the next one; `listen` is never reported */
    void setBackupState(const BackupState& change);
    /** protocol section 8 rule 5. onlyIfNoRoleChange: applied only when no setBackupState came since the last plain seed.
     *  A seed is never live (nor listen): such a seed is not applied. True when applied */
    bool seed(const juce::String& role, juce::int64 epoch, bool held, bool onlyIfNoRoleChange, const juce::String& designation = {});

    /** the page's status object, events after sinceEventSeq (the token never: tokenTail is its last 4 characters) */
    juce::var status(juce::int64 sinceEventSeq) const;
    double clockNow() const;

    // seams
    std::function<double()> monoClock, wallClock;
    std::function<std::vector<strukture::timecode::NetInterface>()> interfaces;
    std::function<juce::String()> nonceSource;
    std::function<juce::String(const juce::String& adapterId)> networkCategory;
    std::function<bool(const juce::String& localIp, const juce::String& peerIp, bool allowRouted)> peerRule;
    /** the feeder's kept status entries, in order, on its connection's thread (no lock held) - WebBridge posts them to
     *  the message thread and into OscRouter::deliverInbound */
    std::function<void(std::vector<StatusEntry> entries, juce::String host, int port)> onStatus;
    Limits limits;

    /** tests: wake the pump and return once a whole pass of it began after this call and ended (<= 1 s) */
    void pumpNow();

    class Session;
    class Connection;
    struct State;

private:
    std::unique_ptr<State> s;

    JUCE_DECLARE_NON_COPYABLE(ShotzBridgeServer)
};

} // namespace strukture::shotz
