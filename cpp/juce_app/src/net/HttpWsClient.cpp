// net/HttpWsClient.cpp - see the header. [0.66.0]

#include "net/HttpWsClient.h"

#if ! JUCE_WINDOWS

#include "net/SocketIo.h"

#include <cerrno>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cstring>

using namespace juce;

namespace strukture::net {
namespace {
constexpr size_t kMaxHeaderBytes = 64 * 1024;

/** closes the socket of a request that ends anywhere */
struct Closer { int handle; ~Closer() { if (handle >= 0) ::close(handle); } };

/** a connected, non-blocking socket, or -1 */
int connectTo(const String& host, int port, int timeoutMs) {
    if (port <= 0 || port > 65535) return -1;
    addrinfo hints {};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_flags = AI_NUMERICSERV;
    addrinfo* found = nullptr;
    if (::getaddrinfo(host.toRawUTF8(), String(port).toRawUTF8(), &hints, &found) != 0) return -1;
    int connected = -1;
    for (const auto* a = found; a != nullptr && connected < 0; a = a->ai_next) {
        const int s = ::socket(a->ai_family, a->ai_socktype, a->ai_protocol);
        if (s < 0) continue;
        setNoSigPipe(s);
        int on = 1;
        ::setsockopt(s, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on));   // a clip's position goes out now, not with the next one
        bool ok = setNonBlocking(s) && (::connect(s, a->ai_addr, a->ai_addrlen) == 0 || errno == EINPROGRESS);
        if (ok) {
            int error = 0;
            socklen_t size = sizeof(error);
            ok = (waitIo(s, true, timeoutMs) & 2) != 0 && ::getsockopt(s, SOL_SOCKET, SO_ERROR, &error, &size) == 0 && error == 0;
        }
        if (ok) connected = s;
        else ::close(s);
    }
    ::freeaddrinfo(found);
    return connected;
}

bool sendAll(int handle, const char* data, size_t size, int stuckMs, const std::atomic<bool>* stopped) {
    auto lastProgress = Time::getMillisecondCounterHiRes();
    while (size > 0) {
        if (stopped != nullptr && stopped->load()) return false;
        const auto n = sendSome(handle, data, size);
        if (n < 0) return false;
        const auto at = Time::getMillisecondCounterHiRes();
        if (n > 0) { data += n; size -= static_cast<size_t>(n); lastProgress = at; continue; }
        if (at - lastProgress > stuckMs) return false;
        // writable only: bytes waiting to be read (the receiving thread's) would end this wait at once, over and over
        fd_set writable;
        FD_ZERO(&writable);
        if (handle >= FD_SETSIZE) { Thread::sleep(2); continue; }
        FD_SET(handle, &writable);
        timeval wait { 0, 50 * 1000 };
        ::select(handle + 1, nullptr, &writable, nullptr, &wait);
    }
    return true;
}

/** more bytes onto `into`: > 0 how many, 0 the other side closed, -1 an error or nothing for timeoutMs */
long readMore(int handle, std::string& into, int timeoutMs) {
    char buffer[16384];
    const auto until = Time::getMillisecondCounterHiRes() + timeoutMs;
    for (;;) {
        const auto left = static_cast<int>(until - Time::getMillisecondCounterHiRes());
        if (left <= 0) return -1;
        if ((waitIo(handle, false, left) & 5) == 0) continue;
        const auto n = recvSome(handle, buffer, sizeof(buffer));
        if (n == -1) continue;
        if (n < 0) return -1;
        into.append(buffer, static_cast<size_t>(n));
        return n;
    }
}

String hostHeader(const String& host, int port) {
    return (host.containsChar(':') && ! host.startsWithChar('[') ? "[" + host + "]" : host) + ":" + String(port);
}

/** reads up to the blank line: the status and the header lines; what follows stays in `bytes` */
bool readHead(int handle, std::string& bytes, int timeoutMs, int& status, StringArray& headers) {
    size_t end = 0;
    while ((end = bytes.find("\r\n\r\n")) == std::string::npos) {
        if (bytes.size() > kMaxHeaderBytes || readMore(handle, bytes, timeoutMs) <= 0) return false;
    }
    headers.clear();
    headers.addLines(String::fromUTF8(bytes.data(), static_cast<int>(end)));
    bytes.erase(0, end + 4);
    if (headers.isEmpty() || ! headers[0].startsWith("HTTP/1.")) return false;
    status = headers[0].fromFirstOccurrenceOf(" ", false, false).getIntValue();
    headers.remove(0);
    return status >= 100;
}

String header(const StringArray& headers, const char* name) {
    for (const auto& line : headers)
        if (line.upToFirstOccurrenceOf(":", false, false).trim().equalsIgnoreCase(name))
            return line.fromFirstOccurrenceOf(":", false, false).trim();
    return {};
}

/** Transfer-Encoding: chunked, from what is in `bytes` on */
bool readChunks(int handle, std::string& bytes, int timeoutMs, size_t maxBody, std::string& body) {
    for (;;) {
        size_t end = 0;
        while ((end = bytes.find("\r\n")) == std::string::npos)
            if (bytes.size() > kMaxHeaderBytes || readMore(handle, bytes, timeoutMs) <= 0) return false;
        const auto digits = String::fromUTF8(bytes.data(), static_cast<int>(end)).upToFirstOccurrenceOf(";", false, false).trim();
        if (digits.isEmpty() || digits.length() > 8 || ! digits.containsOnly("0123456789abcdefABCDEF")) return false;
        const auto size = static_cast<size_t>(digits.getHexValue64());
        bytes.erase(0, end + 2);
        if (size == 0) return true;      // trailers, if any, go with the connection
        if (body.size() + size > maxBody) return false;
        while (bytes.size() < size + 2) if (readMore(handle, bytes, timeoutMs) <= 0) return false;
        body.append(bytes, 0, size);
        bytes.erase(0, size + 2);
    }
}
} // namespace

