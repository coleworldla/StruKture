// NdiReceiver.cpp — see NdiReceiver.h. The NDI runtime is loaded by name at run time; only its
// plain C exports are used (GetProcAddress by symbol), so no SDK header or import library is needed.

#include "NdiReceiver.h"
#include "net/WriteAll.h"
#include "net/NextConnection.h"

#include <juce_events/juce_events.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <string>

using juce::CriticalSection;
using juce::DynamicObject;
using juce::File;
using juce::Image;
using juce::MemoryBlock;
using juce::ScopedLock;
using juce::StreamingSocket;
using juce::String;
using juce::StringArray;
using juce::Thread;
using juce::Time;
using juce::var;

// ─── the runtime ───────────────────────────────────────────────────

struct NdiReceiver::Runtime {
    juce::DynamicLibrary lib;
    String path, version, error;
    bool initialized = false;

    using InitFn = bool (*)();
    using DestroyFn = void (*)();
    using VersionFn = const char* (*)();
    using FindCreateFn = void* (*)(const ndi_abi::FindCreate*);
    using FindDestroyFn = void (*)(void*);
    using FindWaitFn = bool (*)(void*, unsigned int);
    using FindGetFn = const ndi_abi::Source* (*)(void*, unsigned int*);
    using RecvCreateFn = void* (*)(const ndi_abi::RecvCreateV3*);
    using RecvDestroyFn = void (*)(void*);
    using RecvCaptureFn = int (*)(void*, ndi_abi::VideoFrameV2*, ndi_abi::AudioFrameV3*, ndi_abi::MetadataFrame*, unsigned int);
    using RecvFreeVideoFn = void (*)(void*, const ndi_abi::VideoFrameV2*);

    InitFn initialize = nullptr;
    DestroyFn destroy = nullptr;
    VersionFn versionFn = nullptr;
    FindCreateFn findCreate = nullptr;
    FindDestroyFn findDestroy = nullptr;
    FindWaitFn findWait = nullptr;
    FindGetFn findGet = nullptr;
    RecvCreateFn recvCreate = nullptr;
    RecvDestroyFn recvDestroy = nullptr;
    RecvCaptureFn recvCapture = nullptr;
    RecvFreeVideoFn recvFreeVideo = nullptr;
    using RecvConnectionsFn = int (*)(void*);
    RecvConnectionsFn recvConnections = nullptr;   // optional

    ~Runtime() {
        if (initialized && destroy != nullptr) destroy();
    }

    template <typename F> bool bind(F& fn, const char* name) {
        fn = reinterpret_cast<F>(lib.getFunction(name));
        if (fn == nullptr) { error = "the NDI runtime at " + path + " has no " + String(name); return false; }
        return true;
    }

    bool load() {
        StringArray tried;
        for (const auto& candidate : NdiReceiver::runtimeCandidates()) {
            if (candidate.containsChar(File::getSeparatorChar()) && ! File(candidate).existsAsFile()) { tried.add(candidate); continue; }
            if (lib.open(candidate)) { path = candidate; break; }
            tried.add(candidate);
        }
        if (path.isEmpty()) {
            error = String::fromUTF8("NDI runtime not found (Processing.NDI.Lib) \xE2\x80\x94 install NDI Tools or the NDI Runtime from ndi.video; looked in: ") + tried.joinIntoString(String::fromUTF8(" \xC2\xB7 "));
            return false;
        }
        if (! bind(initialize, "NDIlib_initialize") || ! bind(destroy, "NDIlib_destroy") || ! bind(versionFn, "NDIlib_version")
            || ! bind(findCreate, "NDIlib_find_create_v2") || ! bind(findDestroy, "NDIlib_find_destroy")
            || ! bind(findWait, "NDIlib_find_wait_for_sources") || ! bind(findGet, "NDIlib_find_get_current_sources")
            || ! bind(recvCreate, "NDIlib_recv_create_v3") || ! bind(recvDestroy, "NDIlib_recv_destroy")
            || ! bind(recvCapture, "NDIlib_recv_capture_v3") || ! bind(recvFreeVideo, "NDIlib_recv_free_video_v2")) {
            lib.close();
            return false;
        }
        recvConnections = reinterpret_cast<RecvConnectionsFn>(lib.getFunction("NDIlib_recv_get_no_connections"));
        if (! initialize()) { error = "NDIlib_initialize failed (unsupported CPU?)"; lib.close(); return false; }
        initialized = true;
        if (const char* v = versionFn()) version = String::fromUTF8(v);
        return true;
    }
};

