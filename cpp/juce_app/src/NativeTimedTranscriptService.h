#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <memory>
#include <thread>

#include "NativeHelperJobService.h"

class NativeTimedTranscriptService
{
public:
    NativeTimedTranscriptService();
    ~NativeTimedTranscriptService();

    juce::String start(const juce::File& sourceAudio,
                       const juce::var& options,
                       juce::String& error);
    juce::var getStatus(const juce::String& jobId) const;
    juce::var cancel(const juce::String& jobId);

    static bool isAllowedPythonCommand(const juce::String& command);
    static juce::StringArray buildWorkerArguments(const juce::String& pythonCommand,
                                                   const juce::File& workerFile,
                                                   const juce::File& jobDirectory);
    static bool shouldInterruptForCancellation(bool durableCancellationAccepted);
    /** The page's options, checked and bounded: what the worker is asked. Void, with `error` set, when they are refused. */
    static juce::var sanitizedOptions(const juce::var& options, juce::String& error);

private:
    struct Job
    {
        juce::String id;
        mutable juce::CriticalSection lock;
        std::atomic_bool cancelRequested { false };
        std::thread worker;
        std::unique_ptr<juce::ChildProcess> process;
        juce::String processOutput;
        int64_t deadlineAtMs = 0;
    };

    mutable juce::CriticalSection jobsLock;
    mutable juce::CriticalSection startLock;
    juce::OwnedArray<Job> jobs;
    strukture::helpers::NativeHelperJobService helperJobs;

    Job* findJob(const juce::String& jobId) const;
    void pruneFinishedJobs();
    static juce::File resolveWorkerFile();
    static juce::String resolvePythonCommand(const juce::var& options, juce::String& error);
    bool validateTranscriptResult(const juce::String& jobId, juce::String& error) const;
    void run(Job& job, const juce::String& pythonCommand, const juce::File& workerFile);

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NativeTimedTranscriptService)
};
