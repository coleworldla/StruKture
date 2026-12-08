#pragma once

#include <juce_core/juce_core.h>

#include <iostream>

#ifndef STRUKTURE_SECTIONNET_SOURCE_MANIFEST_SHA256
 #error "SectionNet evidence source manifest is required"
#endif
#ifndef STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256
 #error "SectionNet evidence model hash is required"
#endif
#ifndef STRUKTURE_SECTIONNET_BUILD_CONFIG_SHA256
 #error "SectionNet evidence build config is required"
#endif
#ifndef STRUKTURE_SECTIONNET_BUILD_CONFIGURATION
 #error "SectionNet evidence build configuration is required"
#endif

inline juce::File sectionNetEvidenceModelFile()
{
    const auto overridePath = juce::SystemStats::getEnvironmentVariable(
        "STRUKTURE_SECTIONNET_TEST_MODEL_OVERRIDE", {});
    if (overridePath.isNotEmpty())
        return juce::File(overridePath);
    return juce::File(STRUKTURE_SECTIONNET_TEST_MODEL);
}

inline juce::File sectionNetEvidenceParityReferenceFile()
{
    const auto overridePath = juce::SystemStats::getEnvironmentVariable(
        "STRUKTURE_SECTIONNET_PARITY_REFERENCE_OVERRIDE", {});
    if (overridePath.isNotEmpty())
        return juce::File(overridePath);
   #ifdef STRUKTURE_SECTIONNET_PARITY_REFERENCE
    return juce::File(STRUKTURE_SECTIONNET_PARITY_REFERENCE);
   #else
    return {};
   #endif
}

inline void printSectionNetEvidenceIdentity()
{
    std::cout
        << "SECTIONNET_EVIDENCE_IDENTITY {"
        << "\"schema\":\"strukture.sectionnet.compiled_test_identity.v1\","
        << "\"sourceManifestSha256\":\"" STRUKTURE_SECTIONNET_SOURCE_MANIFEST_SHA256 "\","
        << "\"modelSha256\":\"" STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256 "\","
        << "\"buildConfigSha256\":\"" STRUKTURE_SECTIONNET_BUILD_CONFIG_SHA256 "\","
        << "\"buildConfiguration\":\"" STRUKTURE_SECTIONNET_BUILD_CONFIGURATION "\""
        << "}\n";
}
