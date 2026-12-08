#pragma once

#include "timecode/NetInterfaces.h"
#include "timecode/ProDjLinkDbClient.h"
#include "timecode/ProDjLinkPackets.h"

#include <juce_core/juce_core.h>

#include <array>
#include <atomic>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>

namespace strukture::timecode {

/**
 * Pro DJ Link for DECK SYNC and the TIMECODE panel's Pro DJ Link engines.
 *
 * Listens on UDP 50000 (devices), 50001 (beats, CDJ-3000 positions, mixer on-air) and
 * 50002 (player and mixer status). To receive player status at all it joins the network
 * as a virtual player ("StruKture"): players only send status to devices that announce
 * themselves. It takes a player number nobody holds and gives it up the moment a real
 * player claims it. Each loaded track's title, artist, duration and beat grid come from
 * the player it was loaded from (rekordbox's analysis, via the players' database server).
 */
class ProDjLinkService final : private juce::Thread {
public:
    struct Config {
        /** false = listen only: no packets are sent (players then send StruKture no status) */
        bool join = true;
        /** 0 = auto (a free number, 4 → 1 first, then 5 and 6); 1-6 = that number */
        int deviceNumber = 0;
        /** "" = auto: the adapter on the subnet the players are on */
        juce::String interfaceIp;
        /** ask the players for each loaded track's metadata and beat grid */
        bool metadata = true;
    };

    struct Device {
        int playerId = 0;
        int deviceType = 0;
        juce::String name;
        juce::String ipAddress;
        double lastPacketAtMs = 0.0;
        /** the cue tiers (djlink::db::kCueTier* bits) no longer asked of this player [0.40.0] (filled by status()): it was silent
            to them on kCueSilentTracks tracks in a row. Asked again after a media change, and for a track loaded again. A list
            it answers with another reply type is never remembered: that answer can be about the track (a file rekordbox has not
            analysed), not the player, and costs one round trip on the next. */
        uint8_t cueSilent = 0;
    };

    struct Track {
        /** source address · player · slot · type · id: what the metadata cache is keyed by */
        juce::String key;
        int sourcePlayer = 0;
        int slot = 0;
        int trackType = 0;
        uint32_t rekordboxId = 0;
        /** none · fetching · ok · failed · unavailable */
        juce::String state = "none";
        juce::String error;
        juce::String title;
        juce::String artist;
        juce::String album;
        juce::String musicalKey;
        juce::String genre;
        int durationSec = 0;
        double bpm = 0.0;
        std::vector<double> beatSec;
        std::vector<uint8_t> beatInBar;
        /** the player's waveform for DECK VIEWER (shared: snapshots copy the pointer, not the columns) */
        std::shared_ptr<const djlink::db::Waveform> waveform;
        /** rekordbox's phrase analysis (DECK VIEWER's beat bar), the album art (JPEG) and the audio file on the player's media */
        std::shared_ptr<const djlink::db::SongStructure> structure;
        std::shared_ptr<const std::vector<uint8_t>> artwork;
        /** rekordbox's hot cues and memory points (ADOPT CUES), shared like the waveform: snapshots copy the pointer [0.40.0] */
        std::shared_ptr<const djlink::db::CueList> cues;
        /** "" not asked · "pending" queued or being read · "done" read (cues null = none could be read) */
        juce::String cueState;
        /** why the cue read failed (cueState "done", cues null): the player could not be reached, too many tracks at once … */
        juce::String cueError;
        juce::String filePath;
    };

