# Grants Web MIDI to the bundled UI inside JUCE's WebView2 wrapper.
#
# JUCE's WebBrowserComponent (Windows / WebView2) never handles
# ICoreWebView2::PermissionRequested, and WebView2 has no built-in prompt UI, so
# navigator.requestMIDIAccess() is silently denied and MIDI learn cannot see
# controllers such as the APC mini. This script inserts a PermissionRequested
# handler that allows MIDI for pages served from the app's own `juce://` origin.
#
# Usage (idempotent): cmake -P PatchJuceWebView2Midi.cmake <juce-source-dir>
#   FetchContent runs it as PATCH_COMMAND at population; it can also be run by
#   hand against an already-populated build tree.

if(NOT CMAKE_ARGV3)
    message(FATAL_ERROR "usage: cmake -P PatchJuceWebView2Midi.cmake <juce-source-dir>")
endif()
set(_file "${CMAKE_ARGV3}/modules/juce_gui_extra/native/juce_WebBrowserComponent_windows.cpp")
if(NOT EXISTS "${_file}")
    message(FATAL_ERROR "JUCE WebView2 source not found: ${_file}")
endif()

file(READ "${_file}" _src)
string(FIND "${_src}" "STRUKTURE_WEBVIEW2_MIDI" _already)
if(NOT _already EQUAL -1)
    string(FIND "${_src}" "COREWEBVIEW2_PERMISSION_KIND_MICROPHONE" _mic)
    if(NOT _mic EQUAL -1)
        message(STATUS "JUCE WebView2 permission patch already applied")
        return()
    endif()
    # an older build tree carries the MIDI-only patch: widen its condition to the microphone as well
    # (getUserMedia hung forever without it, so audio output devices could not be listed or picked)
    set(_old "if (ownOrigin && (kind == COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES
                                                              || kind == COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION))")
    set(_new "if (ownOrigin && (kind == COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES
                                                              || kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                                                              || kind == COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION))")
    string(FIND "${_src}" "${_old}" _oldpos)
    if(_oldpos EQUAL -1)
        message(FATAL_ERROR "JUCE WebView2 permission patch: an older patch is present but its condition was not found")
    endif()
    string(REPLACE "${_old}" "${_new}" _src "${_src}")
    file(WRITE "${_file}" "${_src}")
    message(STATUS "JUCE WebView2 permission patch upgraded (microphone added) in ${_file}")
    return()
endif()

set(_anchor "controller->get_CoreWebView2 (weakThis->webView.resetAndGetPointerAddress());")
string(FIND "${_src}" "${_anchor}" _pos)
if(_pos EQUAL -1)
    message(FATAL_ERROR "JUCE WebView2 source changed: anchor line for the MIDI permission patch not found")
endif()

set(_patch "${_anchor}

                                // STRUKTURE_WEBVIEW2_MIDI: WebView2 has no permission prompt UI and JUCE does not
                                // handle PermissionRequested, so Web MIDI would be denied. Allow it for the app's
                                // own juce:// origin (MIDI learn / MIDI out in the StruKture UI).
                                if (weakThis->webView != nullptr)
                                {
                                    EventRegistrationToken permissionToken {};
                                    weakThis->webView->add_PermissionRequested (Callback<ICoreWebView2PermissionRequestedEventHandler> (
                                        [] (ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT
                                        {
                                            COREWEBVIEW2_PERMISSION_KIND kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                                            args->get_PermissionKind (&kind);

                                            LPWSTR uri = nullptr;
                                            const bool ownOrigin = args->get_Uri (&uri) == S_OK && uri != nullptr
                                                                && String (uri).startsWithIgnoreCase (\"juce://\");
                                            if (uri != nullptr)
                                                CoTaskMemFree (uri);

                                            // MIDI for learn / MIDI out; microphone so the LIVE panel can open a
                                            // hardware input through getUserMedia as well as the native tap.
                                            if (ownOrigin && (kind == COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES
                                                              || kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                                                              || kind == COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION))
                                                args->put_State (COREWEBVIEW2_PERMISSION_STATE_ALLOW);

                                            return S_OK;
                                        }).Get(), &permissionToken);
                                }")

string(REPLACE "${_anchor}" "${_patch}" _src "${_src}")
file(WRITE "${_file}" "${_src}")
message(STATUS "JUCE WebView2 MIDI permission patch applied to ${_file}")
