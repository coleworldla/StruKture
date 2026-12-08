// StageLinQAdapter.cpp — v0.1 stub.

#include "StageLinQAdapter.h"

#include <cstring>

namespace strukture {

StageLinQAdapter::StageLinQAdapter() = default;
StageLinQAdapter::~StageLinQAdapter() { stop(); }

bool StageLinQAdapter::start() { return false; }
void StageLinQAdapter::stop()  { mRunning = false; }
int  StageLinQAdapter::deckCount() const { return 0; }

bool StageLinQAdapter::snapshotForDeck(int /*deckIndex*/, StageLinQDeckSnapshot& snap) const {
    std::memset(&snap, 0, sizeof(snap));
    return false;
}

bool StageLinQAdapter::latestSourceSnapshot(SourceTimeSnapshot& snap) const {
    std::lock_guard<std::mutex> lock(mMutex);
    if (!mHasLatestSnapshot) return false;
    snap = mLatestSnapshot;
    return true;
}

void StageLinQAdapter::bridgeUpdateSnapshot(const SourceTimeSnapshot& snap) {
    std::lock_guard<std::mutex> lock(mMutex);
    mLatestSnapshot = snap;
    mLatestSnapshot.setSourceName("StageLinQ");
    mHasLatestSnapshot = true;
}

} // namespace strukture
