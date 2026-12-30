// test_backup_gate.cpp - BACKUP STRUKTURE [0.43.0]: every output path of a STANDBY computer held at its gate, over
// loopback receivers, and what the release lets go (spec 6.1, I1 / I5 / I9).
//
// G1   OscRouter: send, sendBundle, sendBatch (singles, bool args, bundles) reach a 127.0.0.1 receiver not at all while
//      held - answered as sent, counted, no error - and all of it once released.
// G3   TimecodeEngineManager: MTC, Art-Net timecode and the trigger silent while held (running and HOLD), the runtime
//      "held", no active or sending output; the release's first send is a locate (a Full Frame, one Art-Net packet),
//      no resync counted, no trigger fired.
// G4   NativeLtcOutput: zeros while held, counted, while the waveform runs on - the first block after the release is
//      its un-held twin's; STANDBY AUDIO LIVE keeps it sounding.
// G5   DJ Link listen-only (join, metadata off, player number 0 while BACKUP is on, from the manager's construction),
//      nothing broadcast, DECK HISTORY › SAVE refused, StageLinQ neither started nor connecting; the roles (Link
//      FOLLOW, the UNREAL and NOTCH bridges' TEST LIVE, Resolume LIVE refused, jobs refused) and their re-apply on the
//      message thread; Resolume against a loopback fake Arena (HTTP + WebSocket recorder, Windows: the service is
//      WinHTTP): ADOPT connects no clip, a hand-over and the gate's hold write nothing back, an exit under the hold
//      writes no restore, LIVE OFF and a plain quit restore as 0.42.0 did [X15]; the last values reach an Arena that
//      reads them late, and one that never answers or stopped reading holds neither the quit, LIVE OFF nor DISCONNECT.

#ifdef _WIN32
 #include <winsock2.h>   // the fake Arena's receive buffer
#endif

#include "OscRouter.h"
#include "NotchLinkServer.h"
#include "ResolumeTimelineService.h"
#include "UnrealBridgeServer.h"
#include "backup/BackupRoles.h"
#include "backup/OutputGate.h"
#include "timecode/AbletonLinkService.h"
#include "timecode/MtcTimecodeService.h"
#include "timecode/NativeLtcOutput.h"
#include "timecode/ProDjLinkPackets.h"
#include "timecode/ProDjLinkService.h"
#include "timecode/StageLinqService.h"
#include "timecode/TimecodeEngineManager.h"
#include "timecode/TimecodeProtocols.h"

#include <juce_core/juce_core.h>

#include <array>
#include <atomic>
#include <chrono>
#include <cstring>
#include <functional>
#include <iostream>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace juce;
using namespace strukture;
using namespace strukture::backup;
using namespace strukture::timecode;

