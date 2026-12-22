#pragma once

#include "SmpteEngine.h"
#include "backup/OutputGate.h"
#include "timecode/LtcDecoder.h"
#include "timecode/NativeLtcOutput.h"

#include <juce_core/juce_core.h>
#include <juce_events/juce_events.h>

#include <array>
#include <climits>
#include <functional>
#include <memory>
#include <mutex>
#include <vector>

namespace strukture::timecode {

// The TIMECODE panel's slots ENG 1-8 (frontend TC_ENGINE_COUNT): every slot runs here. The protocol services
// (MTC, Art-Net, Pro DJ Link, StageLinQ, LTC) are shared, so an engine costs no extra socket or device.
constexpr int kTimecodeEngineCount = 8;

class ArtnetTimecodeService;
class MtcTimecodeService;
class ProDjLinkService;
class StageLinqService;
namespace djlink { class FileSaver; }

class TimecodeEngineManager final : private juce::HighResolutionTimer {
public:
    /** BACKUP [0.43.0]: the OutputGate (backup/OutputGate.h) - G3 holds MTC / Art-Net timecode / trigger above the running
     *  and the HOLD branch, G4 the native LTC out, G5 DJ Link listen-only and StageLinQ stopped. nullptr: no gate (tests). */
    explicit TimecodeEngineManager(const backup::OutputGate* gate = nullptr);
    ~TimecodeEngineManager() override;
    /** the gate after construction (tests); re-applies the held roles */
    void setOutputGate(const backup::OutputGate* gate);
    /** a gate listener: re-applies the effective DJ Link config (and StageLinQ) under the manager's mutex - on the thread
     *  that moved the gate (the peer's), never waiting on the message thread. A hold also stops every DECK HISTORY › SAVE
     *  still copying [X32]. */
    void onGateChanged();
    /** BACKUP's witnesses and show targets: {djInterfaceIp, djDevices: [{ip, lastAtMs, strukture}], artnetInSender,
     *  artnetInAtMs, artnetOutHost, artnetOutRunning, timecodeSentAtMs} (ms on Time::getMillisecondCounterHiRes). djDevices
     *  are the players and mixers heard, and a StruKture's own keep-alive marked `strukture` (the MAIN heard, never an
     *  independent witness: X17, [29]). timecodeSentAtMs: the newest MTC / Art-Net timecode / trigger really sent (0 while
     *  the gate holds timecode) - a switch-on's "sent show output in the last 2 s" [1]. */
    juce::var backupWitness() const;

