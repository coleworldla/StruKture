#pragma once

// NdiReceiver — the NDI VIEWER panel's receiver (0.18.1): finds the NDI sources on the network,
// receives ONE of them on the NDI proxy stream (the SDK's "lowest bandwidth" preview, ~640 px wide),
// turns each frame into a small JPEG and serves the latest one over a loopback HTTP port so the
// page's <img> and the MCP tools (ndi_frame) can pull it. It is a review monitor, not a full-
// resolution pipeline: the frames are down-scaled to maxWidth (480 by default) and rate-capped.
//
// The NDI runtime is loaded dynamically (Processing.NDI.Lib.x64.dll from NDI_RUNTIME_DIR_V6 / V5,
// NDI Tools' Runtime folder or the NDI Runtime installer's folder), so the app neither links nor
// ships the SDK; without it the panel says where to get it. Only the plain C exports are used, by
// name, so the small ABI mirror below stays independent of the SDK's function-table layout.

#include <juce_core/juce_core.h>
#include <juce_graphics/juce_graphics.h>

#include <atomic>
#include <memory>
#include <vector>

namespace ndi_abi {
// The subset of the NDI SDK's C ABI this receiver needs (Processing.NDI.structs.h / .Find.h /
// .Recv.h). Member order and types follow the SDK exactly; the static_asserts pin the layout.
struct Source { const char* ndiName = nullptr; const char* urlAddress = nullptr; };
struct FindCreate { bool showLocalSources = true; const char* groups = nullptr; const char* extraIps = nullptr; };
enum ColorFormat : int { colorBGRX_BGRA = 0, colorUYVY_BGRA = 1, colorRGBX_RGBA = 2, colorUYVY_RGBA = 3, colorFastest = 100, colorBest = 101 };
enum Bandwidth : int { bandwidthMetadataOnly = -10, bandwidthAudioOnly = 10, bandwidthLowest = 0, bandwidthHighest = 100 };
struct RecvCreateV3 { Source source; int colorFormat = colorBGRX_BGRA; int bandwidth = bandwidthLowest; bool allowVideoFields = false; const char* recvName = nullptr; };
enum FrameType : int { frameNone = 0, frameVideo = 1, frameAudio = 2, frameMetadata = 3, frameError = 4, frameStatusChange = 100 };
struct VideoFrameV2 {
    int xres = 0, yres = 0;
    int fourCC = 0;
    int frameRateN = 0, frameRateD = 0;
    float pictureAspectRatio = 0.0f;
    int frameFormatType = 0;
    juce::int64 timecode = 0;
    unsigned char* data = nullptr;
    int lineStrideInBytes = 0;
    const char* metadata = nullptr;
    juce::int64 timestamp = 0;
};
struct AudioFrameV3 {
    int sampleRate = 0, noChannels = 0, noSamples = 0;
    juce::int64 timecode = 0;
    int fourCC = 0;
    unsigned char* data = nullptr;
    int channelStrideInBytes = 0;
    const char* metadata = nullptr;
    juce::int64 timestamp = 0;
};
struct MetadataFrame { int length = 0; juce::int64 timecode = 0; char* data = nullptr; };
constexpr int fourCC(char a, char b, char c, char d) { return int(a) | (int(b) << 8) | (int(c) << 16) | (int(d) << 24); }
constexpr int fourCC_BGRX = fourCC('B', 'G', 'R', 'X');
constexpr int fourCC_BGRA = fourCC('B', 'G', 'R', 'A');
constexpr int fourCC_RGBX = fourCC('R', 'G', 'B', 'X');
constexpr int fourCC_RGBA = fourCC('R', 'G', 'B', 'A');
static_assert(sizeof(Source) == 2 * sizeof(void*), "NDIlib_source_t layout");
static_assert(sizeof(RecvCreateV3) == 2 * sizeof(void*) + 16 + sizeof(void*), "NDIlib_recv_create_v3_t layout");
static_assert(sizeof(VideoFrameV2) == 72 || sizeof(void*) != 8, "NDIlib_video_frame_v2_t layout (64-bit)");
static_assert(sizeof(AudioFrameV3) == 64 || sizeof(void*) != 8, "NDIlib_audio_frame_v3_t layout (64-bit)");
} // namespace ndi_abi

class NdiReceiver : private juce::Thread {
public:
    NdiReceiver();
    ~NdiReceiver() override;

    /** Load the runtime (once), start the source finder and the loopback frame server. Safe to call again. */
    bool start();
    /** Stop receiving, finding and serving; unload nothing (the runtime stays loaded for the process). */
    void stop();
    bool isStarted() const;

    /** Receive this source (a name from sources(), or a typed "MACHINE (Source)"); empty = disconnect. */
    void connect(const juce::String& sourceName);
    void disconnect();
    /** Proxy size and rate: the longest side of the served JPEG (160–1280) and the encode cap (1–60 fps). */
    void configure(int maxWidth, int fpsCap, float jpegQuality = 0.75f);
    /**
     * Which NDI stream to receive: the sender's preview (proxy) stream — its own ~640 px rendition at
     * the source frame rate, cheap on the wire — or the full stream, downscaled here, sharper at the
     * cost of the full stream's bandwidth. A change brings the new receiver up NEXT TO the running one and
     * swaps on its first frame, so the picture never stops (some senders keep a receiver that has just
     * disconnected waiting for seconds).
     */
    enum class Stream { proxy, full };
    void setStream(Stream stream);
    Stream stream() const { return cfgFull.load() ? Stream::full : Stream::proxy; }

