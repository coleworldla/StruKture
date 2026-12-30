// backup/BackupRoles.cpp - G5, the two-way roles (spec 1.2.3, 1.2.5, 1.2.6). [0.43.0]
//
// The page's wishes (Link LEAD, the UNREAL BRIDGE's TEST LIVE and beacon, NOTCH BRIDGE's TEST LIVE) are remembered as
// they come, on the message thread, and what reaches each service is that wish under the gate: a STANDBY computer only
// follows. onGate runs on the thread that moved the gate (the peer's) and posts the re-apply to the message thread, where
// those services are driven from; each has its backstop in force already (the Resolume worker's hold flag, the page's
// own holds). The WebView2 mute follows the gate too: muted 50 ms after a hold under STANDBY AUDIO SILENT (after the
// page's 10 ms ramp), unmuted at once on a release.

#include "backup/BackupRoles.h"

#include "backup/WebView2Mute.h"
#include "NotchLinkServer.h"
#include "ResolumeTimelineService.h"
#include "timecode/TimecodeEngineManager.h"

#include <juce_events/juce_events.h>

#include <mutex>

namespace strukture::backup {

namespace {
constexpr int kMuteAfterHoldMs = 50;   // Limits::muteAfterHoldMs
}

struct BackupRoles::State {
    std::mutex lock;   // everything below: attach / detach and the wishes on the message thread, onGate on the peer's
    OutputGate* gate = nullptr;
    timecode::TimecodeEngineManager* tc = nullptr;
    timecode::AbletonLinkService* link = nullptr;
    ResolumeTimelineService* resolume = nullptr;
    notch::NotchLinkServer* notch = nullptr;
    std::function<void(std::function<void()>)> onMessageThread;
    int listener = 0;
    /** cleared by detach(): a callback posted before it finds it false and touches nothing */
    std::shared_ptr<std::atomic<bool>> attached;

    // the page's wishes, as last asked for (have*Wish: asked at all - a service the page never set is left as it is)
    bool haveLinkWish = false;
    timecode::AbletonLinkService::Config linkWish;
    /** a bridge a program connects to, and what the page last asked of it: the UNREAL BRIDGE, the BLENDER BRIDGE [0.72.0] */
    struct Bridge { unreal::UnrealBridgeServer* server = nullptr; bool haveWish = false, live = false, beacon = true; };
    enum { kUnreal, kBlender, kBridges };
    Bridge bridges[kBridges];
    bool notchLive = false, notchHeldOff = false;   // notchHeldOff: TEST LIVE is off because of the hold
    /** [36] this computer stood by for a LIVE one: at the next release its own TEST LIVE wishes are history (D4: TEST
     *  LIVE follows the LIVE computer's state, which the page's promote step applies) */
    bool standingBy = false;

    bool rolesHeld() const { return gate != nullptr && gate->holds(OutPath::roles); }

