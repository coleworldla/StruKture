#pragma once

#include <juce_audio_utils/juce_audio_utils.h>

#include <functional>
#include <memory>
#include <mutex>

namespace strukture {

// JUCE-owned playback for local files selected by the desktop shell. The
// WebView audio element remains available for browser-only blobs and stem
// previews, but local show playback must not depend on a browser object URL.
class NativeAudioTransport final : private juce::Timer {
public:
    using SnapshotEmitter = std::function<void(juce::var)>;

    NativeAudioTransport();
    ~NativeAudioTransport() override;

    juce::var loadFile(const juce::File& file);
    juce::var control(const juce::var& command);
    juce::var snapshot() const;
    juce::var listOutputDevices();
    juce::var setOutputDevice(const juce::String& deviceType,
                              const juce::String& deviceName);
    void setSnapshotEmitter(SnapshotEmitter emitter);

private:
    bool ensureOutputDevice(juce::String& error);
    void unload();
    void timerCallback() override;

    juce::AudioFormatManager formatManager;
    juce::AudioDeviceManager deviceManager;
    juce::AudioSourcePlayer sourcePlayer;
    juce::AudioTransportSource transportSource;
    std::unique_ptr<juce::AudioFormatReaderSource> readerSource;

    mutable std::mutex stateMutex;
    juce::File sourceFile;
    juce::String lastError;
    double sourceDurationSec = 0.0;
    double sourceSampleRate = 0.0;
    int sourceChannels = 0;
    bool outputDeviceReady = false;
    bool callbackAttached = false;
    SnapshotEmitter snapshotEmitter;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NativeAudioTransport)
};

} // namespace strukture
