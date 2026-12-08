#include "ArtnetAdapter.h"

#include "SmpteEngine.h"

#include <array>
#include <chrono>
#include <cstring>

#if defined(_WIN32)
#include <winsock2.h>
#include <ws2tcpip.h>
#pragma comment(lib, "ws2_32.lib")
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <unistd.h>
#endif

namespace strukture {

namespace {

constexpr uint16_t kArtnetPort = 6454;
constexpr uint16_t kOpTimeCode = 0x9700;

struct SocketRuntime {
#if defined(_WIN32)
    SOCKET fd = INVALID_SOCKET;
    WSADATA wsaData {};
    bool wsaOk = false;
#else
    int fd = -1;
#endif
};

void closeSocket(SocketRuntime& socket) {
#if defined(_WIN32)
    if (socket.fd != INVALID_SOCKET) {
        closesocket(socket.fd);
        socket.fd = INVALID_SOCKET;
    }
    if (socket.wsaOk) {
        WSACleanup();
        socket.wsaOk = false;
    }
#else
    if (socket.fd >= 0) {
        close(socket.fd);
        socket.fd = -1;
    }
#endif
}

bool parseArtnetTimecode(const uint8_t* data, size_t size, SourceTimeSnapshot& snap) {
    if (!data || size < 18) return false;
    if (std::memcmp(data, "Art-Net", 7) != 0 || data[7] != 0x00) return false;

    const uint16_t opcode = static_cast<uint16_t>(data[8] | (data[9] << 8));
    if (opcode != kOpTimeCode) return false;

    const int frames = data[14];
    const int seconds = data[15];
    const int minutes = data[16];
    const int hoursRaw = data[17];
    const int hours = hoursRaw & 0x1f;
    const int rateCode = (hoursRaw >> 5) & 0x03;

    SmpteRate rate = SmpteRate::Rate_30;
    switch (rateCode) {
        case 0: rate = SmpteRate::Rate_24; break;
        case 1: rate = SmpteRate::Rate_25; break;
        case 2: rate = SmpteRate::Rate_29_97DF; break;
        case 3: rate = SmpteRate::Rate_30; break;
        default: break;
    }

    char tcBuf[16];
    std::snprintf(tcBuf, sizeof(tcBuf), "%02d:%02d:%02d:%02d", hours, minutes, seconds, frames);

    snap.seconds = tcToSec(tcBuf, rate);
    snap.locked = true;
    snap.setSourceName("Art-Net");
    return true;
}

} // namespace

ArtnetAdapter::ArtnetAdapter() = default;
ArtnetAdapter::~ArtnetAdapter() { stop(); }

bool ArtnetAdapter::start() {
    if (mRunning.exchange(true)) return true;
    mThread = std::thread([this]() { run(); });
    return true;
}

void ArtnetAdapter::stop() {
    if (!mRunning.exchange(false)) return;
    if (mThread.joinable()) mThread.join();
}

bool ArtnetAdapter::latestSnapshot(SourceTimeSnapshot& snap) const {
    std::lock_guard<std::mutex> lock(mMutex);
    if (!mHasSnapshot) return false;
    snap = mSnapshot;
    return true;
}

void ArtnetAdapter::bridgeUpdate(const SourceTimeSnapshot& snap) {
    std::lock_guard<std::mutex> lock(mMutex);
    mSnapshot = snap;
    mSnapshot.setSourceName("Art-Net");
    mHasSnapshot = true;
}

void ArtnetAdapter::run() {
    SocketRuntime socket;

#if defined(_WIN32)
    if (WSAStartup(MAKEWORD(2, 2), &socket.wsaData) != 0) {
        mRunning = false;
        return;
    }
    socket.wsaOk = true;
#endif

    socket.fd = ::socket(AF_INET, SOCK_DGRAM, 0);
#if defined(_WIN32)
    if (socket.fd == INVALID_SOCKET) {
#else
    if (socket.fd < 0) {
#endif
        closeSocket(socket);
        mRunning = false;
        return;
    }

    sockaddr_in addr {};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(kArtnetPort);
    addr.sin_addr.s_addr = htonl(INADDR_ANY);

    const int yes = 1;
    setsockopt(socket.fd, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&yes), sizeof(yes));

    if (::bind(socket.fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
        closeSocket(socket);
        mRunning = false;
        return;
    }

    timeval timeout {};
    timeout.tv_sec = 0;
    timeout.tv_usec = 250000;
    setsockopt(socket.fd, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&timeout), sizeof(timeout));

    std::array<uint8_t, 512> buffer {};
    while (mRunning.load()) {
        sockaddr_in src {};
        socklen_t srcLen = sizeof(src);
        const int received = static_cast<int>(recvfrom(
            socket.fd,
            reinterpret_cast<char*>(buffer.data()),
            static_cast<int>(buffer.size()),
            0,
            reinterpret_cast<sockaddr*>(&src),
            &srcLen
        ));

        if (received <= 0) continue;

        SourceTimeSnapshot snap;
        if (parseArtnetTimecode(buffer.data(), static_cast<size_t>(received), snap)) {
            std::lock_guard<std::mutex> lock(mMutex);
            mSnapshot = snap;
            mHasSnapshot = true;
        }
    }

    closeSocket(socket);
}

} // namespace strukture
