// test_lightact_api_service.cpp - LIGHTACT API: the read-only link against a fake LightAct on this computer. It reads the
// project, the timelines and the sections; an answer may come in pieces, never, for another question or between updates;
// LightAct may close in the middle or not be LightAct at all. Whatever happens it only ever asks: the fake keeps every
// method it was sent, and each test ends by holding them to the read list.

#include "LightActApiService.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <functional>
#include <iostream>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <vector>

namespace net = strukture::net;
using strukture::LightActApiService;
using juce::String;
using juce::var;

namespace {
int failures = 0;
void check(bool ok, const String& what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << std::endl; }
    else std::cout << "ok   " << what << std::endl;
}
double nowMs() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
bool eventually(const std::function<bool()>& ok, int ms = 5000) {
    const double until = nowMs() + ms;
    while (nowMs() < until) { if (ok()) return true; sleepMs(5); }
    return ok();
}
var parse(const std::string& s) { return juce::JSON::parse(String::fromUTF8(s.data(), static_cast<int>(s.size()))); }
std::string compact(const var& v) { std::string out; net::appendJson(out, v); return out; }

/** the methods that play, move or change something in LightAct - and what they start with */
const char* const kControls[] = { "timeline.play", "timeline.pause", "timeline.stop", "timeline.seek", "timeline.gotoLandmark",
                                  "section.trigger", "project.save", "output.set", "variable.set", "variable.update", "undo." };

/** A LightAct that answers as 4.18 does, one connection at a time, with every answer open to a test's own `reply`. */
class FakeLightAct {
public:
    struct Conn {
        FakeLightAct& owner;
        int fd;
        int number;                                    // 1 = the first connection
        bool closed = false;
        void raw(const std::string& bytes) {
            size_t at = 0;
            while (at < bytes.size() && ! owner.stopping) {
                const long r = net::sendSome(fd, bytes.data() + at, bytes.size() - at);
                if (r < 0) return;
                if (r == 0) { net::waitIo(fd, true, 5); continue; }
                at += static_cast<size_t>(r);
            }
        }
        void line(const std::string& json) { raw(json + "\n"); }
        void answer(const var& request, const std::string& resultJson) {
            line("{\"jsonrpc\":\"2.0\",\"id\":" + compact(request["id"]) + ",\"result\":" + resultJson + "}");
        }
        void error(const var& request, int code, const std::string& message) {
            line("{\"jsonrpc\":\"2.0\",\"id\":" + compact(request["id"]) + ",\"error\":{\"code\":" + std::to_string(code) + ",\"message\":\"" + message + "\"}}");
        }
        void close() { closed = true; }
    };
    /** true = the test answered (or chose not to); false = the fake's own answer goes out */
    using Reply = std::function<bool(Conn&, const var& request)>;

    explicit FakeLightAct(Reply r = {}) : reply(std::move(r)) {
        listener.createListener(0, "127.0.0.1");
        port = listener.getBoundPort();
        thread = std::thread([this] { run(); });
    }
    ~FakeLightAct() { stop(); }
    void stop() {
        stopping = true;
        listener.close();
        if (thread.joinable()) thread.join();
    }
    int port = 0;
    std::atomic<int> connections { 0 };

    void setProject(const std::string& path, const std::string& name) { std::lock_guard<std::mutex> g(m); projectPath = path; projectName = name; }
    void setTimelines(const std::string& json) { std::lock_guard<std::mutex> g(m); timelines = json; }
    void setSections(const std::string& json) { std::lock_guard<std::mutex> g(m); sections = json; }
    std::vector<std::string> asked() const { std::lock_guard<std::mutex> g(m); return methods; }
    std::vector<var> requests() const { std::lock_guard<std::mutex> g(m); return lines; }
    int count(const std::string& method) const { const auto a = asked(); return static_cast<int>(std::count(a.begin(), a.end(), method)); }

