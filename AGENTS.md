# ClassWidget 官方组件开发规则

开发任何新组件前，必须先完整阅读：

1. `src/school-calendar/` 下的完整源码与设置。
2. `shared/DESIGN.md`、`shared/design-tokens.ts`、`shared/typography.ts`、`shared/theme.ts`。
3. `docs/design.md` 中 School Calendar 已验收的布局规则，并检查原版引擎运行效果。

School Calendar 是视觉基准。不得改变已验收外观；提取共享代码后必须以原版 Vitrine 渲染做基准回归。新组件复用共享 Token，不另建一套调色板、字体、材质或主题逻辑。新增字号角色需记录到统一设计规范。

使用官方 SDK 的真实 API 和 TSX / Solid 原生节点。不得假设浏览器 CSS / React 库可用。各组件独立 manifest / 安装包；共享代码由官方构建工具内联，不要求用户安装共享运行库。

不修改 Vitrine 核心或参考仓库，不开发 Clock、后台、Studio、Workers 或 ClassJournal，除非用户明确授权扩大阶段范围。

执行类型检查、有意义的日期 / 运行时测试、原生渲染和尽可能的真机验收。未实测项目明确记录，不把离屏渲染当作桌面操作成功。
