cmake_minimum_required(VERSION 3.22)
project(StruKtureCustomOps LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

option(STRUKTURE_BUILD_SYNC_CHOP "Build the StruKtureSyncCHOP custom operator" ON)

find_program(CARGO_EXECUTABLE cargo HINTS "$ENV{HOME}/.cargo/bin")
option(STRUKTURE_USE_RUST_CORE "Build and link the Rust StruKture core through strukture-ffi" ON)

if(STRUKTURE_USE_RUST_CORE)
    if(NOT CARGO_EXECUTABLE)
        message(FATAL_ERROR "STRUKTURE_USE_RUST_CORE=ON but cargo was not found on PATH")
    endif()

    set(STRUKTURE_RUST_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../rust")
    set(STRUKTURE_RUST_TARGET_DIR "${STRUKTURE_RUST_DIR}/target")
    if(WIN32)
        set(STRUKTURE_RUST_FFI_LIB "${STRUKTURE_RUST_TARGET_DIR}/release/strukture_ffi.lib")
    else()
        set(STRUKTURE_RUST_FFI_LIB "${STRUKTURE_RUST_TARGET_DIR}/release/libstrukture_ffi.a")
    endif()

    add_custom_command(
        OUTPUT "${STRUKTURE_RUST_FFI_LIB}"
        COMMAND "${CARGO_EXECUTABLE}" build --release -p strukture-ffi
        WORKING_DIRECTORY "${STRUKTURE_RUST_DIR}"
        COMMENT "Building Rust StruKture core FFI"
        VERBATIM
    )
    add_custom_target(strukture_rust_ffi_build DEPENDS "${STRUKTURE_RUST_FFI_LIB}")
    add_library(strukture_rust_ffi STATIC IMPORTED GLOBAL)
    set_target_properties(strukture_rust_ffi PROPERTIES IMPORTED_LOCATION "${STRUKTURE_RUST_FFI_LIB}")
    add_dependencies(strukture_rust_ffi strukture_rust_ffi_build)
endif()

if(NOT TD_CHOP_SDK_PATH)
    if(APPLE)
        set(TD_CHOP_SDK_PATH "/Applications/TouchDesigner.app/Contents/Resources/tfs/Samples/CPlusPlus/CHOP" CACHE PATH "TouchDesigner CHOP C++ SDK path")
    elseif(WIN32)
        set(TD_CHOP_SDK_PATH "C:/Program Files/Derivative/TouchDesigner/Samples/CPlusPlus/CHOP" CACHE PATH "TouchDesigner CHOP C++ SDK path")
    endif()
endif()

if(STRUKTURE_BUILD_SYNC_CHOP)
    if(NOT EXISTS "${TD_CHOP_SDK_PATH}/CHOP_CPlusPlusBase.h")
        message(FATAL_ERROR
            "TouchDesigner CHOP C++ SDK not found at:\n"
            "  ${TD_CHOP_SDK_PATH}\n"
            "Pass -DTD_CHOP_SDK_PATH=/path/to/Samples/CPlusPlus/CHOP")
    endif()

    add_library(StruKtureSyncCHOP MODULE
        StruKtureSyncCHOP/StruKtureSyncCHOP.cpp
        StruKtureSyncCHOP/StruKtureSyncCHOP.h
        include/StruKtureCustomOpsCommon.h
    )

    target_include_directories(StruKtureSyncCHOP PRIVATE
        include
        ../src
        "${TD_CHOP_SDK_PATH}"
    )

    target_compile_definitions(StruKtureSyncCHOP PRIVATE
        STRUKTURE_CUSTOM_OPS_VERSION="0.1.0"
    )

    if(APPLE)
        set_target_properties(StruKtureSyncCHOP PROPERTIES
            BUNDLE TRUE
            BUNDLE_EXTENSION "plugin"
            PREFIX ""
            SUFFIX ""
            MACOSX_BUNDLE_BUNDLE_NAME "StruKtureSyncCHOP"
            MACOSX_BUNDLE_BUNDLE_VERSION "0.1.0"
            MACOSX_BUNDLE_GUI_IDENTIFIER "com.strukture.customops.syncchop"
        )
    endif()

    if(MSVC)
        target_compile_options(StruKtureSyncCHOP PRIVATE /W3 /EHsc)
    else()
        target_compile_options(StruKtureSyncCHOP PRIVATE
            -Wall -Wextra -Wno-unused-parameter
            -Wno-unused-private-field -Wno-invalid-offsetof
            -Wno-reorder-ctor)
    endif()

    if(STRUKTURE_USE_RUST_CORE)
        target_link_libraries(StruKtureSyncCHOP PRIVATE strukture_rust_ffi)
        target_compile_definitions(StruKtureSyncCHOP PRIVATE STRUKTURE_USE_RUST_CORE=1)
    endif()
endif()
