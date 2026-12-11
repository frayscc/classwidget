# Phase 04.1 · Apple 多彩与 Classroom First

日期：2026-12-11（Asia/Shanghai）。三个独立组件包均为0.2.1；未提交或推送GitHub。完成后等待人工验收。

## 修改前审计与两种方向

上一轮实际桌面及离屏截图显示：全局鼠尾草绿让三组件缺乏功能分工，背景偏绿；12–14 DIP辅助文字、课程时间和列表不适合教室后排；Calendar大卡余白大而周次/环中心偏小，Countdown事件/目标日期弱，Schedule状态/下一节/课程列表未形成足够清晰的字号层级。

实际读取了本机已安装的Impeccable、Taste Front、UI/UX Pro Max指导；Awesome DESIGN.md技能不在已安装列表，未声称已调用。网站营销页的hero、CTA和照片规范不用于原生组件。重新阅读references/vega的shared/theme.ts、shape.tsx、calendar/index.tsx、reminders/index.tsx、weather/index.tsx和shared/weather.ts：日历红、提醒事项按功能选色、天气整片色彩配高对比文字，统一字体/材质而不强制同色。未修改或复制参考组件业务实现。

| 方向 | 实际实现 | 选择 |
|---|---|---|
| Apple Neutral | 白/中性深灰 + Calendar红、Countdown靛蓝、Schedule蓝 | **默认**：环境光与未知壁纸下稳定易读 |
| Apple Colorful | 中性Calendar/Schedule与整片靛蓝Countdown组合，三个组件均可单独选完整彩色 | 可选：功能辨识更强，避免整屏过多彩色 |
| Tinted | 按语义色轻染背景，保持中性高对比文字 | 可选折中 |

所有方向都完成了实际代码和原生渲染，不只是方案描述。Apple基础色按文字/背景对比度调整，不机械照搬高饱和小字。绿只作为语义角色，不再是全局品牌色。

## 代码与设计系统

- `shared/design-tokens.ts`：九种语义色、两主题文字/背景、Classroom字号、统一几何/阴影/动效。
- 新增`shared/colors.ts`纯映射；`theme.ts`接入原生theme/material/color设置。复用原生surface和字体函数。
- 三组件增加neutral/tinted/colorful材质选项；Countdown另有indigo/red/blue/orange预设。旧实例没有新设置键时安全使用默认值。
- 默认建议尺寸：Calendar6×4、Countdown6×4、Schedule6×8。已有实例尺寸和用户布局不会因新manifest被强行重置。
- 更新DESIGN.md、AGENTS.md、shared/DESIGN.md、README、PRODUCT.md及设计侧车。未来组件永久遵循Classroom First与多彩语义色，不另建字体、颜色、材质体系。

## 实际信息层级与尺寸

| 内容 | Phase04常见字号 | Phase04.1实际字号（DIP） |
|---|---:|---:|
| 最小辅助文字 | 12–14 | **20** |
| Calendar周次/星期 | 14 | 22 / 大卡26 |
| Calendar环中心/线宽 | 12 / 5 | 24 / 8 |
| Countdown事件名 | 13–14 | 20 / 22 / 大卡26 |
| Countdown主数字 | 48 / 大卡64 | 宽卡52 / 大卡80，长数字按宽度适配且不低于20 |
| Countdown目标日 | 12–14 | 22–24；去掉“目标日期”冗余标题 |
| Schedule主科目 | 23–28 | 小卡28 / 宽卡36 / 大卡40 |
| 距下课 | 12 | 大卡28 |
| 课程列表科目/时间 | 14 / 12 | 24 / 20 |
| 下一节科目/时间 | 信息不独立 | 22 / 20 |

DIP不是屏幕固定像素。100%DPI时20DIP约20物理像素，150%时约30像素。1920×1080预览用原生scale1图片以原始尺寸放置，没有放大截图伪装更大的实际文字。136DIP小卡只是紧凑兼容模式，不能替代推荐大尺寸的教室展示。

小卡优先核心信息；短横卡省略日期/环/周次等次要信息；Calendar大卡恢复较粗环与大字周次，开启年份时分行/分区保证月日完整。Schedule4×4用简化顶部保留一行分页，6×8独立展示下一节并展示更多行。页码仅`1 / N`，点击或滚轮仍能翻页。所有课程仍在解析模型中，分页没有删除课程。

## 功能兼容与验证

Calendar手动周次、Countdown自然日/具体时间、Schedule独立教学周/实例锚点/单双周/调休/停课/局部调课/课程状态的模型文件均未修改。没有新增周次同步：原共享提案此前已取消。离线编辑器仍用原解析器，本轮不重写编辑流程。

- `npm run check`：通过。
- `npm run build`：三个官方包通过。
- `npm test`：**26/26通过**，包括既有日期/宿主回归、九种语义色×双主题×三材质及黑白壁纸/当前行的4.5:1对比度检查、三个实际bundle在小中大尺寸的20DIP字号下限检查。
- `npm run pack`：三个0.2.1包成功，Schedule含离线编辑器。
- `node scripts/render-phase041.mjs`：62组原版Vitrine2.0.4离屏渲染，覆盖主题、三材质、四类尺寸、年份/重点布局、错误、长数字、极值和具体时间。
- 独立复查发现并修正：长倒计时省略、年份吞掉月日、小卡异常周数溢出。复审确认指定修正、Schedule4×4分页及所查1920预览可读；这是有限范围复审，不等于教室验收。
- 本机原版CLI安装三个0.2.1包成功，日志记录六个已有浅/深色实例重新加载。保留用户调整过的Schedule位置、尺寸、课表和周次锚点。

部分原bundle测试的默认测试尺寸已改为推荐大尺寸，以继续验证完整日期、环、周次和课程列表；另保留小卡/resize断言及新增字号下限检查。只更新本轮明确改变的展示文案/信息裁减预期，不删除模型断言。

## 截图与复现

`screenshots/1920-light-neutral.png`、`1920-dark-neutral.png`：默认方向、原生三组件同尺寸/DPI布局预览。

`screenshots/1920-light-colorful.png`、`1920-dark-colorful.png`：Apple Colorful混合组合。

`screenshots/materials-light.png`、`materials-dark.png`：完整彩色与淡彩表面局部对照；Schedule裁出上部用于材质观察，不代表完整列表截图。

其他PNG是单组件原生尺寸及边界状态截图；`review.png`/`edge-review.png`仅开发检查工作材料，不作为最终截图。

**本轮未取得新的真实桌面截图。** Windows截图工具连续返回`failed to activate captured window`，按恢复流程重新定位后仍失败，停止UI操作。没有拿Phase04桌面截图冒充0.2.1截图。所有1920布局预览均明确标“原生离屏、非桌面实拍”，不能据此认定后排观看效果已通过。

复现：先`npm run build`，再`node scripts/render-phase041.mjs`。可选执行`python scripts/compose-phase041.py`生成1920联系表，该脚本需要本机Pillow和Windows微软雅黑字体；不参与组件构建，不要求组件用户安装Python。

## 交付与待人工验收

产物：根`school-calendar-0.2.1.vitrine`、`countdown/countdown-0.2.1.vitrine`、`schedule/schedule-0.2.1.vitrine`，均被Git忽略。

请人工在教室1920×1080/实际DPI、投影或一体机上确认后排可读性、环境光、配色偏好、长期视觉疲劳；检查原生材质/Countdown颜色选择、拖拽尺寸、Schedule点击页码/滚轮、日期状态和设置热更新。保持用户数据，不将离屏检查算作实际教室验收。完成本阶段后暂停，不开发新组件。
