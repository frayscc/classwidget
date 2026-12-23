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

    ui.set_mode(if change { 2 } else { 0 });
    let weak = ui.as_weak();
    ui.on_retry(move || {
        if let Some(ui) = weak.upgrade() {
            load_status(&ui, change);
        }
    });
    let weak = ui.as_weak();
    ui.on_submit(move || {
        let Some(ui) = weak.upgrade() else {
            return;
        };
        if ui.get_blocked() {
            return;
        }
        let mode = ui.get_mode();
        let password = Zeroizing::new(ui.get_password().to_string());
        let confirmation = Zeroizing::new(ui.get_confirmation().to_string());
        let old = Zeroizing::new(ui.get_old_password().to_string());
        ui.set_password("".into());
        ui.set_confirmation("".into());
        ui.set_old_password("".into());
        ui.set_blocked(true);
        ui.set_saving(true);
        ui.set_error("正在验证…".into());
        let reply = ui.as_weak();
        let spawned = std::thread::Builder::new()
            .name("local-verify".into())
            .spawn(move || {
                let result = match mode {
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
                let _ = reply.upgrade_in_event_loop(move |ui| {
                    ui.set_saving(false);
                    ui.set_blocked(false);
                    match result {
                        Ok(_) if mode == 1 => {
                            ui.set_mode(0);
                            ui.set_error("密码已设置，请输入密码解锁。".into());
                        }
                        Ok(_) => {
                            let _ = slint::quit_event_loop();
                        }
                        Err(e) => ui.set_error(e.into()),
                    }
                });
            });
        if spawned.is_err() {
            ui.set_saving(false);
            ui.set_blocked(false);
            ui.set_error("验证未能启动，请重试。".into());
        }
    });
    // A submitted credential must not unlock after the user dismissed the window.
    let weak = ui.as_weak();
    ui.window().on_close_requested(move || {
        if weak.upgrade().is_some_and(|ui| ui.get_saving()) {
            slint::CloseRequestResponse::KeepWindowShown
        } else {
            slint::CloseRequestResponse::HideWindow
        }
    });
    let weak = ui.as_weak();
    ui.on_cancelled(move || {
        if weak.upgrade().is_some_and(|ui| !ui.get_saving()) {
            let _ = slint::quit_event_loop();
        }
    });

    if change {
        let guard = std::cell::RefCell::new(None);
        let weak = ui.as_weak();
        ui.on_authorized(move || {
            if weak.upgrade().is_some() {
                guard.replace(Some(security::watch_management_windows()));
            }
        });
    }
    load_status(&ui, change);
    ui.run().map_err(|e| e.to_string())
}

fn load_status(ui: &SecurityWindow, change: bool) {
    ui.set_blocked(true);
    ui.set_retryable(false);
    ui.set_error("正在连接本机…".into());
    let reply = ui.as_weak();
    let spawned = std::thread::Builder::new()
        .name("local-status".into())
        .spawn(move || {
            let result = security::request(Op::Status, None).and_then(|status| {
                if change {
                    security::bind_client()?;
                }
                Ok(status)
            });
            let _ = reply.upgrade_in_event_loop(move |ui| match result {
                Ok(status) if status["damaged"] == true => {
                    ui.set_error("安全配置损坏，请使用离线恢复流程。".into())
                }
                Ok(status) => {
                    if change {
                        ui.invoke_authorized();
                    } else if status["configured"] == false {
                        ui.set_mode(1);
                    }
                    ui.set_blocked(false);
                    ui.set_error("".into());
                }
                Err(_) => {
                    log::warn!("local security status unavailable");
                    ui.set_retryable(true);
                    ui.set_error("本机程序暂时没有响应，请重试。".into());
                }
            });
        });
    if spawned.is_err() {
        ui.set_retryable(true);
        ui.set_error("无法连接本机程序，请重试。".into());
    }
}
