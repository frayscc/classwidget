//! OLE file drops for the bundled launcher only. The widget itself lives below
//! Explorer's icon view, so it can never be the shell's drop target. Arm one
//! child above DefView during an external left drag over a folder or recycle bin.
//! Nothing is registered on Explorer's windows or on the rest of the desktop.
mod recycle;
use super::{Event, Live, RUNTIME, Runtime, wake};
use crate::{security, shortcuts};
use std::{
    cell::Cell, os::windows::fs::MetadataExt, path::Path, sync::mpsc::Sender, time::Instant,
};
use vitrine_desktop::{shell, window};
use vitrine_render::{layout::Laid, scene::NodeId};
use vitrine_widgets::{
    layout::{Instance, Layout},
    paths,
};
use windows::{
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, POINT, POINTL, RECT},
        Storage::FileSystem::{
            CopyFileW, FILE_ATTRIBUTE_REPARSE_POINT, GetDriveTypeW, MOVEFILE_COPY_ALLOWED,
            MoveFileExW,
        },
        System::{
            Com::{DVASPECT_CONTENT, FORMATETC, IDataObject, TYMED_HGLOBAL},
            Ole::{
                CF_HDROP, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_MOVE, DROPEFFECT_NONE,
                IDropTarget, IDropTarget_Impl, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop,
            },
            SystemServices::MODIFIERKEYS_FLAGS,
        },
        UI::{
            Controls::{
                TASKDIALOG_BUTTON, TASKDIALOGCONFIG, TDCBF_CANCEL_BUTTON,
                TDF_ALLOW_DIALOG_CANCELLATION, TDF_USE_COMMAND_LINKS, TaskDialogIndirect,
            },
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
            Shell::{DragQueryFileW, HDROP},
            WindowsAndMessaging::*,
        },
    },
    core::{HSTRING, PCWSTR, Ref, implement, w},
};

const CLASS: PCWSTR = w!("ClassWidgetFolderDrop");
const TITLE: PCWSTR = w!("ClassWidget · 快捷方式");
const LIMIT: usize = 256;
// The same permit travels from Drop through confirmation, the host event,
// and the last file operation. A second drag cannot accumulate dialogs.
static TRANSFERS: shortcuts::WorkLimit = shortcuts::WorkLimit::new(1);
const STALE: &str = "快捷方式或文件已变化，操作已取消。请重新拖入。";
const INVALID: &str = "请拖入本机或 U 盘上的普通文件，不能拖入目录、链接或网络文件。";

fn active(rt: &Runtime, live: &Live) -> bool {
    !rt.paused()
        && rt.edit.is_none()
        && rt.edit_closing.is_none()
        && live.window.is_some()
        && live.anim.is_none()
        && !live.appear
        && live.inst.failed.is_none()
        && live.inst.widget.interactive
        && live.inst.package_id == live.entry.package
        && live.inst.widget.id == live.entry.widget
        && live.inst.widget.permissions.is_empty()
        && shortcuts::is_card(&live.entry)
        && security::shortcuts_configured_now()
}

fn node_box(tree: &Laid, node: NodeId) -> Option<&Laid> {
    if tree.id == node {
        Some(tree)
    } else {
        tree.children.iter().find_map(|c| node_box(c, node))
    }
}

fn hit(live: &Live, pt: POINT) -> Option<(usize, RECT)> {
    let renderer = &live.inst.renderer;
    let s = live.scale;
    let origin = live.screen;
    let node = renderer.hit_test(
        (pt.x - origin.left) as f32 / s,
        (pt.y - origin.top) as f32 / s,
    )?;
    let slot = renderer
        .scene
        .node(node)?
        .attr("dataShortcutId")?
        .as_str()?
        .parse()
        .ok()?;
    let rect = node_box(renderer.layout_tree()?, node)?.rect;
    // Round in the same direction as hit_test's [start, end) pixel edges.
    Some((
        slot,
        RECT {
            left: origin.left + (rect.x * s).ceil() as i32,
            top: origin.top + (rect.y * s).ceil() as i32,
            right: origin
                .right
                .min(origin.left + ((rect.x + rect.w) * s).ceil() as i32),
            bottom: origin
                .bottom
                .min(origin.top + ((rect.y + rect.h) * s).ceil() as i32),
        },
    ))
}

