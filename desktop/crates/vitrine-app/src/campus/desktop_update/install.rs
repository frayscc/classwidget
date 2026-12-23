//! The panel supplies only its selected digest. Resolve the installation, the
//! download path and all arguments here, under the current user's authority.
use super::{Release, Source, campus_authorize, check, copy_verified, job, service, source};
use std::{
    ffi::OsString,
    fs::File,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    thread,
};
use windows::{
    Win32::{
        Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, GetFileVersionInfoSizeW,
            GetFileVersionInfoW, VerQueryValueW,
        },
        System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY, RegGetValueW},
    },
    core::{HSTRING, w},
};

const MANUAL: &str = "未找到本机安装记录，请打开目录手动安装";
const CHANGED: &str = "安装包已变更，请重新检查更新";
static INSTALLING: AtomicBool = AtomicBool::new(false);

pub(crate) fn installing() -> bool {
    INSTALLING.load(Ordering::Acquire)
}

fn installation() -> Result<PathBuf, String> {
    let mut buf = [0u16; 1024];
    let mut len = std::mem::size_of_val(&buf) as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassWidget"),
            w!("InstallLocation"),
            RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut len),
        )
        .ok()
        .map_err(|_| MANUAL)?;
    }
    let n = buf.iter().position(|&c| c == 0).ok_or(MANUAL)?;
    let dir = PathBuf::from(OsString::from_wide(&buf[..n]));
    if !dir.is_absolute()
        || !dir.join("Uninstall.exe").is_file()
        || dir
            .join("ClassWidget.exe")
            .canonicalize()
            .map_err(|_| MANUAL)?
            != std::env::current_exe()
                .and_then(|p| p.canonicalize())
                .map_err(|_| MANUAL)?
    {
        return Err(MANUAL.into());
    }
    Ok(dir)
}

fn lock_verified(path: &Path, item: &Release) -> Result<File, String> {
    // Neither replace nor write access is shared between verification and launch.
    let mut file = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .map_err(|_| CHANGED)?;
    if !file
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() == item.size)
    {
        return Err(CHANGED.into());
    }
    copy_verified(&mut file, std::io::sink(), item, |_| {}).map_err(|_| CHANGED)?;
    Ok(file)
}

// A mistaken release manifest must not launch a legacy setup without the
// wait/restart protocol. This is a compatibility check, not code signing.
fn supports_handoff(path: &Path, version: &str) -> bool {
    let path = HSTRING::from(path.as_os_str());
    let n = unsafe { GetFileVersionInfoSizeW(&path, None) };
    if !(1..=1_048_576).contains(&n) {
        return false;
    }
    let mut buf = vec![0u32; n.div_ceil(4) as usize];
    if unsafe { GetFileVersionInfoW(&path, None, n, buf.as_mut_ptr().cast()) }.is_err() {
        return false;
    }
    for (key, expected) in [
        (
            w!("\\StringFileInfo\\040904b0\\ClassWidgetUpdate"),
            "AutoInstall/1",
        ),
        (w!("\\StringFileInfo\\040904b0\\FileVersion"), version),
    ] {
        let mut ptr = std::ptr::null_mut();
        let mut len = 0u32;
        // On success the API returns a pointer into buf and a UTF-16 character
        // count including the terminator. The buffer stays alive through comparison.
        if !unsafe { VerQueryValueW(buf.as_ptr().cast(), key, &mut ptr, &mut len) }.as_bool()
            || ptr.is_null()
            || len as usize != expected.len() + 1
        {
            return false;
        }
        let text = unsafe { std::slice::from_raw_parts(ptr.cast::<u16>(), len as usize) };
        if !text.iter().copied().eq(expected.encode_utf16().chain([0])) {
            return false;
        }
    }
    true
}

fn launch(src: &Source, epoch: u64, item: &Release) -> Result<(), String> {
    let c = service()?;
    let dir = installation()?;
    let path = std::path::absolute(
        c.root
            .join("Updates")
            .join(format!("ClassWidget-{}-Setup.exe", item.version)),
    )
    .map_err(|_| CHANGED)?;
    // Network, disk and hashing work must not block session revocation.
    if check(&src.server)?.as_ref() != Some(item) {
        return Err(CHANGED.into());
    }
    let _locked = lock_verified(&path, item)?;
    if !supports_handoff(&path, &item.version) {
        return Err("安装包不支持立即更新，请核对版本后手动安装".into());
    }
    campus_authorize(epoch, || {
        if source(c)? != *src || installation()? != dir {
            return Err("服务地址、绑定或安装位置已改变".into());
        }
        let _child = Command::new(&path)
            .args(["/S", "/CWUPDATE"])
            .current_dir(dir)
            .spawn()
            .map_err(|_| "安装程序未能启动，请打开目录手动安装")?;
        INSTALLING.store(true, Ordering::Release);
        Ok(())
    })
}

pub(super) fn start(src: Source, epoch: u64, hash: &str) -> Result<(), String> {
    let mut jobs = job();
    let j = jobs
        .as_mut()
        .filter(|j| j.source == src && j.ready && !j.busy)
        .ok_or("请先下载安装包")?;
    let item = j
        .offer
        .clone()
        .filter(|i| i.sha256 == hash)
        .ok_or(CHANGED)?;
    if !src.server.starts_with("https://") {
        return Err("立即更新需要 HTTPS 校内服务".into());
    }
    thread::Builder::new()
        .name("desktop-install".into())
        .spawn(move || {
            if let Err(e) = launch(&src, epoch, &item)
                && let Some(j) = job().as_mut()
            {
                if e == CHANGED {
                    j.ready = false;
                    j.offer = None;
                }
                j.busy = false;
                j.message = e;
            }
        })
        .map_err(|_| "无法启动更新任务")?;
    j.busy = true;
    j.message = "正在验证更新，稍后自动重启…".into();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    fn only_a_compatible_setup_for_the_announced_version_can_take_over() {
        let exe = std::env::current_exe().unwrap();
        assert!(!supports_handoff(&exe, crate::brand::VERSION));
        if let Some(setup) = std::env::var_os("CLASSWIDGET_TEST_INSTALLER") {
            let path = Path::new(&setup);
            let _locked = File::options()
                .read(true)
                .share_mode(FILE_SHARE_READ.0)
                .open(path)
                .unwrap();
            assert!(supports_handoff(path, crate::brand::VERSION));
            assert!(!supports_handoff(path, "999.0.0"));
        }
    }

    #[test]
    fn tampered_downloads_fail_and_verified_installer_is_pinned() {
        let path = std::env::temp_dir().join(classroom_security::random_nonce().replace('/', "_"));
        let item = Release {
            version: "999.0.0".into(),
            size: 4,
            sha256: format!("{:x}", Sha256::digest(b"MZ12")),
        };
        std::fs::write(&path, b"MZ12").unwrap();
        let locked = lock_verified(&path, &item).unwrap();
        assert!(std::fs::write(&path, b"MZ34").is_err());
        assert!(std::fs::remove_file(&path).is_err());
        drop(locked);
        std::fs::write(&path, b"MZ34").unwrap();
        assert!(lock_verified(&path, &item).is_err());
        std::fs::remove_file(&path).unwrap();
        assert!(lock_verified(&path, &item).is_err());
        assert!(!installing());
    }
}
