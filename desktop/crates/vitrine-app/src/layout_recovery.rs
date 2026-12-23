//! Offline recovery uses the same parser and Classroom Lock as the host.
use crate::security::{self, Op};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};
use vitrine_widgets::{
    layout::{Instance, Layout},
    paths,
};
use windows::{
    Win32::UI::WindowsAndMessaging::*,
    core::{PCWSTR, w},
};

fn dialog(text: &str, ask: bool) -> bool {
    let wide: Vec<_> = text.encode_utf16().chain([0]).collect();
    let flags = if ask {
        MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING
    } else {
        MB_OK | MB_ICONINFORMATION
    };
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(wide.as_ptr()),
            w!("ClassWidget · 桌面布局修复"),
            flags | MB_SETFOREGROUND,
        ) == IDYES
    }
}

pub fn run() {
    if let Err(e) = repair() {
        dialog(&e, false);
    }
}

fn repair() -> Result<(), String> {
    if !crate::single_instance() {
        return Err("请先从任务栏右下角的 ClassWidget 托盘菜单退出程序，再双击修复工具。仅关闭管理窗口仍会在后台运行。".into());
    }
    let root = paths::data_dir();
    let path = root.join("layout.json");
    if !path.exists() {
        return Err(format!(
            "没有找到布局文件，请用原来的 Windows 账户运行。未修改文件。\n{}",
            path.display()
        ));
    }
    let raw = read(&path)?;
    if let Ok(layout) = serde_json::from_slice::<Layout>(&raw) {
        let mut info = format!(
            "布局文件可正常读取，共 {} 个组件。未修改文件。\n{}",
            layout.instances.len(),
            path.display()
        );
        for file in ["settings.json", "gallery.json", "teaching-data.json"] {
            if let Ok(bytes) = read(&root.join(file))
                && serde_json::from_slice::<serde_json::Value>(&bytes).is_err()
            {
                info.push_str(&format!("\n{file} 无法解析。"));
            }
        }
        return Err(info);
    }
    let cause = if raw.is_empty() {
        "文件为空"
    } else if raw.iter().all(|b| *b == 0) {
        "文件全为零字节"
    } else {
        "文件内容无法解析"
    };
    let plan = inspect(&root, &raw);
    let count = plan.layout.instances.len();
    let label = if count > 0 {
        format!(
            "可从{}恢复 {} 个组件。请在恢复后核对位置、设置及快捷方式。",
            plan.source, count
        )
    } else {
        "未找到可恢复的完整组件。将重建空布局，需重新添加组件和快捷方式。".to_owned()
    };
    if !dialog(
        &format!(
            "layout.json 损坏（{cause}，{} 字节）。\n\n{label}\n\n将先备份原文件，保留密码、班级绑定及其他资料。\n继续并验证本机管理密码？",
            raw.len()
        ),
        true,
    ) {
        return Ok(());
    }
    security::start_recovery()?;
    security_ui_unlock()?;
    security::mutate(Op::RecoverLayout(plan.token))?;
    dialog(
        &format!(
            "已修复并复核布局，共 {count} 个组件。\n请重新启动原来的 ClassWidget，解锁后打开「桌面组件」。\n\n原文件已保留在\n{}\n文件名以 layout.json.damaged- 开头。",
            root.display()
        ),
        false,
    );
    Ok(())
}
fn security_ui_unlock() -> Result<(), String> {
    crate::security_ui::run(false)?;
    security::bind_client().map_err(|_| "未解锁，未更改布局。".to_owned())
}
fn read(p: &Path) -> Result<Vec<u8>, String> {
    let m = fs::symlink_metadata(p).map_err(|e| e.to_string())?;
    if !m.is_file() || m.len() > 32 * 1024 * 1024 {
        return Err("布局文件类型或大小异常，停止操作。".into());
    }
    fs::read(p).map_err(|e| e.to_string())
}
pub(crate) struct Plan {
    layout: Layout,
    source: String,
    pub(crate) token: [u8; 32],
}
const UPGRADE_COPY: &str = "layout.json.before-0.11.0.bak";

