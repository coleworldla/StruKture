#pragma once

// ESSENTIA: audio features by Essentia (Music Technology Group, Universitat Pompeu Fabra, AGPL-3.0),
// measured the way EssentiaTD (Darien Brito, AGPL-3.0) measures them for TouchDesigner - its chains,
// parameters and fixes, rewritten for StruKture's two uses:
//   LIVE - the REALTIME capture, frame by frame on a worker thread (EssentiaService);
//   SONG - a whole song file, the same frames plus what only the whole song can tell (its tempo and
//          beats from RhythmExtractor2013, its key, its EBU R128 loudness), stored with the song.
// Both run the same Analyzer, so a song's curves and the live meters are the same numbers.
//
// No Essentia header is included here: a build without Essentia (STRUKTURE_ESSENTIA=0) compiles the
// same interface and reports it unavailable.

#include <array>
#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace strukture::ess
{

constexpr int kMfcc = 13;
constexpr int kMel = 24;
constexpr int kContrast = 6;
constexpr int kChroma = 12;
constexpr int kSpectrumBands = 48;
constexpr float kSilenceLufs = -144.0f;

// One analysed frame. Values are in their own units; the UI scales them for ROUTING.
struct Frame
{
    double t = 0.0;                         // seconds into the stream at the end of this frame's hop

    // SPECTRAL (hann window, frameSize)
    float centroid = 0.0f;                  // Hz
    float rolloff = 0.0f;                   // Hz below which 85 % of the energy lies
    float flux = 0.0f;                      // L2 change of the spectrum since the last frame
    float hfc = 0.0f;                       // high frequency content (Masri)
    float complexity = 0.0f;                // number of spectral peaks
    float flatness = 0.0f;                  // 0 tonal .. 1 noise
    std::array<float, kMfcc> mfcc {};
    std::array<float, kMel> mel {};         // dB
    std::array<float, kContrast> contrast {};

    // TONAL (blackman-harris window, tonalFrameSize)
    float pitch = 0.0f;                     // Hz (PitchYinFFT), 0 = none
    float pitchConfidence = 0.0f;           // 0..1
    int note = -1;                          // pitch class 0 = C .. 11 = B, -1 = none
    std::array<float, kChroma> chroma {};   // HPCP, unit max
    int key = -1;                           // 0 = C .. 11 = B, -1 = not yet
    int scale = -1;                         // 0 major, 1 minor, -1 not yet
    float keyStrength = 0.0f;
    float dissonance = 0.0f;                // 0..1
    float inharmonicity = 0.0f;             // 0..1

    // RHYTHM
    float onsetStrength = 0.0f;             // the onset detection function
    bool onset = false;                     // an onset in this frame
    float bpm = 0.0f;
    float beatPhase = 0.0f;                 // 0 on the beat .. 1
    float beatConfidence = 0.0f;
    bool beat = false;                      // a beat in this frame

    // LOUDNESS (ITU-R BS.1770 K-weighting, EBU R128 windows and gates)
    float rms = 0.0f;                       // linear
    float zcr = 0.0f;                       // zero-crossing rate 0..1
    float momentary = kSilenceLufs;         // LUFS, 400 ms
    float shortTerm = kSilenceLufs;         // LUFS, 3 s
    float integrated = kSilenceLufs;        // LUFS, gated, since the stream started
    float range = 0.0f;                     // LU, max - min over the short-term window

    // SPECTRUM: dB in kSpectrumBands log-spaced bands, 30 Hz .. 16 kHz
    std::array<float, kSpectrumBands> spectrum {};
};

struct Settings
{
    // onset detection function: hfc, complex, flux, melflux, rms
    std::string onsetMethod = "hfc";
    float onsetSensitivity = 0.5f;          // 0 rarely .. 1 often
    int bpmMin = 70;
    int bpmMax = 180;
    // Key profile: bgate, edma, edmm, temperley, krumhansl, shaath, diatonic ...
    std::string keyProfile = "bgate";
    float keySeconds = 12.0f;               // LIVE: the key of this much of the past
};

// Frame and hop sizes for a sample rate: ~46 ms analysis frames at 44.1 / 48 kHz, twice that for the
// tonal frame (semitone resolution, as EssentiaTD's auto size), a quarter-frame hop (~86-94 a second).
int frameSizeFor(double sampleRate) noexcept;
int tonalFrameSizeFor(double sampleRate) noexcept;
int hopSizeFor(double sampleRate) noexcept;

const char* noteName(int pitchClass) noexcept;   // "C" .. "B", "" for -1

// True when this build carries Essentia. initError() says why it would not start.
bool available() noexcept;
std::string version();
std::string initError();

// One mono stream, frame by frame. Not thread-safe: one thread feeds it.
class Analyzer
{
public:
    Analyzer(double sampleRate, const Settings& settings);
    ~Analyzer();
    Analyzer(const Analyzer&) = delete;
    Analyzer& operator=(const Analyzer&) = delete;

    double sampleRate() const noexcept;
    int frameSize() const noexcept;
    int tonalFrameSize() const noexcept;
    int hopSize() const noexcept;
    double frameRate() const noexcept;
    // non-empty when an algorithm would not configure (the others still run)
    std::string warning() const;
    bool ok() const noexcept;

    // Feed samples; onFrame runs once per hop, on this thread.
    void push(const float* mono, int numSamples, const std::function<void(const Frame&)>& onFrame);
    // the onset detection function so far (SONG: Essentia's Onsets picks the song's onsets from it)
    const std::vector<float>& onsetCurve() const noexcept;
    void keepOnsetCurve(bool keep) noexcept;
    // SONG: the averaged key chroma of everything pushed, and the key it gives
    void songKey(int& key, int& scale, float& strength) const;
    void reset();

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

// ---- SONG: a whole file

struct SongCurves
{
    double fps = 0.0;                       // curve frames a second
    std::vector<std::string> names;         // one per curve
    std::vector<std::vector<float>> values; // [curve][frame]
};

struct SongResult
{
    bool ok = false;
    std::string error;
    std::string warning;
    double duration = 0.0;
    double sampleRate = 0.0;                // the file's
    // RhythmExtractor2013 (multifeature) on the song at 44.1 kHz
    float bpm = 0.0f;
    float bpmConfidence = 0.0f;
    std::vector<float> beats;               // seconds
    std::vector<float> onsets;              // seconds (Essentia's Onsets over the ODF)
    int key = -1, scale = -1;
    float keyStrength = 0.0f;
    // LoudnessEBUR128 on the stereo file
    float integrated = kSilenceLufs;
    float loudnessRange = 0.0f;
    float peak = 0.0f;                      // sample peak, linear
    SongCurves curves;
};

// interleaved=false: channels[c][i]; the file's own rate. progress 0..1; cancel stops it early.
SongResult analyzeSong(const std::vector<std::vector<float>>& channels, double sampleRate, const Settings& settings,
                       std::atomic<float>* progress, const std::atomic<bool>* cancel);

} // namespace strukture::ess
