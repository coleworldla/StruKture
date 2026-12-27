#pragma once

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <functional>

namespace strukture::stems
{

/** The stem a separated file holds, by its name; "" for a file that is none. Demucs (vocals, drums, bass, other, guitar,
    piano, and no_vocals for two stems), MDXNet ("track_(Vocals)_model.wav") and DeFormer (its nine parts of OTHER). */
juce::String stemKeyForFileName(const juce::String& fileName);

struct PostprocessResult
{
    bool ok = false;
    juce::String error;
    juce::var manifest;
    juce::File manifestFile;
    juce::Array<juce::File> outputFiles;
};

struct StemNormalizationResult
{
    bool ok = false;
    juce::String error;
    int normalizedFileCount = 0;
    double targetSampleRate = 0.0;
    int targetChannels = 0;
    juce::int64 targetLengthSamples = 0;
};

class StemArtifactPostprocessor
{
public:
    // Demucs renders at 44.1 kHz stereo independently of the input format.
    // Normalize recognized, job-private WAV outputs to the immutable staged
    // source identity, then repeat strict validation before the caller promotes
    // the directory. Each file replacement is atomic and cancellation leaves
    // the original separated file in place.
    static StemNormalizationResult normalizeSeparatedOutputs(
        const juce::File& sourceFile,
        const juce::File& separatedDirectory,
        const juce::StringArray& requiredStems,
        std::function<bool()> shouldCancel = {});

    static PostprocessResult process(const juce::File& sourceFile,
                                     const juce::File& stemsDirectory,
                                     const juce::File& trackDirectory,
                                     const juce::File& assetsRoot,
                                     const juce::String& jobId,
                                     const juce::String& trackId,
                                     const juce::String& backend,
                                     const juce::String& model,
                                     const juce::StringArray& requiredStems,
                                     const juce::String& modelSha256 = {},
                                     bool modelIdentityVerified = false,
                                     const juce::String& engineVersion = "unverified",
                                     std::function<bool()> shouldCancel = {});

    static bool writePeakCache(const juce::File& audioFile,
                               const juce::File& cacheFile,
                               int bucketCount,
                               juce::String& error,
                               std::function<bool()> shouldCancel = {});
    static bool renderComplement(const juce::Array<juce::File>& nonVocalStems,
                                 const juce::File& outputFile,
                                 juce::String& error,
                                 float* appliedGain = nullptr,
                                 std::function<bool()> shouldCancel = {});

private:
    static bool writeJsonAtomic(const juce::File& file, const juce::var& value);
};

} // namespace strukture::stems
