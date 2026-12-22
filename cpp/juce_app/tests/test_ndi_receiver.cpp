// test_ndi_receiver.cpp — the NDI VIEWER receiver: the ABI mirror's layout, the pure frame helpers,
// the loopback frame server's HTTP contract, and — when the NDI runtime is on this machine — a real
// load of the runtime, a source scan and, if a source is on the network, real frames.

#include "NdiReceiver.h"

#include <juce_core/juce_core.h>
#include <juce_events/juce_events.h>

#include <atomic>
#include <iostream>
#include <thread>
#include <vector>

using namespace juce;

namespace {
int failures = 0;
void check(bool ok, const String& what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}

String httpGet(int port, const String& path, MemoryBlock* body = nullptr) {
    StreamingSocket s;
    if (! s.connect("127.0.0.1", port, 2000)) return {};
    const String req = "GET " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
    s.write(req.toRawUTF8(), static_cast<int>(strlen(req.toRawUTF8())));
    MemoryBlock all;
    char buf[4096];
    const auto deadline = Time::getMillisecondCounter() + 3000;
    while (Time::getMillisecondCounter() < deadline) {
        if (s.waitUntilReady(true, 200) != 1) { if (all.getSize() > 0 && ! s.isConnected()) break; continue; }
        const int n = s.read(buf, static_cast<int>(sizeof(buf)), false);
        if (n <= 0) break;
        all.append(buf, static_cast<size_t>(n));
    }
    const String text = String::fromUTF8(static_cast<const char*>(all.getData()), static_cast<int>(all.getSize()));
    const auto headEnd = text.indexOf("\r\n\r\n");
    if (body != nullptr && headEnd >= 0) {
        const size_t off = static_cast<size_t>(String(text.substring(0, headEnd + 4)).getNumBytesAsUTF8());
        body->setSize(0);
        if (all.getSize() > off) body->append(static_cast<const char*>(all.getData()) + off, all.getSize() - off);
    }
    return headEnd >= 0 ? text.substring(0, headEnd) : text;
}
}