    /** the message thread: every service to its wish under the gate as it is now (latest wins - a hold and a release
     *  posted in a row leave the release's state), and the WebView mute. The services are called with no lock held
     *  (an UNREAL reconfigure writes its token file): only the message thread writes the wishes and the pointers. */
    void apply(const std::shared_ptr<std::atomic<bool>>& alive) {
        std::function<void(std::function<void()>)> post;
        timecode::AbletonLinkService* linkNow = nullptr;
        ResolumeTimelineService* resolumeNow = nullptr;
        unreal::UnrealBridgeServer* servers[kBridges] = {};
        notch::NotchLinkServer* notchNow = nullptr;
        bool held = false, muteWanted = false, forget = false;
        {
            std::lock_guard<std::mutex> g(lock);
            if (gate == nullptr) return;
            held = rolesHeld();
            muteWanted = gate->held() && ! gate->standbyAudioLive();
            forget = standingBy && ! held;
            if (forget) standingBy = false;
            post = onMessageThread;
            linkNow = link;
            resolumeNow = resolume;
            for (int i = 0; i < kBridges; ++i) servers[i] = bridges[i].server;
            notchNow = notch;
        }
        if (forget) {
            // released after standing by: the wishes this computer had before are not the show's (the beacon is its own)
            for (auto& b : bridges) b.live = false;
            notchLive = false;
            notchHeldOff = false;
        }

        // Ableton Link: FOLLOW while held (never LEAD), the wish back on a release. A wish never sent is the service's own
        // config (its LEAD unreduced: nothing has reduced it yet)
        if (linkNow != nullptr) {
            const auto now = linkNow->config();
            if (! haveLinkWish && held && now.lead) { linkWish = now; haveLinkWish = true; }
            if (haveLinkWish) {
                auto effective = linkWish;
                effective.lead = linkWish.lead && ! held;
                if (now.enabled != effective.enabled || now.lead != effective.lead) linkNow->configure(effective);
            }
        }
        // the UNREAL and BLENDER bridges: TEST LIVE and the beacon off while held ("bridge" is the cause the bridge's LOG names)
        for (int i = 0; i < kBridges; ++i) {
            auto* server = servers[i];
            auto& wish = bridges[i];
            if (server == nullptr || ! server->isRunning()) continue;
            auto cfg = server->config();
            if (! wish.haveWish) { wish.live = server->isLive(); wish.beacon = cfg.beacon; wish.haveWish = true; }
            const bool live = wish.live && ! held, beacon = wish.beacon && ! held;
            if (server->isLive() != live || cfg.beacon != beacon) {
                cfg.live = live;
                cfg.beacon = beacon;
                cfg.liveCause = "bridge";
                server->reconfigure(cfg);
            }
        }
        // NOTCH BRIDGE: TEST LIVE off while held, and on again at a release only where the hold is what switched it off
        // (NOTCH BRIDGE's own STOP switches it off without asking here)
        if (notchNow != nullptr) {
            if (held) {
                if (notchNow->isLive()) { notchLive = true; notchHeldOff = true; notchNow->setLive(false); }
            } else if (notchHeldOff) {
                notchHeldOff = false;
                if (notchLive) notchNow->setLive(true);
            }
        }
        // Resolume LIVE: handed over without a restore (the worker already writes nothing - its hold flag); the computer
        // taking over arms with ADOPT. A release arms nothing: the page's promote step does.
        if (resolumeNow != nullptr && held && resolumeNow->isArmed()) resolumeNow->handOver();

        // the WebView mute: unmuted at once, muted a moment after the hold (after the page's own 10 ms ramp to 0)
        if (! muteWanted) { setWebViewMuted(false); return; }
        if (juce::MessageManager::getInstanceWithoutCreating() == nullptr || ! post) { setWebViewMuted(true); return; }
        juce::Timer::callAfterDelay(kMuteAfterHoldMs, [this, alive, post] {
            post([this, alive] {
                if (! *alive) return;
                bool still = false;
                {
                    std::lock_guard<std::mutex> g(lock);
                    still = gate != nullptr && gate->held() && ! gate->standbyAudioLive();
                }
                if (still) setWebViewMuted(true);
            });
        });
    }
};

BackupRoles::BackupRoles() : st(std::make_unique<State>()) {}

BackupRoles::~BackupRoles() { detach(); }

void BackupRoles::attach(OutputGate& gate, timecode::TimecodeEngineManager& tc, timecode::AbletonLinkService& link,
                         ResolumeTimelineService& resolume, unreal::UnrealBridgeServer& unreal, notch::NotchLinkServer& notch,
                         std::function<void(std::function<void()>)> onMessageThread, unreal::UnrealBridgeServer* blender) {
    detach();
    {
        std::lock_guard<std::mutex> g(st->lock);
        st->gate = &gate;
        st->tc = &tc;
        st->link = &link;
        st->resolume = &resolume;
        st->bridges[State::kUnreal].server = &unreal;
        st->bridges[State::kBlender].server = blender;
        st->notch = &notch;
        st->onMessageThread = std::move(onMessageThread);
        st->attached = std::make_shared<std::atomic<bool>>(true);
    }
    const int listener = gate.addListener([this](bool held, juce::int64 generation) { onGate(held, generation); });
    {
        std::lock_guard<std::mutex> g(st->lock);
        st->listener = listener;
    }
    // a computer held from its first instant (BACKUP on at boot) wants its page silent before the webview exists: the
    // mute is remembered and taken by the webview the moment JUCE creates it
    if (gate.held() && ! gate.standbyAudioLive()) setWebViewMuted(true);
}

void BackupRoles::detach() {
    OutputGate* gate = nullptr;
    int listener = 0;
    {
        std::lock_guard<std::mutex> g(st->lock);
        if (st->attached != nullptr) st->attached->store(false);
        st->attached.reset();
        gate = st->gate;
        listener = st->listener;
        st->listener = 0;
        st->gate = nullptr;
        st->tc = nullptr;
        st->link = nullptr;
        st->resolume = nullptr;
        for (auto& b : st->bridges) b.server = nullptr;
        st->notch = nullptr;
        st->onMessageThread = {};
    }
    if (gate != nullptr && listener != 0) gate->removeListener(listener);
}

timecode::AbletonLinkService::Config BackupRoles::effectiveLink(const timecode::AbletonLinkService::Config& requested) {
    std::lock_guard<std::mutex> g(st->lock);
    st->linkWish = requested;
    st->haveLinkWish = true;
    auto effective = requested;
    if (st->rolesHeld()) effective.lead = false;   // FOLLOW: a STANDBY computer never moves the session
    return effective;
}

bool BackupRoles::linkLeadAllowed() const {
    std::lock_guard<std::mutex> g(st->lock);
    return ! st->rolesHeld();
}

namespace {
    /** the wish remembered; while held, what runs is neither live nor heard: the program finds and follows the LIVE
     *  computer only, this one keeps its sessions and says nothing */
    template <typename Bridge> unreal::BridgeConfig effectiveBridge(Bridge& b, const unreal::BridgeConfig& requested, bool held) {
        b.live = requested.live;
        b.beacon = requested.beacon;
        b.haveWish = true;
        auto effective = requested;
        if (held) { effective.live = false; effective.beacon = false; }
        return effective;
    }
    template <typename Bridge> bool bridgeLiveAllowed(Bridge& b, bool requestedOn, bool held) {
        if (! b.haveWish && b.server != nullptr) b.beacon = b.server->config().beacon;
        b.live = requestedOn;
        b.haveWish = true;
        return requestedOn && ! held;
    }
}

unreal::BridgeConfig BackupRoles::effectiveUnreal(const unreal::BridgeConfig& requested) {
    std::lock_guard<std::mutex> g(st->lock);
    return effectiveBridge(st->bridges[State::kUnreal], requested, st->rolesHeld());
}

bool BackupRoles::unrealLiveAllowed(bool requestedOn) {
    std::lock_guard<std::mutex> g(st->lock);
    return bridgeLiveAllowed(st->bridges[State::kUnreal], requestedOn, st->rolesHeld());
}

unreal::BridgeConfig BackupRoles::effectiveBlender(const unreal::BridgeConfig& requested) {
    std::lock_guard<std::mutex> g(st->lock);
    return effectiveBridge(st->bridges[State::kBlender], requested, st->rolesHeld());
}

bool BackupRoles::blenderLiveAllowed(bool requestedOn) {
    std::lock_guard<std::mutex> g(st->lock);
    return bridgeLiveAllowed(st->bridges[State::kBlender], requestedOn, st->rolesHeld());
}

bool BackupRoles::notchLiveAllowed(bool requestedOn) {
    std::lock_guard<std::mutex> g(st->lock);
    const bool allowed = requestedOn && ! st->rolesHeld();
    st->notchLive = requestedOn;
    st->notchHeldOff = requestedOn && ! allowed;
    return allowed;
}

juce::var BackupRoles::resolumeArm(bool on, bool adopt) {
    ResolumeTimelineService* resolume = nullptr;
    OutputGate* gate = nullptr;
    bool held = false;
    {
        std::lock_guard<std::mutex> g(st->lock);
        resolume = st->resolume;
        gate = st->gate;
        held = st->rolesHeld();
    }
    if (resolume == nullptr) return {};
    if (on && held) {
        // LIVE ON is the LIVE computer's: refused, with the state as it is (LIVE OFF is always allowed)
        gate->countHeld(OutPath::roles);
        auto snapshot = resolume->snapshot(false);
        if (auto* o = snapshot.getDynamicObject()) {
            o->setProperty("ok", false);
            o->setProperty("held", "standby");
            o->setProperty("error", standbyError("Resolume LIVE"));
        }
        return snapshot;
    }
    return resolume->arm(on, on && adopt);
}

bool BackupRoles::jobsAllowed() const {
    std::lock_guard<std::mutex> g(st->lock);
    return ! st->rolesHeld();
}

void BackupRoles::forgetLiveWishes() {
    std::lock_guard<std::mutex> g(st->lock);
    st->standingBy = true;
}

juce::String BackupRoles::standbyError(const char* what) const {
    return juce::String::fromUTF8("STANDBY \xe2\x80\x94 ") + juce::String::fromUTF8(what) + " runs on the LIVE computer";
}

void BackupRoles::onGate(bool held, juce::int64 generation) {
    juce::ignoreUnused(held, generation);   // apply() reads the gate as it is when it runs: the latest change wins
    std::function<void(std::function<void()>)> post;
    std::shared_ptr<std::atomic<bool>> alive;
    {
        std::lock_guard<std::mutex> g(st->lock);
        post = st->onMessageThread;
        alive = st->attached;
    }
    if (alive == nullptr || ! post) return;
    // the peer thread: Link, Unreal, Notch, Resolume and the mute are the message thread's; their backstops hold already
    post([this, alive] {
        if (*alive) st->apply(alive);
    });
}

} // namespace strukture::backup
