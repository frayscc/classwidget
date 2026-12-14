# ClassWidget

ClassWidget — A Desktop Widget Platform for Teachers。面向教师与教室的 Windows 桌面组件平台。原版 Vitrine 2.0.4 / 官方 SDK、TypeScript TSX、Solid 原生节点；不是浏览器页面。

现有三个独立包：School Calendar（手动教学周）、Countdown（自然日和可选时间）、Schedule（独立自动教学周、单双周、日期调休和局部调课）。业务模型、设置键、实例存储和用户课表须兼容。

Phase 04 用户授权统一视觉重构，明确要求 Apple Widgets / Vega 气质、柔和半透明、克制阴影、清晰层级、远距离可读。新规范见 DESIGN.md；旧验收截图仅作历史依据。

Phase 05 进入 Desktop 二次开发：desktop/ 维护固定 Vitrine 2.0.4 源码，references/ 保持只读。该阶段新增产品目标为 Classroom Lock：Rust 统一管理员权限、密码初始化/验证、启动默认锁定及 300 秒管理空闲自动锁定。School Calendar 0.2.2、Countdown 0.2.2、Schedule 0.2.4 保持已验收版本；不新增组件、GUI 课表编辑器、后台或 ClassJournal。权限已接入主程序、原生窗口、托盘和真实管理写入。测试版数据与原版分离，不自动迁移个人课表；完整验证状态见 docs/phase05/acceptance.md。阶段完成后等待人工验收。

Phase04.1 用户明确改为Apple多彩语义配色、Classroom First，废弃全局鼠尾草绿。以1920×1080为初始参考，优先满足教室后排观看；仅视觉、材质与信息层级调整，不新增业务功能。


Phase 06：在已验收 Classroom Lock 基础上建立独立 ClassWidget 0.3.0 品牌、应用图标、原生管理导航和管理主题。Desktop Widgets 面向学生持续展示；Desktop Management 面向教师解锁后管理，沿用 Slint 与 Rust authority。桌面组件、常规与安全、关于均为真实功能；未来教学管理模块暂隐藏。现有数据根和管理员密码保留，与原版 Vitrine 隔离。产品版本与 Vitrine 2.0.4 引擎版本分别记录；ClassWidget is based on Vitrine。详细边界见 docs/phase06，完成本阶段后等待人工验收。


Phase 07 在 ClassWidget 0.4.1 中新增原生课程表管理。教师通过管理员解锁编辑已有 Schedule 实例，校验后确认生效。周一至五按节次同屏，默认显示本周，单格可设单双周。以首周周一和末周为学期依据，桌面校历跟随一致的课程表学期。日期调休直接指定单双周及来源星期。沿用 Schedule 0.2.4 配置和现有教学周锚点，不新增数据服务。详见 [使用与验收](docs/phase07/acceptance.md)。

0.4.2 在已验收课程表管理基础上增加中文日期选择器、调休列表、桌面课表重命名和命名版本。版本保留周表、学期和调休，可载入草稿后确认应用。每个桌面课表独立管理版本。