    juce::var configure(const juce::var& config);
    juce::var setEngine(const juce::var& patch);
    juce::var setShowLock(bool locked);
    juce::var generatorControl(const juce::var& command);
    // seconds is an unbounded show-clock coordinate; offsets are inverted to
    // seek the bounded local source position.
    juce::var seekEngine(const juce::String& engineId, double seconds);
    /** withLtcHealth: the native LTC out's live reading as `ltcOutHealth` (the TIMECODE OUT dots) [0.40.0]; never in a backup */
    juce::var snapshot(bool withLtcHealth = true);
    juce::var exportBackup();
    juce::var importBackup(const juce::var& backup);
    juce::var scanProDJLink();
    juce::var scanStageLinQ();
    /** DECK SYNC: {enabled, join, deviceNumber, interfaceIp, metadata} — keeps the Pro DJ Link service up while enabled */
    juce::var djLinkConfigure(const juce::var& config);
    /** DECK SYNC: the network, every player's deck (track, playhead now, play / on-air / master) and the mixer */
    /** packets [0.59.11]: 1 adds the mixer packets captured (otherPackets), 2 adds them and starts the capture again */
    juce::var djLinkSnapshot(bool withInterfaces = false, int packets = 0);
    /** DECK VIEWER: one player's track — its waveform (base64 columns), beat grid and bar positions, rekordbox's phrases */
    juce::var djLinkTrackVisual(int player);
    /** DECK VIEWER / DECK HISTORY: one player's album art {ok, key, mime, data (base64)} */
    juce::var djLinkTrackArt(int player);
    /** ADOPT CUES: one player's track's rekordbox cues {ok, player, key, state, cueState, source, scope, cues: [...], skipped,
        unanswered (tier names), error} [0.40.0] */
    juce::var djLinkTrackCues(int player);
    /** DECK HISTORY › SAVE: copy a track's audio file off the player's media
     *  {ip, sourcePlayer, slot, trackType, rekordboxId, filePath?, folder, name, title} → {ok, id} */
    juce::var djLinkSaveTrack(const juce::var& request);
    /** every save of this run: {jobs: [{id, title, state, done, total, path, filePath, error}]} */
    juce::var djLinkSaveStatus();
    juce::var djLinkSaveCancel(int id);
    /** test access to the shared service (fixtures inject packets and drive the announcer) */
    ProDjLinkService* proDjLinkForTest() { return proDjLinkService.get(); }
    juce::var listMtcDevices() const;
    /** LTC out of the native audio engine [0.38.1] (where the page cannot pick a device: macOS WebKit) */
    juce::var ltcOutConfigure(const juce::var& config);
    juce::var ltcOutStatus() const;
    juce::var ltcOutDevices();
    /** the sending Generator's show clock at a wall time, lock-free for an audio thread (a snapshot the timer keeps) */
    NativeLtcOutput::Clock ltcClock(double atMs) const;
    NativeLtcOutput& ltcOutForTest() { return *ltcOut; }
    // The audio capture that hosts the LTC decoder (the realtime analyzer);
    // nullptr = no LTC input available. Not owned.
    void setLtcInput(LtcInputSource* source);
    // Lock transitions of the input engines ({id, event: "locked"|"stopped"|"unlocked",
    // seconds, timecode}), delivered on the message thread the moment they happen so
    // the page does not wait for its next poll (FOLLOW stops within a frame or two).
    using EventEmitter = std::function<void(const juce::var&)>;
    void setEventEmitter(EventEmitter emitter);
    std::vector<juce::var> takeEventsForTest();
    /** false while BACKUP's gate holds timecode (a STANDBY computer sends none) [0.43.0] */
    bool hasActiveOutputs() const;
    /** the outputs that send a running timecode now ("Art-Net timecode out", "MTC out", ...): those of an engine whose
     *  clock runs (a generator that plays, an input engine that is locked). A stopped frame held under HOLD is not a
     *  show running [0.41.0] - the UNREAL BRIDGE's audio waits only for these. Empty while the gate holds timecode. */
    juce::StringArray sendingOutputs() const;

    // Test hooks exercise native ingestion without requiring external hardware.
    void injectMtcQuarterFrameData(uint8_t dataByte, double receivedAtMs);
    bool injectArtnetPacket(const uint8_t* data, size_t size, double receivedAtMs);
    bool injectProDjLinkPacket(const uint8_t* data,
                               size_t size,
                               int destinationPort,
                               const juce::String& senderIp,
                               double receivedAtMs);
    bool injectStageLinqBeatInfoPacket(const uint8_t* data, size_t size, double receivedAtMs);
    void flushRuntimeForTest(double atMs, bool sendOutputs);
    /** a timer tick at `atMs` (outputs due at their cadence, not forced) */
    void tickForTest(double atMs);
    /** the snapshot as it reads at `atMs` (a test on made-up time) */
    juce::var snapshotForTest(double atMs);
    MtcTimecodeService* mtcForTest() { return mtcService.get(); }

private:
    struct ProtocolSettings {
        juce::String mtcInputDeviceId;
        juce::String mtcOutputDeviceId;
        int artnetInputPort = 6454;
        juce::String artnetOutputHost = "255.255.255.255";
        int artnetOutputPort = 6454;
        bool artnetBroadcast = true;
        // 1-based capture input that carries LTC (Settings > TIMECODE > LTC input channel)
        int ltcInputChannel = 1;
        // transport stopped: keep sending the stopped frame (HOLD, a chasing app holds it) or send nothing
        bool outputHold = true;
    };

