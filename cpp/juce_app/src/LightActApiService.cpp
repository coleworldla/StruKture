#include "LightActApiService.h"

#include "net/FnThread.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <deque>
#include <filesystem>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace strukture {
namespace {
using juce::int64;
using juce::String;
using juce::var;

constexpr const char* kHost = "127.0.0.1";
constexpr size_t kMaxAnswerBytes = 8u << 20;
constexpr int kMaxDepth = 32;
constexpr int kSliceMs = 50;                          // how soon a stop() is noticed while an answer is waited for
constexpr size_t kMaxWaiting = 64;                    // command groups behind a LightAct that does not answer
constexpr size_t kMaxSteps = 4;
constexpr size_t kFaultsKept = 20;
constexpr size_t kStoppedKept = 200;

double nowMs() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
double number(const var& v, double fallback) {
    if (! (v.isDouble() || v.isInt() || v.isInt64())) return fallback;
    const double d = static_cast<double>(v);
    return std::isfinite(d) ? d : fallback;
}

struct Timeline {
    int64 id = 0;
    String name;
    double duration = 0;
    bool operator==(const Timeline& o) const { return id == o.id && name == o.name && duration == o.duration; }
};
struct Section {
    int64 id = 0, timelineId = 0;
    String name;
    double start = 0, end = 0;
    int cueX = -1, cueY = -1, cueZ = -1;
    bool operator==(const Section& o) const {
        return id == o.id && timelineId == o.timelineId && name == o.name && start == o.start && end == o.end
            && cueX == o.cueX && cueY == o.cueY && cueZ == o.cueZ;
    }
};
/** Where one timeline stands, as LightAct said last. */
struct Position {
    int64 id = 0;
    String state;
    double time = 0;
};
/** What LightAct has open. */
struct Show {
    bool open = false;
    String path, name;
    String file;                                      // the file at `path`, whichever way LightAct came to it
    std::vector<Timeline> timelines;
    std::vector<Section> sections;
    bool operator==(const Show& o) const {
        return open == o.open && path == o.path && name == o.name && timelines == o.timelines && sections == o.sections;
    }
};

/** One command to LightAct. */
struct Step {
    String what;                                      // play, pause, stop, seek - of a timeline; trigger - of a section
    int64 id = 0;
    double time = -1;                                 // a seek's position in seconds
    double rate = 0;                                  // ... which runs on at this speed until it is sent
    bool seeks() const { return what == "seek"; }
    bool triggers() const { return what == "trigger"; }
};
/** What one press means, sent in order: "stop, then back to 0". */
struct Group {
    String project;                                   // whose ids these are
    std::vector<Step> steps;
    double at = 0;
    int64 turn = 0;                                   // drop() ends every group of the turns before it
    /** the step a fault is told as: a play whose seek went wrong is a play that did not happen */
    const Step& told(const Step& wrong) const { return steps.back().what == "play" ? steps.back() : wrong; }
    const Step& told() const { return told(steps.front()); }
};
/** SEND TO OPEN LIGHTACT: a copy saved, or another project opened. */
struct Transfer {
    int64 n = 0;                                      // 0: there was none
    String what, project, to, layer, saved;
    String state, why, detail;
    int64 timeline = 0;                               // the one made to open the project, in the project that was open
    double playedAt = 0;                              // it was played: LightAct may be opening the project, whatever the connection does
    bool ended() const { return state == "done" || state == "failed"; }
};
struct Fault {
    int64 n = 0;
    Step step;
    String why, detail;
};
/** stopPaused(): the timelines that may still get their stop. */
struct Quieting {
    int64 n = 0;                                      // which call
    String project;                                   // whose ids these are; empty: there is nothing to do
    std::vector<int64> ids;                           // the ones it was given; once `looked`, the ones of them that stood on Pause
    bool looked = false;
    void end() { project.clear(); ids.clear(); }
    void spare(int64 id) { ids.erase(std::remove(ids.begin(), ids.end(), id), ids.end()); }
};
/** One it stopped. */
struct Stopped {
    int64 n = 0, id = 0;
    double at = 0;
};

/** the steps as the page gives them; empty when one of them is no play, pause, stop or seek of a timeline and no trigger of a section */
std::vector<Step> stepsOf(const var& list) {
    std::vector<Step> out;
    const auto* items = list.getArray();
    if (items == nullptr || items->isEmpty() || static_cast<size_t>(items->size()) > kMaxSteps) return {};
    for (const auto& v : *items) {
        Step s;
        s.what = v["do"].toString();
        s.id = static_cast<int64>(number(v["id"], 0));
        s.time = number(v["time"], -1);
        s.rate = std::max(0.0, number(v["rate"], 0));
        const bool known = s.what == "play" || s.what == "pause" || s.what == "stop" || s.seeks() || s.triggers();
        if (! known || s.id <= 0 || (s.seeks() && s.time < 0)) return {};
        out.push_back(std::move(s));
    }
    return out;
}

bool sameFile(const String& a, const String& b) {
    return juce::File::isAbsolutePath(a) && juce::File::isAbsolutePath(b) && juce::File(a) == juce::File(b);
}
/** `path` without the junctions, links and mapped drives in it: the one name the page knows the same file by. As it is when it cannot be looked up. */
String realFile(const String& path) {
    if (! juce::File::isAbsolutePath(path)) return path;
    std::error_code error;
    const auto real = std::filesystem::canonical(std::filesystem::path(path.toWideCharPointer()), error);
    return error ? path : String(real.wstring().c_str());
}

/** a project LightAct saved, without the time it says it was saved at: the only thing that differs between two saves of an unchanged one */
std::string withoutTime(const juce::File& saved) {
    juce::MemoryBlock data;
    if (! saved.loadFileAsData(data) || data.isEmpty()) return {};
    std::string text(static_cast<const char*>(data.getData()), data.getSize());
    const std::string key = "\"Timestamp\"";
    for (size_t at = text.find(key); at != std::string::npos; at = text.find(key, at + key.size())) {
        const auto from = text.find('"', at + key.size());
        const auto to = from == std::string::npos ? from : text.find('"', from + 1);
        if (to != std::string::npos) text.erase(from + 1, to - from - 1);
    }
    return text;
}

String quoted(const String& text) { std::string out; net::appendJson(out, var(text)); return String::fromUTF8(out.data(), static_cast<int>(out.size())); }

/** the transfer as the page asks for it; `what` is empty when it is none that may be done */
Transfer transferOf(const var& request) {
    Transfer x;
    x.project = request["project"].toString();
    x.to = request["to"].toString();
    x.layer = request["layer"].toString();
    x.saved = request["saved"].toString();
    if (! juce::File::isAbsolutePath(x.project) || ! juce::File::isAbsolutePath(x.to)) return {};
    const juce::File project(x.project), to(x.to);
    if (! to.hasFileExtension("la") || to == project) return {};
    const auto what = request["do"].toString();
    const bool save = what == "save" && to.getParentDirectory() == project.getParentDirectory() && ! to.exists();
    const bool open = what == "open" && to.existsAsFile() && juce::File::isAbsolutePath(x.layer) && juce::File(x.layer).existsAsFile()
        && juce::File::isAbsolutePath(x.saved) && juce::File(x.saved).existsAsFile() && juce::File(x.saved).getParentDirectory() == project.getParentDirectory();
    if (save || open) x.what = what;
    return x;
}

std::vector<Timeline> timelinesOf(const var& list) {
    std::vector<Timeline> out;
    if (const auto* items = list.getArray())
        for (const auto& v : *items) {
            Timeline t;
            t.id = static_cast<int64>(number(v["id"], 0));
            t.name = v["name"].toString();
            t.duration = number(v["duration"], 0);
            if (t.id != 0) out.push_back(std::move(t));
        }
    return out;
}
std::vector<Position> positionsOf(const var& list) {
    std::vector<Position> out;
    if (const auto* items = list.getArray())
        for (const auto& v : *items) {
            const auto id = static_cast<int64>(number(v["id"], 0));
            if (id != 0) out.push_back({ id, v["state"].toString(), number(v["time"], 0) });
        }
    return out;
}
bool paused(const std::vector<Position>& stand, int64 id) {
    return std::any_of(stand.begin(), stand.end(), [id](const Position& p) { return p.id == id && p.state == "paused"; });
}
std::vector<Section> sectionsOf(const var& list) {
    std::vector<Section> out;
    if (const auto* items = list.getArray())
        for (const auto& v : *items) {
            Section s;
            s.id = static_cast<int64>(number(v["id"], 0));
            s.timelineId = static_cast<int64>(number(v["timelineId"], 0));
            s.name = v["name"].toString();
            s.start = number(v["start"], 0);
            s.end = number(v["end"], 0);
            s.cueX = static_cast<int>(number(v["dmxCueX"], -1));
            s.cueY = static_cast<int>(number(v["dmxCueY"], -1));
            s.cueZ = static_cast<int>(number(v["dmxCueZ"], -1));
            if (s.id != 0) out.push_back(std::move(s));
        }
    return out;
}
} // namespace

