// backup/WebView2Mute_windows.cpp - the WebView2 mute on Windows. [0.43.0]
//
// JUCE keeps its ICoreWebView2 private. cmake/PatchJuceWebView2Mute.cmake adds a hook to JUCE's WebView2 source
// (juce::struktureWebView2Created) that JUCE calls with each core webview it creates, on the message thread, right after
// it takes it from the controller. The hook keeps the webview's ICoreWebView2_8 (IsMuted, in the SDK this build uses):
// setWebViewMuted is then one put_IsMuted - the page goes silent even while its JavaScript is frozen.
//
// Message thread only (the hook runs where JUCE creates the webview; BackupRoles posts the mute there). The mute asked
// for before the webview exists is remembered and applied the moment it does - a computer held at boot.

#include "backup/WebView2Mute.h"

#ifndef NOMINMAX
 #define NOMINMAX
#endif
#include <windows.h>
#include <wrl/client.h>
#include <WebView2.h>

#include <atomic>

namespace juce {
// defined by the patch in modules/juce_gui_extra/native/juce_WebBrowserComponent_windows.cpp (STRUKTURE_WEBVIEW2_MUTE)
extern std::atomic<void (*) (void*)> struktureWebView2Created;
}

namespace strukture::backup {

namespace {
Microsoft::WRL::ComPtr<ICoreWebView2_8> webView;   // the message thread's; a re-created webview replaces it
bool wantMuted = false;                              // what this computer wants, for a webview created later too
std::atomic<bool> available { false };
std::atomic<bool> mutedNow { false };

bool apply() {
    if (! webView) return false;
    if (FAILED(webView->put_IsMuted(wantMuted ? TRUE : FALSE))) return false;
    mutedNow.store(wantMuted);
    return true;
}

// JUCE's hook: a new core webview (nullptr never comes; a failed QueryInterface leaves the mute unavailable)
void webViewCreated(void* core) {
    webView.Reset();
    available.store(false);
    mutedNow.store(false);
    if (core == nullptr) return;
    auto* created = static_cast<ICoreWebView2*>(core);
    if (FAILED(created->QueryInterface(IID_PPV_ARGS(webView.ReleaseAndGetAddressOf())))) {
        webView.Reset();
        return;
    }
    available.store(true);
    if (wantMuted) apply();
}
} // namespace

void installWebViewHook() {
    juce::struktureWebView2Created.store(&webViewCreated);
}

void releaseWebViewHook() {
    juce::struktureWebView2Created.store(nullptr);
    webView.Reset();
    available.store(false);
    mutedNow.store(false);
}

bool setWebViewMuted(bool muted) {
    wantMuted = muted;
    return apply();
}

bool webViewMuteAvailable() { return available.load(); }

bool webViewMuted() { return mutedNow.load(); }

} // namespace strukture::backup