int main() {
    ScopedJuceInitialiser_GUI init;

    // 1. layout of the ABI mirror (the static_asserts compile; these print the numbers for the record)
    check(sizeof(ndi_abi::VideoFrameV2) == 72, "NDIlib_video_frame_v2_t is 72 bytes on 64-bit");
    check(sizeof(ndi_abi::RecvCreateV3) == 40, "NDIlib_recv_create_v3_t is 40 bytes on 64-bit");
    check(sizeof(ndi_abi::FindCreate) == 24, "NDIlib_find_create_t is 24 bytes on 64-bit");
    check(ndi_abi::fourCC_BGRX == 0x58524742, "FourCC BGRX");

    // 2. pure helpers
    check(NdiReceiver::proxySize(1920, 1080, 480) == std::make_pair(480, 270), "1080p proxies to 480x270");
    check(NdiReceiver::proxySize(640, 360, 480) == std::make_pair(480, 270), "the NDI preview stream proxies to 480 wide");
    check(NdiReceiver::proxySize(320, 180, 480) == std::make_pair(320, 180), "a small frame is never upscaled");
    check(NdiReceiver::proxySize(1080, 1920, 480) == std::make_pair(270, 480), "portrait keeps the longest side at maxWidth");
    {
        // a 4x2 BGRX frame: red, green, blue, white / black, grey, opaque test of the X byte
        unsigned char px[4 * 2 * 4] = {
            0, 0, 255, 7,   0, 255, 0, 0,   255, 0, 0, 9,   255, 255, 255, 0,
            0, 0, 0, 0,     128, 128, 128, 0, 0, 0, 0, 0,   0, 0, 0, 0,
        };
        ndi_abi::VideoFrameV2 f;
        f.xres = 4; f.yres = 2; f.fourCC = ndi_abi::fourCC_BGRX; f.data = px; f.lineStrideInBytes = 16;
        const auto img = NdiReceiver::imageFromFrame(f);
        check(img.isValid() && img.getWidth() == 4 && img.getHeight() == 2, "BGRX frame becomes a 4x2 image");
        check(img.getPixelAt(0, 0) == Colour(255, 0, 0), "BGRX byte order (red)");
        check(img.getPixelAt(2, 0) == Colour(0, 0, 255), "BGRX byte order (blue)");
        check(img.getPixelAt(1, 1) == Colour(128, 128, 128), "grey survives");
        check(img.getPixelAt(0, 0).getAlpha() == 255 && img.getPixelAt(3, 0).getAlpha() == 255, "the X byte becomes opaque");
        f.fourCC = ndi_abi::fourCC_RGBA;
        const auto rgb = NdiReceiver::imageFromFrame(f);
        check(rgb.getPixelAt(0, 0) == Colour(0, 0, 255), "RGBA frames swap to the right order");
        f.fourCC = ndi_abi::fourCC('U', 'Y', 'V', 'Y');
        check(NdiReceiver::imageFromFrame(f).isNull(), "an unsupported FourCC yields no image");
    }

    // 3. the runtime, if this machine has it
    NdiReceiver r;
    const bool started = r.start();
    auto s = r.status();
    if (! started) {
        std::cout << "ndi_receiver: no NDI runtime here — " << s.error << "\n";
        check(s.error.contains("NDI runtime not found") || s.error.isNotEmpty(), "a missing runtime is explained");
        check(! s.started && s.port == 0, "nothing runs without the runtime");
        std::cout << (failures == 0 ? "ndi_receiver: ok (runtime skipped)\n" : "");
        return failures == 0 ? 0 : 1;
    }
    std::cout << "ndi_receiver: runtime " << s.runtimeVersion << " from " << s.runtimePath << " · frame server on " << s.port << "\n";
    check(s.runtimeLoaded && s.started && s.port > 0, "runtime loaded, finder running, frame server up");

    // the frame server's contract before any frame: 204 on /frame.jpg, JSON on /status.json, CORS
    const auto head = httpGet(s.port, "/frame.jpg");
    check(head.startsWith("HTTP/1.1 204") || head.startsWith("HTTP/1.1 200"), "/frame.jpg answers 204 (no frame yet) or 200: " + head.upToFirstOccurrenceOf("\r\n", false, false));
    check(head.contains("Access-Control-Allow-Origin: *"), "CORS header for the page's fetch");
    const auto statusHead = httpGet(s.port, "/status.json");
    check(statusHead.startsWith("HTTP/1.1 200") && statusHead.contains("application/json"), "/status.json is JSON");
    MemoryBlock pageBody;
    const auto page = httpGet(s.port, "/", &pageBody);
    check(pageBody.toString().contains(String::fromUTF8("StruKture \xC2\xB7 NDI")), "the viewer page reads as written [0.64.0]");
    check(page.startsWith("HTTP/1.1 200") && page.contains("text/html"), "/ serves the viewer page");

    // scan: whatever the network offers within ~3 s
    Thread::sleep(3000);
    const auto found = r.sources();
    std::cout << "ndi_receiver: " << found.size() << " source(s)";
    for (const auto& f : found) std::cout << " · " << f.name << (f.url.isNotEmpty() ? " (" + f.url + ")" : String());
    std::cout << "\n";
    check(r.status().sourcesFound == static_cast<int>(found.size()), "status counts the sources");

    if (! found.empty()) {
        r.configure(320, 10);
        r.connect(found.front().name);
        const auto until = Time::getMillisecondCounter() + 6000;
        while (Time::getMillisecondCounter() < until && r.status().frameSeq == 0) Thread::sleep(100);
        s = r.status();
        std::cout << "ndi_receiver: " << found.front().name << " · connected " << (s.connected ? "yes" : "no") << " · frames " << s.framesReceived
                  << " · source " << s.sourceWidth << "x" << s.sourceHeight << " · proxy " << s.frameWidth << "x" << s.frameHeight
                  << " · " << s.jpegBytes << " B · " << String(s.fps, 1) << " fps\n";
        check(s.connected, "a receiver was created for the first source");
        if (s.frameSeq > 0) {
            check(s.frameWidth > 0 && s.frameWidth <= 320 && s.frameHeight <= 320, "the proxy JPEG honours maxWidth 320");
            MemoryBlock body;
            const auto h = httpGet(s.port, "/frame.jpg", &body);
            check(h.startsWith("HTTP/1.1 200") && h.contains("image/jpeg") && h.contains("X-Frame-Seq: "), "/frame.jpg serves the JPEG with its sequence");
            check(body.getSize() > 100 && static_cast<const unsigned char*>(body.getData())[0] == 0xFF && static_cast<const unsigned char*>(body.getData())[1] == 0xD8, "the body is a JPEG");
        } else {
            std::cout << "ndi_receiver: no frame arrived in 6 s (the source may be idle) — frame checks skipped\n";
        }
        r.disconnect();
        Thread::sleep(300);
        check(! r.status().connected, "disconnect drops the receiver");
    } else {
        std::cout << "ndi_receiver: no NDI source on this network — receive checks skipped\n";
    }
    // 4. a sender of our own through the same runtime (NDIlib_send_*), so the receive path runs on an
    //    empty network too: a 320x180 BGRX test pattern → the proxy receiver → the JPEG over loopback
    {
        struct SendCreate { const char* name = nullptr; const char* groups = nullptr; bool clockVideo = true; bool clockAudio = false; };
        static_assert(sizeof(SendCreate) == 24, "NDIlib_send_create_t layout (64-bit)");
        DynamicLibrary sendLib;
        const bool opened = sendLib.open(s.runtimePath);
        auto sendCreate = reinterpret_cast<void* (*)(const SendCreate*)>(sendLib.getFunction("NDIlib_send_create"));
        auto sendVideo = reinterpret_cast<void (*)(void*, const ndi_abi::VideoFrameV2*)>(sendLib.getFunction("NDIlib_send_send_video_v2"));
        auto sendDestroy = reinterpret_cast<void (*)(void*)>(sendLib.getFunction("NDIlib_send_destroy"));
        auto sendName = reinterpret_cast<const ndi_abi::Source* (*)(void*)>(sendLib.getFunction("NDIlib_send_get_source_name"));
        check(opened && sendCreate != nullptr && sendVideo != nullptr && sendDestroy != nullptr, "the runtime also exports the sender API");
        if (opened && sendCreate != nullptr && sendVideo != nullptr && sendDestroy != nullptr) {
            SendCreate sc;
            sc.name = "StruKture test pattern";
            void* tx = sendCreate(&sc);
            check(tx != nullptr, "NDIlib_send_create");
            if (tx != nullptr) {
                String target = "StruKture test pattern";
                if (sendName != nullptr) { if (const auto* src = sendName(tx)) if (src->ndiName != nullptr) target = String::fromUTF8(src->ndiName); }
                std::vector<unsigned char> px(320 * 180 * 4);
                ndi_abi::VideoFrameV2 vf;
                vf.xres = 320; vf.yres = 180; vf.fourCC = ndi_abi::fourCC_BGRX; vf.frameRateN = 30000; vf.frameRateD = 1000;   // a 30 fps source, clocked by the SDK
                vf.pictureAspectRatio = 16.0f / 9.0f; vf.frameFormatType = 1; vf.data = px.data(); vf.lineStrideInBytes = 320 * 4;
                r.configure(240, 10);
                const auto seqBeforeLocal = r.status().frameSeq;
                r.connect(target);
                // the worker switches sources on its own thread: wait for the new receiver before judging frames
                for (int i = 0; i < 40 && ! r.status().connected; ++i) Thread::sleep(50);
                check(r.status().framesEncoded == 0 && r.status().framesReceived == 0, "a new source starts with its counters at zero");
                check(r.status().frameSeq >= seqBeforeLocal, "frameSeq never goes back (an after-chain held across a reconnect keeps working)");
                bool listed = false;
                const auto until = Time::getMillisecondCounter() + 12000;
                int sent = 0;
                while (Time::getMillisecondCounter() < until) {
                    // left half blue, right half red, a thin moving white line so frames differ (BGRX)
                    for (int y = 0; y < 180; ++y)
                        for (int x = 0; x < 320; ++x) {
                            auto* p = px.data() + (static_cast<size_t>(y) * 320 + static_cast<size_t>(x)) * 4;
                            const bool line = y == (sent * 3) % 180;
                            p[0] = static_cast<unsigned char>(line ? 255 : x < 160 ? 230 : 20);   // B
                            p[1] = static_cast<unsigned char>(line ? 255 : 30);                   // G
                            p[2] = static_cast<unsigned char>(line ? 255 : x < 160 ? 20 : 230);   // R
                            p[3] = 0;
                        }
                    sendVideo(tx, &vf);
                    ++sent;
                    if (! listed) for (const auto& f : r.sources()) if (f.name == target) listed = true;
                    if (r.status().framesEncoded > 0) break;
                    Thread::sleep(60);
                }
                s = r.status();
                std::cout << "ndi_receiver: local sender \"" << target << "\" · listed by the finder " << (listed ? "yes" : "no") << " · sent " << sent
                          << " · received " << s.framesReceived << " · proxy " << s.frameWidth << "x" << s.frameHeight << " · " << s.jpegBytes << " B\n";
                check(s.connected, "a receiver was created for the local sender");
                if (listed || s.framesReceived > 0) {
                    check(s.framesEncoded > 0, "frames from the local sender arrive and get encoded");
                    check(s.sourceWidth == 320 && s.sourceHeight == 180, "the proxy stream carries the sent size (320x180)");
                    check(s.frameWidth == 240 && s.frameHeight == 135, "the served JPEG is scaled to maxWidth 240");
                    MemoryBlock body;
                    const auto h = httpGet(s.port, "/frame.jpg", &body);
                    check(h.startsWith("HTTP/1.1 200") && h.contains("image/jpeg") && h.contains("X-Frame-Seq: "), "/frame.jpg serves the JPEG with its sequence");
                    check(body.getSize() > 100 && static_cast<const unsigned char*>(body.getData())[0] == 0xFF && static_cast<const unsigned char*>(body.getData())[1] == 0xD8, "the body is a JPEG");
                    if (body.getSize() > 2) {
                        const auto img = ImageFileFormat::loadFrom(body.getData(), body.getSize());
                        check(img.isValid() && img.getWidth() == 240 && img.getHeight() == 135, "the JPEG decodes at the proxy size");
                        // the pattern's left edge is blue-ish, the right edge red-ish (after JPEG + scaling: compare channels)
                        const auto l = img.getPixelAt(2, 100); const auto rr = img.getPixelAt(237, 100);
                        check(l.getBlue() > l.getRed() && rr.getRed() > rr.getBlue(), "colour order survives the round trip (blue left, red right)");
                    }
                    // the two streams against a 30 fps sender (the SDK clocks the sends): the preview
                    // (proxy) stream arrives decimated, the full stream keeps every frame
                    std::atomic<bool> sending { true };
                    std::thread pump([&] {
                        for (int k = 0; sending.load(); ++k) {
                            for (int y = 0; y < 180; ++y) { auto* row = px.data() + static_cast<size_t>(y) * 320 * 4; for (int x = 0; x < 320; ++x) row[x * 4 + 1] = static_cast<unsigned char>((k * 5 + y) & 255); }
                            sendVideo(tx, &vf);   // blocks until the next 1/30 s slot
                        }
                    });
                    r.configure(240, 60);
                    Thread::sleep(1500);
                    const auto proxyIn = r.status().fps;
                    // PROXY -> FULL: the new receiver comes up next to the running one and takes over on its
                    // first frame — the picture must never stop (a sender may keep a fresh receiver waiting)
                    juce::int64 worstGapMs = 0, encodedSoFar = r.status().framesEncoded;
                    bool pictureLost = false, sawSwitching = false;
                    double switchedAfterMs = -1.0;
                    r.setStream(NdiReceiver::Stream::full);
                    const auto sw0 = Time::getMillisecondCounterHiRes();
                    while (Time::getMillisecondCounterHiRes() - sw0 < 2500.0) {
                        const auto q = r.status();
                        if (q.lastFrameMs > 0) worstGapMs = std::max(worstGapMs, Time::currentTimeMillis() - q.lastFrameMs);
                        if (! q.connected || q.framesEncoded < encodedSoFar) pictureLost = true;
                        encodedSoFar = q.framesEncoded;
                        if (q.switching) sawSwitching = true;
                        else if (sawSwitching && switchedAfterMs < 0.0) switchedAfterMs = Time::getMillisecondCounterHiRes() - sw0;
                        Thread::sleep(10);
                    }
                    const auto fullIn = r.status().fps;
                    std::cout << "ndi_receiver: PROXY -> FULL · switching seen " << (sawSwitching ? "yes" : "no (faster than the poll)") << " · took over after " << String(switchedAfterMs, 0)
                              << " ms · worst gap between frames " << worstGapMs << " ms · picture lost " << (pictureLost ? "YES" : "no") << "\n";
                    check(! pictureLost, "a stream switch never drops the picture (connected stays, the counters keep going)");
                    check(worstGapMs < 400, "no visible hole in the frames across the switch (" + String(worstGapMs) + " ms worst)");
                    check(! r.status().switching && r.status().fullStream, "the full stream took over");
                    {
                        const auto d = r.status();
                        std::cout << "ndi_receiver: 30 fps sender → proxy stream arrives at " << String(proxyIn, 1) << " fps · full stream at " << String(fullIn, 1) << " fps"
                                  << " · capture " << String(d.captureMs, 1) << " ms · encode " << String(d.encodeMs, 1) << " ms · loop " << String(d.loopMs, 1) << " ms\n";
                    }
                    check(fullIn > 24.0, "the full stream carries the 30 fps source (" + String(fullIn, 1) + " fps in)");
                    check(r.status().sourceWidth == 320, "the full stream of a 320-wide sender arrives at 320");

                    // ?after=N — the frame-accurate path: every frame once, in order, with the cap at 30
                    r.configure(240, 30);
                    Thread::sleep(120);
                    juce::int64 have = r.status().frameSeq;
                    const juce::int64 firstSeq = have;
                    int pulled = 0, gaps = 0;
                    const auto t0 = Time::getMillisecondCounter();
                    while (Time::getMillisecondCounter() - t0 < 1400) {
                        MemoryBlock b;
                        const auto h = httpGet(s.port, "/frame.jpg?after=" + String(have), &b);
                        if (! h.startsWith("HTTP/1.1 200")) continue;
                        const auto seq = h.fromFirstOccurrenceOf("X-Frame-Seq: ", false, false).upToFirstOccurrenceOf("\r\n", false, false).getLargeIntValue();
                        if (seq != have + 1) ++gaps;
                        have = seq;
                        ++pulled;
                    }
                    const auto st2 = r.status();
                    std::cout << "ndi_receiver: after-chain · encoded " << (st2.frameSeq - firstSeq) << " new frames · pulled " << pulled << " · gaps " << gaps
                              << " · in " << String(st2.fps, 1) << " fps → out " << String(st2.fpsOut, 1) << " fps\n";
                    check(pulled >= 20, "the after-chain delivers the 30 fps stream frame by frame (" + String(pulled) + " in 1.4 s)");
                    check(gaps == 0, "no frame is skipped or repeated in the after-chain (" + String(gaps) + " gaps)");
                    check(st2.fpsOut > 20.0, "the encode cap at 30 passes a 30 fps source (" + String(st2.fpsOut, 1) + " fps out)");
                    // DISCONNECT keeps the receiver a few seconds, hidden: a quick re-CONNECT takes it straight back
                    r.disconnect();
                    Thread::sleep(400);
                    check(! r.status().connected && r.latestJpeg() == nullptr, "DISCONNECT takes the picture away at once");
                    const auto rc0 = Time::getMillisecondCounterHiRes();
                    r.connect(target);
                    double backAfterMs = -1.0;
                    while (Time::getMillisecondCounterHiRes() - rc0 < 3000.0) {
                        if (r.status().framesEncoded > 0) { backAfterMs = Time::getMillisecondCounterHiRes() - rc0; break; }
                        Thread::sleep(5);
                    }
                    std::cout << "ndi_receiver: re-CONNECT 0.4 s after a DISCONNECT · picture back after " << String(backAfterMs, 0) << " ms\n";
                    check(backAfterMs >= 0.0 && backAfterMs < 500.0, "a quick re-CONNECT reuses the kept receiver (" + String(backAfterMs, 0) + " ms)");
                    sending = false;
                    pump.join();
                    // and the wait times out cleanly when nothing new arrives
                    const auto tw = Time::getMillisecondCounter();
                    const auto h204 = httpGet(s.port, "/frame.jpg?after=999999");
                    const auto waited = Time::getMillisecondCounter() - tw;
                    check(h204.startsWith("HTTP/1.1 204") && waited >= 900 && waited < 2500, "?after= with no newer frame answers 204 after the second (" + String(waited) + " ms)");
                } else {
                    std::cout << "ndi_receiver: the local sender never appeared (mDNS / loopback NDI blocked here?) — receive checks skipped\n";
                }
                r.disconnect();
                sendDestroy(tx);
            }
        }
    }

    r.stop();
    check(! r.status().started, "stop() ends the finder and the frame server");

    if (failures == 0) std::cout << "ndi_receiver: ok\n";
    return failures == 0 ? 0 : 1;
}
