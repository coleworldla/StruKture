#pragma once

#include "SourceSnapshot.h"

#include <atomic>
#include <mutex>
#include <thread>

namespace strukture {

class ArtnetAdapter {
public:
    ArtnetAdapter();
    ~ArtnetAdapter();

    bool start();
    void stop();
    bool isRunning() const { return mRunning.load(); }

    bool latestSnapshot(SourceTimeSnapshot& snap) const;
    void bridgeUpdate(const SourceTimeSnapshot& snap);

private:
    void run();

    std::atomic<bool>    mRunning { false };
    std::thread          mThread;
    mutable std::mutex   mMutex;
    SourceTimeSnapshot   mSnapshot;
    bool                 mHasSnapshot = false;
};

} // namespace strukture
