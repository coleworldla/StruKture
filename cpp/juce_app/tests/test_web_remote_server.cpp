// WEB REMOTE [0.44.0]: the protocol without sockets (parseHead, tokens, static paths, Host, every guard of `handle`,
// the relay to the page and its timeout), then over a real loopback socket.

#include "WebRemoteServer.h"
#include "UnrealBridgeWire.h"

#include <juce_core/juce_core.h>

#include <iostream>

using namespace strukture::remote;
using juce::String;
using juce::var;

static int failures = 0;
static void check(bool ok, const String& what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << std::endl; }
}

static String bodyOf(const Response& r) { return String::fromUTF8(static_cast<const char*>(r.body.getData()), static_cast<int>(r.body.getSize())); }
static var jsonOf(const Response& r) { return juce::JSON::parse(bodyOf(r)); }

static Request req(const String& method, const String& path, const String& body = {}, const String& token = {},
                   const String& peer = "192.168.1.50", const String& local = "192.168.1.10") {
    Request r;
    r.method = method;
    r.path = path;
    r.body = body;
    r.peer = peer;
    r.local = local;
    r.headers.set("host", local + ":47440");
    if (method == "POST") r.headers.set("content-type", "application/json");
    if (token.isNotEmpty()) r.headers.set("authorization", "Bearer " + token);
    return r;
}

static std::vector<strukture::timecode::NetInterface> fakeNets() {
    strukture::timecode::NetInterface lan;
    lan.name = "Ethernet";
    lan.ip = { 192, 168, 1, 10 };
    lan.prefixLength = 24;
    strukture::timecode::NetInterface lo;
    lo.name = "lo";
    lo.ip = { 127, 0, 0, 1 };
    lo.prefixLength = 8;
    lo.loopback = true;
    return { lan, lo };
}

static String raw(int port, const String& text) {
    juce::StreamingSocket s;
    if (! s.connect("127.0.0.1", port, 2000)) return {};
    s.write(text.toRawUTF8(), static_cast<int>(text.getNumBytesAsUTF8()));
    juce::MemoryOutputStream got;
    char buf[4096];
    const auto until = juce::Time::getMillisecondCounter() + 4000;
    while (juce::Time::getMillisecondCounter() < until) {
        if (s.waitUntilReady(true, 100) != 1) continue;
        const int n = s.read(buf, sizeof(buf), false);
        if (n <= 0) break;
        got.write(buf, static_cast<size_t>(n));
    }
    return got.toUTF8();
}

