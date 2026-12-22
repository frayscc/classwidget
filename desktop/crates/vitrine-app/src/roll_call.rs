//! Host-owned in-card attendance and duty-skip input. No child process,
//! keyboard hook or persisted input. Only the active official card receives
//! transient UI state.
use crate::campus::attendance::{self, Registration, Slot, Status, Target};
use serde_json::json;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Digit(u8),
    Back,
    Submit,
    Toggle,
    CyclePeriod,
    Close,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    AttendanceLeave,
    AttendanceLate,
    DutySkip,
}

pub fn keyboard(c: usize) -> Option<Key> {
    match c {
        48..=57 => Some(Key::Digit((c - 48) as u8)),
        8 => Some(Key::Back),
        13 => Some(Key::Submit),
        27 => Some(Key::Close),
        9 => Some(Key::Toggle),
        32 => Some(Key::CyclePeriod),
        _ => None,
    }
}

// Match the widget's equal-width keypad cells and header hit zones.
pub fn hit(x: f32, y: f32, compact: bool) -> Option<Key> {
    if !(0.0..1.0).contains(&x) || !(0.0..1.0).contains(&y) {
        return None;
    }
    let (cols, rows) = if compact { (4, 4) } else { (6, 3) };
    let row = (y * rows as f32) as usize;
    if row == 0 {
        return Some(if x >= 0.75 { Key::Close } else { Key::Toggle });
    }
    let index = (row - 1) * cols + (x * cols as f32) as usize;
    match index {
        0..=8 => Some(Key::Digit((index + 1) as u8)),
        9 => Some(Key::Digit(0)),
        10 => Some(Key::Back),
        _ => Some(Key::Submit),
    }
}

pub fn attendance_hit(x: f32, y: f32, compact: bool, platform: bool) -> Option<Key> {
    if platform
        && (0.0..1.0).contains(&x)
        && (0.0..if compact { 0.25 } else { 1.0 / 3.0 }).contains(&y)
    {
        return if x < 0.25 {
            Some(Key::CyclePeriod)
        } else if x < 0.5 {
            Some(Key::Toggle)
        } else if x < 0.84 {
            None
        } else {
            Some(Key::Close)
        };
    }
    hit(x, y, compact)
}

pub struct Entry {
    pub key: u32,
    pub epoch: u64,
    pub day: String,
    pub kind: EntryKind,
    digits: String,
    preview_name: Option<String>,
    feedback: String,
    network: Option<std::sync::mpsc::Receiver<Result<String, String>>>,
    active: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub scope: Option<String>,
    target: Option<Target>,
    period: Slot,
}

impl Entry {
    pub fn new(key: u32, epoch: u64, day: String, kind: EntryKind) -> Self {
        Self {
            key,
            epoch,
            day,
            kind,
            digits: String::new(),
            preview_name: None,
            target: None,
            period: Slot::Morning,
            feedback: String::new(),
            network: None,
            active: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
            scope: (kind == EntryKind::DutySkip)
                .then(crate::campus::card_identity)
                .flatten(),
        }
    }
    pub fn set_target(&mut self, target: Target, period: Slot) {
        self.day = target.date();
        self.target = Some(target);
        self.period = period;
    }

    pub fn valid_context(&self) -> bool {
        if self.kind == EntryKind::DutySkip {
            return self.scope.is_some()
                && self.day == crate::campus::card_date()
                && self.scope == crate::campus::card_identity();
        }
        match (&self.target, attendance::input()) {
            (Some(target), Ok(Some((current, _)))) => target.same_input(&current),
            _ => false,
        }
    }

