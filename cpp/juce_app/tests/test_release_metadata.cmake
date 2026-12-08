if(NOT DEFINED APP_VERSION OR NOT APP_VERSION MATCHES "^[0-9]+\\.[0-9]+\\.[0-9]+$")
    message(FATAL_ERROR "Desktop VERSION must be numeric x.y.z for Windows and macOS metadata")
endif()

if(NOT DEFINED BUILD_VERSION OR NOT BUILD_VERSION MATCHES "^[0-9]+$")
    message(FATAL_ERROR "Desktop BUILD_VERSION must be numeric for Windows and macOS metadata")
endif()

string(REGEX REPLACE "[-+].*$" "" marketing_base "${MARKETING_VERSION}")
if(NOT marketing_base STREQUAL APP_VERSION)
    message(FATAL_ERROR "Marketing version '${MARKETING_VERSION}' must use the desktop VERSION '${APP_VERSION}' (with an optional prerelease/build suffix)")
endif()

if(NOT DEFINED APP_CMAKE_SOURCE OR NOT EXISTS "${APP_CMAKE_SOURCE}")
    message(FATAL_ERROR "App CMake source was not provided for permission metadata validation")
endif()
file(READ "${APP_CMAKE_SOURCE}" app_cmake)
if(NOT app_cmake MATCHES "NSAudioCaptureUsageDescription")
    message(FATAL_ERROR "macOS system-audio capture usage description is missing")
endif()

if(DEFINED APP_INFO_PLIST)
    if(NOT EXISTS "${APP_INFO_PLIST}")
        message(FATAL_ERROR "Built app Info.plist is missing: ${APP_INFO_PLIST}")
    endif()
    execute_process(
        COMMAND /usr/bin/plutil -extract NSAudioCaptureUsageDescription raw "${APP_INFO_PLIST}"
        RESULT_VARIABLE audio_usage_result
        OUTPUT_VARIABLE audio_usage_text
        OUTPUT_STRIP_TRAILING_WHITESPACE
        ERROR_VARIABLE audio_usage_error
    )
    if(NOT audio_usage_result EQUAL 0 OR audio_usage_text STREQUAL "")
        message(FATAL_ERROR
            "Built app is missing NSAudioCaptureUsageDescription: ${audio_usage_error}")
    endif()
endif()

message(STATUS "Portable release metadata passed: ${APP_VERSION} (${BUILD_VERSION}), ${MARKETING_VERSION}")