bool httpRequest(const String& host, int port, const String& method, const String& path, const std::string& jsonBody,
                 int timeoutMs, size_t maxBody, HttpResponse& out) {
    out = {};
    const Closer s { connectTo(host, port, timeoutMs) };
    if (s.handle < 0) return false;
    String head;
    head << method << " " << path << " HTTP/1.1\r\nHost: " << hostHeader(host, port) << "\r\nConnection: close\r\nAccept: */*\r\n";
    if (! jsonBody.empty()) head << "Content-Type: application/json\r\n";
    if (! jsonBody.empty() || method != "GET") head << "Content-Length: " << String(static_cast<int64>(jsonBody.size())) << "\r\n";
    head << "\r\n";
    const auto text = head.toStdString() + jsonBody;
    if (! sendAll(s.handle, text.data(), text.size(), timeoutMs, nullptr)) return false;

    std::string bytes;
    StringArray headers;
    int status = 0;
    do { if (! readHead(s.handle, bytes, timeoutMs, status, headers)) return false; } while (status < 200);   // 100 Continue
    if (status != 204 && status != 304 && method != "HEAD") {
        const auto length = header(headers, "Content-Length");
        if (header(headers, "Transfer-Encoding").containsIgnoreCase("chunked")) {
            if (! readChunks(s.handle, bytes, timeoutMs, maxBody, out.body)) return false;
        } else if (length.isNotEmpty()) {
            const auto size = length.getLargeIntValue();
            if (size < 0 || static_cast<uint64>(size) > maxBody) return false;
            while (bytes.size() < static_cast<size_t>(size)) if (readMore(s.handle, bytes, timeoutMs) <= 0) return false;
            out.body.assign(bytes, 0, static_cast<size_t>(size));
        } else {
            for (;;) {                   // until the other side closes
                const auto n = readMore(s.handle, bytes, timeoutMs);
                if (n < 0 || bytes.size() > maxBody) return false;
                if (n == 0) break;
            }
            out.body = std::move(bytes);
        }
    }
    out.status = status;
    return true;
}

// ---- WebSocket ----------------------------------------------------------------------------------------------------

WebSocketClient::~WebSocketClient() {
    cut();
    if (handle >= 0) ::close(handle);
}

bool WebSocketClient::open(const String& host, int port, const String& path, int timeoutMs) {
    if (handle >= 0) return false;       // one connection per object
    handle = connectTo(host, port, timeoutMs);
    if (handle < 0) return false;
    char nonce[16];
    Random::getSystemRandom().fillBitsRandomly(nonce, sizeof(nonce));
    String head;
    head << "GET " << path << " HTTP/1.1\r\nHost: " << hostHeader(host, port) << "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
         << "Sec-WebSocket-Key: " << Base64::toBase64(nonce, sizeof(nonce)) << "\r\nSec-WebSocket-Version: 13\r\n\r\n";
    const auto text = head.toStdString();
    StringArray headers;
    int status = 0;
    if (! sendAll(handle, text.data(), text.size(), timeoutMs, nullptr) || ! readHead(handle, waiting, timeoutMs, status, headers)
        || status != 101 || ! header(headers, "Upgrade").equalsIgnoreCase("websocket")) return false;
    stopped.store(false);
    return true;
}

