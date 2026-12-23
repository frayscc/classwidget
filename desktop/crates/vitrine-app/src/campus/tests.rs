use super::*;
use chrono::Days;

#[path = "network_tests.rs"]
mod network;

fn binding() -> Binding {
    Binding {
        scope: Scope {
            school_id: "school-demo".into(),
            class_id: "test-class".into(),
            binding_id: "binding-demo".into(),
            generation: 1,
        },
        class_name: "虚构班级".into(),
        device_id: "device-01".into(),
        device_token: "synthetic-device-token".into(),
        time_zone: chrono_tz::Asia::Shanghai,
    }
}

fn snapshot(b: &Binding, date: NaiveDate, rev: u64) -> Value {
    use chrono::TimeZone;
    let expiry = b
        .time_zone
        .from_local_datetime(&date.succ_opt().unwrap().and_hms_opt(0, 0, 0).unwrap())
        .unwrap()
        .with_timezone(&Utc)
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    json!({
        "schemaVersion":2, "schoolId":b.scope.school_id,"classId":b.scope.class_id,
        "bindingId":b.scope.binding_id,"generation":b.scope.generation,"displayRevision":rev,
        "timeZone":b.time_zone,"from":date,"to":date,"validUntil":expiry,
        "days":[{"date":date,"state":"scheduled","groupName":"当前分组","members":[{"name":"虚构学生甲","area":"教室"}],
            "plannedName":"虚构学生甲","actualName":"虚构学生甲","serviceConfirmed":false,
            "service":{"groupName":"原分组","actualName":"虚构学生乙"}}]
    })
}

#[test]
fn projection_keeps_reassigned_day_and_previous_service_separate() {
    let b = binding();
    let raw = snapshot(&b, b.today(), 4);
    let display: Display = serde_json::from_value(raw.clone()).unwrap();
    assert!(display.validate(&b));
    let payload = display.projection(display.day(b.today()).unwrap());
    assert_eq!(payload["today"]["groupName"], "当前分组");
    assert_eq!(payload["service"]["groupName"], "原分组");
    assert_eq!(payload["serviceConfirmed"], false);
    assert!(!payload.to_string().contains("studentId"));
    let mut bad = raw.clone();
    bad["days"][0].as_object_mut().unwrap().remove("service");
    assert!(serde_json::from_value::<Display>(bad).is_err());
    let mut bad = raw.clone();
    bad["classId"] = json!("different-class");
    assert!(!serde_json::from_value::<Display>(bad).unwrap().validate(&b));
    let mut bad = raw;
    bad["days"][0]["members"][0]["number"] = json!("01");
    assert!(serde_json::from_value::<Display>(bad).is_err());
}

