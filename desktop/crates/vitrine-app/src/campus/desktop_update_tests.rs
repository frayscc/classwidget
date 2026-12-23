use super::*;
use std::net::TcpListener;

#[test]
fn only_strictly_newer_installers_are_offered() {
    let mut data = json!({"size":4,"sha256":"a".repeat(64),"version":crate::brand::VERSION});
    assert!(
        validate(&serde_json::to_vec(&data).unwrap())
            .unwrap()
            .is_none()
    );
    data["version"] = json!("0.9.12");
    assert!(
        validate(&serde_json::to_vec(&data).unwrap())
            .unwrap()
            .is_none()
    );
    for v in ["1.0.0/../bad", "1.2", "10.2.3-beta", "10.2.03", "1.0.1.1"] {
        data["version"] = json!(v);
        assert!(validate(&serde_json::to_vec(&data).unwrap()).is_err());
    }
    data["version"] = json!("999.0.0");
    assert!(
        validate(&serde_json::to_vec(&data).unwrap())
            .unwrap()
            .is_some()
    );
    data["url"] = json!("https://invalid.test");
    assert!(validate(&serde_json::to_vec(&data).unwrap()).is_err());
}

#[test]
fn download_requires_exact_content_and_digest() {
    let item = Release {
        version: "1.0.0".into(),
        size: 4,
        sha256: format!("{:x}", Sha256::digest(b"MZ01")),
    };
    let mut out = Vec::new();
    copy_verified(&b"MZ01"[..], &mut out, &item, |_| {}).unwrap();
    assert_eq!(out, b"MZ01");
    for bad in [&b"MZ0"[..], b"MZ12", b"MZ012"] {
        assert!(copy_verified(bad, Vec::new(), &item, |_| {}).is_err());
    }
}

#[test]
fn anonymous_metadata_request_and_no_redirects() {
    for status in [200, 302, 404] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let worker = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(4)))
                .unwrap();
            let mut request = Vec::new();
            for byte in std::io::BufReader::new(&mut socket).take(8192).bytes() {
                request.push(byte.unwrap());
                if request.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
            let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
            assert!(request.starts_with(&format!("get {PREFIX}latest ")));
            assert!(!request.contains("authorization:") && !request.contains("cookie:"));
            let body = json!({"version":"999.0.0","sha256":"c".repeat(64),"size":1024}).to_string();
            let redirect = if status == 302 {
                "Location: http://127.0.0.1:1/\r\n"
            } else {
                ""
            };
            write!(socket,"HTTP/1.1 {status} Test\r\n{redirect}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        });
        let result = check(&format!("http://{addr}"));
        worker.join().unwrap();
        if status == 200 {
            assert_eq!(result.unwrap().unwrap().version, "999.0.0")
        } else {
            assert!(result.is_err())
        }
    }
}

#[test]
fn update_ipc_roundtrips_without_url_or_filename() {
    let request = super::super::Command::DesktopUpdate(UpdateAction::Download {
        hash: "a".repeat(64),
    });
    let data = serde_json::to_string(&request).unwrap();
    assert!(matches!(
        serde_json::from_str::<super::super::Command>(&data),
        Ok(super::super::Command::DesktopUpdate(
            UpdateAction::Download { .. }
        ))
    ));
}

