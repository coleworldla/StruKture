#include "ResolumeTimelineService.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cmath>
#include <map>
#include <mutex>
#include <set>
#include <thread>
#include <vector>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
 #include <winhttp.h>
#else
 #include "net/HttpWsClient.h"
#endif

namespace strukture {
namespace {
using namespace juce;
using Clock = std::chrono::steady_clock;
var field(const var& v, const char* name) { return v.getProperty(name, {}); }
String idOf(const var& v) { return v.toString(); }
bool validId(const String& id) {
    return id.isNotEmpty() && id.length() <= 20 && id.containsOnly("0123456789") && id != "0";
}
bool numeric(const var& v) { return v.isDouble() || v.isInt() || v.isInt64(); }
bool primitive(const var& v) {
    return v.isString() || v.isBool() || (numeric(v) && std::isfinite(static_cast<double>(v)));
}
var object(std::initializer_list<std::pair<const char*, var>> entries) {
    auto* o = new DynamicObject();
    for (const auto& entry : entries) o->setProperty(entry.first, entry.second);
    return var(o);
}
const Array<var>* arrayField(const var& v, const char* key) { return field(v, key).getArray(); }
String selectedDeck(const var& composition) {
    if (const auto* decks = arrayField(composition, "decks"))
        for (const auto& deck : *decks)
            if (static_cast<bool>(field(field(deck, "selected"), "value"))) return idOf(field(deck, "id"));
    return {};
}
// Walk only snapshot JSON. Parameters are leaf objects and their IDs are
// session-local; the browser persists owner IDs/property paths instead.
void collectParameters(const var& value, std::map<String, var>& parameters) {
    if (auto* obj = value.getDynamicObject()) {
        const auto type = field(value, "valuetype").toString();
        if (type.isNotEmpty() && validId(idOf(field(value, "id")))) {
            parameters[idOf(field(value, "id"))] = value;
            return;
        }
        for (const auto& item : obj->getProperties()) collectParameters(item.value, parameters);
    } else if (const auto* items = value.getArray()) {
        for (const auto& item : *items) collectParameters(item, parameters);
    }
}
String topology(const var& composition) {
    String out = selectedDeck(composition);
    std::map<String, var> parameters;
    collectParameters(composition, parameters);
    // Parameter IDs change on composition reload even when persistent entity
    // IDs are retained. Including them detects that stale program immediately.
    for (const auto& entry : parameters) out << ":" << entry.first;
    return out;
}
var findClip(const var& composition, const String& clipId, const String& layerId) {
    if (const auto* layers = arrayField(composition, "layers"))
        for (const auto& layer : *layers) {
            if (idOf(field(layer, "id")) != layerId) continue;
            if (const auto* clips = arrayField(layer, "clips"))
                for (const auto& clip : *clips) if (idOf(field(clip, "id")) == clipId) return clip;
        }
    return {};
}
var findCompositionEffect(const var& composition, const String& effectId) {
    if (const auto* effects = arrayField(field(composition, "video"), "effects"))
        for (const auto& effect : *effects) if (idOf(field(effect, "id")) == effectId) return effect;
    return {};
}
struct Track {
    String id;
    Array<var> samples;
    double rate = 60.0;
    bool step = false;
};
bool samplesMatch(const Track& track, const var& parameter) {
    const auto type = field(parameter, "valuetype").toString();
    for (const auto& sample : track.samples) {
        if (type == "ParamRange") {
            if (! numeric(sample)) return false;
            const double value = static_cast<double>(sample);
            if (value < static_cast<double>(field(parameter, "min")) - 0.000001
                || value > static_cast<double>(field(parameter, "max")) + 0.000001) return false;
        } else if (type == "ParamBoolean") {
            if (! sample.isBool()) return false;
        } else if (type == "ParamChoice") {
            const auto* options = arrayField(parameter, "options");
            if (options == nullptr || ! options->contains(sample)) return false;
        } else if (type == "ParamColor") {
            const auto value = sample.toString();
            if (! sample.isString() || (value.length() != 7 && value.length() != 9) || value[0] != '#'
                || ! value.substring(1).containsOnly("0123456789abcdefABCDEF")) return false;
        } else return false;
    }
    return true;
}
struct Placement {
    String id, kind, clipId, layerId, effectId, positionId, directionId, transportTypeId, bypassId;
    double start = 0.0, end = 0.0;
    bool muted = false;
    // not on Arena's Timeline transport (BPM Sync ...): connected at its start and cleared after it, never positioned
    bool trigger = false;
    std::vector<Track> tracks;
};
struct Program {
    int64 generation = 0;
    String deckId;
    double duration = 0.0;
    std::vector<Placement> placements;
    std::vector<Track> globals;
};
bool parseTracks(const var& value, std::vector<Track>& out, size_t& count, String& error) {
    if (value.isVoid()) return true;
    const auto* tracks = value.getArray();
    if (tracks == nullptr) { error = "Invalid Resolume sample tracks."; return false; }
    std::set<String> seen;
    for (const auto& item : *tracks) {
        Track track;
        track.id = idOf(field(item, "parameterId"));
        track.rate = static_cast<double>(field(item, "sampleRate"));
        track.step = static_cast<bool>(field(item, "step"));
        const auto samplesValue = field(item, "samples");
        const auto* samples = samplesValue.getArray();
        if (! validId(track.id) || ! seen.insert(track.id).second || samples == nullptr || samples->isEmpty()
            || ! std::isfinite(track.rate) || track.rate <= 0.0 || track.rate > 120.0) {
            error = "Invalid or duplicated Resolume parameter track."; return false;
        }
        count += static_cast<size_t>(samples->size());
        if (count > 5000000) { error = "Resolume sample program is too large."; return false; }
        for (const auto& sample : *samples) if (! primitive(sample)) {
            error = "Resolume samples must be finite numbers, booleans or strings."; return false;
        }
        track.samples = *samples;
        out.push_back(std::move(track));
    }
    return true;
}
std::shared_ptr<Program> parseProgram(const var& value, String& error) {
    auto p = std::make_shared<Program>();
    p->generation = static_cast<int64>(field(value, "generation"));
    p->deckId = idOf(field(value, "deckId"));
    p->duration = static_cast<double>(field(value, "durationSec"));
    if (! value.isObject() || ! validId(p->deckId) || ! std::isfinite(p->duration) || p->duration <= 0.0) {
        error = "Invalid Resolume timeline program."; return {};
    }
    size_t sampleCount = 0;
    if (! parseTracks(field(value, "globals"), p->globals, sampleCount, error)) return {};
    const auto placementsValue = field(value, "placements");
    const auto* placements = placementsValue.getArray();
    if (placements == nullptr || placements->size() > 10000) { error = "Invalid Resolume placements."; return {}; }
    std::set<String> ids;
    for (const auto& valuePlacement : *placements) {
        Placement item;
        item.id = field(valuePlacement, "id").toString();
        item.kind = field(valuePlacement, "kind").toString();
        item.start = static_cast<double>(field(valuePlacement, "startSec"));
        item.end = static_cast<double>(field(valuePlacement, "endSec"));
        item.clipId = idOf(field(valuePlacement, "clipId"));
        item.layerId = idOf(field(valuePlacement, "layerId"));
        item.effectId = idOf(field(valuePlacement, "effectId"));
        item.positionId = idOf(field(valuePlacement, "positionParameterId"));
        item.directionId = idOf(field(valuePlacement, "directionParameterId"));
        item.transportTypeId = idOf(field(valuePlacement, "transportTypeParameterId"));
        item.bypassId = idOf(field(valuePlacement, "bypassParameterId"));
        item.muted = static_cast<bool>(field(valuePlacement, "muted"));
        item.trigger = item.kind == "clip" && static_cast<bool>(field(valuePlacement, "trigger"));
        if (item.id.isEmpty() || ! ids.insert(item.id).second || ! std::isfinite(item.start) || ! std::isfinite(item.end)
            || item.start < 0.0 || item.end <= item.start || item.end > p->duration + 0.001
            || (item.kind != "clip" && item.kind != "composition-effect")) {
            error = "Invalid Resolume placement window."; return {};
        }
        if ((item.kind == "clip" && (! validId(item.clipId) || ! validId(item.layerId)
                                     || (! item.trigger && (! validId(item.positionId) || ! validId(item.directionId)))))
            || (item.kind == "composition-effect" && (! validId(item.effectId) || ! validId(item.bypassId)))) {
            error = "The Resolume placement has unresolved native bindings."; return {};
        }
        if (! parseTracks(field(valuePlacement, "tracks"), item.tracks, sampleCount, error)) return {};
        if (item.kind == "clip" && ! item.trigger && std::none_of(item.tracks.begin(), item.tracks.end(), [&](const Track& t) { return t.id == item.positionId; })) {
            error = "A clip must include its baked position track."; return {};
        }
        // Clip windows cannot compete for one native layer. Empty effect
        // windows combine as a union; their curves are song-wide globals.
        for (const auto& other : p->placements) {
            const bool same = item.kind == other.kind && (item.kind == "clip" ? item.layerId == other.layerId : item.effectId == other.effectId);
            if (same && item.start < other.end && other.start < item.end
                && (item.kind == "clip" ? (! item.muted && ! other.muted) : (! item.tracks.empty() || ! other.tracks.empty()))) {
                error = "Overlapping windows address the same Resolume layer or effect."; return {};
            }
        }
        p->placements.push_back(std::move(item));
    }
    return p;
}
// Whether `p` can still play on `composition`: its deck is selected and every clip, effect and control it drives is
// there. Arena adds and removes parameters by itself - a mixer's parameters follow the blend mode keyed on it - so a
// composition with other parameters is no reason to stop; one without the program's own is.
bool resolves(const Program& p, const var& composition) {
    if (selectedDeck(composition) != p.deckId) return false;
    std::map<String, var> all;
    collectParameters(composition, all);
    for (const auto& track : p.globals) if (! all.count(track.id)) return false;
    for (const auto& placement : p.placements) {
        if (placement.kind == "clip") {
            if (findClip(composition, placement.clipId, placement.layerId).isVoid()) return false;
            if (! placement.trigger && (! all.count(placement.positionId) || ! all.count(placement.directionId))) return false;
        } else if (findCompositionEffect(composition, placement.effectId).isVoid() || ! all.count(placement.bypassId)) return false;
        for (const auto& track : placement.tracks) if (! all.count(track.id)) return false;
    }
    return true;
}
} // namespace

bool ResolumeTimelineService::windowActive(double start, double end, double position) {
    return position >= start && position < end;
}
double ResolumeTimelineService::advancePosition(double position, double elapsed, double rate,
                                               double duration, bool loop, double loopStart, double loopEnd) {
    double next = position + std::max(0.0, elapsed) * rate;
    if (loop && loopEnd > loopStart && next >= loopEnd)
        next = loopStart + std::fmod(next - loopStart, loopEnd - loopStart);
    return juce::jlimit(0.0, std::max(0.0, duration), next);
}
juce::var ResolumeTimelineService::sampleTrack(const juce::Array<juce::var>& samples, double rate,
                                             bool step, double position, double duration) {
    if (samples.isEmpty()) return {};
    if (samples.size() == 1 || position <= 0.0) return samples[0];
    const int last = samples.size() - 1;
    if (position >= duration) return samples[last];
    const int index = juce::jlimit(0, last - 1, static_cast<int>(std::floor(position * rate)));
    if (step || ! numeric(samples[index]) || ! numeric(samples[index + 1])) return samples[index];
    const double aTime = static_cast<double>(index) / rate;
    const double bTime = index + 1 == last ? duration : static_cast<double>(index + 1) / rate;
    const double mix = bTime > aTime ? juce::jlimit(0.0, 1.0, (position - aTime) / (bTime - aTime)) : 1.0;
    return static_cast<double>(samples[index]) + (static_cast<double>(samples[index + 1]) - static_cast<double>(samples[index])) * mix;
}

struct ResolumeTimelineService::Impl {
    mutable std::mutex mutex;
    std::condition_variable wake;
    std::thread worker, receiver;
    std::atomic<bool> stopping { false }, finished { false };
    // when the WebSocket send in progress started (ms), 0 when none is: a send to an Arena that stopped reading never returns
    std::atomic<int64> sendStartedMs { 0 };
    std::atomic<uint64_t> connectionEpoch { 0 };
    String host = "127.0.0.1", error;
    int port = 8080;
    bool connecting = false, connected = false, armed = false, arming = false, wantedArm = false;
    bool connectRequested = false, disconnectRequested = false;
    int64 generation = 0, frames = 0;
    // a composition change LIVE plays through: the panels read the catalog again, the program stays valid
    int64 catalogRevision = 0;
    var composition, effects, sources;
    std::map<String, var> parameters, phases;
    std::shared_ptr<Program> program;
    // the program LIVE is playing (worker only): another one installed while LIVE is an edit, taken over by retarget()
    std::shared_ptr<Program> ownedProgram;
    double anchorPosition = 0.0, rate = 1.0, duration = 0.0, loopStart = 0.0, loopEnd = 0.0;
    bool playing = false, looping = false;
    Clock::time_point anchorTime = Clock::now();
    // These maps are touched only by the network/scheduler worker.
    std::map<String, var> baseline, lastSent;
    std::map<String, String> activeClips;
    // layer -> the clip it showed before StruKture's last connect or clear there, and when: Arena applies those on its
    // next frame, so a read straight after still shows the clip before (or none). Without this a block boundary read as
    // a clip triggered by hand and LIVE went off mid-song.
    std::map<String, std::pair<String, Clock::time_point>> settling;
    std::set<String> ownedLayers;
    size_t layerGuardIndex = 0;
    Clock::time_point nextLayerGuard = Clock::now();
    std::map<String, bool> effectEnabled;
    std::set<String> activePlacements;
    int64 ownedGeneration = 0;
    bool tickFailed = false, restoring = false, hasWritten = false, restorePending = false;
    // BACKUP [0.43.0], G5. adoptOnArm (under mutex): the next arm adopts what Arena plays (a takeover). handingOver: the
    // next release lets go of Arena without restoring it (handOver()). holdFlag: the OutputGate's roles flag - while it
    // reads true the worker writes nothing, whatever the message thread has or has not told it yet.
    bool adoptOnArm = false;
    std::atomic<bool> handingOver { false };
    std::atomic<const std::atomic<bool>*> holdFlag { nullptr };
    bool held() const {
        const auto* flag = holdFlag.load(std::memory_order_relaxed);
        return flag != nullptr && flag->load(std::memory_order_relaxed);
    }
#if JUCE_WINDOWS
    HINTERNET session = nullptr, connection = nullptr;
    std::atomic<HINTERNET> socket { nullptr };
#else
    String connectedHost;                    // worker only
    int connectedPort = 0;
    std::mutex socketMutex;
    std::shared_ptr<net::WebSocketClient> socket;
    std::shared_ptr<net::WebSocketClient> currentSocket() { std::lock_guard<std::mutex> lock(socketMutex); return socket; }
#endif