    pub fn settings(&self, base: &str) -> String {
        let mut v: serde_json::Value = serde_json::from_str(base).unwrap_or_else(|_| json!({}));
        match self.kind {
            EntryKind::AttendanceLeave | EntryKind::AttendanceLate => {
                v["_rollCall"] = json!({
                    "late": self.kind == EntryKind::AttendanceLate,
                    "digits": self.digits,
                    "feedback": self.feedback
                });
                if self.target.is_some() {
                    v["_rollCall"]["period"] = json!(self.period);
                    if let Some(name) = &self.preview_name {
                        v["_rollCall"]["previewName"] = json!(name);
                    }
                }
            }
            EntryKind::DutySkip => {
                v["_dutySkip"] = json!({
                    "digits": self.digits,
                    "feedback": self.feedback
                });
            }
        }
        v.to_string()
    }
    fn refresh_name(&mut self) -> bool {
        let name = self
            .target
            .as_ref()
            .and_then(|target| attendance::preview_name(target, self.epoch, &self.digits));
        if self.preview_name == name {
            return false;
        }
        self.preview_name = name;
        true
    }

    pub fn poll(&mut self) -> bool {
        let Some(network) = &self.network else {
            return self.refresh_name();
        };
        match network.try_recv() {
            Ok(result) => self.feedback = result.unwrap_or_else(|message| message),
            Err(std::sync::mpsc::TryRecvError::Empty) => return false,
            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                self.feedback = "联网登记已中断".into()
            }
        }
        self.network = None;
        true
    }

    pub fn press(&mut self, key: Key) {
        if self.network.is_some() {
            return;
        }
        if key == Key::Submit && (self.scope.is_some() || self.target.is_some()) {
            if self.digits.is_empty() {
                self.feedback = "请输入学号".into();
                return;
            }
            let scope = self.scope.clone();
            let target = self.target.clone();
            let period = self.period;
            let status = if self.kind == EntryKind::AttendanceLate {
                Status::Late
            } else {
                Status::Leave
            };
            let (tx, rx) = std::sync::mpsc::channel();
            self.network = Some(rx);
            self.feedback = "核对中".into();
            let number = std::mem::take(&mut self.digits);
            self.preview_name = None;
            let day = self.day.clone();
            let epoch = self.epoch;
            let active = self.active.clone();
            std::thread::spawn(move || {
                let result = if let Some(target) = target {
                    attendance::register(
                        epoch,
                        Registration {
                            target,
                            number,
                            status,
                            period,
                        },
                        &active,
                    )
                } else if let Some(scope) = scope {
                    crate::campus::card_skip(epoch, &day, &number, scope, &active)
                } else {
                    Err("请重新登记".into())
                };
                let _ = tx.send(result);
            });
            return;
        }
        if key == Key::CyclePeriod && self.target.is_none() {
            return;
        }
        // Freeze the revision as the number is entered. A later web edit
        // must never silently retarget this submission.
        if self.digits.is_empty()
            && matches!(key, Key::Digit(_))
            && let Some(target) = &self.target
        {
            match attendance::input() {
                Ok(Some((current, _))) if target.same_input(&current) => {
                    self.target = Some(current)
                }
                _ => {
                    self.feedback = "请重新登记".into();
                    return;
                }
            }
        }
        self.feedback.clear();
        match key {
            Key::CyclePeriod => {
                self.period = match self.period {
                    Slot::Morning => Slot::Afternoon,
                    Slot::Afternoon if self.kind == EntryKind::AttendanceLeave => Slot::AllDay,
                    _ => Slot::Morning,
                };
            }
            Key::Digit(n) if n < 10 && self.digits.len() < 64 => {
                self.digits.push((b'0' + n) as char)
            }
            Key::Toggle => match self.kind {
                EntryKind::AttendanceLeave => {
                    self.kind = EntryKind::AttendanceLate;
                    if self.period == Slot::AllDay {
                        self.period = Slot::Morning;
                    }
                }
                EntryKind::AttendanceLate => self.kind = EntryKind::AttendanceLeave,
                EntryKind::DutySkip => {}
            },
            Key::Back => {
                self.digits.pop();
            }
            Key::Submit => self.feedback = "请联网并启用平台登记".into(),
            _ => {}
        }
        self.refresh_name();
    }
}

