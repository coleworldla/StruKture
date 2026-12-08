// backup/HostSupport.h - BACKUP STRUKTURE [0.43.0]: what the host does for a computer that may have to take over with
// its window hidden or the lid half shut (spec 1.7, D13, G4).
//
// - applyWebViewBackgroundArgs(): in JUCEApplication::initialise, before the first WebView exists, when backup.json says
//   BACKUP is on: --disable-background-timer-throttling --disable-renderer-backgrounding
//   --disable-backgrounding-occluded-windows appended to WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS (a value already set is
//   kept), so a hidden or minimised STANDBY's page keeps its full frame rate. It applies only to a WebView made after it:
//   BACKUP switched on later needs one restart (Settings > BACKUP > Window speed says so).
// - keepAwake(): SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) on the message thread while BACKUP is on.
// Windows only; the Mac stub does nothing.

#pragma once

namespace strukture::backup {

/** true when the arguments are set for this run's WebView (call it once, before the window) */
bool applyWebViewBackgroundArgs();
/** whether applyWebViewBackgroundArgs set them in this run */
bool webViewBackgroundArgsApplied();
/** message thread: keep the computer from sleeping while BACKUP is on (false lets it sleep again) */
void keepAwake(bool on);

} // namespace strukture::backup