const juce::StringArray& LightActApiService::readMethods() {
    static const juce::StringArray methods { "system.hello", "system.describe", "project.getInfo", "timeline.list", "section.list" };
    return methods;
}
const juce::StringArray& LightActApiService::controlMethods() {
    static const juce::StringArray methods { "timeline.play", "timeline.pause", "timeline.stop", "timeline.seek", "section.trigger" };
    return methods;
}

const juce::StringArray& LightActApiService::transferMethods() {
    static const juce::StringArray methods { "project.save", "timeline.create", "layer.create", "timeline.play", "timeline.delete" };
    return methods;
}

struct LightActApiService::Impl {
    Impl(int p, Timing timing) : port(p), t(timing) {}
    ~Impl() { shutdown(); }

    const int port;
    const Timing t;

    // ---- shared, under m ----
    mutable std::mutex m;
    std::unique_ptr<net::FnThread> worker;
    bool closing = false;
    String state = "off", reason, detail, version;
    bool stalled = false;
    Show show;
    int64 revision = 0;
    /** where the timelines stood at `positionsAt`; not a part of the show, whose lists are only told when they change */
    std::vector<Position> positions;
    double positionsAt = 0;
    /** somebody looked at them last (0: nobody yet) */
    double lookedAt = 0;
    /** commands on their way, in order; none is ever kept across a connection */
    std::deque<Group> waiting;
    std::deque<Fault> faults;
    int64 lastFault = 0;
    Quieting quieting;
    std::deque<Stopped> stoppedNow;
    int64 lastStopped = 0;
    Transfer handover;
    int64 turn = 0;
    // read by the worker between its waits
    std::atomic<bool> wanted { false }, tryNow { false };
    /** the worker's own: LightAct's API answered on this port before, so what hangs up there now is LightAct closing */
    bool metBefore = false;
    /** the OutputGate's roles flag: up on a STANDBY computer */
    std::atomic<const std::atomic<bool>*> holdFlag { nullptr };
    bool held() const {
        const auto* flag = holdFlag.load(std::memory_order_relaxed);
        return flag != nullptr && flag->load(std::memory_order_relaxed);
    }

