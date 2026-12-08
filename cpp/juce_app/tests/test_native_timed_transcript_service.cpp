#include "../src/NativeTimedTranscriptService.h"

#include <iostream>

using namespace juce;

namespace
{
bool expect(bool condition, const char* message)
{
    if (! condition)
        std::cerr << message << "\n";
    return condition;
}
}

int main()
{
    bool ok = true;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python"), "python command rejected") && ok;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python3"), "python3 command rejected") && ok;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python3.11"), "versioned python command rejected") && ok;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python.exe"), "python executable rejected") && ok;
    ok = expect(! NativeTimedTranscriptService::isAllowedPythonCommand("cmd.exe"), "non-Python executable accepted") && ok;
    ok = expect(! NativeTimedTranscriptService::isAllowedPythonCommand("python -c"), "Python command string accepted") && ok;

    const auto root = File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture Helper Test");
    const File worker = root.getChildFile("Helpers").getChildFile("strukture_helper_worker.py");
    const File job = root.getChildFile("Helper Jobs").getChildFile("timed_transcript_test");
#if JUCE_WINDOWS
    const String defaultPythonCommand("python");
#else
    const String defaultPythonCommand("python3");
#endif
    const auto arguments = NativeTimedTranscriptService::buildWorkerArguments(
        defaultPythonCommand, worker, job);
    ok = expect(arguments.size() == 4, "worker argument count changed") && ok;
    ok = expect(arguments[0] == defaultPythonCommand, "platform Python command was not preserved") && ok;
    ok = expect(arguments[1] == worker.getFullPathName(), "worker path was not preserved as one argument") && ok;
    ok = expect(arguments[2] == "--job-dir", "fixed job-dir flag missing") && ok;
    ok = expect(arguments[3] == job.getFullPathName(), "job directory was not preserved as one argument") && ok;
    ok = expect(NativeTimedTranscriptService::shouldInterruptForCancellation(true),
                "accepted durable cancellation must interrupt the worker") && ok;
    ok = expect(! NativeTimedTranscriptService::shouldInterruptForCancellation(false),
                "rejected terminal cancellation must not bypass completed-result validation") && ok;

    if (! ok)
        return 1;
    std::cout << "test_native_timed_transcript_service passed\n";
    return 0;
}
