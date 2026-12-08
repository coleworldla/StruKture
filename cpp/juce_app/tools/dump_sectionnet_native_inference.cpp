#include "analysis/SectionNetNativeModel.h"

#include <juce_core/juce_core.h>

#include <cmath>
#include <iostream>
#include <vector>

namespace
{
struct Options
{
    juce::File model;
    juce::File record;
    juce::File out;
};

juce::String nextArg(int& index, int argc, char** argv)
{
    if (index + 1 >= argc)
        return {};
    return juce::String(argv[++index]);
}

bool parseArgs(int argc, char** argv, Options& options)
{
    for (int index = 1; index < argc; ++index)
    {
        const juce::String argument(argv[index]);
        if (argument == "--model")
            options.model = juce::File(nextArg(index, argc, argv));
        else if (argument == "--record")
            options.record = juce::File(nextArg(index, argc, argv));
        else if (argument == "--out")
            options.out = juce::File(nextArg(index, argc, argv));
        else
            return false;
    }
    return options.model.existsAsFile() && options.record.existsAsFile() && options.out != juce::File{};
}

juce::var property(const juce::var& value, const char* key)
{
    if (auto* object = value.getDynamicObject())
        return object->getProperty(key);
    return {};
}

bool readDoubles(const juce::var& value, std::vector<double>& out)
{
    auto* array = value.getArray();
    if (array == nullptr || array->isEmpty())
        return false;
    out.clear();
    out.reserve(static_cast<size_t>(array->size()));
    for (const auto& item : *array)
    {
        if (! item.isDouble() && ! item.isInt() && ! item.isInt64())
            return false;
        const double number = static_cast<double>(item);
        if (! std::isfinite(number))
            return false;
        out.push_back(number);
    }
    return true;
}

bool readFeatures(const juce::var& value, std::vector<std::vector<float>>& out)
{
    auto* rows = value.getArray();
    if (rows == nullptr || rows->isEmpty())
        return false;
    out.clear();
    out.reserve(static_cast<size_t>(rows->size()));
    for (const auto& row : *rows)
    {
        std::vector<double> values;
        if (! readDoubles(row, values))
            return false;
        std::vector<float> converted;
        converted.reserve(values.size());
        for (const auto itemValue : values)
        {
            const float number = static_cast<float>(itemValue);
            if (! std::isfinite(static_cast<double>(number)))
                return false;
            converted.push_back(number);
        }
        out.push_back(std::move(converted));
    }
    return true;
}

juce::var object(std::initializer_list<std::pair<juce::Identifier, juce::var>> values)
{
    auto result = new juce::DynamicObject();
    for (const auto& [key, value] : values)
        result->setProperty(key, value);
    return juce::var(result);
}
} // namespace

int main(int argc, char** argv)
{
    Options options;
    if (! parseArgs(argc, argv, options))
    {
        std::cerr << "Usage: dump_sectionnet_native_inference --model <model.json> --record <record.json> --out <out.json>\n";
        return 2;
    }

    const auto record = juce::JSON::parse(options.record);
    if (! record.isObject()
        || property(record, "schema").toString() != strukture::sectionnet::SectionNetNativeModel::kRecordSchema)
    {
        std::cerr << "Record must use the SectionNet v2 beat-record schema\n";
        return 1;
    }

    std::vector<double> beats;
    std::vector<std::vector<float>> features;
    if (! readDoubles(property(record, "beats"), beats)
        || ! readFeatures(property(record, "features"), features)
        || beats.size() != features.size())
    {
        std::cerr << "Record beats/features are malformed\n";
        return 1;
    }

    const double durationSec = static_cast<double>(property(record, "durationSec"));
    if (! std::isfinite(durationSec) || durationSec <= 0.0)
    {
        std::cerr << "Record durationSec is invalid\n";
        return 1;
    }

    strukture::sectionnet::SectionNetNativeModel model;
    if (const auto result = model.loadFromFile(options.model); result.failed())
    {
        std::cerr << result.getErrorMessage() << "\n";
        return 1;
    }

    strukture::sectionnet::SectionNetInference inference;
    if (const auto result = model.infer(features, beats, durationSec, inference); result.failed())
    {
        std::cerr << result.getErrorMessage() << "\n";
        return 1;
    }

    const auto report = object({
        { "schema", "strukture.sectionnet.native_inference_dump.v1" },
        { "recordId", property(record, "recordId") },
        { "song", property(record, "song") },
        { "featureRows", static_cast<int>(features.size()) },
        { "modelId", model.getModelId() },
        { "modelVersion", model.getModelVersion() },
        { "modelSha256", model.getSourceSha256() },
        { "inference", inference.toVar(model.getModelId(), model.getModelVersion(), model.getRuntimeStatus(),
                                         "redacted://sectionnet.native.json", model.getSourceSha256()) },
    });

    options.out.getParentDirectory().createDirectory();
    if (! options.out.replaceWithText(juce::JSON::toString(report, true) + "\n"))
    {
        std::cerr << "Could not write native inference output\n";
        return 1;
    }
    std::cout << "PASS sectionnet native inference dump rows=" << features.size() << "\n";
    return 0;
}
