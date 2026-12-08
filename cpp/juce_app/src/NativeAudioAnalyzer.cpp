#include "NativeAudioAnalyzer.h"
#include "AudioFormatSupport.h"
#include "TorchMusicalMelAnalyzer.h"
#include "analysis/KeyDetector.h"
#include "analysis/MapperSourceRegistry.h"
#include "analysis/SectionNetFeatures.h"
#include "analysis/SectionNetNativeModel.h"
#include "analysis/TempoDetector.h"
#include "analysis/TrainedAnalysisModel.h"

#include <juce_dsp/juce_dsp.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <map>
#include <numeric>
#include <vector>

using namespace juce;

namespace {
constexpr int kAnalysisSamples = 8192;
constexpr double kPi = 3.14159265358979323846264338327950288;
constexpr std::array<double, 16> kMirFrequencies {
    45.0, 60.0, 82.0, 110.0, 165.0, 220.0, 330.0, 500.0,
    750.0, 1100.0, 1600.0, 2400.0, 3600.0, 5200.0, 7600.0, 11000.0
};

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props);

double clamp01(double v) {
    return std::max(0.0, std::min(1.0, v));
}

double displayBpm(double bpm) {
    if (! std::isfinite(bpm) || bpm <= 0.0) return 0.0;
    return std::round(bpm);
}

double mean(const std::vector<float>& values) {
    if (values.empty()) return 0.0;
    double sum = 0.0;
    for (auto v : values) sum += v;
    return sum / static_cast<double>(values.size());
}

bool getBoolOption(const var& options, const Identifier& key, bool fallback) {
    if (auto* obj = options.getDynamicObject()) {
        if (obj->hasProperty(key)) return static_cast<bool>(obj->getProperty(key));
    }
    return fallback;
}

String getStringOption(const var& options, const Identifier& key) {
    if (auto* obj = options.getDynamicObject()) {
        if (obj->hasProperty(key)) return obj->getProperty(key).toString().trim();
    }
    return {};
}

struct SectionNetModelLocation {
    File file;
    String displayPath;
    bool custom = false;
};

struct SectionNetRunResult {
    var runtime;
    var inputReceipt;
};

SectionNetModelLocation resolveSectionNetModel(const var& options) {
    const String requested = getStringOption(options, "sectionNetModelPath");
    if (requested.isNotEmpty()) {
        return { File(requested), requested, true };
    }

   #if JUCE_MAC
    const auto bundle = File::getSpecialLocation(File::currentApplicationFile);
    const auto bundled = bundle.getChildFile("Contents/Resources/Models/SectionNet/sectionnet.native.json");
   #else
    const auto executableDir = File::getSpecialLocation(File::currentExecutableFile).getParentDirectory();
    const auto bundled = executableDir.getChildFile("Models/SectionNet/sectionnet.native.json");
   #endif
    if (bundled.existsAsFile())
        return { bundled, "bundled://Models/SectionNet/sectionnet.native.json", false };

   #ifdef STRUKTURE_SECTIONNET_DEV_PATH
    const File developmentModel(STRUKTURE_SECTIONNET_DEV_PATH);
    if (developmentModel.existsAsFile())
        return { developmentModel, "bundled://Models/SectionNet/sectionnet.native.json", false };
   #endif
    return { bundled, "bundled://Models/SectionNet/sectionnet.native.json", false };
}

var sectionNetStatus(const String& status,
                     const String& message,
                     const String& modelPath,
                     bool custom) {
    return var(makeObj({
        { "schema", "strukture.sectionnet.runtime_result.v1" },
        { "status", status },
        { "active", false },
        { "source", "sectionnet_native_v2" },
        { "markerSource", "native_sections" },
        { "modelPath", modelPath },
        { "customModel", custom },
        { "message", message },
        { "fallbackAvailable", true },
        { "fallbackEngine", "ssm_heuristic" },
        { "fallbackLabel", "SSM heuristic fallback" },
    }).get());
}

var sectionNetInputReceipt(const SectionNetModelLocation& location,
                           const String& modelSha256 = {},
                           const String& modelId = {},
                           const String& modelVersion = {}) {
    return var(makeObj({
        { "schema", "strukture.sectionnet.native_input_receipt.v1" },
        { "modelPath", location.displayPath },
        { "modelArtifactSha256", modelSha256 },
        { "modelId", modelId },
        { "modelVersion", modelVersion },
        { "customModel", location.custom },
    }).get());
}

SectionNetRunResult runSectionNet(const std::vector<float>& mono,
                                 double sampleRate,
                                 double durationSec,
                                 const strukture::analysis::TempoAnalysis& tempo,
                                 const var& options) {
    const auto location = resolveSectionNetModel(options);
    if (location.custom && ! File::isAbsolutePath(location.displayPath)) {
        return { sectionNetStatus("error", "Custom SectionNet model path must be absolute",
                                  location.displayPath, true),
                 sectionNetInputReceipt(location) };
    }
    if (! location.file.existsAsFile()) {
        return { sectionNetStatus("missing",
                                  location.custom ? "Selected SectionNet model was not found"
                                                  : "Bundled SectionNet model is unavailable",
                                  location.displayPath, location.custom),
                 sectionNetInputReceipt(location) };
    }

    std::vector<double> beats;
    beats.reserve(tempo.beatIndices.size());
    for (const auto index : tempo.beatIndices) {
        const double timeSec = (static_cast<double>(index) / std::max(1.0, static_cast<double>(kAnalysisSamples - 1))) * durationSec;
        if (timeSec >= 0.0 && timeSec < durationSec && (beats.empty() || timeSec > beats.back()))
            beats.push_back(timeSec);
    }
    if (beats.size() < 2) {
        return { sectionNetStatus("error", "SectionNet needs at least two detected beats",
                                  location.displayPath, location.custom),
                 sectionNetInputReceipt(location) };
    }

    strukture::sectionnet::FeatureSequence sequence;
    if (auto result = strukture::sectionnet::SectionNetFeatureBuilder::buildFromAudio(
            mono, sampleRate, beats, durationSec, 4, sequence); result.failed()) {
        return { sectionNetStatus("error", result.getErrorMessage(), location.displayPath, location.custom),
                 sectionNetInputReceipt(location) };
    }

    FileInputStream receiptStream(location.file);
    if (! receiptStream.openedOk()) {
        return { sectionNetStatus("error", "SectionNet input receipt could not open the selected model",
                                  location.displayPath, location.custom),
                 sectionNetInputReceipt(location) };
    }
    const SHA256 independentArtifactDigest(receiptStream);
    const auto independentArtifactSha256 = independentArtifactDigest.toHexString();
    strukture::sectionnet::SectionNetNativeModel model;
    if (auto result = model.loadFromFile(location.file); result.failed()) {
        return { sectionNetStatus("error", result.getErrorMessage(), location.displayPath, location.custom),
                 sectionNetInputReceipt(location, independentArtifactSha256) };
    }
    if (model.getSourceSha256() != independentArtifactSha256) {
        return { sectionNetStatus("error", "SectionNet model changed while the native input was being bound",
                                  location.displayPath, location.custom),
                 sectionNetInputReceipt(location, independentArtifactSha256,
                                        model.getModelId(), model.getModelVersion()) };
    }
    const auto inputReceipt = sectionNetInputReceipt(location, independentArtifactSha256,
                                                     model.getModelId(), model.getModelVersion());
    strukture::sectionnet::SectionNetInference inference;
    if (auto result = model.infer(sequence.features, beats, durationSec, inference); result.failed()) {
        return { sectionNetStatus("error", result.getErrorMessage(), location.displayPath, location.custom),
                 inputReceipt };
    }

    auto runtime = inference.toVar(model.getModelId(), model.getModelVersion(), model.getRuntimeStatus(),
                                   location.displayPath, model.getSourceSha256());
    if (auto* object = runtime.getDynamicObject()) {
        Array<var> beatRows;
        for (const auto beat : beats) beatRows.add(beat);
        object->setProperty("beats", beatRows);
        object->setProperty("featureDim", strukture::sectionnet::SectionNetFeatureBuilder::kFeatureDim);
        object->setProperty("featureRows", static_cast<int>(sequence.features.size()));
        object->setProperty("customModel", location.custom);
        object->setProperty("message", "SectionNet native v2 complete");
        object->setProperty("fallbackAvailable", true);
        object->setProperty("fallbackEngine", "ssm_heuristic");
    }
    return { runtime, inputReceipt };
}

