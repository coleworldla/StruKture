// test_midi_port_service.cpp - the page's MIDI ports where the WebView has no Web MIDI [0.65.0]: which are open, a port
// taken away and plugged in again, two of the same name, what a held computer still sends. No MIDI device is needed.

#include "MidiPortService.h"

#ifdef __APPLE__
 #include <objc/message.h>
 #include <objc/runtime.h>
#endif

#include <iostream>
#include <set>

using namespace juce;
using strukture::MidiPortService;

namespace {
int failures = 0;
void check(bool ok, const char* what) { if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; } }

struct FakeRig {
    using Port = MidiDeviceInfo;
    Array<Port> in { Port { "Pads", "in-1" }, Port { "Pads", "in-2" }, Port { "Knobs", "in-3" } }, out { Port { "Desk", "out-1" }, Port { "Synth", "out-2" } };
    std::map<String, MidiInputCallback*> open;
    std::multiset<String> opened;
    std::vector<std::pair<String, std::vector<int>>> sent;
    String refuses;

    MidiPortService::Ports ports() {
        MidiPortService::Ports p;
        p.inputs = [this] { return in; };
        p.outputs = [this] { return out; };
        p.openInput = [this](const String& id, MidiInputCallback& callback) -> std::shared_ptr<void> {
            if (id == refuses) return {};
            open[id] = &callback;
            opened.insert(id);
            return std::shared_ptr<void>(this, [this, id](void*) { open.erase(id); });
        };
        p.openOutput = [this](const String& id) -> std::function<void(const MidiMessage&)> {
            opened.insert(id);
            return [this, id](const MidiMessage& m) {
                std::vector<int> bytes;
                for (int i = 0; i < m.getRawDataSize(); ++i) bytes.push_back(m.getRawData()[i]);
                sent.emplace_back(id, bytes);
            };
        };
        return p;
    }
    void play(const String& id, const MidiMessage& m) { if (open.count(id)) open[id]->handleIncomingMidiMessage(nullptr, m); }
};

void pump(int ms) { MessageManager::getInstance()->runDispatchLoopUntil(ms); }
} // namespace

