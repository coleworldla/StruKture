// test_unreal_bridge.cpp - the UNREAL BRIDGE [0.41.0]: the token and its HMAC-SHA256 challenge, the transport's clock
// and its feed, lanes in parts, roles, requests and their deadlines, back-pressure, audio, the beacon, stop, and the
// golden sessions (scripts/tests/unreal_bridge_session.jsonl) over loopback - with a Python on the PATH and the fake
// client present, scripts/unreal_bridge_fake.py against the real server. The same server as the BLENDER BRIDGE [0.72.0]:
// its own words, ports and codes, what the plugin asks - and the plugin's own connection (blender/) against it.

#include "UnrealBridgeServer.h"
#include "UnrealBridgeWire.h"
#include "net/FnThread.h"
#include "net/SocketIo.h"

#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <functional>
#include <thread>
#include <iostream>
#include <map>
#include <memory>
#include <regex>
#include <set>
#include <string>
#include <vector>

using strukture::unreal::BridgeConfig;
using strukture::unreal::BridgeProduct;
using strukture::unreal::UnrealBridgeServer;
namespace wire = strukture::unreal::wire;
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
bool isNum(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
int countEvents(UnrealBridgeServer& s, const String& part) {
    int n = 0;
    const auto st = s.status(0);
    if (const auto* e = st["events"].getArray())
        for (const auto& x : *e) if (x["text"].toString().contains(part)) ++n;
    return n;
}
bool hasEvent(UnrealBridgeServer& s, const String& part) { return countEvents(s, part) > 0; }
/** the primary or the watcher with this clientId in a status (void when none) */
var connectionOf(const var& status, const String& clientId) {
    if (status["primary"]["clientId"].toString() == clientId) return status["primary"];
    if (const auto* w = status["watchers"].getArray())
        for (const auto& c : *w) if (c["clientId"].toString() == clientId) return c;
    return {};
}
String roleOf(UnrealBridgeServer& s, const String& clientId) { return connectionOf(s.status(0), clientId)["role"].toString(); }

const String kToken = "TEST-2345-6789-ABCD-EFGH";
const String kNonce = "9f1c2a7e5b3d4c60";
const String kClientNonce = "0a1b2c3d4e5f6071";

// ---- a pretend Unreal -------------------------------------------------------------------------------------------------
struct FakeUnreal {
    std::unique_ptr<juce::StreamingSocket> socket;
    int fd = -1;
    std::string buffer;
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
    /** one line; false on timeout or EOF (closedSeen) */
    bool readLine(std::string& out, int ms) {
        const double until = nowMs() + ms;
        for (;;) {
            const auto nl = buffer.find('\n');
            if (nl != std::string::npos) { out = buffer.substr(0, nl); buffer.erase(0, nl + 1); return true; }
            if (closedSeen) return false;
            const double left = until - nowMs();
            if (left <= 0) return false;
            if ((net::waitIo(fd, false, static_cast<int>(std::max(1.0, std::min(left, 20.0)))) & 1) == 0) continue;
            char buf[65536];
            const long n = net::recvSome(fd, buf, sizeof(buf));
            if (n > 0) buffer.append(buf, static_cast<size_t>(n));
            else if (n == 0 || n == -2) { closedSeen = true; }
        }
    }
    var next(int ms) { std::string l; return readLine(l, ms) ? parse(l) : var(); }
    /** the next line of this type (others skipped) */
    var until(const String& type, int ms) {
        const double end = nowMs() + ms;
        for (;;) {
            const int left = static_cast<int>(end - nowMs());
            if (left <= 0) return {};
            const auto m = next(left);
            if (m.isVoid()) return {};
            if (m["type"].toString() == type) return m;
        }
    }
    /** true when the server closes within ms (lines before it are dropped) */
    bool eof(int ms) {
        const double end = nowMs() + ms;
        std::string l;
        while (nowMs() < end) {
            if (! readLine(l, static_cast<int>(std::max(1.0, end - nowMs())))) return closedSeen;
        }
        return closedSeen;
    }
    std::vector<var> drain(int ms) {
        std::vector<var> out;
        std::string l;
        const double end = nowMs() + ms;
        while (nowMs() < end && readLine(l, static_cast<int>(std::max(1.0, end - nowMs())))) out.push_back(parse(l));
        return out;
    }
    var hello1(const String& clientId, const String& tokenId, std::initializer_list<std::pair<const char*, var>> extra = {}) {
        auto h = obj({ { "v", 1 }, { "type", "hello" }, { "clientId", clientId }, { "tokenId", tokenId }, { "clientNonce", kClientNonce },
                       { "app", "StruKture Link" }, { "plugin", "test" }, { "engine", "5.8.3" }, { "host", "UE-" + clientId.toUpperCase() },
                       { "project", "Golden" }, { "level", "/Game/Maps/Main" } });
        for (const auto& p : extra) h.getDynamicObject()->setProperty(p.first, p.second);
        return h;
    }
    /** the whole handshake; the welcome, or void */
    var pair(const String& token, const String& clientId, const String& role = "primary", bool fake = false,
             std::initializer_list<std::pair<const char*, var>> extra = {}, int version = 1) {
        const auto norm = wire::normalizeToken(token);
        auto h = hello1(clientId, wire::tokenId(norm), extra);
        h.getDynamicObject()->setProperty("role", role);
        h.getDynamicObject()->setProperty("fake", fake);
        h.getDynamicObject()->setProperty("v", version);
        if (! send(h)) return {};
        const auto challenge = next(2000);
        if (challenge["code"].toString() != "auth-challenge") return challenge;
        const String n = challenge["nonce"].toString();
        h.getDynamicObject()->setProperty("proof", wire::clientProof(norm, clientId, n, kClientNonce));
        h.getDynamicObject()->setProperty("t0", 100.0);
        send(h);
        welcome = next(2000);
        return welcome;
    }
    void close() { if (socket != nullptr) socket->close(); fd = -1; }
};

// ---- a server in a temp folder ------------------------------------------------------------------------------------------
int freeUdpPort() {
    juce::DatagramSocket d(false);
    d.bindToPort(0, "127.0.0.1");
    return d.getBoundPort();
}

struct TempDir {
    juce::File dir;
    TempDir() : dir(juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("strukture-unreal-test-" + wire::makeNonce())) { dir.createDirectory(); }
    ~TempDir() { dir.deleteRecursively(); }
};

struct Rig {
    TempDir tmp;                                   // goes after the server (its reaper writes the token file last)
    juce::File& dir = tmp.dir;
    UnrealBridgeServer server;
    explicit Rig(bool shrink = true, BridgeProduct product = {}) : server(std::move(product)) {
        server.setTokenFiles({ dir.getChildFile("a").getChildFile("unreal-bridge.json"), dir.getChildFile("b").getChildFile("unreal-bridge.json") });
        server.setAppInfo("0.41.0", "155", "TEST-HOST");
        server.nonceSource = [] { return kNonce; };
        server.limits.beaconPort = freeUdpPort();
        if (shrink) {
            // the handshake and the request deadlines shrunk; silence and stalls stay long unless a case shrinks them
            auto& L = server.limits;
            L.firstHelloSec = 0.3; L.proofSec = 0.3; L.preAuthSec = 0.6; L.silentSec = 30.0; L.stallSec = 10.0; L.helloFreshSec = 0.3;
            L.lockoutWindowSec = 5.0; L.lockoutSec = 0.5; L.inspectSec = 0.3; L.ackSec = 0.3; L.stalePageSec = 2.5; L.bakeIdleSec = 0.5;
        }
        String err;
        server.setToken(kToken, err);
    }
    ~Rig() { server.stop("stopped"); }
    bool start(const String& iface = "127.0.0.1", bool beacon = false, int port = 0) {
        BridgeConfig cfg;
        cfg.port = port;
        cfg.interfaceAddress = iface;
        cfg.beacon = beacon;
        cfg.project = "Golden";
        String err;
        const bool ok = server.start(cfg, err);
        if (! ok) std::cerr << "start failed: " << err.toStdString() << "\n";
        return ok;
    }
    int port() const { return server.port(); }
};

var pushOf(double position, bool playing, double rate = 1.0, const String& song = "song_a") {
    return obj({ { "positionSec", position }, { "playing", playing }, { "rate", rate }, { "durationSec", 200.0 }, { "loopEnabled", false },
                 { "loopStartSec", 0.0 }, { "loopEndSec", 0.0 }, { "song", obj({ { "id", song }, { "name", "Song A" } }) },
                 { "pageWallMs", 0.0 }, { "streaming", false }, { "cause", "tick" } });
}

std::string bodyOf(const String& version, size_t padBytes, const String& kind = "keys") {
    std::string s = "{\"schema\":\"strukture.lanes.1\",\"kind\":\"" + kind.toStdString() + "\",\"version\":\"" + version.toStdString()
                  + "\",\"keysVersion\":\"" + version.toStdString() + "\",\"moodsVersion\":null,\"pad\":\"";
    s.append(padBytes, 'x');
    s += "\"}";
    return s;
}

// ---- golden replay -----------------------------------------------------------------------------------------------------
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
        if (e == "<b64>") {
            if (actual.isString() && std::regex_match(actual.toString().toStdString(), std::regex("^[A-Za-z0-9+/]*={0,2}$"))) return true;
            why = path + ": not base64";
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

String jsonType(const var& v) {
    if (v.isVoid() || v.isUndefined()) return "null";
    if (v.isBool()) return "bool";
    if (isNum(v)) return "number";
    if (v.isString()) return "string";
    if (v.isArray()) return "array";
    if (v.isObject()) return "object";
    return "other";
}
/** every key path of `golden` is in `actual` with the same JSON type (a null where golden has an object or a number
 *  is a value not there yet: no primary, no refusal, no transfer) */
void sameShape(const var& golden, const var& actual, const String& path, StringArray& problems) {
    if (auto* go = golden.getDynamicObject()) {
        auto* ao = actual.getDynamicObject();
        if (ao == nullptr) { if (! actual.isVoid()) problems.add(path + " is " + jsonType(actual)); return; }
        for (const auto& p : go->getProperties()) {
            const auto sub = path.isEmpty() ? p.name.toString() : path + "." + p.name.toString();
            if (! ao->hasProperty(p.name)) { problems.add(sub + " missing"); continue; }
            const auto a = ao->getProperty(p.name);
            const auto gt = jsonType(p.value), at = jsonType(a);
            if (at == "null" && (gt == "object" || gt == "number")) continue;
            if (gt != at && gt != "null") { problems.add(sub + " is " + at + ", golden " + gt); continue; }
            sameShape(p.value, a, sub, problems);
        }
        return;
    }
    if (const auto* ga = golden.getArray()) {
        const auto* aa = actual.getArray();
        if (aa == nullptr || ga->isEmpty() || aa->isEmpty()) return;
        const auto gt = jsonType((*ga)[0]), at = jsonType((*aa)[0]);
        if (gt != at) { problems.add(path + "[] is " + at + ", golden " + gt); return; }
        sameShape((*ga)[0], (*aa)[0], path + "[]", problems);
    }
}

var replacePlaceholder(const var& v, const String& from, const String& to) {
    if (v.isString()) return v.toString() == from ? var(to) : v;
    if (const auto* a = v.getArray()) { juce::Array<var> out; for (const auto& x : *a) out.add(replacePlaceholder(x, from, to)); return var(out); }
    if (auto* o = v.getDynamicObject()) {
        auto* c = new juce::DynamicObject();
        for (const auto& p : o->getProperties()) c->setProperty(p.name, replacePlaceholder(p.value, from, to));
        return var(c);
    }
    return v;
}

void runGolden() {
    const auto dir = juce::File(STRUKTURE_UNREAL_GOLDEN_DIR);
    const auto sessionFile = dir.getChildFile("unreal_bridge_session.jsonl");
    const auto statusGolden = juce::JSON::parse(dir.getChildFile("unreal_bridge_status.json").loadFileAsString());
    check(sessionFile.existsAsFile() && statusGolden.isObject(), "golden: both golden files are there");
    juce::StringArray lines;
    lines.addLines(sessionFile.loadFileAsString());
    std::vector<std::pair<String, std::vector<var>>> scenarios;
    for (const auto& l : lines) {
        if (l.trim().isEmpty()) continue;
        const auto v = juce::JSON::parse(l);
        if (v.hasProperty("scenario")) scenarios.push_back({ v["scenario"].toString(), { v } });
        else if (! scenarios.empty()) scenarios.back().second.push_back(v);
    }
    check(scenarios.size() >= 7, "golden: the seven scenarios");
    for (auto& [name, steps] : scenarios) {
        Rig rig(false);
        const auto head = steps[0];
        if (head["limits"].isObject() && isNum(head["limits"]["lanesPartChars"]))
            rig.server.limits.lanesPartChars = static_cast<size_t>(static_cast<int>(head["limits"]["lanesPartChars"]));
        juce::File audio;
        String audioPlaceholder;
        if (head["audioFile"].isObject()) {
            // size bytes, byte i = i % 251, then its "header" (hex) over the first bytes: the audio scenario's is a 44-byte
            // RIFF/WAVE header (16-bit PCM, stereo, 44100 Hz), so the file is a WAV Unreal imports [r7]
            audioPlaceholder = head["audioFile"]["placeholder"].toString();
            const int size = static_cast<int>(head["audioFile"]["size"]);
            juce::MemoryBlock data(static_cast<size_t>(size));
            for (int i = 0; i < size; ++i) static_cast<uint8_t*>(data.getData())[i] = static_cast<uint8_t>(i % 251);
            juce::MemoryBlock header;
            header.loadFromHexString(head["audioFile"]["header"].toString());
            check(header.getSize() <= data.getSize(), "golden " + name + ": the audio file's header fits in it");
            data.copyFrom(header.getData(), 0, std::min(header.getSize(), data.getSize()));
            check(juce::SHA256(data.getData(), data.getSize()).toHexString() == head["audioFile"]["sha256"].toString(),
                  "golden " + name + ": the audio file hashes to the scenario's sha256");
            audio = rig.dir.getChildFile("golden.wav");
            audio.replaceWithData(data.getData(), data.getSize());
        }
        if (! rig.start()) { check(false, "golden " + name + ": the server starts"); continue; }
        std::map<int, std::unique_ptr<FakeUnreal>> clients;
        const auto client = [&](int n) -> FakeUnreal& {
            auto& c = clients[n];
            if (c == nullptr) { c = std::make_unique<FakeUnreal>(); c->connect(rig.port()); }
            return *c;
        };
        bool ok = true;
        for (size_t i = 1; i < steps.size() && ok; ++i) {
            const auto& step = steps[i];
            const int n = step.hasProperty("client") ? static_cast<int>(step["client"]) : 1;
            const String where = "golden " + name + " step " + String(static_cast<int>(i));
            if (step.hasProperty("do")) {
                const auto what = step["do"].toString();
                auto args = audioPlaceholder.isNotEmpty() ? replacePlaceholder(step["args"], audioPlaceholder, audio.getFullPathName()) : step["args"];
                const auto arg = [&args](int k) { return args.getArray() != nullptr && k < args.getArray()->size() ? (*args.getArray())[k] : var(); };
                if (what == "setTransport") rig.server.setTransport(arg(0));
                else if (what == "setLive") rig.server.setLive(static_cast<bool>(arg(0)), arg(1).toString());
                else if (what == "setMoods") rig.server.setMoods(arg(0).toString(), arg(1).toString(), arg(2).toString(), arg(3).toString());
                else if (what == "setLanes") {
                    const auto r = rig.server.setLanes(arg(0).toString(), arg(1).toString(), arg(2).toString(), arg(3).toString());
                    check(static_cast<bool>(r["ok"]), where + ": setLanes takes the body");
                } else if (what == "offerAudio") rig.server.offerAudio(arg(0));
                else if (what == "request") {
                    const auto r = rig.server.request(arg(0).toString(), arg(1));
                    check(static_cast<bool>(r["ok"]), where + ": the request is queued (" + r["error"].toString() + ")");
                } else if (what == "stop") rig.server.stop("stopped");
                else if (what == "status") {
                    waitFor([&] { return rig.server.status(0)["summaries"]["bake"].isObject(); }, 2000);
                    StringArray problems;
                    sameShape(statusGolden, rig.server.status(0), {}, problems);
                    check(problems.isEmpty(), where + ": status() has every key path of unreal_bridge_status.json (" + problems.joinIntoString("; ") + ")");
                }
                continue;
            }
            auto& c = client(n);
            if (step["dir"].toString() == "c2s") {
                ok = c.send(step["msg"]);
                check(ok, where + ": sent");
                if (static_cast<bool>(step.getProperty("close", false))) c.close();
                continue;
            }
            if (static_cast<bool>(step.getProperty("eof", false))) {
                std::string l;
                bool sawOther = false;
                while (c.readLine(l, 3000)) if (parse(l)["type"].toString() != "transport") sawOther = true;
                ok = c.closedSeen && ! sawOther;
                check(ok, where + ": the server closes the connection (nothing but transport before)");
                continue;
            }
            const auto expected = step["msg"];
            const auto type = expected["type"].toString();
            const auto reason = expected["reason"].toString();
            var got;
            const double end = nowMs() + 3000;
            while (nowMs() < end) {
                const auto m = c.next(static_cast<int>(std::max(1.0, end - nowMs())));
                if (m.isVoid()) break;
                const auto t = m["type"].toString();
                if (t == "transport" && (type != "transport" || (reason.isNotEmpty() && m["reason"].toString() != reason))) continue;
                got = m;
                break;
            }
            String why;
            ok = ! got.isVoid() && got["type"].toString() == type && matches(expected, got, why, type);
            check(ok, where + ": s2c " + type + " " + (got.isVoid() ? String("never came") : why));
        }
        // the server took every c2s line as it is: nothing but transports after the last step for a client still open
        // (an unknown-request for a bakeReport, a read-only, a bad-json would show here) [0.41.0 r6]
        for (auto& [n, c] : clients) {
            if (! ok || c == nullptr || c->fd < 0 || c->closedSeen) continue;
            StringArray extra;
            for (const auto& m : c->drain(300)) if (m["type"].toString() != "transport") extra.add(m["type"].toString() + " " + m["code"].toString());
            check(extra.isEmpty(), "golden " + name + ": client " + String(n) + " gets nothing the file does not list (" + extra.joinIntoString(", ") + ")");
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
    // 1. the wire: the token, the HMAC, the shape check, fixed numbers
    {
        const std::regex shape("^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$");
        std::set<std::string> seen;
        bool allShaped = true;
        for (int i = 0; i < 1000; ++i) {
            const auto t = wire::makeToken().toStdString();
            allShaped = allShaped && std::regex_match(t, shape);
            seen.insert(t);
        }
        check(allShaped && seen.size() == 1000, "1: 1000 tokens are XXXX-XXXX-XXXX-XXXX-XXXX of the alphabet, all different");
        check(wire::normalizeToken("7k3q 9xwm_2pda-h4tn-zb8r") == "7K3Q9XWM2PDAH4TNZB8R", "1: normalise drops blanks, _ and -, upper-cases");
        check(wire::normalizeToken("O0IL1") == "00111" && wire::isToken(wire::normalizeToken(kToken)) && ! wire::isToken("ABC"), "1: O reads 0, I and L read 1");
        const auto k = juce::String::repeatedString(juce::String::charToString(0x0b), 20);
        check(wire::hmacSha256Hex(k, "Hi There") == "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7", "1: HMAC-SHA256 RFC 4231 case 1");
        const auto norm = wire::normalizeToken(kToken);
        check(norm == "TEST23456789ABCDEFGH" && wire::tokenId(norm) == "260fd394", "1: the worked example's tokenId");
        check(wire::clientProof(norm, "fake-test", kNonce, kClientNonce) == "4675d55776b2ecf1b25443c511e71ef51a347834b42fac9325332d2e9266036a",
              "1: the worked example's proof");
        check(wire::serverProof(norm, kClientNonce, kNonce) == "f35450ae40c063e2f818de2423d6176c200843ebe3f9550d3ec969aecc11abb5", "1: the worked example's serverProof");
        const std::string deep(60000, '[');
        check(! net::jsonShapeOk(deep.data(), deep.size(), 32), "1: 60 000 '[' fail the shape check");
        const std::string hello = "{\"v\":1,\"type\":\"hello\",\"clientId\":\"x\"}";
        check(net::jsonShapeOk(hello.data(), hello.size(), 32), "1: a hello passes");
        const std::string inString = "{\"a\":\"[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[\"}";
        check(net::jsonShapeOk(inString.data(), inString.size(), 32), "1: brackets inside a string do not count");
        const std::string quoted = "{\"a\":'\"',\"b\":" + std::string(60000, '[');
        check(! net::jsonShapeOk(quoted.data(), quoted.size(), 32), "1: a single-quoted '\"' (JUCE reads '...' as a string) hides no brackets: it fails the check");
        const std::string apostrophe = "{\"a\":\"it's ['x']\"}";
        check(net::jsonShapeOk(apostrophe.data(), apostrophe.size(), 32), "1: a ' inside a string is just a character");
        // the check fails closed: only strict JSON in valid UTF-8 passes, so no way JUCE's parser reads the bytes
        // otherwise can hide nesting from it (JUCE decodes the overlong C1 9B as '[' and E0 81 9B too)
        const auto repeat = [](const std::string& unit, size_t n) { std::string s; s.reserve(unit.size() * n); for (size_t i = 0; i < n; ++i) s += unit; return s; };
        const std::vector<std::pair<std::string, bool>> grammar {
            { "{\"a\":" + repeat("\xc1\x9b", 500000), false },                       // overlong '[' x 500 000 (the recheck's line)
            { "{\"a\":" + repeat("\xe0\x81\x9b", 300000), false },                   // the 3-byte overlong '['
            { "{\"a\":\"" + repeat("\xc1\x9b", 10) + "\"}", false },                 // ... inside a string too
            { "{\"a\":\"\xc0\xa2\"}", false },                                        // an overlong '"'
            { "{\"a\":\"\xed\xa0\x80\"}", false },                                    // a surrogate
            { "{\"a\":\"\xf4\x90\x80\x80\"}", false },                                // over U+10FFFF
            { "{\"a\":\"\xf5\x80\x80\x80\"}", false },
            { "{\"a\":\"\x80\"}", false },                                            // a stray continuation byte
            { "{\"a\":\"\xc3\"}", false },                                            // a sequence cut short by the quote
            { std::string("{\"a\":\"x\0y\"}", 11), false },                           // NUL inside a string
            { std::string("{\"a\":1\0}", 8), false },                                 // NUL outside one
            { "{\"a\":\"tab\there\"}", false },                                      // a raw control character
            { "{\"a\":'x'}", false }, { "{'a':1}", false },                           // single quotes
            { "{\"a\":\"\\'\"}", false }, { "{\"a\":\"\\x41\"}", false }, { "{\"a\":\"\\u12\"}", false },
            { "{\"a\":1}x", false }, { "{\"a\":1}{\"b\":2}", false }, { "{\"a\":", false }, { "{\"a\":1", false },
            { "{\"a\":01}", false }, { "{\"a\":1.}", false }, { "{\"a\":.5}", false }, { "{\"a\":- 1}", false }, { "{\"a\":+1}", false },
            { "{\"a\":NaN}", false }, { "{\"a\":tru}", false }, { "{\"a\":[1,]}", false }, { "{\"a\":1,}", false }, { "{,}", false },
            { "{\"a\"\"b\"}", false }, { "{\"a\":1 \"b\":2}", false }, { "{\"a\":[1}", false }, { "{\"a\":{]}", false }, { "[1]", false },
            { "\xef\xbb\xbf{}", false }, { "{\"a\":\v1}", false },
            { "{}", true }, { " \t{ \"a\" : [ 1 , -2.5e+3 , 0 , 0.25 , 1E9 , true , false , null , { } , [ ] ] }\r", true },
            { "{\"a\":\"\\\"\\\\\\/\\b\\f\\n\\r\\t\\u00e9\\uD83C\\uDFB5\"}", true },
            { "{\"a\":\"Miss \xe2\x80\xba You \xf0\x9f\x8e\xb5 caf\xc3\xa9 \xef\xbf\xbd \xf4\x8f\xbf\xbf\"}", true },
            { "{\"a\":-0,\"b\":-0.0e-0,\"c\":123456789012345678901234567890}", true },
        };
        int agreed = 0;
        for (const auto& [text, ok] : grammar) {
            const bool got = net::jsonShapeOk(text.data(), text.size(), 32);
            if (got == ok) ++agreed;
            else std::cerr << "     shape check disagrees on " << juce::String::toHexString(text.data(), static_cast<int>(std::min<size_t>(text.size(), 40))).toStdString() << "\n";
        }
        check(agreed == static_cast<int>(grammar.size()), "1: the shape check is a strict JSON grammar in valid UTF-8 (" + String(agreed) + " of " + String(static_cast<int>(grammar.size())) + " cases)");
        std::string depth32 = "{\"a\":", depth33 = "{\"a\":";
        depth32 += std::string(31, '[') + std::string(31, ']') + "}";
        depth33 += std::string(32, '[') + std::string(32, ']') + "}";
        check(net::jsonShapeOk(depth32.data(), depth32.size(), 32) && ! net::jsonShapeOk(depth33.data(), depth33.size(), 32), "1: 32 deep passes, 33 deep does not");
        // the splitter refuses a line that ends before its object does, and one byte at a time agrees with the whole
        net::LineSplitter split(1u << 20, 32);
        const std::string pieces = "{\"a\":\"\xe2\x80\xba\"}\n{\"a\":\n{\"a\":" + repeat("\xc1\x9b", 1000) + "\n{\"b\":[1,2]}\r\n";
        for (const char c : pieces) split.append(&c, 1);
        std::vector<int> kinds;
        std::string got;
        for (auto item = split.nextItem(got); item != net::LineSplitter::Kind::none; item = split.nextItem(got)) kinds.push_back(item == net::LineSplitter::Kind::line ? 1 : 0);
        check(kinds == std::vector<int> { 1, 0, 0, 1 } && got == "{\"b\":[1,2]}", "1: the splitter, fed a byte at a time: whole, cut short, overlong brackets, whole");
        bool noExp = true;
        for (double v : { 1792500000.123456, 1e12, 1e-9, 123456789012.5, -0.0, 1e300 }) noExp = noExp && ! wire::fixed(v, 6).containsAnyOf("eE");
        check(noExp && wire::fixed(std::nan(""), 6) == "0" && wire::fixed(1.003, 9, true) == "1.003" && wire::fixed(1.0, 9, true) == "1", "1: fixed() never writes an exponent");
    }

    // 2. the token file
    {
        const auto dir = juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("strukture-unreal-token-" + wire::makeNonce());
        const juce::Array<juce::File> files { dir.getChildFile("a.json"), dir.getChildFile("b.json") };
        String first;
        {
            UnrealBridgeServer a;
            a.setTokenFiles(files);
            first = a.token();
            check(wire::isToken(wire::normalizeToken(first)) && files[0].existsAsFile() && files[1].existsAsFile(), "2: a first token is made and saved in both copies");
            check(a.status(0)["lastExit"].toString() == "first", "2: lastExit first on a fresh folder");
        }
        {
            UnrealBridgeServer b;
            b.setTokenFiles(files);
            check(b.token() == first, "2: the same folder gives the same token to the next server");
            const auto made = b.newToken();
            check(made != first && files[0].loadFileAsString().contains(made), "2: newToken rewrites the file");
            String err;
            check(! b.setToken("nonsense", err) && err == "not a bridge token", "2: setToken(\"nonsense\") is refused");
            check(b.setToken("test 2345 6789 abcd efgh", err) && files[1].loadFileAsString().contains(kToken), "2: setToken normalises and rewrites the file (the formatted token)");
        }
        {
            files[0].replaceWithText("{\"token\":");
            files[1].replaceWithText("not json");
            UnrealBridgeServer c;
            c.setTokenFiles(files);
            const auto t = c.token();
            check(t != kToken && wire::isToken(wire::normalizeToken(t)) && hasEvent(c, "could not be read"), "2: a corrupt file gives a new token and an event");
        }
        {
            auto o = obj({ { "v", 1 }, { "app", "StruKture" }, { "token", kToken }, { "running", true }, { "live", true } });
            files[0].replaceWithText(juce::JSON::toString(o));
            files[1].replaceWithText(juce::JSON::toString(o));
            UnrealBridgeServer d;
            d.setTokenFiles(files);
            check(d.token() == kToken && d.status(0)["lastExit"].toString() == "unclean-live" && hasEvent(d, "TEST LIVE AGAIN"),
                  "2: a file left running with TEST LIVE on reads unclean-live, with the warning");
        }
        {
            // `created` is UTC with Z, as the spec shows - a file written in local time with an offset is rewritten so
            check(wire::isoUtc(0) == "1970-01-01T00:00:00.000Z" && wire::isoUtc(1792500000123) == "2026-10-20T12:40:00.123Z"
                  && wire::isoUtc(951782400000) == "2000-02-29T00:00:00.000Z" && wire::isoUtc(-1) == "1969-12-31T23:59:59.999Z",
                  "2: isoUtc writes UTC ISO 8601 with Z (a leap day and before 1970 too)");
            const auto o = obj({ { "v", 1 }, { "app", "StruKture" }, { "token", kToken }, { "created", "2026-10-20T20:04:28.746-07:00" }, { "running", false } });
            files[0].replaceWithText(juce::JSON::toString(o));
            files[1].replaceWithText(juce::JSON::toString(o));
            UnrealBridgeServer e;
            e.setTokenFiles(files);
            e.limits.beaconPort = freeUdpPort();
            BridgeConfig cfg;
            cfg.port = 0;
            cfg.interfaceAddress = "127.0.0.1";
            cfg.beacon = false;
            String err;
            const bool started = e.start(cfg, err);
            const auto saved = juce::JSON::parse(files[0].loadFileAsString());
            check(started && saved["created"].toString() == "2026-10-21T03:04:28.746Z",
                  "2: a created of 20:04:28.746-07:00 is written back as 2026-10-21T03:04:28.746Z (" + saved["created"].toString() + ")");
            e.stop("stopped");
            UnrealBridgeServer f;
            f.setTokenFiles(files);
            const auto made = f.newToken();
            const auto fresh = juce::JSON::parse(files[0].loadFileAsString())["created"].toString();
            check(fresh.endsWithChar('Z') && fresh.length() == 24 && made.isNotEmpty(), "2: a new token's created ends in Z (" + fresh + ")");
        }
        dir.deleteRecursively();
    }

    // 3-6. the transport anchor on an injected clock
    {
        UnrealBridgeServer s;
        double mono = 1000.0;
        s.monoClock = [&mono] { return mono; };
        s.wallClock = [] { return 1792500000.0; };
        s.setTransport(pushOf(10.0, true, 1.5));
        mono += 2.0;
        check(std::abs(s.positionAt(mono) - 13.0) < 1e-9, "3: playing at rate 1.5: 10 s + 2 s = 13 s");
        s.setTransport(pushOf(42.0, false));
        mono += 5.0;
        check(std::abs(s.positionAt(mono) - 42.0) < 1e-9, "3: a pause holds");
        auto loop = pushOf(7.0, true);
        loop.getDynamicObject()->setProperty("loopEnabled", true);
        loop.getDynamicObject()->setProperty("loopStartSec", 4.0);
        loop.getDynamicObject()->setProperty("loopEndSec", 8.0);
        s.setTransport(loop);
        mono += 2.0;
        check(std::abs(s.positionAt(mono) - 5.0) < 1e-9, "3: 7 s + 2 s in the loop 4..8 = 5 s");
        s.setTransport(pushOf(199.0, true));
        mono += 5.0;
        check(std::abs(s.positionAt(mono) - 200.0) < 1e-9, "3: held at the song's end");
        // 4. the page's reading time, back-dated on StruKture's clock
        auto lag = pushOf(50.0, true);
        lag.getDynamicObject()->setProperty("pageMonoSec", mono - 0.004);
        s.setTransport(lag);
        check(std::abs(s.positionAt(mono) - 50.004) < 1e-9, "4: a push read 4 ms ago is anchored 4 ms back");
        mono += 1.0;
        auto late = pushOf(80.0, true);
        late.getDynamicObject()->setProperty("pageMonoSec", mono - 0.3);
        const int skewBefore = static_cast<int>(s.status(0)["transport"]["clockSkew"]);
        s.setTransport(late);
        check(std::abs(s.positionAt(mono) - 80.3) < 1e-9 && static_cast<int>(s.status(0)["transport"]["clockSkew"]) == skewBefore,
              "4: one read 0.3 s ago (delivered late: a busy message thread) is back-dated by all of it - the music ran on meanwhile");
        mono += 1.0;
        auto ancient = pushOf(90.0, true);
        ancient.getDynamicObject()->setProperty("pageMonoSec", mono - 3.0);
        s.setTransport(ancient);
        auto ahead = pushOf(95.0, true);
        ahead.getDynamicObject()->setProperty("pageMonoSec", mono + 0.01);
        s.setTransport(ahead);
        check(std::abs(s.positionAt(mono) - 95.0) < 1e-9 && static_cast<int>(s.status(0)["transport"]["clockSkew"]) == skewBefore + 2,
              "4: one read 3 s ago, and one from 10 ms ahead, are not trusted (clockSkew + 1 each)");
        // a play: the target is heard one output latency after the reading (holdSec) - the anchor holds until then
        mono += 1.0;
        s.setTransport(pushOf(100.0, false));
        auto play = pushOf(100.0, true);
        play.getDynamicObject()->setProperty("holdSec", 0.04);
        s.setTransport(play);
        check(std::abs(s.positionAt(mono + 0.02) - 100.0) < 1e-9 && std::abs(s.positionAt(mono + 0.06) - 100.02) < 1e-9,
              "4: holdSec 0.04: the position holds at the target for 40 ms, then runs (never before the target)");
        auto huge = pushOf(120.0, true);
        huge.getDynamicObject()->setProperty("holdSec", 30.0);
        s.setTransport(huge);
        check(std::abs(s.positionAt(mono + 1.0) - 120.0) < 1e-9 && std::abs(s.positionAt(mono + 1.5) - 120.5) < 1e-9,
              "4: a holdSec over 1 s holds 1 s");
        // 6. the transport line
        wire::TransportFrame f;
        f.seq = 7; f.monoSec = 91234.567891; f.wallSec = 1792500000.123456; f.positionSec = 63.214587312; f.playing = true; f.rate = 1.003;
        f.live = true; f.liveCause = "operator"; f.durationSec = 214.36; f.loop = true; f.loopA = 32; f.loopB = 48; f.hasSong = true;
        f.songId = "song_x"; f.songName = U("Miss \xe2\x80\xba You"); f.lanesVersion = "k1"; f.reason = "tick";
        const auto line = wire::transportLine(f);
        const auto t = parse(line);
        check(t["type"].toString() == "transport" && std::abs(static_cast<double>(t["positionSec"]) - 63.214587312) < 1e-9
              && std::abs(static_cast<double>(t["wallSec"]) - 1792500000.123456) < 1e-6 && line.find("e+") == std::string::npos
              && t["moodsVersion"].isVoid() && t["song"]["name"].toString() == U("Miss \xe2\x80\xba You") && line.back() == '\n',
              "6: the transport line parses, round-trips its numbers and never writes e+");
    }

    // 8. the network rule
    {
        strukture::timecode::NetInterface n;
        n.name = "Ethernet 2";
        n.ip = { 192, 168, 1, 5 };
        n.prefixLength = 24;
        const std::vector<strukture::timecode::NetInterface> list { n };
        check(wire::peerAllowed("192.168.1.5", "192.168.1.20", list, false), "8: a peer on the adapter's subnet is allowed");
        check(! wire::peerAllowed("192.168.1.5", "10.8.0.4", list, false), "8: one off the subnet is not");
        check(wire::peerAllowed("192.168.1.5", "10.8.0.4", list, true), "8: unless Allow routed computers");
        check(wire::peerAllowed("127.0.0.1", "127.0.0.1", list, false) && ! wire::peerAllowed("127.0.0.1", "192.168.1.20", list, true),
              "8: loopback takes only loopback");
    }

    // a busy computer: a thread that takes long to start or to end is waited for as it is, never taken apart under it
    {
        static std::atomic<bool> running { false }, gone { false }, goneWhileRunning { false };
        struct Held { ~Held() { gone = true; } };
        {
            net::FnThread slow("StruKture test slow thread", [held = std::make_shared<Held>()](net::FnThread&) {
                running = true;
                juce::Thread::sleep(3500);
                goneWhileRunning = gone.load();
            });
            slow.startThread();
            waitFor([] { return running.load(); }, 5000);
        }
        check(gone.load() && ! goneWhileRunning.load(), "a thread that ends after 3.5 s keeps what it uses until then");
    }

    // 9. the golden sessions
    runGolden();

    // 5. what makes a transport go at once (an injected clock that never moves: no ticks, only kicks)
    {
        Rig rig;
        std::atomic<double> mono { 5000.0 };
        rig.server.monoClock = [&mono] { return mono.load(); };
        rig.start();
        rig.server.setTransport(pushOf(10.0, false));
        FakeUnreal u;
        u.connect(rig.port());
        check(u.pair(kToken, "kicks")["type"].toString() == "welcome", "5: pairs on a frozen clock");
        check(u.until("transport", 1000)["reason"].toString() == "connect", "5: the connect transport");
        const auto kick = [&](const var& push, int waitMs = 300) {
            rig.server.setTransport(push);
            const auto m = u.until("transport", waitMs);
            return m.isVoid() ? String("none") : m["reason"].toString();
        };
        check(kick(pushOf(10.001, false), 150) == "none", "5: +1 ms is no change");
        check(kick(pushOf(10.031, false)) == "seek", "5: +30 ms is a seek (also paused)");
        check(kick(pushOf(10.031, true)) == "play", "5: play");
        check(kick(pushOf(10.031, false)) == "pause", "5: pause");
        check(kick(pushOf(10.031, false, 1.0001)) == "rate", "5: a rate change of 1e-4");
        check(kick(pushOf(10.031, false, 1.0001, "song_b")) == "song", "5: another song");
        auto looped = pushOf(10.031, false, 1.0001, "song_b");
        looped.getDynamicObject()->setProperty("loopEnabled", true);
        looped.getDynamicObject()->setProperty("loopStartSec", 4.0);
        looped.getDynamicObject()->setProperty("loopEndSec", 12.0);
        check(kick(looped) == "loop", "5: a loop");
        rig.server.setLive(true, "operator");
        const auto live = u.until("transport", 300);
        check(live["reason"].toString() == "live" && static_cast<bool>(live["live"]) && live["liveCause"].toString() == "operator", "5: TEST LIVE");
    }
    {
        // 5. a push the message thread delivered late is back-dated: the playhead does not seek back by the delay
        Rig rig;
        std::atomic<double> mono { 5000.0 };
        rig.server.monoClock = [&mono] { return mono.load(); };
        rig.start();
        const auto readAt = [](double pos, bool playing, double pageMono, double holdSec = 0.0) {
            auto p = pushOf(pos, playing);
            p.getDynamicObject()->setProperty("pageMonoSec", pageMono);
            if (holdSec > 0.0) p.getDynamicObject()->setProperty("holdSec", holdSec);
            return p;
        };
        rig.server.setTransport(readAt(10.0, true, 5000.0));
        FakeUnreal u;
        u.connect(rig.port());
        check(u.pair(kToken, "late-push")["type"].toString() == "welcome", "5: pairs (playing, frozen clock)");
        u.until("transport", 1000);                    // connect
        mono = 5000.5;
        u.until("transport", 1000);                    // the one tick at the new time
        rig.server.setTransport(readAt(10.35, true, 5000.35));   // read 150 ms before it arrived
        const auto none = u.until("transport", 300);
        check(none.isVoid() && std::abs(rig.server.positionAt(5000.5) - 10.5) < 1e-9,
              "5: a push read 150 ms before it arrived (a busy message thread) is no seek: the position stays 10.5 s");
        // 13. a play: the target is heard one output latency later - the line says when (monoSec ahead), not a position before it
        rig.server.setTransport(readAt(20.0, false, 5000.5));
        u.until("transport", 300);                     // pause
        rig.server.setTransport(readAt(20.0, true, 5000.5, 0.04));
        const auto play = u.until("transport", 300);
        check(play["reason"].toString() == "play" && static_cast<bool>(play["playing"]) && std::abs(static_cast<double>(play["positionSec"]) - 20.0) < 1e-9
              && std::abs(static_cast<double>(play["monoSec"]) - 5000.54) < 1e-6,
              "5: a play with holdSec 0.04: positionSec 20 s at monoSec 40 ms ahead (hold until then, never before 20 s)");
        // a seek while playing is one push: playing stays on, the position jumps
        rig.server.setTransport(readAt(60.0, true, 5000.5, 0.03));
        const auto seek = u.until("transport", 300);
        check(seek["reason"].toString() == "seek" && static_cast<bool>(seek["playing"]) && std::abs(static_cast<double>(seek["positionSec"]) - 60.0) < 1e-9
              && std::abs(static_cast<double>(seek["monoSec"]) - 5000.53) < 1e-6,
              "5: a seek while playing: reason seek, playing, positionSec 60 s at monoSec 30 ms ahead");
        mono = 5001.0;
        const auto run = u.until("transport", 1000);
        check(std::abs(static_cast<double>(run["monoSec"]) - 5001.0) < 1e-6 && std::abs(static_cast<double>(run["positionSec"]) - 60.47) < 1e-9,
              "5: once heard, the lines are of now again and the position runs from the target");
    }

    // 7. before pairing
    {
        Rig rig;
        rig.start();
        {
            FakeUnreal u;
            u.connect(rig.port());
            const auto e = u.next(2000);
            check(e["code"].toString() == "auth-timeout" && static_cast<bool>(e["fatal"]) && u.eof(2000), "7: silence gets one auth-timeout, then EOF");
        }
        {
            FakeUnreal u;
            u.connect(rig.port());
            u.send(u.hello1("wrong", "00000000"));
            const auto e = u.next(2000);
            const auto rest = u.drain(1000);
            check(e["code"].toString() == "auth" && ! static_cast<bool>(e["retry"]) && rest.empty() && u.closedSeen,
                  "7: a wrong tokenId gets exactly one auth error (retry:false), then EOF - no welcome, no transport");
            bool namesAddressOnly = false, leaksToken = false;
            const auto statusNow = rig.server.status(0);
            if (const auto* ev = statusNow["events"].getArray())
                for (const auto& x : *ev) {
                    const auto text = x["text"].toString();
                    if (text.contains("refused 127.0.0.1: wrong bridge token")) namesAddressOnly = ! text.contains("UE-WRONG");
                    if (text.contains(kToken) || text.contains(wire::normalizeToken(kToken))) leaksToken = true;
                }
            check(namesAddressOnly && ! leaksToken, "7: the refusal event names the address only, never a host or the token");
            if (! namesAddressOnly || leaksToken) std::cerr << "namesAddressOnly " << namesAddressOnly << " leaksToken " << leaksToken << std::endl;
        }
        {
            FakeUnreal u;
            u.connect(rig.port());
            auto h = u.hello1("proof", wire::tokenId(wire::normalizeToken(kToken)));
            u.send(h);
            check(u.next(2000)["code"].toString() == "auth-challenge", "7: the right tokenId gets the challenge");
            h.getDynamicObject()->setProperty("proof", String::repeatedString("0", 64));
            h.getDynamicObject()->setProperty("t0", 1.0);
            u.send(h);
            check(u.next(2000)["code"].toString() == "auth" && u.eof(2000), "7: a wrong proof gets auth, then EOF");
        }
        {
            FakeUnreal u;
            u.connect(rig.port());
            u.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 1 }, { "t0", 1.0 } }));
            check(u.next(2000)["code"].toString() == "auth" && u.eof(2000), "7: a first line that is not a hello gets auth");
        }
        {
            FakeUnreal u;
            u.connect(rig.port());
            u.sendRaw(std::string(60000, '[') + "\n");
            check(u.next(2000)["code"].toString() == "bad-json" && u.eof(2000), "7: 60 000 '[' get bad-json and EOF");
            FakeUnreal again;
            again.connect(rig.port());
            check(again.pair(kToken, "alive")["type"].toString() == "welcome", "7: and the process is alive (the next one pairs)");
        }
        {
            FakeUnreal u;
            u.connect(rig.port());
            u.sendRaw("{\"v\":1,\"type\":\"hello\",\"pad\":\"" + std::string(70 * 1024, 'p') + "\"}\n");
            check(u.next(2000)["code"].toString() == "too-big" && u.eof(2000), "7: a 70 KB first line gets too-big");
        }
        {
            // a reconnecting plugin builds its pairing hellos from its heartbeat: 320 lanes with no actor in the level
            juce::Array<var> missing;
            for (int i = 0; i < 320; ++i) missing.add("kt" + String(1000 + i) + "abcd");
            FakeUnreal u;
            u.connect(rig.port());
            const auto w = u.pair(kToken, "big-hello", "primary", false, { { "missing", var(missing) }, { "applied", 0 }, { "live", true } });
            check(w["type"].toString() == "welcome", "7: a pairing hello carrying a heartbeat's fields (320 missing ids, over 4 KB) pairs");
            const auto st = rig.server.status(0);
            const auto c = connectionOf(st, "big-hello");
            check(c["missing"].getArray() != nullptr && c["missing"].getArray()->size() == 200, "7: and StruKture keeps 200 of the missing ids");
        }
        {
            // a time ping or a heartbeat hello sent before the welcome is not a wrong proof
            FakeUnreal u;
            u.connect(rig.port());
            auto h = u.hello1("early-heartbeat", wire::tokenId(wire::normalizeToken(kToken)));
            u.send(h);
            const auto challenge = u.next(2000);
            u.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 1 }, { "t0", 1.0 } }));
            u.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "early-heartbeat" }, { "live", false }, { "applied", 0 } }));
            u.send(obj({ { "v", 1 }, { "type", "somethingNew" } }));
            h.getDynamicObject()->setProperty("proof", wire::clientProof(wire::normalizeToken(kToken), "early-heartbeat", challenge["nonce"].toString(), kClientNonce));
            h.getDynamicObject()->setProperty("t0", 100.0);
            u.send(h);
            check(challenge["code"].toString() == "auth-challenge" && u.next(2000)["type"].toString() == "welcome",
                  "7: lines between the challenge and the proof (a time ping, a heartbeat hello, an unknown type) are ignored: the proof pairs");
        }
        {
            // the single quote JUCE's parser takes for a string hides no nesting from the depth check
            FakeUnreal u;
            u.connect(rig.port());
            u.sendRaw("{\"v\":1,\"type\":\"hello\",\"a\":'\"',\"b\":" + std::string(60000, '[') + "\n");
            check(u.next(2000)["code"].toString() == "bad-json" && u.eof(2000), "7: {\"a\":'\"',\"b\":[[[... (60 000 deep, before pairing) gets bad-json, not a parse");
        }
        {
            // nor an overlong '[' (C1 9B), which JUCE's UTF-8 decoder reads as '[': 30 000 of them fit the 64 KB first line
            FakeUnreal u;
            u.connect(rig.port());
            std::string line = "{\"v\":1,\"type\":\"hello\",\"a\":";
            for (int i = 0; i < 30000; ++i) line += "\xc1\x9b";
            u.sendRaw(line + "\n");
            check(u.next(2000)["code"].toString() == "bad-json" && u.eof(2000), "7: {\"a\": and 30 000 overlong '[' (before pairing) gets bad-json, not a parse");
            FakeUnreal again;
            again.connect(rig.port());
            check(again.pair(kToken, "alive-2")["type"].toString() == "welcome", "7: and the process is alive (the next one pairs)");
        }
        {
            rig.server.clearLockouts();
            for (int i = 0; i < 5; ++i) {
                FakeUnreal u;
                u.connect(rig.port());
                u.send(u.hello1("bad" + String(i), "0000000" + String(i)));
                u.next(2000);
                u.eof(1000);
            }
            FakeUnreal sixth;
            sixth.connect(rig.port());
            const auto e = sixth.next(2000);
            check(e["code"].toString() == "auth-wait" && isNum(e["retryAfterSec"]), "7: five different wrong tokenIds lock the address out (auth-wait), even with the right token");
            rig.server.clearLockouts();
            FakeUnreal after;
            after.connect(rig.port());
            check(after.pair(kToken, "after-lockout")["type"].toString() == "welcome", "7: clearLockouts() lifts it");
            for (int i = 0; i < 10; ++i) {
                FakeUnreal u;
                u.connect(rig.port());
                u.send(u.hello1("same", "0badbad0"));
                u.next(2000);
                u.eof(1000);
            }
            FakeUnreal still;
            still.connect(rig.port());
            check(still.pair(kToken, "same-token-ten-times")["type"].toString() == "welcome", "7: the same wrong tokenId ten times is one failure: no lockout");
        }
        {
            // the pending caps: the oldest goes at once, with no line (an auth-timeout would come after 0.3 s with one)
            std::vector<std::unique_ptr<FakeUnreal>> pending;
            for (int i = 0; i < 3; ++i) { pending.push_back(std::make_unique<FakeUnreal>()); pending.back()->connect(rig.port()); juce::Thread::sleep(20); }
            std::string l;
            check(! pending[0]->readLine(l, 200) && pending[0]->closedSeen && ! pending[1]->closedSeen, "7: a third pending connection from one address closes the oldest");
        }
        {
            juce::Thread::sleep(700);                  // the last ones timed out
            rig.server.limits.maxPendingPerAddress = 100;
            std::vector<std::unique_ptr<FakeUnreal>> pending;
            for (int i = 0; i < 17; ++i) { pending.push_back(std::make_unique<FakeUnreal>()); pending.back()->connect(rig.port()); juce::Thread::sleep(5); }
            std::string l;
            check(! pending[0]->readLine(l, 150) && pending[0]->closedSeen && ! pending[1]->closedSeen, "7: a 17th pending connection closes the oldest pending one");
            rig.server.limits.maxPendingPerAddress = 2;
        }
    }

    // 10, 11, 12: pairing order, version, the clock, the cadence
    {
        Rig rig;
        rig.start();
        rig.server.setTransport(pushOf(20.0, false));
        rig.server.setMoods("[]", "m1", "song_a", "k1");
        rig.server.setLanes(bodyOf("k1", 100), "k1", "song_a", "keys");
        FakeUnreal u;
        u.connect(rig.port());
        const auto w = u.pair(kToken, "order");
        std::vector<String> order;
        for (int i = 0; i < 6; ++i) { const auto m = u.next(1000); if (m.isVoid()) break; if (m["type"].toString() != "transport" || order.empty()) order.push_back(m["type"].toString() + (m["type"].toString() == "transport" ? "/" + m["reason"].toString() : String())); }
        check(w["type"].toString() == "welcome" && order.size() >= 4 && order[0] == "transport/connect" && order[1] == "moods" && order[2] == "lanesBegin",
              "10: welcome, then transport connect, the moods, the keys body");
        FakeUnreal v2;
        v2.connect(rig.port());
        const auto refused = v2.pair(kToken, "v2", "primary", false, {}, 2);
        check(refused["code"].toString() == "version" && v2.eof(2000), "10: a hello v:2 with a good proof gets version and EOF");
        // 11. the clock
        const double t0 = nowMs();
        u.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 17 }, { "t0", 123.25 } }));
        const auto reply = u.until("time", 1000);
        const double rtt = nowMs() - t0;
        check(static_cast<int>(reply["id"]) == 17 && std::abs(static_cast<double>(reply["t0"]) - 123.25) < 1e-9
              && static_cast<double>(reply["rxMono"]) <= static_cast<double>(reply["txMono"]) && rtt < 20.0,
              "11: time echoes its id and t0, rx <= tx, round trip under 20 ms");
        // 12. the cadence over a second, paused
        u.drain(100);
        std::vector<var> got;
        const double start = nowMs();
        while (nowMs() - start < 1000.0) { const auto m = u.next(100); if (m["type"].toString() == "transport") got.push_back(m); }
        bool rising = true;
        for (size_t i = 1; i < got.size(); ++i) rising = rising && static_cast<double>(got[i]["seq"]) > static_cast<double>(got[i - 1]["seq"]);
        check(got.size() >= 18 && got.size() <= 22 && rising, "12: 18-22 transports a second while paused, seq strictly rising (" + String(static_cast<int>(got.size())) + ")");
        // playing: the position runs on the steady clock
        rig.server.setTransport(pushOf(30.0, true));
        const double k0 = nowMs();
        const auto play = u.until("transport", 500);
        check(play["reason"].toString() == "play" && nowMs() - k0 < 20.0, "12: a kick goes out in under 20 ms");
        got.clear();
        const double s2 = nowMs();
        while (nowMs() - s2 < 500.0) { const auto m = u.next(100); if (m["type"].toString() == "transport") got.push_back(m); }
        double lo = 1e9, hi = -1e9;
        for (const auto& m : got) {
            const double c = static_cast<double>(m["positionSec"]) - static_cast<double>(m["rate"]) * static_cast<double>(m["monoSec"]);
            lo = std::min(lo, c); hi = std::max(hi, c);
        }
        check(! got.empty() && hi - lo < 0.001, "12: positionSec - rate x monoSec is constant within 1 ms (extrapolated, not stepped)");
        // 13. the page stops pushing while playing
        rig.server.limits.stalePageSec = 0.4;
        const auto stale = u.until("transport", 1500);
        bool sawStale = false;
        var m = stale;
        const double s3 = nowMs();
        while (! sawStale && nowMs() - s3 < 1500) { if (static_cast<bool>(m["stale"])) sawStale = true; else m = u.until("transport", 500); }
        check(sawStale && ! static_cast<bool>(m["playing"]) && m["reason"].toString() == "stale" && hasEvent(rig.server, "stopped answering"),
              "13: no push for stalePageSec while playing: a transport stale:true playing:false and the event");
        rig.server.setTransport(pushOf(31.0, true));
        bool cleared = false;
        for (int i = 0; i < 10 && ! cleared; ++i) { const auto n = u.until("transport", 300); cleared = ! n.isVoid() && ! static_cast<bool>(n["stale"]); }
        check(cleared && hasEvent(rig.server, "answers again"), "13: a push clears it");
        rig.server.setTransport(pushOf(31.0, false));
    }

    // 11 (cont.) a time reply and a seek arrive fast while a 16 MB body is in flight to a reader with a small window
    {
        Rig rig;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal u;
        u.connect(rig.port(), 8192);
        u.pair(kToken, "busy");
        u.drain(100);
        rig.server.setLanes(bodyOf("kbig", 16000000), "kbig", "song_a", "keys");
        check(! u.until("lanesBegin", 2000).isVoid(), "11: the 16 MB body starts");
        u.until("lanesPart", 1000);
        const double t0 = nowMs();
        u.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 2 }, { "t0", 1.0 } }));
        const auto reply = u.until("time", 2000);
        const double timeMs = nowMs() - t0;
        const double s0 = nowMs();
        rig.server.setTransport(pushOf(60.0, false));
        var seek;
        for (int i = 0; i < 50 && seek.isVoid(); ++i) { const auto m = u.until("transport", 200); if (m["reason"].toString() == "seek") seek = m; }
        const double seekMs = nowMs() - s0;
        check(! reply.isVoid() && timeMs < 20.0, "11: a time reply arrives in under 20 ms with 16 MB in flight (" + String(timeMs, 1) + " ms)");
        check(! seek.isVoid() && seekMs < 20.0, "11: a seek transport arrives in under 20 ms with 16 MB in flight (" + String(seekMs, 1) + " ms)");
    }

    // 14, 15: lanes and moods
    {
        Rig rig;
        rig.server.limits.lanesPartChars = 64;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        // a "›" at a part boundary
        std::string body = "{\"schema\":\"strukture.lanes.1\",\"kind\":\"keys\",\"version\":\"kA\",\"keysVersion\":\"kA\",\"x\":\"";
        while (body.size() < 63) body += 'a';
        body += "\xe2\x80\xba";
        body += "\",\"y\":\"after\"}";
        rig.server.setLanes(String::fromUTF8(body.data(), static_cast<int>(body.size())), "kA", "song_a", "keys");
        FakeUnreal u;
        u.connect(rig.port());
        u.pair(kToken, "lanes");
        const auto begin = u.until("lanesBegin", 1000);
        std::string joined;
        int parts = 0;
        for (;;) {
            const auto m = u.next(1000);
            if (m.isVoid() || m["type"].toString() == "lanesEnd") break;
            if (m["type"].toString() != "lanesPart") continue;
            joined += m["data"].toString().toStdString();
            ++parts;
        }
        check(static_cast<int>(begin["parts"]) == parts && parts >= 2 && joined == body && static_cast<int>(begin["bytes"]) == static_cast<int>(body.size()),
              U("14: the parts concatenate to the body byte for byte (a \xe2\x80\xba at a part boundary)"));
        rig.server.setLanes(String::fromUTF8(body.data(), static_cast<int>(body.size())), "kA", "song_a", "keys");
        check(u.until("lanesBegin", 300).isVoid(), "14: the same version again sends nothing");
        u.send(obj({ { "v", 1 }, { "type", "lanesRequest" }, { "id", "l1" }, { "kind", "keys" }, { "have", "kA" } }));
        const auto same = u.until("lanesUnchanged", 1000);
        check(same["id"].toString() == "l1" && same["version"].toString() == "kA", "14: lanesRequest with the current version: lanesUnchanged");
        // baked: the primary only
        FakeUnreal w;
        w.connect(rig.port());
        w.pair(kToken, "lanes-watcher");
        w.drain(200);
        rig.server.setLanes(String(bodyOf("vB", 50, "baked")), "vB", "song_a", "baked");
        check(u.until("lanesBegin", 1000)["kind"].toString() == "baked", "14: the baked body goes to the primary");
        check(w.until("lanesBegin", 300).isVoid(), "14: and not to a watcher");
        const auto big = rig.server.setLanes(String(bodyOf("kHuge", 17 * 1024 * 1024)), "kHuge", "song_a", "keys");
        check(! static_cast<bool>(big["ok"]) && big["error"].toString() == "too-big" && hasEvent(rig.server, "over the 16 MB"), "14: a 17 MB body is refused too-big, with the event");
        const auto nl = rig.server.setLanes("{\"a\":\n1}", "kN", "song_a", "keys");
        check(! static_cast<bool>(nl["ok"]) && nl["error"].toString() == "newline", "14: a body with a raw newline is refused");
        // 15. moods: after setMoods
        rig.server.setMoods(U("[{\"id\":\"m\",\"name\":\"Chaos \xe2\x80\xba\",\"weight\":0.5}]"), "mX", "song_a", "kA");
        const auto moods = u.until("moods", 1000);
        check(moods["version"].toString() == "mX" && moods["moods"][0]["name"].toString() == U("Chaos \xe2\x80\xba"), "15: a moods message after setMoods");
        // the same moods for a lane edit (a new keys body) and for another song: the line names them, so it goes again
        const String sameMoods = U("[{\"id\":\"m\",\"name\":\"Chaos \xe2\x80\xba\",\"weight\":0.5}]");
        juce::Thread::sleep(120);                     // past the 10 a second cap
        rig.server.setMoods(sameMoods, "mX", "song_a", "kA2");
        const auto edited = u.until("moods", 1000);
        check(edited["version"].toString() == "mX" && edited["keysVersion"].toString() == "kA2" && edited["song"].toString() == "song_a",
              "15: the same moods version with a new keysVersion is a new moods message (it names the keys body it was cut for)");
        juce::Thread::sleep(120);
        rig.server.setMoods(sameMoods, "mX", "song_b", "kB");
        const auto other = u.until("moods", 1000);
        check(other["keysVersion"].toString() == "kB" && other["song"].toString() == "song_b", "15: and with another song, the message names that song");
        rig.server.setMoods(sameMoods, "mX", "song_b", "kB");
        check(u.until("moods", 300).isVoid(), "15: the very same moods, keys body and song again send nothing");
        FakeUnreal late;
        late.connect(rig.port());
        late.pair(kToken, "moods-late", "watcher");
        const auto fresh = late.until("moods", 1000);
        check(fresh["keysVersion"].toString() == "kB" && fresh["song"].toString() == "song_b", "15: a new connection gets the latest moods line");
        // the moods go in one line: with its head that line is at most 1 MiB, what every client must accept
        const size_t room = rig.server.limits.maxSendLineBytes;
        const auto moodsOf = [](size_t bytes) {
            std::string s = "[{\"id\":\"big\",\"pad\":\"";
            s.append(bytes - s.size() - 4, 'p');
            s += "\"}]";
            return String::fromUTF8(s.data(), static_cast<int>(s.size()));
        };
        const auto over = rig.server.setMoods(moodsOf(room - 20), "mBig", "song_b", "kB");
        check(! static_cast<bool>(over["ok"]) && over["error"].toString() == "too-big" && hasEvent(rig.server, "the bridge sends in one line"),
              "15: moods whose line would pass 1 MiB (the array alone just under it) are refused too-big, with the event");
        check(u.until("moods", 300).isVoid(), "15: and nothing goes out");
        juce::Thread::sleep(120);
        const auto fits = rig.server.setMoods(moodsOf(room - 200), "mFit", "song_b", "kB");
        std::string line;
        bool got = false;
        const double end = nowMs() + 3000;
        while (! got && nowMs() < end && u.readLine(line, 1000)) got = line.find("\"type\":\"moods\"") != std::string::npos;
        check(static_cast<bool>(fits["ok"]) && got && line.size() + 1 <= room, "15: moods that fit go as one line of at most 1 MiB");
    }
    {
        // 14: a newer body while one is in flight; 15: moods latest-wins on a slow reader
        Rig rig;
        rig.server.limits.lanesPartChars = 4096;
        rig.server.limits.stallSec = 30.0;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal u;
        u.connect(rig.port(), 8192);
        u.pair(kToken, "slow-lanes");
        u.drain(100);
        rig.server.setLanes(String(bodyOf("kOld", 3 * 1024 * 1024)), "kOld", "song_a", "keys");
        juce::Thread::sleep(300);                     // the old body is part-way out, the reader is not reading
        rig.server.setMoods("[{\"id\":\"a\"}]", "mA", "song_a", "kOld");
        juce::Thread::sleep(60);
        rig.server.setMoods("[{\"id\":\"b\"}]", "mB", "song_a", "kOld");
        juce::Thread::sleep(60);
        rig.server.setMoods("[{\"id\":\"c\"}]", "mC", "song_a", "kOld");
        rig.server.setLanes(String(bodyOf("kNew", 1000)), "kNew", "song_a", "keys");
        juce::Thread::sleep(300);                     // past the moods cap (10 a second): mC waits in the slot
        bool oldAborted = false, newBegun = false, newEnded = false, sawB = false, sawC = false;
        String lastMoods;
        const double end = nowMs() + 10000;
        while (nowMs() < end && ! newEnded) {
            const auto m = u.next(500);
            if (m.isVoid()) continue;
            const auto t = m["type"].toString();
            if (t == "lanesEnd" && m["version"].toString() == "kOld" && static_cast<bool>(m["aborted"])) oldAborted = true;
            if (t == "lanesBegin" && m["version"].toString() == "kNew") newBegun = oldAborted;
            if (t == "lanesEnd" && m["version"].toString() == "kNew") newEnded = true;
            if (t == "moods") { lastMoods = m["version"].toString(); sawB = sawB || lastMoods == "mB"; sawC = sawC || lastMoods == "mC"; }
        }
        check(oldAborted && newBegun && newEnded, "14: a newer keys body while one is in flight: lanesEnd aborted, then the new one");
        check(sawC && ! sawB && lastMoods == "mC", "15: moods are latest-wins on a slow reader");
    }

    // 16, 17: UTF-8 across writes, roles
    {
        Rig rig;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal a;
        a.connect(rig.port());
        a.pair(kToken, "role-a");
        const std::string line = "{\"v\":1,\"type\":\"bindings\",\"rev\":1,\"rows\":[{\"laneId\":\"kt1\",\"lane\":\"Cube \xe2\x80\xba Z\",\"status\":\"ok\"}]}\n";
        const auto cut = line.find("\xe2\x80\xba") + 1;
        a.sendRaw(line.substr(0, cut));
        juce::Thread::sleep(50);
        a.sendRaw(line.substr(cut));
        waitFor([&] { return static_cast<bool>(rig.server.take("bindings", "latest")["ok"]); }, 1000);
        const auto took = rig.server.take("bindings", "latest");
        check(took["text"].toString() == String::fromUTF8(line.data(), static_cast<int>(line.size() - 1)), U("16: a \xe2\x80\xba split across two writes is stored exactly"));
        // 17. the same clientId again
        FakeUnreal a2;
        a2.connect(rig.port());
        a2.pair(kToken, "role-a");
        check(a.until("bye", 1000)["reason"].toString() == "replaced", "17: the same clientId again: the old one gets bye replaced");
        FakeUnreal b;
        b.connect(rig.port());
        const auto wb = b.pair(kToken, "role-b");
        check(wb["role"].toString() == "watcher" && static_cast<bool>(wb["readOnly"]), "17: a second clientId watches");
        b.send(obj({ { "v", 1 }, { "type", "bindings" }, { "rev", 1 }, { "rows", juce::Array<var>() } }));
        check(b.until("error", 1000)["code"].toString() == "read-only", "17: its bindings get read-only");
        FakeUnreal c;
        c.connect(rig.port());
        c.pair(kToken, "role-c", "watcher");
        FakeUnreal f;
        f.connect(rig.port());
        f.pair(kToken, "role-fake", "primary", true);
        a2.send(obj({ { "v", 1 }, { "type", "bye" }, { "reason", "closing" } }));
        a2.close();
        const auto promoted = b.until("role", 2000);
        check(promoted["role"].toString() == "primary" && promoted["reason"].toString() == "promoted", "17: the primary leaves: the oldest watcher that asked to drive is promoted");
        check(c.until("role", 300).isVoid() && f.until("role", 300).isVoid(), "17: neither a watcher that asked to watch nor a fake is promoted");
        b.send(obj({ { "v", 1 }, { "type", "bye" }, { "reason", "closing" } }));
        b.close();
        juce::Thread::sleep(300);
        const auto st = rig.server.status(0);
        check(st["primary"].isVoid() && hasEvent(rig.server, "never promoted"), "17: with only a watcher and a fake left, no primary (and the LOG says so)");
        // a fake primary is demoted when a real Unreal asks to drive
        FakeUnreal f2;
        f2.connect(rig.port());
        const auto wf = f2.pair(kToken, "fake-2", "primary", true);
        juce::ignoreUnused(wf);
        FakeUnreal real;
        real.connect(rig.port());
        const auto wr = real.pair(kToken, "real-1");
        check(wr["role"].toString() == "primary", "17: a real Unreal takes the panel from a fake primary");
        check(wf["role"].toString() == "primary" && f2.until("role", 1000)["reason"].toString() == "taken-over", "17: the fake primary is demoted (role watcher, taken-over)");
        FakeUnreal taker;
        taker.connect(rig.port());
        const auto wt = taker.pair(kToken, "taker", "primary", false, { { "takeOver", true } });
        check(wt["role"].toString() == "primary" && real.until("role", 1000)["reason"].toString() == "taken-over", "17: takeOver: the old primary gets role watcher, taken-over");
        rig.server.limits.maxWatchers = 6;          // watching now: c, f, f2, real (+ room for 2)
        FakeUnreal w5, w6;
        w5.connect(rig.port()); w5.pair(kToken, "w5", "watcher");
        w6.connect(rig.port()); w6.pair(kToken, "w6", "watcher");
        FakeUnreal over;
        over.connect(rig.port());
        const auto busy = over.pair(kToken, "w7", "watcher");
        check(busy["code"].toString() == "busy" && over.eof(1000), "17: one watcher over the limit gets busy");
        // the watchers are full: a takeOver would move the primary to watch as one too many - refused busy instead
        FakeUnreal grab;
        grab.connect(rig.port());
        const auto refused = grab.pair(kToken, "grab", "primary", false, { { "takeOver", true } });
        const auto afterGrab = rig.server.status(0);
        check(refused["code"].toString() == "busy" && grab.eof(1000) && afterGrab["primary"]["clientId"].toString() == "taker"
              && afterGrab["watchers"].getArray()->size() == rig.server.limits.maxWatchers,
              "17: with the watchers full, a takeOver is refused busy: the primary keeps the panel, still 6 watchers");
        // takeOver in a heartbeat hello: it acts when it turns true
        taker.drain(100);
        real.drain(100);
        real.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "real-1" }, { "takeOver", true } }));
        const auto tookOver = real.until("role", 1000);
        const auto lost = taker.until("role", 1000);
        check(tookOver["role"].toString() == "primary" && tookOver["reason"].toString() == "took-over" && lost["role"].toString() == "watcher"
              && lost["reason"].toString() == "taken-over" && roleOf(rig.server, "real-1") == "primary",
              "17: a watcher's heartbeat hello with takeOver:true makes it the primary (role took-over), the old one watches (taken-over)");
        real.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "real-1" }, { "takeOver", true } }));
        taker.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "taker" }, { "takeOver", true } }));   // it said true at pairing
        check(real.until("role", 300).isVoid() && taker.until("role", 300).isVoid() && roleOf(rig.server, "real-1") == "primary",
              "17: a takeOver left on does nothing more");
        taker.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "taker" }, { "takeOver", false } }));
        taker.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "taker" }, { "takeOver", true } }));
        check(taker.until("role", 1000)["role"].toString() == "primary" && real.until("role", 1000)["reason"].toString() == "taken-over"
              && hasEvent(rig.server, "took over from"),
              "17: false, then true again: it takes the panel back, and the LOG says so");
    }

    // 17. TEST LIVE's "not drawing" LOG line: only of a primary that follows and says it applies the lanes - Follow off is
    // "stopped following", never "the editor is busy", and it drops a warning given (no "draws again"), so a stall is said again
    {
        Rig rig;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal u;
        u.connect(rig.port());
        check(u.pair(kToken, "follow")["type"].toString() == "welcome", "17: a primary pairs for the drawing check");
        rig.server.setLive(true, "operator");
        const auto beat = [&u](bool following, double appliedAgoMs) {
            u.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "follow" }, { "live", true }, { "following", following }, { "appliedAgoMs", appliedAgoMs } }));
        };
        const String busy = "has not drawn the lanes";
        beat(true, 16.0);
        juce::Thread::sleep(150);
        beat(false, 9000.0);                              // Follow off: it applies nothing, its last apply only grows older
        const bool saidBusy = waitFor([&] { return hasEvent(rig.server, busy); }, 600);
        check(! saidBusy && hasEvent(rig.server, "stopped following"), "17: Follow off with an old last apply is \"stopped following\", never \"has not drawn the lanes\"");
        beat(true, 9000.0);                               // following, live, stalled: the editor is busy
        check(waitFor([&] { return countEvents(rig.server, busy) == 1; }, 1000), "17: following and live with a 9 s old apply: \"has not drawn the lanes\"");
        beat(false, 9000.0);
        juce::Thread::sleep(300);
        check(! hasEvent(rig.server, "draws the lanes again"), "17: Follow off while not drawing drops the warning without \"draws the lanes again\"");
        beat(true, 9000.0);
        check(waitFor([&] { return countEvents(rig.server, busy) == 2; }, 1000), "17: Follow on again, still stalled: said again");
    }

    // 30. APPLIED is judged on the stretch of the playhead line the hello was applied on: one from before a seek is not set
    // against the position after it, one that may not have had the jump yet says nothing, one from before a rate step is
    // not set against the newer anchor
    {
        Rig rig;
        std::atomic<double> mono { 5000.0 };
        rig.server.monoClock = [&mono] { return mono.load(); };
        rig.start();
        rig.server.setTransport(pushOf(40.0, true));
        FakeUnreal u;
        u.connect(rig.port());
        check(u.pair(kToken, "applied")["type"].toString() == "welcome", "30: a primary pairs (playing at 40 s, frozen clock)");
        int beats = 0;
        // one heartbeat; its appliedAgoMs marks it, so the status read is of this one (the clock is frozen)
        const auto applied = [&](double appliedMono, double appliedPos, const String& song = "song_a") {
            const double mark = 16.0 + ++beats;
            u.send(obj({ { "v", 1 }, { "type", "hello" }, { "clientId", "applied" }, { "live", true }, { "following", true }, { "playing", true },
                         { "song", song }, { "appliedMonoSec", appliedMono }, { "appliedPositionSec", appliedPos }, { "appliedAgoMs", mark } }));
            waitFor([&] { return std::abs(static_cast<double>(rig.server.status(0)["primary"]["appliedAgoMs"]) - mark) < 1e-6; }, 1000);
        };
        const auto err = [&] { return rig.server.status(0)["primary"]["appliedErrMs"]; };
        mono = 5001.0;
        rig.server.setTransport(pushOf(41.0, true));
        applied(5000.99, 40.9905);
        check(isNum(err()) && std::abs(static_cast<double>(err()) - 0.5) < 1e-6, "30: playing on the line, 0.5 ms ahead: APPLIED 0.5 ms");
        mono = 5001.2;
        rig.server.setTransport(pushOf(100.0, true));           // seek 100 while playing
        mono = 5001.6;
        check(isNum(err()) && std::abs(static_cast<double>(err()) - 0.5) < 1e-6,
              "30: after a seek, the hello applied before it is judged on the line it was applied on - not -59 s (" + err().toString() + ")");
        applied(5001.25, 41.25);                                // 50 ms after the seek, Unreal still on the old line
        check(err().isVoid(), "30: a hello applied within 0.5 s of the seek may not have had it yet: no APPLIED (" + err().toString() + ")");
        applied(5001.75, 100.551);
        check(isNum(err()) && std::abs(static_cast<double>(err()) - 1.0) < 1e-6, "30: once the seek has settled, APPLIED is the error again (1 ms)");
        applied(5001.75, 100.551, "song_b");
        check(err().isVoid(), "30: a hello of another song: no APPLIED");
        mono = 5002.0;
        rig.server.setTransport(pushOf(100.8, true, 1.02));     // a TEMPO step: the anchor moves, no jump
        applied(5001.9, 100.7);
        check(isNum(err()) && std::abs(static_cast<double>(err())) < 1e-6,
              "30: a hello applied before a rate step is judged on the line before it - 0 ms, not -100 ms (" + err().toString() + ")");
        applied(5002.05, 100.852);                              // 100.8 + 0.05 s x 1.02 = 100.851
        check(isNum(err()) && std::abs(static_cast<double>(err()) - 1.0) < 1e-6, "30: and one after it on the new rate (1 ms)");
        applied(4990.0, 30.0);
        check(err().isVoid(), "30: a hello applied before every stretch kept: no APPLIED");
        rig.server.setTransport(pushOf(100.8, false, 1.02));
        check(err().isVoid(), "30: paused: no APPLIED");
    }

    // 18, 19, 20, 21: limits, requests, a slow client, a reset mid-write
    {
        Rig rig;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        {
            FakeUnreal u;
            u.connect(rig.port());
            u.pair(kToken, "limits");
            u.sendRaw("{\"v\":1,\"type\":\"x\",\"pad\":\"" + std::string(4u << 20, 'p') + "\"}\n");
            check(u.until("error", 3000)["code"].toString() == "too-big" && u.eof(2000), "18: after pairing a line over 4 MB gets too-big and EOF");
        }
        {
            FakeUnreal u;
            u.connect(rig.port());
            u.pair(kToken, "nested");
            std::string deep = "{\"a\":";
            deep.append(8u << 20, '[');
            u.sendRaw(deep + "\n");
            const auto e = u.until("error", 5000);
            u.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 5 }, { "t0", 1.0 } }));
            check(e["code"].toString() == "bad-json" && ! static_cast<bool>(e["fatal"]) && ! u.until("time", 2000).isVoid(),
                  "18: an 8 MB nested line gets bad-json, and the process and the connection live on");
            std::string quoted = "{\"a\":'\"',\"b\":";
            quoted.append(3u << 20, '[');
            u.sendRaw(quoted + "\n");
            const auto q = u.until("error", 5000);
            u.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 6 }, { "t0", 1.0 } }));
            check(q["code"].toString() == "bad-json" && ! u.until("time", 2000).isVoid(),
                  "18: {\"a\":'\"',\"b\":[[[... 3 MB deep after pairing gets bad-json - it was a stack overflow");
            std::string overlong = "{\"a\":";
            for (int i = 0; i < 1500000; ++i) overlong += "\xc1\x9b";
            u.sendRaw(overlong + "\n");
            const auto o = u.until("error", 5000);
            u.send(obj({ { "v", 1 }, { "type", "time" }, { "id", 7 }, { "t0", 1.0 } }));
            check(o["code"].toString() == "bad-json" && ! u.until("time", 2000).isVoid(),
                  "18: {\"a\": and 1 500 000 overlong '[' (C1 9B, JUCE reads '[') after pairing gets bad-json - it was a stack overflow");
            for (int i = 0; i < 5; ++i) u.sendRaw("not json\n");
            bool fatal = false;
            for (int i = 0; i < 6 && ! fatal; ++i) { const auto m = u.until("error", 1000); fatal = static_cast<bool>(m["fatal"]); }
            check(fatal && u.eof(2000), "18: five lines in a row that are not JSON close the connection");
        }
        // 19. requests
        check(rig.server.request("inspectRequest", obj({})) ["code"].toString() == "no-unreal", "19: no primary: no-unreal");
        FakeUnreal p;
        p.connect(rig.port());
        p.pair(kToken, "requests");
        auto r = rig.server.request("inspectRequest", obj({ { "filter", "" }, { "maxProperties", 100 } }));
        const auto ir = p.until("inspectRequest", 1000);
        check(static_cast<bool>(r["ok"]) && ir["id"].toString() == r["id"].toString() && static_cast<int>(ir["maxProperties"]) == 100, "19: the primary gets the inspect request with the id");
        p.send(obj({ { "v", 1 }, { "type", "inspect" }, { "id", ir["id"] }, { "ok", true }, { "actors", juce::Array<var> { obj({ { "name", "Cube" } }) } } }));
        waitFor([&] { return rig.server.status(0)["summaries"]["inspect"].isObject(); }, 1000);
        const auto st1 = rig.server.status(0);
        check(static_cast<int>(st1["summaries"]["inspect"]["actors"]) == 1 && static_cast<bool>(rig.server.take("inspect", r["id"].toString())["ok"])
              && st1["requests"][0]["state"].toString() == "done", "19: its reply updates summaries.inspect, take() returns it, the request is done");
        // parts
        r = rig.server.request("inspectRequest", obj({}));
        const auto id2 = p.until("inspectRequest", 1000)["id"];
        const std::string inner = "{\"v\":1,\"type\":\"inspect\",\"ok\":true,\"actors\":[{\"name\":\"A\"},{\"name\":\"B\"}]}";
        p.send(obj({ { "v", 1 }, { "type", "inspectBegin" }, { "id", id2 }, { "bytes", static_cast<int>(inner.size()) }, { "parts", 2 } }));
        p.send(obj({ { "v", 1 }, { "type", "inspectPart" }, { "id", id2 }, { "i", 0 }, { "data", String(inner.substr(0, 20)) } }));
        p.send(obj({ { "v", 1 }, { "type", "inspectPart" }, { "id", id2 }, { "i", 1 }, { "data", String(inner.substr(20)) } }));
        p.send(obj({ { "v", 1 }, { "type", "inspectEnd" }, { "id", id2 } }));
        check(waitFor([&] { return static_cast<int>(rig.server.status(0)["summaries"]["inspect"]["actors"]) == 2; }, 1000), "19: an inspect in parts is taken");
        // no answer
        r = rig.server.request("inspectRequest", obj({}));
        const String silentId = r["id"].toString();
        const bool timedOut = waitFor([&] {
            const auto statusNow = rig.server.status(0);
            if (const auto* list = statusNow["requests"].getArray())
                for (const auto& q : *list) if (q["id"].toString() == silentId) return q["state"].toString() == "failed" && q["code"].toString() == "timeout";
            return false; }, 2000);
        check(timedOut && hasEvent(rig.server, "did not answer RE-READ"), "19: no reply: failed timeout, and the event");
        if (! timedOut) std::cerr << silentId << " " << juce::JSON::toString(rig.server.status(0)["requests"], true).toStdString() << std::endl;
        // bake
        r = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Test" }, { "lanesVersion", "v1" } }));
        const auto busy = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Test" }, { "lanesVersion", "v1" } }));
        check(busy["code"].toString() == "busy", "19: a second bakeRequest while one runs: busy");
        const auto bakeId = p.until("bakeRequest", 1000)["id"];
        p.send(obj({ { "v", 1 }, { "type", "bakeProgress" }, { "id", bakeId }, { "progress", 0.5 }, { "stage", "baking" } }));
        check(waitFor([&] { return rig.server.status(0)["requests"].getArray()->getLast()["state"].toString() == "progress"; }, 1000), "19: bakeProgress: progress");
        p.send(obj({ { "v", 1 }, { "type", "bakeReport" }, { "id", bakeId }, { "ok", true }, { "worst", obj({ { "maxError", 4.5e-8 } }) } }));
        check(waitFor([&] { return std::abs(static_cast<double>(rig.server.status(0)["summaries"]["bake"]["worstError"]) - 4.5e-8) < 1e-15; }, 1000),
              "19: bakeReport: done, summaries.bake.worstError");
        // openAsset and its ack
        r = rig.server.request("openAsset", obj({ { "assetPath", "/Game/StruKture/X" } }));
        const auto oa = p.until("openAsset", 1000);
        p.send(obj({ { "v", 1 }, { "type", "ack" }, { "id", oa["id"] }, { "ok", true } }));
        check(waitFor([&] { return rig.server.status(0)["requests"].getArray()->getLast()["state"].toString() == "done"; }, 1000), "19: an ack answers openAsset");
        // a bakeCancel's ok ack ends the bake it names: cancelled at once, so BAKE is free again; the plugin's own
        // bakeReport "cancelled" after it changes nothing
        {
            const auto stateOf = [&rig](const String& id) {
                const auto statusNow = rig.server.status(0);
                if (const auto* list = statusNow["requests"].getArray())
                    for (const auto& q : *list) if (q["id"].toString() == id) return q["state"].toString() + "/" + q["code"].toString();
                return String("missing");
            };
            const String doomed = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Cancel" }, { "lanesVersion", "v1" } }))["id"].toString();
            p.until("bakeRequest", 1000);
            rig.server.request("bakeCancel", obj({ { "bake", doomed } }));
            const auto bc = p.until("bakeCancel", 1000);
            check(stateOf(doomed) == "sent/", "19: a bakeCancel alone leaves the bake running");
            p.send(obj({ { "v", 1 }, { "type", "ack" }, { "id", bc["id"] }, { "ok", true } }));
            // read at the ack itself, well inside the rig's 0.5 s bake idle deadline (which would end the bake as a timeout)
            waitFor([&] { return stateOf(bc["id"].toString()) == "done/"; }, 1000);
            const auto next = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Next" }, { "lanesVersion", "v1" } }));
            check(stateOf(doomed) == "failed/cancelled", "19: an ok ack of a bakeCancel ends the bake it names as cancelled");
            check(static_cast<bool>(next["ok"]), "19: after the cancel's ack BAKE is free again at once");
            const auto nextId = p.until("bakeRequest", 1000)["id"];
            p.send(obj({ { "v", 1 }, { "type", "bakeReport" }, { "id", var(doomed) }, { "ok", false }, { "code", "cancelled" } }));
            p.send(obj({ { "v", 1 }, { "type", "bakeReport" }, { "id", nextId }, { "ok", true } }));
            check(waitFor([&] { return stateOf(nextId.toString()) == "done/"; }, 1000) && stateOf(doomed) == "failed/cancelled",
                  "19: the plugin's bakeReport cancelled after the ack changes nothing");
            // an ack ok:false (no such bake running) leaves the bake as it is
            const String kept = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Kept" }, { "lanesVersion", "v1" } }))["id"].toString();
            p.until("bakeRequest", 1000);
            rig.server.request("bakeCancel", obj({ { "bake", kept } }));
            const auto bc2 = p.until("bakeCancel", 1000);
            p.send(obj({ { "v", 1 }, { "type", "ack" }, { "id", bc2["id"] }, { "ok", false }, { "error", "no bake running" } }));
            check(waitFor([&] { return stateOf(bc2["id"].toString()) == "failed/refused"; }, 1000) && stateOf(kept) == "sent/",
                  "19: a refused bakeCancel leaves the bake running");
            p.send(obj({ { "v", 1 }, { "type", "bakeReport" }, { "id", var(kept) }, { "ok", true } }));
            check(waitFor([&] { return stateOf(kept) == "done/"; }, 1000), "19: ... and its own report ends it");
        }
        // unsolicited answers
        p.send(obj({ { "v", 1 }, { "type", "inspect" }, { "id", var() }, { "ok", true }, { "actors", juce::Array<var>() } }));
        p.send(obj({ { "v", 1 }, { "type", "bakeReport" }, { "id", var() }, { "ok", true } }));
        check(waitFor([&] { const auto s = rig.server.status(0); return s["summaries"]["inspect"]["origin"].toString() == "unreal" && s["summaries"]["bake"]["origin"].toString() == "unreal"; }, 1000),
              "19: an unsolicited inspect and bakeReport are kept with origin unreal");
        p.send(obj({ { "v", 1 }, { "type", "ack" }, { "id", "u999" }, { "ok", true } }));
        check(p.until("error", 1000)["code"].toString() == "unknown-request", "19: an answer to an id nothing waits for: unknown-request");
        // the primary drops mid-bake
        r = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Drop" }, { "lanesVersion", "v1" } }));
        p.until("bakeRequest", 1000);
        p.close();
        check(waitFor([&] { const auto last = rig.server.status(0)["requests"].getArray()->getLast(); return last["state"].toString() == "failed" && last["code"].toString() == "disconnected"; }, 2000)
              && hasEvent(rig.server, "left during BAKE StruKture_Drop"), "19: the primary drops mid-bake: failed disconnected, and the event");
    }
    {
        // 20. a client that stops reading
        Rig rig;
        rig.server.limits.stallSec = 1.5;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal slow;
        slow.connect(rig.port(), 8192);
        slow.pair(kToken, "stopped-reading");
        double worst = 0.0;
        size_t peak = 0;
        for (int i = 0; i < 5; ++i) {
            const auto body = String(bodyOf("k4m" + String(i), 4u << 20));
            double t0 = nowMs();
            rig.server.setLanes(body, "k4m" + String(i), "song_a", "keys");
            worst = std::max(worst, nowMs() - t0);
            t0 = nowMs();
            rig.server.setTransport(pushOf(5.0 + i, false));
            worst = std::max(worst, nowMs() - t0);
            t0 = nowMs();
            rig.server.request("openAsset", obj({ { "assetPath", "/Game/X" } }));
            worst = std::max(worst, nowMs() - t0);
            juce::Thread::sleep(100);
            const auto q = rig.server.status(0)["primary"]["queuedBytes"];
            if (isNum(q)) peak = std::max(peak, static_cast<size_t>(static_cast<juce::int64>(q)));
        }
        check(worst < 5.0, "20: setTransport, setLanes, request each return in under 5 ms while a client stalls (" + String(worst, 2) + " ms)");
        check(peak > 0 && peak <= static_cast<size_t>(4.3 * 1048576), "20: a newer body replaces the older one's queued parts (queued " + String(static_cast<double>(peak) / 1048576.0, 2) + " MB)");
        check(waitFor([&] { return hasEvent(rig.server, "stopped reading"); }, 4000), "20: after the stall limit it is closed, with the stopped reading event");
    }
    {
        // 21. a client that resets mid-write
        Rig rig;
        rig.start();
        FakeUnreal u;
        u.connect(rig.port(), 8192);
        u.pair(kToken, "reset");
        rig.server.setLanes(String(bodyOf("kreset", 4u << 20)), "kreset", "song_a", "keys");
        u.until("lanesPart", 2000);
        u.close();
        juce::Thread::sleep(300);
        FakeUnreal next;
        next.connect(rig.port());
        check(next.pair(kToken, "after-reset")["type"].toString() == "welcome", "21: a reset mid-write: the process survives and the next one pairs");
    }
    {
        // 19. requests reach Unreal in the order they were made: a bakeCancel never overtakes the bakeRequest it cancels,
        // which waits behind the baked body it names
        Rig rig;
        rig.server.limits.stallSec = 30.0;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal p;
        p.connect(rig.port(), 8192);
        p.pair(kToken, "cancel-order");
        p.drain(100);
        rig.server.setLanes(String(bodyOf("vOrder", 3u << 20, "baked")), "vOrder", "song_a", "baked");
        const auto bake = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Order" }, { "lanesVersion", "vOrder" } }));
        const auto cancel = rig.server.request("bakeCancel", obj({ { "bake", bake["id"] } }));
        juce::Thread::sleep(100);                      // the pump has queued both while the body is still going out
        StringArray order;
        const double end = nowMs() + 15000;
        while (nowMs() < end && ! order.contains("bakeCancel")) {
            const auto m = p.next(1000);
            if (m.isVoid()) continue;
            const auto t = m["type"].toString();
            if ((t == "lanesEnd" && m["version"].toString() == "vOrder") || t == "bakeRequest" || t == "bakeCancel") order.add(t);
        }
        check(static_cast<bool>(bake["ok"]) && static_cast<bool>(cancel["ok"]) && order.joinIntoString(",") == "lanesEnd,bakeRequest,bakeCancel",
              "19: the baked body, its bakeRequest, then the bakeCancel - in that order (" + order.joinIntoString(",") + ")");
    }
    {
        // 19. ... and with a second baked body queued behind the first (a second BAKE's flush, a lanesRequest baked) - the
        // bakeCancel used to look at the last body only, find nothing held there and jump ahead on the control queue
        Rig rig;
        rig.server.limits.stallSec = 30.0;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal p;
        p.connect(rig.port(), 8192);
        p.pair(kToken, "cancel-order-2");
        p.drain(100);
        rig.server.setLanes(String(bodyOf("vFirst", 3u << 20, "baked")), "vFirst", "song_a", "baked");
        const auto bake = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Order2" }, { "lanesVersion", "vFirst" } }));
        juce::Thread::sleep(100);                      // the first body and its bakeRequest are queued
        rig.server.setLanes(String(bodyOf("vSecond", 1u << 20, "baked")), "vSecond", "song_a", "baked");
        juce::Thread::sleep(100);                      // the second body is queued behind the first
        const auto cancel = rig.server.request("bakeCancel", obj({ { "bake", bake["id"] } }));
        juce::Thread::sleep(100);
        StringArray order;
        const double end = nowMs() + 15000;
        while (nowMs() < end && ! order.contains("bakeCancel")) {
            const auto m = p.next(1000);
            if (m.isVoid()) continue;
            const auto t = m["type"].toString();
            if (t == "lanesEnd") order.add(m["version"].toString());
            if (t == "bakeRequest" || t == "bakeCancel") order.add(t);
        }
        check(static_cast<bool>(bake["ok"]) && static_cast<bool>(cancel["ok"]) && order.joinIntoString(",") == "vFirst,bakeRequest,vSecond,bakeCancel",
              "19: two baked bodies queued: the first, its bakeRequest, the second, then the bakeCancel (" + order.joinIntoString(",") + ")");
    }
    {
        // 19. a request held behind a baked body that is still going out: its deadline starts when its line goes, so a
        // cancel that works is not reported as unanswered (the 5 s ran from the queueing, the body's transfer included)
        Rig rig;
        auto& L = rig.server.limits;
        L.stallSec = 30.0;
        L.ackSec = 1.0;
        L.bakeIdleSec = 30.0;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal p;
        p.connect(rig.port(), 8192);
        p.pair(kToken, "held-deadline");
        p.drain(100);
        const auto stateOf = [&rig](const String& id) {
            const auto statusNow = rig.server.status(0);
            if (const auto* list = statusNow["requests"].getArray())
                for (const auto& q : *list) if (q["id"].toString() == id) return q["state"].toString() + "/" + q["code"].toString();
            return String("missing");
        };
        rig.server.setLanes(String(bodyOf("vHeld", 3u << 20, "baked")), "vHeld", "song_a", "baked");
        const String bakeId = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Held" }, { "lanesVersion", "vHeld" } }))["id"].toString();
        juce::Thread::sleep(100);
        const String cancelId = rig.server.request("bakeCancel", obj({ { "bake", bakeId } }))["id"].toString();
        juce::Thread::sleep(1600);                     // Unreal reads nothing: the body, the bakeRequest and the cancel wait
        check(stateOf(cancelId) == "sent/" && ! hasEvent(rig.server, "did not answer the BAKE cancel"),
              "19: 1.6 s behind a baked body that has not gone out, a cancel with a 1 s deadline has not timed out (" + stateOf(cancelId) + ")");
        var bc;
        const double end = nowMs() + 15000;
        while (nowMs() < end && bc.isVoid()) {
            const auto m = p.next(1000);
            if (m["type"].toString() == "bakeCancel") bc = m;
        }
        p.send(obj({ { "v", 1 }, { "type", "ack" }, { "id", bc["id"] }, { "ok", true } }));
        check(waitFor([&] { return stateOf(cancelId) == "done/" && stateOf(bakeId) == "failed/cancelled"; }, 2000),
              "19: read at last, its ok ack is in time: the cancel is done and the bake cancelled (" + stateOf(cancelId) + ", " + stateOf(bakeId) + ")");
    }
    {
        // 19. an ack after the deadline still counts, and the LOG says it came late: a bakeCancel's ends its bake
        Rig rig;
        rig.server.limits.bakeIdleSec = 30.0;          // ackSec stays 0.3 s
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal p;
        p.connect(rig.port());
        p.pair(kToken, "late-ack");
        const auto stateOf = [&rig](const String& id) {
            const auto statusNow = rig.server.status(0);
            if (const auto* list = statusNow["requests"].getArray())
                for (const auto& q : *list) if (q["id"].toString() == id) return q["state"].toString() + "/" + q["code"].toString();
            return String("missing");
        };
        const String bakeId = rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Late" }, { "lanesVersion", "v1" } }))["id"].toString();
        p.until("bakeRequest", 1000);
        const String cancelId = rig.server.request("bakeCancel", obj({ { "bake", bakeId } }))["id"].toString();
        const auto bc = p.until("bakeCancel", 1000);
        check(waitFor([&] { return stateOf(cancelId) == "failed/timeout"; }, 2000) && hasEvent(rig.server, "did not answer the BAKE cancel"),
              "19: a cancel unanswered past its deadline: failed timeout, and the LOG says so");
        p.send(obj({ { "v", 1 }, { "type", "ack" }, { "id", bc["id"] }, { "ok", true } }));
        check(waitFor([&] { return stateOf(cancelId) == "done/" && stateOf(bakeId) == "failed/cancelled"; }, 2000)
              && hasEvent(rig.server, "answered the BAKE cancel after the 0.3 s deadline") && hasEvent(rig.server, "BAKE StruKture_Late is cancelled"),
              "19: its ok ack after the deadline still ends the bake as cancelled (BAKE is free), and the LOG says it came late");
        check(static_cast<bool>(rig.server.request("bakeRequest", obj({ { "assetName", "StruKture_Again" }, { "lanesVersion", "v1" } }))["ok"]),
              "19: ... so the next BAKE is taken at once");
        const String openId = rig.server.request("openAsset", obj({ { "assetPath", "/Game/StruKture/X" } }))["id"].toString();
        const auto oa = p.until("openAsset", 1000);
        waitFor([&] { return stateOf(openId) == "failed/timeout"; }, 2000);
        p.send(obj({ { "v", 1 }, { "type", "ack" }, { "id", oa["id"] }, { "ok", false }, { "error", "no such asset" } }));
        check(waitFor([&] { return stateOf(openId) == "failed/refused" && hasEvent(rig.server, "answered OPEN IN UNREAL after the 0.3 s deadline: no such asset"); }, 2000),
              "19: a late ack ok:false of OPEN IN UNREAL: refused, and the LOG says it came late with Unreal's reason");
    }
    {
        // 29. Allow routed computers switched off closes what came through a router or VPN - now, not on its next reconnect
        Rig rig;
        rig.server.peerRule = [](const String&, const String&, bool allowRouted) { return allowRouted; };   // every peer counts as routed
        BridgeConfig cfg;
        cfg.port = 0;
        cfg.interfaceAddress = "127.0.0.1";
        cfg.beacon = false;
        cfg.allowRouted = true;
        cfg.project = "Golden";
        String err;
        check(rig.server.start(cfg, err), "29: starts with Allow routed computers on");
        rig.server.setTransport(pushOf(5.0, false));
        FakeUnreal routed;
        routed.connect(rig.port());
        check(routed.pair(kToken, "routed")["type"].toString() == "welcome", "29: a routed Unreal pairs while it is on");
        FakeUnreal pairing;
        pairing.connect(rig.port());                   // connected, not paired yet
        juce::Thread::sleep(50);
        routed.drain(100);
        cfg.allowRouted = false;
        rig.server.reconfigure(cfg);
        const auto e = routed.until("error", 1000);
        check(e["code"].toString() == "auth-network" && static_cast<bool>(e["fatal"]) && routed.eof(2000) && hasEvent(rig.server, "Allow routed computers is off now"),
              "29: switched off: the paired routed Unreal gets auth-network (fatal) and is closed, and the LOG says so");
        check(pairing.next(1000)["code"].toString() == "auth-network", "29: one still pairing is closed the same way");
        FakeUnreal again;
        again.connect(rig.port());
        check(again.next(1000)["code"].toString() == "auth-network" && again.eof(2000), "29: and a new one is refused at accept");
    }

    // 17. the pairing LOG line reads cleanly: a version after its name, a field that is no version not dressed up as one
    {
        Rig rig;
        rig.start();
        FakeUnreal fake;
        fake.connect(rig.port());
        fake.pair(kToken, "fake-line", "primary", true, { { "app", "StruKture fake Unreal" }, { "plugin", "unreal_bridge_fake 1" }, { "engine", "none" },
                                                          { "host", "coles_server" }, { "project", "StruKture fake" }, { "level", "/Game/StruKtureFake/FakeLevel" } });
        check(hasEvent(rig.server, U("paired and drives the panel: \"coles_server\" \xc2\xb7 StruKture fake \xc2\xb7 /Game/StruKtureFake/FakeLevel \xc2\xb7 unreal_bridge_fake 1 \xe2\x80\x94 a TEST CLIENT")),
              "17: the fake's pairing line: no \"Unreal none\", and its plugin field once (it read StruKture fake Unreal unreal_bridge_fake 1)");
        fake.close();
        FakeUnreal real;
        real.connect(rig.port());
        real.pair(kToken, "real-line", "primary", false, { { "plugin", "1.2.0" }, { "host", "STAGE-PC" } });
        check(waitFor([&] { return hasEvent(rig.server, U("paired and drives the panel: \"STAGE-PC\" \xc2\xb7 Golden \xc2\xb7 /Game/Maps/Main \xc2\xb7 Unreal 5.8.3 \xc2\xb7 StruKture Link 1.2.0")); }, 1000),
              "17: StruKture Link's line: Unreal 5.8.3, then StruKture Link 1.2.0");
    }

    // 22. audio
    {
        Rig rig;
        rig.start();
        rig.server.setTransport(pushOf(5.0, false));
        const auto file = rig.dir.getChildFile("song.mp3");
        juce::MemoryBlock data(300000);
        for (size_t i = 0; i < data.getSize(); ++i) static_cast<uint8_t*>(data.getData())[i] = static_cast<uint8_t>((i * 7) % 256);
        file.replaceWithData(data.getData(), data.getSize());
        const auto sha = juce::SHA256(data.getData(), data.getSize()).toHexString();
        const auto offer = [&](const String& song, const String& path, const String& digest, int size) {
            rig.server.offerAudio(var(juce::Array<var> { obj({ { "song", song }, { "path", path }, { "sha256", digest }, { "size", size }, { "name", "Song.mp3" } }) }));
        };
        offer("s1", file.getFullPathName(), sha, 300000);
        FakeUnreal u;
        u.connect(rig.port());
        u.pair(kToken, "audio");
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a1" }, { "song", "s1" }, { "offset", 0 } }));
        const auto begin = u.until("audioBegin", 3000);
        juce::MemoryOutputStream got;
        var end;
        while (end.isVoid()) {
            const auto m = u.next(2000);
            if (m.isVoid()) break;
            if (m["type"].toString() == "audioChunk") juce::Base64::convertFromBase64(got, m["data"].toString());
            if (m["type"].toString() == "audioEnd") end = m;
        }
        check(begin["mime"].toString() == "audio/mpeg" && static_cast<int>(begin["size"]) == 300000 && begin["sha256"].toString() == sha
              && got.getDataSize() == data.getSize() && std::memcmp(got.getData(), data.getData(), data.getSize()) == 0 && end["sha256"].toString() == sha,
              "22: audioBegin, the chunks, audioEnd: the bytes match");
        offer("s1", file.getFullPathName(), String::repeatedString("0", 64), 300000);
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a2" }, { "song", "s1" } }));
        check(u.until("error", 3000)["code"].toString() == "audio-changed", "22: a wrong sha256: audio-changed");
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a3" }, { "song", "nope" } }));
        check(u.until("error", 2000)["code"].toString() == "no-audio", "22: a song not offered: no-audio");
        offer("s2", rig.dir.getChildFile("gone.mp3").getFullPathName(), sha, 300000);
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a4" }, { "song", "s2" } }));
        check(u.until("error", 2000)["code"].toString() == "audio-missing", "22: a deleted file: audio-missing");
        offer("s1", file.getFullPathName(), sha, 300000);
        rig.server.setShowRunning("Art-Net timecode out is sending");
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a5" }, { "song", "s1" } }));
        const auto refusedNow = u.until("error", 2000);
        check(refusedNow["code"].toString() == "show-running", "22: while the show runs: show-running");
        // it names what sends the show, in the error and in the LOG (it blamed "ROUTING streams or the transport plays"
        // while a held timecode frame was the cause)
        check(refusedNow["message"].toString() == U("StruKture is sending the show (Art-Net timecode out is sending) \xe2\x80\x94 ask for the audio again once it is stopped")
              && hasEvent(rig.server, "while the show runs (Art-Net timecode out is sending)"),
              "22: the refusal and its LOG line name the cause: Art-Net timecode out is sending");
        rig.server.setShowRunning({});
        rig.server.setTransport(pushOf(5.0, true));
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a5b" }, { "song", "s1" } }));
        check(u.until("error", 2000)["message"].toString().startsWith("StruKture is sending the show (the transport plays)"), "22: a playing transport is named so");
        rig.server.setTransport(pushOf(5.0, false));
        rig.server.limits.audioRate = 100000.0;      // slow enough to interrupt
        rig.server.limits.audioChunkBytes = 16384;
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a6" }, { "song", "s1" } }));
        u.until("audioChunk", 3000);
        rig.server.setShowRunning("ROUTING streams");
        const auto aborted = u.until("audioEnd", 3000);
        check(static_cast<bool>(aborted["aborted"]) && aborted["reason"].toString() == "show-running", "22: the show starts mid-transfer: audioEnd aborted show-running");
        check(waitFor([&] { return hasEvent(rig.server, "the show started (ROUTING streams)"); }, 1000), "22: and the LOG names what started it");
        rig.server.setShowRunning({});
        u.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "a7" }, { "song", "s1" } }));
        u.until("audioChunk", 3000);
        u.send(obj({ { "v", 1 }, { "type", "audioCancel" }, { "id", "a7" } }));
        const auto cancelled = u.until("audioEnd", 3000);
        bool noMoreChunks = true;
        for (const auto& m : u.drain(400)) if (m["type"].toString() == "audioChunk") noMoreChunks = false;
        check(cancelled["reason"].toString() == "cancelled" && noMoreChunks, "22: audioCancel stops the chunks");
    }

    // 23, 24: stop, a port clash
    {
        auto rig = std::make_unique<Rig>();
        rig->start();
        const int port = rig->port();
        const auto big = rig->dir.getChildFile("big.wav");
        {
            juce::FileOutputStream out(big);
            out.setPosition(200 * 1024 * 1024 - 1);
            out.writeByte(1);
        }
        rig->server.offerAudio(var(juce::Array<var> { obj({ { "song", "big" }, { "path", big.getFullPathName() }, { "sha256", String::repeatedString("1", 64) },
                                                            { "size", 200 * 1024 * 1024 }, { "name", "big.wav" } }) }));
        FakeUnreal a, b;
        a.connect(port);
        a.pair(kToken, "stop-a");
        b.connect(port);
        b.pair(kToken, "stop-b");
        a.send(obj({ { "v", 1 }, { "type", "audioRequest" }, { "id", "h" }, { "song", "big" } }));
        juce::Thread::sleep(150);                    // the hash is running
        const double t0 = nowMs();
        rig->server.stop("stopped");
        const double took = nowMs() - t0;
        check(took < 20.0, "23: stop() returns in under 20 ms with two clients and a hash running (" + String(took, 2) + " ms)");
        const auto clientSeesStop = [](FakeUnreal& c) {
            bool stopping = false;
            var bye;
            for (int i = 0; i < 50 && bye.isVoid(); ++i) {
                const auto m = c.next(200);
                if (m.isVoid()) break;
                if (m["type"].toString() == "transport" && m["reason"].toString() == "stopping") stopping = true;
                if (m["type"].toString() == "bye") bye = m;
            }
            return stopping && bye["reason"].toString() == "stopped" && c.eof(2000);
        };
        check(clientSeesStop(a) && clientSeesStop(b), "23: both get transport stopping, then bye stopped, then EOF");
        BridgeConfig cfg;
        cfg.port = port;
        cfg.interfaceAddress = "127.0.0.1";
        cfg.beacon = false;
        String err;
        check(rig->server.start(cfg, err), "23: the port takes a new start() at once (" + err + ")");
        rig->server.stop("stopped");
        const double d0 = nowMs();
        rig.reset();
        check(nowMs() - d0 < 1500.0, "23: the reaper finishes and the server goes in under 1.5 s");
    }
    {
        juce::StreamingSocket holder;
        holder.createListener(0, "127.0.0.1");
        const int taken = holder.getBoundPort();
        Rig rig;
        BridgeConfig cfg;
        cfg.port = taken;
        cfg.interfaceAddress = "127.0.0.1";
        String err;
        check(! rig.server.start(cfg, err) && rig.server.status(0)["errorCode"].toString() == "port-in-use" && err.contains(U("Settings \xe2\x80\xba UNREAL BRIDGE")),
              "24: a port another program listens on: port-in-use, saying where to choose another");
        cfg.port = rig.server.limits.beaconPort;
        check(! rig.server.start(cfg, err) && rig.server.status(0)["errorCode"].toString() == "port-reserved", "24: the beacon's port is refused");
        cfg.port = 0;
        cfg.interfaceAddress = "";
        check(! rig.server.start(cfg, err) && rig.server.status(0)["errorCode"].toString() == "no-interface", "24: no network chosen: no-interface");
    }

    // 25, 27: the beacon, a silent client
    {
        Rig rig;
        rig.server.limits.silentSec = 1.0;
        juce::DatagramSocket listen(false);
        listen.bindToPort(rig.server.limits.beaconPort, "127.0.0.1");
        rig.start("127.0.0.1", true);
        char buf[2048];
        var beacon;
        String raw;
        const double end = nowMs() + 1500;
        while (beacon.isVoid() && nowMs() < end) {
            if (listen.waitUntilReady(true, 100) != 1) continue;
            const int n = listen.read(buf, sizeof(buf), false);
            if (n > 0) { raw = String::fromUTF8(buf, n); beacon = juce::JSON::parse(raw); }
        }
        check(beacon["app"].toString() == "StruKture" && static_cast<int>(beacon["bridgePort"]) == rig.port() && beacon["address"].toString() == "127.0.0.1"
              && beacon["version"].toString() == "0.41.0" && beacon["tokenId"].toString() == "260fd394",
              "25: a beacon reaches 127.0.0.1 within 1.5 s: app, bridgePort, address, version, tokenId");
        check(raw.isNotEmpty() && ! raw.contains(kToken) && ! raw.contains(wire::normalizeToken(kToken)) && raw.getNumBytesAsUTF8() < 1200,
              "25: the beacon never carries the token");
        FakeUnreal u;
        u.connect(rig.port());
        u.pair(kToken, "beacon");
        check(waitFor([&] { return std::abs(static_cast<double>(rig.server.status(0)["beacon"]["periodSec"]) - 10.0) < 1e-9; }, 1000),
              "25: with a primary paired the beacon goes every 10 s");
        // 27. that client says nothing more
        check(waitFor([&] { const auto p = rig.server.status(0)["primary"]; return p.isObject() && ! static_cast<bool>(p["connected"]); }, 1000),
              "27: connected turns false once no hello came for helloFreshSec");
        check(u.until("bye", 2000)["reason"].toString() == "silent" && u.eof(2000), "27: nothing heard for silentSec: bye silent, EOF");
        check(waitFor([&] { return hasEvent(rig.server, "nothing heard for"); }, 1000), "27: and the event");
    }

    // 26. ALL ADAPTERS
    {
#if JUCE_WINDOWS
        const bool run = juce::SystemStats::getEnvironmentVariable("STRUKTURE_TEST_ALL_ADAPTERS", "") == "1";
#else
        const bool run = true;
#endif
        if (! run) {
            std::cout << "26: skipped: ALL ADAPTERS listens on 0.0.0.0, which makes Windows ask about the firewall (STRUKTURE_TEST_ALL_ADAPTERS=1 runs it)\n";
        } else {
            Rig rig;
            rig.start("all");
            const auto st = rig.server.status(0);
            FakeUnreal u;
            u.connect(rig.port());
            check(st["listening"][0].toString().startsWith("0.0.0.0:") && u.pair(kToken, "all")["type"].toString() == "welcome",
                  "26: ALL ADAPTERS listens on 0.0.0.0 and a client through 127.0.0.1 pairs");
        }
    }

    // 28. the Python fake against the real server
    {
        const juce::File fake(STRUKTURE_UNREAL_FAKE);
        const auto python = fake.existsAsFile() ? pythonCommand() : String();
        if (! fake.existsAsFile()) std::cout << "28: skipped: no fake client\n";
        else if (python.isEmpty()) std::cout << "28: skipped: no Python\n";
        else {
            Rig rig;
            rig.start();
            rig.server.setTransport(pushOf(12.0, true));
            rig.server.setLanes(String(bodyOf("kfake", 200)), "kfake", "song_a", "keys");
            juce::ChildProcess p;
            const juce::StringArray cmd { python, "-B", fake.getFullPathName(), "--host", "127.0.0.1", "--port", String(rig.port()), "--token", kToken,
                                          "--primary", "--seconds", "2", "--json", "--client-id", "fake-test" };
            String out;
            int code = -1;
            if (p.start(cmd)) {
                std::thread pusher([&] { for (int i = 0; i < 60; ++i) { rig.server.setTransport(pushOf(12.0 + i * 0.05, true)); juce::Thread::sleep(50); } });
                out = p.readAllProcessOutput();
                p.waitForProcessToFinish(20000);
                code = static_cast<int>(p.getExitCode());
                pusher.join();
            }
            juce::StringArray lines;
            lines.addLines(out.trim());
            const auto last = juce::JSON::parse(lines.isEmpty() ? String() : lines[lines.size() - 1]);
            check(code == 0 && static_cast<bool>(last["paired"]) && last["role"].toString() == "primary" && static_cast<int>(last["transports"]) >= 30
                  && static_cast<bool>(last["seqMonotonic"]) && last["lanesVersion"].toString() == "kfake" && static_cast<double>(last["clock"]["rttMs"]) < 20.0,
                  "28: the Python fake pairs, follows 30+ transports with seq rising, holds the lanes version, rtt under 20 ms");
            if (code != 0) std::cerr << out.toStdString() << "\n";
        }
    }

    // 31. the same server as the BLENDER BRIDGE [0.72.0]
    {
        const auto isBlender = BridgeProduct::blender();
        UnrealBridgeServer plain, other(isBlender);
        check(plain.product.defaultPort == 47930 && plain.limits.beaconPort == 47939 && ! plain.product.asks
              && other.product.defaultPort == 47980 && other.limits.beaconPort == 47989 && other.product.asks,
              "31: each product has its own port and beacon port, and only Blender's takes asks");
        check(static_cast<int>(UnrealBridgeServer(isBlender).status(0)["port"]) == 47980 && static_cast<int>(UnrealBridgeServer().status(0)["port"]) == 47930,
              "31: a bridge that never ran names its own port");
        Rig rig(true, isBlender);
        rig.server.limits.askSec = 0.4;
        check(rig.server.request("inspectRequest", obj({}))["code"].toString() == "no-blender", "31: nothing connected: the code is no-blender");
        rig.start();
        rig.server.setLive(true, "operator");
        FakeUnreal b;
        b.connect(rig.port());
        const auto welcome = b.pair(kToken, "blender", "primary", false, { { "engine", "5.2.1" }, { "level", "Scene" }, { "plugin", "0.1.0" } });
        StringArray features;
        if (const auto* f = welcome["features"].getArray()) for (const auto& x : *f) features.add(x.toString());
        check(welcome["type"].toString() == "welcome" && features.contains("ask") && ! features.contains("openAsset"), "31: the welcome offers ask, not openAsset");
        check(hasEvent(rig.server, "Blender 5.2.1") && hasEvent(rig.server, "BLENDER BRIDGE"), "31: the LOG names Blender and its bridge");

        check(static_cast<int>(rig.server.status(0)["revs"]["ask"]) == 0, "31: no ask yet");
        b.send(obj({ { "v", 1 }, { "type", "ask" }, { "id", "q1" }, { "what", "createLanes" }, { "lanes", juce::Array<var> { obj({ { "name", "Cube" }, { "lo", 0.0 } }) } } }));
        check(waitFor([&] { return static_cast<int>(rig.server.status(0)["revs"]["ask"]) == 1; }, 1000), "31: an ask raises revs.ask");
        const auto asks = rig.server.takeAsks();
        const auto ask = asks[0];
        check(asks.size() == 1 && ask["what"].toString() == "createLanes" && ask["body"]["lanes"][0]["name"].toString() == "Cube", "31: the page takes it with its body");
        check(rig.server.takeAsks().size() == 0, "31: and takes it once");
        check(rig.server.answerAsk(ask["key"].toString(), obj({ { "ok", true }, { "type", "nonsense" }, { "created", 1 } })), "31: the page answers it");
        const auto answer = b.until("answer", 1000);
        check(answer["id"].toString() == "q1" && static_cast<bool>(answer["ok"]) && static_cast<int>(answer["created"]) == 1, "31: the plugin gets the answer under its own id");
        check(! rig.server.answerAsk(ask["key"].toString(), obj({ { "ok", true } })), "31: an ask is answered once");
        b.send(obj({ { "v", 1 }, { "type", "ask" }, { "id", "q2" }, { "what", "bake" } }));
        const auto late = b.until("answer", 2000);
        check(late["id"].toString() == "q2" && ! static_cast<bool>(late["ok"]) && late["code"].toString() == "timeout", "31: an ask nobody answers is answered timeout");
        check(rig.server.takeAsks().size() == 0, "31: and is gone");
        b.send(obj({ { "v", 1 }, { "type", "ask" }, { "id", "q3" } }));
        check(b.until("answer", 1000)["code"].toString() == "bad-ask", "31: an ask for nothing is refused");
        for (int i = 0; i < rig.server.limits.maxAsks + 1; ++i) b.send(obj({ { "v", 1 }, { "type", "ask" }, { "id", "many" + String(i) }, { "what", "live" } }));
        check(b.until("answer", 1000)["code"].toString() == "busy", "31: a pile of asks is refused, not kept");

        FakeUnreal w;
        w.connect(rig.port());
        w.pair(kToken, "watching", "watcher");
        w.send(obj({ { "v", 1 }, { "type", "ask" }, { "id", "w1" }, { "what", "live" } }));
        check(w.until("error", 1000)["code"].toString() == "read-only", "31: a watcher asks for nothing");
        FakeUnreal bad;
        bad.connect(rig.port());
        bad.pair("AAAA-BBBB-CCCC-DDDD-EEEE", "bad");
        rig.server.request("bakeRequest", obj({ { "assetName", "x" }, { "lanesVersion", "k" } }));
        juce::Thread::sleep(700);                  // the bake's deadline
        b.close();
        check(waitFor([&] { return hasEvent(rig.server, "left"); }, 2000), "31: Blender leaving is said");
        rig.server.stop("stopped");
        StringArray texts;
        const auto st = rig.server.status(0);
        if (const auto* e = st["events"].getArray()) for (const auto& x : *e) if (x["text"].toString().containsIgnoreCase("unreal")) texts.add(x["text"].toString());
        check(texts.isEmpty(), "31: not one LOG line of the BLENDER BRIDGE names Unreal " + texts.joinIntoString(" | "));

        Rig first;
        first.start();
        FakeUnreal u;
        u.connect(first.port());
        u.pair(kToken, "u");
        u.send(obj({ { "v", 1 }, { "type", "ask" }, { "id", "q" }, { "what", "live" } }));
        check(u.until("answer", 300).isVoid() && first.server.takeAsks().size() == 0 && ! first.server.status(0)["revs"].getDynamicObject()->hasProperty("ask"),
              "31: the UNREAL BRIDGE ignores an ask, and its status is what it was");

        // both at once: each program hears only its own bridge
        Rig second(true, isBlender);
        second.start();
        FakeUnreal b2;
        b2.connect(second.port());
        b2.pair(kToken, "blender");
        second.server.setLive(true, "operator");
        first.server.setTransport(pushOf(3.0, true));
        second.server.setTransport(pushOf(7.0, true));
        check(waitFor([&] { return static_cast<bool>(b2.until("transport", 200)["live"]); }, 2000), "31: both run: TEST LIVE reaches Blender");
        bool unrealLive = false;
        for (int i = 0; i < 5; ++i) unrealLive = unrealLive || static_cast<bool>(u.until("transport", 200)["live"]);
        check(! unrealLive, "31: and not Unreal");
        b2.send(obj({ { "v", 1 }, { "type", "ask" }, { "id", "last" }, { "what", "live" }, { "on", true } }));
        check(waitFor([&] { return static_cast<int>(second.server.status(0)["revs"]["ask"]) == 1; }, 1000), "31: an ask waits");
        second.server.stop("stopped");
        check(second.server.takeAsks().size() == 0, "31: a bridge switched off drops what was asked of it");
        check(b2.until("bye", 1000)["type"].toString() == "bye" && ! u.until("transport", 1000).isVoid() && ! first.server.status(0)["primary"].isVoid(), "31: Blender's bridge stops, Unreal's runs on");
    }

    // 32. the Blender plugin's own connection (blender/strukture_link/link.py, no Blender needed) against the real server
    {
        const juce::File probe(STRUKTURE_BLENDER_PROBE);
        const auto python = probe.existsAsFile() ? pythonCommand() : String();
        if (python.isEmpty()) std::cout << "32: skipped: no probe or no Python\n";
        else {
            Rig rig(true, BridgeProduct::blender());
            rig.server.limits.inspectSec = 5.0;
            rig.start();
            rig.server.setTransport(pushOf(12.0, true));
            rig.server.setLanes(String(bodyOf("kfake", 200)), "kfake", "song_a", "keys");
            const auto audio = rig.dir.getChildFile("tone.wav");
            juce::MemoryBlock bytes;
            for (int i = 0; i < 200000; ++i) { const auto c = static_cast<char>(i * 31); bytes.append(&c, 1); }
            audio.replaceWithData(bytes.getData(), bytes.getSize());
            rig.server.offerAudio(juce::Array<var> { obj({ { "song", "song_a" }, { "path", audio.getFullPathName() }, { "sha256", juce::SHA256(audio).toHexString() },
                                                           { "size", static_cast<juce::int64>(bytes.getSize()) }, { "name", "tone.wav" } }) });
            juce::ChildProcess p;
            const juce::StringArray cmd { python, "-B", probe.getFullPathName(), "--port", String(rig.port()), "--token", kToken, "--audio-song", "song_a" };
            String out;
            int code = -1;
            bool answered = false;
            if (p.start(cmd)) {
                std::atomic<bool> stop { false };
                std::thread host([&] {
                    for (int i = 0; i < 400 && ! stop; ++i) {
                        rig.server.setTransport(pushOf(12.0 + juce::jmin(i, 40) * 0.05, i < 40));
                        const auto asks = rig.server.takeAsks();
                        for (const auto& a : *asks.getArray()) answered = rig.server.answerAsk(a["key"].toString(), obj({ { "ok", true }, { "echo", a["what"] } }));
                        if (i == 20) rig.server.request("inspectRequest", obj({ { "filter", "" } }));
                        juce::Thread::sleep(50);
                    }
                });
                out = p.readAllProcessOutput();
                p.waitForProcessToFinish(20000);
                code = static_cast<int>(p.getExitCode());
                stop = true;
                host.join();
            }
            juce::StringArray lines;
            lines.addLines(out.trim());
            const auto last = juce::JSON::parse(lines.isEmpty() ? String() : lines[lines.size() - 1]);
            check(code == 0 && last["state"].toString() == "connected" && last["lanes"].toString() == "kfake" && static_cast<bool>(last["followed"])
                  && last["answer"].toString() == "live" && static_cast<bool>(last["inspected"]) && static_cast<bool>(last["audio"]) && answered,
                  "32: the Blender plugin's connection pairs, follows, takes the lanes, asks, answers RE-READ and fetches the audio");
            if (code != 0) std::cerr << out.toStdString() << "\n";
        }
    }

    std::cout << checks << " checks, " << failures << " failed\n";
    if (failures == 0) std::cout << "test_unreal_bridge: all passed\n";
    return failures == 0 ? 0 : 1;
}
