#pragma once

#include "HelperProcess.h"

#include <juce_core/juce_core.h>
#include <atomic>
#include <memory>

// Managed stem-separation engine: a private Python virtual environment with
// Demucs that the app installs on demand into the user's local application-data
// folder — PyTorch with CUDA when an NVIDIA GPU passed the installer's test
// separation (GPU STEMS, 0.52.2), else the CPU PyTorch. The native stem
// separator shells out to it, so "Create stems" produces real DRUMS / BASS /
// VOCALS / OTHER files without the user managing Python themselves.
//
// State machine: idle → checking → ready | missing | error
//                idle → installing → checking → ready | error
// A cancelled install is followed by a check (what is there may still work); a cancelled check goes back to the state before.
class StemEngine : private juce::Thread {
public:
    /** "::progress 42 downloading the large-v3 model" → 0.42 + stage; false for any other line. */
    static bool parseProgressLine(const juce::String& line, double& progress01, juce::String& stage);
    /** Helpers/strukture_stems_probe.py's device line {"stems": true, "device", "gpu", "cuda", "note"} → its fields;
        false for any other line. The device is "cuda", "mps" or "cpu" (anything else reads as "cpu"). */
    static bool parseStemsProbeLine(const juce::String& line, juce::String& device, juce::String& gpu,
                                    juce::String& cudaBuild, juce::String& note);
    /** `engineRoot`: a test's own folder; File() is the app's (root()) */
    explicit StemEngine(const juce::File& engineRoot = {});
    ~StemEngine() override;

    juce::File root() const;
    juce::File pythonPath() const;
    // Lyrics engine (faster-whisper) lives in the same environment; its model
    // is downloaded by the installer into <root>/models/faster-whisper-base with
    // a tree-hash sidecar the timed-transcript worker verifies against.
    juce::File lyricsModelDir() const;
    juce::File lyricsModelHashFile() const;
    // EARSHOT [0.46.0]: earshot (a model hears songs over the MCP) lives in the same environment, its models in
    // <root>/earshot. INSTALL EARSHOT runs Helpers/install_earshot.ps1 / .sh; every check probes it
    // (Helpers/strukture_earshot.py --probe).
    juce::File earshotHome() const;
    // DeFormer: a second way to make stems, run by the same Python. INSTALL DEFORMER runs Helpers/install_deformer.ps1 /
    // .sh, which downloads Meta's code and models into <root>/deformer and writes deformer.json there last.
    juce::File deformerHome() const;

    // { root, pythonPath, exists, state, message, version, log, busy,
    //   stemsDevice (cuda | mps | cpu | "" before a check), stemsGpu, stemsCuda, stemsNote,
    //   lyricsVersion, lyricsModelPath, lyricsModelSha256,
    //   earshotState (unknown | missing | installing | ready | error), earshotMessage, earshot (the probe's JSON),
    //   deformerState (missing | installing | ready | error), deformerMessage }
    juce::var status() const;

    // Verifies the environment (imports demucs/torch and names the stems' device
    // with Helpers/strukture_stems_probe.py, then probes the lyrics engine with
    // Helpers/strukture_lyrics_probe.py) on a background thread.
    bool startCheck(const juce::File& helpersDir);
    // Runs the bundled installer script (Helpers/install_stem_engine.ps1 / .sh),
    // then verifies. Returns false when a job is already running.
    bool startInstall(const juce::File& helpersDir);
    // Runs Helpers/install_earshot.ps1 / .sh into the ready environment, then probes it. False when a job is running.
    bool startEarshotInstall(const juce::File& helpersDir);
    // Runs Helpers/install_deformer.ps1 / .sh beside the ready environment. False when a job is running.
    bool startDeformerInstall(const juce::File& helpersDir);
    // Ends the running program with everything it started (the installer's pip) - once pip is done, when it is exchanging a
    // package: the old one is gone by then and the new one not there. False when no job runs.
    bool cancel();

    bool isReady() const;

private:
    void run() override;
    int runCommand(const juce::StringArray& command, juce::String& lastLine);
    /** the job was cancelled, or the app is closing */
    bool stopped() const { return cancelRequested.load() || threadShouldExit(); }
    void setState(const juce::String& state, const juce::String& message);
    void appendLog(const juce::String& text);
    void notePip(const juce::String& line);
    juce::StringArray checkCommand() const;
    juce::StringArray lyricsProbeCommand() const;
    void probeLyrics();
    void probeEarshot();
    void setEarshot(const juce::String& newState, const juce::String& newMessage);
    void setDeformer(const juce::String& newState, const juce::String& newMessage);

    const juce::File ownRoot;
    mutable juce::CriticalSection lock;
    juce::String state { "idle" };
    juce::String message;
    juce::String version;
    // GPU STEMS [0.52.2]: where Demucs runs, from the engine check
    juce::String stemsDevice;
    juce::String stemsGpu;
    juce::String stemsCuda;
    juce::String stemsNote;
    juce::String lyricsVersion;
    int lyricsCuda = 0;
    /** install progress 0–1 and its stage, from the installer's "::progress <pct> <stage>" lines */
    double progress01 = 0.0;
    juce::String stage;
    juce::var lyricsModels;
    juce::String earshotState { "unknown" };
    juce::String earshotMessage;
    juce::var earshotProbe;
    /** "installing" or "error"; "" = what its folder says */
    juce::String deformerState;
    juce::String deformerMessage;
    juce::File helpers;
    juce::StringArray logLines;
    juce::String pendingKind;
    juce::StringArray pendingCommand;
    /** made and dropped by the job's thread alone (runCommand); cancel() only ends it, both under `lock` */
    std::unique_ptr<strukture::HelperProcess> process;
    std::atomic<bool> cancelRequested { false };
    /** pip took an installed package away and has not put the new one in place, or the script holds several such steps
     *  together ("::swap begin" ... "::swap end": PyTorch and torchaudio). Under `lock` */
    bool exchanging = false, swapping = false;
    /** where a cancelled check goes back to */
    juce::String stateBefore { "idle" };
    juce::String messageBefore;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(StemEngine)
};
