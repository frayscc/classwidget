//! One Rust authority. Panels/CLI never write management data directly.
//! Loopback transport uses a per-launch random nonce in the user's private data
//! directory. This is an application lock, not a boundary against the same OS user.
use classroom_security::{Error, MonotonicClock, SecurityManager, Session, State, Zeroizing};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
static TRANSACTION: Mutex<()> = Mutex::new(());
thread_local! { static TRANSACTION_DEPTH: Cell<usize> = const { Cell::new(0) }; }
/// Serialize real native mutations with authority revocation. Nested calls on
/// the same thread share the transaction instead of deadlocking.
pub struct Transaction {
    _held: Option<std::sync::MutexGuard<'static, ()>>,
}
pub fn transaction() -> Transaction {
    let nested = TRANSACTION_DEPTH.with(|d| d.get() > 0);
    let held = if nested {
        None
    } else {
        Some(TRANSACTION.lock().unwrap_or_else(|e| e.into_inner()))
    };
    TRANSACTION_DEPTH.with(|d| d.set(d.get() + 1));
    Transaction { _held: held }
}
impl Drop for Transaction {
    fn drop(&mut self) {
        TRANSACTION_DEPTH.with(|d| d.set(d.get() - 1));
    }
}
use vitrine_widgets::{config::Config, gallery::Prefs, layout::Layout, package, paths};

use crate::data_core::duty_management::{DutyCountChange, DutyDayEdit, DutyGuard};

