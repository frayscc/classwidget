use super::*;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use std::{
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

fn parse(bytes: &[u8]) -> Result<Schedule> {
    let xml = std::str::from_utf8(bytes)?.trim_matches(['\0', '\u{feff}']);
    let doc = roxmltree::Document::parse(xml)?;
    for key in ["solar", "h24", "apr"] {
        for node in doc.descendants().filter(|n| n.is_element()) {
            let value = node
                .attributes()
                .find(|a| a.name() == key && a.namespace().is_some())
                .map(|a| a.value())
                .or_else(|| node.has_tag_name(key).then(|| node.text()).flatten());
            let Some(value) = value else { continue };
            let raw = BASE64_STANDARD.decode(value.split_whitespace().collect::<String>())?;
            ensure!(raw.len() <= 65536);
            #[derive(Deserialize)]
            struct Solar {
                si: Vec<Sun>,
            }
            #[derive(Deserialize)]
            struct Clock {
                ti: Vec<Stamp>,
            }
            #[derive(Deserialize)]
            struct Pair {
                l: usize,
                d: usize,
            }
            return Ok(match key {
                "solar" => Schedule::Solar(plist::from_bytes::<Solar>(&raw)?.si),
                "h24" => {
                    let mut v = plist::from_bytes::<Clock>(&raw)?.ti;
                    v.sort_by(|a, b| a.t.total_cmp(&b.t));
                    Schedule::Clock(v)
                }
                _ => {
                    let Pair { l, d } = plist::from_bytes(&raw)?;
                    Schedule::Pair { l, d }
                }
            });
        }
    }
    anyhow::bail!("没有 Apple 动态壁纸数据")
}
// Limit the external codec separately from the UI. Closing the job on exit
// also stops a still-running decoder if the management window disappears.
struct CodecJob(windows::Win32::Foundation::HANDLE);
impl Drop for CodecJob {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
impl CodecJob {
    fn attach(child: &std::process::Child) -> Result<Self> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
            ProcessMemoryLimit: 768 << 20,
            ..Default::default()
        };
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // The child owns its process handle. The job handle is private to this scope.
        unsafe {
            let job = Self(CreateJobObjectW(None, None)?);
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&info) as u32,
            )?;
            AssignProcessToJobObject(job.0, HANDLE(child.as_raw_handle()))?;
            Ok(job)
        }
    }
}
fn convert(path: &Path, dir: &Path) -> Result<()> {
    let exe = std::env::current_exe()?
        .with_file_name("heif")
        .join("heif-convert.exe");
    let converter = if exe.is_file() {
        exe
    } else {
        std::env::var_os("PATH")
            .into_iter()
            .flat_map(|s| std::env::split_paths(&s).collect::<Vec<_>>())
            .filter(|p| p.is_absolute())
            .map(|p| p.join("heif-convert.exe"))
            .find(|p| p.is_file())
            .context("请先安装 libheif 的 heif-convert.exe 及 HEVC 解码器")?
    };
    let mut child = Command::new(&converter)
        .current_dir(converter.parent().unwrap())
        .args(["--with-xmp", "-q", "94"])
        .arg(path)
        .arg(dir.join("frame.jpg"))
        .creation_flags(0x08000000)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let start = Instant::now();
    let result = (|| -> Result<()> {
        let _job = CodecJob::attach(&child).context("无法限制解码进程")?;
        loop {
            let status = child.try_wait()?;
            let mut total = 0;
            for (i, file) in fs::read_dir(dir)?.enumerate() {
                let f = file?;
                let size = f.metadata()?.len();
                total += size;
                ensure!(
                    i < 128
                        && total <= 512 << 20
                        && size <= 64 << 20
                        && !dir.join("frame-65.jpg").exists(),
                    "帧数或解码体积过大"
                );
            }
            ensure!(start.elapsed() < Duration::from_secs(180), "解码超时");
            if let Some(status) = status {
                ensure!(status.success(), "HEIC 已损坏或不支持此编码");
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(80));
        }
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}
pub(super) fn extract(path: &Path, dir: &Path) -> Result<()> {
    ensure!(
        path.is_absolute()
            && path.is_file()
            && path.metadata()?.len() <= 256 << 20
            && matches!(
                path.extension()
                    .and_then(|v| v.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "heic" | "heif"
            ),
        "请选择 256 MiB 以内的 HEIC / HEIF 文件"
    );
    convert(path, dir)?;
    let mut schedule = None;
    let mut count = 0;
    for entry in fs::read_dir(dir)? {
        let file = entry?.path();
        match file.extension().and_then(|s| s.to_str()) {
            Some("jpg") => count += 1,
            Some("xmp") => {
                ensure!(file.metadata()?.len() <= 1 << 20);
                if schedule.is_none() {
                    schedule = parse(&fs::read(&file)?).ok();
                }
                fs::remove_file(file)?;
            }
            _ => anyhow::bail!("未知解码输出"),
        }
    }
    let a = Asset {
        name: path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .chars()
            .take(64)
            .collect(),
        count,
        custom: vec![],
        schedule: schedule.context("缺少或无法解析 Apple 动态壁纸 XMP")?,
        rise: 360,
        set: 1080,
    };
    a.validate()?;
    let mut pixels = 0u64;
    for i in 0..count {
        let (w, h) = image::image_dimensions(dir.join(format!("frame-{}.jpg", i + 1)))?;
        let size = w as u64 * h as u64;
        pixels += size;
        ensure!(size <= 34000000 && pixels <= 640000000, "图片分辨率过大");
        image(dir, i, false)?
            .thumbnail(640, 360)
            .save(dir.join(format!("thumb-{}.jpg", i + 1)))?;
    }
    fs::write(dir.join("asset.json"), serde_json::to_vec(&a)?)?;
    Ok(())
}
#[test]
#[ignore]
fn real_files() {
    assert!(std::env::var_os("CLASSWIDGET_DATA_DIR").is_some());
    let input = PathBuf::from(std::env::var_os("CW_HEIC").unwrap());
    for f in fs::read_dir(input).unwrap() {
        let path = f.unwrap().path();
        let dir = root().join(format!(
            "{:032x}",
            fs::read_dir(root()).map_or(0, |i| i.count())
        ));
        fs::create_dir_all(root()).unwrap();
        fs::create_dir(&dir).unwrap();
        let now = Instant::now();
        let result = extract(&path, &dir);

        if path.file_stem().unwrap() == "broken" {
            assert!(result.is_err());
            continue;
        }
        result.unwrap();
        let asset = read(&dir).unwrap();
        match asset.name.as_str() {
            "sun" => assert!(matches!(&asset.schedule,Schedule::Solar(v) if v.len()==2)),
            "time" => {
                assert!(matches!(&asset.schedule,Schedule::Clock(v) if v[0].i==1 && v[1].i==0))
            }
            "apr" => assert!(matches!(asset.schedule, Schedule::Pair { l: 1, d: 0 })),
            "h24" => {
                assert!(matches!(&asset.schedule,Schedule::Clock(v) if v.len()==8 && v[0].i==4))
            }
            _ => {}
        }
        println!("{:?} {:?}", asset, now.elapsed());
    }
}
