# Mutes the WebView2 of a STANDBY computer (BACKUP STRUKTURE, 0.43.0).
#
# JUCE keeps its ICoreWebView2 private, so the app cannot call ICoreWebView2_8::put_IsMuted. This patch declares a hook
# in JUCE's WebView2 source (juce::struktureWebView2Created, null until the app installs it) and calls it with each core
# webview JUCE creates; the app's src/backup/WebView2Mute_windows.cpp installs the hook and keeps the interface. Marker
# STRUKTURE_WEBVIEW2_MUTE. Nothing else in JUCE changes: with no hook installed it is JUCE as it was.
#
# Usage (idempotent): cmake -P PatchJuceWebView2Mute.cmake <juce-source-dir>
#   CMakeLists.txt runs it with execute_process after FetchContent_MakeAvailable(JUCE), so a populated tree gets it on
#   its next configure and says "already applied" on every one after. A changed JUCE source (an anchor gone) fails the
#   configure before anything is written.
#
# Line endings [X11]: a populated JUCE tree has CRLF. Both anchors are found line-ending safe - the namespace by a regex
# that allows the \r, the webview line on its own text - and what is inserted takes the file's own line ending. On
# Windows file(READ) is text mode (CRLF arrives as LF) and file(WRITE) writes LF as CRLF; elsewhere both are byte for
# byte - the file keeps its endings either way.

if(NOT CMAKE_ARGV3)
    message(FATAL_ERROR "usage: cmake -P PatchJuceWebView2Mute.cmake <juce-source-dir>")
endif()
set(_file "${CMAKE_ARGV3}/modules/juce_gui_extra/native/juce_WebBrowserComponent_windows.cpp")
if(NOT EXISTS "${_file}")
    message(FATAL_ERROR "JUCE WebView2 source not found: ${_file}")
endif()

file(READ "${_file}" _src)
string(FIND "${_src}" "STRUKTURE_WEBVIEW2_MUTE" _already)
if(NOT _already EQUAL -1)
    message(STATUS "JUCE WebView2 mute hook already applied")
    return()
endif()

# anchor 1: the file's "namespace juce" line and the "{" line after it (the hook variable goes at the top of the namespace)
string(REGEX MATCH "(^|\n)namespace juce\r?\n{\r?\n" _namespace "${_src}")
if(_namespace STREQUAL "")
    message(FATAL_ERROR "JUCE WebView2 source changed: the 'namespace juce' anchor for the mute patch was not found")
endif()
# anchor 2: where JUCE takes its ICoreWebView2 from the controller (the MIDI permission patch's anchor too)
set(_anchor "controller->get_CoreWebView2 (weakThis->webView.resetAndGetPointerAddress());")
string(FIND "${_src}" "${_anchor}" _webview)
if(_webview EQUAL -1)
    message(FATAL_ERROR "JUCE WebView2 source changed: the core webview anchor for the mute patch was not found")
endif()

if(_namespace MATCHES "\r")
    set(_nl "\r\n")
else()
    set(_nl "\n")
endif()

set(_hook "// STRUKTURE_WEBVIEW2_MUTE: StruKture keeps the core webview to mute it while the computer stands by (BACKUP)${_nl}")
string(APPEND _hook "extern std::atomic<void (*) (void*)> struktureWebView2Created;${_nl}")
string(APPEND _hook "std::atomic<void (*) (void*)> struktureWebView2Created { nullptr };${_nl}")

set(_call "${_nl}${_nl}                                // STRUKTURE_WEBVIEW2_MUTE: the app's hook gets the core webview (its IsMuted)")
string(APPEND _call "${_nl}                                if (weakThis->webView != nullptr)")
string(APPEND _call "${_nl}                                    if (auto* hook = struktureWebView2Created.load())")
string(APPEND _call "${_nl}                                        hook (static_cast<ICoreWebView2*> (weakThis->webView));")

# the second insertion first (it lies after the first, so the first's offset stays good)
string(LENGTH "${_anchor}" _anchorLength)
math(EXPR _afterAnchor "${_webview} + ${_anchorLength}")
string(SUBSTRING "${_src}" 0 ${_afterAnchor} _head)
string(SUBSTRING "${_src}" ${_afterAnchor} -1 _tail)
set(_src "${_head}${_call}${_tail}")

string(FIND "${_src}" "${_namespace}" _nsAt)
string(LENGTH "${_namespace}" _nsLength)
math(EXPR _afterNamespace "${_nsAt} + ${_nsLength}")
string(SUBSTRING "${_src}" 0 ${_afterNamespace} _head)
string(SUBSTRING "${_src}" ${_afterNamespace} -1 _tail)
set(_src "${_head}${_hook}${_tail}")

file(WRITE "${_file}" "${_src}")
message(STATUS "JUCE WebView2 mute hook applied to ${_file}")