namespace {
int failures = 0;
int checks = 0;
void check(bool ok, const String& what) {
    ++checks;
    if (! ok) { ++failures; std::cerr << "FAIL: " << what.toStdString() << std::endl; }
    else std::cout << "ok   " << what.toStdString() << std::endl;
}

var obj(std::initializer_list<std::pair<const char*, var>> props) {
    auto* o = new DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return var(o);
}

/** ": a, b" for what a failed check saw, "" when nothing */
String named(const StringArray& items) { return items.isEmpty() ? String() : ": " + items.joinIntoString(", "); }

bool waitFor(const std::function<bool()>& condition, int timeoutMs) {
    const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    while (std::chrono::steady_clock::now() < until) {
        if (condition()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return condition();
}

/** a temp folder that outlives what is declared after it (the UNREAL BRIDGE's reaper writes its token file last) */
struct ScratchDir {
    File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture-backup-gate-" + Uuid().toString().substring(0, 8));
    ScratchDir() { dir.createDirectory(); }
    ~ScratchDir() { dir.deleteRecursively(); }
};

/** every datagram that reaches `socket` within `quietMs` of the last one */
std::vector<std::vector<uint8_t>> receive(DatagramSocket& socket, int quietMs) {
    std::vector<std::vector<uint8_t>> out;
    std::array<uint8_t, 2048> buf {};
    while (socket.waitUntilReady(true, quietMs) > 0) {
        const int n = socket.read(buf.data(), static_cast<int>(buf.size()), false);
        if (n <= 0) break;
        out.emplace_back(buf.begin(), buf.begin() + n);
    }
    return out;
}

// ---- G1: OSC ----------------------------------------------------------------------------------------------------------

void testOsc() {
    OutputGate gate(true);
    gate.setBackupOn(true, StandbyAudio::silent);
    OscRouter router(&gate);
    DatagramSocket rx(false);
    check(rx.bindToPort(0, "127.0.0.1"), "G1: a loopback OSC receiver binds");
    const int port = rx.getBoundPort();
    const auto batch = [port] {
        Array<var> messages;
        messages.add(obj({ { "host", "127.0.0.1" }, { "port", port }, { "address", "/s/one" }, { "args", Array<var> { var(1.5) } } }));
        messages.add(obj({ { "host", "127.0.0.1" }, { "port", port }, { "address", "/s/flag" }, { "args", Array<var> { var(true) } } }));
        messages.add(obj({ { "host", "127.0.0.1" }, { "port", port }, { "address", "/b/time" }, { "args", Array<var> { var(12.0) } }, { "bundle", 7 } }));
        messages.add(obj({ { "host", "127.0.0.1" }, { "port", port }, { "address", "/b/value" }, { "args", Array<var> { var(3) } }, { "bundle", 7 } }));
        return messages;
    };
    const std::vector<OscRouter::BundleMessage> bundle { { "/t", { var(1.0) } }, { "/v", { var(2) } } };

    String error = "untouched";
    check(router.send("127.0.0.1", port, "/a", { var(0.5) }, &error), "G1 held: send answers as sent");
    check(router.send("127.0.0.1", port, "/a/bool", { var(false) }, &error) && error == "untouched",
          "G1 held: a message with a bool argument (a raw datagram) too, with no error");
    check(router.sendBundle("127.0.0.1", port, bundle, &error) == 0, "G1 held: sendBundle sends no message");
    error = "untouched";
    bool held = false;
    check(router.sendBatch(batch(), &error, &held) == 0 && held && error.isEmpty(),
          "G1 held: sendBatch sends 0, sets heldOut and leaves errorOut empty");
    check(receive(rx, 150).empty(), "G1 held: the receiver gets nothing at all");
    check(gate.counts().osc == 8, "G1 held: every message counted as held (1 + 1 + 2 + 4)");

    gate.release(monoNow());
    check(gate.counts().osc == 0, "G1: the release resets the count");
    check(router.send("127.0.0.1", port, "/a", { var(0.5) }), "G1 open: send");
    check(router.send("127.0.0.1", port, "/a/bool", { var(false) }), "G1 open: a bool argument");
    check(router.sendBundle("127.0.0.1", port, bundle) == 2, "G1 open: the bundle's two messages");
    held = true;
    check(router.sendBatch(batch(), nullptr, &held) == 4 && ! held, "G1 open: the batch's four, heldOut false");
    const auto got = receive(rx, 300);
    check(got.size() == 6, "G1 open: everything arrives (2 singles, a bundle, then 2 singles and a bundle): "
                               + String(static_cast<int>(got.size())) + " datagrams");
}

// ---- G3: MTC, Art-Net timecode and trigger -----------------------------------------------------------------------------

void testTimecode() {
    OutputGate gate(true);
    gate.setBackupOn(true, StandbyAudio::silent);
    TimecodeEngineManager manager(&gate);
    std::vector<MidiMessage> sent;
    manager.mtcForTest()->setOutputSinkForTest([&sent](const MidiMessage& m) { sent.push_back(m); });
    DatagramSocket listener(false);
    check(listener.bindToPort(0, "127.0.0.1"), "G3: a loopback Art-Net listener binds");
    const int artPort = listener.getBoundPort();
    const auto isTrigger = [](const std::vector<uint8_t>& p) { return p.size() > 9 && p[8] == 0x00 && p[9] == 0x99; };

    Array<var> engines;
    engines.add(obj({
        { "id", "eng_1" }, { "enabled", true }, { "source", "generator" }, { "smpteRate", "25" }, { "durationSec", 86400.0 },
        { "startSeconds", 3610.0 },
        { "outputs", obj({ { "mtc", true }, { "artnetTimecode", true }, { "artnetTrigger", true } }) },
    }));
    manager.configure(obj({
        { "protocolSettings", obj({
            { "artnet", obj({ { "outputHost", "127.0.0.1" }, { "outputPort", artPort }, { "broadcast", false } }) },
            { "output", obj({ { "hold", true } }) },
        }) },
        { "engines", engines },
    }));
    check(sent.empty() && receive(listener, 50).empty(), "G3 held: a configuration's locate sends nothing (MTC, Art-Net, trigger)");

    manager.generatorControl(obj({ { "id", "eng_1" }, { "action", "play" } }));
    double t = Time::getMillisecondCounterHiRes();
    for (const double end = t + 500.0; t <= end; t += 4.0) manager.tickForTest(t);
    check(sent.empty(), "G3 held: a running Generator sends no MTC");
    check(receive(listener, 50).empty(), "G3 held: and no Art-Net timecode or trigger");
    const auto stats = [&manager](const char* output) {
        const auto reply = manager.setShowLock(false);
        return reply.getProperty("engines", var()).getArray()->getReference(0).getProperty("outputStats", var()).getProperty(output, var());
    };
    check(stats("mtc").getProperty("state", var()).toString() == "held"
              && stats("artnetTimecode").getProperty("state", var()).toString() == "held",
          "G3 held: the outputs' runtime says held");
    check(! manager.hasActiveOutputs() && manager.sendingOutputs().isEmpty(), "G3 held: no active output, nothing sending");
    check(static_cast<double>(manager.backupWitness().getProperty("timecodeSentAtMs", -1.0)) == 0.0, "witness [1]: held: no timecode sent");
    check(gate.counts().timecode > 0, "G3 held: the held sends are counted");

    // HOLD: the stopped frame's cycle is held as well
    manager.generatorControl(obj({ { "id", "eng_1" }, { "action", "pause" } }));
    for (const double end = t + 300.0; t <= end; t += 4.0) manager.tickForTest(t);
    check(sent.empty() && receive(listener, 50).empty(), "G3 held: HOLD's stopped frame is held too");
    manager.generatorControl(obj({ { "id", "eng_1" }, { "action", "play" } }));
    t = std::max(t, Time::getMillisecondCounterHiRes());
    for (const double end = t + 200.0; t <= end; t += 4.0) manager.tickForTest(t);
    check(sent.empty(), "G3 held: a play while held locates nothing");

    gate.release(monoNow());
    t += 4.0;
    manager.tickForTest(t);
    check(! sent.empty() && sent.front().isFullFrame(), "G3 release: the first MTC message is a Full Frame (a locate)");
    auto packets = receive(listener, 50);
    int timecodePackets = 0, triggers = 0;
    for (const auto& p : packets) {
        if (isTrigger(p)) ++triggers;
        else if (decodeArtNetTimeCode(p.data(), p.size())) ++timecodePackets;
    }
    check(timecodePackets == 1 && triggers == 0, "G3 release: one Art-Net timecode packet at once, no trigger");
    sent.clear();
    for (const double end = t + 500.0; t <= end; t += 4.0) manager.tickForTest(t);
    int quarterFrames = 0;
    for (const auto& m : sent) quarterFrames += m.isQuarterFrame() ? 1 : 0;
    check(quarterFrames >= 45, "G3 release: MTC quarter frames carry on (" + String(quarterFrames) + ")");
    packets = receive(listener, 50);
    triggers = 0;
    for (const auto& p : packets) triggers += isTrigger(p) ? 1 : 0;
    check(packets.size() >= 11 && triggers == 0, "G3 release: one Art-Net packet a frame, still no trigger");
    check(static_cast<double>(stats("mtc").getProperty("resyncs", var(-1))) == 0.0
              && static_cast<double>(stats("artnetTimecode").getProperty("resyncs", var(-1))) == 0.0,
          "G3 release: the locate after the hold is no resync");
    check(manager.hasActiveOutputs() && ! manager.sendingOutputs().isEmpty(), "G3 release: the outputs are active and sending");
    check(gate.counts().timecode == 0, "G3 release: the count starts again");
    const auto sentAt = static_cast<double>(manager.backupWitness().getProperty("timecodeSentAtMs", 0.0));
    check(sentAt > 0.0 && t - sentAt < 100.0, "witness [1]: timecode sent a moment ago is recent show output");
    manager.mtcForTest()->setOutputSinkForTest(nullptr);

    // [1]=[10] an output only configured (stopped, HOLD off) sends nothing: it is no recent show output
    {
        TimecodeEngineManager idle(nullptr);
        Array<var> one;
        one.add(obj({ { "id", "eng_1" }, { "enabled", true }, { "source", "generator" }, { "smpteRate", "25" },
                      { "outputs", obj({ { "artnetTimecode", true } }) } }));
        idle.configure(obj({ { "protocolSettings", obj({ { "artnet", obj({ { "outputHost", "127.0.0.1" }, { "outputPort", artPort }, { "broadcast", false } }) },
                                                        { "output", obj({ { "hold", false } }) } }) },
                             { "engines", one } }));
        double u = Time::getMillisecondCounterHiRes();
        for (const double end = u + 3000.0; u <= end; u += 20.0) idle.tickForTest(u);
        const auto idleAt = static_cast<double>(idle.backupWitness().getProperty("timecodeSentAtMs", 0.0));
        check(idle.hasActiveOutputs() && idle.sendingOutputs().isEmpty() && (idleAt <= 0.0 || u - idleAt > 2000.0),
              "witness [1]: a configured idle output is no recent show output (the quit box still sees it configured)");
        receive(listener, 50);
    }
}

// ---- G4: the native LTC out --------------------------------------------------------------------------------------------

void testNativeLtc() {
    struct Show { double base = 3610.0; double wall0 = 1000.0; bool running = true; };
    Show show;
    const auto clock = [&show](double atMs) {
        NativeLtcOutput::Clock c;
        c.valid = true;
        c.running = show.running;
        c.hold = true;
        c.rate = SmpteRate::Rate_25;
        c.seconds = show.running ? show.base + (atMs - show.wall0) / 1000.0 : show.base;
        return c;
    };
    NativeLtcOutput heldOut(clock), twin(clock);
    OutputGate gate(true);
    gate.setBackupOn(true, StandbyAudio::silent);
    heldOut.setHoldFlag(gate.flag(OutPath::ltcNative), &gate);
    constexpr double sr = 48000.0;
    constexpr int block = 512;
    std::vector<float> a(block), b(block);
    double wall = 1000.0;
    bool allZero = true, twinSounds = false;
    for (int n = 0; n < 100; ++n) {
        heldOut.renderForTest(a.data(), block, wall, sr);
        twin.renderForTest(b.data(), block, wall, sr);
        wall += 1000.0 * block / sr;
        for (int i = 0; i < block; ++i) {
            allZero = allZero && a[static_cast<size_t>(i)] == 0.0f;
            twinSounds = twinSounds || b[static_cast<size_t>(i)] != 0.0f;
        }
    }
    check(allZero && twinSounds, "G4 held: every block is zeros while the un-held twin sounds");
    check(gate.counts().ltcBlocks == 100, "G4 held: each held block counted");
    check(heldOut.health(wall).getProperty("clock", var()).toString() == "held", "G4 held: its health reads held");

    gate.release(monoNow());
    heldOut.renderForTest(a.data(), block, wall, sr);
    twin.renderForTest(b.data(), block, wall, sr);
    check(a == b, "G4 release: the first block equals the twin's - the waveform ran on, no jump");
    check(static_cast<double>(heldOut.health(wall).getProperty("jumps", var(-1))) == 0.0, "G4 release: no jump counted");

    // STANDBY AUDIO LIVE (a hardware A/B switch picks a computer): the LTC sounds while held
    gate.hold(monoNow(), false);
    gate.setBackupOn(true, StandbyAudio::live);
    heldOut.renderForTest(a.data(), block, wall, sr);
    bool sounds = false;
    for (float v : a) sounds = sounds || v != 0.0f;
    check(gate.held() && sounds, "G4: STANDBY AUDIO LIVE keeps the native LTC sounding while held");

    // the manager hands its own LTC out the gate's flag at construction [X24]
    OutputGate managerGate(true);
    managerGate.setBackupOn(true, StandbyAudio::silent);
    TimecodeEngineManager manager(&managerGate);
    Array<var> engines;
    engines.add(obj({ { "id", "eng_1" }, { "enabled", true }, { "source", "generator" }, { "smpteRate", "25" },
                      { "durationSec", 86400.0 }, { "startSeconds", 3610.0 } }));
    manager.configure(obj({ { "engines", engines } }));
    manager.generatorControl(obj({ { "id", "eng_1" }, { "action", "play" } }));
    const double now = Time::getMillisecondCounterHiRes();
    allZero = true;
    for (int n = 0; n < 10; ++n) {
        manager.ltcOutForTest().renderForTest(a.data(), block, now + n * 10.0, sr);
        for (float v : a) allZero = allZero && v == 0.0f;
    }
    check(allZero && manager.ltcOutForTest().health(now).getProperty("clock", var()).toString() == "held",
          "G4: the manager's LTC out is held from its construction");
}

// ---- G5: DJ Link, DECK HISTORY › SAVE, StageLinQ -------------------------------------------------------------------------

std::vector<uint8_t> djKeepAlive(const char* name, uint8_t player, std::array<uint8_t, 4> ip) {
    std::vector<uint8_t> packet(0x36, 0);
    std::copy(djlink::kMagic.begin(), djlink::kMagic.end(), packet.begin());
    packet[0x0a] = 0x06;
    std::memcpy(packet.data() + 0x0c, name, std::min<size_t>(std::strlen(name), 20));
    packet[0x20] = 0x01;
    packet[0x21] = 0x02;
    packet[0x23] = 0x36;
    packet[0x24] = player;
    packet[0x25] = 0x01;
    std::copy(ip.begin(), ip.end(), packet.begin() + 0x2c);
    packet[0x30] = 2;
    packet[0x34] = 1;
    return packet;
}

void putU16(std::vector<uint8_t>& data, size_t at, uint16_t v) {
    data[at] = static_cast<uint8_t>(v >> 8);
    data[at + 1] = static_cast<uint8_t>(v & 0xff);
}
void putU32(std::vector<uint8_t>& data, size_t at, uint32_t v) {
    for (int i = 0; i < 4; ++i) data[at + static_cast<size_t>(i)] = static_cast<uint8_t>((v >> (24 - 8 * i)) & 0xff);
}

/** a CDJ-3000's status: `player` has rekordbox track 77 loaded from its own USB */
std::vector<uint8_t> djStatus(uint8_t player) {
    std::vector<uint8_t> packet(0x200, 0);
    std::copy(djlink::kMagic.begin(), djlink::kMagic.end(), packet.begin());
    packet[0x0a] = 0x0a;
    std::memcpy(packet.data() + 0x0b, "CDJ-3000", 8);
    packet[0x1f] = 0x01;
    packet[0x21] = player;
    packet[0x24] = player;
    packet[0x28] = player;
    packet[0x29] = 3;
    packet[0x2a] = 1;
    putU32(packet, 0x2c, 77);
    packet[0x73] = 0x04;
    packet[0x7b] = 0x03;
    std::memcpy(packet.data() + 0x7c, "3.30", 4);
    packet[0x89] = 0x40;
    putU32(packet, 0x8c, 0x100000);
    putU16(packet, 0x90, 0x8000);
    putU16(packet, 0x92, 12800);
    putU32(packet, 0xa0, 65);
    packet[0xa6] = 1;
    putU32(packet, 0xc8, 7);
    return packet;
}

void testDjLink() {
    OutputGate gate(true);
    gate.setBackupOn(true, StandbyAudio::silent);
    TimecodeEngineManager manager(&gate);
    gate.addListener([&manager](bool, int64) { manager.onGateChanged(); });   // the order WebBridge registers it in
    auto* service = manager.proDjLinkForTest();
    auto cfg = service->config();
    check(! cfg.join && ! cfg.metadata && cfg.deviceNumber == 0,
          "G5: held from construction, the DJ Link service is listen-only before anything starts it");

    NetInterface net;
    net.name = "Ethernet";
    net.ip = { 192, 168, 1, 50 };
    net.prefixLength = 24;
    net.broadcast = { 192, 168, 1, 255 };
    net.mac = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x55 };
    net.hasMac = true;
    service->setInterfacesForTest({ net });
    int fetches = 0;
    service->setMetadataFetcherForTest([&fetches](const djlink::db::TrackRequest&, djlink::db::TrackMetadata& out, String&) {
        ++fetches;
        out.title = "Track";
        return true;
    });
    service->setCueFetcherForTest([](const djlink::db::TrackRequest&, uint8_t, djlink::db::CueList&, String&, const std::function<bool()>&) {
        return false;   // no player to ask in a test
    });

    manager.djLinkConfigure(obj({ { "join", true }, { "deviceNumber", 3 } }));
    cfg = service->config();
    check(! cfg.join && ! cfg.metadata && cfg.deviceNumber == 0,
          "G5 held: DECK SYNC asks to join as player 3 - the service runs join=false, metadata=false, number 0");
    const auto keep = djKeepAlive("CDJ-3000", 2, { 192, 168, 1, 22 });
    service->injectPacketForTest(keep.data(), keep.size(), djlink::kAnnouncePort, "192.168.1.22", 10.0);
    const auto ours = djKeepAlive("StruKture", 4, { 192, 168, 1, 30 });
    service->injectPacketForTest(ours.data(), ours.size(), djlink::kAnnouncePort, "192.168.1.30", 10.0);
    double t = 100.0;
    for (int i = 0; i < 13; ++i, t += 300.0) service->tickForTest(t);
    check(service->takeSentForTest().empty() && ! service->status().joined, "G5 held: nothing is announced, nothing joined");
    const auto status = djStatus(2);
    service->injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", t);
    service->tickForTest(t += 10.0);
    check(fetches == 0, "G5 held: a track loaded on a player - its details are not asked (no dbserver)");

    const auto witness = manager.backupWitness();
    StringArray players, struktures;
    if (const auto* list = witness.getProperty("djDevices", var()).getArray())
        for (const auto& d : *list) (static_cast<bool>(d.getProperty("strukture", false)) ? struktures : players).add(d.getProperty("ip", var()).toString());
    check(players.contains("192.168.1.22") && ! players.contains("192.168.1.30"),
          "witness [X17]: the player is a witness, a StruKture's own keep-alive is not");
    check(struktures.contains("192.168.1.30"), "witness [29]: the StruKture's keep-alive is heard, marked (the MAIN heard, never deaf)");
    check(witness.getProperty("djInterfaceIp", var()).toString() == "192.168.1.22",
          "witness: with no adapter joined or named, a player's address names the DJ Link subnet");

    const auto saved = manager.djLinkSaveTrack(obj({ { "ip", "192.168.1.22" }, { "sourcePlayer", 2 }, { "slot", 3 },
                                                     { "rekordboxId", 77 }, { "folder", File::getSpecialLocation(File::tempDirectory).getFullPathName() },
                                                     { "name", "track" } }));
    check(! static_cast<bool>(saved.getProperty("ok", true)) && saved.getProperty("held", var()).toString() == "standby"
              && saved.getProperty("error", var()).toString() == String::fromUTF8("STANDBY \xe2\x80\x94 DECK HISTORY \xe2\x80\xba SAVE runs on the LIVE computer"),
          "G5 held: DECK HISTORY > SAVE refused with the STANDBY sentence");
    check(gate.counts().refused == 1, "G5 held: the refusal is counted");

    const auto scan = manager.scanStageLinQ();
    check(scan.getProperty("state", var()).toString() == "offline", "G5 held: a StageLinQ scan starts nothing");

    gate.release(monoNow());
    cfg = service->config();
    check(cfg.join && cfg.metadata && cfg.deviceNumber == 0,
          "G5 release: the wish back - join and metadata, number 0 while BACKUP is on (a RECLAIM never meets its own number)");
    for (int i = 0; i < 13; ++i, t += 300.0) service->tickForTest(t);
    check(! service->takeSentForTest().empty() && service->status().joined, "G5 release: it announces and joins");
    check(fetches >= 1, "G5 release: joined, the loaded track's details are read");

    gate.hold(monoNow(), false);
    cfg = service->config();
    check(! cfg.join && ! cfg.metadata && ! service->status().joined, "G5 hold again: listen-only at once, joined no more");
    service->takeSentForTest();
    for (int i = 0; i < 5; ++i, t += 300.0) service->tickForTest(t);
    check(service->takeSentForTest().empty(), "G5 hold again: no keep-alive after the hold");

    gate.setBackupOn(false, StandbyAudio::silent);
    check(service->config().deviceNumber == 3 && service->config().join, "BACKUP off: the player number asked for (3) again");
}

std::vector<uint8_t> stageLinqDiscovery(const String& name, int mainPort) {
    std::vector<uint8_t> packet { 'a', 'i', 'r', 'D' };
    for (int i = 0; i < 16; ++i) packet.push_back(static_cast<uint8_t>(0x40 + i));
    const auto str = [&packet](const String& s) {
        std::vector<uint8_t> enc;
        for (auto p = s.getCharPointer(); ! p.isEmpty(); ++p) {
            const auto c = static_cast<uint32_t>(*p);
            enc.push_back(static_cast<uint8_t>(c >> 8));
            enc.push_back(static_cast<uint8_t>(c & 0xff));
        }
        const auto n = static_cast<uint32_t>(enc.size());
        for (int shift = 24; shift >= 0; shift -= 8) packet.push_back(static_cast<uint8_t>((n >> shift) & 0xff));
        packet.insert(packet.end(), enc.begin(), enc.end());
    };
    str(name);
    str("DISCOVERER_HOWDY_");
    str("Prime");
    str("1.0");
    packet.push_back(static_cast<uint8_t>((mainPort >> 8) & 0xff));
    packet.push_back(static_cast<uint8_t>(mainPort & 0xff));
    return packet;
}

void testStageLinq() {
    StreamingSocket player;
    check(player.createListener(0, "127.0.0.1"), "G5 StageLinQ: a loopback player listens");
    const int port = player.getBoundPort();
    std::atomic<bool> hold { true };
    StageLinqService service;
    service.setTalkHold(&hold);
    const auto packet = stageLinqDiscovery("PRIME 4", port);
    check(service.injectDiscoveryForTest(packet.data(), packet.size(), "127.0.0.1", Time::getMillisecondCounterHiRes()),
          "G5 StageLinQ: a player's discovery is heard while held");
    check(player.waitUntilReady(true, 400) == 0, "G5 StageLinQ held: no session connects to the player");
    hold = false;
    service.injectDiscoveryForTest(packet.data(), packet.size(), "127.0.0.1", Time::getMillisecondCounterHiRes());
    check(player.waitUntilReady(true, 2500) > 0, "G5 StageLinQ open: the session connects (the test sees connects)");
    std::unique_ptr<StreamingSocket> accepted(player.waitForNextConnection());
    service.stop();
    if (accepted) accepted->close();
}

// ---- G5: the roles (BackupRoles) and their re-apply ---------------------------------------------------------------------

void testRoles() {
    ScratchDir scratch;   // before the bridge: gone after it
    OutputGate gate(true);
    gate.setBackupOn(true, StandbyAudio::silent);
    TimecodeEngineManager tc(&gate);
    AbletonLinkService link;
    ResolumeTimelineService resolume;
    unreal::UnrealBridgeServer unrealBridge, blenderBridge(unreal::BridgeProduct::blender());
    notch::NotchLinkServer notchLink;
    std::vector<std::function<void()>> posted;
    std::mutex postedLock;
    const auto drain = [&] {
        std::vector<std::function<void()>> run;
        { std::lock_guard<std::mutex> g(postedLock); run.swap(posted); }
        for (auto& fn : run) if (fn) fn();
    };
    BackupRoles roles;
    gate.addListener([&tc](bool, int64) { tc.onGateChanged(); });
    roles.attach(gate, tc, link, resolume, unrealBridge, notchLink, [&](std::function<void()> fn) {
        std::lock_guard<std::mutex> g(postedLock);
        posted.push_back(std::move(fn));
    }, &blenderBridge);

    // held: the page's wishes are kept, the services take the listening role
    AbletonLinkService::Config wish;
    wish.enabled = false;   // no session in a test: LEAD is the config
    wish.lead = true;
    link.configure(roles.effectiveLink(wish));
    check(! link.config().lead && ! roles.linkLeadAllowed(), "G5 held: Ableton Link FOLLOW, never LEAD");
    notchLink.setLive(roles.notchLiveAllowed(true));
    check(! notchLink.isLive(), "G5 held: NOTCH BRIDGE TEST LIVE off");
    check(! roles.unrealLiveAllowed(true), "G5 held: UNREAL BRIDGE TEST LIVE refused");
    unrealBridge.setTokenFiles({ scratch.dir.getChildFile("unreal-bridge.json") });
    {
        DatagramSocket free(false);
        free.bindToPort(0, "127.0.0.1");
        unrealBridge.limits.beaconPort = free.getBoundPort();   // never the real 47939
    }
    unreal::BridgeConfig bridge;
    bridge.port = 0;
    bridge.interfaceAddress = "127.0.0.1";
    bridge.beacon = false;
    bridge.live = true;
    const auto effective = roles.effectiveUnreal(bridge);
    check(! effective.live && ! effective.beacon, "G5 held: the UNREAL BRIDGE starts with TEST LIVE and its beacon off");
    String bridgeError;
    const bool bridgeUp = unrealBridge.start(effective, bridgeError);
    check(bridgeUp && ! unrealBridge.isLive(), "G5 held: the bridge runs, not live" + (bridgeError.isEmpty() ? String() : ": " + bridgeError));
    // the BLENDER BRIDGE is held by the same rule, with wishes of its own [0.72.0]
    blenderBridge.setTokenFiles({ scratch.dir.getChildFile("blender-bridge.json") });
    blenderBridge.limits.beaconPort = unrealBridge.limits.beaconPort;
    check(! roles.blenderLiveAllowed(true), "G5 held: BLENDER BRIDGE TEST LIVE refused");
    const bool blenderUp = blenderBridge.start(roles.effectiveBlender(bridge), bridgeError);
    check(blenderUp && ! blenderBridge.isLive(), "G5 held: the BLENDER BRIDGE runs, not live");
    check(! roles.jobsAllowed(), "G5 held: jobs that write to other programs are refused");
    check(roles.standbyError("this") == String::fromUTF8("STANDBY \xe2\x80\x94 this runs on the LIVE computer"),
          "G5: the STANDBY sentence");
    const auto refused = roles.resolumeArm(true, true);
    check(! static_cast<bool>(refused.getProperty("ok", true)) && refused.getProperty("held", var()).toString() == "standby"
              && refused.getProperty("error", var()).toString() == String::fromUTF8("STANDBY \xe2\x80\x94 Resolume LIVE runs on the LIVE computer")
              && refused.hasProperty("connected"),
          "G5 held: Resolume LIVE ON refused with the snapshot and the STANDBY sentence");
    check(gate.counts().refused == 1, "G5 held: the refused LIVE ON is counted");
    check(! roles.resolumeArm(false, false).hasProperty("held"), "G5 held: LIVE OFF is always let through");

    // the release: posted for the message thread, nothing changes until it runs
    gate.release(monoNow());
    check(! link.config().lead && ! notchLink.isLive(), "release: nothing re-applied before the message thread runs it");
    check(roles.linkLeadAllowed() && roles.jobsAllowed(), "release: LEAD and jobs allowed at once (the gate's own reading)");
    drain();
    check(link.config().lead, "release: Ableton Link LEAD as the page asked");
    check(notchLink.isLive(), "release: NOTCH BRIDGE TEST LIVE as the page asked");
    check(! bridgeUp || unrealBridge.isLive(), "release: UNREAL BRIDGE TEST LIVE as the page asked");
    check(! bridgeUp || ! unrealBridge.config().beacon, "release: the beacon as the page asked (off)");
    check(! blenderUp || blenderBridge.isLive(), "release: BLENDER BRIDGE TEST LIVE as the page asked");

    gate.hold(monoNow(), false);
    drain();
    check(! link.config().lead && ! notchLink.isLive() && (! bridgeUp || ! unrealBridge.isLive()),
          "hold: FOLLOW, NOTCH and UNREAL TEST LIVE off again");
    check(! blenderUp || ! blenderBridge.isLive(), "hold: BLENDER BRIDGE TEST LIVE off again");
    // switched off by the operator on one bridge only: the other's wish is its own
    roles.blenderLiveAllowed(false);
    gate.release(monoNow());
    drain();
    check((! bridgeUp || unrealBridge.isLive()) && (! blenderUp || ! blenderBridge.isLive()), "release: each bridge comes back to its own wish");
    gate.hold(monoNow(), false);
    drain();

    // [36] this hold was a demotion: the computer stands by for a LIVE one, whose TEST LIVE it mirrors from now on. A later
    // release (a takeover) leaves TEST LIVE to the page's promote step - never this computer's stale wish
    roles.forgetLiveWishes();
    gate.release(monoNow());
    drain();
    check(! notchLink.isLive() && (! bridgeUp || ! unrealBridge.isLive()) && link.config().lead,
          "release after standing by: NOTCH and UNREAL TEST LIVE stay off (the LIVE computer's state decides), LEAD back");
    notchLink.setLive(roles.notchLiveAllowed(true));   // the promote step, the mirrored state saying on
    check(notchLink.isLive(), "release after standing by: the page's promote step switches TEST LIVE on");
    gate.hold(monoNow(), false);
    drain();

    // NOTCH BRIDGE's own STOP switches TEST LIVE off without asking the roles: a later release does not undo it
    gate.release(monoNow());
    drain();
    notchLink.setLive(false);   // WebBridge::notchLinkStop
    gate.hold(monoNow(), false);
    drain();
    gate.release(monoNow());
    drain();
    check(! notchLink.isLive() && link.config().lead, "release: NOTCH BRIDGE's own STOP stands (LEAD comes back)");
    gate.hold(monoNow(), false);
    drain();

    // detached (a quit): a callback posted before it touches nothing
    gate.release(monoNow());
    roles.detach();
    drain();
    check(! link.config().lead && ! notchLink.isLive(), "detach: a re-apply posted before it does nothing");
    check(roles.resolumeArm(true, false).isVoid(), "detach: a call after it reaches no service");

    unrealBridge.stop("closing");
    blenderBridge.stop("closing");
    resolume.shutdown();
}

// ---- G5: Resolume against a fake Arena (WinHTTP: Windows) ----------------------------------------------------------------

#if JUCE_WINDOWS
std::array<uint8_t, 20> sha1(const std::string& message) {
    uint32_t h[5] = { 0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u };
    std::vector<uint8_t> m(message.begin(), message.end());
    const uint64_t bits = static_cast<uint64_t>(m.size()) * 8u;
    m.push_back(0x80);
    while (m.size() % 64 != 56) m.push_back(0);
    for (int i = 7; i >= 0; --i) m.push_back(static_cast<uint8_t>(bits >> (i * 8)));
    const auto rol = [](uint32_t v, int n) { return (v << n) | (v >> (32 - n)); };
    for (size_t chunk = 0; chunk < m.size(); chunk += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; ++i)
            w[i] = (uint32_t(m[chunk + 4 * i]) << 24) | (uint32_t(m[chunk + 4 * i + 1]) << 16)
                 | (uint32_t(m[chunk + 4 * i + 2]) << 8) | uint32_t(m[chunk + 4 * i + 3]);
        for (int i = 16; i < 80; ++i) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
        for (int i = 0; i < 80; ++i) {
            uint32_t f, k;
            if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999u; }
            else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1u; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDCu; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6u; }
            const uint32_t next = rol(a, 5) + f + e + k + w[i];
            e = d; d = c; c = rol(b, 30); b = a; a = next;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    std::array<uint8_t, 20> out {};
    for (int i = 0; i < 20; ++i) out[static_cast<size_t>(i)] = static_cast<uint8_t>(h[i / 4] >> (24 - 8 * (i % 4)));
    return out;
}

/** Resolume Arena's web API as the service uses it, on 127.0.0.1: the composition over the WebSocket, the parameter and
 *  layer GETs, PUT values, POST connect / clear - every write recorded ("PUT 100 42", "WS 140 0.25", "POST connect") */
class FakeArena {
public:
    FakeArena() {
        listening = listener.createListener(0, "127.0.0.1");
        port = listener.getBoundPort();
        composition = JSON::parse(R"({"decks":[{"id":1,"selected":{"id":150,"value":true,"valuetype":"ParamBoolean"}}],
            "columns":[{"id":40}],
            "layers":[{"id":10,"clips":[{"id":20,"name":{"id":110,"value":"Mock","valuetype":"ParamString"},
              "target":{"id":102,"value":"Next Layer","valuetype":"ParamChoice"},
              "triggerstyle":{"id":103,"value":"Piano","valuetype":"ParamChoice"},
              "beatsnap":{"id":104,"value":"1 Beat","valuetype":"ParamChoice"},
              "transporttype":{"id":105,"value":"Timeline","valuetype":"ParamChoice"},
              "transport":{"position":{"id":100,"value":42,"valuetype":"ParamRange","min":0,"max":1000},
                           "controls":{"playdirection":{"id":101,"value":">","valuetype":"ParamChoice"}}}}],
              "video":{"opacity":{"id":140,"value":1,"valuetype":"ParamRange","min":0,"max":1}}}],
            "video":{"effects":[{"id":30,"bypassed":{"id":130,"value":false,"valuetype":"ParamBoolean"}}]}})");
        reset(21);
        acceptThread = std::thread([this] { acceptLoop(); });
    }
    ~FakeArena() {
        stopping = true;
        if (acceptThread.joinable()) acceptThread.join();
        std::vector<std::thread> joining;
        { std::lock_guard<std::mutex> g(lock); joining.swap(connections); }
        for (auto& c : joining) if (c.joinable()) c.join();
        listener.close();
    }

