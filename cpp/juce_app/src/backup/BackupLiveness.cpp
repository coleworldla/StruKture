// backup/BackupLiveness.cpp - see the header. [0.43.0]

#include "backup/BackupLiveness.h"

#include "UnrealBridgeWire.h"

#include <algorithm>
#include <array>

namespace strukture::backup {

using juce::String;

// ---- the watch ----------------------------------------------------------------------------------------------------------

WatchResult stepWatch(const WatchInput& in, WatchMemory& mem, const Limits& L) {
    const double now = in.now;
    const auto& hb = in.hb;
    const bool fresh = hb.have && (now - hb.rxAt) * 1000.0 < L.okMs;

    // what the heartbeats say, remembered across steps
    if (hb.have) {
        if (hb.show.isNotEmpty()) {
            mem.showLostAt = -1.0;
            if (hb.playing) mem.lastPlayingAt = juce::jmax(mem.lastPlayingAt, hb.rxAt);
        } else if (mem.showLostAt < 0.0) {
            mem.showLostAt = hb.rxAt;
        }
        if (in.armed && hb.sn == 1) mem.snSeenTrueWhileArmed = true;
        if (hb.sn == 0 && mem.snSeenTrueWhileArmed) { if (mem.linkDownAt < 0.0) mem.linkDownAt = hb.rxAt; }
        else if (hb.sn != 0) mem.linkDownAt = -1.0;
    }

    WatchResult r;
    if (mem.latched) {
        r.watch = Watch::due;
        r.due = true;
        r.cause = Cause::quiet;
        r.quietMs = mem.lastQuietMs;
        r.limitMs = L.quietMs;
        return r;
    }

    // the four causes: the stretch each one has stood (ms), and its limit
    const double pageAge = hb.pageAgeMs + (now - hb.rxAt) * 1000.0;
    const double busyFor = hb.busyMs + pageAge;                    // [X8] a page that hangs while busy stops counting
    const bool notBusy = hb.busy.isEmpty() || busyFor >= L.busyGraceMs;
    struct Candidate { Cause cause; double ms; double limit; };
    std::vector<Candidate> c;
    if (fresh && (hb.playing || hb.streaming) && notBusy) c.push_back({ Cause::page, pageAge, L.pageStallMs });
    if (fresh && hb.show.isEmpty() && notBusy && mem.showLostAt >= 0.0 && mem.lastPlayingAt >= mem.showLostAt - 5.0)
        c.push_back({ Cause::showLost, (now - mem.showLostAt) * 1000.0, L.showLostMs });
    if (fresh && mem.snSeenTrueWhileArmed && hb.sn == 0 && mem.linkDownAt >= 0.0)
        c.push_back({ Cause::link, (now - mem.linkDownAt) * 1000.0, L.linkDownMs });
    const double floor = std::max({ in.lastLiveAt, in.lastTcpAt, in.stallFloor, in.armedAt + L.startGraceMs / 1000.0,
                                    in.sessionAt + L.startGraceMs / 1000.0 });
    c.push_back({ Cause::quiet, juce::jmax(0.0, (now - floor) * 1000.0), L.quietMs });
    // the cause that stood longest (in the order above on a tie): its countdown is the one that matters
    Candidate pick = c.front();
    for (const auto& x : c) if (x.ms > pick.ms) pick = x;

    r.cause = pick.cause;
    r.quietMs = pick.ms;
    r.limitMs = pick.limit;
    if (pick.ms < L.okMs) r.watch = Watch::ok;
    else if (pick.ms < L.lateMs) r.watch = Watch::late;
    else if (pick.ms < pick.limit) r.watch = Watch::quiet;
    else {
        const bool grace = now < std::max(in.sessionAt, in.armedAt) + L.startGraceMs / 1000.0;
        if (! in.peerWasLive || ! in.armed) r.watch = Watch::unarmed;
        else if (pick.cause == Cause::quiet && in.veto != Veto::none) { r.watch = Watch::vetoed; r.veto = in.veto; }
        else if (grace) r.watch = Watch::quiet;
        else { r.watch = Watch::due; r.due = true; mem.latched = true; }
    }
    if (r.watch == Watch::ok && (mem.last == Watch::late || mem.last == Watch::quiet || mem.last == Watch::vetoed || mem.last == Watch::unarmed)) {
        r.back = true;
        r.backAfterMs = mem.lastQuietMs;
    }
    mem.last = r.watch;
    mem.lastQuietMs = r.quietMs;
    return r;
}

// ---- witness vetoes -----------------------------------------------------------------------------------------------------

namespace {
    bool contains(const std::vector<String>& list, const String& s) { return std::find(list.begin(), list.end(), s) != list.end(); }
}

Veto witnessVeto(const VetoInput& in, const Limits& L) {
    const double now = in.now;
    // main-heard: the LIVE computer itself is still heard on the show network - only the link between the two is down
    if ((now - in.peerUnknownSessionAt) * 1000.0 <= L.mainHeardMs) return Veto::mainHeard;
    for (const auto& s : in.heard)
        if (contains(in.peerAddresses, s.address) && (now - s.lastAtMono) * 1000.0 <= L.mainHeardMs) return Veto::mainHeard;

    // adapter-down: none of the adapters that carried a path is up
    if (! in.pathAdapters.empty()) {
        bool anyUp = false;
        for (const auto& p : in.pathAdapters)
            for (const auto& a : in.adaptersUp)
                if (unreal::wire::ipv4Text(a.ip) == p.first || (p.second.isNotEmpty() && a.name == p.second)) anyUp = true;
        if (! anyUp) return Veto::adapterDown;
    }

    // public: Windows moved a path adapter to Public since this computer armed
    for (const auto& [ip, category] : in.categoryNow) {
        if (category != "public") continue;
        const auto was = in.categoryAtArm.find(ip);
        if (was == in.categoryAtArm.end() || was->second != "public") return Veto::publicNet;
    }

    // deaf [X17]: the show network was heard before the quiet (by a source that is not the MAIN), and nothing of it now
    bool before = false, recent = false;
    for (const auto& s : in.heard) {
        if (s.kind == "beacon" || s.kind == "djlink-strukture" || contains(in.peerAddresses, s.address)) continue;
        if (s.lastAtMono >= in.quietBeganAt - L.witnessWindowMs / 1000.0) before = true;
        if ((now - s.lastAtMono) * 1000.0 <= L.witnessRecentMs) recent = true;
    }
    if (before && ! recent) return Veto::deaf;
    return Veto::none;
}

const char* vetoCode(Veto v) { return toString(v); }

// ---- paths --------------------------------------------------------------------------------------------------------------

std::vector<PathPlan> planPaths(const std::vector<timecode::NetInterface>& adapters, const juce::StringArray& peerAddresses,
                                const String& tcpAddress) {
    std::vector<PathPlan> out;
    for (const auto& p : peerAddresses) {
        std::array<uint8_t, 4> ip {};
        if (! unreal::wire::parseIpv4(p, ip)) continue;
        // every adapter whose subnet holds the address: two adapters in one subnet (a link-local show network and a
        // link-local cable) are two paths, each sent from its own adapter - which of them reaches it the receipts say
        for (const auto& a : adapters)
            if (! a.loopback && timecode::sameSubnet(a.ip, ip, a.prefixLength))
                out.push_back({ unreal::wire::ipv4Text(a.ip), a.name, a.adapterId, p });
    }
    // the session's TCP address with no adapter in its subnet (Allow routed computers, an address typed by hand, the fake
    // on this computer): the TCP session reaches it, so the heartbeats go the same way, routed by the system
    if (tcpAddress.isNotEmpty() && std::none_of(out.begin(), out.end(), [&](const PathPlan& x) { return x.peer == tcpAddress; })) {
        const bool here = tcpAddress.startsWith("127.");
        out.push_back({ here ? String("127.0.0.1") : String(), here ? String("this computer") : String("routed"), String(), tcpAddress });
    }
    return out;
}

// ---- the boot decision --------------------------------------------------------------------------------------------------

BootDecision decideBoot(const BootInput& in) {
    BootDecision d;
    if (in.heardLive || in.heardBeaconLive) {
        d.decided = true;
        d.role = Role::standby;
        d.epoch = in.heardLive ? juce::jmax(in.epoch, in.heardLiveEpoch) : in.epoch;
        d.why = "standby: the other computer is LIVE";
        return d;
    }
    if (in.heardOther) {
        d.decided = true;
        if (in.self == Designation::main) {
            d.role = Role::live;
            d.epoch = nextEpoch(in.epoch, Designation::main);
            d.why = "live: the BACKUP stands by";
        } else {
            d.role = Role::standby;
            d.epoch = in.epoch;
            d.why = "standby: the MAIN is not LIVE yet";
        }
        return d;
    }
    if (! in.windowOver) return d;
    d.decided = true;
    if (in.self == Designation::backup) {
        d.role = Role::standby;
        d.epoch = in.epoch;
        d.why = "standby: no MAIN heard";
        return d;
    }
    const bool unclean = in.lastExit.startsWith("unclean");
    const bool exitOk = in.lastExit == "first" || (in.lastExit == "clean" && in.lastRole != Role::standby && ! in.byeArmed)
                     || (unclean && ! in.peerArmedAtLastBeat);
    // [N-B] the stored term is this MAIN's when it holds it, or when this MAIN ran the show in it (a switch-on at a term the
    // BACKUP held that the BACKUP's first word settled, or a newer term learnt from a BACKUP that stood by for it) -
    // [R3-N5] backup.json's liveEpoch, which BACKUP off leaves as it is
    const bool termOk = in.epoch == 0 || holderOf(in.epoch) == Designation::main || in.liveInTerm;
    // [N-C] a Public network alone holds nothing (a firewall rule may allow StruKture there): only the rows above - the
    // BACKUP may be LIVE - hold a lone MAIN, and Public then names why it may not hear the BACKUP
    if (exitOk && termOk) {
        d.role = Role::live;
        d.epoch = in.epoch == 0 ? 1 : in.epoch;
        d.why = "live: no BACKUP heard";
        return d;
    }
    d.role = Role::ambiguous;
    d.epoch = in.epoch;
    if (in.anyPathPublic) d.why = "ambiguous: public";
    else if (! termOk) d.why = "ambiguous: backup-term";
    else if (in.byeArmed) d.why = "ambiguous: handed-over";
    else if (in.lastRole == Role::standby && in.lastExit == "clean") d.why = "ambiguous: was-standby";
    else d.why = "ambiguous: peer-was-armed";
    return d;
}

// ---- arming -------------------------------------------------------------------------------------------------------------

bool ArmClock::step(bool inSync, double now, const Limits& L) {
    if (! inSync) {
        syncSince = -1.0;
        return false;
    }
    if (syncSince < 0.0) syncSince = now;
    if (isArmed) return false;
    if ((now - syncSince) * 1000.0 + 1.0e-6 < L.armMs) return false;
    isArmed = true;
    armedSince = now;
    why.clear();
    return true;
}

void ArmClock::disarm(const String& reason) {
    isArmed = false;
    armedSince = -1.0e9;
    syncSince = -1.0;
    why = reason;
}

} // namespace strukture::backup
