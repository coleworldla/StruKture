// ShotzBridgeWire.cpp - see the header. [0.51.0]

#include "ShotzBridgeWire.h"
#include "net/SocketIo.h"

#include <cstring>

namespace strukture::shotz::wire {

namespace {
    #define SB_EM "\xe2\x80\x94"
    #define SB_GT "\xe2\x80\xba"
    juce::String T(const char* utf8) { return juce::String::fromUTF8(utf8); }

    constexpr const char* kDomain = "strukture-shotz-1|";

    std::string nullableString(const juce::String& s) { return s.isEmpty() ? std::string("null") : jsonString(s); }
    std::string num6(double v) { return fixed(v, 6).toStdString(); }
    std::string num9(double v) { return fixed(v, 9).toStdString(); }
    /** an ordinary JSON number (up to `places` decimals, trailing zeros trimmed), NaN -> null */
    std::string plain(double v, int places = 3) { return std::isfinite(v) ? fixed(v, places, true).toStdString() : std::string("null"); }
    std::string flag(bool b) { return b ? "true" : "false"; }

    bool isNumber(const juce::var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }

    /** control characters (C0, DEL, C1) and the bidi overrides removed; nothing trimmed */
    juce::String withoutControls(const juce::String& text) {
        juce::String out;
        for (auto p = text.getCharPointer(); ! p.isEmpty();) {
            const auto c = p.getAndAdvance();
            if (c < 0x20 || c == 0x7f || (c >= 0x80 && c < 0xa0) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) continue;
            out += juce::String::charToString(c);
        }
        return out;
    }
}

juce::String tokenId(const juce::String& normalized) {
    return strukture::unreal::wire::hmacSha256Hex(normalized, juce::String(kDomain) + "id").substring(0, 8);
}

juce::String clientProof(const juce::String& normalized, const juce::String& clientId, const juce::String& nonce, const juce::String& clientNonce) {
    return strukture::unreal::wire::hmacSha256Hex(normalized, juce::String(kDomain) + "client|" + clientId + "|" + nonce + "|" + clientNonce);
}

juce::String serverProof(const juce::String& normalized, const juce::String& clientNonce, const juce::String& nonce) {
    return strukture::unreal::wire::hmacSha256Hex(normalized, juce::String(kDomain) + "server|" + clientNonce + "|" + nonce);
}

// ---- StruKture -> SHOTZ lines ---------------------------------------------------------------------------------------

std::string transportLine(const TransportFrame& f) {
    std::string s;
    s.reserve(560);
    s += "{\"v\":1,\"type\":\"transport\",\"seq\":"; s += std::to_string(f.seq);
    s += ",\"sentMono\":"; s += num6(f.sentMono);
    s += ",\"monoSec\":"; s += num6(f.monoSec);
    s += ",\"wallSec\":"; s += num6(f.wallSec);
    s += ",\"positionSec\":"; s += num9(f.positionSec);
    s += ",\"playing\":"; s += flag(f.playing);
    s += ",\"state\":"; s += jsonString(f.state);
    s += ",\"rate\":"; s += fixed(f.rate, 9, true).toStdString();
    s += ",\"rateV\":"; s += plain(f.rateV);
    s += ",\"durationSec\":"; s += num6(f.durationSec);
    s += ",\"loop\":";
    if (f.loop) { s += "{\"a\":"; s += num9(f.loopA); s += ",\"b\":"; s += num9(f.loopB); s += "}"; }
    else s += "null";
    s += ",\"song\":";
    if (f.song.has) {
        s += "{\"id\":"; s += jsonString(f.song.id);
        s += ",\"sha256\":"; s += nullableString(f.song.sha256);
        s += ",\"name\":"; s += jsonString(f.song.name);
        s += ",\"setIndex\":"; s += std::to_string(f.song.setIndex);
        s += "}";
    } else s += "null";
    s += ",\"incoming\":";
    if (f.incoming.has) {
        s += "{\"id\":"; s += jsonString(f.incoming.id);
        s += ",\"sha256\":"; s += nullableString(f.incoming.sha256);
        s += ",\"name\":"; s += jsonString(f.incoming.name);
        s += ",\"failed\":"; s += flag(f.incoming.failed);
        s += "}";
    } else s += "null";
    s += ",\"role\":"; s += jsonString(f.role);
    s += ",\"epoch\":"; s += std::to_string(f.epoch);
    s += ",\"claimsTerm\":"; s += flag(f.claimsTerm);
    s += ",\"lagMs\":"; s += plain(f.lagMs);
    s += ",\"pushAgeMs\":"; s += std::isfinite(f.pushAgeMs) ? std::to_string(static_cast<juce::int64>(std::llround(f.pushAgeMs))) : std::string("null");
    s += ",\"reason\":"; s += jsonString(f.reason);
    s += "}\n";
    return s;
}

std::string mirrorLine(const MirrorFrame& f) {
    std::string s;
    s.reserve(260);
    s += "{\"v\":1,\"type\":\"mirror\",\"seq\":"; s += std::to_string(f.seq);
    s += ",\"sentMono\":"; s += num6(f.sentMono);
    s += ",\"monoSec\":"; s += num6(f.monoSec);
    s += ",\"positionSec\":"; s += num9(f.positionSec);
    s += ",\"playing\":"; s += flag(f.playing);
    s += ",\"song\":";
    if (f.song.has) { s += "{\"id\":"; s += jsonString(f.song.id); s += ",\"sha256\":"; s += nullableString(f.song.sha256); s += "}"; }
    else s += "null";
    s += ",\"role\":"; s += jsonString(f.role);
    s += ",\"epoch\":"; s += std::to_string(f.epoch);
    s += "}\n";
    return s;
}

std::string roleLine(const RoleFrame& f) {
    std::string s;
    s.reserve(320);
    s += "{\"v\":1,\"type\":\"role\",\"role\":"; s += jsonString(f.role);
    s += ",\"from\":"; s += jsonString(f.from);
    s += ",\"epoch\":"; s += std::to_string(f.epoch);
    s += ",\"claimsTerm\":"; s += flag(f.claimsTerm);
    s += ",\"held\":"; s += flag(f.held);
    s += ",\"serves\":"; s += jsonString(f.serves);
    s += ",\"cause\":"; s += jsonString(f.cause);
    s += ",\"atMono\":"; s += num6(f.atMono);
    s += ",\"designation\":"; s += nullableString(f.designation);
    s += ",\"peer\":";
    if (f.peerHost.isNotEmpty()) { s += "{\"host\":"; s += jsonString(f.peerHost); s += ",\"designation\":"; s += nullableString(f.peerDesignation); s += "}"; }
    else s += "null";
    s += ",\"fireFloor\":";
    if (f.fireFloorSong.isNotEmpty()) { s += "{\"songId\":"; s += jsonString(f.fireFloorSong); s += ",\"sec\":"; s += plain(f.fireFloorSec, 6); s += "}"; }
    else s += "null";
    s += "}\n";
    return s;
}

std::string feedLine(bool feeder, const juce::String& reason, const juce::String& by) {
    return "{\"v\":1,\"type\":\"feed\",\"feeder\":" + flag(feeder) + ",\"reason\":" + jsonString(reason) + ",\"by\":" + nullableString(by) + "}\n";
}

std::string infoLine(const InfoFrame& f) {
    std::string s;
    s.reserve(300);
    s += "{\"v\":1,\"type\":\"info\",\"feeder\":";
    if (f.hasFeeder) {
        s += "{\"host\":"; s += jsonString(f.feederHost); s += ",\"version\":"; s += jsonString(f.feederVersion);
        s += ",\"fake\":"; s += flag(f.feederFake); s += "}";
    } else s += "null";
    s += ",\"plugin\":{\"present\":"; s += flag(f.pluginPresent); s += ",\"on\":"; s += flag(f.pluginOn); s += "}";
    s += ",\"outputLatencyMs\":"; s += plain(f.outputLatencyMs);
    s += ",\"clients\":"; s += std::to_string(f.clients);
    s += ",\"statusIn\":{\"lines\":"; s += std::to_string(f.lines);
    s += ",\"msgs\":"; s += std::to_string(f.msgs);
    s += ",\"dropped\":"; s += std::to_string(f.dropped);
    s += ",\"notFeeder\":"; s += std::to_string(f.notFeeder);
    s += ",\"bad\":"; s += std::to_string(f.bad);
    s += ",\"overCap\":"; s += std::to_string(f.overCap);
    s += "}}\n";
    return s;
}

std::string welcomeHead(const WelcomeHead& w) {
    std::string s = "{\"v\":1,\"type\":\"welcome\",\"protocol\":1,\"app\":\"StruKture\",\"version\":" + jsonString(w.version)
                  + ",\"build\":" + jsonString(w.build) + ",\"host\":" + jsonString(w.host) + ",\"project\":" + jsonString(w.project)
                  + ",\"session\":" + jsonString(w.session) + ",\"connection\":" + std::to_string(w.connection)
                  + ",\"computerId\":" + jsonString(w.computerId) + ",\"feeder\":" + flag(w.feeder)
                  + ",\"transportHz\":" + std::to_string(w.transportHz) + ",\"maxLineBytes\":" + std::to_string(w.maxLineBytes)
                  + ",\"features\":[\"transport\",\"time\",\"role\",\"mirror\",\"show\",\"info\",\"feed\",\"status-in\"]"
                  + ",\"serverProof\":" + jsonString(w.serverProof)
                  + ",\"t0\":" + (isNumber(w.t0) ? jsonValue(w.t0) : std::string("0"))
                  + ",\"rxMono\":" + num6(w.rxMono) + ",\"rxWall\":" + num6(w.rxWall);
    return s;
}

std::string showBody(const juce::var& page) {
    std::string s;
    if (auto* o = page.getDynamicObject())
        for (const auto& p : o->getProperties()) {
            const auto key = p.name.toString();
            if (key == "v" || key == "type" || key == "rev") continue;
            s += ",";
            s += jsonString(key);
            s += ":";
            strukture::net::appendJson(s, p.value);
        }
    return s;
}

std::string showLineOf(juce::int64 rev, const std::string& body) {
    std::string s = "{\"v\":1,\"type\":\"show\",\"rev\":" + std::to_string(rev);
    s.reserve(s.size() + body.size() + 2);
    s += body;
    s += "}\n";
    return s;
}

std::string showLine(const juce::var& page, juce::int64 rev, size_t maxBytes) {
    if (page.getDynamicObject() == nullptr) return {};
    auto s = showLineOf(rev, showBody(page));
    return s.size() > maxBytes ? std::string() : s;
}

// ---- errors and bye -------------------------------------------------------------------------------------------------

Line errorLine(const juce::String& code, const juce::String& message, bool fatal, const juce::var& extra) {
    std::string s = "{\"v\":1,\"type\":\"error\",\"code\":" + jsonString(code) + ",\"message\":" + jsonString(message) + ",\"fatal\":" + flag(fatal);
    if (auto* o = extra.getDynamicObject())
        for (const auto& p : o->getProperties()) s += "," + jsonString(p.name.toString()) + ":" + jsonValue(p.value);
    s += "}";
    return makeLine(std::move(s));
}

Line challengeLine(const juce::String& nonce) {
    return makeLine("{\"v\":1,\"type\":\"error\",\"code\":\"auth-challenge\",\"nonce\":" + jsonString(nonce) + ",\"fatal\":false}");
}

juce::String errorMessage(const juce::String& code) {
    if (code == "auth") return T("wrong token " SB_EM " copy it from StruKture " SB_GT " Settings " SB_GT " SHOTZ BRIDGE");
    if (code == "auth-timeout") return "pairing did not finish in 4 s";
    if (code == "version") return "this StruKture speaks SHOTZ BRIDGE protocol 1";
    if (code == "busy") return "StruKture already has 4 SHOTZ connected";
    if (code == "too-big") return "a line over 1 MB (64 KB before pairing)";
    if (code == "bad-json") return "a line was not a JSON object StruKture can read";
    if (code == "over-cap") return T("a line over 64 KB was dropped " SB_EM " split status into smaller lines");
    if (code == "not-feeder") return T("another SHOTZ feeds the SHOTZ plugin here " SB_EM " TAKE FEED in SHOTZ to feed it");
    return code;
}

juce::String authNetworkMessage(const juce::String& subnet) {
    return T("StruKture accepts SHOTZ only from its show network (") + subnet + T(") " SB_EM " or tick Allow routed computers in Settings " SB_GT " SHOTZ BRIDGE");
}

juce::String authWaitMessage(int seconds) {
    return T("too many wrong tokens from this computer " SB_EM " try again in ") + juce::String(seconds) + " s";
}

juce::String byeMessage(const juce::String& reason) {
    if (reason == "stopped") return "StruKture's SHOTZ BRIDGE was switched off";
    if (reason == "closing") return "StruKture is closing";
    if (reason == "restarting") return "the SHOTZ BRIDGE moved to another port or network";
    if (reason == "replaced") return "the same SHOTZ connected again";
    if (reason == "token-changed") return T("StruKture has a new SHOTZ BRIDGE token " SB_EM " pair again");
    if (reason == "silent") return "nothing heard for 20 s";
    if (reason == "slow") return "SHOTZ did not read fast enough (over 1 MB waiting)";
    return reason;
}

Line byeLine(const juce::String& reason) {
    return makeLine("{\"v\":1,\"type\":\"bye\",\"reason\":" + jsonString(reason) + ",\"message\":" + jsonString(byeMessage(reason)) + "}");
}

// ---- SHOTZ -> StruKture status --------------------------------------------------------------------------------------

bool statusAddressOk(const juce::String& address) {
    static const juce::String head = "/shotz/status/";
    if (! address.startsWith(head)) return false;
    const auto tail = address.substring(head.length());
    if (tail.length() < 1 || tail.length() > 48) return false;
    for (auto p = tail.getCharPointer(); ! p.isEmpty();) {
        const auto c = p.getAndAdvance();
        const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '/' || c == '_' || c == '.' || c == '-';
        if (! ok) return false;
    }
    return true;
}

StatusCheck validateStatus(const juce::var& line, int maxEntries, int maxArgs, int maxChars) {
    StatusCheck out;
    const auto seq = line.getProperty("seq", juce::var());
    if (isNumber(seq) && std::isfinite(static_cast<double>(seq))) { out.hasSeq = true; out.seq = static_cast<double>(seq); }
    const auto* msgs = line.getProperty("msgs", juce::var()).getArray();
    if (msgs == nullptr) return out;
    out.ok = true;
    int index = 0;
    for (const auto& entry : *msgs) {
        if (index++ >= maxEntries) { ++out.dropped; continue; }
        const auto* a = entry.getArray();
        if (a == nullptr || a->isEmpty() || ! (*a)[0].isString() || ! statusAddressOk((*a)[0].toString()) || a->size() - 1 > maxArgs) { ++out.dropped; continue; }
        StatusEntry e;
        e.address = (*a)[0].toString();
        bool good = true;
        for (int i = 1; i < a->size() && good; ++i) {
            const auto& v = (*a)[i];
            if (v.isString()) {
                const auto text = withoutControls(v.toString());
                if (text.length() > maxChars) good = false;
                else e.args.add(text);
            } else if (v.isInt()) {
                e.args.add(static_cast<int>(v));
            } else if (v.isInt64() || v.isDouble()) {
                const double d = static_cast<double>(v);
                if (! std::isfinite(d)) { good = false; break; }
                if (d == std::floor(d) && d >= -2147483648.0 && d <= 2147483647.0) e.args.add(static_cast<int>(d));
                else e.args.add(d);
            } else {
                good = false;   // a bool, a null, an array, an object
            }
        }
        if (! good) { ++out.dropped; continue; }
        out.kept.push_back(std::move(e));
    }
    return out;
}

// ---- ports ----------------------------------------------------------------------------------------------------------

juce::String portProblem(int port, const std::vector<PortUse>& inUse) {
    if (port < 1024 || port > 65535) return "a port is a whole number from 1024 to 65535";
    if (port >= 47410 && port <= 47419) return "the MCP server uses 47410 to 47419";
    if (port >= 47420 && port <= 47429) return "the NETWORK VIEWER uses 47420 to 47429";
    if (port >= 47440 && port <= 47449) return "the WEB REMOTE uses 47440 to 47449";
    if (port == 47910) return "the NOTCH BRIDGE uses 47910";
    if (port == 47930 || port == 47939) return "the UNREAL BRIDGE uses 47930 and 47939";
    if (port == 47940) return "the TouchDesigner link uses 47940";
    if (port == 47950 || port == 47959) return "the BACKUP uses 47950 and 47959";
    if (port == kReservedPort) return "the SHOTZ BRIDGE keeps 47979 for a beacon";
    if (port == 8000) return "Unreal Editor's own MCP server uses 8000";
    if (port == 30010 || port == 30020) return "Unreal's Remote Control uses 30010 and 30020";
    if (port >= 41000 && port <= 41003) return "nDisplay uses 41000 to 41003";
    if (port == 6454) return "Art-Net uses 6454";
    if ((port >= 50000 && port <= 50002) || port == 12523) return "DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523";
    if (port == 51337) return "StageLinQ uses 51337";
    if (port == 8722) return "AudioSlice's API uses 8722";
    if (port == 9010) return "OSC INCOMING uses 9010";
    if (port >= 7420 && port <= 7430) return "SHOTZ's operator server uses 7420 to 7430";
    if (port == 31004) return "SHOTZ uses 31004 for Panasonic camera notifications";
    if (port == 9110) return "SHOTZ listens for StruKture's TIME stream on 9110";
    if (port == 9120) return "StruKture's SHOTZ plugin listens on 9120";
    for (const auto& u : inUse)
        if (u.port == port) return u.owner.isNotEmpty() ? u.owner : juce::String("another part of StruKture uses it");
    return {};
}

} // namespace strukture::shotz::wire
