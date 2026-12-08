// backup/BackupConfig.cpp - see the header. [0.43.0]

#include "backup/BackupConfig.h"

#include <chrono>

namespace strukture::backup {

using juce::Array;
using juce::DynamicObject;
using juce::File;
using juce::String;
using juce::var;

namespace {
    void put(DynamicObject& o, const char* key, const var& v) { o.setProperty(key, v); }
    bool isNumber(const var& v) { return v.isInt() || v.isInt64() || v.isDouble(); }
    String text(const var& o, const char* key) { const auto v = o.getProperty(key, var()); return v.isString() ? v.toString() : String(); }
    bool flag(const var& o, const char* key, bool fallback) {
        const auto v = o.getProperty(key, var());
        return v.isBool() || isNumber(v) ? static_cast<bool>(v) : fallback;
    }
    int port(const var& o, const char* key, int fallback) {
        const auto v = o.getProperty(key, var());
        if (! isNumber(v)) return fallback;
        const int p = static_cast<int>(v);
        return p >= 1024 && p <= 65535 ? p : fallback;
    }
}

Array<File> BackupConfig::defaultFiles() {
    Array<File> out;
    out.add(File::getSpecialLocation(File::userApplicationDataDirectory).getChildFile("StruKture").getChildFile("backup.json"));
   #if JUCE_WINDOWS
    const auto local = File::getSpecialLocation(File::windowsLocalAppData).getChildFile("StruKture").getChildFile("backup.json");
    if (local != out[0]) out.add(local);
   #endif
    return out;
}

// ---- the file's shape -------------------------------------------------------------------------------------------------

var BackupConfig::toVar(const BackupFile& f) {
    auto* o = new DynamicObject();
    put(*o, "v", 1);
    put(*o, "app", "StruKture");
    put(*o, "enabled", f.enabled);
    put(*o, "designation", toString(f.designation));
    put(*o, "designationSet", f.designationSet);
    put(*o, "token", f.token);
    put(*o, "tokenId", f.tokenId);
    put(*o, "created", f.created);
    put(*o, "peerId", f.peerId);
    if (f.paired.peerId.isNotEmpty()) {
        auto* p = new DynamicObject();
        put(*p, "peerId", f.paired.peerId);
        put(*p, "host", f.paired.host);
        put(*o, "paired", var(p));
    } else {
        put(*o, "paired", var());
    }
    put(*o, "tcpPort", f.tcpPort);
    put(*o, "udpPort", f.udpPort);
    put(*o, "iface", f.iface);
    put(*o, "ifaceName", f.ifaceName);
    put(*o, "peerAddress", f.peerAddress);
    put(*o, "allowRouted", f.allowRouted);
    put(*o, "standbyAudio", toString(f.standbyAudio));
    put(*o, "epoch", f.epoch);
    put(*o, "running", f.running);
    put(*o, "lastRole", toString(f.lastRole));
    put(*o, "liveEpoch", f.liveEpoch);
    put(*o, "peerArmedAtLastBeat", f.peerArmedAtLastBeat);
    put(*o, "byeArmed", f.byeArmed);
    if (f.lastShow.showId.isNotEmpty() || f.lastShow.path.isNotEmpty()) {
        auto* s = new DynamicObject();
        put(*s, "showId", f.lastShow.showId);
        put(*s, "name", f.lastShow.name);
        put(*s, "path", f.lastShow.path);
        put(*o, "lastShow", var(s));
    } else {
        put(*o, "lastShow", var());
    }
    Array<var> addresses;
    for (const auto& a : f.peerAddresses) addresses.add(a);
    put(*o, "peerAddresses", addresses);
    put(*o, "version", f.version);
    put(*o, "build", f.build);
    return var(o);
}

bool BackupConfig::fromVar(const var& v, BackupFile& out) {
    if (! v.isObject()) return false;
    const auto version = v.getProperty("v", var());
    if (! isNumber(version) || static_cast<int>(version) < 1) return false;
    BackupFile f;
    f.enabled = flag(v, "enabled", false);
    f.designationSet = parseDesignation(text(v, "designation"), f.designation) && flag(v, "designationSet", false);
    f.token = text(v, "token");
    f.tokenId = text(v, "tokenId");
    f.created = text(v, "created");
    f.peerId = text(v, "peerId");
    const auto paired = v.getProperty("paired", var());
    if (paired.isObject()) { f.paired.peerId = text(paired, "peerId"); f.paired.host = text(paired, "host"); }
    f.tcpPort = port(v, "tcpPort", kDefaultTcpPort);
    f.udpPort = port(v, "udpPort", kDefaultUdpPort);
    if (f.tcpPort == f.udpPort) { f.tcpPort = kDefaultTcpPort; f.udpPort = kDefaultUdpPort; }
    const auto iface = text(v, "iface").trim();
    f.iface = iface.isNotEmpty() ? iface : String("wired");
    f.ifaceName = text(v, "ifaceName");
    f.peerAddress = text(v, "peerAddress").trim();
    f.allowRouted = flag(v, "allowRouted", false);
    if (! parseStandbyAudio(text(v, "standbyAudio"), f.standbyAudio)) f.standbyAudio = StandbyAudio::silent;
    const auto epoch = v.getProperty("epoch", var());
    f.epoch = isNumber(epoch) ? juce::jmax(static_cast<juce::int64>(0), static_cast<juce::int64>(epoch)) : 0;
    f.running = flag(v, "running", false);
    if (! parseRole(text(v, "lastRole"), f.lastRole)) f.lastRole = Role::off;
    const auto liveEpoch = v.getProperty("liveEpoch", var());
    f.liveEpoch = isNumber(liveEpoch) ? juce::jmax(static_cast<juce::int64>(0), static_cast<juce::int64>(liveEpoch)) : 0;
    f.peerArmedAtLastBeat = flag(v, "peerArmedAtLastBeat", false);
    f.byeArmed = flag(v, "byeArmed", false);
    const auto show = v.getProperty("lastShow", var());
    if (show.isObject()) { f.lastShow.showId = text(show, "showId"); f.lastShow.name = text(show, "name"); f.lastShow.path = text(show, "path"); }
    if (const auto* addresses = v.getProperty("peerAddresses", var()).getArray())
        for (const auto& a : *addresses)
            if (a.isString() && a.toString().isNotEmpty()) f.peerAddresses.add(a.toString());
    f.version = text(v, "version");
    f.build = text(v, "build");
    out = f;
    return true;
}

String BackupConfig::toText(const BackupFile& f) {
    return juce::JSON::toString(toVar(f), false) + "\n";
}

BackupConfig::Loaded BackupConfig::load(const Array<File>& files) {
    Loaded out;
    bool found = false;
    for (const auto& f : files) {
        if (! f.existsAsFile()) continue;
        out.anyFile = true;
        var parsed;
        BackupFile file;
        if (! juce::JSON::parse(f.loadFileAsString(), parsed).wasOk() || ! fromVar(parsed, file)) continue;
        // [X26] every copy is read: the highest epoch wins (a tie keeps the first, the primary copy)
        if (! found || file.epoch > out.file.epoch) { out.file = file; found = true; }
    }
    if (out.anyFile && ! found) {
        // never silently off: a file that cannot be read keeps this computer held and unarmed until the pair is set up again
        out.corrupt = true;
        out.file = BackupFile {};
        out.file.enabled = true;
        out.file.lastRole = Role::ambiguous;
        out.lastExit = "unclean";
        return out;
    }
    if (! found) { out.lastExit = "first"; return out; }
    out.lastExit = ! out.file.running ? "clean" : out.file.lastRole == Role::live ? "unclean-live" : "unclean";
    return out;
}

// ---- the instance -----------------------------------------------------------------------------------------------------

BackupConfig::BackupConfig(Array<File> files) : fileList(std::move(files)) {
    const auto loaded = load(fileList);
    state = loaded.file;
    isCorrupt = loaded.corrupt;
    anyFile = loaded.anyFile;
    exitKind = loaded.lastExit;
}

BackupConfig::~BackupConfig() {
    {
        std::lock_guard<std::mutex> g(lock);
        quitting = true;
    }
    wake.notify_all();
    if (writer.joinable()) writer.join();
}

bool BackupConfig::bootHeldNow(const Array<File>& files) {
    const auto loaded = load(files);
    return loaded.corrupt || loaded.file.enabled;
}

bool BackupConfig::bootHeld() const {
    std::lock_guard<std::mutex> g(lock);
    return isCorrupt || state.enabled;
}

BackupFile BackupConfig::get() const {
    std::lock_guard<std::mutex> g(lock);
    return state;
}

bool BackupConfig::corrupt() const { std::lock_guard<std::mutex> g(lock); return isCorrupt; }
String BackupConfig::lastExit() const { std::lock_guard<std::mutex> g(lock); return exitKind; }
bool BackupConfig::anyFileAtLoad() const { std::lock_guard<std::mutex> g(lock); return anyFile; }
String BackupConfig::writeError() const { std::lock_guard<std::mutex> g(lock); return lastWriteError; }

void BackupConfig::update(const std::function<void(BackupFile&)>& edit) {
    {
        std::lock_guard<std::mutex> g(lock);
        const auto epochBefore = state.epoch;
        if (edit) edit(state);
        state.epoch = juce::jmax(epochBefore, state.epoch);     // the epoch never decreases (I3)
        queued = std::make_unique<BackupFile>(state);            // the latest state wins
        if (! writer.joinable() && ! quitting)
            writer = std::thread([this] { writerLoop(); });
    }
    wake.notify_all();
}

bool BackupConfig::flushForQuit(int timeoutMs) {
    std::unique_lock<std::mutex> g(lock);
    if (! writer.joinable()) return queued == nullptr;
    return idle.wait_for(g, std::chrono::milliseconds(juce::jmax(0, timeoutMs)), [this] { return queued == nullptr && ! writing; });
}

void BackupConfig::writerLoop() {
    juce::Thread::setCurrentThreadName("StruKture backup.json");
    std::unique_lock<std::mutex> g(lock);
    for (;;) {
        wake.wait(g, [this] { return queued != nullptr || quitting; });
        if (queued == nullptr) break;              // quitting with nothing left to write
        auto next = std::move(queued);
        writing = true;
        g.unlock();
        const bool ok = writeAll(*next);
        g.lock();
        writing = false;
        if (ok) isCorrupt = false;                 // the pair was set up again: a readable file stands now
        if (queued == nullptr) idle.notify_all();
    }
    idle.notify_all();
}

bool BackupConfig::writeAll(const BackupFile& f) {
    const auto content = toText(f);
    juce::StringArray failures;
    for (const auto& file : fileList) {
        file.getParentDirectory().createDirectory();
        bool ok = file.replaceWithText(content);
        if (! ok) {
            juce::FileOutputStream out(file);
            ok = out.openedOk() && out.setPosition(0) && out.truncate().wasOk() && out.writeText(content, false, false, nullptr);
            out.flush();
        }
        var back;
        BackupFile read;
        if (! ok || ! juce::JSON::parse(file.loadFileAsString(), back).wasOk() || ! fromVar(back, read)
            || read.epoch != f.epoch || read.token != f.token || read.enabled != f.enabled)
            failures.add(file.getFullPathName() + ": " + (file.hasWriteAccess() ? "the copy did not read back" : "no write access"));
    }
    std::lock_guard<std::mutex> g(lock);
    lastWriteError = failures.size() == fileList.size() && ! fileList.isEmpty() ? failures.joinIntoString("; ") : String();
    return lastWriteError.isEmpty();
}

} // namespace strukture::backup
