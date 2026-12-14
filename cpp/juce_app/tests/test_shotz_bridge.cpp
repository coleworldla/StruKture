// test_shotz_bridge.cpp - the SHOTZ BRIDGE [0.51.0] (docs/SHOTZ_BRIDGE_PROTOCOL.md): the HMAC vectors of section 5, the token
// file, strict JSON and the line limits, pairing and its refusals, time replies, the transport on an injected clock and
// its order, the role rule in BACKUP's own orders, the feeder, status in and its limits, TCP_NODELAY, stop / bye / slow
// readers, the golden sessions (scripts/tests/shotz_bridge_session.jsonl) over loopback, and - with a Python on the PATH
// and the fake present - scripts/shotz_bridge_fake.py --check against the real server.

#include "ShotzBridgeServer.h"
#include "ShotzBridgeWire.h"
#include "UnrealBridgeWire.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <regex>
#include <set>
#include <string>
#include <thread>
#include <vector>

using strukture::shotz::BackupState;
using strukture::shotz::BridgeConfig;
using strukture::shotz::ShotzBridgeServer;
using strukture::shotz::StatusEntry;
namespace wire = strukture::shotz::wire;
namespace uwire = strukture::unreal::wire;
namespace net = strukture::net;
using juce::String;
using juce::StringArray;
using juce::var;

