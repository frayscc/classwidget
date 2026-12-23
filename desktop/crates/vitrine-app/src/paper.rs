//! A click-through desktop child. Never change the Windows wallpaper or shell settings.
pub(crate) mod daylight;
pub mod imported;
pub mod landscape;
pub mod weather;
use chrono::{Datelike, Timelike};
use daylight::Day;
use std::sync::{
    Arc,
    mpsc::{Receiver, TryRecvError},
};
use vitrine_desktop::{
    monitors::Monitor,
    shell::{DesktopLayer, LayerKind},
    window,
};
use vitrine_render::{
    backdrop::{self, MonitorSource, Pixels, Position, WallpaperImage},
    compose::WindowVisual,
    gpu::Gpu,
};
use vitrine_widgets::config::Wallpaper;
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, RECT},
        Graphics::Direct2D::{Common::*, *},
        UI::WindowsAndMessaging::*,
    },
    core::{Result, w},
};

struct Surface {
    hwnd: HWND,
    visual: WindowVisual,
    size: (u32, u32),
    bitmap: ID2D1Bitmap1,
    texture: Arc<Pixels>,
    device: String,
}
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
    }
}
impl Surface {
    fn create(
        gpu: &Gpu,
        dc: &ID2D1DeviceContext,
        hinst: HINSTANCE,
        layer: &DesktopLayer,
        m: &Monitor,
        texture: Arc<Pixels>,
    ) -> Result<Self> {
        let RECT {
            left,
            top,
            right,
            bottom,
        } = m.rect;
        let size = ((right - left).max(1) as u32, (bottom - top).max(1) as u32);
        let bitmap = backdrop::paper_bitmap(dc, &gpu.wic, texture.clone())?;
        let hwnd = window::create_widget_window(layer, w!("VitrineWidget"), hinst, m.rect)?;
        // New children land immediately below DefView. Lower this one past all
        // widgets, but keep it above the Windows 11 wallpaper WorkerW.
        let create = || unsafe {
            let after = if layer.kind == LayerKind::Modern {
                let shell = FindWindowExW(Some(layer.parent), None, w!("WorkerW"), None)?;
                GetWindow(shell, GW_HWNDPREV)?
            } else {
                HWND_BOTTOM
            };
            if after != hwnd {
                SetWindowPos(
                    hwnd,
                    Some(after),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                )?;
            }
            WindowVisual::new(gpu, hwnd)
        };
        match create() {
            Ok(visual) => Ok(Self {
                hwnd,
                visual,
                size,
                bitmap,
                texture,
                device: m.device.clone(),
            }),
            Err(err) => {
                unsafe {
                    let _ = DestroyWindow(hwnd);
                }
                Err(err)
            }
        }
    }
    fn draw(&mut self, gpu: &Gpu, dc: &ID2D1DeviceContext) -> Result<()> {
        let (pw, ph) = self.size;
        let (width, height) = (pw as f32, ph as f32);
        self.visual.draw(gpu, dc, pw, ph, |dc, _| {
            paint(dc, &self.bitmap, width, height)
        })
    }
}
fn paint(dc: &ID2D1DeviceContext, bitmap: &ID2D1Bitmap1, width: f32, height: f32) -> Result<()> {
    unsafe {
        dc.DrawBitmap(
            bitmap,
            Some(&D2D_RECT_F {
                left: 0.,
                top: 0.,
                right: width,
                bottom: height,
            }),
            1.,
            D2D1_INTERPOLATION_MODE_LINEAR,
            None,
            None,
        );
        Ok(())
    }
}
#[derive(Clone, Copy, PartialEq)]
struct Frame {
    style: u8,
    asset: Option<(u128, usize)>,
    minute: i64,
    coordinates: Option<(f64, f64)>,
}
impl Frame {
    fn now(style: u8, coordinates: Option<(f64, f64)>) -> Self {
        let dynamic = style > 6;
        Self {
            style,
            asset: None,
            minute: if dynamic {
                chrono::Utc::now().timestamp().div_euclid(60)
            } else {
                0
            },
            coordinates: if dynamic { coordinates } else { None },
        }
    }

