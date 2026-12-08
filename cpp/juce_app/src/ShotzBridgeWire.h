// ShotzBridgeWire.h - the SHOTZ BRIDGE's pure pieces [0.51.0]: the HMAC-SHA256 challenge in the strukture-shotz-1| domain,
// the hand-built lines of protocol 1 (docs/SHOTZ_BRIDGE_PROTOCOL.md, sections 5-15) in their fixed field order and
// notation, the status check of section 11.2 and the port refusal of section 3. No sockets, no threads - unit-tested in
// tests/test_shotz_bridge.cpp. The token, the numbers, the strings and the network rule are the UNREAL BRIDGE's
// (UnrealBridgeWire.h), shared as BACKUP and the WEB REMOTE share them.

#pragma once

#include <juce_core/juce_core.h>

#include "UnrealBridgeWire.h"

#include <cmath>
#include <limits>
#include <memory>
#include <string>
#include <vector>

namespace strukture::shotz::wire {

using Line = std::shared_ptr<const std::string>;
using strukture::unreal::wire::constantTimeEqual;
using strukture::unreal::wire::fixed;
using strukture::unreal::wire::formatToken;
using strukture::unreal::wire::isLowerHex;
using strukture::unreal::wire::isToken;
using strukture::unreal::wire::isoUtc;
using strukture::unreal::wire::ipv4Text;
using strukture::unreal::wire::jsonString;
using strukture::unreal::wire::jsonValue;
using strukture::unreal::wire::makeLine;
using strukture::unreal::wire::makeNonce;
using strukture::unreal::wire::makeToken;
using strukture::unreal::wire::normalizeToken;
using strukture::unreal::wire::parseIpv4;
using strukture::unreal::wire::peerAllowed;
using strukture::unreal::wire::sanitize;

inline constexpr int kProtocol = 1;
inline constexpr int kDefaultPort = 47970;
inline constexpr int kReservedPort = 47979;   // a beacon's, one day (protocol 1 has none)
inline constexpr double kNull = std::numeric_limits<double>::quiet_NaN();   // a number written as null

/** the first 8 hex of HMAC(K, "strukture-shotz-1|id") */
juce::String tokenId(const juce::String& normalized);
juce::String clientProof(const juce::String& normalized, const juce::String& clientId, const juce::String& nonce, const juce::String& clientNonce);
juce::String serverProof(const juce::String& normalized, const juce::String& clientNonce, const juce::String& nonce);

/** a song named on a line: `setIndex` and `name` are left out of a mirror's */
struct SongRef {
    bool has = false;
    juce::String id, name, sha256;   // sha256 "" -> null
    int setIndex = 0;
};
struct IncomingRef {
    bool has = false;
    juce::String id, name, sha256;
    bool failed = false;
};

/** what one transport line says (section 9) */
struct TransportFrame {
    juce::int64 seq = 0;
    double sentMono = 0.0, monoSec = 0.0, wallSec = 0.0, positionSec = 0.0, rate = 1.0, rateV = 100.0, durationSec = 0.0;
    bool playing = false;
    juce::String state = "paused";               // playing | paused | loading | stale
    bool loop = false; double loopA = 0.0, loopB = 0.0;
    SongRef song;
    IncomingRef incoming;
    juce::String role = "off";
    juce::int64 epoch = 0;
    bool claimsTerm = true;
    double lagMs = kNull, pushAgeMs = kNull;     // NaN -> null
    juce::String reason = "tick";
};
/** the transport line in section 9's field order, with its '\n' */
std::string transportLine(const TransportFrame& f);

/** what one mirror line says (section 10.1) */
struct MirrorFrame {
    juce::int64 seq = 0;
    double sentMono = 0.0, monoSec = 0.0, positionSec = 0.0;
    bool playing = false;
    SongRef song;
    juce::String role = "off";
    juce::int64 epoch = 0;
};
std::string mirrorLine(const MirrorFrame& f);

/** the role line (section 8) */
struct RoleFrame {
    juce::String role = "off", from = "off";
    juce::int64 epoch = 0;
    bool claimsTerm = true, held = false;
    juce::String serves = "transport", cause = "start";
    double atMono = 0.0;
    juce::String designation;                    // "" -> null
    juce::String peerHost, peerDesignation;      // no host -> peer null
    juce::String fireFloorSong;                  // "" -> fireFloor null
    double fireFloorSec = 0.0;
};
std::string roleLine(const RoleFrame& f);

/** feed (section 10.4): `by` "" -> null */
std::string feedLine(bool feeder, const juce::String& reason, const juce::String& by);

/** info (section 10.3) */
struct InfoFrame {
    bool hasFeeder = false;
    juce::String feederHost, feederVersion;
    bool feederFake = false;
    bool pluginPresent = false, pluginOn = false;
    double outputLatencyMs = kNull;
    int clients = 0;
    juce::int64 lines = 0, msgs = 0, dropped = 0, notFeeder = 0, bad = 0, overCap = 0;
};
std::string infoLine(const InfoFrame& f);

/** welcome (section 5) up to rxWall: the sender adds ,"txMono":..,"txWall":..} as the line enters the socket */
struct WelcomeHead {
    juce::String version, build, host, project, session, computerId, serverProof;
    int connection = 0, transportHz = 20;
    juce::int64 maxLineBytes = 65536;
    bool feeder = false;
    juce::var t0;
    double rxMono = 0.0, rxWall = 0.0;
};
std::string welcomeHead(const WelcomeHead& w);

/** show (section 10.2): `v`, `type` and `rev`, then the page's object's own fields in its order (any v / type / rev of
 *  its own left out). "" when `page` is not an object or the line would be over maxBytes */
std::string showLine(const juce::var& page, juce::int64 rev, size_t maxBytes);
/** the page's fields as the show line carries them (",\"name\":...", no braces): built once, off the server's lock */
std::string showBody(const juce::var& page);
/** the show line of a rev and a body (showBody), with its '\n' */
std::string showLineOf(juce::int64 rev, const std::string& body);

/** StruKture's error (section 15): {"v":1,"type":"error","code","message","fatal",...extra} */
Line errorLine(const juce::String& code, const juce::String& message, bool fatal, const juce::var& extra = {});
/** the one error with no message: {"v":1,"type":"error","code":"auth-challenge","nonce":<nonce>,"fatal":false} */
Line challengeLine(const juce::String& nonce);
juce::String byeMessage(const juce::String& reason);
Line byeLine(const juce::String& reason);
/** the fixed message of an error code (section 15; auth-network and auth-wait take their subnet and seconds) */
juce::String errorMessage(const juce::String& code);
juce::String authNetworkMessage(const juce::String& subnet);
juce::String authWaitMessage(int seconds);

/** one status entry as delivered: a whole number that fits in 32 bits as int, any other number as double, strings with
 *  their control characters removed */
struct StatusEntry {
    juce::String address;
    juce::Array<juce::var> args;
};
struct StatusCheck {
    bool ok = false;                             // a status line with `msgs` an array
    bool hasSeq = false;
    double seq = 0.0;
    std::vector<StatusEntry> kept;
    int dropped = 0;                             // entries that failed a check (and any over maxEntries)
};
/** `^/shotz/status/[A-Za-z0-9/_.-]{1,48}$` */
bool statusAddressOk(const juce::String& address);
/** the per-entry and per-line checks of section 11.2 (not the rates, not the seq order: the connection keeps those) */
StatusCheck validateStatus(const juce::var& line, int maxEntries = 64, int maxArgs = 8, int maxChars = 200);

/** a configured port of another part of StruKture, and who it is ("the UNREAL BRIDGE is set to 47931") */
struct PortUse {
    int port = 0;
    juce::String owner;
};
/** why the bridge cannot use `port` (said after `port <n> not taken: `), "" when it is fine: the fixed list of section 3
 *  (the SHOTZ BRIDGE's own 47970 excepted), then `inUse` */
juce::String portProblem(int port, const std::vector<PortUse>& inUse = {});

} // namespace strukture::shotz::wire
