#pragma once

#include "SourceSnapshot.h"

#include <mutex>

namespace strukture {

class MtcAdapter {
public:
    MtcAdapter();
    ~MtcAdapter();

    bool start();
    void stop();
    bool isRunning() const { return mRunning; }

    bool latestSnapshot(SourceTimeSnapshot& snap) const;
    void bridgeUpdate(const SourceTimeSnapshot& snap);

private:
    bool                mRunning = false;
    mutable std::mutex  mMutex;
    SourceTimeSnapshot  mSnapshot;
    bool                mHasSnapshot = false;
};

} // namespace strukture
