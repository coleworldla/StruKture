// What the host tells the splash while StruKture starts [0.62.0]: a step began, a step failed, the interface is ready.
// MainComponent holds one (the splash) until boot-done, then lets go of it; from then on it behaves as before.
#pragma once

#include <juce_core/juce_core.h>
#include <string_view>

namespace strukture::boot {

struct BootListener {
    virtual ~BootListener() = default;
    /** A step of kBootSteps began (forward only: an earlier or unknown id is ignored). */
    virtual void bootStep(std::string_view id) = 0;
    /** A real error before boot-done: recoverable clears when a later step starts; fatal holds until RELOAD. */
    virtual void bootFailed(const juce::String& reason, bool recoverable) = 0;
    /** The interface is ready (the start screen, or a project that opened by itself). */
    virtual void bootDone() = 0;
};

} // namespace strukture::boot
