// ProDJLinkAdapter.h — interface stub for Pioneer Pro DJ Link.
//
// v0.1 ships only the interface shape so the rest of the plugin can compile
// against it. The actual implementation arrives in v0.3 — it will need a
// background thread doing UDP I/O on:
//   - port 50000 (announce / device discovery)
//   - port 50001 (beat packets)
//   - port 50002 (status packets)
// then expose the latest player state per device id back to the cook thread
// via a lock-free snapshot.
//
// Reference protocol implementations to adapt:
//   - https://github.com/EvanPurkhiser/prolink-go (Go, MIT — cleanest port target)
//   - https://github.com/Deep-Symmetry/crate-digger (Java, EPL — protocol spec)

#pragma once

#include "SourceSnapshot.h"

#include <cstdint>
#include <mutex>
#include <string>

namespace strukture {

struct ProDJLinkPlayerSnapshot {
    int     deviceId      = 0;       // 1..4 in standard CDJ setup
    bool    online        = false;
    bool    playing       = false;
    bool    onAir         = false;
    bool    master        = false;
    double  bpm           = 0.0;
    double  pitchPct      = 0.0;     // -100..+100
    double  positionSec   = 0.0;     // playhead within current track
    int64_t beatNumber    = 0;       // monotonically increasing beat counter
    int     beatInBar     = 0;       // 1..4
    char    deviceName[32]= {0};
};

class ProDJLinkAdapter {
public:
    ProDJLinkAdapter();
    ~ProDJLinkAdapter();

    // Start the discovery + listen threads. Safe to call repeatedly; no-op
    // if already running. v0.1: stub returns false.
    bool start();
    void stop();

    bool isRunning() const { return mRunning; }

    // Number of players currently announced on the LAN.
    int  playerCount() const;

    // Read the latest snapshot for a given device id (1..4). Returns false
    // and zeros snap on miss.
    bool snapshotForDevice(int deviceId, ProDJLinkPlayerSnapshot& snap) const;
    bool latestSourceSnapshot(SourceTimeSnapshot& snap) const;
    void bridgeUpdateSnapshot(const SourceTimeSnapshot& snap);

private:
    bool mRunning = false;
    mutable std::mutex mMutex;
    SourceTimeSnapshot mLatestSnapshot;
    bool mHasLatestSnapshot = false;
    // [v0.3] background thread + UDP sockets + per-device snapshot cache live here.
};

} // namespace strukture
