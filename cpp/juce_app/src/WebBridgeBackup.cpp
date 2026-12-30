// WebBridgeBackup.cpp - BACKUP STRUKTURE [0.43.0]: every WebBridge::backup* method, the native <-> page seam (spec 1.6)
// and the peer's seams. A translation unit of its own, so the peer (backup/BackupPeer.cpp) never edits WebBridge.cpp.
//
// Native -> page: the inbox (evaluateJavascript, not gated while the WebView is hidden - JUCE drops completions and
// events then) plus the backupStatus poll as the fallback. Page -> native: the event strukture_backup_out, no completion.
// The gate (I1) was built held before this runs when backup.json says BACKUP is on; with no backup.json nothing here
// starts a thread or opens a socket, and every native answers BACKUP off.

#include "WebBridge.h"

#include "backup/HostSupport.h"
#include "backup/WebView2Mute.h"
#include "net/NetCategory.h"
#include "UnrealBridgeWire.h"
#include "timecode/NetInterfaces.h"

#include <algorithm>
#include <cmath>
#include <limits>

using namespace juce;
namespace bk = strukture::backup;

/** the adapters and Windows' categories the witness seam reads (the peer thread), refreshed by a thread of their own:
 *  listing adapters and asking COM can take tens of ms, and the peer's 10 ms loop must not wait on either */
struct BackupNetCache {
    std::mutex lock;
    std::vector<strukture::timecode::NetInterface> adapters;
    std::map<String, String> category;
    double adaptersAtMono = -1.0e9, categoriesAtMono = -1.0e9;
    bool refreshing = false;
};

