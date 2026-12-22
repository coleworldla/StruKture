#include "timecode/TimecodeEngineManager.h"
#include "timecode/MtcTimecodeService.h"
#include "timecode/TimecodeProtocols.h"
#include "timecode/LtcDecoder.h"
#include "timecode/LtcRenderer.h"
#include "timecode/NativeLtcOutput.h"
#include "timecode/ProDjLinkService.h"
#include "KillWatch.h"

#include <juce_core/juce_core.h>

#include <atomic>
#include <cmath>
#include <cstring>
#include <functional>
#include <iostream>
#include <vector>

using namespace juce;
using namespace strukture;
using namespace strukture::timecode;

namespace {
void expect(bool condition, const char* message) {
    if (!condition) {
        std::cerr << "FAIL: " << message << "\n";
        std::exit(1);
    }
}

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props) {
    auto obj = new DynamicObject();
    for (const auto& prop : props) obj->setProperty(prop.first, prop.second);
    return obj;
}

const DynamicObject* asObj(const var& value) {
    auto* obj = value.getDynamicObject();
    expect(obj != nullptr, "expected object");
    return obj;
}

Array<var>* asArray(const var& value) {
    auto* arr = value.getArray();
    expect(arr != nullptr, "expected array");
    return arr;
}

void putU16(std::vector<uint8_t>& data, size_t offset, uint16_t value) {
    data[offset] = static_cast<uint8_t>((value >> 8) & 0xff);
    data[offset + 1] = static_cast<uint8_t>(value & 0xff);
}

void putU32(std::vector<uint8_t>& data, size_t offset, uint32_t value) {
    data[offset] = static_cast<uint8_t>((value >> 24) & 0xff);
    data[offset + 1] = static_cast<uint8_t>((value >> 16) & 0xff);
    data[offset + 2] = static_cast<uint8_t>((value >> 8) & 0xff);
    data[offset + 3] = static_cast<uint8_t>(value & 0xff);
}

void appendU32(std::vector<uint8_t>& data, uint32_t value) {
    data.push_back(static_cast<uint8_t>((value >> 24) & 0xff));
    data.push_back(static_cast<uint8_t>((value >> 16) & 0xff));
    data.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
    data.push_back(static_cast<uint8_t>(value & 0xff));
}

void appendU64(std::vector<uint8_t>& data, uint64_t value) {
    for (int shift = 56; shift >= 0; shift -= 8)
        data.push_back(static_cast<uint8_t>((value >> shift) & 0xff));
}

void appendDouble(std::vector<uint8_t>& data, double value) {
    uint64_t bits = 0;
    std::memcpy(&bits, &value, sizeof(bits));
    appendU64(data, bits);
}

std::vector<uint8_t> makeProDjStatusFixture() {
    constexpr uint8_t header[] {
        0x51, 0x73, 0x70, 0x74, 0x31, 0x57, 0x6d, 0x4a, 0x4f, 0x4c
    };
    std::vector<uint8_t> packet(0xff, 0);
    std::copy(std::begin(header), std::end(header), packet.begin());
    packet[0x0a] = 0x0a;
    packet[0x21] = 2;
    putU32(packet, 0x2c, 4242);
    packet[0x7b] = 0x03;
    packet[0x89] = 0x10;
    // Pitch1: 00100000 = 0 % (every real status carries it; 0 would be -100 %)
    putU32(packet, 0x8c, 0x100000);
    putU16(packet, 0x92, 12800);
    putU32(packet, 0xa0, 65);
    putU32(packet, 0xc8, 7);
    return packet;
}

std::vector<uint8_t> makeStageLinqBeatInfoFixture() {
    std::vector<uint8_t> payload;
    appendU32(payload, 2);
    appendU64(payload, 123456);
    appendU32(payload, 1);
    appendDouble(payload, 65.0);
    appendDouble(payload, 400.0);
    appendDouble(payload, 128.0);
    appendDouble(payload, 0.0);
    std::vector<uint8_t> packet;
    appendU32(packet, static_cast<uint32_t>(payload.size()));
    packet.insert(packet.end(), payload.begin(), payload.end());
    return packet;
}
}

// A chased clock on made-up time (no message manager here, so the manager runs no timer): one source fed and one engine
// read, 4 ms at a time.
struct ChasedClock {
    TimecodeEngineManager manager;
    double at = Time::getMillisecondCounterHiRes();   // configure() stamps the outputs with the real clock
    double last = -1.0;
    double biggestStepBack = 0.0;
    int stepsBack = 0, stood = 0;