    void faultLocked(const Step& step, const char* why, const String& what = {}) {
        faults.push_back({ ++lastFault, step, why, what });
        if (faults.size() > kFaultsKept) faults.pop_front();
    }
    void fault(const Step& step, const char* why, const String& what = {}) {
        std::lock_guard<std::mutex> g(m);
        faultLocked(step, why, what);
    }

    void clearLocked() {
        stalled = false;
        waiting.clear();
        quieting.end();
        version.clear();
        positions.clear();
        if (! (show == Show {})) { show = {}; ++revision; }
    }

    void start() {
        std::lock_guard<std::mutex> g(m);
        if (closing) return;
        if (state == "off") { state = "connecting"; reason.clear(); detail.clear(); }
        if (state != "connected") tryNow = true;       // also after a stop() the worker, waiting out its delay, did not see
        wanted = true;
        if (worker == nullptr) {
            worker = std::make_unique<net::FnThread>("LightAct API", [this](net::FnThread& th) { run(th); });
            worker->startThread();
        } else {
            worker->notify();
        }
    }
    void stop() {
        std::lock_guard<std::mutex> g(m);
        wanted = false;
        tryNow = false;
        state = "off";
        reason.clear();
        detail.clear();
        clearLocked();
        endLocked("failed", "lost");
        if (worker != nullptr) worker->notify();
    }
    void shutdown() {
        net::FnThread* th = nullptr;
        {
            std::lock_guard<std::mutex> g(m);
            closing = true;
            wanted = false;
            th = worker.get();                         // nobody replaces it: start() does nothing from here on
        }
        if (th != nullptr) th->stopThread(-1);         // it holds no lock while it waits, and looks every kSliceMs
    }

    void drop() {
        std::lock_guard<std::mutex> g(m);
        ++turn;
        for (const auto& group : waiting) faultLocked(group.told(), "dropped");
        waiting.clear();
        quieting.end();
    }
    bool dropped(const Group& group) const { std::lock_guard<std::mutex> g(m); return group.turn != turn; }
    /** the time a position that runs on has reached: now, or when the next command for that timeline came */
    double reached(int64 id) const {
        std::lock_guard<std::mutex> g(m);
        for (const auto& group : waiting)
            if (! group.steps.front().triggers() && group.steps.front().id == id) return group.at;
        return nowMs();
    }

    var command(const String& project, const var& list) {
        auto* o = new juce::DynamicObject();
        const var out(o);
        const auto refuse = [&](const char* error) { o->setProperty("ok", false); o->setProperty("error", error); return out; };
        Group group { project, stepsOf(list), nowMs() };
        if (project.isEmpty() || group.steps.empty()) return refuse("bad-command");
        // OUTPUT-GATE: G5 - a STANDBY computer takes no command for LightAct
        if (held()) { o->setProperty("held", "standby"); return refuse("standby"); }
        std::lock_guard<std::mutex> g(m);
        if (closing || state != "connected") return refuse("not-connected");
        // a scrub: the seek still waiting right before a newer one for the same timeline is not needed any more
        const auto& first = group.steps.front();
        if (first.seeks() && ! waiting.empty()) {
            const auto& last = waiting.back();
            if (last.steps.size() == 1 && last.steps[0].seeks() && last.steps[0].id == first.id && last.project == project) waiting.pop_back();
        }
        if (waiting.size() >= kMaxWaiting) return refuse("busy");
        group.turn = turn;
        waiting.push_back(std::move(group));
        worker->notify();
        o->setProperty("ok", true);
        return out;
    }

    var stopPaused(const String& project, const var& list) {
        auto* o = new juce::DynamicObject();
        const var out(o);
        const auto refuse = [&](const char* error) { o->setProperty("ok", false); o->setProperty("error", error); return out; };
        std::vector<int64> ids;
        if (const auto* items = list.getArray())
            for (const auto& v : *items) ids.push_back(static_cast<int64>(number(v, 0)));
        if (project.isEmpty() || ids.empty() || std::any_of(ids.begin(), ids.end(), [](int64 id) { return id <= 0; })) return refuse("bad-command");
        // OUTPUT-GATE: G5 - a STANDBY computer stops nothing in LightAct
        if (held()) { o->setProperty("held", "standby"); return refuse("standby"); }
        std::lock_guard<std::mutex> g(m);
        if (closing || state != "connected") return refuse("not-connected");
        quieting = { quieting.n + 1, project, std::move(ids), false };
        worker->notify();
        o->setProperty("ok", true);
        return out;
    }

    void endLocked(const char* how, const char* why = "", const String& what = {}) {
        if (handover.n == 0 || handover.ended()) return;
        handover.state = how;
        handover.why = why;
        handover.detail = what;
    }
    void end(const char* how, const char* why = "", const String& what = {}) { std::lock_guard<std::mutex> g(m); endLocked(how, why, what); }
    Transfer handoverNow() const { std::lock_guard<std::mutex> g(m); return handover; }

    var transfer(const var& request) {
        auto* o = new juce::DynamicObject();
        const var out(o);
        const auto refuse = [&](const char* error) { o->setProperty("ok", false); o->setProperty("error", error); return out; };
        auto next = transferOf(request);
        // OUTPUT-GATE: G5 - a STANDBY computer changes nothing in LightAct
        if (held()) { o->setProperty("held", "standby"); return refuse("standby"); }
        std::lock_guard<std::mutex> g(m);
        if (closing || state != "connected") return refuse("not-connected");
        if (handover.n != 0 && ! handover.ended()) return refuse("busy");
        if (next.what.isEmpty()) return refuse("bad-request");
        next.n = handover.n + 1;
        next.state = "waiting";
        handover = std::move(next);
        worker->notify();
        o->setProperty("ok", true);
        o->setProperty("n", handover.n);
        return out;
    }

