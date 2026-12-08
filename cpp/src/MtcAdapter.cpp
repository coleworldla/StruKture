#include "MtcAdapter.h"

namespace strukture {

MtcAdapter::MtcAdapter() = default;
MtcAdapter::~MtcAdapter() { stop(); }

bool MtcAdapter::start() {
    mRunning = true;
    return true;
}

void MtcAdapter::stop() {
    mRunning = false;
}

bool MtcAdapter::latestSnapshot(SourceTimeSnapshot& snap) const {
    std::lock_guard<std::mutex> lock(mMutex);
    if (!mHasSnapshot) return false;
    snap = mSnapshot;
    return true;
}

void MtcAdapter::bridgeUpdate(const SourceTimeSnapshot& snap) {
    std::lock_guard<std::mutex> lock(mMutex);
    mSnapshot = snap;
    mSnapshot.setSourceName("MTC");
    mHasSnapshot = true;
}

} // namespace strukture
