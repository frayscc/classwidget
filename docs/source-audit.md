# 源码审计 · 2026-12-10

三个仓库均实际通过 Git Clone 下载到 `references/`，依据源码实现，而非根据 README 推测。未修改官方仓库，未把其组件代码复制进本项目。

| 本地目录 | 官方仓库 | 审计 commit |
|---|---|---|
| references/vitrine | https://github.com/vitrine-org/vitrine | 58d8b6e54033d32577beeeebf2c59ada5a6dff4c |
| references/vitrine-sdk | https://github.com/vitrine-org/sdk | d93af38cfd8e864e497db225b88465da594c3b8a |
| references/vega | https://github.com/vitrine-org/vega | 10ccd1815df92c8b09c496d77d9ed66e26c27f63 |

## 实际阅读的关键源码

- 主程序 `crates/vitrine-app/src/main.rs`：CLI install、render、panel 和 dev 入口。
- `instance.rs`：每实例 QuickJS 运行时、WidgetRenderer、权限检查、设置 / 尺寸事件。
- `runtime.rs`：包扫描、实例生成、layout reload、默认设置合并、组件设置热更新。
- `panel.rs`：原生设置 schema、normalize、仅保存与默认值不同的配置至 layout。
- `headless.rs`：原生离屏渲染、settings overrides、grid cells 到 DIP 的换算。
- `crates/vitrine-widgets/src/package.rs`：`.vitrine` 是 ZIP，入口和资源验证、安全解包、版本检查、原子替换安装。
- `manifest.rs`、`settings.rs`、`layout.rs`、`paths.rs`：尺寸 / variants、数字与开关 / 选项、每实例配置及持久化路径。
- `crates/vitrine-script/src/lib.rs`：QuickJS 的 `__vitrine` 宿主桥、计时器、每实例内存及执行预算。
- `crates/vitrine-render/src/scene.rs`、`anim.rs`、`layout.rs`、`paint.rs`：数值属性过渡、SVG stroke dash 数组、Direct2D 环线、Taffy 布局入口。
- `crates/vitrine-desktop/src/shell.rs`：Modern / Legacy Windows 桌面嵌入位置和 WorkerW / Progman 机制。
- SDK `src/index.ts`、`hooks.ts`、`host.ts`、`shape.ts`、`types.ts`、`renderer.ts`、`polyfills.ts`：可用 API、原生节点与样式子集、Solid universal renderer、计时器及事件桥。
- SDK `template/`、`package.json`、`README.md`、`vite.js`、`bin/vitrine-widget.js`：TSX 编译为 IIFE、dist 清单重写、资源复制、ZIP 打包。
- Vega `src/calendar/index.tsx` 与 `settings.json`：真实 Calendar 的日期与主题配置，以及按形状切换布局。
- Vega `src/shared/theme.ts`、`responsive.ts`、`shape.tsx`：显示 / 辅助字层级、留白、圆角、每形状参考尺寸与系统主题处理。
- Vega `src/batteries/index.tsx`：原生 SVG 圆环及 dash 绘制能力；独立实现本组件细线进度环。
- Vega `vitrine.json`、`package.json`：独立 Widget Package、尺寸 variants、settings 资源和 SDK 依赖方式。

## 使用的 SDK 与配置机制

入口 `src/school-calendar/index.tsx` → `mount(() => <Calendar />)`。`useSettings(defaults)` 接收控制面板的实时实例配置；`useClock("minute")` 读 Windows 本地 Date，分钟边界检查并由 SDK `onCleanup` 清理定时器；`useResponsive` 根据 DIP 尺寸返回 shape 与 scale；`useAppearance` 监听 Windows light/dark。Solid 的 `createMemo` 抑制同一天的日期重绘，`Show` 管理显示开关。

本组件无需 `useStorage`：用户设置已由宿主保存在 `%APPDATA%/Vitrine/layout.json` 的实例 `settings` 中，重启后重新合并 schema 默认值。`useStorage` 适用于组件自有可变数据，此阶段没有这类数据。无需额外权限或后端。

2×2 单元为 136×136 DIP，4×2 为 280×136，2×3 为 136×208。`useResponsive` 控制缩放，实际宽高还用于重新选择布局、隐藏小卡圆环和约束日期字号。

## 打包和安装

官方 `vitrine-widget build` 将 TSX / SDK / Solid 编译为单一 IIFE，并生成重写入口的 `dist/vitrine.json`。`vitrine-widget pack` 再打包为 `school-calendar-0.1.0.vitrine`。原版 `vitrine install <包>` 安装到 `%APPDATA%/Vitrine/packages/dev.classwidget.school-calendar`，发送 reload；添加桌面实例仍通过 Vitrine 原生面板完成。

## 能力及限制

- 组件是原生渲染树，非浏览器：无 DOM、完整 CSS、Tailwind、Canvas 或任意 React 库。本组件只使用已在 SDK types 和宿主确认的属性。
- QuickJS 不提供完整 Intl，故中英文月份采用本地静态短名称，年月日和星期使用 Date 本地 getter，运行不需网络。
- 日期检查粒度为分钟。系统时间跳变 / 休眠恢复后，下次计时器回调重新读取 Date；预期约一分钟内更新，不声称即时接收系统改时事件。
- 环采用 SVG circle + `strokeDashoffset`，从正上方顺时针。420ms ease 在现有节点设置变化时生效，初次渲染和重新挂载直接显示当前值，无循环动画。
- 中文使用 Windows 的 Microsoft YaHei UI，无第三方字体拷贝。圆角是引擎原生圆角，不复制 Vega 的 squircle 几何实现。
- 原生 schema 只能独立限制数字范围；当前周与总周的交叉约束在显示模型兜底，并给出校正提示。输入范围 1–99，整数。
- 当前教学周手动保存，没有自动递增、假期 / 调休算法、课时统计。圆环仅表示当前教学周 / 学期总周数。
- 已安装宿主为 2.0.4；审计代码为上述当前官方 commit，实际兼容性以本机原版渲染 / 安装 / 运行记录为依据。
