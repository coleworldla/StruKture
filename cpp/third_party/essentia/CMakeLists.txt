# Essentia (Music Technology Group, Universitat Pompeu Fabra), built as a static library for the
# ESSENTIA panel. Essentia is AGPL-3.0: a StruKture that links it may only be distributed under the
# AGPL-3.0 with its source published (see README.md here, and the release guard in scripts/release.ps1).
#
# The build follows EssentiaTD (Darien Brito, AGPL-3.0, github.com/DarienBrito/EssentiaTD): upstream
# Essentia at a pinned commit, a KissFFT backend, no Eigen / FFTW / TensorFlow, libsamplerate for
# Resample, and EssentiaTD's overlay (overlay/src) copied over the fetched tree - its registration file
# (Essentia's waf build generates one; there is no CMake build upstream) and the headers patched to
# build without Eigen and under MSVC.

include(FetchContent)

set(STRUKTURE_ESSENTIA_COMMIT "f0f6c358abd133e675710ce2d5f77cc935a75eb9")

FetchContent_Declare(
    essentia
    URL      https://github.com/MTG/essentia/archive/${STRUKTURE_ESSENTIA_COMMIT}.tar.gz
    URL_HASH SHA256=50735cb74adf818faaa4096c347a48036416c7696d47fe055cedf461a6bb220f
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
    # upstream builds with waf; there is no CMakeLists to add, this file builds it
    SOURCE_SUBDIR strukture-no-cmake
)
FetchContent_MakeAvailable(essentia)

# libsamplerate (BSD-2) - Essentia's Resample. These are directory-scoped variables, so they set
# libsamplerate's options without reaching the rest of the build.
set(BUILD_TESTING OFF)
set(BUILD_SHARED_LIBS OFF)
set(LIBSAMPLERATE_EXAMPLES OFF)
set(LIBSAMPLERATE_INSTALL OFF)
# its src/ and tests/ still declare CMake 3.1, which CMake 4 refuses without a floor
set(CMAKE_POLICY_VERSION_MINIMUM 3.5)
FetchContent_Declare(
    samplerate
    URL      https://github.com/libsndfile/libsamplerate/releases/download/0.2.2/libsamplerate-0.2.2.tar.xz
    URL_HASH SHA256=3258da280511d24b49d6b08615bbe824d0cacc9842b0e4caf11c52cf2b043893
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(samplerate)

set(ESSENTIA_SRC "${essentia_SOURCE_DIR}/src")
set(ESSENTIA_OVERLAY "${CMAKE_CURRENT_SOURCE_DIR}/overlay/src")

# The overlay goes over the fetched tree on every configure (configure_file only rewrites a file
# whose content changed), so an edited overlay file is never left behind in an old build tree.
file(GLOB_RECURSE STRUKTURE_ESSENTIA_OVERLAY_FILES RELATIVE "${ESSENTIA_OVERLAY}" "${ESSENTIA_OVERLAY}/*")
foreach(rel IN LISTS STRUKTURE_ESSENTIA_OVERLAY_FILES)
    configure_file("${ESSENTIA_OVERLAY}/${rel}" "${ESSENTIA_SRC}/${rel}" COPYONLY)
endforeach()
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${STRUKTURE_ESSENTIA_OVERLAY_FILES})

file(GLOB ESSENTIA_CORE_SRC "${ESSENTIA_SRC}/essentia/*.cpp")
file(GLOB ESSENTIA_STREAMING_SRC
    "${ESSENTIA_SRC}/essentia/streaming/*.cpp"
    "${ESSENTIA_SRC}/essentia/streaming/algorithms/*.cpp"
    "${ESSENTIA_SRC}/essentia/scheduler/*.cpp")
set(ESSENTIA_ALGO_SRC)
foreach(dir standard spectral tonal rhythm temporal stats complex filters)
    file(GLOB dir_src "${ESSENTIA_SRC}/algorithms/${dir}/*.cpp")
    list(APPEND ESSENTIA_ALGO_SRC ${dir_src})
endforeach()