#[test]
fn rejected_projection_and_expiry_preserve_dpapi_cache_bound_to_device() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let campus = Campus::new(root.clone());
    let b = binding();
    {
        let mut s = campus.state();
        s.stored.server = "https://classwidget.example".into();
        s.stored.binding = Some(b.clone());
    }
    let raw = snapshot(&b, b.today(), 8);
    campus.fetched(&b, Ok(raw.clone()));
    let candidate = campus.presentation().candidate.unwrap();
    campus.render_result(&candidate, true);
    let bytes = std::fs::read(&campus.store).unwrap();
    assert!(
        !bytes
            .windows(b.device_token.len())
            .any(|v| v == b.device_token.as_bytes())
    );

    let restart = Campus::new(root.clone());
    assert_eq!(
        restart
            .state()
            .stored
            .cache
            .as_ref()
            .unwrap()
            .display_revision,
        8
    );
    assert_eq!(restart.presentation().badge.as_deref(), Some("离线缓存"));
    restart.fetched(&b, Ok(snapshot(&b, b.today(), 7)));
    assert!(restart.presentation().candidate.is_none());
    let mut wrong = raw.clone();
    wrong["generation"] = json!(2);
    restart.fetched(&b, Ok(wrong));
    assert!(restart.state().receipt.is_none());
    let mut wrong = raw;
    wrong["schemaVersion"] = json!(1);
    restart.fetched(&b, Ok(wrong));
    assert_eq!(
        restart.state().receipt.as_ref().unwrap()["errorCode"],
        "UNSUPPORTED_SCHEMA"
    );
    assert_eq!(
        restart
            .state()
            .stored
            .cache
            .as_ref()
            .unwrap()
            .display_revision,
        8
    );
    let day = b.today().checked_sub_days(Days::new(1)).unwrap();
    restart.state().stored.cache = Some(serde_json::from_value(snapshot(&b, day, 8)).unwrap());
    assert!(restart.presentation().badge.unwrap().contains("排班已过期"));
    restart.revoked(&b.scope);
    assert!(!restart.presentation().replace);
    assert!(Campus::new(root.clone()).state().stored.binding.is_none());
    std::fs::remove_file(root.join("campus-device.bin")).unwrap();
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn timetable_overrides_local_profiles_only_in_memory_and_switches_terms() {
    use crate::data_core::{
        self as core, ScheduleProfile, ScheduleVersion, TeachingData, TermConfig,
    };
    use vitrine_widgets::layout::Instance;
    let b = binding();
    let date: NaiveDate = "2026-12-14".parse().unwrap();
    let mut raw = snapshot(&b, date, 4);
    let mut data = crate::schedule_manager::sample().unwrap();
    data["odd"]["1"][0]["subject"] = json!("云端课程");
    // 12/21 is also odd: a new term starts that Monday. The even-week
    // lesson intentionally has a different ID so resolving against the
    // preceding semester would create an invalid incomplete patch.
    data["even"]["1"][0]["id"] = json!("E");
    data["exceptions"] = json!([
        {"date":"2026-12-19","weekday":1,"parity":"even"},
        {"date":"2026-12-21","patches":[{"id":"1","subject":"临时课程"}]}
    ]);
    raw["timetable"] = json!({
        "timetableRevision":2,"calendarRevision":3,"data":data,
        "terms":[{"firstMonday":"2026-12-21","weeks":4},{"firstMonday":"2026-12-14","weeks":1}]
    });
    let display: Display = serde_json::from_value(raw.clone()).unwrap();
    assert!(display.validate(&b));
    let table = display.timetable.unwrap();
    let view = TimetableView::new(table.clone(), date, false, false);
    let mut local = TeachingData::default();
    for (id, week) in [("a", 7), ("b", 9)] {
        let mut own = crate::schedule_manager::sample().unwrap();
        own["odd"]["1"][0]["subject"] = json!(format!("本地课程{id}"));
        local.schedule.profiles.push(ScheduleProfile {
            id: id.into(),
            is_sample: false,
            raw_data_json: Some(own.to_string()),
            term_override: Some(TermConfig {
                fallback_current_week: week,
                ..Default::default()
            }),
            versions: vec![ScheduleVersion {
                name: format!("本地版本{id}"),
                data: own,
                ..Default::default()
            }],
            ..Default::default()
        });
        local.schedule.bindings.insert(id.into(), id.into());
    }
    let untouched = local.clone();
    for (id, theme, week) in [("a", "dark", 7), ("b", "light", 9)] {
        let entry: Instance = serde_json::from_value(json!({
            "id":id,"package":core::TEACHING_PACKAGE,"widget":"schedule","monitor":"primary",
            "x":0,"y":0,"w":6,"h":14,"settings":{"theme":theme,"dataJson":"legacy"}
        }))
        .unwrap();
        let effective = |core| core::effective_widget_settings(None, &entry, core, "2026-12-14");
        let before = effective(&local);
        let projection = view.projection(&local, id, true);
        let v: Value = serde_json::from_str(&effective(&projection)).unwrap();
        assert_eq!(v["theme"], theme);
        assert_eq!(v["currentWeek"], week);
        assert_eq!(v["firstWeekStart"], "2026-12-14");
        assert_eq!(v["dataJson"], data.to_string());
        assert!(before.contains(&format!("本地课程{id}")));
        assert_eq!(before, effective(&local));
    }
    assert_eq!(local, untouched);
    let after = TimetableView::new(
        table.clone(),
        date.checked_add_days(Days::new(7)).unwrap(),
        true,
        false,
    );
    let calendar = after.projection(&local, "calendar", false);
    assert_eq!(calendar.term.first_week_start, "2026-12-21");
    let mut settings = serde_json::Map::new();
    core::inject_teaching_into_settings(
        &mut settings,
        core::TEACHING_PACKAGE,
        "school-calendar",
        "calendar",
        &calendar,
        "2026-12-21",
    );
    assert_eq!(settings["currentWeek"], 1);
    assert_eq!(settings["totalWeeks"], 4);
    let stale = TimetableView::new(table, date, true, true);
    assert!(stale.badge().unwrap().contains("过期"));
    assert_eq!(
        stale
            .projection(&local, "a", true)
            .active_profile()
            .unwrap()
            .data["odd"]["1"],
        json!([])
    );
    raw["timetable"]["terms"][0]["firstMonday"] = json!("2026-12-14");
    assert!(!serde_json::from_value::<Display>(raw).unwrap().validate(&b));
}

#[test]
fn stale_or_invalid_timetables_cannot_replace_the_last_rendered_schedule() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let campus = Campus::new(root.clone());
    let b = binding();
    campus.state().stored.binding = Some(b.clone());
    let mut raw = snapshot(&b, b.today(), 7);
    raw["timetable"] = json!({"timetableRevision":3,"calendarRevision":2,
        "terms":[{"firstMonday":"2026-12-14","weeks":20}],
        "data":crate::schedule_manager::sample().unwrap()});
    campus.fetched(&b, Ok(raw.clone()));
    campus.render_result(&campus.presentation().candidate.unwrap(), true);
    for invalid in ["older", "removed", "overlap", "malformed"] {
        let mut bad = raw.clone();
        bad["displayRevision"] = json!(8);
        match invalid {
            "older" => bad["timetable"]["timetableRevision"] = json!(1),
            "removed" => {
                bad.as_object_mut().unwrap().remove("timetable");
            }
            "overlap" => bad["timetable"]["data"]["odd"]["1"][0]["end"] = json!("08:31"),
            _ => bad["timetable"]["terms"][0]["weeks"] = json!(0),
        }
        campus.fetched(&b, Ok(bad));
        assert!(campus.presentation().candidate.is_none());
        assert_eq!(campus.state().summary(0)["revision"], 7);
    }
    let restart = Campus::new(root.clone());
    assert_eq!(
        restart.presentation().timetable.unwrap().badge().as_deref(),
        Some("离线缓存")
    );
    restart.revoked(&b.scope);
    assert!(restart.presentation().timetable.is_none());
    std::fs::remove_file(root.join("campus-device.bin")).unwrap();
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn server_url_requires_verified_https_outside_isolated_loopback() {
    assert_eq!(
        origin("https://SCHOOL.example/api/v1/").unwrap(),
        "https://school.example"
    );
    for bad in [
        "http://school.example",
        "https://name:password@school.example",
        "https://school.example/a",
        "https://school.example/?token=one",
        "https://school.example/#secret",
    ] {
        assert!(origin(bad).is_err(), "{bad}");
    }
    assert!(valid_id(&operation_id()));
}

