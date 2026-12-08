#include "analysis/SectionNetFeatures.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <algorithm>
#include <cmath>
#include <iostream>
#include <memory>
#include <vector>

using namespace juce;

namespace
{
constexpr int kDefaultWindowSamples = 3200;

struct Options
{
    File wav;
    File labels;
    File out;
    int windowSamples = kDefaultWindowSamples;
    int maxBeats = 0;
    double maxSeconds = 0.0;
};

void printUsage()
{
    std::cerr
        << "Usage: dump_sectionnet_feature_snapshots --wav <input.wav> --labels <labels.json> --out <snapshot.json> [options]\n"
        << "\nOptions:\n"
        << "  --window-samples <n>  Realtime feature window samples (default 3200)\n"
        << "  --max-beats <n>       Emit only the first n beat vectors\n"
        << "  --max-seconds <sec>   Limit audio and label duration for smoke parity\n";
}

String nextArg(int& index, int argc, char** argv)
{
    if (index + 1 >= argc)
        return {};
    return String(argv[++index]);
}

bool parseArgs(int argc, char** argv, Options& opts)
{
    for (int i = 1; i < argc; ++i)
    {
        const String arg(argv[i]);
        if (arg == "--wav")
            opts.wav = File(nextArg(i, argc, argv));
        else if (arg == "--labels")
            opts.labels = File(nextArg(i, argc, argv));
        else if (arg == "--out")
            opts.out = File(nextArg(i, argc, argv));
        else if (arg == "--window-samples")
            opts.windowSamples = nextArg(i, argc, argv).getIntValue();
        else if (arg == "--max-beats")
            opts.maxBeats = nextArg(i, argc, argv).getIntValue();
        else if (arg == "--max-seconds")
            opts.maxSeconds = nextArg(i, argc, argv).getDoubleValue();
        else if (arg == "--help" || arg == "-h")
        {
            printUsage();
            return false;
        }
        else
        {
            std::cerr << "Unknown argument: " << arg << "\n";
            printUsage();
            return false;
        }
    }

    if (! opts.wav.existsAsFile())
    {
        std::cerr << "Input WAV does not exist: " << opts.wav.getFullPathName() << "\n";
        return false;
    }
    if (! opts.labels.existsAsFile())
    {
        std::cerr << "Section labels JSON does not exist: " << opts.labels.getFullPathName() << "\n";
        return false;
    }
    if (opts.out == File{})
    {
        std::cerr << "--out is required\n";
        return false;
    }
    if (opts.windowSamples <= 0)
    {
        std::cerr << "--window-samples must be positive\n";
        return false;
    }
    return true;
}

var makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return var(obj);
}

std::unique_ptr<AudioFormatReader> createReader(const File& wav)
{
    AudioFormatManager formats;
    formats.registerBasicFormats();
    return std::unique_ptr<AudioFormatReader>(formats.createReaderFor(wav));
}

double safeDouble(const var& value, double fallback = 0.0)
{
    if (value.isVoid() || value.isUndefined())
        return fallback;
    const double out = static_cast<double>(value);
    return std::isfinite(out) ? out : fallback;
}

var getProperty(const var& object, const Identifier& key)
{
    auto* obj = object.getDynamicObject();
    return obj != nullptr ? obj->getProperty(key) : var();
}

std::vector<float> readMono(AudioFormatReader& reader, double maxSeconds)
{
    int64 samplesToRead = static_cast<int64>(reader.lengthInSamples);
    if (maxSeconds > 0.0 && std::isfinite(maxSeconds))
        samplesToRead = std::min(samplesToRead, static_cast<int64>(std::floor(maxSeconds * reader.sampleRate)));

    AudioBuffer<float> buffer(static_cast<int>(reader.numChannels), static_cast<int>(samplesToRead));
    buffer.clear();
    reader.read(&buffer, 0, static_cast<int>(samplesToRead), 0, true, true);

    std::vector<float> mono(static_cast<size_t>(samplesToRead), 0.0f);
    const int channels = std::max(1, buffer.getNumChannels());
    for (int64 sample = 0; sample < samplesToRead; ++sample)
    {
        double sum = 0.0;
        for (int ch = 0; ch < channels; ++ch)
            sum += buffer.getSample(ch, static_cast<int>(sample));
        mono[static_cast<size_t>(sample)] = static_cast<float>(sum / static_cast<double>(channels));
    }
    return mono;
}

double estimateBpm(const var& labels, double fallback = 120.0)
{
    const double bpm = safeDouble(getProperty(labels, "bpm"), 0.0);
    if (bpm > 0.0)
        return bpm;

    auto sections = getProperty(labels, "sections");
    auto* rows = sections.getArray();
    if (rows == nullptr)
        return fallback;

    std::vector<double> estimates;
    for (const auto& row : *rows)
    {
        const double startSec = safeDouble(getProperty(row, "startSec"), -1.0);
        const double endSec = safeDouble(getProperty(row, "endSec"), -1.0);
        const double startBeat = safeDouble(getProperty(row, "startBeat"), std::numeric_limits<double>::quiet_NaN());
        const double endBeat = safeDouble(getProperty(row, "endBeat"), std::numeric_limits<double>::quiet_NaN());
        if (endSec > startSec && std::isfinite(startBeat) && std::isfinite(endBeat) && endBeat > startBeat)
            estimates.push_back(((endBeat - startBeat) / (endSec - startSec)) * 60.0);
    }
    if (estimates.empty())
        return fallback;
    std::sort(estimates.begin(), estimates.end());
    return estimates[estimates.size() / 2];
}