StringArray NdiReceiver::runtimeCandidates() {
    StringArray out;
    const auto addDir = [&out](const String& dir, const String& fileName) {
        if (dir.isNotEmpty()) out.addIfNotAlreadyThere(File(dir).getChildFile(fileName).getFullPathName());
    };
#if JUCE_WINDOWS
    const String dll = "Processing.NDI.Lib.x64.dll";
    addDir(juce::SystemStats::getEnvironmentVariable("NDI_RUNTIME_DIR_V6", {}), dll);
    addDir(juce::SystemStats::getEnvironmentVariable("NDI_RUNTIME_DIR_V5", {}), dll);
    const auto programs = File::getSpecialLocation(File::globalApplicationsDirectory).getFullPathName();
    addDir(programs + "\\NDI\\NDI 6 Runtime\\v6", dll);
    addDir(programs + "\\NDI\\NDI 6 Tools\\Runtime", dll);
    addDir(programs + "\\NDI\\NDI 5 Runtime\\v5", dll);
    addDir(programs + "\\NDI\\NDI 5 Tools\\Runtime", dll);
    out.add(dll);   // the PATH
#elif JUCE_MAC
    const String dylib = "libndi.dylib";
    addDir(juce::SystemStats::getEnvironmentVariable("NDI_RUNTIME_DIR_V6", {}), dylib);
    addDir(juce::SystemStats::getEnvironmentVariable("NDI_RUNTIME_DIR_V5", {}), dylib);
    addDir("/usr/local/lib", dylib);
    addDir("/Library/NDI SDK for Apple/lib/macOS", dylib);
    out.add(dylib);
#else
    out.add("libndi.so.6");
    out.add("libndi.so.5");
    out.add("libndi.so");
#endif
    return out;
}

bool NdiReceiver::loadRuntime() {
    if (rt != nullptr && rt->initialized) return true;
    rt = std::make_unique<Runtime>();
    const bool ok = rt->load();
    const ScopedLock sl(lock);
    st.runtimeLoaded = ok;
    st.runtimePath = rt->path;
    st.runtimeVersion = rt->version;
    st.error = ok ? String() : rt->error;
    return ok;
}

// ─── the loopback frame server ─────────────────────────────────────

class NdiReceiver::Server : public Thread {
public:
    explicit Server(NdiReceiver& r) : Thread("StruKture NDI frames"), owner(r) {}
    ~Server() override { close(); stopThread(-1); }

    bool open() {
        if (! socket.createListener(0, "127.0.0.1")) return false;   // loopback only, any free port
        boundPort = socket.getBoundPort();
        return boundPort > 0;
    }
    void close() { signalThreadShouldExit(); socket.close(); }
    int port() const { return boundPort; }

    void run() override {
        while (! threadShouldExit()) {
            auto c = strukture::net::nextConnection(socket);
            if (c == nullptr) continue;
            // one short-lived thread per request: /frame.jpg?after=N may wait up to a second for the
            // next frame, and the page's status poll and the MCP tools must not queue behind it
            std::shared_ptr<StreamingSocket> conn(c.release());
            NdiReceiver* target = &owner;
            Thread::launch([target, conn] {
                target->serve(*conn);
                conn->close();
            });
        }
    }

private:
    NdiReceiver& owner;
    StreamingSocket socket;
    int boundPort = 0;
};