    /** Arena as a show leaves it: `clip` on layer 10 (0 = none), every value as the composition has it */
    void reset(int clip) {
        std::lock_guard<std::mutex> g(lock);
        activeClip = clip;
        values.clear();
        collect(composition);
        actions.clear();
    }
    StringArray takeActions() {
        std::lock_guard<std::mutex> g(lock);
        StringArray out = actions;
        actions.clear();
        return out;
    }
    int clip() { std::lock_guard<std::mutex> g(lock); return activeClip; }
    String value(const String& id) { std::lock_guard<std::mutex> g(lock); return JSON::toString(values[id]); }

    /** an Arena too busy (or frozen) to read its WebSocket: not at all, or again `ms` from now. HTTP still answers. */
    void stopReading() { readAgainAtMs = std::numeric_limits<int64>::max(); }
    void readAgainIn(int ms) { readAgainAtMs = Time::currentTimeMillis() + ms; }
    /** `count` more parameters (ids 1000 and up), and room for few unread frames: a stopped reading soon blocks a send */
    void crowd(int count) {
        const int bytes = 4096;
        setsockopt(static_cast<SOCKET>(listener.getRawSocketHandle()), SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char*>(&bytes), sizeof(bytes));
        auto* params = new DynamicObject();
        for (int i = 0; i < count; ++i)
            params->setProperty("p" + String(i), obj({ { "id", 1000 + i }, { "value", 0.5 }, { "valuetype", "ParamRange" }, { "min", 0 }, { "max", 1 } }));
        composition.getProperty("video", var()).getProperty("effects", var())[0].getDynamicObject()->setProperty("params", var(params));
        reset(21);
    }

