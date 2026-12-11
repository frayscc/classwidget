# ClassWidget

Phase 05 已开始 Desktop 二次开发，唯一目标是 Classroom Lock；当前是源码基线准备阶段，锁定功能尚未实现。原始 Vitrine 2.0.4 固定源码保存在 `desktop/`，由根 Git 仓库完整管理，来源与实施状态见 [架构](docs/phase05/architecture.md)、[权限审计](docs/phase05/security.md)和[验收记录](docs/phase05/acceptance.md)。纯组件稳定归档为 `widgets-v0.2-stable`，Desktop 开发使用 `feature/classroom-lock`，不自动合并 main。

跨设备 Desktop 构建需额外安装 Rust stable MSVC、Visual Studio 2022 Build Tools 的 C++ 工作负载与 Windows 10/11 SDK。原版命令如下；首次构建需下载 Cargo.lock 固定的依赖：

```powershell
cd desktop
cargo build --release -p vitrine-app
cargo fmt --check
cargo clippy --all-targets
cargo test
```

也可在根目录执行 `./scripts/build-desktop.ps1`，检查本地 MSVC/SDK 后按锁文件构建，不启动宿主。

原始基线已构建成功，独立数据的桌面前置检查可执行 `./scripts/test-desktop-baseline.ps1`（PowerShell 7）。脚本暂时正常退出原版、安装三个包到全新临时配置并启动基线；检查 Win+D、Win+M 和桌面图标后回到终端按 Enter，正常退出测试宿主并恢复原版。该流程尚待实际执行，不代表桌面验收通过。

输出 `desktop/target/release/vitrine.exe`，不提交。当前原始源码使用原版 `%APPDATA%/Vitrine`、单实例和 IPC 名称；**数据隔离尚未实现，请勿直接运行新构建或安装上游安装包，以免与原版争用配置和桌面宿主**。后续需完成隔离后再验证安装及桌面驻留。原版 NSIS 安装脚本保留在 desktop/installer/，测试安装包尚未提供。

Phase 04.2：静态课程表默认6×14可显示10节课，最大8×18；原生JSON导入/微调/复制导出和AI提示词开关取代配套Web流程。Calendar/Countdown默认4×2，右侧同强调色圆环，倒计时环心留空。使用 `node scripts/render-phase042.mjs` 复现本轮原生预览，规范见[DESIGN.md](DESIGN.md)。

基于 Vitrine 的 Windows 教师桌面组件。使用官方 SDK、TypeScript / TSX 和 SolidJS，离线运行，统一视觉设计。

