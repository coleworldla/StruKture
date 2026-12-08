#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <cstdint>
#include <vector>

namespace strukture::timecode {

/** One IPv4 address of a network adapter that is up. */
struct NetInterface {
    juce::String name;
    std::array<uint8_t, 4> ip {};
    int prefixLength = 24;
    std::array<uint8_t, 4> broadcast {};
    std::array<uint8_t, 6> mac {};
    bool hasMac = false;
    bool loopback = false;
    // [0.41.0] the UNREAL BRIDGE's network choice: "ethernet", "wifi", "virtual" or "other"; the adapter's first IPv4
    // gateway ("" with gatewayKnown = none; gatewayKnown false = not read, as on the Mac); Windows' adapter GUID
    juce::String kind = "other";
    juce::String gateway;
    bool gatewayKnown = false;
    juce::String adapterId;
};

std::vector<NetInterface> listNetInterfaces();
/** the subnet broadcast address of ip/prefix */
std::array<uint8_t, 4> broadcastFor(const std::array<uint8_t, 4>& ip, int prefixLength);
bool sameSubnet(const std::array<uint8_t, 4>& a, const std::array<uint8_t, 4>& b, int prefixLength);
/** the interface whose subnet holds `peer`, else nullptr */
const NetInterface* interfaceFor(const std::vector<NetInterface>& interfaces, const std::array<uint8_t, 4>& peer);

} // namespace strukture::timecode