namespace {
    MemoryBlock httpBytes(const String& status, const String& contentType, const void* data, size_t len, const String& extraHeaders = {}) {
        String head;
        head << "HTTP/1.1 " << status << "\r\n"
             << "Content-Type: " << contentType << "\r\n"
             << "Content-Length: " << static_cast<int>(len) << "\r\n"
             << "Cache-Control: no-store\r\n"
             << "Access-Control-Allow-Origin: *\r\n"
             << "Access-Control-Expose-Headers: X-Frame-Seq\r\n"
             << extraHeaders
             << "Connection: close\r\n\r\n";
        MemoryBlock out;
        out.append(head.toRawUTF8(), strlen(head.toRawUTF8()));
        if (len > 0) out.append(data, len);
        return out;
    }
    MemoryBlock httpText(const String& status, const String& contentType, const String& body) {
        const auto bytes = body.toRawUTF8();
        return httpBytes(status, contentType, bytes, strlen(bytes));
    }
    const char* kViewerPage =
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>StruKture \xC2\xB7 NDI</title>"
        "<style>body{margin:0;background:#000;color:#8a90a0;font:12px ui-monospace,Consolas,monospace;display:grid;place-items:center;height:100vh}"
        "img{max-width:100vw;max-height:94vh;display:block}#s{position:fixed;left:8px;bottom:6px}</style></head>"
        "<body><img id=\"f\" alt=\"\"><div id=\"s\">waiting for a frame\xE2\x80\xA6</div><script>"
        "const f=document.getElementById('f'),s=document.getElementById('s');let n=0;"
        "let url=null;(async()=>{for(;;){try{const r=await fetch('/frame.jpg?after='+n,{cache:'no-store'});"
        "if(r.status===200){n=Number(r.headers.get('X-Frame-Seq')||n+1);const b=await r.blob();const u=URL.createObjectURL(b);f.src=u;if(url)URL.revokeObjectURL(url);url=u;}"
        "else await new Promise(k=>setTimeout(k,100));}catch(e){await new Promise(k=>setTimeout(k,300));}}})();"
        "setInterval(async()=>{try{const j=await (await fetch('/status.json')).json();"
        "s.textContent=(j.wanted||'no source')+' \xC2\xB7 '+(j.receiving?j.sourceWidth+'\xC3\x97'+j.sourceHeight+' \xC2\xB7 '+j.fps.toFixed(1)+' \xE2\x86\x92 '+j.fpsOut.toFixed(1)+' fps':'not receiving')+' \xC2\xB7 frame '+j.frameSeq;}catch(e){}},500);"
        "</script></body></html>";
}

MemoryBlock NdiReceiver::respond(const String& requestHead) const {
    const auto firstLine = requestHead.upToFirstOccurrenceOf("\r\n", false, false).upToFirstOccurrenceOf("\n", false, false);
    StringArray parts;
    parts.addTokens(firstLine, " ", "");
    const String method = parts.size() > 0 ? parts[0] : String();
    String path = parts.size() > 1 ? parts[1] : "/";
    const String query = path.fromFirstOccurrenceOf("?", false, false);
    path = path.upToFirstOccurrenceOf("?", false, false);
    const auto queryValue = [&query](const String& key) -> String {
        StringArray kv;
        kv.addTokens(query, "&", "");
        for (const auto& p : kv) if (p.startsWith(key + "=")) return p.fromFirstOccurrenceOf("=", false, false);
        return {};
    };
    if (method == "OPTIONS")
        return httpBytes("204 No Content", "text/plain", nullptr, 0, "Access-Control-Allow-Methods: GET\r\nAccess-Control-Allow-Headers: *\r\n");
    if (method != "GET" && method != "HEAD")
        return httpText("405 Method Not Allowed", "text/plain; charset=utf-8", "GET only");
    if (path == "/" || path == "/index.html")
        return httpText("200 OK", "text/html; charset=utf-8", String::fromUTF8(kViewerPage));
    if (path == "/status.json")
        return httpText("200 OK", "application/json; charset=utf-8", juce::JSON::toString(statusVar(), true));
    if (path == "/frame.jpg") {
        juce::int64 seq = 0;
        const String after = queryValue("after");
        // ?after=N: the first frame newer than N, waiting up to a second (the page's frame-accurate loop)
        const auto j = after.isNotEmpty() ? nextJpeg(after.getLargeIntValue(), 1000, &seq) : latestJpeg(&seq);
        if (j == nullptr || j->getSize() == 0)
            return httpBytes("204 No Content", "image/jpeg", nullptr, 0, "X-Frame-Seq: " + String(seq) + "\r\n");
        return httpBytes("200 OK", "image/jpeg", j->getData(), j->getSize(), "X-Frame-Seq: " + String(seq) + "\r\n");
    }
    return httpText("404 Not Found", "text/plain; charset=utf-8", String::fromUTF8("not here \xE2\x80\x94 try /, /frame.jpg or /status.json"));
}

