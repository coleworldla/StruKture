#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <functional>
#include <memory>
#include <thread>

#include "NativeHelperJobService.h"

class NativeStemSeparator {
public:
    explicit NativeStemSeparator(juce::File helperSpoolRoot = {});
    ~NativeStemSeparator();

    void setProjectFile(const juce::File& file);
    juce::File getProjectFile() const;

    juce::String startSeparation(const juce::File& audioFile,
                                 const juce::String& trackId,
                                 const juce::var& options);
    juce::var getStatus(const juce::String& jobId) const;
    juce::var cancel(const juce::String& jobId);
    juce::File getAssetsDir() const;
    juce::File getDefaultAssetsRoot() const;
    juce::var ensureDefaultAssetsRoot() const;
    juce::var ensureSongAssets(const juce::String& songName) const;
    juce::File getStemFileForJob(const juce::String& jobId, const juce::String& stemKey) const;
    juce::var revealAssets() const;
    juce::File getMdxModelsDir() const;
    juce::var listMdxModels() const;

    // Command construction is public so argument building stays unit-testable.
    juce::String buildCommand(const juce::String& pythonPath,
                              const juce::File& input,
                              const juce::File& outputDir,
                              const juce::File& cacheDir,
                              const juce::String& certFile,
                              const juce::String& model,
                              const juce::String& twoStems,
                              const juce::File& localModelRepo = {},
                              const juce::String& device = {}) const;
    // device: "cuda", "mps" or "cpu" passes Demucs -d (GPU STEMS, 0.52.2); anything else leaves Demucs to choose
    juce::StringArray buildArguments(const juce::String& pythonPath,
                                     const juce::File& input,
                                     const juce::File& outputDir,
                                     const juce::File& cacheDir,
                                     const juce::String& certFile,
                                     const juce::String& model,
                                     const juce::String& twoStems,
                                     const juce::File& localModelRepo = {},
                                     const juce::String& device = {}) const;
    juce::String buildMdxCommand(const juce::String& pythonPath,
                                 const juce::File& input,
                                 const juce::File& outputDir,
                                 const juce::File& modelsDir,
                                 const juce::String& modelFilename) const;
    juce::StringArray buildMdxArguments(const juce::String& pythonPath,
                                        const juce::File& input,
                                        const juce::File& outputDir,
                                        const juce::File& modelsDir,
                                        const juce::String& modelFilename) const;
    /** DeFormer: Helpers/strukture_deformer.py with the stem engine's Python, on the NVIDIA GPU (it has no CPU run). */
    juce::StringArray buildDeformerArguments(const juce::String& pythonPath,
                                             const juce::File& script,
                                             const juce::File& home,
                                             const juce::String& model,
                                             const juce::File& input,
                                             const juce::File& outputDir) const;
    /** The file and SHA-256 of an installed DeFormer model ("deformer-m", "deformer-s"), from the deformer.json that
        INSTALL DEFORMER left in `home`; false when it names no such model. */
    static bool deformerModel(const juce::File& home, const juce::String& model, juce::String& fileName, juce::String& sha256);
    /** What a running process prints, a whole line at a time (its line end included) and as soon as it is written, until
        the process ends; `onOutput` is called for everything that arrives: the process is alive. */
    static void readProcessLines(juce::ChildProcess& process,
                                 const std::function<void()>& onOutput,
                                 const std::function<void(const juce::String&)>& onLine);
    static double progressFromProcessOutput(const juce::String& output, double fallbackProgress01);
    static juce::String stageFromProcessOutput(const juce::String& output);
    static juce::String localDemucsModelKey(const juce::String& filename);
    static bool localDemucsModelChecksumMatches(const juce::String& filename,
                                                const juce::String& sha256);
    static bool sourceIdentityMatches(const juce::File& file,
                                      const juce::String& expectedSha256);
    /** Write one channel of `input` as a mono 24-bit WAV (clients put timecode on the other side);
        `channel` is 0 (left) or 1 (right), clamped to the file's channel count. */
    static bool writeChannelAsMonoWav(const juce::File& input, const juce::File& output, int channel, juce::String& error, int bitDepth = 24);

private:
    struct Job {
        juce::String id;
        juce::String trackId;
        juce::File audioFile;
        juce::File projectFile;
        juce::File assetsDir;
        juce::File trackDir;
        juce::File sourceFile;
        juce::String requestedSourceSha256;
        juce::File stemsDir;
        juce::File workingStemsDir;
        mutable juce::CriticalSection lock;
        std::atomic_bool cancelRequested { false };
        std::thread worker;
        std::unique_ptr<juce::ChildProcess> process;
        juce::String state { "queued" };
        juce::String message { "Queued" };
        juce::String processOutput;
        double progress01 = 0.0;
        int64_t startedAtMs = 0;
        std::atomic<int64_t> lastOutputAtMs { 0 };
        int64_t stallTimeoutMs = 10 * 60 * 1000LL;
        int64_t deadlineAtMs = 0;
        juce::var result;
    };

    mutable juce::CriticalSection jobsLock;
    mutable juce::CriticalSection startLock;
    mutable juce::CriticalSection projectLock;
    juce::OwnedArray<Job> jobs;
    juce::File currentProjectFile;
    strukture::helpers::NativeHelperJobService helperJobs;

    Job* findJob(const juce::String& jobId) const;
    void pruneFinishedJobs();
    void runJob(Job& job, juce::var options);
    void setProgress(Job& job, const juce::String& state, double progress01, const juce::String& message);
    bool cancellationRequested(const Job& job) const;
    static juce::StringArray requiredStemKeys(const juce::String& backend,
                                              const juce::String& model,
                                              const juce::String& twoStems);
    juce::String resolveDemucsPython(const juce::String& requestedPython) const;
    bool pythonCanImportDemucs(const juce::String& pythonPath, juce::String* output = nullptr) const;
    juce::String resolveMdxPython(const juce::String& requestedPython) const;
    bool pythonCanImportAudioSeparator(const juce::String& pythonPath, juce::String* output = nullptr) const;
    juce::String resolvePythonCertFile(const juce::String& pythonPath) const;

    juce::File resolveAssetsDir(const juce::File& projectFile) const;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NativeStemSeparator)
};
