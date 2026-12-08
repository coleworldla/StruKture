// NotchBridgeService.h - runs the bundled Notch helper (Helpers/notch/notch_bridge.py) for the NOTCH BRIDGE panel:
// inspect a Notch project, PREPARE a working copy for live testing, BAKE the lanes into a copy as native Notch
// keyframes, RENDER it with NotchRenderNodeCLI. Modelled on LightActExportService: the host owns a job folder, starts
// ONE fixed worker file with a Python interpreter (argument array, never a shell), reads the helper's one-line JSON
// progress from stdout and reports where result.json is. The page writes job.json into the folder (fsWriteText) and
// reads result.json back through the file route, so large lane data never crosses the bridge in a completion.

#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <memory>
#include <thread>

namespace strukture::notch {

class NotchBridgeService
{
public:
    NotchBridgeService();
    ~NotchBridgeService();

    // { ok, available, workerPath, python, reason }
    juce::var status(const juce::String& requestedPython) const;
    // { ok, jobId, dir } - a fresh folder under the system temp directory; the page writes job.json into it
    juce::var createJob();
    // { ok } / { ok: false, error } - command: inspect | prepare | bake | render
    juce::var start(const juce::String& jobId, const juce::String& command, const juce::String& requestedPython);
    // { ok, state: created|running|done|failed|cancelled, progress, stage, message, resultPath, exitCode, output }
    juce::var getStatus(const juce::String& jobId) const;
    juce::var cancel(const juce::String& jobId);

    static bool isSafeJobId(const juce::String& jobId);
    static bool isAllowedCommand(const juce::String& command);
    static bool isAllowedPythonCommand(const juce::String& command);
    static juce::String resolvePythonCommand(const juce::String& requested, juce::String& error);
    static juce::File resolveWorkerFile();
    // a file shipped beside the helper (Helpers/notch): "StruKture Link.js", "link_core.js"; a missing file when absent
    static juce::File shippedFile(const juce::String& name);
    static juce::StringArray buildArguments(const juce::String& python, const juce::File& worker,
                                            const juce::String& command, const juce::File& jobDir);
    // The last complete JSON progress line in `output`, as { progress, stage, ... } (void when none).
    static juce::var lastProgress(const juce::String& output);
    // a render can take hours; the other commands seconds (the deadline is a hang guard)
    static juce::int64 deadlineFor(const juce::String& command);

    // tests point the service at a worker beside them instead of Helpers/notch
    juce::File workerOverride;

private:
    struct Job
    {
        juce::String id;
        juce::File dir;
        mutable juce::CriticalSection lock;
        std::atomic_bool cancelRequested { false };
        std::atomic_bool finished { false };
        std::atomic_bool started { false };
        juce::int64 createdAtMs = 0;
        std::thread worker;
        std::unique_ptr<juce::ChildProcess> process;
        juce::String output;
        juce::String state { "created" };
        juce::String failure;
        int exitCode = -1;
        juce::int64 deadlineAtMs = 0;
    };

    juce::File root;
    mutable juce::CriticalSection jobsLock;
    juce::OwnedArray<Job> jobs;

    juce::File worker() const;
    Job* findJob(const juce::String& jobId) const;
    void pruneFinishedJobs();
    void run(Job& job, const juce::StringArray& arguments);

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NotchBridgeService)
};

} // namespace strukture::notch