    bool watched() const { std::lock_guard<std::mutex> g(m); return lookedAt > 0 && nowMs() - lookedAt < t.watchMs; }
    void notePositions(const var& list) {
        auto now = positionsOf(list);
        std::lock_guard<std::mutex> g(m);
        positions = std::move(now);
        positionsAt = nowMs();
    }

    var snapshot(int64 known, bool watch) {
        std::lock_guard<std::mutex> g(m);
        auto* o = new juce::DynamicObject();
        const var out(o);
        if (watch) {
            const double before = std::exchange(lookedAt, nowMs());
            if ((before <= 0 || lookedAt - before >= t.watchMs) && worker != nullptr) worker->notify();      // the first look: it asks now
            if (state == "connected" && ! positions.empty()) {
                auto* c = new juce::DynamicObject();
                o->setProperty("clock", var(c));
                c->setProperty("age", lookedAt - positionsAt);
                juce::Array<var> list;
                list.ensureStorageAllocated(static_cast<int>(positions.size()));
                for (const auto& x : positions) {
                    auto* v = new juce::DynamicObject();
                    list.add(var(v));
                    v->setProperty("id", x.id);
                    v->setProperty("state", x.state);
                    v->setProperty("time", x.time);
                }
                c->setProperty("timelines", list);
            }
        }
        o->setProperty("state", state);
        o->setProperty("reason", reason);
        o->setProperty("detail", detail);
        o->setProperty("stalled", stalled);
        o->setProperty("version", version);
        o->setProperty("revision", revision);
        var project;
        if (show.open) {
            auto* p = new juce::DynamicObject();
            project = var(p);
            p->setProperty("path", show.path);
            p->setProperty("file", show.file);
            p->setProperty("name", show.name);
        }
        o->setProperty("project", project);
        juce::Array<var> wrong;
        for (const auto& x : faults) {
            auto* v = new juce::DynamicObject();
            wrong.add(var(v));
            v->setProperty("n", x.n);
            v->setProperty("do", x.step.what);
            v->setProperty("id", x.step.id);
            v->setProperty("why", x.why);
            v->setProperty("detail", x.detail);
        }
        o->setProperty("faults", wrong);
        juce::Array<var> stopped;
        for (const auto& x : stoppedNow) {
            if (nowMs() - x.at > t.toldMs) continue;
            auto* v = new juce::DynamicObject();
            stopped.add(var(v));
            v->setProperty("n", x.n);
            v->setProperty("id", x.id);
        }
        if (! stopped.isEmpty()) o->setProperty("stopped", stopped);
        if (handover.n != 0) {
            auto* v = new juce::DynamicObject();
            o->setProperty("transfer", var(v));
            v->setProperty("n", handover.n);
            v->setProperty("do", handover.what);
            v->setProperty("state", handover.state);
            v->setProperty("why", handover.why);
            v->setProperty("detail", handover.detail);
        }
        if (known == revision) return out;
        juce::Array<var> timelines, sections;
        timelines.ensureStorageAllocated(static_cast<int>(show.timelines.size()));
        for (const auto& x : show.timelines) {
            auto* v = new juce::DynamicObject();
            timelines.add(var(v));
            v->setProperty("id", x.id);
            v->setProperty("name", x.name);
            v->setProperty("duration", x.duration);
        }
        sections.ensureStorageAllocated(static_cast<int>(show.sections.size()));
        for (const auto& x : show.sections) {
            auto* v = new juce::DynamicObject();
            sections.add(var(v));
            v->setProperty("id", x.id);
            v->setProperty("timelineId", x.timelineId);
            v->setProperty("name", x.name);
            v->setProperty("start", x.start);
            v->setProperty("end", x.end);
            v->setProperty("cueX", x.cueX);
            v->setProperty("cueY", x.cueY);
            v->setProperty("cueZ", x.cueZ);
        }
        o->setProperty("timelines", timelines);
        o->setProperty("sections", sections);
        return out;
    }

    // ---- the worker ----
    struct Link {
        juce::StreamingSocket socket;
        int fd = -1;
        net::LineSplitter splitter { kMaxAnswerBytes, kMaxDepth };
        int64 lastId = 0;
        /** a JSON-RPC message came over it: what answers is the API */
        bool heard = false;
        /** why it is over ("" while it is not, and when stop() ended it) */
        String why, detail;
        Show show;                                     // what this connection read last
        double sectionsAt = 0;
        /** a command found another project open: what LightAct has open is read now, not at the next poll */
        bool readNow = false;
    };
    enum class Got { answer, error, over };

    static bool cancelled(const Impl& self, const net::FnThread& th) { return ! self.wanted.load() || th.threadShouldExit(); }

    Got over(Link& link, const char* why, const String& what = {}) const { link.why = why; link.detail = what; return Got::over; }
    /** bytes that are no JSON-RPC message: something else listens there - or LightAct, heard before, sent what cannot be read */
    Got unreadable(Link& link, const String& method) const { return link.heard ? over(link, "bad-answer", method) : over(link, "not-api"); }

    /** the connection closed before anything was answered */
    Got hungUp(Link& link) const { return over(link, link.heard || metBefore ? "lost" : "not-api"); }

    void setStalled(bool on) {
        std::lock_guard<std::mutex> g(m);
        if (wanted) stalled = on && state == "connected";
    }

    /** A question that only reads. The commands that wait go first: none waits behind more than the question that is open. */
    Got ask(net::FnThread& th, Link& link, const String& method, const String& params, var& result, String& message) {
        if (! readMethods().contains(method)) { jassertfalse; message = "not a read method"; return Got::error; }
        if (! sendCommands(th, link)) return Got::over;
        return exchange(th, link, method, params, result, message);
    }

