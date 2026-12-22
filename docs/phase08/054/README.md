# ClassWidget 0.5.4 教学闭环完善与打包验证

2026-12-14 · `feature/datacore-teaching-suite` · Windows x64 · 待人工验收

## 0.5.4 变更摘要

- **值日组件与管理**：卡片标题固定为「值日」，组长改以强调色芯片（`chipAccentBg` / `chipAccentFg`）高亮区分；新增「逃值日榜」（`skip_rank`）展示模式及解锁后点击卡片 / 托盘「登记逃值日」原位学号键盘（`_dutySkip`），支持更大尺寸（含 `8×4`、最大 `16×14`）。管理端支持多选学生弹窗（含学号及所在分组）、灵活模式组长次数微调/批量设置与芯片 iOS 次数角标、排班 JSON 导入/导出及 `AI-Duty-Prompt.txt` 提示词、逃值日登记与撤销。
- **考勤组件与管理**：组件新增「请假榜」（`leave_rank`）与「迟到榜」（`late_rank`）模式（4×2 排名胶囊与大尺寸多列，最大 `16×14`）；管理端新增「历史记录」标签页，支持按日筛选与修改保存（`UpsertDaily`）。
- **公告与管理窗口适配**：班级公告支持动态正文行数与 `8×4` 双栏展示（最大 `18×14`）；侧栏教学管理将「学期设置」置于「课程表」之前；管理窗口按工作区居中并限高以适配 150% / 200% DPI（最小 `720×460` DIP）。

## 验证结果

- `npm run check`、`npm test`（44 项通过）、`npm run build`、`npm run pack`（生成 `teaching-0.5.4.vitrine`，22 文件 / 6 组件）。
- `desktop` 下 `cargo fmt --all --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --workspace --locked` 全部通过（共 305 项：`vitrine-app` 199 项、`vitrine-widgets` 41 项、`vitrine-render` 33 项、`classroom-security` 9 项、`vitrine-system` 9 项、`vitrine-desktop` 7 项、`vitrine-script` 7 项）。
- `./scripts/build-desktop.ps1` 与 `./scripts/package-desktop.ps1 -SkipBuild` 完成发布打包；`./scripts/test-desktop-package.ps1` 在隔离安装标识与中文路径下验证 `plain`、`background`、`other` 三组安装、旧包（含 `teaching-0.5.3.vitrine`）清理、EXE 内嵌教学包字节一致与卸载恢复。
- `scripts/test-desktop-lock.ps1` **已跳过**：本机已有 `ClassWidget` 桌面宿主进程（PID `22596`）运行中，按规则禁止强杀或争用桌面；已补充 `scripts/test-desktop-lock.mjs` 中的 `Op::RecordDutySkip` 及 `DutyConfig.leaderCounts`/`skippedRecords` IPC 校验，待无宿主运行环境复测。
- Windows 10 22H2 x64 真机、150%/200% 物理显示器多屏 DPI、真实桌面点击/键盘录入与教室后排可读性尚未实测，待人工验收。

## 离屏渲染与管理面板截图

- 管理面板（Slint 980×680 离屏快照经 `ffmpeg` 导出）：
  - [值日分组与 iOS 次数角标](panel-duty-groups.png)
  - [值日成员多选弹窗](panel-duty-picker.png)
  - [批量设置履职次数弹窗](panel-duty-batch.png)
  - [值日 JSON 导入导出与 AI 提示词](panel-duty-json.png)
  - [考勤历史记录查询](panel-attendance-history.png)
- 桌面组件（`node scripts/render-phase08-054.mjs` 调用本机原版 Vitrine 渲染，浅色/深色共 22 张）：
  - 值日纯色组长芯片（4×2 中性/彩色、8×4 宽卡）：[浅色中性 4×2](duty-today-neutral-light-4x2.png)、[深色彩色 4×2](duty-today-colorful-dark-4x2.png)、[浅色 8×4](duty-today-neutral-light-8x4.png)
  - 逃值日榜与卡内键盘：[逃值日榜 4×2](duty-skip-rank-light-4x2.png)、[逃值日榜深色 6×4](duty-skip-rank-dark-6x4.png)、[逃值日数字键盘 4×2](duty-keypad-light-4x2.png)
  - 考勤榜单：[迟到榜 4×2](attendance-late-rank-light-4x2.png)、[请假榜深色 4×2](attendance-leave-rank-dark-4x2.png)、[迟到榜 6×4](attendance-late-rank-light-6x4.png)、[请假榜深色 6×4](attendance-leave-rank-dark-6x4.png)
  - 班级公告大卡：[浅色 8×4](announcement-light-8x4.png)、[深色 8×4](announcement-dark-8x4.png)

## SHA256

`desktop/target/release/classwidget.exe`、`desktop/dist/ClassWidget-0.5.4/ClassWidget.exe` 与 `ClassWidget-0.5.4-portable.zip` 内 `ClassWidget.exe` 的 SHA256 完全一致：

```text
0B423C64BA15F0BCE01E4F919028854D2D17B888EB1EB570DEDF061A640B0B15  ClassWidget.exe
030640614153DE046FDCB5DDEC99AD0AE3E416A4B48CE2A806B7FEC7912D4706  ClassWidget-0.5.4-portable.zip
C572C53EDCB284EA28CE92C49676865A364383488B9EAEA915B80E14011AC601  ClassWidget-0.5.4-Setup.exe
E39C431B695DF6DCAE1501C3BCAF5200D867E0BAF662B7CF80E67C7B8A8B7067  teaching-0.5.4.vitrine
```
