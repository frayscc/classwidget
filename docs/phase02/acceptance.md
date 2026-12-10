# Countdown Phase 02 验收记录

日期：2026-12-10，Asia/Shanghai。原版宿主：Vitrine 2.0.4。独立包：`dev.classwidget.countdown` 0.1.0。School Calendar Phase 01 已由用户确认人工验收通过。

## 设计一致性检查

已完整阅读 School Calendar 的 TSX、日期 / 周数模型、全部设置 schema 和原有 `docs/design.md`，并在本机原版引擎重新渲染浅 / 深 / 小 / 窄高四种布局后开始设计。

本阶段提取 `shared/design-tokens.ts`、`shared/typography.ts`、`shared/theme.ts`，两个组件直接导入相同模块。统一入口 `DESIGN.md` 与详细规范 `shared/DESIGN.md` 已建立；根目录 `AGENTS.md` 固定后续开发先阅读基准与规范的规则。

| 检查项 | 结果 |
|---|---|
| 字体 | 均为 Microsoft YaHei UI |
| 字重 | 主信息 600；事件 / 教学周 / 单位 500；日期辅助 400 |
| 背景 / 色彩 | 两组件使用同一套 light / dark token，无新增 Countdown 色板 |
| 圆角 | 均为 22 × scale DIP |
| 边线 | 同一主题色，恒定 1 DIP |
| 材质 / 阴影 | 均为不透明柔和实色，无玻璃、渐变和投影 |
| 间距 | 共享 3 / 6 / 8 / 12 / 16，默认 padding 22、小卡 16 |
| 主题 | 同一 usePalette，显式 light / dark 与 Windows auto |
| 数字层级 | Countdown 扩充 44 / 60 DIP 主数字角色，同字体与 600 字重，记录于统一规范 |
| Calendar 回归 | light、dark、small、tall 四组 PNG 与提取前逐字节相同，非肉眼推断 |

## 自动与原版引擎验证

| 项目 | 结果 / 证据 |
|---|---|
| 构建与类型 | `npm run build`、`npm run pack:countdown`、`npm run check` 成功 |
| 自动测试 | `npm test`：12 项通过，包含原有 Calendar 回归、Countdown 模型与真实 bundle 宿主事件集成测试 |
| 自然日计算 | 午夜前到明天为 1；跨年 / 闰年 / 夏令时 23 或 25 小时的日期差正确 |
| 时区 | Asia/Shanghai、America/New_York、Pacific/Kiritimati、America/Sao_Paulo 子进程测试通过 |
| 日期校验 | 非法月份 / 天、非闰年 2月29日、错误格式、非字符串不产生 NaN；有错误状态 |
| 时间校验 | HH:mm、到达时刻结束、向上取整分钟；不存在的本地目标时刻被拒绝 |
| 历史午夜跳变 | 日期模式不依赖本地午夜是否存在，具体目标时间仍做严格校验 |
| 当天 / 过去 | 模型与原版离屏渲染通过，另在原生设置面板实际更改日期确认 |
| 低频刷新 | 日期模式同一天的分钟 tick 不产生渲染操作；每实例一个 SDK 生命周期计时器 |
| 设置热更新 | 真实构建 bundle 验证名称、目标日期、主题、显示开关与尺寸事件 |
| 实例隔离 | 两个 bundle 实例使用不同事件和日期，修改一个不影响另一个 |
| 原生尺寸 | 2×2、4×2、4×4、2×3，以及长名称 / 七位数字 / 日期隐藏 / 天数隐藏均渲染检查 |
| 双主题 | 原版离屏渲染通过，背景与 Calendar 对应 token 完全一致 |

## 真机安装与设置操作

通过原版 `vitrine install` 成功安装独立倒计时包。刷新原生管理器后显示 ClassWidget Countdown，可在 2×2、4×2、4×4 三个预设中选择。通过原生「添加到桌面」创建实例 `w1a2600fcff3-0`。

原生设置面板实测：

1. 名称从「倒计时」改为「示例 · 期末考试」，保存至实例配置。
2. 目标日期设为 2027-06-26，本机 2026-12-10 显示 198 天。
3. 改为 2026-12-10，原生预览显示「今天」。
4. 改为 2026-12-09，原生预览显示「已结束」。
5. 恢复未来示例日期并退出 / 重启原版引擎；日志记录 Countdown 与 School Calendar、Vega / Essentials 同时启动，实例配置仍保留。

该示例是验收实例的配置，不是默认值，也不代表真实学校的考试安排。默认目标日期为空。

Countdown 已放在同一主显示器 School Calendar 左侧（初始比较位置分别为网格 x27/y12 与 x31/y12，均 4×2）。未改动 School Calendar 已安装包或原有视觉设置；用户后续手动拖动可改变坐标。

## 截图

目录：`docs/phase02/screenshots/`。

- `settings-future.jpg`：原版设置面板，实际编辑名称 / 日期后显示 198 天。
- `settings-today.jpg`、`settings-ended.jpg`：原版设置面板实际运行状态。
- `countdown-light.png`、`countdown-dark.png`：原版离屏渲染双主题。
- `countdown-small.png`、`countdown-large.png`、`countdown-tall.png`：原版离屏尺寸布局。
- `countdown-timed.png`、`countdown-hidden.png`、`countdown-invalid.png`、`countdown-extreme.png` 等：显示开关与边界。
- `calendar-*.png`：提取 Token 后原生回归截图；提取前在 `../baseline/`。

离屏渲染和原生设置面板截图均为真实 Vitrine 引擎输出；不是桌面全屏截图。当前自动化未暴露桌面编辑覆盖层，真实拖拽 / 缩放和桌面同屏视觉结果交由用户协助确认，不以修改 layout 坐标等同于拖拽通过。

## 人工验收与尚存限制

用户已在本聊天明确反馈「全部通过（含新增及移除）」。以下项目标记为**用户人工验收通过**：Win+D 后保持显示、与 School Calendar 同桌面视觉对比、真实拖动、2×2 / 4×2 / 4×4 尺寸切换、临时实例新增与移除。它们不是自动化工具模拟通过。

结合原生安装、原生设置修改、日期计算、当天 / 过去状态、双主题 Token 对照、配置重启验证，本阶段要求的验收项目均已覆盖。没有收到用户报告的遗留问题。完整桌面全屏截图没有保存；同屏视觉一致性由用户确认，交付的实际运行图片为原生面板截图和原生渲染截图。

SDK 原生 schema 无日期选择器，故使用文本 + pattern + 实际日期校验。目标时间精度为分钟；无秒级显示或滚动数字。系统改时 / 时区 / 休眠恢复通过下次 SDK tick 重新读取，未更改 Windows 系统设置做破坏性验证。无自动起始日期，故未添加缺乏依据的进度环。

首次空配置显示「设置日期」；极长名称使用省略号；极长倒计时数字受宽度限制降低字号。这些为已知设计行为，无已知阻止安装 / 运行的问题。
