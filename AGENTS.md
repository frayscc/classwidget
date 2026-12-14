# ClassWidget 官方教学组件开发规则

开始任何教学组件的设计或修改前，完整阅读根 DESIGN.md、shared 的设计模块，以及 School Calendar / Countdown / Schedule 的源码、设置和相关验收文档。

Phase 04 用户已授权三个组件的统一视觉重构。V2 规范取代此前外观冻结、禁止玻璃 / 阴影和旧截图逐字节不变的要求。业务模型、原生设置键、实例存储和用户课表保持兼容；不借视觉任务重写日期、倒计时、单双周、调休和临时调课逻辑。

必须优先复用 shared/design-tokens.ts、theme.ts、typography.ts、surfaces.ts、layout.ts。不得为新组件另建一套字体、圆角、调色板、材质、间距或主题状态。新增语义角色先记录到 DESIGN.md 并统一定义 Token。

使用官方 SDK 的真实 API 和 TSX / Solid 原生节点，不假设浏览器 CSS / React 库可用。各组件保持独立 manifest / 安装包，共享代码由官方工具内联。

执行类型检查、有意义的模型及真实 bundle 回归、构建、打包和原版渲染；覆盖双主题、尺寸、长内容、缺省 / 错误和显示开关。新组件必须与三个官方组件在同主题同尺寸下同屏对比并人工验收，保持家族一致性。明确区分原生离屏渲染、设置预览与真实桌面操作；不得以拼图冒充桌面截图。

Phase 05 已授权在 desktop/ 二次开发主程序，实现 Classroom Lock；Phase 06 已授权品牌化与管理信息架构；references/ 官方参考仓库始终只读。不开发后台、Studio、Workers、ClassJournal、新桌面组件。不得覆盖用户课表、运行配置或已有本地修改。node_modules、references、dist、Rust target 和安装产物不提交。

本阶段完成后暂停，等待用户人工验收，不自行扩展下一阶段。

## Phase 05 Desktop 长期规则

- 正式主程序只在 desktop/ 开发；references/ 始终只读。保留上游 MIT 和版权声明，记录固定版本、提交及二次开发差异。
- 使用 feature/classroom-lock 分支；稳定标签 widgets-v0.2-stable 保留三个已验收组件。源码导入独立提交，后续按阶段提交；不得强推、删除分支或自行合并 main。
- 原始主程序构建及桌面验证通过后再修改业务代码；优先复用原版功能，不更换渲染技术、不重做商店；Phase 06 授权的品牌化遵循下述管理端规则。
- 新增管理操作必须经过主程序统一权限检查；独立面板、CLI/IPC、异步提交不得绕过。默认拒绝，启动锁定，不持久化 Unlocked。
- 面板/CLI 管理写入经 desktop/crates/vitrine-app/src/security.rs 提交，不恢复独立进程直接写配置或安装的旧路径。原生管理事务与权限撤销串行；排队命令、菜单和异步安装均验证原会话代次。状态轮询、后台任务和普通悬停不得续期。
- 测试数据、互斥体、IPC 与原版隔离，不同时运行争用桌面的宿主；不得覆盖个人数据。新增安全功能需状态机、密码、超时边界与关键命令回归，并明确未验证项目。
- 教学组件仍遵循 DESIGN.md；本阶段禁止修改 School Calendar 0.2.2、Countdown 0.2.2、Schedule 0.2.4。已验收功能必须回归，完成 Phase 05 后等待人工验收。

## Phase 04.1 永久原则

Classroom First：可读性 > 信息完整度 > 装饰性。所有显示文字至少20 DIP，重要文字500–600字重。空间不足先减少次要信息、分行、分页或增大组件，禁止继续缩字。

Apple Inspired多彩强调色取代默认鼠尾草绿；Calendar红、Countdown靛蓝、Schedule蓝。颜色/材质可不同，但共享统一Design Tokens、原生主题、排版、边缘与阴影。未来Duty橙、Attendance绿（异常橙/红）、Announcement蓝/靛蓝/紫，不开发这些阶段外组件。

先研究Vega及现有成功组件的实际实现。必须维护明确的信息层级，考虑教室后排、投影、环境光、分辨率和DPI，不退回Dashboard/后台表格/网页卡片。所有新组件读DESIGN.md，复用shared/colors.ts等共享模块，完成后与三官方组件同屏视觉对比并人工验收。不得把离屏预览标记为实际教室观看通过。

## Phase 04.2 静态展示与配置约束

