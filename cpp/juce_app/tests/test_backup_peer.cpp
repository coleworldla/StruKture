// test_backup_peer.cpp - BACKUP STRUKTURE [0.43.0]: two BackupPeers in one process over loopback (runThreads off,
// pumpOnce on a stepped clock, a backup.json pair each in a temp folder, the MAIN's TCP port free, distinct UDP ports,
// the beacons at each other, two paths 127.0.0.1 / 127.0.0.2, dropDatagram as the network cable): pairing and its
// refusals, heartbeats on two paths, takeovers (quiet, death, bye), backup-off, the boot rows, the TAKE OVER / RECLAIM
// hand-over with a clock offset, the epochs, a forged heartbeat, the file sync, a mid-show switch-on, the golden session
// (scripts/tests/backup_session.jsonl) and - with a Python on the PATH - scripts/backup_fake.py as the other computer
// (spec 6.1).

#include "backup/BackupConfig.h"
#include "backup/BackupFiles.h"
#include "backup/BackupLiveness.h"
#include "backup/BackupPeer.h"
#include "backup/BackupWire.h"
#include "backup/OutputGate.h"
#include "UnrealBridgeWire.h"
#include "net/SocketIo.h"

#include <juce_cryptography/juce_cryptography.h>

#include <chrono>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <set>
#include <thread>
#include <vector>

using juce::File;
using juce::String;
using juce::StringArray;
using juce::var;
using juce::int64;
using namespace strukture::backup;
namespace uw = strukture::unreal::wire;
namespace net = strukture::net;
using strukture::timecode::NetInterface;

namespace {
int failures = 0, checks = 0;
void check(bool ok, const String& what) {
    ++checks;
    if (! ok) { ++failures; std::cerr << "FAIL: " << what.toStdString() << std::endl; }
    else std::cout << "ok   " << what.toStdString() << std::endl;
}
var obj(std::initializer_list<std::pair<const char*, var>> props) {
    auto* o = new juce::DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return var(o);
}
var parse(const std::string& s) { return juce::JSON::parse(String::fromUTF8(s.data(), static_cast<int>(s.size()))); }
double realMs() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

const String kToken = "TEST-2345-6789-ABCD-EFGH";
const String kOtherToken = "ZZZZ-2345-6789-ABCD-EFGH";

int freePort(bool udp) {
    for (int i = 0; i < 20; ++i) {
        int port = 0;
        if (udp) { juce::DatagramSocket d(false); d.bindToPort(0, "127.0.0.1"); port = d.getBoundPort(); }
        else { juce::StreamingSocket s; s.createListener(0, "127.0.0.1"); port = s.getBoundPort(); }
        if (port >= 1024) return port;
    }
    return 0;
}

std::vector<NetInterface> loopAdapters() {
    // two "wired" adapters on 127/8: two paths between two peers on one computer (127.0.0.2 is loopback on Windows too)
    std::vector<NetInterface> out;
    for (int i = 1; i <= 2; ++i) {
        NetInterface n;
        n.name = i == 1 ? "Loop A" : "Loop B";
        n.ip = { 127, 0, 0, static_cast<uint8_t>(i) };
        n.prefixLength = 8;
        n.broadcast = { 127, 255, 255, 255 };
        n.kind = "ethernet";
        n.gatewayKnown = true;
        n.adapterId = i == 1 ? "loop-a" : "loop-b";
        out.push_back(n);
    }
    return out;
}

struct Node {
    String name;
    File dir, home;
    std::unique_ptr<BackupConfig> config;
    std::unique_ptr<OutputGate> gate;
    std::unique_ptr<BackupPeer> peer;
    double* clock = nullptr;
    double skew = 0.0;
    int udpPort = 0, tcpPort = 0, peerUdp = 0;
    std::vector<var> inbox;
    std::vector<RoleChange> roles;
    std::vector<std::pair<double, RoleChange>> roleTimes;   // (the rig's clock, the change)
    int zeroFrames = 0;
    std::set<String> dropTo;                  // datagram destinations dropped ("*" every one)
    std::set<String> dropTypes;               // datagram types dropped ("hb", "beacon", "bye")
    std::set<String> dropPaths;               // datagrams dropped by "local>to" (two networks in one subnet: a cross pair)
    std::vector<String> targets;              // the show targets (OSC, DMX, timecode out, the DJ Link interface)
    bool dropTcp = false, recentOutput = false;
    bool frozen = false;                      // neither pumped nor fed: a computer that stopped dead with its sockets open
    std::vector<NetInterface> adapters = loopAdapters();
    WitnessReading witness;
    std::map<String, int> sent;
    // the page
    bool page = true, versionsSent = false, playing = true, readyComplete = true;
    String show = "show-1";
    int64 rev = 1;
    double lastPush = -1.0e9, lastReady = -1.0e9, transportErrMs = 5.0;

    ~Node() { peer.reset(); }                 // the peer first: its seams read this node's members
    double now() const { return *clock + skew; }
    Role role() const { return peer->role(); }
    var status() const { return peer->status(0); }
    int64 epoch() const { return static_cast<int64>(status()["epoch"]); }
    bool hasEvent(const String& code, int64 after = 0) const {
        for (const auto& m : inbox) if (m["kind"].toString() == "event" && m["code"].toString() == code && static_cast<int64>(m.getProperty("n_", 0)) >= after) return true;
        return false;
    }
    int countEvents(const String& code) const {
        int n = 0;
        for (const auto& m : inbox) if (m["kind"].toString() == "event" && m["code"].toString() == code) ++n;
        return n;
    }
    var lastOf(const String& kind) const {
        for (auto it = inbox.rbegin(); it != inbox.rend(); ++it) if ((*it)["kind"].toString() == kind) return *it;
        return {};
    }
};

struct NodeSpec {
    String name, peerId;
    Designation des = Designation::main;
    String token = kToken;
    int64 epoch = 0;
    std::function<void(BackupFile&)> edit;     // the rest of backup.json as the last run left it
    bool start = true;
    bool enabled = true;
};

struct Rig {
    double clock = 1000.0;
    std::vector<std::unique_ptr<Node>> nodes;
    File root;
    Rig() : root(File::getSpecialLocation(File::tempDirectory).getChildFile("strukture-backup-test-" + uw::makeNonce())) { root.createDirectory(); }
    ~Rig() { nodes.clear(); root.deleteRecursively(); }

    static juce::Array<File> filesOf(const File& dir) {
        return { dir.getChildFile("a").getChildFile("backup.json"), dir.getChildFile("b").getChildFile("backup.json") };
    }

    /** a node on a folder of its own (reuse = the same folder: a restart of the same computer) */
    Node& add(const NodeSpec& spec, Node* reuse = nullptr) {
        auto n = std::make_unique<Node>();
        n->name = spec.name;
        n->clock = &clock;
        n->dir = reuse != nullptr ? reuse->dir : root.getChildFile(spec.name + "-" + uw::makeNonce().substring(0, 6));
        n->home = n->dir.getChildFile("home");
        n->home.createDirectory();
        n->udpPort = reuse != nullptr ? reuse->udpPort : freePort(true);
        n->tcpPort = reuse != nullptr ? reuse->tcpPort : freePort(false);
        if (reuse == nullptr) {
            BackupConfig c(filesOf(n->dir));
            c.update([&](BackupFile& f) {
                f.enabled = spec.enabled;
                f.designation = spec.des;
                f.designationSet = true;
                f.token = spec.token;
                f.tokenId = wire::tokenId(uw::normalizeToken(spec.token));
                f.peerId = spec.peerId;
                f.tcpPort = n->tcpPort;
                f.udpPort = n->udpPort;
                f.epoch = spec.epoch;
                f.running = false;
                f.lastRole = Role::live;
                if (spec.edit) spec.edit(f);
            });
            c.flushForQuit(2000);
        }
        n->config = std::make_unique<BackupConfig>(filesOf(n->dir));
        n->gate = std::make_unique<OutputGate>(n->config->bootHeld());
        if (n->config->bootHeld()) n->gate->setBackupOn(true, n->config->get().standbyAudio);
        n->peer = std::make_unique<BackupPeer>(*n->gate, *n->config);
        Node* raw = n.get();
        auto& s = n->peer->seams;
        s.monoClock = [raw] { return raw->now(); };
        s.wallClock = [] { return juce::Time::currentTimeMillis(); };
        s.interfaces = [raw] { return raw->adapters; };
        s.networkCategory = [](const String&) { return String(); };
        s.peerRule = [](const String&, const String&, bool) { return true; };
        s.witness = [raw] { auto w = raw->witness; if (w.adapters.empty()) w.adapters = raw->adapters; return w; };
        s.showTargets = [raw] { return raw->targets; };
        s.dropDatagram = [raw](const String& local, const String& to, const String& type) {
            if (type == "tcp") return raw->dropTcp;
            raw->sent[type]++;
            return raw->dropTo.count("*") != 0 || raw->dropTo.count(to) != 0 || raw->dropTypes.count(type) != 0
                || raw->dropPaths.count(local + ">" + to) != 0;
        };
        s.serveFile = [](const File& f) { return f.getFullPathName(); };
        s.inbox = [raw](const String& json) {
            var v = juce::JSON::parse(json);
            if (v.isObject()) { v.getDynamicObject()->setProperty("n_", static_cast<int64>(raw->inbox.size()) + 1); raw->inbox.push_back(v); }
        };
        s.onRole = [this, raw](const RoleChange& c) { raw->roles.push_back(c); raw->roleTimes.emplace_back(clock, c); };
        s.recentShowOutput = [raw] { return raw->recentOutput; };
        s.dmxZeroFrames = [raw] { ++raw->zeroFrames; };
        s.tempDir = n->dir.getChildFile("tmp");
        s.runThreads = false;
        auto& L = n->peer->limits;
        L.armMs = 1000;
        L.startGraceMs = 500;
        L.beaconJitterMs = 0;
        n->peer->setAppInfo("0.43.0", "160", spec.name);
        nodes.push_back(std::move(n));
        if (spec.start && raw->config->bootHeld()) { String err; raw->peer->start(err); }
        return *raw;
    }

    /** the beacons of two nodes at each other */
    static void link(Node& a, Node& b) {
        a.peer->seams.beaconTargets = StringArray("127.0.0.1:" + String(b.udpPort));
        b.peer->seams.beaconTargets = StringArray("127.0.0.1:" + String(a.udpPort));
    }

    void feed(Node& n) {
        if (! n.page || n.peer == nullptr) return;
        const double t = n.now();
        if (! n.versionsSent) {
            n.peer->pageMessage(obj({ { "kind", "versions" }, { "sch", 9 }, { "anv", 1 }, { "ev", "strukture.eval.3" }, { "lf", "strukture.lanes.1" },
                                      { "home", n.home.getFullPathName() }, { "rxMono", t } }));
            n.versionsSent = true;
        }
        if (t - n.lastPush >= 0.05) {
            n.lastPush = t;
            const auto tp = obj({ { "s", "song_a" }, { "sw", "" }, { "nx", "song_b" }, { "pl", n.playing ? 1 : 0 }, { "p", 10.0 }, { "g", 10.02 }, { "h", 0.0 },
                                  { "r", 1.0 }, { "rv", 100 }, { "lo", 0 }, { "la", var() }, { "lb", var() }, { "d", 200.0 }, { "rd", 1 } });
            n.peer->pageMessage(obj({ { "kind", "push" }, { "rxMono", t }, { "pageMonoSec", t }, { "hz", 60.0 }, { "bz", "" }, { "bzs", 0 },
                                      { "pl", n.playing }, { "str", false }, { "midiHeld", 0 }, { "tp", tp }, { "lv", 1 },
                                      { "show", obj({ { "id", n.show }, { "name", "Show" }, { "path", "" }, { "rev", n.rev } }) } }));
        }
        if (n.role() == Role::standby && t - n.lastReady >= 0.25) {
            n.lastReady = t;
            n.peer->pageMessage(obj({ { "kind", "ready" }, { "rxMono", t }, { "showId", n.show }, { "appliedRev", n.rev }, { "complete", n.readyComplete },
                                      { "locked", true }, { "transportErrMs", n.transportErrMs },
                                      { "current", obj({ { "songId", "song_a" }, { "ready", n.readyComplete }, { "why", "" } }) } }));
        }
    }

    void step(double dt = 0.01) {
        clock += dt;
        for (auto& n : nodes) {
            if (n->peer == nullptr || n->frozen) continue;
            feed(*n);
            n->peer->pumpOnce(n->now());
        }
        std::this_thread::yield();
    }
    void run(double seconds, double dt = 0.01) { const double until = clock + seconds; while (clock < until - 1e-9) step(dt); }
    /** steps until pred() holds (true) or `seconds` of the rig's clock pass (false) */
    bool until(const std::function<bool()>& pred, double seconds, double dt = 0.01) {
        const double end = clock + seconds;
        while (clock < end) { if (pred()) return true; step(dt); }
        return pred();
    }
};

/** MAIN (A) and BACKUP (B) paired, B STANDBY and armed */
struct Pair {
    Rig rig;
    Node* a = nullptr;
    Node* b = nullptr;
    explicit Pair(bool arm = true, std::function<void(BackupFile&)> aEdit = {}, std::function<void(BackupFile&)> bEdit = {}) {
        a = &rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, aEdit });
        b = &rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 0, bEdit });
        Rig::link(*a, *b);
        rig.until([&] { return a->role() == Role::live && b->role() == Role::standby; }, 10.0);
        if (arm) {
            rig.until([&] { return static_cast<bool>(b->status()["armed"]); }, 10.0);
            rig.run(1.0);                         // past the start grace after arming (guard 5)
        }
    }
};

String keyDiff(const var& golden, const var& actual, const String& path) {
    auto* g = golden.getDynamicObject();
    auto* a = actual.getDynamicObject();
    if (g == nullptr || a == nullptr) return {};
    String out;
    for (const auto& p : g->getProperties()) if (! a->hasProperty(p.name)) out << " missing " << path << p.name.toString();
    for (const auto& p : a->getProperties()) if (! g->hasProperty(p.name)) out << " extra " << path << p.name.toString();
    for (const auto& p : g->getProperties()) if (a->hasProperty(p.name)) out << keyDiff(p.value, a->getProperty(p.name), path + p.name.toString() + ".");
    return out;
}

