//! The live application: widget windows beneath the desktop icons, the script
//! and render loop, the tray icon, power-aware pausing and Explorer restarts.
//!
//! Everything runs on the main (STA) thread except the input hook, the system
//! metrics collector, the icon-geometry poller and network requests, which
//! report back through a channel and wake the loop with `WM_APP_WAKE`.

mod shortcut_drop;
pub(crate) mod thumbnails;

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde_json::{Map, Value};
use vitrine_desktop::input::{
    self, PointerEvent, PointerKind, RoutingState, Target, WM_VITRINE_POINTER,
};
use vitrine_desktop::monitors::{self, Monitor};
use vitrine_desktop::shell::{self, DesktopLayer};
use vitrine_desktop::window;
use vitrine_render::backdrop::BackdropCache;
use vitrine_render::compose::WindowVisual;
use vitrine_render::gpu::Gpu;
use vitrine_render::scene::NodeId;
use vitrine_render::style::Transform2D;
use vitrine_system::{Collector, Metric};
use vitrine_widgets::config::Config;
use vitrine_widgets::layout::{Instance, Layout};
use vitrine_widgets::package::{self, InstalledPackage};
use vitrine_widgets::paths;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Direct2D::ID2D1DeviceContext;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::RemoteDesktop::{
    NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification,
};
use windows::Win32::UI::Shell::{QUERY_USER_NOTIFICATION_STATE, SHQueryUserNotificationState};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, w};

use crate::edit::EditMode;
use crate::grid::Geometry;
use crate::i18n::t;
use crate::instance::{Effect, WidgetInstance};
use crate::liveness::{Stage, mark};
use crate::shellapi::{self, Item, Tray};

pub const HOST_CLASS: PCWSTR = w!("ClassWidgetDesktopHost");
const WIDGET_CLASS: PCWSTR = w!("VitrineWidget");
/// Broadcast-free reload request: posted to the host window by `vitrine install`
/// and the control panel after they change packages, layout or settings.
pub const RELOAD_MESSAGE: PCWSTR = w!("ClassWidgetDesktop.Reload");
/// Runs a menu command (`wparam` = command id) in the running instance.
pub const COMMAND_MESSAGE: PCWSTR = w!("ClassWidgetDesktop.Command");
const HOTKEY_EDIT: i32 = 1;
pub static EDITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

const WM_APP_WAKE: u32 = WM_APP + 1;
const WM_APP_TRAY: u32 = WM_APP + 2;
const TIMER_REATTACH: usize = 1;
const TIMER_POWER: usize = 2;
const TIMER_RELAYOUT: usize = 3;
const TIMER_DEV: usize = 4;
/// Slideshow/Spotlight check while some widget shows glass.
const TIMER_WALLPAPER: usize = 5;
const WALLPAPER_POLL_MS: u32 = 60_000;

/// `vitrine --dev <dir>`: an unpacked package loaded on top of the installed
/// ones and restarted whenever its files change.
pub static DEV_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Latest modification time of any file under `dir`.
fn tree_stamp(dir: &std::path::Path) -> Option<std::time::SystemTime> {
    let mut latest = None;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).ok()?.flatten() {
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() {
                stack.push(e.path());
            } else if let Ok(t) = meta.modified() {
                latest = latest.max(Some(t));
            }
        }
    }
    latest
}

const WTS_SESSION_LOCK: u32 = 0x7;
const WTS_SESSION_UNLOCK: u32 = 0x8;

/// Messages queued by the window procedures and handled by [`Runtime::tick`]
/// (so that no procedure ever needs to borrow the runtime).
#[derive(Debug)]
pub enum HostMsg {
    Pointer(PointerEvent),
    AttendanceKey(crate::roll_call::Key),
    Tray(u32, POINT),
    Timer(usize),
    TaskbarCreated,
    DisplayChanged,
    Reload,
    Activate,
    CommandRequest(u32, Option<u64>),
    SessionLocked(bool),
    Disconnected(bool),
    DisplayOn(bool),
    AppearanceChanged,
    /// The desktop wallpaper changed (behind `backdropFilter` glass).
    WallpaperChanged,
    Edit(crate::edit::Input),
}

enum Event {
    FileTransfer(Box<shortcut_drop::Transfer>),
    Fetch {
        instance: String,
        payload: String,
    },
    /// A size variant of the edit sheet rendered off-screen (premultiplied BGRA).
    SheetPreview {
        key: String,
        w: u32,
        h: u32,
        bgra: Arc<Vec<u8>>,
    },
    Prompt {
        instance: String,
        payload: String,
        epoch: u64,
    },
    System(Value),
}

thread_local! {
    static INBOX: RefCell<VecDeque<HostMsg>> = const { RefCell::new(VecDeque::new()) };
    static MESSAGES: RefCell<(u32, u32, u32)> = const { RefCell::new((0, 0, 0)) };
}

fn push(msg: HostMsg) {
    INBOX.with_borrow_mut(|q| {
        // Only adjacent moves to the same card are interchangeable. Keep
        // press/release, leave, wheel and security events in original order.
        if let HostMsg::Pointer(next) = &msg
            && next.kind == PointerKind::Move
            && let Some(HostMsg::Pointer(last)) = q.back_mut()
            && last.kind == PointerKind::Move
            && last.key == next.key
        {
            *last = *next;
            return;
        }
        q.push_back(msg);
    });
}

pub(crate) fn interrupt_menu() -> bool {
    INBOX.with_borrow(|q| {
        q.iter().any(|m| {
            matches!(
                m,
                HostMsg::Activate
                    | HostMsg::SessionLocked(_)
                    | HostMsg::Disconnected(_)
                    | HostMsg::DisplayOn(false)
                    | HostMsg::TaskbarCreated
                    | HostMsg::CommandRequest(..)
            )
        })
    })
}

/// Queues a message for the next tick (used by other window procedures).
pub(crate) fn push_host(msg: HostMsg) {
    push(msg);
}

/// Size variants waiting to be rendered for the edit sheet: preview key,
/// package, widget and size in cells.
type SheetQueue = Arc<(
    Mutex<VecDeque<(String, InstalledPackage, String, (i32, i32))>>,
    Condvar,
)>;

/// A widget instance placed on the desktop.
struct Live {
    entry: Instance,
    key: u32,
    inst: WidgetInstance,
    window: Option<(HWND, WindowVisual)>,
    screen: RECT,
    scale: f32,
    force_paint: bool,
    hover: Option<NodeId>,
    pressed: Option<NodeId>,
    storage: Map<String, Value>,
    /// Package version the instance was created from (to detect upgrades).
    version: String,
    /// Running move/resize animation of the window.
    anim: Option<RectAnim>,
    /// The window was just created: fade and scale in after the first frame.
    appear: bool,
    /// Last serialized settings sent to QuickJS (used to skip redundant dispatches).
    last_settings: String,
    weather_revision: u64,
    scene_revision: u64,
    campus_badge: Option<String>,
    placeholder: Option<&'static str>,
    campus_active: bool,
    timetable: Option<crate::campus::TimetableView>,
    dates: Option<crate::campus::DateView>,
    announcements: Option<crate::campus::AnnouncementView>,
    attendance: Option<crate::campus::attendance::AttendanceView>,
}

struct RectAnim {
    from: RECT,
    to: RECT,
    start: Instant,
    secs: f32,
}

fn ease_out(t: f32) -> f32 {
    1.0 - (1.0 - t.clamp(0.0, 1.0)).powi(3)
}

fn lerp_rect(a: RECT, b: RECT, t: f32) -> RECT {
    let l = |x: i32, y: i32| (x as f32 + (y - x) as f32 * t).round() as i32;
    RECT {
        left: l(a.left, b.left),
        top: l(a.top, b.top),
        right: l(a.right, b.right),
        bottom: l(a.bottom, b.bottom),
    }
}

/// Moves/resizes a widget window to `r` (pixels); the widget re-lays out at the new size.
fn apply_rect(layer: Option<&DesktopLayer>, live: &mut Live, r: RECT) {
    if r == live.screen {
        return;
    }
    if live.inst.renderer.uses_backdrop() {
        // Glass shows the wallpaper behind the window, which moved.
        live.force_paint = true;
    }
    let (ow, oh) = rect_size(&live.screen);
    let (nw, nh) = rect_size(&r);
    if (ow, oh) != (nw, nh) {
        live.inst
            .set_size(nw as f32 / live.scale, nh as f32 / live.scale);
        live.force_paint = true;
    }
    live.screen = r;
    if let (Some(layer), Some((hwnd, _))) = (layer, &live.window) {
        let _ = window::place(layer, *hwnd, r);
    }
}

pub struct Runtime {
    gpu: Gpu,
    dc: ID2D1DeviceContext,
    hinst: HINSTANCE,
    host: HWND,
    tray: Option<Tray>,
    layer: Option<DesktopLayer>,
    monitors: Vec<Monitor>,
    packages: Vec<InstalledPackage>,
    pub(crate) layout: Layout,
    config: Config,
    widgets: Vec<Live>,
    next_key: u32,
    collector: Collector,
    routing: Arc<RwLock<RoutingState>>,
    tx: Sender<Event>,
    rx: Receiver<Event>,
    banner: crate::campus::banner::Banner,
    drop_tile: Option<shortcut_drop::Tile>,
    locked: bool,
    session_locked: bool,
    disconnected: bool,
    display_off: bool,
    fullscreen: bool,
    user_paused: bool,
    edit: Option<EditMode>,
    /// Edit mode fading out, dropped at the deadline.
    edit_closing: Option<(EditMode, Instant)>,
    /// Rendered size variants of the edit sheet, by preview key (kept across
    /// sessions of edit mode), the renderer's queue and whether it runs.
    sheet_previews: HashMap<String, (u32, u32, Arc<Vec<u8>>)>,
    sheet_queue: SheetQueue,
    sheet_worker: bool,
    /// The gallery's last package tab (a package id), kept for the session.
    gallery_tab: Option<String>,
    /// Windows minimized for edit mode, restored when it ends.
    peek: Option<crate::peek::Peek>,
    /// Removed widgets fading out.
    dying: Vec<(Live, Instant)>,
    quit: bool,
    calendar_day: String,
    dev_stamp: Option<std::time::SystemTime>,
    /// Blurred wallpapers for `backdropFilter`, shared by all widgets.
    paper: crate::paper::Paper,
    weather: crate::paper::weather::Feed,
    scenes: crate::miniature::Feed,
    backdrops: BackdropCache,
    wallpaper_timer: bool,
    /// Widget count at the last backdrop sweep.
    swept_count: usize,
    admin_epoch: Option<u64>,
    roll_call: Option<crate::roll_call::Entry>,
    guide_on_unlock: bool,
    empty: crate::data_core::TeachingData,
}

fn storage_path(instance: &str) -> PathBuf {
    paths::data_dir()
        .join("storage")
        .join(format!("{instance}.json"))
}

fn rect_size(r: &RECT) -> (u32, u32) {
    (
        (r.right - r.left).max(1) as u32,
        (r.bottom - r.top).max(1) as u32,
    )
}

fn wake(host: isize) {
    unsafe {
        let _ = PostMessageW(
            Some(HWND(host as *mut _)),
            WM_APP_WAKE,
            WPARAM(0),
            LPARAM(0),
        );
    }
}

impl Runtime {
    fn new(hinst: HINSTANCE, host: HWND) -> Result<Runtime, String> {
        let gpu = Gpu::new(true).map_err(|e| format!("graphics: {e}"))?;
        let dc = gpu.new_context().map_err(|e| format!("graphics: {e}"))?;
        let (tx, rx) = channel();
        let host_id = host.0 as isize;
        let collector = {
            let tx = tx.clone();
            Collector::start(move |snapshot| {
                if tx.send(Event::System(snapshot)).is_ok() {
                    wake(host_id);
                }
            })
        };
        let routing = Arc::new(RwLock::new(RoutingState::default()));
        Ok(Runtime {
            gpu,
            dc,
            hinst,
            host,
            tray: None,
            layer: None,
            monitors: monitors::monitors(),
            packages: Vec::new(),
            layout: Layout::default(),
            config: Config::load(&paths::config_path()).unwrap_or_default(),
            widgets: Vec::new(),
            next_key: 1,
            collector,
            routing,
            tx,
            rx,
            banner: Default::default(),
            drop_tile: None,
            locked: false,
            session_locked: false,
            disconnected: false,
            display_off: false,
            fullscreen: false,
            user_paused: false,
            edit: None,
            edit_closing: None,
            sheet_previews: HashMap::new(),
            sheet_queue: Arc::new((Mutex::new(VecDeque::new()), Condvar::new())),
            sheet_worker: false,
            gallery_tab: None,
            peek: None,
            dying: Vec::new(),
            quit: false,
            calendar_day: String::new(),
            dev_stamp: DEV_DIR.get().and_then(|d| tree_stamp(d)),
            paper: Default::default(),
            weather: Default::default(),
            scenes: Default::default(),
            backdrops: BackdropCache::new(),
            wallpaper_timer: false,
            swept_count: 0,
            admin_epoch: None,
            roll_call: None,
            guide_on_unlock: crate::security::needs_setup()
                && !std::env::args().any(|a| a == "--background"),
            empty: crate::data_core::TeachingData::default(),
        })
    }

    fn paused(&self) -> bool {
        is_paused(
            self.locked,
            self.display_off,
            self.fullscreen,
            self.user_paused,
        )
    }

    // ── packages and layout ───────────────────────────────────────────