fn local_widget(kind: &str) -> vitrine_widgets::layout::Instance {
    serde_json::from_value(json!({
        "id":"test","package":"dev.classwidget.teaching","widget":kind,"monitor":"primary",
        "x":0,"y":0,"w":4,"h":2,"settings":{
            "showYear":true,"showWeek":true,"showProgress":true,"theme":"dark","material":"tinted","color":"teal",
            "eventName":"本地期末考","targetDate":"2030-05-10","targetTime":"10:00","startDate":"2030-01-01",
            "showDays":true,"showTargetDate":false
        }
    })).unwrap()
}

#[test]
fn calendar_without_timetable_uses_shared_terms_and_hides_weeks_during_breaks() {
    let b = binding();
    let mut raw = snapshot(&b, b.today(), 2);
    let terms =
        json!([{"firstMonday":"2026-12-14","weeks":2},{"firstMonday":"2027-01-04","weeks":12}]);
    raw["calendar"] = json!({"calendarRevision":2,"terms":terms});
    let display: Display = serde_json::from_value(raw.clone()).unwrap();
    assert!(display.validate(&b));
    let calendar = display.calendar.unwrap();
    let entry = local_widget("school-calendar");
    let values = |date: &str, expired| -> Value {
        let view = DateView::calendar(calendar.clone(), date.parse().unwrap(), true, expired);
        serde_json::from_str(&view.settings(None, &entry).0).unwrap()
    };
    let active = values("2026-12-27", false);
    assert_eq!(active["currentWeek"], 2);
    assert_eq!(active["totalWeeks"], 2);
    assert_eq!(active["theme"], "dark");
    assert_eq!(active["showYear"], true);
    assert_eq!(active["showProgress"], true);
    for (day, expired) in [
        ("2026-12-01", false),
        ("2026-12-28", false),
        ("2027-06-10", false),
        ("2027-01-05", true),
    ] {
        let hidden = values(day, expired);
        assert_eq!(hidden["showProgress"], false);
        assert_eq!(hidden["showWeek"], false);
    }
    let next = values("2027-01-05", false);
    assert_eq!(next["currentWeek"], 1);
    assert_eq!(next["totalWeeks"], 12);
    assert_eq!(entry.settings["showWeek"], true);
    for invalid in [
        json!({"firstMonday":"2026-12-21","weeks":1}),
        json!({"firstMonday":"2027-01-06","weeks":2}),
        json!({"firstMonday":"2027-01-04","weeks":0}),
    ] {
        raw["calendar"]["terms"][1] = invalid;
        assert!(
            !serde_json::from_value::<Display>(raw.clone())
                .unwrap()
                .validate(&b)
        );
    }
    raw["calendar"]["terms"] = terms.clone();
    let days = json!({"1":[],"2":[],"3":[],"4":[],"5":[]});
    raw["timetable"] = json!({"timetableRevision":1,"calendarRevision":2,"terms":terms,"data":{
        "version":1,"odd":days,"even":days,"exceptions":[]}});
    assert!(
        serde_json::from_value::<Display>(raw.clone())
            .unwrap()
            .validate(&b)
    );
    raw["timetable"]["calendarRevision"] = json!(1);
    assert!(!serde_json::from_value::<Display>(raw).unwrap().validate(&b));
}

fn event(id: &str) -> Value {
    json!({"id":id, "eventName":"校运会", "targetDate":"2030-05-01","targetTime":"08:00","startDate":"","enabled":true,"showTargetDate":true,"showDays":false,"showProgress":false})
}

