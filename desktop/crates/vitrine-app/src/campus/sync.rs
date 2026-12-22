use super::{Campus, protocol::*};
use serde_json::Value;
use std::{
    io::ErrorKind,
    net::{TcpStream, ToSocketAddrs},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use tungstenite::{
    Error, Message, WebSocket, client::IntoClientRequest, protocol::WebSocketConfig,
    stream::MaybeTlsStream,
};
use url::Url;

const TICK: Duration = Duration::from_millis(250);
const POLL: Duration = Duration::from_secs(60);

pub fn start(campus: Arc<Campus>) {
    let realtime = campus.clone();
    thread::spawn(move || websocket_loop(&realtime));
    thread::spawn(move || sync_loop(&campus));
}

fn socket(api: &Api) -> Result<WebSocket<MaybeTlsStream<TcpStream>>, Error> {
    let target = Url::parse(&format!("{}/api/v1/events", api.origin)).expect("canonical origin");
    let host = target
        .host_str()
        .expect("origin host")
        .trim_matches(['[', ']']);
    let port = target.port_or_known_default().expect("HTTP port");
    let stream = (host, port)
        .to_socket_addrs()?
        .take(8)
        .find_map(|addr| TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok())
        .ok_or(Error::Io(ErrorKind::NotConnected.into()))?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let scheme = if target.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    let url = format!(
        "{scheme}://{}",
        api.origin.split_once("://").expect("scheme").1
    );
    let mut req = format!("{url}/api/v1/events").into_client_request()?;
    req.headers_mut()
        .insert("Sec-WebSocket-Protocol", "classwidget.v1".parse().unwrap());
    req.headers_mut().insert(
        "Authorization",
        format!("Bearer {}", api.binding.as_ref().unwrap().device_token)
            .parse()
            .map_err(|_| Error::Io(ErrorKind::InvalidData.into()))?,
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(8192))
        .max_frame_size(Some(8192));
    let (mut ws, response) = tungstenite::client_tls_with_config(req, stream, Some(config), None)
        .map_err(|e| match e {
        tungstenite::HandshakeError::Failure(e) => e,
        tungstenite::HandshakeError::Interrupted(_) => Error::Io(ErrorKind::TimedOut.into()),
    })?;
    if response
        .headers()
        .get("Sec-WebSocket-Protocol")
        .is_none_or(|h| h != "classwidget.v1")
    {
        return Err(Error::Io(ErrorKind::InvalidData.into()));
    }
    match ws.get_mut() {
        MaybeTlsStream::Plain(s) => s.set_read_timeout(Some(TICK))?,
        MaybeTlsStream::NativeTls(s) => s.get_mut().set_read_timeout(Some(TICK))?,
        _ => return Err(Error::Io(ErrorKind::Unsupported.into())),
    };
    ws.send(Message::Text(r#"{"type":"subscribe"}"#.into()))?;
    Ok(ws)
}

fn websocket_loop(campus: &Campus) {
    let mut delay = 1;
    loop {
        let Some(api) = campus.api() else {
            delay = 1;
            thread::sleep(TICK);
            continue;
        };
        let scope = &api.binding.as_ref().unwrap().scope;
        match socket(&api) {
            Ok(mut ws) => {
                let mut hint = None;
                let mut subscribed = false;
                let deadline = Instant::now() + Duration::from_secs(7);
                let mut ping = Instant::now();
                let mut last_seen = Instant::now();
                while campus.current(scope)
                    && (subscribed || Instant::now() < deadline)
                    && last_seen.elapsed() < POLL
                {
                    if ping.elapsed() >= Duration::from_secs(20) {
                        if ws.send(Message::Ping(Default::default())).is_err() {
                            break;
                        }
                        ping = Instant::now();
                    }
                    match ws.read() {
                        Ok(Message::Text(text)) => {
                            let Ok(v) = serde_json::from_str::<Value>(&text) else {
                                continue;
                            };
                            if !scope.matches_event(&v) {
                                continue;
                            }
                            last_seen = Instant::now();
                            match v["type"].as_str() {
                                Some("subscribed") => {
                                    delay = 1;
                                    subscribed = true;
                                    campus.reconnected(scope);
                                }
                                Some("display.changed") if subscribed => {
                                    if let Some(rev) =
                                        v["displayRevision"].as_u64().filter(|r| *r <= MAX_REV)
                                        && hint.is_none_or(|seen| rev > seen)
                                    {
                                        hint = Some(rev);
                                        campus.wake_display(scope, rev);
                                    }
                                }
                                Some("binding.revoked") => {
                                    campus.revoked(scope);
                                    break;
                                }
                                _ => {}
                            }
                        }
                        Ok(Message::Close(frame)) => {
                            if frame.is_some_and(|f| matches!(u16::from(f.code), 4401 | 4403)) {
                                campus.revoked(scope);
                            }
                            break;
                        }
                        Ok(_) => {
                            last_seen = Instant::now();
                        }
                        Err(Error::Io(e))
                            if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                        Err(_) => break,
                    }
                }
                let _ = ws.close(None);
            }
            Err(Error::Http(response)) if response.status().as_u16() == 401 => {
                campus.revoked(scope);
            }
            Err(_) => {}
        }
        campus.ws_lost(scope);
        for _ in 0..delay * 4 {
            if !campus.current(scope) {
                break;
            }
            thread::sleep(TICK);
        }
        delay = (delay * 2).min(30);
    }
}

fn sync_loop(campus: &Campus) {
    let mut latest = None;
    let mut poll = Instant::now();
    let mut preview_retry = Instant::now();
    let mut receipts = Instant::now();
    let mut last_epoch = None;
    loop {
        thread::sleep(TICK);
        let Some(api) = campus.api() else {
            latest = None;
            continue;
        };
        let b = api.binding.as_ref().unwrap();
        let date = b.today();
        let now = Instant::now();
        let first = latest.as_ref() != Some(&(b.scope.clone(), date));
        if first {
            latest = Some((b.scope.clone(), date));
            preview_retry = now;
            receipts = now;
        }
        let notify = campus.take_refresh(&b.scope);
        if first || notify || now >= poll {
            let result = api.call(
                "GET",
                "/device/display?timetable=1&calendar=1&countdowns=1&announcements=1&attendance=1&speech=1&dutyLeaders=1",
                None,
            );
            poll = now + Duration::from_secs(if result.is_ok() { 60 } else { 5 });
            campus.fetched(b, result);
        }
        if !campus.current(&b.scope) {
            continue;
        }
        if now >= receipts {
            receipts = now + Duration::from_secs(2);
            campus.flush_receipt(&api);
            campus.reconcile_operation(&api);
        }
        let epoch = crate::security::epoch();
        if last_epoch != epoch || first || notify || now >= preview_retry {
            last_epoch = epoch;
            preview_retry = now + Duration::from_secs(5);
            campus.sync_preview(&api, epoch);
        }
    }
}
