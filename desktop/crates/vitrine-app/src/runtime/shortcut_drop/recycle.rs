//! Recycle with Explorer. No retry through DeleteFile, SHFileOperation or the source.
use super::{Action, Destination, STALE, Source, TITLE, paths, security};
use std::{
    fs::OpenOptions,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use windows::{
    Win32::{
        Foundation::{E_ABORT, HANDLE, S_OK},
        Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_FLAG_OPEN_REPARSE_POINT, GetDriveTypeW,
            GetFileInformationByHandle,
        },
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree},
            Ole::{OleInitialize, OleUninitialize},
        },
        UI::{
            Controls::{
                TASKDIALOG_BUTTON, TASKDIALOGCONFIG, TDCBF_CANCEL_BUTTON,
                TDF_ALLOW_DIALOG_CANCELLATION, TaskDialogIndirect,
            },
            Shell::{
                FOF_NO_CONNECTED_ELEMENTS, FOF_NO_UI, FOF_NORECURSEREPARSE, FOF_NORECURSION,
                FOFX_ADDUNDORECORD, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FileOperation,
                IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl,
                IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH,
                TSF_DELETE_RECYCLE_IF_POSSIBLE,
            },
            WindowsAndMessaging::IDCANCEL,
        },
    },
    core::{HRESULT, HSTRING, PCWSTR, Ref, Result, implement, w},
};

const UNAVAILABLE: &str = "仅支持本机固定磁盘上的普通文件。无法回收时，文件将保留在原位置。";
const CONFIRM: i32 = 103;

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Identity {
    volume: u32,
    index: (u32, u32),
}

fn identity(path: &Path) -> Option<Identity> {
    let handle = OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(handle.as_raw_handle()), &mut info) }.ok()?;
    Some(Identity {
        volume: info.dwVolumeSerialNumber,
        index: (info.nFileIndexHigh, info.nFileIndexLow),
    })
}

pub(super) fn inspect(path: &str) -> std::result::Result<Source, &'static str> {
    let mut file = Source::inspect(path)?;
    if unsafe { GetDriveTypeW(&HSTRING::from(&path[..3])) } != 3
        || path
            .split('\\')
            .any(|p| p.eq_ignore_ascii_case("$Recycle.Bin"))
    {
        return Err(UNAVAILABLE);
    }
    // A public launcher must not provide a shortcut for discarding this
    // installation or the private profile (including the local lock).
    let source = Path::new(path).canonicalize().map_err(|_| STALE)?;
    let profile = vitrine_widgets::paths::data_dir()
        .canonicalize()
        .map_err(|_| STALE)?;
    let exe = std::env::current_exe()
        .and_then(|p| p.canonicalize())
        .map_err(|_| STALE)?;
    if source.starts_with(profile) || source.starts_with(exe.parent().ok_or(STALE)?) {
        return Err(UNAVAILABLE);
    }
    file.recycle_id = Some(identity(&source).ok_or(STALE)?);
    Ok(file)
}

pub(super) fn unchanged(file: &Source) -> bool {
    file.recycle_id.is_some() && inspect(&file.path).as_ref() == Ok(file)
}

fn choice(id: i32) -> Option<Action> {
    (id == CONFIRM).then_some(Action::Recycle)
}

pub(super) fn ask(files: &[Source]) -> Option<Action> {
    let title = HSTRING::from(format!("将这 {} 个文件移入回收站？", files.len()));
    let mut text = String::from("可在 Windows 回收站中还原。无法回收的文件会保留。");
    for file in files.iter().take(4) {
        text.push('\n');
        text.push_str(&file.path);
    }
    if files.len() > 4 {
        text.push_str(&format!("\n另有 {} 个文件", files.len() - 4));
    }
    let content = HSTRING::from(text);
    let button = TASKDIALOG_BUTTON {
        nButtonID: CONFIRM,
        pszButtonText: w!("移入回收站"),
    };
    let cfg = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION,
        dwCommonButtons: TDCBF_CANCEL_BUTTON,
        pszWindowTitle: TITLE,
        pszMainInstruction: PCWSTR(title.as_ptr()),
        pszContent: PCWSTR(content.as_ptr()),
        cButtons: 1,
        pButtons: &button,
        nDefaultButton: IDCANCEL.0,
        ..Default::default()
    };
    let mut selected = 0;
    unsafe { TaskDialogIndirect(&cfg, Some(&mut selected), None, None) }.ok()?;
    choice(selected)
}

