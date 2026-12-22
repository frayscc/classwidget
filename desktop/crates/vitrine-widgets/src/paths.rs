//! Well-known locations. Vitrine 1 files (`config.json`, `themes/`) live in the
//! same folder and must never be touched.

use std::path::PathBuf;

/// Private ClassWidget profile; never migrate or overwrite original Vitrine.
pub fn data_dir() -> PathBuf {
    if let Some(path) = std::env::var_os("CLASSWIDGET_DATA_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return path;
    }
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|p| PathBuf::from(p).join("AppData").join("Roaming"))
        })
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("ClassWidgetDesktop")
}

pub fn packages_dir() -> PathBuf {
    data_dir().join("packages")
}

pub fn layout_path() -> PathBuf {
    data_dir().join("layout.json")
}

pub fn config_path() -> PathBuf {
    data_dir().join("settings.json")
}

/// How the widget gallery is arranged (favourites, section order).
pub fn gallery_path() -> PathBuf {
    data_dir().join("gallery.json")
}

/// Unified local Teaching Data Core (term, schedules, duty, attendance, announcements).
pub fn teaching_data_path() -> PathBuf {
    data_dir().join("teaching-data.json")
}

pub fn logs_dir() -> PathBuf {
    data_dir().join("logs")
}

/// Disposable downloads and previews within the same private profile.
pub fn cache_dir() -> PathBuf {
    data_dir().join("cache")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_under_data_dir() {
        let d = data_dir();
        assert!(
            d.ends_with("ClassWidgetDesktop") || std::env::var_os("CLASSWIDGET_DATA_DIR").is_some()
        );
        assert_eq!(layout_path(), d.join("layout.json"));
        assert_eq!(config_path(), d.join("settings.json"));
        assert_eq!(gallery_path(), d.join("gallery.json"));
        assert_eq!(teaching_data_path(), d.join("teaching-data.json"));
        assert_eq!(packages_dir(), d.join("packages"));
        assert_ne!(config_path(), d.join("config.json"));
        assert_eq!(logs_dir(), d.join("logs"));
    }
}
