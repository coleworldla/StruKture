#include "../src/analysis/PulseNetEventMetrics.h"

#include <cmath>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

namespace
{
using strukture::pulsenet::EventCandidate;
using strukture::pulsenet::EventReference;
using strukture::pulsenet::MidiTickReference;
using strukture::pulsenet::TimedScore;

bool close(double actual, double expected, double tolerance = 1.0e-12)
{
    return std::abs(actual - expected) <= tolerance;
}

bool fail(const std::string& message)
{
    std::cerr << "FAIL: " << message << '\n';
    return false;
}

template <typename Function>
bool throwsInvalidArgument(Function&& function)
{
    try
    {
        function();
    }
    catch (const std::invalid_argument&)
    {
        return true;
    }
    return false;
}

template <typename Function>
bool throwsLengthError(Function&& function)
{
    try
    {
        function();
    }
    catch (const std::length_error&)
    {
        return true;
    }
    return false;
}

bool testPlateausAndBoundaries()
{
    const std::vector<TimedScore> frames {
        { "render-a", 0.0, 0.0, 0.8 },
        { "render-a", 10.0, 10.0, 0.8 },
        { "render-a", 20.0, 20.0, 0.1 },
        { "render-a", 30.0, 30.0, 0.2 },
        { "render-a", 40.0, 40.0, 0.1 },
        { "render-a", 50.0, 50.0, 0.9 },
    };
    const auto candidates = strukture::pulsenet::extractStrictPlateauPeaks(frames);
    if (candidates.size() != 3)
        return fail("plateau extraction did not return the start, interior, and end peaks");
    if (! close(candidates[0].eventTimeMs, 0.0)
        || ! close(candidates[0].availabilityTimeMs, 20.0)
        || ! close(candidates[0].score, 0.8))
        return fail("plateau peak did not use earliest event time and following-frame availability");
    if (! close(candidates[1].eventTimeMs, 30.0)
        || ! close(candidates[1].availabilityTimeMs, 40.0))
        return fail("single-frame interior peak timing is wrong");
    if (! close(candidates[2].eventTimeMs, 50.0)
        || ! close(candidates[2].availabilityTimeMs, 50.0))
        return fail("end-boundary peak did not flush at the final frame availability");

    const auto flat = strukture::pulsenet::extractStrictPlateauPeaks({
        { "only", 0.0, 5.0, 0.3 },
        { "only", 5.0, 10.0, 0.3 },
    });
    if (flat.size() != 1 || ! close(flat[0].eventTimeMs, 0.0) || ! close(flat[0].availabilityTimeMs, 10.0))
        return fail("an all-render plateau was not emitted as one deterministic boundary peak");
    return true;
}

bool testCausalThresholdCrossingTimingAndHysteresis()
{
    const std::vector<TimedScore> frames {
        { "render", 0.0, 2.0, 0.79 },
        { "render", 10.0, 13.0, 0.80 },
        { "render", 20.0, 24.0, 0.95 },
        { "render", 30.0, 35.0, 0.50 },
        { "render", 40.0, 46.0, 0.40 },
        { "render", 50.0, 57.0, 0.399 },
        { "render", 60.0, 68.0, 0.79 },
        { "render", 70.0, 79.0, 0.80 },
    };
    const auto candidates = strukture::pulsenet::extractCausalThresholdCrossings(
        frames, 0.80, 0.40);
    if (candidates.size() != 2)
        return fail("causal extraction did not emit once per armed activation crossing");
    if (candidates[0].renderId != "render"
        || ! close(candidates[0].eventTimeMs, 10.0)
        || ! close(candidates[0].availabilityTimeMs, 13.0)
        || ! close(candidates[0].score, 0.80)
        || candidates[0].stableIndex != 1)
        return fail("activation-boundary crossing did not use the current frame and input index");
    if (! close(candidates[1].eventTimeMs, 70.0)
        || ! close(candidates[1].availabilityTimeMs, 79.0)
        || candidates[1].stableIndex != 7)
        return fail("hysteresis did not rearm only after a score strictly below release");
    return true;
}

bool testCausalThresholdCrossingRenderIsolationAndStability()
{
    const std::vector<TimedScore> frames {
        { "render-b", 0.0, 1.0, 0.70 },
        { "render-a", 0.0, 2.0, 0.20 },
        { "render-b", 10.0, 12.0, 0.29 },
        { "render-a", 10.0, 13.0, 0.70 },
        { "render-b", 20.0, 24.0, 0.70 },
        { "render-a", 20.0, 25.0, 0.90 },
    };
    const auto candidates = strukture::pulsenet::extractCausalThresholdCrossings(
        frames, 0.70, 0.30);
    if (candidates.size() != 3)
        return fail("interleaved renders did not keep independent activation state");
    if (candidates[0].renderId != "render-b" || candidates[0].stableIndex != 0
        || candidates[1].renderId != "render-a" || candidates[1].stableIndex != 3
        || candidates[2].renderId != "render-b" || candidates[2].stableIndex != 4)
        return fail("causal candidates did not preserve deterministic input order");
    return true;
}

bool testCausalThresholdCrossingThresholdExtrema()
{
    const auto oneThreshold = strukture::pulsenet::extractCausalThresholdCrossings({
        { "render", 0.0, 0.0, 1.0 },
        { "render", 10.0, 10.0, 1.0 },
        { "render", 20.0, 20.0, 0.999 },
        { "render", 30.0, 30.0, 1.0 },
    }, 1.0, 1.0);
    if (oneThreshold.size() != 2
        || oneThreshold[0].stableIndex != 0
        || oneThreshold[1].stableIndex != 3)
        return fail("equal activation/release thresholds mishandled inclusive activation or strict release");

    const auto zeroThreshold = strukture::pulsenet::extractCausalThresholdCrossings({
        { "render", 0.0, 0.0, 0.0 },
        { "render", 10.0, 10.0, 1.0 },
    }, 0.0, 0.0);
    if (zeroThreshold.size() != 1 || zeroThreshold[0].stableIndex != 0)
        return fail("zero release threshold should latch for the remainder of the render");

    if (! strukture::pulsenet::extractCausalThresholdCrossings({}, 0.5, 0.25).empty())
        return fail("empty causal score input did not produce an empty result");
    return true;
}

bool testCausalThresholdCrossingRejectsInvalidInputs()
{
    const auto infinity = std::numeric_limits<double>::infinity();
    const auto nan = std::numeric_limits<double>::quiet_NaN();
    if (! throwsInvalidArgument([nan] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                {}, nan, 0.0));
        })
        || ! throwsInvalidArgument([infinity] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                {}, 0.5, infinity));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                {}, -0.01, 0.0));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                {}, 1.01, 0.0));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                {}, 0.5, 0.51));
        }))
        return fail("causal extraction accepted a non-finite, out-of-range, or inverted threshold");

    if (! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                { { "", 0.0, 0.0, 0.5 } }, 0.5, 0.25));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                { { "render", 1.0, 0.0, 0.5 } }, 0.5, 0.25));
        })
        || ! throwsInvalidArgument([nan] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings(
                { { "render", 0.0, 0.0, nan } }, 0.5, 0.25));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings({
                { "render", 1.0, 1.0, 0.5 },
                { "render", 1.0, 2.0, 0.4 },
            }, 0.5, 0.25));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractCausalThresholdCrossings({
                { "render", 1.0, 2.0, 0.5 },
                { "render", 2.0, 1.0, 0.4 },
            }, 0.5, 0.25));
        }))
        return fail("causal extraction accepted an invalid identity, time, score, or render ordering");
    return true;
}

