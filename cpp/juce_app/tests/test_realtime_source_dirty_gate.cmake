if(NOT DEFINED REALTIME_SOURCE_DIRTY_GATE_MODULE)
    message(FATAL_ERROR "REALTIME_SOURCE_DIRTY_GATE_MODULE is required")
endif()
include("${REALTIME_SOURCE_DIRTY_GATE_MODULE}")

function(assert_dirty expected label)
    strukture_resolve_realtime_source_dirty(actual ${ARGN})
    if(NOT actual EQUAL expected)
        message(FATAL_ERROR "${label}: expected dirty=${expected}, got ${actual}")
    endif()
endfunction()

assert_dirty(0 "git clean" GIT_STATUS_SUCCEEDED GIT_STATUS_OUTPUT "")
assert_dirty(1 "git dirty" GIT_STATUS_SUCCEEDED GIT_STATUS_OUTPUT " M cpp/juce_app/CMakeLists.txt")
assert_dirty(0 "git-less exact fleet binding"
    SOURCE_COMMIT_OVERRIDE_VALID EXPECTED_MANIFEST_VALID EXPECTED_MANIFEST_MATCHES)
assert_dirty(1 "git-less missing commit override"
    EXPECTED_MANIFEST_VALID EXPECTED_MANIFEST_MATCHES)
assert_dirty(1 "git-less invalid expected digest"
    SOURCE_COMMIT_OVERRIDE_VALID EXPECTED_MANIFEST_MATCHES)
assert_dirty(1 "git-less mismatched expected digest"
    SOURCE_COMMIT_OVERRIDE_VALID EXPECTED_MANIFEST_VALID)

message(STATUS "PASS realtime source dirty gate")
