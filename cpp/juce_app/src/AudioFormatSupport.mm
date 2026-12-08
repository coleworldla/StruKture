#include "AudioFormatSupport.h"

#include <cstdlib>
#include <cstring>
#include <iostream>

#if JUCE_MAC || JUCE_IOS
#include <AudioToolbox/AudioToolbox.h>
#include <CoreFoundation/CoreFoundation.h>
#endif

using namespace juce;

namespace strukture::audio
{
#if JUCE_MAC || JUCE_IOS
static void debugAudioStatus(const char* stage, OSStatus status)
{
    if (std::getenv("STRUKTURE_AUDIO_DEBUG") != nullptr)
        std::cerr << "audio-reader " << stage << " status=" << static_cast<int>(status) << "\n";
}

class CoreAudioUrlReader final : public AudioFormatReader
{
public:
    explicit CoreAudioUrlReader(const File& audioFile)
        : AudioFormatReader(nullptr, "CoreAudio URL")
    {
        usesFloatingPointData = true;
        bitsPerSample = 32;

        auto* cfPath = audioFile.getFullPathName().toCFString();
        auto* url = cfPath != nullptr
            ? CFURLCreateWithFileSystemPath(kCFAllocatorDefault, cfPath, kCFURLPOSIXPathStyle, false)
            : nullptr;
        if (cfPath != nullptr)
            CFRelease(cfPath);
        if (url == nullptr)
            return;

        const auto openStatus = ExtAudioFileOpenURL(url, &audioFileRef);
        debugAudioStatus("ExtAudioFileOpenURL", openStatus);
        CFRelease(url);
        if (openStatus != noErr || audioFileRef == nullptr)
            return;

        AudioStreamBasicDescription sourceFormat {};
        UInt32 sourceFormatSize = sizeof(sourceFormat);
        auto status = ExtAudioFileGetProperty(audioFileRef,
                                              kExtAudioFileProperty_FileDataFormat,
                                              &sourceFormatSize,
                                              &sourceFormat);
        debugAudioStatus("FileDataFormat", status);
        if (status != noErr)
        {
            return;
        }

        numChannels = sourceFormat.mChannelsPerFrame;
        sampleRate = sourceFormat.mSampleRate;
        if (numChannels == 0 || sampleRate <= 0.0)
            return;

        SInt64 fileLength = 0;
        UInt32 fileLengthSize = sizeof(fileLength);
        status = ExtAudioFileGetProperty(audioFileRef,
                                         kExtAudioFileProperty_FileLengthFrames,
                                         &fileLengthSize,
                                         &fileLength);
        debugAudioStatus("FileLengthFrames", status);
        if (status == noErr)
        {
            lengthInSamples = fileLength;
        }

        AudioStreamBasicDescription clientFormat {};
        clientFormat.mSampleRate = sampleRate;
        clientFormat.mFormatID = kAudioFormatLinearPCM;
        clientFormat.mFormatFlags = kLinearPCMFormatFlagIsSignedInteger |
                                    kAudioFormatFlagIsPacked |
                                    kAudioFormatFlagsNativeEndian;
        clientFormat.mBitsPerChannel = sizeof(int16_t) * 8;
        clientFormat.mChannelsPerFrame = numChannels;
        clientFormat.mBytesPerFrame = sizeof(int16_t) * numChannels;
        clientFormat.mFramesPerPacket = 1;
        clientFormat.mBytesPerPacket = clientFormat.mBytesPerFrame * clientFormat.mFramesPerPacket;

        status = ExtAudioFileSetProperty(audioFileRef,
                                         kExtAudioFileProperty_ClientDataFormat,
                                         sizeof(clientFormat),
                                         &clientFormat);
        debugAudioStatus("ClientDataFormat", status);
        if (status != noErr)
        {
            return;
        }

        bufferList.malloc(1, sizeof(AudioBufferList));
        bufferList->mNumberBuffers = 1;
        ok = true;
    }

    ~CoreAudioUrlReader() override
    {
        if (audioFileRef != nullptr)
            ExtAudioFileDispose(audioFileRef);
    }

    bool readSamples(int* const* destSamples,
                     int numDestChannels,
                     int startOffsetInDestBuffer,
                     int64 startSampleInFile,
                     int numSamples) override
    {
        clearSamplesBeyondAvailableLength(destSamples,
                                           numDestChannels,
                                           startOffsetInDestBuffer,
                                           startSampleInFile,
                                           numSamples,
                                           lengthInSamples);

        if (numSamples <= 0 || audioFileRef == nullptr)
            return true;

        if (lastReadPosition != startSampleInFile)
        {
            if (ExtAudioFileSeek(audioFileRef, startSampleInFile) != noErr)
                return false;
            lastReadPosition = startSampleInFile;
        }

        while (numSamples > 0)
        {
            auto framesThisTime = jmin(8192, numSamples);
            auto bytesPerChannel = static_cast<size_t>(framesThisTime) * sizeof(int16_t);
            auto bytesInterleaved = bytesPerChannel * numChannels;
            audioData.ensureSize(bytesInterleaved, false);

            auto* data = static_cast<int16_t*>(audioData.getData());
            bufferList->mBuffers[0].mNumberChannels = numChannels;
            bufferList->mBuffers[0].mDataByteSize = static_cast<UInt32>(bytesInterleaved);
            bufferList->mBuffers[0].mData = data;

            auto framesRead = static_cast<UInt32>(framesThisTime);
            if (ExtAudioFileRead(audioFileRef, &framesRead, bufferList) != noErr)
                return false;

            if (framesRead == 0)
                break;

            framesThisTime = static_cast<int>(framesRead);
            bytesPerChannel = static_cast<size_t>(framesThisTime) * sizeof(float);

            for (int destCh = 0; destCh < numDestChannels; ++destCh)
            {
                auto* dest = destSamples[destCh];
                if (dest == nullptr)
                    continue;

                auto* destFloat = reinterpret_cast<float*>(dest) + startOffsetInDestBuffer;
                if (destCh < static_cast<int>(numChannels))
                {
                    const auto* source = data + static_cast<size_t>(destCh);
                    for (int i = 0; i < framesThisTime; ++i)
                        destFloat[i] = static_cast<float>(source[static_cast<size_t>(i) * static_cast<size_t>(numChannels)]) / 32768.0f;
                }
                else
                {
                    zeromem(destFloat, static_cast<size_t>(framesThisTime) * sizeof(float));
                }
            }

            startOffsetInDestBuffer += framesThisTime;
            numSamples -= framesThisTime;
            lastReadPosition += framesThisTime;
        }

        return true;
    }

