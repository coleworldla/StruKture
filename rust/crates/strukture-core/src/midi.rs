use serde::{Deserialize, Serialize};

const MAX_TRANSCRIPTION_FRAMES: usize = 2_000_000;
const MAX_PROBABILITY_CELLS: usize = 16_000_000;

/// A model window before deterministic overlap averaging.  The ML engine is
/// intentionally outside this crate; this type only carries its probabilities.
#[derive(Clone, Debug, PartialEq)]
pub struct TranscriptionWindow {
    pub start_frame: usize,
    pub onset: Vec<Vec<f32>>,
    pub frame: Vec<Vec<f32>>,
    pub velocity: Option<Vec<Vec<f32>>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProbabilityGrid {
    pub onset: Vec<Vec<f32>>,
    pub frame: Vec<Vec<f32>>,
    pub velocity: Vec<Vec<f32>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct NoteDecodeOptions {
    pub frames_per_second: f64,
    pub first_midi_pitch: u8,
    pub onset_high: f32,
    pub onset_low: f32,
    pub frame_on: f32,
    pub frame_off: f32,
    pub minimum_note_ms: f64,
    pub minimum_ioi_ms: f64,
    pub source_stem_id: String,
    pub source_fingerprint: String,
    pub generated_by: String,
    pub model_sha256: String,
}

impl Default for NoteDecodeOptions {
    fn default() -> Self {
        Self {
            frames_per_second: 100.0,
            first_midi_pitch: 21,
            onset_high: 0.5,
            onset_low: 0.3,
            frame_on: 0.3,
            frame_off: 0.15,
            minimum_note_ms: 80.0,
            minimum_ioi_ms: 50.0,
            source_stem_id: String::new(),
            source_fingerprint: String::new(),
            generated_by: String::new(),
            model_sha256: String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiNoteCandidate {
    pub id: String,
    pub pitch_midi: u8,
    pub start_sec: f64,
    pub end_sec: f64,
    pub velocity: u8,
    pub confidence: f32,
    pub source_stem_id: String,
    pub source_fingerprint: String,
    pub generated_by: String,
    pub model_sha256: String,
    pub review_status: String,
    pub trusted: bool,
}

fn valid_matrix(matrix: &[Vec<f32>], frames: usize, pitches: usize) -> bool {
    matrix.len() == frames && matrix.iter().all(|row| row.len() == pitches)
}

/// Averages overlapping inference windows by absolute frame.  Invalid or
/// non-finite values are treated as zero, keeping the result deterministic.
pub fn average_transcription_windows(
    windows: &[TranscriptionWindow],
    pitch_count: usize,
) -> Result<ProbabilityGrid, String> {
    if windows.is_empty() || pitch_count == 0 || pitch_count > 128 {
        return Err("at least one non-empty transcription window is required".into());
    }

    let mut frame_count = 0usize;
    for window in windows {
        let rows = window.onset.len();
        if rows == 0
            || !valid_matrix(&window.onset, rows, pitch_count)
            || !valid_matrix(&window.frame, rows, pitch_count)
            || window
                .velocity
                .as_ref()
                .is_some_and(|matrix| !valid_matrix(matrix, rows, pitch_count))
        {
            return Err("transcription window matrices have inconsistent dimensions".into());
        }
        let end_frame: usize = window
            .start_frame
            .checked_add(rows)
            .ok_or_else(|| "transcription window frame range overflows".to_string())?;
        frame_count = frame_count.max(end_frame);
    }
    if frame_count > MAX_TRANSCRIPTION_FRAMES
        || frame_count
            .checked_mul(pitch_count)
            .map_or(true, |cells| cells > MAX_PROBABILITY_CELLS)
    {
        return Err("transcription probability grid exceeds bounded capacity".into());
    }

    let mut onset = vec![vec![0.0f32; pitch_count]; frame_count];
    let mut frame = vec![vec![0.0f32; pitch_count]; frame_count];
    let mut velocity = vec![vec![0.0f32; pitch_count]; frame_count];
    let mut counts = vec![0u32; frame_count];

    for window in windows {
        for (local_frame, onset_row) in window.onset.iter().enumerate() {
            let absolute_frame = window.start_frame + local_frame;
            counts[absolute_frame] += 1;
            for pitch in 0..pitch_count {
                onset[absolute_frame][pitch] += finite_probability(onset_row[pitch]);
                frame[absolute_frame][pitch] += finite_probability(window.frame[local_frame][pitch]);
                velocity[absolute_frame][pitch] += window
                    .velocity
                    .as_ref()
                    .map(|matrix| finite_probability(matrix[local_frame][pitch]))
                    .unwrap_or_else(|| finite_probability(window.frame[local_frame][pitch]));
            }
        }
    }

    for absolute_frame in 0..frame_count {
        let divisor = counts[absolute_frame].max(1) as f32;
        for pitch in 0..pitch_count {
            onset[absolute_frame][pitch] /= divisor;
            frame[absolute_frame][pitch] /= divisor;
            velocity[absolute_frame][pitch] /= divisor;
        }
    }

    Ok(ProbabilityGrid {
        onset,
        frame,
        velocity,
    })
}

fn finite_probability(value: f32) -> f32 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn frame_count_from_ms(milliseconds: f64, frames_per_second: f64) -> usize {
    ((milliseconds.max(0.0) / 1000.0) * frames_per_second).ceil() as usize
}

fn candidate_id(options: &NoteDecodeOptions, pitch: u8, start: usize, end: usize) -> String {
    let stem = options
        .source_stem_id
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() { character } else { '_' })
        .collect::<String>();
    let engine = options
        .generated_by
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() { character } else { '_' })
        .collect::<String>();
    let settings = format!(
        "{:x}_{:x}_{:x}_{:x}_{:x}_{:x}_{:x}_{:x}",
        options.frames_per_second.to_bits(),
        options.first_midi_pitch,
        options.onset_high.to_bits(),
        options.onset_low.to_bits(),
        options.frame_on.to_bits(),
        options.frame_off.to_bits(),
        options.minimum_note_ms.to_bits(),
        options.minimum_ioi_ms.to_bits()
    );
    format!(
        "midi_{}_{}_{}_{}_{}_{}_{}_{}",
        options.source_fingerprint, options.model_sha256, stem, engine, settings, pitch, start, end
    )
}

fn finish_note(
    candidates: &mut Vec<MidiNoteCandidate>,
    options: &NoteDecodeOptions,
    pitch_index: usize,
    start: usize,
    end: usize,
    confidence: f32,
    velocity_probability: f32,
    minimum_frames: usize,
) {
    if end.saturating_sub(start) < minimum_frames {
        return;
    }
    let pitch = options.first_midi_pitch.saturating_add(pitch_index as u8);
    let frames_per_second = options.frames_per_second;
    candidates.push(MidiNoteCandidate {
        id: candidate_id(options, pitch, start, end),
        pitch_midi: pitch,
        start_sec: start as f64 / frames_per_second,
        end_sec: end as f64 / frames_per_second,
        velocity: (finite_probability(velocity_probability) * 126.0).round() as u8 + 1,
        confidence: finite_probability(confidence),
        source_stem_id: options.source_stem_id.clone(),
        source_fingerprint: options.source_fingerprint.clone(),
        generated_by: options.generated_by.clone(),
        model_sha256: options.model_sha256.clone(),
        review_status: "candidate".into(),
        trusted: false,
    });
}

/// Converts averaged onset/frame probabilities into review-only note
/// candidates using hysteresis, minimum duration, and minimum inter-onset
/// interval.  It never marks generated notes as trusted training labels.
pub fn decode_note_candidates(
    grid: &ProbabilityGrid,
    options: &NoteDecodeOptions,
) -> Result<Vec<MidiNoteCandidate>, String> {
    if !options.frames_per_second.is_finite() || options.frames_per_second <= 0.0 {
        return Err("frames_per_second must be finite and positive".into());
    }
    let is_sha256 = |value: &str| {
        value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
    };
    if options.source_stem_id.trim().is_empty()
        || options.source_stem_id.len() > 120
        || options.generated_by.trim().is_empty()
        || options.generated_by.len() > 120
        || !is_sha256(&options.source_fingerprint)
        || !is_sha256(&options.model_sha256)
    {
        return Err("stem, engine, source SHA-256, and model SHA-256 provenance are required".into());
    }
    if !options.minimum_note_ms.is_finite()
        || !options.minimum_ioi_ms.is_finite()
        || options.minimum_note_ms <= 0.0
        || options.minimum_ioi_ms < 0.0
        || !options.onset_high.is_finite()
        || !options.onset_low.is_finite()
        || !options.frame_on.is_finite()
        || !options.frame_off.is_finite()
        || !(0.0 < options.onset_low && options.onset_low < options.onset_high && options.onset_high <= 1.0)
        || !(0.0 < options.frame_off && options.frame_off < options.frame_on && options.frame_on <= 1.0)
    {
        return Err("note decoding thresholds and durations are invalid".into());
    }
    let frames = grid.onset.len();
    if frames == 0 {
        return Ok(Vec::new());
    }
    let pitches = grid.onset[0].len();
    if pitches == 0
        || !valid_matrix(&grid.onset, frames, pitches)
        || !valid_matrix(&grid.frame, frames, pitches)
        || !valid_matrix(&grid.velocity, frames, pitches)
        || pitches > (128usize.saturating_sub(options.first_midi_pitch as usize))
    {
        return Err("probability grid has inconsistent or out-of-range dimensions".into());
    }

    let minimum_frames = frame_count_from_ms(options.minimum_note_ms, options.frames_per_second).max(1);
    let minimum_ioi = frame_count_from_ms(options.minimum_ioi_ms, options.frames_per_second).max(1);
    let onset_high = finite_probability(options.onset_high);
    let onset_low = finite_probability(options.onset_low).min(onset_high);
    let frame_on = finite_probability(options.frame_on);
    let frame_off = finite_probability(options.frame_off).min(frame_on);
    let mut candidates = Vec::new();

    for pitch in 0..pitches {
        let mut onset_armed = true;
        let mut active_start: Option<usize> = None;
        let mut last_accepted_start: Option<usize> = None;
        let mut peak_confidence = 0.0f32;
        let mut peak_velocity = 0.0f32;

        for frame_index in 0..frames {
            let onset = finite_probability(grid.onset[frame_index][pitch]);
            let activation = finite_probability(grid.frame[frame_index][pitch]);
            let velocity = finite_probability(grid.velocity[frame_index][pitch]);
            if onset <= onset_low {
                onset_armed = true;
            }
            let onset_crossed = onset_armed && onset >= onset_high;
            if onset_crossed {
                onset_armed = false;
            }

            match active_start {
                None if last_accepted_start
                    .map(|last| onset_crossed && frame_index.saturating_sub(last) >= minimum_ioi)
                    .unwrap_or(onset_crossed || activation >= frame_on) => {
                    active_start = Some(frame_index);
                    last_accepted_start = Some(frame_index);
                    peak_confidence = onset.max(activation);
                    peak_velocity = velocity;
                }
                Some(start) => {
                    peak_confidence = peak_confidence.max(onset).max(activation);
                    peak_velocity = peak_velocity.max(velocity);
                    if onset_crossed && frame_index.saturating_sub(start) >= minimum_ioi {
                        finish_note(
                            &mut candidates,
                            options,
                            pitch,
                            start,
                            frame_index,
                            peak_confidence,
                            peak_velocity,
                            minimum_frames,
                        );
                        active_start = Some(frame_index);
                        last_accepted_start = Some(frame_index);
                        peak_confidence = onset.max(activation);
                        peak_velocity = velocity;
                    } else if activation < frame_off {
                        finish_note(
                            &mut candidates,
                            options,
                            pitch,
                            start,
                            frame_index,
                            peak_confidence,
                            peak_velocity,
                            minimum_frames,
                        );
                        active_start = None;
                        peak_confidence = 0.0;
                        peak_velocity = 0.0;
                    }
                }
                None => {}
            }
        }

        if let Some(start) = active_start {
            finish_note(
                &mut candidates,
                options,
                pitch,
                start,
                frames,
                peak_confidence,
                peak_velocity,
                minimum_frames,
            );
        }
    }

    candidates.sort_by(|left, right| {
        left.start_sec
            .total_cmp(&right.start_sec)
            .then(left.pitch_midi.cmp(&right.pitch_midi))
            .then(left.end_sec.total_cmp(&right.end_sec))
    });
    Ok(candidates)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options() -> NoteDecodeOptions {
        NoteDecodeOptions {
            frames_per_second: 100.0,
            first_midi_pitch: 60,
            minimum_note_ms: 20.0,
            minimum_ioi_ms: 30.0,
            source_stem_id: "stem_bass".into(),
            source_fingerprint: "abcdef0123456789".repeat(4),
            generated_by: "reviewed-engine@1".into(),
            model_sha256: "1234567890abcdef".repeat(4),
            ..Default::default()
        }
    }

    #[test]
    fn averages_overlapping_windows_before_decoding() {
        let first = TranscriptionWindow {
            start_frame: 0,
            onset: vec![vec![0.8], vec![0.0]],
            frame: vec![vec![0.6], vec![0.8]],
            velocity: None,
        };
        let second = TranscriptionWindow {
            start_frame: 1,
            onset: vec![vec![0.2], vec![0.0]],
            frame: vec![vec![0.4], vec![0.0]],
            velocity: Some(vec![vec![0.5], vec![0.0]]),
        };
        let grid = average_transcription_windows(&[first, second], 1).unwrap();
        assert_eq!(grid.onset.len(), 3);
        assert!((grid.onset[1][0] - 0.1).abs() < 0.0001);
        assert!((grid.frame[1][0] - 0.6).abs() < 0.0001);
    }

    #[test]
    fn decodes_review_only_candidates_with_stable_lineage() {
        let grid = ProbabilityGrid {
            onset: vec![vec![0.8], vec![0.6], vec![0.0], vec![0.0]],
            frame: vec![vec![0.7], vec![0.8], vec![0.7], vec![0.0]],
            velocity: vec![vec![0.75], vec![0.8], vec![0.7], vec![0.0]],
        };
        let notes = decode_note_candidates(&grid, &options()).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].pitch_midi, 60);
        assert_eq!(notes[0].review_status, "candidate");
        assert!(!notes[0].trusted);
        assert_eq!(notes[0].source_stem_id, "stem_bass");
        assert!(notes[0].id.contains("_stem_bass_reviewed_engine_1_"));
    }

    #[test]
    fn hysteresis_and_minimum_duration_reject_short_retrigger_noise() {
        let grid = ProbabilityGrid {
            onset: vec![vec![0.8], vec![0.1], vec![0.8], vec![0.1], vec![0.0]],
            frame: vec![vec![0.8], vec![0.0], vec![0.8], vec![0.0], vec![0.0]],
            velocity: vec![vec![0.8]; 5],
        };
        let mut settings = options();
        settings.minimum_note_ms = 30.0;
        assert!(decode_note_candidates(&grid, &settings).unwrap().is_empty());
    }

    #[test]
    fn rejects_non_finite_clock_rate() {
        let grid = ProbabilityGrid {
            onset: vec![vec![0.0]],
            frame: vec![vec![0.0]],
            velocity: vec![vec![0.0]],
        };
        let mut settings = options();
        settings.frames_per_second = f64::NAN;
        assert!(decode_note_candidates(&grid, &settings).is_err());
    }

    #[test]
    fn rejects_missing_provenance_and_zero_thresholds() {
        let grid = ProbabilityGrid {
            onset: vec![vec![0.0]],
            frame: vec![vec![0.0]],
            velocity: vec![vec![0.0]],
        };
        let mut settings = options();
        settings.source_stem_id.clear();
        assert!(decode_note_candidates(&grid, &settings).is_err());
        let mut settings = options();
        settings.onset_high = 0.0;
        assert!(decode_note_candidates(&grid, &settings).is_err());
    }

    #[test]
    fn minimum_ioi_applies_after_a_note_has_ended() {
        let grid = ProbabilityGrid {
            onset: vec![vec![0.8], vec![0.0], vec![0.0], vec![0.8], vec![0.0], vec![0.0]],
            frame: vec![vec![0.8], vec![0.8], vec![0.0], vec![0.8], vec![0.8], vec![0.0]],
            velocity: vec![vec![0.8]; 6],
        };
        let mut settings = options();
        settings.minimum_ioi_ms = 50.0;
        let notes = decode_note_candidates(&grid, &settings).unwrap();
        assert_eq!(notes.len(), 1);
    }

    #[test]
    fn overlapping_window_capacity_is_bounded() {
        let window = TranscriptionWindow {
            start_frame: usize::MAX,
            onset: vec![vec![0.0]],
            frame: vec![vec![0.0]],
            velocity: None,
        };
        assert!(average_transcription_windows(&[window], 1).is_err());
    }

    #[test]
    fn candidate_identity_binds_clock_rate_settings() {
        let grid = ProbabilityGrid {
            onset: vec![vec![0.8], vec![0.0], vec![0.0]],
            frame: vec![vec![0.8], vec![0.8], vec![0.0]],
            velocity: vec![vec![0.8]; 3],
        };
        let first = decode_note_candidates(&grid, &options()).unwrap();
        let mut slower = options();
        slower.frames_per_second = 50.0;
        let second = decode_note_candidates(&grid, &slower).unwrap();
        assert_ne!(first[0].id, second[0].id);
        assert_ne!(first[0].end_sec, second[0].end_sec);
    }
}
