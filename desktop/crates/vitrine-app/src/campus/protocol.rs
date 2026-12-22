use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io::Read, time::Duration};
use url::Url;

pub const MAX_BODY: u64 = 8 * 1024 * 1024;
pub const MAX_REV: u64 = 9_007_199_254_740_991;

pub fn operation_id() -> String {
    // Existing OS-backed nonce generator emits URL-safe base64.
    format!(
        "cw-{}",
        classroom_security::random_nonce()
            .replace('+', "-")
            .replace('/', "_")
    )
}

pub fn origin(input: &str) -> Result<String, String> {
    let url = Url::parse(input.trim()).map_err(|_| "请输入校内 HTTPS 服务地址")?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "[::1]"));
    // Plain HTTP is for a local Mock, and requires an explicitly isolated profile.
    let mock = loopback
        && std::env::var_os("CLASSWIDGET_PHASE10_MOCK").as_deref() == Some("1".as_ref())
        && std::env::var_os("CLASSWIDGET_DATA_DIR").is_some();
    if !(url.scheme() == "https" || mock && url.scheme() == "http")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.path(), "/" | "/api/v1" | "/api/v1/")
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("请输入校内 HTTPS 服务地址，可以包含 /api/v1".into());
    }
    Ok(url.origin().ascii_serialization())
}

pub fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b))
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    pub school_id: String,
    pub class_id: String,
    pub binding_id: String,
    pub generation: u64,
}

impl Scope {
    pub fn valid(&self) -> bool {
        [&self.school_id, &self.class_id, &self.binding_id]
            .into_iter()
            .all(|id| valid_id(id))
            && self.generation <= MAX_REV
    }

