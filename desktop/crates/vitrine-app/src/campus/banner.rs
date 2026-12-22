//! A non-activating classroom overlay owned by the Windows UI thread.
//! Closing the window never produces an acknowledgment.
use super::{Alert, Campus};
use crate::flyout::parse_hex;
use std::{
    cell::Cell,
    sync::mpsc,
    time::{Duration, Instant},
};
use vitrine_desktop::{monitors::Monitor, window::register_class};
use vitrine_render::{compose::WindowVisual, gpu::Gpu};
use windows::Win32::{
    Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM},
    Graphics::{
        Direct2D::{Common::D2D_RECT_F, *},
        DirectWrite::*,
    },
    UI::WindowsAndMessaging::*,
};
use windows::core::{PCWSTR, Result, w};
use windows_numerics::{Matrix3x2, Vector2};

// Test-only real HWNDs receive messages but are never shown or focused.
pub(crate) fn isolated_windows() -> bool {
    cfg!(debug_assertions)
        && std::env::var_os("CLASSWIDGET_PHASE10_MOCK").as_deref() == Some("1".as_ref())
        && std::env::var_os("CLASSWIDGET_DATA_DIR").is_some_and(|dir| {
            let path = std::path::Path::new(&dir);
            path.parent() == Some(std::env::temp_dir().as_path())
                && path
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("cw-phase10-"))
        })
}

const CLASS: PCWSTR = w!("ClassWidget.ClassAnnouncement");
const LIFETIME: Duration = Duration::from_secs(15);
const LINE: f32 = 32.;
const PAGE_LINES: u32 = 3;
const TOP: f32 = 63.;

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Close,
    Confirm,
    Next,
}

thread_local! {
    static PRESS:Cell<Option<(HWND,Action)>>=const {Cell::new(None)};
    static CLICK:Cell<Option<(HWND,Action)>>=const {Cell::new(None)};
    static SIZE:Cell<(f32,f32)>=const {Cell::new((1.,1.))};
}

fn hit(x: f32, y: f32, width: f32) -> Option<Action> {
    if !(9.0..=53.).contains(&y) {
        return None;
    }
    match width - x {
        12.0..=76.0 => Some(Action::Close),
        88.0..=208.0 => Some(Action::Confirm),
        220.0..=366.0 => Some(Action::Next),
        _ => None,
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_CAPTURECHANGED | WM_CANCELMODE => PRESS.set(None),
        WM_CLOSE => CLICK.set(Some((hwnd, Action::Close))),
        WM_LBUTTONDOWN | WM_LBUTTONUP => {
            let (w, s) = SIZE.get();
            let a = hit(
                (lp.0 as i16) as f32 / s,
                ((lp.0 >> 16) as i16) as f32 / s,
                w,
            )
            .map(|a| (hwnd, a));
            if msg == WM_LBUTTONDOWN {
                PRESS.set(a);
            } else if PRESS.take() == a && a.is_some() {
                CLICK.set(a);
            }
        }
        _ => return unsafe { DefWindowProcW(hwnd, msg, wp, lp) },
    }
    LRESULT(0)
}

struct Text {
    width: f32,
    height: f32,
    pages: u32,
    layout: IDWriteTextLayout,
}

