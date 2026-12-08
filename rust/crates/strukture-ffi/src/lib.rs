use std::cell::RefCell;
use std::ffi::{c_char, CStr};
use std::ptr;

use strukture_core::smpte::SmpteRate;
use strukture_core::sync::{SyncInput, SyncOutput};
use strukture_core::{eval_parameter_lanes_json, format_timecode, update_sync_frame};

thread_local! {
    static LAST_ERROR: RefCell<String> = RefCell::new(String::new());
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct StruktureSyncInput {
    pub current_bpm: f64,
    pub original_bpm: f64,
    pub time_seconds: f64,
    pub time_normalized: f64,
    pub latency_ms: f64,
    pub min_playback_rate: f64,
    pub max_playback_rate: f64,
    pub beat_current: i32,
    pub beat_in_bar: i32,
    pub bar_current: i32,
    pub phrase_current: i32,
    pub beats_per_bar: i32,
    pub phrase_bars: i32,
    pub is_downbeat: u8,
    pub locked: u8,
    pub provided_flags: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct StruktureSyncOutput {
    pub current_bpm: f64,
    pub original_bpm: f64,
    pub tempo_ratio: f64,
    pub playback_rate: f64,
    pub latency_ms: f64,
    pub locked: u8,
    pub time_seconds: f64,
    pub time_normalized: f64,
    pub beat_current: i32,
    pub beat_in_bar: i32,
    pub beat_phase: f64,
    pub beat_pulse: f64,
    pub is_downbeat: u8,
    pub bar_current: i32,
    pub bar_phase: f64,
    pub bar_pulse: f64,
    pub phrase_current: i32,
    pub phrase_phase: f64,
    pub phrase_pulse: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct StruktureLaneValue {
    pub id: [c_char; 64],
    pub value: f64,
}

pub struct StruktureContext {
    previous_sync: Option<SyncOutput>,
}

fn set_error(message: impl Into<String>) -> i32 {
    LAST_ERROR.with(|slot| *slot.borrow_mut() = message.into());
    -1
}

fn clear_error() {
    LAST_ERROR.with(|slot| slot.borrow_mut().clear());
}

fn from_sync_input(input: StruktureSyncInput) -> SyncInput {
    SyncInput {
        current_bpm: input.current_bpm,
        original_bpm: input.original_bpm,
        time_seconds: input.time_seconds,
        time_normalized: input.time_normalized,
        latency_ms: input.latency_ms,
        min_playback_rate: input.min_playback_rate,
        max_playback_rate: input.max_playback_rate,
        beat_current: input.beat_current,
        beat_in_bar: input.beat_in_bar,
        bar_current: input.bar_current,
        phrase_current: input.phrase_current,
        beats_per_bar: input.beats_per_bar,
        phrase_bars: input.phrase_bars,
        is_downbeat: input.is_downbeat != 0,
        locked: input.locked != 0,
        provided_flags: input.provided_flags,
    }
}

fn to_sync_output(output: SyncOutput) -> StruktureSyncOutput {
    StruktureSyncOutput {
        current_bpm: output.current_bpm,
        original_bpm: output.original_bpm,
        tempo_ratio: output.tempo_ratio,
        playback_rate: output.playback_rate,
        latency_ms: output.latency_ms,
        locked: output.locked as u8,
        time_seconds: output.time_seconds,
        time_normalized: output.time_normalized,
        beat_current: output.beat_current,
        beat_in_bar: output.beat_in_bar,
        beat_phase: output.beat_phase,
        beat_pulse: output.beat_pulse,
        is_downbeat: output.is_downbeat as u8,
        bar_current: output.bar_current,
        bar_phase: output.bar_phase,
        bar_pulse: output.bar_pulse,
        phrase_current: output.phrase_current,
        phrase_phase: output.phrase_phase,
        phrase_pulse: output.phrase_pulse,
    }
}

unsafe fn cstr_to_str<'a>(ptr: *const c_char) -> Result<&'a str, &'static str> {
    if ptr.is_null() {
        return Err("null string pointer");
    }
    CStr::from_ptr(ptr).to_str().map_err(|_| "string is not valid UTF-8")
}

fn write_c_string(dst: *mut c_char, dst_len: usize, value: &str) -> i32 {
    if dst.is_null() || dst_len == 0 {
        return set_error("output buffer is null or empty");
    }
    let bytes = value.as_bytes();
    let count = bytes.len().min(dst_len.saturating_sub(1));
    unsafe {
        ptr::copy_nonoverlapping(bytes.as_ptr(), dst.cast::<u8>(), count);
        *dst.add(count) = 0;
    }
    clear_error();
    count as i32
}

fn copy_c_string(dst: *mut c_char, dst_len: usize, value: &str) -> i32 {
    if dst.is_null() || dst_len == 0 {
        return -1;
    }
    let bytes = value.as_bytes();
    let count = bytes.len().min(dst_len.saturating_sub(1));
    unsafe {
        ptr::copy_nonoverlapping(bytes.as_ptr(), dst.cast::<u8>(), count);
        *dst.add(count) = 0;
    }
    count as i32
}

#[no_mangle]
pub extern "C" fn strukture_context_create() -> *mut StruktureContext {
    clear_error();
    Box::into_raw(Box::new(StruktureContext { previous_sync: None }))
}

#[no_mangle]
pub unsafe extern "C" fn strukture_context_destroy(ctx: *mut StruktureContext) {
    if !ctx.is_null() {
        drop(Box::from_raw(ctx));
    }
}

#[no_mangle]
pub unsafe extern "C" fn strukture_context_reset(ctx: *mut StruktureContext) -> i32 {
    let Some(ctx) = ctx.as_mut() else {
        return set_error("context is null");
    };
    ctx.previous_sync = None;
    clear_error();
    0
}

#[no_mangle]
pub unsafe extern "C" fn strukture_update_sync_frame(
    ctx: *mut StruktureContext,
    input: StruktureSyncInput,
    output: *mut StruktureSyncOutput,
) -> i32 {
    let Some(ctx) = ctx.as_mut() else {
        return set_error("context is null");
    };
    let Some(output) = output.as_mut() else {
        return set_error("sync output pointer is null");
    };
    let next = update_sync_frame(from_sync_input(input), ctx.previous_sync);
    ctx.previous_sync = Some(next);
    *output = to_sync_output(next);
    clear_error();
    0
}

#[no_mangle]
pub extern "C" fn strukture_format_timecode(
    seconds: f64,
    rate: i32,
    out: *mut c_char,
    out_len: usize,
) -> i32 {
    let tc = format_timecode(seconds, SmpteRate::from_i32(rate));
    write_c_string(out, out_len, &tc)
}

#[no_mangle]
pub unsafe extern "C" fn strukture_eval_parameter_lanes(
    lanes_json: *const c_char,
    animations_json: *const c_char,
    time_seconds: f64,
    out_values: *mut StruktureLaneValue,
    out_capacity: usize,
    out_count: *mut usize,
) -> i32 {
    if out_values.is_null() || out_count.is_null() {
        return set_error("lane output buffer or count pointer is null");
    }
    let lanes_json = match cstr_to_str(lanes_json) {
        Ok(v) => v,
        Err(e) => return set_error(e),
    };
    let animations_json = match cstr_to_str(animations_json) {
        Ok(v) => v,
        Err(e) => return set_error(e),
    };
    let values = match eval_parameter_lanes_json(lanes_json, animations_json, time_seconds) {
        Ok(v) => v,
        Err(e) => return set_error(e.to_string()),
    };
    let count = values.len().min(out_capacity);
    for (idx, value) in values.iter().take(count).enumerate() {
        let slot = &mut *out_values.add(idx);
        slot.id = [0 as c_char; 64];
        let bytes = value.id.as_bytes();
        let len = bytes.len().min(63);
        ptr::copy_nonoverlapping(bytes.as_ptr(), slot.id.as_mut_ptr().cast::<u8>(), len);
        slot.value = value.value;
    }
    *out_count = count;
    clear_error();
    0
}

#[no_mangle]
pub extern "C" fn strukture_last_error(out: *mut c_char, out_len: usize) -> i32 {
    LAST_ERROR.with(|slot| copy_c_string(out, out_len, &slot.borrow()))
}