| 组件 | 功能 | 说明 |
|---|---|---|
| School Calendar | 日期、教学周、学期进度环 | [构建与使用](#构建与安装) |
| Countdown | 自然日倒计时、可选目标时间 | [使用说明](countdown/README.md) |
| Schedule | 独立教学周、单双周课表、调休、局部调课 | [使用说明](schedule/README.md) |

本仓库保存独立组件源码、历史离线课表编辑器、测试、设计规范及 desktop/ 主程序源码；不包含参考仓库、依赖目录或个人桌面配置。

Phase 01 已人工验收通过。Phase 02 新增独立的 [Countdown 倒计时组件](countdown/README.md)，[实际验收记录](docs/phase02/acceptance.md)包含用户确认全部桌面操作通过的结果。统一设计规范见 [DESIGN.md](DESIGN.md) / [shared/DESIGN.md](shared/DESIGN.md)。单独构建倒计时使用 `npm run build:countdown` / `npm run pack:countdown`。

Phase 03 新增 [Schedule 课程表](schedule/README.md)，支持独立教学周、单双周、调休和局部调课。`npm run build` / `npm run pack` 现在构建三个独立包；单独使用 `npm run build:schedule` / `npm run pack:schedule`。旧阶段的[离线课程表编辑器](schedule/Schedule-Editor.html)源代码保留；0.2.2起不再随包提供，[验收记录](docs/phase03/acceptance.md)区分自动、真机与待人工项目。

适合教室桌面长期展示的教学周历。使用官方 Vitrine SDK、TypeScript / TSX 和 SolidJS，独立安装，不修改 Vitrine 或 Vega。

默认显示本地日期、手动教学周、星期，以及教学周数进度环。默认 15 / 21（71.4%），**教学周不会随日期自动递增**。

## 构建与安装

需要 Node.js 22.18+、npm 和 Git。首次安装依赖需要网络；构建后的组件运行无需网络，无任何网络权限。

```powershell
npm ci
npm run check
npm run build
npm test
npm run pack
```

产物：`school-calendar-0.2.2.vitrine`。双击即可由原版 Vitrine 安装，或执行：

```powershell
& "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe" install .\school-calendar-0.2.2.vitrine
& "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe" --panel --page add
```

在「添加小组件 → ClassWidget School Calendar → 教学周历」选择大小，点击「添加到桌面」。在「我的小组件 → 教学周历 → 设置」修改当前教学周、总周数、显示开关、日期格式、年份、主题和布局。已经打开的旧面板可能需要关闭后重新打开以刷新包列表。

2×2 为文字优先的小卡片，4×2 为默认横向卡片，2×3 为纵向卡片。也支持拖动调整到声明范围内的其他尺寸。年份默认隐藏；英文日期只改变日期格式，星期和教学周继续使用中文。

周数范围为 1–99 的整数；当前周不得超过总周数。原生设置面板提供数字上下界，本组件再做交叉校验。异常值会回退 / 截断，显示「周数已校正」；修正对应设置即可消除提示。回退仅用于显示，不悄悄改写用户保存的值。

## 跨电脑接力开发

新电脑安装 Node.js 22.18+、npm 和 Git 后，在 PowerShell 执行：

```powershell
git clone https://github.com/frayscc/classwidget.git
cd classwidget
.\scripts\setup.ps1
npm run check
npm run build
npm test
npm run pack
```

已有克隆先保存本地工作，再执行 `git pull --ff-only` 和 `./scripts/setup.ps1`。脚本可从任意当前目录调用，会回到项目根目录工作；每次执行 `npm ci` 按锁文件重建依赖，不升级依赖。参考仓库按 `docs/source-audit.md` 的三个完整 commit 恢复，其中 SDK pin 同时与 `package.json`、`package-lock.json` 核对。

缺失参考仓库会自动克隆并 detached checkout 到审计版本；已有目录不会被删除、reset、pull 或切换分支。版本不符、有本地修改或非 Git 目录时会警告并保留现场，请人工核对后再开发。网络失败会停止，可修复代理 / 网络后重试；若首次克隆中断留下目录，需先检查该目录，再人工完成锁定版本 checkout。脚本沿用当前网络和代理配置，不修改全局 Git 设置。

`node_modules/`、`references/`、各组件 `dist/` 与 `.vitrine` 安装包已被 Git 忽略。不要强制加入版本控制。源码与文档通过 Git 接力，**当前桌面实例、课表 JSON、教学周锚点和运行配置不会随 Git 自动迁移**。请自行备份课表 JSON；初始化脚本不读写 `%APPDATA%/Vitrine`，也不安装或启动宿主。

原生验收需另行安装官方 Vitrine（既有验收版本为 2.0.4）。产物为根目录 `school-calendar-0.2.2.vitrine`、`countdown/countdown-0.2.2.vitrine`、`schedule/schedule-0.2.4.vitrine`。课表直接使用原生JSON设置，AI提示词见`schedule/AI-Schedule-Prompt.txt`，同名文本包含在安装包内。先阅读 `AGENTS.md`、`DESIGN.md` 和各阶段验收记录，确认未验收项后再继续开发。

## 原生预览

截图均由本机原版 Vitrine 2.0.4 的 QuickJS / Direct2D / DirectWrite 渲染，非浏览器仿制图：

![默认浅色](docs/screenshots/default-light.png)
![默认深色](docs/screenshots/default-dark.png)
![小尺寸](docs/screenshots/small-light.png)
![纵向尺寸](docs/screenshots/tall-light.png)

命令示例（`--settings` 传 JSON 字符串）：

```powershell
& "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe" render dist school-calendar --cells 4x2 --scale 2 --settings '{"theme":"light"}' --out preview.png
```

## 工程结构与文档

- `src/school-calendar/index.tsx`：组件入口、响应式布局、主题与原生圆环。
- `src/school-calendar/model.ts`：独立日期格式化与手动教学周校验；未来自动校历应从这里单独扩展。
- `src/school-calendar/settings.json`：Vitrine 原生配置 schema。
- `vitrine.json`：独立包清单、尺寸、预览、空权限。
- `tests/`：日期 / 非法周数，以及真实构建 bundle 的宿主事件集成测试。
- [源码审计与 SDK 限制](docs/source-audit.md)
- [设计规范与三方案比较](docs/design.md)
- [验收记录及未验证项目](docs/acceptance.md)

`references/` 保存三个官方 Git 克隆，仅作源码审计参考；不参与构建、不复制进入本组件。SDK 是锁定 commit 的正常依赖，`package-lock.json` 固定解析结果。官方仓库保留自己的许可证；本组件原创实现采用 MIT。
