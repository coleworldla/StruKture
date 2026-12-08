// test_pulsenet_seed31_parity.cpp — the Windows loader reproduces the macOS native runtime's outputs
// for the shipped Seed 31 model: the artifact loads with its causal 7 → 28 front end, and the 120
// frames of the package's smoke run (features in, ten lanes out) match within float noise.

#include "../src/analysis/PulseNetNativeModel.h"

#include <juce_core/juce_core.h>

#include <cmath>
#include <iostream>
#include <vector>

using namespace juce;

namespace {
int failures = 0;
void check(bool ok, const String& what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}
}

int main() {
    const File artifact(STRUKTURE_PULSENET_SHIPPING_MODEL);
    const File fixture(STRUKTURE_PULSENET_PARITY_FIXTURE);
    check(artifact.existsAsFile(), "shipped artifact exists: " + artifact.getFullPathName());
    check(fixture.existsAsFile(), "parity fixture exists: " + fixture.getFullPathName());
    if (failures) return 1;

    strukture::pulsenet::PulseNetNativeModel model;
    const auto loaded = model.loadFromFile(artifact);
    check(loaded.wasOk() && model.isLoaded(), "artifact loads: " + loaded.getErrorMessage());
    if (failures) return 1;
    check(model.usesCausalFrontEnd(), "the artifact declares the causal front end");
    check(model.getInputDim() == 7 && model.getFrontEndDim() == 28 && model.getHiddenDim() == 256 && model.getOutputDim() == 10, "7 features -> 28 -> GRU 256 -> 10 lanes");
    check(model.getFrontEndHistoryFrames() == 33, "the deepest branch looks 32 frames back");
    check(model.getModelVersion() == "0.4.0-candidate.7c309be17d770c10", "model version " + model.getModelVersion());
    check(! model.usesCausalEventThresholdProfile(), "no accepted event threshold profile (onset / drums stay experimental)");

    StringArray lines;
    fixture.readLines(lines);
    const char* keys[] = { "low", "mid", "high", "energy", "onset", "bassLikelihood", "drumsLikelihood", "vocalLikelihood", "otherLikelihood" };
    int frames = 0;
    double maxDiff = 0.0;
    String worst;
    int eventMismatches = 0;
    for (const auto& line : lines) {
        if (line.trim().isEmpty()) continue;
        const auto row = JSON::parse(line);
        auto* o = row.getDynamicObject();
        if (o == nullptr || ! o->hasProperty("features")) continue;   // the header line
        if (static_cast<bool>(o->getProperty("discontinuity"))) model.reset();
        std::vector<float> features;
        if (auto* arr = o->getProperty("features").getArray())
            for (const auto& v : *arr) features.push_back(static_cast<float>(static_cast<double>(v)));
        const auto values = model.processFrame(features);
        auto* expected = o->getProperty("values").getDynamicObject();
        if (expected == nullptr) continue;
        const float got[] = { values.low, values.mid, values.high, values.energy, values.onset,
                              values.bassLikelihood, values.drumsLikelihood, values.vocalLikelihood, values.otherLikelihood };
        for (int i = 0; i < 9; ++i) {
            const double e = static_cast<double>(expected->getProperty(keys[i]));
            const double d = std::abs(e - static_cast<double>(got[i]));
            if (d > maxDiff) { maxDiff = d; worst = String(keys[i]) + " at frame " + String(frames); }
        }
        if (static_cast<bool>(expected->getProperty("onsetEvent")) != values.onsetEvent) ++eventMismatches;
        if (static_cast<bool>(expected->getProperty("drumsEvent")) != values.drumsEvent) ++eventMismatches;
        ++frames;
    }
    check(frames >= 100, "the fixture carries the macOS smoke frames (" + String(frames) + ")");
    check(maxDiff <= 2.0e-4, "lanes match the macOS runtime within 2e-4 (max diff " + String(maxDiff, 8) + " " + worst + ")");
    check(eventMismatches == 0, "legacy .45 / .55 event booleans match (" + String(eventMismatches) + " mismatches)");

    // the sequential state clears with reset(): the first frame after a reset equals the very first frame
    model.reset();
    std::vector<float> first;
    for (const auto& line : lines) {
        const auto row = JSON::parse(line);
        auto* o = row.getDynamicObject();
        if (o == nullptr || ! o->hasProperty("features")) continue;
        if (auto* arr = o->getProperty("features").getArray())
            for (const auto& v : *arr) first.push_back(static_cast<float>(static_cast<double>(v)));
        break;
    }
    const auto a = model.processFrame(first);
    model.reset();
    const auto b = model.processFrame(first);
    check(a.low == b.low && a.energy == b.energy && a.onset == b.onset, "reset() clears the GRU state and the front-end history");

    std::cout << "pulsenet_seed31_parity: " << frames << " frames · max |diff| " << String(maxDiff, 8) << (worst.isNotEmpty() ? " (" + worst + ")" : String()) << "\n";
    if (failures == 0) std::cout << "pulsenet_seed31_parity: ok\n";
    return failures == 0 ? 0 : 1;
}
