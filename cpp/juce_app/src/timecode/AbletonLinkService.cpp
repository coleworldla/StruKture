#include "timecode/AbletonLinkService.h"

// Only this file sees Link (and its Asio): it includes nothing from JUCE, so the Windows version
// macros Link's Asio wants (set on this file by CMake) cannot meet JUCE's.

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <mutex>

#if STRUKTURE_ABLETON_LINK
#include <ableton/Link.hpp>
#endif

#ifndef STRUKTURE_ABLETON_LINK_TAG
#define STRUKTURE_ABLETON_LINK_TAG ""
#endif

namespace strukture::timecode
{

namespace
{
std::string fixed(double v, int decimals)
{
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.*f", decimals, v);
    return buf;
}

double sanitizeQuantum(double q)
{
    return std::isfinite(q) && q >= 1.0 && q <= 16.0 ? q : 4.0;
}
} // namespace

struct AbletonLinkService::Impl
{
    mutable std::mutex mutex;
    Config cfg;
    std::string lastLead;
#if STRUKTURE_ABLETON_LINK
    // made on the first enable: an unused Link costs nothing, and a disabled one sends nothing
    std::unique_ptr<ableton::Link> link;
#endif

    State stateLocked() const
    {
        State st;
        st.built = builtWithLink();
        st.enabled = cfg.enabled;
        st.lead = cfg.lead;
        st.startStopSync = cfg.startStopSync;
        st.quantum = cfg.quantum;
        st.lastLead = lastLead;
#if STRUKTURE_ABLETON_LINK
        if (link)
        {
            const auto now = link->clock().micros();
            const auto s = link->captureAppSessionState();
            st.tempo = s.tempo();
            st.beat = s.beatAtTime(now, cfg.quantum);
            st.phase = s.phaseAtTime(now, cfg.quantum);
            st.playing = s.isPlaying();
            st.peers = static_cast<int>(link->numPeers());
            st.micros = static_cast<int64_t>(now.count());
        }
#endif
        return st;
    }
};

AbletonLinkService::AbletonLinkService() : impl(std::make_unique<Impl>()) {}

AbletonLinkService::~AbletonLinkService()
{
#if STRUKTURE_ABLETON_LINK
    std::lock_guard<std::mutex> lock(impl->mutex);
    if (impl->link)
        impl->link->enable(false);
#endif
}

bool AbletonLinkService::builtWithLink() noexcept
{
#if STRUKTURE_ABLETON_LINK
    return true;
#else
    return false;
#endif
}

std::string AbletonLinkService::linkVersion()
{
    return builtWithLink() ? std::string(STRUKTURE_ABLETON_LINK_TAG) : std::string();
}

void AbletonLinkService::configure(const Config& config)
{
    std::lock_guard<std::mutex> lock(impl->mutex);
    Config next = config;
    next.quantum = sanitizeQuantum(config.quantum);
    if (next.lead != impl->cfg.lead || ! next.enabled)
        impl->lastLead.clear();
    impl->cfg = next;
#if STRUKTURE_ABLETON_LINK
    if (! impl->link && ! next.enabled)
        return;
    if (! impl->link)
        impl->link = std::make_unique<ableton::Link>(120.0);
    impl->link->enableStartStopSync(next.startStopSync);
    if (impl->link->isEnabled() != next.enabled)
        impl->link->enable(next.enabled);
#endif
}

AbletonLinkService::Config AbletonLinkService::config() const
{
    std::lock_guard<std::mutex> lock(impl->mutex);
    return impl->cfg;
}

AbletonLinkService::State AbletonLinkService::state() const
{
    std::lock_guard<std::mutex> lock(impl->mutex);
    return impl->stateLocked();
}

AbletonLinkService::State AbletonLinkService::lead(const Lead& lead)
{
    std::lock_guard<std::mutex> lock(impl->mutex);
#if STRUKTURE_ABLETON_LINK
    if (impl->link && impl->cfg.enabled && impl->cfg.lead)
    {
        auto& link = *impl->link;
        auto s = link.captureAppSessionState();
        const auto now = link.clock().micros();
        const double q = impl->cfg.quantum;
        std::string what;
        bool changed = false;
        double tempo = s.tempo();
        if (std::isfinite(lead.tempo) && lead.tempo > 0.0)
        {
            const double want = std::clamp(lead.tempo, 20.0, 999.0);
            if (std::abs(want - tempo) > 0.005)
            {
                s.setTempo(want, now);
                tempo = want;
                changed = true;
                what = "tempo " + fixed(want, 2);
            }
        }
        if (lead.alignBeat && std::isfinite(lead.beat))
        {
            // the playhead's bar beat now, compared by phase: only where in the bar is shared
            const double want = lead.beat + tempo / 60.0 * std::max(0.0, lead.ageMs) / 1000.0;
            const double have = s.beatAtTime(now, q);
            const double off = std::remainder(want - have, q);
            const double offMs = off * 60000.0 / tempo;
            if (std::abs(offMs) > std::max(1.0, lead.toleranceMs))
            {
                // Link's sanctioned way to bridge an outside clock into a session: StruKture's song
                s.forceBeatAtTime(have + off, now, q);
                changed = true;
                what += (what.empty() ? "" : " - ") + std::string("beat moved ") + fixed(offMs, 0) + " ms";
            }
        }
        if (impl->cfg.startStopSync && s.isPlaying() != lead.playing)
        {
            s.setIsPlaying(lead.playing, now);
            changed = true;
            what += (what.empty() ? "" : " - ") + std::string(lead.playing ? "play" : "stop");
        }
        if (changed)
        {
            link.commitAppSessionState(s);
            impl->lastLead = what;
        }
    }
#else
    (void) lead;
#endif
    return impl->stateLocked();
}

} // namespace strukture::timecode
