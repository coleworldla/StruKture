// net/SocketIo.cpp - see the header. [0.41.0]

#ifdef _WIN32
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 // winsock before the JUCE header (the OscViewerServer.cpp pattern)
 #include <winsock2.h>
 #include <ws2tcpip.h>
 #pragma comment(lib, "ws2_32.lib")
#else
 #include <arpa/inet.h>
 #include <cerrno>
 #include <fcntl.h>
 #include <netinet/in.h>
 #include <poll.h>
 #include <sys/socket.h>
 #include <unistd.h>
#endif

#include "net/SocketIo.h"

#include <climits>
#include <cstring>

namespace strukture::net {

bool setNonBlocking(int handle) {
    if (handle < 0) return false;
#ifdef _WIN32
    u_long on = 1;
    return ioctlsocket(static_cast<SOCKET>(handle), FIONBIO, &on) == 0;
#else
    const int flags = fcntl(handle, F_GETFL, 0);
    return flags != -1 && fcntl(handle, F_SETFL, flags | O_NONBLOCK) == 0;
#endif
}

void setNoSigPipe([[maybe_unused]] int handle) {
#if defined(SO_NOSIGPIPE)
    if (handle < 0) return;
    int on = 1;
    setsockopt(handle, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
}

long sendSome(int handle, const char* p, size_t n) {
    if (handle < 0) return -1;
    if (n == 0) return 0;
    const int chunk = static_cast<int>(n > static_cast<size_t>(INT_MAX / 2) ? static_cast<size_t>(INT_MAX / 2) : n);
#ifdef _WIN32
    const int r = ::send(static_cast<SOCKET>(handle), p, chunk, 0);
    if (r != SOCKET_ERROR) return r;
    const int e = WSAGetLastError();
    return e == WSAEWOULDBLOCK || e == WSAEINTR || e == WSAENOBUFS || e == WSAEINPROGRESS ? 0 : -1;
#else
   #ifdef MSG_NOSIGNAL
    const auto r = ::send(handle, p, static_cast<size_t>(chunk), MSG_NOSIGNAL);
   #else
    const auto r = ::send(handle, p, static_cast<size_t>(chunk), 0);
   #endif
    if (r >= 0) return static_cast<long>(r);
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR || errno == ENOBUFS ? 0 : -1;
#endif
}

long recvSome(int handle, char* p, size_t n) {
    if (handle < 0) return -2;
    const int chunk = static_cast<int>(n > static_cast<size_t>(INT_MAX / 2) ? static_cast<size_t>(INT_MAX / 2) : n);
#ifdef _WIN32
    const int r = ::recv(static_cast<SOCKET>(handle), p, chunk, 0);
    if (r > 0) return r;
    if (r == 0) return 0;
    const int e = WSAGetLastError();
    return e == WSAEWOULDBLOCK || e == WSAEINTR || e == WSAEINPROGRESS ? -1 : -2;
#else
    const auto r = ::recv(handle, p, static_cast<size_t>(chunk), 0);
    if (r > 0) return static_cast<long>(r);
    if (r == 0) return 0;
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? -1 : -2;
#endif
}

int waitIo(int handle, bool wantWrite, int timeoutMs) {
    if (handle < 0) return 4;
    if (timeoutMs < 0) timeoutMs = 0;
#ifdef _WIN32
    fd_set readSet, writeSet, errorSet;
    FD_ZERO(&readSet);
    FD_ZERO(&writeSet);
    FD_ZERO(&errorSet);
    const auto s = static_cast<SOCKET>(handle);
    FD_SET(s, &readSet);
    FD_SET(s, &errorSet);
    if (wantWrite) FD_SET(s, &writeSet);
    timeval tv;
    tv.tv_sec = timeoutMs / 1000;
    tv.tv_usec = (timeoutMs % 1000) * 1000;
    const int r = ::select(0, &readSet, wantWrite ? &writeSet : nullptr, &errorSet, &tv);
    if (r == SOCKET_ERROR) return WSAGetLastError() == WSAEINTR ? 0 : 4;
    int bits = 0;
    if (FD_ISSET(s, &readSet)) bits |= 1;
    if (wantWrite && FD_ISSET(s, &writeSet)) bits |= 2;
    if (FD_ISSET(s, &errorSet)) bits |= 4;
    return bits;
#else
    pollfd pfd {};
    pfd.fd = handle;
    pfd.events = static_cast<short>(POLLIN | (wantWrite ? POLLOUT : 0));
    const int r = ::poll(&pfd, 1, timeoutMs);
    if (r < 0) return errno == EINTR ? 0 : 4;
    if (r == 0) return 0;
    int bits = 0;
    // a hang-up still has to be read (recv answers 0): it counts as readable
    if ((pfd.revents & (POLLIN | POLLHUP)) != 0) bits |= 1;
    if (wantWrite && (pfd.revents & POLLOUT) != 0) bits |= 2;
    if ((pfd.revents & (POLLERR | POLLNVAL)) != 0) bits |= 4;
    return bits;
#endif
}

juce::String localAddressOf(int handle) {
    if (handle < 0) return {};
    sockaddr_in addr {};
#ifdef _WIN32
    int len = static_cast<int>(sizeof(addr));
    if (::getsockname(static_cast<SOCKET>(handle), reinterpret_cast<sockaddr*>(&addr), &len) != 0) return {};
#else
    socklen_t len = sizeof(addr);
    if (::getsockname(handle, reinterpret_cast<sockaddr*>(&addr), &len) != 0) return {};
#endif
    if (addr.sin_family != AF_INET) return {};
    char text[INET_ADDRSTRLEN] = {};
    if (::inet_ntop(AF_INET, &addr.sin_addr, text, sizeof(text)) == nullptr) return {};
    return juce::String(text);
}

void shutdownSend(int handle) {
    if (handle < 0) return;
#ifdef _WIN32
    ::shutdown(static_cast<SOCKET>(handle), SD_SEND);
#else
    ::shutdown(handle, SHUT_WR);
#endif
}

bool setBufferSizes(int handle, int receiveBytes, int sendBytes) {
    if (handle < 0) return false;
    bool ok = true;
#ifdef _WIN32
    const auto s = static_cast<SOCKET>(handle);
    if (receiveBytes > 0) ok = ::setsockopt(s, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char*>(&receiveBytes), sizeof(int)) == 0 && ok;
    if (sendBytes > 0) ok = ::setsockopt(s, SOL_SOCKET, SO_SNDBUF, reinterpret_cast<const char*>(&sendBytes), sizeof(int)) == 0 && ok;
#else
    if (receiveBytes > 0) ok = ::setsockopt(handle, SOL_SOCKET, SO_RCVBUF, &receiveBytes, sizeof(int)) == 0 && ok;
    if (sendBytes > 0) ok = ::setsockopt(handle, SOL_SOCKET, SO_SNDBUF, &sendBytes, sizeof(int)) == 0 && ok;
#endif
    return ok;
}

// ---- JSON out -----------------------------------------------------------------------------------------------------

void appendJsonString(std::string& out, const char* p, size_t n) {
    static const char* hex = "0123456789abcdef";
    out += '"';
    size_t runStart = 0;
    for (size_t i = 0; i < n; ++i) {
        const auto c = static_cast<unsigned char>(p[i]);
        if (c >= 0x20 && c != '"' && c != '\\') continue;
        out.append(p + runStart, i - runStart);
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            default: {
                const char esc[6] = { '\\', 'u', '0', '0', hex[(c >> 4) & 15], hex[c & 15] };
                out.append(esc, 6);
            }
        }
        runStart = i + 1;
    }
    out.append(p + runStart, n - runStart);
    out += '"';
}

void appendJson(std::string& out, const juce::var& v) {
    if (v.isVoid() || v.isUndefined()) { out += "null"; return; }
    if (v.isString()) {
        const auto s = v.toString();
        const char* p = s.toRawUTF8();
        appendJsonString(out, p, std::strlen(p));
        return;
    }
    if (v.isBool()) { out += static_cast<bool>(v) ? "true" : "false"; return; }
    if (v.isInt() || v.isInt64()) { out += std::to_string(static_cast<juce::int64>(v)); return; }
    if (const auto* a = v.getArray()) {
        out += '[';
        for (int i = 0; i < a->size(); ++i) {
            if (i > 0) out += ',';
            appendJson(out, a->getReference(i));
        }
        out += ']';
        return;
    }
    if (auto* o = v.getDynamicObject()) {
        out += '{';
        bool first = true;
        for (const auto& p : o->getProperties()) {
            if (p.value.isMethod()) continue;
            if (! first) out += ',';
            first = false;
            const auto key = p.name.toString();
            const char* k = key.toRawUTF8();
            appendJsonString(out, k, std::strlen(k));
            out += ':';
            appendJson(out, p.value);
        }
        out += '}';
        return;
    }
    out += juce::JSON::toString(v, juce::JSON::FormatOptions {}.withSpacing(juce::JSON::Spacing::none)).toStdString();
}

// ---- JSON shape ---------------------------------------------------------------------------------------------------

// A strict JSON grammar, a byte at a time [0.41.0]. It used to count brackets outside double-quoted strings only, and
// every way JUCE's parser reads the bytes otherwise hid nesting from it - a single-quoted '"' (JUCE takes '...' for a
// string), an overlong C1 9B (JUCE's UTF-8 decoder reads it as '[') - so one line could still recurse JUCE's parser
// 500 000 deep and overflow the stack. Now anything strict JSON in valid UTF-8 does not allow is refused: JUCE's parser
// then sees exactly the containers counted here.

namespace {
bool jsonBlank(unsigned char b) { return b == ' ' || b == '\t' || b == '\n' || b == '\r'; }
bool jsonDigit(unsigned char b) { return b >= '0' && b <= '9'; }
bool jsonHex(unsigned char b) { return jsonDigit(b) || (b >= 'a' && b <= 'f') || (b >= 'A' && b <= 'F'); }
}

void JsonShapeScan::reset() {
    at = At::start;
    num = Num::minus;
    started = failed = keyString = false;
    utfLeft = hexLeft = 0;
    utfLo = 0x80;
    utfHi = 0xBF;
    literalRest = nullptr;
    stack.clear();
}

void JsonShapeScan::beginValue(unsigned char b) {
    switch (b) {
        case '{': case '[':
            stack.push_back(static_cast<char>(b));
            if (max > 0 && stack.size() > static_cast<size_t>(max)) { fail(); return; }
            at = b == '{' ? At::keyOrEnd : At::valueOrEnd;
            return;
        case '"': keyString = false; at = At::string; return;
        case '-': num = Num::minus; at = At::number; return;
        case '0': num = Num::zero; at = At::number; return;
        case 't': literalRest = "rue"; at = At::literal; return;
        case 'f': literalRest = "alse"; at = At::literal; return;
        case 'n': literalRest = "ull"; at = At::literal; return;
        default:
            if (b >= '1' && b <= '9') { num = Num::digits; at = At::number; return; }
            fail();
    }
}

void JsonShapeScan::close(unsigned char b) {
    if (stack.empty() || stack.back() != (b == '}' ? '{' : '[')) { fail(); return; }
    stack.pop_back();
    at = stack.empty() ? At::done : At::after;
}

/** a byte between tokens (every state but string, escape, hex, number and literal) */
void JsonShapeScan::structural(unsigned char b) {
    if (jsonBlank(b)) return;
    switch (at) {
        case At::start:
            started = true;
            if (b != '{') { fail(); return; }
            beginValue(b);
            return;
        case At::keyOrEnd:
            if (b == '}') { close(b); return; }
            [[fallthrough]];
        case At::key:
            if (b != '"') { fail(); return; }
            keyString = true;
            at = At::string;
            return;
        case At::colon:
            if (b != ':') { fail(); return; }
            at = At::value;
            return;
        case At::valueOrEnd:
            if (b == ']') { close(b); return; }
            [[fallthrough]];
        case At::value:
            beginValue(b);
            return;
        case At::after:
            if (b == ',') { at = stack.back() == '{' ? At::key : At::value; return; }
            if (b == '}' || b == ']') { close(b); return; }
            fail();
            return;
        default:                                       // done: only blanks after the object
            fail();
            return;
    }
}

void JsonShapeScan::feed(char c) {
    if (failed) return;
    const auto b = static_cast<unsigned char>(c);
    switch (at) {
        case At::string:
            if (utfLeft > 0) {
                if (b < utfLo || b > utfHi) { fail(); return; }
                --utfLeft;
                utfLo = 0x80;
                utfHi = 0xBF;
                return;
            }
            if (b == '"') { at = keyString ? At::colon : At::after; return; }
            if (b == '\\') { at = At::escape; return; }
            if (b < 0x20) { fail(); return; }          // a control character (NUL among them) is escaped in JSON
            if (b < 0x80) return;
            // UTF-8 (RFC 3629 table 3-7): the first continuation byte's range rules out overlong forms, surrogates and
            // code points over U+10FFFF
            if (b >= 0xC2 && b <= 0xDF) { utfLeft = 1; return; }
            if (b == 0xE0) { utfLeft = 2; utfLo = 0xA0; return; }
            if ((b >= 0xE1 && b <= 0xEC) || b == 0xEE || b == 0xEF) { utfLeft = 2; return; }
            if (b == 0xED) { utfLeft = 2; utfHi = 0x9F; return; }
            if (b == 0xF0) { utfLeft = 3; utfLo = 0x90; return; }
            if (b >= 0xF1 && b <= 0xF3) { utfLeft = 3; return; }
            if (b == 0xF4) { utfLeft = 3; utfHi = 0x8F; return; }
            fail();                                    // 80..C1 (a stray continuation, an overlong lead), F5..FF
            return;
        case At::escape:
            if (b == 'u') { hexLeft = 4; at = At::hex; return; }
            if (b == '"' || b == '\\' || b == '/' || b == 'b' || b == 'f' || b == 'n' || b == 'r' || b == 't') { at = At::string; return; }
            fail();
            return;
        case At::hex:
            if (! jsonHex(b)) { fail(); return; }
            if (--hexLeft == 0) at = At::string;
            return;
        case At::literal:
            if (b != static_cast<unsigned char>(*literalRest)) { fail(); return; }
            if (*++literalRest == 0) at = At::after;
            return;
        case At::number: {
            const bool digit = jsonDigit(b), e = b == 'e' || b == 'E';
            switch (num) {
                case Num::minus:     if (b == '0') num = Num::zero; else if (digit) num = Num::digits; else fail(); return;
                case Num::dot:       if (digit) num = Num::fraction; else fail(); return;
                case Num::exponent:  if (b == '+' || b == '-') num = Num::expSign; else if (digit) num = Num::expDigits; else fail(); return;
                case Num::expSign:   if (digit) num = Num::expDigits; else fail(); return;
                case Num::zero:      if (b == '.') { num = Num::dot; return; } if (e) { num = Num::exponent; return; } break;
                case Num::digits:    if (digit) return; if (b == '.') { num = Num::dot; return; } if (e) { num = Num::exponent; return; } break;
                case Num::fraction:  if (digit) return; if (e) { num = Num::exponent; return; } break;
                case Num::expDigits: if (digit) return; break;
            }
            // the number ended (it can: zero, digits, fraction, expDigits): this byte follows it
            at = At::after;
            structural(b);
            return;
        }
        default:
            structural(b);
            return;
    }
}

bool jsonShapeOk(const char* p, size_t n, int maxDepth) {
    JsonShapeScan scan(maxDepth);
    for (size_t i = 0; i < n && ! scan.bad(); ++i) scan.feed(p[i]);
    return scan.complete();
}

// ---- lines --------------------------------------------------------------------------------------------------------

LineSplitter::LineSplitter(size_t maxLine, int depth) : maxBytes(maxLine), maxDepth(depth), scan(depth) {}

void LineSplitter::finishLine() {
    if (! tail.empty() && tail.back() == '\r') tail.pop_back();
    bool blank = true;
    for (const char c : tail)
        if (c != ' ' && c != '\t' && c != '\r') { blank = false; break; }
    // a line that ended before its object did (or never was one) is refused as well: only a whole object is parsed
    if (! blank) {
        if (maxDepth > 0 && ! scan.complete()) ready.emplace_back(Kind::bad, std::string());
        else ready.emplace_back(Kind::line, std::move(tail));
    }
    tail.clear();
    scan.reset();
}

void LineSplitter::append(const char* p, size_t n) {
    if (over) return;
    size_t i = 0;
    while (i < n) {
        if (discarding) {
            const void* nl = std::memchr(p + i, '\n', n - i);
            if (nl == nullptr) return;
            i = static_cast<size_t>(static_cast<const char*>(nl) - p) + 1;
            discarding = false;
            scan.reset();
            continue;
        }
        const void* nlp = std::memchr(p + i, '\n', n - i);
        const size_t end = nlp == nullptr ? n : static_cast<size_t>(static_cast<const char*>(nlp) - p);
        if (maxDepth > 0) {
            for (size_t k = i; k < end; ++k) {
                scan.feed(p[k]);
                if (scan.bad()) {
                    ready.emplace_back(Kind::bad, std::string());
                    tail.clear();
                    discarding = true;
                    i = k + 1;
                    break;
                }
            }
            if (discarding) continue;
        }
        tail.append(p + i, end - i);
        if (tail.size() > maxBytes + 1) { over = true; return; }     // + 1: room for a trailing '\r'
        if (nlp == nullptr) return;
        if (! tail.empty() && tail.back() == '\r') tail.pop_back();
        if (tail.size() > maxBytes) { over = true; return; }
        finishLine();
        i = end + 1;
    }
}

LineSplitter::Kind LineSplitter::nextItem(std::string& line) {
    if (ready.empty()) return Kind::none;
    auto item = std::move(ready.front());
    ready.pop_front();
    line = std::move(item.second);
    return item.first;
}

bool LineSplitter::next(std::string& line) {
    for (;;) {
        const auto k = nextItem(line);
        if (k == Kind::none) return false;
        if (k == Kind::line) return true;
    }
}

} // namespace strukture::net
