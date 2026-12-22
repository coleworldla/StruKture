// test_osc_viewer_server.cpp — the network OSC viewer's HTTP contract, pure and over a real socket.

#include "OscViewerServer.h"

#include <iostream>
#include <string>

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}
std::string text(const juce::MemoryBlock& b) { return std::string(static_cast<const char*>(b.getData()), b.getSize()); }
}

int main() {
    OscViewerServer server;

    // 1. the pure protocol
    {
        const auto page = text(server.respond("GET / HTTP/1.1\r\nHost: x\r\n\r\n"));
        check(page.rfind("HTTP/1.1 200 OK", 0) == 0, "GET / is 200");
        check(page.find("Content-Type: text/html") != std::string::npos, "GET / is HTML");
        check(page.find("STRUKTURE") != std::string::npos && page.find("/snapshot.json") != std::string::npos, "the page polls /snapshot.json");
        check(page.find("github.com/coleworldla/StruKture") != std::string::npos && page.find("AGPL-3.0") != std::string::npos, "the page links its source");
        check(page.find("STRUKTURE \xC2\xB7 OSC OUT") != std::string::npos && page.find("\xC3\x82") == std::string::npos, "its text reads as written [0.64.0]");
        const auto empty = text(server.respond("GET /snapshot.json HTTP/1.1\r\n\r\n"));
        check(empty.find("application/json") != std::string::npos && empty.find("\r\n\r\n{}") != std::string::npos, "no snapshot yet = {}");
        server.publish("{\"routes\":[{\"address\":\"/x\"}]}");
        const auto snap = text(server.respond("GET /snapshot.json?t=1 HTTP/1.1\r\n\r\n"));
        check(snap.find("{\"routes\":[{\"address\":\"/x\"}]}") != std::string::npos, "the published snapshot is served verbatim (query ignored)");
        check(snap.find("Access-Control-Allow-Origin: *") != std::string::npos, "CORS open for other pages");
        check(text(server.respond("GET /nope HTTP/1.1\r\n\r\n")).rfind("HTTP/1.1 404", 0) == 0, "unknown path is 404");
        check(text(server.respond("POST /snapshot.json HTTP/1.1\r\n\r\n")).rfind("HTTP/1.1 405", 0) == 0, "POST is refused");
    }

    // 2. over a real socket on a free port
    {
        check(server.start(0), "starts on a free port");
        check(server.port() > 0, "reports the bound port");
        const juce::URL url("http://127.0.0.1:" + juce::String(server.port()) + "/snapshot.json");
        const auto body = url.readEntireTextStream(false);
        check(body == "{\"routes\":[{\"address\":\"/x\"}]}", "a browser-style GET gets the snapshot");
        check(server.hitCount() == 1, "one hit counted");
        server.stop();
        check(! server.isRunning() && server.port() == 0, "stopped");
    }

    check(! OscViewerServer::localAddresses().contains("127.0.0.1"), "loopback is not offered as a viewer URL");

    // 3. DETECT NETWORKS: every adapter with a name, an address and a kind; loopback left out; the shareable ones first
    {
        const auto nets = OscViewerServer::networkInterfaces();
        check(nets.isArray(), "networkInterfaces is an array");
        bool shaped = true, loopback = false, sorted = true;
        int lastScore = 1 << 20;
        if (auto* arr = nets.getArray()) {
            for (const auto& n : *arr) {
                auto* o = n.getDynamicObject();
                if (o == nullptr) { shaped = false; continue; }
                const auto ip = o->getProperty("address").toString();
                if (ip.startsWith("127.")) loopback = true;
                if (! o->hasProperty("name") || ! o->hasProperty("kind") || ! o->hasProperty("up") || ! o->hasProperty("gateway") || ip.isEmpty()) shaped = false;
                const int score = (static_cast<bool>(o->getProperty("up")) ? 8 : 0) + (o->getProperty("gateway").toString().isNotEmpty() ? 4 : 0);
                if (score > lastScore) sorted = false;
                lastScore = score;
            }
        }
        check(shaped, "every interface carries name, address, kind, up, gateway");
        check(! loopback, "loopback is not an interface to share");
        check(sorted, "interfaces that are up and routed come first");
        if (auto* arr = nets.getArray())                              // informational: what this machine reports
            for (const auto& n : *arr)
                if (auto* o = n.getDynamicObject())
                    std::cout << "  net: " << o->getProperty("name").toString() << " · " << o->getProperty("address").toString() << "/" << static_cast<int>(o->getProperty("prefix"))
                              << " · " << o->getProperty("kind").toString() << " · gateway " << o->getProperty("gateway").toString() << (static_cast<bool>(o->getProperty("up")) ? "" : " · down") << "\n";
    }

    if (failures == 0) std::cout << "osc_viewer_server: ok\n";
    return failures == 0 ? 0 : 1;
}
