// MidiPortService.h - the computer's MIDI ports for a page whose WebView has no Web MIDI (WebKit, the Mac's) [0.65.0].
//
// The page keeps its own MIDI code (learn, CC and NOTE routes, cue notes): frontend/src/engine/nativeMidi.ts gives it the
// same object navigator.requestMIDIAccess would, over ports(), listen() and send(). In Chromium (Windows) nothing here
// opens a port. MTC has its own ports (timecode/MtcTimecodeService).
//
// Ports are named by JUCE's identifier, so two of the same name are two ports, and one plugged in again is the same one:
// what the page listens to is remembered, and opened again when it is back.

#pragma once

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_core/juce_core.h>

#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>

namespace strukture {

class MidiPortService final : private juce::AsyncUpdater {
public:
    /** what the ports are opened through (tests bring their own) */
    struct Ports {
        std::function<juce::Array<juce::MidiDeviceInfo>()> inputs, outputs;
        /** an opened, started input / an output's send; empty when it does not open */
        std::function<std::shared_ptr<void>(const juce::String& id, juce::MidiInputCallback&)> openInput;
        std::function<std::function<void(const juce::MidiMessage&)>(const juce::String& id)> openOutput;
    };
    static Ports systemPorts();

    explicit MidiPortService(Ports portsToUse = systemPorts());
    ~MidiPortService() override;

    /** message thread, in order: [[input id, ms since it arrived, status, data1, data2], ...] */
    std::function<void(const juce::var&)> onMessages;
    /** message thread: a port was plugged in or taken away (only after the first ports()) */
    std::function<void()> onPortsChanged;

    // ---- the message thread's
    /** { supported: true, inputs: [{id, name}], outputs: [{id, name}] } */
    juce::var ports();
    /** these inputs are heard and no others; the ids that do not open (not connected, or in use) come back */
    juce::StringArray listen(const juce::StringArray& ids);
    /** one or more whole channel messages; `offsOnly` (a held computer) lets only note-offs through. False: no such port */
    bool send(const juce::String& outputId, const std::vector<juce::uint8>& bytes, bool offsOnly);
    /** the port list changed: closes what is gone, opens again what is back */
    void refresh();
    void stop();

private:
    void handleAsyncUpdate() override;
    juce::StringArray openWanted();

    /** one input's callback: juce::MidiInput names itself only through a pointer a test cannot make */
    struct Listener final : juce::MidiInputCallback {
        Listener(MidiPortService& s, juce::String portId) : service(s), id(std::move(portId)) {}
        void handleIncomingMidiMessage(juce::MidiInput*, const juce::MidiMessage& m) override { service.arrived(id, m); }
        MidiPortService& service;
        const juce::String id;
    };
    struct Input { std::unique_ptr<Listener> listener; std::shared_ptr<void> port; };
    struct Arrived { juce::String id; double atMs; juce::uint8 bytes[3]; };
    void arrived(const juce::String& id, const juce::MidiMessage& message);

    Ports system;
    std::optional<juce::MidiDeviceListConnection> changes;
    juce::StringArray wanted;
    std::map<juce::String, Input> inputs;
    std::map<juce::String, std::function<void(const juce::MidiMessage&)>> outputs;
    std::mutex waitingLock;
    std::vector<Arrived> waiting;

    JUCE_DECLARE_NON_COPYABLE(MidiPortService)
};

} // namespace strukture
