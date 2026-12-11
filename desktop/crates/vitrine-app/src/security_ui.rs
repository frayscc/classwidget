use crate::{
    panel::SecurityWindow,
    security::{self, Op},
};
use classroom_security::Zeroizing;
use slint::ComponentHandle;

pub fn run(change: bool) -> Result<(), String> {
    let ui = SecurityWindow::new().map_err(|e| e.to_string())?;
    let theme = vitrine_widgets::config::Config::load(&vitrine_widgets::paths::config_path())
        .map(|c| c.management_theme.min(2))
        .unwrap_or(0);
    ui.set_theme(i32::from(theme));
    let status = security::request(Op::Status, None);
    let mode = if change {
        2
    } else if status.as_ref().is_ok_and(|s| s["configured"] == false) {
        1
    } else {
        0
    };
    ui.set_mode(mode);
    if status.as_ref().is_ok_and(|s| s["damaged"] == true) {
        ui.set_error("安全配置损坏，请使用离线恢复流程。".into());
        ui.set_blocked(true);
    }
    let _security_watch = if change {
        security::bind_client()?;
        Some(security::watch_management_windows())
    } else {
        None
    };
    if let Err(e) = status {
        ui.set_error(e.into());
        ui.set_blocked(true);
    }
    let weak = ui.as_weak();
    ui.on_submit(move || {
        let Some(ui) = weak.upgrade() else {
            return;
        };
        let password = Zeroizing::new(ui.get_password().to_string());
        let confirmation = Zeroizing::new(ui.get_confirmation().to_string());
        let old = Zeroizing::new(ui.get_old_password().to_string());
        ui.set_password("".into());
        ui.set_confirmation("".into());
        ui.set_old_password("".into());
        let result = match ui.get_mode() {
            1 => security::request(
                Op::Initialize {
                    password: password.to_string(),
                    confirmation: confirmation.to_string(),
                },
                None,
            ),
            2 => security::mutate(Op::Change {
                old: old.to_string(),
                new: password.to_string(),
                confirmation: confirmation.to_string(),
            }),
            _ => security::request(Op::Unlock(password.to_string()), None),
        };
        match result {
            Ok(_) if ui.get_mode() == 1 => {
                ui.set_mode(0);
                ui.set_error("密码已设置，请输入密码解锁。".into());
            }
            Ok(_) => {
                let _ = slint::quit_event_loop();
            }
            Err(e) => ui.set_error(e.into()),
        }
    });
    ui.on_cancelled(|| {
        let _ = slint::quit_event_loop();
    });
    ui.run().map_err(|e| e.to_string())
}
