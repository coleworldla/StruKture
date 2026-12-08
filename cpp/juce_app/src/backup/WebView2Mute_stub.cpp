// backup/WebView2Mute_stub.cpp - every other platform: no WebView2, nothing to mute. [0.43.0]
//
// The Mac's page audio is held by the page's own gain nodes (H2) alone; the status says muteAvailable null there.

#include "backup/WebView2Mute.h"

namespace strukture::backup {

void installWebViewHook() {}
void releaseWebViewHook() {}
bool setWebViewMuted(bool muted) { (void) muted; return false; }
bool webViewMuteAvailable() { return false; }
bool webViewMuted() { return false; }

} // namespace strukture::backup
