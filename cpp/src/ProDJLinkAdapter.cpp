// ProDJLinkAdapter.cpp — v0.1 stub. Real protocol comes in v0.3.

#include "ProDJLinkAdapter.h"

#include <cstring>

namespace strukture {

ProDJLinkAdapter::ProDJLinkAdapter() = default;
ProDJLinkAdapter::~ProDJLinkAdapter() { stop(); }

bool ProDJLinkAdapter::start() {
    // [v0.3] open UDP sockets on 50000/50001/50002, spin up listener thread.
    return false;
}

void ProDJLinkAdapter::stop() {
    mRunning = false;
}

int ProDJLinkAdapter::playerCount() const {
    return 0;
}

bool ProDJLinkAdapter::snapshotForDevice(int /*deviceId*/, ProDJLinkPlayerSnapshot& snap) const {
    std::memset(&snap, 0, sizeof(snap));
    return false;
}

bool ProDJLinkAdapter::latestSourceSnapshot(SourceTimeSnapshot& snap) const {
    std::lock_guard<std::mutex> lock(mMutex);
    if (!mHasLatestSnapshot) return false;
    snap = mLatestSnapshot;
    return true;
}

void ProDJLinkAdapter::bridgeUpdateSnapshot(const SourceTimeSnapshot& snap) {
    std::lock_guard<std::mutex> lock(mMutex);
    mLatestSnapshot = snap;
    mLatestSnapshot.setSourceName("Pro DJ Link");
    mHasLatestSnapshot = true;
}

} // namespace strukture
