// KillWatch.h — a test fails when a thread is ended by force [0.64.0]. juce::Thread::stopThread(ms) does that once its time
// is up, which happens on a computer at full load. The locks the thread held are then never given back; with Windows'
// loader lock among them the program hangs at its next thread start or LoadLibrary. The app waits as long as it takes
// (stopThread(-1)) for threads that all look for their stop at least every half second or so.

#pragma once

#include <juce_core/juce_core.h>

#include <cstdlib>
#include <iostream>

struct KillWatch final : juce::Logger {
    KillWatch() { setCurrentLogger(this); }
    ~KillWatch() override { setCurrentLogger(nullptr); }
    void logMessage(const juce::String& message) override {
        if (! message.contains("killing thread by force")) return;
        std::cerr << "FAIL: a thread was ended by force (stopThread ran out of time)" << std::endl;
        std::_Exit(1);   // before it is ended: nothing hangs
    }
};
