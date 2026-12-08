#pragma once

// ESSENTIA panel, native side: LIVE analysis of the REALTIME capture on a worker thread, and SONG
// jobs that analyse a song file and write essentia.json beside it. The analysis is
// analysis/EssentiaFeatures (Essentia, AGPL-3.0, after EssentiaTD).
//
//   invoke("essentiaLive", [{ enable?, settings? }])
//     -> { ok, available, version, enabled, hearing, sampleRate, frameRate, frameSize, hopSize, generation,
//          frames, onsets, beats, dropped, cpu, warning, error, frame? }
//     LIVE stays on while the UI keeps asking: 5 s without a call and it stops itself.
//   invoke("essentiaSongStart", [{ path, out, settings?, tag?, channel? }]) -> { ok, jobId } | { ok: false, error }
//     channel 'left' / 'right': the music is on that side only (timecode on the other) - only it is analysed
//   invoke("essentiaSongStatus", [jobId]) -> { ok, state: running | done | error | cancelled, progress, error, summary }
//   invoke("essentiaSongCancel", [jobId])

#include "NativeRealtimeAudioAnalyzer.h"
#include "analysis/EssentiaFeatures.h"

#include <juce_core/juce_core.h>

#include <atomic>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

namespace strukture::ess
{

class EssentiaService : private NativeRealtimeAudioAnalyzer::CaptureTap
{
public:
    explicit EssentiaService(NativeRealtimeAudioAnalyzer& capture);
    ~EssentiaService() override;

    juce::var live(const juce::var& options);
    juce::var songStart(const juce::var& options);
    juce::var songStatus(const juce::String& jobId);
    juce::var songCancel(const juce::String& jobId);

    static Settings settingsFrom(const juce::var& v, Settings base = {});
    static juce::var settingsVar(const Settings& s);
    static juce::var frameVar(const Frame& f);
    // essentia.json: meta (format, version, settings, source, results) and the curves
    static juce::String songJson(const SongResult& r, const Settings& s, const juce::String& path, const juce::String& tag,
                                 const juce::String& channel = {});
    // decode a file to float channels (at most two; one for channel 'left' / 'right'), its sample rate; error on failure
    static bool decode(const juce::File& file, std::vector<std::vector<float>>& channels, double& sampleRate, juce::String& error,
                       const juce::String& channel = {});

    // tests: a capture block straight in, and the idle timeout
    void feedForTests(const float* const* channels, int numChannels, int numSamples, double rate) noexcept
    {
        captured(channels, numChannels, numSamples, rate);
    }
    void setIdleTimeoutForTests(double ms) noexcept { idleTimeoutMs.store(ms); }

private:
    void captured(const float* const* channels, int numChannels, int numSamples, double sampleRate) noexcept override;
    juce::var startLive();
    void stopLive();
    void workerLoop();

    NativeRealtimeAudioAnalyzer& capture;

    // audio thread -> worker: mono samples in a single-producer, single-consumer ring
    static constexpr uint64_t kRing = 1u << 18;
    std::vector<float> ring;
    std::atomic<uint64_t> writePos { 0 }, readPos { 0 };
    std::atomic<double> tapRate { 0.0 };
    std::atomic<uint64_t> rateChanges { 0 };
    std::atomic<uint64_t> droppedSamples { 0 };
    std::atomic<bool> tapOn { false };

    // the worker and what it publishes
    std::mutex lifecycle;
    std::thread worker;
    std::atomic<bool> workerRunning { false }, stopWorker { false };
    std::atomic<double> lastPollMs { 0.0 };
    std::atomic<double> idleTimeoutMs { 5000.0 };
    std::mutex settingsLock;
    Settings settings;
    std::atomic<uint64_t> settingsChanges { 0 };

    mutable std::mutex published;
    Frame latest;
    bool haveFrame = false;
    uint64_t frames = 0, onsets = 0, beats = 0, generation = 0;
    double sampleRate = 0.0, frameRate = 0.0, cpu = 0.0, lastAudioMs = 0.0;
    int frameSize = 0, hopSize = 0;
    std::string warning;

    // SONG jobs
    struct SongJob
    {
        juce::String id;
        std::thread thread;
        std::atomic<float> progress { 0.0f };
        std::atomic<bool> cancel { false };
        std::atomic<int> state { 0 };   // 0 running, 1 done, 2 error, 3 cancelled
        std::mutex m;
        juce::String error;
        juce::var summary;
    };
    std::mutex jobsLock;
    std::map<juce::String, std::unique_ptr<SongJob>> jobs;
    int64_t jobCounter = 0;
};

} // namespace strukture::ess
