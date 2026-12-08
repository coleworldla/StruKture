#include "PulseNetEventMetrics.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <stdexcept>
#include <tuple>
#include <utility>

namespace strukture::pulsenet
{
namespace
{
// Equal-score assignment stores one action byte per candidate/reference cell.
// This comfortably covers the frozen E-GMD smoke renders while failing before
// an accidental or hostile input can request unbounded work or memory.
constexpr std::size_t kMaximumMatchingCells = 64 * 1024 * 1024;

void requireFinite(double value, const char* name)
{
    if (! std::isfinite(value))
        throw std::invalid_argument(std::string(name) + " must be finite");
}

void validateTimedScores(const std::vector<TimedScore>& scores)
{
    std::map<std::string, std::pair<double, double>> lastTimesByRender;
    for (const auto& score : scores)
    {
        if (score.renderId.empty())
            throw std::invalid_argument("score renderId must not be empty");
        requireFinite(score.eventTimeMs, "score eventTimeMs");
        requireFinite(score.availabilityTimeMs, "score availabilityTimeMs");
        requireFinite(score.score, "score");
        if (score.eventTimeMs < 0.0)
            throw std::invalid_argument("score eventTimeMs must not be negative");
        if (score.availabilityTimeMs < score.eventTimeMs)
            throw std::invalid_argument("score availabilityTimeMs precedes eventTimeMs");
        if (score.score < 0.0 || score.score > 1.0)
            throw std::invalid_argument("score must be in [0,1]");

        const auto last = lastTimesByRender.find(score.renderId);
        if (last == lastTimesByRender.end())
        {
            lastTimesByRender.emplace(score.renderId,
                                      std::make_pair(score.eventTimeMs,
                                                     score.availabilityTimeMs));
            continue;
        }
        if (score.eventTimeMs <= last->second.first)
            throw std::invalid_argument("score event times must be strictly increasing per render");
        if (score.availabilityTimeMs < last->second.second)
            throw std::invalid_argument("score availability times must be nondecreasing per render");
        last->second = { score.eventTimeMs, score.availabilityTimeMs };
    }
}

void validateCandidate(const EventCandidate& candidate)
{
    if (candidate.renderId.empty())
        throw std::invalid_argument("candidate renderId must not be empty");
    requireFinite(candidate.eventTimeMs, "candidate eventTimeMs");
    requireFinite(candidate.availabilityTimeMs, "candidate availabilityTimeMs");
    requireFinite(candidate.score, "candidate score");
    if (candidate.eventTimeMs < 0.0)
        throw std::invalid_argument("candidate eventTimeMs must not be negative");
    if (candidate.availabilityTimeMs < candidate.eventTimeMs)
        throw std::invalid_argument("candidate availabilityTimeMs precedes eventTimeMs");
    if (candidate.score < 0.0 || candidate.score > 1.0)
        throw std::invalid_argument("candidate score must be in [0,1]");
}

void validateReference(const EventReference& reference)
{
    if (reference.renderId.empty())
        throw std::invalid_argument("reference renderId must not be empty");
    requireFinite(reference.eventTimeMs, "reference eventTimeMs");
    if (reference.eventTimeMs < 0.0)
        throw std::invalid_argument("reference eventTimeMs must not be negative");
}

MetricCounts makeMetricCounts(std::size_t truePositives,
                              std::size_t predictionCount,
                              std::size_t referenceCount)
{
    MetricCounts result;
    result.truePositives = truePositives;
    result.falsePositives = predictionCount - truePositives;
    result.falseNegatives = referenceCount - truePositives;
    if (predictionCount != 0)
        result.precision = static_cast<double>(truePositives) / static_cast<double>(predictionCount);
    if (referenceCount != 0)
        result.recall = static_cast<double>(truePositives) / static_cast<double>(referenceCount);
    const auto denominator = result.precision + result.recall;
    if (denominator != 0.0)
        result.f1 = 2.0 * result.precision * result.recall / denominator;
    return result;
}

double percentile(const std::vector<double>& sorted, double fraction)
{
    if (sorted.empty())
        return 0.0;
    if (sorted.size() == 1)
        return sorted.front();

    const auto position = fraction * static_cast<double>(sorted.size() - 1);
    const auto lower = static_cast<std::size_t>(std::floor(position));
    const auto upper = static_cast<std::size_t>(std::ceil(position));
    const auto weight = position - static_cast<double>(lower);
    return sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
}

LatencyPercentiles summarizeLatencies(std::vector<double> latencies)
{
    LatencyPercentiles result;
    result.count = latencies.size();
    if (latencies.empty())
        return result;

    std::sort(latencies.begin(), latencies.end());
    result.minimumMs = latencies.front();
    result.p50Ms = percentile(latencies, 0.50);
    result.p90Ms = percentile(latencies, 0.90);
    result.p95Ms = percentile(latencies, 0.95);
    result.maximumMs = latencies.back();
    return result;
}

struct Objective
{
    std::size_t matches = 0;
    long double totalLatency = 0.0L;
};

bool betterObjective(const Objective& lhs, const Objective& rhs)
{
    if (lhs.matches != rhs.matches)
        return lhs.matches > rhs.matches;
    return lhs.totalLatency < rhs.totalLatency;
}

bool equalObjective(const Objective& lhs, const Objective& rhs)
{
    return lhs.matches == rhs.matches
        && lhs.totalLatency == rhs.totalLatency;
}

enum class MatchAction : unsigned char
{
    skipCandidate,
    skipReference,
    match
};

struct BatchMatch
{
    std::vector<std::size_t> referenceIndices;
    std::vector<double> latencies;
};

BatchMatch matchOneRender(const std::vector<std::size_t>& candidateIndices,
                          const std::vector<std::size_t>& referenceIndices,
                          const std::vector<EventCandidate>& candidates,
                          const std::vector<EventReference>& references,
                          double toleranceMs)
{
    BatchMatch result;
    if (candidateIndices.empty() || referenceIndices.empty())
        return result;

    auto candidateOrder = candidateIndices;
    auto referenceOrder = referenceIndices;
    std::stable_sort(candidateOrder.begin(), candidateOrder.end(), [&](auto lhs, auto rhs) {
        const auto& a = candidates[lhs];
        const auto& b = candidates[rhs];
        return std::tie(a.availabilityTimeMs, a.eventTimeMs, a.stableIndex, lhs)
             < std::tie(b.availabilityTimeMs, b.eventTimeMs, b.stableIndex, rhs);
    });
    std::stable_sort(referenceOrder.begin(), referenceOrder.end(), [&](auto lhs, auto rhs) {
        const auto& a = references[lhs];
        const auto& b = references[rhs];
        return std::tie(a.eventTimeMs, a.stableIndex, lhs)
             < std::tie(b.eventTimeMs, b.stableIndex, rhs);
    });

    const auto candidateCount = candidateOrder.size();
    const auto referenceCount = referenceOrder.size();
    if (candidateCount > std::numeric_limits<std::size_t>::max() / referenceCount)
        throw std::length_error("equal-score matching matrix is too large");
    const auto matchingCells = candidateCount * referenceCount;
    if (matchingCells > kMaximumMatchingCells)
        throw std::length_error("equal-score matching work exceeds the fixed bound");

    std::vector<MatchAction> actions(matchingCells);
    std::vector<Objective> next(referenceCount + 1);
    std::vector<Objective> current(referenceCount + 1);

    for (std::size_t reverseI = 0; reverseI < candidateCount; ++reverseI)
    {
        const auto i = candidateCount - reverseI - 1;
        current[referenceCount] = next[referenceCount];
        for (std::size_t reverseJ = 0; reverseJ < referenceCount; ++reverseJ)
        {
            const auto j = referenceCount - reverseJ - 1;
            auto best = next[j];
            auto action = MatchAction::skipCandidate;

            // On an exact objective tie, prefer discarding the earlier
            // reference over the earlier candidate. Matching has the highest
            // priority. This makes the final assignment stable without
            // changing maximum cardinality or minimum total latency.
            if (betterObjective(current[j + 1], best)
                || equalObjective(current[j + 1], best))
            {
                best = current[j + 1];
                action = MatchAction::skipReference;
            }

            const auto latency = candidates[candidateOrder[i]].availabilityTimeMs
                               - references[referenceOrder[j]].eventTimeMs;
            if (latency >= 0.0 && latency <= toleranceMs)
            {
                auto matched = next[j + 1];
                ++matched.matches;
                matched.totalLatency += static_cast<long double>(latency);
                if (betterObjective(matched, best) || equalObjective(matched, best))
                {
                    best = matched;
                    action = MatchAction::match;
                }
            }

            current[j] = best;
            actions[i * referenceCount + j] = action;
        }
        std::swap(current, next);
    }

    std::size_t i = 0;
    std::size_t j = 0;
    while (i < candidateCount && j < referenceCount)
    {
        const auto action = actions[i * referenceCount + j];
        if (action == MatchAction::skipCandidate)
        {
            ++i;
        }
        else if (action == MatchAction::skipReference)
        {
            ++j;
        }
        else
        {
            const auto referenceIndex = referenceOrder[j];
            result.referenceIndices.push_back(referenceIndex);
            result.latencies.push_back(candidates[candidateOrder[i]].availabilityTimeMs
                                       - references[referenceIndex].eventTimeMs);
            ++i;
            ++j;
        }
    }
    return result;
}

BatchMatch matchBatch(const std::vector<std::size_t>& candidateIndices,
                      const std::vector<EventCandidate>& candidates,
                      const std::vector<EventReference>& references,
                      const std::vector<bool>& referenceAlreadyMatched,
                      double toleranceMs)
{
    std::map<std::string, std::vector<std::size_t>> candidatesByRender;
    std::map<std::string, std::vector<std::size_t>> referencesByRender;
    for (const auto index : candidateIndices)
        candidatesByRender[candidates[index].renderId].push_back(index);
    for (std::size_t index = 0; index < references.size(); ++index)
    {
        if (! referenceAlreadyMatched[index])
            referencesByRender[references[index].renderId].push_back(index);
    }

    BatchMatch result;
    for (const auto& entry : candidatesByRender)
    {
        const auto found = referencesByRender.find(entry.first);
        if (found == referencesByRender.end())
            continue;
        auto renderResult = matchOneRender(entry.second,
                                           found->second,
                                           candidates,
                                           references,
                                           toleranceMs);
        result.referenceIndices.insert(result.referenceIndices.end(),
                                       renderResult.referenceIndices.begin(),
                                       renderResult.referenceIndices.end());
        result.latencies.insert(result.latencies.end(),
                                renderResult.latencies.begin(),
                                renderResult.latencies.end());
    }
    return result;
}

struct RankedMatchResult
{
    std::vector<PrecisionRecallPoint> curve;
    std::vector<double> latencies;
};

RankedMatchResult matchRanked(const std::vector<EventCandidate>& candidates,
                             const std::vector<EventReference>& references,
                             double toleranceMs,
                             double minimumScore)
{
    std::vector<std::size_t> order;
    order.reserve(candidates.size());
    for (std::size_t index = 0; index < candidates.size(); ++index)
    {
        if (candidates[index].score >= minimumScore)
            order.push_back(index);
    }
    std::stable_sort(order.begin(), order.end(), [&](auto lhs, auto rhs) {
        if (candidates[lhs].score != candidates[rhs].score)
            return candidates[lhs].score > candidates[rhs].score;
        return lhs < rhs;
    });

    RankedMatchResult result;
    std::vector<bool> referenceMatched(references.size(), false);
    std::size_t processed = 0;
    std::size_t truePositives = 0;
    while (processed < order.size())
    {
        const auto threshold = candidates[order[processed]].score;
        auto end = processed + 1;
        while (end < order.size() && candidates[order[end]].score == threshold)
            ++end;

        std::vector<std::size_t> batch(order.begin() + static_cast<std::ptrdiff_t>(processed),
                                       order.begin() + static_cast<std::ptrdiff_t>(end));
        const auto matched = matchBatch(batch,
                                        candidates,
                                        references,
                                        referenceMatched,
                                        toleranceMs);
        for (const auto referenceIndex : matched.referenceIndices)
        {
            if (referenceMatched[referenceIndex])
                throw std::logic_error("reference matched more than once");
            referenceMatched[referenceIndex] = true;
        }
        truePositives += matched.referenceIndices.size();
        result.latencies.insert(result.latencies.end(), matched.latencies.begin(), matched.latencies.end());
        processed = end;
        result.curve.push_back({ threshold,
                                 makeMetricCounts(truePositives, processed, references.size()) });
    }
    return result;
}

void validateEvaluationInputs(const std::vector<EventCandidate>& candidates,
                              const std::vector<EventReference>& references,
                              double toleranceMs)
{
    requireFinite(toleranceMs, "toleranceMs");
    if (toleranceMs < 0.0)
        throw std::invalid_argument("toleranceMs must not be negative");
    for (const auto& candidate : candidates)
        validateCandidate(candidate);
    for (const auto& reference : references)
        validateReference(reference);
}
} // namespace

std::vector<EventCandidate> extractStrictPlateauPeaks(const std::vector<TimedScore>& scores)
{
    struct IndexedScore
    {
        TimedScore score;
        std::size_t inputIndex = 0;
    };

    validateTimedScores(scores);

    std::map<std::string, std::vector<IndexedScore>> byRender;
    for (std::size_t index = 0; index < scores.size(); ++index)
    {
        const auto& score = scores[index];
        byRender[score.renderId].push_back({ score, index });
    }

    std::vector<EventCandidate> candidates;
    for (auto& entry : byRender)
    {
        auto& renderScores = entry.second;
        std::stable_sort(renderScores.begin(), renderScores.end(), [](const auto& lhs, const auto& rhs) {
            return std::tie(lhs.score.eventTimeMs, lhs.inputIndex)
                 < std::tie(rhs.score.eventTimeMs, rhs.inputIndex);
        });
        for (std::size_t index = 0; index < renderScores.size(); ++index)
        {
            if (index != 0
                && renderScores[index].score.eventTimeMs <= renderScores[index - 1].score.eventTimeMs)
                throw std::invalid_argument("score event times must be strictly increasing per render");
            if (index != 0
                && renderScores[index].score.availabilityTimeMs
                   < renderScores[index - 1].score.availabilityTimeMs)
                throw std::invalid_argument("score availability times must be nondecreasing per render");
        }

        std::size_t start = 0;
        while (start < renderScores.size())
        {
            auto end = start;
            while (end + 1 < renderScores.size()
                   && renderScores[end + 1].score.score == renderScores[start].score.score)
                ++end;

            const auto higherThanLeft = start == 0
                || renderScores[start].score.score > renderScores[start - 1].score.score;
            const auto higherThanRight = end + 1 == renderScores.size()
                || renderScores[end].score.score > renderScores[end + 1].score.score;
            if (higherThanLeft && higherThanRight)
            {
                const auto availability = end + 1 < renderScores.size()
                    ? renderScores[end + 1].score.availabilityTimeMs
                    : renderScores[end].score.availabilityTimeMs;
                candidates.push_back({ entry.first,
                                       renderScores[start].score.eventTimeMs,
                                       availability,
                                       renderScores[start].score.score,
                                       renderScores[start].inputIndex });
            }
            start = end + 1;
        }
    }

    std::stable_sort(candidates.begin(), candidates.end(), [](const auto& lhs, const auto& rhs) {
        return lhs.stableIndex < rhs.stableIndex;
    });
    return candidates;
}

std::vector<EventCandidate> extractCausalThresholdCrossings(
    const std::vector<TimedScore>& scores,
    double activationThreshold,
    double releaseThreshold)
{
    requireFinite(activationThreshold, "activationThreshold");
    requireFinite(releaseThreshold, "releaseThreshold");
    if (releaseThreshold < 0.0
        || releaseThreshold > activationThreshold
        || activationThreshold > 1.0)
    {
        throw std::invalid_argument(
            "thresholds must satisfy 0 <= releaseThreshold <= activationThreshold <= 1");
    }
    validateTimedScores(scores);

    std::map<std::string, bool> activeByRender;
    std::vector<EventCandidate> candidates;
    candidates.reserve(scores.size());
    for (std::size_t index = 0; index < scores.size(); ++index)
    {
        const auto& score = scores[index];
        auto& active = activeByRender[score.renderId];
        if (! active && score.score >= activationThreshold)
        {
            candidates.push_back({ score.renderId,
                                   score.eventTimeMs,
                                   score.availabilityTimeMs,
                                   score.score,
                                   index });
            active = true;
        }
        else if (active && score.score < releaseThreshold)
        {
            active = false;
        }
    }
    return candidates;
}

std::vector<EventReference> collapseMidiTicks(const std::vector<MidiTickReference>& midiEvents)
{
    struct CollapsedTick
    {
        std::string renderId;
        std::uint64_t tick = 0;
        double eventTimeMs = 0.0;
        std::size_t inputIndex = 0;
    };

    std::map<std::pair<std::string, std::uint64_t>, CollapsedTick> collapsed;
    for (std::size_t index = 0; index < midiEvents.size(); ++index)
    {
        const auto& event = midiEvents[index];
        if (event.renderId.empty())
            throw std::invalid_argument("MIDI event renderId must not be empty");
        requireFinite(event.eventTimeMs, "MIDI eventTimeMs");
        if (event.eventTimeMs < 0.0)
            throw std::invalid_argument("MIDI eventTimeMs must not be negative");
        const auto key = std::make_pair(event.renderId, event.tick);
        const auto found = collapsed.find(key);
        if (found == collapsed.end())
        {
            collapsed.emplace(key, CollapsedTick { event.renderId, event.tick, event.eventTimeMs, index });
        }
        else if (found->second.eventTimeMs != event.eventTimeMs)
        {
            throw std::invalid_argument("one MIDI tick has inconsistent event times");
        }
    }

    std::vector<CollapsedTick> ordered;
    ordered.reserve(collapsed.size());
    for (const auto& entry : collapsed)
        ordered.push_back(entry.second);
    std::stable_sort(ordered.begin(), ordered.end(), [](const auto& lhs, const auto& rhs) {
        return std::tie(lhs.renderId, lhs.eventTimeMs, lhs.tick, lhs.inputIndex)
             < std::tie(rhs.renderId, rhs.eventTimeMs, rhs.tick, rhs.inputIndex);
    });

    std::vector<EventReference> result;
    result.reserve(ordered.size());
    for (const auto& event : ordered)
        result.push_back({ event.renderId, event.eventTimeMs, event.inputIndex });
    return result;
}

OperatingPointMetrics evaluateAtThreshold(const std::vector<EventCandidate>& candidates,
                                          const std::vector<EventReference>& references,
                                          double toleranceMs,
                                          double threshold)
{
    validateEvaluationInputs(candidates, references, toleranceMs);
    requireFinite(threshold, "threshold");
    std::vector<std::size_t> selected;
    selected.reserve(candidates.size());
    for (std::size_t index = 0; index < candidates.size(); ++index)
    {
        if (candidates[index].score >= threshold)
            selected.push_back(index);
    }

    // A fixed operating point is a set, not a score-ranked stream. Solve every
    // selected prediction together so its counts are independent of confidence
    // ordering and match the validation evaluator's maximum-cardinality rule.
    const std::vector<bool> referenceMatched(references.size(), false);
    const auto matched = matchBatch(selected,
                                    candidates,
                                    references,
                                    referenceMatched,
                                    toleranceMs);
    const auto truePositives = matched.referenceIndices.size();
    return { threshold,
             toleranceMs,
             makeMetricCounts(truePositives, selected.size(), references.size()),
             summarizeLatencies(matched.latencies) };
}

EventEvaluation evaluateRanked(const std::vector<EventCandidate>& candidates,
                               const std::vector<EventReference>& references,
                               const std::vector<double>& tolerancesMs)
{
    for (const auto& candidate : candidates)
        validateCandidate(candidate);
    for (const auto& reference : references)
        validateReference(reference);
    if (tolerancesMs.empty())
        throw std::invalid_argument("at least one tolerance is required");

    EventEvaluation evaluation;
    evaluation.candidateCount = candidates.size();
    evaluation.referenceCount = references.size();
    evaluation.tolerances.reserve(tolerancesMs.size());
    for (const auto toleranceMs : tolerancesMs)
    {
        requireFinite(toleranceMs, "toleranceMs");
        if (toleranceMs < 0.0)
            throw std::invalid_argument("toleranceMs must not be negative");

        const auto matched = matchRanked(candidates,
                                         references,
                                         toleranceMs,
                                         -std::numeric_limits<double>::infinity());
        ToleranceMetrics metrics;
        metrics.toleranceMs = toleranceMs;
        metrics.precisionRecallCurve = matched.curve;
        metrics.latency = summarizeLatencies(matched.latencies);
        metrics.microMetrics = makeMetricCounts(matched.latencies.size(),
                                                candidates.size(),
                                                references.size());

        double previousRecall = 0.0;
        for (const auto& point : metrics.precisionRecallCurve)
        {
            const auto recallIncrement = point.metrics.recall - previousRecall;
            if (recallIncrement > 0.0)
                metrics.averagePrecision += point.metrics.precision * recallIncrement;
            previousRecall = point.metrics.recall;

            if (! metrics.descriptiveBestF1.available
                || point.metrics.f1 > metrics.descriptiveBestF1.metrics.f1)
            {
                metrics.descriptiveBestF1.available = true;
                metrics.descriptiveBestF1.threshold = point.threshold;
                metrics.descriptiveBestF1.metrics = point.metrics;
            }
        }
        evaluation.tolerances.push_back(std::move(metrics));
    }
    return evaluation;
}

} // namespace strukture::pulsenet
