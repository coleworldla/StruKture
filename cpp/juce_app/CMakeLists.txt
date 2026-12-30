# StruKtureApp — JUCE standalone shell.
#
# Pulls JUCE 8.x via FetchContent so no submodule/manual install is required.
# The app bundles the built desktop UI (frontend/dist) as UI/, under its
# Resources/ directory on macOS and next to the executable elsewhere; the main
# component loads it in a WebBrowserComponent and exposes the audio core
# (SmpteEngine, timecode engines) to JS through the native bridge.

include(FetchContent)

set(STRUKTURE_JUCE_TAG "8.0.4" CACHE STRING "JUCE git tag to fetch")
set(STRUKTURE_APP_VERSION "0.71.0" CACHE STRING "Numeric desktop app version")
set(STRUKTURE_APP_BUILD_VERSION "227" CACHE STRING "Numeric desktop app build version")
# The user-facing version follows STRUKTURE_APP_VERSION. It used to be a CACHE default, which froze at
# whatever the build tree was first configured with — About StruKture read 0.16.0 in every later build
# (0.17.47). STRUKTURE_APP_MARKETING_VERSION_OVERRIDE shows something else when a release needs to.
set(STRUKTURE_APP_MARKETING_VERSION_OVERRIDE "" CACHE STRING "User-facing desktop app version, when it must differ from STRUKTURE_APP_VERSION")
unset(STRUKTURE_APP_MARKETING_VERSION CACHE)   # the stale entry of older build trees
if(STRUKTURE_APP_MARKETING_VERSION_OVERRIDE STREQUAL "")
    set(STRUKTURE_APP_MARKETING_VERSION "${STRUKTURE_APP_VERSION}")
else()
    set(STRUKTURE_APP_MARKETING_VERSION "${STRUKTURE_APP_MARKETING_VERSION_OVERRIDE}")
endif()
option(STRUKTURE_ENABLE_TORCH_ANALYZER "Enable optional LibTorch musical-mel analyzer" OFF)
option(STRUKTURE_ENABLE_ONNX_RUNTIME "Enable optional ONNX Runtime AnalysisNet inference" OFF)
option(STRUKTURE_ENABLE_SECTIONNET_DEV_FALLBACK
    "Embed the source-tree SectionNet path in explicit Debug builds only" OFF)
# Model weights [0.62.0]: the trained PulseNet and SectionNet weights are not part of the public source. A checkout
# that has them (STRUKTURE_MODELS_DIR) runs their tests; STRUKTURE_BUNDLE_MODELS also copies them into the app.
# scripts/package-windows.ps1 always passes OFF, so a release installer never carries them.
option(STRUKTURE_BUNDLE_MODELS
    "Bundle the PulseNet and SectionNet weights into the app - never in a public release" OFF)
set(STRUKTURE_MODELS_DIR "${CMAKE_SOURCE_DIR}/../tools/audio_training/.daemon/artifacts" CACHE PATH
    "Folder holding the trained model weights (private checkouts only)")

# Finds the one file under STRUKTURE_MODELS_DIR matching `pattern` whose SHA-256 is `sha256` (any SHA when empty).
# Sets <out_var> to its real path, or to "" when no candidate exists. Candidates that exist but none with the pinned
# SHA-256 stop the configure: the pin or the model changed.
function(strukture_find_model out_var pattern sha256)
    file(GLOB _candidates LIST_DIRECTORIES false "${STRUKTURE_MODELS_DIR}/${pattern}")
    set(${out_var} "" PARENT_SCOPE)
    if(NOT _candidates)
        return()
    endif()
    foreach(_candidate IN LISTS _candidates)
        if(sha256 STREQUAL "")
            get_filename_component(_real "${_candidate}" REALPATH)
            set(${out_var} "${_real}" PARENT_SCOPE)
            return()
        endif()
        file(SHA256 "${_candidate}" _actual)
        if(_actual STREQUAL sha256)
            get_filename_component(_real "${_candidate}" REALPATH)
            set(${out_var} "${_real}" PARENT_SCOPE)
            return()
        endif()
    endforeach()
    message(FATAL_ERROR "No model matching ${pattern} has the pinned SHA-256 ${sha256}: ${_candidates}")
endfunction()

strukture_find_model(STRUKTURE_PULSENET_SHIPPING_MODEL "pulsenet_seed31_*/realtime_values.native.json"
    "da030bb5e41d65b8f60e7d865df06a146c6ceb17fcaebd03905661a82798c0ca")
strukture_find_model(STRUKTURE_SECTIONNET_SHIPPING_MODEL "sectionnet_*/sectionnet.native.json"
    "2d48d51c772c20d85e8267fdf7f105ebc9ae579c192283209c10c736d3de2ef8")
strukture_find_model(STRUKTURE_TEST_PULSENET_ARTIFACT_FILE "pulsenet_v2_multitrack_*/realtime_values.native.json" "")
if(STRUKTURE_PULSENET_SHIPPING_MODEL)
    set(STRUKTURE_PULSENET_MODEL_PRESENT TRUE)
else()
    set(STRUKTURE_PULSENET_MODEL_PRESENT FALSE)
endif()
if(STRUKTURE_SECTIONNET_SHIPPING_MODEL)
    set(STRUKTURE_SECTIONNET_MODEL_PRESENT TRUE)
else()
    set(STRUKTURE_SECTIONNET_MODEL_PRESENT FALSE)
endif()
if(STRUKTURE_BUNDLE_MODELS AND NOT (STRUKTURE_PULSENET_MODEL_PRESENT AND STRUKTURE_SECTIONNET_MODEL_PRESENT))
    message(FATAL_ERROR "STRUKTURE_BUNDLE_MODELS is ON but the weights are not in STRUKTURE_MODELS_DIR (${STRUKTURE_MODELS_DIR})")
endif()
set(STRUKTURE_SKIPPED_MODEL_TESTS "")
# Ableton Link (DECK SYNC > ABLETON LINK), used under the GPL-2.0-or-later (StruKture itself is AGPL-3.0-or-later).
option(STRUKTURE_ENABLE_ABLETON_LINK "Build Ableton Link into the app" ON)
set(STRUKTURE_ABLETON_LINK_TAG "Link-4.1" CACHE STRING "Ableton Link git tag to fetch")
set(ONNXRUNTIME_ROOT "" CACHE PATH "Optional ONNX Runtime SDK root")
set(ASIO_SDK_PATH "" CACHE PATH "Optional path to the Steinberg ASIO SDK on Windows")
set(STRUKTURE_SYSTEM_AUDIO_USAGE_DESCRIPTION
    "StruKture captures system audio you choose for realtime music analysis.")

# Windows VERSIONINFO and Apple CFBundleVersion reject prerelease suffixes.
# Keep those fields numeric and expose the marketing prerelease string only to
# the application/UI surfaces that accept it.
if(NOT STRUKTURE_APP_VERSION MATCHES "^[0-9]+\\.[0-9]+\\.[0-9]+$")
    message(FATAL_ERROR "STRUKTURE_APP_VERSION must be numeric x.y.z (got '${STRUKTURE_APP_VERSION}')")
endif()
if(NOT STRUKTURE_APP_BUILD_VERSION MATCHES "^[0-9]+$")
    message(FATAL_ERROR "STRUKTURE_APP_BUILD_VERSION must be numeric (got '${STRUKTURE_APP_BUILD_VERSION}')")
endif()

FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        ${STRUKTURE_JUCE_TAG}
    GIT_SHALLOW    TRUE
    # Web MIDI inside the WebView2 host (see cmake/PatchJuceWebView2Midi.cmake). Idempotent, so it
    # is also safe to run by hand against an already-populated _deps/juce-src.
    PATCH_COMMAND  ${CMAKE_COMMAND} -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/PatchJuceWebView2Midi.cmake <SOURCE_DIR>
)
FetchContent_MakeAvailable(JUCE)
# BACKUP [0.43.0]: the WebView2 mute hook (cmake/PatchJuceWebView2Mute.cmake) - its own step after population, not a
# PATCH_COMMAND: that never runs again on a populated tree, and changing the declaration above could re-populate it.
# Idempotent: a tree that has it says so and is left alone.
if(WIN32)
    execute_process(
        COMMAND ${CMAKE_COMMAND} -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/PatchJuceWebView2Mute.cmake ${juce_SOURCE_DIR}
        RESULT_VARIABLE _strukture_mute_patch)
    if(NOT _strukture_mute_patch EQUAL 0)
        message(FATAL_ERROR "WebView2 mute patch failed")
    endif()
endif()

if(STRUKTURE_ENABLE_ABLETON_LINK)
    # Header-only. Populated without its own CMakeLists (its examples and tests are not ours); the
    # bundled standalone Asio comes along as the one submodule Link needs.
    FetchContent_Declare(
        ableton_link
        GIT_REPOSITORY https://github.com/Ableton/link.git
        GIT_TAG        ${STRUKTURE_ABLETON_LINK_TAG}
        GIT_SHALLOW    TRUE
        GIT_SUBMODULES modules/asio-standalone
        SOURCE_SUBDIR  strukture-no-cmake
    )
    FetchContent_MakeAvailable(ableton_link)
    include(${ableton_link_SOURCE_DIR}/AbletonLinkConfig.cmake)
    # The one file that includes Link. It includes nothing from JUCE, so the Windows version macros
    # Link's Asio wants never meet JUCE's.
    set_property(SOURCE src/timecode/AbletonLinkService.cpp APPEND PROPERTY COMPILE_DEFINITIONS
        STRUKTURE_ABLETON_LINK=1
        STRUKTURE_ABLETON_LINK_TAG="${STRUKTURE_ABLETON_LINK_TAG}")
    if(WIN32)
        set_property(SOURCE src/timecode/AbletonLinkService.cpp APPEND PROPERTY COMPILE_DEFINITIONS
            _WIN32_WINNT=0x0A00 NOMINMAX WIN32_LEAN_AND_MEAN)
    endif()
else()
    set_property(SOURCE src/timecode/AbletonLinkService.cpp APPEND PROPERTY COMPILE_DEFINITIONS
        STRUKTURE_ABLETON_LINK=0)
endif()

function(strukture_use_ableton_link target)
    if(STRUKTURE_ENABLE_ABLETON_LINK)
        target_link_libraries(${target} PRIVATE Ableton::Link)
    endif()
endfunction()

# ESSENTIA panel: Essentia (MTG-UPF) as a static library, built the way EssentiaTD builds it
# (cpp/third_party/essentia). Essentia is AGPL-3.0: a StruKture with it in may only be released as
# AGPL-3.0 with its source public - scripts/release.ps1 refuses otherwise. OFF builds the panel's
# native side without it (the panel then says Essentia is not in this build).
option(STRUKTURE_ENABLE_ESSENTIA "Build Essentia into the app (AGPL-3.0)" ON)
if(STRUKTURE_ENABLE_ESSENTIA)
    add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../third_party/essentia ${CMAKE_CURRENT_BINARY_DIR}/essentia)
    if(WIN32)
        set_property(SOURCE src/analysis/EssentiaFeatures.cpp APPEND PROPERTY COMPILE_DEFINITIONS NOMINMAX _HAS_STD_BYTE=0)
    endif()
endif()

function(strukture_use_essentia target)
    if(STRUKTURE_ENABLE_ESSENTIA)
        target_link_libraries(${target} PRIVATE strukture_essentia)
        target_compile_definitions(${target} PRIVATE STRUKTURE_ESSENTIA=1)
    else()
        target_compile_definitions(${target} PRIVATE STRUKTURE_ESSENTIA=0)
    endif()
endfunction()

if(APPLE)
    find_program(STRUKTURE_CODESIGN_EXECUTABLE NAMES codesign REQUIRED)
    find_program(STRUKTURE_XATTR_EXECUTABLE NAMES xattr REQUIRED)

    set(STRUKTURE_AUDIO_FORMAT_SUPPORT src/AudioFormatSupport.mm)
    set(STRUKTURE_NATIVE_SYSTEM_AUDIO_CAPTURE src/NativeSystemAudioCapture_mac.mm)
elseif(WIN32)
    set(STRUKTURE_AUDIO_FORMAT_SUPPORT src/AudioFormatSupport.cpp)
    set(STRUKTURE_NATIVE_SYSTEM_AUDIO_CAPTURE src/NativeSystemAudioCapture_windows.cpp)
else()
    set(STRUKTURE_AUDIO_FORMAT_SUPPORT src/AudioFormatSupport.cpp)
    set(STRUKTURE_NATIVE_SYSTEM_AUDIO_CAPTURE src/NativeSystemAudioCapture_stub.cpp)
endif()

# BACKUP STRUKTURE [0.43.0] (src/backup): the native pieces every BACKUP target shares - the gate, backup.json, the inbox,
# the peer with its wire / liveness / file parts, and the network helpers the peer needs. The platform pieces (the
# WebView2 mute, the host's browser arguments and power) are the app's only: tests take the stubs.
set(STRUKTURE_BACKUP_CORE_SOURCES
    src/backup/BackupTypes.h
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
    src/backup/BackupConfig.cpp
    src/backup/BackupConfig.h
    src/backup/BackupInbox.cpp
    src/backup/BackupInbox.h
    src/backup/BackupPeer.cpp
    src/backup/BackupPeer.h
    src/backup/BackupWire.cpp
    src/backup/BackupWire.h
    src/backup/BackupLiveness.cpp
    src/backup/BackupLiveness.h
    src/backup/BackupFiles.cpp
    src/backup/BackupFiles.h
    src/net/FnThread.h
    src/net/SocketIo.cpp
    src/net/SocketIo.h
    src/net/NetCategory.cpp
    src/net/NetCategory.h
    src/UnrealBridgeWire.cpp
    src/UnrealBridgeWire.h
    src/timecode/NetInterfaces.cpp
    src/timecode/NetInterfaces.h
)
if(WIN32)
    set(STRUKTURE_BACKUP_HOST_SOURCES
        src/backup/WebView2Mute_windows.cpp
        src/backup/HostSupport_windows.cpp)
else()
    set(STRUKTURE_BACKUP_HOST_SOURCES
        src/backup/WebView2Mute_stub.cpp
        src/backup/HostSupport_stub.cpp)
endif()

add_library(strukture_native_system_audio_capture STATIC
    src/NativeSystemAudioCapture.h
    ${STRUKTURE_NATIVE_SYSTEM_AUDIO_CAPTURE}
)
target_include_directories(strukture_native_system_audio_capture PUBLIC src)
target_compile_features(strukture_native_system_audio_capture PUBLIC cxx_std_17)
if(APPLE)
    target_link_libraries(strukture_native_system_audio_capture PUBLIC
        "-framework CoreAudio"
        "-framework Foundation"
    )
elseif(WIN32)
    target_link_libraries(strukture_native_system_audio_capture PUBLIC ole32 uuid avrt)
endif()

if(STRUKTURE_ENABLE_TORCH_ANALYZER)
    find_package(Torch QUIET)
endif()

set(STRUKTURE_ONNXRUNTIME_FOUND FALSE)
if(STRUKTURE_ENABLE_ONNX_RUNTIME)
    find_path(ONNXRUNTIME_INCLUDE_DIR
        NAMES onnxruntime_cxx_api.h
        HINTS
            "${ONNXRUNTIME_ROOT}/include"
            "$ENV{ONNXRUNTIME_ROOT}/include"
    )
    find_library(ONNXRUNTIME_LIBRARY
        NAMES onnxruntime
        HINTS
            "${ONNXRUNTIME_ROOT}/lib"
            "${ONNXRUNTIME_ROOT}/lib64"
            "$ENV{ONNXRUNTIME_ROOT}/lib"
            "$ENV{ONNXRUNTIME_ROOT}/lib64"
    )
    if(ONNXRUNTIME_INCLUDE_DIR AND ONNXRUNTIME_LIBRARY)
        set(STRUKTURE_ONNXRUNTIME_FOUND TRUE)
        message(STATUS "ONNX Runtime: ${ONNXRUNTIME_LIBRARY}")
    else()
        message(WARNING
            "STRUKTURE_ENABLE_ONNX_RUNTIME=ON but ONNX Runtime was not found. "
            "Set ONNXRUNTIME_ROOT or CMAKE_PREFIX_PATH; building with fallback diagnostics.")
    endif()
