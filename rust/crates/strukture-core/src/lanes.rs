use serde::Deserialize;

#[derive(Clone, Debug, Default)]
pub struct LaneEval {
    pub id: String,
    pub value: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnimationLane {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default = "default_enabled")]
    enabled: bool,
    #[serde(default)]
    min_value: Option<f64>,
    #[serde(default)]
    max_value: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Animation {
    #[serde(default)]
    lane_id: String,
    #[serde(default)]
    keyframes: Vec<Keyframe>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Keyframe {
    #[serde(default)]
    time_sec: f64,
    #[serde(default)]
    value: f64,
}

fn default_enabled() -> bool {
    true
}

fn clamp01(value: f64) -> f64 {
    value.max(0.0).min(1.0)
}

fn normalize(value: f64, min: Option<f64>, max: Option<f64>) -> f64 {
    match (min, max) {
        (Some(lo), Some(hi)) if (hi - lo).abs() > f64::EPSILON => clamp01((value - lo) / (hi - lo)),
        _ => clamp01(value),
    }
}

fn slugify_for_path(value: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut last_sep = false;
    for ch in value.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_sep = false;
        } else if !last_sep && !out.is_empty() {
            out.push('_');
            last_sep = true;
        }
    }
    while out.ends_with('_') {
        out.pop();
    }
    if out.is_empty() {
        fallback.to_string()
    } else {
        out
    }
}

fn sample_keyframes(keyframes: &[Keyframe], time_sec: f64) -> f64 {
    if keyframes.is_empty() {
        return 0.0;
    }
    if time_sec <= keyframes[0].time_sec {
        return keyframes[0].value;
    }
    for pair in keyframes.windows(2) {
        let a = &pair[0];
        let b = &pair[1];
        if time_sec <= b.time_sec {
            let span = (b.time_sec - a.time_sec).max(0.000_001);
            let t = clamp01((time_sec - a.time_sec) / span);
            return a.value + (b.value - a.value) * t;
        }
    }
    keyframes.last().map(|k| k.value).unwrap_or(0.0)
}

pub fn eval_parameter_lanes_json(
    lanes_json: &str,
    animations_json: &str,
    time_sec: f64,
) -> Result<Vec<LaneEval>, serde_json::Error> {
    let lanes: Vec<AnimationLane> = serde_json::from_str(lanes_json)?;
    let mut animations: Vec<Animation> = serde_json::from_str(animations_json)?;
    for animation in &mut animations {
        animation.keyframes.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
    }

    let mut out = Vec::with_capacity(lanes.len());
    for lane in lanes.iter().filter(|lane| lane.enabled && !lane.id.is_empty()) {
        let raw = animations
            .iter()
            .find(|animation| animation.lane_id == lane.id)
            .map(|animation| sample_keyframes(&animation.keyframes, time_sec))
            .unwrap_or(0.0);
        out.push(LaneEval {
            id: slugify_for_path(if lane.name.is_empty() { &lane.id } else { &lane.name }, &lane.id),
            value: normalize(raw, lane.min_value, lane.max_value),
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolates_lane_value() {
        let lanes = r#"[{"id":"opacity","enabled":true,"minValue":0,"maxValue":10}]"#;
        let animations = r#"[{"laneId":"opacity","keyframes":[{"timeSec":0,"value":0},{"timeSec":10,"value":10}]}]"#;
        let values = eval_parameter_lanes_json(lanes, animations, 5.0).unwrap();
        assert_eq!(values.len(), 1);
        assert!((values[0].value - 0.5).abs() < 0.0001);
    }
}
