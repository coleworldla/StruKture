// backup/OutputGate.cpp - see the header. [0.43.0]

#include "backup/OutputGate.h"

#include <algorithm>
#include <iterator>

namespace strukture::backup {

using juce::var;

OutputGate::OutputGate(bool heldAtBoot) {
    for (auto& p : pathHeld) p.store(false, std::memory_order_relaxed);
    for (auto& c : counters) c.store(0, std::memory_order_relaxed);
    if (heldAtBoot) {
        // I1: BACKUP is on (or backup.json could not be read): nothing leaves this computer until the peer opens the gate
        on.store(true, std::memory_order_relaxed);
        isHeld.store(true, std::memory_order_relaxed);
        for (auto& p : pathHeld) p.store(true, std::memory_order_relaxed);
        heldSince.store(monoNow(), std::memory_order_relaxed);
    }
}

OutputGate::Counts OutputGate::counts() const noexcept {
    Counts c;
    c.osc = counters[index(OutPath::osc)].load(std::memory_order_relaxed);
    c.dmx = counters[index(OutPath::dmx)].load(std::memory_order_relaxed);
    c.timecode = counters[index(OutPath::timecode)].load(std::memory_order_relaxed);
    c.ltcBlocks = counters[index(OutPath::ltcNative)].load(std::memory_order_relaxed);
    c.refused = counters[kRefused].load(std::memory_order_relaxed);
    c.heldSinceMono = held() ? heldSince.load(std::memory_order_relaxed) : 0.0;
    return c;
}

void OutputGate::setBackupOn(bool wantOn, StandbyAudio audio) {
    const bool live = audio == StandbyAudio::live;
    if (! wantOn) {
        release(monoNow());
        bool changed = false;
        {
            std::lock_guard<std::mutex> g(transitionLock);
            if (on.exchange(false)) changed = true;
            if (audioLive.exchange(live) != live) changed = true;
            if (changed) gen.fetch_add(1);
        }
        if (changed) notify();
        return;
    }
    bool changed = false;
    {
        std::lock_guard<std::mutex> g(transitionLock);
        if (! on.exchange(true)) changed = true;
        if (audioLive.exchange(live) != live) changed = true;
        // the native LTC follows STANDBY AUDIO while held: LIVE (an A/B switch) keeps it sounding, SILENT renders it zeroed
        if (isHeld.load()) {
            const bool ltcHeld = ! live;
            if (pathHeld[index(OutPath::ltcNative)].exchange(ltcHeld) != ltcHeld) changed = true;
        }
        if (changed) gen.fetch_add(1);
    }
    if (changed) notify();
}

void OutputGate::hold(double nowMono, bool dmxTail) {
    {
        std::lock_guard<std::mutex> g(transitionLock);
        if (isHeld.load()) {
            // held already: only a tail that ends now (a fenced demotion during a handover's tail) changes anything
            if (dmxTail || ! tail.load()) return;
            pathHeld[index(OutPath::dmx)].store(true);
            tail.store(false);
            gen.fetch_add(1);
        } else {
            // the silence first, then the flag the listeners and the status read
            pathHeld[index(OutPath::osc)].store(true);
            pathHeld[index(OutPath::dmx)].store(! dmxTail);
            pathHeld[index(OutPath::timecode)].store(true);
            pathHeld[index(OutPath::ltcNative)].store(! audioLive.load());
            pathHeld[index(OutPath::roles)].store(true);
            tail.store(dmxTail);
            heldSince.store(nowMono);
            isHeld.store(true);
            gen.fetch_add(1);
        }
    }
    notify();
}

void OutputGate::release(double nowMono) {
    juce::ignoreUnused(nowMono);
    {
        std::lock_guard<std::mutex> g(transitionLock);
        if (! isHeld.load()) return;
        for (auto& c : counters) c.store(0);
        isHeld.store(false);
        tail.store(false);
        for (auto& p : pathHeld) p.store(false);
        heldSince.store(0.0);
        gen.fetch_add(1);
    }
    notify();
}

void OutputGate::endDmxTail() {
    {
        std::lock_guard<std::mutex> g(transitionLock);
        if (! tail.load()) return;
        pathHeld[index(OutPath::dmx)].store(true);
        tail.store(false);
        gen.fetch_add(1);
    }
    notify();
}

int OutputGate::addListener(Listener fn) {
    std::lock_guard<std::mutex> g(listenerLock);
    const int id = nextId++;
    listeners.emplace_back(id, std::move(fn));
    return id;
}

void OutputGate::removeListener(int id) {
    std::lock_guard<std::mutex> g(listenerLock);
    listeners.erase(std::remove_if(listeners.begin(), listeners.end(), [id](const auto& l) { return l.first == id; }), listeners.end());
}

void OutputGate::notify() {
    std::vector<Listener> copy;
    {
        std::lock_guard<std::mutex> g(listenerLock);
        copy.reserve(listeners.size());
        for (const auto& l : listeners) copy.push_back(l.second);
    }
    const bool h = held();
    const auto g = generation();
    for (const auto& fn : copy)
        if (fn) fn(h, g);
}

var OutputGate::toVar() const {
    auto* holdsObj = new juce::DynamicObject();
    holdsObj->setProperty("osc", holds(OutPath::osc));
    holdsObj->setProperty("dmx", holds(OutPath::dmx));
    holdsObj->setProperty("timecode", holds(OutPath::timecode));
    holdsObj->setProperty("ltcNative", holds(OutPath::ltcNative));
    holdsObj->setProperty("roles", holds(OutPath::roles));
    const auto c = counts();
    auto* countsObj = new juce::DynamicObject();
    countsObj->setProperty("osc", c.osc);
    countsObj->setProperty("dmx", c.dmx);
    countsObj->setProperty("timecode", c.timecode);
    countsObj->setProperty("ltcBlocks", c.ltcBlocks);
    countsObj->setProperty("refused", c.refused);
    countsObj->setProperty("heldSinceMono", c.heldSinceMono);
    auto* o = new juce::DynamicObject();
    o->setProperty("on", backupOn());
    o->setProperty("held", held());
    o->setProperty("holds", var(holdsObj));
    o->setProperty("counts", var(countsObj));
    o->setProperty("tail", inDmxTail());
    o->setProperty("standbyAudio", standbyAudioLive() ? "live" : "silent");
    o->setProperty("generation", generation());
    return var(o);
}

var OutputGate::pageHolds() const {
    const bool h = held();
    auto* o = new juce::DynamicObject();
    o->setProperty("osc", holds(OutPath::osc));
    o->setProperty("dmx", holds(OutPath::dmx));
    o->setProperty("midi", h);
    o->setProperty("audio", h && ! standbyAudioLive());
    return var(o);
}

// ---- DmxRecent ------------------------------------------------------------------------------------------------------

void DmxRecent::note(const juce::String& host, int port, int universe, double nowMono) {
    std::lock_guard<std::mutex> g(lock);
    targets[std::make_tuple(host, port, universe)] = nowMono;
    // a long show rotates DHCP addresses and universes: anything a minute old goes
    if (targets.size() > 256)
        for (auto it = targets.begin(); it != targets.end();)
            it = nowMono - it->second > 60.0 ? targets.erase(it) : std::next(it);
}

std::vector<std::tuple<juce::String, int, int>> DmxRecent::take(double nowMono, double windowMs) {
    std::lock_guard<std::mutex> g(lock);
    std::vector<std::tuple<juce::String, int, int>> out;
    for (const auto& t : targets)
        if (nowMono - t.second <= windowMs / 1000.0) out.push_back(t.first);
    targets.clear();
    return out;
}

std::vector<juce::String> DmxRecent::hosts(double nowMono, double windowMs) const {
    std::lock_guard<std::mutex> g(lock);
    std::vector<juce::String> out;
    for (const auto& t : targets) {
        if (nowMono - t.second > windowMs / 1000.0) continue;
        const auto& host = std::get<0>(t.first);
        if (std::find(out.begin(), out.end(), host) == out.end()) out.push_back(host);
    }
    return out;
}

bool DmxRecent::any(double nowMono, double windowMs) const {
    std::lock_guard<std::mutex> g(lock);
    for (const auto& t : targets)
        if (nowMono - t.second <= windowMs / 1000.0) return true;
    return false;
}

} // namespace strukture::backup
