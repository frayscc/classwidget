use super::*;
use crate::data_core::{
    self, DutyMode, RotationCycle, TeachingData, duty_management::LeaderPolicy,
};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Preview {
    pub epoch: u64,
    pub summary: String,
    scope: Scope,
    categories: Vec<String>,
    package: Value,
    version: String,
    digest: String,
}
pub(super) struct Staged {
    pub epoch: u64,
    pub id: String,
    preview: Preview,
}

fn hash(value: &Value) -> String {
    fn canonical(value: &Value) -> Value {
        match value {
            Value::Object(map) => {
                let sorted: BTreeMap<_, _> =
                    map.iter().map(|(k, v)| (k.clone(), canonical(v))).collect();
                Value::Object(sorted.into_iter().collect())
            }
            Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
            _ => value.clone(),
        }
    }
    format!(
        "{:x}",
        Sha256::digest(canonical(value).to_string().as_bytes())
    )
}

#[cfg(test)]
#[test]
fn import_digest_sorts_all_object_keys_and_preserves_array_order() {
    let a = json!({"sourceVersion":"v1-x","package":{"schemaVersion":1,"students":[{"sourceStudentId":"a","number":"01","name":"同学"}]}});
    let b = json!({"package":{"students":[{"name":"同学","number":"01","sourceStudentId":"a"}],"schemaVersion":1},"sourceVersion":"v1-x"});
    assert_eq!(hash(&a), hash(&b));
    assert_ne!(hash(&json!({"items":[1,2]})), hash(&json!({"items":[2,1]})));
}

#[cfg(test)]
#[test]
fn import_calendar_exceptions_match_contract() {
    let mut data = TeachingData::default();
    data.term.first_week_start = "2026-12-14".into();
    data.term.last_week = 2;
    data.schedule.profiles.push(data_core::ScheduleProfile {
        data: json!({"exceptions": [
            {"date":"2026-12-19","weekday":1,"parity":"even"},
            {"date":"2026-12-18","holiday":true},
            {"date":"2026-12-26","weekday":3},
            {"date":"2026-12-31","holiday":true}
        ]}),
        ..Default::default()
    });
    let date = NaiveDate::from_ymd_opt(2026, 12, 16).unwrap();
    let (package, _, _) = build(&data, &["terms".into()], date).unwrap();
    assert_eq!(
        package,
        json!({"schemaVersion":1,"terms":[{
            "termId":"local-term","name":"本地学期","firstMonday":"2026-12-14","weeks":2,
            "exceptions":[
                {"date":"2026-12-18","type":"cancel"},
                {"date":"2026-12-19","type":"makeup","sourceWeekday":1,"sourceParity":"even"},
                {"date":"2026-12-26","type":"makeup","sourceWeekday":3,"sourceParity":"even"}
            ]
        }]})
    );
}

fn source_id(number: &str) -> String {
    format!("local-{:x}", Sha256::digest(number.as_bytes()))
}

