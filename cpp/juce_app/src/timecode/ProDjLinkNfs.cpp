#include "timecode/ProDjLinkNfs.h"

#include <algorithm>
#include <cstring>

using namespace juce;

namespace strukture::timecode::djlink::nfs {
namespace {
constexpr uint32_t kCall = 0, kReply = 1, kRpcVersion = 2;
constexpr uint32_t kAccepted = 0, kSuccess = 0;
constexpr uint32_t kUdp = 17;
constexpr uint32_t kGetPort = 3, kMount = 1, kLookup = 4, kRead = 6;
constexpr int kAttrBytes = 68;
constexpr uint32_t kRegularFile = 1;

uint32_t be32(const uint8_t* p) {
    return (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) | (static_cast<uint32_t>(p[2]) << 8) | p[3];
}

/** A reader over XDR results. */
struct Reader {
    const std::vector<uint8_t>& data;
    size_t at = 0;
    bool ok = true;
    uint32_t u32() {
        if (at + 4 > data.size()) { ok = false; return 0; }
        const uint32_t v = be32(data.data() + at);
        at += 4;
        return v;
    }
    std::vector<uint8_t> fixed(size_t n) {
        if (at + n > data.size()) { ok = false; return {}; }
        std::vector<uint8_t> out(data.begin() + static_cast<long>(at), data.begin() + static_cast<long>(at + n));
        at += n;
        return out;
    }
    std::vector<uint8_t> opaque() {
        const uint32_t n = u32();
        if (!ok || n > data.size()) { ok = false; return {}; }
        auto out = fixed(n);
        at += (4 - n % 4) % 4;
        return out;
    }
};

String nfsStatus(uint32_t status) {
    switch (status) {
        case 1: return "not allowed";
        case 2: return "no such file";
        case 5: return "read error on the player";
        case 13: return "access denied";
        case 20: return "not a folder";
        case 21: return "a folder, not a file";
        case 70: return "the media changed (stale handle)";
        default: return "NFS error " + String(status);
    }
}

class RpcClient {
public:
    RpcClient(String host, const Options& o) : address(std::move(host)), options(o) {
        socket.bindToPort(0);
        xid = static_cast<uint32_t>(Random::getSystemRandom().nextInt()) & 0x7fffffffu;
    }

