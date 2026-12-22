//! Device-only announcements. Only the original card fields reach the teaching bundle.
use super::{Campus, State, Stored, protocol::*};
use crate::data_core::{self, AnnouncementItem, AnnouncementPriority, TeachingData};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};
use vitrine_widgets::{layout::Instance, package::InstalledPackage};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Announcements {
    pub announcement_revision: u64,
    items: Vec<Notice>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Notice {
    id: String,
    title: String,
    body: String,
    pinned: bool,
    #[serde(default)]
    speak: bool,
    priority: AnnouncementPriority,
    start_date: String,
    end_date: String,
    updated_at: DateTime<Utc>,
    content_revision: u64,
}

impl Notice {
    fn active(&self, date: &str) -> bool {
        self.start_date.as_str() <= date
            && (self.end_date.is_empty() || date <= self.end_date.as_str())
    }

    fn valid(&self) -> bool {
        valid_id(&self.id)
            && (1..=MAX_REV).contains(&self.content_revision)
            && self.priority != AnnouncementPriority::Urgent
            && (!self.speak || self.priority == AnnouncementPriority::Important)
            && !self.title.trim().is_empty()
            && self.title.chars().count() <= 40
            && !self
                .title
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
            && !self.body.trim().is_empty()
            && self.body.chars().count() <= 300
            && !self.body.chars().any(|c| c.is_control() && c != '\n')
            && self.start_date.is_ascii()
            && self.end_date.is_ascii()
            && data_core::parse_iso_date(&self.start_date).is_some()
            && (self.end_date.is_empty()
                || self.end_date >= self.start_date
                    && data_core::parse_iso_date(&self.end_date).is_some())
    }

    fn card(&self) -> AnnouncementItem {
        AnnouncementItem {
            id: format!("school:{}", self.id),
            title: self.title.clone(),
            body: self.body.clone(),
            pinned: self.pinned,
            priority: self.priority,
            start_date: self.start_date.clone(),
            end_date: self.end_date.clone(),
            updated_at: self
                .updated_at
                .to_rfc3339_opts(chrono::SecondsFormat::Nanos, true),
            ..Default::default()
        }
    }
}

impl Announcements {
    // A 0.7.0 cache predates speech opt-in. Upgrading a client may reveal
    // the flag without a new revision, but cannot change any visible field.
    fn enriches_cache(&self, old: &Self) -> bool {
        self.items.len() == old.items.len()
            && self.items.iter().zip(&old.items).all(|(new, prior)| {
                new == prior
                    || (new.speak
                        && !prior.speak
                        && new
                            == &Notice {
                                speak: true,
                                ..prior.clone()
                            })
            })
    }

    pub fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        (1..=MAX_REV).contains(&self.announcement_revision)
            && self.items.len() <= 100
            && self.items.iter().all(|n| n.valid() && ids.insert(&n.id))
    }
}

impl Display {
    pub fn stale_announcements(&self, prior: &Self) -> bool {
        prior.announcements.as_ref().is_some_and(|old| {
            self.announcements.as_ref().is_none_or(|new| {
                new.announcement_revision < old.announcement_revision
                    || new.announcement_revision == old.announcement_revision
                        && !new.enriches_cache(old)
                    || new.announcement_revision > old.announcement_revision
                        && (self.display_revision <= prior.display_revision
                            || new.items.iter().any(|n| {
                                old.items.iter().find(|p| p.id == n.id).is_some_and(|p| {
                                    n.content_revision < p.content_revision
                                        || n.content_revision == p.content_revision
                                            && (n.title != p.title
                                                || n.body != p.body
                                                || n.start_date != p.start_date
                                                || n.end_date != p.end_date
                                                || n.priority != p.priority
                                                || (p.speak && !n.speak))
                                })
                            }))
            })
        })
    }
}

#[derive(Clone, PartialEq)]
pub struct AnnouncementView {
    source: Arc<Announcements>,
    date: String,
    offline: bool,
    expired: bool,
}

impl AnnouncementView {
    pub fn new(source: Arc<Announcements>, date: NaiveDate, offline: bool, expired: bool) -> Self {
        Self {
            source,
            date: date.to_string(),
            offline,
            expired,
        }
    }

    pub fn settings(
        &self,
        pkg: Option<&InstalledPackage>,
        entry: &Instance,
    ) -> (String, Option<String>) {
        let teaching = TeachingData::default();
        let mut values = data_core::widget_settings(pkg, entry, &teaching, &self.date);
        let mut badge = None;
        if !self.expired {
            let school: Vec<_> = self
                .source
                .items
                .iter()
                .filter(|n| n.active(&self.date))
                .map(Notice::card)
                .collect();
            if !school.is_empty() {
                values.insert(
                    "_teaching".into(),
                    data_core::merged_announcements(&teaching.announcement, &school, &self.date),
                );
                if self.offline {
                    badge = Some("离线缓存".into());
                }
            }
        }
        (Value::Object(values).to_string(), badge)
    }
}

type Ledger = BTreeMap<String, u64>;
impl Stored {
    pub(super) fn prune_alerts(&mut self, display: &Display) -> (Ledger, Ledger) {
        let prior = (self.shown_alerts.clone(), self.confirmed_alerts.clone());
        for ledger in [&mut self.shown_alerts, &mut self.confirmed_alerts] {
            ledger.retain(|id, rev| {
                display.announcements.as_ref().is_some_and(|a| {
                    a.items.iter().any(|n| {
                        n.id == *id
                            && n.priority == AnnouncementPriority::Important
                            && n.content_revision == *rev
                    })
                })
            });
        }
        prior
    }
}

