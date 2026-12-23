use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{Result, fsutil};

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Wallpaper {
    /// Zero follows Windows. 1–6 are static, 7–9 follow local sunrise and sunset.
    pub style: u8,
    pub imported: String,
    /// Existing key now enables the shared city for daylight and weather.
    pub weather: bool,
    pub city: String,
}
impl Wallpaper {
    pub fn valid(&self) -> bool {
        (self.style <= 9
            || (self.style == 10
                && self.weather
                && self.imported.len() == 32
                && self.imported.bytes().all(|c| c.is_ascii_hexdigit())))
            && self.city.chars().count() <= 48
            && self
                .city
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, ' ' | ',' | '-'))
            && (!self.weather || self.city.trim().trim_end_matches('市').chars().count() >= 2)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub start_with_windows: bool,
    pub edit_hotkey: String,
    pub pause_on_battery_saver: bool,
    pub language: Option<String>,
    /// Management UI only: 0 system, 1 light, 2 dark. Widget themes stay independent.
    pub management_theme: u8,
    pub wallpaper: Wallpaper,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            start_with_windows: false,
            edit_hotkey: "Ctrl+Alt+V".to_string(),
            pause_on_battery_saver: true,
            // `"system"` (or no value) follows the Windows display language.
            language: Some("system".into()),
            management_theme: 0,
            wallpaper: Wallpaper::default(),
        }
    }
}

impl Config {
    /// Missing file yields the defaults.
    pub fn load(path: &Path) -> Result<Config> {
        match std::fs::read_to_string(path) {
            Ok(s) => {
                let mut config: Config = serde_json::from_str(&s)?;
                let paper = &mut config.wallpaper;
                // A removed resource must not block unrelated settings on upgrade.
                if paper.style == 10
                    && (!paper.valid()
                        || !path
                            .with_file_name("wallpapers")
                            .join(&paper.imported)
                            .join("frame-1.jpg")
                            .is_file())
                {
                    paper.style = 0;
                    paper.imported.clear();
                }
                Ok(config)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
            Err(e) => Err(e.into()),
        }
    }

    /// Atomic save (temp file + rename).
    pub fn save(&self, path: &Path) -> Result<()> {
        fsutil::atomic_write(path, &serde_json::to_vec_pretty(self)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallpaper_preserves_legacy_city_without_reenabling_effects() {
        let mut p: Wallpaper =
            serde_json::from_str(r#"{"style":3,"weather":true,"city":"杭州","motion":true}"#)
                .unwrap();
        assert_eq!(p.style, 3);
        assert!(p.weather && p.city == "杭州");
        assert!(serde_json::to_value(&p).unwrap().get("motion").is_none());
        for style in 0..=9 {
            p.style = style;
            assert!(p.valid());
        }
        p.style = 10;
        assert!(!p.valid());
    }

    #[test]
    fn defaults_and_round_trip() {
        let dir = std::env::temp_dir().join(format!("vitrine-cfg-{}", std::process::id()));
        let p = dir.join("settings.json");
        assert_eq!(Config::load(&p).unwrap(), Config::default());
        let c = Config {
            start_with_windows: true,
            language: Some("it".into()),
            ..Config::default()
        };
        c.save(&p).unwrap();
        assert_eq!(Config::load(&p).unwrap(), c);
        std::fs::write(&p, r#"{"startWithWindows":true}"#).unwrap();
        let c2 = Config::load(&p).unwrap();
        assert!(c2.start_with_windows && c2.pause_on_battery_saver);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