    void configure(const char* source, const char* rate, const var& outputs = var(new DynamicObject())) {
        Array<var> list;
        list.add(var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", source}, {"smpteRate", rate}, {"durationSec", 86400.0}, {"outputs", outputs} }).get()));
        manager.configure(var(makeObj({ {"protocolSettings", var(makeObj({ {"artnet", var(makeObj({ {"inputPort", 53250} }).get())} }).get())}, {"engines", list} }).get()));
    }
    var engine() { return manager.snapshotForTest(at).getProperty("engines", var())[0]; }
    double seconds() { return static_cast<double>(engine()["currentSec"]); }
    double secondsAt(double ms) { return static_cast<double>(manager.snapshotForTest(ms).getProperty("engines", var())[0]["currentSec"]); }
    String lock() { return engine()["sourceLockState"].toString(); }
    /** time to `until`, `feed` called before every tick */
    void runTo(double until, const std::function<void(double)>& feed) {
        while (at < until) {
            at += 4.0;
            feed(at);
            manager.tickForTest(at);
            const double now = seconds();
            if (last >= 0.0) {
                if (now < last - 1.0e-9) { ++stepsBack; biggestStepBack = std::max(biggestStepBack, last - now); }
                if (std::abs(now - last) <= 1.0e-9) ++stood;
            }
            last = now;
        }
    }
};

struct DecodedLtc final : LtcInputSource {
    LtcDecoder decoder;
    void setLtcChannel(int) override {}
    std::optional<LtcDecoder::Frame> latestLtcFrame() const override { return decoder.latestFrame(); }
    LtcInputStatus ltcInputStatus() const override {
        LtcInputStatus s;
        s.captureActive = true;
        s.deviceName = "In";
        s.inputChannels = 1;
        s.channel = 0;
        s.decoder = decoder.status();
        return s;
    }
};

// [0.64.0] A master that pauses under HOLD sends its frame again and again. The chasing clock stands on that frame (TC
// FOLLOW pauses on a clock that stands), stays locked, and runs again with the first new frame. Until 0.63 every repeat
// moved the clock on by the time since the last one and the song played on.
void testHeldInputStands() {
    const auto check = [](const char* name, ChasedClock& c, const std::function<void(double)>& run, const std::function<void(double)>& hold,
                          const std::function<void(double)>& resume, double heldAt) {
        const String tag = String(name) + ": ";
        const auto say = [&tag](const char* what) { return tag + what; };
        const double t0 = c.at;
        c.runTo(t0 + 1000.0, run);
        expect(c.lock() == "locked", say("a running source locks").toRawUTF8());
        expect(std::abs(c.seconds() - heldAt) < 0.09, say("and reads its time").toRawUTF8());
        c.stood = 0;
        c.runTo(t0 + 1300.0, hold);
        expect(std::abs(c.seconds() - heldAt) < 1.0e-6, (say("300 ms after the stop the clock stands on the held frame, reads ") + String(c.seconds(), 4)).toRawUTF8());
        c.stepsBack = 0;
        c.stood = 0;
        c.runTo(t0 + 4000.0, hold);
        expect(c.stepsBack == 0 && c.stood >= 670, say("it stands there as long as the frame is held").toRawUTF8());
        expect(std::abs(c.seconds() - heldAt) < 1.0e-6, say("after 3 s it still reads the held frame").toRawUTF8());
        expect(c.lock() == "locked", say("frames still arrive, so the lock holds").toRawUTF8());
        c.biggestStepBack = 0.0;
        c.runTo(t0 + 4120.0, resume);
        expect(std::abs(c.seconds() - (heldAt + 0.12)) < 0.09, (say("running again it follows at once, reads ") + String(c.seconds(), 4)).toRawUTF8());
        c.runTo(t0 + 5000.0, resume);
        expect(c.biggestStepBack < 0.045, say("with no jump back").toRawUTF8());
        expect(std::abs(c.seconds() - (heldAt + 1.0)) < 0.09, say("and keeps up").toRawUTF8());
    };

    for (const auto rate : { SmpteRate::Rate_30, SmpteRate::Rate_24 }) {
        const double fps = trueFps(rate);
        const char* key = getRateSpec(rate).key;
        const int64_t held = static_cast<int64_t>(3610 * fps);
        {
            // one packet a frame, from the frame 1 s before the held one
            ChasedClock c;
            c.configure("artnet", key);
            const double t0 = c.at;
            int64_t sent = -1;
            const auto packets = [&](double since, int64_t from, bool holds) {
                return [&, since, from, holds](double at) {
                    const int64_t n = static_cast<int64_t>(std::floor((at - since) * fps / 1000.0));
                    if (n == sent) return;
                    sent = n;
                    const auto packet = encodeArtNetTimeCode(timecodePartsForFrame(holds ? held : from + n, rate));
                    c.manager.injectArtnetPacket(packet.data(), packet.size(), at);
                };
            };
            check("Art-Net", c, packets(t0, held - static_cast<int64_t>(fps), false), packets(t0, 0, true), packets(t0 + 4000.0, held, false), 3610.0);
        }
        {
            // quarter frames; under HOLD the stopped cycle over and over, labelled two frames back (what StruKture sends)
            ChasedClock c;
            c.configure("mtc", key);
            const double t0 = c.at;
            const double quarterMs = mtcQuarterFrameIntervalMs(rate);
            int64_t sent = -1;
            const auto cycle = encodeMtcQuarterFrameData(timecodePartsForFrame(held - 2, rate));
            const auto quarters = [&](double since, int64_t fromFrame, bool holds) {
                return [&, since, fromFrame, holds](double at) {
                    const int64_t due = static_cast<int64_t>(std::floor((at - since) / quarterMs));
                    if (sent > due) sent = -1;   // a new count
                    while (sent < due) {
                        ++sent;
                        const auto q = mtcQuarterFrameAt(fromFrame * 4 + sent, rate);
                        c.manager.injectMtcQuarterFrameData(holds ? cycle[static_cast<size_t>(sent % 8)] : static_cast<uint8_t>((q.piece << 4) | q.value), at);
                    }
                };
            };
            check("MTC", c, quarters(t0, held - static_cast<int64_t>(fps), false), quarters(t0 + 1000.0, 0, true), quarters(t0 + 4000.0, held, false), 3610.0);
        }
        {
            // the cable: LTC rendered, the held word repeated, through the decoder
            ChasedClock c;
            DecodedLtc ltc;
            c.manager.setLtcInput(&ltc);
            c.configure("ltc", key);
            const double t0 = c.at;
            const LtcRate ltcRate = LtcRenderer::rateFor(rate == SmpteRate::Rate_24 ? 24 : 30, false, false);
            LtcRenderer renderer;
            std::vector<float> block(480);
            double fed = t0;
            const auto audio = [&](double since, double from, bool holds) {
                return [&, since, from, holds](double at) {
                    while (fed + 10.0 <= at) {
                        for (int k = 0; k < 480; ++k) {
                            const double into = (fed - since) / 1000.0 + k / 48000.0;
                            renderer.render(&block[static_cast<size_t>(k)], 1, holds ? 3610.0 + std::fmod(into, 1.0 / fps) : from + into, 1.0 / 48000.0, ltcRate, 0.3f);
                        }
                        fed += 10.0;
                        ltc.decoder.process(block.data(), 480, 48000.0, fed);
                    }
                };
            };
            check("LTC", c, audio(t0, 3609.0, false), audio(t0 + 1000.0, 0.0, true), audio(t0 + 4000.0, 3610.0, false), 3610.0);
            c.manager.setLtcInput(nullptr);
        }
    }
}

// what must not read as a stop: packets sent twice a frame over a network that hands them over in lumps, and no packets
void testUnevenInputRuns() {
    for (const auto rate : { SmpteRate::Rate_24, SmpteRate::Rate_25, SmpteRate::Rate_30 }) {
        ChasedClock c;
        c.configure("artnet", getRateSpec(rate).key);
        const double t0 = c.at, fps = trueFps(rate);
        // every packet of a stretch arrives at its end, stretches of 4 to 220 ms; the repeat of the last frame before a
        // gap is the first packet after it, and ticks fall between the packets of a lump
        Random random(7);
        double lumpAt = t0;
        int64_t sent = 0;
        const auto lumps = [&](double at) {
            if (at < lumpAt) return;
            lumpAt = at + 4.0 + random.nextDouble() * 216.0;
            // off the 4 ms grid, so a correction never happens to read as the tick before
            double arrives = at - 1.0 - random.nextDouble();
            for (; t0 + sent * 500.0 / fps <= at; ++sent) {
                const auto packet = encodeArtNetTimeCode(timecodePartsForFrame(static_cast<int64_t>(3600 * fps) + sent / 2, rate));
                const double before = c.secondsAt(arrives);
                c.manager.injectArtnetPacket(packet.data(), packet.size(), arrives);
                c.manager.tickForTest(arrives);
                if (sent % 2 == 1) expect(c.secondsAt(arrives) >= before - 1.0e-9, "a late repeat of the frame before a gap does not pull the clock back");
                arrives += 0.001;
            }
        };
        c.runTo(t0 + 200.0, lumps);
        c.stood = 0;
        c.runTo(t0 + 12000.0, lumps);
        expect(c.stood == 0, (String("Art-Net at ") + getRateSpec(rate).key + " arriving in lumps never stands, stood " + String(c.stood) + " ticks").toRawUTF8());
        expect(std::abs(c.seconds() - 3612.0) < 0.3, "and keeps the time");
        // the cable goes: the clock runs on through the freewheel, then the source is offline (as before)
        const double from = c.seconds(), cut = c.at;
        const auto nothing = [](double) {};
        c.runTo(cut + 400.0, nothing);
        c.stood = 0;
        c.runTo(cut + 1500.0, nothing);
        expect(c.lock() == "freewheel" && c.stood == 0 && std::abs(c.seconds() - from - 1.5) < 0.01, "a running source that drops out freewheels");
        c.runTo(cut + 3000.0, nothing);
        expect(c.lock() == "offline", "and times out");
    }
}

// a held source whose packets stop, and a configuration sent while it is held: the clock does not start to run
void testHeldInputKeepsStanding() {
    ChasedClock c;
    std::vector<MidiMessage> sent;
    c.manager.mtcForTest()->setOutputSinkForTest([&sent](const MidiMessage& m) { sent.push_back(m); });
    const var outputs = var(makeObj({ {"mtc", true} }).get());
    c.configure("artnet", "30", outputs);
    const double t0 = c.at;
    int64_t last = -1;
    const auto packets = [&](double at) {
        const int64_t n = static_cast<int64_t>(std::floor((at - t0) * 30.0 / 1000.0));
        if (n == last) return;
        last = n;
        const auto packet = encodeArtNetTimeCode(timecodePartsForFrame(3600 * 30 + std::min<int64_t>(n, 30), SmpteRate::Rate_30));
        c.manager.injectArtnetPacket(packet.data(), packet.size(), at);
    };
    c.runTo(t0 + 900.0, packets);
    expect(c.manager.sendingOutputs() == StringArray { "MTC out" }, "an engine passing a running input on is sending");
    c.runTo(t0 + 2000.0, packets);
    expect(std::abs(c.seconds() - 3601.0) < 1.0e-6, "the held Art-Net frame stands");
    expect(c.manager.sendingOutputs().isEmpty(), "a stopped frame passed on under HOLD is no show running");
    sent.clear();
    c.runTo(t0 + 2500.0, packets);
    expect(sent.size() >= 50, "HOLD: the MTC passed on repeats the held frame's quarter frames");

    c.configure("artnet", "30", outputs);
    c.stood = 0;
    c.runTo(t0 + 3000.0, packets);
    expect(c.stood >= 124 && std::abs(c.seconds() - 3601.0) < 1.0e-6, "a configuration sent again does not start a held clock");

    const auto nothing = [](double) {};
    c.stood = 0;
    const double cut = c.at;
    c.runTo(cut + 3000.0, nothing);
    expect(c.stood >= 749 && std::abs(c.seconds() - 3601.0) < 1.0e-6, "a held source that goes quiet leaves the clock standing");
}

// a song that starts before midnight and ends after it: MTC and Art-Net count on from 00:00:00:00, as the LTC does [0.64.0]
void testTimecodePastMidnight() {
    const int64_t frame = static_cast<int64_t>(24 * 3600 + 5) * 30 + 7;
    const auto parts = timecodePartsForFrame(frame, SmpteRate::Rate_30);
    expect(parts.hours == 0, "the frame's label, which a full-frame message carries too");
    const auto quarters = encodeMtcQuarterFrameData(parts);
    expect((quarters[6] & 0x0f) == 0 && (quarters[7] & 0x01) == 0 && (quarters[2] & 0x0f) == 5, "MTC at 24:00:05 sends 00:00:05");
    const auto packet = encodeArtNetTimeCode(parts);
    expect(packet[17] == 0 && packet[15] == 5 && packet[14] == 7, "Art-Net TimeCode at 24:00:05 sends 00:00:05");
    expect(encodeArtNetTimeCode(timecodePartsForFrame(frame - 6 * 30, SmpteRate::Rate_30))[17] == 23, "and 23 up to midnight");
}

// StageLinQ: BeatInfo keeps coming with the deck's beat and BPM while the deck is paused
void testStageLinqPausedDeckStands() {
    const auto beatInfo = [](double beat, double bpm) {
        std::vector<uint8_t> payload, packet;
        appendU32(payload, 2);
        appendU64(payload, 1);
        appendU32(payload, 1);
        appendDouble(payload, beat);
        appendDouble(payload, 400.0);
        appendDouble(payload, bpm);
        appendDouble(payload, 0.0);
        appendU32(packet, static_cast<uint32_t>(payload.size()));
        packet.insert(packet.end(), payload.begin(), payload.end());
        return packet;
    };
    {
        ChasedClock c;
        c.configure("stagelinq", "30");
        const double t0 = c.at;
        const auto deck = [&](double at) {
            const auto packet = beatInfo(65.0 + std::min(at - t0, 1000.0) / 500.0, 120.0);
            c.manager.injectStageLinqBeatInfoPacket(packet.data(), packet.size(), at);
        };
        c.runTo(t0 + 1000.0, deck);
        expect(std::abs(c.seconds() - 33.0) < 0.01, "StageLinQ: a playing deck's clock follows its beats");
        c.runTo(t0 + 2200.0, deck);
        c.stood = 0;
        c.runTo(t0 + 4000.0, deck);
        expect(c.stood >= 449 && std::abs(c.seconds() - 33.0) < 1.0e-6, "StageLinQ: a paused deck's clock stands");
    }
    {
        // a player that reports whole beats only: the clock runs between them
        ChasedClock c;
        c.configure("stagelinq", "30");
        const double t0 = c.at;
        const auto deck = [&](double at) {
            const auto packet = beatInfo(std::floor(65.0 + (at - t0) / 750.0), 80.0);
            c.manager.injectStageLinqBeatInfoPacket(packet.data(), packet.size(), at);
        };
        c.runTo(t0 + 200.0, deck);
        c.stood = 0;
        c.runTo(t0 + 6000.0, deck);
        expect(c.stood == 0, "StageLinQ: whole beats at 80 BPM are not a stop");
    }
}

// TIMECODE OUT [0.38.0]: what a chasing app (LightAct) receives from the generator - MTC quarter frames on the clock,
// a Full Frame on every locate, one Art-Net packet a frame, and while the transport stands either the held frame
// (HOLD) or nothing.
void testGeneratorOutputs() {
    TimecodeEngineManager manager;
    std::vector<MidiMessage> sent;
    manager.mtcForTest()->setOutputSinkForTest([&sent](const MidiMessage& m) { sent.push_back(m); });
    DatagramSocket listener(false);
    expect(listener.bindToPort(6457, "127.0.0.1"), "test Art-Net listener binds 127.0.0.1:6457");
    const auto readPackets = [&listener]() {
        std::vector<std::vector<uint8_t>> packets;
        std::array<uint8_t, 600> buf {};
        while (listener.waitUntilReady(true, 0) > 0) {
            const int n = listener.read(buf.data(), static_cast<int>(buf.size()), false);
            if (n <= 0) break;
            packets.emplace_back(buf.begin(), buf.begin() + n);
        }
        return packets;
    };
    const auto configure = [&manager](bool hold) {
        Array<var> engines;
        engines.add(var(makeObj({
            {"id", "eng_1"}, {"enabled", true}, {"source", "generator"}, {"smpteRate", "25"}, {"durationSec", 86400.0},
            {"outputs", var(makeObj({ {"mtc", true}, {"artnetTimecode", true} }).get())},
        }).get()));
        manager.configure(var(makeObj({
            {"protocolSettings", var(makeObj({
                {"artnet", var(makeObj({ {"outputHost", "127.0.0.1"}, {"outputPort", 6457}, {"broadcast", false} }).get())},
                {"output", var(makeObj({ {"hold", hold} }).get())},
            }).get())},
            {"engines", engines},
        }).get()));
    };
    // switched on with the show clock at 01:00:10:00: its very first locate is there, never 00:00:00:00
    {
        Array<var> engines;
        engines.add(var(makeObj({
            {"id", "eng_1"}, {"enabled", true}, {"source", "generator"}, {"smpteRate", "25"}, {"durationSec", 86400.0}, {"startSeconds", 3610.0},
            {"outputs", var(makeObj({ {"mtc", true}, {"artnetTimecode", true} }).get())},
        }).get()));
        manager.configure(var(makeObj({
            {"protocolSettings", var(makeObj({
                {"artnet", var(makeObj({ {"outputHost", "127.0.0.1"}, {"outputPort", 6457}, {"broadcast", false} }).get())},
                {"output", var(makeObj({ {"hold", true} }).get())},
            }).get())},
            {"engines", engines},
        }).get()));
        auto first = readPackets();
        expect(!first.empty(), "switching a Generator on sends a locate at once");
        const auto tcFirst = decodeArtNetTimeCode(first.front().data(), first.front().size());
        expect(tcFirst && tcFirst->hours == 1 && tcFirst->minutes == 0 && tcFirst->seconds == 10 && tcFirst->frames == 0,
               "a Generator switched on starts at the show clock it was given (01:00:10:00), not 00:00:00:00");
        expect(!sent.empty() && sent.front().isFullFrame(), "and MTC locates there too");
        int h = 0, m = 0, s = 0, f = 0; MidiMessage::SmpteTimecodeType t;
        sent.front().getFullFrameParameters(h, m, s, f, t);
        expect(h == 1 && m == 0 && s == 10 && f == 0, "the MTC Full Frame carries 01:00:10:00");
    }
    configure(true);
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "seek"}, {"seconds", 3600.0 + 10.0} }).get()));
    sent.clear();
    readPackets();

    // play, then one second of 4 ms ticks
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "play"} }).get()));
    const double t0 = Time::getMillisecondCounterHiRes();
    expect(!sent.empty() && sent.front().isFullFrame(), "play locates with a Full Frame");
    sent.clear();
    readPackets();
    for (double t = t0 + 4.0; t <= t0 + 1000.0; t += 4.0) manager.tickForTest(t);
    int quarterFrames = 0;
    MtcQuarterFrameAssembler assembler;
    double lastDecoded = -1.0;
    for (const auto& m : sent) {
        expect(m.isQuarterFrame(), "running MTC is quarter frames only");
        ++quarterFrames;
        const auto data = static_cast<uint8_t>(((m.getQuarterFrameSequenceNumber() & 7) << 4) | (m.getQuarterFrameValue() & 0x0f));
        if (auto p = assembler.pushDataByte(data)) {
            const double sec = p->hours * 3600.0 + p->minutes * 60.0 + p->seconds + (p->frames + 2) / 25.0;
            expect(sec > lastDecoded, "MTC runs forward");
            expect(std::abs(sec - 3611.0) < 0.12 || sec < 3611.05, "MTC carries the show clock (10 s past 01:00:00:00)");
            lastDecoded = sec;
        }
    }
    expect(quarterFrames >= 98 && quarterFrames <= 101, "25 fps MTC sends a hundred quarter frames a second");
    expect(std::abs(lastDecoded - 3611.0) < 0.1, "a second of MTC ends a second on");
    auto packets = readPackets();
    expect(packets.size() >= 24 && packets.size() <= 26, "Art-Net timecode goes out once a frame (25 a second)");
    for (size_t i = 1; i < packets.size(); ++i) {
        const auto a = decodeArtNetTimeCode(packets[i - 1].data(), packets[i - 1].size());
        const auto b = decodeArtNetTimeCode(packets[i].data(), packets[i].size());
        expect(a && b && a->rate == SmpteRate::Rate_25, "Art-Net packets decode at 25 fps (EBU)");
        const int fa = ((a->hours * 60 + a->minutes) * 60 + a->seconds) * 25 + a->frames;
        const int fb = ((b->hours * 60 + b->minutes) * 60 + b->seconds) * 25 + b->frames;
        expect(fb == fa + 1, "consecutive Art-Net packets carry consecutive frames");
    }

    // the configuration re-sent mid-show (a frame rate, HOLD, an output switched) keeps the clock running
    const auto beforeSnap = manager.snapshot();
    const auto* before = asObj(asArray(asObj(beforeSnap)->getProperty("engines"))->getReference(0));
    expect(static_cast<bool>(before->getProperty("generatorRunning")), "the generator runs before the configuration is re-sent");
    const double runningSec = static_cast<double>(before->getProperty("currentSec"));
    configure(true);
    const auto stillSnap = manager.snapshot();
    const auto* still = asObj(asArray(asObj(stillSnap)->getProperty("engines"))->getReference(0));
    expect(static_cast<bool>(still->getProperty("generatorRunning")), "a re-sent configuration keeps a running generator running");
    expect(static_cast<double>(still->getProperty("currentSec")) >= runningSec - 0.001, "and its clock where it was");

    // pause with HOLD: a Full Frame, then the held frame keeps coming on both protocols
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "pause"} }).get()));
    sent.clear();
    readPackets();
    const double t1 = t0 + 1000.0;
    for (double t = t1 + 4.0; t <= t1 + 500.0; t += 4.0) manager.tickForTest(t);
    expect(sent.size() >= 45, "HOLD keeps MTC quarter frames coming while stopped");
    MtcQuarterFrameAssembler held;
    std::optional<TimecodeParts> heldTime;
    for (const auto& m : sent) {
        expect(m.isQuarterFrame(), "held MTC is quarter frames");
        const auto data = static_cast<uint8_t>(((m.getQuarterFrameSequenceNumber() & 7) << 4) | (m.getQuarterFrameValue() & 0x0f));
        if (auto p = held.pushDataByte(data)) {
            if (heldTime) expect(p->frames == heldTime->frames && p->seconds == heldTime->seconds, "the held cycle repeats one time");
            heldTime = p;
        }
    }
    expect(heldTime.has_value(), "the held cycle decodes");
    packets = readPackets();
    expect(packets.size() >= 11 && packets.size() <= 14, "HOLD keeps one Art-Net packet a frame while stopped");
    const auto firstHeld = decodeArtNetTimeCode(packets.front().data(), packets.front().size());
    const auto lastHeld = decodeArtNetTimeCode(packets.back().data(), packets.back().size());
    expect(firstHeld && lastHeld && firstHeld->frames == lastHeld->frames && firstHeld->seconds == lastHeld->seconds, "the held Art-Net frame stands still");
    const int heldFrame = ((firstHeld->hours * 60 + firstHeld->minutes) * 60 + firstHeld->seconds) * 25 + firstHeld->frames;
    const int mtcHeld = ((heldTime->hours * 60 + heldTime->minutes) * 60 + heldTime->seconds) * 25 + heldTime->frames + 2;
    expect(mtcHeld == heldFrame, "held MTC (plus its two frames) and Art-Net agree on the frame");

    // SILENT: the locate, then nothing
    configure(false);
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "seek"}, {"seconds", 3700.0} }).get()));
    sent.clear();
    readPackets();
    const double t2 = t1 + 600.0;
    for (double t = t2 + 4.0; t <= t2 + 500.0; t += 4.0) manager.tickForTest(t);
    expect(sent.empty(), "SILENT sends no MTC while stopped");
    expect(readPackets().empty(), "SILENT sends no Art-Net while stopped");
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "seek"}, {"seconds", 3701.0} }).get()));
    expect(sent.size() == 1 && sent.front().isFullFrame(), "a stopped seek still locates with one Full Frame");
    expect(readPackets().size() == 1, "and one Art-Net packet");
    manager.mtcForTest()->setOutputSinkForTest(nullptr);
}

