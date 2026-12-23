use super::{PanelWindow, paths, s};
use crate::{
    campus::{Command, UpdateAction},
    security::{self, Op},
};
use slint::ComponentHandle;

pub(super) fn action(ui: &PanelWindow, action: &str) {
    if action == "open" && ui.get_update_ready() {
        crate::shellapi::open(&paths::data_dir().join("Updates").to_string_lossy());
        return;
    }
    if ui.get_update_query() {
        return;
    }
    let request = match action {
        "check" => UpdateAction::Check,
        "download" => UpdateAction::Download {
            hash: ui.get_update_hash().to_string(),
        },
        "install" if ui.get_update_ready() && !ui.get_update_busy() => UpdateAction::Install {
            hash: ui.get_update_hash().to_string(),
        },
        "status" => UpdateAction::Status,
        _ => return,
    };
    ui.set_update_query(true);
    let weak = ui.as_weak();
    std::thread::spawn(move || {
        let result = security::mutate(Op::Campus(Command::DesktopUpdate(request)));
        if !security::client_alive() {
            return;
        }
        let _ = weak.upgrade_in_event_loop(move |ui| {
            ui.set_update_query(false);
            match result {
                Ok(v) => {
                    ui.set_update_message(s(v["message"].as_str().unwrap_or_default()));
                    ui.set_update_busy(v["busy"] == true);
                    ui.set_update_ready(v["ready"] == true);
                    ui.set_update_hash(s(v["hash"].as_str().unwrap_or_default()));
                }
                Err(e) => {
                    ui.set_update_busy(false);
                    ui.set_update_ready(false);
                    ui.set_update_hash(s(""));
                    ui.set_update_message(s(e));
                }
            }
        });
    });
}
