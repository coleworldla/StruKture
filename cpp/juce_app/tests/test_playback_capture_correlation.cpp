#include "PlaybackCaptureCorrelation.h"

#include <juce_audio_formats/juce_audio_formats.h>

#include <algorithm>
#include <cmath>
#include <iostream>
#include <random>
#include <vector>

using namespace juce;
using strukture::evidence::PlaybackCaptureCorrelationHooks;
using strukture::evidence::evaluatePlaybackCaptureCorrelation;

namespace
{
constexpr int kSampleRate = 4000;

bool fail(const String& message)
{
    std::cerr << "FAIL: " << message << "\n";
    return false;
}

bool writeWav(const File& file, const std::vector<std::vector<float>>& channels)
{
    if (channels.empty() || channels.front().empty())
        return false;
    const auto frames = static_cast<int>(channels.front().size());
    if (std::any_of(channels.begin(), channels.end(), [frames] (const auto& channel) {
            return static_cast<int>(channel.size()) != frames;
        }))
        return false;

    file.deleteFile();
    WavAudioFormat format;
    std::unique_ptr<AudioFormatWriter> writer(format.createWriterFor(
        file.createOutputStream().release(),
        kSampleRate,
        static_cast<unsigned int>(channels.size()),
        16,
        {},
        0));
    if (writer == nullptr)
        return false;
    AudioBuffer<float> buffer(static_cast<int>(channels.size()), frames);
    for (int channel = 0; channel < buffer.getNumChannels(); ++channel)
        std::copy(channels[static_cast<size_t>(channel)].begin(),
                  channels[static_cast<size_t>(channel)].end(),
                  buffer.getWritePointer(channel));
    return writer->writeFromAudioSampleBuffer(buffer, 0, frames);
}

std::vector<float> makeSignal(double durationSec, uint32_t seed)
{
    const int frames = static_cast<int>(std::llround(durationSec * kSampleRate));
    const int windowSamples = kSampleRate / 50;
    std::mt19937 random(seed);
    std::uniform_real_distribution<float> level(0.0f, 1.0f);
    std::vector<float> envelope(static_cast<size_t>((frames + windowSamples - 1) / windowSamples));
    for (auto& value : envelope)
        value = 0.015f + 0.46f * value + 0.46f * level(random);

    std::vector<float> signal(static_cast<size_t>(frames));
    double phase = 0.0;
    for (int sample = 0; sample < frames; ++sample)
    {
        const auto time = static_cast<double>(sample) / kSampleRate;
        const auto frequency = 173.0 + 27.0 * std::sin(time * 0.37) + 11.0 * std::sin(time * 0.071);
        phase += 2.0 * MathConstants<double>::pi * frequency / kSampleRate;
        const auto amplitude = envelope[static_cast<size_t>(sample / windowSamples)];
        signal[static_cast<size_t>(sample)] = amplitude * static_cast<float>(std::sin(phase));
    }
    return signal;
}

std::vector<std::vector<float>> stereoSource(const std::vector<float>& signal)
{
    std::vector<std::vector<float>> channels(2, std::vector<float>(signal.size()));
    for (size_t index = 0; index < signal.size(); ++index)
    {
        channels[0][index] = signal[index];
        channels[1][index] = signal[index] * 0.65f;
    }
    return channels;
}

std::vector<std::vector<float>> delayedCapture(const std::vector<float>& signal,
                                                double durationSec,
                                                double delaySec,
                                                uint32_t noiseSeed)
{
    const int frames = static_cast<int>(std::llround(durationSec * kSampleRate));
    const int delay = static_cast<int>(std::llround(delaySec * kSampleRate));
    std::mt19937 random(noiseSeed);
    std::uniform_real_distribution<float> noise(-0.0005f, 0.0005f);
    std::vector<std::vector<float>> channels(2, std::vector<float>(static_cast<size_t>(frames)));
    for (int sample = 0; sample < frames; ++sample)
    {
        const int sourceIndex = sample - delay;
        const auto value = sourceIndex >= 0 && sourceIndex < static_cast<int>(signal.size())
            ? signal[static_cast<size_t>(sourceIndex)]
            : 0.0f;
        channels[0][static_cast<size_t>(sample)] = value * 0.25f + 0.12f + noise(random);
        channels[1][static_cast<size_t>(sample)] = value * 0.55f - 0.04f + noise(random);
    }
    return channels;
}
}

