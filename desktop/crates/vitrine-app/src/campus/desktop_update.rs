//! Anonymous metadata and installer download. No command can supply a URL,
//! filename or command line. Only a separate authorized action can install.
mod install;
use super::{Campus, Scope, origin, service};
use crate::security::campus_authorize;
pub(crate) use install::installing;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    sync::Mutex,
    thread,
    time::Duration,
};

const PREFIX: &str = "/api/v1/desktop-updates/windows-x64/";
const UNAVAILABLE: &str = "暂时无法连接校内更新服务，请稍后重试";
const BAD: &str = "更新信息无效，请联系管理员";
const SAVE: &str = "保存失败，请检查磁盘空间和目录权限";

#[derive(Serialize, Deserialize)]
#[serde(tag = "request")]
pub enum UpdateAction {
    Status,
    Check,
    Download { hash: String },
    Install { hash: String },
}

#[derive(Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
struct Release {
    version: String,
    size: u64,
    sha256: String,
}

fn version(text: &str) -> Option<[u32; 3]> {
    let mut parts = text.split('.');
    let mut result = [0; 3];
    for part in &mut result {
        let raw = parts.next()?;
        if raw.len() > 5
            || raw.len() > 1 && raw.starts_with('0')
            || !raw.bytes().all(|c| c.is_ascii_digit())
        {
            return None;
        }
        *part = raw.parse().ok()?;
    }
    parts.next().is_none().then_some(result)
}

#[derive(Clone, PartialEq)]
struct Source {
    server: String,
    binding: Option<Scope>,
}
fn source(c: &Campus) -> Result<Source, String> {
    let s = c.ui_state().ok_or("同步中，请稍后重试")?;
    if s.stored.server.is_empty() {
        return Err("请先在首页保存校内服务地址".into());
    }
    Ok(Source {
        server: origin(&s.stored.server)?,
        binding: s.stored.binding.as_ref().map(|b| b.scope.clone()),
    })
}

struct Job {
    source: Source,
    offer: Option<Release>,
    busy: bool,
    message: String,
    ready: bool,
}
static JOB: Mutex<Option<Job>> = Mutex::new(None);
fn job() -> std::sync::MutexGuard<'static, Option<Job>> {
    JOB.lock().unwrap_or_else(|e| e.into_inner())
}
pub(super) fn agent(seconds: u64) -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    ureq::Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .proxy(None)
        .timeout_global(Some(Duration::from_secs(seconds)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into()
}
fn validate(data: &[u8]) -> Result<Option<Release>, String> {
    let item: Release = serde_json::from_slice(data).map_err(|_| BAD)?;
    let number = version(&item.version).ok_or(BAD)?;
    if !(2..=268_435_456).contains(&item.size)
        || item.sha256.len() != 64
        || !item
            .sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(BAD.into());
    }
    Ok((number > version(crate::brand::VERSION).ok_or(BAD)?).then_some(item))
}
fn check(server: &str) -> Result<Option<Release>, String> {
    let response = agent(8)
        .get(format!("{server}{PREFIX}latest"))
        .call()
        .map_err(|_| UNAVAILABLE)?;
    match response.status().as_u16() {
        204 => return Err("学校尚未提供客户端安装包".into()),
        404 | 405 => return Err("当前校内服务暂不支持检查更新".into()),
        200 => {}
        _ => return Err(UNAVAILABLE.into()),
    }
    let mut data = Vec::new();
    response
        .into_body()
        .into_reader()
        .take(4097)
        .read_to_end(&mut data)
        .map_err(|_| UNAVAILABLE)?;
    if data.len() > 4096 {
        return Err(BAD.into());
    }
    validate(&data)
}

fn copy_verified(
    mut input: impl Read,
    mut output: impl Write,
    release: &Release,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let mut buffer = [0u8; 65536];
    let mut count = 0;
    let mut sha = Sha256::new();
    let mut signature = Vec::new();
    let mut percent = 0;
    loop {
        let n = input.read(&mut buffer).map_err(|_| UNAVAILABLE)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > release.size {
            return Err(BAD.into());
        }
        signature.extend_from_slice(&buffer[..n.min(2 - signature.len())]);
        output.write_all(&buffer[..n]).map_err(|_| SAVE)?;
        sha.update(&buffer[..n]);
        let next = count * 100 / release.size;
        if next > percent {
            percent = next;
            progress(percent);
        }
    }
    if signature != b"MZ"
        || count != release.size
        || format!("{:x}", sha.finalize()) != release.sha256
    {
        return Err("安装包校验失败，请重新检查更新".into());
    }
    Ok(())
}

