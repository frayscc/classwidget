//! Administrator policy shared by the desktop authority and its command handlers.
//! No passwords or hashes implement Debug; session state is deliberately not serializable.
use argon2::{
    Algorithm, Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier, Version,
    password_hash::SaltString,
};
use rand_core::{OsRng, RngCore};
use std::time::{Duration, Instant};
/// Use for owned native-dialog and IPC password buffers so they are cleared on drop.
pub use zeroize::Zeroizing;

pub const IDLE_TIMEOUT: Duration = Duration::from_secs(300);

/// Values must be monotonic durations from one process-local origin.
pub trait Clock {
    fn now(&self) -> Duration;
}

pub struct MonotonicClock(Instant);
impl Default for MonotonicClock {
    fn default() -> Self {
        Self(Instant::now())
    }
}
impl Clock for MonotonicClock {
    fn now(&self) -> Duration {
        self.0.elapsed()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Locked,
    Unlocked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Locked,
    StaleSession,
    AlreadyConfigured,
    NotConfigured,
    InvalidCredential,
    PasswordMismatch,
    InvalidPassword,
    RateLimited,
    InvalidHash,
    Crypto,
    Persistence,
}

/// An opaque, process-local generation. Never stored with configuration.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Session(u64);
impl Session {
    /// Wire generation, meaningful only within one authenticated authority epoch.
    pub fn id(self) -> u64 {
        self.0
    }
    pub fn from_id(id: u64) -> Self {
        Self(id)
    }
}
pub fn random_nonce() -> String {
    SaltString::generate(&mut OsRng).to_string()
}

pub struct SecurityManager<C: Clock> {
    clock: C,
    credential: Option<String>,
    session: Option<(Session, Duration)>,
    generation: u64,
    failures: u32,
    retry_at: Duration,
}

fn engine() -> Argon2<'static> {
    Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::default())
}

fn validate_password(password: &str, confirmation: &str) -> Result<(), Error> {
    if password != confirmation {
        return Err(Error::PasswordMismatch);
    }
    // Bound native UI/IPC inputs without silently truncating a teacher's password.
    if !(8..=1024).contains(&password.len()) {
        return Err(Error::InvalidPassword);
    }
    Ok(())
}

fn hash_password(password: &str) -> Result<String, Error> {
    let salt = SaltString::generate(&mut OsRng);
    engine()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|_| Error::Crypto)
}

fn validate_hash(encoded: &str) -> Result<(), Error> {
    if encoded.len() > 512 {
        return Err(Error::InvalidHash);
    }
    let parsed = PasswordHash::new(encoded).map_err(|_| Error::InvalidHash)?;
    // Accept only the policy we write. Corrupt/tampered parameters cannot trigger
    // unbounded allocation or cause a damaged configuration to look uninitialized.
    if parsed.algorithm.as_str() != "argon2id"
        || parsed.version != Some(19)
        || parsed.params.get_decimal("m") != Some(19456)
        || parsed.params.get_decimal("t") != Some(2)
        || parsed.params.get_decimal("p") != Some(1)
        || parsed.salt.is_none()
        || parsed.hash.is_none_or(|h| h.len() != 32)
    {
        return Err(Error::InvalidHash);
    }
    Ok(())
}

impl<C: Clock> SecurityManager<C> {
    /// Only a genuinely absent credential passes None. Read/parse failures must
    /// remain errors at the storage layer, never be mapped to first-run setup.
    pub fn new(clock: C, credential: Option<String>) -> Result<Self, Error> {
        if let Some(ref hash) = credential {
            validate_hash(hash)?;
        }
        Ok(Self {
            clock,
            credential,
            session: None,
            // Different authority launches must not reuse generation 1. Keep
            // the random origin exactly representable by native/JSON clients.
            generation: OsRng.next_u64() & ((1_u64 << 48) - 1),
            failures: 0,
            retry_at: Duration::ZERO,
        })
    }

    pub fn configured(&self) -> bool {
        self.credential.is_some()
    }
    pub fn current_session(&mut self) -> Option<Session> {
        self.state();
        self.session.map(|(session, _)| session)
    }

    pub fn state(&mut self) -> State {
        if self
            .session
            .is_some_and(|(_, last)| self.clock.now().saturating_sub(last) >= IDLE_TIMEOUT)
        {
            self.lock();
        }
        if self.session.is_some() {
            State::Unlocked
        } else {
            State::Locked
        }
    }

