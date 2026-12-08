// backup/BackupWire.h - BACKUP STRUKTURE [0.43.0]: the pure wire pieces: the token id, the proofs and the session key,
// the MAC tail, the replay window, the beacon / heartbeat / line codecs, the version compare (spec 1.4.2-1.4.6, 1.4.12).
// No sockets, no threads - unit-tested in tests/test_backup_wire.cpp, and spoken by scripts/backup_fake.py byte for byte
// (docs/BACKUP_PROTOCOL.md).
//
// Every HMAC is HMAC-SHA256 over the message's UTF-8 bytes, keyed with the key's ASCII bytes: the normalised 20-character
// pair token K for the pairing, the 64 hex of the session key for the MAC tail. Every message starts "strukture-backup-1|"
// (its own domain: a token typed into the UNREAL BRIDGE and the BACKUP never gives one the other's id or proofs).

#pragma once

#include <juce_core/juce_core.h>

#include "backup/BackupTypes.h"

#include <cstdint>
#include <limits>
#include <string>
#include <utility>
#include <vector>

namespace strukture::backup::wire {

// ---- the secrets (1.4.3) ------------------------------------------------------------------------------------------------

/** HMAC-SHA256 of `message`, keyed with `key`'s bytes, as 64 lowercase hex */
std::string hmacHex(const std::string& key, const std::string& message);
/** hmac(K, "strukture-backup-1|id"), its first 8 hex: names a pair token in the beacon and the hello without revealing it */
juce::String tokenId(const juce::String& normalized);
/** the client's proof: hmac(K, "strukture-backup-1|client|" + cid + "|" + sid + "|" + nonce + "|" + clientNonce) */
juce::String clientProof(const juce::String& normalized, const juce::String& cid, const juce::String& sid,
                         const juce::String& nonce, const juce::String& clientNonce);
/** the server's proof: hmac(K, "strukture-backup-1|server|" + sid + "|" + cid + "|" + clientNonce + "|" + nonce) */
juce::String serverProof(const juce::String& normalized, const juce::String& sid, const juce::String& cid,
                         const juce::String& clientNonce, const juce::String& nonce);
/** hmac(K, "strukture-backup-1|session|" + session + "|" + clientNonce + "|" + nonce): 64 hex, both sides */
juce::String sessionKey(const juce::String& normalized, const juce::String& session, const juce::String& clientNonce,
                        const juce::String& nonce);

// ---- the MAC tail (1.4.4) -----------------------------------------------------------------------------------------------

inline constexpr size_t kTailChars = 24;          // ,"m":"<16 hex>"}

/** text (a JSON object ending in '}') with its last '}' replaced by ,"m":"<16 hex>"} where the 16 hex are the first of
 *  hmac(sessionKey, "strukture-backup-1|" + channel + "|" + text); channel "udp" or "tcp" */
std::string seal(const std::string& sessionKey, const char* channel, const std::string& text);
/** ends in a MAC tail's exact shape (,"m":"<16 lowercase hex>"}) */
bool hasTail(const std::string& sealed);
enum class Opened { ok, noTail, badMac };
/** checks the tail in constant time; on ok `text` is the message as it was MAC'd (the tail stripped, '}' put back) */
Opened open(const std::string& sessionKey, const char* channel, const std::string& sealed, std::string& text);

/** a line's body with the session's words added before its closing brace: {...,"sid":"<session>","s":<seq>} */
std::string withSession(const std::string& body, const juce::String& sid, juce::int64 seq);

// ---- the datagram replay window (1.4.4): one per session, across every path ---------------------------------------------

class ReplayWindow {
public:
    enum class Seen { fresh, replay, old };
    explicit ReplayWindow(int width = 128) : size(juce::jlimit(1, 1024, width)) {}
    /** fresh: never seen and inside the window (the window moves on); replay: seen; old: below the window */
    Seen accept(juce::int64 seq);
    void reset() { highestSeen = -1; bits.clear(); }
    juce::int64 highest() const { return highestSeen; }

private:
    int size;
    juce::int64 highestSeen = -1;
    std::vector<bool> bits;                          // bits[i]: highestSeen - i was seen
};

// ---- versions (D12, 1.4.12) ---------------------------------------------------------------------------------------------

struct Compared { Compat compat = Compat::unknown; juce::String why; };   // why: proto | sch | anv | ev | lf | ver | build | ""
/** protocol, PROJECT_SCHEMA, AN_CACHE_V, EVALUATOR_VERSION or LANES_FEED_SCHEMA differ: refused (nothing copied, never
 *  armed); the app version or build only: warn; the page's four unknown on either side: unknown */
Compared compare(const Versions& mine, const Versions& peer);
/** {proto, ver, build, sch, anv, ev, lf} (sch .. lf null while the page has not said) */
juce::var versionsVar(const Versions& v);
bool parseVersions(const juce::var& v, Versions& out);

// ---- the beacon (1.4.2): unauthenticated, never the token ---------------------------------------------------------------

struct Beacon {
    Versions vers;
    juce::String peer, host, tok, role = "boot";
    Designation des = Designation::main;
    int tcp = 0, udp = 0;
    std::vector<std::pair<juce::String, int>> addr;   // (IPv4, prefix) of every path adapter
    std::vector<juce::String> all;                    // [32] every IPv4 of the sender (its traffic from any is its own)
    juce::int64 e = 0, seq = 0;
};
std::string beaconText(const Beacon& b);
bool parseBeacon(const juce::var& v, Beacon& out);

// ---- the heartbeat (1.4.5) ----------------------------------------------------------------------------------------------

inline constexpr double kNull = std::numeric_limits<double>::quiet_NaN();

struct PageView {                                   // pg: the sender's page
    double age = 0.0;                               // ms since it last pushed (native measures it)
    juce::String bz;                                // "" | "load" | "project"
    double bzs = 0.0, hz = 0.0;
    bool hid = false, str = false, pl = false;
};
struct TransportView {                              // tp: the LIVE computer's transport
    juce::String s, sw, nx;
    bool pl = false, lo = false, rd = false;
    double p = 0.0, g = 0.0, h = 0.0, r = 1.0, rv = 100.0, la = kNull, lb = kNull, d = 0.0;
    double at = 0.0;                                // the reading's time on the sender's native clock (s)
};
struct Heartbeat {
    juce::String sid;
    juce::int64 s = 0;
    double mono = 0.0;
    juce::int64 e = 0;
    juce::String r = "boot", w = "none";            // role; the sender's watch
    bool ar = false, is = false, hd = false;        // armed, IN SYNC (a STANDBY); the gate held
    bool so = false;                                // [N-A] LIVE by a switch-on, the peer not heard yet: it claims no term
    juce::String show;
    juce::int64 rev = 0, ap = 0, lv = 0;
    PageView pg;
    bool hasTp = false;
    TransportView tp;
    int sn = -1;                                    // -1 null, 0, 1 (1.4.11)
    double hy = -1.0;                               // ms since the sender last heard the receiver (-1: never)
    juce::String pa;                                // the address this datagram was sent to: the path at the receiver
};
/** the heartbeat without its MAC tail, <= 1000 bytes for any sane field values */
std::string heartbeatText(const Heartbeat& h);
bool parseHeartbeat(const juce::var& v, Heartbeat& out);

// ---- text ---------------------------------------------------------------------------------------------------------------

/** the UTF-8 text in pieces of at most maxBytes, each cut back to a code point boundary (the wire::laneParts rule) */
std::vector<std::string> cutUtf8(const std::string& text, size_t maxBytes);
/** a JSON object as one compact line (net::appendJson); non-finite numbers are written null */
std::string jsonOf(const juce::var& v);
/** "host" or "host:port" -> host, and the port (defaultPort when none) */
juce::String splitHostPort(const juce::String& text, int defaultPort, int& port);
/** a number of a var, or fallback when it is none */
double number(const juce::var& v, double fallback);

} // namespace strukture::backup::wire
