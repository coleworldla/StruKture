#include "AudioFormatSupport.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <algorithm>
#include <iostream>
#include <memory>

using namespace juce;

namespace
{
struct Args
{
    File queueJson;
    File outRoot;
    File manifestJson;
    File manifestMarkdown;
    double padSeconds = 0.25;
    int limit = 0;
};

DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return obj;
}

var getObjProp(const var& object, const Identifier& key)
{
    if (auto* obj = object.getDynamicObject())
        return obj->getProperty(key);
    return {};
}

String safeSlug(String text)
{
    text = text.toLowerCase().replaceCharacter('.', '_');
    String out;
    for (auto c : text)
    {
        if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))
            out << c;
        else if (out.isNotEmpty() && ! out.endsWithChar('_'))
            out << '_';
    }
    return out.trimCharactersAtEnd("_").substring(0, 72);
}

Args parseArgs(int argc, char** argv)
{
    Args args;
    for (int i = 1; i < argc; ++i)
    {
        const String key(argv[i]);
        const auto next = [&]() -> String {
            if (i + 1 >= argc)
                return {};
            return String(argv[++i]);
        };

        if (key == "--queue")
            args.queueJson = File(next());
        else if (key == "--out-root")
            args.outRoot = File(next());
        else if (key == "--manifest")
            args.manifestJson = File(next());
        else if (key == "--md-out")
            args.manifestMarkdown = File(next());
        else if (key == "--pad-seconds")
            args.padSeconds = jlimit(0.0, 2.0, next().getDoubleValue());
        else if (key == "--limit")
            args.limit = std::max(0, next().getIntValue());
    }
    return args;
}

Array<var>* getReviewRows(var& parsed)
{
    if (auto* obj = parsed.getDynamicObject())
    {
        if (auto* rows = obj->getProperty("signalNoteReviewQueue").getArray())
            return rows;
        if (auto* rows = obj->getProperty("reviewQueue").getArray())
            return rows;
        if (auto* rows = obj->getProperty("rows").getArray())
            return rows;
    }
    return parsed.getArray();
}

AudioBuffer<float> makeMonoClip(AudioFormatReader& reader, int64 startSample, int numSamples)
{
    const auto channels = std::max(1, static_cast<int>(std::min<int64>(reader.numChannels, 2)));
    AudioBuffer<float> source(channels, numSamples);
    source.clear();
    reader.read(&source, 0, numSamples, startSample, true, true);

    AudioBuffer<float> mono(1, numSamples);
    auto* dest = mono.getWritePointer(0);
    FloatVectorOperations::clear(dest, numSamples);

    for (int ch = 0; ch < channels; ++ch)
        FloatVectorOperations::add(dest, source.getReadPointer(ch), numSamples);
    FloatVectorOperations::multiply(dest, 1.0f / static_cast<float>(channels), numSamples);
    return mono;
}

bool writeWavClip(const File& outFile, const AudioBuffer<float>& mono, double sampleRate, String& error)
{
    outFile.deleteFile();
    auto stream = std::unique_ptr<FileOutputStream>(outFile.createOutputStream());
    if (! stream)
    {
        error = "Could not create output stream";
        return false;
    }

    WavAudioFormat wav;
    auto writer = std::unique_ptr<AudioFormatWriter>(
        wav.createWriterFor(stream.get(), sampleRate, 1, 16, {}, 0));
    if (! writer)
    {
        error = "Could not create WAV writer";
        return false;
    }

    stream.release();
    if (! writer->writeFromAudioSampleBuffer(mono, 0, mono.getNumSamples()))
    {
        error = "Could not write WAV samples";
        return false;
    }

    return true;
}

String renderMarkdown(const var& report)
{
    String md;
    md << "# Signal Note Review Clip Manifest\n\n";
    md << "Generated: `" << getObjProp(report, "generatedAt").toString() << "`\n\n";
    md << "## Summary\n\n";
    md << "- queue: `" << getObjProp(report, "queue").toString() << "`\n";
    md << "- outRoot: `" << getObjProp(report, "outRoot").toString() << "`\n";
    md << "- requestedRows: `" << static_cast<int>(getObjProp(report, "requestedRows")) << "`\n";
    md << "- exportedClips: `" << static_cast<int>(getObjProp(report, "exportedClips")) << "`\n";
    md << "- failedRows: `" << static_cast<int>(getObjProp(report, "failedRows")) << "`\n\n";

    md << "## Clips\n\n";
    md << "| # | Lane | Track | Window | Clip | Review Prompt |\n";
    md << "|---:|---|---|---:|---|---|\n";
    if (auto* clips = getObjProp(report, "clips").getArray())
    {
        int i = 1;
        for (const auto& clip : *clips)
        {
            const auto path = getObjProp(clip, "clipRelativePath").toString().isNotEmpty()
                ? getObjProp(clip, "clipRelativePath").toString()
                : getObjProp(clip, "clipPath").toString();
            md << "| " << i++
               << " | " << getObjProp(clip, "lane").toString()
               << " | " << getObjProp(clip, "track").toString()
               << " | " << String(static_cast<double>(getObjProp(clip, "startSec")), 1) << "-"
               << String(static_cast<double>(getObjProp(clip, "endSec")), 1) << "s"
               << " | `" << path << "`"
               << " | " << getObjProp(clip, "reviewPrompt").toString() << " |\n";
        }
    }

    if (auto* failures = getObjProp(report, "failures").getArray(); failures != nullptr && ! failures->isEmpty())
    {
        md << "\n## Failures\n\n";
        for (const auto& failure : *failures)
            md << "- `" << getObjProp(failure, "reviewId").toString() << "`: " << getObjProp(failure, "error").toString() << "\n";
    }

    md << "\n## Review Contract\n\n";
    md << "- Use each clip to fill the matching row in `SIGNAL_NOTE_TRUSTED_LABEL_REVIEW_TEMPLATE_2026-06-23.json`.\n";
    md << "- Preserve `reviewId`, `clipPath`, `audioPath`, `startSec`, `endSec`, and `reviewSignalKeys`.\n";
    md << "- Mark false positives explicitly as reviewed/rejected; do not delete them silently.\n";
    return md;
}
} // namespace

