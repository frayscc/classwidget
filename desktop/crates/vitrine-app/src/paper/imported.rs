//! Format-neutral local assets. Only the host commits staging directories.
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Datelike, Timelike, Utc};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use vitrine_widgets::paths::data_dir;
pub mod heic;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Asset {
    pub name: String,
    pub count: usize,
    pub schedule: Schedule,
    /// Local wall-clock start minute indexed by HEIF frame. Empty = original schedule.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom: Vec<u32>,
    pub rise: u32,
    pub set: u32,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub enum Schedule {
    Solar(Vec<Sun>),
    Clock(Vec<Stamp>),
    Pair { l: usize, d: usize },
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Sun {
    pub i: usize,
    pub a: f64,
    pub z: f64,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Stamp {
    pub i: usize,
    pub t: f64,
}

pub struct Sky {
    pub altitude: f64,
    pub azimuth: f64,
    pub half: f64,
    pub offset: f64,
}
impl Sky {
    pub fn at(time: DateTime<Utc>, (lat, lon): (f64, f64)) -> Self {
        let min = (time.hour() * 60 + time.minute()) as f64;
        let (noon, ha, dec) = super::daylight::solar_geometry(
            time.ordinal0(),
            if time.date_naive().leap_year() {
                366
            } else {
                365
            },
            min,
            lat,
            lon,
        );
        let offset = (min - noon + 720.).rem_euclid(1440.) - 720.;
        let h = (offset / 4.).to_radians();
        let (s, c) = lat.to_radians().sin_cos();
        let altitude = (s * dec.sin() + c * dec.cos() * h.cos())
            .clamp(-1., 1.)
            .asin()
            .to_degrees();
        let azimuth =
            (180. + h.sin().atan2(h.cos() * s - dec.tan() * c).to_degrees()).rem_euclid(360.);
        Self {
            altitude,
            azimuth,
            half: 4. * ha.clamp(-1., 1.).acos().to_degrees(),
            offset,
        }
    }
}
impl Asset {
    pub fn defaults(&self) -> Vec<u32> {
        let mut times = vec![1440; self.count];
        match &self.schedule {
            Schedule::Clock(v) => {
                for p in v {
                    times[p.i] = (p.t * 1440.).round() as u32 % 1440;
                }
            }
            Schedule::Pair { l, d } => {
                times[*l] = 360;
                times[*d] = 1080;
            }
            _ => {}
        }
        if valid_times(&times, self.count) {
            times
        } else {
            (0..self.count)
                .map(|i| (i * 1440 / self.count) as u32)
                .collect()
        }
    }
    pub fn at_minute(&self, sky: &Sky, minute: u32) -> usize {
        // Most recent start modulo one local day, including yesterday's last frame.
        self.custom
            .iter()
            .enumerate()
            .min_by_key(|(_, t)| (minute + 1440 - **t) % 1440)
            .map_or_else(|| self.frame(sky), |(i, _)| i)
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            (2..=64).contains(&self.count)
                && !self.name.trim().is_empty()
                && self.name.chars().count() <= 64
                && !self.name.chars().any(char::is_control),
            "名称或帧数无效（支持 2–64 帧）"
        );
        ensure!(
            self.rise < self.set && self.set < 1440,
            "参考日出须早于日落"
        );
        let n = self.count;
        ensure!(
            self.custom.is_empty() || valid_times(&self.custom, n),
            "每帧需有一个不同的开始时间（00:00–23:59）"
        );
        ensure!(
            match &self.schedule {
                Schedule::Solar(v) =>
                    (2..=512).contains(&v.len())
                        && v.iter()
                            .all(|p| p.i < n && p.a.abs() <= 90. && (0.0..=360.).contains(&p.z)),
                Schedule::Clock(v) =>
                    (2..=512).contains(&v.len())
                        && v.iter().all(|p| p.i < n && (0.0..=1.).contains(&p.t))
                        && v.windows(2).all(|w| w[0].t <= w[1].t),
                Schedule::Pair { l, d } => *l < n && *d < n && l != d,
            },
            "调度数据或帧索引无效"
        );
        Ok(())
    }
    pub fn frame(&self, sky: &Sky) -> usize {
        let day = sky.half > 0. && sky.offset >= -sky.half && sky.offset < sky.half;
        match &self.schedule {
            Schedule::Pair { l, d } => {
                if day {
                    *l
                } else {
                    *d
                }
            }
            Schedule::Solar(v) => {
                // Great-circle similarity on the celestial sphere (azimuth wraps at north).
                let (s, c) = sky.altitude.to_radians().sin_cos();
                let score = |p: &Sun| {
                    let (a, b) = p.a.to_radians().sin_cos();
                    s * a + c * b * (p.z - sky.azimuth).to_radians().cos()
                };
                v.iter()
                    .max_by(|x, y| score(x).total_cmp(&score(y)))
                    .unwrap()
                    .i
            }
            Schedule::Clock(v) => {
                let span = (self.set - self.rise) as f64;
                let t = if day {
                    self.rise as f64 + span * (sky.offset + sky.half) / (2. * sky.half)
                } else {
                    self.set as f64
                        + (1440. - span) * (sky.offset - sky.half).rem_euclid(1440.)
                            / (1440. - 2. * sky.half)
                };
                let fraction = t.rem_euclid(1440.) / 1440.;
                v.iter()
                    .rev()
                    .find(|p| p.t <= fraction)
                    .unwrap_or_else(|| v.last().unwrap())
                    .i
            }
        }
    }
}
pub fn valid_times(v: &[u32], n: usize) -> bool {
    v.len() == n
        && v.iter()
            .enumerate()
            .all(|(i, m)| *m < 1440 && !v[..i].contains(m))
}
pub fn root() -> PathBuf {
    data_dir().join("wallpapers")
}
pub fn folder(id: &str) -> Result<PathBuf> {
    ensure!(
        id.len() == 32
            && id
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
        "无效壁纸编号"
    );
    Ok(root().join(id))
}
pub fn read(dir: &Path) -> Result<Asset> {
    let p = dir.join("asset.json");
    ensure!(dir.join("frame-1.jpg").is_file());
    ensure!(p.metadata()?.len() < 131072);
    let a: Asset = serde_json::from_slice(&fs::read(p)?)?;
    a.validate()?;
    Ok(a)
}
pub fn list() -> Vec<String> {
    let mut ids: Vec<_> = fs::read_dir(root())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|x| x.file_name().into_string().ok())
        .filter(|id| folder(id).and_then(|d| read(&d)).is_ok())
        .collect();
    ids.sort();
    ids
}
pub fn image(dir: &Path, i: usize, small: bool) -> Result<image::DynamicImage> {
    let path = dir.join(format!(
        "{}-{}.jpg",
        if small { "thumb" } else { "frame" },
        i + 1
    ));
    ensure!(path.metadata()?.len() <= 64 << 20);
    let mut r = image::ImageReader::open(path)?;
    r.set_format(image::ImageFormat::Jpeg);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(if small { 640 } else { 8192 });
    limits.max_image_height = limits.max_image_width;
    limits.max_alloc = Some(192 << 20);
    r.limits(limits);
    Ok(r.decode()?)
}

#[derive(Serialize, Deserialize)]
pub enum Change {
    Import,
    Edit(String, u32, u32, Vec<u32>),
    Delete,
}
pub fn commit(id: &str, action: Change) -> Result<()> {
    let dir = folder(id)?;
    match action {
        Change::Import => {
            let stage = root().join(format!(".stage-{id}"));
            let asset = read(&stage)?;
            for i in 1..=asset.count {
                for prefix in ["thumb", "frame"] {
                    ensure!(
                        stage.join(format!("{prefix}-{i}.jpg")).is_file(),
                        "缺少图片"
                    )
                }
            }
            fs::rename(stage, dir)?;
        }
        Change::Edit(name, rise, set, custom) => {
            let mut a = read(&dir)?;
            a.name = name;
            a.rise = rise;
            a.set = set;
            a.custom = custom;
            a.validate()?;
            fs::create_dir_all(&dir)?;
            vitrine_widgets::atomic_write(&dir.join("asset.json"), &serde_json::to_vec(&a)?)
                .map_err(|e| anyhow::anyhow!("{e}"))?;
        }
        Change::Delete => {
            let cfg = vitrine_widgets::config::Config::load(&vitrine_widgets::paths::config_path())
                .map_err(|e| anyhow::anyhow!("{e}"))?;
            ensure!(cfg.wallpaper.imported != id, "请先应用其他壁纸");
            read(&dir)?;
            fs::remove_dir_all(dir)?;
        }
    };
    Ok(())
}
pub fn import(path: &Path) -> Result<()> {
    let id = format!(
        "{:032x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos()
    );
    let stage = root().join(format!(".stage-{id}"));
    fs::create_dir_all(root())?;
    fs::create_dir(&stage)?;
    let result = heic::extract(path, &stage).and_then(|_| {
        crate::security::mutate(crate::security::Op::Wallpaper(id, Change::Import))
            .map(|_| ())
            .map_err(anyhow::Error::msg)
    });
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result.context("导入失败")
}