    struct Deck {
        int player = 0;
        juce::String name;
        juce::String ip;
        bool playing = false;
        int playState = 0;
        bool master = false;
        bool synced = false;
        /** the player's own on-air flag (set when a DJM tells it) */
        bool onAirFlag = false;
        /** on air: the mixer's channel flags when a mixer reports them, else the player's flag */
        bool onAir = false;
        bool onAirFromMixer = false;
        double pitch = 1.0;
        double trackBpm = 0.0;
        uint32_t beat = 0;
        int beatInBar = 0;
        double statusAtMs = 0.0;
        // CDJ-3000 absolute position (every 30 ms)
        bool hasPosition = false;
        double playheadSec = 0.0;
        double positionAtMs = 0.0;
        double positionPitchPercent = 0.0;
        double effectiveBpm = 0.0;
        double trackLengthSec = 0.0;
        /** [0.42.0] the deck's last jump between two of its position packets (a hot cue, a loop wrap, a beat jump, CUE, a needle
            search): the playhead left its run from the packet before — standing still, playing on at its pitch, or anything
            between (a stop, a start), or going back as far while it plays back — by more than kJumpSec. seq counts them (0 =
            none yet); fromSec is where the deck would have been at the packet that showed it (run on while its packets moved
            on, never while it stood or went back), toSec where that packet put it, atMs when that packet came. The deck jumped
            at most one packet (30 ms) before atMs. */
        struct Jump {
            uint32_t seq = 0;
            double fromSec = 0.0;
            double toSec = 0.0;
            double atMs = 0.0;
        };
        Jump jump;
        /** [0.42.0] the deck's motion in its position packets — what BEAT GATES' deck clock plays on when it changed after the
            status did (playingChangedAtMs), as the status can say a PLAY, a PAUSE or a CUE up to 200 ms late: +1 the last
            packet moved on by at least three quarters of the run at the deck's pitch (of one packet's run at most), -1 it went
            back as far (reverse play, a jog back), 0 it stood (a pause, a CUE: within one packet) — a jump's own packet keeps
            the motion before it. motionAtMs: when the packet that set it came. */
        int motion = 0;
        double motionAtMs = 0.0;
        /** [0.42.0] when the status last changed between PLAYING and PAUSED (0: not since the deck was first heard) */
        double playingChangedAtMs = 0.0;
        // beat packets: the beat that started at anchorAtMs
        uint32_t anchorBeat = 0;
        double anchorAtMs = 0.0;
        double playingSinceMs = 0.0;
        double onAirSinceMs = 0.0;
        /** any packet from this player (status, beat or position): what pruning goes by */
        double lastSeenMs = 0.0;
        Track track;
    };

    struct Frame {
        int playerId = 0;
        uint32_t trackId = 0;
        uint32_t beat = 0;
        uint32_t sequence = 0;
        double bpm = 0.0;
        double seconds = 0.0;
        bool playing = false;
        bool synced = false;
        bool master = false;
        double receivedAtMs = 0.0;
    };

    struct Status {
        juce::String state = "offline";
        juce::String error;
        juce::String message;
        bool joined = false;
        int ourDevice = 0;
        juce::String interfaceIp;
        juce::String interfaceName;
        bool mixerPresent = false;
        juce::String mixerName;
        uint64_t announcementCount = 0;
        uint64_t statusPacketCount = 0;
        uint64_t beatPacketCount = 0;
        uint64_t positionPacketCount = 0;
        double lastPacketAtMs = 0.0;
        std::vector<Device> devices;
    };

    /** DECK FADERS [0.59.11]: a mixer's packet as it came, kept to find the bytes its channel faders move — every packet on
     *  ports 50001 / 50002 but a player's own status, beat and position: the mixer's status and on-air flags, and the
     *  types DECK SYNC does not read. The last one of each port, type and sender, and the byte offsets that have differed
     *  from the first one since the capture began. A diagnostic: read and cleared on request (djLinkSnapshot). */
    struct OtherPacket {
        int port = 0;
        int type = 0;
        juce::String name;
        juce::String ip;
        uint64_t count = 0;
        double lastAtMs = 0.0;
        std::vector<uint8_t> first;
        std::vector<uint8_t> last;
        std::vector<int> changed;
    };
    /** the bytes kept of each packet, and how many kinds (port, type, sender) are kept */
    static constexpr size_t kOtherBytes = 1024;
    static constexpr size_t kOtherKinds = 32;

    using MetadataFetcher = std::function<bool(const djlink::db::TrackRequest&, djlink::db::TrackMetadata&, juce::String&)>;
    /** a track's rekordbox cues, asked after its details in a session of their own, skipping the tiers that player does not
        answer; `giveWay` turns true while a track's details wait — the read then stops at once and sets CueList::gaveWay */
    using CueFetcher = std::function<bool(const djlink::db::TrackRequest&, uint8_t skipTiers, djlink::db::CueList&, juce::String&,
                                          const std::function<bool()>& giveWay)>;
    /** a cue tier silent (nothing back in a whole budget) on this many separate tracks in a row is no longer asked of that player */
    static constexpr int kCueSilentTracks = 3;
    /** a position packet off the run from the one before by more than this (s) is a jump (Deck::jump) [0.42.0]: a packet's
        jitter and its millisecond rounding stay well inside it, a sixteenth at 128 BPM (117 ms) does not */
    static constexpr double kJumpSec = 0.06;
    /** a CDJ-3000 sends its position every 30 ms (s) [0.42.0] */
    static constexpr double kPositionPacketSec = 0.03;
    /** the cues DECK SYNC's snapshot reports for a track: how many, or -1 when no cue list was read (none could be, every tier
        gave none, or not read yet) — never 0 for "no list" [0.40.0] */
    static int cueCount(const Track& track);