void WebSocketClient::cut() {
    if (! stopped.exchange(true)) ::shutdown(handle, SHUT_RDWR);   // wakes both waits; the handle stays ours until the end
}

bool WebSocketClient::sendFrame(unsigned char opcode, const char* data, size_t size, int stuckMs) {
    std::string frame;
    frame.reserve(size + 14);
    frame.push_back(static_cast<char>(0x80 | opcode));
    if (size < 126) frame.push_back(static_cast<char>(0x80 | size));
    else if (size <= 0xffff) {
        frame.push_back(static_cast<char>(0x80 | 126));
        frame.push_back(static_cast<char>(size >> 8));
        frame.push_back(static_cast<char>(size));
    } else {
        frame.push_back(static_cast<char>(0x80 | 127));
        for (int shift = 56; shift >= 0; shift -= 8) frame.push_back(static_cast<char>(static_cast<uint64>(size) >> shift));
    }
    const std::lock_guard<std::mutex> lock(sending);
    if (stopped.load()) return false;
    char mask[4];
    Random::getSystemRandom().fillBitsRandomly(mask, sizeof(mask));
    frame.append(mask, sizeof(mask));
    for (size_t i = 0; i < size; ++i) frame.push_back(static_cast<char>(data[i] ^ mask[i & 3]));
    if (sendAll(handle, frame.data(), frame.size(), stuckMs, &stopped)) return true;
    cut();                               // part of a frame may be out: nothing after it would be understood
    return false;
}

bool WebSocketClient::sendText(const std::string& text, int stuckMs) { return sendFrame(0x1, text.data(), text.size(), stuckMs); }

bool WebSocketClient::take(char* dest, size_t count) {
    while (count > 0) {
        if (stopped.load()) return false;
        if (taken < waiting.size()) {
            const auto n = jmin(count, waiting.size() - taken);
            std::memcpy(dest, waiting.data() + taken, n);
            taken += n; dest += n; count -= n;
            continue;
        }
        waiting.clear();
        taken = 0;
        const auto bits = waitIo(handle, false, 250);
        if (bits == 0) continue;
        char buffer[16384];
        const auto n = recvSome(handle, buffer, sizeof(buffer));
        if (n == -1) continue;
        if (n <= 0) return false;
        waiting.assign(buffer, static_cast<size_t>(n));
    }
    return true;
}

WebSocketClient::Got WebSocketClient::receive(std::string& message, size_t maxBytes) {
    message.clear();
    bool text = true, begun = false;
    for (;;) {
        unsigned char head[2];
        if (! take(reinterpret_cast<char*>(head), 2)) return Got::closed;
        const bool last = (head[0] & 0x80) != 0, masked = (head[1] & 0x80) != 0;
        const auto opcode = static_cast<unsigned char>(head[0] & 0x0f);
        uint64 size = head[1] & 0x7f;
        if (size >= 126) {
            unsigned char wide[8];
            const size_t bytes = size == 126 ? 2 : 8;
            if (! take(reinterpret_cast<char*>(wide), bytes)) return Got::closed;
            size = 0;
            for (size_t i = 0; i < bytes; ++i) size = (size << 8) | wide[i];
        }
        const bool control = opcode >= 0x8;
        if ((control && (size > 125 || ! last)) || (! control && size > maxBytes - jmin(maxBytes, message.size()))) return Got::closed;
        char mask[4] {};
        if (masked && ! take(mask, 4)) return Got::closed;
        std::string part(static_cast<size_t>(size), '\0');
        if (! take(part.data(), part.size())) return Got::closed;
        if (masked) for (size_t i = 0; i < part.size(); ++i) part[i] = static_cast<char>(part[i] ^ mask[i & 3]);
        if (opcode == 0x9) { if (! sendFrame(0xA, part.data(), part.size(), 1000)) return Got::closed; continue; }
        if (opcode == 0xA) continue;
        if (opcode == 0x8) { sendFrame(0x8, part.data(), part.size(), 200); return Got::closed; }
        if (opcode == 0x0 ? ! begun : (opcode > 0x2 || begun)) return Got::closed;   // a continuation of nothing, or a message inside one
        if (! begun) { text = opcode == 0x1; begun = true; }
        message += part;
        if (last) return text ? Got::text : Got::binary;
    }
}

} // namespace strukture::net

#endif