namespace {
    var object(std::initializer_list<std::pair<Identifier, var>> props) {
        auto* o = new DynamicObject();
        for (const auto& p : props) o->setProperty(p.first, p.second);
        return var(o);
    }
    bool isNumber(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
    String U(const char* utf8) { return String::fromUTF8(utf8); }

    /** the one suggestion of the network list: a wired adapter with no gateway (the show switch) - the UNREAL rule */
    int suggestedAdapter(const std::vector<strukture::timecode::NetInterface>& list) {
        int best = -1, bestScore = 0;
        for (int i = 0; i < static_cast<int>(list.size()); ++i) {
            const auto& n = list[static_cast<size_t>(i)];
            if (n.loopback || n.kind == "virtual" || n.kind == "wifi") continue;
            const bool wired = n.kind == "ethernet";
           #if JUCE_MAC
            const bool usable = wired || n.kind == "other";
           #else
            const bool usable = wired;
           #endif
            const bool noGateway = ! n.gatewayKnown || n.gateway.isEmpty();
            if (! usable || ! noGateway) continue;
            const int score = 2 + (n.ip[0] == 169 && n.ip[1] == 254 ? 0 : 1);
            if (score > bestScore) { best = i; bestScore = score; }
        }
        return best;
    }
}

// ---- wiring (the WebBridge constructor's last step) -------------------------------------------------------------------

void WebBridge::wireBackup() {
    backupNet = std::make_shared<BackupNetCache>();
    // the gate's listeners, in the order spec 1.2.5 gives: DJ Link / StageLinQ on the peer thread, then the roles
    // (Link, Unreal, Blender, Notch, Resolume, the WebView mute - through the message thread), then the page's holds
    backupTcListener = outputGate.addListener([this](bool, int64) { timecodeManager.onGateChanged(); });
    backupRoles.attach(outputGate, timecodeManager, abletonLink, resolumeTimeline, unrealBridge.server, notchLink,
                       [alive = backupAlive](std::function<void()> fn) {
                           MessageManager::callAsync([alive, fn = std::move(fn)] { if (*alive && fn) fn(); });
                       }, &blenderBridge.server);
    resolumeTimeline.setHoldFlag(outputGate.flag(bk::OutPath::roles));
    lightactApi.setHoldFlag(outputGate.flag(bk::OutPath::roles));       // OUTPUT-GATE: G5 - LightAct's API: a STANDBY computer reads, and commands nothing
    // SHOTZ BRIDGE [0.51.0]: added whether or not BACKUP is on (it can be switched on later); after the roles, before the
    // page's holds. A notification that leaves `held` as it was changes nothing there
    shotzGateListener = outputGate.addListener([this](bool held, int64) { shotzBridge.setGateHeld(held); });   // OUTPUT-GATE: G5 - the SHOTZ BRIDGE: a held computer serves mirror, never transport [0.51.0]
    backupGateListener = outputGate.addListener([this](bool held, int64 generation) { onBackupGate(held, generation); });

    auto& s = backupPeer.seams;
    s.monoClock = [] { return bk::monoNow(); };
    s.wallClock = [] { return Time::currentTimeMillis(); };
    s.interfaces = [] { return strukture::timecode::listNetInterfaces(); };
    s.nonceSource = [] { return strukture::unreal::wire::makeNonce(); };
    s.networkCategory = [](const String& adapterId) { return strukture::net::networkCategory(adapterId); };
    s.peerRule = [](const String& local, const String& peer, bool allowRouted) {
        return strukture::unreal::wire::peerAllowed(local, peer, strukture::timecode::listNetInterfaces(), allowRouted);
    };
    s.witness = [this] { return backupWitness(); };
    s.showTargets = [this] { return backupShowTargets(); };
    s.serveFile = [this](const File& file) { return serveDataFile(file); };
    s.inbox = [this](const String& json) { postBackupInbox(json); };
    s.onRole = [this](const bk::RoleChange& change) { onBackupRole(change); };
    s.recentShowOutput = [this] { return backupRecentShowOutput(); };
    s.dmxZeroFrames = [this, alive = backupAlive] {
        MessageManager::callAsync([this, alive] { if (*alive) sendDmxZeroFrames(); });
    };
    s.tempDir = File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture-backup");
    backupPeer.setAppInfo(JUCE_APPLICATION_VERSION_STRING, STRUKTURE_APP_BUILD_VERSION_STRING, SystemStats::getComputerName());

    // SHOTZ BRIDGE [0.51.0], protocol 8 rule 5: seeded first, before BACKUP may start - role off, epoch 0, held as the gate is
    // (built held when BACKUP is on at boot)
    shotzBridge.seed("off", 0, outputGate.held(), false);
    if (! backupConfig.bootHeld()) return;   // BACKUP off: nothing listens, nothing runs - 0.42.0
    outputGate.setBackupOn(true, backupConfig.get().standbyAudio);
    String error;
    backupPeer.start(error);
    // ... and again with what start() set (boot or ambiguous, its epoch) - with no role change, so only if none of BACKUP's
    // threads (running from start() on) has reached the bridge with a newer one
    {
        const auto ps = backupPeer.status(0);
        shotzBridge.seed(ps.getProperty("role", var()).toString(), static_cast<int64>(ps.getProperty("epoch", 0)), outputGate.held(), true,
                         ps.getProperty("designation", var()).toString());
    }
    bk::keepAwake(true);
    backupAwake = true;
}

// ---- the gate and the roles -> the page ---------------------------------------------------------------------------------

void WebBridge::onBackupGate(bool held, int64 generation) {
    ignoreUnused(held, generation);
    // the peer thread: the page's holds follow at once (the title follows on the 4 Hz timer)
    postBackupInboxMessage(bk::BackupInbox::holdsMessage(outputGate));
}

void WebBridge::onBackupRole(const bk::RoleChange& change) {
    // [36] standing by: TEST LIVE follows the LIVE computer from now on (the page's promote step), not this one's old wish
    if (change.role == bk::Role::standby) backupRoles.forgetLiveWishes();
    // SHOTZ BRIDGE [0.51.0]: the role, epoch and claimsTerm SHOTZ sees (on the thread that drained BACKUP's effects)
    {
        strukture::shotz::BackupState b;
        b.role = bk::toString(change.role);
        b.from = bk::toString(change.from);
        b.cause = bk::toString(change.cause);
        b.epoch = change.epoch;
        b.atMono = change.atMono;
        b.designation = bk::toString(backupConfig.get().designation);
        b.peerHost = change.peerHost;
        b.peerDesignation = bk::toString(change.peerDesignation);
        b.fireFloorSong = change.fireFloorSong;
        b.fireFloorSec = change.fireFloorSec;
        shotzBridge.setBackupState(b);
    }
    postBackupInboxMessage(bk::BackupInbox::roleMessage(change.role, change.epoch, bk::toString(change.cause),
                                                        bk::toString(change.peerDesignation), change.peerHost, change.atMono,
                                                        change.forced, change.fireFloorSong, change.fireFloorSec));
}

// ---- the inbox ----------------------------------------------------------------------------------------------------------

void WebBridge::setBackupInbox(BackupInboxEmitter emitter) {
    backupInboxEmitter = std::move(emitter);
    if (backupInboxEmitter) flushBackupInbox();
}

void WebBridge::postBackupInbox(const String& json) {
    var message;
    if (! JSON::parse(json, message).wasOk() || ! message.isObject()) return;
    postBackupInboxMessage(message);
}

void WebBridge::postBackupInboxMessage(var message) {
    if (! message.isObject()) return;
    // [X1] holds are level-triggered: every beat says them, whatever the page missed
    if (message.getProperty("kind", var()).toString() == "beat") bk::BackupInbox::addBeatHolds(message, outputGate);
    backupInbox.post(message, Time::currentTimeMillis());
    if (backupInboxPostPending.exchange(true)) return;   // a flush is on its way already
    MessageManager::callAsync([this, alive = backupAlive] {
        if (! *alive) return;
        backupInboxPostPending = false;
        flushBackupInbox();
    });
}

void WebBridge::scheduleBackupInboxFlush(double delayMs) {
    if (backupInboxTimerPending) return;
    backupInboxTimerPending = true;
    Timer::callAfterDelay(jmax(1, static_cast<int>(std::ceil(delayMs))), [this, alive = backupAlive] {
        if (! *alive) return;
        backupInboxTimerPending = false;
        flushBackupInbox();
    });
}

void WebBridge::flushBackupInbox() {
    // message thread. No web view yet (or any more): the messages wait, and the ring keeps them for the poll
    if (! backupInboxEmitter) return;
    const double nowMs = Time::getMillisecondCounterHiRes();
    const double wait = backupInbox.msUntilDue(nowMs);
    if (wait < 0.0) return;
    if (wait > 0.0) { scheduleBackupInboxFlush(wait); return; }
    int evaluation = 0;
    const auto script = backupInbox.take(nowMs, backupPeer.clockNow(), evaluation);
    if (script.isEmpty()) return;
    backupInboxEmitter(script, [this, alive = backupAlive, evaluation] {
        if (! *alive) return;
        backupInbox.evaluated(evaluation);
        flushBackupInbox();
    });
}

// ---- page -> native -----------------------------------------------------------------------------------------------------

void WebBridge::setBackupPageHidden(bool hidden) { backupPageHidden.store(hidden); }

void WebBridge::backupPageMessage(var message) {
    auto* o = message.getDynamicObject();
    if (o == nullptr) return;
    const auto kind = o->getProperty("kind").toString();
    o->setProperty("rxMono", bk::monoNow());
    if (kind == "push") o->setProperty("hid", backupPageHidden.load());
    if (kind == "versions") {
        const std::lock_guard<std::mutex> g(backupHomeLock);
        backupHome = o->getProperty("home").toString();
    }
    backupPeer.pageMessage(message);
    if (kind == "versions" && outputGate.backupOn()) {
        // [X1] a new page (a reload, a page that came up late): it learns the role and the holds now, not at the next change
        const auto status = backupPeer.status(std::numeric_limits<int64>::max());
        const auto peer = status.getProperty("peer", var());
        postBackupInboxMessage(bk::BackupInbox::roleMessage(backupPeer.role(), static_cast<int64>(status.getProperty("epoch", 0)),
                                                            "page", peer.isObject() ? peer.getProperty("designation", var()).toString() : String(),
                                                            backupPeer.peerHost(), bk::monoNow(), false));
        postBackupInboxMessage(bk::BackupInbox::holdsMessage(outputGate));
    }
}

juce::String WebBridge::backupBootScript() const {
    if (! outputGate.backupOn()) return "window.__STRUKTURE_BACKUP_BOOT__={\"enabled\":false};";
    const auto f = backupConfig.get();
    const auto boot = object({ { "enabled", true }, { "designation", bk::toString(f.designation) }, { "holds", outputGate.pageHolds() },
                               { "standbyAudio", bk::toString(f.standbyAudio) } });
    // before the page's first module: its holds exist before its first tick, and inbox messages that come before
    // backupNative.ts is up wait in a queue it drains
    return "window.__STRUKTURE_BACKUP_BOOT__=" + JSON::toString(boot, true)
         + ";window.__STRUKTURE_BACKUP_Q__=[];window.__STRUKTURE_BACKUP_IN__=function(m){window.__STRUKTURE_BACKUP_Q__.push(m)};";
}

juce::String WebBridge::backupTitlePrefix() const {
    if (! outputGate.backupOn()) return {};
    const auto role = backupPeer.role();
    if (role == bk::Role::boot || role == bk::Role::ambiguous || role == bk::Role::standby) return U("STANDBY \xc2\xb7 ");
    return {};
}

WebBridge::BackupQuitWarning WebBridge::backupQuitWarning() const {
    BackupQuitWarning w;
    if (! outputGate.backupOn()) return w;
    const auto role = backupPeer.role();
    const auto host = backupPeer.peerHost();
    const String other = host.isNotEmpty() ? host : String("the other computer");
    if (role == bk::Role::live && backupPeer.peerArmed()) {
        w.kind = BackupQuitWarning::Kind::liveArmed;
        w.title = U("Quit \xe2\x80\x94 the STANDBY computer takes over");
        w.text = "This computer is LIVE and " + other + " stands by, ARMED.\nQuitting hands the show to it at once.";
        w.quitLabel = "Quit and hand over";
        w.keepLabel = "Keep Running";
    } else if (role == bk::Role::live) {
        w.kind = BackupQuitWarning::Kind::liveUnarmed;
        w.title = "Live outputs are armed";
        w.text = "StruKture is currently streaming OSC or timecode output.\nQuitting will stop all routes immediately.\n"
                 "No STANDBY computer is armed: nothing takes over when this computer quits.";
        w.quitLabel = "Quit Anyway";
        w.keepLabel = "Keep Running";
    } else if (role == bk::Role::standby) {
        w.kind = BackupQuitWarning::Kind::standby;
        w.title = "This computer is STANDBY";
        w.text = (host.isNotEmpty() ? host : String("The LIVE computer")) + " runs the show and this computer stands by for it.\n"
                 "Quitting leaves the show without a STANDBY computer.";
        w.quitLabel = "Quit";
        w.keepLabel = "Keep Running";
    }
    return w;
}

// ---- the native functions -----------------------------------------------------------------------------------------------

void WebBridge::backupStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const int64 since = args.size() > 0 && isNumber(args[0]) ? static_cast<int64>(args[0]) : static_cast<int64>(0);
    auto status = backupPeer.status(since);
    if (auto* o = status.getDynamicObject()) {
        // one seq space for the inbox and the poll: the ring's messages after `since`
        o->setProperty("events", backupInbox.since(since));
        o->setProperty("eventSeq", backupInbox.lastSeq());
        o->setProperty("eventsDropped", backupInbox.dropped());
        const bool on = static_cast<bool>(o->getProperty("enabled"));
       #if JUCE_WINDOWS
        o->setProperty("muteAvailable", bk::webViewMuteAvailable());
       #else
        o->setProperty("muteAvailable", var());
       #endif
        o->setProperty("muted", bk::webViewMuted());
        o->setProperty("windowSpeed", ! on ? "off" : bk::webViewBackgroundArgsApplied() ? "full" : "restart");
    }
    completion(status);
}