/** a raw TCP client speaking the pairing by hand (the refusals the two nodes never provoke) */
struct RawClient {
    std::unique_ptr<juce::StreamingSocket> socket;
    int fd = -1;
    std::string buffer;
    bool connect(int port) {
        socket = std::make_unique<juce::StreamingSocket>();
        if (! socket->connect("127.0.0.1", port, 1000)) return false;
        fd = socket->getRawSocketHandle();
        net::setNonBlocking(fd);
        return true;
    }
    void send(const var& v) {
        std::string s;
        net::appendJson(s, v);
        sendRaw(s + "\n");
    }
    void sendRaw(const std::string& s) {
        size_t at = 0;
        while (at < s.size()) { const long r = net::sendSome(fd, s.data() + at, s.size() - at); if (r < 0) return; at += static_cast<size_t>(r); }
    }
    /** one line, while the rig steps (the server answers in its pump) */
    var next(Rig& rig, double seconds = 2.0) {
        const double end = rig.clock + seconds;
        while (rig.clock < end) {
            const auto nl = buffer.find('\n');
            if (nl != std::string::npos) { const auto l = buffer.substr(0, nl); buffer.erase(0, nl + 1); return parse(l); }
            char buf[8192];
            if ((net::waitIo(fd, false, 0) & 1) != 0) { const long n = net::recvSome(fd, buf, sizeof(buf)); if (n > 0) buffer.append(buf, static_cast<size_t>(n)); }
            rig.step();
        }
        return {};
    }
};

var helloOf(const String& peer, const String& des, const String& tok, int proto = 1) {
    return obj({ { "v", 1 }, { "t", "hello" }, { "peer", peer }, { "host", "RAW" }, { "des", des }, { "tok", tok }, { "cn", "0a1b2c3d4e5f6071" },
                 { "tcp", 47950 }, { "udp", 47959 }, { "addr", juce::Array<var>() },
                 { "vers", obj({ { "proto", proto }, { "ver", "0.43.0" }, { "build", "160" }, { "sch", 9 }, { "anv", 1 }, { "ev", "strukture.eval.3" }, { "lf", "strukture.lanes.1" } }) },
                 { "e", 0 }, { "r", "boot" } });
}

/** STRUKTURE_BACKUP_ONLY="3,9" runs those sections only (a debugging aid; ctest runs them all) */
bool want(int section) {
    const auto only = juce::SystemStats::getEnvironmentVariable("STRUKTURE_BACKUP_ONLY", "");
    return only.isEmpty() || StringArray::fromTokens(only, ",", "").contains(String(section));
}

String pythonCommand() {
    const auto env = juce::SystemStats::getEnvironmentVariable("STRUKTURE_TEST_PYTHON", "");
    StringArray candidates;
    if (env.isNotEmpty()) candidates.add(env);
    candidates.add("python3");
    candidates.add("python");
    for (const auto& c : candidates) {
        juce::ChildProcess p;
        if (! p.start(StringArray { c, "--version" })) continue;
        const auto out = p.readAllProcessOutput();
        if (p.waitForProcessToFinish(5000) && p.getExitCode() == 0 && out.contains("Python") && ! out.contains("was not found")) return c;
    }
    return {};
}
} // namespace

