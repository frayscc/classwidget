//! A display projection, never a saved local schedule or version.
use super::protocol::MAX_REV;
use crate::{
    data_core::{ScheduleCore, ScheduleProfile, TeachingData, TermConfig},
    schedule_manager,
};
use chrono::{Datelike, Days, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Term {
    first_monday: NaiveDate,
    weeks: u8,
}

impl Term {
    fn end(&self) -> Option<NaiveDate> {
        self.first_monday
            .checked_add_days(Days::new((u64::from(self.weeks) * 7).checked_sub(1)?))
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Timetable {
    pub timetable_revision: u64,
    pub calendar_revision: u64,
    data: Value,
    terms: Vec<Term>,
}

fn validated_ranges(terms: &[Term]) -> Option<Vec<Value>> {
    if terms.len() > 100 {
        return None;
    }
    let mut terms = terms.iter().collect::<Vec<_>>();
    terms.sort_by_key(|t| t.first_monday);
    let mut previous = None;
    let mut ranges = Vec::new();
    for term in terms {
        let end = term.end()?;
        if term.first_monday.weekday() != Weekday::Mon
            || term.weeks > 99
            || previous.is_some_and(|d| d >= term.first_monday)
        {
            return None;
        }
        previous = Some(end);
        ranges.push(json!({"firstMonday":term.first_monday,"weeks":term.weeks,"end":end}));
    }
    Some(ranges)
}

fn term_at(terms: &[Term], date: NaiveDate) -> &Term {
    terms
        .iter()
        .filter(|t| t.end().is_some_and(|end| end >= date))
        .min_by_key(|t| t.first_monday)
        .or_else(|| terms.iter().max_by_key(|t| t.first_monday))
        .expect("validated timetable contains a term")
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Calendar {
    pub calendar_revision: u64,
    terms: Vec<Term>,
}

impl Calendar {
    pub fn valid(&self, timetable: Option<&Timetable>) -> bool {
        self.calendar_revision <= MAX_REV
            && (self.calendar_revision > 0 || self.terms.is_empty())
            && validated_ranges(&self.terms).is_some()
            && timetable.is_none_or(|table| {
                self.calendar_revision == table.calendar_revision && self.terms == table.terms
            })
    }

    pub fn active(&self, date: NaiveDate) -> Option<TermConfig> {
        if self.terms.is_empty() {
            return None;
        }
        let term = term_at(&self.terms, date);
        (term.first_monday <= date && term.end()? >= date).then(|| TermConfig {
            revision: self.calendar_revision,
            first_week_start: term.first_monday.to_string(),
            last_week: i32::from(term.weeks),
            ..Default::default()
        })
    }
}

impl Timetable {
    pub fn valid(&self, today: NaiveDate) -> bool {
        if !(1..=MAX_REV).contains(&self.timetable_revision)
            || self.calendar_revision > MAX_REV
            || !(1..=100).contains(&self.terms.len())
        {
            return false;
        }
        let Some(ranges) = validated_ranges(&self.terms) else {
            return false;
        };
        let term = self.at(today);
        let payload = json!({
            "settings":{"dataJson":self.data.to_string(), "currentWeek":1,
                "firstWeekStart":term.first_monday,"lastWeek":term.weeks,"lastWeekEnd":""},
            "today":today, "terms":ranges
        });
        schedule_manager::model(Some(payload.to_string())).is_ok_and(|error| error.is_empty())
    }

    // The first not-yet-ended term also handles the gap between terms.
    // After the final term the widget has its own "学期已结束" presentation.
    fn at(&self, date: NaiveDate) -> &Term {
        term_at(&self.terms, date)
    }
}

#[derive(Clone)]
pub struct TimetableView {
    table: Arc<Timetable>,
    date: NaiveDate,
    offline: bool,
    expired: bool,
}

impl PartialEq for TimetableView {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.table, &other.table)
            && self.date == other.date
            && self.expired == other.expired
            && self.offline == other.offline
    }
}

impl TimetableView {
    pub(super) fn new(
        table: Arc<Timetable>,
        date: NaiveDate,
        offline: bool,
        expired: bool,
    ) -> Self {
        Self {
            table,
            date,
            offline,
            expired,
        }
    }

    pub fn badge(&self) -> Option<String> {
        if self.expired {
            Some("课表已过期\n请联网更新".into())
        } else {
            self.offline.then(|| "离线缓存".into())
        }
    }

    pub fn projection(&self, local: &TeachingData, instance: &str, schedule: bool) -> TeachingData {
        let term = self.table.at(self.date);
        // The widget persists changes to currentWeek as a local anchor. Keep
        // the original fallback, since an explicit first Monday takes priority.
        let fallback_current_week = local
            .profile_for_instance(instance)
            .and_then(|p| p.term_override.as_ref())
            .unwrap_or(&local.term)
            .fallback_current_week;
        let mut projection = TeachingData {
            term: TermConfig {
                revision: self.table.calendar_revision,
                first_week_start: term.first_monday.to_string(),
                last_week: i32::from(term.weeks),
                fallback_current_week,
                ..Default::default()
            },
            ..Default::default()
        };
        if schedule {
            // An empty string would activate the built-in demo timetable.
            let data = if self.expired {
                let empty = json!({"1":[],"2":[],"3":[],"4":[],"5":[]});
                json!({"version":1,"odd":empty,"even":empty,"exceptions":[]})
            } else {
                self.table.data.clone()
            };
            projection.schedule = ScheduleCore {
                revision: self.table.timetable_revision,
                profiles: vec![ScheduleProfile {
                    id: "campus".into(),
                    name: "Studio 课程表".into(),
                    is_sample: false,
                    data,
                    ..Default::default()
                }],
                ..Default::default()
            };
        }
        projection
    }
}
