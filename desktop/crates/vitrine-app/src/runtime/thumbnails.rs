//! On-demand management thumbnails. Paint the live scene, never serialize
//! the teaching projection, private layout values or an in-progress roll call.
use super::*;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use std::sync::mpsc::SyncSender;
use vitrine_render::compose::render_offscreen;

pub(crate) const WIDTH: u32 = 248;
pub(crate) const HEIGHT: u32 = 140;
// Remain below the 4 MiB framed IPC ceiling after base64 and JSON encoding.
pub(crate) const BATCH: usize = 16;
static QUEUE: Mutex<Option<Request>> = Mutex::new(None);

pub(super) struct Request {
    epoch: u64,
    ids: Vec<String>,
    reply: SyncSender<Value>,
}

pub(crate) fn request(epoch: u64, ids: Vec<String>) -> Result<Value, String> {
    if ids.is_empty() || ids.len() > BATCH || ids.iter().any(|id| id.len() > 256) {
        return Err("无效预览请求".into());
    }
    let (reply, rx) = std::sync::mpsc::sync_channel(1);
    *QUEUE.lock().map_err(|_| "预览不可用")? = Some(Request { epoch, ids, reply });
    rx.recv_timeout(Duration::from_millis(1300))
        .map_err(|_| "桌面预览暂不可用".into())
}

pub(super) fn take() -> Option<Request> {
    QUEUE.lock().ok()?.take()
}

// Keep the full width of every card. Align tall schedules and notifications
// to the top of the same landscape viewport, without stretching the text.
fn frame(w: u32, h: u32) -> (f32, Transform2D) {
    let ratio = WIDTH as f32 / w.max(1) as f32;
    let y = ((HEIGHT as f32 - h as f32 * ratio) / 2.).max(0.);
    (ratio, Transform2D::translate(0., y))
}

