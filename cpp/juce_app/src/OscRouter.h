// OscRouter.h — Phase 1 of the OSC plan (docs/OSC.md).
//
// Owns juce::OSCSender / juce::OSCReceiver pools so the rest of the app and
// the JS UI can reach the network through one place. UI talks to it via the
// WebBridge native functions; engine code (timecode, BPM) will call send()
// directly from its own threads in Phase 3.
//
// All public methods are thread-safe — internal pools are guarded by a mutex.
// Sender objects are reused per (host,port) destination.

#pragma once

#include <juce_osc/juce_osc.h>

#include "backup/OutputGate.h"

#include <atomic>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace strukture {

class OscRouter {
public:
    // One inbound message converted to a JS-friendly shape. The router's
    // listener invokes the InboundCallback on the message thread.
    struct InboundMessage {
        juce::String        sourceLabel;   // the local receiver's label ("incoming:9010", or "0.0.0.0:port")
        juce::String        address;
        juce::Array<juce::var> args;       // already coerced to JS-native vars
        juce::String        remoteHost;    // the sender's IP as the socket saw it ("" when unknown)
        int                 remotePort = 0;
    };

    using InboundCallback = std::function<void(const InboundMessage&)>;

    // BACKUP [0.43.0]: G1 of the OutputGate (backup/OutputGate.h). While it holds OSC, send / sendBundle send nothing,
    // count the messages as held and answer as if sent (send true, sendBundle 0) - never an error, never a LOG line.
    // Tests and the tools keep the default: no gate, every message goes out.
    explicit OscRouter(const backup::OutputGate* gate = nullptr);
    ~OscRouter();

    // Single message send. Returns true on enqueue success — UDP is fire-and-
    // forget so this only fails for socket open / address parse errors.
    bool send(const juce::String& host, int port,
              const juce::String& address,
              const juce::Array<juce::var>& args,
              juce::String* errorOut = nullptr);

    // Best-effort batch send. Returns the count successfully sent. Consecutive messages to one host:port that carry
    // the same "bundle" number (the page's TIME destinations, 0.31.0) go out as ONE OSC bundle (sendBundle).
    // Held by the gate: every message is counted, *heldOut set, errorOut left empty, 0 returned [0.43.0].
    int sendBatch(const juce::Array<juce::var>& messages,
                  juce::String* errorOut = nullptr, bool* heldOut = nullptr);

    // Several messages as one OSC bundle (timetag 1 = "immediately"). A bundle larger than kMaxBundleBytes is split into
    // several, each starting with the FIRST message again (the page puts /strukture/time first: every part says what song
    // time its values are for). Returns the number of messages sent (the repeated first one counted once).
    struct BundleMessage { juce::String address; juce::Array<juce::var> args; };
    int sendBundle(const juce::String& host, int port, const std::vector<BundleMessage>& messages,
                   juce::String* errorOut = nullptr);

    // Encoded bundles for these elements (each an encoded OSC message), at most maxBytes each where the elements allow
    // (one element larger than that goes alone with the first). Pure; used by sendBundle and the tests.
    static constexpr size_t kMaxBundleBytes = 1400;   // one Ethernet frame's UDP payload, with room for the headers
    static std::vector<juce::MemoryBlock> encodeBundles(const std::vector<juce::MemoryBlock>& elements, size_t maxBytes = kMaxBundleBytes);

    // Open / close a UDP receiver on a local port. Inbound messages are
    // forwarded to setInboundCallback().
    bool openReceiver(int localPort, const juce::String& label,
                      juce::String* errorOut = nullptr);
    bool closeReceiver(int localPort);

    // Snapshot for diagnostics — used by oscListSenders.
    struct SenderInfo {
        juce::String host;
        int          port = 0;
        int          msgsSent = 0;
        int64_t      lastErrorMs = 0;
        juce::String lastError;
    };
    std::vector<SenderInfo> listSenders() const;