#[test]
fn malformed_calendar_and_countdown_updates_cannot_replace_the_applied_snapshot() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let b = binding();
    let campus = Campus::new(root.clone());
    {
        let mut state = campus.state();
        state.stored.binding = Some(b.clone());
        state.stored.server = "https://classwidget.example".into();
    }
    let mut raw = snapshot(&b, b.today(), 10);
    raw["calendar"] = json!({"calendarRevision":0,"terms":[]});
    campus.fetched(&b, Ok(raw.clone()));
    assert!(campus.presentation().calendar.is_none());
    let candidate = campus.presentation().candidate.unwrap();
    campus.render_result(&candidate, true);
    raw["displayRevision"] = json!(11);
    raw["calendar"] = json!({"calendarRevision":2,"terms":[]});
    raw["countdowns"] = json!({"countdownRevision":3,"events":[event("a"),event("b")]});
    campus.fetched(&b, Ok(raw.clone()));
    let candidate = campus.presentation().candidate.unwrap();
    Arc::make_mut(&mut campus.state().stored.countdown_links).insert("test".into(), "a".into());
    campus.render_result(&candidate, true);
    let restart = Campus::new(root.clone());
    assert_eq!(restart.state().stored.countdown_links["test"], "a");
    assert!(restart.presentation().calendar.is_some());
    assert!(restart.presentation().countdowns.is_some());
    raw["displayRevision"] = json!(12);
    for (field, value) in [
        ("targetDate", json!("2026-02-29")),
        ("targetTime", json!("9:00")),
        ("targetTime", json!("24:00")),
        ("enabled", json!(false)),
        ("eventName", json!("　")),
        ("eventName", json!("a".repeat(81))),
        ("startDate", json!("2030-05-02")),
        ("id", json!("b")),
    ] {
        let mut bad = raw.clone();
        bad["countdowns"]["events"][0][field] = value;
        assert!(!serde_json::from_value::<Display>(bad).unwrap().validate(&b));
    }
    let mut missing_switch = raw.clone();
    missing_switch["countdowns"]["events"][0]
        .as_object_mut()
        .unwrap()
        .remove("showDays");
    restart.fetched(&b, Ok(missing_switch));
    assert!(restart.presentation().candidate.is_none());
    for key in ["calendar", "countdowns"] {
        let mut bad = raw.clone();
        bad.as_object_mut().unwrap().remove(key);
        restart.fetched(&b, Ok(bad));
        assert!(restart.presentation().candidate.is_none());
    }
    let mut cleared = raw;
    cleared["countdowns"]["events"] = json!([]);
    for rev in [2, 3] {
        cleared["countdowns"]["countdownRevision"] = json!(rev);
        restart.fetched(&b, Ok(cleared.clone()));
        assert!(restart.presentation().candidate.is_none());
    }
    cleared["countdowns"]["countdownRevision"] = json!(4);
    restart.fetched(&b, Ok(cleared));
    let candidate = restart.presentation().candidate.unwrap();
    restart.render_result(&candidate, true);
    assert!(candidate.countdowns.as_ref().unwrap().events.is_empty());
    assert!(
        Campus::new(root.clone())
            .state()
            .stored
            .countdown_links
            .is_empty()
    );
    restart.revoked(&b.scope);
    assert!(restart.presentation().calendar.is_none());
    assert!(restart.presentation().countdowns.is_none());
    std::fs::remove_file(root.join("campus-device.bin")).unwrap();
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn countdowns_bind_by_id_preserving_ended_events_and_local_appearance() {
    let mut exam = event("exam");
    exam["startDate"] = json!("2030-05-01");
    let mut day = event("day");
    day["eventName"] = json!("春游");
    day["targetTime"] = json!("");
    for key in ["showTargetDate", "showDays", "showProgress"] {
        day.as_object_mut().unwrap().remove(key);
    }
    let board: Arc<dates::Countdowns> = Arc::new(
        serde_json::from_value(json!({
            "countdownRevision":1,"events":[day,exam]
        }))
        .unwrap(),
    );
    assert!(board.valid());
    let entry = local_widget("countdown");
    let settings = |instance: &str, event: &str, expired| -> (Value, Option<String>) {
        let links = Arc::new(std::collections::BTreeMap::from([(
            instance.to_string(),
            event.to_string(),
        )]));
        let view = DateView::countdowns(
            board.clone(),
            links,
            "2030-05-04".parse().unwrap(),
            true,
            expired,
        );
        let (raw, badge) = view.settings(None, &entry);
        (serde_json::from_str(&raw).unwrap(), badge)
    };
    let (first, badge) = settings("test", "exam", false);
    assert_eq!(first["eventName"], "校运会");
    assert_eq!(first["targetTime"], "08:00");
    assert_eq!(first["startDate"], "2030-05-01");
    assert_eq!(first["showTargetDate"], true);
    assert_eq!(first["showDays"], false);
    assert_eq!(first["showProgress"], false);
    assert_eq!(first["theme"], "dark");
    assert_eq!(first["color"], "teal");
    assert_eq!(first["material"], "tinted");
    assert_eq!(badge.as_deref(), Some("离线缓存"));
    let (old, _) = settings("test", "day", false);
    assert_eq!(old["eventName"], "春游");
    assert_eq!(old["targetTime"], "");
    assert_eq!(old["startDate"], "");
    assert_eq!(old["showTargetDate"], true);
    assert_eq!(old["showDays"], true);
    assert_eq!(old["showProgress"], true);
    let (local, badge) = settings("other", "exam", false);
    assert_eq!(local["eventName"], "");
    assert_eq!(local["targetDate"], "");
    assert!(badge.is_none());
    assert_eq!(settings("test", "withdrawn", false).0, local);
    let (expired, badge) = settings("test", "exam", true);
    assert_eq!(expired, local);
    assert!(badge.unwrap().contains("已过期"));
    assert_eq!(entry.settings["eventName"], "本地期末考");
}

fn announcement(id: &str, date: NaiveDate) -> Value {
    json!({"id":id, "title":"重要通知", "body":"请准时到达", "priority":"important","contentRevision":1,
        "startDate":date,"endDate":"","updatedAt":"2026-12-20T05:00:00Z","pinned":false})
}

