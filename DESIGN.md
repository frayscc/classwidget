---
name: ClassWidget Classroom First
description: Apple Widgets × Vitrine Vega × Classroom Digital Signage
colors:
  neutral-light: "#FFFFFF"
  neutral-dark: "#1C1C20"
  calendar-red: "#B92231"
  countdown-indigo: "#4E3CC1"
  schedule-blue: "#075BC8"
typography:
  body:
    fontFamily: "Microsoft YaHei UI"
    fontSize: "20px"
    fontWeight: 500
    lineHeight: 1.22
rounded:
  card: "24px"
  row: "12px"
spacing:
  compact: "16px"
  card: "20px"
---

# ClassWidget · Phase 04.2 设计规范

2026-12-11。**本规范取代 Phase 04 的全局鼠尾草绿和近距离小字体系。** 业务语义、用户设置和实例存储继续兼容。

## 产品方向

Apple Widgets × Vitrine Vega × Classroom Digital Signage。Colorful、Elegant、Minimal、Soft、Readable、Native。面向教室后排扫读，而非个人电脑近距离操作。优先级：**可读性 > 信息完整度 > 装饰性**。采用 Rainmeter 式自由桌面摆放；不回到 Dashboard、后台表格或普通网页卡片。

应先研究 references/vega 的实际源码：calendar 的红色日期 / 当日强调，reminders 的按功能选色，weather 的整片天空色与高对比文字，shared/theme 的字阶和共享强调色，shared/shape 的原生材质与尺寸组织。借鉴其原则，不复制其字体资产、图形算法或业务代码。只用 Vitrine 官方 SDK 支持的原生 view/text/svg、backdropFilter 和 boxShadow，不套用浏览器 CSS / Tailwind。

## 唯一代码来源

| 文件 | 职责 |
|---|---|
| shared/design-tokens.ts | 中性色、九组强调色、字号角色、圆角、间距、动效 |
| shared/colors.ts | 无宿主依赖的强调色 / 材质映射，可做合成对比度测试 |
| shared/theme.ts | Windows appearance + light / dark / auto、原生设置接入 |
| shared/typography.ts | 字体、字重、行高与字距 |
| shared/surfaces.ts | 全家族外壳、边缘、壁纸模糊和轻阴影 |
| shared/layout.ts | 内边距及可用宽度等共享工具 |

禁止新组件各自维护一套字体、材质、圆角、颜色和间距；允许组件的强调色、布局和密度不同。新角色须先更新 Token 与本规范，编译时由官方 CLI 内联到各独立包。编辑器保持独立操作工具布局和不透明背景，不套用大屏展示布局。

## Apple Inspired Semantic Colors

不再使用鼠尾草绿作为全局品牌色。每个组件原则上只有一个主要强调色。

| 角色 | 默认用途 | 浅色可读前景 | 深色可读前景 |
|---|---|---|---|
| Red | Calendar 日期与教学周进度 | #B92231 | #FFACB5 |
| Indigo | Countdown 主数字 | #4E3CC1 | #C2B7FF |
| Blue | Schedule 当前课程 / 进度 | #075BC8 | #91C4FF |
| Orange | 未来 Duty、警示 | #924D00 | #FFD09A |
| Yellow | 需关注信息 | #795C00 | #FFE187 |
| Green | 正常 / 完成，未来 Attendance | #166638 | #9AE5B1 |
| Teal | 后续语义角色 | #00667B | #9AE3F5 |
| Purple | 未来 Announcement | #8334A7 | #E6B4FF |
| Pink | 后续语义角色 | #B4235C | #FFB3D0 |

Apple 基础颜色用作色相参考；展示文字对比度要求优先，因此浅色小字采用更深的红 / 蓝等，深色主题提高亮度。警示 #854300 / #FFD0A1，错误 #B4232D / #FFB5BC；状态仍有文字。Countdown 原生设置提供 Indigo / Red / Blue / Orange 预设。非法颜色值安全回退组件默认色，不改写用户配置。

## 三类材质

三组件均有 `material` 原生选项：

- **Apple Neutral（默认）**：白 / 中性炭灰，96% 遮盖，彩色强调。为教室投影和未知壁纸保留最稳定的文字对比度。
- **Tinted**：强调色浅染 / 深染的不透明表面，保持中性高对比文字。
- **Apple Colorful**：强调色整片不透明背景、白色文字；无复杂渐变。可只给 Countdown 等一个组件使用，与中性组件组合。

所有材质共用24 DIP卡片圆角、12 DIP列表圆角、4 DIP窗口内阴影空间、20 DIP内边距（小卡16）、6/8/12/16/20 DIP节奏。1 DIP轻边缘，`0 2px 6px`单层阴影，透明底仅外壳使用`blur(20px) saturate(1.08)`原生壁纸采样。禁止大面积灰绿、文本低透明度、强渐变、霓虹辉光、重复嵌套玻璃、每科不同颜色。

Neutral浅色文字 #17181D，次文字 #42444E；深色文字 #FFFFFF，次文字 #E1E1E9。Colorful文字保持白色，当前行以轻黑叠层强调，保证高对比。黑白壁纸、九种色相、两主题、三材质，以及当前行合成状态的文字 / 强调色均检查至少4.5:1。

## Classroom Typography

统一 Microsoft YaHei UI；重要文字500–600，核心标题/数字600，不用细字重。行高1.22，数字1.08，显示字号轻字距 −0.018em；不用压缩中文或降低文字透明度填满小卡。