    /// Installs packs shipped next to the executable (`packs\*.vitrine`) once per file.
    fn install_bundled(&self) {
        let Some(epoch) = crate::security::epoch() else {
            return;
        };
        if let Err(error) = ensure_official_suite(epoch) {
            log::error!("teaching upgrade: {error}");
            let msg: Vec<u16> =
                format!("教学组件升级失败，考勤登记可能不可用。请退出旧版后重试。\n{error}\0")
                    .encode_utf16()
                    .collect();
            unsafe {
                let _ = MessageBoxW(
                    None,
                    PCWSTR(msg.as_ptr()),
                    w!("ClassWidget"),
                    MB_OK | MB_ICONWARNING,
                );
            }
        }
        let Some(dir) = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("packs")))
        else {
            return;
        };
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return;
        };
        let marker = paths::packages_dir().join(".bundled.json");
        let mut seen: Map<String, Value> = std::fs::read_to_string(&marker)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let mut changed = false;
        for e in entries.flatten() {
            let path = e.path();
            if path.extension().is_none_or(|x| x != "vitrine") {
                continue;
            }
            // Never let an older loose archive replace the built-in suite.
            if package::read_archive_manifest(&path)
                .is_ok_and(|m| m.id == crate::data_core::TEACHING_PACKAGE)
            {
                continue;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            let stamp = e.metadata().map(|m| m.len()).unwrap_or(0);
            if seen.get(&name).and_then(Value::as_u64) == Some(stamp) {
                continue;
            }
            // Stage/commit through the same authority as file and Store installs.
            let skip = package::read_archive_manifest(&path).ok().is_some_and(|m| {
                self.packages.iter().any(|p| {
                    p.manifest.id == m.id
                        && vitrine_widgets::manifest::compare_versions(
                            &p.manifest.version,
                            &m.version,
                        ) != std::cmp::Ordering::Less
                })
            });
            if !skip
                && let Err(e) = crate::security::local_mutate(crate::security::Op::Install(
                    path.to_string_lossy().into_owned(),
                ))
            {
                log::warn!("bundled install denied or failed: {e}");
                continue;
            }
            seen.insert(name, stamp.into());
            changed = true;
        }
        if changed {
            let _ = std::fs::write(&marker, Value::Object(seen).to_string());
        }
    }

    fn package(&self, id: &str) -> Option<&InstalledPackage> {
        self.packages.iter().find(|p| p.manifest.id == id)
    }

    fn resolve_package(&self, pkg: &str, widget: &str) -> Option<&InstalledPackage> {
        resolve_package_in(&self.packages, pkg, widget)
    }

    fn geometry(&self, monitor: &str) -> Option<Geometry> {
        monitors::resolve(&self.monitors, monitor)
            .map(|m| Geometry::for_monitor(&self.layout.grid, m))
    }

    fn primary_geometry(&self) -> Option<Geometry> {
        self.geometry("primary")
    }

    /// First run: a clock and a system monitor in the top-right corner.
    fn seed_layout(&mut self) {
        let _transaction = crate::security::transaction();
        if !crate::security::is_unlocked() {
            return;
        }
        self.layout
            .instances
            .extend(seed_classroom_instances(&self.packages));
        if !self.layout.instances.is_empty() {
            return;
        }
        let Some(g) = self.primary_geometry() else {
            return;
        };
        let Some(pkg) = self.package("dev.vitrine.essentials").cloned() else {
            return;
        };
        // Essentials 3 is the Conky column; older bundles had a clock and a
        // system monitor. Otherwise whatever the pack starts with.
        let mut seeds: Vec<&str> = ["conky", "clock", "system"]
            .into_iter()
            .filter(|id| pkg.widget(id).is_some())
            .collect();
        if seeds.contains(&"conky") {
            seeds.truncate(1);
        }
        if seeds.is_empty() {
            seeds.extend(pkg.manifest.widgets.first().map(|w| w.id.as_str()));
        }
        let mut y = 0;
        for wid in seeds {
            if let Some(w) = pkg.widget(wid) {
                let [cw, ch] = w.size.default;
                let (cw, ch) = (cw as i32, ch as i32);
                self.layout.instances.push(Instance {
                    id: vitrine_widgets::layout::new_instance_id(),
                    package: pkg.manifest.id.clone(),
                    widget: wid.into(),
                    monitor: "primary".into(),
                    x: (g.cols - cw).max(0),
                    y,
                    w: cw,
                    h: ch,
                    settings: Map::new(),
                });
                y += ch;
            }
        }
    }

    fn save_layout(&self) -> bool {
        if !crate::security::is_unlocked() {
            return false;
        }
        if let Err(e) =
            crate::security::local_mutate(crate::security::Op::SaveLayout(self.layout.clone()))
        {
            log::error!("saving layout: {e}");
            // A native modal loop must not hold the classroom transaction.
            std::thread::spawn(move || {
                let msg: Vec<_> = format!("未保存桌面布局。{e}\0").encode_utf16().collect();
                unsafe {
                    let _ = MessageBoxW(
                        None,
                        PCWSTR(msg.as_ptr()),
                        w!("ClassWidget"),
                        MB_OK | MB_ICONWARNING,
                    );
                }
            });
            return false;
        }
        true
    }

    /// Re-reads packages and layout from disk and reconciles running widgets.
    fn reload(&mut self) {
        self.end_registration();
        self.config = Config::load(&paths::config_path()).unwrap_or_default();
        self.paper.invalidate_schedule();
        let before = crate::i18n::language();
        crate::i18n::init(self.config.language.as_deref());
        let relaunch = before != crate::i18n::language();
        self.packages = package::scan(&paths::packages_dir());
        if let Some(dir) = DEV_DIR.get() {
            match package::open_dir(dir) {
                Ok(dev) => {
                    self.packages.retain(|p| p.manifest.id != dev.manifest.id);
                    self.packages.push(dev);
                }
                Err(e) => log::error!("dev package {}: {e}", dir.display()),
            }
        }
        for p in &mut self.packages {
            p.manifest.localize(crate::i18n::language());
        }
        if relaunch {
            log::info!("language: {}", crate::i18n::language());
            for mut live in std::mem::take(&mut self.widgets) {
                Self::destroy_window(&mut live);
            }
        }
        let first_run = !paths::layout_path().exists();
        self.layout = Layout::load(&paths::layout_path()).unwrap_or_else(|e| {
            log::error!("layout.json: {e}; starting empty");
            Layout::default()
        });
        if first_run {
            self.seed_layout();
            self.save_layout();
        }
        self.place_dev_widgets();
        self.calendar_day = crate::schedule_manager::today();

        let wanted: Vec<Instance> = self.layout.instances.clone();
        // Drop widgets that disappeared, whose package changed, or failed to load.
        let mut i = 0;
        while i < self.widgets.len() {
            let live = &self.widgets[i];
            let keep = wanted.iter().any(|e| {
                e.id == live.entry.id
                    && e.package == live.entry.package
                    && e.widget == live.entry.widget
            }) && self
                .resolve_package(&live.entry.package, &live.entry.widget)
                .is_some_and(|p| {
                    p.manifest.version == live.version && p.manifest.id == live.inst.package_id
                });
            if keep {
                i += 1;
            } else {
                let mut live = self.widgets.remove(i);
                Self::destroy_window(&mut live);
            }
        }
        for entry in wanted {
            if let Some(live) = self.widgets.iter_mut().find(|l| l.entry.id == entry.id) {
                let pkg = resolve_package_in(&self.packages, &entry.package, &entry.widget);
                let settings = initial_settings(pkg, &entry, &self.empty, &self.calendar_day);
                if settings != live.last_settings {
                    live.inst.set_settings(&settings);
                    live.last_settings = settings;
                }
                // On reload, also apply changed appearance settings to the
                // published timetable before the next paint.
                if live.dates.is_some()
                    || live.timetable.is_some()
                    || live.announcements.is_some()
                    || live.attendance.is_some()
                {
                    live.campus_badge = None;
                    live.force_paint = true;
                }
                live.timetable = None;
                live.dates = None;
                live.announcements = None;
                live.attendance = None;
                live.weather_revision = 0;
                live.scene_revision = 0;
                live.pressed = None;
                live.entry = entry;
            } else {
                self.spawn(entry);
            }
        }
        self.relayout();
        self.update_plan();
    }

    fn migrate_teaching_suite_if_needed(&mut self) -> bool {
        if !crate::security::is_unlocked() {
            return false;
        }
        let teaching_pkg_ready = self
            .package(crate::data_core::TEACHING_PACKAGE)
            .is_some_and(package_has_core_teaching_widgets);
        let has_legacy_instances = self.layout.instances.iter().any(|inst| {
            crate::data_core::legacy_target_package(&inst.package, &inst.widget).is_some()
        });
        let gallery_path = paths::gallery_path();
        let has_legacy_gallery = gallery_path.is_file()
            && has_legacy_gallery_entries(&vitrine_widgets::gallery::Prefs::load(&gallery_path));
        let legacy_pkgs = [
            crate::data_core::LEGACY_CALENDAR_PACKAGE,
            crate::data_core::LEGACY_COUNTDOWN_PACKAGE,
            crate::data_core::LEGACY_SCHEDULE_PACKAGE,
        ];
        let has_legacy_packages = legacy_pkgs
            .iter()
            .any(|id| self.package(id).is_some() || paths::packages_dir().join(id).exists());

        let need_data_migration = !paths::teaching_data_path().exists();
        let need_pkg_migration = teaching_pkg_ready
            && (has_legacy_instances || has_legacy_gallery || has_legacy_packages);
        if !need_data_migration && !need_pkg_migration {
            return false;
        }

        if let Err(e) = crate::security::local_mutate(crate::security::Op::MigrateTeachingSuite) {
            log::warn!("teaching suite migration failed: {e}");
            return false;
        }

        let installed_teaching_ready =
            package::open_dir(&paths::packages_dir().join(crate::data_core::TEACHING_PACKAGE))
                .is_ok_and(|p| package_has_core_teaching_widgets(&p));
        if installed_teaching_ready {
            for legacy_pkg in legacy_pkgs {
                if paths::packages_dir().join(legacy_pkg).exists()
                    && let Err(e) = crate::security::local_mutate(crate::security::Op::Uninstall(
                        legacy_pkg.to_string(),
                    ))
                {
                    log::warn!("retiring legacy package {legacy_pkg}: {e}");
                }
            }
        }
        true
    }

    /// Dev mode: every widget of the dev package gets an instance if it has none.
    fn place_dev_widgets(&mut self) {
        let _transaction = crate::security::transaction();
        if !crate::security::is_unlocked() {
            return;
        }
        let Some(dir) = DEV_DIR.get() else { return };
        let Some(dev) = self.packages.iter().find(|p| p.dir == *dir).cloned() else {
            return;
        };
        let Some(g) = self.primary_geometry() else {
            return;
        };
        let mut changed = false;
        for w in &dev.manifest.widgets {
            if self
                .layout
                .instances
                .iter()
                .any(|i| i.package == dev.manifest.id && i.widget == w.id)
            {
                continue;
            }
            let (cw, ch) = (w.size.default[0] as i32, w.size.default[1] as i32);
            if let Some((x, y)) = self
                .layout
                .find_free_spot("primary", g.cols, g.rows, cw, ch)
            {
                self.layout.instances.push(Instance {
                    id: vitrine_widgets::layout::new_instance_id(),
                    package: dev.manifest.id.clone(),
                    widget: w.id.clone(),
                    monitor: "primary".into(),
                    x,
                    y,
                    w: cw,
                    h: ch,
                    settings: Map::new(),
                });
                changed = true;
            }
        }
        if changed {
            self.save_layout();
        }
    }

    /// Dev mode: restarts the dev package's widgets when its files change.
    fn check_dev(&mut self, last: &mut Option<std::time::SystemTime>) {
        let Some(dir) = DEV_DIR.get() else { return };
        let stamp = tree_stamp(dir);
        if stamp == *last {
            return;
        }
        let first = last.is_none();
        *last = stamp;
        if first {
            return;
        }
        log::info!("dev package changed: reloading");
        let dev_id = package::open_dir(dir).map(|p| p.manifest.id).ok();
        let mut i = 0;
        while i < self.widgets.len() {
            if Some(&self.widgets[i].entry.package) == dev_id.as_ref() {
                let mut live = self.widgets.remove(i);
                Self::destroy_window(&mut live);
            } else {
                i += 1;
            }
        }
        self.reload();
    }

    fn spawn(&mut self, entry: Instance) {
        let Some(pkg) = self.resolve_package(&entry.package, &entry.widget) else {
            log::warn!("widget {} uses missing package {}", entry.id, entry.package);
            return;
        };
        let Some(g) = self.geometry(&entry.monitor) else {
            return;
        };
        let storage: Map<String, Value> = if is_teaching_widget(&entry.package, &entry.widget) {
            Map::new()
        } else {
            std::fs::read_to_string(storage_path(&entry.id))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default()
        };
        let settings = initial_settings(Some(pkg), &entry, &self.empty, &self.calendar_day);
        let size = g.dips(entry.w, entry.h);
        let version = pkg.manifest.version.clone();
        match WidgetInstance::new(
            &self.gpu,
            pkg,
            &entry.widget,
            &entry.id,
            &settings,
            &Value::Object(storage.clone()).to_string(),
            size,
        ) {
            Ok(inst) => {
                let key = self.next_key;
                self.next_key += 1;
                log::info!("started {}/{} ({})", entry.package, entry.widget, entry.id);
                self.widgets.push(Live {
                    entry,
                    key,
                    inst,
                    window: None,
                    screen: RECT::default(),
                    scale: g.scale,
                    force_paint: true,
                    hover: None,
                    pressed: None,
                    storage,
                    version,
                    anim: None,
                    appear: true,
                    last_settings: settings,
                    weather_revision: 0,
                    scene_revision: 0,
                    campus_badge: None,
                    placeholder: None,
                    campus_active: false,
                    timetable: None,
                    dates: None,
                    announcements: None,
                    attendance: None,
                });
            }
            Err(e) => log::error!("widget {}: {e}", entry.id),
        }
    }

    fn destroy_window(live: &mut Live) {
        if let Some((hwnd, mut visual)) = live.window.take() {
            let _ = visual.release();
            drop(visual);
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
        }
    }

    /// Positions every widget window from the layout (creating windows when attached).
    pub(crate) fn relayout(&mut self) {
        let monitors = monitors::monitors();
        if !monitors
            .iter()
            .map(|m| (&m.device, m.rect))
            .eq(self.monitors.iter().map(|m| (&m.device, m.rect)))
        {
            self.paper.reset();
        }
        self.monitors = monitors;
        let grid = self.layout.grid;
        for live in &mut self.widgets {
            if live.anim.is_some() {
                continue; // the animation owns the window until it settles
            }
            let Some(m) = monitors::resolve(&self.monitors, &live.entry.monitor) else {
                continue;
            };
            let g = Geometry::for_monitor(&grid, m);
            let (x, y, w, h) = g.clamp(live.entry.x, live.entry.y, live.entry.w, live.entry.h);
            let screen = g.rect(x, y, w, h);
            let size = g.dips(w, h);
            if live.inst.renderer.size() != size {
                live.inst.set_size(size.0, size.1);
            }
            let moved = screen != live.screen || g.scale != live.scale;
            live.screen = screen;
            live.scale = g.scale;
            let Some(layer) = &self.layer else { continue };
            match &live.window {
                Some((hwnd, _)) if moved => {
                    let _ = window::place(layer, *hwnd, screen);
                    live.force_paint = true;
                }
                Some(_) => {}
                None => match window::create_widget_window(layer, WIDGET_CLASS, self.hinst, screen)
                {
                    Ok(hwnd) => match WindowVisual::new(&self.gpu, hwnd) {
                        Ok(mut v) => {
                            let _ = v.set_opacity(&self.gpu, 0.0);
                            live.window = Some((hwnd, v));
                            live.force_paint = true;
                            live.appear = true;
                        }
                        Err(e) => {
                            log::error!("composition for {}: {e}", live.entry.id);
                            unsafe {
                                let _ = DestroyWindow(hwnd);
                            }
                        }
                    },
                    Err(e) => log::error!("window for {}: {e}", live.entry.id),
                },
            }
        }
        self.update_routing();
    }

    pub(crate) fn update_routing(&self) {
        let unlocked = crate::security::ui_epoch().ok().flatten().is_some();
        if let Ok(mut r) = self.routing.write() {
            r.desktop_view = self.layer.map_or(0, |layer| layer.def_view.0 as isize);
            r.targets = self
                .widgets
                .iter()
                .filter(|l| {
                    l.inst.widget.interactive
                        && l.window.is_some()
                        && l.inst.failed.is_none()
                        && (unlocked || crate::shortcuts::is_card(&l.entry))
                })
                .map(|l| Target {
                    key: l.key,
                    window: l.window.as_ref().map_or(0, |(h, _)| h.0 as isize),
                    rect: l.screen,
                })
                .collect();
            r.suspended =
                self.edit.is_some() || self.locked || self.display_off || r.targets.is_empty();
        }
    }

    fn update_plan(&self) {
        let mut plan: HashMap<Metric, u32> = HashMap::new();
        for live in &self.widgets {
            if let Some((metrics, interval)) = &live.inst.subscription {
                for m in metrics.iter().filter_map(|m| m.parse::<Metric>().ok()) {
                    let e = plan.entry(m).or_insert(*interval);
                    *e = (*e).min(*interval);
                }
            }
        }
        self.collector.set_plan(plan.into_iter().collect());
    }

    // ── desktop attachment ────────────────────────────────────────────

    fn attach(&mut self) {
        match shell::locate(Duration::from_secs(3)) {
            Ok(layer) => {
                log::info!("attached to desktop ({:?})", layer.kind);
                self.layer = Some(layer);
                self.relayout();
            }
            Err(e) => {
                log::error!("desktop not found: {e}; retrying");
                unsafe {
                    SetTimer(Some(self.host), TIMER_REATTACH, 3000, None);
                }
            }
        }
    }

    fn detach(&mut self) {
        self.drop_tile = None;
        self.paper.reset();
        self.end_registration();
        for live in &mut self.widgets {
            Self::destroy_window(live);
            live.hover = None;
            live.pressed = None;
        }
        self.layer = None;
        self.update_routing();
    }

    // ── loop ──────────────────────────────────────────────────────────

    /// Handles queued work, runs scripts and paints. Returns how long the loop may sleep.
    fn tick(&mut self) -> u32 {
        mark(Stage::Authority);
        if crate::campus::installing() {
            // Close session-bound windows and use the normal host shutdown path.
            crate::security::lock();
            self.quit = true;
            return 0;
        }
        let sampled = crate::security::ui_epoch();
        let epoch = sampled.ok().flatten();
        if self.roll_call.as_ref().is_some_and(|r| {
            Some(r.epoch) != epoch || self.edit.is_some() || self.locked || !r.valid_context()
        }) {
            self.end_registration();
        }
        if sampled.is_ok() && epoch != self.admin_epoch {
            if let Ok(campus) = crate::campus::service() {
                campus.invalidate_management(epoch);
            }
            self.cancel_admin_edit();
            self.admin_epoch = epoch;
            if epoch.is_some() {
                self.install_bundled();
                self.reload();
                if self.migrate_teaching_suite_if_needed() {
                    self.reload();
                }
                if std::mem::take(&mut self.guide_on_unlock)
                    && !crate::campus::banner::isolated_windows()
                {
                    crate::open_panel_page("campus");
                }
            }
        }
        if matches!(sampled, Ok(None)) {
            self.cancel_admin_edit();
        }
        self.update_routing();
        mark(Stage::Input);
        for _ in 0..64 {
            let Some(msg) = INBOX.with_borrow_mut(|q| q.pop_front()) else {
                break;
            };
            EDITING.store(self.edit.is_some(), std::sync::atomic::Ordering::Relaxed);
            self.handle(msg);
            if self.quit {
                return 0;
            }
        }
        let mut plan_changed = false;
        EDITING.store(self.edit.is_some(), std::sync::atomic::Ordering::Relaxed);
        // Yield to Win32 input even during bursts of widget completions.
        let mut remaining = 64;
        while remaining > 0 {
            let Ok(ev) = self.rx.try_recv() else {
                break;
            };
            remaining -= 1;
            match ev {
                Event::FileTransfer(job) => job.submit(self),
                Event::Fetch { instance, payload } => {
                    if let Some(l) = self.widgets.iter_mut().find(|l| l.entry.id == instance) {
                        l.inst.deliver("fetch", &payload);
                    }
                }
                Event::SheetPreview { key, w, h, bgra } => {
                    if let Some(edit) = &mut self.edit {
                        edit.add_preview(key.clone(), w, h, bgra.clone());
                    }
                    self.sheet_previews.insert(key, (w, h, bgra));
                }
                Event::Prompt {
                    instance,
                    payload,
                    epoch,
                } => {
                    if crate::security::ui_epoch().ok().flatten() != Some(epoch) {
                        continue;
                    }
                    if let Some(l) = self.widgets.iter_mut().find(|l| l.entry.id == instance) {
                        l.inst.deliver("prompt", &payload);
                        l.force_paint = true;
                    }
                }
                Event::System(snapshot) => {
                    let Value::Object(all) = snapshot else {
                        continue;
                    };
                    for l in &mut self.widgets {
                        let Some((metrics, _)) = &l.inst.subscription else {
                            continue;
                        };
                        let part: Map<String, Value> = all
                            .iter()
                            .filter(|(k, _)| metrics.contains(k))
                            .map(|(k, v)| (k.clone(), v.clone()))
                            .collect();
                        if !part.is_empty() {
                            l.inst.deliver("system", &Value::Object(part).to_string());
                        }
                    }
                }
            }
        }

        let campus = crate::campus::service().ok();
        mark(Stage::Campus);
        let thumbnail_request = thumbnails::take();
        let presentation = campus.map(|c| c.presentation()).unwrap_or_default();
        if self.roll_call.as_ref().is_some_and(|e| {
            e.kind == crate::roll_call::EntryKind::DutySkip && !crate::campus::card_available()
        }) {
            self.end_registration();
        }
        if self
            .roll_call
            .as_mut()
            .is_some_and(crate::roll_call::Entry::poll)
        {
            self.draw_registration();
        }
        let mut projection_rendered = true;
        let mut timetable_instances = 0;
        let mut calendar_instances = 0;
        let mut countdown_instances = 0;
        let mut announcement_instances = 0;
        let mut attendance_instances = 0;
        let paused = self.paused();
        let weather_card = self.widgets.iter().any(|live| {
            live.entry.package == crate::data_core::TEACHING_PACKAGE
                && live.entry.widget == "weather"
        });
        let cfg = &self.config.wallpaper;
        let city = if cfg.weather && cfg.valid() {
            cfg.city.trim()
        } else {
            ""
        };
        mark(Stage::Wallpaper);
        let coords = self.weather.poll(city, paused, weather_card);
        let (paper_changed, mut timeout) = self.paper.tick(
            &self.config.wallpaper,
            &self.gpu,
            &self.dc,
            self.hinst,
            self.layer.as_ref(),
            &self.monitors,
            paused,
            coords,
        );
        timeout = timeout.min(self.weather.timeout());
        if !paused {
            timeout = timeout.min(self.scenes.poll(self.widgets.iter().map(|w| &w.entry)));
        }
        if paper_changed {
            self.refresh_wallpapers(true);
        }
        mark(Stage::Paint);
        let host_id = self.host.0 as isize;
        let now_i = Instant::now();
        self.dying.retain_mut(|(live, deadline)| {
            let done = now_i >= *deadline;
            if done {
                Self::destroy_window(live);
            }
            !done
        });
        if !self.dying.is_empty() {
            timeout = timeout.min(30);
        }
        if self.edit_closing.as_ref().is_some_and(|(_, d)| now_i >= *d) {
            self.edit_closing = None;
        }
        if self.edit_closing.is_some() {
            timeout = timeout.min(30);
        }
        let mut settled = false;
        let mut painted = false;
        let mut device_lost = false;
        for live in &mut self.widgets {
            let Some(a) = &live.anim else { continue };
            let t = (a.start.elapsed().as_secs_f32() / a.secs).min(1.0);
            let r = lerp_rect(a.from, a.to, ease_out(t));
            if t >= 1.0 {
                live.anim = None;
                settled = true;
            } else {
                timeout = timeout.min(8);
            }
            apply_rect(self.layer.as_ref(), live, r);
        }
        if settled {
            self.update_routing();
        }
        for i in 0..self.widgets.len() {
            let live = &mut self.widgets[i];
            let duty = crate::data_core::is_duty(&live.entry.package, &live.entry.widget);
            let schedule = crate::schedule_manager::matches(&live.entry);
            let calendar =
                crate::data_core::is_school_calendar(&live.entry.package, &live.entry.widget);
            let countdown = crate::data_core::is_countdown(&live.entry.package, &live.entry.widget);
            let dates = if calendar {
                presentation.calendar.as_ref()
            } else if countdown {
                presentation.countdowns.as_ref()
            } else {
                None
            };
            // A Phase 11 server only supplies teaching weeks via timetable.
            let timetable = presentation
                .timetable
                .as_ref()
                .filter(|_| schedule || (calendar && dates.is_none()));
            let attendance = presentation.attendance.as_ref().filter(|_| {
                crate::data_core::is_attendance(&live.entry.package, &live.entry.widget)
            });
            let attendance_supported = attendance.is_none()
                || vitrine_widgets::manifest::compare_versions(&live.version, "0.6.1")
                    != std::cmp::Ordering::Less;
            projection_rendered &= attendance_supported;
            let announcements = presentation
                .announcements
                .as_ref()
                .filter(|_| {
                    crate::data_core::is_announcement(&live.entry.package, &live.entry.widget)
                })
                .cloned();
            let mut placeholder = waiting_message(&live.entry, &presentation, attendance_supported);
            let weather = live.entry.package == crate::data_core::TEACHING_PACKAGE
                && live.entry.widget == "weather";
            let scene = crate::miniature::is_scene(&live.entry);
            if (scene && live.scene_revision != self.scenes.revision)
                || (weather && live.weather_revision != self.weather.revision)
                || live.timetable.as_ref() != timetable
                || live.dates.as_ref() != dates
                || live.announcements != announcements
                || live.attendance.as_ref() != attendance
            {
                let pkg =
                    resolve_package_in(&self.packages, &live.entry.package, &live.entry.widget);
                let (settings, badge) = if weather || scene {
                    let mut settings = crate::data_core::widget_settings(
                        pkg,
                        &live.entry,
                        &self.empty,
                        &self.calendar_day,
                    );
                    if scene {
                        settings.insert("_scene".into(), self.scenes.payload(&live.entry));
                    } else {
                        settings.insert("_weather".into(), self.weather.payload.clone());
                    }
                    (Value::Object(settings).to_string(), None)
                } else if let Some(view) = attendance {
                    let mut settings = crate::data_core::widget_settings(
                        pkg,
                        &live.entry,
                        &self.empty,
                        &self.calendar_day,
                    );
                    let mut payload = view.payload();
                    if !attendance_supported {
                        payload = serde_json::json!({"configured":false});
                    }
                    settings.insert("_teaching".into(), payload);
                    (
                        Value::Object(settings).to_string(),
                        (!attendance_supported).then(|| "解锁以升级考勤".into()),
                    )
                } else if let Some(view) = &announcements {
                    view.settings(pkg, &live.entry)
                } else if let Some(view) = dates {
                    view.settings(pkg, &live.entry)
                } else {
                    let projection = timetable
                        .map(|view| view.projection(&self.empty, &live.entry.id, schedule));
                    let values = if let Some(teaching) = projection {
                        crate::data_core::effective_widget_settings(
                            pkg,
                            &live.entry,
                            &teaching,
                            &self.calendar_day,
                        )
                    } else {
                        initial_settings(pkg, &live.entry, &self.empty, &self.calendar_day)
                    };
                    (
                        values,
                        timetable.filter(|_| schedule).and_then(|view| view.badge()),
                    )
                };
                let updated = settings == live.last_settings
                    || if let Some(input) = self.roll_call.as_ref().filter(|e| e.key == live.key) {
                        live.inst.apply_settings(&input.settings(&settings))
                    } else {
                        live.inst.apply_settings(&settings)
                    };
                if updated {
                    live.last_settings = settings;
                    live.attendance = attendance.cloned();
                    live.weather_revision = self.weather.revision;
                    live.scene_revision = self.scenes.revision;
                    live.timetable = timetable.cloned();
                    live.dates = dates.cloned();
                    live.announcements = announcements;
                    live.campus_badge = badge;
                    live.force_paint = true;
                } else {
                    projection_rendered = false;
                    placeholder = Some("更新失败，请重试");
                }
            }
            if live.dates.is_some() && live.inst.failed.is_none() {
                calendar_instances += usize::from(calendar);
                countdown_instances += usize::from(countdown);
            }
            if live.attendance.is_some() && live.inst.failed.is_none() && attendance_supported {
                attendance_instances += 1;
            }
            if live.announcements.is_some() && live.inst.failed.is_none() {
                announcement_instances += 1;
            }
            if (live.timetable.is_some()
                || live.dates.is_some()
                || live.announcements.is_some()
                || live.attendance.is_some())
                && presentation.candidate.is_some()
            {
                projection_rendered &= live.inst.failed.is_none();
            }
            if schedule && live.timetable.is_some() && live.inst.failed.is_none() {
                timetable_instances += 1;
            }
            if duty && (presentation.replace || live.campus_active) {
                live.campus_active = presentation.replace;
                let pkg =
                    resolve_package_in(&self.packages, &live.entry.package, &live.entry.widget);
                let base = crate::data_core::effective_widget_settings(
                    pkg,
                    &live.entry,
                    &self.empty,
                    &self.calendar_day,
                );
                let registering = self.roll_call.as_ref().is_some_and(|e| e.key == live.key);
                let mut badge = None;
                let settings = if presentation.replace {
                    let mut v: Value =
                        serde_json::from_str(&base).unwrap_or_else(|_| serde_json::json!({}));
                    v["_teaching"] = presentation.payload.clone();
                    if !registering {
                        badge = presentation.badge.clone();
                    }
                    v.to_string()
                } else {
                    base
                };
                if settings != live.last_settings {
                    let applied = if let Some(entry) =
                        self.roll_call.as_ref().filter(|e| e.key == live.key)
                    {
                        live.inst.apply_settings(&entry.settings(&settings))
                    } else {
                        live.inst.apply_settings(&settings)
                    };
                    projection_rendered &= applied;
                    if applied {
                        live.last_settings = settings;
                    } else {
                        placeholder = Some("更新失败，请重试");
                    }
                    live.force_paint = true;
                }
                if live.campus_badge != badge || presentation.candidate.is_some() {
                    live.campus_badge = badge;
                    live.force_paint = true;
                    projection_rendered &= live.inst.failed.is_none();
                }
            }
            if live.placeholder != placeholder {
                live.placeholder = placeholder;
                live.force_paint = true;
            }
            if !paused {
                live.inst.fire_timers();
            }
            for effect in live.inst.pump() {
                match effect {
                    Effect::Subscribe { .. } => plan_changed = true,
                    Effect::Fetch {
                        id,
                        url,
                        method,
                        headers,
                        body,
                    } => {
                        let tx = self.tx.clone();
                        let instance = live.entry.id.clone();
                        std::thread::spawn(move || {
                            let payload =
                                crate::net::perform(id, &method, &url, &headers, body.as_deref())
                                    .to_string();
                            if tx.send(Event::Fetch { instance, payload }).is_ok() {
                                wake(host_id);
                            }
                        });
                    }
                    Effect::StorageSet { key, value } => {
                        // A Studio term must never overwrite a local schedule anchor.
                        if is_teaching_widget(&live.entry.package, &live.entry.widget) {
                            continue;
                        }
                        match value {
                            Some(v) => live.storage.insert(key, Value::String(v)),
                            None => live.storage.remove(&key),
                        };
                        let path = storage_path(&live.entry.id);
                        let _ = std::fs::create_dir_all(path.parent().unwrap());
                        if let Err(e) =
                            std::fs::write(&path, Value::Object(live.storage.clone()).to_string())
                        {
                            log::warn!("storage for {}: {e}", live.entry.id);
                        }
                    }
                    Effect::OpenUrl(url) => {
                        if !matches!(crate::security::ui_epoch(), Ok(Some(_))) {
                            continue;
                        }
                        if url.starts_with("https://") || url.starts_with("http://") {
                            shellapi::open(&url);
                        }
                    }
                    Effect::Prompt { id, options } => {
                        let Some(epoch) = crate::security::ui_epoch().ok().flatten() else {
                            continue;
                        };
                        let tx = self.tx.clone();
                        let instance = live.entry.id.clone();
                        let at = (live.screen.left, live.screen.bottom + 8);
                        std::thread::spawn(move || {
                            let value = crate::prompt::ask(&options, at);
                            let payload =
                                serde_json::json!({ "id": id, "value": value }).to_string();
                            if tx
                                .send(Event::Prompt {
                                    instance,
                                    payload,
                                    epoch,
                                })
                                .is_ok()
                            {
                                wake(host_id);
                            }
                        });
                    }
                }
            }
            if paused && !live.force_paint {
                continue;
            }
            let now = live.inst.now();
            if let Some((_, visual)) = &mut live.window
                && (live.force_paint
                    || (placeholder.is_none() && live.inst.renderer.needs_paint(now)))
            {
                let (pw, ph) = rect_size(&live.screen);
                let scale = live.scale;
                let gpu = &self.gpu;
                // Glass: prepare the blurred wallpaper of the monitor under the widget.
                let filters = if placeholder.is_none() {
                    live.inst.renderer.prepare(now).to_vec()
                } else {
                    vec![]
                };
                let glass = if filters.is_empty() {
                    None
                } else {
                    if self.backdrops.store.is_stale() {
                        self.backdrops
                            .store
                            .set_sources(self.paper.sources(&self.monitors));
                    }
                    crate::glass::monitor_at(&self.monitors, &live.screen).map(|m| {
                        self.backdrops
                            .ensure(&self.dc, &gpu.wic, &m.device, &filters);
                        let offset = (
                            (live.screen.left - m.rect.left) as f32,
                            (live.screen.top - m.rect.top) as f32,
                        );
                        (m.device.clone(), offset)
                    })
                };
                let backdrops = &self.backdrops;
                let renderer = &mut live.inst.renderer;
                let badge = live.campus_badge.as_deref();
                let result = visual.draw(gpu, &self.dc, pw, ph, |dc, origin| {
                    if let Some(text) = placeholder {
                        return crate::campus::badge::draw(
                            gpu,
                            dc,
                            origin,
                            (pw, ph),
                            scale,
                            text,
                            true,
                        );
                    }
                    let view = glass.as_ref().map(|(monitor, (ox, oy))| {
                        backdrops.view(monitor, Transform2D::translate(-ox, -oy).then(origin))
                    });
                    renderer.paint(
                        gpu,
                        dc,
                        Transform2D::scale(scale, scale).then(origin),
                        now,
                        view.as_ref(),
                    )?;
                    if let Some(text) = badge {
                        crate::campus::badge::draw(gpu, dc, origin, (pw, ph), scale, text, false)?;
                    }
                    Ok(())
                });
                projection_rendered &= !(duty
                    || live.timetable.is_some()
                    || live.dates.is_some()
                    || live.announcements.is_some()
                    || live.attendance.is_some())
                    || result.is_ok();
                painted = true;
                if let Err(e) = result {
                    log::error!("paint {}: {e}", live.entry.id);
                    device_lost |= is_device_lost(&e);
                } else if live.appear {
                    live.appear = false;
                    let _ = visual.animate_opacity(gpu, 0.0, 1.0, 0.28);
                    let center = (pw as f32 / 2.0, ph as f32 / 2.0);
                    let _ = visual.animate_scale(gpu, center, 0.94, 1.0, 0.34);
                }
                live.force_paint = false;
                if live.inst.renderer.needs_paint(now + 16.0) {
                    timeout = timeout.min(16);
                }
            }
            if !paused && let Some(ms) = live.inst.script.next_timer_in() {
                timeout = timeout.min(ms.min(u32::MAX as u64) as u32);
            }
        }
        if let Some(campus) = campus {
            mark(Stage::Receipt);
            campus.applied_instances(
                timetable_instances,
                calendar_instances,
                countdown_instances,
                announcement_instances,
                attendance_instances,
            );
            if let Some(display) = presentation.candidate.as_ref() {
                campus.render_result(display, projection_rendered);
            }
            self.banner.tick(
                campus,
                &self.gpu,
                &self.dc,
                self.hinst,
                self.monitors
                    .first()
                    .filter(|_| !self.locked && !self.display_off),
            );
        }
        if let Some(request) = thumbnail_request
            && !device_lost
            && !self.locked
            && self.edit.is_none()
        {
            request.paint(self);
        }
        if plan_changed {
            self.update_plan();
        }
        if device_lost {
            self.recover_device();
            return 0;
        }
        if painted || self.widgets.len() != self.swept_count {
            self.sweep_backdrops();
        }
        if self.edit.is_some() {
            let items = self.edit_items();
            if let Some(edit) = &mut self.edit {
                timeout = timeout.min(edit.paint(&self.gpu, &self.dc, &items));
            }
            self.queue_sheet_previews();
        }
        shortcut_drop::poll(self, &mut timeout);
        if remaining == 0 { 0 } else { timeout }
    }

    /// Hands the sizes the edit sheet shows to the preview renderer, newest
    /// first (the selection just changed to them); results come back as
    /// `Event::SheetPreview` and stay cached for the next sessions.
    fn queue_sheet_previews(&mut self) {
        let Some(edit) = &mut self.edit else {
            return;
        };
        let jobs = edit.preview_jobs();
        if jobs.is_empty() {
            return;
        }
        let jobs: Vec<(String, InstalledPackage, String, (i32, i32))> = jobs
            .into_iter()
            .filter(|j| !is_teaching_widget(&j.package, &j.widget))
            .filter_map(|j| {
                let pkg = self.packages.iter().find(|p| p.manifest.id == j.package)?;
                Some((j.key, pkg.clone(), j.widget, j.size))
            })
            .collect();
        let queue = self.sheet_queue.clone();
        {
            let (lock, cv) = &*queue;
            let mut q = lock.lock().unwrap_or_else(|e| e.into_inner());
            for job in jobs.into_iter().rev() {
                q.push_front(job);
            }
            cv.notify_one();
        }
        if self.sheet_worker {
            return;
        }
        self.sheet_worker = true;
        let tx = self.tx.clone();
        let host_id = self.host.0 as isize;
        let _ = std::thread::Builder::new()
            .name("vitrine-sheet-previews".into())
            .stack_size(8 << 20)
            .spawn(move || {
                unsafe {
                    let _ = windows::Win32::System::Com::CoInitializeEx(
                        None,
                        windows::Win32::System::Com::COINIT_APARTMENTTHREADED,
                    );
                }
                let (lock, cv) = &*queue;
                loop {
                    let job = {
                        let mut q = lock.lock().unwrap_or_else(|e| e.into_inner());
                        loop {
                            if let Some(j) = q.pop_front() {
                                break j;
                            }
                            q = cv.wait(q).unwrap_or_else(|e| e.into_inner());
                        }
                    };
                    let (key, pkg, widget, (cw, ch)) = job;
                    let size = crate::headless::cells_to_dips(cw.max(1) as u32, ch.max(1) as u32);
                    let overrides = crate::headless::preview_settings(&pkg, &widget);
                    let result = crate::headless::render_rgba(
                        &pkg,
                        &widget,
                        size,
                        1.25,
                        overrides.as_deref(),
                        500,
                        true,
                        &crate::glass::Backdrop::Solid(0x1F1F1F),
                    );
                    let (w, h, rgba) = match result {
                        Ok(r) => r,
                        Err(e) => {
                            log::warn!("sheet preview {key}: {e}");
                            continue;
                        }
                    };
                    let mut bgra = Vec::with_capacity(rgba.len());
                    for px in rgba.as_chunks::<4>().0 {
                        let a = px[3] as u32;
                        let m = |c: u8| ((c as u32 * a + 127) / 255) as u8;
                        bgra.extend_from_slice(&[m(px[2]), m(px[1]), m(px[0]), px[3]]);
                    }
                    let ev = Event::SheetPreview {
                        key,
                        w,
                        h,
                        bgra: Arc::new(bgra),
                    };
                    if tx.send(ev).is_ok() {
                        wake(host_id);
                    }
                }
            });
    }

    fn handle(&mut self, msg: HostMsg) {
        match msg {
            HostMsg::Pointer(ev) => self.pointer(ev),
            HostMsg::AttendanceKey(k) => self.registration_key(k),
            HostMsg::Tray(event, pt) => {
                if tray_opens_menu(event) {
                    self.tray_menu(pt);
                }
            }
            HostMsg::Timer(TIMER_REATTACH) => {
                unsafe {
                    let _ = KillTimer(Some(self.host), TIMER_REATTACH);
                }
                self.attach();
                if let Some(t) = &mut self.tray {
                    t.show();
                }
            }
            HostMsg::Timer(TIMER_RELAYOUT) => {
                unsafe {
                    let _ = KillTimer(Some(self.host), TIMER_RELAYOUT);
                }
                self.relayout();
                // Monitor sizes, positions or DPI may have changed.
                self.refresh_wallpapers(true);
            }
            HostMsg::Timer(TIMER_WALLPAPER) => {
                if !self.paused() {
                    self.refresh_wallpapers(false);
                }
            }
            HostMsg::Timer(TIMER_POWER) => {
                self.check_power();
                if self.calendar_day != crate::schedule_manager::today() {
                    self.calendar_day = crate::schedule_manager::today();
                }
            }
            HostMsg::Timer(TIMER_DEV) => {
                if !crate::security::is_unlocked() {
                    return;
                }
                let mut last = self.dev_stamp;
                self.check_dev(&mut last);
                self.dev_stamp = last;
            }
            HostMsg::Timer(_) => {}
            HostMsg::TaskbarCreated => {
                log::info!("Explorer restarted: re-attaching");
                // The new taskbar has no notification icons yet.
                if let Some(tray) = &mut self.tray {
                    tray.show();
                }
                self.detach();
                unsafe {
                    SetTimer(Some(self.host), TIMER_REATTACH, 1500, None);
                }
            }
            HostMsg::DisplayChanged => unsafe {
                // Coalesce bursts of display/DPI/work-area notifications.
                SetTimer(Some(self.host), TIMER_RELAYOUT, 300, None);
            },
            HostMsg::Reload => self.reload(),
            HostMsg::Activate => {
                log::info!("desktop activation received");
                if !self.locked {
                    crate::open_panel(None);
                }
            }
            HostMsg::CommandRequest(cmd, epoch) => {
                if matches!(cmd, 90..=92)
                    || (epoch.is_some() && epoch == crate::security::ui_epoch().ok().flatten())
                {
                    self.command(cmd, None);
                }
            }
            HostMsg::SessionLocked(_) | HostMsg::Disconnected(_) => {
                // A console/RDP reconnect is not a Windows unlock. Neither
                // event ever restores a Classroom Lock management session.
                crate::security::lock();
                match msg {
                    HostMsg::SessionLocked(l) => {
                        self.session_locked = l;
                        if !l {
                            self.disconnected = false;
                        }
                    }
                    HostMsg::Disconnected(d) => self.disconnected = d,
                    _ => unreachable!(),
                }
                self.locked = self.session_locked || self.disconnected;
                self.apply_pause();
                if !self.locked && self.calendar_day != crate::schedule_manager::today() {
                    self.calendar_day = crate::schedule_manager::today();
                }
            }
            HostMsg::DisplayOn(on) => {
                self.display_off = !on;
                self.apply_pause();
                if on && self.calendar_day != crate::schedule_manager::today() {
                    self.calendar_day = crate::schedule_manager::today();
                }
            }
            HostMsg::Edit(input) => self.edit_input(input),
            HostMsg::WallpaperChanged => self.refresh_wallpapers(true),
            HostMsg::AppearanceChanged => {
                shellapi::set_menu_theme(vitrine_script::appearance::is_dark());
                let json = vitrine_script::appearance::appearance_json();
                for l in &mut self.widgets {
                    l.inst.deliver("appearance", &json);
                    l.force_paint |= l.placeholder.is_some();
                }
            }
        }
    }

    // ── frosted glass ─────────────────────────────────────────────────

    /// Re-reads the wallpapers; widgets showing glass repaint if they changed.
    /// Without glass in use this only marks the sources stale (read on demand).
    /// `always` rebuilds even when the sources look unchanged (Explorer may
    /// rewrite the image in place within the same second).
    fn refresh_wallpapers(&mut self, always: bool) {
        if self.backdrops.store.is_empty() {
            self.backdrops.store.invalidate();
            return;
        }
        let mut changed = self
            .backdrops
            .store
            .set_sources(self.paper.sources(&self.monitors));
        if always && !changed {
            self.backdrops.store.clear();
            changed = true;
        }
        if changed {
            log::debug!("wallpaper changed: repainting glass");
            for live in &mut self.widgets {
                if live.inst.renderer.uses_backdrop() {
                    live.force_paint = true;
                }
            }
        }
    }

    /// Frees the blurred wallpapers no widget uses any more, and runs the
    /// slideshow check only while some are in use.
    fn sweep_backdrops(&mut self) {
        self.swept_count = self.widgets.len();
        let monitors = &self.monitors;
        let used: Vec<(&str, &vitrine_render::style::BackdropFilter)> = self
            .widgets
            .iter()
            .filter(|l| l.window.is_some())
            .flat_map(|l| {
                let m = crate::glass::monitor_at(monitors, &l.screen);
                l.inst
                    .renderer
                    .backdrop_filters()
                    .iter()
                    .filter_map(move |f| m.map(|m| (m.device.as_str(), f)))
            })
            .collect();
        self.backdrops.store.retain_used(used);
        let want = !self.backdrops.store.is_empty();
        if want != self.wallpaper_timer {
            self.wallpaper_timer = want;
            unsafe {
                if want {
                    SetTimer(Some(self.host), TIMER_WALLPAPER, WALLPAPER_POLL_MS, None);
                } else {
                    let _ = KillTimer(Some(self.host), TIMER_WALLPAPER);
                }
            }
            log::debug!(
                "glass: {} bitmaps, {} KB",
                self.backdrops.store.len(),
                self.backdrops.bytes() / 1024
            );
        }
    }

    /// The GPU was reset or removed: rebuild the devices and every surface.
    fn recover_device(&mut self) {
        log::warn!("graphics device lost: recreating");
        let (gpu, dc) = match Gpu::new(true).and_then(|g| g.new_context().map(|dc| (g, dc))) {
            Ok(v) => v,
            Err(e) => {
                log::error!("graphics: {e}; retrying");
                unsafe {
                    SetTimer(Some(self.host), TIMER_RELAYOUT, 1000, None);
                }
                return;
            }
        };
        if let Some(edit) = self.edit.take() {
            self.gallery_tab = edit.tab();
        }
        self.edit_closing = None;
        if let Some(peek) = self.peek.take() {
            peek.restore();
        }
        for live in &mut self.widgets {
            Self::destroy_window(live);
        }
        for (live, _) in &mut self.dying {
            Self::destroy_window(live);
        }
        self.dying.clear();
        self.backdrops.store.clear();
        self.banner = Default::default();
        self.paper.reset();
        self.gpu = gpu;
        self.dc = dc;
        self.relayout();
    }

    fn apply_pause(&self) {
        let paused = self.paused();
        self.collector.set_paused(paused);
        log::debug!("paused: {paused}");
    }

    fn check_power(&mut self) {
        let state =
            unsafe { SHQueryUserNotificationState() }.unwrap_or(QUERY_USER_NOTIFICATION_STATE(5));
        let foreground = unsafe { GetForegroundWindow() };
        let fullscreen = is_fullscreen_state(state.0)
            && !desktop_class(&vitrine_desktop::util::class_name(foreground));
        if fullscreen != self.fullscreen {
            self.fullscreen = fullscreen;
            self.apply_pause();
        }
        self.collector.set_interval_multiplier(interval_multiplier(
            vitrine_system::power::battery_saver(),
            self.config.pause_on_battery_saver,
            vitrine_system::power::on_battery,
        ));
    }

    // ── input ─────────────────────────────────────────────────────────

    fn attendance_card(&self, late: bool) -> Option<u32> {
        let mode = if late { "late" } else { "leave" };
        self.widgets
            .iter()
            .filter(|l| {
                l.window.is_some()
                    && l.inst.failed.is_none()
                    && l.placeholder.is_none()
                    && crate::data_core::is_attendance(&l.entry.package, &l.entry.widget)
                    && !is_attendance_rank_mode(&l.entry)
            })
            .max_by_key(|l| {
                l.entry.settings.get("registerMode").and_then(Value::as_str) == Some(mode)
            })
            .map(|l| l.key)
    }

    fn duty_card(&self) -> Option<u32> {
        self.widgets
            .iter()
            .find(|l| {
                l.window.is_some()
                    && l.inst.failed.is_none()
                    && l.placeholder.is_none()
                    && crate::data_core::is_duty(&l.entry.package, &l.entry.widget)
                    && is_duty_today_mode(&l.entry)
            })
            .map(|l| l.key)
    }

    fn start_registration(&mut self, key: u32, epoch: u64, kind: crate::roll_call::EntryKind) {
        if self.edit.is_some() || crate::security::ui_epoch().ok().flatten() != Some(epoch) {
            return;
        }
        if !self
            .widgets
            .iter()
            .any(|l| l.key == key && l.placeholder.is_none())
        {
            crate::open_panel_page("campus");
            return;
        }
        let day = if kind == crate::roll_call::EntryKind::DutySkip {
            if !crate::campus::card_available() {
                crate::open_panel_page("campus");
                return;
            }
            crate::campus::card_date()
        } else {
            crate::schedule_manager::today()
        };
        let mut entry = crate::roll_call::Entry::new(key, epoch, day, kind);
        if kind != crate::roll_call::EntryKind::DutySkip {
            match crate::campus::attendance::input() {
                Ok(Some((target, period))) => entry.set_target(target, period),
                Ok(None) | Err(_) => {
                    crate::open_panel_page("campus");
                    return;
                }
            }
        }
        if let Some(previous) = self.roll_call.replace(entry)
            && let Some(card) = self.widgets.iter_mut().find(|l| l.key == previous.key)
        {
            card.inst.set_settings(&card.last_settings);
            card.force_paint = true;
        }
        // Only the existing zero-size tool window receives focused WM_CHAR.
        // The on-card number pad remains usable if Windows denies focus.
        unsafe {
            let _ = ShowWindow(self.host, SW_SHOW);
            let _ = SetForegroundWindow(self.host);
            let _ = windows::Win32::UI::Input::KeyboardAndMouse::SetFocus(Some(self.host));
        }
        self.draw_registration();
    }

    fn end_registration(&mut self) {
        if let Some(a) = self.roll_call.take() {
            if let Some(l) = self.widgets.iter_mut().find(|l| l.key == a.key) {
                l.inst.set_settings(&l.last_settings);
                l.force_paint = true;
            }
            unsafe {
                let _ = ShowWindow(self.host, SW_HIDE);
            }
        }
    }

    fn draw_registration(&mut self) {
        if let Some(a) = self.roll_call.as_ref()
            && let Some(l) = self.widgets.iter_mut().find(|l| l.key == a.key)
        {
            l.inst.set_settings(&a.settings(&l.last_settings));
            l.force_paint = true;
        }
    }

    fn registration_key(&mut self, k: crate::roll_call::Key) {
        let Some(a) = self.roll_call.as_mut() else {
            return;
        };
        if k == crate::roll_call::Key::Close
            || !a.valid_context()
            || Some(a.epoch) != crate::security::ui_epoch().ok().flatten()
            || self.edit.is_some()
            || !crate::security::ui_activity()
        {
            self.end_registration();
            return;
        }
        a.press(k);
        self.draw_registration();
    }

    fn pointer(&mut self, ev: PointerEvent) {
        if self.edit.is_some() || self.locked || self.display_off {
            return;
        }
        let Some(i) = self.widgets.iter().position(|l| l.key == ev.key) else {
            return;
        };
        // Classroom Lock blocks every management action. Only the official
        // launcher can handle a left click on a previously configured slot.
        let shortcut = crate::shortcuts::is_card(&self.widgets[i].entry);
        if shortcut && !matches!(ev.kind, PointerKind::RightDown | PointerKind::RightUp) {
            if self.paused() || !crate::security::shortcuts_configured_now() {
                self.widgets[i].pressed = None;
                return;
            }
        } else if !matches!(crate::security::ui_epoch(), Ok(Some(_))) {
            self.widgets[i].pressed = None;
            return;
        }
        if (!shortcut || matches!(ev.kind, PointerKind::RightDown | PointerKind::RightUp))
            && matches!(
                ev.kind,
                PointerKind::Down
                    | PointerKind::Up
                    | PointerKind::Wheel
                    | PointerKind::RightDown
                    | PointerKind::RightUp
            )
            && !crate::security::ui_activity()
        {
            return;
        }
        if shortcut && ev.kind == PointerKind::Move {
            shortcut_drop::arm(self, i, ev.pt);
        }
        if ev.kind == PointerKind::RightUp {
            self.end_registration();
            self.widget_menu(i, ev.pt);
            return;
        }
        let live = &self.widgets[i];
        if crate::data_core::is_attendance(&live.entry.package, &live.entry.widget) {
            if ev.kind == PointerKind::Up && !is_attendance_rank_mode(&live.entry) {
                let r = live.screen;
                let x = (ev.pt.x - r.left) as f32 / (r.right - r.left).max(1) as f32;
                let y = (ev.pt.y - r.top) as f32 / (r.bottom - r.top).max(1) as f32;
                let Some(k) = crate::roll_call::attendance_hit(
                    x,
                    y,
                    live.inst.renderer.size().0 < 210.,
                    live.attendance.is_some()
                        && self.roll_call.as_ref().is_some_and(|e| e.key == live.key),
                ) else {
                    return;
                };
                if self.roll_call.as_ref().is_some_and(|a| a.key == live.key) {
                    self.registration_key(k);
                } else if let Some(epoch) = crate::security::ui_epoch().ok().flatten() {
                    let mode = live
                        .entry
                        .settings
                        .get("registerMode")
                        .and_then(Value::as_str);
                    let kind = if mode == Some("late") || (mode != Some("leave") && x >= 0.5) {
                        crate::roll_call::EntryKind::AttendanceLate
                    } else {
                        crate::roll_call::EntryKind::AttendanceLeave
                    };
                    self.start_registration(live.key, epoch, kind);
                }
            }
            return;
        }
        if crate::data_core::is_duty(&live.entry.package, &live.entry.widget) {
            if ev.kind == PointerKind::Up && is_duty_today_mode(&live.entry) {
                let r = live.screen;
                let x = (ev.pt.x - r.left) as f32 / (r.right - r.left).max(1) as f32;
                let y = (ev.pt.y - r.top) as f32 / (r.bottom - r.top).max(1) as f32;
                if self.roll_call.is_none()
                    && live.campus_active
                    && live.placeholder.is_none()
                    && !EDITING.load(std::sync::atomic::Ordering::Acquire)
                    && let Some(epoch) = crate::security::ui_epoch().ok().flatten()
                    && let Some(id) = duty_target(
                        &live.inst,
                        (ev.pt.x - r.left) as f32 / live.scale,
                        (ev.pt.y - r.top) as f32 / live.scale,
                    )
                {
                    crate::campus::card_nominate(epoch, id, &live.last_settings);
                    return;
                }
                let Some(k) = crate::roll_call::hit(x, y, live.inst.renderer.size().0 < 210.)
                else {
                    return;
                };
                if self.roll_call.as_ref().is_some_and(|a| a.key == live.key) {
                    self.registration_key(k);
                } else if let Some(epoch) = crate::security::ui_epoch().ok().flatten() {
                    self.start_registration(live.key, epoch, crate::roll_call::EntryKind::DutySkip);
                }
            }
            return;
        }
        let live = &mut self.widgets[i];
        let x = (ev.pt.x - live.screen.left) as f32 / live.scale;
        let y = (ev.pt.y - live.screen.top) as f32 / live.scale;
        let target = if ev.kind == PointerKind::Leave {
            None
        } else {
            live.inst.renderer.hit_test(x, y)
        };
        let send = |inst: &mut WidgetInstance, ty: &str, node: NodeId, dy: f32| {
            let json = serde_json::json!({ "type": ty, "target": node, "x": x, "y": y, "deltaY": dy, "button": 0 });
            inst.deliver("pointer", &json.to_string());
        };
        if target != live.hover {
            if let Some(old) = live.hover {
                send(&mut live.inst, "pointerleave", old, 0.0);
            }
            if let Some(new) = target {
                send(&mut live.inst, "pointerenter", new, 0.0);
            }
            live.hover = target;
        }
        let Some(node) = target else {
            if ev.kind == PointerKind::Up {
                live.pressed = None;
            }
            return;
        };
        match ev.kind {
            PointerKind::Move => send(&mut live.inst, "pointermove", node, 0.0),
            PointerKind::Down => {
                live.pressed = Some(node);
                send(&mut live.inst, "pointerdown", node, 0.0);
            }
            PointerKind::Up => {
                send(&mut live.inst, "pointerup", node, 0.0);
                if live.pressed.take() == Some(node) {
                    if shortcut
                        && let Some(slot) = live
                            .inst
                            .renderer
                            .scene
                            .node(node)
                            .and_then(|n| n.attr("dataShortcutId"))
                            .and_then(|v| v.as_str())
                            .and_then(|s| s.parse::<usize>().ok())
                    {
                        crate::shortcuts::open(&live.entry, slot);
                    } else {
                        send(&mut live.inst, "click", node, 0.0);
                    }
                }
            }
            PointerKind::Wheel => send(
                &mut live.inst,
                "wheel",
                node,
                -(ev.wheel as f32) / 120.0 * 100.0,
            ),
            _ => {}
        }
    }

    // ── menus ─────────────────────────────────────────────────────────

    pub const CMD_EDIT: u32 = 1;
    const CMD_PAUSE: u32 = 2;
    const CMD_AUTOSTART: u32 = 3;
    const CMD_FOLDER: u32 = 4;
    pub const CMD_QUIT: u32 = 5;
    const CMD_PANEL: u32 = 6;
    const CMD_REMOVE: u32 = 7;
    const CMD_SITE: u32 = 8;
    pub const CMD_GALLERY: u32 = 9;
    const CMD_ADD: u32 = 1000;

    fn tray_menu(&mut self, pt: POINT) {
        let mut items = tray_items(
            &self.packages,
            self.edit.is_some(),
            self.user_paused,
            shellapi::autostart_enabled(),
        );
        let menu_epoch = crate::security::ui_epoch().ok().flatten();
        if menu_epoch.is_some() {
            if self.edit.is_none() && !self.user_paused {
                let has_duty = self.duty_card().is_some() && crate::campus::card_available();
                let has_att = self.attendance_card(false).is_some()
                    && matches!(crate::campus::attendance::input(), Ok(Some(_)));
                if has_duty || has_att {
                    items.insert(0, Item::Separator);
                }
                if has_duty {
                    items.insert(0, Item::action(97, "登记逃值日"));
                }
                if has_att {
                    items.insert(0, Item::action(96, "登记迟到"));
                    items.insert(0, Item::action(95, "登记请假"));
                }
            }
            items.insert(0, Item::Separator);
            items.insert(0, Item::action(91, "立即锁定"));
            items.insert(
                0,
                Item::Action {
                    id: 93,
                    label: "已解锁".into(),
                    checked: false,
                    enabled: false,
                },
            );
        } else {
            items = vec![
                Item::Action {
                    id: 94,
                    label: "已锁定".into(),
                    checked: false,
                    enabled: false,
                },
                Item::action(90, "管理员解锁"),
                Item::Separator,
                Item::action(92, "关于软件"),
            ];
        }
        // Reopen only. Confirmation is an explicit action in the banner
        // and can never be dispatched with a management command id.
        let alerts = crate::campus::service()
            .map(|c| c.pending_alerts(false))
            .unwrap_or_default();
        const ALERT_BASE: u32 = 400;
        if !alerts.is_empty() {
            let choices: Vec<_> = alerts
                .iter()
                .enumerate()
                .map(|(i, a)| {
                    Item::action(ALERT_BASE + i as u32, format!("{}. {}", i + 1, a.title))
                })
                .collect();
            let pages = if choices.len() <= 8 {
                choices
            } else {
                choices
                    .chunks(8)
                    .enumerate()
                    .map(|(i, page)| Item::Sub {
                        label: format!("第 {}–{} 条", i * 8 + 1, i * 8 + page.len()),
                        items: page.to_vec(),
                    })
                    .collect()
            };
            items.insert(0, Item::Separator);
            items.insert(
                0,
                Item::Sub {
                    label: format!("待确认通知（{}）", alerts.len()),
                    items: pages,
                },
            );
        }
        let anchor = crate::flyout::Anchor::Above(pt);
        mark(Stage::Idle);
        let cmd = crate::flyout::show(&self.gpu, &self.dc, self.hinst, anchor, &items, &menu_decor);
        mark(Stage::Input);
        // Tray clicks that arrived while the menu was open (the shell's own
        // follow-up notifications, or a click on the icon that closed it) must
        // not reopen it on top of whatever the command opens.
        drop_queued_tray_events();
        if let Some(alert) = cmd
            .and_then(|id| id.checked_sub(ALERT_BASE))
            .and_then(|idx| alerts.get(idx as usize))
        {
            self.banner.open(alert.clone());
            return;
        }
        if let Some(cmd) = cmd
            && (matches!(cmd, 90..=92)
                || (menu_epoch.is_some() && crate::security::ui_epoch() == Ok(menu_epoch)))
        {
            if matches!(cmd, 95..=97) {
                if let Some(epoch) = menu_epoch
                    && crate::security::ui_activity()
                {
                    match cmd {
                        95 => {
                            if let Some(key) = self.attendance_card(false) {
                                self.start_registration(
                                    key,
                                    epoch,
                                    crate::roll_call::EntryKind::AttendanceLeave,
                                );
                            }
                        }
                        96 => {
                            if let Some(key) = self.attendance_card(true) {
                                self.start_registration(
                                    key,
                                    epoch,
                                    crate::roll_call::EntryKind::AttendanceLate,
                                );
                            }
                        }
                        97 => {
                            if let Some(key) = self.duty_card() {
                                self.start_registration(
                                    key,
                                    epoch,
                                    crate::roll_call::EntryKind::DutySkip,
                                );
                            }
                        }
                        _ => {}
                    }
                }
            } else {
                self.command(cmd, None);
            }
        }
    }

    fn widget_menu(&mut self, i: usize, pt: POINT) {
        let Ok(Some(menu_epoch)) = crate::security::ui_epoch() else {
            return;
        };
        let items = widget_items();
        let anchor = crate::flyout::Anchor::Below(pt);
        if let Some(cmd) =
            crate::flyout::show(&self.gpu, &self.dc, self.hinst, anchor, &items, &menu_decor)
        {
            let id = self.widgets.get(i).map(|l| l.entry.id.clone());
            if crate::security::ui_epoch() == Ok(Some(menu_epoch)) {
                self.command(cmd, id);
            }
        }
    }

    pub(crate) fn command(&mut self, cmd: u32, instance: Option<String>) {
        if cmd == 90 {
            crate::open_panel(None);
            return;
        }
        if cmd == 91 {
            crate::security::lock();
            return;
        }
        if cmd == 92 {
            std::thread::spawn(|| unsafe {
                let _ = MessageBoxW(
                    None,
                    w!(
                        "ClassWidget 0.11.2\nA Desktop Widget Platform for Teachers\n\nClassWidget is based on Vitrine.\nVitrine 2.0.4 · MIT License\nCopyright (c) 2026 Emanuele Frascella\n\n管理操作空闲 5 分钟后自动锁定。"
                    ),
                    w!("关于 ClassWidget"),
                    MB_OK,
                );
            });
            return;
        }
        // Never hold the mutation transaction across a synchronous message
        // to another UI thread. Opening a panel performs its own session check.
        if matches!(MenuCommand::decode(cmd), MenuCommand::Panel) {
            if crate::security::ui_activity() {
                crate::open_panel(instance.as_deref());
            }
            return;
        }
        let _transaction = crate::security::transaction();
        if !crate::security::is_unlocked() {
            return;
        }
        if matches!(MenuCommand::decode(cmd), MenuCommand::Unknown) {
            return;
        }
        if !crate::security::ui_activity() {
            return;
        }
        match MenuCommand::decode(cmd) {
            MenuCommand::Edit => self.toggle_edit(),
            MenuCommand::Pause => {
                self.user_paused = !self.user_paused;
                self.apply_pause();
            }
            MenuCommand::Autostart => {
                let on = !shellapi::autostart_enabled();
                if let Err(e) = crate::security::local_mutate(crate::security::Op::Autostart(on)) {
                    log::error!("autostart: {e}");
                }
                self.config.start_with_windows = on;
                let _ = crate::security::local_mutate(crate::security::Op::SaveConfig(
                    self.config.clone(),
                ));
            }
            MenuCommand::Folder => shellapi::open(&paths::data_dir().to_string_lossy()),
            MenuCommand::Site => crate::open_panel_page("store"),
            MenuCommand::Gallery => self.open_gallery(),
            MenuCommand::Panel => unreachable!("handled outside mutation guard"),
            MenuCommand::Remove => {
                if let Some(id) = instance {
                    self.remove_instance(&id);
                }
            }
            MenuCommand::Quit => {
                self.quit = true;
                unsafe { PostQuitMessage(0) };
            }
            MenuCommand::Add(n) => {
                if let Some((pkg, wid)) = nth_widget(&self.packages, n) {
                    self.add_instance(&pkg, &wid);
                }
            }
            MenuCommand::Unknown => {}
        }
    }

    pub(crate) fn add_instance(&mut self, package: &str, widget: &str) {
        self.add_instance_at(package, widget, None, None);
    }

    /// Adds a widget at a cell span, or at `size` (its default size when None)
    /// in the first free place on the main monitor.
    pub(crate) fn add_instance_at(
        &mut self,
        package: &str,
        widget: &str,
        size: Option<(i32, i32)>,
        at: Option<(String, crate::edit::Cells)>,
    ) {
        let _transaction = crate::security::transaction();
        if !crate::security::is_unlocked() {
            return;
        }
        let Some(g) = self.primary_geometry() else {
            return;
        };
        let Some(w) = self
            .resolve_package(package, widget)
            .and_then(|p| p.widget(widget))
        else {
            return;
        };
        let (cw, ch) = size.unwrap_or((w.size.default[0] as i32, w.size.default[1] as i32));
        let (monitor, (x, y, cw, ch)) = match at {
            Some(spot) => spot,
            None => match self
                .layout
                .find_free_spot("primary", g.cols, g.rows, cw, ch)
            {
                Some((x, y)) => ("primary".to_string(), (x, y, cw, ch)),
                None => {
                    log::warn!("no free space for {package}/{widget}");
                    return;
                }
            },
        };
        let entry = Instance {
            id: vitrine_widgets::layout::new_instance_id(),
            package: package.into(),
            widget: widget.into(),
            monitor,
            x,
            y,
            w: cw,
            h: ch,
            settings: Map::new(),
        };
        self.layout.instances.push(entry.clone());
        if !self.save_layout() {
            self.layout.instances.pop();
            return;
        }
        self.spawn(entry);
        self.relayout();
        self.update_plan();
    }

    pub(crate) fn remove_instance(&mut self, id: &str) {
        let _transaction = crate::security::transaction();
        if !crate::security::is_unlocked() {
            return;
        }
        let Some(index) = self.layout.instances.iter().position(|i| i.id == id) else {
            return;
        };
        let removed = self.layout.instances.remove(index);
        if !self.save_layout() {
            self.layout.instances.insert(index, removed);
            return;
        }
        if let Some(pos) = self.widgets.iter().position(|l| l.entry.id == id) {
            let mut live = self.widgets.remove(pos);
            // Fade and shrink, then destroy (see `tick`).
            let (w, h) = rect_size(&live.screen);
            if let Some((_, v)) = &mut live.window {
                let _ = v.animate_opacity(&self.gpu, 1.0, 0.0, 0.18);
                let _ =
                    v.animate_scale(&self.gpu, (w as f32 / 2.0, h as f32 / 2.0), 1.0, 0.92, 0.2);
            }
            self.dying
                .push((live, Instant::now() + Duration::from_millis(220)));
        }
        let _ = std::fs::remove_file(storage_path(id));
        self.update_routing();
        self.update_plan();
    }

    /// Moves a layout entry (from edit mode) without touching its window.
    fn set_entry(&mut self, id: &str, monitor: &str, (x, y, w, h): crate::edit::Cells) {
        if !crate::security::is_unlocked() {
            return;
        }
        if let Some(e) = self.layout.instances.iter_mut().find(|i| i.id == id) {
            (e.x, e.y, e.w, e.h) = (x, y, w, h);
            e.monitor = monitor.into();
        }
        if let Some(l) = self.widgets.iter_mut().find(|l| l.entry.id == id) {
            (l.entry.x, l.entry.y, l.entry.w, l.entry.h) = (x, y, w, h);
            l.entry.monitor = monitor.into();
        }
    }

    /// Animates a widget window from `from` to its layout position.
    fn settle(&mut self, id: &str, from: RECT) {
        let grid = self.layout.grid;
        let monitors = self.monitors.clone();
        let Some(live) = self.widgets.iter_mut().find(|l| l.entry.id == id) else {
            return;
        };
        let Some(m) = monitors::resolve(&monitors, &live.entry.monitor) else {
            return;
        };
        let g = Geometry::for_monitor(&grid, m);
        let (x, y, w, h) = g.clamp(live.entry.x, live.entry.y, live.entry.w, live.entry.h);
        live.scale = g.scale;
        live.anim = Some(RectAnim {
            from,
            to: g.rect(x, y, w, h),
            start: Instant::now(),
            secs: 0.24,
        });
    }

    fn monitor_name(&self, name: &str) -> String {
        match monitors::resolve(&self.monitors, name) {
            Some(m) if !m.primary => m.device.clone(),
            _ => "primary".into(),
        }
    }

    fn edit_input(&mut self, input: crate::edit::Input) {
        if !crate::security::is_unlocked() {
            return;
        }
        let items = self.edit_items();
        let Some(edit) = self.edit.as_mut() else {
            return;
        };
        for action in edit.input(input, &items) {
            self.edit_action(action);
        }
    }

    fn edit_action(&mut self, action: crate::edit::Action) {
        let _transaction = crate::security::transaction();
        if !crate::security::is_unlocked() {
            return;
        }
        if !crate::security::ui_activity() {
            return;
        }
        use crate::edit::Action;
        match action {
            Action::Preview { id, rect } => {
                let layer = self.layer;
                if let Some(live) = self.widgets.iter_mut().find(|l| l.entry.id == id) {
                    live.anim = None;
                    apply_rect(layer.as_ref(), live, rect);
                }
            }
            Action::Commit {
                id,
                monitor,
                cells,
                from,
            } => {
                let Some(old) = self.layout.instance(&id).cloned() else {
                    return;
                };
                self.set_entry(&id, &monitor, cells);
                if !self.save_layout() {
                    self.set_entry(&id, &old.monitor, (old.x, old.y, old.w, old.h));
                }
                self.settle(&id, from);
                self.relayout();
            }
            Action::Cancel { id, from } => self.settle(&id, from),
            Action::Remove { id } => self.remove_instance(&id),
            Action::Settings { id } => {
                self.close_edit();
                crate::open_panel(Some(&id));
            }
            Action::Add {
                package,
                widget,
                size,
                at,
            } => self.add_instance_at(&package, &widget, Some(size), at),
            Action::Close => self.close_edit(),
        }
    }

    /// The sheet's widgets: packs in the order arranged in the control panel
    /// (hidden ones left out), with the favourites starred there.
    fn gallery(&self) -> Vec<crate::edit::GalleryItem> {
        let prefs = vitrine_widgets::gallery::Prefs::load(&paths::gallery_path());
        let installed: Vec<&str> = self
            .packages
            .iter()
            .map(|p| p.manifest.id.as_str())
            .collect();
        let cells = |a: [u32; 2]| (a[0] as i32, a[1] as i32);
        prefs
            .visible(&installed)
            .iter()
            .filter_map(|id| self.packages.iter().find(|p| p.manifest.id == *id))
            .flat_map(|p| {
                let prefs = &prefs;
                p.manifest
                    .widgets
                    .iter()
                    .map(move |w| crate::edit::GalleryItem {
                        package: p.manifest.id.clone(),
                        pack_name: p.manifest.name.clone(),
                        widget: w.id.clone(),
                        name: w.name.clone(),
                        description: w.description.clone(),
                        size: cells(w.size.default),
                        min: cells(w.size.min),
                        max: cells(w.size.max),
                        variants: w.variants.iter().map(|v| cells(*v)).collect(),
                        favourite: prefs.is_favourite(&p.manifest.id, &w.id),
                        dir: p.dir.clone(),
                        preview: if is_teaching_widget(&p.manifest.id, &w.id) {
                            Default::default()
                        } else {
                            w.preview.clone()
                        },
                    })
            })
            .collect()
    }

    fn toggle_edit(&mut self) {
        if !crate::security::is_unlocked() {
            return;
        }
        if let Some(mut edit) = self.edit.take() {
            self.gallery_tab = edit.tab();
            edit.begin_close(&self.gpu);
            self.edit_closing = Some((edit, Instant::now() + Duration::from_millis(200)));
            if let Some(peek) = self.peek.take() {
                peek.restore();
            }
            self.save_layout();
        } else {
            self.end_registration();
            self.edit_closing = None;
            let geometries: Vec<(String, Geometry, RECT)> = self
                .monitors
                .iter()
                .map(|m| {
                    let name = if m.primary {
                        "primary".to_string()
                    } else {
                        m.device.clone()
                    };
                    (name, Geometry::for_monitor(&self.layout.grid, m), m.rect)
                })
                .collect();
            self.peek = Some(crate::peek::Peek::show_desktop());
            let tab = self.gallery_tab.clone();
            match EditMode::open(&self.gpu, self.hinst, geometries, self.gallery(), tab) {
                Ok(mut e) => {
                    for (key, (w, h, bgra)) in &self.sheet_previews {
                        e.add_preview(key.clone(), *w, *h, bgra.clone());
                    }
                    self.edit = Some(e);
                }
                Err(e) => {
                    log::error!("edit mode: {e}");
                    if let Some(peek) = self.peek.take() {
                        peek.restore();
                    }
                }
            }
        }
        self.update_routing();
    }

    /// Opens edit mode with the widget gallery showing.
    pub(crate) fn open_gallery(&mut self) {
        if self.edit.is_none() {
            self.toggle_edit();
        }
        if let Some(e) = &mut self.edit {
            e.open_gallery();
        }
    }

    pub(crate) fn edit_items(&self) -> Vec<crate::edit::Item> {
        self.layout
            .instances
            .iter()
            .map(|e| {
                let manifest = self
                    .resolve_package(&e.package, &e.widget)
                    .and_then(|p| p.widget(&e.widget));
                crate::edit::Item {
                    id: e.id.clone(),
                    name: manifest
                        .map(|m| m.name.clone())
                        .unwrap_or_else(|| e.widget.clone()),
                    monitor: self.monitor_name(&e.monitor),
                    rect: (e.x, e.y, e.w, e.h),
                    min: manifest
                        .map(|m| (m.size.min[0] as i32, m.size.min[1] as i32))
                        .unwrap_or((1, 1)),
                    max: manifest
                        .map(|m| (m.size.max[0] as i32, m.size.max[1] as i32))
                        .unwrap_or((16, 16)),
                }
            })
            .collect()
    }

    pub(crate) fn close_edit(&mut self) {
        if self.edit.is_some() {
            self.toggle_edit();
        }
    }
    fn cancel_admin_edit(&mut self) {
        if self.edit.take().is_none() && self.edit_closing.is_none() {
            return;
        }
        self.edit_closing = None;
        for live in &mut self.widgets {
            live.anim = None;
            live.hover = None;
            live.pressed = None;
        }
        if let Some(peek) = self.peek.take() {
            peek.restore();
        }
        self.relayout();
        EDITING.store(false, std::sync::atomic::Ordering::Relaxed);
    }
}