#[test]
fn announcements_only_show_published_items_and_filter_by_school_day() {
    use crate::data_core::{AnnouncementItem, AnnouncementPriority, TeachingData};
    let date: NaiveDate = "2026-12-21".parse().unwrap();
    let mut past = announcement("past", date.pred_opt().unwrap());
    past["endDate"] = json!(date.pred_opt().unwrap());
    let mut now = announcement("same", date);
    now["endDate"] = json!(date);
    let feed = Arc::new(
        serde_json::from_value(json!({"announcementRevision":1,
        "items":[past,now,announcement("next",date.succ_opt().unwrap())]}))
        .unwrap(),
    );
    let mut teaching = TeachingData::default();
    let local = AnnouncementItem {
        id: "same".into(),
        title: "本机通知".into(),
        body: "内容".into(),
        priority: AnnouncementPriority::Important,
        updated_at: "2030".into(),
        ..Default::default()
    };
    teaching.announcement.items = vec![
        local.clone(),
        AnnouncementItem {
            id: "pin".into(),
            pinned: true,
            ..local
        },
    ];
    let render = |date, expired| {
        let view = AnnouncementView::new(Arc::clone(&feed), date, true, expired);
        let (raw, badge) = view.settings(None, &local_widget("announcement"));
        let result: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(result["theme"], "dark");
        assert!(!raw.contains("contentRevision"));
        assert_eq!(badge.is_some(), !expired);
        result["_teaching"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(render(date, false), ["school:same"]);
    assert_eq!(render(date.succ_opt().unwrap(), false), ["school:next"]);
    assert!(render(date, true).is_empty());
    assert_eq!(teaching.announcement.items.len(), 2);
}

#[test]
fn alerts_are_scoped_versioned_and_separate_from_application_receipts() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let campus = Campus::new(root.clone());
    let b = binding();
    {
        let mut s = campus.state();
        s.stored.binding = Some(b.clone());
        s.stored.server = "https://classwidget.example".into();
    }
    let mut raw = snapshot(&b, b.today(), 8);
    let mut normal = announcement("notice", b.today());
    normal["priority"] = json!("normal");
    raw["announcements"] = json!({"announcementRevision":1,"items":[announcement("current",b.today()),normal,
        announcement("future",b.today().succ_opt().unwrap())]});
    let apply = |campus: &Campus, raw: &Value| {
        campus.fetched(&b, Ok(raw.clone()));
        let d = campus.presentation().candidate.unwrap();
        campus.render_result(&d, true);
    };
    apply(&campus, &raw);
    assert_eq!(
        campus.state().receipt.as_ref().unwrap()["announcementRevision"],
        1
    );
    let alerts = campus.pending_alerts(true);
    assert_eq!(alerts.len(), 1);
    campus.mark_shown(&alerts[0]);
    let restart = Campus::new(root.clone());
    assert!(restart.pending_alerts(true).is_empty());
    assert_eq!(restart.pending_alerts(false).len(), 1);
    assert!(restart.confirm_alert(&alerts[0]).is_err());
    for key in [
        "priority",
        "contentRevision",
        "title",
        "startDate",
        "endDate",
    ] {
        let mut bad = raw.clone();
        bad["announcements"]["items"][0][key] = match key {
            "priority" => json!("urgent"),
            "contentRevision" => json!(0),
            "title" => json!(" "),
            _ => json!("2026-02-30"),
        };
        assert!(!serde_json::from_value::<Display>(bad).unwrap().validate(&b));
    }
    let mut dropped = raw.clone();
    dropped.as_object_mut().unwrap().remove("announcements");
    restart.fetched(&b, Ok(dropped));
    assert!(restart.presentation().candidate.is_none());
    assert!(
        restart
            .state()
            .receipt
            .as_ref()
            .unwrap()
            .get("announcementRevision")
            .is_none()
    );
    raw["displayRevision"] = json!(9);
    raw["announcements"]["announcementRevision"] = json!(2);
    raw["announcements"]["items"][0]["pinned"] = json!(true);
    apply(&restart, &raw);
    assert!(restart.pending_alerts(true).is_empty());
    raw["displayRevision"] = json!(10);
    raw["announcements"]["announcementRevision"] = json!(3);
    raw["announcements"]["items"][0]["title"] = json!("内容变动");
    restart.fetched(&b, Ok(raw.clone()));
    assert!(restart.presentation().candidate.is_none());
    raw["announcements"]["items"][0]["contentRevision"] = json!(2);
    apply(&restart, &raw);
    assert_eq!(restart.pending_alerts(true).len(), 1);
    assert!(restart.alert_state(&alerts[0]).is_none());
    assert!(restart.confirm_alert(&alerts[0]).is_err());
    restart.revoked(&b.scope);
    assert!(restart.pending_alerts(false).is_empty());
    std::fs::remove_file(root.join("campus-device.bin")).unwrap();
    std::fs::remove_dir(root).unwrap();
}

fn attendance_snapshot(b: &Binding) -> Value {
    let mut raw = snapshot(b, b.today(), 6);
    raw["attendance"] = json!({
        "date":b.today(),"attendanceRevision":2,"rosterRevision":1,"expectedCount":4,
        "morning":{"marked":true,"presentCount":3,"lateCount":1,"leaveCount":1,
            "entries":[{"name":"虚构甲","status":"late"},{"name":"虚构乙","status":"leave"}]},
        "afternoon":{"marked":false,"presentCount":0,"lateCount":0,"leaveCount":0,"entries":[]},
        "lateRanking":[{"name":"虚构甲","count":1}],"leaveRanking":[{"name":"虚构乙","count":2}]
    });
    raw
}

#[test]
fn attendance_projection_validates_periods_identity_and_school_midnight() {
    let b = binding();
    let raw = attendance_snapshot(&b);
    let d: Display = serde_json::from_value(raw.clone()).unwrap();
    assert!(d.validate(&b));
    let mut bad = raw.clone();
    bad["attendance"]["morning"]["entries"][0]["number"] = json!("01");
    assert!(serde_json::from_value::<Display>(bad).is_err());
    for field in ["morning", "afternoon"] {
        let mut bad = raw.clone();
        bad["attendance"][field]["presentCount"] = json!(4);
        assert!(!serde_json::from_value::<Display>(bad).unwrap().validate(&b));
    }
    let view = |today| {
        attendance::AttendanceView::new(d.attendance.clone().unwrap(), today, true, false).payload()
    };
    let offline = view(b.today());
    assert_eq!(offline["offline"], true);
    assert_eq!(offline["morning"]["presentCount"], 3);
    assert_eq!(offline["afternoon"]["marked"], false);
    assert_eq!(offline["rankings"]["leave"][0]["count"], 2);
    assert!(offline.get("rosterRevision").is_none());
    let next = view(b.today().succ_opt().unwrap());
    assert_eq!(next["expired"], true);
    assert_eq!(next["morning"]["marked"], false);
    assert!(!next.to_string().contains("虚构"));
}

#[test]
fn attendance_first_render_failure_never_reactivates_local_records() {
    let b = binding();
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let campus = Campus::new(root.clone());
    {
        let mut s = campus.state();
        s.stored.binding = Some(b.clone());
        s.stored.server = "https://classwidget.example".into();
    }
    let mut raw = attendance_snapshot(&b);
    campus.fetched(&b, Ok(raw.clone()));
    campus.render_result(&campus.presentation().candidate.unwrap(), false);
    let restart = Campus::new(root.clone());
    assert!(restart.state().stored.attendance_managed);
    assert!(restart.state().attendance_target().is_err());
    assert_eq!(
        restart.presentation().attendance.unwrap().payload()["expired"],
        true
    );
    restart.fetched(&b, Ok(snapshot(&b, b.today(), 7)));
    assert!(restart.presentation().candidate.is_none());
    restart.fetched(&b, Ok(raw.clone()));
    restart.render_result(&restart.presentation().candidate.unwrap(), true);
    assert!(restart.state().attendance_target().unwrap().is_some());
    raw["displayRevision"] = json!(8);
    raw["attendance"]["lateRanking"][0]["count"] = json!(2);
    restart.fetched(&b, Ok(raw));
    assert!(restart.presentation().candidate.is_none());
    assert_eq!(
        restart.presentation().attendance.unwrap().payload()["rankings"]["late"][0]["count"],
        1
    );
    restart.revoked(&b.scope);
    assert!(!restart.state().stored.attendance_managed);
    std::fs::remove_file(root.join("campus-device.bin")).unwrap();
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn legacy_notification_still_shows_banner_once() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let campus = Campus::new(root.clone());
    let b = binding();
    {
        let mut s = campus.state();
        s.stored.binding = Some(b.clone());
        s.stored.server = "https://classwidget.example".into();
    }
    let mut raw = snapshot(&b, b.today(), 10);
    let mut item = announcement("spoken", b.today());
    item["speak"] = json!(true);
    raw["announcements"] = json!({"announcementRevision":1,"items":[item]});
    campus.fetched(&b, Ok(raw.clone()));
    let candidate = campus.presentation().candidate.unwrap();
    campus.render_result(&candidate, true);
    let alert = campus.pending_alerts(true).pop().unwrap();
    assert!(campus.mark_shown(&alert));
    assert!(!campus.mark_shown(&alert));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn duty_badges_resolve_same_names_by_id_and_reject_confirmed_edits() {
    let b = binding();
    let mut raw = snapshot(&b, b.today(), 10);
    let day = &mut raw["days"][0];
    day["groupId"] = json!("group-1");
    day["actualStudentId"] = json!("alpha");
    day["members"] = json!([
      {"studentId":"alpha","area":"教室","name":"虚构学生甲","leaderCount":0},
      {"studentId":"beta","area":"教室","name":"虚构学生甲","leaderCount":12}
    ]);
    let d: Display = serde_json::from_value(raw.clone()).unwrap();
    assert!(d.validate(&b));
    let day = d.day(b.today()).unwrap();
    assert!(day.nominee("beta").is_err());
    let today = d.projection(day)["today"].clone();
    assert_eq!(today["people"][0]["count"], 0);
    assert_eq!(today["people"][1]["count"], 12);
    assert_eq!(today["people"][1]["isLeader"], false);
    assert_eq!(today["slots"][0]["memberIds"], json!(["alpha", "beta"]));
    raw["days"][0]["service"] = Value::Null;
    let d: Display = serde_json::from_value(raw.clone()).unwrap();
    let day = d.day(b.today()).unwrap();
    assert!(day.nominee("beta").is_ok());
    assert!(day.nominee("alpha").is_err());
    assert!(day.nominee("other").is_err());
    raw["days"][0]["members"][1]["leaderCount"] = Value::Null;
    assert!(!serde_json::from_value::<Display>(raw).unwrap().validate(&b));
}

#[test]
fn legacy_notice_flag_is_inert_but_text_cannot_change_at_same_revision() {
    let b = binding();
    let mut raw = snapshot(&b, b.today(), 6);
    raw["announcements"] =
        json!({"announcementRevision":1,"items":[announcement("spoken",b.today())]});
    let old: Display = serde_json::from_value(raw.clone()).unwrap();
    raw["announcements"]["items"][0]["speak"] = json!(true);
    let new: Display = serde_json::from_value(raw.clone()).unwrap();
    assert!(!new.stale_announcements(&old));
    assert!(!old.stale_announcements(&new));
    assert!(
        serde_json::to_value(&new).unwrap()["announcements"]["items"][0]
            .get("speak")
            .is_none()
    );
    raw["announcements"]["items"][0]["body"] = json!("消息已变更");
    let tampered: Display = serde_json::from_value(raw).unwrap();
    assert!(tampered.stale_announcements(&old));
}

#[test]
fn chimes_follow_only_new_live_content_after_successful_display() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let campus = Campus::new(root.clone());
    let b = binding();
    {
        let mut s = campus.state();
        s.stored.binding = Some(b.clone());
        s.stored.server = "https://classwidget.example".into();
    }
    let push = |rev: u64, priority: &str, content: u64, on: bool, expected: bool| {
        let mut raw = snapshot(&b, b.today(), rev);
        let mut n = announcement(priority, b.today());
        n["priority"] = json!(priority);
        n["contentRevision"] = json!(content);
        n["chime"] = json!(on);
        raw["announcements"] = json!({"announcementRevision":rev,"items":[n]});
        campus.fetched(&b, Ok(raw));
        let d = campus.presentation().candidate.expect("valid feed");
        assert_eq!(campus.state().chime_candidate, expected);
        campus.render_result(&d, true);
        assert!(!campus.state().chime_candidate);
        assert_eq!(
            campus
                .state()
                .stored
                .cache
                .as_ref()
                .unwrap()
                .display_revision,
            rev
        );
    };
    push(1, "important", 1, true, false);
    push(2, "normal", 1, true, true);
    push(3, "normal", 1, false, false);
    push(4, "normal", 1, true, false);
    push(5, "important", 2, true, true);
    campus.reconnected(&b.scope);
    push(6, "normal", 2, true, false);
    push(7, "important", 3, false, false);
    push(8, "normal", 3, true, true);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn first_publication_after_empty_class_baseline_chimes() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let campus = Campus::new(root.clone());
    let b = binding();
    {
        let mut s = campus.state();
        s.stored.binding = Some(b.clone());
        s.stored.server = "https://classwidget.example".into();
    }
    campus.fetched(&b, Ok(snapshot(&b, b.today(), 1)));
    let baseline = campus.presentation().candidate.unwrap();
    campus.render_result(&baseline, true);
    let mut raw = snapshot(&b, b.today(), 2);
    let mut n = announcement("first", b.today());
    n["chime"] = json!(true);
    n["priority"] = json!("normal");
    raw["announcements"] = json!({"announcementRevision":1,"items":[n]});
    campus.fetched(&b, Ok(raw));
    assert!(campus.state().chime_candidate);
    let candidate = campus.presentation().candidate.unwrap();
    campus.render_result(&candidate, true);
    assert!(!campus.state().chime_candidate);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn push_loss_is_not_http_failure_and_freshness_is_bounded() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let c = Campus::new(root.clone());
    let b = binding();
    c.state().stored.binding = Some(b.clone());
    c.reconnected(&b.scope);
    c.fetched(&b, Ok(snapshot(&b, b.today(), 7)));
    let d = c.presentation().candidate.unwrap();
    c.render_result(&d, true);
    c.take_refresh(&b.scope);
    c.ws_lost(&b.scope);
    assert!(c.take_refresh(&b.scope));
    assert!(!c.state().realtime);
    assert!(c.state().online);
    assert_ne!(c.presentation().badge.as_deref(), Some("离线缓存"));
    c.fetched(
        &b,
        Err(Failure {
            status: 503,
            body: Value::Null,
        }),
    );
    assert_eq!(c.presentation().badge.as_deref(), Some("离线缓存"));
    c.reconnected(&b.scope);
    assert!(!c.state().online);
    c.fetched(&b, Ok(snapshot(&b, b.today(), 7)));
    assert!(c.state().online);
    c.state().validated = Instant::now().checked_sub(Duration::from_secs(91));
    assert_eq!(c.presentation().badge.as_deref(), Some("离线缓存"));
    assert!(!c.state().online);
    c.ws_lost(&b.scope);
    c.fetched(&b, Ok(snapshot(&b, b.today(), 7)));
    assert!(c.state().online);
    c.fetched(
        &b,
        Err(Failure {
            status: 401,
            body: json!({"code":"BINDING_REVOKED"}),
        }),
    );
    c.fetched(&b, Ok(snapshot(&b, b.today(), 9)));
    assert!(!c.presentation().bound);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn desktop_does_not_wait_on_state_lock_or_reveal_prior_class() {
    let root = std::env::temp_dir().join(operation_id());
    let c = Arc::new(Campus::new(root));
    let b = binding();
    c.state().stored.binding = Some(b.clone());
    c.fetched(&b, Ok(snapshot(&b, b.today(), 1)));
    let candidate = c.presentation().candidate.unwrap();
    let held = c.state();
    let other = c.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        assert!(!other.presentation().bound);
        assert!(other.pending_alerts(true).is_empty());
        other.render_result(&candidate, true);
        tx.send(()).unwrap();
    });
    let response = rx.recv_timeout(Duration::from_millis(500));
    drop(held);
    worker.join().unwrap();
    response.unwrap();
    assert!(c.presentation().candidate.is_some());
}