bool testCollapsedMidiTicks()
{
    const std::vector<MidiTickReference> noteOns {
        { "render", 480, 500.0 },
        { "render", 0, 0.0 },
        { "render", 480, 500.0 },
        { "other", 480, 500.0 },
    };
    const auto references = strukture::pulsenet::collapseMidiTicks(noteOns);
    if (references.size() != 3)
        return fail("simultaneous MIDI note-ons were not collapsed by render and tick");
    if (references[0].renderId != "other"
        || references[1].renderId != "render"
        || ! close(references[1].eventTimeMs, 0.0)
        || ! close(references[2].eventTimeMs, 500.0))
        return fail("collapsed MIDI references are not deterministically ordered");

    try
    {
        static_cast<void>(strukture::pulsenet::collapseMidiTicks({
            { "render", 1, 10.0 },
            { "render", 1, 11.0 },
        }));
        return fail("one MIDI tick with inconsistent times was accepted");
    }
    catch (const std::invalid_argument&)
    {
    }
    return true;
}

bool testCausalityAndToleranceBoundaries()
{
    const std::vector<EventCandidate> candidates {
        { "zero", 90.0, 100.0, 1.0, 0 },
        { "exact", 140.0, 150.0, 1.0, 1 },
        { "outside", 140.0, 150.0001, 1.0, 2 },
        { "early", 80.0, 90.0, 1.0, 3 },
        { "wrong-render", 90.0, 100.0, 1.0, 4 },
    };
    const std::vector<EventReference> references {
        { "zero", 100.0, 0 },
        { "exact", 100.0, 1 },
        { "outside", 100.0, 2 },
        { "early", 100.0, 3 },
        { "different-render", 100.0, 4 },
    };
    const auto point = strukture::pulsenet::evaluateAtThreshold(candidates, references, 50.0, 1.0);
    if (point.metrics.truePositives != 2
        || point.metrics.falsePositives != 3
        || point.metrics.falseNegatives != 3)
        return fail("causal render-local matching or inclusive tolerance boundaries drifted");
    if (! close(point.latency.minimumMs, 0.0) || ! close(point.latency.maximumMs, 50.0))
        return fail("causal match latencies were not measured from availability time");
    return true;
}

