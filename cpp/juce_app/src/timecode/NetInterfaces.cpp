#include "timecode/NetInterfaces.h"

#include <algorithm>

#if JUCE_WINDOWS
 #include <winsock2.h>
 #include <ws2tcpip.h>
 #include <iphlpapi.h>
 #pragma comment(lib, "iphlpapi.lib")
#elif JUCE_MAC
 #include <arpa/inet.h>
 #include <ifaddrs.h>
 #include <net/if.h>
 #include <net/if_dl.h>
 #include <netinet/in.h>
 #include <sys/socket.h>
 #include <map>
 #include <string>
#endif

using namespace juce;

namespace strukture::timecode {

std::array<uint8_t, 4> broadcastFor(const std::array<uint8_t, 4>& ip, int prefixLength) {
    const int bits = std::clamp(prefixLength, 0, 32);
    const uint32_t value = (static_cast<uint32_t>(ip[0]) << 24) | (static_cast<uint32_t>(ip[1]) << 16)
                         | (static_cast<uint32_t>(ip[2]) << 8) | static_cast<uint32_t>(ip[3]);
    const uint32_t hostMask = bits >= 32 ? 0u : (0xffffffffu >> bits);
    const uint32_t out = value | hostMask;
    return { static_cast<uint8_t>(out >> 24), static_cast<uint8_t>(out >> 16), static_cast<uint8_t>(out >> 8), static_cast<uint8_t>(out) };
}

bool sameSubnet(const std::array<uint8_t, 4>& a, const std::array<uint8_t, 4>& b, int prefixLength) {
    return broadcastFor(a, prefixLength) == broadcastFor(b, prefixLength);
}

const NetInterface* interfaceFor(const std::vector<NetInterface>& interfaces, const std::array<uint8_t, 4>& peer) {
    for (const auto& net : interfaces)
        if (!net.loopback && sameSubnet(net.ip, peer, net.prefixLength)) return &net;
    return nullptr;
}

std::vector<NetInterface> listNetInterfaces() {
    std::vector<NetInterface> out;
#if JUCE_WINDOWS
    ULONG size = 16 * 1024;
    std::vector<uint8_t> buffer;
    ULONG result = ERROR_BUFFER_OVERFLOW;
    for (int attempt = 0; attempt < 3 && result == ERROR_BUFFER_OVERFLOW; ++attempt) {
        buffer.assign(size, 0);
        result = GetAdaptersAddresses(AF_INET, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_INCLUDE_GATEWAYS,
                                      nullptr, reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()), &size);
    }
    if (result != NO_ERROR) return out;
    for (auto* adapter = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()); adapter != nullptr; adapter = adapter->Next) {
        if (adapter->OperStatus != IfOperStatusUp) continue;
        // [0.41.0] the kind as Settings' DETECT NETWORKS classifies it (OscViewerServer::networkInterfaces), the gateway, the GUID
        String gateway;
        if (adapter->FirstGatewayAddress != nullptr && adapter->FirstGatewayAddress->Address.lpSockaddr != nullptr
            && adapter->FirstGatewayAddress->Address.lpSockaddr->sa_family == AF_INET) {
            char text[INET_ADDRSTRLEN] = {};
            auto* gw = reinterpret_cast<sockaddr_in*>(adapter->FirstGatewayAddress->Address.lpSockaddr);
            if (inet_ntop(AF_INET, &gw->sin_addr, text, sizeof(text)) != nullptr) gateway = text;
        }
        const String lower = (String(adapter->Description) + " " + String(adapter->FriendlyName)).toLowerCase();
        const bool virt = lower.contains("virtual") || lower.contains("vmware") || lower.contains("hyper-v") || lower.contains("vethernet")
                       || lower.contains("tailscale") || lower.contains("wsl") || lower.contains("bluetooth") || lower.contains("vpn")
                       || lower.contains("wintun") || lower.contains("zerotier") || lower.contains("hamachi") || lower.contains("npcap") || lower.contains("loopback");
        const char* kind = virt ? "virtual" : adapter->IfType == IF_TYPE_IEEE80211 ? "wifi" : adapter->IfType == IF_TYPE_ETHERNET_CSMACD ? "ethernet" : "other";
        for (auto* unicast = adapter->FirstUnicastAddress; unicast != nullptr; unicast = unicast->Next) {
            const auto* sa = reinterpret_cast<const sockaddr_in*>(unicast->Address.lpSockaddr);
            if (sa == nullptr || sa->sin_family != AF_INET) continue;
            NetInterface net;
            net.name = String(adapter->FriendlyName);
            net.kind = kind;
            net.gateway = gateway;
            net.gatewayKnown = true;
            net.adapterId = String(adapter->AdapterName);
            const auto* bytes = reinterpret_cast<const uint8_t*>(&sa->sin_addr.S_un.S_addr);
            net.ip = { bytes[0], bytes[1], bytes[2], bytes[3] };
            net.prefixLength = static_cast<int>(unicast->OnLinkPrefixLength);
            net.broadcast = broadcastFor(net.ip, net.prefixLength);
            net.loopback = adapter->IfType == IF_TYPE_SOFTWARE_LOOPBACK || net.ip[0] == 127;
            if (adapter->PhysicalAddressLength == 6) {
                std::copy(adapter->PhysicalAddress, adapter->PhysicalAddress + 6, net.mac.begin());
                net.hasMac = true;
            }
            out.push_back(std::move(net));
        }
    }
