use super::*;
use crate::paper::{daylight::Day, imported::*, landscape, weather};
use chrono::{Datelike, TimeZone, Timelike, Utc};
use slint::winit_030::{EventResult, WinitWindowAccessor, winit};
use std::path::PathBuf;

fn hm(t: u32) -> String {
    format!("{:02}:{:02}", t / 60, t % 60)
}
fn minute(t: &str) -> Option<u32> {
    let time = chrono::NaiveTime::parse_from_str(t, "%H:%M").ok()?;
    Some(time.hour() * 60 + time.minute())
}
fn draft(ui: &PanelWindow) -> Option<Vec<u32>> {
    if !ui.get_manual_frames() {
        return Some(vec![]);
    }
    let times = ui
        .get_frame_times()
        .iter()
        .map(|v| minute(&v))
        .collect::<Option<Vec<_>>>()?;
    valid_times(&times, ui.get_frame_order().row_count()).then_some(times)
}
fn show_times(ui: &PanelWindow, a: &Asset, original: bool) {
    let defaults = a.defaults();
    let mut order = (0..a.count as i32).collect::<Vec<_>>();
    order.sort_by_key(|i| defaults[*i as usize]);
    let times = if original || a.custom.is_empty() {
        defaults
    } else {
        a.custom.clone()
    };
    ui.set_frame_order(ModelRc::new(VecModel::from(order)));
    ui.set_frame_times(ModelRc::new(VecModel::from(
        times.into_iter().map(|t| s(hm(t))).collect::<Vec<_>>(),
    )));
}
pub(super) fn select(ui: &PanelWindow, id: &str, step: i32) {
    let ids = list();
    ui.set_deleting(false);
    if ids.is_empty() {
        ui.set_asset_id(s(""));
        if ui.get_paper_style() == 10 {
            ui.set_paper_style(0);
        }
        return;
    }
    let idx = ids.iter().position(|x| x == id).map_or(ids.len() - 1, |i| {
        (i as i32 + step).rem_euclid(ids.len() as i32) as usize
    });
    let id = &ids[idx];
    if let Ok(a) = folder(id).and_then(|p| read(&p)) {
        ui.set_asset_id(s(id.as_str()));
        ui.set_manual_frames(!a.custom.is_empty());
        show_times(ui, &a, false);
        ui.set_frame_images(ModelRc::default());
        let weak = ui.as_weak();
        let selected = id.clone();
        let count = a.count;
        std::thread::spawn(move || {
            let Ok(dir) = folder(&selected) else { return };
            let mut thumbs = Vec::new();
            for i in 0..count {
                let Ok(img) = image(&dir, i, true) else {
                    return;
                };
                let img = img.thumbnail(112, 64).into_rgba8();
                thumbs.push(
                    slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(
                        img.as_raw(),
                        img.width(),
                        img.height(),
                    ),
                );
            }
            let _ = weak.upgrade_in_event_loop(move |ui| {
                if ui.get_asset_id().as_str() == selected {
                    ui.set_frame_images(ModelRc::new(VecModel::from(
                        thumbs
                            .into_iter()
                            .map(slint::Image::from_rgba8)
                            .collect::<Vec<_>>(),
                    )));
                }
            });
        });
        ui.set_asset_name(s(a.name));
        ui.set_ref_rise(s(hm(a.rise)));
        ui.set_ref_set(s(hm(a.set)));
        ui.set_clock_mode(matches!(a.schedule, Schedule::Clock(_)));
        let mode = match a.schedule {
            Schedule::Solar(_) => "太阳",
            Schedule::Clock(_) => "时间",
            Schedule::Pair { .. } => "深浅",
        };
        ui.set_asset_info(s(format!(
            "{}/{} · {mode} · {} 帧",
            idx + 1,
            ids.len(),
            a.count
        )));
    }
}
fn pick(ui: &PanelWindow) -> Option<PathBuf> {
    use windows::{
        Win32::UI::Controls::Dialogs::*,
        core::{PWSTR, w},
    };
    let mut buf = vec![0u16; 32768];
    let mut dlg = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as _,
        hwndOwner: crate::chrome::hwnd(ui.window())?,
        lpstrFile: PWSTR(buf.as_mut_ptr()),
        nMaxFile: buf.len() as _,
        lpstrFilter: w!("HEIC / HEIF\0*.heic;*.heif\0\0"),
        Flags: OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR | OFN_PATHMUSTEXIST,
        ..Default::default()
    };
    if !unsafe { GetOpenFileNameW(&mut dlg) }.as_bool() {
        return None;
    }
    use std::os::windows::ffi::OsStringExt;
    Some(std::ffi::OsString::from_wide(&buf[..buf.iter().position(|x| *x == 0)?]).into())
}
pub(super) fn save_details(ui: &PanelWindow) -> Result<(), String> {
    let id = ui.get_asset_id().to_string();
    let current = folder(&id)
        .and_then(|d| read(&d))
        .map_err(|e| e.to_string())?;
    let times = draft(ui).ok_or("请填写不重复的时间，格式为 HH:MM")?;
    let (rise, set) = if times.is_empty() && ui.get_clock_mode() {
        (
            minute(&ui.get_ref_rise()).ok_or("参考日出请用 HH:MM")?,
            minute(&ui.get_ref_set()).ok_or("参考日落请用 HH:MM")?,
        )
    } else {
        (current.rise, current.set)
    };
    let name = ui.get_asset_name().trim().to_string();
    if current.name != name || current.custom != times || current.rise != rise || current.set != set
    {
        crate::security::mutate(crate::security::Op::Wallpaper(
            id,
            Change::Edit(name, rise, set, times),
        ))?;
    }
    Ok(())
}
pub(super) fn action(ui: &PanelWindow, op: &str, path: &str) {
    let id = ui.get_asset_id();
    let change = match op {
        "defaults" => {
            if let Ok(a) = folder(&id).and_then(|d| read(&d)) {
                show_times(ui, &a, true);
            }
            return;
        }
        "prev" | "next" => {
            select(ui, &id, if op == "prev" { -1 } else { 1 });
            ui.set_paper_style(10);
            return;
        }
        "edit" => {
            match save_details(ui) {
                Ok(()) => {
                    ui.set_status(s("已保存壁纸资料和切换时间"));
                    super::notify();
                }
                Err(e) => ui.set_status(s(e)),
            }
            return;
        }
        "delete" => Change::Delete,
        "import" if !ui.get_importing() => {
            if path.is_empty() {
                // The system dialog runs a nested message loop. Release the panel's
                // mutable borrow first and check the original session again on return.
                let weak = ui.as_weak();
                slint::Timer::single_shot(std::time::Duration::ZERO, move || {
                    if let Some(ui) = weak.upgrade()
                        && let Some(file) = pick(&ui)
                    {
                        ui.invoke_library(s("import"), s(file.to_string_lossy().into_owned()));
                    }
                });
                return;
            }
            let file = PathBuf::from(path);
            let weak = ui.as_weak();
            ui.set_importing(true);
            std::thread::spawn(move || {
                let result = import(&file);
                let _ = weak.upgrade_in_event_loop(move |ui| {
                    ui.set_importing(false);
                    match result {
                        Ok(()) => {
                            select(&ui, "", 0);
                            ui.set_paper_style(10);
                            ui.set_status(s("已导入，保存设置后应用"))
                        }
                        Err(e) => ui.set_status(s(format!("{e:#}"))),
                    }
                });
            });
            return;
        }
        _ => return,
    };
    match crate::security::mutate(crate::security::Op::Wallpaper(id.to_string(), change)) {
        Ok(_) => {
            select(ui, &id, 0);
            ui.set_status(s("本地壁纸已更新"));
            super::notify();
        }
        Err(e) => ui.set_status(s(e)),
    }
}

