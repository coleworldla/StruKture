// SystemAudioOutput.cpp - see the header. [0.65.0]

#include "SystemAudioOutput.h"

#if JUCE_MAC
 #include <CoreAudio/CoreAudio.h>
 #include <vector>
#endif

using namespace juce;

namespace strukture {

#if JUCE_MAC
namespace {
AudioObjectPropertyAddress at(AudioObjectPropertySelector selector, AudioObjectPropertyScope scope = kAudioObjectPropertyScopeGlobal) {
    return { selector, scope, kAudioObjectPropertyElementMain };
}
String text(AudioObjectID object, AudioObjectPropertySelector selector) {
    CFStringRef value = nullptr;
    UInt32 size = sizeof(value);
    const auto address = at(selector);
    if (AudioObjectGetPropertyData(object, &address, 0, nullptr, &size, &value) != noErr || value == nullptr) return {};
    const auto s = String::fromCFString(value);
    CFRelease(value);
    return s;
}
UInt32 number(AudioObjectID object, AudioObjectPropertySelector selector, AudioObjectPropertyScope scope, UInt32 otherwise) {
    UInt32 value = otherwise, size = sizeof(value);
    const auto address = at(selector, scope);
    return AudioObjectGetPropertyData(object, &address, 0, nullptr, &size, &value) == noErr ? value : otherwise;
}
/** the devices that may be the Mac's sound output (the Sound menu's list): StruKture TC Out says of itself that it may not */
std::vector<AudioObjectID> outputs() {
    const auto address = at(kAudioHardwarePropertyDevices);
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &address, 0, nullptr, &size) != noErr || size == 0) return {};
    std::vector<AudioObjectID> all(size / sizeof(AudioObjectID)), usable;
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, nullptr, &size, all.data()) != noErr) return {};
    all.resize(size / sizeof(AudioObjectID));
    for (const auto device : all)
        if (number(device, kAudioDevicePropertyDeviceCanBeDefaultDevice, kAudioObjectPropertyScopeOutput, 0) != 0
            && number(device, kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal, 1) != 0) usable.push_back(device);
    return usable;
}
}
#endif

SystemAudioOutput::Backend SystemAudioOutput::systemBackend() {
    Backend b;
   #if JUCE_MAC
    b.list = [] {
        Array<Device> list;
        for (const auto device : outputs()) {
            const auto id = text(device, kAudioDevicePropertyDeviceUID), name = text(device, kAudioObjectPropertyName);
            if (id.isNotEmpty()) list.add({ id, name.isNotEmpty() ? name : id });
        }
        return list;
    };
    b.current = [] {
        return text(number(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal, kAudioObjectUnknown),
                    kAudioDevicePropertyDeviceUID);
    };
    b.select = [](const String& id) {
        for (auto device : outputs()) {
            if (text(device, kAudioDevicePropertyDeviceUID) != id) continue;
            const auto address = at(kAudioHardwarePropertyDefaultOutputDevice);
            return AudioObjectSetPropertyData(kAudioObjectSystemObject, &address, 0, nullptr, sizeof(device), &device) == noErr;
        }
        return false;
    };
   #endif
    return b;
}

SystemAudioOutput::SystemAudioOutput(Backend backendToUse, File memory) : system(std::move(backendToUse)), file(std::move(memory)) {
    if (! system.list || ! file.existsAsFile()) return;
    // the last StruKture did not get to quit: put back what it had moved. The page asks for its device again right after
    const auto left = JSON::parse(file);
    before = left["before"].toString();
    chosen = left["chosen"].toString();
    release();
}

SystemAudioOutput::~SystemAudioOutput() { release(); }

String SystemAudioOutput::nameOf(const String& id) const {
    for (const auto& device : system.list()) if (device.id == id) return device.name;
    return {};
}

bool SystemAudioOutput::there(const String& id) const { return nameOf(id).isNotEmpty(); }

var SystemAudioOutput::status(const String& error) const {
    auto* o = new DynamicObject();
    o->setProperty("supported", static_cast<bool>(system.list));
    if (system.list) {
        Array<var> devices;
        for (const auto& device : system.list()) {
            auto* d = new DynamicObject();
            d->setProperty("id", device.id);
            d->setProperty("name", device.name);
            devices.add(var(d));
        }
        const auto now = system.current();
        o->setProperty("devices", devices);
        o->setProperty("current", now);
        o->setProperty("currentName", nameOf(now));
    }
    o->setProperty("chosen", chosen);
    if (error.isNotEmpty()) o->setProperty("error", error);
    return var(o);
}

void SystemAudioOutput::remember() {
    if (chosen.isEmpty()) { file.deleteFile(); return; }
    auto* o = new DynamicObject();
    o->setProperty("before", before);
    o->setProperty("chosen", chosen);
    file.getParentDirectory().createDirectory();
    file.replaceWithText(JSON::toString(var(o)));
}

var SystemAudioOutput::select(const String& id) {
    if (! system.list) return status("this StruKture cannot set the sound output");
    if (id.isEmpty() || id == "default") { release(); return status(); }
    if (! there(id)) return status("that output is not connected");
    const auto now = system.current();
    const auto wasBefore = before, wasChosen = chosen;
    // someone changed the output since (System Settings, the Sound menu): that is the one to go back to
    if (chosen.isEmpty() || now != chosen) before = now;
    chosen = id;
    remember();                          // first: a crash between the two still knows the way back
    if (now != id && ! system.select(id)) {
        before = wasBefore;
        chosen = wasChosen;
        remember();
        return status("macOS did not take that output");
    }
    return status();
}

void SystemAudioOutput::release() {
    if (chosen.isEmpty()) return;
    // still ours, and what was there before is still connected; otherwise the output is somebody else's choice by now
    if (system.current() == chosen && before != chosen && there(before)) system.select(before);
    before = chosen = {};
    remember();
}

} // namespace strukture
