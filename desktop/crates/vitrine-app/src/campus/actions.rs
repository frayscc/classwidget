use super::*;

pub(super) struct Ticket {
    pub(super) epoch: u64,
    id: String,
    scope: Scope,
    date: NaiveDate,
    body: Value,
    label: String,
    expires: Instant,
}

fn leave_reason(reason: &str) -> &str {
    match reason {
        "NO_SOURCE" => "班级尚未指定考勤来源",
        "SOURCE_OFFLINE" => "考勤来源离线",
        "STALE" => "考勤核验已过期",
        "INCOMPLETE_MAPPING" => "考勤名单映射不完整",
        "DATE_CHANGED" => "学校日期已变更",
        "SOURCE_CHANGED" => "考勤来源已变更",
        _ => "暂无可用的今日请假记录",
    }
}

impl Campus {
    pub(super) fn prepare_duty(&self, epoch: u64, number: Option<&str>) -> Result<Value, String> {
        let api = crate::security::campus_authorize(epoch, || self.duty_api())?;
        let b = api.binding.as_ref().unwrap();
        let ctx = api.context()?;
        if ctx.day.sealed || ctx.day.state != DayState::Scheduled {
            return Err("今日没有可登记的云端值日安排".into());
        }
        let mut body = json!({"operationId":operation_id(),"date":ctx.today,"guard":ctx.day.guard});
        let student = if let Some(number) = number {
            let mut students = ctx.students.iter().filter(|s| s.number == number.trim());
            let student = students.next().ok_or("此班级未找到该学号")?;
            if students.next().is_some() {
                return Err("此班级学号存在歧义，请在 Studio 核对".into());
            }
            body["type"] = json!("skip");
            body["studentId"] = json!(student.student_id);
            student
        } else {
            if ctx.day.service.is_some() {
                return Err("今日已有履职确认".into());
            }
            let id = ctx
                .day
                .actual_student_id
                .as_deref()
                .ok_or("尚未安排今日组长")?;
            let group = ctx.day.group.as_ref().ok_or("尚未安排今日分组")?;
            let student = ctx
                .students
                .iter()
                .find(|s| s.student_id == id)
                .ok_or("今日组长身份已失效")?;
            body["type"] = json!("confirm");
            body["groupId"] = json!(group.id);
            body["actualStudentId"] = json!(student.student_id);
            student
        };
        let leave = api
            .call(
                "GET",
                &format!(
                    "/device/duty/leave?date={}&studentId={}",
                    ctx.today, student.student_id
                ),
                None,
            )
            .map_err(|e| e.message())?;
        if leave["date"] != ctx.today.to_string()
            || leave["studentId"] != student.student_id
            || leave["leaveRevision"] != ctx.day.guard.leave_revision
        {
            return Err("请假信息刚刚变化，请重新核对".into());
        }
        let action = if number.is_some() {
            "登记逃值日"
        } else {
            "确认组长履职"
        };
        let mut note = match leave["state"].as_str() {
            Some("clear") => String::from("今日请假已核验。"),
            Some("present") => {
                let periods = leave["leavePeriods"].as_array();
                let has = |slot: &str| periods.is_some_and(|v| v.iter().any(|p| p == slot));
                let when = match (has("morning"), has("afternoon")) {
                    (true, true) => "今日上午、下午",
                    (true, false) => "今日上午",
                    (false, true) => "今日下午",
                    _ => "今日",
                };
                format!("该生{when}已请假，请核实后决定。")
            }
            Some("unknown") => format!(
                "暂时无法核实今日请假，请先向学生或考勤负责人核实。\n{}。",
                leave_reason(leave["reason"].as_str().unwrap_or(""))
            ),
            _ => return Err("请假核验响应无效".into()),
        };
        if leave["state"] == "present" || (number.is_some() && leave["state"] == "unknown") {
            note.push_str("\n继续时需使用服务签发的一次性复核凭证。");
        }
        let label = format!(
            "{} · {} · {}（学号 {}）",
            b.class_name, ctx.today, student.name, student.number
        );
        let ticket = Ticket {
            epoch,
            id: operation_id(),
            scope: b.scope.clone(),
            date: ctx.today,
            body,
            label,
            expires: Instant::now() + Duration::from_secs(60),
        };
        self.save_ticket(ticket, action, &note)
    }

