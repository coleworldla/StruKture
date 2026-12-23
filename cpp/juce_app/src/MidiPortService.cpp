// MidiPortService.cpp - see the header. [0.66.0]

#include "MidiPortService.h"

using namespace juce;

namespace strukture {
namespace {
/** kept while a page that hangs reads nothing: older messages go first (a knob's last value is the one that counts) */
constexpr size_t kMaxWaiting = 8192;

var portList(const Array<MidiDeviceInfo>& devices) {
    Array<var> list;
    for (const auto& device : devices) {
        auto* o = new DynamicObject();
        o->setProperty("id", device.identifier);
        o->setProperty("name", device.name);
        list.add(var(o));
    }
    return list;
}
bool has(const Array<MidiDeviceInfo>& devices, const String& id) {
    for (const auto& device : devices) if (device.identifier == id) return true;
    return false;
}
} // namespace

MidiPortService::Ports MidiPortService::systemPorts() {
    Ports p;
    p.inputs = [] { return MidiInput::getAvailableDevices(); };
    p.outputs = [] { return MidiOutput::getAvailableDevices(); };
    p.openInput = [](const String& id, MidiInputCallback& callback) -> std::shared_ptr<void> {
        std::shared_ptr<MidiInput> input = MidiInput::openDevice(id, &callback);
        if (input != nullptr) input->start();
        return input;
    };
    p.openOutput = [](const String& id) -> std::function<void(const MidiMessage&)> {
        std::shared_ptr<MidiOutput> output = MidiOutput::openDevice(id);
        if (output == nullptr) return {};
        return [output](const MidiMessage& message) { output->sendMessageNow(message); };
    };
    return p;
}

MidiPortService::MidiPortService(Ports portsToUse) : system(std::move(portsToUse)) {}
MidiPortService::~MidiPortService() { stop(); }

var MidiPortService::ports() {
    // asked for here, not at the start: a StruKture whose page has Web MIDI never touches the MIDI system for this
    if (! changes) changes = MidiDeviceListConnection::make([this] { refresh(); });
    auto* o = new DynamicObject();
    o->setProperty("supported", true);
    o->setProperty("inputs", portList(system.inputs()));
    o->setProperty("outputs", portList(system.outputs()));
    return var(o);
}

StringArray MidiPortService::openWanted() {
    StringArray failed;
    const auto there = system.inputs();
    for (auto it = inputs.begin(); it != inputs.end();)
        it = wanted.contains(it->first) && has(there, it->first) ? std::next(it) : inputs.erase(it);
    for (const auto& id : wanted) {
        if (inputs.count(id) != 0) continue;
        Input input;
        input.listener = std::make_unique<Listener>(*this, id);
        if (has(there, id)) input.port = system.openInput(id, *input.listener);
        if (input.port == nullptr) failed.add(id);
        else inputs.emplace(id, std::move(input));
    }
    return failed;
}

StringArray MidiPortService::listen(const StringArray& ids) {
    wanted = ids;
    wanted.removeDuplicates(false);
    wanted.removeEmptyStrings();
    return openWanted();
}

bool MidiPortService::send(const String& outputId, const std::vector<uint8>& bytes, bool offsOnly) {
    auto it = outputs.find(outputId);
    if (it == outputs.end()) {
        auto open = has(system.outputs(), outputId) ? system.openOutput(outputId) : std::function<void(const MidiMessage&)>();
        if (! open) return false;
        it = outputs.emplace(outputId, std::move(open)).first;
    }
    for (size_t i = 0; i < bytes.size();) {
        const auto status = bytes[i];
        if (status < 0x80 || status >= 0xf0) { ++i; continue; }     // channel messages only (Web MIDI without sysex)
        const size_t size = (status & 0xe0) == 0xc0 ? 2 : 3;
        if (i + size > bytes.size()) break;
        const bool noteOff = (status & 0xf0) == 0x80 || ((status & 0xf0) == 0x90 && bytes[i + 2] == 0);
        if (! offsOnly || noteOff) it->second(MidiMessage(bytes.data() + i, static_cast<int>(size)));
        i += size;
    }
    return true;
}

void MidiPortService::refresh() {
    const auto there = system.outputs();
    for (auto it = outputs.begin(); it != outputs.end();) it = has(there, it->first) ? std::next(it) : outputs.erase(it);
    openWanted();
    if (onPortsChanged) onPortsChanged();
}

void MidiPortService::stop() {
    changes.reset();
    wanted.clear();
    inputs.clear();                      // no callback runs once these are gone
    outputs.clear();
    cancelPendingUpdate();
    const std::lock_guard<std::mutex> lock(waitingLock);
    waiting.clear();
}

void MidiPortService::arrived(const String& id, const MidiMessage& message) {
    const auto* data = message.getRawData();
    const auto size = message.getRawDataSize();
    if (size < 2 || size > 3 || data[0] < 0x80 || data[0] >= 0xf0) return;   // clock, sensing and sysex are nothing to the page
    Arrived a { id, Time::getMillisecondCounterHiRes(), { data[0], data[1], size > 2 ? data[2] : uint8() } };
    {
        const std::lock_guard<std::mutex> lock(waitingLock);
        if (waiting.size() >= kMaxWaiting) waiting.erase(waiting.begin(), waiting.begin() + static_cast<std::ptrdiff_t>(kMaxWaiting / 2));
        waiting.push_back(std::move(a));
    }
    triggerAsyncUpdate();
}

void MidiPortService::handleAsyncUpdate() {
    std::vector<Arrived> now;
    {
        const std::lock_guard<std::mutex> lock(waitingLock);
        now.swap(waiting);
    }
    if (now.empty() || ! onMessages) return;
    const auto at = Time::getMillisecondCounterHiRes();
    Array<var> list;
    for (const auto& a : now)
        list.add(Array<var> { a.id, jmax(0.0, at - a.atMs), static_cast<int>(a.bytes[0]), static_cast<int>(a.bytes[1]), static_cast<int>(a.bytes[2]) });
    onMessages(var(list));
}

} // namespace strukture