    bool listening = false;
    int port = 0;
    var composition;
    /** false: a WebSocket close is never answered and the connection stays open */
    std::atomic<bool> answersClose { true };
    /** false: requests are taken and never answered (with stopReading(): an Arena that hangs) */
    std::atomic<bool> answersHttp { true };
    std::atomic<int> closesSeen { 0 };

private:
    void collect(const var& v) {
        if (auto* o = v.getDynamicObject()) {
            if (o->hasProperty("valuetype")) { values[o->getProperty("id").toString()] = o->getProperty("value"); return; }
            for (const auto& p : o->getProperties()) collect(p.value);
        } else if (const auto* a = v.getArray()) {
            for (const auto& item : *a) collect(item);
        }
    }
    var parameter(const String& id) {
        // the parameter object as the composition holds it, with the value Arena has now
        var found;
        std::function<void(const var&)> walk = [&](const var& v) {
            if (! found.isVoid()) return;
            if (auto* o = v.getDynamicObject()) {
                if (o->hasProperty("valuetype") && o->getProperty("id").toString() == id) { found = JSON::parse(JSON::toString(v)); return; }
                for (const auto& p : o->getProperties()) walk(p.value);
            } else if (const auto* a = v.getArray()) {
                for (const auto& item : *a) walk(item);
            }
        };
        walk(composition);
        if (auto* o = found.getDynamicObject()) o->setProperty("value", values[id]);
        return found;
    }
    void acceptLoop() {
        while (! stopping) {
            if (listener.waitUntilReady(true, 50) <= 0) continue;
            std::shared_ptr<StreamingSocket> socket(listener.waitForNextConnection());
            if (socket == nullptr) continue;
            std::lock_guard<std::mutex> g(lock);
            connections.emplace_back([this, socket] { serve(*socket); socket->close(); });
        }
    }
    bool readSome(StreamingSocket& s, std::string& buf, bool webSocketData = false) {
        while (! stopping) {
            const int ready = s.waitUntilReady(true, 50);
            if (webSocketData && Time::currentTimeMillis() < readAgainAtMs) {
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
                continue;
            }
            if (ready < 0) return false;
            if (ready == 0) continue;
            char tmp[8192];
            const int n = s.read(tmp, sizeof(tmp), false);
            if (n <= 0) return false;
            buf.append(tmp, static_cast<size_t>(n));
            return true;
        }
        return false;
    }
    static bool writeAll(StreamingSocket& s, const std::string& data) {
        size_t at = 0;
        while (at < data.size()) {
            const int n = s.write(data.data() + at, static_cast<int>(data.size() - at));
            if (n <= 0) return false;
            at += static_cast<size_t>(n);
        }
        return true;
    }
    static std::string reply(int status, const String& body = {}) {
        const std::string text = body.toStdString();
        std::string head = status == 200 ? "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                         : status == 204 ? "HTTP/1.1 204 No Content\r\n" : "HTTP/1.1 404 Not Found\r\n";
        return head + "Content-Length: " + std::to_string(text.size()) + "\r\n\r\n" + text;
    }
    static std::string frame(const String& json) {
        const std::string text = json.toStdString();
        std::string out { static_cast<char>(0x81) };
        if (text.size() < 126) out.push_back(static_cast<char>(text.size()));
        else { out.push_back(static_cast<char>(126)); out.push_back(static_cast<char>((text.size() >> 8) & 0xff)); out.push_back(static_cast<char>(text.size() & 0xff)); }
        return out + text;
    }
    void serve(StreamingSocket& s) {
        std::string buf;
        while (! stopping) {
            size_t end;
            while ((end = buf.find("\r\n\r\n")) == std::string::npos)
                if (! readSome(s, buf)) return;
            const String head(buf.substr(0, end));
            buf.erase(0, end + 4);
            const auto lines = StringArray::fromLines(head);
            const auto requestLine = StringArray::fromTokens(lines[0], " ", "");
            const String method = requestLine[0], path = requestLine[1];
            std::map<String, String> headers;
            for (int i = 1; i < lines.size(); ++i)
                headers[lines[i].upToFirstOccurrenceOf(":", false, false).trim().toLowerCase()] = lines[i].fromFirstOccurrenceOf(":", false, false).trim();
            const size_t length = static_cast<size_t>(headers["content-length"].getIntValue());
            while (buf.size() < length)
                if (! readSome(s, buf)) return;
            const String body(buf.substr(0, length));
            buf.erase(0, length);
            while (! answersHttp && ! stopping) std::this_thread::sleep_for(std::chrono::milliseconds(5));

            if (method == "GET" && path == "/api/v1" && headers["upgrade"].equalsIgnoreCase("websocket")) {
                const auto digest = sha1((headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toStdString());
                const auto accept = Base64::toBase64(digest.data(), digest.size());
                if (! writeAll(s, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                                     + accept.toStdString() + "\r\n\r\n")) return;
                if (! writeAll(s, frame(JSON::toString(composition, true)))) return;
                webSocket(s, buf);
                return;
            }
            std::string out;
            if (method == "GET" && path == "/api/v1/composition") out = reply(200, JSON::toString(composition, true));
            else if (method == "GET" && path == "/api/v1/composition/layers/by-id/10") {
                std::lock_guard<std::mutex> g(lock);
                out = reply(200, "{\"id\":10,\"active_clip\":{\"id\":" + String(activeClip) + "}}");
            } else if (method == "GET" && path.endsWith("/phase-source")) out = reply(200, "{\"phase_source\":\"static\"}");
            else if (method == "GET" && path.startsWith("/api/v1/parameter/by-id/")) {
                const auto p = parameter(path.fromLastOccurrenceOf("/", false, false));
                out = p.isVoid() ? reply(404) : reply(200, JSON::toString(p, true));
            } else if (method == "PUT" && path.startsWith("/api/v1/parameter/by-id/")) {
                const auto id = path.fromLastOccurrenceOf("/", false, false);
                const auto v = JSON::parse(body).getProperty("value", var());
                std::lock_guard<std::mutex> g(lock);
                values[id] = v;
                actions.add("PUT " + id + " " + JSON::toString(v));
                out = reply(204);
            } else if (method == "POST" && path == "/api/v1/composition/clips/by-id/20/connect") {
                std::lock_guard<std::mutex> g(lock);
                activeClip = 20;
                actions.add("POST connect");
                out = reply(204);
            } else if (method == "POST" && path == "/api/v1/composition/layers/by-id/10/clear") {
                std::lock_guard<std::mutex> g(lock);
                activeClip = 0;
                actions.add("POST clear");
                out = reply(204);
            } else {
                std::lock_guard<std::mutex> g(lock);
                actions.add("UNEXPECTED " + method + " " + path);
                out = reply(404);
            }
            if (! writeAll(s, out)) return;
        }
    }
    void webSocket(StreamingSocket& s, std::string& buf) {
        while (! stopping) {
            while (buf.size() < 2) if (! readSome(s, buf, true)) return;
            const auto b0 = static_cast<uint8_t>(buf[0]), b1 = static_cast<uint8_t>(buf[1]);
            size_t at = 2;
            uint64_t length = b1 & 0x7f;
            const size_t extra = length == 126 ? 2 : length == 127 ? 8 : 0;
            const bool masked = (b1 & 0x80) != 0;
            while (buf.size() < at + extra + (masked ? 4 : 0)) if (! readSome(s, buf, true)) return;
            if (extra > 0) {
                length = 0;
                for (size_t i = 0; i < extra; ++i) length = (length << 8) | static_cast<uint8_t>(buf[at + i]);
                at += extra;
            }
            uint8_t mask[4] {};
            if (masked) { for (int i = 0; i < 4; ++i) mask[i] = static_cast<uint8_t>(buf[at + static_cast<size_t>(i)]); at += 4; }
            while (buf.size() < at + length) if (! readSome(s, buf, true)) return;
            std::string payload = buf.substr(at, static_cast<size_t>(length));
            buf.erase(0, at + static_cast<size_t>(length));
            for (size_t i = 0; i < payload.size(); ++i) payload[i] = static_cast<char>(static_cast<uint8_t>(payload[i]) ^ mask[i % 4]);
            if ((b0 & 0x0f) == 0x08) {   // close: answered with a close, as a server does
                ++closesSeen;
                if (! answersClose) continue;
                writeAll(s, std::string { static_cast<char>(0x88), 0x02, 0x03, static_cast<char>(0xe8) });
                return;
            }
            if ((b0 & 0x0f) != 0x01) continue;
            const auto message = JSON::parse(String(payload));
            const auto id = message.getProperty("parameter", var()).toString().fromLastOccurrenceOf("/", false, false);
            const auto v = message.getProperty("value", var());
            std::lock_guard<std::mutex> g(lock);
            values[id] = v;
            actions.add("WS " + id + " " + JSON::toString(v));
        }
    }

    StreamingSocket listener;
    std::thread acceptThread;
    std::vector<std::thread> connections;
    std::atomic<bool> stopping { false };
    std::atomic<int64> readAgainAtMs { 0 };
    std::mutex lock;
    int activeClip = 21;
    std::map<String, var> values;
    StringArray actions;
};

bool anyStartsWith(const StringArray& actions, const String& prefix) {
    for (const auto& a : actions) if (a.startsWith(prefix)) return true;
    return false;
}
/** What the fake Arena received of a restore: its last WebSocket write can land a moment after the service returns. */
template <typename Arena>
StringArray takeRestore(Arena& arena) {
    StringArray got;
    waitFor([&] {
        got.addArray(arena.takeActions());
        return got.contains("POST clear") && (got.contains("WS 140 1") || got.contains("PUT 140 1"));
    }, 2000);
    return got;
}

bool anyRestore(const StringArray& actions) {
    // what a LIVE OFF gives back to this composition: the clip cleared, the opacity (1), the clip's position (42) and its
    // play direction (">") - a frame of the timeline writes 0.25, a position on its track and "||"
    for (const auto& a : actions)
        if (a == "POST clear" || a == "WS 140 1" || a == "PUT 140 1" || a == "WS 100 42" || a == "PUT 100 42"
            || a == "WS 101 \">\"" || a == "PUT 101 \">\"")
            return true;
    return false;
}

/** a service connected to the fake, its program set (with a lane on each of the first `crowd` extra parameters), the
 *  transport at `positionSec` playing */
bool loadTimeline(ResolumeTimelineService& service, FakeArena& arena, double positionSec, int crowd = 0) {
    service.connect("127.0.0.1", arena.port);
    var state;
    if (! waitFor([&] { state = service.snapshot(true); return static_cast<bool>(state.getProperty("connected", false))
                                                             && state.getProperty("composition", var()).isObject(); }, 3000))
        return false;
    auto program = JSON::parse(R"({"deckId":"1","durationSec":30,
        "globals":[{"parameterId":"140","sampleRate":60,"step":false,"samples":[0.25,0.25]}],
        "placements":[{"id":"clip","kind":"clip","clipId":"20","layerId":"10","positionParameterId":"100","directionParameterId":"101",
                       "startSec":0,"endSec":30,"tracks":[{"parameterId":"100","sampleRate":60,"step":false,"samples":[0,1000]}]}]})");
    for (int i = 0; i < crowd; ++i)
        program.getProperty("globals", var()).getArray()->add(obj({ { "parameterId", String(1000 + i) }, { "sampleRate", 60 }, { "step", false },
                                                                    { "samples", Array<var> { var(0.0), var(1.0) } } }));
    program.getDynamicObject()->setProperty("generation", state.getProperty("generation", 0));
    if (service.setProgram(program).getProperty("error", var()).toString().isNotEmpty()) return false;
    service.setTransport(obj({ { "positionSec", positionSec }, { "durationSec", 30.0 }, { "playing", true }, { "rate", 1.0 },
                               { "loopEnabled", false } }));
    return true;
}
bool armedWithFrames(ResolumeTimelineService& service) {
    return waitFor([&] {
        const auto s = service.snapshot(false);
        return static_cast<bool>(s.getProperty("armed", false)) && static_cast<int>(s.getProperty("sentFrames", 0)) >= 5;
    }, 3000);
}

