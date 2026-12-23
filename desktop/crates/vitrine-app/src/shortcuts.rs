//! Local launch targets. Only a validated host mutation can update the protected
//! layout field. QuickJS receives visual data and opaque slot indices only.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};
use vitrine_widgets::layout::{Instance, Layout};
use windows::{
    Win32::{
        Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, GetDriveTypeW},
        System::SystemInformation::GetWindowsDirectoryW,
        UI::WindowsAndMessaging::{MB_ICONINFORMATION, MB_OK, MessageBoxW},
    },
    core::{HSTRING, w},
};

const KEY: &str = "_localShortcutsV1";
const LIMIT: usize = 12;
const MISSING: &str = "目标已移动或不可用，请在组件设置中重新添加。";
const LOCAL: &str = "请选择本机磁盘上的文件夹或 .exe 程序。";
const INVALID: &str = "快捷方式数据不可用，请移除此组件并重新添加。";

// A wedged shell extension or an unattended modal dialog must consume at
// most one permit. Never enqueue latent clicks or wait on the desktop STA.
pub(crate) struct WorkLimit {
    active: AtomicUsize,
    max: usize,
}

pub(crate) struct Permit(&'static WorkLimit);

impl WorkLimit {
    pub(crate) const fn new(max: usize) -> Self {
        Self {
            active: AtomicUsize::new(0),
            max,
        }
    }

    pub(crate) fn busy(&self) -> bool {
        self.active.load(Ordering::Relaxed) >= self.max
    }

    pub(crate) fn try_begin(&'static self) -> Option<Permit> {
        let mut active = self.active.load(Ordering::Relaxed);
        while active < self.max {
            match self.active.compare_exchange(
                active,
                active + 1,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => return Some(Permit(self)),
                Err(latest) => active = latest,
            }
        }
        None
    }

    pub(crate) fn try_run(
        &'static self,
        name: &'static str,
        work: impl FnOnce() + Send + 'static,
    ) -> Option<std::thread::JoinHandle<()>> {
        let permit = self.try_begin()?;
        std::thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                let _permit = permit;
                work();
            })
            .ok()
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::Relaxed);
    }
}

// Keep one launch available even if a different application is unresponsive.
static LAUNCHES: WorkLimit = WorkLimit::new(2);

pub fn is_card(i: &Instance) -> bool {
    i.package == crate::data_core::TEACHING_PACKAGE && i.widget == "shortcuts"
}

#[derive(Serialize, Deserialize)]
pub enum Action {
    Add { path: String, folder: bool },
    Website { address: String, name: String },
    Computer,
    Recycle,
    Rename(usize, String),
    Edit(usize, String, String),
    MoveUp(usize),
    Remove(usize),
}

#[derive(Serialize, Deserialize)]
pub struct Change {
    pub instance: String,
    pub expected: Option<String>,
    pub action: Action,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum Special {
    Computer,
    Recycle,
    Website,
}

#[derive(Serialize, Deserialize)]
pub struct Item {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    special: Option<Special>,
    pub path: String,
    pub label: String,
    pub folder: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub glyph: String,
    stamp: Option<(u64, u64, u64)>,
}

const INVALID_WEB: &str = "请输入完整的 HTTPS 网址，不含账号、密码、空格或引号。";

fn website(raw: &str) -> Result<url::Url, String> {
    let raw = raw.trim();
    let authority = raw
        .get(8..)
        .unwrap_or_default()
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    if raw.len() > 2048
        || !raw
            .get(..8)
            .is_some_and(|p| p.eq_ignore_ascii_case("https://"))
        || authority.is_empty()
        || authority.contains('@')
        || raw.contains(['\\', '"', '<', '>'])
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(INVALID_WEB.into());
    }
    let url = url::Url::parse(raw).map_err(|_| INVALID_WEB)?;
    if url.scheme() != "https"
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 2048
    {
        return Err(INVALID_WEB.into());
    }
    Ok(url)
}

