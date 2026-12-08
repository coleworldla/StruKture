foreach(required_variable IN ITEMS
    BINARY_PATH
    BINARY_NAME
    OUTPUT_PATH
    TARGET_NAME
    BUILD_CONFIGURATION
    SOURCE_MANIFEST_SHA256
    MODEL_SHA256
    BUILD_CONFIG_SHA256
    SYSTEM_NAME
    SYSTEM_PROCESSOR)
    if(NOT DEFINED ${required_variable} OR "${${required_variable}}" STREQUAL "")
        message(FATAL_ERROR "Missing SectionNet binary receipt input: ${required_variable}")
    endif()
endforeach()

if(NOT EXISTS "${BINARY_PATH}")
    message(FATAL_ERROR "SectionNet evidence binary is missing: ${BINARY_PATH}")
endif()

file(SHA256 "${BINARY_PATH}" binary_sha256)
file(SIZE "${BINARY_PATH}" binary_bytes)
file(WRITE "${OUTPUT_PATH}"
    "{\n"
    "  \"binaryBytes\": ${binary_bytes},\n"
    "  \"binaryName\": \"${BINARY_NAME}\",\n"
    "  \"binarySha256\": \"${binary_sha256}\",\n"
    "  \"buildConfigSha256\": \"${BUILD_CONFIG_SHA256}\",\n"
    "  \"buildConfiguration\": \"${BUILD_CONFIGURATION}\",\n"
    "  \"modelSha256\": \"${MODEL_SHA256}\",\n"
    "  \"schema\": \"strukture.sectionnet.compiled_binary_receipt.v1\",\n"
    "  \"sourceManifestSha256\": \"${SOURCE_MANIFEST_SHA256}\",\n"
    "  \"systemName\": \"${SYSTEM_NAME}\",\n"
    "  \"systemProcessor\": \"${SYSTEM_PROCESSOR}\",\n"
    "  \"target\": \"${TARGET_NAME}\"\n"
    "}\n")