    /**
     * The commands that wait, each sent once. The open project is asked right before each group: while LightAct opens
     * another one it answers nothing, and then with the new project's path. False: the connection is over.
     */
    bool sendCommands(net::FnThread& th, Link& link) {
        for (;;) {
            Group group;
            {
                std::lock_guard<std::mutex> g(m);
                if (waiting.empty()) return true;
                group = std::move(waiting.front());
                waiting.pop_front();
            }
            if (held()) { fault(group.told(), "standby"); continue; }
            var result;
            String message;
            const auto open = exchange(th, link, "project.getInfo", {}, result, message);
            if (open == Got::over) { if (link.why.isNotEmpty()) fault(group.told(), "unsent", link.why); return false; }
            if (open == Got::error || result["path"].toString() != group.project) {
                fault(group.told(), "project", open == Got::error ? String() : result["path"].toString());
                link.readNow = true;
                continue;
            }
            for (const auto& step : group.steps) {
                const String method = step.triggers() ? String("section.trigger") : "timeline." + step.what;
                jassert(controlMethods().contains(method));
                String params = "{\"id\":" + String(step.id);
                if (step.triggers()) params << ",\"play\":true";
                if (step.seeks()) params << ",\"time\":" << String(step.time + step.rate * (reached(step.id) - group.at) / 1000.0, 4);
                // OUTPUT-GATE: G5 - the last look before the bytes leave: this computer may have gone to STANDBY since
                if (held()) { fault(group.told(step), "standby"); break; }
                if (dropped(group)) { fault(group.told(step), "dropped"); break; }
                if (step.triggers() && nowMs() - group.at > t.cueMs) { fault(step, "late"); break; }
                const auto got = exchange(th, link, method, params + "}", result, message);
                if (got == Got::over) { if (link.why.isNotEmpty()) fault(group.told(step), "unanswered", link.why); return false; }
                if (got == Got::error) { fault(group.told(step), "refused", message); break; }
                nowPlays(link, step);
            }
        }
    }
    /** what a command has started is no more to be stopped, though LightAct may say for a frame that it stands on Pause */
    void nowPlays(const Link& link, const Step& step) {
        std::lock_guard<std::mutex> g(m);
        if (step.what == "play") quieting.spare(step.id);
        if (step.triggers()) for (const auto& s : link.show.sections) if (s.id == step.id) quieting.spare(s.timelineId);
    }

    bool commandsWait() const { std::lock_guard<std::mutex> g(m); return ! waiting.empty(); }
    /**
     * stopPaused(): one look at where the timelines stand, then a stop for each that is on Pause, one by one. A command that
     * waits goes first, after the one question that is open. False: the connection is over.
     */
    bool quiet(net::FnThread& th, Link& link) {
        for (;;) {
            int64 n = 0;
            String project;
            {
                std::lock_guard<std::mutex> g(m);
                if (held()) quieting.end();                        // OUTPUT-GATE: G5
                if (quieting.project.isEmpty() || ! waiting.empty()) return true;
                n = quieting.n;
                project = quieting.project;
            }
            var list, result;
            String message;
            auto got = exchange(th, link, "timeline.list", {}, list, message);
            const double asked = nowMs();
            if (got == Got::answer && commandsWait()) return true;
            // the project after the list: it was that one's, whatever LightAct opens meanwhile
            if (got == Got::answer) got = exchange(th, link, "project.getInfo", {}, result, message);
            if (got == Got::answer && result["path"].toString() != project) { link.readNow = true; got = Got::error; }
            if (got == Got::over) return false;
            if (got == Got::error) { std::lock_guard<std::mutex> g(m); if (quieting.n == n) quieting.end(); continue; }
            notePositions(list);
            const auto stand = positionsOf(list);
            {
                std::lock_guard<std::mutex> g(m);
                auto& ids = quieting.ids;
                if (quieting.n == n && ! std::exchange(quieting.looked, true))
                    ids.erase(std::remove_if(ids.begin(), ids.end(), [&](int64 id) { return ! paused(stand, id); }), ids.end());
            }
            do {
                const int64 id = nextToStop(n, stand);
                if (id == 0) break;
                const Step stop { "stop", id };
                got = exchange(th, link, "timeline.stop", "{\"id\":" + String(id) + "}", result, message);
                if (got == Got::over) { if (link.why.isNotEmpty()) fault(stop, "unanswered", link.why); return false; }
                if (got == Got::error) { fault(stop, "refused", message); continue; }
                std::lock_guard<std::mutex> g(m);
                stoppedNow.push_back({ ++lastStopped, id, nowMs() });
                if (stoppedNow.size() > kStoppedKept) stoppedNow.pop_front();
            } while (nowMs() - asked < t.standMs);
        }
    }
    /** the next of call `n` that is still on Pause by `stand`; 0: none, or something goes before it */
    int64 nextToStop(int64 n, const std::vector<Position>& stand) {
        std::lock_guard<std::mutex> g(m);
        if (quieting.n != n || ! waiting.empty() || held()) return 0;
        while (! quieting.ids.empty()) {
            const int64 id = quieting.ids.front();
            quieting.ids.erase(quieting.ids.begin());
            if (paused(stand, id)) return id;
        }
        quieting.end();
        return 0;
    }

    /** One step of a transfer, once. False: it is over, and told why. */
    bool step(net::FnThread& th, Link& link, const String& method, const String& params, var& result) {
        jassert(transferMethods().contains(method));
        // OUTPUT-GATE: G5 - the last look before the bytes leave: this computer may have gone to STANDBY since
        if (held()) { end("failed", "standby"); return false; }
        String message;
        const auto got = exchange(th, link, method, params, result, message);
        if (got == Got::error) end("failed", "refused", message);
        if (got == Got::over) end("failed", "lost", link.why);
        return got == Got::answer;
    }

