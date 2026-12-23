// test_notch_bridge.cpp - the NOTCH BRIDGE: the live link's HTTP contract (pure and over a loopback socket), the
// transport run on from a push and stamped with the wall clock, the heartbeat; the helper jobs' rules - and, when a
// Python is around, a real inspect job on a tiny Notch project.

#include "NotchBridgeService.h"
#include "NotchLinkServer.h"

#include <cmath>
#include <iostream>
#include <string>

using strukture::notch::NotchBridgeService;
using strukture::notch::NotchLinkServer;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}
std::string text(const juce::MemoryBlock& b) { return std::string(static_cast<const char*>(b.getData()), b.getSize()); }
juce::var body(const juce::MemoryBlock& b) {
    const auto t = text(b);
    const auto at = t.find("\r\n\r\n");
    return juce::JSON::parse(juce::String(t.substr(at == std::string::npos ? 0 : at + 4)));
}
bool near(double a, double b, double eps = 1e-6) { return std::abs(a - b) < eps; }
juce::String get(const juce::String& path) { return "GET " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"; }
}

int main() {
    NotchLinkServer server;
    double mono = 100.0, wall = 1000.0;
    server.monoClock = [&mono] { return mono; };
    server.wallClock = [&wall] { return wall; };

    // 1. the lanes: nothing yet, then the body, then "unchanged" for the version the node already has
    {
        check(text(server.respond(get("/notch/lanes"))).rfind("HTTP/1.1 503", 0) == 0, "no lanes yet: 503 (the node keeps waiting)");
        const juce::String lanes = "{\"version\":\"v7\",\"song\":{\"name\":\"S\"},\"lanes\":[],\"bindings\":[]}";
        server.setLanes(lanes, "v7");
        const auto full = text(server.respond(get("/notch/lanes")));
        check(full.find(lanes.toStdString()) != std::string::npos, "the lanes body is served verbatim");
        const auto same = body(server.respond(get("/notch/lanes?v=v7")));
        check(static_cast<bool>(same["unchanged"]) && same["version"].toString() == "v7", "?v=<current version> answers {version, unchanged: true}");
        check(text(server.respond(get("/notch/lanes?v=v6"))).find("\"bindings\"") != std::string::npos, "an older version gets the whole body");
    }
    // 1b. over the wire, more than a socket takes in one go, to a reader that is slow to start: every byte arrives. A Mac's
    //     socket takes part of such a write and says how much; written once, the rest was lost [0.66.0]
    {
        NotchLinkServer wire;
        const auto big = "{\"lanes\":\"" + juce::String::repeatedString("0123456789", 300000) + "\"}";
        wire.setLanes(big, "big");
        juce::String error;
        int port = 0;
        for (int p = 47931; p < 47951 && port == 0; ++p) if (wire.start(p, error)) port = p;
        check(port != 0, "the link listens on a free port");
        juce::StreamingSocket client;
        const auto ask = get("/notch/lanes");
        check(client.connect("127.0.0.1", port, 2000) && client.write(ask.toRawUTF8(), static_cast<int>(ask.getNumBytesAsUTF8())) > 0, "a node asks for the lanes");
        juce::Thread::sleep(300);
        juce::MemoryBlock got;
        char chunk[65536];
        while (client.waitUntilReady(true, 2000) == 1) {
            const int n = client.read(chunk, sizeof(chunk), false);
            if (n <= 0) break;
            got.append(chunk, static_cast<size_t>(n));
        }
        check(text(got).find(big.toStdString()) != std::string::npos, "three megabytes of lanes arrive whole");
    }
    // 2. the live code
    {
        check(text(server.respond(get("/notch/link.js"))).rfind("HTTP/1.1 503", 0) == 0, "no code yet: 503");
        server.setCode("var STKLink = {};");
        const auto js = text(server.respond(get("/notch/link.js")));
        check(js.find("application/javascript") != std::string::npos && js.find("var STKLink = {};") != std::string::npos, "link.js is the pushed code");
    }
    // 3. the transport: run on from the push at its rate, stamped with the wall clock; paused holds; a loop wraps
    {
        auto tr = juce::JSON::parse("{\"positionSec\":10,\"playing\":true,\"rate\":1.5,\"durationSec\":200,\"song\":{\"id\":\"s1\",\"name\":\"Song\"}}");
        server.setTransport(tr);
        mono += 2.0; wall += 2.0;
        auto t = body(server.respond(get("/notch/transport")));
        check(static_cast<bool>(t["playing"]) && near(static_cast<double>(t["positionSec"]), 13.0), "playing: 10 s + 2 s x rate 1.5 = 13 s");
        check(near(static_cast<double>(t["wallSec"]), 1002.0), "wallSec = the wall clock the position is for (Date.now() / 1000 in Notch)");
        check(t["song"]["name"].toString() == "Song", "the song rides along");
        server.setTransport(juce::JSON::parse("{\"positionSec\":42,\"playing\":false,\"durationSec\":200}"));
        mono += 5.0;
        t = body(server.respond(get("/notch/transport")));
        check(! static_cast<bool>(t["playing"]) && near(static_cast<double>(t["positionSec"]), 42.0), "paused: the position holds");
        server.setTransport(juce::JSON::parse("{\"positionSec\":7,\"playing\":true,\"rate\":1,\"durationSec\":200,\"loopEnabled\":true,\"loopStartSec\":4,\"loopEndSec\":8}"));
        mono += 2.0;
        t = body(server.respond(get("/notch/transport")));
        check(near(static_cast<double>(t["positionSec"]), 5.0) && static_cast<bool>(t["loop"]["enabled"]), "a loop wraps: 7 s + 2 s in 4..8 = 5 s");
        server.setTransport(juce::JSON::parse("{\"positionSec\":199,\"playing\":true,\"rate\":1,\"durationSec\":200}"));
        mono += 5.0;
        check(near(static_cast<double>(body(server.respond(get("/notch/transport")))["positionSec"]), 200.0), "held at the song's end");
        check(static_cast<bool>(body(server.respond(get("/notch/transport")))["live"]), "TEST LIVE on by default");
        server.setLive(false);
        check(! static_cast<bool>(body(server.respond(get("/notch/transport")))["live"]) && ! server.isLive(), "TEST LIVE off: the transport says so (the port stays open)");
        server.setLive(true);
    }
    // 4. the heartbeat: query values as numbers and text, the missing list, connected for 3 s
    {
        const auto ok = body(server.respond(get("/notch/hello?c=My%20Comp&t=12.500&applied=3&missing=Orbit%20Camera|Light&v=v7&fps=29.8&err=-2.5&notch=1.0.2.24")));
        check(static_cast<bool>(ok["ok"]), "hello answers ok");
        auto s = server.status();
        const auto n = s["notch"];
        check(static_cast<bool>(n["connected"]), "a heartbeat now: connected");
        check(n["composition"].toString() == "My Comp" && static_cast<int>(n["applied"]) == 3, "composition (decoded) and lanes applied");
        check(n["missing"].size() == 2 && n["missing"][0].toString() == "Orbit Camera", "missing nodes split on |");
        check(near(static_cast<double>(n["fps"]), 29.8) && near(static_cast<double>(n["err"]), -2.5) && n["notch"].toString() == "1.0.2.24", "numbers as numbers, the Notch build as text");
        mono += 4.0;
        check(! static_cast<bool>(server.status()["notch"]["connected"]), "4 s without a heartbeat: not connected");
        server.respond(get("/notch/transport"));
        const auto paused = server.status()["notch"];
        check(static_cast<bool>(paused["connected"]) && static_cast<bool>(paused["paused"]), "Notch paused: no heartbeat, but its playhead reads count as connected (paused)");
        mono += 4.0;
        const auto st = body(server.respond(get("/notch/status")));
        check(st["lanesVersion"].toString() == "v7" && st["transport"].isObject(), "/notch/status: lanes version and the transport");
        check(static_cast<int>(st["served"]["lanes"]) == 4, "requests are counted per endpoint");
    }
    // 5. what is not the contract
    {
        check(text(server.respond(get("/nope"))).rfind("HTTP/1.1 404", 0) == 0, "unknown path is 404");
        check(text(server.respond("POST /notch/hello HTTP/1.1\r\n\r\n")).rfind("HTTP/1.1 405", 0) == 0, "POST is refused (it crashed NotchRenderNodeCLI)");
    }
    // 6. over a real loopback socket on a free port
    {
        NotchLinkServer live;
        juce::String error;
        check(live.start(0, error) && live.port() > 0, "starts on a free loopback port");
        live.setTransport(juce::JSON::parse("{\"positionSec\":1,\"playing\":false}"));
        const juce::URL url("http://127.0.0.1:" + juce::String(live.port()) + "/notch/transport");
        const auto t = juce::JSON::parse(url.readEntireTextStream(false));
        check(t.isObject() && near(static_cast<double>(t["positionSec"]), 1.0), "GET /notch/transport over the socket");
        const auto wallNow = static_cast<double>(juce::Time::currentTimeMillis()) / 1000.0;
        check(std::abs(static_cast<double>(t["wallSec"]) - wallNow) < 5.0, "wallSec is the real wall clock (seconds since 1970)");
        NotchLinkServer second;
        juce::String clash;
        check(! second.start(live.port(), clash) && clash.contains("in use") && clash.contains("strukture_notch.py"), "a port in use is refused, naming the usual culprit");
        // Notch polls ten times a second and every answer closes its connection: the port fills with TIME_WAIT. TEST LIVE
        // off and straight back on must still open it.
        const int port = live.port();
        for (int i = 0; i < 300; ++i) url.readEntireTextStream(false);
        live.stop();
        check(! live.isRunning(), "stops");
        juce::String again;
        check(live.start(port, again) && live.port() == port, "off and straight back on: the same port opens again");
        check(juce::JSON::parse(url.readEntireTextStream(false)).isObject(), "and answers");
        live.stop();
    }

    // 7. the helper jobs: commands, ids, arguments, progress lines
    {
        check(NotchBridgeService::isAllowedCommand("inspect") && NotchBridgeService::isAllowedCommand("render"), "inspect / render");
        check(! NotchBridgeService::isAllowedCommand("serve") && ! NotchBridgeService::isAllowedCommand("rm -rf"), "nothing else");
        check(NotchBridgeService::isSafeJobId("20261006T221500_ab12cd34") && ! NotchBridgeService::isSafeJobId("../x"), "job ids");
        check(! NotchBridgeService::isAllowedPythonCommand("cmd.exe") && NotchBridgeService::isAllowedPythonCommand("C:\\venv\\Scripts\\python.exe"), "only a Python");
        const auto args = NotchBridgeService::buildArguments("python", juce::File::getCurrentWorkingDirectory().getChildFile("notch_bridge.py"), "bake", juce::File::getCurrentWorkingDirectory());
        check(args.size() == 4 && args[2] == "bake", "python worker <command> <job folder>");
        const auto p = NotchBridgeService::lastProgress("{\"progress\":0.2,\"stage\":\"a\"}\n{\"progress\":0.6,\"stage\":\"rendering frame 3 of 5\",\"frame\":3,\"frames\":5}\n{\"progr");
        check(near(static_cast<double>(p["progress"]), 0.6) && static_cast<int>(p["frame"]) == 3, "the last complete progress line (a torn one ignored)");
        check(NotchBridgeService::deadlineFor("render") > NotchBridgeService::deadlineFor("bake"), "a render may run for hours");
    }
    // 8. a real inspect job, when this machine has the helper sources and a Python
    {
        const juce::File sources(STRUKTURE_NOTCH_HELPER_SOURCE_DIR);
        juce::ChildProcess probe;
#if JUCE_WINDOWS
        const juce::StringArray version { "python", "--version" };
#else
        const juce::StringArray version { "python3", "--version" };
#endif
        const bool havePython = probe.start(version) && probe.waitForProcessToFinish(10000) && probe.getExitCode() == 0;
        if (havePython && sources.getChildFile("notch_bridge.py").existsAsFile()) {
            NotchBridgeService service;
            service.workerOverride = sources.getChildFile("notch_bridge.py");
            const auto created = service.createJob();
            const juce::File dir(created["dir"].toString());
            // a one-composition project: Demolition.script inside a zip
            const auto project = dir.getChildFile("tiny.dfx");
            {
                const juce::String xml =
                    "<Demolition guid=\"X\" version=\"1\" build=\"1.0.2.024 : RFX\" timeBase=\"6000\">\n<Scene name=\"Main Scene\">\n"
                    "<Layer name=\"Comp\" guid=\"L1\">\n\t<Time>\n\t<Segment start=\"0\" end=\"180000\" startOffset=\"0\" anchors=\"0\" uid=\"0\" name=\"S1\"/>\n\t</Time>\n"
                    "<Effect classId=\"c2\" visible=\"1\" name=\"Orbit Camera\" guid=\"E2\" >\n\t<Time>\n\t<Segment start=\"0\" end=\"180000\" startOffset=\"0\" anchors=\"0\" uid=\"0\" name=\"S1\"/>\n\t</Time>\n"
                    "\t<PropertyManager>\n\t\t<GRP name=\"Attributes\" expand=\"1\">\n"
                    "\t\t\t<PRP name=\"Camera Distance\" propertyType=\"1\" numChannels=\"1\" locked=\"0\" groupVisible=\"0\" instance=\"0\" value=\"10.000000\">\n\t\t\t</PRP>\n"
                    "\t\t</GRP>\n\t</PropertyManager>\n</Effect>\n</Layer>\n</Scene>\n</Demolition>\n";
                juce::ZipFile::Builder zip;
                zip.addEntry(new juce::MemoryInputStream(xml.toRawUTF8(), xml.getNumBytesAsUTF8(), true), 9, "Demolition.script", juce::Time::getCurrentTime());
                juce::FileOutputStream out(project);
                check(out.openedOk() && zip.writeToStream(out, nullptr), "a tiny project written");
            }
            dir.getChildFile("job.json").replaceWithText(juce::JSON::toString(juce::JSON::parse("{\"project\":" + juce::JSON::toString(project.getFullPathName()) + "}")));
            const auto started = service.start(created["jobId"].toString(), "inspect", "");
            check(static_cast<bool>(started["ok"]), "the inspect job starts");
            juce::var st;
            for (int i = 0; i < 300; ++i) {
                st = service.getStatus(created["jobId"].toString());
                if (st["state"].toString() != "running") break;
                juce::Thread::sleep(100);
            }
            check(st["state"].toString() == "done", "the inspect job finishes");
            const auto result = juce::JSON::parse(juce::File(st["resultPath"].toString()).loadFileAsString());
            check(static_cast<bool>(result["ok"]) && result["composition"].toString() == "Comp", "inspect reads the composition");
            const auto node = result["compositions"][0]["nodeList"][0];
            check(node["node"].toString() == "Orbit Camera" && node["properties"][0]["name"].toString() == "Camera Distance", "its nodes and properties");
        } else {
            std::cout << "(no Python or helper sources: the real inspect job was skipped)\n";
        }
    }

    if (failures == 0) std::cout << "notch bridge: all checks passed\n";
    return failures == 0 ? 0 : 1;
}
