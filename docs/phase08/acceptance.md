# ClassWidget 0.5.0 验收记录

2026-12-14 · feature/datacore-teaching-suite · Windows x64 · 待人工验收

## 已通过

- npm run check、build、pack 和 npm test，37 项通过。统一包 dev.classwidget.teaching 含 6 个组件、22 个文件。
- desktop 下 cargo fmt --all --check、cargo clippy --locked --all-targets -- -D warnings、cargo test --workspace --locked，289 项通过。覆盖教学数据迁移及备份、旧包映射、权限校验、隔离子进程 IPC 和 Slint 离屏绘制。
- scripts/build-desktop.ps1 与 scripts/package-desktop.ps1 -SkipBuild 成功。主程序文件版本和产品版本均为 0.5.0。Release、发布目录与 ZIP 内 EXE 的 SHA256 相同，逐文件核对 ZIP 与发布目录一致，教学包与根目录产物一致。
- scripts/test-desktop-package.ps1 使用单独的 NSIS 安装标识、中文路径和临时注册表项。plain、background、other 三组均通过两轮安装和卸载。校验主程序及包内容、旧包占位文件清理、快捷方式、自启动升级与无关文件保留。未在个人安装上执行覆盖安装。

## 离屏截图

Slint 测试用示例数据绘制 980×680 原生管理页，分别为[学期](screenshots/term.png)、[值日](screenshots/duty.png)、[考勤](screenshots/attendance.png)、[班级公告](screenshots/announcement.png)。在 desktop 运行 vitrine-app 的 render_teaching_pages_offscreen 测试时可将 CLASSWIDGET_TEST_SNAPSHOTS 指向已存在的隔离目录，导出 RGBA 帧。

运行 node scripts/render-phase08.mjs 调用已安装的原版 Vitrine render，传入模拟教学数据。查看[全部 26 张原图](widgets/)。[浅色对照](screenshots/comparison-light.png)和[深色对照](screenshots/comparison-dark.png)是 4×2 离屏拼图，上排为校历、倒计时、课程表，下排为值日、考勤、公告。复查后调整了值日姓名及公告小卡标题的显示，保留至少 20 DIP。

| 组件 | 两种主题各自检查的尺寸 |
| --- | --- |
| 校历、倒计时、课程表 | 4×2 |
| 值日 | 2×2、4×2、6×6 |
| 考勤 | 2×2、4×2、6×4 |
| 班级公告 | 2×2、4×2、4×3、8×6 |

## 尚未验证

旧 0.4.2 宿主运行中，未启动第二个宿主，未操作用户配置。以下项目须在无宿主争用时复核。

1. 在隔离配置运行 scripts/test-desktop-lock.ps1 -NoEdit，验证全新及旧三包迁移、锁定页面、失效会话、过期修订、重启及持久化。真实 300 秒自动锁需另加 -Idle。
2. 用备份副本检查升级前后的密码、布局、课表与版本。人工修改学期、值日、考勤和公告，检查桌面联动、跨日刷新与重新锁定。
3. 六组件在真实桌面同屏对比，检查混合 DPI、教室后排可读性、Win+D、Win+M 及 Explorer 重启。Windows 10 22H2 x64 教室实机留待用户测试。

## SHA256

产物在 desktop/dist 下，教学包在 0.5.0 发布目录的 packs 子目录。

```text
ed179293717465931b32d12f8f066b8bf4dda0bb5d47b14b40d843e4742c4465  ClassWidget.exe
023b21b190500b95991bf495884a185099039bebec81d59bcc3408811cda4cdc  ClassWidget-0.5.0-Setup.exe
00f6d00b3e8eb48164765da79a7d7bf6e90b2bd5a6592088a07ac512ea1d786a  ClassWidget-0.5.0-portable.zip
c256d4d385915d7a9b872a22396cc7a6128ccfeb8f95d9f6202da1d860999278  teaching-0.5.0.vitrine
```


---

## ClassWidget 0.5.4 增量验证记录

2026-12-14 · `feature/datacore-teaching-suite` · Windows x64 · 待人工验收

### 已通过

- `npm run check`、`npm run build`、`npm run pack` 与 `npm test`（44 项通过）。统一包 `teaching-0.5.4.vitrine` 含 6 个组件、22 个文件，涵盖值日纯色组长芯片/逃值日键盘/逃值日榜、考勤迟到榜/请假榜及班级公告大尺寸动态行数。
- `desktop` 下 `cargo fmt --all --check`、`cargo clippy --locked --all-targets -- -D warnings` 与 `cargo test --workspace --locked`（305 项通过，其中 `vitrine-app` 199 项），覆盖 `DutyConfig` 组长次数/逃值日记录、`Op::RecordDutySkip` 权限与修订校验、考勤历史查询与修正、工作区居中限高与 Slint 离屏渲染。
- `./scripts/build-desktop.ps1` 与 `./scripts/package-desktop.ps1 -SkipBuild` 构建与打包成功；`./scripts/test-desktop-package.ps1` 通过 `plain`、`background`、`other` 三组隔离安装/更新/卸载回归，确认内嵌 `teaching-0.5.4.vitrine` 一致性及 `teaching-0.5.3.vitrine` 清理。
- `desktop/target/release/classwidget.exe`、`desktop/dist/ClassWidget-0.5.4/ClassWidget.exe` 与 `ClassWidget-0.5.4-portable.zip` 内 `ClassWidget.exe` SHA256 一致。
- 离屏截图与说明见 [0.5.4 使用与验证记录](054/README.md)（5 张 980×680 Slint 面板图 + 22 张双主题原版 Vitrine 组件图）。

### 跳过与待验证

1. `scripts/test-desktop-lock.ps1` 因已有 `ClassWidget` 桌面宿主（PID `22596`）运行而跳过，避免争用桌面或强杀进程；待无宿主运行时补跑（含已更新的 `Op::RecordDutySkip` 与 `DutyConfig` IPC 用例）。
2. Windows 10 22H2 x64 真机、150%/200% 物理屏幕缩放窗口适配、真实桌面点击/键盘录入（考勤与逃值日）及教室后排观感待人工验收。

### 0.5.4 SHA256

```text
0B423C64BA15F0BCE01E4F919028854D2D17B888EB1EB570DEDF061A640B0B15  ClassWidget.exe
030640614153DE046FDCB5DDEC99AD0AE3E416A4B48CE2A806B7FEC7912D4706  ClassWidget-0.5.4-portable.zip
C572C53EDCB284EA28CE92C49676865A364383488B9EAEA915B80E14011AC601  ClassWidget-0.5.4-Setup.exe
E39C431B695DF6DCAE1501C3BCAF5200D867E0BAF662B7CF80E67C7B8A8B7067  teaching-0.5.4.vitrine
```
