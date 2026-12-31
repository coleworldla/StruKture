// test_lightact_api_service.cpp - LIGHTACT API: the link against a fake LightAct on this computer. It reads the project, the
// timelines and the sections; an answer may come in pieces, never, for another question or between updates; LightAct may
// close in the middle or not be LightAct at all. Whatever happens it only asks by itself: the fake keeps every method it
// was sent, and each reading test ends by holding them to the read list. Then the commands: in order, the newest seek
// only, never sent twice, none after a reconnect, none for another project, none from a STANDBY computer. Then what stands on
// Pause beside the song that plays: stopped by what LightAct says of it right then, and behind every command. Last the transfer
// of SEND TO OPEN LIGHTACT: a copy of the open project saved beside it, and another project opened through a layer.

#include "LightActApiService.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <functional>
#include <initializer_list>
#include <iostream>
#include <limits>
#include <map>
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
    t.connectMs = 1000; t.silentMs = 5000; t.answerMs = 20000; t.cueMs = 20000; t.pollMs = 30; t.sectionsMs = 90; t.retryFirstMs = 40; t.retryMaxMs = 160;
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

// ---- the commands ----
struct Step { const char* what; int id; double time = -1; double rate = 0; };
var steps(std::initializer_list<Step> list) {
    juce::Array<var> out;
    for (const auto& x : list) {
        auto* o = new juce::DynamicObject();
        out.add(var(o));
        o->setProperty("do", x.what);
        o->setProperty("id", x.id);
        if (x.time >= 0) o->setProperty("time", x.time);
        if (x.rate > 0) o->setProperty("rate", x.rate);
    }
    return out;
}
const String kShow = "C:/Shows/Northline.la";
bool taken(const var& answer) { return static_cast<bool>(answer["ok"]); }
/** what the fake was told to do, in order: "seek 2 12.5", "play 2" */
std::vector<std::string> told(const FakeLightAct& la) {
    std::vector<std::string> out;
    for (const auto& q : la.requests()) {
        const auto method = q["method"].toString();
        if (LightActApiService::readMethods().contains(method)) continue;
        auto line = (method.startsWith("timeline.") ? method.substring(9) : method) + " " + q["params"]["id"].toString();
        if (q["params"].hasProperty("time")) line << " " << String(static_cast<double>(q["params"]["time"]), 2);
        out.push_back(line.toStdString());
    }
    return out;
}
String joined(const std::vector<std::string>& v) { juce::StringArray a; for (const auto& x : v) a.add(x); return a.joinIntoString(", "); }
/** the faults as "play 2: unanswered" */
juce::StringArray faultsOf(const LightActApiService& s) {
    juce::StringArray out;
    const auto v = s.snapshot();
    if (const auto* list = v["faults"].getArray())
        for (const auto& f : *list) out.add(f["do"].toString() + " " + f["id"].toString() + ": " + f["why"].toString());
    return out;
}
void readList() {
    const auto& reads = LightActApiService::readMethods();
    check(reads.size() == 5 && reads.contains("system.hello") && reads.contains("system.describe") && reads.contains("project.getInfo")
          && reads.contains("timeline.list") && reads.contains("section.list"), "the read list is the handshake and the three lists");
    bool controls = false;
    for (const auto& r : reads) for (const auto* c : kControls) controls = controls || r.startsWith(c);
    check(! controls, "the read list names no method that plays, moves or changes LightAct");
    const auto& commands = LightActApiService::controlMethods();
    check(commands.size() == 5 && commands.contains("timeline.play") && commands.contains("timeline.pause") && commands.contains("timeline.stop")
          && commands.contains("timeline.seek") && commands.contains("section.trigger"), "the command list is play, pause, stop and seek of a timeline and the trigger of a section, nothing else");
    const auto& sends = LightActApiService::transferMethods();
    check(sends.size() == 5 && sends.contains("project.save") && sends.contains("timeline.create") && sends.contains("layer.create")
          && sends.contains("timeline.play") && sends.contains("timeline.delete"), "the transfer list is the save of a copy and the one timeline that opens a project");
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
/** the fake answers a control method as LightAct does */
FakeLightAct::Reply obeys(FakeLightAct::Reply first = {}) {
    return [first](FakeLightAct::Conn& c, const var& q) {
        if (first && first(c, q)) return true;
        if (! LightActApiService::controlMethods().contains(q["method"].toString())) return false;
        c.answer(q, "{\"id\":" + compact(q["params"]["id"]) + "}"); return true;
    };
}

void commandsInOrder() {
    std::atomic<bool> early { false }, slowStop { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn& c, const var& q) {
        if (! slowStop || q["method"].toString() != "timeline.stop") return false;
        for (int i = 0; i < 20 && ! self->stopping; ++i) sleepMs(10);
        if (net::waitIo(c.fd, false, 0) & 1) early = true;                     // something more came before stop was answered
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    check(taken(s.command(kShow, steps({ { "seek", 2, 12.5 }, { "play", 2 } }))), "a command is taken while connected");
    check(eventually([&] { return told(la).size() >= 2; }) && joined(told(la)) == "seek 2 12.50, play 2", "play from 12.5 s: seek, then play, with the timeline's id (" + joined(told(la)) + ")");
    const auto r = la.requests();
    size_t at = 0;
    while (at < r.size() && r[at]["method"].toString() != "timeline.seek") ++at;
    check(at > 0 && at < r.size() && r[at - 1]["method"].toString() == "project.getInfo", "... after asking which project is open");
    s.command(kShow, steps({ { "pause", 2 } }));
    slowStop = true;
    s.command(kShow, steps({ { "stop", 2 }, { "seek", 2, 0.0 } }));
    check(eventually([&] { return told(la).size() >= 5; }) && joined(told(la)) == "seek 2 12.50, play 2, pause 2, stop 2, seek 2 0.00", "pause, then stop and back to 0 (" + joined(told(la)) + ")");
    check(! early, "stop is answered before the seek to 0 goes out");
    sleepMs(100);
    check(told(la).size() == 5 && faultsOf(s).isEmpty() && la.connections == 1 && connected(s), "each went out once, with no fault, and the reading goes on");
}

void newestSeekOnly() {
    std::atomic<bool> hold { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn&, const var& q) {
        if (q["method"].toString() == "timeline.seek") while (hold && ! self->stopping) sleepMs(2);
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    hold = true;
    s.command(kShow, steps({ { "seek", 2, 1.0 } }));
    eventually([&] { return told(la).size() == 1; });
    for (int i = 2; i <= 60; ++i) s.command(kShow, steps({ { "seek", 2, static_cast<double>(i) } }));
    sleepMs(50);
    check(told(la).size() == 1, "while one seek is open no other goes out");
    hold = false;
    check(eventually([&] { return told(la).size() == 2; }), "then one more goes out");
    sleepMs(100);
    check(joined(told(la)) == "seek 2 1.00, seek 2 60.00", "... with the last position of the scrub (" + joined(told(la)) + ")");

    // a play takes the place of the seek before it; another timeline's seek and a pause between two seeks stay
    hold = true;
    s.command(kShow, steps({ { "seek", 2, 1.0 } }));
    eventually([&] { return told(la).size() == 3; });
    s.command(kShow, steps({ { "seek", 7, 5.0 } }));
    s.command(kShow, steps({ { "seek", 2, 6.0 } }));
    s.command(kShow, steps({ { "pause", 2 } }));
    s.command(kShow, steps({ { "seek", 2, 8.0 } }));
    s.command(kShow, steps({ { "seek", 2, 9.0 }, { "play", 2 } }));
    hold = false;
    eventually([&] { return told(la).size() >= 9; });
    sleepMs(100);
    const auto all = told(la);
    check(joined({ all.begin() + 3, all.end() }) == "seek 7 5.00, seek 2 6.00, pause 2, seek 2 9.00, play 2", "only the seek right before a newer one of the same timeline is left out (" + joined({ all.begin() + 3, all.end() }) + ")");
}

/** a position that runs on is sent as it is when it goes out, not as it was when it was asked for */
void positionRunsOn() {
    std::atomic<bool> hold { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn&, const var& q) {
        if (q["method"].toString() == "timeline.pause") while (hold && ! self->stopping) sleepMs(2);
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    hold = true;
    s.command(kShow, steps({ { "pause", 7 } }));
    eventually([&] { return told(la).size() == 1; });
    const double from = nowMs();
    s.command(kShow, steps({ { "seek", 2, 10.0, 1.0 }, { "play", 2 } }));
    s.command(kShow, steps({ { "trigger", 2 } }));                             // section 2 is not timeline 2: that one's position runs on
    s.command(kShow, steps({ { "seek", 7, 10.0 } }));
    sleepMs(400);
    hold = false;
    eventually([&] { return told(la).size() >= 5; });
    const double most = (nowMs() - from) / 1000.0 + 10.0;
    double rolling = 0, still = 0;
    for (const auto& q : la.requests())
        if (q["method"].toString() == "timeline.seek") (static_cast<int>(q["params"]["id"]) == 2 ? rolling : still) = static_cast<double>(q["params"]["time"]);
    check(rolling >= 10.39 && rolling <= most, "a play that waited 0.4 s starts where the song is by then (" + String(rolling, 3) + ")");
    check(std::abs(still - 10.0) < 1e-6, "a position that stands still is sent as it is");
}

/** play, then pause, while LightAct is busy: it ends where the song stands, not where it would be by now */
void positionStopsAtThePause() {
    std::atomic<bool> hold { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn&, const var& q) {
        if (static_cast<int>(q["params"]["id"]) == 7) while (hold && ! self->stopping) sleepMs(2);
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    hold = true;
    s.command(kShow, steps({ { "pause", 7 } }));
    eventually([&] { return told(la).size() == 1; });
    const double from = nowMs();
    s.command(kShow, steps({ { "seek", 2, 10.0, 1.0 }, { "play", 2 } }));
    sleepMs(200);
    s.command(kShow, steps({ { "pause", 2 } }));
    const double most = (nowMs() - from) / 1000.0 + 10.0;
    sleepMs(500);
    hold = false;
    check(eventually([&] { return la.count("timeline.pause") == 2; }), "play and pause both go out once LightAct answers");
    double at = 0;
    for (const auto& q : la.requests()) if (q["method"].toString() == "timeline.seek") at = static_cast<double>(q["params"]["time"]);
    check(at >= 10.19 && at <= most + 0.05, "... from where the pause came (" + String(at, 3) + ")");
}

/** the row went over to OSC, or to timecode: what still waits may not go out after that, the group in hand neither */
void droppedCommands() {
    std::atomic<bool> hold { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn&, const var& q) {
        if (q["method"].toString() == "timeline.seek") while (hold && ! self->stopping) sleepMs(2);
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    hold = true;
    s.command(kShow, steps({ { "seek", 2, 3.0 }, { "play", 2 } }));
    eventually([&] { return told(la).size() == 1; });
    s.command(kShow, steps({ { "stop", 7 }, { "seek", 7, 0.0 } }));
    s.drop();
    hold = false;
    check(eventually([&] { return faultsOf(s).size() == 2; }), "both are told (" + faultsOf(s).joinIntoString(", ") + ")");
    check(faultsOf(s).contains("play 2: dropped") && faultsOf(s).contains("stop 7: dropped"), "... as dropped");
    const int polls = la.count("timeline.list");
    eventually([&] { return la.count("timeline.list") >= polls + 2; });
    check(joined(told(la)) == "seek 2 3.00", "dropped: neither the play in hand nor the stop behind it goes out (" + joined(told(la)) + ")");
    check(taken(s.command(kShow, steps({ { "pause", 2 } }))) && eventually([&] { return la.count("timeline.pause") == 1; }), "... and the next command does");
}

/** never sent twice: what was open when LightAct closed, and what still waited, are told and forgotten */
void lostCommand() {
    std::atomic<bool> cut { true };
    FakeLightAct la(obeys([&](FakeLightAct::Conn& c, const var& q) {
        if (! cut || q["method"].toString() != "timeline.play") return false;
        sleepMs(100);                                                          // long enough for the next command to be waiting
        c.close(); return true;
    }));
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.command(kShow, steps({ { "seek", 2, 3.0 }, { "play", 2 } }));
    eventually([&] { return la.count("timeline.play") == 1; });
    check(taken(s.command(kShow, steps({ { "stop", 7 }, { "seek", 7, 0.0 } }))), "a second command waits behind it");
    check(eventually([&] { return faultsOf(s).size() == 2; }) && faultsOf(s)[0] == "play 2: unanswered" && faultsOf(s)[1] == "stop 7: unsent",
          "LightAct closes in the middle: the open command got no answer, the waiting one was not sent (" + faultsOf(s).joinIntoString(", ") + ")");
    cut = false;
    const int had = la.connections;
    check(eventually([&] { return connected(s) && la.connections > had - 1 && la.connections >= 2; }), "it connects again");
    const int polls = la.count("timeline.list");
    eventually([&] { return la.count("timeline.list") >= polls + 3; });
    check(joined(told(la)) == "seek 2 3.00, play 2", "... and sends nothing by itself (" + joined(told(la)) + ")");
    check(taken(s.command(kShow, steps({ { "pause", 2 } }))) && eventually([&] { return la.count("timeline.pause") == 1; }), "the next command goes out as usual");
}

void commandNeverAnswered() {
    std::atomic<bool> mute { true };
    FakeLightAct la(obeys([&](FakeLightAct::Conn&, const var& q) { return mute && q["method"].toString() == "timeline.seek"; }));
    auto t = quick();
    t.silentMs = 100; t.answerMs = 800;
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    s.command(kShow, steps({ { "seek", 2, 3.0 }, { "play", 2 } }));
    check(eventually([&] { return static_cast<bool>(s.snapshot()["stalled"]); }), "a command with no answer yet: stalled");
    check(eventually([&] { return faultsOf(s).size() == 1; }) && faultsOf(s)[0] == "play 2: unanswered", "no answer at all: told once, as the play it was");
    mute = false;
    eventually([&] { return la.connections >= 2 && connected(s); });
    sleepMs(150);
    check(la.count("timeline.seek") == 1 && la.count("timeline.play") == 0, "... never sent again, and its play neither");
}

void notWhileDisconnected() {
    std::atomic<bool> shut { true };
    FakeLightAct la(obeys([&](FakeLightAct::Conn& c, const var&) { if (! shut) return false; c.close(); return true; }));
    LightActApiService s(la.port, quick());
    const auto play = steps({ { "seek", 2, 3.0 }, { "play", 2 } });
    check(! taken(s.command(kShow, play)) && s.command(kShow, play)["error"].toString() == "not-connected", "off: a command is refused, not kept");
    s.start();
    eventually([&] { return stateOf(s) == "down"; });
    check(s.command(kShow, play)["error"].toString() == "not-connected", "down: refused, not kept");
    shut = false;
    eventually([&] { return connected(s); });
    sleepMs(150);
    check(told(la).empty(), "once connected nothing of it goes out");
}

/** ids belong to one project */
void otherProject() {
    FakeLightAct la(obeys());
    auto t = quick();
    t.pollMs = 60000;                                                          // the link has not seen the new project yet
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    la.setProject("C:/Shows/Low Tide.la", "Low Tide");
    la.setTimelines(R"([{"id":2,"name":"Another one","duration":60.0,"state":"stopped","time":0.0}])");
    s.command(kShow, steps({ { "seek", 2, 3.0 }, { "play", 2 } }));
    check(eventually([&] { return faultsOf(s).size() == 1; }) && faultsOf(s)[0] == "play 2: project" && told(la).empty(), "another project was opened: timeline 2 of that one is not played");
    check(eventually([&] { return s.snapshot()["project"]["path"].toString() == "C:/Shows/Low Tide.la"; }), "... and the new project is read at once");
    check(taken(s.command("C:/Shows/Low Tide.la", steps({ { "play", 2 } }))) && eventually([&] { return joined(told(la)) == "play 2"; }), "a command for the new project goes out");
}

void lightactRefuses() {
    FakeLightAct la(obeys([](FakeLightAct::Conn& c, const var& q) {
        if (static_cast<int>(q["params"]["id"]) != 99) return false;
        c.error(q, -32000, "Timeline not found or cannot play"); return true;
    }));
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.command(kShow, steps({ { "seek", 99, 3.0 }, { "play", 99 } }));
    s.command(kShow, steps({ { "play", 2 } }));
    check(eventually([&] { return la.count("timeline.play") == 1; }) && joined(told(la)) == "seek 99 3.00, play 2", "LightAct refuses the seek: its play is left out, the next command goes on (" + joined(told(la)) + ")");
    const auto v = s.snapshot();
    check(faultsOf(s).size() == 1 && faultsOf(s)[0] == "play 99: refused" && v["faults"][0]["detail"].toString() == "Timeline not found or cannot play"
          && static_cast<int>(v["faults"][0]["n"]) == 1, "... told in LightAct's own words, numbered");
    check(connected(s) && la.connections == 1, "... and the connection stays");
}

/** a cue: LightAct jumps to the section and plays it - by its id, in turn with the other commands */
void triggersASection() {
    FakeLightAct la(obeys([](FakeLightAct::Conn& c, const var& q) {
        if (static_cast<int>(q["params"]["id"]) != 99) return false;
        c.error(q, -32000, "Section not found"); return true;
    }));
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.command(kShow, steps({ { "seek", 2, 0.0 }, { "play", 2 } }));
    check(taken(s.command(kShow, steps({ { "trigger", 31 } }))), "a section's trigger is taken");
    check(eventually([&] { return told(la).size() >= 3; }) && joined(told(la)) == "seek 2 0.00, play 2, section.trigger 31", "... and goes out after the play before it (" + joined(told(la)) + ")");
    const auto r = la.requests();
    const auto at = std::find_if(r.begin(), r.end(), [](const var& q) { return q["method"].toString() == "section.trigger"; });
    check(at != r.end() && compact((*at)["params"]) == R"({"id":31,"play":true})", "... with the section's id, to play");
    s.command(kShow, steps({ { "trigger", 99 } }));
    check(eventually([&] { return faultsOf(s).size() == 1; }) && faultsOf(s)[0] == "trigger 99: refused", "one LightAct refuses is told (" + faultsOf(s).joinIntoString(", ") + ")");
    sleepMs(100);
    check(told(la).size() == 4 && connected(s), "... and not sent again");
}

/** LightAct stands still while a cue is due: fired by the time it answers, the cue would jump back in the song */
void lateCue() {
    std::atomic<bool> hold { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn&, const var& q) {
        if (q["method"].toString() == "timeline.pause") while (hold && ! self->stopping) sleepMs(2);
        return false;
    }));
    self = &la;
    auto t = quick();
    t.cueMs = 200;
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    hold = true;
    s.command(kShow, steps({ { "pause", 7 } }));
    eventually([&] { return told(la).size() == 1; });
    s.command(kShow, steps({ { "trigger", 31 } }));
    s.command(kShow, steps({ { "seek", 2, 5.0 }, { "play", 2 } }));
    sleepMs(400);
    hold = false;
    check(eventually([&] { return told(la).size() >= 3; }) && joined(told(la)) == "pause 7, seek 2 5.00, play 2", "a cue that waited too long is not fired; the play after it is sent (" + joined(told(la)) + ")");
    check(eventually([&] { return faultsOf(s).size() == 1; }) && faultsOf(s)[0] == "trigger 31: late", "... and it is told (" + faultsOf(s).joinIntoString(", ") + ")");
}

/** where LightAct's timelines stand: asked often only while somebody looks, and never as a change of the show */
void watchedClock() {
    const auto at = [](double t, const char* state) {
        return R"([{"id":2,"name":"Glass Harbor","duration":212.5,"state":")" + std::string(state) + R"(","time":)" + std::to_string(t) + R"(},{"id":7,"name":"Night Signal","duration":180.0,"state":"stopped","time":0.0}])";
    };
    std::atomic<bool> silent { false };
    FakeLightAct la([&](FakeLightAct::Conn&, const var&) { return silent.load(); });
    auto t = quick();
    t.pollMs = 60000; t.clockMs = 20; t.watchMs = 300;
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    sleepMs(200);
    const int before = la.count("timeline.list");
    check(before == 1 && ! s.snapshot().hasProperty("clock"), "nobody looks: the timelines are read with the show, no more often, and no clock is told");

    la.setTimelines(at(12.5, "playing"));
    const auto clock = [&] { return s.snapshot(-1, true)["clock"]; };
    const auto first = [&](const char* key) { const auto c = clock(); return c["timelines"].size() > 0 ? c["timelines"][0][key] : var(); };
    check(eventually([&] { return static_cast<double>(first("time")) == 12.5; }) && first("state").toString() == "playing" && static_cast<int>(first("id")) == 2,
          "looked at: the timeline's own time and play state, soon");
    check(static_cast<double>(clock()["age"]) >= 0 && static_cast<double>(clock()["age"]) < 2000, "... and how long ago LightAct said so");
    const auto revision = static_cast<juce::int64>(s.snapshot()["revision"]);
    la.setTimelines(at(13.0, "paused"));
    check(eventually([&] { return static_cast<double>(first("time")) == 13.0; }) && static_cast<juce::int64>(s.snapshot()["revision"]) == revision && la.count("project.getInfo") == 2,
          "a time that runs is no change of the show: no list is read again for it");

    silent = true;
    sleepMs(120);
    const double a = clock()["age"];
    sleepMs(120);
    const double b = clock()["age"];
    check(b - a >= 90 && static_cast<double>(first("time")) == 13.0, "LightAct does not answer: the last time stays, and its age grows (" + String(a, 0) + ", " + String(b, 0) + " ms)");
}

void watchEnds() {
    FakeLightAct la;
    auto t = quick();
    t.pollMs = 60000; t.clockMs = 20; t.watchMs = 200;
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    s.snapshot(-1, true);
    check(eventually([&] { return la.count("timeline.list") >= 4; }), "looked at once: the time is read again and again");
    sleepMs(600);
    const int n = la.count("timeline.list");
    sleepMs(300);
    check(la.count("timeline.list") == n, "... until nobody looked for a while");
    s.snapshot(-1, true);
    la.setTimelines(R"([{"id":2,"name":"Glass Harbor 2","duration":212.5,"state":"paused","time":0.0}])");
    check(eventually([&] { return s.snapshot()["timelines"].size() == 1; }), "a timeline renamed or gone is seen at that look, not at the next reading of the show");
    onlyReads(la, "looking at the time");
}

/** a STANDBY computer sends no control command: not taken, not sent when it was taken before, none by a reconnect or a takeover */
void standbySendsNothing() {
    std::atomic<bool> held { true }, hold { false }, cut { false };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn& c, const var& q) {
        if (cut) { c.close(); return true; }
        if (q["method"].toString() == "timeline.pause") while (hold && ! self->stopping) sleepMs(2);
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.setHoldFlag(&held);
    s.start();
    check(eventually([&] { return connected(s); }) && s.snapshot()["timelines"].size() == 2, "a STANDBY computer reads its own LightAct");
    const auto no = s.command(kShow, steps({ { "play", 2 } }));
    check(! taken(no) && no["held"].toString() == "standby", "... and takes no command");
    cut = true;
    eventually([&] { return stateOf(s) == "down"; });
    cut = false;
    eventually([&] { return connected(s); });
    sleepMs(150);
    check(told(la).empty(), "... nor does a reconnect send one");
    held = false;
    sleepMs(150);
    check(told(la).empty(), "a takeover sends nothing by itself");

    // LIVE, with a command under way and two waiting, when it goes to STANDBY
    hold = true;
    s.command(kShow, steps({ { "pause", 7 } }));
    eventually([&] { return told(la).size() == 1; });
    s.command(kShow, steps({ { "seek", 2, 3.0 }, { "play", 2 } }));
    s.command(kShow, steps({ { "trigger", 31 } }));
    held = true;
    hold = false;
    check(eventually([&] { return faultsOf(s).size() == 2; }) && faultsOf(s)[0] == "play 2: standby" && faultsOf(s)[1] == "trigger 31: standby", "what still waited at the change to STANDBY is dropped (" + faultsOf(s).joinIntoString(", ") + ")");
    held = false;
    sleepMs(150);
    check(joined(told(la)) == "pause 7", "... and stays dropped (" + joined(told(la)) + ")");
}

// ---- the other songs' timelines on Pause ----
/** A LightAct whose timelines stand as they are told to. Section 91 is timeline 9's. */
struct Stands {
    std::mutex m;
    std::map<int, std::string> by;
    /** a cue's timeline is told as it was for this long after the cue: LightAct does it at its next frame */
    int cueShowsMs = 0;
    std::atomic<double> cueAt { 0 };
    explicit Stands(std::map<int, std::string> states) : by(std::move(states)) {}
    void set(int id, const std::string& state) { std::lock_guard<std::mutex> g(m); by[id] = state; }
    std::string list() {
        std::lock_guard<std::mutex> g(m);
        std::string out;
        for (const auto& [id, state] : by) {
            const bool cued = id == 9 && cueAt > 0 && nowMs() - cueAt >= cueShowsMs;
            out += (out.empty() ? "" : ",") + ("{\"id\":" + std::to_string(id) + ",\"name\":\"T" + std::to_string(id) + "\",\"duration\":60.0,\"state\":\"" + (cued ? "playing" : state) + "\",\"time\":0.0}");
        }
        return "[" + out + "]";
    }
    /** `first` as in FakeLightAct: true = it answered */
    FakeLightAct::Reply reply(FakeLightAct::Reply first = {}) {
        return [this, first](FakeLightAct::Conn& c, const var& q) {
            if (first && first(c, q)) return true;
            const auto method = q["method"].toString();
            const int id = static_cast<int>(q["params"]["id"]);
            if (method == "timeline.list") { c.answer(q, list()); return true; }
            if (method == "section.list") { c.answer(q, R"([{"id":91,"timelineId":9,"name":"Haze","start":0.0,"end":8.0}])"); return true; }
            if (method == "timeline.play") set(id, "playing");
            if (method == "timeline.pause") set(id, "paused");
            if (method == "timeline.stop") set(id, "stopped");
            if (method == "section.trigger") cueAt = nowMs();
            return obeys()(c, q);
        };
    }
};
var idList(std::initializer_list<int> ids) { juce::Array<var> out; for (const int id : ids) out.add(id); return out; }
/** "1: 7, 2: 11" - what the snapshot says was stopped */
String stoppedOf(const LightActApiService& s) {
    juce::StringArray out;
    const auto v = s.snapshot();
    if (const auto* list = v["stopped"].getArray()) for (const auto& x : *list) out.add(x["n"].toString() + ": " + x["id"].toString());
    return out.joinIntoString(", ");
}
int stopsTold(const FakeLightAct& la) { return la.count("timeline.stop"); }

void stopsWhatStandsOnPause() {
    Stands st({ { 2, "paused" }, { 7, "paused" }, { 9, "playing" }, { 11, "paused" }, { 12, "stopped" }, { 13, "paused" } });
    FakeLightAct la(st.reply());
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    check(stoppedOf(s).isEmpty(), "nothing was stopped yet");
    s.command(kShow, steps({ { "seek", 2, 0.0 }, { "play", 2 } }));
    check(taken(s.stopPaused(kShow, idList({ 7, 9, 11, 12 }))), "the other songs' timelines are taken");
    check(eventually([&] { return stopsTold(la) >= 2; }) && joined(told(la)) == "seek 2 0.00, play 2, stop 7, stop 11", "after the play, those on Pause are stopped, once each and in the order given (" + joined(told(la)) + ")");
    sleepMs(150);
    check(told(la).size() == 4 && faultsOf(s).isEmpty(), "... and not the one that runs, the one that is stopped, nor one that was not named");
    const auto r = la.requests();
    const auto stop = std::find_if(r.begin(), r.end(), [](const var& q) { return q["method"].toString() == "timeline.stop"; });
    const auto at = static_cast<size_t>(stop - r.begin());
    check(at >= 2 && at < r.size() && r[at - 2]["method"].toString() == "timeline.list" && r[at - 1]["method"].toString() == "project.getInfo", "it asked where the timelines stand, and which project that was, right before");
    check(stoppedOf(s) == "1: 7, 2: 11", "what was stopped is told, numbered (" + stoppedOf(s) + ")");
    st.set(11, "paused");
    sleepMs(100);
    check(stopsTold(la) == 2, "one paused again later is left alone ...");
    s.stopPaused(kShow, idList({ 7, 11 }));
    check(eventually([&] { return stopsTold(la) == 3; }) && stoppedOf(s) == "1: 7, 2: 11, 3: 11", "... until it is asked for again (" + stoppedOf(s) + ")");
}

/** a press never waits behind the stops, also with a LightAct that is slow or stood still */
void pressesGoFirst() {
    for (const int slow : { 40, 250 }) {
        Stands st({ { 2, "playing" }, { 7, "paused" }, { 9, "paused" }, { 11, "paused" }, { 12, "paused" }, { 13, "paused" } });
        FakeLightAct* self = nullptr;
        FakeLightAct la(st.reply([&](FakeLightAct::Conn&, const var& q) {
            if (q["method"].toString() == "timeline.stop") for (int i = 0; i < slow / 10 && ! self->stopping; ++i) sleepMs(10);
            return false;
        }));
        self = &la;
        LightActApiService s(la.port, quick());
        s.start();
        eventually([&] { return connected(s); });
        s.stopPaused(kShow, idList({ 7, 9, 11, 12, 13 }));
        eventually([&] { return stopsTold(la) == 1; });
        s.command(kShow, steps({ { "pause", 2 } }));
        eventually([&] { return stopsTold(la) == 3; });
        s.command(kShow, steps({ { "seek", 2, 5.0 }, { "play", 2 } }));
        check(eventually([&] { return stopsTold(la) == 5; }, 15000) && joined(told(la)) == "stop 7, pause 2, stop 9, stop 11, seek 2 5.00, play 2, stop 12, stop 13",
              "a press goes out after the one stop that is open, " + String(slow) + " ms long (" + joined(told(la)) + ")");
    }
}

/** the list was read, and then a cue or a hand started one of them, or paused another */
void changedWhileTheyGoOut() {
    {
        Stands st({ { 2, "playing" }, { 7, "paused" }, { 9, "paused" }, { 11, "paused" } });
        st.cueShowsMs = 60000;                                        // LightAct has not shown the cue yet
        FakeLightAct* self = nullptr;
        FakeLightAct la(st.reply([&](FakeLightAct::Conn&, const var& q) {
            if (q["method"].toString() == "timeline.stop") for (int i = 0; i < 6 && ! self->stopping; ++i) sleepMs(10);
            return false;
        }));
        self = &la;
        LightActApiService s(la.port, quick());
        s.start();
        eventually([&] { return connected(s) && s.snapshot()["sections"].size() == 1; });
        s.stopPaused(kShow, idList({ 7, 9, 11 }));
        eventually([&] { return stopsTold(la) == 1; });
        s.command(kShow, steps({ { "trigger", 91 } }));
        check(eventually([&] { return stopsTold(la) == 2; }) && joined(told(la)) == "stop 7, section.trigger 91, stop 11", "a timeline a cue has started is not stopped, though LightAct still says it is on Pause (" + joined(told(la)) + ")");
        sleepMs(100);
        check(stopsTold(la) == 2, "... nor later");
    }
    {
        Stands st({ { 2, "playing" }, { 7, "paused" }, { 9, "paused" }, { 11, "paused" }, { 12, "playing" } });
        FakeLightAct la(st.reply([&](FakeLightAct::Conn&, const var& q) {
            if (q["method"].toString() == "timeline.stop" && static_cast<int>(q["params"]["id"]) == 7) { st.set(9, "playing"); st.set(12, "paused"); }
            return false;
        }));
        auto t = quick();
        t.standMs = 0;                                                // what LightAct said holds for one stop
        LightActApiService s(la.port, t);
        s.start();
        eventually([&] { return connected(s); });
        s.stopPaused(kShow, idList({ 7, 9, 11, 12 }));
        eventually([&] { return stopsTold(la) == 2; });
        sleepMs(150);
        check(joined(told(la)) == "stop 7, stop 11", "one started by hand meanwhile goes on, and one paused by hand meanwhile stays as it is (" + joined(told(la)) + ")");
    }
}

/** The look is two questions: where the timelines stand, and which project that was. Nothing else is asked here (no poll). */
void betweenTheTwoQuestions() {
    auto t = quick();
    t.pollMs = 60000;
    {
        Stands st({ { 2, "playing" }, { 7, "paused" } });
        std::atomic<bool> hold { false };
        FakeLightAct* self = nullptr;
        FakeLightAct la(st.reply([&](FakeLightAct::Conn&, const var&) { while (hold && ! self->stopping) sleepMs(2); return false; }));
        self = &la;
        LightActApiService s(la.port, t);
        s.start();
        eventually([&] { return connected(s); });
        sleepMs(60);
        const auto before = la.asked().size();
        hold = true;
        s.stopPaused(kShow, idList({ 7 }));
        eventually([&] { return la.asked().size() == before + 1; });
        s.command(kShow, steps({ { "pause", 2 } }));
        hold = false;
        eventually([&] { return stopsTold(la) == 1; });
        auto since = la.asked();
        since.erase(since.begin(), since.begin() + static_cast<long>(before));
        check(joined(since) == "timeline.list, project.getInfo, timeline.pause, timeline.list, project.getInfo, timeline.stop", "a press during the first question does not wait for the second (" + joined(since) + ")");
    }
    {
        Stands st({ { 2, "playing" }, { 7, "paused" }, { 9, "paused" } });
        std::atomic<bool> opens { false };
        FakeLightAct* self = nullptr;
        FakeLightAct la(st.reply([&](FakeLightAct::Conn& c, const var& q) {
            if (! opens.exchange(false)) return false;
            if (q["method"].toString() == "timeline.list") c.answer(q, st.list()); else self->standard(c, q);
            self->setProject("C:/Shows/Low Tide.la", "Low Tide");       // it has timelines 7 and 9 of its own, on Pause too
            return true;
        }));
        self = &la;
        LightActApiService s(la.port, t);
        s.start();
        eventually([&] { return connected(s); });
        sleepMs(60);
        opens = true;
        s.stopPaused(kShow, idList({ 7, 9 }));
        sleepMs(200);
        check(! opens && told(la).empty(), "LightAct opens another project between the two: nothing is stopped in that one (" + joined(told(la)) + ")");
    }
}

/** many of them: what LightAct said is asked again on the way, and SYNC LOCK's clock goes on meanwhile */
void aLongRow() {
    Stands st({ { 2, "playing" }, { 7, "paused" }, { 9, "paused" }, { 11, "paused" }, { 12, "paused" }, { 13, "paused" } });
    FakeLightAct* self = nullptr;
    FakeLightAct la(st.reply([&](FakeLightAct::Conn&, const var& q) {
        if (q["method"].toString() != "timeline.stop") return false;
        if (static_cast<int>(q["params"]["id"]) == 7) st.set(9, "playing");       // started by hand
        for (int i = 0; i < 6 && ! self->stopping; ++i) sleepMs(10);
        return false;
    }));
    self = &la;
    auto t = quick();
    t.pollMs = 60000;
    LightActApiService s(la.port, t);
    s.start();
    eventually([&] { return connected(s); });
    s.stopPaused(kShow, idList({ 7, 11, 12, 13, 9 }));
    eventually([&] { return stopsTold(la) == 4; });
    String seven;
    const auto v = s.snapshot(-1, true);
    if (const auto* list = v["clock"]["timelines"].getArray()) for (const auto& x : *list) if (static_cast<int>(x["id"]) == 7) seven = x["state"].toString();
    check(seven == "stopped", "where the timelines stand is known anew while they are stopped (" + seven + ")");
    sleepMs(200);
    check(joined(told(la)) == "stop 7, stop 11, stop 12, stop 13", "one started by hand early in a long row is not stopped at its end (" + joined(told(la)) + ")");
}

/** the next song's play: what is left of the first look is looked at again, for that song */
void theNextSongsTakesItsPlace() {
    Stands st({ { 2, "playing" }, { 7, "paused" }, { 9, "paused" }, { 11, "paused" }, { 12, "paused" } });
    FakeLightAct* self = nullptr;
    FakeLightAct la(st.reply([&](FakeLightAct::Conn&, const var& q) {
        if (q["method"].toString() == "timeline.stop") for (int i = 0; i < 6 && ! self->stopping; ++i) sleepMs(10);
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.stopPaused(kShow, idList({ 7, 9, 11, 12 }));
    eventually([&] { return stopsTold(la) == 1; });
    s.command(kShow, steps({ { "stop", 2 } }));
    s.command(kShow, steps({ { "seek", 11, 0.0 }, { "play", 11 } }));
    s.stopPaused(kShow, idList({ 2, 7, 9, 12 }));
    check(eventually([&] { return stopsTold(la) == 4; }) && joined(told(la)) == "stop 7, stop 2, seek 11 0.00, play 11, stop 9, stop 12", "the next song plays, and only what still stands on Pause is stopped, once (" + joined(told(la)) + ")");
    sleepMs(100);
    check(stopsTold(la) == 4 && faultsOf(s).isEmpty(), "... nothing more");
}

void whatEndsTheStops() {
    const auto all = std::map<int, std::string> { { 2, "playing" }, { 7, "paused" }, { 9, "paused" }, { 11, "paused" } };
    struct Case { const char* name; std::function<void(LightActApiService&, FakeLightAct&, std::atomic<bool>& held, std::atomic<bool>& cut)> end; };
    const Case cases[] = {
        { "the row is on OSC or on timecode from now on", [](LightActApiService& s, FakeLightAct&, std::atomic<bool>&, std::atomic<bool>&) { s.drop(); } },
        { "this computer goes to STANDBY", [](LightActApiService&, FakeLightAct&, std::atomic<bool>& held, std::atomic<bool>&) { held = true; } },
        { "LightAct opens another project", [](LightActApiService&, FakeLightAct& la, std::atomic<bool>&, std::atomic<bool>&) { la.setProject("C:/Shows/Low Tide.la", "Low Tide"); } },
        { "the connection ends", [](LightActApiService&, FakeLightAct&, std::atomic<bool>&, std::atomic<bool>& cut) { cut = true; } },
        { "the link is switched off", [](LightActApiService& s, FakeLightAct&, std::atomic<bool>&, std::atomic<bool>&) { s.stop(); } },
    };
    for (const auto& c : cases) {
        Stands st(all);
        std::atomic<bool> hold { true }, held { false }, cut { false };
        FakeLightAct* self = nullptr;
        FakeLightAct la(st.reply([&](FakeLightAct::Conn& conn, const var& q) {
            if (q["method"].toString() == "timeline.stop") while (hold && ! self->stopping) sleepMs(2);
            if (cut) { conn.close(); return true; }
            return false;
        }));
        self = &la;
        auto t = quick();
        t.standMs = 0;
        LightActApiService s(la.port, t);
        s.setHoldFlag(&held);
        s.start();
        eventually([&] { return connected(s); });
        s.stopPaused(kShow, idList({ 7, 9, 11 }));
        eventually([&] { return stopsTold(la) == 1; });
        c.end(s, la, held, cut);
        hold = false;
        sleepMs(60);
        cut = false; held = false;
        la.setProject(kShow.toStdString(), "Northline");
        s.start();
        eventually([&] { return connected(s); });
        sleepMs(200);
        check(joined(told(la)) == "stop 7", String(c.name) + ": the rest stays as it is, also afterwards (" + joined(told(la)) + ")");
    }
    // ids belong to one project, and a STANDBY computer stops nothing
    Stands st(all);
    FakeLightAct la(st.reply());
    LightActApiService s(la.port, quick());
    std::atomic<bool> held { false };
    s.setHoldFlag(&held);
    check(s.stopPaused(kShow, idList({ 7 }))["error"].toString() == "not-connected", "nothing is taken before the link is up");
    s.start();
    eventually([&] { return connected(s); });
    s.stopPaused("C:/Shows/Low Tide.la", idList({ 7, 9 }));
    held = true;
    const auto no = s.stopPaused(kShow, idList({ 7 }));
    check(! taken(no) && no["held"].toString() == "standby", "a STANDBY computer takes none");
    held = false;
    sleepMs(150);
    check(told(la).empty(), "none is stopped in another project than the one they are in (" + joined(told(la)) + ")");
    for (const auto& bad : { var(), var("7"), idList({}), idList({ 7, 0 }), idList({ -1 }) }) check(s.stopPaused(kShow, bad)["error"].toString() == "bad-command", "no list of timelines is refused");
    check(s.stopPaused({}, idList({ 7 }))["error"].toString() == "bad-command" && told(la).empty(), "... and so is one without its project");
}

void aStopThatIsRefused() {
    Stands st({ { 2, "playing" }, { 7, "paused" }, { 9, "paused" } });
    FakeLightAct la(st.reply([](FakeLightAct::Conn& c, const var& q) {
        if (q["method"].toString() != "timeline.stop" || static_cast<int>(q["params"]["id"]) != 7) return false;
        c.error(q, -32000, "Timeline not found"); return true;
    }));
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.stopPaused(kShow, idList({ 7, 9 }));
    check(eventually([&] { return stopsTold(la) == 2; }) && eventually([&] { return stoppedOf(s) == "1: 9"; }), "one LightAct refuses does not keep the others (" + stoppedOf(s) + ")");
    sleepMs(100);
    check(stopsTold(la) == 2 && faultsOf(s).size() == 1 && faultsOf(s)[0] == "stop 7: refused", "... it is told, and not sent again (" + faultsOf(s).joinIntoString(", ") + ")");
}

void badCommands() {
    FakeLightAct la(obeys());
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    const double nan = std::numeric_limits<double>::quiet_NaN();
    auto* o = new juce::DynamicObject();
    const var odd { juce::Array<var> { var(o) } };
    o->setProperty("do", "seek"); o->setProperty("id", 2); o->setProperty("time", nan);
    bool all = true;
    for (const auto& v : { steps({ { "save", 2 } }), steps({ { "timeline.play", 2 } }), steps({ { "play", 0 } }), steps({ { "seek", 2 } }), steps({}), odd, var(), var("play"),
                           steps({ { "play", 2 }, { "section.trigger", 31 } }), steps({ { "trigger", 0 } }) })
        all = all && s.command(kShow, v)["error"].toString() == "bad-command";
    check(all && s.command({}, steps({ { "play", 2 } }))["error"].toString() == "bad-command", "anything but play, pause, stop and seek of a timeline and the trigger of a section, in a named project, is refused");
    sleepMs(120);
    check(told(la).empty(), "... whole: nothing of it goes out");
}

void switchedOffWithCommandsWaiting() {
    std::atomic<bool> hold { true };
    FakeLightAct* self = nullptr;
    FakeLightAct la(obeys([&](FakeLightAct::Conn&, const var& q) {
        if (q["method"].toString() == "timeline.pause") while (hold && ! self->stopping) sleepMs(2);
        return false;
    }));
    self = &la;
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.command(kShow, steps({ { "pause", 7 } }));
    eventually([&] { return told(la).size() == 1; });
    s.command(kShow, steps({ { "play", 2 } }));
    s.stop();
    hold = false;
    s.start();
    eventually([&] { return connected(s); });
    sleepMs(150);
    check(joined(told(la)) == "pause 7", "the link switched off and on: what waited is not sent (" + joined(told(la)) + ")");
}

/** LightAct takes a command and says nothing: whoever plays, pauses and scrubs does not wait for it, and the queue has an end */
void commandsNeverBlock() {
    FakeLightAct la([](FakeLightAct::Conn&, const var& q) { return ! LightActApiService::readMethods().contains(q["method"].toString()); });
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    double worst = 0;
    int refused = 0;
    for (int i = 0; i < 2000; ++i) {
        const double a = nowMs();
        const auto r = s.command(kShow, steps({ { i % 2 ? "play" : "pause", 2 } }));
        worst = std::max(worst, nowMs() - a);
        if (! taken(r)) { ++refused; if (r["error"].toString() != "busy") { check(false, "a full queue says busy"); break; } }
    }
    check(worst < 500, "2000 commands to a LightAct that says nothing: none waits (" + String(worst, 1) + " ms)");
    check(refused > 1000, "... and the queue is not endless");
}

// ---- SEND TO OPEN LIGHTACT ----

/** A show folder with a project, and a LightAct that has it open and does what 4.18.0 did. */
struct Stage {
    juce::File folder = juce::File::getSpecialLocation(juce::File::tempDirectory).getNonexistentChildFile("strukture_send", "", false);
    juce::File show = folder.getChildFile("Northline.la"), copy = folder.getChildFile("Northline__curves_a.la"), out = folder.getChildFile("Northline__curves_b.la"),
               layer = folder.getChildFile("open.lay");
    Stage() {
        folder.createDirectory();
        show.replaceWithText("{}");
        out.replaceWithText("{}");
        layer.replaceWithText("{}");
    }
    static String saved(int n, const String& length) { return "{\n\t\"Timestamp\": \"29. Dec 26, 12:26:" + String(10 + n) + "\",\n\t\"Length\": " + length + "\n}"; }
    ~Stage() { folder.deleteRecursively(); }
    /** LightAct may answer with either slash */
    static std::string slashes(const juce::File& f) { return f.getFullPathName().replaceCharacter('\\', '/').toStdString(); }
};
var transferOf(const LightActApiService& s) { return s.snapshot()["transfer"]; }
bool ended(const LightActApiService& s) { const auto x = transferOf(s)["state"].toString(); return x == "done" || x == "failed"; }
String told(const var& x) { return x["do"].toString() + " " + x["state"].toString() + (x["why"].toString().isEmpty() ? "" : ": " + x["why"].toString()); }
var saveRequest(const Stage& st) {
    auto* o = new juce::DynamicObject();
    const var v(o);
    o->setProperty("do", "save");
    o->setProperty("project", String(Stage::slashes(st.show)));
    o->setProperty("to", st.copy.getFullPathName());
    return v;
}
var openRequest(const Stage& st) {
    auto* o = new juce::DynamicObject();
    const var v(o);
    o->setProperty("do", "open");
    o->setProperty("project", String(Stage::slashes(st.show)));
    o->setProperty("layer", st.layer.getFullPathName());
    o->setProperty("saved", st.copy.getFullPathName());
    if (! st.copy.existsAsFile()) st.copy.replaceWithText(Stage::saved(0, "212.5"));      // the save that came first
    o->setProperty("to", st.out.getFullPathName());
    return v;
}
/** LightAct as it is with SEND: `opens` after how many looks at the project the new one is there (-1: never) */
struct Sending {
    explicit Sending(const Stage& st, int opensAfter = 0) : stage(st), opens(opensAfter) {}
    bool operator()(FakeLightAct::Conn& c, const var& q) {
        const auto method = q["method"].toString();
        if (method == "project.save") { if (writes) juce::File(q["params"]["path"].toString()).replaceWithText(file(++saves)); c.answer(q, "{}"); return true; }
        if (method == "timeline.create") { c.answer(q, "{\"id\":99}"); return true; }
        if (method == "layer.create") { if (refusesLayer) c.error(q, -32000, "Template not found"); else c.answer(q, "{\"id\":100}"); return true; }
        if (method == "timeline.delete") { c.answer(q, "{}"); return true; }
        if (method == "timeline.play") { c.answer(q, "{}"); playing = true; return true; }
        if (method == "project.getInfo" && playing && opens >= 0 && looks++ >= opens) c.owner.setProject(Stage::slashes(stage.out), "Northline__curves_b");
        return false;
    }
    /** what LightAct writes on its first, second, ... save: the same project, with the time of the save in it */
    std::function<String(int)> file = [](int n) { return Stage::saved(n, "212.5"); };
    const Stage& stage;
    int opens;
    int looks = 0, saves = 0;
    bool playing = false, writes = true, refusesLayer = false;
};
std::vector<std::string> sent(const FakeLightAct& la) {
    std::vector<std::string> out;
    for (const auto& m : la.asked()) if (LightActApiService::transferMethods().contains(String(m))) out.push_back(m);
    return out;
}

void savesACopy() {
    Stage st;
    FakeLightAct la(Sending { st });
    la.setProject(Stage::slashes(st.show), "Northline");
    LightActApiService s(la.port, quick());
    check(s.transfer(saveRequest(st))["error"].toString() == "not-connected", "a transfer needs the link");
    s.start();
    eventually([&] { return connected(s); });
    check(transferOf(s).isVoid(), "no transfer is told before one was asked for");
    check(taken(s.transfer(saveRequest(st))), "the save is taken");
    check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "save done", "it ends as done (" + told(transferOf(s)) + ")");
    check(joined(sent(la)) == "project.save" && st.copy.existsAsFile() && st.show.loadFileAsString() == "{}", "one project.save, to the copy: the show file is as it was");
    check(s.transfer(saveRequest(st))["error"].toString() == "bad-request", "a file that is there is never saved over");
}

void saveIsChecked() {
    Stage st;
    Sending how { st };
    how.writes = false;
    FakeLightAct la(how);
    la.setProject(Stage::slashes(st.show), "Northline");
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    auto bad = saveRequest(st);
    bad.getDynamicObject()->setProperty("to", st.show.getFullPathName());
    check(s.transfer(bad)["error"].toString() == "bad-request", "never over the show file itself");
    bad.getDynamicObject()->setProperty("to", st.folder.getParentDirectory().getChildFile("strukture_elsewhere.la").getFullPathName());
    check(s.transfer(bad)["error"].toString() == "bad-request", "only beside the project that is open");
    bad.getDynamicObject()->setProperty("to", st.folder.getChildFile("Northline.txt").getFullPathName());
    check(s.transfer(bad)["error"].toString() == "bad-request", "only a project file");
    check(taken(s.transfer(saveRequest(st))) && eventually([&] { return ended(s); }) && told(transferOf(s)) == "save failed: not-written", "LightAct said yes and wrote nothing: that is no save (" + told(transferOf(s)) + ")");
    la.setProject("C:/Shows/Other.la", "Other");
    check(taken(s.transfer(saveRequest(st))) && eventually([&] { return ended(s); }) && told(transferOf(s)) == "save failed: project", "another project open by now: nothing is saved (" + told(transferOf(s)) + ")");
    check(la.count("project.save") == 1, "... and nothing was sent for it");
}

void opensAProject() {
    Stage st;
    FakeLightAct la(Sending { st, 3 });
    la.setProject(Stage::slashes(st.show), "Northline");
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    check(taken(s.transfer(openRequest(st))), "the open is taken");
    check(s.transfer(openRequest(st))["error"].toString() == "busy", "one at a time");
    check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "open done", "it is done when LightAct has the new project open (" + told(transferOf(s)) + ")");
    check(joined(sent(la)) == "project.save, timeline.create, layer.create, timeline.play", "saved once more to see that nothing changed, then a timeline of its own, the layer in it, played: each once (" + joined(sent(la)) + ")");
    for (const auto& q : la.requests()) {
        if (q["method"].toString() == "layer.create")
            check(static_cast<int>(q["params"]["timelineId"]) == 99 && juce::File(q["params"]["template"].toString()) == st.layer && static_cast<double>(q["params"]["end"]) > 0, "the layer goes into that timeline, from its file");
        if (q["method"].toString() == "timeline.play") check(static_cast<int>(q["params"]["id"]) == 99, "only that timeline is played");
    }
    check(eventually([&] { return s.snapshot()["project"]["name"].toString() == "Northline__curves_b"; }), "the link reads the new project on");
}

void opensAcrossALostConnection() {
    Stage st;
    Sending how { st, 0 };
    std::atomic<bool> dropped { false };
    FakeLightAct la([&how, &dropped](FakeLightAct::Conn& c, const var& q) {
        if (how.playing && ! dropped && q["method"].toString() == "project.getInfo") { dropped = true; c.close(); return true; }
        return how(c, q);
    });
    la.setProject(Stage::slashes(st.show), "Northline");
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.transfer(openRequest(st));
    check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "open done" && dropped, "LightAct hung up while it opened the project: the link comes back and sees it (" + told(transferOf(s)) + ")");
    check(joined(sent(la)) == "project.save, timeline.create, layer.create, timeline.play", "... and nothing was sent twice (" + joined(sent(la)) + ")");
}

void changedMeanwhile() {
    const auto run = [](std::function<String(int)> file, const char* wanted, const String& what, bool opens) {
        Stage st;
        Sending how { st };
        how.file = std::move(file);
        FakeLightAct la(how);
        la.setProject(Stage::slashes(st.show), "Northline");
        LightActApiService s(la.port, quick());
        s.start();
        eventually([&] { return connected(s); });
        const bool over = taken(s.transfer(openRequest(st))) && eventually([&] { return ended(s); });
        check(over && told(transferOf(s)) == wanted, what + " (" + told(transferOf(s)) + ")");
        check((la.count("timeline.create") == 1) == opens, opens ? "... it is opened" : "... nothing is made or opened in LightAct");
        check(st.folder.getNumberOfChildFiles(juce::File::findFiles) == 4, "... and the saves made to compare are gone (" + String(st.folder.getNumberOfChildFiles(juce::File::findFiles)) + " files)");
    };
    run([](int n) { return Stage::saved(n, "212.5"); }, "open done", "the save tells another time and nothing else: nothing was changed", true);
    run([](int n) { return Stage::saved(n, "99.0"); }, "open failed: changed", "something was changed in LightAct since the copy was saved: opening the new project would lose it", false);
    run([](int n) { return Stage::saved(n, String(n)); }, "open done", "a project that is different on every save, by itself: that says nothing about a change", true);
    run([](int) { return String(); }, "open failed: not-written", "LightAct wrote nothing to compare", false);
}

/** the same folder by another way (a junction here; a mapped drive is the same case): LightAct tells the path it was opened by */
void sameFileByAnotherPath() {
#if JUCE_WINDOWS
    Stage st;
    const auto other = st.folder.getSiblingFile(st.folder.getFileName() + "_link");
    juce::ChildProcess mk;
    if (! mk.start("cmd /c mklink /J \"" + other.getFullPathName() + "\" \"" + st.folder.getFullPathName() + "\"") || ! mk.waitForProcessToFinish(5000) || ! other.isDirectory()) { std::cout << "skipped: no junction could be made\n"; return; }
    FakeLightAct la;
    la.setProject(Stage::slashes(other.getChildFile("Northline.la")), "Northline");
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    const auto p = s.snapshot()["project"];
    check(p["path"].toString() == String(Stage::slashes(other.getChildFile("Northline.la"))) && juce::File(p["file"].toString()) == juce::File(st.show), "the path LightAct says, and the file it is (" + p["file"].toString() + ")");
    la.setProject("C:/Nowhere/Gone.la", "Gone");
    check(eventually([&] { return s.snapshot()["project"]["file"].toString() == "C:/Nowhere/Gone.la"; }), "a file that cannot be looked up is the path as it is told");
    s.stop();
    juce::ChildProcess rm;
    if (rm.start("cmd /c rmdir \"" + other.getFullPathName() + "\"")) rm.waitForProcessToFinish(5000);
#endif
}

void lightactClosesWhileItOpens() {
    Stage st;
    Sending how { st, -1 };
    auto la = std::make_unique<FakeLightAct>(how);
    la->setProject(Stage::slashes(st.show), "Northline");
    auto t = quick();
    t.goneMs = 200;
    LightActApiService s(la->port, t);
    s.start();
    eventually([&] { return connected(s); });
    s.transfer(openRequest(st));
    eventually([&] { return la->count("timeline.play") == 1; });
    la.reset();
    check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "open failed: lost", "LightAct closed while it opened the project: said soon, not after the longest load (" + told(transferOf(s)) + ")");
}

void openThatFails() {
    {
        Stage st;
        Sending how { st };
        how.refusesLayer = true;
        FakeLightAct la(how);
        la.setProject(Stage::slashes(st.show), "Northline");
        LightActApiService s(la.port, quick());
        s.start();
        eventually([&] { return connected(s); });
        s.transfer(openRequest(st));
        check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "open failed: refused" && transferOf(s)["detail"].toString() == "Template not found", "LightAct refused the layer: its words are told");
        check(joined(sent(la)) == "project.save, timeline.create, layer.create, timeline.delete", "... and the timeline made for it is gone again (" + joined(sent(la)) + ")");
    }
    {
        Stage st;
        FakeLightAct la(Sending { st, -1 });
        la.setProject(Stage::slashes(st.show), "Northline");
        auto t = quick();
        t.ignoredMs = 200;
        LightActApiService s(la.port, t);
        s.start();
        eventually([&] { return connected(s); });
        s.transfer(openRequest(st));
        check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "open failed: not-opened", "LightAct goes on with the old project: it did not open the new one (" + told(transferOf(s)) + ")");
        check(joined(sent(la)) == "project.save, timeline.create, layer.create, timeline.play, timeline.delete", "... and the timeline made for it is gone again (" + joined(sent(la)) + ")");
    }
    {
        Stage st;
        FakeLightAct la(Sending { st });
        la.setProject(Stage::slashes(st.show), "Northline");
        la.setTimelines(R"([{"id":2,"name":"Glass Harbor","duration":212.5,"state":"playing","time":4.0}])");
        LightActApiService s(la.port, quick());
        s.start();
        eventually([&] { return connected(s); });
        s.transfer(openRequest(st));
        check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "open failed: playing" && transferOf(s)["detail"].toString() == "Glass Harbor", "a timeline plays in LightAct: no project is opened over it (" + told(transferOf(s)) + ")");
        st.copy.deleteFile();
        s.transfer(saveRequest(st));
        check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "save failed: playing" && sent(la).empty(), "... nor its copy saved: nothing was sent");
    }
    {
        Stage st;
        FakeLightAct la(Sending { st });
        la.setProject(Stage::slashes(st.show), "Northline");
        LightActApiService s(la.port, quick());
        s.start();
        eventually([&] { return connected(s); });
        auto bad = openRequest(st);
        bad.getDynamicObject()->setProperty("to", st.folder.getChildFile("nowhere.la").getFullPathName());
        check(s.transfer(bad)["error"].toString() == "bad-request", "a project that is not there is not opened");
        bad = openRequest(st);
        bad.getDynamicObject()->setProperty("layer", st.folder.getChildFile("nowhere.lay").getFullPathName());
        check(s.transfer(bad)["error"].toString() == "bad-request" && s.transfer({})["error"].toString() == "bad-request" && sent(la).empty(), "nor through a layer that is not there, nor on an empty request");
    }
}