    fn light(self) -> Day {
        let now = chrono::Utc::now();
        if let Some((lat, lon)) = self.coordinates {
            Day::solar(
                now.ordinal0(),
                if now.date_naive().leap_year() {
                    366
                } else {
                    365
                },
                (now.hour() * 60 + now.minute()) as f64,
                lat,
                lon,
            )
        } else {
            let time = now.with_timezone(&chrono::Local);
            Day::local((time.hour() * 60 + time.minute()) as f64)
        }
    }
}

fn pixels(style: usize, light: Day, (width, height): (u32, u32)) -> Arc<Pixels> {
    let scale = (1920. / width as f32).min(1200. / height as f32).min(1.);
    let w = ((width as f32 * scale) as u32).max(1);
    let h = ((height as f32 * scale) as u32).max(1);
    Arc::new(Pixels {
        w,
        h,
        rgba: landscape::render(style, light, w, h),
    })
}

struct Job {
    key: Frame,
    result: Receiver<Vec<Arc<Pixels>>>,
}
impl Job {
    fn start(key: Frame, monitors: &[Monitor]) -> std::io::Result<Self> {
        let (tx, result) = std::sync::mpsc::channel();
        let sizes: Vec<_> = monitors
            .iter()
            .map(|m| {
                (
                    (m.rect.right - m.rect.left).max(1) as u32,
                    (m.rect.bottom - m.rect.top).max(1) as u32,
                )
            })
            .collect();
        std::thread::Builder::new()
            .name("wallpaper".into())
            .spawn(move || {
                if let Some((id, i)) = key.asset {
                    let Ok(img) =
                        imported::image(&imported::root().join(format!("{id:032x}")), i, false)
                    else {
                        return;
                    };
                    let frames = sizes
                        .into_iter()
                        .map(|(w, h)| {
                            let scale = (2560. / w as f32).min(1600. / h as f32).min(1.);
                            let img = img.resize_to_fill(
                                (w as f32 * scale).max(1.) as u32,
                                (h as f32 * scale).max(1.) as u32,
                                image::imageops::FilterType::Triangle,
                            );
                            Arc::new(Pixels {
                                w: img.width(),
                                h: img.height(),
                                rgba: img.into_rgba8().into_raw(),
                            })
                        })
                        .collect();
                    let _ = tx.send(frames);
                    return;
                }
                let light = key.light();
                let frames = sizes
                    .into_iter()
                    .map(|size| pixels(key.style as usize - 1, light, size))
                    .collect();
                let _ = tx.send(frames);
            })?;
        Ok(Self { key, result })
    }
}

