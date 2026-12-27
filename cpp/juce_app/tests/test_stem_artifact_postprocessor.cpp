#include "../src/StemArtifactPostprocessor.h"

#include <cmath>
#include <iostream>

using namespace juce;
using strukture::stems::StemArtifactPostprocessor;

namespace
{
bool writeTone(const File& file,
               double frequency,
               double seconds,
               double sampleRate = 8000.0,
               int channels = 1)
{
    file.getParentDirectory().createDirectory();
    WavAudioFormat wav;
    std::unique_ptr<FileOutputStream> stream(file.createOutputStream());
    if (! stream)
        return false;
    std::unique_ptr<AudioFormatWriter> writer(wav.createWriterFor(
        stream.release(), sampleRate, static_cast<unsigned int>(channels), 16, {}, 0));
    if (! writer)
        return false;
    const auto count = static_cast<int>(std::round(seconds * sampleRate));
    AudioBuffer<float> buffer(channels, count);
    for (int channel = 0; channel < channels; ++channel)
        for (int index = 0; index < count; ++index)
            buffer.setSample(channel,
                             index,
                             static_cast<float>((0.25 / (channel + 1))
                                 * std::sin(MathConstants<double>::twoPi * frequency * (channel + 1) * index / sampleRate)));
    return writer->writeFromAudioSampleBuffer(buffer, 0, count);
}

struct AudioIdentity
{
    bool readable = false;
    double sampleRate = 0.0;
    int channels = 0;
    int64 lengthSamples = 0;
};

AudioIdentity inspectAudio(const File& file)
{
    AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<AudioFormatReader> reader(formats.createReaderFor(file));
    if (! reader)
        return {};
    return { true, reader->sampleRate, static_cast<int>(reader->numChannels), reader->lengthInSamples };
}

bool filesAreIdentical(const File& first, const File& second)
{
    MemoryBlock firstBytes;
    MemoryBlock secondBytes;
    return first.loadFileAsData(firstBytes)
        && second.loadFileAsData(secondBytes)
        && firstBytes == secondBytes;
}

bool expect(bool condition, const char* message)
{
    if (! condition)
        std::cerr << message << "\n";
    return condition;
}
}