void testResolume() {
    const auto abc = sha1("abc");
    check(String::toHexString(abc.data(), static_cast<int>(abc.size()), 0) == "a9993e364706816aba3e25717850c26c9cd0d89d",
          "fake Arena: SHA-1 for the WebSocket handshake");
    FakeArena arena;
    check(arena.listening, "fake Arena: listening on 127.0.0.1");
    if (! arena.listening) return;

    // ADOPT: Arena already plays clip 20 on layer 10 (the dead or handing-over MAIN connected it)
    {
        arena.reset(20);
        ResolumeTimelineService service;
        check(loadTimeline(service, arena, 2.0), "ADOPT: connected, program and transport set");
        service.arm(true, true);
        check(armedWithFrames(service), "ADOPT: LIVE, frames going out");
        auto actions = arena.takeActions();
        check(! anyStartsWith(actions, "POST connect") && ! anyStartsWith(actions, "POST clear"),
              "ADOPT: the clip Arena plays is adopted - no /connect (no relaunch), no clear");
        check(anyStartsWith(actions, "WS 140") && anyStartsWith(actions, "WS 100"), "ADOPT: the tracks carry on frame by frame");

        service.handOver();
        check(waitFor([&] { return ! service.isArmed(); }, 2000), "handOver: LIVE off");
        std::this_thread::sleep_for(std::chrono::milliseconds(150));
        actions = arena.takeActions();
        check(! anyRestore(actions) && ! anyStartsWith(actions, "PUT"),
              "handOver: nothing cleared, nothing restored" + named(actions));
        check(arena.clip() == 20 && arena.value("140") == "0.25", "handOver: Arena still shows the clip and the timeline's values");
        service.shutdown();
        check(! anyRestore(arena.takeActions()), "handOver: the quit after it owes Arena nothing");
    }

    // a plain LIVE ON relaunches the clip; the gate's hold (the worker's own flag) lets go without a restore and stays off
    {
        arena.reset(20);
        std::atomic<bool> hold { false };
        ResolumeTimelineService service;
        service.setHoldFlag(&hold);
        check(loadTimeline(service, arena, 2.0), "hold flag: connected");
        service.arm(true);
        check(armedWithFrames(service), "hold flag: LIVE");
        check(anyStartsWith(arena.takeActions(), "POST connect"), "a LIVE ON without ADOPT connects the clip again (what ADOPT spares)");
        hold = true;
        check(waitFor([&] { return ! service.isArmed(); }, 2000), "hold flag: the worker lets go by itself (no message thread)");
        std::this_thread::sleep_for(std::chrono::milliseconds(150));
        const auto actions = arena.takeActions();
        check(! anyRestore(actions) && ! anyStartsWith(actions, "PUT"), "hold flag: no clear and no restore");
        check(arena.clip() == 20 && arena.value("140") == "0.25", "hold flag: Arena keeps what it shows");
        hold = false;
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
        check(! service.isArmed() && arena.takeActions().isEmpty(), "hold flag: the release arms nothing by itself");
        service.shutdown();
        check(arena.takeActions().isEmpty(), "hold flag: and the quit writes nothing");
    }

    // the worker's exit with the hold set (a quit handing the show to an ARMED STANDBY) writes no restore
    {
        arena.reset(21);
        std::atomic<bool> hold { false };
        ResolumeTimelineService service;
        service.setHoldFlag(&hold);
        check(loadTimeline(service, arena, 2.0), "exit held: connected");
        service.arm(true);
        check(armedWithFrames(service), "exit held: LIVE");
        arena.takeActions();
        hold = true;
        service.shutdown();
        const auto actions = arena.takeActions();
        check(! anyRestore(actions), "exit held: the quit writes no restore" + named(actions));
    }

    // with no hold: LIVE OFF restores, and so does a plain quit - 0.42.0 [X15]
    {
        arena.reset(21);
        ResolumeTimelineService service;
        check(loadTimeline(service, arena, 2.0), "LIVE OFF: connected");
        service.arm(true);
        check(armedWithFrames(service), "LIVE OFF: LIVE");
        arena.takeActions();
        service.arm(false);
        check(waitFor([&] { return ! service.isArmed(); }, 2000), "LIVE OFF: off");
        const auto actions = takeRestore(arena);
        check(actions.contains("POST clear") && (actions.contains("WS 140 1") || actions.contains("PUT 140 1")),
              "LIVE OFF: the clip cleared and the values given back, as 0.42.0");
        check(arena.clip() == 0 && arena.value("140") == "1", "LIVE OFF: Arena as it was before LIVE");
        service.shutdown();
    }
    {
        arena.reset(21);
        ResolumeTimelineService service;
        check(loadTimeline(service, arena, 2.0), "plain quit: connected");
        service.arm(true);
        check(armedWithFrames(service), "plain quit: LIVE");
        arena.takeActions();
        service.shutdown();
        const auto actions = takeRestore(arena);
        check(actions.contains("POST clear") && (actions.contains("WS 140 1") || actions.contains("PUT 140 1")),
              "plain quit (no hold): the worker's exit restores Arena, as 0.42.0 [X15]");
    }

    // BackupRoles: LIVE ON refused while held reaches Arena not at all
    {
        arena.reset(20);
        OutputGate gate(true);
        gate.setBackupOn(true, StandbyAudio::silent);
        TimecodeEngineManager tc(&gate);
        AbletonLinkService link;
        ResolumeTimelineService service;
        unreal::UnrealBridgeServer unrealBridge;
        notch::NotchLinkServer notchLink;
        BackupRoles roles;
        roles.attach(gate, tc, link, service, unrealBridge, notchLink, [](std::function<void()> fn) { if (fn) fn(); });
        service.setHoldFlag(gate.flag(OutPath::roles));
        check(loadTimeline(service, arena, 2.0), "roles: connected (a STANDBY may watch Arena)");
        arena.takeActions();
        const auto answer = roles.resolumeArm(true, true);
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
        check(! static_cast<bool>(answer.getProperty("ok", true)) && ! service.isArmed() && arena.takeActions().isEmpty(),
              "roles held: LIVE ON refused, nothing written to Arena");
        gate.release(monoNow());   // the roles re-apply inline here (the seam runs at once)
        roles.resolumeArm(true, true);
        check(armedWithFrames(service), "roles released: LIVE ON with ADOPT goes through");
        check(! anyStartsWith(arena.takeActions(), "POST connect"), "roles released: the takeover's ADOPT relaunches nothing");
        gate.hold(monoNow(), false);   // a demotion: onGate hands over, the worker's flag holds at once
        check(waitFor([&] { return ! service.isArmed(); }, 2000), "roles hold: LIVE handed over");
        std::this_thread::sleep_for(std::chrono::milliseconds(150));
        check(! anyRestore(arena.takeActions()), "roles hold: no restore written");
        roles.detach();
        service.shutdown();
    }
}