void NdiReceiver::serve(StreamingSocket& connection) {
    struct InFlight { std::atomic<int>& n; explicit InFlight(std::atomic<int>& c) : n(c) { ++n; } ~InFlight() { --n; } } inFlight(requestsInFlight);
    String head;
    char buf[2048];
    const auto deadline = Time::getMillisecondCounter() + 1500;
    while (Time::getMillisecondCounter() < deadline && head.length() < 8192) {
        if (connection.waitUntilReady(true, 200) != 1) continue;
        const int n = connection.read(buf, static_cast<int>(sizeof(buf)) - 1, false);
        if (n <= 0) break;
        buf[n] = 0;
        head << String::fromUTF8(buf, n);
        if (head.contains("\r\n\r\n") || head.contains("\n\n")) break;
    }
    if (head.isEmpty()) return;
    const auto response = respond(head);
    strukture::net::writeAll(connection, response, 5000);
}

// ─── lifecycle ─────────────────────────────────────────────────────

NdiReceiver::NdiReceiver() : Thread("StruKture NDI") {}

NdiReceiver::~NdiReceiver() {
    stop();
    rt.reset();   // NDIlib_destroy
}

bool NdiReceiver::start() {
    if (started) return true;
    if (! loadRuntime()) return false;
    ndi_abi::FindCreate fc;
    fc.showLocalSources = true;
    finder = rt->findCreate(&fc);
    if (finder == nullptr) {
        const ScopedLock sl(lock);
        st.error = "NDIlib_find_create_v2 failed";
        return false;
    }
    auto s = std::make_unique<Server>(*this);
    {
        const ScopedLock sl(lock);
        st.port = s->open() ? s->port() : 0;
        if (st.port == 0) st.error = "could not open the loopback frame server";
    }
    started = true;
    {
        const ScopedLock sl(lock);
        st.started = true;
    }
    if (st.port > 0) { server = std::move(s); server->startThread(); }
    startThread();
    return true;
}

void NdiReceiver::stop() {
    if (! started) return;
    signalThreadShouldExit();
    stopThread(-1);   // every NDI call in its loop has a timeout
    dropPending();
    destroyActive();
    if (finder != nullptr) { rt->findDestroy(finder); finder = nullptr; }
    started = false;   // long-polling requests see this and return
    if (server != nullptr) { server->close(); server.reset(); }
    for (int waited = 0; requestsInFlight.load() > 0 && waited < 2000; waited += 10) Thread::sleep(10);
    const ScopedLock sl(lock);
    st.started = false;
    st.connected = false;
    st.receiving = false;
    st.switching = false;
    st.connections = 0;
    st.connectingSinceMs = 0;
    st.port = 0;
}

bool NdiReceiver::isStarted() const { return started; }

void NdiReceiver::connect(const String& sourceName) {
    {
        const ScopedLock sl(lock);
        wantedSource = sourceName.trim();
        st.wanted = wantedSource;
        st.error.clear();
    }
    sourceDirty = true;
    if (! started) start();
}

void NdiReceiver::disconnect() { connect({}); }

void NdiReceiver::configure(int maxWidth, int fpsCap, float jpegQuality) {
    cfgMaxWidth = juce::jlimit(160, 1280, maxWidth);
    cfgFps = juce::jlimit(1, 60, fpsCap);
    cfgQuality = juce::jlimit(0.3f, 0.95f, jpegQuality);
    const ScopedLock sl(lock);
    st.maxWidth = cfgMaxWidth;
    st.fpsCap = cfgFps;
}

void NdiReceiver::setStream(Stream stream) {
    const bool full = stream == Stream::full;
    if (cfgFull.exchange(full) == full) return;
    {
        const ScopedLock sl(lock);
        st.fullStream = full;
    }
    sourceDirty = true;   // the worker re-creates the receiver on the wanted source with the new bandwidth
}

std::vector<NdiReceiver::SourceInfo> NdiReceiver::sources() const {
    const ScopedLock sl(lock);
    return found;
}

NdiReceiver::Status NdiReceiver::status() const {
    const ScopedLock sl(lock);
    auto s = st;
    s.receiving = s.connected && s.lastFrameMs > 0 && Time::currentTimeMillis() - s.lastFrameMs < 2000;
    s.sourcesFound = static_cast<int>(found.size());
    return s;
}