    struct Outputs {
        bool mtc = false;
        bool artnetTimecode = false;
        bool artnetTrigger = false;
        bool ltc = false;
        bool tcnet = false;
        bool hippotizer = false;
        bool audioThru = false;
    };

    struct OutputRuntime {
        juce::String state = "offline";
        juce::String lastError;
        uint64_t sentCount = 0;
        double lastSentAtMs = 0.0;
        double nextDueAtMs = 0.0;
        /** MTC: the last quarter frame sent while running; Art-Net: the last frame sent (INT64_MIN = none yet) */
        int64_t lastIndex = INT64_MIN;
        /** MTC HOLD: the next piece of the held cycle */
        uint8_t holdPiece = 0;
        /** the output skipped ahead on its own to catch up — the timer stalled more than two frames (a locate is never one) */
        uint64_t resyncCount = 0;
        double lastResyncAtMs = 0.0;
        /** BACKUP [0.43.0], G3: held by the gate since its last send - the first send after the release is a locate (an MTC
         *  Full Frame, one Art-Net packet at once), never a resync */
        bool relocate = false;
    };

    struct OutputRuntimes {
        OutputRuntime mtc;
        OutputRuntime artnetTimecode;
        OutputRuntime artnetTrigger;
        OutputRuntime ltc;
        OutputRuntime tcnet;
        OutputRuntime hippotizer;
        OutputRuntime audioThru;
    };

    struct Engine {
        juce::String id;
        juce::String label;
        bool enabled = false;
        juce::String source = "off";
        int deckIndex = 1;
        SmpteRate rate = SmpteRate::Rate_30;
        double offsetSec = 0.0;
        double durationSec = 60.0;
        double bpm = 120.0;
        double trackMapOffsetSec = 0.0;
        bool hasTrackMapOffset = false;
        juce::String trackTitle = "Unloaded Track";
        juce::String artist;
        bool generatorRunning = false;
        double generatorSeconds = 0.0;
        double generatorStartedAtMs = 0.0;
        bool inputLocked = false;
        bool freewheel = false;
        bool inputAdvancing = false;
        bool hasReportedInputSeconds = false;
        double inputSeconds = 0.0;
        double reportedInputSeconds = 0.0;
        /** when the source first reported the value it reports now, and when a repeat of it first counted as a stop (0: none) */
        double reportedSinceMs = 0.0;
        double heldSinceMs = 0.0;
        /** the source repeats one frame (its transport stopped under HOLD): the clock stands on it, locked or not [0.64.0] */
        bool inputStanding = false;
        double vu01 = 0.0;
        Outputs outputs;
        juce::String sourceState = "offline";
        juce::String sourceError;
        uint64_t inputPacketCount = 0;
        double lastPacketAtMs = 0.0;
        OutputRuntimes outputRuntime;
        juce::String lastLockState;
    };

    static Engine makeDefaultEngine(int index);
    static juce::String rateToKey(SmpteRate rate);
    static SmpteRate rateFromVar(const juce::var& value, SmpteRate fallback);
    static double nowMs();
    static double numberProperty(const juce::DynamicObject& obj, const juce::Identifier& id, double fallback);
    static bool boolProperty(const juce::DynamicObject& obj, const juce::Identifier& id, bool fallback);
    static juce::String stringProperty(const juce::DynamicObject& obj, const juce::Identifier& id, const juce::String& fallback);
    static juce::String sourceRuntimeState(const Engine& engine);
    /** the clock runs: a generator that plays, an input that is locked and not standing on a held frame */
    static bool clockRuns(const Engine& engine);
    static OutputRuntime& outputRuntimeForKey(Engine& engine, const juce::String& key);
    static const OutputRuntime& outputRuntimeForKey(const Engine& engine, const juce::String& key);