    void standard(Conn& c, const var& request) {
        const auto method = request["method"].toString();
        std::string p, n, t, s;
        { std::lock_guard<std::mutex> g(m); p = projectPath; n = projectName; t = timelines; s = sections; }
        if (method == "system.hello") c.answer(request, R"({"apiVersion":1,"supportedApiVersions":[1],"lightactVersion":"4.1.0","sessionId":"1"})");
        else if (method == "system.describe") c.answer(request, describe);
        else if (method == "project.getInfo") c.answer(request, "{\"path\":\"" + p + "\",\"name\":\"" + n + "\",\"dirty\":false}");
        else if (method == "timeline.list") c.answer(request, t);
        else if (method == "section.list") c.answer(request, s);
        else c.error(request, -32601, "Method not found");
    }
    std::string describe = R"({"apiVersion":1,"methods":[{"name":"project.getInfo"},{"name":"timeline.list"},{"name":"section.list"},{"name":"timeline.play"}]})";

    std::atomic<bool> stopping { false };

private:
    void run() {
        while (! stopping) {
            std::unique_ptr<juce::StreamingSocket> s(listener.waitForNextConnection());
            if (s == nullptr) { if (stopping) return; sleepMs(5); continue; }
            const int fd = s->getRawSocketHandle();
            net::setNonBlocking(fd);
            net::setNoSigPipe(fd);
            Conn c { *this, fd, ++connections };
            net::LineSplitter splitter { 1 << 20 };
            while (! stopping && ! c.closed) {
                if ((net::waitIo(fd, false, 20) & 5) == 0) continue;
                char buf[4096];
                const long n = net::recvSome(fd, buf, sizeof(buf));
                if (n == 0 || n == -2) break;
                if (n < 0) continue;
                splitter.append(buf, static_cast<size_t>(n));
                std::string line;
                while (! c.closed && splitter.next(line)) {
                    const auto request = parse(line);
                    { std::lock_guard<std::mutex> g(m); methods.push_back(request["method"].toString().toStdString()); lines.push_back(request); }
                    if (! reply || ! reply(c, request)) standard(c, request);
                }
            }
            s->close();
        }
    }
    Reply reply;
    juce::StreamingSocket listener;
    std::thread thread;
    mutable std::mutex m;
    std::vector<std::string> methods;
    std::vector<var> lines;
    std::string projectPath = "C:/Shows/Northline.la", projectName = "Northline";
    std::string timelines = R"([{"id":2,"name":"Glass Harbor","duration":212.5,"state":"paused","time":0.0},{"id":7,"name":"Night Signal","duration":180.0,"state":"stopped","time":0.0}])";
    std::string sections = R"([{"id":31,"timelineId":2,"name":"Verse 1","start":0.0,"end":15.0,"fadeIn":0.5,"fadeOut":0.5,"dmxCueX":1,"dmxCueY":2,"dmxCueZ":-1,"color":[0.2,0.8,0.2,1.0]},{"id":32,"timelineId":7,"name":"Intro","start":0.0,"end":8.0,"dmxCueX":-1,"dmxCueY":-1,"dmxCueZ":-1}])";
};

LightActApiService::Timing quick() {
    LightActApiService::Timing t;
    // silentMs and answerMs are long: a busy machine must not reach them, and a test that is about them sets them short
    t.connectMs = 1000; t.silentMs = 5000; t.answerMs = 20000; t.pollMs = 30; t.sectionsMs = 90; t.retryFirstMs = 40; t.retryMaxMs = 160;
    return t;
}
String stateOf(const LightActApiService& s) { return s.snapshot()["state"].toString(); }
String reasonOf(const LightActApiService& s) { return s.snapshot()["reason"].toString(); }
bool connected(const LightActApiService& s) { return stateOf(s) == "connected"; }

/** whatever the test did, nothing but the read methods went out */
void onlyReads(const FakeLightAct& la, const String& where) {
    juce::StringArray other;
    for (const auto& m : la.asked()) if (! LightActApiService::readMethods().contains(String(m))) other.addIfNotAlreadyThere(String(m));
    check(other.isEmpty() && ! la.asked().empty(), where + ": only read methods were asked " + other.joinIntoString(", "));
}

