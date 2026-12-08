#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct StruktureContext StruktureContext;

typedef struct StruktureSyncInput {
    double current_bpm;
    double original_bpm;
    double time_seconds;
    double time_normalized;
    double latency_ms;
    double min_playback_rate;
    double max_playback_rate;
    int32_t beat_current;
    int32_t beat_in_bar;
    int32_t bar_current;
    int32_t phrase_current;
    int32_t beats_per_bar;
    int32_t phrase_bars;
    uint8_t is_downbeat;
    uint8_t locked;
    uint32_t provided_flags;
} StruktureSyncInput;

enum {
    STRUKTURE_SYNC_PROVIDED_BEAT = 1u << 0,
    STRUKTURE_SYNC_PROVIDED_BEAT_IN_BAR = 1u << 1,
    STRUKTURE_SYNC_PROVIDED_DOWNBEAT = 1u << 2,
    STRUKTURE_SYNC_PROVIDED_BAR = 1u << 3,
    STRUKTURE_SYNC_PROVIDED_PHRASE = 1u << 4
};

typedef struct StruktureSyncOutput {
    double current_bpm;
    double original_bpm;
    double tempo_ratio;
    double playback_rate;
    double latency_ms;
    uint8_t locked;
    double time_seconds;
    double time_normalized;
    int32_t beat_current;
    int32_t beat_in_bar;
    double beat_phase;
    double beat_pulse;
    uint8_t is_downbeat;
    int32_t bar_current;
    double bar_phase;
    double bar_pulse;
    int32_t phrase_current;
    double phrase_phase;
    double phrase_pulse;
} StruktureSyncOutput;

typedef struct StruktureLaneValue {
    char id[64];
    double value;
} StruktureLaneValue;

StruktureContext* strukture_context_create(void);
void strukture_context_destroy(StruktureContext* ctx);
int32_t strukture_context_reset(StruktureContext* ctx);
int32_t strukture_update_sync_frame(StruktureContext* ctx, StruktureSyncInput input, StruktureSyncOutput* output);
int32_t strukture_format_timecode(double seconds, int32_t rate, char* out, size_t out_len);
int32_t strukture_eval_parameter_lanes(
    const char* lanes_json,
    const char* animations_json,
    double time_seconds,
    StruktureLaneValue* out_values,
    size_t out_capacity,
    size_t* out_count);
int32_t strukture_last_error(char* out, size_t out_len);

#ifdef __cplusplus
}
#endif

