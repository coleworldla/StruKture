// net/WriteAll.h - a whole reply down one juce::StreamingSocket, however the socket takes it [0.65.0].
//
// juce::StreamingSocket::read(..., false) leaves a socket non-blocking, and write() is one send(). Windows takes a reply of
// any size in it; a Mac takes what fits its buffer and says how much, so a big reply written once arrived cut short (NDI
// VIEWER's frames, the Notch link's lanes, the OSC viewer's snapshot).

#pragma once

#include <juce_core/juce_core.h>

namespace strukture::net {

/** false: the other side went, or did not take it all within `deadlineMs` */
inline bool writeAll(juce::StreamingSocket& socket, const juce::MemoryBlock& bytes, int deadlineMs) {
    const auto* p = static_cast<const char*>(bytes.getData());
    size_t left = bytes.getSize();
    const auto until = juce::Time::getMillisecondCounter() + static_cast<juce::uint32>(deadlineMs);
    while (left > 0) {
        if (juce::Time::getMillisecondCounter() >= until) return false;
        const int ready = socket.waitUntilReady(false, 100);
        if (ready < 0) return false;
        if (ready == 0) continue;
        const int n = socket.write(p, static_cast<int>(juce::jmin(left, static_cast<size_t>(64 * 1024))));
        if (n < 0) return false;
        p += n;
        left -= static_cast<size_t>(n);
    }
    return true;
}

} // namespace strukture::net