bool testEqualScoreBatchMatching()
{
    // If the first candidate greedily takes the 50 ms reference, the second
    // candidate cannot match. Batch optimization must instead make both.
    const std::vector<EventCandidate> candidates {
        { "render", 40.0, 50.0, 0.5, 0 },
        { "render", 50.0, 60.0, 0.5, 1 },
    };
    const std::vector<EventReference> references {
        { "render", 0.0, 0 },
        { "render", 50.0, 1 },
    };
    const auto maximum = strukture::pulsenet::evaluateAtThreshold(candidates, references, 50.0, 0.5);
    if (maximum.metrics.truePositives != 2 || ! close(maximum.latency.maximumMs, 50.0))
        return fail("equal-score batch did not maximize cardinality");

    const auto minimumLatency = strukture::pulsenet::evaluateAtThreshold(
        { { "render", 40.0, 50.0, 0.5, 0 } },
        { { "render", 0.0, 0 }, { "render", 50.0, 1 } },
        50.0,
        0.5);
    if (minimumLatency.metrics.truePositives != 1
        || ! close(minimumLatency.latency.minimumMs, 0.0))
        return fail("equal-score assignment did not minimize latency after cardinality");
    return true;
}

bool testFixedThresholdMatchingIgnoresScoreOrder()
{
    // Ranking the 0.9 candidate first lets it take the 50 ms reference and
    // strands the 0.8 candidate. A fixed threshold must treat both selected
    // candidates as one set and recover the maximum-cardinality assignment.
    const std::vector<EventCandidate> candidates {
        { "render", 40.0, 50.0, 0.9, 0 },
        { "render", 50.0, 60.0, 0.8, 1 },
    };
    const std::vector<EventReference> references {
        { "render", 0.0, 0 },
        { "render", 50.0, 1 },
    };
    const auto point = strukture::pulsenet::evaluateAtThreshold(
        candidates, references, 50.0, 0.8);
    if (point.metrics.truePositives != 2
        || point.metrics.falsePositives != 0
        || point.metrics.falseNegatives != 0
        || ! close(point.latency.minimumMs, 10.0)
        || ! close(point.latency.maximumMs, 50.0))
        return fail("fixed-threshold matching still depends on confidence order");
    return true;
}