/** how long `work` takes, in ms */
int64 took(const std::function<void()>& work) {
    const auto started = Time::currentTimeMillis();
    work();
    return Time::currentTimeMillis() - started;
}
bool connectedNow(const ResolumeTimelineService& service) {
    return static_cast<bool>(service.snapshot(false).getProperty("connected", false));
}
bool gaveBack(const StringArray& actions) {
    return actions.contains("POST clear") && actions.contains("WS 100 42") && actions.contains("WS 101 \">\"") && actions.contains("WS 140 1");
}

// The end of the connection right after LIVE gave Arena its values back: Arena reads them, however late it gets to them -
// and an Arena that does not read or answer any more does not hold StruKture for long.
void testResolumeClosing() {
    constexpr int lateMs = 400;
    // the three ways a connection ends just after LIVE: the quit, DISCONNECT, and LIVE OFF with a quit right behind it
    const std::pair<const char*, std::function<void(ResolumeTimelineService&)>> endings[] = {
        { "a quit while LIVE", [](ResolumeTimelineService& s) { s.shutdown(); } },
        { "DISCONNECT while LIVE", [](ResolumeTimelineService& s) { s.disconnect(); waitFor([&] { return ! connectedNow(s) && ! s.isArmed(); }, 5000); } },
        { "LIVE OFF and a quit at once", [](ResolumeTimelineService& s) { s.arm(false); waitFor([&] { return ! s.isArmed(); }, 5000); s.shutdown(); } },
    };
    for (const auto& ending : endings) {
        const String name(ending.first);
        {
            FakeArena arena;
            ResolumeTimelineService service;
            check(loadTimeline(service, arena, 2.0), name + ", Arena reads late: connected");
            service.arm(true);
            check(armedWithFrames(service), name + ", Arena reads late: LIVE");
            arena.takeActions();
            arena.readAgainIn(lateMs);
            const auto ms = took([&] { ending.second(service); });
            StringArray actions;
            waitFor([&] { actions.addArray(arena.takeActions()); return gaveBack(actions); }, lateMs + 1000);
            check(gaveBack(actions) && arena.value("140") == "1", name + ", Arena reads late: every value is given back");
            check(ms < 2000, name + ", Arena reads late: done once it has read them (" + String(ms) + " ms)");
            service.shutdown();
        }
        {
            FakeArena arena;
            arena.answersClose = false;
            ResolumeTimelineService service;
            check(loadTimeline(service, arena, 2.0), name + ", the close never answered: connected");
            service.arm(true);
            check(armedWithFrames(service), name + ", the close never answered: LIVE");
            arena.takeActions();
            const auto ms = took([&] { ending.second(service); });
            StringArray actions;
            waitFor([&] { actions.addArray(arena.takeActions()); return gaveBack(actions); }, 1000);
            check(gaveBack(actions), name + ", the close never answered: every value is given back");
            check(! connectedNow(service) && ms < 2500, name + ", the close never answered: done all the same (" + String(ms) + " ms)");
            service.shutdown();
        }
        {
            // no room for another frame: the send in progress never returns by itself
            constexpr int crowd = 200;
            FakeArena arena;
            arena.crowd(crowd);
            ResolumeTimelineService service;
            check(loadTimeline(service, arena, 2.0, crowd), name + ", Arena stopped reading: connected");
            service.arm(true);
            check(armedWithFrames(service), name + ", Arena stopped reading: LIVE");
            arena.stopReading();
            int64 frames = -1;
            check(waitFor([&] {
                const auto now = static_cast<int64>(service.snapshot(false).getProperty("sentFrames", 0));
                const bool still = now == frames;
                frames = now;
                if (! still) std::this_thread::sleep_for(std::chrono::milliseconds(250));
                return still;
            }, 15000), name + ", Arena stopped reading: a send is stuck");
            const auto ms = took([&] { ending.second(service); });
            check(! connectedNow(service) && ! service.isArmed() && ms < 4000,
                  name + ", Arena stopped reading: it holds nothing up (" + String(ms) + " ms)");
            service.shutdown();
        }
    }

    // an Arena that hangs altogether just before the quit: every request runs into its time limit, and no answer to the close
    {
        FakeArena arena;
        ResolumeTimelineService service;
        check(loadTimeline(service, arena, 2.0), "a quit while LIVE, Arena hangs: connected");
        service.arm(true);
        check(armedWithFrames(service), "a quit while LIVE, Arena hangs: LIVE");
        arena.stopReading();
        arena.answersHttp = false;
        const auto ms = took([&] { service.shutdown(); });
        check(ms < 15000, "a quit while LIVE, Arena hangs: it ends all the same (" + String(ms) + " ms)");
    }

    // CONNECT again while LIVE: the old connection's last values arrive, the new one is there afterwards with LIVE off
    {
        FakeArena arena;
        ResolumeTimelineService service;
        check(loadTimeline(service, arena, 2.0), "CONNECT again while LIVE: connected");
        service.arm(true);
        check(armedWithFrames(service), "CONNECT again while LIVE: LIVE");
        arena.takeActions();
        arena.readAgainIn(lateMs);
        service.connect("127.0.0.1", arena.port);
        StringArray actions;
        waitFor([&] { actions.addArray(arena.takeActions()); return gaveBack(actions); }, lateMs + 1000);
        check(gaveBack(actions), "CONNECT again while LIVE, Arena reads late: every value is given back");
        check(waitFor([&] { return connectedNow(service) && ! static_cast<bool>(service.snapshot(false).getProperty("connecting", true)); }, 3000)
                  && ! service.isArmed() && service.snapshot(false).getProperty("error", var()).toString().isEmpty(),
              "CONNECT again while LIVE: connected again, LIVE off, no error");
        service.shutdown();
    }

    // a hand-over that quits: nothing is owed to Arena, so nothing more goes out and nothing is waited for
    {
        FakeArena arena;
        arena.answersClose = false;
        arena.reset(20);
        std::atomic<bool> hold { false };
        ResolumeTimelineService service;
        service.setHoldFlag(&hold);
        check(loadTimeline(service, arena, 2.0), "hand-over and quit: connected");
        service.arm(true);
        check(armedWithFrames(service), "hand-over and quit: LIVE");
        hold = true;
        const auto ms = took([&] { service.shutdown(); });
        std::this_thread::sleep_for(std::chrono::milliseconds(150));
        const auto actions = arena.takeActions();
        check(! anyRestore(actions) && arena.clip() == 20 && arena.closesSeen == 0, "hand-over and quit: Arena keeps what it shows" + named(actions));
        check(ms < 1000, "hand-over and quit: at once (" + String(ms) + " ms)");
    }
}
#endif
} // namespace

int main() {
    testOsc();
    testTimecode();
    testNativeLtc();
    testDjLink();
    testStageLinq();
    testRoles();
#if JUCE_WINDOWS
    testResolume();
    testResolumeClosing();
#else
    std::cout << "skip Resolume against a fake Arena: the service talks WinHTTP (Windows only)" << std::endl;
#endif
    std::cout << checks << " checks, " << failures << " failed" << std::endl;
    return failures == 0 ? 0 : 1;
}
