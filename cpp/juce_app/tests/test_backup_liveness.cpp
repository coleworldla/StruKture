// test_backup_liveness.cpp - BACKUP STRUKTURE [0.43.0]: stepWatch table-driven, the guards, the vetoes, decideBoot every
// row, the arming clock, the handover fallback (spec 6.1). Pure: every time is a number the test chooses.

#include "backup/BackupLiveness.h"

#include <array>
#include <iostream>

using juce::String;
using juce::StringArray;
using namespace strukture::backup;
using strukture::timecode::NetInterface;

namespace {
int failures = 0, checks = 0;
void check(bool ok, const String& what) {
    ++checks;
    if (! ok) { ++failures; std::cerr << "FAIL: " << what.toStdString() << std::endl; }
    else std::cout << "ok   " << what.toStdString() << std::endl;
}

/** an armed STANDBY whose LIVE peer was last heard at t = 0, playing a show; the session and the arming long ago */
WatchInput quietFrom0() {
    WatchInput in;
    in.lastLiveAt = 0.0;
    in.sessionAt = -100.0;
    in.armedAt = -100.0;
    in.armed = true;
    in.peerWasLive = true;
    in.hb.have = true;
    in.hb.rxAt = 0.0;
    in.hb.show = "show-1";
    in.hb.playing = true;
    in.hb.sn = 1;
    return in;
}

WatchResult at(WatchInput in, double now, WatchMemory& mem) {
    in.now = now;
    return stepWatch(in, mem, Limits {});
}

/** heartbeats keep coming (the last 10 ms ago), with the page's age and busy as given */
WatchInput fresh(double now, double pageAgeMs, const String& busy = {}, double busyMs = 0.0, bool playing = true) {
    auto in = quietFrom0();
    in.now = now;
    in.lastLiveAt = now - 0.01;
    in.hb.rxAt = now - 0.01;
    in.hb.pageAgeMs = pageAgeMs;
    in.hb.busy = busy;
    in.hb.busyMs = busyMs;
    in.hb.playing = playing;
    return in;
}
} // namespace