    /** The transfer that waits, or the project LightAct is still opening. False: the connection is over. */
    bool handOver(net::FnThread& th, Link& link) {
        Transfer x;
        {
            std::lock_guard<std::mutex> g(m);
            if (handover.n == 0 || handover.ended()) return true;
            handover.state = "running";
            x = handover;
        }
        const auto alive = [&] { return link.why.isEmpty() && ! cancelled(*this, th); };
        if (x.playedAt <= 0) {
            var result;
            String message;
            const auto open = exchange(th, link, "project.getInfo", {}, result, message);
            if (open == Got::over) { end("failed", "lost", link.why); return false; }
            if (open == Got::error || ! sameFile(result["path"].toString(), x.project)) {
                end("failed", "project", open == Got::error ? String() : result["path"].toString());
                link.readNow = true;
                return true;
            }
            const auto list = exchange(th, link, "timeline.list", {}, result, message);
            if (list == Got::over) { end("failed", "lost", link.why); return false; }
            if (list == Got::error) { end("failed", "refused", message); return true; }
            const auto names = timelinesOf(result);
            for (const auto& p : positionsOf(result))
                if (p.state == "playing") {
                    const auto it = std::find_if(names.begin(), names.end(), [&](const Timeline& y) { return y.id == p.id; });
                    end("failed", "playing", it == names.end() ? String() : it->name);
                    return true;
                }
            if (x.what == "save") {
                if (! step(th, link, "project.save", "{\"path\":" + quoted(x.to) + "}", result)) return alive();
                const bool written = juce::File(x.to).getSize() > 0;
                end(written ? "done" : "failed", written ? "" : "not-written");
                return true;
            }
            if (! unchanged(th, link, x) || ! beginOpen(th, link, x)) return alive();
        }
        return watchOpen(th, link, x);
    }

    /**
     * Opening a project drops what was not saved in the one that is open, without a question. So LightAct saves once more
     * and that is compared with the copy the export was made on: something the user changed since would be lost. A project
     * that is different on every save (a value that moves by itself) cannot be compared, and is opened.
     * False: it ended here, and the reason is told.
     */
    bool unchanged(net::FnThread& th, Link& link, const Transfer& x) {
        const juce::File first(x.saved);
        std::string now[2];
        for (auto& text : now) {
            const auto file = first.getSiblingFile(first.getFileNameWithoutExtension() + "_check.la").getNonexistentSibling(false);
            var result;
            const bool saved = step(th, link, "project.save", "{\"path\":" + quoted(file.getFullPathName()) + "}", result);
            if (saved) text = withoutTime(file);
            file.deleteFile();
            if (! saved) return false;
            if (text.empty()) { end("failed", "not-written"); return false; }
            if (&text == now && text == withoutTime(first)) return true;
        }
        if (now[0] != now[1]) return true;
        end("failed", "changed");
        return false;
    }

    /** A timeline with the layer that opens the project, played. False: it did not come to that, and the reason is told. */
    bool beginOpen(net::FnThread& th, Link& link, Transfer& x) {
        var result;
        String message;
        if (! step(th, link, "timeline.create", R"({"name":"StruKture opens the export"})", result)) return false;
        x.timeline = static_cast<int64>(number(result["id"], 0));
        if (x.timeline <= 0) { end("failed", "refused", "timeline.create"); return false; }
        const auto id = String(x.timeline);
        if (! step(th, link, "layer.create", "{\"start\":0,\"end\":60,\"timelineId\":" + id + ",\"template\":" + quoted(x.layer) + "}", result)) {
            if (link.why.isEmpty()) removeTimeline(th, link, x);
            return false;
        }
        if (held()) { end("failed", "standby"); return false; }
        {
            // before it goes out: LightAct may open the project and close the connection without an answer to this one
            std::lock_guard<std::mutex> g(m);
            if (handover.n != x.n || handover.ended()) return false;
            handover.timeline = x.timeline;
            handover.playedAt = x.playedAt = nowMs();
        }
        jassert(transferMethods().contains("timeline.play"));
        const auto played = exchange(th, link, "timeline.play", "{\"id\":" + id + "}", result, message);
        if (played == Got::error) { end("failed", "refused", message); removeTimeline(th, link, x); return false; }
        return played == Got::answer;
    }

    /** the timeline made for this goes again; its id is the old project's, so only while that one is open */
    void removeTimeline(net::FnThread& th, Link& link, const Transfer& x) {
        var result;
        String message;
        if (held()) return;
        if (exchange(th, link, "project.getInfo", {}, result, message) != Got::answer || ! sameFile(result["path"].toString(), x.project)) return;
        jassert(transferMethods().contains("timeline.delete"));
        exchange(th, link, "timeline.delete", "{\"id\":" + String(x.timeline) + "}", result, message);
    }

    /** until LightAct has the new project open with its timelines. False: the connection is over (the next one goes on here). */
    bool watchOpen(net::FnThread& th, Link& link, const Transfer& x) {
        while (! cancelled(*this, th)) {
            var info, list;
            String message;
            const auto got = exchange(th, link, "project.getInfo", {}, info, message);
            if (got == Got::over) return false;
            const auto path = got == Got::answer ? info["path"].toString() : String();
            const bool there = sameFile(path, x.to);
            const bool overdue = nowMs() - x.playedAt > t.ignoredMs;
            if (there) {
                const auto listed = exchange(th, link, "timeline.list", {}, list, message);
                if (listed == Got::over) return false;
                if (overdue || ! timelinesOf(list).empty()) {
                    end("done");
                    link.sectionsAt = 0;
                    link.readNow = true;
                    return true;
                }
            } else if (overdue && path.isNotEmpty()) {
                end("failed", "not-opened", path);
                removeTimeline(th, link, x);
                link.readNow = true;
                return link.why.isEmpty();
            } else if (nowMs() - x.playedAt > t.openMs) {
                end("failed", "not-opened");
                return true;
            }
            th.wait(std::min(100, t.pollMs));
        }
        return false;
    }

