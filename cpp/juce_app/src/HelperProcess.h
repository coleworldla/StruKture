// HelperProcess.h — a helper program and everything it starts, ended as one [0.64.0]: a PowerShell installer's pip goes with
// it, and nothing stays behind when StruKture itself ends. On Windows that is a job object; elsewhere it is JUCE's
// ChildProcess, whose kill() ends the program alone.

#pragma once

#include <juce_core/juce_core.h>

#include <memory>

namespace strukture {

#if ! JUCE_WINDOWS
using HelperProcess = juce::ChildProcess;
#else

/** as juce::ChildProcess (its output and errors on one pipe, no window) */
class HelperProcess {
public:
    HelperProcess();
    /** ends what still runs */
    ~HelperProcess();

    bool start(const juce::StringArray& arguments);
    bool isRunning() const;
    /** what it has written so far, at most `bytes`; 0 when nothing is waiting (JUCE's waits until `bytes` are there) */
    int readProcessOutput(void* dest, int bytes);
    /** ends it and everything it started; any thread */
    bool kill();
    /** ends it alone: what it started goes on by itself, also once this is gone */
    bool leaveChildren();
    juce::uint32 getExitCode() const;

private:
    struct Handles;
    std::unique_ptr<Handles> handles;

    JUCE_DECLARE_NON_COPYABLE(HelperProcess)
};

#endif

} // namespace strukture
