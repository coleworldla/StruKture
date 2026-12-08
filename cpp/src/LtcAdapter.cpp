#include "LtcAdapter.h"

namespace strukture {

LtcAdapter::LtcAdapter() = default;
LtcAdapter::~LtcAdapter() { stop(); }

bool LtcAdapter::start() {
    mRunning = true;
    return true;
}

void LtcAdapter::stop() {
    mRunning = false;
}

bool LtcAdapter::latestSnapshot(SourceTimeSnapshot& snap) const {
    std::lock_guard<std::mutex> lock(mMutex);
    if (!mHasSnapshot) return false;
    snap = mSnapshot;
    return true;
}

void LtcAdapter::bridgeUpdate(const SourceTimeSnapshot& snap) {
    std::lock_guard<std::mutex> lock(mMutex);
    mSnapshot = snap;
    mSnapshot.setSourceName("LTC");
    mHasSnapshot = true;
}

} // namespace strukture