fn build(
    data: &TeachingData,
    categories: &[String],
    date: NaiveDate,
) -> Result<(Value, String, String), String> {
    let select = |c: &str| categories.iter().any(|s| s == c);
    if categories.is_empty()
        || categories
            .iter()
            .any(|s| !matches!(s.as_str(), "students" | "terms" | "plan" | "balances"))
    {
        return Err("请选择要预览的教学资料".into());
    }
    let mut pkg = json!({"schemaVersion":1});
    let mut summary = Vec::new();
    let roster = &data.attendance.roster;
    let by_number: BTreeSet<_> = roster.iter().map(|s| s.id.as_str()).collect();
    let match_id = |label: &str| -> Result<String, String> {
        let mut matching = roster
            .iter()
            .filter(|s| data.attendance.student_label(s) == label);
        let Some(student) = matching.next() else {
            return Err(format!("资料中的「{label}」缺少唯一学号映射"));
        };
        if matching.next().is_some() {
            return Err(format!("「{label}」对应多个学生，请核对本地名单"));
        }
        Ok(source_id(&student.id))
    };
    if select("students") || select("plan") || select("balances") {
        if roster.is_empty()
            || roster.len() > 1000
            || by_number.len() != roster.len()
            || roster.iter().any(|s| {
                s.id.is_empty()
                    || s.id.chars().count() > 48
                    || s.name.trim().is_empty()
                    || s.name.chars().count() > 100
            })
        {
            return Err("本地名单为空、学号重复或字段超长，请在考勤中核对".into());
        }
        // Mapping references need the source identity list even when the
        // teacher chooses to map to existing students in Studio.
        pkg["students"] = json!(
            roster
                .iter()
                .map(|s| json!({
                    "sourceStudentId":source_id(&s.id),"number":s.id,"name":s.name
                }))
                .collect::<Vec<_>>()
        );
        let names = roster.iter().map(|s| &s.name).collect::<BTreeSet<_>>();
        summary.push(format!(
            "{} 名学生，{} 个重复姓名条目，{} 个前导零学号",
            roster.len(),
            roster.len() - names.len(),
            roster
                .iter()
                .filter(|s| s.id.len() > 1 && s.id.starts_with('0'))
                .count()
        ));
    }
    if select("terms") {
        let term = &data.term;
        let start = data_core::date_days(&term.first_week_start)
            .filter(|d| data_core::iso_weekday(*d) == 1)
            .ok_or("请先在本地设置学期首周周一")?;
        let weeks = if term.last_week_end.is_empty() {
            i64::from(term.last_week)
        } else {
            let end = data_core::date_days(&term.last_week_end).ok_or("本地学期结束日期无效")?;
            (end - start).div_euclid(7) + 1
        };
        if !(1..=99).contains(&weeks) {
            return Err("本地学期周数超出云端范围".into());
        }
        let mut exceptions = BTreeMap::new();
        for rule in data
            .active_profile()
            .and_then(|p| p.data["exceptions"].as_array())
            .into_iter()
            .flatten()
        {
            let Some(iso) = rule["date"].as_str() else {
                return Err("本地课表有无效日期例外".into());
            };
            let Some(day) =
                data_core::date_days(iso).filter(|d| (start..start + 7 * weeks).contains(d))
            else {
                continue;
            };
            let wd = rule["weekday"].as_i64();
            let item = if rule["holiday"] == true || wd.is_some_and(|w| w > 5) {
                json!({"type":"cancel","date":iso})
            } else if let Some(w) = wd.filter(|w| (1..=5).contains(w)) {
                let parity = rule["parity"]
                    .as_str()
                    .filter(|p| matches!(*p, "odd" | "even"))
                    .unwrap_or(if ((day - start) / 7) % 2 == 0 {
                        "odd"
                    } else {
                        "even"
                    });
                json!({"type":"makeup","date":iso,"sourceWeekday":w,"sourceParity":parity})
            } else {
                continue;
            };
            if exceptions.insert(iso, item).is_some() {
                return Err("本地课表有重复的日期例外".into());
            }
        }
        summary.push(format!(
            "学期自 {} 开始，{} 周，{} 条停课或补课",
            term.first_week_start,
            weeks,
            exceptions.len()
        ));
        pkg["terms"] = json!([{"termId":"local-term","name":"本地学期","firstMonday":term.first_week_start,
            "weeks":weeks,"exceptions":exceptions.into_values().collect::<Vec<_>>()}]);
    }
    let duty = &data.duty;
    if select("plan") {
        let mut groups = Vec::new();
        let mut next = Vec::new();
        let mut assigned = BTreeSet::new();
        let (mode, ids) = match duty.mode {
            DutyMode::Weekday => {
                let mut ids = Vec::new();
                for map in std::iter::once(&duty.weekday_plan)
                    .chain(duty.split_weeks.then_some(&duty.even_plan))
                {
                    for day in 1..=5 {
                        ids.push(
                            map.get(&day.to_string())
                                .ok_or("本地按星期排班有空缺，请先补齐")?,
                        );
                    }
                }
                (
                    if duty.split_weeks {
                        "alternating"
                    } else {
                        "weekly"
                    },
                    ids,
                )
            }
            DutyMode::Rotation if duty.rotation.cycle == RotationCycle::SchoolDay => (
                "continuous",
                duty.rotation.group_order.iter().collect::<Vec<_>>(),
            ),
            _ => return Err("本地轮换周期与云端规则不同，请在 Studio 重新设定排班".into()),
        };
        if ids.is_empty()
            || ids.len() > 100
            || ids.iter().collect::<BTreeSet<_>>().len() != ids.len()
            || ids.len() != duty.groups.len()
        {
            return Err("本地分组与排班对应不完整，请在 Studio 核对后重建排班".into());
        }
        for id in &ids {
            let group = duty
                .groups
                .iter()
                .find(|g| g.id == **id)
                .ok_or("本地排班引用了不存在的分组")?;
            if !valid_id(&group.id)
                || group.name.trim().is_empty()
                || group.name.chars().count() > 100
            {
                return Err("本地分组编号或名称无效".into());
            }
            let ordered = duty.ordered_members(group);
            let mut members = Vec::new();
            for member in &ordered {
                let student = match_id(member)?;
                if !assigned.insert(student.clone()) {
                    return Err(format!("「{member}」重复分组"));
                }
                let area = group
                    .slots
                    .iter()
                    .find(|s| s.members.contains(member))
                    .map(|s| s.area.trim())
                    .filter(|a| !a.is_empty() && !duty.flexible);
                if !duty.flexible && area.is_none_or(|a| a.chars().count() > 80) {
                    return Err(format!("「{member}」缺少有效的固定职责区域"));
                }
                members.push(json!({"studentId":student,"area":area}));
            }
            let policy = if duty.flexible {
                LeaderPolicy::Least
            } else {
                duty.policy(group).unwrap_or(LeaderPolicy::Rotate)
            };
            let rules = match policy {
                LeaderPolicy::Fixed => {
                    let captain = duty
                        .management
                        .leadership
                        .get(&group.id)
                        .map(|s| s.captain.as_str())
                        .filter(|s| !s.is_empty())
                        .map(match_id)
                        .transpose()?;
                    json!({"policy":"fixed","captainId":captain})
                }
                LeaderPolicy::Rotate => {
                    let next_day = date.succ_opt().ok_or("学校日期无效")?.to_string();
                    let planned = if duty.policy(group).is_some() {
                        duty.planned_leader(group, &ordered, &next_day, LeaderPolicy::Rotate)
                    } else {
                        let turn = duty
                            .service
                            .iter()
                            .filter(|(d, r)| {
                                d.as_str() < next_day.as_str() && r.group_id == group.id
                            })
                            .count();
                        (!ordered.is_empty()).then(|| ordered[turn % ordered.len()].clone())
                    };
                    if let Some(name) = planned {
                        next.push(json!({"groupId":id,"sourceStudentId":match_id(&name)?}));
                        summary.push(format!("{} 下次轮到 {}", group.name, name));
                    }
                    json!({"policy":"rotate"})
                }
                LeaderPolicy::Least => json!({"policy":"least"}),
            };
            groups
                .push(json!({"groupId":id,"name":group.name,"members":members,"leadership":rules}));
        }
        let mut plan = json!({"mode":mode,"duties":if duty.flexible {"flexible"} else {"fixed"},"groups":groups});
        if mode == "continuous" {
            let start = &duty.rotation.start_date;
            if data_core::date_days(start).is_none() {
                return Err("轮换须有明确起始日期".into());
            }
            let at = (i64::from(duty.rotation.offset)).rem_euclid(ids.len() as i64) as usize;
            let adjusted = data_core::resolve_duty(duty, &data.term, data.active_profile(), start);
            if adjusted["isRestDay"] == true {
                return Err("轮换起点为休息日，请在本地选择明确的上课日".into());
            }
            plan["rotation"] = json!({"startDate":start,"startGroupId":ids[at]});
        }
        if !duty.flexible {
            let mut areas = Vec::new();
            for (label, area) in &duty.management.unassigned_areas {
                let id = match_id(label)?;
                if !assigned.contains(&id) && !area.trim().is_empty() && area.chars().count() <= 80
                {
                    areas.push(json!({"studentId":id,"area":area}));
                }
            }
            plan["unassignedAreas"] = json!(areas);
        }
        pkg["plan"] = plan;
        if !next.is_empty() {
            pkg["rotationNext"] = json!(next);
        }
        summary.push(format!(
            "{} 个常规分组。{} 条临时安排留在本地",
            ids.len(),
            duty.overrides.len()
        ));
    }
    if select("balances") {
        let mut duty = duty.clone();
        duty.backfill_leader_counts();
        let balances = duty
            .leader_counts
            .iter()
            .map(|(name, count)| Ok(json!({"sourceStudentId":match_id(name)?,"count":count})))
            .collect::<Result<Vec<_>, String>>()?;
        summary.push(format!("{} 项组长期初余额，含显式 0 次", balances.len()));
        pkg["balances"] = json!(balances);
    }
    summary.push(
        "本地履职、违纪和考勤明细保留在此电脑。班主任在 Studio 核对来源及目标映射后提交。".into(),
    );
    let version = format!(
        "v1-{}",
        hash(&json!({
            "attendanceRoster":if pkg.get("students").is_some() {data.attendance.roster.as_slice()} else {&[]},
            "termRev":if select("terms"){data.term.revision}else{0},
            "calendarRev":if select("terms"){data.schedule.revision}else{0},
            "dutyRev":if select("plan") || select("balances"){duty.revision}else{0},
            "package":pkg
        }))
    );
    Ok((pkg, version, summary.join("\n")))
}