var NdiReceiver::statusVar() const {
    const auto s = status();
    auto* o = new DynamicObject();
    o->setProperty("started", s.started);
    o->setProperty("runtimeLoaded", s.runtimeLoaded);
    o->setProperty("runtimePath", s.runtimePath);
    o->setProperty("runtimeVersion", s.runtimeVersion);
    o->setProperty("error", s.error);
    o->setProperty("wanted", s.wanted);
    o->setProperty("connected", s.connected);
    o->setProperty("receiving", s.receiving);
    o->setProperty("sourceWidth", s.sourceWidth);
    o->setProperty("sourceHeight", s.sourceHeight);
    o->setProperty("frameWidth", s.frameWidth);
    o->setProperty("frameHeight", s.frameHeight);
    o->setProperty("fps", s.fps);
    o->setProperty("fpsOut", s.fpsOut);
    o->setProperty("framesReceived", s.framesReceived);
    o->setProperty("framesEncoded", s.framesEncoded);
    o->setProperty("frameSeq", s.frameSeq);
    o->setProperty("lastFrameMs", s.lastFrameMs);
    o->setProperty("jpegBytes", s.jpegBytes);
    o->setProperty("port", s.port);
    o->setProperty("maxWidth", s.maxWidth);
    o->setProperty("fpsCap", s.fpsCap);
    o->setProperty("stream", s.fullStream ? "full" : "proxy");
    o->setProperty("connections", s.connections);
    o->setProperty("switching", s.switching);
    o->setProperty("connectingMs", s.connectingSinceMs > 0 ? static_cast<double>(Time::currentTimeMillis() - s.connectingSinceMs) : 0.0);
    o->setProperty("captureMs", s.captureMs);
    o->setProperty("encodeMs", s.encodeMs);
    o->setProperty("loopMs", s.loopMs);
    o->setProperty("frameUrl", frameUrl());
    o->setProperty("statusUrl", statusUrl());
    juce::Array<var> list;
    for (const auto& src : sources()) {
        auto* e = new DynamicObject();
        e->setProperty("name", src.name);
        e->setProperty("url", src.url);
        list.add(var(e));
    }
    o->setProperty("sources", list);
    if (! s.runtimeLoaded) {
        juce::Array<var> cands;
        for (const auto& c : runtimeCandidates()) cands.add(c);
        o->setProperty("runtimeCandidates", cands);
    }
    return var(o);
}

std::shared_ptr<const MemoryBlock> NdiReceiver::latestJpeg(juce::int64* seq) const {
    const ScopedLock sl(lock);
    if (seq != nullptr) *seq = st.frameSeq;
    return jpeg;
}

std::shared_ptr<const MemoryBlock> NdiReceiver::nextJpeg(juce::int64 afterSeq, int timeoutMs, juce::int64* seq) const {
    const auto deadline = Time::getMillisecondCounter() + static_cast<juce::uint32>(std::max(0, timeoutMs));
    for (;;) {
        {
            const ScopedLock sl(lock);
            if (st.frameSeq > afterSeq && jpeg != nullptr) {
                if (seq != nullptr) *seq = st.frameSeq;
                return jpeg;
            }
            if (seq != nullptr) *seq = st.frameSeq;
        }
        if (Time::getMillisecondCounter() >= deadline || ! started) return nullptr;
        Thread::sleep(3);   // a 30 fps frame is 33 ms apart; 3 ms of granularity keeps the wait cheap and prompt
    }
}

String NdiReceiver::frameUrl() const {
    const ScopedLock sl(lock);
    return st.port > 0 ? "http://127.0.0.1:" + String(st.port) + "/frame.jpg" : String();
}

String NdiReceiver::statusUrl() const {
    const ScopedLock sl(lock);
    return st.port > 0 ? "http://127.0.0.1:" + String(st.port) + "/status.json" : String();
}

// ─── frames ────────────────────────────────────────────────────────

std::pair<int, int> NdiReceiver::proxySize(int srcW, int srcH, int maxWidth) {
    if (srcW <= 0 || srcH <= 0) return { 0, 0 };
    const int longest = std::max(srcW, srcH);
    if (longest <= maxWidth) return { srcW, srcH };
    const double scale = static_cast<double>(maxWidth) / static_cast<double>(longest);
    return { std::max(1, static_cast<int>(std::lround(srcW * scale))), std::max(1, static_cast<int>(std::lround(srcH * scale))) };
}