void readList() {
    const auto& reads = LightActApiService::readMethods();
    check(reads.size() == 5 && reads.contains("system.hello") && reads.contains("system.describe") && reads.contains("project.getInfo")
          && reads.contains("timeline.list") && reads.contains("section.list"), "the read list is the handshake and the three lists");
    bool controls = false;
    for (const auto& r : reads) for (const auto* c : kControls) controls = controls || r.startsWith(c);
    check(! controls, "the read list names no method that plays, moves or changes LightAct");
}

void readsTheShow() {
    FakeLightAct la;
    LightActApiService s(la.port, quick());
    check(stateOf(s) == "off", "off until it is started");
    sleepMs(80);
    check(la.connections == 0, "nothing connects before start()");
    s.start();
    check(eventually([&] { return connected(s); }), "it connects");
    const auto v = s.snapshot();
    check(v["reason"].toString().isEmpty() && ! static_cast<bool>(v["stalled"]), "connected: no reason, not stalled");
    check(v["project"]["path"].toString() == "C:/Shows/Northline.la" && v["project"]["name"].toString() == "Northline", "the open project");
    check(v["timelines"].size() == 2 && static_cast<int>(v["timelines"][0]["id"]) == 2 && v["timelines"][0]["name"].toString() == "Glass Harbor"
          && std::abs(static_cast<double>(v["timelines"][0]["duration"]) - 212.5) < 1e-9, "the timelines with id, name and length");
    check(v["sections"].size() == 2 && static_cast<int>(v["sections"][0]["timelineId"]) == 2 && v["sections"][0]["name"].toString() == "Verse 1"
          && static_cast<int>(v["sections"][0]["cueX"]) == 1 && static_cast<int>(v["sections"][0]["cueY"]) == 2 && static_cast<int>(v["sections"][0]["cueZ"]) == -1,
          "the sections with their timeline and cue numbers");
    const auto first = la.requests().front();
    check(first["method"].toString() == "system.hello" && static_cast<int>(first["params"]["apiVersion"]) == 1 && first["params"]["client"].toString().startsWith("StruKture")
          && first["jsonrpc"].toString() == "2.0", "it says hello first, API version 1, as StruKture");
    std::set<std::string> ids;
    for (const auto& r : la.requests()) ids.insert(compact(r["id"]));
    check(ids.size() == la.requests().size(), "every question has an id of its own");
    onlyReads(la, "reads the show");
}

void followsChanges() {
    FakeLightAct la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    const auto r1 = static_cast<juce::int64>(s.snapshot()["revision"]);
    const int polls = la.count("timeline.list");
    eventually([&] { return la.count("timeline.list") >= polls + 4; });
    check(static_cast<juce::int64>(s.snapshot()["revision"]) == r1, "reading the same again is not a change");
    check(! s.snapshot(r1).hasProperty("timelines") && ! s.snapshot(r1).hasProperty("sections") && s.snapshot(r1 - 1)["timelines"].size() == 2,
          "the lists are left out while the reader has them");

    la.setTimelines(R"([{"id":2,"name":"Glass Harbor","duration":212.5,"state":"playing","time":63.2},{"id":7,"name":"Night Signal","duration":180.0,"state":"stopped","time":0.0}])");
    const int more = la.count("timeline.list");
    eventually([&] { return la.count("timeline.list") >= more + 4; });
    check(static_cast<juce::int64>(s.snapshot()["revision"]) == r1, "a timeline that plays is not a change of the lists");

    la.setTimelines(R"([{"id":2,"name":"Glass Harbour","duration":212.5,"state":"playing","time":64.0}])");
    check(eventually([&] { return s.snapshot()["timelines"].size() == 1 && s.snapshot()["timelines"][0]["name"].toString() == "Glass Harbour"; }), "a renamed and a deleted timeline are seen");
    const auto r2 = static_cast<juce::int64>(s.snapshot()["revision"]);
    check(r2 > r1, "... and the revision goes up");

    la.setSections(R"([{"id":31,"timelineId":2,"name":"Chorus","start":0.0,"end":15.0}])");
    check(eventually([&] { return s.snapshot()["sections"][0]["name"].toString() == "Chorus"; }), "a renamed section is seen");
    check(static_cast<int>(s.snapshot()["sections"][0]["cueX"]) == -1, "a section without cue numbers has none (-1)");
    onlyReads(la, "follows changes");
}