// ── pure helpers (teaching integration, menus, commands, pause) ─────────

fn is_attendance_rank_mode(entry: &Instance) -> bool {
    matches!(
        entry.settings.get("registerMode").and_then(Value::as_str),
        Some("leave_rank" | "late_rank")
    )
}

fn duty_target(inst: &WidgetInstance, x: f32, y: f32) -> Option<&str> {
    // Scene::set_prop normalizes SDK attributes to camelCase.
    let node = inst.renderer.scene.node(inst.renderer.hit_test(x, y)?)?;
    node.attr("dataDutyId")?
        .as_str()
        .filter(|id| !id.is_empty())
}

fn is_duty_today_mode(entry: &Instance) -> bool {
    entry.settings.get("displayMode").and_then(Value::as_str) != Some("skip_rank")
}

fn resolve_package_in<'a>(
    packages: &'a [InstalledPackage],
    pkg: &str,
    widget: &str,
) -> Option<&'a InstalledPackage> {
    if let Some(found) = packages.iter().find(|p| p.manifest.id == pkg) {
        return Some(found);
    }
    let target = crate::data_core::legacy_target_package(pkg, widget)?;
    packages
        .iter()
        .find(|p| p.manifest.id == target && p.widget(widget).is_some())
}

fn is_teaching_widget(package: &str, widget: &str) -> bool {
    use crate::data_core::{
        is_announcement, is_attendance, is_duty, is_schedule, is_school_calendar,
    };
    is_school_calendar(package, widget)
        || is_schedule(package, widget)
        || is_duty(package, widget)
        || is_attendance(package, widget)
        || is_announcement(package, widget)
        || crate::data_core::is_countdown(package, widget)
}