Image NdiReceiver::imageFromFrame(const ndi_abi::VideoFrameV2& f) {
    if (f.data == nullptr || f.xres <= 0 || f.yres <= 0) return {};
    const bool bgr = f.fourCC == ndi_abi::fourCC_BGRX || f.fourCC == ndi_abi::fourCC_BGRA;
    const bool rgb = f.fourCC == ndi_abi::fourCC_RGBX || f.fourCC == ndi_abi::fourCC_RGBA;
    if (! bgr && ! rgb) return {};
    // a SOFTWARE image, explicitly: JUCE 8's default (native) image type is Direct2D-backed on Windows,
    // and pushing every frame through it off the message thread cost ~170 ms a frame (6 fps from a
    // 30 fps source); in memory the copy, the rescale and the JPEG take a few milliseconds
    Image img(juce::SoftwareImageType().create(Image::ARGB, f.xres, f.yres, false));
    Image::BitmapData bd(img, Image::BitmapData::writeOnly);
    const int stride = f.lineStrideInBytes > 0 ? f.lineStrideInBytes : f.xres * 4;
    for (int y = 0; y < f.yres; ++y) {
        const unsigned char* src = f.data + static_cast<size_t>(y) * static_cast<size_t>(stride);
        unsigned char* dst = bd.getLinePointer(y);
        if (bgr) {
            // NDI BGRX/BGRA bytes are JUCE's ARGB memory order on little-endian hosts; X becomes opaque
            std::memcpy(dst, src, static_cast<size_t>(f.xres) * 4);
            for (int x = 0; x < f.xres; ++x) dst[x * 4 + 3] = 255;
        } else {
            for (int x = 0; x < f.xres; ++x) {
                dst[x * 4 + 0] = src[x * 4 + 2];
                dst[x * 4 + 1] = src[x * 4 + 1];
                dst[x * 4 + 2] = src[x * 4 + 0];
                dst[x * 4 + 3] = 255;
            }
        }
    }
    return img;
}

void NdiReceiver::handleVideo(const ndi_abi::VideoFrameV2& f) {
    const auto now = Time::currentTimeMillis();
    if (lastArrivalMs > 0) {
        const double dt = static_cast<double>(now - lastArrivalMs) / 1000.0;
        if (dt > 0.0005) { const double inst = 1.0 / dt; fpsEma = fpsEma <= 0.0 ? inst : fpsEma * 0.85 + inst * 0.15; }
    }
    lastArrivalMs = now;
    {
        const ScopedLock sl(lock);
        ++st.framesReceived;
        st.connectingSinceMs = 0;   // frames flow: nothing is 'connecting' any more
        st.sourceWidth = f.xres;
        st.sourceHeight = f.yres;
        st.fps = fpsEma;
        st.lastFrameMs = now;
    }
    // the encode cap: a token bucket of two frames (see the header) — "cap ≥ source rate" passes every frame
    const int cap = std::max(1, cfgFps.load());
    if (creditMs > 0) encodeCredit = std::min(2.0, encodeCredit + static_cast<double>(now - creditMs) * cap / 1000.0);
    creditMs = now;
    if (encodeCredit < 1.0) return;
    encodeCredit -= 1.0;
    auto img = imageFromFrame(f);
    if (img.isNull()) {
        const ScopedLock sl(lock);
        st.error = "unsupported NDI frame format " + String::toHexString(f.fourCC);
        return;
    }
    const auto [w, h] = proxySize(f.xres, f.yres, cfgMaxWidth.load());
    if (w != f.xres || h != f.yres) img = img.rescaled(w, h, juce::Graphics::mediumResamplingQuality);
    juce::JPEGImageFormat fmt;
    fmt.setQuality(cfgQuality.load());
    juce::MemoryOutputStream mo;
    if (! fmt.writeImageToStream(img, mo)) return;
    auto block = std::make_shared<MemoryBlock>(mo.getData(), mo.getDataSize());
    if (lastEncodeMs > 0) {
        const double dt = static_cast<double>(now - lastEncodeMs) / 1000.0;
        if (dt > 0.0005) { const double inst = 1.0 / dt; fpsOutEma = fpsOutEma <= 0.0 ? inst : fpsOutEma * 0.85 + inst * 0.15; }
    }
    lastEncodeMs = now;
    const ScopedLock sl(lock);
    jpeg = block;
    st.fpsOut = fpsOutEma;
    ++st.frameSeq;
    ++st.framesEncoded;
    st.frameWidth = w;
    st.frameHeight = h;
    st.jpegBytes = static_cast<int>(block->getSize());
    st.error.clear();
}