fn inside(r: RECT, p: POINT) -> bool {
    (r.left..r.right).contains(&p.x) && (r.top..r.bottom).contains(&p.y)
}

// Keep the part containing the pointer. Never cover a desktop icon, even
// when a tile and an Explorer icon partially overlap.
fn clip(mut r: RECT, p: POINT, icons: &[RECT]) -> Option<RECT> {
    for icon in icons {
        if icon.right <= r.left
            || icon.left >= r.right
            || icon.bottom <= r.top
            || icon.top >= r.bottom
        {
            continue;
        }
        if p.x < icon.left {
            r.right = icon.left;
        } else if p.x >= icon.right {
            r.left = icon.right;
        } else if p.y < icon.top {
            r.bottom = icon.top;
        } else if p.y >= icon.bottom {
            r.top = icon.bottom;
        } else {
            return None;
        }
    }
    inside(r, p).then_some(r)
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum DropSite {
    Folder,
    RecycleBin,
}

impl DropSite {
    // Selection hints come from the already-rendered host projection. Decrypt
    // and verify the authoritative slot on the worker before showing a dialog.
    fn projected(settings: &str, slot: usize) -> Option<Self> {
        #[derive(serde::Deserialize)]
        struct Tile<'a> {
            id: &'a str,
            kind: &'a str,
        }
        #[derive(serde::Deserialize)]
        struct Projection<'a> {
            #[serde(borrow, rename = "_shortcuts")]
            tiles: Vec<Tile<'a>>,
        }
        let projection: Projection<'_> = serde_json::from_str(settings).ok()?;
        let tile = projection.tiles.get(slot)?;
        if tile.id.parse::<usize>().ok()? != slot {
            return None;
        }
        match tile.kind {
            "folder" => Some(Self::Folder),
            "recycle" => Some(Self::RecycleBin),
            _ => None,
        }
    }

    fn from_item(item: &shortcuts::Item) -> Option<Self> {
        if item.is_recycle_bin() {
            Some(Self::RecycleBin)
        } else if item.folder {
            Some(Self::Folder)
        } else {
            None
        }
    }

    fn allowed(&self, can_move: bool) -> bool {
        can_move || matches!(self, Self::Folder)
    }
}

#[derive(Clone)]
struct Destination {
    entry: Instance,
    key: u32,
    slot: usize,
    site: DropSite,
}

impl Destination {
    fn valid(&self, rt: &Runtime, pt: POINT) -> bool {
        rt.widgets
            .iter()
            .find(|l| l.key == self.key)
            .is_some_and(|l| {
                l.entry == self.entry
                    && active(rt, l)
                    && hit(l, pt).is_some_and(|(n, _)| n == self.slot)
            })
            && rt
                .routing
                .try_read()
                .is_ok_and(|r| !r.suspended && !r.icons.hit(pt))
    }

    fn current(&self, layout: &Path) -> bool {
        self.checked_item(layout).is_some()
    }

    fn checked_item(&self, layout: &Path) -> Option<shortcuts::Item> {
        let item = shortcuts::read(&self.entry)
            .ok()?
            .into_iter()
            .nth(self.slot)?;
        if DropSite::from_item(&item)? != self.site
            || (self.site == DropSite::Folder && shortcuts::check(&item.path, true).is_err())
            || Layout::load(layout).ok()?.instance(&self.entry.id) != Some(&self.entry)
        {
            return None;
        }
        Some(item)
    }
}

pub(super) struct Tile {
    hwnd: HWND,
    destination: Destination,
    released: Option<Instant>,
}

impl Drop for Tile {
    fn drop(&mut self) {
        unsafe {
            let _ = RevokeDragDrop(self.hwnd);
            let _ = DestroyWindow(self.hwnd);
        }
    }
}

