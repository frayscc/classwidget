//! Only durable display snapshots are acknowledged. Coalesce repeated paints
//! while a single worker encrypts and flushes the latest one outside State.
use super::{Campus, Display, Stored, Utc, chime, storage};
use std::{
    sync::{Arc, atomic::Ordering, mpsc},
    time::{Duration, Instant},
};

impl Campus {
    pub(super) fn start_writer(self: &Arc<Self>) {
        let (tx, rx) = mpsc::sync_channel(1);
        if self.writer.set(tx).is_err() {
            return;
        }
        let campus = Arc::downgrade(self);
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                let Some(campus) = campus.upgrade() else {
                    break;
                };
                campus.write_snapshot();
            }
        });
    }

    pub(super) fn wake_writer(&self) {
        if let Some(tx) = self.writer.get() {
            // A full queue means the worker has another pass scheduled.
            if let Err(mpsc::TrySendError::Disconnected(_)) = tx.try_send(()) {
                log::error!("campus cache writer stopped");
            }
        } else {
            // Isolated fixtures without a synchronization runtime.
            #[cfg(test)]
            self.write_snapshot();
        }
    }

    pub fn render_result(&self, display: &Arc<Display>, success: bool) {
        let Some(mut s) = self.ui_state() else { return };
        if s.rendered.is_some()
            || s.candidate
                .as_ref()
                .is_none_or(|d| !Arc::ptr_eq(d, display))
        {
            return;
        }
        s.rendered = Some((display.clone(), success));
        drop(s);
        self.wake_writer();
    }

    fn write_snapshot(&self) {
        self.write_snapshot_with(stage_snapshot);
    }

    pub(super) fn write_snapshot_with(
        &self,
        stage: impl FnOnce(&std::path::Path, &Stored) -> bool,
    ) {
        let start = Instant::now();
        let (mut next, rendered, epoch) = {
            let s = self.state();
            if s.rendered.is_none() && !s.shown_dirty {
                return;
            }
            (
                s.stored.clone(),
                s.rendered.clone(),
                self.store_epoch.load(Ordering::Relaxed),
            )
        };
        if let Some((display, true)) = &rendered {
            next.after_paint(display);
        }
        // Separate from the synchronous mutation file. No DPAPI, serialization
        // or disk flush holds the presentation mutex. Only rename is serialized.
        let tmp = self.store.with_extension("stage");
        let writing = !matches!(rendered, Some((_, false)));
        let staged = writing && stage(&tmp, &next);
        let mut s = self.state();
        let stale = self.store_epoch.load(Ordering::Relaxed) != epoch
            || rendered.as_ref().is_some_and(|(display, _)| {
                s.candidate
                    .as_ref()
                    .is_none_or(|d| !Arc::ptr_eq(d, display))
            });
        let expired = rendered.as_ref().is_some_and(|(display, _)| {
            s.stored.binding.as_ref().is_none_or(|b| {
                !display.matches(b)
                    || display.from != b.today()
                    || display.valid_until <= Utc::now()
            })
        });
        if stale || expired {
            if expired && !stale {
                s.rendered = None;
                s.candidate = None;
                s.refresh = true;
            }
            let retry = s.rendered.is_some() || s.shown_dirty;
            drop(s);
            if writing {
                let _ = std::fs::remove_file(tmp);
            }
            if retry {
                self.wake_writer();
            }
            return;
        }
        let saved = staged && std::fs::rename(&tmp, &self.store).is_ok();
        if saved {
            s.stored = next;
        }
        if writing {
            s.shown_dirty = false;
        }
        let mut play = false;
        if let Some((display, success)) = rendered {
            s.candidate = None;
            s.rendered = None;
            let failure = if !success {
                Some("RENDER_FAILED")
            } else if !saved {
                Some("CACHE_WRITE_FAILED")
            } else {
                None
            };
            play = std::mem::take(&mut s.chime_candidate) && saved && s.online;
            s.set_receipt(display.display_revision, failure);
            if failure.is_some() {
                s.render_retry = Some(Instant::now() + Duration::from_secs(5));
                s.status = "云端排班应用失败，保留最后成功版本".into();
            } else {
                s.render_retry = None;
                if s.online {
                    s.status.clear();
                }
            }
        } else if !saved {
            s.status = "重要通知已提醒，重启后可能再次提醒".into();
        }
        let retry = s.shown_dirty;
        drop(s);
        if writing && !saved {
            log::warn!("campus cache commit failed; previous snapshot retained");
            let _ = std::fs::remove_file(tmp);
        }
        if start.elapsed() > Duration::from_millis(250) {
            log::warn!(
                "campus cache worker took {} ms",
                start.elapsed().as_millis()
            );
        }
        if retry {
            self.wake_writer();
        }
        if play {
            chime::play();
        }
    }
}

fn stage_snapshot(path: &std::path::Path, next: &Stored) -> bool {
    storage::stage(path, next).is_ok()
}

impl Stored {
    fn after_paint(&mut self, display: &Display) {
        // A withdrawn event must not silently reappear when re-enabled.
        if let Some(clocks) = &display.countdowns
            && self.countdown_links.values().any(|id| !clocks.has(id))
        {
            Arc::make_mut(&mut self.countdown_links).retain(|_, id| clocks.has(id));
        }
        self.prune_alerts(display);
        self.cache = Some(display.clone());
        self.applied_at = Some(Utc::now());
        self.activated = true;
    }
}
