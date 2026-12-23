//! Exercise real socket threads, IPC and protected cache. A child owns all
//! process-wide singletons. It has no desktop host, tray or real school URL.
use super::*;
use crate::security::{self, Op, request};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::Ordering::SeqCst,
    thread,
};

#[derive(Default)]
struct Loopback {
    push_down: std::sync::atomic::AtomicBool,
    stall_display: std::sync::atomic::AtomicBool,
    stalls: AtomicUsize,
}

impl Loopback {
    fn serve(self: Arc<Self>, mut stream: TcpStream) {
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut peek = [0; 128];
        let n = stream.peek(&mut peek).unwrap_or(0);
        if peek[..n].starts_with(b"GET /api/v1/events") {
            if self.push_down.load(SeqCst) {
                return;
            }
            use tungstenite::handshake::server::{Request, Response};
            #[allow(clippy::result_large_err)]
            let mut ws = tungstenite::accept_hdr(stream, |_: &Request, mut response: Response| {
                response
                    .headers_mut()
                    .insert("Sec-WebSocket-Protocol", "classwidget.v1".parse().unwrap());
                Ok(response)
            })
            .unwrap();
            assert!(ws.read().unwrap().is_text());
            ws.send(tungstenite::Message::Text(
                json!({"type":"subscribed","bindingId":"binding-demo","generation":1})
                    .to_string()
                    .into(),
            ))
            .unwrap();
            while !self.push_down.load(SeqCst) {
                thread::sleep(Duration::from_millis(10));
            }
            // A hard connection loss, not a graceful close.
            return;
        }
        let mut header = vec![];
        while !header.ends_with(b"\r\n\r\n") && header.len() < 16_384 {
            let mut byte = [0];
            if stream.read_exact(&mut byte).is_err() {
                return;
            }
            header.push(byte[0]);
        }
        let response = if header.starts_with(b"GET /api/v1/device/display") {
            if self.stall_display.load(SeqCst) {
                self.stalls.fetch_add(1, SeqCst);
                thread::sleep(Duration::from_secs(11));
                return;
            }
            let b = binding();
            snapshot(&b, b.today(), 8)
        } else if header.starts_with(b"POST /api/v1/device/applied") {
            let len = String::from_utf8_lossy(&header)
                .lines()
                .find_map(|line| {
                    let (name, n) = line.split_once(':')?;
                    if !name.eq_ignore_ascii_case("content-length") {
                        return None;
                    }
                    n.trim().parse::<usize>().ok()
                })
                .unwrap();
            assert!(len <= 8192);
            let mut data = vec![0; len];
            stream.read_exact(&mut data).unwrap();
            let value: Value = serde_json::from_slice(&data).unwrap();
            json!({"operationId":value["operationId"]})
        } else {
            json!({})
        }
        .to_string();
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            response.len(),
            response
        );
    }

    fn start(self: &Arc<Self>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let f = self.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let f = f.clone();
                thread::spawn(move || f.serve(stream));
            }
        });
        format!("http://{addr}")
    }
}

fn check_local(c: &Campus, password: &str) {
    let t = Instant::now();
    assert!(c.presentation().replace);
    let frame = t.elapsed();
    assert_eq!(request(Op::Status, None).unwrap()["unlocked"], false);
    let status = t.elapsed() - frame;
    let unlocked = request(Op::Unlock(password.to_owned()), None).unwrap();
    assert_eq!(unlocked["unlocked"], true);
    let epoch = unlocked["session"].as_u64();
    let unlock = t.elapsed() - frame - status;
    {
        // Simulate a host operation waiting on the panel. Its synchronous
        // heartbeat and local snapshot must not queue behind our transaction.
        let _held = security::transaction();
        assert_eq!(request(Op::Activity, epoch).unwrap()["unlocked"], true);
        let snapshot = request(Op::Campus(Command::Status), epoch).unwrap();
        assert_eq!(snapshot["bound"], true);
    }
    request(Op::Lock, None).unwrap();
    assert!(request(Op::Campus(Command::Status), epoch).is_err());
    println!("presentation {frame:?}, IPC status {status:?}, IPC unlock {unlock:?}");
    assert!(t.elapsed() < Duration::from_secs(3));
}

