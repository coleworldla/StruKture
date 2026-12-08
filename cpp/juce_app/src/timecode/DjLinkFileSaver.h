#pragma once

// DECK HISTORY › SAVE: copy a track's audio file off the player it was loaded from (its USB stick or SD card, over the
// player's NFS file server) into a folder of StruKture's, one job at a time on its own thread, with progress and a stop.
// A track whose file path is not known yet (a history entry from before) asks the player's database for it first.

#include "timecode/ProDjLinkNfs.h"

#include <juce_core/juce_core.h>

#include <atomic>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <vector>

namespace strukture::timecode::djlink {

class FileSaver : private juce::Thread {
public:
    struct Request {
        /** the player the track was loaded from (its media is shared from there) */
        juce::String ip;
        int sourcePlayer = 0;
        /** 2 SD · 3 USB */
        int slot = 0;
        int trackType = 1;
        uint32_t rekordboxId = 0;
        /** on the player's media ("/Contents/…"); empty: asked of the player's database first */
        juce::String filePath;
        juce::File folder;
        /** the saved file's name without its extension (the extension is the original file's) */
        juce::String name;
        juce::String title;
    };

    struct Job {
        int id = 0;
        juce::String title;
        /** queued · running · done · failed · stopped */
        juce::String state = "queued";
        juce::int64 done = 0;
        juce::int64 total = 0;
        /** where it was saved (done) */
        juce::String path;
        juce::String filePath;
        juce::String error;
    };

    using PathLookup = std::function<bool(const Request&, juce::String& filePath, juce::String& error)>;
    using Fetch = std::function<bool(const juce::String& ip, const juce::String& mountPath, const juce::String& filePath,
                                     const juce::File& destination, const nfs::Progress& progress, juce::String& error)>;

    explicit FileSaver(PathLookup lookup, Fetch fetch = {});
    ~FileSaver() override;

    /** Queue a copy; its job id (0: refused — error says why). */
    int start(Request request, juce::String& error);
    /** Every job of this run, newest last. */
    std::vector<Job> jobs() const;
    /** Stop a queued or running copy (the partial file is removed). */
    bool cancel(int id);

    /** "Artist - Title" made safe for a file name (no path separators or reserved characters). */
    static juce::String safeName(const juce::String& name);
    /** `folder/name.ext`, or `name (2).ext` … when that is taken. */
    static juce::File freeFile(const juce::File& folder, const juce::String& name, const juce::String& extension);

private:
    void run() override;
    Job* findLocked(int id);

    PathLookup lookup;
    Fetch fetch;
    mutable std::mutex mutex;
    std::deque<std::pair<int, Request>> queue;
    std::vector<Job> history;
    int nextId = 1;
    std::atomic<int> stopId { 0 };
    juce::WaitableEvent wake;
};

} // namespace strukture::timecode::djlink