int main()
{
    const auto temp = File::getSpecialLocation(File::tempDirectory)
        .getNonexistentChildFile("strukture-playback-correlation-test", {}, false);
    if (! temp.createDirectory())
        return fail("could not create temporary directory") ? 0 : 1;

    const auto sourceSignal = makeSignal(65.0, 0x12345678u);
    const auto source = temp.getChildFile("source.wav");
    const auto captured = temp.getChildFile("captured.wav");
    if (! writeWav(source, stereoSource(sourceSignal))
        || ! writeWav(captured, delayedCapture(sourceSignal, 60.0, 1.5, 42u)))
        return fail("could not write passing WAV fixtures") ? 0 : 1;

    const auto passing = evaluatePlaybackCaptureCorrelation(source, captured);
    if (! passing.verified || passing.bestCorrelation < 0.80
        || passing.uniqueMargin < 0.08 || passing.coverageSec < 55.0
        || std::abs(passing.captureEdgeTrimSec - 1.0) > 1.0e-12
        || std::abs(passing.captureDelaySec - 1.5) > 0.04
        || ! passing.sourceHashStable
        || passing.sourceChannels != 2 || passing.captureChannels != 2)
        return fail("delayed/gain/DC/noise/stereo fixture did not verify: "
                    + passing.status + " r=" + String(passing.bestCorrelation, 4)
                    + " margin=" + String(passing.uniqueMargin, 4)
                    + " delay=" + String(passing.captureDelaySec, 3)) ? 0 : 1;

    const auto silence = temp.getChildFile("silence.wav");
    std::vector<float> zero(static_cast<size_t>(65 * kSampleRate), 0.0f);
    if (! writeWav(silence, { zero }))
        return fail("could not write silence fixture") ? 0 : 1;
    const auto silenceResult = evaluatePlaybackCaptureCorrelation(silence, captured);
    if (silenceResult.verified || silenceResult.status != "source_peak_low")
        return fail("silence must fail the source-peak gate") ? 0 : 1;

    const auto unrelated = temp.getChildFile("unrelated.wav");
    std::vector<float> tone(static_cast<size_t>(60 * kSampleRate));
    for (size_t index = 0; index < tone.size(); ++index)
        tone[index] = static_cast<float>(0.2 * std::sin(2.0 * MathConstants<double>::pi * 311.0
                                                       * static_cast<double>(index) / kSampleRate));
    if (! writeWav(unrelated, { tone }))
        return fail("could not write unrelated fixture") ? 0 : 1;
    if (evaluatePlaybackCaptureCorrelation(source, unrelated).verified)
        return fail("unrelated constant-envelope audio must not verify") ? 0 : 1;

    const auto differentSeed = temp.getChildFile("different-seed.wav");
    if (! writeWav(differentSeed, { makeSignal(60.0, 0x87654321u) }))
        return fail("could not write different-seed fixture") ? 0 : 1;
    const auto differentSeedResult = evaluatePlaybackCaptureCorrelation(source, differentSeed);
    if (differentSeedResult.verified || differentSeedResult.bestCorrelation >= 0.80)
        return fail("different deterministic seed must fail correlation") ? 0 : 1;

    const auto click = temp.getChildFile("click.wav");
    auto clickSamples = zero;
    clickSamples[static_cast<size_t>(10 * kSampleRate)] = 0.9f;
    if (! writeWav(click, { clickSamples }))
        return fail("could not write click fixture") ? 0 : 1;
    const auto clickResult = evaluatePlaybackCaptureCorrelation(click, captured);
    if (clickResult.verified || clickResult.sourceRmsPassed)
        return fail("isolated click must fail the source RMS/dynamics gates") ? 0 : 1;

    const auto shortSource = temp.getChildFile("short-source.wav");
    const auto shortCapture = temp.getChildFile("short-capture.wav");
    const auto shortSignal = makeSignal(30.0, 123u);
    if (! writeWav(shortSource, { shortSignal }) || ! writeWav(shortCapture, { shortSignal }))
        return fail("could not write short fixtures") ? 0 : 1;
    const auto shortResult = evaluatePlaybackCaptureCorrelation(shortSource, shortCapture);
    if (shortResult.verified || shortResult.status != "coverage_short")
        return fail("short source/capture must fail coverage") ? 0 : 1;

    const auto malformed = temp.getChildFile("malformed.wav");
    malformed.replaceWithText("not a wav");
    const auto malformedResult = evaluatePlaybackCaptureCorrelation(malformed, captured);
    if (malformedResult.verified || malformedResult.status != "source_decode_failed")
        return fail("malformed WAV must fail decoding") ? 0 : 1;

    PlaybackCaptureCorrelationHooks mutationHooks;
    mutationHooks.beforeFinalSourceHash = [&] {
        FileOutputStream stream(source);
        stream.setPosition(source.getSize());
        stream.writeByte(0);
        stream.flush();
    };
    const auto mutationResult = evaluatePlaybackCaptureCorrelation(source, captured, {}, mutationHooks);
    if (mutationResult.verified || mutationResult.status != "source_mutated"
        || mutationResult.sourceHashStable
        || mutationResult.sourceSha256Before == mutationResult.sourceSha256After)
        return fail("source mutation must fail the before/after hash gate") ? 0 : 1;

    temp.deleteRecursively();
    std::cout << "PASS playback/capture correlation"
              << " r=" << passing.bestCorrelation
              << " margin=" << passing.uniqueMargin
              << " coverageSec=" << passing.coverageSec
              << " delaySec=" << passing.captureDelaySec
              << " edgeTrimSec=" << passing.captureEdgeTrimSec
              << "\n";
    return 0;
}