#[test]
fn reconnect_while_locked() {
    const KEY: &str = "CW_TEST_NETWORK_PROFILE";
    let Ok(name) = std::env::var(KEY) else {
        let name = format!("cw-network-{}", operation_id());
        let dir = std::env::temp_dir().join(&name);
        std::fs::create_dir(&dir).unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "campus::tests::network::reconnect_while_locked",
                "--nocapture",
            ])
            .env(KEY, name)
            .env("CLASSWIDGET_DATA_DIR", &dir)
            .env("CLASSWIDGET_PHASE10_MOCK", "1")
            .output()
            .unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        let out = String::from_utf8_lossy(&output.stdout);
        print!("{out}");
        assert!(
            output.status.success() && out.contains("1 passed"),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };
    assert!(name.starts_with("cw-network-") && !name.contains(['/', '\\', ':']));
    let dir = std::env::temp_dir().join(name);
    assert_eq!(dir, vitrine_widgets::paths::data_dir());
    assert!(dir.read_dir().unwrap().next().is_none());
    security::start().unwrap();
    let password = classroom_security::random_nonce();
    request(
        Op::Initialize {
            password: password.clone(),
            confirmation: password.clone(),
        },
        None,
    )
    .unwrap();
    request(Op::Lock, None).unwrap();
    let mock = Arc::new(Loopback::default());
    let c = Arc::new(Campus::new(dir));
    {
        let mut s = c.state();
        s.stored.server = origin(&mock.start()).unwrap();
        s.stored.binding = Some(binding());
    }
    assert!(CAMPUS.set(c.clone()).is_ok());
    c.start_writer();
    sync::start(c.clone());
    let start = Instant::now();
    let wait = |name: &str, test: &dyn Fn() -> bool| {
        let limit = Instant::now() + Duration::from_secs(40);
        while !test() {
            assert!(Instant::now() < limit, "timeout {name}");
            thread::sleep(Duration::from_millis(20));
        }
        println!("{name} at {:?}", start.elapsed());
    };
    wait("first sync", &|| {
        let s = c.state();
        s.online && s.realtime && s.candidate.is_some()
    });
    c.render_result(&c.presentation().candidate.unwrap(), true);
    wait("cache and application receipt", &|| {
        c.state().receipt_ack == Some(8)
    });
    // Hold both native transaction and local authority over two display
    // refreshes. A blocking roster permission check would strand the second.
    let epoch = request(Op::Unlock(password.clone()), None).unwrap()["session"]
        .as_u64()
        .unwrap();
    security::campus_authorize(epoch, || {
        assert!(security::try_campus_preview(epoch, || Ok(())).is_err());
        for _ in 0..2 {
            let before = {
                let mut s = c.state();
                s.refresh = true;
                s.validated
            };
            let limit = Instant::now() + Duration::from_secs(3);
            while c.state().validated == before {
                if Instant::now() > limit {
                    return Err("display refresh stalled behind local authority".into());
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
        Ok(())
    })
    .unwrap();
    request(Op::Lock, None).unwrap();
    let rounds = std::env::var("CW_NETWORK_TEST_ROUNDS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(1)
        .clamp(1, 20);
    for _ in 0..rounds {
        for stall in [false, true] {
            let stalls = mock.stalls.load(SeqCst);
            let previous = c.state().validated;
            mock.stall_display.store(stall, SeqCst);
            mock.push_down.store(true, SeqCst);
            wait("push down", &|| !c.state().realtime);
            if stall {
                wait("HTTP stalled", &|| mock.stalls.load(SeqCst) > stalls);
                let pending = Instant::now();
                check_local(&c, &password);
                wait("HTTP timeout", &|| !c.state().online);
                assert!(pending.elapsed() >= Duration::from_secs(5));
                assert_eq!(c.presentation().badge.as_deref(), Some("离线缓存"));
                check_local(&c, &password);
                mock.stall_display.store(false, SeqCst);
            } else {
                assert!(c.state().online);
            }
            wait("HTTP without push", &|| {
                let s = c.state();
                s.online && !s.realtime && s.validated > previous
            });
            assert_ne!(c.presentation().badge.as_deref(), Some("离线缓存"));
            check_local(&c, &password);
            let after = c.state().validated;
            mock.push_down.store(false, SeqCst);
            wait("resubscribed", &|| {
                let s = c.state();
                s.realtime && s.online
            });
            wait("fresh snapshot", &|| c.state().validated > after);
        }
    }
}