int main() {
    const Limits L;

    // 1. the table: OK / LATE / QUIET / due by quietMs alone
    {
        const struct { double t; Watch w; } rows[] = {
            { 0.249, Watch::ok }, { 0.251, Watch::late }, { 0.999, Watch::late }, { 1.001, Watch::quiet }, { 2.999, Watch::quiet }, { 3.000, Watch::due },
        };
        for (const auto& r : rows) {
            WatchMemory mem;
            const auto res = at(quietFrom0(), r.t, mem);
            check(res.watch == r.w && res.due == (r.w == Watch::due) && (r.w == Watch::ok || res.cause == Cause::quiet),
                  "1: quiet " + String(r.t, 3) + " s -> " + toString(r.w) + " (got " + toString(res.watch) + ")");
        }
        WatchMemory mem;
        auto in = quietFrom0();
        in.lastTcpAt = 2.0;
        check(! at(in, 3.5, mem).due && at(in, 4.999, mem).watch == Watch::quiet, "1: a TCP line alone keeps it from due (the floor moves)");
        check(at(in, 5.0, mem).due, "1: ... until 3 s after the last TCP line");
    }

    // 2. guards: unarmed, never live, self-stall, start grace, the latch
    {
        WatchMemory mem;
        auto in = quietFrom0();
        in.armed = false;
        check(at(in, 3.0, mem).watch == Watch::unarmed && ! at(in, 10.0, mem).due, "2: never armed: unarmed, no takeover (Q12)");
        WatchMemory mem2;
        in = quietFrom0();
        in.peerWasLive = false;
        check(at(in, 3.0, mem2).watch == Watch::unarmed, "2: the peer never heard LIVE: unarmed");
        check(selfStalled(10.0, 10.6, L) && ! selfStalled(10.0, 10.4, L) && ! selfStalled(-1.0, 10.0, L), "2: a 0.6 s gap is a self-stall, 0.4 s is not");
        WatchMemory mem3;
        in = quietFrom0();
        in.stallFloor = 2.5;                      // this computer stalled and drained at 2.5: the quiet clock starts there
        check(at(in, 3.0, mem3).watch == Watch::late && ! at(in, 5.4, mem3).due && at(in, 5.5, mem3).due,
              "2: a self-stall never takes over and restarts the quiet clock");
        WatchMemory mem4;
        in = quietFrom0();
        in.lastLiveAt = -10.0;
        in.hb.rxAt = -10.0;
        in.sessionAt = 0.0;                       // the session just started: no decision for 5 s
        check(at(in, 4.0, mem4).watch == Watch::ok && ! at(in, 7.9, mem4).due && at(in, 8.0, mem4).due, "2: start grace 5 s after the session");
        WatchMemory mem5;
        in = quietFrom0();
        in.armedAt = 1.0;
        check(! at(in, 7.9, mem5).due && at(in, 9.0, mem5).due, "2: start grace 5 s after arming");
        WatchMemory mem6;
        in = quietFrom0();
        check(at(in, 3.0, mem6).due, "2: due");
        auto back = fresh(3.1, 10);
        check(stepWatch(back, mem6, L).due && mem6.latched, "2: the latch: a heartbeat after due reverts nothing (guard 3)");
    }

    // 3. page stall: >= 3 s while playing and not busy; busy waits up to 10 s; stopped never
    {
        WatchMemory mem;
        check(stepWatch(fresh(20.0, 2989), mem, L).watch == Watch::quiet, "3: page 2999 ms: quiet");
        auto r = stepWatch(fresh(20.01, 2990), mem, L);
        check(r.due && r.cause == Cause::page, "3: page stall at 3 s while playing: due (cause page)");
        WatchMemory m2;
        check(stepWatch(fresh(20.0, 1490), m2, L).watch == Watch::quiet && stepWatch(fresh(20.0, 1490), m2, L).cause == Cause::page,
              "3: the page stall counts down like the quiet");
        WatchMemory m3;
        check(! stepWatch(fresh(20.0, 5000, "load", 0), m3, L).due, "3: busy loading: waits");
        WatchMemory m4;
        r = stepWatch(fresh(20.0, 3000, "load", 6980), m4, L);
        check(! r.due, "3: busy 9.99 s (bzs + page age): still waits");
        r = stepWatch(fresh(20.0, 3000, "load", 6990), m4, L);
        check(r.due && r.cause == Cause::page, "3: busy for 10 s: the grace is over");
        WatchMemory m5;
        check(stepWatch(fresh(20.0, 5000, "load", 5000), m5, L).due, "3: [X8] a page that hangs while busy: bzs + page age reach 10 s");
        WatchMemory m6;
        check(! stepWatch(fresh(20.0, 60000, {}, 0, false), m6, L).due, "3: stopped (not playing, not streaming): never");
        WatchMemory m7;
        auto streaming = fresh(20.0, 3000, {}, 0, false);
        streaming.hb.streaming = true;
        check(stepWatch(streaming, m7, L).due, "3: stopped but ROUTING streams: due");
        WatchMemory m8;
        auto vetoed = fresh(20.0, 3000);
        vetoed.veto = Veto::mainHeard;
        check(stepWatch(vetoed, m8, L).due, "3: a veto never applies to a page stall");
    }

    // 4. show lost: 3 s after the show closed, if it played within 5 s before; waits while busy (capped)
    {
        WatchMemory mem;
        auto in = fresh(10.0, 20);
        stepWatch(in, mem, L);                    // playing a show
        in = fresh(10.05, 20, {}, 0, false);
        in.hb.show = "";
        stepWatch(in, mem, L);                    // the show is gone (a reload): showLostAt = 10.04
        in.now = 13.0; in.hb.rxAt = 12.99; in.lastLiveAt = 12.99;
        auto r = stepWatch(in, mem, L);
        check(! r.due && r.cause == Cause::showLost, "4: show lost 2.96 s: counting");
        in.now = 13.05; in.hb.rxAt = 13.04; in.lastLiveAt = 13.04;
        r = stepWatch(in, mem, L);
        check(r.due && r.cause == Cause::showLost, "4: show lost 3 s: due (cause showLost)");

        WatchMemory m2;
        in = fresh(10.0, 20);
        stepWatch(in, m2, L);
        in = fresh(10.05, 20, "project", 0, false);
        in.hb.show = "";
        stepWatch(in, m2, L);
        in.now = 14.0; in.hb.rxAt = 13.99; in.lastLiveAt = 13.99;
        check(! stepWatch(in, m2, L).due, "4: show lost while opening a project (busy): waits");
        in.hb.busyMs = 10000;
        check(stepWatch(in, m2, L).due, "4: [X8] the busy wait is capped at 10 s too");

        WatchMemory m3;
        in = fresh(10.0, 20, {}, 0, false);       // never played
        in.hb.show = "";
        stepWatch(in, m3, L);
        in.now = 20.0; in.hb.rxAt = 19.99; in.lastLiveAt = 19.99;
        check(! stepWatch(in, m3, L).due, "4: no show while it never played (File > New before the show): no takeover");
    }

    // 5. the link cause: only after sn:1 was seen while armed; sn null never
    {
        WatchMemory mem;
        auto in = fresh(10.0, 20);
        in.hb.sn = 1;
        stepWatch(in, mem, L);
        check(mem.snSeenTrueWhileArmed, "5: sn:1 seen while armed");
        in = fresh(10.1, 20); in.hb.sn = 0;
        stepWatch(in, mem, L);
        in = fresh(13.0, 20); in.hb.sn = 0;
        check(! stepWatch(in, mem, L).due, "5: sn:0 for 2.9 s: counting");
        in = fresh(13.1, 20); in.hb.sn = 0;
        auto r = stepWatch(in, mem, L);
        check(r.due && r.cause == Cause::link, "5: sn:0 for 3 s with heartbeats arriving: due (cause link)");
        WatchMemory m2;
        in = fresh(10.0, 20); in.hb.sn = 0;
        stepWatch(in, m2, L);
        in = fresh(20.0, 20); in.hb.sn = 0;
        check(! stepWatch(in, m2, L).due, "5: sn:0 never seen 1 while armed: never");
        WatchMemory m3;
        in = fresh(10.0, 20); in.hb.sn = -1;
        stepWatch(in, m3, L);
        in = fresh(20.0, 20); in.hb.sn = -1;
        check(! stepWatch(in, m3, L).due && ! m3.snSeenTrueWhileArmed, "5: sn null never counts");
        WatchMemory m4;
        in = fresh(10.0, 20); in.armed = false; in.hb.sn = 1;
        stepWatch(in, m4, L);
        check(! m4.snSeenTrueWhileArmed, "5: sn:1 before arming does not count");
        WatchMemory m5;
        in = fresh(10.0, 20); in.hb.sn = 1;
        stepWatch(in, m5, L);
        in = fresh(10.1, 20); in.hb.sn = 0; stepWatch(in, m5, L);
        in = fresh(13.2, 20); in.hb.sn = 0; in.veto = Veto::deaf;
        check(stepWatch(in, m5, L).due, "5: a veto never applies to the link cause");
    }

    // 6. vetoes in the watch: the quiet cause only; a veto clearing -> due
    {
        WatchMemory mem;
        auto in = quietFrom0();
        in.veto = Veto::mainHeard;
        auto r = at(in, 3.5, mem);
        check(r.watch == Watch::vetoed && ! r.due && r.veto == Veto::mainHeard, "6: quiet + a veto: vetoed, no takeover");
        in.veto = Veto::none;
        check(at(in, 3.6, mem).due, "6: the veto clears: due at once");
        WatchMemory m2;
        in = quietFrom0();
        in.armed = false;
        in.veto = Veto::deaf;
        check(at(in, 3.5, m2).watch == Watch::unarmed, "6: unarmed outranks a veto");
    }

    // 7. peer back: a valid heartbeat before 3 s
    {
        WatchMemory mem;
        at(quietFrom0(), 2.0, mem);
        auto r = stepWatch(fresh(2.1, 20), mem, L);
        check(r.watch == Watch::ok && r.back && r.backAfterMs > 1900, "7: heard again after 2 s: ok, peer-back");
    }

    // 8. the witness vetoes
    {
        VetoInput v;
        v.now = 100.0;
        v.quietBeganAt = 97.0;
        v.peerAddresses = { "192.168.1.20", "169.254.10.1" };
        v.pathAdapters = { { "192.168.1.21", "Ethernet 2" } };
        NetInterface eth;
        eth.name = "Ethernet 2";
        eth.ip = { 192, 168, 1, 21 };
        v.adaptersUp = { eth };
        check(witnessVeto(v, L) == Veto::none, "8: nothing heard of the show network at all: no veto (R-A)");
        auto m = v;
        m.heard = { { "djlink", "192.168.1.20", 98.5 } };
        check(witnessVeto(m, L) == Veto::mainHeard, "8: main-heard: the MAIN's own keep-alive 1.5 s ago");
        m.heard = { { "djlink", "192.168.1.20", 97.5 } };
        check(witnessVeto(m, L) == Veto::none, "8: ... 2.5 s ago: a dead MAIN cannot block (main-heard is 2 s)");
        m = v;
        m.peerUnknownSessionAt = 99.0;
        check(witnessVeto(m, L) == Veto::mainHeard, "8: a datagram of another session from a MAIN address counts for main-heard");
        m = v;
        m.heard = { { "beacon", "192.168.1.20", 99.5 } };
        check(witnessVeto(m, L) == Veto::mainHeard, "8: its beacon too");
        m = v;
        m.heard = { { "djlink", "192.168.1.30", 90.0 } };   // a CDJ, last heard before the quiet
        check(witnessVeto(m, L) == Veto::deaf, "8: deaf: a CDJ heard before the quiet and nothing in the last 3 s");
        m.heard = { { "djlink", "192.168.1.30", 99.0 } };
        check(witnessVeto(m, L) == Veto::none, "8: the CDJ still heard: the show network is here (a real MAIN death)");
        m.heard = { { "djlink", "192.168.1.30", 30.0 } };
        check(witnessVeto(m, L) == Veto::none, "8: the CDJ last heard more than 60 s before the quiet: no veto");
        m.heard = { { "osc", "192.168.1.20", 90.0 } };
        check(witnessVeto(m, L) == Veto::none, "8: [X17] OSC from the MAIN's own address never counts for deaf");
        m.heard = { { "beacon", "10.0.0.9", 90.0 } };
        check(witnessVeto(m, L) == Veto::none, "8: [X17] a beacon never counts for deaf");
        m.heard = { { "djlink-strukture", "192.168.1.31", 90.0 } };
        check(witnessVeto(m, L) == Veto::none, "8: [29] a StruKture's own DJ Link keep-alive never counts for deaf");
        m.heard = { { "djlink-strukture", "192.168.1.20", 99.0 } };
        check(witnessVeto(m, L) == Veto::mainHeard, "8: [29] ... the MAIN's own keep-alive keeps it heard (main-heard)");
        // [45] when a paired beacon is the only word of a live MAIN, the veto never lapses between two of them
        const Limits shipped;
        check(shipped.beaconPairedMs + shipped.beaconJitterMs + 100.0 + 10.0 < shipped.mainHeardMs,
              "8: [45] a paired beacon (+ jitter, the 100 ms witness sample, a 10 ms step) always lands inside main-heard");
        m = v;
        m.adaptersUp.clear();
        check(witnessVeto(m, L) == Veto::adapterDown, "8: adapter-down: the path adapter is gone");
        eth.ip = { 192, 168, 1, 77 };
        m.adaptersUp = { eth };
        check(witnessVeto(m, L) == Veto::none, "8: the same adapter up with a new address: not down");
        m = v;
        m.categoryNow = { { "192.168.1.21", "public" } };
        m.categoryAtArm = { { "192.168.1.21", "private" } };
        check(witnessVeto(m, L) == Veto::publicNet, "8: public: Windows moved the path adapter to Public since arming");
        m.categoryAtArm = { { "192.168.1.21", "public" } };
        check(witnessVeto(m, L) == Veto::none, "8: Public already when it armed: no veto");
    }

    // 9. arming: 10 s of IN SYNC without a break
    {
        ArmClock a;
        int armedSteps = 0;
        for (double t = 0.0; t < 9.0; t += 0.1) armedSteps += a.step(true, t, L) ? 1 : 0;
        check(! a.armed() && armedSteps == 0, "9: 9 s in step: not armed");
        a.step(false, 9.0, L);
        double armedAt = -1.0;
        for (double t = 9.1; t < 25.0; t += 0.1)
            if (a.step(true, t, L)) { ++armedSteps; armedAt = t; }
        check(a.armed() && armedSteps == 1 && std::abs(armedAt - 19.1) < 0.051, "9: a break, then 10 s more: armed once (at " + String(armedAt, 2) + " s)");
        a.step(false, 26.0, L);
        check(a.armed(), "9: a revision lag after arming warns but does not disarm");
        a.disarm("show-changed");
        check(! a.armed() && a.whyNot() == "show-changed" && a.inSyncSince() < 0.0, "9: disarm: the clock starts over");
    }

    // 10. the boot decision, every row
    {
        BootInput in;
        in.epoch = 7;
        in.heardLive = true;
        in.heardLiveEpoch = 9;
        auto d = decideBoot(in);
        check(d.decided && d.role == Role::standby && d.epoch == 9, "10: an authenticated peer LIVE: STANDBY, its epoch adopted");
        in = {}; in.epoch = 7; in.heardBeaconLive = true;
        d = decideBoot(in);
        check(d.decided && d.role == Role::standby && d.epoch == 7, "10: the paired peer's beacon says LIVE: STANDBY (the veto direction)");
        in = {}; in.epoch = 7; in.heardOther = true;
        d = decideBoot(in);
        check(d.decided && d.role == Role::live && d.epoch == nextEpoch(7, Designation::main) && d.epoch == 9, "10: MAIN hears the BACKUP stand by: LIVE at nextEpoch (9)");
        in.self = Designation::backup;
        d = decideBoot(in);
        check(d.decided && d.role == Role::standby, "10: BACKUP hears the MAIN not LIVE: STANDBY, unarmed");
        in = {}; in.self = Designation::backup; in.windowOver = true;
        d = decideBoot(in);
        check(d.decided && d.role == Role::standby, "10: BACKUP hears nothing in 5 s: STANDBY (D2: never takes over at soundcheck)");
        in = {}; in.windowOver = false;
        check(! decideBoot(in).decided, "10: nothing heard yet, the window not over: undecided");
        in = {}; in.windowOver = true; in.lastExit = "first"; in.epoch = 0;
        d = decideBoot(in);
        check(d.decided && d.role == Role::live && d.epoch == 1, "10: MAIN, first run, nothing heard: LIVE at 1 (epoch 0 -> 1)");
        in.lastExit = "clean"; in.lastRole = Role::live; in.epoch = 7;
        d = decideBoot(in);
        check(d.role == Role::live && d.epoch == 7, "10: MAIN, clean exit LIVE: LIVE at the stored epoch 7 (no bump)");
        in.lastRole = Role::standby;
        check(decideBoot(in).role == Role::ambiguous, "10: clean exit as STANDBY: AMBIGUOUS");
        in.lastRole = Role::live; in.byeArmed = true;
        check(decideBoot(in).role == Role::ambiguous, "10: quit with a bye to an armed BACKUP: AMBIGUOUS (Q-a)");
        in.byeArmed = false; in.lastExit = "unclean-live"; in.peerArmedAtLastBeat = false;
        check(decideBoot(in).role == Role::live, "10: unclean, the peer was not armed: LIVE");
        in.peerArmedAtLastBeat = true;
        check(decideBoot(in).role == Role::ambiguous, "10: unclean with the peer armed: AMBIGUOUS (F16)");
        in.peerArmedAtLastBeat = false; in.epoch = 8; in.liveInTerm = true;
        d = decideBoot(in);
        check(d.role == Role::live && d.epoch == 8, "10: [N-B] the stored term is the BACKUP's but this MAIN ran the show in it (a switch-on the BACKUP settled): LIVE at 8");
        in.lastExit = "clean";
        d = decideBoot(in);
        check(d.role == Role::live && d.epoch == 8, "10: [N-B] ... after a clean quit too: its next lone start goes LIVE");
        in.lastRole = Role::off;
        d = decideBoot(in);
        check(d.role == Role::live && d.epoch == 8, "10: [R3-N5] ... and after BACKUP off (lastRole off): liveEpoch keeps it, LIVE at 8");
        in.lastExit = "unclean"; in.lastRole = Role::ambiguous; in.liveInTerm = false;
        d = decideBoot(in);
        check(d.role == Role::ambiguous && d.why.contains("backup-term"), "10: the stored term is the BACKUP's and this MAIN was not LIVE in it: AMBIGUOUS (backup-term)");
        in.lastRole = Role::live;
        check(decideBoot(in).why.contains("backup-term"), "10: [R3-N5] lastRole live alone says nothing of the term (liveEpoch does): AMBIGUOUS (backup-term)");
        in.anyPathPublic = true;
        check(decideBoot(in).role == Role::ambiguous && decideBoot(in).why.contains("public"),
              "10: [N-C] ... with a path adapter on Public: AMBIGUOUS, and Public names why the BACKUP is not heard");
        in.lastExit = "clean"; in.lastRole = Role::live; in.epoch = 7;
        d = decideBoot(in);
        check(d.role == Role::live && d.epoch == 7,
              "10: [N-C] a path adapter on Public alone holds nothing (a firewall rule may allow StruKture): LIVE - only the rows where the BACKUP may be LIVE hold");
        for (const bool pub : { false, true }) {
            in.anyPathPublic = pub;
            in.lastRole = Role::standby;
            const auto held = decideBoot(in);
            check(held.role == Role::ambiguous && held.why.contains(pub ? "public" : "was-standby"),
                  String("10: [N-C] the BACKUP may be LIVE (clean exit as STANDBY): AMBIGUOUS, Public or not (") + held.why + ")");
            in.lastRole = Role::live;
        }
        // F17: a forced TAKE OVER on an unarmed BACKUP (epoch 4), then the MAIN reboots blind (stored 3)
        in = {}; in.windowOver = true; in.lastExit = "unclean-live"; in.epoch = 3;
        d = decideBoot(in);
        check(d.role == Role::live && d.epoch == 3 && holderOf(4) == Designation::backup && 4 > d.epoch,
              "10: F17 the blind MAIN claims only its stored 3: it loses to the BACKUP's 4 when they meet");
        // AMBIGUOUS resolves only toward safety
        in = {}; in.epoch = 7; in.windowOver = false; in.heardLive = true; in.heardLiveEpoch = 8;
        check(decideBoot(in).role == Role::standby, "10: AMBIGUOUS hears the peer LIVE: STANDBY");
        in = {}; in.epoch = 7; in.windowOver = false; in.heardOther = true;
        d = decideBoot(in);
        check(d.role == Role::live && d.epoch == 9, "10: AMBIGUOUS hears the peer STANDBY: nobody was LIVE, LIVE at nextEpoch");
        // epochs
        check(nextEpoch(7, Designation::backup) == 8 && nextEpoch(7, Designation::main) == 9 && nextEpoch(8, Designation::main) == 11,
              "10: nextEpoch parity (MAIN odd, BACKUP even)");
        check(nextEpoch(5, Designation::main) > nextEpoch(5, Designation::backup), "10: TAKE OVER and RECLAIM together: the MAIN wins (2t+3 > 2t+2)");
    }

    // 11. the hand-over fallback
    {
        check(! handoverFallbackDue(10.0, 12.99, false, L) && handoverFallbackDue(10.0, 13.0, false, L) && ! handoverFallbackDue(10.0, 20.0, true, L),
              "11: the old LIVE computer takes back at T + 3 s unless it heard the new one LIVE");
    }

    // 12. the paths: every adapter to every peer address in its subnet [9]; a routed TCP address the system's way [16]
    {
        const auto adapter = [](const char* name, std::array<uint8_t, 4> ip, int prefix) {
            NetInterface n;
            n.name = name;
            n.ip = ip;
            n.prefixLength = prefix;
            n.kind = "ethernet";
            return n;
        };
        const auto show = adapter("Show", { 169, 254, 1, 10 }, 16), cable = adapter("Cable", { 169, 254, 200, 10 }, 16);
        auto plan = planPaths({ show, cable }, StringArray { "169.254.1.20", "169.254.200.20" }, "169.254.1.20");
        check(plan.size() == 4, "12: [9] a link-local show network and a link-local cable: four paths, each adapter to each address (not one)");
        const auto lan = adapter("LAN", { 192, 168, 1, 21 }, 24);
        plan = planPaths({ lan, cable }, StringArray { "192.168.1.20", "169.254.200.20" }, "192.168.1.20");
        check(plan.size() == 2 && plan[0].local == "192.168.1.21" && plan[1].local == "169.254.200.10", "12: two subnets: a path each");
        plan = planPaths({ lan }, StringArray { "192.168.1.20" }, "10.0.0.5");
        check(plan.size() == 2 && plan[1].local.isEmpty() && plan[1].peer == "10.0.0.5",
              "12: [16] a routed TCP address (Allow routed computers): a path the system routes, so the routed pair has heartbeats");
        plan = planPaths({}, StringArray { "127.0.0.1" }, "127.0.0.1");
        check(plan.size() == 1 && plan[0].local == "127.0.0.1" && plan[0].peer == "127.0.0.1", "12: the fake on this computer: a path of its own");
    }

    std::cout << (failures == 0 ? "PASS" : "FAIL") << " test_backup_liveness: " << (checks - failures) << "/" << checks << std::endl;
    return failures == 0 ? 0 : 1;
}