void NdiReceiver::refreshSources() {
    if (finder == nullptr) return;
    const bool receiving = recv != nullptr;
    // wait a little for the network while idle; while receiving the capture call paces the loop
    rt->findWait(finder, receiving ? 0u : 100u);
    unsigned int n = 0;
    const ndi_abi::Source* list = rt->findGet(finder, &n);
    std::vector<SourceInfo> next;
    for (unsigned int i = 0; list != nullptr && i < n; ++i)
        next.push_back({ String::fromUTF8(list[i].ndiName != nullptr ? list[i].ndiName : ""), String::fromUTF8(list[i].urlAddress != nullptr ? list[i].urlAddress : "") });
    lastSourceScanMs = Time::currentTimeMillis();
    const ScopedLock sl(lock);
    found = std::move(next);
}

// ─── the receiver(s): make before break, lingering disconnect ─────────────────────────────
//
// Some senders — LightAct measured 4 s and more — make a receiver that has JUST disconnected wait
// before they accept it again. 0.18.2 destroyed the receiver on every stream switch and DISCONNECT, so
// PROXY → FULL or a quick re-CONNECT went black for seconds while NDI Webcam, which never lets go,
// kept its picture. So: a stream switch brings the new receiver up next to the old one and swaps on
// its first frame (the picture never stops), and DISCONNECT keeps the receiver a few seconds so a
// re-CONNECT to the same source takes it straight back.

namespace { constexpr juce::int64 kLingerMs = 8000; }

void* NdiReceiver::createReceiver(const String& name, bool full) {
    String url;
    {
        const ScopedLock sl(lock);
        for (const auto& s : found)
            if (s.name.equalsIgnoreCase(name)) { url = s.url; break; }
    }
    const std::string nameUtf8 = name.toStdString();
    const std::string urlUtf8 = url.toStdString();
    ndi_abi::RecvCreateV3 create;
    create.source.ndiName = nameUtf8.c_str();
    create.source.urlAddress = urlUtf8.empty() ? nullptr : urlUtf8.c_str();
    create.colorFormat = ndi_abi::colorBGRX_BGRA;
    // the preview (proxy) stream: the sender's own small rendition (~640 px) at the source frame rate,
    // cheap on the wire; the full stream, downscaled here, is sharper at the full stream's bandwidth
    create.bandwidth = full ? ndi_abi::bandwidthHighest : ndi_abi::bandwidthLowest;
    create.allowVideoFields = false;
    create.recvName = "StruKture NDI viewer";
    return rt->recvCreate(&create);
}

void NdiReceiver::destroyActive() {
    if (recv != nullptr) { rt->recvDestroy(recv); recv = nullptr; }
    currentSource.clear();
    lingering = false;
    lingerUntilMs = 0;
}

void NdiReceiver::dropPending() {
    if (pendingRecv != nullptr) { rt->recvDestroy(pendingRecv); pendingRecv = nullptr; }
    pendingSource.clear();
}

void NdiReceiver::resetPicture() {
    // no leftover picture and the per-connection counters at zero; frameSeq never goes back, so an
    // after-chain or an MCP afterSeq held across a reconnect keeps working
    fpsEma = fpsOutEma = 0.0;
    lastArrivalMs = 0;
    lastEncodeMs = 0;
    encodeCredit = 2.0;
    creditMs = 0;
    const ScopedLock sl(lock);
    st.sourceWidth = st.sourceHeight = 0;
    st.frameWidth = st.frameHeight = 0;
    st.fps = st.fpsOut = 0.0;
    st.lastFrameMs = 0;
    st.framesReceived = st.framesEncoded = 0;
    st.jpegBytes = 0;
    jpeg.reset();
}

