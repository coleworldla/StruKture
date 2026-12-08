#include "SectionNetFeatures.h"

#include "../NativeRealtimeAudioAnalyzer.h"

#include <juce_dsp/juce_dsp.h>

#include <algorithm>
#include <cmath>
#include <numeric>

namespace strukture::sectionnet
{
namespace
{
double finiteOrZero(double value)
{
    return std::isfinite(value) ? value : 0.0;
}

double clamp01(double value)
{
    return std::max(0.0, std::min(1.0, finiteOrZero(value)));
}

float roundFeature(double value)
{
    return static_cast<float>(std::round(clamp01(value) * 1000000.0) / 1000000.0);
}

double featureAt(const juce::var& snapshot, int index)
{
    if (auto* object = snapshot.getDynamicObject())
    {
        if (auto* values = object->getProperty("features").getArray())
        {
            if (juce::isPositiveAndBelow(index, values->size()))
                return finiteOrZero(static_cast<double>(values->getReference(index)));
        }
    }
    return 0.0;
}

double propertyDouble(const juce::var& value, const juce::Identifier& key)
{
    if (auto* object = value.getDynamicObject())
        return finiteOrZero(static_cast<double>(object->getProperty(key)));
    return 0.0;
}

std::vector<double> sideMean(const std::vector<std::vector<float>>& matrix,
                             int index,
                             int scale,
                             bool right,
                             int firstDim,
                             int dimCount)
{
    std::vector<double> mean(static_cast<size_t>(dimCount), 0.0);
    const int count = static_cast<int>(matrix.size());
    const int start = right ? index : std::max(0, index - scale);
    const int end = right ? std::min(count, index + scale) : index;
    const int length = std::max(1, end - start);
    for (int row = start; row < end; ++row)
        for (int dim = 0; dim < dimCount; ++dim)
            mean[static_cast<size_t>(dim)] += matrix[static_cast<size_t>(row)][static_cast<size_t>(firstDim + dim)];
    for (auto& value : mean)
        value /= static_cast<double>(length);
    return mean;
}

double cosineNovelty(const std::vector<double>& left, const std::vector<double>& right)
{
    double dot = 0.0;
    double leftNorm = 0.0;
    double rightNorm = 0.0;
    for (size_t index = 0; index < std::min(left.size(), right.size()); ++index)
    {
        dot += left[index] * right[index];
        leftNorm += left[index] * left[index];
        rightNorm += right[index] * right[index];
    }
    const double norms = std::sqrt(leftNorm) * std::sqrt(rightNorm);
    const double cosine = norms > 1.0e-9 ? dot / std::max(norms, 1.0e-9) : 1.0;
    return clamp01(1.0 - cosine);
}

double euclideanDistance(const std::vector<double>& left, const std::vector<double>& right)
{
    double sum = 0.0;
    for (size_t index = 0; index < std::min(left.size(), right.size()); ++index)
    {
        const double delta = left[index] - right[index];
        sum += delta * delta;
    }
    return std::sqrt(sum);
}

double median(std::vector<double> values)
{
    if (values.empty())
        return 0.0;
    std::sort(values.begin(), values.end());
    const size_t middle = values.size() / 2;
    if ((values.size() & 1U) != 0U)
        return values[middle];
    return (values[middle - 1] + values[middle]) * 0.5;
}
} // namespace

double RealtimeFeatureFrame::transientScore() const
{
    return 0.45 * derivative + 0.45 * spectralFlux + 0.10 * rms;
}

juce::Result SectionNetFeatureBuilder::buildFromAudio(const std::vector<float>& mono,
                                                       double sampleRate,
                                                       const std::vector<double>& beats,
                                                       double durationSec,
                                                       int beatsPerBar,
                                                       FeatureSequence& out,
                                                       int windowSamples)
{
    out = {};
    if (mono.empty())
        return juce::Result::fail("SectionNet audio is empty");
    if (! std::isfinite(sampleRate) || sampleRate <= 0.0)
        return juce::Result::fail("SectionNet sample rate must be positive");
    if (! std::isfinite(durationSec) || durationSec <= 0.0)
        return juce::Result::fail("SectionNet duration must be positive");
    if (beats.size() < 2)
        return juce::Result::fail("SectionNet needs at least two beat times");
    if (windowSamples <= 0)
        return juce::Result::fail("SectionNet realtime window size must be positive");

    out.beats = beats;
    for (size_t index = 0; index < beats.size(); ++index)
    {
        if (! std::isfinite(beats[index]) || beats[index] < 0.0 || beats[index] >= durationSec)
            return juce::Result::fail("SectionNet beat times must be finite, ordered, and inside the track");
        if (index > 0 && beats[index] <= beats[index - 1])
            return juce::Result::fail("SectionNet beat times must be strictly increasing");
    }

    out.realtimeFrames = buildRealtimeFrames(mono, sampleRate, windowSamples);
    out.baseFeatures.reserve(beats.size());
    for (size_t index = 0; index < beats.size(); ++index)
    {
        const double beatTime = beats[index];
        const double nextBeat = index + 1 < beats.size()
            ? beats[index + 1]
            : beatTime + (beats[index] - beats[index - 1]);
        const double endTime = std::min(durationSec, nextBeat);
        auto chroma = chromaForSegment(mono, sampleRate, beatTime, endTime);
        const auto timbre = pooledTimbre(out.realtimeFrames, beatTime, endTime);
        std::vector<float> row;
        row.reserve(kBaseFeatureDim);
        for (const auto value : chroma)
            row.push_back(static_cast<float>(clamp01(value)));
        for (const auto value : timbre)
            row.push_back(static_cast<float>(clamp01(value)));
        out.baseFeatures.push_back(std::move(row));
    }

    return deriveV2(out.baseFeatures, out.beats, durationSec, beatsPerBar, out.realtimeFrames, out.features);
}

juce::Result SectionNetFeatureBuilder::deriveV2(const std::vector<std::vector<float>>& baseFeatures,
                                                 const std::vector<double>& beats,
                                                 double durationSec,
                                                 int beatsPerBar,
                                                 const std::vector<RealtimeFeatureFrame>& realtimeFrames,
                                                 std::vector<std::vector<float>>& out)
{
    out.clear();
    const int count = static_cast<int>(baseFeatures.size());
    if (count <= 0 || beats.size() != baseFeatures.size())
        return juce::Result::fail("SectionNet feature rows and beats must have the same non-zero length");
    for (const auto& row : baseFeatures)
        if (row.size() != kBaseFeatureDim)
            return juce::Result::fail("SectionNet base feature rows must contain exactly 18 values");
    if (! std::isfinite(durationSec) || durationSec <= beats.back())
        return juce::Result::fail("SectionNet duration must extend beyond the last beat");

    std::vector<double> transientMax(static_cast<size_t>(count), 0.0);
    std::vector<double> transientMean(static_cast<size_t>(count), 0.0);
    size_t frameStart = 0;
    for (int index = 0; index < count; ++index)
    {
        const double start = beats[static_cast<size_t>(index)];
        const double end = index + 1 < count ? beats[static_cast<size_t>(index + 1)] : durationSec;
        while (frameStart < realtimeFrames.size() && realtimeFrames[frameStart].timeSec < start)
            ++frameStart;
        size_t frameEnd = frameStart;
        double total = 0.0;
        double maximum = 0.0;
        while (frameEnd < realtimeFrames.size() && realtimeFrames[frameEnd].timeSec < end)
        {
            const double score = realtimeFrames[frameEnd].transientScore();
            total += score;
            maximum = std::max(maximum, score);
            ++frameEnd;
        }
        if (frameEnd > frameStart)
        {
            transientMax[static_cast<size_t>(index)] = maximum;
            transientMean[static_cast<size_t>(index)] = total / static_cast<double>(frameEnd - frameStart);
        }
        frameStart = frameEnd;
    }

    std::vector<double> transientRank(static_cast<size_t>(count), 0.0);
    for (int index = 0; index < count; ++index)
    {
        const int low = std::max(0, index - 60);
        const int high = std::min(count, index + 61);
        int lessOrEqual = 0;
        for (int neighbor = low; neighbor < high; ++neighbor)
            if (transientMax[static_cast<size_t>(neighbor)] <= transientMax[static_cast<size_t>(index)])
                ++lessOrEqual;
        transientRank[static_cast<size_t>(index)] =
            static_cast<double>(lessOrEqual) / static_cast<double>(std::max(1, high - low));
    }
    const double transientMedian = median(transientMax);
    std::vector<double> deviations;
    deviations.reserve(transientMax.size());
    for (const auto value : transientMax)
        deviations.push_back(std::abs(value - transientMedian));
    const double transientMad = std::max(1.0e-6, median(std::move(deviations)));

    out.assign(static_cast<size_t>(count), std::vector<float>(kFeatureDim, 0.0f));
    constexpr std::array<int, 4> noveltyScales { 2, 8, 16, 32 };
    for (int index = 0; index < count; ++index)
    {
        auto& row = out[static_cast<size_t>(index)];
        int column = 0;
        for (const auto value : baseFeatures[static_cast<size_t>(index)])
            row[static_cast<size_t>(column++)] = roundFeature(value);

        for (const auto scale : noveltyScales)
            row[static_cast<size_t>(column++)] = roundFeature(cosineNovelty(
                sideMean(baseFeatures, index, scale, false, 0, kBaseFeatureDim),
                sideMean(baseFeatures, index, scale, true, 0, kBaseFeatureDim)));
        for (const auto scale : { 8, 32 })
            row[static_cast<size_t>(column++)] = roundFeature(cosineNovelty(
                sideMean(baseFeatures, index, scale, false, 0, 12),
                sideMean(baseFeatures, index, scale, true, 0, 12)));
        for (const auto scale : { 8, 32 })
            row[static_cast<size_t>(column++)] = roundFeature(cosineNovelty(
                sideMean(baseFeatures, index, scale, false, 12, 6),
                sideMean(baseFeatures, index, scale, true, 12, 6)));

        double localDelta = 0.0;
        if (index > 0)
        {
            std::vector<double> current(baseFeatures[static_cast<size_t>(index)].begin(), baseFeatures[static_cast<size_t>(index)].end());
            std::vector<double> previous(baseFeatures[static_cast<size_t>(index - 1)].begin(), baseFeatures[static_cast<size_t>(index - 1)].end());
            localDelta = euclideanDistance(current, previous) / std::sqrt(static_cast<double>(kBaseFeatureDim));
        }
        row[static_cast<size_t>(column++)] = roundFeature(localDelta);

        const int energyLow = std::max(0, index - 8);
        const int energyHigh = std::min(count, index + 9);
        double energyMean = 0.0;
        for (int beat = energyLow; beat < energyHigh; ++beat)
            energyMean += baseFeatures[static_cast<size_t>(beat)][12];
        energyMean /= static_cast<double>(std::max(1, energyHigh - energyLow));
        double energyVariance = 0.0;
        for (int beat = energyLow; beat < energyHigh; ++beat)
        {
            const double delta = baseFeatures[static_cast<size_t>(beat)][12] - energyMean;
            energyVariance += delta * delta;
        }
        energyVariance /= static_cast<double>(std::max(1, energyHigh - energyLow));
        row[static_cast<size_t>(column++)] = roundFeature(energyMean);
        row[static_cast<size_t>(column++)] = roundFeature(std::sqrt(energyVariance) * 2.0);

        const int bar = std::max(1, beatsPerBar);
        row[static_cast<size_t>(column++)] = roundFeature(euclideanDistance(
            sideMean(baseFeatures, index, bar, false, 0, kBaseFeatureDim),
            sideMean(baseFeatures, index, bar, true, 0, kBaseFeatureDim))
            / std::sqrt(static_cast<double>(kBaseFeatureDim)));
        row[static_cast<size_t>(column++)] = roundFeature(
            static_cast<double>(index) / static_cast<double>(std::max(1, count - 1)));
        row[static_cast<size_t>(column++)] = roundFeature(transientMax[static_cast<size_t>(index)]);
        row[static_cast<size_t>(column++)] = roundFeature(transientMean[static_cast<size_t>(index)]);
        row[static_cast<size_t>(column++)] = roundFeature(transientRank[static_cast<size_t>(index)]);
        const double z = (transientMax[static_cast<size_t>(index)] - transientMedian) / (1.4826 * transientMad);
        row[static_cast<size_t>(column++)] = roundFeature(z / 6.0);
        jassert(column == kFeatureDim);
    }
    return juce::Result::ok();
}

std::vector<RealtimeFeatureFrame> SectionNetFeatureBuilder::buildRealtimeFrames(const std::vector<float>& mono,
                                                                                 double sampleRate,
                                                                                 int windowSamples)
{
    NativeRealtimeAudioAnalyzer analyzer;
    std::vector<RealtimeFeatureFrame> out;
    for (size_t start = 0; start < mono.size(); start += static_cast<size_t>(windowSamples))
    {
        const size_t end = std::min(mono.size(), start + static_cast<size_t>(windowSamples));
        if (end <= start)
            break;
        std::vector<float> block(mono.begin() + static_cast<std::ptrdiff_t>(start),
                                 mono.begin() + static_cast<std::ptrdiff_t>(end));
        const auto snapshot = analyzer.processTestBlocks({ block }, sampleRate);
        RealtimeFeatureFrame record;
        record.timeSec = static_cast<double>(start) / sampleRate;
        record.rms = featureAt(snapshot, 0);
        record.lowBand = featureAt(snapshot, 1);
        record.midBand = featureAt(snapshot, 2);
        record.highBand = featureAt(snapshot, 3);
        record.derivative = featureAt(snapshot, 4);
        record.spectralFlux = propertyDouble(snapshot, "spectralFlux");
        out.push_back(record);
    }
    return out;
}

std::vector<double> SectionNetFeatureBuilder::chromaForSegment(const std::vector<float>& mono,
                                                                double sampleRate,
                                                                double startSec,
                                                                double endSec)
{
    const int start = std::max(0, static_cast<int>(std::round(startSec * sampleRate)));
    const int end = std::min(static_cast<int>(mono.size()), static_cast<int>(std::round(endSec * sampleRate)));
    if (end - start < 64)
        return std::vector<double>(12, 0.0);

    const int segmentSize = end - start;
    double mean = 0.0;
    for (int index = start; index < end; ++index)
        mean += mono[static_cast<size_t>(index)];
    mean /= static_cast<double>(segmentSize);

    bool hasSignal = false;
    int fftSize = 256;
    while (fftSize < segmentSize)
        fftSize <<= 1;
    int order = 0;
    while ((1 << order) < fftSize)
        ++order;

    std::vector<float> fftData(static_cast<size_t>(fftSize) * 2, 0.0f);
    for (int index = 0; index < segmentSize; ++index)
    {
        const double centered = static_cast<double>(mono[static_cast<size_t>(start + index)]) - mean;
        if (std::abs(centered) > 1.0e-8)
            hasSignal = true;
        const double window = 0.5 * (1.0 - std::cos(2.0 * juce::MathConstants<double>::pi * static_cast<double>(index)
                                                   / static_cast<double>(std::max(1, segmentSize - 1))));
        fftData[static_cast<size_t>(index)] = static_cast<float>(centered * window);
    }
    if (! hasSignal)
        return std::vector<double>(12, 0.0);

    juce::dsp::FFT fft(order);
    fft.performFrequencyOnlyForwardTransform(fftData.data());

    std::vector<double> chroma(12, 0.0);
    const double maxFreq = std::min(5000.0, sampleRate * 0.5);
    for (int bin = 0; bin <= fftSize / 2; ++bin)
    {
        const double freq = static_cast<double>(bin) * sampleRate / static_cast<double>(fftSize);
        if (freq < 35.0 || freq > maxFreq)
            continue;
        const double magnitude = std::max(0.0f, fftData[static_cast<size_t>(bin)]);
        if (magnitude <= 0.0 || freq <= 0.0)
            continue;
        const int midi = static_cast<int>(std::round(69.0 + 12.0 * std::log2(freq / 440.0)));
        const int pitchClass = ((midi % 12) + 12) % 12;
        chroma[static_cast<size_t>(pitchClass)] += magnitude / std::sqrt(std::max(35.0, freq));
    }

    double norm = 0.0;
    for (const auto value : chroma)
        norm += value * value;
    norm = std::sqrt(norm);
    if (norm <= 1.0e-9)
        return std::vector<double>(12, 0.0);
    for (auto& value : chroma)
        value = clamp01(value / norm);
    return chroma;
}

std::array<double, 6> SectionNetFeatureBuilder::pooledTimbre(const std::vector<RealtimeFeatureFrame>& records,
                                                              double startSec,
                                                              double endSec)
{
    std::vector<const RealtimeFeatureFrame*> selected;
    const double upper = std::max(endSec, startSec + 1.0e-6);
    for (const auto& record : records)
        if (startSec <= record.timeSec && record.timeSec < upper)
            selected.push_back(&record);

    if (selected.empty() && ! records.empty())
    {
        const double center = (startSec + endSec) * 0.5;
        const auto nearest = std::min_element(records.begin(), records.end(), [center](const auto& left, const auto& right) {
            return std::abs(left.timeSec - center) < std::abs(right.timeSec - center);
        });
        selected.push_back(&(*nearest));
    }

    const auto meanOf = [&selected](auto getter) {
        if (selected.empty())
            return 0.0;
        double total = 0.0;
        for (const auto* record : selected)
            total += getter(*record);
        return total / static_cast<double>(selected.size());
    };

    const double energy = clamp01(meanOf([](const auto& row) { return row.rms; }));
    const double bass = clamp01(meanOf([](const auto& row) { return row.lowBand; }));
    const double mid = clamp01(meanOf([](const auto& row) { return row.midBand; }));
    const double high = clamp01(meanOf([](const auto& row) { return row.highBand; }));
    const double derivative = meanOf([](const auto& row) { return row.derivative; });
    const double flux = meanOf([](const auto& row) { return row.spectralFlux; });
    const double transient = clamp01(derivative * 0.65 + flux * 0.35);
    return {
        energy,
        bass,
        mid,
        high,
        clamp01(transient * 0.82 + energy * 0.18),
        clamp01(mid * (1.0 - transient * 0.58) + energy * 0.08),
    };
}

} // namespace strukture::sectionnet
