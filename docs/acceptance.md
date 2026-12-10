# Phase 01 验收记录

日期：2026-12-10（Asia/Shanghai）。宿主：本机已安装的原版 Vitrine 2.0.4，未修改 / 重编译宿主。组件：0.1.0。

## 已执行

| 项目 | 状态与证据 |
|---|---|
| 官方源码审计 | 三个 Git 仓库已克隆，阅读文件与 commit 见 source-audit.md；三个参考仓库工作区均干净 |
| 构建 / 类型 | `npm run pack` 与 `npm run check` 成功 |
| 自动测试 | `npm test`，5 项通过；包括模型边界以及真实构建 IIFE 的宿主事件集成测试 |
| 安装到原版 | `vitrine install school-calendar-0.1.0.vitrine` 返回 installed dev.classwidget.school-calendar 0.1.0 (1 widgets) |
| 原生配置面板 | 已在本机打开教学周历原生设置页并看到真实引擎预览，见 settings-native.jpg |
| 当前日期 / 星期 | 原生渲染显示 12月10日、周四，与本机日期一致 |
| 当前教学周修改 | 原生数字输入 15 → 16，预览更新为第16周；layout 实例 settings 写入 currentWeek:16 |
| 总周数修改 | 原生数字输入 21 → 22，预览更新 16 / 22；layout 保存 totalWeeks:22 |
| 圆环计算 | 默认 15/21 = 71.4286%；1/4 的 dashoffset 自动测试通过；21/21 原生截图为完整环 |
| 圆环隐藏 | 原生开关关闭后预览只保留日期 / 周信息，见 settings-hidden-ring.jpg；layout 保存 showProgress:false |
| 尺寸布局 | 2×2、4×2、2×3、6×4 原版离屏渲染成功并检查；窄卡日期越界问题已修正；非真实桌面拖动测试 |
| 浅色 / 深色 | 原版离屏渲染均已检查，截图见 default-light.png / default-dark.png；系统 appearance 热切换另有集成测试 |
| 非法配置 | 零总周、超出当前周原生截图显示「周数已校正」和安全环；模型测试覆盖 NaN、无穷、负数、非整数、字符串等 |
| 英文 / 年份 | 小卡原生截图 english-year.png，日期完整，无裁切 |
| 配置重启持久化 | 实测在保存 16、22、隐藏环后退出并重启原版引擎，layout 配置仍保留、实例重新启动；随后恢复默认 15/21 与显示圆环 |
| 实际桌面启动 | 原生面板「添加到桌面」成功；宿主日志记录 school-calendar 实例启动，并 attached to desktop (Modern) |
| 多组件共存 | 本机 School Calendar、Vega Clock / Calendar / Weather、Essentials Conky 同时启动，无新增脚本错误日志；多个 School Calendar 实例隔离另外通过 bundle 集成测试 |

真实运行的组件实例 ID：`w1a25ff53876-0`。最终已安装最终包并重启引擎加载；原版其他组件仍保留。默认设置由 schema 提供，故恢复默认后实例的 `settings` 为 `{}`，这是宿主的正常持久化策略。

## 尚未验证，交由人工验收

- Win+D 后仍显示：未自动发送 Windows 系统快捷键，需人工检查。
- 桌面真实拖动缩放的全部组合、不同显示器 / DPI：本次验证了原版离屏渲染尺寸，不等同于全场景桌面测试。
- 多个 School Calendar 的真实桌面实例长期并行：已验证多个 bundle 实例隔离与现有组件共存，尚未在桌面添加多个 School Calendar 进行长期运行。
- Windows 改时、时区切换、休眠恢复的真实系统操作：由 bundle 模拟时间跳变与跨午夜通过，未改动 Windows 系统时间。
- 动画的逐帧录像 / 性能采样：使用源码确认的宿主数值 transition，未录制逐帧视频。
- 桌面壁纸背景中的完整实拍截图：本次保存原版设置面板的真实运行截图及原版离屏渲染截图；未把离屏截图称为桌面全屏截图。

## 交付截图

- `settings-native.jpg`：原版设置面板，默认 15 / 21。
- `settings-hidden-ring.jpg`：原版设置面板，16 / 22 且隐藏环。
- `default-light.png`、`default-dark.png`：默认布局双主题。
- `small-light.png`、`small-dark.png`、`tall-light.png`、`tall-dark.png`：尺寸变体。
- `compare-b.png`、`compare-c.png`、`focus-tall.png`：已实现的备选布局。
- `hidden-ring.png`、`english-year.png`、`invalid-weeks.png`、`complete.png`、`large-dark.png`：状态与边界。

原生截图复现：构建后运行 `./scripts/render-previews.ps1`。原生设置截图是 Windows app 捕获，非 HTML 模拟。

## 人工检查建议

1. 按 Win+D 查看桌面上的教学周历是否保留。
2. 检查默认卡片与当前壁纸搭配，选择浅色 / 深色 / 自动。
3. 在原生设置里选择自己学校的教学周和总周数。
4. 尝试 2×2 和 2×3 尺寸，按个人偏好选择布局。

开发已完成，暂停等待人工验收，不扩展下一阶段功能。