// "StruKture MTC" [0.38.1]: on a Mac StruKture publishes the port itself; on Windows the port is loopMIDI's, and
// without one the output says how to make it. Where the port is there, another app (here a MidiInput of this process)
// reads StruKture's MTC off it.
void testOwnMtcPort() {
    MtcTimecodeService mtc;
    mtc.configure({}, MtcTimecodeService::kOwnPortId, false, true);
   #if JUCE_MAC || JUCE_LINUX
    expect(mtc.status().outputState == "online", "StruKture MTC is created on this platform");
   #else
    bool loopMidiPort = false;
    for (const auto& d : MidiOutput::getAvailableDevices())
        if (d.name.equalsIgnoreCase(MtcTimecodeService::kOwnPortName)) loopMidiPort = true;
    if (!loopMidiPort) {
        expect(mtc.status().outputState == "error" && mtc.status().outputError.contains("loopMIDI"),
               "without a StruKture MTC port the output says to make one in loopMIDI");
        std::cout << "no loopMIDI port \"StruKture MTC\" - its MTC wire test skipped\n";
        mtc.stop();
        return;
    }
    expect(mtc.status().outputState == "online", "StruKture MTC opens the loopMIDI port of that name");
   #endif
    String id;
    for (int tries = 0; tries < 50 && id.isEmpty(); ++tries) {
        for (const auto& d : MidiInput::getAvailableDevices())
            if (d.name == MtcTimecodeService::kOwnPortName) id = d.identifier;
        if (id.isEmpty()) Thread::sleep(20);
    }
    expect(id.isNotEmpty(), "another app sees StruKture MTC as a MIDI input");
    struct Collector : MidiInputCallback {
        std::mutex m; std::vector<MidiMessage> got;
        void handleIncomingMidiMessage(MidiInput*, const MidiMessage& msg) override { std::lock_guard<std::mutex> l(m); got.push_back(msg); }
    } collector;
    auto in = MidiInput::openDevice(id, &collector);
    expect(in != nullptr, "StruKture MTC opens as an input");
    in->start();
    Thread::sleep(100);
    for (const auto& q : encodeMtcQuarterFrameData(TimecodeParts { 1, 2, 3, 4, SmpteRate::Rate_25 })) {
        expect(mtc.sendQuarterFrame(static_cast<uint8_t>(q >> 4), static_cast<uint8_t>(q & 0x0f)), "a quarter frame goes out on StruKture MTC");
        Thread::sleep(5);
    }
    Thread::sleep(200);
    in->stop();
    std::lock_guard<std::mutex> l(collector.m);
    MtcQuarterFrameAssembler assembler;
    std::optional<TimecodeParts> decoded;
    for (const auto& m : collector.got)
        if (m.isQuarterFrame()) if (auto p = assembler.pushDataByte(static_cast<uint8_t>((m.getQuarterFrameSequenceNumber() << 4) | m.getQuarterFrameValue()))) decoded = p;
    expect(decoded && decoded->hours == 1 && decoded->minutes == 2 && decoded->seconds == 3 && decoded->frames == 4,
           "the reading app decodes 01:02:03:04 off StruKture MTC");
    std::cout << "StruKture MTC: " << collector.got.size() << " messages through the port, decoded 01:02:03:04\n";
    mtc.stop();
}

// The receiver side: a cycle's time plus the two frames it took.
void testMtcReceiverCompensation() {
    TimecodeEngineManager manager;
    Array<var> engines;
    engines.add(var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "mtc"}, {"smpteRate", "25"}, {"durationSec", 86400.0} }).get()));
    manager.configure(var(makeObj({ {"engines", engines} }).get()));
    const auto qf = encodeMtcQuarterFrameData(TimecodeParts { 1, 0, 0, 10, SmpteRate::Rate_25 });
    const double at = Time::getMillisecondCounterHiRes();
    for (auto data : qf) manager.injectMtcQuarterFrameData(data, at);
    manager.flushRuntimeForTest(at, false);
    const auto snap = manager.snapshot();
    const auto* e1 = asObj(asArray(asObj(snap)->getProperty("engines"))->getReference(0));
    expect(std::abs(static_cast<double>(e1->getProperty("currentSec")) - (3600.0 + 12.0 / 25.0)) < 0.002,
           "an MTC cycle reads its time plus the two frames it took to send");
}

// Native LTC out [0.38.1]: what it plays decodes as the show clock, frame after frame; drift is nudged out without a
// broken frame, a seek jumps, HOLD repeats the stopped frame, SILENT is silence.
void testNativeLtcOutput() {
    struct Show { double base = 3610.0; double wall0 = 0.0; double speed = 1.0; bool running = true; bool hold = true; SmpteRate rate = SmpteRate::Rate_25; int busyEvery = 0; int calls = 0; };
    Show show;
    NativeLtcOutput out([&show](double atMs) {
        NativeLtcOutput::Clock c;
        if (show.busyEvery > 0 && ++show.calls % show.busyEvery == 0) { c.busy = true; return c; }
        c.valid = true;
        c.running = show.running;
        c.hold = show.hold;
        c.rate = show.rate;
        c.seconds = show.running ? show.base + (atMs - show.wall0) / 1000.0 * show.speed : show.base;
        return c;
    });
    constexpr double sr = 48000.0;
    constexpr int block = 512;
    std::vector<float> buf(block);
    LtcDecoder decoder;
    decoder.reset(sr);
    double wall = 1000.0;
    uint64_t lastCount = 0;
    std::vector<LtcDecoder::Frame> frames;
    const auto play = [&](double seconds) {
        for (int n = 0; n < static_cast<int>(seconds * sr / block); ++n) {
            out.renderForTest(buf.data(), block, wall, sr);
            wall += 1000.0 * block / sr;
            decoder.process(buf.data(), block, sr, wall);
            const auto f = decoder.latestFrame();
            if (f && f->frameCount != lastCount) { lastCount = f->frameCount; frames.push_back(*f); }
        }
    };
    const auto label = [](const LtcDecoder::Frame& f, int fps) { return ((f.hours * 60 + f.minutes) * 60 + f.seconds) * fps + f.frames; };
    const auto showFrame = [&](int fps) { return static_cast<int>(std::floor((show.base + (wall - show.wall0) / 1000.0 * show.speed) * fps + 1.0e-6)); };
    const auto consecutive = [&](size_t from, int fps) {
        for (size_t i = from + 1; i < frames.size(); ++i)
            if (label(frames[i], fps) != label(frames[i - 1], fps) + 1) return false;
        return true;
    };

    show.wall0 = wall;
    play(2.0);
    expect(frames.size() >= 45, "native LTC out decodes (25 fps, two seconds)");
    expect(frames.front().hours == 1 && frames.front().minutes == 0 && frames.front().seconds == 10 && frames.front().frames <= 6,
           "it starts at the show clock, 01:00:10:00 (a reader locks on within a few frames)");
    expect(consecutive(0, 25), "frame after frame, none skipped or repeated");
    // the last frame decoded ended at most a frame ago
    expect(std::abs(label(frames.back(), 25) + 1 - showFrame(25)) <= 1, "and it keeps to the show clock");

    // the show clock runs 0.2 % fast (a drifting audio clock): the waveform follows without breaking a frame
    show.base = show.base + (wall - show.wall0) / 1000.0;
    show.wall0 = wall;
    show.speed = 1.002;
    size_t from = frames.size();
    play(8.0);
    expect(consecutive(from - 1, 25), "drift is nudged out, no frame skipped");
    expect(std::abs(label(frames.back(), 25) + 1 - showFrame(25)) <= 1, "and LTC stays on the drifting clock");

    // the clock busy every third block (its owner publishing): the last reading runs on, no frame breaks
    show.busyEvery = 3;
    from = frames.size();
    play(2.0);
    show.busyEvery = 0;
    expect(frames.size() > from + 40 && consecutive(from - 1, 25), "a busy clock breaks no frame");

    // a seek of five seconds jumps at once
    show.base = show.base + (wall - show.wall0) / 1000.0 * show.speed + 5.0;
    show.wall0 = wall;
    show.speed = 1.0;
    from = frames.size();
    play(1.0);
    expect(frames.size() > from + 10, "LTC goes on after a seek");
    expect(std::abs(label(frames.back(), 25) + 1 - showFrame(25)) <= 1, "a seek jumps LTC to the new place");

    // HOLD: stopped, the stopped frame again and again
    show.base = 3700.0;
    show.running = false;
    from = frames.size();
    play(1.0);
    expect(frames.size() > from + 20, "HOLD keeps LTC coming while stopped");
    bool same = true;
    for (size_t i = from + 2; i < frames.size(); ++i) same = same && label(frames[i], 25) == 3700 * 25;
    expect(same, "HOLD repeats the stopped frame, 01:01:40:00");

    // SILENT: nothing at all
    show.hold = false;
    play(0.1);
    out.renderForTest(buf.data(), block, wall, sr);
    bool silent = true;
    for (float v : buf) silent = silent && v == 0.0f;
    expect(silent, "SILENT plays silence while stopped");

    // 29.97 drop-frame: real frame 1800 is labelled 00:01:00;02
    show.rate = SmpteRate::Rate_29_97DF;
    show.hold = true;
    show.running = true;
    show.base = 1795.0 * 1001.0 / 30000.0;
    show.wall0 = wall;
    decoder.reset(sr);
    lastCount = 0;
    frames.clear();
    play(1.0);
    bool sawLabel = false;
    for (const auto& f : frames) sawLabel = sawLabel || (f.minutes == 1 && f.seconds == 0 && f.frames == 2 && f.dropFrame);
    bool noSkipped = true;
    for (const auto& f : frames) noSkipped = noSkipped && !(f.minutes == 1 && f.seconds == 0 && f.frames < 2);
    expect(sawLabel && noSkipped, "29.97 DF native LTC skips 00:01:00;00 and ;01");
}