impl Campus {
    fn make_preview(
        &self,
        epoch: u64,
        b: &Binding,
        categories: &[String],
    ) -> Result<Preview, String> {
        let (package, version, summary) = build(&self.local_data()?, categories, b.today())?;
        let digest = hash(&json!({"sourceVersion":version,"package":package}));
        Ok(Preview {
            epoch,
            scope: b.scope.clone(),
            categories: categories.to_vec(),
            package,
            version,
            digest,
            summary,
        })
    }

    pub(super) fn preview_import(
        &self,
        epoch: u64,
        categories: &[String],
    ) -> Result<Value, String> {
        crate::security::campus_authorize(epoch, || {
            let b = self
                .state()
                .stored
                .binding
                .clone()
                .ok_or("请先核对并绑定班级")?;
            let preview = self.make_preview(epoch, &b, categories)?;
            let mut s = self.state();
            if !s.current(&b.scope) {
                return Err("设备绑定已更改".into());
            }
            s.preview = Some(preview);
            Ok(s.summary(epoch))
        })
    }

    pub(super) fn stage_import(&self, epoch: u64) -> Result<Value, String> {
        let (api, preview) = crate::security::campus_authorize(epoch, || {
            let (api, previous) = {
                let mut s = self.state();
                if !s.online {
                    return Err("请联网后再暂存迁移资料".into());
                }
                let previous = s
                    .preview
                    .take()
                    .filter(|p| p.epoch == epoch && s.current(&p.scope))
                    .ok_or("请先在本机预览迁移资料")?;
                (
                    Api::new(s.stored.server.clone(), s.stored.binding.clone()),
                    previous,
                )
            };
            let current =
                self.make_preview(epoch, api.binding.as_ref().unwrap(), &previous.categories)?;
            if current.digest != previous.digest {
                return Err("本地来源已变更，请重新预览".into());
            }
            Ok((api, current))
        })?;
        let request = json!({"operationId":operation_id(),"sourceDigest":preview.digest,
            "sourceVersion":preview.version,"package":preview.package});
        let result = api
            .call("POST", "/device/imports/preview", Some(&request))
            .map_err(|e| e.message())?;
        let id = result["importId"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or("暂存响应无效")?;
        if result["sourceDigest"] != preview.digest
            || result["sourceVersion"] != preview.version
            || result["bindingId"] != preview.scope.binding_id
        {
            return Err("暂存响应与本机来源不一致".into());
        }
        crate::security::campus_authorize(epoch, || {
            let mut s = self.state();
            if !s.current(&preview.scope) {
                return Err("绑定已变更".into());
            }
            s.staged = Some(Staged {
                epoch,
                id: id.into(),
                preview,
            });
            Ok(s.summary(epoch))
        })
    }

    pub(super) fn verify_import(&self, epoch: u64) -> Result<Value, String> {
        let (api, id) = crate::security::campus_authorize(epoch, || {
            let s = self.state();
            let staged = s
                .staged
                .as_ref()
                .filter(|p| p.epoch == epoch && s.current(&p.preview.scope))
                .ok_or("请在当前解锁会话重新预览和暂存")?;
            if !s.online {
                return Err("验证来源需要连接服务器".into());
            }
            Ok((
                Api::new(s.stored.server.clone(), s.stored.binding.clone()),
                staged.id.clone(),
            ))
        })?;
        let verification = api
            .call("GET", &format!("/device/imports/{id}/verification"), None)
            .map_err(|e| e.message())?;
        let verification_id = verification["verificationId"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or("核验响应无效")?;
        let request = crate::security::campus_authorize(epoch, || {
            let s = self.state();
            let staged = s
                .staged
                .as_ref()
                .filter(|p| {
                    p.id == id && p.epoch == epoch && s.current(&p.preview.scope) && s.online
                })
                .ok_or("验核会话已失效，请重新预览")?;
            let current = self.make_preview(
                epoch,
                api.binding.as_ref().unwrap(),
                &staged.preview.categories,
            )?;
            if current.digest != staged.preview.digest
                || verification["sourceDigest"] != current.digest
            {
                return Err("本地来源已变更，请重新预览".into());
            }
            Ok(
                json!({"operationId":operation_id(),"sourceDigest":current.digest,
                "sourceVersion":current.version,"verificationId":verification_id}),
            )
        })?;
        api.call(
            "POST",
            &format!("/device/imports/{id}/verify"),
            Some(&request),
        )
        .map_err(|e| e.message())?;
        Ok(json!({"message":"本机来源已核验，请由班主任在 Studio 确认提交"}))
    }
}