    Engine* engineForId(const juce::String& id);
    const Engine* engineForId(const juce::String& id) const;
    double rawSeconds(const Engine& engine, double atMs) const;
    double currentSeconds(const Engine& engine, double atMs) const;
    static double rawSecondsForShowSeconds(const Engine& engine, double showSeconds);
    juce::var engineToVar(const Engine& engine, double atMs) const;
    juce::var outputStatsToVar(const Engine& engine) const;
    /** protocol service states at `atMs` (the snapshot's instant, so the LTC readout equals the engine readout) */
    juce::var protocolStatesToVar(double atMs) const;
    juce::var protocolSettingsToVar() const;
    juce::var snapshotUnlocked(double atMs) const;
    void applyEngineObject(Engine& engine,
                           const juce::DynamicObject& obj,
                           bool allowConfigEdits,
                           bool allowRuntimeState);
    static juce::var outputsToVar(const Outputs& outputs);
    static Outputs outputsFromVar(const juce::var& value, const Outputs& fallback, int engineIndex);
    juce::var buildStatus(bool ok, const juce::String& message = {}) const;
    void hiResTimerCallback() override;
    void applyProtocolSettingsObject(const juce::var& settings);
    void configureServicesLocked();
    void updateRuntimeLocked(double atMs, bool sendOutputs, bool forceOutputs);
    /** heldAfterMs: a value repeated for longer than this is a stopped source, and the clock stands on `heldSeconds`
     *  (0: never - the source says itself whether it runs) [0.64.0] */
    void updateInputSourceLocked(Engine& engine,
                                 const juce::String& state,
                                 const juce::String& error,
                                 uint64_t packetCount,
                                 double lastPacketAtMs,
                                 double inputSeconds,
                                 bool hasFreshFrame,
                                 bool inputAdvancing,
                                 double heldAfterMs,
                                 double heldSeconds,
                                 double atMs);
    void sendOutputIfDueLocked(Engine& engine,
                               const juce::String& key,
                               bool enabled,
                               double atMs,
                               bool force);
    void markUnsupportedOutputsLocked(Engine& engine);
    /** BACKUP [0.43.0], G5: the gate holds the two-way roles (DJ Link listen-only, StageLinQ stopped) */
    bool rolesHeldLocked() const;
    /** the page's DJ Link wish as the service may run it: player number 0 while BACKUP is on (a RECLAIMing MAIN never
     *  meets its own fixed number still held), no join and no metadata while the roles are held */
    void applyDjLinkLocked();
    /** StageLinQ runs while an engine needs it and the roles are not held */
    void configureStageLinqLocked();

    mutable std::mutex mutex;
    /** BACKUP [0.43.0]: not owned; nullptr = never held */
    const backup::OutputGate* gate = nullptr;
    /** DECK SYNC's own wish for the DJ Link service (djLinkConfigure), kept whole while the gate holds it back; the
     *  service's defaults until the page says otherwise */
    struct DjLinkWish {
        bool join = true;
        int deviceNumber = 0;
        juce::String interfaceIp;
        bool metadata = true;
    };
    DjLinkWish requestedDj;
    std::array<Engine, kTimecodeEngineCount> engines;
    std::unique_ptr<MtcTimecodeService> mtcService;
    // the generator the native LTC out follows, published by every runtime update for the audio thread
    struct GeneratorSnap { bool valid = false; bool running = false; double seconds = 0.0; double startedAtMs = 0.0; double shift = 0.0; SmpteRate rate = SmpteRate::Rate_30; bool hold = true; };
    mutable juce::SpinLock snapLock;
    GeneratorSnap genSnap;
    void publishGeneratorSnapLocked();
    std::unique_ptr<NativeLtcOutput> ltcOut;
    std::unique_ptr<ArtnetTimecodeService> artnetService;
    std::unique_ptr<ProDjLinkService> proDjLinkService;
    std::unique_ptr<StageLinqService> stageLinqService;
    /** made on the first save (its thread only runs while there is something to copy) */
    std::unique_ptr<djlink::FileSaver> fileSaver;
    LtcInputSource* ltcInput = nullptr;
    EventEmitter eventEmitter;
    std::vector<juce::var> pendingEvents;
    ProtocolSettings protocolSettings;
    bool showLock = false;
    bool deckSyncEnabled = false;
    juce::String activeEngineId = "eng_1";
    juce::String lastProtocolMessage = "protocol services offline";
    uint64_t revision = 1;
};

} // namespace strukture::timecode
