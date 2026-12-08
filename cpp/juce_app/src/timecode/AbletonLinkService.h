#pragma once

// Ableton Link in StruKture: a peer in the Link session on the local network (Serato DJ Pro,
// Traktor, Ableton Live, Resolume, TouchDesigner ...).
//
// - FOLLOW: StruKture only listens - the session's tempo, beat and phase, how many apps are in it,
//   and (with start/stop sync) whether the session plays. It never changes the session, so joining
//   one never moves anybody's tempo. DECK SYNC > MIX takes the DJ software's tempo from it.
// - LEAD: StruKture's playing song is the session's clock: its tempo (the BPM / BEAT GRID at the
//   playhead x the playback rate), its bars (beat 0 = a downbeat, quantum 4) and its play / stop.
//
// The interface is plain C++ so that only AbletonLinkService.cpp sees Link and its Asio. Built
// without Link (STRUKTURE_ENABLE_ABLETON_LINK=OFF) it compiles to a stub that says so.

#include <cstdint>
#include <memory>
#include <string>

namespace strukture::timecode
{

class AbletonLinkService
{
public:
    struct Config
    {
        bool enabled = false;
        // true: StruKture sets the session's tempo and beat (LEAD); false: it only listens (FOLLOW)
        bool lead = false;
        bool startStopSync = false;
        // beats a bar: the phase every peer shares
        double quantum = 4.0;
    };

    struct State
    {
        bool built = false;
        bool enabled = false;
        bool lead = false;
        bool startStopSync = false;
        int peers = 0;
        double tempo = 120.0;
        // this peer's beat on the session timeline now, and its phase in the bar (0 .. quantum)
        double beat = 0.0;
        double phase = 0.0;
        double quantum = 4.0;
        bool playing = false;
        // Link's clock (microseconds) when the state was read
        int64_t micros = 0;
        // LEAD: the last thing done to the session ("tempo 128.00", "beat moved 12 ms" ...)
        std::string lastLead;
    };

    struct Lead
    {
        // StruKture's tempo now (BPM) and the bar beat its playhead was on `ageMs` ago (0 = a downbeat)
        double tempo = 120.0;
        double beat = 0.0;
        double ageMs = 0.0;
        bool playing = false;
        // false (paused): only the tempo and the play state are shared; the beat is left alone
        bool alignBeat = true;
        // move the session's beat only when it is this far off (ms) - small jitter never re-maps it
        double toleranceMs = 8.0;
    };

    AbletonLinkService();
    ~AbletonLinkService();
    AbletonLinkService(const AbletonLinkService&) = delete;
    AbletonLinkService& operator=(const AbletonLinkService&) = delete;

    // This build carries Ableton Link.
    static bool builtWithLink() noexcept;
    // The Link release it was built from ("Link-4.1"), "" without Link.
    static std::string linkVersion();

    void configure(const Config& config);
    Config config() const;
    State state() const;

    // LEAD: share StruKture's tempo, bar beat and play state. Ignored unless enabled in LEAD.
    State lead(const Lead& lead);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace strukture::timecode
