#include "LightActApiService.h"

#include "net/FnThread.h"
#include "net/SocketIo.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <mutex>
#include <string>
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
    // read by the worker between its waits
    std::atomic<bool> wanted { false }, tryNow { false };
    /** the worker's own: LightAct's API answered on this port before, so what hangs up there now is LightAct closing */
    bool metBefore = false;

    void clearLocked() {
        stalled = false;
        version.clear();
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

    var snapshot(int64 known) const {
        std::lock_guard<std::mutex> g(m);
        auto* o = new juce::DynamicObject();
        const var out(o);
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

    /** One question and its answer: `result`, or LightAct's own words in `message`. Never asked twice. */
    Got ask(net::FnThread& th, Link& link, const String& method, const String& params, var& result, String& message) {
        if (! readMethods().contains(method)) { jassertfalse; message = "not a read method"; return Got::error; }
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
            pause(th, t.pollMs, false);
        }
        return read;
    }

    /** sleeps until the time is up, stop(), the app's end or (with `cutShort`) start() */
    void pause(net::FnThread& th, int ms, bool cutShort) {
        const double until = nowMs() + ms;
        for (;;) {
            const double left = until - nowMs();
            if (left <= 0 || cancelled(*this, th) || (cutShort && tryNow.load())) return;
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
                clearLocked();
            }
            // LightAct said no, or cannot: only an update or a restart of LightAct changes that
            const bool final = link.why == "missing" || link.why == "refused";
            pause(th, final ? t.retryMaxMs : delay, true);
            delay = std::min(delay * 2, t.retryMaxMs);
        }
    }
};

LightActApiService::LightActApiService() : LightActApiService(kPort, Timing {}) {}
LightActApiService::LightActApiService(int port, Timing timing) : impl(std::make_unique<Impl>(port, timing)) {}
LightActApiService::~LightActApiService() = default;

juce::var LightActApiService::start() { impl->start(); return impl->snapshot(-1); }
juce::var LightActApiService::stop() { impl->stop(); return impl->snapshot(-1); }
juce::var LightActApiService::snapshot(juce::int64 known) const { return impl->snapshot(known); }
void LightActApiService::shutdown() { impl->shutdown(); }

} // namespace strukture