    Impl() { worker = std::thread([this] { run(); }); }
    ~Impl() { stop(); }
    void stop() {
        stopping.store(true);
        { std::lock_guard<std::mutex> lock(mutex); wantedArm = false; }
        wake.notify_all();
        // the worker gives Arena its values back on the way out; a send stuck on an Arena that stopped reading would hold
        // the quit forever, so it is cut loose (HTTP requests time out by themselves)
        for (int i = 0; i < 100 && ! finished.load(); ++i) {
            unstickSend();
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        if (worker.joinable()) worker.join();
    }
    // Close the WebSocket under a send that has not returned for `afterMs`: the send fails at once (LIVE goes off) instead of
    // blocking LIVE OFF, PANIC, DISCONNECT and the quit behind it. Any thread.
    void unstickSend(int64 afterMs = 1500) {
#if JUCE_WINDOWS
        const auto started = sendStartedMs.load();
        if (started != 0 && Time::currentTimeMillis() - started > afterMs)
            if (const auto ws = socket.exchange(nullptr)) WinHttpCloseHandle(ws);
#else
        const auto started = sendStartedMs.load();
        if (started != 0 && Time::currentTimeMillis() - started > afterMs)
            if (const auto ws = currentSocket()) ws->cut();
#endif
    }
    double positionLocked() const {
        return advancePosition(anchorPosition, playing ? std::chrono::duration<double>(Clock::now() - anchorTime).count() : 0.0,
                               rate, duration, looping, loopStart, loopEnd);
    }
    var state(bool includeCatalog) const {
        std::lock_guard<std::mutex> lock(mutex);
        auto* o = new DynamicObject();
        o->setProperty("connected", connected); o->setProperty("connecting", connecting);
        o->setProperty("armed", armed); o->setProperty("arming", arming);
        o->setProperty("disarming", armed && ! wantedArm);
        o->setProperty("generation", generation); o->setProperty("catalogRevision", catalogRevision); o->setProperty("positionSec", positionLocked());
        o->setProperty("playing", playing); o->setProperty("error", error);
        o->setProperty("sentFrames", frames); o->setProperty("programReady", program != nullptr && program->generation == generation);
        if (! includeCatalog) return var(o);
        o->setProperty("composition", composition); o->setProperty("effects", effects); o->setProperty("sources", sources);
        auto* parameterMap = new DynamicObject();
        for (const auto& entry : parameters) parameterMap->setProperty(entry.first, entry.second);
        o->setProperty("parameters", var(parameterMap));
        auto* phaseMap = new DynamicObject();
        auto* phaseMetadata = new DynamicObject();
        for (const auto& entry : phases) {
            phaseMap->setProperty(entry.first, field(entry.second, "phase_source"));
            phaseMetadata->setProperty(entry.first, entry.second);
        }
        o->setProperty("phaseSources", var(phaseMap));
        o->setProperty("phaseMetadata", var(phaseMetadata));
        return var(o);
    }
    void fail(const String& reason) {
        tickFailed = true;
        std::lock_guard<std::mutex> lock(mutex);
        error = reason; wantedArm = false; arming = false;
    }
    void received(const var& message, uint64_t epoch) {
        if (connectionEpoch.load() != epoch) return;
        std::lock_guard<std::mutex> lock(mutex);
        const auto type = field(message, "type").toString();
        if (type.isEmpty() && arrayField(message, "layers") != nullptr && arrayField(message, "columns") != nullptr) {
            if (! composition.isVoid() && topology(composition) != topology(message)) {
                const bool live = (armed || arming) && wantedArm;
                // LIVE carries on through a change that leaves everything it plays in place (a blend mode keyed on a
                // mixer brings that mode's own parameters, a clip loaded on another layer)
                if (live && program && program->generation == generation && resolves(*program, message)) ++catalogRevision;
                else {
                    ++generation;
                    if (live) { wantedArm = false; arming = false; error = "Resolume composition changed under LIVE (a clip, effect or control it plays is gone). Refresh and turn LIVE ON again."; }
                }
            }
            composition = message;
            parameters.clear();
            collectParameters(composition, parameters);
        } else if (type == "effects_update" || type == "sources_update") {
            // the effects Arena offers and the sources it can see (NDI senders come and go during a show): nothing the
            // program plays, so a change is kept and never turns LIVE off
            (type == "effects_update" ? effects : sources) = field(message, "value");
        } else if (type.startsWith("parameter_")) {
            const auto id = idOf(field(message, "id"));
            if (validId(id)) {
                parameters[id] = message;
                // Some Arena versions announce deck selection as a parameter
                // update before the replacement composition snapshot arrives.
                bool invalidates = false;
                if (const auto* decks = arrayField(composition, "decks"))
                    for (const auto& deck : *decks) {
                        const auto selected = field(deck, "selected");
                        if (idOf(field(selected, "id")) == id && field(selected, "value") != field(message, "value")) invalidates = true;
                    }
                if (armed && wantedArm && program) {
                    for (const auto& placement : program->placements)
                        if (placement.kind == "clip"
                            && id == placement.transportTypeId && field(message, "value").toString() != "Timeline") invalidates = true;
                    const auto phase = field(message, "phase_source").toString();
                    if (phases.count(id) && phase.isNotEmpty() && phase != "static") invalidates = true;
                }
                if (invalidates) {
                    ++generation; wantedArm = false; arming = false;
                    error = "Resolume deck or transport ownership changed. Refresh before LIVE ON.";
                }
            }
        } else if (! field(message, "error").isVoid() && ! field(message, "error").isUndefined()) {
            error = "Resolume rejected a command: " + field(message, "error").toString(); wantedArm = false; arming = false;
        }
    }

    bool canWrite() const {
        // OUTPUT-GATE: G5 - a STANDBY computer writes nothing to Arena: no frame, no clip, no restore
        if (held()) return false;
        std::lock_guard<std::mutex> lock(mutex);
        return connected && (restoring || (! stopping.load() && armed && wantedArm && generation == ownedGeneration));
    }
    bool captureAllowed(const Program& p) const {
        std::lock_guard<std::mutex> lock(mutex);
        return ! stopping.load() && connected && wantedArm && generation == p.generation;
    }

#if JUCE_WINDOWS
    bool request(const wchar_t* method, const String& path, const String& body, var* json = nullptr) {
        const bool mutation = String(method) != "GET";
        if (connection == nullptr || (stopping.load() && ! restoring) || (mutation && ! canWrite())) return false;
        HINTERNET req = WinHttpOpenRequest(connection, method, path.toWideCharPointer(), nullptr,
                                          WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
        if (req == nullptr) return false;
        const auto utf8 = body.toUTF8();
        const DWORD bytes = static_cast<DWORD>(body.getNumBytesAsUTF8());
        const wchar_t* headers = bytes > 0 ? L"Content-Type: application/json\r\n" : WINHTTP_NO_ADDITIONAL_HEADERS;
        bool ok = WinHttpSendRequest(req, headers, bytes > 0 ? static_cast<DWORD>(-1L) : 0,
                                     bytes > 0 ? const_cast<char*>(utf8.getAddress()) : WINHTTP_NO_REQUEST_DATA,
                                     bytes, bytes, 0) != FALSE && WinHttpReceiveResponse(req, nullptr) != FALSE;
        DWORD status = 0, statusSize = sizeof(status);
        if (ok) ok = WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                         WINHTTP_HEADER_NAME_BY_INDEX, &status, &statusSize, WINHTTP_NO_HEADER_INDEX) != FALSE
                     && status >= 200 && status < 300;
        MemoryBlock response;
        if (ok && json != nullptr) {
            while (ok) {
                DWORD available = 0;
                if (! WinHttpQueryDataAvailable(req, &available)) { ok = false; break; }
                if (available == 0) break;
                if (response.getSize() + available > 16 * 1024 * 1024) { ok = false; break; }
                std::vector<char> buffer(available); DWORD read = 0;
                if (! WinHttpReadData(req, buffer.data(), available, &read)) { ok = false; break; }
                response.append(buffer.data(), read);
            }
            if (ok) *json = JSON::parse(String::fromUTF8(static_cast<const char*>(response.getData()), static_cast<int>(response.getSize())));
        }
        WinHttpCloseHandle(req);
        if (ok && mutation) hasWritten = true;
        if (! ok) fail("Resolume request failed: " + path + " (HTTP " + String(static_cast<int>(status)) + "). LIVE is off.");
        return ok;
    }
    bool send(const var& message) {
        if (! canWrite()) return false;
        const auto ws = socket.load();
        if (ws == nullptr) return false;
        const auto text = JSON::toString(message, true); const auto bytes = text.toUTF8();
        sendStartedMs.store(Time::currentTimeMillis());
        const auto status = WinHttpWebSocketSend(ws, WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE,
                                                 const_cast<char*>(bytes.getAddress()), static_cast<DWORD>(text.getNumBytesAsUTF8()));
        sendStartedMs.store(0);
        if (status != NO_ERROR) { fail("Resolume WebSocket send failed. LIVE is off."); return false; }
        hasWritten = true;
        return true;
    }
    void receiveLoop(HINTERNET ws, uint64_t epoch) {
        std::vector<char> buffer(65536); MemoryBlock message;
        while (! stopping.load() && connectionEpoch.load() == epoch) {
            DWORD count = 0; WINHTTP_WEB_SOCKET_BUFFER_TYPE type;
            const auto result = WinHttpWebSocketReceive(ws, buffer.data(), static_cast<DWORD>(buffer.size()), &count, &type);
            if (result != NO_ERROR || type == WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE) break;
            if (message.getSize() + count > 16 * 1024 * 1024) break;
            message.append(buffer.data(), count);
            if (type == WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE) {
                received(JSON::parse(String::fromUTF8(static_cast<const char*>(message.getData()), static_cast<int>(message.getSize()))), epoch);
                message.reset();
            } else if (type == WINHTTP_WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE) message.reset();
        }
        if (! stopping.load() && connectionEpoch.load() == epoch) {
            std::lock_guard<std::mutex> lock(mutex);
            connected = false; wantedArm = false; arming = false; error = "Resolume connection closed. LIVE is off.";
        }
    }
    bool openConnection(const String& targetHost, int targetPort) {
        session = WinHttpOpen(L"StruKture Resolume Timeline/1", WINHTTP_ACCESS_TYPE_NO_PROXY,
                              WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (session == nullptr) return false;
        WinHttpSetTimeouts(session, 1500, 1500, 1500, 1500);
        connection = WinHttpConnect(session, targetHost.toWideCharPointer(), static_cast<INTERNET_PORT>(targetPort), 0);
        if (connection == nullptr) return false;
        HINTERNET req = WinHttpOpenRequest(connection, L"GET", L"/api/v1", nullptr,
                                          WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
        if (req == nullptr) return false;
        bool ok = WinHttpSetOption(req, WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, nullptr, 0) != FALSE
                  && WinHttpSendRequest(req, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) != FALSE
                  && WinHttpReceiveResponse(req, nullptr) != FALSE;
        DWORD status = 0, size = sizeof(status);
        if (ok) ok = WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                         WINHTTP_HEADER_NAME_BY_INDEX, &status, &size, WINHTTP_NO_HEADER_INDEX) != FALSE && status == 101;
        HINTERNET ws = ok ? WinHttpWebSocketCompleteUpgrade(req, 0) : nullptr;
        WinHttpCloseHandle(req);
        if (ws == nullptr) return false;
        socket.store(ws);
        { std::lock_guard<std::mutex> lock(mutex); connected = true; }
        const auto epoch = connectionEpoch.load();
        receiver = std::thread([this, ws, epoch] { receiveLoop(ws, epoch); });
        return true;
    }
    void closeConnection() {
        ++connectionEpoch;
        if (const auto ws = socket.exchange(nullptr)) WinHttpCloseHandle(ws);
        if (receiver.joinable()) receiver.join();
        if (connection != nullptr) { WinHttpCloseHandle(connection); connection = nullptr; }
        if (session != nullptr) { WinHttpCloseHandle(session); session = nullptr; }
    }
#else
    bool request(const wchar_t* method, const String& path, const String& body, var* json = nullptr) {
        const bool mutation = String(method) != "GET";
        if (connectedPort == 0 || (stopping.load() && ! restoring) || (mutation && ! canWrite())) return false;
        net::HttpResponse response;
        const bool ok = net::httpRequest(connectedHost, connectedPort, String(method), path, body.toStdString(), 1500, 16 * 1024 * 1024, response)
                        && response.status >= 200 && response.status < 300;
        if (ok && json != nullptr) *json = JSON::parse(String::fromUTF8(response.body.data(), static_cast<int>(response.body.size())));
        if (ok && mutation) hasWritten = true;
        if (! ok) fail("Resolume request failed: " + path + " (HTTP " + String(response.status) + "). LIVE is off.");
        return ok;
    }
    bool send(const var& message) {
        if (! canWrite()) return false;
        const auto ws = currentSocket();
        if (ws == nullptr) return false;
        sendStartedMs.store(Time::currentTimeMillis());
        const bool ok = ws->sendText(JSON::toString(message, true).toStdString());
        sendStartedMs.store(0);
        if (! ok) { fail("Resolume WebSocket send failed. LIVE is off."); return false; }
        hasWritten = true;
        return true;
    }
    void receiveLoop(net::WebSocketClient& ws, uint64_t epoch) {
        std::string message;
        while (! stopping.load() && connectionEpoch.load() == epoch) {
            const auto got = ws.receive(message, 16 * 1024 * 1024);
            if (got == net::WebSocketClient::Got::closed) break;
            if (got == net::WebSocketClient::Got::text)
                received(JSON::parse(String::fromUTF8(message.data(), static_cast<int>(message.size()))), epoch);
        }
        if (! stopping.load() && connectionEpoch.load() == epoch) {
            std::lock_guard<std::mutex> lock(mutex);
            connected = false; wantedArm = false; arming = false; error = "Resolume connection closed. LIVE is off.";
        }
    }
    bool openConnection(const String& targetHost, int targetPort) {
        auto ws = std::make_shared<net::WebSocketClient>();
        if (! ws->open(targetHost, targetPort, "/api/v1", 1500)) return false;
        connectedHost = targetHost;
        connectedPort = targetPort;
        { std::lock_guard<std::mutex> lock(socketMutex); socket = ws; }
        { std::lock_guard<std::mutex> lock(mutex); connected = true; }
        const auto epoch = connectionEpoch.load();
        receiver = std::thread([this, ws, epoch] { receiveLoop(*ws, epoch); });
        return true;
    }
    void closeConnection() {
        ++connectionEpoch;
        std::shared_ptr<net::WebSocketClient> ws;
        { std::lock_guard<std::mutex> lock(socketMutex); ws = std::move(socket); socket = nullptr; }
        if (ws != nullptr) ws->cut();
        if (receiver.joinable()) receiver.join();
        connectedPort = 0;
    }
#endif

    bool setValue(const String& id, const var& value, bool force = false) {
        if (tickFailed || ! validId(id) || ! canWrite()) return false;
        const auto old = lastSent.find(id);
        if (! force && old != lastSent.end() && old->second == value) return true;
        if (! send(object({{"action", "set"}, {"parameter", "/parameter/by-id/" + id}, {"value", value}}))) return false;
        lastSent[id] = value; return true;
    }
    bool putValue(const String& id, const var& value) {
        if (tickFailed || ! validId(id) || ! canWrite()) return false;
        const bool ok = request(L"PUT", "/api/v1/parameter/by-id/" + id, JSON::toString(object({{"value", value}}), true));
        if (ok) lastSent[id] = value;
        return ok;
    }
    bool capture(const String& id, bool requireStatic) {
        if (baseline.count(id) != 0) return true;
        var param;
        if (! request(L"GET", "/api/v1/parameter/by-id/" + id, {}, &param) || field(param, "value").isVoid()) return false;
        const auto type = field(param, "valuetype").toString();
        if ((type != "ParamRange" && type != "ParamBoolean" && type != "ParamChoice" && type != "ParamColor")
            || ! primitive(field(param, "value"))) {
            fail("A mapped Resolume control is read-only or unsupported."); return false;
        }
        { std::lock_guard<std::mutex> lock(mutex); parameters[id] = param; }
        if (requireStatic) {
            var phase;
            if (! request(L"GET", "/api/v1/parameter/by-id/" + id + "/phase-source", {}, &phase)) return false;
            { std::lock_guard<std::mutex> lock(mutex); phases[id] = phase; }
            if (field(phase, "phase_source").toString() != "static") {
                fail("A mapped Resolume parameter has native animation. Set it to Basic/static before LIVE ON."); return false;
            }
        }
        baseline[id] = field(param, "value");
        return true;
    }
    bool validateAndCapture(const Program& p) {
        if (! captureAllowed(p)) return false;
        var current;
        if (! request(L"GET", "/api/v1/composition", {}, &current)) return false;
        {
            std::lock_guard<std::mutex> lock(mutex);
            if (generation != p.generation || ! resolves(p, current)) {
                error = "The Resolume binding snapshot is stale. Refresh before LIVE ON."; wantedArm = false; arming = false; return false;
            }
            composition = current;
        }
        std::map<String, var> all;
        collectParameters(current, all);
        for (const auto& track : p.globals) {
            if (! captureAllowed(p)) return false;
            if (! all.count(track.id) || ! samplesMatch(track, all[track.id])) {
                fail("A Resolume automation track uses an unavailable parameter or values outside its native type/range."); return false;
            }
            if (! capture(track.id, true)) return false;
        }
        for (const auto& placement : p.placements) {
            if (! captureAllowed(p)) return false;
            var owner;
            if (placement.kind == "clip" && placement.trigger) {
                owner = findClip(current, placement.clipId, placement.layerId);
                if (owner.isVoid()) { fail("A scheduled clip is missing from its Resolume layer. Refresh its binding."); return false; }
                for (const auto* name : {"target", "triggerstyle", "beatsnap"}) {
                    const auto id = idOf(field(field(owner, name), "id"));
                    if (validId(id) && ! capture(id, false)) return false;
                }
            } else if (placement.kind == "clip") {
                owner = findClip(current, placement.clipId, placement.layerId);
                const auto transport = field(owner, "transport");
                if (owner.isVoid() || field(field(owner, "transporttype"), "value").toString() != "Timeline"
                    || idOf(field(field(transport, "position"), "id")) != placement.positionId
                    || idOf(field(field(field(transport, "controls"), "playdirection"), "id")) != placement.directionId) {
                    fail("A scheduled clip is missing or is not using Timeline transport. Refresh its binding."); return false;
                }
                for (const auto* name : {"target", "triggerstyle", "beatsnap"}) {
                    const auto id = idOf(field(field(owner, name), "id"));
                    if (validId(id) && ! capture(id, false)) return false;
                }
                if (! capture(placement.directionId, false)) return false;
            } else {
                owner = findCompositionEffect(current, placement.effectId);
                if (owner.isVoid() || idOf(field(field(owner, "bypassed"), "id")) != placement.bypassId) {
                    fail("A scheduled composition effect is missing or cannot be bypassed."); return false;
                }
                if (! capture(placement.bypassId, true)) return false;
            }
            std::map<String, var> ownerParams;
            collectParameters(owner, ownerParams);
            for (const auto& track : placement.tracks) {
                if (! captureAllowed(p)) return false;
                if (! ownerParams.count(track.id)) { fail("A mapped parameter no longer belongs to its Resolume instance."); return false; }
                if (! samplesMatch(track, ownerParams[track.id])) {
                    fail("A Resolume clip track uses values outside its native type/range."); return false;
                }
                if (! capture(track.id, track.id != placement.positionId)) return false;
            }
        }
        // LIVE owns every declared clip layer, including muted actors. Capture
        // the connected clip without clearing anything until arming finishes.
        std::set<String> declaredLayers;
        for (const auto& placement : p.placements)
            if (placement.kind == "clip") declaredLayers.insert(placement.layerId);
        std::map<String, String> connectedClips;
        for (const auto& layerId : declaredLayers) {
            if (! captureAllowed(p)) return false;
            var layer;
            if (! request(L"GET", "/api/v1/composition/layers/by-id/" + layerId, {}, &layer)) return false;
            const auto clipId = idOf(field(field(layer, "active_clip"), "id"));
            if (validId(clipId)) connectedClips[layerId] = clipId;
        }
        activeClips = std::move(connectedClips); ownedLayers = std::move(declaredLayers);
        layerGuardIndex = 0; nextLayerGuard = Clock::now() + std::chrono::milliseconds(250);
        ownedGeneration = p.generation;
        return true;
    }
    // true: the layer no longer holds the clip this timeline connected (cleared, or replaced by hand and left alone)
    bool settlingOn(const String& layerId, const String& actual) const {
        const auto s = settling.find(layerId);
        return s != settling.end() && Clock::now() - s->second.second < std::chrono::milliseconds(750)
               && (actual == s->second.first || actual.isEmpty());
    }
    bool clearOwnedClip(const String& layerId, const String& clipId) {
        var layer;
        if (! request(L"GET", "/api/v1/composition/layers/by-id/" + layerId, {}, &layer)) return false;
        auto actual = idOf(field(field(layer, "active_clip"), "id"));
        if (! validId(actual)) actual.clear();
        // ours, or Arena has not shown our connect yet: clear it (Arena applies the two in order)
        if (actual == clipId || settlingOn(layerId, actual)) {
            const bool ok = request(L"POST", "/api/v1/composition/layers/by-id/" + layerId + "/clear", {});
            if (ok) settling[layerId] = { clipId, Clock::now() };
            return ok;
        }
        if (! restoring && validId(actual))
            fail("A controlled Resolume layer was triggered manually. LIVE is off; its replacement clip was preserved.");
        return true;
    }
    bool guardLayer(const String& layerId, String* shown = nullptr) {
        var layer;
        if (! request(L"GET", "/api/v1/composition/layers/by-id/" + layerId, {}, &layer)) return false;
        auto actual = idOf(field(field(layer, "active_clip"), "id"));
        if (! validId(actual)) actual.clear();
        if (shown != nullptr) *shown = actual;
        const auto owned = activeClips.find(layerId);
        const String expected = owned == activeClips.end() ? String() : owned->second;
        if (actual == expected || settlingOn(layerId, actual)) return true;
        // Arena emptied the layer by itself (a clip set to Play Once & Clear ran out, or it was cleared by hand): no clip
        // took the layer over, so the timeline lets that clip go - the next block on the layer starts as usual
        if (actual.isEmpty()) { activeClips.erase(layerId); return true; }
        fail("A controlled Resolume layer was triggered manually. LIVE is off; its replacement clip was preserved.");
        return false;
    }
    void release(bool restoreAllowed = true) {
        // BACKUP [0.43.0]: a hand-over (handOver(), or the gate's hold) lets go of Arena as it is - the computer taking over
        // carries on from what Arena shows, so nothing is cleared and no value goes back. Read first, always: the flag is
        // spent by this release whichever way it goes.
        const bool handingOff = handingOver.exchange(false);
        const bool handOver = handingOff || held() || ! restoreAllowed;
        // A disconnected service cannot restore state. It never reconnects or
        // re-arms itself; the next explicit LIVE ON captures a new baseline.
        bool canRestore;
        var current;
        { std::lock_guard<std::mutex> lock(mutex); canRestore = connected; current = composition; }
        restoring = ! handOver;
        bool incomplete = false;
        if (canRestore && hasWritten && ! handOver) {
            // each clip and each value on its own, one retry each: a single failed request (a layer deleted by hand, a busy
            // Arena) used to abandon the whole restore and leave the timeline's values in Arena
            for (const auto& clip : activeClips) {
                bool cleared = false;
                for (int attempt = 0; attempt < 2 && ! cleared; ++attempt) { tickFailed = false; cleared = clearOwnedClip(clip.first, clip.second); }
                if (! cleared) incomplete = true;
            }
            std::map<String, var> valid;
            collectParameters(current, valid);
            for (const auto& entry : baseline) {
                if (! valid.count(entry.first)) continue;
                bool restored = false;
                for (int attempt = 0; attempt < 2 && ! restored; ++attempt) { tickFailed = false; restored = setValue(entry.first, entry.second, true); }
                if (! restored) incomplete = true;
            }
            tickFailed = false;
        }
        restoring = false;
        ownedProgram.reset(); settling.clear();
        activeClips.clear(); ownedLayers.clear(); activePlacements.clear(); effectEnabled.clear(); lastSent.clear();
        if (handOver) {
            // nothing is owed to this Arena any more: what it shows is the show's, played on by the other computer
            baseline.clear(); hasWritten = false; restorePending = false;
        } else if (incomplete) {
            // the values Arena had before LIVE stay the baseline: the next LIVE ON keeps them and its LIVE OFF restores the rest
            restorePending = true;
            std::lock_guard<std::mutex> lock(mutex);
            error = "Resolume did not take back every value at LIVE OFF - check Arena, or turn LIVE ON and OFF again to restore the rest.";
        } else {
            restorePending = false; hasWritten = false; baseline.clear();
        }
        { std::lock_guard<std::mutex> lock(mutex); armed = false; arming = false; }
    }
    // An edit while LIVE (a block moved, trimmed, added or deleted, a lane re-keyed): the new program takes over without
    // letting go of Arena. What the old one owned and the new one does not is given back now; what it adds is checked and
    // captured as at LIVE ON, and the values Arena had before LIVE stay the baseline LIVE OFF restores. False: LIVE goes
    // off with the reason (fail()), exactly as a refused LIVE ON.
    bool retarget(const Program& next) {
        std::set<String> layers;
        for (const auto& placement : next.placements) if (placement.kind == "clip") layers.insert(placement.layerId);
        for (auto it = activeClips.begin(); it != activeClips.end();) {
            if (layers.count(it->first)) { ++it; continue; }
            if (! clearOwnedClip(it->first, it->second)) return false;
            it = activeClips.erase(it);
        }
        if (! validateAndCapture(next)) return false;
        var current;
        { std::lock_guard<std::mutex> lock(mutex); current = composition; }
        std::set<String> used;
        for (const auto& track : next.globals) used.insert(track.id);
        for (const auto& placement : next.placements) {
            for (const auto& track : placement.tracks) used.insert(track.id);
            if (placement.kind == "clip") {
                if (validId(placement.directionId)) used.insert(placement.directionId);
                const auto owner = findClip(current, placement.clipId, placement.layerId);
                for (const auto* name : {"target", "triggerstyle", "beatsnap"}) {
                    const auto id = idOf(field(field(owner, name), "id"));
                    if (validId(id)) used.insert(id);
                }
            } else used.insert(placement.bypassId);
        }
        for (auto it = baseline.begin(); it != baseline.end();) {
            if (used.count(it->first)) { ++it; continue; }
            bool restored = false;
            for (int attempt = 0; attempt < 2 && ! restored; ++attempt) { tickFailed = false; restored = setValue(it->first, it->second, true); }
            // one Arena would not take back stays owed: LIVE OFF restores it with the rest
            if (! restored) { ++it; continue; }
            lastSent.erase(it->first); it = baseline.erase(it);
        }
        tickFailed = false;
        // a block that moved off the playhead exits on the next frame, one that moved onto it enters
        std::set<String> ids;
        for (const auto& placement : next.placements) ids.insert(placement.id);
        for (auto it = activePlacements.begin(); it != activePlacements.end();) it = ids.count(*it) ? std::next(it) : activePlacements.erase(it);
        return true;
    }
    // ADOPT [0.43.0, BACKUP]: a computer that takes over arms on what Arena already plays. Every clip block active at the
    // playhead whose clip Arena shows on its layer now counts as entered - the first tick connects nothing (no relaunch, no
    // /connect) and its layer guard reads that clip as ours. Parameter tracks carry on with the next frame's values.
    void adoptPlaying(const Program& p, double time) {
        const auto now = Clock::now();
        for (const auto& placement : p.placements) {
            if (placement.kind != "clip" || placement.muted || ! windowActive(placement.start, placement.end, time)) continue;
            const auto shown = activeClips.find(placement.layerId);
            if (shown == activeClips.end() || shown->second != placement.clipId) continue;
            activePlacements.insert(placement.id);
            settling[placement.layerId] = { placement.clipId, now };
        }
    }
    bool enterClip(const Placement& placement, double time, const var& current) {
        String shown;
        if (! guardLayer(placement.layerId, &shown)) return false;
        const auto clip = findClip(current, placement.clipId, placement.layerId);
        for (const auto& entry : std::initializer_list<std::pair<const char*, const char*>>{
                 {"target", "Own Layer"}, {"triggerstyle", "Normal"}, {"beatsnap", "None"}}) {
            const auto id = idOf(field(field(clip, entry.first), "id"));
            if (validId(id) && ! putValue(id, entry.second)) return false;
        }
        if (placement.trigger) {
            // Arena plays it in its own transport from here
            if (! request(L"POST", "/api/v1/composition/clips/by-id/" + placement.clipId + "/connect", {})) return false;
            settling[placement.layerId] = { shown, Clock::now() };
            activeClips[placement.layerId] = placement.clipId;
            return true;
        }
        const auto positionTrack = std::find_if(placement.tracks.begin(), placement.tracks.end(), [&](const Track& t) { return t.id == placement.positionId; });
        const auto value = sampleTrack(positionTrack->samples, positionTrack->rate, positionTrack->step,
                                       time - placement.start, placement.end - placement.start);
        if (! putValue(placement.directionId, "||") || ! putValue(placement.positionId, value)) return false;
        if (! request(L"POST", "/api/v1/composition/clips/by-id/" + placement.clipId + "/connect", {})) return false;
        settling[placement.layerId] = { shown, Clock::now() };
        activeClips[placement.layerId] = placement.clipId;
        // Triggering can reset direction/position. Entry uses acknowledged HTTP
        // writes; ordinary frames use only WebSocket messages.
        return putValue(placement.directionId, "||") && putValue(placement.positionId, value);
    }
    void tick(const Program& p, double time, const var& current) {
        if (! ownedLayers.empty() && Clock::now() >= nextLayerGuard) {
            auto layer = ownedLayers.begin();
            std::advance(layer, static_cast<std::ptrdiff_t>(layerGuardIndex++ % ownedLayers.size()));
            nextLayerGuard = Clock::now() + std::chrono::milliseconds(250);
            if (! guardLayer(*layer)) return;
        }
        std::map<String, const Placement*> desiredClips;
        std::map<String, bool> desiredEffects;
        std::set<String> nextPlacements;
        for (const auto& placement : p.placements) {
            const bool active = ! placement.muted && windowActive(placement.start, placement.end, time);
            if (placement.kind == "composition-effect") desiredEffects[placement.bypassId] = desiredEffects[placement.bypassId] || active;
            if (! active) continue;
            nextPlacements.insert(placement.id);
            if (placement.kind == "clip") desiredClips[placement.layerId] = &placement;
        }
        for (auto it = activeClips.begin(); it != activeClips.end();) {
            const auto desired = desiredClips.find(it->first);
            if (desired == desiredClips.end() || desired->second->clipId != it->second) {
                clearOwnedClip(it->first, it->second); it = activeClips.erase(it);
            } else ++it;
            if (tickFailed) return;
        }
        // Bypass first on exits; active curves are sent before enabling entry.
        for (const auto& effect : desiredEffects) if (! effect.second && ! setValue(effect.first, true)) return;
        for (const auto& clip : desiredClips) {
            if (! activePlacements.count(clip.second->id)) {
                if (! enterClip(*clip.second, time, current)) return;
                activeClips[clip.first] = clip.second->clipId;
            }
        }
        for (const auto& track : p.globals)
            if (! setValue(track.id, sampleTrack(track.samples, track.rate, track.step, time, p.duration))) return;
        for (const auto& placement : p.placements) if (nextPlacements.count(placement.id))
            for (const auto& track : placement.tracks)
                if (! setValue(track.id, sampleTrack(track.samples, track.rate, track.step, time - placement.start, placement.end - placement.start))) return;
        for (const auto& effect : desiredEffects) if (effect.second && ! setValue(effect.first, false)) return;
        activePlacements = std::move(nextPlacements);
        { std::lock_guard<std::mutex> lock(mutex); ++frames; }
    }
    void run() {
        Thread::setCurrentThreadName("StruKture Resolume timeline");
        auto nextTick = Clock::now();
        const auto framePeriod = std::chrono::microseconds(16667);
        while (! stopping.load()) {
            bool doConnect, doDisconnect, shouldArm, isArmed, isConnected, adopt;
            String targetHost; int targetPort; std::shared_ptr<Program> p; var current; double time;
            // OUTPUT-GATE: G5 - the gate's hold is LIVE OFF without a restore, at once on this thread: a blocked message
            // thread (handOver() not run yet) cannot keep it writing to Arena, and LIVE stays off after the release until
            // it is asked for again (a takeover arms with ADOPT)
            const bool hold = held();
            {
                std::lock_guard<std::mutex> lock(mutex);
                if (hold && wantedArm) { wantedArm = false; arming = false; }
                doConnect = connectRequested; doDisconnect = disconnectRequested;
                connectRequested = false; disconnectRequested = false;
                targetHost = host; targetPort = port; shouldArm = wantedArm && ! hold; isArmed = armed; isConnected = connected;
                adopt = adoptOnArm;
                p = program; current = composition; time = positionLocked();
                if (playing && ! looping && time >= duration) { anchorPosition = duration; anchorTime = Clock::now(); playing = false; }
            }
            if (doConnect || doDisconnect) {
                release(); closeConnection(); tickFailed = false;
                // another connection: what was owed to the old one cannot be paid any more
                baseline.clear(); restorePending = false; hasWritten = false;
                { std::lock_guard<std::mutex> lock(mutex);
                  composition = var(); effects = var(); sources = var(); parameters.clear(); phases.clear(); connected = false; }
                bool ok = false;
                if (doConnect) ok = openConnection(targetHost, targetPort);
                { std::lock_guard<std::mutex> lock(mutex); if (! ok) connected = false; connecting = false;
                  if (doConnect && ! ok) error = "Could not connect to Resolume WebSocket. Enable Preferences > Webserver."; }
                if (! ok) closeConnection();
            } else if (isArmed && (! shouldArm || ! isConnected || ! p || p->generation != ownedGeneration)) {
                release();
            } else if (shouldArm && ! isArmed && isConnected && p) {
                tickFailed = false;
                const bool valid = validateAndCapture(*p);
                { std::lock_guard<std::mutex> lock(mutex);
                  armed = valid && wantedArm && connected && generation == p->generation && ! held(); arming = false;
                  adoptOnArm = false;
                  if (! armed) wantedArm = false;
                  else error.clear(); }
                bool activated;
                { std::lock_guard<std::mutex> lock(mutex); activated = armed; }
                if (activated) ownedProgram = p;
                if (activated && adopt) {
                    double at;   // the playhead now, not when the checks began
                    { std::lock_guard<std::mutex> lock(mutex); at = positionLocked(); }
                    adoptPlaying(*p, at);
                }
                if (! activated) {
                    lastSent.clear(); activeClips.clear(); ownedLayers.clear();
                    // an unfinished restore keeps its baseline for the next try
                    if (! restorePending) { baseline.clear(); hasWritten = false; }
                    // a hand-over asked for while this arm was being checked has nothing left to let go of
                    handingOver.store(false);
                }
            } else if (isArmed && shouldArm && isConnected && p) {
                tickFailed = false;
                if (p != ownedProgram) {
                    if (retarget(*p)) { ownedProgram = p; { std::lock_guard<std::mutex> lock(mutex); current = composition; } }
                    else {
                        bool still; { std::lock_guard<std::mutex> lock(mutex); still = wantedArm; }
                        if (still) fail("Arena did not take the edited arrangement - LIVE is off.");
                    }
                    tickFailed = false;
                }
                if (p == ownedProgram) tick(*p, time, current);
            }
            nextTick += framePeriod;
            // Never enqueue missed frames after a slow trigger or GET. The next
            // tick evaluates the current anchored song position.
            if (nextTick <= Clock::now()) nextTick = Clock::now() + framePeriod;
            std::unique_lock<std::mutex> lock(mutex);
            wake.wait_until(lock, nextTick, [&] { return stopping.load() || connectRequested || disconnectRequested || wantedArm != armed; });
        }
        release(); closeConnection();
        { std::lock_guard<std::mutex> lock(mutex); connected = false; connecting = false; wantedArm = false; }
        finished.store(true);
    }
};

ResolumeTimelineService::ResolumeTimelineService() : impl(std::make_unique<Impl>()) {}
ResolumeTimelineService::~ResolumeTimelineService() { shutdown(); }
var ResolumeTimelineService::snapshot(bool includeCatalog) const { return impl->state(includeCatalog); }
bool ResolumeTimelineService::isArmed() const { std::lock_guard<std::mutex> lock(impl->mutex); return impl->armed || impl->arming; }
String ResolumeTimelineService::thumbnailUrl(const String& clipId) const {
    std::lock_guard<std::mutex> lock(impl->mutex);
    if (! impl->connected || impl->connecting || ! validId(clipId)) return {};
    bool found = false;
    if (const auto* layers = arrayField(impl->composition, "layers"))
        for (const auto& layer : *layers)
            if (! findClip(impl->composition, clipId, idOf(field(layer, "id"))).isVoid()) { found = true; break; }
    if (! found) return {};
    const String address = impl->host.containsChar(':') ? "[" + impl->host + "]" : impl->host;
    return "http://" + address + ":" + String(impl->port) + "/api/v1/composition/clips/by-id/" + clipId + "/thumbnail";
}
void ResolumeTimelineService::shutdown() { if (impl) impl->stop(); }
var ResolumeTimelineService::connect(const String& host, int port) {
    {
        std::lock_guard<std::mutex> lock(impl->mutex);
        if (host.isEmpty() || host.containsAnyOf("/\\?# \r\n") || port < 1 || port > 65535) {
            impl->error = "Enter a Resolume hostname and port (1-65535).";
        } else {
            impl->host = host; impl->port = port; impl->connectRequested = true; impl->disconnectRequested = false;
            impl->wantedArm = false; impl->connecting = true; impl->arming = false; ++impl->generation;
            impl->program.reset(); impl->error.clear();
        }
    }
    impl->wake.notify_all(); return snapshot(false);
}
var ResolumeTimelineService::disconnect() {
    impl->unstickSend();
    { std::lock_guard<std::mutex> lock(impl->mutex); impl->disconnectRequested = true; impl->connectRequested = false;
      impl->wantedArm = false; impl->arming = false; ++impl->generation; impl->program.reset(); }
    impl->wake.notify_all(); return snapshot(false);
}
var ResolumeTimelineService::setProgram(const var& value) {
    String error; const auto p = parseProgram(value, error);
    {
        std::lock_guard<std::mutex> lock(impl->mutex);
        // while LIVE the worker takes it over (retarget) without letting go of Arena
        if (p && (! impl->connected || impl->connecting || impl->connectRequested || impl->disconnectRequested
                      || p->generation != impl->generation || p->deckId != selectedDeck(impl->composition)))
            error = "The Resolume program uses a stale connection or deck. Refresh bindings.";
        if (error.isNotEmpty()) impl->error = error;
        else { impl->program = p; impl->duration = p->duration; impl->error.clear(); }
    }
    impl->wake.notify_all(); return snapshot(false);
}
var ResolumeTimelineService::setTransport(const var& value) {
    {
        std::lock_guard<std::mutex> lock(impl->mutex);
        auto position = static_cast<double>(field(value, "positionSec"));
        auto duration = static_cast<double>(field(value, "durationSec"));
        auto rate = field(value, "rate").isVoid() ? 1.0 : static_cast<double>(field(value, "rate"));
        const auto start = static_cast<double>(field(value, "loopStartSec"));
        const auto end = static_cast<double>(field(value, "loopEndSec"));
        if (! std::isfinite(position) || ! std::isfinite(duration) || duration < 0.0 || ! std::isfinite(rate) || rate <= 0.0 || rate > 4.0
            || ! std::isfinite(start) || ! std::isfinite(end)) impl->error = "Invalid Resolume transport state.";
        else {
            impl->anchorPosition = jlimit(0.0, duration, position); impl->anchorTime = Clock::now();
            impl->duration = duration; impl->rate = rate; impl->playing = static_cast<bool>(field(value, "playing"));
            impl->loopStart = jlimit(0.0, duration, start); impl->loopEnd = jlimit(0.0, duration, end);
            impl->looping = static_cast<bool>(field(value, "loopEnabled")) && impl->loopEnd > impl->loopStart;
        }
    }
    impl->wake.notify_all(); return snapshot(false);
}
var ResolumeTimelineService::arm(bool enabled, bool adopt) {
    if (! enabled) impl->unstickSend();
    {
        std::lock_guard<std::mutex> lock(impl->mutex);
        if (enabled && (! impl->connected || impl->connecting || impl->connectRequested || impl->disconnectRequested
                        || ! impl->program || impl->program->generation != impl->generation))
            impl->error = "Connect and resolve the timeline before LIVE ON.";
        else {
            impl->wantedArm = enabled; impl->arming = enabled && ! impl->armed; if (enabled) impl->error.clear();
            // a LIVE ON of its own starts clean: no hand-over left over from before; ADOPT only for an arm still to come
            if (enabled) impl->handingOver.store(false);
            impl->adoptOnArm = enabled && adopt && ! impl->armed;
        }
    }
    impl->wake.notify_all(); return snapshot(false);
}

// BACKUP [0.43.0]: this computer stops being the one that plays Arena - LIVE off with nothing cleared or restored (the
// computer taking over adopts what Arena shows). Only an armed (or arming) LIVE has something to hand over.
var ResolumeTimelineService::handOver() {
    impl->unstickSend();
    {
        std::lock_guard<std::mutex> lock(impl->mutex);
        if (impl->armed || impl->arming) impl->handingOver.store(true);
        impl->wantedArm = false; impl->arming = false; impl->adoptOnArm = false;
    }
    impl->wake.notify_all(); return snapshot(false);
}

void ResolumeTimelineService::setHoldFlag(const std::atomic<bool>* flag) {
    impl->holdFlag.store(flag);
    impl->wake.notify_all();
}

} // namespace strukture