    bool ok = false;

private:
    ExtAudioFileRef audioFileRef = nullptr;
    HeapBlock<AudioBufferList> bufferList;
    MemoryBlock audioData;
    int64 lastReadPosition = 0;
};

class TempConvertedAudioReader final : public AudioFormatReader
{
public:
    TempConvertedAudioReader(std::unique_ptr<AudioFormatReader> sourceReader, File convertedFile)
        : AudioFormatReader(nullptr, sourceReader->getFormatName()),
          reader(std::move(sourceReader)),
          tempFile(std::move(convertedFile))
    {
        sampleRate = reader->sampleRate;
        bitsPerSample = reader->bitsPerSample;
        lengthInSamples = reader->lengthInSamples;
        numChannels = reader->numChannels;
        usesFloatingPointData = reader->usesFloatingPointData;
        metadataValues = reader->metadataValues;
    }

    ~TempConvertedAudioReader() override
    {
        reader.reset();
        tempFile.deleteFile();
    }

    bool readSamples(int* const* destSamples,
                     int numDestChannels,
                     int startOffsetInDestBuffer,
                     int64 startSampleInFile,
                     int numSamples) override
    {
        return reader != nullptr &&
               reader->readSamples(destSamples,
                                   numDestChannels,
                                   startOffsetInDestBuffer,
                                   startSampleInFile,
                                   numSamples);
    }

    AudioChannelSet getChannelLayout() override
    {
        return reader != nullptr ? reader->getChannelLayout() : AudioFormatReader::getChannelLayout();
    }

private:
    std::unique_ptr<AudioFormatReader> reader;
    File tempFile;
};

static std::unique_ptr<AudioFormatReader> createAfconvertReader(const File& audioFile)
{
    const File afconvert("/usr/bin/afconvert");
    if (! afconvert.existsAsFile())
        return nullptr;

    auto tempFile = File::getSpecialLocation(File::tempDirectory)
        .getNonexistentChildFile("strukture_audio_decode", ".wav", false);

    StringArray args;
    args.add(afconvert.getFullPathName());
    args.add("-f");
    args.add("WAVE");
    args.add("-d");
    args.add("LEI16");
    args.add(audioFile.getFullPathName());
    args.add(tempFile.getFullPathName());

    ChildProcess process;
    if (! process.start(args, ChildProcess::wantStdOut | ChildProcess::wantStdErr))
        return nullptr;

    if (! process.waitForProcessToFinish(45000))
    {
        process.kill();
        tempFile.deleteFile();
        return nullptr;
    }

    if (process.getExitCode() != 0 || ! tempFile.existsAsFile())
    {
        tempFile.deleteFile();
        return nullptr;
    }

    AudioFormatManager convertedManager;
    convertedManager.registerBasicFormats();
    std::unique_ptr<AudioFormatReader> convertedReader(convertedManager.createReaderFor(tempFile));
    if (! convertedReader)
    {
        tempFile.deleteFile();
        return nullptr;
    }

    return std::make_unique<TempConvertedAudioReader>(std::move(convertedReader), tempFile);
}
#endif

void registerSupportedAudioFormats(AudioFormatManager& manager)
{
    manager.registerBasicFormats();
}

std::unique_ptr<AudioFormatReader> createReaderFor(AudioFormatManager& manager, const File& audioFile)
{
    if (auto* reader = manager.createReaderFor(audioFile))
        return std::unique_ptr<AudioFormatReader>(reader);

#if JUCE_MAC || JUCE_IOS
    const auto ext = audioFile.getFileExtension().toLowerCase();
    CoreAudioFormat::StreamKind streamKind = CoreAudioFormat::StreamKind::kNone;

    if (ext == ".mp3")
        streamKind = CoreAudioFormat::StreamKind::kMp3;
    else if (ext == ".m4a")
        streamKind = CoreAudioFormat::StreamKind::kM4a;
    else if (ext == ".m4b")
        streamKind = CoreAudioFormat::StreamKind::kM4b;
    else if (ext == ".aac" || ext == ".adts")
        streamKind = CoreAudioFormat::StreamKind::kAacAdts;
    else if (ext == ".mp4")
        streamKind = CoreAudioFormat::StreamKind::kMpeg4;

    if (streamKind != CoreAudioFormat::StreamKind::kNone)
    {
        CoreAudioFormat hintedFormat(streamKind);
        if (auto input = audioFile.createInputStream())
            if (auto* reader = hintedFormat.createReaderFor(input.release(), true))
                return std::unique_ptr<AudioFormatReader>(reader);

        auto urlReader = std::make_unique<CoreAudioUrlReader>(audioFile);
        if (urlReader->ok)
            return urlReader;

        if (auto convertedReader = createAfconvertReader(audioFile))
            return convertedReader;
    }
#endif

    return nullptr;
}
}
