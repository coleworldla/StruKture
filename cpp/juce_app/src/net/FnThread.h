// net/FnThread.h - a thread around one function: the UNREAL and SHOTZ bridges' and BACKUP's [0.64.0; one class each before].

#pragma once

#include <juce_core/juce_core.h>

#include <functional>
#include <utility>

namespace strukture::net {

class FnThread : public juce::Thread {
public:
    FnThread(const juce::String& name, std::function<void(FnThread&)> body) : juce::Thread(name), fn(std::move(body)) {}
    /** waits as long as it takes: juce::Thread's own destructor does too, but by then run() and `fn` are gone - a low-priority
     *  thread that a busy computer had not started within 3 s ended the app with a pure virtual call [0.64.0] */
    ~FnThread() override { stopThread(-1); }
    void run() override { fn(*this); }

private:
    std::function<void(FnThread&)> fn;
};

} // namespace strukture::net
