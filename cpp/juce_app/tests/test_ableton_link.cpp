// Ableton Link service: FOLLOW only reads the session, LEAD sets its tempo, bar beat and play
// state from StruKture's song, and two peers in one process find each other on the network (that
// last part is skipped, not failed, when no network interface is up).
#include "timecode/AbletonLinkService.h"

#include <chrono>
#include <cmath>
#include <cstdio>
#include <string>
#include <thread>

using strukture::timecode::AbletonLinkService;

namespace {
int failures = 0;

void expect(bool ok, const std::string& what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what.c_str());
    if (!ok) ++failures;
}

bool near(double a, double b, double tol) { return std::abs(a - b) <= tol; }

double phaseDiff(double a, double b, double q) { return std::remainder(a - b, q); }

void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

void testWithoutLink() {
    AbletonLinkService link;
    const auto st = link.state();
    expect(!st.built && !st.enabled && st.peers == 0, "built without Link: a stub that says so");
    link.configure({ true, true, true, 4.0 });
    const auto led = link.lead({ 128.0, 1.0, 0.0, true, true, 8.0 });
    expect(led.peers == 0 && near(led.tempo, 120.0, 1e-9), "the stub never pretends to lead");
}

void testFollowNeverWrites() {
    AbletonLinkService link;
    AbletonLinkService::Config cfg;
    cfg.enabled = true;
    link.configure(cfg);
    const auto before = link.state();
    expect(before.built && before.enabled && !before.lead, "enabled, following");
    expect(near(before.tempo, 120.0, 1e-6), "a new session runs at Link's default 120 BPM");
    const auto after = link.lead({ 140.0, 2.0, 0.0, true, true, 8.0 });
    expect(near(after.tempo, 120.0, 1e-6) && after.lastLead.empty(), "FOLLOW: StruKture's tempo never reaches the session");
    sleepMs(100);
    const auto later = link.state();
    expect(later.beat > before.beat + 0.1, "the beat runs on with the clock");
    expect(later.phase >= 0.0 && later.phase < 4.0, "the phase stays inside the bar");
    link.configure({});
    expect(!link.state().enabled, "switched off");
}

void testLead() {
    AbletonLinkService link;
    link.configure({ true, true, true, 4.0 });
    auto st = link.lead({ 128.0, 2.5, 0.0, true, true, 8.0 });
    expect(near(st.tempo, 128.0, 1e-6), "LEAD sets the session tempo to the song's");
    expect(std::abs(phaseDiff(st.phase, 2.5, 4.0)) < 0.05, "LEAD puts the session on the playhead's beat in the bar");
    expect(st.playing, "start/stop sync shares play");
    expect(st.lastLead.find("tempo 128.00") != std::string::npos, "it says what it did");

    // 300 ms later the playhead is 0.64 beats on: the session is already there, nothing moves
    sleepMs(300);
    const double beatNow = 2.5 + 128.0 / 60.0 * 0.3;
    const auto again = link.lead({ 128.0, beatNow, 0.0, true, true, 8.0 });
    expect(std::abs(phaseDiff(again.phase, beatNow, 4.0)) * 60000.0 / 128.0 < 25.0, "the session keeps the song's beat");

    // the song jumps a beat and a half (a cue): the session follows
    const auto jumped = link.lead({ 128.0, beatNow + 1.5 + 128.0 / 60.0 * 0.001, 0.0, true, true, 8.0 });
    expect(std::abs(phaseDiff(jumped.phase, beatNow + 1.5, 4.0)) < 0.08, "a jump in the song moves the session's beat");
    expect(jumped.lastLead.find("beat moved") != std::string::npos, "and it says so");

    // paused: the tempo and the stop are shared, the beat is left alone
    const auto paused = link.lead({ 100.0, 0.0, 0.0, false, false, 8.0 });
    expect(near(paused.tempo, 100.0, 1e-6) && !paused.playing, "paused: tempo and stop shared");
    expect(paused.lastLead.find("beat moved") == std::string::npos, "paused: the beat is not forced");

    // a lead `ageMs` old is moved on by the tempo
    const auto aged = link.lead({ 120.0, 0.0, 250.0, true, true, 2.0 });
    expect(std::abs(phaseDiff(aged.phase, 0.5, 4.0)) < 0.06, "the beat it was given 250 ms ago is half a beat on at 120 BPM");
}

void testTwoPeers() {
    AbletonLinkService a, b;
    a.configure({ true, true, false, 4.0 });
    a.lead({ 133.0, 0.0, 0.0, true, true, 8.0 });
    b.configure({ true, false, false, 4.0 });
    int peers = 0;
    // each finds the other on its own: the one a moment after the other
    for (int i = 0; i < 60 && (peers == 0 || a.state().peers == 0); ++i) {
        sleepMs(100);
        peers = b.state().peers;
    }
    if (peers == 0) {
        std::printf("skip two peers in one process: none found in 6 s (no network interface up?)\n");
        return;
    }
    expect(a.state().peers >= 1 && peers >= 1, "two peers find each other");
    double tempo = 0;
    for (int i = 0; i < 30; ++i) {
        a.lead({ 133.0, 0.0, 0.0, true, false, 8.0 });
        tempo = b.state().tempo;
        if (near(tempo, 133.0, 0.01)) break;
        sleepMs(100);
    }
    expect(near(tempo, 133.0, 0.01), "the follower hears the leader's tempo");
    a.lead({ 141.0, 0.0, 0.0, true, false, 8.0 });
    for (int i = 0; i < 30 && !near(b.state().tempo, 141.0, 0.01); ++i) sleepMs(100);
    expect(near(b.state().tempo, 141.0, 0.01), "and its tempo changes");
    const auto sa = a.state(), sb = b.state();
    expect(std::abs(phaseDiff(sa.phase, sb.phase, 4.0)) < 0.1, "both are on the same beat of the bar");
}
} // namespace

int main() {
    if (!AbletonLinkService::builtWithLink()) {
        testWithoutLink();
    } else {
        std::printf("Ableton Link %s\n", AbletonLinkService::linkVersion().c_str());
        testFollowNeverWrites();
        testLead();
        testTwoPeers();
    }
    std::printf("%s\n", failures ? "FAILED" : "all passed");
    return failures ? 1 : 0;
}
