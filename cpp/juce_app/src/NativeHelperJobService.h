#pragma once

#include <juce_core/juce_core.h>

namespace strukture::helpers
{

class NativeHelperJobService
{
public:
    explicit NativeHelperJobService(juce::File spoolRoot = {});

    juce::String createJob(const juce::String& type,
                           const juce::File& sourceFile,
                           const juce::var& options,
                           int64_t deadlineAfterMs = 6 * 60 * 60 * 1000LL,
                           juce::String* boundSourceSha256 = nullptr);
    juce::var getStatus(const juce::String& jobId) const;
    bool updateStatus(const juce::String& jobId,
                      const juce::String& state,
                      double progress01,
                      const juce::String& message,
                      const juce::String& stage = {}) const;
    bool completeJob(const juce::String& jobId,
                     const juce::var& typedResult,
                     const juce::Array<juce::File>& outputFiles) const;
    bool failJob(const juce::String& jobId,
                 const juce::String& message,
                 const juce::String& code = "helper_failed") const;
    bool requestCancellation(const juce::String& jobId) const;
    bool isCancellationRequested(const juce::String& jobId) const;
    bool validateCompletedJob(const juce::String& jobId, juce::String& error) const;
    bool rejectCompletedJob(const juce::String& jobId,
                            const juce::String& message,
                            const juce::String& code = "result_validation_failed") const;
    bool reconcileCompletedCancellation(const juce::String& jobId,
                                        const juce::String& message = "Job cancelled before result acceptance") const;
    int recoverStaleJobs(int64_t staleAfterMs) const;

    juce::File getSpoolRoot() const;
    juce::File getJobDirectory(const juce::String& jobId) const;

    static bool isSafeIdentifier(const juce::String& value);
    static juce::String sha256File(const juce::File& file);

private:
    juce::File spoolRoot;
    mutable juce::CriticalSection ioLock;

    static juce::DynamicObject::Ptr object(std::initializer_list<std::pair<juce::Identifier, juce::var>> props);
    static juce::String sha256Text(const juce::String& text);
    static bool isTerminalState(const juce::String& state);
    static juce::var readJson(const juce::File& file);
    static bool writeJsonAtomic(const juce::File& file, const juce::var& value);
    juce::File confinedJobDirectory(const juce::String& jobId) const;
    int pruneOldestTerminalJobsForCapacityLocked() const;
};

} // namespace strukture::helpers