unsafe extern "system" fn drop_proc(
    hwnd: HWND,
    msg: u32,
    w: windows::Win32::Foundation::WPARAM,
    l: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    unsafe { DefWindowProcW(hwnd, msg, w, l) }
}

fn held() -> bool {
    unsafe { GetAsyncKeyState(VK_LBUTTON.0.into()) < 0 }
}

pub(super) fn arm(rt: &mut Runtime, i: usize, pt: POINT) {
    let live = &rt.widgets[i];
    if !held() || live.pressed.is_some() || !active(rt, live) {
        return;
    }
    let Some((slot, rect)) = hit(live, pt) else {
        return;
    };
    if rt
        .drop_tile
        .as_ref()
        .is_some_and(|t| t.destination.key == live.key && t.destination.slot == slot)
    {
        return;
    }
    let Some(screen) = rt
        .routing
        .try_read()
        .ok()
        .and_then(|r| clip(rect, pt, r.icons.visible_rects()))
    else {
        return;
    };
    let Some(site) = DropSite::projected(&live.last_settings, slot) else {
        return;
    };
    let Some(layer) = rt.layer else {
        return;
    };
    let destination = Destination {
        entry: live.entry.clone(),
        key: live.key,
        slot,
        site,
    };
    let target: IDropTarget = Receiver {
        accepts: Cell::new(false),
        can_move: Cell::new(false),
        destination: destination.clone(),
        tx: rt.tx.clone(),
        host: rt.host.0 as isize,
    }
    .into();
    rt.drop_tile = None;
    // A child of the icon view's parent stays underneath all application
    // windows in both WorkerW and Progman layouts. Never use HWND_TOPMOST.
    unsafe {
        let Ok(parent) = GetParent(layer.def_view) else {
            return;
        };

        rt.drop_tile = install(rt.hinst, parent, screen, destination, &target);
    }
}

fn install(
    hinst: HINSTANCE,
    parent: HWND,
    screen: RECT,
    destination: Destination,
    target: &IDropTarget,
) -> Option<Tile> {
    unsafe {
        let r = shell::screen_to_parent(parent, screen);
        if window::register_class(hinst, CLASS, drop_proc).is_err() {
            return None;
        }
        let Ok(hwnd) = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_LAYERED,
            CLASS,
            PCWSTR::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            r.left,
            r.top,
            r.right - r.left,
            r.bottom - r.top,
            Some(parent),
            None,
            Some(hinst),
            None,
        ) else {
            return None;
        };
        let tile = Tile {
            hwnd,
            destination,
            released: None,
        };
        if SetLayeredWindowAttributes(hwnd, COLORREF(0), 1, LWA_ALPHA).is_ok()
            && RegisterDragDrop(hwnd, target).is_ok()
            && SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_SHOWWINDOW | SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
            .is_ok()
        {
            return Some(tile);
        }
        None
    }
}

pub(super) fn poll(rt: &mut Runtime, timeout: &mut u32) {
    let Some(tile) = &rt.drop_tile else {
        return;
    };
    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt).is_err() || WindowFromPoint(pt) != tile.hwnd }
        || !tile.destination.valid(rt, pt)
    {
        rt.drop_tile = None;
        return;
    }
    if let Some(tile) = &mut rt.drop_tile
        // Let Explorer dispatch Drop after the mouse-up before revocation.
        && !held()
            && tile
                .released
                .get_or_insert_with(Instant::now)
                .elapsed()
                .as_millis()
                >= 180
    {
        rt.drop_tile = None;
    }
    *timeout = (*timeout).min(25);
}

fn format() -> FORMATETC {
    FORMATETC {
        cfFormat: CF_HDROP.0,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    }
}

