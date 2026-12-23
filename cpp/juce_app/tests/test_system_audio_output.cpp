// test_system_audio_output.cpp - the Mac's sound output as Settings › AUDIO › Output device moves it, and puts it back
// [0.66.0]. Against a stand-in: this computer's own output is only read, never changed.

#include "SystemAudioOutput.h"

#include <iostream>

using namespace juce;
using strukture::SystemAudioOutput;

namespace {
int failures = 0;
void check(bool ok, const char* what) { if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; } }

struct FakeMac {
    using Device = SystemAudioOutput::Device;
    Array<Device> devices { Device { "spk", "Speakers" }, Device { "if", "Interface" }, Device { "hdmi", "HDMI" } };
    String now = "spk";
    bool refuses = false;
    int moves = 0;
    void unplug(const String& id) { for (int i = devices.size(); --i >= 0;) if (devices[i].id == id) devices.remove(i); }
    SystemAudioOutput::Backend backend() {
        return { [this] { return devices; }, [this] { return now; },
                 [this](const String& id) { ++moves; if (refuses) return false; now = id; return true; } };
    }
};
String text(const var& v, const char* key) { return v[key].toString(); }
} // namespace

int main() {
    const auto folder = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture audio output test " + Uuid().toString().substring(0, 6));
    const auto memory = folder.getChildFile("audio-output.json");
    {
        FakeMac mac;
        {
            SystemAudioOutput out(mac.backend(), memory);
            const auto s = out.status();
            check(s["supported"] && s["devices"].size() == 3 && text(s, "currentName") == "Speakers" && text(s, "chosen").isEmpty(), "the outputs, and the one in use");
            out.select("default");
            check(mac.moves == 0 && ! memory.existsAsFile(), "the system default moves nothing");
            check(text(out.select("if"), "chosen") == "if" && mac.now == "if" && memory.existsAsFile(), "a device is set");
            out.select("hdmi");
            check(mac.now == "hdmi", "another one after it");
            out.select("default");
            check(mac.now == "spk" && ! memory.existsAsFile(), "back to the default is back to what was there before the first");
            out.select("if");
        }
        check(mac.now == "spk" && ! memory.existsAsFile(), "a quit puts it back");
    }
    {
        FakeMac mac;
        SystemAudioOutput out(mac.backend(), memory);
        check(text(out.select("gone"), "error").isNotEmpty() && mac.now == "spk" && mac.moves == 0 && ! memory.existsAsFile(), "a missing device: said, and nothing changes");
        mac.refuses = true;
        check(text(out.select("if"), "error").isNotEmpty() && mac.now == "spk" && ! memory.existsAsFile(), "a refused one: the same");
        mac.refuses = false;

        // changed in System Settings since: that choice is kept
        out.select("if");
        mac.now = "hdmi";
        out.select("default");
        check(mac.now == "hdmi", "an output chosen outside StruKture since is left alone");
        out.select("if");
        mac.now = "hdmi";
        out.select("spk");
        out.select("default");
        check(mac.now == "hdmi", "and is what the next one goes back to");
        // what was there before is gone
        out.select("if");
        mac.unplug("hdmi");
        out.select("default");
        check(mac.now == "if", "nothing to go back to: it stays");
    }
    {
        // a crash: the next start puts it back, then the page's choice counts as new
        FakeMac mac;
        memory.getParentDirectory().createDirectory();
        memory.replaceWithText("{\"before\": \"spk\", \"chosen\": \"if\"}");
        mac.now = "if";
        SystemAudioOutput out(mac.backend(), memory);
        check(mac.now == "spk" && ! memory.existsAsFile(), "what a crash left is put back at the next start");
        memory.replaceWithText("not json");
        FakeMac other;
        SystemAudioOutput second(other.backend(), memory);
        check(other.moves == 0, "a broken file moves nothing");
    }
    {
        SystemAudioOutput none({}, memory);
        check(! none.status()["supported"] && text(none.select("if"), "error").isNotEmpty(), "where there is no such thing it says so");
    }
   #if JUCE_MAC
    {
        // this Mac, read only
        const auto real = SystemAudioOutput::systemBackend();
        const auto devices = real.list();
        for (const auto& d : devices) check(d.id.isNotEmpty() && d.name.isNotEmpty(), "each of this Mac's outputs has an id and a name");
        std::cout << devices.size() << " outputs here\n";
    }
   #endif
    folder.deleteRecursively();
    if (failures == 0) std::cout << "system_audio_output: ok\n";
    return failures == 0 ? 0 : 1;
}
