#include "StemArtifactPostprocessor.h"
#include "AtomicFileWrite.h"

#include "NativeHelperJobService.h"

#include <juce_audio_basics/juce_audio_basics.h>

#include <algorithm>
#include <cmath>
#include <memory>
#include <vector>

using namespace juce;

namespace strukture::stems
{
namespace
{
DynamicObject::Ptr object(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto result = new DynamicObject();
    for (const auto& property : props)
        result->setProperty(property.first, property.second);
    return result;
}

String relativePathFrom(const File& file, const File& root)
{
    const auto path = file.getFullPathName();
    auto prefix = root.getFullPathName();
    if (! prefix.endsWithChar(File::getSeparatorChar()))
        prefix << File::getSeparatorString();
    return path.startsWith(prefix)
        ? path.substring(prefix.length()).replaceCharacter('\\', '/')
        : path;
}

bool isAudioFile(const File& file)
{
    const auto extension = file.getFileExtension().toLowerCase();
    return extension == ".wav" || extension == ".flac" || extension == ".aif"
        || extension == ".aiff" || extension == ".mp3" || extension == ".m4a"
        || extension == ".ogg";
}

struct AudioIdentity
{
    bool readable = false;
    double sampleRate = 0.0;
    int channels = 0;
    int64 lengthSamples = 0;
    double durationSeconds = 0.0;
};

AudioIdentity inspectAudio(AudioFormatManager& formats, const File& file)
{
    AudioIdentity result;
    std::unique_ptr<AudioFormatReader> reader(formats.createReaderFor(file));
    if (! reader)
        return result;
    result.readable = reader->sampleRate > 0.0 && reader->lengthInSamples > 0 && reader->numChannels > 0;
    result.sampleRate = reader->sampleRate;
    result.channels = static_cast<int>(reader->numChannels);
    result.lengthSamples = reader->lengthInSamples;
    result.durationSeconds = result.sampleRate > 0.0
        ? static_cast<double>(result.lengthSamples) / result.sampleRate
        : 0.0;
    return result;
}

Array<File> canonicalAudioCandidates(const File& directory)
{
    Array<File> candidates;
    directory.findChildFiles(candidates, File::findFiles, true);
    std::sort(candidates.begin(), candidates.end(), [](const File& left, const File& right) {
        return left.getFullPathName() < right.getFullPathName();
    });
    return candidates;
}

bool normalizeWaveFile(AudioFormatManager& formats,
                       const File& file,
                       const AudioIdentity& target,
                       String& error,
                       std::function<bool()> shouldCancel)
{
    if (shouldCancel && shouldCancel())
    {
        error = "cancelled before stem normalization";
        return false;
    }
    if (! file.hasFileExtension("wav"))
    {
        error = "format normalization currently requires a WAV separator output: " + file.getFileName();
        return false;
    }

    std::unique_ptr<AudioFormatReader> reader(formats.createReaderFor(file));
    if (! reader)
    {
        error = "generated stem is not readable before normalization: " + file.getFileName();
        return false;
    }
    const auto inputChannels = static_cast<int>(reader->numChannels);
    if (! isPositiveAndBelow(inputChannels, 3) || ! isPositiveAndBelow(target.channels, 3))
    {
        error = "stem normalization supports mono and stereo channel layouts only: " + file.getFileName();
        return false;
    }

    constexpr int blockSize = 4096;
    // "vocals.wav" -> "vocals.1a2b3c4d.tmp": a long song folder puts the stems close to Windows' 260-character path
    // limit, so the temporary file beside a stem adds as few characters as it can (9). The folder is the job's own.
    const auto temporary = file.getSiblingFile(
        file.getFileNameWithoutExtension() + "." + Uuid().toString().removeCharacters("-").substring(0, 8) + ".tmp");
    temporary.deleteFile();

    WavAudioFormat wav;
    std::unique_ptr<FileOutputStream> stream(temporary.createOutputStream());
    if (! stream || stream->failedToOpen())
    {
        error = "could not create temporary normalized stem: " + file.getFileName();
        temporary.deleteFile();
        return false;
    }
    std::unique_ptr<AudioFormatWriter> writer(wav.createWriterFor(
        stream.release(), target.sampleRate, static_cast<unsigned int>(target.channels), 24, {}, 0));
    if (! writer)
    {
        error = "could not create normalized WAV writer: " + file.getFileName();
        temporary.deleteFile();
        return false;
    }

    const auto inputSampleRate = reader->sampleRate;
    AudioFormatReaderSource readerSource(reader.release(), true);
    ResamplingAudioSource resampler(&readerSource, false, inputChannels);
    resampler.setResamplingRatio(inputSampleRate / target.sampleRate);
    resampler.prepareToPlay(blockSize, target.sampleRate);

    AudioBuffer<float> resampled(inputChannels, blockSize);
    AudioBuffer<float> normalized(target.channels, blockSize);
    bool succeeded = true;
    for (int64 position = 0; position < target.lengthSamples; position += blockSize)
    {
        if (shouldCancel && shouldCancel())
        {
            error = "cancelled while normalizing stem audio";
            succeeded = false;
            break;
        }

        const auto count = static_cast<int>(jmin<int64>(blockSize, target.lengthSamples - position));
        resampled.clear();
        AudioSourceChannelInfo sourceInfo(&resampled, 0, count);
        resampler.getNextAudioBlock(sourceInfo);

        normalized.clear();
        if (inputChannels == target.channels)
        {
            for (int channel = 0; channel < target.channels; ++channel)
                normalized.copyFrom(channel, 0, resampled, channel, 0, count);
        }
        else if (target.channels == 1)
        {
            const auto gain = 1.0f / static_cast<float>(inputChannels);
            for (int channel = 0; channel < inputChannels; ++channel)
                normalized.addFrom(0, 0, resampled, channel, 0, count, gain);
        }
        else
        {
            jassert(inputChannels == 1 && target.channels == 2);
            for (int channel = 0; channel < target.channels; ++channel)
                normalized.copyFrom(channel, 0, resampled, 0, 0, count);
        }

        if (! writer->writeFromAudioSampleBuffer(normalized, 0, count))
        {
            error = "failed while writing normalized stem audio: " + file.getFileName();
            succeeded = false;
            break;
        }
    }

    resampler.releaseResources();
    writer.reset();
    if (! succeeded || (shouldCancel && shouldCancel()))
    {
        if (error.isEmpty())
            error = "cancelled before normalized stem promotion";
        temporary.deleteFile();
        return false;
    }
    if (! temporary.replaceFileIn(file))
    {
        error = "could not atomically replace normalized stem: " + file.getFileName();
        temporary.deleteFile();
        return false;
    }
    return true;
}
} // namespace

String stemKeyForFileName(const String& fileName)
{
    const auto name = fileName.toLowerCase();
    // DeFormer's parts of OTHER are files of exactly these names; "e_guitar" is not Demucs' "guitar"
    for (const auto* part : { "e_guitar", "ac_guitar", "piano", "keys", "strings", "wind", "pitched_perc", "sitar", "sfx" })
        if (name.upToLastOccurrenceOf(".", false, false) == part) return part;
    if (name.contains("no_vocals") || name.contains("no vocals") || name.contains("instrumental") || name.contains("accompaniment"))
        return "instrumental";
    if (name.contains("vocal") || name.contains("voice") || name.contains("vox")) return "vocals";
    if (name.contains("drum")) return "drums";
    if (name.contains("guitar")) return "guitar";
    if (name.contains("piano")) return "piano";
    if (name.contains("bass")) return "bass";
    if (name.contains("other")) return "other";
    return {};
}

StemNormalizationResult StemArtifactPostprocessor::normalizeSeparatedOutputs(
    const File& sourceFile,
    const File& separatedDirectory,
    const StringArray& requiredStems,
    std::function<bool()> shouldCancel)
{
    StemNormalizationResult result;
    if (shouldCancel && shouldCancel())
    {
        result.error = "cancelled before stem normalization";
        return result;
    }
    if (! separatedDirectory.isDirectory())
    {
        result.error = "job-private separated output directory is missing";
        return result;
    }

    AudioFormatManager formats;
    formats.registerBasicFormats();
    const auto source = inspectAudio(formats, sourceFile);
    if (! source.readable)
    {
        result.error = "packaged source audio is not readable for stem normalization";
        return result;
    }
    if (! isPositiveAndBelow(source.channels, 3))
    {
        result.error = "stem normalization supports mono and stereo staged sources only";
        return result;
    }
    result.targetSampleRate = source.sampleRate;
    result.targetChannels = source.channels;
    result.targetLengthSamples = source.lengthSamples;

    const auto candidates = canonicalAudioCandidates(separatedDirectory);
    const auto frameTolerance = jmax<int64>(4, static_cast<int64>(std::round(source.sampleRate * 0.01)));
    const auto durationTolerance = static_cast<double>(frameTolerance) / source.sampleRate;
    bool foundCanonicalStem = false;
    for (const auto& file : candidates)
    {
        if (shouldCancel && shouldCancel())
        {
            result.error = "cancelled during stem normalization";
            return result;
        }
        if (! isAudioFile(file) || stemKeyForFileName(file.getFileName()).isEmpty())
            continue;

        foundCanonicalStem = true;
        const auto identity = inspectAudio(formats, file);
        if (! identity.readable)
        {
            result.error = "generated stem is not readable: " + file.getFileName();
            return result;
        }
        if (std::abs(identity.durationSeconds - source.durationSeconds) > durationTolerance)
        {
            result.error = "generated stem duration does not align with source before normalization: " + file.getFileName();
            return result;
        }
        if (std::abs(identity.sampleRate - source.sampleRate) <= 0.5
            && identity.channels == source.channels
            && identity.lengthSamples == source.lengthSamples)
            continue;

        String normalizationError;
        if (! normalizeWaveFile(formats, file, source, normalizationError, shouldCancel))
        {
            result.error = normalizationError;
            return result;
        }
        ++result.normalizedFileCount;
    }
    if (! foundCanonicalStem)
    {
        result.error = "no canonical stem artifacts were found before promotion";
        return result;
    }

    // Strictly re-open the normalized bytes before the directory can be moved
    // out of job-private staging. NativeStemSeparator runs process() again after
    // promotion to protect the final artifact/manifest boundary as well.
    StringArray seen;
    for (const auto& file : candidates)
    {
        if (shouldCancel && shouldCancel())
        {
            result.error = "cancelled during normalized stem validation";
            return result;
        }
        if (! isAudioFile(file))
            continue;
        const auto stemKey = stemKeyForFileName(file.getFileName());
        if (stemKey.isEmpty() || seen.contains(stemKey))
            continue;
        const auto identity = inspectAudio(formats, file);
        if (! identity.readable
            || std::abs(identity.sampleRate - source.sampleRate) > 0.5
            || identity.channels != source.channels
            || identity.lengthSamples != source.lengthSamples)
        {
            result.error = "normalized stem does not match staged source identity: " + file.getFileName();
            return result;
        }
        seen.add(stemKey);
    }
    for (const auto& required : requiredStems)
    {
        if (! seen.contains(required.toLowerCase()))
        {
            result.error = "required stem is missing before promotion: " + required;
            return result;
        }
    }

    result.ok = true;
    return result;
}

bool StemArtifactPostprocessor::writeJsonAtomic(const File& file, const var& value)
{
    file.getParentDirectory().createDirectory();
    return strukture::fs::replaceFileWithText(file, JSON::toString(value, true) + "\n").wasOk();
}

bool StemArtifactPostprocessor::writePeakCache(const File& audioFile,
                                               const File& cacheFile,
                                               int bucketCount,
                                               String& error,
                                               std::function<bool()> shouldCancel)
{
    AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<AudioFormatReader> reader(formats.createReaderFor(audioFile));
    if (! reader)
    {
        error = "audio file is not readable";
        return false;
    }
    bucketCount = jlimit(64, 8192, bucketCount);
    Array<var> minimums;
    Array<var> maximums;
    const auto framesPerBucket = jmax<int64>(1, (reader->lengthInSamples + bucketCount - 1) / bucketCount);
    AudioBuffer<float> buffer(jmax(1, static_cast<int>(reader->numChannels)), 4096);
    for (int bucket = 0; bucket < bucketCount; ++bucket)
    {
        if (shouldCancel && shouldCancel())
        {
            error = "cancelled while building peak cache";
            return false;
        }
        const auto bucketStart = static_cast<int64>(bucket) * framesPerBucket;
        if (bucketStart >= reader->lengthInSamples)
        {
            minimums.add(0.0);
            maximums.add(0.0);
            continue;
        }
        const auto bucketEnd = jmin(reader->lengthInSamples, bucketStart + framesPerBucket);
        float minimum = 1.0f;
        float maximum = -1.0f;
        for (auto position = bucketStart; position < bucketEnd;)
        {
            if (shouldCancel && shouldCancel())
            {
                error = "cancelled while reading peak-cache audio";
                return false;
            }
            const auto count = static_cast<int>(jmin<int64>(buffer.getNumSamples(), bucketEnd - position));
            buffer.clear();
            if (! reader->read(&buffer, 0, count, position, true, true))
            {
                error = "failed while reading peak-cache audio";
                return false;
            }
            for (int channel = 0; channel < buffer.getNumChannels(); ++channel)
            {
                const auto range = buffer.findMinMax(channel, 0, count);
                minimum = jmin(minimum, range.getStart());
                maximum = jmax(maximum, range.getEnd());
            }
            position += count;
        }
        minimums.add(static_cast<double>(minimum));
        maximums.add(static_cast<double>(maximum));
    }
    const auto payload = var(object({
        { "schema", "strukture.waveform_peaks.v1" },
        { "audioPath", audioFile.getFullPathName() },
        { "audioSha256", helpers::NativeHelperJobService::sha256File(audioFile) },
        { "sampleRate", reader->sampleRate },
        { "channels", static_cast<int>(reader->numChannels) },
        { "frameCount", static_cast<double>(reader->lengthInSamples) },
        { "bucketCount", bucketCount },
        { "minimums", var(minimums) },
        { "maximums", var(maximums) }
    }).get());
    if (! writeJsonAtomic(cacheFile, payload))
    {
        error = "could not write atomic peak cache";
        return false;
    }
    return true;
}

bool StemArtifactPostprocessor::renderComplement(const Array<File>& nonVocalStems,
                                                 const File& outputFile,
                                                 String& error,
                                                 float* appliedGain,
                                                 std::function<bool()> shouldCancel)
{
    if (appliedGain != nullptr)
        *appliedGain = 1.0f;
    if (nonVocalStems.isEmpty())
    {
        error = "no non-vocal stems were available";
        return false;
    }
    AudioFormatManager formats;
    formats.registerBasicFormats();
    std::vector<std::unique_ptr<AudioFormatReader>> readers;
    double sampleRate = 0.0;
    int channels = 0;
    int64 lengthSamples = 0;
    for (const auto& file : nonVocalStems)
    {
        std::unique_ptr<AudioFormatReader> reader(formats.createReaderFor(file));
        if (! reader)
        {
            error = "complement input is not readable: " + file.getFileName();
            return false;
        }
        if (sampleRate == 0.0)
        {
            sampleRate = reader->sampleRate;
            channels = static_cast<int>(reader->numChannels);
            lengthSamples = reader->lengthInSamples;
        }
        if (std::abs(reader->sampleRate - sampleRate) > 0.5
            || static_cast<int>(reader->numChannels) != channels
            || std::abs(reader->lengthInSamples - lengthSamples) > static_cast<int64>(sampleRate * 0.05))
        {
            error = "complement inputs do not share sample rate, channels, and duration";
            return false;
        }
        readers.push_back(std::move(reader));
    }

    constexpr int blockSize = 4096;
    AudioBuffer<float> sumBuffer(channels, blockSize);
    AudioBuffer<float> readBuffer(channels, blockSize);
    float peak = 0.0f;
    for (int64 position = 0; position < lengthSamples; position += blockSize)
    {
        if (shouldCancel && shouldCancel())
        {
            error = "cancelled while scanning complement inputs";
            return false;
        }
        const auto count = static_cast<int>(jmin<int64>(blockSize, lengthSamples - position));
        sumBuffer.clear();
        for (const auto& reader : readers)
        {
            readBuffer.clear();
            if (! reader->read(&readBuffer, 0, count, position, true, true))
            {
                error = "failed while scanning complement input audio";
                return false;
            }
            for (int channel = 0; channel < channels; ++channel)
                sumBuffer.addFrom(channel, 0, readBuffer, channel, 0, count);
        }
        for (int channel = 0; channel < channels; ++channel)
            peak = jmax(peak, sumBuffer.getMagnitude(channel, 0, count));
    }
    const auto gain = peak > 0.99f ? 0.99f / peak : 1.0f;
    if (appliedGain != nullptr)
        *appliedGain = gain;
    outputFile.getParentDirectory().createDirectory();
    const auto temporary = strukture::fs::temporaryBeside(outputFile);
    WavAudioFormat wav;
    std::unique_ptr<FileOutputStream> stream(temporary.createOutputStream());
    if (! stream || stream->failedToOpen())
    {
        error = "could not create complement output";
        return false;
    }
    std::unique_ptr<AudioFormatWriter> writer(wav.createWriterFor(stream.release(), sampleRate,
                                                                  static_cast<unsigned int>(channels), 24, {}, 0));
    if (! writer)
    {
        error = "could not create complement WAV writer";
        temporary.deleteFile();
        return false;
    }
    for (int64 position = 0; position < lengthSamples; position += blockSize)
    {
        if (shouldCancel && shouldCancel())
        {
            error = "cancelled while rendering complement";
            writer.reset();
            temporary.deleteFile();
            return false;
        }
        const auto count = static_cast<int>(jmin<int64>(blockSize, lengthSamples - position));
        sumBuffer.clear();
        for (const auto& reader : readers)
        {
            readBuffer.clear();
            if (! reader->read(&readBuffer, 0, count, position, true, true))
            {
                error = "failed while rendering complement input audio";
                writer.reset();
                temporary.deleteFile();
                return false;
            }
            for (int channel = 0; channel < channels; ++channel)
                sumBuffer.addFrom(channel, 0, readBuffer, channel, 0, count, gain);
        }
        if (! writer->writeFromAudioSampleBuffer(sumBuffer, 0, count))
        {
            error = "failed while writing complement WAV";
            writer.reset();
            temporary.deleteFile();
            return false;
        }
    }
    writer.reset();
    if (! temporary.replaceFileIn(outputFile))
    {
        error = "could not atomically promote complement WAV";
        temporary.deleteFile();
        return false;
    }
    return true;
}

PostprocessResult StemArtifactPostprocessor::process(const File& sourceFile,
                                                     const File& stemsDirectory,
                                                     const File& trackDirectory,
                                                     const File& assetsRoot,
                                                     const String& jobId,
                                                     const String& trackId,
                                                     const String& backend,
                                                     const String& model,
                                                     const StringArray& requiredStems,
                                                     const String& modelSha256,
                                                     bool modelIdentityVerified,
                                                     const String& engineVersion,
                                                     std::function<bool()> shouldCancel)
{
    PostprocessResult result;
    if (shouldCancel && shouldCancel())
    {
        result.error = "cancelled before stem postprocessing";
        return result;
    }
    AudioFormatManager formats;
    formats.registerBasicFormats();
    const auto source = inspectAudio(formats, sourceFile);
    if (! source.readable)
    {
        result.error = "packaged source audio is not readable";
        return result;
    }

    Array<File> candidates;
    stemsDirectory.findChildFiles(candidates, File::findFiles, true);
    std::sort(candidates.begin(), candidates.end(), [](const File& left, const File& right) {
        return left.getFullPathName() < right.getFullPathName();
    });
    StringArray seen;
    Array<var> artifacts;
    Array<File> nonVocalStems;
    const auto waveformsDirectory = trackDirectory.getChildFile("waveforms");
    waveformsDirectory.createDirectory();
    constexpr int64 frameTolerance = 0;
    constexpr double durationTolerance = 0.0;
    for (const auto& file : candidates)
    {
        if (shouldCancel && shouldCancel())
        {
            result.error = "cancelled during stem validation";
            return result;
        }
        if (! isAudioFile(file))
            continue;
        const auto stemKey = stemKeyForFileName(file.getFileName());
        if (stemKey.isEmpty() || seen.contains(stemKey))
            continue;
        const auto identity = inspectAudio(formats, file);
        if (! identity.readable)
        {
            result.error = "generated stem is not readable: " + file.getFileName();
            return result;
        }
        if (std::abs(identity.sampleRate - source.sampleRate) > 0.5)
        {
            result.error = "generated stem sample rate does not match source: " + file.getFileName();
            return result;
        }
        if (identity.channels != source.channels)
        {
            result.error = "generated stem channel count does not match source: " + file.getFileName();
            return result;
        }
        if (identity.lengthSamples != source.lengthSamples)
        {
            result.error = "generated stem duration does not align with source: " + file.getFileName();
            return result;
        }
        const auto hash = helpers::NativeHelperJobService::sha256File(file);
        if (hash.isEmpty())
        {
            result.error = "could not hash generated stem: " + file.getFileName();
            return result;
        }
        const auto peakFile = waveformsDirectory.getChildFile(jobId + "_" + stemKey + ".peaks.json");
        String peakError;
        if (! writePeakCache(file, peakFile, 2048, peakError, shouldCancel))
        {
            result.error = "peak cache failed for " + stemKey + ": " + peakError;
            return result;
        }
        seen.add(stemKey);
        // a stem beyond the required ones is a part of one of them (DeFormer's nine are all in OTHER): not counted twice
        if (stemKey != "vocals" && stemKey != "instrumental" && requiredStems.contains(stemKey))
            nonVocalStems.add(file);
        result.outputFiles.add(file);
        result.outputFiles.add(peakFile);
        artifacts.add(var(object({
            { "stem", stemKey },
            { "path", file.getFullPathName() },
            { "relativePath", relativePathFrom(file, assetsRoot) },
            { "bytes", static_cast<double>(file.getSize()) },
            { "sha256", hash },
            { "sampleRate", identity.sampleRate },
            { "channels", identity.channels },
            { "durationSec", identity.durationSeconds },
            { "peakCachePath", peakFile.getFullPathName() },
            { "peakCacheRelativePath", relativePathFrom(peakFile, assetsRoot) }
        }).get()));
    }
    for (const auto& required : requiredStems)
    {
        if (! seen.contains(required))
        {
            result.error = "required stem is missing: " + required;
            return result;
        }
    }
    if (artifacts.isEmpty())
    {
        result.error = "no canonical stem artifacts were found";
        return result;
    }

    var complement;
    if (seen.contains("instrumental"))
    {
        complement = var(object({
            { "kind", "vocals_excluded" },
            { "materialized", false },
            { "sourceStem", "instrumental" },
            { "recipe", "existing_separator_output" }
        }).get());
    }
    else if (! nonVocalStems.isEmpty())
    {
        const auto complementFile = trackDirectory.getChildFile("exports").getChildFile(jobId + "_instrumental.wav");
        String complementError;
        float complementGain = 1.0f;
        if (! renderComplement(nonVocalStems, complementFile, complementError, &complementGain, shouldCancel))
        {
            result.error = "vocal-excluded complement failed: " + complementError;
            return result;
        }
        result.outputFiles.add(complementFile);
        complement = var(object({
            { "kind", "vocals_excluded" },
            { "materialized", true },
            { "path", complementFile.getFullPathName() },
            { "relativePath", relativePathFrom(complementFile, assetsRoot) },
            { "bytes", static_cast<double>(complementFile.getSize()) },
            { "sha256", helpers::NativeHelperJobService::sha256File(complementFile) },
            { "recipe", "sum_non_vocal_stems_peak_safe" },
            { "correctionApplied", complementGain < 0.999999f },
            { "gainApplied", complementGain }
        }).get());
    }

    Array<var> required;
    if (shouldCancel && shouldCancel())
    {
        result.error = "cancelled before stem manifest promotion";
        return result;
    }
    for (const auto& stem : requiredStems)
        required.add(stem);
    const auto manifest = var(object({
        { "schema", "strukture.stems.manifest.v1" },
        { "jobId", jobId },
        { "trackId", trackId },
        { "createdAt", Time::getCurrentTime().toISO8601(true) },
        { "state", "complete" },
        { "backend", backend },
        { "engineVersion", engineVersion },
        { "model", model },
        { "modelSha256", modelSha256 },
        { "modelIdentityVerified", modelIdentityVerified },
        { "source", var(object({
            { "path", sourceFile.getFullPathName() },
            { "relativePath", relativePathFrom(sourceFile, assetsRoot) },
            { "bytes", static_cast<double>(sourceFile.getSize()) },
            { "sha256", helpers::NativeHelperJobService::sha256File(sourceFile) },
            { "sampleRate", source.sampleRate },
            { "channels", source.channels },
            { "durationSec", source.durationSeconds },
            { "immutableStagingCopy", true }
        }).get()) },
        { "validation", var(object({
            { "readable", true },
            { "durationToleranceSec", durationTolerance },
            { "frameTolerance", static_cast<double>(frameTolerance) },
            { "sampleRateMatchesSource", true },
            { "channelsMatchSource", true },
            { "requiredStems", var(required) },
            { "requiredStemsPresent", true },
            { "hashesPresent", true }
        }).get()) },
        { "stems", var(artifacts) },
        { "complement", complement },
        { "candidateEvidenceOnly", true }
    }).get());
    const auto manifestFile = trackDirectory.getChildFile("manifests").getChildFile(jobId + ".stems.json");
    if (! writeJsonAtomic(manifestFile, manifest))
    {
        result.error = "could not write atomic stem manifest";
        return result;
    }
    result.outputFiles.add(manifestFile);
    result.ok = true;
    result.manifest = manifest;
    result.manifestFile = manifestFile;
    return result;
}

} // namespace strukture::stems
