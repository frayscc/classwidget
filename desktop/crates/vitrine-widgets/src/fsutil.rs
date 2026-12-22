use std::{io::Write, path::Path};

use crate::Result;

/// Writes `bytes` to a sibling temp file, then renames it over `path`.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut tmp = path.to_path_buf();
    let mut name = tmp
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    name.push(format!(
        ".{}.{}.{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    tmp.set_file_name(name);
    let mut file = std::fs::File::create_new(&tmp)?;
    let written =
        file.write_all(bytes)
            .and_then(|_| match path.file_name().and_then(|name| name.to_str()) {
                Some("layout.json" | "layout.json.bak") => file.sync_all(),
                _ => Ok(()),
            });
    drop(file);
    if let Err(e) = written.and_then(|_| std::fs::rename(&tmp, path)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(())
}
