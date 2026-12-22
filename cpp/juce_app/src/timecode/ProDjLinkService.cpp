#include "timecode/ProDjLinkService.h"

// Protocol behaviour follows the public DJ Link Ecosystem Analysis (Deep Symmetry):
// https://djl-analysis.deepsymmetry.org/ — packet layouts live in ProDjLinkPackets.cpp,
// the database server in ProDjLinkDbClient.cpp.

#include <algorithm>
#include <array>
#include <cmath>

using namespace juce;

namespace strukture::timecode {
using namespace djlink;

namespace {
/** players keep-alive every ~2 s; ten seconds of silence = gone (what the players themselves wait) */
constexpr double kDeviceTimeoutMs = 10000.0;
/** startup packets go out 300 ms apart */
constexpr double kStepMs = 300.0;
constexpr double kKeepAliveMs = 1500.0;
/** a CDJ-3000 sends its position every 30 ms: older than this and the beat clock takes over */
constexpr double kPositionFreshMs = 1500.0;
constexpr double kOnAirFreshMs = 3000.0;
constexpr size_t kTrackCacheMax = 64;
constexpr size_t kMetadataQueueMax = 16;

double nowMs() { return Time::getMillisecondCounterHiRes(); }

/**
 * A CDJ-3000's position packet against the one before it [0.42.0]: between them the deck stood, played on at its pitch or
 * anything between (a stop, a start), or — playing back (reverse, a jog back) — went back by as much, the packets lost
 * between included; anywhere else, by more than kJumpSec, it jumped (a hot cue, a loop wrap, a beat jump, CUE, a needle
 * search). DECK SYNC's snapshot carries the last jump, so BEAT GATES land where it landed, and the motion the packets show
 * (Deck::motion): BEAT GATES' deck clock plays as the newer of it and the status's last change says, as the status can say a
 * PLAY, a PAUSE or a CUE up to 200 ms late.
 */
void notePosition(ProDjLinkService::Deck& deck, double playheadSec, double atMs) {
    const double rate = std::max(0.0, 1.0 + deck.positionPitchPercent / 100.0);
    const double gap = std::max(0.0, atMs - deck.positionAtMs) / 1000.0;
    const double ran = gap * rate;
    const double step = playheadSec - deck.playheadSec;
    // playing back, the packets lost since the last one went back as far as the deck played back meanwhile
    const double back = deck.motion < 0 ? std::max(0.0, gap - ProDjLinkService::kPositionPacketSec) * rate : 0.0;
    const bool jumped = step < -ProDjLinkService::kJumpSec - back || step > ran + ProDjLinkService::kJumpSec;
    if (jumped) {
        ++deck.jump.seq;
        // run on only while the packets moved on: a deck that stood (a CUE its status has not told) or went back did not
        deck.jump.fromSec = deck.playheadSec + (deck.motion > 0 ? ran : 0.0);
        deck.jump.toSec = playheadSec;
        deck.jump.atMs = atMs;
    }
    // three quarters of the run (of one packet's at most: a late packet is no stop) — a CDJ pauses at once, so the packet that
    // straddles a pause moved less than that unless the pause came in the last quarter before it: a pause is seen within one
    // packet, while a packet's millisecond rounding never stops a playing deck or starts a stood one. A jump's own packet
    // says nothing of how the deck moves from where it landed: it keeps the motion before it (still playing, still standing)
    const double least = std::max(0.002, 0.75 * std::min(gap, ProDjLinkService::kPositionPacketSec) * rate);
    const int motion = jumped ? deck.motion : step >= least ? 1 : step <= -least ? -1 : 0;
    if (motion != deck.motion) {
        deck.motion = motion;
        deck.motionAtMs = atMs;
    }
}

String trackKey(const String& ip, int player, int slot, int type, uint32_t id) {
    return ip + "/" + String(player) + "/" + String(slot) + "/" + String(type) + "/" + String(static_cast<int64>(id));
}

class LambdaThread final : public Thread {
public:
    LambdaThread(const String& name, std::function<void(Thread&)> fn) : Thread(name), body(std::move(fn)) {}
    void run() override { body(*this); }
private:
    std::function<void(Thread&)> body;
};
} // namespace

ProDjLinkService::ProDjLinkService()
    : Thread("StruKture Pro DJ Link") {
    fetcher = [](const db::TrackRequest& request, db::TrackMetadata& out, String& error) {
        return db::fetchTrack(request, out, error);
    };
    cueFetcher = [](const db::TrackRequest& request, uint8_t skip, db::CueList& out, String& error, const std::function<bool()>& giveWay) {
        return db::fetchCues(request, skip, out, error, 1500, 6000, giveWay);
    };
}

int ProDjLinkService::cueCount(const Track& track) {
    // a read that got no list (failed, every tier skipped, silent or empty) is "no cue list", never "no cues" [0.40.0]
    return track.cues && track.cues->source.isNotEmpty() ? static_cast<int>(track.cues->cues.size()) : -1;
}

uint8_t ProDjLinkService::CueTiers::silent() const {
    uint8_t bits = 0;
    for (size_t i = 0; i < silentTracks.size(); ++i)
        if (silentTracks[i] >= kCueSilentTracks) bits = static_cast<uint8_t>(bits | (1u << i));
    return bits;
}

ProDjLinkService::~ProDjLinkService() {
    stop();
    for (auto& thread : retiredThreads) thread->stopThread(-1);
}

void ProDjLinkService::configure(const Config& config) {
    std::lock_guard<std::mutex> lock(mutex);
    const bool changed = config.join != cfg.join || config.deviceNumber != cfg.deviceNumber
        || config.interfaceIp != cfg.interfaceIp || config.metadata != cfg.metadata;
    cfg = config;
    cfg.deviceNumber = std::clamp(cfg.deviceNumber, 0, 6);
    if (!changed || phase == Phase::off) return;
    // start over from listening: a new number or adapter is announced from the beginning
    phase = cfg.join ? Phase::listening : Phase::observing;
    phaseStep = 0;
    claimDevice = 0;
    haveIdentity = false;
    runtimeStatus.joined = false;
    runtimeStatus.ourDevice = 0;
    // nothing queued runs with the number just given up, or once StruKture only listens or reads no details [0.40.0]
    dropJobsLocked(cfg.metadata ? String("StruKture reads track details once it has joined the DJ Link network")
                                : String("track details are switched off"));
    setMessageLocked(cfg.join ? String::fromUTF8("joining the DJ Link network…") : "listening only (StruKture sends nothing)");
}

ProDjLinkService::Config ProDjLinkService::config() const {
    std::lock_guard<std::mutex> lock(mutex);
    return cfg;
}

bool ProDjLinkService::running() const {
    return isThreadRunning();
}

// BACKUP [0.43.0], G5: the backstop under TimecodeEngineManager's listen-only config - it holds from the instant the gate
// flips, whatever thread is slow to re-configure
void ProDjLinkService::setTalkHold(const std::atomic<bool>* flag) { talkHold.store(flag); }

bool ProDjLinkService::talkHeld() const noexcept {
    const auto* flag = talkHold.load(std::memory_order_relaxed);
    return flag != nullptr && flag->load(std::memory_order_relaxed);
}

void ProDjLinkService::start() {
    if (isThreadRunning()) return;
    retiredThreads.erase(std::remove_if(retiredThreads.begin(), retiredThreads.end(),
                                        [](const std::unique_ptr<Thread>& t) { return !t->isThreadRunning(); }),
                         retiredThreads.end());

    auto announces = std::make_unique<DatagramSocket>(true);
    auto beats = std::make_unique<DatagramSocket>(true);
    auto statuses = std::make_unique<DatagramSocket>(true);
    for (auto* socket : { announces.get(), beats.get(), statuses.get() }) socket->setEnablePortReuse(true);
    if (!announces->bindToPort(kAnnouncePort) || !beats->bindToPort(kBeatPort) || !statuses->bindToPort(kStatusPort)) {
        std::lock_guard<std::mutex> lock(mutex);
        runtimeStatus.state = "error";
        runtimeStatus.error = "Could not bind Pro DJ Link UDP ports 50000-50002 (is other DJ Link software running on this computer?)";
        return;
    }

    {
        std::lock_guard<std::mutex> lock(mutex);
        announceSocket = std::move(announces);
        beatSocket = std::move(beats);
        statusSocket = std::move(statuses);
        runtimeStatus = Status {};
        deckMap.clear();
        mixerOnAirAtMs = 0.0;
        runtimeStatus.state = "scanning";
        phase = cfg.join ? Phase::listening : Phase::observing;
        phaseStep = 0;
        claimDevice = 0;
        haveIdentity = false;
        testMode = false;
        setMessageLocked(cfg.join ? String::fromUTF8("waiting for a DJ Link device…") : "listening only (StruKture sends nothing)");
    }
    metadataThread = std::make_unique<LambdaThread>("StruKture DJ Link metadata", [this](Thread& thread) {
        while (!thread.threadShouldExit())
            if (!processMetadataOnce()) metadataWake.wait(250);
    });
    metadataThread->startThread(Priority::low);
    startThread(Priority::high);
}

void ProDjLinkService::stop() {
    signalThreadShouldExit();
    if (metadataThread) {
        metadataThread->signalThreadShouldExit();
        metadataWake.signal();
    }
    {
        std::lock_guard<std::mutex> lock(mutex);
        for (auto* socket : { announceSocket.get(), beatSocket.get(), statusSocket.get() })
            if (socket) socket->shutdown();
    }
    stopThread(-1);   // its loop never blocks
    // a worker inside a fetch can take up to its timeout to come back: retire it instead of waiting,
    // so whoever stops the service (the timecode manager, under its lock) never stalls the generator
    if (metadataThread) {
        if (metadataThread->isThreadRunning()) retiredThreads.push_back(std::move(metadataThread));
        metadataThread.reset();
    }
    std::lock_guard<std::mutex> lock(mutex);
    announceSocket.reset();
    beatSocket.reset();
    statusSocket.reset();
    runtimeStatus = Status {};
    deckMap.clear();
    metadataQueue.clear();
    cueQueue.clear();
    cueTiers.clear();
    noteQueuesLocked();
    // the next start may face other players and other sticks: nothing cached survives a stop
    trackCache.clear();
    cacheOrder.clear();
    failures.clear();
    mediaState.clear();
    phase = Phase::off;
    claimDevice = 0;
    haveIdentity = false;
}

ProDjLinkService::Status ProDjLinkService::status() const {
    std::lock_guard<std::mutex> lock(mutex);
    Status out = runtimeStatus;
    // the cue tiers each player is no longer asked for (DECK SYNC's LOG and get_decks say so) [0.40.0]
    for (auto& device : out.devices)
        for (const auto& [key, tiers] : cueTiers)
            if (tiers.player == device.playerId) device.cueSilent = static_cast<uint8_t>(device.cueSilent | tiers.silent());
    return out;
}

std::vector<ProDjLinkService::Deck> ProDjLinkService::decks() const {
    std::lock_guard<std::mutex> lock(mutex);
    std::vector<Deck> out;
    out.reserve(deckMap.size());
    for (const auto& [player, deck] : deckMap) out.push_back(deck);
    return out;
}

double ProDjLinkService::positionAt(const Deck& deck, double atMs) {
    if (deck.hasPosition && atMs - deck.positionAtMs < kPositionFreshMs) {
        // CDJ-3000: the playhead itself, advanced by the pitch since the packet
        double seconds = deck.playheadSec;
        if (deck.playing) seconds += std::max(0.0, atMs - deck.positionAtMs) / 1000.0 * (1.0 + deck.positionPitchPercent / 100.0);
        return std::max(0.0, seconds);
    }
    if (deck.anchorBeat >= 1) {
        const auto& grid = deck.track.beatSec;
        const double bpm = deck.trackBpm > 0.0 ? deck.trackBpm : deck.track.bpm;
        double beatStart = 0.0;
        double beatLength = bpm > 0.0 ? 60.0 / bpm : 0.5;
        if (deck.anchorBeat <= grid.size()) {
            // rekordbox's beat grid: exact beat times, tempo changes included
            beatStart = grid[deck.anchorBeat - 1];
            if (deck.anchorBeat < grid.size()) beatLength = grid[deck.anchorBeat] - beatStart;
        } else if (bpm > 0.0) {
            beatStart = (deck.anchorBeat - 1) * 60.0 / bpm;
        } else {
            return 0.0;
        }
        double seconds = beatStart;
        if (deck.playing && deck.anchorAtMs > 0.0) {
            const double advanced = std::max(0.0, atMs - deck.anchorAtMs) / 1000.0 * std::max(0.0, deck.pitch);
            // a missed beat packet must not run the clock away: at most two beats past the anchor
            seconds += std::min(advanced, std::max(0.05, beatLength) * 2.0);
        }
        return std::max(0.0, seconds);
    }
    return 0.0;
}

std::optional<ProDjLinkService::Frame> ProDjLinkService::latestFrame(int playerId) const {
    std::lock_guard<std::mutex> lock(mutex);
    const auto found = deckMap.find(playerId);
    if (found == deckMap.end()) return {};
    const Deck& deck = found->second;
    double anchor = deck.statusAtMs;
    if (deck.hasPosition) anchor = std::max(anchor, deck.positionAtMs);
    if (deck.anchorBeat >= 1) anchor = std::max(anchor, deck.anchorAtMs);
    Frame frame;
    frame.playerId = deck.player;
    frame.trackId = deck.track.rekordboxId;
    frame.beat = deck.beat;
    frame.sequence = static_cast<uint32_t>(runtimeStatus.statusPacketCount + runtimeStatus.beatPacketCount + runtimeStatus.positionPacketCount);
    frame.bpm = deck.effectiveBpm > 0.0 ? deck.effectiveBpm : deck.trackBpm * deck.pitch;
    if (frame.bpm <= 0.0) frame.bpm = deck.trackBpm;
    frame.seconds = positionAt(deck, anchor);
    frame.playing = deck.playing;
    frame.synced = deck.synced;
    frame.master = deck.master;
    frame.receivedAtMs = anchor;
    return frame;
}

std::optional<ProDjLinkService::Track> ProDjLinkService::trackOn(int playerId) const {
    std::lock_guard<std::mutex> lock(mutex);
    const auto found = deckMap.find(playerId);
    if (found == deckMap.end()) return {};
    return found->second.track;
}

String ProDjLinkService::trackTitle(int playerId) const {
    std::lock_guard<std::mutex> lock(mutex);
    const auto found = deckMap.find(playerId);
    if (found == deckMap.end() || found->second.track.title.isEmpty()) return {};
    const auto& track = found->second.track;
    return track.artist.isNotEmpty() ? track.artist + String::fromUTF8(" — ") + track.title : track.title;
}

bool ProDjLinkService::parseAnnouncement(const uint8_t* data, size_t size, const String& senderIp, Device& device, String& error) {
    Announce announce;
    if (!parseAnnounce(data, size, announce, error)) return false;
    if (announce.kind != AnnounceKind::keepAlive) {
        error = "invalid Pro DJ Link announcement";
        return false;
    }
    if (announce.device <= 0 || announce.device > 0x7f) {
        error = "invalid Pro DJ Link player id";
        return false;
    }
    device.playerId = announce.device;
    device.deviceType = announce.deviceType;
    device.name = announce.name;
    device.ipAddress = senderIp.isNotEmpty() ? senderIp : ipToString(announce.ip);
    return true;
}

bool ProDjLinkService::parseStatusPacket(const uint8_t* data, size_t size, Frame& frame, String& error) {
    CdjStatus status;
    if (!parseCdjStatus(data, size, status, error)) return false;
    frame.playerId = status.device;
    frame.trackId = status.rekordboxId;
    frame.beat = status.beat;
    frame.sequence = status.packetCounter;
    frame.bpm = status.trackBpm;
    frame.playing = status.playing;
    frame.synced = status.synced;
    frame.master = status.master;
    frame.seconds = status.beat > 0 && status.trackBpm > 0.0 ? (status.beat - 1) * 60.0 / status.trackBpm : 0.0;
    return true;
}

// ---- ingest

bool ProDjLinkService::injectPacketForTest(const uint8_t* data, size_t size, int destinationPort, const String& senderIp, double receivedAtMs) {
    return ingestPacket(data, size, destinationPort, senderIp, receivedAtMs);
}

void ProDjLinkService::noteOtherLocked(const uint8_t* data, size_t size, int port, int type, const String& ip, double atMs) {
    const size_t n = std::min(size, kOtherBytes);
    String name;
    for (size_t i = 0x0b; i < std::min<size_t>(size, 0x1f) && data[i] != 0; ++i) name += static_cast<juce_wchar>(data[i]);
    name = name.trim();
    const String key = String(port) + ":" + String(type) + ":" + name + ":" + ip;
    auto it = others.find(key);
    if (it == others.end()) {
        if (others.size() >= kOtherKinds) return;
        OtherPacket fresh;
        fresh.port = port;
        fresh.type = type;
        fresh.name = name;
        fresh.ip = ip;
        fresh.first.assign(data, data + n);
        it = others.emplace(key, std::move(fresh)).first;
    }
    OtherPacket& p = it->second;
    ++p.count;
    p.lastAtMs = atMs;
    p.last.assign(data, data + n);
    for (size_t i = 0; i < n; ++i) {
        if (i < p.first.size() && p.first[i] == data[i]) continue;
        if (p.changed.size() >= 256 || std::find(p.changed.begin(), p.changed.end(), static_cast<int>(i)) != p.changed.end()) continue;
        p.changed.push_back(static_cast<int>(i));
    }
}

std::vector<ProDjLinkService::OtherPacket> ProDjLinkService::otherPackets(bool reset) {
    std::lock_guard<std::mutex> lock(mutex);
    std::vector<OtherPacket> out;
    out.reserve(others.size());
    for (const auto& [key, packet] : others) out.push_back(packet);
    if (reset) others.clear();
    return out;
}

bool ProDjLinkService::ingestPacket(const uint8_t* data, size_t size, int destinationPort, const String& senderIp, double atMs) {
    const int type = packetType(data, size);
    if (type < 0) return false;
    String error;
    std::lock_guard<std::mutex> lock(mutex);
    // DECK FADERS [0.59.11]: every packet on 50001 / 50002 but a player's own status, beat and position is kept — the
    // mixer's, to find where it sends its channel faders
    if ((destinationPort == kStatusPort && type != 0x0a) || (destinationPort == kBeatPort && type != 0x28 && type != 0x0b))
        noteOtherLocked(data, size, destinationPort, type, senderIp, atMs);

    if (destinationPort == kAnnouncePort) {
        Announce announce;
        if (!parseAnnounce(data, size, announce, error)) return false;
        ingestAnnounceLocked(announce, senderIp, atMs);
    } else if (destinationPort == kStatusPort) {
        if (type == 0x0a) {
            CdjStatus status;
            if (!parseCdjStatus(data, size, status, error)) return false;
            ingestStatusLocked(status, senderIp, atMs);
            ++runtimeStatus.statusPacketCount;
        } else if (type == 0x29) {
            MixerStatus mixer;
            if (!parseMixerStatus(data, size, mixer, error)) return false;
            runtimeStatus.mixerPresent = true;
            runtimeStatus.mixerName = mixer.name;
        } else {
            return false;
        }
    } else if (destinationPort == kBeatPort) {
        if (type == 0x28) {
            BeatPacket beat;
            if (!parseBeatPacket(data, size, beat, error)) return false;
            ++runtimeStatus.beatPacketCount;
            // the mixer's metronome beats (device 21) belong to no deck
            if (beat.device > 0 && beat.device <= 0x10) {
                Deck& deck = deckLocked(beat.device, senderIp);
                deck.lastSeenMs = atMs;
                if (deck.anchorBeat >= 1) {
                    ++deck.anchorBeat;
                    deck.anchorAtMs = atMs;
                }
                deck.pitch = beat.pitch;
                if (beat.trackBpm > 0.0) deck.trackBpm = beat.trackBpm;
                deck.beatInBar = beat.beatInBar;
            }
        } else if (type == 0x0b) {
            PositionPacket position;
            if (!parsePositionPacket(data, size, position, error)) return false;
            Deck& deck = deckLocked(position.device, senderIp);
            deck.lastSeenMs = atMs;
            const double playheadSec = position.playheadMs / 1000.0;
            // a jump or a move on the same track [0.42.0]. A packet of another length is another track whose status is not
            // here yet (once it is, hasPosition starts the comparison again); one of the same length can read as a jump, but
            // a load stands the deck, so its motion keeps BEAT GATES' clock closed until it plays and the status re-keys it
            if (deck.hasPosition && position.trackLengthSec == deck.trackLengthSec) {
                notePosition(deck, playheadSec, atMs);
            } else if (deck.motion != 0) {
                deck.motion = 0;
                deck.motionAtMs = atMs;
            }
            deck.hasPosition = true;
            deck.playheadSec = playheadSec;
            deck.positionAtMs = atMs;
            deck.positionPitchPercent = position.pitchPercent;
            deck.effectiveBpm = position.effectiveBpm;
            deck.trackLengthSec = position.trackLengthSec;
            ++runtimeStatus.positionPacketCount;
        } else if (type == 0x03) {
            OnAirPacket onAir;
            if (!parseOnAirPacket(data, size, onAir, error)) return false;
            mixerOnAir = onAir.onAir;
            mixerOnAirAtMs = atMs;
            runtimeStatus.mixerPresent = true;
            for (auto& [player, deck] : deckMap) refreshOnAirLocked(deck, atMs);
        } else {
            return false;
        }
    } else {
        return false;
    }
    runtimeStatus.lastPacketAtMs = atMs;
    if (runtimeStatus.state != "error") runtimeStatus.state = "online";
    return true;
}

ProDjLinkService::Deck& ProDjLinkService::deckLocked(int player, const String& ip) {
    Deck& deck = deckMap[player];
    deck.player = player;
    if (ip.isNotEmpty()) deck.ip = ip;
    return deck;
}

void ProDjLinkService::refreshOnAirLocked(Deck& deck, double atMs) {
    const bool wasOnAir = deck.onAir;
    if (mixerOnAirAtMs > 0.0 && atMs - mixerOnAirAtMs < kOnAirFreshMs && deck.player >= 1 && deck.player <= 6) {
        deck.onAir = mixerOnAir[static_cast<size_t>(deck.player - 1)];
        deck.onAirFromMixer = true;
    } else {
        deck.onAir = deck.onAirFlag;
        deck.onAirFromMixer = false;
    }
    if (deck.onAir && !wasOnAir) deck.onAirSinceMs = atMs;
    if (!deck.onAir) deck.onAirSinceMs = 0.0;
}

void ProDjLinkService::ingestAnnounceLocked(const Announce& announce, const String& senderIpIn, double atMs) {
    ++runtimeStatus.announcementCount;
    const String senderIp = senderIpIn.isNotEmpty() ? senderIpIn : (announce.hasIp ? ipToString(announce.ip) : String());
    // our own broadcasts come back to us
    if (haveIdentity && senderIp == ipToString(self.ip)) return;

    if (announce.kind == AnnounceKind::keepAlive && announce.device > 0 && announce.device <= 0x7f) {
        auto found = std::find_if(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [&](const Device& d) {
            return d.playerId == announce.device;
        });
        Device device { announce.device, announce.deviceType, announce.name, senderIp, atMs };
        if (found == runtimeStatus.devices.end()) runtimeStatus.devices.push_back(device);
        else *found = device;
        std::sort(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [](const Device& a, const Device& b) {
            return a.playerId < b.playerId;
        });
    }

    // A real player wants (or holds) the number we use: give it up at once.
    const bool claiming = phase == Phase::stage2 || phase == Phase::final || phase == Phase::joined;
    if (claiming && claimDevice > 0 && announce.device == claimDevice) {
        const bool takes = announce.kind == AnnounceKind::conflict
            || announce.kind == AnnounceKind::keepAlive
            || announce.kind == AnnounceKind::claimStage2
            || announce.kind == AnnounceKind::claimFinal;
        if (takes) {
            if (announce.kind != AnnounceKind::keepAlive && announce.kind != AnnounceKind::conflict) {
                // remember the claim until its keep-alives arrive, so the next pick skips it
                runtimeStatus.devices.push_back(Device { announce.device, 1, announce.name, senderIp, atMs });
            }
            yieldDeviceLocked(announce.device, announce.name.isNotEmpty() ? announce.name : senderIp, atMs);
        }
    }
}

void ProDjLinkService::ingestStatusLocked(const CdjStatus& status, const String& senderIp, double atMs) {
    Deck& deck = deckLocked(status.device, senderIp);
    deck.name = status.name;
    deck.lastSeenMs = atMs;
    // other media in a slot = other rekordbox ids (they restart at 1 on every stick): forget what was cached for it
    const auto media = mediaState.find(status.device);
    if (media != mediaState.end()) {
        if (media->second.first != status.usbState) purgeCacheLocked(status.device, 3);
        if (media->second.second != status.sdState) purgeCacheLocked(status.device, 2);
    }
    mediaState[status.device] = { status.usbState, status.sdState };
    const bool wasPlaying = deck.playing;
    deck.playing = status.playing;
    deck.playState = status.playState;
    deck.master = status.master;
    deck.synced = status.synced;
    deck.onAirFlag = status.onAir;
    deck.pitch = status.pitch;
    deck.trackBpm = status.trackBpm;
    deck.beatInBar = status.beatInBar;

    if (status.beat == 0) {
        deck.anchorBeat = 0;
    } else if (status.beat != deck.anchorBeat) {
        // a status sent just before the beat packet that moved the anchor is not a jump back
        const bool stale = status.beat + 1 == deck.anchorBeat && atMs - deck.anchorAtMs < 300.0;
        if (!stale) {
            deck.anchorBeat = status.beat;
            deck.anchorAtMs = atMs;
        }
    } else if (!status.playing) {
        deck.anchorAtMs = atMs;
    }
    deck.beat = status.beat;
    deck.statusAtMs = atMs;

    if (deck.playing && !wasPlaying) deck.playingSinceMs = atMs;
    if (!deck.playing) deck.playingSinceMs = 0.0;
    if (deck.playing != wasPlaying) deck.playingChangedAtMs = atMs;
    refreshOnAirLocked(deck, atMs);

    const bool sameTrack = deck.track.rekordboxId == status.rekordboxId && deck.track.sourcePlayer == status.sourcePlayer
        && deck.track.slot == status.slot && deck.track.trackType == status.trackType;
    if (!sameTrack) {
        Track track;
        track.sourcePlayer = status.sourcePlayer;
        track.slot = status.slot;
        track.trackType = status.trackType;
        track.rekordboxId = status.rekordboxId;
        deck.track = track;
        deck.hasPosition = false;
        requestMetadataLocked(deck);
    }

    auto known = std::find_if(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [&](const Device& d) { return d.playerId == status.device; });
    if (known != runtimeStatus.devices.end()) {
        known->lastPacketAtMs = atMs;
        if (senderIp.isNotEmpty()) known->ipAddress = senderIp;
    } else {
        runtimeStatus.devices.push_back(Device { status.device, 1, status.name, senderIp, atMs });
        std::sort(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [](const Device& a, const Device& b) {
            return a.playerId < b.playerId;
        });
    }
}

void ProDjLinkService::pruneStaleLocked(double atMs) {
    lastTickMs = atMs;
    auto& devices = runtimeStatus.devices;
    for (const auto& device : devices)
        if (device.lastPacketAtMs > 0.0 && atMs - device.lastPacketAtMs > kDeviceTimeoutMs) {
            purgeCacheLocked(device.playerId, 0);
            mediaState.erase(device.playerId);
        }
    devices.erase(std::remove_if(devices.begin(), devices.end(), [atMs](const Device& device) {
        return device.lastPacketAtMs > 0.0 && atMs - device.lastPacketAtMs > kDeviceTimeoutMs;
    }), devices.end());
    for (auto it = deckMap.begin(); it != deckMap.end();) {
        if (it->second.lastSeenMs > 0.0 && atMs - it->second.lastSeenMs > kDeviceTimeoutMs) it = deckMap.erase(it);
        else ++it;
    }
    retryFailedLocked(atMs);
    for (auto& [player, deck] : deckMap) refreshOnAirLocked(deck, atMs);
    if (mixerOnAirAtMs > 0.0 && atMs - mixerOnAirAtMs > kDeviceTimeoutMs) {
        mixerOnAirAtMs = 0.0;
        runtimeStatus.mixerPresent = false;
    }
    if (devices.empty() && deckMap.empty()) {
        if (runtimeStatus.state != "error") runtimeStatus.state = "scanning";
        // nobody left to talk to (cable out, players off): stop announcing until someone returns
        if (phase != Phase::off && phase != Phase::observing && phase != Phase::listening) {
            phase = Phase::listening;
            phaseStep = 0;
            claimDevice = 0;
            haveIdentity = false;
            runtimeStatus.joined = false;
            runtimeStatus.ourDevice = 0;
            setMessageLocked(String::fromUTF8("waiting for a DJ Link device…"));
        }
    }
}

// ---- announcer

bool ProDjLinkService::pickInterfaceLocked() {
    const NetInterface* chosen = nullptr;
    if (cfg.interfaceIp.isNotEmpty()) {
        for (const auto& net : interfaces)
            if (ipToString(net.ip) == cfg.interfaceIp) chosen = &net;
        if (chosen == nullptr) {
            setMessageLocked("the network adapter " + cfg.interfaceIp + " is not up");
            return false;
        }
    } else {
        for (const auto& device : runtimeStatus.devices) {
            std::array<uint8_t, 4> peer {};
            if (!ipFromString(device.ipAddress, peer)) continue;
            if ((chosen = interfaceFor(interfaces, peer)) != nullptr) break;
        }
        if (chosen == nullptr) {
            setMessageLocked("DJ Link devices heard, but no network adapter is on their subnet");
            return false;
        }
    }
    self.ip = chosen->ip;
    self.mac = chosen->hasMac ? chosen->mac : std::array<uint8_t, 6> {};
    broadcast = chosen->broadcast;
    haveIdentity = true;
    runtimeStatus.interfaceIp = ipToString(chosen->ip);
    runtimeStatus.interfaceName = chosen->name;
    return true;
}

int ProDjLinkService::chooseDeviceLocked() const {
    const String ours = haveIdentity ? ipToString(self.ip) : String();
    auto taken = [&](int number) {
        return std::any_of(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [&](const Device& d) {
            return d.playerId == number && d.ipAddress != ours;
        });
    };
    if (cfg.deviceNumber >= 1 && cfg.deviceNumber <= 6) return taken(cfg.deviceNumber) ? 0 : cfg.deviceNumber;
    // 4 → 1 first: players count up from 1, so the numbers a DJ adds next stay free; the database
    // server only answers numbers 1-4 on older players. 5 and 6 exist on CDJ-3000 networks.
    for (int number : { 4, 3, 2, 1, 5, 6 })
        if (!taken(number)) return number;
    return 0;
}

void ProDjLinkService::yieldDeviceLocked(int takenBy, const String& byName, double atMs) {
    runtimeStatus.joined = false;
    runtimeStatus.ourDevice = 0;
    // the queued jobs carry the number just given up: they go, and are asked again once StruKture holds another [0.40.0]
    dropJobsLocked("StruKture reads track details once it has joined the DJ Link network");
    if (cfg.deviceNumber != 0) {
        phase = Phase::observing;
        claimDevice = 0;
        setMessageLocked("player number " + String(takenBy) + " belongs to " + byName + String::fromUTF8(" — StruKture only listens now (choose another number)"));
        return;
    }
    claimDevice = chooseDeviceLocked();
    if (claimDevice == 0) {
        phase = Phase::observing;
        setMessageLocked(String::fromUTF8("every player number is in use — StruKture only listens now"));
        return;
    }
    phase = Phase::stage2;
    phaseStep = 0;
    nextSendAtMs = atMs;
    setMessageLocked(byName + " took player " + String(takenBy) + String::fromUTF8(" — moving to ") + String(claimDevice));
}

std::vector<std::vector<uint8_t>> ProDjLinkService::tickAnnouncerLocked(double atMs) {
    std::vector<std::vector<uint8_t>> out;
    if (phase == Phase::off || phase == Phase::observing) return out;
    if (!cfg.join) {
        phase = Phase::observing;
        setMessageLocked("listening only (StruKture sends nothing)");
        return out;
    }
    if (phase == Phase::listening) {
        if (!interfacesFixed && atMs - lastInterfaceScanMs > 5000.0) {
            interfaces = listNetInterfaces();
            lastInterfaceScanMs = atMs;
        }
        if (runtimeStatus.devices.empty()) {
            setMessageLocked(String::fromUTF8("waiting for a DJ Link device…"));
            return out;
        }
        if (!pickInterfaceLocked()) return out;
        claimDevice = chooseDeviceLocked();
        if (claimDevice == 0) {
            phase = Phase::observing;
            setMessageLocked(cfg.deviceNumber != 0
                ? "player number " + String(cfg.deviceNumber) + String::fromUTF8(" is in use — StruKture only listens now (choose another number)")
                : String::fromUTF8("every player number is in use — StruKture only listens now"));
            return out;
        }
        phase = Phase::initial;
        phaseStep = 0;
        nextSendAtMs = atMs;
        setMessageLocked("joining as player " + String(claimDevice) + String::fromUTF8("…"));
    }
    if (atMs < nextSendAtMs) return out;

    const auto peers = static_cast<uint8_t>(std::min<size_t>(runtimeStatus.devices.size() + 1, 0xff));
    switch (phase) {
        case Phase::initial: out.push_back(buildInitialAnnouncement(self)); break;
        case Phase::stage1: out.push_back(buildClaimStage1(self, static_cast<uint8_t>(phaseStep + 1))); break;
        case Phase::stage2: out.push_back(buildClaimStage2(self, static_cast<uint8_t>(claimDevice), static_cast<uint8_t>(phaseStep + 1), cfg.deviceNumber == 0)); break;
        case Phase::final: out.push_back(buildClaimFinal(self, static_cast<uint8_t>(claimDevice), static_cast<uint8_t>(phaseStep + 1))); break;
        case Phase::joined:
            out.push_back(buildKeepAlive(self, static_cast<uint8_t>(claimDevice), peers));
            nextSendAtMs = atMs + kKeepAliveMs;
            return out;
        case Phase::off:
        case Phase::listening:
        case Phase::observing:
            return out;
    }
    nextSendAtMs = atMs + kStepMs;
    if (++phaseStep < 3) return out;
    phaseStep = 0;
    if (phase == Phase::initial) phase = Phase::stage1;
    else if (phase == Phase::stage1) phase = Phase::stage2;
    else if (phase == Phase::stage2) phase = Phase::final;
    else if (phase == Phase::final) {
        phase = Phase::joined;
        runtimeStatus.joined = true;
        runtimeStatus.ourDevice = claimDevice;
        setMessageLocked("joined as player " + String(claimDevice) + " on " + runtimeStatus.interfaceName
                         + " (" + runtimeStatus.interfaceIp + ")");
        // tracks loaded before we joined can be read now, and the cues of a track read while StruKture could not ask for them
        for (auto& [player, deck] : deckMap)
            if (deck.track.state == "unavailable" || deck.track.state == "none" || (deck.track.state == "ok" && deck.track.cueState.isEmpty()))
                requestMetadataLocked(deck);
    }
    return out;
}

void ProDjLinkService::setMessageLocked(const String& message) {
    runtimeStatus.message = message;
}

// ---- metadata

String ProDjLinkService::sourceIpLocked(const Deck& deck) const {
    for (const auto& device : runtimeStatus.devices)
        if (device.playerId == deck.track.sourcePlayer && device.ipAddress.isNotEmpty()) return device.ipAddress;
    return deck.track.sourcePlayer == deck.player ? deck.ip : String();
}

void ProDjLinkService::requestMetadataLocked(Deck& deck) {
    Track& track = deck.track;
    if (track.rekordboxId == 0 || track.trackType == 0 || track.slot == 0) {
        track.state = "none";
        return;
    }
    const String sourceIp = sourceIpLocked(deck);
    track.key = trackKey(sourceIp, track.sourcePlayer, track.slot, track.trackType, track.rekordboxId);
    if (const auto cached = trackCache.find(track.key); cached != trackCache.end()) {
        const Track keep = track;
        track = cached->second;
        track.sourcePlayer = keep.sourcePlayer;
        track.slot = keep.slot;
        track.trackType = keep.trackType;
        track.rekordboxId = keep.rekordboxId;
        track.key = keep.key;
        // loaded again: a cue read that failed, got no list or left a tier out (skipped, or not answered in time) is read
        // again with every tier asked — the cached copy is never the last word on a read that went wrong [0.40.0]
        if (cfg.metadata && runtimeStatus.joined && runtimeStatus.ourDevice >= 1 && sourceIp.isNotEmpty() && cueReadIncomplete(track)) {
            auto job = pendingForLocked(deck, sourceIp);
            job.askAll = true;
            track.cueState = "pending";
            cached->second.cueState = "pending";
            enqueueCuesLocked(job);
        }
        return;
    }
    if (!cfg.metadata) {
        track.state = "unavailable";
        track.error = "track details are switched off";
        return;
    }
    if (!runtimeStatus.joined || runtimeStatus.ourDevice < 1) {
        track.state = "unavailable";
        track.error = "StruKture reads track details once it has joined the DJ Link network";
        return;
    }
    if (sourceIp.isEmpty()) {
        track.state = "unavailable";
        track.error = "the player the track came from is not on the network";
        return;
    }
    if (track.trackType != 1 && track.trackType != 2) {
        track.state = "unavailable";
        track.error = "no track details for this kind of media";
        return;
    }
    track.state = "fetching";
    track.error.clear();
    const bool queued = std::any_of(metadataQueue.begin(), metadataQueue.end(), [&](const Pending& p) { return p.key == track.key; });
    if (!queued) {
        if (metadataQueue.size() >= kMetadataQueueMax) {
            const String dropped = metadataQueue.front().key;
            metadataQueue.pop_front();
            auto& failure = failures[dropped];
            failure.retryAtMs = lastTickMs + 1000.0;
            for (auto& [player, other] : deckMap)
                if (other.track.key == dropped) { other.track.state = "failed"; other.track.error = "too many tracks loading at once"; }
        }
        metadataQueue.push_back(pendingForLocked(deck, sourceIp));
        noteQueuesLocked();
        metadataWake.signal();
    }
}

ProDjLinkService::Pending ProDjLinkService::pendingForLocked(const Deck& deck, const String& sourceIp) const {
    const Track& track = deck.track;
    db::TrackRequest request;
    request.playerIp = sourceIp;
    request.ourDevice = runtimeStatus.ourDevice;
    request.slot = track.slot;
    request.trackType = track.trackType;
    request.rekordboxId = track.rekordboxId;
    const bool threeBand = deck.name.containsIgnoreCase("CDJ-3000")
        || std::any_of(runtimeStatus.devices.begin(), runtimeStatus.devices.end(), [&](const Device& d) {
               return d.playerId == track.sourcePlayer && d.name.containsIgnoreCase("CDJ-3000");
           });
    request.preferThreeBand = threeBand;
    String sourceName;
    for (const auto& device : runtimeStatus.devices)
        if (device.playerId == track.sourcePlayer) sourceName = device.name;
    return Pending { track.key, request, track.sourcePlayer, sourceIp + "|" + sourceName, false };
}

void ProDjLinkService::noteQueuesLocked() {
    detailsWaiting.store(!metadataQueue.empty(), std::memory_order_relaxed);
}

bool ProDjLinkService::cueReadIncomplete(const Track& track) {
    if (track.cueState == "pending") return false;          // on its way already
    if (track.cueState.isEmpty()) return true;              // never asked (StruKture could not ask when its details came)
    if (!track.cues || track.cues->source.isEmpty()) return true;   // failed, or no list at all
    // a tier above the one that answered was skipped or not answered in time: the read may have missed the full list
    const auto& source = track.cues->source;
    const uint8_t above = source == "ext" ? 0 : source == "std" ? db::kCueTierExt : static_cast<uint8_t>(db::kCueTierExt | db::kCueTierStd);
    return ((track.cues->skippedTiers | track.cues->unansweredTiers) & above) != 0;
}

void ProDjLinkService::dropJobsLocked(const String& why) {
    for (const auto& job : metadataQueue)
        for (auto& [player, deck] : deckMap)
            if (deck.track.key == job.key && deck.track.state == "fetching") { deck.track.state = "unavailable"; deck.track.error = why; }
    for (const auto& job : cueQueue) {
        // not asked after all: asked again once StruKture has joined (the join's re-request) or the track is loaded again
        if (const auto cached = trackCache.find(job.key); cached != trackCache.end() && cached->second.cueState == "pending")
            cached->second.cueState.clear();
        for (auto& [player, deck] : deckMap)
            if (deck.track.key == job.key && deck.track.cueState == "pending") deck.track.cueState.clear();
    }
    metadataQueue.clear();
    cueQueue.clear();
    noteQueuesLocked();
}

void ProDjLinkService::rememberCueTiersLocked(const Pending& job, const djlink::db::CueList& list) {
    auto& tiers = cueTiers[job.silenceKey];
    tiers.player = job.sourcePlayer;
    for (size_t i = 0; i < tiers.silentTracks.size(); ++i) {
        const auto bit = static_cast<uint8_t>(1u << i);
        if ((list.askedTiers & bit) == 0) continue;
        if ((list.silentTiers & bit) != 0) {
            // nothing back in a whole budget: counted once a track, skipped after kCueSilentTracks tracks in a row
            if (tiers.lastSilentKey[i] != job.key) { tiers.lastSilentKey[i] = job.key; ++tiers.silentTracks[i]; }
        } else if ((list.unansweredTiers & bit) == 0) {
            // it answered — with the list, or with another reply type: whatever was remembered of it is over. Another reply
            // type is never remembered as "the player has no such list": it can be about this track (a file rekordbox has not
            // analysed), and the next track asks it again for one quick round trip [0.40.0]
            tiers.silentTracks[i] = 0;
            tiers.lastSilentKey[i].clear();
        }
        // slow (part of an answer, a budget cut short) or a lost connection: never remembered
    }
}

void ProDjLinkService::forgetCueTiersLocked(int player) {
    for (auto it = cueTiers.begin(); it != cueTiers.end();) {
        if (it->second.player == player) it = cueTiers.erase(it);
        else ++it;
    }
}

void ProDjLinkService::applyTrackLocked(const String& key, const Track& result) {
    if (result.state == "ok") {
        if (trackCache.find(key) == trackCache.end()) {
            cacheOrder.push_back(key);
            if (cacheOrder.size() > kTrackCacheMax) {
                trackCache.erase(cacheOrder.front());
                cacheOrder.pop_front();
            }
        }
        trackCache[key] = result;
    }
    for (auto& [player, deck] : deckMap) {
        if (deck.track.key != key) continue;
        const Track keep = deck.track;
        deck.track = result;
        deck.track.key = keep.key;
        deck.track.sourcePlayer = keep.sourcePlayer;
        deck.track.slot = keep.slot;
        deck.track.trackType = keep.trackType;
        deck.track.rekordboxId = keep.rekordboxId;
    }
}

void ProDjLinkService::enqueueCuesLocked(const Pending& job) {
    if (std::any_of(cueQueue.begin(), cueQueue.end(), [&](const Pending& p) { return p.key == job.key; })) return;
    if (cueQueue.size() >= kCueQueueMax) {
        // too many tracks loading at once: the oldest goes without its cues rather than holding the newest up
        const String dropped = cueQueue.front().key;
        cueQueue.pop_front();
        applyCuesLocked(dropped, nullptr, "too many tracks loading at once");
    }
    cueQueue.push_back(job);
    metadataWake.signal();
}

void ProDjLinkService::applyCuesLocked(const String& key, std::shared_ptr<const djlink::db::CueList> list, const String& error) {
    const String why = list ? String() : (error.isNotEmpty() ? error : String("the player could not be asked"));
    if (const auto cached = trackCache.find(key); cached != trackCache.end()) {
        cached->second.cues = list;
        cached->second.cueState = "done";
        cached->second.cueError = why;
    }
    for (auto& [player, deck] : deckMap) {
        if (deck.track.key != key) continue;
        deck.track.cues = list;
        deck.track.cueState = "done";
        deck.track.cueError = why;
    }
}

bool ProDjLinkService::processMetadataOnce() {
    // OUTPUT-GATE: G5 - a STANDBY computer asks the players' dbserver nothing (the queue waits for the release)
    if (talkHeld()) return false;
    Pending job;
    MetadataFetcher fetch;
    CueFetcher fetchCueList;
    uint8_t skip = 0;
    bool cueJob = false;
    {
        std::lock_guard<std::mutex> lock(mutex);
        // nothing is asked of the players unless StruKture holds a player number and reads track details: listen only, TRACK
        // DETAILS off and a number given up empty the queues (dropJobsLocked), and a job is asked with the number held now [0.40.0]
        if (!cfg.metadata || !runtimeStatus.joined || runtimeStatus.ourDevice < 1) return false;
        if (metadataQueue.empty()) {
            // a track's cues only when no track's details wait: a deck's title, grid and waveform never queue behind them
            if (cueQueue.empty()) return false;
            job = cueQueue.front();
            cueQueue.pop_front();
            cueJob = true;
            fetchCueList = cueFetcher;
            // the tiers this player does not answer — unless the track was loaded again, which asks every tier
            if (const auto known = cueTiers.find(job.silenceKey); known != cueTiers.end() && !job.askAll) skip = known->second.silent();
        } else {
            job = metadataQueue.front();
            metadataQueue.pop_front();
            noteQueuesLocked();
            fetch = fetcher;
        }
        job.request.ourDevice = runtimeStatus.ourDevice;
    }
    if (cueJob) {
        // a cue job, fetched outside the lock in its own dbserver session; it stops the moment a track's details wait, so a
        // deck's title, grid and waveform never queue behind a slow cue read either
        djlink::db::CueList list;
        String error;
        const std::function<bool()> giveWay = [this] {
            return detailsWaiting.load(std::memory_order_relaxed) || Thread::currentThreadShouldExit();
        };
        constexpr auto every = static_cast<uint8_t>(djlink::db::kCueTierExt | djlink::db::kCueTierStd | djlink::db::kCueTierAnlz);
        bool ok = false;
        if ((skip & every) == every) {
            // the player is asked for none of its lists any more: no session for nothing — a read with every tier skipped
            list.skippedTiers = every;
            ok = true;
        } else {
            ok = fetchCueList && fetchCueList(job.request, skip, list, error, giveWay);
        }
        std::lock_guard<std::mutex> lock(mutex);
        if (list.gaveWay) {
            // read again, first of the cue jobs, once the details are on their deck (or when StruKture asks again)
            const bool queued = std::any_of(cueQueue.begin(), cueQueue.end(), [&](const Pending& p) { return p.key == job.key; });
            if (cfg.metadata && runtimeStatus.joined && phase != Phase::off) {
                if (!queued) cueQueue.push_front(job);
                metadataWake.signal();
            } else if (!queued) {
                if (const auto cached = trackCache.find(job.key); cached != trackCache.end()) cached->second.cueState.clear();
                for (auto& [player, deck] : deckMap)
                    if (deck.track.key == job.key && deck.track.cueState == "pending") deck.track.cueState.clear();
            }
            return true;
        }
        // a read of media that has since changed (its track purged) tells nothing about the player's tiers now
        const bool known = trackCache.count(job.key) > 0
            || std::any_of(deckMap.begin(), deckMap.end(), [&](const auto& d) { return d.second.track.key == job.key; });
        if (ok && known) rememberCueTiersLocked(job, list);
        applyCuesLocked(job.key, ok ? std::make_shared<const djlink::db::CueList>(std::move(list)) : nullptr, error);
        return true;
    }
    db::TrackMetadata metadata;
    String error;
    const bool ok = fetch && fetch(job.request, metadata, error);
    Track track;
    // the ids go into the cache with the details, so a media change in that slot can find and drop them
    track.sourcePlayer = job.sourcePlayer;
    track.slot = job.request.slot;
    track.trackType = job.request.trackType;
    track.rekordboxId = job.request.rekordboxId;
    track.state = ok ? "ok" : "failed";
    track.error = ok ? String() : error;
    track.title = metadata.title;
    track.artist = metadata.artist;
    track.album = metadata.album;
    track.key = job.key;
    track.musicalKey = metadata.key;
    track.genre = metadata.genre;
    track.durationSec = metadata.durationSec;
    track.bpm = metadata.bpm;
    track.beatSec = std::move(metadata.beatSec);
    track.beatInBar = std::move(metadata.beatInBar);
    if (!metadata.waveform.data.empty())
        track.waveform = std::make_shared<const djlink::db::Waveform>(std::move(metadata.waveform));
    if (!metadata.structure.phrases.empty())
        track.structure = std::make_shared<const djlink::db::SongStructure>(std::move(metadata.structure));
    if (!metadata.artwork.empty())
        track.artwork = std::make_shared<const std::vector<uint8_t>>(std::move(metadata.artwork));
    track.filePath = metadata.filePath;
    std::lock_guard<std::mutex> lock(mutex);
    if (ok) {
        failures.erase(job.key);
    } else {
        auto& failure = failures[job.key];
        ++failure.attempts;
        failure.retryAtMs = lastTickMs + 5000.0 * failure.attempts;
        if (failures.size() > 128) failures.clear();
    }
    if (ok && cfg.metadata && runtimeStatus.joined && runtimeStatus.ourDevice >= 1) {
        // the track's cues are their own job, after the details (applied at once below) [0.40.0] — only while StruKture still
        // holds a number: otherwise they are asked once it joins again (cueState "")
        track.cueState = "pending";
        enqueueCuesLocked(job);
    }
    applyTrackLocked(job.key, track);
    return true;
}

void ProDjLinkService::purgeCacheLocked(int player, int slot) {
    // decks showing a track from that slot re-read it on their next status (the same id may now be another track)
    for (auto& [number, deck] : deckMap)
        if (deck.track.sourcePlayer == player && (slot == 0 || deck.track.slot == slot)) deck.track = Track {};
    for (auto it = trackCache.begin(); it != trackCache.end();) {
        if (it->second.sourcePlayer == player && (slot == 0 || it->second.slot == slot)) {
            cacheOrder.erase(std::remove(cacheOrder.begin(), cacheOrder.end(), it->first), cacheOrder.end());
            failures.erase(it->first);
            it = trackCache.erase(it);
        } else {
            ++it;
        }
    }
    // and the cue jobs of that slot: their ids may now name other tracks
    cueQueue.erase(std::remove_if(cueQueue.begin(), cueQueue.end(), [&](const Pending& p) {
        return p.sourcePlayer == player && (slot == 0 || p.request.slot == slot);
    }), cueQueue.end());
    // other media, or the player gone: the cue tiers it was not asked for are asked again [0.40.0]
    forgetCueTiersLocked(player);
}

void ProDjLinkService::retryFailedLocked(double atMs) {
    for (auto& [player, deck] : deckMap) {
        if (deck.track.state != "failed") continue;
        const auto failure = failures.find(deck.track.key);
        // three tries, 5 s, 10 s and 15 s apart; a dropped request (attempts 0) goes again after a second
        if (failure == failures.end() || failure->second.attempts >= 3 || atMs < failure->second.retryAtMs) continue;
        requestMetadataLocked(deck);
    }
}

// ---- runtime

void ProDjLinkService::sendBroadcast(const std::vector<std::vector<uint8_t>>& packets) {
    // OUTPUT-GATE: G5 - a STANDBY computer announces nothing, claims no number, keeps no player alive [0.43.0]
    if (packets.empty() || talkHeld()) return;
    std::lock_guard<std::mutex> lock(mutex);
    if (testMode || announceSocket == nullptr) {
        for (const auto& packet : packets) sentForTest.push_back(packet);
        return;
    }
    const String target = ipToString(broadcast);
    for (const auto& packet : packets)
        announceSocket->write(target, kAnnouncePort, packet.data(), static_cast<int>(packet.size()));
}

void ProDjLinkService::run() {
    std::array<uint8_t, 2048> packet {};
    while (!threadShouldExit()) {
        std::array<std::pair<DatagramSocket*, int>, 3> sockets {};
        {
            std::lock_guard<std::mutex> lock(mutex);
            sockets = { std::make_pair(announceSocket.get(), kAnnouncePort),
                        std::make_pair(beatSocket.get(), kBeatPort),
                        std::make_pair(statusSocket.get(), kStatusPort) };
        }
        if (sockets[0].first == nullptr || sockets[1].first == nullptr || sockets[2].first == nullptr) break;

        bool received = false;
        for (auto [socket, port] : sockets) {
            for (int drained = 0; drained < 64 && socket->waitUntilReady(true, 0) > 0; ++drained) {
                String senderIp;
                int senderPort = 0;
                const int bytes = socket->read(packet.data(), static_cast<int>(packet.size()), false, senderIp, senderPort);
                if (bytes <= 0) break;
                // stamped on arrival: a deck's playhead is extrapolated from this instant
                ingestPacket(packet.data(), static_cast<size_t>(bytes), port, senderIp, nowMs());
                received = true;
            }
        }

        const double at = nowMs();
        std::vector<std::vector<uint8_t>> due;
        {
            std::lock_guard<std::mutex> lock(mutex);
            due = tickAnnouncerLocked(at);
            if (at - lastPruneMs > 250.0) {
                pruneStaleLocked(at);
                lastPruneMs = at;
            }
        }
        sendBroadcast(due);
        // the status socket wakes the loop as soon as a player speaks; 2 ms bounds the arrival-stamp error
        if (!received) sockets[2].first->waitUntilReady(true, 2);
    }
}

// ---- test hooks

void ProDjLinkService::setInterfacesForTest(std::vector<NetInterface> list) {
    std::lock_guard<std::mutex> lock(mutex);
    interfaces = std::move(list);
    interfacesFixed = true;
}

void ProDjLinkService::setMetadataFetcherForTest(MetadataFetcher fn) {
    std::lock_guard<std::mutex> lock(mutex);
    fetcher = std::move(fn);
}

void ProDjLinkService::setCueFetcherForTest(CueFetcher fn) {
    std::lock_guard<std::mutex> lock(mutex);
    cueFetcher = std::move(fn);
}

void ProDjLinkService::tickForTest(double atMs) {
    std::vector<std::vector<uint8_t>> due;
    {
        std::lock_guard<std::mutex> lock(mutex);
        testMode = true;
        if (phase == Phase::off) {
            phase = cfg.join ? Phase::listening : Phase::observing;
            if (runtimeStatus.state == "offline") runtimeStatus.state = "scanning";
        }
        due = tickAnnouncerLocked(atMs);
        pruneStaleLocked(atMs);
    }
    sendBroadcast(due);
    while (processMetadataOnce()) {}
}

std::vector<std::vector<uint8_t>> ProDjLinkService::takeSentForTest() {
    std::lock_guard<std::mutex> lock(mutex);
    auto out = std::move(sentForTest);
    sentForTest.clear();
    return out;
}

} // namespace strukture::timecode