/** ids belong to one project: B's timelines must never be told as A's */
void projectSwitchInThePass() {
    std::atomic<int> infos { 0 };
    std::atomic<bool> second { false };
    FakeLightAct la([&](FakeLightAct::Conn& c, const var& q) {
        const auto method = q["method"].toString();
        // LightAct opens another project between a pass's first question and its lists
        if (method == "project.getInfo" && ++infos == 1) { c.answer(q, R"({"path":"C:/Shows/A.la","name":"A","dirty":false})"); second = true; return true; }
        if (! second) return false;
        if (method == "project.getInfo") { c.answer(q, R"({"path":"C:/Shows/B.la","name":"B","dirty":false})"); return true; }
        if (method == "timeline.list") { c.answer(q, R"([{"id":2,"name":"Of B","duration":1.0,"state":"paused","time":0.0}])"); return true; }
        return false;
    });
    LightActApiService s(la.port, quick());
    s.start();
    bool mixed = false;
    eventually([&] {
        const auto v = s.snapshot();
        if (v["project"]["path"].toString() == "C:/Shows/A.la" && v["timelines"].size() > 0) mixed = true;
        return v["project"]["path"].toString() == "C:/Shows/B.la";
    });
    const auto v = s.snapshot();
    check(! mixed && v["project"]["path"].toString() == "C:/Shows/B.la" && v["timelines"][0]["name"].toString() == "Of B", "a project opened in the middle of a pass: its timelines are told with its own path");
    onlyReads(la, "project switch");
}

void noProject() {
    FakeLightAct la([](FakeLightAct::Conn& c, const var& q) {
        if (q["method"].toString() != "project.getInfo") return false;
        c.error(q, -32000, "No project"); return true;
    });
    LightActApiService s(la.port, quick());
    s.start();
    check(eventually([&] { return connected(s); }) && s.snapshot()["project"].isVoid() && s.snapshot()["timelines"].size() == 0, "no project open: connected, with no project and no timelines");
    onlyReads(la, "no project");
}

void answersInPieces() {
    // every answer one byte at a time, "Café Lumière" and all: a character is split across two reads
    FakeLightAct* self = nullptr;
    FakeLightAct la([&](FakeLightAct::Conn& c, const var& q) {
        if (q["method"].toString() != "timeline.list") return false;
        const std::string line = "{\"jsonrpc\":\"2.0\",\"id\":" + compact(q["id"]) + ",\"result\":[{\"id\":4,\"name\":\"Caf\xc3\xa9 Lumi\xc3\xa8re\",\"duration\":9.5,\"state\":\"paused\",\"time\":0.0}]}\r\n";
        int n = 0;
        for (const char b : line) {
            if (self != nullptr && self->stopping) return true;
            c.raw(std::string(1, b));
            if (++n % 8 == 0) sleepMs(1); else std::this_thread::yield();
        }
        return true;
    });
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    check(eventually([&] { return connected(s); }, 15000) && s.snapshot()["timelines"][0]["name"].toString() == String::fromUTF8("Caf\xc3\xa9 Lumi\xc3\xa8re"), "an answer in one-byte pieces, CRLF at its end, is read whole");
    onlyReads(la, "in pieces");
}