// The manager hands native LTC out its Generator's clock: where it is now, running or held.
void testManagerLtcClock() {
    TimecodeEngineManager manager;
    expect(!manager.ltcClock(Time::getMillisecondCounterHiRes()).valid, "no Generator, no LTC clock");
    Array<var> engines;
    engines.add(var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "generator"}, {"smpteRate", "25"}, {"durationSec", 86400.0}, {"startSeconds", 3610.0} }).get()));
    manager.configure(var(makeObj({ {"engines", engines} }).get()));
    auto c = manager.ltcClock(Time::getMillisecondCounterHiRes());
    expect(c.valid && !c.running && std::abs(c.seconds - 3610.0) < 0.001 && c.rate == SmpteRate::Rate_25, "the stopped Generator's clock, 01:00:10:00 at 25");
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "play"} }).get()));
    const double t0 = Time::getMillisecondCounterHiRes();
    Thread::sleep(200);
    const double t1 = Time::getMillisecondCounterHiRes();
    c = manager.ltcClock(t1 + 50.0);
    expect(c.valid && c.running, "play runs the LTC clock");
    expect(c.seconds > 3610.0 + (t1 - t0 + 50.0) / 1000.0 - 0.02 && c.seconds < 3610.0 + (t1 - t0 + 50.0) / 1000.0 + 0.02,
           "and it reads the show clock at the time asked for (when the sound is heard)");
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "pause"} }).get()));
    const auto held = manager.ltcClock(Time::getMillisecondCounterHiRes());
    Thread::sleep(50);
    const auto later = manager.ltcClock(Time::getMillisecondCounterHiRes());
    expect(!held.running && held.seconds == later.seconds && held.hold, "paused, the LTC clock stands still (HOLD on by default)");

    // configure answers with its status on every path — off, unchanged, a device that is not there — and never
    // waits on its own lock (0.38.1 review: status() under configure's lock deadlocked)
    auto st = manager.ltcOutConfigure(var(makeObj({ {"enabled", false} }).get()));
    expect(st.getProperty("state", var()).toString() == "off", "LTC out off answers off");
    // machine health [0.40.0]: the device callback's load and dropouts, -1 without a device
    expect(static_cast<double>(st.getProperty("callbackLoad", var())) == -1.0 && static_cast<int>(st.getProperty("xruns", var())) == -1,
           "LTC out with no device reads no callback load and no dropouts (-1)");
    st = manager.ltcOutConfigure(var(makeObj({ {"enabled", false}, {"levelDb", -12.0} }).get()));
    expect(st.getProperty("state", var()).toString() == "off", "an unchanged configuration answers too");
    st = manager.ltcOutConfigure(var(makeObj({ {"enabled", true}, {"device", "No Such Output 0381"}, {"channel", "3"} }).get()));
    expect(st.getProperty("state", var()).toString() == "error" && st.getProperty("error", var()).toString().contains("no output device"),
           "a device that is not there is an error, not a fallback to the speakers");
    expect(static_cast<int>(st.getProperty("channel", var())) == 3, "the channel asked for is kept");
    st = manager.ltcOutConfigure(var(makeObj({ {"enabled", false} }).get()));
    expect(st.getProperty("state", var()).toString() == "off", "and switches off again");
    expect(manager.ltcOutStatus().getProperty("state", var()).toString() == "off", "status agrees");
}

// The TIMECODE OUT dots [0.40.0]: native LTC out says what its audio callback rendered last — running, held, silent or no
// clock — how far the waveform was from the Generator's clock, how fast it ran, and every jump a running waveform made.
void testNativeLtcHealth() {
    struct Show { double base = 3610.0; double wall0 = 0.0; double speed = 1.0; bool running = true; bool hold = true; SmpteRate rate = SmpteRate::Rate_25; };
    Show show;
    NativeLtcOutput out([&show](double atMs) {
        NativeLtcOutput::Clock c;
        c.valid = true;
        c.running = show.running;
        c.hold = show.hold;
        c.rate = show.rate;
        c.seconds = show.running ? show.base + (atMs - show.wall0) / 1000.0 * show.speed : show.base;
        return c;
    });
    constexpr double sr = 48000.0;
    constexpr int block = 512;
    std::vector<float> buf(block);
    double wall = 1000.0;
    const auto blocks = [&](int count) {
        for (int n = 0; n < count; ++n) {
            out.renderForTest(buf.data(), block, wall, sr);
            wall += 1000.0 * block / sr;
        }
    };
    const auto play = [&](double seconds) { blocks(static_cast<int>(seconds * sr / block)); };
    const auto num = [](const var& h, const char* key) { return static_cast<double>(h.getProperty(key, var())); };

    auto h = out.health(wall);
    expect(h.getProperty("clock", var()).toString().isEmpty() && h.getProperty("lastBlockAgeMs", var(1)).isVoid(),
           "nothing rendered yet: no clock state, no block age");

    show.wall0 = wall;
    play(1.0);
    h = out.health(wall);
    expect(h.getProperty("clock", var()).toString() == "running", "running LTC reads running");
    expect(num(h, "jumps") == 0.0, "the first anchor after a start is no jump");
    expect(std::abs(num(h, "errMs")) < 5.0, "the waveform sits on the Generator's clock");
    expect(h.getProperty("lastJumpAgeMs", var(1)).isVoid(), "no jump yet");
    expect(num(h, "lastBlockAgeMs") < 15.0, "the last block was just rendered");

    // a clock running 0.2 % fast: nudged out, never a jump
    show.base = show.base + (wall - show.wall0) / 1000.0;
    show.wall0 = wall;
    show.speed = 1.002;
    play(4.0);
    h = out.health(wall);
    expect(num(h, "jumps") == 0.0, "drift is nudged out without a jump");
    expect(num(h, "speed") > 1.0 && num(h, "speed") <= 1.003, "the waveform runs a little fast to follow it");

    // a five-second seek: one jump, the waveform five seconds behind the clock when it happened
    show.base = show.base + (wall - show.wall0) / 1000.0 * show.speed + 5.0;
    show.wall0 = wall;
    show.speed = 1.0;
    blocks(1);
    h = out.health(wall);
    expect(num(h, "jumps") == 1.0, "a seek is one jump");
    expect(std::abs(num(h, "lastJumpErrMs") + 5000.0) < 50.0, "the waveform was 5 s behind the clock it jumped to");
    expect(!h.getProperty("lastJumpAgeMs", var()).isVoid() && num(h, "lastJumpAgeMs") < 15.0, "and the jump was just now");

    show.base = 3700.0;
    show.running = false;
    play(0.1);
    h = out.health(wall);
    expect(h.getProperty("clock", var()).toString() == "hold", "a stopped Generator with HOLD reads hold");
    show.hold = false;
    play(0.1);
    h = out.health(wall);
    expect(h.getProperty("clock", var()).toString() == "silent", "and SILENT reads silent");
    expect(std::abs(num(out.health(wall + 3000.0), "lastBlockAgeMs") - 3000.0) < 20.0, "the block's age is in the heard domain");
    show.running = true;
    show.hold = true;
    show.wall0 = wall;
    play(0.5);
    expect(num(out.health(wall), "jumps") == 1.0, "the first anchor after a silence is no jump either");

    // no Generator at all: no clock; the snapshot carries the reading, the backup never does (X9, X27)
    TimecodeEngineManager manager;
    const double now = Time::getMillisecondCounterHiRes();
    manager.ltcOutForTest().renderForTest(buf.data(), block, now, sr);
    h = manager.ltcOutForTest().health(now);
    expect(h.getProperty("clock", var()).toString() == "none", "no Generator: the LTC out reads no clock");
    const auto snap = manager.snapshot();
    const auto health = asObj(snap)->getProperty("ltcOutHealth");
    expect(health.isObject() && static_cast<double>(health.getProperty("jumps", var(-1))) == 0.0, "the timecode snapshot carries ltcOutHealth");
    const auto backup = manager.exportBackup();
    const String json = asObj(backup)->getProperty("json").toString();
    expect(json.isNotEmpty() && !json.contains("ltcOutHealth"), "a timecode backup never carries the live reading");
}

// TIMECODE OUT dots [0.40.0]: an output that skipped ahead on its own (its timer stalled) counts a resync; a locate never does.
void testOutputResyncs() {
    TimecodeEngineManager manager;
    std::vector<MidiMessage> sent;
    manager.mtcForTest()->setOutputSinkForTest([&sent](const MidiMessage& m) { sent.push_back(m); });
    DatagramSocket listener(false);
    expect(listener.bindToPort(6458, "127.0.0.1"), "test Art-Net listener binds 127.0.0.1:6458");
    const auto drain = [&listener]() {
        std::array<uint8_t, 600> buf {};
        while (listener.waitUntilReady(true, 0) > 0)
            if (listener.read(buf.data(), static_cast<int>(buf.size()), false) <= 0) break;
    };
    const auto configure = [&manager]() {
        Array<var> engines;
        engines.add(var(makeObj({
            {"id", "eng_1"}, {"enabled", true}, {"source", "generator"}, {"smpteRate", "25"}, {"durationSec", 86400.0},
            {"outputs", var(makeObj({ {"mtc", true}, {"artnetTimecode", true} }).get())},
        }).get()));
        return manager.configure(var(makeObj({
            {"protocolSettings", var(makeObj({
                {"artnet", var(makeObj({ {"outputHost", "127.0.0.1"}, {"outputPort", 6458}, {"broadcast", false} }).get())},
                {"output", var(makeObj({ {"hold", true} }).get())},
            }).get())},
            {"engines", engines},
        }).get()));
    };
    // the output stats of engine 1 as a reply carries them (setShowLock answers without running the outputs)
    const auto stats = [](const var& reply, const char* output) {
        const auto engine = asObj(reply)->getProperty("engines").getArray()->getReference(0);
        return engine.getProperty("outputStats", var()).getProperty(output, var());
    };
    const auto resyncs = [&stats](const var& reply, const char* output) {
        return static_cast<double>(stats(reply, output).getProperty("resyncs", var(-1)));
    };
    configure();
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "play"} }).get()));
    double t = Time::getMillisecondCounterHiRes();
    const double t0 = t;
    for (; t <= t0 + 500.0; t += 4.0) manager.tickForTest(t);
    auto reply = manager.setShowLock(false);
    expect(resyncs(reply, "mtc") == 0.0 && resyncs(reply, "artnetTimecode") == 0.0, "half a second of steady ticks: no resync");
    expect(stats(reply, "mtc").getProperty("lastResyncAgeMs", var(1)).isVoid(), "and no resync age");

    // the timer stalls for 200 ms (five frames): both outputs catch up on their own, once
    t += 200.0;
    manager.tickForTest(t);
    reply = manager.setShowLock(false);
    expect(resyncs(reply, "mtc") == 1.0 && resyncs(reply, "artnetTimecode") == 1.0, "a 200 ms stall is one resync on MTC and on Art-Net");
    expect(!stats(reply, "mtc").getProperty("lastResyncAgeMs", var()).isVoid()
               && !stats(reply, "artnetTimecode").getProperty("lastResyncAgeMs", var()).isVoid(),
           "with its age");

    // a seek is a locate: never a resync
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "seek"}, {"seconds", 120.0} }).get()));
    const double t1 = Time::getMillisecondCounterHiRes();
    for (t = t1 + 4.0; t <= t1 + 200.0; t += 4.0) manager.tickForTest(t);
    reply = manager.setShowLock(false);
    expect(resyncs(reply, "mtc") == 1.0 && resyncs(reply, "artnetTimecode") == 1.0, "a locate is never a resync");

    // the configuration re-sent while running keeps the count (the outputs' runtime goes with the running clock)
    reply = configure();
    expect(resyncs(reply, "mtc") == 1.0 && resyncs(reply, "artnetTimecode") == 1.0, "a re-sent configuration keeps the count");
    drain();
    manager.mtcForTest()->setOutputSinkForTest(nullptr);
}

/** a Pro DJ Link packet of `type` from a CDJ-3000: the magic, the type and the name at `nameAt` */
std::vector<uint8_t> djPacket(uint8_t type, size_t length, size_t nameAt) {
    std::vector<uint8_t> packet(length, 0);
    std::copy(djlink::kMagic.begin(), djlink::kMagic.end(), packet.begin());
    packet[0x0a] = type;
    std::memcpy(packet.data() + nameAt, "CDJ-3000", 8);
    return packet;
}

// ADOPT CUES [0.40.0]: the cue lists a player answered with another reply type ("none" for this track) reach DECK VIEWER, the
// LOG and get_decks — the snapshot's cueRefused and the track's cue read's refused — so the host's decision is never silent
void testDjLinkCueRefused() {
    using namespace djlink::db;
    TimecodeEngineManager manager;
    auto* service = manager.proDjLinkForTest();
    expect(service != nullptr, "the manager owns its Pro DJ Link service");
    NetInterface net;
    net.name = "Ethernet";
    net.ip = { 192, 168, 1, 50 };
    net.prefixLength = 24;
    net.broadcast = { 192, 168, 1, 255 };
    net.mac = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x55 };
    net.hasMac = true;
    service->setInterfacesForTest({ net });
    service->setMetadataFetcherForTest([](const TrackRequest&, TrackMetadata& out, String&) {
        out.title = "Not Analysed";
        out.durationSec = 300;
        return true;
    });
    service->setCueFetcherForTest([](const TrackRequest&, uint8_t, CueList& out, String&, const std::function<bool()>&) {
        // a file rekordbox has not analysed: every list answered with another reply type, no list
        out.askedTiers = out.refusedTiers = static_cast<uint8_t>(kCueTierExt | kCueTierStd | kCueTierAnlz);
        return true;
    });
    auto keep = djPacket(0x06, 0x36, 0x0c);
    keep[0x20] = 0x01;
    keep[0x21] = 0x02;
    keep[0x23] = 0x36;
    keep[0x24] = 2;
    keep[0x25] = 0x01;
    keep[0x2c] = 192; keep[0x2d] = 168; keep[0x2e] = 1; keep[0x2f] = 22;
    keep[0x30] = 2;
    keep[0x34] = 1;
    service->injectPacketForTest(keep.data(), keep.size(), djlink::kAnnouncePort, "192.168.1.22", 10.0);
    for (double t = 100.0; t < 100.0 + 13 * 300.0; t += 300.0) service->tickForTest(t);
    expect(service->status().joined, "StruKture joins next to player 2");
    // player 2 loads rekordbox track 77 from its own USB
    auto status = djPacket(0x0a, 0x200, 0x0b);
    status[0x1f] = 0x01;
    status[0x21] = 2;
    status[0x24] = 2;
    status[0x28] = 2;
    status[0x29] = 3;
    status[0x2a] = 1;
    putU32(status, 0x2c, 77);
    status[0x73] = 0x04;
    status[0x7b] = 0x03;
    std::memcpy(status.data() + 0x7c, "3.30", 4);
    status[0x89] = 0x40;
    putU32(status, 0x8c, 0x100000);
    putU16(status, 0x90, 0x8000);
    putU16(status, 0x92, 12800);
    putU32(status, 0xa0, 65);
    status[0xa6] = 1;
    putU32(status, 0xc8, 7);
    service->injectPacketForTest(status.data(), status.size(), djlink::kStatusPort, "192.168.1.22", 4000.0);
    service->tickForTest(4001.0);

    const auto names = [](const var& v) {
        StringArray out;
        if (const auto* a = v.getArray())
            for (const auto& x : *a) out.add(x.toString());
        return out.joinIntoString(",");
    };
    const auto snap = manager.djLinkSnapshot(false);
    const auto* decks = asArray(asObj(snap)->getProperty("decks"));
    expect(decks->size() == 1, "player 2's deck is in the snapshot");
    const auto track = decks->getReference(0).getProperty("track", var());
    expect(track.getProperty("cueState", var()).toString() == "done" && static_cast<int>(track.getProperty("cues", var(0))) == -1,
           "its cue read came back without a list");
    expect(names(track.getProperty("cueRefused", var())) == "ext,std,anlz",
           "the snapshot names the lists the player answered \"none\" to (cueRefused)");
    expect(names(track.getProperty("cueUnanswered", var())).isEmpty() && names(track.getProperty("cueSkipped", var())).isEmpty(),
           "and none of them is taken for a list that did not answer or was not asked");
    const auto read = manager.djLinkTrackCues(2);
    expect(names(read.getProperty("refused", var())) == "ext,std,anlz", "the track's cue read names them too (refused)");
}

