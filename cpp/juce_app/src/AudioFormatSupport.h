#pragma once

#include <juce_audio_formats/juce_audio_formats.h>

#include <memory>

namespace strukture::audio
{
void registerSupportedAudioFormats(juce::AudioFormatManager& manager);
std::unique_ptr<juce::AudioFormatReader> createReaderFor(juce::AudioFormatManager& manager,
                                                          const juce::File& audioFile);
}