void updatesBetweenAnswers() {
    // updates (a method, no id), an answer to a question nobody asked and the answer itself, in one write
    FakeLightAct la([](FakeLightAct::Conn& c, const var& q) {
        if (q["method"].toString() != "timeline.list") return false;
        c.raw("{\"jsonrpc\":\"2.0\",\"method\":\"timeline.time\",\"params\":{\"subscriptionId\":1,\"id\":2,\"time\":0.5}}\n"
              "{\"jsonrpc\":\"2.0\",\"id\":999999,\"result\":[{\"id\":66,\"name\":\"Not this one\",\"duration\":1.0}]}\n"
              "{\"jsonrpc\":\"2.0\",\"id\":" + compact(q["id"]) + ",\"result\":[{\"id\":5,\"name\":\"Low Tide\",\"duration\":60.0}]}\n"
              "{\"jsonrpc\":\"2.0\",\"method\":\"timeline.state\",\"params\":{\"subscriptionId\":2,\"id\":2,\"state\":\"playing\"}}\n");
        return true;
    });
    LightActApiService s(la.port, quick());
    s.start();
    check(eventually([&] { return connected(s); }) && s.snapshot()["timelines"].size() == 1 && s.snapshot()["timelines"][0]["name"].toString() == "Low Tide",
          "updates and an answer to another id are told apart from the answer");
    sleepMs(150);
    check(connected(s) && la.connections == 1, "... and the connection stays");
    onlyReads(la, "updates between answers");
}

void answerThatNeverComes() {
    std::atomic<bool> mute { false };
    FakeLightAct la([&](FakeLightAct::Conn&, const var& q) { return mute && q["method"].toString() == "timeline.list"; });
    auto t = quick();
    t.silentMs = 150; t.answerMs = 1500;
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    mute = true;
    check(eventually([&] { return static_cast<bool>(s.snapshot()["stalled"]); }) && connected(s) && s.snapshot()["timelines"].size() == 2,
          "no answer for a while: stalled, still connected, the lists kept");
    const int before = la.count("timeline.list");
    sleepMs(120);
    check(la.count("timeline.list") == before, "... and the question is not asked again on that connection");
    check(eventually([&] { return stateOf(s) == "down"; }) && reasonOf(s) == "no-answer", "no answer at all: the connection is given up, and it says so");
    check(! static_cast<bool>(s.snapshot()["stalled"]) && s.snapshot()["project"].isVoid() && s.snapshot()["timelines"].size() == 0, "... with nothing old shown");
    mute = false;
    check(eventually([&] { return connected(s); }), "it connects again once LightAct answers");
    onlyReads(la, "never answers");
}