// [0.42.0] BEAT GATES' deck clock: DECK SYNC's snapshot carries a CDJ-3000's last jump between two of its position packets
// (seq, fromSec, toSec, ageMs), how old its last position packet is, whether its packets move on (moving, motionAgeMs) — and
// none of them for a player that sends none — and how long ago its status last changed (playChangeAgeMs)
void testDjLinkJumpSnapshot() {
    using namespace djlink::db;
    TimecodeEngineManager manager;
    auto* service = manager.proDjLinkForTest();
    expect(service != nullptr, "the manager owns its Pro DJ Link service");
    service->setMetadataFetcherForTest([](const TrackRequest&, TrackMetadata&, String&) { return false; });
    service->setCueFetcherForTest([](const TrackRequest&, uint8_t, CueList&, String&, const std::function<bool()>&) { return false; });
    // a playing status from `player` (track 77 from its own USB)
    const auto status = [](int player) {
        auto packet = djPacket(0x0a, 0x200, 0x0b);
        packet[0x1f] = 0x01;
        packet[0x21] = static_cast<uint8_t>(player);
        packet[0x24] = static_cast<uint8_t>(player);
        packet[0x28] = static_cast<uint8_t>(player);
        packet[0x29] = 3;
        packet[0x2a] = 1;
        putU32(packet, 0x2c, 77);
        packet[0x7b] = 0x03;
        std::memcpy(packet.data() + 0x7c, "3.30", 4);
        packet[0x89] = 0x40;
        putU32(packet, 0x8c, 0x100000);
        putU16(packet, 0x90, 0x8000);
        putU16(packet, 0x92, 12800);
        putU32(packet, 0xa0, 65);
        packet[0xa6] = 1;
        putU32(packet, 0xc8, 7);
        return packet;
    };
    const auto position = [](int player, uint32_t playheadMs) {
        auto packet = djPacket(0x0b, 0x3c, 0x0b);
        packet[0x1f] = 0x02;
        packet[0x21] = static_cast<uint8_t>(player);
        putU16(packet, 0x22, 0x0018);
        putU32(packet, 0x24, 300);
        putU32(packet, 0x28, playheadMs);
        putU32(packet, 0x38, 1280);
        return packet;
    };
    const double t0 = Time::getMillisecondCounterHiRes() - 500.0;
    for (int player : { 2, 3 }) {
        const auto s = status(player);
        service->injectPacketForTest(s.data(), s.size(), djlink::kStatusPort, "192.168.1." + String(20 + player), t0);
    }
    const std::pair<uint32_t, double> packets[] = { { 60000, 100.0 }, { 60030, 130.0 }, { 90000, 160.0 }, { 90030, 190.0 } };
    for (const auto& [ms, at] : packets) {
        const auto p = position(2, ms);
        service->injectPacketForTest(p.data(), p.size(), djlink::kBeatPort, "192.168.1.22", t0 + at);
    }

    const auto snap = manager.djLinkSnapshot(false);
    const auto* decks = asArray(asObj(snap)->getProperty("decks"));
    expect(decks != nullptr && decks->size() == 2, "both players' decks are in the snapshot");
    const auto deckOf = [&](int player) {
        for (const auto& d : *decks) if (static_cast<int>(d.getProperty("player", var())) == player) return d;
        return var();
    };
    const auto cdj = deckOf(2);
    const auto jump = cdj.getProperty("jump", var());
    expect(jump.isObject() && static_cast<double>(jump.getProperty("seq", var())) == 1.0, "a CDJ-3000's hot cue is its first jump");
    expect(std::abs(static_cast<double>(jump.getProperty("fromSec", var())) - 60.060) < 1.0e-6
               && std::abs(static_cast<double>(jump.getProperty("toSec", var())) - 90.0) < 1.0e-6,
           "from where it would have been, to where it landed");
    const double jumpAge = jump.getProperty("ageMs", var());
    const double positionAge = cdj.getProperty("positionAgeMs", var());
    expect(jumpAge >= 340.0 && jumpAge < 5000.0 && positionAge >= 310.0 && positionAge < jumpAge,
           "with the age of the packet that showed it and of the last position packet");
    const auto moving = cdj.getProperty("moving", var());
    const double motionAge = cdj.getProperty("motionAgeMs", var());
    expect(moving.isBool() && static_cast<bool>(moving) && std::abs(motionAge - jumpAge - 30.0) < 1.0e-6,
           "its packets moved on through the jump (its own packet keeps the motion): moving since the packet before it");
    const auto changeAge = cdj.getProperty("playChangeAgeMs", var());
    expect(changeAge.isDouble() && std::abs(static_cast<double>(changeAge) - jumpAge - 160.0) < 1.0e-6,
           "and how long ago its status last changed: its PLAYING, when it was first heard");
    const auto older = deckOf(3);
    expect(older.getProperty("jump", var(1)).isVoid() && older.getProperty("positionAgeMs", var(1)).isVoid()
               && older.getProperty("moving", var(1)).isVoid() && older.getProperty("motionAgeMs", var(1)).isVoid(),
           "a player that sends no position packets has none of them");
    expect(older.getProperty("playChangeAgeMs", var()).isDouble(), "its status change is timed all the same");
}

#if JUCE_MAC
// On a Mac with "StruKture TC Out" installed (the CI installs it): native LTC out plays into the device, its input
// side hands the same samples back, and they decode as the Generator's clock. STRUKTURE_REQUIRE_TC_DEVICE=1 fails
// the test when the device is missing instead of skipping it.
void testLtcThroughTcOut() {
    const bool required = SystemStats::getEnvironmentVariable("STRUKTURE_REQUIRE_TC_DEVICE", {}) == "1";
    TimecodeEngineManager manager;
    const auto devices = manager.ltcOutDevices();
    bool found = false;
    if (const auto* outs = devices.getProperty("outputs", var()).getArray())
        for (const auto& d : *outs) found = found || d.getProperty("name", var()).toString() == "StruKture TC Out";
    if (!found) {
        expect(!required, "StruKture TC Out is installed (STRUKTURE_REQUIRE_TC_DEVICE=1)");
        std::cout << "StruKture TC Out not installed - its LTC test skipped\n";
        return;
    }
    Array<var> engines;
    engines.add(var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "generator"}, {"smpteRate", "25"}, {"durationSec", 86400.0}, {"startSeconds", 3610.0} }).get()));
    manager.configure(var(makeObj({ {"engines", engines} }).get()));
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "play"} }).get()));
    const double playedAt = Time::getMillisecondCounterHiRes();
    const auto st = manager.ltcOutConfigure(var(makeObj({ {"enabled", true}, {"device", "StruKture TC Out"}, {"channel", "both"}, {"levelDb", -10.0} }).get()));
    expect(st.getProperty("state", var()).toString() == "running", "native LTC out opens StruKture TC Out");

    // the listener: StruKture TC Out's input side into an LTC reader
    struct Listener final : AudioIODeviceCallback {
        LtcDecoder decoder;
        double sr = 48000.0;
        std::atomic<int> blocks { 0 };
        void audioDeviceIOCallbackWithContext(const float* const* in, int numIn, float* const* out, int numOut, int n, const AudioIODeviceCallbackContext&) override {
            for (int c = 0; c < numOut; ++c) if (out[c] != nullptr) std::memset(out[c], 0, sizeof(float) * static_cast<size_t>(n));
            if (numIn > 0 && in[0] != nullptr) decoder.process(in[0], n, sr, Time::getMillisecondCounterHiRes());
            ++blocks;
        }
        void audioDeviceAboutToStart(AudioIODevice* d) override { sr = d->getCurrentSampleRate(); decoder.reset(sr); }
        void audioDeviceStopped() override {}
    } listener;
    AudioDeviceManager inputs;
    inputs.setCurrentAudioDeviceType("CoreAudio", true);
    expect(inputs.initialise(2, 0, nullptr, false).isEmpty(), "a second engine opens");
    AudioDeviceManager::AudioDeviceSetup setup;
    inputs.getAudioDeviceSetup(setup);
    setup.inputDeviceName = "StruKture TC Out";
    setup.outputDeviceName = {};
    setup.useDefaultInputChannels = true;
    const String err = inputs.setAudioDeviceSetup(setup, true);
    expect(err.isEmpty(), "StruKture TC Out opens as an input");
    inputs.addAudioCallback(&listener);
    Thread::sleep(3000);
    inputs.removeAudioCallback(&listener);
    const auto f = listener.decoder.latestFrame();
    const double now = Time::getMillisecondCounterHiRes();
    manager.ltcOutConfigure(var(makeObj({ {"enabled", false} }).get()));
    inputs.closeAudioDevice();
    expect(listener.blocks.load() > 10, "the input side runs");
    expect(f.has_value() && f->frameCount > 40, "the LTC played into StruKture TC Out comes back out of it and decodes");
    if (f) {
        const double label = ((f->hours * 60 + f->minutes) * 60 + f->seconds) + f->frames / 25.0;
        const double show = 3610.0 + (f->receivedAtMs - playedAt) / 1000.0;
        std::cout << "StruKture TC Out: read " << LtcDecoder::format(*f) << ", show clock " << show << " s, "
                  << (label + 1.0 / 25.0 - show) * 1000.0 << " ms apart (" << (now - f->receivedAtMs) << " ms since)\n";
        expect(std::abs(label + 1.0 / 25.0 - show) < 0.1, "and reads as the Generator's clock (within 100 ms, both device latencies in)");
    }
}
#endif