Vitrine使用DIP。物理像素约等于DIP × Windows缩放：100%为1倍、150%为1.5倍、200%为2倍；CLI `--scale`仅改变输出像素，不证明真实教室可读。**所有当前显示文字下限20 DIP**，不足空间优先省略次要信息、分行或增加组件。

| 信息 | 实际实现（DIP） | 100%像素 | 150%像素 |
|---|---:|---:|---:|
| Countdown大卡数字 | 80 | 80 | 120 |
| Countdown宽卡数字 | 52 | 52 | 78 |
| Calendar大卡日期 / Schedule大卡科目 | 40 | 40 | 60 |
| 普通宽卡日期 / 科目 | 36 | 36 | 54 |
| Calendar大卡教学周 / 星期 | 26 | 26 | 39 |
| 课程剩余分钟 | 28 | 28 | 42 |
| 列表科目 / 目标日期 / 环中心 | 24 | 24 | 36 |
| 事件名 | 20 / 22 / 26 | 同左 | ×1.5 |
| 时间、节次、最小文字 | 20 | 20 | 30 |

以1920×1080、100%DPI为初始参照，推荐 Calendar / Countdown 4×2（280×136 DIP），Schedule 6×14（424×1000 DIP）。小卡仅为紧凑兼容模式，不把136 DIP卡片宣称为后排通用展示方案。小卡长名称可省略；倒计时数字必须完整，按宽度适配到20 DIP下限，单位可另起一行。长年份分行，不能把月日省掉。实地距离、投影质量、环境光与视力仍需教室人工验收。

## 尺寸和信息层级

- **Calendar**：默认4×2，取消6×4变体，最大4×4。右侧共享76 DIP细环，20 DIP中心显示当前周/总周，跟随原生“强调色”；默认红，允许选择其他强调色。日期和周次在左，年份分行，异常提示优先。圆环仅小卡隐藏；不添加参考图的方形底板/框。业务周数不自动递增。
- **Countdown**：默认4×2，左侧事件、数字与紧邻单位，右侧同家族76 DIP圆环。圆环中心留空，避免重复天数；强调色与主数字一致。新设“圆环起始日期”，以明确起点至目标时刻的剩余时间比例绘制；起点留空只画中性轨道，非法起点不影响主倒计时，隐藏圆环也隐藏其警告。原自然日/具体时间逻辑不变。大卡保留直接目标日期与精确剩余，小卡保留主信息。
- **Schedule**：纯静态展示，manifest interactive=false，无点击、滚轮、分页或桌面校准按钮。不显示周几/教学周/单双周。竖卡顶部仅主科目、剩余分钟、进度及下一节；当前课起止时间只在下方列表出现。列表24 DIP科目、20 DIP时间、68 DIP行高；默认6×14可完整显示10节，最大8×18（568×1288 DIP）。较小尺寸若放不下，明确提示增大，不假装已展示全部；不压小字号。周次仍在原生设置独立管理。

教学周机制保持现状：Schedule独立设置和实例锚点；原共享教学周提案此前已取消。本轮不新增同步、不修改Calendar周次。

## Motion、开发与验收

只对真实数值进度采用320ms ease-out；不飞入、呼吸、闪烁、数字滚动、秒级刷新。SDK生命周期计时器和memo防止静态重复绘制。

所有未来教学组件必须：先读本规范和Vega/官方组件实际源码；复用共享Token；采用明确的Apple Inspired强调色；遵循Classroom First，禁止为塞信息缩字；不回到Dashboard/密集表格风格。完成后与三个官方组件在同主题、同屏、同DPI、同壁纸上对比。

必须执行类型、日期/规则/实际bundle测试、构建、打包、原生双主题/材质/尺寸/错误/长内容渲染。分别标明实际桌面截图、原生离屏和1920布局联系表；不得把拼接图称为实拍，不得以离屏替代教室后排验收。阶段完成后暂停，等用户人工验收。

## 原生课表配置与 AI 流程

课程JSON在Vitrine原生dataJson文本框导入、检查和微调，Ctrl+A/C复制文本即导出。此版本不要求Web编辑器；安装包不再附HTML，旧编辑器源码仅保留为历史兼容工具。原生schema没有自定义按钮、剪贴板/文件选择API；用户已确认以showAiPrompt开关临时展开可复制提示词，不假称一键复制。提示词遵循version=1、odd/even、1–5星期键、唯一节次、同日时间、日期例外和局部调课规则，存于独立AI-Schedule-Prompt.txt，不能作为dataJson保存。不开开关时不展示大段文本。

课程列表容量必须使用实际可见标题/状态/进度/来源、真实行高/间距及表面内边距计算，禁止固定大块预留。先判断全部课程是否可在不显示提示时放下，仅真正放不下时再为增大提示预留空间。容量计算与视图尺寸共用schedule/src/layout.ts，防止改动顶部后留白误判。


## Phase 06 全局品牌与双场景设计

ClassWidget — A Desktop Widget Platform for Teachers。默认品牌强调色 Apple Blue（浅 #075BC8 / 深 #91C4FF），继承既有多彩语义色。独立模块化 C 图标位于 desktop/assets/classwidget，源和生成脚本纳入版本管理，不借用上游或 Apple 标志。

本文件原有大字号、玻璃表面、24 DIP 卡片和 Classroom First 约束用于学生观看的教学 Widget；不把所有文字至少 20 DIP 的要求用于教师近距离管理界面。Desktop Management 的字体、间距、导航、控件、权限状态、响应布局以 [desktop/DESIGN.md](desktop/DESIGN.md) 为准。教学组件仍使用 shared/design-tokens.ts、theme、typography、surfaces、layout 和 colors；本阶段不修改其视觉或模型。
