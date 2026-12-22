use super::*;
use crate::{
    campus::Command,
    security::{self, Op},
};
use serde_json::Value;

pub(super) fn open(ui: &PanelWindow, st: &State) {
    ui.set_page(16);
    ui.set_campus_message(s(""));
    ui.set_campus_exit(false);
    poll(ui, st);
}

fn property(v: &Value, key: &str) -> SharedString {
    s(v[key].as_str().unwrap_or(""))
}

pub(super) fn status(ui: &PanelWindow, v: &Value) {
    // A one-second poll may repeat the last save result. Do not replace
    // a partially typed address with the old one on every tick.
    let server = property(v, "server");
    if ui.get_campus_bound() || v["bound"] == true || ui.get_campus_saved_address() != server {
        ui.set_campus_address(server.clone());
    }
    ui.set_campus_saved_address(server);
    let bound = v["bound"] == true;
    ui.set_campus_bound(bound);
    ui.set_campus_attendance(v["attendanceManaged"] == true);
    let timetable = v["timetableRevision"].as_u64().is_some();
    ui.set_campus_timetable(timetable);
    let calendar = v["calendarRevision"].as_u64().is_some_and(|r| r > 0) || timetable;
    ui.set_campus_calendar(calendar);
    ui.set_campus_online(v["online"] == true);
    if !bound {
        ui.set_campus_exit(false);
        ui.set_campus_expanded(false);
    }
    let class = v["class"].as_str().unwrap_or("");
    // Status is local time formatted by the classroom host.
    ui.set_campus_last_sync(s(v["appliedAt"]
        .as_str()
        .filter(|t| !t.is_empty())
        .unwrap_or("尚未同步")));
    ui.set_campus_mode(s(format!(
        "{}{}{}",
        v["mode"].as_str().unwrap_or(if bound {
            "已连接班级"
        } else {
            "未连接班级"
        }),
        if class.is_empty() { "" } else { " · " },
        class
    )));
    ui.set_campus_offer(s(match (v["offered"].as_str(), v["offeredId"].as_str()) {
        (Some(name), Some(id)) => format!("核对目标班级　{name}（{id}）"),
        _ => String::new(),
    }));
    ui.set_campus_code(property(v, "pairCode"));
    ui.set_campus_expires(s(v["pairExpires"]
        .as_str()
        .and_then(|s| s.parse::<chrono::DateTime<chrono::Utc>>().ok())
        .map(|t| {
            t.with_timezone(&chrono::Local)
                .format("有效至 %Y-%m-%d %H:%M:%S")
                .to_string()
        })
        .unwrap_or_default()));
    ui.set_campus_state(property(v, "status"));
    ui.set_campus_connection(s(if v["realtime"] == true {
        "实时连接"
    } else if v["online"] == true {
        "定时核对"
    } else {
        "未连接"
    }));
    ui.set_campus_sync(s(if let Some(rev) = v["revision"].as_u64() {
        let expiry = v["validUntil"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|time| format!("缓存有效至 {time}（学校时间）\n"))
            .unwrap_or_default();
        format!(
            "已应用版本 {rev}　{}\n{expiry}{}",
            v["appliedAt"].as_str().unwrap_or(""),
            if v["receiptPending"] == true {
                "回执待发送".into()
            } else {
                v["receipt"]
                    .as_u64()
                    .map(|r| format!("服务器已收到版本 {r} 回执"))
                    .unwrap_or_else(|| "正在核对回执".into())
            }
        )
    } else {
        String::new()
    }));
    ui.set_campus_operation_missing(v["operationMissing"] == true);
}

pub(super) fn poll(ui: &PanelWindow, st: &State) {
    let countdown = ui.get_page() == 4 && ui.get_settings_countdown();
    if (ui.get_page() == 16 || countdown)
        && let Ok(value) = security::mutate(Op::Campus(Command::Status))
    {
        status(ui, &value);
        if countdown {
            countdown_rows(ui, st, &value);
        }
    }
}