    ProDjLinkService();
    ~ProDjLinkService() override;

    void configure(const Config& config);
    Config config() const;
    void start();
    void stop();
    bool running() const;
    /** BACKUP [0.43.0], G5 backstop: the OutputGate's roles flag; while it reads true nothing is broadcast and no
     *  metadata is asked - whatever the config says */
    void setTalkHold(const std::atomic<bool>* flag);
    Status status() const;
    /** DECK FADERS [0.59.11]: the mixer packets captured so far (OtherPacket); `reset` starts the capture again after reading */
    std::vector<OtherPacket> otherPackets(bool reset = false);
    std::vector<Deck> decks() const;
    std::optional<Frame> latestFrame(int playerId) const;
    /** "Artist — Title" of the track on a player once its details are known, else "" */
    juce::String trackTitle(int playerId) const;
    /** the track on a player with its beat grid and waveform (DECK VIEWER); empty when no player has that number */
    std::optional<Track> trackOn(int playerId) const;

    /** the deck's playhead (s into the track) at `atMs` */
    static double positionAt(const Deck& deck, double atMs);

    // Compatibility parsers (kept for the protocol fixtures).
    static bool parseAnnouncement(const uint8_t* data, size_t size, const juce::String& senderIp, Device& device, juce::String& error);
    static bool parseStatusPacket(const uint8_t* data, size_t size, Frame& frame, juce::String& error);

    // Test hooks: feed packets, drive the announcer and the metadata path without sockets or hardware.
    bool injectPacketForTest(const uint8_t* data, size_t size, int destinationPort, const juce::String& senderIp, double receivedAtMs);
    void setInterfacesForTest(std::vector<NetInterface> interfaces);
    void setMetadataFetcherForTest(MetadataFetcher fetcher);
    void setCueFetcherForTest(CueFetcher fn);
    /** run the announcer and the metadata queue once, synchronously, at `atMs` */
    void tickForTest(double atMs);
    std::vector<std::vector<uint8_t>> takeSentForTest();

private:
    enum class Phase { off, listening, initial, stage1, stage2, final, joined, observing };

    void run() override;
    bool ingestPacket(const uint8_t* data, size_t size, int destinationPort, const juce::String& senderIp, double receivedAtMs);
    void ingestAnnounceLocked(const djlink::Announce& announce, const juce::String& senderIp, double atMs);
    void ingestStatusLocked(const djlink::CdjStatus& status, const juce::String& senderIp, double atMs);
    Deck& deckLocked(int player, const juce::String& ip);
    void pruneStaleLocked(double atMs);
    /** announcer step: returns the packets due now (sent outside the lock) */
    std::vector<std::vector<uint8_t>> tickAnnouncerLocked(double atMs);
    bool pickInterfaceLocked();
    int chooseDeviceLocked() const;
    void yieldDeviceLocked(int takenBy, const juce::String& byName, double atMs);
    void requestMetadataLocked(Deck& deck);
    void applyTrackLocked(const juce::String& key, const Track& track);
    struct Pending;
    /** the metadata (and cue) job of a deck's track, asked of `sourceIp` */
    Pending pendingForLocked(const Deck& deck, const juce::String& sourceIp) const;
    /** queue a track's cue job (deduped by key; the oldest dropped, as "done" without cues, past kCueQueueMax) */
    void enqueueCuesLocked(const Pending& job);
    /** the cue job's answer onto the cached track and every deck showing it (list null: none could be read, `error` says why) */
    void applyCuesLocked(const juce::String& key, std::shared_ptr<const djlink::db::CueList> list, const juce::String& error = {});
    /** what a cue read tells about its player's tiers: silence counts across tracks; an answer of any type, another reply type
        too, clears it */
    void rememberCueTiersLocked(const Pending& job, const djlink::db::CueList& list);
    /** a media change or a player gone: its cue tiers are asked again */
    void forgetCueTiersLocked(int player);
    /** a cached track loaded again whose cue read failed, got no list or left a tier out: read again, every tier asked */
    static bool cueReadIncomplete(const Track& track);
    /** StruKture stops asking (listen only, TRACK DETAILS off, its number given up): queued jobs go — their decks say why
        (`why`) or wait to be asked again (cueState "") once StruKture has joined */
    void dropJobsLocked(const juce::String& why);
    /** detailsWaiting follows the metadata queue: a cue read gives way while it is not empty */
    void noteQueuesLocked();
    /** forget cached track details from one player's slot (0 = every slot): rekordbox ids restart on every USB stick */
    void purgeCacheLocked(int player, int slot);
    void retryFailedLocked(double atMs);
    void refreshOnAirLocked(Deck& deck, double atMs);
    juce::String sourceIpLocked(const Deck& deck) const;
    /** one queued metadata request, fetched outside the lock; false = the queue was empty */
    bool processMetadataOnce();
    void sendBroadcast(const std::vector<std::vector<uint8_t>>& packets);
    void setMessageLocked(const juce::String& message);