    fn duty_api(&self) -> Result<Api, String> {
        let s = self.ui_state().ok_or("同步中，请稍后重试")?;
        let binding = s.stored.binding.as_ref().ok_or("设备未绑定")?;
        if !s.online
            || !s.stored.activated
            || s.stored
                .cache
                .as_ref()
                .filter(|d| d.valid_until > Utc::now())
                .and_then(|d| d.day(binding.today()))
                .is_none_or(|d| d.state != DayState::Scheduled)
        {
            return Err("请联网同步今日值日安排后再登记".into());
        }
        if s.stored.pending_operation.is_some() {
            return Err("正在核对原操作结果，请勿重复登记".into());
        }
        Ok(Api::new(s.stored.server.clone(), s.stored.binding.clone()))
    }

    fn save_ticket(&self, ticket: Ticket, action: &str, note: &str) -> Result<Value, String> {
        let result =
            json!({"ticket":ticket.id,"prompt":format!("{}\n{}\n{}",ticket.label,note,action)});
        crate::security::campus_authorize(ticket.epoch, || {
            let mut s = self.ui_state().ok_or("同步中，请稍后重试")?;
            if !s.online || !s.current(&ticket.scope) {
                return Err("设备已断线或绑定改变".into());
            }
            s.ticket = Some(ticket);
            Ok(result)
        })
    }

    pub(super) fn commit_duty(&self, epoch: u64, ticket_id: &str) -> Result<Value, String> {
        self.commit_duty_with(epoch, ticket_id, || true)
    }

    fn commit_duty_with(
        &self,
        epoch: u64,
        ticket_id: &str,
        allowed: impl Fn() -> bool,
    ) -> Result<Value, String> {
        let (api, mut ticket) = crate::security::campus_authorize(epoch, || {
            let api = self.duty_api()?;
            let mut state = self.ui_state().ok_or("同步中，请稍后重试")?;
            let t = state
                .ticket
                .take()
                .filter(|t| t.epoch == epoch && t.id == ticket_id && Instant::now() < t.expires)
                .ok_or("操作已失效，请重新核对")?;
            Ok((api, t))
        })?;
        let binding = api.binding.as_ref().unwrap();
        let ctx = api.context()?;
        let guard: Guard =
            serde_json::from_value(ticket.body["guard"].clone()).map_err(|_| "修订号无效")?;
        if ctx.today != ticket.date || ctx.day.guard != guard || ctx.day.sealed {
            return Err("当日安排或请假状态有变化，请重新核对".into());
        }
        let id = ticket.body["operationId"].as_str().unwrap().to_owned();
        crate::security::campus_authorize(epoch, || {
            let mut s = self.ui_state().ok_or("同步中，请稍后重试")?;
            if !allowed()
                || !s.current(&ticket.scope)
                || !s.online
                || binding.today() != ticket.date
                || Instant::now() >= ticket.expires
                || s.stored.pending_operation.is_some()
            {
                return Err("设备已断线，绑定或登记会话已变化".into());
            }
            // Keep only the original operation ID for reconciliation across
            // restarts. No action body is queued or replayed.
            s.stored.pending_operation = Some(id.clone());
            s.operation_missing = false;
            if let Err(e) = self.persist(&s.stored) {
                s.stored.pending_operation = None;
                return Err(e);
            }
            Ok(())
        })?;
        // The authority permit above is the dispatch boundary. The network
        // wait never holds the authority or device state mutex.
        match api.call("POST", "/device/duty/actions", Some(&ticket.body)) {
            Ok(out) if out["operationId"] == id => {
                self.complete_operation(&ticket.scope, &id, "办理成功");
                Ok(json!({"message":"办理成功"}))
            }
            Ok(_) => Ok(json!({"message":"正在核对原操作结果"})),
            Err(e) if e.unknown() => {
                let mut s = self.state();
                if s.current(&ticket.scope) {
                    s.online = false;
                    s.roster = None;
                    s.refresh = true;
                }
                Ok(json!({"message":"正在核对原操作结果"}))
            }
            Err(e) => {
                if e.revoked() {
                    self.revoked(&ticket.scope);
                    return Err(e.message());
                }
                self.complete_operation(&ticket.scope, &id, "");
                let code = e.code();
                if e.status == 409
                    && matches!(code, "LEAVE_PRESENT" | "LEAVE_UNKNOWN")
                    && ticket.body["challengeId"].is_null()
                {
                    let challenge = e.body["challengeId"]
                        .as_str()
                        .filter(|id| valid_id(id))
                        .ok_or("复核凭证无效")?;
                    let seconds = e.body["expiresIn"]
                        .as_u64()
                        .filter(|v| (1..=300).contains(v))
                        .ok_or("复核凭证无效")?;
                    ticket.id = operation_id();
                    ticket.expires = Instant::now() + Duration::from_secs(seconds);
                    ticket.body["operationId"] = json!(operation_id());
                    ticket.body["challengeId"] = json!(challenge);
                    let reason = if code == "LEAVE_PRESENT" {
                        "该生今日已请假。"
                    } else {
                        leave_reason(e.body["reason"].as_str().unwrap_or(""))
                    };
                    return self.save_ticket(ticket, "已核实，仍办理", reason);
                }
                Err(e.message())
            }
        }
    }
}

