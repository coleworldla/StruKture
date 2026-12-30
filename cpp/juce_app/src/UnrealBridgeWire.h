// UnrealBridgeWire.h - the UNREAL BRIDGE's pure pieces [0.41.0]: the bridge token and its HMAC-SHA256 challenge, the
// fixed-notation numbers and the hand-built lines of protocol 1 (docs/UNREAL_BRIDGE_PROTOCOL.md, sections 4-10),
// the network rule. No sockets, no threads - unit-tested in tests/test_unreal_bridge.cpp.

#pragma once

#include <juce_core/juce_core.h>

#include "timecode/NetInterfaces.h"

#include <memory>
#include <string>
#include <vector>

namespace strukture::unreal::wire {

using Line = std::shared_ptr<const std::string>;

/** The token alphabet (Crockford base 32): no I, L, O, U. */
inline constexpr const char* kTokenAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 20 characters (100 bits from the OS random source) formatted XXXX-XXXX-XXXX-XXXX-XXXX. */
juce::String makeToken();
/** 8 random bytes as 16 lowercase hex characters. */
juce::String makeNonce();
/** upper-cased, '-', ' ' and '_' removed, O -> 0, I and L -> 1 */
juce::String normalizeToken(const juce::String& text);
/** exactly 20 characters of the alphabet (a normalised token) */
bool isToken(const juce::String& normalized);
juce::String formatToken(const juce::String& normalized);
/** equal bytes, in a time that does not depend on where they differ */
bool constantTimeEqual(const juce::String& a, const juce::String& b);

/** HMAC-SHA256 (RFC 2104 over juce::SHA256) of the message's UTF-8 bytes, keyed with the key's bytes, as 64 hex. */
juce::String hmacSha256Hex(const juce::String& keyAscii, const juce::String& message);
/** the first 8 hex of HMAC(K, "strukture-bridge-1|id"): names a token without revealing it */
juce::String tokenId(const juce::String& normalized);
juce::String clientProof(const juce::String& normalized, const juce::String& clientId, const juce::String& nonce, const juce::String& clientNonce);
juce::String serverProof(const juce::String& normalized, const juce::String& clientNonce, const juce::String& nonce);
bool isLowerHex(const juce::String& s, int length);

/** fixed notation in the classic locale with `places` decimals (never "e+"); trim drops trailing zeros (and a bare
 *  '.'); a non-finite value is written 0 */
juce::String fixed(double v, int places, bool trim = false);
/** a JSON string literal of UTF-8 text: '"', '\\' and control characters escaped, everything else byte for byte */
void appendJsonString(std::string& out, const char* utf8, size_t n);
std::string jsonString(const juce::String& s);
/** a var as a compact JSON value (JSON::toString on one line), void as null */
std::string jsonValue(const juce::var& v);

/** what one transport line says (2.8) */
struct TransportFrame {
    juce::int64 seq = 0;
    double monoSec = 0.0, wallSec = 0.0, positionSec = 0.0, rate = 1.0, durationSec = 0.0;
    bool playing = false, live = false, stale = false;
    juce::String liveCause = "startup";
    bool loop = false; double loopA = 0.0, loopB = 0.0;
    bool hasSong = false; juce::String songId, songName;
    juce::String lanesVersion, moodsVersion;   // "" -> null
    juce::String reason = "tick";
};
/** the transport line, built by hand in 2.8's field order, with its '\n' */
std::string transportLine(const TransportFrame& f);

/** what lanesBegin says besides the version (2.9) */
struct LanesHead {
    juce::String kind = "keys";
    juce::String keysVersion, moodsVersion, song;   // "" -> null
};
/** lanesBegin, the lanesParts (each `data` at most partBytes bytes of the body's UTF-8 text, cut back to a code point
 *  boundary) and lanesEnd: each line shared by every connection, never copied per connection */
std::vector<Line> laneParts(const std::string& bodyUtf8, const juce::String& version, const LanesHead& head, size_t partBytes);
/** the string value of "key" in the first `scanBytes` of a JSON object's text ("" when it is null or absent): the
 *  feed body's head fields (field order fixed, 2.9.1) without parsing the body */
juce::String headField(const std::string& json, const char* key, size_t scanBytes = 2048);

/** {"v":1,"type":"error","code","message","id","fatal",...extra} with its '\n' */
Line errorLine(const juce::String& code, const juce::String& message, const juce::var& id, bool fatal, const juce::var& extra = {});
Line byeLine(const juce::String& reason, const juce::String& bridge = "UNREAL BRIDGE", const juce::String& app = "Unreal");
juce::String byeMessage(const juce::String& reason, const juce::String& bridge = "UNREAL BRIDGE", const juce::String& app = "Unreal");
Line roleLine(const juce::String& role, const juce::String& reason);
Line makeLine(std::string text);   // adds the '\n' when missing
Line lineOf(const juce::var& message);   // a DynamicObject as one line

/** the network rule (2.4): a loopback local address takes only a loopback peer; otherwise the interface holding
 *  localIp must hold peerIp in its subnet, unless allowRouted */
bool peerAllowed(const juce::String& localIp, const juce::String& peerIp,
                 const std::vector<strukture::timecode::NetInterface>& interfaces, bool allowRouted);
bool parseIpv4(const juce::String& text, std::array<uint8_t, 4>& out);
juce::String ipv4Text(const std::array<uint8_t, 4>& ip);
/** the beacon's port is refused natively ("port-reserved"); the page refuses the rest (unrealPortProblem) */
bool isReservedPort(int port, int beaconPort);

/** text from the network as the panel may show it: control characters dropped, trimmed, at most maxChars */
juce::String sanitize(const juce::String& text, int maxChars);
/** "9.4 MB" (MB = 1 048 576 bytes, one decimal) */
juce::String megabytes(juce::int64 bytes);
/** "2026-10-21T03:04:28.746Z": milliseconds since 1970 as UTC ISO 8601 (unreal-bridge.json's `created`) [0.41.0] */
juce::String isoUtc(juce::int64 msSinceEpoch);

} // namespace strukture::unreal::wire
