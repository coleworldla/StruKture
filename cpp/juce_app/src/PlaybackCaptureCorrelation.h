#pragma once

#include <juce_core/juce_core.h>

#include <functional>

namespace strukture::evidence
{
struct PlaybackCaptureCorrelationThresholds
{
    double envelopeWindowSec = 0.020;
    double captureEdgeTrimSec = 1.000;
    double uniqueLagExclusionSec = 0.500;
    double minimumCoverageSec = 55.0;
    double minimumSourcePeak = 0.010;
    double minimumSourceRms = 0.003;
    double minimumSourceEnvelopeDynamicRangeDb = 6.0;
    double minimumCorrelation = 0.80;
    double minimumUniqueMargin = 0.08;
};

struct PlaybackCaptureCorrelationHooks
{
    // Test hook used to prove that a source mutation during evaluation fails closed.
    std::function<void()> beforeFinalSourceHash;
};

struct PlaybackCaptureCorrelationResult
{
    bool verified = false;
    juce::String status = "not_run";
    juce::String error;

    juce::String sourceSha256Before;
    juce::String sourceSha256After;
    juce::String captureSha256;
    bool sourceHashStable = false;

    double sourceSampleRate = 0.0;
    int sourceChannels = 0;
    int sourceBitsPerSample = 0;
    juce::int64 sourceFrames = 0;
    double sourceDurationSec = 0.0;
    double sourcePeak = 0.0;
    double sourceRms = 0.0;
    double sourceEnvelopeP10Db = -120.0;
    double sourceEnvelopeP90Db = -120.0;
    double sourceEnvelopeDynamicRangeDb = 0.0;

    double captureSampleRate = 0.0;
    int captureChannels = 0;
    int captureBitsPerSample = 0;
    juce::int64 captureFrames = 0;
    double captureDurationSec = 0.0;

    double envelopeWindowMs = 20.0;
    double captureEdgeTrimSec = 1.0;
    double minimumCoverageSec = 55.0;
    double uniqueLagExclusionSec = 0.5;
    int matchedWindows = 0;
    int candidateLagCount = 0;
    double coverageSec = 0.0;
    double bestCorrelation = -1.0;
    double secondBestCorrelation = -1.0;
    double uniqueMargin = 0.0;
    double captureDelaySec = 0.0;

    bool sourcePeakPassed = false;
    bool sourceRmsPassed = false;
    bool sourceDynamicRangePassed = false;
    bool coveragePassed = false;
    bool correlationPassed = false;
    bool uniquenessPassed = false;
};

PlaybackCaptureCorrelationResult evaluatePlaybackCaptureCorrelation(
    const juce::File& sourceWav,
    const juce::File& capturedWav,
    const PlaybackCaptureCorrelationThresholds& thresholds = {},
    const PlaybackCaptureCorrelationHooks& hooks = {});
}