/// Called by the authority before any upgrade work on the first authenticated unlock.
/// The original is never opened for writing. Existing snapshots are never replaced.
pub(super) fn preserve_upgrade(root: &Path) -> Result<(), String> {
    let source = root.join("layout.json");
    let target = root.join(UPGRADE_COPY);
    if target.exists() || !source.exists() {
        return Ok(());
    }
    let bytes = read(&source)?;
    let _: Layout = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let mut file = fs::File::create_new(&target).map_err(|e| e.to_string())?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    drop(file);
    if read(&target)? != bytes {
        return Err("升级前布局备份校验失败".into());
    }
    Ok(())
}

fn partial(raw: &[u8]) -> Option<Layout> {
    // Only a prefix of the host's own pretty-printed instances array.
    let key = b"\n  \"instances\": [";
    let pos = raw.windows(key.len()).position(|s| s == key)? + key.len();
    let mut header = raw[..pos].to_vec();
    header.extend_from_slice(b"]}");
    let mut l: Layout = serde_json::from_slice(&header).ok()?;
    let mut data = raw[pos..].trim_ascii_start();
    while data.first() == Some(&b'{') {
        let mut it = serde_json::Deserializer::from_slice(data).into_iter::<Instance>();
        let Some(Ok(item)) = it.next() else { break };
        if l.instance(&item.id).is_some() {
            break;
        }
        l.instances.push(item);
        let tail = data[it.byte_offset()..].trim_ascii_start();
        let Some(next) = tail.strip_prefix(b",") else {
            break;
        };
        data = next.trim_ascii_start();
    }
    Some(l)
}
pub(crate) fn inspect(root: &Path, raw: &[u8]) -> Plan {
    let cleaned = raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(raw);
    let cleaned = &cleaned[..cleaned.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1)];
    let intact = serde_json::from_slice::<Layout>(cleaned).ok();
    let partial_only = intact.is_none();
    let mut l = intact.or_else(|| partial(cleaned)).unwrap_or_default();
    let mut source = "原文件的完整内容段".to_string();
    let mut files = Vec::new();
    for e in fs::read_dir(root).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name == "layout.json.bak"
            || name == UPGRADE_COPY
            || name
                .strip_prefix("layout.json.")
                .and_then(|s| s.strip_suffix(".tmp"))
                .is_some_and(|n| n.split('.').all(|v| v.parse::<u64>().is_ok()))
        {
            files.push(e.path());
        }
    }
    for e in fs::read_dir(root.join("backups"))
        .into_iter()
        .flatten()
        .flatten()
    {
        if e.file_name().to_string_lossy().starts_with("pre-datacore-")
            && e.file_type().is_ok_and(|t| t.is_dir())
        {
            files.push(e.path().join("layout.json"));
        }
    }
    files.sort_by_key(|p| std::cmp::Reverse(fs::metadata(p).and_then(|m| m.modified()).ok()));
    for p in files {
        if let Ok(b) = read(&p)
            && let Ok(candidate) = serde_json::from_slice::<Layout>(&b)
            && !candidate.instances.is_empty()
            && (l.instances.is_empty()
                || (partial_only && candidate.instances.len() > l.instances.len()))
        {
            source = format!("备份 {}", p.strip_prefix(root).unwrap_or(&p).display());
            l = candidate;
            break;
        }
    }
    let mut hash = Sha256::new();
    hash.update(Sha256::digest(raw));
    hash.update(serde_json::to_vec(&l).expect("layout"));
    Plan {
        layout: l,
        source,
        token: hash.finalize().into(),
    }
}

