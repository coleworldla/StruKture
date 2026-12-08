// LightActExportService.h - runs the bundled LightAct helper (Helpers/lightact/strukture_lightact.py)
// for the page: saved-project catalog, graph bindings, static Notch block profiles and the
// backup-then-copy export transaction (docs/LIGHTACT_EXPORT.md).
//
// The host's part is deliberately small. It owns a job folder, writes the page's request into it,
// starts ONE fixed worker file with a Python interpreter (argument array, never a shell), reads the
// helper's one-line JSON progress from stdout, and reports where the result file is. Everything
// that matters about a LightAct project - validation, the native encoding, the publication - is
// the helper's, so there is one native adapter and it is the one that was measured.
//
// Large data never crosses the bridge in a completion: the page writes the staged package into
// the job folder through fsWriteText and reads result.json back through the file route.

#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <memory>
#include <thread>

namespace strukture::lightact {

class LightActExportService
{
public:
    LightActExportService();
    ~LightActExportService();

    // { ok, available, workerPath, python, reason }
    juce::var status(const juce::String& requestedPython) const;
    // { ok, jobId, dir } - a fresh folder under the system temp directory
    juce::var createJob();
    // { ok } / { ok: false, error } - `request` is the JSON object the helper reads; values of the
    // form { "$file": "name" } are replaced by that file's path inside the job folder
    juce::var start(const juce::String& jobId, const juce::var& request, const juce::String& requestedPython);
    // { ok, state: created|running|done|failed|cancelled, progress, stage, message, resultPath, exitCode, output }
    juce::var getStatus(const juce::String& jobId) const;
    juce::var cancel(const juce::String& jobId);
    // Starts LightAct with -project "<path>" (the documented form; a bare file name does not open it).
    // Never closes or restarts a running instance and never starts playback.
    juce::var openProject(const juce::String& lightactExe, const juce::String& projectPath) const;

    static bool isSafeJobId(const juce::String& jobId);
    static bool isAllowedCommand(const juce::String& command);
    static bool isAllowedPythonCommand(const juce::String& command);
    static juce::String resolvePythonCommand(const juce::String& requested, juce::String& error);
    static juce::File resolveWorkerFile();
    static juce::StringArray buildArguments(const juce::String& python, const juce::File& worker, const juce::File& jobDir);
    // Replaces { "$file": "x" } values by paths inside jobDir; refuses names that leave the folder.
    static juce::var resolveRequest(const juce::var& request, const juce::File& jobDir, juce::String& error);
    // The last complete JSON progress line in `output`, as { progress, stage, message } (void when none).
    static juce::var lastProgress(const juce::String& output);

    // tests point the service at a helper beside them: a test executable is no app bundle, and on macOS the
    // service looks inside one (Contents/Resources/Helpers/lightact)
    juce::File workerOverride;

private:
    juce::File worker() const;
    struct Job
    {
        juce::String id;
        juce::File dir;
        mutable juce::CriticalSection lock;
        std::atomic_bool cancelRequested { false };
        std::atomic_bool finished { false };
        std::atomic_bool started { false };
        int64_t createdAtMs = 0;
        std::thread worker;
        std::unique_ptr<juce::ChildProcess> process;
        juce::String output;
        juce::String state { "created" };
        juce::String failure;
        int exitCode = -1;
        int64_t deadlineAtMs = 0;
    };

    juce::File root;
    mutable juce::CriticalSection jobsLock;
    juce::OwnedArray<Job> jobs;

    Job* findJob(const juce::String& jobId) const;
    void pruneFinishedJobs();
    void run(Job& job, const juce::StringArray& arguments);

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(LightActExportService)
};

} // namespace strukture::lightact