bool testAveragePrecisionBestF1AndFixedThreshold()
{
    const std::vector<EventCandidate> candidates {
        { "a", 5.0, 10.0, 0.9, 0 },
        { "noise", 25.0, 30.0, 0.8, 1 },
        { "b", 45.0, 50.0, 0.7, 2 },
    };
    const std::vector<EventReference> references {
        { "a", 10.0, 0 },
        { "b", 50.0, 1 },
    };
    const auto evaluation = strukture::pulsenet::evaluateRanked(candidates, references, { 0.0 });
    if (evaluation.tolerances.size() != 1)
        return fail("ranked evaluation did not return the requested tolerance");
    const auto& metrics = evaluation.tolerances.front();
    if (metrics.precisionRecallCurve.size() != 3)
        return fail("PR curve did not emit one point per unique score");
    if (! close(metrics.averagePrecision, 5.0 / 6.0))
        return fail("non-interpolated average precision math is wrong");
    if (! metrics.descriptiveBestF1.available
        || ! close(metrics.descriptiveBestF1.threshold, 0.7)
        || ! close(metrics.descriptiveBestF1.metrics.f1, 0.8))
        return fail("descriptive best-F1 operating point is wrong");

    const auto fixed = strukture::pulsenet::evaluateAtThreshold(candidates, references, 0.0, 0.8);
    if (fixed.metrics.truePositives != 1
        || fixed.metrics.falsePositives != 1
        || fixed.metrics.falseNegatives != 1
        || ! close(fixed.metrics.precision, 0.5)
        || ! close(fixed.metrics.recall, 0.5))
        return fail("fixed operating-point diagnostics selected the wrong predictions");
    return true;
}

bool testLatencyPercentiles()
{
    std::vector<EventCandidate> candidates;
    std::vector<EventReference> references;
    for (std::size_t index = 0; index < 5; ++index)
    {
        const auto render = std::string("render-") + std::to_string(index);
        references.push_back({ render, 100.0, index });
        candidates.push_back({ render,
                               100.0 + static_cast<double>(index) * 10.0,
                               100.0 + static_cast<double>(index) * 10.0,
                               1.0,
                               index });
    }
    const auto point = strukture::pulsenet::evaluateAtThreshold(candidates, references, 50.0, 1.0);
    if (point.latency.count != 5
        || ! close(point.latency.minimumMs, 0.0)
        || ! close(point.latency.p50Ms, 20.0)
        || ! close(point.latency.p90Ms, 36.0)
        || ! close(point.latency.p95Ms, 38.0)
        || ! close(point.latency.maximumMs, 40.0))
        return fail("latency percentile interpolation is wrong");
    return true;
}

bool testZeroCases()
{
    const auto defaults = strukture::pulsenet::evaluateRanked({}, {});
    if (defaults.tolerances.size() != 3
        || ! close(defaults.tolerances[0].toleranceMs, 50.0)
        || ! close(defaults.tolerances[1].toleranceMs, 100.0)
        || ! close(defaults.tolerances[2].toleranceMs, 150.0))
        return fail("default evaluation tolerances drifted from 50/100/150 ms");

    const auto empty = strukture::pulsenet::evaluateRanked({}, {}, { 50.0 });
    const auto& emptyMetrics = empty.tolerances.front();
    if (! emptyMetrics.precisionRecallCurve.empty()
        || emptyMetrics.descriptiveBestF1.available
        || emptyMetrics.averagePrecision != 0.0
        || emptyMetrics.microMetrics.f1 != 0.0
        || emptyMetrics.latency.count != 0)
        return fail("empty evaluation did not remain finite and zero-valued");

    const auto onlyPrediction = strukture::pulsenet::evaluateRanked(
        { { "render", 0.0, 0.0, 0.5, 0 } }, {}, { 50.0 });
    if (onlyPrediction.tolerances.front().microMetrics.falsePositives != 1)
        return fail("prediction-only evaluation did not count a false positive");

    const auto onlyReference = strukture::pulsenet::evaluateRanked(
        {}, { { "render", 0.0, 0 } }, { 50.0 });
    if (onlyReference.tolerances.front().microMetrics.falseNegatives != 1)
        return fail("reference-only evaluation did not count a false negative");
    return true;
}

