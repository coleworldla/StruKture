use std::env;

use strukture_core::smpte::SmpteRate;
use strukture_core::{eval_parameter_lanes_json, format_timecode};

fn usage() {
    eprintln!("usage:");
    eprintln!("  strukture-cli tc <seconds> <rate-index>");
    eprintln!("  strukture-cli lanes <time-seconds> <lanes-json> <animations-json>");
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        usage();
        std::process::exit(2);
    }
    match args[1].as_str() {
        "tc" if args.len() == 4 => {
            let seconds = args[2].parse::<f64>().unwrap_or(0.0);
            let rate = SmpteRate::from_i32(args[3].parse::<i32>().unwrap_or(5));
            println!("{}", format_timecode(seconds, rate));
        }
        "lanes" if args.len() == 5 => {
            let time = args[2].parse::<f64>().unwrap_or(0.0);
            let values = eval_parameter_lanes_json(&args[3], &args[4], time).unwrap_or_else(|err| {
                eprintln!("lane eval failed: {err}");
                std::process::exit(1);
            });
            println!("{}", serde_json::to_string_pretty(
                &values.iter().map(|v| serde_json::json!({ "id": v.id, "value": v.value })).collect::<Vec<_>>()
            ).unwrap());
        }
        _ => {
            usage();
            std::process::exit(2);
        }
    }
}

