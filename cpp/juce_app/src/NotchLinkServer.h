// NotchLinkServer.h - the NOTCH BRIDGE live link: the HTTP endpoint on 127.0.0.1:47910 that the "StruKture Link"
// node in a user's Notch project polls. The node's script is a small loader saved in the user's project; it fetches
// the live code from here, so the contract below is fixed - projects out in the world depend on it:
//
//   GET /notch/link.js           the live code (link_core.js) the loader runs; re-fetched every 5 s, re-run when it changes
//   GET /notch/lanes[?v=<ver>]   {version, song, lanes, bindings}; with the current version {version, unchanged: true}
//   GET /notch/transport         {playing, positionSec, loop, song, wallSec}: wallSec = the wall-clock second the position
//                                is for, the clock Notch's Date.now() reads, so the node places it whatever the request's delay
//   GET /notch/hello?c=&t=&...   the node's heartbeat, once a second (a GET: an NFetch POST crashed NotchRenderNodeCLI)
//   GET /notch/status            what the panel's status strip shows
//
// The page pushes what is served (setCode, setLanes, setTransport); between transport pushes the position runs on from
// the last one at its rate, wrapping a loop. Loopback only, one short-lived thread per request.
//
// TEST LIVE is `live` (in /notch/transport): off, the server keeps listening and the node lets go of Notch. A node
// whose port vanished would wait two seconds for every refused read while Notch is paused (Windows retries a refused
// loopback connect), so StruKture keeps the port and says "off" instead of closing it.

#pragma once

#include <juce_core/juce_core.h>

#include <atomic>
#include <functional>
#include <map>
#include <memory>

namespace strukture::notch {

class NotchLinkServer
{
public:
    static constexpr int kDefaultPort = 47910;

    NotchLinkServer();
    ~NotchLinkServer();

    // 127.0.0.1 only. Port 0 takes any free port (tests); the node in Notch only knows 47910.
    bool start(int port, juce::String& error);
    void stop();
    bool isRunning() const;
    int port() const;

    void setCode(const juce::String& linkCoreJs);
    // `bodyJson` is the whole /notch/lanes answer ({version, song, lanes, bindings}); `version` its version string
    void setLanes(const juce::String& bodyJson, const juce::String& version);
    // { positionSec, playing, rate, loopEnabled, loopStartSec, loopEndSec, durationSec, song: { id, name } }
    void setTransport(const juce::var& transport);
    // TEST LIVE: on, the node follows the playhead and plays the lanes; off, it leaves Notch alone (the port stays open)
    void setLive(bool on);
    bool isLive() const;

    // { running, live, port, error, lanesVersion, served: { lanes, transport, code, hello, status }, lastRequestAgoSec,
    //   transportAgoSec, notch: { connected, paused, secondsAgo, composition, applied, missing, fps, err, rate, jumps, version, notch, ... } }
    // connected: a heartbeat in the last 3 s, or - Notch paused, when the node only reads the playhead - a read of it
    juce::var status() const;
    // the HTTP answer for one request head (tests drive this directly)
    juce::MemoryBlock respond(const juce::String& requestHead);

    // clocks, replaceable in tests: the wall clock in seconds since 1970 (as Date.now() / 1000) and a monotonic clock in seconds
    std::function<double()> wallClock;
    std::function<double()> monoClock;

    // where StruKture's playhead is at monotonic second `mono`, from the last push (the loop wrapped, held at the ends)
    double positionAt(double mono) const;

private:
    class Listener;
    void serve(juce::StreamingSocket& connection);
    juce::var transportVar() const;
    juce::var helloVar(double mono) const;

    mutable juce::CriticalSection lock;
    std::unique_ptr<Listener> listener;
    juce::String error;
    int boundPort = 0;

    juce::String code;
    juce::String lanesBody, lanesVersion;

    // the last transport push
    double anchorPosition = 0.0, anchorMono = 0.0, rate = 1.0, duration = 0.0, loopStart = 0.0, loopEnd = 0.0;
    bool playing = false, looping = false, hasTransport = false, live = true;
    juce::var song;

    juce::var hello;
    double helloMono = -1.0, lastRequestMono = -1.0, nodeReadMono = -1.0;
    std::map<juce::String, int> served;
    std::atomic<int> inFlight { 0 };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NotchLinkServer)
};

} // namespace strukture::notch