void slowAnswerIsKept() {
    std::atomic<bool> slow { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la([&](FakeLightAct::Conn&, const var&) { while (slow && ! self->stopping) sleepMs(5); return false; });
    self = &la;
    auto t = quick();
    t.silentMs = 150;
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    slow = true;
    check(eventually([&] { return static_cast<bool>(s.snapshot()["stalled"]); }), "LightAct busy: stalled");
    slow = false;
    check(eventually([&] { return ! static_cast<bool>(s.snapshot()["stalled"]); }) && connected(s) && la.connections == 1, "it answers late: the same connection goes on");
}

void closesInTheMiddle() {
    std::atomic<bool> cut { false };
    FakeLightAct la([&](FakeLightAct::Conn& c, const var& q) {
        if (! cut || q["method"].toString() != "timeline.list") return false;
        c.raw("{\"jsonrpc\":\"2.0\",\"id\":"); c.close(); return true;       // half an answer, then gone
    });
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    cut = true;
    check(eventually([&] { return stateOf(s) == "down"; }) && reasonOf(s) == "lost", "LightAct closes in the middle of an answer: lost");
    cut = false;
    check(eventually([&] { return connected(s); }) && la.connections >= 2, "it connects again by itself");
    const auto r = la.requests();
    size_t hellos = 0;
    for (const auto& q : r) if (q["method"].toString() == "system.hello") ++hellos;
    check(static_cast<int>(hellos) == la.connections, "every connection starts with its own hello");
    onlyReads(la, "closes in the middle");

    // LightAct closed while it is being greeted again: it was LightAct a moment ago, so it is not "something else"
    std::atomic<bool> quits { false };
    FakeLightAct bye([&](FakeLightAct::Conn& c, const var&) { if (! quits) return false; c.close(); return true; });
    LightActApiService b(bye.port, quick());
    b.start();
    eventually([&] { return connected(b); });
    quits = true;
    const int had = bye.connections;
    eventually([&] { return bye.connections >= had + 3; });
    check(eventually([&] { return stateOf(b) == "down"; }) && reasonOf(b) == "lost", "LightAct quits while it is greeted again: lost");
}

void retriesGrow() {
    std::mutex m;
    std::vector<double> at;
    FakeLightAct la([&](FakeLightAct::Conn& c, const var&) { { std::lock_guard<std::mutex> g(m); at.push_back(nowMs()); } c.close(); return true; });
    LightActApiService s(la.port, quick());                 // 40, 80, 160, 160 ... ms
    s.start();
    eventually([&] { std::lock_guard<std::mutex> g(m); return at.size() >= 6; });
    std::vector<double> gaps;
    { std::lock_guard<std::mutex> g(m); for (size_t i = 1; i < at.size(); ++i) gaps.push_back(at[i] - at[i - 1]); }
    check(gaps.size() >= 5 && gaps[1] > 70 && gaps[2] > 150 && gaps[3] > 150 && gaps[4] < 5000, "the wait between attempts grows, up to its longest");
    check(reasonOf(s) == "not-api", "a program that hangs up on hello is not LightAct's API");

    s.stop();

    // start() while it waits: tries now - its own LightAct, so that every connection there is this one's
    FakeLightAct other([](FakeLightAct::Conn& c, const var&) { c.close(); return true; });
    auto slow = quick();
    slow.retryFirstMs = slow.retryMaxMs = 60000;
    LightActApiService again(other.port, slow);
    again.start();
    eventually([&] { return stateOf(again) == "down"; });
    sleepMs(100);
    check(other.connections == 1, "it waits out its delay");
    again.start();
    check(eventually([&] { return other.connections == 2; }), "start() again tries at once instead of waiting out the delay");
    eventually([&] { return stateOf(again) == "down"; });
    sleepMs(100);
    again.stop();
    again.start();
    check(eventually([&] { return other.connections == 3; }), "... and so does the row switched off and on again");
}

void notTheApi() {
    const auto says = [](const std::string& bytes, const String& what) {
        FakeLightAct la([&](FakeLightAct::Conn& c, const var&) { c.raw(bytes); return true; });
        LightActApiService s(la.port, quick());
        s.start();
        check(eventually([&] { return stateOf(s) == "down"; }) && reasonOf(s) == "not-api", what);
    };
    says("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n", "a web server on the port is not LightAct's API");
    says("{\"hello\":\"there\"}\n", "JSON that is not JSON-RPC is not LightAct's API");
    says("[{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}]\n", "a JSON list is not an answer");
    says("{\"jsonrpc\":\"2.0\",\"id\":1}\n", "an answer with neither a result nor an error is not one");
}

/** LightAct was heard, then sent what no reader takes: its own reason, not "something else listens there" */
void unreadableAnswer() {
    const auto says = [](const std::string& result, const String& what) {
        FakeLightAct la([&](FakeLightAct::Conn& c, const var& q) {
            if (q["method"].toString() != "timeline.list") return false;
            c.answer(q, result); return true;
        });
        LightActApiService s(la.port, quick());
        s.start();
        check(eventually([&] { return stateOf(s) == "down"; }) && reasonOf(s) == "bad-answer" && s.snapshot()["detail"].toString() == "timeline.list", what);
    };
    says("[{\"id\":2,\"name\":\"Caf\xe9\"}]", "a name that is not UTF-8: an answer that cannot be read, and to which question");
    says("{\"timelines\":[]}", "a list that is not a list cannot be read");

    // an error is no empty list: "no song has a timeline" would be wrong
    for (const char* method : { "timeline.list", "section.list" }) {
        FakeLightAct la([&](FakeLightAct::Conn& c, const var& q) {
            if (q["method"].toString() != method) return false;
            c.error(q, -32603, "Internal error"); return true;
        });
        LightActApiService s(la.port, quick());
        s.start();
        check(eventually([&] { return stateOf(s) == "down"; }) && reasonOf(s) == "bad-answer" && s.snapshot()["detail"].toString() == String(method) + ": Internal error",
              String(method) + " refused: not told as an empty list");
    }
}

void nothingListens() {
    int port = 0;
    { juce::StreamingSocket s; s.createListener(0, "127.0.0.1"); port = s.getBoundPort(); }
    LightActApiService s(port, quick());
    const auto v = s.start();
    check(v["state"].toString() == "connecting", "start() says it is connecting");
    check(eventually([&] { return stateOf(s) == "down"; }) && reasonOf(s) == "closed", "nothing listens there: closed");
}

void olderLightAct() {
    FakeLightAct la;
    la.describe = R"({"apiVersion":1,"methods":[{"name":"project.getInfo"},{"name":"timeline.list"}]})";
    LightActApiService s(la.port, quick());
    s.start();
    check(eventually([&] { return stateOf(s) == "down"; }) && reasonOf(s) == "missing" && s.snapshot()["detail"].toString().contains("section.list"), "a LightAct without a method it needs: missing, by name");
    check(la.count("project.getInfo") == 0, "... and nothing else is asked");

    FakeLightAct no([](FakeLightAct::Conn& c, const var& q) { if (q["method"].toString() != "system.hello") return false; c.error(q, -32602, "Unsupported apiVersion"); return true; });
    LightActApiService r(no.port, quick());
    r.start();
    check(eventually([&] { return stateOf(r) == "down"; }) && reasonOf(r) == "refused" && r.snapshot()["detail"].toString().contains("Unsupported apiVersion"), "LightAct refuses the handshake: refused, in its words");
}

void stops() {
    FakeLightAct la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.stop();
    check(eventually([&] { return stateOf(s) == "off"; }) && s.snapshot()["project"].isVoid() && s.snapshot()["timelines"].size() == 0, "stop(): off, with nothing shown");
    sleepMs(100);
    const auto n = la.asked().size();
    const int c = la.connections;
    sleepMs(200);
    check(la.asked().size() == n && la.connections == c, "... and nothing more is asked");
    s.start();
    check(eventually([&] { return connected(s); }), "start() connects again");
    s.start();
    sleepMs(120);
    check(connected(s) && la.connections == c + 1, "start() while connected changes nothing");
}

void neverBlocks() {
    FakeLightAct la([](FakeLightAct::Conn&, const var&) { return true; });     // takes every question, answers none
    auto t = quick();
    t.answerMs = 60000;
    auto s = std::make_unique<LightActApiService>(la.port, t);
    double worst = 0;
    const auto timed = [&](const std::function<void()>& f) { const double a = nowMs(); f(); worst = std::max(worst, nowMs() - a); };
    timed([&] { s->start(); });
    eventually([&] { return ! la.asked().empty(); });
    for (int i = 0; i < 50; ++i) timed([&] { s->snapshot(); });
    timed([&] { s->start(); });
    timed([&] { s->stop(); });
    check(worst < 1000, "start, stop and snapshot do not wait for LightAct (" + String(worst, 1) + " ms)");
    s->start();
    sleepMs(50);
    const double a = nowMs();
    s->shutdown();
    s.reset();
    check(nowMs() - a < 5000, "the app closes while a question is open");
}
} // namespace

int main() {
    readList();
    readsTheShow();
    followsChanges();
    projectSwitchInThePass();
    noProject();
    answersInPieces();
    updatesBetweenAnswers();
    answerThatNeverComes();
    slowAnswerIsKept();
    closesInTheMiddle();
    retriesGrow();
    notTheApi();
    unreadableAnswer();
    nothingListens();
    olderLightAct();
    stops();
    neverBlocks();
    std::cout << (failures == 0 ? "all passed" : std::to_string(failures) + " failed") << std::endl;
    return failures == 0 ? 0 : 1;
}
