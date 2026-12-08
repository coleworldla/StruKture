// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ESSENTIA's analysis (EssentiaFeatures.h). The chains, parameters and the fixes they carry follow
// EssentiaTD (Darien Brito, AGPL-3.0) - EssentiaSpectralCHOP, EssentiaTonalCHOP, EssentiaRhythmCHOP,
// EssentiaLoudnessCHOP - credited where each one is used below.

#include "EssentiaFeatures.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <deque>
#include <mutex>
#include <numeric>

#ifndef STRUKTURE_ESSENTIA
#define STRUKTURE_ESSENTIA 0
#endif

#if STRUKTURE_ESSENTIA
#include <complex>
#include <essentia/algorithmfactory.h>
#include <essentia/debugging.h>
#include <essentia/essentia.h>
#include <essentia/utils/tnt/tnt_array2d.h>
#endif

namespace strukture::ess
{

int frameSizeFor(double sampleRate) noexcept { return sampleRate > 50000.0 ? 4096 : 2048; }
int tonalFrameSizeFor(double sampleRate) noexcept { return frameSizeFor(sampleRate) * 2; }
int hopSizeFor(double sampleRate) noexcept { return frameSizeFor(sampleRate) / 4; }

const char* noteName(int pc) noexcept
{
    static const char* names[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
    return pc >= 0 && pc < 12 ? names[pc] : "";
}

namespace
{
int pitchClassOf(const std::string& key)
{
    static const char* names[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
    static const char* flats[12] = { "C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B" };
    for (int i = 0; i < 12; ++i)
        if (key == names[i] || key == flats[i])
            return i;
    return -1;
}

// ITU-R BS.1770-4 K-weighting (EssentiaLoudnessCHOP computeKWeightShelf / computeKWeightHighpass):
// the head-shelf and the RLB high-pass, from their analog prototypes by the bilinear transform at any rate.
struct Biquad
{
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    double z1 = 0, z2 = 0;
    double process(double x) noexcept
    {
        const double y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        return y;
    }
    void reset() noexcept { z1 = z2 = 0; }
};

Biquad kShelf(double fs)
{
    const double pi = 3.14159265358979323846;
    const double db = 3.999843853973347, f0 = 1681.974450955533, Q = 0.7071752369554196;
    const double K = std::tan(pi * f0 / fs);
    const double Vh = std::pow(10.0, db / 20.0);
    const double Vb = std::pow(Vh, 0.4996667741545416);
    const double a0 = 1.0 + K / Q + K * K;
    Biquad b;
    b.b0 = (Vh + Vb * K / Q + K * K) / a0;
    b.b1 = 2.0 * (K * K - Vh) / a0;
    b.b2 = (Vh - Vb * K / Q + K * K) / a0;
    b.a1 = 2.0 * (K * K - 1.0) / a0;
    b.a2 = (1.0 - K / Q + K * K) / a0;
    return b;
}

Biquad kHighpass(double fs)
{
    const double pi = 3.14159265358979323846;
    const double f0 = 38.13547087602444, Q = 0.5003270373238773;
    const double K = std::tan(pi * f0 / fs);
    const double a0 = 1.0 + K / Q + K * K;
    Biquad b;
    b.b0 = 1.0 / a0;
    b.b1 = -2.0 / a0;
    b.b2 = 1.0 / a0;
    b.a1 = 2.0 * (K * K - 1.0) / a0;
    b.a2 = (1.0 - K / Q + K * K) / a0;
    return b;
}

constexpr double kLufsOffset = -0.691;          // BS.1770 mono
constexpr double kAbsGatePower = 1.0e-7;        // -70 LUFS (offset cancels in the power round trip)

float lufsOfPower(double meanSquare) noexcept
{
    return meanSquare > 0.0 ? static_cast<float>(kLufsOffset + 10.0 * std::log10(meanSquare)) : kSilenceLufs;
}
} // namespace

#if STRUKTURE_ESSENTIA

namespace
{
using essentia::Real;
using Algo = std::unique_ptr<essentia::standard::Algorithm>;

std::once_flag initOnce;
bool initOk = false;
std::string initMessage;

bool ensureInit()
{
    // EssentiaInit.h: init once; Essentia's Logger is one unguarded deque that a LIVE worker and a
    // SONG job inside compute() at once would race (PitchYinFFT warns per frame) - logging off.
    std::call_once(initOnce, [] {
        try
        {
            essentia::init();
            essentia::warningLevelActive = false;
            essentia::infoLevelActive = false;
            essentia::errorLevelActive = false;
            initOk = true;
        }
        catch (const std::exception& e) { initMessage = std::string("essentia::init() failed: ") + e.what(); }
        catch (...) { initMessage = "essentia::init() failed"; }
    });
    return initOk;
}

void note(std::string& failed, const char* label, const char* why)
{
    if (! failed.empty())
        failed += ", ";
    failed += label;
    if (why != nullptr && *why != 0)
    {
        failed += " (";
        failed += why;
        failed += ")";
    }
}

// Each create guarded on its own (EssentiaSpectralCHOP::configureAlgorithms): a parameter one algorithm
// rejects disables that feature alone; its pointer stays null and the frame skips it.
template <typename... Args>
Algo make(std::string& failed, const char* name, Args&&... args)
{
    try
    {
        return Algo(essentia::standard::AlgorithmFactory::create(name, std::forward<Args>(args)...));
    }
    catch (const std::exception& e) { note(failed, name, e.what()); }
    catch (...) { note(failed, name, nullptr); }
    return {};
}

// Essentia's streaming::Key does this to the averaged chroma before correlating; standard::Key does not
// (EssentiaTonalCHOP preprocessKeyPcp): unit max, bins under 0.2 to zero.
void preprocessKeyPcp(std::vector<Real>& pcp)
{
    if (pcp.empty())
        return;
    const Real peak = *std::max_element(pcp.begin(), pcp.end());
    if (peak <= 0)
        return;
    for (auto& v : pcp)
    {
        v /= peak;
        if (v < 0.2f)
            v = 0;
    }
}
} // namespace

bool available() noexcept { return true; }

std::string version()
{
#ifdef ESSENTIA_GIT_SHA
    return std::string(essentia::version) + " (" + std::string(ESSENTIA_GIT_SHA).substr(0, 7) + ")";
#else
    return essentia::version;
#endif
}

std::string initError()
{
    ensureInit();
    return initMessage;
}

struct Analyzer::Impl
{
    double sr = 44100.0;
    Settings settings;
    int N = 2048, NT = 4096, H = 512;
    double frameRate = 0.0;
    bool algorithmsOk = false;
    std::string warning;

    // the last NT samples, oldest first; the hop being filled
    std::vector<Real> hist, hop;
    int hopFill = 0;
    uint64_t hops = 0;

    // spectral
    Algo window, fft, c2p, centroid, flux, rolloff, hfc, complexity, flatness, mfcc, mel, contrast, zcr, onsetDet;
    std::vector<Real> frame, windowed, mag, phase, mfccBands, mfccOut, melOut, contrastOut, valleyOut;
    std::vector<std::complex<Real>> fftOut;
    bool fluxPrimed = false;

    // tonal
    Algo windowT, spectrumT, pitch, peaks, hpcp, whitening, keyHpcp, key, dissonance, inharmonicity;
    std::vector<Real> windowedT, magT, peakF, peakM, sortedF, sortedM, whiteM, chroma, keyChroma, keyPcp;
    std::vector<size_t> order;
    std::deque<std::vector<Real>> keyFrames;   // LIVE: the last keySeconds of key chroma
    size_t keyFramesMax = 1;
    std::vector<double> songKeySum;            // SONG: every frame's key chroma
    uint64_t songKeyCount = 0;
    int tonalEvery = 2;

    // rhythm (EssentiaRhythmCHOP): adaptive onset threshold, TempoTapDegara over the ODF history, beat phase
    std::deque<float> odfLookback;
    float decayThreshold = 0, odfRunningPeak = 0;
    bool frameSilent = false;
    int64_t framesSinceOnset = 1 << 20;
    std::vector<float> odfHistory;
    size_t odfWrite = 0, odfFill = 0;
    int tempoCounter = 0;
    double accumulatedTime = 0.0;
    std::vector<double> lastTicks;
    float currentBpm = 120.0f, beatConfidence = 0.0f, beatPhase = 0.0f;
    bool liveRhythm = true;
    bool keepOnset = false;
    std::vector<float> onsetCurve;

    // loudness (EssentiaLoudnessCHOP, on each hop's new samples)
    Biquad shelf, highpass;
    std::vector<double> hopPower;              // mean K-weighted square of each hop, a ring
    size_t hopPowerWrite = 0, hopPowerFill = 0;
    size_t momentaryHops = 1, shortHops = 1, blockEvery = 1;
    std::deque<float> momentaryHistory;        // momentary LUFS over the short-term window (RANGE)
    std::vector<float> blockPowers;            // 400 ms blocks every 100 ms, for the gated integrated loudness
    double absGatedSum = 0;
    size_t absGatedCount = 0;
    int integratedCounter = 0;
    float integrated = kSilenceLufs;

    // spectrum display: band edges as bins
    std::vector<std::pair<int, int>> bandBins;

    Frame out;

    Impl(double rate, const Settings& s) : sr(rate > 0 ? rate : 44100.0), settings(s)
    {
        N = frameSizeFor(sr);
        NT = tonalFrameSizeFor(sr);
        H = hopSizeFor(sr);
        frameRate = sr / H;
        hist.assign(static_cast<size_t>(NT), 0.0f);
        hop.assign(static_cast<size_t>(H), 0.0f);
        frame.assign(static_cast<size_t>(N), 0.0f);
        configure();
    }

    void configure()
    {
        if (! ensureInit())
        {
            warning = initMessage;
            return;
        }
        std::string failed;
        const Real rate = static_cast<Real>(sr);
        const Real nyquist = rate / 2;
        const int bins = N / 2 + 1, binsT = NT / 2 + 1;

        window = make(failed, "Windowing", "type", std::string("hann"), "size", N, "zeroPadding", 0, "normalized", true);
        fft = make(failed, "FFT", "size", N);
        c2p = make(failed, "CartesianToPolar");
        centroid = make(failed, "Centroid", "range", nyquist);
        flux = make(failed, "Flux", "norm", std::string("L2"), "halfRectify", true);
        rolloff = make(failed, "RollOff", "sampleRate", rate, "cutoff", Real(0.85));
        hfc = make(failed, "HFC", "sampleRate", rate, "type", std::string("Masri"));
        complexity = make(failed, "SpectralComplexity", "sampleRate", rate, "magnitudeThreshold", Real(0.005));
        flatness = make(failed, "Flatness");
        mfcc = make(failed, "MFCC", "inputSize", bins, "numberCoefficients", kMfcc, "numberBands", 40, "sampleRate", rate,
                    "lowFrequencyBound", Real(0), "highFrequencyBound", std::min<Real>(11000, nyquist));
        mel = make(failed, "MelBands", "inputSize", bins, "numberBands", kMel, "sampleRate", rate, "type", std::string("power"),
                   "lowFrequencyBound", Real(0), "highFrequencyBound", std::min<Real>(16000, nyquist));
        contrast = make(failed, "SpectralContrast", "frameSize", N, "sampleRate", rate, "numberBands", kContrast,
                        "lowFrequencyBound", Real(20), "highFrequencyBound", std::min<Real>(11000, nyquist - 1));
        zcr = make(failed, "ZeroCrossingRate");
        onsetDet = make(failed, "OnsetDetection", "method", settings.onsetMethod, "sampleRate", rate);

        windowT = make(failed, "Windowing", "type", std::string("hann"), "size", NT, "zeroPadding", 0, "normalized", true);
        spectrumT = make(failed, "Spectrum", "size", NT);
        pitch = make(failed, "PitchYinFFT", "frameSize", NT, "sampleRate", rate, "minFrequency", Real(40), "maxFrequency", Real(2000));
        peaks = make(failed, "SpectralPeaks", "sampleRate", rate, "maxPeaks", 60, "orderBy", std::string("magnitude"),
                     "magnitudeThreshold", Real(0.00001), "minFrequency", Real(20), "maxFrequency", std::min<Real>(5000, nyquist));
        hpcp = make(failed, "HPCP", "size", kChroma, "sampleRate", rate, "harmonics", 4, "referenceFrequency", Real(440),
                    "nonLinear", false, "normalized", std::string("unitMax"), "weightType", std::string("cosine"),
                    "maxFrequency", std::min<Real>(3500, nyquist), "minFrequency", Real(20), "bandPreset", false);
        // the key: KeyExtractor's chain (peaks -> SpectralWhitening -> HPCP -> Key), as EssentiaTonalCHOP
        whitening = make(failed, "SpectralWhitening", "sampleRate", rate, "maxFrequency", std::min<Real>(5000, nyquist));
        keyHpcp = make(failed, "HPCP", "size", kChroma, "sampleRate", rate, "harmonics", 4, "referenceFrequency", Real(440),
                       "nonLinear", false, "normalized", std::string("none"), "weightType", std::string("cosine"),
                       "maxFrequency", std::min<Real>(5000, nyquist), "minFrequency", Real(25), "bandPreset", false);
        // usePolyphony / useThreeChords default to true and lean the key toward the subdominant (EssentiaTonalCHOP)
        key = make(failed, "Key", "profileType", settings.keyProfile, "usePolyphony", false, "useThreeChords", false,
                   "numHarmonics", 4, "slope", Real(0.6));
        dissonance = make(failed, "Dissonance");
        inharmonicity = make(failed, "Inharmonicity");

        warning = failed.empty() ? std::string() : "not configured: " + failed;
        algorithmsOk = window && fft && c2p;

        windowed.assign(static_cast<size_t>(N), 0.0f);
        mag.assign(static_cast<size_t>(bins), 0.0f);
        phase.assign(static_cast<size_t>(bins), 0.0f);
        windowedT.assign(static_cast<size_t>(NT), 0.0f);
        magT.assign(static_cast<size_t>(binsT), 0.0f);
        chroma.assign(kChroma, 0.0f);
        keyChroma.assign(kChroma, 0.0f);
        songKeySum.assign(kChroma, 0.0);

        const double tonalRate = frameRate / tonalEvery;
        keyFramesMax = static_cast<size_t>(std::max(1.0, std::round(std::max(1.0f, settings.keySeconds) * tonalRate)));

        odfHistory.assign(static_cast<size_t>(std::max(64.0, std::round(8.0 * frameRate))), 0.0f);

        shelf = kShelf(sr);
        highpass = kHighpass(sr);
        momentaryHops = static_cast<size_t>(std::max(1.0, std::round(0.4 * frameRate)));
        shortHops = static_cast<size_t>(std::max(1.0, std::round(3.0 * frameRate)));
        blockEvery = static_cast<size_t>(std::max(1.0, std::round(0.1 * frameRate)));
        hopPower.assign(shortHops, 0.0);

        // the display spectrum: 30 Hz .. 16 kHz in kSpectrumBands log bands, at least one bin each
        bandBins.clear();
        const double lo = 30.0, hi = std::min(16000.0, sr / 2.0);
        const double binHz = sr / N;
        for (int b = 0; b < kSpectrumBands; ++b)
        {
            const double f0 = lo * std::pow(hi / lo, static_cast<double>(b) / kSpectrumBands);
            const double f1 = lo * std::pow(hi / lo, static_cast<double>(b + 1) / kSpectrumBands);
            int k0 = static_cast<int>(std::floor(f0 / binHz + 0.5));
            int k1 = static_cast<int>(std::floor(f1 / binHz + 0.5));
            k0 = std::clamp(k0, 1, bins - 1);
            k1 = std::clamp(std::max(k1, k0 + 1), k0 + 1, bins);
            bandBins.emplace_back(k0, k1);
        }
    }

    void reset()
    {
        std::fill(hist.begin(), hist.end(), 0.0f);
        hopFill = 0;
        hops = 0;
        fluxPrimed = false;
        if (flux) flux->reset();
        keyFrames.clear();
        std::fill(songKeySum.begin(), songKeySum.end(), 0.0);
        songKeyCount = 0;
        odfLookback.clear();
        decayThreshold = odfRunningPeak = 0;
        framesSinceOnset = 1 << 20;
        std::fill(odfHistory.begin(), odfHistory.end(), 0.0f);
        odfWrite = odfFill = 0;
        tempoCounter = 0;
        accumulatedTime = 0;
        lastTicks.clear();
        currentBpm = 120.0f;
        beatConfidence = beatPhase = 0;
        onsetCurve.clear();
        shelf.reset();
        highpass.reset();
        std::fill(hopPower.begin(), hopPower.end(), 0.0);
        hopPowerWrite = hopPowerFill = 0;
        momentaryHistory.clear();
        blockPowers.clear();
        absGatedSum = 0;
        absGatedCount = 0;
        integrated = kSilenceLufs;
        out = Frame {};
    }

    template <typename F>
    void guarded(F&& f)
    {
        try { f(); }
        catch (...) {}
    }

    // ---- loudness

    void loudness(const Real* s, int n)
    {
        double sum = 0;
        for (int i = 0; i < n; ++i)
        {
            const double y = highpass.process(shelf.process(static_cast<double>(s[i])));
            sum += y * y;
        }
        hopPower[hopPowerWrite] = sum / std::max(1, n);
        hopPowerWrite = (hopPowerWrite + 1) % hopPower.size();
        hopPowerFill = std::min(hopPowerFill + 1, hopPower.size());

        const auto meanOf = [this](size_t count) {
            count = std::min(count, hopPowerFill);
            if (count == 0) return 0.0;
            double acc = 0;
            for (size_t k = 0; k < count; ++k)
                acc += hopPower[(hopPowerWrite + hopPower.size() - 1 - k) % hopPower.size()];
            return acc / static_cast<double>(count);
        };
        const double momentaryPower = meanOf(momentaryHops);
        out.momentary = lufsOfPower(momentaryPower);
        out.shortTerm = lufsOfPower(meanOf(shortHops));

        momentaryHistory.push_back(out.momentary);
        while (momentaryHistory.size() > shortHops)
            momentaryHistory.pop_front();
        float mn = 0, mx = 0;
        bool any = false;
        for (const float v : momentaryHistory)
        {
            if (v < -70.0f) continue;   // the absolute gate: silence is not range
            mn = any ? std::min(mn, v) : v;
            mx = any ? std::max(mx, v) : v;
            any = true;
        }
        out.range = any ? mx - mn : 0.0f;

        // EBU R128 integrated: 400 ms blocks every 100 ms, the -70 LUFS absolute gate kept incrementally,
        // the -10 LU relative gate recomputed a few times a second (a scan of every block)
        if (hops % blockEvery == 0 && hopPowerFill >= momentaryHops)
        {
            if (blockPowers.size() >= 200000)
            {
                blockPowers.erase(blockPowers.begin(), blockPowers.begin() + 50000);
                absGatedSum = 0;
                absGatedCount = 0;
                for (const float p : blockPowers)
                    if (p >= kAbsGatePower) { absGatedSum += p; ++absGatedCount; }
            }
            blockPowers.push_back(static_cast<float>(momentaryPower));
            if (momentaryPower >= kAbsGatePower)
            {
                absGatedSum += momentaryPower;
                ++absGatedCount;
            }
            if (++integratedCounter >= 5)
            {
                integratedCounter = 0;
                if (absGatedCount == 0)
                    integrated = kSilenceLufs;
                else
                {
                    const double relGate = absGatedSum / static_cast<double>(absGatedCount) * 0.1;
                    double s2 = 0;
                    size_t c2 = 0;
                    for (const float p : blockPowers)
                        if (p >= kAbsGatePower && p >= relGate) { s2 += p; ++c2; }
                    integrated = c2 > 0 ? lufsOfPower(s2 / static_cast<double>(c2)) : kSilenceLufs;
                }
            }
        }
        out.integrated = integrated;
    }

    // ---- rhythm (EssentiaRhythmCHOP detectOnset / updateTempoEstimate / updateBeatPhase, on the hop clock)

    bool detectOnset(float odf)
    {
        const double fr = frameRate;
        const size_t lookback = static_cast<size_t>(std::max(1L, std::lround((5.0 / 60.0) * fr)));
        const float decay = std::exp(-1.0f / (0.158f * static_cast<float>(fr)));
        const auto push = [&](float v) {
            odfLookback.push_back(v);
            while (odfLookback.size() > lookback)
                odfLookback.pop_front();
        };
        odfRunningPeak = std::max(odf, odfRunningPeak * 0.999f);
        if (odf < std::max(1.0e-6f, 0.01f * odfRunningPeak))
        {
            frameSilent = true;
            decayThreshold *= decay;
            push(odf);
            return false;
        }
        frameSilent = false;
        const bool hadHistory = ! odfLookback.empty();
        float mean = 0;
        if (hadHistory)
            mean = std::accumulate(odfLookback.begin(), odfLookback.end(), 0.0f) / static_cast<float>(odfLookback.size());
        push(odf);
        const float factor = 1.0f + 3.0f * (1.0f - std::clamp(settings.onsetSensitivity, 0.0f, 1.0f));
        // A hit's ODF climbs over two or three hops (the frame is four hops long), and each climb clears a threshold
        // set from the hop before: once an onset fires, 50 ms pass before the next, and the climb's peak still raises
        // the threshold, so the hit fires once, on its first hop.
        ++framesSinceOnset;
        const bool refractory = framesSinceOnset < std::max<int64_t>(1, std::lround(0.05 * fr));
        const bool isOnset = ! refractory && hadHistory && odf > mean * factor && odf > decayThreshold;
        if (isOnset)
            framesSinceOnset = 0;
        decayThreshold = isOnset || refractory ? std::max(decayThreshold * decay, odf * 1.1f) : decayThreshold * decay;
        return isOnset;
    }

    void updateTempo()
    {
        const int interval = std::max(1, static_cast<int>(std::lround(1.5 * frameRate)));
        if (++tempoCounter < interval)
            return;
        if (odfFill < static_cast<size_t>(2.0 * frameRate))
            return;
        tempoCounter = 0;
        const size_t len = std::min(odfFill, odfHistory.size());
        const size_t start = odfFill < odfHistory.size() ? 0 : odfWrite;
        std::vector<Real> odf(len);
        for (size_t i = 0; i < len; ++i)
            odf[i] = std::max(0.0f, odfHistory[(start + i) % odfHistory.size()]);
        // silence carries no tempo (TempoTapDegara on zeros pins to the top of the range)
        if (*std::max_element(odf.begin(), odf.end()) <= 0.0f)
        {
            beatConfidence = 0;
            return;
        }
        const double duration = static_cast<double>(len) / frameRate;
        try
        {
            int lo = std::clamp(settings.bpmMin, 40, 180);
            int hi = std::clamp(settings.bpmMax, 60, 250);
            if (hi - lo < 20)
                hi = std::min(250, lo + 20);
            Algo tap(essentia::standard::AlgorithmFactory::create("TempoTapDegara",
                "sampleRateODF", static_cast<Real>(frameRate), "resample", std::string("x2"), "minTempo", lo, "maxTempo", hi));
            std::vector<Real> ticks;
            tap->input("onsetDetections").set(odf);
            tap->output("ticks").set(ticks);
            tap->compute();
            if (ticks.size() >= 2)
            {
                const double bufferStart = accumulatedTime - duration;
                lastTicks.resize(ticks.size());
                for (size_t i = 0; i < ticks.size(); ++i)
                    lastTicks[i] = bufferStart + static_cast<double>(ticks[i]);
                std::vector<float> intervals;
                for (size_t i = 1; i < ticks.size(); ++i)
                    if (ticks[i] - ticks[i - 1] > 0)
                        intervals.push_back(ticks[i] - ticks[i - 1]);
                if (! intervals.empty())
                {
                    std::vector<float> sorted = intervals;
                    std::sort(sorted.begin(), sorted.end());
                    const float median = sorted[sorted.size() / 2];
                    if (median > 0)
                        currentBpm = std::clamp(60.0f / median, static_cast<float>(settings.bpmMin), static_cast<float>(settings.bpmMax));
                }
                if (intervals.size() >= 2)
                {
                    const float m = std::accumulate(intervals.begin(), intervals.end(), 0.0f) / intervals.size();
                    float var = 0;
                    for (const float iv : intervals) var += (iv - m) * (iv - m);
                    var /= intervals.size();
                    const float cv = m > 0 ? std::sqrt(var) / m : 1.0f;
                    beatConfidence = std::clamp(1.0f - cv * 2.0f, 0.0f, 1.0f);
                }
            }
        }
        catch (...) {}
    }

    bool updateBeatPhase(double dt)
    {
        const float bpm = std::clamp(currentBpm, static_cast<float>(settings.bpmMin), static_cast<float>(settings.bpmMax));
        accumulatedTime += dt;
        double p = beatPhase + bpm * dt / 60.0;
        if (lastTicks.size() >= 2)
        {
            double last = -1, next = -1;
            for (const double tk : lastTicks)
            {
                if (tk <= accumulatedTime) last = tk;
                else { next = tk; break; }
            }
            if (last >= 0)
            {
                const double period = 60.0 / bpm;
                if (next < 0) p = (accumulatedTime - last) / period;
                else if (next - last > 0.001) p = (accumulatedTime - last) / (next - last);
            }
        }
        p = std::fmod(p, 1.0);
        if (p < 0) p += 1.0;
        if (! std::isfinite(p)) p = 0;
        const bool edge = p < static_cast<double>(beatPhase) - 0.5;
        beatPhase = static_cast<float>(p);
        out.bpm = bpm;
        out.beatPhase = beatPhase;
        out.beatConfidence = beatConfidence;
        return edge;
    }

    // ---- one hop

    void processHop(const std::function<void(const Frame&)>& onFrame)
    {
        std::memmove(hist.data(), hist.data() + H, static_cast<size_t>(NT - H) * sizeof(Real));
        std::memcpy(hist.data() + (NT - H), hop.data(), static_cast<size_t>(H) * sizeof(Real));
        ++hops;
        out.t = static_cast<double>(hops) * H / sr;
        out.onset = false;
        out.beat = false;

        loudness(hop.data(), H);
        std::memcpy(frame.data(), hist.data() + (NT - N), static_cast<size_t>(N) * sizeof(Real));

        // level
        double sq = 0;
        for (const Real v : frame) sq += static_cast<double>(v) * v;
        out.rms = static_cast<float>(std::sqrt(sq / N));
        const bool silent = out.rms < 1.0e-5f;

        if (algorithmsOk)
        {
            guarded([&] {
                window->input("frame").set(frame);
                window->output("frame").set(windowed);
                window->compute();
                fft->input("frame").set(windowed);
                fft->output("fft").set(fftOut);
                fft->compute();
                c2p->input("complex").set(fftOut);
                c2p->output("magnitude").set(mag);
                c2p->output("phase").set(phase);
                c2p->compute();
            });
            spectral(silent);
            if (hops % static_cast<uint64_t>(tonalEvery) == 0)
                tonal(silent);
        }
        if (zcr) guarded([&] { zcr->input("signal").set(frame); zcr->output("zeroCrossingRate").set(out.zcr); zcr->compute(); });

        // rhythm
        float odf = 0;
        if (onsetDet && algorithmsOk)
            guarded([&] {
                onsetDet->input("spectrum").set(mag);
                onsetDet->input("phase").set(phase);
                onsetDet->output("onsetDetection").set(odf);
                onsetDet->compute();
            });
        if (! std::isfinite(odf)) odf = 0;
        out.onsetStrength = odf;
        out.onset = detectOnset(odf);
        if (keepOnset)
            onsetCurve.push_back(odf);
        if (liveRhythm)
        {
            // gated frames go in as 0: TempoTapDegara max-normalises, a noise floor would read as music
            odfHistory[odfWrite] = frameSilent ? 0.0f : odf;
            odfWrite = (odfWrite + 1) % odfHistory.size();
            odfFill = std::min(odfFill + 1, odfHistory.size());
            updateTempo();
            out.beat = updateBeatPhase(static_cast<double>(H) / sr);
        }

        onFrame(out);
    }

    void spectral(bool silent)
    {
        if (centroid) guarded([&] { centroid->input("array").set(mag); centroid->output("centroid").set(out.centroid); centroid->compute(); });
        if (flux)
            guarded([&] {
                flux->input("spectrum").set(mag);
                flux->output("flux").set(out.flux);
                flux->compute();
                // a fresh Flux has no previous spectrum: its first value is the spectrum's own norm (EssentiaSpectralCHOP)
                if (! fluxPrimed) { out.flux = 0; fluxPrimed = true; }
            });
        if (rolloff) guarded([&] { rolloff->input("spectrum").set(mag); rolloff->output("rollOff").set(out.rolloff); rolloff->compute(); });
        if (hfc) guarded([&] { hfc->input("spectrum").set(mag); hfc->output("hfc").set(out.hfc); hfc->compute(); });
        if (complexity) guarded([&] { complexity->input("spectrum").set(mag); complexity->output("spectralComplexity").set(out.complexity); complexity->compute(); });
        out.flatness = 0;
        if (flatness && ! silent) guarded([&] { flatness->input("array").set(mag); flatness->output("flatness").set(out.flatness); flatness->compute(); });
        if (mfcc)
            guarded([&] {
                mfcc->input("spectrum").set(mag);
                mfcc->output("bands").set(mfccBands);
                mfcc->output("mfcc").set(mfccOut);
                mfcc->compute();
                for (int i = 0; i < kMfcc && i < static_cast<int>(mfccOut.size()); ++i) out.mfcc[static_cast<size_t>(i)] = mfccOut[static_cast<size_t>(i)];
            });
        if (mel)
            guarded([&] {
                mel->input("spectrum").set(mag);
                mel->output("bands").set(melOut);
                mel->compute();
                for (int i = 0; i < kMel && i < static_cast<int>(melOut.size()); ++i)
                    out.mel[static_cast<size_t>(i)] = static_cast<float>(10.0 * std::log10(static_cast<double>(melOut[static_cast<size_t>(i)]) + 1.0e-12));
            });
        if (contrast)
            guarded([&] {
                contrast->input("spectrum").set(mag);
                contrast->output("spectralContrast").set(contrastOut);
                contrast->output("spectralValley").set(valleyOut);
                contrast->compute();
                for (int i = 0; i < kContrast && i < static_cast<int>(contrastOut.size()); ++i) out.contrast[static_cast<size_t>(i)] = contrastOut[static_cast<size_t>(i)];
            });
        for (int b = 0; b < kSpectrumBands; ++b)
        {
            const auto [k0, k1] = bandBins[static_cast<size_t>(b)];
            double e = 0;
            for (int k = k0; k < k1; ++k) e += static_cast<double>(mag[static_cast<size_t>(k)]) * mag[static_cast<size_t>(k)];
            out.spectrum[static_cast<size_t>(b)] = static_cast<float>(10.0 * std::log10(e + 1.0e-12));
        }
    }

    void tonal(bool silent)
    {
        guarded([&] {
            windowT->input("frame").set(hist);
            windowT->output("frame").set(windowedT);
            windowT->compute();
            spectrumT->input("frame").set(windowedT);
            spectrumT->output("spectrum").set(magT);
            spectrumT->compute();
        });
        if (pitch && ! silent)
        {
            Real hz = 0, conf = 0;
            guarded([&] { pitch->input("spectrum").set(magT); pitch->output("pitch").set(hz); pitch->output("pitchConfidence").set(conf); pitch->compute(); });
            out.pitch = std::isfinite(hz) ? hz : 0.0f;
            out.pitchConfidence = std::isfinite(conf) ? std::clamp(conf, 0.0f, 1.0f) : 0.0f;
            // the note from this frame's pitch, never a smoothed one (EssentiaTonalCHOP pitch_note)
            out.note = out.pitch > 0 && out.pitchConfidence > 0.2f
                ? ((static_cast<int>(std::lround(12.0 * std::log2(out.pitch / 440.0) + 69.0)) % 12) + 12) % 12
                : -1;
        }
        else if (silent)
        {
            out.pitch = out.pitchConfidence = 0;
            out.note = -1;
        }

        peakF.clear();
        peakM.clear();
        if (peaks && ! silent)
            guarded([&] {
                peaks->input("spectrum").set(magT);
                peaks->output("frequencies").set(peakF);
                peaks->output("magnitudes").set(peakM);
                peaks->compute();
                // ascending frequency, as Dissonance and Inharmonicity require
                order.resize(peakF.size());
                std::iota(order.begin(), order.end(), size_t { 0 });
                std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return peakF[a] < peakF[b]; });
                sortedF.resize(peakF.size());
                sortedM.resize(peakM.size());
                for (size_t i = 0; i < order.size(); ++i) { sortedF[i] = peakF[order[i]]; sortedM[i] = peakM[order[i]]; }
                peakF.swap(sortedF);
                peakM.swap(sortedM);
            });

        std::fill(chroma.begin(), chroma.end(), 0.0f);
        std::fill(keyChroma.begin(), keyChroma.end(), 0.0f);
        if (! peakF.empty())
        {
            if (hpcp) guarded([&] { hpcp->input("frequencies").set(peakF); hpcp->input("magnitudes").set(peakM); hpcp->output("hpcp").set(chroma); hpcp->compute(); });
            if (keyHpcp)
                guarded([&] {
                    const std::vector<Real>* m = &peakM;
                    if (whitening)
                    {
                        whitening->input("spectrum").set(magT);
                        whitening->input("frequencies").set(peakF);
                        whitening->input("magnitudes").set(peakM);
                        whitening->output("magnitudes").set(whiteM);
                        whitening->compute();
                        m = &whiteM;
                    }
                    keyHpcp->input("frequencies").set(peakF);
                    keyHpcp->input("magnitudes").set(*m);
                    keyHpcp->output("hpcp").set(keyChroma);
                    keyHpcp->compute();
                });
            out.dissonance = 0;
            if (dissonance) guarded([&] { dissonance->input("frequencies").set(peakF); dissonance->input("magnitudes").set(peakM); dissonance->output("dissonance").set(out.dissonance); dissonance->compute(); });
            out.inharmonicity = 0;
            if (inharmonicity && peakF.front() > 0)
                guarded([&] { inharmonicity->input("frequencies").set(peakF); inharmonicity->input("magnitudes").set(peakM); inharmonicity->output("inharmonicity").set(out.inharmonicity); inharmonicity->compute(); });
        }
        else
        {
            out.dissonance = out.inharmonicity = 0;
        }
        // HPCP's bin 0 is its reference, A; the chroma is listed from C (C is three semitones above A)
        for (int i = 0; i < kChroma; ++i)
        {
            const size_t k = static_cast<size_t>((i + 3) % kChroma);
            out.chroma[static_cast<size_t>(i)] = k < chroma.size() && std::isfinite(chroma[k]) ? chroma[k] : 0.0f;
        }
        if (keyChroma.size() != static_cast<size_t>(kChroma))
            keyChroma.assign(kChroma, 0.0f);

        // SONG: the whole song's key chroma; LIVE: the last keySeconds of it
        for (int i = 0; i < kChroma; ++i)
            songKeySum[static_cast<size_t>(i)] += keyChroma[static_cast<size_t>(i)];
        ++songKeyCount;
        if (liveRhythm)
        {
            keyFrames.push_back(keyChroma);
            while (keyFrames.size() > keyFramesMax)
                keyFrames.pop_front();
            keyPcp.assign(kChroma, 0.0f);
            for (const auto& f : keyFrames)
                for (int i = 0; i < kChroma; ++i)
                    keyPcp[static_cast<size_t>(i)] += f[static_cast<size_t>(i)];
            runKey(keyPcp, out.key, out.scale, out.keyStrength);
        }
    }

    void runKey(std::vector<Real>& pcp, int& keyOut, int& scaleOut, float& strengthOut) const
    {
        keyOut = -1;
        scaleOut = -1;
        strengthOut = 0;
        if (! key || pcp.empty() || *std::max_element(pcp.begin(), pcp.end()) <= 0)
            return;
        preprocessKeyPcp(pcp);
        try
        {
            std::string k, s;
            Real strength = 0, firstToSecond = 0;
            key->input("pcp").set(pcp);
            key->output("key").set(k);
            key->output("scale").set(s);
            key->output("strength").set(strength);
            key->output("firstToSecondRelativeStrength").set(firstToSecond);
            key->compute();
            keyOut = pitchClassOf(k);
            scaleOut = s == "major" ? 0 : s == "minor" ? 1 : -1;
            strengthOut = std::isfinite(strength) ? strength : 0.0f;
        }
        catch (...) {}
    }
};

Analyzer::Analyzer(double sampleRate, const Settings& settings) : impl(std::make_unique<Impl>(sampleRate, settings)) {}
Analyzer::~Analyzer() = default;
double Analyzer::sampleRate() const noexcept { return impl->sr; }
int Analyzer::frameSize() const noexcept { return impl->N; }
int Analyzer::tonalFrameSize() const noexcept { return impl->NT; }
int Analyzer::hopSize() const noexcept { return impl->H; }
double Analyzer::frameRate() const noexcept { return impl->frameRate; }
std::string Analyzer::warning() const { return impl->warning; }
bool Analyzer::ok() const noexcept { return impl->algorithmsOk; }
const std::vector<float>& Analyzer::onsetCurve() const noexcept { return impl->onsetCurve; }
void Analyzer::keepOnsetCurve(bool keep) noexcept { impl->keepOnset = keep; impl->liveRhythm = ! keep; }
void Analyzer::reset() { impl->reset(); }

void Analyzer::push(const float* mono, int numSamples, const std::function<void(const Frame&)>& onFrame)
{
    if (mono == nullptr)
        return;
    auto& m = *impl;
    for (int i = 0; i < numSamples; ++i)
    {
        const float v = mono[i];
        m.hop[static_cast<size_t>(m.hopFill++)] = std::isfinite(v) ? v : 0.0f;
        if (m.hopFill == m.H)
        {
            m.hopFill = 0;
            m.processHop(onFrame);
        }
    }
}

void Analyzer::songKey(int& key, int& scale, float& strength) const
{
    std::vector<Real> pcp(kChroma, 0.0f);
    for (int i = 0; i < kChroma; ++i)
        pcp[static_cast<size_t>(i)] = static_cast<Real>(impl->songKeySum[static_cast<size_t>(i)]);
    impl->runKey(pcp, key, scale, strength);
}

// ---- SONG

SongResult analyzeSong(const std::vector<std::vector<float>>& channels, double sampleRate, const Settings& settings,
                       std::atomic<float>* progress, const std::atomic<bool>* cancel)
{
    SongResult r;
    const auto setProgress = [&](float p) { if (progress) progress->store(p, std::memory_order_relaxed); };
    const auto cancelled = [&] { return cancel != nullptr && cancel->load(std::memory_order_relaxed); };
    if (! ensureInit())
    {
        r.error = initMessage;
        return r;
    }
    if (channels.empty() || channels[0].empty() || sampleRate <= 0)
    {
        r.error = "the song has no audio";
        return r;
    }
    const size_t n = channels[0].size();
    r.sampleRate = sampleRate;
    r.duration = static_cast<double>(n) / sampleRate;

    std::vector<Real> mono(n, 0.0f);
    for (const auto& ch : channels)
        for (size_t i = 0; i < n && i < ch.size(); ++i)
        {
            mono[i] += ch[i] / static_cast<float>(channels.size());
            r.peak = std::max(r.peak, std::abs(ch[i]));
        }

    try
    {
        // RhythmExtractor2013 needs 44.1 kHz; the frames use the same signal so their times line up with the beats
        constexpr double kRate = 44100.0;
        std::vector<Real> signal;
        if (std::abs(sampleRate - kRate) > 0.5)
        {
            Algo resample(essentia::standard::AlgorithmFactory::create("Resample",
                "inputSampleRate", static_cast<Real>(sampleRate), "outputSampleRate", static_cast<Real>(kRate), "quality", 1));
            resample->input("signal").set(mono);
            resample->output("signal").set(signal);
            resample->compute();
        }
        else
        {
            signal = std::move(mono);
        }
        setProgress(0.05f);
        if (cancelled()) { r.error = "cancelled"; return r; }

        // the frames: one Analyzer pass, curves at a quarter of its frame rate (~21.5 a second)
        Analyzer analyzer(kRate, settings);
        analyzer.keepOnsetCurve(true);
        r.warning = analyzer.warning();
        constexpr int kDecimate = 4;
        r.curves.fps = analyzer.frameRate() / kDecimate;
        const std::vector<std::string> scalarNames = {
            "centroid", "rolloff", "flux", "hfc", "complexity", "flatness", "pitch", "pitchConfidence",
            "dissonance", "inharmonicity", "onsetStrength", "rms", "zcr" };
        r.curves.names = scalarNames;
        for (int i = 0; i < kChroma; ++i)
            r.curves.names.push_back("chroma" + std::to_string(i));
        // EBU R128 curves are added below, from LoudnessEBUR128
        r.curves.values.assign(r.curves.names.size(), {});
        std::vector<std::vector<double>> acc(r.curves.names.size());
        std::vector<Frame> group;
        group.reserve(kDecimate);
        const auto flush = [&] {
            if (group.empty()) return;
            // transient features keep the group's peak (a hit is not averaged away), the rest the mean;
            // the pitch is the most confident frame's
            const auto peakOf = [&](auto get) { float m = 0; for (const auto& f : group) m = std::max(m, get(f)); return m; };
            const auto meanOf = [&](auto get) { double s = 0; for (const auto& f : group) s += get(f); return static_cast<float>(s / group.size()); };
            const Frame* best = &group.front();
            for (const auto& f : group) if (f.pitchConfidence > best->pitchConfidence) best = &f;
            std::vector<float> v = {
                meanOf([](const Frame& f) { return f.centroid; }),
                meanOf([](const Frame& f) { return f.rolloff; }),
                peakOf([](const Frame& f) { return f.flux; }),
                peakOf([](const Frame& f) { return f.hfc; }),
                meanOf([](const Frame& f) { return f.complexity; }),
                meanOf([](const Frame& f) { return f.flatness; }),
                best->pitch,
                best->pitchConfidence,
                meanOf([](const Frame& f) { return f.dissonance; }),
                meanOf([](const Frame& f) { return f.inharmonicity; }),
                peakOf([](const Frame& f) { return f.onsetStrength; }),
                peakOf([](const Frame& f) { return f.rms; }),
                meanOf([](const Frame& f) { return f.zcr; }),
            };
            for (int i = 0; i < kChroma; ++i)
                v.push_back(meanOf([i](const Frame& f) { return f.chroma[static_cast<size_t>(i)]; }));
            for (size_t c = 0; c < v.size(); ++c)
                r.curves.values[c].push_back(std::isfinite(v[c]) ? v[c] : 0.0f);
            group.clear();
        };
        const size_t chunk = 44100;
        for (size_t off = 0; off < signal.size(); off += chunk)
        {
            const int count = static_cast<int>(std::min(chunk, signal.size() - off));
            analyzer.push(signal.data() + off, count, [&](const Frame& f) {
                group.push_back(f);
                if (group.size() == kDecimate) flush();
            });
            setProgress(0.05f + 0.45f * static_cast<float>(off + count) / static_cast<float>(signal.size()));
            if (cancelled()) { r.error = "cancelled"; return r; }
        }
        flush();
        analyzer.songKey(r.key, r.scale, r.keyStrength);

        // onsets: Essentia's Onsets over the whole ODF (EssentiaRhythmCHOP batch)
        const auto& odf = analyzer.onsetCurve();
        if (odf.size() > 8)
        {
            TNT::Array2D<Real> detections(1, static_cast<int>(odf.size()));
            for (size_t f = 0; f < odf.size(); ++f)
                detections[0][static_cast<int>(f)] = odf[f];
            std::vector<Real> weights = { 1.0f };
            const Real sens = std::clamp(settings.onsetSensitivity, 0.0f, 1.0f);
            Algo onsets(essentia::standard::AlgorithmFactory::create("Onsets",
                "frameRate", static_cast<Real>(analyzer.frameRate()), "alpha", static_cast<Real>(0.01 + 0.29 * sens),
                "delay", 5, "silenceThreshold", static_cast<Real>(0.05 - 0.045 * sens)));
            onsets->input("detections").set(detections);
            onsets->input("weights").set(weights);
            onsets->output("onsets").set(r.onsets);
            onsets->compute();
        }
        setProgress(0.55f);
        if (cancelled()) { r.error = "cancelled"; return r; }

        // tempo and beats
        {
            Algo rhythm(essentia::standard::AlgorithmFactory::create("RhythmExtractor2013",
                "method", std::string("multifeature"),
                "minTempo", std::clamp(settings.bpmMin, 40, 180), "maxTempo", std::clamp(settings.bpmMax, 60, 250)));
            Real bpm = 0, confidence = 0;
            std::vector<Real> estimates, intervals;
            rhythm->input("signal").set(signal);
            rhythm->output("bpm").set(bpm);
            rhythm->output("ticks").set(r.beats);
            rhythm->output("confidence").set(confidence);
            rhythm->output("estimates").set(estimates);
            rhythm->output("bpmIntervals").set(intervals);
            rhythm->compute();
            r.bpm = bpm;
            // multifeature confidence runs 0 .. 5.32 (Essentia: above 3.5 is "excellent")
            r.bpmConfidence = std::clamp(confidence / 5.32f, 0.0f, 1.0f);
        }
        // the mono signals are done with: free them before the stereo copy LoudnessEBUR128 takes
        std::vector<Real>().swap(signal);
        std::vector<Real>().swap(mono);
        setProgress(0.85f);
        if (cancelled()) { r.error = "cancelled"; return r; }

        // EBU R128 on the file as it is: stereo (a mono file is its one channel, the other silent - BS.1770 weights)
        {
            std::vector<essentia::StereoSample> stereo(n);
            const auto& left = channels[0];
            const auto& right = channels.size() > 1 ? channels[1] : channels[0];
            const bool monoFile = channels.size() == 1;
            for (size_t i = 0; i < n; ++i)
            {
                stereo[i].left() = left[i];
                stereo[i].right() = monoFile ? 0.0f : (i < right.size() ? right[i] : 0.0f);
            }
            Algo ebu(essentia::standard::AlgorithmFactory::create("LoudnessEBUR128",
                "sampleRate", static_cast<Real>(sampleRate), "hopSize", Real(0.1), "startAtZero", true));
            std::vector<Real> momentary, shortTerm;
            Real integrated = 0, range = 0;
            ebu->input("signal").set(stereo);
            ebu->output("momentaryLoudness").set(momentary);
            ebu->output("shortTermLoudness").set(shortTerm);
            ebu->output("integratedLoudness").set(integrated);
            ebu->output("loudnessRange").set(range);
            ebu->compute();
            r.integrated = std::isfinite(integrated) ? integrated : kSilenceLufs;
            r.loudnessRange = std::isfinite(range) ? range : 0.0f;
            // to the curve clock: the 100 ms value at each curve frame's time
            const size_t frames = r.curves.values.empty() ? 0 : r.curves.values[0].size();
            const auto resampled = [&](const std::vector<Real>& src) {
                std::vector<float> outCurve(frames, kSilenceLufs);
                for (size_t f = 0; f < frames && ! src.empty(); ++f)
                {
                    const double t = static_cast<double>(f + 1) / r.curves.fps;
                    const size_t k = std::min(src.size() - 1, static_cast<size_t>(std::max(0.0, std::round(t / 0.1))));
                    outCurve[f] = std::isfinite(src[k]) ? std::max(src[k], kSilenceLufs) : kSilenceLufs;
                }
                return outCurve;
            };
            r.curves.names.push_back("momentary");
            r.curves.values.push_back(resampled(momentary));
            r.curves.names.push_back("shortTerm");
            r.curves.values.push_back(resampled(shortTerm));
        }
        setProgress(1.0f);
        r.ok = true;
    }
    catch (const std::exception& e)
    {
        r.error = e.what();
    }
    catch (...)
    {
        r.error = "Essentia failed";
    }
    return r;
}

#else // ---- a build without Essentia

bool available() noexcept { return false; }
std::string version() { return {}; }
std::string initError() { return "this build of StruKture was made without Essentia"; }

struct Analyzer::Impl
{
    double sr = 44100.0;
    std::vector<float> none;
};
Analyzer::Analyzer(double sampleRate, const Settings&) : impl(std::make_unique<Impl>()) { impl->sr = sampleRate; }
Analyzer::~Analyzer() = default;
double Analyzer::sampleRate() const noexcept { return impl->sr; }
int Analyzer::frameSize() const noexcept { return frameSizeFor(impl->sr); }
int Analyzer::tonalFrameSize() const noexcept { return tonalFrameSizeFor(impl->sr); }
int Analyzer::hopSize() const noexcept { return hopSizeFor(impl->sr); }
double Analyzer::frameRate() const noexcept { return impl->sr / hopSizeFor(impl->sr); }
std::string Analyzer::warning() const { return initError(); }
bool Analyzer::ok() const noexcept { return false; }
void Analyzer::push(const float*, int, const std::function<void(const Frame&)>&) {}
const std::vector<float>& Analyzer::onsetCurve() const noexcept { return impl->none; }
void Analyzer::keepOnsetCurve(bool) noexcept {}
void Analyzer::songKey(int& key, int& scale, float& strength) const { key = scale = -1; strength = 0; }
void Analyzer::reset() {}

SongResult analyzeSong(const std::vector<std::vector<float>>&, double, const Settings&, std::atomic<float>*, const std::atomic<bool>*)
{
    SongResult r;
    r.error = initError();
    return r;
}

#endif

} // namespace strukture::ess