fn read_files(h: HDROP) -> Option<Vec<String>> {
    if h.0.is_null() {
        return None;
    }
    let count = unsafe { DragQueryFileW(h, u32::MAX, None) };
    if !(1..=LIMIT as u32).contains(&count) {
        return None;
    }
    (0..count)
        .map(|i| unsafe {
            let n = DragQueryFileW(h, i, None);
            if !(1..=2048).contains(&n) {
                return None;
            }
            let mut buf = vec![0; n as usize + 1];
            if DragQueryFileW(h, i, Some(&mut buf)) != n {
                return None;
            }
            String::from_utf16(&buf[..n as usize]).ok()
        })
        .collect()
}

#[implement(IDropTarget)]
struct Receiver {
    accepts: Cell<bool>,
    can_move: Cell<bool>,
    destination: Destination,
    tx: Sender<Event>,
    host: isize,
}

impl IDropTarget_Impl for Receiver_Impl {
    fn DragEnter(
        &self,
        data: Ref<IDataObject>,
        keys: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows_core::Result<()> {
        self.accepts.set(
            !TRANSFERS.busy()
                && data
                    .as_ref()
                    .is_some_and(|d| unsafe { d.QueryGetData(&format()).is_ok() }),
        );
        self.can_move
            .set(unsafe { (*effect).contains(DROPEFFECT_MOVE) });
        self.DragOver(keys, pt, effect)
    }

    fn DragOver(
        &self,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows_core::Result<()> {
        unsafe {
            *effect = if !TRANSFERS.busy()
                && self.accepts.get()
                && self.destination.site.allowed(self.can_move.get())
                && (*effect).contains(DROPEFFECT_COPY)
            {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            };
        }
        Ok(())
    }

    fn DragLeave(&self) -> windows_core::Result<()> {
        self.accepts.set(false);
        Ok(())
    }

    fn Drop(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows_core::Result<()> {
        let offered = unsafe { std::ptr::replace(effect, DROPEFFECT_NONE) };
        let pt = POINT { x: pt.x, y: pt.y };
        let can_move = self.can_move.get() && offered.contains(DROPEFFECT_MOVE);
        if !self.accepts.replace(false)
            || !offered.contains(DROPEFFECT_COPY)
            || !self.destination.site.allowed(can_move)
            || !RUNTIME.with(|cell| {
                cell.try_borrow()
                    .is_ok_and(|rt| rt.as_ref().is_some_and(|r| self.destination.valid(r, pt)))
            })
        {
            return Ok(());
        }
        let Some(permit) = TRANSFERS.try_begin() else {
            return Ok(());
        };
        let mut medium = unsafe { data.ok()?.GetData(&format())? };
        let files = if medium.tymed == TYMED_HGLOBAL.0 as u32 {
            read_files(HDROP(unsafe { medium.u.hGlobal.0 }))
        } else {
            None
        };
        unsafe {
            ReleaseStgMedium(&mut medium);
        }
        let tx = self.tx.clone();
        let host = self.host;
        let destination = self.destination.clone();
        if std::thread::Builder::new()
            .name("shortcut-drop".into())
            .spawn(move || {
                let Some(files) = files else {
                    return message("一次最多拖入 256 个本机文件。");
                };
                match Transfer::confirm(destination, pt, files, can_move, permit) {
                    Ok(Some(job)) => {
                        if tx.send(Event::FileTransfer(Box::new(job))).is_ok() {
                            wake(host);
                        }
                    }
                    Ok(None) => (),
                    Err(reason) => message(reason),
                }
            })
            .is_ok()
        {
            // The shell hands off paths only. NEVER ask the source to delete
            // originals. Any move is carried out here after explicit consent.
            unsafe {
                *effect = DROPEFFECT_COPY;
            }
        }
        Ok(())
    }
}

fn message(body: &str) {
    unsafe {
        let _ = MessageBoxW(
            None,
            &HSTRING::from(body),
            TITLE,
            MB_ICONINFORMATION | MB_OK,
        );
    }
}

#[derive(PartialEq, Debug, Clone, Copy)]
enum Action {
    Copy,
    Move,
    Recycle,
}

fn choice(button: i32, can_move: bool) -> Option<Action> {
    match button {
        101 => Some(Action::Copy),
        102 if can_move => Some(Action::Move),
        _ => None,
    }
}

fn ask(files: &[Source], folder: &str, can_move: bool) -> Option<Action> {
    let title = HSTRING::from(format!("将 {} 个文件放入文件夹？", files.len()));
    let mut summary = format!("目标文件夹　{folder}\n同名文件将跳过，不会覆盖。\n");
    for f in files.iter().take(4) {
        summary.push('\n');
        summary.push_str(&f.path);
    }
    if files.len() > 4 {
        summary.push_str("\n…");
    }
    let content = HSTRING::from(summary);
    let options = [
        TASKDIALOG_BUTTON {
            nButtonID: 101,
            pszButtonText: w!("复制\n保留原文件"),
        },
        TASKDIALOG_BUTTON {
            nButtonID: 102,
            pszButtonText: w!("移动\n从原位置移走文件"),
        },
    ];
    let cfg = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        dwFlags: TDF_USE_COMMAND_LINKS | TDF_ALLOW_DIALOG_CANCELLATION,
        dwCommonButtons: TDCBF_CANCEL_BUTTON,
        pszWindowTitle: TITLE,
        pszMainInstruction: PCWSTR(title.as_ptr()),
        pszContent: PCWSTR(content.as_ptr()),
        cButtons: if can_move { 2 } else { 1 },
        pButtons: options.as_ptr(),
        nDefaultButton: 101,
        ..Default::default()
    };
    let mut button = 0;
    unsafe {
        TaskDialogIndirect(&cfg, Some(&mut button), None, None).ok()?;
    }
    choice(button, can_move)
}

#[derive(Clone, PartialEq)]
struct Source {
    path: String,
    stamp: (u64, u64, u64),
    recycle_id: Option<recycle::Identity>,
}

impl Source {
    fn inspect(path: &str) -> Result<Self, &'static str> {
        if !shortcuts::local_name(path, true)
            || !matches!(unsafe { GetDriveTypeW(&HSTRING::from(&path[..3])) }, 2 | 3)
            || path
                .chars()
                .any(|c| matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        {
            return Err(INVALID);
        }
        let file = Path::new(path);
        let mut chain: Vec<_> = file.ancestors().collect();
        chain.reverse();
        for component in chain {
            let meta = component.symlink_metadata().map_err(|_| INVALID)?;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                return Err(INVALID);
            }
            if component == file && meta.is_file() {
                return Ok(Self {
                    path: path.into(),
                    recycle_id: None,
                    stamp: (
                        meta.creation_time(),
                        meta.last_write_time(),
                        meta.file_size(),
                    ),
                });
            }
        }
        Err(INVALID)
    }

    fn transfer(&self, folder: &str, action: Action) -> Result<(), &'static str> {
        if Source::inspect(&self.path)?.ne(self) || shortcuts::check(folder, true).is_err() {
            return Err(STALE);
        }
        let dest = Path::new(folder).join(Path::new(&self.path).file_name().ok_or(INVALID)?);
        let src = HSTRING::from(&self.path);
        let dst = HSTRING::from(dest.as_os_str());
        // Never replace a pre-existing file. Let the OS enforce this at the
        // actual operation, even when two transfers race for the same name.
        unsafe {
            match action {
                Action::Copy => CopyFileW(&src, &dst, true),
                Action::Move => MoveFileExW(&src, &dst, MOVEFILE_COPY_ALLOWED),
                Action::Recycle => return Err(STALE),
            }
        }
        .map_err(|_| "存在同名文件或无法写入。")?;
        if action == Action::Move && std::fs::symlink_metadata(&self.path).is_ok() {
            return Err("已复制，但原文件未移走。");
        }
        Ok(())
    }
}

