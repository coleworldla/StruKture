// test_backup_core.cpp - BACKUP STRUKTURE [0.43.0]: the OutputGate (held from construction, per path, the DMX tail,
// STANDBY AUDIO LIVE, counters, generations, listeners on the calling thread), DmxRecent, backup.json (every field round
// trip, both copies, a corrupt copy, the highest epoch of two [X26], the fail-safe, the epoch never going back, the token
// in no other file), the epoch arithmetic, the inbox (holds on every beat and on a new page [X1], latest-wins, the ring,
// the in-flight timeout [X18]) and the stub peer's status against scripts/tests/backup_status.json.

#include "backup/BackupConfig.h"
#include "backup/BackupInbox.h"
#include "backup/BackupPeer.h"
#include "backup/BackupTypes.h"
#include "backup/OutputGate.h"

#include <atomic>
#include <iostream>
#include <set>
#include <thread>
#include <vector>

using namespace strukture::backup;
using juce::File;
using juce::String;
using juce::var;

namespace {
int failures = 0;
int checks = 0;
void check(bool ok, const String& what) {
    ++checks;
    if (! ok) { ++failures; std::cerr << "FAIL: " << what.toStdString() << std::endl; }
    else std::cout << "ok   " << what.toStdString() << std::endl;
}

File scratchDir(const String& name) {
    auto dir = File::getSpecialLocation(File::tempDirectory)
                   .getChildFile("strukture-backup-core-" + juce::Uuid().toString().substring(0, 8)).getChildFile(name);
    dir.deleteRecursively();
    dir.createDirectory();
    return dir;
}

juce::Array<File> twoCopies(const File& dir) {
    return { dir.getChildFile("roaming").getChildFile("backup.json"), dir.getChildFile("local").getChildFile("backup.json") };
}

var parseScriptPayload(const String& script) {
    const auto open = script.indexOf("__STRUKTURE_BACKUP_IN__(");
    if (open < 0) return {};
    const auto body = script.substring(open + String("__STRUKTURE_BACKUP_IN__(").length()).dropLastCharacters(1);
    return juce::JSON::parse(body);
}

var obj(std::initializer_list<std::pair<const char*, var>> props) {
    auto* o = new juce::DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return var(o);
}

/** the keys of `golden` against `actual`, recursively where both hold an object; "" when they agree, else what differs */
String keyDiff(const var& golden, const var& actual, const String& path) {
    auto* g = golden.getDynamicObject();
    auto* a = actual.getDynamicObject();
    if (g == nullptr || a == nullptr) return {};
    String out;
    for (const auto& p : g->getProperties())
        if (! a->hasProperty(p.name)) out << " missing " << path << p.name.toString();
    for (const auto& p : a->getProperties())
        if (! g->hasProperty(p.name)) out << " extra " << path << p.name.toString();
    for (const auto& p : g->getProperties())
        if (a->hasProperty(p.name)) out << keyDiff(p.value, a->getProperty(p.name), path + p.name.toString() + ".");
    return out;
}

// ---- the gate ---------------------------------------------------------------------------------------------------------

void gateTests() {
    {
        OutputGate open(false);
        bool any = false;
        for (int p = 0; p < static_cast<int>(OutPath::count); ++p) any = any || open.holds(static_cast<OutPath>(p));
        check(! open.backupOn() && ! open.held() && ! any && open.generation() == 0, "gate: no backup.json -> built open, BACKUP off");
    }
    OutputGate gate(true);
    bool all = true;
    for (int p = 0; p < static_cast<int>(OutPath::count); ++p) all = all && gate.holds(static_cast<OutPath>(p));
    check(gate.backupOn() && gate.held() && all, "gate: held from construction, every path (I1)");
    check(gate.flag(OutPath::ltcNative)->load(), "gate: a service's flag pointer reads the hold");
    check(gate.counts().heldSinceMono > 0.0, "gate: held since construction");

    std::vector<std::pair<bool, juce::int64>> seen;
    std::set<std::thread::id> threads;
    const int id = gate.addListener([&](bool held, juce::int64 g) { seen.emplace_back(held, g); threads.insert(std::this_thread::get_id()); });

    gate.countHeld(OutPath::osc, 3);
    gate.countHeld(OutPath::dmx, 2);
    gate.countHeld(OutPath::timecode);
    gate.countHeld(OutPath::ltcNative);
    gate.countHeld(OutPath::roles);
    auto c = gate.counts();
    check(c.osc == 3 && c.dmx == 2 && c.timecode == 1 && c.ltcBlocks == 1 && c.refused == 1, "gate: held counts add per path (roles count as refused)");

    // STANDBY AUDIO LIVE opens the native LTC while held; SILENT closes it again
    const auto g0 = gate.generation();
    gate.setBackupOn(true, StandbyAudio::live);
    check(! gate.holds(OutPath::ltcNative) && gate.holds(OutPath::osc) && gate.held() && gate.standbyAudioLive(),
          "gate: STANDBY AUDIO LIVE -> ltcNative open while held");
    check(gate.generation() == g0 + 1 && seen.size() == 1, "gate: one transition, one listener call");
    check(! static_cast<bool>(gate.pageHolds()["audio"]) && static_cast<bool>(gate.pageHolds()["midi"]), "gate: page audio open under LIVE, MIDI held");
    gate.setBackupOn(true, StandbyAudio::silent);
    check(gate.holds(OutPath::ltcNative) && static_cast<bool>(gate.pageHolds()["audio"]), "gate: STANDBY AUDIO SILENT -> ltcNative held again");
    gate.setBackupOn(true, StandbyAudio::silent);
    check(seen.size() == 2, "gate: no change, no transition");

    // the release on another thread: the listener runs there
    const auto before = gate.generation();
    std::thread([&] { gate.release(monoNow()); }).join();
    bool none = true;
    for (int p = 0; p < static_cast<int>(OutPath::count); ++p) none = none && ! gate.holds(static_cast<OutPath>(p));
    c = gate.counts();
    check(! gate.held() && none, "gate: release opens every path");
    check(c.osc == 0 && c.dmx == 0 && c.timecode == 0 && c.ltcBlocks == 0 && c.refused == 0 && c.heldSinceMono == 0.0, "gate: counters reset at release");
    check(gate.generation() == before + 1 && seen.size() == 3 && ! seen.back().first, "gate: release is one transition, listener told held=false");
    check(threads.size() == 2 && threads.count(std::this_thread::get_id()) == 1, "gate: listeners run on the thread that moved the gate");
    gate.release(monoNow());
    check(seen.size() == 3, "gate: a second release changes nothing");

    // the DMX tail of a scheduled handover: every path held but dmx, until endDmxTail
    gate.hold(monoNow(), true);
    check(gate.held() && gate.holds(OutPath::osc) && gate.holds(OutPath::roles) && ! gate.holds(OutPath::dmx) && gate.inDmxTail(),
          "gate: hold with the DMX tail keeps dmx open");
    check(! static_cast<bool>(gate.pageHolds()["dmx"]) && static_cast<bool>(gate.pageHolds()["osc"]), "gate: page dmx open during the tail");
    const auto gTail = gate.generation();
    gate.hold(monoNow(), true);
    check(gate.generation() == gTail, "gate: hold while held (tail kept) is no transition");
    gate.endDmxTail();
    check(gate.holds(OutPath::dmx) && ! gate.inDmxTail() && gate.generation() == gTail + 1, "gate: endDmxTail holds dmx, one transition");
    gate.endDmxTail();
    check(gate.generation() == gTail + 1, "gate: a second endDmxTail changes nothing");
    gate.release(monoNow());
    gate.hold(monoNow(), true);
    gate.hold(monoNow(), false);
    check(gate.holds(OutPath::dmx) && ! gate.inDmxTail(), "gate: a hold without a tail during a tail ends it (a fenced demotion)");

    // BACKUP switched off: everything open, off
    gate.setBackupOn(false, StandbyAudio::silent);
    check(! gate.backupOn() && ! gate.held() && ! gate.holds(OutPath::dmx), "gate: BACKUP off releases and stays open");
    const auto v = gate.toVar();
    check(v["holds"].isObject() && v["counts"].isObject() && v.hasProperty("generation") && v.hasProperty("tail"), "gate: toVar shape");
    gate.removeListener(id);
    const auto n = seen.size();
    gate.setBackupOn(true, StandbyAudio::silent);
    gate.hold(monoNow(), false);
    check(seen.size() == n, "gate: a removed listener is not called");

    // DmxRecent: the targets of the last 5 s
    DmxRecent recent;
    recent.note("2.0.0.10", 6454, 1, 100.0);
    recent.note("2.0.0.10", 6454, 2, 103.0);
    recent.note("2.0.0.11", 6454, 1, 104.5);
    check(recent.hosts(105.0, 5000).size() == 2 && recent.any(105.0, 2000), "dmx recent: hosts and any within the window");
    const auto taken = recent.take(105.5, 5000);
    check(taken.size() == 2, "dmx recent: take keeps the targets written within 5 s (one is 5.5 s old)");
    check(recent.take(105.5, 5000).empty() && ! recent.any(105.5, 5000), "dmx recent: take clears");
}

// ---- backup.json --------------------------------------------------------------------------------------------------------

BackupFile everyField() {
    BackupFile f;
    f.enabled = true;
    f.designation = Designation::backup;
    f.designationSet = true;
    f.token = "ABCD-EFGH-JKMN-PQRS-TVWX";
    f.tokenId = "3fa9c01b";
    f.created = "2026-10-23T18:00:00.000Z";
    f.peerId = "5f2c9a0e7d1b3c46";
    f.paired.peerId = "a01b2c3d4e5f6071";
    f.paired.host = "STAGE-LEFT";
    f.tcpPort = 47960;
    f.udpPort = 47969;
    f.iface = "192.168.1.21";
    f.ifaceName = "Ethernet 2";
    f.peerAddress = "192.168.1.20:47960";
    f.allowRouted = true;
    f.standbyAudio = StandbyAudio::live;
    f.epoch = 7;
    f.running = true;
    f.lastRole = Role::standby;
    f.liveEpoch = 6;
    f.peerArmedAtLastBeat = true;
    f.byeArmed = true;
    f.lastShow.showId = "9c1e22aa04f1b7c3";
    f.lastShow.name = String::fromUTF8("Tour \xe2\x80\x94 Night 1");
    f.lastShow.path = "C:/Shows/Tour/Tour.struk";
    f.peerAddresses = { "192.168.1.20", "169.254.10.2" };
    f.version = "0.43.0";
    f.build = "160";
    return f;
}

bool sameFile(const BackupFile& a, const BackupFile& b) {
    return a.enabled == b.enabled && a.designation == b.designation && a.designationSet == b.designationSet && a.token == b.token
        && a.tokenId == b.tokenId && a.created == b.created && a.peerId == b.peerId && a.paired.peerId == b.paired.peerId
        && a.paired.host == b.paired.host && a.tcpPort == b.tcpPort && a.udpPort == b.udpPort && a.iface == b.iface
        && a.ifaceName == b.ifaceName && a.peerAddress == b.peerAddress && a.allowRouted == b.allowRouted
        && a.standbyAudio == b.standbyAudio && a.epoch == b.epoch && a.running == b.running && a.lastRole == b.lastRole
        && a.liveEpoch == b.liveEpoch && a.peerArmedAtLastBeat == b.peerArmedAtLastBeat && a.byeArmed == b.byeArmed && a.lastShow.showId == b.lastShow.showId
        && a.lastShow.name == b.lastShow.name && a.lastShow.path == b.lastShow.path && a.peerAddresses == b.peerAddresses
        && a.version == b.version && a.build == b.build;
}

void configTests() {
    {
        const auto dir = scratchDir("none");
        const auto files = twoCopies(dir);
        check(! BackupConfig::bootHeldNow(files), "backup.json: no file -> not held (0.42.0)");
        BackupConfig cfg(files);
        check(! cfg.bootHeld() && ! cfg.corrupt() && cfg.lastExit() == "first" && ! cfg.get().enabled, "backup.json: no file -> off, lastExit first");
        check(cfg.flushForQuit(100), "backup.json: nothing to flush with no writer");
        check(! files[0].exists() && ! files[1].exists(), "backup.json: reading writes nothing");
        dir.getParentDirectory().deleteRecursively();
    }
    {
        // every field, through the writer, into both copies and back
        const auto dir = scratchDir("round");
        const auto files = twoCopies(dir);
        const auto f = everyField();
        {
            BackupConfig cfg(files);
            cfg.update([&](BackupFile& s) { s = f; });
            check(cfg.flushForQuit(2000), "backup.json: the write is flushed");
            check(files[0].existsAsFile() && files[1].existsAsFile(), "backup.json: both copies written");
            check(cfg.writeError().isEmpty(), "backup.json: no write error");
        }
        const auto loaded = BackupConfig::load(files);
        check(sameFile(loaded.file, f), "backup.json: every field round trips");
        check(loaded.lastExit == "unclean", "backup.json: running and lastRole standby -> lastExit unclean");
        check(BackupConfig::bootHeldNow(files), "backup.json: enabled -> held at boot");
        BackupFile fromSecond;
        var parsed;
        check(juce::JSON::parse(files[1].loadFileAsString(), parsed).wasOk() && BackupConfig::fromVar(parsed, fromSecond)
              && sameFile(fromSecond, f), "backup.json: the second copy says the same");
        check(parsed["v"].toString() == "1" && parsed["app"].toString() == "StruKture", "backup.json: v 1, app StruKture");

        // the token is in the two copies and nowhere else under the scratch tree
        juce::Array<File> found;
        dir.findChildFiles(found, File::findFiles, true);
        int withToken = 0;
        for (const auto& file : found) if (file.loadFileAsString().contains(f.token)) ++withToken;
        check(found.size() == 2 && withToken == 2, "backup.json: the token appears in no other file");

        // the epoch never decreases through update
        {
            BackupConfig cfg(files);
            cfg.update([](BackupFile& s) { s.epoch = 3; s.lastRole = Role::live; });
            check(cfg.get().epoch == 7 && cfg.get().lastRole == Role::live, "backup.json: the epoch never decreases through update");
            cfg.update([](BackupFile& s) { s.epoch = 10; });
            cfg.flushForQuit(2000);
            check(BackupConfig::load(files).file.epoch == 10, "backup.json: a higher epoch is written");
        }
        check(BackupConfig::load(files).lastExit == "unclean-live", "backup.json: running and lastRole live -> unclean-live");
        {
            BackupConfig cfg(files);
            cfg.update([](BackupFile& s) { s.running = false; });
        }   // the destructor writes what is queued
        check(BackupConfig::load(files).lastExit == "clean", "backup.json: running false -> clean (the destructor wrote it)");

        // [X26] the copy with the higher epoch wins, whichever it is
        {
            auto older = everyField();
            older.epoch = 4;
            auto newer = everyField();
            newer.epoch = 9;
            newer.paired.host = "NEWER";
            files[0].replaceWithText(BackupConfig::toText(older));
            files[1].replaceWithText(BackupConfig::toText(newer));
            const auto l = BackupConfig::load(files);
            check(l.file.epoch == 9 && l.file.paired.host == "NEWER" && ! l.corrupt, "backup.json: both copies read, the higher epoch kept [X26]");
        }
        // a corrupt copy -> the other is read
        files[0].replaceWithText("{ not json");
        {
            const auto l = BackupConfig::load(files);
            check(! l.corrupt && l.file.epoch == 9 && l.file.enabled, "backup.json: a corrupt copy -> the other is read");
        }
        // no copy parses -> enabled, corrupt, held, ambiguous, never silently off
        files[1].replaceWithText("[]");
        {
            const auto l = BackupConfig::load(files);
            check(l.corrupt && l.file.enabled && l.file.lastRole == Role::ambiguous, "backup.json: no copy parses -> corrupt and on");
            check(BackupConfig::bootHeldNow(files), "backup.json: no copy parses -> held at boot (fail-safe)");
            BackupConfig cfg(files);
            check(cfg.corrupt() && cfg.bootHeld(), "backup.json: the instance says corrupt");
            cfg.update([](BackupFile& s) { s.token = "ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ"; s.designationSet = true; });
            cfg.flushForQuit(2000);
            check(! cfg.corrupt(), "backup.json: set up again -> no longer corrupt");
        }
        // a file of only `v` is a file: off
        files[0].replaceWithText("{\"v\":1}");
        files[1].deleteFile();
        check(! BackupConfig::bootHeldNow(files) && ! BackupConfig::load(files).corrupt, "backup.json: a minimal file is read as off");
        dir.getParentDirectory().deleteRecursively();
    }
}

// ---- epochs -------------------------------------------------------------------------------------------------------------

void epochTests() {
    check(nextEpoch(0, Designation::main) == 3 && nextEpoch(0, Designation::backup) == 2, "epochs: the first term claims 2 (BACKUP) / 3 (MAIN)");
    check(holderOf(3) == Designation::main && holderOf(2) == Designation::backup && holderOf(7) == Designation::main, "epochs: odd MAIN, even BACKUP");
    check(nextEpoch(7, Designation::backup) == 8 && nextEpoch(8, Designation::main) == 11, "epochs: next term by parity");
    check(termOf(nextEpoch(7, Designation::backup)) == termOf(nextEpoch(7, Designation::main))
          && nextEpoch(7, Designation::main) > nextEpoch(7, Designation::backup), "epochs: TAKE OVER and RECLAIM in one term -> MAIN wins");
    check(nextEpoch(nextEpoch(7, Designation::backup), Designation::main) > nextEpoch(7, Designation::backup), "epochs: always grows");
}

// ---- the inbox ----------------------------------------------------------------------------------------------------------

void inboxTests() {
    OutputGate gate(false);
    gate.setBackupOn(true, StandbyAudio::silent);      // a LIVE host: BACKUP on, the gate open
    BackupInbox inbox;

    // [X1] a fresh page under a LIVE host: the boot script said every hold, the first beat opens them
    auto beat = obj({ { "kind", "beat" }, { "role", "live" }, { "epoch", 7 }, { "watch", "ok" }, { "monoSec", 100.0 }, { "artnetTc", "" } });
    BackupInbox::addBeatHolds(beat, gate);
    inbox.post(beat, 1000);
    int id = 0;
    check(inbox.msUntilDue(0.0) == 0.0, "inbox: the first message is due at once");
    const auto script = inbox.take(0.0, 100.0, id);
    const auto payload = parseScriptPayload(script);
    const auto msgs = payload["msgs"];
    check(script.startsWith("window.__STRUKTURE_BACKUP_IN__&&window.__STRUKTURE_BACKUP_IN__(") && id != 0, "inbox: the script calls the page's inbox");
    check(msgs.size() == 1 && msgs[0]["kind"].toString() == "beat" && static_cast<double>(payload["monoSec"]) == 100.0, "inbox: one beat, the flush's monoSec");
    const auto holds = msgs[0]["holds"];
    check(holds.isObject() && ! static_cast<bool>(holds["osc"]) && ! static_cast<bool>(holds["dmx"]) && ! static_cast<bool>(holds["midi"])
          && ! static_cast<bool>(holds["audio"]) && msgs[0]["standbyAudio"].toString() == "silent",
          "inbox: a fresh page under a LIVE host opens its holds within one beat [X1]");
    check(static_cast<int>(msgs[0]["seq"]) == 1 && static_cast<juce::int64>(msgs[0]["atWallMs"]) == 1000, "inbox: seq and atWallMs stamped");

    // the in-flight evaluation: the next waits for its completion, or 500 ms [X18]
    inbox.post(obj({ { "kind", "event" }, { "code", "armed" }, { "level", "info" } }), 1001);
    check(inbox.msUntilDue(10.0) > 400.0, "inbox: one evaluation at a time");
    int id2 = 0;
    check(inbox.take(10.0, 100.0, id2).isEmpty() && id2 == 0, "inbox: nothing taken while one is in flight");
    check(inbox.msUntilDue(501.0) == 0.0, "inbox: an evaluation with no completion stops blocking after 500 ms [X18]");
    check(inbox.take(501.0, 100.5, id2).isNotEmpty() && id2 != id, "inbox: the next evaluation goes after the timeout");
    inbox.evaluated(id);                     // the lost completion arrives late: changes nothing
    check(inbox.msUntilDue(510.0) == -1.0, "inbox: nothing waits");
    inbox.evaluated(id2);

    // a new page under a STANDBY host: the role and the holds, held
    OutputGate standby(true);
    inbox.post(BackupInbox::roleMessage(Role::standby, 8, "page", "MAIN", "STAGE-LEFT", 101.0, false), 2000);
    inbox.post(BackupInbox::holdsMessage(standby), 2001);
    check(inbox.msUntilDue(511.0) == 0.0, "inbox: role and holds flush at once");
    const auto again = parseScriptPayload(inbox.take(511.0, 101.0, id))["msgs"];
    check(again.size() == 2 && again[0]["kind"].toString() == "role" && again[0]["role"].toString() == "standby"
          && static_cast<int>(again[0]["epoch"]) == 8 && again[0]["cause"].toString() == "page", "inbox: the role message");
    check(again[1]["kind"].toString() == "holds" && static_cast<bool>(again[1]["osc"]) && static_cast<bool>(again[1]["audio"]),
          "inbox: the holds message of a held gate");
    inbox.evaluated(id);

    // [35] every holds state is stamped with the gate's generation, read before the holds: the page applies only a newer one
    check(again[1].hasProperty("holdsSeq") && static_cast<juce::int64>(again[1]["holdsSeq"]) == standby.generation(), "inbox: [35] the holds message carries holdsSeq");
    check(msgs[0].hasProperty("holdsSeq") && static_cast<juce::int64>(msgs[0]["holdsSeq"]) == gate.generation(), "inbox: [35] a beat's holds carry holdsSeq");
    const auto seqHeld = static_cast<juce::int64>(BackupInbox::holdsMessage(standby)["holdsSeq"]);
    standby.release(monoNow());
    const auto open = BackupInbox::holdsMessage(standby);
    check(static_cast<juce::int64>(open["holdsSeq"]) > seqHeld && ! static_cast<bool>(open["osc"]), "inbox: [35] a release is a newer holdsSeq");

    // latest-wins inside the queue and in the ring; ordered kinds in order; the 20 ms gap for the rest
    inbox.post(obj({ { "kind", "tp" }, { "p", 1.0 } }), 3000);
    inbox.post(obj({ { "kind", "event" }, { "code", "a" }, { "level", "info" } }), 3001);
    inbox.post(obj({ { "kind", "tp" }, { "p", 2.0 } }), 3002);
    check(inbox.msUntilDue(515.0) > 0.0, "inbox: non-urgent kinds wait for the 20 ms gap");
    const auto batch = parseScriptPayload(inbox.take(532.0, 102.0, id))["msgs"];
    check(batch.size() == 2 && batch[0]["kind"].toString() == "event" && static_cast<double>(batch[1]["p"]) == 2.0,
          "inbox: the newest tp replaces the waiting one; the event kept");
    inbox.evaluated(id);
    for (int i = 0; i < 50; ++i) {
        auto b = obj({ { "kind", "beat" }, { "role", "live" }, { "epoch", 7 } });
        BackupInbox::addBeatHolds(b, gate);
        inbox.post(b, 4000 + i);
    }
    int beats = 0, roles = 0;
    for (const auto& m : inbox.since(0)) {
        if (m["kind"].toString() == "beat") ++beats;
        if (m["kind"].toString() == "role") ++roles;
    }
    check(beats == 1 && roles == 1, "inbox: the ring keeps the newest beat only, and the role change");
    const auto last = inbox.lastSeq();
    check(inbox.since(last).isEmpty() && inbox.since(last - 1).size() == 1, "inbox: since(seq) returns what came after it");
    check(inbox.dropped() == 0, "inbox: nothing dropped");
}

// ---- the stub peer's status ---------------------------------------------------------------------------------------------

void statusTests() {
    const auto dir = scratchDir("status");
    BackupConfig cfg(twoCopies(dir));
    OutputGate gate(cfg.bootHeld());
    BackupPeer peer(gate, cfg);
    const auto status = peer.status(0);
    const File golden = File(STRUKTURE_BACKUP_GOLDEN_DIR).getChildFile("backup_status.json");
    var expected;
    check(golden.existsAsFile() && juce::JSON::parse(golden.loadFileAsString(), expected).wasOk() && expected.isObject(),
          "status: scripts/tests/backup_status.json reads");
    const auto diff = keyDiff(expected, status, "");
    check(diff.isEmpty(), "status: the stub peer's keys equal backup_status.json" + (diff.isEmpty() ? String() : ":" + diff));
    check(! static_cast<bool>(status["enabled"]) && status["role"].toString() == "off" && status["peer"].isVoid(),
          "status: BACKUP off, role off, peer null");
    check(peer.role() == Role::off && ! peer.peerArmed() && peer.peerHost().isEmpty(), "status: the stub peer reports off");

    // [X2] the page's show: a push sets it, a new page (versions) resets it to ""
    peer.pageMessage(obj({ { "kind", "push" }, { "show", obj({ { "id", "9c1e22aa04f1b7c3" }, { "name", "Tour" }, { "path", "" }, { "rev", 12 } }) } }));
    check(peer.status(0)["mirror"]["showId"].toString() == "9c1e22aa04f1b7c3", "status: a push names the page's show [X2]");
    peer.pageMessage(obj({ { "kind", "versions" }, { "sch", 9 }, { "anv", 1 }, { "ev", "strukture.eval.3" }, { "lf", "strukture.lanes.1" }, { "home", "" } }));
    check(peer.status(0)["mirror"]["showId"].toString().isEmpty(), "status: a new page holds no show until it pushes [X2]");
    dir.getParentDirectory().deleteRecursively();
}
} // namespace

int main() {
    gateTests();
    configTests();
    epochTests();
    inboxTests();
    statusTests();
    std::cout << checks << " checks, " << failures << " failed" << std::endl;
    return failures == 0 ? 0 : 1;
}
