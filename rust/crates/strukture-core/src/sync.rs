#[derive(Clone, Copy, Debug)]
pub struct SyncInput {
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
    pub is_downbeat: bool,
    pub locked: bool,
    pub provided_flags: u32,
}

pub const PROVIDED_BEAT: u32 = 1 << 0;
pub const PROVIDED_BEAT_IN_BAR: u32 = 1 << 1;
pub const PROVIDED_DOWNBEAT: u32 = 1 << 2;
pub const PROVIDED_BAR: u32 = 1 << 3;
pub const PROVIDED_PHRASE: u32 = 1 << 4;

#[derive(Clone, Copy, Debug, Default)]
pub struct SyncOutput {
    pub current_bpm: f64,
    pub original_bpm: f64,
    pub tempo_ratio: f64,
    pub playback_rate: f64,
    pub latency_ms: f64,
    pub locked: bool,
    pub time_seconds: f64,
    pub time_normalized: f64,
    pub beat_current: i32,
    pub beat_in_bar: i32,
    pub beat_phase: f64,
    pub beat_pulse: f64,
    pub is_downbeat: bool,
    pub bar_current: i32,
    pub bar_phase: f64,
    pub bar_pulse: f64,
    pub phrase_current: i32,
    pub phrase_phase: f64,
    pub phrase_pulse: f64,
}

fn clamp(value: f64, lo: f64, hi: f64) -> f64 {
    value.max(lo).min(hi)
}

fn safe_bpm(value: f64, fallback: f64) -> f64 {
    if value.is_finite() && value > 0.0 { value } else { fallback.max(1.0) }
}

fn frac(value: f64) -> f64 {
    value - value.floor()
}

pub fn update_sync_frame(input: SyncInput, previous: Option<SyncOutput>) -> SyncOutput {
    let current_bpm = safe_bpm(input.current_bpm, 120.0);
    let original_bpm = safe_bpm(input.original_bpm, current_bpm);
    let tempo_ratio = current_bpm / original_bpm;
    let max_rate = input.max_playback_rate.max(input.min_playback_rate);
    let playback_rate = clamp(tempo_ratio, input.min_playback_rate, max_rate);
    let beats_per_bar = input.beats_per_bar.max(1);
    let phrase_bars = input.phrase_bars.max(1);
    let adjusted_time = (input.time_seconds + input.latency_ms * 0.001).max(0.0);
    let beats = if current_bpm > 0.0 { adjusted_time * current_bpm / 60.0 } else { 0.0 };
    let bars = beats / beats_per_bar as f64;
    let phrases = bars / phrase_bars as f64;

    let mut beat_current = input.beat_current;
    let mut beat_in_bar = input.beat_in_bar;
    let mut bar_current = input.bar_current;
    let mut phrase_current = input.phrase_current;
    let mut is_downbeat = input.is_downbeat;

    if (input.provided_flags & PROVIDED_BEAT) == 0 {
        beat_current = beats.floor() as i32;
    }
    if (input.provided_flags & PROVIDED_BEAT_IN_BAR) == 0 {
        beat_in_bar = (beat_current.rem_euclid(beats_per_bar)) + 1;
    }
    if (input.provided_flags & PROVIDED_DOWNBEAT) == 0 {
        is_downbeat = beat_in_bar == 1;
    }
    if (input.provided_flags & PROVIDED_BAR) == 0 {
        bar_current = (beats / beats_per_bar as f64).floor() as i32 + 1;
    }
    if (input.provided_flags & PROVIDED_PHRASE) == 0 {
        phrase_current = ((bar_current - 1) / phrase_bars) + 1;
    }

    beat_in_bar = beat_in_bar.max(1);
    bar_current = bar_current.max(1);
    phrase_current = phrase_current.max(1);

    let prev = previous.unwrap_or_default();
    SyncOutput {
        current_bpm,
        original_bpm,
        tempo_ratio,
        playback_rate,
        latency_ms: input.latency_ms,
        locked: input.locked,
        time_seconds: input.time_seconds.max(0.0),
        time_normalized: clamp(input.time_normalized, 0.0, 1.0),
        beat_current,
        beat_in_bar,
        beat_phase: frac(beats),
        beat_pulse: if previous.is_some() && beat_current != prev.beat_current { 1.0 } else { 0.0 },
        is_downbeat,
        bar_current,
        bar_phase: frac(bars),
        bar_pulse: if previous.is_some() && bar_current != prev.bar_current { 1.0 } else { 0.0 },
        phrase_current,
        phrase_phase: frac(phrases),
        phrase_pulse: if previous.is_some() && phrase_current != prev.phrase_current { 1.0 } else { 0.0 },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input_at(time_seconds: f64) -> SyncInput {
        SyncInput {
            current_bpm: 120.0,
            original_bpm: 120.0,
            time_seconds,
            time_normalized: time_seconds / 60.0,
            latency_ms: 0.0,
            min_playback_rate: 0.5,
            max_playback_rate: 2.0,
            beat_current: 0,
            beat_in_bar: 1,
            bar_current: 1,
            phrase_current: 1,
            beats_per_bar: 4,
            phrase_bars: 8,
            is_downbeat: false,
            locked: true,
            provided_flags: 0,
        }
    }

    #[test]
    fn derives_grid_from_time() {
        let out = update_sync_frame(input_at(2.25), None);
        assert_eq!(out.beat_current, 4);
        assert_eq!(out.beat_in_bar, 1);
        assert_eq!(out.bar_current, 2);
        assert!(out.is_downbeat);
        assert!((out.beat_phase - 0.5).abs() < 0.0001);
    }

    #[test]
    fn pulses_on_edges() {
        let a = update_sync_frame(input_at(0.1), None);
        let b = update_sync_frame(input_at(0.6), Some(a));
        assert_eq!(b.beat_current, 1);
        assert_eq!(b.beat_pulse, 1.0);
    }
}