std::vector<double> beatGrid(double durationSec, double bpm, int maxBeats)
{
    const double secondsPerBeat = 60.0 / std::max(1.0, bpm);
    const int count = std::max(1, static_cast<int>(std::floor(durationSec / secondsPerBeat)));
    std::vector<double> beats;
    for (int index = 0; index < count; ++index)
    {
        const double timeSec = static_cast<double>(index) * secondsPerBeat;
        if (timeSec >= durationSec)
            break;
        beats.push_back(std::round(timeSec * 1000000.0) / 1000000.0);
        if (maxBeats > 0 && static_cast<int>(beats.size()) >= maxBeats)
            break;
    }
    return beats;
}

Array<var> numberArray(const std::vector<double>& values)
{
    Array<var> out;
    for (const auto value : values)
        out.add(value);
    return out;
}
} // namespace

int main(int argc, char** argv)
{
    Options opts;
    if (! parseArgs(argc, argv, opts))
        return 1;

    auto reader = createReader(opts.wav);
    if (reader == nullptr)
    {
        std::cerr << "Could not open WAV: " << opts.wav.getFullPathName() << "\n";
        return 1;
    }

    const auto labels = JSON::parse(opts.labels);
    if (! labels.isObject())
    {
        std::cerr << "Could not parse labels JSON: " << opts.labels.getFullPathName() << "\n";
        return 1;
    }

    auto mono = readMono(*reader, opts.maxSeconds);
    const double sampleRate = reader->sampleRate;
    double durationSec = safeDouble(getProperty(labels, "durationSec"), mono.size() / sampleRate);
    if (opts.maxSeconds > 0.0 && std::isfinite(opts.maxSeconds))
        durationSec = std::min(durationSec, opts.maxSeconds);
    const double bpm = estimateBpm(labels);
    const auto beats = beatGrid(durationSec, bpm, opts.maxBeats);

    strukture::sectionnet::FeatureSequence sequence;
    const auto featureResult = strukture::sectionnet::SectionNetFeatureBuilder::buildFromAudio(
        mono, sampleRate, beats, durationSec, 4, sequence, opts.windowSamples);
    if (featureResult.failed())
    {
        std::cerr << featureResult.getErrorMessage() << "\n";
        return 1;
    }

    Array<var> beatRows;
    Array<var> featureRows;
    Array<var> sectionNetFeatureRows;
    Array<var> beatTimes;
    for (size_t index = 0; index < beats.size(); ++index)
    {
        const double beatTime = beats[index];
        const double nextBeat = index + 1 < beats.size() ? beats[index + 1] : beatTime + (60.0 / std::max(1.0, bpm));
        const double endTime = std::min(durationSec, nextBeat);

        std::vector<double> baseFeatures(sequence.baseFeatures[index].begin(), sequence.baseFeatures[index].end());
        std::vector<double> sectionNetFeatures(sequence.features[index].begin(), sequence.features[index].end());

        beatTimes.add(beatTime);
        featureRows.add(numberArray(baseFeatures));
        sectionNetFeatureRows.add(numberArray(sectionNetFeatures));
        beatRows.add(makeObj({
            { "beatIndex", static_cast<double>(index) },
            { "timeSec", beatTime },
            { "endSec", endTime },
            { "features", numberArray(baseFeatures) },
            { "sectionNetFeatures", numberArray(sectionNetFeatures) },
        }));
    }

    Array<var> featureNames;
    for (const auto* name : strukture::sectionnet::SectionNetFeatureBuilder::baseFeatureNames())
        featureNames.add(name);
    Array<var> sectionNetFeatureNames;
    for (const auto* name : strukture::sectionnet::SectionNetFeatureBuilder::featureNames())
        sectionNetFeatureNames.add(name);

    auto report = makeObj({
        { "schema", "strukture.sectionnet.feature_snapshot.v2" },
        { "sourceAudio", opts.wav.getFullPathName() },
        { "sourceLabels", opts.labels.getFullPathName() },
        { "sampleRate", sampleRate },
        { "durationSec", durationSec },
        { "bpm", bpm },
        { "windowSamples", opts.windowSamples },
        { "featureNames", featureNames },
        { "sectionNetFeatureNames", sectionNetFeatureNames },
        { "beats", beatTimes },
        { "features", featureRows },
        { "sectionNetFeatures", sectionNetFeatureRows },
        { "records", beatRows },
        { "summary", makeObj({
            { "beatCount", static_cast<double>(beats.size()) },
            { "featureDim", 18.0 },
            { "sectionNetFeatureDim", 35.0 },
            { "realtimeWindowCount", static_cast<double>(sequence.realtimeFrames.size()) },
        }) },
    });

    opts.out.getParentDirectory().createDirectory();
    opts.out.replaceWithText(JSON::toString(report, true) + "\n");

    std::cout << JSON::toString(makeObj({
        { "ok", true },
        { "out", opts.out.getFullPathName() },
        { "beatCount", static_cast<double>(beats.size()) },
    }), true) << "\n";
    return 0;
}
