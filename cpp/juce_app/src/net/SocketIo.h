// net/SocketIo.h - the raw socket calls the UNREAL BRIDGE and the MCP gateway share [0.41.0].
//
// Both keep their connected sockets non-blocking and read them only with recvSome() after waitIo() said readable.
// juce::StreamingSocket::read(..., true) is never called on them: on Windows it switches the socket back to blocking
// (juce_Socket.cpp readSocket), and its 0 means EOF, would-block and error alike - the trap that closed healthy
// MCP connections. juce::StreamingSocket still owns each handle (its close() closes it).

#pragma once

#include <juce_core/juce_core.h>

#include <cstddef>
#include <deque>
#include <string>
#include <utility>

namespace strukture::net {

/** ioctlsocket(FIONBIO, 1) / fcntl O_NONBLOCK. */
bool setNonBlocking(int handle);
/** Mac: SO_NOSIGPIPE, so a write to a peer that vanished returns an error instead of killing the process. */
void setNoSigPipe(int handle);
/** >= 0 bytes sent (0: would block, or interrupted), -1: the connection is dead. MSG_NOSIGNAL where defined. */
long sendSome(int handle, const char* p, size_t n);
/** > 0 bytes read, 0: the peer closed, -1: would block, -2: an error. */
long recvSome(int handle, char* p, size_t n);
/** select / poll on one socket: bit 1 readable, bit 2 writable (asked only with wantWrite), bit 4 an error; 0 timeout. */
int waitIo(int handle, bool wantWrite, int timeoutMs);
/** getsockname as a dotted IPv4 ("" when it fails). */
juce::String localAddressOf(int handle);
/** shutdown(SD_SEND / SHUT_WR): only the server's own fatal close uses it (a client never half-closes). */
void shutdownSend(int handle);
/** SO_RCVBUF / SO_SNDBUF (tests: a slow reader with a small window). */
bool setBufferSizes(int handle, int receiveBytes, int sendBytes);

/** A JSON string literal of UTF-8 text: '"', '\\' and control characters escaped, every other byte as it is. */
void appendJsonString(std::string& out, const char* utf8, size_t n);
/** A var as compact JSON, fast: strings go byte for byte (JUCE's writer makes a String per character - seconds for
 *  a few MB), numbers as JSON::toString writes them; a void or undefined value is null. */
void appendJson(std::string& out, const juce::var& v);

/** The check of one line before JSON::parse, which fails closed [0.41.0]: true only when the bytes are one strict JSON
 *  object (RFC 8259: double-quoted strings, the six escapes and \uXXXX, numbers without a leading 0 or a bare '.',
 *  true / false / null, blanks only between tokens and after the object) in valid UTF-8 (no overlong form, no
 *  surrogate, nothing over U+10FFFF, no control character or NUL inside a string), nested at most maxDepth deep.
 *  JUCE's parser recurses with no limit and takes more than JSON ('...' strings; an overlong C1 9B, which it decodes
 *  as '['); on bytes this accepts it reads exactly the structure this counted. O(n), one byte per container. */
bool jsonShapeOk(const char* p, size_t n, int maxDepth);

/** The same check fed a byte at a time, for lines that arrive in pieces: bad() turns true at the first byte the
 *  grammar does not allow there (or the bracket that goes one too deep); complete() once a whole object has been read
 *  and nothing but blanks since. */
class JsonShapeScan {
public:
    explicit JsonShapeScan(int maxDepth = 0) : max(maxDepth) {}
    void reset();
    void setMaxDepth(int d) { max = d; }
    void feed(char c);
    bool bad() const { return failed; }
    bool any() const { return started; }
    bool complete() const { return ! failed && at == At::done; }
private:
    enum class At : unsigned char { start, key, keyOrEnd, colon, value, valueOrEnd, after, string, escape, hex, number, literal, done };
    enum class Num : unsigned char { minus, zero, digits, dot, fraction, exponent, expSign, expDigits };
    void fail() { failed = true; }
    void beginValue(unsigned char b);
    void close(unsigned char b);
    void structural(unsigned char b);
    int max = 0;
    At at = At::start;
    Num num = Num::minus;
    bool started = false, failed = false, keyString = false;
    unsigned char utfLeft = 0, utfLo = 0x80, utfHi = 0xBF, hexLeft = 0;
    const char* literalRest = nullptr;
    std::string stack;                             // '{' / '[' of every open container
};

/** Raw-byte line splitter: bytes in, complete lines out (without the '\n', a trailing '\r' stripped, blank lines
 *  dropped). A line is decoded by its owner only once whole, so a multi-byte character split across two reads is
 *  never broken. overLimit() once the unterminated tail exceeds maxLine (the caller closes). With maxDepth > 0 every
 *  line goes through JsonShapeScan while it arrives: one that cannot be a strict JSON object nested that deep comes out
 *  of next() as Bad (its bytes dropped up to its newline) - so an 8 MB nested line is refused at its 33rd bracket, not
 *  after 8 MB - and so does one that ends before its object does. */
class LineSplitter {
public:
    enum class Kind { none, line, bad };
    explicit LineSplitter(size_t maxLine, int maxDepth = 0);
    void append(const char* p, size_t n);
    /** the next complete line (Kind::line), or a refused one (Kind::bad, line empty); Kind::none when none waits */
    Kind nextItem(std::string& line);
    /** complete lines only (refused ones are skipped) */
    bool next(std::string& line);
    bool overLimit() const { return over; }
    void setMax(size_t maxLine) { maxBytes = maxLine; }
    size_t pendingBytes() const { return tail.size(); }
private:
    void finishLine();
    size_t maxBytes;
    int maxDepth;
    std::string tail;
    bool over = false, discarding = false;
    JsonShapeScan scan;
    std::deque<std::pair<Kind, std::string>> ready;
};

} // namespace strukture::net
