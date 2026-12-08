#pragma once

#include <cstdio>
#include <cstdint>
#include <cstring>

namespace strukture {

struct SourceTimeSnapshot {
    double  seconds      = 0.0;
    double  bpm          = 0.0;
    double  pitchPct     = 0.0;
    int     beatInBar    = 1;
    int     player       = 1;
    bool    onAir        = false;
    bool    master       = false;
    bool    reverse      = false;
    bool    locked       = false;
    int64_t beatNumber   = 0;
    char    sourceName[32] = {0};

    void setSourceName(const char* text) {
        if (!text) {
            sourceName[0] = '\0';
            return;
        }
        std::snprintf(sourceName, sizeof(sourceName), "%s", text);
    }
};

} // namespace strukture
