# StruKture C++ runtime — shared audio core + two host wrappers.
#
#   SmpteEngine (static lib)     — host-agnostic SMPTE math, JS-parity tested.
#   StruKtureTimecode (shared lib)   — TouchDesigner Custom CHOP wrapping the core.
#   StruKtureApp      (gui app)      — JUCE standalone shell hosting the React UI (frontend/dist)
#                                   via WebBrowserComponent + native bridge.
#
# Build examples:
#   cd cpp/build
#   cmake .. -DCMAKE_BUILD_TYPE=Release                      # TD plugin + tests
#   cmake .. -DCMAKE_BUILD_TYPE=Release -DBUILD_JUCE_APP=ON  # + JUCE app
#   cmake --build . --target test_smpte && ./test_smpte
#   cmake --build . --target StruKtureApp
#
# The TD plugin target is off by default when the TD SDK is missing so the
# JUCE app can build on machines that don't have TouchDesigner installed.

cmake_minimum_required(VERSION 3.22)
if(CMAKE_HOST_APPLE AND NOT CMAKE_OSX_DEPLOYMENT_TARGET)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "14.2" CACHE STRING
        "Minimum supported macOS version" FORCE)
endif()
project(STRUKTURE_Cpp LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

enable_testing()

option(BUILD_TD_PLUGIN "Build the TouchDesigner Custom CHOP" ON)
option(BUILD_JUCE_APP  "Build the JUCE standalone shell"     OFF)

find_program(CARGO_EXECUTABLE cargo HINTS "$ENV{HOME}/.cargo/bin")
option(STRUKTURE_USE_RUST_CORE "Build and link the Rust StruKture core through strukture-ffi" ON)

if(STRUKTURE_USE_RUST_CORE)
    if(NOT CARGO_EXECUTABLE)
        message(FATAL_ERROR "STRUKTURE_USE_RUST_CORE=ON but cargo was not found on PATH")
    endif()

    set(STRUKTURE_RUST_DIR "${CMAKE_SOURCE_DIR}/../rust")
    set(STRUKTURE_RUST_TARGET_DIR "${STRUKTURE_RUST_DIR}/target")
    if(WIN32)
        set(STRUKTURE_RUST_BUILD_HOME "$ENV{USERPROFILE}")
        set(STRUKTURE_RUST_FFI_LIB "${STRUKTURE_RUST_TARGET_DIR}/release/strukture_ffi.lib")
    else()
        set(STRUKTURE_RUST_BUILD_HOME "$ENV{HOME}")
        set(STRUKTURE_RUST_FFI_LIB "${STRUKTURE_RUST_TARGET_DIR}/release/libstrukture_ffi.a")
    endif()
    if(STRUKTURE_RUST_BUILD_HOME STREQUAL "")
        set(STRUKTURE_RUST_BUILD_HOME "${STRUKTURE_RUST_DIR}")
    endif()

    add_custom_command(
        OUTPUT "${STRUKTURE_RUST_FFI_LIB}"
        COMMAND ${CMAKE_COMMAND} -E env
            "RUSTFLAGS=--remap-path-prefix=${STRUKTURE_RUST_BUILD_HOME}=/build"
            "${CARGO_EXECUTABLE}" build --release -p strukture-ffi
        WORKING_DIRECTORY "${STRUKTURE_RUST_DIR}"
        COMMENT "Building Rust StruKture core FFI"
        VERBATIM
    )
    add_custom_target(strukture_rust_ffi_build DEPENDS "${STRUKTURE_RUST_FFI_LIB}")

    add_library(strukture_rust_ffi STATIC IMPORTED GLOBAL)
    set_target_properties(strukture_rust_ffi PROPERTIES
        IMPORTED_LOCATION "${STRUKTURE_RUST_FFI_LIB}")
    if(WIN32)
        # Rust's standard library calls ntdll (NtReadFile…), userenv
        # (GetUserProfileDirectoryW), bcrypt, winsock and synchronization
        # (WaitOnAddress) directly; MSVC does not link those by default, so
        # carry them on the imported target.
        set_property(TARGET strukture_rust_ffi APPEND PROPERTY
            INTERFACE_LINK_LIBRARIES ntdll userenv ws2_32 bcrypt advapi32 synchronization)
    endif()
    add_dependencies(strukture_rust_ffi strukture_rust_ffi_build)
endif()

# ─── SmpteEngine — host-agnostic library, linked into every host target ─────
add_library(SmpteEngine STATIC
    src/SmpteEngine.cpp
    src/SmpteEngine.h
    src/EngineState.h
    src/strukture_rust_ffi.h
)
target_include_directories(SmpteEngine PUBLIC src)
set_target_properties(SmpteEngine PROPERTIES POSITION_INDEPENDENT_CODE ON)

# ─── TD Custom CHOP ─────────────────────────────────────────────────────────
if(BUILD_TD_PLUGIN)
    if(NOT TD_SDK_PATH)
        if(APPLE)
            set(TD_SDK_PATH "/Applications/TouchDesigner.app/Contents/Resources/tfs/Samples/CPlusPlus/CHOP")
        elseif(WIN32)
            set(TD_SDK_PATH "C:/Program Files/Derivative/TouchDesigner/Samples/CPlusPlus/CHOP" CACHE PATH "TD CHOP SDK path")
        endif()
    endif()

    if(EXISTS "${TD_SDK_PATH}/CHOP_CPlusPlusBase.h")
        message(STATUS "TD CHOP SDK: ${TD_SDK_PATH}")

        add_library(StruKtureTimecode SHARED
            src/TimecodeRoutingCHOP.cpp
            src/TimecodeRoutingCHOP.h
            src/MtcAdapter.cpp
            src/MtcAdapter.h
            src/LtcAdapter.cpp
            src/LtcAdapter.h
            src/ArtnetAdapter.cpp
            src/ArtnetAdapter.h
            src/ProDJLinkAdapter.cpp
            src/ProDJLinkAdapter.h
            src/StageLinQAdapter.cpp
            src/StageLinQAdapter.h
            src/SourceSnapshot.h
        )
        target_link_libraries(StruKtureTimecode PRIVATE SmpteEngine)
        target_include_directories(StruKtureTimecode PRIVATE src "${TD_SDK_PATH}")
        if(STRUKTURE_USE_RUST_CORE)
            target_link_libraries(StruKtureTimecode PRIVATE strukture_rust_ffi)
            target_compile_definitions(StruKtureTimecode PRIVATE STRUKTURE_USE_RUST_CORE=1)
        endif()

        if(APPLE)
            set_target_properties(StruKtureTimecode PROPERTIES
                BUNDLE TRUE
                BUNDLE_EXTENSION "plugin"
                PREFIX ""
                SUFFIX ""
                MACOSX_BUNDLE_BUNDLE_NAME "StruKtureTimecode"
                MACOSX_BUNDLE_BUNDLE_VERSION "0.1"
                MACOSX_BUNDLE_GUI_IDENTIFIER "com.strukture.timecode"
            )
        endif()

        if(MSVC)
            target_compile_options(StruKtureTimecode PRIVATE /W3 /EHsc)
        else()
            target_compile_options(StruKtureTimecode PRIVATE
                -Wall -Wextra -Wno-unused-parameter
                -Wno-unused-private-field -Wno-invalid-offsetof)
        endif()
    else()
        message(WARNING
            "BUILD_TD_PLUGIN=ON but TD SDK not found at:\n  ${TD_SDK_PATH}\n"
            "Skipping StruKtureTimecode. Pass -DTD_SDK_PATH=... or -DBUILD_TD_PLUGIN=OFF.")
    endif()
endif()

# ─── JUCE standalone shell ──────────────────────────────────────────────────
if(BUILD_JUCE_APP)
    add_subdirectory(juce_app)
endif()

# ─── Tests ──────────────────────────────────────────────────────────────────
add_executable(test_smpte tests/test_smpte.cpp)
target_link_libraries(test_smpte PRIVATE SmpteEngine)

add_test(NAME smpte_parity COMMAND test_smpte)
