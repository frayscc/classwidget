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
    SaveSchedule(Box<crate::schedule_manager::Change>),
    ScheduleBook(crate::schedule_manager::BookEdit),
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
pub fn start() -> Result<(), String> {
    let dir = paths::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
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
    let _transaction = transaction();
    let mut a = authority.lock().map_err(|_| "权限服务不可用")?;
    if matches!(op, Op::Status) {
        return Ok(status(&mut a));
    }
    let path = a.credential.clone();
    let data_dir = a.data_dir.clone();
    let m = a
        .manager
        .as_mut()
        .ok_or_else(|| error(Error::InvalidHash))?;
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
            m.unlock(&Zeroizing::new(password)).map_err(error)?;
        }
        Op::Lock => m.lock(),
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
                Op::Activity => {}
                Op::ScheduleBook(edit) => {
                    let (file, bytes) = edit.prepare(&data_dir)?;
                    m.authorize(session).map_err(error)?;
                    vitrine_widgets::atomic_write(&file, &bytes).map_err(|e| e.to_string())?;
                }
                Op::SaveSchedule(change) => {
                    let layout = change.prepare(&data_dir)?;
                    m.authorize(session).map_err(error)?;
                    layout
                        .save(&data_dir.join("layout.json"))
                        .map_err(|e| e.to_string())?;
                }
                Op::SaveLayout(layout) => layout
                    .save(&data_dir.join("layout.json"))
                    .map_err(|e| e.to_string())?,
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
    let endpoint = endpoint()?;
    let addr = SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, endpoint.port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(1))
        .map_err(|_| "请先启动 ClassWidget Desktop")?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    send(
        &mut stream,
        &Request {
            nonce: endpoint.nonce.clone(),
            session,
            op,
        },
    )?;
    let response: Value =
        serde_json::from_slice(&receive(&mut stream)?).map_err(|_| "权限响应无效")?;
    if let Some(e) = response.get("error").and_then(Value::as_str) {
        return Err(e.into());
    }
    Ok(response["ok"].clone())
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
pub fn activity() -> bool {
    let Some(a) = AUTHORITY.get() else {
        return false;
    };
    let Ok(mut a) = a.lock() else {
        return false;
    };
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
pub fn needs_setup() -> bool {
    AUTHORITY
        .get()
        .and_then(|a| a.lock().ok())
        .and_then(|a| a.manager.as_ref().map(|m| !m.configured()))
        .unwrap_or(false)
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
pub fn show_dialog(change: bool) {
    if let Ok(exe) = std::env::current_exe() {
        let mut cmd = std::process::Command::new(exe);
        cmd.arg("--security");
        if change {
            cmd.arg("--change-password");
        }
        let _ = cmd.spawn();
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
        use crate::schedule_manager::{Book, BookEdit, BookOp, snapshot};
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
        request(save(), active).unwrap();
        assert!(request(save(), active).is_err());
        let saved = Layout::load(&path).unwrap();
        let data = std::fs::read(&path).unwrap();
        let original = snapshot(&saved.instances[0]);
        assert!(request(edit(0, BookOp::Title("旧会话".into())), old).is_err());
        request(edit(0, BookOp::Title("高一三班".into())), active).unwrap();
        request(
            edit(1, BookOp::Capture("秋季".into(), original.clone())),
            active,
        )
        .unwrap();
        let book = Book::load(&sandbox.0, "demo").unwrap();
        assert_eq!(book.title, "高一三班");
        assert_eq!(book.copies[0].settings["dataJson"], original["dataJson"]);
        assert!(request(edit(2, BookOp::Capture("秋季".into(), original)), active).is_err());
        assert!(request(edit(1, BookOp::Delete(0)), active).is_err());
        request(edit(2, BookOp::Rename(0, "期末".into())), active).unwrap();
        assert_eq!(
            Book::load(&sandbox.0, "demo").unwrap().copies[0].name,
            "期末"
        );
        request(edit(3, BookOp::Delete(0)), active).unwrap();
        assert!(Book::load(&sandbox.0, "demo").unwrap().copies.is_empty());
        assert_eq!(data, std::fs::read(&path).unwrap());
        assert_eq!(saved.instances[0].settings["theme"], "dark");
        assert_eq!(
            crate::schedule_manager::calendar_week(&sandbox.0, &saved, "2026-12-14"),
            Some((16, 21))
        );
    }

    #[test]
    fn actual_management_operations_default_deny_without_writing_files() {
        let (sandbox, a, password) = fixture();
        let ops = vec![
            Op::SaveLayout(Layout::default()),
            Op::SaveConfig(Config::default()),
            Op::SaveGallery(Prefs::default()),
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
}