double estimateSustainedBassConfidence(double energy, double peakNorm, double estFreq, double transient) {
    const bool inBassFundamentalRange = estFreq >= 38.0 && estFreq <= 220.0;
    const bool plausibleLowHarmonic = estFreq > 220.0 && estFreq <= 360.0 && energy > 0.55;
    if (! inBassFundamentalRange && ! plausibleLowHarmonic) return 0.0;

    const double freqShape = inBassFundamentalRange
        ? 1.0 - std::abs(estFreq - 92.0) / 160.0
        : 0.32;
    const double sustainShape = clamp01(energy * 1.4 - transient * 0.55);
    const double peakPenalty = peakNorm > 0.82 && transient > 0.45 ? 0.55 : 1.0;
    return clamp01(freqShape) * sustainShape * peakPenalty;
}

Array<var> toVarArray(const std::vector<float>& data) {
    Array<var> out;
    out.ensureStorageAllocated(static_cast<int>(data.size()));
    for (auto v : data) out.add(var(static_cast<double>(v)));
    return out;
}

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props) {
    auto obj = new DynamicObject();
    for (const auto& p : props) obj->setProperty(p.first, p.second);
    return obj;
}

void smooth(std::vector<float>& data, int radius) {
    if (radius <= 0 || data.empty()) return;
    std::vector<float> src = data;
    for (int i = 0; i < static_cast<int>(data.size()); ++i) {
        double sum = 0.0;
        int count = 0;
        for (int r = -radius; r <= radius; ++r) {
            const int j = i + r;
            if (j < 0 || j >= static_cast<int>(src.size())) continue;
            sum += src[static_cast<size_t>(j)];
            count++;
        }
        data[static_cast<size_t>(i)] = static_cast<float>(sum / std::max(1, count));
    }
}

struct AnalysisData {
    std::vector<float> waveform;
    std::vector<float> waveformMin;
    std::vector<float> waveformMax;
    std::vector<float> low;
    std::vector<float> bass;
    std::vector<float> mid;
    std::vector<float> high;
    std::vector<float> kick;
    std::vector<float> snare;
    std::vector<float> drums;
    std::vector<float> vocals;
    std::array<std::vector<float>, 12> chroma;
    std::vector<float> energy;
    std::vector<float> brightness;
    std::vector<float> beatScore;
    std::vector<float> onset;
    std::vector<float> spectralFlux;
    std::vector<float> transientConfidence;
    std::vector<float> zeroCrossing;
    std::vector<float> activity;
    std::vector<float> spectralCentroid;
    std::vector<float> spectralRolloff;
    std::vector<float> spectralBandwidth;
    std::vector<float> duplicateDensity;
    std::vector<float> musicalBass;
    std::vector<float> rootConfidence;
    std::vector<float> tonalEnergy;
    std::vector<float> pitchStability;
    std::vector<float> melOnset;
    std::array<double, 12> chromaProfile {};
    strukture::analysis::KeyAnalysis key;

    bool musicalMelAvailable = strukture::TorchMusicalMelAnalyzer::isAvailable();
    bool musicalMelUsed = false;
    String musicalMelBackend = "native_heuristic";
    String musicalMelMode = "heuristic";
    String musicalMelFallbackReason = strukture::TorchMusicalMelAnalyzer::availabilityMessage();
    String dominantNote;
    double dominantMidi = 0.0;
    double dominantHz = 0.0;
    double bassConfidence = 0.0;
    double lowEndConfidence = 0.0;
    double onsetStrength = 0.0;
    double spectralFluxMean = 0.0;
    double transientConfidenceMean = 0.0;
    double duplicateDensityMean = 0.0;
};

struct SpectralFrame {
    std::array<double, kMirFrequencies.size()> bins {};
    double lowRatio = 0.0;
    double bassRatio = 0.0;
    double subRatio = 0.0;
    double midRatio = 0.0;
    double highRatio = 0.0;
    double centroidHz = 0.0;
    double rolloffHz = 0.0;
    double bandwidthHz = 0.0;
    double flux = 0.0;
    double chromaStrength = 0.0;
    std::array<double, 12> chroma {};
};

std::vector<strukture::analysis::AnalysisFeatureFrame> buildAnalysisNetFrames(const AnalysisData& analysis)
{
    std::vector<strukture::analysis::AnalysisFeatureFrame> frames;
    frames.reserve(static_cast<size_t>(kAnalysisSamples));
    const auto get = [](const std::vector<float>& values, int index) -> float {
        if (index < 0 || index >= static_cast<int>(values.size()))
            return 0.0f;
        return static_cast<float>(clamp01(values[static_cast<size_t>(index)]));
    };

    const auto& bassSource = analysis.musicalBass.empty() ? analysis.bass : analysis.musicalBass;
    for (int i = 0; i < kAnalysisSamples; ++i) {
        strukture::analysis::AnalysisFeatureFrame frame;
        frame.kick = get(analysis.kick, i);
        frame.snare = get(analysis.snare, i);
        frame.high = get(analysis.high, i);
        frame.drums = get(analysis.drums, i);
        frame.bass = get(bassSource, i);
        frame.low = get(analysis.low, i);
        frame.mid = get(analysis.mid, i);
        frame.energy = get(analysis.energy, i);
        frame.brightness = get(analysis.brightness, i);
        frame.onset = get(analysis.onset, i);
        frame.spectralFlux = get(analysis.spectralFlux, i);
        frame.transientConfidence = get(analysis.transientConfidence, i);
        frames.push_back(frame);
    }
    return frames;
}

