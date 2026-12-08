// backup/HostSupport_windows.cpp - see the header. [0.43.0]

#ifndef NOMINMAX
 #define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
 #define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include "backup/HostSupport.h"

#include <atomic>
#include <string>

namespace strukture::backup {

namespace {
    std::atomic<bool> argsApplied { false };

    const wchar_t* const kFlags[] = {
        L"--disable-background-timer-throttling",
        L"--disable-renderer-backgrounding",
        L"--disable-backgrounding-occluded-windows",
    };
}

bool applyWebViewBackgroundArgs() {
    static const wchar_t* name = L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    std::wstring value;
    const DWORD needed = GetEnvironmentVariableW(name, nullptr, 0);
    if (needed > 0) {
        value.resize(static_cast<size_t>(needed));
        const DWORD got = GetEnvironmentVariableW(name, value.data(), needed);
        value.resize(static_cast<size_t>(got));
    }
    // a value someone set already is kept; each flag is added once
    for (const auto* flag : kFlags) {
        if (value.find(flag) != std::wstring::npos) continue;
        if (! value.empty()) value += L' ';
        value += flag;
    }
    const bool ok = SetEnvironmentVariableW(name, value.c_str()) != 0;
    argsApplied.store(ok);
    return ok;
}

bool webViewBackgroundArgsApplied() { return argsApplied.load(); }

void keepAwake(bool on) {
    SetThreadExecutionState(on ? (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) : ES_CONTINUOUS);
}

} // namespace strukture::backup