#elif JUCE_MAC
    // getifaddrs: every interface that is up, with its real netmask (DECK SYNC's broadcasts and the players' subnet
    // match go by it) and the MAC address of its link (a joining player announces it), named as macOS names them (en0)
    ifaddrs* list = nullptr;
    if (getifaddrs(&list) != 0 || list == nullptr) return out;
    std::map<std::string, std::array<uint8_t, 6>> macs;
    for (auto* a = list; a != nullptr; a = a->ifa_next) {
        if (a->ifa_addr == nullptr || a->ifa_addr->sa_family != AF_LINK) continue;
        const auto* dl = reinterpret_cast<const sockaddr_dl*>(a->ifa_addr);
        if (dl->sdl_alen != 6) continue;
        std::array<uint8_t, 6> mac {};
        std::copy_n(reinterpret_cast<const uint8_t*>(LLADDR(dl)), 6, mac.begin());
        macs[a->ifa_name] = mac;
    }
    for (auto* a = list; a != nullptr; a = a->ifa_next) {
        if (a->ifa_addr == nullptr || a->ifa_addr->sa_family != AF_INET) continue;
        if ((a->ifa_flags & IFF_UP) == 0 || (a->ifa_flags & IFF_RUNNING) == 0) continue;
        NetInterface net;
        net.name = String(a->ifa_name);
        const auto* bytes = reinterpret_cast<const uint8_t*>(&reinterpret_cast<const sockaddr_in*>(a->ifa_addr)->sin_addr.s_addr);
        net.ip = { bytes[0], bytes[1], bytes[2], bytes[3] };
        if (a->ifa_netmask != nullptr)
            net.prefixLength = __builtin_popcount(ntohl(reinterpret_cast<const sockaddr_in*>(a->ifa_netmask)->sin_addr.s_addr));
        net.broadcast = broadcastFor(net.ip, net.prefixLength);
        net.loopback = (a->ifa_flags & IFF_LOOPBACK) != 0 || net.ip[0] == 127;
        if (const auto m = macs.find(a->ifa_name); m != macs.end()) { net.mac = m->second; net.hasMac = true; }
        out.push_back(std::move(net));
    }
    freeifaddrs(list);
#else
    Array<IPAddress> addresses;
    IPAddress::findAllAddresses(addresses, false);
    for (const auto& address : addresses) {
        NetInterface net;
        net.name = address.toString();
        net.ip = { address.address[0], address.address[1], address.address[2], address.address[3] };
        const auto broadcast = IPAddress::getInterfaceBroadcastAddress(address);
        net.broadcast = { broadcast.address[0], broadcast.address[1], broadcast.address[2], broadcast.address[3] };
        net.prefixLength = 24;
        net.loopback = net.ip[0] == 127;
        out.push_back(std::move(net));
    }
#endif
    return out;
}

} // namespace strukture::timecode
