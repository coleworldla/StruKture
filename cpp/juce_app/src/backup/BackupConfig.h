// backup/BackupConfig.h - BACKUP STRUKTURE [0.43.0]: backup.json, the native file that holds this computer's BACKUP
// settings, its pair token and its epoch (spec 1.3, D2). Never a project and never localStorage: the page keeps no copy.
//
// Where: %APPDATA%\StruKture\backup.json and %LOCALAPPDATA%\StruKture\backup.json (the unreal-bridge.json rule), on the
// Mac ~/Library/StruKture/backup.json. Read: every copy; of those that parse, the one with the highest epoch [X26] (a
// copy whose last write failed cannot take the epoch back). Written: every copy, File::replaceWithText then read back,
// on a small writer thread so a takeover never waits on a disk; the latest state wins. A computer that never switched
// BACKUP on has no file, starts no thread and writes nothing.

#pragma once

#include <juce_core/juce_core.h>

#include "backup/BackupTypes.h"

#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>

namespace strukture::backup {

/** Every field of backup.json `v: 1` (spec 1.3). The token is kept as the file has it, formatted XXXX-XXXX-XXXX-XXXX-XXXX. */
struct BackupFile {
    bool enabled = false;
    Designation designation = Designation::main;
    bool designationSet = false;                 // false until the operator or the first switch-on rule set it
    juce::String token, tokenId, created;        // created: UTC ISO 8601 of the token
    juce::String peerId;                         // this computer's id (16 hex), made once
    struct Paired { juce::String peerId, host; } paired;   // the one peer paired (D11); cleared by NEW TOKEN and SET TOKEN
    int tcpPort = kDefaultTcpPort, udpPort = kDefaultUdpPort;
    juce::String iface = "wired";                // "wired" | "all" | an IPv4
    juce::String ifaceName;                      // the adapter's name as last resolved (follows a DHCP change)
    juce::String peerAddress;                    // BACKUP only: "host" or "host:tcpPort" when the MAIN's beacon does not reach it
    bool allowRouted = false;
    StandbyAudio standbyAudio = StandbyAudio::silent;
    juce::int64 epoch = 0;                       // the highest epoch this computer has heard or held: never decreases
    bool running = false;                        // true from start until a clean stop
    Role lastRole = Role::off;                   // at the last role change ("live" | "standby" | "ambiguous" | "off")
    juce::int64 liveEpoch = 0;                   // the settled term this computer last ran the show in (kept through BACKUP off,
                                                 // cleared by a stand-down in it)
    bool peerArmedAtLastBeat = false;            // the LIVE computer's view of the peer's armed bit
    bool byeArmed = false;                       // quit cleanly while LIVE with an armed peer (it took over on the bye)
    struct LastShow { juce::String showId, name, path; } lastShow;
    juce::StringArray peerAddresses;
    juce::String version, build;
};

class BackupConfig {
public:
    /** the two copies on Windows, the one on the Mac */
    static juce::Array<juce::File> defaultFiles();

    explicit BackupConfig(juce::Array<juce::File> files);   // loads synchronously
    ~BackupConfig();                                        // writes what is queued, then joins the writer

    /** I1, read before any other member of WebBridge exists: held when backup.json says enabled, or when a copy exists
     *  and none can be read (fail-safe). No file: false - byte for byte 0.42.0. */
    static bool bootHeldNow(const juce::Array<juce::File>& files = defaultFiles());
    bool bootHeld() const;

    BackupFile get() const;
    /** edits the state under the lock (the epoch is kept at the highest it was) and queues a write of all of it */
    void update(const std::function<void(BackupFile&)>& edit);
    /** waits for the queued write (at most timeoutMs); true when nothing is left to write */
    bool flushForQuit(int timeoutMs = 500);

    /** no copy parsed while one existed: BACKUP counts as on, held, never armed, until the pair is set up again */
    bool corrupt() const;
    /** computed at load: "first" (no file), "clean" (running:false), "unclean", "unclean-live" (running and lastRole live) */
    juce::String lastExit() const;
    bool anyFileAtLoad() const;
    /** "" or why every copy failed to write (the last write) */
    juce::String writeError() const;
    juce::Array<juce::File> files() const { return fileList; }

    // ---- pure pieces, for the tests
    struct Loaded { BackupFile file; bool anyFile = false; bool corrupt = false; juce::String lastExit = "first"; };
    static Loaded load(const juce::Array<juce::File>& files);
    static juce::var toVar(const BackupFile& f);
    static bool fromVar(const juce::var& v, BackupFile& out);
    static juce::String toText(const BackupFile& f);

private:
    void writerLoop();
    bool writeAll(const BackupFile& f);

    const juce::Array<juce::File> fileList;
    mutable std::mutex lock;
    BackupFile state;
    bool isCorrupt = false, anyFile = false;
    juce::String exitKind = "first", lastWriteError;

    // the writer: started by the first update(), so a computer that never uses BACKUP has no thread
    std::condition_variable wake, idle;
    std::unique_ptr<BackupFile> queued;
    bool writing = false, quitting = false;
    std::thread writer;
};

} // namespace strukture::backup
