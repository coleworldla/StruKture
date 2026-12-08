// backup/BackupWire.cpp - see the header. [0.43.0]

#include "backup/BackupWire.h"

#include "UnrealBridgeWire.h"
#include "net/SocketIo.h"

#include <juce_cryptography/juce_cryptography.h>

#include <cmath>
#include <cstring>

namespace strukture::backup::wire {

using juce::String;
using juce::var;
using juce::int64;

namespace {
    const char* const kHex = "0123456789abcdef";

    std::string utf8(const String& s) { return s.toStdString(); }
    std::string domain(const char* tail) { return std::string(kDomain) + "|" + tail; }

    bool constantTimeEqual(const std::string& a, const std::string& b) {
        if (a.size() != b.size()) return false;
        unsigned char diff = 0;
        for (size_t i = 0; i < a.size(); ++i) diff = static_cast<unsigned char>(diff | (static_cast<unsigned char>(a[i]) ^ static_cast<unsigned char>(b[i])));
        return diff == 0;
    }

    bool lowerHex(const char* p, size_t n) {
        for (size_t i = 0; i < n; ++i)
            if (std::strchr(kHex, p[i]) == nullptr || p[i] == '\0') return false;
        return true;
    }

    /** a JSON object written by hand, in the order its fields are given (the heartbeat stays small and stable) */
    class Obj {
    public:
        Obj& key(const char* k) {
            out += first ? '{' : ',';
            first = false;
            out += '"';
            out += k;
            out += "\":";
            return *this;
        }
        Obj& str(const char* k, const String& v) { key(k); const auto u = v.toStdString(); net::appendJsonString(out, u.data(), u.size()); return *this; }
        Obj& integer(const char* k, int64 v) { key(k); out += std::to_string(v); return *this; }
        Obj& bit(const char* k, bool v) { key(k); out += v ? '1' : '0'; return *this; }
        Obj& num(const char* k, double v, int places) { key(k); out += unreal::wire::fixed(v, places, true).toStdString(); return *this; }
        Obj& numOrNull(const char* k, double v, int places) {
            key(k);
            if (std::isfinite(v)) out += unreal::wire::fixed(v, places, true).toStdString(); else out += "null";
            return *this;
        }
        Obj& raw(const char* k, const std::string& json) { key(k); out += json; return *this; }
        std::string close() { if (first) out += '{'; out += '}'; return out; }
    private:
        std::string out;
        bool first = true;
    };

