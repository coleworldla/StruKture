// ProjectPackageService.h - one-file project packages (<Show>.strukpkg): a zip the page plans and the host writes.
//
// A StruKture project is a .struk that POINTS at its songs: the audio stays wherever it was picked, the song's work
// and caches live in this machine's song library. To move a show to another computer all of that has to travel
// together, and it is far too big for the bridge (audio, stems) - so the page decides WHAT goes WHERE
// (frontend/src/engine/projectPackage.ts: the entries of a package, the destinations of an import) and this service
// does the bytes: it zips a list of files and texts, lists a package, reads a small text entry, and extracts named
// entries to absolute destinations. Jobs run on their own thread, report progress and can be cancelled.
//
// Safety, because a package comes from somewhere else:
//   - an entry name is a relative forward-slash path: no drive, no leading slash, no backslash, no "." / ".." part
//     (isSafeEntryName) - checked when a package is written AND for every name asked for when one is read;
//   - an extraction writes ONLY to the destinations the page passed, each an absolute path without ".." - the
//     names inside the archive never choose a location; a symbolic-link entry is refused;
//   - nothing is ever overwritten: an existing destination is reported as skipped; a file is written beside its
//     place and renamed when complete;
//   - JUCE's zip is zip32: a package over ~3.9 GB is refused before anything is written, with the size.

#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <memory>
#include <thread>

namespace strukture::package {

class ProjectPackageService
{
public:
    ProjectPackageService() = default;
    ~ProjectPackageService();

    // entries: [{ name, src } | { name, text }] (+ level 0..9, default 0 for src - media does not shrink - and 6 for text)
    // -> { ok, jobId } / { ok:false, error }. destPath ends in .strukpkg, or .dfx for a song's Notch project [0.48.0].
    juce::var createStart(const juce::String& destPath, const juce::var& entries);
    // mapping: [{ name, dst }] -> { ok, jobId } / { ok:false, error }
    juce::var extractStart(const juce::String& packagePath, const juce::var& mapping);
    // { ok, state: running|done|failed|cancelled, progress 0..1, message, error, files, bytes, skipped:[dst...], path }
    juce::var status(const juce::String& jobId) const;
    juce::var cancel(const juce::String& jobId);
    // { ok, entries:[{ name, size }], bytes }
    juce::var list(const juce::String& packagePath) const;
    // { ok, text } - small entries only (the manifest); larger ones are extracted and read through the file route
    juce::var readText(const juce::String& packagePath, const juce::String& name, int maxBytes = 512 * 1024) const;

    static bool isSafeEntryName(const juce::String& name);
    static bool isSafeAbsolutePath(const juce::String& path);
    static constexpr juce::int64 maxPackageBytes = 3900LL * 1024 * 1024;

private:
    struct Job
    {
        juce::String id;
        std::thread worker;
        std::atomic_bool cancelRequested { false };
        std::atomic_bool finished { false };
        std::atomic<double> progress { 0.0 };
        mutable juce::CriticalSection lock;
        juce::String state { "running" };
        juce::String message, error, path;
        juce::StringArray skipped;
        int files = 0;
        juce::int64 bytes = 0;
    };

    mutable juce::CriticalSection jobsLock;
    juce::OwnedArray<Job> jobs;

    Job* findJob(const juce::String& jobId) const;
    Job& newJob();
    void pruneFinishedJobs();
    static juce::var failure(const juce::String& error);

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(ProjectPackageService)
};

} // namespace strukture::package
