#include "LightActApiService.h"

#include "net/FnThread.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <deque>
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
struct Fault {
    int64 n = 0;
    Step step;
    String why, detail;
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
            }
        }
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
            if (! sendCommands(th, link)) return false;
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
        while (! th.threadShouldExit()) {
            if (! wanted.load()) { delay = t.retryFirstMs; th.wait(1000); continue; }
            tryNow = false;
            Link link;
            if (session(th, link)) delay = t.retryFirstMs;
            link.socket.close();
            if (cancelled(*this, th) || link.why.isEmpty()) continue;
            {
                std::lock_guard<std::mutex> g(m);
                if (! wanted) continue;
                state = "down";
                reason = link.why;
                detail = link.detail;
                for (const auto& group : waiting) faultLocked(group.told(), "unsent", link.why);
                clearLocked();
            }
            // LightAct said no, or cannot: only an update or a restart of LightAct changes that
            const bool final = link.why == "missing" || link.why == "refused";
            pause(th, final ? t.retryMaxMs : delay);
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
void LightActApiService::drop() { impl->drop(); }
void LightActApiService::setHoldFlag(const std::atomic<bool>* flag) { impl->holdFlag.store(flag); }
void LightActApiService::shutdown() { impl->shutdown(); }

} // namespace strukture
