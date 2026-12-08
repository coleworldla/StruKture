// InboundOscBatch.h — coalesces inbound OSC into one strukture_osc event per tick.
//
// External analyzers (AudioSlice, a TouchDesigner patch, anything that speaks
// OSC) can push a few thousand messages a second at a receiver. Forwarding
// each one to the WebView as its own event would cost a JSON round trip per
// message on the message thread, so the receiver's messages are collected here
// and flushed to JavaScript as one batch at up to `hz` per second:
//
//   { t: <host ms>, dropped: <int>, msgs: [{ src, address, args, t }, ...] }
//
// `t` on the batch and on every message is juce::Time::getMillisecondCounterHiRes,
// so the page can recover the spacing of hits inside a batch without trusting
// its own event-loop timing. Everything runs on the JUCE message thread
// (OscRouter delivers with MessageLoopCallback), so no locking is needed.
//
// The class knows nothing about the OSC vocabulary being forwarded: it is the
// same feed whatever is on the other end, and nothing here depends on any
// particular external product.

#pragma once

#include <juce_events/juce_events.h>

#include "OscRouter.h"

#include <functional>
#include <utility>
#include <vector>

namespace strukture {

class InboundOscBatch : private juce::Timer {
public:
    using Emitter = std::function<void(const juce::var&)>;

    explicit InboundOscBatch(Emitter emitterIn, int hzIn = 60, int capIn = 4096)
        : emitter(std::move(emitterIn)), hz(hzIn), cap(capIn) {
        pending.reserve(256);
    }

    ~InboundOscBatch() override { stopTimer(); }

    // Message thread. Queues one message; the flush timer starts on the first
    // message after an idle stretch so an idle app pays nothing.
    void push(const OscRouter::InboundMessage& m) {
        if (static_cast<int>(pending.size()) >= cap) { ++dropped; return; }
        pending.push_back({ m.sourceLabel, m.address, m.args, juce::Time::getMillisecondCounterHiRes(),
                            m.remoteHost.isNotEmpty() ? m.remoteHost + ":" + juce::String(m.remotePort) : juce::String() });
        if (! isTimerRunning() && hz > 0) startTimerHz(hz);
    }

    // Emits the pending batch now (also what the timer calls). Returns the
    // number of messages emitted so tests can assert without a message loop.
    int flushNow() {
        if (pending.empty()) return 0;
        juce::Array<juce::var> msgs;
        msgs.ensureStorageAllocated(static_cast<int>(pending.size()));
        for (const auto& p : pending) {
            auto* o = new juce::DynamicObject();
            o->setProperty("src",     juce::var(p.src));
            o->setProperty("address", juce::var(p.address));
            o->setProperty("args",    juce::var(p.args));
            o->setProperty("t",       juce::var(p.t));
            o->setProperty("from",    juce::var(p.from));      // the sender's ip:port (0.17.38)
            msgs.add(juce::var(o));
        }
        const int count = static_cast<int>(pending.size());
        auto* batch = new juce::DynamicObject();
        batch->setProperty("t",       juce::var(juce::Time::getMillisecondCounterHiRes()));
        batch->setProperty("dropped", juce::var(dropped));
        batch->setProperty("msgs",    juce::var(msgs));
        pending.clear();
        dropped = 0;
        idleTicks = 0;
        if (emitter) emitter(juce::var(batch));
        return count;
    }

    int pendingCount() const { return static_cast<int>(pending.size()); }
    int droppedCount() const { return dropped; }

private:
    struct Pending {
        juce::String           src;
        juce::String           address;
        juce::Array<juce::var> args;
        double                 t = 0.0;
        juce::String           from;
    };

    void timerCallback() override {
        if (flushNow() == 0 && ++idleTicks > hz) stopTimer();   // a second of silence: sleep
    }

    Emitter              emitter;
    int                  hz = 60;
    int                  cap = 4096;
    int                  dropped = 0;
    int                  idleTicks = 0;
    std::vector<Pending> pending;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(InboundOscBatch)
};

} // namespace strukture
