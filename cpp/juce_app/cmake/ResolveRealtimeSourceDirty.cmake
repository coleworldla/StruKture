function(strukture_resolve_realtime_source_dirty out_variable)
    set(options
        GIT_STATUS_SUCCEEDED
        SOURCE_COMMIT_OVERRIDE_VALID
        EXPECTED_MANIFEST_VALID
        EXPECTED_MANIFEST_MATCHES)
    set(one_value_args GIT_STATUS_OUTPUT)
    cmake_parse_arguments(GATE "${options}" "${one_value_args}" "" ${ARGN})

    if(GATE_GIT_STATUS_SUCCEEDED)
        if("${GATE_GIT_STATUS_OUTPUT}" STREQUAL "")
            set(source_dirty 0)
        else()
            set(source_dirty 1)
        endif()
    elseif(GATE_SOURCE_COMMIT_OVERRIDE_VALID
           AND GATE_EXPECTED_MANIFEST_VALID
           AND GATE_EXPECTED_MANIFEST_MATCHES)
        # Git-less fleet builds may claim clean only when the coordinator binds
        # both an exact commit and the exact configure-time source digest.
        set(source_dirty 0)
    else()
        set(source_dirty 1)
    endif()

    set(${out_variable} "${source_dirty}" PARENT_SCOPE)
endfunction()
