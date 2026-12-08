// backup/BackupInbox.cpp - see the header. [0.43.0]

#include "backup/BackupInbox.h"

#include <algorithm>

namespace strukture::backup {

using juce::Array;
using juce::DynamicObject;
using juce::String;
using juce::var;

namespace {
    String kindOf(const var& m) { return m.getProperty("kind", var()).toString(); }
}

BackupInbox::BackupInbox() : BackupInbox(Options {}) {}
BackupInbox::BackupInbox(Options options) : opts(options) {}

bool BackupInbox::latestWins(const String& kind) {
    return kind == "tp" || kind == "live" || kind == "watch" || kind == "beat";
}

bool BackupInbox::urgent(const String& kind) {
    return kind == "role" || kind == "holds" || kind == "handover";
}

void BackupInbox::post(var message, juce::int64 wallMs) {
    auto* o = message.getDynamicObject();
    if (o == nullptr) return;
    const auto kind = kindOf(message);
    if (kind.isEmpty()) return;
    std::lock_guard<std::mutex> g(lock);
    o->setProperty("seq", ++seq);
    o->setProperty("atWallMs", wallMs);
    if (latestWins(kind)) {
        // the newest of its kind replaces the one still waiting, and the ring keeps only the newest
        waiting.erase(std::remove_if(waiting.begin(), waiting.end(), [&](const var& m) { return kindOf(m) == kind; }), waiting.end());
        ring.erase(std::remove_if(ring.begin(), ring.end(), [&](const var& m) { return kindOf(m) == kind; }), ring.end());
    }
    waiting.push_back(message);
    ring.push_back(message);
    if (urgent(kind)) urgentWaiting = true;
    while (static_cast<int>(waiting.size()) > opts.pendingCap) waiting.erase(waiting.begin());   // the poll fills what is cut
    while (static_cast<int>(ring.size()) > opts.ringCap) { ring.pop_front(); ++droppedCount; }
}

double BackupInbox::msUntilDue(double nowMs) const {
    std::lock_guard<std::mutex> g(lock);
    if (waiting.empty()) return -1.0;
    if (inFlightId != 0) {
        const double left = inFlightSinceMs + opts.inFlightTimeoutMs - nowMs;
        if (left > 0.0) return left;              // its completion flushes again; this is only the [X18] backstop
    }
    if (urgentWaiting) return 0.0;
    return juce::jmax(0.0, lastFlushMs + opts.minGapMs - nowMs);
}

String BackupInbox::take(double nowMs, double monoSec, int& evaluationId) {
    Array<var> messages;
    {
        std::lock_guard<std::mutex> g(lock);
        evaluationId = 0;
        if (waiting.empty()) return {};
        if (inFlightId != 0 && nowMs - inFlightSinceMs < opts.inFlightTimeoutMs) return {};
        if (! urgentWaiting && nowMs - lastFlushMs < opts.minGapMs) return {};
        for (auto& m : waiting) messages.add(m);
        waiting.clear();
        urgentWaiting = false;
        lastFlushMs = nowMs;
        inFlightSinceMs = nowMs;
        inFlightId = nextEvaluationId++;
        if (nextEvaluationId <= 0) nextEvaluationId = 1;
        evaluationId = inFlightId;
    }
    return script(monoSec, messages);
}

void BackupInbox::evaluated(int evaluationId) {
    std::lock_guard<std::mutex> g(lock);
    if (evaluationId != 0 && evaluationId == inFlightId) inFlightId = 0;
}

Array<var> BackupInbox::since(juce::int64 after) const {
    std::lock_guard<std::mutex> g(lock);
    Array<var> out;
    for (const auto& m : ring)
        if (static_cast<juce::int64>(m.getProperty("seq", 0)) > after) out.add(m);
    return out;
}

juce::int64 BackupInbox::lastSeq() const { std::lock_guard<std::mutex> g(lock); return seq; }
juce::int64 BackupInbox::dropped() const { std::lock_guard<std::mutex> g(lock); return droppedCount; }

void BackupInbox::clear() {
    std::lock_guard<std::mutex> g(lock);
    waiting.clear();
    ring.clear();
    urgentWaiting = false;
}

var BackupInbox::holdsMessage(const OutputGate& gate) {
    const auto seq = gate.generation();           // [35] before the holds: never a newer seq on older holds
    auto holds = gate.pageHolds();
    if (auto* o = holds.getDynamicObject()) {
        // kind first, as every inbox message has it
        auto* m = new DynamicObject();
        m->setProperty("kind", "holds");
        for (const auto& p : o->getProperties()) m->setProperty(p.name, p.value);
        m->setProperty("holdsSeq", seq);
        return var(m);
    }
    return {};
}

void BackupInbox::addBeatHolds(var& beat, const OutputGate& gate) {
    auto* o = beat.getDynamicObject();
    if (o == nullptr) return;
    const auto seq = gate.generation();
    o->setProperty("holds", gate.pageHolds());
    o->setProperty("holdsSeq", seq);
    o->setProperty("standbyAudio", gate.standbyAudioLive() ? "live" : "silent");
}

var BackupInbox::roleMessage(Role role, juce::int64 epoch, const String& cause, const String& peerDesignation,
                             const String& peerHost, double atMono, bool forced, const String& fireFloorSong, double fireFloorSec) {
    auto* m = new DynamicObject();
    m->setProperty("kind", "role");
    m->setProperty("role", toString(role));
    m->setProperty("epoch", epoch);
    m->setProperty("cause", cause);
    m->setProperty("peerDesignation", peerDesignation);
    m->setProperty("peerHost", peerHost);
    m->setProperty("atMono", atMono);
    m->setProperty("forced", forced);
    if (fireFloorSong.isNotEmpty()) {
        auto* f = new DynamicObject();
        f->setProperty("songId", fireFloorSong);
        f->setProperty("sec", fireFloorSec);
        m->setProperty("fireFloor", var(f));
    }
    return var(m);
}

String BackupInbox::script(double monoSec, const Array<var>& messages) {
    auto* payload = new DynamicObject();
    payload->setProperty("monoSec", monoSec);
    payload->setProperty("msgs", messages);
    const auto json = juce::JSON::toString(var(payload), true);
    return "window.__STRUKTURE_BACKUP_IN__&&window.__STRUKTURE_BACKUP_IN__(" + json + ")";
}

} // namespace strukture::backup
