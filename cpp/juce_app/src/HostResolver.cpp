// HostResolver.cpp — see header.

// winsock2.h before windows.h, which JUCE's headers may bring in
#if defined(_WIN32)
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <winsock2.h>
 #include <ws2tcpip.h>
#else
 #include <netdb.h>
 #include <sys/socket.h>
 #include <sys/types.h>
#endif

#include "HostResolver.h"

#include <thread>
#include <utility>

using namespace juce;

namespace strukture {

String HostResolver::lookUpIPv4(const String& name) {
    DatagramSocket winsockInit;   // JUCE starts the socket layer with the first socket it makes
    ignoreUnused(winsockInit);
    addrinfo hints {};
    hints.ai_family = AF_INET;   // JUCE's datagram sockets are IPv4
    hints.ai_socktype = SOCK_DGRAM;
    addrinfo* info = nullptr;
    String address;
    if (::getaddrinfo(name.toRawUTF8(), nullptr, &hints, &info) == 0 && info != nullptr) {
        char text[NI_MAXHOST] = {};
        if (::getnameinfo(info->ai_addr, static_cast<socklen_t>(info->ai_addrlen), text, sizeof(text), nullptr, 0, NI_NUMERICHOST) == 0)
            address = String(text);
        ::freeaddrinfo(info);
    }
    return address;
}

HostResolver::HostResolver(LookUp lookUpIn, double retryAfterMsIn, double refreshAfterMsIn)
    : lookUp(std::move(lookUpIn)), retryAfterMs(retryAfterMsIn), refreshAfterMs(refreshAfterMsIn) {}

String HostResolver::addressOf(const String& hostIn, String* why) {
    const auto host = hostIn.trim();
    const auto say = [why](const String& text) { if (why != nullptr) *why = text; };
    if (host.isEmpty()) { say("no address to send to"); return {}; }
    if (isNumericHost(host)) return host;

    std::lock_guard<std::mutex> lock(names->mutex);
    auto& name = names->known[host];
    const double again = name.address.isNotEmpty() ? refreshAfterMs : retryAfterMs;
    if (! name.looking && (name.askedAtMs <= 0.0 || Time::getMillisecondCounterHiRes() - name.askedAtMs >= again)) {
        name.looking = true;
        std::thread([shared = names, find = lookUp, host] {
            const auto address = find(host);
            std::lock_guard<std::mutex> done(shared->mutex);
            auto& found = shared->known[host];
            found.looking = false;
            if (address.isNotEmpty()) found.address = address;   // a name server that is gone takes none away
            found.askedAtMs = Time::getMillisecondCounterHiRes();
        }).detach();
    }
    if (name.address.isNotEmpty()) return name.address;
    say(name.looking && name.askedAtMs <= 0.0 ? "looking up " + host : "host not found: " + host);
    return {};
}

} // namespace strukture