/// Never initialize an official widget with a private layout value or a sample.
/// The renderer waits for a validated Studio projection before painting it.
fn initial_settings(
    pkg: Option<&InstalledPackage>,
    entry: &Instance,
    empty: &crate::data_core::TeachingData,
    day: &str,
) -> String {
    let mut values = crate::data_core::widget_settings(pkg, entry, empty, day);
    if is_teaching_widget(&entry.package, &entry.widget) {
        for key in [
            "_teaching",
            "_rollCall",
            "_dutySkip",
            "targetDate",
            "targetTime",
            "startDate",
            "eventName",
            "dataJson",
        ] {
            values.remove(key);
        }
        if crate::data_core::is_schedule(&entry.package, &entry.widget) {
            let week = serde_json::json!({"1":[],"2":[],"3":[],"4":[],"5":[]});
            let data = serde_json::json!({"version":1,"odd":week,"even":week,"exceptions":[]});
            values.insert("dataJson".into(), Value::String(data.to_string()));
        }
    }
    Value::Object(values).to_string()
}

fn waiting_message(
    entry: &Instance,
    p: &crate::campus::Presentation,
    supported: bool,
) -> Option<&'static str> {
    if !is_teaching_widget(&entry.package, &entry.widget) {
        return None;
    }
    if !p.bound {
        return Some("等待配对");
    }
    if p.expired {
        return Some("缓存已过期\n请联网更新");
    }
    if !p.replace {
        return Some("等待首次同步");
    }
    match entry.widget.as_str() {
        "schedule" if p.timetable.is_none() => Some("等待发布课表"),
        "school-calendar" if p.calendar.is_none() && p.timetable.is_none() => Some("等待发布校历"),
        "countdown" if p.countdowns.is_none() => Some("等待发布倒计时"),
        "countdown" if !p.countdowns.as_ref().is_some_and(|v| v.linked(&entry.id)) => {
            Some("待关联班级事件")
        }
        "announcement" if p.announcements.is_none() => Some("暂无班级通知"),
        "attendance" if p.attendance.is_none() => Some("考勤尚未启用"),
        "attendance" if !supported => Some("解锁以升级考勤"),
        "duty" if p.duty_unpublished => Some("等待发布排班"),
        "duty" if !is_duty_today_mode(entry) => Some("逃值日记录\n请在 Studio 查看"),
        _ => None,
    }
}