pub(super) struct Transfer {
    _permit: shortcuts::Permit,
    destination: Destination,
    pt: POINT,
    files: Vec<Source>,
    action: Action,
}

impl Transfer {
    fn confirm(
        destination: Destination,
        pt: POINT,
        files: Vec<String>,
        can_move: bool,
        permit: shortcuts::Permit,
    ) -> Result<Option<Self>, &'static str> {
        if !destination.site.allowed(can_move) || !security::shortcuts_configured() {
            return Err(STALE);
        }
        let item = destination
            .checked_item(&paths::layout_path())
            .ok_or(STALE)?;
        let (files, action) = match &destination.site {
            DropSite::Folder => {
                let files = files
                    .iter()
                    .map(|f| Source::inspect(f))
                    .collect::<Result<Vec<_>, _>>()?;
                let action = ask(&files, &item.path, can_move);
                (files, action)
            }
            DropSite::RecycleBin => {
                let files = files
                    .iter()
                    .map(|f| recycle::inspect(f))
                    .collect::<Result<Vec<_>, _>>()?;
                let action = recycle::ask(&files);
                (files, action)
            }
        };
        Ok(action.map(|action| Self {
            _permit: permit,
            destination,
            pt,
            files,
            action,
        }))
    }

    pub(super) fn submit(self, rt: &Runtime) {
        let valid = self.destination.valid(rt, self.pt);
        let _ = std::thread::Builder::new()
            .name("shortcut-transfer".into())
            .spawn(move || {
                let _permit = self._permit;
                if !valid || (self.action == Action::Recycle
                    && self.files.iter().any(|file| !recycle::unchanged(file))) {
                    return message(STALE);
                }
                let mut done = 0;
                for file in &self.files {
                    // Let any current management transaction finish. Never hold
                    // this global lock over DPAPI, disk checks or a file copy.
                    {
                        let _guard = security::transaction();
                        if !security::shortcuts_configured_now() {
                            break;
                        }
                    }
                    let Some(item) = self.destination.checked_item(&paths::layout_path()) else {
                        break;
                    };
                    let result = match (&self.destination.site, self.action) {
                        (DropSite::Folder, action) => file.transfer(&item.path, action),
                        (DropSite::RecycleBin, Action::Recycle) => recycle::send(file, &self.destination),
                        _ => Err(STALE),
                    };
                    if result.is_ok() {
                        done += 1;
                    }
                }
                if done != self.files.len() {
                    let count = self.files.len();
                    if self.action == Action::Recycle {
                        message(&format!(
                            "已移入回收站 {done}/{count} 个文件。\n其他文件可能已变化、正在使用或无法回收。请检查原位置和回收站。"
                        ));
                    } else {
                        message(&format!(
                            "已完成 {done}/{count} 个文件。\n其余文件同名、已变化或无法访问。"
                        ));
                    }
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "cw-drop-{}",
                classroom_security::random_nonce().replace('/', "_")
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn drag_hints_are_typed_and_only_one_batch_can_hold_the_permit() {
        let settings = r#"{"_shortcuts":[
            {"id":"0","kind":"folder"},{"id":"1","kind":"recycle"},
            {"id":"2","kind":"app","label":"回收站"},{"id":"4","kind":"recycle"}
        ]}"#;
        assert_eq!(DropSite::projected(settings, 0), Some(DropSite::Folder));
        assert_eq!(DropSite::projected(settings, 1), Some(DropSite::RecycleBin));
        for slot in [2, 3, 4] {
            assert_eq!(DropSite::projected(settings, slot), None);
        }
        assert_eq!(DropSite::projected("{}", 0), None);
        static LIMIT: shortcuts::WorkLimit = shortcuts::WorkLimit::new(1);
        let permit = LIMIT.try_begin().unwrap();
        assert!(LIMIT.try_begin().is_none());
        drop(permit);
        assert!(LIMIT.try_begin().is_some());
    }

    #[test]
    fn icons_take_priority_and_right_edge_is_exclusive() {
        let tile = RECT {
            left: -100,
            top: 40,
            right: 20,
            bottom: 160,
        };
        let icon = RECT {
            left: -122,
            top: 50,
            right: -55,
            bottom: 128,
        };
        let p = POINT { x: -56, y: 65 };
        assert!(clip(tile, p, &[icon]).is_none());
        assert_eq!(
            clip(tile, POINT { x: -55, ..p }, &[icon]).unwrap().left,
            -55
        );
        assert!(clip(tile, POINT { x: 20, ..p }, &[]).is_none());
    }

    #[test]
    fn file_transfer_preserves_original_on_collision_or_change() {
        assert_eq!(choice(IDCANCEL.0, true), None);
        assert_eq!(choice(102, false), None);
        assert_eq!(choice(101, true), Some(Action::Copy));
        assert_eq!(choice(102, true), Some(Action::Move));
        let dir = Temp::new();
        let dest = dir.0.join("数学");
        fs::create_dir(&dest).unwrap();
        let folder = dest.to_str().unwrap();
        for invalid in [
            folder,
            r"\\network\docs\file.txt",
            r"C:\a\..\b",
            r"C:\a:stream",
            r"\\?\C:\a",
        ] {
            assert!(Source::inspect(invalid).is_err());
        }
        let src = dir.0.join("第一 节.txt");
        fs::write(&src, b"original").unwrap();
        let f = Source::inspect(src.to_str().unwrap()).unwrap();
        f.transfer(folder, Action::Copy).unwrap();
        let copy = dest.join("第一 节.txt");
        assert_eq!(fs::read(&copy).unwrap(), b"original");
        fs::write(&copy, b"keep").unwrap();
        assert!(f.transfer(folder, Action::Move).is_err());
        assert!(f.transfer(folder, Action::Copy).is_err());
        assert_eq!(fs::read(&copy).unwrap(), b"keep");
        assert_eq!(fs::read(&src).unwrap(), b"original");
        fs::remove_file(&copy).unwrap();
        fs::write(&src, b"changed after prompt").unwrap();
        assert!(f.transfer(folder, Action::Move).is_err());
        Source::inspect(src.to_str().unwrap())
            .unwrap()
            .transfer(folder, Action::Move)
            .unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read(&copy).unwrap(), b"changed after prompt");
    }

    #[test]
    fn recycle_only_accepts_a_live_protected_system_slot_and_movable_files() {
        let root = Temp::new();
        let path = root.0.join("layout.json");
        let layout: Layout = serde_json::from_value(serde_json::json!({"instances":[{
            "id":"card","package":"dev.classwidget.teaching","widget":"shortcuts",
            "monitor":"primary","x":0,"y":0,"w":4,"h":4
        }]}))
        .unwrap();
        layout.save(&path).unwrap();
        shortcuts::save(
            &path,
            shortcuts::Change {
                instance: "card".into(),
                expected: None,
                action: shortcuts::Action::Recycle,
            },
        )
        .unwrap();
        let bin = Destination {
            entry: Layout::load(&path).unwrap().instances.remove(0),
            key: 1,
            slot: 0,
            site: DropSite::RecycleBin,
        };
        assert!(bin.current(&path));
        // A projection hint must never redirect a drop into a different
        // operation, even if the host layout entry itself is still current.
        assert!(
            !Destination {
                site: DropSite::Folder,
                ..bin.clone()
            }
            .current(&path)
        );
        assert!(bin.site.allowed(true));
        assert!(!bin.site.allowed(false));
        let folder = serde_json::from_value(serde_json::json!({
            "path":r"C:\作业","label":"回收站","folder":true
        }))
        .unwrap();
        assert!(matches!(
            DropSite::from_item(&folder),
            Some(DropSite::Folder)
        ));
        layout.save(&path).unwrap();
        assert!(!bin.current(&path));
    }

    #[test]
    fn real_shell_data_and_protected_slot_without_desktop_attachment() {
        use windows::Win32::{
            System::Ole::{OleInitialize, OleUninitialize},
            UI::Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName},
        };
        let root = Temp::new();
        let src = root.0.join("语文 课件.txt");
        fs::write(&src, b"preview").unwrap();
        let path = root.0.join("layout.json");
        let layout: Layout = serde_json::from_value(serde_json::json!({"instances":[{
            "id":"card","package":"dev.classwidget.teaching","widget":"shortcuts",
            "monitor":"primary","x":0,"y":0,"w":4,"h":4
        }]}))
        .unwrap();
        layout.save(&path).unwrap();
        let folder = root.0.join("语文");
        fs::create_dir(&folder).unwrap();
        let folder = folder.to_str().unwrap().to_string();
        shortcuts::save(
            &path,
            shortcuts::Change {
                instance: "card".into(),
                expected: None,
                action: shortcuts::Action::Add {
                    path: folder,
                    folder: true,
                },
            },
        )
        .unwrap();
        let entry = Layout::load(&path).unwrap().instances.remove(0);
        let destination = Destination {
            entry,
            key: 1,
            slot: 0,
            site: DropSite::Folder,
        };
        assert!(destination.current(&path));
        assert!(
            !Destination {
                slot: 1,
                ..destination.clone()
            }
            .current(&path)
        );
        layout.save(&path).unwrap();
        assert!(!destination.current(&path));

        unsafe {
            OleInitialize(None).unwrap();
            {
                let item: IShellItem =
                    SHCreateItemFromParsingName(&HSTRING::from(src.as_os_str()), None).unwrap();
                let data: IDataObject = item.BindToHandler(None, &BHID_DataObject).unwrap();
                let mut medium = data.GetData(&format()).unwrap();
                let read = read_files(HDROP(medium.u.hGlobal.0));
                ReleaseStgMedium(&mut medium);
                assert_eq!(read.unwrap(), vec![src.to_str().unwrap()]);
                let target: IDropTarget = Receiver {
                    destination: destination.clone(),
                    tx: std::sync::mpsc::channel().0,
                    host: 0,
                    accepts: Cell::new(false),
                    can_move: Cell::new(false),
                }
                .into();

                // Verify a real OLE registration and narrowly bounded input
                // without changing the shell or creating a visible window.
                let hinst: HINSTANCE =
                    windows::Win32::System::LibraryLoader::GetModuleHandleW(None)
                        .unwrap()
                        .into();
                let parent = CreateWindowExW(
                    WS_EX_TOOLWINDOW,
                    w!("STATIC"),
                    PCWSTR::null(),
                    WS_POPUP,
                    0,
                    0,
                    320,
                    200,
                    None,
                    None,
                    Some(hinst),
                    None,
                )
                .unwrap();
                let tile = install(
                    hinst,
                    parent,
                    RECT {
                        left: 24,
                        top: 16,
                        right: 90,
                        bottom: 125,
                    },
                    destination,
                    &target,
                )
                .unwrap();
                assert!(!IsWindowVisible(parent).as_bool());
                assert_eq!(
                    ChildWindowFromPointEx(parent, POINT { x: 30, y: 25 }, CWP_ALL),
                    tile.hwnd
                );
                assert_eq!(
                    ChildWindowFromPointEx(parent, POINT { x: 120, y: 25 }, CWP_ALL),
                    parent
                );
                let mut effect = DROPEFFECT_MOVE | DROPEFFECT_COPY;
                target
                    .DragEnter(
                        &data,
                        MODIFIERKEYS_FLAGS::default(),
                        POINTL::default(),
                        &mut effect,
                    )
                    .unwrap();
                assert_eq!(effect, DROPEFFECT_COPY);
                // No live runtime in the test thread. Stale Drop must fail
                // closed without ever touching the user's configuration.
                target
                    .Drop(
                        &data,
                        MODIFIERKEYS_FLAGS::default(),
                        POINTL::default(),
                        &mut effect,
                    )
                    .unwrap();
                assert_eq!(effect, DROPEFFECT_NONE);
                let hwnd = tile.hwnd;
                drop(tile);
                assert!(!IsWindow(Some(hwnd)).as_bool());
                DestroyWindow(parent).unwrap();
            }
            OleUninitialize();
        }
    }
}