endif()

function(strukture_configure_onnx_runtime target_name)
    if(STRUKTURE_ONNXRUNTIME_FOUND)
        target_include_directories(${target_name} PRIVATE "${ONNXRUNTIME_INCLUDE_DIR}")
        target_link_libraries(${target_name} PRIVATE "${ONNXRUNTIME_LIBRARY}")
        target_compile_definitions(${target_name} PRIVATE STRUKTURE_HAS_ONNX_RUNTIME=1)
    else()
        target_compile_definitions(${target_name} PRIVATE STRUKTURE_HAS_ONNX_RUNTIME=0)
    endif()
endfunction()

juce_add_gui_app(StruKtureApp
    PRODUCT_NAME              "StruKture"
    COMPANY_NAME              "StruKture"
    ICON_BIG                  "${CMAKE_CURRENT_SOURCE_DIR}/assets/icon/strukture-1024.png"
    ICON_SMALL                "${CMAKE_CURRENT_SOURCE_DIR}/assets/icon/strukture-256.png"
    BUNDLE_ID                 "com.strukture.betav2"
    VERSION                   "${STRUKTURE_APP_VERSION}"
    BUILD_VERSION             "${STRUKTURE_APP_BUILD_VERSION}"
    NEEDS_WEB_BROWSER         TRUE
    NEEDS_WEBVIEW2            TRUE
    MICROPHONE_PERMISSION_ENABLED TRUE
    MICROPHONE_PERMISSION_TEXT "StruKture needs microphone access for live audio analysis."
    PLIST_TO_MERGE "<plist><dict><key>NSAudioCaptureUsageDescription</key><string>${STRUKTURE_SYSTEM_AUDIO_USAGE_DESCRIPTION}</string></dict></plist>"
)

if(WIN32)
    # JUCE 8.0.4 omits Info.txt from the resource generator's dependencies.
    # Regenerate VERSIONINFO when a release changes in an existing build tree.
    get_target_property(strukture_generated_sources StruKtureApp JUCE_GENERATED_SOURCES_DIRECTORY)
    get_target_property(strukture_info_file StruKtureApp JUCE_INFO_FILE)
    add_custom_command(
        OUTPUT "${strukture_generated_sources}/StruKtureApp_resources.rc"
        APPEND DEPENDS "${strukture_info_file}")
endif()

juce_generate_juce_header(StruKtureApp)

# JUCE regenerates Info.plist at configure time. Bind the permission contract
# into a compiled source so an incremental metadata change also forces the
# final link/post-build codesign sequence.
string(SHA256 STRUKTURE_SYSTEM_AUDIO_USAGE_SHA256
    "${STRUKTURE_SYSTEM_AUDIO_USAGE_DESCRIPTION}")
set_property(SOURCE src/MainComponent.cpp APPEND PROPERTY COMPILE_DEFINITIONS
    STRUKTURE_SYSTEM_AUDIO_USAGE_SHA256="${STRUKTURE_SYSTEM_AUDIO_USAGE_SHA256}")

target_sources(StruKtureApp PRIVATE
    src/Main.cpp
    src/PulseNetAppSmoke.cpp
    src/PulseNetAppSmoke.h
    src/MainComponent.cpp
    src/MainComponent.h
    src/boot/BootListener.h
    src/boot/BootProgress.h
    src/boot/SplashWaveform.h
    src/boot/SplashWindow.cpp
    src/boot/SplashWindow.h
    ${STRUKTURE_AUDIO_FORMAT_SUPPORT}
    src/AudioFormatSupport.h
    src/NativeAudioAnalyzer.cpp
    src/NativeAudioAnalyzer.h
    src/NativeAudioTransport.cpp
    src/NativeAudioTransport.h
    src/analysis/KeyDetector.cpp
    src/analysis/KeyDetector.h
    src/analysis/MapperSourceRegistry.cpp
    src/analysis/MapperSourceRegistry.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
    src/analysis/SectionNetFeatures.cpp
    src/analysis/SectionNetFeatures.h
    src/analysis/SectionNetNativeModel.cpp
    src/analysis/SectionNetNativeModel.h
    src/analysis/TempoDetector.cpp
    src/analysis/TempoDetector.h
    src/analysis/TrainedAnalysisModel.cpp
    src/analysis/TrainedAnalysisModel.h
    src/NativeEngineRuntime.cpp
    src/NativeEngineRuntime.h
    src/ResolumeTimelineService.cpp
    src/ResolumeTimelineService.h
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/TorchMusicalMelAnalyzer.cpp
    src/TorchMusicalMelAnalyzer.h
    src/NativeStemSeparator.cpp
    src/NativeStemSeparator.h
    src/LiveMixRender.cpp
    src/LiveMixRender.h
    src/NativeHelperJobService.cpp
    src/NativeHelperJobService.h
    src/NativeTimedTranscriptService.cpp
    src/NativeTimedTranscriptService.h
    src/StemArtifactPostprocessor.cpp
    src/StemArtifactPostprocessor.h
    src/OscRouter.cpp
    src/OscRouter.h
    src/InboundOscBatch.h
    src/EngineRuntimeOsc.cpp
    src/EngineRuntimeOsc.h
    src/timecode/TimecodeEngineManager.cpp
    src/timecode/NativeLtcOutput.cpp
    src/timecode/NativeLtcOutput.h
    src/timecode/LtcRenderer.h
    src/timecode/TimecodeEngineManager.h
    src/timecode/TimecodeProtocols.cpp
    src/timecode/TimecodeProtocols.h
    src/timecode/MtcTimecodeService.cpp
    src/timecode/MtcTimecodeService.h
    src/timecode/ArtnetTimecodeService.cpp
    src/timecode/ArtnetTimecodeService.h
    src/HostResolver.cpp
    src/HostResolver.h
    src/timecode/ProDjLinkService.cpp
    src/timecode/ProDjLinkService.h
    src/timecode/ProDjLinkPackets.cpp
    src/timecode/ProDjLinkPackets.h
    src/timecode/ProDjLinkDbClient.cpp
    src/timecode/ProDjLinkNfs.cpp
    src/timecode/DjLinkFileSaver.cpp
    src/timecode/ProDjLinkDbClient.h
    src/timecode/NetInterfaces.cpp
    src/timecode/NetInterfaces.h
    src/timecode/StageLinqService.cpp
    src/timecode/StageLinqService.h
    src/timecode/AbletonLinkService.cpp
    src/timecode/AbletonLinkService.h
    src/timecode/LtcDecoder.h
    src/WebBridge.cpp
    src/McpGateway.cpp
    src/OscViewerServer.cpp
    src/OscViewerServer.h
    src/WebRemoteServer.cpp
    src/WebRemoteServer.h
    src/NdiReceiver.cpp
    src/NdiReceiver.h
    src/LightActApiService.cpp
    src/LightActApiService.h
    src/LightActExportService.cpp
    src/LightActExportService.h
    src/NotchLinkServer.cpp
    src/NotchLinkServer.h
    src/NotchBridgeService.cpp
    src/NotchBridgeService.h
    src/net/FnThread.h
    src/net/SocketIo.cpp
    src/net/SocketIo.h
    src/UnrealBridgeWire.cpp
    src/UnrealBridgeWire.h
    src/UnrealBridgeServer.cpp
    src/UnrealBridgeServer.h
    src/ShotzBridgeWire.cpp
    src/ShotzBridgeWire.h
    src/ShotzBridgeServer.cpp
    src/ShotzBridgeServer.h
    src/EssentiaService.cpp
    src/EssentiaService.h
    src/analysis/EssentiaFeatures.cpp
    src/analysis/EssentiaFeatures.h
    src/ProjectPackageService.cpp
    src/ProjectPackageService.h
    src/StemEngine.cpp
    src/StemEngine.h
    src/HelperProcess.cpp
    src/HelperProcess.h
    src/NativeFileStore.cpp
    src/NativeFileStore.h
    src/MachineHealth.cpp
    src/MachineHealth.h
    src/WebBridge.h
    # BACKUP STRUKTURE [0.43.0]
    src/WebBridgeBackup.cpp
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
    src/backup/BackupTypes.h
    src/backup/BackupConfig.cpp
    src/backup/BackupConfig.h
    src/backup/BackupInbox.cpp
    src/backup/BackupInbox.h
    src/backup/BackupPeer.cpp
    src/backup/BackupPeer.h
    src/backup/BackupWire.cpp
    src/backup/BackupWire.h
    src/backup/BackupLiveness.cpp
    src/backup/BackupLiveness.h
    src/backup/BackupFiles.cpp
    src/backup/BackupFiles.h
    src/backup/BackupRoles.cpp
    src/backup/BackupRoles.h
    src/backup/WebView2Mute.h
    src/backup/HostSupport.h
    ${STRUKTURE_BACKUP_HOST_SOURCES}
    src/net/NetCategory.cpp
    src/net/NetCategory.h
)

target_include_directories(StruKtureApp PRIVATE
    src
    ${CMAKE_SOURCE_DIR}/src
)
target_compile_features(StruKtureApp PRIVATE cxx_std_17)

target_compile_definitions(StruKtureApp PRIVATE
    JUCE_WEB_BROWSER=1
    JUCE_USE_CURL=0
    JUCE_USE_MP3AUDIOFORMAT=1
    JUCE_APPLICATION_NAME_STRING="$<TARGET_PROPERTY:StruKtureApp,JUCE_PRODUCT_NAME>"
    JUCE_APPLICATION_VERSION_STRING="${STRUKTURE_APP_MARKETING_VERSION}"
    STRUKTURE_APP_BUILD_VERSION_STRING="${STRUKTURE_APP_BUILD_VERSION}"
)

if(WIN32)
    # NEEDS_WEBVIEW2 links WebView2LoaderStatic.lib from the NuGet package, so
    # JUCE must call the loader directly. Without the STATIC_LINKING flag JUCE
    # LoadLibrary()s WebView2Loader.dll at runtime and, when that DLL is not next
    # to the exe, dereferences the null result (crash in createWebViewHandle).
    target_compile_definitions(StruKtureApp PRIVATE
        JUCE_USE_WIN_WEBVIEW2=1
        JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1)
    target_link_libraries(StruKtureApp PRIVATE winhttp)
endif()

# the splash's type [0.62.0]: Manrope and Red Hat Mono (SIL OFL 1.1, assets/fonts/OFL-*.txt), embedded so the splash
# draws in the interface's fonts before the WebView has started
juce_add_binary_data(StruKtureSplashFonts
    HEADER_NAME SplashFonts.h
    NAMESPACE SplashFonts
    SOURCES
        assets/fonts/Manrope-ExtraBold.ttf
        assets/fonts/Manrope-Medium.ttf
        assets/fonts/RedHatMono-Regular.ttf)
target_link_libraries(StruKtureApp PRIVATE StruKtureSplashFonts)

strukture_use_ableton_link(StruKtureApp)
strukture_use_essentia(StruKtureApp)

if(WIN32 AND ASIO_SDK_PATH)
    target_compile_definitions(StruKtureApp PRIVATE STRUKTURE_ASIO_SDK_PATH="${ASIO_SDK_PATH}")
endif()

if(Torch_FOUND)
    target_compile_definitions(StruKtureApp PRIVATE STRUKTURE_HAS_LIBTORCH=1)
else()
    target_compile_definitions(StruKtureApp PRIVATE STRUKTURE_HAS_LIBTORCH=0)
endif()

target_link_libraries(StruKtureApp PRIVATE
    SmpteEngine
    juce::juce_audio_formats
    juce::juce_gui_extra
    juce::juce_audio_utils
    juce::juce_audio_devices
    juce::juce_cryptography
    juce::juce_osc
    juce::juce_dsp
    juce::juce_recommended_config_flags
    juce::juce_recommended_lto_flags
    juce::juce_recommended_warning_flags
)

# Release binaries must not retain compiler/linker archive paths from the
# developer machine. On macOS those paths live in STABS entries unless debug
# symbols are stripped at link time.
if(APPLE)
    target_link_options(StruKtureApp PRIVATE $<$<CONFIG:Release>:-Wl,-S>)
endif()
if(MSVC)
    target_link_options(StruKtureApp PRIVATE $<$<CONFIG:Release>:/PDBALTPATH:StruKtureBetaV2.pdb>)
endif()

if(STRUKTURE_USE_RUST_CORE)
    target_link_libraries(StruKtureApp PRIVATE strukture_rust_ffi)
    target_compile_definitions(StruKtureApp PRIVATE STRUKTURE_USE_RUST_CORE=1)
endif()

if(Torch_FOUND)
    target_link_libraries(StruKtureApp PRIVATE ${TORCH_LIBRARIES})
endif()
strukture_configure_onnx_runtime(StruKtureApp)

add_executable(test_native_audio_analyzer
    tests/test_native_audio_analyzer.cpp
    ${STRUKTURE_AUDIO_FORMAT_SUPPORT}
    src/AudioFormatSupport.h
    src/NativeAudioAnalyzer.cpp
    src/NativeAudioAnalyzer.h
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/KeyDetector.cpp
    src/analysis/KeyDetector.h
    src/analysis/MapperSourceRegistry.cpp
    src/analysis/MapperSourceRegistry.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
    src/analysis/SectionNetFeatures.cpp
    src/analysis/SectionNetFeatures.h
    src/analysis/SectionNetNativeModel.cpp
    src/analysis/SectionNetNativeModel.h
    src/analysis/TempoDetector.cpp
    src/analysis/TempoDetector.h
    src/analysis/TrainedAnalysisModel.cpp
    src/analysis/TrainedAnalysisModel.h
    src/TorchMusicalMelAnalyzer.cpp
    src/TorchMusicalMelAnalyzer.h
)
if(Torch_FOUND)
    target_compile_definitions(test_native_audio_analyzer PRIVATE STRUKTURE_HAS_LIBTORCH=1)
else()
    target_compile_definitions(test_native_audio_analyzer PRIVATE STRUKTURE_HAS_LIBTORCH=0)
endif()
target_link_libraries(test_native_audio_analyzer PRIVATE
    juce::juce_audio_formats
    juce::juce_audio_devices
    juce::juce_cryptography
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_native_audio_analyzer PRIVATE JUCE_USE_MP3AUDIOFORMAT=1)
if(Torch_FOUND)
    target_link_libraries(test_native_audio_analyzer PRIVATE ${TORCH_LIBRARIES})
endif()
strukture_configure_onnx_runtime(test_native_audio_analyzer)
add_test(NAME native_audio_analyzer COMMAND test_native_audio_analyzer)

add_executable(test_native_audio_transport
    tests/test_native_audio_transport.cpp
    ${STRUKTURE_AUDIO_FORMAT_SUPPORT}
    src/AudioFormatSupport.h
    src/NativeAudioTransport.cpp
    src/NativeAudioTransport.h
)
target_link_libraries(test_native_audio_transport PRIVATE
    juce::juce_audio_utils
    juce::juce_audio_devices
    juce::juce_audio_formats
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_native_audio_transport PRIVATE JUCE_USE_MP3AUDIOFORMAT=1)
add_test(NAME native_audio_transport COMMAND test_native_audio_transport)

