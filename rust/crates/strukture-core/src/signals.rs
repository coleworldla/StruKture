use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignalCategory {
    Trigger,
    Audio,
    Density,
    Beat,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ClockMove {
    Advance,
    LoopWrap,
    Seek,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignalEvent {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub provenance_id: String,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default)]
    pub end_sec: f64,
    #[serde(default = "default_one")]
    pub value: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignalSpec {
    pub id: String,
    pub category: SignalCategory,
    #[serde(default)]
    pub attack_sec: f64,
    #[serde(default)]
    pub release_sec: f64,
    #[serde(default = "default_window")]
    pub window_sec: f64,
    #[serde(default = "default_period")]
    pub period_sec: f64,
    #[serde(default)]
    pub phase_offset_sec: f64,
    #[serde(default)]
    pub gate: f64,
    #[serde(default)]
    pub range_min: f64,
    #[serde(default = "default_one")]
    pub range_max: f64,
    #[serde(default)]
    pub curve: SignalCurve,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignalCurve {
    #[default]
    Linear,
    Smoothstep,
    Square,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct SignalEval {
    pub id: String,
    pub value: f64,
    pub event_count: usize,
    pub triggered_event_ids: Vec<String>,
    pub provenance_ids: Vec<String>,
}

fn default_one() -> f64 {
    1.0
}

fn default_window() -> f64 {
    1.0
}

fn default_period() -> f64 {
    0.5
}

fn finite(value: f64, fallback: f64) -> f64 {
    if value.is_finite() { value } else { fallback }
}

fn clamp01(value: f64) -> f64 {
    finite(value, 0.0).clamp(0.0, 1.0)
}

fn curve_value(value: f64, curve: SignalCurve) -> f64 {
    let value = clamp01(value);
    match curve {
        SignalCurve::Linear => value,
        SignalCurve::Smoothstep => value * value * (3.0 - 2.0 * value),
        SignalCurve::Square => value * value,
    }
}

fn normalized_event(event: &SignalEvent) -> SignalEvent {
    let start = finite(event.start_sec, 0.0).max(0.0);
    let end = finite(event.end_sec, start).max(start);
    SignalEvent {
        id: event.id.clone(),
        provenance_id: event.provenance_id.clone(),
        start_sec: start,
        end_sec: end,
        value: clamp01(event.value),
    }
}

fn sorted_events(events: &[SignalEvent]) -> Vec<SignalEvent> {
    let mut sorted: Vec<_> = events.iter().map(normalized_event).collect();
    sorted.sort_by(|left, right| {
        left.start_sec
            .total_cmp(&right.start_sec)
            .then_with(|| left.end_sec.total_cmp(&right.end_sec))
            .then_with(|| left.id.cmp(&right.id))
    });
    sorted
}

fn active_event_value(event: &SignalEvent, time_sec: f64, attack_sec: f64, release_sec: f64) -> f64 {
    // Signal Note intervals are canonical half-open intervals [start, end).
    if time_sec < event.start_sec || time_sec >= event.end_sec {
        return 0.0;
    }
    let mut envelope: f64 = 1.0;
    if attack_sec > 0.0 {
        envelope = envelope.min((time_sec - event.start_sec) / attack_sec);
    }
    if release_sec > 0.0 {
        envelope = envelope.min((event.end_sec - time_sec) / release_sec);
    }
    event.value * clamp01(envelope)
}

pub fn count_events(events: &[SignalEvent], time_sec: f64, window_sec: f64) -> usize {
    events_in_window(events, time_sec, window_sec).len()
}

fn events_in_window(events: &[SignalEvent], time_sec: f64, window_sec: f64) -> Vec<SignalEvent> {
    let time = finite(time_sec, 0.0).max(0.0);
    let window = finite(window_sec, 1.0).max(f64::EPSILON);
    let lower = (time - window).max(0.0);
    sorted_events(events)
        .iter()
        .filter(|event| event.start_sec >= lower && event.start_sec < time)
        .cloned()
        .collect()
}

pub fn triggered_events(
    events: &[SignalEvent],
    previous_sec: f64,
    current_sec: f64,
    duration_sec: f64,
    clock_move: ClockMove,
) -> Vec<SignalEvent> {
    let previous = finite(previous_sec, 0.0).max(0.0);
    let current = finite(current_sec, previous).max(0.0);
    let duration = finite(duration_sec, current.max(previous)).max(current.max(previous));
    if clock_move == ClockMove::Seek {
        return Vec::new();
    }
    let sorted = sorted_events(events);
    match clock_move {
        ClockMove::Advance => sorted
            .into_iter()
            .filter(|event| event.start_sec > previous && event.start_sec <= current)
            .collect(),
        ClockMove::LoopWrap => sorted
            .iter()
            .filter(|event| event.start_sec > previous && event.start_sec < duration)
            .cloned()
            .chain(sorted.iter().filter(|event| event.start_sec <= current).cloned())
            .collect(),
        ClockMove::Seek => Vec::new(),
    }
}

fn sample_audio(events: &[SignalEvent], time_sec: f64) -> (f64, Vec<SignalEvent>) {
    let sorted = sorted_events(events);
    if sorted.is_empty() {
        return (0.0, Vec::new());
    }
    if time_sec < sorted[0].start_sec {
        return (0.0, Vec::new());
    }
    if time_sec == sorted[0].start_sec {
        return (sorted[0].value, vec![sorted[0].clone()]);
    }
    for pair in sorted.windows(2) {
        let left = &pair[0];
        let right = &pair[1];
        if time_sec < right.start_sec {
            let span = (right.start_sec - left.start_sec).max(f64::EPSILON);
            let mix = clamp01((time_sec - left.start_sec) / span);
            return (
                left.value + (right.value - left.value) * mix,
                vec![left.clone(), right.clone()],
            );
        }
        if time_sec == right.start_sec {
            return (right.value, vec![right.clone()]);
        }
    }
    sorted
        .last()
        .map(|event| (event.value, vec![event.clone()]))
        .unwrap_or((0.0, Vec::new()))
}

pub fn evaluate_signal(
    spec: &SignalSpec,
    events: &[SignalEvent],
    previous_sec: f64,
    current_sec: f64,
    duration_sec: f64,
    clock_move: ClockMove,
) -> SignalEval {
    let current = finite(current_sec, 0.0).max(0.0);
    let window = finite(spec.window_sec, 1.0).max(f64::EPSILON);
    let attack = finite(spec.attack_sec, 0.0).max(0.0);
    let release = finite(spec.release_sec, 0.0).max(0.0);
    let triggered = triggered_events(events, previous_sec, current, duration_sec, clock_move);
    let window_events = events_in_window(events, current, window);
    let event_count = window_events.len();
    let sorted = sorted_events(events);
    let mut contributors = Vec::new();
    let raw = match spec.category {
        SignalCategory::Trigger => {
            if clock_move == ClockMove::Seek {
                0.0
            } else {
                contributors.extend(triggered.iter().cloned());
                let mut value = triggered.iter().map(|event| event.value).fold(0.0, f64::max);
                for event in &sorted {
                    let active = active_event_value(event, current, attack, release);
                    if active > 0.0 {
                        contributors.push(event.clone());
                        value = value.max(active);
                    }
                }
                value
            }
        }
        SignalCategory::Audio => {
            let (value, audio_contributors) = sample_audio(events, current);
            contributors = audio_contributors;
            value
        }
        SignalCategory::Density => {
            contributors = window_events.clone();
            clamp01(event_count as f64 / window)
        }
        SignalCategory::Beat => {
            let period = finite(spec.period_sec, 0.5).max(f64::EPSILON);
            let phase = ((current - finite(spec.phase_offset_sec, 0.0)) / period).rem_euclid(1.0);
            1.0 - phase
        }
    };
    let gated = if raw >= clamp01(spec.gate) { raw } else { 0.0 };
    let curved = curve_value(gated, spec.curve);
    let minimum = finite(spec.range_min, 0.0);
    let maximum = finite(spec.range_max, 1.0).max(minimum);
    let value = minimum + curved * (maximum - minimum);
    let mut provenance_ids: Vec<String> = contributors
        .iter()
        .filter_map(|event| (!event.provenance_id.is_empty()).then_some(event.provenance_id.clone()))
        .collect();
    provenance_ids.sort();
    provenance_ids.dedup();
    SignalEval {
        id: spec.id.clone(),
        value: finite(value, minimum).clamp(minimum, maximum),
        event_count,
        triggered_event_ids: triggered.iter().map(|event| event.id.clone()).collect(),
        provenance_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(category: SignalCategory) -> SignalSpec {
        SignalSpec {
            id: "signal".to_string(),
            category,
            attack_sec: 0.0,
            release_sec: 0.0,
            window_sec: 1.0,
            period_sec: 0.5,
            phase_offset_sec: 0.0,
            gate: 0.0,
            range_min: 0.0,
            range_max: 1.0,
            curve: SignalCurve::Linear,
        }
    }

    fn event(id: &str, start: f64, end: f64) -> SignalEvent {
        SignalEvent {
            id: id.to_string(),
            provenance_id: format!("source-{id}"),
            start_sec: start,
            end_sec: end,
            value: 1.0,
        }
    }

    #[test]
    fn note_intervals_are_half_open() {
        let events = [event("a", 0.0, 1.0), event("b", 1.0, 2.0)];
        let evaluated = evaluate_signal(&spec(SignalCategory::Trigger), &events, 0.9, 1.0, 2.0, ClockMove::Advance);
        assert_eq!(evaluated.value, 1.0);
        let first_only = evaluate_signal(&spec(SignalCategory::Trigger), &events[..1], 0.9, 1.0, 2.0, ClockMove::Advance);
        assert_eq!(first_only.value, 0.0);
    }

    #[test]
    fn backwards_seek_does_not_trigger_events() {
        let events = [event("a", 1.0, 1.5), event("b", 4.0, 4.5)];
        let triggered = triggered_events(&events, 5.0, 0.5, 6.0, ClockMove::Seek);
        assert!(triggered.is_empty());
    }

    #[test]
    fn loop_wrap_triggers_only_crossed_ranges() {
        let events = [event("end", 9.8, 9.9), event("start", 0.1, 0.2), event("middle", 5.0, 5.1)];
        let triggered = triggered_events(&events, 9.5, 0.2, 10.0, ClockMove::LoopWrap);
        assert_eq!(triggered.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), vec!["end", "start"]);
    }

    #[test]
    fn density_uses_half_open_window_and_provenance_is_stable() {
        let events = [event("z", 1.0, 1.2), event("a", 1.5, 1.7), event("edge", 2.0, 2.1)];
        let evaluated = evaluate_signal(&spec(SignalCategory::Density), &events, 1.0, 2.0, 3.0, ClockMove::Advance);
        assert_eq!(evaluated.event_count, 2);
        assert_eq!(evaluated.value, 1.0);
        assert_eq!(evaluated.triggered_event_ids, vec!["a", "edge"]);
        assert_eq!(evaluated.provenance_ids, vec!["source-a", "source-z"]);
    }

    #[test]
    fn malformed_values_are_finite_and_clamped() {
        let mut malformed = spec(SignalCategory::Audio);
        malformed.range_min = -1.0;
        malformed.range_max = 1.0;
        let events = [SignalEvent {
            id: "bad".to_string(),
            provenance_id: String::new(),
            start_sec: f64::NAN,
            end_sec: f64::INFINITY,
            value: f64::NAN,
        }];
        let evaluated = evaluate_signal(&malformed, &events, 0.0, f64::NAN, 1.0, ClockMove::Seek);
        assert!(evaluated.value.is_finite());
        assert!((-1.0..=1.0).contains(&evaluated.value));
    }

    #[test]
    fn point_trigger_pulses_only_when_crossed() {
        let events = [event("point", 1.0, 1.0)];
        let crossed = evaluate_signal(&spec(SignalCategory::Trigger), &events, 0.9, 1.0, 2.0, ClockMove::Advance);
        assert_eq!(crossed.value, 1.0);
        assert_eq!(crossed.provenance_ids, vec!["source-point"]);
        let seek = evaluate_signal(&spec(SignalCategory::Trigger), &events, 0.0, 1.0, 2.0, ClockMove::Seek);
        assert_eq!(seek.value, 0.0);
    }

    #[test]
    fn audio_is_zero_before_first_sample_and_tracks_contributors() {
        let mut first = event("first", 1.0, 1.0);
        first.value = 0.25;
        let mut second = event("second", 2.0, 2.0);
        second.value = 0.75;
        let before = evaluate_signal(&spec(SignalCategory::Audio), &[first.clone(), second.clone()], 0.0, 0.5, 3.0, ClockMove::Advance);
        assert_eq!(before.value, 0.0);
        assert!(before.provenance_ids.is_empty());
        let between = evaluate_signal(&spec(SignalCategory::Audio), &[first, second], 1.0, 1.5, 3.0, ClockMove::Advance);
        assert_eq!(between.value, 0.5);
        assert_eq!(between.provenance_ids, vec!["source-first", "source-second"]);
    }
}