impl Item {
    fn special(kind: Special, path: String, name: &str) -> Result<Self, String> {
        Ok(Self {
            special: Some(kind),
            path,
            folder: false,
            stamp: None,
            label: label(name)?,
            glyph: String::new(),
        })
    }

    pub fn kind(&self) -> &'static str {
        match self.special {
            Some(Special::Computer) => "computer",
            Some(Special::Recycle) => "recycle",
            Some(Special::Website) => "web",
            None if self.folder => "folder",
            None => "app",
        }
    }

    pub fn can_mark(&self) -> bool {
        matches!(self.kind(), "folder" | "web")
    }

    // A renamed folder, local path or website must never become a recycle target.
    pub(crate) fn is_recycle_bin(&self) -> bool {
        self.special == Some(Special::Recycle)
            && !self.folder
            && self.path.is_empty()
            && self.stamp.is_none()
    }

    pub fn description(&self) -> &str {
        match self.special {
            Some(Special::Computer) => "此电脑",
            Some(Special::Recycle) => "回收站",
            _ => &self.path,
        }
    }

    // The shell only sees one of two fixed identifiers or a validated URL.
    // Never pass an IPC field as an arbitrary shell command or argument.
    fn shell_target(&self) -> Result<Option<String>, String> {
        if self.special.is_some() && (self.folder || self.stamp.is_some()) {
            return Err(INVALID.into());
        }
        Ok(match self.special {
            None => None,
            Some(Special::Computer) => Some("shell:MyComputerFolder".into()),
            Some(Special::Recycle) => Some("shell:RecycleBinFolder".into()),
            Some(Special::Website) => Some(website(&self.path)?.to_string()),
        })
    }
}

#[derive(Serialize, Deserialize)]
struct Record {
    instance: String,
    items: Vec<Item>,
}

pub fn revision(i: &Instance) -> Option<String> {
    i.settings.get(KEY)?.as_str().map(String::from)
}

pub fn read(i: &Instance) -> Result<Vec<Item>, String> {
    if !is_card(i) {
        return Err(INVALID.into());
    }
    let Some(value) = i.settings.get(KEY) else {
        return Ok(vec![]);
    };
    let encrypted = STANDARD
        .decode(
            value
                .as_str()
                .filter(|s| s.len() <= 131072)
                .ok_or(INVALID)?,
        )
        .map_err(|_| INVALID)?;
    let bytes = crate::campus::dpapi(&encrypted, false)?;
    let record: Record = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    if record.instance != i.id
        || record.items.len() > LIMIT
        || record.items.iter().any(|v| v.special.is_some() && v.folder)
    {
        return Err(INVALID.into());
    }
    Ok(record.items)
}

pub fn project(i: &Instance, settings: &mut Map<String, Value>) {
    if !is_card(i) {
        return;
    }
    settings.remove(KEY);
    let items = read(i).unwrap_or_default();
    let display: Vec<_> = items
        .iter()
        .enumerate()
        .map(|(slot, item)| {
            let mut tile = json!({
                "id":slot.to_string(),"label":item.label,"kind":item.kind()
            });
            if item.can_mark() && !item.glyph.is_empty() {
                tile["glyph"] = Value::String(item.glyph.clone());
            }
            if item.kind() == "app"
                && check(&item.path, false).ok() == Some(item.stamp)
                && let Some(icon) = app_icon(&item.path)
            {
                tile["icon"] = Value::String(icon);
            }
            tile
        })
        .collect();
    settings.insert("_shortcuts".into(), Value::Array(display));
}

