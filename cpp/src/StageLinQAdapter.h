// StageLinQAdapter.h — interface stub for Denon StageLinQ.
//
// v0.1 ships only the interface shape. v0.3 implementation will mirror the
// adapter pattern used by ProDJLinkAdapter — background thread does the UDP
// announce / TCP service negotiation, exposes per-deck snapshots to the
// cook thread via a lock-free read.
//
// Reference protocol: https://github.com/icedream/go-stagelinq

#pragma once

#include "SourceSnapshot.h"

#include <cstdint>
#include <mutex>

namespace strukture {

struct StageLinQDeckSnapshot {
    int     deckIndex     = 0;       // 1..4 typically
    bool    online        = false;
    bool    playing       = false;
    bool    onAir         = false;
    double  bpm           = 0.0;
    double  pitchPct      = 0.0;
    double  positionSec   = 0.0;
    char    deviceName[32]= {0};
    char    trackTitle[64]= {0};
    char    trackArtist[64]= {0};
};

class StageLinQAdapter {
public:
    StageLinQAdapter();
    ~StageLinQAdapter();

    bool start();
    void stop();
    bool isRunning() const { return mRunning; }

    int  deckCount() const;
    bool snapshotForDeck(int deckIndex, StageLinQDeckSnapshot& snap) const;
    bool latestSourceSnapshot(SourceTimeSnapshot& snap) const;
    void bridgeUpdateSnapshot(const SourceTimeSnapshot& snap);

private:
    bool mRunning = false;
    mutable std::mutex mMutex;
    SourceTimeSnapshot mLatestSnapshot;
    bool mHasLatestSnapshot = false;
};

} // namespace strukture
