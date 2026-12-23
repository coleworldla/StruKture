// SystemAudioOutput.h - the music's output device where the page cannot pick one [0.66.0].
//
// Settings › AUDIO › Output device moves the page's AudioContext to a device (setSinkId). WebKit, the Mac's WebView, has
// no setSinkId and lists no outputs: its sound always goes to the Mac's own sound output. So there StruKture sets that,
// as the Sound menu does, and puts back what was there before: when the setting goes back to the system default, when
// StruKture quits, and at the next start if it did not get to quit. Other programs' sound moves along with it; the Mac's
// alert sounds have a device of their own and stay. No sound passes through here: nothing is added to its latency.

#pragma once

#include <juce_core/juce_core.h>

#include <functional>

namespace strukture {

/** message thread only */
class SystemAudioOutput {
public:
    struct Device { juce::String id, name; };
    struct Backend {
        std::function<juce::Array<Device>()> list;      // the outputs that may be the system's
        std::function<juce::String()> current;          // its id, "" when it has none
        std::function<bool(const juce::String& id)> select;
    };
    /** Core Audio on a Mac; empty elsewhere (status() then says supported: false) */
    static Backend systemBackend();

    /** `memory`: where a crash leaves what to put back; a leftover is put back here */
    SystemAudioOutput(Backend backendToUse, juce::File memory);
    /** puts back what was there before */
    ~SystemAudioOutput();

    /** { supported, devices: [{id, name}], current, currentName, chosen ("" = the system default), error } */
    juce::var status(const juce::String& error = {}) const;
    /** to a device by its id, or back ("default" or ""); status(), with the reason in `error` when it stays as it is */
    juce::var select(const juce::String& id);
    void release();

private:
    juce::String nameOf(const juce::String& id) const;
    bool there(const juce::String& id) const;
    void remember();

    Backend system;
    juce::File file;
    juce::String before, chosen;                         // chosen "" = nothing was moved

    JUCE_DECLARE_NON_COPYABLE(SystemAudioOutput)
};

} // namespace strukture