type Manager = SecurityManager<MonotonicClock>;
struct Authority {
    manager: Option<Manager>,
    credential: PathBuf,
    data_dir: PathBuf,
}
static AUTHORITY: OnceLock<Arc<Mutex<Authority>>> = OnceLock::new();
static ENDPOINT: OnceLock<Endpoint> = OnceLock::new();
static CLIENT_SESSION: OnceLock<Option<u64>> = OnceLock::new();
#[derive(Clone, Serialize, Deserialize)]
struct Endpoint {
    port: u16,
    nonce: String,
}
#[derive(Serialize, Deserialize)]
struct Request {
    nonce: String,
    session: Option<u64>,
    op: Op,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", content = "data")]
pub enum Op {
    Status,
    Campus(crate::campus::Command),
    Initialize {
        password: String,
        confirmation: String,
    },
    Unlock(String),
    Change {
        old: String,
        new: String,
        confirmation: String,
    },
    Lock,
    Activity,
    SaveLayout(Layout),
    #[serde(skip)]
    RecoverLayout([u8; 32]),
    ChangeShortcut(crate::shortcuts::Change),
    SaveSchedule(Box<crate::schedule_manager::Change>),
    ScheduleBook(crate::schedule_manager::BookEdit),
    SaveTerm {
        expected_revision: u64,
        term: crate::data_core::TermConfig,
    },
    SaveScheduleCore {
        expected_revision: u64,
        op: crate::data_core::ScheduleCoreOp,
    },
    SaveDuty {
        expected_revision: u64,
        duty: crate::data_core::DutyConfig,
        #[serde(default)]
        confirmation_sources: Option<(u64, u64)>,
    },
    SaveDutyPlan {
        expected_plan: u64,
        duty: crate::data_core::DutyConfig,
        changes: Vec<DutyCountChange>,
        clear_from: Option<std::collections::BTreeMap<String, u32>>,
        removed_overrides: std::collections::BTreeMap<String, String>,
    },
    DutyDay {
        guard: DutyGuard,
        edit: DutyDayEdit,
        confirmation: Option<String>,
    },
    RecordDutySkip {
        expected_revision: u64,
        record: crate::data_core::DutySkipRecord,
    },
    SaveAttendance {
        expected_revision: u64,
        edit: crate::data_core::AttendanceEdit,
    },
    SaveAnnouncement {
        expected_revision: u64,
        announcement: crate::data_core::AnnouncementConfig,
    },
    MigrateTeachingSuite,
    Wallpaper(String, crate::paper::imported::Change),
    SaveConfig(Config),
    SaveGallery(Prefs),
    Install(String),
    Uninstall(String),
    Autostart(bool),
    DevPath(String),
}

fn error(e: Error) -> String {
    match e {
        Error::InvalidCredential => "密码错误",
        Error::RateLimited => "尝试过于频繁，请稍后重试",
        Error::PasswordMismatch => "两次输入的密码不一致",
        Error::InvalidPassword => "密码需为 8–1024 字节",
        Error::AlreadyConfigured => "管理员密码已设置",
        Error::NotConfigured => "请先设置管理员密码",
        Error::InvalidHash => "安全配置损坏，请使用离线恢复流程",
        Error::Persistence => "无法保存安全配置",
        _ => "已锁定或会话已失效，请重新解锁",
    }
    .into()
}
fn persist(path: &std::path::Path, hash: &str) -> Result<(), Error> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, hash).map_err(|_| Error::Persistence)?;
    std::fs::rename(tmp, path).map_err(|_| Error::Persistence)
}
fn status(a: &mut Authority) -> Value {
    let Some(m) = &mut a.manager else {
        return json!({"configured":true,"unlocked":false,"damaged":true});
    };
    json!({"configured":m.configured(),"unlocked":m.state()==State::Unlocked,
        "session":m.current_session().map(Session::id),"editing":crate::runtime::EDITING.load(Ordering::Relaxed)})
}
fn init_authority(dir: PathBuf) -> Result<Arc<Mutex<Authority>>, String> {
    let credential = dir.join("security.phc");
    let loaded = match std::fs::metadata(&credential).and_then(|meta| {
        if meta.len() > 512 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "invalid credential",
            ));
        }
        std::fs::read_to_string(&credential)
    }) {
        Ok(s) => SecurityManager::new(MonotonicClock::default(), Some(s)).ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            SecurityManager::new(MonotonicClock::default(), None).ok()
        }
        Err(_) => None, // fail closed, keep widgets running
    };
    let authority = Arc::new(Mutex::new(Authority {
        manager: loaded,
        credential,
        data_dir: dir.clone(),
    }));
    AUTHORITY
        .set(authority.clone())
        .map_err(|_| "authority already running")?;
    Ok(authority)
}
static OFFLINE: OnceLock<()> = OnceLock::new();
pub fn start_recovery() -> Result<(), String> {
    let a = init_authority(paths::data_dir())?;
    if !a
        .lock()
        .map_err(|_| "权限服务不可用")?
        .manager
        .as_ref()
        .is_some_and(|m| m.configured())
    {
        return Err("未找到有效管理密码，停止操作。".into());
    }
    OFFLINE.set(()).map_err(|_| "已在修复".to_owned())
}
pub fn start() -> Result<(), String> {
    let dir = paths::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let authority = init_authority(dir.clone())?;
    let listener =
        TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
    let endpoint = Endpoint {
        port: listener.local_addr().map_err(|e| e.to_string())?.port(),
        nonce: classroom_security::random_nonce(),
    };
    let endpoint_path = dir.join("security-session.json");
    std::fs::write(
        &endpoint_path,
        serde_json::to_vec(&endpoint).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let _ = ENDPOINT.set(endpoint.clone());
    std::thread::spawn(move || {
        let active = Arc::new(AtomicUsize::new(0));
        for connection in listener.incoming().flatten() {
            if active.fetch_add(1, Ordering::SeqCst) >= 8 {
                active.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            let (authority, endpoint, active) =
                (authority.clone(), endpoint.clone(), active.clone());
            std::thread::spawn(move || {
                let mut connection = connection;
                let _ = connection.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = connection.set_write_timeout(Some(Duration::from_secs(5)));
                let response = receive(&mut connection).and_then(|bytes| {
                    let request: Request =
                        serde_json::from_slice(&bytes).map_err(|_| "无效请求".to_string())?;
                    if request.nonce != endpoint.nonce {
                        return Err("无效会话".into());
                    }
                    dispatch(&authority, request.session, request.op)
                });
                let value = match response {
                    Ok(value) => json!({"ok":value}),
                    Err(e) => json!({"error":e}),
                };
                let _ = send(&mut connection, &value);
                active.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    Ok(())
}
const MAX_MESSAGE: usize = 4 * 1024 * 1024;
fn receive(stream: &mut TcpStream) -> Result<Zeroizing<Vec<u8>>, String> {
    let mut length = [0; 4];
    stream
        .read_exact(&mut length)
        .map_err(|_| "主程序连接失败")?;
    let length = u32::from_le_bytes(length) as usize;
    if length > MAX_MESSAGE {
        return Err("请求过大".into());
    }
    let mut bytes = Zeroizing::new(vec![0; length]);
    stream
        .read_exact(&mut bytes)
        .map_err(|_| "主程序连接失败")?;
    Ok(bytes)
}
fn send(stream: &mut TcpStream, value: &impl Serialize) -> Result<(), String> {
    let bytes = Zeroizing::new(serde_json::to_vec(value).map_err(|_| "请求编码失败")?);
    if bytes.len() > MAX_MESSAGE {
        return Err("请求过大".into());
    }
    stream
        .write_all(&(bytes.len() as u32).to_le_bytes())
        .and_then(|_| stream.write_all(&bytes))
        .map_err(|_| "主程序连接失败".into())
}
fn dispatch(
    authority: &Arc<Mutex<Authority>>,
    session: Option<u64>,
    op: Op,
) -> Result<Value, String> {
    dispatch_with_activity(authority, session, op, true)
}
fn dispatch_with_activity(
    authority: &Arc<Mutex<Authority>>,
    session: Option<u64>,
    op: Op,
    renew: bool,
) -> Result<Value, String> {
    if let Op::Campus(cmd) = op {
        return crate::campus::service()?
            .command(session.ok_or_else(|| error(Error::Locked))?, cmd);
    }
    // Slow extraction occurs without holding the authority; only the atomic
    // package replacement holds the same lock as session revocation.
    if let Op::Install(path) = op {
        let data_dir;
        {
            let mut a = authority.lock().map_err(|_| "权限服务不可用")?;
            data_dir = a.data_dir.clone();
            let m = a
                .manager
                .as_mut()
                .ok_or_else(|| error(Error::InvalidHash))?;
            m.authorize(Session::from_id(
                session.ok_or_else(|| error(Error::Locked))?,
            ))
            .map_err(error)?;
        }
        let prepared =
            package::prepare_install(std::path::Path::new(&path), &data_dir.join("packages"))
                .map_err(|e| crate::i18n::package_error(&e))?;
        let value = commit_install(authority, session, prepared, renew)?;
        crate::runtime::notify_reload();
        return Ok(value);
    }
    if matches!(op, Op::Status | Op::Activity) {
        // The panel makes these synchronous requests from its UI callbacks.
        // Neither touches native data. Serialize session checks and renewal
        // with revocation via the authority itself, not a caller's transaction.
        let mut a = authority.lock().map_err(|_| "权限服务不可用")?;
        if matches!(op, Op::Activity) {
            let session = Session::from_id(session.ok_or_else(|| error(Error::Locked))?);
            let m = a
                .manager
                .as_mut()
                .ok_or_else(|| error(Error::InvalidHash))?;
            if renew {
                m.activity(session)
            } else {
                m.authorize(session)
            }
            .map_err(error)?;
        }
        return Ok(status(&mut a));
    }
    let _transaction = transaction();
    let mut a = authority.lock().map_err(|_| "权限服务不可用")?;
    let Authority {
        manager,
        credential,
        data_dir,
    } = &mut *a;
    let path = credential.clone();
    let data_dir = data_dir.clone();
    let m = manager.as_mut().ok_or_else(|| error(Error::InvalidHash))?;
    match op {
        Op::Initialize {
            password,
            confirmation,
        } => {
            let (password, confirmation) = (Zeroizing::new(password), Zeroizing::new(confirmation));
            m.initialize(&password, &confirmation, |h| persist(&path, h))
                .map_err(error)?;
        }
        Op::Unlock(password) => {
            let session = m.unlock(&Zeroizing::new(password)).map_err(error)?;
            if OFFLINE.get().is_none() {
                m.authorize(session).map_err(error)?;
                if let Err(e) = crate::layout_recovery::preserve_upgrade(&data_dir) {
                    log::warn!("layout snapshot: {e}");
                }
            }
        }
        Op::Lock => {
            m.lock();
        }
        op => {
            let session = Session::from_id(session.ok_or_else(|| error(Error::Locked))?);
            m.authorize(session).map_err(error)?;
            match op {
                Op::Change {
                    old,
                    new,
                    confirmation,
                } => {
                    m.change_password(
                        session,
                        &Zeroizing::new(old),
                        &Zeroizing::new(new),
                        &Zeroizing::new(confirmation),
                        |h| persist(&path, h),
                    )
                    .map_err(error)?;
                    return Ok(status(&mut a));
                }
                // Decode older IPC commands, but no local teaching write or
                // confirmation path remains, including before first pairing.
                Op::SaveSchedule(_)
                | Op::ScheduleBook(_)
                | Op::SaveTerm { .. }
                | Op::SaveScheduleCore { .. }
                | Op::SaveDuty { .. }
                | Op::SaveDutyPlan { .. }
                | Op::DutyDay { .. }
                | Op::RecordDutySkip { .. }
                | Op::SaveAttendance { .. }
                | Op::SaveAnnouncement { .. } => {
                    return Err("本地记录只读，请在 Studio 管理教学内容。".into());
                }
                Op::MigrateTeachingSuite => {
                    crate::data_core::migrate_teaching_suite(
                        &data_dir,
                        &crate::schedule_manager::today(),
                    )?;
                }
                Op::ChangeShortcut(change) => {
                    crate::shortcuts::save(&data_dir.join("layout.json"), change)?;
                }
                Op::RecoverLayout(token) => crate::layout_recovery::commit(&data_dir, token)?,
                Op::SaveLayout(layout) => save_layout(&data_dir.join("layout.json"), layout)?,
                Op::Wallpaper(id, change) => {
                    crate::paper::imported::commit(&id, change).map_err(|e| e.to_string())?
                }
                Op::SaveConfig(config)
                    if config.wallpaper.style == 10
                        && crate::paper::imported::folder(&config.wallpaper.imported)
                            .and_then(|d| crate::paper::imported::read(&d))
                            .is_err() =>
                {
                    return Err("壁纸不可用".into());
                }
                Op::SaveConfig(config) if !config.wallpaper.valid() => {
                    return Err("请检查壁纸和城市设置。".into());
                }
                Op::SaveConfig(config) => config
                    .save(&data_dir.join("settings.json"))
                    .map_err(|e| e.to_string())?,
                Op::SaveGallery(prefs) => prefs
                    .save(&data_dir.join("gallery.json"))
                    .map_err(|e| e.to_string())?,
                Op::Uninstall(id) => package::uninstall(&id, &data_dir.join("packages"))
                    .map_err(|e| e.to_string())?,
                Op::Autostart(on) => {
                    crate::shellapi::set_autostart(on).map_err(|e| e.to_string())?
                }
                Op::DevPath(path) => {
                    let path = std::path::PathBuf::from(path);
                    package::open_dir(&path).map_err(|e| e.to_string())?;
                    crate::runtime::DEV_DIR
                        .set(path)
                        .map_err(|_| "开发目录已设置，请重启后重新选择")?;
                }
                _ => return Err("不支持的管理请求".into()),
            }
            // The mutation was authorized under this same mutex immediately
            // before its atomic commit. Crossing the deadline DURING commit
            // must not turn an already saved change into an error/retry.
            if renew {
                let _ = m.activity(session);
            }
        }
    }
    Ok(status(&mut a))
}
/// Only allow presentation changes. Compare against disk, not a panel's snapshot,
/// so an older panel cannot write a roster or a former class back via SaveLayout.
fn save_layout(path: &std::path::Path, mut next: Layout) -> Result<(), String> {
    let old = Layout::load(path)
        .map_err(|e| format!("无法读取 layout.json，请退出后运行布局修复工具。{e}"))?;
    for item in &mut next.instances {
        let prev = old
            .instance(&item.id)
            .filter(|i| i.package == item.package && i.widget == item.widget);
        let protected =
            |key: &str| crate::data_core::hidden_setting(&item.package, &item.widget, key);
        let transient =
            |key: &str| matches!(key, "_teaching" | "_rollCall" | "_dutySkip" | "roster");
        for (key, value) in &item.settings {
            if protected(key) && prev.and_then(|i| i.settings.get(key)) != Some(value) {
                return Err("本地记录只读，请在 Studio 管理教学内容。".into());
            }
        }
        // An unchanged stale preview from an old layout must not block moving
        // a card. Discard it instead of storing it again.
        item.settings.retain(|k, _| !protected(k) || !transient(k));
        if let Some(prev) = prev {
            for (key, value) in &prev.settings {
                if protected(key) && !transient(key) {
                    item.settings.insert(key.clone(), value.clone());
                }
            }
        }
    }
    next.save(path).map_err(|e| e.to_string())
}

fn commit_install(
    authority: &Arc<Mutex<Authority>>,
    session: Option<u64>,
    prepared: package::PreparedInstall,
    renew: bool,
) -> Result<Value, String> {
    let _transaction = transaction();
    let mut a = authority.lock().map_err(|_| "权限服务不可用")?;
    let m = a
        .manager
        .as_mut()
        .ok_or_else(|| error(Error::InvalidHash))?;
    let session = Session::from_id(session.ok_or_else(|| error(Error::Locked))?);
    m.authorize(session).map_err(error)?;
    let installed = prepared.commit().map_err(|e| e.to_string())?;
    if renew {
        let _ = m.activity(session);
    }
    Ok(json!({"id":installed.manifest.id}))
}
fn endpoint() -> Result<&'static Endpoint, String> {
    if let Some(e) = ENDPOINT.get() {
        return Ok(e);
    }
    let file = paths::data_dir().join("security-session.json");
    if std::fs::metadata(&file)
        .map_err(|_| "请先启动 ClassWidget Desktop")?
        .len()
        > 2048
    {
        return Err("权限服务不可用".into());
    }
    let bytes = std::fs::read(file).map_err(|_| "请先启动 ClassWidget Desktop")?;
    let value = serde_json::from_slice(&bytes).map_err(|_| "权限服务不可用")?;
    let _ = ENDPOINT.set(value);
    ENDPOINT.get().ok_or("权限服务不可用".into())
}
pub fn request(op: Op, session: Option<u64>) -> Result<Value, String> {
    if OFFLINE.get().is_some() {
        if !matches!(
            op,
            Op::Status | Op::Unlock(_) | Op::Lock | Op::RecoverLayout(_)
        ) {
            return Err("离线修复不支持此操作".into());
        }
        return dispatch(AUTHORITY.get().ok_or("权限服务不可用")?, session, op);
    }
    let endpoint = endpoint()?;
    let addr = SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, endpoint.port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(1))
        .map_err(|_| "请先启动 ClassWidget Desktop")?;
    let timeout = match &op {
        Op::Status | Op::Activity | Op::Campus(crate::campus::Command::Status) => {
            Duration::from_secs(2)
        }
        _ => Duration::from_secs(30),
    };
    stream
        .set_read_timeout(Some(timeout))
        .map_err(|_| "本机通信不可用")?;
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    send(
        &mut stream,
        &Request {
            nonce: endpoint.nonce.clone(),
            session,
            op,
        },
    )?;
    let response: Value = serde_json::from_slice(&receive(&mut stream).inspect_err(|_| {
        log::warn!(
            "local IPC response unavailable (budget {}s)",
            timeout.as_secs()
        );
    })?)
    .map_err(|_| "权限响应无效")?;
    if let Some(e) = response.get("error").and_then(Value::as_str) {
        return Err(e.into());
    }
    Ok(response["ok"].clone())
}
/// Serialize final device dispatch checks with Classroom Lock revocation.
pub(crate) fn campus_authorize<T>(
    epoch: u64,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _guard = transaction();
    let authority = AUTHORITY
        .get()
        .ok_or("权限服务不可用")?
        .lock()
        .map_err(|_| "权限服务不可用")?;
    check_campus_session(authority, epoch, f)
}

/// A local snapshot may be requested by the panel during a native transaction.
/// Only access in-memory data here. Persistent writes use campus_authorize.
pub(crate) fn try_campus_session<T>(
    epoch: u64,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let authority = AUTHORITY
        .get()
        .ok_or("权限服务不可用")?
        .try_lock()
        .map_err(|_| "权限服务忙，请稍后重试")?;
    check_campus_session(authority, epoch, f)
}

/// Roster preview is a best-effort memory update on the display sync worker.
/// Keep the same lock order as writes but never wait on either lock.
pub(crate) fn try_campus_preview(
    epoch: u64,
    f: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let _guard = TRANSACTION.try_lock().map_err(|_| "正在执行管理操作")?;
    try_campus_session(epoch, f)
}

fn check_campus_session<T>(
    mut authority: std::sync::MutexGuard<'_, Authority>,
    epoch: u64,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    authority
        .manager
        .as_mut()
        .ok_or_else(|| error(Error::InvalidHash))?
        .authorize(Session::from_id(epoch))
        .map_err(error)?;
    if crate::runtime::EDITING.load(Ordering::Relaxed) {
        return Err("请先退出桌面布局编辑".into());
    }
    f()
}

pub fn bind_client() -> Result<(), String> {
    let status = request(Op::Status, None)?;
    let session = status["session"]
        .as_u64()
        .filter(|_| status["unlocked"] == true)
        .ok_or("请先管理员解锁")?;
    if let Some(existing) = CLIENT_SESSION.get() {
        if *existing != Some(session) {
            return Err("管理会话已失效".into());
        }
    } else {
        let _ = CLIENT_SESSION.set(Some(session));
    }
    Ok(())
}
pub fn mutate(op: Op) -> Result<Value, String> {
    request(op, CLIENT_SESSION.get().copied().flatten())
}
pub fn client_epoch() -> Option<u64> {
    CLIENT_SESSION.get().copied().flatten()
}
pub fn client_alive() -> bool {
    let Ok(s) = request(Op::Status, None) else {
        return false;
    };
    s["unlocked"] == true && s["session"].as_u64() == CLIENT_SESSION.get().copied().flatten()
}
pub fn is_unlocked() -> bool {
    AUTHORITY
        .get()
        .and_then(|a| a.lock().ok())
        .and_then(|mut a| a.manager.as_mut().map(|m| m.state() == State::Unlocked))
        .unwrap_or(false)
}
pub fn ui_activity() -> bool {
    AUTHORITY.get().is_some_and(|a| activity_now(a))
}
fn activity_now(authority: &Mutex<Authority>) -> bool {
    authority.try_lock().is_ok_and(renew_current)
}
fn renew_current(mut a: std::sync::MutexGuard<'_, Authority>) -> bool {
    let Some(m) = &mut a.manager else {
        return false;
    };
    let Some(session) = m.current_session() else {
        return false;
    };
    m.activity(session).is_ok()
}
pub fn lock() {
    let _transaction = transaction();
    if let Some(a) = AUTHORITY.get()
        && let Ok(mut a) = a.lock()
        && let Some(m) = &mut a.manager
    {
        m.lock();
    }
}
pub fn shortcuts_configured() -> bool {
    AUTHORITY
        .get()
        .and_then(|a| a.lock().ok())
        .is_some_and(|a| a.manager.as_ref().is_some_and(|m| m.configured()))
}
/// Never make the window procedure or OLE drag loop wait on a password
/// verification or management commit. A busy authority grants no access.
pub fn shortcuts_configured_now() -> bool {
    AUTHORITY.get().is_some_and(|a| configured_now(a))
}
fn configured_now(authority: &Mutex<Authority>) -> bool {
    authority
        .try_lock()
        .is_ok_and(|a| a.manager.as_ref().is_some_and(|m| m.configured()))
}
pub fn needs_setup() -> bool {
    AUTHORITY
        .get()
        .and_then(|a| a.lock().ok())
        .and_then(|a| a.manager.as_ref().map(|m| !m.configured()))
        .unwrap_or(false)
}
pub(crate) fn install_official_suite(epoch: u64) -> Result<(), String> {
    let authority = AUTHORITY.get().ok_or("权限服务不可用")?;
    let dir = {
        let mut a = authority.lock().map_err(|_| "权限服务不可用")?;
        let m = a.manager.as_mut().ok_or("权限服务不可用")?;
        m.authorize(Session::from_id(epoch)).map_err(error)?;
        a.data_dir.join("packages")
    };
    let bytes = include_bytes!("../../../../teaching-0.11.2.vitrine");
    let prepared = package::prepare_reader(std::io::Cursor::new(bytes.as_slice()), &dir)
        .map_err(|e| e.to_string())?;
    commit_install(authority, Some(epoch), prepared, false).map(|_| ())
}

pub fn local_mutate(op: Op) -> Result<Value, String> {
    let a = AUTHORITY.get().ok_or("权限服务不可用")?;
    let session = a
        .lock()
        .map_err(|_| "权限服务不可用")?
        .manager
        .as_mut()
        .and_then(|m| m.current_session())
        .map(Session::id);
    // Native user callbacks renew at the accepted input boundary. Automatic
    // native writes (including development file watchers) never renew activity.
    dispatch_with_activity(a, session, op, false)
}
pub fn epoch() -> Option<u64> {
    AUTHORITY
        .get()
        .and_then(|a| a.lock().ok())
        .and_then(|mut a| a.manager.as_mut().and_then(|m| m.current_session()))
        .map(Session::id)
}
/// Read-only UI sampling. Contention grants no rights, but must not simulate
/// a lock/unlock cycle (which would reinstall packages and reload the layout).
pub fn ui_epoch() -> Result<Option<u64>, ()> {
    let Some(auth) = AUTHORITY.get() else {
        return Ok(None);
    };
    let mut a = auth.try_lock().map_err(|_| ())?;
    Ok(a.manager
        .as_mut()
        .and_then(|m| m.current_session())
        .map(Session::id))
}
pub fn show_dialog(change: bool) {
    if let Ok(exe) = std::env::current_exe() {
        let mut cmd = std::process::Command::new(exe);
        cmd.arg("--security");
        if change {
            cmd.arg("--change-password");
        }
        match cmd.spawn() {
            Ok(child) => log::info!("local security dialog launched pid={}", child.id()),
            Err(e) => {
                log::error!("security dialog spawn failed: {:?}", e.kind());
                crate::liveness::dialog_error();
            }
        }
    } else {
        crate::liveness::dialog_error();
    }
}

/// Native file pickers have their own modal loop. Close only this management
/// thread's windows on revocation, even while Slint's timer is not dispatching.
pub struct ManagementWatch(Arc<std::sync::atomic::AtomicBool>);
impl Drop for ManagementWatch {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Relaxed);
    }
}
pub fn watch_management_windows() -> ManagementWatch {
    let thread = unsafe { windows::Win32::System::Threading::GetCurrentThreadId() };
    let active = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let running = active.clone();
    std::thread::spawn(move || {
        while running.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(250));
            if !running.load(Ordering::Relaxed) {
                break;
            }
            if !client_alive() {
                unsafe extern "system" fn close(
                    window: windows::Win32::Foundation::HWND,
                    _: windows::Win32::Foundation::LPARAM,
                ) -> windows::core::BOOL {
                    use windows::Win32::{
                        Foundation::{LPARAM, WPARAM},
                        UI::WindowsAndMessaging::{
                            GWL_STYLE, GetWindowLongPtrW, IsWindowVisible, PostMessageW, WM_CLOSE,
                            WS_CAPTION,
                        },
                    };
                    // Do not destroy winit's hidden event target or our bridge:
                    // doing so can strand the event loop before its expiry timer runs.
                    if unsafe { IsWindowVisible(window).as_bool() }
                        && unsafe { GetWindowLongPtrW(window, GWL_STYLE) } as u32 & WS_CAPTION.0
                            != 0
                    {
                        let _ =
                            unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) };
                    }
                    windows::core::BOOL(1)
                }
                let _ = unsafe {
                    windows::Win32::UI::WindowsAndMessaging::EnumThreadWindows(
                        thread,
                        Some(close),
                        windows::Win32::Foundation::LPARAM(0),
                    )
                };
                let _ = slint::quit_event_loop();
                break;
            }
        }
    });
    ManagementWatch(active)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_ui_declines_while_authority_is_busy_then_recovers() {
        let (_sandbox, auth, password) = fixture();
        assert!(!activity_now(&auth));
        dispatch(&auth, None, Op::Unlock(password)).unwrap();
        let guard = auth.lock().unwrap();
        let other = auth.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            tx.send((configured_now(&other), activity_now(&other)))
                .unwrap();
        });
        let response = rx.recv_timeout(Duration::from_secs(1));
        drop(guard);
        worker.join().unwrap();
        assert_eq!(response.unwrap(), (false, false));
        assert!(configured_now(&auth));
        assert!(activity_now(&auth));
        dispatch(&auth, None, Op::Lock).unwrap();
        assert!(configured_now(&auth));
        assert!(!activity_now(&auth));
        assert_eq!(
            dispatch(&auth, None, Op::Status).unwrap()["unlocked"],
            false
        );
    }

    #[test]
    fn password_dialog_status_is_independent_of_native_transaction() {
        let (_sandbox, auth, _) = fixture();
        let transaction = transaction();
        let (tx, rx) = std::sync::mpsc::channel();
        let worker =
            std::thread::spawn(move || tx.send(dispatch(&auth, None, Op::Status)).unwrap());
        let response = rx.recv_timeout(Duration::from_secs(1));
        drop(transaction);
        assert_eq!(response.unwrap().unwrap()["unlocked"], false);
        worker.join().unwrap();
    }

    #[test]
    fn panel_activity_checks_current_session_without_waiting_on_native_transaction() {
        let (_sandbox, auth, password) = fixture();
        let session = dispatch(&auth, None, Op::Unlock(password)).unwrap()["session"].as_u64();
        let transaction = transaction();
        let other = auth.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            tx.send(dispatch(&other, session, Op::Activity)).unwrap();
        });
        let response = rx.recv_timeout(Duration::from_secs(1));
        drop(transaction);
        worker.join().unwrap();
        assert_eq!(response.unwrap().unwrap()["session"].as_u64(), session);
        assert!(dispatch(&auth, None, Op::Activity).is_err());
        dispatch(&auth, None, Op::Lock).unwrap();
        assert!(dispatch(&auth, session, Op::Activity).is_err());
    }

    #[test]
    fn layout_recovery_obeys_classroom_lock_and_retains_original() {
        let (sandbox, auth, password) = fixture();
        let path = sandbox.0.join("layout.json");
        let cred = std::fs::read(sandbox.0.join("security.phc")).unwrap();
        std::fs::write(&path, [0; 32]).unwrap();
        let token = crate::layout_recovery::inspect(&sandbox.0, &[0; 32]).token;
        assert!(dispatch(&auth, None, Op::RecoverLayout(token)).is_err());
        let session =
            dispatch(&auth, None, Op::Unlock(password.clone())).unwrap()["session"].as_u64();
        assert!(dispatch(&auth, session, Op::SaveLayout(Layout::default())).is_err());
        dispatch(&auth, None, Op::Lock).unwrap();
        let current = dispatch(&auth, None, Op::Unlock(password)).unwrap()["session"].as_u64();
        assert!(dispatch(&auth, session, Op::RecoverLayout(token)).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), [0; 32]);
        dispatch(&auth, current, Op::RecoverLayout(token)).unwrap();
        assert_eq!(std::fs::read(sandbox.0.join("security.phc")).unwrap(), cred);
        assert!(Layout::load(&path).unwrap().instances.is_empty());
        dispatch(&auth, current, Op::SaveLayout(Layout::default())).unwrap();
    }
    #[test]
    fn upgrade_preserves_layout_bytes_and_never_restores_over_live_edits() {
        let (sandbox, auth, password) = fixture();
        let path = sandbox.0.join("layout.json");
        let snapshot = sandbox.0.join("layout.json.before-0.11.2.bak");
        let raw = if let Some(source) = std::env::var_os("CW_TEST_UPGRADE_LAYOUT") {
            std::fs::read(source).unwrap()
        } else {
            let instances: Vec<_> = [
                "school-calendar",
                "countdown",
                "countdown",
                "schedule",
                "duty",
                "announcement",
                "attendance",
                "shortcuts",
                "shortcuts",
                "flip-clock",
                "weather",
            ]
            .iter()
            .enumerate()
            .map(|(index, widget)| {
                json!({
                    "id": format!("fixture{index}"), "package":"dev.classwidget.teaching",
                    "widget":widget,"monitor":"primary","x":index%5*4,"y":index/5*3,
                    "w":4,"h":2,"settings":{"theme":"dark","color":"blue","instance":index}
                })
            })
            .collect();
            serde_json::to_vec_pretty(&json!({"instances":instances})).unwrap()
        };
        let protected = [
            "layout.json.before-0.10.1.bak",
            "settings.json",
            "campus-device.bin",
        ];
        for name in protected {
            std::fs::write(sandbox.0.join(name), name.as_bytes()).unwrap();
        }
        std::fs::write(&path, &raw).unwrap();
        let layout = Layout::load(&path).unwrap();
        assert!(!layout.instances.is_empty());
        assert!(dispatch(&auth, None, Op::Unlock("wrong".into())).is_err());
        assert!(!snapshot.exists());
        let session =
            dispatch(&auth, None, Op::Unlock(password.clone())).unwrap()["session"].as_u64();
        assert!(std::fs::read(&path).unwrap() == raw);
        assert!(std::fs::read(&snapshot).unwrap() == raw);
        for name in protected {
            assert_eq!(
                std::fs::read(sandbox.0.join(name)).unwrap(),
                name.as_bytes()
            );
        }
        let mut edited = layout.clone();
        edited.instances[0].x += 1;
        dispatch(&auth, session, Op::SaveLayout(edited)).unwrap();
        assert!(std::fs::read(path.with_extension("json.bak")).unwrap() == raw);
        let changed = std::fs::read(&path).unwrap();
        assert!(changed != raw);
        dispatch(&auth, None, Op::Lock).unwrap();
        dispatch(&auth, None, Op::Unlock(password)).unwrap();
        assert!(std::fs::read(&path).unwrap() == changed);
        assert!(std::fs::read(&snapshot).unwrap() == raw);
        let after = Layout::load(&path).unwrap();
        assert_eq!(layout.instances.len(), after.instances.len());
        for (before, now) in layout.instances.iter().zip(&after.instances) {
            assert!(before.settings == now.settings && before.id == now.id);
        }
        println!(
            "Verified {} instances, {} bytes, snapshot and settings",
            layout.instances.len(),
            raw.len()
        );
    }
    struct Sandbox(PathBuf);
    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Sandbox, Arc<Mutex<Authority>>, String) {
        let password = classroom_security::random_nonce();
        let dir = std::env::temp_dir().join(format!(
            "classwidget-security-{}",
            classroom_security::random_nonce().replace('/', "_")
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let a = Authority {
            manager: Some(Manager::new(MonotonicClock::default(), None).unwrap()),
            credential: dir.join("security.phc"),
            data_dir: dir.clone(),
        };
        let a = Arc::new(Mutex::new(a));
        dispatch(
            &a,
            None,
            Op::Initialize {
                password: password.clone(),
                confirmation: password.clone(),
            },
        )
        .unwrap();
        (Sandbox(dir), a, password)
    }
    // Run the real IPC listener in a child test process without attaching
    // another desktop host or sharing the running teacher's profile.
    #[test]
    fn schedule_ipc_in_private_process() {
        const KEY: &str = "CW_TEST_SCHEDULE_PROFILE";
        let Ok(name) = std::env::var(KEY) else {
            let name = format!(
                "cw-schedule-{}",
                classroom_security::random_nonce().replace('/', "_")
            );
            let dir = std::env::temp_dir().join(&name);
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "security::tests::schedule_ipc_in_private_process",
                ])
                .env(KEY, name)
                .env("CLASSWIDGET_DATA_DIR", &dir)
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stdout)
            );
            assert!(String::from_utf8_lossy(&result.stdout).contains("1 passed"));
            return;
        };
        assert!(name.starts_with("cw-schedule-") && !name.contains(['/', '\\', ':']));
        let dir = std::env::temp_dir().join(name);
        assert_eq!(paths::data_dir(), dir);
        std::fs::create_dir(&dir).unwrap();
        let sandbox = Sandbox(dir);
        let path = sandbox.0.join("layout.json");
        let layout: Layout = serde_json::from_value(json!({"instances":[{
            "id":"demo","package":"dev.classwidget.schedule","widget":"schedule",
            "monitor":"primary","x":3,"y":2,"w":6,"h":14,"settings":{"theme":"dark"}
        }]}))
        .unwrap();
        layout.save(&path).unwrap();
        let before = std::fs::read(&path).unwrap();
        start().unwrap();
        let password = classroom_security::random_nonce();
        request(
            Op::Initialize {
                password: password.clone(),
                confirmation: password.clone(),
            },
            None,
        )
        .unwrap();
        let save = || {
            let mut settings = crate::schedule_manager::defaults();
            settings["firstWeekStart"] = json!("2026-08-31");
            let mut data = crate::schedule_manager::sample().unwrap();
            data["exceptions"] = json!([{"date":"2026-12-19","weekday":4,"parity":"even"}]);
            settings["dataJson"] = json!(data.to_string());
            Op::SaveSchedule(Box::new(crate::schedule_manager::Change {
                id: "demo".into(),
                original: json!({}),
                settings,
            }))
        };
        use crate::schedule_manager::{BookEdit, BookOp};
        let edit = |revision, op| {
            Op::ScheduleBook(BookEdit {
                id: "demo".into(),
                revision,
                op,
            })
        };
        assert!(request(edit(0, BookOp::Title("测试班".into())), None).is_err());
        assert!(request(save(), None).is_err());
        let old = request(Op::Unlock(password.clone()), None).unwrap()["session"].as_u64();
        request(Op::Lock, None).unwrap();
        let active = request(Op::Unlock(password), None).unwrap()["session"].as_u64();
        assert!(request(save(), old).is_err());
        assert_eq!(before, std::fs::read(&path).unwrap());
        assert!(
            request(save(), active)
                .unwrap_err()
                .contains("本地记录只读")
        );
        assert!(
            request(edit(0, BookOp::Title("测试班".into())), active)
                .unwrap_err()
                .contains("本地记录只读")
        );
        assert_eq!(before, std::fs::read(&path).unwrap());
    }

    #[test]
    fn shortcut_slots_require_session_and_revision_and_keep_paths_out_of_widgets() {
        use crate::shortcuts::{Action, Change, read, revision};
        let (sandbox, auth, password) = fixture();
        let session = dispatch(&auth, None, Op::Unlock(password)).unwrap()["session"].as_u64();
        let path = sandbox.0.join("layout.json");
        let mut layout: Layout = serde_json::from_value(json!({"instances":[{
            "id":"local","package":"dev.classwidget.teaching","widget":"shortcuts",
            "monitor":"primary","x":2,"y":0,"w":6,"h":4
        }]}))
        .unwrap();
        layout.save(&path).unwrap();
        let folder = sandbox.0.join("本机文件");
        std::fs::create_dir(&folder).unwrap();
        let op = |expected, action| {
            Op::ChangeShortcut(Change {
                instance: "local".into(),
                expected,
                action,
            })
        };
        let add = || {
            op(
                None,
                Action::Add {
                    path: folder.to_string_lossy().into_owned(),
                    folder: true,
                },
            )
        };
        assert!(dispatch(&auth, None, add()).is_err());
        dispatch(&auth, session, add()).unwrap();
        assert!(dispatch(&auth, session, op(None, Action::Remove(0))).is_err());
        let load = || Layout::load(&path).unwrap().instances.remove(0);
        let before = load();
        assert_eq!(read(&before).unwrap()[0].path, folder.to_string_lossy());
        let settings =
            crate::data_core::widget_settings(None, &before, &Default::default(), "2026-12-22");
        assert_eq!(
            Value::Object(settings),
            json!({"_shortcuts":[{"id":"0","label":"本机文件","kind":"folder"}]})
        );
        let mut forged = before.clone();
        forged.id = "another".into();
        assert!(read(&forged).is_err());
        layout.instances[0]
            .settings
            .insert("_shortcuts".into(), json!([{"path":"fake"}]));
        assert!(dispatch(&auth, session, Op::SaveLayout(layout)).is_err());
        dispatch(
            &auth,
            session,
            op(revision(&before), Action::Rename(0, "美术".into())),
        )
        .unwrap();
        assert_eq!(read(&load()).unwrap()[0].label, "美术");
        dispatch(&auth, None, Op::Lock).unwrap();
        assert!(dispatch(&auth, session, op(revision(&load()), Action::Remove(0))).is_err());
        assert_eq!(read(&load()).unwrap()[0].label, "美术");
    }

    #[test]
    fn layout_preserves_old_settings_but_never_accepts_teaching_edits() {
        let (sandbox, a, password) = fixture();
        let session = dispatch(&a, None, Op::Unlock(password)).unwrap()["session"].as_u64();
        let path = sandbox.0.join("layout.json");
        let mut layout: Layout = serde_json::from_value(json!({"instances":[{
            "id":"a","package":"dev.classwidget.teaching","widget":"countdown",
            "monitor":"primary","x":2,"y":0,"w":4,"h":2,
            "settings":{"eventName":"旧事件"}
        }]}))
        .unwrap();
        layout.save(&path).unwrap();
        layout.instances[0].settings.clear();
        layout.instances[0]
            .settings
            .insert("theme".into(), json!("dark"));
        dispatch(&a, session, Op::SaveLayout(layout.clone())).unwrap();
        let saved = Layout::load(&path).unwrap();
        assert_eq!(saved.instances[0].settings["eventName"], "旧事件");
        assert_eq!(saved.instances[0].settings["theme"], "dark");
        for key in [
            "eventName",
            "_teaching",
            "_rollCall",
            "_dutySkip",
            "roster",
            "targetDate",
        ] {
            let mut forged = layout.clone();
            forged.instances[0]
                .settings
                .insert(key.into(), json!("bad"));
            assert!(
                dispatch(&a, session, Op::SaveLayout(forged))
                    .unwrap_err()
                    .contains("只读")
            );
        }
        assert_eq!(Layout::load(&path).unwrap(), saved);
    }

    #[test]
    fn actual_management_operations_default_deny_without_writing_files() {
        let (sandbox, a, password) = fixture();
        let ops = vec![
            Op::SaveLayout(Layout::default()),
            Op::SaveConfig(Config::default()),
            Op::Wallpaper("0".repeat(32), crate::paper::imported::Change::Import),
            Op::Wallpaper("0".repeat(32), crate::paper::imported::Change::Delete),
            Op::Wallpaper(
                "0".repeat(32),
                crate::paper::imported::Change::Edit("新名称".into(), 360, 1080, vec![]),
            ),
            Op::SaveGallery(Prefs::default()),
            Op::SaveTerm {
                expected_revision: 0,
                term: crate::data_core::TermConfig::default(),
            },
            Op::SaveScheduleCore {
                expected_revision: 0,
                op: crate::data_core::ScheduleCoreOp::RenameProfile {
                    profile_id: "default".into(),
                    name: "Test".into(),
                },
            },
            Op::SaveDuty {
                confirmation_sources: None,
                expected_revision: 0,
                duty: crate::data_core::DutyConfig::default(),
            },
            Op::RecordDutySkip {
                expected_revision: 0,
                record: crate::data_core::DutySkipRecord::default(),
            },
            Op::SaveAttendance {
                expected_revision: 0,
                edit: crate::data_core::AttendanceEdit::SetConfig {
                    expected_count: 40,
                    roster: vec![],
                },
            },
            Op::SaveAnnouncement {
                expected_revision: 0,
                announcement: crate::data_core::AnnouncementConfig::default(),
            },
            Op::MigrateTeachingSuite,
            Op::Install("missing.vitrine".into()),
            Op::Uninstall("dev.test.pack".into()),
            Op::Autostart(true),
            Op::Activity,
            Op::DevPath("missing".into()),
            Op::Change {
                old: password,
                new: "another test password".into(),
                confirmation: "another test password".into(),
            },
        ];
        for op in ops {
            assert!(dispatch(&a, None, op).is_err());
        }
        assert_eq!(std::fs::read_dir(&sandbox.0).unwrap().count(), 1);
        assert_eq!(dispatch(&a, None, Op::Status).unwrap()["unlocked"], false);
    }
    #[test]
    fn real_layout_commit_requires_current_session_and_survives_lock() {
        let (sandbox, a, password) = fixture();
        let status = dispatch(&a, None, Op::Unlock(password.clone())).unwrap();
        let old = status["session"].as_u64();
        dispatch(&a, old, Op::SaveLayout(Layout::default())).unwrap();
        let path = sandbox.0.join("layout.json");
        let saved = std::fs::read(&path).unwrap();
        dispatch(&a, None, Op::Lock).unwrap();
        let changed = Layout {
            version: 999,
            ..Layout::default()
        };
        assert!(dispatch(&a, old, Op::SaveLayout(changed.clone())).is_err());
        let next = dispatch(&a, None, Op::Unlock(password)).unwrap()["session"].as_u64();
        assert_ne!(old, next);
        assert!(dispatch(&a, old, Op::SaveLayout(changed)).is_err());
        assert_eq!(std::fs::read(path).unwrap(), saved);
        dispatch(&a, next, Op::SaveGallery(Prefs::default())).unwrap();
        assert!(sandbox.0.join("gallery.json").is_file());
    }
    #[test]
    fn extraction_does_not_grant_permission_to_commit_after_lock() {
        let (sandbox, a, password) = fixture();
        let source = sandbox.0.join("source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("main.js"), "// test").unwrap();
        std::fs::write(source.join("vitrine.json"),r#"{"id":"dev.test.lock","name":"Lock test","version":"1.0.0","widgets":[{"id":"test","name":"Test","entry":"main.js","size":{"default":[2,2],"min":[2,2],"max":[2,2]}}]}"#).unwrap();
        let archive = sandbox.0.join("test.vitrine");
        package::pack(&source, &archive).unwrap();
        let session = dispatch(&a, None, Op::Unlock(password.clone())).unwrap()["session"].as_u64();
        let packages = sandbox.0.join("packages");
        let prepared = package::prepare_install(&archive, &packages).unwrap();
        dispatch(&a, None, Op::Lock).unwrap();
        dispatch(&a, None, Op::Unlock(password)).unwrap();
        assert!(commit_install(&a, session, prepared, true).is_err());
        assert!(!packages.join("dev.test.lock").exists());
    }
    #[test]
    fn corrupt_authority_is_read_only_and_cannot_be_reinitialized() {
        let (sandbox, _, password) = fixture();
        let a = Arc::new(Mutex::new(Authority {
            manager: None,
            credential: sandbox.0.join("security.phc"),
            data_dir: sandbox.0.clone(),
        }));
        assert_eq!(dispatch(&a, None, Op::Status).unwrap()["damaged"], true);
        assert!(
            dispatch(
                &a,
                None,
                Op::Initialize {
                    password: password.clone(),
                    confirmation: password
                }
            )
            .is_err()
        );
    }

    #[test]
    fn datacore_ipc_in_private_process() {
        use crate::data_core::*;
        const KEY: &str = "CW_TEST_DATACORE_PROFILE";
        let Ok(name) = std::env::var(KEY) else {
            let name = format!(
                "cw-datacore-{}",
                classroom_security::random_nonce().replace('/', "_")
            );
            let dir = std::env::temp_dir().join(&name);
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "security::tests::datacore_ipc_in_private_process",
                ])
                .env(KEY, name)
                .env("CLASSWIDGET_DATA_DIR", &dir)
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stdout)
            );
            assert!(String::from_utf8_lossy(&result.stdout).contains("1 passed"));
            return;
        };
        assert!(name.starts_with("cw-datacore-") && !name.contains(['/', '\\', ':']));
        let dir = std::env::temp_dir().join(name);
        assert_eq!(paths::data_dir(), dir);
        std::fs::create_dir(&dir).unwrap();
        let sandbox = Sandbox(dir);
        let layout_path = sandbox.0.join("layout.json");
        let layout: Layout = serde_json::from_value(json!({"instances":[{
            "id":"s1","package":LEGACY_SCHEDULE_PACKAGE,"widget":"schedule",
            "monitor":"primary","x":8,"y":0,"w":6,"h":14,
            "settings":{"theme":"dark","firstWeekStart":"2026-08-31","lastWeek":21}
        }]}))
        .unwrap();
        layout.save(&layout_path).unwrap();

        start().unwrap();
        let password = classroom_security::random_nonce();
        request(
            Op::Initialize {
                password: password.clone(),
                confirmation: password.clone(),
            },
            None,
        )
        .unwrap();

        // Locked: all Data Core writes and migration are denied without creating teaching-data.json.
        assert!(request(Op::MigrateTeachingSuite, None).is_err());
        assert!(
            request(
                Op::SaveTerm {
                    expected_revision: 0,
                    term: TermConfig {
                        first_week_start: "2026-08-31".into(),
                        ..Default::default()
                    },
                },
                None,
            )
            .is_err()
        );
        assert!(!sandbox.0.join("teaching-data.json").exists());

        // Unlock, lock (revoking old session), re-unlock.
        let old = request(Op::Unlock(password.clone()), None).unwrap()["session"].as_u64();
        request(Op::Lock, None).unwrap();
        let active = request(Op::Unlock(password), None).unwrap()["session"].as_u64();
        assert!(request(Op::MigrateTeachingSuite, old).is_err());
        assert!(!sandbox.0.join("teaching-data.json").exists());

        // Migrate with active session.
        request(Op::MigrateTeachingSuite, active).unwrap();
        assert!(sandbox.0.join("teaching-data.json").is_file());
        let migrated_layout = Layout::load(&layout_path).unwrap();
        assert!(
            !migrated_layout.instances[0]
                .settings
                .contains_key("firstWeekStart")
        );
        assert_eq!(migrated_layout.instances[0].settings["theme"], "dark");

        // An upgraded host retains private history and blocks old clients even after unlock.
        let core = sandbox.0.join("teaching-data.json");
        let mut saved = TeachingData::load_from_dir(&sandbox.0).unwrap();
        saved.attendance.roster = parse_roster("01 虚构甲\n02 虚构乙").unwrap();
        std::fs::write(&core, serde_json::to_vec(&saved).unwrap()).unwrap();
        let before = std::fs::read(&core).unwrap();
        for edit in [
            Op::SaveTerm {
                expected_revision: 0,
                term: crate::data_core::TermConfig::default(),
            },
            Op::SaveScheduleCore {
                expected_revision: 0,
                op: crate::data_core::ScheduleCoreOp::RenameProfile {
                    profile_id: "default".into(),
                    name: "Test".into(),
                },
            },
            Op::SaveDuty {
                confirmation_sources: None,
                expected_revision: 0,
                duty: crate::data_core::DutyConfig::default(),
            },
            Op::RecordDutySkip {
                expected_revision: 0,
                record: crate::data_core::DutySkipRecord::default(),
            },
            Op::SaveAttendance {
                expected_revision: 0,
                edit: crate::data_core::AttendanceEdit::SetConfig {
                    expected_count: 40,
                    roster: vec![],
                },
            },
            Op::SaveAnnouncement {
                expected_revision: 0,
                announcement: crate::data_core::AnnouncementConfig::default(),
            },
            Op::SaveDutyPlan {
                expected_plan: 0,
                duty: Default::default(),
                changes: vec![],
                clear_from: None,
                removed_overrides: Default::default(),
            },
            Op::DutyDay {
                guard: DutyGuard::current(&saved, &crate::schedule_manager::today()),
                edit: DutyDayEdit::Skip {
                    student_id: "01".into(),
                },
                confirmation: Some("legacy".into()),
            },
        ] {
            assert!(request(edit, active).unwrap_err().contains("本地记录只读"));
        }
        assert_eq!(before, std::fs::read(&core).unwrap());
        // Exercise the actual embedded archive under the same authority as registration.
        let suite = paths::packages_dir().join(TEACHING_PACKAGE);
        let ensure = crate::runtime::ensure_official_suite;
        assert!(ensure(old.unwrap()).is_err());
        assert!(!suite.exists());
        assert!(ensure(active.unwrap()).unwrap());
        let manifest = suite.join("vitrine.json");
        let mut old_manifest: Value =
            serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
        old_manifest["version"] = json!("0.5.1");
        std::fs::write(&manifest, serde_json::to_vec(&old_manifest).unwrap()).unwrap();
        let old_pkg = package::open_dir(&suite).unwrap();
        let js = old_pkg.resolve(&old_pkg.widget("attendance").unwrap().entry);
        std::fs::write(&js, "// legacy card without keypad").unwrap();
        assert!(ensure(active.unwrap()).unwrap());
        let updated = package::open_dir(&suite).unwrap();
        assert_eq!(updated.manifest.version, crate::brand::TEACHING_VERSION);
        assert!(updated.widget("attendance").unwrap().interactive);
        assert!(std::fs::read_to_string(&js).unwrap().contains("_rollCall"));
        assert!(!ensure(active.unwrap()).unwrap());
        // Phase 10–13 classroom packs had an interactive single-period
        // roll call at 0.6.0. They too must upgrade after unlock.
        old_manifest["version"] = json!("0.6.0");
        std::fs::write(&manifest, serde_json::to_vec(&old_manifest).unwrap()).unwrap();
        std::fs::write(&js, "// legacy _rollCall").unwrap();
        assert!(ensure(active.unwrap()).unwrap());
        assert!(std::fs::read_to_string(&js).unwrap().contains("allDay"));
        old_manifest["version"] = json!("0.6.1");
        std::fs::write(&manifest, serde_json::to_vec(&old_manifest).unwrap()).unwrap();
        std::fs::write(&js, "// legacy attendance").unwrap();
        assert!(ensure(active.unwrap()).unwrap());
        assert!(
            std::fs::read_to_string(&js)
                .unwrap()
                .contains("previewName")
        );
        request(Op::Lock, None).unwrap();
        assert_eq!(before, std::fs::read(&core).unwrap());
    }
}