pub(super) fn commit(root: &Path, token: [u8; 32]) -> Result<(), String> {
    let path = root.join("layout.json");
    let raw = read(&path)?;
    if serde_json::from_slice::<Layout>(&raw).is_ok() {
        return Err("布局已可读取，停止修复。".into());
    }
    let plan = inspect(root, &raw);
    if plan.token != token {
        return Err("布局或备份已改变，请重新检查。".into());
    }
    let backup = root.join(format!(
        "layout.json.damaged-{}",
        vitrine_widgets::layout::new_instance_id()
    ));
    let mut f = fs::File::create_new(&backup).map_err(|e| format!("无法备份，已停止。{e}"))?;
    f.write_all(&raw)
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())?;
    drop(f);
    if read(&backup)? != raw || read(&path)? != raw {
        return Err("备份校验失败或原件变动，已停止。".into());
    }
    let bytes = serde_json::to_vec_pretty(&plan.layout).map_err(|e| e.to_string())?;
    vitrine_widgets::atomic_write(&path, &bytes).map_err(|e| e.to_string())?;
    if read(&path)? != bytes || Layout::load(&path).is_err() {
        return Err(format!("复核失败，请保留原件 {}", backup.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(std::path::PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn temp() -> Temp {
        let d = std::env::temp_dir().join(format!(
            "cw-repair-{}",
            classroom_security::random_nonce().replace('/', "_")
        ));
        fs::create_dir(&d).unwrap();
        Temp(d)
    }
    fn sample() -> Vec<u8> {
        let mut l = Layout::default();
        for n in 0..2 {
            l.instances.push(Instance {
                id: n.to_string(),
                package: "dev.classwidget.teaching".into(),
                widget: "calendar".into(),
                monitor: "primary".into(),
                x: n * 4,
                y: 0,
                w: 4,
                h: 2,
                settings: Default::default(),
            });
        }
        serde_json::to_vec_pretty(&l).unwrap()
    }
    #[test]
    fn layout_recovery_salvages_intact_records_and_wrapped_layout() {
        let t = temp();
        let full = sample();
        let mut bom = b"\xef\xbb\xbf".to_vec();
        bom.extend(&full);
        bom.extend([0; 20]);
        assert_eq!(inspect(&t.0, &bom).layout.instances.len(), 2);
        let cut = &full[..full.len() - 36];
        assert_eq!(inspect(&t.0, cut).layout.instances.len(), 1);
        let path = t.0.join("layout.json");
        fs::write(&path, cut).unwrap();
        commit(&t.0, inspect(&t.0, cut).token).unwrap();
        assert_eq!(Layout::load(&path).unwrap().instances.len(), 1);
    }
    #[test]
    fn layout_recovery_rejects_changed_inputs_and_valid_layout() {
        let t = temp();
        let path = t.0.join("layout.json");
        fs::write(&path, [0; 512]).unwrap();
        let old = inspect(&t.0, &[0; 512]);
        let full = sample();
        fs::write(t.0.join("layout.json.234.tmp"), &full).unwrap();
        assert!(commit(&t.0, old.token).is_err());
        let next = inspect(&t.0, &[0; 512]);
        assert_eq!(next.layout.instances.len(), 2);
        commit(&t.0, next.token).unwrap();
        assert_eq!(fs::read(&path).unwrap(), full);
        assert!(commit(&t.0, inspect(&t.0, &full).token).is_err());
        assert!(fs::read_dir(&t.0).unwrap().flatten().any(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("layout.json.damaged-")
                && fs::read(e.path()).unwrap() == [0; 512]
        }));
    }
    #[test]
    fn layout_recovery_no_backup_and_legacy_backup() {
        let t = temp();
        let path = t.0.join("layout.json");
        fs::write(&path, []).unwrap();
        commit(&t.0, inspect(&t.0, &[]).token).unwrap();
        assert!(Layout::load(&path).unwrap().instances.is_empty());
        let dir = t.0.join("backups/pre-datacore-123");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("layout.json"), sample()).unwrap();
        assert_eq!(inspect(&t.0, b"!").layout.instances.len(), 2);
    }
}
