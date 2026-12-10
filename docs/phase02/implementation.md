# Countdown 实现说明

## 独立包和共享代码

保留 Phase 01 根 manifest / `src/school-calendar` 结构，避免迁移已安装包 ID。新增 `countdown/vitrine.json` 与 `countdown/src/`，包 ID 为 `dev.classwidget.countdown`。`shared/` 按用户建议维护设计体系。由官方 `vitrine-widget build countdown` 将共享模块内联；两个包完全独立安装。

根 npm scripts 复用同一套依赖。未引入额外 npm 包，SDK 仍固定审计过的官方 commit。未修改 Vitrine / Vega 参考仓库。

## 模型与时间语义

`countdown/src/model.ts` 使用严格年月日解析、公历日序号差和本地 Date getter；不使用 `new Date('YYYY-MM-DD')` 的 UTC 字符串解释。自然日模式只关心本地日期，不根据本地午夜的毫秒差计算。

目标时间是本地 HH:mm。确切时间差仅用于可选辅助小时 / 分钟；主数字仍是自然日。没有目标时间时，当天一整天显示「今天」；有目标时间时，到达该时刻后结束。分钟显示向上取整，SDK 最迟下一次分钟 tick 更新。

春季跳过的本地具体时刻显示错误；秋季重复时刻沿用 JS Date 的较早一次。日历日期本身不要求该天的午夜必须存在。支持 1900–9999 年；没有内置考试日期、时区数据库或网络依赖。

## 原生设置及持久化

仍用 `useSettings` + 原生 schema。宿主把非默认设置写入 `%APPDATA%/Vitrine/layout.json` 对应实例，默认值来自 schema；不另存一份配置，不使用自建设置页面。

模式、计数与格式错误集中于纯模型；TSX 管理四类响应式布局和展示开关。使用官方 `useClock('minute')`，由 SDK 清理生命周期计时器；`createMemo` 对展示状态做值比较，同一天日期模式不重复发送渲染操作。

## 回归与测试复现

```powershell
npm ci
npm run build
npm run check
npm test
npm run pack:countdown
./scripts/render-countdown.ps1
```

最后一项需要当前 Windows 主机的原版 Vitrine；基准截图日期为 2026-12-10，跨天执行 Calendar 字节对比前应重新建立当天未改视觉的基准。自动测试时间是固定测试时钟，不依赖真实今天。

实际验收和未覆盖项目见 `acceptance.md`；统一设计入口见工程根目录 `DESIGN.md`。
