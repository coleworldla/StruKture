// test_osc_bundle.cpp — OSC bundles for TIME destinations (0.31.0, docs/OSC.md "Timing in the live stream").
//
// The page sends each send tick to a TIME destination as messages sharing a "bundle" number: /strukture/time first, then
// the route values. OscRouter::sendBatch turns such a run into ONE OSC bundle (sendBundle / encodeBundles), split into
// parts that each start with the stamp again when it would not fit one datagram. Checked by decoding what is written
// (decodePacket, the receive side's strict decoder) and by real datagrams over 127.0.0.1.

#include "OscRouter.h"

#include <juce_core/juce_core.h>

#include <iostream>
#include <vector>

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}

juce::var typed(const char* tag, double v) {
    auto* o = new juce::DynamicObject();
    o->setProperty(tag, v);
    return juce::var(o);
}

juce::Array<juce::var> stamp(double t, int tick) {
    return { typed("f", t), typed("f", t * 2), typed("f", t / 2), typed("i", 1), typed("i", tick), typed("f", t - 0.05) };
}

std::vector<strukture::OscRouter::InboundMessage> decode(const juce::MemoryBlock& b) {
    std::vector<strukture::OscRouter::InboundMessage> out;
    check(strukture::OscRouter::decodePacket(b.getData(), b.getSize(), out), "a written bundle decodes");
    return out;
}

juce::var packet(int port, const char* address, juce::Array<juce::var> args, int bundle) {
    auto* o = new juce::DynamicObject();
    o->setProperty("host", "127.0.0.1");
    o->setProperty("port", port);
    o->setProperty("address", address);
    o->setProperty("args", juce::var(args));
    if (bundle >= 0) o->setProperty("bundle", bundle);
    return juce::var(o);
}
}

int main() {
    using strukture::OscRouter;

    // 1. one bundle: the stamp first, the routes after it, every argument typed as sent
    {
        std::vector<juce::MemoryBlock> elements = {
            OscRouter::encodeMessage("/strukture/time", stamp(12.5, 7)),
            OscRouter::encodeMessage("/strukture/TD/all/an_bass", { typed("f", 0.25) }),
            OscRouter::encodeMessage("/strukture/TD/all/phase_bar", { typed("i", 1) }),
        };
        const auto parts = OscRouter::encodeBundles(elements);
        check(parts.size() == 1, "three small messages are one bundle");
        const char* head = static_cast<const char*>(parts[0].getData());
        check(juce::String(head, 7) == "#bundle" && head[7] == 0, "the bundle starts with #bundle");
        const auto msgs = decode(parts[0]);
        check(msgs.size() == 3, "the bundle holds the three messages");
        if (msgs.size() == 3) {
            check(msgs[0].address == "/strukture/time", "the stamp is first");
            check(msgs[0].args.size() == 6, "the stamp has t, beat, bar, playing, tick, heard");
            check(std::abs((double) msgs[0].args[0] - 12.5) < 1e-6, "t");
            check((int) msgs[0].args[3] == 1 && msgs[0].args[3].isInt(), "playing is an int");
            check((int) msgs[0].args[4] == 7 && msgs[0].args[4].isInt(), "tick is an int");
            check(msgs[1].address == "/strukture/TD/all/an_bass" && std::abs((double) msgs[1].args[0] - 0.25) < 1e-6, "a float route");
            check(msgs[2].args[0].isInt() && (int) msgs[2].args[0] == 1, "an INT route stays an int");
        }
    }

    // [0.64.0] a destination may be a broadcast address: bundles (and messages with a T / F) go out on a socket of their own,
    // which the system refuses to broadcast from until it is asked to
    {
        OscRouter router;
        juce::String error;
        check(router.sendBundle("255.255.255.255", 9, { { "/strukture/time", stamp(1.0, 1) } }, &error) == 1 && error.isEmpty(), "a bundle goes out to a broadcast address");
        check(router.send("255.255.255.255", 9, "/strukture/on", { juce::var(true) }, &error), "and so does a message with a true");
    }

    // 2. too big for one datagram: parts, each starting with the stamp, every route once and in order
    {
        std::vector<juce::MemoryBlock> elements = { OscRouter::encodeMessage("/strukture/time", stamp(3.0, 1)) };
        for (int i = 0; i < 40; ++i) elements.push_back(OscRouter::encodeMessage("/strukture/TD/route_" + juce::String(i), { typed("f", i / 40.0) }));
        const auto parts = OscRouter::encodeBundles(elements, 256);
        check(parts.size() > 1, "forty routes in 256-byte bundles are several parts");
        std::vector<juce::String> routes;
        for (const auto& p : parts) {
            check(p.getSize() <= 256, "a part stays inside the limit");
            const auto msgs = decode(p);
            check(! msgs.empty() && msgs[0].address == "/strukture/time", "every part starts with the stamp");
            for (size_t k = 1; k < msgs.size(); ++k) routes.push_back(msgs[k].address);
        }
        check(routes.size() == 40, "every route is in exactly one part");
        bool ordered = routes.size() == 40;
        for (int i = 0; ordered && i < 40; ++i) ordered = routes[(size_t) i] == "/strukture/TD/route_" + juce::String(i);
        check(ordered, "in the order they were given");
    }

    // 3. true / false inside a bundle (the raw encoder carries them)
    {
        const auto parts = OscRouter::encodeBundles({ OscRouter::encodeMessage("/strukture/time", stamp(1.0, 2)), OscRouter::encodeMessage("/flag", { juce::var(true) }) });
        const auto msgs = decode(parts[0]);
        check(msgs.size() == 2 && msgs[1].address == "/flag", "a T-tagged message rides in a bundle");
    }

    // 4. sendBatch over 127.0.0.1: a run with one bundle number is one datagram; messages without one are one each
    {
        juce::DatagramSocket rx;
        check(rx.bindToPort(0, "127.0.0.1"), "a local receiver binds");
        const int port = rx.getBoundPort();
        OscRouter router;
        juce::Array<juce::var> batch;
        batch.add(packet(port, "/strukture/time", stamp(4.0, 9), 5));
        batch.add(packet(port, "/strukture/TD/an_bass", { typed("f", 0.5) }, 5));
        batch.add(packet(port, "/strukture/TD/phase_bar", { typed("f", 0.75) }, 5));
        batch.add(packet(port, "/plain", { typed("f", 1.0) }, -1));
        juce::String err;
        const int sent = router.sendBatch(batch, &err);
        check(sent == 4, "sendBatch counts the four messages");
        std::vector<std::vector<OscRouter::InboundMessage>> datagrams;
        for (int i = 0; i < 4; ++i) {
            if (rx.waitUntilReady(true, 500) != 1) break;
            char buf[2048];
            const int n = rx.read(buf, sizeof(buf), false);
            if (n <= 0) break;
            std::vector<OscRouter::InboundMessage> msgs;
            check(OscRouter::decodePacket(buf, (size_t) n, msgs), "a received datagram decodes");
            datagrams.push_back(msgs);
        }
        check(datagrams.size() == 2, "two datagrams: the bundle and the plain message");
        if (datagrams.size() == 2) {
            check(datagrams[0].size() == 3 && datagrams[0][0].address == "/strukture/time", "the first is the bundle, stamp first");
            check(datagrams[1].size() == 1 && datagrams[1][0].address == "/plain", "the second is the plain message");
        }
    }

    if (failures == 0) std::cout << "test_osc_bundle: all passed\n";
    return failures == 0 ? 0 : 1;
}