Schedule不得添加点击、滚轮、分页或桌面交互；不重复显示星期/周次/单双周。6×14必须容纳10节课，最大8×18。竖卡当前课时间只在列表出现。原生JSON文本导入/检查/微调/复制导出；AI提示词由开关临时展开，不伪造宿主没有的复制按钮或文件API，不依赖配套Web设置。

Calendar/Countdown宽卡圆环放右侧，使用shared/progress-ring.tsx、76DIP、同强调色；Calendar中心保留教学周分数，Countdown中心必须留空。Countdown只在明确起始日期存在时计算比例，不自动捏造起点。Calendar取消6×4并开放强调色设置；用户可见名称统一“强调色”。保留业务模型、用户数据及实例配置。


## Phase 06 Desktop Management 长期规则

- 当前目标平台为 Windows 10 22H2 x64 和 Windows 11 x64，维护同一代码与同一 x64 程序/安装包。新增功能不得无条件依赖 Windows 11 专属 API；系统材质、圆角等须运行时检测并合理降级，优先复用现有原生绘制保持视觉一致。编译通过不代表跨系统兼容验收，未经 Windows 10 真机或虚拟机实测必须明确标注未验证。

- 当前开发分支 feature/desktop-management，基于已验收 Phase 05；保留 classroom-lock-phase05-stable，不擅自合并 main、强推或删除分支。
- 产品为 ClassWidget — A Desktop Widget Platform for Teachers。Desktop Widgets 使用远距离 20 DIP 最小字号；教师近距离 Desktop Management 使用 desktop/DESIGN.md 的 14/16/22 DIP 体系，不互相套用。
- 管理 UI 复用 Slint Fluent、ManagementTokens 和原生控件。教学展示继续复用 shared；不为未来编辑器另建颜色、间距、排版或权限体系。
- 用户可见品牌 ClassWidget；上游许可证、crate、SDK、.vitrine 格式、组件 ID、引擎最低版本和真实商店来源不得无脑替换。
- 保留 ClassWidgetDesktop 数据根、IPC、单实例和 Run 值，保证既有密码、布局、实例存储与组件兼容；不得通过清空配置或复制凭证绕过锁。自定义旧目录通过 start-classwidget.ps1 原路径启动。
- 新页面在现有页面栈及 navigate 注册，未完成教学管理模块隐藏；所有有效回调使用 with!，写入经 security::mutate 在 Rust 最终提交时验证会话。后台轮询、渲染、导航状态同步不得伪装为管理操作续期。
- 桌面组件负责展示，管理端负责业务配置，未来统一数据层负责存储分发。下一阶段课程表 GUI 需另行授权；本阶段不引入 Data Core、数据库、远程管理或其他新组件。
- 发布前运行 Rust fmt/clippy/tests、组件 check/tests/build/pack、实际进程权限回归与 NSIS 构建；原生运行截图与离屏渲染分开标注，未实测 DPI/系统事件不记为通过。完成后暂停，等待人工验收。


## Phase 07 课程表管理

- 用户已授权课程表 GUI。当前分支 `feature/schedule-manager` 从 `desktop-management-phase06-stable` 开发。Windows 10 真机验证按用户决定延后，未实测不得记为通过。
- 仅编辑选定 Schedule 实例。复用原组件解析、教学周与调课规则。构建前在根目录执行 npm ci，禁止修改已验收组件来适配编辑器。
- 编辑和导入只改内存草稿。确认后通过 security::mutate 的 SaveSchedule 校验会话、实例与原始设置，只合并课表五个键。冲突时保留草稿，不自动覆盖。保留原生设置、密码、用户布局和数据目录。
- 真实进程测试只用隔离数据。不得自动合并 main 或进入下一阶段。

- 周表默认展示当前周，单格区分单双周。共享节次时间，不能抹平旧数据中同节不同时间。日期调休指定日期、单双周和来源星期，旧停课与临时调课数据无损保留。教学周只设首周周一和末周，宿主按共同学期动态给校历传入周次，不把派生值写回个人配置。

- 0.4.1 已由用户验收，标签 schedule-manager-v0.4.1-stable。官方组件日期输入复用 CourseDate 中文日历，保持 ISO 日期和可选空值。调休行按日期排序，操作必须对应原记录。
- 桌面课表实例与命名版本分开。版本以实例 ID 关联，元数据和课表副本不注入组件设置。版本写入须经过 security::mutate、会话与版本号校验。载入只替换干净草稿，应用需明确确认。