int main() {
    // a test that waits for a socket must never hang ctest: a watchdog ends it with a word
    std::thread([] {
        std::this_thread::sleep_for(std::chrono::seconds(400));
        std::cerr << "FAIL: test_backup_peer: the watchdog fired after 400 s (something waits forever)" << std::endl;
        std::_Exit(3);
    }).detach();
    const auto tokenNorm = uw::normalizeToken(kToken);
    const auto tokenIdHex = wire::tokenId(tokenNorm);

    // 1. pairing: the MAIN goes LIVE when it hears the BACKUP stand by; the BACKUP follows; both remember the pair
    if (want(1)) {
        Pair p(false);
        check(p.a->role() == Role::live && p.b->role() == Role::standby, "1: MAIN LIVE, BACKUP STANDBY (both booted together, F13)");
        const auto sa = p.a->status(), sb = p.b->status();
        check(static_cast<bool>(sa["session"]["up"]) && static_cast<bool>(sb["session"]["up"]), "1: the session is up on both");
        check(p.a->hasEvent("paired") && p.b->hasEvent("paired"), "1: event paired on both");
        check(p.a->config->get().paired.peerId == "bbbbbbbbbbbbbbbb" && p.b->config->get().paired.peerId == "aaaaaaaaaaaaaaaa", "1: backup.json keeps the one pair (D11)");
        check(p.a->epoch() == nextEpoch(0, Designation::main) && p.b->epoch() == p.a->epoch() && holderOf(p.a->epoch()) == Designation::main, "1: the MAIN holds term 1 at epoch 3 (nextEpoch from 0), the BACKUP knows it");
        check(! p.a->gate->held() && p.b->gate->held(), "1: the LIVE gate is open, the STANDBY's held");
        check(sb["peer"]["host"].toString() == "MAIN-A" && sb["peer"]["designation"].toString() == "MAIN" && sb["compat"].toString() == "same",
              "1: the BACKUP sees the MAIN, same versions");
        const auto golden = juce::JSON::parse(File(STRUKTURE_BACKUP_GOLDEN_DIR).getChildFile("backup_status.json"));
        const auto diff = keyDiff(golden, sb, "");
        check(diff.isEmpty(), "1: a paired STANDBY's status has exactly the keys of backup_status.json" + diff);
        check(p.b->status()["peer"]["paths"].getArray()->size() == 4, "1: four paths: each adapter to each of the MAIN's two addresses in its subnet ([9])");
        p.rig.run(1.0);
        int hb = p.a->sent["hb"];
        p.rig.run(1.0);
        hb = p.a->sent["hb"] - hb;
        check(hb >= 72 && hb <= 92, "1: heartbeats at 20 Hz on each of 4 paths (" + String(hb) + " a second)");
        String pathStates;
        const auto bPaths = p.b->status()["peer"]["paths"];
        for (const auto& x : *bPaths.getArray()) if (x["state"].toString() != "ok") pathStates << x["local"].toString() << ">" << x["peer"].toString() << " ";
        check(pathStates.isEmpty(), "1: [9] every path alive: each heartbeat leaves from its own adapter (" + pathStates.trim() + ")");
        check(p.rig.until([&] { return static_cast<bool>(p.b->status()["armed"]); }, 5.0), "1: armed after 1 s IN SYNC (the test's armMs)");
        check(p.b->hasEvent("in-sync") && p.b->hasEvent("armed"), "1: events in-sync and armed");
        check(p.rig.until([&] { return p.a->config->get().peerArmedAtLastBeat; }, 3.0), "1: the MAIN writes the peer's armed bit to backup.json");
        const auto st = p.a->status();
        check(static_cast<bool>(st["peer"]["armed"]) && static_cast<bool>(st["peer"]["inSync"]) && st["peer"]["role"].toString() == "standby",
              "1: the MAIN sees the BACKUP armed and in step");
        check(p.a->config->get().token == kToken && p.a->config->get().tokenId == tokenIdHex, "1: the token stays as set");
        // the inbox: beats with the clock map, the transport on the STANDBY
        const auto beat = p.b->lastOf("beat");
        check(beat["role"].toString() == "standby" && std::abs(static_cast<double>(beat["monoSec"]) - p.b->now()) < 0.2, "1: the STANDBY's beat");
        const auto tp = p.b->lastOf("tp");
        check(tp["s"].toString() == "song_a" && static_cast<int>(tp["pl"]) == 1 && std::abs(static_cast<double>(tp["atMono"]) - p.b->now()) < 0.2,
              "1: the LIVE transport reaches the STANDBY's inbox on its clock");
    }

    // 2. refusals: a wrong token (and the lockout after 5), two MAINs, a third peer, another pair, another protocol
    if (want(2)) {
        Pair p(false);
        const int port = static_cast<int>(p.a->status()["tcpPort"]);
        RawClient c;
        check(c.connect(port), "2: a raw client connects");
        c.send(helloOf("cccccccccccccccc", "BACKUP", wire::tokenId(uw::normalizeToken(kOtherToken))));
        auto e = c.next(p.rig);
        check(e["t"].toString() == "error" && e["code"].toString() == "auth" && static_cast<bool>(e["fatal"]), "2: another token: auth");
        check(p.a->hasEvent("refused-token"), "2: the MAIN logs refused-token");
        for (int i = 0; i < 4; ++i) { RawClient r; r.connect(port); r.send(helloOf("cccccccccccccccc", "BACKUP", "0000000" + String(i))); r.next(p.rig); }
        check(p.a->hasEvent("lockout"), "2: five wrong tokens in a minute: lockout");
        RawClient w;
        w.connect(port);
        e = w.next(p.rig);
        check(e["code"].toString() == "auth-wait" && static_cast<int>(e["retryAfterSec"]) > 0, "2: the address waits (auth-wait)");
        p.rig.run(62.0, 0.05);                    // the lockout ends
        RawClient d;
        d.connect(port);
        d.send(helloOf("cccccccccccccccc", "MAIN", tokenIdHex));
        e = d.next(p.rig);
        check(e["code"].toString() == "designation", "2: two MAINs: designation");
        RawClient o;
        o.connect(port);
        o.send(helloOf("cccccccccccccccc", "BACKUP", tokenIdHex));
        e = o.next(p.rig);
        check(e["code"].toString() == "other-pair", "2: a third computer with the token: other-pair (exactly one pair)");
        RawClient b2;
        b2.connect(port);
        b2.send(helloOf("bbbbbbbbbbbbbbbb", "BACKUP", tokenIdHex));
        e = b2.next(p.rig);
        check(e["code"].toString() == "busy", "2: the paired peer's id again while its session is up: busy");
        RawClient v;
        v.connect(port);
        v.send(helloOf("bbbbbbbbbbbbbbbb", "BACKUP", tokenIdHex, 2));
        e = v.next(p.rig);
        check(e["code"].toString() == "version-proto", "2: protocol 2: version-proto");
        check(static_cast<bool>(p.b->status()["session"]["up"]) && p.a->role() == Role::live, "2: none of it touched the pair");
        // a BACKUP with another token never dials the MAIN (its beacon names another token): found, refused-token
        auto& c3 = p.rig.add({ "BACKUP-C", "cccccccccccccccc", Designation::backup, kOtherToken });
        p.a->peer->seams.beaconTargets.add("127.0.0.1:" + String(c3.udpPort));
        c3.peer->seams.beaconTargets = StringArray("127.0.0.1:" + String(p.a->udpPort));
        p.rig.run(6.0);
        check(c3.hasEvent("refused-token") && ! static_cast<bool>(c3.status()["session"]["up"]) && c3.role() == Role::standby,
              "2: a BACKUP with another token: refused-token from the beacon, never paired, STANDBY");
    }

    // 3. one path dropped: still OK; both dropped and TCP cut: the takeover at 3.0 s
    if (want(3)) {
        Pair p;
        p.a->dropTo = { "127.0.0.2" };
        p.b->dropTo = { "127.0.0.2" };
        p.rig.run(5.0);
        auto paths = p.b->status()["peer"]["paths"];
        String states;
        for (const auto& x : *paths.getArray()) states << x["local"].toString() << "=" << x["state"].toString() << " ";
        check(p.b->role() == Role::standby && p.b->status()["watch"].toString() == "ok" && states.contains("127.0.0.1=ok") && states.contains("127.0.0.2=quiet"),
              "3: one path dropped: OK on the other (" + states.trim() + ")");
        const int64 before = p.b->epoch();
        p.a->dropTo = { "*" };
        p.b->dropTo = { "*" };
        p.a->dropTcp = p.b->dropTcp = true;
        const double cut = p.rig.clock;
        check(p.rig.until([&] { return p.b->role() == Role::live; }, 6.0), "3: every path quiet and TCP cut: the BACKUP takes over");
        const double took = p.rig.clock - cut;
        check(took >= 2.95 && took <= 3.06, "3: at 3.0 s plus one step (" + String(took, 3) + " s)");
        const int64 e = p.b->epoch();
        check(e == nextEpoch(before, Designation::backup) && holderOf(e) == Designation::backup, "3: at nextEpoch (" + String(e) + ")");
        p.b->config->flushForQuit(2000);
        check(BackupConfig::load(Rig::filesOf(p.b->dir)).file.epoch == e, "3: the new epoch is in backup.json after flushForQuit");
        check(p.b->hasEvent("took-over") && p.b->hasEvent("peer-quiet") && ! p.b->gate->held(), "3: events peer-quiet, took-over; the gate open");
        check(p.b->roles.back().role == Role::live && p.b->roles.back().cause == Cause::quiet, "3: the role change says quiet");
        check(p.a->role() == Role::live, "3: the MAIN, cut off, is still LIVE (it hears nothing)");
        const int zeroBefore = p.a->zeroFrames;
        p.a->dropTo.clear(); p.b->dropTo.clear();
        p.a->dropTcp = p.b->dropTcp = false;
        check(p.rig.until([&] { return p.a->role() == Role::standby; }, 3.0), "3: the cable back: the MAIN hears the newer term and stands down");
        check(p.a->zeroFrames == zeroBefore + 1 && p.a->gate->held() && p.a->epoch() == e, "3: fenced: one DMX zero frame, held, the BACKUP's epoch adopted");
        check(p.a->hasEvent("taken-over") && p.b->role() == Role::live, "3: event taken-over; the BACKUP stays LIVE (it never flips back by itself)");
    }

    if (want(3)) {
        // [0.43.0 review, 57] the quiet's event says whether this STANDBY would take over (armed, and a veto), so the LOG
        // never promises an unarmed STANDBY's takeover
        const auto quietEvent = [](const Node& n) { var q; for (const auto& m : n.inbox) if (m["kind"].toString() == "event" && m["code"].toString() == "peer-quiet") q = m; return q; };
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main });
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup });
        b.readyComplete = false;                  // still copying: never in step, never armed
        Rig::link(a, b);
        rig.until([&] { return a.role() == Role::live && b.role() == Role::standby; }, 10.0);
        rig.run(2.0);
        a.dropTo = { "*" }; b.dropTo = { "*" };
        a.dropTcp = b.dropTcp = true;
        check(rig.until([&] { return b.hasEvent("peer-quiet"); }, 3.0) && ! static_cast<bool>(b.status()["armed"]), "3: an unarmed STANDBY: peer-quiet all the same");
        const auto q = quietEvent(b);
        check(q.hasProperty("armed") && ! static_cast<bool>(q["armed"]) && q.hasProperty("veto"), "3: ... and the event says it is not armed");
        Pair p;
        p.a->dropTo = { "*" }; p.b->dropTo = { "*" };
        p.a->dropTcp = p.b->dropTcp = true;
        check(p.rig.until([&] { return p.b->hasEvent("peer-quiet"); }, 3.0) && static_cast<bool>(quietEvent(*p.b)["armed"]), "3: an armed STANDBY's peer-quiet says armed");
    }

    // 4. simulateDeath -> takeover; a forged heartbeat never counts; another session counts only for main-heard
    if (want(4)) {
        Pair p;
        // a forger with the right session id but no key, from a peer address, every 50 ms
        juce::DatagramSocket forger(false);
        forger.bindToPort(0, "127.0.0.1");
        p.a->peer->simulateDeath();
        const double died = p.rig.clock;
        int forged = 0;
        bool taken = false;
        while (p.rig.clock < died + 5.0 && ! taken) {
            wire::Heartbeat h;
            h.sid = "deadbeef"; h.s = ++forged; h.r = "live"; h.e = 99; h.pa = "127.0.0.1";
            const auto text = wire::seal(std::string(64, '0'), "udp", wire::heartbeatText(h));
            forger.write("127.0.0.1", p.b->udpPort, text.data(), static_cast<int>(text.size()));
            for (int i = 0; i < 5 && ! taken; ++i) { p.rig.step(); taken = p.b->role() == Role::live; }
        }

        // the forged datagrams come from 127.0.0.1, a peer address: another session counts for main-heard...
        check(static_cast<int64>(p.b->status()["rejected"]["session"]) > 0, "4: forged heartbeats of another session are rejected (counted)");
        check(p.b->status()["veto"].toString() == "main-heard" || ! taken, "4: ... and count only for the main-heard veto");
        check(! taken && p.b->status()["watch"].toString() == "vetoed", "4: the forger keeps the MAIN 'heard': vetoed, no takeover (I8)");
        p.rig.run(3.0);
        check(p.b->role() == Role::live, "4: the forger stops: the veto clears and the BACKUP takes over");
        check(p.b->epoch() == nextEpoch(nextEpoch(0, Designation::main), Designation::backup), "4: the takeover's epoch is nextEpoch(3, BACKUP) = 4");
    }
    if (want(4)) {
        Pair p;
        p.a->peer->simulateDeath();
        const double died = p.rig.clock;
        check(p.rig.until([&] { return p.b->role() == Role::live; }, 5.0), "4: simulateDeath (every socket closed, no bye): takeover");
        check(p.rig.clock - died <= 3.06, "4: within 3 s of the last heartbeat (" + String(p.rig.clock - died, 3) + " s)");
        check(p.b->roles.back().cause == Cause::quiet && p.b->status()["lastTakeover"]["cause"].toString() == "quiet", "4: cause quiet, lastTakeover kept");
        // the dead MAIN returns on the same files: it hears the BACKUP LIVE -> STANDBY ("comes back as standby", F15)
        auto* old = p.a;
        p.a = &p.rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main }, old);
        Rig::link(*p.a, *p.b);
        old->peer.reset();
        check(p.rig.until([&] { return p.a->role() == Role::standby; }, 8.0), "4: the returning MAIN boots STANDBY (it hears the BACKUP LIVE)");
        p.rig.run(1.0);
        check(p.a->gate->held() && p.b->role() == Role::live && p.a->epoch() == p.b->epoch(), "4: held, the BACKUP stays LIVE, one term on both");
        check(p.a->status()["bootDecision"].toString().startsWith("standby"), "4: bootDecision standby");
    }

    // 5. bye quit: at once; backup-off: never
    if (want(5)) {
        Pair p;
        p.a->peer->stop("quit");
        const double at = p.rig.clock;
        check(p.rig.until([&] { return p.b->role() == Role::live; }, 1.0), "5: bye quit to an armed STANDBY: it takes over");
        check(p.rig.clock - at <= 0.05 && p.b->roles.back().cause == Cause::bye, "5: at once (cause bye, " + String(p.rig.clock - at, 3) + " s)");
        p.a->config->flushForQuit(2000);
        const auto f = BackupConfig::load(Rig::filesOf(p.a->dir));
        check(! f.file.running && f.file.byeArmed && f.file.lastRole == Role::live && f.lastExit == "clean", "5: the MAIN's file: clean, byeArmed (its next blind boot is AMBIGUOUS)");
        check(p.a->gate->held(), "5: [X15] quitting to an armed peer: every path held first");
    }
    if (want(5)) {
        Pair p;
        p.a->peer->configure(obj({ { "enabled", false } }));
        p.rig.run(10.0);
        check(p.b->role() == Role::standby && p.b->hasEvent("peer-backup-off") && ! p.b->hasEvent("took-over"), "5: bye backup-off: the STANDBY never takes over");
        check(p.a->role() == Role::off && ! p.a->gate->held() && ! p.a->gate->backupOn() && p.a->roles.back().role == Role::off,
              "5: BACKUP off on the MAIN: role off, the gate open and off");
    }
    if (want(5)) {
        Pair p;
        auto r = p.b->peer->configure(obj({ { "enabled", false } }));
        check(! static_cast<bool>(r["ok"]) && r["code"].toString() == "peer-live", "5: BACKUP off on a STANDBY while the LIVE peer is heard: peer-live");
        check(r["error"].toString().contains("press TAKE OVER first"), "5: [55] ... naming the BACKUP's own button, TAKE OVER (" + r["error"].toString() + ")");
        r = p.b->peer->configure(obj({ { "designation", "MAIN" } }));
        check(r["code"].toString() == "designation-locked", "5: the designation is locked while paired");
        r = p.a->peer->newToken();
        check(r["code"].toString() == "armed-live", "5: NEW TOKEN refused while LIVE with the BACKUP armed");
        check(r["error"].toString().contains("make the new token on the STANDBY instead"), "5: [53] ... naming a way that works (" + r["error"].toString() + ")");
        r = p.b->peer->configure(obj({ { "tcpPort", 47950 }, { "udpPort", 47950 } }));
        check(r["code"].toString() == "port", "5: tcp == udp refused");
    }
    if (want(5)) {
        // [0.43.0 review, 22] NEW TOKEN on an armed STANDBY lets the pair go: it says the token, never "BACKUP is off" while it is on
        Pair p;
        p.b->peer->newToken();
        String why = "(none)";
        for (const auto& m : p.b->inbox) if (m["kind"].toString() == "event" && m["code"].toString() == "disarmed") why = m["why"].toString();
        check(why == "token", "5: NEW TOKEN on an armed STANDBY: disarmed, why token (" + why + ")");
        const auto st = p.b->status();
        check(static_cast<bool>(st["enabled"]) && ! static_cast<bool>(st["armed"]) && st["armWhyNot"].toString() == "token",
              "5: ... and its status: on, not armed, armWhyNot token (" + st["armWhyNot"].toString() + ")");
    }

    // 6. the boot rows across a restart: a blind return with the peer armed -> AMBIGUOUS; then it resolves
    if (want(6)) {
        Pair p;
        p.rig.until([&] { return p.a->config->get().peerArmedAtLastBeat; }, 3.0);
        p.a->config->flushForQuit(2000);
        p.a->peer->simulateDeath();               // unclean, LIVE, the peer armed
        auto* old = p.a;
        p.a = &p.rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false }, old);
        old->peer.reset();
        p.a->dropTo = { "*" };
        p.a->dropTcp = true;
        p.b->dropTo = { "*" };
        p.b->dropTcp = true;
        String err;
        p.a->peer->start(err);
        Rig::link(*p.a, *p.b);
        check(p.rig.until([&] { return p.a->role() == Role::ambiguous; }, 7.0), "6: a blind MAIN after an unclean exit with the peer armed: AMBIGUOUS (F16)");
        check(p.a->gate->held() && p.a->hasEvent("boot-ambiguous") && p.a->hasEvent("boot-unclean"), "6: held; events boot-ambiguous and boot-unclean");
        check(p.rig.until([&] { return p.b->role() == Role::live; }, 5.0), "6: meanwhile the BACKUP took over (it hears nothing either)");
        p.a->dropTo.clear(); p.a->dropTcp = false;
        p.b->dropTo.clear(); p.b->dropTcp = false;
        check(p.rig.until([&] { return p.a->role() == Role::standby; }, 8.0), "6: the link back: AMBIGUOUS hears the BACKUP LIVE -> STANDBY");
    }
    if (want(6)) {
        // the paired peer's beacon alone (no session) keeps a returning MAIN STANDBY
        Pair p;
        p.a->peer->simulateDeath();
        p.rig.until([&] { return p.b->role() == Role::live; }, 5.0);
        auto* old = p.a;
        p.a = &p.rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false }, old);
        old->peer.reset();
        p.a->dropTcp = true;
        p.b->dropTcp = true;
        String err;
        p.a->peer->start(err);
        Rig::link(*p.a, *p.b);
        check(p.rig.until([&] { return p.a->role() == Role::standby; }, 7.0) && ! static_cast<bool>(p.a->status()["session"]["up"]),
              "6: the BACKUP's beacon alone (role live, no session): the returning MAIN boots STANDBY");
    }

    // 7. a forced TAKE OVER on an unarmed BACKUP, then a blind MAIN reboot: the MAIN's stored epoch loses (F17)
    if (want(7)) {
        Pair p(false);
        p.b->readyComplete = false;               // never in step: never armed
        p.rig.run(2.0);
        p.a->dropTo = { "*" }; p.a->dropTcp = true;
        p.b->dropTo = { "*" }; p.b->dropTcp = true;
        p.rig.run(0.2);
        auto r = p.b->peer->takeOver(obj({ { "force", true } }));
        check(static_cast<bool>(r["ok"]) && r["phase"].toString() == "live" && p.b->role() == Role::live && p.b->epoch() == 4,
              "7: TAKE OVER ANYWAY on the unarmed BACKUP: LIVE at 4 (nextEpoch(3, BACKUP)) at once");
        check(p.b->hasEvent("forced") && ! p.b->gate->held(), "7: event forced, the gate open");
        p.a->config->flushForQuit(2000);
        p.a->peer->simulateDeath();
        auto* old = p.a;
        p.a = &p.rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false }, old);
        old->peer.reset();
        p.a->dropTo = { "*" }; p.a->dropTcp = true;
        String err;
        p.a->peer->start(err);
        Rig::link(*p.a, *p.b);
        check(p.rig.until([&] { return p.a->role() == Role::live; }, 7.0) && p.a->epoch() == 3, "7: the blind MAIN (peer never armed) is LIVE at its stored 3");
        p.a->dropTo.clear(); p.a->dropTcp = false;
        p.b->dropTo.clear(); p.b->dropTcp = false;
        check(p.rig.until([&] { return p.a->role() == Role::standby; }, 5.0), "7: the link back: the MAIN (3) stands down for the BACKUP (4) - no flip-back");
        check(p.b->role() == Role::live && p.a->epoch() == 4, "7: the BACKUP stays LIVE at 4");
    }

    // 8. TAKE OVER and RECLAIM pressed together: the MAIN wins by arithmetic (F26)
    if (want(8)) {
        // two computers that never heard each other at boot: the MAIN (it quit as STANDBY) is AMBIGUOUS, the BACKUP STANDBY
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 4, [](BackupFile& f) { f.lastRole = Role::standby; }, false });
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 4, {}, false });
        Rig::link(a, b);
        a.dropTo = { "*" }; a.dropTcp = true;
        b.dropTo = { "*" }; b.dropTcp = true;
        String err;
        a.peer->start(err);
        b.peer->start(err);
        check(rig.until([&] { return a.role() == Role::ambiguous && b.role() == Role::standby; }, 7.0), "8: nobody LIVE: the MAIN AMBIGUOUS, the BACKUP STANDBY");
        // both press at once (each its own TAKE OVER ANYWAY / RECLAIM): 2t+3 against 2t+2
        a.peer->takeOver(obj({ { "force", true } }));
        b.peer->takeOver(obj({ { "force", true } }));
        check(a.epoch() == nextEpoch(4, Designation::main) && b.epoch() == nextEpoch(4, Designation::backup) && a.epoch() == 7 && b.epoch() == 6,
              "8: the MAIN claims 7 (2t+3), the BACKUP 6 (2t+2)");
        check(a.role() == Role::live && b.role() == Role::live, "8: both LIVE while they cannot hear each other");
        a.dropTo.clear(); a.dropTcp = false;
        b.dropTo.clear(); b.dropTcp = false;
        check(rig.until([&] { return b.role() == Role::standby; }, 5.0) && a.role() == Role::live, "8: they meet: the BACKUP stands down, the MAIN wins");
        check(b.zeroFrames >= 1 && b.epoch() == 7, "8: the BACKUP stood down with a DMX zero frame (no tail) at the MAIN's 7");
        rig.run(2.0);
        check(a.role() == Role::live && b.role() == Role::standby, "8: and it stays so");
    }
    // 9. the TAKE OVER / RECLAIM hand-over with a 37 ms clock offset
    if (want(9)) {
        Pair p;
        p.a->skew = 0.037;                        // the MAIN's clock runs 37 ms ahead
        p.rig.run(4.5, 0.005);                    // clock samples over two pings
        const auto off = static_cast<double>(p.b->status()["session"]["offsetMs"]);
        check(std::abs(off - 37.0) < 6.0, "9: the clock offset is measured (" + String(off, 1) + " ms)");
        const int64 e0 = p.a->epoch();
        auto r = p.b->peer->takeOver(obj({ { "force", false } }));
        check(static_cast<bool>(r["ok"]) && r["phase"].toString() == "handover", "9: TAKE OVER on the BACKUP: a hand-over (" + r["reason"].toString() + ")");
        const double tX = static_cast<double>(r["atMono"]);
        check(p.rig.until([&] { return p.b->role() == Role::live && p.a->role() == Role::standby; }, 2.0, 0.005), "9: the two changed places");
        const int64 e1 = nextEpoch(e0, Designation::backup);
        check(p.a->epoch() == e1 && p.b->epoch() == e1, "9: both at e' = " + String(e1));
        double aAt = 0, bAt = 0;
        for (const auto& [t, c] : p.a->roleTimes) if (c.role == Role::standby && c.cause == Cause::handover) aAt = t;
        for (const auto& [t, c] : p.b->roleTimes) if (c.role == Role::live && c.cause == Cause::handover) bAt = t;
        const double tRig = tX - p.b->skew;       // T on the rig's clock (the BACKUP's clock is the rig's)
        check(std::abs(aAt - tRig) <= 0.012, "9: Y (the MAIN) held at T (" + String((aAt - tRig) * 1000.0, 1) + " ms off)");
        check(std::abs(bAt - (tRig + 0.020)) <= 0.012, "9: X (the BACKUP) went LIVE at T + 20 ms (" + String((bAt - tRig) * 1000.0, 1) + " ms after T)");
        check(p.a->roles.back().dmxTail && p.a->gate->inDmxTail() && p.a->zeroFrames == 0, "9: Y keeps DMX 11 s (the tail), no zero frame yet");
        check(p.b->roles.back().fireFloorSong == "song_a" && p.b->roles.back().fireFloorSec > 10.0, "9: X's role carries the fire floor");
        p.rig.run(0.2, 0.005);
        check(p.a->hasEvent("handover-done") && p.b->hasEvent("handover-done"), "9: handover-done on both");
        p.rig.run(11.5, 0.05);
        check(p.a->zeroFrames == 1 && ! p.a->gate->inDmxTail() && p.a->gate->holds(OutPath::dmx), "9: 11 s later: one zero frame, then DMX held");
        // [55] BACKUP off on the MAIN standing by is refused, and names its own button, RECLAIM
        const auto offR = p.a->peer->configure(obj({ { "enabled", false } }));
        check(offR["code"].toString() == "peer-live" && offR["error"].toString().contains("press RECLAIM first"),
              "9: [55] BACKUP off on the MAIN standing by: peer-live, press RECLAIM first (" + offR["error"].toString() + ")");
        // RECLAIM back on the MAIN: the same, the other way (and lastReclaim)
        p.rig.until([&] { return static_cast<bool>(p.a->status()["armed"]); }, 5.0);
        r = p.a->peer->takeOver(obj({ { "force", false } }));
        check(static_cast<bool>(r["ok"]) && p.rig.until([&] { return p.a->role() == Role::live && p.b->role() == Role::standby; }, 2.0, 0.005),
              "9: RECLAIM on the MAIN: the MAIN is LIVE again");
        check(p.a->status()["lastReclaim"]["by"].toString() == "this" && p.b->status()["lastReclaim"]["by"].toString() == "peer", "9: lastReclaim on both");
    }

    // 10. a hand-over that fails: no ack (the line never reached Y) -> nothing changed; Y never hears X LIVE -> fallback
    if (want(10)) {
        Pair p;
        p.rig.run(2.5);
        auto r = p.b->peer->takeOver(obj({ { "force", false } }));
        check(static_cast<bool>(r["ok"]), "10: the hand-over is proposed");
        p.b->dropTcp = true;                      // the proposal never leaves
        p.rig.run(0.4);
        check(p.b->hasEvent("handover-failed") && p.b->role() == Role::standby && p.a->role() == Role::live, "10: no ack in 250 ms: handover-failed, nothing changed");
        p.b->dropTcp = false;
        p.rig.until([&] { return static_cast<bool>(p.b->status()["session"]["up"]) && static_cast<bool>(p.b->status()["inSync"]); }, 10.0);
        const int64 e0 = p.a->epoch();
        r = p.b->peer->takeOver(obj({ { "force", false } }));
        check(static_cast<bool>(r["ok"]), "10: proposed again");
        check(p.rig.until([&] { return p.a->lastOf("handover")["phase"].toString() == "scheduled"; }, 1.0, 0.005), "10: Y acked and scheduled its demotion");
        p.b->peer->simulateDeath();               // X dies before T + 20 ms: it never goes LIVE
        check(p.rig.until([&] { return p.a->role() == Role::standby; }, 1.0, 0.005), "10: Y demoted at T");
        const double demoted = p.rig.clock;
        check(p.rig.until([&] { return p.a->role() == Role::live; }, 5.0), "10: Y never heard X LIVE: it takes the show back");
        check(p.rig.clock - demoted >= 2.99 && p.rig.clock - demoted <= 3.06 && p.a->hasEvent("handover-fallback"),
              "10: at T + 3 s (" + String(p.rig.clock - demoted, 3) + " s), event handover-fallback");
        check(p.a->epoch() == nextEpoch(nextEpoch(e0, Designation::backup), Designation::main), "10: at nextEpoch(e', MAIN)");
    }

    // 11. the file sync: beside and rename, never over a file there, a hash that differs, not offered, paced
    if (want(11)) {
        Pair p;
        const File src = p.a->dir.getChildFile("src");
        src.createDirectory();
        juce::MemoryBlock big(3u << 20);
        for (size_t i = 0; i < big.getSize(); ++i) static_cast<uint8_t*>(big.getData())[i] = static_cast<uint8_t>((i * 2654435761u) >> 13);
        const File audio = src.getChildFile("song.wav");
        audio.replaceWithData(big.getData(), big.getSize());
        const File stem = src.getChildFile("vocals.wav");
        stem.replaceWithText("a small stem");
        const File later = src.getChildFile("later.json");
        later.replaceWithText("{\"one\":1}");
        const String shaAudio = juce::SHA256(audio).toHexString(), shaStem = juce::SHA256(stem).toHexString(), shaLater = juce::SHA256(later).toHexString();
        const auto offer = [&](const File& f, const String& rel, const String& kind) {
            return obj({ { "songId", "song_a" }, { "sha", "abc123" }, { "kind", kind }, { "rel", rel }, { "path", f.getFullPathName() }, { "size", f.getSize() },
                         { "title", "Song A" } });
        };
        p.a->peer->pageMessage(obj({ { "kind", "offer" }, { "show", "show-1" },
                                     { "files", juce::Array<var> { offer(audio, "Source/song.wav", "audio"), offer(stem, "Stems/vocals.wav", "stem"),
                                                                   offer(later, "analysis.json", "analysis") } } }));
        check(p.rig.until([&] { return p.b->lastOf("manifest").isObject(); }, 5.0), "11: the LIVE computer hashes what was offered and sends the manifest");
        const auto manifest = juce::JSON::parse(File(p.b->lastOf("manifest")["url"].toString()));
        const auto files = manifest["songs"][0]["files"];
        check(files.getArray() != nullptr && files.size() == 3 && files[0]["sha256"].toString() == shaAudio && manifest["songs"][0]["title"].toString() == "Song A",
              "11: the manifest names every file with its sha256");
        // the STANDBY fetches: a new file, one that is there with other bytes, one that is there with these, a hash nobody offered, a place outside home
        const File dstAudio = p.b->home.getChildFile("Songs").getChildFile("Song A").getChildFile("Source").getChildFile("song.wav");
        const File dstStem = p.b->home.getChildFile("Backup").getChildFile("stems").getChildFile("vocals.wav");
        dstStem.create();
        dstStem.replaceWithText("other bytes");
        const File dstLater = p.b->home.getChildFile("Backup").getChildFile("analysis").getChildFile("song_a.json");
        dstLater.getParentDirectory().createDirectory();
        later.copyFileTo(dstLater);
        const auto fetch = [](const String& rel, const String& kind, int64 size, const String& sha, const File& dst) {
            return obj({ { "songId", "song_a" }, { "kind", kind }, { "rel", rel }, { "size", size }, { "sha256", sha }, { "dst", dst.getFullPathName() }, { "replace", false } });
        };
        p.a->playing = true;
        const double started = p.rig.clock;
        p.b->peer->pageMessage(obj({ { "kind", "fetch" }, { "files", juce::Array<var> {
            fetch("Source/song.wav", "audio", audio.getSize(), shaAudio, dstAudio),
            fetch("Stems/vocals.wav", "stem", stem.getSize(), shaStem, dstStem),
            fetch("analysis.json", "analysis", later.getSize(), shaLater, dstLater),
            fetch("Stems/missing.wav", "stem", 10, String::repeatedString("0", 64), p.b->home.getChildFile("Backup").getChildFile("x.wav")),
            fetch("Source/song.wav", "audio", audio.getSize(), shaAudio, p.b->dir.getChildFile("outside.wav")) } } }));
        int64 done = 0, failed = 0;
        String reasons;
        double audioAt = -1.0;
        p.rig.until([&] {
            done = failed = 0;
            reasons.clear();
            for (const auto& m : p.b->inbox) {
                if (m["kind"].toString() != "files") continue;
                done += m["done"].size();
                failed += m["failed"].size();
                for (const auto& f : *m["failed"].getArray()) reasons << f["reason"].toString() << " ";
                for (const auto& f : *m["done"].getArray()) if (f["rel"].toString() == "Source/song.wav" && audioAt < 0.0) audioAt = p.rig.clock;
            }
            return done + failed >= 5;
        }, 30.0);
        check(done == 2 && failed == 3, "11: 2 done, 3 refused (" + reasons.trim() + ")");
        check(dstAudio.existsAsFile() && juce::SHA256(dstAudio).toHexString() == shaAudio, "11: the new file is there with the LIVE computer's bytes (renamed into place)");
        juce::Array<File> parts;
        p.b->home.findChildFiles(parts, File::findFiles, true, "*.part-*");
        check(parts.isEmpty(), "11: no part file left beside anything");
        check(dstStem.loadFileAsString() == "other bytes" && reasons.contains("exists"), "11: a file that is there with other bytes is never overwritten (exists)");
        check(reasons.contains("not-offered") && reasons.contains("dst"), "11: a hash nobody offered: not-offered; a place outside the home: dst");
        const double secs = audioAt - started;
        const double floorSecs = static_cast<double>(big.getSize() - (48u << 10)) / (8.0 * 1048576.0);
        check(audioAt > 0.0 && secs >= floorSecs - 0.02, "11: <= 8 MiB/s while the LIVE computer plays (3 MiB in " + String(secs, 2) + " s)");
        // a hash that differs: the bytes changed after they were offered
        later.replaceWithText("{\"one\":2}");
        const File dstLater2 = p.b->home.getChildFile("Backup").getChildFile("analysis").getChildFile("song_a-2.json");
        p.b->peer->pageMessage(obj({ { "kind", "fetch" }, { "files", juce::Array<var> { fetch("analysis.json", "analysis", later.getSize(), shaLater, dstLater2) } } }));
        bool mismatch = false;
        p.rig.until([&] {
            for (const auto& m : p.b->inbox)
                if (m["kind"].toString() == "files")
                    for (const auto& f : *m["failed"].getArray()) if (f["reason"].toString() == "sha-mismatch") mismatch = true;
            return mismatch;
        }, 10.0);
        check(mismatch && ! dstLater2.exists(), "11: bytes that do not hash to the announced sha256: refused, nothing written");
    }

    // 12. switching BACKUP on mid-show on the computer that sends the show: LIVE at once
    if (want(12)) {
        Rig rig;
        auto& e = rig.add({ "MAIN-E", "eeeeeeeeeeeeeeee", Designation::main, kToken, 0, {}, true, false });
        check(e.role() == Role::off && ! e.gate->backupOn(), "12: BACKUP off: off, the gate open");
        e.recentOutput = true;
        const auto r = e.peer->configure(obj({ { "enabled", true } }));
        check(static_cast<bool>(r["ok"]) && e.role() == Role::live && ! e.gate->held() && e.gate->backupOn(), "12: switched on while sending: LIVE at once, nothing held");
        rig.run(6.0);
        check(e.role() == Role::live && e.epoch() == 0, "12: no LIVE peer in 5 s: still LIVE at its stored epoch (no term claimed, [26])");
        auto& f = rig.add({ "MAIN-F", "ffffffffffffffff", Designation::main, kToken, 0, {}, true, false });
        f.peer->seams.beaconTargets = StringArray();
        f.recentOutput = false;
        f.peer->configure(obj({ { "enabled", true } }));
        check(f.role() == Role::boot && f.gate->held(), "12: switched on while silent: held, the boot decision runs");
        auto& g = rig.add({ "NEW-G", "1111111111111111", Designation::main, kToken, 0, [](BackupFile& b) { b.designationSet = false; }, true, false });
        g.peer->seams.beaconTargets = StringArray();
        e.peer->seams.beaconTargets = StringArray("127.0.0.1:" + String(g.udpPort));
        g.peer->configure(obj({ { "enabled", true } }));
        check(g.status()["role"].toString() == "listen" && ! g.gate->held(), "12: [X19] a first switch-on listens 3 s with its outputs as they are (role listen: the page keeps its role)");
        rig.step();
        check(g.lastOf("beat")["role"].toString() == "listen", "12: [23] ... and its beats say listen, never boot (the page would stand by)");
        rig.run(3.5);
        check(g.config->get().designation == Designation::backup && g.config->get().designationSet && g.hasEvent("designation-auto"),
              "12: a MAIN's beacon heard: this computer is set to BACKUP (designation-auto)");
    }

    // 13. the golden session (scripts/tests/backup_session.jsonl): the handshake's bytes against a real MAIN
    if (want(13)) {
        const File golden = File(STRUKTURE_BACKUP_GOLDEN_DIR).getChildFile("backup_session.jsonl");
        check(golden.existsAsFile(), "13: backup_session.jsonl is there");
        StringArray lines;
        lines.addLines(golden.loadFileAsString());
        lines.removeEmptyStrings();
        var head = juce::JSON::parse(lines[0]);
        check(head["kind"].toString() == "head" && head["token"].toString() == kToken, "13: its head names the token and the nonces");
        const auto norm = uw::normalizeToken(head["token"].toString());
        // every proof, key and MAC in the file, recomputed here
        int verified = 0, bad = 0;
        const auto key = wire::sessionKey(norm, head["session"].toString(), head["clientNonce"].toString(), head["nonce"].toString()).toStdString();
        for (int i = 1; i < lines.size(); ++i) {
            const auto row = juce::JSON::parse(lines[i]);
            const auto text = row["text"].toString().toStdString();
            const auto ch = row["channel"].toString();
            if (ch == "udp" || ch == "tcp-mac") {
                std::string back;
                (wire::open(key, ch == "udp" ? "udp" : "tcp", text, back) == wire::Opened::ok ? verified : bad)++;
            }
        }
        check(verified >= 4 && bad == 0, "13: every MAC'd line verifies (" + String(verified) + ")");
        check(wire::clientProof(norm, head["clientPeer"].toString(), head["serverPeer"].toString(), head["nonce"].toString(), head["clientNonce"].toString())
                  == head["proof"].toString()
              && wire::serverProof(norm, head["serverPeer"].toString(), head["clientPeer"].toString(), head["clientNonce"].toString(), head["nonce"].toString())
                  == head["serverProof"].toString()
              && String(key) == head["sessionKey"].toString(), "13: the proofs and the session key of the file");
        // the client side of the file, played against a real MAIN whose nonces are the file's
        Rig rig;
        auto& m = rig.add({ "MAIN-G", head["serverPeer"].toString(), Designation::main, kToken, 0, {}, false });
        int nonceCall = 0;
        const String n1 = head["nonce"].toString(), n2 = head["session"].toString() + "00000000";
        m.peer->seams.nonceSource = [&nonceCall, n1, n2] { return (nonceCall++ % 2 == 0) ? n1 : n2; };
        String err;
        m.peer->start(err);
        RawClient c;
        c.connect(static_cast<int>(m.status()["tcpPort"]));
        int answered = 0, matched = 0, sentMac = 0;
        String goldenVersion;
        for (int i = 1; i < lines.size(); ++i) {
            const auto row = juce::JSON::parse(lines[i]);
            const String dir = row["dir"].toString(), channel = row["channel"].toString();
            if (dir == "c2s" && channel != "udp") {
                // the file's bytes as they are: a MAC'd line is checked over exactly these
                c.sendRaw(row["text"].toString().toStdString() + "\n");
                if (channel == "tcp-mac") {
                    ++sentMac;
                    const auto v = parse(row["text"].toString().toStdString());
                    if (v["t"].toString() == "versions") goldenVersion = v["ver"].toString();
                }
            }
            if (dir == "s2c" && row.hasProperty("expect")) {
                ++answered;
                const auto got = c.next(rig);
                bool ok = got.isObject();
                if (auto* want = row["expect"].getDynamicObject())
                    for (const auto& p : want->getProperties()) ok = ok && got[p.name].toString() == p.value.toString();
                if (ok) ++matched;
                else std::cerr << "golden line " << i << " got " << juce::JSON::toString(got, true).toStdString() << std::endl;
            }
        }
        check(answered >= 2 && matched == answered, "13: the MAIN answers the golden hello and proof as the file says (" + String(matched) + "/" + String(answered) + ")");
        rig.run(0.5);
        const auto st = m.status();
        check(sentMac >= 2 && static_cast<bool>(st["session"]["up"]) && static_cast<int64>(st["rejected"]["mac"]) == 0
              && st["peer"]["version"].toString() == goldenVersion && goldenVersion.isNotEmpty(),
              "13: the file's MAC'd lines are taken by the MAIN (session up, its versions line read, no MAC refused)");
    }

    // 15. [X2] the LIVE page reloads mid-show: its new page holds no show -> the show-lost takeover 3 s later (F6)
    if (want(15)) {
        Pair p;
        p.a->versionsSent = false;                // a new page: versions first (the show reads "" until it pushes one)
        p.a->show = "";
        p.a->playing = false;
        const double reload = p.rig.clock;
        check(p.rig.until([&] { return p.b->role() == Role::live; }, 6.0), "15: the LIVE page reloaded: the BACKUP takes over");
        check(p.b->roles.back().cause == Cause::showLost && p.rig.clock - reload >= 2.95 && p.rig.clock - reload <= 3.2,
              "15: cause showLost, 3 s after the show went (" + String(p.rig.clock - reload, 3) + " s)");
        check(p.rig.until([&] { return p.a->role() == Role::standby; }, 1.0), "15: the MAIN (alive, fenced on the new term) stands by");
    }

    // 16. a long set: the MAIN's manifest (over the 64 KiB of a pairing line) goes out with its welcome and is read whole
    if (want(16)) {
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main });
        check(rig.until([&] { return a.role() == Role::live; }, 7.0), "16: the MAIN alone: LIVE after 5 s");
        const File src = a.dir.getChildFile("many");
        src.createDirectory();
        juce::Array<var> offers;
        for (int i = 0; i < 700; ++i) {
            const File f = src.getChildFile("stem-" + String(i) + ".wav");
            f.replaceWithText("stem " + String(i));
            offers.add(obj({ { "songId", "song_" + String(i % 40) }, { "sha", "abc" }, { "kind", "stem" },
                             { "rel", "Stems/a-rather-long-folder-name-for-a-stem/" + f.getFileName() }, { "path", f.getFullPathName() },
                             { "size", f.getSize() }, { "title", "Song " + String(i % 40) } }));
        }
        a.peer->pageMessage(obj({ { "kind", "offer" }, { "show", "show-1" }, { "files", offers } }));
        rig.run(8.0);                             // one file hashed a step
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup });
        Rig::link(a, b);
        check(rig.until([&] { return b.lastOf("manifest").isObject(); }, 10.0), "16: the BACKUP gets the manifest right after pairing");
        const auto m = juce::JSON::parse(File(b.lastOf("manifest")["url"].toString()));
        int files = 0;
        if (const auto* songs = m["songs"].getArray()) for (const auto& s : *songs) files += s["files"].size();
        check(files == 700 && File(b.lastOf("manifest")["url"].toString()).getSize() > 65536, "16: all 700 files, a manifest over 64 KiB");
        check(b.countEvents("paired") == 1 && static_cast<bool>(b.status()["session"]["up"]), "16: one pairing: the session never broke on it");
    }

    // 17. switching BACKUP on while sending: LIVE at the stored epoch (no claim); an unpaired BACKUP never; the page's word
    if (want(17)) {
        Rig rig;
        auto& e = rig.add({ "MAIN-E", "eeeeeeeeeeeeeeee", Designation::main, kToken, 5, {}, true, false });
        e.peer->seams.beaconTargets = StringArray();
        e.recentOutput = true;
        e.peer->configure(obj({ { "enabled", true } }));
        check(e.role() == Role::live && e.epoch() == 5, "17: switched on while sending: LIVE at once at its stored 5");
        rig.run(6.0);
        check(e.role() == Role::live && e.epoch() == 5 && static_cast<int64>(e.lastOf("beat")["epoch"]) == 5 && e.roles.size() == 1,
              "17: [26] after the 5 s window it stays at 5: no new term, no epoch change the page would take for a role change");
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 0, {}, true, false });
        b.peer->seams.beaconTargets = StringArray();
        b.recentOutput = true;
        b.peer->configure(obj({ { "enabled", true } }));
        check(b.role() != Role::live && b.gate->held(), "17: [1] a BACKUP never paired, switched on while sending: held, not LIVE");
        rig.run(6.0);
        check(b.role() == Role::standby && ! static_cast<bool>(b.status()["armed"]) && b.epoch() == 0,
              "17: [1] ... it stands by, unarmed, claiming no term until it is paired");
        auto& m = rig.add({ "MAIN-M", "dddddddddddddddd", Designation::main, kToken, 0, {}, true, false });
        m.peer->seams.beaconTargets = StringArray();
        m.recentOutput = false;               // no OSC, DMX or native timecode: the music, MIDI and page LTC are the page's
        m.peer->configure(obj({ { "enabled", true }, { "pageSending", true } }));
        check(m.role() == Role::live && ! m.gate->held(), "17: [6] the page says it sends the show (pageSending): LIVE at once, nothing held");
    }

    // 18. [27]=[48] both computers switched on mid-show at one term: the designated MAIN stays LIVE, never both down
    if (want(18)) {
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 6, [](BackupFile& f) { f.paired.peerId = "bbbbbbbbbbbbbbbb"; }, true, false });
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 6, [](BackupFile& f) { f.paired.peerId = "aaaaaaaaaaaaaaaa"; }, true, false });
        Rig::link(a, b);
        a.recentOutput = b.recentOutput = true;
        a.peer->configure(obj({ { "enabled", true } }));
        b.peer->configure(obj({ { "enabled", true } }));
        check(a.role() == Role::live && b.role() == Role::live, "18: both switched on while sending: both LIVE at their stored 6");
        a.dropTypes = { "hb" };                   // the MAIN's heartbeats are late: it hears the BACKUP LIVE first
        rig.until([&] { return static_cast<bool>(a.status()["session"]["up"]); }, 6.0);
        rig.run(0.5);
        a.dropTypes.clear();
        rig.run(2.0);
        check(a.role() == Role::live && b.role() == Role::standby && a.epoch() == 6 && ! a.gate->held(),
              "18: they meet at one term: the MAIN stays LIVE, the BACKUP stands down");
    }

    // 19. [N-C] a MAIN that hears nothing while its path adapters are Public ([7]: the row reads the adapters, not paths):
    // Public alone holds nothing - it goes LIVE as on any network; only the rows where the BACKUP may be LIVE hold it, and
    // then Public names why it may not hear the BACKUP
    if (want(19)) {
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false });
        a.witness.category = { { "loop-a", "public" }, { "loop-b", "public" } };
        String err;
        a.peer->start(err);
        const bool decidedA = rig.until([&] { return a.role() != Role::boot; }, 7.0);
        check(decidedA && a.role() == Role::live,
              "19: [N-C] nothing heard, the path adapters Public: Public alone holds nothing, LIVE (" + a.status()["bootDecision"].toString() + ")");
        auto& c = rig.add({ "MAIN-C", "cccccccccccccccc", Designation::main, kToken, 8, [](BackupFile& f) { f.lastRole = Role::ambiguous; }, false });
        c.witness.category = a.witness.category;
        c.peer->start(err);
        const bool decided = rig.until([&] { return c.role() != Role::boot; }, 7.0);
        check(decided && c.role() == Role::ambiguous && c.status()["bootDecision"].toString().contains("public"),
              "19: [7] ... a term the BACKUP held as well: AMBIGUOUS, and Public says why it hears nothing (" + c.status()["bootDecision"].toString() + ")");
    }

    // 20. [21] Windows moves the paths to Public after arming, but the heartbeats go on: Public blocks nothing, no veto
    if (want(20)) {
        Pair p;
        p.rig.run(11.0, 0.05);                    // the paths older than the 10 s a path gets: the flip below is no pairing
        p.b->witness.category = { { "loop-a", "public" }, { "loop-b", "public" } };
        p.rig.run(1.0);
        check(p.b->status()["watch"].toString() == "ok" && p.b->status()["publicAdapters"].size() == 2, "20: the paths are Public now and the heartbeats still arrive");
        p.rig.run(11.0, 0.05);
        check(! p.b->hasEvent("public-network"), "20: [R3-N3] no public-network for Public adapters the heartbeats come through");
        p.a->peer->simulateDeath();
        check(p.rig.until([&] { return p.b->role() == Role::live; }, 5.0), "20: [21] the MAIN dies: the takeover (no public veto on paths that passed heartbeats)");
    }

    // 21. [28] the LIVE computer closes its show (id "") and opens another: no longer armed
    if (want(21)) {
        Pair p;
        p.a->playing = false;                     // stopped: closing the show is no show-lost
        p.rig.run(6.0);
        check(static_cast<bool>(p.b->status()["armed"]), "21: armed");
        p.a->show = "";
        p.rig.run(0.5);
        p.a->show = "show-2";
        p.rig.run(0.5);
        check(! static_cast<bool>(p.b->status()["armed"]) && p.b->hasEvent("show-changed") && p.b->role() == Role::standby,
              "21: [28] File > New, then another show: show-changed, no longer armed");
    }

    // 22. [31] the TCP session is down, the LIVE peer's heartbeats go on: BACKUP off on the STANDBY is still refused
    if (want(22)) {
        Pair p;
        p.a->dropTcp = p.b->dropTcp = true;
        check(p.rig.until([&] { return ! static_cast<bool>(p.b->status()["session"]["up"]); }, 3.0), "22: TCP down");
        p.rig.run(0.2);
        const auto r = p.b->peer->configure(obj({ { "enabled", false } }));
        check(! static_cast<bool>(r["ok"]) && r["code"].toString() == "peer-live" && p.b->role() == Role::standby,
              "22: [31] heartbeats alone prove the LIVE peer: BACKUP off refused (peer-live)");
    }

    // 23. [43] the STANDBY quits: the LIVE computer counts it armed no more at once
    if (want(23)) {
        Pair p;
        check(p.rig.until([&] { return p.a->peer->peerArmed(); }, 3.0), "23: the MAIN sees the BACKUP armed");
        p.b->peer->stop("quit");
        p.rig.run(0.2);
        check(! p.a->peer->peerArmed(), "23: [43] the STANDBY said bye: not armed any more (the quit box would say otherwise)");
        p.a->peer->stop("quit");
        p.a->config->flushForQuit(2000);
        check(! BackupConfig::load(Rig::filesOf(p.a->dir)).file.byeArmed, "23: [43] a LIVE quit right after hands nothing over: byeArmed false");
    }

    // 24. [58] the STANDBY stops dead (no FIN): the LIVE computer stops calling it heard and armed after 3 s, not 20
    if (want(24)) {
        Pair p;
        p.b->frozen = true;
        p.rig.run(3.5);
        const auto st = p.a->status();
        check(static_cast<bool>(st["session"]["up"]), "24: the TCP session is still up (no FIN)");
        check(! static_cast<bool>(st["peer"]["heard"]) && ! static_cast<bool>(st["peer"]["armed"]), "24: [58] the BACKUP is neither heard nor counted armed");
    }

    // 25. sockets that fail at start: the boot decision runs and they are tried again; a UDP port taken is said
    if (want(25)) {
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false });
        auto blocker = std::make_unique<juce::StreamingSocket>();
        blocker->createListener(a.tcpPort, "127.0.0.1");
        String err;
        a.peer->start(err);
        check(a.status()["listenCode"].toString() == "port-in-use", "25: the TCP port answers at start: port-in-use");
        check(rig.until([&] { return a.role() == Role::live; }, 7.0), "25: [30] the boot decision still runs: LIVE after 5 s alone");
        rig.run(6.0, 0.05);                       // two more of the 5 s retries, the port still taken
        check(a.countEvents("listen-failed") == 1, "25: [N-D] the taken port is said once, not at every 5 s retry (" + String(a.countEvents("listen-failed")) + ")");
        blocker.reset();
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup });
        Rig::link(a, b);
        check(rig.until([&] { return b.role() == Role::standby && static_cast<bool>(b.status()["session"]["up"]); }, 20.0)
                  && a.status()["listenCode"].toString().isEmpty(),
              "25: [46] the port freed: it listens again by itself and the BACKUP pairs");
        const int otherPort = freePort(false);
        auto blocker2 = std::make_unique<juce::StreamingSocket>();
        blocker2->createListener(otherPort, "127.0.0.1");
        a.peer->configure(obj({ { "tcpPort", otherPort }, { "udpPort", a.udpPort } }));
        rig.run(6.0, 0.05);
        check(a.status()["listenCode"].toString() == "port-in-use" && a.countEvents("listen-failed") == 2,
              "25: [N-D] failed, listening, failed again: said again, once (" + String(a.countEvents("listen-failed")) + ")");
        Rig rig2;
        auto& c = rig2.add({ "MAIN-C", "cccccccccccccccc", Designation::main, kToken, 0, {}, false });
        juce::DatagramSocket squatter(false);
        squatter.bindToPort(c.udpPort);
        c.peer->start(err);
        check(c.status()["listenCode"].toString() == "port-in-use" && c.status()["listenError"].toString().contains("UDP"),
              "25: [49] another program holds the UDP port: port-in-use (never silently shared)");
        rig2.run(11.0, 0.05);
        check(c.countEvents("listen-failed") == 1, "25: [N-D] ... said once while every retry finds it taken (" + String(c.countEvents("listen-failed")) + ")");
        c.peer->configure(obj({ { "enabled", false } }));
        check(c.status()["listenCode"].toString().isEmpty() && c.status()["listenError"].toString().isEmpty(),
              "25: [R3-N6] BACKUP off: nothing listens, so nothing failed to (" + c.status()["listenCode"].toString() + ")");
        c.peer->configure(obj({ { "enabled", true } }));
        check(c.status()["listenCode"].toString() == "port-in-use" && c.countEvents("listen-failed") == 2,
              "25: [R3-N6] switched on again, the port still taken: said again (" + String(c.countEvents("listen-failed")) + ")");
    }

    // 26. [17]=[33] backup.json unreadable, then SET TOKEN: the service runs again as at boot
    if (want(26)) {
        Rig rig;
        auto& old = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false });
        for (const auto& f : Rig::filesOf(old.dir)) f.replaceWithText("{ not json");
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false }, &old);
        old.peer.reset();
        a.peer->seams.beaconTargets = StringArray("127.0.0.1:9");   // a fresh file has the default ports: its beacons go nowhere
        String err;
        a.peer->start(err);
        check(a.config->corrupt() && a.role() == Role::ambiguous && a.gate->held(), "26: backup.json unreadable: held, AMBIGUOUS");
        a.peer->setToken(kToken);
        check(rig.until([&] { return a.role() == Role::live; }, 7.0) && ! static_cast<bool>(a.status()["corrupt"]),
              "26: [17] SET TOKEN sets the pair up again: it boots as usual (LIVE after 5 s alone)");
        check(a.peer->takeOver(obj({ { "force", true } }))["code"].toString() != "off", "26: TAKE OVER is no longer refused as off");
    }

    // 27. [42] a show of 30 MiB of parts, all at once: paced on one session, never cut at 24 MiB and resent forever
    if (want(27)) {
        Pair p(false);
        juce::Array<var> parts;
        var table(new juce::DynamicObject());
        const String text = String::repeatedString("x", 1 << 20);
        for (int i = 0; i < 30; ++i) {
            const String key = "song:s" + String(i).paddedLeft('0', 2), hash = "h" + String(1000 + i);
            parts.add(obj({ { "key", key }, { "hash", hash }, { "text", text } }));
            table.getDynamicObject()->setProperty(key, hash);
        }
        p.a->peer->pageMessage(obj({ { "kind", "publish" }, { "show", "show-1" }, { "rev", 2 }, { "full", true }, { "parts", parts }, { "table", table } }));
        std::set<String> got;
        p.rig.until([&] {
            for (const auto& m : p.b->inbox)
                if (m["kind"].toString() == "parts") for (const auto& x : *m["parts"].getArray()) got.insert(x["key"].toString());
            return got.size() >= 30;
        }, 30.0);
        check(got.size() == 30 && p.b->countEvents("paired") == 1, "27: [42] every part arrives on the first session (" + String(static_cast<int>(got.size())) + " of 30, "
              + String(p.b->countEvents("paired")) + " pairing)");
    }

    // 28. [4]=[8] a direct cable that comes up after pairing: the MAIN's new address becomes a path that carries heartbeats
    if (want(28)) {
        Pair p(false);
        NetInterface cable;
        cable.name = "Cable";
        cable.ip = { 127, 0, 0, 3 };
        cable.prefixLength = 8;
        cable.broadcast = { 127, 255, 255, 255 };
        cable.kind = "ethernet";
        cable.adapterId = "cable";
        p.a->adapters.push_back(cable);
        bool alive = false;
        p.rig.until([&] {
            alive = false;
            const auto paths = p.b->status()["peer"]["paths"];
            if (const auto* list = paths.getArray())
                for (const auto& x : *list) alive = alive || (x["peer"].toString() == "127.0.0.3" && x["state"].toString() == "ok");
            return alive;
        }, 5.0);
        check(alive, "28: [4]=[8] a path to the MAIN's new address, alive, with no new pairing");
        check(p.b->countEvents("paired") == 1, "28: one pairing");
    }

    // 29. [32] the MAIN's traffic from an adapter it does not pair on (Wi-Fi) is the MAIN's: never an independent witness
    if (want(29)) {
        Pair p;
        NetInterface wifi;
        wifi.name = "Wi-Fi";
        wifi.ip = { 127, 0, 0, 9 };
        wifi.prefixLength = 8;
        wifi.broadcast = { 127, 255, 255, 255 };
        wifi.kind = "wifi";
        wifi.adapterId = "wifi";
        p.a->adapters.push_back(wifi);
        p.rig.run(2.0);
        p.b->witness.heard = { { "osc", "127.0.0.9", p.b->now() } };   // the MAIN's OSC over Wi-Fi, heard by the STANDBY
        p.rig.run(0.3);
        p.a->peer->simulateDeath();
        check(p.rig.until([&] { return p.b->role() == Role::live; }, 5.0), "29: [32] the MAIN dies: its own Wi-Fi traffic stopping is no deaf veto - the takeover");
    }

    // 31. [N-A] a computer switched on mid-show while sending, its stored term newer than the LIVE computer's: it stands
    // down the moment it hears the show, claiming nothing - the computer that runs the show is never fenced, and its page
    // hears no new epoch
    if (want(31)) {
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 3, [](BackupFile& f) { f.paired.peerId = "bbbbbbbbbbbbbbbb"; } });
        check(rig.until([&] { return a.role() == Role::live; }, 7.0) && a.epoch() == 3, "31: the MAIN alone: LIVE at its stored 3");
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 8, [](BackupFile& f) { f.paired.peerId = "aaaaaaaaaaaaaaaa"; }, true, false });
        Rig::link(a, b);
        b.recentOutput = true;
        b.peer->configure(obj({ { "enabled", true } }));
        check(b.role() == Role::live && b.epoch() == 8, "31: the BACKUP switched on while sending: LIVE at its stored 8 (a term newer than the MAIN's)");
        const auto aRoles = a.roles.size();
        const int aZero = a.zeroFrames;
        check(rig.until([&] { return b.role() == Role::standby; }, 5.0) && b.hasEvent("standby") && b.roles.back().cause == Cause::enable,
              "31: [N-A] it hears the LIVE MAIN: it stands down at once (event standby)");
        rig.run(2.0);
        check(a.role() == Role::live && a.roles.size() == aRoles && a.zeroFrames == aZero && ! a.gate->held() && ! a.hasEvent("taken-over"),
              "31: [N-A] the MAIN that runs the show is never fenced: LIVE, no role change, no zero frame, nothing held");
        check(a.epoch() == 3 && static_cast<int64>(a.lastOf("beat")["epoch"]) == 3,
              "31: [N-A] ... and no epoch-only change reaches its page (its beats say 3, the term it went LIVE at)");
        check(rig.until([&] { return static_cast<bool>(b.status()["armed"]); }, 5.0) && static_cast<int64>(b.status()["peer"]["epoch"]) == 8,
              "31: [N-A] on the wire the pair agrees (the MAIN heartbeats at 8): the BACKUP arms");
    }
    if (want(31)) {
        // the other way: the MAIN switched on at a stored 9 beside the BACKUP that runs the show at 4
        Rig rig;
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 2, [](BackupFile& f) { f.paired.peerId = "aaaaaaaaaaaaaaaa"; } });
        check(rig.until([&] { return b.role() == Role::standby; }, 7.0), "31: the BACKUP alone stands by");
        b.peer->takeOver(obj({ { "force", true } }));
        check(b.role() == Role::live && b.epoch() == 4, "31: TAKE OVER ANYWAY: the BACKUP runs the show at 4");
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 9, [](BackupFile& f) { f.paired.peerId = "bbbbbbbbbbbbbbbb"; }, true, false });
        Rig::link(a, b);
        a.recentOutput = true;
        a.peer->configure(obj({ { "enabled", true } }));
        check(a.role() == Role::live && a.epoch() == 9, "31: the MAIN switched on while sending: LIVE at its stored 9");
        const auto bRoles = b.roles.size();
        check(rig.until([&] { return a.role() == Role::standby; }, 5.0) && a.roles.back().cause == Cause::enable,
              "31: [N-A] the MAIN hears the LIVE BACKUP and stands down: an unheard claimant always loses, the MAIN too");
        rig.run(2.0);
        check(b.role() == Role::live && b.roles.size() == bRoles && b.epoch() == 4 && ! b.gate->held(),
              "31: [N-A] the BACKUP that runs the show stays LIVE at 4 - never fenced by the MAIN's stored 9");
    }

    // 32. [N-B] a MAIN switched on while sending at a term the BACKUP held, settled by the BACKUP's first word (it stands
    // by): this MAIN runs the show in that term, so a lone start goes LIVE there - through BACKUP off too ([R3-N5]
    // liveEpoch). [S3] Until a word settles the switch-on, no liveEpoch is written
    if (want(32)) {
        Rig rig;
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 6, [](BackupFile& f) { f.paired.peerId = "aaaaaaaaaaaaaaaa"; } });
        b.readyComplete = false;                  // never armed: the MAIN's quit below hands nothing over
        check(rig.until([&] { return b.role() == Role::standby; }, 7.0), "32: the BACKUP alone stands by");
        auto& old = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 6,
                              [](BackupFile& f) { f.lastRole = Role::standby; f.paired.peerId = "bbbbbbbbbbbbbbbb"; }, true, false });
        old.recentOutput = true;
        old.peer->configure(obj({ { "enabled", true } }));
        check(old.role() == Role::live && old.epoch() == 6 && holderOf(6) == Designation::backup, "32: switched on while sending: LIVE at the stored 6, a term the BACKUP held");
        rig.run(1.0);
        check(old.config->get().liveEpoch == 0, "32: [S3] no word of the BACKUP yet: the switch-on is not settled, no liveEpoch written");
        Rig::link(old, b);
        check(rig.until([&] { return static_cast<bool>(b.status()["session"]["up"]) && old.config->get().liveEpoch == 6; }, 10.0)
                  && old.role() == Role::live && b.role() == Role::standby,
              "32: [N-B] the BACKUP's first word: it stands by, so this MAIN runs the show at 6 (liveEpoch 6)");
        b.peer->stop("quit");
        rig.run(0.5);
        old.peer->configure(obj({ { "enabled", false } }));
        check(old.config->get().lastRole == Role::off && old.config->get().liveEpoch == 6, "32: [R3-N5] BACKUP off: lastRole off, liveEpoch 6 kept");
        old.recentOutput = false;
        old.peer->configure(obj({ { "enabled", true } }));
        const bool again = rig.until([&] { return old.role() != Role::boot; }, 7.0);
        check(again && old.role() == Role::live && old.epoch() == 6,
              "32: [R3-N5] switched on again alone, sending nothing: LIVE at 6, never AMBIGUOUS backup-term (" + old.status()["bootDecision"].toString() + ")");
        old.peer->stop("quit");
        old.config->flushForQuit(2000);
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 6, {}, false }, &old);
        old.peer.reset();
        String err;
        a.peer->start(err);
        const bool decided = rig.until([&] { return a.role() != Role::boot; }, 7.0);
        check(decided && a.role() == Role::live && a.epoch() == 6,
              "32: [N-B] its next lone start goes LIVE at 6, never AMBIGUOUS backup-term (" + a.status()["bootDecision"].toString() + ")");
    }
    if (want(32)) {
        // [S3] a MAIN that once ran the show at 6 (liveEpoch 6) switched on while sending beside the BACKUP that runs the show
        // at 6: the BACKUP's first word makes it stand down, and the stand-down in that term clears liveEpoch - so when it
        // stops there and starts alone it asks first: the BACKUP may still run the show at 6, unheard
        Rig rig;
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 4, [](BackupFile& f) { f.paired.peerId = "aaaaaaaaaaaaaaaa"; } });
        check(rig.until([&] { return b.role() == Role::standby; }, 7.0), "32: the BACKUP alone stands by");
        b.peer->takeOver(obj({ { "force", true } }));
        check(b.role() == Role::live && b.epoch() == 6, "32: TAKE OVER ANYWAY: the BACKUP runs the show at 6");
        auto& old = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 6,
                              [](BackupFile& f) { f.paired.peerId = "bbbbbbbbbbbbbbbb"; f.liveEpoch = 6; }, true, false });
        old.recentOutput = true;
        old.peer->configure(obj({ { "enabled", true } }));
        check(old.role() == Role::live && old.epoch() == 6, "32: [S3] the MAIN switched on while sending: LIVE at its stored 6, not settled");
        Rig::link(old, b);
        check(rig.until([&] { return old.role() == Role::standby; }, 5.0) && old.roles.back().cause == Cause::enable && b.role() == Role::live,
              "32: [S3] the BACKUP's first word: it runs the show, the MAIN stands down");
        check(old.config->get().liveEpoch == 0, "32: [S3] ... and the stand-down in that term clears liveEpoch (" + String(old.config->get().liveEpoch) + ")");
        old.peer->simulateDeath();                // it stops there, as STANDBY
        old.config->flushForQuit(2000);
        b.frozen = true;                          // the BACKUP runs on at 6, unheard
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 6, {}, false }, &old);
        old.peer.reset();
        String err;
        a.peer->start(err);
        const bool decided = rig.until([&] { return a.role() != Role::boot; }, 7.0);
        check(decided && a.role() == Role::ambiguous && a.status()["bootDecision"].toString().contains("backup-term"),
              "32: [S3] its lone start asks first - AMBIGUOUS backup-term, never LIVE beside the BACKUP's 6 (" + a.status()["bootDecision"].toString() + ")");
    }

    // 33. [N-E] the four-path rig: two networks in one subnet (a link-local show network and a link-local direct cable),
    // Loop A the show network and Loop B the cable. The cross pairs never deliver: unused, never shown QUIET, probed every
    // 30 s. [S1] The show adapters go by subnet alone: the cable shares the show network's subnet, so both are show
    // adapters and a pulled show cable keeps sn 1 while the cable carries the heartbeats - no link takeover, never two
    // LIVE (the safe side: TAKE OVER by hand; test 36 gives the cable a subnet of its own)
    if (want(33)) {
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main });
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup });
        a.dropPaths = b.dropPaths = { "127.0.0.1>127.0.0.2", "127.0.0.2>127.0.0.1" };
        a.targets = { "127.0.0.77" };                              // the lighting desk on the show network
        a.witness.heard = { { "djlink", "127.0.0.78", a.now() } }; // a player on the show network
        Rig::link(a, b);
        check(rig.until([&] { return a.role() == Role::live && static_cast<bool>(b.status()["armed"]); }, 12.0), "33: paired over the two networks, armed");
        rig.run(11.0, 0.05);
        // each path a word "local>peer=state" (the status copied first: its arrays live in it)
        const auto pathStates = [&] {
            const auto paths = b.status()["peer"]["paths"];
            StringArray s;
            if (const auto* list = paths.getArray())
                for (const auto& x : *list) s.add(x["local"].toString() + ">" + x["peer"].toString() + "=" + x["state"].toString());
            return s;
        };
        auto states = pathStates();
        check(states.size() == 2 && ! states.joinIntoString(" ").contains("quiet"),
              "33: [N-E] the cross pairs never delivered: unused, never shown QUIET (" + states.joinIntoString(" ") + ")");
        const auto w = a.status()["witness"];
        check(w["showAdapters"].size() == 2 && static_cast<int>(w["sn"]) == 1,
              "33: [S1] the show adapters by subnet: Loop A and the cable that shares its subnet (" + String(w["showAdapters"].size()) + ")");
        a.dropPaths.clear();
        b.dropPaths.clear();
        const bool back = rig.until([&] { states = pathStates(); return states.size() == 4 && ! states.joinIntoString(" ").contains("quiet"); }, 35.0, 0.05);
        check(back, "33: [N-E] an unused path is probed every 30 s: once it carries, it is a path again (" + states.joinIntoString(" ") + ")");
        a.dropPaths = b.dropPaths = { "127.0.0.1>127.0.0.2", "127.0.0.2>127.0.0.1" };
        a.witness.heard = { { "djlink", "127.0.0.78", a.now() } };
        a.adapters.erase(a.adapters.begin());                      // the MAIN's show cable is pulled: Loop A goes
        bool tookOver = false;
        rig.until([&] { tookOver = tookOver || b.role() == Role::live; return tookOver; }, 6.0);
        check(! tookOver && a.role() == Role::live && b.role() == Role::standby && ! b.hasEvent("took-over") && a.status()["witness"]["sn"].toString() == "1",
              "33: [S1] the MAIN's show cable pulled: the cable in its subnet keeps sn 1 - no link takeover of a MAIN that may still send the show");
    }

    // 34. [N-F] the first heartbeats over a path the peer has not said yet (a cable that came up after pairing, its `addr`
    // line not through - here the TCP session is down): the session's key opens them, so the address is learnt, not refused
    if (want(34)) {
        Pair p;
        p.a->dropTcp = p.b->dropTcp = true;
        check(p.rig.until([&] { return ! static_cast<bool>(p.b->status()["session"]["up"]); }, 3.0), "34: TCP down (the heartbeats go on)");
        p.rig.run(0.5);
        const auto refused = static_cast<int64>(p.b->status()["rejected"]["session"]);
        NetInterface cable;
        cable.name = "Cable";
        cable.ip = { 127, 0, 0, 3 };
        cable.prefixLength = 8;
        cable.broadcast = { 127, 255, 255, 255 };
        cable.kind = "ethernet";
        cable.adapterId = "cable";
        p.a->adapters.push_back(cable);
        bool alive = false;
        p.rig.until([&] {
            alive = false;
            const auto paths = p.b->status()["peer"]["paths"];
            if (const auto* list = paths.getArray())
                for (const auto& x : *list) alive = alive || (x["peer"].toString() == "127.0.0.3" && x["state"].toString() == "ok");
            return alive;
        }, 3.0);
        check(alive, "34: [N-F] the cable's first heartbeat makes its address the peer's: a path to it at once, with no `addr` line");
        check(static_cast<int64>(p.b->status()["rejected"]["session"]) == refused && p.b->role() == Role::standby,
              "34: [N-F] ... and none of its heartbeats was refused as another session's (" + p.b->status()["rejected"]["session"].toString() + ")");
    }

    // 35. [S1] a Wi-Fi in the show network's subnet is a show adapter like every adapter there (no path adapter, so no
    // heartbeat runs on it): a blip of the show cable, of the Wi-Fi, or of the other wired adapter takes nothing over
    if (want(35)) {
        NetInterface wifi;
        wifi.name = "Wi-Fi";
        wifi.ip = { 127, 0, 0, 9 };
        wifi.prefixLength = 8;
        wifi.broadcast = { 127, 255, 255, 255 };
        wifi.kind = "wifi";
        wifi.adapterId = "wifi";
        const auto showAdapterNames = [](const Node& n) {
            StringArray s;
            const auto w = n.status()["witness"];
            if (const auto* list = w["showAdapters"].getArray()) for (const auto& x : *list) s.add(x.toString());
            return s;
        };
        // the adapter out for 4 s (past the 3 s link limit) and back: true when nothing was taken over
        const auto blip = [](Rig& rig, Node& a, Node& b, const String& id) {
            const auto it = std::find_if(a.adapters.begin(), a.adapters.end(), [&](const NetInterface& n) { return n.adapterId == id; });
            if (it == a.adapters.end()) return false;
            const auto saved = *it;
            a.adapters.erase(it);
            rig.run(4.0);
            a.adapters.push_back(saved);
            rig.run(1.0);
            return a.role() == Role::live && b.role() == Role::standby && ! b.hasEvent("took-over");
        };
        {
            Pair p;
            p.a->adapters.push_back(wifi);
            p.a->targets = { "127.0.0.77" };                         // the lighting desk on the show network
            p.rig.run(1.0);
            const auto names = showAdapterNames(*p.a);
            check(names.size() == 3 && names.contains("Loop A") && names.contains("Loop B") && names.contains("Wi-Fi"),
                  "35: [S1] the show adapters: every adapter whose subnet holds the desk - Loop A, Loop B and the Wi-Fi (" + names.joinIntoString(", ") + ")");
            check(blip(p.rig, *p.a, *p.b, "loop-a"), "35: [S1] the show cable out 4 s, the Wi-Fi still on the show network: sn 1, nothing taken over");
            check(blip(p.rig, *p.a, *p.b, "wifi"), "35: [S1] the Wi-Fi out 4 s: nothing taken over");
            check(blip(p.rig, *p.a, *p.b, "loop-b"), "35: [S1] Loop B out 4 s: nothing taken over");
        }
    }

    // 36. [S1] the direct cable in a subnet of its own (fixed addresses on both ends), DJ Link on the show NIC and a player
    // heard there: the DJ Link interface's subnet holds only the show NIC, so it is the one show adapter, and a pulled show
    // cable reads sn 0 over the cable's heartbeats - the link takeover. Both computers: Loop A 127.0.0.x/24 the show network
    // (the MAIN's show NIC 127.0.0.5), the cable 127.0.1.2/24 a network of its own
    if (want(36)) {
        const auto own = [](Node& n, bool main) {
            n.adapters[0].prefixLength = 24;
            n.adapters[0].broadcast = { 127, 0, 0, 255 };
            if (main) { n.adapters[0].name = "Show"; n.adapters[0].ip = { 127, 0, 0, 5 }; n.adapters[0].adapterId = "show"; }
            n.adapters[1].name = "Cable";
            n.adapters[1].ip = { 127, 0, 1, 2 };
            n.adapters[1].prefixLength = 24;
            n.adapters[1].broadcast = { 127, 0, 1, 255 };
            n.adapters[1].adapterId = "cable";
        };
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main, kToken, 0, {}, false });
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup, kToken, 0, {}, false });
        own(a, true);
        own(b, false);
        // the DJ Link interface (the MAIN's show NIC), and an OSC route to the other StruKture over the cable: the peer's
        // address makes no show adapter of the cable
        a.targets = { "127.0.0.5", "127.0.1.2" };
        a.witness.heard = { { "djlink", "127.0.0.78", a.now() } }; // a player on the show network
        String err;
        a.peer->start(err);
        b.peer->start(err);
        Rig::link(a, b);
        check(rig.until([&] { return a.role() == Role::live && static_cast<bool>(b.status()["armed"]); }, 12.0), "36: paired over the two networks, armed");
        rig.run(1.0);
        const auto w = a.status()["witness"];
        check(w["showAdapters"].size() == 1 && w["showAdapters"][0].toString() == "Show" && static_cast<int>(w["sn"]) == 1,
              "36: [S1] the show NIC is the one show adapter: the cable's own subnet holds no show address (the peer's is none)");
        a.witness.heard = { { "djlink", "127.0.0.78", a.now() } };
        a.adapters.erase(a.adapters.begin());                      // the MAIN's show cable is pulled: its show NIC goes
        check(rig.until([&] { return a.status()["witness"]["sn"].toString() == "0"; }, 1.0), "36: [S1] the show cable pulled: sn 0");
        check(rig.until([&] { return b.role() == Role::live; }, 6.0) && b.roles.back().cause == Cause::link,
              "36: [S1] ... over the cable's heartbeats, the BACKUP takes over (cause link)");
        check(rig.until([&] { return a.role() == Role::standby; }, 2.0), "36: ... and the MAIN, fenced over the cable, stands by");
    }

    // 37. [R3-N2] [R3-N3] the BACKUP's direct cable on a network Windows calls Public, the firewall letting nothing in there:
    // its paths never deliver, yet they are no unused cross pairs - shown QUIET, so the Public warning names the cable - and
    // the LOG says public-network once, after the 10 s a path gets, never at the pairing
    if (want(37)) {
        Rig rig;
        auto& a = rig.add({ "MAIN-A", "aaaaaaaaaaaaaaaa", Designation::main });
        auto& b = rig.add({ "BACKUP-B", "bbbbbbbbbbbbbbbb", Designation::backup });
        b.witness.category = { { "loop-b", "public" } };           // the BACKUP's Loop B is Public ...
        a.dropTo = { "127.0.0.2" };                                // ... and nothing gets in by it
        Rig::link(a, b);
        check(rig.until([&] { return static_cast<bool>(b.status()["session"]["up"]); }, 10.0), "37: paired over Loop A");
        rig.run(2.0);
        check(! b.hasEvent("public-network"), "37: [R3-N3] no public-network at the pairing");
        rig.run(10.0, 0.05);
        StringArray quiet;
        const auto st = b.status();
        if (const auto* list = st["peer"]["paths"].getArray())
            for (const auto& x : *list)
                if (x["local"].toString() == "127.0.0.2" && x["state"].toString() == "quiet" && x["adapter"].toString() == "Loop B") quiet.add(x["peer"].toString());
        check(quiet.size() == 2 && st["publicAdapters"].size() == 1 && st["publicAdapters"][0].toString() == "Loop B",
              "37: [R3-N2] the Public cable's paths never delivered: shown QUIET (never hidden as unused), each naming its adapter Loop B as publicAdapters does ("
                  + quiet.joinIntoString(", ") + ")");
        check(b.countEvents("public-network") == 1, "37: [R3-N3] public-network once, for the Public adapter that passes nothing");
    }

    // 38. a file that takes long arrives; a part that a newer one replaced takes only its own file with it [0.64.0]
    if (want(38)) {
        Pair p;
        const File src = p.a->dir.getChildFile("long.wav");
        juce::MemoryBlock bytes(480u << 10);
        for (size_t i = 0; i < bytes.getSize(); ++i) static_cast<uint8_t*>(bytes.getData())[i] = static_cast<uint8_t>(i * 31);
        src.replaceWithData(bytes.getData(), bytes.getSize());
        const String sha = juce::SHA256(src).toHexString();
        p.a->playing = true;
        p.a->peer->limits.filePlayingBps = 3072.0;   // 160 s
        p.a->peer->pageMessage(obj({ { "kind", "offer" }, { "show", "show-1" }, { "files", juce::Array<var> {
            obj({ { "songId", "song_a" }, { "sha", "abc123" }, { "kind", "audio" }, { "rel", "Source/long.wav" }, { "path", src.getFullPathName() },
                  { "size", src.getSize() }, { "title", "Song A" } }) } } }));
        p.rig.until([&] { return p.b->lastOf("manifest").isObject(); }, 5.0);
        const File dst = p.b->home.getChildFile("Backup").getChildFile("long.wav");
        p.b->peer->pageMessage(obj({ { "kind", "fetch" }, { "files", juce::Array<var> {
            obj({ { "songId", "song_a" }, { "kind", "audio" }, { "rel", "Source/long.wav" }, { "size", src.getSize() }, { "sha256", sha },
                  { "dst", dst.getFullPathName() }, { "replace", false } }) } } }));
        const double started = p.rig.clock;
        String reasons;
        int done = 0;
        p.rig.until([&] {
            done = 0;
            reasons.clear();
            for (const auto& m : p.b->inbox) {
                if (m["kind"].toString() != "files") continue;
                done += m["done"].size();
                for (const auto& f : *m["failed"].getArray()) reasons << f["reason"].toString() << " ";
            }
            return done > 0 || reasons.isNotEmpty();
        }, 250.0, 0.05);
        check(done == 1 && reasons.isEmpty() && p.rig.clock - started > 125.0,
              "38: a file that takes over two minutes is copied, not given up while it still comes in (" + reasons.trim() + " after " + String(p.rig.clock - started, 0) + " s)");
        // the link stays up and nothing comes: given up after the same two minutes
        p.a->peer->limits.filePlayingBps = 1.0e-6;
        const File dst2 = p.b->home.getChildFile("Backup").getChildFile("long-2.wav");
        p.b->peer->pageMessage(obj({ { "kind", "fetch" }, { "files", juce::Array<var> {
            obj({ { "songId", "song_a" }, { "kind", "audio" }, { "rel", "Source/long.wav" }, { "size", src.getSize() }, { "sha256", sha },
                  { "dst", dst2.getFullPathName() }, { "replace", false } }) } } }));
        const bool gaveUp = p.rig.until([&] {
            const auto* list = p.b->lastOf("files")["failed"].getArray();
            return list != nullptr && list->getFirst()["reason"].toString() == "timeout";
        }, 140.0, 0.05);
        check(gaveUp, "38: one that stops coming is given up after two minutes");

        const auto publish = [&](int rev, const String& hash) {
            p.a->peer->pageMessage(obj({ { "kind", "publish" }, { "show", "show-1" }, { "rev", rev }, { "full", false },
                                         { "parts", juce::Array<var> { obj({ { "key", "project" }, { "hash", hash }, { "text", "{\"rev\":" + String(rev) + "}" } }) } },
                                         { "table", obj({ { "project", hash } }) } }));
            var part;
            const bool came = p.rig.until([&] {
                if (const auto* list = p.b->lastOf("parts")["parts"].getArray()) part = list->getFirst();
                return part["hash"].toString() == hash;
            }, 5.0);
            check(came, "38: part " + hash + " arrives");
            return File(part["url"].toString());
        };
        publish(3, "h3");
        const File newer = publish(4, "h4");
        const auto applied = [&](const String& hash, bool ok) {
            p.b->peer->pageMessage(obj({ { "kind", "applied" }, { "parts", juce::Array<var> { obj({ { "key", "project" }, { "hash", hash }, { "rev", 4 }, { "ok", ok } }) } } }));
        };
        applied("h3", false);
        check(newer.existsAsFile(), "38: the page's word on the older part leaves the newer one's file for it to read");
        applied("h4", true);
        check(! newer.exists(), "38: its own word takes it away");
    }

    // 14. scripts/backup_fake.py as the MAIN: pair, heartbeat, die -> takeover; then as a returning MAIN: reclaim
    if (want(14)) {
        const File fake(STRUKTURE_BACKUP_FAKE);
        const auto python = fake.existsAsFile() ? pythonCommand() : String();
        if (! fake.existsAsFile()) std::cout << "14: skipped: no fake peer\n";
        else if (python.isEmpty()) std::cout << "14: skipped: no Python\n";
        else {
            // a real-time BACKUP with its own threads; the fake is the LIVE MAIN on 127.0.0.1
            File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture-backup-fake-" + uw::makeNonce());
            dir.createDirectory();
            const int fakeTcp = freePort(false), fakeUdp = freePort(true), myUdp = freePort(true);
            {
                BackupConfig c(Rig::filesOf(dir));
                c.update([&](BackupFile& f) {
                    f.enabled = true; f.designation = Designation::backup; f.designationSet = true; f.token = kToken;
                    f.tokenId = wire::tokenId(tokenNorm); f.peerId = "bbbbbbbbbbbbbbbb"; f.tcpPort = fakeTcp; f.udpPort = myUdp;
                    f.peerAddress = "127.0.0.1:" + String(fakeTcp);
                });
                c.flushForQuit(2000);
            }
            BackupConfig config(Rig::filesOf(dir));
            OutputGate gate(config.bootHeld());
            gate.setBackupOn(true, StandbyAudio::silent);
            std::vector<RoleChange> roles;
            std::mutex rolesLock;
            {
                BackupPeer peer(gate, config);
                auto& L = peer.limits;
                L.armMs = 1000; L.startGraceMs = 500; L.beaconJitterMs = 0;
                peer.seams.interfaces = [] { return std::vector<NetInterface> {}; };
                peer.seams.peerRule = [](const String&, const String&, bool) { return true; };
                peer.seams.beaconTargets = StringArray("127.0.0.1:" + String(fakeUdp));
                peer.seams.onRole = [&](const RoleChange& c) { std::lock_guard<std::mutex> g(rolesLock); roles.push_back(c); };
                peer.seams.tempDir = dir.getChildFile("tmp");
                peer.setAppInfo("0.43.0", "160", "BACKUP-PY");
                String err;
                peer.start(err);
                std::atomic<bool> feeding { true };
                std::thread page([&] {
                    // the BACKUP's page: versions, pushes, and readiness for the fake's show
                    peer.pageMessage(obj({ { "kind", "versions" }, { "sch", 9 }, { "anv", 1 }, { "ev", "strukture.eval.3" }, { "lf", "strukture.lanes.1" },
                                           { "home", dir.getChildFile("home").getFullPathName() }, { "rxMono", monoNow() } }));
                    int i = 0;
                    while (feeding.load()) {
                        const double t = monoNow();
                        peer.pageMessage(obj({ { "kind", "push" }, { "rxMono", t }, { "pageMonoSec", t }, { "hz", 60.0 }, { "bz", "" }, { "bzs", 0 }, { "pl", true },
                                               { "str", false }, { "midiHeld", 0 }, { "tp", var() }, { "lv", 0 },
                                               { "show", obj({ { "id", "show-py" }, { "name", "Py" }, { "path", "" }, { "rev", 3 } }) } }));
                        if (i++ % 5 == 0)
                            peer.pageMessage(obj({ { "kind", "ready" }, { "rxMono", t }, { "showId", "show-py" }, { "appliedRev", 3 }, { "complete", true },
                                                   { "locked", true }, { "transportErrMs", 3 }, { "current", obj({ { "songId", "song_py" }, { "ready", true } }) } }));
                        juce::Thread::sleep(50);
                    }
                });
                juce::ChildProcess p;
                const StringArray cmd { python, "-B", fake.getFullPathName(), "--as", "main", "--token", kToken, "--listen", "127.0.0.1:" + String(fakeTcp),
                                        "--udp-port", String(fakeUdp), "--peer", "127.0.0.1:" + String(fakeTcp) + "/" + String(myUdp), "--play", "song_py:10",
                                        "--show", "show-py", "--rev", "3", "--die-after", "6", "--json" };
                const bool launched = p.start(cmd);
                check(launched, "14: the fake MAIN starts");
                const double t0 = realMs();
                bool paired = false, standby = false, armed = false, took = false;
                while (launched && realMs() - t0 < 15000.0 && ! took) {
                    const auto st = peer.status(0);
                    paired = paired || static_cast<bool>(st["session"]["up"]);
                    standby = standby || st["role"].toString() == "standby";
                    armed = armed || static_cast<bool>(st["armed"]);
                    took = st["role"].toString() == "live";
                    juce::Thread::sleep(20);
                }
                const auto out = p.readAllProcessOutput();
                p.waitForProcessToFinish(5000);
                check(paired && standby, "14: the native BACKUP pairs with the fake MAIN and stands by");
                check(armed, "14: in step with the fake's heartbeats: armed");
                check(took, "14: the fake dies (no bye): the native BACKUP takes over");
                if (! (paired && took)) std::cerr << out.toStdString() << std::endl;
                {
                    std::lock_guard<std::mutex> g(rolesLock);
                    check(! roles.empty() && roles.back().role == Role::live && roles.back().cause == Cause::quiet, "14: cause quiet");
                }
                // the fake comes back as the MAIN and RECLAIMs
                const auto e = static_cast<int64>(peer.status(0)["epoch"]);
                juce::ChildProcess q;
                const StringArray cmd2 { python, "-B", fake.getFullPathName(), "--as", "main", "--token", kToken, "--listen", "127.0.0.1:" + String(fakeTcp),
                                         "--udp-port", String(fakeUdp), "--peer", "127.0.0.1:" + String(fakeTcp) + "/" + String(myUdp), "--show", "show-py",
                                         "--rev", "3", "--epoch", String(e), "--reclaim-at", "3", "--seconds", "8", "--json", "--check" };
                const bool again = q.start(cmd2);
                const double t1 = realMs();
                bool backToStandby = false;
                int64 standbyEpoch = 0;
                while (again && realMs() - t1 < 15000.0 && ! backToStandby) {
                    // the hand-over is done when the native computer stands by at the fake's new term (the fake LIVE)
                    const auto st = peer.status(0);
                    backToStandby = st["role"].toString() == "standby" && st["peer"]["role"].toString() == "live";
                    standbyEpoch = static_cast<int64>(st["epoch"]);
                    juce::Thread::sleep(20);
                }
                const auto out2 = q.readAllProcessOutput();
                q.waitForProcessToFinish(10000);
                const auto after = standbyEpoch;
                check(backToStandby && after == nextEpoch(e, Designation::main),
                      "14: the fake RECLAIMs: the native computer stands by at the MAIN's new term (" + String(e) + " -> " + String(after) + ")");
                if (! backToStandby || after != nextEpoch(e, Designation::main)) std::cerr << out2.toStdString() << std::endl;
                check(q.getExitCode() == 0, "14: the fake's own checks pass (exit " + String(q.getExitCode()) + ")");
                feeding = false;
                page.join();
                peer.stop("closing");
            }
            dir.deleteRecursively();
        }
    }

    // 30. [25]=[44] a hand-over whose abort reaches the LIVE computer after it stood down at T: it takes the show back at
    // once, not 3 s later (the fake BACKUP proposes, never goes LIVE, and aborts 0.4 s after asking)
    if (want(30)) {
        const File fake(STRUKTURE_BACKUP_FAKE);
        const auto python = fake.existsAsFile() ? pythonCommand() : String();
        if (! fake.existsAsFile()) std::cout << "30: skipped: no fake peer\n";
        else if (python.isEmpty()) std::cout << "30: skipped: no Python\n";
        else {
            File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture-backup-abort-" + uw::makeNonce());
            dir.createDirectory();
            const int myTcp = freePort(false), myUdp = freePort(true), fakeUdp = freePort(true);
            {
                BackupConfig c(Rig::filesOf(dir));
                c.update([&](BackupFile& f) {
                    f.enabled = true; f.designation = Designation::main; f.designationSet = true; f.token = kToken;
                    f.tokenId = wire::tokenId(tokenNorm); f.peerId = "aaaaaaaaaaaaaaaa"; f.tcpPort = myTcp; f.udpPort = myUdp;
                });
                c.flushForQuit(2000);
            }
            BackupConfig config(Rig::filesOf(dir));
            OutputGate gate(config.bootHeld());
            gate.setBackupOn(true, StandbyAudio::silent);
            std::vector<std::pair<double, RoleChange>> roles;
            std::mutex rolesLock;
            {
                BackupPeer peer(gate, config);
                auto& L = peer.limits;
                L.armMs = 1000; L.startGraceMs = 500; L.beaconJitterMs = 0;
                peer.seams.interfaces = [] { return std::vector<NetInterface> {}; };
                peer.seams.peerRule = [](const String&, const String&, bool) { return true; };
                peer.seams.beaconTargets = StringArray("127.0.0.1:" + String(fakeUdp));
                peer.seams.onRole = [&](const RoleChange& c) { std::lock_guard<std::mutex> g(rolesLock); roles.emplace_back(monoNow(), c); };
                peer.seams.tempDir = dir.getChildFile("tmp");
                peer.setAppInfo("0.43.0", "160", "MAIN-NATIVE");
                String err;
                peer.start(err);
                std::atomic<bool> feeding { true };
                std::thread page([&] {
                    peer.pageMessage(obj({ { "kind", "versions" }, { "sch", 9 }, { "anv", 1 }, { "ev", "strukture.eval.3" }, { "lf", "strukture.lanes.1" },
                                           { "home", dir.getChildFile("home").getFullPathName() }, { "rxMono", monoNow() } }));
                    while (feeding.load()) {
                        const double t = monoNow();
                        const auto tp = obj({ { "s", "song_py" }, { "sw", "" }, { "nx", "" }, { "pl", 1 }, { "p", 10.0 }, { "g", 10.0 }, { "h", 0.0 }, { "r", 1.0 },
                                              { "rv", 100 }, { "lo", 0 }, { "la", var() }, { "lb", var() }, { "d", 200.0 }, { "rd", 1 } });
                        peer.pageMessage(obj({ { "kind", "push" }, { "rxMono", t }, { "pageMonoSec", t }, { "hz", 60.0 }, { "bz", "" }, { "bzs", 0 }, { "pl", true },
                                               { "str", false }, { "midiHeld", 0 }, { "tp", tp }, { "lv", 0 },
                                               { "show", obj({ { "id", "show-py" }, { "name", "Py" }, { "path", "" }, { "rev", 3 } }) } }));
                        juce::Thread::sleep(50);
                    }
                });
                juce::ChildProcess p;
                const StringArray cmd { python, "-B", fake.getFullPathName(), "--as", "backup", "--token", kToken, "--udp-port", String(fakeUdp),
                                        "--peer", "127.0.0.1:" + String(myTcp) + "/" + String(myUdp), "--show", "show-py", "--rev", "3",
                                        "--take-over-at", "4", "--late-abort", "0.4", "--seconds", "9", "--json" };
                const bool launched = p.start(cmd);
                check(launched, "30: the fake BACKUP starts");
                const double t0 = realMs();
                double demotedAt = -1.0, backAt = -1.0;
                while (launched && realMs() - t0 < 15000.0 && backAt < 0.0) {
                    {
                        std::lock_guard<std::mutex> g(rolesLock);
                        for (const auto& [at, c] : roles) {
                            if (c.role == Role::standby && c.cause == Cause::handover && demotedAt < 0.0) demotedAt = at;
                            if (demotedAt >= 0.0 && at > demotedAt && c.role == Role::live && c.cause == Cause::handoverFailed) backAt = at;
                        }
                    }
                    juce::Thread::sleep(20);
                }
                const auto out = p.readAllProcessOutput();
                p.waitForProcessToFinish(10000);
                check(demotedAt > 0.0, "30: the native MAIN acked the fake's hand-over and stood down at T");
                check(backAt > 0.0 && backAt - demotedAt < 1.0,
                      "30: [25]=[44] the abort after T: it takes the show back at once (" + String(backAt > 0.0 ? backAt - demotedAt : -1.0, 3) + " s after T)");
                if (demotedAt < 0.0 || backAt < 0.0 || backAt - demotedAt >= 1.0) std::cerr << out.toStdString() << std::endl;
                feeding = false;
                page.join();
                peer.stop("closing");
            }
            dir.deleteRecursively();
        }
    }

    std::cout << (failures == 0 ? "PASS" : "FAIL") << " test_backup_peer: " << (checks - failures) << "/" << checks << std::endl;
    return failures == 0 ? 0 : 1;
}
