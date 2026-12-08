#pragma once

#include <juce_core/juce_core.h>
#include <atomic>
#include <memory>

namespace strukture {

// The WebView supplies a baked program, never realtime network frames. The
// worker owns the clock and socket so hiding the editor cannot stop a show.
class ResolumeTimelineService {
public:
    ResolumeTimelineService();
    ~ResolumeTimelineService();
    ResolumeTimelineService(const ResolumeTimelineService&) = delete;
    ResolumeTimelineService& operator=(const ResolumeTimelineService&) = delete;

    juce::var connect(const juce::String& host, int port);
    juce::var snapshot(bool includeCatalog = true) const;
    juce::var setProgram(const juce::var& program);
    juce::var setTransport(const juce::var& transport);
    /** adopt [0.43.0, BACKUP]: a computer that takes over arms on what Arena already plays (no clip relaunched) */
    juce::var arm(bool enabled, bool adopt = false);
    /** BACKUP [0.43.0]: LIVE let go without restoring Arena - the computer taking over carries on from what Arena shows */
    juce::var handOver();
    /** BACKUP [0.43.0]: the OutputGate's roles flag; while it reads true the worker writes nothing to Arena */
    void setHoldFlag(const std::atomic<bool>* flag);
    juce::var disconnect();
    void shutdown();
    bool isArmed() const;
    // Returns a read-only URL only for a clip in the current native snapshot.
    juce::String thumbnailUrl(const juce::String& clipId) const;

    // Pure scheduler operations are also used by the native regression tests.
    static bool windowActive(double start, double end, double position);
    static double advancePosition(double position, double elapsed, double rate,
                                  double duration, bool loop, double loopStart, double loopEnd);
    static juce::var sampleTrack(const juce::Array<juce::var>& samples, double rate,
                                bool step, double position, double duration);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace strukture
