#include "../src/analysis/SectionNetFeatures.h"
#include "SectionNetEvidenceIdentity.h"

#include <cmath>
#include <iostream>

namespace
{
bool check(bool condition, const char* message)
{
    if (! condition)
        std::cerr << "FAIL: " << message << "\n";
    return condition;
}
} // namespace

int main()
{
    using strukture::sectionnet::RealtimeFeatureFrame;
    using strukture::sectionnet::SectionNetFeatureBuilder;

    if (! check(SectionNetFeatureBuilder::featureNames().size() == 35, "feature name count")) return 1;
    if (! check(std::string(SectionNetFeatureBuilder::featureNames()[31]) == "transientMax", "transientMax index")) return 1;

    std::vector<std::vector<float>> base(6, std::vector<float>(18, 0.0f));
    for (int beat = 0; beat < 6; ++beat)
        for (int feature = 0; feature < 18; ++feature)
            base[static_cast<size_t>(beat)][static_cast<size_t>(feature)] =
                static_cast<float>(((beat + 1) * (feature + 3) % 19) / 18.0);
    const std::vector<double> beats { 0, 0.5, 1.0, 1.5, 2.0, 2.5 };
    std::vector<RealtimeFeatureFrame> realtime;
    for (int index = 0; index < 12; ++index)
    {
        RealtimeFeatureFrame frame;
        frame.timeSec = index * 0.25;
        frame.rms = 0.1 + index * 0.01;
        frame.derivative = (index % 4) * 0.1;
        frame.spectralFlux = (index % 3) * 0.12;
        realtime.push_back(frame);
    }

    std::vector<std::vector<float>> features;
    const auto result = SectionNetFeatureBuilder::deriveV2(base, beats, 3.0, 4, realtime, features);
    if (! check(result.wasOk(), result.getErrorMessage().toRawUTF8())) return 1;
    if (! check(features.size() == 6, "derived row count")) return 1;
    for (const auto& row : features)
    {
        if (! check(row.size() == 35, "derived feature width")) return 1;
        for (const auto value : row)
            if (! check(std::isfinite(value) && value >= 0.0f && value <= 1.0f, "derived feature range")) return 1;
    }
    if (! check(features.front()[30] == 0.0f && features.back()[30] == 1.0f, "position feature endpoints")) return 1;
    if (! check(features.front()[26] == 0.0f, "first local delta must be zero")) return 1;
    if (! check(features[2][31] > 0.0f && features[2][32] > 0.0f, "transient aggregates missing")) return 1;

    auto ragged = base;
    ragged[2].pop_back();
    if (! check(SectionNetFeatureBuilder::deriveV2(ragged, beats, 3.0, 4, realtime, features).failed(),
                "ragged base features must fail closed")) return 1;

    std::cout << "PASS sectionnet feature builder\n";
    printSectionNetEvidenceIdentity();
    return 0;
}