// Preserve the legacy model regression independently of the live renderer.
#[cfg(test)]
fn teaching_sync_update(
    packages: &[InstalledPackage],
    entry: &Instance,
    teaching: &crate::data_core::TeachingData,
    day: &str,
    last_settings: &str,
) -> Option<String> {
    if !is_teaching_widget(&entry.package, &entry.widget) || entry.widget == "countdown" {
        return None;
    }
    let pkg = resolve_package_in(packages, &entry.package, &entry.widget);
    let settings = crate::data_core::effective_widget_settings(pkg, entry, teaching, day);
    (settings != last_settings).then_some(settings)
}

fn package_has_core_teaching_widgets(pkg: &InstalledPackage) -> bool {
    ["school-calendar", "countdown", "schedule"]
        .iter()
        .all(|w| pkg.widget(w).is_some())
}

fn has_legacy_gallery_entries(prefs: &vitrine_widgets::gallery::Prefs) -> bool {
    let legacy_pkgs = [
        crate::data_core::LEGACY_CALENDAR_PACKAGE,
        crate::data_core::LEGACY_COUNTDOWN_PACKAGE,
        crate::data_core::LEGACY_SCHEDULE_PACKAGE,
    ];
    prefs.favourites.iter().any(|fav| {
        fav.split_once('/')
            .and_then(|(pkg, wid)| crate::data_core::legacy_target_package(pkg, wid))
            .is_some()
    }) || prefs
        .order
        .iter()
        .any(|id| legacy_pkgs.contains(&id.as_str()))
        || prefs
            .collapsed
            .iter()
            .any(|id| legacy_pkgs.contains(&id.as_str()))
        || prefs
            .hidden
            .iter()
            .any(|id| legacy_pkgs.contains(&id.as_str()))
}

pub(crate) fn ensure_official_suite(epoch: u64) -> Result<bool, String> {
    let dir = paths::packages_dir().join(crate::data_core::TEACHING_PACKAGE);
    if let Ok(pkg) = package::open_dir(&dir) {
        use std::cmp::Ordering;
        match vitrine_widgets::manifest::compare_versions(
            &pkg.manifest.version,
            crate::brand::TEACHING_VERSION,
        ) {
            Ordering::Greater => return Ok(false),
            Ordering::Equal
                if pkg
                    .widget("attendance")
                    .is_some_and(|w| w.interactive && pkg.resolve(&w.entry).is_file()) =>
            {
                return Ok(false);
            }
            _ => {}
        }
    }
    crate::security::install_official_suite(epoch)?;
    Ok(true)
}