bool testInvalidInputsFailClosed()
{
    const auto infinity = std::numeric_limits<double>::infinity();
    const auto nan = std::numeric_limits<double>::quiet_NaN();

    if (! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks(
                { { "", 0.0, 0.0, 0.5 } }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks(
                { { "render", -1.0, 0.0, 0.5 } }));
        })
        || ! throwsInvalidArgument([infinity] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks(
                { { "render", 0.0, infinity, 0.5 } }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks(
                { { "render", 10.0, 9.0, 0.5 } }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks(
                { { "render", 0.0, 0.0, 1.01 } }));
        })
        || ! throwsInvalidArgument([nan] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks(
                { { "render", 0.0, 0.0, nan } }));
        }))
        return fail("raw score validation accepted an empty identity, invalid time, or non-probability");

    if (! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks({
                { "render", 10.0, 10.0, 0.5 },
                { "render", 5.0, 11.0, 0.4 },
            }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::extractStrictPlateauPeaks({
                { "render", 5.0, 10.0, 0.5 },
                { "render", 6.0, 9.0, 0.4 },
            }));
        }))
        return fail("nonmonotonic per-render score times were accepted");

    if (! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::evaluateRanked(
                { { "", 0.0, 0.0, 0.5, 0 } }, {}, { 50.0 }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::evaluateRanked(
                { { "render", 0.0, 0.0, -0.01, 0 } }, {}, { 50.0 }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::evaluateRanked(
                { { "render", 5.0, 4.0, 0.5, 0 } }, {}, { 50.0 }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::evaluateRanked(
                {}, { { "render", -1.0, 0 } }, { 50.0 }));
        })
        || ! throwsInvalidArgument([] {
            static_cast<void>(strukture::pulsenet::evaluateRanked({}, {}, { -1.0 }));
        })
        || ! throwsInvalidArgument([infinity] {
            static_cast<void>(strukture::pulsenet::evaluateRanked({}, {}, { infinity }));
        })
        || ! throwsInvalidArgument([nan] {
            static_cast<void>(strukture::pulsenet::evaluateAtThreshold({}, {}, 50.0, nan));
        }))
        return fail("metric evaluation accepted an invalid candidate, reference, tolerance, or threshold");
    return true;
}

bool testMatchingWorkBound()
{
    constexpr std::size_t oversizedSide = 8193;
    std::vector<EventCandidate> candidates;
    std::vector<EventReference> references;
    candidates.reserve(oversizedSide);
    references.reserve(oversizedSide);
    for (std::size_t index = 0; index < oversizedSide; ++index)
    {
        candidates.push_back({ "render", 0.0, 0.0, 0.5, index });
        references.push_back({ "render", 0.0, index });
    }
    if (! throwsLengthError([&] {
            static_cast<void>(strukture::pulsenet::evaluateAtThreshold(
                candidates, references, 0.0, 0.5));
        }))
        return fail("oversized equal-score matching work did not fail before allocation");
    return true;
}
} // namespace

int main()
{
    if (! testPlateausAndBoundaries()
        || ! testCausalThresholdCrossingTimingAndHysteresis()
        || ! testCausalThresholdCrossingRenderIsolationAndStability()
        || ! testCausalThresholdCrossingThresholdExtrema()
        || ! testCausalThresholdCrossingRejectsInvalidInputs()
        || ! testCollapsedMidiTicks()
        || ! testCausalityAndToleranceBoundaries()
        || ! testEqualScoreBatchMatching()
        || ! testFixedThresholdMatchingIgnoresScoreOrder()
        || ! testAveragePrecisionBestF1AndFixedThreshold()
        || ! testLatencyPercentiles()
        || ! testZeroCases()
        || ! testInvalidInputsFailClosed()
        || ! testMatchingWorkBound())
        return 1;

    std::cout << "PulseNet event metrics tests passed\n";
    return 0;
}
