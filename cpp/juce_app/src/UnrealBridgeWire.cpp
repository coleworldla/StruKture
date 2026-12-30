// UnrealBridgeWire.cpp - see the header. [0.41.0]

#ifdef _WIN32
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #ifndef WIN32_LEAN_AND_MEAN
  #define WIN32_LEAN_AND_MEAN
 #endif
 #include <windows.h>
 #include <bcrypt.h>
 #pragma comment(lib, "bcrypt.lib")
#endif

#include "UnrealBridgeWire.h"
#include "net/SocketIo.h"

#include <juce_cryptography/juce_cryptography.h>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>

namespace strukture::unreal::wire {

namespace {
    void randomBytes(uint8_t* out, size_t n) {
#ifdef _WIN32
        if (BCryptGenRandom(nullptr, out, static_cast<ULONG>(n), BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0) return;
#elif defined(__APPLE__)
        arc4random_buf(out, n);
        return;
#endif
        std::random_device rd;
        for (size_t i = 0; i < n; ++i) out[i] = static_cast<uint8_t>(rd() & 0xff);
    }

    const char* hexDigits = "0123456789abcdef";

    juce::String hexOf(const uint8_t* p, size_t n) {
        std::string s;
        s.reserve(n * 2);
        for (size_t i = 0; i < n; ++i) { s += hexDigits[p[i] >> 4]; s += hexDigits[p[i] & 15]; }
        return juce::String(s);
    }
}

juce::String makeToken() {
    uint8_t bytes[13] = {};
    randomBytes(bytes, sizeof(bytes));
    juce::String norm;
    // 20 x 5 bits from the first 100 of the 104 random bits
    for (int i = 0; i < 20; ++i) {
        int v = 0;
        for (int b = 0; b < 5; ++b) {
            const int bit = i * 5 + b;
            v = (v << 1) | ((bytes[bit / 8] >> (7 - bit % 8)) & 1);
        }
        norm += kTokenAlphabet[v];
    }
    return formatToken(norm);
}

juce::String makeNonce() {
    uint8_t bytes[8] = {};
    randomBytes(bytes, sizeof(bytes));
    return hexOf(bytes, sizeof(bytes));
}

juce::String normalizeToken(const juce::String& text) {
    juce::String out;
    for (auto p = text.getCharPointer(); ! p.isEmpty();) {
        auto c = juce::CharacterFunctions::toUpperCase(p.getAndAdvance());
        if (c == '-' || c == ' ' || c == '_') continue;
        if (c == 'O') c = '0';
        else if (c == 'I' || c == 'L') c = '1';
        out += juce::String::charToString(c);
    }
    return out;
}

bool isToken(const juce::String& normalized) {
    if (normalized.length() != 20) return false;
    for (auto p = normalized.getCharPointer(); ! p.isEmpty();)
        if (std::strchr(kTokenAlphabet, static_cast<int>(p.getAndAdvance())) == nullptr) return false;
    return true;
}

juce::String formatToken(const juce::String& normalized) {
    juce::String out;
    for (int i = 0; i < normalized.length(); i += 4) {
        if (i > 0) out << "-";
        out << normalized.substring(i, i + 4);
    }
    return out;
}

bool constantTimeEqual(const juce::String& a, const juce::String& b) {
    const char* pa = a.toRawUTF8();
    const char* pb = b.toRawUTF8();
    const size_t na = std::strlen(pa), nb = std::strlen(pb);
    unsigned diff = static_cast<unsigned>(na ^ nb);
    const size_t n = na > nb ? na : nb;
    for (size_t i = 0; i < n; ++i) {
        const unsigned ca = i < na ? static_cast<unsigned char>(pa[i]) : 0u;
        const unsigned cb = i < nb ? static_cast<unsigned char>(pb[i]) : 0u;
        diff |= ca ^ cb;
    }
    return diff == 0;
}

juce::String hmacSha256Hex(const juce::String& keyText, const juce::String& message) {
    const char* key = keyText.toRawUTF8();
    size_t keyLen = std::strlen(key);
    uint8_t block[64] = {};
    if (keyLen > 64) {
        const auto digest = juce::SHA256(key, keyLen).getRawData();
        std::memcpy(block, digest.getData(), digest.getSize());
    } else {
        std::memcpy(block, key, keyLen);
    }
    const char* msg = message.toRawUTF8();
    const size_t msgLen = std::strlen(msg);
    juce::MemoryBlock inner;
    uint8_t pad[64];
    for (int i = 0; i < 64; ++i) pad[i] = static_cast<uint8_t>(block[i] ^ 0x36);
    inner.append(pad, 64);
    inner.append(msg, msgLen);
    const auto innerDigest = juce::SHA256(inner.getData(), inner.getSize()).getRawData();
    juce::MemoryBlock outer;
    for (int i = 0; i < 64; ++i) pad[i] = static_cast<uint8_t>(block[i] ^ 0x5c);
    outer.append(pad, 64);
    outer.append(innerDigest.getData(), innerDigest.getSize());
    const auto digest = juce::SHA256(outer.getData(), outer.getSize()).getRawData();
    return hexOf(static_cast<const uint8_t*>(digest.getData()), digest.getSize());
}

juce::String tokenId(const juce::String& normalized) {
    return hmacSha256Hex(normalized, "strukture-bridge-1|id").substring(0, 8);
}

juce::String clientProof(const juce::String& normalized, const juce::String& clientId, const juce::String& nonce, const juce::String& clientNonce) {
    return hmacSha256Hex(normalized, "strukture-bridge-1|client|" + clientId + "|" + nonce + "|" + clientNonce);
}

juce::String serverProof(const juce::String& normalized, const juce::String& clientNonce, const juce::String& nonce) {
    return hmacSha256Hex(normalized, "strukture-bridge-1|server|" + clientNonce + "|" + nonce);
}

bool isLowerHex(const juce::String& s, int length) {
    return s.length() == length && s.containsOnly("0123456789abcdef");
}

// ---- numbers and strings ------------------------------------------------------------------------------------------

juce::String fixed(double v, int places, bool trim) {
    if (! std::isfinite(v)) return "0";
    if (v == 0.0) v = 0.0;   // no "-0"
    auto s = places > 0 ? juce::String(v, places) : juce::String(static_cast<juce::int64>(std::llround(v)));
    if (s.startsWith("-") && s.removeCharacters("-0.").isEmpty()) s = s.substring(1);
    if (trim && s.containsChar('.')) {
        while (s.endsWithChar('0')) s = s.dropLastCharacters(1);
        if (s.endsWithChar('.')) s = s.dropLastCharacters(1);
    }
    return s;
}

void appendJsonString(std::string& out, const char* p, size_t n) { strukture::net::appendJsonString(out, p, n); }

std::string jsonString(const juce::String& s) {
    std::string out;
    const char* p = s.toRawUTF8();
    appendJsonString(out, p, std::strlen(p));
    return out;
}

std::string jsonValue(const juce::var& v) {
    if (v.isVoid() || v.isUndefined()) return "null";
    if (v.isString()) return jsonString(v.toString());
    if (v.isBool()) return static_cast<bool>(v) ? "true" : "false";
    if (v.isInt() || v.isInt64()) return juce::String(static_cast<juce::int64>(v)).toStdString();
    return juce::JSON::toString(v, juce::JSON::FormatOptions {}.withSpacing(juce::JSON::Spacing::none)).toStdString();
}

namespace {
    std::string nullableString(const juce::String& s) { return s.isEmpty() ? std::string("null") : jsonString(s); }
}

std::string transportLine(const TransportFrame& f) {
    std::string s;
    s.reserve(420);
    s += "{\"v\":1,\"type\":\"transport\",\"seq\":";
    s += juce::String(f.seq).toStdString();
    s += ",\"monoSec\":"; s += fixed(f.monoSec, 6).toStdString();
    s += ",\"wallSec\":"; s += fixed(f.wallSec, 6).toStdString();
    s += ",\"positionSec\":"; s += fixed(f.positionSec, 9).toStdString();
    s += ",\"playing\":"; s += f.playing ? "true" : "false";
    s += ",\"rate\":"; s += fixed(f.rate, 9, true).toStdString();
    s += ",\"live\":"; s += f.live ? "true" : "false";
    s += ",\"liveCause\":"; s += jsonString(f.liveCause);
    s += ",\"stale\":"; s += f.stale ? "true" : "false";
    s += ",\"durationSec\":"; s += fixed(f.durationSec, 6).toStdString();
    s += ",\"loop\":";
    if (f.loop) { s += "{\"a\":"; s += fixed(f.loopA, 9).toStdString(); s += ",\"b\":"; s += fixed(f.loopB, 9).toStdString(); s += "}"; }
    else s += "null";
    s += ",\"song\":";
    if (f.hasSong) { s += "{\"id\":"; s += jsonString(f.songId); s += ",\"name\":"; s += jsonString(f.songName); s += "}"; }
    else s += "null";
    s += ",\"lanesVersion\":"; s += nullableString(f.lanesVersion);
    s += ",\"moodsVersion\":"; s += nullableString(f.moodsVersion);
    s += ",\"reason\":"; s += jsonString(f.reason);
    s += "}\n";
    return s;
}

std::vector<Line> laneParts(const std::string& body, const juce::String& version, const LanesHead& head, size_t partBytes) {
    if (partBytes < 4) partBytes = 4;   // room for one code point
    std::vector<std::pair<size_t, size_t>> cuts;
    size_t at = 0;
    while (at < body.size()) {
        size_t end = at + partBytes < body.size() ? at + partBytes : body.size();
        while (end < body.size() && end > at && (static_cast<unsigned char>(body[end]) & 0xC0) == 0x80) --end;
        if (end == at) end = at + partBytes < body.size() ? at + partBytes : body.size();   // not UTF-8: cut anyway
        cuts.emplace_back(at, end);
        at = end;
    }
    const auto v = jsonString(version);
    std::vector<Line> out;
    out.reserve(cuts.size() + 2);
    std::string begin = "{\"v\":1,\"type\":\"lanesBegin\",\"version\":" + v + ",\"kind\":" + jsonString(head.kind)
                      + ",\"keysVersion\":" + nullableString(head.keysVersion) + ",\"moodsVersion\":" + nullableString(head.moodsVersion)
                      + ",\"song\":" + nullableString(head.song) + ",\"bytes\":" + std::to_string(body.size())
                      + ",\"parts\":" + std::to_string(cuts.size()) + "}\n";
    out.push_back(std::make_shared<const std::string>(std::move(begin)));
    for (size_t i = 0; i < cuts.size(); ++i) {
        std::string part;
        part.reserve(cuts[i].second - cuts[i].first + 96);
        part += "{\"v\":1,\"type\":\"lanesPart\",\"version\":";
        part += v;
        part += ",\"i\":";
        part += std::to_string(i);
        part += ",\"data\":";
        appendJsonString(part, body.data() + cuts[i].first, cuts[i].second - cuts[i].first);
        part += "}\n";
        out.push_back(std::make_shared<const std::string>(std::move(part)));
    }
    out.push_back(std::make_shared<const std::string>("{\"v\":1,\"type\":\"lanesEnd\",\"version\":" + v + "}\n"));
    return out;
}

juce::String headField(const std::string& json, const char* key, size_t scanBytes) {
    const std::string needle = std::string("\"") + key + "\"";
    const size_t limit = json.size() < scanBytes ? json.size() : scanBytes;
    const auto at = json.find(needle);
    if (at == std::string::npos || at > limit) return {};
    size_t i = at + needle.size();
    while (i < json.size() && (json[i] == ' ' || json[i] == '\t')) ++i;
    if (i >= json.size() || json[i] != ':') return {};
    ++i;
    while (i < json.size() && (json[i] == ' ' || json[i] == '\t')) ++i;
    if (i >= json.size() || json[i] != '"') return {};
    const size_t start = ++i;
    while (i < json.size() && json[i] != '"') {
        if (json[i] == '\\') return {};   // versions never need escapes
        ++i;
    }
    return juce::String::fromUTF8(json.data() + start, static_cast<int>(i - start));
}

// ---- lines --------------------------------------------------------------------------------------------------------

Line makeLine(std::string text) {
    if (text.empty() || text.back() != '\n') text += '\n';
    return std::make_shared<const std::string>(std::move(text));
}

Line lineOf(const juce::var& message) {
    std::string s;
    strukture::net::appendJson(s, message);
    return makeLine(std::move(s));
}

Line errorLine(const juce::String& code, const juce::String& message, const juce::var& id, bool fatal, const juce::var& extra) {
    std::string s = "{\"v\":1,\"type\":\"error\",\"code\":" + jsonString(code) + ",\"message\":" + jsonString(message)
                  + ",\"id\":" + jsonValue(id) + ",\"fatal\":" + (fatal ? "true" : "false");
    if (auto* o = extra.getDynamicObject())
        for (const auto& p : o->getProperties()) s += "," + jsonString(p.name.toString()) + ":" + jsonValue(p.value);
    s += "}";
    return makeLine(std::move(s));
}

juce::String byeMessage(const juce::String& reason, const juce::String& bridge, const juce::String& app) {
    if (reason == "stopped") return "StruKture's " + bridge + " was switched off";
    if (reason == "closing") return "StruKture is closing";
    if (reason == "restarting") return "the " + bridge + " moved to another port or network";
    if (reason == "replaced") return "the same " + app + " connected again";
    if (reason == "token-changed") return juce::String::fromUTF8("StruKture has a new bridge token \xe2\x80\x94 pair again");
    if (reason == "silent") return "nothing heard for 20 s";
    return reason;
}

Line byeLine(const juce::String& reason, const juce::String& bridge, const juce::String& app) {
    return makeLine("{\"v\":1,\"type\":\"bye\",\"reason\":" + jsonString(reason) + ",\"message\":" + jsonString(byeMessage(reason, bridge, app)) + "}");
}

Line roleLine(const juce::String& role, const juce::String& reason) {
    return makeLine("{\"v\":1,\"type\":\"role\",\"role\":" + jsonString(role) + ",\"readOnly\":" + (role == "primary" ? "false" : "true")
                    + ",\"reason\":" + jsonString(reason) + "}");
}

// ---- network ------------------------------------------------------------------------------------------------------

bool parseIpv4(const juce::String& text, std::array<uint8_t, 4>& out) {
    juce::StringArray parts;
    parts.addTokens(text.trim(), ".", "");
    if (parts.size() != 4) return false;
    for (int i = 0; i < 4; ++i) {
        if (parts[i].isEmpty() || ! parts[i].containsOnly("0123456789") || parts[i].length() > 3) return false;
        const int v = parts[i].getIntValue();
        if (v < 0 || v > 255) return false;
        out[static_cast<size_t>(i)] = static_cast<uint8_t>(v);
    }
    return true;
}

juce::String ipv4Text(const std::array<uint8_t, 4>& ip) {
    return juce::String(ip[0]) + "." + juce::String(ip[1]) + "." + juce::String(ip[2]) + "." + juce::String(ip[3]);
}

bool peerAllowed(const juce::String& localIp, const juce::String& peerIp,
                 const std::vector<strukture::timecode::NetInterface>& interfaces, bool allowRouted) {
    std::array<uint8_t, 4> local {}, peer {};
    if (! parseIpv4(peerIp, peer)) return false;
    if (! parseIpv4(localIp, local)) return allowRouted;
    if (local[0] == 127) return peer[0] == 127;
    if (allowRouted) return true;
    if (peer == local) return true;   // this computer, through its own address
    for (const auto& net : interfaces)
        if (net.ip == local) return strukture::timecode::sameSubnet(net.ip, peer, net.prefixLength);
    return false;
}

bool isReservedPort(int port, int beaconPort) { return port == beaconPort; }

juce::String sanitize(const juce::String& text, int maxChars) {
    juce::String out;
    int n = 0;
    for (auto p = text.getCharPointer(); ! p.isEmpty() && n < maxChars;) {
        const auto c = p.getAndAdvance();
        if (c < 0x20 || c == 0x7f || (c >= 0x80 && c < 0xa0) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) continue;
        out += juce::String::charToString(c);
        ++n;
    }
    return out.trim();
}

juce::String megabytes(juce::int64 bytes) {
    return juce::String(static_cast<double>(bytes) / 1048576.0, 1) + " MB";
}

juce::String isoUtc(juce::int64 ms) {
    // days since 1970-01-01 to a civil date (H. Hinnant's days_from_civil inverse): no time zone is involved anywhere
    const juce::int64 dayMs = 86400000;
    juce::int64 days = ms >= 0 ? ms / dayMs : -((-ms + dayMs - 1) / dayMs);
    const juce::int64 rest = ms - days * dayMs;
    days += 719468;
    const juce::int64 era = (days >= 0 ? days : days - 146096) / 146097;
    const juce::int64 doe = days - era * 146097;
    const juce::int64 yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const juce::int64 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const juce::int64 mp = (5 * doy + 2) / 153;
    const juce::int64 d = doy - (153 * mp + 2) / 5 + 1;
    const juce::int64 m = mp < 10 ? mp + 3 : mp - 9;
    const juce::int64 y = yoe + era * 400 + (m <= 2 ? 1 : 0);
    char text[40];
    std::snprintf(text, sizeof(text), "%04lld-%02lld-%02lldT%02lld:%02lld:%02lld.%03lldZ", static_cast<long long>(y), static_cast<long long>(m),
                  static_cast<long long>(d), static_cast<long long>(rest / 3600000), static_cast<long long>(rest / 60000 % 60),
                  static_cast<long long>(rest / 1000 % 60), static_cast<long long>(rest % 1000));
    return juce::String(text);
}

} // namespace strukture::unreal::wire
