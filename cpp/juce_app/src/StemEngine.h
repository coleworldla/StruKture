#pragma once

#include <juce_core/juce_core.h>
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
class StemEngine : private juce::Thread {
public:
    /** "::progress 42 downloading the large-v3 model" → 0.42 + stage; false for any other line. */
    static bool parseProgressLine(const juce::String& line, double& progress01, juce::String& stage);
    /** Helpers/strukture_stems_probe.py's device line {"stems": true, "device", "gpu", "cuda", "note"} → its fields;
        false for any other line. The device is "cuda", "mps" or "cpu" (anything else reads as "cpu"). */
    static bool parseStemsProbeLine(const juce::String& line, juce::String& device, juce::String& gpu,
                                    juce::String& cudaBuild, juce::String& note);
    StemEngine();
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

    // { root, pythonPath, exists, state, message, version, log, busy,
    //   stemsDevice (cuda | mps | cpu | "" before a check), stemsGpu, stemsCuda, stemsNote,
    //   lyricsVersion, lyricsModelPath, lyricsModelSha256,
    //   earshotState (unknown | missing | installing | ready | error), earshotMessage, earshot (the probe's JSON) }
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
    bool cancel();

    bool isReady() const;

private:
    void run() override;
    int runCommand(const juce::StringArray& command, juce::String& lastLine);
    void setState(const juce::String& state, const juce::String& message);
    void appendLog(const juce::String& text);
    juce::StringArray checkCommand() const;
    juce::StringArray lyricsProbeCommand() const;
    void probeLyrics();
    void probeEarshot();
    void setEarshot(const juce::String& newState, const juce::String& newMessage);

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
    juce::File helpers;
    juce::StringArray logLines;
    juce::String pendingKind;
    juce::StringArray pendingCommand;
    std::unique_ptr<juce::ChildProcess> process;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(StemEngine)
};