    /** One line to LightAct and its answer: `result`, or LightAct's own words in `message`. Never sent twice. */
    Got exchange(net::FnThread& th, Link& link, const String& method, const String& params, var& result, String& message) {
        const int64 id = ++link.lastId;
        std::string line = "{\"jsonrpc\":\"2.0\",\"id\":" + std::to_string(id) + ",\"method\":\"" + method.toStdString() + "\"";
        if (params.isNotEmpty()) line += ",\"params\":" + params.toStdString();
        line += "}\n";
        const double asked = nowMs();
        for (size_t at = 0; at < line.size();) {
            if (cancelled(*this, th)) return Got::over;
            const long n = net::sendSome(link.fd, line.data() + at, line.size() - at);
            if (n < 0) return hungUp(link);
            if (n == 0) {
                if (nowMs() - asked > t.answerMs) return over(link, "no-answer", method);
                net::waitIo(link.fd, true, kSliceMs);
                continue;
            }
            at += static_cast<size_t>(n);
        }
        bool saidStalled = false;
        std::vector<char> buf(65536);
        for (;;) {
            std::string text;
            for (;;) {
                const auto kind = link.splitter.nextItem(text);
                if (kind == net::LineSplitter::Kind::none) break;
                if (kind == net::LineSplitter::Kind::bad) return unreadable(link, method);
                const var v = juce::JSON::parse(String::fromUTF8(text.data(), static_cast<int>(text.size())));
                if (! v.isObject() || v["jsonrpc"].toString() != "2.0") return unreadable(link, method);
                if (v.hasProperty("method")) { link.heard = true; continue; }        // an update: no answer to anything
                const bool failed = v.hasProperty("error") && ! v["error"].isVoid();
                if (! failed && ! v.hasProperty("result")) return unreadable(link, method);
                link.heard = true;
                // an error LightAct could not match to a question (id null) is this one's: only one is ever open
                const bool ours = v["id"].isVoid() ? failed : static_cast<int64>(v["id"]) == id;
                if (! ours) continue;
                if (saidStalled) setStalled(false);
                if (failed) { message = v["error"]["message"].toString(); return Got::error; }
                result = v["result"];
                return Got::answer;
            }
            if (link.splitter.overLimit()) return unreadable(link, method);
            if (cancelled(*this, th)) return Got::over;
            const double waited = nowMs() - asked;
            if (waited > t.answerMs) return over(link, "no-answer", method);
            if (waited > t.silentMs && ! saidStalled) { saidStalled = true; setStalled(true); }
            if ((net::waitIo(link.fd, false, kSliceMs) & 5) == 0) continue;
            const long n = net::recvSome(link.fd, buf.data(), buf.size());
            if (n > 0) link.splitter.append(buf.data(), static_cast<size_t>(n));
            else if (n == 0 || n == -2) return hungUp(link);
        }
    }

    /** Hello, and whether this LightAct has every method the link uses (its version number is no guide: 4.18.0 says 4.1.0). */
    bool greet(net::FnThread& th, Link& link, String& lightactVersion) {
        var result;
        String message;
        auto got = ask(th, link, "system.hello", R"({"apiVersion":1,"client":"StruKture"})", result, message);
        if (got == Got::error) over(link, "refused", message);
        if (got != Got::answer) return false;
        lightactVersion = result["lightactVersion"].toString();
        got = ask(th, link, "system.describe", {}, result, message);
        if (got == Got::error) over(link, "refused", message);
        if (got != Got::answer) return false;
        juce::StringArray has, missing;
        if (const auto* list = result["methods"].getArray())
            for (const auto& entry : *list) has.add(entry["name"].toString());
        for (const auto* needed : { "project.getInfo", "timeline.list", "section.list" })
            if (! has.contains(needed)) missing.add(needed);
        if (missing.isEmpty()) return true;
        over(link, "missing", missing.joinIntoString(", "));
        return false;
    }

    /** the open project into `s` (none: LightAct answers with an error, or an empty answer) */
    bool readProject(net::FnThread& th, Link& link, Show& s) {
        var result;
        String message;
        const auto got = ask(th, link, "project.getInfo", {}, result, message);
        if (got == Got::over) return false;
        s.open = got == Got::answer && result.isObject();
        s.path = s.open ? result["path"].toString() : String();
        s.file = s.path == link.show.path ? link.show.file : realFile(s.path);
        s.name = s.open ? result["name"].toString() : String();
        return true;
    }

    /** One of the two lists. An error is no empty list: it ends the connection and says so. */
    bool readList(net::FnThread& th, Link& link, const char* method, var& list) {
        String message;
        const auto got = ask(th, link, method, {}, list, message);
        if (got == Got::answer && list.isArray()) return true;
        if (got != Got::over) over(link, "bad-answer", got == Got::error ? String(method) + ": " + message : String(method));
        return false;
    }