// Use only the local executable's icon resource. No temporary files or
// shell handlers. Failure falls back to the SDK's native application glyph.
fn app_icon(path: &str) -> Option<String> {
    use windows::Win32::{
        Graphics::Imaging::{
            CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
            WICConvertBitmapSource,
        },
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::{
            Shell::SHDefExtractIconW,
            WindowsAndMessaging::{DestroyIcon, HICON},
        },
    };
    unsafe {
        let wic: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()?;
        let mut icon = HICON::default();
        SHDefExtractIconW(&HSTRING::from(path), 0, 0, Some(&mut icon), None, 64)
            .ok()
            .ok()?;
        if icon.0.is_null() {
            return None;
        }
        let bitmap = wic.CreateBitmapFromHICON(icon);
        let _ = DestroyIcon(icon);
        let source = WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &bitmap.ok()?).ok()?;
        let (mut w, mut h) = (0, 0);
        source.GetSize(&mut w, &mut h).ok()?;
        if !(1..=64).contains(&w) || !(1..=64).contains(&h) {
            return None;
        }
        let mut pixels = vec![0; (w * h * 4) as usize];
        source
            .CopyPixels(std::ptr::null(), w * 4, &mut pixels)
            .ok()?;
        let mut png = Vec::new();
        vitrine_render::compose::write_png_to(&mut png, w, h, &pixels).ok()?;
        Some(format!("data:image/png;base64,{}", STANDARD.encode(&png)))
    }
}

// Reject shell syntax, UNC including mapped network drives, and device paths.
// A junction or symlink in any parent could redirect a previously local target.
pub(crate) fn local_name(path: &str, folder: bool) -> bool {
    let b = path.as_bytes();
    b.len() >= 3
        && b.len() <= 2048
        && b[0].is_ascii_alphabetic()
        && &b[1..3] == b":\\"
        && !path.chars().any(char::is_control)
        && !path[3..].contains(['/', ':', '"', '<', '>', '|', '*', '?'])
        && (path.len() == 3
            || path[3..]
                .split('\\')
                .all(|part| !part.is_empty() && !part.ends_with(['.', ' '])))
        && (folder
            || Path::new(path)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
}

pub(crate) fn check(path: &str, folder: bool) -> Result<Option<(u64, u64, u64)>, String> {
    if !local_name(path, folder) || unsafe { GetDriveTypeW(&HSTRING::from(&path[..3])) } != 3 {
        return Err(LOCAL.into());
    }
    let file = Path::new(path);
    let mut chain = file.ancestors().collect::<Vec<_>>();
    chain.reverse();
    for part in chain {
        let meta = part.symlink_metadata().map_err(|_| MISSING)?;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(LOCAL.into());
        }
        if part == file {
            if folder && meta.is_dir() {
                return Ok(None);
            }
            if !folder && meta.is_file() {
                return Ok(Some((
                    meta.creation_time(),
                    meta.last_write_time(),
                    meta.file_size(),
                )));
            }
        }
    }
    Err(LOCAL.into())
}

fn label(s: &str) -> Result<String, String> {
    let s = s.trim();
    if s.is_empty() || s.chars().count() > 24 || s.chars().any(char::is_control) {
        return Err("请输入 1 至 24 个字符的名称。".into());
    }
    Ok(s.into())
}

fn edit(item: &mut Item, name: &str, glyph: &str) -> Result<(), String> {
    let glyph = glyph.trim();
    if !glyph.is_empty() && !item.can_mark() {
        return Err("仅文件夹和网页可以设置文字图标。".into());
    }
    if glyph.chars().count() > 4 || !glyph.chars().all(char::is_alphanumeric) {
        return Err("文字图标可填 1 至 4 个汉字、字母或数字，留空恢复默认图标。".into());
    }
    item.label = label(name)?;
    item.glyph = glyph.into();
    Ok(())
}

