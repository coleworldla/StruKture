// net/HttpWsClient.h - a plain HTTP/1.1 and WebSocket client for a program on the show network (Resolume Arena's web
// server), where WinHTTP does not exist [0.66.0]. It speaks to the socket itself (net/SocketIo.h), so a send stuck on an
// Arena that stopped reading can be cut from another thread, as WinHTTP's can. Not compiled on Windows.

#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <mutex>
#include <string>

namespace strukture::net {

struct HttpResponse { int status = 0; std::string body; };

/** One request on a connection of its own. True: a whole answer came, whatever its status. Connecting, and every wait for
 *  the other side, takes at most `timeoutMs`; a body over `maxBody` bytes is refused. */
bool httpRequest(const juce::String& host, int port, const juce::String& method, const juce::String& path,
                 const std::string& jsonBody, int timeoutMs, size_t maxBody, HttpResponse& out);

/** One WebSocket. One thread sends, one receives, any thread may cut(). */
class WebSocketClient {
public:
    enum class Got { text, binary, closed };

    WebSocketClient() = default;
    ~WebSocketClient();

    bool open(const juce::String& host, int port, const juce::String& path, int timeoutMs);
    /** a text message, masked as a client's must be; false once the connection is gone, cut, or took nothing for `stuckMs` */
    bool sendText(const std::string& text, int stuckMs = 5000);
    /** waits for the next whole message (fragments joined, pings answered) of at most `maxBytes` */
    Got receive(std::string& message, size_t maxBytes);
    /** ends a send or a receive that waits, at once; nothing goes through after it */
    void cut();

private:
    bool sendFrame(unsigned char opcode, const char* data, size_t size, int stuckMs);
    /** the next `count` bytes; false when the connection ended or was cut */
    bool take(char* dest, size_t count);

    int handle = -1;
    std::atomic<bool> stopped { true };
    std::mutex sending;                  // a pong (receiving thread) never lands inside a message
    std::string waiting;                 // read, not taken yet (receiving thread)
    size_t taken = 0;

    JUCE_DECLARE_NON_COPYABLE(WebSocketClient)
};

} // namespace strukture::net
