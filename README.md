# ClassWidget

基于 Vitrine 的 Windows 教师桌面组件。使用官方 SDK、TypeScript / TSX 和 SolidJS，离线运行，统一视觉设计。

| 组件 | 功能 | 说明 |
|---|---|---|
| School Calendar | 日期、教学周、学期进度环 | [构建与使用](#构建与安装) |
| Countdown | 自然日倒计时、可选目标时间 | [使用说明](countdown/README.md) |
| Schedule | 独立教学周、单双周课表、调休、局部调课 | [使用说明](schedule/README.md) |

本仓库保存独立组件源码、离线课表编辑器、测试及设计规范；不包含 Vitrine 核心、参考仓库、依赖目录或个人桌面配置。

Phase 01 已人工验收通过。Phase 02 新增独立的 [Countdown 倒计时组件](countdown/README.md)，[实际验收记录](docs/phase02/acceptance.md)包含用户确认全部桌面操作通过的结果。统一设计规范见 [DESIGN.md](DESIGN.md) / [shared/DESIGN.md](shared/DESIGN.md)。单独构建倒计时使用 `npm run build:countdown` / `npm run pack:countdown`。

Phase 03 新增 [Schedule 课程表](schedule/README.md)，支持独立教学周、单双周、调休和局部调课。`npm run build` / `npm run pack` 现在构建三个独立包；单独使用 `npm run build:schedule` / `npm run pack:schedule`。[离线课程表编辑器](schedule/Schedule-Editor.html) 随包提供，[验收记录](docs/phase03/acceptance.md)区分自动、真机与待人工项目。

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

产物：`school-calendar-0.1.0.vitrine`。双击即可由原版 Vitrine 安装，或执行：

```powershell
& "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe" install .\school-calendar-0.1.0.vitrine
& "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe" --panel --page add
```

在「添加小组件 → ClassWidget School Calendar → 教学周历」选择大小，点击「添加到桌面」。在「我的小组件 → 教学周历 → 设置」修改当前教学周、总周数、显示开关、日期格式、年份、主题和布局。已经打开的旧面板可能需要关闭后重新打开以刷新包列表。

2×2 为文字优先的小卡片，4×2 为默认横向卡片，2×3 为纵向卡片。也支持拖动调整到声明范围内的其他尺寸。年份默认隐藏；英文日期只改变日期格式，星期和教学周继续使用中文。

周数范围为 1–99 的整数；当前周不得超过总周数。原生设置面板提供数字上下界，本组件再做交叉校验。异常值会回退 / 截断，显示「周数已校正」；修正对应设置即可消除提示。回退仅用于显示，不悄悄改写用户保存的值。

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