fn seed_classroom_instances(packages: &[InstalledPackage]) -> Vec<Instance> {
    let classroom = [
        (
            crate::data_core::LEGACY_CALENDAR_PACKAGE,
            "school-calendar",
            0,
            4,
            2,
        ),
        (
            crate::data_core::LEGACY_COUNTDOWN_PACKAGE,
            "countdown",
            4,
            4,
            2,
        ),
        (
            crate::data_core::LEGACY_SCHEDULE_PACKAGE,
            "schedule",
            8,
            6,
            14,
        ),
    ];
    let mut out = Vec::new();
    for (legacy_pkg, widget, x, w, h) in classroom {
        let pkg_id = if packages.iter().any(|p| {
            p.manifest.id == crate::data_core::TEACHING_PACKAGE && p.widget(widget).is_some()
        }) {
            Some(crate::data_core::TEACHING_PACKAGE)
        } else if packages
            .iter()
            .any(|p| p.manifest.id == legacy_pkg && p.widget(widget).is_some())
        {
            Some(legacy_pkg)
        } else {
            None
        };
        if let Some(package) = pkg_id {
            out.push(Instance {
                id: vitrine_widgets::layout::new_instance_id(),
                package: package.into(),
                widget: widget.into(),
                monitor: "primary".into(),
                x,
                y: 0,
                w,
                h,
                settings: Map::new(),
            });
        }
    }
    out
}

// ── pure helpers (menus, commands, pause) ────────────────────────────

/// Errors after which the graphics devices must be recreated.
fn is_device_lost(e: &windows::core::Error) -> bool {
    // D2DERR_RECREATE_TARGET, DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET
    matches!(e.code().0 as u32, 0x8899_000C | 0x887A_0005 | 0x887A_0007)
}

/// Pausing: the session is locked, the display is off, a full-screen app runs,
/// or the user paused from the tray.
fn is_paused(locked: bool, display_off: bool, fullscreen: bool, user_paused: bool) -> bool {
    locked || display_off || fullscreen || user_paused
}

// Presentation mode may stay active after returning to Explorer.
fn desktop_class(class: &str) -> bool {
    matches!(
        class,
        "Progman"
            | "WorkerW"
            | "SHELLDLL_DefView"
            | "SysListView32"
            | "VitrineWidget"
            | "ClassWidgetDesktopHost"
    )
}

/// `QUERY_USER_NOTIFICATION_STATE`: 2 = busy (full-screen app), 3 = D3D full
/// screen, 4 = presentation mode.
fn is_fullscreen_state(state: i32) -> bool {
    matches!(state, 2..=4)
}

/// Collector interval multiplier: slower in battery saver, or on battery when
/// the user asked for it (`on_battery` is only queried then).
fn interval_multiplier(
    battery_saver: bool,
    pause_on_battery_saver: bool,
    on_battery: impl FnOnce() -> bool,
) -> f32 {
    if battery_saver || (pause_on_battery_saver && on_battery()) {
        2.0
    } else {
        1.0
    }
}

/// `NIN_SELECT` (mouse) and `NIN_KEYSELECT` (keyboard) with NOTIFYICON_VERSION_4.
const NIN_SELECT: u32 = WM_USER;
const NIN_KEYSELECT: u32 = WM_USER + 1;

/// Tray callbacks that open the menu. A left click also delivers
/// `WM_LBUTTONUP` before `NIN_SELECT`: reacting to both opened the menu twice,
/// so the second copy popped up right after an item was chosen.
fn tray_opens_menu(event: u32) -> bool {
    matches!(event, WM_CONTEXTMENU | NIN_SELECT | NIN_KEYSELECT)
}

/// Discards tray notifications queued while a tray menu was open.
fn drop_queued_tray_events() {
    INBOX.with_borrow_mut(|q| q.retain(|m| !matches!(m, HostMsg::Tray(..))));
}

/// NOTIFYICON_VERSION_4: event in LOWORD(lParam), anchor point in wParam.
fn decode_tray(wparam: WPARAM, lparam: LPARAM) -> (u32, POINT) {
    let event = (lparam.0 & 0xFFFF) as u32;
    let pt = POINT {
        x: (wparam.0 & 0xFFFF) as i16 as i32,
        y: ((wparam.0 >> 16) & 0xFFFF) as i16 as i32,
    };
    (event, pt)
}

/// What a menu/command id means (see the `Runtime::CMD_*` ids).
#[derive(Clone, Copy, Debug, PartialEq)]
enum MenuCommand {
    Edit,
    Pause,
    Autostart,
    Folder,
    Quit,
    Panel,
    Remove,
    Site,
    Gallery,
    /// The n-th widget of the "Quick add" submenu.
    Add(u32),
    Unknown,
}

impl MenuCommand {
    fn decode(cmd: u32) -> MenuCommand {
        match cmd {
            Runtime::CMD_EDIT => MenuCommand::Edit,
            Runtime::CMD_PAUSE => MenuCommand::Pause,
            Runtime::CMD_AUTOSTART => MenuCommand::Autostart,
            Runtime::CMD_FOLDER => MenuCommand::Folder,
            Runtime::CMD_QUIT => MenuCommand::Quit,
            Runtime::CMD_PANEL => MenuCommand::Panel,
            Runtime::CMD_REMOVE => MenuCommand::Remove,
            Runtime::CMD_SITE => MenuCommand::Site,
            Runtime::CMD_GALLERY => MenuCommand::Gallery,
            n if n >= Runtime::CMD_ADD => MenuCommand::Add(n - Runtime::CMD_ADD),
            _ => MenuCommand::Unknown,
        }
    }
}

/// The "Quick add" submenu: every widget of every package, packages separated.
fn add_menu(packages: &[InstalledPackage]) -> Item {
    let mut items = Vec::new();
    let mut n = 0;
    for p in packages {
        for w in &p.manifest.widgets {
            items.push(Item::action(Runtime::CMD_ADD + n, w.name.clone()));
            n += 1;
        }
        items.push(Item::Separator);
    }
    items.pop();
    if items.is_empty() {
        items.push(Item::disabled(t("menu.no_packages")));
    }
    Item::Sub {
        label: t("menu.quick_add"),
        items,
    }
}

/// `(package id, widget id)` of the n-th "Quick add" entry.
fn nth_widget(packages: &[InstalledPackage], n: u32) -> Option<(String, String)> {
    packages
        .iter()
        .flat_map(|p| {
            p.manifest
                .widgets
                .iter()
                .map(move |w| (p.manifest.id.clone(), w.id.clone()))
        })
        .nth(n as usize)
}

fn tray_items(
    packages: &[InstalledPackage],
    editing: bool,
    user_paused: bool,
    autostart: bool,
) -> Vec<Item> {
    vec![
        Item::action(Runtime::CMD_GALLERY, t("menu.add_widgets")),
        add_menu(packages),
        Item::check(Runtime::CMD_EDIT, t("menu.edit_layout"), editing),
        Item::action(Runtime::CMD_PANEL, t("menu.settings")),
        Item::Separator,
        Item::check(Runtime::CMD_PAUSE, t("menu.pause"), user_paused),
        Item::check(Runtime::CMD_AUTOSTART, t("menu.autostart"), autostart),
        Item::Separator,
        Item::action(Runtime::CMD_QUIT, t("menu.quit")),
    ]
}

/// Icon and presentation of each menu command (Segoe Fluent Icons).
fn menu_decor(cmd: u32) -> crate::flyout::Decor {
    use crate::flyout::Decor;
    let icon = |c: char| Decor {
        icon: Some(c),
        toggle: false,
    };
    let toggle = |c: char| Decor {
        icon: Some(c),
        toggle: true,
    };
    if cmd == crate::flyout::SUBMENU {
        return icon('\u{E71D}');
    }
    match cmd {
        90 | 93 => return icon('\u{E785}'), // Unlock, shared Fluent / MDL2 code point.
        91 | 94 => return icon('\u{E72E}'), // Lock. Disabled rows inherit muted ink.
        95..=97 => return icon('\u{E70F}'),
        92 => return icon('\u{E946}'),
        _ => {}
    }
    match MenuCommand::decode(cmd) {
        MenuCommand::Gallery => icon('\u{E710}'),
        MenuCommand::Edit => icon('\u{E70F}'),
        MenuCommand::Panel => icon('\u{E713}'),
        MenuCommand::Pause => toggle('\u{E769}'),
        MenuCommand::Autostart => toggle('\u{E7E8}'),
        MenuCommand::Folder => icon('\u{E8B7}'),
        MenuCommand::Site => icon('\u{E719}'),
        MenuCommand::Quit => icon('\u{E711}'),
        MenuCommand::Remove => icon('\u{E74D}'),
        MenuCommand::Add(_) | MenuCommand::Unknown => Decor::default(),
    }
}

#[cfg(test)]
mod security_menu_visual_tests {
    #[test]
    fn permission_rows_share_lock_glyphs_without_becoming_toggles() {
        for (command, glyph) in [
            (90, '\u{E785}'),
            (93, '\u{E785}'),
            (91, '\u{E72E}'),
            (94, '\u{E72E}'),
        ] {
            let decor = super::menu_decor(command);
            assert_eq!(decor.icon, Some(glyph));
            assert!(!decor.toggle);
        }
    }
}

fn widget_items() -> Vec<Item> {
    vec![
        Item::action(Runtime::CMD_PANEL, t("menu.widget_settings")),
        Item::action(Runtime::CMD_EDIT, t("menu.edit_layout")),
        Item::Separator,
        Item::action(Runtime::CMD_REMOVE, t("menu.remove_widget")),
    ]
}

// ── icon geometry poller ──────────────────────────────────────────────

/// Keeps `RoutingState::icons` current while the pointer is over the desktop.
fn start_icon_poller(routing: Arc<RwLock<RoutingState>>) {
    let _ = std::thread::Builder::new()
        .name("vitrine-icons".into())
        .spawn(move || unsafe {
            use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
            use windows::Win32::UI::WindowsAndMessaging::{
                FindWindowExW, GetCursorPos, WindowFromPoint,
            };
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let mut view = None;
            let mut last = Instant::now() - Duration::from_secs(60);
            loop {
                std::thread::sleep(Duration::from_millis(500));
                let desktop_view = match routing.read() {
                    Ok(r) if !r.targets.is_empty() && r.desktop_view != 0 => r.desktop_view,
                    _ => continue,
                };
                let mut pt = POINT::default();
                let _ = GetCursorPos(&mut pt);
                let class = vitrine_desktop::util::class_name(WindowFromPoint(pt));
                let on_desktop = matches!(
                    class.as_str(),
                    "SysListView32" | "SHELLDLL_DefView" | "WorkerW" | "Progman"
                );
                // Fresh while the pointer is over the desktop, occasionally otherwise.
                let due = if on_desktop {
                    Duration::from_millis(1500)
                } else {
                    Duration::from_secs(30)
                };
                if last.elapsed() < due {
                    continue;
                }
                if view.is_none() {
                    view = vitrine_desktop::icons::desktop_folder_view().ok();
                }
                let Some(v) = &view else { continue };
                let def_view = HWND(desktop_view as *mut _);
                let list = FindWindowExW(Some(def_view), None, w!("SysListView32"), None)
                    .unwrap_or_default();
                match vitrine_desktop::icons::read_icon_map(v, list) {
                    Ok(map) => {
                        if let Ok(mut r) = routing.write()
                            && r.desktop_view == desktop_view
                        {
                            r.icons = map;
                        }
                    }
                    Err(_) => view = None, // Explorer restarted: reconnect next time
                }
                last = Instant::now();
            }
        });
}

// ── window procedures and entry point ─────────────────────────────────

unsafe extern "system" fn host_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let (taskbar_created, reload, command) = MESSAGES.with_borrow(|m| *m);
    if msg != 0 && msg == command {
        push(HostMsg::CommandRequest(
            wparam.0 as u32,
            if lparam.0 > 0 {
                Some(lparam.0 as u64)
            } else {
                None
            },
        ));
        return LRESULT(0);
    }
    if msg != 0 && msg == taskbar_created {
        push(HostMsg::TaskbarCreated);
        return LRESULT(0);
    }
    if msg != 0 && msg == reload {
        if wparam.0 == crate::liveness::ACTIVATE {
            push(HostMsg::Activate);
            return LRESULT(crate::liveness::ACTIVATE as isize);
        }
        push(HostMsg::Reload);
        return LRESULT(0);
    }
    match msg {
        WM_KILLFOCUS if unsafe { IsWindowVisible(hwnd) }.as_bool() => {
            push(HostMsg::AttendanceKey(crate::roll_call::Key::Close))
        }
        WM_CHAR if unsafe { GetForegroundWindow() } == hwnd => {
            if let Some(key) = crate::roll_call::keyboard(wparam.0) {
                push(HostMsg::AttendanceKey(key));
            }
        }
        WM_VITRINE_POINTER => push(HostMsg::Pointer(PointerEvent::decode(wparam, lparam))),
        WM_APP_TRAY => {
            let (event, pt) = decode_tray(wparam, lparam);
            push(HostMsg::Tray(event, pt));
        }
        WM_TIMER => push(HostMsg::Timer(wparam.0)),
        WM_HOTKEY if wparam.0 as i32 == HOTKEY_EDIT => push(HostMsg::CommandRequest(
            Runtime::CMD_EDIT,
            crate::security::ui_epoch().ok().flatten(),
        )),
        WM_DISPLAYCHANGE | WM_DPICHANGED => push(HostMsg::DisplayChanged),
        WM_SETTINGCHANGE => {
            if wparam.0 as u32 == SPI_SETWORKAREA.0 {
                push(HostMsg::DisplayChanged);
            } else if wparam.0 as u32 == SPI_SETDESKWALLPAPER.0 {
                push(HostMsg::WallpaperChanged);
            } else if lparam.0 != 0 {
                let area =
                    unsafe { PCWSTR(lparam.0 as *const u16).to_string() }.unwrap_or_default();
                if area == "ImmersiveColorSet" {
                    push(HostMsg::AppearanceChanged);
                }
            }
        }
        WM_WTSSESSION_CHANGE => match wparam.0 as u32 {
            WTS_SESSION_LOCK | 6 => push(HostMsg::SessionLocked(true)),
            2 | 4 => push(HostMsg::Disconnected(true)),
            1 | 3 => push(HostMsg::Disconnected(false)),
            WTS_SESSION_UNLOCK => push(HostMsg::SessionLocked(false)),
            _ => {}
        },
        WM_POWERBROADCAST if wparam.0 as u32 == PBT_POWERSETTINGCHANGE => {
            let setting = unsafe {
                &*(lparam.0 as *const windows::Win32::System::Power::POWERBROADCAST_SETTING)
            };
            if setting.PowerSetting
                == windows::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE
            {
                push(HostMsg::DisplayOn(setting.Data[0] != 0));
            }
            return LRESULT(1);
        }
        WM_POWERBROADCAST if matches!(wparam.0 as u32, 4 | 6 | 7 | 18) => {
            crate::security::lock();
            return LRESULT(1);
        }
        WM_QUERYENDSESSION => {
            crate::security::lock();
            return LRESULT(1);
        }
        WM_CLOSE if unsafe { IsWindowVisible(hwnd) }.as_bool() => {
            push(HostMsg::AttendanceKey(crate::roll_call::Key::Close))
        }
        WM_CLOSE => {
            if matches!(crate::security::ui_epoch(), Ok(Some(_))) {
                push(HostMsg::CommandRequest(
                    Runtime::CMD_QUIT,
                    crate::security::ui_epoch().ok().flatten(),
                ));
            }
        }
        WM_APP_WAKE => {}
        _ => return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
    LRESULT(0)
}

unsafe extern "system" fn widget_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

thread_local! {
    pub(crate) static RUNTIME: RefCell<Option<Runtime>> = const { RefCell::new(None) };
}

pub fn run() -> Result<(), String> {
    unsafe {
        if FindWindowW(w!("VitrineHost"), None).is_ok() {
            let _ = MessageBoxW(
                None,
                w!("请先退出原版 Vitrine，再启动 ClassWidget 测试程序，以免争用桌面宿主。"),
                w!("ClassWidget"),
                MB_OK,
            );
            return Err("原版 Vitrine 正在运行".into());
        }
    }
    crate::security::start()?;
    crate::campus::start(paths::data_dir());
    unsafe {
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize,
        };
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|e| e.to_string())?;
        let hinst: HINSTANCE = GetModuleHandleW(None).map_err(|e| e.to_string())?.into();
        MESSAGES.with_borrow_mut(|m| {
            *m = (
                RegisterWindowMessageW(w!("TaskbarCreated")),
                RegisterWindowMessageW(RELOAD_MESSAGE),
                RegisterWindowMessageW(COMMAND_MESSAGE),
            )
        });
        window::register_class(hinst, HOST_CLASS, host_proc).map_err(|e| e.to_string())?;
        window::register_class(hinst, WIDGET_CLASS, widget_proc).map_err(|e| e.to_string())?;
        crate::edit::register(hinst).map_err(|e| e.to_string())?;

        // A hidden top-level window (not message-only: it must receive broadcasts).
        let host = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            HOST_CLASS,
            w!("ClassWidget"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(hinst),
            None,
        )
        .map_err(|e| e.to_string())?;
        let _ = WTSRegisterSessionNotification(host, NOTIFY_FOR_THIS_SESSION);
        let _ = windows::Win32::System::Power::RegisterPowerSettingNotification(
            windows::Win32::Foundation::HANDLE(host.0),
            &windows::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE,
            DEVICE_NOTIFY_WINDOW_HANDLE,
        );
        // The process is a low-priority background app: let Windows schedule it efficiently.
        crate::power::enable_eco_qos();
        shellapi::set_menu_theme(vitrine_script::appearance::is_dark());

        let mut rt = Runtime::new(hinst, host)?;
        let ole = windows::Win32::System::Ole::OleInitialize(None).is_ok();
        rt.install_bundled();
        input::start(rt.routing.clone(), host);
        start_icon_poller(rt.routing.clone());
        if !crate::campus::banner::isolated_windows() {
            rt.tray = Some(Tray::add(host, WM_APP_TRAY, "ClassWidget · 桌面教学组件"));
        }
        rt.reload();
        rt.attach();
        rt.check_power();
        if crate::security::needs_setup() && !std::env::args().any(|a| a == "--background") {
            crate::security::show_dialog(false);
        }
        register_hotkey(host, &rt.config.edit_hotkey);
        SetTimer(Some(host), TIMER_POWER, 5000, None);
        // --dev is selected only after authorization, later than startup.
        SetTimer(Some(host), TIMER_DEV, 700, None);
        RUNTIME.with_borrow_mut(|r| *r = Some(rt));

        crate::liveness::observe();
        let mut msg = MSG::default();
        'outer: loop {
            mark(Stage::Messages);
            for _ in 0..128 {
                if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if msg.message == WM_QUIT {
                    break 'outer;
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let (timeout, quit) = RUNTIME
                .with_borrow_mut(|rt| rt.as_mut().map(|r| (r.tick(), r.quit)).unwrap_or((0, true)));
            if quit {
                break;
            }
            if INBOX.with_borrow(|q| !q.is_empty()) {
                continue;
            }
            mark(Stage::Idle);
            MsgWaitForMultipleObjectsEx(None, timeout, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        }

        mark(Stage::Shutdown);
        log::info!("desktop exiting, releasing windows and COM");
        // Release windows and COM objects while COM is still initialized.
        RUNTIME.with_borrow_mut(|r| {
            if let Some(mut rt) = r.take() {
                rt.edit = None;
                if let Some(peek) = rt.peek.take() {
                    peek.restore();
                }
                rt.detach();
            }
        });
        let _ = DestroyWindow(host);
        if ole {
            windows::Win32::System::Ole::OleUninitialize();
        }
        CoUninitialize();
    }
    Ok(())
}