int main() {
    // ─── parseHead ───────────────────────────────────────────────────────────
    {
        Request r;
        check(parseHead("GET /api/state?x=1 HTTP/1.1\r\nHost: 1.2.3.4:47440\r\nAuthorization: Bearer abc\r\n\r\n", r), "a plain GET parses");
        check(r.method == "GET" && r.path == "/api/state" && r.query == "x=1", "method, path and query");
        check(r.headers.getValue("host", {}) == "1.2.3.4:47440" && r.headers.getValue("authorization", {}) == "Bearer abc", "headers by lower-case name");
        Request bad;
        check(! parseHead("GET /\r\n\r\n", bad), "no HTTP version is refused");
        check(! parseHead("GET http://evil/ HTTP/1.1\r\n\r\n", bad), "an absolute target is refused");
        check(! parseHead("get / HTTP/1.1\r\n\r\n", bad), "a lower-case verb is refused");
        check(! parseHead("GET / HTTP/1.1\r\nno colon here\r\n\r\n", bad), "a header line without a colon is refused");
    }

    // ─── tokens ──────────────────────────────────────────────────────────────
    const String secret = "0123456789abcdef0123456789abcdef";
    {
        const auto t = deviceToken(secret, "00112233aabbccdd");
        check(tokenDevice(secret, t) == "00112233aabbccdd", "a token names its device");
        check(tokenDevice("ffffffffffffffffffffffffffffffff", t).isEmpty(), "another secret (FORGET PHONES) refuses it");
        auto tampered = t.substring(0, t.length() - 1) + (t.getLastCharacter() == '0' ? "1" : "0");
        check(tokenDevice(secret, tampered).isEmpty(), "a changed MAC is refused");
        check(tokenDevice(secret, "00112233aabbccde" + t.fromFirstOccurrenceOf(".", true, false)).isEmpty(), "another id under the same MAC is refused");
        check(tokenDevice("short", t).isEmpty(), "a short secret signs nothing");
        check(tokenDevice(secret, "").isEmpty() && tokenDevice(secret, ".").isEmpty(), "empty tokens are refused");
    }

    // ─── static files ────────────────────────────────────────────────────────
    auto root = juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("strukture-web-remote-test").getChildFile("remote");
    root.deleteRecursively();
    root.getChildFile("assets").createDirectory();
    root.getChildFile("index.html").replaceWithText("<!doctype html><title>remote</title>");
    root.getChildFile("assets/app-1234.js").replaceWithText("console.log(1)");
    root.getChildFile(".secret.html").replaceWithText("no");
    root.getChildFile("notes.exe").replaceWithText("no");
    root.getParentDirectory().getChildFile("outside.html").replaceWithText("no");
    {
        check(staticFile(root, "/") == root.getChildFile("index.html"), "/ is index.html");
        check(staticFile(root, "/assets/app-1234.js") == root.getChildFile("assets/app-1234.js"), "an asset");
        check(staticFile(root, "/../outside.html") == juce::File(), "'..' never leaves the root");
        check(staticFile(root, "/assets/../../outside.html") == juce::File(), "'..' inside a path");
        check(staticFile(root, "/%2e%2e/outside.html") == juce::File(), "escapes are refused");
        check(staticFile(root, "/assets\\..\\..\\outside.html") == juce::File(), "backslashes are refused");
        check(staticFile(root, "/.secret.html") == juce::File(), "hidden files are refused");
        check(staticFile(root, "/notes.exe") == juce::File(), "a file of no web type is refused");
        check(staticFile(root, "/missing.js") == juce::File(), "a missing file");
        check(staticFile(root, "//index.html") == juce::File(), "an empty segment");
    }

    // ─── Host ────────────────────────────────────────────────────────────────
    check(hostAllowed("192.168.1.10:47440", "192.168.1.10"), "the connection's own address");
    check(hostAllowed("192.168.1.10", "192.168.1.10"), "without a port");
    check(! hostAllowed("evil.example:47440", "192.168.1.10"), "a name (DNS rebinding) is refused");
    check(! hostAllowed("192.168.1.11:47440", "192.168.1.10"), "another address is refused");
    check(hostAllowed("localhost:47440", "127.0.0.1") && hostAllowed("127.0.0.1:47440", "127.0.0.1"), "loopback names on loopback");
    check(! hostAllowed("localhost:47440", "192.168.1.10"), "localhost is a loopback name only");
    check(! hostAllowed("", "192.168.1.10") && ! hostAllowed("[::1]:47440", "127.0.0.1") && ! hostAllowed("192.168.1.10:x", "192.168.1.10"), "empty, IPv6 and a bad port");

    // ─── handle ──────────────────────────────────────────────────────────────
    {
        WebRemoteServer s;
        double now = 1000000.0;
        s.nowMs = [&now] { return now; };
        s.interfaces = [] { return fakeNets(); };
        s.callTimeoutMs = 200;
        Config c;
        c.port = 0;
        c.address = "127.0.0.1";
        c.secret = secret;
        c.root = root;
        check(s.start(c), "start on loopback, any port: " + s.lastError());
        const auto pin = s.status().getProperty("pin", var()).toString();
        check(pin.length() == 6 && pin.containsOnly("0123456789"), "a 6-digit PIN");

        // the static page needs no pairing
        auto r = s.handle(req("GET", "/"));
        check(r.status == 200 && bodyOf(r).contains("remote") && r.contentType.startsWith("text/html"), "the page");
        check(s.handle(req("POST", "/", "{}")).status == 405, "a POST to a file");
        check(s.handle(req("GET", "/../outside.html")).status == 404, "nothing outside UI/remote");

        // network rule, Host, Origin, content type
        check(s.handle(req("GET", "/", {}, {}, "10.0.0.5")).status == 403, "a phone on another subnet");
        auto wrongHost = req("GET", "/");
        wrongHost.headers.set("host", "evil.example:47440");
        check(s.handle(wrongHost).status == 421, "a Host that is not this computer's address");
        auto foreign = req("POST", "/api/pair", "{\"pin\":\"" + pin + "\"}");
        foreign.headers.set("origin", "http://evil.example");
        check(s.handle(foreign).status == 403 && jsonOf(s.handle(foreign)).getProperty("error", var()) == "origin", "another site's page");
        auto form = req("POST", "/api/pair", "pin=" + pin);
        form.headers.set("content-type", "application/x-www-form-urlencoded");
        check(s.handle(form).status == 415, "a form post (no preflight) is refused");
        check(s.handle(req("POST", "/api/pair", "{\"pin\":")).status == 400, "bad JSON");

        // the state and calls need a token
        check(s.handle(req("GET", "/api/state")).status == 401, "no token");
        check(s.handle(req("GET", "/api/state", {}, deviceToken("ffffffffffffffffffffffffffffffff", "00112233aabbccdd"))).status == 401, "another secret's token");

        // wrong PINs lock the address out for a minute, not the others
        const String wrong = pin == "000000" ? "111111" : "000000";
        for (int i = 0; i < 4; ++i) check(s.handle(req("POST", "/api/pair", "{\"pin\":\"" + wrong + "\"}")).status == 403, "a wrong PIN");
        r = s.handle(req("POST", "/api/pair", "{\"pin\":\"" + wrong + "\"}"));
        check(r.status == 403, "the fifth wrong PIN");
        r = s.handle(req("POST", "/api/pair", "{\"pin\":\"" + pin + "\"}"));
        check(r.status == 429 && jsonOf(r).getProperty("error", var()) == "locked" && static_cast<int>(jsonOf(r).getProperty("retryAfterSec", 0)) == 60,
              "locked: even the right PIN waits");
        check(s.handle(req("POST", "/api/pair", "{\"pin\":\"" + pin + "\",\"name\":\"Other\"}", {}, "192.168.1.51")).status == 200, "another address still pairs");
        now += 61000.0;
        r = s.handle(req("POST", "/api/pair", "{\"pin\":\"" + pin + "\",\"name\":\"Cole\\u0007's iPhone\"}"));
        check(r.status == 200, "after a minute the right PIN pairs");
        const auto token = jsonOf(r).getProperty("token", var()).toString();
        check(jsonOf(r).getProperty("access", var()) == "view", "VIEW ONLY by default");
        check(tokenDevice(secret, token) == jsonOf(r).getProperty("device", var()).toString(), "the token is signed by the secret");
        auto events = s.status().getProperty("events", var());
        bool lockLine = false, pairLine = false;
        for (const auto& e : *events.getArray()) {
            lockLine = lockLine || e.getProperty("text", var()).toString().contains("wrong PINs from 192.168.1.50");
            pairLine = pairLine || e.getProperty("text", var()).toString().contains("Cole's iPhone paired from 192.168.1.50 (VIEW ONLY)");
        }
        check(lockLine && pairLine, "the lockout and the pairing are LOG lines (control characters dropped from the name)");

        // the lockout is pairing's: a phone already paired at a locked address keeps reading (review)
        {
            const auto t51 = jsonOf(s.handle(req("POST", "/api/pair", "{\"pin\":\"" + pin + "\"}", {}, "192.168.1.52"))).getProperty("token", var()).toString();
            for (int i = 0; i < 5; ++i) s.handle(req("POST", "/api/pair", "{\"pin\":\"" + wrong + "\"}", {}, "192.168.1.52"));
            check(s.handle(req("POST", "/api/pair", "{\"pin\":\"" + pin + "\"}", {}, "192.168.1.52")).status == 429, "pairing is locked at .52");
            check(s.handle(req("GET", "/api/state", {}, t51, "192.168.1.52")).status == 200, "a paired phone at a locked address still reads");
        }

        // the state: the page's snapshot, wrapped
        r = s.handle(req("GET", "/api/state", {}, token));
        check(r.status == 200 && jsonOf(r).getProperty("state", 1).isVoid(), "no snapshot yet: state null");
        s.publish("{\"transport\":{\"playing\":true}}");
        r = s.handle(req("GET", "/api/state", {}, token));
        check(static_cast<bool>(jsonOf(r).getProperty("state", var()).getProperty("transport", var()).getProperty("playing", false)), "the published snapshot");
        check(jsonOf(r).getProperty("access", var()) == "view", "the access rides along");

        // calls: VIEW ONLY refuses, CONTROL relays to the page
        const auto call = String("{\"tool\":\"transport\",\"args\":{\"action\":\"play\"}}");
        r = s.handle(req("POST", "/api/call", call, token));
        check(r.status == 403 && jsonOf(r).getProperty("error", var()) == "view-only", "VIEW ONLY refuses a call");
        s.setAccess(true, false);
        check(s.handle(req("POST", "/api/call", call, token)).status == 503, "no page listening: answered at once");
        var seenPayload;
        s.onCall = [&s, &seenPayload](const var& p) {
            seenPayload = p;
            s.respond(p.getProperty("id", var()).toString(), juce::JSON::parse("{\"ok\":true,\"text\":\"played\"}"), {});
            return true;
        };
        r = s.handle(req("POST", "/api/call", call, token));
        check(r.status == 200 && static_cast<bool>(jsonOf(r).getProperty("ok", false))
              && jsonOf(r).getProperty("result", var()).getProperty("text", var()) == "played", "CONTROL: the page's answer");
        check(seenPayload.getProperty("tool", var()) == "transport" && seenPayload.getProperty("args", var()).getProperty("action", var()) == "play"
              && seenPayload.getProperty("name", var()) == "Cole's iPhone" && seenPayload.getProperty("address", var()) == "192.168.1.50",
              "the page gets the tool, its arguments and who asked");
        s.onCall = [&s](const var& p) { s.respond(p.getProperty("id", var()).toString(), {}, "refused: STANDBY"); return true; };
        r = s.handle(req("POST", "/api/call", call, token));
        check(r.status == 200 && ! static_cast<bool>(jsonOf(r).getProperty("ok", true)) && jsonOf(r).getProperty("error", var()) == "refused: STANDBY", "the page's refusal");
        s.onCall = [](const var&) { return true; };   // never answers
        r = s.handle(req("POST", "/api/call", call, token));
        check(r.status == 504, "a call the page never answers times out");
        check(s.handle(req("POST", "/api/call", "{\"tool\":\"Transport;rm\"}", token)).status == 400, "a tool name that is not one");
        r = s.handle(req("POST", "/api/call", "{\"tool\":\"transport\",\"args\":[1]}", token));
        check(r.status == 400, "arguments that are not an object: " + String(r.status) + " " + bodyOf(r));
        // eight calls a second per phone
        s.onCall = [&s](const var& p) { s.respond(p.getProperty("id", var()).toString(), var(true), {}); return true; };
        now += 5000.0;
        int ok = 0, slow = 0;
        for (int i = 0; i < 12; ++i) {
            const auto st = s.handle(req("POST", "/api/call", call, token)).status;
            if (st == 200) ++ok; else if (st == 429) ++slow;
        }
        check(ok == 8 && slow == 4, "eight calls at once, then too fast (" + String(ok) + "/" + String(slow) + ")");

        // FORGET PHONES: a new secret, the old token is refused, the phones listed and the PIN go with it
        const auto pinBefore = s.status().getProperty("pin", var()).toString();
        check(s.status().getProperty("phones", var()).size() > 0, "phones are listed");
        c.secret = "fedcba9876543210fedcba9876543210";
        s.stop();
        check(s.start(c), "restart");
        check(s.handle(req("GET", "/api/state", {}, token)).status == 401, "a forgotten phone must pair again");
        check(s.status().getProperty("phones", var()).size() == 0, "the forgotten phones are no longer listed");
        check(s.status().getProperty("pin", var()).toString() != pinBefore, "a new secret makes a new PIN");
        const juce::String pinKept = s.status().getProperty("pin", var()).toString();
        s.stop();
        check(s.start(c) && s.status().getProperty("pin", var()).toString() == pinKept, "the same secret keeps the PIN");

        // twenty wrong PINs from many addresses retire the PIN
        now += 120000.0;
        for (int i = 0; i < 20; ++i)
            s.handle(req("POST", "/api/pair", "{\"pin\":\"" + wrong + "\"}", {}, "192.168.1." + String(100 + i)));
        const auto pin2 = s.status().getProperty("pin", var()).toString();
        check(static_cast<bool>(s.status().getProperty("pinRetired", false)), "the PIN is retired");
        check(s.handle(req("POST", "/api/pair", "{\"pin\":\"" + pin2 + "\"}", {}, "192.168.1.200")).status == 423, "a retired PIN pairs nothing");
        const auto pin3 = s.newPin();
        check(s.handle(req("POST", "/api/pair", "{\"pin\":\"" + pin3 + "\"}", {}, "192.168.1.201")).status == 200, "NEW PIN pairs again");

        // the request rate per address
        now += 10000.0;
        int served = 0;
        for (int i = 0; i < 60; ++i) if (s.handle(req("GET", "/", {}, {}, "192.168.1.77")).status == 200) ++served;
        check(served == 40, "40 requests at once from one address, then too fast (" + String(served) + ")");
        s.stop();
    }

    // ─── a real socket ───────────────────────────────────────────────────────
    {
        WebRemoteServer s;
        Config c;
        c.port = 0;
        c.address = "127.0.0.1";
        c.secret = secret;
        c.root = root;
        c.control = true;
        s.onCall = [&s](const var& p) {
            juce::Thread::launch([&s, id = p.getProperty("id", var()).toString()] { juce::Thread::sleep(30); s.respond(id, var("done"), {}); });
            return true;
        };
        check(s.start(c), "start for the socket test");
        const int port = s.port();
        const auto host = "Host: 127.0.0.1:" + String(port) + "\r\n";
        auto page = raw(port, "GET / HTTP/1.1\r\n" + host + "\r\n");
        check(page.startsWith("HTTP/1.1 200 OK") && page.contains("Content-Security-Policy:") && page.contains("<title>remote</title>")
              && ! page.containsIgnoreCase("Access-Control-Allow-Origin"), "the page over a socket, no CORS header");
        const auto pin = s.status().getProperty("pin", var()).toString();
        const String body = "{\"pin\":\"" + pin + "\",\"name\":\"Tablet\"}";
        auto paired = raw(port, "POST /api/pair HTTP/1.1\r\n" + host + "Content-Type: application/json\r\nContent-Length: " + String(body.length()) + "\r\n\r\n" + body);
        check(paired.startsWith("HTTP/1.1 200 OK"), "pairing over a socket");
        const auto token = juce::JSON::parse(paired.fromFirstOccurrenceOf("\r\n\r\n", false, false)).getProperty("token", var()).toString();
        const String call = "{\"tool\":\"transport\",\"args\":{\"action\":\"stop\"}}";
        auto answered = raw(port, "POST /api/call HTTP/1.1\r\n" + host + "Content-Type: application/json\r\nAuthorization: Bearer " + token
                                  + "\r\nContent-Length: " + String(call.length()) + "\r\n\r\n" + call);
        check(answered.startsWith("HTTP/1.1 200 OK")
              && juce::JSON::parse(answered.fromFirstOccurrenceOf("\r\n\r\n", false, false)).getProperty("result", var()) == "done", "a relayed call answered from another thread");
        auto big = raw(port, "POST /api/pair HTTP/1.1\r\n" + host + "Content-Type: application/json\r\nContent-Length: 999999\r\n\r\n");
        check(big.startsWith("HTTP/1.1 413"), "a body over 16 KB is refused before it is read");
        auto chunked = raw(port, "POST /api/pair HTTP/1.1\r\n" + host + "Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n");
        check(chunked.startsWith("HTTP/1.1 411"), "chunked bodies are refused");
        // a response bigger than a send buffer arrives whole (review [1]: one non-blocking send cut it short)
        {
            juce::MemoryBlock bigFile;
            bigFile.setSize(6 * 1024 * 1024, true);
            root.getChildFile("assets/big-0000.js").replaceWithData(bigFile.getData(), bigFile.getSize());
            juce::StreamingSocket sk;
            check(sk.connect("127.0.0.1", port, 2000), "connect for the big file");
            const String rq = "GET /assets/big-0000.js HTTP/1.1\r\n" + host + "\r\n";
            sk.write(rq.toRawUTF8(), static_cast<int>(rq.getNumBytesAsUTF8()));
            juce::Thread::sleep(300);   // a slow reader: the server must wait for the buffer, not give up
            juce::int64 got = 0;
            char b[65536];
            const auto until = juce::Time::getMillisecondCounter() + 10000;
            while (juce::Time::getMillisecondCounter() < until) {
                if (sk.waitUntilReady(true, 200) != 1) continue;
                const int n = sk.read(b, sizeof(b), false);
                if (n <= 0) break;
                got += n;
            }
            check(got > 6 * 1024 * 1024, "6 MB arrive whole (" + String(got) + " bytes)");
            root.getChildFile("assets/big-0000.js").deleteFile();
        }
        check(! s.isPending("r999"), "an unknown call is not pending");
        auto head = raw(port, "HEAD / HTTP/1.1\r\n" + host + "\r\n");
        check(head.startsWith("HTTP/1.1 200 OK") && ! head.contains("<title>"), "HEAD: headers only");
        // a call still waiting when the server stops is woken, not left for 8 s
        s.onCall = [](const var&) { return true; };
        auto waiting = std::make_shared<String>();
        juce::Thread::launch([waiting, port, host, token, call] {
            *waiting = raw(port, "POST /api/call HTTP/1.1\r\n" + host + "Content-Type: application/json\r\nAuthorization: Bearer " + token
                                 + "\r\nContent-Length: " + String(call.length()) + "\r\n\r\n" + call);
        });
        juce::Thread::sleep(200);
        const auto t0 = juce::Time::getMillisecondCounter();
        s.stop();
        check(juce::Time::getMillisecondCounter() - t0 < 3000, "stop wakes a waiting call");
        juce::Thread::sleep(300);
        check(waiting->startsWith("HTTP/1.1 504") || waiting->startsWith("HTTP/1.1 503"), "the waiting call is answered: " + waiting->substring(0, 20));
        check(! s.isRunning(), "stopped");
        Config other = c;
        other.port = port;
        juce::StreamingSocket squatter;
        check(squatter.createListener(port, "127.0.0.1"), "something else takes the port");
        check(! s.start(other) && s.errorCode() == "port-in-use", "a taken port is port-in-use, not a second listener");
        squatter.close();
        Config missing = c;
        missing.address = "10.99.99.99";
        check(! s.start(missing) && s.errorCode() == "interface-missing", "an adapter that is not up");
        Config noSecret = c;
        noSecret.secret = "";
        check(! s.start(noSecret) && s.errorCode() == "no-secret", "no secret, no server");
    }
    root.getParentDirectory().deleteRecursively();

    if (failures == 0) std::cout << "web remote server: all checks passed" << std::endl;
    return failures == 0 ? 0 : 1;
}
