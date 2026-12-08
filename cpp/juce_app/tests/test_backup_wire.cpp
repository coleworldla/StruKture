// test_backup_wire.cpp - BACKUP STRUKTURE [0.43.0]: the token id against the UNREAL one, the proofs and the session key
// against fixed vectors (shared with scripts/tests/test_backup_fake.py), the MAC tail, the replay window, the beacon /
// heartbeat codecs, the version compare, part cutting, the streamed SHA-256 and base64 of the file sync (spec 6.1).

#include "backup/BackupFiles.h"
#include "backup/BackupWire.h"
#include "UnrealBridgeWire.h"
#include "net/SocketIo.h"

#include <juce_cryptography/juce_cryptography.h>

#include <iostream>
#include <random>
#include <string>

using juce::String;
using juce::var;
using namespace strukture::backup;
namespace uw = strukture::unreal::wire;
namespace net = strukture::net;

namespace {
int failures = 0, checks = 0;
void check(bool ok, const String& what) {
    ++checks;
    if (! ok) { ++failures; std::cerr << "FAIL: " << what.toStdString() << std::endl; }
    else std::cout << "ok   " << what.toStdString() << std::endl;
}
var parse(const std::string& s) { return juce::JSON::parse(String::fromUTF8(s.data(), static_cast<int>(s.size()))); }

// the fixed vectors (computed independently with Python's hmac; scripts/tests/test_backup_fake.py checks the same)
const String kToken = "TEST-2345-6789-ABCD-EFGH";
const String kCid = "5f2c9a0e7d1b3c46", kSid = "a01b2c3d4e5f6071", kNonce = "9f1c2a7e5b3d4c60", kClientNonce = "0a1b2c3d4e5f6071";
const String kSession = "1a2b3c4d";
} // namespace