    /// Manual lock, Windows session lock/logoff/suspend/resume share this path.
    pub fn lock(&mut self) {
        self.session = None;
        self.generation = self
            .generation
            .checked_add(1)
            .expect("session generation exhausted");
    }

    /// persist must atomically save the PHC string, without logging it. Failed
    /// persistence leaves the authority unconfigured and locked.
    pub fn initialize(
        &mut self,
        password: &str,
        confirmation: &str,
        persist: impl FnOnce(&str) -> Result<(), Error>,
    ) -> Result<(), Error> {
        if self.configured() {
            return Err(Error::AlreadyConfigured);
        }
        validate_password(password, confirmation)?;
        let hash = hash_password(password)?;
        persist(&hash)?;
        self.credential = Some(hash);
        self.lock();
        Ok(())
    }

    fn verify(&mut self, password: &str) -> Result<(), Error> {
        if self.clock.now() < self.retry_at {
            return Err(Error::RateLimited);
        }
        let hash = self.credential.as_ref().ok_or(Error::NotConfigured)?;
        let valid = password.len() <= 1024
            && PasswordHash::new(hash).is_ok_and(|parsed| {
                engine()
                    .verify_password(password.as_bytes(), &parsed)
                    .is_ok()
            });
        if !valid {
            self.failures = self.failures.saturating_add(1);
            // Three initial attempts, then bounded 1..60 second backoff.
            if self.failures >= 3 {
                self.retry_at = self.clock.now()
                    + Duration::from_secs((1_u64 << (self.failures - 3).min(6)).min(60));
            }
            return Err(Error::InvalidCredential);
        }
        self.failures = 0;
        self.retry_at = Duration::ZERO;
        Ok(())
    }

    pub fn unlock(&mut self, password: &str) -> Result<Session, Error> {
        self.verify(password)?;
        self.lock();
        let session = Session(self.generation);
        self.session = Some((session, self.clock.now()));
        Ok(session)
    }

    /// Check again at the real mutation boundary, after asynchronous work.
    /// Merely checking permission (or polling state) does not renew activity.
    pub fn authorize(&mut self, session: Session) -> Result<(), Error> {
        if self.state() == State::Locked {
            return Err(Error::Locked);
        }
        if self.session.is_none_or(|(active, _)| active != session) {
            return Err(Error::StaleSession);
        }
        Ok(())
    }

    /// Call only for an accepted administrator action, never mouse hover,
    /// widget clock ticks, background tasks, polling or other Windows apps.
    pub fn activity(&mut self, session: Session) -> Result<(), Error> {
        self.authorize(session)?;
        self.session = Some((session, self.clock.now()));
        Ok(())
    }