SpectralFrame analyseSpectralFrame(const std::vector<float>& mono,
                                   int64 frameStart,
                                   int64 frameEnd,
                                   int stride,
                                   double sampleRate,
                                   const std::array<double, kMirFrequencies.size()>& previousBins) {
    SpectralFrame frame;
    constexpr int fftOrder = 11;
    constexpr int fftSize = 1 << fftOrder;
    static thread_local juce::dsp::FFT fft(fftOrder);
    std::array<float, fftSize * 2> fftData {};
    const int64 frameLen = std::max<int64>(1, frameEnd - frameStart);
    const int safeStride = std::max(1, stride);
    const int sourceCount = std::max(1, static_cast<int>((frameLen + safeStride - 1) / safeStride));
    const int readCount = std::min(fftSize, sourceCount);

    for (int n = 0; n < readCount; ++n) {
        const int64 source = std::min<int64>(frameEnd - 1, frameStart + static_cast<int64>(n) * safeStride);
        const double window = 0.5 - 0.5 * std::cos(2.0 * kPi * static_cast<double>(n) / std::max(1, readCount - 1));
        fftData[static_cast<size_t>(n)] = static_cast<float>(static_cast<double>(mono[static_cast<size_t>(source)]) * window);
    }

    fft.performFrequencyOnlyForwardTransform(fftData.data());

    const double effectiveSampleRate = sampleRate / static_cast<double>(safeStride);
    const double nyquist = std::max(1.0, effectiveSampleRate * 0.5);
    const int maxBin = std::min(fftSize / 2, static_cast<int>(std::floor((nyquist / effectiveSampleRate) * fftSize)));
    double totalMag = 0.0;
    double centroidNum = 0.0;

    for (int bin = 1; bin <= maxBin; ++bin) {
        const double freq = (static_cast<double>(bin) * effectiveSampleRate) / static_cast<double>(fftSize);
        if (freq <= 0.0 || freq > nyquist) continue;
        const double mag = std::max(0.0, static_cast<double>(fftData[static_cast<size_t>(bin)]));
        totalMag += mag;
        centroidNum += mag * freq;

        if (freq <= 80.0) frame.subRatio += mag;
        if (freq <= 250.0) frame.lowRatio += mag;
        if (freq >= 45.0 && freq <= 220.0) frame.bassRatio += mag;
        if (freq >= 250.0 && freq <= 4000.0) frame.midRatio += mag;
        if (freq >= 3600.0) frame.highRatio += mag;

        if (freq >= 35.0 && freq <= 5000.0) {
            const int midi = static_cast<int>(std::round(69.0 + 12.0 * std::log2(freq / 440.0)));
            const int pc = ((midi % 12) + 12) % 12;
            const double harmonicWeight = mag / std::sqrt(std::max(35.0, freq));
            frame.chroma[static_cast<size_t>(pc)] += harmonicWeight;
            frame.chromaStrength += harmonicWeight;
        }
    }

    const double denom = std::max(1e-9, totalMag);
    frame.centroidHz = centroidNum / denom;
    double cumulative = 0.0;
    double bandwidthNum = 0.0;
    bool foundRolloff = false;

    for (int bin = 1; bin <= maxBin; ++bin) {
        const double freq = (static_cast<double>(bin) * effectiveSampleRate) / static_cast<double>(fftSize);
        if (freq <= 0.0 || freq > nyquist) continue;
        const double mag = std::max(0.0, static_cast<double>(fftData[static_cast<size_t>(bin)]));
        cumulative += mag;
        const double d = freq - frame.centroidHz;
        bandwidthNum += mag * d * d;
        if (!foundRolloff && cumulative >= denom * 0.85) {
            frame.rolloffHz = freq;
            foundRolloff = true;
        }
    }
    frame.bandwidthHz = std::sqrt(bandwidthNum / denom);
    if (!foundRolloff) frame.rolloffHz = frame.centroidHz;

    double fluxSum = 0.0;
    for (size_t b = 0; b < kMirFrequencies.size(); ++b) {
        const double freq = kMirFrequencies[b];
        if (freq >= nyquist) {
            frame.bins[b] = 0.0;
            continue;
        }
        const int bin = std::max(1, std::min(maxBin, static_cast<int>(std::round((freq / effectiveSampleRate) * fftSize))));
        const double mag = std::max(0.0, static_cast<double>(fftData[static_cast<size_t>(bin)]));
        frame.bins[b] = mag;
        fluxSum += std::max(0.0, mag - previousBins[b]);
    }
    frame.flux = clamp01((fluxSum / denom) * 5.0);

    if (frame.chromaStrength > 1.0e-9) {
        for (auto& value : frame.chroma) value /= frame.chromaStrength;
    }

    frame.subRatio = clamp01(frame.subRatio / denom);
    frame.lowRatio = clamp01(frame.lowRatio / denom);
    frame.bassRatio = clamp01(frame.bassRatio / denom);
    frame.midRatio = clamp01(frame.midRatio / denom);
    frame.highRatio = clamp01(frame.highRatio / denom);
    return frame;
}