int main()
{
    const auto root = File::getSpecialLocation(File::tempDirectory)
        .getChildFile("strukture_stem_postprocess_test_" + Uuid().toString());
    const auto source = root.getChildFile("source.wav");
    const auto stems = root.getChildFile("stems");
    const auto track = root.getChildFile("track");
    writeTone(source, 220.0, 2.0);
    writeTone(stems.getChildFile("vocals.wav"), 330.0, 2.0);
    writeTone(stems.getChildFile("drums.wav"), 110.0, 2.0);
    writeTone(stems.getChildFile("bass.wav"), 55.0, 2.0);
    writeTone(stems.getChildFile("other.wav"), 440.0, 2.0);

    const auto result = StemArtifactPostprocessor::process(
        source, stems, track, root, "job_test", "track_test", "Demucs", "htdemucs",
        StringArray { "vocals", "drums", "bass", "other" });
    bool ok = true;
    ok = expect(result.ok, result.error.toRawUTF8()) && ok;
    ok = expect(result.manifestFile.existsAsFile(), "stem manifest missing") && ok;
    ok = expect(result.manifest.getProperty("schema", "") == "strukture.stems.manifest.v1", "wrong manifest schema") && ok;
    const auto artifacts = result.manifest.getProperty("stems", var());
    ok = expect(artifacts.isArray() && artifacts.getArray()->size() == 4, "canonical stems missing") && ok;
    if (artifacts.isArray())
    {
        for (const auto& artifact : *artifacts.getArray())
        {
            ok = expect(artifact.getProperty("sha256", "").toString().length() == 64, "stem hash missing") && ok;
            ok = expect(File(artifact.getProperty("peakCachePath", "").toString()).existsAsFile(), "peak cache missing") && ok;
        }
    }
    const auto complement = result.manifest.getProperty("complement", var());
    ok = expect(static_cast<bool>(complement.getProperty("materialized", false)), "complement was not materialized") && ok;
    ok = expect(File(complement.getProperty("path", "").toString()).existsAsFile(), "complement file missing") && ok;

    // DeFormer's parts are inside its OTHER: they are stems of their own, and the instrumental is drums + bass + OTHER still
    for (const auto* part : { "e_guitar", "ac_guitar", "piano", "keys", "strings", "wind", "pitched_perc", "sitar", "sfx" })
        ok = expect(strukture::stems::stemKeyForFileName(String(part) + ".wav") == part, part) && ok;
    ok = expect(strukture::stems::stemKeyForFileName("song_guitar.wav") == "guitar", "Demucs' own guitar keeps its name") && ok;
    const auto parts = root.getChildFile("deformer-stems"), partsTrack = root.getChildFile("deformer-track");
    for (const auto* stem : { "vocals", "drums", "bass", "other" })
        stems.getChildFile(String(stem) + ".wav").copyFileTo(parts.createDirectory().wasOk() ? parts.getChildFile(String(stem) + ".wav") : File());
    writeTone(parts.getChildFile("e_guitar.wav"), 440.0, 2.0);
    writeTone(parts.getChildFile("strings.wav"), 550.0, 2.0);
    const auto partsResult = StemArtifactPostprocessor::process(
        source, parts, partsTrack, root, "job_parts", "track_test", "DeFormer", "deformer-m",
        StringArray { "vocals", "drums", "bass", "other" });
    ok = expect(partsResult.ok, partsResult.error.toRawUTF8()) && ok;
    ok = expect(partsResult.manifest.getProperty("stems", var()).size() == 6, "the parts of OTHER are in the manifest") && ok;
    ok = expect(filesAreIdentical(File(partsResult.manifest.getProperty("complement", var()).getProperty("path", "").toString()),
                                  File(complement.getProperty("path", "").toString())),
                "the parts of OTHER are not added to the instrumental a second time") && ok;

    const auto badStems = root.getChildFile("bad-stems");
    writeTone(badStems.getChildFile("vocals.wav"), 330.0, 8.0);
    const auto badResult = StemArtifactPostprocessor::process(
        source, badStems, root.getChildFile("bad-track"), root, "job_bad", "track_test", "Demucs", "htdemucs",
        StringArray { "vocals" });
    ok = expect(! badResult.ok && badResult.error.contains("duration"), "duration mismatch must fail") && ok;

    const auto wrongRateStems = root.getChildFile("wrong-rate-stems");
    writeTone(wrongRateStems.getChildFile("vocals.wav"), 330.0, 2.0, 16000.0);
    const auto wrongRateResult = StemArtifactPostprocessor::process(
        source, wrongRateStems, root.getChildFile("wrong-rate-track"), root, "job_rate", "track_test", "Demucs", "htdemucs",
        StringArray { "vocals" });
    ok = expect(! wrongRateResult.ok && wrongRateResult.error.contains("sample rate"), "sample-rate mismatch must fail") && ok;

    const auto source48Stereo = root.getChildFile("source-48k-stereo.wav");
    const auto demucs48Stems = root.getChildFile("demucs-48k-stems");
    const auto demucs48StemsCopy = root.getChildFile("demucs-48k-stems-copy");
    writeTone(source48Stereo, 220.0, 1.0, 48000.0, 2);
    writeTone(demucs48Stems.getChildFile("vocals.wav"), 330.0, 1.0, 44100.0, 2);
    writeTone(demucs48StemsCopy.getChildFile("vocals.wav"), 330.0, 1.0, 44100.0, 2);
    const auto normalize48 = StemArtifactPostprocessor::normalizeSeparatedOutputs(
        source48Stereo, demucs48Stems, StringArray { "vocals" });
    const auto normalize48Copy = StemArtifactPostprocessor::normalizeSeparatedOutputs(
        source48Stereo, demucs48StemsCopy, StringArray { "vocals" });
    const auto normalized48Identity = inspectAudio(demucs48Stems.getChildFile("vocals.wav"));
    ok = expect(normalize48.ok, normalize48.error.toRawUTF8()) && ok;
    ok = expect(normalize48.normalizedFileCount == 1, "48 kHz normalization must rewrite the Demucs stem") && ok;
    ok = expect(std::abs(normalize48.targetSampleRate - 48000.0) < 0.5
                    && normalize48.targetChannels == 2
                    && normalize48.targetLengthSamples == 48000,
                "normalization provenance must record the 48 kHz stereo source identity") && ok;
    ok = expect(normalize48Copy.ok, normalize48Copy.error.toRawUTF8()) && ok;
    ok = expect(normalized48Identity.readable
                    && std::abs(normalized48Identity.sampleRate - 48000.0) < 0.5
                    && normalized48Identity.channels == 2
                    && normalized48Identity.lengthSamples == 48000,
                "44.1 kHz Demucs output must normalize to the exact 48 kHz stereo source identity") && ok;
    ok = expect(filesAreIdentical(demucs48Stems.getChildFile("vocals.wav"),
                                  demucs48StemsCopy.getChildFile("vocals.wav")),
                "normalization must be deterministic for identical inputs") && ok;
    const auto noOpNormalization = StemArtifactPostprocessor::normalizeSeparatedOutputs(
        source48Stereo, demucs48StemsCopy, StringArray { "vocals" });
    ok = expect(noOpNormalization.ok && noOpNormalization.normalizedFileCount == 0,
                "source-compatible stems must make normalization an idempotent no-op") && ok;
    ok = expect(filesAreIdentical(demucs48Stems.getChildFile("vocals.wav"),
                                  demucs48StemsCopy.getChildFile("vocals.wav")),
                "no-op normalization must preserve normalized bytes") && ok;
    const auto normalized48Result = StemArtifactPostprocessor::process(
        source48Stereo, demucs48Stems, root.getChildFile("normalized-48k-track"), root,
        "job_normalized_48k", "track_test", "Demucs", "htdemucs", StringArray { "vocals" });
    ok = expect(normalized48Result.ok, normalized48Result.error.toRawUTF8()) && ok;

    const auto sameFormatDriftStems = root.getChildFile("same-format-drift-stems");
    writeTone(sameFormatDriftStems.getChildFile("vocals.wav"), 330.0, 0.995, 48000.0, 2);
    const auto normalizeSameFormatDrift = StemArtifactPostprocessor::normalizeSeparatedOutputs(
        source48Stereo, sameFormatDriftStems, StringArray { "vocals" });
    const auto normalizedSameFormatIdentity = inspectAudio(
        sameFormatDriftStems.getChildFile("vocals.wav"));
    ok = expect(normalizeSameFormatDrift.ok, normalizeSameFormatDrift.error.toRawUTF8()) && ok;
    ok = expect(normalizeSameFormatDrift.normalizedFileCount == 1,
                "same-format frame drift must be normalized instead of tolerated") && ok;
    ok = expect(normalizedSameFormatIdentity.readable
                    && normalizedSameFormatIdentity.sampleRate == 48000.0
                    && normalizedSameFormatIdentity.channels == 2
                    && normalizedSameFormatIdentity.lengthSamples == 48000,
                "same-format normalization must bind the exact source frame identity") && ok;
    const auto normalizedSameFormatResult = StemArtifactPostprocessor::process(
        source48Stereo, sameFormatDriftStems, root.getChildFile("same-format-drift-track"), root,
        "job_same_format_drift", "track_test", "Demucs", "htdemucs", StringArray { "vocals" });
    ok = expect(normalizedSameFormatResult.ok, normalizedSameFormatResult.error.toRawUTF8()) && ok;

    const auto source48Mono = root.getChildFile("source-48k-mono.wav");
    const auto demucsMonoStems = root.getChildFile("demucs-mono-stems");
    writeTone(source48Mono, 220.0, 1.0, 48000.0, 1);
    writeTone(demucsMonoStems.getChildFile("vocals.wav"), 330.0, 1.0, 44100.0, 2);
    const auto normalizeMono = StemArtifactPostprocessor::normalizeSeparatedOutputs(
        source48Mono, demucsMonoStems, StringArray { "vocals" });
    const auto normalizedMonoIdentity = inspectAudio(demucsMonoStems.getChildFile("vocals.wav"));
    ok = expect(normalizeMono.ok, normalizeMono.error.toRawUTF8()) && ok;
    ok = expect(normalizeMono.normalizedFileCount == 1, "mono normalization must rewrite the stereo Demucs stem") && ok;
    ok = expect(std::abs(normalizeMono.targetSampleRate - 48000.0) < 0.5
                    && normalizeMono.targetChannels == 1
                    && normalizeMono.targetLengthSamples == 48000,
                "normalization provenance must record the 48 kHz mono source identity") && ok;
    ok = expect(normalizedMonoIdentity.readable
                    && std::abs(normalizedMonoIdentity.sampleRate - 48000.0) < 0.5
                    && normalizedMonoIdentity.channels == 1
                    && normalizedMonoIdentity.lengthSamples == 48000,
                "Demucs stereo output must normalize to the exact mono source identity") && ok;
    const auto normalizedMonoResult = StemArtifactPostprocessor::process(
        source48Mono, demucsMonoStems, root.getChildFile("normalized-mono-track"), root,
        "job_normalized_mono", "track_test", "Demucs", "htdemucs", StringArray { "vocals" });
    ok = expect(normalizedMonoResult.ok, normalizedMonoResult.error.toRawUTF8()) && ok;

    // A song folder with a long name puts Demucs' stems close to Windows' 260-character path limit (MAX_PATH): a stem
    // whose own path fits must normalize too, so the temporary file written beside it may add only a few characters.
    const auto deepRoot = root.getChildFile("deep");
    const int deepPadding = 245 - deepRoot.getFullPathName().length() - 12; // + "\" + padding + "\vocals.wav" = 245
    if (deepPadding > 0)
    {
        const auto deepStem = deepRoot.getChildFile(String::repeatedString("p", deepPadding)).getChildFile("vocals.wav");
        writeTone(deepStem, 330.0, 1.0, 44100.0, 2);
        ok = expect(deepStem.getFullPathName().length() == 245 && inspectAudio(deepStem).readable,
                    "the long-path test could not write its 245-character stem") && ok;
        const auto normalizeDeep = StemArtifactPostprocessor::normalizeSeparatedOutputs(
            source48Stereo, deepStem.getParentDirectory(), StringArray { "vocals" });
        ok = expect(normalizeDeep.ok, ("a stem at a 245-character path must normalize: " + normalizeDeep.error).toRawUTF8()) && ok;
        ok = expect(normalizeDeep.normalizedFileCount == 1, "the 245-character stem must be rewritten at the source's rate") && ok;
    }
    else
    {
        std::cout << "long-path normalization skipped: the temp folder's path is already " << deepRoot.getFullPathName().length() << " characters\n";
    }

    const auto cancelledSource = root.getChildFile("cancelled-source.wav");
    const auto cancelledStems = root.getChildFile("cancelled-stems");
    const auto cancelledStem = cancelledStems.getChildFile("vocals.wav");
    writeTone(cancelledSource, 220.0, 2.0, 48000.0, 2);
    writeTone(cancelledStem, 330.0, 2.0, 44100.0, 2);
    int cancellationChecks = 0;
    const auto cancelledNormalization = StemArtifactPostprocessor::normalizeSeparatedOutputs(
        cancelledSource,
        cancelledStems,
        StringArray { "vocals" },
        [&cancellationChecks] { return ++cancellationChecks >= 4; });
    const auto cancelledIdentity = inspectAudio(cancelledStem);
    Array<File> normalizationTemps;
    cancelledStems.findChildFiles(normalizationTemps, File::findFiles, true, "*.tmp");
    ok = expect(! cancelledNormalization.ok && cancelledNormalization.error.contains("cancelled"),
                "cancellation must stop normalization") && ok;
    ok = expect(cancelledIdentity.readable
                    && std::abs(cancelledIdentity.sampleRate - 44100.0) < 0.5
                    && cancelledIdentity.channels == 2
                    && cancelledIdentity.lengthSamples == 88200,
                "cancellation must leave the original job-private stem intact") && ok;
    ok = expect(normalizationTemps.isEmpty(), "cancellation must remove temporary normalization files") && ok;

    root.deleteRecursively();
    if (! ok)
        return 1;
    std::cout << "test_stem_artifact_postprocessor passed\n";
    return 0;
}