pub fn save(path: &Path, change: Change) -> Result<(), String> {
    let mut layout = Layout::load(path).map_err(|e| e.to_string())?;
    let i = layout
        .instances
        .iter_mut()
        .find(|i| i.id == change.instance && is_card(i))
        .ok_or(INVALID)?;
    if revision(i) != change.expected {
        return Err("快捷方式已更改，请重新打开设置。".into());
    }
    let mut items = read(i)?;
    let add = |items: &mut Vec<Item>, item: Item| -> Result<(), String> {
        if items.len() >= LIMIT {
            return Err("最多添加 12 个快捷方式。".into());
        }
        if items.iter().any(|v| match item.special {
            None => v.special.is_none() && v.path.eq_ignore_ascii_case(&item.path),
            Some(Special::Website) => v.special == item.special && v.path == item.path,
            _ => v.special == item.special,
        }) {
            return Err("已添加这个快捷方式。".into());
        }
        items.push(item);
        Ok(())
    };
    match change.action {
        Action::Computer => add(
            &mut items,
            Item::special(Special::Computer, String::new(), "此电脑")?,
        )?,
        Action::Recycle => add(
            &mut items,
            Item::special(Special::Recycle, String::new(), "回收站")?,
        )?,
        Action::Website { address, name } => {
            let url = website(&address)?;
            let name = if name.trim().is_empty() {
                url.host_str()
                    .ok_or(INVALID_WEB)?
                    .chars()
                    .take(24)
                    .collect()
            } else {
                name
            };
            add(
                &mut items,
                Item::special(Special::Website, url.to_string(), &name)?,
            )?;
        }
        Action::Add { path, folder } => {
            let stamp = check(&path, folder)?;
            let p = Path::new(&path);
            let name = if folder { p.file_name() } else { p.file_stem() }
                .and_then(|n| n.to_str())
                .unwrap_or(&path);
            let label = label(&name.chars().take(24).collect::<String>())?;
            add(
                &mut items,
                Item {
                    special: None,
                    path,
                    folder,
                    label,
                    glyph: String::new(),
                    stamp,
                },
            )?;
        }
        Action::Rename(n, name) => items.get_mut(n).ok_or(INVALID)?.label = label(&name)?,
        Action::Edit(n, name, glyph) => edit(items.get_mut(n).ok_or(INVALID)?, &name, &glyph)?,
        Action::Remove(n) if n < items.len() => {
            items.remove(n);
        }
        Action::MoveUp(n) if n > 0 && n < items.len() => items.swap(n, n - 1),
        _ => return Err(INVALID.into()),
    }
    if items.is_empty() {
        i.settings.remove(KEY);
    } else {
        let plain = serde_json::to_vec(&Record {
            instance: i.id.clone(),
            items,
        })
        .map_err(|_| INVALID)?;
        let bytes = crate::campus::dpapi(&plain, true)?;
        let encoded = STANDARD.encode(&*bytes);
        if encoded.len() > 131072 {
            return Err("快捷方式总长度超限，请缩短网址后重试。".into());
        }
        i.settings.insert(KEY.into(), Value::String(encoded));
    }
    layout.save(path).map_err(|e| e.to_string())
}

fn current(entry: &Instance, layout: &Layout) -> bool {
    // If a settings commit has not reached the rendered card yet, fail closed.
    layout
        .instance(&entry.id)
        .is_some_and(|i| is_card(i) && i.settings.get(KEY) == entry.settings.get(KEY))
}

fn launch(entry: &Instance, slot: usize, clicked: Instant) -> Result<(), String> {
    let items = read(entry)?;
    let item = items.get(slot).ok_or(INVALID)?;
    // Reconfirm after potentially slow DPAPI, COM setup or local path validation.
    // A desktop click is a public action and must not extend the admin session.
    let validate = || -> Result<(), String> {
        if !crate::security::shortcuts_configured()
            || !Layout::load(&vitrine_widgets::paths::layout_path())
                .is_ok_and(|l| current(entry, &l))
            || clicked.elapsed() > Duration::from_secs(5)
        {
            return Err("快捷方式暂时不可用，请重试。".into());
        }
        Ok(())
    };
    if let Some(target) = item.shell_target()? {
        return crate::shellapi::open_checked(&target, validate);
    }
    let mut cmd = command(item)?;
    validate()?;
    cmd.spawn()
        .map(drop)
        .map_err(|_| "打开失败，请检查文件是否可用以及访问权限。".into())
}