impl Request {
    pub(super) fn paint(self, runtime: &mut Runtime) {
        if crate::security::ui_epoch() != Ok(Some(self.epoch)) {
            return;
        }
        let mut frames = Map::new();
        for live in &mut runtime.widgets {
            let local = live.entry.package == crate::data_core::TEACHING_PACKAGE
                && matches!(
                    live.entry.widget.as_str(),
                    "shortcuts" | "flip-clock" | "weather" | "scene"
                );
            if !(local || is_teaching_widget(&live.entry.package, &live.entry.widget))
                || !self.ids.contains(&live.entry.id)
                || runtime
                    .roll_call
                    .as_ref()
                    .is_some_and(|r| r.key == live.key)
                || live.inst.failed.is_some()
            {
                continue;
            }
            let (w, h) = rect_size(&live.screen);
            let (ratio, origin) = frame(w, h);
            let scale = live.scale * ratio;
            let now = live.inst.now();
            let dirty = live.inst.renderer.scene.paint_dirty;
            let result = render_offscreen(&runtime.dc, WIDTH, HEIGHT, |dc| {
                if let Some(text) = live.placeholder {
                    return crate::campus::badge::draw(
                        &runtime.gpu,
                        dc,
                        Transform2D::IDENTITY,
                        (WIDTH, HEIGHT),
                        0.85,
                        text,
                        true,
                    );
                }
                let backdrop = crate::glass::monitor_at(&runtime.monitors, &live.screen).map(|m| {
                    let offset = Transform2D::translate(
                        (m.rect.left - live.screen.left) as f32,
                        (m.rect.top - live.screen.top) as f32,
                    );
                    runtime.backdrops.view(
                        &m.device,
                        offset.then(Transform2D::scale(ratio, ratio)).then(origin),
                    )
                });
                live.inst.renderer.paint(
                    &runtime.gpu,
                    dc,
                    Transform2D::scale(scale, scale).then(origin),
                    now,
                    backdrop.as_ref(),
                )?;
                if let Some(text) = live.campus_badge.as_deref() {
                    crate::campus::badge::draw(
                        &runtime.gpu,
                        dc,
                        origin,
                        (WIDTH, (h as f32 * ratio).round() as u32),
                        scale,
                        text,
                        false,
                    )?;
                }
                Ok(())
            });
            // Rendering a thumbnail must never consume a pending desktop repaint.
            live.inst.renderer.scene.paint_dirty |= dirty;
            if let Ok(pixels) = result {
                frames.insert(
                    live.entry.id.clone(),
                    Value::String(BASE64_STANDARD.encode(pixels)),
                );
            }
        }
        let _ = self.reply.send(Value::Object(frames));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thumbnail_viewport_aligns_tall_and_centres_wide_without_distorting() {
        let (r, a) = frame(200, 900);
        assert_eq!(a.0[5], 0.);
        assert_eq!(r * 200., WIDTH as f32);
        let (r, b) = frame(600, 120);
        assert!((r * 120. + 2. * b.0[5] - HEIGHT as f32).abs() < 0.1);
        assert!(request(0, vec!["x".to_owned(); BATCH + 1]).is_err());
    }

    #[test]
    fn teaching_scenes_render_in_one_frame_and_each_duty_chip_has_its_own_target() {
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize,
        };
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe {
                    CoUninitialize();
                }
            }
        }
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        }
        let _apartment = Apartment;
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../dist");
        let pkg = crate::headless::open_package(&root).unwrap();
        let gpu = Gpu::new(false).unwrap();
        let dc = gpu.new_context().unwrap();
        let names = ["林青禾", "齐晨光", "沈念夏", "程明月", "陶安然", "齐晨光"];
        let people = names
            .iter()
            .enumerate()
            .map(|(i, name)| {
                serde_json::json!({
                    "id":format!("demo-{i}"),"name":name,"count":i,"isLeader":i==0
                })
            })
            .collect::<Vec<_>>();
        let duty = serde_json::json!({"configured":true,"today":{"flexible":true,"people":people,
            "slots":[{"area":null,"members":names}],"groupName":"第三组","leader":{"actual":names[0]}}});
        let notices = serde_json::json!({"items":[{"title":"班会","body":"周五举行","pinned":true},{"title":"还书","body":"请按时归还图书"}]});
        let links = serde_json::json!([{"id":"0","label":"科学","kind":"folder"},{"id":"1","label":"绘画","kind":"app"}]);
        for (id, w, h, data) in [
            ("shortcuts", 424, 280, links),
            ("duty", 560, 136, duty),
            ("announcement", 276, 920, notices),
        ] {
            let size = (w as f32, h as f32);
            let settings = if id == "shortcuts" {
                serde_json::json!({"theme":"light","_shortcuts":data})
            } else {
                serde_json::json!({"theme":"light","_teaching":data})
            }
            .to_string();
            let mut inst =
                WidgetInstance::new(&gpu, &pkg, id, "example", &settings, "{}", size).unwrap();
            inst.pump();
            assert!(inst.failed.is_none());
            let now = inst.now() + 500.0;
            inst.renderer.prepare(now);
            let (ratio, origin) = frame(w, h);
            let pixels = render_offscreen(&dc, WIDTH, HEIGHT, |dc| {
                inst.renderer.paint(
                    &gpu,
                    dc,
                    Transform2D::scale(ratio, ratio).then(origin),
                    now,
                    None,
                )
            })
            .unwrap();
            assert!(
                pixels
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .filter(|p| p[0] > 150 && p[3] > 150)
                    .count()
                    > 1000
            );
            if let Some(out) = std::env::var_os("CW_THUMB_TEST_OUTPUT") {
                vitrine_render::compose::write_png(
                    &std::path::PathBuf::from(out).join(format!("thumb-{id}.png")),
                    WIDTH,
                    HEIGHT,
                    &pixels,
                )
                .unwrap();
            }
            if id == "shortcuts" {
                let mut targets = std::collections::BTreeSet::new();
                for x in (0..w).step_by(4) {
                    for y in (0..h).step_by(4) {
                        if let Some(slot) = inst
                            .renderer
                            .hit_test(x as f32, y as f32)
                            .and_then(|node| inst.renderer.scene.node(node))
                            .and_then(|n| n.attr("dataShortcutId"))
                            .and_then(|v| v.as_str())
                        {
                            targets.insert(slot.to_owned());
                        }
                    }
                }
                assert_eq!(
                    targets,
                    ["0".to_owned(), "1".to_owned()].into_iter().collect()
                );
            }
            if id == "duty" {
                let mut targets = std::collections::BTreeSet::new();
                for x in (0..w).step_by(4) {
                    for y in (0..h).step_by(4) {
                        if let Some(person) = duty_target(&inst, x as f32, y as f32) {
                            targets.insert(person.to_owned());
                        }
                    }
                }
                assert_eq!(targets, (0..6).map(|i| format!("demo-{i}")).collect());
            }
        }
    }
}
