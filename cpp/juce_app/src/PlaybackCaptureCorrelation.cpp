#include "PlaybackCaptureCorrelation.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <utility>
#include <vector>

namespace strukture::evidence
{
namespace
{
struct DecodedWav
{
    std::vector<double> mono;
    double sampleRate = 0.0;
    int channels = 0;
    int bitsPerSample = 0;
    juce::int64 frames = 0;
};

struct LagScore
{
    bool valid = false;
    int lag = 0;
    int matchedWindows = 0;
    double correlation = -1.0;
};

juce::String sha256ForFile(const juce::File& file)
{
    return file.existsAsFile()
        ? juce::SHA256(file).toHexString().toLowerCase()
        : juce::String();
}

bool decodeWavMono(const juce::File& file, DecodedWav& out, juce::String& error)
{
    if (! file.existsAsFile() || ! file.hasFileExtension("wav;wave"))
    {
        error = "WAV file is missing or has the wrong extension: " + file.getFullPathName();
        return false;
    }

    juce::WavAudioFormat format;
    std::unique_ptr<juce::AudioFormatReader> reader(
        format.createReaderFor(file.createInputStream().release(), true));
    if (reader == nullptr || reader->sampleRate <= 0.0 || reader->numChannels == 0
        || reader->lengthInSamples <= 0
        || reader->lengthInSamples > static_cast<juce::int64>(std::numeric_limits<int>::max()))
    {
        error = "WAV could not be decoded with a bounded positive format: " + file.getFullPathName();
        return false;
    }

    const auto channels = static_cast<int>(reader->numChannels);
    const auto frames = static_cast<int>(reader->lengthInSamples);
    juce::AudioBuffer<float> decoded(channels, frames);
    if (! reader->read(decoded.getArrayOfWritePointers(), channels, 0, frames))
    {
        error = "WAV sample read failed: " + file.getFullPathName();
        return false;
    }

    out.mono.assign(static_cast<size_t>(frames), 0.0);
    for (int sample = 0; sample < frames; ++sample)
    {
        double sum = 0.0;
        for (int channel = 0; channel < channels; ++channel)
        {
            const auto value = static_cast<double>(decoded.getSample(channel, sample));
            if (! std::isfinite(value))
            {
                error = "WAV contains a non-finite decoded sample: " + file.getFullPathName();
                return false;
            }
            sum += value;
        }
        out.mono[static_cast<size_t>(sample)] = sum / static_cast<double>(channels);
    }
    out.sampleRate = reader->sampleRate;
    out.channels = channels;
    out.bitsPerSample = static_cast<int>(reader->bitsPerSample);
    out.frames = reader->lengthInSamples;
    return true;
}

void removeDc(std::vector<double>& samples)
{
    if (samples.empty())
        return;
    const auto mean = std::accumulate(samples.begin(), samples.end(), 0.0)
        / static_cast<double>(samples.size());
    for (auto& sample : samples)
        sample -= mean;
}

std::vector<double> logRmsEnvelope(const std::vector<double>& samples,
                                   double sampleRate,
                                   double windowSec)
{
    const auto windowSamples = std::max(1, static_cast<int>(std::llround(sampleRate * windowSec)));
    const auto windows = static_cast<int>(samples.size()) / windowSamples;
    std::vector<double> envelope;
    envelope.reserve(static_cast<size_t>(windows));
    for (int window = 0; window < windows; ++window)
    {
        double sumSquares = 0.0;
        const auto start = window * windowSamples;
        for (int index = 0; index < windowSamples; ++index)
        {
            const auto value = samples[static_cast<size_t>(start + index)];
            sumSquares += value * value;
        }
        const auto rms = std::sqrt(sumSquares / static_cast<double>(windowSamples));
        envelope.push_back(20.0 * std::log10(std::max(1.0e-6, rms)));
    }
    return envelope;
}

double percentile(std::vector<double> values, double fraction)
{
    if (values.empty())
        return -120.0;
    std::sort(values.begin(), values.end());
    const auto position = juce::jlimit(0.0, 1.0, fraction)
        * static_cast<double>(values.size() - 1);
    const auto lower = static_cast<size_t>(std::floor(position));
    const auto upper = std::min(values.size() - 1, lower + 1);
    const auto mix = position - static_cast<double>(lower);
    return values[lower] + (values[upper] - values[lower]) * mix;
}

LagScore scoreLag(const std::vector<double>& source,
                  const std::vector<double>& capture,
                  int lag,
                  int captureTrimWindows,
                  int minimumWindows)
{
    const int captureStart = std::max(captureTrimWindows, -lag);
    const int captureEnd = std::min(
        static_cast<int>(capture.size()) - captureTrimWindows,
        static_cast<int>(source.size()) - lag);
    const int count = captureEnd - captureStart;
    if (count < minimumWindows)
        return {};

    double sourceMean = 0.0;
    double captureMean = 0.0;
    for (int index = captureStart; index < captureEnd; ++index)
    {
        sourceMean += source[static_cast<size_t>(index + lag)];
        captureMean += capture[static_cast<size_t>(index)];
    }
    sourceMean /= static_cast<double>(count);
    captureMean /= static_cast<double>(count);

    double covariance = 0.0;
    double sourceVariance = 0.0;
    double captureVariance = 0.0;
    for (int index = captureStart; index < captureEnd; ++index)
    {
        const auto sourceDelta = source[static_cast<size_t>(index + lag)] - sourceMean;
        const auto captureDelta = capture[static_cast<size_t>(index)] - captureMean;
        covariance += sourceDelta * captureDelta;
        sourceVariance += sourceDelta * sourceDelta;
        captureVariance += captureDelta * captureDelta;
    }
    const auto denominator = std::sqrt(sourceVariance * captureVariance);
    if (! std::isfinite(denominator) || denominator <= 1.0e-12)
        return {};
    const auto correlation = covariance / denominator;
    if (! std::isfinite(correlation))
        return {};
    return { true, lag, count, juce::jlimit(-1.0, 1.0, correlation) };
}
}

PlaybackCaptureCorrelationResult evaluatePlaybackCaptureCorrelation(
    const juce::File& sourceWav,
    const juce::File& capturedWav,
    const PlaybackCaptureCorrelationThresholds& thresholds,
    const PlaybackCaptureCorrelationHooks& hooks)
{
    PlaybackCaptureCorrelationResult result;
    result.envelopeWindowMs = thresholds.envelopeWindowSec * 1000.0;
    result.captureEdgeTrimSec = thresholds.captureEdgeTrimSec;
    result.minimumCoverageSec = thresholds.minimumCoverageSec;
    result.uniqueLagExclusionSec = thresholds.uniqueLagExclusionSec;

    if (! sourceWav.existsAsFile())
    {
        result.status = "source_missing";
        result.error = "Playback source WAV is missing.";
        return result;
    }
    result.sourceSha256Before = sha256ForFile(sourceWav);
    result.captureSha256 = sha256ForFile(capturedWav);

    const auto finish = [&] (juce::String status, juce::String error = {})
    {
        if (hooks.beforeFinalSourceHash)
            hooks.beforeFinalSourceHash();
        result.sourceSha256After = sha256ForFile(sourceWav);
        result.sourceHashStable = result.sourceSha256Before.isNotEmpty()
            && result.sourceSha256Before == result.sourceSha256After;
        if (! result.sourceHashStable)
        {
            result.verified = false;
            result.status = "source_mutated";
            result.error = "Playback source bytes changed during correlation evaluation.";
        }
        else
        {
            result.status = std::move(status);
            result.error = std::move(error);
        }
        return result;
    };

    if (result.sourceSha256Before.isEmpty())
        return finish("source_hash_failed", "Playback source SHA-256 could not be computed.");
    if (! capturedWav.existsAsFile() || result.captureSha256.isEmpty())
        return finish("capture_missing", "Captured WAV is missing or could not be hashed.");

    DecodedWav source;
    DecodedWav capture;
    juce::String decodeError;
    if (! decodeWavMono(sourceWav, source, decodeError))
        return finish("source_decode_failed", decodeError);
    if (! decodeWavMono(capturedWav, capture, decodeError))
        return finish("capture_decode_failed", decodeError);

    result.sourceSampleRate = source.sampleRate;
    result.sourceChannels = source.channels;
    result.sourceBitsPerSample = source.bitsPerSample;
    result.sourceFrames = source.frames;
    result.sourceDurationSec = static_cast<double>(source.frames) / source.sampleRate;
    result.captureSampleRate = capture.sampleRate;
    result.captureChannels = capture.channels;
    result.captureBitsPerSample = capture.bitsPerSample;
    result.captureFrames = capture.frames;
    result.captureDurationSec = static_cast<double>(capture.frames) / capture.sampleRate;

    removeDc(source.mono);
    removeDc(capture.mono);
    double sourceSumSquares = 0.0;
    for (const auto sample : source.mono)
    {
        result.sourcePeak = std::max(result.sourcePeak, std::abs(sample));
        sourceSumSquares += sample * sample;
    }
    result.sourceRms = std::sqrt(sourceSumSquares / static_cast<double>(source.mono.size()));
    const auto sourceEnvelope = logRmsEnvelope(source.mono, source.sampleRate, thresholds.envelopeWindowSec);
    const auto captureEnvelope = logRmsEnvelope(capture.mono, capture.sampleRate, thresholds.envelopeWindowSec);
    result.sourceEnvelopeP10Db = percentile(sourceEnvelope, 0.10);
    result.sourceEnvelopeP90Db = percentile(sourceEnvelope, 0.90);
    result.sourceEnvelopeDynamicRangeDb = result.sourceEnvelopeP90Db - result.sourceEnvelopeP10Db;
    result.sourcePeakPassed = result.sourcePeak >= thresholds.minimumSourcePeak;
    result.sourceRmsPassed = result.sourceRms >= thresholds.minimumSourceRms;
    result.sourceDynamicRangePassed = result.sourceEnvelopeDynamicRangeDb
        >= thresholds.minimumSourceEnvelopeDynamicRangeDb;

    if (! result.sourcePeakPassed)
        return finish("source_peak_low", "Playback source peak is below 0.01.");
    if (! result.sourceRmsPassed)
        return finish("source_rms_low", "Playback source RMS is below 0.003.");
    if (! result.sourceDynamicRangePassed)
        return finish("source_envelope_static", "Playback source p90-p10 envelope range is below 6 dB.");

    const auto minimumWindows = std::max(
        1,
        static_cast<int>(std::ceil(thresholds.minimumCoverageSec / thresholds.envelopeWindowSec)));
    const auto trimWindows = std::max(
        0,
        static_cast<int>(std::ceil(thresholds.captureEdgeTrimSec / thresholds.envelopeWindowSec)));
    LagScore best;
    std::vector<LagScore> candidates;
    candidates.reserve(sourceEnvelope.size() + captureEnvelope.size());
    for (int lag = -static_cast<int>(captureEnvelope.size());
         lag <= static_cast<int>(sourceEnvelope.size());
         ++lag)
    {
        const auto score = scoreLag(sourceEnvelope, captureEnvelope, lag, trimWindows, minimumWindows);
        if (! score.valid)
            continue;
        candidates.push_back(score);
        if (! best.valid || score.correlation > best.correlation
            || (std::abs(score.correlation - best.correlation) <= 1.0e-12
                && score.matchedWindows > best.matchedWindows))
            best = score;
    }
    result.candidateLagCount = static_cast<int>(candidates.size());
    if (! best.valid)
        return finish("coverage_short", "No aligned envelope overlap reaches 55 seconds after capture-edge trim.");

    LagScore second;
    const auto exclusionWindows = std::max(
        0,
        static_cast<int>(std::ceil(thresholds.uniqueLagExclusionSec / thresholds.envelopeWindowSec)));
    for (const auto& candidate : candidates)
    {
        if (std::abs(candidate.lag - best.lag) <= exclusionWindows)
            continue;
        if (! second.valid || candidate.correlation > second.correlation)
            second = candidate;
    }

    result.matchedWindows = best.matchedWindows;
    result.coverageSec = static_cast<double>(best.matchedWindows) * thresholds.envelopeWindowSec;
    result.bestCorrelation = best.correlation;
    result.secondBestCorrelation = second.valid ? second.correlation : -1.0;
    result.uniqueMargin = second.valid ? best.correlation - second.correlation : 0.0;
    result.captureDelaySec = -static_cast<double>(best.lag) * thresholds.envelopeWindowSec;
    result.coveragePassed = result.coverageSec >= thresholds.minimumCoverageSec;
    result.correlationPassed = result.bestCorrelation >= thresholds.minimumCorrelation;
    result.uniquenessPassed = second.valid && result.uniqueMargin >= thresholds.minimumUniqueMargin;

    if (! result.coveragePassed)
        return finish("coverage_short", "Aligned envelope coverage is below 55 seconds.");
    if (! result.correlationPassed)
        return finish("correlation_low", "Best normalized log-RMS envelope correlation is below 0.80.");
    if (! result.uniquenessPassed)
        return finish("correlation_ambiguous", "Best correlation margin is below 0.08 outside the +/-0.5 second exclusion.");

    result.verified = true;
    return finish("verified");
}
}