#[test]
fn stale_stage_cannot_undo_revocation_or_acknowledge_a_superseded_display() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let c = Campus::new(root.clone());
    let b = binding();
    c.state().stored.binding = Some(b.clone());
    // Hold the worker until its staging phase can be interleaved deterministically.
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    c.writer.set(tx).unwrap();
    for rev in 1..=2 {
        c.fetched(&b, Ok(snapshot(&b, b.today(), rev)));
        let d = c.presentation().candidate.unwrap();
        c.render_result(&d, true);
        rx.try_recv().unwrap();
        assert!(c.state().receipt.is_none());
        c.write_snapshot_with(|tmp, data| {
            storage::stage(tmp, data).unwrap();
            assert!(c.presentation().bound);
            if rev == 1 {
                c.fetched(&b, Ok(snapshot(&b, b.today(), 2)));
            } else {
                c.revoked(&b.scope);
            }
            true
        });
        assert!(c.state().receipt.is_none());
        assert!(storage::load(&c.store).unwrap().cache.is_none());
        assert!(!c.store.with_extension("stage").exists());
    }
    assert!(!c.presentation().bound);
    assert!(storage::load(&c.store).unwrap().binding.is_none());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cache_writer_commits_once_and_keeps_last_good_snapshot_on_failure() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let c = Arc::new(Campus::new(root.clone()));
    let b = binding();
    c.state().stored.binding = Some(b.clone());
    c.start_writer();
    for rev in 1..=2 {
        if rev == 2 {
            std::fs::create_dir(c.store.with_extension("stage")).unwrap();
        }
        c.fetched(&b, Ok(snapshot(&b, b.today(), rev)));
        let d = c.presentation().candidate.unwrap();
        for _ in 0..30 {
            c.render_result(&d, true);
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while c.state().rendered.is_some() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        let receipt = c.state().receipt.clone().unwrap();
        assert_eq!(receipt["displayRevision"], rev);
        assert_eq!(
            receipt["status"],
            if rev == 1 { "applied" } else { "failed" }
        );
        assert_eq!(
            storage::load(&c.store)
                .unwrap()
                .cache
                .unwrap()
                .display_revision,
            1
        );
        assert_eq!(c.state().stored.cache.as_ref().unwrap().display_revision, 1);
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn banner_and_confirmation_win_over_an_older_staged_write_and_survive_failure() {
    let root = std::env::temp_dir().join(operation_id());
    std::fs::create_dir(&root).unwrap();
    let c = Campus::new(root.clone());
    let b = binding();
    c.state().stored.binding = Some(b.clone());
    let paint = |revision| {
        let mut raw = snapshot(&b, b.today(), revision);
        raw["announcements"] = json!({"announcementRevision":1,"items":[announcement("first",b.today()),announcement("second",b.today())]});
        c.fetched(&b, Ok(raw));
        let d = c.presentation().candidate.unwrap();
        c.render_result(&d, true);
    };
    paint(1);
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    c.writer.set(tx).unwrap();
    paint(2);
    rx.try_recv().unwrap();
    c.write_snapshot_with(|tmp, data| {
        storage::stage(tmp, data).unwrap();
        let alert = c.pending_alerts(true).remove(0);
        assert!(c.mark_shown(&alert));
        true
    });
    assert_eq!(c.state().stored.cache.as_ref().unwrap().display_revision, 1);
    assert_eq!(c.pending_alerts(true).len(), 1);
    rx.try_recv().unwrap();
    c.write_snapshot_with(|tmp, data| {
        storage::stage(tmp, data).unwrap();
        // Simulate the durable commit of an already acknowledged notice.
        let mut state = c.state();
        state.stored.confirmed_alerts.insert("second".into(), 1);
        c.persist(&state.stored).unwrap();
        true
    });
    assert_eq!(c.state().stored.cache.as_ref().unwrap().display_revision, 1);
    rx.try_recv().unwrap();
    c.write_snapshot_with(|tmp, data| storage::stage(tmp, data).is_ok());
    paint(3);
    rx.try_recv().unwrap();
    c.write_snapshot_with(|_, _| false);
    c.fetched(
        &b,
        Err(Failure {
            status: 503,
            body: Value::Null,
        }),
    );
    let persisted = storage::load(&c.store).unwrap();
    assert_eq!(persisted.cache.unwrap().display_revision, 2);
    assert_eq!(persisted.shown_alerts["first"], 1);
    assert_eq!(persisted.confirmed_alerts["second"], 1);
    assert_eq!(c.state().receipt.as_ref().unwrap()["status"], "failed");
    assert!(c.pending_alerts(true).is_empty());
    assert_eq!(c.pending_alerts(false).len(), 1);
    std::fs::remove_dir_all(root).unwrap();
}