#[test]
fn download_ipc_in_private_process() {
    use crate::campus::{CAMPUS, Command};
    use crate::security::{self, Op, request};
    use std::{
        sync::{Arc, mpsc},
        time::Instant,
    };
    const KEY: &str = "CW_TEST_UPDATE_PROFILE";
    let Ok(name) = std::env::var(KEY) else {
        let name = format!("cw-update-{}", crate::campus::operation_id());
        let dir = std::env::temp_dir().join(&name);
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "campus::desktop_update::tests::download_ipc_in_private_process",
            ])
            .env(KEY, name)
            .env("CLASSWIDGET_DATA_DIR", &dir)
            .env("CLASSWIDGET_PHASE10_MOCK", "1")
            .output()
            .unwrap();
        assert!(
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "{} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };
    assert!(name.starts_with("cw-update-") && !name.contains(['/', '\\', ':']));
    let dir = std::env::temp_dir().join(name);
    assert_eq!(vitrine_widgets::paths::data_dir(), dir);
    fs::create_dir(&dir).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let c = Arc::new(Campus::new(dir.clone()));
    c.state().stored.server = format!("http://{}", listener.local_addr().unwrap());
    assert!(CAMPUS.set(c).is_ok());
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
    let epoch = request(Op::Unlock(password), None).unwrap()["session"].as_u64();
    assert!(epoch.is_some());
    let call = |action| request(Op::Campus(Command::DesktopUpdate(action)), epoch);
    let wait = |ready: &dyn Fn() -> bool| {
        let deadline = Instant::now() + Duration::from_secs(8);
        while !ready() {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(20));
        }
    };
    let (tx, rx) = mpsc::channel();
    let data = b"MZ-demo-not-executable";
    let digest = format!("{:x}", Sha256::digest(data));
    let expected = digest.clone();
    let worker = thread::spawn(move || {
        for attempt in 0..3 {
            for metadata in [true, false] {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = Vec::new();
                for byte in std::io::BufReader::new(&mut stream).take(8192).bytes() {
                    request.push(byte.unwrap());
                    if request.ends_with(b"\r\n\r\n") {
                        break;
                    }
                }
                let path = if metadata {
                    "latest".into()
                } else {
                    format!("{expected}.exe")
                };
                let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
                assert!(request.starts_with(&format!("get {PREFIX}{path} ")));
                assert!(!request.contains("authorization:") && !request.contains("cookie:"));
                let mut body = if metadata {
                    json!({"version":"999.0.0","sha256":expected,"size":data.len()})
                        .to_string()
                        .into_bytes()
                } else {
                    data.to_vec()
                };
                if !metadata && attempt == 1 {
                    body[3] ^= 1;
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                if !metadata && attempt == 2 {
                    stream.write_all(&body[..4]).unwrap();
                    rx.recv_timeout(Duration::from_secs(10)).unwrap();
                    body.drain(..4);
                }
                stream.write_all(&body).unwrap();
            }
        }
    });
    let updates = dir.join("Updates");
    let file = updates.join("ClassWidget-999.0.0-Setup.exe");
    for attempt in 0..3 {
        call(UpdateAction::Check).unwrap();
        wait(&|| call(UpdateAction::Status).unwrap()["busy"] == false);
        assert_eq!(call(UpdateAction::Status).unwrap()["hash"], digest);
        assert!(
            call(UpdateAction::Install {
                hash: digest.clone(),
            })
            .is_err()
        );
        assert!(
            call(UpdateAction::Download {
                hash: "wrong".into()
            })
            .is_err()
        );
        call(UpdateAction::Download {
            hash: digest.clone(),
        })
        .unwrap();
        if attempt == 2 {
            wait(&|| updates.read_dir().unwrap().next().is_some());
            request(Op::Lock, None).unwrap();
            tx.send(()).unwrap();
            assert!(call(UpdateAction::Status).is_err());
        }
        wait(&|| !job().as_ref().unwrap().busy);
        if attempt == 0 {
            assert_eq!(fs::read(&file).unwrap(), data);
            assert_eq!(call(UpdateAction::Status).unwrap()["ready"], true);
            assert_eq!(call(UpdateAction::Status).unwrap()["hash"], digest);
            for hash in ["wrong".to_owned(), digest.clone()] {
                // Even with the right hash, HTTP mock content can never execute.
                assert!(call(UpdateAction::Install { hash }).is_err());
            }
            assert!(!installing());
            fs::remove_file(&file).unwrap();
        }
        assert!(updates.read_dir().unwrap().next().is_none());
    }
    worker.join().unwrap();
    fs::remove_dir_all(dir).unwrap();
}