    mutable std::mutex mutex;
    Config cfg;
    Status runtimeStatus;
    std::map<int, Deck> deckMap;
    std::array<bool, 6> mixerOnAir {};
    double mixerOnAirAtMs = 0.0;
    /** DECK FADERS [0.59.11]: the capture, by "port:type:name:ip" */
    std::map<juce::String, OtherPacket> others;
    void noteOtherLocked(const uint8_t* data, size_t size, int port, int type, const juce::String& ip, double atMs);

    // announcer
    Phase phase = Phase::off;
    int phaseStep = 0;
    double nextSendAtMs = 0.0;
    int claimDevice = 0;
    double lastInterfaceScanMs = -1.0e9;
    double lastPruneMs = 0.0;
    bool haveIdentity = false;
    djlink::LocalIdentity self;
    std::array<uint8_t, 4> broadcast {};
    std::vector<NetInterface> interfaces;
    bool interfacesFixed = false;

    // metadata
    struct Pending {
        juce::String key; djlink::db::TrackRequest request; int sourcePlayer = 0;
        /** the source player's address and name: what its cue tiers are remembered by */
        juce::String silenceKey;
        /** a track loaded again: every cue tier is asked, whatever its player is remembered for */
        bool askAll = false;
    };
    std::deque<Pending> metadataQueue;
    std::map<juce::String, Track> trackCache;
    std::deque<juce::String> cacheOrder;
    MetadataFetcher fetcher;
    // cues [0.40.0]: their own low-priority queue, taken only when no track's details wait; a running read gives way to them
    std::deque<Pending> cueQueue;
    /** one player's cue tiers: how many separate tracks in a row each was silent to */
    struct CueTiers {
        int player = 0;
        std::array<int, 3> silentTracks {};
        std::array<juce::String, 3> lastSilentKey;
        /** the tiers silent on kCueSilentTracks tracks in a row: what the next track's read skips */
        uint8_t silent() const;
    };
    std::map<juce::String, CueTiers> cueTiers;
    CueFetcher cueFetcher;
    static constexpr size_t kCueQueueMax = 16;
    /** the metadata queue is not empty: a cue read running on the worker stops to let it go first */
    std::atomic<bool> detailsWaiting { false };
    std::unique_ptr<juce::Thread> metadataThread;
    /** metadata workers told to stop but still inside a fetch: joined later, so stop() never blocks the caller */
    std::vector<std::unique_ptr<juce::Thread>> retiredThreads;
    juce::WaitableEvent metadataWake;
    struct Failure { int attempts = 0; double retryAtMs = 0.0; };
    std::map<juce::String, Failure> failures;
    /** the latest instant the runtime (or a test) ticked at: failed fetches are retried against it */
    double lastTickMs = 0.0;
    /** each player's USB / SD state byte from its status: a change means other media, other rekordbox ids */
    std::map<int, std::pair<int, int>> mediaState;

    std::unique_ptr<juce::DatagramSocket> announceSocket;
    std::unique_ptr<juce::DatagramSocket> beatSocket;
    std::unique_ptr<juce::DatagramSocket> statusSocket;
    std::vector<std::vector<uint8_t>> sentForTest;
    bool testMode = false;

    /** BACKUP [0.43.0]: the OutputGate's roles flag (not owned; nullptr = never held) */
    std::atomic<const std::atomic<bool>*> talkHold { nullptr };
    bool talkHeld() const noexcept;
};

} // namespace strukture::timecode
