// backup/HostSupport_stub.cpp - every platform but Windows: no WebView2 arguments, no execution state. [0.43.0]

#include "backup/HostSupport.h"

namespace strukture::backup {

bool applyWebViewBackgroundArgs() { return false; }
bool webViewBackgroundArgsApplied() { return false; }
void keepAwake(bool on) { (void) on; }

} // namespace strukture::backup