namespace {
int failures = 0;
int checks = 0;
void check(bool ok, const String& what) {
    ++checks;
    if (! ok) { ++failures; std::cerr << "FAIL: " << what.toStdString() << std::endl; }
    else std::cout << "ok   " << what.toStdString() << std::endl;
}
double nowMs() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
bool waitFor(const std::function<bool()>& f, int ms) {
    const double until = nowMs() + ms;
    while (nowMs() < until) { if (f()) return true; juce::Thread::sleep(5); }
    return f();
}
String U(const char* utf8) { return String::fromUTF8(utf8); }
std::string toJson(const var& v) { std::string s; net::appendJson(s, v); return s; }
var parse(const std::string& s) { return juce::JSON::parse(String::fromUTF8(s.data(), static_cast<int>(s.size()))); }
var obj(std::initializer_list<std::pair<const char*, var>> props) {
    auto* o = new juce::DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return var(o);
}
var arr(std::initializer_list<var> items) { juce::Array<var> a; for (const auto& i : items) a.add(i); return var(a); }
bool isNum(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
String T(const var& m) { return m["type"].toString(); }
int countEvents(ShotzBridgeServer& s, const String& part) {
    int n = 0;
    const auto st = s.status(0);
    if (const auto* e = st["events"].getArray())
        for (const auto& x : *e) if (x["text"].toString().contains(part)) ++n;
    return n;
}
bool hasEvent(ShotzBridgeServer& s, const String& part) { return countEvents(s, part) > 0; }
/** the keys of a JSON object line, in the order they are written */
std::vector<std::string> keysOf(const std::string& line) {
    std::vector<std::string> out;
    int depth = 0;
    bool inString = false, escape = false, expectKey = false;
    std::string cur;
    for (size_t i = 0; i < line.size(); ++i) {
        const char c = line[i];
        if (inString) {
            if (escape) { escape = false; cur += c; continue; }
            if (c == '\\') { escape = true; continue; }
            if (c == '"') { inString = false; if (expectKey && depth == 1) { size_t j = i + 1; while (j < line.size() && line[j] == ' ') ++j; if (j < line.size() && line[j] == ':') out.push_back(cur); } continue; }
            cur += c;
            continue;
        }
        if (c == '"') { inString = true; cur.clear(); continue; }
        if (c == '{' || c == '[') { ++depth; expectKey = c == '{'; continue; }
        if (c == '}' || c == ']') { --depth; continue; }
        if (c == ',') expectKey = depth == 1 || expectKey;
    }
    return out;
}

const String kToken = "TEST-2345-6789-ABCD-EFGH";
const String kNonce = "9f1c2a7e5b3d4c60";
const String kClientNonce = "0a1b2c3d4e5f6071";
const String kSha = "9b2c5e0f1a3d4c6b8e7f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d";
const String kShaB = "1111111111111111111111111111111111111111111111111111111111111111";

// ---- a pretend SHOTZ --------------------------------------------------------------------------------------------------
struct FakeShotz {
    std::unique_ptr<juce::StreamingSocket> socket;
    int fd = -1;
    std::string buffer;
    std::vector<std::string> raw;                  // every line read, as text
    var welcome;
    bool closedSeen = false;

    bool connect(int port, int receiveBuffer = 0) {
        socket = receiveBuffer > 0 ? std::make_unique<juce::StreamingSocket>(juce::StreamingSocket::Options {}.withReceiveBufferSize(receiveBuffer))
                                   : std::make_unique<juce::StreamingSocket>();
        if (! socket->connect("127.0.0.1", port, 2000)) return false;
        fd = socket->getRawSocketHandle();
        net::setNonBlocking(fd);
        if (receiveBuffer > 0) net::setBufferSizes(fd, receiveBuffer, 0);
        return true;
    }
    bool sendRaw(const std::string& bytes) {
        size_t at = 0;
        const double until = nowMs() + 10000;
        while (at < bytes.size() && nowMs() < until) {
            const long r = net::sendSome(fd, bytes.data() + at, bytes.size() - at);
            if (r < 0) return false;
            if (r == 0) { net::waitIo(fd, true, 5); continue; }
            at += static_cast<size_t>(r);
        }
        return at == bytes.size();
    }
    bool send(const var& v) { return sendRaw(toJson(v) + "\n"); }
    bool readLine(std::string& out, int ms) {
        const double until = nowMs() + ms;
        for (;;) {
            const auto nl = buffer.find('\n');
            if (nl != std::string::npos) { out = buffer.substr(0, nl); buffer.erase(0, nl + 1); raw.push_back(out); return true; }
            if (closedSeen) return false;
            const double left = until - nowMs();
            if (left <= 0) return false;
            if ((net::waitIo(fd, false, static_cast<int>(std::max(1.0, std::min(left, 20.0)))) & 1) == 0) continue;
            char buf[65536];
            const long n = net::recvSome(fd, buf, sizeof(buf));
            if (n > 0) buffer.append(buf, static_cast<size_t>(n));
            else if (n == 0 || n == -2) closedSeen = true;
        }
    }
    var next(int ms = 2000) { std::string l; return readLine(l, ms) ? parse(l) : var(); }
    /** the next line that is not periodic: a transport tick, info and mirror are skipped unless `keep` names them */
    var change(int ms = 2000, const StringArray& keep = {}) {
        const double end = nowMs() + ms;
        for (;;) {
            const int left = static_cast<int>(end - nowMs());
            if (left <= 0) return {};
            const auto m = next(left);
            if (m.isVoid()) return {};
            const auto t = T(m);
            if (t == "transport" && m["reason"].toString() == "tick" && ! keep.contains("tick")) continue;
            if ((t == "info" || t == "mirror") && ! keep.contains(t)) continue;
            return m;
        }
    }
    var until(const String& type, int ms = 2000) {
        const double end = nowMs() + ms;
        for (;;) {
            const int left = static_cast<int>(end - nowMs());
            if (left <= 0) return {};
            const auto m = next(left);
            if (m.isVoid()) return {};
            if (T(m) == type) return m;
        }
    }
    std::vector<var> drain(int ms) {
        std::vector<var> out;
        std::string l;
        const double end = nowMs() + ms;
        while (nowMs() < end && readLine(l, static_cast<int>(std::max(1.0, end - nowMs())))) out.push_back(parse(l));
        return out;
    }
    bool eof(int ms) {
        const double end = nowMs() + ms;
        std::string l;
        while (nowMs() < end) if (! readLine(l, static_cast<int>(std::max(1.0, end - nowMs())))) return closedSeen;
        return closedSeen;
    }
    static var hello(const String& clientId, const String& tokenId, bool fake, bool feed) {
        return obj({ { "v", 1 }, { "type", "hello" }, { "clientId", clientId }, { "tokenId", tokenId }, { "clientNonce", kClientNonce },
                     { "app", "SHOTZ" }, { "version", "0.11.0" }, { "host", "HOST-" + clientId.toUpperCase() }, { "fake", fake }, { "feed", feed } });
    }
    /** the whole handshake; the welcome (or the refusal) */
    var pair(const String& token, const String& clientId, bool fake = true, bool feed = true, std::initializer_list<std::pair<const char*, var>> extra = {}) {
        const auto norm = uwire::normalizeToken(token);
        auto h = hello(clientId, wire::tokenId(norm), fake, feed);
        for (const auto& p : extra) h.getDynamicObject()->setProperty(p.first, p.second);
        if (! send(h)) return {};
        const auto challenge = next(2000);
        if (challenge["code"].toString() != "auth-challenge") return challenge;
        h.getDynamicObject()->setProperty("proof", wire::clientProof(norm, clientId, challenge["nonce"].toString(), kClientNonce));
        h.getDynamicObject()->setProperty("t0", 5123.456789);
        send(h);
        welcome = next(2000);
        return welcome;
    }
    /** welcome's four lines after it: role, show, info, then transport or mirror */
    std::vector<var> intro() {
        std::vector<var> out;
        for (int i = 0; i < 4; ++i) out.push_back(next(2000));
        return out;
    }
    void heartbeat(std::initializer_list<std::pair<const char*, var>> extra = {}) {
        auto h = obj({ { "v", 1 }, { "type", "hello" }, { "app", "SHOTZ" }, { "version", "0.11.0" } });
        for (const auto& p : extra) h.getDynamicObject()->setProperty(p.first, p.second);
        send(h);
    }
    void status(int64_t seq, std::initializer_list<var> msgs) { send(obj({ { "v", 1 }, { "type", "status" }, { "seq", static_cast<juce::int64>(seq) }, { "msgs", arr(msgs) } })); }
    void close() { if (socket != nullptr) socket->close(); fd = -1; }
};

// ---- a server in a temp folder on an injected clock --------------------------------------------------------------------
struct TempDir {
    juce::File dir;
    TempDir() : dir(juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("strukture-shotz-test-" + uwire::makeNonce())) { dir.createDirectory(); }
    ~TempDir() { dir.deleteRecursively(); }
};

struct Rig {
    TempDir tmp;                                   // goes after the server (its reaper writes the token file last)
    juce::File& dir = tmp.dir;
    std::atomic<double> mono { 91200.0 }, wallClock { 1792500000.0 };
    ShotzBridgeServer server;
    std::mutex deliveredMutex;
    std::vector<StatusEntry> delivered;
    juce::int64 pushSeq = 0;
    explicit Rig(bool injected = true) {
        server.setTokenFiles({ dir.getChildFile("a").getChildFile("shotz-bridge.json"), dir.getChildFile("b").getChildFile("shotz-bridge.json") });
        server.setAppInfo("0.51.0", "173", "FOH-A");
        server.nonceSource = [] { return kNonce; };
        if (injected) {
            server.monoClock = [this] { return mono.load(); };
            server.wallClock = [this] { return wallClock.load(); };
        }
        server.onStatus = [this](std::vector<StatusEntry> e, String, int) {
            std::lock_guard<std::mutex> g(deliveredMutex);
            for (auto& x : e) delivered.push_back(std::move(x));
        };
        String err;
        server.setToken(kToken, err);
    }
    ~Rig() { server.stop("stopped"); }
    bool start(int port = 0, const String& iface = "127.0.0.1") {
        BridgeConfig cfg;
        cfg.port = port;
        cfg.interfaceAddress = iface;
        cfg.project = "Tour 26";
        String err;
        const bool ok = server.start(cfg, err);
        if (! ok) std::cerr << "start failed: " << err.toStdString() << "\n";
        return ok;
    }
    int port() const { return server.port(); }
    void advance(double sec) { mono = mono.load() + sec; wallClock = wallClock.load() + sec; server.pumpNow(); }
    size_t deliveredCount() { std::lock_guard<std::mutex> g(deliveredMutex); return delivered.size(); }
    std::vector<StatusEntry> deliveredCopy() { std::lock_guard<std::mutex> g(deliveredMutex); return delivered; }
    /** a page push: song A at `pos`, mapped 2 ms ago */
    var push(double pos, bool playing, std::initializer_list<std::pair<const char*, var>> extra = {}) {
        auto p = obj({ { "pushSeq", ++pushSeq }, { "feedId", "feed-1" }, { "positionSec", pos }, { "playing", playing }, { "rate", 1.0 }, { "rateV", 100 },
                       { "durationSec", 214.36 }, { "loopEnabled", false }, { "loopStartSec", 0.0 }, { "loopEndSec", 0.0 },
                       { "song", obj({ { "id", "song_3f9c1a2b4d5e" }, { "name", "Demo Song A" }, { "sha256", kSha }, { "setIndex", 1 } }) },
                       { "incoming", var() }, { "switching", false }, { "pageMonoSec", mono.load() - 0.002 }, { "pageWallMs", 0 },
                       { "outputLatencyMs", 42.7 }, { "cause", "tick" } });
        for (const auto& e : extra) p.getDynamicObject()->setProperty(e.first, e.second);
        return p;
    }
    void setTransport(double pos, bool playing, std::initializer_list<std::pair<const char*, var>> extra = {}) { server.setTransport(push(pos, playing, extra)); }
    BackupState role(const String& r, juce::int64 epoch, const String& cause, const String& designation = "MAIN") {
        BackupState b;
        b.role = r; b.epoch = epoch; b.cause = cause; b.designation = designation; b.atMono = mono.load();
        return b;
    }
};

var entry(std::initializer_list<var> items) { return arr(items); }

// ---- golden replay (protocol 18) --------------------------------------------------------------------------------------
bool isLowerHexText(const String& s, int n) { return s.length() == n && s.containsOnly("0123456789abcdef"); }
bool matches(const var& expected, const var& actual, String& why, const String& path) {
    if (expected.isString()) {
        const auto e = expected.toString();
        if (e == "<any>") return true;
        if (e == "<num>") { if (isNum(actual)) return true; why = path + ": not a number"; return false; }
        if (e == "<hex8>" || e == "<hex16>" || e == "<hex64>") {
            const int n = e == "<hex8>" ? 8 : e == "<hex16>" ? 16 : 64;
            if (actual.isString() && isLowerHexText(actual.toString(), n)) return true;
            why = path + ": not " + e;
            return false;
        }
        if (actual.isString() && actual.toString() == e) return true;
        why = path + ": " + actual.toString().substring(0, 80) + " is not " + e.substring(0, 80);
        return false;
    }
    if (expected.isVoid()) { if (actual.isVoid()) return true; why = path + ": not null"; return false; }
    if (expected.isBool()) { if (actual.isBool() && static_cast<bool>(actual) == static_cast<bool>(expected)) return true; why = path + ": bool differs"; return false; }
    if (isNum(expected)) {
        if (isNum(actual) && std::abs(static_cast<double>(actual) - static_cast<double>(expected)) <= 1e-9 * std::max(1.0, std::abs(static_cast<double>(expected)))) return true;
        why = path + ": " + actual.toString() + " != " + expected.toString();
        return false;
    }
    if (const auto* ea = expected.getArray()) {
        const auto* aa = actual.getArray();
        if (aa == nullptr || aa->size() != ea->size()) { why = path + ": array length"; return false; }
        for (int i = 0; i < ea->size(); ++i) if (! matches((*ea)[i], (*aa)[i], why, path + "[" + String(i) + "]")) return false;
        return true;
    }
    if (auto* eo = expected.getDynamicObject()) {
        auto* ao = actual.getDynamicObject();
        if (ao == nullptr) { why = path + ": not an object"; return false; }
        for (const auto& p : eo->getProperties()) {
            if (! ao->hasProperty(p.name)) { why = path + "." + p.name.toString() + ": missing"; return false; }
            if (! matches(p.value, ao->getProperty(p.name), why, path + "." + p.name.toString())) return false;
        }
        return true;
    }
    return true;
}
/** the lines a client sees on its own schedule: the 20 Hz tick, info and mirror once a second */
bool periodic(const var& m) { return (T(m) == "transport" && m["reason"].toString() == "tick") || T(m) == "info" || T(m) == "mirror"; }
String entryText(const StatusEntry& e) {
    juce::Array<var> a;
    a.add(e.address);
    for (const auto& x : e.args) a.add(x);
    return String(toJson(var(a)));
}

void runGolden() {
    const auto file = juce::File(STRUKTURE_SHOTZ_GOLDEN_DIR).getChildFile("shotz_bridge_session.jsonl");
    check(file.existsAsFile(), "11: the golden session is there");
    juce::StringArray lines;
    lines.addLines(file.loadFileAsString());
    std::vector<std::pair<String, std::vector<var>>> scenarios;
    for (const auto& l : lines) {
        if (l.trim().isEmpty()) continue;
        const auto v = juce::JSON::parse(l);
        if (v.hasProperty("scenario")) scenarios.push_back({ v["scenario"].toString(), { v } });
        else if (! scenarios.empty()) scenarios.back().second.push_back(v);
    }
    const StringArray want { "pair-and-follow", "wrong-token", "wrong-proof", "pause-play-seek", "loop-wrap", "song-switch", "song-not-loaded", "stale",
                             "standby-mirror-and-release", "boot-held", "seed-after-role-change", "switch-on-live", "first-switch-on", "backup-off",
                             "status-to-plugin", "not-feeder", "take-feed", "replace-inherits-feed", "reclaim", "over-cap", "stop", "closing" };
    StringArray names;
    for (const auto& s : scenarios) names.add(s.first);
    check(names == want, "11: the 22 scenarios of section 18, in order (" + names.joinIntoString(", ") + ")");
    for (auto& [name, steps] : scenarios) {
        Rig rig;
        if (steps[0]["show"].isObject()) rig.server.setShow(steps[0]["show"]);   // the show StruKture had when the bridge started
        if (! rig.start()) { check(false, "11 " + name + ": starts"); continue; }
        std::map<int, std::unique_ptr<FakeShotz>> clients;
        std::map<int, juce::int64> lastSeq;
        const auto client = [&](int n) -> FakeShotz& {
            auto& c = clients[n];
            if (c == nullptr) { c = std::make_unique<FakeShotz>(); c->connect(rig.port()); }
            return *c;
        };
        size_t deliveredSeen = 0;
        bool ok = true;
        const auto seqRises = [&](int n, const var& m) {
            if (! m.hasProperty("seq") || (T(m) != "transport" && T(m) != "mirror")) return true;
            const auto seq = static_cast<juce::int64>(m["seq"]);
            const bool rises = lastSeq.count(n) == 0 || seq > lastSeq[n];
            lastSeq[n] = seq;
            return rises;
        };
        for (size_t i = 1; i < steps.size() && ok; ++i) {
            const auto& step = steps[i];
            const int n = step.hasProperty("client") ? static_cast<int>(step["client"]) : 1;
            const String where = "11 " + name + " step " + String(static_cast<int>(i));
            if (step.hasProperty("do")) {
                const auto what = step["do"].toString();
                const auto& args = step["args"];
                const auto arg = [&args](int k) { return args.getArray() != nullptr && k < args.getArray()->size() ? (*args.getArray())[k] : var(); };
                if (what == "setTransport") rig.server.setTransport(arg(0));
                else if (what == "setShow") rig.server.setShow(arg(0));
                else if (what == "setInfo") rig.server.setInfo(arg(0));
                else if (what == "setGateHeld") rig.server.setGateHeld(static_cast<bool>(arg(0)));
                else if (what == "setBackupState") {
                    const auto a = arg(0);
                    BackupState b;
                    b.role = a["role"].toString(); b.from = a["from"].toString(); b.epoch = static_cast<juce::int64>(a["epoch"]); b.cause = a["cause"].toString();
                    b.atMono = static_cast<double>(a["atMono"]); b.designation = a["designation"].toString(); b.peerHost = a["peerHost"].toString();
                    b.peerDesignation = a["peerDesignation"].toString(); b.fireFloorSong = a["fireFloorSong"].toString(); b.fireFloorSec = static_cast<double>(a["fireFloorSec"]);
                    rig.server.setBackupState(b);
                } else if (what == "seed") {
                    const auto a = arg(0);
                    rig.server.seed(a["role"].toString(), static_cast<juce::int64>(a["epoch"]), static_cast<bool>(a["held"]),
                                    static_cast<bool>(a.getProperty("onlyIfNoRoleChange", false)), a["designation"].toString());
                } else if (what == "newToken") rig.server.newToken();
                else if (what == "setToken") { String e; rig.server.setToken(arg(0).toString(), e); }
                else if (what == "advance") rig.advance(static_cast<double>(arg(0)));
                else if (what == "stop") rig.server.stop(arg(0).toString());
                else { check(false, where + ": unknown action " + what); ok = false; }
                continue;
            }
            if (step.hasProperty("delivered")) {
                const auto* want2 = step["delivered"].getArray();
                const size_t expect = want2 != nullptr ? static_cast<size_t>(want2->size()) : 0;
                waitFor([&] { return rig.deliveredCount() >= deliveredSeen + expect; }, 2000);
                juce::Thread::sleep(expect == 0 ? 200 : 50);
                const auto got = rig.deliveredCopy();
                StringArray gotText, wantText;
                for (size_t k = deliveredSeen; k < got.size(); ++k) gotText.add(entryText(got[k]));
                if (want2 != nullptr) for (const auto& e : *want2) wantText.add(String(toJson(e)));
                ok = gotText == wantText;
                check(ok, where + ": delivered " + wantText.joinIntoString(" ") + (ok ? String() : " - got " + gotText.joinIntoString(" ")));
                deliveredSeen = got.size();
                continue;
            }
            auto& c = client(n);
            if (step.hasProperty("eof")) {
                std::string l;
                bool sawOther = false;
                while (c.readLine(l, 3000)) { const auto m = parse(l); if (! periodic(m)) sawOther = true; }
                ok = c.closedSeen && ! sawOther;
                check(ok, where + ": the server closes the connection (nothing but periodic lines before)");
                continue;
            }
            if (step["dir"].toString() == "c2s") {
                ok = c.send(step["msg"]);
                check(ok, where + ": sent");
                continue;
            }
            const auto expected = step["msg"];
            var got;
            String why, skipped;
            const double end = nowMs() + 3000;
            while (nowMs() < end) {
                const auto m = c.next(static_cast<int>(std::max(1.0, end - nowMs())));
                if (m.isVoid()) break;
                if (! seqRises(n, m)) { why = "seq did not rise"; got = m; break; }
                String w;
                if (matches(expected, m, w, T(expected))) { got = m; why.clear(); break; }
                if (periodic(m)) { skipped = w; continue; }
                got = m;
                why = "an unexpected " + T(m) + " " + m["reason"].toString() + m["code"].toString() + " (" + w + ")";
                break;
            }
            ok = ! got.isVoid() && why.isEmpty();
            check(ok, where + ": s2c " + T(expected) + " " + expected["reason"].toString() + expected["code"].toString()
                      + (got.isVoid() ? " never came" + (skipped.isNotEmpty() ? " (last periodic: " + skipped + ")" : String()) : (ok ? String() : " - " + why)));
        }
        for (auto& [n, c] : clients) {
            if (! ok || c == nullptr || c->fd < 0 || c->closedSeen) continue;
            StringArray extra;
            for (const auto& m : c->drain(300)) if (! periodic(m)) extra.add(T(m) + " " + m["reason"].toString() + m["code"].toString());
            check(extra.isEmpty(), "11 " + name + ": client " + String(n) + " gets nothing the file does not list (" + extra.joinIntoString(", ") + ")");
        }
    }
}

// ---- the Python fake ---------------------------------------------------------------------------------------------------
String pythonCommand() {
    const auto env = juce::SystemStats::getEnvironmentVariable("STRUKTURE_TEST_PYTHON", "");
    juce::StringArray candidates;
    if (env.isNotEmpty()) candidates.add(env);
    candidates.add("python3");
    candidates.add("python");
    for (const auto& c : candidates) {
        juce::ChildProcess p;
        if (! p.start(juce::StringArray { c, "--version" })) continue;
        const auto out = p.readAllProcessOutput();
        if (p.waitForProcessToFinish(5000) && p.getExitCode() == 0 && out.contains("Python") && ! out.contains("was not found")) return c;
    }
    return {};
}
} // namespace

int main() {
    // 1. the HMAC vectors of section 5
    {
        const auto K = uwire::normalizeToken(kToken);
        check(K == "TEST23456789ABCDEFGH", "1: K");
        check(wire::tokenId(K) == "ac9544bf", "1: tokenId");
        check(wire::clientProof(K, "fake-test", kNonce, kClientNonce) == "4891667be4392b39239002d53a9c8af049ce297f25a8d10f1730251a5442e5c6", "1: proof");
        check(wire::serverProof(K, kClientNonce, kNonce) == "32f62db48c305fcfffc16ba09227959853e3b87faea8de85760a741642f0c021", "1: serverProof");
        check(wire::clientProof(K, "fake-test", kClientNonce, kNonce) == "062345939388d96bdb5443c57f2aef7814b6c0f0f787665f935afb22a737e8b9", "1: the swapped proof");
        check(wire::tokenId(uwire::normalizeToken("7K3Q-9XWM-2PDA-H4TN-ZB8R")) == "ea4e72e1", "1: the second token's id");
        check(uwire::tokenId(K) == "260fd394" && wire::tokenId(K) != "260fd394", "1: the same K gives 260fd394 only in the Unreal domain");
    }

    // 1b. the pure pieces: the status check, the ports, the line shapes
    {
        const auto line = obj({ { "v", 1 }, { "type", "status" }, { "seq", 3 }, { "msgs", arr({
            entry({ "/shotz/status/cut", 3, 412, "12", 63.25, 4242 }),
            entry({ "/shotz/status/cam/3", 1.0 }),
            entry({ "/shotz/other", 1 }),                                                 // not /shotz/status/
            entry({ "/shotz/status/", 1 }),                                               // no tail
            entry({ "/shotz/status/a b", 1 }),                                            // a space
            entry({ "/shotz/status/next", 1, 2, 3, 4, 5, 6, 7, 8, 9 }),                   // 9 arguments
            entry({ "/shotz/status/song", String::repeatedString("x", 201) }),            // a string over 200
            entry({ "/shotz/status/armed", true }),                                       // a bool
            entry({ "/shotz/status/held", var() }),                                       // a null
            entry({ "/shotz/status/song", U("A\x01" "B"), 3000000000.0, 1.5 }) }) } });
        const auto c = wire::validateStatus(line);
        check(c.ok && c.hasSeq && c.seq == 3.0, "1b: a status line with its seq");
        check(c.kept.size() == 3 && c.dropped == 7, "1b: 3 entries kept, 7 dropped (" + String(static_cast<int>(c.kept.size())) + ", " + String(c.dropped) + ")");
        if (c.kept.size() == 3) {
            check(c.kept[0].args[0].isInt() && c.kept[0].args[3].isDouble() && c.kept[0].args[2].toString() == "12", "1b: ints as int, 63.25 as double, strings as strings");
            check(c.kept[1].args[0].isInt() && static_cast<int>(c.kept[1].args[0]) == 1, "1b: a whole 1.0 is an int");
            check(c.kept[2].args[0].toString() == "AB" && c.kept[2].args[1].isDouble(), "1b: control characters removed; 3e9 does not fit in 32 bits: a double");
        }
        juce::Array<var> many;
        for (int i = 0; i < 70; ++i) many.add(entry({ "/shotz/status/cam/1", 1 }));
        const auto big = wire::validateStatus(obj({ { "seq", 1 }, { "msgs", var(many) } }));
        check(big.kept.size() == 64 && big.dropped == 6, "1b: at most 64 entries a line");
        check(! wire::validateStatus(obj({ { "seq", 1 } })).ok, "1b: no msgs array is not a status line");

        check(wire::portProblem(47970).isEmpty(), "1b: 47970, its own, is fine");
        check(wire::portProblem(47979).contains("47979"), "1b: 47979 is kept");
        for (int p : { 47410, 47425, 47445, 47910, 47930, 47939, 47940, 47950, 47959, 8000, 30010, 41001, 6454, 50001, 12523, 51337, 8722, 9010, 7420, 7430, 31004, 9110, 9120 })
            check(wire::portProblem(p).isNotEmpty(), "1b: port " + String(p) + " is refused (" + wire::portProblem(p) + ")");
        check(wire::portProblem(1023).isNotEmpty() && wire::portProblem(65536).isNotEmpty(), "1b: outside 1024..65535");
        check(wire::portProblem(47931, { { 47931, "the UNREAL BRIDGE is set to 47931" } }) == "the UNREAL BRIDGE is set to 47931", "1b: a configured port in use");
        check(wire::portProblem(47971).isEmpty(), "1b: 47971 is fine");

        check(*wire::challengeLine(kNonce) == "{\"v\":1,\"type\":\"error\",\"code\":\"auth-challenge\",\"nonce\":\"9f1c2a7e5b3d4c60\",\"fatal\":false}\n", "1b: the challenge line exactly");
        check(*wire::byeLine("slow") == "{\"v\":1,\"type\":\"bye\",\"reason\":\"slow\",\"message\":\"SHOTZ did not read fast enough (over 1 MB waiting)\"}\n", "1b: bye slow");
        const auto err = parse(*wire::errorLine("auth", wire::errorMessage("auth"), true, obj({ { "retry", false } })));
        check(err["message"].toString() == U("wrong token \xe2\x80\x94 copy it from StruKture \xe2\x80\xba Settings \xe2\x80\xba SHOTZ BRIDGE") && ! err.hasProperty("id")
              && static_cast<bool>(err["fatal"]) && ! static_cast<bool>(err["retry"]), "1b: an error has no id; auth's message and retry:false");
        const std::vector<std::string> errorKeys { "v", "type", "code", "message", "fatal", "retry" };
        check(keysOf(*wire::errorLine("auth", "x", true, obj({ { "retry", false } }))) == errorKeys, "1b: error fields in order");
    }

    // 2. the token file in both places, computerId kept across restarts, NEW TOKEN closes every connection
    {
        TempDir tmp;
        const auto a = tmp.dir.getChildFile("a").getChildFile("shotz-bridge.json"), b = tmp.dir.getChildFile("b").getChildFile("shotz-bridge.json");
        String id, tok;
        {
            ShotzBridgeServer s;
            s.setTokenFiles({ a, b });
            s.setAppInfo("0.51.0", "173", "FOH-A");
            tok = s.token();
            id = s.computerId();
            BridgeConfig cfg; cfg.port = 0;
            String err;
            check(s.start(cfg, err), "2: starts");
            const auto fa = juce::JSON::parse(a.loadFileAsString()), fb = juce::JSON::parse(b.loadFileAsString());
            check(fa["token"].toString() == tok && fb["token"].toString() == tok, "2: the token is in both files");
            check(static_cast<bool>(fa["running"]) && static_cast<int>(fa["port"]) == s.port() && fa["interface"].toString() == "127.0.0.1", "2: running, the port, the interface");
            check(fa["addresses"].getArray() != nullptr && fa["addresses"][0].toString() == "127.0.0.1", "2: addresses [127.0.0.1]");
            check(uwire::isLowerHex(id, 16) && fa["computerId"].toString() == id && fa["tokenId"].toString() == wire::tokenId(uwire::normalizeToken(tok)), "2: computerId (16 hex) and tokenId");
            const std::vector<std::string> fileKeys { "v", "app", "token", "tokenId", "created", "running", "port", "interface", "addresses", "computerId", "version", "build" };
            check(keysOf(a.loadFileAsString().trim().toStdString()) == fileKeys, "2: the file's fields in section 3's order");
            check(std::regex_match(fa["created"].toString().toStdString(), std::regex("^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$")), "2: created is UTC with ms");
            s.stop("stopped");
            check(waitFor([&] { return ! static_cast<bool>(juce::JSON::parse(a.loadFileAsString())["running"]); }, 3000), "2: running:false after stop");
        }
        {
            ShotzBridgeServer s;
            s.setTokenFiles({ a, b });
            check(s.token() == tok && s.computerId() == id, "2: the token and the computerId are kept across a restart");
            a.deleteFile();
            ShotzBridgeServer s2;
            s2.setTokenFiles({ a, b });
            check(s2.computerId() == id && s2.token() == tok && a.existsAsFile(), "2: the second copy keeps them, the first is written again");
        }
        Rig rig;
        check(rig.start(), "2: a rig starts");
        FakeShotz c1, c2;
        c1.connect(rig.port()); c2.connect(rig.port());
        check(T(c1.pair(kToken, "one")) == "welcome" && T(c2.pair(kToken, "two", false)) == "welcome", "2: two paired");
        c1.intro(); c2.intro();
        rig.server.newToken();
        const auto t1 = c1.until("transport"), b1 = c1.until("bye");
        check(t1["reason"].toString() == "stopping" && b1["reason"].toString() == "token-changed", "2: NEW TOKEN: transport stopping, bye token-changed");
        check(c2.until("bye")["reason"].toString() == "token-changed" && c1.eof(2000) && c2.eof(2000), "2: every connection closed");
        check(hasEvent(rig.server, "new token: every SHOTZ must pair again with it (2 were closed)"), "2: the LOG says how many");
        String setErr;
        check(! rig.server.setToken("not a token", setErr) && setErr.isNotEmpty(), "2: SET TOKEN refuses a non-token");
        check(! rig.server.status(0).hasProperty("token") && rig.server.status(0)["tokenTail"].toString().length() == 4, "2: the status has no token, only its last 4");
    }

    // 3. strict JSON and the line limits
    {
        Rig rig;
        rig.start();
        {
            FakeShotz c; c.connect(rig.port());
            c.sendRaw("{'v':1}\n");
            const auto e = c.next();
            check(e["code"].toString() == "bad-json" && static_cast<bool>(e["fatal"]) && c.eof(2000), "3: bad JSON before pairing is fatal");
        }
        {
            FakeShotz c; c.connect(rig.port());
            c.sendRaw("{\"v\":1,\"type\":\"hello\",\"pad\":\"" + std::string(66 * 1024, 'x') + "\"}\n");
            const auto e = c.until("error");
            check(e["code"].toString() == "too-big" && static_cast<bool>(e["fatal"]) && c.eof(2000), "3: over 64 KiB before pairing: too-big, fatal");
        }
        {
            FakeShotz c; c.connect(rig.port());
            check(T(c.pair(kToken, "big")) == "welcome", "3: pairs");
            c.intro();
            for (int i = 0; i < 4; ++i) c.sendRaw("not json\n");
            for (int i = 0; i < 4; ++i) { const auto e = c.until("error"); check(e["code"].toString() == "bad-json" && ! static_cast<bool>(e["fatal"]), "3: a bad line after pairing is counted, not fatal (" + String(i + 1) + ")"); }
            c.sendRaw("{\"v\":1,\"type\":\"status\",\"seq\":1,\"msgs\":[[\"/shotz/status/song\",\"" + std::string(70 * 1024, 'y') + "\"]]}\n");
            const auto oc = c.until("error");
            check(oc["code"].toString() == "over-cap" && ! static_cast<bool>(oc["fatal"]) && static_cast<int>(oc["dropped"]) == 1, "3: a 70 KiB line: over-cap, dropped 1, not fatal");
            check(rig.server.status(0)["statusIn"]["overCap"].operator int() == 1 && rig.deliveredCount() == 0, "3: counted, nothing delivered");
            c.sendRaw("still not json\n");
            const auto fatal = c.until("error");
            check(fatal["code"].toString() == "bad-json" && static_cast<bool>(fatal["fatal"]) && c.eof(2000), "3: the 5th bad line in a row is fatal - the over-cap line left the streak as it was");
        }
        {
            FakeShotz c; c.connect(rig.port());
            c.pair(kToken, "huge");
            c.intro();
            c.sendRaw("{\"v\":1,\"type\":\"status\",\"pad\":\"" + std::string((1u << 20) + 1024, 'z') + "\"}\n");
            const auto e = c.until("error", 3000);
            check(e["code"].toString() == "too-big" && static_cast<bool>(e["fatal"]) && c.eof(3000), "3: over 1 MiB after pairing: too-big, fatal");
        }
        {
            FakeShotz c; c.connect(rig.port());
            c.pair(kToken, "deep");
            c.intro();
            c.sendRaw(std::string(40, '[') + "\n");
            check(c.until("error")["code"].toString() == "bad-json", "3: nested over 32 deep is a bad line");
        }
    }

    // 4. pairing and its refusals
    {
        Rig rig;
        rig.start();
        {
            FakeShotz c; c.connect(rig.port());
            const auto w = c.pair(kToken, "fake-test");
            check(T(w) == "welcome" && w["serverProof"].toString() == "32f62db48c305fcfffc16ba09227959853e3b87faea8de85760a741642f0c021", "4: welcome with the serverProof of the vectors");
            check(static_cast<int>(w["protocol"]) == 1 && w["app"].toString() == "StruKture" && w["host"].toString() == "FOH-A" && w["project"].toString() == "Tour 26"
                  && uwire::isLowerHex(w["session"].toString(), 8) && uwire::isLowerHex(w["computerId"].toString(), 16) && static_cast<int>(w["transportHz"]) == 20
                  && static_cast<int>(w["maxLineBytes"]) == 65536 && static_cast<bool>(w["feeder"]), "4: the welcome's fields");
            check(std::abs(static_cast<double>(w["t0"]) - 5123.456789) < 1e-9 && isNum(w["rxMono"]) && isNum(w["txMono"]) && isNum(w["rxWall"]) && isNum(w["txWall"]), "4: the welcome echoes t0 with four stamps");
            const std::vector<std::string> wk { "v", "type", "protocol", "app", "version", "build", "host", "project", "session", "connection", "computerId", "feeder",
                                                "transportHz", "maxLineBytes", "features", "serverProof", "t0", "rxMono", "rxWall", "txMono", "txWall" };
            check(keysOf(c.raw.back()) == wk, "4: the welcome's field order");
            const auto in = c.intro();
            check(T(in[0]) == "role" && T(in[1]) == "show" && T(in[2]) == "info" && T(in[3]) == "transport" && in[3]["reason"].toString() == "connect",
                  "4: then role, show, info, transport (connect), in that order");
            check(in[0]["role"].toString() == "off" && static_cast<int>(in[0]["epoch"]) == 0 && static_cast<bool>(in[0]["claimsTerm"]) && in[0]["serves"].toString() == "transport", "4: BACKUP off: role off, epoch 0, serves transport");
            check(static_cast<int>(in[1]["rev"]) == 1 && static_cast<int>(in[2]["clients"]) == 1, "4: show rev 1, info clients 1");
            check(hasEvent(rig.server, U("\"HOST-FAKE-TEST\" (127.0.0.1) paired \xc2\xb7 SHOTZ 0.11.0 \xc2\xb7 feeds the SHOTZ plugin \xe2\x80\x94 a TEST CLIENT")), "4: the pairing LOG line");
        }
        {
            FakeShotz c; c.connect(rig.port());
            c.send(FakeShotz::hello("wrongtok", wire::tokenId(uwire::normalizeToken("7K3Q-9XWM-2PDA-H4TN-ZB8R")), true, true));
            const auto e = c.next();
            check(e["code"].toString() == "auth" && static_cast<bool>(e["fatal"]) && ! static_cast<bool>(e["retry"]) && c.eof(2000), "4: a wrong token: auth, retry false");
        }
        {
            FakeShotz c; c.connect(rig.port());
            auto h = FakeShotz::hello("wrongproof", wire::tokenId(uwire::normalizeToken(kToken)), true, true);
            c.send(h);
            check(c.next()["code"].toString() == "auth-challenge", "4: the challenge");
            c.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 1 }, { "t0", 1.0 } }));   // ignored between the challenge and the proof
            h.getDynamicObject()->setProperty("proof", wire::clientProof(uwire::normalizeToken(kToken), "wrongproof", kClientNonce, kNonce));
            h.getDynamicObject()->setProperty("t0", 1.0);
            c.send(h);
            const auto e = c.next();
            check(e["code"].toString() == "auth" && static_cast<bool>(e["fatal"]) && c.eof(2000), "4: a wrong proof (the nonces swapped): auth - the time ping before it was no strike");
        }
        {
            FakeShotz c; c.connect(rig.port());
            auto h = FakeShotz::hello("version2", wire::tokenId(uwire::normalizeToken(kToken)), true, true);
            c.send(h);
            const auto ch = c.next();
            h.getDynamicObject()->setProperty("proof", wire::clientProof(uwire::normalizeToken(kToken), "version2", ch["nonce"].toString(), kClientNonce));
            h.getDynamicObject()->setProperty("v", 2);
            c.send(h);
            check(c.next()["code"].toString() == "version", "4: a good proof with v 2: version");
        }
        {
            FakeShotz c; c.connect(rig.port());
            c.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 1 } }));
            check(c.next()["code"].toString() == "auth" && c.eof(2000), "4: a first line that is not a hello: auth");
        }
        // lockouts: on loopback per clientId; a stale token retried counts once
        {
            const auto wrongId = wire::tokenId(uwire::normalizeToken("7K3Q-9XWM-2PDA-H4TN-ZB8R"));
            for (int i = 0; i < 6; ++i) { FakeShotz c; c.connect(rig.port()); c.send(FakeShotz::hello("stale", wrongId, true, true)); c.next(); }
            { FakeShotz c; c.connect(rig.port()); check(T(c.pair(kToken, "stale")) == "welcome", "4: a stale token retried 6 times counts once: no lockout"); }
            for (int i = 0; i < 5; ++i) { FakeShotz c; c.connect(rig.port()); c.send(FakeShotz::hello("guesser", "0000000" + String(i), true, true)); c.next(); }
            { FakeShotz c; c.connect(rig.port()); const auto e = c.pair(kToken, "guesser"); check(e["code"].toString() == "auth-wait" && static_cast<int>(e["retryAfterSec"]) > 0, "4: 5 distinct wrong tokens: auth-wait, even with the right token"); }
            { FakeShotz c; c.connect(rig.port()); check(T(c.pair(kToken, "neighbour")) == "welcome", "4: on loopback another clientId is not locked out"); }
            check(hasEvent(rig.server, U("127.0.0.1 sent 5 wrong tokens in a minute \xe2\x80\x94 ignored for 60 s")), "4: the lockout LOG line");
            rig.server.clearLockouts();
            { FakeShotz c; c.connect(rig.port()); check(T(c.pair(kToken, "guesser")) == "welcome", "4: CLEAR LOCKOUTS lifts it"); }
        }
    }
    {
        // the 5th paired connection is busy; a 5th pairing with a paired clientId replaces it
        Rig rig;
        rig.start();
        std::vector<std::unique_ptr<FakeShotz>> cs;
        for (int i = 0; i < 4; ++i) { cs.push_back(std::make_unique<FakeShotz>()); cs.back()->connect(rig.port()); cs.back()->pair(kToken, "c" + String(i)); cs.back()->intro(); }
        FakeShotz fifth; fifth.connect(rig.port());
        const auto busy = fifth.pair(kToken, "c4");
        check(busy["code"].toString() == "busy" && static_cast<bool>(busy["fatal"]) && busy["message"].toString() == "StruKture already has 4 SHOTZ connected", "4: the 5th: busy");
        FakeShotz again; again.connect(rig.port());
        check(T(again.pair(kToken, "c2")) == "welcome", "4: a 5th pairing with a paired clientId is never busy");
        check(cs[2]->until("bye")["reason"].toString() == "replaced" && cs[2]->eof(2000), "4: the old one gets bye replaced and is closed");
        waitFor([&] { return rig.server.status(0)["connections"].getArray()->size() == 4; }, 2000);
        check(rig.server.status(0)["connections"].getArray()->size() == 4, "4: still 4 paired");
    }
    {
        // the deadlines (on the real clock) and the subnet rule (through peerRule), the pending caps
        Rig rig(false);
        rig.server.limits.firstHelloSec = 0.3; rig.server.limits.proofSec = 0.3; rig.server.limits.preAuthSec = 0.6;
        rig.start();
        {
            FakeShotz c; c.connect(rig.port());
            const auto e = c.next(2000);
            check(e["code"].toString() == "auth-timeout" && static_cast<bool>(e["fatal"]) && c.eof(2000), "4: no hello in time: auth-timeout");
        }
        {
            FakeShotz a, b, c3;
            a.connect(rig.port()); b.connect(rig.port());
            juce::Thread::sleep(30);
            c3.connect(rig.port());
            check(a.eof(1000), "4: a third pending connection from one address closes the oldest");
        }
        rig.server.peerRule = [](const String&, const String&, bool allowRouted) { return allowRouted; };
        {
            FakeShotz c; c.connect(rig.port());
            const auto e = c.next();
            check(e["code"].toString() == "auth-network" && static_cast<bool>(e["fatal"]) && e["message"].toString().contains("Allow routed computers"), "4: off the subnet: auth-network");
        }
    }

    // 5. time replies: the stamps, at most 50 a second (the 51st dropped unanswered, no bad line)
    {
        Rig rig;
        rig.start();
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "pinger");
        c.intro();
        c.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 17 }, { "t0", 5123.456789 } }));
        const auto r = c.until("time");
        check(static_cast<int>(r["id"]) == 17 && std::abs(static_cast<double>(r["t0"]) - 5123.456789) < 1e-9 && std::abs(static_cast<double>(r["rxMono"]) - 91200.0) < 1e-6
              && std::abs(static_cast<double>(r["txMono"]) - 91200.0) < 1e-6 && isNum(r["rxWall"]) && isNum(r["txWall"]), "5: a time reply with its four stamps");
        std::string burst;
        for (int i = 0; i < 60; ++i) burst += toJson(obj({ { "v", 1 }, { "type", "time" }, { "id", 100 + i }, { "t0", 1.0 } })) + "\n";
        c.sendRaw(burst);
        int replies = 0, errors = 0;
        for (const auto& m : c.drain(600)) { if (T(m) == "time") ++replies; if (T(m) == "error") ++errors; }
        check(replies == 49 && errors == 0, "5: 50 replies a second in all - the 51st and on dropped, no error (" + String(replies) + " more)");
    }

    // 6. the transport on an injected clock
    {
        Rig rig;
        rig.start();
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "follower");
        const auto in = c.intro();
        check(T(in[3]) == "transport" && in[3]["song"].isVoid() && in[3]["state"].toString() == "paused" && in[3]["lagMs"].isVoid()
              && isNum(in[3]["pushAgeMs"]) && static_cast<double>(in[3]["pushAgeMs"]) == 0.0, "6: before any push: paused, no song, lagMs null, pushAgeMs 0"); 
        rig.setTransport(10.0, false);
        const auto seek = c.change();
        check(seek["reason"].toString() == "seek" && seek["state"].toString() == "paused" && std::abs(static_cast<double>(seek["positionSec"]) - 10.0) < 1e-9
              && std::abs(static_cast<double>(seek["lagMs"]) - 2.0) < 1e-6 && seek["song"]["sha256"].toString() == kSha && static_cast<int>(seek["song"]["setIndex"]) == 1,
              "6: the first push: paused at 10 s, lagMs 2, the song's sha256 and setIndex");
        check(std::abs(static_cast<double>(seek["monoSec"]) - static_cast<double>(seek["sentMono"])) < 1e-9, "6: paused: monoSec = sentMono");
        const std::vector<std::string> tk { "v", "type", "seq", "sentMono", "monoSec", "wallSec", "positionSec", "playing", "state", "rate", "rateV", "durationSec",
                                            "loop", "song", "incoming", "role", "epoch", "claimsTerm", "lagMs", "pushAgeMs", "reason" };
        check(keysOf(c.raw.back()) == tk, "6: the transport's field order");
        check(std::regex_search(c.raw.back(), std::regex("\"sentMono\":91200\\.000000,\"monoSec\":91200\\.000000,\"wallSec\":1792500000\\.000000,\"positionSec\":10\\.000000000,")),
              "6: fixed notation: 6 decimals for times, 9 for positions");
        check(c.raw.back().find("\"rate\":1,") != std::string::npos && c.raw.back().find("\"durationSec\":214.360000") != std::string::npos, "6: rate trimmed, durationSec 6 decimals");
        // 20 Hz paused too
        int ticks = 0;
        for (int i = 0; i < 10; ++i) { rig.advance(0.05); const auto m = c.next(); if (T(m) == "transport" && m["reason"].toString() == "tick") ++ticks; }
        check(ticks == 10, "6: 20 Hz while paused (" + String(ticks) + " ticks in 10 steps of 50 ms)");
        // a play: monoSec ahead by holdSec; held until then
        rig.setTransport(10.0, true, { { "holdSec", 0.042 } });
        const auto play = c.change();
        check(play["reason"].toString() == "play" && play["state"].toString() == "playing" && static_cast<bool>(play["playing"])
              && std::abs(static_cast<double>(play["monoSec"]) - (static_cast<double>(play["sentMono"]) + 0.040)) < 1e-6
              && std::abs(static_cast<double>(play["positionSec"]) - 10.0) < 1e-9, "6: a play: monoSec ahead by holdSec (back-dated 2 ms), positionSec the target");
        // each change its own line: a pause and a play pushed before the pump wakes are two lines, in order
        rig.setTransport(12.0, false);
        rig.setTransport(12.0, true);
        const auto l1 = c.change(), l2 = c.change();
        check(l1["reason"].toString() == "pause" && l1["state"].toString() == "paused" && l2["reason"].toString() == "play" && l2["state"].toString() == "playing"
              && static_cast<int>(l2["seq"]) > static_cast<int>(l1["seq"]), "6: a pause and a play before the pump wakes: two lines, in order, seq rising");
        // ticks while playing: seq strictly rising on the connection, ticks never before a change
        juce::int64 lastSeq = static_cast<juce::int64>(l2["seq"]);
        bool rising = true;
        for (int i = 0; i < 6; ++i) {
            rig.advance(0.05);
            if (i == 3) rig.setTransport(12.0 + 0.2, true, { { "positionSec", 30.0 } });   // a seek while playing
            for (const auto& m : c.drain(80)) {
                if (! m.hasProperty("seq")) continue;
                if (static_cast<juce::int64>(m["seq"]) <= lastSeq) rising = false;
                lastSeq = static_cast<juce::int64>(m["seq"]);
            }
        }
        check(rising, "6: seq rises strictly through ticks and changes");
        // pushSeq: a repeat is dropped
        auto repeat = rig.push(50.0, false);
        repeat.getDynamicObject()->setProperty("pushSeq", rig.pushSeq - 1);
        rig.server.setTransport(repeat);
        rig.server.pumpNow();
        check(static_cast<int>(rig.server.status(0)["transport"]["pushesDropped"]) == 1 && static_cast<bool>(rig.server.status(0)["transport"]["playing"]), "6: a pushSeq repeat is dropped");
        // lagMs null without pageMonoSec, and with one out of range
        rig.setTransport(40.0, false, { { "pageMonoSec", var() } });
        const auto noLag = c.change();
        check(noLag["reason"].toString() == "pause" && noLag["lagMs"].isVoid(), "6: no pageMonoSec: lagMs null");
        rig.setTransport(41.0, false, { { "pageMonoSec", rig.mono.load() - 3.0 } });
        check(c.change()["lagMs"].isVoid(), "6: a pageMonoSec 3 s back is out of range: lagMs null");
        rig.advance(0.12);
        const auto aged = c.until("transport");
        check(std::abs(static_cast<double>(aged["pushAgeMs"]) - 120.0) < 1.0, "6: pushAgeMs (" + aged["pushAgeMs"].toString() + ")");
        // a show queued behind a pause line
        rig.setTransport(41.0, true);
        c.change();
        rig.server.pumpNow();
        rig.server.setShow(obj({ { "name", "Tour 26" }, { "path", "D:/Shows/Tour 26.struk" }, { "dirty", true }, { "songs", juce::Array<var>() } }));
        rig.setTransport(41.0, false);
        const auto first = c.change(), second = c.change();
        check(T(first) == "transport" && first["reason"].toString() == "pause" && T(second) == "show" && static_cast<int>(second["rev"]) == 2 && static_cast<bool>(second["dirty"]),
              "6: a show made before a pause still goes after it (rev 2)");
        // loading with incoming.failed, then the next switch
        rig.setTransport(41.0, false, { { "switching", true }, { "incoming", obj({ { "id", "song_b" }, { "name", "Song B" }, { "sha256", kShaB }, { "failed", false } }) } });
        const auto loading = c.change();
        check(loading["reason"].toString() == "song" && loading["state"].toString() == "loading" && loading["incoming"]["id"].toString() == "song_b"
              && ! static_cast<bool>(loading["incoming"]["failed"]) && loading["song"]["id"].toString() == "song_3f9c1a2b4d5e", "6: a switch: loading, the previous song held, incoming named");
        rig.setTransport(41.0, false, { { "switching", true }, { "incoming", obj({ { "id", "song_b" }, { "name", "Song B" }, { "sha256", kShaB }, { "failed", true } }) } });
        const auto failed = c.change();
        check(failed["state"].toString() == "loading" && static_cast<bool>(failed["incoming"]["failed"]) && failed["reason"].toString() == "song", "6: a switch whose song never loads: loading with incoming.failed");
        rig.setTransport(0.0, false, { { "song", obj({ { "id", "song_b" }, { "name", "Song B" }, { "sha256", kShaB }, { "setIndex", 2 } }) } });
        const auto taken = c.change();
        check(taken["state"].toString() == "paused" && taken["incoming"].isVoid() && taken["song"]["id"].toString() == "song_b" && static_cast<double>(taken["positionSec"]) == 0.0,
              "6: the next song in the engine: at 0 s, incoming null");
        // stale after 1.5 s while playing
        rig.setTransport(0.0, true);
        c.change();
        rig.advance(1.0);
        rig.advance(0.6);
        const auto stale = c.change();
        check(stale["reason"].toString() == "stale" && stale["state"].toString() == "stale" && ! static_cast<bool>(stale["playing"])
              && std::abs(static_cast<double>(stale["positionSec"]) - 1.6) < 0.01, "6: stale after 1.5 s without a push, held where it got to");
        check(hasEvent(rig.server, U("StruKture's interface stopped answering for 1.5 s while playing \xe2\x80\x94 SHOTZ holds at")), "6: the stale LOG line");
        rig.setTransport(1.7, true);
        const auto back = c.change();
        check(back["reason"].toString() == "play" && back["state"].toString() == "playing", "6: the interface answers again: play");
        // a loop wrap the page pushes: one playing line at a, monoSec ahead - never paused
        rig.setTransport(20.0, true, { { "loopEnabled", true }, { "loopStartSec", 10.0 }, { "loopEndSec", 20.0 } });
        c.change();
        rig.setTransport(10.0, true, { { "loopEnabled", true }, { "loopStartSec", 10.0 }, { "loopEndSec", 20.0 }, { "holdSec", 0.042 } });
        const auto wrap = c.change();
        check(wrap["state"].toString() == "playing" && std::abs(static_cast<double>(wrap["positionSec"]) - 10.0) < 1e-9
              && static_cast<double>(wrap["monoSec"]) > static_cast<double>(wrap["sentMono"]) && wrap["loop"]["a"].isDouble(), "6: a loop wrap: one playing line at a, monoSec ahead");
        // a TEMPO step: a playing line at the new rate
        rig.setTransport(10.5, true, { { "loopEnabled", true }, { "loopStartSec", 10.0 }, { "loopEndSec", 20.0 }, { "rate", 1.02 }, { "rateV", 102 }, { "positionSec", static_cast<double>(wrap["positionSec"]) } });
        const auto tempo = c.change();
        check(tempo["state"].toString() == "playing" && std::abs(static_cast<double>(tempo["rate"]) - 1.02) < 1e-9 && static_cast<double>(tempo["rateV"]) == 102.0, "6: a TEMPO step: the exact rate");
        // a new feedId starts its pushSeq over (the page reloaded)
        rig.pushSeq = 0;
        rig.setTransport(5.0, false, { { "feedId", "feed-2" } });
        check(c.change()["reason"].toString() == "pause", "6: a new feedId: pushSeq 1 is taken");
    }


    // 7. the role rule, in the orders BACKUP produces (the test links no BackupPeer)
    {
        // boot: the two seeds - role boot, the stored epoch, mirror
        Rig rig;
        check(rig.server.seed("off", 0, true, false), "7 boot: the first seed (BACKUP on: the gate is built held)");
        check(rig.server.seed("boot", 6, true, true, "MAIN"), "7 boot: the second seed, no role change since");
        rig.start();
        rig.setTransport(10.0, false);
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "boot");
        const auto in = c.intro();
        check(in[0]["role"].toString() == "boot" && static_cast<int>(in[0]["epoch"]) == 6 && static_cast<bool>(in[0]["held"]) && in[0]["serves"].toString() == "mirror"
              && in[0]["cause"].toString() == "start" && static_cast<bool>(in[0]["claimsTerm"]) && in[0]["designation"].toString() == "MAIN", "7 boot: role boot, epoch 6, held, mirror, cause start");
        check(T(in[3]) == "mirror" && in[3]["role"].toString() == "boot" && static_cast<int>(in[3]["epoch"]) == 6, "7 boot: the first playhead line is a mirror");
        const std::vector<std::string> mk { "v", "type", "seq", "sentMono", "monoSec", "positionSec", "playing", "song", "role", "epoch" };
        check(keysOf(c.raw.back()) == mk, "7: the mirror's field order");
        int transports = 0, mirrors = 0;
        for (int i = 0; i < 25; ++i) { rig.advance(0.05); for (const auto& m : c.drain(20)) { if (T(m) == "transport") ++transports; if (T(m) == "mirror") ++mirrors; } }
        check(transports == 0 && mirrors >= 1, "7 boot: held, no transport at all; a mirror once a second (" + String(mirrors) + ")");
        rig.setTransport(20.0, false);
        check(T(c.change(2000, { "mirror" })) == "mirror", "7 boot: a change while held is a mirror at once");
        // the boot decision: release (gate first: a gate role line, still mirror), then the role change live -> transport
        rig.server.setGateHeld(false);
        const auto gate = c.change(2000, { "mirror" });
        check(T(gate) == "role" && gate["cause"].toString() == "gate" && ! static_cast<bool>(gate["held"]) && gate["role"].toString() == "boot" && gate["serves"].toString() == "mirror",
              "7 release: the gate first - a role line cause gate, still mirror (role boot)");
        check(T(c.change(2000, { "mirror" })) == "mirror", "7 release: then a mirror");
        auto live = rig.role("live", 7, "quiet");
        rig.server.setBackupState(live);
        const auto r2 = c.change(2000, { "mirror" });
        const auto t2 = c.change(2000, { "mirror" });
        check(T(r2) == "role" && r2["role"].toString() == "live" && r2["from"].toString() == "boot" && static_cast<int>(r2["epoch"]) == 7 && r2["serves"].toString() == "transport"
              && static_cast<bool>(r2["claimsTerm"]), "7 release: role live, epoch 7, serves transport");
        check(T(t2) == "transport" && t2["reason"].toString() == "role" && t2["role"].toString() == "live" && static_cast<int>(t2["epoch"]) == 7, "7 release: then a transport, reason role");
        // a hold: the role line, a mirror, never a transport after it
        rig.setTransport(20.0, true);
        c.change();
        rig.server.setGateHeld(true);
        const auto hold = c.change(2000, { "mirror" });
        check(T(hold) == "role" && hold["cause"].toString() == "gate" && static_cast<bool>(hold["held"]) && hold["serves"].toString() == "mirror" && hold["role"].toString() == "live",
              "7 hold: a role line, cause gate, held, mirror");
        bool transportAfter = false;
        for (int i = 0; i < 10; ++i) { rig.advance(0.05); rig.setTransport(20.0 + i * 0.05, true); for (const auto& m : c.drain(20)) if (T(m) == "transport") transportAfter = true; }
        check(! transportAfter, "7 hold: no transport after the hold's role line");
        // the planned hand-over seen from Y (LIVE -> STANDBY): gate first, then the role change
        auto standby = rig.role("standby", 7, "handover");
        standby.peerHost = "FOH-B"; standby.peerDesignation = "BACKUP";
        rig.server.setBackupState(standby);
        const auto r3 = c.change(2000);
        check(T(r3) == "role" && r3["role"].toString() == "standby" && r3["from"].toString() == "live" && r3["cause"].toString() == "handover" && r3["peer"]["host"].toString() == "FOH-B"
              && r3["peer"]["designation"].toString() == "BACKUP", "7 hand-over (Y): role standby, cause handover, the peer named");
        const std::vector<std::string> rk { "v", "type", "role", "from", "epoch", "claimsTerm", "held", "serves", "cause", "atMono", "designation", "peer", "fireFloor" };
        check(keysOf(c.raw.back()) == rk, "7: the role line's field order");
        // ... and from X (STANDBY -> LIVE): gate release, a gate line, then live at e+1 with its fire floor
        rig.server.setGateHeld(false);
        const auto xg = c.change(2000);
        check(T(xg) == "role" && xg["cause"].toString() == "gate" && xg["serves"].toString() == "mirror" && ! static_cast<bool>(xg["held"]), "7 hand-over (X): released, still mirror until the role change");
        auto x = rig.role("live", 8, "handover", "BACKUP");
        x.fireFloorSong = "song_3f9c1a2b4d5e"; x.fireFloorSec = 63.2; x.peerHost = "FOH-A"; x.peerDesignation = "MAIN";
        rig.server.setBackupState(x);
        const auto xr = c.change(2000), xt = c.change(2000);
        check(T(xr) == "role" && xr["serves"].toString() == "transport" && static_cast<int>(xr["epoch"]) == 8 && xr["fireFloor"]["songId"].toString() == "song_3f9c1a2b4d5e"
              && std::abs(static_cast<double>(xr["fireFloor"]["sec"]) - 63.2) < 1e-9 && xr["designation"].toString() == "BACKUP", "7 hand-over (X): live at 8 with the fire floor");
        check(T(xt) == "transport" && xt["reason"].toString() == "role" && static_cast<int>(xt["epoch"]) == 8, "7 hand-over (X): a transport reason role");
        // gate notifications that leave held as it was: nothing
        rig.server.setGateHeld(false);
        rig.server.pumpNow();
        bool roleLine = false;
        for (const auto& m : c.drain(100)) if (T(m) == "role") roleLine = true;
        check(! roleLine, "7: a gate notification that leaves held as it was sends no role line");
    }
    {
        // a role change before the second seed wins
        Rig rig;
        rig.server.seed("off", 0, true, false);
        rig.server.setBackupState(rig.role("live", 9, "quiet"));
        rig.server.setGateHeld(false);
        check(! rig.server.seed("boot", 6, true, true), "7: the second seed after a role change is not applied");
        rig.start();
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "x");
        const auto in = c.intro();
        check(in[0]["role"].toString() == "live" && static_cast<int>(in[0]["epoch"]) == 9 && T(in[3]) == "transport", "7: the role change won: live at 9, transport");
        check(! rig.server.seed("live", 3, false, false) && ! rig.server.seed("listen", 3, false, false), "7: a seed is never live, nor listen");
    }
    {
        // a switch-on LIVE: claimsTerm false, cleared by the next role change
        Rig rig;
        rig.server.seed("off", 0, false, false);
        rig.start();
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "x");
        c.intro();
        rig.server.setBackupState(rig.role("live", 7, "enable"));
        const auto r = c.change(), t = c.change();
        check(T(r) == "role" && r["role"].toString() == "live" && ! static_cast<bool>(r["claimsTerm"]) && r["cause"].toString() == "enable" && T(t) == "transport"
              && ! static_cast<bool>(t["claimsTerm"]), "7 switch-on LIVE: claimsTerm false on the role and the transport");
        check(hasEvent(rig.server, "LIVE by a switch-on (epoch 7, no term claimed)"), "7 switch-on LIVE: the LOG line");
        rig.server.setGateHeld(true);
        c.change();
        rig.server.setBackupState(rig.role("standby", 8, "enable"));
        const auto r2 = c.change();
        check(T(r2) == "role" && r2["role"].toString() == "standby" && static_cast<bool>(r2["claimsTerm"]), "7 switch-on LIVE: the next role change clears it");
        // BACKUP off: gate release, gate off with held unchanged, role off with the known epoch -> off, 0, transport
        rig.server.setGateHeld(false);
        rig.server.setGateHeld(false);
        BackupState off = rig.role("off", 8, "off");
        off.peerHost = "FOH-B";
        rig.server.setBackupState(off);
        std::vector<var> got;
        for (const auto& m : c.drain(300)) if (T(m) == "role" || (T(m) == "transport" && m["reason"].toString() != "tick")) got.push_back(m);
        check(got.size() == 3 && T(got[0]) == "role" && got[0]["cause"].toString() == "gate" && T(got[1]) == "role" && got[1]["role"].toString() == "off"
              && static_cast<int>(got[1]["epoch"]) == 0 && static_cast<bool>(got[1]["claimsTerm"]) && got[1]["designation"].isVoid() && got[1]["peer"].isVoid()
              && ! static_cast<bool>(got[1]["held"]) && got[1]["serves"].toString() == "transport" && T(got[2]) == "transport" && got[2]["role"].toString() == "off",
              "7 BACKUP off: one gate line, then role off, epoch 0, claimsTerm, no designation or peer, transport (" + String(static_cast<int>(got.size())) + " lines)");
    }
    {
        // a first switch-on (listen): no call at all -> role off and transport go on; a listen is never reported
        Rig rig;
        rig.start();
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "x");
        c.intro();
        rig.server.setBackupState(rig.role("listen", 0, "enable"));
        rig.advance(0.05);
        const auto t = c.until("transport");
        check(t["role"].toString() == "off" && rig.server.status(0)["role"]["role"].toString() == "off", "7 listen: never reported, role off and transport go on");
        // a non-first switch-on with no recent output: the gate holds, then role boot (cause enable)
        rig.server.setGateHeld(true);
        rig.server.setBackupState(rig.role("boot", 6, "enable"));
        const auto g = c.change(), b = c.change();
        check(T(g) == "role" && g["cause"].toString() == "gate" && T(b) == "role" && b["role"].toString() == "boot" && b["cause"].toString() == "enable" && b["serves"].toString() == "mirror",
              "7 switch-on, no recent output: gate hold, then role boot cause enable");
        // a stop on a held computer: no last transport, only the bye
        rig.server.stop("stopped");
        bool anyTransport = false;
        String bye;
        for (const auto& m : c.drain(500)) { if (T(m) == "transport") anyTransport = true; if (T(m) == "bye") bye = m["reason"].toString(); }
        check(! anyTransport && bye == "stopped", "7: a held computer that stops sends bye only, never a last transport");
    }

    {
        // a release while a big show fills the socket: the mirror still waiting goes, never after the role line (review 1)
        Rig rig;
        rig.server.seed("off", 0, true, false);
        rig.server.seed("boot", 6, true, true, "MAIN");
        rig.start();
        FakeShotz c; c.connect(rig.port(), 4096);
        c.pair(kToken, "slowish");
        c.intro();
        juce::Array<var> songs;
        for (int i = 0; i < 1500; ++i) songs.add(obj({ { "id", "song_" + String(i) }, { "name", String::repeatedString("n", 100) } }));
        rig.server.setShow(obj({ { "name", "Big" }, { "songs", var(songs) } }));
        rig.server.pumpNow();                                  // the show fills the socket
        rig.setTransport(5.0, false);
        rig.server.pumpNow();                                  // a mirror waits in its slot behind it
        rig.server.setGateHeld(false);
        rig.server.setBackupState(rig.role("live", 7, "quiet"));
        rig.server.pumpNow();
        std::vector<var> got;
        for (const auto& m : c.drain(2500)) got.push_back(m);
        int releasedAt = -1;
        bool mirrorAfter = false, rising = true;
        juce::int64 last = -1;
        for (int i = 0; i < static_cast<int>(got.size()); ++i) {
            const auto& m = got[static_cast<size_t>(i)];
            if (T(m) == "role" && m["serves"].toString() == "transport") releasedAt = i;
            if (releasedAt >= 0 && T(m) == "mirror") mirrorAfter = true;
            if (T(m) == "transport" || T(m) == "mirror") { const auto seq = static_cast<juce::int64>(m["seq"]); if (seq <= last) rising = false; last = seq; }
        }
        check(releasedAt >= 0 && ! mirrorAfter && rising, "7: a release under back-pressure: no mirror after the role line that serves transport, seq rising");
    }
    {
        // a show over 256 KiB is refused whether or not the bridge runs (review 9)
        ShotzBridgeServer s2;
        juce::Array<var> songs;
        for (int i = 0; i < 3000; ++i) songs.add(obj({ { "id", "song_" + String(i) }, { "name", String::repeatedString("n", 100) } }));
        const auto r = s2.setShow(obj({ { "name", "Huge" }, { "songs", var(songs) } }));
        check(! static_cast<bool>(r["ok"]) && r["error"].toString() == "too-big", "6: a show over 256 KiB is refused while the bridge is off too");
    }

    // 8. the feeder (protocol 6)
    {
        Rig rig;
        rig.start();
        FakeShotz fake1, realA, realB;
        fake1.connect(rig.port());
        check(static_cast<bool>(fake1.pair(kToken, "fake-1", true, true)["feeder"]), "8: a fake that asks first feeds while no real client asked");
        fake1.intro();
        realA.connect(rig.port());
        check(static_cast<bool>(realA.pair(kToken, "real-a", false, true)["feeder"]), "8: a real client that asks takes the feed from the fake");
        realA.intro();
        const auto displaced = fake1.until("feed");
        check(! static_cast<bool>(displaced["feeder"]) && displaced["reason"].toString() == "displaced" && displaced["by"].toString() == "HOST-REAL-A", "8: the fake is told: displaced, by the real host");
        realB.connect(rig.port());
        check(! static_cast<bool>(realB.pair(kToken, "real-b", false, true)["feeder"]), "8: a second real client watches");
        realB.intro();
        // only the feeder's entries reach onStatus, in order; a bad entry dropped and counted
        realA.status(1, { entry({ "/shotz/status/program", 3, 16 }), entry({ "/shotz/status/cam/3", 1 }), entry({ "/nope", 1 }) });
        realA.status(2, { entry({ "/shotz/status/cut", 4, 1, "12", 12.5, 4242 }) });
        realA.status(2, { entry({ "/shotz/status/cut", 5, 2, "13", 13.5, 4242 }) });   // seq not above the last: dropped
        realB.status(1, { entry({ "/shotz/status/program", 9, 16 }) });
        realB.status(2, { entry({ "/shotz/status/program", 9, 16 }) });
        waitFor([&] { return rig.deliveredCount() >= 3; }, 2000);
        juce::Thread::sleep(100);
        const auto d = rig.deliveredCopy();
        check(d.size() == 3 && d[0].address == "/shotz/status/program" && d[1].address == "/shotz/status/cam/3" && d[2].address == "/shotz/status/cut"
              && static_cast<int>(d[2].args[0]) == 4, "8: only the feeder's entries, in order (" + String(static_cast<int>(d.size())) + ")");
        const auto nf = realB.until("error");
        check(nf["code"].toString() == "not-feeder" && ! static_cast<bool>(nf["fatal"]) && nf["feeder"].toString() == "HOST-REAL-A", "8: not-feeder, naming the feeder");
        bool second = false;
        for (const auto& m : realB.drain(200)) if (T(m) == "error" && m["code"].toString() == "not-feeder") second = true;
        check(! second, "8: not-feeder once per connection");
        const auto si = rig.server.status(0)["statusIn"];
        check(static_cast<int>(si["lines"]) == 2 && static_cast<int>(si["msgs"]) == 3 && static_cast<int>(si["bad"]) == 1 && static_cast<int>(si["notFeeder"]) == 2,
              "8: counted: 2 lines, 3 messages, 1 bad, 2 not from the feeder");
        // takeFeed on a rising edge; a fake's takeFeed never takes it from a real client
        realB.heartbeat({ { "takeFeed", true } });
        const auto took = realB.until("feed"), taken = realA.until("feed");
        check(static_cast<bool>(took["feeder"]) && took["reason"].toString() == "took" && ! static_cast<bool>(taken["feeder"]) && taken["reason"].toString() == "taken"
              && taken["by"].toString() == "HOST-REAL-B", "8: TAKE FEED: took to B, taken (by B) to A");
        realB.heartbeat({ { "takeFeed", true } });
        realA.heartbeat({ { "takeFeed", false } });
        juce::Thread::sleep(150);
        check(rig.server.status(0)["feeder"]["host"].toString() == "HOST-REAL-B", "8: a flag left on does nothing more");
        fake1.heartbeat({ { "takeFeed", true } });
        juce::Thread::sleep(150);
        check(rig.server.status(0)["feeder"]["host"].toString() == "HOST-REAL-B" && hasEvent(rig.server, "asked for the feed: a real SHOTZ feeds the SHOTZ plugin, so it keeps it"),
              "8: a fake's takeFeed against a real feeder is ignored, with its LOG line");
        // promotion: the feeder leaves -> the oldest real connection that asked
        realB.close();
        const auto promoted = realA.until("feed", 3000);
        check(static_cast<bool>(promoted["feeder"]) && promoted["reason"].toString() == "promoted" && promoted["by"].isVoid(), "8: the feeder left: the oldest real one that asked is promoted");
        // reclaim: B back within 20 s takes it back; reclaimed to both
        FakeShotz realB2; realB2.connect(rig.port());
        const auto w = realB2.pair(kToken, "real-b", false, true);
        check(static_cast<bool>(w["feeder"]), "8: back within 20 s: welcome.feeder true");
        const auto in = realB2.intro();
        const auto back = realB2.until("feed");
        check(T(in[3]) == "transport" && static_cast<bool>(back["feeder"]) && back["reason"].toString() == "reclaimed", "8: reclaimed to it, after its first four lines");
        const auto lost = realA.until("feed");
        check(! static_cast<bool>(lost["feeder"]) && lost["reason"].toString() == "reclaimed" && lost["by"].toString() == "HOST-REAL-B", "8: reclaimed (by B) to the one promoted meanwhile");
        // a replacing connection inherits the feed, with no feed line to anyone
        FakeShotz realB3; realB3.connect(rig.port());
        check(static_cast<bool>(realB3.pair(kToken, "real-b", false, true)["feeder"]), "8: a replacing connection that asks inherits the feed");
        realB3.intro();
        check(realB2.until("bye")["reason"].toString() == "replaced", "8: the old one: bye replaced");
        bool feedLine = false;
        for (auto* cc : { &realA, &fake1, &realB3 }) for (const auto& m : cc->drain(150)) if (T(m) == "feed") feedLine = true;
        check(! feedLine, "8: no feed line to anyone for an inherited feed");
        // no reclaim after 20 s
        realB3.close();
        realA.until("feed", 3000);
        rig.advance(21.0);
        FakeShotz realB4; realB4.connect(rig.port());
        check(! static_cast<bool>(realB4.pair(kToken, "real-b", false, true)["feeder"]), "8: back after 20 s: no reclaim, it watches");
        realB4.intro();
        // the rate caps: 100 lines a second, 600 entries a second (the injected clock stands still: one second)
        const auto before = rig.deliveredCount();
        std::string burst;
        for (int i = 0; i < 101; ++i) burst += toJson(obj({ { "v", 1 }, { "type", "status" }, { "seq", 100 + i }, { "msgs", arr({ entry({ "/shotz/status/armed", 1 }) }) } })) + "\n";
        realA.sendRaw(burst);
        waitFor([&] { return rig.deliveredCount() >= before + 100; }, 3000);
        juce::Thread::sleep(150);
        check(rig.deliveredCount() == before + 100 && hasEvent(rig.server, "status messages a second"), "8: 100 lines a second, the 101st dropped and said");
        rig.advance(1.0);
        juce::Array<var> sixtyFour;
        for (int i = 0; i < 64; ++i) sixtyFour.add(entry({ "/shotz/status/cam/1", 1 }));
        const auto before2 = rig.deliveredCount();
        std::string many;
        for (int i = 0; i < 10; ++i) many += toJson(obj({ { "v", 1 }, { "type", "status" }, { "seq", 300 + i }, { "msgs", var(sixtyFour) } })) + "\n";
        realA.sendRaw(many);
        waitFor([&] { return rig.deliveredCount() >= before2 + 576; }, 3000);
        juce::Thread::sleep(150);
        check(rig.deliveredCount() == before2 + 576, "8: 600 entries a second: 9 lines of 64 go, the 10th is dropped (" + String(static_cast<int>(rig.deliveredCount() - before2)) + ")");
        // 9. TCP_NODELAY on the accepted sockets
        bool allNoDelay = true;
        for (const auto& cv : *rig.server.status(0)["connections"].getArray()) allNoDelay = allNoDelay && static_cast<bool>(cv["noDelay"]);
        check(allNoDelay && rig.server.status(0)["connections"].getArray()->size() > 0, "9: TCP_NODELAY on every accepted socket");
    }
    {
        // a replacing connection that does not ask leaves the feed: the oldest real one that asked is promoted
        Rig rig;
        rig.start();
        FakeShotz a, b, a2;
        a.connect(rig.port()); a.pair(kToken, "a", false, true); a.intro();
        b.connect(rig.port()); b.pair(kToken, "b", false, true); b.intro();
        a2.connect(rig.port());
        check(! static_cast<bool>(a2.pair(kToken, "a", false, false)["feeder"]), "8: a replacing connection that does not ask does not feed");
        const auto p = b.until("feed");
        check(static_cast<bool>(p["feeder"]) && p["reason"].toString() == "promoted", "8: ... and the oldest real one that asked is promoted");
    }

    // 10. stop / closing / port move / silent / slow
    {
        Rig rig;
        rig.start();
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "x"); c.intro();
        rig.setTransport(5.0, true);
        c.change();
        BridgeConfig cfg; cfg.port = 0; cfg.interfaceAddress = "127.0.0.1";
        String err;
        rig.server.start(cfg, err);                         // a port move: restarting
        const auto t = c.until("transport"), b = c.until("bye");
        check(t["reason"].toString() == "stopping" && b["reason"].toString() == "restarting" && b["message"].toString() == "the SHOTZ BRIDGE moved to another port or network",
              "10: a port move: a last transport (stopping), then bye restarting");
        FakeShotz d; d.connect(rig.port());
        d.pair(kToken, "y"); d.intro();
        rig.server.stop("closing");
        const auto t2 = d.until("transport"), b2 = d.until("bye");
        check(t2["reason"].toString() == "stopping" && b2["reason"].toString() == "closing" && d.eof(2000), "10: closing: stopping, bye closing");
        check(hasEvent(rig.server, U("SHOTZ BRIDGE off \xe2\x80\x94 1 SHOTZ was told and let go")), "10: the off LOG line");
    }
    {
        Rig rig;
        rig.start();
        FakeShotz c; c.connect(rig.port());
        c.pair(kToken, "quiet"); c.intro();
        rig.advance(21.0);
        const auto b = c.until("bye", 3000);
        check(b["reason"].toString() == "silent" && c.eof(2000), "10: nothing heard for 20 s: bye silent");
        check(waitFor([&] { return hasEvent(rig.server, "left (nothing heard for 20 s)"); }, 2000), "10: the LOG says it left");
    }
    {
        Rig rig;
        rig.server.limits.maxQueuedBytes = 32u << 10;
        rig.start();
        FakeShotz c; c.connect(rig.port(), 4096);
        c.pair(kToken, "slow"); c.intro();
        // a reader that stops reading: change lines pile up (every one its own line)
        for (int i = 0; i < 3000 && rig.server.status(0)["connections"].getArray()->size() > 0; ++i) {
            rig.setTransport(5.0 + i * 0.1, (i & 1) != 0);
            if (i % 50 == 0) rig.server.pumpNow();
        }
        bool sawSlow = false;
        for (const auto& m : c.drain(3000)) if (T(m) == "bye" && m["reason"].toString() == "slow") sawSlow = true;
        check(sawSlow && c.closedSeen, "10: over the queue limit: a reader that reads again within a second gets bye slow, then the close");
        check(waitFor([&] { return hasEvent(rig.server, "left (read too slowly)"); }, 3000), "10: the LOG says it read too slowly");
    }

    // 11. the golden sessions
    runGolden();

    // 12. the Python fake's --check against the real server (the real clock: a page pushing the playhead every 50 ms)
    {
        const juce::File fake(STRUKTURE_SHOTZ_FAKE);
        const auto python = fake.existsAsFile() ? pythonCommand() : String();
        if (! fake.existsAsFile()) std::cout << "12: skipped: no fake client\n";
        else if (python.isEmpty()) std::cout << "12: skipped: no Python on the PATH\n";
        else {
            Rig rig(false);
            rig.start();
            const auto pushAt = [&](double pos, bool playing) {
                auto p = rig.push(pos, playing);
                p.getDynamicObject()->setProperty("pageMonoSec", rig.server.clockNow() - 0.001);
                rig.server.setTransport(p);
            };
            pushAt(12.0, false);
            juce::ChildProcess p;
            const juce::StringArray cmd { python, "-B", fake.getFullPathName(), "--host", "127.0.0.1", "--port", String(rig.port()), "--token", kToken,
                                          "--seconds", "4", "--feed", "--check", "--json", "--client-id", "fake-check" };
            String out;
            int code = -1;
            if (p.start(cmd)) {
                std::atomic<bool> done { false };
                std::thread pusher([&] {
                    juce::Thread::sleep(500);
                    const double t0 = rig.server.clockNow();
                    while (! done.load() && rig.server.clockNow() - t0 < 2.5) { pushAt(12.0 + (rig.server.clockNow() - t0), true); juce::Thread::sleep(50); }
                    pushAt(12.0 + (rig.server.clockNow() - t0), false);
                    while (! done.load()) { juce::Thread::sleep(200); pushAt(12.0 + 2.5, false); }
                });
                out = p.readAllProcessOutput();
                p.waitForProcessToFinish(20000);
                code = static_cast<int>(p.getExitCode());
                done = true;
                pusher.join();
            }
            StringArray lines, failedChecks, couldNot;
            lines.addLines(out.trim());
            int passed = 0;
            for (const auto& l : lines) {
                const auto m = juce::JSON::parse(l);
                if (m["event"].toString() == "report") std::cout << "     12: " << m["text"].toString().toStdString() << std::endl;
                if (m["event"].toString() != "check") continue;
                if (m["passed"].isVoid()) couldNot.add(m["check"].toString());
                else if (static_cast<bool>(m["passed"])) ++passed;
                else failedChecks.add(m["check"].toString() + ": " + m["detail"].toString());
            }
            check(code == 0 && failedChecks.isEmpty() && passed >= 10, "12: shotz_bridge_fake.py --check passes against the real server (" + String(passed) + " passed"
                  + (couldNot.isEmpty() ? String() : ", could not run: " + couldNot.joinIntoString("; ")) + (failedChecks.isEmpty() ? String() : ", FAILED: " + failedChecks.joinIntoString("; ")) + ")");
            check(rig.deliveredCount() > 0 && rig.server.status(0)["statusIn"]["lines"].operator int() > 0, "12: the fake fed the SHOTZ plugin (" + String(static_cast<int>(rig.deliveredCount())) + " entries)");
            if (code != 0 || ! failedChecks.isEmpty()) std::cerr << out.toStdString() << "\n";
        }
    }

    std::cout << checks << " checks, " << failures << " failed" << std::endl;
    return failures == 0 ? 0 : 1;
}
