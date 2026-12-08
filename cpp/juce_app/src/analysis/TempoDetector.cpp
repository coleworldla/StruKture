#include "TempoDetector.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <map>
#include <numeric>

namespace strukture::analysis
{
namespace
{
constexpr double kTempoMinBpm = 60.0;
constexpr double kTempoMaxBpm = 200.0;

double clamp01(double v)
{
    return std::max(0.0, std::min(1.0, v));
}

double mean(const std::vector<float>& values)
{
    if (values.empty()) return 0.0;
    double sum = 0.0;
    for (auto v : values) sum += v;
    return sum / static_cast<double>(values.size());
}

double stddev(const std::vector<float>& values, double m)
{
    if (values.empty()) return 0.0;
    double variance = 0.0;
    for (auto v : values)
    {
        const double d = static_cast<double>(v) - m;
        variance += d * d;
    }
    return std::sqrt(variance / static_cast<double>(values.size()));
}

void smooth(std::vector<float>& data, int radius)
{
    if (radius <= 0 || data.empty()) return;
    std::vector<float> src = data;
    for (int i = 0; i < static_cast<int>(data.size()); ++i)
    {
        double sum = 0.0;
        int count = 0;
        for (int r = -radius; r <= radius; ++r)
        {
            const int j = i + r;
            if (j < 0 || j >= static_cast<int>(src.size())) continue;
            sum += src[static_cast<size_t>(j)];
            count++;
        }
        data[static_cast<size_t>(i)] = static_cast<float>(sum / std::max(1, count));
    }
}

std::vector<TempoPeak> detectTempoPeaks(const std::vector<float>& score,
                                        double durationSec,
                                        double minGapSec)
{
    std::vector<TempoPeak> peaks;
    if (score.size() < 8 || durationSec <= 0.0) return peaks;

    const double samplesPerSec = static_cast<double>(score.size()) / std::max(0.001, durationSec);
    const int minStep = std::max(1, static_cast<int>(std::round(minGapSec * samplesPerSec)));
    constexpr int radius = 2;
    const double m = mean(score);
    const double s = stddev(score, m);
    const double threshold = std::max(0.04, m + s * 0.72);
    int lastAccepted = -1000000;

    for (int i = radius; i < static_cast<int>(score.size()) - radius; ++i)
    {
        const double v = score[static_cast<size_t>(i)];
        if (v < threshold) continue;

        bool isPeak = true;
        for (int r = 1; r <= radius; ++r)
        {
            if (score[static_cast<size_t>(i - r)] > v
                || score[static_cast<size_t>(i + r)] > v)
            {
                isPeak = false;
                break;
            }
        }
        if (! isPeak) continue;

        if (i - lastAccepted < minStep)
        {
            if (! peaks.empty() && peaks.back().value < v)
            {
                peaks.back() = { i, (static_cast<double>(i) / std::max(1.0, static_cast<double>(score.size() - 1))) * durationSec, v };
                lastAccepted = i;
            }
            continue;
        }

        peaks.push_back({ i, (static_cast<double>(i) / std::max(1.0, static_cast<double>(score.size() - 1))) * durationSec, v });
        lastAccepted = i;
    }

    return peaks;
}

struct CandidateCombScore
{
    double score = 0.0;
    double phaseSec = 0.0;
    int beatCount = 0;
};

CandidateCombScore scoreTempoCandidate(const std::vector<float>& score,
                                       const std::vector<TempoPeak>& peaks,
                                       double durationSec,
                                       double bpm)
{
    CandidateCombScore result;
    if (score.empty() || peaks.empty() || durationSec <= 0.0 || bpm <= 0.0) return result;

    const double periodSec = 60.0 / bpm;
    if (periodSec <= 0.0) return result;

    auto phasePeaks = peaks;
    std::sort(phasePeaks.begin(), phasePeaks.end(), [](const TempoPeak& a, const TempoPeak& b) {
        return a.value > b.value;
    });
    if (phasePeaks.size() > 16) phasePeaks.resize(16);
    if (phasePeaks.empty()) phasePeaks.push_back({ 0, 0.0, 0.0 });

    const int windowRadius = std::max(1, static_cast<int>(std::round((0.035 / durationSec) * static_cast<double>(score.size()))));
    double bestScore = -1.0;
    double bestPhase = 0.0;
    int bestCount = 0;

    for (const auto& peak : phasePeaks)
    {
        double phase = std::fmod(std::max(0.0, peak.timeSec), periodSec);
        if (phase < 0.0) phase += periodSec;
        while (phase - periodSec >= 0.0) phase -= periodSec;

        double sum = 0.0;
        double hits = 0.0;
        int count = 0;
        for (double t = phase; t <= durationSec + 0.001; t += periodSec)
        {
            if (t < 0.0) continue;
            const double center = clamp01(t / durationSec) * static_cast<double>(score.size() - 1);
            const int centerIndex = std::max(0, std::min(static_cast<int>(score.size() - 1), static_cast<int>(std::round(center))));
            double local = 0.0;
            for (int r = -windowRadius; r <= windowRadius; ++r)
            {
                const int idx = centerIndex + r;
                if (idx < 0 || idx >= static_cast<int>(score.size())) continue;
                local = std::max(local, static_cast<double>(score[static_cast<size_t>(idx)]));
            }
            sum += local;
            if (local >= 0.18) hits += 1.0;
            ++count;
        }

        if (count <= 0) continue;
        const double avg = sum / static_cast<double>(count);
        const double coverage = hits / static_cast<double>(count);
        const double candidateScore = avg * 0.78 + coverage * 0.22;
        if (candidateScore > bestScore)
        {
            bestScore = candidateScore;
            bestPhase = phase;
            bestCount = count;
        }
    }

    result.score = std::max(0.0, bestScore);
    result.phaseSec = bestPhase;
    result.beatCount = bestCount;
    return result;
}

double scoreTempoAutocorrelation(const std::vector<float>& score,
                                 double durationSec,
                                 double startSec,
                                 double endSec,
                                 double bpm)
{
    if (score.size() < 8 || durationSec <= 0.0 || bpm <= 0.0) return 0.0;
    const double periodSec = 60.0 / bpm;
    const double lag = (periodSec / durationSec) * static_cast<double>(score.size() - 1);
    if (lag < 1.0 || lag >= static_cast<double>(score.size() - 1)) return 0.0;

    const int startIndex = std::max(1, static_cast<int>(std::floor(clamp01(startSec / durationSec) * static_cast<double>(score.size() - 1))));
    const int endIndex = std::max(startIndex + 1, std::min(static_cast<int>(score.size() - 1), static_cast<int>(std::ceil(clamp01(endSec / durationSec) * static_cast<double>(score.size() - 1)))));
    double localMean = 0.0;
    int localCount = 0;
    for (int i = startIndex; i <= endIndex; ++i)
    {
        localMean += score[static_cast<size_t>(i)];
        ++localCount;
    }
    localMean /= static_cast<double>(std::max(1, localCount));

    double sum = 0.0;
    double normA = 0.0;
    double normB = 0.0;
    int count = 0;
    for (int i = startIndex + static_cast<int>(std::ceil(lag)); i <= endIndex; i += 1)
    {
        const double j = static_cast<double>(i) - lag;
        if (j < 0.0) continue;
        const int j0 = std::max(0, std::min(static_cast<int>(score.size() - 1), static_cast<int>(std::floor(j))));
        const int j1 = std::max(0, std::min(static_cast<int>(score.size() - 1), j0 + 1));
        const double frac = j - static_cast<double>(j0);
        const double bRaw = static_cast<double>(score[static_cast<size_t>(j0)]) * (1.0 - frac)
            + static_cast<double>(score[static_cast<size_t>(j1)]) * frac;
        const double a = std::max(0.0, static_cast<double>(score[static_cast<size_t>(i)]) - localMean * 0.45);
        const double b = std::max(0.0, bRaw - localMean * 0.45);
        sum += a * b;
        normA += a * a;
        normB += b * b;
        ++count;
    }

    if (count < 4 || normA <= 1e-9 || normB <= 1e-9) return 0.0;
    return clamp01(sum / std::sqrt(normA * normB));
}

std::map<int, double> buildPeakIntervalHistogram(const std::vector<TempoPeak>& peaks,
                                                 double startSec,
                                                 double endSec,
                                                 double baseWeight)
{
    std::map<int, double> histogram;
    std::vector<TempoPeak> localPeaks;
    for (const auto& p : peaks)
    {
        if (p.timeSec >= startSec && p.timeSec <= endSec) localPeaks.push_back(p);
    }
    if (localPeaks.size() < 2) return histogram;

    for (size_t i = 0; i < localPeaks.size(); ++i)
    {
        for (size_t j = i + 1; j < localPeaks.size() && j <= i + 10; ++j)
        {
            const double dt = localPeaks[j].timeSec - localPeaks[i].timeSec;
            if (dt < 0.24) continue;
            if (dt > 4.2) break;
            const double rawBpm = 60.0 / dt;
            const double peakWeight = std::sqrt(std::max(0.0, localPeaks[i].value * localPeaks[j].value))
                / std::sqrt(static_cast<double>(std::max<size_t>(1, j - i)));
            const double variants[] = { rawBpm, rawBpm * 2.0, rawBpm * 0.5 };
            const double variantWeights[] = { 1.0, 0.84, 0.76 };
            for (int v = 0; v < 3; ++v)
            {
                const double bpm = normalizeTempoBpm(variants[v]);
                if (bpm < kTempoMinBpm || bpm > kTempoMaxBpm) continue;
                const int bin = static_cast<int>(std::round(bpm * 2.0));
                histogram[bin] += peakWeight * variantWeights[v] * baseWeight;
            }
        }
    }

    return histogram;
}

std::vector<TempoPeak> findThresholdPeaks(const std::vector<float>& score,
                                          double durationSec,
                                          double threshold,
                                          double muteSec)
{
    std::vector<TempoPeak> peaks;
    if (score.empty() || durationSec <= 0.0) return peaks;
    const double samplesPerSec = static_cast<double>(score.size()) / durationSec;
    const int skip = std::max(1, static_cast<int>(std::round(muteSec * samplesPerSec)));
    for (int i = 0; i < static_cast<int>(score.size()); ++i)
    {
        const double value = score[static_cast<size_t>(i)];
        if (value <= threshold) continue;
        peaks.push_back({ i, (static_cast<double>(i) / std::max(1.0, static_cast<double>(score.size() - 1))) * durationSec, value });
        i += skip - 1;
    }
    return peaks;
}

std::map<int, double> buildDescendingThresholdHistogram(const std::vector<float>& score,
                                                        double durationSec,
                                                        double startSec,
                                                        double endSec)
{
    std::map<int, double> histogram;
    if (score.size() < 8 || durationSec <= 0.0) return histogram;

    double chosenThreshold = 0.2;
    std::vector<TempoPeak> chosenPeaks;
    for (double threshold = 0.95; threshold >= 0.20; threshold -= 0.05)
    {
        auto peaks = findThresholdPeaks(score, durationSec, threshold, 0.25);
        peaks.erase(std::remove_if(peaks.begin(), peaks.end(), [startSec, endSec](const TempoPeak& p) {
            return p.timeSec < startSec || p.timeSec > endSec;
        }), peaks.end());
        if (peaks.size() >= 6)
        {
            chosenThreshold = threshold;
            chosenPeaks = std::move(peaks);
            break;
        }
    }

    if (chosenPeaks.size() < 2) return histogram;
    const double thresholdWeight = 0.72 + chosenThreshold * 0.42;
    return buildPeakIntervalHistogram(chosenPeaks, startSec, endSec, thresholdWeight);
}

double normalizedMapValue(const std::map<int, double>& values, int bin)
{
    if (values.empty()) return 0.0;
    const double maxValue = std::max(1e-9, std::max_element(values.begin(), values.end(),
        [](const auto& a, const auto& b) { return a.second < b.second; })->second);
    const auto it = values.find(bin);
    return it == values.end() ? 0.0 : clamp01(it->second / maxValue);
}

std::vector<TempoCandidate> buildTempoCandidatesForWindow(const std::vector<float>& score,
                                                          const std::vector<float>& lowPeakScore,
                                                          const std::vector<TempoPeak>& peaks,
                                                          double durationSec,
                                                          double startSec,
                                                          double endSec)
{
    std::vector<TempoPeak> localPeaks;
    for (const auto& p : peaks)
    {
        if (p.timeSec >= startSec && p.timeSec <= endSec) localPeaks.push_back(p);
    }
    if (localPeaks.size() < 2) return {};

    auto peakIntervalScores = buildPeakIntervalHistogram(peaks, startSec, endSec, 1.0);
    auto lowPeakScores = buildDescendingThresholdHistogram(lowPeakScore, durationSec, startSec, endSec);

    std::map<int, double> autocorrScores;
    double bestAutocorr = 0.0;
    for (int bin = static_cast<int>(std::round(kTempoMinBpm * 2.0)); bin <= static_cast<int>(std::round(kTempoMaxBpm * 2.0)); ++bin)
    {
        const double bpm = static_cast<double>(bin) / 2.0;
        const double ac = scoreTempoAutocorrelation(score, durationSec, startSec, endSec, bpm);
        if (ac <= 0.0) continue;
        autocorrScores[bin] = ac;
        bestAutocorr = std::max(bestAutocorr, ac);
    }

    std::map<int, double> candidateBins = peakIntervalScores;
    for (const auto& [bin, value] : lowPeakScores) candidateBins[bin] += value * 0.9;
    for (const auto& [bin, value] : autocorrScores) candidateBins[bin] += value * std::max(1.0, bestAutocorr);
    if (candidateBins.empty()) return {};

    std::vector<std::pair<int, double>> bins(candidateBins.begin(), candidateBins.end());
    std::sort(bins.begin(), bins.end(), [](const auto& a, const auto& b) {
        return a.second > b.second;
    });
    if (bins.size() > 16) bins.resize(16);

    std::vector<TempoCandidate> candidates;
    for (const auto& [bin, ignored] : bins)
    {
        const double bpm = static_cast<double>(bin) / 2.0;
        const auto comb = scoreTempoCandidate(score, localPeaks, durationSec, bpm);
        TempoCandidate candidate;
        candidate.bpm = bpm;
        candidate.phaseSec = comb.phaseSec;
        candidate.beatCount = comb.beatCount;
        candidate.methodBreakdown.peakIntervals = normalizedMapValue(peakIntervalScores, bin);
        candidate.methodBreakdown.lowPeakIntervals = normalizedMapValue(lowPeakScores, bin);
        candidate.methodBreakdown.autocorrelation = normalizedMapValue(autocorrScores, bin);
        candidate.methodBreakdown.comb = comb.score;
        candidate.score = clamp01(
            candidate.methodBreakdown.peakIntervals * 0.27
          + candidate.methodBreakdown.lowPeakIntervals * 0.28
          + candidate.methodBreakdown.autocorrelation * 0.17
          + candidate.methodBreakdown.comb * 0.28);
        candidates.push_back(candidate);
    }

    std::sort(candidates.begin(), candidates.end(), [](const TempoCandidate& a, const TempoCandidate& b) {
        return a.score > b.score;
    });
    if (! candidates.empty() && candidates.front().bpm < 85.0)
    {
        const double halfTimeBpm = candidates.front().bpm;
        const double topScore = candidates.front().score;
        for (auto& candidate : candidates)
        {
            if (candidate.bpm >= 110.0
                && std::abs(candidate.bpm - halfTimeBpm * 2.0) <= 3.0
                && candidate.score >= topScore * 0.50)
            {
                candidate.score = std::min(1.0, std::max(candidate.score + topScore * 0.35, topScore + 0.03));
                break;
            }
        }
        std::sort(candidates.begin(), candidates.end(), [](const TempoCandidate& a, const TempoCandidate& b) {
            return a.score > b.score;
        });
    }
    if (candidates.size() > 8) candidates.resize(8);

    const double topScore = candidates.empty() ? 0.0 : candidates.front().score;
    const double secondScore = candidates.size() > 1 ? candidates[1].score : 0.0;
    for (auto& candidate : candidates)
    {
        const double separation = topScore > 0.0 ? (candidate.score - secondScore * 0.58) / topScore : 0.0;
        candidate.confidence = clamp01(candidate.score * 0.66 + separation * 0.34);
    }
    return candidates;
}

void classifyCandidateRelationships(std::vector<TempoCandidate>& candidates)
{
    if (candidates.empty()) return;
    const double primary = candidates.front().bpm;
    for (auto& candidate : candidates)
    {
        if (&candidate == &candidates.front())
        {
            candidate.relationship = "primary";
            continue;
        }
        if (std::abs(candidate.bpm - primary * 0.5) <= 2.0)
            candidate.relationship = "half";
        else if (std::abs(candidate.bpm - primary * 2.0) <= 3.0)
            candidate.relationship = "double";
        else if (std::abs(candidate.bpm * 0.5 - primary) <= 2.0)
            candidate.relationship = "double";
        else if (std::abs(candidate.bpm * 2.0 - primary) <= 3.0)
            candidate.relationship = "half";
        else
            candidate.relationship = "alternate";
    }
}

juce::String computeLockState(const std::vector<TempoCandidate>& candidates)
{
    if (candidates.empty()) return "unknown";
    const auto& top = candidates.front();
    if (top.confidence < 0.35) return "weak";
    if (top.bpm >= 90.0 && top.score >= 0.95 && top.confidence >= 0.70)
        return "locked";

    for (size_t i = 1; i < candidates.size(); ++i)
    {
        const auto& candidate = candidates[i];
        if (candidate.relationship != "half" && candidate.relationship != "double") continue;
        if (candidate.score >= top.score * 0.72 && top.confidence < 0.82)
            return "ambiguous";
    }

    return top.confidence >= 0.50 ? "locked" : "weak";
}

TempoMethodBreakdown averageMethodScores(const std::vector<TempoCandidate>& candidates)
{
    TempoMethodBreakdown out;
    if (candidates.empty()) return out;
    const int count = std::min<int>(3, static_cast<int>(candidates.size()));
    for (int i = 0; i < count; ++i)
    {
        out.peakIntervals += candidates[static_cast<size_t>(i)].methodBreakdown.peakIntervals;
        out.lowPeakIntervals += candidates[static_cast<size_t>(i)].methodBreakdown.lowPeakIntervals;
        out.autocorrelation += candidates[static_cast<size_t>(i)].methodBreakdown.autocorrelation;
        out.comb += candidates[static_cast<size_t>(i)].methodBreakdown.comb;
    }
    out.peakIntervals /= static_cast<double>(count);
    out.lowPeakIntervals /= static_cast<double>(count);
    out.autocorrelation /= static_cast<double>(count);
    out.comb /= static_cast<double>(count);
    return out;
}

std::vector<float> normalizedMix(const TempoFeatureInput& input)
{
    const int n = std::max(8, input.analysisSamples);
    std::vector<float> tempoEnvelope(static_cast<size_t>(n), 0.0f);
    const auto get = [n](const std::vector<float>& data, int idx) {
        if (data.empty()) return 0.0;
        const size_t j = static_cast<size_t>(std::max(0, std::min(static_cast<int>(data.size()) - 1,
            static_cast<int>(std::round((static_cast<double>(idx) / std::max(1, n - 1)) * static_cast<double>(data.size() - 1))))));
        return static_cast<double>(data[j]);
    };

    for (int i = 0; i < n; ++i)
    {
        const double raw = get(input.rawTempoEnvelope, i);
        const double mel = get(input.melOnset, i);
        tempoEnvelope[static_cast<size_t>(i)] = static_cast<float>(clamp01(
            raw * 0.42
          + get(input.beatScore, i) * 0.26
          + get(input.onset, i) * 0.12
          + get(input.spectralFlux, i) * 0.09
          + get(input.energy, i) * 0.05
          + mel * 0.06));
    }
    smooth(tempoEnvelope, 1);
    return tempoEnvelope;
}

std::vector<float> lowPeakMix(const TempoFeatureInput& input)
{
    const int n = std::max(8, input.analysisSamples);
    std::vector<float> lowScore(static_cast<size_t>(n), 0.0f);
    const auto get = [n](const std::vector<float>& data, int idx) {
        if (data.empty()) return 0.0;
        const size_t j = static_cast<size_t>(std::max(0, std::min(static_cast<int>(data.size()) - 1,
            static_cast<int>(std::round((static_cast<double>(idx) / std::max(1, n - 1)) * static_cast<double>(data.size() - 1))))));
        return static_cast<double>(data[j]);
    };

    for (int i = 0; i < n; ++i)
    {
        lowScore[static_cast<size_t>(i)] = static_cast<float>(clamp01(
            get(input.rawTempoEnvelope, i) * 0.44
          + get(input.kick, i) * 0.34
          + get(input.low, i) * 0.14
          + get(input.energy, i) * 0.08));
    }
    smooth(lowScore, 1);
    return lowScore;
}
} // namespace

double normalizeTempoBpm(double bpm)
{
    if (! std::isfinite(bpm) || bpm <= 0.0) return 0.0;
    while (bpm < kTempoMinBpm) bpm *= 2.0;
    while (bpm > kTempoMaxBpm) bpm *= 0.5;
    return bpm;
}

double displayTempoBpm(double bpm)
{
    if (! std::isfinite(bpm) || bpm <= 0.0) return 0.0;
    return std::round(bpm);
}

std::vector<float> buildRawTempoEnvelope(const std::vector<float>& mono,
                                         double sampleRate,
                                         double durationSec,
                                         int outputSamples)
{
    const int n = std::max(8, outputSamples);
    std::vector<float> envelope(static_cast<size_t>(n), 0.0f);
    if (mono.empty() || sampleRate <= 0.0 || durationSec <= 0.0) return envelope;

    const auto totalSamples = static_cast<int64_t>(mono.size());
    const int frameSize = std::max(256, static_cast<int>(std::round(sampleRate * 0.018)));
    const int halfFrame = frameSize / 2;
    double prevRms = 0.0;
    double prevPeak = 0.0;

    for (int i = 0; i < n; ++i)
    {
        const int64_t center = static_cast<int64_t>((static_cast<double>(i) * static_cast<double>(totalSamples)) / n);
        const int64_t frameStart = std::max<int64_t>(0, center - halfFrame);
        const int64_t frameEnd = std::min<int64_t>(totalSamples, frameStart + frameSize);
        double sumSq = 0.0;
        double peak = 0.0;
        int count = 0;
        for (int64_t s = frameStart; s < frameEnd; ++s)
        {
            const double v = std::abs(static_cast<double>(mono[static_cast<size_t>(s)]));
            sumSq += v * v;
            peak = std::max(peak, v);
            ++count;
        }
        const double rms = count > 0 ? std::sqrt(sumSq / static_cast<double>(count)) : 0.0;
        const double rmsFlux = std::max(0.0, rms - prevRms);
        const double peakFlux = std::max(0.0, peak - prevPeak);
        envelope[static_cast<size_t>(i)] = static_cast<float>(clamp01(rmsFlux * 18.0 + peakFlux * 4.5 + peak * 0.08));
        prevRms = rms;
        prevPeak = peak;
    }

    smooth(envelope, 1);
    const auto maxIt = std::max_element(envelope.begin(), envelope.end());
    const float maxValue = maxIt != envelope.end() ? *maxIt : 0.0f;
    if (maxValue > 1e-6f)
    {
        for (auto& v : envelope)
            v = static_cast<float>(clamp01(static_cast<double>(v) / static_cast<double>(maxValue)));
    }
    return envelope;
}

std::vector<int> buildBeatIndicesFromTempo(double bpm,
                                           double phaseSec,
                                           double durationSec,
                                           int analysisSamples)
{
    std::vector<int> indices;
    if (bpm <= 0.0 || durationSec <= 0.0 || analysisSamples <= 1) return indices;
    const double periodSec = 60.0 / bpm;
    double t = std::fmod(std::max(0.0, phaseSec), periodSec);
    if (t < 0.0) t += periodSec;
    while (t - periodSec >= 0.0) t -= periodSec;

    for (; t <= durationSec + periodSec * 0.25; t += periodSec)
    {
        if (t < 0.0 || t > durationSec) continue;
        const int idx = std::max(0, std::min(analysisSamples - 1,
            static_cast<int>(std::round((t / durationSec) * static_cast<double>(analysisSamples - 1)))));
        if (indices.empty() || indices.back() != idx) indices.push_back(idx);
    }
    return indices;
}

TempoAnalysis analyseTempo(const TempoFeatureInput& input)
{
    TempoAnalysis tempo;
    const double durationSec = input.durationSec;
    const int analysisSamples = std::max(8, input.analysisSamples);
    if (durationSec <= 0.0) return tempo;

    auto tempoEnvelope = normalizedMix(input);
    auto lowScore = lowPeakMix(input);
    tempo.onsetPeaks = detectTempoPeaks(tempoEnvelope, durationSec, 0.13);
    tempo.candidates = buildTempoCandidatesForWindow(tempoEnvelope, lowScore, tempo.onsetPeaks, durationSec, 0.0, durationSec);
    classifyCandidateRelationships(tempo.candidates);

    if (! tempo.candidates.empty())
    {
        const auto& best = tempo.candidates.front();
        tempo.primaryBpm = best.bpm;
        tempo.displayBpm = displayTempoBpm(best.bpm);
        tempo.confidence = best.confidence;
        tempo.lockState = computeLockState(tempo.candidates);
        tempo.methodScores = averageMethodScores(tempo.candidates);
        tempo.beatIndices = buildBeatIndicesFromTempo(best.bpm, best.phaseSec, durationSec, analysisSamples);
    }

    if (tempo.primaryBpm <= 0.0 || tempo.beatIndices.size() < 2)
    {
        tempo.lockState = "weak";
        tempo.confidence = tempo.beatIndices.size() >= 4 ? 0.28 : 0.0;
    }

    const double windowSec = 16.0;
    const double hopSec = 4.0;
    struct LocalTempoWindow
    {
        double startSec = 0.0;
        double bpm = 0.0;
        double confidence = 0.0;
    };
    std::vector<LocalTempoWindow> localWindows;
    if (durationSec >= 18.0 && tempo.primaryBpm > 0.0)
    {
        for (double start = 0.0; start < durationSec; start += hopSec)
        {
            const double end = std::min(durationSec, start + windowSec);
            if (end - start < 8.0) break;
            auto localCandidates = buildTempoCandidatesForWindow(tempoEnvelope, lowScore, tempo.onsetPeaks, durationSec, start, end);
            classifyCandidateRelationships(localCandidates);
            if (localCandidates.empty())
            {
                if (end >= durationSec) break;
                continue;
            }
            const auto& local = localCandidates.front();
            if (local.confidence < 0.50)
            {
                if (end >= durationSec) break;
                continue;
            }
            localWindows.push_back({ start, local.bpm, local.confidence });
            if (end >= durationSec) break;
        }

        double lastMarkerSec = -100000.0;
        for (size_t i = 1; i < localWindows.size(); ++i)
        {
            const auto& prev = localWindows[i - 1];
            const auto& cur = localWindows[i];
            if (cur.startSec - prev.startSec > hopSec * 1.5) continue;
            const double absDiff = std::abs(cur.bpm - prev.bpm);
            const double relDiff = prev.bpm > 0.0 ? absDiff / prev.bpm : 0.0;
            if (absDiff < 3.0 && relDiff < 0.025) continue;
            if (i + 1 < localWindows.size() && std::abs(displayTempoBpm(localWindows[i + 1].bpm) - displayTempoBpm(cur.bpm)) > 2.0) continue;
            const double markerSec = std::max(0.0, cur.startSec);
            if (markerSec - lastMarkerSec < windowSec) continue;
            tempo.tempoChanges.push_back({ markerSec, cur.bpm, std::min(prev.confidence, cur.confidence) });
            lastMarkerSec = markerSec;
        }
    }

    return tempo;
}

RealtimeTempoTracker::RealtimeTempoTracker(double stabilizationWindowSec)
    : windowSec(std::max(4.0, stabilizationWindowSec))
{
}

void RealtimeTempoTracker::reset()
{
    sampleRate = 0.0;
    chunksProcessed = 0;
    pcm.clear();
    state = {};
}

RealtimeTempoState RealtimeTempoTracker::pushChunk(const RealtimeTempoInputChunk& chunk)
{
    if (! chunk.samples || chunk.numSamples <= 0 || chunk.sampleRate <= 0.0) return state;

    if (sampleRate <= 0.0) sampleRate = chunk.sampleRate;
    if (std::abs(sampleRate - chunk.sampleRate) > 1.0) reset();
    sampleRate = chunk.sampleRate;

    pcm.insert(pcm.end(), chunk.samples, chunk.samples + chunk.numSamples);
    const size_t maxSamples = static_cast<size_t>(std::ceil(windowSec * sampleRate));
    if (pcm.size() > maxSamples)
        pcm.erase(pcm.begin(), pcm.begin() + static_cast<std::ptrdiff_t>(pcm.size() - maxSamples));

    chunksProcessed++;
    state.chunksProcessed = chunksProcessed;
    state.observedSeconds = sampleRate > 0.0 ? static_cast<double>(pcm.size()) / sampleRate : 0.0;

    if (state.observedSeconds >= 4.0)
    {
        TempoFeatureInput input;
        input.durationSec = state.observedSeconds;
        input.analysisSamples = 8192;
        input.rawTempoEnvelope = buildRawTempoEnvelope(pcm, sampleRate, state.observedSeconds, input.analysisSamples);
        input.beatScore = input.rawTempoEnvelope;
        input.onset = input.rawTempoEnvelope;
        input.low = input.rawTempoEnvelope;
        input.kick = input.rawTempoEnvelope;
        input.energy = input.rawTempoEnvelope;
        state.tempo = analyseTempo(input);
        state.stable = state.tempo.lockState == "locked";
    }
    return state;
}

RealtimeTempoState RealtimeTempoTracker::getState() const
{
    return state;
}

} // namespace strukture::analysis
