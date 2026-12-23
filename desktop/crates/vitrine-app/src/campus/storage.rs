use super::protocol::{Binding, Display, MAX_BODY};
use chrono::{DateTime, Utc};
use classroom_security::Zeroizing;
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::Path,
};
use windows::Win32::{
    Foundation::{HLOCAL, LocalFree},
    Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    },
};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Stored {
    pub server: String,
    pub binding: Option<Binding>,
    // Reset with this binding on every accept, disconnect and revocation.
    #[serde(default)]
    pub countdown_links: std::sync::Arc<std::collections::BTreeMap<String, String>>,
    #[serde(default)]
    pub shown_alerts: std::collections::BTreeMap<String, u64>,
    #[serde(default)]
    pub confirmed_alerts: std::collections::BTreeMap<String, u64>,
    pub cache: Option<Display>,
    pub activated: bool,
    // Ownership survives a failed first paint. No accidental local writes
    // between activation, unlocking the new teaching pack, and retry.
    #[serde(default)]
    pub attendance_managed: bool,
    pub applied_at: Option<DateTime<Utc>>,
    pub pending_operation: Option<String>,
}

pub(crate) fn dpapi(input: &[u8], protect: bool) -> Result<Zeroizing<Vec<u8>>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if protect {
            CryptProtectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
        .map_err(|_| "无法访问 Windows 受保护的设备数据")?;
        let buffer = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let out = Zeroizing::new(buffer.to_vec());
        buffer.fill(0);
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(out)
    }
}

pub fn load(path: &Path) -> Result<Stored, String> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Stored::default()),
        Err(_) => return Err("无法读取联网状态".into()),
    };
    let mut bytes = Vec::new();
    file.take(MAX_BODY + 64 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取联网状态")?;
    if bytes.len() as u64 > MAX_BODY + 64 * 1024 {
        return Err("联网状态文件过大".into());
    }
    serde_json::from_slice(&dpapi(&bytes, false)?).map_err(|_| "联网状态文件损坏".into())
}

pub fn save(path: &Path, data: &Stored) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    stage(&tmp, data)?;
    std::fs::rename(tmp, path).map_err(|_| "无法替换联网状态".into())
}

pub(super) fn stage(tmp: &Path, data: &Stored) -> Result<(), String> {
    let bytes = Zeroizing::new(serde_json::to_vec(data).map_err(|_| "无法编码联网状态")?);
    if bytes.len() as u64 > MAX_BODY + 32 * 1024 {
        return Err("联网状态文件过大".into());
    }
    let encrypted = dpapi(&bytes, true)?;
    let mut file = std::fs::File::create(tmp).map_err(|_| "无法保存联网状态")?;
    file.write_all(&encrypted)
        .and_then(|_| file.sync_all())
        .map_err(|_| "无法保存联网状态")?;
    Ok(())
}