AnalysisData analyseMono(const std::vector<float>& mono, double sampleRate, std::function<bool()> shouldCancel) {
    AnalysisData out;
    out.waveform.assign(kAnalysisSamples, 0.0f);
    out.waveformMin.assign(kAnalysisSamples, 0.0f);
    out.waveformMax.assign(kAnalysisSamples, 0.0f);
    out.low.assign(kAnalysisSamples, 0.0f);
    out.bass.assign(kAnalysisSamples, 0.0f);
    out.mid.assign(kAnalysisSamples, 0.0f);
    out.high.assign(kAnalysisSamples, 0.0f);
    out.kick.assign(kAnalysisSamples, 0.0f);
    out.snare.assign(kAnalysisSamples, 0.0f);
    out.drums.assign(kAnalysisSamples, 0.0f);
    out.vocals.assign(kAnalysisSamples, 0.0f);
    for (auto& chromaLane : out.chroma)
        chromaLane.assign(kAnalysisSamples, 0.0f);
    out.energy.assign(kAnalysisSamples, 0.0f);
    out.brightness.assign(kAnalysisSamples, 0.0f);
    out.beatScore.assign(kAnalysisSamples, 0.0f);
    out.onset.assign(kAnalysisSamples, 0.0f);
    out.spectralFlux.assign(kAnalysisSamples, 0.0f);
    out.transientConfidence.assign(kAnalysisSamples, 0.0f);
    out.zeroCrossing.assign(kAnalysisSamples, 0.0f);
    out.activity.assign(kAnalysisSamples, 0.0f);
    out.spectralCentroid.assign(kAnalysisSamples, 0.0f);
    out.spectralRolloff.assign(kAnalysisSamples, 0.0f);
    out.spectralBandwidth.assign(kAnalysisSamples, 0.0f);
    out.duplicateDensity.assign(kAnalysisSamples, 0.0f);

    const auto totalSamples = static_cast<int64>(mono.size());
    const int frameSize = 2048;
    const int halfFrame = frameSize / 2;
    std::array<double, kMirFrequencies.size()> previousSpectrum {};
    double previousEnergy = 0.0;

    for (int i = 0; i < kAnalysisSamples; ++i) {
        if ((i & 255) == 0 && shouldCancel()) break;

        const int64 center = static_cast<int64>((static_cast<double>(i) * static_cast<double>(totalSamples)) / kAnalysisSamples);
        const int64 frameStart = std::max<int64>(0, center - halfFrame);
        const int64 frameEnd = std::min<int64>(totalSamples, frameStart + frameSize);
        const int64 frameLen = std::max<int64>(1, frameEnd - frameStart);
        const int stride = std::max<int>(1, static_cast<int>(frameLen / 256));

        double sumSq = 0.0;
        double peak = 0.0;
        double minSample = 0.0;
        double maxSample = 0.0;
        int count = 0;
        for (int64 s = frameStart; s < frameEnd; s += stride) {
            const double sample = mono[static_cast<size_t>(s)];
            const double absSample = std::abs(sample);
            sumSq += absSample * absSample;
            peak = std::max(peak, absSample);
            minSample = std::min(minSample, sample);
            maxSample = std::max(maxSample, sample);
            count++;
        }
        const double rms = count > 0 ? std::sqrt(sumSq / static_cast<double>(count)) : 0.0;

        int zeroCrossings = 0;
        const int zcStride = std::max<int>(1, static_cast<int>(frameLen / 512));
        float prev = mono[static_cast<size_t>(frameStart)];
        int zcCount = 0;
        for (int64 s = frameStart + zcStride; s < frameEnd; s += zcStride) {
            const float v = mono[static_cast<size_t>(s)];
            if ((v >= 0.0f && prev < 0.0f) || (v < 0.0f && prev >= 0.0f)) zeroCrossings++;
            prev = v;
            zcCount++;
        }
        const double zcRate = static_cast<double>(zeroCrossings) / std::max(1, zcCount);

        const double energy = clamp01(rms * 3.0);
        const double peakNorm = clamp01(peak * 1.5);
        const double transient = clamp01((peakNorm - energy) * 3.0);
        const auto spectral = analyseSpectralFrame(mono, frameStart, frameEnd, std::max<int>(1, static_cast<int>(frameLen / 384)), sampleRate, previousSpectrum);
        previousSpectrum = spectral.bins;

        const double zcFreq = clamp01(zcRate * 2.0) * std::min(10000.0, sampleRate * 0.5);
        const double estFreq = spectral.centroidHz > 1.0 ? spectral.centroidHz : zcFreq;
        const double energyFlux = clamp01(std::max(0.0, energy - previousEnergy) * 4.2);
        previousEnergy = energy;

        const double lowBand = clamp01(energy * (0.28 + spectral.lowRatio * 2.4));
        const double bassSustain = estimateSustainedBassConfidence(energy, peakNorm, estFreq, transient);
        const double bassFactor = clamp01(bassSustain * 0.58 + energy * (spectral.bassRatio + spectral.subRatio * 0.65) * 1.85);
        const double midBand = clamp01(energy * (0.22 + spectral.midRatio * 1.85));
        const double highBand = clamp01(energy * (0.15 + spectral.highRatio * 2.45));
        const double snareBand = clamp01(spectral.midRatio * 0.82 + spectral.highRatio * 0.42);
        const double spectralFlux = spectral.flux;
        const double transientConfidence = clamp01(transient * 0.58 + spectralFlux * 0.30 + energyFlux * 0.12);
        const double onset = clamp01(spectralFlux * 0.42 + transientConfidence * 0.38 + energyFlux * 0.20);
        const double activity = clamp01(energy * 1.18 + peakNorm * 0.12);
        const double duplicateDensity = clamp01(1.0 - std::min(1.0, spectralFlux * 2.7 + transientConfidence * 0.65 + energyFlux * 0.45));
        const double harmonicWeight = clamp01(activity * (1.0 - transientConfidence * 0.62));
        const double voiceRange = spectral.centroidHz >= 140.0 && spectral.centroidHz <= 3600.0 ? 1.0 : 0.38;
        const double vocalTonalCue = clamp01(midBand * 0.48 + harmonicWeight * 0.34 + activity * 0.18);
        const double vocalContrast = clamp01(1.0 - transientConfidence * 0.72) * clamp01(1.0 - bassFactor * 0.34) * clamp01(1.0 - highBand * 0.24);
        const double vocalLikelihood = clamp01(vocalTonalCue * vocalContrast * voiceRange + midBand * 0.14);

        const auto idx = static_cast<size_t>(i);
        out.waveform[idx] = static_cast<float>(peakNorm);
        out.waveformMin[idx] = static_cast<float>(clamp01(std::abs(minSample) * 1.5));
        out.waveformMax[idx] = static_cast<float>(clamp01(std::abs(maxSample) * 1.5));
        out.low[idx] = static_cast<float>(lowBand);
        out.bass[idx] = static_cast<float>(bassFactor);
        out.mid[idx] = static_cast<float>(midBand);
        out.high[idx] = static_cast<float>(highBand);
        out.kick[idx] = static_cast<float>(clamp01((transient * 0.58 + energyFlux * 0.26 + spectral.lowRatio * 0.34 + bassFactor * 0.18) * peakNorm * 1.75));
        out.snare[idx] = static_cast<float>(clamp01(transient * 0.50 + snareBand * energy * 1.05 + spectralFlux * 0.20));
        out.drums[idx] = static_cast<float>(clamp01(transient * 0.48 + spectralFlux * 0.28 + energyFlux * 0.16 + energy * 0.16));
        out.vocals[idx] = static_cast<float>(vocalLikelihood);
        for (size_t pc = 0; pc < out.chroma.size(); ++pc)
            out.chroma[pc][idx] = static_cast<float>(clamp01(spectral.chroma[pc]));
        out.energy[idx] = static_cast<float>(energy);
        out.brightness[idx] = static_cast<float>(clamp01(highBand * 1.25 + clamp01(estFreq / 10000.0) * energy * 0.75));
        out.spectralFlux[idx] = static_cast<float>(spectralFlux);
        out.transientConfidence[idx] = static_cast<float>(transientConfidence);
        out.onset[idx] = static_cast<float>(onset);
        out.zeroCrossing[idx] = static_cast<float>(clamp01(zcRate * 2.0));
        out.activity[idx] = static_cast<float>(activity);
        out.spectralCentroid[idx] = static_cast<float>(clamp01(spectral.centroidHz / std::max(1.0, sampleRate * 0.5)));
        out.spectralRolloff[idx] = static_cast<float>(clamp01(spectral.rolloffHz / std::max(1.0, sampleRate * 0.5)));
        out.spectralBandwidth[idx] = static_cast<float>(clamp01(spectral.bandwidthHz / std::max(1.0, sampleRate * 0.5)));
        out.duplicateDensity[idx] = static_cast<float>(duplicateDensity);
        if (harmonicWeight > 0.01) {
            for (size_t pc = 0; pc < out.chromaProfile.size(); ++pc) {
                out.chromaProfile[pc] += spectral.chroma[pc] * harmonicWeight;
            }
        }
    }

    smooth(out.low, 3);
    smooth(out.bass, 3);
    smooth(out.mid, 3);
    smooth(out.high, 3);
    smooth(out.kick, 2);
    smooth(out.snare, 2);
    smooth(out.drums, 2);
    smooth(out.vocals, 3);
    for (auto& chromaLane : out.chroma)
        smooth(chromaLane, 3);
    smooth(out.energy, 3);
    smooth(out.brightness, 3);
    smooth(out.spectralFlux, 1);
    smooth(out.transientConfidence, 1);
    smooth(out.onset, 1);
    smooth(out.zeroCrossing, 1);
    smooth(out.activity, 2);
    smooth(out.spectralCentroid, 2);
    smooth(out.spectralRolloff, 2);
    smooth(out.spectralBandwidth, 2);
    smooth(out.duplicateDensity, 3);

    for (int i = 0; i < kAnalysisSamples; ++i) {
        out.beatScore[static_cast<size_t>(i)] = static_cast<float>(clamp01(
            out.drums[static_cast<size_t>(i)] * 0.48
          + out.kick[static_cast<size_t>(i)] * 0.32
          + out.energy[static_cast<size_t>(i)] * 0.12
          + out.onset[static_cast<size_t>(i)] * 0.08));
    }
    smooth(out.beatScore, 1);
    out.onsetStrength = mean(out.onset);
    out.spectralFluxMean = mean(out.spectralFlux);
    out.transientConfidenceMean = mean(out.transientConfidence);
    out.duplicateDensityMean = mean(out.duplicateDensity);
    return out;
}

