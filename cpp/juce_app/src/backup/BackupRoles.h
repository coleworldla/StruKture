// backup/BackupRoles.h - BACKUP STRUKTURE [0.43.0]: G5, the two-way roles (spec 1.2.3). A STANDBY computer takes the
// listening role everywhere a program talks back: Ableton Link FOLLOW (never LEAD), Resolume LIVE refused (and handed
// over without a restore when it is held), the UNREAL and NOTCH bridges' TEST LIVE off (the Unreal beacon too), jobs
// that write to other programs refused. DJ Link and StageLinQ are held inside TimecodeEngineManager (onGateChanged).
// FROZEN by CORE-NATIVE: the outputs builder adds private members only, inside the pimpl `State` (BackupRoles.cpp).
//
// WebBridge calls the effective* / *Allowed pieces at its call sites, on the message thread; they remember the page's
// wish, so a release re-applies it. onGate is a gate listener: it runs on the thread that moved the gate (the peer's)
// and does everything to Link, Unreal, Notch, Resolume and the WebView mute through `onMessageThread` - each service
// has its own atomic backstop already in force when the gate flips. Every callback it posts checks that the roles are
// still attached (detach() in WebBridge::prepareForShutdown), so nothing runs into a service being torn down.

#pragma once

#include <juce_core/juce_core.h>

#include "backup/OutputGate.h"
#include "timecode/AbletonLinkService.h"
#include "UnrealBridgeServer.h"

#include <functional>
#include <memory>

namespace strukture { class ResolumeTimelineService; }
namespace strukture::timecode { class TimecodeEngineManager; }
namespace strukture::notch { class NotchLinkServer; }

namespace strukture::backup {

class BackupRoles {
public:
    BackupRoles();
    ~BackupRoles();
    /** registers onGate as a gate listener - after TimecodeEngineManager::onGateChanged (spec 1.2.5) */
    void attach(OutputGate& gate, timecode::TimecodeEngineManager& tc, timecode::AbletonLinkService& link,
                ResolumeTimelineService& resolume, unreal::UnrealBridgeServer& unreal, notch::NotchLinkServer& notch,
                std::function<void(std::function<void()>)> onMessageThread,   // MessageManager::callAsync in the app
                unreal::UnrealBridgeServer* blender = nullptr);               // the BLENDER BRIDGE, held as the UNREAL one is [0.72.0]
    /** the listener removed; callbacks already posted do nothing */
    void detach();
    timecode::AbletonLinkService::Config effectiveLink(const timecode::AbletonLinkService::Config& requested);   // remembers it
    bool linkLeadAllowed() const;
    unreal::BridgeConfig effectiveUnreal(const unreal::BridgeConfig& requested);   // remembers {live, beacon}
    bool unrealLiveAllowed(bool requestedOn);
    unreal::BridgeConfig effectiveBlender(const unreal::BridgeConfig& requested);
    bool blenderLiveAllowed(bool requestedOn);
    bool notchLiveAllowed(bool requestedOn);
    juce::var resolumeArm(bool on, bool adopt);       // refused while held; on && !held -> resolume.arm(true, adopt)
    bool jobsAllowed() const;                          // !gate.holds(roles)
    /** [36] this computer stands by (any thread): NOTCH, UNREAL and BLENDER TEST LIVE are the LIVE computer's from now on, so the
     *  next release restores no TEST LIVE wish of this one's - the page's promote step switches them on from the mirrored
     *  live state (WebBridge calls it on every role change to STANDBY) */
    void forgetLiveWishes();
    juce::String standbyError(const char* what) const; // "STANDBY - <what> runs on the LIVE computer" (an em dash)
private:
    void onGate(bool held, juce::int64 generation);    // the gate listener: re-applies every effective config
    struct State;
    std::unique_ptr<State> st;
};

} // namespace strukture::backup
