//! Observe the desktop thread without waiting on any of its locks.
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

pub const ACTIVATE: usize = 0x435741;

pub fn dialog_error() {
    let _ = std::thread::Builder::new()
        .name("dialog-error".into())
        .spawn(|| unsafe {
            let _ = MessageBoxW(
                None,
                w!("无法打开本机密码窗口。请稍后重试，或重新启动电脑。无需重新配对。"),
                w!("ClassWidget"),
                MB_OK | MB_ICONWARNING,
            );
        });
}

// A second launch never takes ownership from another process or writes the
// layout. An acknowledged window message is required before reporting success.
pub fn activate() -> bool {
    unsafe {
        let Ok(host) = FindWindowW(crate::runtime::HOST_CLASS, None) else {
            return false;
        };
        let msg = RegisterWindowMessageW(crate::runtime::RELOAD_MESSAGE);
        if msg == 0 {
            return false;
        }
        let mut reply = 0;
        let sent = SendMessageTimeoutW(
            host,
            msg,
            WPARAM(ACTIVATE),
            LPARAM(0),
            SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
            1800,
            Some(&mut reply),
        );
        sent.0 != 0 && reply == ACTIVATE
    }
}

pub fn retry_launch() -> bool {
    log::warn!("running desktop did not acknowledge activation");
    unsafe {
        MessageBoxW(
            None,
            w!(
                "桌面程序正在启动、退出或暂时没有响应。请稍等后重试。\n\n若仍无响应，请重启电脑。已有布局和设置会保留。"
            ),
            w!("ClassWidget · 暂时无法打开"),
            MB_RETRYCANCEL | MB_ICONWARNING,
        ) == IDRETRY
    }
}

#[derive(Copy, Clone)]
#[repr(u8)]
pub enum Stage {
    Idle,
    Messages,
    Authority,
    Input,
    Campus,
    Wallpaper,
    Paint,
    Receipt,
    Shutdown,
}
static PULSE: AtomicU64 = AtomicU64::new(0);
pub fn mark(stage: Stage) {
    // Counter distinguishes successive frames that happen to be in the same stage.
    let next = (PULSE.load(Ordering::Relaxed) & !255).wrapping_add(256);
    PULSE.store(next | stage as u64, Ordering::Relaxed);
}

pub fn observe() {
    let _ = std::thread::Builder::new()
        .name("desktop-watch".into())
        .spawn(|| {
            let mut last = 0;
            let mut since = Instant::now();
            let mut warned = false;
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let pulse = PULSE.load(Ordering::Relaxed);
                if pulse != last {
                    if warned {
                        log::info!(
                            "desktop resumed after at least {} ms",
                            since.elapsed().as_millis()
                        );
                    }
                    last = pulse;
                    since = Instant::now();
                    warned = false;
                } else if !warned && pulse & 255 != 0 && since.elapsed() >= Duration::from_secs(5) {
                    let name = [
                        "idle",
                        "messages",
                        "authority",
                        "input",
                        "campus",
                        "wallpaper",
                        "paint",
                        "receipt",
                        "shutdown",
                    ][(pulse & 255) as usize];
                    log::warn!("desktop progress stalled stage={name} for >=5s");
                    warned = true;
                }
            }
        });
}