/// Parses `Ctrl+Alt+V`-style shortcuts and registers the edit-mode hotkey.
fn register_hotkey(host: HWND, spec: &str) {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    let Some((mods, key)) = parse_hotkey(spec) else {
        log::warn!("invalid edit hotkey `{spec}`");
        return;
    };
    if let Err(e) = unsafe {
        RegisterHotKey(
            Some(host),
            HOTKEY_EDIT,
            HOT_KEY_MODIFIERS(mods) | MOD_NOREPEAT,
            key,
        )
    } {
        log::warn!("edit hotkey `{spec}` unavailable: {e}");
    }
}

/// `(MOD_* flags, virtual key)` for strings like `Ctrl+Alt+V` or `Win+Shift+F9`.
pub fn parse_hotkey(spec: &str) -> Option<(u32, u32)> {
    let mut mods = 0u32;
    let mut key = None;
    for part in spec.split('+').map(|p| p.trim().to_ascii_lowercase()) {
        match part.as_str() {
            "ctrl" | "control" => mods |= 0x2,
            "alt" => mods |= 0x1,
            "shift" => mods |= 0x4,
            "win" => mods |= 0x8,
            p if p.len() == 1 && p.as_bytes()[0].is_ascii_alphanumeric() => {
                key = Some(p.to_ascii_uppercase().as_bytes()[0] as u32)
            }
            p if p.starts_with('f')
                && p[1..].parse::<u32>().is_ok_and(|n| (1..=24).contains(&n)) =>
            {
                key = Some(0x6F + p[1..].parse::<u32>().unwrap())
            }
            _ => return None,
        }
    }
    (mods != 0).then_some(())?;
    key.map(|k| (mods, k))
}

/// Runs a command in the running instance (see `COMMAND_MESSAGE`).
pub fn send_command(cmd: u32) -> bool {
    let Some(epoch) = crate::security::client_epoch() else {
        return false;
    };
    unsafe {
        let Ok(host) = FindWindowW(HOST_CLASS, None) else {
            return false;
        };
        let msg = RegisterWindowMessageW(COMMAND_MESSAGE);
        PostMessageW(
            Some(host),
            msg,
            WPARAM(cmd as usize),
            LPARAM(epoch as isize),
        )
        .is_ok()
    }
}

