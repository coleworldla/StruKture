# Unpacks StruKture Link, the UNREAL BRIDGE's plugin for Unreal Engine, into Helpers/unreal next to the executable
# [0.41.1]. Runs as a POST_BUILD step. The zip is a shipping artifact pinned by SHA-256 in cpp/juce_app/CMakeLists.txt;
# the hash is checked again here, since the zip can change after the configure that checked it. The zip's top level -
# INSTALL.md, RELEASE_NOTES.md (from StruKture Link 0.2.0) and the StruKtureLink folder - lands in STRUKTURE_UNREAL_OUT;
# an older StruKtureLink folder there goes first, so a newer plugin never keeps a file the older one had. The stamp (in
# the build tree, never shipped) skips the unpack while this zip is already unpacked there.
#
#   cmake -DSTRUKTURE_UNREAL_PLUGIN_ZIP=<repo>/unreal/StruKtureLink_<version>_UE<engine>_Win64.zip
#         (StruKtureLink_0.2.0_UE5.8.3_Win64.zip from 0.41.1; its docs update, StruKtureLink_0.2.0-docs_UE5.8.3_Win64.zip,
#         from 0.41.3)
#         -DSTRUKTURE_UNREAL_PLUGIN_SHA256=<its SHA-256>
#         -DSTRUKTURE_UNREAL_OUT=<exe dir>/Helpers/unreal
#         -DSTRUKTURE_UNREAL_STAMP=<build dir>/<stamp file>
#         -P ExtractUnrealPlugin.cmake

foreach(arg IN ITEMS STRUKTURE_UNREAL_PLUGIN_ZIP STRUKTURE_UNREAL_PLUGIN_SHA256 STRUKTURE_UNREAL_OUT STRUKTURE_UNREAL_STAMP)
    if(NOT DEFINED ${arg} OR "${${arg}}" STREQUAL "")
        message(FATAL_ERROR "ExtractUnrealPlugin.cmake needs ${arg}")
    endif()
endforeach()

if(NOT EXISTS "${STRUKTURE_UNREAL_PLUGIN_ZIP}" OR IS_DIRECTORY "${STRUKTURE_UNREAL_PLUGIN_ZIP}")
    message(FATAL_ERROR "The bundled StruKture Link plugin is missing: ${STRUKTURE_UNREAL_PLUGIN_ZIP}")
endif()
file(SHA256 "${STRUKTURE_UNREAL_PLUGIN_ZIP}" actual_sha256)
string(TOLOWER "${STRUKTURE_UNREAL_PLUGIN_SHA256}" expected_sha256)
if(NOT actual_sha256 STREQUAL expected_sha256)
    message(FATAL_ERROR
        "Bundled StruKture Link plugin SHA-256 changed: ${actual_sha256} (pinned ${expected_sha256}) - ${STRUKTURE_UNREAL_PLUGIN_ZIP}")
endif()

set(plugin_dir "${STRUKTURE_UNREAL_OUT}/StruKtureLink")
set(stamp_text "${actual_sha256} ${STRUKTURE_UNREAL_OUT}")
if(EXISTS "${STRUKTURE_UNREAL_STAMP}"
   AND EXISTS "${plugin_dir}/StruKtureLink.uplugin"
   AND EXISTS "${plugin_dir}/Binaries/Win64/UnrealEditor-StruKtureLink.dll")
    file(READ "${STRUKTURE_UNREAL_STAMP}" stamp_old)
    if(stamp_old STREQUAL stamp_text)
        return()
    endif()
endif()

file(REMOVE "${STRUKTURE_UNREAL_STAMP}")
file(REMOVE_RECURSE "${plugin_dir}")
file(MAKE_DIRECTORY "${STRUKTURE_UNREAL_OUT}")
file(ARCHIVE_EXTRACT INPUT "${STRUKTURE_UNREAL_PLUGIN_ZIP}" DESTINATION "${STRUKTURE_UNREAL_OUT}")
if(NOT EXISTS "${plugin_dir}/StruKtureLink.uplugin")
    message(FATAL_ERROR "${STRUKTURE_UNREAL_PLUGIN_ZIP} holds no StruKtureLink/StruKtureLink.uplugin")
endif()
if(NOT EXISTS "${plugin_dir}/Binaries/Win64/UnrealEditor-StruKtureLink.dll")
    message(FATAL_ERROR "${STRUKTURE_UNREAL_PLUGIN_ZIP} holds no prebuilt StruKtureLink/Binaries/Win64/UnrealEditor-StruKtureLink.dll")
endif()
file(WRITE "${STRUKTURE_UNREAL_STAMP}" "${stamp_text}")
message(STATUS "Unpacked StruKture Link into ${plugin_dir}")