    pub fn matches_event(&self, value: &Value) -> bool {
        value["bindingId"] == self.binding_id && value["generation"] == self.generation
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Binding {
    #[serde(flatten)]
    pub scope: Scope,
    pub class_name: String,
    pub time_zone: chrono_tz::Tz,
    pub device_id: String,
    pub device_token: String,
}

impl Binding {
    pub fn valid(&self) -> bool {
        self.scope.valid()
            && valid_id(&self.device_id)
            && bounded(&self.class_name, 100)
            && (1..=512).contains(&self.device_token.len())
            && self.device_token.bytes().all(|b| b.is_ascii_graphic())
    }

    pub fn today(&self) -> NaiveDate {
        Utc::now().with_timezone(&self.time_zone).date_naive()
    }
}

pub(super) fn bounded(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Person {
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    student_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    leader_count: Option<u64>,
    #[serde(deserialize_with = "nullable")]
    area: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Service {
    pub group_name: String,
    pub actual_name: String,
}

fn nullable<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    de: D,
) -> Result<Option<T>, D::Error> {
    Option::deserialize(de)
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DayState {
    Unpublished,
    OutsideTerm,
    Rest,
    Scheduled,
    BeforeAnchor,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Day {
    pub date: NaiveDate,
    pub state: DayState,
    #[serde(deserialize_with = "nullable")]
    pub group_name: Option<String>,
    members: Vec<Person>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_student_id: Option<String>,
    #[serde(deserialize_with = "nullable")]
    pub planned_name: Option<String>,
    #[serde(deserialize_with = "nullable")]
    pub actual_name: Option<String>,
    pub service_confirmed: bool,
    #[serde(deserialize_with = "nullable")]
    pub service: Option<Service>,
}

impl Day {
    pub fn title(&self) -> &str {
        self.group_name.as_deref().unwrap_or(match self.state {
            DayState::Unpublished => "排班尚未发布",
            DayState::OutsideTerm => "学期之外",
            DayState::Rest => "今日休息",
            DayState::BeforeAnchor => "轮换尚未开始",
            DayState::Scheduled => "今日值日",
        })
    }

    pub(super) fn nominee(&self, id: &str) -> Result<&str, String> {
        if self.service.is_some() || self.service_confirmed {
            return Err("今日已确认履职，请在 Studio 更正。".into());
        }
        if self.actual_student_id.as_deref() == Some(id) {
            return Err("该同学已是今日组长。".into());
        }
        self.members
            .iter()
            .find(|p| p.student_id.as_deref() == Some(id))
            .map(|p| p.name.as_str())
            .ok_or_else(|| "请选择当天值日组成员。".into())
    }

    fn valid(&self) -> bool {
        if self
            .group_id
            .as_ref()
            .is_some_and(|id| !valid_id(id) || self.state != DayState::Scheduled)
            || self.actual_student_id.as_ref().is_some_and(|id| {
                !self.members.iter().any(|p| {
                    p.student_id.as_ref() == Some(id) && self.actual_name.as_ref() == Some(&p.name)
                })
            })
            || self
                .members
                .iter()
                .any(|p| match (&p.student_id, p.leader_count) {
                    (Some(id), Some(n)) => self.group_id.is_none() || !valid_id(id) || n > MAX_REV,
                    (None, None) => self.group_id.is_some(),
                    _ => true,
                })
        {
            return false;
        }
        let names = [&self.group_name, &self.actual_name, &self.planned_name];
        names.into_iter().flatten().all(|n| bounded(n, 100))
            && self.members.len() <= 1000
            && self
                .members
                .iter()
                .all(|p| bounded(&p.name, 100) && p.area.as_ref().is_none_or(|s| bounded(s, 80)))
            && (!self.service_confirmed || self.service.is_some())
            && self
                .service
                .as_ref()
                .is_none_or(|s| bounded(&s.group_name, 100) && bounded(&s.actual_name, 100))
            && (self.state == DayState::Scheduled
                || self.members.is_empty()
                    && self.group_name.is_none()
                    && self.planned_name.is_none()
                    && self.actual_name.is_none())
            && (self.state != DayState::Scheduled || self.group_name.is_some())
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Display {
    schema_version: u8,
    school_id: String,
    class_id: String,
    binding_id: String,
    generation: u64,
    pub display_revision: u64,
    time_zone: chrono_tz::Tz,
    pub from: NaiveDate,
    to: NaiveDate,
    pub valid_until: DateTime<Utc>,
    days: Vec<Day>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timetable: Option<std::sync::Arc<super::timetable::Timetable>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar: Option<std::sync::Arc<super::timetable::Calendar>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub countdowns: Option<std::sync::Arc<super::dates::Countdowns>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attendance: Option<std::sync::Arc<super::attendance::Attendance>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub announcements: Option<std::sync::Arc<super::announcements::Announcements>>,
}

impl Display {
    pub fn validate(&self, binding: &Binding) -> bool {
        use chrono::TimeZone;
        let end = self
            .to
            .succ_opt()
            .and_then(|d| d.and_hms_opt(0, 0, 0))
            .and_then(|dt| self.time_zone.from_local_datetime(&dt).earliest());
        self.schema_version == 2
            && self.matches(binding)
            && end.is_some_and(|end| end.with_timezone(&Utc) == self.valid_until)
            && (1..=31).contains(&self.days.len())
            && self.to.signed_duration_since(self.from).num_days() == self.days.len() as i64 - 1
            && self.days.iter().enumerate().all(|(i, d)| {
                d.date.signed_duration_since(self.from).num_days() == i as i64 && d.valid()
            })
            && self.timetable.as_ref().is_none_or(|t| t.valid(self.from))
            && self
                .calendar
                .as_ref()
                .is_none_or(|c| c.valid(self.timetable.as_deref()))
            && self.countdowns.as_ref().is_none_or(|c| c.valid())
            && self.announcements.as_ref().is_none_or(|a| a.valid())
            && self.attendance.as_ref().is_none_or(|a| a.valid(self.from))
    }

    pub fn matches(&self, binding: &Binding) -> bool {
        self.school_id == binding.scope.school_id
            && self.class_id == binding.scope.class_id
            && self.binding_id == binding.scope.binding_id
            && self.generation == binding.scope.generation
            && self.display_revision <= MAX_REV
            && self.time_zone == binding.time_zone
    }

    pub fn day(&self, date: NaiveDate) -> Option<&Day> {
        self.days
            .get(usize::try_from(date.signed_duration_since(self.from).num_days()).ok()?)
    }

    pub fn projection(&self, day: &Day) -> Value {
        let mut slots: Vec<(Option<&str>, Vec<&str>)> = Vec::new();
        for p in &day.members {
            let area = p.area.as_deref();
            if let Some((_, names)) = slots.iter_mut().find(|(key, _)| *key == area) {
                names.push(&p.name);
            } else {
                slots.push((area, vec![&p.name]));
            }
        }
        let next = self
            .days
            .iter()
            .find(|d| d.date > day.date && d.state == DayState::Scheduled);
        json!({
            "configured": true, "date": day.date,
            "today": {"groupName":day.group_name, "leader":{"actual":day.actual_name},
                "flexible":day.members.iter().all(|p|p.area.is_none()),
                "people":day.members.iter().filter_map(|p|p.student_id.as_ref().map(|id|json!({
                    "id":id, "name":p.name,"count":p.leader_count,"isLeader":day.actual_student_id.as_ref()==Some(id)
                }))).collect::<Vec<_>>(),
                "slots":slots.iter().map(|(area,names)|json!({"area":area,"members":names,
                    "memberIds":day.members.iter().filter(|p|p.area.as_deref()==*area)
                        .filter_map(|p|p.student_id.as_ref()).collect::<Vec<_>>()
                })).collect::<Vec<_>>()},
            "next":next.map(|d|json!({"label":d.date.format("%m-%d").to_string(),"groupName":d.group_name})),
            "serviceConfirmed":day.service_confirmed, "service":day.service,
        })
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Student {
    pub student_id: String,
    pub number: String,
    pub name: String,
    pub active: bool,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Guard {
    pub roster_revision: u64,
    pub calendar_revision: u64,
    pub plan_revision: u64,
    pub day_revision: u64,
    pub leave_revision: u64,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    #[serde(flatten)]
    pub scope: Scope,
    pub today: NaiveDate,
    pub students: Vec<Student>,
    pub day: ContextDay,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextDay {
    date: NaiveDate,
    pub state: DayState,
    pub group: Option<Group>,
    pub actual_student_id: Option<String>,
    pub guard: Guard,
    pub service: Option<Value>,
    pub sealed: bool,
}

#[derive(Clone, Deserialize)]
pub struct Group {
    #[serde(rename = "groupId")]
    pub id: String,
}

impl Context {
    pub fn valid(&self, binding: &Binding) -> bool {
        use std::collections::HashSet;
        let mut ids = HashSet::new();
        let guard = &self.day.guard;
        self.scope == binding.scope
            && self.today == binding.today()
            && self.day.date == self.today
            && [
                guard.roster_revision,
                guard.calendar_revision,
                guard.plan_revision,
                guard.day_revision,
                guard.leave_revision,
            ]
            .into_iter()
            .all(|n| n <= MAX_REV)
            && self.students.len() <= 1000
            && self.students.iter().all(|s| {
                valid_id(&s.student_id)
                    && bounded(&s.number, 48)
                    && bounded(&s.name, 100)
                    && ids.insert(&s.student_id)
            })
            && self.day.group.as_ref().is_none_or(|g| valid_id(&g.id))
            && self
                .day
                .actual_student_id
                .as_ref()
                .is_none_or(|id| ids.contains(id))
    }
}

#[derive(Clone)]
pub struct Api {
    pub origin: String,
    pub binding: Option<Binding>,
    agent: ureq::Agent,
}

#[derive(Clone)]
pub struct Failure {
    pub status: u16,
    pub body: Value,
}

impl Failure {
    pub fn code(&self) -> &str {
        self.body["code"].as_str().unwrap_or("")
    }
    pub fn revoked(&self) -> bool {
        self.status == 401 && matches!(self.code(), "BINDING_REVOKED" | "UNAUTHENTICATED")
    }
    pub fn unknown(&self) -> bool {
        self.status == 0 || self.status >= 500
    }
    pub fn message(&self) -> String {
        match (self.status, self.code()) {
            (0, _) => "无法连接校内服务，请检查网络或 HTTPS 证书",
            (_, "PAIRING_NOT_APPROVED") => "等待班主任在 Studio 批准",
            (_, "PAIRING_EXPIRED" | "PAIRING_USED" | "PAIRING_CANCELLED") => {
                "配对码已失效，请重新发起"
            }
            (_, "BINDING_REVOKED" | "UNAUTHENTICATED") => "设备授权已失效，请重新配对",
            (
                _,
                "REVISION_CONFLICT" | "DATE_CHANGED" | "CHALLENGE_EXPIRED" | "CHALLENGE_INVALID",
            ) => "当日安排或请假状态有变化，请重新核对",
            (_, "ALREADY_RECORDED") => "当天已有此记录，请在 Studio 核对",
            (_, "IMPORT_SOURCE_CHANGED" | "IMPORT_EXPIRED") => {
                "迁移来源已变更或暂存已过期，请重新预览"
            }
            (_, "IMPORT_CONFLICT") => "云端资料有冲突，请由班主任在 Studio 核对",
            (403, _) => "服务拒绝此设备操作",
            (429, _) => "尝试过于频繁，请稍后再试",
            (500..=599, _) => "服务暂时不可用",
            _ => "服务拒绝请求，请重新核对操作和数据",
        }
        .into()
    }

    fn transport() -> Self {
        Self {
            status: 0,
            body: Value::Null,
        }
    }
}

impl Api {
    pub fn new(origin: String, binding: Option<Binding>) -> Self {
        use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
        static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
        let agent = AGENT
            .get_or_init(|| {
                ureq::Agent::config_builder()
                    .tls_config(
                        TlsConfig::builder()
                            .provider(TlsProvider::NativeTls)
                            .root_certs(RootCerts::PlatformVerifier)
                            .build(),
                    )
                    .proxy(None)
                    .timeout_global(Some(Duration::from_secs(7)))
                    .max_redirects(0)
                    .http_status_as_error(false)
                    .build()
                    .into()
            })
            .clone();
        Self {
            origin,
            binding,
            agent,
        }
    }

    pub fn call(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Value, Failure> {
        let mut req = ureq::http::Request::builder()
            .method(method)
            .uri(format!("{}/api/v1{}", self.origin, path))
            .header("Accept", "application/json");
        if let Some(b) = &self.binding {
            req = req.header("Authorization", format!("Bearer {}", b.device_token));
        }
        let response = match body {
            Some(body) => self.agent.run(
                req.header("Content-Type", "application/json")
                    .body(body.to_string())
                    .map_err(|_| Failure::transport())?,
            ),
            None => self
                .agent
                .run(req.body(()).map_err(|_| Failure::transport())?),
        }
        .map_err(|_| Failure::transport())?;
        let status = response.status().as_u16();
        let mut bytes = Vec::new();
        response
            .into_body()
            .into_reader()
            .take(MAX_BODY + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| Failure::transport())?;
        let data = (bytes.len() as u64 <= MAX_BODY)
            .then(|| serde_json::from_slice(&bytes).ok())
            .flatten();
        if (200..300).contains(&status) {
            return data.ok_or_else(Failure::transport);
        }
        Err(Failure {
            status,
            body: data.unwrap_or_default(),
        })
    }

    pub fn detect(&self) -> Result<(), String> {
        // Contract 2.0.0 has no health endpoint. /device/display requires a device,
        // so the unauthenticated contract envelope proves the API was reached.
        match self.call("GET", "/device/display", None) {
            Err(e)
                if e.status == 401
                    && valid_id(e.body["requestId"].as_str().unwrap_or(""))
                    && matches!(
                        e.code(),
                        "UNAUTHENTICATED" | "BINDING_REVOKED" | "SESSION_EXPIRED"
                    ) =>
            {
                Ok(())
            }
            Err(e) => Err(e.message()),
            Ok(_) => Err("服务未要求设备认证，请核对地址".into()),
        }
    }

    pub fn context(&self) -> Result<Context, String> {
        let mut ctx: Context = serde_json::from_value(
            self.call("GET", "/device/context", None)
                .map_err(|e| e.message())?,
        )
        .map_err(|_| "设备上下文无效")?;
        if !self.binding.as_ref().is_some_and(|b| ctx.valid(b)) {
            return Err("设备上下文的班级、日期或版本不一致".into());
        }
        // Older deployments may include inactive students. They cannot be
        // selected for current classroom actions even if a number is reused.
        ctx.students.retain(|student| student.active);
        Ok(ctx)
    }
}