/// Asks a running Vitrine to reload packages, layout and settings.
pub fn notify_reload() -> bool {
    unsafe {
        let Ok(host) = FindWindowW(HOST_CLASS, None) else {
            return false;
        };
        let msg = RegisterWindowMessageW(RELOAD_MESSAGE);
        PostMessageW(Some(host), msg, WPARAM(0), LPARAM(0)).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vitrine_widgets::manifest::PackageManifest;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    fn pkg(id: &str, widgets: &[(&str, &str)]) -> InstalledPackage {
        let widgets: Vec<Value> = widgets
            .iter()
            .map(|(id, name)| serde_json::json!({ "id": id, "name": name, "entry": "index.js" }))
            .collect();
        let json =
            serde_json::json!({ "id": id, "name": id, "version": "2.0.0", "widgets": widgets });
        InstalledPackage {
            manifest: PackageManifest::parse(&json.to_string()).unwrap(),
            dir: PathBuf::new(),
        }
    }

    fn action(item: &Item) -> (u32, &str, bool, bool) {
        match item {
            Item::Action {
                id,
                label,
                checked,
                enabled,
            } => (*id, label.as_str(), *checked, *enabled),
            other => panic!("not an action: {other:?}"),
        }
    }

    fn sub(item: &Item) -> (&str, &[Item]) {
        match item {
            Item::Sub { label, items } => (label.as_str(), items.as_slice()),
            other => panic!("not a submenu: {other:?}"),
        }
    }

    // ── animation ──

    #[test]
    fn ease_out_curve() {
        assert_eq!(ease_out(0.0), 0.0);
        assert_eq!(ease_out(1.0), 1.0);
        assert_eq!(ease_out(0.5), 0.875);
        // Clamped outside 0..1.
        assert_eq!(ease_out(-3.0), 0.0);
        assert_eq!(ease_out(7.0), 1.0);
        // Monotonic and ahead of linear.
        let mut last = 0.0;
        for i in 1..=100 {
            let t = i as f32 / 100.0;
            let v = ease_out(t);
            assert!(v >= last && v >= t - 1e-6, "t={t}");
            last = v;
        }
    }

    #[test]
    fn lerp_rect_endpoints_and_midpoint() {
        let a = rect(0, 0, 100, 50);
        let b = rect(200, -100, 400, 250);
        assert_eq!(lerp_rect(a, b, 0.0), a);
        assert_eq!(lerp_rect(a, b, 1.0), b);
        assert_eq!(lerp_rect(a, b, 0.5), rect(100, -50, 250, 150));
        // Rounds to the nearest pixel.
        assert_eq!(
            lerp_rect(rect(0, 0, 0, 0), rect(3, -3, 1, -1), 0.5),
            rect(2, -2, 1, -1)
        );
        assert_eq!(lerp_rect(a, a, 0.37), a);
    }

    // ── pause decisions ──

    #[test]
    fn pause_when_any_reason_holds() {
        assert!(!is_paused(false, false, false, false));
        for i in 1..16u8 {
            let f = |bit: u8| i & (1 << bit) != 0;
            assert!(is_paused(f(0), f(1), f(2), f(3)), "{i:04b}");
        }
    }

    #[test]
    fn fullscreen_states() {
        let full: Vec<i32> = (0..8).filter(|s| is_fullscreen_state(*s)).collect();
        assert_eq!(full, vec![2, 3, 4]);
        // The fallback used when the query fails (QUNS_ACCEPTS_NOTIFICATIONS) is not full screen.
        assert!(!is_fullscreen_state(5));
    }

    #[test]
    fn battery_multiplier() {
        assert_eq!(interval_multiplier(false, false, || true), 1.0);
        assert_eq!(interval_multiplier(false, true, || false), 1.0);
        assert_eq!(interval_multiplier(false, true, || true), 2.0);
        assert_eq!(interval_multiplier(true, false, || false), 2.0);
        // The battery is only queried when it matters.
        assert_eq!(interval_multiplier(false, false, || panic!("queried")), 1.0);
        assert_eq!(interval_multiplier(true, true, || panic!("queried")), 2.0);
    }

    // ── tray callback ──

    #[test]
    fn pointer_burst_keeps_clicks_and_activation_breaks_modal_menu() {
        INBOX.with_borrow_mut(|q| q.clear());
        let pointer = |x, key, kind| {
            push(HostMsg::Pointer(PointerEvent {
                kind,
                key,
                pt: POINT { x, y: 0 },
                wheel: 0,
            }))
        };
        for i in 0..10000 {
            pointer(i, 3, PointerKind::Move);
        }
        pointer(1, 3, PointerKind::Down);
        pointer(2, 3, PointerKind::Move);
        pointer(3, 4, PointerKind::Move);
        pointer(4, 4, PointerKind::Up);
        assert!(!interrupt_menu());
        push(HostMsg::Activate);
        assert!(interrupt_menu());
        INBOX.with_borrow_mut(|q| {
            assert_eq!(q.len(), 6);
            assert!(matches!(q.front(),Some(HostMsg::Pointer(p)) if p.pt.x==9999));
            q.clear();
        });
        push(HostMsg::SessionLocked(true));
        assert!(interrupt_menu());
        INBOX.with_borrow_mut(|q| q.clear());
        assert!(desktop_class("WorkerW") && desktop_class("Progman"));
        assert!(!desktop_class("screenClass"));
    }

    #[test]
    fn tray_events_that_open_the_menu() {
        assert!(tray_opens_menu(WM_CONTEXTMENU));
        assert!(tray_opens_menu(WM_USER)); // NIN_SELECT
        assert!(tray_opens_menu(WM_USER + 1)); // NIN_KEYSELECT
        // A left click sends WM_LBUTTONUP and then NIN_SELECT: only one opens.
        for ev in [
            WM_MOUSEMOVE,
            WM_LBUTTONDOWN,
            WM_LBUTTONUP,
            WM_RBUTTONUP,
            WM_USER + 2,
        ] {
            assert!(!tray_opens_menu(ev), "{ev:#x}");
        }
    }

    #[test]
    fn tray_events_queued_during_the_menu_are_dropped() {
        INBOX.with_borrow_mut(|q| q.clear());
        push(HostMsg::Tray(WM_LBUTTONUP, POINT::default()));
        push(HostMsg::Timer(7));
        push(HostMsg::Tray(WM_USER, POINT::default()));
        drop_queued_tray_events();
        let left: Vec<HostMsg> = INBOX.with_borrow_mut(|q| q.drain(..).collect());
        assert!(matches!(left.as_slice(), [HostMsg::Timer(7)]), "{left:?}");
    }

    #[test]
    fn tray_callback_decoding() {
        // Anchor (-5, 1079) in wParam; icon id in HIWORD(lParam) is ignored.
        let wp = WPARAM(((1079usize) << 16) | (-5i16 as u16 as usize));
        let lp = LPARAM(((1isize) << 16) | WM_CONTEXTMENU as isize);
        let (ev, pt) = decode_tray(wp, lp);
        assert_eq!(ev, WM_CONTEXTMENU);
        assert_eq!((pt.x, pt.y), (-5, 1079));
        let wp = WPARAM(((-1440i16 as u16 as usize) << 16) | 3840);
        let (_, pt) = decode_tray(wp, LPARAM(WM_LBUTTONUP as isize));
        assert_eq!((pt.x, pt.y), (3840, -1440));
    }

    // ── command ids ──

    #[test]
    fn command_ids_decode() {
        use MenuCommand::*;
        let table = [
            (Runtime::CMD_EDIT, Edit),
            (Runtime::CMD_PAUSE, Pause),
            (Runtime::CMD_AUTOSTART, Autostart),
            (Runtime::CMD_FOLDER, Folder),
            (Runtime::CMD_QUIT, Quit),
            (Runtime::CMD_PANEL, Panel),
            (Runtime::CMD_REMOVE, Remove),
            (Runtime::CMD_SITE, Site),
            (Runtime::CMD_GALLERY, Gallery),
            (1000, Add(0)),
            (1007, Add(7)),
            (u32::MAX, Add(u32::MAX - 1000)),
            (0, Unknown),
            (10, Unknown),
            (999, Unknown),
        ];
        for (id, cmd) in table {
            assert_eq!(MenuCommand::decode(id), cmd, "id {id}");
        }
    }

    #[test]
    fn command_ids_are_stable() {
        // `vitrine --edit/--gallery/--quit` post these to a running instance,
        // possibly of another build: they must not change.
        assert_eq!(Runtime::CMD_EDIT, 1);
        assert_eq!(Runtime::CMD_QUIT, 5);
        assert_eq!(Runtime::CMD_GALLERY, 9);
        assert_eq!(Runtime::CMD_ADD, 1000);
    }

    // ── menus ──

    #[test]
    fn quick_add_without_packages() {
        let menu = add_menu(&[]);
        let (label, items) = sub(&menu);
        assert_eq!(label, "Quick add");
        assert_eq!(items.len(), 1);
        assert_eq!(
            action(&items[0]),
            (0, "No widget packages installed", false, false)
        );
        // A package without widgets is the same as none.
        let empty = [pkg("dev.empty", &[])];
        assert_eq!(sub(&add_menu(&empty)).1.len(), 1);
        assert_eq!(nth_widget(&empty, 0), None);
    }

    #[test]
    fn quick_add_lists_every_widget() {
        let packages = [
            pkg("dev.a", &[("clock", "Clock"), ("date", "Date")]),
            pkg("dev.b", &[("cpu", "CPU")]),
        ];
        let menu = add_menu(&packages);
        let (_, items) = sub(&menu);
        assert_eq!(items.len(), 4);
        assert_eq!(action(&items[0]), (1000, "Clock", false, true));
        assert_eq!(action(&items[1]), (1001, "Date", false, true));
        assert_eq!(items[2], Item::Separator);
        assert_eq!(action(&items[3]), (1002, "CPU", false, true));
        // No trailing separator.
        assert_ne!(items.last(), Some(&Item::Separator));

        // Every id dispatches to the widget it shows.
        let ids = |p: &str, w: &str| Some((p.to_string(), w.to_string()));
        for (item, want) in [
            (&items[0], ids("dev.a", "clock")),
            (&items[1], ids("dev.a", "date")),
            (&items[3], ids("dev.b", "cpu")),
        ] {
            let MenuCommand::Add(n) = MenuCommand::decode(action(item).0) else {
                panic!("not an add command");
            };
            assert_eq!(nth_widget(&packages, n), want);
        }
        assert_eq!(nth_widget(&packages, 3), None);
    }

    #[test]
    fn tray_menu_structure() {
        let packages = [pkg("dev.a", &[("clock", "Clock")])];
        let items = tray_items(&packages, false, false, false);
        assert_eq!(items.len(), 9);
        assert_eq!(
            action(&items[0]),
            (Runtime::CMD_GALLERY, "Add widgets…", false, true)
        );
        assert_eq!(sub(&items[1]).0, "Quick add");
        assert_eq!(
            action(&items[2]),
            (Runtime::CMD_EDIT, "Edit layout", false, true)
        );
        assert_eq!(
            action(&items[3]),
            (Runtime::CMD_PANEL, "Settings…", false, true)
        );
        assert_eq!(items[4], Item::Separator);
        assert_eq!(
            action(&items[5]),
            (Runtime::CMD_PAUSE, "Pause widgets", false, true)
        );
        assert_eq!(
            action(&items[6]),
            (Runtime::CMD_AUTOSTART, "Start with Windows", false, true)
        );
        assert_eq!(items[7], Item::Separator);
        assert_eq!(
            action(&items[8]),
            (Runtime::CMD_QUIT, "Quit ClassWidget", false, true)
        );
    }

    #[test]
    fn tray_menu_check_marks_follow_state() {
        for (editing, paused, autostart) in [
            (true, false, false),
            (false, true, false),
            (false, false, true),
            (true, true, true),
        ] {
            let items = tray_items(&[], editing, paused, autostart);
            assert_eq!(action(&items[2]).2, editing);
            assert_eq!(action(&items[5]).2, paused);
            assert_eq!(action(&items[6]).2, autostart);
            // Nothing else is ever checked.
            for i in [0, 3, 8] {
                assert!(!action(&items[i]).2);
            }
        }
    }

    #[test]
    fn every_menu_id_dispatches() {
        let packages = [pkg("dev.a", &[("clock", "Clock")])];
        let mut items = tray_items(&packages, false, false, false);
        items.extend(widget_items());
        fn walk(items: &[Item], out: &mut Vec<u32>) {
            for i in items {
                match i {
                    Item::Action {
                        id, enabled: true, ..
                    } => out.push(*id),
                    Item::Sub { items, .. } => walk(items, out),
                    _ => {}
                }
            }
        }
        let mut ids = Vec::new();
        walk(&items, &mut ids);
        assert_eq!(ids.len(), 6 + 1 + 3);
        for id in ids {
            assert_ne!(MenuCommand::decode(id), MenuCommand::Unknown, "id {id}");
        }
    }

    #[test]
    fn widget_menu_structure() {
        let items = widget_items();
        assert_eq!(items.len(), 4);
        assert_eq!(
            action(&items[0]),
            (Runtime::CMD_PANEL, "Widget settings…", false, true)
        );
        assert_eq!(
            action(&items[1]),
            (Runtime::CMD_EDIT, "Edit layout", false, true)
        );
        assert_eq!(items[2], Item::Separator);
        assert_eq!(
            action(&items[3]),
            (Runtime::CMD_REMOVE, "Remove widget", false, true)
        );
    }

    // ── window messages → HostMsg ──

    const TASKBAR: u32 = 0xC100;
    const RELOAD: u32 = 0xC101;
    const COMMAND: u32 = 0xC102;

    /// Feeds one message to the host procedure and returns what it queued.
    fn host(msg: u32, wparam: usize, lparam: isize) -> (LRESULT, Vec<HostMsg>) {
        MESSAGES.with_borrow_mut(|m| *m = (TASKBAR, RELOAD, COMMAND));
        INBOX.with_borrow_mut(|q| q.clear());
        let r = unsafe { host_proc(HWND::default(), msg, WPARAM(wparam), LPARAM(lparam)) };
        (r, INBOX.with_borrow_mut(|q| q.drain(..).collect()))
    }

    fn one(msg: u32, wparam: usize, lparam: isize) -> HostMsg {
        let (r, mut q) = host(msg, wparam, lparam);
        assert_eq!(r, LRESULT(0));
        assert_eq!(q.len(), 1, "{q:?}");
        q.remove(0)
    }

    #[test]
    fn registered_messages() {
        // `send_command` posts the id in wParam.
        assert!(matches!(
            one(COMMAND, Runtime::CMD_GALLERY as usize, 0),
            HostMsg::CommandRequest(Runtime::CMD_GALLERY, None)
        ));
        assert!(matches!(
            one(COMMAND, 1003, 0),
            HostMsg::CommandRequest(1003, None)
        ));
        assert!(matches!(
            one(COMMAND, 1003, 42),
            HostMsg::CommandRequest(1003, Some(42))
        ));
        assert!(matches!(one(TASKBAR, 0, 0), HostMsg::TaskbarCreated));
        assert!(matches!(one(RELOAD, 0, 0), HostMsg::Reload));
        let (ack, queued) = host(RELOAD, crate::liveness::ACTIVATE, 0);
        assert_eq!(ack, LRESULT(crate::liveness::ACTIVATE as isize));
        assert!(matches!(queued.as_slice(), [HostMsg::Activate]));
    }

    #[test]
    fn unregistered_messages_never_match() {
        // Before registration the ids are 0: WM_NULL must not become a command.
        MESSAGES.with_borrow_mut(|m| *m = (0, 0, 0));
        INBOX.with_borrow_mut(|q| q.clear());
        unsafe { host_proc(HWND::default(), WM_NULL, WPARAM(1), LPARAM(0)) };
        assert!(INBOX.with_borrow(|q| q.is_empty()));
    }

    #[test]
    fn hotkey_timer_and_display() {
        assert!(matches!(
            one(WM_HOTKEY, HOTKEY_EDIT as usize, 0),
            HostMsg::CommandRequest(Runtime::CMD_EDIT, None)
        ));
        assert!(matches!(
            one(WM_TIMER, TIMER_POWER, 0),
            HostMsg::Timer(TIMER_POWER)
        ));
        assert!(matches!(
            one(WM_DISPLAYCHANGE, 0, 0),
            HostMsg::DisplayChanged
        ));
        assert!(matches!(one(WM_DPICHANGED, 0, 0), HostMsg::DisplayChanged));
        assert!(matches!(
            one(WM_SETTINGCHANGE, SPI_SETWORKAREA.0 as usize, 0),
            HostMsg::DisplayChanged
        ));
        assert!(matches!(
            one(WM_SETTINGCHANGE, SPI_SETDESKWALLPAPER.0 as usize, 0),
            HostMsg::WallpaperChanged
        ));
        assert!(host(WM_APP_WAKE, 0, 0).1.is_empty());
    }

    #[test]
    fn device_loss_codes() {
        use windows::core::{Error, HRESULT};
        let e = |c: u32| Error::from_hresult(HRESULT(c as i32));
        assert!(is_device_lost(&e(0x8899_000C)));
        assert!(is_device_lost(&e(0x887A_0005)));
        assert!(is_device_lost(&e(0x887A_0007)));
        assert!(!is_device_lost(&e(0x8000_4005)));
    }

    #[test]
    fn theme_change() {
        let area: Vec<u16> = "ImmersiveColorSet\0".encode_utf16().collect();
        assert!(matches!(
            one(WM_SETTINGCHANGE, 0, area.as_ptr() as isize),
            HostMsg::AppearanceChanged
        ));
        let other: Vec<u16> = "Policy\0".encode_utf16().collect();
        let (_, q) = host(WM_SETTINGCHANGE, 0, other.as_ptr() as isize);
        assert!(q.is_empty());
        assert!(host(WM_SETTINGCHANGE, 0, 0).1.is_empty());
    }

    #[test]
    fn session_and_display_power() {
        assert!(matches!(
            one(WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK as usize, 0),
            HostMsg::SessionLocked(true)
        ));
        assert!(matches!(
            one(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK as usize, 0),
            HostMsg::SessionLocked(false)
        ));
        for code in [1, 3] {
            assert!(matches!(
                one(WM_WTSSESSION_CHANGE, code, 0),
                HostMsg::Disconnected(false)
            ));
        }
        for code in [2, 4] {
            assert!(matches!(
                one(WM_WTSSESSION_CHANGE, code, 0),
                HostMsg::Disconnected(true)
            ));
        }

        use windows::Win32::System::Power::POWERBROADCAST_SETTING;
        use windows::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE;
        for (data, on) in [(0u8, false), (1, true), (2, true)] {
            let setting = POWERBROADCAST_SETTING {
                PowerSetting: GUID_CONSOLE_DISPLAY_STATE,
                DataLength: 1,
                Data: [data],
            };
            let (r, q) = host(
                WM_POWERBROADCAST,
                PBT_POWERSETTINGCHANGE as usize,
                &setting as *const _ as isize,
            );
            assert_eq!(r, LRESULT(1));
            assert!(matches!(q.as_slice(), [HostMsg::DisplayOn(o)] if *o == on));
        }
        // Other power settings are ignored.
        let setting = POWERBROADCAST_SETTING {
            PowerSetting: windows::core::GUID::zeroed(),
            DataLength: 1,
            Data: [0],
        };
        let (r, q) = host(
            WM_POWERBROADCAST,
            PBT_POWERSETTINGCHANGE as usize,
            &setting as *const _ as isize,
        );
        assert_eq!(r, LRESULT(1));
        assert!(q.is_empty());
    }

    #[test]
    fn tray_and_pointer_messages() {
        let wp = ((200usize) << 16) | 100;
        match one(WM_APP_TRAY, wp, WM_CONTEXTMENU as isize) {
            HostMsg::Tray(ev, pt) => {
                assert_eq!(ev, WM_CONTEXTMENU);
                assert_eq!((pt.x, pt.y), (100, 200));
            }
            other => panic!("{other:?}"),
        }
        let ev = PointerEvent {
            kind: PointerKind::RightUp,
            key: 7,
            pt: POINT { x: -10, y: 20 },
            wheel: 0,
        };
        let (w, l) = ev.encode();
        match one(WM_VITRINE_POINTER, w.0, l.0) {
            HostMsg::Pointer(p) => {
                assert_eq!(p.kind, PointerKind::RightUp);
                assert_eq!(p.key, 7);
                assert_eq!((p.pt.x, p.pt.y), (-10, 20));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn parses_hotkeys() {
        assert_eq!(super::parse_hotkey("Ctrl+Alt+V"), Some((0x3, 'V' as u32)));
        assert_eq!(super::parse_hotkey("win + shift + f9"), Some((0xC, 0x78)));
        assert_eq!(super::parse_hotkey("V"), None);
        assert_eq!(super::parse_hotkey("Ctrl+Nope"), None);
    }

    #[test]
    fn parses_more_hotkeys() {
        assert_eq!(parse_hotkey("Control+1"), Some((0x2, '1' as u32)));
        assert_eq!(parse_hotkey("alt+F1"), Some((0x1, 0x70)));
        assert_eq!(parse_hotkey("Ctrl+F24"), Some((0x2, 0x87)));
        assert_eq!(parse_hotkey("Ctrl+F25"), None);
        assert_eq!(parse_hotkey("Ctrl+F0"), None);
        assert_eq!(
            parse_hotkey("Ctrl+Alt+Shift+Win+z"),
            Some((0xF, 'Z' as u32))
        );
        // Modifiers only, or nothing.
        assert_eq!(parse_hotkey("Ctrl+Alt"), None);
        assert_eq!(parse_hotkey(""), None);
        // The last key wins.
        assert_eq!(parse_hotkey("Ctrl+A+B"), Some((0x2, 'B' as u32)));
    }

    // ── teaching data core & unified package integration ──

    fn instance(id: &str, package: &str, widget: &str) -> Instance {
        Instance {
            id: id.into(),
            package: package.into(),
            widget: widget.into(),
            monitor: "primary".into(),
            x: 0,
            y: 0,
            w: 4,
            h: 2,
            settings: Map::new(),
        }
    }

    #[test]
    fn resolve_package_handles_direct_and_legacy_fallback() {
        let unified = pkg(
            crate::data_core::TEACHING_PACKAGE,
            &[
                ("school-calendar", "教学周历"),
                ("countdown", "倒计时"),
                ("schedule", "课程表"),
                ("duty", "值日"),
                ("attendance", "考勤"),
                ("announcement", "班级公告"),
            ],
        );
        let legacy_sched = pkg(
            crate::data_core::LEGACY_SCHEDULE_PACKAGE,
            &[("schedule", "Schedule")],
        );

        // When legacy package is absent, legacy IDs resolve to unified package.
        let only_unified = [unified.clone()];
        assert_eq!(
            resolve_package_in(
                &only_unified,
                crate::data_core::LEGACY_CALENDAR_PACKAGE,
                "school-calendar",
            )
            .map(|p| p.manifest.id.as_str()),
            Some(crate::data_core::TEACHING_PACKAGE)
        );
        assert_eq!(
            resolve_package_in(
                &only_unified,
                crate::data_core::LEGACY_COUNTDOWN_PACKAGE,
                "countdown",
            )
            .map(|p| p.manifest.id.as_str()),
            Some(crate::data_core::TEACHING_PACKAGE)
        );
        assert_eq!(
            resolve_package_in(
                &only_unified,
                crate::data_core::LEGACY_SCHEDULE_PACKAGE,
                "schedule",
            )
            .map(|p| p.manifest.id.as_str()),
            Some(crate::data_core::TEACHING_PACKAGE)
        );

        // Direct match takes precedence if the legacy package is still installed.
        let both = [legacy_sched, unified.clone()];
        assert_eq!(
            resolve_package_in(&both, crate::data_core::LEGACY_SCHEDULE_PACKAGE, "schedule")
                .map(|p| p.manifest.id.as_str()),
            Some(crate::data_core::LEGACY_SCHEDULE_PACKAGE)
        );

        // Non-teaching or missing widgets do not fall back.
        assert!(resolve_package_in(&only_unified, "dev.other.pack", "clock").is_none());
        assert!(
            resolve_package_in(
                &only_unified,
                crate::data_core::LEGACY_CALENDAR_PACKAGE,
                "unknown",
            )
            .is_none()
        );
    }

    #[test]
    fn standby_never_uses_old_contents_or_a_sample_timetable() {
        use crate::campus::Presentation;
        use crate::data_core::{TEACHING_PACKAGE, TeachingData};
        for kind in [
            "school-calendar",
            "countdown",
            "schedule",
            "duty",
            "attendance",
            "announcement",
        ] {
            let mut entry = instance(kind, TEACHING_PACKAGE, kind);
            for key in [
                "roster",
                "firstWeekStart",
                "eventName",
                "targetDate",
                "dataJson",
                "_teaching",
                "_rollCall",
                "_dutySkip",
            ] {
                entry
                    .settings
                    .insert(key.into(), Value::String("旧班数据".into()));
            }
            entry
                .settings
                .insert("theme".into(), Value::String("dark".into()));
            let settings = initial_settings(None, &entry, &TeachingData::default(), "2026-12-14");
            assert!(!settings.contains("旧班数据"));
            let settings: Value = serde_json::from_str(&settings).unwrap();
            assert_eq!(settings["theme"], "dark");
            if kind == "schedule" {
                let raw = settings["dataJson"].as_str().unwrap();
                assert!(crate::schedule_manager::parse_error(raw).is_ok());
                assert!(
                    serde_json::from_str::<Value>(raw).unwrap()["odd"]["1"]
                        .as_array()
                        .unwrap()
                        .is_empty()
                );
            }
            assert_eq!(entry.settings["eventName"], "旧班数据");
            let mut p = Presentation::default();
            assert_eq!(waiting_message(&entry, &p, true), Some("等待配对"));
            p.bound = true;
            assert_eq!(waiting_message(&entry, &p, true), Some("等待首次同步"));
            p.replace = true;
            p.duty_unpublished = true;
            assert!(waiting_message(&entry, &p, true).is_some());
            p.expired = true;
            assert!(
                waiting_message(&entry, &p, true)
                    .unwrap()
                    .contains("已过期")
            );
            assert_eq!(
                waiting_message(&entry, &Presentation::default(), true),
                Some("等待配对")
            );
        }
        assert_eq!(
            waiting_message(
                &instance("clock", "demo", "clock"),
                &Presentation::default(),
                true
            ),
            None
        );
    }

    #[test]
    fn legacy_projection_covers_five_widgets_dedups_and_updates_on_day_rollover() {
        use crate::data_core::*;
        let unified = pkg(
            TEACHING_PACKAGE,
            &[
                ("school-calendar", "教学周历"),
                ("countdown", "倒计时"),
                ("schedule", "课程表"),
                ("duty", "值日"),
                ("attendance", "考勤"),
                ("announcement", "班级公告"),
            ],
        );
        let packages = [unified];
        let mut teaching = TeachingData {
            term: TermConfig {
                revision: 1,
                first_week_start: "2026-08-31".into(),
                last_week: 21,
                last_week_end: String::new(),
                fallback_current_week: 15,
            },
            duty: DutyConfig {
                revision: 1,
                mode: DutyMode::Rotation,
                groups: vec![
                    DutyGroup {
                        id: "g1".into(),
                        name: "第一组".into(),
                        slots: vec![],
                    },
                    DutyGroup {
                        id: "g2".into(),
                        name: "第二组".into(),
                        slots: vec![],
                    },
                ],
                rotation: DutyRotation {
                    group_order: vec!["g1".into(), "g2".into()],
                    start_date: "2026-12-14".into(),
                    cycle: RotationCycle::SchoolDay,
                    skip_weekends_and_holidays: true,
                    offset: 0,
                },
                ..Default::default()
            },
            attendance: AttendanceConfig {
                revision: 1,
                expected_count: 45,
                ..Default::default()
            },
            announcement: AnnouncementConfig {
                revision: 1,
                items: vec![AnnouncementItem {
                    id: "a1".into(),
                    title: "周一通知".into(),
                    body: "仅周一有效".into(),
                    pinned: false,
                    priority: AnnouncementPriority::Normal,
                    start_date: "2026-12-14".into(),
                    end_date: "2026-12-14".into(),
                    ..Default::default()
                }],
            },
            ..Default::default()
        };

        let cal = instance("cal1", TEACHING_PACKAGE, "school-calendar");
        let sched = instance("sched1", TEACHING_PACKAGE, "schedule");
        let duty = instance("duty1", TEACHING_PACKAGE, "duty");
        let att = instance("att1", TEACHING_PACKAGE, "attendance");
        let ann = instance("ann1", TEACHING_PACKAGE, "announcement");
        let cnt = instance("cnt1", TEACHING_PACKAGE, "countdown");

        // Legacy TeachingData did not project countdowns.
        assert!(teaching_sync_update(&packages, &cnt, &teaching, "2026-12-14", "").is_none());

        // Initial sync produces updates for all 5 teaching widgets.
        let cal_s = teaching_sync_update(&packages, &cal, &teaching, "2026-12-14", "").unwrap();
        let sched_s = teaching_sync_update(&packages, &sched, &teaching, "2026-12-14", "").unwrap();
        let duty_s = teaching_sync_update(&packages, &duty, &teaching, "2026-12-14", "").unwrap();
        let att_s = teaching_sync_update(&packages, &att, &teaching, "2026-12-14", "").unwrap();
        let ann_s = teaching_sync_update(&packages, &ann, &teaching, "2026-12-14", "").unwrap();

        // Same day & unchanged data -> deduped (no redundant QuickJS dispatch).
        assert!(teaching_sync_update(&packages, &cal, &teaching, "2026-12-14", &cal_s).is_none());
        assert!(
            teaching_sync_update(&packages, &sched, &teaching, "2026-12-14", &sched_s).is_none()
        );
        assert!(teaching_sync_update(&packages, &duty, &teaching, "2026-12-14", &duty_s).is_none());
        assert!(teaching_sync_update(&packages, &att, &teaching, "2026-12-14", &att_s).is_none());
        assert!(teaching_sync_update(&packages, &ann, &teaching, "2026-12-14", &ann_s).is_none());

        // Day rollover 2026-12-14 -> 2026-12-15 updates duty, attendance, and announcement.
        let duty_next =
            teaching_sync_update(&packages, &duty, &teaching, "2026-12-15", &duty_s).unwrap();
        let duty_v: Value = serde_json::from_str(&duty_next).unwrap();
        assert_eq!(duty_v["_teaching"]["today"]["groupName"], "第二组");

        let att_next =
            teaching_sync_update(&packages, &att, &teaching, "2026-12-15", &att_s).unwrap();
        let att_v: Value = serde_json::from_str(&att_next).unwrap();
        assert_eq!(att_v["_teaching"]["date"], "2026-12-15");

        let ann_next =
            teaching_sync_update(&packages, &ann, &teaching, "2026-12-15", &ann_s).unwrap();
        let ann_v: Value = serde_json::from_str(&ann_next).unwrap();
        assert_eq!(ann_v["_teaching"]["totalActive"], 0);

        // Week rollover 2026-12-14 -> 2026-12-21 updates school-calendar week.
        let cal_next =
            teaching_sync_update(&packages, &cal, &teaching, "2026-12-21", &cal_s).unwrap();
        let cal_v: Value = serde_json::from_str(&cal_next).unwrap();
        assert_eq!(cal_v["currentWeek"], 17);

        // TeachingData term change updates schedule as well.
        teaching.term.last_week = 22;
        let sched_next =
            teaching_sync_update(&packages, &sched, &teaching, "2026-12-15", &sched_s).unwrap();
        let sched_v: Value = serde_json::from_str(&sched_next).unwrap();
        assert_eq!(sched_v["lastWeek"], 22);
    }

    #[test]
    fn seed_layout_prefers_unified_teaching_package_with_legacy_fallback() {
        let unified = pkg(
            crate::data_core::TEACHING_PACKAGE,
            &[
                ("school-calendar", "教学周历"),
                ("countdown", "倒计时"),
                ("schedule", "课程表"),
            ],
        );
        let legacy_cal = pkg(
            crate::data_core::LEGACY_CALENDAR_PACKAGE,
            &[("school-calendar", "Calendar")],
        );
        let legacy_cnt = pkg(
            crate::data_core::LEGACY_COUNTDOWN_PACKAGE,
            &[("countdown", "Countdown")],
        );
        let legacy_sched = pkg(
            crate::data_core::LEGACY_SCHEDULE_PACKAGE,
            &[("schedule", "Schedule")],
        );

        let seeded_unified = seed_classroom_instances(&[
            legacy_cal.clone(),
            legacy_cnt.clone(),
            legacy_sched.clone(),
            unified,
        ]);
        assert_eq!(seeded_unified.len(), 3);
        assert!(
            seeded_unified
                .iter()
                .all(|i| i.package == crate::data_core::TEACHING_PACKAGE)
        );

        let seeded_legacy = seed_classroom_instances(&[legacy_cal, legacy_cnt, legacy_sched]);
        assert_eq!(seeded_legacy.len(), 3);
        assert_eq!(
            seeded_legacy[0].package,
            crate::data_core::LEGACY_CALENDAR_PACKAGE
        );
        assert_eq!(
            seeded_legacy[1].package,
            crate::data_core::LEGACY_COUNTDOWN_PACKAGE
        );
        assert_eq!(
            seeded_legacy[2].package,
            crate::data_core::LEGACY_SCHEDULE_PACKAGE
        );
    }

    #[test]
    fn migration_helpers_detect_legacy_gallery_and_core_widgets() {
        let mut prefs = vitrine_widgets::gallery::Prefs::default();
        assert!(!has_legacy_gallery_entries(&prefs));

        prefs.favourites.push(format!(
            "{}/school-calendar",
            crate::data_core::LEGACY_CALENDAR_PACKAGE
        ));
        assert!(has_legacy_gallery_entries(&prefs));

        let partial = pkg(
            crate::data_core::TEACHING_PACKAGE,
            &[("school-calendar", "教学周历"), ("countdown", "倒计时")],
        );
        assert!(!package_has_core_teaching_widgets(&partial));

        let full = pkg(
            crate::data_core::TEACHING_PACKAGE,
            &[
                ("school-calendar", "教学周历"),
                ("countdown", "倒计时"),
                ("schedule", "课程表"),
            ],
        );
        assert!(package_has_core_teaching_widgets(&full));
    }

    #[test]
    fn card_mode_predicates_and_tray_decor_cover_duty_skip_and_rankings() {
        let mut att = instance("att1", crate::data_core::TEACHING_PACKAGE, "attendance");
        assert!(!is_attendance_rank_mode(&att));
        att.settings
            .insert("registerMode".into(), Value::String("late_rank".into()));
        assert!(is_attendance_rank_mode(&att));
        att.settings
            .insert("registerMode".into(), Value::String("leave_rank".into()));
        assert!(is_attendance_rank_mode(&att));
        att.settings
            .insert("registerMode".into(), Value::String("late".into()));
        assert!(!is_attendance_rank_mode(&att));

        let mut duty = instance("duty1", crate::data_core::TEACHING_PACKAGE, "duty");
        assert!(is_duty_today_mode(&duty));
        duty.settings
            .insert("displayMode".into(), Value::String("today".into()));
        assert!(is_duty_today_mode(&duty));
        duty.settings
            .insert("displayMode".into(), Value::String("skip_rank".into()));
        assert!(!is_duty_today_mode(&duty));

        assert_eq!(menu_decor(97).icon, Some('\u{E70F}'));
    }
}
