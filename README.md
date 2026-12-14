# ClassWidget

ClassWidget — A Desktop Widget Platform for Teachers。

Phase 07 在原生管理窗口新增「教学管理 → 课程表」。管理员解锁后可以在一张表上编辑周一到周五的课程、共用作息、单格单双周、教学周与日期调休，预览 JSON 并确认保存。日期输入统一使用中文日历，调休按日期列出。在「版本管理」可重命名课表、保存和载入命名版本。见[使用与验收](docs/phase07/acceptance.md)。当前分支 `feature/schedule-manager`，基于 `desktop-management-phase06-stable`。

```powershell
npm ci
npm run check
npm test
npm run build
npm run pack
./scripts/build-desktop.ps1
./scripts/package-desktop.ps1 -SkipBuild
./scripts/test-desktop-lock.ps1 -Idle
```

Windows 程序：[ClassWidget.exe](desktop/dist/ClassWidget-0.4.2/ClassWidget.exe)；安装包：[ClassWidget 0.4.2 Setup](desktop/dist/ClassWidget-0.4.2-Setup.exe)；便携包位于 `desktop/dist/ClassWidget-0.4.2-portable.zip`。产物不提交 Git。先正常退出原版 Vitrine/旧 ClassWidget 再启动，首次全新配置才设置密码；已有配置继续验证原密码。

默认数据目录仍为 `%APPDATA%/ClassWidgetDesktop`，保留密码、课表、布局、已安装包及实例存储。以前指定其他目录的测试版须用 `start-classwidget.ps1 -DataDirectory '原目录'` 启动；不复制或重置凭证。管理主题不更改教学组件的主题。

见 [管理端规范](desktop/DESIGN.md)、[审计](docs/phase06/audit.md)、[设计](docs/phase06/design.md)、[架构](docs/phase06/architecture.md)、[数据与回滚](docs/phase06/migration.md)、[测试与限制](docs/phase06/acceptance.md)、[跨设备构建](docs/phase06/build.md)。商店保留 Vitrine 社区来源和原作者，完整 MIT 许可证随程序提供。ClassWidget is based on Vitrine。

<details>
<summary>Phase 05 历史交付与构建记录</summary>

Phase 05：Desktop 已接入 Classroom Lock，提供 Rust 统一权限、首次密码设置、解锁/改密、启动默认锁定及 5 分钟管理空闲自动锁定。源码在 `desktop/`，固定 Vitrine 2.0.4 基线；来源、边界与测试证据见 [架构](docs/phase05/architecture.md)、[权限审计](docs/phase05/security.md)和[验收记录](docs/phase05/acceptance.md)。纯组件稳定归档为 `widgets-v0.2-stable`，Desktop 开发使用 `feature/classroom-lock`，不自动合并 main。

跨设备 Desktop 构建需额外安装 Rust stable MSVC、Visual Studio 2022 Build Tools 的 C++ 工作负载与 Windows 10/11 SDK。原版命令如下；首次构建需下载 Cargo.lock 固定的依赖：

```powershell
cd desktop
cargo build --release -p vitrine-app
cargo fmt --check
cargo clippy --all-targets
cargo test
```

也可在根目录执行 `./scripts/build-desktop.ps1`，检查本地 MSVC/SDK 后按锁文件构建，不启动宿主。

打包测试版（先执行现有组件的 `npm run pack`）：

```powershell
./scripts/package-desktop-test.ps1
./scripts/test-desktop-lock.ps1 -Idle
```

产物位于 `desktop/dist/`：独立测试安装包、便携 ZIP 和 `ClassWidgetDesktop-Test/ClassWidgetDesktop.exe`。版本输出明确带有 Classroom Lock 标识，不能与旧的原始基线程序混淆。先正常退出原版 Vitrine 再运行；首次设置并确认密码，再输入密码解锁。随后安装随包提供的三个已验收组件，在新配置中显示演示内容；已有布局不被种子覆盖。托盘和常规设置均可立即锁定，改密须再次验证旧密码，成功后重新解锁。

默认数据根 `%APPDATA%/ClassWidgetDesktop` 与原版分离；互斥体、IPC、缓存、自启动键及测试安装目录也已隔离。不会自动迁移个人课表，教师需显式导入。密码恢复见测试包内的“恢复管理员密码.ps1”，或 `scripts/recover-desktop-password.ps1`。它先备份校验凭证、仅重置管理员凭证，没有万能密码。应用锁不限制任务管理器、关机或同一 Windows 账户直接操作文件。

`test-desktop-lock.ps1` 会正常退出原版，用全新私有配置运行实际进程集成测试，结束后恢复原版；`-Idle` 实际等待 300 秒。原始基线的 Win+D/Win+M 和三组件运行已由用户确认；旧的 `test-desktop-baseline.ps1` 仅用于源码基线阶段，不能拿当前带锁程序当作原始基线执行。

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

</details>