impl Text {
    fn new(gpu: &Gpu, width: f32, title: &str, body: &str) -> Result<Self> {
        let content = format!("{title}\n{body}");
        unsafe {
            let format = gpu.dwrite.CreateTextFormat(
                w!("Microsoft YaHei UI"),
                None,
                DWRITE_FONT_WEIGHT_MEDIUM,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                22.,
                w!("zh-CN"),
            )?;
            format.SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, LINE, 24.)?;
            format.SetWordWrapping(DWRITE_WORD_WRAPPING_WRAP)?;
            let layout = gpu.dwrite.CreateTextLayout(
                &content.encode_utf16().collect::<Vec<_>>(),
                &format,
                width - 48.,
                16000.,
            )?;
            let title_range = DWRITE_TEXT_RANGE {
                startPosition: 0,
                length: title.encode_utf16().count() as u32,
            };
            layout.SetFontWeight(DWRITE_FONT_WEIGHT_BOLD, title_range)?;
            layout.SetFontSize(24., title_range)?;
            let mut metrics = DWRITE_TEXT_METRICS::default();
            layout.GetMetrics(&mut metrics)?;
            Ok(Self {
                width,
                height: TOP + metrics.lineCount.min(PAGE_LINES) as f32 * LINE + 16.,
                pages: metrics.lineCount.div_ceil(PAGE_LINES),
                layout,
            })
        }
    }

    fn draw(
        &self,
        gpu: &Gpu,
        dc: &ID2D1DeviceContext,
        page: u32,
        label: &str,
        dark: bool,
    ) -> Result<()> {
        let w = self.width;
        let rect = |left, top, right, bottom| D2D_RECT_F {
            left,
            top,
            right,
            bottom,
        };
        let ink = parse_hex(if dark { "#F4F5FF" } else { "#16213B" });
        let accent = parse_hex(if dark { "#B8B2FF" } else { "#5145CD" });
        let base = parse_hex(if dark { "#1D1E32" } else { "#F7F8FF" });
        unsafe {
            let brush = dc.CreateSolidColorBrush(&base, None)?;
            let border = rect(1., 1., w - 1., self.height - 1.);
            let outer = D2D1_ROUNDED_RECT {
                rect: border,
                radiusX: 14.,
                radiusY: 14.,
            };
            dc.FillRoundedRectangle(&outer, &brush);
            brush.SetColor(&accent);
            dc.DrawRoundedRectangle(&outer, &brush, 2., None);
            let header = gpu.dwrite.CreateTextFormat(
                w!("Microsoft YaHei UI"),
                None,
                DWRITE_FONT_WEIGHT_SEMI_BOLD,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                20.,
                w!("zh-CN"),
            )?;
            header.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
            header.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
            let text = |s: &str, r: &D2D_RECT_F| {
                dc.DrawText(
                    &s.encode_utf16().collect::<Vec<_>>(),
                    &header,
                    r,
                    &brush,
                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                    DWRITE_MEASURING_MODE_NATURAL,
                )
            };
            text(
                if w > 660. {
                    "重要通知   ·   ClassWidget"
                } else {
                    "重要通知"
                },
                &rect(24., 9., w - 220., 53.),
            );
            header.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
            text("关闭", &rect(w - 76., 9., w - 12., 53.));
            if self.pages > 1 {
                let next = if page + 1 == self.pages {
                    "首页"
                } else {
                    "下页"
                };
                text(
                    &format!("{} / {}  {next}", page + 1, self.pages),
                    &rect(w - 366., 9., w - 220., 53.),
                );
            }
            let button = rect(w - 208., 9., w - 88., 53.);
            dc.FillRoundedRectangle(
                &D2D1_ROUNDED_RECT {
                    rect: button,
                    radiusX: 9.,
                    radiusY: 9.,
                },
                &brush,
            );
            brush.SetColor(&base);
            text(label, &button);
            brush.SetColor(&ink);
            dc.PushAxisAlignedClip(
                &rect(24., TOP, w - 24., self.height - 16.),
                D2D1_ANTIALIAS_MODE_ALIASED,
            );
            dc.DrawTextLayout(
                Vector2 {
                    X: 24.,
                    Y: TOP - page as f32 * PAGE_LINES as f32 * LINE,
                },
                &self.layout,
                &brush,
                D2D1_DRAW_TEXT_OPTIONS_NONE,
            );
            dc.PopAxisAlignedClip();
        }
        Ok(())
    }
}

struct Popup {
    hwnd: HWND,
    surface: WindowVisual,
    alert: Alert,
    monitor: Monitor,
    text: Text,
    page: u32,
    label: &'static str,
    deadline: Instant,
    pending: Option<mpsc::Receiver<bool>>,
}