var makeAnalysisResult(const File& file,
                       const AnalysisData& analysis,
                       const strukture::analysis::TempoAnalysis& tempo,
                       double durationSec,
                       double sampleRate,
                       int channelCount,
                       const String& jobId,
                       const var& options,
                       const var& sectionNetResult,
                       const var& sectionNetInputReceiptValue) {
    const auto& beatIndices = tempo.beatIndices;
    const double safeBpm = tempo.primaryBpm > 0.0 ? tempo.primaryBpm : 120.0;
    const double roundedBpm = tempo.displayBpm > 0.0 ? tempo.displayBpm : displayBpm(safeBpm);
    const double lengthBeats = std::max(1.0, std::round(((durationSec / 60.0) * safeBpm) * 4.0) / 4.0);
    const double samplesPerSec = static_cast<double>(kAnalysisSamples) / std::max(0.001, durationSec);
    const strukture::analysis::AnalysisFeatureSummary trainedSummary {
        analysis.onsetStrength,
        analysis.spectralFluxMean,
        analysis.transientConfidenceMean,
        analysis.duplicateDensityMean,
        analysis.bassConfidence,
        analysis.lowEndConfidence
    };
    auto trainedEvaluation = strukture::analysis::TrainedAnalysisModel::evaluate(
        options,
        file,
        tempo,
        analysis.key,
        trainedSummary,
        buildAnalysisNetFrames(analysis),
        kAnalysisSamples,
        durationSec,
        sampleRate);
    auto trainedMetadata = trainedEvaluation.metadata;
    var trainingObj;
    var modelOutputsObj;
    bool trainedModelActive = false;
    String trainedModelVersion = "native-fallback";
    double trainedCueConfidence = 0.0;
    if (auto* trainedObj = trainedMetadata.getDynamicObject()) {
        trainingObj = trainedObj->getProperty("training");
        modelOutputsObj = trainedObj->getProperty("modelOutputs");
    }
    if (auto* trainingDynamic = trainingObj.getDynamicObject()) {
        trainedModelActive = static_cast<bool>(trainingDynamic->getProperty("active"));
        trainedModelVersion = trainingDynamic->getProperty("modelVersion").toString();
        if (trainedModelVersion.isEmpty()) trainedModelVersion = "native-fallback";
    }
    if (auto* outputsDynamic = modelOutputsObj.getDynamicObject()) {
        if (auto* signalObj = outputsDynamic->getProperty("signalNotes").getDynamicObject()) {
            trainedCueConfidence = clamp01(static_cast<double>(signalObj->getProperty("trainedCueConfidence")));
        }
    }

    Array<var> lanes;
    lanes.add(var(makeObj({ {"id", "lane_kick"}, {"name", "Kick"}, {"color", "#e85a5a"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_snare"}, {"name", "Snare"}, {"color", "#e88da3"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_hihat"}, {"name", "Hi-Hat"}, {"color", "#5cc5a8"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_drums"}, {"name", "Drums"}, {"color", "#e8a94e"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_bass"}, {"name", "Bass"}, {"color", "#5b9bd5"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_low"}, {"name", "Low"}, {"color", "#51d7ff"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_mid"}, {"name", "Mid"}, {"color", "#9fb4ff"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_high"}, {"name", "High"}, {"color", "#70e0ff"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_energy"}, {"name", "Energy"}, {"color", "#b881ff"} }).get()));
    lanes.add(var(makeObj({ {"id", "lane_vocals"}, {"name", "Vocals"}, {"color", "#ff7ab8"} }).get()));

    struct Category {
        const char* key;
        int lane;
        const char* label;
        const char* color;
        const std::vector<float>* source;
        double threshold;
        double durationBeats;
        double minGapBeats;
        const char* kind;
        const char* band;
        bool adaptiveThreshold;
    };
    const std::vector<float>& bassSource = analysis.musicalBass.empty() ? analysis.bass : analysis.musicalBass;
    // The high band rarely reaches the fixed thresholds on real mixes (the
    // 2026-06-23 correlation audit measured zero high/hihat Signal Notes
    // across 20 tracks), so high-sourced categories adapt to the lane's own
    // scale instead of silently generating nothing.
    const Category categories[] = {
        { "kick",   0, "K", "#e85a5a", &analysis.kick,   0.58, 0.25, 0.50, "kick", "", false },
        { "snare",  1, "S", "#e88da3", &analysis.snare,  0.56, 0.25, 0.50, "snare", "", false },
        { "hihat",  2, "H", "#5cc5a8", &analysis.high,   0.64, 0.25, 0.75, "hat", "", true },
        { "drums",  3, "D", "#e8a94e", &analysis.drums,  0.66, 0.25, 1.00, "drums", "", false },
        { "bass",   4, "B", "#5b9bd5", &bassSource,      0.56, 0.50, 1.00, "bass", "", false },
        { "low",    5, "L", "#51d7ff", &analysis.low,    0.64, 0.50, 1.00, "band", "low", false },
        { "mid",    6, "M", "#9fb4ff", &analysis.mid,    0.66, 0.50, 1.25, "band", "mid", false },
        { "high",   7, "H", "#70e0ff", &analysis.high,   0.70, 0.25, 0.75, "band", "high", true },
        { "energy", 8, "E", "#b881ff", &analysis.energy, 0.72, 0.50, 1.50, "energy", "", false },
        { "vocals", 9, "V", "#ff7ab8", &analysis.vocals, 0.58, 0.75, 1.25, "vocal", "vocals", false },
    };

    // Percentile-anchored effective thresholds: an adaptive lane triggers at
    // its own 90th percentile when that sits below the fixed threshold. The
    // 0.05 floor is an activity gate, not a musical threshold — the high lane
    // is a product of frame energy and high ratio, so even hat-heavy material
    // can peak well under 0.2 while silence/noise stays under the floor.
    const auto percentileOf = [](const std::vector<float>& values, double fraction) {
        if (values.empty())
            return 0.0;
        std::vector<float> sorted(values);
        std::sort(sorted.begin(), sorted.end());
        const auto idx = static_cast<size_t>(std::round(fraction * static_cast<double>(sorted.size() - 1)));
        return static_cast<double>(sorted[std::min(idx, sorted.size() - 1)]);
    };
    std::array<double, 10> effectiveThreshold {};
    for (size_t ci = 0; ci < std::size(categories); ++ci) {
        const auto& cat = categories[ci];
        effectiveThreshold[ci] = cat.adaptiveThreshold
            ? std::min(cat.threshold, std::max(0.05, percentileOf(*cat.source, 0.90)))
            : cat.threshold;
    }

    Array<var> notes;
    int noteIndex = 0;
    std::array<double, 10> lastBeatByLane {};
    lastBeatByLane.fill(-100000.0);
    for (size_t bi = 0; bi < beatIndices.size(); ++bi) {
        const double timeSec = (static_cast<double>(beatIndices[bi]) / std::max(1.0, static_cast<double>(kAnalysisSamples - 1))) * durationSec;
        const int sampleIdx = std::max(0, std::min(kAnalysisSamples - 1, static_cast<int>(std::round(timeSec * samplesPerSec))));
        const double startBeat = std::max(0.0, std::min(lengthBeats, std::round(((timeSec * safeBpm) / 60.0) * 4.0) / 4.0));

        for (size_t ci = 0; ci < std::size(categories); ++ci) {
            const auto& cat = categories[ci];
            double v = 0.0;
            for (int r = -2; r <= 2; ++r) {
                const int idx = sampleIdx + r;
                if (idx < 0 || idx >= kAnalysisSamples) continue;
                v = std::max(v, static_cast<double>((*cat.source)[static_cast<size_t>(idx)]));
            }
            if (v < effectiveThreshold[ci]) continue;
            if (startBeat - lastBeatByLane[static_cast<size_t>(cat.lane)] < cat.minGapBeats) continue;
            lastBeatByLane[static_cast<size_t>(cat.lane)] = startBeat;
            const double frameCueConfidence = sampleIdx >= 0 && sampleIdx < static_cast<int>(trainedEvaluation.frameCueConfidence.size())
                ? clamp01(trainedEvaluation.frameCueConfidence[static_cast<size_t>(sampleIdx)])
                : trainedCueConfidence;

            auto featureSummary = makeObj({
                {"energy", sampleIdx >= 0 && sampleIdx < kAnalysisSamples ? analysis.energy[static_cast<size_t>(sampleIdx)] : 0.0f},
                {"onset", sampleIdx >= 0 && sampleIdx < kAnalysisSamples ? analysis.onset[static_cast<size_t>(sampleIdx)] : 0.0f},
                {"spectralFlux", sampleIdx >= 0 && sampleIdx < kAnalysisSamples ? analysis.spectralFlux[static_cast<size_t>(sampleIdx)] : 0.0f},
                {"transientConfidence", sampleIdx >= 0 && sampleIdx < kAnalysisSamples ? analysis.transientConfidence[static_cast<size_t>(sampleIdx)] : 0.0f},
                {"modelCueConfidence", frameCueConfidence}
            });
            Array<var> qualityFlags;
            qualityFlags.add("native_grid");
            if (tempo.confidence >= 0.55) qualityFlags.add("tempo_locked");
            if (v < cat.threshold) qualityFlags.add("adaptive_threshold");

            notes.add(var(makeObj({
                {"id", "native_" + String(cat.key) + "_" + String(noteIndex++)},
                {"startBeat", startBeat},
                {"durationBeats", cat.durationBeats},
                {"lane", cat.lane},
                {"velocity", clamp01(v)},
                {"label", cat.label},
                {"color", cat.color},
                {"tag", "native-analysis"},
                {"source", trainedModelActive ? "trained_analysis" : "native_analysis"},
                {"modelVersion", trainedModelVersion},
                {"mlConfidence", trainedModelActive ? clamp01(v * 0.62 + frameCueConfidence * 0.38) : 0.0},
                {"nativeConfidence", clamp01(v)},
                {"sourceKind", cat.kind},
                {"confidence", clamp01(v)},
                {"tier", v >= 0.74 ? "primary" : "secondary"},
                {"band", cat.band},
                {"signalKey", cat.key},
                {"gridBeat", startBeat},
                {"snapErrorMs", 0.0},
                {"featureSummary", var(featureSummary.get())},
                {"qualityFlags", var(qualityFlags)},
                {"humanAdjusted", false}
            }).get()));
        }
    }

    auto lanesObj = makeObj({
        {"low", toVarArray(analysis.low)},
        {"bass", toVarArray(analysis.bass)},
        {"mid", toVarArray(analysis.mid)},
        {"high", toVarArray(analysis.high)},
        {"kick", toVarArray(analysis.kick)},
        {"snare", toVarArray(analysis.snare)},
        {"drums", toVarArray(analysis.drums)},
        {"vocals", toVarArray(analysis.vocals)},
        {"chroma0", toVarArray(analysis.chroma[0])},
        {"chroma1", toVarArray(analysis.chroma[1])},
        {"chroma2", toVarArray(analysis.chroma[2])},
        {"chroma3", toVarArray(analysis.chroma[3])},
        {"chroma4", toVarArray(analysis.chroma[4])},
        {"chroma5", toVarArray(analysis.chroma[5])},
        {"chroma6", toVarArray(analysis.chroma[6])},
        {"chroma7", toVarArray(analysis.chroma[7])},
        {"chroma8", toVarArray(analysis.chroma[8])},
        {"chroma9", toVarArray(analysis.chroma[9])},
        {"chroma10", toVarArray(analysis.chroma[10])},
        {"chroma11", toVarArray(analysis.chroma[11])},
        {"energy", toVarArray(analysis.energy)},
        {"brightness", toVarArray(analysis.brightness)},
        {"onset", toVarArray(analysis.onset)},
        {"spectralFlux", toVarArray(analysis.spectralFlux)},
        {"transientConfidence", toVarArray(analysis.transientConfidence)},
        {"zeroCrossing", toVarArray(analysis.zeroCrossing)},
        {"activity", toVarArray(analysis.activity)},
        {"spectralCentroid", toVarArray(analysis.spectralCentroid)},
        {"spectralRolloff", toVarArray(analysis.spectralRolloff)},
        {"spectralBandwidth", toVarArray(analysis.spectralBandwidth)},
        {"duplicateDensity", toVarArray(analysis.duplicateDensity)}
    });
    if (! analysis.musicalBass.empty()) lanesObj->setProperty("musical_bass", toVarArray(analysis.musicalBass));
    if (! analysis.rootConfidence.empty()) lanesObj->setProperty("root_confidence", toVarArray(analysis.rootConfidence));
    if (! analysis.tonalEnergy.empty()) lanesObj->setProperty("tonal_energy", toVarArray(analysis.tonalEnergy));
    if (! analysis.pitchStability.empty()) lanesObj->setProperty("pitch_stability", toVarArray(analysis.pitchStability));
    if (! analysis.melOnset.empty()) lanesObj->setProperty("mel_onset", toVarArray(analysis.melOnset));

    Array<var> tempoCandidates;
    for (const auto& candidate : tempo.candidates) {
        auto methodObj = makeObj({
            {"peakIntervals", candidate.methodBreakdown.peakIntervals},
            {"lowPeakIntervals", candidate.methodBreakdown.lowPeakIntervals},
            {"autocorrelation", candidate.methodBreakdown.autocorrelation},
            {"comb", candidate.methodBreakdown.comb}
        });
        tempoCandidates.add(var(makeObj({
            {"bpm", candidate.bpm},
            {"displayBpm", displayBpm(candidate.bpm)},
            {"score", candidate.score},
            {"confidence", candidate.confidence},
            {"phaseSec", candidate.phaseSec},
            {"beatCount", candidate.beatCount},
            {"relationship", candidate.relationship},
            {"methodBreakdown", var(methodObj.get())}
        }).get()));
    }

    Array<var> beatGridBeats;
    for (size_t i = 0; i < beatIndices.size(); ++i) {
        const double timeSec = (static_cast<double>(beatIndices[i]) / std::max(1.0, static_cast<double>(kAnalysisSamples - 1))) * durationSec;
        beatGridBeats.add(var(makeObj({
            {"index", static_cast<int>(i)},
            {"timeSec", timeSec},
            {"beat", static_cast<double>(i)}
        }).get()));
    }
    auto beatGridObj = makeObj({
        {"version", 1},
        {"source", "native_tempo_detector"},
        {"bpm", roundedBpm},
        {"preciseBpm", safeBpm},
        {"confidence", tempo.confidence},
        {"lockState", tempo.lockState},
        {"beats", var(beatGridBeats)}
    });

    Array<var> tempoMapEvents;
    tempoMapEvents.add(var(makeObj({
        {"id", "tempo_native_0"},
        {"timeSec", 0.0},
        {"beat", 0.0},
        {"bpm", roundedBpm},
        {"preciseBpm", safeBpm},
            {"confidence", tempo.confidence},
            {"lockState", tempo.lockState},
            {"source", "native_tempo_detector"}
        }).get()));
    Array<var> tempoChangeMarkers;
    for (size_t i = 0; i < tempo.tempoChanges.size(); ++i) {
        const auto& change = tempo.tempoChanges[i];
        auto marker = makeObj({
            {"id", "tempo_native_change_" + String(static_cast<int>(i)) + "_" + String(static_cast<int>(std::round(change.timeSec * 1000.0)))},
            {"timeSec", change.timeSec},
            {"beat", (change.timeSec / 60.0) * safeBpm},
            {"bpm", displayBpm(change.bpm)},
            {"preciseBpm", change.bpm},
            {"confidence", change.confidence},
            {"source", "native_tempo_detector"}
        });
        tempoMapEvents.add(var(marker.get()));
        tempoChangeMarkers.add(var(makeObj({
            {"timeSec", change.timeSec},
            {"bpm", displayBpm(change.bpm)},
            {"preciseBpm", change.bpm},
            {"confidence", change.confidence}
        }).get()));
    }

    Array<var> firstPeakIntervals;
    for (size_t i = 1; i < tempo.onsetPeaks.size() && firstPeakIntervals.size() < 16; ++i) {
        firstPeakIntervals.add(tempo.onsetPeaks[i].timeSec - tempo.onsetPeaks[i - 1].timeSec);
    }
    auto methodScoresObj = makeObj({
        {"peakIntervals", tempo.methodScores.peakIntervals},
        {"lowPeakIntervals", tempo.methodScores.lowPeakIntervals},
        {"autocorrelation", tempo.methodScores.autocorrelation},
        {"comb", tempo.methodScores.comb}
    });
    auto tempoDiagnosticsObj = makeObj({
        {"onsetPeakCount", static_cast<int>(tempo.onsetPeaks.size())},
        {"beatCount", static_cast<int>(beatIndices.size())},
        {"candidateCount", static_cast<int>(tempo.candidates.size())},
        {"firstPeakIntervals", var(firstPeakIntervals)},
        {"onsetStrength", analysis.onsetStrength},
        {"spectralFlux", analysis.spectralFluxMean},
        {"transientConfidence", analysis.transientConfidenceMean},
        {"duplicateDensity", analysis.duplicateDensityMean}
    });
    auto tempoObj = makeObj({
        {"version", 2},
        {"engineVersion", tempo.engineVersion},
        {"source", "native_tempo_detector"},
        {"primaryBpm", safeBpm},
        {"displayBpm", roundedBpm},
        {"confidence", tempo.confidence},
        {"lockState", tempo.lockState},
        {"candidates", var(tempoCandidates)},
        {"methodScores", var(methodScoresObj.get())},
        {"beatGrid", var(beatGridObj.get())},
        {"tempoChangeMarkers", var(tempoChangeMarkers)},
        {"diagnostics", var(tempoDiagnosticsObj.get())}
    });
    auto tempoMapObj = makeObj({
        {"version", 1},
        {"source", "native_tempo_detector"},
        {"events", var(tempoMapEvents)}
    });

    auto summaryValues = makeObj({
        {"dominant_note", analysis.dominantNote},
        {"dominant_midi", analysis.dominantMidi},
        {"dominant_hz", analysis.dominantHz},
        {"bass_confidence", analysis.bassConfidence},
        {"low_end_confidence", analysis.lowEndConfidence},
        {"musical_mel_enabled", analysis.musicalMelUsed},
        {"musical_mel_backend", analysis.musicalMelBackend},
        {"primary_key", analysis.key.primaryKey},
        {"key_confidence", analysis.key.confidence},
        {"bpm", roundedBpm},
        {"precise_bpm", safeBpm},
        {"bpm_confidence", tempo.confidence},
        {"onset_strength", analysis.onsetStrength},
        {"spectral_flux", analysis.spectralFluxMean},
        {"transient_confidence", analysis.transientConfidenceMean},
        {"duplicate_density", analysis.duplicateDensityMean}
    });
    auto summaryObj = makeObj({
        {"version", 1},
        {"source", analysis.musicalMelBackend},
        {"values", var(summaryValues.get())}
    });
    auto deepStatusObj = makeObj({
        {"torchAvailable", analysis.musicalMelAvailable},
        {"used", analysis.musicalMelUsed},
        {"mode", analysis.musicalMelMode},
        {"fallbackReason", analysis.musicalMelFallbackReason},
        {"backend", analysis.musicalMelBackend}
    });

    const String audioUrl = "native-audio/" + jobId + "/" + file.getFileName();
    auto keyObj = strukture::analysis::keyAnalysisToVar(analysis.key);
    auto mapperSources = strukture::analysis::buildMapperSourceRegistry(analysis.key);
    auto featuresObj = makeObj({
        {"version", 1},
        {"source", "native_fft"},
        {"featureSchemaVersion", strukture::analysis::TrainedAnalysisModel::kFeatureSchemaVersion},
        {"fftSize", 2048},
        {"hopSize", 512},
        {"sampleCount", kAnalysisSamples},
        {"frameRate", static_cast<double>(kAnalysisSamples) / std::max(0.001, durationSec)}
    });
    auto diagnosticsObj = makeObj({
        {"version", 1},
        {"source", "native_mir"},
        {"duplicateDensity", analysis.duplicateDensityMean},
        {"onsetStrength", analysis.onsetStrength},
        {"spectralFlux", analysis.spectralFluxMean},
        {"transientConfidence", analysis.transientConfidenceMean},
        {"keyConfidence", analysis.key.confidence}
    });

    return var(makeObj({
        {"audioFile", var(makeObj({
            {"name", file.getFileName()},
            {"size", static_cast<double>(file.getSize())},
            {"type", file.getFileExtension().toLowerCase()},
            {"durationSec", durationSec},
            {"sampleRate", sampleRate},
            {"channels", channelCount},
            {"key", analysis.key.primaryKey},
            {"sourcePath", file.getFullPathName()},
            {"audioUrl", audioUrl}
        }).get())},
        {"waveform", toVarArray(analysis.waveform)},
        {"waveformMin", toVarArray(analysis.waveformMin)},
        {"waveformMax", toVarArray(analysis.waveformMax)},
        {"waveformSource", "juce-native-minmax"},
        {"sectionNetInputReceipt", sectionNetInputReceiptValue},
        {"analysis", var(makeObj({
            {"sampleCount", kAnalysisSamples},
            {"durationSec", durationSec},
            {"backend", analysis.musicalMelBackend},
            {"deepStatus", var(deepStatusObj.get())},
            {"summary", var(summaryObj.get())},
            {"lanes", var(lanesObj.get())},
            {"features", var(featuresObj.get())},
            {"tempo", var(tempoObj.get())},
            {"tempoMap", var(tempoMapObj.get())},
            {"beatGrid", var(beatGridObj.get())},
            {"key", keyObj},
            {"mapperSources", mapperSources},
            {"training", trainingObj},
            {"modelOutputs", modelOutputsObj},
            {"sectionNet", sectionNetResult},
            {"diagnostics", var(diagnosticsObj.get())}
        }).get())},
        {"bpm", roundedBpm},
        {"preciseBpm", safeBpm},
        {"lengthBeats", lengthBeats},
        {"noteLanes", var(lanes)},
        {"notes", var(notes)}
    }).get());
}
} // namespace

NativeAudioAnalyzer::NativeAudioAnalyzer() {
    strukture::audio::registerSupportedAudioFormats(formatManager);
}

NativeAudioAnalyzer::~NativeAudioAnalyzer() {
    std::vector<Job*> toJoin;
    {
        const ScopedLock sl(jobsLock);
        for (auto* job : jobs) {
            job->cancelRequested = true;
            toJoin.push_back(job);
        }
        jobs.clear(false);
    }
    for (auto* job : toJoin) {
        if (job->worker.joinable()) job->worker.join();
        delete job;
    }
}

NativeAudioAnalyzer::Job* NativeAudioAnalyzer::findJob(const String& jobId) const {
    const ScopedLock sl(jobsLock);
    for (auto* job : jobs) {
        if (job && job->id == jobId) return job;
    }
    return nullptr;
}

String NativeAudioAnalyzer::startAnalysis(const File& audioFile, const var& options) {
    auto* job = new Job();
    const auto serial = nextJobSerial.fetch_add(1, std::memory_order_relaxed);
    job->id = "analysis_" + String(Time::getMillisecondCounterHiRes(), 3).replaceCharacter('.', '_') + "_" + String(static_cast<int64>(serial));
    job->audioFile = audioFile;
    {
        const ScopedLock sl(jobsLock);
        jobs.add(job);
    }

    job->worker = std::thread([this, job, options] {
        runJob(*job, options);
    });

    return job->id;
}

var NativeAudioAnalyzer::getStatus(const String& jobId) const {
    auto* job = findJob(jobId);
    if (job == nullptr) {
        return var(makeObj({
            {"jobId", jobId},
            {"state", "missing"},
            {"progress01", 1.0},
            {"message", "Analysis job not found"}
        }).get());
    }

    const ScopedLock sl(job->lock);
    auto obj = makeObj({
        {"jobId", job->id},
        {"state", job->state},
        {"progress01", job->progress01},
        {"message", job->message}
    });
    if (! job->result.isVoid()) obj->setProperty("result", job->result);
    return var(obj.get());
}

var NativeAudioAnalyzer::cancel(const String& jobId) {
    if (auto* job = findJob(jobId)) {
        job->cancelRequested = true;
        setProgress(*job, "cancelled", 1.0, "Cancelled");
        return var(makeObj({ {"cancelled", true}, {"jobId", jobId} }).get());
    }
    return var(makeObj({ {"cancelled", false}, {"jobId", jobId} }).get());
}

File NativeAudioAnalyzer::getAudioFileForJob(const String& jobId) const {
    if (auto* job = findJob(jobId)) return job->audioFile;
    return {};
}

void NativeAudioAnalyzer::setProgress(Job& job, const String& state, double progress01, const String& message) {
    const ScopedLock sl(job.lock);
    job.state = state;
    job.progress01 = clamp01(progress01);
    job.message = message;
}

void NativeAudioAnalyzer::runJob(Job& job, var options) {
    try {
        if (! job.audioFile.existsAsFile()) {
            setProgress(job, "error", 1.0, "Audio file not found");
            return;
        }

        setProgress(job, "decoding", 0.02, "Opening audio file...");
        auto reader = strukture::audio::createReaderFor(formatManager, job.audioFile);
        if (! reader) {
            setProgress(job, "error", 1.0, "Unsupported audio format");
            return;
        }

        const int64 totalSamples = reader->lengthInSamples;
        const int channels = static_cast<int>(reader->numChannels);
        const double sampleRate = reader->sampleRate;
        const double durationSec = totalSamples > 0 && sampleRate > 0.0 ? static_cast<double>(totalSamples) / sampleRate : 0.0;
        if (totalSamples <= 0 || channels <= 0 || sampleRate <= 0.0) {
            setProgress(job, "error", 1.0, "Invalid audio metadata");
            return;
        }

        std::vector<float> mono(static_cast<size_t>(totalSamples), 0.0f);
        constexpr int blockSize = 65536;
        AudioBuffer<float> block(channels, blockSize);

        for (int64 pos = 0; pos < totalSamples; pos += blockSize) {
            if (job.cancelRequested) {
                setProgress(job, "cancelled", 1.0, "Cancelled");
                return;
            }

            const int numThis = static_cast<int>(std::min<int64>(blockSize, totalSamples - pos));
            block.clear();
            reader->read(&block, 0, numThis, pos, true, true);
            for (int s = 0; s < numThis; ++s) {
                double v = 0.0;
                for (int ch = 0; ch < channels; ++ch) v += block.getSample(ch, s);
                mono[static_cast<size_t>(pos + s)] = static_cast<float>(v / std::max(1, channels));
            }

            const double p = 0.02 + (static_cast<double>(pos + numThis) / static_cast<double>(totalSamples)) * 0.23;
            setProgress(job, "decoding", p, "Decoding audio...");
        }

        const bool deepAnalysisRequested = getBoolOption(options, "deepAnalysis", true);

        setProgress(job, "waveform", 0.28, "Building waveform and feature lanes...");
        auto analysis = analyseMono(mono, sampleRate, [&job] { return job.cancelRequested.load(); });
        if (job.cancelRequested) {
            setProgress(job, "cancelled", 1.0, "Cancelled");
            return;
        }

        if (deepAnalysisRequested) {
            setProgress(job, "deep_analysis", 0.48, "Running deep musical analysis...");
            strukture::TorchMusicalMelAnalyzer musicalAnalyzer;
            auto deep = musicalAnalyzer.analyse(mono, sampleRate, kAnalysisSamples, [&job] { return job.cancelRequested.load(); });
            analysis.musicalMelAvailable = deep.torchAvailable;
            analysis.musicalMelUsed = deep.used;
            analysis.musicalMelBackend = deep.backend;
            analysis.musicalMelMode = deep.mode;
            analysis.musicalMelFallbackReason = deep.fallbackReason;

            if (deep.used) {
                analysis.musicalBass = std::move(deep.musicalBass);
                analysis.rootConfidence = std::move(deep.rootConfidence);
                analysis.tonalEnergy = std::move(deep.tonalEnergy);
                analysis.pitchStability = std::move(deep.pitchStability);
                analysis.melOnset = std::move(deep.melOnset);
                analysis.dominantNote = deep.dominantNote;
                analysis.dominantMidi = deep.dominantMidi;
                analysis.dominantHz = deep.dominantHz;
                analysis.bassConfidence = deep.bassConfidence;
                analysis.lowEndConfidence = deep.lowEndConfidence;

                if (analysis.musicalBass.size() == analysis.bass.size())
                    analysis.bass = analysis.musicalBass;

                if (analysis.melOnset.size() == analysis.beatScore.size()) {
                    for (size_t i = 0; i < analysis.beatScore.size(); ++i) {
                        analysis.beatScore[i] = static_cast<float>(clamp01(
                            analysis.beatScore[i] * 0.72 + analysis.melOnset[i] * 0.28));
                        if (i < analysis.onset.size()) {
                            analysis.onset[i] = static_cast<float>(clamp01(
                                analysis.onset[i] * 0.76 + analysis.melOnset[i] * 0.24));
                        }
                    }
                    smooth(analysis.beatScore, 1);
                    smooth(analysis.onset, 1);
                }
            }
        } else {
            analysis.musicalMelFallbackReason = "Deep musical analysis disabled by request";
        }
        analysis.onsetStrength = mean(analysis.onset);
        analysis.spectralFluxMean = mean(analysis.spectralFlux);
        analysis.transientConfidenceMean = mean(analysis.transientConfidence);
        analysis.duplicateDensityMean = mean(analysis.duplicateDensity);
        analysis.key = strukture::analysis::detectKeyFromChroma(analysis.chromaProfile);
        if (analysis.dominantNote.isEmpty() && analysis.key.tonicIndex >= 0) {
            analysis.dominantNote = strukture::analysis::noteNameForPitchClass(analysis.key.tonicIndex);
        }
        if (analysis.rootConfidence.empty()) {
            analysis.rootConfidence.assign(kAnalysisSamples, 0.0f);
            analysis.tonalEnergy.assign(kAnalysisSamples, 0.0f);
            analysis.pitchStability.assign(kAnalysisSamples, 0.0f);
            for (int i = 0; i < kAnalysisSamples; ++i) {
                const auto idx = static_cast<size_t>(i);
                const double tonal = clamp01(analysis.mid[idx] * 0.34 + analysis.low[idx] * 0.20 + analysis.activity[idx] * 0.34 + analysis.brightness[idx] * 0.12);
                const double stability = clamp01(tonal * (1.0 - analysis.transientConfidence[idx] * 0.72) + analysis.duplicateDensity[idx] * 0.22);
                analysis.tonalEnergy[idx] = static_cast<float>(tonal);
                analysis.pitchStability[idx] = static_cast<float>(stability);
                analysis.rootConfidence[idx] = static_cast<float>(clamp01(stability * analysis.key.confidence));
            }
        }

        setProgress(job, "beats", 0.76, "Detecting beat grid...");
        auto rawTempoEnvelope = strukture::analysis::buildRawTempoEnvelope(mono, sampleRate, durationSec, kAnalysisSamples);
        strukture::analysis::TempoFeatureInput tempoInput;
        tempoInput.durationSec = durationSec;
        tempoInput.analysisSamples = kAnalysisSamples;
        tempoInput.beatScore = analysis.beatScore;
        tempoInput.onset = analysis.onset;
        tempoInput.melOnset = analysis.melOnset;
        tempoInput.low = analysis.low;
        tempoInput.kick = analysis.kick;
        tempoInput.high = analysis.high;
        tempoInput.energy = analysis.energy;
        tempoInput.spectralFlux = analysis.spectralFlux;
        tempoInput.transientConfidence = analysis.transientConfidence;
        tempoInput.rawTempoEnvelope = rawTempoEnvelope;
        auto tempo = strukture::analysis::analyseTempo(tempoInput);
        if (tempo.primaryBpm <= 0.0) {
            tempo.primaryBpm = 120.0;
            tempo.displayBpm = 120.0;
            tempo.confidence = 0.0;
            tempo.lockState = "unknown";
            tempo.beatIndices = strukture::analysis::buildBeatIndicesFromTempo(tempo.primaryBpm, 0.0, durationSec, kAnalysisSamples);
        }

        setProgress(job, "sections", 0.84, "Running SectionNet native section analysis...");
        const auto sectionNetRun = runSectionNet(mono, sampleRate, durationSec, tempo, options);

        setProgress(job, "notes", 0.90, "Generating musical note lanes...");
        auto result = makeAnalysisResult(job.audioFile, analysis, tempo, durationSec, sampleRate, channels,
                                         job.id, options, sectionNetRun.runtime, sectionNetRun.inputReceipt);

        {
            const ScopedLock sl(job.lock);
            job.result = result;
            job.state = "complete";
            job.progress01 = 1.0;
            job.message = "Analysis complete";
        }
    } catch (const std::exception& e) {
        setProgress(job, "error", 1.0, String("Analysis failed: ") + e.what());
    } catch (...) {
        setProgress(job, "error", 1.0, "Analysis failed");
    }
}
