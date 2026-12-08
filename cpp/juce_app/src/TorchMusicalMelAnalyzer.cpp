#include "TorchMusicalMelAnalyzer.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <numeric>

#if STRUKTURE_HAS_LIBTORCH
#include <torch/torch.h>
#endif

namespace strukture
{
#if STRUKTURE_HAS_LIBTORCH
namespace
{
constexpr double kPi = 3.14159265358979323846;
constexpr int kFrameSize = 2048;
constexpr int kHopChunk = 256;
constexpr int kFirstMidi = 21; // A0
constexpr int kLastMidi = 108; // C8

double midiToHz(double midi)
{
    return 440.0 * std::pow(2.0, (midi - 69.0) / 12.0);
}

juce::String midiToNoteName(int midi)
{
    static constexpr std::array<const char*, 12> kNames = {
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"
    };
    const int nameIndex = ((midi % 12) + 12) % 12;
    const int octave = (midi / 12) - 1;
    return juce::String(kNames[(size_t) nameIndex]) + juce::String(octave);
}

float clamp01(double value)
{
    if (!std::isfinite(value))
        return 0.0f;

    return (float) juce::jlimit(0.0, 1.0, value);
}

void normalizeVector(std::vector<float>& values)
{
    if (values.empty())
        return;

    const auto [minIt, maxIt] = std::minmax_element(values.begin(), values.end());
    const float minValue = *minIt;
    const float maxValue = *maxIt;
    const float range = maxValue - minValue;

    if (range <= 1.0e-6f)
    {
        std::fill(values.begin(), values.end(), 0.0f);
        return;
    }

    for (auto& value : values)
        value = clamp01((value - minValue) / range);
}

std::vector<float> smoothVector(const std::vector<float>& input, double amount)
{
    if (input.empty() || amount <= 0.0)
        return input;

    std::vector<float> output(input.size(), 0.0f);
    const double alpha = juce::jlimit(0.02, 0.95, amount);
    double state = input.front();

    for (size_t i = 0; i < input.size(); ++i)
    {
        state += (input[i] - state) * (1.0 - alpha);
        output[i] = clamp01(state);
    }

    return output;
}

double percentile(std::vector<float> values, double p)
{
    if (values.empty())
        return 0.0;

    p = juce::jlimit(0.0, 1.0, p);
    const size_t index = (size_t) std::round(p * (double) (values.size() - 1));
    std::nth_element(values.begin(), values.begin() + (ptrdiff_t) index, values.end());
    return values[index];
}

} // namespace
#endif

bool TorchMusicalMelAnalyzer::isAvailable()
{
#if STRUKTURE_HAS_LIBTORCH
    return true;
#else
    return false;
#endif
}

juce::String TorchMusicalMelAnalyzer::availabilityMessage()
{
#if STRUKTURE_HAS_LIBTORCH
    return "LibTorch musical-mel analyzer available";
#else
    return "LibTorch not found at build time; using native heuristic analyzer";
#endif
}

TorchMusicalMelResult TorchMusicalMelAnalyzer::analyse(const std::vector<float>& mono,
                                                       double sampleRate,
                                                       int outputSamples,
                                                       const std::function<bool()>& shouldCancel)
{
    TorchMusicalMelResult result;
    result.torchAvailable = isAvailable();
    result.mode = result.torchAvailable ? "musical_mel" : "unavailable";
    result.fallbackReason = availabilityMessage();

    if (!result.torchAvailable)
        return result;

#if ! STRUKTURE_HAS_LIBTORCH
    juce::ignoreUnused(shouldCancel);
#endif

    if (mono.empty() || !std::isfinite(sampleRate) || sampleRate <= 0.0 || outputSamples <= 0)
    {
        result.fallbackReason = "Invalid audio buffer for LibTorch musical-mel analysis";
        return result;
    }

#if STRUKTURE_HAS_LIBTORCH
    try
    {
        torch::NoGradGuard noGrad;

        const int nBins = kFrameSize / 2 + 1;
        const double binHz = sampleRate / (double) kFrameSize;
        const double nyquist = sampleRate * 0.5;

        std::vector<int> midiBins;
        std::vector<double> noteCenters;
        for (int midi = kFirstMidi; midi <= kLastMidi; ++midi)
        {
            const double hz = midiToHz((double) midi);
            if (hz > nyquist)
                break;

            midiBins.push_back(midi);
            noteCenters.push_back(hz);
        }

        if (noteCenters.empty())
        {
            result.fallbackReason = "No musical note bins fit the input sample rate";
            return result;
        }

        const int noteCount = (int) noteCenters.size();

        std::vector<float> hann((size_t) kFrameSize, 0.0f);
        for (int i = 0; i < kFrameSize; ++i)
            hann[(size_t) i] = (float) (0.5 - 0.5 * std::cos((2.0 * kPi * i) / (double) (kFrameSize - 1)));

        // Area-overlap semitone filterbank. Each FFT bin contributes by triangular
        // overlap so sparse low-frequency bins do not overclaim bass confidence.
        std::vector<float> basis((size_t) nBins * (size_t) noteCount, 0.0f);
        for (int note = 0; note < noteCount; ++note)
        {
            const double center = noteCenters[(size_t) note];
            const double left = center / std::pow(2.0, 1.0 / 24.0);
            const double right = center * std::pow(2.0, 1.0 / 24.0);
            double columnSum = 0.0;

            for (int bin = 1; bin < nBins; ++bin)
            {
                const double binCenter = binHz * (double) bin;
                const double binLeft = std::max(0.0, binCenter - binHz * 0.5);
                const double binRight = binCenter + binHz * 0.5;
                const double overlapLeft = std::max(left, binLeft);
                const double overlapRight = std::min(right, binRight);

                if (overlapRight <= overlapLeft)
                    continue;

                const double overlap = (overlapRight - overlapLeft) / std::max(1.0e-9, binRight - binLeft);
                const double triangle = binCenter <= center
                    ? (binCenter - left) / std::max(1.0e-9, center - left)
                    : (right - binCenter) / std::max(1.0e-9, right - center);
                const double weight = std::max(0.0, triangle) * overlap;
                basis[(size_t) bin * (size_t) noteCount + (size_t) note] = (float) weight;
                columnSum += weight;
            }

            if (columnSum > 1.0e-9)
            {
                for (int bin = 0; bin < nBins; ++bin)
                    basis[(size_t) bin * (size_t) noteCount + (size_t) note] =
                        (float) (basis[(size_t) bin * (size_t) noteCount + (size_t) note] / columnSum);
            }
        }

        std::vector<float> cosBasis((size_t) kFrameSize * (size_t) nBins, 0.0f);
        std::vector<float> sinBasis((size_t) kFrameSize * (size_t) nBins, 0.0f);
        for (int sample = 0; sample < kFrameSize; ++sample)
        {
            for (int bin = 0; bin < nBins; ++bin)
            {
                const double phase = (2.0 * kPi * (double) bin * (double) sample) / (double) kFrameSize;
                cosBasis[(size_t) sample * (size_t) nBins + (size_t) bin] = (float) std::cos(phase);
                sinBasis[(size_t) sample * (size_t) nBins + (size_t) bin] = (float) -std::sin(phase);
            }
        }

        auto options = torch::TensorOptions().dtype(torch::kFloat32).device(torch::kCPU);
        const auto cosTensor = torch::from_blob(cosBasis.data(), { kFrameSize, nBins }, options).clone();
        const auto sinTensor = torch::from_blob(sinBasis.data(), { kFrameSize, nBins }, options).clone();
        const auto melBasis = torch::from_blob(basis.data(), { nBins, noteCount }, options).clone();

        std::vector<float> tonal((size_t) outputSamples, 0.0f);
        std::vector<float> bassRaw((size_t) outputSamples, 0.0f);
        std::vector<float> rootRaw((size_t) outputSamples, 0.0f);
        std::vector<float> stability((size_t) outputSamples, 0.0f);
        std::vector<float> onset((size_t) outputSamples, 0.0f);
        std::vector<double> noteTotals((size_t) noteCount, 0.0);

        std::vector<float> frameData((size_t) kHopChunk * (size_t) kFrameSize, 0.0f);
        std::vector<double> previousPitchClass(12, 0.0);
        double previousTonal = 0.0;

        for (int startFrame = 0; startFrame < outputSamples; startFrame += kHopChunk)
        {
            if (shouldCancel && shouldCancel())
            {
                result.fallbackReason = "LibTorch musical-mel analysis cancelled";
                return result;
            }

            const int framesThisChunk = std::min(kHopChunk, outputSamples - startFrame);
            std::fill(frameData.begin(), frameData.begin() + (ptrdiff_t) framesThisChunk * kFrameSize, 0.0f);

            for (int frame = 0; frame < framesThisChunk; ++frame)
            {
                const double position01 = outputSamples <= 1
                    ? 0.0
                    : (double) (startFrame + frame) / (double) (outputSamples - 1);
                const int center = (int) std::round(position01 * (double) (mono.size() - 1));
                const int begin = center - kFrameSize / 2;

                for (int i = 0; i < kFrameSize; ++i)
                {
                    const int src = begin + i;
                    const float value = (src >= 0 && src < (int) mono.size()) ? mono[(size_t) src] : 0.0f;
                    frameData[(size_t) frame * (size_t) kFrameSize + (size_t) i] = value * hann[(size_t) i];
                }
            }

            auto frames = torch::from_blob(frameData.data(), { framesThisChunk, kFrameSize }, options).clone();
            auto real = torch::matmul(frames, cosTensor);
            auto imag = torch::matmul(frames, sinTensor);
            auto power = real.square() + imag.square();
            auto mel = torch::matmul(power, melBasis);
            mel = torch::log1p(mel);

            auto melAccessor = mel.accessor<float, 2>();

            for (int frame = 0; frame < framesThisChunk; ++frame)
            {
                const int globalFrame = startFrame + frame;
                double total = 0.0;
                double bass = 0.0;
                std::array<double, 12> pitchClass {};

                for (int note = 0; note < noteCount; ++note)
                {
                    const double value = std::max(0.0f, melAccessor[frame][note]);
                    total += value;
                    noteTotals[(size_t) note] += value;

                    const int midi = midiBins[(size_t) note];
                    pitchClass[(size_t) (midi % 12)] += value;

                    const double hz = midiToHz((double) midi);
                    if (hz >= 38.0 && hz <= 220.0)
                        bass += value;
                }

                const double maxPitch = *std::max_element(pitchClass.begin(), pitchClass.end());
                const double pitchTotal = std::accumulate(pitchClass.begin(), pitchClass.end(), 0.0);
                double dot = 0.0;
                double prevNorm = 0.0;
                double curNorm = 0.0;

                for (size_t i = 0; i < pitchClass.size(); ++i)
                {
                    dot += pitchClass[i] * previousPitchClass[i];
                    prevNorm += previousPitchClass[i] * previousPitchClass[i];
                    curNorm += pitchClass[i] * pitchClass[i];
                    previousPitchClass[i] = pitchClass[i];
                }

                tonal[(size_t) globalFrame] = (float) total;
                bassRaw[(size_t) globalFrame] = (float) bass;
                rootRaw[(size_t) globalFrame] = pitchTotal > 1.0e-9 ? (float) (maxPitch / pitchTotal) : 0.0f;
                stability[(size_t) globalFrame] = (prevNorm > 1.0e-9 && curNorm > 1.0e-9)
                    ? clamp01(dot / std::sqrt(prevNorm * curNorm))
                    : 0.0f;

                const double delta = std::max(0.0, total - previousTonal);
                onset[(size_t) globalFrame] = (float) delta;
                previousTonal = total;
            }
        }

        normalizeVector(tonal);
        normalizeVector(bassRaw);
        normalizeVector(onset);

        result.tonalEnergy = smoothVector(tonal, 0.42);
        result.melOnset = smoothVector(onset, 0.16);
        result.rootConfidence = smoothVector(rootRaw, 0.55);
        result.pitchStability = smoothVector(stability, 0.65);

        result.musicalBass.resize(bassRaw.size(), 0.0f);
        for (size_t i = 0; i < bassRaw.size(); ++i)
        {
            const double sustained = result.pitchStability[i] * result.rootConfidence[i];
            const double transientPenalty = 1.0 - std::min(0.75, (double) result.melOnset[i] * 0.9);
            result.musicalBass[i] = clamp01(bassRaw[i] * (0.35 + sustained * 0.85) * transientPenalty);
        }
        result.musicalBass = smoothVector(result.musicalBass, 0.7);

        const auto dominantIt = std::max_element(noteTotals.begin(), noteTotals.end());
        if (dominantIt != noteTotals.end())
        {
            const int noteIndex = (int) std::distance(noteTotals.begin(), dominantIt);
            const int midi = midiBins[(size_t) noteIndex];
            result.dominantMidi = (double) midi;
            result.dominantHz = midiToHz((double) midi);
            result.dominantNote = midiToNoteName(midi);
        }

        result.bassConfidence = percentile(result.musicalBass, 0.90);
        result.lowEndConfidence = percentile(bassRaw, 0.90);
        result.used = true;
        result.backend = "native_libtorch_musical_mel";
        result.mode = "musical_mel";
        result.fallbackReason.clear();
        return result;
    }
    catch (const std::exception& e)
    {
        result.used = false;
        result.backend = "native_heuristic";
        result.mode = "fallback";
        result.fallbackReason = juce::String("LibTorch musical-mel failed: ") + e.what();
        return result;
    }
#else
    return result;
#endif
}

} // namespace strukture