    bool isNumber(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
    bool truthy(const var& v) { return v.isBool() || isNumber(v) ? static_cast<bool>(v) : false; }
    String text(const var& o, const char* k) { const auto v = o.getProperty(k, var()); return v.isString() ? v.toString() : String(); }
    int64 whole(const var& o, const char* k, int64 fallback) { const auto v = o.getProperty(k, var()); return isNumber(v) ? static_cast<int64>(v) : fallback; }

    void appendJsonValue(std::string& out, const var& v) {
        if (v.isDouble()) {
            const double d = static_cast<double>(v);
            if (! std::isfinite(d)) { out += "null"; return; }
            net::appendJson(out, v);
            return;
        }
        if (const auto* a = v.getArray()) {
            out += '[';
            for (int i = 0; i < a->size(); ++i) {
                if (i > 0) out += ',';
                appendJsonValue(out, a->getReference(i));
            }
            out += ']';
            return;
        }
        if (auto* o = v.getDynamicObject()) {
            out += '{';
            bool first = true;
            for (const auto& p : o->getProperties()) {
                if (p.value.isMethod()) continue;
                if (! first) out += ',';
                first = false;
                const auto name = p.name.toString().toStdString();
                net::appendJsonString(out, name.data(), name.size());
                out += ':';
                appendJsonValue(out, p.value);
            }
            out += '}';
            return;
        }
        net::appendJson(out, v);
    }
} // namespace

// ---- the secrets --------------------------------------------------------------------------------------------------------

std::string hmacHex(const std::string& key, const std::string& message) {
    uint8_t block[64] = {};
    if (key.size() > 64) {
        const auto digest = juce::SHA256(key.data(), key.size()).getRawData();
        std::memcpy(block, digest.getData(), digest.getSize());
    } else {
        std::memcpy(block, key.data(), key.size());
    }
    uint8_t pad[64];
    juce::MemoryBlock inner;
    for (int i = 0; i < 64; ++i) pad[i] = static_cast<uint8_t>(block[i] ^ 0x36);
    inner.append(pad, 64);
    inner.append(message.data(), message.size());
    const auto innerDigest = juce::SHA256(inner.getData(), inner.getSize()).getRawData();
    juce::MemoryBlock outer;
    for (int i = 0; i < 64; ++i) pad[i] = static_cast<uint8_t>(block[i] ^ 0x5c);
    outer.append(pad, 64);
    outer.append(innerDigest.getData(), innerDigest.getSize());
    const auto digest = juce::SHA256(outer.getData(), outer.getSize()).getRawData();
    std::string hex;
    hex.reserve(64);
    const auto* bytes = static_cast<const uint8_t*>(digest.getData());
    for (size_t i = 0; i < digest.getSize(); ++i) {
        hex += kHex[bytes[i] >> 4];
        hex += kHex[bytes[i] & 15];
    }
    return hex;
}

String tokenId(const String& normalized) {
    return String(hmacHex(utf8(normalized), domain("id")).substr(0, 8));
}

String clientProof(const String& normalized, const String& cid, const String& sid, const String& nonce, const String& clientNonce) {
    return String(hmacHex(utf8(normalized), domain("client|") + utf8(cid) + "|" + utf8(sid) + "|" + utf8(nonce) + "|" + utf8(clientNonce)));
}

String serverProof(const String& normalized, const String& sid, const String& cid, const String& clientNonce, const String& nonce) {
    return String(hmacHex(utf8(normalized), domain("server|") + utf8(sid) + "|" + utf8(cid) + "|" + utf8(clientNonce) + "|" + utf8(nonce)));
}

String sessionKey(const String& normalized, const String& session, const String& clientNonce, const String& nonce) {
    return String(hmacHex(utf8(normalized), domain("session|") + utf8(session) + "|" + utf8(clientNonce) + "|" + utf8(nonce)));
}

// ---- the MAC tail -------------------------------------------------------------------------------------------------------

std::string seal(const std::string& key, const char* channel, const std::string& text) {
    const auto mac = hmacHex(key, std::string(kDomain) + "|" + channel + "|" + text).substr(0, 16);
    std::string out = text;
    if (! out.empty() && out.back() == '}') out.pop_back();
    out += ",\"m\":\"";
    out += mac;
    out += "\"}";
    return out;
}

bool hasTail(const std::string& sealed) {
    if (sealed.size() < kTailChars + 2) return false;
    const char* t = sealed.data() + sealed.size() - kTailChars;
    return std::memcmp(t, ",\"m\":\"", 6) == 0 && lowerHex(t + 6, 16) && t[22] == '"' && t[23] == '}';
}

Opened open(const std::string& key, const char* channel, const std::string& sealed, std::string& text) {
    if (! hasTail(sealed)) return Opened::noTail;
    const std::string given = sealed.substr(sealed.size() - kTailChars + 6, 16);
    std::string body = sealed.substr(0, sealed.size() - kTailChars);
    body += '}';
    const auto mac = hmacHex(key, std::string(kDomain) + "|" + channel + "|" + body).substr(0, 16);
    if (! constantTimeEqual(mac, given)) return Opened::badMac;
    text = std::move(body);
    return Opened::ok;
}

std::string withSession(const std::string& body, const String& sid, int64 seq) {
    std::string out = body;
    if (out.empty() || out.back() != '}') out = "{}";
    out.pop_back();
    if (out.size() > 1) out += ',';
    out += "\"sid\":";
    const auto s = sid.toStdString();
    net::appendJsonString(out, s.data(), s.size());
    out += ",\"s\":";
    out += std::to_string(seq);
    out += '}';
    return out;
}

// ---- the replay window --------------------------------------------------------------------------------------------------

ReplayWindow::Seen ReplayWindow::accept(int64 seq) {
    if (seq < 0) return Seen::old;
    const auto width = static_cast<int64>(size);
    if (highestSeen < 0) {
        highestSeen = seq;
        bits.assign(static_cast<size_t>(size), false);
        bits[0] = true;
        return Seen::fresh;
    }
    if (seq > highestSeen) {
        const int64 shift = seq - highestSeen;
        if (shift >= width) {
            bits.assign(static_cast<size_t>(size), false);
        } else {
            for (int64 i = width - 1; i >= shift; --i) bits[static_cast<size_t>(i)] = bits[static_cast<size_t>(i - shift)];
            for (int64 i = 0; i < shift; ++i) bits[static_cast<size_t>(i)] = false;
        }
        bits[0] = true;
        highestSeen = seq;
        return Seen::fresh;
    }
    const int64 back = highestSeen - seq;
    if (back >= width) return Seen::old;
    if (bits[static_cast<size_t>(back)]) return Seen::replay;
    bits[static_cast<size_t>(back)] = true;
    return Seen::fresh;
}

// ---- versions -----------------------------------------------------------------------------------------------------------

Compared compare(const Versions& mine, const Versions& peer) {
    if (mine.proto != peer.proto) return { Compat::refused, "proto" };
    if (! mine.page.known || ! peer.page.known) return { Compat::unknown, "" };
    if (mine.page.sch != peer.page.sch) return { Compat::refused, "sch" };
    if (mine.page.anv != peer.page.anv) return { Compat::refused, "anv" };
    if (mine.page.ev != peer.page.ev) return { Compat::refused, "ev" };
    if (mine.page.lf != peer.page.lf) return { Compat::refused, "lf" };
    if (mine.ver != peer.ver) return { Compat::warn, "ver" };
    if (mine.build != peer.build) return { Compat::warn, "build" };
    return { Compat::same, "" };
}

var versionsVar(const Versions& v) {
    auto* o = new juce::DynamicObject();
    o->setProperty("proto", v.proto);
    o->setProperty("ver", v.ver);
    o->setProperty("build", v.build);
    o->setProperty("sch", v.page.known ? var(v.page.sch) : var());
    o->setProperty("anv", v.page.known ? var(v.page.anv) : var());
    o->setProperty("ev", v.page.known ? var(v.page.ev) : var());
    o->setProperty("lf", v.page.known ? var(v.page.lf) : var());
    return var(o);
}

bool parseVersions(const var& v, Versions& out) {
    if (! v.isObject()) return false;
    Versions r;
    r.proto = static_cast<int>(whole(v, "proto", 0));
    r.ver = unreal::wire::sanitize(text(v, "ver"), 32);
    r.build = unreal::wire::sanitize(text(v, "build"), 32);
    const auto sch = v.getProperty("sch", var()), anv = v.getProperty("anv", var());
    const auto ev = v.getProperty("ev", var()), lf = v.getProperty("lf", var());
    r.page.known = isNumber(sch) && isNumber(anv) && ev.isString() && lf.isString();
    if (r.page.known) {
        r.page.sch = static_cast<int>(sch);
        r.page.anv = static_cast<int>(anv);
        r.page.ev = unreal::wire::sanitize(ev.toString(), 64);
        r.page.lf = unreal::wire::sanitize(lf.toString(), 64);
    }
    out = r;
    return true;
}

// ---- the beacon ---------------------------------------------------------------------------------------------------------

std::string beaconText(const Beacon& b) {
    Obj o;
    o.str("t", "beacon").str("app", "StruKture").integer("proto", b.vers.proto).str("ver", b.vers.ver).str("build", b.vers.build);
    if (b.vers.page.known) o.integer("sch", b.vers.page.sch).integer("anv", b.vers.page.anv).str("ev", b.vers.page.ev).str("lf", b.vers.page.lf);
    else o.raw("sch", "null").raw("anv", "null").raw("ev", "null").raw("lf", "null");
    o.str("peer", b.peer).str("host", b.host).str("des", toString(b.des)).str("tok", b.tok).integer("tcp", b.tcp).integer("udp", b.udp);
    std::string addr = "[";
    for (size_t i = 0; i < b.addr.size(); ++i) {
        if (i > 0) addr += ',';
        addr += '[';
        const auto ip = b.addr[i].first.toStdString();
        net::appendJsonString(addr, ip.data(), ip.size());
        addr += ',' + std::to_string(b.addr[i].second) + ']';
    }
    addr += ']';
    std::string all = "[";
    for (size_t i = 0; i < b.all.size(); ++i) {
        if (i > 0) all += ',';
        const auto ip = b.all[i].toStdString();
        net::appendJsonString(all, ip.data(), ip.size());
    }
    all += ']';
    o.raw("addr", addr).raw("all", all).str("role", b.role).integer("e", b.e).integer("seq", b.seq);
    return o.close();
}

bool parseBeacon(const var& v, Beacon& out) {
    if (! v.isObject() || text(v, "t") != "beacon" || text(v, "app") != "StruKture") return false;
    Beacon b;
    b.vers.proto = static_cast<int>(whole(v, "proto", 0));
    b.vers.ver = unreal::wire::sanitize(text(v, "ver"), 32);
    b.vers.build = unreal::wire::sanitize(text(v, "build"), 32);
    const auto sch = v.getProperty("sch", var()), anv = v.getProperty("anv", var());
    b.vers.page.known = isNumber(sch) && isNumber(anv) && v.getProperty("ev", var()).isString() && v.getProperty("lf", var()).isString();
    if (b.vers.page.known) {
        b.vers.page.sch = static_cast<int>(sch);
        b.vers.page.anv = static_cast<int>(anv);
        b.vers.page.ev = unreal::wire::sanitize(text(v, "ev"), 64);
        b.vers.page.lf = unreal::wire::sanitize(text(v, "lf"), 64);
    }
    b.peer = text(v, "peer");
    if (! unreal::wire::isLowerHex(b.peer, 16)) return false;
    b.host = unreal::wire::sanitize(text(v, "host"), 40);
    if (! parseDesignation(text(v, "des"), b.des)) return false;
    b.tok = text(v, "tok");
    if (! unreal::wire::isLowerHex(b.tok, 8)) return false;
    b.tcp = static_cast<int>(whole(v, "tcp", 0));
    b.udp = static_cast<int>(whole(v, "udp", 0));
    if (b.tcp < 1 || b.tcp > 65535 || b.udp < 1 || b.udp > 65535) return false;
    if (const auto* list = v.getProperty("addr", var()).getArray())
        for (int i = 0; i < list->size() && i < 16; ++i) {
            const auto* pair = (*list)[i].getArray();
            if (pair == nullptr || pair->size() < 2) continue;
            std::array<uint8_t, 4> ip {};
            const auto a = (*pair)[0].toString();
            if (! unreal::wire::parseIpv4(a, ip) || ! isNumber((*pair)[1])) continue;
            b.addr.emplace_back(a, juce::jlimit(0, 32, static_cast<int>((*pair)[1])));
        }
    if (const auto* list = v.getProperty("all", var()).getArray())
        for (int i = 0; i < list->size() && i < 16; ++i) {
            std::array<uint8_t, 4> ip {};
            const auto a = (*list)[i].toString();
            if (unreal::wire::parseIpv4(a, ip)) b.all.push_back(a);
        }
    b.role = text(v, "role");
    b.e = juce::jmax(static_cast<int64>(0), whole(v, "e", 0));
    b.seq = whole(v, "seq", 0);
    out = b;
    return true;
}

// ---- the heartbeat ------------------------------------------------------------------------------------------------------

std::string heartbeatText(const Heartbeat& h) {
    Obj pg;
    pg.num("age", juce::jmax(0.0, h.pg.age), 0).str("bz", h.pg.bz).num("bzs", juce::jmax(0.0, h.pg.bzs), 0).num("hz", h.pg.hz, 1)
      .bit("hid", h.pg.hid).bit("str", h.pg.str).bit("pl", h.pg.pl);
    Obj o;
    o.str("t", "hb").str("sid", h.sid).integer("s", h.s).num("mono", h.mono, 6).integer("e", h.e).str("r", h.r).str("w", h.w)
     .bit("ar", h.ar).bit("is", h.is).str("show", h.show).integer("rev", h.rev).integer("ap", h.ap).raw("pg", pg.close());
    if (h.hasTp) {
        Obj tp;
        tp.str("s", h.tp.s).str("sw", h.tp.sw).str("nx", h.tp.nx).bit("pl", h.tp.pl).num("p", h.tp.p, 6).num("g", h.tp.g, 6)
          .num("h", h.tp.h, 4).num("r", h.tp.r, 6).num("rv", h.tp.rv, 3).bit("lo", h.tp.lo).numOrNull("la", h.tp.la, 6)
          .numOrNull("lb", h.tp.lb, 6).num("d", h.tp.d, 3).bit("rd", h.tp.rd).num("at", h.tp.at, 6);
        o.raw("tp", tp.close());
    }
    o.integer("lv", h.lv);
    if (h.sn < 0) o.raw("sn", "null"); else o.integer("sn", h.sn > 0 ? 1 : 0);
    o.num("hy", h.hy, 0).bit("hd", h.hd).str("pa", h.pa);
    if (h.so) o.bit("so", true);                    // [N-A] only while it is so: every other heartbeat is as it was
    return o.close();
}

bool parseHeartbeat(const var& v, Heartbeat& out) {
    if (! v.isObject() || text(v, "t") != "hb") return false;
    Heartbeat h;
    h.sid = text(v, "sid");
    h.s = whole(v, "s", -1);
    h.mono = number(v.getProperty("mono", var()), 0.0);
    h.e = juce::jmax(static_cast<int64>(0), whole(v, "e", 0));
    h.r = text(v, "r");
    h.w = text(v, "w");
    h.ar = truthy(v.getProperty("ar", var()));
    h.is = truthy(v.getProperty("is", var()));
    h.hd = truthy(v.getProperty("hd", var()));
    h.so = truthy(v.getProperty("so", var()));
    h.show = text(v, "show").substring(0, 64);
    h.rev = whole(v, "rev", 0);
    h.ap = whole(v, "ap", 0);
    h.lv = whole(v, "lv", 0);
    const auto pg = v.getProperty("pg", var());
    if (pg.isObject()) {
        h.pg.age = number(pg.getProperty("age", var()), 0.0);
        h.pg.bz = text(pg, "bz").substring(0, 16);
        h.pg.bzs = number(pg.getProperty("bzs", var()), 0.0);
        h.pg.hz = number(pg.getProperty("hz", var()), 0.0);
        h.pg.hid = truthy(pg.getProperty("hid", var()));
        h.pg.str = truthy(pg.getProperty("str", var()));
        h.pg.pl = truthy(pg.getProperty("pl", var()));
    }
    const auto tp = v.getProperty("tp", var());
    if (tp.isObject()) {
        h.hasTp = true;
        h.tp.s = text(tp, "s").substring(0, 64);
        h.tp.sw = text(tp, "sw").substring(0, 64);
        h.tp.nx = text(tp, "nx").substring(0, 64);
        h.tp.pl = truthy(tp.getProperty("pl", var()));
        h.tp.p = number(tp.getProperty("p", var()), 0.0);
        h.tp.g = number(tp.getProperty("g", var()), 0.0);
        h.tp.h = number(tp.getProperty("h", var()), 0.0);
        h.tp.r = number(tp.getProperty("r", var()), 1.0);
        h.tp.rv = number(tp.getProperty("rv", var()), 100.0);
        h.tp.lo = truthy(tp.getProperty("lo", var()));
        h.tp.la = number(tp.getProperty("la", var()), kNull);
        h.tp.lb = number(tp.getProperty("lb", var()), kNull);
        h.tp.d = number(tp.getProperty("d", var()), 0.0);
        h.tp.rd = truthy(tp.getProperty("rd", var()));
        h.tp.at = number(tp.getProperty("at", var()), 0.0);
    }
    const auto sn = v.getProperty("sn", var());
    h.sn = isNumber(sn) ? (static_cast<int>(sn) > 0 ? 1 : 0) : -1;
    h.hy = number(v.getProperty("hy", var()), -1.0);
    h.pa = text(v, "pa").substring(0, 15);
    out = h;
    return true;
}

// ---- text ---------------------------------------------------------------------------------------------------------------

std::vector<std::string> cutUtf8(const std::string& text, size_t maxBytes) {
    std::vector<std::string> out;
    const size_t step = juce::jmax(static_cast<size_t>(4), maxBytes);
    size_t at = 0;
    while (at < text.size()) {
        size_t end = juce::jmin(text.size(), at + step);
        if (end < text.size())
            while (end > at + 1 && (static_cast<unsigned char>(text[end]) & 0xC0) == 0x80) --end;   // never inside a code point
        out.push_back(text.substr(at, end - at));
        at = end;
    }
    return out;
}

std::string jsonOf(const var& v) {
    std::string out;
    appendJsonValue(out, v);
    return out;
}

String splitHostPort(const String& textIn, int defaultPort, int& port) {
    const auto t = textIn.trim();
    port = defaultPort;
    if (t.containsChar(':') && t.indexOfChar(':') == t.lastIndexOfChar(':')) {
        const int p = t.fromLastOccurrenceOf(":", false, false).getIntValue();
        if (p >= 1 && p <= 65535) port = p;
        return t.upToFirstOccurrenceOf(":", false, false).trim();
    }
    return t;
}

double number(const var& v, double fallback) {
    if (! isNumber(v)) return fallback;
    const double d = static_cast<double>(v);
    return std::isfinite(d) ? d : fallback;
}

} // namespace strukture::backup::wire