    bool call(int port, uint32_t program, uint32_t version, uint32_t procedure, const std::vector<uint8_t>& args,
              std::vector<uint8_t>& results, String& error) {
        const uint32_t id = ++xid;
        const auto message = rpcCall(id, program, version, procedure, args);
        int wait = std::max(1, options.retransmitMs);
        std::vector<uint8_t> buffer(65536);
        for (int attempt = 0; attempt < std::max(1, options.attempts); ++attempt, wait *= 2) {
            if (socket.write(address, port, message.data(), static_cast<int>(message.size())) != static_cast<int>(message.size())) {
                error = "could not send to " + address;
                return false;
            }
            const double until = Time::getMillisecondCounterHiRes() + wait;
            for (;;) {
                const double left = until - Time::getMillisecondCounterHiRes();
                if (left <= 0) break;
                if (socket.waitUntilReady(true, static_cast<int>(left) + 1) <= 0) break;
                String from;
                int fromPort = 0;
                const int got = socket.read(buffer.data(), static_cast<int>(buffer.size()), false, from, fromPort);
                if (got <= 0) continue;
                const int r = rpcResults(buffer.data(), static_cast<size_t>(got), id, results, error);
                if (r > 0) return true;
                if (r < 0) return false;
                // a late reply to an earlier call: keep waiting for ours
            }
        }
        error = address + " did not answer (port " + String(port) + ")";
        return false;
    }

private:
    String address;
    Options options;
    DatagramSocket socket { false };
    uint32_t xid = 0;
};
} // namespace

String mountPathForSlot(int slot) {
    switch (slot) {
        case 2: return "/B/";
        case 3: return "/C/";
        default: return {};
    }
}

void Xdr::u32(uint32_t value) {
    bytes.push_back(static_cast<uint8_t>(value >> 24));
    bytes.push_back(static_cast<uint8_t>(value >> 16));
    bytes.push_back(static_cast<uint8_t>(value >> 8));
    bytes.push_back(static_cast<uint8_t>(value));
}

void Xdr::opaque(const std::vector<uint8_t>& data, bool withLength) {
    if (withLength) u32(static_cast<uint32_t>(data.size()));
    bytes.insert(bytes.end(), data.begin(), data.end());
    while (bytes.size() % 4 != 0) bytes.push_back(0);
}

std::vector<uint8_t> utf16le(const String& text) {
    std::vector<uint8_t> out;
    for (const auto* p = text.toUTF16().getAddress(); *p != 0; ++p) {
        out.push_back(static_cast<uint8_t>(*p & 0xff));
        out.push_back(static_cast<uint8_t>((*p >> 8) & 0xff));
    }
    return out;
}

std::vector<uint8_t> rpcCall(uint32_t xid, uint32_t program, uint32_t version, uint32_t procedure, const std::vector<uint8_t>& args) {
    Xdr x;
    x.u32(xid);
    x.u32(kCall);
    x.u32(kRpcVersion);
    x.u32(program);
    x.u32(version);
    x.u32(procedure);
    // credentials and verifier: AUTH_NONE, empty
    x.u32(0); x.u32(0);
    x.u32(0); x.u32(0);
    x.bytes.insert(x.bytes.end(), args.begin(), args.end());
    return x.bytes;
}

int rpcResults(const uint8_t* data, size_t size, uint32_t xid, std::vector<uint8_t>& results, String& error) {
    if (size < 12) return 0;
    if (be32(data) != xid || be32(data + 4) != kReply) return 0;
    if (be32(data + 8) != kAccepted) { error = "the player refused the call"; return -1; }
    if (size < 20) { error = "short reply"; return -1; }
    const uint32_t verifierBytes = be32(data + 16);
    const size_t at = 20 + verifierBytes + (4 - verifierBytes % 4) % 4;
    if (at + 4 > size) { error = "short reply"; return -1; }
    const uint32_t accept = be32(data + at);
    if (accept != kSuccess) { error = "the call failed (" + String(accept) + ")"; return -1; }
    results.assign(data + at + 4, data + size);
    return 1;
}

bool fetchFile(const String& playerIp, const String& mountPath, const String& filePath, const File& destination,
               const Progress& progress, String& error, const Options& options) {
    error.clear();
    if (mountPath.isEmpty()) { error = "this slot has no file server"; return false; }
    RpcClient rpc(playerIp, options);
    std::vector<uint8_t> results;

    // the ports of MOUNT version 1 and NFS version 2, from the player's port mapper
    auto portOf = [&](uint32_t program, uint32_t version) -> int {
        Xdr args;
        args.u32(program); args.u32(version); args.u32(kUdp); args.u32(0);
        if (!rpc.call(options.portmapPort, kPortmapProgram, 2, kGetPort, args.bytes, results, error)) return 0;
        Reader r { results };
        const uint32_t port = r.u32();
        return r.ok && port > 0 && port < 65536 ? static_cast<int>(port) : 0;
    };
    const int mountPort = portOf(kMountProgram, 1);
    if (mountPort == 0) { if (error.isEmpty()) error = "the player offers no file server"; return false; }
    const int nfsPort = portOf(kNfsProgram, 2);
    if (nfsPort == 0) { if (error.isEmpty()) error = "the player offers no file server"; return false; }

    Xdr mnt;
    mnt.opaque(utf16le(mountPath));
    if (!rpc.call(mountPort, kMountProgram, 1, kMount, mnt.bytes, results, error)) return false;
    Reader m { results };
    if (const uint32_t status = m.u32(); !m.ok || status != 0) { error = "the player would not share " + mountPath + " (" + String(status) + ")"; return false; }
    std::vector<uint8_t> handle = m.fixed(kHandleBytes);
    if (!m.ok) { error = "short mount reply"; return false; }

    // one element at a time: the players do not take a whole path
    uint32_t size = 0, type = 0;
    const auto elements = StringArray::fromTokens(filePath, "/", "");
    int looked = 0;
    for (const auto& element : elements) {
        if (element.isEmpty()) continue;
        Xdr args;
        args.opaque(handle, false);
        args.opaque(utf16le(element));
        if (!rpc.call(nfsPort, kNfsProgram, 2, kLookup, args.bytes, results, error)) return false;
        Reader r { results };
        const uint32_t status = r.u32();
        if (!r.ok) { error = "short lookup reply"; return false; }
        if (status != 0) { error = "\"" + element + "\": " + nfsStatus(status); return false; }
        handle = r.fixed(kHandleBytes);
        const auto attr = r.fixed(kAttrBytes);
        if (!r.ok) { error = "short lookup reply"; return false; }
        type = be32(attr.data());
        size = be32(attr.data() + 20);
        ++looked;
    }
    if (looked == 0) { error = "no file to fetch"; return false; }
    if (type != kRegularFile) { error = "\"" + filePath + "\" is not a file"; return false; }

    destination.getParentDirectory().createDirectory();
    destination.deleteFile();
    bool done = false;
    {
        FileOutputStream out(destination);
        if (!out.openedOk()) { error = "could not write " + destination.getFullPathName(); return false; }
        uint32_t offset = 0;
        while (offset < size) {
            Xdr args;
            args.opaque(handle, false);
            args.u32(offset);
            args.u32(static_cast<uint32_t>(std::min<uint32_t>(static_cast<uint32_t>(std::max(512, options.readSize)), size - offset)));
            args.u32(0);
            if (!rpc.call(nfsPort, kNfsProgram, 2, kRead, args.bytes, results, error)) break;
            Reader r { results };
            const uint32_t status = r.u32();
            if (!r.ok) { error = "short read reply"; break; }
            if (status != 0) { error = nfsStatus(status); break; }
            r.fixed(kAttrBytes);
            const auto data = r.opaque();
            if (!r.ok) { error = "short read reply"; break; }
            if (data.empty()) { error = "the file ended early"; break; }
            if (!out.write(data.data(), data.size())) { error = "could not write " + destination.getFullPathName(); break; }
            offset += static_cast<uint32_t>(data.size());
            if (progress && !progress(offset, size)) { error = "stopped"; break; }
        }
        out.flush();
        done = offset >= size && error.isEmpty();
    }
    if (!done) destination.deleteFile();
    else error.clear();
    return done;
}

} // namespace strukture::timecode::djlink::nfs