void transferOnStandby() {
    Stage st;
    FakeLightAct la(Sending { st });
    la.setProject(Stage::slashes(st.show), "Northline");
    LightActApiService s(la.port, quick());
    std::atomic<bool> standby { true };
    s.setHoldFlag(&standby);
    s.start();
    eventually([&] { return connected(s); });
    check(s.transfer(saveRequest(st))["error"].toString() == "standby" && s.transfer(openRequest(st))["error"].toString() == "standby", "a STANDBY computer saves and opens nothing in LightAct");
    sleepMs(100);
    check(sent(la).empty(), "... nothing went out");
}

void transferEndsWithTheLink() {
    Stage st;
    FakeLightAct la([](FakeLightAct::Conn&, const var& q) { return LightActApiService::transferMethods().contains(q["method"].toString()); });      // no answer
    la.setProject(Stage::slashes(st.show), "Northline");
    LightActApiService s(la.port, quick());
    s.start();
    eventually([&] { return connected(s); });
    s.transfer(saveRequest(st));
    eventually([&] { return la.count("project.save") == 1; });
    s.stop();
    check(eventually([&] { return ended(s); }) && told(transferOf(s)) == "save failed: lost", "the link switched off in the middle: the transfer ended (" + told(transferOf(s)) + ")");
    s.start();
    eventually([&] { return connected(s); });
    sleepMs(100);
    check(la.count("project.save") == 1, "... and it is not sent again");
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
    commandsInOrder();
    newestSeekOnly();
    positionRunsOn();
    positionStopsAtThePause();
    droppedCommands();
    lostCommand();
    commandNeverAnswered();
    notWhileDisconnected();
    otherProject();
    lightactRefuses();
    triggersASection();
    lateCue();
    watchedClock();
    watchEnds();
    standbySendsNothing();
    stopsWhatStandsOnPause();
    pressesGoFirst();
    changedWhileTheyGoOut();
    betweenTheTwoQuestions();
    aLongRow();
    theNextSongsTakesItsPlace();
    whatEndsTheStops();
    aStopThatIsRefused();
    badCommands();
    switchedOffWithCommandsWaiting();
    commandsNeverBlock();
    savesACopy();
    saveIsChecked();
    opensAProject();
    opensAcrossALostConnection();
    changedMeanwhile();
    sameFileByAnotherPath();
    lightactClosesWhileItOpens();
    openThatFails();
    transferOnStandby();
    transferEndsWithTheLink();
    std::cout << (failures == 0 ? "all passed" : std::to_string(failures) + " failed") << std::endl;
    return failures == 0 ? 0 : 1;
}
