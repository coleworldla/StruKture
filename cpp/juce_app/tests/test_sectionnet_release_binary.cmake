if(NOT DEFINED APP_BINARY OR NOT EXISTS "${APP_BINARY}")
    message(FATAL_ERROR "SectionNet portability check requires the built app binary")
endif()

if(NOT DEFINED DEVELOPER_HOME OR DEVELOPER_HOME STREQUAL "")
    message(FATAL_ERROR "SectionNet portability check requires DEVELOPER_HOME")
endif()

file(TO_CMAKE_PATH "${DEVELOPER_HOME}" NORMALIZED_DEVELOPER_HOME)
file(STRINGS "${APP_BINARY}" DEVELOPER_HOME_PATHS REGEX "${NORMALIZED_DEVELOPER_HOME}")
file(STRINGS "${APP_BINARY}" WORKTREE_PATHS REGEX "StruKture-sectionnet-native-runtime")

if(DEVELOPER_HOME_PATHS OR WORKTREE_PATHS)
    message(FATAL_ERROR "Release app contains a developer/worktree path: home='${DEVELOPER_HOME_PATHS}' worktree='${WORKTREE_PATHS}'")
endif()

message(STATUS "SectionNet release binary contains no developer path")