    // BACKUP's witnesses and show adapters [0.43.0] (backup::monoNow() seconds): who sent OSC to this computer's receivers,
    // and where this computer's own messages went (pooled senders; 127.0.0.0/8 and 255.255.255.255 left out).
    struct Seen { juce::String host; double lastAtMono = 0.0; };
    std::vector<Seen> inboundSeen() const;
    std::vector<Seen> outboundTargets() const;
    /** the newest message this router sent anywhere (0 = none): "sent show output in the last 2 s" */
    double lastSendAtMono() const noexcept { return lastSendMono.load(std::memory_order_relaxed); }
    // a receiver's datagram from `host` (RawReceiver, its own thread)
    void noteInbound(const juce::String& host);

    // Replace the entire destination registry from a JSON-shaped var (used
    // by Phase 3 / oscSyncDestinations). Phase 1 implementation just clears
    // and lets the per-message senders self-register on next send().
    void syncDestinations(const juce::var& destinationsJson);

    // Set the callback fired when a receiver delivers a message.
    void setInboundCallback(InboundCallback cb);

    // Internal — invoked by the receiver listener thread when a message
    // arrives. Public only so the listener (defined in the .cpp) can call it
    // without needing a friend declaration in this header.
    void deliverInbound(const InboundMessage& msg);

    // Static type-coercion helpers — public so the .cpp-local listener can
    // use them. They have no state and read no member fields.
    // A JSON argument becomes an OSC argument: int → int32, double → float32, string → string,
    // { "f": n } → float32 and { "i": n } → int32 (explicit typing for receivers that check the
    // tag — a whole-number second must still reach Notch's /notch/transport/time as a float),
    // bool → the OSC true / false type tags (T / F carry no data). JUCE's OSCSender knows no
    // T / F, so a message with a boolean is encoded by encodeMessage and sent raw.
    static juce::OSCArgument toOscArgument(const juce::var& v);
    static juce::var fromOscArgument(const juce::OSCArgument& a);
    static bool hasBoolArg(const juce::Array<juce::var>& args);
    static juce::MemoryBlock encodeMessage(const juce::String& address, const juce::Array<juce::var>& args);

    // True for a complete IPv4 dotted quad or an IPv6 literal — hosts that need
    // no DNS. Anything else (a hostname, an address typed halfway) is resolved
    // on a background thread before the first packet goes out: JUCE's
    // DatagramSocket::write calls getaddrinfo on every send while a lookup keeps
    // failing, and that blocked the UI for as long as the resolver took.
    static bool isNumericHost(const juce::String& host);

    // Decode one UDP datagram — an OSC message or a (nested) bundle — into messages stamped with
    // the receiver label and the sender. Strict about the OSC 1.0 layout (4-byte padding, a type
    // tag string starting with ','); returns false and adds nothing on a malformed packet.
    // Types: i f s S b(skipped) T F N I d h t c r m. Our own receivers read raw datagrams so the
    // sender's address is known (JUCE's OSCReceiver never tells who sent a message).
    static bool decodePacket(const void* data, size_t size, std::vector<InboundMessage>& out,
                             const juce::String& label = {}, const juce::String& remoteHost = {}, int remotePort = 0);

private:
    struct SenderEntry;
    class RawReceiver;
    // resolves a non-numeric host on a background thread and stores the result in the entry
    static void resolveAsync(std::weak_ptr<SenderEntry> weak, juce::String host, int port);
    struct ReceiverEntry;

    std::shared_ptr<SenderEntry> getOrCreateSender(const juce::String& host, int port,
                                                   juce::String* errorOut);
    // the entry's host resolved and its sender connected (false: nothing can go out yet, errorOut says why)
    bool ensureReady(const std::shared_ptr<SenderEntry>& entry, juce::String* errorOut);
    // one datagram on the entry's raw socket (messages with T / F tags, bundles)
    bool writeRaw(SenderEntry& entry, const juce::MemoryBlock& block, int messages, juce::String* errorOut);
    void noteSent(SenderEntry& entry);

    const backup::OutputGate*                   gate = nullptr;
    mutable std::mutex                          mutex;
    std::map<std::string, std::shared_ptr<SenderEntry>>   senders;   // key = "host:port"
    std::map<int, std::unique_ptr<ReceiverEntry>>         receivers; // key = localPort
    InboundCallback                             inboundCb;
    std::atomic<double>                         lastSendMono { 0.0 };
    mutable std::mutex                          seenMutex;
    std::map<juce::String, double>              inboundHosts;    // sender host -> newest datagram (mono s)
};

} // namespace strukture