impl Drop for Popup {
    fn drop(&mut self) {
        PRESS.set(None);
        CLICK.set(None);
        let _ = self.surface.release();
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
    }
}

impl Popup {
    fn create(gpu: &Gpu, hinst: HINSTANCE, m: &Monitor, alert: Alert) -> Result<Self> {
        register_class(hinst, CLASS, proc)?;
        let scale = m.scale;
        let screen = m.work.right - m.work.left;
        let width = (screen as f32 / scale - 24.).min(1040.);
        let text = Text::new(gpu, width, &alert.title, &alert.body)?;
        let w = (text.width * scale).round() as i32;
        let h = (text.height * scale).round() as i32;
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_NOREDIRECTIONBITMAP,
                CLASS,
                w!("ClassWidget · 重要通知"),
                WS_POPUP,
                m.work.left + (screen - w) / 2,
                m.work.top + (12. * scale) as i32,
                w,
                h,
                None,
                None,
                Some(hinst),
                None,
            )?
        };
        let surface = WindowVisual::new(gpu, hwnd).inspect_err(|_| unsafe {
            let _ = DestroyWindow(hwnd);
        })?;
        SIZE.set((width, scale));
        Ok(Self {
            hwnd,
            surface,
            monitor: m.clone(),
            alert,
            text,
            page: 0,
            label: "",
            deadline: Instant::now() + LIFETIME,
            pending: None,
        })
    }

    fn paint(&mut self, gpu: &Gpu, dc: &ID2D1DeviceContext, label: &'static str) -> Result<()> {
        let s = self.monitor.scale;
        self.surface.draw(
            gpu,
            dc,
            (self.text.width * s).round() as u32,
            (self.text.height * s).round() as u32,
            |dc, origin| {
                unsafe {
                    dc.SetTransform(&Matrix3x2 {
                        M11: s,
                        M22: s,
                        M12: 0.,
                        M21: 0.,
                        M31: origin.0[4],
                        M32: origin.0[5],
                    });
                }
                self.text.draw(
                    gpu,
                    dc,
                    self.page,
                    label,
                    vitrine_script::appearance::is_dark(),
                )
            },
        )?;
        if self.label.is_empty() && !isolated_windows() {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
            }
        }
        self.label = label;
        Ok(())
    }

    fn update(
        &mut self,
        campus: &'static Campus,
        gpu: &Gpu,
        dc: &ID2D1DeviceContext,
    ) -> Result<bool> {
        let Some(online) = campus.alert_state(&self.alert) else {
            return Ok(false);
        };
        let mut label = if online {
            "确认收到"
        } else {
            "离线待确认"
        };
        let mut dirty = false;
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Ok(true) => return Ok(false),
                Ok(false) | Err(mpsc::TryRecvError::Disconnected) => {
                    self.pending = None;
                    self.deadline = Instant::now() + LIFETIME;
                    label = "请重试";
                }
                Err(mpsc::TryRecvError::Empty) => label = "确认中…",
            }
        } else if self.label == "请重试" && online {
            label = self.label;
        }
        if let Some((hwnd, action)) = CLICK.take()
            && hwnd == self.hwnd
        {
            match action {
                Action::Close => return Ok(false),
                Action::Next if self.text.pages > 1 => {
                    self.page = (self.page + 1) % self.text.pages;
                    self.deadline = Instant::now() + LIFETIME;
                    dirty = true;
                }
                Action::Confirm if online && self.pending.is_none() => {
                    let (tx, rx) = mpsc::channel();
                    let alert = self.alert.clone();
                    std::thread::spawn(move || {
                        let _ = tx.send(campus.confirm_alert(&alert).is_ok());
                    });
                    self.pending = Some(rx);
                    label = "确认中…";
                }
                _ => {}
            }
        }
        if self.deadline <= Instant::now() && self.pending.is_none() {
            return Ok(false);
        }
        if dirty || label != self.label {
            self.paint(gpu, dc, label)?;
        }
        Ok(true)
    }
}