// Only the final rename is serialized with session revocation. Drop the
// temporary file on timeout, wrong hash, lock, re-pairing or write failure.
fn download(c: &Campus, epoch: u64, src: &Source, item: &Release) -> Result<(), String> {
    let response = agent(150)
        .get(format!("{}{PREFIX}{}.exe", src.server, item.sha256))
        .call()
        .map_err(|_| UNAVAILABLE)?;
    if response.status().as_u16() != 200 {
        return Err("安装包已变更或不可用，请重新检查更新".into());
    }
    campus_authorize(epoch, || {
        if source(c)? != *src {
            return Err("服务地址或绑定已改变".into());
        }
        Ok(())
    })?;
    let dir = c.root.join("Updates");
    fs::create_dir_all(&dir).map_err(|_| SAVE)?;
    let name = format!("ClassWidget-{}-Setup.exe", item.version);
    let temp = dir.join(format!("{}.part", super::operation_id()));
    let mut file = File::create_new(&temp).map_err(|_| SAVE)?;
    let result = (|| {
        copy_verified(
            response.into_body().into_reader(),
            &mut file,
            item,
            |percent| {
                if let Some(job) = job().as_mut() {
                    job.message = format!("正在下载 {} · {percent}%", item.version);
                }
            },
        )?;
        file.sync_all().map_err(|_| SAVE)?;
        drop(file);
        campus_authorize(epoch, || {
            let state = c.ui_state().ok_or("同步中，请稍后重试")?;
            if state.stored.server != src.server
                || state.stored.binding.as_ref().map(|b| &b.scope) != src.binding.as_ref()
            {
                return Err("服务地址或绑定已改变".into());
            }
            fs::rename(&temp, dir.join(&name)).map_err(|_| SAVE.to_string())
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn start(src: Source, confirmed: Option<(u64, String)>, automatic: bool) -> Result<(), String> {
    let mut jobs = job();
    if jobs.as_ref().is_some_and(|j| j.busy || automatic) {
        return Ok(());
    }
    let request = if let Some((epoch, hash)) = confirmed {
        let item = jobs
            .as_ref()
            .filter(|j| j.source == src)
            .and_then(|j| j.offer.clone())
            .filter(|i| i.sha256 == hash)
            .ok_or("安装包已变化，请重新检查")?;
        Some((epoch, item))
    } else {
        None
    };
    *jobs = Some(Job {
        source: src.clone(),
        offer: None,
        busy: true,
        ready: false,
        message: if request.is_some() {
            "正在下载安装包…"
        } else {
            "正在检查更新…"
        }
        .into(),
    });
    let spawn = thread::Builder::new()
        .name("desktop-update".into())
        .spawn(move || {
            let outcome = if let Some((epoch, item)) = &request {
                service()
                    .and_then(|c| download(c, *epoch, &src, item))
                    .map(|()| None)
            } else {
                check(&src.server)
            };
            let mut jobs = job();
            let Some(j) = jobs.as_mut() else { return };
            j.busy = false;
            j.message = match outcome {
                Ok(Some(item)) => {
                    let msg = format!(
                        "发现新版本 {} · {:.1} MB",
                        item.version,
                        item.size as f64 / 1_048_576.
                    );
                    j.offer = Some(item);
                    msg
                }
                Ok(None) => match request {
                    Some((_, item)) => {
                        let msg = format!("{} 已校验，更新后自动重启", item.version);
                        j.offer = Some(item);
                        j.ready = true;
                        msg
                    }
                    None => "已是最新版本".into(),
                },
                Err(e) => e,
            };
        });
    if spawn.is_err() {
        *jobs = None;
        return Err("无法启动更新任务".into());
    }
    Ok(())
}

pub(super) fn dispatch(c: &Campus, epoch: u64, action: UpdateAction) -> Result<Value, String> {
    campus_authorize(epoch, || {
        let src = source(c)?;
        match action {
            UpdateAction::Status => {}
            UpdateAction::Check => start(src.clone(), None, false)?,
            UpdateAction::Download { hash } => start(src.clone(), Some((epoch, hash)), false)?,
            UpdateAction::Install { hash } => install::start(src.clone(), epoch, &hash)?,
        }
        let jobs = job();
        let Some(j) = jobs.as_ref().filter(|j| j.source == src) else {
            return Ok(json!({"message":"从校内服务检查新版本"}));
        };
        Ok(
            json!({"message":j.message,"busy":j.busy,"ready":j.ready,"hash":j.offer.as_ref().map(|i|&i.sha256)}),
        )
    })
}
pub(super) fn after_start() {
    let _ = thread::Builder::new()
        .name("desktop-update-delay".into())
        .spawn(|| {
            thread::sleep(Duration::from_secs(60));
            if let Ok(src) = service().and_then(source)
                && src.binding.is_some()
            {
                let _ = start(src, None, true);
            }
        });
}

#[cfg(test)]
#[path = "desktop_update_tests.rs"]
mod tests;