#[derive(Default)]
pub struct Paper {
    resolved: Option<(Frame, String, Frame)>,
    current: Option<Frame>,
    surfaces: Vec<Surface>,
    job: Option<Job>,
}
impl Paper {
    pub fn invalidate_schedule(&mut self) {
        self.resolved = None;
    }
    pub fn reset(&mut self) {
        self.resolved = None;
        self.surfaces.clear();
        self.current = None;
        self.job = None;
    }
    pub fn sources(&self, monitors: &[Monitor]) -> Vec<MonitorSource> {
        let mut sources = crate::glass::sources(monitors);
        for source in &mut sources {
            if let Some(s) = self.surfaces.iter().find(|s| s.device == source.monitor) {
                source.image = WallpaperImage::Pixels(s.texture.clone());
                source.position = Position::Stretch;
            }
        }
        sources
    }
    #[allow(clippy::too_many_arguments)]
    pub fn tick(
        &mut self,
        cfg: &Wallpaper,
        gpu: &Gpu,
        dc: &ID2D1DeviceContext,
        hinst: HINSTANCE,
        layer: Option<&DesktopLayer>,
        monitors: &[Monitor],
        paused: bool,
        coords: Option<(f64, f64)>,
    ) -> (bool, u32) {
        let Some(layer) = layer else {
            return (false, 250);
        };
        if !cfg.valid() || cfg.style == 0 {
            let changed = self.current.is_some();
            self.reset();
            return (changed, 250);
        }
        if paused {
            return (false, 250);
        }
        let mut key = Frame::now(cfg.style, coords);
        if cfg.style == 10 {
            let Some(pos) = coords else {
                let changed = self.current.is_some();
                self.reset();
                return (changed, 250);
            };
            if let Some((_, _, cached)) = self
                .resolved
                .as_ref()
                .filter(|(k, id, _)| *k == key && id == &cfg.imported)
            {
                key = *cached;
            } else {
                let Ok(a) = imported::folder(&cfg.imported).and_then(|d| imported::read(&d)) else {
                    let changed = self.current.is_some();
                    self.reset();
                    return (changed, 1000);
                };
                let utc = chrono::Utc::now();
                let minute = if a.custom.is_empty() {
                    0
                } else {
                    let Some((_, _, zone)) = weather::location(cfg.city.trim()) else {
                        return (false, 1000);
                    };
                    let local = utc.with_timezone(&zone);
                    local.hour() * 60 + local.minute()
                };
                let i = a.at_minute(&imported::Sky::at(utc, pos), minute);
                let resolved = Frame {
                    asset: Some((u128::from_str_radix(&cfg.imported, 16).unwrap(), i)),
                    minute: 0,
                    ..key
                };
                self.resolved = Some((key, cfg.imported.clone(), resolved));
                key = resolved;
            }
        }
        if self.current == Some(key) {
            return (false, 250);
        }
        // Keep the previous frame while the CPU paints the next one. No
        // per-frame animation or wallpaper window recreation on clock ticks.
        let Some(job) = &self.job else {
            match Job::start(key, monitors) {
                Ok(job) => self.job = Some(job),
                Err(e) => {
                    self.current = Some(key);
                    log::warn!("wallpaper worker: {e}");
                }
            }
            return (false, 50);
        };
        let previous = job.key;
        let images = match job.result.try_recv() {
            Ok(images) => images,
            Err(TryRecvError::Empty) => return (false, 50),
            Err(TryRecvError::Disconnected) => {
                self.job = None;
                self.current = Some(previous);
                log::warn!("wallpaper render failed");
                return (false, 250);
            }
        };
        self.job = None;
        if previous != key || images.len() != monitors.len() {
            return (false, 1);
        }
        self.current = Some(key);
        let mut previous = std::mem::take(&mut self.surfaces);
        for (monitor, image) in monitors.iter().zip(images) {
            let surface = || -> Result<Surface> {
                let mut s =
                    if let Some(i) = previous.iter().position(|s| s.device == monitor.device) {
                        let mut s = previous.swap_remove(i);
                        s.bitmap = backdrop::paper_bitmap(dc, &gpu.wic, image.clone())?;
                        s.texture = image;
                        s
                    } else {
                        Surface::create(gpu, dc, hinst, layer, monitor, image)?
                    };
                s.draw(gpu, dc)?;
                Ok(s)
            };
            match surface() {
                Ok(s) => self.surfaces.push(s),
                Err(e) => log::warn!("wallpaper surface unavailable: {e}"),
            }
        }
        (true, 250)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_daylight_frames() {
        unsafe {
            let _ = windows::Win32::System::Com::CoInitializeEx(
                None,
                windows::Win32::System::Com::COINIT_MULTITHREADED,
            );
        }
        let gpu = Gpu::new(false).unwrap();
        let dc = gpu.new_context().unwrap();
        for (idx, name) in [(6, "sail"), (7, "peak"), (8, "wind")] {
            let (w, h) = (640, 360);
            let frame = |hour: f64| {
                let px = pixels(idx, Day::local(hour * 60.), (w, h));
                let bmp = backdrop::paper_bitmap(&dc, &gpu.wic, px).unwrap();
                vitrine_render::compose::render_offscreen(&dc, w, h, |dc| {
                    paint(dc, &bmp, w as f32, h as f32)
                })
                .unwrap()
            };
            let a = frame(0.);
            let b = frame(17.);
            assert!(a != b);
            assert!(b.as_chunks::<4>().0.iter().all(|p| p[3] == 255));
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                vitrine_render::compose::write_png(
                    &std::path::PathBuf::from(dir).join(format!("{name}.png")),
                    w,
                    h,
                    &b,
                )
                .unwrap();
            }
        }
    }
}