int main() {
    const KillWatch killWatch;
    testTimecodePastMidnight();
    testHeldInputStands();
    testUnevenInputRuns();
    testHeldInputKeepsStanding();
    testStageLinqPausedDeckStands();
    testNativeLtcOutput();
    testManagerLtcClock();
    testNativeLtcHealth();
    testOutputResyncs();
   #if JUCE_MAC
    testLtcThroughTcOut();
   #endif
    testGeneratorOutputs();
    testMtcReceiverCompensation();
    testOwnMtcPort();
    testDjLinkCueRefused();
    testDjLinkJumpSnapshot();
    TimecodeEngineManager manager;
    const auto initial = manager.snapshot();
    const auto* initialObj = asObj(initial);
    expect(static_cast<int>(initialObj->getProperty("engineCount")) == 8, "manager owns the TIMECODE panel's eight engines");
    expect(asArray(initialObj->getProperty("engines"))->size() == 8, "snapshot exposes eight engines");
    expect(asObj(asArray(initialObj->getProperty("engines"))->getReference(7))->getProperty("id").toString() == "eng_8", "the eighth engine is eng_8");
    const auto* initialEngine = asObj(asArray(initialObj->getProperty("engines"))->getReference(0));
    const auto* initialOutputs = asObj(initialEngine->getProperty("outputs"));
    expect(!static_cast<bool>(initialOutputs->getProperty("mtc")), "MTC output is fail-safe off by default");
    expect(!static_cast<bool>(initialOutputs->getProperty("artnetTimecode")), "Art-Net timecode is fail-safe off by default");
    expect(!static_cast<bool>(initialOutputs->getProperty("artnetTrigger")), "Art-Net trigger is fail-safe off by default");
    expect(!manager.hasActiveOutputs(), "quit guard is inactive for a fresh project");

    Array<var> engines;
    engines.add(var(makeObj({
        {"id", "eng_1"},
        {"enabled", true},
        {"source", "generator"},
        {"smpteRate", "29.97DF"},
        {"durationSec", 120.0},
        {"bpm", 128.0},
        {"outputs", var(makeObj({
            {"mtc", true},
            {"artnetTimecode", true},
            {"audioThru", true},
        }).get())},
    }).get()));
    for (int i = 1; i < 4; ++i) {
        engines.add(var(makeObj({
            {"id", "eng_" + String(i + 1)},
            {"enabled", false},
            {"source", "off"},
            {"outputs", var(makeObj({ {"audioThru", true} }).get())},
        }).get()));
    }
    // Art-Net to this machine: the default 255.255.255.255 has no route on a CI Mac (the send fails there), and this
    // checks the service, not the runner's network
    const auto configured = manager.configure(var(makeObj({
        {"activeEngineId", "eng_1"},
        {"showLock", false},
        {"protocolSettings", var(makeObj({ {"artnet", var(makeObj({ {"outputHost", "127.0.0.1"}, {"outputPort", 6455}, {"broadcast", false} }).get())} }).get())},
        {"engines", engines},
    }).get()));
    const auto* configuredObj = asObj(configured);
    auto* configuredEngines = asArray(configuredObj->getProperty("engines"));
    const auto* e1 = asObj(configuredEngines->getReference(0));
    expect(e1->getProperty("smpteRate").toString() == "29.97DF", "engine rate configured");
    expect(e1->getProperty("sourceState").toString() == "offline", "idle generator reports offline source state");
    expect(asObj(e1->getProperty("outputs"))->getProperty("audioThru"), "engine 1 may enable audio thru");
    expect(asObj(asObj(e1->getProperty("outputStats"))->getProperty("mtc"))->getProperty("state").toString() == "offline",
           "MTC output reports offline without a selected MIDI output");
    const auto* e2 = asObj(configuredEngines->getReference(1));
    expect(!static_cast<bool>(asObj(e2->getProperty("outputs"))->getProperty("audioThru")), "engine 2 cannot enable audio thru");
    expect(e2->getProperty("sourceState").toString() == "offline", "disabled engine reports offline source state");

    // ENG 5-8 used to be dropped by the frontend and the native manager alike: a slot past the old four-engine
    // limit keeps the source and state it is configured with
    {
        TimecodeEngineManager eightManager;
        Array<var> eight;
        for (int i = 0; i < 8; ++i)
            eight.add(var(makeObj({
                {"id", "eng_" + String(i + 1)},
                {"enabled", i == 6},
                {"source", i == 6 ? "artnet" : "off"},
                {"smpteRate", "25"},
            }).get()));
        const auto eightSnap = eightManager.configure(var(makeObj({ {"engines", eight} }).get()));
        const auto* eightEngines = asArray(asObj(eightSnap)->getProperty("engines"));
        expect(eightEngines->size() == 8, "all eight configured engines come back");
        const auto* e7 = asObj(eightEngines->getReference(6));
        expect(e7->getProperty("id").toString() == "eng_7" && e7->getProperty("source").toString() == "artnet", "ENG 7 keeps its Art-Net source");
        expect(static_cast<bool>(e7->getProperty("enabled")), "ENG 7 stays switched on");
        expect(e7->getProperty("smpteRate").toString() == "25", "ENG 7 keeps its rate");
    }

    const auto* protocolStates = asObj(configuredObj->getProperty("protocolStates"));
    expect(asObj(protocolStates->getProperty("prodjlink"))->getProperty("state").toString() == "offline",
           "Pro DJ Link listener is fail-safe offline until selected or scanned");
    expect(asObj(protocolStates->getProperty("artnet"))->getProperty("outputState").toString() == "online",
           "Art-Net output service is online when enabled");
    expect(manager.hasActiveOutputs(), "quit guard sees configured timecode outputs");

    TimecodeEngineManager failSafeManager;
    Array<var> armedEngines;
    armedEngines.add(var(makeObj({
        {"id", "eng_1"}, {"enabled", true}, {"source", "generator"},
        {"outputs", var(makeObj({ {"artnetTimecode", true} }).get())},
    }).get()));
    failSafeManager.configure(var(makeObj({ {"engines", armedEngines} }).get()));
    expect(failSafeManager.hasActiveOutputs(), "explicit Art-Net enable arms the quit guard");
    // the UNREAL BRIDGE's audio waits for a show sending, and a stopped frame held under HOLD is none [0.41.0]
    expect(failSafeManager.sendingOutputs().isEmpty(), "a stopped generator's Art-Net out (HOLD keeps the stopped frame going) sends no show");
    failSafeManager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "play"} }).get()));
    expect(failSafeManager.sendingOutputs() == StringArray { "Art-Net timecode out" }, "a playing generator's Art-Net out is sending, by name");
    failSafeManager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "pause"} }).get()));
    expect(failSafeManager.sendingOutputs().isEmpty(), "paused again: nothing sends a show");
    Array<var> legacyEngines;
    legacyEngines.add(var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "generator"} }).get()));
    const auto legacyConfigured = failSafeManager.configure(var(makeObj({ {"engines", legacyEngines} }).get()));
    const auto* legacyE1 = asObj(asArray(asObj(legacyConfigured)->getProperty("engines"))->getReference(0));
    expect(!static_cast<bool>(asObj(legacyE1->getProperty("outputs"))->getProperty("artnetTimecode")),
           "full config without output fields resets Art-Net to fail-safe off");
    expect(!failSafeManager.hasActiveOutputs(), "legacy config cannot inherit an armed output");

    manager.seekEngine("eng_1", 42.0);
    const auto seekSnap = manager.snapshot();
    const auto* seekE1 = asObj(asArray(asObj(seekSnap)->getProperty("engines"))->getReference(0));
    expect(std::abs(static_cast<double>(seekE1->getProperty("currentSec")) - 42.0) < 0.01, "seek updates generator position");

    manager.setEngine(var(makeObj({
        {"id", "eng_1"},
        {"offsetSec", -10.0},
    }).get()));
    manager.seekEngine("eng_1", -5.0);
    const auto negativeShowSnap = manager.snapshot();
    const auto* negativeShowE1 = asObj(asArray(asObj(negativeShowSnap)->getProperty("engines"))->getReference(0));
    expect(std::abs(static_cast<double>(negativeShowE1->getProperty("rawSec")) - 5.0) < 0.01,
           "negative show-clock seek maps back to an in-range source position");
    expect(std::abs(static_cast<double>(negativeShowE1->getProperty("currentSec")) + 5.0) < 0.01,
           "negative engine offset remains visible as unbounded show time");

    manager.setEngine(var(makeObj({
        {"id", "eng_1"},
        {"offsetSec", 100.0},
        {"trackMapOffsetSec", 100.0},
    }).get()));
    manager.seekEngine("eng_1", 250.0);
    const auto mappedShowSnap = manager.snapshot();
    const auto* mappedShowE1 = asObj(asArray(asObj(mappedShowSnap)->getProperty("engines"))->getReference(0));
    expect(std::abs(static_cast<double>(mappedShowE1->getProperty("rawSec")) - 50.0) < 0.01,
           "show-clock seek subtracts engine and track-map offsets exactly once");
    expect(std::abs(static_cast<double>(mappedShowE1->getProperty("currentSec")) - 250.0) < 0.01,
           "mapped show clock may exceed the local track duration");

    manager.setShowLock(true);
    const auto blocked = manager.setEngine(var(makeObj({
        {"id", "eng_1"},
        {"offsetSec", 10.0},
    }).get()));
    expect(!static_cast<bool>(asObj(blocked)->getProperty("ok")), "show lock blocks config edits");

    const auto backup = manager.exportBackup();
    expect(static_cast<bool>(asObj(backup)->getProperty("ok")), "backup export succeeds");
    const auto imported = manager.importBackup(asObj(backup)->getProperty("json"));
    expect(static_cast<bool>(asObj(imported)->getProperty("ok")), "backup import succeeds");

    const auto pdj = manager.scanProDJLink();
    expect(asObj(pdj)->getProperty("state").toString() != "not implemented",
           "Pro DJ Link scan starts the native listener");
    const auto stageLinq = manager.scanStageLinQ();
    expect(asObj(stageLinq)->getProperty("state").toString() != "not implemented",
           "StageLinQ scan starts the native listener");

    Array<var> mtcEngines;
    mtcEngines.add(var(makeObj({
        {"id", "eng_1"},
        {"enabled", true},
        {"source", "mtc"},
        {"smpteRate", "30"},
        {"durationSec", 120.0},
        {"outputs", var(makeObj({ {"mtc", false}, {"artnetTimecode", false}, {"audioThru", false} }).get())},
    }).get()));
    for (int i = 1; i < 4; ++i) {
        mtcEngines.add(var(makeObj({
            {"id", "eng_" + String(i + 1)},
            {"enabled", false},
            {"source", "off"},
        }).get()));
    }
    manager.configure(var(makeObj({ {"engines", mtcEngines} }).get()));

    const TimecodeParts injectedMtcParts { 0, 1, 2, 10, SmpteRate::Rate_30 };
    const auto injectedQf = encodeMtcQuarterFrameData(injectedMtcParts);
    const double mtcNow = Time::getMillisecondCounterHiRes();
    for (auto data : injectedQf) manager.injectMtcQuarterFrameData(data, mtcNow);
    manager.flushRuntimeForTest(mtcNow + 10.0, false);
    const auto mtcSnap = manager.snapshot();
    const auto* mtcE1 = asObj(asArray(asObj(mtcSnap)->getProperty("engines"))->getReference(0));
    expect(mtcE1->getProperty("sourceState").toString() == "online", "MTC injection locks the engine");
    expect(static_cast<bool>(mtcE1->getProperty("inputLocked")), "MTC source reports input locked");
    expect(static_cast<int>(mtcE1->getProperty("inputPacketCount")) > 0, "MTC packet count increments");

    const TimecodeParts staleParts { 0, 1, 3, 0, SmpteRate::Rate_30 };
    const auto staleQf = encodeMtcQuarterFrameData(staleParts);
    const double staleAt = Time::getMillisecondCounterHiRes() - 1000.0;
    for (auto data : staleQf) manager.injectMtcQuarterFrameData(data, staleAt);
    manager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    const auto freewheelSnap = manager.snapshot();
    const auto* freewheelE1 = asObj(asArray(asObj(freewheelSnap)->getProperty("engines"))->getReference(0));
    expect(freewheelE1->getProperty("sourceLockState").toString() == "freewheel", "stale MTC enters freewheel");
    expect(static_cast<double>(freewheelE1->getProperty("currentSec")) > 63.8,
           "freewheel advances from the last received frame");

    Array<var> artEngines;
    artEngines.add(var(makeObj({
        {"id", "eng_1"},
        {"enabled", true},
        {"source", "artnet"},
        {"smpteRate", "25"},
        {"durationSec", 120.0},
        {"outputs", var(makeObj({ {"mtc", false}, {"artnetTimecode", false}, {"audioThru", false} }).get())},
    }).get()));
    for (int i = 1; i < 4; ++i) {
        artEngines.add(var(makeObj({
            {"id", "eng_" + String(i + 1)},
            {"enabled", false},
            {"source", "off"},
        }).get()));
    }
    manager.configure(var(makeObj({
        {"protocolSettings", var(makeObj({
            {"artnet", var(makeObj({ {"inputPort", 6454}, {"outputHost", "127.0.0.1"}, {"outputPort", 6455}, {"broadcast", false} }).get())},
        }).get())},
        {"engines", artEngines},
    }).get()));
    const auto injectedArt = encodeArtNetTimeCode(TimecodeParts { 0, 2, 3, 4, SmpteRate::Rate_25 });
    expect(manager.injectArtnetPacket(injectedArt.data(), injectedArt.size(), Time::getMillisecondCounterHiRes()),
           "Art-Net test packet injects");
    manager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    const auto artSnap = manager.snapshot();
    const auto* artE1 = asObj(asArray(asObj(artSnap)->getProperty("engines"))->getReference(0));
    expect(artE1->getProperty("sourceState").toString() == "online", "Art-Net injection locks the engine");
    expect(static_cast<bool>(artE1->getProperty("inputLocked")), "Art-Net source reports input locked");

    artEngines.set(0, var(makeObj({
        {"id", "eng_1"},
        {"enabled", true},
        {"source", "generator"},
        {"smpteRate", "30"},
        {"durationSec", 120.0},
        {"outputs", var(makeObj({ {"artnetTimecode", true}, {"audioThru", false} }).get())},
    }).get()));
    manager.configure(var(makeObj({
        {"protocolSettings", var(makeObj({
            {"artnet", var(makeObj({ {"outputHost", "127.0.0.1"}, {"outputPort", 6455}, {"broadcast", false} }).get())},
        }).get())},
        {"engines", artEngines},
    }).get()));
    manager.generatorControl(var(makeObj({ {"id", "eng_1"}, {"action", "play"} }).get()));
    manager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), true);
    const auto artOutSnap = manager.snapshot();
    const auto* artOutE1 = asObj(asArray(asObj(artOutSnap)->getProperty("engines"))->getReference(0));
    const auto* artOutStats = asObj(asObj(artOutE1->getProperty("outputStats"))->getProperty("artnetTimecode"));
    expect(artOutStats->getProperty("state").toString() == "online", "Art-Net output reports online");
    expect(static_cast<int>(artOutStats->getProperty("sentCount")) > 0, "Art-Net output sent count increments");

    Array<var> proDjEngines;
    proDjEngines.add(var(makeObj({
        {"id", "eng_1"}, {"enabled", true}, {"source", "pdj_link"}, {"deckIndex", 2},
        {"durationSec", 120.0}, {"outputs", var(makeObj({}).get())},
    }).get()));
    manager.configure(var(makeObj({ {"engines", proDjEngines} }).get()));
    const auto proDjPacket = makeProDjStatusFixture();
    const double proDjAt = Time::getMillisecondCounterHiRes();
    expect(manager.injectProDjLinkPacket(proDjPacket.data(), proDjPacket.size(), 50002, "192.168.1.20", proDjAt),
           "Pro DJ Link packet injects through manager");
    manager.flushRuntimeForTest(proDjAt + 5.0, false);
    const auto proDjSnapshot = manager.snapshot();
    const auto* proDjEngine = asObj(asArray(asObj(proDjSnapshot)->getProperty("engines"))->getReference(0));
    expect(proDjEngine->getProperty("sourceState").toString() == "online", "Pro DJ Link locks manager engine");
    expect(std::abs(static_cast<double>(proDjEngine->getProperty("currentSec")) - 30.0) < 0.01,
           "Pro DJ Link manager exposes beat-derived time");
    expect(std::abs(static_cast<double>(proDjEngine->getProperty("bpm")) - 128.0) < 0.01,
           "Pro DJ Link manager adopts deck BPM");

    Thread::sleep(80);
    const auto proDjAdvancingSnapshot = manager.snapshot();
    const auto* proDjAdvancingEngine = asObj(asArray(asObj(proDjAdvancingSnapshot)->getProperty("engines"))->getReference(0));
    expect(static_cast<double>(proDjAdvancingEngine->getProperty("currentSec"))
               > static_cast<double>(proDjEngine->getProperty("currentSec")) + 0.04,
           "playing Pro DJ Link deck advances continuously between beat packets");

    auto pausedProDjPacket = proDjPacket;
    pausedProDjPacket[0x7b] = 0x00;
    pausedProDjPacket[0x89] = 0x10;
    const double pausedProDjAt = Time::getMillisecondCounterHiRes();
    expect(manager.injectProDjLinkPacket(pausedProDjPacket.data(), pausedProDjPacket.size(), 50002,
                                         "192.168.1.20", pausedProDjAt),
           "paused Pro DJ Link packet injects through manager");
    manager.flushRuntimeForTest(pausedProDjAt + 1.0, false);
    const auto pausedProDjSnapshot = manager.snapshot();
    const auto* pausedProDjEngine = asObj(asArray(asObj(pausedProDjSnapshot)->getProperty("engines"))->getReference(0));
    const double pausedProDjSeconds = static_cast<double>(pausedProDjEngine->getProperty("currentSec"));
    Thread::sleep(60);
    const auto heldProDjSnapshot = manager.snapshot();
    const auto* heldProDjEngine = asObj(asArray(asObj(heldProDjSnapshot)->getProperty("engines"))->getReference(0));
    expect(std::abs(static_cast<double>(heldProDjEngine->getProperty("currentSec")) - pausedProDjSeconds) < 0.01,
           "paused Pro DJ Link deck holds its interpolated position");

    Array<var> stageEngines;
    stageEngines.add(var(makeObj({
        {"id", "eng_1"}, {"enabled", true}, {"source", "stagelinq"}, {"deckIndex", 1},
        {"durationSec", 120.0}, {"outputs", var(makeObj({}).get())},
    }).get()));
    manager.configure(var(makeObj({ {"engines", stageEngines} }).get()));
    const auto stagePacket = makeStageLinqBeatInfoFixture();
    const double stageAt = Time::getMillisecondCounterHiRes();
    expect(manager.injectStageLinqBeatInfoPacket(stagePacket.data(), stagePacket.size(), stageAt),
           "StageLinQ BeatInfo injects through manager");
    manager.flushRuntimeForTest(stageAt + 5.0, false);
    const auto stageSnapshot = manager.snapshot();
    const auto* stageEngine = asObj(asArray(asObj(stageSnapshot)->getProperty("engines"))->getReference(0));
    expect(stageEngine->getProperty("sourceState").toString() == "online", "StageLinQ locks manager engine");
    expect(std::abs(static_cast<double>(stageEngine->getProperty("currentSec")) - 30.0) < 0.01,
           "StageLinQ manager exposes beat-derived time");
    expect(std::abs(static_cast<double>(stageEngine->getProperty("bpm")) - 128.0) < 0.01,
           "StageLinQ manager adopts deck BPM");

    const TimecodeParts mtcParts { 1, 2, 3, 12, SmpteRate::Rate_30 };
    const auto qf = encodeMtcQuarterFrameData(mtcParts);
    MtcQuarterFrameAssembler assembler;
    std::optional<TimecodeParts> decoded;
    for (auto data : qf) decoded = assembler.pushDataByte(data);
    expect(decoded.has_value(), "MTC quarter frame assembler decodes after eight pieces");
    expect(decoded->hours == 1 && decoded->minutes == 2 && decoded->seconds == 3 && decoded->frames == 12, "MTC parts round trip");
    expect(decoded->rate == SmpteRate::Rate_30, "MTC rate round trip");

    const TimecodeParts dropMtcParts { 1, 2, 3, 12, SmpteRate::Rate_29_97DF };
    const auto dropQf = encodeMtcQuarterFrameData(dropMtcParts);
    MtcQuarterFrameAssembler dropAssembler;
    std::optional<TimecodeParts> dropDecoded;
    for (auto data : dropQf) dropDecoded = dropAssembler.pushDataByte(data);
    expect(dropDecoded.has_value(), "MTC drop-frame cycle decodes");
    expect(dropDecoded->rate == SmpteRate::Rate_29_97DF, "MTC type 2 decodes as 29.97 DF");

    MtcQuarterFrameAssembler invalidAssembler;
    expect(!invalidAssembler.pushDataByte(qf[0]).has_value(), "MTC partial cycle does not decode");
    expect(!invalidAssembler.pushDataByte(qf[2]).has_value(), "MTC skipped piece invalidates partial cycle");
    for (size_t i = 3; i < qf.size(); ++i)
        expect(!invalidAssembler.pushDataByte(qf[i]).has_value(), "invalid MTC cycle stays incomplete");
    std::optional<TimecodeParts> recovered;
    for (auto data : qf) {
        if (auto value = invalidAssembler.pushDataByte(data)) recovered = value;
    }
    expect(recovered.has_value(), "MTC assembler recovers on the next ordered cycle");

    MtcQuarterFrameAssembler rolloverAssembler;
    std::optional<TimecodeParts> rolloverDecoded;
    const std::array<size_t, 8> rolloverOrder { 6, 7, 0, 1, 2, 3, 4, 5 };
    for (auto index : rolloverOrder) rolloverDecoded = rolloverAssembler.pushDataByte(qf[index]);
    expect(!rolloverDecoded.has_value(), "MTC assembler never decodes eight pieces that span two cycles");
    rolloverDecoded = rolloverAssembler.pushDataByte(qf[6]);
    expect(!rolloverDecoded.has_value(), "a joined stream waits for its cycle to close");
    rolloverDecoded = rolloverAssembler.pushDataByte(qf[7]);
    expect(rolloverDecoded.has_value() && rolloverDecoded->frames == 12 && rolloverDecoded->seconds == 3,
           "MTC assembler decodes a joined stream at the next close on piece 7");
    expect(rolloverAssembler.lastDirection() == 1, "a forward cycle reports its direction");

    // the sender's quarter frames across a second boundary, joined mid-cycle: every decoded time plus the cycle's two
    // frames is the frame the last piece went out at - never a second off from a mixed cycle
    {
        MtcQuarterFrameAssembler live;
        int decodedCount = 0;
        const int64_t q0 = mtcQuarterFrameIndex(0.9, SmpteRate::Rate_30) + 3;
        for (int64_t q = q0; q < q0 + 400; ++q) {
            const auto msg = mtcQuarterFrameAt(q, SmpteRate::Rate_30);
            expect(msg.piece == static_cast<uint8_t>(q % 8), "MTC piece follows the quarter-frame index");
            if (auto got = live.pushDataByte(static_cast<uint8_t>((msg.piece << 4) | msg.value))) {
                ++decodedCount;
                const int64_t frame = static_cast<int64_t>(got->seconds) * 30 + got->frames + 2;
                expect(frame == (q + 1) / 4, "a decoded cycle plus two frames is the frame its last piece closed");
            }
        }
        expect(decodedCount >= 49, "every whole cycle decodes");
        expect(mtcQuarterFrameAt(mtcQuarterFrameIndex(1.0 + 1.0e-4, SmpteRate::Rate_30), SmpteRate::Rate_30).piece == 0,
               "an even frame starts a cycle at its piece 0");
        const auto dfParts = timecodePartsForFrame(1800, SmpteRate::Rate_29_97DF);
        expect(dfParts.minutes == 1 && dfParts.seconds == 0 && dfParts.frames == 2, "frame 1800 at 29.97 DF is 00:01:00;02 (the minute drops ;00 and ;01)");
    }

    MtcQuarterFrameAssembler reverseAssembler;
    std::optional<TimecodeParts> reverseDecoded;
    for (int index = 7; index >= 0; --index)
        reverseDecoded = reverseAssembler.pushDataByte(qf[static_cast<size_t>(index)]);
    expect(reverseDecoded.has_value(), "MTC assembler accepts a valid reverse-playback cycle");

    auto invalidTimeQf = qf;
    invalidTimeQf[2] = 0x2f;
    invalidTimeQf[3] = 0x3f;
    MtcQuarterFrameAssembler invalidTimeAssembler;
    std::optional<TimecodeParts> invalidTimeDecoded;
    for (auto data : invalidTimeQf) invalidTimeDecoded = invalidTimeAssembler.pushDataByte(data);
    expect(!invalidTimeDecoded.has_value(), "MTC assembler rejects out-of-range time fields");

    MtcQuarterFrameScheduler scheduler;
    for (int piece = 0; piece < 8; ++piece) {
        const auto message = scheduler.next(mtcParts);
        expect(message.piece == piece, "MTC scheduler emits one ordered piece per call");
        expect(message.value == (qf[static_cast<size_t>(piece)] & 0x0f), "MTC scheduler emits the matching nibble");
    }
    expect(scheduler.next(mtcParts).piece == 0, "MTC sender rolls over after eight quarter-frame intervals");
    expect(std::abs(mtcQuarterFrameIntervalMs(SmpteRate::Rate_30) - (1000.0 / 120.0)) < 0.001,
           "MTC quarter-frame cadence is four pieces per frame");
    const double firstDeadline = nextMtcQuarterFrameDeadlineMs(0.0, 1000.0, SmpteRate::Rate_30);
    const double secondDeadline = nextMtcQuarterFrameDeadlineMs(firstDeadline, 1012.0, SmpteRate::Rate_30);
    expect(std::abs(firstDeadline - (1000.0 + 1000.0 / 120.0)) < 0.001,
           "MTC cadence schedules its first piece one quarter frame ahead");
    expect(std::abs(secondDeadline - (1000.0 + 2000.0 / 120.0)) < 0.001,
           "late callbacks retain the absolute MTC phase instead of accumulating drift");
    const double skippedDeadline = nextMtcQuarterFrameDeadlineMs(secondDeadline, 1050.0, SmpteRate::Rate_30);
    expect(skippedDeadline > 1050.0 && skippedDeadline <= 1050.0 + mtcQuarterFrameIntervalMs(SmpteRate::Rate_30) + 0.001,
           "late MTC callbacks skip missed deadlines without bursting messages");

    const TimecodeParts artParts { 3, 4, 5, 6, SmpteRate::Rate_25 };
    const auto packet = encodeArtNetTimeCode(artParts);
    const auto artDecoded = decodeArtNetTimeCode(packet.data(), packet.size());
    expect(artDecoded.has_value(), "Art-Net timecode decodes");
    expect(artDecoded->hours == 3 && artDecoded->minutes == 4 && artDecoded->seconds == 5 && artDecoded->frames == 6, "Art-Net timecode parts round trip");
    expect(artDecoded->rate == SmpteRate::Rate_25, "Art-Net rate round trip");

    const auto dropPacket = encodeArtNetTimeCode(dropMtcParts);
    const auto dropArtDecoded = decodeArtNetTimeCode(dropPacket.data(), dropPacket.size());
    expect(dropArtDecoded.has_value() && dropArtDecoded->rate == SmpteRate::Rate_29_97DF,
           "Art-Net type 2 decodes as 29.97 DF");

    const auto trigger = encodeArtNetTrigger(0x11, 0x22, "cue");
    expect(trigger.size() == kArtNetTriggerPacketSize, "Art-Net trigger carries an exact 512-byte Data field");
    expect(trigger[8] == 0x00 && trigger[9] == 0x99, "Art-Net trigger opcode is little-endian 0x9900");
    expect(trigger[16] == 0x11 && trigger[17] == 0x22, "Art-Net trigger key fields are encoded");
    expect(trigger[18] == 'c' && trigger[19] == 'u' && trigger[20] == 'e' && trigger[21] == 0,
           "Art-Net trigger payload is copied then zero padded");
    const std::string oversizedPayload(kArtNetTriggerDataSize + 20, 'x');
    const auto oversizedTrigger = encodeArtNetTrigger(1, 2, oversizedPayload);
    expect(oversizedTrigger.size() == kArtNetTriggerPacketSize, "oversized Art-Net payload is bounded to 512 bytes");
    expect(oversizedTrigger.back() == 'x', "a full 512-byte Art-Net payload is not shortened for a terminator");

    // ArtDmx: ROUTING's DMX routes. Port-Address 0x0123 = net 1, subnet 2, universe 3.
    std::array<uint8_t, 512> universeData {};
    universeData[0] = 255;
    universeData[11] = 128;
    universeData[511] = 7;
    const auto dmx = encodeArtNetDmx(0x0123, 42, universeData.data(), universeData.size());
    expect(dmx.size() == kArtNetDmxHeaderSize + 512, "ArtDmx carries a full 512-channel universe");
    expect(std::memcmp(dmx.data(), "Art-Net\0", 8) == 0, "ArtDmx starts with the Art-Net ID");
    expect(dmx[8] == 0x00 && dmx[9] == 0x50, "ArtDmx opcode is little-endian 0x5000");
    expect(dmx[10] == 0 && dmx[11] == 14, "ArtDmx protocol version is 14, big-endian");
    expect(dmx[12] == 42 && dmx[13] == 0, "ArtDmx sequence and physical fields are encoded");
    expect(dmx[14] == 0x23 && dmx[15] == 0x01, "ArtDmx SubUni carries subnet / universe, Net the net");
    expect(dmx[16] == 0x02 && dmx[17] == 0x00, "ArtDmx length is big-endian 512");
    expect(dmx[18] == 255 && dmx[29] == 128 && dmx[18 + 511] == 7, "ArtDmx channel 1 is the first data byte");
    const uint8_t three[3] = { 1, 2, 3 };
    const auto odd = encodeArtNetDmx(0, 0, three, 3);
    expect(odd.size() == kArtNetDmxHeaderSize + 4 && odd[17] == 4 && odd[21] == 0, "an odd ArtDmx length is padded to even");
    const auto empty = encodeArtNetDmx(0x8001, 1, nullptr, 0);
    expect(empty.size() == kArtNetDmxHeaderSize + 2 && empty[15] == 0x00 && empty[14] == 0x01,
           "an empty ArtDmx sends the 2-channel minimum and the Port-Address is masked to 15 bits");

    // ── LTC (audio in): the manager reads frames off the capture through LtcInputSource ──
    struct FakeLtc final : LtcInputSource {
        int channel = -1;
        bool active = false;
        double samplesSinceFrame = 0.0;
        double samplesSinceTransition = 0.0;
        std::optional<LtcDecoder::Frame> frame;
        void setLtcChannel(int c) override { channel = c; }
        std::optional<LtcDecoder::Frame> latestLtcFrame() const override { return frame; }
        LtcInputStatus ltcInputStatus() const override {
            LtcInputStatus s;
            s.captureActive = active;
            s.deviceName = "Audio4c";
            s.inputChannels = 4;
            s.channel = channel;
            if (frame) {
                s.decoder.frameCount = frame->frameCount;
                s.decoder.measuredFps = frame->measuredFps;
                s.decoder.dropFrame = frame->dropFrame;
                s.decoder.lastFrameAtMs = frame->receivedAtMs;
                s.decoder.level = 0.5f;
                s.decoder.sampleRate = 48000.0;
                s.decoder.samplesSinceFrame = samplesSinceFrame;
                s.decoder.samplesSinceTransition = samplesSinceTransition;
            }
            return s;
        }
    };
    TimecodeEngineManager ltcManager;
    FakeLtc fakeLtc;
    ltcManager.setLtcInput(&fakeLtc);
    Array<var> ltcEngines;
    // an input engine carries the show clock: the frontend sends a day, not the song length
    ltcEngines.add(var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "ltc"}, {"smpteRate", "25"}, {"durationSec", 86400.0} }).get()));
    for (int i = 1; i < 4; ++i) ltcEngines.add(var(makeObj({ {"id", "eng_" + String(i + 1)}, {"enabled", false}, {"source", "off"} }).get()));
    ltcManager.configure(var(makeObj({
        {"protocolSettings", var(makeObj({ {"ltc", var(makeObj({ {"inputChannel", 2} }).get())} }).get())},
        {"engines", ltcEngines},
    }).get()));
    expect(fakeLtc.channel == 1, "an LTC engine puts the decoder on the chosen capture channel (1-based 2 = index 1)");
    ltcManager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    auto ltcSnap = ltcManager.snapshot();
    auto* ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(ltcE1->getProperty("sourceState").toString() == "offline", "LTC without a running capture is offline");
    expect(ltcE1->getProperty("lastError").toString().contains("CAPTURE"), "LTC without capture says to arm CAPTURE");
    auto* ltcState = asObj(asObj(asObj(ltcSnap)->getProperty("protocolStates"))->getProperty("ltc"));
    expect(static_cast<int>(ltcState->getProperty("channel")) == 2, "protocol state reports the 1-based LTC channel");
    expect(!static_cast<bool>(ltcState->getProperty("captureActive")), "protocol state reports capture off");
    expect(asObj(asObj(asObj(ltcSnap)->getProperty("protocolSettings"))->getProperty("ltc"))->getProperty("inputChannel").operator int() == 2,
           "protocol settings echo the LTC channel");

    fakeLtc.active = true;
    const double ltcNow = Time::getMillisecondCounterHiRes();
    LtcDecoder::Frame lf;
    lf.hours = 1; lf.minutes = 0; lf.seconds = 10; lf.frames = 15; lf.measuredFps = 30.0; lf.receivedAtMs = ltcNow; lf.frameCount = 1;
    fakeLtc.frame = lf;
    ltcManager.flushRuntimeForTest(ltcNow + 5.0, false);
    ltcSnap = ltcManager.snapshot();
    ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(static_cast<bool>(ltcE1->getProperty("inputLocked")), "an LTC frame locks the engine");
    {
        const auto events = ltcManager.takeEventsForTest();
        expect(!events.empty() && asObj(events.back())->getProperty("event").toString() == "locked", "locking pushes a locked event");
        expect(asObj(events.back())->getProperty("id").toString() == "eng_1", "the event names the engine");
    }
    expect(ltcE1->getProperty("smpteRate").toString() == "25", "the engine keeps its configured rate (the stream's rate is display only)");
    expect(std::abs(static_cast<double>(ltcE1->getProperty("inputSec")) - (3610.6 + 1.0 / 25.0)) < 1.0e-6,
           "LTC 01:00:10:15 is read at the engine's 25 fps = 3610.6 s plus one frame at the frame's end");
    expect(ltcE1->getProperty("lastError").toString().contains("LTC measures 30 fps"), "a rate mismatch is reported on the engine");
    expect(ltcE1->getProperty("timecode").toString().startsWith("01:00:10"), "the engine timecode follows the LTC");
    ltcState = asObj(asObj(asObj(ltcSnap)->getProperty("protocolStates"))->getProperty("ltc"));
    expect(ltcState->getProperty("state").toString() == "online", "protocol state online");
    expect(ltcState->getProperty("timecode").toString() == ltcE1->getProperty("timecode").toString(),
           "the LTC readout is the engine's show clock (frame plus one, same instant), never the raw word");
    expect(ltcState->getProperty("timecode").toString().startsWith("01:00:10:1") && ltcState->getProperty("timecode").toString() != "01:00:10:15",
           "01:00:10:15 on the cable reads 01:00:10:16 at the frame's end");
    expect(ltcState->getProperty("smpteRate").toString() == "30", "protocol state reports the measured rate");
    expect(ltcState->getProperty("device").toString() == "Audio4c", "protocol state names the capture device");

    // drop-frame: 00:01:00;02 is the first frame after the minute's skip
    lf.hours = 0; lf.minutes = 1; lf.seconds = 0; lf.frames = 2; lf.dropFrame = true; lf.measuredFps = 29.97; lf.frameCount = 2; lf.receivedAtMs = ltcNow + 40.0;
    fakeLtc.frame = lf;
    ltcManager.flushRuntimeForTest(ltcNow + 45.0, false);
    ltcSnap = ltcManager.snapshot();
    ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(ltcE1->getProperty("smpteRate").toString() == "25", "the drop-frame flag does not change the configured rate");
    expect(std::abs(static_cast<double>(ltcE1->getProperty("inputSec")) - (tcToSec("00:01:00;02", SmpteRate::Rate_29_97DF) + 1001.0 / 30000.0)) < 1.0e-6,
           "drop-frame seconds use SMPTE drop math");

    // LTC that stops: no freewheel — after four frames the engine reports "stopped", holds the last
    // frame's own value and drops the lock (snapshot() re-evaluates at the real clock: age the frame for real)
    lf.hours = 2; lf.minutes = 0; lf.seconds = 30; lf.frames = 10; lf.dropFrame = false; lf.measuredFps = 25.0;
    lf.frameCount = 3;
    lf.receivedAtMs = Time::getMillisecondCounterHiRes() - 300.0;
    fakeLtc.frame = lf;
    fakeLtc.samplesSinceFrame = 48000.0 * 0.05; // a late block: only 50 ms of audio after the frame — not a stop
    fakeLtc.samplesSinceTransition = 48000.0 * 0.01;
    ltcManager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    ltcSnap = ltcManager.snapshot();
    ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(ltcE1->getProperty("sourceLockState").toString() == "locked", "a late audio block is not a stop (audio time, not wall time)");
    fakeLtc.samplesSinceFrame = 48000.0 * 0.6; // 600 ms of audio with frames missing but the signal switching: still locked
    fakeLtc.samplesSinceTransition = 48000.0 * 0.005;
    ltcManager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    ltcSnap = ltcManager.snapshot();
    ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(static_cast<bool>(ltcE1->getProperty("inputLocked")), "missing frames while the signal keeps switching hold the lock");
    fakeLtc.samplesSinceFrame = 48000.0 * 0.3; // the signal went flat 300 ms ago: the source stopped
    fakeLtc.samplesSinceTransition = 48000.0 * 0.3;
    ltcManager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    ltcSnap = ltcManager.snapshot();
    ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(ltcE1->getProperty("sourceLockState").toString() == "stopped", "LTC that stops reports stopped, not freewheel");
    expect(!static_cast<bool>(ltcE1->getProperty("inputLocked")), "a stopped LTC drops the lock");
    expect(std::abs(static_cast<double>(ltcE1->getProperty("currentSec")) - tcToSec("02:00:30:10", SmpteRate::Rate_25)) < 1.0e-6,
           "a stopped LTC holds the clock on the last frame's value");
    expect(ltcE1->getProperty("lastError").toString().contains("stopped at 02:00:30:10"), "the stop is reported with its timecode");
    expect(asObj(asObj(asObj(ltcSnap)->getProperty("protocolStates"))->getProperty("ltc"))->getProperty("timecode").toString() == "02:00:30:10",
           "while stopped the LTC readout holds the frame's own value, like the engine");
    {
        const auto events = ltcManager.takeEventsForTest();
        expect(!events.empty() && asObj(events.back())->getProperty("event").toString() == "stopped", "stopping pushes a stopped event");
        expect(std::abs(static_cast<double>(asObj(events.back())->getProperty("seconds")) - tcToSec("02:00:30:10", SmpteRate::Rate_25)) < 1.0e-6,
               "the stopped event carries the held clock value");
    }
    lf.receivedAtMs = Time::getMillisecondCounterHiRes() - 3000.0;
    fakeLtc.frame = lf;
    ltcManager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    ltcSnap = ltcManager.snapshot();
    ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(ltcE1->getProperty("sourceLockState").toString() == "stopped", "a long-stopped LTC stays stopped (no timeout flap)");
    expect(asObj(asObj(asObj(ltcSnap)->getProperty("protocolStates"))->getProperty("ltc"))->getProperty("state").toString() == "stopped",
           "protocol state reports stopped");
    // a fresh frame resumes the lock at once
    lf.frameCount = 4; lf.frames = 11;
    lf.receivedAtMs = Time::getMillisecondCounterHiRes();
    fakeLtc.frame = lf;
    fakeLtc.samplesSinceFrame = 0.0;
    fakeLtc.samplesSinceTransition = 0.0;
    ltcManager.flushRuntimeForTest(Time::getMillisecondCounterHiRes(), false);
    ltcSnap = ltcManager.snapshot();
    ltcE1 = asObj(asArray(asObj(ltcSnap)->getProperty("engines"))->getReference(0));
    expect(static_cast<bool>(ltcE1->getProperty("inputLocked")), "LTC that resumes re-locks on the next frame");
    {
        const auto events = ltcManager.takeEventsForTest();
        expect(!events.empty() && asObj(events.back())->getProperty("event").toString() == "locked", "resuming pushes a locked event");
    }
    ltcEngines.set(0, var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "off"} }).get()));
    ltcManager.configure(var(makeObj({ {"engines", ltcEngines} }).get()));
    expect(fakeLtc.channel == -1, "without an LTC engine the decoder channel is released");
    ltcEngines.set(0, var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "ltc"} }).get()));
    ltcManager.configure(var(makeObj({ {"protocolSettings", var(makeObj({ {"ltc", var(makeObj({ {"inputChannel", 0} }).get())} }).get())}, {"engines", ltcEngines} }).get()));
    expect(fakeLtc.channel == kLtcAutoChannel, "inputChannel 0 = auto: every input is decoded");
    ltcEngines.set(0, var(makeObj({ {"id", "eng_1"}, {"enabled", true}, {"source", "off"} }).get()));
    ltcManager.configure(var(makeObj({ {"engines", ltcEngines} }).get()));
    ltcManager.setLtcInput(nullptr);

    std::cout << "test_timecode_engine_manager passed\n";
    return 0;
}