# backends and algorithms with dependencies this build does not carry
list(FILTER ESSENTIA_ALGO_SRC EXCLUDE REGEX "/i?fftw(complex)?\\.cpp$")       # FFTW (KissFFT instead)
list(FILTER ESSENTIA_ALGO_SRC EXCLUDE REGEX "/i?ffta(complex)?\\.cpp$")       # Accelerate
list(FILTER ESSENTIA_ALGO_SRC EXCLUDE REGEX "[Tt]ensorflow")
list(FILTER ESSENTIA_ALGO_SRC EXCLUDE REGEX "/(tensornormalize|tensortopool|tensortovectorreal|tensortranspose|pooltotensor|vectorrealtotensor|pitchcrepe|tempocnn)\\.cpp$")
list(FILTER ESSENTIA_ALGO_SRC EXCLUDE REGEX "/nnlschroma\\.cpp$")            # chromaprint
list(FILTER ESSENTIA_ALGO_SRC EXCLUDE REGEX "/nsgconstantqstreaming\\.cpp$")  # streaming-only

file(GLOB ESSENTIA_CEPHES_SRC "${ESSENTIA_SRC}/3rdparty/cephes/bessel/*.cpp")

add_library(strukture_essentia STATIC
    ${ESSENTIA_CORE_SRC}
    ${ESSENTIA_STREAMING_SRC}
    ${ESSENTIA_ALGO_SRC}
    "${ESSENTIA_SRC}/essentia_algorithms_reg.cpp"
    "${ESSENTIA_SRC}/3rdparty/kiss_fft130/kiss_fft.c"
    "${ESSENTIA_SRC}/3rdparty/kiss_fft130/tools/kiss_fftr.c"
    ${ESSENTIA_CEPHES_SRC}
    "${ESSENTIA_SRC}/3rdparty/nnls/nnls.c"
    "${ESSENTIA_SRC}/3rdparty/spline/splineutil.cpp"
)
target_compile_features(strukture_essentia PUBLIC cxx_std_17)
set_target_properties(strukture_essentia PROPERTIES C_STANDARD 11 POSITION_INDEPENDENT_CODE ON)
target_include_directories(strukture_essentia SYSTEM PUBLIC
    "${ESSENTIA_SRC}"
    "${ESSENTIA_SRC}/essentia"
    "${ESSENTIA_SRC}/essentia/streaming"
    "${ESSENTIA_SRC}/essentia/streaming/algorithms"
    "${ESSENTIA_SRC}/essentia/scheduler"
    "${ESSENTIA_SRC}/essentia/utils"
    "${ESSENTIA_SRC}/3rdparty"
    "${ESSENTIA_SRC}/3rdparty/kiss_fft130"
    "${ESSENTIA_SRC}/3rdparty/kiss_fft130/tools"
    "${ESSENTIA_SRC}/3rdparty/spline"
)
target_link_libraries(strukture_essentia PUBLIC samplerate)
target_compile_definitions(strukture_essentia PUBLIC
    ESSENTIA_STATIC
    ESSENTIA_NO_EIGEN
    _USE_MATH_DEFINES
    ESSENTIA_VERSION="2.1-beta6-dev"
    ESSENTIA_GIT_SHA="${STRUKTURE_ESSENTIA_COMMIT}")
if(WIN32)
    # Essentia's headers want these, JUCE's must not have them (std::byte): PRIVATE here, and set on the one
    # StruKture file that includes Essentia (cpp/juce_app: src/analysis/EssentiaFeatures.cpp)
    target_compile_definitions(strukture_essentia PRIVATE NOMINMAX _HAS_STD_BYTE=0)
endif()
if(MSVC)
    target_compile_options(strukture_essentia PRIVATE
        /MP /W2 /permissive- /bigobj
        /wd4244 /wd4267 /wd4305 /wd4996 /wd4251 /wd4275 /wd4018 /wd4146 /wd4804 /wd4800)
else()
    target_compile_options(strukture_essentia PRIVATE
        -w)   # upstream code, not ours to warn about
endif()

set(STRUKTURE_ESSENTIA_COMMIT "${STRUKTURE_ESSENTIA_COMMIT}" PARENT_SCOPE)