int main() {
   #if JUCE_MAC
    // JUCE's loop on a Mac is [NSApp run], which returns at once in a console program that has no NSApplication
    reinterpret_cast<id (*)(Class, SEL)>(objc_msgSend)(objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
   #endif
    MessageManager::getInstance();
    FakeRig rig;
    {
        MidiPortService midi(rig.ports());
        std::vector<var> batches;
        int changes = 0;
        midi.onMessages = [&](const var& v) { batches.push_back(v); };
        midi.onPortsChanged = [&] { ++changes; };

        const auto listed = midi.ports();
        check(listed["supported"] && listed["inputs"].size() == 3 && listed["outputs"].size() == 2, "every port is listed");
        check(listed["inputs"][0]["name"] == listed["inputs"][1]["name"] && listed["inputs"][0]["id"] != listed["inputs"][1]["id"], "two ports of one name are two ports");
        check(rig.opened.empty(), "listing opens nothing");

        // inputs: exactly the ones asked for
        check(midi.listen({ "in-1", "in-3", "in-1" }).isEmpty() && rig.open.size() == 2 && rig.open.count("in-1") && rig.open.count("in-3"), "the inputs asked for are open");
        check(midi.listen({ "in-3" }).isEmpty() && rig.open.size() == 1 && rig.opened.count("in-3") == 1, "another choice closes one and leaves the other open");
        check(midi.listen({ "in-3", "gone" }) == StringArray { "gone" }, "one that is not connected is named");
        rig.refuses = "in-2";
        check(midi.listen({ "in-3", "in-2" }) == StringArray { "in-2" }, "one that does not open is named");
        rig.refuses.clear();

        // messages: in order, from their port, channel messages only
        midi.listen({ "in-1", "in-3" });
        rig.play("in-3", MidiMessage::controllerEvent(1, 74, 127));
        rig.play("in-3", MidiMessage::midiClock());
        const uint8 sysex[] { 1, 2, 3 };
        rig.play("in-3", MidiMessage::createSysExMessage(sysex, 3));
        rig.play("in-1", MidiMessage::noteOn(10, 36, static_cast<uint8>(100)));
        pump(60);
        check(batches.size() == 1 && batches[0].size() == 2, "what arrives together comes as one batch, clock and sysex left out");
        if (batches.size() == 1 && batches[0].size() == 2) {
            const auto cc = batches[0][0], note = batches[0][1];
            check(cc[0] == "in-3" && static_cast<int>(cc[2]) == 0xb0 && static_cast<int>(cc[3]) == 74 && static_cast<int>(cc[4]) == 127, "a CC: its port and its bytes");
            check(note[0] == "in-1" && static_cast<int>(note[2]) == 0x99 && static_cast<int>(note[3]) == 36 && static_cast<int>(note[4]) == 100, "then a note");
            check(static_cast<double>(cc[1]) >= 0.0 && static_cast<double>(cc[1]) < 1000.0, "with how long ago it arrived");
        }

        // unplugged in the show, and plugged in again
        const auto all = rig.in;
        rig.in.remove(2);
        midi.refresh();
        check(rig.open.count("in-3") == 0 && rig.open.count("in-1") == 1 && changes == 1, "a port that is gone is closed, the page is told");
        rig.in = all;
        midi.refresh();
        check(rig.open.count("in-3") == 1 && changes == 2, "plugged in again it is heard again, with no new choice");
        batches.clear();
        rig.play("in-3", MidiMessage::controllerEvent(1, 74, 1));
        pump(60);
        check(batches.size() == 1, "and its messages arrive");

        // outputs: opened by the first send, and only that one
        check(midi.send("out-1", { 0xb0, 7, 100 }, false) && rig.sent.size() == 1 && rig.sent[0].first == "out-1" && rig.sent[0].second == std::vector<int> { 0xb0, 7, 100 }, "a CC goes out");
        check(midi.send("out-1", { 0x90, 60, 100, 0xc0, 5, 0x80, 60, 0 }, false) && rig.sent.size() == 4 && rig.sent[2].second == std::vector<int> { 0xc0, 5 }, "several messages in one send");
        check(rig.opened.count("out-1") == 1 && rig.opened.count("out-2") == 0, "the port is opened once, no other is");
        check(! midi.send("nowhere", { 0x90, 60, 100 }, false), "a port that is not there says so");
        rig.sent.clear();
        midi.send("out-1", { 0xf0, 1, 2, 0xf7, 0x90, 60 }, false);
        check(rig.sent.empty(), "sysex and half a message go nowhere");
        midi.send("out-1", { 0x90, 61, 100, 0x90, 60, 0, 0xb0, 7, 1, 0x80, 62, 0 }, true);
        check(rig.sent.size() == 2 && rig.sent[0].second == std::vector<int> { 0x90, 60, 0 } && rig.sent[1].second == std::vector<int> { 0x80, 62, 0 }, "a held computer sends note-offs only");

        // an output taken away is opened anew when it is back: the old handle leads nowhere
        const auto outs = rig.out;
        rig.out.remove(0);
        midi.refresh();
        check(! midi.send("out-1", { 0x90, 60, 100 }, false), "an output that is gone says so");
        rig.out = outs;
        midi.refresh();
        check(midi.send("out-1", { 0x90, 60, 100 }, false) && rig.opened.count("out-1") == 2, "and works again when it is back");

        batches.clear();
        rig.play("in-3", MidiMessage::controllerEvent(1, 74, 2));
        midi.stop();
        pump(60);
        check(batches.empty() && rig.open.empty(), "stopped, nothing is open and nothing arrives late");
    }
    if (failures == 0) std::cout << "midi_port_service: ok\n";
    return failures == 0 ? 0 : 1;
}
