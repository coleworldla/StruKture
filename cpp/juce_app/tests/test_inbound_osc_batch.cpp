// test_inbound_osc_batch.cpp — the strukture_osc batch contract (docs/OSC.md Phase 4).
//
// Builds the batch with hz = 0 so no juce::Timer ever arms: flushNow() is the
// whole surface under test, exactly what the message-thread timer calls.

#include "InboundOscBatch.h"

#ifdef __APPLE__
 #include <objc/message.h>
 #include <objc/runtime.h>
#endif

#include <iostream>
#include <vector>

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}

strukture::OscRouter::InboundMessage msg(const char* address, juce::Array<juce::var> args) {
    strukture::OscRouter::InboundMessage m;
    m.sourceLabel = "127.0.0.1:9722";
    m.address = address;
    m.args = std::move(args);
    return m;
}
}

int main() {
    std::vector<juce::var> emitted;
    auto emitter = [&emitted](const juce::var& v) { emitted.push_back(v); };

    // 1. an empty flush emits nothing
    {
        strukture::InboundOscBatch batch(emitter, /*hz*/ 0);
        check(batch.flushNow() == 0, "empty flush returns 0");
        check(emitted.empty(), "empty flush emits nothing");
    }

    // 2. three messages -> one batch, order / addresses / args / timestamps kept
    {
        strukture::InboundOscBatch batch(emitter, 0);
        batch.push(msg("/audioslice/kick/onset", { juce::var(0.8) }));
        batch.push(msg("/audioslice/beat",       { juce::var(1) }));
        batch.push(msg("/audioslice/vocals/pitch", { juce::var(0.25), juce::var(juce::String("x")) }));
        check(batch.pendingCount() == 3, "three pending");
        check(batch.flushNow() == 3, "flush returns 3");
        check(batch.pendingCount() == 0, "pending cleared");
        check(emitted.size() == 1, "one event for three messages");
        auto* obj = emitted.back().getDynamicObject();
        check(obj != nullptr, "batch is an object");
        if (obj) {
            check(static_cast<int>(obj->getProperty("dropped")) == 0, "nothing dropped");
            check(static_cast<double>(obj->getProperty("t")) > 0.0, "batch has a host timestamp");
            auto* msgs = obj->getProperty("msgs").getArray();
            check(msgs != nullptr && msgs->size() == 3, "msgs has three entries");
            if (msgs && msgs->size() == 3) {
                auto* m0 = (*msgs)[0].getDynamicObject();
                auto* m2 = (*msgs)[2].getDynamicObject();
                check(m0 && m0->getProperty("address").toString() == "/audioslice/kick/onset", "first address kept");
                check(m0 && m0->getProperty("src").toString() == "127.0.0.1:9722", "source label kept");
                auto* a0 = m0 ? m0->getProperty("args").getArray() : nullptr;
                check(a0 && a0->size() == 1 && static_cast<double>((*a0)[0]) == 0.8, "float arg kept");
                auto* a2 = m2 ? m2->getProperty("args").getArray() : nullptr;
                check(a2 && a2->size() == 2 && (*a2)[1].toString() == "x", "string arg kept");
                const double t0 = m0 ? static_cast<double>(m0->getProperty("t")) : 0.0;
                const double t2 = m2 ? static_cast<double>(m2->getProperty("t")) : 0.0;
                check(t0 > 0.0 && t2 >= t0, "per-message timestamps are monotonic");
            }
        }
    }

    // 3. the cap drops the excess and reports it once
    {
        emitted.clear();
        strukture::InboundOscBatch batch(emitter, 0, /*cap*/ 2);
        for (int i = 0; i < 5; ++i) batch.push(msg("/x", { juce::var(i) }));
        check(batch.pendingCount() == 2, "cap holds two");
        check(batch.droppedCount() == 3, "three dropped");
        check(batch.flushNow() == 2, "flush emits the two kept");
        auto* obj = emitted.back().getDynamicObject();
        check(obj && static_cast<int>(obj->getProperty("dropped")) == 3, "batch reports the drops");
        check(batch.droppedCount() == 0, "drop counter resets after a flush");
        batch.push(msg("/y", {}));
        check(batch.flushNow() == 1, "accepts again after the flush");
        obj = emitted.back().getDynamicObject();
        check(obj && static_cast<int>(obj->getProperty("dropped")) == 0, "no stale drop count");
    }

    // 5. hosts that need no DNS (everything else resolves off the message thread)
    {
        using strukture::OscRouter;
        check(OscRouter::isNumericHost("127.0.0.1"), "loopback is numeric");
        check(OscRouter::isNumericHost(" 192.168.1.50 "), "a padded dotted quad is numeric");
        check(OscRouter::isNumericHost("::1"), "an IPv6 literal is numeric");
        check(OscRouter::isNumericHost("fe80::1%12"), "an IPv6 literal with a zone is numeric");
        check(! OscRouter::isNumericHost("192.168.1"), "an address typed halfway is not");
        check(! OscRouter::isNumericHost("192.168.1."), "a trailing dot is not");
        check(! OscRouter::isNumericHost("192.168.1.256"), "an octet over 255 is not");
        check(! OscRouter::isNumericHost("lightact-pc"), "a hostname is not");
        check(! OscRouter::isNumericHost(""), "empty is not");
    }

    // 6. OSC true / false type tags and explicitly typed numbers (JUCE's OSCSender has neither)
    {
        using strukture::OscRouter;
        const auto play = OscRouter::encodeMessage("/notch/transport/play", { juce::var(true) });
        const auto* p = static_cast<const char*>(play.getData());
        check(play.getSize() == 28, "'/notch/transport/play' (21 + pad) + ',T' (4) = 28 bytes");
        check(std::string(p, 21) == "/notch/transport/play" && p[21] == 0 && p[23] == 0, "address null-terminated and padded to 4");
        check(p[24] == ',' && p[25] == 'T' && p[26] == 0 && p[27] == 0, "type tag string ',T' padded, no data bytes");
        check(OscRouter::hasBoolArg({ juce::var(true) }) && ! OscRouter::hasBoolArg({ juce::var(1) }), "hasBoolArg sees only booleans");

        juce::DynamicObject::Ptr f = new juce::DynamicObject(); f->setProperty("f", 12);
        const auto mixed = OscRouter::encodeMessage("/x", { juce::var(1), juce::var(2.5), juce::var("ab"), juce::var(false), juce::var(f.get()) });
        const auto* m = static_cast<const unsigned char*>(mixed.getData());
        check(mixed.getSize() == 4 + 8 + 4 + 4 + 4 + 4, "'/x' + ',ifsFf' + int + float + 'ab' + float = 28 bytes");
        check(std::string(reinterpret_cast<const char*>(m + 4), 6) == ",ifsFf", "tags i f s F f");
        check(m[12] == 0 && m[13] == 0 && m[14] == 0 && m[15] == 1, "int32 big-endian");
        check(m[16] == 0x40 && m[17] == 0x20 && m[18] == 0 && m[19] == 0, "float32 2.5 big-endian");
        check(m[20] == 'a' && m[21] == 'b' && m[22] == 0 && m[23] == 0, "string padded");
        check(m[24] == 0x41 && m[25] == 0x40, "{ f: 12 } is a float (12.0f = 0x41400000), not an int");
        check(OscRouter::toOscArgument(juce::var(f.get())).isFloat32(), "{ f: 12 } is a float on the OSCSender path too");

        // a route at exactly 0 / 1: the page sends { f: v }, which arrives here as an integer var inside the
        // object (JSON has one number type) and must still leave as a float32 - LightAct's float links drop an int32
        for (const int whole : { 0, 1 }) {
            juce::DynamicObject::Ptr fv = new juce::DynamicObject(); fv->setProperty("f", whole);
            const auto pkt = OscRouter::encodeMessage("/la/card/opacity", { juce::var(fv.get()) });
            const auto* b = static_cast<const unsigned char*>(pkt.getData());
            check(pkt.getSize() == 20 + 4 + 4, "'/la/card/opacity' (16 + pad = 20) + ',f' + float32");
            check(b[20] == ',' && b[21] == 'f' && b[22] == 0, "a route value of exactly 0 / 1 carries the type tag 'f'");
            check(whole == 0 ? (b[24] == 0 && b[25] == 0 && b[26] == 0 && b[27] == 0) : (b[24] == 0x3f && b[25] == 0x80 && b[26] == 0 && b[27] == 0), "0.0f / 1.0f big-endian");
            check(OscRouter::toOscArgument(juce::var(fv.get())).isFloat32(), "... and on the OSCSender path");

            juce::DynamicObject::Ptr iv = new juce::DynamicObject(); iv->setProperty("i", whole);
            const auto ipkt = OscRouter::encodeMessage("/la/card/opacity", { juce::var(iv.get()) });
            const auto* ib = static_cast<const unsigned char*>(ipkt.getData());
            check(ib[20] == ',' && ib[21] == 'i' && ib[27] == whole, "an INT route ({ i: v }) carries the type tag 'i'");
            check(OscRouter::toOscArgument(juce::var(iv.get())).isInt32(), "... and on the OSCSender path");
        }
    }

    // 7. decoding raw datagrams (our receivers read the socket themselves so the sender is known)
    {
        using strukture::OscRouter;
        std::vector<OscRouter::InboundMessage> out;
        const auto one = OscRouter::encodeMessage("/la/test", { juce::var(7), juce::var("hello"), juce::var(2.5), juce::var(true) });
        check(OscRouter::decodePacket(one.getData(), one.getSize(), out, "incoming:9010", "192.168.2.100", 53000), "a message decodes");
        check(out.size() == 1 && out[0].address == "/la/test" && out[0].sourceLabel == "incoming:9010", "address and label kept");
        check(out.size() == 1 && out[0].remoteHost == "192.168.2.100" && out[0].remotePort == 53000, "the sender is stamped on the message");
        check(out.size() == 1 && out[0].args.size() == 4 && static_cast<int>(out[0].args[0]) == 7 && out[0].args[1].toString() == "hello"
              && static_cast<double>(out[0].args[2]) == 2.5 && static_cast<bool>(out[0].args[3]), "int, string, float and true come back");

        // a 23-character address: the null lands exactly on the 4-byte boundary (the case a sloppy sender over-pads)
        out.clear();
        const auto edge = OscRouter::encodeMessage("/la/layer/opacity_intro", { juce::var(0.25) });
        check(OscRouter::decodePacket(edge.getData(), edge.getSize(), out) && out.size() == 1 && static_cast<double>(out[0].args[0]) == 0.25, "boundary-aligned address decodes");
        std::vector<char> overPadded(static_cast<const char*>(edge.getData()), static_cast<const char*>(edge.getData()) + 24);
        overPadded.insert(overPadded.end(), 4, '\0');                // four extra nulls before the type tags
        overPadded.insert(overPadded.end(), static_cast<const char*>(edge.getData()) + 24, static_cast<const char*>(edge.getData()) + edge.getSize());
        out.clear();
        check(! OscRouter::decodePacket(overPadded.data(), overPadded.size(), out) && out.empty(), "an over-padded packet is refused, nothing added");
        check(! OscRouter::decodePacket("nope", 4, out), "a packet that is neither a message nor a bundle is refused");

        // a bundle: "#bundle\0" + time tag + (size + message) x 2
        const auto a = OscRouter::encodeMessage("/a", { juce::var(1) });
        const auto b = OscRouter::encodeMessage("/b", { juce::var("x") });
        juce::MemoryOutputStream bundle;
        bundle.write("#bundle", 8);
        bundle.writeInt64BigEndian(1);
        bundle.writeIntBigEndian(static_cast<int>(a.getSize())); bundle.write(a.getData(), a.getSize());
        bundle.writeIntBigEndian(static_cast<int>(b.getSize())); bundle.write(b.getData(), b.getSize());
        out.clear();
        check(OscRouter::decodePacket(bundle.getData(), bundle.getDataSize(), out, "l", "10.0.0.9", 7) && out.size() == 2
              && out[0].address == "/a" && out[1].address == "/b" && out[1].remoteHost == "10.0.0.9", "a bundle yields its messages, each stamped with the sender");

        // the batch carries the sender as from
        std::vector<juce::var> emitted;
        strukture::InboundOscBatch batch([&](const juce::var& v) { emitted.push_back(v); }, 0, 16);
        OscRouter::InboundMessage m; m.sourceLabel = "incoming:9010"; m.address = "/x"; m.remoteHost = "192.168.2.100"; m.remotePort = 53000;
        batch.push(m);
        batch.flushNow();
        auto* obj = emitted.empty() ? nullptr : emitted[0].getDynamicObject();
        auto* msgs = obj ? obj->getProperty("msgs").getArray() : nullptr;
        auto* m0 = msgs && msgs->size() == 1 ? (*msgs)[0].getDynamicObject() : nullptr;
        check(m0 && m0->getProperty("from").toString() == "192.168.2.100:53000", "the batch reports from = ip:port");
    }

    // 8. a real receiver: datagrams from a socket reach the inbound callback with the sender's address
    {
        using strukture::OscRouter;
       #if JUCE_MAC
        // JUCE's loop on a Mac is [NSApp run], which returns at once in a console program that has no NSApplication
        reinterpret_cast<id (*)(Class, SEL)>(objc_msgSend)(objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
       #endif
        juce::MessageManager::getInstance();                        // callAsync needs a queue; this thread is the message thread
        OscRouter router;
        std::vector<OscRouter::InboundMessage> got;
        router.setInboundCallback([&](const OscRouter::InboundMessage& m) { got.push_back(m); });
        int port = 0;
        juce::String err;
        for (int p = 47811; p < 47831 && port == 0; ++p) if (router.openReceiver(p, "incoming:" + juce::String(p), &err)) port = p;
        check(port != 0, "a receiver opens on a free port");
        if (port != 0) {
            juce::DatagramSocket sender(false);
            const auto pkt = OscRouter::encodeMessage("/la/layer/opacity_strata", { juce::var(0.5) });
            const auto pkt2 = OscRouter::encodeMessage("/la/test", { juce::var(7), juce::var("hello") });
            check(sender.write("127.0.0.1", port, pkt.getData(), static_cast<int>(pkt.getSize())) == static_cast<int>(pkt.getSize()), "datagram 1 sent");
            check(sender.write("127.0.0.1", port, pkt2.getData(), static_cast<int>(pkt2.getSize())) == static_cast<int>(pkt2.getSize()), "datagram 2 sent");
            // pump the message queue (callAsync deliveries) until both arrive or two seconds pass —
            // runDispatchLoopUntil needs JUCE_MODAL_LOOPS_PERMITTED, so a timer stops the plain loop
            struct StopWhen : juce::Timer {
                std::function<bool()> done; int ticks = 0;
                void timerCallback() override { if (done() || ++ticks > 40) { stopTimer(); juce::MessageManager::getInstance()->stopDispatchLoop(); } }
            } pump;
            pump.done = [&] { return got.size() >= 2; };
            pump.startTimer(50);
            juce::MessageManager::getInstance()->runDispatchLoop();
            check(got.size() == 2, "both datagrams reached the inbound callback");
            check(got.size() >= 1 && got[0].address == "/la/layer/opacity_strata" && got[0].remoteHost == "127.0.0.1" && got[0].remotePort > 0, "the sender's address and port are on the message");
            check(got.size() >= 1 && got[0].sourceLabel == "incoming:" + juce::String(port), "the receiver label is on the message");
            check(router.closeReceiver(port), "the receiver closes");
            check(! router.closeReceiver(port), "closing twice is a no-op");
        }
    }

    // 9. the SHOTZ BRIDGE's delivery path [0.51.0]: deliverInbound reaches the inbound callback and is never a BACKUP witness
    //    (only a receiver's datagram is, through noteInbound) - whatever host the message names
    {
        using strukture::OscRouter;
        OscRouter router;
        std::vector<OscRouter::InboundMessage> got;
        router.setInboundCallback([&](const OscRouter::InboundMessage& m) { got.push_back(m); });
        OscRouter::InboundMessage m;
        m.sourceLabel = "shotz-bridge";
        m.address = "/shotz/status/cut";
        m.args = { juce::var(3), juce::var(412), juce::var("12"), juce::var(63.25), juce::var(4242) };
        m.remoteHost = "192.168.1.20";
        m.remotePort = 51544;
        router.deliverInbound(m);
        check(got.size() == 1 && got[0].sourceLabel == "shotz-bridge" && got[0].address == "/shotz/status/cut" && got[0].args.size() == 5,
              "a SHOTZ BRIDGE entry reaches the inbound callback as it is");
        check(router.inboundSeen().empty(), "deliverInbound leaves inboundSeen() empty: the SHOTZ BRIDGE is never a BACKUP witness");
        juce::MessageManager::deleteInstance();
    }

    if (failures == 0) std::cout << "inbound_osc_batch: ok\n";
    return failures == 0 ? 0 : 1;
}