int main() {
    const auto norm = uw::normalizeToken(kToken);

    // 1. the secrets
    check(wire::tokenId(norm) == "109fa534", "1: the pair token's id (strukture-backup-1|id)");
    check(uw::tokenId(norm) == "260fd394" && uw::tokenId(norm) != wire::tokenId(norm), "1: the UNREAL BRIDGE's id of the same token differs");
    {
        int same = 0;
        for (int i = 0; i < 200; ++i) { const auto t = uw::normalizeToken(uw::makeToken()); if (uw::tokenId(t) == wire::tokenId(t)) ++same; }
        check(same == 0, "1: 200 tokens: an Unreal tokenId never equals a backup tokenId");
    }
    check(wire::clientProof(norm, kCid, kSid, kNonce, kClientNonce) == "c08828f3705045634a3e421850500a6cd7024aba8af785ff2e81f78c45121d04",
          "1: the client proof (fixed vector)");
    check(wire::serverProof(norm, kSid, kCid, kClientNonce, kNonce) == "e77d46cac94e728f390f9206403d43d34d6fd91fd890a0da0dcc37e335df137c",
          "1: the server proof (fixed vector)");
    const auto key = wire::sessionKey(norm, kSession, kClientNonce, kNonce).toStdString();
    check(key == "8b4dd7c116032806afefd7ce6d20474548172f6ceafc55c6015bfab21c73bb01", "1: the session key (fixed vector)");
    check(wire::hmacHex("key", "The quick brown fox jumps over the lazy dog") == "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8",
          "1: HMAC-SHA256 (the Wikipedia vector)");

    // 2. the MAC tail
    {
        const std::string body = "{\"t\":\"role\",\"e\":7,\"r\":\"live\",\"cause\":\"boot\"}";
        const auto text = wire::withSession(body, kSession, 1);
        check(text == "{\"t\":\"role\",\"e\":7,\"r\":\"live\",\"cause\":\"boot\",\"sid\":\"1a2b3c4d\",\"s\":1}", "2: the session's words go before the brace");
        const auto sealed = wire::seal(key, "tcp", text);
        check(sealed.size() == text.size() + wire::kTailChars - 1 && sealed.substr(sealed.size() - 24) == ",\"m\":\"c6958d7bbfe0289d\"}",
              "2: the MAC tail (fixed vector)");
        check(parse(sealed).isObject() && parse(sealed)["m"].toString() == "c6958d7bbfe0289d", "2: a sealed line is still one JSON object");
        std::string back;
        check(wire::open(key, "tcp", sealed, back) == wire::Opened::ok && back == text, "2: open gives back the text as it was MAC'd");
        check(wire::open(key, "udp", sealed, back) == wire::Opened::badMac, "2: the channel is part of the MAC (tcp is not udp)");
        auto flipped = sealed;
        flipped[10] = flipped[10] == '7' ? '8' : '7';
        check(wire::open(key, "tcp", flipped, back) == wire::Opened::badMac, "2: a flipped byte fails");
        auto otherSid = sealed;
        otherSid.replace(otherSid.find("1a2b3c4d"), 8, "1a2b3c4e");
        check(wire::open(key, "tcp", otherSid, back) == wire::Opened::badMac, "2: a wrong sid fails the MAC");
        auto gap = sealed;
        gap.replace(gap.find("\"s\":1"), 5, "\"s\":2");
        check(wire::open(key, "tcp", gap, back) == wire::Opened::badMac, "2: a sequence changed in flight fails (a TCP gap is the peer's check)");
        check(wire::open(key, "tcp", text, back) == wire::Opened::noTail && ! wire::hasTail(text), "2: no tail: not a sealed line");
        const auto wrongKey = wire::sessionKey(norm, "ffffffff", kClientNonce, kNonce).toStdString();
        check(wire::open(wrongKey, "tcp", sealed, back) == wire::Opened::badMac, "2: another session's key fails");
        const auto udp = wire::seal(key, "udp", "{\"t\":\"hb\",\"sid\":\"1a2b3c4d\",\"s\":5}");
        check(udp.substr(udp.size() - 18, 16) == "8fe3a54ade09d417", "2: the udp MAC (fixed vector)");
    }

    // 3. the replay window: one per session across every path
    {
        wire::ReplayWindow w(128);
        using Seen = wire::ReplayWindow::Seen;
        check(w.accept(10) == Seen::fresh && w.accept(11) == Seen::fresh, "3: new sequences are fresh");
        check(w.accept(11) == Seen::replay, "3: the same datagram again (another path) is a replay - never heard twice");
        check(w.accept(9) == Seen::fresh && w.accept(9) == Seen::replay, "3: reordered inside the window: once");
        check(w.accept(200) == Seen::fresh, "3: a jump ahead");
        check(w.accept(200 - 127) == Seen::fresh && w.accept(200 - 128) == Seen::old, "3: 127 back is inside, 128 back is below the window");
        check(w.accept(11) == Seen::old, "3: an old one never comes back");
        bool all = true;
        for (int i = 201; i < 1201; ++i) all = all && w.accept(i) == Seen::fresh;
        check(all, "3: 1000 in order");
        w.reset();
        check(w.accept(5) == Seen::fresh, "3: a new session starts a new window");
    }

    // 4. the beacon never carries the token
    {
        wire::Beacon b;
        b.vers.ver = "0.43.0"; b.vers.build = "160";
        b.peer = "5f2c9a0e7d1b3c46"; b.host = "MAIN-COMPUTER"; b.des = Designation::main; b.tok = wire::tokenId(norm);
        b.tcp = 47950; b.udp = 47959; b.addr = { { "192.168.1.20", 24 }, { "169.254.10.1", 16 } }; b.role = "live"; b.e = 7; b.seq = 42;
        const auto text = wire::beaconText(b);
        check(text.find(kToken.toStdString()) == std::string::npos && text.find(norm.toStdString()) == std::string::npos,
              "4: the beacon names the token by its id only");
        check(net::jsonShapeOk(text.data(), text.size(), 8), "4: the beacon is strict JSON");
        wire::Beacon back;
        check(wire::parseBeacon(parse(text), back) && back.peer == b.peer && back.tok == b.tok && back.tcp == 47950 && back.udp == 47959
              && back.addr.size() == 2 && back.addr[1].first == "169.254.10.1" && back.addr[1].second == 16 && back.role == "live" && back.e == 7
              && ! back.vers.page.known, "4: the beacon round trip (versions unknown until the page reports them)");
        b.vers.page = { 9, 1, "strukture.eval.3", "strukture.lanes.1", true };
        check(wire::parseBeacon(parse(wire::beaconText(b)), back) && back.vers.page.known && back.vers.page.sch == 9 && back.vers.page.lf == "strukture.lanes.1",
              "4: with the page's versions");
        auto bad = parse(text);
        bad.getDynamicObject()->setProperty("tok", "XYZ");
        check(! wire::parseBeacon(bad, back), "4: a beacon with no proper token id is not one");
    }

    // 5. the heartbeat codec
    {
        wire::Heartbeat h;
        h.sid = kSession; h.s = 18342; h.mono = 12345.678901; h.e = 7; h.r = "live"; h.w = "ok"; h.show = "9c1e22aa04f1b7c3"; h.rev = 482;
        h.pg.age = 21; h.pg.hz = 59.8; h.pg.str = true; h.pg.pl = true;
        h.hasTp = true;
        h.tp.s = "song_5b596c8e1f2a"; h.tp.nx = "song_8a0b1c2d3e4f"; h.tp.pl = true; h.tp.p = 81.234512; h.tp.g = 81.276003; h.tp.r = 1.0;
        h.tp.rv = 100; h.tp.d = 214.1; h.tp.rd = true; h.tp.at = 12345.671002;
        h.lv = 17; h.sn = 1; h.hy = 42; h.pa = "192.168.1.21";
        const auto text = wire::heartbeatText(h);
        const auto sealed = wire::seal(key, "udp", text);
        check(sealed.size() <= 1000, "5: a heartbeat with its MAC is " + String(static_cast<int>(sealed.size())) + " bytes (<= 1000)");
        check(net::jsonShapeOk(sealed.data(), sealed.size(), 8), "5: strict JSON");
        wire::Heartbeat back;
        check(wire::parseHeartbeat(parse(sealed), back) && back.s == 18342 && std::abs(back.mono - 12345.678901) < 1e-6 && back.e == 7 && back.r == "live"
              && back.show == h.show && back.rev == 482 && back.hasTp && back.tp.s == h.tp.s && std::abs(back.tp.p - 81.234512) < 1e-6 && back.tp.pl
              && ! std::isfinite(back.tp.la) && back.sn == 1 && back.pg.pl && back.pg.str && std::abs(back.pg.hz - 59.8) < 1e-9 && back.pa == "192.168.1.21",
              "5: the heartbeat round trip");
        h.hasTp = false; h.sn = -1; h.r = "standby"; h.ar = true; h.is = true; h.ap = 480;
        check(wire::parseHeartbeat(parse(wire::heartbeatText(h)), back) && ! back.hasTp && back.sn == -1 && back.ar && back.is && back.ap == 480,
              "5: a STANDBY's heartbeat: no transport, sn null, armed and in step");
        check(! String(wire::heartbeatText(h)).contains("\"so\"") && ! back.so, "5: [N-A] no `so` but on a switch-on: every other heartbeat as it was");
        h.r = "live"; h.so = true;
        check(wire::parseHeartbeat(parse(wire::heartbeatText(h)), back) && back.so && back.r == "live",
              "5: [N-A] a computer switched on LIVE says so (it claims no term)");
        h.so = false;
        h.tp.s = String::repeatedString("x", 64); h.tp.sw = h.tp.s; h.tp.nx = h.tp.s; h.show = String::repeatedString("y", 64); h.hasTp = true;
        h.pg.bz = "project"; h.pa = "169.254.100.100"; h.tp.la = 12.5; h.tp.lb = 99.25;
        const auto big = wire::seal(key, "udp", wire::heartbeatText(h));
        check(big.size() <= 1000, "5: with the longest ids it is still " + String(static_cast<int>(big.size())) + " bytes");
    }

    // 6. the version compare table (D12)
    {
        Versions a, b;
        a.ver = b.ver = "0.43.0"; a.build = b.build = "160";
        check(wire::compare(a, b).compat == Compat::unknown, "6: unknown until both pages said their versions");
        a.page = b.page = { 9, 1, "strukture.eval.3", "strukture.lanes.1", true };
        check(wire::compare(a, b).compat == Compat::same, "6: same");
        auto c = b; c.build = "159";
        check(wire::compare(a, c).compat == Compat::warn && wire::compare(a, c).why == "build", "6: another build: warn");
        c = b; c.ver = "0.43.1";
        check(wire::compare(a, c).compat == Compat::warn && wire::compare(a, c).why == "ver", "6: another version: warn");
        c = b; c.page.sch = 10;
        check(wire::compare(a, c).compat == Compat::refused && wire::compare(a, c).why == "sch", "6: PROJECT_SCHEMA differs: refused");
        c = b; c.page.anv = 2;
        check(wire::compare(a, c).compat == Compat::refused && wire::compare(a, c).why == "anv", "6: AN_CACHE_V differs: refused");
        c = b; c.page.ev = "strukture.eval.4";
        check(wire::compare(a, c).compat == Compat::refused && wire::compare(a, c).why == "ev", "6: EVALUATOR_VERSION differs: refused");
        c = b; c.page.lf = "strukture.lanes.2";
        check(wire::compare(a, c).compat == Compat::refused && wire::compare(a, c).why == "lf", "6: LANES_FEED_SCHEMA differs: refused");
        c = b; c.proto = 2;
        check(wire::compare(a, c).compat == Compat::refused && wire::compare(a, c).why == "proto", "6: another protocol: refused");
        c = b; c.page.sch = 8; c.build = "150";
        check(wire::compare(a, c).compat == Compat::refused, "6: a refusal outranks a warning");
        Versions back;
        check(wire::parseVersions(wire::versionsVar(a), back) && back.page.known && back.page.ev == a.page.ev && back.build == "160",
              "6: versions round trip");
    }

    // 7. part cutting on a UTF-8 code point; host:port
    {
        std::string text;
        for (int i = 0; i < 3000; ++i) text += "a\xc3\xa9\xe2\x80\x94\xf0\x9f\x8e\xb5";   // a, e-acute, an em dash, a note (1+2+3+4 bytes)
        const auto parts = wire::cutUtf8(text, 1000);
        bool fit = true, whole = true;
        std::string joined;
        for (const auto& p : parts) {
            fit = fit && p.size() <= 1000;
            whole = whole && String::fromUTF8(p.data(), static_cast<int>(p.size())).toStdString() == p
                         && (static_cast<unsigned char>(p.front()) & 0xC0) != 0x80;
            joined += p;
        }
        check(fit && whole && joined == text && parts.size() >= 30, "7: parts of <= 1000 bytes, each whole UTF-8, joined back exactly");
        int port = 0;
        check(wire::splitHostPort("192.168.1.20:47951", 47950, port) == "192.168.1.20" && port == 47951, "7: host:port");
        check(wire::splitHostPort(" 192.168.1.20 ", 47950, port) == "192.168.1.20" && port == 47950, "7: host alone takes the default port");
        check(wire::jsonOf(var(std::numeric_limits<double>::infinity())) == "null", "7: a non-finite number is written null");
    }

    // 8. the file sync's hashing and base64
    {
        std::mt19937 rng(7);
        juce::MemoryBlock data(300000);
        for (size_t i = 0; i < data.getSize(); ++i) static_cast<uint8_t*>(data.getData())[i] = static_cast<uint8_t>(rng());
        files::Sha256 h;
        size_t at = 0;
        for (size_t step = 1; at < data.getSize(); step = step * 3 + 1) {
            const size_t n = std::min(step, data.getSize() - at);
            h.update(static_cast<const uint8_t*>(data.getData()) + at, n);
            at += n;
        }
        check(String(h.hex()) == juce::SHA256(data).toHexString(), "8: the streamed SHA-256 equals juce::SHA256 (uneven pieces)");
        files::Sha256 empty;
        check(empty.hex() == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "8: SHA-256 of nothing");
        bool round = true;
        for (size_t n : { 0u, 1u, 2u, 3u, 4u, 5u, 49152u, 49153u }) {
            const auto enc = files::base64Encode(data.getData(), n);
            std::string dec;
            round = round && enc == juce::Base64::toBase64(data.getData(), n).toStdString() && files::base64Decode(enc, dec)
                          && dec == std::string(static_cast<const char*>(data.getData()), n);
        }
        std::string dec;
        check(round && ! files::base64Decode("ab$=", dec), "8: base64 as JUCE's RFC 4648 writer, round trip, a bad character refused");
    }

    std::cout << (failures == 0 ? "PASS" : "FAIL") << " test_backup_wire: " << (checks - failures) << "/" << checks << std::endl;
    return failures == 0 ? 0 : 1;
}
