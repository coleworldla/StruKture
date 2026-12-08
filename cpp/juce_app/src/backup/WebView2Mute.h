// backup/WebView2Mute.h - BACKUP STRUKTURE [0.43.0]: the native backstop for the page's audio on a STANDBY computer
// (spec 1.2.6): WebView2's ICoreWebView2_8::put_IsMuted, so the window stays silent even while the page's JavaScript is
// frozen. JUCE keeps its core webview private: cmake/PatchJuceWebView2Mute.cmake adds a hook JUCE calls with it once it
// is created. Windows only (WebView2Mute_windows.cpp); the Mac stub answers false and does nothing.
//
// Message thread only. STANDBY AUDIO SILENT: muted 50 ms after a hold (after the page's 10 ms ramp), unmuted at once
// on a release; STANDBY AUDIO LIVE: never muted (BackupRoles::onGate does the timing).

#pragma once

namespace strukture::backup {

/** first thing in MainComponent::MainComponent: the hook JUCE calls with each core webview it creates */
void installWebViewHook();
/** in ~MainComponent before webView.reset(): the hook cleared, the webview released */
void releaseWebViewHook();
/** true when the webview took it (false: no webview yet, or the interface is missing) */
bool setWebViewMuted(bool muted);
/** the hook got a core webview and it has ICoreWebView2_8 */
bool webViewMuteAvailable();
/** the last mute this computer set and the webview took */
bool webViewMuted();

} // namespace strukture::backup