    pub fn change_password(
        &mut self,
        session: Session,
        old: &str,
        new: &str,
        confirmation: &str,
        persist: impl FnOnce(&str) -> Result<(), Error>,
    ) -> Result<(), Error> {
        self.authorize(session)?;
        validate_password(new, confirmation)?;
        self.verify(old)?;
        let hash = hash_password(new)?;
        self.authorize(session)?;
        persist(&hash)?;
        self.credential = Some(hash);
        // Revoke every outstanding operation and require a fresh unlock.
        self.lock();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, rc::Rc};
    #[derive(Clone, Default)]
    struct TestClock(Rc<Cell<Duration>>);
    impl Clock for TestClock {
        fn now(&self) -> Duration {
            self.0.get()
        }
    }
    impl TestClock {
        fn set(&self, secs: u64) {
            self.0.set(Duration::from_secs(secs));
        }
    }
    const PASSWORD: &str = "test-only teacher password";
    fn configured() -> (SecurityManager<TestClock>, TestClock) {
        let clock = TestClock::default();
        let mut manager = SecurityManager::new(clock.clone(), None).unwrap();
        manager.initialize(PASSWORD, PASSWORD, |_| Ok(())).unwrap();
        (manager, clock)
    }
    #[test]
    fn startup_setup_and_restart_are_locked() {
        let clock = TestClock::default();
        let mut manager = SecurityManager::new(clock.clone(), None).unwrap();
        assert_eq!(manager.state(), State::Locked);
        assert_eq!(manager.unlock(PASSWORD), Err(Error::NotConfigured));
        assert_eq!(
            manager.initialize(PASSWORD, "different", |_| Ok(())),
            Err(Error::PasswordMismatch)
        );
        let mut saved = String::new();
        manager
            .initialize(PASSWORD, PASSWORD, |hash| {
                saved = hash.into();
                Ok(())
            })
            .unwrap();
        assert!(saved.starts_with("$argon2id$v=19$"));
        assert!(!saved.contains(PASSWORD));
        assert_eq!(manager.state(), State::Locked);
        manager.unlock(PASSWORD).unwrap();
        let mut restarted = SecurityManager::new(clock, Some(saved)).unwrap();
        assert_eq!(restarted.state(), State::Locked);
    }
    #[test]
    fn expires_at_300_and_permission_polls_do_not_renew() {
        let (mut manager, clock) = configured();
        let session = manager.unlock(PASSWORD).unwrap();
        clock.set(299);
        assert_eq!(manager.authorize(session), Ok(()));
        clock.set(300);
        assert_eq!(manager.authorize(session), Err(Error::Locked));
        assert_eq!(manager.activity(session), Err(Error::Locked));
    }
    #[test]
    fn accepted_management_action_renews_session() {
        let (mut manager, clock) = configured();
        let session = manager.unlock(PASSWORD).unwrap();
        clock.set(299);
        manager.activity(session).unwrap();
        clock.set(598);
        assert_eq!(manager.authorize(session), Ok(()));
        clock.set(599);
        assert_eq!(manager.authorize(session), Err(Error::Locked));
    }
    #[test]
    fn lock_and_reunlock_reject_old_async_operations() {
        let (mut manager, _) = configured();
        let old = manager.unlock(PASSWORD).unwrap();
        manager.lock();
        assert_eq!(manager.authorize(old), Err(Error::Locked));
        let new = manager.unlock(PASSWORD).unwrap();
        assert_ne!(old, new);
        assert_eq!(manager.authorize(old), Err(Error::StaleSession));
        assert_eq!(manager.authorize(new), Ok(()));
    }
    #[test]
    fn failed_passwords_are_rate_limited() {
        let (mut manager, clock) = configured();
        for _ in 0..3 {
            assert_eq!(manager.unlock("wrong"), Err(Error::InvalidCredential));
        }
        assert_eq!(manager.unlock(PASSWORD), Err(Error::RateLimited));
        clock.set(1);
        assert!(manager.unlock(PASSWORD).is_ok());
    }
    #[test]
    fn failed_persistence_does_not_replace_credentials() {
        let clock = TestClock::default();
        let mut manager = SecurityManager::new(clock, None).unwrap();
        assert_eq!(
            manager.initialize(PASSWORD, PASSWORD, |_| Err(Error::Persistence)),
            Err(Error::Persistence)
        );
        assert!(!manager.configured());
        assert_eq!(manager.state(), State::Locked);
    }
    #[test]
    fn corrupt_credentials_never_become_first_run() {
        assert!(matches!(
            SecurityManager::new(TestClock::default(), Some("broken".into())),
            Err(Error::InvalidHash)
        ));
        let encoded = hash_password(PASSWORD)
            .unwrap()
            .replace("m=19456", "m=999999999");
        assert!(matches!(
            SecurityManager::new(TestClock::default(), Some(encoded)),
            Err(Error::InvalidHash)
        ));
    }
    #[test]
    fn password_change_requires_session_and_old_password_and_revokes_session() {
        let (mut manager, _) = configured();
        let session = manager.unlock(PASSWORD).unwrap();
        assert_eq!(
            manager.change_password(session, "wrong", "new password", "new password", |_| Ok(())),
            Err(Error::InvalidCredential)
        );
        assert_eq!(
            manager.change_password(session, PASSWORD, "new password", "new password", |_| Err(
                Error::Persistence
            )),
            Err(Error::Persistence)
        );
        let mut saved = String::new();
        manager
            .change_password(session, PASSWORD, "new password", "new password", |hash| {
                saved = hash.into();
                Ok(())
            })
            .unwrap();
        assert_eq!(manager.authorize(session), Err(Error::Locked));
        assert_eq!(manager.unlock(PASSWORD), Err(Error::InvalidCredential));
        assert!(manager.unlock("new password").is_ok());
        assert!(!saved.is_empty());
    }
    #[test]
    fn independent_salts_produce_distinct_hashes() {
        assert_ne!(
            hash_password(PASSWORD).unwrap(),
            hash_password(PASSWORD).unwrap()
        );
    }
}
