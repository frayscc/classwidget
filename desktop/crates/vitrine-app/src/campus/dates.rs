//! Host-only settings overlays for the existing teaching widgets.
use super::{
    protocol::{Display, MAX_REV, valid_id},
    timetable::Calendar,
};
use crate::data_core::{self, TeachingData};
use chrono::{Datelike, NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};
use vitrine_widgets::{layout::Instance, package::InstalledPackage};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    id: String,
    event_name: String,
    target_date: String,
    target_time: String,
    start_date: String,
    enabled: bool,
    #[serde(default = "on")]
    show_target_date: bool,
    #[serde(default = "on")]
    show_days: bool,
    #[serde(default = "on")]
    show_progress: bool,
}

// Older protected snapshots predate explicit switches.
fn on() -> bool {
    true
}

fn date(value: &str) -> Option<NaiveDate> {
    let day = value.parse::<NaiveDate>().ok()?;
    ((1900..=9999).contains(&day.year()) && day.to_string() == value).then_some(day)
}

impl Event {
    fn valid(&self) -> bool {
        let Some(target) = date(&self.target_date) else {
            return false;
        };
        let time = if self.target_time.is_empty() {
            NaiveTime::MIN
        } else {
            let Ok(value) = NaiveTime::parse_from_str(&self.target_time, "%H:%M") else {
                return false;
            };
            if value.format("%H:%M").to_string() != self.target_time {
                return false;
            }
            value
        };
        self.enabled
            && valid_id(&self.id)
            && !self.event_name.is_empty()
            && self.event_name.trim() == self.event_name
            && self.event_name.encode_utf16().count() <= 80
            && !self
                .event_name
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
            && (self.start_date.is_empty()
                || date(&self.start_date)
                    .is_some_and(|start| start.and_time(NaiveTime::MIN) < target.and_time(time)))
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Countdowns {
    pub countdown_revision: u64,
    pub events: Vec<Event>,
}

impl Countdowns {
    pub fn has(&self, id: &str) -> bool {
        self.events.iter().any(|e| e.id == id)
    }

    pub fn options(&self) -> Vec<Value> {
        self.events.iter().map(|e| json!({"id":e.id,"name":e.event_name,"date":e.target_date,"time":e.target_time})).collect()
    }

    pub fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        (1..=MAX_REV).contains(&self.countdown_revision)
            && self.events.len() <= 100
            && self.events.iter().all(|e| e.valid() && ids.insert(&e.id))
    }
}

impl Display {
    pub(super) fn stale_dates(&self, prior: &Self) -> bool {
        prior.calendar.as_ref().is_some_and(|old| {
            self.calendar.as_ref().is_none_or(|new| {
                new.calendar_revision < old.calendar_revision
                    || (new.calendar_revision == old.calendar_revision && new != old)
            })
        }) || prior.countdowns.as_ref().is_some_and(|old| {
            self.countdowns.as_ref().is_none_or(|new| {
                new.countdown_revision < old.countdown_revision
                    || (new.countdown_revision == old.countdown_revision && new != old)
            })
        })
    }
}

#[derive(Clone)]
enum Content {
    Calendar(Arc<Calendar>),
    Countdowns(Arc<Countdowns>, Arc<BTreeMap<String, String>>),
}

#[derive(Clone)]
pub struct DateView {
    content: Content,
    date: NaiveDate,
    offline: bool,
    expired: bool,
}

impl PartialEq for DateView {
    fn eq(&self, other: &Self) -> bool {
        self.date == other.date
            && self.offline == other.offline
            && self.expired == other.expired
            && match (&self.content, &other.content) {
                (Content::Calendar(a), Content::Calendar(b)) => Arc::ptr_eq(a, b),
                (Content::Countdowns(a, first), Content::Countdowns(b, second)) => {
                    Arc::ptr_eq(first, second) && Arc::ptr_eq(a, b)
                }
                _ => false,
            }
    }
}

impl DateView {
    pub(super) fn calendar(
        calendar: Arc<Calendar>,
        date: NaiveDate,
        offline: bool,
        expired: bool,
    ) -> Self {
        Self {
            content: Content::Calendar(calendar),
            date,
            offline,
            expired,
        }
    }

    pub(super) fn countdowns(
        events: Arc<Countdowns>,
        links: Arc<BTreeMap<String, String>>,
        date: NaiveDate,
        offline: bool,
        expired: bool,
    ) -> Self {
        Self {
            content: Content::Countdowns(events, links),
            date,
            offline,
            expired,
        }
    }

    pub fn linked(&self, instance: &str) -> bool {
        matches!(&self.content, Content::Countdowns(c, links)
            if !self.expired && links.get(instance).is_some_and(|id| c.has(id)))
    }

    pub fn settings(
        &self,
        pkg: Option<&InstalledPackage>,
        entry: &Instance,
    ) -> (String, Option<String>) {
        let mut badge = self.badge();
        let mut teaching = TeachingData::default();
        let term = match &self.content {
            Content::Calendar(c) if !self.expired => c.active(self.date),
            _ => None,
        };
        let in_term = term.is_some();
        if let Some(config) = term {
            teaching.term = config;
        }
        let mut values = data_core::widget_settings(pkg, entry, &teaching, &self.date.to_string());
        match &self.content {
            Content::Calendar(_) => {
                // No first/last week clamping during vacations.
                if !in_term {
                    values.insert("showWeek".into(), json!(false));
                    values.insert("showProgress".into(), json!(false));
                }
            }
            Content::Countdowns(c, links) => {
                let id = links.get(&entry.id);
                if let Some(event) = id
                    .and_then(|id| c.events.iter().find(|e| &e.id == id))
                    .filter(|_| !self.expired)
                {
                    values.insert("eventName".into(), json!(event.event_name));
                    values.insert("targetDate".into(), json!(event.target_date));
                    values.insert("targetTime".into(), json!(event.target_time));
                    values.insert("startDate".into(), json!(event.start_date));
                    values.insert("showTargetDate".into(), json!(event.show_target_date));
                    values.insert("showDays".into(), json!(event.show_days));
                    values.insert("showProgress".into(), json!(event.show_progress));
                } else {
                    for key in ["eventName", "targetDate", "targetTime", "startDate"] {
                        values.insert(key.into(), json!(""));
                    }
                    if id.is_none() {
                        badge = None;
                    }
                }
            }
        }
        (Value::Object(values).to_string(), badge)
    }

    pub fn badge(&self) -> Option<String> {
        if self.expired {
            Some("缓存已过期\n请联网更新".into())
        } else {
            self.offline.then(|| "离线缓存".into())
        }
    }
}