impl Drop for Entry {
    fn drop(&mut self) {
        self.active
            .store(false, std::sync::atomic::Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn platform_attendance_header_and_keyboard_preserve_local_keys() {
        for compact in [false, true] {
            for (x, expected) in [
                (0.1, Some(Key::CyclePeriod)),
                (0.25, Some(Key::Toggle)),
                (0.5, None),
                (0.85, Some(Key::Close)),
            ] {
                assert_eq!(attendance_hit(x, 0.1, compact, true), expected);
                assert_eq!(attendance_hit(x, 0.1, compact, false), hit(x, 0.1, compact));
            }
        }
        let mut entry = Entry::new(1, 42, "2026-12-14".into(), EntryKind::AttendanceLeave);
        entry.press(keyboard(32).unwrap());
        assert!(
            serde_json::from_str::<serde_json::Value>(&entry.settings("{}")).unwrap()["_rollCall"]
                .get("period")
                .is_none()
        );
        entry.set_target(
            serde_json::from_value(json!({
                "scope":{"schoolId":"demo","classId":"c","generation":1,"bindingId":"device"},
                "date":"2026-12-15","attendanceRevision":1,"rosterRevision":1
            }))
            .unwrap(),
            Slot::Morning,
        );
        let value = |e: &Entry| {
            serde_json::from_str::<serde_json::Value>(&e.settings("{}")).unwrap()["_rollCall"]
                .clone()
        };
        assert_eq!(entry.day, "2026-12-15");
        assert_eq!(value(&entry)["period"], "morning");
        entry.press(keyboard(32).unwrap());
        assert_eq!(value(&entry)["period"], "afternoon");
        entry.press(Key::CyclePeriod);
        assert_eq!(value(&entry)["period"], "allDay");
        entry.press(keyboard(9).unwrap());
        assert_eq!(value(&entry)["period"], "morning");
        assert_eq!(value(&entry)["late"], true);
        entry.press(Key::CyclePeriod);
        entry.press(Key::CyclePeriod);
        assert_eq!(value(&entry)["period"], "morning");
    }

    #[test]
    fn physical_and_card_keys_match() {
        for (cols, rows) in [(4, 4), (6, 3)] {
            for (i, ch) in b"1234567890\x08\r".iter().enumerate() {
                assert_eq!(
                    hit(
                        ((i % cols) as f32 + 0.5) / cols as f32,
                        ((i / cols) as f32 + 1.5) / rows as f32,
                        cols == 4
                    ),
                    keyboard(*ch as usize)
                );
            }
        }
        let mut entry = Entry::new(1, 42, "2026-12-14".into(), EntryKind::AttendanceLeave);
        for k in [
            Key::Digit(0),
            Key::Digit(1),
            Key::Digit(2),
            Key::Back,
            Key::Toggle,
        ] {
            entry.press(k);
        }
        assert_eq!(entry.digits, "01");
        assert_eq!(entry.kind, EntryKind::AttendanceLate);
        let parsed: serde_json::Value = serde_json::from_str(&entry.settings("{}")).unwrap();
        assert_eq!(parsed["_rollCall"]["late"], true);
        assert_eq!(parsed["_rollCall"]["digits"], "01");
        assert!(parsed.get("_dutySkip").is_none());

        let mut skip = Entry::new(2, 42, "2026-12-14".into(), EntryKind::DutySkip);
        skip.press(Key::Digit(0));
        skip.press(Key::Digit(5));
        skip.press(Key::Toggle);
        assert_eq!(skip.kind, EntryKind::DutySkip);
        let parsed_skip: serde_json::Value = serde_json::from_str(&skip.settings("{}")).unwrap();
        assert_eq!(parsed_skip["_dutySkip"]["digits"], "05");
        assert!(parsed_skip.get("_rollCall").is_none());

        assert_eq!(hit(0.93, 0.1, false), Some(Key::Close));
        assert_eq!(hit(-0.1, 0.1, false), None);
    }
}
