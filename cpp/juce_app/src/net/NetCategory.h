// net/NetCategory.h - Windows' network category of an adapter [0.41.0, shared from 0.43.0]: a network Windows files as
// Public blocks inbound traffic silently, so the UNREAL BRIDGE and BACKUP say so. Moved out of UnrealBridgeServer.cpp.

#pragma once

#include <juce_core/juce_core.h>

namespace strukture::net {

/** INetworkListManager's category of the adapter with this GUID: "public", "private", "domain", or "" (not found, no
 *  adapter id, not Windows). COM on the calling thread: never the message thread in a hot path, it can take a while. */
juce::String networkCategory(const juce::String& adapterId);

} // namespace strukture::net
