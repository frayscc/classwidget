# Phase 04 · V2 设计重构与验收

日期 2026-12-11，Asia/Shanghai。三个独立包版本均为 0.2.0。尚待用户人工验收，未提交或推送 GitHub。

## 修改前设计审计

| 项目 | 原有问题 | V2 处理 |
|---|---|---|
| 字体体系 | 已共用雅黑，但缺少字距规则 | 保留中文原生字体，共用排版函数 |
| 字号层级 | 主标题多处硬编码，大卡比例不同 | 集中标题、正文、数字角色 |
| 字重 | 倒计时 600 偏重 | 数字 500，标题 600 |
| 圆角 | 按 scale 放大导致大小卡弧度差异过大 | 固定 24 DIP |
| 间距 | 边距随 scale 膨胀，局部规则分散 | 小卡16、其他20，统一内容宽度计算 |
| 颜色 | 原有绿色系偏灰，状态角色不足 | 语义主题色和可读对比度 |
| 背景 | 全部不透明、桌面融合有限 | 90% 遮盖雾面玻璃 |
| 阴影 | 完全没有层次 | 原生单层轻阴影、窗口内预留空间 |
| 双主题 | 逻辑统一，视觉细节局部维护 | 统一 surface 与 appearance 逻辑 |
| 强调色 | 使用位置缺少明确约束 | 只强调真实进度与当前课程 |
| 信息层级 | Schedule 标题、状态、列表密集 | 主科目、时间、状态、列表分组 |
| 尺寸策略 | 大卡几何与字体等比膨胀 | 固定几何、受限文字缩放、重新组织内容 |
| 整体密度 | 日历环偏大、Schedule 分页余量偏大 | 环68 DIP，列表高度核算优化 |
| 可读性 | 小卡长时间文案省略，末节和错误状态缺陷 | 简短时间、末节科目回退、错误保护 |
| Apple / Vega 契合 | 材质厚、数字生硬，家族约束不足 | 柔和材质、轻数字、稳定边缘与留白 |

审计在正式修改前已向用户汇报。使用 Impeccable、Taste Front、UI/UX Pro Max 的适用指导；营销网站的 hero、图库、CTA 等规则不适用于原生桌面组件。当前环境未找到 Awesome DESIGN.md 技能，规范按现有项目结构沉淀。

## 改动与兼容性

新增 shared/surfaces.ts 和 shared/layout.ts，整理 design-tokens.ts、typography.ts；theme.ts 原生自动主题机制保留。更新 DESIGN.md、shared/DESIGN.md、AGENTS.md、README 和组件安装说明，预览资源来自真实 Vitrine 渲染。

三个组件入口调整表面、排版和密度。Calendar 的手动教学周、Countdown 日期 / 时间、Schedule 日期 / 周次 / 调休 / 局部调课模型文件均无改动，设置键及 storage 格式保留。修正两个 Schedule 显示缺陷：末节没有 next 时小卡显示当前科目；错误配置没有课程时不再读取 undefined.start。没有开发新组件或后台，也未修改参考源码。

## 已执行检查

- npm run check 通过。
- npm run build 和 npm run pack 通过；三个包均为 0.2.0，Schedule 包含离线编辑器。
- npm test：24/24 通过，含原有21项与新增透明材质黑白壁纸对比度、末节科目、错误小卡回归。
- `node scripts/render-phase04.mjs`：26组双主题 / 尺寸与13组边界状态由原版 Vitrine 2.0.4 渲染成功。
- 已查看双主题尺寸对照、错误 / 缺省 / 开关 / 英文年份 / 长名称 / 极长数字 / 具体时间 / 学期外状态；独立复查未发现所查正常截图明显裁切。
- 三个包安装成功，并重启宿主加载。日志确认六个浅 / 深色实例与原有 Essentials 一起运行，未改动原有 Essentials 设置。
- 独立复查先发现小卡错误状态崩溃，修复后专项复审通过；最后补查确认真实桌面截图证据已取得、Schedule 4×4 两行分页和4×6五行显示正常。此结论限于所查状态，不等于全部桌面交互已验收。

## 截图证据

- `screenshots/desktop-actual.png`：Windows 截图工具保存的真实桌面截图，裁出主显示器3840×2160区域，未拼接，排除第二屏无关聊天窗口。六个浅 / 深色组件同屏，Calendar / Countdown 在左侧，Schedule 由用户移动并放大，保留其位置和尺寸。未用拼图冒充桌面。
- `screenshots/desktop-overview.png`：上述原图等比缩略，方便聊天查看。
- `screenshots/family-light.png` / `family-dark.png`：同尺寸原生离屏输出的并排联系表，图内明确标为非桌面截图。
- 其他 PNG 为单组件原生离屏输出。玻璃离屏默认背景是引擎示例背景，不能当作实际壁纸；真实桌面融合以 desktop-actual.png 为证。

## 产物与人工验收

根 `school-calendar-0.2.0.vitrine`、`countdown/countdown-0.2.0.vitrine`、`schedule/schedule-0.2.0.vitrine`。不提交 node_modules、references、dist 或安装包。

本次新增的六个实例 ID 为 phase04-{light|dark}-{school-calendar|countdown|schedule}，保留供用户验收。添加前布局记录在忽略文件 `docs/phase04/layout-before.json`（按首次读取内容保留；原 dist 备份被后续构建清理）；用户后来调整的 Schedule 位置和尺寸已保留，没有用备份覆盖。Countdown 使用明确标注“示例”的日期，Schedule 仍为模拟课表，不覆盖用户课程数据。

请人工确认：真实壁纸的视觉喜好与远距离可读性、不同DPI / 显示器、Win+D、拖拽 / 尺寸切换、分页与多实例操作、设置热更新，以及长期运行。原业务自动化通过并不替代这些人工项。用户已协助显示桌面，不视为全部审美验收通过。

未来组件必须先读 DESIGN.md、复用 shared 所有语义角色，与三组件同主题同屏对比；新增角色先更新规范，禁止另建主题或材质。完成本阶段后等待人工验收。