#[derive(Clone, PartialEq)]
pub struct Alert {
    scope: Scope,
    id: String,
    revision: u64,
    pub speak: bool,
    pub title: String,
    pub body: String,
}

impl State {
    fn active_alerts(&self) -> Option<(&Scope, &Announcements, String)> {
        let binding = self.stored.binding.as_ref()?;
        let cache = self.stored.cache.as_ref()?;
        let day = binding.today();
        if cache.valid_until <= Utc::now() || cache.day(day).is_none() || !cache.matches(binding) {
            return None;
        }
        Some((
            &binding.scope,
            cache.announcements.as_deref()?,
            day.to_string(),
        ))
    }

    fn pending(&self, alert: &Alert) -> bool {
        self.active_alerts().is_some_and(|(scope, feed, date)| {
            *scope == alert.scope
                && self.stored.confirmed_alerts.get(&alert.id) != Some(&alert.revision)
                && feed.items.iter().any(|n| {
                    n.priority == AnnouncementPriority::Important
                        && n.id == alert.id
                        && n.content_revision == alert.revision
                        && n.active(&date)
                })
        })
    }
}

impl Campus {
    pub fn pending_alerts(&self, unseen_only: bool) -> Vec<Alert> {
        let s = self.state();
        let Some((scope, feed, date)) = s.active_alerts() else {
            return vec![];
        };
        let mut alerts = vec![];
        for n in &feed.items {
            if n.priority == AnnouncementPriority::Important
                && n.active(&date)
                && s.stored.confirmed_alerts.get(&n.id) != Some(&n.content_revision)
                && (!unseen_only || s.stored.shown_alerts.get(&n.id) != Some(&n.content_revision))
            {
                alerts.push(Alert {
                    scope: scope.clone(),
                    id: n.id.clone(),
                    revision: n.content_revision,
                    speak: n.speak,
                    title: n.title.clone(),
                    body: n.body.clone(),
                });
                if unseen_only {
                    break;
                }
            }
        }
        alerts
    }

    pub fn alert_state(&self, alert: &Alert) -> Option<bool> {
        let s = self.state();
        s.pending(alert).then_some(s.online)
    }

    pub fn mark_shown(&self, alert: &Alert) -> bool {
        let mut s = self.state();
        if !s.pending(alert)
            || s.stored
                .shown_alerts
                .insert(alert.id.clone(), alert.revision)
                == Some(alert.revision)
        {
            return false;
        }
        if self.persist(&s.stored).is_err() {
            s.status = "重要通知已提醒，重启后可能再次提醒".into();
            return false;
        }
        alert.speak
    }

    // Acknowledgment and banner dismissal are separate from audio playback.
    pub(super) fn speech_current(&self, alert: &Alert) -> bool {
        let s = self.state();
        let contains = |feed: &Announcements, date: &str| {
            feed.items.iter().any(|n| {
                n.id == alert.id
                    && n.content_revision == alert.revision
                    && n.speak
                    && n.active(date)
                    && n.title == alert.title
                    && n.body == alert.body
            })
        };
        s.active_alerts().is_some_and(|(scope, feed, day)| {
            *scope == alert.scope
                && contains(feed, &day)
                && s.candidate
                    .as_ref()
                    .is_none_or(|d| d.announcements.as_ref().is_some_and(|a| contains(a, &day)))
        })
    }

    // Public classroom acknowledgment is intentionally separate from the
    // admin IPC. Only a freshly resolved, visible important notice qualifies.
    pub fn confirm_alert(&self, alert: &Alert) -> Result<(), String> {
        let api = {
            let s = self.state();
            if !s.online
                || !s.pending(alert)
                || s.candidate.as_ref().is_some_and(|d| {
                    d.announcements.as_ref()
                        != s.stored
                            .cache
                            .as_ref()
                            .and_then(|c| c.announcements.as_ref())
                })
            {
                return Err("暂不可确认，请联网核对".into());
            }
            Api::new(s.stored.server.clone(), s.stored.binding.clone())
        };
        let request =
            json!({"operationId":operation_id(),"id":alert.id,"contentRevision":alert.revision});
        let reply = api
            .call("POST", "/device/announcements/confirm", Some(&request))
            .map_err(|e| {
                if e.revoked() {
                    self.revoked(&alert.scope);
                }
                if self.current(&alert.scope) {
                    self.state().refresh = true;
                }
                e.message()
            })?;
        if reply["id"] != alert.id
            || reply["contentRevision"] != alert.revision
            || reply["confirmedAt"]
                .as_str()
                .and_then(|v| DateTime::parse_from_rfc3339(v).ok())
                .is_none()
        {
            return Err("确认结果未知，请重试".into());
        }
        let mut s = self.state();
        if !s.pending(alert) {
            return Err("通知已变化".into());
        }
        s.stored
            .confirmed_alerts
            .insert(alert.id.clone(), alert.revision);
        if self.persist(&s.stored).is_err() {
            s.stored.confirmed_alerts.remove(&alert.id);
            return Err("本机未保存，请重试".into());
        }
        Ok(())
    }
}