    struct SourceInfo { juce::String name; juce::String url; };
    std::vector<SourceInfo> sources() const;

    struct Status {
        bool started = false;
        bool runtimeLoaded = false;
        juce::String runtimePath;      // the DLL that answered
        juce::String runtimeVersion;   // NDIlib_version()
        juce::String error;            // why the runtime is missing, or the last receive error
        juce::String wanted;           // the source asked for
        bool connected = false;        // a receiver exists for `wanted`
        bool receiving = false;        // a frame arrived within the last 2 s
        int sourceWidth = 0, sourceHeight = 0;   // the proxy stream as it arrives
        int frameWidth = 0, frameHeight = 0;     // the served JPEG
        double fps = 0.0;              // arriving frames per second
        double fpsOut = 0.0;           // encoded (served) frames per second
        juce::int64 framesReceived = 0;
        juce::int64 framesEncoded = 0;
        juce::int64 frameSeq = 0;      // grows with every served JPEG and never goes back, across sources and reconnects
        juce::int64 lastFrameMs = 0;   // Time::currentTimeMillis of the last frame
        int jpegBytes = 0;
        int port = 0;                  // the loopback frame server, 0 = not serving
        int maxWidth = 480;
        int fpsCap = 12;
        bool fullStream = false;       // receiving the full stream instead of the preview (proxy) stream
        int connections = 0;           // the sender's connection count for the receiver on (or coming on) screen — 0 = not accepted yet
        bool switching = false;        // a stream switch is coming up next to the running receiver (the picture keeps playing)
        juce::int64 connectingSinceMs = 0;   // when the receiver for `wanted` was created, while it has delivered nothing; 0 once frames flow
        int sourcesFound = 0;
        // where the worker's time goes (running averages, ms): the capture call, the encode, the whole loop turn
        double captureMs = 0.0, encodeMs = 0.0, loopMs = 0.0;
    };
    Status status() const;
    juce::var statusVar() const;       // for the bridge / MCP: status + sources + urls

    /** The latest JPEG (may be null) and its sequence number. */
    std::shared_ptr<const juce::MemoryBlock> latestJpeg(juce::int64* seq = nullptr) const;
    /**
     * The first JPEG newer than `afterSeq`, waiting up to `timeoutMs` for one — GET /frame.jpg?after=N,
     * the frame-accurate path: the page asks for "the next frame" and gets every encoded frame once,
     * in order, at the source's pace. Null when none arrived in time.
     */
    std::shared_ptr<const juce::MemoryBlock> nextJpeg(juce::int64 afterSeq, int timeoutMs, juce::int64* seq = nullptr) const;
    /** The frame server's URLs for the page and the MCP tools. */
    juce::String frameUrl() const;
    juce::String statusUrl() const;

    /** Where the runtime is looked for, in order (for the panel's help text). */
    static juce::StringArray runtimeCandidates();

    /** Pure: the proxy size for a source frame under a maxWidth (longest side), never upscaling. */
    static std::pair<int, int> proxySize(int srcW, int srcH, int maxWidth);
    /** Pure: an NDI BGRX / BGRA / RGBX / RGBA frame as a JUCE image (null on an unsupported FourCC). */
    static juce::Image imageFromFrame(const ndi_abi::VideoFrameV2& frame);

private:
    // ─── the runtime ───
    struct Runtime;
    bool loadRuntime();
    std::unique_ptr<Runtime> rt;

    // ─── the worker: finder + receiver ───
    void run() override;
    void refreshSources();
    void applyWantedSource();
    void* createReceiver(const juce::String& name, bool full);
    void destroyActive();
    void dropPending();
    void resetPicture();
    void handleVideo(const ndi_abi::VideoFrameV2& frame);

    // ─── the loopback frame server ───
    class Server;
    friend class Server;
    void serve(juce::StreamingSocket& connection);
    juce::MemoryBlock respond(const juce::String& requestHead) const;
    std::unique_ptr<Server> server;

    mutable juce::CriticalSection lock;
    Status st;
    std::vector<SourceInfo> found;
    juce::String wantedSource;            // set by connect(), read by the worker
    juce::String currentSource;           // what the worker's receiver is on
    std::atomic<bool> sourceDirty { false };
    std::atomic<int> cfgMaxWidth { 480 };
    std::atomic<int> cfgFps { 12 };
    std::atomic<float> cfgQuality { 0.75f };
    std::atomic<bool> cfgFull { false };
    std::shared_ptr<const juce::MemoryBlock> jpeg;
    juce::int64 lastEncodeMs = 0;
    juce::int64 lastSourceScanMs = 0;
    double fpsEma = 0.0;
    double fpsOutEma = 0.0;
    juce::int64 lastArrivalMs = 0;
    // the encode cap as a token bucket (capacity 2 frames): at cap == source rate every frame passes
    // whatever the arrival jitter; below it the average rate is the cap
    double encodeCredit = 2.0;
    juce::int64 creditMs = 0;

    void* finder = nullptr;               // NDIlib_find_instance_t
    void* recv = nullptr;                 // NDIlib_recv_instance_t
    bool currentFull = false;             // the stream `recv` is on
    void* pendingRecv = nullptr;          // a receiver coming up (another stream of the same source, or a new source)
    juce::String pendingSource;
    bool pendingFull = false;
    bool lingering = false;               // DISCONNECT pressed: `recv` is kept, drained and hidden until lingerUntilMs
    juce::int64 lingerUntilMs = 0;
    std::atomic<bool> started { false };
    std::atomic<int> requestsInFlight { 0 };   // per-request server threads; stop() waits for them

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NdiReceiver)
};
