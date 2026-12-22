// net/NextConnection.h - a small server's accept that always comes back [0.64.0], so that whoever stops its thread can wait for
// it (stopThread(-1)). A thread whose time to stop runs out is ended by force: the locks it held are never given back.

#pragma once

#include <juce_core/juce_core.h>

#include <memory>

namespace strukture::net {

/** the listener's next connection, or null within 0.1 s: ask threadShouldExit() and call it again */
inline std::unique_ptr<juce::StreamingSocket> nextConnection(juce::StreamingSocket& listener) {
    const int ready = listener.waitUntilReady(true, 100);
    if (ready == 1) return std::unique_ptr<juce::StreamingSocket>(listener.waitForNextConnection());
    if (ready < 0) juce::Thread::sleep(20);   // closed, or an error: no spinning
    return nullptr;
}

} // namespace strukture::net
