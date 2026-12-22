//! Standalone offline test fixtures for scripts/render-phase21.mjs.
#![allow(dead_code)]
#[path = "../desktop/crates/vitrine-app/src/paper/daylight.rs"]
mod daylight;
#[path = "../desktop/crates/vitrine-app/src/paper/landscape.rs"]
mod landscape;

fn main() -> std::io::Result<()> {
    if let Some(scene) = std::env::args().nth(1) {
        use std::io::Write;
        let id: usize = scene.parse().expect("scene index");
        assert!(id < 3);
        let mut stream = std::io::stdout().lock();
        // Hangzhou example, December 22, 2026 at 05:00 CST to the next dawn.
        for minute in 0..1440 {
            let utc = minute + 21 * 60;
            let day = daylight::Day::solar(354 + utc / 1440, 365, f64::from(utc % 1440), 30.27, 120.16);
            stream.write_all(&daylight::render(id, day, 1280, 720))?;
        }
        return Ok(());
    }
    for id in 0..3 {
        for hour in (0..24).step_by(2).chain([17]) {
            let day = daylight::Day::local(f64::from(hour * 60));
            let rgba = daylight::render(id, day, 1920, 1080);
            std::fs::write(format!("{id}-{hour}.rgba"), rgba)?;
        }
    }
    Ok(())
}