#[derive(Default)]
pub struct Banner {
    visible: Option<Popup>,
    requested: Option<Alert>,
    retry_at: Option<Instant>,
}

impl Banner {
    pub fn open(&mut self, alert: Alert) {
        self.visible = None;
        self.requested = Some(alert);
    }
    pub fn tick(
        &mut self,
        campus: &'static Campus,
        gpu: &Gpu,
        dc: &ID2D1DeviceContext,
        hinst: HINSTANCE,
        monitor: Option<&Monitor>,
    ) {
        let Some(m) = monitor else {
            self.visible = None;
            return;
        };
        if let Some(p) = &mut self.visible
            && &p.monitor != m
        {
            self.requested = Some(p.alert.clone());
            self.visible = None;
        }
        if self.visible.is_none() {
            if self.retry_at.is_some_and(|until| until > Instant::now()) {
                return;
            }
            let Some(alert) = self
                .requested
                .take()
                .or_else(|| campus.pending_alerts(true).pop())
            else {
                return;
            };
            if campus.alert_state(&alert).is_none() {
                return;
            }
            match Popup::create(gpu, hinst, m, alert) {
                Ok(p) => self.visible = Some(p),
                Err(e) => {
                    log::warn!("announcement window: {e}");
                    self.retry_at = Some(Instant::now() + Duration::from_secs(5));
                    return;
                }
            }
        }
        let p = self.visible.as_mut().unwrap();
        let first = p.label.is_empty();
        match p.update(campus, gpu, dc) {
            Ok(true) => {
                if first && campus.mark_shown(&p.alert) {
                    super::speech::enqueue(campus, p.alert.clone());
                }
            }
            Ok(false) => self.visible = None,
            Err(e) => {
                log::warn!("announcement draw: {e}");
                self.retry_at = Some(Instant::now() + Duration::from_secs(5));
                self.visible = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_banner_does_not_confirm_on_background_or_close() {
        assert!(hit(620., 30., 660.) == Some(Action::Close));
        assert!(hit(500., 30., 660.) == Some(Action::Confirm));
        assert!(hit(500., 60., 660.).is_none());
        assert!(hit(144., 30., 660.).is_none());
        assert_eq!(LIFETIME, Duration::from_secs(15));
    }

    #[test]
    fn banner_wraps_and_paginates() {
        use vitrine_render::compose::{render_offscreen, write_png};
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize,
        };
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        }
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe {
                    CoUninitialize();
                }
            }
        }
        let _apartment = Apartment;
        let gpu = Gpu::new(false).unwrap();
        let dc = gpu.new_context().unwrap();
        for (name, width, title, body) in [
            (
                "short",
                1040.,
                "运动会集合时间调整",
                "请全班同学在下午两点前，携带水杯和号码牌到操场东侧集合。".to_string(),
            ),
            (
                "long",
                580.,
                "关于下周班级阅读交流活动的准备事项",
                "请大家提前选好一本喜欢的书，带到教室与同学分享。".repeat(9),
            ),
        ] {
            let content = Text::new(&gpu, width, title, &body).unwrap();
            assert_eq!(content.pages > 1, name == "long");
            let w = width as u32;
            let h = content.height as u32;
            for dark in [false, true] {
                let pixels =
                    render_offscreen(&dc, w, h, |dc| content.draw(&gpu, dc, 0, "确认收到", dark))
                        .unwrap();
                assert!(pixels.as_chunks::<4>().0.iter().any(|p| p[3] == 255));
                if let Some(dir) = std::env::var_os("CW_BANNER_TEST_OUTPUT") {
                    let theme = if dark { "dark" } else { "light" };
                    let path =
                        std::path::PathBuf::from(dir).join(format!("banner-{name}-{theme}.png"));
                    write_png(&path, w, h, &pixels).unwrap();
                }
            }
        }
    }
}