pub(super) fn action(ui: &PanelWindow, st: &mut State, action: &str) {
    if matches!(action, "open" | "home") {
        open(ui, st);
        return;
    }
    if action == "studio" {
        let url = ui.get_campus_saved_address();
        if !url.is_empty() {
            crate::shellapi::open(url.as_str());
        }
        return;
    }
    if action == "pair" && ui.get_campus_saved_address() != ui.get_campus_address() {
        ui.set_campus_message(s("请先保存当前地址"));
        return;
    }
    if ui.get_campus_busy() {
        return;
    }
    let address = || ui.get_campus_address().to_string();
    let cmd = match action {
        "test" => Command::Detect { address: address() },
        "save" => Command::SaveServer { address: address() },
        "pair" => Command::Pair {
            name: ui.get_campus_name().to_string(),
        },
        "exchange" => Command::Exchange,
        "cancel" => Command::CancelPair,
        "accept" => Command::Accept,
        "disconnect" => Command::Disconnect,
        "refresh" => Command::Refresh,
        "resolve-missing" => Command::ResolveMissingOperation,
        _ => return,
    };
    if action == "disconnect" {
        ui.set_campus_exit(false);
    }
    ui.set_campus_message(s(""));
    ui.set_campus_busy(true);
    let saving = action == "save";
    let weak = ui.as_weak();
    std::thread::spawn(move || {
        let result = security::mutate(Op::Campus(cmd));
        let _ = weak.upgrade_in_event_loop(move |ui| {
            if !security::client_alive() {
                return;
            }
            ui.set_campus_busy(false);
            match result {
                Ok(value) => {
                    if value.get("mode").is_some() {
                        status(&ui, &value);
                        if saving {
                            ui.set_campus_address(ui.get_campus_saved_address());
                        }
                    }
                    ui.set_campus_message(property(&value, "message"));
                }
                Err(message) => ui.set_campus_message(s(message)),
            }
        });
    });
}

pub(super) fn countdown_rows(ui: &PanelWindow, st: &State, v: &Value) {
    let options = v["countdownOptions"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let mut labels = vec![s("不关联事件")];
    let mut ids = vec![s("")];
    for (index, item) in options.iter().enumerate() {
        ids.push(property(item, "id"));
        labels.push(s(format!(
            "{} · {} {} {}",
            index + 1,
            property(item, "name"),
            property(item, "date"),
            property(item, "time")
        )));
    }
    let mut cards = Vec::new();
    ui.set_countdown_help(s(if v["bound"] != true {
        "请先在首页配对班级。"
    } else if v["online"] != true {
        "联网后可更换班级事件。"
    } else if v["displayExpired"] == true {
        "请先同步班级数据。"
    } else {
        "请在 Studio 添加并启用倒计时。"
    }));
    if v["bound"] == true
        && v["online"] == true
        && v["displayExpired"] != true
        && !options.is_empty()
        && let Some(item) = st.editing.as_deref().and_then(|id| st.layout.instance(id))
        && crate::data_core::is_countdown(&item.package, &item.widget)
    {
        let previous = &v["countdownLinks"][&item.id];
        let selection = previous
            .as_str()
            .and_then(|id| ids.iter().position(|x| x.as_str() == id))
            .unwrap_or(0);
        let guard = serde_json::json!({"action":"linkCountdown","scope":v["countdownScope"],"revision":v["countdownRevision"],"instance":item.id,"previous":previous,"event":null});
        cards.push(CountdownCard {
            label: s(&*item.id),
            guard: s(guard.to_string()),
            selection: selection as i32,
        });
    }
    // Avoid resetting an in-progress selection on the one-second status poll.
    let key = serde_json::json!([
        v["countdownOptions"],
        cards
            .iter()
            .map(|r| (r.label.as_str(), r.guard.as_str()))
            .collect::<Vec<_>>()
    ])
    .to_string();
    if ui.get_countdown_key().as_str() != key {
        ui.set_countdown_key(s(key));
        ui.set_countdown_ids(ModelRc::new(VecModel::from(ids)));
        ui.set_countdown_names(ModelRc::new(VecModel::from(labels)));
        ui.set_countdown_cards(ModelRc::new(VecModel::from(cards)));
    }
}

pub(super) fn link(ui: &PanelWindow, st: &State, guard: &str, id: &str) {
    let Ok(mut cmd @ Command::LinkCountdown { .. }) = serde_json::from_str(guard) else {
        return;
    };
    if let Command::LinkCountdown {
        instance, event, ..
    } = &mut cmd
    {
        if ui.get_page() != 4
            || !ui.get_settings_countdown()
            || st.editing.as_ref() != Some(instance)
        {
            return;
        }
        *event = (!id.is_empty()).then(|| id.to_owned());
    }
    let message = match security::mutate(Op::Campus(cmd)) {
        Ok(result) => property(&result, "message"),
        Err(err) => s(err),
    };
    ui.set_campus_message(message);
    ui.set_countdown_key(s(""));
    poll(ui, st);
}