pub fn card_skip(
    epoch: u64,
    date: &str,
    number: &str,
    identity: String,
    active: &std::sync::atomic::AtomicBool,
) -> Result<String, String> {
    let allowed = || active.load(std::sync::atomic::Ordering::Acquire);
    let c = service()?;
    let api = c.duty_api()?;
    if !allowed()
        || card_identity().as_deref() != Some(identity.as_str())
        || api
            .binding
            .as_ref()
            .is_none_or(|b| b.today().to_string() != date)
    {
        return Err("学校日期已变更，请重新打开登记".into());
    }
    let mut result = c.command(
        epoch,
        Command::PrepareDuty {
            number: Some(number.to_owned()),
        },
    )?;
    while let Some(ticket) = result["ticket"].as_str() {
        if !allowed() || crate::security::epoch() != Some(epoch) {
            return Err("登记会话已失效".into());
        }
        use windows::{Win32::UI::WindowsAndMessaging::*, core::HSTRING};
        if unsafe {
            MessageBoxW(
                None,
                &HSTRING::from(result["prompt"].as_str().unwrap_or("请核对登记")),
                &HSTRING::from("校内值日登记"),
                MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
            )
        } != IDYES
        {
            return Err("已取消登记".into());
        }
        let _running = c
            .operation
            .try_lock()
            .map_err(|_| "另一项联网操作正在进行")?;
        result = c.commit_duty_with(epoch, ticket, allowed)?;
    }
    Ok(result["message"].as_str().unwrap_or("正在核对").into())
}

pub fn card_identity() -> Option<String> {
    let s = service().ok()?.ui_state()?;
    let scope = &s.stored.binding.as_ref()?.scope;
    Some(format!("{}:{}", scope.binding_id, scope.generation))
}

pub fn card_date() -> String {
    service()
        .ok()
        .and_then(|c| {
            c.ui_state()?
                .stored
                .binding
                .as_ref()
                .map(|b| b.today().to_string())
        })
        .unwrap_or_else(crate::schedule_manager::today)
}
pub fn card_available() -> bool {
    service().is_ok_and(|c| c.duty_api().is_ok())
}

