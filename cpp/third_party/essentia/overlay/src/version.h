#ifndef ESSENTIA_VERSION_H
#define ESSENTIA_VERSION_H

// Essentia's waf build writes this file; StruKture's CMake build (../../CMakeLists.txt) defines both
// values on the target, so this only fills in for a compile that has neither.
#ifndef ESSENTIA_VERSION
#define ESSENTIA_VERSION "2.1-beta6-dev"
#endif
#ifndef ESSENTIA_GIT_SHA
#define ESSENTIA_GIT_SHA "strukture-build"
#endif

#endif
