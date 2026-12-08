#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace strukture::pulsenet
{

// eventTimeMs is the time represented by a raw model score. availabilityTimeMs
// is when that score is available to a causal consumer; it must not precede
// eventTimeMs. Scores are finite probabilities in [0,1], and times for each
// render must arrive in monotonic order. Input order is the final tie-break.
struct TimedScore
{
    std::string renderId;
    double eventTimeMs = 0.0;
    double availabilityTimeMs = 0.0;
    double score = 0.0;
};

struct EventCandidate
{
    std::string renderId;
    double eventTimeMs = 0.0;
    double availabilityTimeMs = 0.0;
    double score = 0.0;
    std::size_t stableIndex = 0;
};

struct EventReference
{
    std::string renderId;
    double eventTimeMs = 0.0;
    std::size_t stableIndex = 0;
};

struct MidiTickReference
{
    std::string renderId;
    std::uint64_t tick = 0;
    double eventTimeMs = 0.0;
};

// Returns one candidate for every strict plateau peak. The event time is the
// plateau's earliest frame, so long plateaus do not shift the event. An
// interior peak becomes available with the first
// following frame that proves the plateau ended; an end-boundary peak becomes
// available when the final frame is flushed.
std::vector<EventCandidate> extractStrictPlateauPeaks(
    const std::vector<TimedScore>& scores);

// Reproduces the causal event decision used by a thresholded realtime
// consumer. Each render starts inactive and emits on the first score at or
// above activationThreshold. It remains active until a later score is
// strictly below releaseThreshold, then may emit again. The emitted event and
// availability times both come from the crossing frame; no future frame is
// consulted. Thresholds must satisfy
// 0 <= releaseThreshold <= activationThreshold <= 1.
std::vector<EventCandidate> extractCausalThresholdCrossings(
    const std::vector<TimedScore>& scores,
    double activationThreshold,
    double releaseThreshold);

// E-GMD can contain several positive note-ons at one MIDI tick. This helper
// makes that tick exactly one reference event and rejects inconsistent times.
std::vector<EventReference> collapseMidiTicks(
    const std::vector<MidiTickReference>& midiEvents);

struct MetricCounts
{
    std::size_t truePositives = 0;
    std::size_t falsePositives = 0;
    std::size_t falseNegatives = 0;
    double precision = 0.0;
    double recall = 0.0;
    double f1 = 0.0;
};

struct LatencyPercentiles
{
    std::size_t count = 0;
    double minimumMs = 0.0;
    double p50Ms = 0.0;
    double p90Ms = 0.0;
    double p95Ms = 0.0;
    double maximumMs = 0.0;
};

struct PrecisionRecallPoint
{
    double threshold = 0.0;
    MetricCounts metrics;
};

struct OperatingPointMetrics
{
    double threshold = 0.0;
    double toleranceMs = 0.0;
    MetricCounts metrics;
    LatencyPercentiles latency;
};

struct BestF1
{
    bool available = false;
    double threshold = 0.0;
    MetricCounts metrics;
};

struct ToleranceMetrics
{
    double toleranceMs = 0.0;
    std::vector<PrecisionRecallPoint> precisionRecallCurve;
    double averagePrecision = 0.0;
    MetricCounts microMetrics;
    LatencyPercentiles latency;
    BestF1 descriptiveBestF1;
};

struct EventEvaluation
{
    std::size_t candidateCount = 0;
    std::size_t referenceCount = 0;
    std::vector<ToleranceMetrics> tolerances;
};

// Matching is render-local and causal: a candidate can match a reference iff
// 0 <= candidate availability - reference event time <= tolerance. At a fixed
// operating threshold, every selected prediction is solved together for
// maximum cardinality, then minimum total latency, with input order as a stable
// final tie-break. Ranked evaluation instead solves one equal-score batch at a
// time so its precision/recall curve remains score ordered.
// Invalid values throw std::invalid_argument. A render batch that exceeds the
// fixed matching-work bound throws std::length_error before its dynamic-
// programming matrix is allocated.
OperatingPointMetrics evaluateAtThreshold(
    const std::vector<EventCandidate>& candidates,
    const std::vector<EventReference>& references,
    double toleranceMs,
    double threshold);

EventEvaluation evaluateRanked(
    const std::vector<EventCandidate>& candidates,
    const std::vector<EventReference>& references,
    const std::vector<double>& tolerancesMs = { 50.0, 100.0, 150.0 });

} // namespace strukture::pulsenet