// Resolve the clicked ID against the actual applied projection. Never accept a
// widget-provided name, date, class, count or roster as authority for a write.
pub fn card_nominate(epoch: u64, id: &str, settings: &str) {
    use windows::{Win32::UI::WindowsAndMessaging::*, core::HSTRING};
    static SHOWING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let Ok(c) = service() else { return };
    let Ok(visible) = serde_json::from_str::<Value>(settings) else {
        return;
    };
    let Some(identity) = card_identity() else {
        return;
    };
    if SHOWING.swap(true, Ordering::AcqRel) {
        return;
    }
    let id = id.to_owned();
    let spawned = std::thread::Builder::new()
        .name("duty-nominate".into())
        .spawn(move || {
            let result = c.nominate(epoch, &id, &identity, &visible["_teaching"]);
            if let Err(message) = result
                && crate::security::epoch() == Some(epoch)
            {
                unsafe {
                    let _ = MessageBoxW(
                        None,
                        &HSTRING::from(message),
                        &HSTRING::from("今日组长"),
                        MB_OK | MB_ICONINFORMATION,
                    );
                }
            }
            SHOWING.store(false, Ordering::Release);
        });
    if spawned.is_err() {
        SHOWING.store(false, Ordering::Release);
    }
}

impl Campus {
    fn nominate(
        &self,
        epoch: u64,
        id: &str,
        identity: &str,
        visible: &Value,
    ) -> Result<(), String> {
        use windows::{Win32::UI::WindowsAndMessaging::*, core::HSTRING};
        let active = || !crate::runtime::EDITING.load(Ordering::Acquire);
        let _running = self
            .operation
            .try_lock()
            .map_err(|_| "另一项联网操作正在进行")?;
        let api = crate::security::campus_authorize(epoch, || self.duty_api())?;
        let binding = api.binding.as_ref().unwrap();
        let date = binding.today();
        let day = {
            let s = self.state();
            let display = s.stored.cache.as_ref().ok_or("请先同步今日值日安排")?;
            let day = display.day(date).ok_or("请先同步今日值日安排")?;
            if !display.matches(binding)
                || display.projection(day) != *visible
                || s.candidate.is_some()
            {
                return Err("值日安排正在更新，请稍后重新选择。".into());
            }
            day.clone()
        };
        let name = day.nominee(id)?;
        let ctx = api.context()?;
        let group = day.group_id.as_deref().ok_or("请更新服务端后再试")?;
        if !active()
            || ctx.today != date
            || ctx.day.sealed
            || ctx.day.service.is_some()
            || ctx.day.group.as_ref().map(|g| g.id.as_str()) != Some(group)
            || ctx.day.actual_student_id != day.actual_student_id
            || card_identity().as_deref() != Some(identity)
        {
            return Err("当日安排已变化，请重新同步。".into());
        }
        let target = ctx
            .students
            .iter()
            .find(|p| p.student_id == id && p.name == name)
            .ok_or("学生信息已变化，请重新同步。")?;
        let ticket = Ticket {
            epoch,
            id: operation_id(),
            scope: binding.scope.clone(),
            date,
            body: json!({"operationId":operation_id(),"date":date,"type":"nominate","groupId":group,"actualStudentId":id,"guard":ctx.day.guard}),
            label: format!("{} · {} · {}", binding.class_name, date, day.title()),
            expires: Instant::now() + Duration::from_secs(60),
        };
        let key = ticket.id.clone();
        let action = format!("将 {name}（学号 {}）指定为今天的组长？", target.number);
        let prompt = format!(
            "{}\n\n{}\n仅今天生效，不修改后续排班。",
            ticket.label, action
        );
        crate::security::campus_authorize(epoch, || Ok(()))?;
        if unsafe {
            MessageBoxW(
                None,
                &HSTRING::from(prompt),
                &HSTRING::from("更换今日组长"),
                MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2,
            )
        } != IDYES
        {
            return Ok(());
        }
        if !active() || card_identity().as_deref() != Some(identity) {
            return Err("登记会话已变化".into());
        }
        self.save_ticket(ticket, &action, "")?;
        let response = self.commit_duty_with(epoch, &key, active)?;
        if response["message"] != "办理成功" {
            return Err("正在核对操作结果，请稍后查看今日组长。".into());
        }
        Ok(())
    }
}