int main(int argc, char** argv)
{
    const auto args = parseArgs(argc, argv);
    if (args.queueJson == File{} || ! args.queueJson.existsAsFile())
    {
        std::cerr << "Missing --queue JSON\n";
        return 2;
    }
    if (args.outRoot == File{})
    {
        std::cerr << "Missing --out-root\n";
        return 2;
    }

    args.outRoot.createDirectory();
    AudioFormatManager formatManager;
    strukture::audio::registerSupportedAudioFormats(formatManager);

    auto parsed = JSON::parse(args.queueJson);
    auto* rows = getReviewRows(parsed);
    if (rows == nullptr)
    {
        std::cerr << "No review rows found in queue JSON\n";
        return 2;
    }

    Array<var> clips;
    Array<var> failures;
    const int requested = args.limit > 0 ? std::min(args.limit, rows->size()) : rows->size();

    for (int i = 0; i < requested; ++i)
    {
        const auto& row = rows->getReference(i);
        const auto reviewId = getObjProp(row, "reviewId").toString();
        const auto lane = getObjProp(row, "lane").toString();
        const auto track = getObjProp(row, "track").toString();
        const auto audioPath = getObjProp(row, "audioPath").toString();
        const double startSec = static_cast<double>(getObjProp(row, "startSec"));
        const double endSec = static_cast<double>(getObjProp(row, "endSec"));
        const auto sourceFile = File(audioPath);

        String error;
        if (! sourceFile.existsAsFile())
        {
            failures.add(var(makeObj({ { "reviewId", reviewId }, { "error", "Audio file missing: " + audioPath } }).get()));
            continue;
        }

        auto reader = strukture::audio::createReaderFor(formatManager, sourceFile);
        if (! reader)
        {
            failures.add(var(makeObj({ { "reviewId", reviewId }, { "error", "Could not open audio reader" } }).get()));
            continue;
        }

        const auto sampleRate = reader->sampleRate > 0.0 ? reader->sampleRate : 44100.0;
        const double paddedStart = std::max(0.0, startSec - args.padSeconds);
        const double paddedEnd = std::min(static_cast<double>(reader->lengthInSamples) / sampleRate, endSec + args.padSeconds);
        const auto startSample = static_cast<int64>(std::floor(paddedStart * sampleRate));
        const auto endSample = static_cast<int64>(std::ceil(paddedEnd * sampleRate));
        const auto numSamples = static_cast<int>(std::max<int64>(1, endSample - startSample));
        auto mono = makeMonoClip(*reader, startSample, numSamples);

        const auto fileName = String::formatted("%02d_%s_%s_%06dms_%s.wav",
                                                i + 1,
                                                safeSlug(lane).toRawUTF8(),
                                                safeSlug(track.fromLastOccurrenceOf("/", false, false)).toRawUTF8(),
                                                static_cast<int>(std::round(startSec * 1000.0)),
                                                safeSlug(reviewId).toRawUTF8());
        const auto outFile = args.outRoot.getChildFile(fileName);
        if (! writeWavClip(outFile, mono, sampleRate, error))
        {
            failures.add(var(makeObj({ { "reviewId", reviewId }, { "error", error } }).get()));
            continue;
        }

        auto clipObj = makeObj({
            { "reviewId", reviewId },
            { "lane", lane },
            { "track", track },
            { "audioPath", audioPath },
            { "clipPath", outFile.getFullPathName() },
            { "clipRelativePath", outFile.getRelativePathFrom(File::getCurrentWorkingDirectory()) },
            { "clipFile", outFile.getFileName() },
            { "startSec", startSec },
            { "endSec", endSec },
            { "paddedStartSec", paddedStart },
            { "paddedEndSec", paddedEnd },
            { "durationSec", paddedEnd - paddedStart },
            { "sampleRate", sampleRate },
            { "reviewSignalKeys", getObjProp(row, "reviewSignalKeys") },
            { "reviewPrompt", getObjProp(row, "reviewPrompt") },
            { "reviewReason", getObjProp(row, "reviewReason") },
        });
        clips.add(var(clipObj.get()));
    }

    auto report = var(makeObj({
        { "schema", "strukture.signal_note_review_clips.v1" },
        { "generatedAt", Time::getCurrentTime().toISO8601(true) },
        { "queue", args.queueJson.getFullPathName() },
        { "outRoot", args.outRoot.getFullPathName() },
        { "padSeconds", args.padSeconds },
        { "requestedRows", requested },
        { "exportedClips", clips.size() },
        { "failedRows", failures.size() },
        { "clips", clips },
        { "failures", failures },
    }).get());

    if (args.manifestJson != File{})
    {
        args.manifestJson.getParentDirectory().createDirectory();
        args.manifestJson.replaceWithText(JSON::toString(report, true), false, false, "\n");
    }
    if (args.manifestMarkdown != File{})
    {
        args.manifestMarkdown.getParentDirectory().createDirectory();
        args.manifestMarkdown.replaceWithText(renderMarkdown(report), false, false, "\n");
    }

    std::cout << JSON::toString(report, true) << "\n";
    return failures.isEmpty() ? 0 : 1;
}
