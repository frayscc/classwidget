# ClassWidget Countdown · Phase 02

与 School Calendar 共用 ClassWidget 设计 Token 的独立 Vitrine 组件。支持多个事件实例、自然日倒计时、可选本地目标时间、显示开关与浅 / 深 / 自动主题。离线运行，无网络权限。

## 构建

在工程根目录（上一级）使用 Node.js 22.18+、npm、Git：

```powershell
npm ci
npm run build
npm run check
npm test
npm run pack:countdown
```

得到 `countdown/countdown-0.1.0.vitrine`。依赖复用根目录的 SDK / Solid / TypeScript，不需要第二次安装依赖。共享 `shared/` 模块由官方 CLI 编译进包内，安装后不依赖源码目录或 School Calendar 包。

## 安装与使用

双击 `.vitrine` 文件安装，或在工程根目录：

```powershell
& "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe" install .\countdown\countdown-0.1.0.vitrine
& "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe" --panel --page add
```

在「添加小组件 → ClassWidget Countdown → 倒计时」选择 2×2 / 4×2 / 4×4 添加到桌面。修改位置与尺寸使用 Vitrine 自带编辑布局。可重复添加多个实例，各自保存事件与目标日期。

在「我的小组件 → 倒计时 → 设置」填写：

- 事件名称：最多 80 字，长名称在卡片上自动省略。
- 目标日期：`YYYY-MM-DD`，1900–9999 年的真实日期。默认留空，卡片显示「设置日期」。
- 可选时间：`HH:mm`，本地 24 小时制；留空为自然日模式。
- 显示目标日期、显示剩余天数，以及浅色 / 深色 / 自动主题。

原生 SDK 只有字符串 / 数字 / 开关设置，没有日期选择器；本组件使用原生文本输入和 schema 格式校验，再检查日期有效性，不另建设置系统。输入完成后按 Enter 或移出输入框提交。

## 计算规则

自然日模式使用 Windows 本地年月日转为公历日序号，再计算目标日与今天的差。不会把本地时间间隔除以一天，因此 23 / 25 小时的夏令时日也正确。

目标日当天一整天显示「今天」，次日起显示「已结束」。配置具体目标时间后，到达该时刻立即进入结束状态（显示每分钟检查一次）；此前保留自然日主数，并在中 / 大 / 窄高尺寸附上「剩余 X小时Y分钟」。精确剩余时间向上取整至分钟，不显示误导性的提前 0 分钟。

目标时间按 Windows 当前本地时区解释。切换时区后按新的本地时区重新解释；春季夏令时跳过而不存在的本地时刻显示错误，秋季重复时刻按 JS Date 的较早一次解释。没有时区数据库、远程事件管理或秒级显示。

小卡自动省略目标日期和精确剩余时间；关闭天数会隐藏未来事件的数字、单位与精确时间。当天 / 结束 / 配置提示作为事件状态保留。日期开关独立控制目标日期和目标时间标签。

## 设计与验收

统一设计规范：工程根目录 `shared/DESIGN.md`，入口 `DESIGN.md`。Countdown 没有新调色板、字体、玻璃或阴影。数字采用同字体的 44 / 60 DIP 展示角色；小卡 / 中卡 / 大卡重新组织层级，无无意义进度装饰。

实际运行截图和验收记录在工程根目录 `docs/phase02/`。截图中的「示例」事件来自渲染参数 / 验收实例，不是默认真实事件。原生预览可通过 `./scripts/render-countdown.ps1` 重现。