fn command(item: &Item) -> Result<Command, String> {
    if check(&item.path, item.folder)? != item.stamp {
        return Err("程序已更新，请在设置中重新添加后再打开。".into());
    }
    // Neither scripts nor arbitrary command arguments are accepted.
    let cmd = if item.folder {
        let mut buf = [0u16; 260];
        let n = unsafe { GetWindowsDirectoryW(Some(&mut buf)) } as usize;
        if n == 0 || n >= buf.len() {
            return Err(MISSING.into());
        }
        let mut c = Command::new(
            PathBuf::from(String::from_utf16(&buf[..n]).map_err(|_| MISSING)?).join("explorer.exe"),
        );
        c.arg(&item.path);
        c
    } else {
        Command::new(&item.path)
    };
    Ok(cmd)
}

pub fn open(entry: &Instance, slot: usize) {
    if !is_card(entry) || slot >= LIMIT {
        return;
    }
    let clicked = Instant::now();
    let entry = entry.clone();
    let _ = LAUNCHES.try_run("shortcut-open", move || {
        if let Err(reason) = launch(&entry, slot, clicked) {
            unsafe {
                let _ = MessageBoxW(
                    None,
                    &HSTRING::from(reason.as_str()),
                    w!("ClassWidget · 快捷方式"),
                    MB_ICONINFORMATION | MB_OK,
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocked_launch_does_not_run_on_the_caller_or_queue_later_clicks() {
        static LIMIT: WorkLimit = WorkLimit::new(2);
        let caller = std::thread::current().id();
        let mut running = Vec::new();
        for _ in 0..2 {
            let (tx, rx) = std::sync::mpsc::channel();
            let job = LIMIT
                .try_run("blocked-launch", move || {
                    assert_ne!(std::thread::current().id(), caller);
                    rx.recv_timeout(Duration::from_secs(10)).unwrap();
                })
                .unwrap();
            running.push((tx, job));
        }
        assert!(LIMIT.busy());
        assert!(
            LIMIT
                .try_run("overflow", || panic!("queued stale click"))
                .is_none()
        );
        for (tx, job) in running {
            tx.send(()).unwrap();
            job.join().unwrap();
        }
        assert!(!LIMIT.busy());
        LIMIT.try_run("recovered", || {}).unwrap().join().unwrap();
    }

    #[test]
    fn asynchronous_launch_rejects_replaced_or_removed_slots() {
        let mut layout: Layout = serde_json::from_value(json!({"instances":[{
            "id":"card","package":"dev.classwidget.teaching","widget":"shortcuts",
            "monitor":"primary","x":0,"y":0,"w":4,"h":4,
            "settings":{"_localShortcutsV1":"first"}
        }]}))
        .unwrap();
        let rendered = layout.instances[0].clone();
        assert!(current(&rendered, &layout));
        layout.instances[0]
            .settings
            .insert(KEY.into(), json!("second"));
        assert!(!current(&rendered, &layout));
        layout.instances.clear();
        assert!(!current(&rendered, &layout));
    }

    #[test]
    fn folder_glyph_edits_preserve_the_target_and_read_legacy_rows() {
        let mut item: Item = serde_json::from_value(json!({
            "path": r"C:\资料", "label": "资料", "folder": true
        }))
        .unwrap();
        assert!(item.glyph.is_empty());
        for glyph in ["语", "生物", "七年级", "语文课件", "A1", ""] {
            edit(&mut item, "语文", glyph).unwrap();
            assert_eq!(item.glyph, glyph);
            assert_eq!(item.path, r"C:\资料");
        }
        for glyph in ["语文课件夹", "语 文", "语\n文", "语/文"] {
            assert!(edit(&mut item, "失败", glyph).is_err());
            assert_eq!(item.label, "语文");
        }
        item.folder = false;
        assert!(edit(&mut item, "程序", "软").is_err());
        edit(&mut item, "程序", "").unwrap();
        assert_eq!(item.label, "程序");
    }

    #[test]
    fn configured_web_and_windows_spaces_never_accept_a_shell_command() {
        for value in [
            "",
            "http://example.org",
            "file:///test",
            "shell:Downloads",
            "javascript:alert(1)",
            "https:example.org",
            "https:///file",
            "https://me:pw@example.org",
            "https://@example.org",
            "https://example.org/\"/x",
            "https://example.org/\nabc",
            "https://example.org\\test",
            "https://example.org:99999",
        ] {
            assert!(website(value).is_err(), "{value}");
        }
        let url = website("HTTPS://ExAmple.org:443/Homework?subject=物理#test").unwrap();
        let mut item = Item::special(Special::Website, url.to_string(), "物理").unwrap();
        assert_eq!(
            item.shell_target().unwrap().unwrap(),
            "https://example.org/Homework?subject=%E7%89%A9%E7%90%86#test"
        );
        edit(&mut item, "专训", "答").unwrap();
        assert!(!item.folder);
        item.path = "shell:Downloads".into();
        assert!(item.shell_target().is_err());
        for (space, target) in [
            (Special::Computer, "shell:MyComputerFolder"),
            (Special::Recycle, "shell:RecycleBinFolder"),
        ] {
            item.special = Some(space);
            assert_eq!(item.shell_target().unwrap().as_deref(), Some(target));
            assert!(edit(&mut item, "系统", "机").is_err());
            assert!(!item.folder);
        }
    }

    #[test]
    fn strict_local_targets_and_labels_only() {
        for path in [
            r"\\share\file.exe",
            r"\\?\C:\w.exe",
            r"\no-drive.exe",
            r"..\x.exe",
            r"C:\a\..\x.exe",
            r"C:\p.cmd",
            r"C:\p.lnk",
            r"C:\p.exe --open",
            r"C:\foo:stream.exe",
            r"C:\p.bat",
            r"C:\path\..\a",
            r"https://school.example",
        ] {
            assert!(!local_name(path, false), "{path}");
        }
        assert!(local_name(r"C:\Program Files\工具.EXE", false));
        assert!(local_name(r"D:\课堂资料\七年级 & 数学", true));
        assert!(label(" \t ").is_err());
        assert!(label("一\n二").is_err());
        assert!(label(&"名".repeat(25)).is_err());
        assert_eq!(label("  语文  ").unwrap(), "语文");
    }

    #[test]
    fn launch_uses_an_executable_without_arguments_or_a_folder_as_one_argument() {
        let exe = std::env::current_exe().unwrap();
        let path = exe
            .to_str()
            .unwrap()
            .trim_start_matches(r"\\?\")
            .to_string();
        let mut app = Item {
            special: None,
            stamp: check(&path, false).unwrap(),
            path,
            folder: false,
            label: "工具".into(),
            glyph: String::new(),
        };
        let cmd = command(&app).unwrap();
        assert_eq!(cmd.get_args().count(), 0);
        assert_eq!(cmd.get_program(), std::ffi::OsStr::new(&app.path));
        app.stamp = None;
        assert!(command(&app).is_err());
        let folder = Item {
            path: Path::new(&app.path)
                .parent()
                .unwrap()
                .to_string_lossy()
                .into_owned(),
            folder: true,
            ..app
        };
        let cmd = command(&folder).unwrap();
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            vec![std::ffi::OsStr::new(&folder.path)]
        );
        assert!(Path::new(cmd.get_program()).ends_with("explorer.exe"));
        // Read an actual local executable resource without launching it.
        unsafe {
            use windows::Win32::System::Com::{
                COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize,
            };
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            let icon = app_icon(cmd.get_program().to_str().unwrap());
            CoUninitialize();
            let png = vitrine_render::image::decode_data_uri(&icon.unwrap()).unwrap();
            assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        }
    }
}