add_executable(test_resolume_timeline_service
    tests/test_resolume_timeline_service.cpp
    src/ResolumeTimelineService.cpp
    src/ResolumeTimelineService.h
)
target_link_libraries(test_resolume_timeline_service PRIVATE
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
if(WIN32)
    target_link_libraries(test_resolume_timeline_service PRIVATE winhttp)
endif()
add_test(NAME resolume_timeline_service COMMAND test_resolume_timeline_service)

# LIGHTACT API: the read-only link to the LightAct on this computer, against a fake one over loopback - what it reads, answers in
# pieces, late, never or for another question, LightAct closing in the middle, a port that is not LightAct's, only reads sent.
add_executable(test_lightact_api_service tests/test_lightact_api_service.cpp
    src/LightActApiService.cpp src/LightActApiService.h src/net/FnThread.h src/net/SocketIo.cpp src/net/SocketIo.h)
target_compile_features(test_lightact_api_service PRIVATE cxx_std_17)
target_include_directories(test_lightact_api_service PRIVATE src)
target_link_libraries(test_lightact_api_service PRIVATE juce::juce_core juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_compile_definitions(test_lightact_api_service PRIVATE JUCE_USE_CURL=0)
add_test(NAME lightact_api_service COMMAND test_lightact_api_service)

add_executable(test_tempo_detector
    tests/test_tempo_detector.cpp
    src/analysis/TempoDetector.cpp
    src/analysis/TempoDetector.h
)
target_link_libraries(test_tempo_detector PRIVATE
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME tempo_detector COMMAND test_tempo_detector)

add_executable(test_trained_analysis_model
    tests/test_trained_analysis_model.cpp
    src/analysis/KeyDetector.cpp
    src/analysis/KeyDetector.h
    src/analysis/TempoDetector.cpp
    src/analysis/TempoDetector.h
    src/analysis/TrainedAnalysisModel.cpp
    src/analysis/TrainedAnalysisModel.h
)
target_link_libraries(test_trained_analysis_model PRIVATE
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
strukture_configure_onnx_runtime(test_trained_analysis_model)
add_test(NAME trained_analysis_model COMMAND test_trained_analysis_model)

add_executable(test_timecode_engine_manager
    tests/test_timecode_engine_manager.cpp
    src/timecode/TimecodeEngineManager.cpp
    src/timecode/NativeLtcOutput.cpp
    src/timecode/NativeLtcOutput.h
    src/timecode/LtcRenderer.h
    src/timecode/TimecodeEngineManager.h
    src/timecode/TimecodeProtocols.cpp
    src/timecode/TimecodeProtocols.h
    src/timecode/MtcTimecodeService.cpp
    src/timecode/MtcTimecodeService.h
    src/timecode/ArtnetTimecodeService.cpp
    src/timecode/ArtnetTimecodeService.h
    src/HostResolver.cpp
    src/HostResolver.h
    src/timecode/ProDjLinkService.cpp
    src/timecode/ProDjLinkService.h
    src/timecode/ProDjLinkPackets.cpp
    src/timecode/ProDjLinkPackets.h
    src/timecode/ProDjLinkDbClient.cpp
    src/timecode/ProDjLinkNfs.cpp
    src/timecode/DjLinkFileSaver.cpp
    src/timecode/ProDjLinkDbClient.h
    src/timecode/NetInterfaces.cpp
    src/timecode/NetInterfaces.h
    src/timecode/StageLinqService.cpp
    src/timecode/StageLinqService.h
    src/timecode/LtcDecoder.h
    # BACKUP's gate (G3 / G4 / G5) [0.43.0, X25]
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
)
target_include_directories(test_timecode_engine_manager PRIVATE src ${CMAKE_SOURCE_DIR}/src)
target_link_libraries(test_timecode_engine_manager PRIVATE
    SmpteEngine
    juce::juce_core
    juce::juce_events
    juce::juce_audio_devices
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME timecode_engine_manager COMMAND test_timecode_engine_manager)

add_executable(test_host_resolver
    tests/test_host_resolver.cpp
    src/HostResolver.cpp
    src/HostResolver.h
    src/timecode/ArtnetTimecodeService.cpp
    src/timecode/ArtnetTimecodeService.h
    src/timecode/TimecodeProtocols.cpp
    src/timecode/TimecodeProtocols.h
)
target_include_directories(test_host_resolver PRIVATE src ${CMAKE_SOURCE_DIR}/src)
target_link_libraries(test_host_resolver PRIVATE
    SmpteEngine
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME host_resolver COMMAND test_host_resolver)

add_executable(test_stem_engine
    tests/test_stem_engine.cpp
    src/StemEngine.cpp
    src/StemEngine.h
    src/HelperProcess.cpp
    src/HelperProcess.h
)
target_link_libraries(test_stem_engine PRIVATE
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME stem_engine COMMAND test_stem_engine)

add_executable(test_quit_handshake
    tests/test_quit_handshake.cpp
    src/QuitHandshake.h
)
target_link_libraries(test_quit_handshake PRIVATE
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME quit_handshake COMMAND test_quit_handshake)

# Streaming LTC decoder (pure C++17, header-only): reference-encoded timecode
# in device-sized blocks at every rate, polarity, level and through dropouts.
add_executable(test_ltc_decoder
    tests/test_ltc_decoder.cpp
    src/timecode/LtcDecoder.h
)
target_include_directories(test_ltc_decoder PRIVATE src)
target_compile_features(test_ltc_decoder PRIVATE cxx_std_17)
add_test(NAME ltc_decoder COMMAND test_ltc_decoder)

# The splash [0.62.0]: the boot progress model and the waveform it draws (pure C++17, header-only) - the steps move
# forward only, a step is slow after 8 s, failures and RELOAD, and nothing changes once the boot is done.
add_executable(test_boot_progress
    tests/test_boot_progress.cpp
    src/boot/BootProgress.h
    src/boot/SplashWaveform.h
)
target_include_directories(test_boot_progress PRIVATE src)
target_compile_features(test_boot_progress PRIVATE cxx_std_17)
add_test(NAME boot_progress COMMAND test_boot_progress)

# DECK SYNC > MIX feature tap (pure C++17, header-only): Web Audio's biquads, 30 frames a
# second, frames pinned to the TypeScript twin (frontend/src/engine/mixFeatures.ts).
add_executable(test_mix_feature_tap
    tests/test_mix_feature_tap.cpp
    src/analysis/MixFeatureTap.h
)
target_include_directories(test_mix_feature_tap PRIVATE src)
target_compile_features(test_mix_feature_tap PRIVATE cxx_std_17)
add_test(NAME mix_feature_tap COMMAND test_mix_feature_tap)

# Ableton Link service: FOLLOW reads, LEAD sets tempo / bar / play, two peers in one process find
# each other (skipped, not failed, on a machine with no network interface up).
add_executable(test_ableton_link
    tests/test_ableton_link.cpp
    src/timecode/AbletonLinkService.cpp
    src/timecode/AbletonLinkService.h
)
target_include_directories(test_ableton_link PRIVATE src)
target_compile_features(test_ableton_link PRIVATE cxx_std_17)
strukture_use_ableton_link(test_ableton_link)
add_test(NAME ableton_link COMMAND test_ableton_link)

add_executable(test_dj_protocol_services
    tests/test_dj_protocol_services.cpp
    src/timecode/ProDjLinkService.cpp
    src/timecode/ProDjLinkService.h
    src/timecode/ProDjLinkPackets.cpp
    src/timecode/ProDjLinkPackets.h
    src/timecode/ProDjLinkDbClient.cpp
    src/timecode/ProDjLinkNfs.cpp
    src/timecode/DjLinkFileSaver.cpp
    src/timecode/ProDjLinkDbClient.h
    src/timecode/NetInterfaces.cpp
    src/timecode/NetInterfaces.h
    src/timecode/StageLinqService.cpp
    src/timecode/StageLinqService.h
)
target_include_directories(test_dj_protocol_services PRIVATE src)
target_link_libraries(test_dj_protocol_services PRIVATE
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME dj_protocol_services COMMAND test_dj_protocol_services)

set(STRUKTURE_RELEASE_METADATA_TEST_ARGS)
if(APPLE)
    list(APPEND STRUKTURE_RELEASE_METADATA_TEST_ARGS
        "-DAPP_INFO_PLIST=$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Info.plist")
endif()
add_test(
    NAME release_metadata_portability
    COMMAND ${CMAKE_COMMAND}
        -DAPP_VERSION=${STRUKTURE_APP_VERSION}
        -DBUILD_VERSION=${STRUKTURE_APP_BUILD_VERSION}
        -DMARKETING_VERSION=${STRUKTURE_APP_MARKETING_VERSION}
        -DAPP_CMAKE_SOURCE=${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt
        ${STRUKTURE_RELEASE_METADATA_TEST_ARGS}
        -P ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_release_metadata.cmake
)

if(WIN32)
    set(STRUKTURE_DEVELOPER_HOME "$ENV{USERPROFILE}")
else()
    set(STRUKTURE_DEVELOPER_HOME "$ENV{HOME}")
endif()

add_test(
    NAME sectionnet_release_binary_portability
    COMMAND ${CMAKE_COMMAND}
        -DAPP_BINARY=$<TARGET_FILE:StruKtureApp>
        -DDEVELOPER_HOME=${STRUKTURE_DEVELOPER_HOME}
        -P ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_sectionnet_release_binary.cmake
)
set_tests_properties(sectionnet_release_binary_portability PROPERTIES CONFIGURATIONS Release)

find_program(STRUKTURE_NODE_EXECUTABLE NAMES node node.exe)
if(STRUKTURE_NODE_EXECUTABLE)
    add_test(
        NAME ui_project_roundtrip
        COMMAND ${STRUKTURE_NODE_EXECUTABLE} ${CMAKE_SOURCE_DIR}/../schemas/test_ui_project_roundtrip.js
    )
endif()

add_executable(test_native_stem_separator
    tests/test_native_stem_separator.cpp
    src/NativeStemSeparator.cpp
    src/NativeStemSeparator.h
    src/NativeHelperJobService.cpp
    src/NativeHelperJobService.h
    src/StemArtifactPostprocessor.cpp
    src/StemArtifactPostprocessor.h
    src/StemEngine.cpp
    src/StemEngine.h
    src/HelperProcess.cpp
    src/HelperProcess.h
)
target_link_libraries(test_native_stem_separator PRIVATE
    juce::juce_audio_formats
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME native_stem_separator COMMAND test_native_stem_separator)

# IMPORT A LIVE SET [0.54.0]: a song rendered from a Live Set's audio files (pieces, rates, gains, full scale)
add_executable(test_live_mix_render
    tests/test_live_mix_render.cpp
    src/LiveMixRender.cpp
    src/LiveMixRender.h
    ${STRUKTURE_AUDIO_FORMAT_SUPPORT}
)
target_include_directories(test_live_mix_render PRIVATE src)
target_link_libraries(test_live_mix_render PRIVATE
    juce::juce_audio_formats
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME live_mix_render COMMAND test_live_mix_render)

add_executable(test_native_helper_job_service
    tests/test_native_helper_job_service.cpp
    src/NativeHelperJobService.cpp
    src/NativeHelperJobService.h
)
target_link_libraries(test_native_helper_job_service PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME native_helper_job_service COMMAND test_native_helper_job_service)

add_executable(test_native_file_store
    tests/test_native_file_store.cpp
    src/NativeFileStore.cpp
    src/NativeFileStore.h
    src/MachineHealth.cpp
    src/MachineHealth.h
    src/NativeHelperJobService.cpp
    src/NativeHelperJobService.h
)
target_link_libraries(test_native_file_store PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME native_file_store COMMAND test_native_file_store)

add_executable(test_native_timed_transcript_service
    tests/test_native_timed_transcript_service.cpp
    src/NativeTimedTranscriptService.cpp
    src/NativeTimedTranscriptService.h
    src/NativeHelperJobService.cpp
    src/NativeHelperJobService.h
)
target_link_libraries(test_native_timed_transcript_service PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME native_timed_transcript_service COMMAND test_native_timed_transcript_service)

add_executable(test_stem_artifact_postprocessor
    tests/test_stem_artifact_postprocessor.cpp
    src/StemArtifactPostprocessor.cpp
    src/StemArtifactPostprocessor.h
    src/NativeHelperJobService.cpp
    src/NativeHelperJobService.h
)
target_link_libraries(test_stem_artifact_postprocessor PRIVATE
    juce::juce_audio_formats
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME stem_artifact_postprocessor COMMAND test_stem_artifact_postprocessor)

add_executable(test_pulsenet_native_model
    tests/test_pulsenet_native_model.cpp
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
target_link_libraries(test_pulsenet_native_model PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_pulsenet_native_model PRIVATE
    JUCE_USE_CURL=0
    STRUKTURE_PULSENET_COMPOSITE_PROFILE_FIXTURE_PATH="${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/pulsenet_composite_threshold_profile_v1.json"
)
add_test(NAME pulsenet_native_model COMMAND test_pulsenet_native_model)

# The bundled PulseNet realtime model (Seed 31 single network, 0.4.0-candidate.7c309be17d770c10):
# copied next to the executable as Models/PulseNet/realtime_values.native.json (post-build step
# below, next to SectionNet's) and loaded by the realtime analyzer when the project names no model
# of its own and no installed bundle is active. Found and pinned by SHA-256 at the top of this file
# (strukture_find_model); a checkout without the weights skips the parity test.

# The shipped Seed 31 model through the Windows loader against the package's macOS smoke frames.
if(NOT STRUKTURE_PULSENET_MODEL_PRESENT)
    list(APPEND STRUKTURE_SKIPPED_MODEL_TESTS pulsenet_seed31_parity)
else()
add_executable(test_pulsenet_seed31_parity
    tests/test_pulsenet_seed31_parity.cpp
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
target_compile_features(test_pulsenet_seed31_parity PRIVATE cxx_std_17)
target_include_directories(test_pulsenet_seed31_parity PRIVATE src)
target_link_libraries(test_pulsenet_seed31_parity PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_pulsenet_seed31_parity PRIVATE
    JUCE_USE_CURL=0
    STRUKTURE_PULSENET_SHIPPING_MODEL="${STRUKTURE_PULSENET_SHIPPING_MODEL}"
    STRUKTURE_PULSENET_PARITY_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/pulsenet_seed31_smoke_frames.jsonl"
)
add_test(NAME pulsenet_seed31_parity COMMAND test_pulsenet_seed31_parity)
endif()

add_executable(test_pulsenet_event_metrics
    tests/test_pulsenet_event_metrics.cpp
    src/analysis/PulseNetEventMetrics.cpp
    src/analysis/PulseNetEventMetrics.h
)
target_compile_features(test_pulsenet_event_metrics PRIVATE cxx_std_17)
add_test(NAME pulsenet_event_metrics COMMAND test_pulsenet_event_metrics)

add_executable(test_native_realtime_audio_analyzer
    tests/test_native_realtime_audio_analyzer.cpp
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
target_include_directories(test_native_realtime_audio_analyzer PRIVATE src)
target_link_libraries(test_native_realtime_audio_analyzer PRIVATE
    juce::juce_audio_formats
    juce::juce_audio_devices
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_native_realtime_audio_analyzer PRIVATE
    JUCE_USE_CURL=0
    STRUKTURE_TEST_PULSENET_ARTIFACT="${STRUKTURE_TEST_PULSENET_ARTIFACT_FILE}"
)
if(MSVC)
    # main() keeps a dozen analyzers alive on the stack (~120 KB each: the exact-frame
    # queue is preallocated inline); the 1 MB default overflows before the first check.
    target_link_options(test_native_realtime_audio_analyzer PRIVATE /STACK:8388608)
endif()
add_test(NAME native_realtime_audio_analyzer COMMAND test_native_realtime_audio_analyzer)

add_executable(test_native_system_audio_capture
    tests/test_native_system_audio_capture.cpp
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
target_include_directories(test_native_system_audio_capture PRIVATE src)
target_link_libraries(test_native_system_audio_capture PRIVATE
    juce::juce_audio_formats
    juce::juce_audio_devices
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_native_system_audio_capture PRIVATE
    JUCE_USE_CURL=0
    JUCE_MODAL_LOOPS_PERMITTED=1
)
add_test(NAME native_system_audio_capture COMMAND test_native_system_audio_capture)

add_library(strukture_playback_capture_correlation STATIC
    src/PlaybackCaptureCorrelation.cpp
    src/PlaybackCaptureCorrelation.h
)
target_include_directories(strukture_playback_capture_correlation PUBLIC src)
target_link_libraries(strukture_playback_capture_correlation PUBLIC
    juce::juce_audio_formats
    juce::juce_core
    juce::juce_cryptography
)
target_link_libraries(strukture_playback_capture_correlation PRIVATE
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)

add_executable(test_playback_capture_correlation
    tests/test_playback_capture_correlation.cpp
)
target_link_libraries(test_playback_capture_correlation PRIVATE
    strukture_playback_capture_correlation
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME playback_capture_correlation COMMAND test_playback_capture_correlation)

add_test(
    NAME realtime_source_dirty_gate
    COMMAND ${CMAKE_COMMAND}
        "-DREALTIME_SOURCE_DIRTY_GATE_MODULE=${CMAKE_CURRENT_SOURCE_DIR}/cmake/ResolveRealtimeSourceDirty.cmake"
        -P "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_realtime_source_dirty_gate.cmake")

if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/tools/dump_realtime_feature_snapshots.cpp")
    add_executable(dump_realtime_feature_snapshots
        tools/dump_realtime_feature_snapshots.cpp
        src/NativeRealtimeAudioAnalyzer.cpp
        src/NativeRealtimeAudioAnalyzer.h
        src/analysis/PulseNetNativeModel.cpp
        src/analysis/PulseNetNativeModel.h
    )
    target_include_directories(dump_realtime_feature_snapshots PRIVATE src)
    target_link_libraries(dump_realtime_feature_snapshots PRIVATE
        juce::juce_audio_formats
        juce::juce_audio_devices
        juce::juce_dsp
        juce::juce_events
        juce::juce_gui_basics
        juce::juce_core
        juce::juce_cryptography
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags
    )
    target_compile_definitions(dump_realtime_feature_snapshots PRIVATE
        JUCE_USE_CURL=0
        JUCE_USE_MP3AUDIOFORMAT=1
        # This is an offline evaluator. Do not probe Linux host audio/MIDI
        # devices when constructing the production analyzer path under WSL.
        JUCE_ALSA=0
        JUCE_JACK=0
    )
endif()

if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/tools/dump_sectionnet_feature_snapshots.cpp")
    add_executable(dump_sectionnet_feature_snapshots
        tools/dump_sectionnet_feature_snapshots.cpp
        src/NativeRealtimeAudioAnalyzer.cpp
        src/NativeRealtimeAudioAnalyzer.h
        src/analysis/PulseNetNativeModel.cpp
        src/analysis/PulseNetNativeModel.h
        src/analysis/SectionNetFeatures.cpp
        src/analysis/SectionNetFeatures.h
    )
    target_include_directories(dump_sectionnet_feature_snapshots PRIVATE src)
    target_link_libraries(dump_sectionnet_feature_snapshots PRIVATE
        juce::juce_audio_formats
        juce::juce_audio_devices
        juce::juce_dsp
        juce::juce_events
        juce::juce_gui_basics
        juce::juce_core
        juce::juce_cryptography
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags
    )
    target_compile_definitions(dump_sectionnet_feature_snapshots PRIVATE
        JUCE_USE_CURL=0
        JUCE_USE_MP3AUDIOFORMAT=1
    )
endif()

# The SectionNet weights are pinned by strukture_find_model above. Everything that reads
# them at configure time stays inside this block, so a checkout without them still builds.
if(STRUKTURE_SECTIONNET_MODEL_PRESENT)
if(DEFINED STRUKTURE_SECTIONNET_EVIDENCE_MODEL)
    set(_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL
        "${STRUKTURE_SECTIONNET_EVIDENCE_MODEL}")
else()
    set(_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL
        "${STRUKTURE_SECTIONNET_SHIPPING_MODEL}")
endif()
if(NOT IS_ABSOLUTE "${_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL}")
    message(FATAL_ERROR
        "STRUKTURE_SECTIONNET_EVIDENCE_MODEL must be an absolute file path: ${_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL}")
endif()
if(NOT EXISTS "${_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL}"
   OR IS_DIRECTORY "${_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL}")
    message(FATAL_ERROR
        "STRUKTURE_SECTIONNET_EVIDENCE_MODEL must name an existing file: ${_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL}")
endif()
get_filename_component(_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL
    "${_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL}" REALPATH)
set(STRUKTURE_SECTIONNET_EVIDENCE_MODEL
    "${_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL}"
    CACHE FILEPATH
    "Absolute SectionNet native JSON model used only for evidence tests"
    FORCE)
unset(_STRUKTURE_SECTIONNET_CONFIGURED_EVIDENCE_MODEL)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    "${STRUKTURE_SECTIONNET_SHIPPING_MODEL}"
    "${STRUKTURE_SECTIONNET_EVIDENCE_MODEL}")
set_property(TARGET StruKtureApp APPEND PROPERTY LINK_DEPENDS
    "${STRUKTURE_SECTIONNET_SHIPPING_MODEL}")
endif()
set(STRUKTURE_SECTIONNET_PARITY_REFERENCE
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/sectionnet_native_runtime_reference.json")

# Build-time identity embedded into every S5 executable. The verifier
# independently recomputes this manifest from byte snapshots; stale binaries
# therefore cannot claim current source/model coverage.
set(STRUKTURE_SECTIONNET_EVIDENCE_SOURCES
    "${CMAKE_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/cmake/WriteSectionNetBinaryReceipt.cmake"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/AudioFormatSupport.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/AudioFormatSupport.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/AudioFormatSupport.mm"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeAudioAnalyzer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeAudioAnalyzer.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture_mac.mm"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture_stub.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture_windows.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/SectionNetFeatures.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/SectionNetFeatures.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/SectionNetNativeModel.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/SectionNetNativeModel.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/SectionNetEvidenceIdentity.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/sectionnet_native_runtime_reference.json"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_sectionnet_audio_integration.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_sectionnet_feature_builder.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_sectionnet_native_model.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_sectionnet_runtime_parity.cpp"
)
list(SORT STRUKTURE_SECTIONNET_EVIDENCE_SOURCES)
set(STRUKTURE_SECTIONNET_SOURCE_MANIFEST_MATERIAL "")
set(STRUKTURE_SECTIONNET_SOURCE_FILES_JSON "")
set(STRUKTURE_SECTIONNET_SOURCE_FILES_SEPARATOR "")
foreach(source_file IN LISTS STRUKTURE_SECTIONNET_EVIDENCE_SOURCES)
    if(NOT EXISTS "${source_file}")
        message(FATAL_ERROR "SectionNet evidence source is missing: ${source_file}")
    endif()
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${source_file}")
    file(SHA256 "${source_file}" source_sha256)
    file(RELATIVE_PATH source_relative "${CMAKE_SOURCE_DIR}/.." "${source_file}")
    string(REPLACE "\\" "/" source_relative "${source_relative}")
    string(APPEND STRUKTURE_SECTIONNET_SOURCE_MANIFEST_MATERIAL "${source_relative}:${source_sha256}\n")
    string(APPEND STRUKTURE_SECTIONNET_SOURCE_FILES_JSON
        "${STRUKTURE_SECTIONNET_SOURCE_FILES_SEPARATOR}    {\"path\":\"${source_relative}\",\"sha256\":\"${source_sha256}\"}")
    set(STRUKTURE_SECTIONNET_SOURCE_FILES_SEPARATOR ",\n")
endforeach()
string(SHA256 STRUKTURE_SECTIONNET_SOURCE_MANIFEST_SHA256
    "${STRUKTURE_SECTIONNET_SOURCE_MANIFEST_MATERIAL}")

set(STRUKTURE_REALTIME_EVIDENCE_SOURCES
    "${CMAKE_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/cmake/GenerateAppExecutableBinding.cmake"
    "${CMAKE_CURRENT_SOURCE_DIR}/cmake/ResolveRealtimeSourceDirty.cmake"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/AudioFormatSupport.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/AudioFormatSupport.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/AudioFormatSupport.mm"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/Main.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/MainComponent.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/MainComponent.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/PulseNetAppSmoke.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/PulseNetAppSmoke.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture_mac.mm"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture_stub.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeSystemAudioCapture_windows.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/OscRouter.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/OscRouter.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/PlaybackCaptureCorrelation.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/PlaybackCaptureCorrelation.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/WebBridge.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/McpGateway.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/OscViewerServer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NdiReceiver.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/LightActExportService.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NotchLinkServer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NotchBridgeService.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/net/SocketIo.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/UnrealBridgeWire.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/UnrealBridgeServer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/ShotzBridgeWire.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/ShotzBridgeServer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/EssentiaService.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/EssentiaFeatures.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/ProjectPackageService.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/StemEngine.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/HelperProcess.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/HostResolver.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/WebBridge.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetEventMetrics.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetEventMetrics.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_native_realtime_audio_analyzer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_pulsenet_event_metrics.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_native_system_audio_capture.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_playback_capture_correlation.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_realtime_source_dirty_gate.cmake"
    "${CMAKE_CURRENT_SOURCE_DIR}/tools/audit_realtime_loopback.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/tools/audit_pulsenet_egmd_events.cpp"
    "${CMAKE_SOURCE_DIR}/../schemas/test_ui_project_roundtrip.js"
)
list(SORT STRUKTURE_REALTIME_EVIDENCE_SOURCES)
set(STRUKTURE_REALTIME_SOURCE_MANIFEST_MATERIAL "")
set(STRUKTURE_REALTIME_SOURCE_FILES_JSON "")
set(STRUKTURE_REALTIME_SOURCE_FILES_SEPARATOR "")
foreach(source_file IN LISTS STRUKTURE_REALTIME_EVIDENCE_SOURCES)
    if(NOT EXISTS "${source_file}")
        message(FATAL_ERROR "Realtime evidence source is missing: ${source_file}")
    endif()
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${source_file}")
    file(SHA256 "${source_file}" source_sha256)
    file(RELATIVE_PATH source_relative "${CMAKE_SOURCE_DIR}/.." "${source_file}")
    string(REPLACE "\\" "/" source_relative "${source_relative}")
    string(APPEND STRUKTURE_REALTIME_SOURCE_MANIFEST_MATERIAL
        "${source_relative}:${source_sha256}\n")
    string(APPEND STRUKTURE_REALTIME_SOURCE_FILES_JSON
        "${STRUKTURE_REALTIME_SOURCE_FILES_SEPARATOR}    {\"path\":\"${source_relative}\",\"sha256\":\"${source_sha256}\"}")
    set(STRUKTURE_REALTIME_SOURCE_FILES_SEPARATOR ",\n")
endforeach()
string(SHA256 STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256
    "${STRUKTURE_REALTIME_SOURCE_MANIFEST_MATERIAL}")
set(STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH
    "${CMAKE_BINARY_DIR}/realtime_system_audio_source_manifest.json")
file(GENERATE
    OUTPUT "${STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH}"
    CONTENT "{\n  \"schema\":\"strukture.realtime_system_audio.source_manifest.v1\",\n  \"digest\":\"${STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256}\",\n  \"files\":[\n${STRUKTURE_REALTIME_SOURCE_FILES_JSON}\n  ]\n}\n")
if(STRUKTURE_SECTIONNET_MODEL_PRESENT)
file(SHA256 "${STRUKTURE_SECTIONNET_EVIDENCE_MODEL}" STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256)
set(STRUKTURE_SECTIONNET_BUILD_CONFIG_MATERIAL
    "${CMAKE_SYSTEM_NAME}|${CMAKE_SYSTEM_PROCESSOR}|${CMAKE_CXX_COMPILER_ID}|${CMAKE_CXX_COMPILER_VERSION}|${CMAKE_GENERATOR}|${STRUKTURE_JUCE_TAG}")
string(SHA256 STRUKTURE_SECTIONNET_BUILD_CONFIG_SHA256
    "${STRUKTURE_SECTIONNET_BUILD_CONFIG_MATERIAL}")
file(GENERATE
    OUTPUT "${CMAKE_BINARY_DIR}/sectionnet_evidence_config_$<CONFIG>.json"
    CONTENT "{\n  \"schema\":\"strukture.sectionnet.build_evidence_config.v1\",\n  \"buildConfiguration\":\"$<CONFIG>\",\n  \"buildConfigSha256\":\"${STRUKTURE_SECTIONNET_BUILD_CONFIG_SHA256}\",\n  \"systemName\":\"${CMAKE_SYSTEM_NAME}\",\n  \"systemProcessor\":\"${CMAKE_SYSTEM_PROCESSOR}\",\n  \"compilerId\":\"${CMAKE_CXX_COMPILER_ID}\",\n  \"compilerVersion\":\"${CMAKE_CXX_COMPILER_VERSION}\",\n  \"generator\":\"${CMAKE_GENERATOR}\",\n  \"juceTag\":\"${STRUKTURE_JUCE_TAG}\",\n  \"sourceManifestSha256\":\"${STRUKTURE_SECTIONNET_SOURCE_MANIFEST_SHA256}\",\n  \"modelSha256\":\"${STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256}\",\n  \"sourceFiles\":[\n${STRUKTURE_SECTIONNET_SOURCE_FILES_JSON}\n  ]\n}\n")

function(strukture_configure_sectionnet_evidence_target target_name)
    target_compile_definitions(${target_name} PRIVATE
        STRUKTURE_SECTIONNET_SOURCE_MANIFEST_SHA256="${STRUKTURE_SECTIONNET_SOURCE_MANIFEST_SHA256}"
        STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256="${STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256}"
        STRUKTURE_SECTIONNET_BUILD_CONFIG_SHA256="${STRUKTURE_SECTIONNET_BUILD_CONFIG_SHA256}"
        STRUKTURE_SECTIONNET_BUILD_CONFIGURATION="$<CONFIG>"
        STRUKTURE_SECTIONNET_TEST_MODEL="${STRUKTURE_SECTIONNET_EVIDENCE_MODEL}"
    )
    set_property(TARGET ${target_name} APPEND PROPERTY LINK_DEPENDS
        "${STRUKTURE_SECTIONNET_EVIDENCE_MODEL}")
    add_custom_command(TARGET ${target_name} POST_BUILD
        COMMAND "${CMAKE_COMMAND}"
            "-DBINARY_PATH=$<TARGET_FILE:${target_name}>"
            "-DBINARY_NAME=$<TARGET_FILE_NAME:${target_name}>"
            "-DOUTPUT_PATH=${CMAKE_BINARY_DIR}/sectionnet_binary_receipt_$<CONFIG>_${target_name}.json"
            "-DTARGET_NAME=${target_name}"
            "-DBUILD_CONFIGURATION=$<CONFIG>"
            "-DSOURCE_MANIFEST_SHA256=${STRUKTURE_SECTIONNET_SOURCE_MANIFEST_SHA256}"
            "-DMODEL_SHA256=${STRUKTURE_SECTIONNET_EVIDENCE_MODEL_SHA256}"
            "-DBUILD_CONFIG_SHA256=${STRUKTURE_SECTIONNET_BUILD_CONFIG_SHA256}"
            "-DSYSTEM_NAME=${CMAKE_SYSTEM_NAME}"
            "-DSYSTEM_PROCESSOR=${CMAKE_SYSTEM_PROCESSOR}"
            -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/WriteSectionNetBinaryReceipt.cmake"
        VERBATIM
        COMMENT "Writing byte-bound SectionNet receipt for ${target_name}"
    )
endfunction()
endif()

if(STRUKTURE_ENABLE_SECTIONNET_DEV_FALLBACK AND STRUKTURE_SECTIONNET_MODEL_PRESENT)
    target_compile_definitions(StruKtureApp PRIVATE
        $<$<CONFIG:Debug>:STRUKTURE_SECTIONNET_DEV_PATH="${STRUKTURE_SECTIONNET_SHIPPING_MODEL}">
    )
endif()

add_executable(dump_sectionnet_native_inference
    tools/dump_sectionnet_native_inference.cpp
    src/analysis/SectionNetNativeModel.cpp
    src/analysis/SectionNetNativeModel.h
    src/analysis/SectionNetFeatures.h
)
target_include_directories(dump_sectionnet_native_inference PRIVATE src)
target_link_libraries(dump_sectionnet_native_inference PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(dump_sectionnet_native_inference PRIVATE JUCE_USE_CURL=0)

if(NOT STRUKTURE_SECTIONNET_MODEL_PRESENT)
    list(APPEND STRUKTURE_SKIPPED_MODEL_TESTS
        sectionnet_native_model sectionnet_feature_builder
        sectionnet_audio_integration sectionnet_runtime_parity)
else()
add_executable(test_sectionnet_native_model
    tests/test_sectionnet_native_model.cpp
    src/analysis/SectionNetNativeModel.cpp
    src/analysis/SectionNetNativeModel.h
    src/analysis/SectionNetFeatures.h
)
target_include_directories(test_sectionnet_native_model PRIVATE src)
target_link_libraries(test_sectionnet_native_model PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_sectionnet_native_model PRIVATE
    JUCE_USE_CURL=0
)
strukture_configure_sectionnet_evidence_target(test_sectionnet_native_model)
add_test(NAME sectionnet_native_model COMMAND test_sectionnet_native_model)

add_executable(test_sectionnet_feature_builder
    tests/test_sectionnet_feature_builder.cpp
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
    src/analysis/SectionNetFeatures.cpp
    src/analysis/SectionNetFeatures.h
)
target_include_directories(test_sectionnet_feature_builder PRIVATE src)
target_link_libraries(test_sectionnet_feature_builder PRIVATE
    juce::juce_audio_devices
    juce::juce_cryptography
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_sectionnet_feature_builder PRIVATE JUCE_USE_CURL=0)
strukture_configure_sectionnet_evidence_target(test_sectionnet_feature_builder)
add_test(NAME sectionnet_feature_builder COMMAND test_sectionnet_feature_builder)

add_executable(test_sectionnet_audio_integration
    tests/test_sectionnet_audio_integration.cpp
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
    src/analysis/SectionNetFeatures.cpp
    src/analysis/SectionNetFeatures.h
    src/analysis/SectionNetNativeModel.cpp
    src/analysis/SectionNetNativeModel.h
)
target_include_directories(test_sectionnet_audio_integration PRIVATE src)
target_link_libraries(test_sectionnet_audio_integration PRIVATE
    juce::juce_audio_formats
    juce::juce_audio_devices
    juce::juce_cryptography
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_sectionnet_audio_integration PRIVATE
    JUCE_USE_CURL=0
)
strukture_configure_sectionnet_evidence_target(test_sectionnet_audio_integration)
add_test(NAME sectionnet_audio_integration COMMAND test_sectionnet_audio_integration)

add_executable(test_sectionnet_runtime_parity
    tests/test_sectionnet_runtime_parity.cpp
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
    src/analysis/SectionNetFeatures.cpp
    src/analysis/SectionNetFeatures.h
    src/analysis/SectionNetNativeModel.cpp
    src/analysis/SectionNetNativeModel.h
)
target_include_directories(test_sectionnet_runtime_parity PRIVATE src)
target_link_libraries(test_sectionnet_runtime_parity PRIVATE
    juce::juce_audio_devices
    juce::juce_cryptography
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_sectionnet_runtime_parity PRIVATE
    JUCE_USE_CURL=0
    STRUKTURE_SECTIONNET_PARITY_REFERENCE="${STRUKTURE_SECTIONNET_PARITY_REFERENCE}"
)
strukture_configure_sectionnet_evidence_target(test_sectionnet_runtime_parity)
add_test(NAME sectionnet_runtime_parity COMMAND test_sectionnet_runtime_parity)
endif()

add_executable(export_signal_note_review_clips
    tools/export_signal_note_review_clips.cpp
    ${STRUKTURE_AUDIO_FORMAT_SUPPORT}
    src/AudioFormatSupport.h
)
target_include_directories(export_signal_note_review_clips PRIVATE src)
target_link_libraries(export_signal_note_review_clips PRIVATE
    juce::juce_audio_formats
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(export_signal_note_review_clips PRIVATE JUCE_USE_MP3AUDIOFORMAT=1)

add_executable(audit_realtime_loopback
    tools/audit_realtime_loopback.cpp
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/OscRouter.cpp
    src/OscRouter.h
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
set(STRUKTURE_APP_EXECUTABLE_BINDING_HEADER
    "${CMAKE_CURRENT_BINARY_DIR}/generated/StruKtureAppExecutableBinding.h")
add_custom_command(
    OUTPUT "${STRUKTURE_APP_EXECUTABLE_BINDING_HEADER}"
    COMMAND "${CMAKE_COMMAND}"
        -DINPUT_FILE=$<TARGET_FILE:StruKtureApp>
        -DOUTPUT_FILE=${STRUKTURE_APP_EXECUTABLE_BINDING_HEADER}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/GenerateAppExecutableBinding.cmake"
    DEPENDS
        StruKtureApp
        "$<TARGET_FILE:StruKtureApp>"
        "${CMAKE_CURRENT_SOURCE_DIR}/cmake/GenerateAppExecutableBinding.cmake"
    VERBATIM
    COMMENT "Binding realtime audit to the exact StruKture app executable")
target_sources(audit_realtime_loopback PRIVATE
    "${STRUKTURE_APP_EXECUTABLE_BINDING_HEADER}")
target_include_directories(audit_realtime_loopback PRIVATE
    src
    "${CMAKE_CURRENT_BINARY_DIR}/generated")
target_compile_features(audit_realtime_loopback PRIVATE cxx_std_17)
include("${CMAKE_CURRENT_SOURCE_DIR}/cmake/ResolveRealtimeSourceDirty.cmake")
set(STRUKTURE_SOURCE_COMMIT_OVERRIDE "" CACHE STRING
    "Coordinator source commit for an exact-tree fleet build")
string(LENGTH "${STRUKTURE_SOURCE_COMMIT_OVERRIDE}" STRUKTURE_SOURCE_COMMIT_OVERRIDE_LENGTH)
set(STRUKTURE_SOURCE_COMMIT_OVERRIDE_VALID FALSE)
if(STRUKTURE_SOURCE_COMMIT_OVERRIDE_LENGTH EQUAL 40
   AND STRUKTURE_SOURCE_COMMIT_OVERRIDE MATCHES "^[0-9a-fA-F]+$")
    set(STRUKTURE_SOURCE_COMMIT_OVERRIDE_VALID TRUE)
    string(TOLOWER "${STRUKTURE_SOURCE_COMMIT_OVERRIDE}"
        STRUKTURE_SOURCE_COMMIT_OVERRIDE_NORMALIZED)
endif()
execute_process(
    COMMAND git rev-parse HEAD
    WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}/.."
    RESULT_VARIABLE STRUKTURE_GIT_RESULT
    OUTPUT_VARIABLE STRUKTURE_GIT_HEAD
    OUTPUT_STRIP_TRAILING_WHITESPACE
    ERROR_QUIET
)
if(STRUKTURE_GIT_RESULT EQUAL 0 AND NOT STRUKTURE_GIT_HEAD STREQUAL "")
    string(TOLOWER "${STRUKTURE_GIT_HEAD}" STRUKTURE_SOURCE_COMMIT)
    if(STRUKTURE_SOURCE_COMMIT_OVERRIDE_VALID
       AND NOT STRUKTURE_SOURCE_COMMIT_OVERRIDE_NORMALIZED STREQUAL STRUKTURE_SOURCE_COMMIT)
        message(FATAL_ERROR
            "STRUKTURE_SOURCE_COMMIT_OVERRIDE must equal Git HEAD when Git is available")
    endif()
elseif(STRUKTURE_SOURCE_COMMIT_OVERRIDE_VALID)
    set(STRUKTURE_SOURCE_COMMIT "${STRUKTURE_SOURCE_COMMIT_OVERRIDE_NORMALIZED}")
else()
    set(STRUKTURE_SOURCE_COMMIT "unknown")
endif()

set(EXPECTED_REALTIME_MANIFEST_SHA256 "" CACHE STRING
    "Expected realtime source-manifest SHA-256 for a Git-less exact-tree fleet build")
string(LENGTH "${EXPECTED_REALTIME_MANIFEST_SHA256}" EXPECTED_REALTIME_MANIFEST_SHA256_LENGTH)
set(EXPECTED_REALTIME_MANIFEST_SHA256_VALID FALSE)
set(EXPECTED_REALTIME_MANIFEST_SHA256_MATCHES FALSE)
if(NOT EXPECTED_REALTIME_MANIFEST_SHA256 STREQUAL "")
    if(NOT EXPECTED_REALTIME_MANIFEST_SHA256_LENGTH EQUAL 64
       OR NOT EXPECTED_REALTIME_MANIFEST_SHA256 MATCHES "^[0-9a-fA-F]+$")
        message(FATAL_ERROR
            "EXPECTED_REALTIME_MANIFEST_SHA256 must be empty or exactly 64 hexadecimal characters")
    endif()
    set(EXPECTED_REALTIME_MANIFEST_SHA256_VALID TRUE)
    string(TOLOWER "${EXPECTED_REALTIME_MANIFEST_SHA256}"
        EXPECTED_REALTIME_MANIFEST_SHA256_NORMALIZED)
    if("${EXPECTED_REALTIME_MANIFEST_SHA256_NORMALIZED}"
       STREQUAL "${STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256}")
        set(EXPECTED_REALTIME_MANIFEST_SHA256_MATCHES TRUE)
    endif()
endif()

execute_process(
    COMMAND git status --porcelain --untracked-files=all --
        cpp/CMakeLists.txt cpp/juce_app schemas/test_ui_project_roundtrip.js
    WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}/.."
    RESULT_VARIABLE STRUKTURE_REALTIME_GIT_STATUS_RESULT
    OUTPUT_VARIABLE STRUKTURE_REALTIME_SOURCE_STATUS
    OUTPUT_STRIP_TRAILING_WHITESPACE
    ERROR_QUIET
)
set(STRUKTURE_REALTIME_SOURCE_GATE_OPTIONS)
if(STRUKTURE_REALTIME_GIT_STATUS_RESULT EQUAL 0)
    list(APPEND STRUKTURE_REALTIME_SOURCE_GATE_OPTIONS GIT_STATUS_SUCCEEDED)
endif()
if(STRUKTURE_SOURCE_COMMIT_OVERRIDE_VALID)
    list(APPEND STRUKTURE_REALTIME_SOURCE_GATE_OPTIONS SOURCE_COMMIT_OVERRIDE_VALID)
endif()
if(EXPECTED_REALTIME_MANIFEST_SHA256_VALID)
    list(APPEND STRUKTURE_REALTIME_SOURCE_GATE_OPTIONS EXPECTED_MANIFEST_VALID)
endif()
if(EXPECTED_REALTIME_MANIFEST_SHA256_MATCHES)
    list(APPEND STRUKTURE_REALTIME_SOURCE_GATE_OPTIONS EXPECTED_MANIFEST_MATCHES)
endif()
strukture_resolve_realtime_source_dirty(
    STRUKTURE_REALTIME_SOURCE_DIRTY
    ${STRUKTURE_REALTIME_SOURCE_GATE_OPTIONS}
    GIT_STATUS_OUTPUT "${STRUKTURE_REALTIME_SOURCE_STATUS}")
if(NOT STRUKTURE_REALTIME_GIT_STATUS_RESULT EQUAL 0
   AND STRUKTURE_REALTIME_SOURCE_DIRTY)
    message(WARNING
        "git status failed and exact commit/manifest fallback proof is incomplete; realtime evidence is source-dirty")
endif()
target_compile_definitions(StruKtureApp PRIVATE
    STRUKTURE_SOURCE_COMMIT="${STRUKTURE_SOURCE_COMMIT}"
    STRUKTURE_SOURCE_DIRTY=${STRUKTURE_REALTIME_SOURCE_DIRTY}
    STRUKTURE_BUILD_CONFIGURATION="$<CONFIG>"
    STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256="${STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256}"
)
set_property(TARGET StruKtureApp APPEND PROPERTY LINK_DEPENDS
    "${STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH}")
target_compile_definitions(audit_realtime_loopback PRIVATE
    JUCE_MODAL_LOOPS_PERMITTED=1
    STRUKTURE_SOURCE_COMMIT="${STRUKTURE_SOURCE_COMMIT}"
    STRUKTURE_SOURCE_DIRTY=${STRUKTURE_REALTIME_SOURCE_DIRTY}
    STRUKTURE_BUILD_CONFIGURATION="$<CONFIG>"
    STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256="${STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256}"
    STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH="${STRUKTURE_REALTIME_SOURCE_MANIFEST_PATH}"
    STRUKTURE_TRUSTED_APP_EXECUTABLE_PATH="$<TARGET_FILE:StruKtureApp>"
    STRUKTURE_TEST_PULSENET_ARTIFACT="${STRUKTURE_TEST_PULSENET_ARTIFACT_FILE}"
)
target_link_libraries(audit_realtime_loopback PRIVATE
    strukture_playback_capture_correlation
    juce::juce_audio_devices
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_osc
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
if(APPLE)
    set(STRUKTURE_REALTIME_AUDIT_INFO_PLIST
        "${CMAKE_CURRENT_BINARY_DIR}/RealtimeAudioAuditInfo.plist")
    file(GENERATE OUTPUT "${STRUKTURE_REALTIME_AUDIT_INFO_PLIST}" CONTENT
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>com.strukture.betav2.audioaudit</string><key>CFBundleName</key><string>StruKture Native Audio Audit</string><key>NSAudioCaptureUsageDescription</key><string>${STRUKTURE_SYSTEM_AUDIO_USAGE_DESCRIPTION}</string></dict></plist>\n")
    target_link_options(audit_realtime_loopback PRIVATE
        "LINKER:-sectcreate,__TEXT,__info_plist,${STRUKTURE_REALTIME_AUDIT_INFO_PLIST}")
    add_custom_command(TARGET audit_realtime_loopback POST_BUILD
        COMMAND "${STRUKTURE_CODESIGN_EXECUTABLE}" --force --sign -
            --identifier com.strukture.betav2.audioaudit
            "$<TARGET_FILE:audit_realtime_loopback>"
        COMMENT "Ad-hoc signing native system-audio audit tool")
endif()
add_dependencies(audit_realtime_loopback StruKtureApp)
if(STRUKTURE_TEST_PULSENET_ARTIFACT_FILE)
    add_test(NAME pulsenet_app_runtime_release_smoke_contract
        COMMAND audit_realtime_loopback
            --self-test-pulsenet-release-smoke-contract
            --app-executable "$<TARGET_FILE:StruKtureApp>")
else()
    list(APPEND STRUKTURE_SKIPPED_MODEL_TESTS pulsenet_app_runtime_release_smoke_contract)
endif()

set(STRUKTURE_NATIVE_LATENCY_GIT_SOURCE_VERIFIED 0)
if(STRUKTURE_GIT_RESULT EQUAL 0
   AND STRUKTURE_REALTIME_GIT_STATUS_RESULT EQUAL 0)
    set(STRUKTURE_NATIVE_LATENCY_GIT_SOURCE_VERIFIED 1)
endif()
set(STRUKTURE_NATIVE_DUMPER_GIT_SOURCE_VERIFIED 0)
if(STRUKTURE_GIT_RESULT EQUAL 0
   AND STRUKTURE_REALTIME_GIT_STATUS_RESULT EQUAL 0)
    set(STRUKTURE_NATIVE_DUMPER_GIT_SOURCE_VERIFIED 1)
endif()
set(STRUKTURE_NATIVE_DUMPER_SOURCE_FILES
    "${CMAKE_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/tools/dump_realtime_feature_snapshots.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.h"
)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    ${STRUKTURE_NATIVE_DUMPER_SOURCE_FILES})
file(SHA256 "${CMAKE_SOURCE_DIR}/CMakeLists.txt"
    STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt"
    STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/tools/dump_realtime_feature_snapshots.cpp"
    STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.cpp"
    STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/src/NativeRealtimeAudioAnalyzer.h"
    STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.cpp"
    STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.h"
    STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256)
set(STRUKTURE_NATIVE_DUMPER_SOURCE_MANIFEST_MATERIAL
    "cpp/CMakeLists.txt:${STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256}\ncpp/juce_app/CMakeLists.txt:${STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256}\ncpp/juce_app/tools/dump_realtime_feature_snapshots.cpp:${STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256}\ncpp/juce_app/src/NativeRealtimeAudioAnalyzer.cpp:${STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256}\ncpp/juce_app/src/NativeRealtimeAudioAnalyzer.h:${STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256}\ncpp/juce_app/src/analysis/PulseNetNativeModel.cpp:${STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256}\ncpp/juce_app/src/analysis/PulseNetNativeModel.h:${STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256}\n")
string(SHA256 STRUKTURE_NATIVE_DUMPER_SOURCE_MANIFEST_SHA256
    "${STRUKTURE_NATIVE_DUMPER_SOURCE_MANIFEST_MATERIAL}")
if(TARGET dump_realtime_feature_snapshots)
    target_compile_features(dump_realtime_feature_snapshots PRIVATE cxx_std_17)
    target_compile_definitions(dump_realtime_feature_snapshots PRIVATE
        STRUKTURE_SOURCE_COMMIT="${STRUKTURE_SOURCE_COMMIT}"
        STRUKTURE_SOURCE_DIRTY=${STRUKTURE_REALTIME_SOURCE_DIRTY}
        STRUKTURE_BUILD_CONFIGURATION="$<CONFIG>"
        STRUKTURE_CXX_COMPILER_ID="${CMAKE_CXX_COMPILER_ID}"
        STRUKTURE_CXX_COMPILER_VERSION="${CMAKE_CXX_COMPILER_VERSION}"
        STRUKTURE_GIT_SOURCE_VERIFIED=${STRUKTURE_NATIVE_DUMPER_GIT_SOURCE_VERIFIED}
        STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256="${STRUKTURE_NATIVE_DUMPER_ROOT_CMAKE_SHA256}"
        STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256="${STRUKTURE_NATIVE_DUMPER_JUCE_CMAKE_SHA256}"
        STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256="${STRUKTURE_NATIVE_DUMPER_SOURCE_SHA256}"
        STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256="${STRUKTURE_NATIVE_DUMPER_ANALYZER_CPP_SHA256}"
        STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256="${STRUKTURE_NATIVE_DUMPER_ANALYZER_H_SHA256}"
        STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256="${STRUKTURE_NATIVE_DUMPER_MODEL_CPP_SHA256}"
        STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256="${STRUKTURE_NATIVE_DUMPER_MODEL_H_SHA256}"
        STRUKTURE_NATIVE_DUMPER_SOURCE_MANIFEST_SHA256="${STRUKTURE_NATIVE_DUMPER_SOURCE_MANIFEST_SHA256}"
    )
    add_test(NAME pulsenet_native_snapshot_dumper_contract
        COMMAND dump_realtime_feature_snapshots --self-test-contract)
endif()
set(STRUKTURE_NATIVE_LATENCY_SOURCE_FILES
    "${CMAKE_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt"
    "${CMAKE_CURRENT_SOURCE_DIR}/tools/benchmark_pulsenet_native_latency.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.h"
)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    ${STRUKTURE_NATIVE_LATENCY_SOURCE_FILES})
file(SHA256 "${CMAKE_SOURCE_DIR}/CMakeLists.txt"
    STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt"
    STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/tools/benchmark_pulsenet_native_latency.cpp"
    STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.cpp"
    STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256)
file(SHA256 "${CMAKE_CURRENT_SOURCE_DIR}/src/analysis/PulseNetNativeModel.h"
    STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256)
set(STRUKTURE_NATIVE_LATENCY_SOURCE_MANIFEST_MATERIAL
    "cpp/CMakeLists.txt:${STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256}\ncpp/juce_app/CMakeLists.txt:${STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256}\ncpp/juce_app/tools/benchmark_pulsenet_native_latency.cpp:${STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256}\ncpp/juce_app/src/analysis/PulseNetNativeModel.cpp:${STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256}\ncpp/juce_app/src/analysis/PulseNetNativeModel.h:${STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256}\n")
string(SHA256 STRUKTURE_NATIVE_LATENCY_SOURCE_MANIFEST_SHA256
    "${STRUKTURE_NATIVE_LATENCY_SOURCE_MANIFEST_MATERIAL}")
add_executable(benchmark_pulsenet_native_latency
    tools/benchmark_pulsenet_native_latency.cpp
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
target_include_directories(benchmark_pulsenet_native_latency PRIVATE src)
target_compile_features(benchmark_pulsenet_native_latency PRIVATE cxx_std_17)
target_compile_definitions(benchmark_pulsenet_native_latency PRIVATE
    JUCE_USE_CURL=0
    STRUKTURE_SOURCE_COMMIT="${STRUKTURE_SOURCE_COMMIT}"
    STRUKTURE_SOURCE_DIRTY=${STRUKTURE_REALTIME_SOURCE_DIRTY}
    STRUKTURE_BUILD_CONFIGURATION="$<CONFIG>"
    STRUKTURE_CXX_COMPILER_ID="${CMAKE_CXX_COMPILER_ID}"
    STRUKTURE_CXX_COMPILER_VERSION="${CMAKE_CXX_COMPILER_VERSION}"
    STRUKTURE_GIT_SOURCE_VERIFIED=${STRUKTURE_NATIVE_LATENCY_GIT_SOURCE_VERIFIED}
    STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256="${STRUKTURE_NATIVE_LATENCY_ROOT_CMAKE_SHA256}"
    STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256="${STRUKTURE_NATIVE_LATENCY_JUCE_CMAKE_SHA256}"
    STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256="${STRUKTURE_NATIVE_LATENCY_BENCHMARK_SHA256}"
    STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256="${STRUKTURE_NATIVE_LATENCY_MODEL_CPP_SHA256}"
    STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256="${STRUKTURE_NATIVE_LATENCY_MODEL_H_SHA256}"
    STRUKTURE_NATIVE_LATENCY_SOURCE_MANIFEST_SHA256="${STRUKTURE_NATIVE_LATENCY_SOURCE_MANIFEST_SHA256}"
)
target_link_libraries(benchmark_pulsenet_native_latency PRIVATE
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_lto_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME pulsenet_native_latency_benchmark_contract
    COMMAND benchmark_pulsenet_native_latency --self-test-contract)

add_executable(audit_pulsenet_egmd_events
    tools/audit_pulsenet_egmd_events.cpp
    ${STRUKTURE_AUDIO_FORMAT_SUPPORT}
    src/AudioFormatSupport.h
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/PulseNetEventMetrics.cpp
    src/analysis/PulseNetEventMetrics.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
target_include_directories(audit_pulsenet_egmd_events PRIVATE src)
target_compile_features(audit_pulsenet_egmd_events PRIVATE cxx_std_17)
target_compile_definitions(audit_pulsenet_egmd_events PRIVATE
    JUCE_USE_CURL=0
    JUCE_USE_MP3AUDIOFORMAT=1
    STRUKTURE_SOURCE_COMMIT="${STRUKTURE_SOURCE_COMMIT}"
    STRUKTURE_SOURCE_DIRTY=${STRUKTURE_REALTIME_SOURCE_DIRTY}
    STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256="${STRUKTURE_REALTIME_SOURCE_MANIFEST_SHA256}"
)
target_link_libraries(audit_pulsenet_egmd_events PRIVATE
    juce::juce_audio_formats
    juce::juce_audio_devices
    juce::juce_cryptography
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME pulsenet_egmd_contract_json
    COMMAND audit_pulsenet_egmd_events --self-test-contract-json)
add_test(NAME pulsenet_egmd_causal_event_extraction
    COMMAND audit_pulsenet_egmd_events --self-test-causal-event-extraction)
add_test(NAME pulsenet_egmd_causal_frame_v3_event_extraction
    COMMAND audit_pulsenet_egmd_events --self-test-causal-frame-event-extraction)
add_test(NAME pulsenet_egmd_causal_final_profile
    COMMAND audit_pulsenet_egmd_events --self-test-causal-final-profile)
find_package(Python3 REQUIRED COMPONENTS Interpreter)
# The final-contract fixtures publish with POSIX atomic no-overwrite rename; the tool refuses on Windows.
if(NOT WIN32)
    add_test(NAME pulsenet_egmd_causal_final_contract_fixture
        COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/run_pulsenet_causal_final_contract_fixture.py
            $<TARGET_FILE:audit_pulsenet_egmd_events>)
    add_test(NAME pulsenet_egmd_causal_frame_v3_final_contract_fixture
        COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/run_pulsenet_causal_final_contract_fixture.py
            $<TARGET_FILE:audit_pulsenet_egmd_events>
            causal-frame-v3)
else()
    message(STATUS "POSIX-only, not registered on Windows: pulsenet_egmd_causal_final_contract_fixture, pulsenet_egmd_causal_frame_v3_final_contract_fixture")
endif()

# OSC Phase 1 smoke test — pair with tests/osc_smoke_listener.py.
add_executable(test_osc_router
    tests/test_osc_router.cpp
    src/OscRouter.cpp
    src/OscRouter.h
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
)
target_include_directories(test_osc_router PRIVATE src)
target_link_libraries(test_osc_router PRIVATE
    juce::juce_osc
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
# Test isn't run automatically (requires live listener) — invoke manually:
#   python3 juce_app/tests/osc_smoke_listener.py 7000 &
#   ./build/juce_app/test_osc_router 7000

# OSC Phase 3 smoke test — exercises EngineRuntimeOsc's juce::Timer cadence.
add_executable(test_engine_runtime_osc
    tests/test_engine_runtime_osc.cpp
    src/EngineRuntimeOsc.cpp
    src/EngineRuntimeOsc.h
    src/OscRouter.cpp
    src/OscRouter.h
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
)
target_include_directories(test_engine_runtime_osc PRIVATE src)
target_compile_definitions(test_engine_runtime_osc PRIVATE
    JUCE_MODAL_LOOPS_PERMITTED=1   # needed for runDispatchLoopUntil
)
target_link_libraries(test_engine_runtime_osc PRIVATE
    SmpteEngine
    juce::juce_osc
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME engine_runtime_osc COMMAND test_engine_runtime_osc)

# OSC Phase 4: inbound batching. Pure flush logic; no message loop is started
# (the batch is built with hz = 0 so the timer never arms).
add_executable(test_inbound_osc_batch
    tests/test_inbound_osc_batch.cpp
    src/InboundOscBatch.h
    src/OscRouter.cpp
    src/OscRouter.h
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
)
target_include_directories(test_inbound_osc_batch PRIVATE src)
target_link_libraries(test_inbound_osc_batch PRIVATE
    juce::juce_osc
    juce::juce_events
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME inbound_osc_batch COMMAND test_inbound_osc_batch)

# OSC bundles for TIME destinations (0.31.0): the page's bundle runs become one OSC bundle, split with the stamp repeated.
add_executable(test_osc_bundle
    tests/test_osc_bundle.cpp
    src/OscRouter.cpp
    src/OscRouter.h
    src/backup/OutputGate.cpp
    src/backup/OutputGate.h
)
target_include_directories(test_osc_bundle PRIVATE src)
target_link_libraries(test_osc_bundle PRIVATE
    juce::juce_osc
    juce::juce_events
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
add_test(NAME osc_bundle COMMAND test_osc_bundle)

# The network OSC viewer's HTTP contract, pure and over a loopback socket (docs/OSC.md).
add_executable(test_osc_viewer_server
    tests/test_osc_viewer_server.cpp
    src/OscViewerServer.cpp
    src/OscViewerServer.h
)
target_include_directories(test_osc_viewer_server PRIVATE src)
target_link_libraries(test_osc_viewer_server PRIVATE
    juce::juce_core
    juce::juce_events
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_osc_viewer_server PRIVATE JUCE_USE_CURL=0)
add_test(NAME osc_viewer_server COMMAND test_osc_viewer_server)

# WEB REMOTE [0.44.0]: pairing, tokens, lockouts, Host/Origin, static paths, the relay to the page and its timeout,
# pure and over a loopback socket.
add_executable(test_web_remote_server tests/test_web_remote_server.cpp
    src/WebRemoteServer.cpp src/WebRemoteServer.h src/UnrealBridgeWire.cpp src/UnrealBridgeWire.h
    src/net/SocketIo.cpp src/net/SocketIo.h src/timecode/NetInterfaces.cpp src/timecode/NetInterfaces.h)
target_compile_features(test_web_remote_server PRIVATE cxx_std_17)
target_include_directories(test_web_remote_server PRIVATE src)
target_link_libraries(test_web_remote_server PRIVATE juce::juce_core juce::juce_events juce::juce_cryptography
    juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_compile_definitions(test_web_remote_server PRIVATE JUCE_USE_CURL=0)
add_test(NAME web_remote_server COMMAND test_web_remote_server)

# Export to LightAct: job ids, the interpreter allow-list, $file references confined to the job folder,
# progress parsing - and, when a Python is on the PATH, a real helper job through the service.
add_executable(test_lightact_export_service
    tests/test_lightact_export_service.cpp
    src/LightActExportService.cpp
    src/LightActExportService.h
)
target_compile_features(test_lightact_export_service PRIVATE cxx_std_17)
target_include_directories(test_lightact_export_service PRIVATE src)
target_link_libraries(test_lightact_export_service PRIVATE
    juce::juce_core
    juce::juce_events
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_lightact_export_service PRIVATE JUCE_USE_CURL=0
    STRUKTURE_LIGHTACT_HELPER_SOURCE_DIR="${CMAKE_SOURCE_DIR}/../scripts/lightact")
add_test(NAME lightact_export_service COMMAND test_lightact_export_service)

# NOTCH BRIDGE: the live link's HTTP contract on loopback (lanes / unchanged versions, the transport run on from a push
# and stamped with the wall clock, the heartbeat) and the helper jobs - with a Python on the PATH, a real inspect job.
add_executable(test_notch_bridge
    tests/test_notch_bridge.cpp
    src/NotchLinkServer.cpp
    src/NotchLinkServer.h
    src/NotchBridgeService.cpp
    src/NotchBridgeService.h
)
target_compile_features(test_notch_bridge PRIVATE cxx_std_17)
target_include_directories(test_notch_bridge PRIVATE src)
target_link_libraries(test_notch_bridge PRIVATE
    juce::juce_core
    juce::juce_events
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_notch_bridge PRIVATE JUCE_USE_CURL=0
    STRUKTURE_NOTCH_HELPER_SOURCE_DIR="${CMAKE_SOURCE_DIR}/../scripts/notch")
add_test(NAME notch_bridge COMMAND test_notch_bridge)

# UNREAL BRIDGE: the token and the challenge, the clock and the transport feed, lanes in parts, roles, requests, back-pressure,
# audio, the beacon and the golden sessions over loopback; with a Python on the PATH, scripts/unreal_bridge_fake.py against it.
add_executable(test_unreal_bridge tests/test_unreal_bridge.cpp
    src/UnrealBridgeServer.cpp src/UnrealBridgeServer.h src/UnrealBridgeWire.cpp src/UnrealBridgeWire.h
    src/net/SocketIo.cpp src/net/SocketIo.h src/net/NetCategory.cpp src/net/NetCategory.h
    src/timecode/NetInterfaces.cpp src/timecode/NetInterfaces.h)
target_compile_features(test_unreal_bridge PRIVATE cxx_std_17)
target_include_directories(test_unreal_bridge PRIVATE src)
target_link_libraries(test_unreal_bridge PRIVATE juce::juce_core juce::juce_cryptography juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_compile_definitions(test_unreal_bridge PRIVATE JUCE_USE_CURL=0
    STRUKTURE_UNREAL_FAKE="${CMAKE_SOURCE_DIR}/../scripts/unreal_bridge_fake.py"
    STRUKTURE_BLENDER_PROBE="${CMAKE_SOURCE_DIR}/../blender/tests/link_probe.py"
    STRUKTURE_UNREAL_GOLDEN_DIR="${CMAKE_SOURCE_DIR}/../scripts/tests")
add_test(NAME unreal_bridge COMMAND test_unreal_bridge)
# SHOTZ BRIDGE [0.51.0]: the token and the challenge in its own domain, the transport and its order, the role rule and BACKUP's
# sequences, the feeder, status in and its limits, slow readers and the golden sessions over loopback; with a Python on the PATH,
# scripts/shotz_bridge_fake.py --check against the real server.
add_executable(test_shotz_bridge tests/test_shotz_bridge.cpp
    src/ShotzBridgeServer.cpp src/ShotzBridgeServer.h src/ShotzBridgeWire.cpp src/ShotzBridgeWire.h
    src/UnrealBridgeWire.cpp src/UnrealBridgeWire.h
    src/net/SocketIo.cpp src/net/SocketIo.h src/net/NetCategory.cpp src/net/NetCategory.h
    src/timecode/NetInterfaces.cpp src/timecode/NetInterfaces.h)
target_compile_features(test_shotz_bridge PRIVATE cxx_std_17)
target_include_directories(test_shotz_bridge PRIVATE src)
target_link_libraries(test_shotz_bridge PRIVATE juce::juce_core juce::juce_cryptography juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_compile_definitions(test_shotz_bridge PRIVATE JUCE_USE_CURL=0
    STRUKTURE_SHOTZ_FAKE="${CMAKE_SOURCE_DIR}/../scripts/shotz_bridge_fake.py"
    STRUKTURE_SHOTZ_GOLDEN_DIR="${CMAKE_SOURCE_DIR}/../scripts/tests")
add_test(NAME shotz_bridge COMMAND test_shotz_bridge)
# MCP gateway: replies written at once, keep-alive with ids per connection, UTF-8 across reads, half-close, big replies to slow readers
add_executable(test_mcp_gateway tests/test_mcp_gateway.cpp src/McpGateway.cpp src/McpGateway.h src/net/SocketIo.cpp src/net/SocketIo.h)
target_compile_features(test_mcp_gateway PRIVATE cxx_std_17)
target_include_directories(test_mcp_gateway PRIVATE src)
target_link_libraries(test_mcp_gateway PRIVATE juce::juce_core juce::juce_events juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_compile_definitions(test_mcp_gateway PRIVATE JUCE_USE_CURL=0)
add_test(NAME mcp_gateway COMMAND test_mcp_gateway)

# ESSENTIA: the analysis on signals whose answer is known (a sine's pitch, a click track's tempo, a chord's
# key, BS.1770's reference tone), live and for a whole song; then the service - capture blocks to features
# on its worker, LIVE stopping itself, a song file to essentia.json.
add_executable(test_essentia_features
    tests/test_essentia_features.cpp
    src/analysis/EssentiaFeatures.cpp
    src/analysis/EssentiaFeatures.h
)
target_compile_features(test_essentia_features PRIVATE cxx_std_17)
target_include_directories(test_essentia_features PRIVATE src)
strukture_use_essentia(test_essentia_features)
add_test(NAME essentia_features COMMAND test_essentia_features)

add_executable(test_essentia_service
    tests/test_essentia_service.cpp
    src/EssentiaService.cpp
    src/EssentiaService.h
    src/analysis/EssentiaFeatures.cpp
    src/analysis/EssentiaFeatures.h
    ${STRUKTURE_AUDIO_FORMAT_SUPPORT}
    src/AudioFormatSupport.h
    src/NativeRealtimeAudioAnalyzer.cpp
    src/NativeRealtimeAudioAnalyzer.h
    src/analysis/PulseNetNativeModel.cpp
    src/analysis/PulseNetNativeModel.h
)
target_compile_features(test_essentia_service PRIVATE cxx_std_17)
target_include_directories(test_essentia_service PRIVATE src)
target_link_libraries(test_essentia_service PRIVATE
    juce::juce_audio_formats
    juce::juce_audio_devices
    juce::juce_dsp
    juce::juce_events
    juce::juce_gui_basics
    juce::juce_core
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_essentia_service PRIVATE JUCE_USE_CURL=0 JUCE_USE_MP3AUDIOFORMAT=1)
strukture_use_essentia(test_essentia_service)
if(MSVC)
    target_link_options(test_essentia_service PRIVATE /STACK:8388608)
endif()
add_test(NAME essentia_service COMMAND test_essentia_service)

# Project packages (<Show>.strukpkg): entry-name and destination rules, a package written, listed, read and taken
# out again byte for byte, nothing overwritten, a package that is not one refused.
add_executable(test_project_package_service
    tests/test_project_package_service.cpp
    src/ProjectPackageService.cpp
    src/ProjectPackageService.h
)
target_compile_features(test_project_package_service PRIVATE cxx_std_17)
target_include_directories(test_project_package_service PRIVATE src)
target_link_libraries(test_project_package_service PRIVATE
    juce::juce_core
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_project_package_service PRIVATE JUCE_USE_CURL=0)
add_test(NAME project_package_service COMMAND test_project_package_service)

# The NDI VIEWER receiver: ABI mirror layout, frame helpers, the loopback frame server, and the real
# runtime + network when this machine has NDI Tools / the NDI Runtime (skipped otherwise).
add_executable(test_ndi_receiver
    tests/test_ndi_receiver.cpp
    src/NdiReceiver.cpp
    src/NdiReceiver.h
)
target_compile_features(test_ndi_receiver PRIVATE cxx_std_17)
target_include_directories(test_ndi_receiver PRIVATE src)
target_link_libraries(test_ndi_receiver PRIVATE
    juce::juce_core
    juce::juce_events
    juce::juce_graphics
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
target_compile_definitions(test_ndi_receiver PRIVATE JUCE_USE_CURL=0 JUCE_WEB_BROWSER=0)
add_test(NAME ndi_receiver COMMAND test_ndi_receiver)

# no thread of the app is ended by force (stopThread with a time limit) [0.64.0]
add_test(NAME no_timed_thread_stop COMMAND ${CMAKE_COMMAND} "-DSRC_DIR=${CMAKE_CURRENT_SOURCE_DIR}/src" -P "${CMAKE_CURRENT_SOURCE_DIR}/tests/no_timed_thread_stop.cmake")

# BACKUP STRUKTURE [0.43.0]: the gate, backup.json, the inbox and the epochs (backup_core); the wire, the liveness
# decisions and two peers in one process over loopback - with a Python on the PATH, scripts/backup_fake.py as the
# other one (backup_wire, backup_liveness, backup_peer); every output path held at its gate (backup_gate); no egress
# file and no native function outside the tables (backup_coverage); the JUCE mute patch on a fixture (backup_mute_patch).
set(STRUKTURE_BACKUP_TEST_DEFINITIONS
    JUCE_USE_CURL=0
    STRUKTURE_SRC_DIR="${CMAKE_CURRENT_SOURCE_DIR}/src"
    STRUKTURE_TESTS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests"
    STRUKTURE_BACKUP_FAKE="${CMAKE_SOURCE_DIR}/../scripts/backup_fake.py"
    STRUKTURE_BACKUP_GOLDEN_DIR="${CMAKE_SOURCE_DIR}/../scripts/tests")
foreach(backup_test IN ITEMS backup_core backup_wire backup_liveness backup_peer)
    add_executable(test_${backup_test} tests/test_${backup_test}.cpp ${STRUKTURE_BACKUP_CORE_SOURCES})
    target_compile_features(test_${backup_test} PRIVATE cxx_std_17)
    target_include_directories(test_${backup_test} PRIVATE src)
    target_link_libraries(test_${backup_test} PRIVATE
        juce::juce_core
        juce::juce_events
        juce::juce_cryptography
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags)
    target_compile_definitions(test_${backup_test} PRIVATE ${STRUKTURE_BACKUP_TEST_DEFINITIONS})
    add_test(NAME ${backup_test} COMMAND test_${backup_test})
endforeach()

# backup_gate: the services behind G1-G5 built as the app builds them, with the gate (and the roles, the mute's stub)
add_executable(test_backup_gate
    tests/test_backup_gate.cpp
    ${STRUKTURE_BACKUP_CORE_SOURCES}
    src/backup/BackupRoles.cpp
    src/backup/BackupRoles.h
    src/backup/WebView2Mute.h
    src/backup/WebView2Mute_stub.cpp
    src/OscRouter.cpp
    src/OscRouter.h
    src/ResolumeTimelineService.cpp
    src/ResolumeTimelineService.h
    src/UnrealBridgeServer.cpp
    src/UnrealBridgeServer.h
    src/NotchLinkServer.cpp
    src/NotchLinkServer.h
    src/timecode/AbletonLinkService.cpp
    src/timecode/AbletonLinkService.h
    src/timecode/TimecodeEngineManager.cpp
    src/timecode/TimecodeEngineManager.h
    src/timecode/NativeLtcOutput.cpp
    src/timecode/NativeLtcOutput.h
    src/timecode/LtcRenderer.h
    src/timecode/TimecodeProtocols.cpp
    src/timecode/TimecodeProtocols.h
    src/timecode/MtcTimecodeService.cpp
    src/timecode/MtcTimecodeService.h
    src/timecode/ArtnetTimecodeService.cpp
    src/timecode/ArtnetTimecodeService.h
    src/HostResolver.cpp
    src/HostResolver.h
    src/timecode/ProDjLinkService.cpp
    src/timecode/ProDjLinkService.h
    src/timecode/ProDjLinkPackets.cpp
    src/timecode/ProDjLinkPackets.h
    src/timecode/ProDjLinkDbClient.cpp
    src/timecode/ProDjLinkNfs.cpp
    src/timecode/DjLinkFileSaver.cpp
    src/timecode/ProDjLinkDbClient.h
    src/timecode/StageLinqService.cpp
    src/timecode/StageLinqService.h
    src/timecode/LtcDecoder.h
)
target_compile_features(test_backup_gate PRIVATE cxx_std_17)
target_include_directories(test_backup_gate PRIVATE src ${CMAKE_SOURCE_DIR}/src)
target_link_libraries(test_backup_gate PRIVATE
    SmpteEngine
    juce::juce_core
    juce::juce_events
    juce::juce_osc
    juce::juce_audio_devices
    juce::juce_cryptography
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags)
if(WIN32)
    target_link_libraries(test_backup_gate PRIVATE winhttp)
endif()
strukture_use_ableton_link(test_backup_gate)
target_compile_definitions(test_backup_gate PRIVATE ${STRUKTURE_BACKUP_TEST_DEFINITIONS})
add_test(NAME backup_gate COMMAND test_backup_gate)

add_executable(test_backup_coverage tests/test_backup_coverage.cpp)
target_compile_features(test_backup_coverage PRIVATE cxx_std_17)
target_include_directories(test_backup_coverage PRIVATE src)
target_link_libraries(test_backup_coverage PRIVATE juce::juce_core juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
target_compile_definitions(test_backup_coverage PRIVATE ${STRUKTURE_BACKUP_TEST_DEFINITIONS})
add_test(NAME backup_coverage COMMAND test_backup_coverage)

add_test(NAME backup_mute_patch
    COMMAND ${CMAKE_COMMAND}
        -DPATCH_SCRIPT=${CMAKE_CURRENT_SOURCE_DIR}/cmake/PatchJuceWebView2Mute.cmake
        -DFIXTURE=${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/juce_webview2_windows_fixture.cpp
        -DWORK_DIR=${CMAKE_CURRENT_BINARY_DIR}/backup_mute_patch
        -P ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_backup_mute_patch.cmake)

# Every target that compiles NativeRealtimeAudioAnalyzer must resolve the same
# platform factory. Keeping the backend in one library also prevents duplicate
# Core Audio/WASAPI state from being compiled into a single executable.
foreach(system_audio_consumer IN ITEMS
        StruKtureApp
        test_native_audio_analyzer
        test_native_realtime_audio_analyzer
        test_native_system_audio_capture
        test_essentia_service
        dump_realtime_feature_snapshots
        dump_sectionnet_feature_snapshots
        test_sectionnet_feature_builder
        test_sectionnet_audio_integration
        test_sectionnet_runtime_parity
        audit_pulsenet_egmd_events
        audit_realtime_loopback)
    if(TARGET ${system_audio_consumer})
        target_link_libraries(${system_audio_consumer} PRIVATE
            strukture_native_system_audio_capture)
    endif()
endforeach()

# ─── Bundle the UI into the .app Resources (macOS) or next to the exe (Win) ─
# Vite build output of the desktop UI (`npm run build` in frontend/), bundled as UI/.
# When absent no UI is bundled (cmake/CopyFrontendDist.cmake warns).
set(STRUKTURE_FRONTEND_DIST "${CMAKE_SOURCE_DIR}/../frontend/dist" CACHE PATH
    "Built desktop UI (frontend/dist), bundled as UI/")
set(STRUKTURE_HELPER_WORKER "${CMAKE_SOURCE_DIR}/../scripts/strukture_helper_worker.py")
# Export to LightAct: the standard-library-only helper the app runs with a Python interpreter (docs/LIGHTACT_EXPORT.md).
# Only the shipping files are bundled - the tests and their fixtures stay in the repository.
# NOTCH BRIDGE: the Notch helper (inspect / prepare / bake / render), run with the stem-engine Python
set(STRUKTURE_NOTCH_HELPER_DIR "${CMAKE_SOURCE_DIR}/../scripts/notch")
set(STRUKTURE_NOTCH_HELPER_FILES
    "${STRUKTURE_NOTCH_HELPER_DIR}/notch_bridge.py"
    "${STRUKTURE_NOTCH_HELPER_DIR}/notch_dfx.py"
    "${STRUKTURE_NOTCH_HELPER_DIR}/stk_bake.py"
    "${STRUKTURE_NOTCH_HELPER_DIR}/stk_eval.py"
    "${STRUKTURE_NOTCH_HELPER_DIR}/stk_media.py"
    # the JS engine's answers for the strukture.eval.3 key-mode grammar stk_eval.py ports [0.41.0]
    "${STRUKTURE_NOTCH_HELPER_DIR}/eval3_conformance.json"
    # the StruKture Link node's scripts (notch/): PREPARE refreshes the loader inside a project, SAVE NOTCH ASSET
    # copies it out, the live link serves link_core.js
    "${CMAKE_SOURCE_DIR}/../notch/StruKture Link.js"
    "${CMAKE_SOURCE_DIR}/../notch/link_core.js")
# UNREAL BRIDGE: the kit for the Unreal computer (Helpers/unreal) - the protocol, the pretend Unreal and the evaluator's answers
# [0.41.0]. Windows only for now: the Mac version of the bridge is on hold, so the bundle does not carry it yet.
set(STRUKTURE_UNREAL_KIT_FILES
    "${CMAKE_SOURCE_DIR}/../docs/UNREAL_BRIDGE_PROTOCOL.md"
    "${CMAKE_SOURCE_DIR}/../scripts/unreal_bridge_fake.py"
    "${STRUKTURE_NOTCH_HELPER_DIR}/eval3_conformance.json")
# BACKUP STRUKTURE: the kit for testing a pair (Helpers/backup) - the protocol and the pretend StruKture that pairs,
# heartbeats, copies and dies on cue [0.43.0]. Windows only, like the UNREAL kit.
set(STRUKTURE_BACKUP_KIT_FILES
    "${CMAKE_SOURCE_DIR}/../docs/BACKUP_PROTOCOL.md"
    "${CMAKE_SOURCE_DIR}/../scripts/backup_fake.py")
# SHOTZ BRIDGE: the kit for the SHOTZ computer (Helpers/shotz) - the protocol and the pretend SHOTZ that checks the network,
# the token and the playhead (--check) [0.51.0]. Windows only, like the UNREAL kit.
set(STRUKTURE_SHOTZ_KIT_FILES
    "${CMAKE_SOURCE_DIR}/../docs/SHOTZ_BRIDGE_PROTOCOL.md"
    "${CMAKE_SOURCE_DIR}/../scripts/shotz_bridge_fake.py")
# TOUCHDESIGNER BRIDGE: the Strukture Timeline component for TouchDesigner (Helpers/touchdesigner) - the self-contained
# .tox the panel's GET COMPONENT reveals, and its README (use, parameters, moving a show). Windows only, like the UNREAL kit.
set(STRUKTURE_TOUCHDESIGNER_KIT_DIR "${CMAKE_SOURCE_DIR}/../touchdesigner/Struks_TD_kit/kit/strukture_timeline")
set(STRUKTURE_TOUCHDESIGNER_KIT_FILES
    "${STRUKTURE_TOUCHDESIGNER_KIT_DIR}/strukture_timeline.tox"
    "${STRUKTURE_TOUCHDESIGNER_KIT_DIR}/README.md")
# BLENDER BRIDGE: StruKture Link, the add-on for Blender (blender/strukture_link), zipped as Blender installs it, and the
# protocol it speaks (Helpers/blender) [0.72.0]. Every file is named here, so nothing a test or an editor leaves in the
# folder gets in; frontend/src/engine/guide.test.ts holds the list to the folder. Windows only, like the UNREAL kit.
set(STRUKTURE_BLENDER_ADDON_DIR "${CMAKE_SOURCE_DIR}/../blender/strukture_link")
set(STRUKTURE_BLENDER_ADDON_FILES
    blender_manifest.toml LICENSE __init__.py bake.py core.py link.py runtime.py scene.py ui.py)
foreach(_file IN LISTS STRUKTURE_BLENDER_ADDON_FILES)
    if(NOT EXISTS "${STRUKTURE_BLENDER_ADDON_DIR}/${_file}")
        message(FATAL_ERROR "The Blender add-on is missing ${STRUKTURE_BLENDER_ADDON_DIR}/${_file}")
    endif()
endforeach()
set(STRUKTURE_BLENDER_KIT_FILES
    "${CMAKE_SOURCE_DIR}/../docs/BLENDER_BRIDGE_PROTOCOL.md")
# StruKture Link, the plugin for Unreal Engine the UNREAL BRIDGE talks to (0.2.0 for UE 5.8.3, Win64, editor only)
# [0.41.1]: a shipping artifact pinned by SHA-256 like SectionNet and PulseNet. The Windows POST_BUILD step below checks
# the hash again and unpacks it into Helpers/unreal (INSTALL.md, RELEASE_NOTES.md and the StruKtureLink folder beside
# the test kit), so the installer carries it. A newer plugin: put its zip in unreal/, point this at it, pin its SHA-256
# and remove the old. From 0.41.3 it is 0.2.0's docs update: the same binaries and source, its docs corrected.
set(STRUKTURE_UNREAL_PLUGIN_ZIP
    "${CMAKE_SOURCE_DIR}/../unreal/StruKtureLink_0.2.0-docs_UE5.8.3_Win64.zip")
if(NOT EXISTS "${STRUKTURE_UNREAL_PLUGIN_ZIP}"
   OR IS_DIRECTORY "${STRUKTURE_UNREAL_PLUGIN_ZIP}")
    message(FATAL_ERROR
        "Bundled StruKture Link plugin is missing: ${STRUKTURE_UNREAL_PLUGIN_ZIP}")
endif()
get_filename_component(STRUKTURE_UNREAL_PLUGIN_ZIP
    "${STRUKTURE_UNREAL_PLUGIN_ZIP}" REALPATH)
set(STRUKTURE_UNREAL_PLUGIN_SHA256
    "65c71b69744cbecbc412bb83f92404ddccd0bc28a6e900587564c10285c29979")
file(SHA256 "${STRUKTURE_UNREAL_PLUGIN_ZIP}" _STRUKTURE_UNREAL_PLUGIN_ACTUAL_SHA256)
if(NOT _STRUKTURE_UNREAL_PLUGIN_ACTUAL_SHA256
   STREQUAL STRUKTURE_UNREAL_PLUGIN_SHA256)
    message(FATAL_ERROR
        "Bundled StruKture Link plugin SHA-256 changed: ${_STRUKTURE_UNREAL_PLUGIN_ACTUAL_SHA256} (pinned ${STRUKTURE_UNREAL_PLUGIN_SHA256})")
endif()
unset(_STRUKTURE_UNREAL_PLUGIN_ACTUAL_SHA256)
set(STRUKTURE_LIGHTACT_HELPER_DIR "${CMAKE_SOURCE_DIR}/../scripts/lightact")
set(STRUKTURE_LIGHTACT_HELPER_FILES
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/strukture_lightact.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_transaction.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_bindings.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_controls.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_curve_keys.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_open_layer.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_reference.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_timelines.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/la_timeline_format.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/notch_profile.py")
set(STRUKTURE_LIGHTACT_ADAPTER_FILES
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/lightact_adapter/__init__.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/lightact_adapter/curve_import.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/lightact_adapter/strukture_native.py"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/lightact_adapter/lightact.curve-import.v1.schema.json"
    "${STRUKTURE_LIGHTACT_HELPER_DIR}/lightact_adapter/LICENSE")
set(STRUKTURE_STEM_ENGINE_INSTALLERS
    "${CMAKE_SOURCE_DIR}/../scripts/install_stem_engine.ps1"
    "${CMAKE_SOURCE_DIR}/../scripts/install_stem_engine.sh"
    "${CMAKE_SOURCE_DIR}/../scripts/strukture_lyrics_probe.py"
    # GPU STEMS [0.52.2]: the engine check's device line and the installer's GPU test separation
    "${CMAKE_SOURCE_DIR}/../scripts/strukture_stems_probe.py"
    "${CMAKE_SOURCE_DIR}/../scripts/strukture_mcp.py"
    # EARSHOT [0.46.0]: the MCP server's ears (imported beside strukture_mcp.py) and their installer
    "${CMAKE_SOURCE_DIR}/../scripts/strukture_earshot.py"
    "${CMAKE_SOURCE_DIR}/../scripts/install_earshot.ps1"
    "${CMAKE_SOURCE_DIR}/../scripts/install_earshot.sh"
    # DeFormer, the second stem engine: its installer and its runner; Meta's code and models are never bundled
    "${CMAKE_SOURCE_DIR}/../scripts/strukture_deformer.py"
    "${CMAKE_SOURCE_DIR}/../scripts/install_deformer.ps1"
    "${CMAKE_SOURCE_DIR}/../scripts/install_deformer.sh")

if(APPLE)
    find_program(STRUKTURE_CODESIGN_EXECUTABLE NAMES codesign REQUIRED)

    # The built UI (frontend/dist) goes into the .app bundle's Contents/Resources/UI.
    # JUCE exposes the bundle path at runtime via File::getSpecialLocation.
    file(GLOB_RECURSE STRUKTURE_UI_FILES "${STRUKTURE_FRONTEND_DIST}/*")
    list(SORT STRUKTURE_UI_FILES)
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${STRUKTURE_UI_FILES})
    set(STRUKTURE_UI_BUNDLE_HASH_MATERIAL "")
    foreach(ui_file IN LISTS STRUKTURE_UI_FILES)
        file(SHA256 "${ui_file}" ui_file_sha256)
        string(APPEND STRUKTURE_UI_BUNDLE_HASH_MATERIAL "${ui_file}:${ui_file_sha256}\n")
    endforeach()
    string(SHA256 STRUKTURE_UI_BUNDLE_SHA256 "${STRUKTURE_UI_BUNDLE_HASH_MATERIAL}")
    # Bind resource bytes into one compile command. An incremental UI edit now
    # forces a relink, which guarantees the final POST_BUILD codesign runs.
    set_property(SOURCE src/MainComponent.cpp APPEND PROPERTY COMPILE_DEFINITIONS
        STRUKTURE_UI_BUNDLE_SHA256="${STRUKTURE_UI_BUNDLE_SHA256}")
    # The copy runs before the ad-hoc codesign below so the sealed bundle includes it.
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND}
            -DSTRUKTURE_FRONTEND_DIST=${STRUKTURE_FRONTEND_DIST}
            "-DSTRUKTURE_UI_OUT=$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/UI"
            -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/CopyFrontendDist.cmake"
        COMMENT "Bundling frontend/dist into StruKture.app")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E remove_directory
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/StemSplitter"
        COMMENT "Removing legacy bundled stem helper")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
            "${STRUKTURE_HELPER_WORKER}"
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers/strukture_helper_worker.py"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_STEM_ENGINE_INSTALLERS}
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers/"
        COMMENT "Bundling optional local helper worker")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers/lightact/lightact_adapter"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_LIGHTACT_HELPER_FILES}
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers/lightact/"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_LIGHTACT_ADAPTER_FILES}
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers/lightact/lightact_adapter/"
        COMMENT "Bundling the LightAct export helper")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers/notch"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_NOTCH_HELPER_FILES}
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Helpers/notch/"
        COMMENT "Bundling the Notch bridge helper"
        VERBATIM)
    # The trained weights go into the app only with STRUKTURE_BUNDLE_MODELS (never a public release).
    # Without it a Models folder left by an earlier build is removed, so it cannot ship by accident.
    if(STRUKTURE_BUNDLE_MODELS)
        add_custom_command(TARGET StruKtureApp POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E make_directory
                "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Models/SectionNet"
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${STRUKTURE_SECTIONNET_SHIPPING_MODEL}"
                "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Models/SectionNet/sectionnet.native.json"
            COMMENT "Bundling SectionNet native JSON model")
        add_custom_command(TARGET StruKtureApp POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E make_directory
                "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Models/PulseNet"
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${STRUKTURE_PULSENET_SHIPPING_MODEL}"
                "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Models/PulseNet/realtime_values.native.json"
            COMMENT "Bundling the PulseNet realtime model (Seed 31)")
    else()
        add_custom_command(TARGET StruKtureApp POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/Resources/Models"
            COMMENT "No bundled models (STRUKTURE_BUNDLE_MODELS is OFF)")
    endif()
    # "StruKture TC Out" [0.38.1]: the Core Audio plug-in (a virtual 2-channel cable for LTC) the app installs into
    # /Library/Audio/Plug-Ins/HAL with an administrator prompt. Universal, ad-hoc signed, sealed with the app below.
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND bash "${CMAKE_CURRENT_SOURCE_DIR}/../macos_tc_device/build.sh" "${CMAKE_CURRENT_BINARY_DIR}/tcdev"
        COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/PlugIns/StruKtureTC.driver"
        COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/PlugIns"
        COMMAND ${CMAKE_COMMAND} -E copy_directory "${CMAKE_CURRENT_BINARY_DIR}/tcdev/StruKtureTC.driver"
            "$<TARGET_BUNDLE_DIR:StruKtureApp>/Contents/PlugIns/StruKtureTC.driver"
        COMMENT "Bundling StruKture TC Out (the Core Audio plug-in)"
        VERBATIM)
    # The linker signs before POST_BUILD refreshes UI and model resources.
    # Seal the fully populated bundle so Finder/Gatekeeper validates the exact
    # resources that the shipped app will execute.
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND "${STRUKTURE_XATTR_EXECUTABLE}" -cr
            "$<TARGET_BUNDLE_DIR:StruKtureApp>"
        COMMAND "${STRUKTURE_CODESIGN_EXECUTABLE}"
            --force --deep --sign -
            "$<TARGET_BUNDLE_DIR:StruKtureApp>"
        COMMENT "Ad-hoc signing completed StruKture bundle")
    add_test(
        NAME macos_bundle_signature
        COMMAND "${STRUKTURE_CODESIGN_EXECUTABLE}"
            --verify --deep --strict --verbose=2
            "$<TARGET_BUNDLE_DIR:StruKtureApp>"
    )
else()
    # On Windows/Linux the shell looks in <exe_dir>/UI/: the Vite-built desktop UI
    # (frontend/dist, entry index.html). See cmake/CopyFrontendDist.cmake.
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND}
            -DSTRUKTURE_FRONTEND_DIST=${STRUKTURE_FRONTEND_DIST}
            "-DSTRUKTURE_UI_OUT=$<TARGET_FILE_DIR:StruKtureApp>/UI"
            -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/CopyFrontendDist.cmake"
        COMMENT "Bundling frontend/dist alongside StruKtureApp")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E remove_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/StemSplitter"
        COMMENT "Removing legacy bundled stem helper")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
            "${STRUKTURE_HELPER_WORKER}"
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/strukture_helper_worker.py"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_STEM_ENGINE_INSTALLERS}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/"
        COMMENT "Bundling optional local helper worker")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/lightact/lightact_adapter"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_LIGHTACT_HELPER_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/lightact/"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_LIGHTACT_ADAPTER_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/lightact/lightact_adapter/"
        COMMENT "Bundling the LightAct export helper")
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/notch"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_NOTCH_HELPER_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/notch/"
        COMMENT "Bundling the Notch bridge helper"
        VERBATIM)
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/unreal"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_UNREAL_KIT_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/unreal/"
        COMMENT "Bundling the UNREAL BRIDGE test kit"
        VERBATIM)
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/backup"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_BACKUP_KIT_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/backup/"
        COMMENT "Bundling the BACKUP test kit"
        VERBATIM)
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/shotz"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_SHOTZ_KIT_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/shotz/"
        COMMENT "Bundling the SHOTZ BRIDGE test kit"
        VERBATIM)
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/touchdesigner"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_TOUCHDESIGNER_KIT_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/touchdesigner/"
        COMMENT "Bundling the Strukture Timeline component for TouchDesigner"
        VERBATIM)
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/blender"
        COMMAND ${CMAKE_COMMAND} -E rm -f
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/blender/StruKture_Link_Blender.zip"
        COMMAND ${CMAKE_COMMAND} -E tar cf
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/blender/StruKture_Link_Blender.zip" --format=zip
            ${STRUKTURE_BLENDER_ADDON_FILES}
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${STRUKTURE_BLENDER_KIT_FILES}
            "$<TARGET_FILE_DIR:StruKtureApp>/Helpers/blender/"
        WORKING_DIRECTORY "${STRUKTURE_BLENDER_ADDON_DIR}"
        COMMENT "Zipping StruKture Link, the Blender add-on"
        VERBATIM)
    # StruKture Link for Unreal Engine, unpacked from its pinned zip into Helpers/unreal/StruKtureLink [0.41.1]
    add_custom_command(TARGET StruKtureApp POST_BUILD
        COMMAND ${CMAKE_COMMAND}
            "-DSTRUKTURE_UNREAL_PLUGIN_ZIP=${STRUKTURE_UNREAL_PLUGIN_ZIP}"
            "-DSTRUKTURE_UNREAL_PLUGIN_SHA256=${STRUKTURE_UNREAL_PLUGIN_SHA256}"
            "-DSTRUKTURE_UNREAL_OUT=$<TARGET_FILE_DIR:StruKtureApp>/Helpers/unreal"
            "-DSTRUKTURE_UNREAL_STAMP=${CMAKE_CURRENT_BINARY_DIR}/StruKtureLink-unpacked-$<CONFIG>.txt"
            -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/ExtractUnrealPlugin.cmake"
        COMMENT "Bundling StruKture Link (the Unreal Engine plugin)"
        VERBATIM)
    # The trained weights go into the app only with STRUKTURE_BUNDLE_MODELS (never a public release).
    # Without it a Models folder left by an earlier build is removed, so it cannot ship by accident.
    if(STRUKTURE_BUNDLE_MODELS)
        add_custom_command(TARGET StruKtureApp POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E make_directory
                "$<TARGET_FILE_DIR:StruKtureApp>/Models/SectionNet"
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${STRUKTURE_SECTIONNET_SHIPPING_MODEL}"
                "$<TARGET_FILE_DIR:StruKtureApp>/Models/SectionNet/sectionnet.native.json"
            COMMENT "Bundling SectionNet native JSON model")
        add_custom_command(TARGET StruKtureApp POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E make_directory
                "$<TARGET_FILE_DIR:StruKtureApp>/Models/PulseNet"
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${STRUKTURE_PULSENET_SHIPPING_MODEL}"
                "$<TARGET_FILE_DIR:StruKtureApp>/Models/PulseNet/realtime_values.native.json"
            COMMENT "Bundling the PulseNet realtime model (Seed 31)")
    else()
        add_custom_command(TARGET StruKtureApp POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_FILE_DIR:StruKtureApp>/Models"
            COMMENT "No bundled models (STRUKTURE_BUNDLE_MODELS is OFF)")
    endif()
endif()

# A checkout without the trained weights (the public one) builds and tests everything else.
if(STRUKTURE_SKIPPED_MODEL_TESTS)
    string(REPLACE ";" ", " _strukture_skipped_model_tests "${STRUKTURE_SKIPPED_MODEL_TESTS}")
    message(STATUS "Model weights not in this checkout: ${_strukture_skipped_model_tests}")
    unset(_strukture_skipped_model_tests)
endif()