#[cfg(test)]
mod tests;
type Location = (f64, f64, chrono_tz::Tz);
#[derive(Clone, PartialEq)]
struct Preview {
    style: i32,
    id: String,
    location: Option<Location>,
    date: chrono::NaiveDate,
    revision: Option<std::time::SystemTime>,
    custom: Vec<u32>,
}
impl Preview {
    fn at(&self, m: u32) -> chrono::DateTime<Utc> {
        let local = self.date.and_hms_opt(m / 60, m % 60, 0).unwrap();
        let Some((_, _, zone)) = self.location else {
            return local.and_utc();
        };
        (0..=180)
            .find_map(|i| {
                zone.from_local_datetime(&(local + chrono::Duration::minutes(i)))
                    .earliest()
            })
            .map_or(local.and_utc(), |t| t.with_timezone(&Utc))
    }
    fn sky(&self, m: u32) -> Sky {
        let (lat, lon, _) = self.location.unwrap();
        Sky::at(self.at(m), (lat, lon))
    }
    fn events(&self) -> (i32, i32) {
        if self.location.is_none() {
            return (360, 1080);
        }
        let mut marks = [-1, -1];
        for (i, sign) in [-1., 1.].into_iter().enumerate() {
            let mut m = 720.;
            for _ in 0..5 {
                let sky = self.sky(m as u32);
                if sky.half == 0. || sky.half == 720. {
                    break;
                }
                m = (m + sign * sky.half - sky.offset).round().rem_euclid(1440.);
                marks[i] = m as i32;
            }
        }
        (marks[0], marks[1])
    }
    fn render(
        &self,
        m: u32,
        w: u32,
        h: u32,
    ) -> Option<slint::SharedPixelBuffer<slint::Rgba8Pixel>> {
        let rgba = if self.style == 10 {
            let dir = folder(&self.id).ok()?;
            let mut a = read(&dir).ok()?;
            a.custom = self.custom.clone();
            a.validate().ok()?;
            let img = image(&dir, a.at_minute(&self.sky(m), m), true).ok()?;
            img.thumbnail(w, h).into_rgba8()
        } else {
            let day = if let Some((lat, lon, _)) = self.location {
                let utc = self.at(m);
                Day::solar(
                    utc.ordinal0(),
                    if utc.date_naive().leap_year() {
                        366
                    } else {
                        365
                    },
                    (utc.hour() * 60 + utc.minute()) as f64,
                    lat,
                    lon,
                )
            } else {
                Day::local(m as f64)
            };
            return Some(slint::SharedPixelBuffer::clone_from_slice(
                &landscape::render(self.style as usize - 1, day, w, h),
                w,
                h,
            ));
        };
        Some(slint::SharedPixelBuffer::clone_from_slice(
            rgba.as_raw(),
            rgba.width(),
            rgba.height(),
        ))
    }
}
pub(super) fn install(ui: &PanelWindow) -> slint::Timer {
    let weak = ui.as_weak();
    ui.window().on_winit_window_event(move |_, ev| {
        if let winit::event::WindowEvent::DroppedFile(path) = ev
            && let Some(ui) = weak.upgrade()
            && ui.get_page() == 18
        {
            ui.invoke_library(s("import"), s(path.to_string_lossy().into_owned()));
        }
        EventResult::Propagate
    });
    let timer = slint::Timer::default();
    let weak = ui.as_weak();
    let mut last = None;
    let mut cached = None;
    let mut refresh_at = std::time::Instant::now();
    let busy = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut label = String::new();
    timer.start(
        slint::TimerMode::Repeated,
        std::time::Duration::from_millis(100),
        move || {
            let Some(ui) = weak.upgrade() else { return };
            let style = ui.get_paper_style();
            if ui.get_page() != 18 || style < 7 {
                ui.set_playing(false);
                return;
            }
            if busy.load(Ordering::Relaxed) {
                return;
            }
            let city = if ui.get_paper_weather() {
                ui.get_paper_city()
            } else {
                SharedString::default()
            };
            let id = ui.get_asset_id().to_string();
            let now_tick = std::time::Instant::now();
            if now_tick >= refresh_at
                || cached
                    .as_ref()
                    .is_none_or(|(c, k, _, _)| *c != city || *k != id)
            {
                let loc = if city.is_empty() {
                    None
                } else {
                    weather::location(city.trim())
                };
                let modified = folder(&id)
                    .ok()
                    .and_then(|d| d.join("asset.json").metadata().ok()?.modified().ok());
                cached = Some((city, id.clone(), loc, modified));
                refresh_at = now_tick + std::time::Duration::from_secs(1);
            }
            let (_, _, location, revision) = cached.as_ref().unwrap();
            let (location, revision) = (*location, *revision);
            if style == 10 && location.is_none() {
                ui.set_clock_label(s("请开启所在城市并保存，等待坐标解析"));
                ui.set_day_image(Default::default());
                ui.set_paper_hours(ModelRc::default());
                ui.set_rise_mark(-1.);
                ui.set_set_mark(-1.);
                last = None;
                return;
            }
            let now = Utc::now();
            let local = location.map_or_else(
                || now.with_timezone(&chrono::Local).naive_local(),
                |(_, _, z)| now.with_timezone(&z).naive_local(),
            );

            let custom = if style == 10 {
                let Some(times) = draft(&ui) else {
                    ui.set_clock_label(s("请填写不重复的 HH:MM 时间"));
                    last = None;
                    return;
                };
                times
            } else {
                vec![]
            };
            let key = Preview {
                custom,
                style,
                id,
                location,
                date: local.date(),
                revision,
            };
            if ui.get_minute() < 0. || (ui.get_follow_now() && !ui.get_playing()) {
                ui.set_minute((local.hour() * 60 + local.minute()) as f32);
            }
            if ui.get_playing() {
                ui.set_minute((ui.get_minute() + 10.) % 1440.);
            }
            let m = ui.get_minute() as u32;
            if last.as_ref() == Some(&(key.clone(), m)) {
                return;
            }
            let refresh = last.as_ref().is_none_or(|(k, _)| k != &key);
            last = Some((key.clone(), m));
            if refresh {
                let (r, t) = key.events();
                ui.set_rise_mark(r as f32);
                ui.set_set_mark(t as f32);
                label = if r < 0 {
                    "极昼或极夜".into()
                } else {
                    format!(
                        "{}日出 {} · 日落 {}",
                        if location.is_none() { "示意 · " } else { "" },
                        hm(r as u32),
                        hm(t as u32)
                    )
                };
            }
            let text = format!("{}   ·   {label}", hm(m));
            let weak = ui.as_weak();
            let done = busy.clone();
            busy.store(true, Ordering::Relaxed);
            // Return only pixel buffers to the event loop.

            std::thread::spawn(move || {
                let hours = refresh.then(|| {
                    (0..12)
                        .map(|i| key.render(i * 120, 192, 108))
                        .collect::<Vec<_>>()
                });
                let frame = key.render(m, 480, 270);
                let _ = weak.upgrade_in_event_loop(move |ui| {
                    done.store(false, Ordering::Relaxed);
                    if ui.get_paper_style() == style && ui.get_asset_id().as_str() == key.id {
                        if let Some(hours) = hours {
                            ui.set_paper_hours(ModelRc::new(VecModel::from(
                                hours
                                    .into_iter()
                                    .map(|b| {
                                        b.map_or_else(Default::default, slint::Image::from_rgba8)
                                    })
                                    .collect::<Vec<_>>(),
                            )))
                        }
                        ui.set_clock_label(s(text.as_str()));
                        ui.set_day_image(
                            frame.map_or_else(Default::default, slint::Image::from_rgba8),
                        );
                    }
                });
            });
        },
    );
    timer
}
