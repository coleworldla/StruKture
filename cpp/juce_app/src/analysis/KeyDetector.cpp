#include "KeyDetector.h"

#include <algorithm>
#include <cmath>
#include <numeric>

namespace strukture::analysis
{
namespace
{
constexpr std::array<double, 12> kMajorProfile {
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88
};

constexpr std::array<double, 12> kMinorProfile {
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17
};

double clamp01(double value)
{
    return std::max(0.0, std::min(1.0, value));
}

std::array<double, 12> normalizeProfile(std::array<double, 12> values)
{
    const double sum = std::accumulate(values.begin(), values.end(), 0.0);
    if (sum <= 1.0e-9) return {};
    for (auto& value : values) value /= sum;
    return values;
}

double cosineSimilarity(const std::array<double, 12>& a, const std::array<double, 12>& b)
{
    double dot = 0.0;
    double na = 0.0;
    double nb = 0.0;
    for (size_t i = 0; i < a.size(); ++i)
    {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if (na <= 1.0e-12 || nb <= 1.0e-12) return 0.0;
    return dot / std::sqrt(na * nb);
}

std::array<double, 12> rotatedProfile(const std::array<double, 12>& profile, int tonic)
{
    std::array<double, 12> out {};
    for (int i = 0; i < 12; ++i)
        out[static_cast<size_t>((i + tonic + 12) % 12)] = profile[static_cast<size_t>(i)];
    return normalizeProfile(out);
}

juce::DynamicObject::Ptr makeObj(std::initializer_list<std::pair<juce::Identifier, juce::var>> props)
{
    auto obj = new juce::DynamicObject();
    for (const auto& prop : props) obj->setProperty(prop.first, prop.second);
    return obj;
}
} // namespace

juce::String noteNameForPitchClass(int pitchClass)
{
    static const char* names[] = {
        "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"
    };
    return names[((pitchClass % 12) + 12) % 12];
}

KeyAnalysis detectKeyFromChroma(const std::array<double, 12>& chromaProfile)
{
    KeyAnalysis result;
    result.chromaProfile = normalizeProfile(chromaProfile);

    const double total = std::accumulate(chromaProfile.begin(), chromaProfile.end(), 0.0);
    if (total <= 1.0e-9)
        return result;

    const auto major = normalizeProfile(kMajorProfile);
    const auto minor = normalizeProfile(kMinorProfile);
    std::vector<KeyCandidate> candidates;
    candidates.reserve(24);

    for (int tonic = 0; tonic < 12; ++tonic)
    {
        candidates.push_back({
            tonic,
            noteNameForPitchClass(tonic),
            "major",
            cosineSimilarity(result.chromaProfile, rotatedProfile(major, tonic))
        });
        candidates.push_back({
            tonic,
            noteNameForPitchClass(tonic),
            "minor",
            cosineSimilarity(result.chromaProfile, rotatedProfile(minor, tonic))
        });
    }

    std::sort(candidates.begin(), candidates.end(), [](const KeyCandidate& a, const KeyCandidate& b)
    {
        return a.score > b.score;
    });

    if (candidates.empty())
        return result;

    const auto& best = candidates.front();
    const double secondScore = candidates.size() > 1 ? candidates[1].score : 0.0;
    const double thirdScore = candidates.size() > 2 ? candidates[2].score : secondScore;
    const double separation = std::max(0.0, best.score - secondScore);
    const double topStability = std::max(0.0, best.score - thirdScore * 0.65);

    result.tonicIndex = best.tonicIndex;
    result.mode = best.mode;
    result.primaryKey = best.tonicName + " " + best.mode;
    result.confidence = clamp01(separation * 4.0 + topStability * 0.42);
    result.alternates = std::move(candidates);
    if (result.alternates.size() > 5)
        result.alternates.resize(5);
    return result;
}

juce::var keyAnalysisToVar(const KeyAnalysis& key)
{
    juce::Array<juce::var> chroma;
    for (double value : key.chromaProfile)
        chroma.add(value);

    juce::Array<juce::var> alternates;
    for (const auto& alt : key.alternates)
    {
        alternates.add(juce::var(makeObj({
            { "primaryKey", alt.tonicName + " " + alt.mode },
            { "tonicIndex", alt.tonicIndex },
            { "mode", alt.mode },
            { "score", alt.score }
        }).get()));
    }

    juce::Array<juce::var> keyChangeMarkers;

    return juce::var(makeObj({
        { "version", 1 },
        { "source", "native_chroma" },
        { "primaryKey", key.primaryKey },
        { "tonicIndex", key.tonicIndex },
        { "mode", key.mode },
        { "confidence", key.confidence },
        { "alternates", juce::var(alternates) },
        { "chromaProfile", juce::var(chroma) },
        { "keyChangeMarkers", juce::var(keyChangeMarkers) }
    }).get());
}

} // namespace strukture::analysis