pub(super) fn send(
    file: &Source,
    destination: &Destination,
) -> std::result::Result<(), &'static str> {
    if !unchanged(file) {
        return Err(STALE);
    }
    // The transfer worker is a dedicated thread. Release every shell interface
    // before leaving its single-threaded apartment.
    unsafe { OleInitialize(None) }.map_err(|_| UNAVAILABLE)?;
    let outcome = perform(file, destination);
    unsafe { OleUninitialize() };
    outcome.map_err(|_| UNAVAILABLE)
}

fn perform(file: &Source, destination: &Destination) -> Result<()> {
    let completed = Arc::new(AtomicBool::new(false));
    let guard: IFileOperationProgressSink = RecycleOnly {
        source: file.clone(),
        destination: destination.clone(),
        completed: completed.clone(),
    }
    .into();
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(&file.path), None)?;
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        op.SetOperationFlags(
            FOFX_RECYCLEONDELETE
                | FOFX_ADDUNDORECORD
                | FOF_NO_UI
                | FOFX_EARLYFAILURE
                | FOF_NO_CONNECTED_ELEMENTS
                | FOF_NORECURSION
                | FOF_NORECURSEREPARSE,
        )?;
        op.DeleteItem(&item, &guard)?;
        op.PerformOperations()?;
        if op.GetAnyOperationsAborted()?.as_bool() || !completed.load(Ordering::Acquire) {
            return Err(E_ABORT.into());
        }
    }
    Ok(())
}

#[implement(IFileOperationProgressSink)]
struct RecycleOnly {
    source: Source,
    destination: Destination,
    completed: Arc<AtomicBool>,
}

fn recycling(flags: u32) -> bool {
    flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 != 0
}

// An unsupported drive, disabled bin, or oversized file may cause Explorer
// to offer direct destruction. Veto it in the per-item callback.
impl IFileOperationProgressSink_Impl for RecycleOnly_Impl {
    fn PreDeleteItem(&self, flags: u32, item: Ref<IShellItem>) -> Result<()> {
        if !recycling(flags) {
            return Err(E_ABORT.into());
        }
        let raw = unsafe { item.ok()?.GetDisplayName(SIGDN_FILESYSPATH) }?;
        let path = unsafe { raw.to_string() }.ok();
        unsafe { CoTaskMemFree(Some(raw.0.cast())) };
        if path.as_deref() != Some(self.source.path.as_str())
            || !unchanged(&self.source)
            || !security::shortcuts_configured()
            || !self.destination.current(&paths::layout_path())
        {
            return Err(E_ABORT.into());
        }
        Ok(())
    }

    fn PostDeleteItem(
        &self,
        flags: u32,
        _: Ref<IShellItem>,
        result: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        self.completed
            .store(recycling(flags) && result == S_OK, Ordering::Release);
        Ok(())
    }

    fn StartOperations(&self) -> Result<()> {
        Ok(())
    }
    fn FinishOperations(&self, _: HRESULT) -> Result<()> {
        Ok(())
    }
    fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostRenameItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn PreMoveItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
    ) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostMoveItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn PreCopyItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
    ) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostCopyItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostNewItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: &PCWSTR,
        _: u32,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn UpdateProgress(&self, _: u32, _: u32) -> Result<()> {
        Ok(())
    }
    fn ResetTimer(&self) -> Result<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> Result<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_confirmation_and_shell_recycling_are_accepted() {
        for id in [0, IDCANCEL.0, 101, 102] {
            assert_eq!(choice(id), None);
        }
        assert_eq!(choice(CONFIRM), Some(Action::Recycle));
        assert!(!recycling(0));
        assert!(recycling(TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32));
    }

    #[test]
    fn replacing_a_file_with_a_same_size_copy_changes_its_identity() {
        let path = std::env::temp_dir().join(format!(
            "cw-bin-{}",
            classroom_security::random_nonce().replace('/', "_")
        ));
        std::fs::create_dir(&path).unwrap();
        let file = path.join("课件.txt");
        let old = path.join("原件.txt");
        std::fs::write(&file, b"old").unwrap();
        let before = identity(&file).unwrap();
        std::fs::rename(&file, &old).unwrap();
        std::fs::write(&file, b"new").unwrap();
        assert!(identity(&old) == Some(before));
        assert!(identity(&file) != Some(before));
        std::fs::remove_file(file).unwrap();
        std::fs::remove_file(old).unwrap();
        std::fs::remove_dir(path).unwrap();
    }
}