void WebBridge::backupConfigure(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    auto answer = backupPeer.configure(args.size() > 0 ? args[0] : var());
    // the host's part of BACKUP on / off: the computer stays awake while it is on
    const bool on = backupConfig.bootHeld();
    if (on != backupAwake) { bk::keepAwake(on); backupAwake = on; }
    completion(answer);
}

void WebBridge::backupNewToken(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(backupPeer.newToken());
}

void WebBridge::backupSetToken(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(backupPeer.setToken(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::backupTakeOver(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(backupPeer.takeOver(args.size() > 0 ? args[0] : var()));
}

void WebBridge::backupInterfaces(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    // Settings only; COM (the categories) and the adapter list run off the message thread
    auto done = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([done] {
        const auto list = strukture::timecode::listNetInterfaces();
        const int best = suggestedAdapter(list);
        Array<var> out;
        for (int i = 0; i < static_cast<int>(list.size()); ++i) {
            const auto& n = list[static_cast<size_t>(i)];
            if (n.loopback) continue;
            out.add(object({ { "name", n.name }, { "address", strukture::unreal::wire::ipv4Text(n.ip) }, { "prefix", n.prefixLength },
                             { "broadcast", strukture::unreal::wire::ipv4Text(n.broadcast) }, { "kind", n.kind }, { "gateway", n.gateway },
                             { "linkLocal", n.ip[0] == 169 && n.ip[1] == 254 }, { "suggested", i == best },
                             { "category", strukture::net::networkCategory(n.adapterId) } }));
        }
        MessageManager::callAsync([done, out] { (*done)(var(out)); });
    });
}

void WebBridge::backupClock(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(object({ { "monoSec", backupPeer.clockNow() } }));
}

void WebBridge::backupServe(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString().trim() : String();
    String home;
    {
        const std::lock_guard<std::mutex> g(backupHomeLock);
        home = backupHome;
    }
    // the BACKUP's own files only (the mirror cache, the copied show): <home>/Backup/...
    const File root = home.isNotEmpty() && File::isAbsolutePath(home) ? File(home).getChildFile("Backup") : File();
    if (path.isEmpty() || ! File::isAbsolutePath(path) || root == File() || ! File(path).isAChildOf(root) || ! File(path).existsAsFile()) {
        completion(object({ { "ok", false }, { "error", "not a BACKUP file" } }));
        return;
    }
    completion(object({ { "ok", true }, { "url", serveDataFile(File(path)) } }));
}

juce::String WebBridge::serveDataFile(const File& file) {
    String token;
    {
        const ScopedLock sl(servedFilesLock);
        token = String::toHexString(++servedFileCounter) + Uuid().toString().removeCharacters("-").substring(0, 8);
        servedFiles[token] = file;
    }
    return "native-file/" + token + "/" + URL::addEscapeChars(file.getFileName(), false);
}

// ---- the peer's seams (its own threads) ---------------------------------------------------------------------------------

bk::WitnessReading WebBridge::backupWitness() {
    bk::WitnessReading r;
    const double nowMono = bk::monoNow();
    const double nowMs = Time::getMillisecondCounterHiRes();
    const auto monoOf = [&](const var& atMs) { return nowMono - (nowMs - static_cast<double>(atMs)) / 1000.0; };
    const auto w = timecodeManager.backupWitness();
    if (const auto* devices = w.getProperty("djDevices", var()).getArray())
        for (const auto& d : *devices) {
            const auto ip = d.getProperty("ip", var()).toString();
            // [29] a StruKture's own keep-alive keeps the MAIN heard; only players and mixers are independent witnesses
            const char* kind = static_cast<bool>(d.getProperty("strukture", false)) ? "djlink-strukture" : "djlink";
            if (ip.isNotEmpty()) r.heard.push_back({ kind, ip, monoOf(d.getProperty("lastAtMs", 0.0)) });
        }
    const auto tcSender = w.getProperty("artnetInSender", var()).toString();
    if (tcSender.isNotEmpty()) r.heard.push_back({ "artnet-tc", tcSender, monoOf(w.getProperty("artnetInAtMs", 0.0)) });
    for (const auto& seen : oscRouter.inboundSeen()) r.heard.push_back({ "osc", seen.host, seen.lastAtMono });

    // the adapters (at most once a second) and their categories (every 5 s), from the cache; a stale cache starts one
    // refresh on a thread of its own
    auto cache = backupNet;
    if (cache == nullptr) return r;
    bool refresh = false;
    {
        const std::lock_guard<std::mutex> g(cache->lock);
        r.adapters = cache->adapters;
        r.category = cache->category;
        if (! cache->refreshing && nowMono - cache->adaptersAtMono >= 1.0) { cache->refreshing = true; refresh = true; }
    }
    if (refresh)
        Thread::launch([cache] {
            auto adapters = strukture::timecode::listNetInterfaces();
            const double at = bk::monoNow();
            bool categories = false;
            {
                const std::lock_guard<std::mutex> g(cache->lock);
                categories = at - cache->categoriesAtMono >= 5.0;
            }
            std::map<String, String> category;
            if (categories)
                for (const auto& n : adapters)
                    if (n.adapterId.isNotEmpty()) category[n.adapterId] = strukture::net::networkCategory(n.adapterId);
            const std::lock_guard<std::mutex> g(cache->lock);
            cache->adapters = std::move(adapters);
            cache->adaptersAtMono = at;
            if (categories) { cache->category = std::move(category); cache->categoriesAtMono = at; }
            cache->refreshing = false;
        });
    return r;
}

std::vector<juce::String> WebBridge::backupShowTargets() {
    std::vector<String> out;
    const auto add = [&out](const String& host) {
        if (host.isEmpty() || host == "255.255.255.255" || host.startsWith("127.")) return;
        if (std::find(out.begin(), out.end(), host) == out.end()) out.push_back(host);
    };
    const double now = bk::monoNow();
    const double windowMs = backupPeer.limits.showTargetWindowMs;
    for (const auto& t : oscRouter.outboundTargets())
        if ((now - t.lastAtMono) * 1000.0 <= windowMs) add(t.host);
    for (const auto& host : dmxRecent.hosts(now, windowMs)) add(host);
    const auto w = timecodeManager.backupWitness();
    if (static_cast<bool>(w.getProperty("artnetOutRunning", false))) add(w.getProperty("artnetOutHost", var()).toString());
    add(w.getProperty("djInterfaceIp", var()).toString());
    return out;
}

bool WebBridge::backupRecentShowOutput() {
    const double now = bk::monoNow();
    const double windowMs = backupPeer.limits.recentOutputMs;
    const double lastOsc = oscRouter.lastSendAtMono();
    if (lastOsc > 0.0 && (now - lastOsc) * 1000.0 <= windowMs) return true;
    if (dmxRecent.any(now, windowMs)) return true;
    // [1]=[10] a G3 output that really sends (running, or HOLD's stopped frame), never one only configured; the native LTC
    // out of a running generator too. The page's own music, MIDI and LTC come as the configure patch's pageSending [6]
    if (! timecodeManager.sendingOutputs().isEmpty()) return true;
    const double sentAtMs = static_cast<double>(timecodeManager.backupWitness().getProperty("timecodeSentAtMs", 0.0));
    return sentAtMs > 0.0 && Time::getMillisecondCounterHiRes() - sentAtMs <= windowMs;
}