    /**
     * What LightAct has open, read whole: ids belong to one project, so the project is asked before and after its lists,
     * and a pass another project was opened in is read again. False: the connection is over.
     */
    bool readShow(net::FnThread& th, Link& link, bool& settled) {
        settled = false;
        for (int attempt = 0; attempt < 5 && ! settled; ++attempt) {
            Show s;
            if (! readProject(th, link, s)) return false;
            if (s.open) {
                var list;
                if (! readList(th, link, "timeline.list", list)) return false;
                notePositions(list);
                s.timelines = timelinesOf(list);
                const bool same = link.sectionsAt > 0 && link.show.path == s.path && link.show.timelines == s.timelines;
                if (same && nowMs() - link.sectionsAt < t.sectionsMs) s.sections = link.show.sections;
                else {
                    if (! readList(th, link, "section.list", list)) return false;
                    s.sections = sectionsOf(list);
                    link.sectionsAt = nowMs();
                }
                Show after;
                if (! readProject(th, link, after)) return false;
                if (after.open != s.open || after.path != s.path) { link.sectionsAt = 0; continue; }
            }
            link.show = std::move(s);
            settled = true;
        }
        return true;
    }

    /** One connection, from connect to its end. True once it read the show. */
    bool session(net::FnThread& th, Link& link) {
        if (! link.socket.connect(kHost, port, t.connectMs)) { over(link, "closed"); return false; }
        link.fd = link.socket.getRawSocketHandle();
        net::setNonBlocking(link.fd);
        net::setNoSigPipe(link.fd);
        String lightactVersion;
        if (cancelled(*this, th) || ! greet(th, link, lightactVersion)) return false;
        metBefore = true;
        bool read = false;
        while (! cancelled(*this, th)) {
            bool settled = false;
            if (! readShow(th, link, settled)) return read;
            if (settled) {
                std::lock_guard<std::mutex> g(m);
                if (! wanted) return read;
                state = "connected";
                reason.clear();
                detail.clear();
                version = lightactVersion;
                if (! (show == link.show)) { show = link.show; ++revision; }
                read = true;
            }
            if (! untilNextPoll(th, link)) return read;
        }
        return read;
    }

    /** waits for the next reading; a command goes out as soon as it is given. False: the connection is over. */
    bool untilNextPoll(net::FnThread& th, Link& link) {
        const double until = nowMs() + t.pollMs;
        double look = nowMs();
        while (! cancelled(*this, th)) {
            if (! sendCommands(th, link) || ! handOver(th, link) || ! quiet(th, link)) return false;
            double left = until - nowMs();
            if (left <= 0 || std::exchange(link.readNow, false)) return true;
            if (link.show.open && watched()) {
                const double due = look + t.clockMs - nowMs();
                if (due <= 0) {
                    var list;
                    if (! readList(th, link, "timeline.list", list)) return false;
                    look = nowMs();
                    if (! (timelinesOf(list) == link.show.timelines)) return true;       // other timelines, maybe of another project: all of it again
                    notePositions(list);
                    continue;
                }
                left = std::min(left, due);
            }
            th.wait(std::max(1, static_cast<int>(left)));      // notify() ends it, also one that came before the wait
        }
        return true;
    }

    /** sleeps until the time is up, stop(), start() or the app's end */
    void pause(net::FnThread& th, int ms) {
        const double until = nowMs() + ms;
        for (;;) {
            const double left = until - nowMs();
            if (left <= 0 || cancelled(*this, th) || tryNow.load()) return;
            th.wait(std::max(1, static_cast<int>(left)));
        }
    }

    void run(net::FnThread& th) {
        int delay = t.retryFirstMs;
        double nobodySince = 0;                       // nothing listens on LightAct's port
        bool opening = false;
        while (! th.threadShouldExit()) {
            if (! wanted.load()) { delay = t.retryFirstMs; th.wait(1000); continue; }
            tryNow = false;
            Link link;
            if (session(th, link)) delay = t.retryFirstMs;
            link.socket.close();
            if (link.why != "closed") nobodySince = 0;
            else if (nobodySince <= 0) nobodySince = nowMs();
            if (cancelled(*this, th) || link.why.isEmpty()) continue;
            {
                std::lock_guard<std::mutex> g(m);
                if (! wanted) continue;
                state = "down";
                reason = link.why;
                detail = link.detail;
                for (const auto& group : waiting) faultLocked(group.told(), "unsent", link.why);
                // a project LightAct is opening is looked for again over the next connection
                if (handover.playedAt <= 0 || nowMs() - handover.playedAt > t.openMs || (nobodySince > 0 && nowMs() - nobodySince > t.goneMs)) endLocked("failed", "lost", link.why);
                opening = handover.playedAt > 0 && ! handover.ended();
                clearLocked();
            }
            // LightAct said no, or cannot: only an update or a restart of LightAct changes that
            const bool final = link.why == "missing" || link.why == "refused";
            pause(th, final ? t.retryMaxMs : opening ? std::min(delay, 2 * t.retryFirstMs) : delay);
            delay = std::min(delay * 2, t.retryMaxMs);
        }
    }
};

LightActApiService::LightActApiService() : LightActApiService(kPort, Timing {}) {}
LightActApiService::LightActApiService(int port, Timing timing) : impl(std::make_unique<Impl>(port, timing)) {}
LightActApiService::~LightActApiService() = default;

juce::var LightActApiService::start() { impl->start(); return impl->snapshot(-1, false); }
juce::var LightActApiService::stop() { impl->stop(); return impl->snapshot(-1, false); }
juce::var LightActApiService::snapshot(juce::int64 known, bool watch) const { return impl->snapshot(known, watch); }
juce::var LightActApiService::command(const juce::String& project, const juce::var& steps) { return impl->command(project, steps); }
juce::var LightActApiService::stopPaused(const juce::String& project, const juce::var& ids) { return impl->stopPaused(project, ids); }
juce::var LightActApiService::transfer(const juce::var& request) { return impl->transfer(request); }
void LightActApiService::drop() { impl->drop(); }
void LightActApiService::setHoldFlag(const std::atomic<bool>* flag) { impl->holdFlag.store(flag); }
void LightActApiService::shutdown() { impl->shutdown(); }

} // namespace strukture
