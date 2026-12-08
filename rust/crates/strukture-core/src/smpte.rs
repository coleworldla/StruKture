#[repr(i32)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SmpteRate {
    Rate23_976 = 0,
    Rate24 = 1,
    Rate25 = 2,
    Rate29_97 = 3,
    Rate29_97Df = 4,
    Rate30 = 5,
}

#[derive(Clone, Copy)]
struct RateSpec {
    num: i64,
    den: i64,
    nominal_fps: i64,
    drop_frame: bool,
}

impl SmpteRate {
    pub fn from_i32(value: i32) -> Self {
        match value {
            0 => Self::Rate23_976,
            1 => Self::Rate24,
            2 => Self::Rate25,
            3 => Self::Rate29_97,
            4 => Self::Rate29_97Df,
            5 => Self::Rate30,
            _ => Self::Rate30,
        }
    }

    fn spec(self) -> RateSpec {
        match self {
            Self::Rate23_976 => RateSpec { num: 24000, den: 1001, nominal_fps: 24, drop_frame: false },
            Self::Rate24 => RateSpec { num: 24, den: 1, nominal_fps: 24, drop_frame: false },
            Self::Rate25 => RateSpec { num: 25, den: 1, nominal_fps: 25, drop_frame: false },
            Self::Rate29_97 => RateSpec { num: 30000, den: 1001, nominal_fps: 30, drop_frame: false },
            Self::Rate29_97Df => RateSpec { num: 30000, den: 1001, nominal_fps: 30, drop_frame: true },
            Self::Rate30 => RateSpec { num: 30, den: 1, nominal_fps: 30, drop_frame: false },
        }
    }
}

pub fn seconds_to_frames(seconds: f64, rate: SmpteRate) -> i64 {
    let seconds = if seconds.is_finite() && seconds >= 0.0 { seconds } else { 0.0 };
    let spec = rate.spec();
    (seconds * spec.num as f64 / spec.den as f64).floor() as i64
}

pub fn frames_to_seconds(frames: i64, rate: SmpteRate) -> f64 {
    let frames = frames.max(0);
    let spec = rate.spec();
    frames as f64 * spec.den as f64 / spec.num as f64
}

fn frames_to_df_parts(total_frames: i64) -> (i32, i32, i32, i32) {
    const FRAMES_PER_10MIN: i64 = 17_982;
    const FRAMES_PER_MIN: i64 = 1_798;
    let d = total_frames / FRAMES_PER_10MIN;
    let m = total_frames % FRAMES_PER_10MIN;
    let mut f = total_frames + 18 * d;
    if m > 1 {
        f += 2 * ((m - 2) / FRAMES_PER_MIN);
    }
    (
        (f / 108_000) as i32,
        ((f / 1_800) % 60) as i32,
        ((f / 30) % 60) as i32,
        (f % 30) as i32,
    )
}

fn frames_to_ndf_parts(total_frames: i64, fps: i64) -> (i32, i32, i32, i32) {
    (
        (total_frames / (fps * 3_600)) as i32,
        ((total_frames / (fps * 60)) % 60) as i32,
        ((total_frames / fps) % 60) as i32,
        (total_frames % fps) as i32,
    )
}

pub fn format_timecode(seconds: f64, rate: SmpteRate) -> String {
    let spec = rate.spec();
    let frames = seconds_to_frames(seconds, rate);
    let (hh, mm, ss, ff) = if spec.drop_frame {
        frames_to_df_parts(frames)
    } else {
        frames_to_ndf_parts(frames, spec.nominal_fps)
    };
    let sep = if spec.drop_frame { ';' } else { ':' };
    format!("{hh:02}:{mm:02}:{ss:02}{sep}{ff:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_known_landmarks() {
        assert_eq!(format_timecode(0.0, SmpteRate::Rate30), "00:00:00:00");
        assert_eq!(format_timecode(1.0, SmpteRate::Rate30), "00:00:01:00");
        assert_eq!(format_timecode(3600.0, SmpteRate::Rate29_97Df), "01:00:00;00");
        assert_eq!(format_timecode(3600.0, SmpteRate::Rate29_97), "00:59:56:12");
        assert_eq!(format_timecode(60.0, SmpteRate::Rate25), "00:01:00:00");
    }

    #[test]
    fn matches_frame_floor_behavior() {
        assert_eq!(seconds_to_frames(1.0, SmpteRate::Rate23_976), 23);
        assert_eq!(seconds_to_frames(1.0, SmpteRate::Rate29_97), 29);
    }
}

