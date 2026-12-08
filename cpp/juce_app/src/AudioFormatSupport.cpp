#include "AudioFormatSupport.h"

using namespace juce;

namespace strukture::audio
{
void registerSupportedAudioFormats(AudioFormatManager& manager)
{
    manager.registerBasicFormats();
}

std::unique_ptr<AudioFormatReader> createReaderFor(AudioFormatManager& manager, const File& audioFile)
{
    if (auto* reader = manager.createReaderFor(audioFile))
        return std::unique_ptr<AudioFormatReader>(reader);

    return nullptr;
}
}