void NdiReceiver::applyWantedSource() {
    if (! sourceDirty.exchange(false)) return;
    String want;
    {
        const ScopedLock sl(lock);
        want = wantedSource;
    }
    const bool full = cfgFull.load();
    const auto now = Time::currentTimeMillis();

    // already coming up for exactly this
    if (pendingRecv != nullptr && want.equalsIgnoreCase(pendingSource) && full == pendingFull) return;

    // the receiver we have (showing, or kept after a DISCONNECT) is exactly this: take it (back)
    if (recv != nullptr && want.isNotEmpty() && want.equalsIgnoreCase(currentSource) && full == currentFull) {
        dropPending();
        const bool revived = lingering;
        lingering = false;
        lingerUntilMs = 0;
        const ScopedLock sl(lock);
        st.connected = true;
        st.switching = false;
        if (revived) st.connectingSinceMs = now;
        return;
    }

    if (want.isEmpty()) {
        // DISCONNECT: the picture goes now, the receiver in a few seconds
        dropPending();
        if (recv != nullptr) { lingering = true; lingerUntilMs = now + kLingerMs; }
        resetPicture();
        const ScopedLock sl(lock);
        st.connected = false;
        st.switching = false;
        st.connectingSinceMs = 0;
        st.connections = 0;
        return;
    }

    const bool sameSource = recv != nullptr && ! lingering && want.equalsIgnoreCase(currentSource);
    dropPending();
    if (! sameSource) {
        // another source (or nothing showing): the old picture must not stay up
        destroyActive();
        resetPicture();
    }
    pendingRecv = createReceiver(want, full);
    pendingSource = want;
    pendingFull = full;
    const ScopedLock sl(lock);
    if (pendingRecv == nullptr) {
        st.error = "could not create an NDI receiver for " + want;
        st.connected = sameSource;
        st.switching = false;
        return;
    }
    st.connected = true;
    st.switching = sameSource;          // the old stream keeps the picture until the new one delivers
    st.connectingSinceMs = now;
}

void NdiReceiver::run() {
    const auto ema = [](double& avg, double v) { avg = avg <= 0.0 ? v : avg * 0.9 + v * 0.1; };
    juce::int64 lastConnectionsMs = 0;
    while (! threadShouldExit()) {
        const double turnStart = Time::getMillisecondCounterHiRes();
        applyWantedSource();
        const auto now = Time::currentTimeMillis();
        if (lingering && now >= lingerUntilMs) destroyActive();
        const bool idle = recv == nullptr && pendingRecv == nullptr;
        if (idle || now - lastSourceScanMs > 1500) refreshSources();
        if (idle) continue;   // refreshSources waited 100 ms

        if (now - lastConnectionsMs > 250) {
            lastConnectionsMs = now;
            void* shown = pendingRecv != nullptr && (recv == nullptr || lingering) ? pendingRecv : (lingering ? nullptr : recv);
            const int n = shown != nullptr && rt->recvConnections != nullptr ? rt->recvConnections(shown) : 0;
            const ScopedLock sl(lock);
            st.connections = n;
        }

        // the receiver coming up: its first frame makes it the one on screen
        if (pendingRecv != nullptr) {
            ndi_abi::VideoFrameV2 frame;
            const bool oldShows = recv != nullptr && ! lingering;
            const int type = rt->recvCapture(pendingRecv, &frame, nullptr, nullptr, oldShows ? 4u : 100u);
            if (type == ndi_abi::frameVideo) {
                const bool wasSwitch = oldShows;
                destroyActive();                       // break, after the make
                recv = pendingRecv;
                pendingRecv = nullptr;
                currentSource = pendingSource;
                currentFull = pendingFull;
                pendingSource.clear();
                if (! wasSwitch) { encodeCredit = 2.0; creditMs = 0; }
                {
                    const ScopedLock sl(lock);
                    st.switching = false;
                    st.connectingSinceMs = 0;
                    st.error.clear();
                }
                handleVideo(frame);
                rt->recvFreeVideo(recv, &frame);
                continue;
            }
        }

        if (recv != nullptr) {
            ndi_abi::VideoFrameV2 frame;
            const double t0 = Time::getMillisecondCounterHiRes();
            const int type = rt->recvCapture(recv, &frame, nullptr, nullptr, pendingRecv != nullptr ? 30u : 100u);
            const double t1 = Time::getMillisecondCounterHiRes();
            if (type == ndi_abi::frameVideo) {
                if (! lingering) handleVideo(frame);   // a kept receiver is drained, not shown
                rt->recvFreeVideo(recv, &frame);
                const double t2 = Time::getMillisecondCounterHiRes();
                const ScopedLock sl(lock);
                ema(st.captureMs, t1 - t0);
                ema(st.encodeMs, t2 - t1);
                ema(st.loopMs, t2 - turnStart);
            } else if (type == ndi_abi::frameError && ! lingering) {
                const ScopedLock sl(lock);
                st.error = "the NDI connection to " + currentSource + " was lost";
            }
        }
    }
}
